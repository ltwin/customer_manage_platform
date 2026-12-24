package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The direct editor uses integer percentages. Show the actual program
// values for this tip without changing the original handoff or its history.
func borrowedBrushText(h creativeimagedoc.BrushHint) (string, error) {
	hint, err := json.Marshal(h)
	if err != nil {
		return "", err
	}
	var s struct{ Size, Opacity, Flow, Hardness int }
	if err := json.Unmarshal(h.Settings, &s); err != nil {
		return "", err
	}
	return fmt.Sprintf(" 本条借笔设置（按委托选用，不代表授权）%s。直接画擦用 tool 作为 op，settings、dynamics 和可选 color 放在操作顶层，另给目标和笔路。预设 v1 沿用时换同名 v2 并保留硬度。JS 对应 width_px:%d,opacity:%g,flow:%g,hardness:%g，压感用 dynamics.pressure_size/pressure_opacity。spacing、smoothing 仅直接画擦可调。",
		hint, s.Size, float64(s.Opacity)/100, float64(s.Flow)/100, float64(s.Hardness)/100), nil
}

// Only Text reaches the model. The frozen snapshot carries the original
// selection grant even after compaction or recovery of a parked tool call.
func imageInputInTx(ctx context.Context, tx store.TxAccountScope, canvas string, consent Consent, in creativeimagedoc.AgentContext) (sceneInput, *creativeimagedoc.AgentSelection, error) {
	if !consentHas(consent, "canvas_metadata") {
		return sceneInput{}, nil, ErrEgressRequired
	}
	if err := tx.RequireCreativeMediaRead(ctx); err != nil {
		return sceneInput{}, nil, err
	}
	sel, err := creativeimagedoc.PrepareAgentContextInTx(ctx, tx, canvas, in)
	if errors.Is(err, creativedocument.ErrNotFound) {
		return sceneInput{}, nil, ErrNotFound
	}
	if err != nil {
		return sceneInput{}, nil, translateContent(err)
	}
	line := sceneInput{
		Text:     fmt.Sprintf("创作者正在编辑图像文档 %s，发送时已同步到第 %d 版。目标为 %s，选中的图层 ID 为 [%s]。编辑前请用 read_image_doc 核对最新内容。", in.DocumentID, in.Revision, in.Target, strings.Join(in.LayerIDs, ", ")),
		Snapshot: map[string]any{"kind": "image_context", "document_id": in.DocumentID, "revision": in.Revision, "layer_ids": in.LayerIDs, "target": in.Target},
	}
	if len(in.LayerIDs) == 0 {
		line.Text = fmt.Sprintf("当前打开图像文档 %s，已同步到第 %d 版。具体操作对象以消息正文的引用为准，编辑前请用 read_image_doc 核对。", in.DocumentID, in.Revision)
	}
	if in.BrushHint != nil {
		hint, err := borrowedBrushText(*in.BrushHint)
		if err != nil {
			return sceneInput{}, nil, err
		}
		line.Snapshot["brush_hint"] = in.BrushHint
		line.Text += hint
	}
	if in.MaterialsVersion == 1 {
		line.Snapshot["materials_version"] = 1
		if in.MaterialsRevision > 0 {
			line.Snapshot["materials_revision"] = in.MaterialsRevision
		}
		line.Text += " 工程素材可用 read_image_doc 的 materials 检索。素材和画面选区独立，查看不会收录或启动生成。"
		if len(in.MaterialSelection) > 0 {
			line.Snapshot["material_selection"] = in.MaterialSelection
			line.Text += materialSelectionHint(in.MaterialSelection)
		}
	}
	if b := in.SelectionBounds; b != nil {
		line.Text += fmt.Sprintf("本轮发送时画布上有选区，外接矩形为 x=%d、y=%d、宽=%d、高=%d（画幅左上角为原点，单位为像素）。仅供定位，请按本轮指令判断是否参考。", b.X, b.Y, b.Width, b.Height)
	}
	if in.SelectionSnapshot != "" {
		line.Snapshot["selection_snapshot"] = in.SelectionSnapshot
		line.Snapshot["selection_bounds"] = in.SelectionBounds
		if in.MaterialsVersion == 1 {
			line.Text += "需要精确边界时先 read_image_doc，再用 get_image_selection(usage=reference)。按委托逐操作判断用途，可参考它改圈外，也可忽略选区调全图。仅此项局部调整用 limit_to_selection，单独用 add_layers 新增顶层调整层，省略 destination、order 和 mask，系统附加选区蒙版。只有明确要求持续限改才用 limited，签发后本轮保持。原页已关闭或精确边界不可用时只搁置依赖它的操作，不能用矩形、当前选区或全图代替。"
		} else {
			line.Text += "需要轮廓或局部操作时，先 read_image_doc，再主动用 get_image_selection 获取本轮精确选区。只改选区用 limited，观察或反选用 reference。获取失败请停止依赖选区的操作，不要用外接矩形代替。"
		}
	}
	if in.MaterialsVersion == 1 && in.SelectionSnapshot == "" && sel == nil {
		line.Text += " 本条没有携带精确选区。不要从当前页面重新附加选区。"
	}
	if in.ResolutionID != "" {
		line.Snapshot["resolution_id"] = in.ResolutionID
		line.Text += "本轮仅协助处理冲突 " + in.ResolutionID + "。请用 read_image_doc 携带 resolution_id 解释冲突。若受托合并，只能单独提交 resolve_conflict 申请，等待创作者在本地预览、排除保护区域并确认。不推测创作者的偏好。"
	}
	if sel != nil {
		line.Snapshot["selection_input_id"] = sel.ID
		line.Snapshot["selection_usage"] = sel.Usage
		if sel.Usage == "limited" {
			line.Text += "创作者已分享选区，仅允许在该选区内编辑。"
			if sel.Face == "image" {
				line.Text += fmt.Sprintf("精确选区已就绪。局部调色先用 read_image_doc 读取图层 %s 的详情。使用返回的 document_id 和 revision 字符串作为 document_id 和 based_on_revision。", sel.LayerID) + localAdjustmentHint
			}
		} else {
			line.Text += "创作者已分享选区供参考。"
		}
	}
	return line, sel, nil
}

