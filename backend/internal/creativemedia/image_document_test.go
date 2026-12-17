package creativemedia_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func TestImageUploadScopeMatrix(t *testing.T) {
	f := setup(t)
	scene := creativestaging.SceneExportTarget{CanvasID: "c", SceneNodeID: "s"}
	exp := creativestaging.ImageExportTarget{CanvasID: "c", DocumentID: "d", DocumentNodeID: "n", RenderedRevision: 2, OutputWidth: 12, OutputHeight: 13, ExpectedMime: "image/png"}
	preview := creativestaging.ImagePreviewTarget{DocumentID: "d", RenderedRevision: 2}
	for index, target := range []creativemedia.Target{{Kind: "staged"}, {Kind: "staged", SceneExport: &scene}, {Kind: "staged", ImageExport: &exp}, {Kind: "staged", ImagePreview: &preview}} {
		id := uuid.NewString()
		raw, err := json.Marshal(target)
		if err != nil {
			t.Fatal(err)
		}
		_, err = f.db.Exec(`INSERT INTO creative_upload_candidates(id,account_id,upload_id,content_id,content_revision_id,state,reason,target_snapshot,original_name,declared_kind,expires_at) VALUES($1,'media-a',$1,'c','r','pending','staged',$2,'test','image',now()+interval '1 hour')`, id, raw)
		if err != nil {
			t.Fatal(err)
		}
		locks := []func(context.Context, store.TxAccountScope) (creativestaging.Staged, error){
			func(c context.Context, tx store.TxAccountScope) (creativestaging.Staged, error) {
				return creativestaging.Lock(c, tx, id)
			},
			func(c context.Context, tx store.TxAccountScope) (creativestaging.Staged, error) {
				return creativestaging.LockSceneExport(c, tx, id, scene)
			},
			func(c context.Context, tx store.TxAccountScope) (creativestaging.Staged, error) {
				return creativestaging.LockImageExport(c, tx, id, exp)
			},
			func(c context.Context, tx store.TxAccountScope) (creativestaging.Staged, error) {
				return creativestaging.LockImagePreview(c, tx, id, preview)
			},
		}
		for j, lock := range locks {
			err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error { _, err := lock(t.Context(), tx); return err })
			allowed := index == j || index == 0 && j == 1
			if allowed && err != nil || !allowed && !errors.Is(err, creativestaging.ErrUnavailable) {
				t.Fatalf("matrix [%d,%d]: %v", index, j, err)
			}
		}
		var override *creativemedia.Target
		if index != 0 {
			override = &creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "test"}}
		}
		_, err = f.svc.AdoptCandidate(t.Context(), f.a, command(t, creativemedia.CandidateInput{CandidateID: id, CandidateRevision: 1, Target: override}))
		if !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("adopt %d: %v", index, err)
		}
		var state string
		if err := f.db.QueryRow("SELECT state FROM creative_upload_candidates WHERE id=$1", id).Scan(&state); err != nil || state != "pending" {
			t.Fatal("rejected candidate consumed", state, err)
		}
	}
	for _, raw := range []string{`{"kind":"staged","image_export":null}`, `{"kind":"staged","image_preview":null}`, `{"kind":"staged","scene_export":null}`,
		`{"kind":"staged","image_export":{"job_id":null}}`, `{"kind":"staged","image_export":{"generation":0}}`, `{"kind":"staged","image_export":{"job_kind":"inspect_image"}}`} {
		var target creativemedia.Target
		if json.Unmarshal([]byte(raw), &target) == nil {
			t.Fatal("accepted incomplete scope", raw)
		}
	}
}

