//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// EnableShotSeries selects the multi-shot director instead of the legacy
// empty-document tool. No tool registration in the production build.
func EnableShotSeries() {
	nodeTypes = append(nodeTypes, "shoot_plan")
	registerGripTools()
	extensionTools = append(extensionTools, agentToolDefinition{
		entry: ToolEntry{Key: "propose_character", Version: 1, DisplayName: "提出角色演绎", EffectClass: "read_only"},
		bind:  func(h *runtimeHandler) tool.InvokableTool { return &proposalTool{h: h} },
	})
	extensionTools = append(extensionTools, agentToolDefinition{
		entry:     ToolEntry{Key: "compose_shots", Version: 1, DisplayName: "编排组照与备选", EffectClass: "write", MaxImpact: 1},
		bind:      func(h *runtimeHandler) tool.InvokableTool { return &seriesTool{h} },
		resources: sceneResources(true),
	})
}

type seriesTool struct{ h *runtimeHandler }

func (*seriesTool) Info(context.Context) (*schema.ToolInfo, error) {
	hint := ""
	if collaborativeStudio {
		hint = "V15 人物首次制作先用 audition_poses 试摆，cast 每人给 character_revision_id（画布角色卡的 content_revision_id）。缺卡先 propose_character 等待选图。选择试摆时 design_json 用 {study, picks}。"
	}
	if generationStudio {
		hint = "人物制作先确认画布卡，再 audition_poses 试摆。cast 每人给 character_revision_id（画布角色卡的 content_revision_id）。选择试摆时 design 用 {study,picks} 对象。"
	}
	if extensionProofTools[trialTool] != "" {
		hint = "具名角色先确认画布卡，在 cast 每人填 character_revision_id。仅获准的独立匿名练习可用 design.subject=anonymous。人物先 audition_poses，选用时 design 只给 {study,picks}，每镜按 option 选。"
	}
	if !collaborativeStudio {
		hint = "先读拍摄 Skill 的 references/geometry.md。"
	} else {
		hint += "已选分镜用 read_shot 核对当前机位，按当前 Skill 的约定操作。"
	}
	if photographer {
		hint += "试灯 design={from,limits:{lights:灯数},shots:[{name,light:{sky,ambient,ev,lamps:[{name,at,to,width,height,power,tint}]}}]}。lamps 必填，power 为 cd/m²，颜色为 #RRGGBB。不能传 lights 数组、power_w 或色温。"
	}
	return &schema.ToolInfo{Name: "compose_shots",
		Desc: hint + "同一布景共用一个可编辑 scene。如无布景才用 edit_canvas 新建场景，在同一份文档完成勘景和整组分镜。追加或试机位、改姿、试灯时沿用原 document_id，保留原镜。工具只设计结构与光，不生成图片。",
		ParamsOneOf: seriesParameters(map[string]*schema.ParameterInfo{
			"document_id":       {Type: schema.String, Required: true, Desc: "本组唯一的场景文档 ID"},
			"based_on_revision": {Type: schema.Integer, Required: true, Desc: "当前场景的最新 revision，新建空场景为 1"},
			"source_revision":   {Type: schema.Integer, Desc: "仅明确采用旧版分镜做备选时给出来源版本，仍须以最新修订写入"},
			"design_json":       {Type: schema.String, Required: true, Desc: "JSON 字符串。首次 {place,cast,limits,shots:[{name,intent,adaptation,actors,camera}]}。只搭景加 layout_only:true，已有静态空场上人用 place=existing。已有分镜 {from:分镜ID,shots:[{name,light}]} 或给 camera 或 actors。追加独立镜再给 append:true。"},
		})}, nil
}

// Give the model a native object, avoiding JSON quoted inside another
// JSON string. V14/V15 retain their original tool schemas and history.
func seriesParameters(params map[string]*schema.ParameterInfo) *schema.ParamsOneOf {
	if generationStudio {
		field := params["design_json"]
		field.Type = schema.Object
		field.Desc = "直接给结构化对象，不套引号。" + strings.ReplaceAll(field.Desc, "JSON 字符串", "设计")
		delete(params, "design_json")
		params["design"] = field
	}
	return schema.NewParamsOneOfByParams(params)
}

func readSeriesArgs(raw string, a *seriesArgs) error {
	var v struct {
		seriesArgs
		Object json.RawMessage `json:"design"`
	}
	if err := strictArguments(raw, &v); err != nil {
		return err
	}
	if len(v.Object) > 0 {
		if !generationStudio || v.Object[0] != '{' || v.Design != "" {
			return errToolArguments
		}
		v.Design = string(v.Object)
	}
	*a = v.seriesArgs
	return nil
}

type seriesArgs struct {
	ID       string      `json:"document_id"`
	Revision revisionArg `json:"based_on_revision"`
	Source   revisionArg `json:"source_revision,omitempty"`
	Design   string      `json:"design_json"`
}

