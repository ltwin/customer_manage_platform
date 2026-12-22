package creativeimagedoc

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const reviewLayerID = "lyr_0123456789ABCDEFGHIJK"
const reviewUnit = "layer:" + reviewLayerID

type reviewFixture struct {
	replay
	doc, run, canvas, node          string
	base, proposal, head, candidate string
}
type reviewJSON = map[string]any

func newReview(t *testing.T) reviewFixture {
	t.Helper()
	ctx := t.Context()
	r := reviewFixture{replay: setupReplay(t), node: "cwnode_" + uuid.NewString(), run: "ccrn_" + uuid.NewString()}
	project, err := creativecanvas.CreateProject(ctx, r.scope, makeCommand(t, creativecanvas.CreateProjectInput{Name: "合并"}))
	if err != nil {
		t.Fatal(err)
	}
	var p creativecanvas.ProjectResult
	if err = json.Unmarshal(project.Outcome.Response, &p); err != nil {
		t.Fatal(err)
	}
	r.canvas = p.CanvasID
	_, err = creativecanvas.AddNode(ctx, r.scope, makeCommand(t, creativecanvas.AddNodeInput{CanvasID: r.canvas, NodeID: r.node, TypeKey: NodeTypeKey, Title: "合并", ExpectedTopologyRevision: 1}))
	if err != nil {
		t.Fatal(err)
	}
	if err = r.scope.QueryRow(ctx, "creative_nodes", "document_id", "id=$2", r.node).Scan(&r.doc); err != nil {
		t.Fatal(err)
	}
	conv := "ccco_" + uuid.NewString()
	if err = r.scope.Insert(ctx, "creative_agent_conversations", []string{"id", "project_id", "canvas_id", "title"}, conv, p.ProjectID, r.canvas, "图像"); err != nil {
		t.Fatal(err)
	}
	if err = r.scope.Insert(ctx, "creative_agent_runs", []string{"id", "conversation_id", "canvas_id", "trigger_message_id", "egress_consent_id", "model_key", "model_snapshot", "state", "claim_token", "limits_version", "limits_snapshot", "deadline_at"}, r.run, conv, r.canvas, r.run, "e", "k", json.RawMessage("{}"), "running", "t", "v1", json.RawMessage("{}"), time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	box := Bounds{Width: 256, Height: 256}
	root := func(x, y byte) string {
		d := TileDescriptor{Format: "rgba8", Width: 256, Height: 256}
		raw := bytes.Repeat([]byte{255}, 256*256*4)
		raw[0], raw[4] = x, y
		desc, wire := pixelWire(t, d, raw)
		start := r.start(t, r.doc, desc, wire)
		res, err := r.service.Complete(ctx, r.scope, makeCommand(t, CompleteRequest{[]string{start.UploadID}}))
		if err != nil {
			t.Fatal(err)
		}
		id, err := CreateManifest(ctx, r.scope, ManifestInput{DocumentID: r.doc, Format: "rgba8", Bounds: box, Edge: 256, Put: []Slot{{Coordinate{}, first(t, res).TileID}}})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	r.base, r.proposal, r.head, r.candidate = root(50, 90), root(100, 90), root(50, 30), root(100, 30)
	layer := Layer{ID: reviewLayerID, Name: "人物", Kind: "pixel", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Root: r.proposal, Bounds: box}
	other := layer
	other.ID, other.Order = "lyr_0123456789ABCDEFGHIJL", 1
	r.add(t, r.doc, []Layer{layer, other})
	for i, id := range []string{r.base, r.head} {
		if err = r.command(t, r.doc, map[string]string{reviewUnit + ":pixels": decimal(int64(i + 2)), reviewUnit: "2", "canvas": "1"}, "", reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": id, "pixel_bounds": box}); err != nil {
			t.Fatal(err)
		}
	}
	return r
}

func (r reviewFixture) open(t *testing.T) string {
	t.Helper()
	rec, err := StartResolution(t.Context(), r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "at_revision": "4", "source_revision": "3", "direction": "undo"}))
	if err != nil {
		t.Fatal(err)
	}
	var reply map[string]string
	if err = json.Unmarshal(rec.Outcome.Response, &reply); err != nil {
		t.Fatal(err)
	}
	return reply["resolution_id"]
}
func (r reviewFixture) manual(t *testing.T, id, region, root string) creativeops.Command {
	return makeCommand(t, reviewJSON{"document_id": r.doc, "at_revision": "4", "resolution_id": id, "action": "manual", "candidate_root_id": root, "region_input_id": region})
}
func (r reviewFixture) selection(t *testing.T, id string) string {
	t.Helper()
	tile := r.upload(t, r.doc, "r8", 256, 255)
	m, err := CreateManifest(t.Context(), r.scope, ManifestInput{DocumentID: r.doc, Format: "r8", Bounds: Bounds{Width: 1920, Height: 1080}, Edge: 256, Put: []Slot{{Coordinate{}, tile}}})
	if err != nil {
		t.Fatal(err)
	}
	rec, err := CreateEditInput(t.Context(), r.scope, makeCommand(t, reviewJSON{"kind": "selection", "canvas_id": r.canvas, "document_node_id": r.node, "document_id": r.doc, "revision": "4", "session_id": id, "layer_id": reviewLayerID, "face": "image", "width": 1920, "height": 1080, "usage": "limited", "upload_id": m}))
	if err != nil {
		t.Fatal(err)
	}
	var out reviewJSON
	if err = json.Unmarshal(rec.Outcome.Response, &out); err != nil {
		t.Fatal(err)
	}
	return out["input_id"].(string)
}

