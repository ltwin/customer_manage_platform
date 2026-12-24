package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const imageHintLayer = "lyr_0123456789ABCDEFGHIJK"

func setupImageHint(t *testing.T, vision bool) (*fixture, Conversation, string, string) {
	t.Helper()
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = vision })
	f.service.SetImageReader(testImageReader{})
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	f.accountConsent(f.alice, false)
	node := "cwnode_" + uuid.NewString()
	_, err := creativecanvas.AddNode(t.Context(), f.alice, command(t, creativecanvas.AddNodeInput{CanvasID: f.canvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, Title: "底图", ExpectedTopologyRevision: 1}))
	if err != nil {
		t.Fatal(err)
	}
	var doc string
	if err = f.alice.QueryRow(t.Context(), "creative_nodes", "document_id", "id=$2", node).Scan(&doc); err != nil {
		t.Fatal(err)
	}
	layer := creativeimagedoc.Layer{ID: imageHintLayer, Kind: "pixel", Name: "原图", Visible: true, Color: "none", Blend: "normal", Fill: 1, Opacity: 1}
	f.writeScene(creativedocument.Photographer, doc, []string{"layers"}, map[string]any{"op": "add_layers", "layers": []creativeimagedoc.Layer{layer}})
	return f, c, doc, node
}

func imageHintPayload(c Conversation, doc string) map[string]any {
	return map[string]any{
		"conversation_id": c.ID, "model_key": testModelKey,
		"instruction":   Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: "看看这里"}}},
		"image_context": map[string]any{"document_id": doc, "revision": "2", "target": "image", "layer_ids": []string{imageHintLayer}},
	}
}

func TestImageContextValidation(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	box := creativeimagedoc.Bounds{Width: 1, Height: 1}
	for _, bad := range []map[string]any{
		{"brush_hint": nil}, {"brush_hint": map[string]any{"tool": "brush", "settings": map[string]any{"url": "http://invalid"}}},
		{"revision": 2}, {"revision": "0"}, {"revision": "02"}, {"target": "mask"}, {"target": "pixels"},
		{"layer_ids": nil}, {"layer_ids": []string{imageHintLayer, imageHintLayer}}, {"layer_ids": []string{"lyr_000000000000000000000"}},
		{"selection_input_id": nil}, {"selection_input_id": ""}, {"unknown": true}, {"selection_input_id": "input_forged"},
		{"selection_snapshot": uuid.NewString() + ":" + uuid.NewString()},
		{"selection_bounds": box, "selection_snapshot": "unknown"},
		{"selection_bounds": nil}, {"selection_bounds": map[string]any{"y": 0, "width": 1, "height": 1}},
		{"selection_bounds": map[string]any{"x": nil, "y": 0, "width": 1, "height": 1}},
		{"selection_bounds": creativeimagedoc.Bounds{X: -1, Width: 1, Height: 1}},
		{"selection_bounds": creativeimagedoc.Bounds{Y: 1080, Width: 1, Height: 1}},
		{"selection_bounds": creativeimagedoc.Bounds{Height: 1}},
		{"selection_bounds": box, "selection_input_id": "input_forged"},
		{"selection_bounds": box, "resolution_id": "conflict"},
		{"revision": "1"}, {"document_id": "another"},
	} {
		p := imageHintPayload(c, doc)
		for k, v := range bad {
			p["image_context"].(map[string]any)[k] = v
		}
		_, err := f.service.CreateRun(t.Context(), f.alice, command(t, p))
		if !errors.Is(err, creativeops.ErrValidation) && !errors.Is(err, ErrNotFound) && !errors.Is(err, creativecanvas.ErrVersionConflict) {
			t.Fatalf("%v: %v", bad, err)
		}
	}
	p := imageHintPayload(c, doc)
	p["scene_context"] = map[string]any{"document_id": "scene", "selected_object_ids": []string{}}
	if _, err := f.service.CreateRun(t.Context(), f.alice, command(t, p)); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal(err)
	}
	p = imageHintPayload(c, doc)
	p["image_context"] = nil
	if _, err := f.service.CreateRun(t.Context(), f.alice, command(t, p)); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal(err)
	}
	// An empty selection of layers is a valid hint for a blank canvas.
	p = imageHintPayload(c, doc)
	p["image_context"].(map[string]any)["layer_ids"] = []string{}
	if _, err := f.service.CreateRun(t.Context(), f.alice, command(t, p)); err != nil {
		t.Fatal(err)
	}
}

