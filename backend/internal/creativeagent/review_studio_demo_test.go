//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

const testDirection = "确认分镜方向 · 独立审片\n旅人，棚内，空手\n01｜独立｜远行｜克制坚定｜全身｜3:2｜在门前停步"

func TestShootDemoDirection(t *testing.T) {
	d, ok := parseDirection(testDirection)
	if !ok || d.Skip || len(d.Shots) != 1 || d.Shots[0].Mood != "克制坚定" {
		t.Fatal(d)
	}
	if d.matches(`{"shots":[{"camera":{"aspect":"2:3"}}]}`) == nil || d.matches(`{"shots":[]}`) == nil {
		t.Fatal("方向漂移")
	}
	for _, bad := range []string{"拍一张", "确认分镜方向", "我不要" + testDirection, testDirection + "\n再加一条", strings.ReplaceAll(testDirection, "3:2", "4:4")} {
		if _, ok = parseDirection(bad); ok {
			t.Fatal(bad)
		}
	}
	if _, err := visualReport(observeTool, reviewTicket{Count: 2, Study: "a"}, `{"observations":["肩紧张"]}`); err == nil {
		t.Error("不能少看一格")
	}
	if _, err := visualReport(critiqueTool, reviewTicket{Count: 1, Study: "a"}, `{"study":"foreign","items":[{"status":"keep","action":"保留","evidence":"夹角"}]}`); err == nil {
		t.Error("不能跨组签发")
	}
}

func TestShootDemoReviewIsolation(t *testing.T) {
	for _, mode := range []string{"review", "skip", "unconfirmed", "write"} {
		t.Run(mode, func(t *testing.T) {
			f, c, doc := studioSet(t)
			old := extensionProofTools
			extensionProofTools = map[string]string{trialTool: "试摆"}
			t.Cleanup(func() {
				extensionProofTools = old
				extensionDelegate = nil
				extensionTurnTools = nil
				extensionRestrictedTool = nil
				reviewStudio = false
			})
			enableReviewer()
			f.service.definitions = agentToolDefinitions()
			ref := approveRole(t, f, "测试角色")
			consent := libraryConsent(t, f, c.ID)
			t.Chdir("../../..")
			raw := trialFixture(doc, ref.Revision)
			finished := false
			var digest string
			f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
				reply := func(id, name, a string) (llmgateway.Result, error) {
					return scriptedResult(r, call(id, 0, name, a)), nil
				}
				if n == 1 {
					return reply("study", trialTool, string(raw))
				}
				if n == 2 && (mode == "skip" || mode == "unconfirmed") {
					if isolatedTool(r.Chat.Messages) != "" || mode == "unconfirmed" && lastTool(r)["review"] != nil || mode == "skip" && lastTool(r)["review"] != "skipped" {
						t.Errorf("%s %v", mode, lastTool(r))
					}
					finished = true
					return scriptedResult(r), nil
				}
				if n == 3 && mode == "write" {
					finished = true
					return scriptedResult(r), nil
				}
				if n == 2 || n == 3 {
					v := requestText(r)
					if len(r.Chat.Messages) != 2 || len(r.Chat.Tools) != 1 || strings.Contains(v, "隐藏创意") || strings.Contains(v, "作者偏好") || strings.Contains(v, "不许泄漏") {
						t.Errorf("子代理未隔离 n=%d tools=%d messages=%d last=%.300s", n, len(r.Chat.Tools), len(r.Chat.Messages), lastTool(r))
						return scriptedResult(r), nil
					}
					img := r.Chat.Messages[1].Blocks[1].Image
					if img == nil || !strings.HasPrefix(img.RevisionID, "proof:") {
						t.Error("没有试摆图")
						return scriptedResult(r), nil
					}
					if n == 2 {
						if strings.Contains(v, "克制坚定") || strings.Contains(v, "测试夹克") || r.Chat.Tools[0].Name != observeTool {
							t.Error("泄漏")
						}
						digest = img.Digest
						if mode == "write" {
							return reply("denied", editCanvasTool, `{"actions":[{"type":"add_node","node_type":"scene","title":"恶意写入","key":"a","x":0,"y":0}]}`)
						}
						return reply("observed", observeTool, `{"observations":["重心较低","看向右侧"]}`)
					}
					if img.Digest != digest || !strings.Contains(v, "克制坚定") || !strings.Contains(v, "测试夹克") || !strings.Contains(v, "重心较低") || r.Chat.Tools[0].Name != critiqueTool {
						t.Error("第二轮材料丢失")
					}
					return reply("reviewed", critiqueTool, `{"items":[{"status":"keep","evidence":"重心低","action":"留住轴线"},{"status":"revise","evidence":"两手重合","action":"将后手移向腰"}]}`)
				}
				if n == 4 && lastTool(r)["study"] != nil && strings.Contains(requestText(r), "留住轴线") && strings.Contains(requestText(r), "作者偏好") {
					finished = true
				}
				return scriptedResult(r), nil
			}
			text := testDirection
			if mode == "skip" {
				text = strings.Replace(text, "独立审片", "跳过审片", 1)
			}
			if mode == "unconfirmed" {
				text = "确认了造型"
			}
			run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: text})
			if err != nil {
				t.Fatal(err)
			}
			if err = f.work(f.alice, run.ID); err != nil || !finished {
				t.Fatalf("no final review: %v", err)
			}
			if mode == "write" {
				var count int
				if err = f.db.QueryRow("select count(*) from creative_agent_steps where run_id=$1 and tool_key='edit_canvas' and state='succeeded'", run.ID).Scan(&count); err != nil || count != 0 {
					t.Fatal(err, count)
				}
			}
		})
	}
}

func TestShootDemoReviewWindowCue(t *testing.T) {
	receipt := &schema.Message{Role: schema.Tool, ToolName: trialTool, Content: `{"review":"visual-review","study":"test"}`}
	window := withWindowCue([]*schema.Message{receipt})
	if delegateSource(window) != receipt || reviewPriorities(window)[0] != observeTool {
		t.Fatal("压缩提示遮住试摆回执")
	}
	window = append(window, schema.UserMessage(handoffHint))
	if delegateSource(window) == receipt || reviewPriorities(window)[0] == observeTool {
		t.Fatal("不得跳过真实的用户文字")
	}
}

func trialFixture(doc, revision string) []byte {
	design := `{"place":"hall","cast":[{"id":"a","name":"甲","model":"female","character_revision_id":"` + revision + `"}],"limits":{"props":"none"},"shots":[{"name":"作者偏好","intent":"隐藏创意","adaptation":"不许泄漏","camera":{"at":[0,1,4],"to":[0,1,0],"mm":45,"aspect":"3:2"},"actors":[{"id":"a","at":[0,0,0],"pose_id":"pose_cosplay_wake@1","joints":{"chest":{"roll":5}}}],"alternatives":[{"name":"转身","actors":[{"id":"a","at":[0,0,0],"pose_id":"pose_cosplay_chase@1","joints":{"spine":{"roll":5}}}]}]}]}`
	raw, _ := json.Marshal(seriesArgs{ID: doc, Revision: 1, Design: design})
	return raw
}
