package creativegeneration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// AgentGeneration 是创作助手的一次生成：按节点上已经写好的提示词、模型和参数生成。
// Seed 是这次工具调用的稳定身份，同一 Seed 重放时不会再提交或再扣费。
type AgentGeneration struct {
	Seed     string
	CanvasID string
	NodeID   string
	// DraftRevision 是助手写入或读到的提示词版本；节点上的提示词已被改动时拒绝，
	// 避免助手花钱生成了别人的版本却以为是自己的。
	DraftRevision int64
	// Admit 可选，在受理事务里（网关预留之后、锁画布之前）复核发起方仍可提交；
	// 返回错误则不受理。助手用它让停止与受理互斥，停止后不会再有新的生成落库。
	Admit func(context.Context, store.TxAccountScope) error
}

type AgentGenerationResult struct {
	NodeID      string `json:"node_id"`
	ExecutionID string `json:"execution_id"`
	// State 取 succeeded / failed / cancelled / running，只说生成本身。
	State string `json:"state"`
	// ApplyState 说结果有没有放到节点上：pending 还没放；applied 已切换显示；
	// conflicted / discarded / expired 没有采用（期间节点被改动、清空或删除）。
	// 只有 applied 能说节点已更新；之后摄影师切回别的版本不在这里反映。
	ApplyState string `json:"apply_state"`
	Error      string `json:"error,omitempty"`
	// ContentRevisionIDs 是本次登记的作品版本，可用 read_asset 查看。
	ContentRevisionIDs []string `json:"content_revision_ids,omitempty"`
}

// Adopted 表示结果已经放到节点上，或者仍可能放上去；生成失败和没有采用的结果都不算。
func (r AgentGenerationResult) Adopted() bool {
	return r.State != "failed" && r.State != "cancelled" && (r.ApplyState == "" || r.ApplyState == "pending" || r.ApplyState == "applied")
}

// Refusal 是可以原样告诉模型的拒绝原因，不是系统故障。
type Refusal struct{ Message string }

func (r *Refusal) Error() string { return r.Message }

func refuse(format string, args ...any) error { return &Refusal{Message: fmt.Sprintf(format, args...)} }

// Models 返回已接线的生成模型；生成未启用时为空。
func (p *Product) Models() []Model {
	if p == nil || p.runtime == nil || p.runtime.queue == nil {
		return nil
	}
	return append([]Model(nil), p.models...)
}

func (p *Product) model(key string) (Model, bool) {
	for _, m := range p.Models() {
		if m.Key == key {
			return m, true
		}
	}
	return Model{}, false
}

func agentOperation(seed, step string) string {
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte("creative-agent/"+seed+"/"+step)).String()
}

func agentExecution(scope store.AccountScope, seed string) string {
	return AgentExecutionID(scope.AccountID(), seed)
}

// AgentExecutionID 是账号内 Seed 那次调用的执行 ID，提交前就能算出，助手用它在
// 受理事务里登记耗时工具任务。
func AgentExecutionID(accountID, seed string) string {
	return "cwexec_" + uuid.NewSHA1(uuid.NameSpaceOID, []byte(accountID+"/"+agentOperation(seed, "generate"))).String()
}

// StopAgentGeneration 在摄影师停止助手时，终止 Seed 那次调用发起、还没发给供应商
// 的生成；调用还没提交或已经发出时什么也不做。
func (p *Product) StopAgentGeneration(ctx context.Context, scope store.AccountScope, canvasID, seed string) (bool, error) {
	return p.runtime.StopUndispatched(ctx, scope, creativecanvas.ExecutionTarget{CanvasID: canvasID, ExecutionID: agentExecution(scope, seed)})
}