func TestImageContextSelectionHintWithoutGrant(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	ctx := t.Context()
	p := imageHintPayload(c, doc)
	hint := p["image_context"].(map[string]any)
	hint["layer_ids"] = []string{}
	hint["brush_hint"] = json.RawMessage(`{"tool":"brush","settings":{"preset":{"id":"round-soft","version":2},"size":42,"hardness":10,"spacing":22,"flow":80,"opacity":65,"smoothing":0,"pressureSize":true,"pressureOpacity":false,"aspect":0.2,"angle_deg":-25,"follow":true},"dynamics":{"end_px":14},"color":"#22ACDE"}`)
	hint["selection_bounds"] = creativeimagedoc.Bounds{X: 0, Y: 80, Width: 640, Height: 240}
	rec, err := f.service.CreateRun(ctx, f.alice, command(t, p))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err := json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	messages, _, _, _, err := f.service.assemble(ctx, f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	var prompt strings.Builder
	for _, m := range messages {
		prompt.WriteString(m.Content)
	}
	if !strings.Contains(prompt.String(), "#22ACDE") || !strings.Contains(prompt.String(), `"end_px":14`) ||
		!strings.Contains(prompt.String(), `"hardness":10`) ||
		!strings.Contains(prompt.String(), "width_px:42,opacity:0.65,flow:0.8,hardness:0.1") {
		t.Fatal("missing brush in assembled input", prompt.String())
	}
	var shade string
	if err := f.alice.QueryRow(ctx, "creative_run_inputs", "source_revision_snapshot", "run_id=$2 AND input_role='selection' AND source_revision_snapshot->>'kind'='image_context'", run.ID).Scan(&shade); err != nil || !strings.Contains(shade, "#22ACDE") {
		t.Fatal("missing frozen brush", shade, err)
	}
	if !strings.Contains(prompt.String(), "x=0、y=80、宽=640、高=240") || !strings.Contains(prompt.String(), "仅供定位") {
		t.Fatal(prompt.String())
	}
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		s, err := creativeimagedoc.AgentSelectionInTx(ctx, tx, run.ID)
		if s != nil {
			return errors.New("selection hint granted access to a mask")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestImageContextSelectionAndDispatch(t *testing.T) {
	f, c, doc, node := setupImageHint(t, false)
	ctx := t.Context()
	root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "r8", Bounds: creativeimagedoc.Bounds{Width: 1920, Height: 1080}})
	if err != nil {
		t.Fatal(err)
	}
	rec, err := creativeimagedoc.CreateEditInput(ctx, f.alice, command(t, map[string]any{
		"kind": "selection", "canvas_id": f.canvasID, "document_node_id": node, "document_id": doc, "revision": "2", "session_id": "selection",
		"layer_id": imageHintLayer, "face": "image", "width": 1920, "height": 1080, "usage": "limited", "upload_id": root}))
	if err != nil {
		t.Fatal(err)
	}
	var staged struct {
		ID string `json:"input_id"`
	}
	if err = json.Unmarshal(rec.Outcome.Response, &staged); err != nil {
		t.Fatal(err)
	}
	p := imageHintPayload(c, doc)
	p["image_context"].(map[string]any)["selection_input_id"] = staged.ID
	create := command(t, p)
	rec, err = f.service.CreateRun(ctx, f.alice, create)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.CreateRun(ctx, f.alice, create); err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	p["conversation_id"] = f.conversation(f.alice, f.canvasID).ID
	if _, err = f.service.CreateRun(ctx, f.alice, command(t, p)); !errors.Is(err, ErrNotFound) {
		t.Fatal("draft reused", err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if held.Model.Capability.ImageInput {
		t.Fatal("expected text-only model")
	}
	h := runtimeHandler{service: f.service, held: held, scope: f.alice}
	canvas, err := h.readCanvas(ctx, `{"offset":0,"limit":50}`)
	if err != nil || !strings.Contains(canvas, `"document_id":"`+doc+`"`) {
		t.Fatal(canvas, err)
	}
	f.writeScene(creativedocument.Photographer, doc, []string{"meta"}, map[string]any{"op": "rename", "title": "下一版"})
	messages, _, _, scene, err := f.service.assemble(ctx, f.alice, held)
	if err != nil || scene {
		t.Fatal(err)
	}
	var prompt strings.Builder
	for _, m := range messages {
		prompt.WriteString(m.Content)
	}
	for _, want := range []string{doc, "第 2 版", imageHintLayer, "仅允许在该选区内编辑"} {
		if !strings.Contains(prompt.String(), want) {
			t.Fatalf("missing %q", want)
		}
	}
	if strings.Contains(prompt.String(), root) || strings.Contains(prompt.String(), staged.ID) {
		t.Fatal("selection details leaked")
	}
	dispatch := func() error {
		return f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error { return f.service.admitDispatchInTx(ctx, tx, held, nil) })
	}
	if err = dispatch(); err != nil {
		t.Fatal(err)
	}
	if err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		s, e := creativeimagedoc.AgentSelectionInTx(ctx, tx, run.ID)
		if e != nil || s == nil || s.Usage != "limited" || s.ManifestID != root || s.Revision != 2 {
			t.Fatalf("selection %+v %v", s, e)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = f.db.Exec("UPDATE creative_image_edit_inputs SET expires_at=now()-interval '1 second' WHERE id=$1", staged.ID); err != nil {
		t.Fatal(err)
	}
	if err = dispatch(); !errors.Is(err, ErrEgressRequired) {
		t.Fatal("expired selection authorized", err)
	}
	if err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, e := creativeimagedoc.AgentSelectionInTx(ctx, tx, run.ID)
		return e
	}); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatal("expired selection widened to full document", err)
	}
}

