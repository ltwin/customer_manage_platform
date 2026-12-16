package creativescene_test

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// hdriRevision writes a ready HDRI revision as the media worker would: a
// 4096 × 2048 linear sRGB .exr held by a revision hold (hold-<id>).
func hdriRevision(t *testing.T, f fixture, scope store.AccountScope) string {
	t.Helper()
	account, blob := scope.AccountID(), "ccbl_"+uuid.NewString()
	if _, err := f.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at)
 VALUES($1,$2,'local','creative-v2/'||$2||'/blobs/'||$1,'v1','sha256-'||repeat('2',64),1048576,'image/x-exr',4096,2048,'ready',clock_timestamp())`, blob, account); err != nil {
		t.Fatal(err)
	}
	draft := creativecontent.Draft{Kind: creativecontent.HDRIKind}
	draft.Payload.HDRI = &creativecontent.HDRIPayload{Format: "exr", Width: 4096, Height: 2048, ByteSize: 1048576, MaxLuminance: 52000,
		InputSpace: "linear_srgb", SpaceSource: "metadata", SHA256: strings.Repeat("2", 64)}
	var id string
	err := scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		r, err := creativecontent.WriteMediaAndRetain(t.Context(), tx, draft, []creativecontent.ObjectBinding{{Role: "original", BlobID: blob}}, func(r creativecontent.Revision) error {
			return tx.Insert(t.Context(), "creative_revision_holds", []string{"id", "content_revision_id", "reason"}, "hold-"+r.ID, r.ID, "recovery")
		})
		id = r.ID
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func hdriEnv(sky map[string]any) map[string]any {
	return map[string]any{"sky": sky, "ambient": map[string]any{"color": "#ffffff", "intensity": 0}, "fog": nil}
}

// hdrisOf is a full read's hdris.
func hdrisOf(t *testing.T, scope store.AccountScope, doc string) map[string]map[string]any {
	t.Helper()
	raw, err := creativedocument.Read(t.Context(), scope, doc)
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		HDRIs map[string]map[string]any `json:"hdris"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v.HDRIs
}

// L1 (api: 读取内置 HDRI 与环境上传): a scene uses its account's HDRI. The
// snapshot leaves the defaults out, the read fills them in and lists the
// HDRI, and the revision is held by the document.
func TestAccountHDRISky(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	if got := hdrisOf(t, f.a, doc); got == nil || len(got) != 0 {
		t.Fatalf("hdris without an HDRI = %v, want {}", got)
	}
	id := hdriRevision(t, f, f.a)
	if err := setEnvironment(t, f.a, doc, hdriEnv(map[string]any{"kind": "hdri", "content_revision_id": id, "rotation_deg": 360, "intensity": 1.35, "background_visible": false})); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"kind": "hdri", "content_revision_id": id, "rotation_deg": 0.0, "intensity": 1.35, "background_visible": false, "background_blur": 0.0, "background_color": "#1a1a1a"}
	if got := skyOf(t, f.a, doc); !reflect.DeepEqual(got, want) {
		t.Fatalf("sky = %v, want %v", got, want)
	}
	v := readScene(t, f.a, doc)
	var stored string
	if err := f.db.QueryRow(`SELECT r.payload->'scene'->'environment'->>'sky' FROM creative_documents d JOIN creative_content_revisions r ON r.id = d.content_revision_id WHERE d.id = $1`, doc).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"rotation_deg", "background_blur", "background_color"} {
		if strings.Contains(stored, field) {
			t.Fatalf("stored sky keeps the default %s: %s", field, stored)
		}
	}
	var refs int
	if err := f.db.QueryRow(`SELECT count(*) FROM creative_document_content_refs WHERE document_id = $1 AND revision = $2 AND content_revision_id = $3`, doc, v.Revision, id).Scan(&refs); err != nil || refs != 1 {
		t.Fatalf("document holds the HDRI %d times, %v", refs, err)
	}
	hdris := hdrisOf(t, f.a, doc)
	if h := hdris[id]; len(hdris) != 1 || h["usable"] != true || h["format"] != "exr" || h["width"] != 4096.0 || h["input_space"] != "linear_srgb" || h["space_source"] != "metadata" || h["clamped"] != false {
		t.Fatalf("hdris = %v", hdris)
	}

	// Display revoked later: the read says so with every fact null.
	revokeDisplay(t, f, id)
	if h := hdrisOf(t, f.a, doc)[id]; h["usable"] != false || h["format"] != nil || h["input_space"] != nil {
		t.Fatalf("revoked hdri = %v", h)
	}
}

