package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const selectionTool = "get_image_selection"

func (j *pageJob) readOnly() bool {
	return j.Kind == "inspect_image" || j.Kind == selectionTool || j.Kind == "edit_image_doc" && j.SamplesOnly
}

func validSnapshot(s string) bool {
	tab, id, ok := strings.Cut(s, ":")
	return ok && len(tab) == 36 && len(id) == 36 && uuid.Validate(tab) == nil && uuid.Validate(id) == nil
}

type selectionRequest struct {
	DocumentID string               `json:"document_id"`
	Revision   creativeops.Revision `json:"based_on_revision"`
	Layer      string               `json:"layer_id"`
	Face       string               `json:"face,omitempty"`
	Usage      string               `json:"usage,omitempty"`
}

type selectionJob struct {
	selectionRequest
	SnapshotRevision creativeops.Revision `json:"selection_revision,omitempty"`
	Snapshot         string               `json:"selection_snapshot"`
	NodeID           string               `json:"document_node_id"`
	Bounds           Bounds               `json:"bounds"`
}

func prepareSelection(ctx context.Context, tx store.TxAccountScope, p PageRequest) (PagePlan, error) {
	var in selectionJob
	in.Face, in.Usage = "image", "reference"
	if decodeFields(p.Raw, &in.selectionRequest) != nil || in.DocumentID != p.DocumentID || int64(in.Revision) != p.Base.Revision ||
		!p.Scope.layers[in.Layer] || (in.Face != "image" && in.Face != "mask") || (in.Usage != "limited" && in.Usage != "reference") {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "请提供已读取的 layer_id，face 取 image 或 mask，usage 取 reference 或 limited")
	}
	if p.Selection != nil {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "本轮已经获取精确选区。用 select 的 shape=shared、input_id=$shared 重新载入，不能更换用途")
	}
	var raw []byte
	err := tx.QueryRow(ctx, "creative_run_inputs", "source_revision_snapshot", `run_id=$2 AND batch_ordinal=0 AND input_role='selection'
 AND source_revision_snapshot->>'kind'='image_context' AND source_revision_snapshot->>'document_id'=$3
 AND source_revision_snapshot ? 'selection_snapshot'`, p.RunID, p.DocumentID).Scan(&raw)
	if errors.Is(err, store.ErrNoRows) {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "本轮没有创作者随消息附带的该文档选区快照。若刚用 select 创建了套索，直接沿用当前工具选区，无需 get_image_selection。若需要创作者的原始轮廓，请其附选区发送，不要用矩形代替")
	}
	if err != nil {
		return PagePlan{}, err
	}
	var hint struct {
		Revision creativeops.Revision `json:"revision"`
		Snapshot string               `json:"selection_snapshot"`
		Bounds   Bounds               `json:"selection_bounds"`
	}
	if json.Unmarshal(raw, &hint) != nil || !validSnapshot(hint.Snapshot) {
		return PagePlan{}, creativeops.ErrValidation
	}
	// A material-only revision keeps the original tab's selection coordinates.
	// All pixel or frame changes still invalidate an unfetched snapshot.
	if int64(hint.Revision) != p.Base.Revision {
		if !samePicture(p.Base, int64(hint.Revision)) {
			return PagePlan{}, ErrResolutionStale
		}
		in.SnapshotRevision = hint.Revision
	}
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return PagePlan{}, err
	}
	l, err := d.find(in.Layer)
	if err != nil || in.Face == "mask" && l.Mask == nil {
		return PagePlan{}, creativeops.ErrValidation
	}
	in.NodeID, in.Snapshot, in.Bounds = p.NodeID, hint.Snapshot, hint.Bounds
	input, err := json.Marshal(in)
	return PagePlan{Input: input}, err
}

func (j *pageJob) adoptSelection(ctx context.Context, tx store.TxAccountScope, result json.RawMessage) (any, error) {
	var in selectionJob
	var got struct {
		ID string `json:"input_id"`
	}
	if json.Unmarshal(j.Input, &in) != nil || decodeFields(result, &got) != nil || got.ID == "" || j.Selection != nil {
		return nil, creativeops.ErrValidation
	}
	// A renderer can return only a staged input for the exact frozen request.
	// adopt holds the current document and node locks. Bind the staged
	// version, even if an unrelated directory change advanced the head.
	state, err := decodeState(j.Base.Content.Payload)
	if err != nil || int64(in.Revision) != j.Revision {
		return nil, ErrResolutionStale
	}
	req := AgentContext{DocumentID: j.DocumentID, Revision: in.Revision, LayerIDs: []string{in.Layer}, Target: in.Face, SelectionInputID: got.ID}
	s, err := req.lockSelection(ctx, tx, j.CanvasID, state)
	if err != nil {
		return nil, err
	}
	ok, err := tx.Exists(ctx, "creative_image_edit_inputs", "id=$2 AND session_id=$3 AND node_id=$4", got.ID, in.Snapshot, j.NodeID)
	if err != nil {
		return nil, err
	}
	if !ok || s.Usage != in.Usage {
		return nil, creativeops.ErrValidation
	}
	var deadline time.Time
	if err = tx.QueryRow(ctx, "creative_agent_runs", "deadline_at", "id=$2", j.RunID).Scan(&deadline); err != nil {
		return nil, err
	}
	if err = BindAgentSelectionInTx(ctx, tx, j.RunID, deadline, s); err != nil {
		return nil, err
	}
	return map[string]any{"document_id": j.DocumentID, "layer_id": s.LayerID, "face": s.Face, "usage": s.Usage, "bounds": in.Bounds, "message": "已获取发送时的精确选区，保留羽化。可用 select(shape=shared,input_id=$shared) 载入。若可回看，用 inspect_image(view=selection) 查看，红色覆盖选区外。"}, nil
}

// Keep the original message immutable. Only a successfully adopted job can
// supply an input. Never silently drop a previously acquired restriction.
func fetchedSelection(ctx context.Context, tx store.TxAccountScope, run, doc, snapshot string, rev int64) (*AgentSelection, error) {
	var raw []byte
	var bound int64
	err := tx.QueryRow(ctx, imageJobs, "revision,result", "run_id=$2 AND document_id=$3 AND kind=$4 AND state='succeeded'", run, doc, selectionTool).Scan(&bound, &raw)
	if errors.Is(err, store.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// Terminal jobs discard input. The accepted job revision and the staged
	// row bound to this run, document and original session are authoritative.
	var job struct {
		Usage string `json:"usage"`
	}
	if json.Unmarshal(raw, &job) != nil || bound < rev {
		return nil, store.ErrCreativeAccessDenied
	}
	s := AgentSelection{DocumentID: doc, Revision: bound}
	err = tx.QueryRow(ctx, "creative_image_edit_inputs", "id,usage,layer_id,face,manifest_id", `run_id=$2 AND document_id=$3 AND session_id=$4 AND revision=$5 AND kind='selection' AND expires_at>clock_timestamp()`, run, doc, snapshot, bound).Scan(&s.ID, &s.Usage, &s.LayerID, &s.Face, &s.ManifestID)
	if errors.Is(err, store.ErrNoRows) {
		if job.Usage == "reference" {
			return nil, nil
		}
		return nil, store.ErrCreativeAccessDenied
	}
	if err != nil {
		return nil, err
	}
	return &s, nil
}
