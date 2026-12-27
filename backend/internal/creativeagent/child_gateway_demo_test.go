//go:build shootdemo

package creativeagent

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeagent/subagent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// Replay inside a prepared step simulates losing the worker after payment
// but before publishing the parent tool receipt.
func TestShootDemoChildJournal(t *testing.T) {
	useStudio(t)
	var replayed, denied, cancelled, done bool
	reg := childRegistry{Skills: map[string]string{"read": "independent"}, Roles: map[string]subagent.Role[childHandler]{"reader": {
		DefaultSkills: []string{"read"}, Execute: func(ctx context.Context, w *childWork) (string, error) {
			stage := childStage{Stage: subagent.Stage{Instruction: w.instructions, Input: "single", Report: &schema.ToolInfo{Name: "report", Desc: "answer", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{"answer": {Type: schema.String, Required: true}})}, Validate: func(raw string) (string, error) { return raw, nil }}}
			_, stage.Reader = pageReader([]sourceNote{{Number: 1, Text: strings.Repeat("甲", 1200) + "第二页材料"}})
			no, cancel := context.WithCancel(ctx)
			cancel()
			_, err := w.executeStage(no, stage)
			cancelled = errors.Is(err, context.Canceled)
			invalid := stage
			invalid.Revisions = []string{"ccrv_foreign"}
			_, err = w.executeStage(ctx, invalid)
			denied = err != nil
			out, err := w.executeStage(ctx, stage)
			if err != nil {
				t.Error(err)
				return "", err
			}
			w.stages = 0
			again, err := w.executeStage(ctx, stage)
			replayed = err == nil && again == out
			return again, err
		},
	}}}
	extensionTools = append(extensionTools, delegationDefinition(reg))
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := contextConsent(t, f, c.ID)
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		switch n {
		case 1:
			return scriptedResult(r, call("ask", 0, delegateTool, `{"agent":"reader","task":"check","references":["item"]}`)), nil
		case 2:
			if len(r.Chat.Messages) != 2 || strings.Contains(requestText(r), "parent private") || len(r.Chat.Tools) != 2 {
				t.Error("leak")
			}
			return scriptedResult(r, call("part", 0, "read_source", `{"source":1,"page":2}`)), nil
		case 3:
			if len(r.Chat.Messages) != 4 || !strings.Contains(requestText(r), "第二页材料") || strings.Contains(requestText(r), "parent private") {
				t.Error("incorrect reader context")
			}
			return scriptedResult(r, call("report", 0, "report", `{"answer":"done"}`)), nil
		case 4:
			if strings.Contains(requestText(r), "第二页材料") {
				t.Error("private tool result leaked")
			}
			done = strings.Contains(requestText(r), "task_id") && strings.Contains(requestText(r), "parent private")
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "parent private"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	if !done || !replayed || !cancelled || !denied {
		t.Fatalf("done %v replayed %v cancelled %v denied %v", done, replayed, cancelled, denied)
	}
	if n := f.count("llm_requests", "caller_group_id=$1 AND caller_service='creative_agent'", run.ID); n != 4 {
		t.Fatal("payment count", n)
	}
	var count int
	if err = f.db.QueryRow(`SELECT count(*) FROM creative_agent_steps s JOIN llm_result_consumers c ON c.account_id=s.account_id AND c.consumer_key IN ('bind:child/'||s.id||'/0','bind:child/'||s.id||'/0/1') WHERE s.run_id=$1 AND s.state='succeeded' AND c.state='consumed'`, run.ID).Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
}
