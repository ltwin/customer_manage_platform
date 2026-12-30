//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const gripSolver = "frontend/scripts/scene-grip.mjs"

func resolveDemoFrame(ctx context.Context, source creativescene.Scene, frame int) (creativescene.Scene, error) {
	input, err := json.Marshal(map[string]any{"resolve_frame": frame, "source": source})
	if err != nil {
		return source, err
	}
	out, err := runSolver(ctx, gripSolver, input)
	if err != nil {
		return source, err
	}
	if len(out.Solved) != len(source.Objects) {
		return source, ErrRunState
	}
	source.Objects = append([]creativescene.Object(nil), source.Objects...)
	for i, obj := range out.Solved {
		if source.Objects[i].ID != obj.ID {
			return source, ErrRunState
		}
		source.Objects[i].Transform = obj.Transform
		source.Objects[i].Pose = obj.Pose
		if obj.Camera != nil && source.Objects[i].Camera != nil {
			source.Objects[i].Camera = obj.Camera
		}
	}
	return source, nil
}

func registerGripTools() {
	resolveAgentBindings = resolveDemoFrame
	extensionTools = append(extensionTools, agentToolDefinition{
		entry:     ToolEntry{Key: "inspect_grip", Version: 1, DisplayName: "检查骨骼挂点和接触距离", EffectClass: "read_only"},
		bind:      func(h *runtimeHandler) tool.InvokableTool { return &gripTool{h: h} },
		resources: sceneResources(false),
	}, agentToolDefinition{
		entry:     ToolEntry{Key: "set_grip", Version: 1, DisplayName: "修改握持或骨骼绑定", EffectClass: "write", MaxImpact: 2},
		bind:      func(h *runtimeHandler) tool.InvokableTool { return &gripTool{h: h, write: true} },
		resources: sceneResources(true),
	})
}

type gripTool struct {
	h     *runtimeHandler
	write bool
}

func (t *gripTool) Info(context.Context) (*schema.ToolInfo, error) {
	params := map[string]*schema.ParameterInfo{
		"document_id": {Type: schema.String, Required: true, Desc: "场景文档 ID"},
		"frame":       {Type: schema.Integer, Required: true, Desc: "分镜所在帧，含第 0 帧"},
		"object_id":   {Type: schema.String, Required: true, Desc: "子物件 ID，组合物件选根节点"},
	}
	name, desc := "inspect_grip", "按帧求解骨骼和道具，返回关系、物件变换、局部挂点和接触误差（毫米）。只读。数值不能判断指尖穿模。"
	if t.write {
		name, desc = "set_grip", "仅按委托修改指定道具和内置素体。一次操作一个修订，先看 inspect_grip。未够到的接触不会写入。"
		params["based_on_revision"] = &schema.ParameterInfo{Type: schema.Integer, Required: true, Desc: "最新 read_scene 或 inspect_grip 的 revision"}
		params["op"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: "parent 仅跟随骨骼（不改手型，支持灯光和摄像机）、attach 握持、contact 贴近、fixed 固定、unpin 解除固定、support 加副手、dropSupport 松副手、transfer 换手、release 松开、slide 滑动副手、turn 转腕、roll 转道具、elbow 转副手肘、move 移动物件"}
		params["actor_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "骨架物件 ID，第一次 parent、attach 或 contact 时提供"}
		params["bone"] = &schema.ParameterInfo{Type: schema.String, Desc: "parent、attach 或 contact 的骨骼，如 rightHand、leftHand、hips"}
		params["point"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Number}, Desc: "物件局部 [x,y,z] 米，默认 grip 或原点，support 与 slide 必填"}
		params["snap"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "parent 或 attach 是否对齐挂点，默认保持世界变换"}
		params["grip_axis"] = &schema.ParameterInfo{Type: schema.String, Desc: "道具局部柄轴 x、y、z、-x、-y 或 -z，默认 y"}
		params["preserve_offset"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "仅当创作者明确要求保留悬空偏移时可用于 attach 且 snap=false。不能替代真实抓握或用于换手。"}
		params["position_only"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "contact 时只约束位置"}
		params["degrees"] = &schema.ParameterInfo{Type: schema.Number, Desc: "turn、roll、elbow 的有符号角度"}
		params["axis"] = &schema.ParameterInfo{Type: schema.Integer, Desc: "move 以父级的 X、Y、Z 轴 0、1、2 为准"}
		params["metres"] = &schema.ParameterInfo{Type: schema.Number, Desc: "move 的有符号米数"}
	}
	return &schema.ToolInfo{Name: name, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(params)}, nil
}

