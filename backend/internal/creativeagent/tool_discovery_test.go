package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestDiscoveryPairedCorrection(t *testing.T) {
	f := setup(t)
	run, _ := queuedRun(t, f)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(call("missing", 0, "unknown_tool", "{}"), call("read", 1, readCanvasTool, `{"offset":0,"limit":10}`), call("bad", 2, editCanvasTool, `{"bogus":true}`), call("hidden", 3, readHistoryTool, `{"before_ordinal":0,"limit":1}`), call("off", 4, searchWebTool, `{"query":"图"}`))}}
	f.vendor.script = s.answer
	got := f.resume(run.ID)
	if got.State != RunSucceeded || len(s.seen) != 2 {
		t.Fatalf("state %s, %s after %d requests", got.State, got.ErrorCode, len(s.seen))
	}
	r := s.request(2)
	if offered(s.request(1), readHistoryTool) || !offered(r, readHistoryTool) || toolResult(r, 3) == "" || strings.Contains(toolResult(r, 3), "refused") || toolResult(r, 4) != toolResult(r, 0) {
		t.Fatalf("hidden call or refusal: %v %s %s", toolNames(r), toolResult(r, 3), toolResult(r, 4))
	}
	if !strings.Contains(toolResult(r, 0), "creative_tool_refused") || !strings.Contains(toolResult(r, 1), "nodes") || !strings.Contains(toolResult(r, 2), "creative_tool_input_invalid") || !strings.Contains(toolResult(r, 2), "bogus") {
		t.Fatalf("%s / %s / %s", toolResult(r, 0), toolResult(r, 1), toolResult(r, 2))
	}
}

type catalogProbe string

func (k catalogProbe) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: string(k), Desc: "核对道具", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{})}, nil
}
func (k catalogProbe) InvokableRun(context.Context, string, ...tool.Option) (string, error) {
	return `{"checked":true}`, nil
}