const localAdjustmentHint = "局部调色用 add_layers 单独新增顶层调整层，layers 中填 kind=adjustment、name 和 adjustment（type、settings）。省略 destination 及层的 id、order、parent_id、clipped、mask。系统自动附加原选区蒙版。调整类型和数值按委托与画面决定。"

const imageReadHistory = "已在先前的运行中查看过图像，如需当前内容请重新调用 read_image_doc。"

func imageReadResult(name string) bool { return name == readImageDocTool || name == inspectImageTool }

// Check the original inputs and successful reads under the gateway's account
// and consent locks. A purged document also removes its read evidence, so
// anchor the check in the journal rather than trusting surviving reads alone.
func (s *Service) admitImageDispatchInTx(ctx context.Context, tx store.TxAccountScope, held claim, consent Consent) error {
	canPreview := held.Model.Capability.ImageInput && s.images != nil && consentHas(consent, "image_preview")
	denied, err := tx.Exists(ctx, "creative_agent_runs", `id=$2 AND EXISTS (
  SELECT 1 FROM (
    SELECT source_revision_snapshot->>'document_id' AS doc, source_revision_snapshot->>'selection_input_id' AS selection,
      NULL::text AS step FROM creative_run_inputs
    WHERE account_id=$1 AND run_id=$2 AND source_revision_snapshot->>'kind' IN ('image_context','image_ref')
    UNION ALL
    SELECT document_id,COALESCE((SELECT i.id FROM creative_image_edit_inputs i
      WHERE i.account_id=$1 AND i.run_id=$2),''),NULL FROM creative_image_jobs
    WHERE account_id=$1 AND run_id=$2 AND kind='get_image_selection' AND state='succeeded'
    UNION ALL
    SELECT input->'Arguments'->>'document_id',NULL,id FROM creative_agent_steps
    WHERE account_id=$1 AND run_id=$2 AND tool_key IN ('read_image_doc','inspect_image') AND state='succeeded'
  ) requested
  LEFT JOIN creative_image_agent_reads r ON r.account_id=$1 AND r.run_id=$2 AND r.step_id=requested.step AND r.document_id=requested.doc
  WHERE NOT $3::boolean OR (requested.step IS NOT NULL AND r.step_id IS NULL)
    OR (r.preview_content_revision_id IS NOT NULL AND NOT $4::boolean)
    OR (r.material_read @> '{"library":true}'::jsonb AND NOT $5::boolean)
    OR (requested.selection IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM creative_run_inputs original WHERE original.account_id=$1 AND original.run_id=$2
       AND original.batch_ordinal=0 AND original.input_role='selection'
       AND original.source_revision_snapshot->>'kind'='image_context'
       AND original.source_revision_snapshot->>'document_id'=requested.doc
       AND original.source_revision_snapshot->>'materials_version'='1')
    AND NOT EXISTS (
     SELECT 1 FROM creative_image_edit_inputs i WHERE i.account_id=$1 AND i.run_id=$2 AND i.id=requested.selection
       AND i.document_id=requested.doc AND i.expires_at>clock_timestamp()))
    OR NOT EXISTS (
     SELECT 1 FROM creative_nodes n JOIN creative_documents d ON (d.account_id,d.id)=(n.account_id,n.document_id)
     JOIN creative_canvases v ON (v.account_id,v.id)=(n.account_id,n.canvas_id)
     JOIN creative_projects p ON (p.account_id,p.id)=(v.account_id,v.project_id)
     WHERE n.account_id=$1 AND n.canvas_id=creative_agent_runs.canvas_id AND n.document_id=requested.doc
     AND p.archived_at IS NULL AND n.type_key='core.layered_image' AND d.type_key='layered_image' AND d.trashed_at IS NULL)
 )`, held.RunID, consentHas(consent, "canvas_metadata"), canPreview, libraryOpen(consent, consentHas(consent, "media_metadata")))
	if err != nil {
		return err
	}
	if denied {
		return ErrEgressRequired
	}
	// A node can remain in the canvas after its frozen revision loses
	// display rights. Collapse repeated reads before taking content locks.
	rows, err := tx.Query(ctx, "creative_document_revisions", "content_revision_id", `
 (document_id,revision) IN (
 SELECT document_id,revision FROM creative_image_agent_reads WHERE account_id=$1 AND run_id=$2
 UNION SELECT source_revision_snapshot->>'document_id',(source_revision_snapshot->>'revision')::bigint
 FROM creative_run_inputs WHERE account_id=$1 AND run_id=$2 AND source_revision_snapshot->>'kind' IN ('image_context','image_ref'))`, held.RunID)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	if len(ids) > 0 {
		if err = tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
	}
	for _, id := range ids {
		if _, err = creativecontent.RequireUsableShared(ctx, tx, id, "display"); err != nil {
			return translateContent(err)
		}
	}
	return nil
}

