//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Enabled by the shared photography workspace. Both the desktop and this tool use the
// same fixture definitions, camera optics and evaluated skeletons.
func registerStudioTools(features, meter, tracking bool, independent bool) {
	extensionTools = append(extensionTools, agentToolDefinition{
		entry: ToolEntry{Key: "inspect_studio", Version: 1, DisplayName: "检查现场、机位和取景边界", EffectClass: "read_only"},
		bind: func(h *runtimeHandler) tool.InvokableTool {
			return &studioTool{h: h, fixtures: features, meter: meter, tracking: tracking, independent: independent}
		},
		resources: sceneResources(false),
	}, agentToolDefinition{
		entry: ToolEntry{Key: "adjust_studio", Version: 1, DisplayName: "调整灯具或摄影机", EffectClass: "write", MaxImpact: 2},
		bind: func(h *runtimeHandler) tool.InvokableTool {
			return &studioTool{h: h, write: true, fixtures: features, meter: meter, tracking: tracking, independent: independent}
		},
		resources: sceneResources(true),
	})
}

type studioTool struct {
	independent bool
	tracking    bool
	meter       bool
	fixtures    bool
	h           *runtimeHandler
	write       bool
}

type studioRequest struct {
	MeterTarget string    `json:"meter_target,omitempty"`
	MeterAt     []float64 `json:"meter_at,omitempty"`
	MeterToward string    `json:"meter_toward,omitempty"`
	DocumentID  string    `json:"document_id"`
	Frame       *int      `json:"frame"`
	Camera      string    `json:"camera_id,omitempty"`
	Subject     string    `json:"subject_id,omitempty"`
	Headwear    *float64  `json:"headwear_m,omitempty"`
}
type studioEdit struct {
	Carry         string       `json:"carry,omitempty"`
	Track         *studioTrack `json:"track,omitempty"`
	MatchExposure bool         `json:"match_exposure,omitempty"`
	FlashThirds   *int         `json:"flash_thirds,omitempty"`
	FStop         *float64     `json:"f_stop,omitempty"`
	ISO           *float64     `json:"iso,omitempty"`
	Shutter       *float64     `json:"shutter_s,omitempty"`
	RoomISO       *float64     `json:"ambient_iso,omitempty"`
	RoomTime      *float64     `json:"ambient_shutter_s,omitempty"`
	RoomFStop     *float64     `json:"ambient_f_stop,omitempty"`
	studioRequest
	Revision revisionArg `json:"based_on_revision"`
	Scope    string      `json:"scope,omitempty"`
	Object   string      `json:"object_id,omitempty"`
	Fixture  string      `json:"fixture,omitempty"`
	Head     string      `json:"head,omitempty"`
	Modifier string      `json:"modifier,omitempty"`
	Grid     *int        `json:"grid,omitempty"`
	Cloth    *int        `json:"cloth,omitempty"`
	Gel      string      `json:"gel,omitempty"`
	Name     string      `json:"name,omitempty"`
	Aim      string      `json:"aim,omitempty"`
	AimAt    []float64   `json:"aim_at,omitempty"`
	Azimuth  *float64    `json:"azimuth_deg,omitempty"`
	Distance *float64    `json:"distance_m,omitempty"`
	Height   *float64    `json:"height_m,omitempty"`
	Power    *float64    `json:"power,omitempty"`
	ChangeEV *float64    `json:"change_ev,omitempty"`
	Color    string      `json:"color,omitempty"`
	Focal    *float64    `json:"focal_mm,omitempty"`
	Aspect   string      `json:"aspect,omitempty"`
	Roll     *float64    `json:"roll_deg,omitempty"`
}