func hundredTools() []agentToolDefinition {
	defs := agentToolDefinitions()
	for i := 0; i < 100; i++ {
		key := fmt.Sprintf("zz_probe_%03d", i)
		defs = append(defs, agentToolDefinition{entry: ToolEntry{Key: key, Version: 3, DisplayName: "道具", EffectClass: "read_only"}, bind: func(*runtimeHandler) tool.InvokableTool { return catalogProbe(key) }})
	}
	return defs
}
func TestDiscoveryRegistry(t *testing.T) {
	defs := hundredTools()
	if err := validateToolDefinitions(defs); err != nil {
		t.Fatal(err)
	}
	for _, d := range defs {
		if d.entry.Key == "search_tools" && d.internal {
			return
		}
	}
	t.Fatal("no internal discovery tool")
}
func TestDiscoveryHundred(t *testing.T) {
	f := setup(t)
	f.service.definitions = hundredTools()
	run, _ := queuedRun(t, f)
	const tail = "zz_probe_099"
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(call("pick", 0, searchToolsTool, `{"names":["zz_probe_099","load_skill","absent"]}`)), imageTurn(call("use", 0, tail, "{}"))}}
	declaredTurns(t, s)
	f.vendor.script = s.answer
	held := cutBatch(t, f, run.ID, searchToolsTool)
	out, err := f.service.executeTurn(t.Context(), f.alice, held)
	if err != nil || !out.Delivered || len(s.seen) != 3 {
		t.Fatal(err, len(s.seen))
	}
	var page toolPage
	if offered(s.request(1), tail) || !offered(s.request(2), tail) || !offered(s.request(1), searchToolsTool) || !strings.Contains(toolResult(s.request(3), 0), "checked") {
		t.Fatal(toolNames(s.request(1)), toolNames(s.request(2)))
	}
	if json.Unmarshal([]byte(toolResult(s.request(2), 0)), &page) != nil || len(page.Matches) != 2 || page.Matches[0].Name != tail || page.Matches[0].Version != 3 || page.Matches[1].Version != 2 || !slices.Equal(page.Unavailable, []string{"absent"}) {
		t.Fatal(page)
	}
	for _, r := range s.seen {
		if len(r.Chat.Tools) > 64 {
			t.Fatal(len(r.Chat.Tools))
		}
	}
	if f.count("creative_agent_steps", "run_id=$1 AND tool_key='search_tools'", run.ID) != 1 || f.count("creative_agent_steps", "run_id=$1 AND tool_key=$2 AND tool_version=3", run.ID, tail) != 1 {
		t.Fatal("search replayed or wrong version")
	}
}
func TestDiscoveryBoundedPages(t *testing.T) {
	var entries []toolMatch
	var names []string
	for i := 0; i < 100; i++ {
		name := fmt.Sprintf("item_%03d", i)
		names = append(names, name)
		entries = append(entries, matchEntry(ToolEntry{Key: name, DisplayName: "示范", Version: 2, EffectClass: "write"}, strings.Repeat("检查\n<>&\"🙂", 300)))
	}
	var seen []string
	read := func(q toolQuery) toolPage {
		raw, err := discoverPage("a", q, entries)
		var p toolPage
		if err != nil || len(raw) > 8192 || !utf8.ValidString(raw) || strings.Contains(raw, "�") || json.Unmarshal([]byte(raw), &p) != nil || p.Matches == nil || p.Unavailable == nil || len(p.Matches) > 8 {
			t.Fatal(err, len(raw))
		}
		for _, m := range p.Matches {
			if m.Description == "" {
				t.Fatal(m)
			}
		}
		return p
	}
	p := read(toolQuery{Names: names[:8]})
	if len(p.Matches) != 8 || p.NextCursor != "" {
		t.Fatal(p)
	}
	p = read(toolQuery{})
	cursor := p.NextCursor
	for i := 0; i < 15; i++ {
		for _, item := range p.Matches {
			seen = append(seen, item.Name)
		}
		if p.NextCursor == "" {
			break
		}
		p = read(toolQuery{Cursor: p.NextCursor})
	}
	if !slices.Equal(seen, names) {
		t.Fatal(seen)
	}
	if _, err := discoverPage("b", toolQuery{Cursor: cursor}, entries); err == nil {
		t.Fatal("cross-run cursor")
	}
	if _, err := discoverPage("a", toolQuery{Query: "item", Cursor: cursor}, entries); err == nil {
		t.Fatal("changed query")
	}
	if _, err := discoverPage("a", toolQuery{Cursor: cursor}, entries[1:]); err == nil {
		t.Fatal("changed catalog")
	}
}
func TestDiscoveryVocabulary(t *testing.T) {
	f := setup(t)
	model, _ := f.service.models.Model(testModelKey)
	model.Capability.ImageInput = true
	h := &runtimeHandler{held: claim{Model: model}, service: f.service}
	for _, tc := range []struct{ q, key string }{
		{"导出当前摄像机的白模图和线稿", exportShotsTool}, {"把相机看到的线稿放到画布上", exportShotsTool}, {"查角色的三视图", searchAssetsTool}, {"对照右手握柄检查穿模", renderViewTool}, {"LINEART", exportShotsTool}, {"不存在的能力", ""},
	} {
		raw, err := h.searchTools(t.Context(), fmt.Sprintf(`{"query":%q}`, tc.q))
		var p toolPage
		if err != nil || json.Unmarshal([]byte(raw), &p) != nil {
			t.Fatal(err, raw)
		}
		var got []string
		for _, m := range p.Matches {
			got = append(got, m.Name)
		}
		t.Log(tc.q, got)
		if tc.key != "" && (len(got) == 0 || got[0] != tc.key) || tc.key == "" && len(got) != 0 {
			t.Error(got)
		}
	}
	for _, bad := range []string{"null", `{"query":null}`, `{"query":33}`, `{"other":1}`, `{"domain":""}`, `{"cursor":""}`, `{"names":[]}`, `{"names":["a","a"]}`, `{"names":["a"],"query":"x"}`, `{"names":["3a"]}`, `{"names":[null]}`, `{"query":"` + strings.Repeat("卡", 129) + `"}`} {
		if _, err := parseToolQuery(bad); err == nil {
			t.Fatal(bad)
		}
	}
	raw, err := h.searchTools(t.Context(), `{"names":["recall_views","search_tools","read_library","search_assets"]}`)
	if err != nil || !strings.Contains(raw, "source=builtin") || !strings.Contains(raw, `"unavailable":["recall_views","search_tools","read_library"]`) {
		t.Fatal(err, raw)
	}
	for _, k := range []string{searchToolsTool, recallViewsTool} {
		if f.service.registeredToolRefs()[toolRef(k, 1)] {
			t.Fatal(k)
		}
		tools, err := f.external(false).List()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(tools)
		if strings.Contains(string(b), k) {
			t.Fatal("external leak", k)
		}
	}
}

