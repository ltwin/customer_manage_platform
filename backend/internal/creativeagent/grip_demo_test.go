//go:build shootdemo

package creativeagent

import (
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Real scene transactions and the CPU-only solver. No chat or media provider.
func TestShootDemoBoneLinkTools(t *testing.T) {
	if _, err := os.Stat("../../../var/v9/builtin/catalog.json"); os.IsNotExist(err) {
		if os.Getenv("SHOOT_REQUIRE_MODELS") == "1" {
			t.Fatal("missing var/v9/builtin/catalog.json for full binding checks")
		}
		t.Skip("local CC0 bodies are required")
	}
	raw, err := os.ReadFile("../creativescene/models.json")
	if err != nil {
		t.Fatal(err)
	}
	creativescene.UseBuiltinModelsForTest(t, raw)
	f, c, _, doc := visualScene(t, true)
	h := texturedHandler(t, f, c.ID)
	t.Chdir("../../..")
	ctx := t.Context()
	encode := func(v any) string {
		t.Helper()
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	design := `{"name":"抽刀","place":"hall","body":{"model":"female","name":"测试素体","offset":[0,-0.09,0],"hips":[0,0,0],"spine":[0,0,0],"chest":[0,0,0],"gaze":[1,1,3],"elbows":[[1,-1,0],[-1,-1,0]],"feet":[[0.25,0.2],[-0.25,-0.1]]},"sword":{"name":"练习剑","hand":"right","grip":[-0.13,1.14,0.37],"gap":0.12,"direction":[-1,1,0],"length":1.1,"width":0.06,"guard":0.2,"roll":20},"camera":{"at":[0,1,3],"to":[0,1,0],"mm":45,"aspect":"4:5"}}`
	director := &frameTool{h: h, withGrips: true}
	_, err = director.InvokableRun(withToolStep(ctx, "binding-direct"), encode(map[string]any{"document_id": doc, "design_json": design}))
	if err != nil {
		t.Fatal(err)
	}
	var id, camera, actor string
	for _, obj := range f.objectsOf(doc) {
		if obj.Kind == "camera" {
			camera = obj.ID
		}

		if obj.Name == "练习剑" && obj.Kind == "group" && len(obj.BoneLinks) == 1 {
			id = obj.ID
			actor = obj.BoneLinks[0].ActorID
		}
	}
	if id == "" {
		t.Fatal("the director left behind a static sword")
	}
	check := &gripTool{h: h}
	edit := &gripTool{h: h, write: true}
	inspect := encode(map[string]any{"document_id": doc, "object_id": id, "frame": 0})
	rev := h.docRevision(t, doc)
	report, err := check.InvokableRun(ctx, inspect)
	if err != nil || strings.Count(report, "within_3mm") != 2 || h.docRevision(t, doc) != rev {
		t.Fatalf("inspect: %s, %v", report, err)
	}
	var inspected struct {
		Resolved creativescene.Transform `json:"resolved"`
	}
	if json.Unmarshal([]byte(report), &inspected) != nil || len(inspected.Resolved.Position) != 3 {
		t.Fatal(report)
	}
	err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		frame := 0
		in := creativescene.ReadInput{DocumentID: doc, Frame: &frame, ObjectIDs: []string{id}}
		unresolved, e := creativescene.AgentReadInTx(ctx, tx, in)
		if e != nil {
			return e
		}
		if unresolved.BindingEvaluation != "channels_only" {
			t.Fatal("raw frame reported as complete")
		}
		in.ResolveBindings = resolveDemoFrame
		shot, e := creativescene.AgentReadInTx(ctx, tx, in)
		if e != nil {
			return e
		}
		if shot.BindingEvaluation != "resolved" || len(shot.Objects) != 1 || shot.Objects[0].WorldPosition == nil {
			t.Fatalf("missing projection %+v", shot)
		}
		for i, x := range inspected.Resolved.Position {
			if math.Abs(shot.Objects[0].WorldPosition[i]-x) > 0.0001 {
				t.Fatal("frame and grip positions disagree", x, *shot.Objects[0].WorldPosition)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	swap := encode(map[string]any{"document_id": doc, "object_id": id, "frame": 0, "op": "transfer", "based_on_revision": rev})
	step := withToolStep(ctx, "switch-hands")
	out, err := edit.InvokableRun(step, swap)
	if err != nil || !strings.Contains(out, "written_revision") || h.docRevision(t, doc) != rev+1 {
		t.Fatalf("write: %s, %v", out, err)
	}
	if _, err = edit.InvokableRun(step, swap); err != nil || h.docRevision(t, doc) != rev+1 {
		t.Fatalf("replay changed revision: %v", err)
	}
	if _, err = edit.InvokableRun(withToolStep(ctx, "stale"), swap); err == nil || h.docRevision(t, doc) != rev+1 {
		t.Fatal("accepted stale version")
	}
	// A camera can follow the very wrist holding the existing sword.
	link := encode(map[string]any{"document_id": doc, "object_id": camera, "actor_id": actor, "bone": "leftHand",
		"frame": 0, "op": "parent", "based_on_revision": rev + 1})
	if _, err = edit.InvokableRun(withToolStep(ctx, "parent-camera"), link); err != nil {
		t.Fatal(err)
	}
	var driver, child bool
	for _, obj := range f.objectsOf(doc) {
		if len(obj.BoneLinks) == 0 || obj.BoneLinks[0].Driver == nil {
			continue
		}
		k := obj.BoneLinks[0]
		if obj.ID == id {
			driver = k.Mode == "follow" && k.Driver.Bone == "leftHand"
		}
		if obj.ID == camera {
			child = k.Mode == "parent" && k.Driver.Bone == "leftHand"
		}
	}
	if !driver || !child {
		t.Fatal("grip and passive camera must coexist")
	}
}
