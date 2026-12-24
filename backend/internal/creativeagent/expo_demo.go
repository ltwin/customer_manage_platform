//go:build shootdemo

package creativeagent

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"regexp"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var expoSets map[string]json.RawMessage
var expoSlot = regexp.MustCompile(`%(object|marker)[0-9]+%`)

// EnableExpo is only called during startup of the isolated v9 process.
func EnableExpo(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err = json.Unmarshal(b, &expoSets); err != nil {
		return err
	}
	if len(expoSets) != 9 {
		return fmt.Errorf("incomplete venue catalog")
	}
	prop, err := os.ReadFile("frontend/src/shootexpo/propModel.mjs")
	if err != nil {
		return err
	}
	modelSources = map[string]string{"@expo/prop": string(prop)}
	nodeTypes = append(nodeTypes, "shoot_plan")
	extensionTools = append(extensionTools, agentToolDefinition{
		entry:     ToolEntry{Key: "stage_expo", Version: 1, DisplayName: "放置漫展场地预设", EffectClass: "write", MaxImpact: 1},
		bind:      func(h *runtimeHandler) tool.InvokableTool { return &expoTool{h} },
		resources: func(string, map[string][]string, bool) []resource { return wholeRun() },
	})
	return nil
}

func ExpoSet(key string) []byte {
	ids := map[string]string{}
	return expoSlot.ReplaceAllFunc(expoSets[key], func(k []byte) []byte {
		if ids[string(k)] == "" {
			prefix := "sobj_"
			if k[1] == 'm' {
				prefix = "smk_"
			}
			b := make([]byte, 16)
			_, _ = rand.Read(b)
			ids[string(k)] = prefix + base64.RawURLEncoding.EncodeToString(b)[:21]
		}
		return []byte(ids[string(k)])
	})
}

type expoTool struct{ h *runtimeHandler }

func (*expoTool) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: "stage_expo", Desc: "仅写刚创建且未修改的空白 3D 场景。按创意自行设计用 empty 仅放场地和勘景机位。meet 和 guard 是固定信使姿态与相机样例，仅在要求套用时选择。返回实际分镜和修订。不会创建策划。",
		ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
			"document_id": {Type: schema.String, Required: true, Desc: "edit_canvas 创建 scene 后返回的 documents 中的文档 ID"},
			"venue":       {Type: schema.String, Required: true, Enum: []string{"glass", "hall", "booth"}, Desc: "玻璃幕墙 / 立柱长廊 / 展位通道"},
			"beat":        {Type: schema.String, Required: true, Enum: []string{"meet", "guard", "empty"}, Desc: "meet 人群重逢、guard 警戒突围、empty 只勘景"},
		})}, nil
}
func (t *expoTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a struct {
		ID          string `json:"document_id"`
		Venue, Beat string
	}
	if err := strictArguments(raw, &a); err != nil {
		return "", err
	}
	step := toolStepFrom(ctx)
	if step == "" {
		return "", ErrRunState
	}
	h := t.h
	out, err := h.sceneWrite(ctx, "shootdemo.stage", step, raw, func(ctx context.Context, tx store.TxAccountScope) (any, error) {
		var set struct{ Objects, Markers json.RawMessage }
		if json.Unmarshal(ExpoSet(a.Venue+"-"+a.Beat), &set) != nil {
			return nil, refuseTool("场地或动作组合不在预设中")
		}
		c, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
		if err != nil {
			return nil, err
		}
		if c.Revision != 1 {
			return nil, refuseTool("场景已有修改，请读取当前状态，不能覆盖")
		}
		payload, err := json.Marshal(map[string]any{"document_id": a.ID, "expected": map[string]string{"objects": fmt.Sprint(c.UnitRevs["objects"]), "timeline": fmt.Sprint(c.UnitRevs["timeline"])}, "operations": []any{
			map[string]any{"op": "add_objects", "objects": set.Objects},
			map[string]any{"op": "set_timeline", "timeline": map[string]any{"fps": 24, "markers": set.Markers}},
		}})
		if err != nil {
			return nil, err
		}
		if _, err = creativedocument.CommandInTx(ctx, tx, creativedocument.Actor{Kind: "agent", RunID: &h.held.RunID}, payload); err != nil {
			return nil, err
		}
		updated, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
		if err != nil {
			return nil, err
		}
		return map[string]any{"document_id": a.ID, "revision": fmt.Sprint(updated.Revision), "markers": set.Markers}, nil
	})
	if err != nil {
		return "", sceneRefusal(err)
	}
	b, err := json.Marshal(out)
	return string(b), err
}