func TestDiscoveryEditorSwitch(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(call("overview", 0, readCanvasTool, `{"offset":0,"limit":10}`), call("bad", 1, loadSkillTool, `{"skill_version_id":"missing"}`)),
		imageTurn(call("find", 0, searchToolsTool, `{"query":"查角色的三视图"}`)),
		imageTurn(call("look", 0, searchAssetsTool, `{"source":"builtin","query":"红砖","limit":5}`)),
		imageTurn(sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})),
		imageTurn(imageCall("change", doc, "2", imageRenameLayer("发丝修饰"))),
	}}
	declaredTurns(t, s)
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || len(s.seen) != 6 || imageRevision(t, f, doc) != 3 {
		t.Fatal(run.State, run.ErrorCode, len(s.seen))
	}
	for i, r := range s.seen {
		for _, k := range []string{readImageDocTool, inspectImageTool, editImageDocTool, paintImageTool, getImageSelectionTool, searchToolsTool, readResultTool} {
			if !offered(r, k) {
				t.Fatalf("%d missing %s: %v", i, k, toolNames(r))
			}
		}
		if offered(r, writeModelTool) || offered(r, readSkillTool) || i < 2 && offered(r, searchAssetsTool) {
			t.Fatal(i, toolNames(r))
		}
	}
	if !offered(s.request(3), searchAssetsTool) || !strings.Contains(toolResult(s.request(4), 0), "red_brick") {
		t.Fatal(toolNames(s.request(3)), toolResult(s.request(4), 0))
	}
}

func TestDiscoveryParallelOrder(t *testing.T) {
	f := setup(t)
	run, _ := queuedRun(t, f)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(call("a", 0, searchToolsTool, `{"names":["export_shots","read_scene"]}`), call("b", 1, searchToolsTool, `{"names":["edit_scene","read_scene"]}`)),
		imageTurn(call("none", 0, searchToolsTool, `{"domain":"nowhere"}`))}}
	f.vendor.script = s.answer
	if got := f.resume(run.ID); got.State != RunSucceeded || len(s.seen) != 3 {
		t.Fatal(got.State, got.ErrorCode, len(s.seen))
	}
	for _, k := range []string{editCanvasTool, readCanvasTool, searchToolsTool} {
		if !offered(s.request(1), k) {
			t.Fatal(k)
		}
	}
	// Query order belongs to each search receipt. Only the outgoing
	// declarations are canonicalized, regardless of completion order.
	for i, want := range [][]string{{exportShotsTool, readSceneTool}, {editSceneTool, readSceneTool}} {
		var page toolPage
		if err := json.Unmarshal([]byte(toolResult(s.request(2), i)), &page); err != nil || len(page.Matches) != 2 || page.Matches[0].Name != want[0] || page.Matches[1].Name != want[1] {
			t.Fatal(i, page, err)
		}
	}
	a := toolNames(s.request(2))
	if len(a) < 3 || !slices.Equal(a[len(a)-3:], []string{editSceneTool, exportShotsTool, readSceneTool}) {
		t.Fatal(a)
	}
	// An empty query adds nothing and no longer retracts earlier matches.
	if !slices.Equal(toolNames(s.request(3)), a) || toolResult(s.request(3), 0) != `{"matches":[],"unavailable":[],"next_cursor":""}` {
		t.Fatal(toolNames(s.request(3)), toolResult(s.request(3), 0))
	}
}

