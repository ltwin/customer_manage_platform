//go:build shootdemo

package creativeagent

import (
	"context"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

const questionExample = `{"questions":[{"question":"选哪种氛围？","options":[{"label":"亮调","description":"现场有大片白墙","recommended":true},{"label":"暗调"}]},{"question":"现场带什么道具？"}]}`

func TestShootDemoQuestions(t *testing.T) {
	tool := &askUser{}
	out, err := tool.InvokableRun(t.Context(), questionExample)
	if err != nil || out != questionExample {
		t.Fatal(err, out)
	}
	for _, invalid := range []string{`{}`, `{"questions":[]}`, `{"questions":[{"question":"重复"},{"question":"重复"}]}`,
		strings.Replace(questionExample, "暗调", "亮调", 1), strings.Replace(questionExample, "亮调", "@[x]", 1),
		strings.Replace(questionExample, "暗调", "/write", 1), strings.Replace(questionExample, "暗调", "https://example.org", 1),
		strings.Replace(questionExample, `,"description":"现场有大片白墙"`, "", 1),
		strings.Replace(questionExample, `{"label":"暗调"}`, `{"label":"暗调","recommended":true,"description":"暗"}`, 1),
		strings.Replace(questionExample, `,{"label":"暗调"}`, "", 1),
		strings.Replace(questionExample, `"暗调"`, `"暗调","action":"pay"`, 1)} {
		if _, e := tool.InvokableRun(t.Context(), invalid); e == nil {
			t.Error(invalid)
		}
	}
}

func TestShootDemoQuestionHandoff(t *testing.T) {
	useGenerationStudio(t)
	a, i, r, turn, delegate, only, dir, child, review := artStudio, intentStudio, referenceStudio, extensionTurnTools, extensionDelegate, extensionTextOnly, sheetDir, childStudio, reviewStudio
	defer func() {
		artStudio, intentStudio, referenceStudio, extensionTurnTools, extensionDelegate, extensionTextOnly, sheetDir, childStudio, reviewStudio = a, i, r, turn, delegate, only, dir, child, review
	}()
	artStudio, intentStudio = true, true
	enableReferenceTools()
	enableSocialTool()
	enablePickerTools()
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	pkg, err := creativeskill.ReadPackage(fstest.MapFS{"SKILL.md": {Data: []byte(`---
name: test-question
description: 讨论后再动手
allowed-tools: ask_user edit_canvas
---
等摄影师选择。`)}})
	if err != nil {
		t.Fatal(err)
	}
	v := publishStudioSkill(t, f, pkg)
	before := f.count("creative_nodes", "canvas_id=$1", f.canvasID)
	for _, parallel := range []bool{false, true} {
		short := false
		first := f.vendor.calls() + 1
		f.vendor.script = func(_ context.Context, req llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			if n == first {
				ask := call("question", 0, questionTool, questionExample)
				if parallel {
					return scriptedResult(req, call("write", 0, editCanvasTool, `{"actions":[{"type":"add_node","node_type":"text","title":"不能写","text":"不应创建","key":"x","x":1,"y":1}]}`), call("question", 1, questionTool, questionExample)), nil
				}
				return scriptedResult(req, ask), nil
			}
			short = len(req.Chat.Messages) == 2 && strings.Contains(requestText(req), "问答卡已展示") && len(req.Chat.Tools) == 0
			return scriptedResult(req), nil
		}
		run, e := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "请先问我意见"}, InstructionSegment{Type: "skill_ref", SkillID: v.SkillID, SkillVersionID: v.ID})
		if e != nil {
			t.Fatal(e)
		}
		if e = f.work(f.alice, run.ID); e != nil {
			t.Fatal(e)
		}
		if !short || f.count("creative_agent_steps", "run_id=$1 AND state='succeeded' AND tool_key='ask_user'", run.ID) != 1 || f.count("creative_nodes", "canvas_id=$1", f.canvasID) != before {
			t.Fatalf("handoff parallel=%v short=%v", parallel, short)
		}
	}
	if questionOffered(&schema.Message{Role: schema.Tool, Content: questionExample, Extra: map[string]any{"creative_history_group": "previous"}}) {
		t.Error("history blocked new request")
	}
	checkSocialChoice(t, f, c.ID, false)
}
