//go:build shootdemo

package creativeagent

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func useGenerationStudio(t *testing.T) {
	t.Helper()
	old := generationStudio
	oldTools, oldTypes, guard, bindings, enabled, visible := extensionTools, nodeTypes, beforeExtensionTool, resolveAgentBindings, collaborativeStudio, extensionToolVisible
	t.Cleanup(func() {
		generationStudio = old
		extensionTools, nodeTypes, beforeExtensionTool, resolveAgentBindings, collaborativeStudio, extensionToolVisible = oldTools, oldTypes, guard, bindings, enabled, visible
	})
	EnableGenerationStudio()
}

func TestShootDemoGenerationStudioOrder(t *testing.T) {
	useGenerationStudio(t)
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	t.Chdir("../../..")
	pkg, err := creativeskill.ReadPackage(os.DirFS("docs/prototypes/creative-workspace/v16/skills/cosplay-shoot-planning.v1"))
	if err != nil {
		t.Fatal(err)
	}
	v := publishStudioSkill(t, f, pkg)
	consent := libraryConsent(t, f, c.ID)
	const act = `{"actions":[{"type":"add_node","key":"a","node_type":"text","title":"方向","text":"从窗边回头"}]}`
	const proposal = `{"name":"旅人","appearance":"蓝色夹克","after_confirm":"idea"}`
	for _, phase := range []string{"before", "parallel", "later", "other", "bound"} {
		before := f.vendor.calls()
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			if n > before+1 {
				return scriptedResult(r), nil
			}
			if phase == "parallel" {
				return scriptedResult(r, call("a", 0, editCanvasTool, act), call("r", 1, "propose_character", proposal)), nil
			}
			return scriptedResult(r, call("a", 0, editCanvasTool, act)), nil
		}
		if phase == "other" {
			approveRole(t, f, "路人")
		}
		if phase == "bound" {
			approveRole(t, f, "旅人")
		}
		run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "先完成造型"}, InstructionSegment{Type: "skill_ref", SkillID: v.SkillID, SkillVersionID: v.ID})
		if err != nil {
			t.Fatal(phase, err)
		}
		if err = f.work(f.alice, run.ID); err != nil {
			t.Fatal(phase, err)
		}
		var edits, blocked, proposed int
		if err = f.db.QueryRow("select count(*) filter(where tool_key='edit_canvas' and state='succeeded'),count(*) filter(where tool_key='edit_canvas' and state='failed'),count(*) filter(where tool_key='propose_character' and state='succeeded') from creative_agent_steps where run_id=$1", run.ID).Scan(&edits, &blocked, &proposed); err != nil {
			t.Fatal(err)
		}
		canvas, err := creativecanvas.GetCanvas(t.Context(), f.alice, f.canvasID)
		if err != nil {
			t.Fatal(err)
		}
		expected := 0
		if phase == "other" {
			expected = 1
		}
		if phase == "bound" && (edits != 1 || len(canvas.Nodes) != 3) || phase != "bound" && (edits != 0 || blocked < 1 || len(canvas.Nodes) != expected) || phase == "parallel" && proposed != 1 {
			t.Fatalf("%s edits %d refused %d proposed %d nodes %d", phase, edits, blocked, proposed, len(canvas.Nodes))
		}
	}
}

