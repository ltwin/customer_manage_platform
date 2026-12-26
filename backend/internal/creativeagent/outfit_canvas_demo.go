//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const inspectOutfit = "inspect_outfit"

type inspectImages struct{ h *runtimeHandler }
type existingImages struct {
	Subject string   `json:"outfit_target"`
	IDs     []string `json:"revisions"`
}

func enableCanvasCheck() {
	extensionInspectionItems = func(m *schema.Message, name string) []webImportImageItem {
		if m.Role != schema.Tool || name != inspectOutfit {
			return nil
		}
		var v existingImages
		if json.Unmarshal([]byte(m.Content), &v) != nil || v.Subject == "" {
			return nil
		}
		var items []webImportImageItem
		for _, id := range v.IDs {
			items = append(items, webImportImageItem{ContentRevisionID: id})
		}
		return items
	}
	extensionTools = append(extensionTools, agentToolDefinition{
		entry: ToolEntry{Key: inspectOutfit, Version: 1, DisplayName: "复看画布造型", EffectClass: "read_only"},
		bind:  func(h *runtimeHandler) tool.InvokableTool { return &inspectImages{h} },
	})
}
func (*inspectImages) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: inspectOutfit, Desc: "需要核验画布已有原图或手选图时单独调用。直接读取当前画布原图，不联网或重复导入。等待独立核验后再提案。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"subject":    {Type: schema.String, Required: true, Desc: "作品名、角色主名及服装版本。"},
		"references": {Type: schema.Array, Required: true, Desc: "选定的画布图片修订，1–4 张。", ElemInfo: &schema.ParameterInfo{Type: schema.String}},
	})}, nil
}
func (t *inspectImages) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var input struct {
		Subject    string   `json:"subject"`
		References []string `json:"references"`
	}
	if err := strictArguments(raw, &input); err != nil {
		return "", err
	}
	if !shortEvidence(input.Subject, 90) || len(input.References) < 1 || len(input.References) > 4 {
		return "", refuseTool("请明确目标造型及 1–4 张画布原图。")
	}
	err := t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		ok, e := allowProof(ctx, tx, t.h)
		if e != nil {
			return e
		}
		if !ok {
			return refuseTool("本次未开放看图。")
		}
		return tx.RequireCreativeMediaRead(ctx)
	})
	if err != nil {
		return "", err
	}
	c, err := t.h.studioCanvas(ctx)
	if err != nil {
		return "", err
	}
	v := existingImages{Subject: input.Subject}
	for _, key := range input.References {
		id, err := visibleRevision(c, key, "image")
		if err != nil {
			return "", err
		}
		if !slices.Contains(v.IDs, id) {
			v.IDs = append(v.IDs, id)
		}
	}
	return marshalToolResult(v)
}
