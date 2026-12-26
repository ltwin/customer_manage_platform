//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func studioSet(t *testing.T) (*fixture, Conversation, string) {
	t.Helper()
	useStudio(t)
	raw, err := os.ReadFile("../creativescene/models.json")
	if err != nil {
		t.Fatal(err)
	}
	creativescene.UseBuiltinModelsForTest(t, raw)
	f, conv, _, doc := visualScene(t, true)
	c, err := creativecanvas.GetCanvas(t.Context(), f.alice, f.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = creativecanvas.ApplyCommands(t.Context(), f.alice, command(t, creativecanvas.BatchInput{CanvasID: c.ID, ExpectedTopologyRevision: c.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(c), Actions: []creativecanvas.Action{{Type: "add_node", NodeID: "cwnode_" + uuid.NewString(), TypeKey: "core.scene", DocumentID: doc}}}))
	if err != nil {
		t.Fatal(err)
	}
	return f, conv, doc
}
func approveRole(t *testing.T, f *fixture, name string) creativecanvas.ProjectCardResult {
	t.Helper()
	r, err := creativecanvas.SaveProjectCard(t.Context(), f.alice, command(t, creativecanvas.ProjectCardInput{Canvas: f.canvasID, Card: &creativecontent.CharacterPayload{Name: name, Appearance: "测试夹克", Views: []creativecontent.CharacterView{{ContentRevisionID: f.unlistedImage(), View: "front"}}, Sources: []creativecontent.CharacterSource{}}}))
	if err != nil {
		t.Fatal(err)
	}
	var got creativecanvas.ProjectCardResult
	if err = json.Unmarshal(r.Outcome.Response, &got); err != nil {
		t.Fatal(err)
	}
	return got
}
func TestShootDemoStudioCast(t *testing.T) {
	f, conv, doc := studioSet(t)
	t.Chdir("../../..")
	pkg, err := creativeskill.ReadPackage(os.DirFS("docs/prototypes/creative-workspace/v15/skills/cosplay-shoot-planning.v1"))
	if err != nil {
		t.Fatal(err)
	}
	req := pkg.Request(creativeskill.PublishIntent{Origin: "platform", Activate: true, OperationID: uuid.NewString()})
	req.DisplayName = "临时改名"
	version := f.runImport(f.platform, req)
	consent := libraryConsent(t, f, conv.ID)
	r, err := f.startRun(f.alice, conv.ID, consent.ID, InstructionSegment{Type: "text", Text: "先核对两个角色"}, InstructionSegment{Type: "skill_ref", SkillID: version.SkillID, SkillVersionID: version.ID})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	task, err := f.service.newRunExecution(t.Context(), f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	h := task.runtime
	if !h.requiresCharacter() {
		t.Fatal("missing character binding declaration")
	}
	raw, err := exec.CommandContext(t.Context(), "node", "--input-type=module", "-e", `import {fixture} from './frontend/scripts/shoot14-fixtures.mjs';console.log(JSON.stringify(fixture()))`).Output()
	if err != nil {
		t.Fatal(err)
	}
	var v map[string]any
	if err = json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	run := func(key string) (string, error) {
		design, _ := json.Marshal(v)
		args, _ := json.Marshal(seriesArgs{ID: doc, Revision: 1, Design: string(design)})
		return (&seriesTool{h}).InvokableRun(withToolStep(t.Context(), key), string(args))
	}
	if _, err = run("none"); err == nil || !strings.Contains(err.Error(), "缺少已确认造型") {
		t.Fatal("without a role", err)
	}
	v["subject"] = "anonymous"
	if _, err = run("anonymous"); err == nil || !strings.Contains(err.Error(), "确认角色卡") || h.docRevision(t, doc) != 1 {
		t.Fatal("cannot bypass the declared role constraint", err)
	}
	delete(v, "subject")
	first := approveRole(t, f, "测试甲")
	roles := v["cast"].([]any)
	roles[0].(map[string]any)["character_revision_id"] = first.Revision
	if _, err = run("missing"); err == nil || h.docRevision(t, doc) != 1 {
		t.Fatal("second missing")
	}
	second := approveRole(t, f, "测试乙")
	roles[1].(map[string]any)["character_revision_id"] = second.Revision
	result, err := run("both")
	if err != nil {
		t.Fatal(err)
	}
	var out struct {
		Shots []struct {
			Marker creativescene.Marker `json:"marker"`
		} `json:"shots"`
	}
	if err = json.Unmarshal([]byte(result), &out); err != nil || len(out.Shots) != 3 {
		t.Fatal(err, result)
	}
	a, b := out.Shots[0].Marker.CastRefs, out.Shots[1].Marker.CastRefs
	if len(a) != 2 || len(b) != 2 || a[0].ActorID != b[1].ActorID || a[0].RevisionID != first.Revision || b[0].NodeID != second.Node {
		t.Fatal("swapped", a, b)
	}
	args, _ := json.Marshal(map[string]any{"document_id": doc, "shot": out.Shots[1].Marker.ID})
	brief, err := (&shotReader{h}).InvokableRun(t.Context(), string(args))
	if err != nil || !strings.Contains(brief, second.Revision) || !strings.Contains(brief, "\"frame\":24") || !strings.Contains(brief, "\"revision\":2") || !strings.Contains(brief, "prop_high") || strings.Contains(brief, "leftUpperArm") {
		t.Fatal(brief, err)
	}
}

func TestShootDemoStudioAuditionToPlan(t *testing.T) {
	f, conv, doc := studioSet(t)
	c := approveRole(t, f, "角色甲")
	consent := libraryConsent(t, f, conv.ID)
	ctx := t.Context()
	t.Chdir("../../..")
	design := `{"place":"hall","cast":[{"name":"角色甲","model":"female","id":"a","character_revision_id":"` + c.Revision + `"}],"shots":[{"name":"止步","intent":"停下","adaptation":"提起右臂","actors":[{"id":"a","at":[0,0,0],"pose_id":"natural_stand@1","joints":{"chest":{"yaw":1}}}],"camera":{"mm":47,"at":[0,1,3.8],"to":[0,1,0],"aspect":"2:3"},"alternatives":[{"name":"回护","actors":[{"id":"a","at":[0,0,0],"pose_id":"pose_cosplay_command@1","joints":{"chest":{"roll":4}}}]}]}]}`
	toolCall := func(key, body string) llmgateway.ToolCall {
		raw, _ := json.Marshal(seriesArgs{ID: doc, Revision: 1, Design: body})
		return call("study", 0, key, string(raw))
	}
	var selected, plan string
	checked := false
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		switch n {
		case 1:
			return scriptedResult(r, toolCall(trialTool, design)), nil
		case 2:
			result := lastTool(r)
			id, _ := result["study"].(string)
			if id == "" {
				t.Errorf("no rehearsal %v", result)
				return scriptedResult(r), nil
			}
			return scriptedResult(r, toolCall("compose_shots", `{"study":"`+id+`","picks":[2]}`)), nil
		case 3:
			var written struct {
				Shots []struct {
					Marker creativescene.Marker `json:"marker"`
				} `json:"shots"`
			}
			body, _ := json.Marshal(lastTool(r))
			if json.Unmarshal(body, &written) != nil || len(written.Shots) != 1 || written.Shots[0].Marker.Name != "回护" {
				t.Errorf("not written %s", body)
				break
			}
			selected = written.Shots[0].Marker.ID
			return scriptedResult(r, call("make", 0, editCanvasTool, `{"actions":[{"type":"add_node","key":"plan","node_type":"shoot_plan","title":"试拍策划"}]}`)), nil
		case 4:
			docs, _ := lastTool(r)["documents"].(map[string]any)
			plan, _ = docs["plan"].(string)
			if plan == "" {
				t.Errorf("missing plan %v", lastTool(r))
				break
			}
			return scriptedResult(r, call("read", 0, "read_plan", `{"document_id":"`+plan+`"}`)), nil
		case 5:
			if lastTool(r)["revision"] != "1" {
				t.Errorf("missing revision %v", lastTool(r))
				break
			}
			patch, _ := json.Marshal(map[string]any{
				"story": "闻声回头", "prep": "核对服装\n保留通道",
				"shots": []any{map[string]any{"scene": doc, "marker": selected, "name": "回护", "cue": "向外走，停，下巴收一点。", "adopted": "2", "light": "前侧光", "method": "纯实拍"}},
			})
			raw, _ := json.Marshal(map[string]any{"document_id": plan, "based_on_revision": "1", "patch_json": string(patch)})
			return scriptedResult(r, call("write", 0, "write_plan", string(raw))), nil
		case 6:
			return scriptedResult(r, call("reread", 0, "read_plan", `{"document_id":"`+plan+`"}`)), nil
		case 7:
			data, _ := json.Marshal(lastTool(r)["plan"])
			p, e := parseShoot(string(data))
			if e != nil || lastTool(r)["revision"] != "2" || len(p.Shots) != 1 || p.Shots[0].Marker != selected || p.Shots[0].Scene != doc || p.Shots[0].Adopted != "2" || !strings.Contains(p.Shots[0].Cue, "下巴") || p.Prep != "核对服装\n保留通道" {
				t.Errorf("missing handoff %s %v", data, e)
				break
			}
			checked = true
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, conv.ID, consent.ID, InstructionSegment{Type: "text", Text: "试摆两次，采用第二种动作并整理成策划"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	if !checked {
		t.Fatal("did not complete the handoff")
	}
	var block string
	if err = f.db.QueryRow("SELECT id FROM creative_agent_blocks WHERE run_id=$1 AND type='tool' ORDER BY ordinal LIMIT 1", run.ID).Scan(&block); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.AuditionPreview(ctx, f.bob, f.canvasID, run.ID, block); err == nil {
		t.Fatal("other account")
	}
	v, err := f.service.AuditionPreview(ctx, f.alice, f.canvasID, run.ID, block)
	if err != nil {
		t.Fatal(err)
	}
	if len(v.(map[string]any)["markers"].([]any)) != 2 {
		t.Fatal("expected two previews")
	}
	if (&runtimeHandler{scope: f.alice}).docRevision(t, doc) != 2 {
		t.Fatal("transient preview made another scene change")
	}
}