func discoveryMethod(t *testing.T, f *fixture, slug string) SkillEntry {
	t.Helper()
	p, err := f.service.ListSkills(t.Context(), f.alice, slug, "", 20)
	if err != nil || len(p.Items) != 1 {
		t.Fatal(slug, p, err)
	}
	return p.Items[0]
}
func TestDiscoveryPoseAndExport(t *testing.T) {
	for _, mode := range []string{"selected", "loaded", "constrained"} {
		t.Run(mode, func(t *testing.T) {
			manual := mode == "selected"
			f, c, consent, doc := visualScene(t, true)
			if mode == "constrained" {
				f.service.limits.InputTextBytes = 96 << 10
				f.service.limits.ImagePreviewCount = 1
			}
			if _, err := f.skills.SyncPlatform(t.Context(), os.DirFS("../../../deploy/creative-skills")); err != nil {
				t.Fatal(err)
			}
			posing := discoveryMethod(t, f, "scene-posing")
			base := discoveryMethod(t, f, "scene-fundamentals")
			hero, cam := sceneObjectID("hero"), sceneObjectID("camera")
			f.placeOnCanvas(doc)
			f.addHumanoidHero(doc, hero, "测试主体")
			f.writeScene(creativedocument.Photographer, doc, []string{"objects"}, map[string]any{"op": "add_objects", "objects": []any{
				map[string]any{"id": cam, "kind": "camera", "name": "机位", "parent_id": nil, "order": 2, "visible": true, "locked": false,
					"transform": map[string]any{"position": []float64{0, 1, 5}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "camera": map[string]any{"focal_mm": 50}},
			}})
			load := func(m SkillEntry) llmgateway.ToolCall {
				return sceneCall("load", loadSkillTool, map[string]any{"skill_version_id": m.VersionID})
			}
			s := &script{}
			segments := []InstructionSegment{{Type: "text", Text: "检查右手握柄并导出白模图和线稿"}}
			if manual {
				segments = append(segments, InstructionSegment{Type: "skill_ref", SkillID: posing.SkillID, SkillVersionID: posing.VersionID})
			} else {
				s.turns = append(s.turns, imageTurn(load(posing)))
			}
			off := len(s.turns)
			s.turns = append(s.turns,
				imageTurn(sceneCall("guide", readSkillTool, map[string]any{"skill_version_id": posing.VersionID, "path": "references/joint-guide.md"})),
				func(r llmgateway.ProviderRequest) llmgateway.Result {
					return scriptedResult(r, sceneCall("details", readResultTool, map[string]any{"item_id": lastTool(r)["item_id"], "offset": 0, "limit": 4096}), llmgateway.ToolCall{ID: "base", Name: loadSkillTool, Arguments: load(base).Arguments})
				},
				imageTurn(sceneCall("read", readSceneTool, map[string]any{"document_id": doc})),
				func(r llmgateway.ProviderRequest) llmgateway.Result {
					return scriptedResult(r, sceneCall("pose", poseCharacterTool, map[string]any{"document_id": doc, "based_on_revision": lastTool(r)["revision"], "object_id": hero, "right_hand_pose": map[string]any{"preset": "grip", "strength": 0.8}}))
				},
				imageTurn(sceneCall("check", renderViewTool, map[string]any{"document_id": doc, "camera_object_id": cam})),
				imageTurn(call("discover", 0, searchToolsTool, `{"query":"导出当前摄像机的白模图和线稿"}`)),
				imageTurn(sceneCall("export", exportShotsTool, map[string]any{"document_id": doc, "passes": []string{"clay", "line"}})),
			)
			declaredTurns(t, s)
			f.vendor.script = s.answer
			run, err := f.startRun(f.alice, c.ID, consent.ID, segments...)
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 3; i++ {
				if got := f.resume(run.ID); got.State != RunWaitingClient {
					t.Fatalf("stage %d %s %s requests %d", i, got.State, got.ErrorCode, len(s.seen))
				}
				if i == 0 {
					if res := f.claimAndCompleteSolvePose(map[string]any{"pose": map[string]any{"rightIndexProximal": map[string]any{"rotation": []float64{0, 0.1, 0, 0.994987}}}}); res.State != creativescene.JobSucceeded {
						t.Fatal(res)
					}
				} else if res := f.hostCompletes(); res.State != creativescene.JobSucceeded {
					t.Fatal(res)
				}
			}
			if got := f.resume(run.ID); got.State != RunSucceeded || len(s.seen) != off+8 {
				t.Fatal(got.State, got.ErrorCode, len(s.seen))
			}
			for i, r := range s.seen {
				t.Logf("request %d, tools %d, definitions %d, input %d, images %d", i+1, len(r.Chat.Tools), toolDefinitionBytes(r.Chat.Tools), llmgateway.EstimateInputTokens(r.Chat), len(materialImages(r)))
			}
			for _, n := range []int{1, 3, 4, 5} {
				for _, k := range []string{readSkillTool, readSceneTool, poseCharacterTool, renderViewTool, searchAssetsTool, readAssetTool} {
					if !offered(s.request(off+n), k) {
						t.Fatal(n, k, toolNames(s.request(off+n)))
					}
				}
			}
			if !offered(s.request(off+3), editSceneTool) || !strings.Contains(toolResult(s.request(off+3), 0), "人形关节语义") {
				t.Fatal("method or resource missing", toolResult(s.request(off+3), 1)[:min(130, len(toolResult(s.request(off+3), 1)))])
			}
			if len(materialImages(s.request(off+6))) < 1 || offered(s.request(off+6), exportShotsTool) || !offered(s.request(off+7), exportShotsTool) || !strings.Contains(toolResult(s.request(off+8), 0), "nodes") {
				t.Fatal("actual render/export evidence", toolNames(s.request(off+6)), materialImages(s.request(off+6)), toolResult(s.request(off+8), 0))
			}
		})
	}
}

func TestDiscoveryDependency(t *testing.T) {
	f := setup(t)
	gen := &stubGenerator{}
	f.service.SetGenerator(gen)
	run, _ := queuedRun(t, f)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(
		call("prompt", 0, setNodePromptTool, `{"node_id":"photo","bogus":true}`),
		call("gen", 1, generateNodeTool, `{"node_id":"photo","draft_revision":1}`),
		call("read", 2, readCanvasTool, `{"offset":0,"limit":10}`))}}
	f.vendor.script = s.answer
	if got := f.resume(run.ID); got.State != RunSucceeded || len(s.seen) != 2 {
		t.Fatal(got.State, got.ErrorCode)
	}
	r := s.request(2)
	if len(gen.calls) != 0 || !strings.Contains(toolResult(r, 1), "未执行") || !strings.Contains(toolResult(r, 2), "nodes") {
		t.Fatal(len(gen.calls), toolResult(r, 0), toolResult(r, 1), toolResult(r, 2))
	}
	if needsToolOutput(generateNodeTool, `{"node_id":"different"}`, call("prompt", 0, setNodePromptTool, `{"node_id":"photo"}`)) {
		t.Fatal("unrelated target blocked")
	}
}