func (t *seriesTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a seriesArgs
	if err := readSeriesArgs(raw, &a); err != nil {
		return "", err
	}
	if a.ID == "" || a.Revision < 1 || a.Source < 0 || a.Source > a.Revision || len(a.Design) > 64000 || !json.Valid([]byte(a.Design)) {
		return "", refuseTool("请给出场景、最新修订和有效的分镜设计。旧版来源不能晚于当前修订。")
	}
	step := toolStepFrom(ctx)
	if step == "" {
		return "", ErrRunState
	}
	out, err := t.h.sceneWrite(ctx, "shootdemo.series", step, raw, func(ctx context.Context, tx store.TxAccountScope) (any, error) {
		return t.apply(ctx, tx, a)
	})
	if err != nil {
		return "", sceneRefusal(err)
	}
	b, err := json.Marshal(out)
	return string(b), err
}

func (t *seriesTool) apply(ctx context.Context, tx store.TxAccountScope, a seriesArgs) (any, error) {
	current, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
	if err != nil {
		return nil, err
	}
	if current.Document.TrashedAt != nil {
		return nil, creativedocument.ErrTrashed
	}
	if current.Revision != int64(a.Revision) {
		return nil, refuseTool("场景已更新至 v%d，先核对当前分镜和手改。不要另建节点或把旧设计直接重放。", current.Revision)
	}
	var source json.RawMessage
	if a.Source > 0 && a.Source != a.Revision {
		old, readErr := creativedocument.ReadAtInTx(ctx, tx, a.ID, "scene", int64(a.Source))
		if readErr != nil {
			return nil, readErr
		}
		source = old.Content.Payload.Scene
	}
	params := map[string]any{"target": current.Content.Payload.Scene, "source": source}
	if collaborativeStudio {
		var picks []int
		paramsChoice := a.Design
		a, picks, err = t.h.resolveStudy(ctx, tx, a)
		if err != nil {
			return nil, err
		}
		if reviewStudio && len(picks) == 0 {
			var first castInput
			if json.Unmarshal([]byte(a.Design), &first) == nil && first.From == "" && len(first.Cast) > 0 {
				return nil, refuseTool("首次人物镜请先确认方向再试摆。仅按创作者明确选择使用 study 和 picks。")
			}
		}
		if len(picks) > 0 {
			params["picks"] = picks
			if reviewStudio {
				var choice studyChoice
				if err = json.Unmarshal([]byte(paramsChoice), &choice); err != nil {
					return nil, err
				}
				var runID string
				if err = tx.QueryRow(ctx, "creative_agent_steps", "run_id", "id=$2 AND tool_key=$3", choice.Study, trialTool).Scan(&runID); err != nil {
					return nil, err
				}
				direction, readErr := confirmedDirection(ctx, tx, runID)
				if readErr != nil {
					return nil, readErr
				}
				params["shotDirections"] = direction.Shots
			}
		}
		origin := source
		if len(origin) == 0 {
			origin = current.Content.Payload.Scene
		}
		cast, checkErr := t.h.verifiedCast(ctx, tx, a, origin)
		if checkErr != nil {
			return nil, checkErr
		}
		params["bindings"] = cast
		params["studio"] = true
	}
	params["design"] = json.RawMessage(a.Design)
	input, err := json.Marshal(params)
	if err != nil {
		return nil, err
	}
	solved, err := runSolver(ctx, "frontend/scripts/shot-series.mjs", input)
	if err != nil {
		return nil, err
	}
	if len(solved.Operations) < 2 || solved.Report["shots"] == nil {
		return nil, ErrRunState
	}
	// The CPU solve ran against an immutable snapshot. Check the full
	// revision under the write lock, including untouched dependencies.
	head, err := creativedocument.LockCurrentInTx(ctx, tx, a.ID, "scene")
	if err != nil {
		return nil, err
	}
	if head.Revision != current.Revision {
		return nil, refuseTool("求解期间场景被修改，保留手改，请重新读取场景。")
	}
	kind, ok := creativedocument.Lookup("scene")
	if !ok {
		return nil, ErrRunState
	}
	actor := creativedocument.Actor{Kind: "agent", RunID: &t.h.held.RunID}
	units, err := kind.Touched(ctx, tx, head, actor, solved.Operations)
	if err != nil {
		return nil, err
	}
	expected := make(map[string]string, len(units))
	for _, key := range units {
		expected[key] = fmt.Sprint(head.UnitRevs[key])
	}
	payload, err := json.Marshal(map[string]any{"document_id": a.ID, "expected": expected, "operations": solved.Operations})
	if err != nil {
		return nil, err
	}
	if _, err = creativedocument.CommandInTx(ctx, tx, actor, payload); err != nil {
		return nil, err
	}
	solved.Report["document_id"] = a.ID
	solved.Report["revision"] = head.Revision + 1
	return solved.Report, nil
}