func TestImageDocumentExportAndPreview(t *testing.T) {
	f := setupWithConfig(t, func(c *creativemedia.Config) { *c = creativemedia.DefaultConfig() })
	ctx := t.Context()
	p := project(t, f.a)
	canvas := func() creativecanvas.Canvas {
		v, err := creativecanvas.GetCanvas(ctx, f.a, p.CanvasID)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	add := func(actions ...creativecanvas.Action) {
		c := canvas()
		_, err := creativecanvas.ApplyCommands(ctx, f.a, command(t, creativecanvas.BatchInput{CanvasID: p.CanvasID, ExpectedTopologyRevision: c.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(c), Actions: actions}))
		if err != nil {
			t.Fatal(err)
		}
	}
	source := "cwnode_" + uuid.NewString()
	node := "cwnode_" + uuid.NewString()
	group := "cwnode_" + uuid.NewString()
	add(creativecanvas.Action{Type: "add_node", TypeKey: "core.group", NodeID: group}, creativecanvas.Action{Type: "add_node", TypeKey: "core.image", NodeID: source, ParentID: &group})
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewNRGBA(image.Rect(0, 0, 24, 10))); err != nil {
		t.Fatal(err)
	}
	upload := func(target creativemedia.Target) creativemedia.UploadView {
		v := f.uploadFile(t, f.a, "test.png", "image/png", "image", data.Bytes(), target)
		if v.State != "ready" {
			t.Fatalf("upload %s: %+v", v.State, v)
		}
		return v
	}
	initial := upload(creativemedia.Target{Kind: "staged"})
	add(creativecanvas.Action{Type: "fill_from_upload", NodeID: source, UploadID: initial.ID})
	opts, _ := json.Marshal(map[string]any{"source_origin": creativeimagedoc.SourceOrigin{CanvasID: p.CanvasID, NodeID: source, RevisionID: *initial.ContentRevisionID}})
	add(creativecanvas.Action{Type: "add_node", TypeKey: "core.layered_image", NodeID: node, DocumentOptions: opts})
	find := func(id string) creativecanvas.Node {
		for _, n := range canvas().Nodes {
			if n.ID == id {
				return n
			}
		}
		t.Fatalf("no node %s", id)
		return creativecanvas.Node{}
	}
	doc := *find(node).DocumentID
	var initialRefs int
	if err := f.db.QueryRow("SELECT count(*) FROM creative_document_content_refs WHERE account_id='media-a' AND document_id=$1 AND revision=1 AND content_revision_id=$2", doc, *initial.ContentRevisionID).Scan(&initialRefs); err != nil || initialRefs != 1 {
		t.Fatal("initial image lost before import", initialRefs, err)
	}
	layer := creativeimagedoc.Layer{ID: "lyr_" + strings.Repeat("x", 21), Kind: "pixel", Name: "layer", Blend: "normal", Color: "none", Visible: true, Opacity: 1, Fill: 1}
	_, err := creativedocument.CommandAs(ctx, f.a, creativedocument.Photographer, command(t, map[string]any{"document_id": doc, "expected": map[string]string{"layers": "1"}, "operations": []any{map[string]any{"op": "add_layers", "layers": []any{layer}}}}))
	if err != nil {
		t.Fatal(err)
	}
	pre := func(rev creativeops.Revision) creativemedia.UploadView {
		return upload(creativemedia.Target{Kind: "staged", ImagePreview: &creativestaging.ImagePreviewTarget{DocumentID: doc, RenderedRevision: rev}})
	}
	early, late := pre(1), pre(2)
	for _, v := range []struct {
		rev     creativeops.Revision
		u       creativemedia.UploadView
		applied bool
	}{{2, late, true}, {1, early, false}} {
		receipt, err := creativeimagedoc.Preview(ctx, f.a, command(t, creativeimagedoc.PreviewInput{DocumentID: doc, UploadID: v.u.ID, Revision: v.rev}))
		if err != nil {
			t.Fatal(err)
		}
		var reply struct{ Applied bool }
		if err = json.Unmarshal(receipt.Outcome.Response, &reply); err != nil || reply.Applied != v.applied {
			t.Fatal("preview order", reply, err)
		}
	}
	var previewID string
	if err := f.db.QueryRow("SELECT preview_content_revision_id FROM creative_image_document_previews WHERE document_id=$1", doc).Scan(&previewID); err != nil || previewID != *late.ContentRevisionID {
		t.Fatal("preview changed", previewID, err)
	}
	target := creativemedia.Target{Kind: "staged", ImageExport: &creativestaging.ImageExportTarget{CanvasID: p.CanvasID, DocumentID: doc, DocumentNodeID: node, RenderedRevision: 2, OutputWidth: 24, OutputHeight: 10, ExpectedMime: "image/png"}}
	_, err = f.svc.CreateUpload(ctx, f.a, command(t, creativemedia.CreateUploadInput{Kind: "image", Size: (320 << 20) + 1, Mime: "image/png", FileName: "over.png", Target: target}))
	if !errors.Is(err, creativemedia.ErrSizeLimit) {
		t.Fatal("over-limit export", err)
	}
	checkReservedExportOverflow(t, f, target)
	creativecanvas.RegisterExportFreshness("layered_image", creativeimagedoc.Freshness{})
	t.Cleanup(func() { creativecanvas.RegisterExportFreshness("layered_image", nil) })
	in := creativeimagedoc.ExportInput{ImageExportParams: creativecanvas.ImageExportParams{Width: 24, Height: 10, Format: "png"}, CanvasID: p.CanvasID, DocumentID: doc, NodeID: node, Revision: 2, Mode: "writeback_source", Source: source}
	var latestChange string
	for range 2 {
		n := find(source)
		in.ExpectedContent = *n.ContentRevisionID
		in.ExpectedData = n.DataRevision
		candidate := upload(target)
		in.UploadID = candidate.ID
		receipt, exportErr := creativeimagedoc.Export(ctx, f.a, command(t, in))
		err = exportErr
		if err != nil {
			t.Fatal("writeback", err)
		}
		var placed creativecanvas.ImageExportPlaced
		if err := json.Unmarshal(receipt.Outcome.Response, &placed); err != nil {
			t.Fatal(err)
		}
		latestChange = placed.ChangeID
		n = find(source)
		if n.BasedOnState != "current" || n.BasedOnSourceType != "layered_image" || *n.ContentRevisionID != *candidate.ContentRevisionID {
			t.Fatalf("writeback projection: %+v", n)
		}
		if _, ok := creativecanvas.SceneExportOf(n); ok {
			t.Fatal("image export decoded as scene")
		}
	}
	beforeUndo := find(source)
	if _, err := creativecanvas.Undo(ctx, f.a, command(t, creativecanvas.UndoInput{CanvasID: p.CanvasID, ChangeID: latestChange, ReadSet: creativecanvas.ReadSetFor(canvas())})); err != nil {
		t.Fatal("writeback undo", err)
	}
	if *find(source).ContentRevisionID == *beforeUndo.ContentRevisionID {
		t.Fatal("undo did not restore previous source version")
	}

	upload(creativemedia.Target{Kind: "node", Node: &creativemedia.NodeTarget{CanvasID: p.CanvasID, NodeID: source, ExpectedDataRevision: find(source).DataRevision}})
	candidate := upload(target)
	in.UploadID = candidate.ID
	if _, err := creativeimagedoc.Export(ctx, f.a, command(t, in)); !errors.Is(err, creativecanvas.ErrVersionConflict) {
		t.Fatalf("external change: %v", err)
	}
	in.Mode = "new_node"
	in.Title = "export"
	receipt, err := creativeimagedoc.Export(ctx, f.a, command(t, in))
	if err != nil {
		t.Fatal("reuse candidate", err)
	}
	var placed creativecanvas.ImageExportPlaced
	if err := json.Unmarshal(receipt.Outcome.Response, &placed); err != nil {
		t.Fatal(err)
	}
	if find(placed.NodeID).BasedOnState != "current" {
		t.Fatal("new export stale")
	}
	setFill := func(expected string, fill float64) {
		_, err := creativedocument.CommandAs(ctx, f.a, creativedocument.Photographer, command(t, map[string]any{"document_id": doc, "expected": map[string]string{"layer:" + layer.ID: expected}, "operations": []any{map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": layer.ID, "fill_opacity": fill}}}}}))
		if err != nil {
			t.Fatal(err)
		}
	}
	setFill("2", 0.5)
	if find(placed.NodeID).BasedOnState != "stale" {
		t.Fatal("changed composite remained current")
	}
	// A revision-2 render arriving while revision 3 is visible must use
	// revision 2's fingerprint and retain its exact source/format binding.
	in.UploadID = upload(target).ID
	lateExport, err := creativeimagedoc.Export(ctx, f.a, command(t, in))
	if err != nil {
		t.Fatal("late export", err)
	}
	var old creativecanvas.ImageExportPlaced
	if err := json.Unmarshal(lateExport.Outcome.Response, &old); err != nil {
		t.Fatal(err)
	}
	if find(old.NodeID).BasedOnState != "stale" {
		t.Fatal("late render was labeled current")
	}
	setFill("3", 1)
	if find(placed.NodeID).BasedOnState != "current" {
		t.Fatal("restored composite remained stale")
	}

	collect := func() {
		if _, err := f.svc.CollectGarbage(ctx, f.a, creativemedia.GCDelete); err != nil {
			t.Fatal(err)
		}
	}
	assertState := func(id, want string) {
		var state string
		if err := f.db.QueryRow("SELECT state FROM creative_content_revisions WHERE account_id='media-a' AND id=$1", id).Scan(&state); err != nil || state != want {
			t.Fatalf("preview %s: %s, want %s: %v", id, state, want, err)
		}
	}
	collect()
	assertState(*early.ContentRevisionID, "deleted")
	assertState(*late.ContentRevisionID, "ready")
	if _, err := creativedocument.Trash(ctx, f.a, command(t, map[string]string{"document_id": doc})); err != nil {
		t.Fatal(err)
	}
	if _, err := creativedocument.Purge(ctx, f.a, command(t, map[string]string{"document_id": doc})); err != nil {
		t.Fatal(err)
	}
	collect()
	assertState(*late.ContentRevisionID, "deleted")

}

type oversizedImageParts struct{ versionedfs.Adapter }

func (o oversizedImageParts) ListParts(context.Context, string, string) ([]versionedfs.Part, error) {
	return []versionedfs.Part{{Number: 1, Size: (320 << 20) + 1, ETag: "oversized"}}, nil
}

// Drive the normal completion worker with a storage part listing one byte
// over the ceiling, without allocating a 320 MiB test buffer.
func checkReservedExportOverflow(t *testing.T, f *fixture, target creativemedia.Target) {
	t.Helper()
	svc, err := creativemedia.NewService(f.cfg, oversizedImageParts{f.local}, creativemedia.NewVerifier(f.cfg), f.key, "/media")
	if err != nil {
		t.Fatal(err)
	}
	svc.SetRuntime(f.runtime)
	original := f.svc
	f.svc = svc
	defer func() { f.svc = original }()
	upload := must[creativemedia.UploadView](t)(svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "at-limit.png", Kind: "image", Mime: "image/png", Size: 320 << 20, Target: target})))
	f.drain(t, f.a)
	view, err := svc.GetUpload(t.Context(), f.a, upload.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CompleteUpload(t.Context(), f.a, command(t, creativemedia.CompleteUploadInput{UploadID: upload.ID, ExpectedRevision: view.Revision})); err != nil {
		t.Fatal(err)
	}
	f.drain(t, f.a)
	var code, state string
	var reserved, accountReserved int64
	if err := f.db.QueryRow("SELECT u.state,u.error_code,u.reserved_bytes,q.reserved_bytes FROM creative_uploads u JOIN creative_media_quotas q USING(account_id) WHERE u.id=$1", upload.ID).Scan(&state, &code, &reserved, &accountReserved); err != nil {
		t.Fatal(err)
	}
	if state != "failed" || code != "size_limit" || reserved != 0 || accountReserved != 0 {
		t.Fatalf("worker overflow: %s/%s, reserved %d/%d", state, code, reserved, accountReserved)
	}
}

func TestImportFrozenImageRevision(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	img := image.NewNRGBA(image.Rect(0, 0, 64, 64))
	img.Pix[0], img.Pix[3] = 127, 255
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	asset := f.uploadFile(t, f.a, "source.png", "image/png", "image", buf.Bytes(), creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "source"}})
	if asset.Publication == nil {
		t.Fatal("missing source", asset.State)
	}
	published, err := creativelibrary.GetAsset(ctx, f.a, asset.Publication.ID)
	if err != nil {
		t.Fatal(err)
	}
	rev := published.ContentRevisionID
	if _, err := f.svc.OpenImageOriginal(ctx, f.b, rev); err == nil {
		t.Fatal("cross account source opened")
	}
	typ, _ := creativedocument.Lookup(creativeimagedoc.TypeKey)
	var doc creativedocument.Document
	if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		doc, err = creativedocument.CreateInTx(ctx, tx, typ, "image", nil, creativedocument.Photographer)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	text := fmt.Sprintf("64x64\n0,0:%x\n", sha256.Sum256(img.Pix))
	input := fmt.Sprintf("%x", sha256.Sum256([]byte(text)))
	svc := creativeimagedoc.TileUploads{Media: f.svc}
	if ok, err := svc.ImportSource(ctx, f.a, doc.ID, input, rev, bytes.NewReader(nil)); err != nil || !ok {
		t.Fatal(ok, err)
	}
	var count int
	if err := f.db.QueryRow("SELECT count(*) FROM creative_image_tiles WHERE account_id='media-a' AND state='ready' AND tile_hash=$1", fmt.Sprintf("%x", sha256.Sum256(img.Pix))).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}