func TestDiscoveryPressureAndOrder(t *testing.T) {
	f := setup(t)
	f.service.definitions = hundredTools()
	model, _ := f.service.models.Model(testModelKey)
	h := runtimeHandler{service: f.service, held: claim{Model: model}}
	var calls []schema.ToolCall
	var messages []*schema.Message
	for i := range 10 {
		var names []string
		for j := range 8 {
			names = append(names, fmt.Sprintf("zz_probe_%03d", i*8+j))
		}
		b, _ := json.Marshal(map[string]any{"names": names})
		key := fmt.Sprint(i)
		calls = append(calls, schema.ToolCall{ID: key, Function: schema.FunctionCall{Name: searchToolsTool, Arguments: string(b)}})
		reply, err := h.searchTools(t.Context(), string(b))
		if err != nil {
			t.Fatal(err)
		}
		messages = append(messages, schema.ToolMessage(reply, key))
	}
	messages = append([]*schema.Message{schema.AssistantMessage("", calls)}, messages...)
	_, defs, hint, err := h.chooseTools(t.Context(), messages, 1<<20)
	if err != nil || len(defs) != 64 || !strings.Contains(hint, "zz_probe_079") {
		t.Fatal(err, len(defs), hint)
	}
	slices.Reverse(messages[1:])
	_, reversed, hint2, err := h.chooseTools(t.Context(), messages, 1<<20)
	if err != nil || toolOrderDigest(defs) != toolOrderDigest(reversed) || hint2 != hint {
		t.Fatal(err, hint, hint2)
	}
	_, small, notice, err := h.chooseTools(t.Context(), messages, 3500)
	if err != nil || len(small) >= len(defs) || toolDefinitionBytes(small)+len(notice) > 3500 || !strings.Contains(notice, "暂未展开") {
		t.Fatal(err, len(small), toolDefinitionBytes(small)+len(notice), notice)
	}
}

