package creativecanvas

import (
	"bytes"
	"context"
	"encoding/json"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativegraph"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const GenerationAction = "gateway.generation"
const GenerationDriverVersion = "1"

// 生成失败写入节点状态 error 的原因码，前端据此显示失败原因。供应商额度、凭证、
// 部署等平台侧问题一律归为 Generic，不向创作者暴露。
const (
	GenerationFailureGeneric         = "generation_failed"
	GenerationFailureContentRejected = "generation_content_rejected"
	GenerationFailureInvalidInput    = "generation_invalid_input"
	GenerationFailureTimeout         = "generation_timeout"
	GenerationFailureUnverified      = "generation_unverified"
	GenerationFailureResultBlocked   = "generation_result_blocked"
)

// GenerationSpec 是driver已预检的输入，不携带模型价格或供应商定位。
type GenerationSpec struct {
	ParameterDefaults map[string]json.RawMessage
	Kind              string
	Prompt            string
	ModelKey          string
	Parameters        json.RawMessage
	References        []GenerationReference
}
type GenerationReference struct{ RevisionID, Role string }

// AdmitGenerationInTx 由driver在Gateway预锁之后调用；输入、执行和预算一起回滚。
func AdmitGenerationInTx(ctx context.Context, tx store.TxAccountScope, in RequestExecutionInput, spec GenerationSpec, executionID, operation, requestHash string, deadline time.Time) (NodeExecution, error) {
	if in.ActionKey != GenerationAction || executionID == "" || in.ExpectedDataRevision < 1 || in.DraftRevision < 1 {
		return NodeExecution{}, creativeops.ErrValidation
	}
	if err := tx.RequireCreativeCapability(ctx, "generation_apply"); err != nil {
		return NodeExecution{}, err
	}
	canvas, err := lockCanvas(ctx, tx, in.CanvasID, true)
	if err != nil {
		return NodeExecution{}, err
	}
	g, ids, err := loadGraph(ctx, tx, canvas.ID)
	if err != nil {
		return NodeExecution{}, err
	}
	n, ok := g.Nodes[in.NodeID]
	if !ok {
		return NodeExecution{}, ErrNotFound
	}
	if n.TypeVersion != 1 || n.TypeKey != "core."+spec.Kind || n.DataRevision != in.ExpectedDataRevision || n.ActiveExecutionID != nil {
		return NodeExecution{}, ErrVersionConflict
	}
	p, err := readPrompt(ctx, tx, canvas.ID, n.ID)
	if err != nil {
		return NodeExecution{}, err
	}
	if p == nil || p.Revision != in.DraftRevision || p.ActionKey != GenerationAction || p.ModelKey != spec.ModelKey || !sameParameters(p.Parameters, spec.Parameters, spec.ParameterDefaults) {
		return NodeExecution{}, ErrVersionConflict
	}
	refs, required, err := orderedGenerationRefs(g, n.ID)
	if err != nil {
		return NodeExecution{}, err
	}
	originalRefs := refs
	refs, characters, err := expandCharacterRefsInTx(ctx, tx, refs)
	if err != nil {
		return NodeExecution{}, err
	}
	compiled, err := compileGraphPrompt(ctx, tx, p.Text, refs, characters)
	if err != nil {
		return NodeExecution{}, err
	}
	if compiled != spec.Prompt {
		return NodeExecution{}, ErrVersionConflict
	}
	if len(refs) != len(spec.References) || len(refs) > 50 {
		return NodeExecution{}, ErrVersionConflict
	}
	for i, v := range refs {
		if spec.References[i].RevisionID != v.revision || spec.References[i].Role != v.role {
			return NodeExecution{}, ErrVersionConflict
		}
	}
	if err = validateReadSet(in.ReadSet, required, ids); err != nil {
		return NodeExecution{}, err
	}
	reads := []ObjectRead{}
	for id := range required {
		reads = append(reads, ObjectRead{Kind: "node", ID: id, DataRevision: ids[id].D})
	}
	sort.Slice(reads, func(i, j int) bool { return reads[i].ID < reads[j].ID })
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return NodeExecution{}, err
	}
	if !deadline.After(now) || deadline.After(now.Add(24*time.Hour)) {
		return NodeExecution{}, creativeops.ErrValidation
	}
	e := NodeExecution{ID: executionID, CanvasID: canvas.ID, NodeID: n.ID, ActionKey: GenerationAction, ExecutorVersion: GenerationDriverVersion, State: "queued", ApplyState: "pending", CreatedAt: now, Deadline: deadline, PublishOperation: uuid.NewString(), ResultOperation: uuid.NewString()}
	sources := map[string]string{}
	for _, ref := range refs {
		if ref.source != "" {
			sources[ref.source] = ref.revision
			if ref.character != nil {
				sources[ref.source] = ref.character.ContentRevisionID
			}
		}
	}
	if len(characters) > 0 {
		for _, ref := range originalRefs {
			e.ReferenceInputs = append(e.ReferenceInputs, VersionInput{RevisionID: ref.revision, Role: ref.role})
		}
	}
	promptSnapshot := creativegraph.Canonical(struct {
		*NodePrompt
		ReferenceSources map[string]string      `json:"reference_sources"`
		Characters       []*GenerationCharacter `json:"characters,omitempty"`
		ReferenceInputs  []VersionInput         `json:"reference_inputs,omitempty"`
	}{p, sources, characters, e.ReferenceInputs})
	e.Characters = characters
	err = tx.Insert(ctx, "creative_node_executions", []string{"id", "canvas_id", "node_id", "action_key", "executor_version", "operation_id", "request_hash", "state", "deadline", "target_data_revision", "selected_version_id", "draft_revision", "prompt_snapshot", "read_set", "caller_kind", "publish_operation_id", "result_operation_id"}, e.ID, canvas.ID, n.ID, e.ActionKey, e.ExecutorVersion, operation, requestHash, e.State, deadline, int64(n.DataRevision), n.SelectedVersionID, int64(p.Revision), promptSnapshot, creativegraph.Canonical(reads), "photographer", e.PublishOperation, e.ResultOperation)
	if err != nil {
		return NodeExecution{}, err
	}
	// 内容锁按修订ID稳定排序；输出列表保持原顺序与重复条目。
	sorted := append([]generationPromptRef(nil), refs...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].revision < sorted[j].revision })
	for _, v := range sorted {
		if _, err = creativecontent.RequireGenerationReference(ctx, tx, v.revision); err != nil {
			return NodeExecution{}, v.explainReferenceError(err)
		}
	}
	for i, v := range refs {
		if err = tx.Insert(ctx, "creative_execution_refs", []string{"execution_id", "direction", "ordinal", "content_revision_id", "role"}, e.ID, "input", i, v.revision, v.role); err != nil {
			return NodeExecution{}, err
		}
	}
	retained := map[string]bool{}
	for _, c := range characters {
		if retained[c.ContentRevisionID] {
			continue
		}
		ordinal := len(refs) + len(retained)
		if err = tx.Insert(ctx, "creative_execution_refs", []string{"execution_id", "direction", "ordinal", "content_revision_id", "role"}, e.ID, "input", ordinal, c.ContentRevisionID, creativecontent.CharacterKind); err != nil {
			return NodeExecution{}, err
		}
		retained[c.ContentRevisionID] = true
	}
	if _, err = tx.Update(ctx, "creative_nodes", "active_execution_id=$2,latest_execution_id=$2,status_revision=status_revision+1", "id=$3", e.ID, n.ID); err != nil {
		return NodeExecution{}, err
	}
	return e, advanceCanvas(ctx, tx, canvas, false)
}
func sameParameters(a, b json.RawMessage, defaults map[string]json.RawMessage) bool {
	var av, bv map[string]any
	decode := func(raw json.RawMessage, dst any) error {
		d := json.NewDecoder(bytes.NewReader(raw))
		d.UseNumber()
		return d.Decode(dst)
	}
	if decode(a, &av) != nil || decode(b, &bv) != nil || av == nil || bv == nil {
		return false
	}
	for key, raw := range defaults {
		if _, ok := av[key]; !ok {
			var v any
			if decode(raw, &v) != nil {
				return false
			}
			av[key] = v
		}
	}
	return equalValue(creativegraph.Canonical(av), creativegraph.Canonical(bv))
}