// Exercise the upload worker's actual target serialization, not just the
// target object passed to LockImageExport by a job completion.
func TestImageJobUploadScope(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	project := project(t, f.a)
	node := "cwnode_" + uuid.NewString()
	if _, err := creativecanvas.AddNode(ctx, f.a, command(t, creativecanvas.AddNodeInput{CanvasID: project.CanvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, ExpectedTopologyRevision: 1})); err != nil {
		t.Fatal(err)
	}
	var doc string
	if err := f.a.QueryRow(ctx, "creative_nodes", "document_id", "id=$2", node).Scan(&doc); err != nil {
		t.Fatal(err)
	}
	run, step, job := "ccrn_"+uuid.NewString(), "ccst_"+uuid.NewString(), "cijob_"+uuid.NewString()
	if _, err := f.db.Exec(`INSERT INTO creative_agent_runs(account_id,id,conversation_id,canvas_id,trigger_message_id,egress_consent_id,model_key,model_snapshot,state,claim_token,limits_version,limits_snapshot,deadline_at) VALUES('media-a',$1,'conv',$2,'test','consent','model','{}','running','token','v1','{}',now()+interval '1 hour')`, run, project.CanvasID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`INSERT INTO creative_agent_steps(account_id,id,run_id,ordinal,kind,state,execution_epoch,tool_key,input_hash,input) VALUES('media-a',$1,$2,1,'tool','prepared',1,'inspect_image','hash','{}')`, step, run); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`INSERT INTO creative_image_jobs(account_id,id,project_id,canvas_id,document_id,node_id,run_id,tool_step_id,kind,state,revision,expected,input,lease_generation,session_id,lease_hash,lease_until,deadline_at)
 VALUES('media-a',$1,$2,$3,$4,$5,$6,$7,'inspect_image','running',1,'{}',jsonb_build_object('document_node_id',$5::text,'width',24,'height',10,'format','png'),2,'page','hash',now()+interval '30 seconds',now()+interval '9 minutes')`, job, project.ProjectID, project.CanvasID, doc, node, run, step); err != nil {
		t.Fatal(err)
	}
	target := creativestaging.ImageExportTarget{CanvasID: project.CanvasID, DocumentID: doc, DocumentNodeID: node, RenderedRevision: 1, ExpectedMime: "image/png", OutputWidth: 24, OutputHeight: 10, JobID: job, JobKind: "inspect_image", Generation: 2}
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewNRGBA(image.Rect(0, 0, 24, 10))); err != nil {
		t.Fatal(err)
	}
	bad := target
	bad.Generation--
	if _, err := f.svc.CreateUpload(ctx, f.a, command(t, creativemedia.CreateUploadInput{FileName: "sample.png", Kind: "image", Mime: "image/png", Size: int64(data.Len()), Target: creativemedia.Target{Kind: "staged", ImageExport: &bad}})); !errors.Is(err, creativecanvas.ErrVersionConflict) {
		t.Fatal("stale upload accepted", err)
	}
	v := f.uploadFile(t, f.a, "sample.png", "image/png", "image", data.Bytes(), creativemedia.Target{Kind: "staged", ImageExport: &target})
	if v.State != "ready" {
		t.Fatal(v)
	}
	if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		manual := target
		manual.JobID, manual.JobKind, manual.Generation = "", "", 0
		if _, err := creativestaging.LockImageExport(ctx, tx, v.ID, manual); !errors.Is(err, creativestaging.ErrUnavailable) {
			t.Fatal("manual export consumed inspection", err)
		}
		_, err := creativestaging.LockImageExport(ctx, tx, v.ID, target)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