func publishStudioSkill(t *testing.T, f *fixture, pkg creativeskill.Package) creativeskill.Version {
	t.Helper()
	record, err := f.skills.BeginImport(t.Context(), f.platform, pkg.Request(creativeskill.PublishIntent{Origin: "platform", Activate: true, OperationID: uuid.NewString()}))
	if err != nil {
		t.Fatal(err)
	}
	for _, pending := range record.Pending {
		body, ok := pkg.Body(pending)
		if !ok {
			t.Fatal(pending)
		}
		if _, err := f.skills.StageResource(t.Context(), f.platform, record.ID, pending, body); err != nil {
			t.Fatal(err)
		}
	}
	version, err := f.skills.FinalizeImport(t.Context(), f.platform, record.ID)
	if err != nil {
		t.Fatal(err)
	}
	return version
}
func TestShootDemoGenerationStudioRole(t *testing.T) {
	useGenerationStudio(t)
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	ctx := t.Context()
	consent := contextConsent(t, f, c.ID)
	r, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "先准备造型"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	run, err := f.service.newRunExecution(ctx, f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	p := &proposalTool{run.runtime}
	for _, bad := range []string{`{"name":"试镜"}`, `{"name":"试镜","appearance":"灰袍","turnaround":"ccrv_foreign"}`, `{"name":"试镜","appearance":"白袍","references":["https://example.org/file.png"]}`, `{"name":"试镜","appearance":"灰袍","asset_revision":"ccrv_forged"}`} {
		if _, err := p.InvokableRun(ctx, bad); err == nil {
			t.Errorf("invalid input %s", bad)
		}
	}
	if result, err := p.InvokableRun(ctx, `{"name":"试镜","appearance":"浅色夹克","question":"选这套吗？","style":"cg","after_confirm":"idea"}`); err != nil || result == "" {
		t.Fatal(err)
	}
	role := approveRole(t, f, "试镜")
	if _, err := p.InvokableRun(ctx, `{"name":"试镜","appearance":"浅色夹克","base_revision":"`+role.Revision+`","style":"realistic"}`); err != nil {
		t.Fatal(err)
	}
	if _, err := p.InvokableRun(ctx, `{"name":"试镜","appearance":"浅色夹克","references":["`+role.Revision+`"]}`); err == nil {
		t.Fatal("a card is not a source photo")
	}
}

func TestShootDemoGenerationStudioOffer(t *testing.T) {
	useGenerationStudio(t)
	f := setup(t)
	f.queue()
	generator := &stubGenerator{}
	f.service.SetGenerator(generator)
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	ctx := t.Context()
	img := f.mediaRevision(f.alice, "image", "image/png")
	initial, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = creativecanvas.ApplyCommands(ctx, f.alice, command(t, creativecanvas.BatchInput{CanvasID: initial.ID, ExpectedTopologyRevision: initial.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(initial), Actions: []creativecanvas.Action{{Type: "add_node", NodeID: "cwnode_" + uuid.NewString(), TypeKey: "core.image", ContentRevisionID: img}}}))
	if err != nil {
		t.Fatal("source", err)
	}
	const draft = `{"purpose":"character_sheet","title":"旅人设定","model":"gpt-image-2","parameters_json":"{\"aspect_ratio\":\"16:9\"}","prompt":"浅灰背景，正面、侧面和背面全身站姿"}`
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		switch n {
		case 1:
			return scriptedResult(r, call("c", 0, "propose_character", fmt.Sprintf(`{"name":"旅人","appearance":"浅色夹克","style":"realistic","references":[%q],"after_confirm":"idea"}`, img))), nil
		case 2:
			return scriptedResult(r, call("draft", 0, generationOfferTool, draft)), nil
		case 3:
			if lastTool(r)["status"] != "awaiting_confirmation" {
				t.Errorf("proposal %v", lastTool(r))
			}
			return scriptedResult(r, call("other", 0, generationOfferTool, draft), call("attempt", 1, generateNodeTool, `{"node_id":"not-allowed","draft_revision":1}`)), nil
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "准备三视图"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	canvas, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if err != nil || len(canvas.Nodes) != 2 || generator.submitted > 0 {
		t.Fatalf("nodes=%d submitted=%d %v", len(canvas.Nodes), generator.submitted, err)
	}
	for _, n := range canvas.Nodes {
		if n.ID != "" && n.Title == "旅人设定" && n.Prompt != nil && n.Prompt.ModelKey == "gpt-image-2" && strings.HasPrefix(n.Prompt.Text, "设定图画风：写实摄影\n浅灰背景") && len(n.Prompt.References) == 1 && *n.Prompt.References[0].ContentRevisionID == img && n.LatestExecutionID == nil {
			return
		}
	}
	t.Fatal("no pinned prompt")
}

func TestShootDemoGenerationStudioStructuredDesign(t *testing.T) {
	useGenerationStudio(t)
	const design = `{"shots":[{"name":"转身","actors":[{"id":"a"}]}]}`
	for _, data := range []string{`{"design":` + design + "}", fmt.Sprintf(`{"design_json":%q}`, design)} {
		var a seriesArgs
		if readSeriesArgs(data, &a) != nil || a.Design != design {
			t.Fatalf("bad design %s", data)
		}
	}
	for _, invalid := range []string{`{"design":[]}`, `{"design":{"shots":[]},"design_json":"{}"}`, `{"design":null}`, `{"design":{},"unused":1}`} {
		var a seriesArgs
		if readSeriesArgs(invalid, &a) == nil {
			t.Fatalf("accepted invalid design %s", invalid)
		}
	}
}

func TestShootDemoGenerationStudioEmptyReply(t *testing.T) {
	useGenerationStudio(t)
	for _, tc := range []struct {
		reason llmgateway.FinishReason
		want   string
	}{
		{llmgateway.FinishLength, "reasoning_length_limit"},
		{llmgateway.FinishStop, "creative_model_empty_result"},
	} {
		f := setup(t)
		f.queue()
		c := f.conversation(f.alice, f.canvasID)
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			out := scriptedResult(r)
			out.Text = " "
			out.FinishReason = tc.reason
			out.Usage.ReasoningTokens = out.Usage.OutputTokens
			return out, nil
		}
		run, err := f.startRun(f.alice, c.ID, f.consent(f.alice, c.ID).ID, InstructionSegment{Type: "text", Text: "微调当前机位"})
		if err != nil {
			t.Fatal(err)
		}
		if err = f.work(f.alice, run.ID); err != nil {
			t.Fatal(err)
		}
		hint, err := f.service.DemoReplyIssue(t.Context(), f.alice, f.canvasID, run.ID)
		if err != nil || hint.Code != tc.want || f.vendor.calls() != 1 {
			t.Fatalf("reason=%s got=%+v calls=%d err=%v", tc.reason, hint, f.vendor.calls(), err)
		}
		if _, err = f.service.DemoReplyIssue(t.Context(), f.alice, "wrong", run.ID); err == nil {
			t.Fatal("wrong canvas")
		}
	}
}
