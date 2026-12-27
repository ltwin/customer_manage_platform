package subagent

import (
	"context"
	"testing"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
)

type probe struct {
	t *testing.T
	model.ToolCallingChatModel
	name string
}

func (p *probe) WithTools(info []*schema.ToolInfo) (model.ToolCallingChatModel, error) {
	if len(info) != 1 || info[0].Name != "submit" {
		p.t.Error("tools", info)
	}
	return p, nil
}
func (p *probe) Generate(ctx context.Context, input []*schema.Message, _ ...model.Option) (*schema.Message, error) {
	if _, ok := adk.GetSessionValue(ctx, "private"); ok || len(input) != 2 || input[0].Content != "independent" || input[1].Content != "brief" {
		p.t.Error("contaminated input", input)
	}
	adk.AddSessionValue(ctx, "private", "local")
	if p.name == "" {
		return schema.AssistantMessage("no report", nil), nil
	}
	return schema.AssistantMessage("", []schema.ToolCall{{ID: "a", Type: "function", Function: schema.FunctionCall{Name: p.name, Arguments: "{}"}}}), nil
}
func TestRunner(t *testing.T) {
	s := Stage{Instruction: "independent", Input: "brief", Report: &schema.ToolInfo{Name: "submit", Desc: "result"}, Validate: func(raw string) (string, error) { return "checked" + raw, nil }}
	task := Task{"id", "parent", "research"}
	for _, name := range []string{"submit", "submit", "edit_canvas", ""} {
		out, err := task.Run(t.Context(), &probe{t: t, name: name}, s)
		if name == "submit" && (err != nil || out != "checked{}") {
			t.Fatal(out, err)
		}
		if name != "submit" && (err == nil || out != "") {
			t.Fatal("unverified report")
		}
	}
}