func (t *studioTool) Info(context.Context) (*schema.ToolInfo, error) {
	params := map[string]*schema.ParameterInfo{
		"document_id": {Type: schema.String, Required: true, Desc: "当前画布场景文档 ID"},
		"frame":       {Type: schema.Integer, Required: true, Desc: "取景帧，含 0"},
		"subject_id":  {Type: schema.String, Desc: "主体物件，默认当前人物"},
		"camera_id":   {Type: schema.String, Desc: "取景参考，默认当前镜头"},
		"headwear_m":  {Type: schema.Number, Desc: "额外头饰高度，米"},
	}
	name, desc := "inspect_studio", "只读。查看场灯具、主体与内置手持道具端点在取景中的位置和越界。返回 revision，无图不判断遮挡。"
	if t.write {
		name, desc = "adjust_studio", "依摄影参数调整单个灯或摄影机。先查 inspect_studio 或 read_scene。默认只调已有分镜当前帧，无分镜则改场景。不会自动拍摄。"
		params["based_on_revision"] = &schema.ParameterInfo{Type: schema.Integer, Required: true, Desc: "刚读取的修订"}
		params["scope"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"frame", "scene"}, Desc: "默认当前分镜，同帧共享。整场明确给 scene"}
		params["object_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "现有器材 ID，默认选中项。改机位也填此处"}
		params["fixture"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"soft", "box", "strip", "point", "spot", "camera"}, Desc: "仅新增时用，与 object_id 互斥"}
		if t.fixtures {
			params["fixture"].Enum = append(params["fixture"].Enum, "lamp")
			params["fixture"].Desc = "只在新增时填写。lamp 是摄影灯，配合 modifier。换装已有灯只用 object_id"
			params["head"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"studio", "flash", "nova", "storm80c"}, Desc: "仅明确换灯头或新增时设置。常亮、闪光、NOVA II 1x1、STORM 80c"}
			params["modifier"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"bare", "reflector", "octa", "box", "strip", "dish", "snoot", "storm_bare", "storm_reflector", "storm_wide", "storm_spot", "nova_bare", "nova_diffuser", "nova_box", "none"}, Desc: "同灯换附件。通用裸头、标准罩、90cm八角箱、矩形箱、条形箱、55cm雷达罩、束光筒。厂商配套用对应前缀，none 明确卸下恢复面光"}
			params["grid"] = &schema.ParameterInfo{Type: schema.Integer, Desc: "栅格角度，0 取下，1 厂商原配。仅用 inspect_studio 所列或新附件兼容规格。八角箱 30/40/50，雷达罩 25/40"}
			params["cloth"] = &schema.ParameterInfo{Type: schema.Integer, Desc: "柔光布，通用 0/1/2 层，雷达罩 0/1，nova_box 1/2 档"}
			params["gel"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"clear", "red", "blue", "amber", "cyan", "pink"}, Desc: "色片，clear 移除，保留原始灯色"}
		}
		params["name"] = &schema.ParameterInfo{Type: schema.String, Desc: "新增器材名称"}
		params["aim"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"center", "head", "chest", "hips", "leftHand", "rightHand", "prop_high", "prop_low"}}
		params["aim_at"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Number}, Desc: "世界坐标 [x,y,z] 米，替代 aim"}
		params["azimuth_deg"] = &schema.ParameterInfo{Type: schema.Number, Desc: "相对目标，迎镜 0、画面左 −90、右 +90、背面 ±180"}
		params["distance_m"] = &schema.ParameterInfo{Type: schema.Number, Desc: "距目标水平米数"}
		params["height_m"] = &schema.ParameterInfo{Type: schema.Number, Desc: "世界 Y 高度，米"}
		params["power"] = &schema.ParameterInfo{Type: schema.Number, Desc: "绝对亮度，面灯 cd/m²，点聚光 cd"}
		params["change_ev"] = &schema.ParameterInfo{Type: schema.Number, Desc: "灯光增减档，−1 减半，与 power 互斥"}
		params["color"] = &schema.ParameterInfo{Type: schema.String, Desc: "灯色 #rrggbb"}
		params["focal_mm"] = &schema.ParameterInfo{Type: schema.Number, Desc: "镜头焦距，毫米"}
		params["aspect"] = &schema.ParameterInfo{Type: schema.String, Desc: "画幅宽:高"}
		params["roll_deg"] = &schema.ParameterInfo{Type: schema.Number, Desc: "绝对倾斜角，与取景面板一致"}
	}
	if t.tracking && t.write {
		params["track"] = trackStudioParams()
		params["carry"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"move", "turn", "both", "detach"}, Desc: "仅当明确要求器材随人一起走、绕主体转动或解除这种移动时单独调用，不能与 track 合用。只瞄准、跟焦、锁定构图时省略。"}
		params["roll_deg"].Desc = "相机荷兰角或被跟踪灯具的灯面旋转，绝对度数"
	}
	if t.meter {
		desc += studioMeterParams(params, t.write)
	}
	return &schema.ToolInfo{Name: name, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(params)}, nil
}

func (t *studioTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a studioEdit
	var p any = &a.studioRequest
	if t.write {
		p = &a
	}
	if err := strictArguments(raw, p); err != nil {
		return "", err
	}
	if a.DocumentID == "" || a.Frame == nil || *a.Frame < 0 || *a.Frame > 100000 {
		return "", refuseTool("需要文档 ID 和取景帧")
	}
	if !t.fixtures && (a.Head != "" || a.Modifier != "" || a.Grid != nil || a.Cloth != nil || a.Gel != "" || a.Fixture == "lamp") {
		return "", refuseTool("当前版本不支持摄影器材装配")
	}
	if a.Carry != "" && a.Track != nil {
		return "", refuseTool("仅转向时只用 track。明确要求移动整台器材才可单独用 carry。")
	}
	if (a.Track != nil || a.Carry != "") && !t.tracking {
		return "", refuseTool("当前版本不支持跟踪约束")
	}
	if !t.meter && a.photographic() {
		return "", refuseTool("该版本没有机身测光和闪光功率工具")
	}
	if t.write && a.Revision <= 0 {
		return "", refuseTool("操作前请读取场景修订")
	}
	var answer any
	var err error
	if t.write {
		step := toolStepFrom(ctx)
		if step == "" {
			return "", ErrRunState
		}
		answer, err = t.h.sceneWrite(ctx, "shootdemo.studio", step, raw, func(ctx context.Context, tx store.TxAccountScope) (any, error) {
			return t.solve(ctx, tx, a)
		})
	} else {
		err = t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := sceneConsentInTx(ctx, tx, t.h.held.ConsentID); err != nil {
				return err
			}
			var err error
			answer, err = t.solve(ctx, tx, a)
			return err
		})
	}
	if err != nil {
		return "", sceneRefusal(err)
	}
	return marshalToolResult(answer)
}

