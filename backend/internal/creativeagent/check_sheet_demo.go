//go:build shootdemo

package creativeagent

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const reviewSheetTool = "review_generation"

type sheetCheck struct{ h *runtimeHandler }
type sheetVerdict struct {
	Checks  []qualityCheck `json:"checks,omitempty"`
	Verdict string         `json:"verdict"`
	Note    string         `json:"note"`
}

func (*sheetCheck) Info(context.Context) (*schema.ToolInfo, error) {
	info := &schema.ToolInfo{Name: reviewSheetTool, Desc: "只报告对本轮第一张已附生成图的视觉核对结果。不能看见、不能判断时选 unsure。不能修改画布或发起生成。"}
	params := map[string]*schema.ParameterInfo{
		"verdict": {Type: schema.String, Required: true, Enum: []string{"pass", "revise", "unsure"}, Desc: "确实看清符合要求 pass，明显瑕疵 revise，图像不可见或拿不准 unsure。"},
		"note":    {Type: schema.String, Required: true, Desc: "一两句说明能直接观察到的依据，如裁切、视角、服装结构。"},
	}
	if outfitStudio {
		params["checks"] = qualityParameter()
	}
	info.ParamsOneOf = schema.NewParamsOneOfByParams(params)
	return info, nil
}
func (t *sheetCheck) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var verdict sheetVerdict
	if err := strictArguments(raw, &verdict); err != nil {
		return "", err
	}
	if (verdict.Verdict != "pass" && verdict.Verdict != "revise" && verdict.Verdict != "unsure") || strings.TrimSpace(verdict.Note) == "" || utf8.RuneCountInString(verdict.Note) > 360 {
		return "", refuseTool("请简短说明目检结果。")
	}
	if err := verdict.checkQuality(); err != nil {
		return "", err
	}
	h := t.h
	var canvas, picture, node, execution string
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := effectiveConsentInTx(ctx, tx, h.held.ConsentID)
		if err != nil {
			return err
		}
		if characterImagePermission(consent, h.held.Model.Capability.ImageInput, h.service.images != nil) != "" {
			return refuseTool("没有可用视觉输入，交由创作者核对。")
		}
		rows, err := tx.QueryPage(ctx, "creative_run_inputs", "content_revision_id", "run_id=$2 AND batch_ordinal=0 AND input_role='instruction' AND read_level='image_preview' AND content_revision_id IS NOT NULL", []store.OrderBy{{Column: "ordinal"}}, 1, 0, h.held.RunID)
		if err != nil {
			return err
		}
		if !rows.Next() {
			rows.Close()
			return refuseTool("本轮没有附图，不能确认。")
		}
		err = rows.Scan(&picture)
		rows.Close()
		if err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", h.held.ConversationID).Scan(&canvas); err != nil {
			return err
		}
		// Never take a model-supplied target, execution id or URL as a receipt.
		if err = tx.QueryRow(ctx, "creative_nodes", "id,latest_execution_id", "canvas_id=$2 AND type_key='core.image' AND content_revision_id=$3 AND latest_execution_id IS NOT NULL AND active_execution_id IS NULL", canvas, picture).Scan(&node, &execution); err != nil {
			return refuseTool("当前图和待核对的结果不一致，请重新选择。")
		}
		ok, err := creativecanvas.CurrentGeneratedImage(ctx, tx, canvas, creativecanvas.GeneratedImage{Output: node, Execution: execution, Picture: picture})
		if err != nil {
			return err
		}
		if !ok {
			return refuseTool("本次输出未应用或已换版，不可采用。")
		}
		if outfitStudio {
			return verifySheetInputs(ctx, tx, h, canvas, node, picture, execution)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return marshalToolResult(struct {
		sheetVerdict
		Output    string `json:"output"`
		Picture   string `json:"picture"`
		Execution string `json:"execution"`
	}{verdict, node, picture, execution})
}