func TestImageContextCompactionDoesNotIncludeOldReads(t *testing.T) {
	for _, name := range []string{"read_image_doc", "inspect_image"} {
		line := transcriptLine("tool", Body{ToolName: name, Blocks: []Block{{Type: "text", Text: "secret"}}}, true, true)
		if strings.Contains(line, "secret") || !strings.Contains(line, imageReadHistory) {
			t.Fatal(line)
		}
	}
}

func TestImageContextPreviewEviction(t *testing.T) {
	const preview = `{"document_id":"doc","preview_content_revision_id":"preview","preview_revision":"4","layers":[{"name":"背景"}]}`
	m := schema.ToolMessage(preview, "read")
	if id := messageImageID(m); id != "preview" {
		t.Fatal(id)
	}
	refs := toolContentRevisions(readImageDocTool, preview)
	if !slices.Equal(refs, []string{"preview"}) {
		t.Fatal(refs)
	}
	omitImage(m)
	if messageImageID(m) != "" || !strings.Contains(m.Content, "背景") || !strings.Contains(m.Content, "context_limit") {
		t.Fatal(m.Content)
	}
}

func TestImageContextPreviewDelivery(t *testing.T) {
	for _, vision := range []bool{false, true} {
		t.Run(fmt.Sprintf("vision=%t", vision), func(t *testing.T) {
			f, c, doc, _ := setupImageHint(t, vision)
			image := f.mediaRevision(f.alice, "image", "image/png")
			if err := f.alice.Insert(t.Context(), "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, doc, 1, image); err != nil {
				t.Fatal(err)
			}
			var seen bool
			f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
				if n == 1 {
					return scriptedResult(r, llmgateway.ToolCall{ID: "preview", Name: readImageDocTool, Arguments: json.RawMessage(fmt.Sprintf(`{"document_id":%q,"include_preview":true}`, doc))}), nil
				}
				for _, m := range r.Chat.Messages {
					for _, b := range m.Blocks {
						if b.Kind == llmgateway.BlockImageInput && b.Image.RevisionID == image {
							seen = true
						}
					}
				}
				return scriptedResult(r), nil
			}
			rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, imageHintPayload(c, doc)))
			if err != nil {
				t.Fatal(err)
			}
			var run Run
			if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
				t.Fatal(err)
			}
			if err = f.work(f.alice, run.ID); err != nil {
				t.Fatal(err)
			}
			prompt := f.vendor.prompt()
			if f.vendor.calls() != 2 || seen != vision || !strings.Contains(prompt, imageHintLayer) || strings.Contains(prompt, image) != vision {
				t.Fatalf("image=%v calls=%d, expected vision=%v and context", seen, f.vendor.calls(), vision)
			}
			if vision && !strings.Contains(prompt, `"preview_behind":true`) {
				t.Fatal("stale preview presented as current")
			}
			if f.count("creative_image_agent_reads", "run_id=$1", run.ID) != 1 {
				t.Fatal("missing published image read")
			}
			// A revision retained only by a document preview is not a library grant.
			next, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "继续"})
			if err != nil {
				t.Fatal(err)
			}
			if err = f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
				readable, e := readableInTx(t.Context(), tx, next.ID, Consent{}, image)
				if readable {
					t.Fatal("preview escaped its originating run")
				}
				return e
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestImageContextDocumentRevocationBeforeDispatch(t *testing.T) {
	t.Run("editor", func(t *testing.T) { testImageRevocation(t, false) })
	t.Run("inline", func(t *testing.T) { testImageRevocation(t, true) })
}

