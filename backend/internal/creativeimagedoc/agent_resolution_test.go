package creativeimagedoc

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Independent reference: undo a full-face change against a newer full-face
// edit. A 30px ramp at the hairline and the two excluded eyes must survive
// both verification and publication without a second multiplication.
func TestImageResolutionFeatheredDelegation(t *testing.T) {
	ctx := t.Context()
	r := newReview(t)
	size := Bounds{Width: 256, Height: 256}
	canvas := Bounds{Width: 1920, Height: 1080}
	mask := make([]byte, 256*256)
	head := bytes.Repeat([]byte{0, 0, 0, 255}, len(mask))
	expected := bytes.Clone(head)
	for y := range 256 {
		for x := range 256 {
			i := y*256 + x
			if y >= 100 && y < 120 && (x >= 60 && x < 90 || x >= 160 && x < 190) {
				head[4*i], expected[4*i] = 79, 79
				continue
			}
			mask[i] = byte(min(255, x*255/30))
			for c := range 3 {
				expected[4*i+c] = mask[i]
			}
			if i == 1 {
				expected[4*i] = byte((30*int(mask[i]) + 127) / 255)
			}
		}
	}
	set := func(from string, root string) {
		if err := r.command(t, r.doc, map[string]string{reviewUnit + ":pixels": from, reviewUnit: "2", "canvas": "1"}, "", reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": root, "pixel_bounds": size}); err != nil {
			t.Fatal(err)
		}
	}
	set("4", r.reviewTile(t, "rgba8", size, bytes.Repeat([]byte{10, 10, 10, 255}, len(mask))))
	set("5", r.reviewTile(t, "rgba8", size, head))
	expectedRoot := r.reviewTile(t, "rgba8", size, expected)
	rec, err := StartResolution(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "at_revision": "6", "source_revision": "5", "direction": "undo"}))
	var v struct {
		ID string `json:"resolution_id"`
	}
	if err != nil || json.Unmarshal(rec.Outcome.Response, &v) != nil {
		t.Fatal(err)
	}
	region := r.reviewTile(t, "r8", canvas, mask)
	rec, err = CreateEditInput(ctx, r.scope, makeCommand(t, reviewJSON{"kind": "selection", "canvas_id": r.canvas, "document_node_id": r.node, "document_id": r.doc, "revision": "6", "session_id": v.ID, "layer_id": reviewLayerID, "face": "image", "width": 1920, "height": 1080, "usage": "limited", "upload_id": region}))
	var input struct {
		ID string `json:"input_id"`
	}
	if err != nil || json.Unmarshal(rec.Outcome.Response, &input) != nil {
		t.Fatal(err)
	}
	step := r.reviewStep(t, v.ID)
	op, err := json.Marshal(resolutionRequest{Op: "resolve_conflict", ID: v.ID, Strategy: "apply_proposal"})
	if err != nil {
		t.Fatal(err)
	}
	edit := AgentEdit{DocumentID: r.doc, Revision: 6, Operations: []json.RawMessage{op}}
	execute := func() (AgentEditResult, error) {
		var out AgentEditResult
		err := r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			var err error
			out, err = AgentEditInTx(ctx, tx, step, edit)
			return err
		})
		return out, err
	}
	edit.Operations = []json.RawMessage{json.RawMessage(`{"op":"resolve_conflict","resolution_id":"res_wrong","strategy":"apply_proposal"}`)}
	if _, err = execute(); err == nil {
		t.Fatal("accepted a different resolution")
	}
	edit.Operations = []json.RawMessage{op}
	if out, err := execute(); err != nil || out.Plan == nil {
		t.Fatal(err, out)
	}
	delegate := func(root string) error {
		_, err := r.service.DecideResolution(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "at_revision": "6", "resolution_id": v.ID, "action": "delegate", "run_id": r.run, "strategy": "apply_proposal", "candidate_root_id": root, "region_input_id": input.ID}))
		return err
	}
	bad := bytes.Clone(expected)
	bad[(110*256+66)*4]++
	if err = delegate(r.reviewTile(t, "rgba8", size, bad)); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("eye leak", err)
	}
	bad = bytes.Clone(expected)
	bad[15*4]--
	if err = delegate(r.reviewTile(t, "rgba8", size, bad)); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("wrong feather", err)
	}
	if err = delegate(expectedRoot); err != nil {
		t.Fatal(err)
	}
	edit.ResolutionID = v.ID
	if out, err := execute(); err != nil || out.Written != "7" || len(out.Actions) != 1 ||
		out.Authorization == nil || out.Authorization.ConfirmedBy != "photographer" || out.Authorization.Revision != "6" || out.Authorization.Scope != "verified_region_only" {
		t.Fatal(err, out)
	}
	if _, err = execute(); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("double adoption", err)
	}
	err = r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		answer, err := ExplainResolutionInTx(ctx, tx, step, v.ID)
		if err != nil {
			return err
		}
		receipt := answer.(map[string]any)
		if receipt["confirmed_by"] != "photographer" || receipt["can_request_merge"] != false || receipt["state"] != "applied" {
			t.Fatal(receipt)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = r.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		cur, e := creativedocument.ReadAtInSnapshot(ctx, tx, r.doc, TypeKey, 0)
		if e != nil {
			return e
		}
		image, e := reviewImage(ctx, cur)
		if e == nil && (cur.Revision != 7 || image.Layers[0].Root != expectedRoot || image.Layers[1].Root != r.proposal) {
			t.Fatal("unexpected net impact", cur.Revision)
		}
		return e
	})
	if err != nil {
		t.Fatal(err)
	}
}

