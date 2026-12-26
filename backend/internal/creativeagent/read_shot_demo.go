//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const shotReadTool = "read_shot"

type shotReader struct{ h *runtimeHandler }

func (*shotReader) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: shotReadTool, Desc: "按标记查看一镜的实际人物与道具位置、场地几何、光线和机位。米制，Y向上。省略 shot、frame 只列分镜。返回最新 revision 作为 compose_shots 基线。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"document_id": {Type: schema.String, Required: true, Desc: "同一画布的场景文档 ID"},
		"shot":        {Type: schema.String, Desc: "优先用分镜标记 ID，完整沿用给定机位"},
		"frame":       {Type: schema.Integer, Desc: "无标记时可传，多个机位时取第一个"},
	})}, nil
}
func (t *shotReader) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a struct {
		ID    string `json:"document_id"`
		Shot  string `json:"shot"`
		Frame *int   `json:"frame"`
	}
	if err := strictArguments(raw, &a); err != nil {
		return "", err
	}
	if a.ID == "" || a.Frame != nil && (*a.Frame < 0 || *a.Frame > 100000) {
		return "", refuseTool("请核对场景和分镜。")
	}
	var input []byte
	var rev int64
	err := t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := sceneConsentInTx(ctx, tx, t.h.held.ConsentID); err != nil {
			return err
		}
		if _, err := t.h.setCanvas(ctx, tx, a.ID); err != nil {
			return err
		}
		cur, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
		if err != nil {
			return err
		}
		if cur.Document.TrashedAt != nil {
			return creativedocument.ErrTrashed
		}
		rev = cur.Revision
		input, err = json.Marshal(map[string]any{"target": cur.Content.Payload.Scene, "shot": a.Shot, "frame": a.Frame})
		return err
	})
	if err != nil {
		return "", sceneRefusal(err)
	}
	result, err := runSolver(ctx, "frontend/scripts/read-shot.mjs", input)
	if err != nil {
		return "", err
	}
	result.Report["revision"] = rev
	result.Report["document_id"] = a.ID
	return marshalToolResult(result.Report)
}