type gripArgs struct {
	DocumentID     string      `json:"document_id"`
	Revision       revisionArg `json:"based_on_revision,omitempty"`
	Frame          *int        `json:"frame"`
	ObjectID       string      `json:"object_id"`
	ActorID        string      `json:"actor_id,omitempty"`
	Op             string      `json:"op"`
	Bone           string      `json:"bone,omitempty"`
	Point          []float64   `json:"point,omitempty"`
	Snap           bool        `json:"snap,omitempty"`
	GripAxis       string      `json:"grip_axis,omitempty"`
	PreserveOffset bool        `json:"preserve_offset,omitempty"`
	PositionOnly   bool        `json:"position_only,omitempty"`
	Degrees        *float64    `json:"degrees,omitempty"`
	Axis           *int        `json:"axis,omitempty"`
	Metres         *float64    `json:"metres,omitempty"`
}

func solveGrip(ctx context.Context, a gripArgs, cur creativedocument.Current) (frameSolution, error) {
	if cur.Document.TrashedAt != nil {
		return frameSolution{}, creativedocument.ErrTrashed
	}
	if a.Op != "inspect" && int64(a.Revision) != cur.Revision {
		return frameSolution{}, refuseTool("分镜已更新，请重新读取并保留创作者的最新修改")
	}
	input, err := json.Marshal(map[string]any{"args": a, "source": cur.Content.Payload.Scene})
	if err != nil {
		return frameSolution{}, err
	}
	return runSolver(ctx, gripSolver, input)
}

func (t *gripTool) inspect(ctx context.Context, a gripArgs) (any, error) {
	a.Op = "inspect"
	var out any
	err := t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := sceneConsentInTx(ctx, tx, t.h.held.ConsentID); err != nil {
			return err
		}
		cur, err := creativedocument.ReadCurrentInTx(ctx, tx, a.DocumentID, "scene")
		if err != nil {
			return err
		}
		s, err := solveGrip(ctx, a, cur)
		if err != nil {
			return err
		}
		s.Report["revision"] = cur.Revision
		out = s.Report
		return nil
	})
	return out, err
}

func (t *gripTool) apply(ctx context.Context, tx store.TxAccountScope, a gripArgs) (any, error) {
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, a.DocumentID, "scene")
	if err != nil {
		return nil, err
	}
	s, err := solveGrip(ctx, a, cur)
	if err != nil {
		return nil, err
	}
	if len(s.Operations) != 1 {
		return nil, ErrRunState
	}
	runs, err := conversationRunsInTx(ctx, tx, t.h.held.ConversationID)
	if err != nil {
		return nil, err
	}
	// The local solver has already produced the discrete keys. Reuse the native
	// transaction, ownership, revision, audit and undo path to publish them.
	out, err := creativescene.AgentEditInTx(ctx, tx, creativescene.EditInput{
		DocumentID: a.DocumentID, RunID: t.h.held.RunID, BasedOn: cur.Revision,
		Operations: s.Operations, ConversationRuns: runs,
	})
	if err != nil {
		return nil, err
	}
	if written, ok := out.(creativescene.EditResult); ok {
		s.Report["written_revision"] = written.WrittenRevision
		return s.Report, nil
	}
	return out, nil
}

func (t *gripTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a gripArgs
	if err := strictArguments(raw, &a); err != nil {
		return "", err
	}
	if a.DocumentID == "" || a.ObjectID == "" || a.Frame == nil || *a.Frame < 0 || *a.Frame > 100000 {
		return "", refuseTool("请指定文档、物件和分镜帧")
	}
	var out any
	var err error
	if t.write {
		step := toolStepFrom(ctx)
		if step == "" {
			return "", ErrRunState
		}
		if a.Revision <= 0 || a.Op == "" || a.Op == "inspect" {
			return "", refuseTool("请先读取版本并指定握持操作")
		}
		out, err = t.h.sceneWrite(ctx, "shootdemo.grip", step, raw, func(ctx context.Context, tx store.TxAccountScope) (any, error) { return t.apply(ctx, tx, a) })
	} else {
		out, err = t.inspect(ctx, a)
	}
	if err != nil {
		return "", sceneRefusal(err)
	}
	b, err := json.Marshal(out)
	return string(b), err
}
