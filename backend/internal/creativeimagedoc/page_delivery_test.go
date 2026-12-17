package creativeimagedoc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestPageDeliveryInspectionBounds(t *testing.T) {
	layer := agentTestLayer(testAgentA, 0)
	layer.Mask = &LayerMask{Default: "white", Density: 1, Enabled: true}
	p := PageRequest{Kind: "inspect_image", RunStep: RunStep{DocumentID: "doc"}, Base: agentTestDoc(t, layer), Scope: agentScope{layers: map[string]bool{testAgentA: true}}}
	p.Base.Revision = 2
	check := func(fields string, valid bool) deliveryInput {
		t.Helper()
		p.Raw = agentTestInputs(t, `{"document_id":"doc","based_on_revision":"2",`+fields+`}`)[0]
		plan, err := preparePageDelivery(t.Context(), store.TxAccountScope{}, p)
		if !valid {
			if !errors.Is(err, creativeops.ErrValidation) {
				t.Fatal(fields, err)
			}
			return deliveryInput{}
		}
		var in deliveryInput
		if err != nil || json.Unmarshal(plan.Input, &in) != nil {
			t.Fatal(fields, err)
		}
		return in
	}
	in := check(`"view":"mask","layer_id":"@a","rect":{"x":240,"y":170,"width":60,"height":30},"zoom":10000`, true)
	if in.Width != 2048 || in.Height != 1024 || in.Rect.X != 240 {
		t.Fatalf("unexpected clipping %+v", in)
	}
	for _, bad := range []string{
		`"zoom":0`, `"zoom":null`, `"run_in_background":false`, `"view":"layer","layer_id":"@b"`, `"layer_id":"@a"`,
		`"view":"mask"`, `"rect":{"x":null,"y":0,"width":1,"height":1}`, `"rect":{"y":0,"width":1,"height":1}`,
		`"rect":{"x":9223372036854775807,"y":0,"width":1,"height":1}`, `"rect":{"x":0,"y":0,"width":1,"height":201}`,
	} {
		check(bad, false)
	}
}

// Stage a PNG through the real decoder and immutable local media store.
func stageDelivery(t *testing.T, r reviewFixture, target creativestaging.ImageExportTarget) string {
	t.Helper()
	ctx := t.Context()
	var imageBytes bytes.Buffer
	if err := png.Encode(&imageBytes, image.NewNRGBA(image.Rect(0, 0, target.OutputWidth, target.OutputHeight))); err != nil {
		t.Fatal(err)
	}
	upload := "ccup_" + uuid.NewString()
	prepared, err := r.service.Media.PrepareGeneratedMedia(ctx, r.scope, upload, "image", "image/png", int64(imageBytes.Len()), true, func(context.Context) (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(imageBytes.Bytes())), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(reviewJSON{"kind": "staged", "image_export": target})
	if err != nil {
		t.Fatal(err)
	}
	err = r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
			return err
		}
		_, err := r.service.Media.CommitGeneratedMediaInTx(ctx, tx, prepared, func(rev creativecontent.Revision) error {
			return tx.Insert(ctx, "creative_upload_candidates", []string{"id", "upload_id", "content_id", "content_revision_id", "state", "reason", "target_snapshot", "original_name", "declared_kind", "expires_at"}, "ccuc_"+uuid.NewString(), upload, rev.ContentID, rev.ID, "pending", "staged", json.RawMessage(raw), "inspect.png", "image", time.Now().Add(time.Hour))
		})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return upload
}

