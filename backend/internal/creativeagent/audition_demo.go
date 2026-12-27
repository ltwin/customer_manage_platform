//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const trialTool = "audition_poses"

type auditionTool struct{ h *runtimeHandler }

func (*auditionTool) Info(context.Context) (*schema.ToolInfo, error) {
	requirement := "只在已有画布角色卡时做。"
	if extensionProofTools[trialTool] != "" {
		requirement = "具名角色先确认画布卡。仅在允许的独立匿名练习时可用 design.subject=anonymous，与 cast 同级，勿写入演员项。"
	}
	return &schema.ToolInfo{Name: trialTool, Desc: "首次拍一组人物，先在内存试摆和比较，不会写场景。读取 shoot-previs 的 performance.md 和 geometry.md。设计同一镜至少两种不同支撑或动作动机，在该镜加 alternatives。回看后用 compose_shots 的 study 和 picks 选择。" + requirement, ParamsOneOf: seriesParameters(map[string]*schema.ParameterInfo{
		"document_id":       {Type: schema.String, Required: true, Desc: "当前画布的空场景或已有静态布景 ID"},
		"based_on_revision": {Type: schema.Integer, Required: true, Desc: "场景修订"},
		"design_json":       {Type: schema.String, Required: true, Desc: "完整组照 JSON 字符串，与 compose_shots 共用 place、cast、limits、shots。cast 每人填 character_revision_id。主要的全身镜在 shots 该项加 alternatives:[{name,intent,adaptation,actors}]，每项给完整 actors 并沿用该镜机位。其他镜可只给一个方案。"},
	})}, nil
}

type studyChoice struct {
	Study string `json:"study"`
	Picks []int  `json:"picks"`
}

func (t *auditionTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a seriesArgs
	if err := readSeriesArgs(raw, &a); err != nil {
		return "", err
	}
	id := toolStepFrom(ctx)
	if a.ID == "" || id == "" || a.Revision < 1 || a.Source != 0 || len(a.Design) > 64000 || !json.Valid([]byte(a.Design)) {
		return "", refuseTool("试摆需给当前文档、修订和有效的设计。")
	}
	var input []byte
	var proof bool
	var brief directionBrief
	err := t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := sceneConsentInTx(ctx, tx, t.h.held.ConsentID); err != nil {
			return err
		}
		if reviewStudio {
			d, readErr := confirmedDirection(ctx, tx, t.h.held.RunID)
			if readErr != nil {
				return readErr
			}
			if readErr = d.matches(a.Design); readErr != nil {
				return readErr
			}
			brief = d
		}
		cur, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
		if err != nil {
			return err
		}
		if cur.Document.TrashedAt != nil || cur.Revision != int64(a.Revision) {
			return refuseTool("布景已经变动，请重新读取。")
		}
		cast, err := t.h.verifiedCast(ctx, tx, a, cur.Content.Payload.Scene)
		if err != nil {
			return err
		}
		proof, err = allowProof(ctx, tx, t.h)
		if err != nil {
			return err
		}
		input, err = trialInput(a, brief, cur.Content.Payload.Scene, cast, id, proof)
		return err
	})
	if err != nil {
		return "", sceneRefusal(err)
	}
	solved, err := runSolver(ctx, "frontend/scripts/shot-series.mjs", input)
	if err != nil {
		return "", err
	}
	if photographer {
		solved.Report["next"] = "试摆已显示给创作者，暂未写入。简短讲清画面取舍。等创作者直接选图、调整和保存。收到后续委托先读当前场景及分镜，用保存后的镜头继续。"
	}
	if proof && len(solved.Image) > 0 {
		t.h.keepProof(solved.Report, solved.Image)
	} else if extensionProofTools[trialTool] != "" && !proof {
		solved.Report["thumbnail_omitted"] = "模型或共享范围未启用看图"
	}
	if reviewStudio {
		solved.Report["review"] = "unavailable"
		solved.Report["next"] = "试摆已就绪。未能独立看图，不作通过判断，交还创作者。"
		if brief.Skip {
			solved.Report["review"] = "skipped"
			solved.Report["next"] = "创作者已选择跳过独立审片，请交还候选。"
		} else if solved.Report["preview_content_revision_id"] != nil {
			solved.Report["review"] = "visual-review"
			if childStudio {
				solved.Report["next"] = "已生成候选。尚无独立报告，按本次委托与 Skill 处理。"
			} else {
				solved.Report["next"] = "已派遣 visual-review。按它的实际回执处理，缺回执不可自签。"
			}
		}
	}
	return marshalToolResult(solved.Report)
}

