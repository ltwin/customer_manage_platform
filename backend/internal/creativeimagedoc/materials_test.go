package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func savedImage(t *testing.T, r replay) MaterialPatch {
	t.Helper()
	ctx := t.Context()
	name, desc := "机械剑", "保留三枚铜环"
	blob, asset := uuid.NewString(), "ccas_"+uuid.NewString()
	if _, err := r.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,state,verified_at,width,height) VALUES
 ($1,'tile-a','local',$1,'v1','sha256-'||repeat('1',64),50,'image/png','ready',clock_timestamp(),24,24)`, blob); err != nil {
		t.Fatal(err)
	}
	var img creativecontent.Revision
	err := r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		img, err = creativecontent.WriteMediaAndRetain(ctx, tx, creativecontent.Draft{Kind: "image"}, []creativecontent.ObjectBinding{{Role: "original", BlobID: blob}}, func(v creativecontent.Revision) error {
			return tx.Insert(ctx, "creative_assets", []string{"id", "kind", "title", "normalized_title", "content_id", "content_revision_id"}, asset, v.Kind, name, name, v.ContentID, v.ID)
		})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return MaterialPatch{Intent: "add", EntryID: uuid.NewString(), Name: &name, Description: &desc, RevisionID: &img.ID, Source: &MaterialSource{Kind: "asset_image", AssetID: asset, RevisionID: img.ID}}
}

func matCommand(t *testing.T, doc string, at, base int64, items ...MaterialPatch) creativeops.Command {
	t.Helper()
	op := map[string]any{"op": putMaterial, "entries": items}
	var rev any
	if at > 0 {
		rev = decimal(at)
	}
	if base > 0 {
		op["base_document_revision"] = decimal(base)
	}
	return makeCommand(t, map[string]any{"document_id": doc, "expected": map[string]any{MaterialUnit: rev}, "operations": []any{op}})
}

func matDo(t *testing.T, r replay, cmd creativeops.Command, want int64) {
	t.Helper()
	res, err := creativedocument.Command(WithReader(t.Context(), "composite-v1"), r.scope, cmd)
	if err != nil {
		t.Fatal(err)
	}
	var out creativedocument.CommandResult
	if json.Unmarshal(res.Outcome.Response, &out) != nil || int64(out.Revision) != want || !slices.Equal(out.ChangedUnits, []string{MaterialUnit}) {
		t.Fatalf("receipt %s", res.Outcome.Response)
	}
}

func readSet(t *testing.T, r replay, doc string, rev int64) Materials {
	t.Helper()
	ctx := WithReader(t.Context(), "composite-v1")
	raw, err := creativedocument.Read(ctx, r.scope, doc)
	if err != nil {
		t.Fatal(err)
	}
	var view struct {
		Image struct {
			Composition *materialView `json:"composition"`
			Layers      []Layer       `json:"layers"`
		} `json:"image"`
		Revision creativeops.Revision `json:"revision"`
		Units    map[string]string    `json:"unit_revs"`
	}
	if err = json.Unmarshal(raw, &view); err != nil || int64(view.Revision) != rev || strings.Contains(string(raw), "materials_root_id") {
		t.Fatalf("bad view %v: %.500s", err, raw)
	}
	if view.Image.Composition == nil {
		if view.Units[MaterialUnit] != "" {
			t.Fatal("missing directory")
		}
		return nil
	}
	var partial struct {
		View struct {
			Units map[string]Materials `json:"image_units"`
		} `json:"view"`
	}
	raw, err = creativedocument.ReadRevision(ctx, r.scope, doc, rev, []string{MaterialUnit})
	ms := view.Image.Composition.Materials
	if err != nil || json.Unmarshal(raw, &partial) != nil || ms == nil || view.Image.Composition.Version != 1 ||
		partial.View.Units[MaterialUnit] == nil || len(compareEntries(ms, partial.View.Units[MaterialUnit])) > 0 {
		t.Fatalf("bad history %v %.400s", err, raw)
	}
	return ms
}

func countRows(t *testing.T, r replay, doc, table string, want int) {
	t.Helper()
	n, err := r.scope.Count(t.Context(), table, "document_id=$2", doc)
	if err != nil || int(n) != want {
		t.Fatalf("%s got %d want %d err %v", table, n, want, err)
	}
}

func TestMaterialRoundTrip(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "0")
	r := setupReplay(t)
	ctx := WithReader(t.Context(), "composite-v1")
	doc := r.doc(t)
	a, b := savedImage(t, r), savedImage(t, r)
	if readSet(t, r, doc, 1) != nil {
		t.Fatal("legacy")
	}
	cmd := matCommand(t, doc, 0, 1, a, b)
	if _, err := creativedocument.Command(ctx, r.scope, cmd); !errors.Is(err, creativeops.ErrToolUnavailable) {
		t.Fatal(err)
	}
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	if _, err := creativedocument.Command(WithReader(ctx, "paint-v1"), r.scope, cmd); !errors.Is(err, ErrReaderUpgrade) {
		t.Fatal(err)
	}
	matDo(t, r, cmd, 2)
	matDo(t, r, cmd, 2)
	different := cmd
	different.Payload = matCommand(t, doc, 0, 1, b).Payload
	if _, err := creativedocument.Command(ctx, r.scope, different); !errors.Is(err, creativeops.ErrConflict) {
		t.Fatalf("idempotency key reused with different body: %v", err)
	}
	if _, err := creativedocument.Read(WithReader(ctx, "paint-v1"), r.scope, doc); !errors.Is(err, ErrReaderUpgrade) {
		t.Fatal(err)
	}
	if _, err := creativedocument.ReadRevision(WithReader(ctx, "paint-v1"), r.scope, doc, 1, nil); err != nil {
		t.Fatal(err)
	}
	ms := readSet(t, r, doc, 2)
	if len(ms) != 2 || ms[a.EntryID].RevisionID != *a.RevisionID {
		t.Fatal(ms)
	}
	if _, err := creativedocument.Command(ctx, r.scope, matCommand(t, doc, 0, 1, a)); err == nil {
		t.Fatal("two first writes")
	} else if e, ok := creativedocument.IsPublicConflict(err); !ok || e.Conflicts[0].Unit != MaterialUnit {
		t.Fatal(err)
	}
	countRows(t, r, doc, materialSets, 1)
	if _, err := r.db.Exec("DELETE FROM creative_assets WHERE account_id='tile-a' AND id=$1", a.Source.AssetID); err != nil {
		t.Fatal(err)
	}
	name := "战损版"
	patch := MaterialPatch{EntryID: a.EntryID, Intent: "replace", Name: &name}
	matDo(t, r, matCommand(t, doc, 2, 0, patch), 3)
	if m := readSet(t, r, doc, 3)[a.EntryID]; m.Description != *a.Description || m.Name != name || m.RevisionID != *a.RevisionID {
		t.Fatal(m)
	}
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "0")
	if err := r.command(t, doc, map[string]string{"meta": "1"}, "", map[string]any{"op": "rename", "title": "精修版"}); err != nil {
		t.Fatal(err)
	}
	if len(readSet(t, r, doc, 4)) != 2 {
		t.Fatal("lost materials")
	}
	countRows(t, r, doc, materialHolders, 3)
	countRows(t, r, doc, materialSets, 2)
	countRows(t, r, doc, "creative_document_content_refs", 6)
	if err := r.command(t, doc, nil, "4", map[string]any{"op": "restore", "revision": "1"}); err != nil {
		t.Fatal(err)
	}
	if readSet(t, r, doc, 5) != nil {
		t.Fatal("whole restore kept extension")
	}
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	matDo(t, r, cmd, 2)
	_, err := creativedocument.Command(ctx, r.scope, matCommand(t, doc, 0, 1, b))
	if e, ok := creativedocument.IsPublicConflict(err); !ok || e.Conflicts[0].Unit != "*" {
		t.Fatalf("stale first write %v", err)
	}
}

func TestMaterialCommitAndGarbageCollection(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := setupReplay(t)
	doc := r.doc(t)
	live, expired := savedImage(t, r), savedImage(t, r)
	cmd := matCommand(t, doc, 0, 1, live)
	ctx, cancel := context.WithTimeout(WithReader(t.Context(), "composite-v1"), 15*time.Second)
	defer cancel()
	collected := make(chan error, 1)
	err := r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
			return err
		}
		if _, err := creativedocument.CommandInTx(ctx, tx, creativedocument.Photographer, cmd.Payload); err != nil {
			return err
		}
		// Both sources go away. Only the first was retained by the new revision.
		if _, err := tx.Delete(ctx, "creative_assets", "id IN ($2,$3)", live.Source.AssetID, expired.Source.AssetID); err != nil {
			return err
		}
		go func() {
			report, err := r.service.Media.CollectGarbage(ctx, r.scope, creativemedia.GCDelete)
			if err == nil && report.UnheldRevisions != 1 {
				err = fmt.Errorf("unexpected released revision count %d", report.UnheldRevisions)
			}
			collected <- err
		}()
		// Observe the real conflicting transaction. No timing-based assumption
		// about how long it takes the collector to reach the write barrier.
		tick := time.NewTicker(10 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case err := <-collected:
				return fmt.Errorf("GC ran through write lock: %v", err)
			case <-ctx.Done():
				return ctx.Err()
			case <-tick.C:
				var waiting bool
				if err := r.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()))`).Scan(&waiting); err != nil {
					return err
				}
				if waiting {
					return nil
				}
			}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = <-collected; err != nil {
		t.Fatal(err)
	}
	var failure *MaterialError
	if _, err = creativedocument.Command(ctx, r.scope, matCommand(t, doc, 2, 0, expired)); !errors.As(err, &failure) || failure.Index != 0 {
		t.Fatal("accepted a collected image", err)
	}
	if ms := readSet(t, r, doc, 2); len(ms) != 1 || ms[live.EntryID].RevisionID != *live.RevisionID {
		t.Fatal("lost surviving owner")
	}
	countRows(t, r, doc, "creative_document_content_refs", 1)
}

