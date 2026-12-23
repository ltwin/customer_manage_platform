package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestLayeredLibraryRoundTrip(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := newReview(t)
	patch := savedImage(t, r.replay)
	matDo(t, r.replay, matCommand(t, r.doc, 0, 4, patch), 5)
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	save := creativecanvas.SaveNodeInput{CanvasID: r.canvas, NodeID: r.node, ExpectedDataRevision: 1, ExpectedDocumentRevision: 3, Target: creativelibrary.ImportTarget{Title: "光效"}}
	if _, err := creativecanvas.SaveNodeToLibrary(ctx, r.scope, makeCommand(t, save)); err == nil {
		t.Fatal("saved stale document")
	}
	save.ExpectedDocumentRevision = 5
	receipt, err := creativecanvas.SaveNodeToLibrary(ctx, r.scope, makeCommand(t, save))
	must(err)
	var asset creativelibrary.AssetResult
	must(json.Unmarshal(receipt.Outcome.Response, &asset))
	ref := creativelibrary.AssetReference{ID: asset.ID, Revision: asset.Revision, ContentRevisionID: asset.ContentRevisionID}
	second, err := creativecanvas.SaveNodeToLibrary(ctx, r.scope, makeCommand(t, save))
	must(err)
	var reused creativelibrary.AssetResult
	must(json.Unmarshal(second.Outcome.Response, &reused))
	if !reused.Reused || reused.ID != asset.ID {
		t.Fatal("saved the same snapshot twice")
	}
	card, err := creativelibrary.GetAsset(ctx, r.scope, asset.ID)
	must(err)
	if card.LayeredImage == nil || card.LayeredImage.Count != 2 || card.Content != nil {
		t.Fatalf("bad summary %+v", card)
	}
	if _, err = creativelibrary.GetAsset(ctx, r.other, asset.ID); err == nil {
		t.Fatal("cross-account read")
	}
	must(r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, _, err := tx.AdvanceImagePreview(ctx, r.doc, 4, *patch.RevisionID)
		return err
	}))
	r.trashAndPurge(t, r.doc, 3)
	page, err := creativelibrary.SearchAssets(ctx, r.scope, creativelibrary.Search{Kind: TypeKey, Limit: 10})
	must(err)
	if len(page.Items) != 1 || page.Items[0].LayeredImage.Preview == nil || *page.Items[0].LayeredImage.Preview != *patch.RevisionID {
		t.Fatal("missing saved preview")
	}
	_, err = r.db.Exec("UPDATE creative_image_tiles SET staged_expires_at=now()-interval '1 hour' WHERE account_id='tile-a'")
	must(err)
	r.gc(t)
	project, err := creativecanvas.CreateProject(ctx, r.scope, makeCommand(t, creativecanvas.CreateProjectInput{Name: "另一工程"}))
	must(err)
	var p creativecanvas.ProjectResult
	must(json.Unmarshal(project.Outcome.Response, &p))
	node := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.AddNode(ctx, r.scope, makeCommand(t, creativecanvas.AddNodeInput{CanvasID: p.CanvasID, NodeID: node, TypeKey: NodeTypeKey, Title: "光效", ExpectedTopologyRevision: 1, Asset: &ref}))
	must(err)
	var doc string
	must(r.scope.QueryRow(ctx, "creative_nodes", "document_id", "id=$2", node).Scan(&doc))
	if len(readSet(t, r.replay, doc, 1)) != 1 {
		t.Fatal("lost material directory")
	}
	if doc == r.doc {
		t.Fatal("relinked original")
	}
	op := reviewJSON{"op": "import_layered_asset", "layered_asset": ref, "drop_x": 960, "drop_y": 540}
	must(r.command(t, doc, map[string]string{"layers": "1", "canvas": "1"}, "", op))
	if err = r.command(t, doc, map[string]string{"layers": "1", "canvas": "1"}, "", op); err == nil {
		t.Fatal("stale import")
	}
	must(r.command(t, doc, map[string]string{"layers": "2", "canvas": "1"}, "", op))
	_, err = creativelibrary.Trash(ctx, r.scope, makeCommand(t, creativelibrary.AssetVersion{ID: asset.ID, Revision: 1}))
	must(err)
	_, err = creativelibrary.Purge(ctx, r.scope, makeCommand(t, creativelibrary.AssetVersion{ID: asset.ID, Revision: 2}))
	must(err)
	r.gc(t)
	must(r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		cur, err := creativedocument.ReadCurrentInTx(ctx, tx, doc, TypeKey)
		if err != nil {
			return err
		}
		d, err := decodeState(cur.Content.Payload)
		if err != nil {
			return err
		}
		ls := d.Layers
		if len(ls) != 8 || ls[0].Root != r.head || ls[2].Kind != "group" || ls[2].Blend != "normal" || ls[3].Root != r.head || ls[3].Parent == nil || *ls[3].Parent != ls[2].ID || ls[3].ID == ls[6].ID {
			t.Errorf("bad copy: %+v", ls)
		}
		return nil
	}))
	if err = r.command(t, doc, map[string]string{"layers": "3", "canvas": "1"}, "", op); err == nil {
		t.Fatal("imported a purged asset")
	}
	must(r.command(t, doc, map[string]string{"layers": "3", "canvas": "1", reviewUnit: "1"}, "", reviewJSON{"op": "update_layers", "layers": []any{reviewJSON{"id": reviewLayerID, "name": "仍可编辑"}}}))
	r.trashAndPurge(t, doc, 2)
	if report := r.gc(t); report.ReclaimableBlobs != 2 {
		t.Fatalf("last two shared tiles still held after purge: %+v", report)
	}
}