// GuardGenerationInTx 在最终派发的请求锁之后复核当前资格与用途授权。
func GuardGenerationInTx(ctx context.Context, tx store.TxAccountScope, target ExecutionTarget) error {
	if err := tx.RequireCreativeCapability(ctx, "node_generate"); err != nil {
		return err
	}
	if err := tx.RequireCreativeCapability(ctx, "generation_apply"); err != nil {
		return err
	}
	canvas, err := lockCanvas(ctx, tx, target.CanvasID, false)
	if err != nil {
		return err
	}
	e, err := readExecution(ctx, tx, target)
	if err != nil {
		return err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return err
	}
	n, err := scanNode(tx.QueryRow(ctx, "creative_nodes", nodeColumns, "id=$2 AND canvas_id=$3", e.NodeID, e.CanvasID))
	if err != nil {
		return err
	}
	if canvas.Archived || !now.Before(e.Deadline) || e.ActionKey != GenerationAction || e.State != "queued" && e.State != "running" && e.State != "reconciling" || n.ActiveExecutionID == nil || *n.ActiveExecutionID != e.ID || n.DataRevision != e.TargetData {
		return ErrVersionConflict
	}
	// 上游节点之后改了不拦：请求用的是受理时锁定的参考修订，下面逐个复核仍可用。
	rows, err := tx.QueryPage(ctx, "creative_execution_refs", "content_revision_id", "execution_id=$2 AND direction='input' AND role<>'character'", []store.OrderBy{{Column: "content_revision_id"}}, 51, 0, e.ID)
	if err != nil {
		return err
	}
	var refs []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		refs = append(refs, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, id := range refs {
		if _, err = creativecontent.RequireGenerationReference(ctx, tx, id); err != nil {
			return err
		}
	}
	return nil
}

// RetainGenerationOutputInTx 是候选保留：即使执行被取消，已付费结果仍保留90天。
// 它不授予发布资格，也不改变节点内容。
func RetainGenerationOutputInTx(ctx context.Context, tx store.TxAccountScope, target ExecutionTarget, ordinal int, r creativecontent.Revision) error {
	e, err := readExecution(ctx, tx, target)
	if err != nil {
		return err
	}
	if e.ActionKey != GenerationAction || ordinal < 0 || ordinal > 63 {
		return creativeops.ErrValidation
	}
	var previous string
	err = tx.QueryRow(ctx, "creative_execution_refs", "content_revision_id", "execution_id=$2 AND direction='output' AND ordinal=$3", e.ID, ordinal).Scan(&previous)
	if err == nil {
		if previous != r.ID {
			return ErrVersionConflict
		}
		return nil
	}
	if err != store.ErrNoRows {
		return err
	}
	if err = tx.Insert(ctx, "creative_execution_refs", []string{"execution_id", "direction", "ordinal", "content_revision_id", "role"}, e.ID, "output", ordinal, r.ID, "result"); err != nil {
		return err
	}
	// 到期的执行也可接住迟到作品，新的保留窗口从交接时刻起算。
	if _, err = tx.Update(ctx, "creative_node_executions", "retained_until=GREATEST(retained_until,clock_timestamp()+interval '90 days')", "id=$2", e.ID); err != nil {
		return err
	}
	inputs, err := generationSourceIdentities(ctx, tx, e.ID)
	if err != nil {
		return err
	}
	return creativecontent.RetainDerivativeRights(ctx, tx, r.ID, inputs)
}

// StartGenerationInTx 在 worker 领到生成任务时把执行从排队切到生成中；其他状态不动。
func StartGenerationInTx(ctx context.Context, tx store.TxAccountScope, target ExecutionTarget) error {
	canvas, err := lockCanvas(ctx, tx, target.CanvasID, false)
	if err != nil {
		return err
	}
	e, err := readExecution(ctx, tx, target)
	if err != nil {
		return err
	}
	if e.ActionKey != GenerationAction {
		return creativeops.ErrValidation
	}
	if e.State != "queued" {
		return nil
	}
	if _, err = tx.Update(ctx, "creative_node_executions", "state='running'", "id=$2", e.ID); err != nil {
		return err
	}
	if _, err = tx.Update(ctx, "creative_nodes", "status_revision=status_revision+1", "id=$2 AND active_execution_id=$3", e.NodeID, e.ID); err != nil {
		return err
	}
	return advanceCanvas(ctx, tx, canvas, false)
}

// CompleteGenerationInTx 收尾生成执行。failed 且没有任何作品时执行记为失败，
// reason 写入节点状态的 error，取值见 GenerationFailure*。
func CompleteGenerationInTx(ctx context.Context, tx store.TxAccountScope, target ExecutionTarget, failed bool, reason string) error {
	canvas, err := lockCanvas(ctx, tx, target.CanvasID, false)
	if err != nil {
		return err
	}
	e, err := readExecution(ctx, tx, target)
	if err != nil {
		return err
	}
	if e.ActionKey != GenerationAction {
		return creativeops.ErrValidation
	}
	if e.State == "cancelled" || e.State == "succeeded" || e.State == "failed" {
		return nil
	}
	has, err := tx.Exists(ctx, "creative_execution_refs", "execution_id=$2 AND direction='output'", e.ID)
	if err != nil {
		return err
	}
	if !has {
		if failed {
			if reason == "" {
				reason = GenerationFailureGeneric
			}
			return finishExecution(ctx, tx, canvas, e, "failed", "discarded", reason)
		}
		return ErrVersionConflict
	}
	if _, err = tx.Update(ctx, "creative_node_executions", "state='succeeded',lease_until=NULL,next_step_at=NULL,error=$3", "id=$2", e.ID, map[bool]string{true: "partial_import", false: ""}[failed]); err != nil {
		return err
	}
	if _, err = tx.Update(ctx, "creative_nodes", "status_revision=status_revision+1", "id=$2 AND active_execution_id=$3", e.NodeID, e.ID); err != nil {
		return err
	}
	return advanceCanvas(ctx, tx, canvas, false)
}

// CancelUndispatchedGenerationInTx 收起一次没发给供应商就被终止的生成：执行置为
// cancelled / discarded，节点回到生成前。调用方必须已在同一事务里关闭网关请求；
// 已发出的生成不能取消（owner 2026-10-14），不走这里。
func CancelUndispatchedGenerationInTx(ctx context.Context, tx store.TxAccountScope, target ExecutionTarget) error {
	canvas, err := lockCanvas(ctx, tx, target.CanvasID, false)
	if err != nil {
		return err
	}
	e, err := readExecution(ctx, tx, target)
	if err != nil {
		return err
	}
	if e.ActionKey != GenerationAction {
		return creativeops.ErrValidation
	}
	if e.ApplyState != "pending" || e.State != "queued" && e.State != "running" {
		return nil
	}
	return finishExecution(ctx, tx, canvas, e, "cancelled", "discarded", "")
}

// LockGenerationHandoffInTx 在内容写入前固定业务锁顺序，取消不阻止候选保留。
func LockGenerationHandoffInTx(ctx context.Context, tx store.TxAccountScope, target ExecutionTarget) error {
	if _, err := lockCanvas(ctx, tx, target.CanvasID, false); err != nil {
		return err
	}
	e, err := readExecution(ctx, tx, target)
	if err != nil {
		return err
	}
	if e.ActionKey != GenerationAction {
		return creativeops.ErrValidation
	}
	return nil
}

// 保留衍生权利只读来源身份，不把撤销后的授权当作继续发布资格。
func generationSourceIdentities(ctx context.Context, tx store.TxAccountScope, id string) ([]creativecontent.Revision, error) {
	rows, err := tx.QueryPage(ctx, "creative_execution_refs", "content_revision_id", "execution_id=$2 AND direction='input' AND role<>'character'", []store.OrderBy{{Column: "content_revision_id"}}, 51, 0, id)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	var sources []creativecontent.Revision
	for _, id := range ids {
		r := creativecontent.Revision{ID: id}
		if err = tx.QueryRow(ctx, "creative_content_revisions", "rights_declaration_id", "id=$2", id).Scan(&r.DeclarationID); err != nil {
			return nil, err
		}
		sources = append(sources, r)
	}
	return sources, nil
}