func TestReviewPixelAdoption(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	id := r.open(t)
	view, err := ReadResolution(ctx, r.scope, r.doc, id)
	if err != nil || view.Pixel == nil {
		t.Fatal(err, view)
	}
	if _, err = r.service.DecideResolution(ctx, r.scope, r.manual(t, id, "", r.proposal)); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("lost bystander", err)
	}
	if _, err = r.service.DecideResolution(ctx, r.other, r.manual(t, id, "", r.candidate)); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal("cross-account", err)
	}
	if _, err = r.service.DecideResolution(ctx, r.scope, r.manual(t, id, r.selection(t, "wrong"), r.candidate)); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatal("wrong selection", err)
	}
	cmd := r.manual(t, id, "", r.candidate)
	for range 2 {
		receipt, err := r.service.DecideResolution(ctx, r.scope, cmd)
		var response reviewJSON
		if err != nil || json.Unmarshal(receipt.Outcome.Response, &response) != nil || response["written_revision"] != "5" {
			t.Fatal(err, string(receipt.Outcome.Response))
		}
	}
	if err = r.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(ctx, tx, r.doc, TypeKey, 0)
		if err != nil {
			return err
		}
		d, err := reviewImage(ctx, cur)
		if err == nil && (cur.Revision != 5 || d.Layers[0].Root != r.candidate) {
			t.Fatal("non-atomic merge", cur.Revision, d)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// Split the same production verification and adoption phases across a
// genuine committed intervention, not a stale in-memory version stub.
func TestReviewVerificationRace(t *testing.T) {
	for _, mode := range []string{"read", "same", "gap", "unrelated", "expired", "revoked", "budget", "delegate"} {
		t.Run(mode, func(t *testing.T) {
			r := newReview(t)
			ctx := t.Context()
			id := r.open(t)
			w := reviewedWrite{reviewInput: reviewInput{Doc: r.doc, ID: id, At: 4, Action: "manual"}, Root: r.candidate}
			if mode == "revoked" || mode == "delegate" {
				region := r.selection(t, id)
				_, err := r.service.DecideResolution(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "resolution_id": id, "at_revision": "4", "action": "delegate", "region_input_id": region, "run_id": r.run, "strategy": "apply_proposal"}))
				if err != nil {
					t.Fatal(err)
				}
				w.Agent, w.Region = r.run, region
			}
			if err := w.verify(ctx, r.scope, r.service); err != nil {
				t.Fatal(err)
			}
			switch mode {
			case "read":
				err := r.command(t, r.doc, map[string]string{"layers": "2"}, "", reviewJSON{"op": "duplicate_layers", "layers": []reviewJSON{{"id": "lyr_0123456789ABCDEFGHIJM", "source_id": reviewLayerID, "parent_id": nil, "order": 2}}})
				if err != nil {
					t.Fatal(err)
				}
			case "same":
				r.protect(t)
			case "expired":
				r.sql(t, "UPDATE creative_image_resolutions SET expires_at=now() WHERE id=$1", id)
			case "gap":
				r.sql(t, "DELETE FROM creative_image_collaboration_events WHERE document_id=$1 AND kind='conflict'", r.doc)
			case "budget":
				r.sql(t, "INSERT INTO creative_image_collaboration_events(account_id,document_id,revision,seq,kind) SELECT 'tile-a',$1,4,i,'keep' FROM generate_series(6,5006) i", r.doc)
			case "unrelated":
				err := r.command(t, r.doc, map[string]string{"layer:lyr_0123456789ABCDEFGHIJL": "2"}, "", reviewJSON{"op": "update_layers", "layers": []reviewJSON{{"id": "lyr_0123456789ABCDEFGHIJL", "name": "重命名"}}})
				if err != nil {
					t.Fatal(err)
				}
			case "revoked":
				if _, err := r.service.DecideResolution(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "resolution_id": id, "at_revision": "4", "action": "revoke"})); err != nil {
					t.Fatal(err)
				}
			}
			err := r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error { _, err := w.apply(ctx, tx, uuid.NewString()); return err })
			ok := mode == "unrelated" || mode == "delegate"
			if ok && err != nil || !ok && !errors.Is(err, ErrResolutionStale) {
				t.Fatal(mode, err)
			}
			var n int
			if err = r.db.QueryRow("SELECT count(*) FROM creative_image_actions WHERE document_id=$1 AND 'apply_run_decision'=ANY(operations)", r.doc).Scan(&n); err != nil || (n == 1) != ok {
				t.Fatal(n, err)
			}
		})
	}
}
func (r reviewFixture) protect(t *testing.T) {
	t.Helper()
	op := uuid.NewString()
	data := []byte{0, 0, 0, 0, 1, 0}
	rec, err := CreateEditInput(t.Context(), r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "kind": "evidence", "revision": "4", "read_revision": "4", "session_id": "brush", "layer_id": reviewLayerID, "face": "image", "target_operation_id": op, "coverage": data, "upload_id": fmt.Sprintf("cov_%x", sha256.Sum256(data))}))
	if err != nil {
		t.Fatal(err)
	}
	var proof reviewJSON
	if err = json.Unmarshal(rec.Outcome.Response, &proof); err != nil {
		t.Fatal(err)
	}
	c := makeCommand(t, reviewJSON{"document_id": r.doc, "layer_id": reviewLayerID, "face": "image", "revision": "4", "evidence_id": proof["input_id"]})
	c.OperationID = op
	if _, err = ProtectStroke(t.Context(), r.scope, c); err != nil {
		t.Fatal(err)
	}
}