// DraftParameters 按模型的参数定义校验并规整取值，未给出的参数沿用规则默认值。
// nodeType 是目标节点类型，模型必须生成这一类内容。
func (p *Product) DraftParameters(modelKey, nodeType string, given map[string]any) (json.RawMessage, error) {
	m, ok := p.model(modelKey)
	if !ok {
		return nil, refuse("没有名为 %s 的生成模型", modelKey)
	}
	if "core."+m.Kind != nodeType {
		return nil, refuse("模型 %s 生成%s，不能用于%s节点", m.Key, m.Kind, strings.TrimPrefix(nodeType, "core."))
	}
	out := map[string]any{}
	for key, value := range given {
		i := slices.IndexFunc(m.Parameters, func(p Parameter) bool { return p.Key == key })
		if i < 0 {
			return nil, refuse("模型 %s 没有参数 %s", m.Key, key)
		}
		param := m.Parameters[i]
		text := fmt.Sprint(value)
		if f, ok := value.(float64); ok {
			text = strconv.FormatFloat(f, 'f', -1, 64)
		}
		if len(param.Options) > 0 && !slices.Contains(param.Options, text) {
			return nil, refuse("参数 %s 只能取 %s", key, strings.Join(param.Options, "、"))
		}
		switch param.Type {
		case "integer":
			n, err := strconv.Atoi(text)
			if err != nil {
				return nil, refuse("参数 %s 需要整数", key)
			}
			out[key] = n
		case "number":
			n, err := strconv.ParseFloat(text, 64)
			if err != nil {
				return nil, refuse("参数 %s 需要数字", key)
			}
			out[key] = n
		case "boolean":
			b, err := strconv.ParseBool(text)
			if err != nil {
				return nil, refuse("参数 %s 需要 true 或 false", key)
			}
			out[key] = b
		default:
			out[key] = text
		}
	}
	if modeIdx := slices.IndexFunc(m.Parameters, func(p Parameter) bool { return p.Key == "generation_mode" }); modeIdx >= 0 {
		activeMode := m.Parameters[modeIdx].Default
		if raw, ok := out["generation_mode"].(string); ok && raw != "" {
			activeMode = raw
		}
		if activeMode != "" {
			for key := range out {
				if i := slices.IndexFunc(m.Parameters, func(p Parameter) bool { return p.Key == key }); i >= 0 {
					param := m.Parameters[i]
					if len(param.Modes) > 0 && !slices.Contains(param.Modes, activeMode) {
						return nil, refuse("参数 %s 仅在 generation_mode=%s 时可用，当前 %s 模式不支持", key, strings.Join(param.Modes, "/"), activeMode)
					}
				}
			}
		}
	}
	return json.Marshal(out)
}

// SubmitAgentGeneration 走与摄影师点「生成」相同的入口：按节点当前的提示词提交，
// 返回执行 ID。同一 Seed 重放时执行已经存在，不再提交，也不再扣费。节点的创建与
// 编辑由画布工具负责，这里只生成；结论由调用方在执行变化后用 AgentGenerationInTx
// 读取，不在这里等待（agent-tool-background）。
func (p *Product) SubmitAgentGeneration(ctx context.Context, scope store.AccountScope, in AgentGeneration) (string, error) {
	execution := agentExecution(scope, in.Seed)
	target := creativecanvas.ExecutionTarget{CanvasID: in.CanvasID, ExecutionID: execution}
	if _, err := creativecanvas.GetNodeExecution(ctx, scope, target); errors.Is(err, creativecanvas.ErrNotFound) {
		if err = p.submitNode(ctx, scope, in, agentOperation(in.Seed, "generate")); err != nil {
			return "", AgentRefusal(err)
		}
	} else if err != nil {
		return "", err
	}
	return execution, nil
}