// A study is scoped to the originating conversation, shot set and scene
// revision. Even a replay must re-check its cards under the write transaction.
func (h *runtimeHandler) resolveStudy(ctx context.Context, tx store.TxAccountScope, a seriesArgs) (seriesArgs, []int, error) {
	var selection studyChoice
	if json.Unmarshal([]byte(a.Design), &selection) != nil {
		return a, nil, errToolArguments
	}
	if selection.Study == "" && selection.Picks == nil {
		return a, nil, nil
	}
	if err := strictArguments(a.Design, &selection); err != nil || selection.Study == "" || len(selection.Picks) == 0 || a.Source != 0 {
		return a, nil, refuseTool("只传 study 与 picks，原始设计不得夹带变更。")
	}
	var raw []byte
	err := tx.QueryRow(ctx, "creative_agent_steps", "input", "id=$2 AND state='succeeded' AND tool_key=$3 AND run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=$4)", selection.Study, trialTool, h.held.ConversationID).Scan(&raw)
	var call llmgateway.ToolCall
	var saved seriesArgs
	if err != nil || json.Unmarshal(raw, &call) != nil || readSeriesArgs(string(call.Arguments), &saved) != nil || saved.ID != a.ID || saved.Revision != a.Revision {
		return a, nil, refuseTool("试摆编号、布景或修订不一致，请核对本对话的试摆记录。")
	}
	return saved, selection.Picks, nil
}

// Reconstruct a transient preview from an owned, completed tool request.
// The endpoint accepts no design data, URLs, solver flags, or model requests.
func (s *Service) AuditionPreview(ctx context.Context, scope store.AccountScope, canvas, run, block string) (any, error) {
	d, err := s.ReadBlockDetail(ctx, scope, run, block)
	var a seriesArgs
	if err != nil || d.ToolKey != trialTool || d.ErrorCode != "" || readSeriesArgs(string(d.Arguments), &a) != nil || a.Revision < 1 {
		return nil, ErrNotFound
	}
	var input []byte
	var brief directionBrief
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		ok, err := tx.Exists(ctx, "creative_agent_steps", "id=$2 AND run_id=$3 AND state='succeeded' AND run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND canvas_id=$4)", d.StepID, run, canvas)
		if err != nil || !ok {
			return ErrNotFound
		}
		if _, err = creativecanvas.DocumentNodeInTx(ctx, tx, canvas, a.ID); err != nil {
			return err
		}
		base, err := creativedocument.ReadAtInTx(ctx, tx, a.ID, "scene", int64(a.Revision))
		if err != nil {
			return err
		}
		params := map[string]any{"design": json.RawMessage(a.Design), "target": base.Content.Payload.Scene, "preview": true, "visualReview": reviewStudio, "proof": len(extensionProofTools) > 0, "study": d.StepID, "revision": int64(a.Revision)}
		if reviewStudio {
			brief, err = confirmedDirection(ctx, tx, run)
			if err != nil {
				return err
			}
			params["shotDirections"] = brief.Shots
		}
		// In the photographer view the user can adopt directly from this
		// snapshot. Rebind the verified on-canvas revisions to the trial actors.
		if photographer {
			var request castInput
			if err = json.Unmarshal([]byte(a.Design), &request); err != nil {
				return err
			}
			cast, bindErr := refsOnCanvas(ctx, tx, canvas, request.Cast)
			if bindErr != nil {
				return bindErr
			}
			params["bindings"] = cast
		}
		input, err = json.Marshal(params)
		return err
	})
	if err != nil {
		return nil, err
	}
	result, err := runSolver(ctx, "frontend/scripts/shot-series.mjs", input)
	if err != nil {
		return nil, err
	}
	var status string
	if reviewStudio {
		var r struct{ Review string }
		if json.Unmarshal([]byte(d.Result), &r) == nil {
			status = r.Review
		}
	}
	return map[string]any{"directions": brief.Shots, "review": status, "sheet": result.Image, "ink": result.Ink, "document": a.ID, "revision": a.Revision, "operations": result.Operations, "options": result.Report["options"], "markers": result.Report["markers"], "study": d.StepID}, nil
}

func trialInput(a seriesArgs, brief directionBrief, scene json.RawMessage, cast []wardrobe, id string, proof bool) ([]byte, error) {
	return json.Marshal(map[string]any{"proof": proof, "visualReview": reviewStudio, "shotDirections": brief.Shots, "target": scene, "design": json.RawMessage(a.Design), "bindings": cast, "study": id, "revision": int64(a.Revision)})
}