func TestReviewProtectionAndManualRegion(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	r.protect(t)
	id := r.open(t)
	view, err := ReadResolution(ctx, r.scope, r.doc, id)
	if err != nil || len(view.Pixel["protections"].([][]byte)) != 1 {
		t.Fatal(err, view.Pixel)
	}
	if _, err = r.service.DecideResolution(ctx, r.scope, r.manual(t, id, "", r.candidate)); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("ignored identical stroke", err)
	}
	cmd := r.manual(t, id, r.selection(t, id), r.candidate)
	for range 2 {
		if _, err = r.service.DecideResolution(ctx, r.scope, cmd); err != nil {
			t.Fatal(err)
		}
	}
}

// Old clients supplied a document revision for their brush colour. Even an
// already staged record must leave the two independently painted faces separate.
func TestLegacyColourIndependentUndo(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	const b = "lyr_0123456789ABCDEFGHIJL"
	key := uuid.NewString()
	data := []byte{0, 0, 0, 0, 1, 0}
	stage := makeCommand(t, reviewJSON{"document_id": r.doc, "kind": "evidence", "revision": "4", "read_revision": "4", "sample_revision": "3", "session_id": "old-brush", "layer_id": b, "face": "image", "target_operation_id": key, "coverage": data, "upload_id": fmt.Sprintf("cov_%x", sha256.Sum256(data))})
	rec, err := CreateEditInput(ctx, r.scope, stage)
	if err != nil {
		t.Fatal(err)
	}
	var proof reviewJSON
	if err = json.Unmarshal(rec.Outcome.Response, &proof); err != nil {
		t.Fatal(err)
	}
	id := proof["input_id"]
	r.sql(t, "UPDATE creative_image_evidence SET sample_revision=3 WHERE id=$1", id)

	pixels := func(layer, root string) reviewJSON {
		return reviewJSON{"op": "set_layer_pixels", "id": layer, "manifest_root_id": root, "pixel_bounds": Bounds{Width: 256, Height: 256}}
	}
	change := makeCommand(t, reviewJSON{"document_id": r.doc, "expected": reviewJSON{reviewUnit + ":pixels": "4", reviewUnit: "2", "canvas": "1"}, "operations": []any{pixels(reviewLayerID, r.proposal)}})
	if _, err = creativedocument.CommandAs(ctx, r.scope, creativedocument.Actor{Kind: "agent", RunID: &r.run}, change); err != nil {
		t.Fatal(err)
	}
	var retried reviewJSON
	if replay, err := CreateEditInput(ctx, r.scope, stage); err != nil || json.Unmarshal(replay.Outcome.Response, &retried) != nil || retried["input_id"] != id {
		t.Fatal("lost original receipt", err)
	}

	op := pixels(b, r.candidate)
	op["evidence_id"] = id
	stroke := makeCommand(t, reviewJSON{"document_id": r.doc, "expected": reviewJSON{"layer:" + b + ":pixels": "2", "layer:" + b: "2", "canvas": "1"}, "operations": []any{op}})
	stroke.OperationID = key
	if _, err = creativedocument.Command(ctx, r.scope, stroke); err != nil {
		t.Fatal("independent stroke rejected", err)
	}

	for _, act := range []string{"revert", "reapply"} {
		p, err := RunChanges(ctx, r.scope, r.doc, r.run, "", "", "")
		if err != nil || len(p.Entries) != 1 || p.Entries[0].Blocked != nil {
			t.Fatal(act, err, p.Entries)
		}
		if _, err = DecideRun(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "run_id": r.run, "action": act, "scope": "entries", "keys": []string{p.Entries[0].Key}, "at_revision": p.Current, "plan_id": p.PlanID, "event_seq": p.Seq})); err != nil {
			t.Fatal(err)
		}
		want := r.head
		if act == "reapply" {
			want = r.proposal
		}
		if err = r.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
			cur, err := creativedocument.ReadAtInSnapshot(ctx, tx, r.doc, TypeKey, 0)
			if err != nil {
				return err
			}
			doc, err := reviewImage(ctx, cur)
			if err == nil && (doc.Layers[0].Root != want || doc.Layers[1].Root != r.candidate) {
				t.Fatal("wrong pixels after", act)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReviewMoveAfterRimLight(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	move := makeCommand(t, reviewJSON{"document_id": r.doc, "expected": reviewJSON{reviewUnit: "2"}, "operations": []reviewJSON{{"op": "update_layers", "layers": []reviewJSON{{"id": reviewLayerID, "offset_x": 40}}}}})
	if _, err := creativedocument.CommandAs(ctx, r.scope, creativedocument.Actor{Kind: "agent", RunID: &r.run}, move); err != nil {
		t.Fatal(err)
	}
	const light = "lyr_0123456789ABCDEFGHIJL"
	if err := r.command(t, r.doc, map[string]string{"layer:" + light + ":pixels": "2", "layer:" + light: "2", "canvas": "1"}, "", reviewJSON{"op": "set_layer_pixels", "id": light, "manifest_root_id": r.candidate, "pixel_bounds": Bounds{Width: 256, Height: 256}}); err != nil {
		t.Fatal(err)
	}
	plan, err := RunChanges(ctx, r.scope, r.doc, r.run, "", "", "")
	if err != nil || len(plan.Entries) != 1 || plan.Entries[0].Blocked == nil || plan.UndoAll != nil {
		t.Fatal(plan, err)
	}
	start := makeCommand(t, reviewJSON{"document_id": r.doc, "run_id": r.run, "plan_id": plan.PlanID, "key": plan.Entries[0].Key, "at_revision": "6", "direction": "undo"})
	rec, err := StartResolution(ctx, r.scope, start)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]string
	if err = json.Unmarshal(rec.Outcome.Response, &out); err != nil {
		t.Fatal(err)
	}
	view, err := ReadResolution(ctx, r.scope, r.doc, out["resolution_id"])
	if err != nil || !view.Alignment || view.Base.Layers[0].X != 40 || view.Current.Layers[0].X != 40 || view.Proposal.Layers[0].X != 0 || view.Proposal.Layers[1].Root != r.candidate {
		t.Fatal(err, view)
	}
	decision := makeCommand(t, reviewJSON{"document_id": r.doc, "resolution_id": view.ID, "at_revision": "6", "action": "apply_proposal"})
	if _, err = r.service.DecideResolution(ctx, r.scope, decision); err != nil {
		t.Fatal(err)
	}
}

