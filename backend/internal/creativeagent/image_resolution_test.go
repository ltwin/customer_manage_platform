package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestImageConflictPlan(t *testing.T) {
	for _, mode := range []string{"adopt", "revoke", "deny", "expired", "edit", "event", "cancel"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			f, c, doc, node := setupImageHint(t, false)
			box := creativeimagedoc.Bounds{Width: 64, Height: 64}
			root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: box})
			if err != nil {
				t.Fatal(err)
			}
			f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer + ":pixels"}, map[string]any{"op": "set_layer_pixels", "id": imageHintLayer, "manifest_root_id": root, "pixel_bounds": box})
			receipt, err := creativeimagedoc.StartResolution(ctx, f.alice, command(t, map[string]any{"document_id": doc, "at_revision": "3", "source_revision": "3", "direction": "undo"}))
			var plan struct {
				ID string `json:"resolution_id"`
			}
			if err != nil || json.Unmarshal(receipt.Outcome.Response, &plan) != nil {
				t.Fatal(err)
			}
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc, "resolution_id": plan.ID})
			bypass := imageCall("bypass", doc, "3", imageRenameLayer("越权"))
			resolve := imageCall("merge", doc, "3", map[string]any{"op": "resolve_conflict", "resolution_id": plan.ID, "strategy": "apply_proposal"})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(bypass), imageTurn(resolve)}}
			f.vendor.script = s.answer
			input := imageHintPayload(c, doc)
			hint := input["image_context"].(map[string]any)
			hint["revision"], hint["resolution_id"] = "3", plan.ID
			receipt, err = f.service.CreateRun(ctx, f.alice, command(t, input))
			var run Run
			if err != nil || json.Unmarshal(receipt.Outcome.Response, &run) != nil {
				t.Fatal(err)
			}
			run = f.resume(run.ID)
			if run.State != RunWaitingClient || imageRevision(t, f, doc) != 3 || len(s.seen) != 3 {
				t.Fatalf("not parked %s %s %d", run.State, run.ErrorCode, len(s.seen))
			}
			projection, _ := json.Marshal(lastTool(s.request(2)))
			if !strings.Contains(string(projection), `"can_request_merge":true`) || !strings.Contains(string(projection), `"source_actor":"photographer"`) || strings.Contains(string(projection), root) {
				t.Fatal(string(projection))
			}
			if f.count("creative_agent_steps", "run_id=$1 AND tool_key='edit_image_doc' AND state='failed'", run.ID) != 1 {
				t.Fatal("ordinary edit bypass")
			}
			snap, err := f.service.ReadRunSnapshot(ctx, f.alice, run.ID)
			if err != nil {
				t.Fatal(err)
			}
			var card *creativeimagedoc.EditPlanSummary
			for _, block := range snap.Blocks {
				var p toolPayload
				if block.Type == BlockTool && json.Unmarshal(block.Payload, &p) == nil && p.ImagePlan != nil {
					card = p.ImagePlan
				}
			}
			if card == nil || card.ID != plan.ID || card.Strategy != "apply_proposal" || card.State != "open" || card.Run != run.ID {
				t.Fatal(card)
			}
			if mode == "adopt" {
				reread := sceneCall("after", readImageDocTool, map[string]any{"document_id": doc, "resolution_id": plan.ID})
				s.turns = append(s.turns, imageTurn(reread))
			}
			settleImageConflict(t, ctx, f, doc, node, card, mode)
			if mode == "adopt" {
				if got := f.resume(run.ID); got.State != RunSucceeded || len(s.seen) != 5 {
					t.Fatalf("after adoption %s, calls %d", got.State, len(s.seen))
				}
				for _, n := range []int{4, 5} {
					body, _ := json.Marshal(lastTool(s.request(n)))
					if !strings.Contains(string(body), `"confirmed_by":"photographer"`) || !strings.Contains(string(body), `"scope":"verified_region_only"`) {
						t.Fatal(string(body))
					}
				}
			}
		})
	}
}

func settleImageConflict(t *testing.T, ctx context.Context, f *fixture, doc, node string, card *creativeimagedoc.EditPlanSummary, mode string) {
	t.Helper()
	// Empty manifests exercise a nullable candidate root without a blob reader.
	// The document package separately checks every byte against a feathered mask.
	u := creativeimagedoc.TileUploads{Media: &creativemedia.Service{}}
	region, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "r8", Bounds: creativeimagedoc.Bounds{Width: 1920, Height: 1080}})
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := creativeimagedoc.CreateEditInput(ctx, f.alice, command(t, map[string]any{"kind": "selection", "canvas_id": f.canvasID, "document_node_id": node, "document_id": doc, "revision": "3", "session_id": card.ID, "layer_id": imageHintLayer, "face": "image", "width": 1920, "height": 1080, "usage": "limited", "upload_id": region}))
	var selection struct {
		ID string `json:"input_id"`
	}
	if err != nil || json.Unmarshal(receipt.Outcome.Response, &selection) != nil {
		t.Fatal(err)
	}
	decision := func(action, run string) creativeops.Command {
		payload := map[string]any{"resolution_id": card.ID, "document_id": doc, "at_revision": "3", "action": action}
		if action == "delegate" {
			payload["run_id"], payload["strategy"], payload["region_input_id"], payload["candidate_root_id"] = run, "apply_proposal", selection.ID, nil
		}
		return command(t, payload)
	}
	if _, err = u.DecideResolution(ctx, f.alice, decision("delegate", "forged")); err == nil {
		t.Fatal("forged grant")
	}
	grant := decision("delegate", card.Run)
	if mode != "deny" {
		for range 2 {
			if _, err = u.DecideResolution(ctx, f.alice, grant); err != nil {
				t.Fatal(err)
			}
		}
	}
	want := 3
	switch mode {
	case "adopt":
		want = 4
	case "revoke", "deny":
		_, err = u.DecideResolution(ctx, f.alice, decision("revoke", ""))
	case "expired":
		_, err = f.db.Exec("UPDATE creative_image_resolutions SET expires_at=now() WHERE id=$1", card.ID)
	case "edit":
		f.writeScene(creativedocument.Photographer, doc, []string{"meta"}, map[string]any{"op": "rename", "title": "新版本"})
		want = 4
	case "event":
		_, err = creativeimagedoc.StartResolution(ctx, f.alice, command(t, map[string]any{"document_id": doc, "at_revision": "3", "source_revision": "3", "direction": "undo"}))
	case "cancel":
		_, err = f.service.CancelRun(ctx, f.alice, command(t, map[string]any{"run_id": card.Run}))
	}
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = f.service.sweepRun(ctx, f.alice, card.Run); err != nil {
			t.Fatal(err)
		}
	}
	if got := imageRevision(t, f, doc); got != want {
		t.Fatalf("revision %d, want %d", got, want)
	}
	if f.count("creative_image_run_steps", "run_id=$1 AND state='pending'", card.Run) != 0 {
		t.Fatal("orphaned step")
	}
	if mode == "adopt" {
		if _, err = u.DecideResolution(ctx, f.alice, decision("delegate", card.Run)); !errors.Is(err, creativeimagedoc.ErrResolutionStale) {
			t.Fatal("grant reused", err)
		}
		if f.count("creative_image_actions", "run_id=$1 AND actor_kind='agent'", card.Run) != 1 {
			t.Fatal("wrong author")
		}
	}
}