// AgentGenerationInTx 在调用方的事务里读一次助手生成的结论并锁住执行；done 表示
// 生成和采用都有了结论。生成成功只是一半：结果还要落到节点上，等到采用有了结论。
// 被取消时 State 为 cancelled，前台等待和后台通知看到的相同。
func AgentGenerationInTx(ctx context.Context, tx store.TxAccountScope, canvasID, nodeID, executionID string) (AgentGenerationResult, bool, error) {
	result := AgentGenerationResult{NodeID: nodeID, ExecutionID: executionID, State: "running", ApplyState: "pending"}
	e, err := creativecanvas.NodeExecutionInTx(ctx, tx, creativecanvas.ExecutionTarget{CanvasID: canvasID, ExecutionID: executionID})
	if err != nil {
		return result, false, err
	}
	if e.State == "succeeded" {
		result.State = e.State
	}
	if e.State != "failed" && e.State != "cancelled" && (e.State != "succeeded" || e.ApplyState == "pending") {
		return result, false, nil
	}
	result.State, result.ApplyState, result.Error = e.State, e.ApplyState, e.Error
	if result.ContentRevisionIDs, err = creativecanvas.ExecutionOutputRevisionsInTx(ctx, tx, canvasID, executionID); err != nil {
		return result, false, err
	}
	return result, true, nil
}

// AgentGenerationInTx 同名方法，供助手经接口调用。
// CancelAgentGenerationInTx cancels a background assistant generation from
// its card: not yet sent is withdrawn and free, already sent is charged and
// not adopted (agent-tool-background).
func (p *Product) CancelAgentGenerationInTx(ctx context.Context, tx store.TxAccountScope, canvasID, executionID string) error {
	return creativecanvas.CancelExecutionInTx(ctx, tx, creativecanvas.ExecutionTarget{CanvasID: canvasID, ExecutionID: executionID})
}

func (p *Product) AgentGenerationInTx(ctx context.Context, tx store.TxAccountScope, canvasID, nodeID, executionID string) (AgentGenerationResult, bool, error) {
	return AgentGenerationInTx(ctx, tx, canvasID, nodeID, executionID)
}

func (p *Product) submitNode(ctx context.Context, scope store.AccountScope, in AgentGeneration, operation string) error {
	canvas, err := creativecanvas.GetCanvas(ctx, scope, in.CanvasID)
	if err != nil {
		return err
	}
	if canvas.Archived {
		return refuse("项目已归档，恢复后才能生成")
	}
	var node *creativecanvas.Node
	for i := range canvas.Nodes {
		if canvas.Nodes[i].ID == in.NodeID {
			node = &canvas.Nodes[i]
		}
	}
	switch {
	case node == nil:
		return refuse("画布上没有节点 %s", in.NodeID)
	case node.Prompt == nil || node.Prompt.ActionKey != creativecanvas.GenerationAction || node.Prompt.ModelKey == "":
		return refuse("节点 %s 还没有写提示词和模型，先用 set_node_prompt 写入", in.NodeID)
	case int64(node.Prompt.Revision) != in.DraftRevision:
		return refuse("节点 %s 的提示词已被改动（当前版本 %d），请重新读取后再决定是否生成", in.NodeID, node.Prompt.Revision)
	case node.ActiveExecutionID != nil:
		return refuse("节点 %s 正在生成，完成后再试", in.NodeID)
	}
	m, ok := p.model(node.Prompt.ModelKey)
	if !ok {
		return refuse("节点上的模型 %s 当前不可用", node.Prompt.ModelKey)
	}
	if "core."+m.Kind != node.TypeKey {
		return refuse("节点 %s 的模型不能生成这类内容", in.NodeID)
	}
	request := creativecanvas.RequestExecutionInput{CanvasID: canvas.ID, NodeID: node.ID, ActionKey: creativecanvas.GenerationAction, ExpectedDataRevision: node.DataRevision,
		DraftRevision: node.Prompt.Revision, ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: m.ConfigurationRevision}
	raw, err := json.Marshal(request)
	if err != nil {
		return err
	}
	_, err = p.request(ctx, scope, creativeops.Command{OperationID: operation, CreatedAt: time.Now().UTC(), Payload: raw}, in.Admit)
	if err != nil && m.Kind == "video" {
		var refusal *Refusal
		var charErr *creativecanvas.CharacterGenerationError
		var public creativeops.Public
		if !errors.As(err, &refusal) && !errors.As(err, &charErr) && !errors.As(err, &public) &&
			(errors.Is(err, creativeops.ErrValidation) || errors.Is(err, gw.ErrValidation)) {
			return videoValidationRefusal(m.Key, draftGenerationMode(node.Prompt.Parameters))
		}
	}
	return err
}