func TestLayeredLibraryGroupStructure(t *testing.T) {
	dest, src := testState(), testState()
	folder, pixel, adjustment := exampleLayer(0), exampleLayer(1), adjustedLayer(t, 2, curvesJSON)
	folder.Kind, folder.Blend = "group", "pass_through"
	pixel.Parent, adjustment.Parent = &folder.ID, &folder.ID
	pixel.Blend, pixel.Visible, pixel.Opacity = "screen", false, .6
	adjustment.Clipped = true
	adjustment.Mask = &LayerMask{Enabled: true, Density: .75, Default: "black", Feather: 2}
	src.Layers = []Layer{folder, pixel, adjustment}
	x, y := 4000, 3900
	ids := dest.appendAssetGroup(src, "灯光", layerImport{X: &x, Y: &y})
	if err := dest.validate(); err != nil {
		t.Fatal(err)
	}
	outer, inner, base, curve := dest.Layers[1], dest.Layers[2], dest.Layers[3], dest.Layers[4]
	if outer.Blend != "normal" || inner.Blend != "pass_through" || *inner.Parent != outer.ID || *curve.Parent != ids[folder.ID] ||
		base.Visible || base.Opacity != .6 || base.Blend != "screen" || *base.Parent != inner.ID || !curve.Clipped ||
		curve.Adjustment != adjustment.Adjustment || *curve.Mask != *adjustment.Mask || curve.X != -96 || curve.Y != -196 || base.X != curve.X || base.Y != curve.Y {
		t.Fatal("nested clipping, mask, positioning or editing properties changed")
	}
}

func TestLayeredLibraryPendingOrigin(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	img := savedImage(t, r.replay)
	photo := "cwnode_" + uuid.NewString()
	pending := "cwnode_" + uuid.NewString()
	blank := "cwnode_" + uuid.NewString()
	options, err := json.Marshal(reviewJSON{"source_origin": SourceOrigin{CanvasID: r.canvas, NodeID: photo, RevisionID: *img.RevisionID}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = creativecanvas.ApplyCommands(ctx, r.scope, makeCommand(t, creativecanvas.BatchInput{
		CanvasID: r.canvas, ExpectedTopologyRevision: 2, Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: photo, TypeKey: "core.image", Asset: &creativelibrary.AssetReference{ID: img.Source.AssetID, Revision: 1, ContentRevisionID: *img.RevisionID}},
		}}))
	if err != nil {
		t.Fatal(err)
	}
	_, err = creativecanvas.ApplyCommands(ctx, r.scope, makeCommand(t, creativecanvas.BatchInput{
		CanvasID: r.canvas, ExpectedTopologyRevision: 3, Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: pending, TypeKey: NodeTypeKey, DocumentOptions: options},
			{Type: "add_node", NodeID: blank, TypeKey: NodeTypeKey},
		}}))
	if err != nil {
		t.Fatal(err)
	}
	save := func(node string) error {
		_, err := creativecanvas.SaveNodeToLibrary(ctx, r.scope, makeCommand(t, creativecanvas.SaveNodeInput{
			CanvasID: r.canvas, NodeID: node, ExpectedDataRevision: 1, ExpectedDocumentRevision: 1, Target: creativelibrary.ImportTarget{Title: "test"},
		}))
		return err
	}
	if err = save(pending); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("pending source: %v", err)
	}
	if err = save(blank); err != nil {
		t.Fatalf("intentional blank: %v", err)
	}
	page, err := creativelibrary.SearchAssets(ctx, r.scope, creativelibrary.Search{Kind: TypeKey, Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("want exactly one asset: %d, %v", len(page.Items), err)
	}
}