func (t *studioTool) solve(ctx context.Context, tx store.TxAccountScope, a studioEdit) (any, error) {
	h := t.h
	if _, err := h.setCanvas(ctx, tx, a.DocumentID); err != nil {
		return nil, err
	}
	current, err := creativedocument.ReadCurrentInTx(ctx, tx, a.DocumentID, "scene")
	if err != nil {
		return nil, err
	}
	if current.Document.TrashedAt != nil {
		return nil, creativedocument.ErrTrashed
	}
	if t.write && int64(a.Revision) != current.Revision {
		return nil, refuseTool("现场已更新。请重新读取并保留手改。")
	}
	// Never accept a substitute snapshot from a tool call. A camera hint
	// belongs to one submitted message on exactly this account and document.
	var snapshot []byte
	err = tx.QueryRow(ctx, "creative_run_inputs", "source_revision_snapshot", `run_id=$2 AND batch_ordinal=0 AND source_revision_snapshot->>'kind'='scene_context' AND source_revision_snapshot->>'document_id'=$3`, h.held.RunID, a.DocumentID).Scan(&snapshot)
	if err != nil && !errors.Is(err, store.ErrNoRows) {
		return nil, err
	}
	var state struct {
		Studio *StudioContext `json:"studio"`
	}
	if len(snapshot) > 0 && (json.Unmarshal(snapshot, &state) != nil || !state.Studio.valid()) {
		return nil, ErrRunState
	}
	if (t.independent || current.Document.ShotID != "") && a.Scope == "" {
		a.Scope = "scene"
	}
	if current.Document.ShotID != "" {
		if a.Camera == "" {
			a.Camera = current.Document.Framing.CameraObjectID
		}
	}
	input, err := json.Marshal(map[string]any{"source": current.Content.Payload.Scene, "args": a, "studio": state.Studio, "inspect": !t.write, "photometric": t.fixtures, "metering": t.meter, "constraints": t.tracking})
	if err != nil {
		return nil, err
	}
	solved, err := runSolver(ctx, "frontend/scripts/studio-tools.mjs", input)
	if err != nil {
		return nil, err
	}
	solved.Report["document_id"] = a.DocumentID
	solved.Report["revision"] = current.Revision
	if !t.write {
		return solved.Report, nil
	}
	if len(solved.Operations) != 1 {
		return nil, ErrRunState
	}
	head, err := creativedocument.LockCurrentInTx(ctx, tx, a.DocumentID, "scene")
	if err != nil {
		return nil, err
	}
	if current.Revision != head.Revision || head.Document.TrashedAt != nil {
		return nil, refuseTool("计算期间现场已变化，请重新读取。")
	}
	var written int64
	if a.Fixture != "" {
		written, err = t.createFixture(ctx, tx, head, a.DocumentID, solved)
		if err != nil {
			return nil, err
		}
	} else {
		in := creativescene.EditInput{DocumentID: a.DocumentID, RunID: h.held.RunID, BasedOn: current.Revision, Operations: solved.Operations}
		if solved.Report["scope"] == "frame" {
			in.Frame = a.Frame
			var timeline struct {
				Timeline creativescene.Timeline `json:"timeline"`
			}
			if err = json.Unmarshal(current.Content.Payload.Scene, &timeline); err != nil {
				return nil, err
			}
			for _, m := range timeline.Timeline.Markers {
				if m.Frame != *a.Frame {
					in.PreserveFrames = append(in.PreserveFrames, m.Frame)
				}
			}
		}
		out, err := creativescene.AgentEditInTx(ctx, tx, in)
		if err != nil {
			return nil, err
		}
		changed, ok := out.(creativescene.EditResult)
		if !ok {
			return out, nil
		}
		written = changed.WrittenRevision
	}
	solved.Report["written_revision"] = written
	solved.Report["revision"] = written
	return solved.Report, nil
}

func (t *studioTool) createFixture(ctx context.Context, tx store.TxAccountScope, head creativedocument.Current, doc string, solved frameSolution) (int64, error) {
	h := t.h
	// The trusted solver adds one native object, including discrete
	// visibility for a new light restricted to an existing shot.
	actor := creativedocument.Actor{Kind: "agent", RunID: &h.held.RunID}
	kind, ok := creativedocument.Lookup("scene")
	if !ok {
		return 0, ErrRunState
	}
	units, err := kind.Touched(ctx, tx, head, actor, solved.Operations)
	if err != nil {
		return 0, err
	}
	expected := map[string]string{}
	for _, key := range units {
		expected[key] = fmt.Sprint(head.UnitRevs[key])
	}
	payload, err := json.Marshal(map[string]any{"document_id": doc, "expected": expected, "operations": solved.Operations})
	if err != nil {
		return 0, err
	}
	receipt, err := creativedocument.CommandInTx(ctx, tx, actor, payload)
	if err != nil {
		return 0, err
	}
	return int64(receipt.Revision), nil
}
