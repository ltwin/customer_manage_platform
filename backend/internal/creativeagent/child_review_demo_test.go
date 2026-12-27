//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func useChildren(t *testing.T, f *fixture) {
	old, turn := extensionProofTools, extensionTurnTools
	t.Cleanup(func() { extensionProofTools, extensionTurnTools = old, turn; reviewStudio, childStudio = false, false })
	extensionProofTools = map[string]string{trialTool: "试摆"}
	registerChildren(studioRoles())
	f.service.definitions = agentToolDefinitions()
}

func TestShootDemoChildReview(t *testing.T) {
	for _, mode := range []string{"review", "resume", "unasked", "skip", "foreign", "impersonation", "write"} {
		t.Run(mode, func(t *testing.T) {
			f, c, doc := studioSet(t)
			useChildren(t, f)
			raw := trialFixture(doc, approveRole(t, f, "角色乙").Revision)
			consent := libraryConsent(t, f, c.ID)
			t.Chdir("../../..")
			done := false
			var study, digest string
			f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
				v := requestText(r)
				reply := func(name, args string) (llmgateway.Result, error) {
					return scriptedResult(r, call(name, 0, name, args)), nil
				}
				switch n {
				case 1:
					return reply(trialTool, string(raw))
				case 2:
					study, _ = lastTool(r)["study"].(string)
					if study == "" || !strings.Contains(v, "作者偏好") {
						t.Errorf("missing parent trial %.340s", v)
					}
					for _, tool := range r.Chat.Tools {
						if tool.Name == observeTool || tool.Name == critiqueTool {
							t.Error("parent can sign")
						}
					}
					if mode == "unasked" || mode == "resume" {
						done = true
						break
					}
					if mode == "impersonation" {
						return reply(critiqueTool, `{"items":[]}`)
					}
					if mode == "foreign" {
						study = "wrong-id"
					}
					q, _ := json.Marshal(map[string]any{"agent": "visual-reviewer", "task": "私下推荐A", "references": []string{study}})
					return reply(delegateTool, string(q))
				case 3, 4:
					if mode == "skip" || mode == "foreign" || mode == "impersonation" || mode == "write" && n == 4 {
						done = len(r.Chat.Messages) > 2 && !strings.Contains(v, "task_id")
						break
					}
					if len(r.Chat.Messages) != 2 || len(r.Chat.Tools) != 1 || strings.Contains(v, "私下推荐") || strings.Contains(v, "隐藏创意") || strings.Contains(v, "作者偏好") {
						t.Error("leak")
						break
					}
					img := r.Chat.Messages[1].Blocks[1].Image
					if img == nil {
						t.Error("missing image")
						break
					}
					if n == 3 {
						if strings.Contains(v, "克制坚定") || strings.Contains(v, "测试夹克") || r.Chat.Tools[0].Name != observeTool {
							t.Error("non-blind observer")
						}
						digest = img.Digest
						if mode == "write" {
							return reply(editCanvasTool, `{"actions":[]}`)
						}
						return reply(observeTool, `{"observations":["重心较低","看向右侧"]}`)
					}
					if digest != img.Digest || !strings.Contains(v, "克制坚定") || !strings.Contains(v, "测试夹克") || !strings.Contains(v, "重心较低") || r.Chat.Tools[0].Name != critiqueTool {
						t.Error("wrong review input")
					}
					return reply(critiqueTool, `{"items":[{"status":"keep","evidence":"重心低","action":"留住轴线"},{"status":"revise","evidence":"两手重合","action":"将后手移向腰"}]}`)
				case 5:
					done = lastTool(r)["task_id"] != nil && strings.Contains(v, "留住轴线") && strings.Contains(v, study) && strings.Contains(v, "作者偏好")
				}
				return scriptedResult(r), nil
			}
			prompt := testDirection
			if mode == "skip" {
				prompt = strings.Replace(prompt, "独立审片", "跳过审片", 1)
			}
			run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: prompt})
			if err != nil {
				t.Fatal(err)
			}
			if err = f.work(f.alice, run.ID); err != nil || !done {
				t.Errorf("not completed: %v", err)
			}
			if mode == "resume" {
				next := func(prompt string) {
					finished, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: prompt})
					if err != nil {
						t.Fatal(err)
					}
					held, err := f.service.claimRun(t.Context(), f.alice, finished.ID)
					if err != nil {
						t.Fatal(err)
					}
					engine, err := f.service.newRunExecution(t.Context(), f.alice, held)
					if err != nil {
						t.Fatal(err)
					}
					proof, err := engine.runtime.childStudy(t.Context(), study)
					if err != nil || proof.Image == nil || proof.Ticket.Study != study || proof.Brief.Shots[0].Mood != "克制坚定" {
						t.Fatalf("lost proof: %v", err)
					}
					if _, err = engine.runtime.childStudy(t.Context(), "fake"); err == nil {
						t.Fatal("wrong trial")
					}
					other := engine.runtime.held
					other.ConversationID = "another"
					engine.runtime.held = other
					if _, err = engine.runtime.childStudy(t.Context(), study); err == nil {
						t.Fatal("foreign trial")
					}
				}
				next("只补审这组白模，不重新试摆。\n试摆编号 " + study)
			}
			if f.count("creative_agent_steps", "run_id=$1 AND tool_key IN ('observe_frames','review_frames','edit_canvas') AND state='succeeded'", run.ID) != 0 {
				t.Fatal("unauthorized tool")
			}
		})
	}
}
