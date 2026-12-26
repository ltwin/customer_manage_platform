//go:build shootdemo

package creativeagent

import (
	"context"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func useStudio(t *testing.T) {
	t.Helper()
	visible := extensionToolVisible
	old, types, guard, bindings, enabled := extensionTools, nodeTypes, beforeExtensionTool, resolveAgentBindings, collaborativeStudio
	t.Cleanup(func() {
		extensionToolVisible = visible
		extensionTools, nodeTypes, beforeExtensionTool, resolveAgentBindings, collaborativeStudio = old, types, guard, bindings, enabled
	})
	EnableStudio()
}
func TestShootDemoStudioSuggestions(t *testing.T) {
	tool := &suggestionsTool{}
	for _, raw := range []string{`{}`, `{"items":["  "]}`, `{"items":["a"," b","b"]}`, `{"items":["/run"]}`, `{"items":["@[ccrv_key]"]}`, `{"items":["普通文字"],"action":"edit_canvas"}`, `{"items":["a","b","c","d"]}`} {
		if _, err := tool.InvokableRun(t.Context(), raw); err == nil {
			t.Error(raw)
		}
	}
	for _, raw := range []string{`{"items":[]}`, `{"items":["试试更收敛的动作","保留这版"]}`} {
		if out, err := tool.InvokableRun(t.Context(), raw); err != nil || out != raw {
			t.Fatalf("bad reply %q %v", out, err)
		}
	}
}

// A real runtime, scripted model, commands and database. Both the earlier
// sibling and a second attempted write must have left the canvas untouched.
func TestShootDemoStudioHandoff(t *testing.T) {
	useStudio(t)
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := contextConsent(t, f, c.ID)
	const empty = `{"actions":[{"type":"add_node","node_type":"scene","title":"不应出现","key":"a","x":0,"y":0}]}`
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		switch n {
		case 1:
			return scriptedResult(r, call("x", 0, editCanvasTool, empty), call("r", 1, "propose_character", `{"name":"旅人","performance":"停下脚步，先回头"}`)), nil
		case 2:
			return scriptedResult(r, call("y", 0, editCanvasTool, empty), call("h", 1, suggestTool, `{"items":["先聊她为什么停下","我想换一套衣服"]}`)), nil
		default:
			return scriptedResult(r), nil
		}
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "请先确认造型"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	var refused int
	var out string
	if err = f.db.QueryRow(`select count(*) filter(where state='failed' and output::text like '%交还创作者%'),coalesce(max(output::text) filter(where state='succeeded' and tool_key='push_suggestions'),'') from creative_agent_steps where run_id=$1`, run.ID).Scan(&refused, &out); err != nil {
		t.Fatal(err)
	}
	canvas, err := creativecanvas.GetCanvas(t.Context(), f.alice, f.canvasID)
	if err != nil || len(canvas.Nodes) != 0 || refused != 2 || !strings.Contains(out, "先聊她为什么停下") {
		t.Fatalf("held %d, card %s, nodes %d %v", refused, out, len(canvas.Nodes), err)
	}
}
func TestShootDemoStudioToolScope(t *testing.T) {
	useStudio(t)
	h := &runtimeHandler{}
	if !studioVisible(h, poseCharacterTool) {
		t.Fatal("unscoped chat")
	}
	s := &creativeskill.Snapshot{Origin: "platform", Manifest: creativeskill.Manifest{Metadata: map[string]any{"allowed-tools": "read_canvas read_asset compose_shots render_view push_suggestions"}}}
	h.held.Skill = s
	if !h.allowed(readCanvasTool) || !h.allowed(readResultTool) || !h.allowed("compose_shots") || h.allowed(poseCharacterTool) || h.allowed(renderViewTool) || h.allowed("generate_node") {
		t.Fatal("tool exposure must be the intersection of skill, model and runtime")
	}
	s.Origin = "account"
	if !studioVisible(h, poseCharacterTool) {
		t.Fatal("custom package must not change tools")
	}
}

func TestShootDemoStudioReplyIssue(t *testing.T) {
	for _, code := range []int{402, 403} {
		f := setup(t)
		waits := useRetryingGateway(t, f)
		f.queue()
		class, expect := "credential_refused", "creative_model_providers_exhausted"
		if code == 402 {
			class, expect = "insufficient_balance", "creative_model_balance_exhausted"
		}
		f.vendor.fail = &llmgateway.ProviderError{Outcome: llmgateway.OutcomeRejected, Class: class, StatusCode: code}
		c := f.conversation(f.alice, f.canvasID)
		run, err := f.startRun(f.alice, c.ID, f.consent(f.alice, c.ID).ID, InstructionSegment{Type: "text", Text: "先聊创意"})
		if err != nil {
			t.Fatal(err)
		}
		if err = f.work(f.alice, run.ID); err != nil {
			t.Fatal(err)
		}
		out, err := f.service.DemoReplyIssue(t.Context(), f.alice, f.canvasID, run.ID)
		if err != nil || out.Code != expect {
			t.Fatalf("status=%d hint=%+v err=%v", code, out, err)
		}
		if code == 402 && out.ReportedBy != "DeepSeek" || code == 403 && (out.ReportedBy != "" || out.Preferred != "") {
			t.Fatalf("incorrect rejection source %+v", out)
		}
		if _, err = f.service.DemoReplyIssue(t.Context(), f.alice, "other", run.ID); err == nil {
			t.Fatal("wrong canvas")
		}
		if _, err = f.service.DemoReplyIssue(t.Context(), f.bob, f.canvasID, run.ID); err == nil {
			t.Fatal("wrong account")
		}
		if f.vendor.calls() != 1 || *waits != 0 {
			t.Fatal("reading the result must not retry")
		}
	}
}