func TestMaterialA2RollbackAndFingerprint(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := newReview(t)
	cmd := matCommand(t, r.doc, 0, 4, savedImage(t, r.replay))
	read := func(want int64) string {
		t.Helper()
		var got string
		err := r.scope.WithReadSnapshot(t.Context(), func(tx store.ReadTxAccountScope) error {
			head, err := creativedocument.ReadAtInSnapshot(t.Context(), tx, r.doc, TypeKey, 0)
			if err != nil {
				return err
			}
			d, err := decodeState(head.Content.Payload)
			if err != nil {
				return err
			}
			if head.Revision != want || pictureRevision(head.Revision, head.UnitRevs) != 4 {
				return fmt.Errorf("unexpected revision %d or picture version", head.Revision)
			}
			got = fingerprint(d, creativecanvas.ImageExportParams{Width: d.Canvas.Width, Height: d.Canvas.Height})
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	before := read(4)
	if _, err := r.db.Exec("ALTER TABLE creative_image_document_manifests ADD CONSTRAINT injected CHECK (false) NOT VALID"); err != nil {
		t.Fatal(err)
	}
	if _, err := creativedocument.Command(t.Context(), r.scope, cmd); err == nil {
		t.Fatal("accepted failed A2 hold")
	}
	if read(4) != before {
		t.Fatal("rollback failed")
	}
	countRows(t, r.replay, r.doc, materialHolders, 0)
	countRows(t, r.replay, r.doc, materialSets, 0)
	countRows(t, r.replay, r.doc, "creative_document_content_refs", 0)
	if _, err := r.db.Exec("ALTER TABLE creative_image_document_manifests DROP CONSTRAINT injected"); err != nil {
		t.Fatal(err)
	}
	matDo(t, r.replay, cmd, 5)
	if read(5) != before {
		t.Fatal("material changed export")
	}
	matDo(t, r.replay, undoMat(t, r.replay, r.doc, 5, 5), 6)
	if read(6) != before {
		t.Fatal("material undo changed export")
	}
}

func TestMaterialBatchFailureAtomic(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := setupReplay(t)
	doc := r.doc(t)
	a := savedImage(t, r)
	entries := make([]MaterialPatch, 4)
	for k := range entries {
		entries[k] = a
		entries[k].EntryID = uuid.NewString()
	}
	entries[2].Source = &MaterialSource{Kind: "asset_image", AssetID: "ccas_" + uuid.NewString(), RevisionID: *a.RevisionID}
	ctx := WithReader(t.Context(), "composite-v1")
	_, err := creativedocument.Command(ctx, r.scope, matCommand(t, doc, 0, 1, entries...))
	var failure *MaterialError
	if !errors.As(err, &failure) || failure.Index != 2 {
		t.Fatalf("expected original item %v", err)
	}
	countRows(t, r, doc, materialHolders, 0)
	countRows(t, r, doc, materialSets, 0)
	countRows(t, r, doc, "creative_document_content_refs", 0)
	entries[2].Source = a.Source
	matDo(t, r, matCommand(t, doc, 0, 1, entries...), 2)
	if len(readSet(t, r, doc, 2)) != 4 {
		t.Fatal("incorrect dedup")
	}
	countRows(t, r, doc, "creative_document_content_refs", 1)
}

func TestMaterialDirectoryHeader(t *testing.T) {
	for _, s := range []string{`null`, `{"version":2}`, `{"version":1,"materials_root_id":"invalid"}`, fmt.Sprintf(`{"version":1,"materials_root_id":%q,"new":true}`, uuid.NewString())} {
		p := creativecontent.Payload{LayeredImage: json.RawMessage(`{"schema_version":1,"composition":` + s + `}`)}
		if _, err := decodeState(p); err == nil || p.ImageDirectoryBytes() != 0 {
			t.Fatal(s)
		}
	}
}

func undoMat(t *testing.T, r replay, doc string, expected, source int64) creativeops.Command {
	return makeCommand(t, reviewJSON{"document_id": doc, "history_source_revision": decimal(source), "expected": reviewJSON{MaterialUnit: decimal(expected)}, "operations": []any{reviewJSON{"op": "restore_units", "from_revision": decimal(source - 1), "units": []string{MaterialUnit}}}})
}

func TestMaterialPersonalUndo(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := newReview(t)
	a, b := savedImage(t, r.replay), savedImage(t, r.replay)
	batch := []MaterialPatch{a, a, a, a}
	for k := 1; k < 4; k++ {
		batch[k].EntryID = uuid.NewString()
	}
	matDo(t, r.replay, matCommand(t, r.doc, 0, 4, batch...), 5)
	matDo(t, r.replay, matCommand(t, r.doc, 5, 0, b), 6)
	if err := r.command(t, r.doc, map[string]string{reviewUnit + ":pixels": "4", reviewUnit: "2", "canvas": "1"}, "", reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": r.candidate, "pixel_bounds": Bounds{Width: 256, Height: 256}}); err != nil {
		t.Fatal(err)
	}
	matDo(t, r.replay, undoMat(t, r.replay, r.doc, 6, 5), 8)
	if ms := readSet(t, r.replay, r.doc, 8); len(ms) != 1 || ms[b.EntryID].RevisionID != *b.RevisionID {
		t.Fatal(ms)
	}
	matDo(t, r.replay, undoMat(t, r.replay, r.doc, 8, 8), 9)
	if len(readSet(t, r.replay, r.doc, 9)) != 5 {
		t.Fatal("lost batch")
	}
	if err := r.scope.WithReadSnapshot(t.Context(), func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(t.Context(), tx, r.doc, TypeKey, 0)
		if err != nil {
			return err
		}
		d, err := decodeState(cur.Content.Payload)
		if err == nil && (cur.UnitRevs[reviewUnit+":pixels"] != 7 || d.Layers[0].Root != r.candidate) {
			t.Fatal("lost pixels")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for j, name := range []string{"原版", *a.Name} {
		patch := MaterialPatch{EntryID: batch[2].EntryID, Intent: "replace", Name: &name}
		matDo(t, r.replay, matCommand(t, r.doc, int64(9+j), 0, patch), int64(10+j))
	}
	if _, err := creativedocument.Command(t.Context(), r.scope, undoMat(t, r.replay, r.doc, 11, 9)); !errors.Is(err, ErrResolutionStale) {
		t.Fatal(err)
	}
	if len(readSet(t, r.replay, r.doc, 11)) != 5 {
		t.Fatal("partial reversal")
	}
}

func TestMaterialRunReversal(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := newReview(t)
	a, b := savedImage(t, r.replay), savedImage(t, r.replay)
	ctx := WithReader(t.Context(), "composite-v1")
	if _, err := creativedocument.CommandAs(ctx, r.scope, creativedocument.Actor{Kind: "agent", RunID: &r.run}, matCommand(t, r.doc, 0, 4, a)); err != nil {
		t.Fatal(err)
	}
	matDo(t, r.replay, matCommand(t, r.doc, 5, 0, b), 6)
	if _, err := r.db.Exec("UPDATE creative_content_revisions SET state='deleted' WHERE account_id='tile-a' AND id=$1", *a.RevisionID); err != nil {
		t.Fatal(err)
	}
	for j, action := range []string{"revert", "reapply"} {
		p, err := RunChanges(ctx, r.scope, r.doc, r.run, "", "", "")
		if err != nil || len(p.Entries) != 1 || p.Entries[0].Target["unit"] != MaterialUnit || p.Entries[0].Blocked != nil {
			t.Fatalf("%+v %v", p, err)
		}
		input := decisionInput{DocumentID: r.doc, RunID: r.run, PlanID: p.PlanID, At: creativeops.Revision(6 + j), Seq: p.Seq, Action: action, Scope: "entries", Keys: []string{p.Entries[0].Key}}
		receipt := makeCommand(t, input)
		for range 2 {
			if _, err = DecideRun(ctx, r.scope, receipt); err != nil {
				t.Fatal(action, err)
			}
		}
		ms := readSet(t, r.replay, r.doc, int64(7+j))
		if len(ms) != 1+j || ms[b.EntryID].RevisionID != *b.RevisionID {
			t.Fatal(ms)
		}
	}
}

func TestMaterialOwnershipAndPurge(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := setupReplay(t)
	a, b := r.doc(t), r.doc(t)
	v := savedImage(t, r)
	for _, doc := range []string{a, b} {
		matDo(t, r, matCommand(t, doc, 0, 1, v), 2)
	}
	if err := r.command(t, a, map[string]string{MaterialUnit: "2"}, "", reviewJSON{"op": removeMaterial, "entry_id": v.EntryID}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.db.Exec("DELETE FROM creative_assets WHERE account_id='tile-a' AND id=$1", v.Source.AssetID); err != nil {
		t.Fatal(err)
	}
	if err := r.scope.CheckCreativeTextReferences(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := r.db.Exec("DELETE FROM creative_document_content_refs WHERE account_id='tile-a' AND document_id=$1 AND revision=2", a); err != nil {
		t.Fatal(err)
	}
	if err := r.scope.CheckCreativeTextReferences(t.Context()); !errors.Is(err, store.ErrCreativeTextReferences) {
		t.Fatalf("missing historical holder: %v", err)
	}
	if _, err := r.db.Exec("INSERT INTO creative_document_content_refs(account_id,document_id,revision,content_revision_id) VALUES ('tile-a',$1,2,$2)", a, *v.RevisionID); err != nil {
		t.Fatal(err)
	}
	if report := r.gc(t); report.UnheldRevisions != 0 {
		t.Fatal(report)
	}
	r.trashAndPurge(t, a, 0)
	countRows(t, r, a, materialSets, 0)
	countRows(t, r, a, materialHolders, 0)
	if report := r.gc(t); report.UnheldRevisions != 0 {
		t.Fatal(report)
	}
	if readSet(t, r, b, 2)[v.EntryID].RevisionID != *v.RevisionID {
		t.Fatal("lost shared asset")
	}
	r.trashAndPurge(t, b, 0)
	if report := r.gc(t); report.UnheldRevisions != 1 {
		t.Fatal(report)
	}
}

func TestMaterialRollbackAndConcurrentCreate(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := setupReplay(t)
	doc := r.doc(t)
	a, b := savedImage(t, r), savedImage(t, r)
	for _, table := range []string{materialSets, "creative_document_content_refs", materialHolders, "creative_image_actions", "creative_operation_receipts"} {
		var ok bool
		if err := r.db.QueryRow("SELECT to_regclass($1) IS NOT NULL", table).Scan(&ok); err != nil || !ok {
			t.Fatalf("missing test target %s %v", table, err)
		}
		if _, err := r.db.Exec("ALTER TABLE " + table + " ADD CONSTRAINT injected CHECK(false) NOT VALID"); err != nil {
			t.Fatal(err)
		}
		if _, err := creativedocument.Command(t.Context(), r.scope, matCommand(t, doc, 0, 1, a)); err == nil {
			t.Fatalf("%s rollback missed", table)
		}
		if _, err := r.db.Exec("ALTER TABLE " + table + " DROP CONSTRAINT injected"); err != nil {
			t.Fatal(err)
		}
		if readSet(t, r, doc, 1) != nil {
			t.Fatal("partial directory")
		}
		countRows(t, r, doc, materialHolders, 0)
		countRows(t, r, doc, materialSets, 0)
		countRows(t, r, doc, "creative_document_content_refs", 0)
	}
	requests := []creativeops.Command{matCommand(t, doc, 0, 1, a), matCommand(t, doc, 0, 1, b)}
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, cmd := range requests {
		go func() {
			<-start
			_, e := creativedocument.Command(t.Context(), r.scope, cmd)
			results <- e
		}()
	}
	close(start)
	var winners, conflicts int
	for range 2 {
		err := <-results
		if err == nil {
			winners++
		} else if e, ok := creativedocument.IsPublicConflict(err); ok && e.Conflicts[0].Unit == MaterialUnit {
			conflicts++
		} else {
			t.Fatal(err)
		}
	}
	if winners != 1 || conflicts != 1 || len(readSet(t, r, doc, 2)) != 1 {
		t.Fatal(winners, conflicts)
	}
	countRows(t, r, doc, materialSets, 1)
}

func TestMaterialDerivativeAndSourceChange(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := setupReplay(t)
	doc := r.doc(t)
	a, x, y := savedImage(t, r), savedImage(t, r), savedImage(t, r)
	matDo(t, r, matCommand(t, doc, 0, 1, a), 2)
	flag := true
	patch := MaterialPatch{Intent: "replace", EntryID: a.EntryID, RevisionID: x.RevisionID, AsDerivative: &flag}
	matDo(t, r, matCommand(t, doc, 2, 0, patch), 3)
	current := readSet(t, r, doc, 3)[a.EntryID]
	if current.DerivedFrom != *a.RevisionID || current.RevisionID != *x.RevisionID || *current.Source != *a.Source {
		t.Fatal(current)
	}
	patch.AsDerivative, patch.RevisionID, patch.Source = nil, y.RevisionID, y.Source
	matDo(t, r, matCommand(t, doc, 3, 0, patch), 4)
	if current = readSet(t, r, doc, 4)[a.EntryID]; current.DerivedFrom != "" || *current.Source != *y.Source {
		t.Fatal(current)
	}
	matDo(t, r, undoMat(t, r, doc, 4, 4), 5)
	if current = readSet(t, r, doc, 5)[a.EntryID]; current.DerivedFrom != *a.RevisionID || *current.Source != *a.Source {
		t.Fatal(current)
	}
}

func TestMaterialCardOnlyDerivative(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	ctx := t.Context()
	r := setupReplay(t)
	doc := r.doc(t)
	a, b, c := savedImage(t, r), savedImage(t, r), savedImage(t, r)
	cardID, saveCard := materialCardWriter(t, r)
	card := saveCard(a, b)
	matDo(t, r, matCommand(t, doc, 0, 1, c), 2)
	if _, err := r.db.Exec("DELETE FROM creative_assets WHERE id=$1", b.Source.AssetID); err != nil {
		t.Fatal(err)
	}
	yes := true
	patch := MaterialPatch{Intent: "replace", EntryID: c.EntryID, RevisionID: b.RevisionID, AsDerivative: &yes}
	if _, err := creativedocument.Command(WithReader(ctx, "composite-v1"), r.scope, matCommand(t, doc, 2, 0, patch)); err == nil {
		t.Fatal("unverified view")
	}
	patch.Source = &MaterialSource{Kind: "character_view", CardRevisionID: card, AssetID: cardID, ViewIndex: 2, View: "detail"}
	matDo(t, r, matCommand(t, doc, 2, 0, patch), 3)
	got := readSet(t, r, doc, 3)[c.EntryID]
	if got.DerivedFrom != *c.RevisionID || got.RevisionID != *b.RevisionID || *got.Source != *c.Source {
		t.Fatal(got)
	}
}

func TestMaterialCardVersionAndAccounts(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	ctx := t.Context()
	r := setupReplay(t)
	doc, other := r.doc(t), r.doc(t)
	a, b, c := savedImage(t, r), savedImage(t, r), savedImage(t, r)
	cardID, saveCard := materialCardWriter(t, r)
	card := saveCard(a, b)
	item := b
	item.Source = &MaterialSource{Kind: "character_view", CardRevisionID: card, AssetID: cardID, ViewIndex: 2, View: "detail"}
	for _, d := range []string{doc, other} {
		matDo(t, r, matCommand(t, d, 0, 1, item), 2)
		countRows(t, r, d, "creative_document_content_refs", 1)
	}
	if _, err := creativedocument.Read(ctx, r.other, doc); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal("foreign document", err)
	}
	if _, err := creativedocument.Command(ctx, r.other, matCommand(t, doc, 0, 1, item)); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal("foreign write", err)
	}
	attempts := []MaterialPatch{item, item, item}
	attempts[0].Source = &MaterialSource{Kind: "character_view", CardRevisionID: card, AssetID: cardID, ViewIndex: 1, View: "detail"}
	attempts[1].Source = &MaterialSource{Kind: "character_view", CardRevisionID: card, AssetID: cardID, ViewIndex: 2, View: "front"}
	attempts[2].RevisionID = &card
	for _, bad := range attempts {
		bad.EntryID = uuid.NewString()
		if _, err := creativedocument.Command(ctx, r.scope, matCommand(t, doc, 2, 0, bad)); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("forged view", err)
		}
	}
	v2 := saveCard(b, a)
	replace := MaterialPatch{Intent: "replace", EntryID: item.EntryID, RevisionID: b.RevisionID, Source: &MaterialSource{Kind: "character_view", CardRevisionID: v2, AssetID: cardID, ViewIndex: 1, View: "detail"}}
	matDo(t, r, matCommand(t, doc, 2, 0, replace), 3)
	if readSet(t, r, other, 2)[item.EntryID].Source.CardRevisionID != card {
		t.Fatal("followed replacement")
	}
	v3 := saveCard(c, a)
	pick := replace
	pick.RevisionID = c.RevisionID
	pick.Source = &MaterialSource{Kind: "character_view", CardRevisionID: v3, AssetID: cardID, ViewIndex: 1, View: "detail"}
	saveCard(b, c)
	var invalid *MaterialError
	if _, err := creativedocument.Command(ctx, r.scope, matCommand(t, doc, 3, 0, pick)); !errors.Is(err, creativecontent.ErrNotFound) || !errors.As(err, &invalid) || invalid.Index != 0 {
		t.Fatalf("unexpected stale card result %v (%v)", err, errors.Unwrap(err))
	}
	if retained := readSet(t, r, doc, 3)[item.EntryID]; retained.Source.CardRevisionID != v2 || retained.RevisionID != *b.RevisionID {
		t.Fatal(retained)
	}
	countRows(t, r, doc, "creative_document_content_refs", 2)
}

func TestMaterialValidationAndEmptyDirectory(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	ctx := t.Context()
	r := setupReplay(t)
	doc := r.doc(t)
	v := savedImage(t, r)
	for _, bad := range []creativeops.Command{
		matCommand(t, doc, 0, 0, v),
		makeCommand(t, reviewJSON{"document_id": doc, "expected": reviewJSON{}, "operations": []any{reviewJSON{"op": putMaterial, "base_document_revision": "1", "entries": []any{v}}}}),
		makeCommand(t, reviewJSON{"document_id": doc, "expected": reviewJSON{MaterialUnit: nil, "meta": "1"}, "operations": []any{
			reviewJSON{"op": putMaterial, "base_document_revision": "1", "entries": []any{v}}, reviewJSON{"op": "rename", "title": "不得混写"}}}),
	} {
		if _, err := creativedocument.Command(ctx, r.scope, bad); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal(err)
		}
	}
	matDo(t, r, matCommand(t, doc, 0, 1, v), 2)
	for _, value := range []any{nil, 123} {
		if err := r.command(t, doc, map[string]string{MaterialUnit: "2"}, "", reviewJSON{"op": putMaterial, "entries": []any{reviewJSON{"intent": "replace", "entry_id": v.EntryID, "description": value}}}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal(err)
		}
	}
	blank := ""
	matDo(t, r, matCommand(t, doc, 2, 0, MaterialPatch{EntryID: v.EntryID, Intent: "replace", Description: &blank}), 3)
	matDo(t, r, undoMat(t, r, doc, 3, 3), 4)
	matDo(t, r, undoMat(t, r, doc, 4, 2), 5)
	if ms := readSet(t, r, doc, 5); ms == nil || len(ms) != 0 {
		t.Fatal("missing empty directory")
	}
	if _, err := creativedocument.Command(ctx, r.scope, matCommand(t, doc, 5, 0, v)); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("identity reuse", err)
	}
	if _, err := creativedocument.Read(WithReader(ctx, "paint-v1"), r.scope, doc); !errors.Is(err, ErrReaderUpgrade) {
		t.Fatal("old page got empty directory", err)
	}
}

// An assistant run can contain both kinds of work, although one command
// cannot mix them. A single compensation must retain both kinds of evidence.
func TestMaterialMixedRunDecision(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	ctx := WithReader(t.Context(), "composite-v1")
	r := newReview(t)
	actor := creativedocument.Actor{Kind: "agent", RunID: &r.run}
	a := savedImage(t, r.replay)
	rename := makeCommand(t, reviewJSON{"document_id": r.doc, "expected": reviewJSON{reviewUnit: "2"}, "operations": []any{reviewJSON{
		"op": "update_layers", "layers": []any{reviewJSON{"id": reviewLayerID, "name": "手修版"}}}}})
	for _, cmd := range []creativeops.Command{matCommand(t, r.doc, 0, 4, a), rename} {
		if _, err := creativedocument.CommandAs(ctx, r.scope, actor, cmd); err != nil {
			t.Fatal(err)
		}
	}
	plan, err := RunChanges(ctx, r.scope, r.doc, r.run, "", "", "")
	if err != nil || plan.UndoAll == nil || len(plan.UndoAll.Keys) != 2 {
		t.Fatalf("missing mixed plan: %v %+v", err, plan.Entries)
	}
	d := decisionInput{DocumentID: r.doc, RunID: r.run, PlanID: plan.PlanID, At: 6, Seq: plan.Seq, Scope: "run", Action: "revert", Keys: plan.UndoAll.Keys}
	if _, err = DecideRun(ctx, r.scope, makeCommand(t, d)); err != nil {
		t.Fatal(err)
	}
	if ms := readSet(t, r.replay, r.doc, 7); len(ms) != 0 {
		t.Fatal("still retained", ms)
	}
	var raw []byte
	if err = r.scope.QueryRow(ctx, "creative_image_actions", "field_writes", "document_id=$2 AND revision=7", r.doc).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var fields map[string][]string
	if err = json.Unmarshal(raw, &fields); err != nil || !slices.Equal(fields[MaterialUnit], []string{a.EntryID}) || !slices.Contains(fields[reviewUnit], "name") {
		t.Fatal("incomplete evidence", string(raw), err)
	}
}

func materialCardWriter(t *testing.T, r replay) (string, func(MaterialPatch, MaterialPatch) string) {
	ctx := t.Context()
	reference := savedImage(t, r)
	cardID := "ccas_" + uuid.NewString()
	base := ""
	saveCard := func(front, detail MaterialPatch) string {
		t.Helper()
		var id string
		err := r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
				return err
			}
			card := creativecontent.CharacterPayload{Name: "机械剑", Appearance: "左手剑", Sources: []creativecontent.CharacterSource{{ContentRevisionID: *reference.RevisionID}}, Views: []creativecontent.CharacterView{
				{View: "detail", ContentRevisionID: *front.RevisionID}, {View: "detail", ContentRevisionID: *detail.RevisionID},
			}}
			_, err := creativecontent.WriteCharacterAndRetain(ctx, tx, card, base, func(rev creativecontent.Revision) error {
				id = rev.ID
				if base != "" {
					_, err := tx.Update(ctx, "creative_assets", "content_revision_id=$2,revision=revision+1", "id=$3", rev.ID, cardID)
					return err
				}
				base = rev.ContentID
				return tx.Insert(ctx, "creative_assets", []string{"id", "kind", "title", "normalized_title", "content_id", "content_revision_id"}, cardID, rev.Kind, "机械剑", "机械剑", rev.ContentID, rev.ID)
			})
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	return cardID, saveCard
}