func TestDiscoveryTextScene(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	if _, err := f.skills.SyncPlatform(t.Context(), os.DirFS("../../../deploy/creative-skills")); err != nil {
		t.Fatal(err)
	}
	base := discoveryMethod(t, f, "scene-fundamentals")
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(sceneCall("read", readSceneTool, map[string]any{"document_id": doc}), call("find", 1, searchToolsTool, `{"names":["render_view","export_shots"]}`))}}
	declaredTurns(t, s)
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "skill_ref", SkillID: base.SkillID, SkillVersionID: base.VersionID}, InstructionSegment{Type: "text", Text: "核对参数"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || len(s.seen) != 2 {
		t.Fatal(got.State, got.ErrorCode)
	}
	for _, r := range s.seen {
		if offered(r, renderViewTool) || offered(r, recallViewsTool) || !offered(r, readSkillTool) || !offered(r, readSceneTool) || !strings.Contains(requestText(r), "仅能核对文字") {
			t.Fatal(toolNames(r))
		}
	}
	if !offered(s.request(2), exportShotsTool) || !strings.Contains(toolResult(s.request(2), 1), `"unavailable":["render_view"]`) || !strings.Contains(toolResult(s.request(2), 0), "revision") {
		t.Fatal(toolResult(s.request(2), 1))
	}
}

func TestDiscoverySearchAfterExit(t *testing.T) {
	f := setup(t)
	run, _ := queuedRun(t, f)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(call("lookup", 0, searchToolsTool, `{"names":["export_shots"]}`))}}
	f.vendor.script = s.answer
	cutBatch(t, f, run.ID, searchToolsTool)
	resumeSyncBatchInChild(t, f, run)
	if f.count("creative_agent_steps", `run_id=$1 AND kind='model' AND state='succeeded' AND input->'Tools' @> '[{"Name":"export_shots"}]'::jsonb`, run.ID) != 1 {
		t.Fatal("the child must receive the discovered definition exactly once")
	}
}

// A normal script may only advance with the native tools this request
// actually carries. Adversarial cases intentionally use the raw script.
func declaredTurns(t *testing.T, s *script) {
	t.Helper()
	for i, step := range s.turns {
		s.turns[i] = func(r llmgateway.ProviderRequest) llmgateway.Result {
			result := step(r)
			for _, c := range result.ToolCalls {
				if !offered(r, c.Name) {
					t.Errorf("turn %d tried to use undeclared %s, offered %v", i+1, c.Name, toolNames(r))
					return scriptedResult(r)
				}
			}
			return result
		}
	}
}

// A result already shown belongs to its original step. Access to a new
// operation is re-evaluated even when the previous lookup is replayed.
func TestDiscoveryAvailabilityAfterRecovery(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	f.agree(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "查找整理素材的方法"})
	if err != nil {
		t.Fatal(err)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(call("discover", 0, searchToolsTool, `{"names":["read_library","organize_assets"]}`)),
		imageTurn(call("stale", 0, readLibraryTool, `{}`), call("independent", 1, readCanvasTool, `{"offset":0,"limit":10}`)),
	}}
	f.vendor.script = s.answer
	held := cutBatch(t, f, run.ID, searchToolsTool)
	f.agree(f.alice, false)
	if _, err := f.service.executeTurn(t.Context(), f.alice, held); err != nil || len(s.seen) != 3 {
		t.Fatal(err, len(s.seen))
	}
	for _, n := range []int{2, 3} {
		if offered(s.request(n), readLibraryTool) || offered(s.request(n), organizeAssetsTool) {
			t.Fatal(toolNames(s.request(n)))
		}
	}
	if !strings.Contains(toolResult(s.request(2), 0), `"name":"organize_assets"`) || toolResult(s.request(3), 0) != unavailableReply || !strings.Contains(toolResult(s.request(3), 1), "nodes") {
		t.Fatal(toolResult(s.request(2), 0), toolResult(s.request(3), 0))
	}
	f.agree(f.alice, true)
	if _, err := f.service.executeTurn(t.Context(), f.alice, held); err != nil || len(s.seen) != 3 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='search_tools'", run.ID) != 1 {
		t.Fatal("repeated a recorded request", err, len(s.seen))
	}
}