func TestPageDeliveryAdoption(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	var p PageRequest
	var plan PagePlan
	var target creativestaging.ImageExportTarget
	prepare := func(kind string, fields reviewJSON) error {
		p = PageRequest{RunStep: RunStep{DocumentID: r.doc, RunID: r.run}, CanvasID: r.canvas, NodeID: r.node, JobID: "cijob_" + uuid.NewString(), Kind: kind, Generation: 2}
		return r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
				return err
			}
			var err error
			p.Base, err = lockRun(ctx, tx, r.doc, r.run)
			if err != nil {
				return err
			}
			fields["document_id"], fields["based_on_revision"] = p.DocumentID, decimal(p.Base.Revision)
			p.Raw, err = json.Marshal(fields)
			if err != nil {
				return err
			}
			plan, err = preparePageDelivery(ctx, tx, p)
			if err != nil {
				return err
			}
			var recipe deliveryInput
			if err = json.Unmarshal(plan.Input, &recipe); err != nil {
				return err
			}
			target = recipe.asExport(p, "").target()
			target.JobID, target.JobKind, target.Generation = p.JobID, p.Kind, p.Generation
			return nil
		})
	}
	var out map[string]any
	adopt := func(id string) error {
		return r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
				return err
			}
			resp, err := adoptPageDelivery(ctx, tx, p, plan, json.RawMessage(`{"upload_id":"`+id+`"}`))
			if err != nil {
				return err
			}
			out = resp.(map[string]any)
			return nil
		})
	}
	if err := prepare("inspect_image", reviewJSON{"rect": Bounds{X: 100, Y: 30, Width: 24, Height: 12}}); err != nil {
		t.Fatal(err)
	}
	id := stageDelivery(t, r, target)
	if _, err := Preview(ctx, r.scope, makeCommand(t, PreviewInput{DocumentID: r.doc, Revision: 4, UploadID: id})); !errors.Is(err, creativestaging.ErrUnavailable) {
		t.Fatal("preview hijack", err)
	}
	p.Generation++
	if err := adopt(id); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("stale generation", err)
	}
	p.Generation--
	if err := adopt(id); err != nil || out["width"] != 24 || out["height"] != 12 || out["content_revision_id"] == nil {
		t.Fatal(err, out)
	}
	if ok, err := r.scope.Exists(ctx, "creative_image_document_previews", "document_id=$2", r.doc); err != nil || ok {
		t.Fatal("inspection updated preview", err)
	}
	if err := prepare("export_image", reviewJSON{"mode": "new_node", "format": "jpeg"}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("no matte", err)
	}
	if err := prepare("export_image", reviewJSON{"mode": "new_node", "format": "jpeg", "matte_color": "#abcdef"}); err != nil || !strings.Contains(plan.Approval, "#abcdef") {
		t.Fatal("no confirmation", err, plan)
	}
	if err := prepare("export_image", reviewJSON{"mode": "new_node", "format": "webp"}); err != nil {
		t.Fatal(err)
	}
	target.ExpectedMime = "image/png"
	if err := adopt(stageDelivery(t, r, target)); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(err.Error(), "PNG") {
		t.Fatal("wrong format", err)
	}
	if err := prepare("export_image", reviewJSON{"mode": "new_node", "format": "png"}); err != nil || plan.Approval != "" {
		t.Fatal(err)
	}
	if err := adopt(stageDelivery(t, r, target)); err != nil || out["actual_format"] != "png" {
		t.Fatal(err, out)
	}
	source := out["node_id"].(string)
	if source == r.node || source == "" {
		t.Fatal("no new node")
	}
	opts, _ := json.Marshal(reviewJSON{"source_origin": SourceOrigin{CanvasID: r.canvas, NodeID: source, RevisionID: out["content_revision_id"].(string)}})
	apply := func(action creativecanvas.Action) {
		t.Helper()
		c, err := creativecanvas.GetCanvas(ctx, r.scope, r.canvas)
		if err != nil {
			t.Fatal(err)
		}
		_, err = creativecanvas.ApplyCommands(ctx, r.scope, makeCommand(t, creativecanvas.BatchInput{CanvasID: r.canvas, ExpectedTopologyRevision: c.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(c), Actions: []creativecanvas.Action{action}}))
		if err != nil {
			t.Fatal(err)
		}
	}
	r.node = "cwnode_" + uuid.NewString()
	apply(creativecanvas.Action{Type: "add_node", NodeID: r.node, TypeKey: NodeTypeKey, DocumentOptions: opts})
	if err := r.scope.QueryRow(ctx, "creative_nodes", "document_id", "id=$2", r.node).Scan(&r.doc); err != nil {
		t.Fatal(err)
	}
	_, err := creativedocument.CommandAs(ctx, r.scope, creativedocument.Photographer, makeCommand(t, reviewJSON{"document_id": r.doc, "expected": reviewJSON{"layers": "1"}, "operations": []any{reviewJSON{"op": "add_layers", "layers": []Layer{agentTestLayer(testAgentA, 0)}}}}))
	if err != nil {
		t.Fatal(err)
	}
	if err = prepare("export_image", reviewJSON{"mode": "writeback_source", "format": "png", "source_node_id": source}); err != nil || !strings.Contains(plan.Approval, source) {
		t.Fatal(err, plan)
	}
	apply(creativecanvas.Action{Type: "clear_content", NodeID: source})
	if err = adopt(stageDelivery(t, r, target)); !errors.Is(err, creativeops.ErrConflict) {
		t.Fatal("source overwritten", err)
	}
}
