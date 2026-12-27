// Package subagent runs bounded, synchronous delegations. It has no access
// to a parent's prompt, tool registry, workspace, or credential store.
package subagent

import (
	"context"
	"errors"
	"strconv"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/compose"
	"github.com/cloudwego/eino/schema"
)

var ErrReport = errors.New("expected exactly one validated child report")

// Task is the identity of a journaled tool invocation, not an LLM argument.
// Run a new session per stage, sharing only explicit, validated output.
type Task struct {
	ID, Parent, Agent string
}

func (t Task) Key(index int) string {
	return "child/" + t.ID + "/" + strconv.Itoa(index)
}

// Reader operates on the scoped in-memory material supplied by a trusted
// role. Never expose the parent tool dispatcher to child agents.
type Reader struct {
	Schema *schema.ToolInfo
	Read   func(string) (string, error)
}

func (t *Reader) Info(context.Context) (*schema.ToolInfo, error) { return t.Schema, nil }
func (t *Reader) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	return t.Read(raw)
}

type Stage struct {
	Reader      *Reader
	Instruction string
	Input       string
	Report      *schema.ToolInfo
	Validate    func(string) (string, error)
}

type reportTool struct{ stage Stage }

func (t reportTool) Info(context.Context) (*schema.ToolInfo, error) { return t.stage.Report, nil }
func (t reportTool) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	return t.stage.Validate(raw)
}

func (t Task) Run(ctx context.Context, m model.ToolCallingChatModel, s Stage) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if t.ID == "" || t.Parent == "" || t.Agent == "" || m == nil || s.Instruction == "" || s.Input == "" || s.Report == nil || s.Report.Name == "" || s.Validate == nil {
		return "", ErrReport
	}
	tools := []tool.BaseTool{reportTool{s}}
	turns, reader := 1, ""
	if s.Reader != nil {
		if s.Reader.Schema == nil || s.Reader.Read == nil {
			return "", ErrReport
		}
		reader = s.Reader.Schema.Name
		if reader == "" || reader == s.Report.Name {
			return "", ErrReport
		}
		turns = 3
		tools = append(tools, s.Reader)
	}
	a, err := adk.NewChatModelAgent(ctx, &adk.ChatModelAgentConfig{
		Name: t.Agent, Description: "Complete a delegated task", Instruction: s.Instruction, Model: m,
		ToolsConfig: adk.ToolsConfig{
			ToolsNodeConfig: compose.ToolsNodeConfig{Tools: tools, ExecuteSequentially: true},
			ReturnDirectly:  map[string]bool{s.Report.Name: true},
		}, MaxIterations: turns,
	})
	if err != nil {
		return "", err
	}
	r := adk.NewRunner(ctx, adk.RunnerConfig{Agent: a})
	events := r.Run(ctx, []adk.Message{schema.UserMessage(s.Input)})
	return collect(events, s.Report.Name, reader)
}

type response struct {
	report, reader string
	output         string
}

func (r *response) accept(e *adk.AgentEvent) error {
	if e.Err != nil {
		return e.Err
	}
	if e.Action != nil && e.Action.Interrupted != nil {
		return ErrReport
	}
	if e.Output == nil || e.Output.MessageOutput == nil {
		return nil
	}
	msg, err := e.Output.MessageOutput.GetMessage()
	if err != nil {
		return err
	}
	switch msg.Role {
	case schema.Assistant:
		if len(msg.ToolCalls) != 1 {
			return ErrReport
		}
		called := msg.ToolCalls[0].Function.Name
		if called != r.report && (r.reader == "" || called != r.reader) {
			return ErrReport
		}
	case schema.Tool:
		if r.reader != "" && msg.ToolName == r.reader {
			return nil
		}
		if r.output != "" || msg.ToolName != r.report || msg.Content == "" {
			return ErrReport
		}
		r.output = msg.Content
	}
	return nil
}

func collect(events *adk.AsyncIterator[*adk.AgentEvent], name, reader string) (string, error) {
	result := response{report: name, reader: reader}
	var failure error
	// Drain even on validation errors so that the producer always exits.
	for {
		event, ok := events.Next()
		if !ok {
			break
		}
		if failure == nil {
			failure = result.accept(event)
		}
	}
	if failure != nil {
		return "", failure
	}
	if result.output == "" {
		return "", ErrReport
	}
	return result.output, nil
}
