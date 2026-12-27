//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent/subagent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

type childHandler func(context.Context, *childWork) (string, error)
type childRegistry = subagent.Registry[childHandler]
type delegationTool struct {
	h        *runtimeHandler
	registry childRegistry
}
type childWork struct {
	subagent.Task
	h            *runtimeHandler
	request      subagent.Request
	instructions string
	stages       int
	sources      []string
}
type childReceipt struct {
	Sources []string        `json:"content_revision_ids,omitempty"`
	Agent   string          `json:"agent"`
	TaskID  string          `json:"task_id"`
	Parent  string          `json:"parent_run_id"`
	Skills  []string        `json:"skills"`
	Stages  int             `json:"stages"`
	Result  json.RawMessage `json:"report"`
}

func (t *delegationTool) Info(context.Context) (*schema.ToolInfo, error) {
	var names []string
	for k := range t.registry.Roles {
		names = append(names, k)
	}
	slices.Sort(names)
	var descriptions []string
	for _, k := range names {
		descriptions = append(descriptions, k+" "+t.registry.Roles[k].Description)
	}
	return &schema.ToolInfo{Name: delegateTool, Desc: "按委托与 Skill 决定是否派遣。只读，等结果返回。" + strings.Join(descriptions, "。"), ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"agent":      {Type: schema.String, Required: true, Enum: names},
		"task":       {Type: schema.String, Required: true, Desc: "简短目标，不提供偏好或结论"},
		"references": {Type: schema.Array, Required: true, Desc: "按角色说明给出实际素材编号", ElemInfo: &schema.ParameterInfo{Type: schema.String}},
		"skills":     {Type: schema.Array, Desc: "该角色允许的专业知识名称，默认采用角色配置", ElemInfo: &schema.ParameterInfo{Type: schema.String}},
	})}, nil
}
func (t *delegationTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var q subagent.Request
	if strictArguments(raw, &q) != nil {
		return "", errToolArguments
	}
	role, skills, err := t.registry.Resolve(q)
	if err != nil || role.Execute == nil {
		return "", refuseTool("请核对可委托的角色、Skill、任务和资料编号。")
	}
	id := toolStepFrom(ctx)
	if id == "" || t.h == nil || t.h.held.RunID == "" {
		return "", ErrRunState
	}
	var docs []string
	for _, name := range skills {
		docs = append(docs, t.registry.Skills[name])
	}
	work := &childWork{Task: subagent.Task{ID: id, Parent: t.h.held.RunID, Agent: q.Agent}, h: t.h, request: q, instructions: strings.Join(docs, "\n\n")}
	report, err := role.Execute(ctx, work)
	if err != nil {
		var blocked *toolRefusal
		if errors.As(err, &blocked) || stopsRun(ctx, err) || errors.Is(err, llmgateway.ErrBudget) {
			return "", err
		}
		t.h.service.logger.WarnContext(ctx, "child execution failed", "task", id, "agent", q.Agent, "failure", fmt.Sprintf("%T", err))
		return "", refuseTool("子任务未提交完整、可验证的报告。请如实说明，不要代签。")
	}
	if work.stages == 0 || !json.Valid([]byte(report)) {
		return "", subagent.ErrReport
	}
	return marshalToolResult(childReceipt{Sources: slices.Compact(work.sources), Agent: q.Agent, TaskID: id, Parent: work.Parent, Skills: skills, Stages: work.stages, Result: json.RawMessage(report)})
}