func TestManualKeepPreservesPaintSources(t *testing.T) {
	for _, face := range []string{"image", "mask"} {
		src := &PaintSource{ID: "pnt_example", Clean: true}
		layer := pageLayer(reviewLayerID, 0)
		layer.Paint = src
		layer.Mask = &LayerMask{Default: "white", Enabled: true, Density: 1, Root: layer.Root, Paint: src}
		doc := DocumentState{Layers: []Layer{layer}}
		r := reviewRecord{reviewPlan: reviewPlan{Face: face, Base: layer}}
		w := reviewedWrite{Root: layer.Root}
		w.Action = "manual"
		before := doc.units()
		if err := w.replace(t.Context(), store.TxAccountScope{}, &doc, r); err != nil {
			t.Fatal(err)
		}
		if touched, _ := unitDiff(before, doc.units()); len(touched) != 0 || !doc.Layers[0].Paint.Clean || !doc.Layers[0].Mask.Paint.Clean {
			t.Fatal(face, touched)
		}
	}
}

func TestReviewedRunReappliesOnlyAcceptedPixels(t *testing.T) {
	ctx := t.Context()
	r := newReview(t)
	// Start at (50,30). Agent changes both pixels to (100,90).
	// Photographer restores the first, then accepts undo of the second.
	for i, actor := range []creativedocument.Actor{{Kind: "agent", RunID: &r.run}, creativedocument.Photographer} {
		op := reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": []string{r.proposal, r.base}[i], "pixel_bounds": Bounds{Width: 256, Height: 256}}
		_, err := creativedocument.CommandAs(ctx, r.scope, actor, makeCommand(t, reviewJSON{"document_id": r.doc, "expected": reviewJSON{reviewUnit + ":pixels": decimal(int64(4 + i)), reviewUnit: "2", "canvas": "1"}, "operations": []any{op}}))
		if err != nil {
			t.Fatal(err)
		}
	}
	plan := func() RunChangesPage {
		t.Helper()
		p, err := RunChanges(ctx, r.scope, r.doc, r.run, "", "", "")
		if err != nil || len(p.Entries) != 1 {
			t.Fatal(err, p)
		}
		return p
	}
	p := plan()
	key := p.Entries[0].Key
	open := func(direction string) ResolutionView {
		t.Helper()
		p := plan()
		rec, err := StartResolution(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "at_revision": p.Current, "direction": direction, "run_id": r.run, "plan_id": p.PlanID, "key": key}))
		var response map[string]string
		if err != nil || json.Unmarshal(rec.Outcome.Response, &response) != nil {
			t.Fatal(err)
		}
		v, err := ReadResolution(ctx, r.scope, r.doc, response["resolution_id"])
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	v := open("undo")
	_, err := r.service.DecideResolution(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "at_revision": v.At, "resolution_id": v.ID, "action": "manual", "candidate_root_id": r.head}))
	if err != nil {
		t.Fatal(err)
	}
	if redo := open("redo"); redo.Proposal.Layers[0].Root != r.base || redo.Base.Layers[0].Root != r.head {
		t.Fatal("redo would restore a pixel the artist retained")
	}
	for i, act := range []string{"reapply", "revert", "reapply"} {
		p = plan()
		_, err = DecideRun(ctx, r.scope, makeCommand(t, reviewJSON{"document_id": r.doc, "run_id": r.run, "action": act, "scope": "entries", "keys": []string{key}, "at_revision": p.Current, "plan_id": p.PlanID, "event_seq": p.Seq}))
		if err != nil {
			t.Fatal(act, err, p.Entries[0].Blocked)
		}
		if err = r.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
			cur, err := creativedocument.ReadAtInSnapshot(ctx, tx, r.doc, TypeKey, 0)
			if err != nil {
				return err
			}
			d, err := reviewImage(ctx, cur)
			if err == nil && d.Layers[0].Root != []string{r.base, r.head, r.base}[i] {
				t.Fatal("wrong pixel delta", act)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}