func TestUnavailableHDRIsAreRefused(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	for name, id := range map[string]string{
		"another account's hdri": hdriRevision(t, f, f.b),
		"an image":               mediaRevision(t, f, f.a, "image"),
		"nothing":                "ccrv_" + uuid.NewString(),
	} {
		t.Run(name, func(t *testing.T) {
			err := setEnvironment(t, f.a, doc, hdriEnv(map[string]any{"kind": "hdri", "content_revision_id": id}))
			if named := wantField(t, err, creativescene.ErrHDRIUnavailable, "operations[0].environment.sky.content_revision_id"); named != id {
				t.Fatalf("names %s, want %s", named, id)
			}
		})
	}
	if got := skyOf(t, f.a, doc); got["kind"] != "procedural" {
		t.Fatalf("a refused sky was written: %v", got)
	}
}

// Undo brings an environment back only while its HDRI can still be shown.
func TestRestoredHDRIIsChecked(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	id := hdriRevision(t, f, f.a)
	if err := setEnvironment(t, f.a, doc, hdriEnv(map[string]any{"kind": "hdri", "content_revision_id": id})); err != nil {
		t.Fatal(err)
	}
	with := readScene(t, f.a, doc).Revision
	if err := setEnvironment(t, f.a, doc, hdriEnv(map[string]any{"kind": "color", "color": "#808080"})); err != nil {
		t.Fatal(err)
	}
	revokeDisplay(t, f, id)
	// As with a restored texture, the field is named in the scene, not the operation.
	_, err := restore(t, f.a, doc, with, []string{"environment"})
	wantField(t, err, creativescene.ErrHDRIUnavailable, "environment.sky.content_revision_id")
	if got := skyOf(t, f.a, doc); got["kind"] != "color" {
		t.Fatalf("restored an unavailable HDRI: %v", got)
	}
}

func TestAgentHDRISelection(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	items := creativescene.BuiltinHDRIs("softbox 棚拍")
	if len(items) != 1 {
		t.Fatal(items)
	}
	env := hdriEnv(nil)
	env["sky"] = items[0].Sky
	_, err := agentEdit(t, f.a, creativescene.EditInput{DocumentID: doc, RunID: "ccrn_agent", BasedOn: int64(readScene(t, f.a, doc).Revision), Operations: raws(t, map[string]any{"op": "set_environment", "environment": env})})
	if err != nil {
		t.Fatal(err)
	}
	if got := skyOf(t, f.a, doc); got["hdri"] != items[0].ID || got["intensity"] != 1.0 {
		t.Fatal(got)
	}
}

func TestAgentAccountHDRIScope(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	id := hdriRevision(t, f, f.a)
	edit := func(angle int) creativescene.EditInput {
		env := hdriEnv(map[string]any{"kind": "hdri", "content_revision_id": id, "rotation_deg": angle})
		return creativescene.EditInput{DocumentID: doc, RunID: "ccrn_agent", BasedOn: int64(readScene(t, f.a, doc).Revision), Operations: raws(t, op{"op": "set_environment", "environment": env})}
	}
	in := edit(10)
	_, err := agentEdit(t, f.a, in)
	if named := wantField(t, err, creativescene.ErrHDRIUnavailable, "operations[0].environment.sky.content_revision_id"); named != id {
		t.Fatalf("got %s, want %s", named, id)
	}
	if skyOf(t, f.a, doc)["kind"] != "procedural" || int64(readScene(t, f.a, doc).Revision) != in.BasedOn {
		t.Fatal("denied edit changed the scene")
	}
	var allowed bool
	in.ReadableHDRI = func(_ context.Context, _ store.TxAccountScope, got string) (bool, error) {
		return allowed && got == id, nil
	}
	_, err = agentEdit(t, f.a, in)
	wantField(t, err, creativescene.ErrHDRIUnavailable, "operations[0].environment.sky.content_revision_id")
	allowed = true
	if _, err = agentEdit(t, f.a, in); err != nil {
		t.Fatal(err)
	}
	// A rotation of an existing reference introduces no new revision.
	if _, err = agentEdit(t, f.a, edit(45)); err != nil {
		t.Fatal(err)
	}
	if got := skyOf(t, f.a, doc); got["content_revision_id"] != id || got["rotation_deg"] != 45.0 {
		t.Fatal(got)
	}
}
