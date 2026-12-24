//go:build shootdemo

package creativeagent

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
)

// Real scene transactions and the CPU-only solver. No chat or media provider.
func TestShootDemoBoneLinkTools(t *testing.T) {
	if _, err := os.Stat("../../../var/v9/builtin/catalog.json"); os.IsNotExist(err) {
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
	var id string
	for _, obj := range f.objectsOf(doc) {
		if obj.Name == "练习剑" && obj.Kind == "group" && len(obj.BoneLinks) == 1 {
			id = obj.ID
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
	for _, obj := range f.objectsOf(doc) {
		if obj.ID == id && obj.BoneLinks[0].Driver.Bone == "leftHand" {
			return
		}
	}
	t.Fatal("driver was not persisted")
}
