//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image/png"
	"io"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const previewTool = "preview_poses"

func EnablePoseStudio() {
	EnableVisualStudio()
	extensionProofTools = map[string]string{previewTool: "内置姿态参考图，器材仅供参考", trialTool: "同机位临时试摆，未写入场景"}
	extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: previewTool, Version: 1, DisplayName: "观察姿态参考", EffectClass: "read_only"}, bind: func(h *runtimeHandler) tool.InvokableTool { return &poseProofTool{h} }})
}

type poseProofTool struct{ h *runtimeHandler }

func (*poseProofTool) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: previewTool, Desc: "摆姿前搜索并看内置姿态联系表。按动机、动作和道具给多个关键词，或用已知 ids 指定参照。只查内置姿态，不创建场景。单个 id 看示范、正侧面、剪影。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"query": {Type: schema.String, Desc: "空格分隔 1–12 个词，按匹配度排序。例如 立绘感 防守 大剑。可分别查不同部位。"},
		"ids":   {Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "指定 1–9 个内置姿态 id，与 query 二选一。"},
	})}, nil
}

type poseProofArgs struct {
	Query string
	IDs   []string
}

// Use existing labels, tags and descriptions. A query may have no exact
// intersection. Keep partial hits so the director can borrow different parts.
func proofReferences(a poseProofArgs) ([]string, error) {
	terms := strings.FieldsFunc(strings.ToLower(a.Query), func(r rune) bool { return strings.ContainsRune(" /,，、\n\t　", r) })
	if (len(terms) == 0) == (len(a.IDs) == 0) || len(a.IDs) > 9 || len(terms) > 12 || utf8.RuneCountInString(a.Query) > 160 {
		return nil, refuseTool("请给关键词 query 或 1–9 个内置姿态 ids。")
	}
	if len(a.IDs) > 0 {
		for _, id := range a.IDs {
			if _, ok := creativescene.BuiltinPoseByID(id); !ok {
				return nil, refuseTool("请先查询有效的内置姿态编号。")
			}
		}
		return a.IDs, nil
	}
	scores := map[string]int{}
	var ids []string
	for _, id := range creativescene.BuiltinPoseIDs() {
		p, _ := creativescene.BuiltinPoseByID(id)
		for _, word := range terms {
			switch {
			case strings.Contains(strings.ToLower(p.Label), word):
				scores[id] += 5
			case strings.Contains(strings.ToLower(strings.Join(p.Tags, " ")), word):
				scores[id] += 4
			case strings.Contains(strings.ToLower(p.Description), word):
				scores[id]++
			}
		}
		if scores[id] > 0 {
			ids = append(ids, id)
		}
	}
	sort.SliceStable(ids, func(i, j int) bool { return scores[ids[i]] > scores[ids[j]] })
	return ids[:min(len(ids), 9)], nil
}

func allowProof(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler) (bool, error) {
	if len(extensionProofTools) == 0 || !h.held.Model.Capability.ImageInput {
		return false, nil
	}
	c, err := effectiveConsentInTx(ctx, tx, h.held.ConsentID)
	if err != nil {
		return false, err
	}
	return consentHas(c, "canvas_metadata") && consentHas(c, "image_preview"), nil
}

// Do not persist pixels or publish a canvas/media handle. A new execution
// must reacquire the visual, even if it replays a previous tool's text.
func (h *runtimeHandler) keepProof(report map[string]any, data []byte) {
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || len(data) > 2<<20 {
		report["thumbnail_omitted"] = "预览无法读取或过大"
		return
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	id := "proof:" + digest
	h.mu.Lock()
	defer h.mu.Unlock()
	report["preview_content_revision_id"] = id
	for _, input := range h.toolProofs {
		if input.RevisionID == id {
			return
		}
	}
	const maxSheets = 8
	if len(h.toolProofs) == maxSheets {
		h.toolProofs = h.toolProofs[:copy(h.toolProofs, h.toolProofs[1:])]
	}
	h.toolProofs = append(h.toolProofs, &llmgateway.ImageInput{
		PixelWidth: cfg.Width, PixelHeight: cfg.Height, RevisionID: id,
		Digest: "sha256-" + digest, MIME: "image/png", ByteSize: int64(len(data)),
		Open: func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(data)), nil },
	})
}

func (t *poseProofTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a poseProofArgs
	if err := strictArguments(raw, &a); err != nil {
		return "", err
	}
	ids, err := proofReferences(a)
	if err != nil {
		return "", err
	}
	if len(ids) == 0 {
		return marshalToolResult(map[string]any{"items": []string{}, "next": "换动作、受力或道具的短关键词再查。"})
	}
	items := []any{}
	for i, id := range ids {
		p, _ := creativescene.BuiltinPoseByID(id)
		items = append(items, map[string]any{"number": i + 1, "pose_id": id, "name": p.Label, "tags": p.Tags, "cue": p.Description})
	}
	report := map[string]any{"items": items, "layout": "从左至右按编号对应，器材仅作示范。按动机选局部，不照搬整套。"}
	if len(ids) == 1 {
		report["layout"] = "同一动作，1 示范角度，2 正面，3 侧面，4 示范角度剪影。"
	}
	var allowed bool
	if err = t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error { var e error; allowed, e = allowProof(ctx, tx, t.h); return e }); err != nil {
		return "", err
	}
	if allowed {
		rawIDs, _ := json.Marshal(map[string]any{"ids": ids})
		proof, e := runSolver(ctx, "frontend/scripts/poses/contact.mjs", rawIDs)
		if e != nil {
			report["thumbnail_omitted"] = "本机素体预览不可用，仅参考文字"
		} else {
			report["viewpoints"] = proof.Report["viewpoints"]
			t.h.keepProof(report, proof.Image)
		}
	} else {
		report["thumbnail_omitted"] = "模型或共享范围未启用看图"
	}
	return marshalToolResult(report)
}
