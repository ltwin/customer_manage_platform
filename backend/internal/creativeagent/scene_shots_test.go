package creativeagent

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// The normal run queue, scene tools, persisted claim and journal run with a
// scripted vendor. A tab edits the same object in the main world while the
// model is deciding what to do. Only the selected exposure may be changed.
func TestSceneShotsRunPinnedAcrossToolCalls(t *testing.T) {
	f, c, consent, id := visualScene(t, false)
	f.placeOnCanvas(id)
	type fields = map[string]any
	ctx := t.Context()
	pillar := sceneObjectID("set")
	f.addPillar(creativedocument.Photographer, id, pillar, "高台", 1)
	capture := func(seq string) creativedocument.SceneShot {
		t.Helper()
		_, err := creativedocument.ChangeShots(ctx, f.alice, command(t, fields{"document_id": id, "action": "capture", "source": fields{"shot_id": "main", "revision": "2"}, "catalog_revision": seq, "frame": 0,
			"view_camera": fields{"transform": identityAt(3), "camera": fields{"focal_mm": 35, "aspect": "21:9"}}}))
		if err != nil {
			t.Fatal(err)
		}
		list, err := creativedocument.ListShots(ctx, f.alice, id)
		if err != nil {
			t.Fatal(err)
		}
		return list.Items[len(list.Items)-1]
	}
	a, b := capture("1"), capture("2")
	contextFor := func(shot creativedocument.SceneShot) fields {
		return fields{"document_id": id, "selected_object_ids": []string{pillar}, "shot": fields{"shot_id": shot.ID, "generation": shot.Generation, "revision": shot.Revision}}
	}
	stale := a
	stale.Revision = 3
	if _, err := f.startSceneRun(c.ID, consent.ID, contextFor(stale)); !errors.Is(err, creativedocument.ErrConflict) {
		t.Fatalf("stale scene accepted %v", err)
	}
	turns := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("read", readSceneTool, fields{"document_id": id}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			before := lastTool(r)["revision"]
			return scriptedResult(r, sceneCall("edit", editSceneTool, fields{"document_id": id, "based_on_revision": before,
				"operations": []fields{{"op": "update_objects", "updates": []fields{{"object_id": pillar, "transform": identityAt(9)}}}}}))
		},
	}}
	f.vendor.script = turns.answer
	run, err := f.startSceneRun(c.ID, consent.ID, contextFor(b))
	if err != nil {
		t.Fatal(err)
	}
	var target []byte
	if err = f.db.QueryRow("SELECT scene_target FROM creative_agent_runs WHERE id=$1", run.ID).Scan(&target); err != nil {
		t.Fatal(err)
	}
	var dest creativedocument.SceneTarget
	if json.Unmarshal(target, &dest) != nil || dest.DocumentID != id || dest.ShotID != b.ID || dest.Generation != b.Generation {
		t.Fatalf("claim lost target %s", target)
	}
	f.movePillar(creativedocument.Photographer, id, pillar, 3)
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run %s %s", got.State, got.ErrorCode)
	}
	for _, item := range []struct {
		which *creativedocument.SceneShot
		x     float64
	}{{nil, 3}, {&a, 0}, {&b, 9}} {
		at := ctx
		if s := item.which; s != nil {
			at = creativedocument.WithSceneShot(ctx, creativedocument.SceneTarget{DocumentID: id, ShotID: s.ID, Generation: s.Generation})
		}
		raw, err := creativedocument.Read(at, f.alice, id)
		if err != nil {
			t.Fatal(err)
		}
		var view struct {
			Scene creativescene.Scene `json:"scene"`
		}
		if err = json.Unmarshal(raw, &view); err != nil {
			t.Fatal(err)
		}
		found := false
		for _, o := range view.Scene.Objects {
			if o.ID == pillar {
				found = o.Transform.Position[0] == item.x
			}
		}
		if !found {
			t.Fatalf("wanted %v, got tool output %v", item.x, lastTool(turns.request(3)))
		}
	}
	changes, err := creativescene.RunChanges(ctx, f.alice, id, run.ID)
	if err != nil || len(changes.ShotTargets) != 1 || len(changes.Entries) != 0 {
		t.Fatalf("grouped run output %+v %v", changes, err)
	}
}
