//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"time"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Loopback hosts opt in to rig evaluation.
func EnableDirection(withGrips bool) {
	nodeTypes = append(nodeTypes, "shoot_plan")
	extensionTools = append(extensionTools, agentToolDefinition{
		entry:     ToolEntry{Key: "direct_frame", Version: 1, DisplayName: "求解姿态与构图 / 派生试灯", EffectClass: "write", MaxImpact: 1},
		bind:      func(h *runtimeHandler) tool.InvokableTool { return &frameTool{h, withGrips} },
		resources: func(string, map[string][]string, bool) []resource { return wholeRun() },
	})
	if withGrips {
		registerGripTools()
	}
}

type frameTool struct {
	h         *runtimeHandler
	withGrips bool
}

func (*frameTool) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: "direct_frame", Desc: "只写刚建的空 scene。可创作空镜、多人、无道具和带道具的独立 3D 分镜。从已选修订派生机位或用光时保留其他内容。请先读所选 Skill 的 references/geometry.md。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"document_id":     {Type: schema.String, Required: true, Desc: "目标空场景的文档 ID"},
		"design_json":     {Type: schema.String, Required: true, Desc: "JSON 字符串。新构图传 name,place,actors,camera，可传 blocks,limits。旧式持剑设计可用 body 和 sword 代替 actors。派生试灯传 name,marker,light，不能重复传结构。"},
		"source_id":       {Type: schema.String, Desc: "派生用原始场景文档 ID"},
		"empty_revision":  {Type: schema.Integer, Desc: "仅在目标已清空时传该空场景当前 revision，绝不删地面或已有物件"},
		"source_revision": {Type: schema.Integer, Desc: "派生必填原始场景的当前 revision"},
	})}, nil
}

type direction struct {
	ID            string `json:"document_id"`
	Design        string `json:"design_json"`
	Source        string `json:"source_id"`
	Revision      int64  `json:"source_revision"`
	EmptyRevision int64  `json:"empty_revision"`
}

type frameSolution struct {
	Ink        []byte
	Image      []byte
	Solved     []creativescene.Object
	Operations []json.RawMessage
	Report     map[string]any
	Error      string
}

func solveFrame(ctx context.Context, a direction, source, target json.RawMessage, withGrips bool) (frameSolution, error) {
	var s frameSolution
	if len(a.Design) > 15000 || !json.Valid([]byte(a.Design)) {
		return s, refuseTool("请提供有效的 design_json 对象字符串")
	}
	input, err := json.Marshal(map[string]any{"design": json.RawMessage(a.Design), "source": source, "target": target})
	if err != nil {
		return s, err
	}
	script := "frontend/scripts/direct-frame.mjs"
	if withGrips {
		script = gripSolver
	}
	s, err = runSolver(ctx, script, input)
	if err == nil && len(s.Operations) < 2 {
		return s, ErrRunState
	}
	return s, err
}

func runSolver(ctx context.Context, script string, input []byte) (frameSolution, error) {
	var s frameSolution
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	// Trusted local CPU solver only. No shell, network inputs or inherited secrets.
	cmd := exec.CommandContext(ctx, "node", script)
	cmd.Env = []string{"LANG=en_US.UTF-8"}
	cmd.Stdin = bytes.NewReader(input)
	data, err := cmd.Output()
	if err != nil || json.Unmarshal(data, &s) != nil {
		return s, refuseTool("本机骨架求解器未就绪，请检查 Node 和素体")
	}
	if s.Error != "" {
		return s, refuseTool("分镜参数需修正：%s", s.Error)
	}
	if s.Report == nil {
		return s, ErrRunState
	}
	return s, nil
}

func clearedFrame(scene json.RawMessage) bool {
	var d struct {
		Objects  []json.RawMessage
		Timeline struct{ Markers []json.RawMessage }
	}
	return json.Unmarshal(scene, &d) == nil && d.Objects != nil && len(d.Objects) == 0 && len(d.Timeline.Markers) == 0
}

func (t *frameTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a direction
	if err := strictArguments(raw, &a); err != nil {
		return "", err
	}
	step := toolStepFrom(ctx)
	if step == "" {
		return "", ErrRunState
	}
	h := t.h
	out, err := h.sceneWrite(ctx, "shootdemo.direct", step, raw, func(ctx context.Context, tx store.TxAccountScope) (any, error) {
		c, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
		if err != nil {
			return nil, err
		}
		if c.Revision != 1 && (c.Revision != a.EmptyRevision || !clearedFrame(c.Content.Payload.Scene)) {
			return nil, refuseTool("目标场景已有修改，请保留它，另建空场景。")
		}
		source, err := a.sourceScene(ctx, tx)
		if err != nil {
			return nil, err
		}
		s, err := solveFrame(ctx, a, source, c.Content.Payload.Scene, t.withGrips)
		if err != nil {
			return nil, err
		}
		expected := map[string]string{}
		for _, k := range []string{"objects", "timeline", "environment", "render"} {
			if k == "objects" || k == "timeline" || len(s.Operations) > 2 {
				expected[k] = fmt.Sprint(c.UnitRevs[k])
			}
		}
		payload, err := json.Marshal(map[string]any{"document_id": a.ID, "expected": expected, "operations": s.Operations})
		if err != nil {
			return nil, err
		}
		_, err = creativedocument.CommandInTx(ctx, tx, creativedocument.Actor{Kind: "agent", RunID: &h.held.RunID}, payload)
		if err != nil {
			return nil, err
		}
		updated, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
		if err != nil {
			return nil, err
		}
		s.Report["document_id"] = a.ID
		s.Report["revision"] = updated.Revision
		return s.Report, nil
	})
	if err != nil {
		return "", sceneRefusal(err)
	}
	b, err := json.Marshal(out)
	return string(b), err
}

func (a direction) sourceScene(ctx context.Context, tx store.TxAccountScope) (json.RawMessage, error) {
	if a.Source == "" {
		return nil, nil
	}
	src, err := creativedocument.ReadCurrentInTx(ctx, tx, a.Source, "scene")
	if err != nil {
		return nil, err
	}
	if src.Revision != a.Revision {
		return nil, refuseTool("来源修订不符，重新核对手改和选片。")
	}
	return src.Content.Payload.Scene, nil
}