// A preview held by a read is scoped to the current run. A preview attached
// by another run or another canvas cannot make an unrelated revision readable.
func imagePreviewReadableInTx(ctx context.Context, tx store.TxAccountScope, runID, canvas, id string) (bool, error) {
	return tx.Exists(ctx, "creative_image_agent_reads", `run_id=$2 AND preview_content_revision_id=$3 AND EXISTS(
 SELECT 1 FROM creative_nodes n JOIN creative_documents d ON (d.account_id,d.id)=(n.account_id,n.document_id)
 WHERE n.account_id=$1 AND n.canvas_id=$4 AND n.document_id=creative_image_agent_reads.document_id
 AND n.type_key='core.layered_image' AND d.type_key='layered_image' AND d.trashed_at IS NULL
 AND (NOT COALESCE(creative_image_agent_reads.material_read ? 'preview_entry',false) OR EXISTS(
   SELECT FROM creative_image_document_materials h
   JOIN creative_image_material_sets ms USING(account_id,document_id,root_id)
   WHERE h.account_id=$1 AND h.document_id=d.id AND h.revision=d.revision
     AND ms.body->(creative_image_agent_reads.material_read->>'preview_entry')->>'content_revision_id'=$3)))`, runID, id, canvas)
}

// A composite preview conveys no general read_asset permission. Recheck its
// exact write, canvas, document head and preview on both sides of encoding.
func (h *runtimeHandler) validReview(ctx context.Context, tx store.TxAccountScope, c Consent, r batchReview) (bool, error) {
	if !consentHas(c, "canvas_metadata") || !consentHas(c, "image_preview") || !h.held.Model.Capability.ImageInput || r.Image == "" {
		return false, nil
	}
	ok, err := tx.Exists(ctx, "creative_image_document_previews", `document_id=$2 AND rendered_revision::text=$3 AND preview_content_revision_id=$4
 AND EXISTS (SELECT FROM creative_agent_steps s
 JOIN creative_agent_runs a ON (a.account_id,a.id)=(s.account_id,s.run_id)
 JOIN creative_nodes n ON n.account_id=$1 AND n.canvas_id=a.canvas_id AND n.document_id=$2 AND n.type_key='core.layered_image'
 JOIN creative_documents d ON (d.account_id,d.id)=(n.account_id,n.document_id)
 WHERE s.account_id=$1 AND s.run_id=$5 AND s.parent_model_step_id=$6 AND s.state='succeeded'
 AND s.tool_key IN ('paint_image','edit_image_doc','transform_image_layer') AND s.input->'Arguments'->>'document_id'=$2
 AND (s.output->>'result')::jsonb->>'written_revision'=$3 AND d.revision::text=$3 AND d.trashed_at IS NULL)`, r.Doc, r.Revision, r.Image, h.held.RunID, r.Parent)
	if err != nil || !ok {
		return false, err
	}
	if err = tx.RequireCreativeMediaRead(ctx); err != nil {
		return false, err
	}
	_, err = creativecontent.RequireUsableShared(ctx, tx, r.Image, "display")
	if err != nil && unreadableImage(translateContent(err)) {
		return false, nil
	}
	return err == nil, err
}