func (r reviewFixture) reviewTile(t *testing.T, format string, bounds Bounds, pixels []byte) string {
	t.Helper()
	d, wire := pixelWire(t, TileDescriptor{Format: format, Width: 256, Height: 256}, pixels)
	upload := r.start(t, r.doc, d, wire)
	tile := upload.TileID
	if tile == "" {
		rec, err := r.service.Complete(t.Context(), r.scope, makeCommand(t, CompleteRequest{[]string{upload.UploadID}}))
		if err != nil {
			t.Fatal(err)
		}
		tile = first(t, rec).TileID
	}
	root, err := CreateManifest(t.Context(), r.scope, ManifestInput{DocumentID: r.doc, Format: format, Edge: 256, Bounds: bounds, Put: []Slot{{Coordinate{}, tile}}})
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func (r reviewFixture) reviewStep(t *testing.T, id string) RunStep {
	t.Helper()
	read, model, write := "ccst_"+uuid.NewString(), "ccst_"+uuid.NewString(), "ccst_"+uuid.NewString()
	r.sql(t, `INSERT INTO creative_run_inputs(account_id,run_id,batch_ordinal,ordinal,input_role,read_level,body,source_revision_snapshot)
 VALUES('tile-a',$1,0,0,'selection','text','merge',jsonb_build_object('kind','image_context','document_id',$2::text,'resolution_id',$3::text))`, r.run, r.doc, id)
	r.sql(t, `INSERT INTO creative_agent_steps(account_id,id,run_id,ordinal,kind,state,execution_epoch,tool_key,input_hash,input,parent_model_step_id,tool_call_index)
 VALUES('tile-a',$2,$1,1,'tool','succeeded',1,'read_image_doc','x','{}',NULL,NULL),
 ('tile-a',$3,$1,2,'model','succeeded',1,NULL,'y','{}',NULL,NULL),
 ('tile-a',$4,$1,3,'tool','prepared',1,'edit_image_doc','z','{}',$3,0)`, r.run, read, model, write)
	r.sql(t, `INSERT INTO creative_image_agent_reads(account_id,run_id,step_id,document_id,revision,event_seq,next_event,layer_ids,delivered_by,resolution_id)
 SELECT 'tile-a',$1,$2,$3,6,max(seq),max(seq),ARRAY[$4::text],$5,$6 FROM creative_image_collaboration_events WHERE document_id=$3`, r.run, read, r.doc, reviewLayerID, model, id)
	return RunStep{DocumentID: r.doc, RunID: r.run, StepID: write}
}