func TestDiscoveryPriorRegistry(t *testing.T) {
	f := setup(t)
	model, _ := f.service.models.Model(testModelKey)
	h := &runtimeHandler{service: f.service, held: claim{Model: model}, preDiscovery: true}
	previous, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.preDiscovery = false
	cp, err := newRunCheckpoint(h)
	if err != nil {
		t.Fatal(err)
	}
	if previous == cp.registryDigest {
		t.Fatal("registry version was not distinguished")
	}
	if err := cp.matchOlderRegistry(previous); err != nil || !h.preDiscovery || h.preViews || h.allowed(searchToolsTool) {
		t.Fatal("incorrect P0-B compatibility", err)
	}
	_, defs, _, err := h.chooseTools(t.Context(), nil, 1<<20)
	if err != nil || !slices.ContainsFunc(defs, func(d llmgateway.ToolDefinition) bool { return d.Name == readSceneTool }) {
		t.Fatal("lost original execution bindings", err)
	}
}

func TestDiscoveryAtomicCorrection(t *testing.T) {
	f := setup(t)
	run, _ := queuedRun(t, f)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(call("bad", 0, editCanvasTool, `{"actions":[{"type":"add_node","key":"p","node_type":"image"},{"type":"set_text","node_id":"p","text":"字"}]}`), call("after", 1, readCanvasTool, `{"offset":0,"limit":10}`)),
		imageTurn(call("fix", 0, editCanvasTool, `{"actions":[{"type":"add_node","key":"p","node_type":"text","text":"字"}]}`), call("confirm", 1, readCanvasTool, `{"offset":0,"limit":10}`)),
	}}
	declaredTurns(t, s)
	f.vendor.script = s.answer
	if got := f.resume(run.ID); got.State != RunSucceeded || len(s.seen) != 3 {
		t.Fatal(got.State, got.ErrorCode)
	}
	if !strings.Contains(toolResult(s.request(2), 0), "第 2 个动作") || !strings.Contains(toolResult(s.request(2), 1), `"node_count":0`) || !strings.Contains(toolResult(s.request(3), 1), `"node_count":1`) {
		t.Fatal(toolResult(s.request(2), 0), toolResult(s.request(2), 1), toolResult(s.request(3), 1))
	}
}

func TestDiscoveryRetentionPressure(t *testing.T) {
	for _, stress := range []bool{false, true} {
		t.Run(fmt.Sprint(stress), func(t *testing.T) {
			f := setup(t)
			run, _ := queuedRun(t, f)
			model, _ := f.service.models.Model(testModelKey)
			const args = `{"names":["export_shots","edit_scene","read_scene","pose_character","write_model","read_history","read_canvas","edit_canvas"]}`
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
				imageTurn(call("a", 0, searchToolsTool, args)),
				func(r llmgateway.ProviderRequest) llmgateway.Result {
					rr := scriptedResult(r, call("b", 0, searchToolsTool, `{"domain":"nowhere"}`))
					pressure := int64(model.InputWindowTokens() - 10)
					if stress {
						rr.Usage.InputTotalTokens = &pressure
					}
					return rr
				},
				imageTurn(call("c", 0, searchToolsTool, `{"domain":"nowhere"}`)),
			}}
			f.vendor.script = s.answer
			got := f.resume(run.ID)
			for i, r := range s.seen {
				b, err := json.Marshal(r.Chat.Messages)
				if err != nil {
					t.Fatal(err)
				}
				if i >= 2 && (strings.Contains(string(b), "shortened") != stress || strings.Contains(string(b), handoffHint) != stress) {
					t.Fatalf("step %d, expected handoff=%v", i+1, stress)
				}
				t.Logf("step=%d lastResultBytes=%d export_shots=%v shortened=%v cue=%v", i+1, len(toolResult(r, 0)), offered(r, exportShotsTool), strings.Contains(string(b), "shortened"), strings.Contains(string(b), handoffHint))
			}
			if got.State != RunSucceeded || len(s.seen) != 4 {
				t.Fatal(got.State, got.ErrorCode, len(s.seen))
			}
			if !offered(s.request(4), exportShotsTool) {
				t.Error("lost previous match")
			}
		})
	}
}