func testImageRevocation(t *testing.T, inline bool) {
	f, c, doc, _ := setupImageHint(t, false)
	ctx := t.Context()
	payload := imageHintPayload(c, doc)
	if inline {
		delete(payload, "image_context")
		payload["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "image_ref", ImageDocumentID: doc, LayerIDs: []string{imageHintLayer}}}}
	}
	rec, err := f.service.CreateRun(ctx, f.alice, command(t, payload))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	external, err := readCanvasView(ctx, f.alice, externalReadAccess{}, f.canvasID, 0, 10)
	if err != nil || len(external.Nodes) != 1 || external.Nodes[0].DocumentID != nil {
		t.Fatal(external, err)
	}
	if _, _, _, _, err = f.service.assemble(ctx, f.alice, held); err != nil {
		t.Fatal(err)
	}
	_, err = f.db.Exec(`UPDATE creative_usage_grants SET revoked_at=clock_timestamp()
 WHERE account_id='agent-a' AND purpose='display' AND declaration_id IN
 (SELECT rights_declaration_id FROM creative_content_revisions WHERE account_id='agent-a'
  AND id=(SELECT content_revision_id FROM creative_documents WHERE account_id='agent-a' AND id=$1))`, doc)
	if err != nil {
		t.Fatal(err)
	}
	err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error { return f.service.admitDispatchInTx(ctx, tx, held, nil) })
	if !errors.Is(err, ErrEgressRequired) {
		t.Fatal("dispatch admitted a withdrawn document", err)
	}
}

func TestImageReferencesByDocument(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	node := "cwnode_" + uuid.NewString()
	_, err := creativecanvas.AddNode(t.Context(), f.alice, command(t, creativecanvas.AddNodeInput{CanvasID: f.canvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, Title: "另一张", ExpectedTopologyRevision: 2}))
	if err != nil {
		t.Fatal(err)
	}
	var other string
	if err = f.alice.QueryRow(t.Context(), "creative_nodes", "document_id", "id=$2", node).Scan(&other); err != nil {
		t.Fatal(err)
	}
	layer := creativeimagedoc.Layer{ID: imageHintLayer, Kind: "pixel", Name: "原图", Visible: true, Color: "none", Blend: "normal", Fill: 1, Opacity: 1}
	f.writeScene(creativedocument.Photographer, other, []string{"layers"}, map[string]any{"op": "add_layers", "layers": []creativeimagedoc.Layer{layer}})
	for _, bad := range []InstructionSegment{
		{Type: "image_ref", ImageDocumentID: other, LayerIDs: []string{imageHintLayer}, Mask: true},
		{Type: "image_ref", ImageDocumentID: doc, LayerIDs: []string{"lyr_0123456789ABCDEFGHIJL"}},
		{Type: "image_ref", ImageDocumentID: "gone"},
	} {
		if _, err = f.startRefRun(c.ID, "", nil, bad); !errors.Is(err, ErrNotFound) {
			t.Fatalf("invalid target %+v: %v", bad, err)
		}
	}
	run, err := f.startRefRun(c.ID, "", nil, InstructionSegment{Type: "text", Text: "参照"},
		InstructionSegment{Type: "image_ref", ImageDocumentID: doc, LayerIDs: []string{imageHintLayer}},
		InstructionSegment{Type: "text", Text: "调整"},
		InstructionSegment{Type: "image_ref", ImageDocumentID: other, LayerIDs: []string{imageHintLayer}},
		InstructionSegment{Type: "image_ref", ImageDocumentID: other})
	if err != nil {
		t.Fatal(err)
	}
	b := f.triggerBody(c.ID, run.ID)
	if len(b.Blocks) != 5 || b.Blocks[1].ImageRef.DocumentID != doc || b.Blocks[3].ImageRef.DocumentID != other || b.Blocks[3].ImageRef.Layers[0].Name != "原图" || b.Blocks[4].ImageRef.Revision != 2 || len(b.Blocks[4].ImageRef.Layers) != 0 {
		t.Fatal(b)
	}
	if strings.Contains(transcriptLine("user", b, false, false), doc) || !strings.Contains(transcriptLine("user", b, false, true), other) {
		t.Fatal("metadata consent")
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	inOrder(t, f.vendor.sentText(f.vendor.calls()-1), "参照", doc, imageHintLayer, "调整", other, imageHintLayer, other)
}

func TestImageReferenceSegmentValidation(t *testing.T) {
	for _, fields := range []string{`"document_id":"d"`, `"layer_ids":null`, `"layer_ids":[]`, `"mask":true`, `"object_ids":["a"]`, `"text":""`, `"layer_ids":["a","a"]`} {
		var seg InstructionSegment
		if json.Unmarshal([]byte(`{"type":"image_ref","image_document_id":"d",`+fields+"}"), &seg) == nil && validSegments([]InstructionSegment{seg}) == nil {
			t.Fatal(fields)
		}
	}
}
