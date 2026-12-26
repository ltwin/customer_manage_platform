//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type qualityCheck struct {
	Key      string `json:"key"`
	Result   string `json:"result"`
	Evidence string `json:"evidence"`
}

var qualityKeys = []string{"identity", "views", "costume", "style", "inference"}

func qualityParameter() *schema.ParameterInfo {
	return &schema.ParameterInfo{Type: schema.Array, Required: true, Desc: "逐项核对五项各一次，按实际可见证据判断。", ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
		"key":      {Type: schema.String, Required: true, Enum: qualityKeys, Desc: "身份、三面结构、衣装左右、目标画风、推演边界。"},
		"result":   {Type: schema.String, Required: true, Enum: []string{"pass", "revise", "unsure"}},
		"evidence": {Type: schema.String, Required: true, Desc: "写出具体观察、证据不足的部位或改法，100字内。"},
	}}}
}
func (v *sheetVerdict) checkQuality() error {
	if !outfitStudio && len(v.Checks) == 0 {
		return nil
	}
	if !outfitStudio || len(v.Checks) != len(qualityKeys) {
		return refuseTool("请分别核对身份、三面结构、衣装左右、画风及推演边界。")
	}
	used := map[string]bool{}
	for _, c := range v.Checks {
		if !slices.Contains(qualityKeys, c.Key) || used[c.Key] || !shortEvidence(c.Evidence, 110) {
			return refuseTool("五项各出现一次，逐项说明依据。")
		}
		used[c.Key] = true
		switch c.Result {
		case "revise":
			v.Verdict = "revise"
		case "unsure":
			if v.Verdict == "pass" {
				v.Verdict = "unsure"
			}
		case "pass":
		default:
			return refuseTool("每项用 pass、revise 或 unsure。")
		}
	}
	return nil
}

// Compare the immutable generated version to the ordered photos in this
// instruction, and the actual images delivered to this model step.
func verifySheetInputs(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, canvas, node, picture, execution string) error {
	rows, err := tx.QueryPage(ctx, "creative_node_version_input_refs", "content_revision_id",
		"version_id IN (SELECT selected_version_id FROM creative_nodes WHERE account_id=$1 AND canvas_id=$2 AND id=$3 AND latest_execution_id=$4)", []store.OrderBy{{Column: "ordinal"}}, 51, 0, canvas, node, execution)
	if err != nil {
		return err
	}
	expected := []string{picture}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		expected = append(expected, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	got, err := tx.QueryPage(ctx, "creative_run_inputs", "content_revision_id", "run_id=$2 AND batch_ordinal=0 AND input_role='instruction' AND read_level='image_preview' AND content_revision_id IS NOT NULL", []store.OrderBy{{Column: "ordinal"}}, 52, 0, h.held.RunID)
	if err != nil {
		return err
	}
	var ids []string
	for got.Next() {
		var id string
		if err = got.Scan(&id); err != nil {
			got.Close()
			return err
		}
		ids = append(ids, id)
	}
	got.Close()
	if err = got.Err(); err != nil {
		return err
	}
	if len(expected) < 2 || !slices.Equal(expected, ids) {
		return refuseTool("请按本次生成快照附上结果和全部原图，缺少或更换的输入不能通过。")
	}
	var data []byte
	step, _ := h.current.get()
	if err = tx.QueryRow(ctx, "creative_agent_steps", "input", "id=$2 AND run_id=$3 AND kind='model'", step, h.held.RunID).Scan(&data); err != nil {
		return err
	}
	var chat llmgateway.ChatRequest
	if json.Unmarshal(data, &chat) != nil {
		return ErrRunState
	}
	for _, id := range ids {
		if !reviewAttached(chat.Messages, id) {
			return refuseTool("未实际收到所有图片，请交给创作者核对。")
		}
	}
	return nil
}