func draftGenerationMode(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var params struct {
		GenerationMode string `json:"generation_mode"`
	}
	if json.Unmarshal(raw, &params) != nil {
		return ""
	}
	return params.GenerationMode
}

func videoValidationRefusal(modelKey, mode string) error {
	if mode == "frames" {
		return refuse("模型 %s 的首尾帧模式（generation_mode=frames）需要 1–2 张参考图（JPEG/PNG/WebP，单张不超过 30MB），不支持视频或音频参考，也不支持设置比例（aspect_ratio）参数；提示词需为 1–16000 字", modelKey)
	}
	return refuse("提示词、参数或参考不符合视频模型 %s 的要求（未连媒体参考时不支持 adaptive 自适应比例；多模态参考最多 9 张图≤30MB、3 段 MP4 视频≤50MB、3 段 MP3/WAV 音频≤15MB；提示词需为 1–16000 字）", modelKey)
}

func formatCharacterAgentRefusal(err *creativecanvas.CharacterGenerationError) error {
	if err.ImageIndex > 0 && len(err.Characters) > 0 {
		return refuse("角色卡「%s」的第 %d 张参考图不符合该模型要求或不可用，请检查格式、大小与素材状态", err.Characters[0].Name, err.ImageIndex)
	}
	if err.Limit > 0 {
		parts := make([]string, 0, len(err.Characters))
		for _, c := range err.Characters {
			count := c.ViewCount
			if count <= 0 && c.Images[1] >= c.Images[0] && c.Images[0] > 0 {
				count = c.Images[1] - c.Images[0] + 1
			}
			parts = append(parts, fmt.Sprintf("「%s」%d 张", c.Name, count))
		}
		if len(parts) > 0 {
			return refuse("参考图展开后共 %d 张，超出当前模型上限 %d 张（角色卡：%s）", err.Total, err.Limit, strings.Join(parts, "、"))
		}
		return refuse("参考图展开后共 %d 张，超出当前模型上限 %d 张", err.Total, err.Limit)
	}
	return refuse("%s", err.Error())
}

// AgentRefusal 把模型可以理解并转述的业务失败翻成拒绝原因；其余错误原样上抛。
func AgentRefusal(err error) error {
	var refusal *Refusal
	var charErr *creativecanvas.CharacterGenerationError
	var public creativeops.Public
	switch {
	case errors.As(err, &refusal):
		return err
	case errors.As(err, &charErr):
		return formatCharacterAgentRefusal(charErr)
	case errors.As(err, &public):
		return refuse("%s", public.PublicMessage())
	case errors.Is(err, creativecanvas.ErrVersionConflict), errors.Is(err, gw.ErrConflict), errors.Is(err, creativeops.ErrConflict):
		return refuse("画布刚被改动，请重新读取画布后再试")
	case errors.Is(err, creativeops.ErrValidation), errors.Is(err, gw.ErrValidation):
		return refuse("提示词、参数或参考不符合该模型的要求（图片参考最多 9 张，仅支持 JPEG/PNG/WebP，单张不超过 25MiB）")
	case errors.Is(err, gw.ErrBudget):
		return refuse("本月生成额度不足")
	case errors.Is(err, creativecanvas.ErrActionUnavailable), errors.Is(err, gw.ErrUnavailable):
		return refuse("生成暂时不可用")
	case errors.Is(err, creativecontent.ErrUsageDenied):
		return refuse("参考素材不能用于生成（授权素材或已失效）")
	case errors.Is(err, creativecanvas.ErrArchived):
		return refuse("项目已归档，恢复后才能修改")
	case errors.Is(err, creativecanvas.ErrNotFound):
		return refuse("节点或连线不存在，请重新读取画布")
	case errors.Is(err, creativecanvas.ErrLimit):
		return refuse("画布节点数已达上限")
	}
	return err
}
