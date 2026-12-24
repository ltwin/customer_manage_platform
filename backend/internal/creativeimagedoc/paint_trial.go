package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const trialTable = "creative_image_paint_trials"
const trialRun = "job_id IN (SELECT id FROM creative_image_jobs WHERE account_id=$1 AND run_id=$2)"

// Trial data lives only as long as the originating run. Never extend
// the authority of a selection or revive an expired choice.
func HoldTrialsForChoiceInTx(ctx context.Context, tx store.TxAccountScope, run string, deadline time.Time) error {
	_, err := tx.Update(ctx, trialTable, "expires_at=$3", trialRun+" AND expires_at>clock_timestamp()", run, deadline)
	return err
}

type trialPlan struct {
	Version int             `json:"version"`
	Frozen  frozenPage      `json:"frozen"`
	Input   json.RawMessage `json:"input"`
}

func trialFlag(kind string, raw json.RawMessage, env BrushEnvironment) (bool, error) {
	var opts map[string]json.RawMessage
	if json.Unmarshal(raw, &opts) != nil {
		return false, creativeops.ErrValidation
	}
	if string(opts["trial"]) == "true" && string(opts["run_in_background"]) == "true" {
		return false, creativeops.Explain(creativeops.ErrValidation, "试画只在本轮可用，请移除 run_in_background 或设为 false。未提交任务。")
	}
	flag, ok := opts["trial"]
	if !ok {
		return false, nil
	}
	if env != StudioBrush || kind != "edit_image_doc" && kind != "paint_image" || string(flag) != "true" && string(flag) != "false" {
		return false, creativeops.ErrValidation
	}
	return string(flag) == "true", nil
}

// Even a simple round trial must go to a page that understands the
// temporary operation. Do not create the new layer before the first pen.
func (j *pageJob) prepareTrial() error {
	if j.Brush != StudioBrush {
		return creativeops.ErrValidation
	}
	if j.Kind == "paint_image" {
		return nil
	}
	var input pageEditInput
	if j.Kind != "edit_image_doc" || json.Unmarshal(j.Input, &input) != nil || input.Repaint != nil {
		return creativeops.ErrValidation
	}
	drawn := false
	for i, raw := range input.Operations {
		var o struct{ Op string }
		if json.Unmarshal(raw, &o) != nil {
			return creativeops.ErrValidation
		}
		switch o.Op {
		case "brush", "erase":
			drawn = true
		case "set_context", "select", "load_mask":
		case "add_layers":
			if i != 0 {
				return invalidPageOp(i)
			}
		default:
			return creativeops.Explain(creativeops.ErrValidation, "第 %d 项不能试画，请将画擦和需要的上下文单独提交。没有写入。", i+1)
		}
	}
	if !drawn {
		return creativeops.Explain(creativeops.ErrValidation, "试画需要实际的画笔或橡皮操作，未创建图层")
	}
	reads, err := input.reads()
	if err != nil {
		return err
	}
	for _, unit := range reads {
		if !slices.Contains(j.Touched, unit) {
			j.Touched = append(j.Touched, unit)
		}
	}
	input.BrushFeatures = StudioBrush.features()
	j.BrushFeatures = input.BrushFeatures
	data, err := json.Marshal(input)
	j.Input = data
	return err
}

// Build a candidate on its original basis. Both paths use the same
// operation checks and layer placement as the real write.
func (j *pageJob) trialPicture(ctx context.Context, tx store.TxAccountScope, result json.RawMessage) (DocumentState, []string, error) {
	d, err := decodeState(j.Base.Content.Payload)
	if err != nil {
		return d, nil, err
	}
	if j.Kind == "paint_image" {
		var in paintInput
		if json.Unmarshal(j.Input, &in) != nil || !in.supported() {
			return d, nil, creativeops.ErrValidation
		}
		layers, err := paintResult(result, in.Layer)
		if err != nil {
			return d, nil, err
		}
		prior, err := adjustmentBases(d.Layers)
		if err != nil {
			return d, nil, err
		}
		ids, err := in.paint(ctx, tx, j.PageRequest, &d, layers, false)
		if err != nil {
			return d, nil, err
		}
		return d, ids, d.validateTransition(prior)
	}
	var in pageEditInput
	var r pageEditResult
	if j.Kind != "edit_image_doc" || json.Unmarshal(j.Input, &in) != nil || decodeFields(result, &r) != nil {
		return d, nil, creativeops.ErrValidation
	}
	b, err := r.compile(ctx, tx, j.PageRequest, j.PagePlan, in)
	if err != nil {
		return d, nil, err
	}
	if len(b.Ops) == 0 {
		return d, nil, creativeops.Explain(creativeops.ErrValidation, "这次试画没有改变像素")
	}
	next, _, _, err := runOps(ctx, j.Base, b.Ops)
	return next, b.LayerIDs, err
}

func (j *pageJob) stageTrial(ctx context.Context, tx store.TxAccountScope, result json.RawMessage) (any, error) {
	if j.Brush != StudioBrush || j.ApprovalID != "" {
		return nil, creativeops.ErrValidation
	}
	d, ids, err := j.trialPicture(ctx, tx, result)
	if err != nil {
		return nil, err
	}
	var until time.Time
	if err = tx.QueryRow(ctx, "creative_agent_runs", "deadline_at",
		"id=$2 AND finished_at IS NULL AND cancel_requested_at IS NULL AND deadline_at>clock_timestamp()", j.RunID).Scan(&until); err != nil {
		if errors.Is(err, store.ErrNoRows) {
			return nil, ErrResolutionStale
		}
		return nil, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return nil, err
	}
	if !now.Before(until) {
		return nil, ErrResolutionStale
	}
	if limit := now.Add(30 * time.Minute); until.After(limit) {
		until = limit
	}
	id := "trial_" + uuid.NewString()
	plan := trialPlan{Version: 1, Frozen: j.frozenPage, Input: j.Input}
	if err = tx.Insert(ctx, trialTable, []string{"id", "job_id", "plan", "result", "expires_at"}, id, j.ID, plan, result, until); err != nil {
		return nil, err
	}
	if err = holdTrialRoots(ctx, tx, id, d, ids, j.Selection); err != nil {
		return nil, err
	}
	if _, err = FinishRunStepInTx(ctx, tx, j.RunStep, nil); err != nil {
		return nil, err
	}
	return map[string]any{"document_id": j.DocumentID, "base_revision": decimal(j.Revision), "trial_id": id, "target_layer_ids": j.existingTrialTargets()}, nil
}

func holdTrialRoots(ctx context.Context, tx store.TxAccountScope, id string, d DocumentState, ids []string, selection *AgentSelection) error {
	var faces []manifestFace
	for _, layer := range d.Layers {
		if slices.Contains(ids, layer.ID) {
			faces = append(faces, layer.manifestFaces()...)
		}
	}
	if selection != nil && selection.Usage == "limited" && selection.ManifestID != "" {
		faces = append(faces, manifestFace{root: selection.ManifestID, format: "r8"})
	}
	held := map[string]Manifest{}
	var rows [][]any
	count := 0
	for _, f := range faces {
		m, ok := held[f.root]
		if !ok {
			var err error
			if m, err = readManifest(ctx, tx, f.root); err != nil {
				return err
			}
			if err = checkSlots(ctx, tx, m); err != nil {
				return err
			}
			held[f.root] = m
			rows = append(rows, []any{id, f.root})
		}
		if m.Format != f.format || f.bounds != nil && m.Bounds != *f.bounds {
			return creativeops.ErrValidation
		}
		count += len(m.Tiles)
		if count > 40960 {
			return creativedocument.ErrSizeLimit
		}
	}
	if len(rows) == 0 {
		return nil
	}
	return tx.InsertRows(ctx, "creative_image_paint_trial_manifests", []string{"trial_id", "manifest_id"}, rows)
}

// Caller holds the run and document locks, in that order. A trial ID alone
// is never sufficient, and a receipt for a deleted trial cannot restore it.
func lockTrial(ctx context.Context, tx store.TxAccountScope, s RunStep, id string) (pageJob, error) {
	var j pageJob
	var plan []byte
	if err := tx.RequireCreativeMediaRead(ctx); err != nil {
		return j, err
	}
	err := tx.QueryRowForUpdate(ctx, trialTable, "job_id,plan,result", `id=$2 AND expires_at>clock_timestamp()
  AND job_id IN (SELECT j.id FROM creative_image_jobs j JOIN creative_agent_runs r
   ON (r.account_id,r.id)=(j.account_id,j.run_id)
   JOIN creative_nodes n ON (n.account_id,n.id,n.canvas_id,n.document_id)=(j.account_id,j.node_id,j.canvas_id,j.document_id)
   WHERE j.account_id=$1 AND j.document_id=$3 AND j.run_id=$4 AND j.state='succeeded'
   AND j.kind IN ('edit_image_doc','paint_image') AND j.result->>'trial_id'=$2
   AND r.finished_at IS NULL AND r.cancel_requested_at IS NULL AND r.deadline_at>clock_timestamp())`, id, s.DocumentID, s.RunID).Scan(&j.ID, &plan, &j.Result)
	if errors.Is(err, store.ErrNoRows) {
		return j, creativeops.Explain(creativeops.ErrValidation, "试画已过期、已处理或不属于本次运行。当前作品未改动，请先核对原回执。")
	}
	if err != nil {
		return j, err
	}
	j.JobID, j.RunID, j.DocumentID = j.ID, s.RunID, s.DocumentID
	var fp []byte
	if err = tx.QueryRow(ctx, imageJobs, "tool_step_id,kind,canvas_id,node_id,revision,expected", "id=$2", j.ID).Scan(&j.StepID, &j.Kind, &j.CanvasID, &j.NodeID, &j.Revision, &fp); err != nil {
		return j, err
	}
	var data trialPlan
	var digestOnly frozenPage
	if decodeFields(plan, &data) != nil || data.Version != 1 || !data.Frozen.Trial || json.Unmarshal(fp, &digestOnly) != nil || data.Frozen.Arguments == "" || digestOnly.Arguments != data.Frozen.Arguments {
		return j, ErrResolutionStale
	}
	j.frozenPage, j.Input = data.Frozen, data.Input
	if j.checkBrushFeatures() != nil || j.Brush != StudioBrush {
		return j, ErrResolutionStale
	}
	j.Base, err = creativedocument.ReadAtInTx(ctx, tx, j.DocumentID, TypeKey, j.Revision)
	if err != nil {
		return j, err
	}
	// Refresh only a live candidate. The media GC cannot take a locked row.
	n, err := tx.Update(ctx, trialTable, `expires_at=GREATEST(expires_at,LEAST(clock_timestamp()+interval '30 minutes',
   (SELECT deadline_at FROM creative_agent_runs WHERE account_id=$1 AND id=$3)))`, "id=$2 AND expires_at>clock_timestamp()", id, s.RunID)
	if err == nil && n != 1 {
		return j, ErrResolutionStale
	}
	return j, err
}

func (j *pageJob) prepareDelivery(ctx context.Context, tx store.TxAccountScope) (PagePlan, error) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(j.Raw, &fields) != nil {
		return PagePlan{}, creativeops.ErrValidation
	}
	if fields["trial_id"] == nil && fields["backdrop"] == nil {
		return preparePageDelivery(ctx, tx, j.PageRequest)
	}
	var id string
	backdrop := "composite"
	if j.Kind != "inspect_image" || j.Brush != StudioBrush || json.Unmarshal(fields["trial_id"], &id) != nil || id == "" ||
		(fields["backdrop"] != nil && json.Unmarshal(fields["backdrop"], &backdrop) != nil) ||
		(backdrop != "composite" && backdrop != "light" && backdrop != "dark") {
		return PagePlan{}, creativeops.ErrValidation
	}
	source, err := lockTrial(ctx, tx, j.RunStep, id)
	if err != nil {
		return PagePlan{}, err
	}
	// based_on_revision is the current read. The job, the upload and the
	// resulting observation must all refer to the older, immutable basis.
	j.Base, j.Revision = source.Base, source.Revision
	delete(fields, "trial_id")
	delete(fields, "backdrop")
	fields["based_on_revision"], _ = json.Marshal(decimal(j.Revision))
	if j.Raw, err = json.Marshal(fields); err != nil {
		return PagePlan{}, err
	}
	plan, err := preparePageDelivery(ctx, tx, j.PageRequest)
	if err != nil {
		return PagePlan{}, err
	}
	var in deliveryInput
	if json.Unmarshal(plan.Input, &in) != nil || in.View != "composite" {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "试画仅支持 view=composite，检查底可选 light 或 dark")
	}
	d, ids, err := source.trialPicture(ctx, tx, source.Result)
	if err != nil {
		return PagePlan{}, err
	}
	for _, l := range d.Layers {
		if !slices.Contains(ids, l.ID) {
			continue
		}
		// The host reconstructs the original hierarchy before isolating
		// the group. An adjustment has no standalone colour to display.
		if backdrop != "composite" && l.Kind == "adjustment" {
			return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "调整层蒙版需要下方画面，请用 backdrop=composite 原位检查试画")
		}
		in.TrialLayers = append(in.TrialLayers, l)
	}
	if len(in.TrialLayers) == 0 {
		return PagePlan{}, creativeops.ErrValidation
	}
	in.TrialID, in.Backdrop = id, backdrop
	plan.BrushFeatures = StudioBrush.features()
	in.BrushFeatures = plan.BrushFeatures
	plan.Input, err = json.Marshal(in)
	return plan, err
}

func (in AgentEdit) decideTrial(ctx context.Context, tx store.TxAccountScope, s RunStep, cur creativedocument.Current, scope agentScope) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	var choice struct {
		Op string `json:"op"`
		ID string `json:"trial_id"`
	}
	var fields map[string]any
	if decodeFields(in.Operations[0], &choice) != nil || choice.ID == "" || json.Unmarshal(in.Operations[0], &fields) != nil || !validAgentFields(fields, choice.Op) {
		return out, creativeops.ErrValidation
	}
	j, err := lockTrial(ctx, tx, s, choice.ID)
	if err != nil {
		return out, err
	}
	if choice.Op == "discard_trial" {
		out.Discarded, out.TrialID = true, choice.ID
		return out, j.consumeTrial(ctx, tx, choice.ID)
	}
	if err = j.recheckTrial(ctx, tx, cur, scope); err != nil {
		return out, err
	}
	if j.TrialEditor != "" {
		return out, ErrAgentPageRequired
	}
	if j.Approval != "" {
		if int64(in.Revision) != cur.Revision {
			return out, ErrResolutionStale
		}
		if in.ResolutionID == "" {
			b := agentBatch{Touched: j.Touched, LayerIDs: j.Targets}
			plan := &EditPlanSummary{ID: "res_edit_" + uuid.NewString(), At: decimal(cur.Revision), State: "open", Targets: j.Targets, Operations: []string{j.Approval}}
			return parkEditSummary(ctx, tx, s, in, b, cur, plan)
		}
		if err = consumeEditPlan(ctx, tx, s, in); err != nil {
			return out, err
		}
	}
	out, err = j.commitTrial(ctx, tx, s, cur)
	if err != nil {
		return out, err
	}
	return out, j.consumeTrial(ctx, tx, choice.ID)
}

func (j *pageJob) consumeTrial(ctx context.Context, tx store.TxAccountScope, id string) error {
	n, err := tx.Delete(ctx, trialTable, "id=$2 AND job_id=$3", id, j.ID)
	if err == nil && n != 1 {
		err = ErrResolutionStale
	}
	return err
}

func (j *pageJob) recheckTrial(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, scope agentScope) error {
	if err := j.readSelection(ctx, tx); err != nil {
		return err
	}
	// A trial is an exact replacement, never a forward merge. Even a
	// concurrent append changes the insertion point of a new layer group.
	units, events, err := (agentBatch{Touched: j.Touched}).conflicts(ctx, tx, j.Base, cur, j.Sequence)
	if err != nil {
		return err
	}
	if len(units) > 0 {
		return &ImageConflict{conflictResult(j.DocumentID, j.Revision, cur.Revision, units, events)}
	}
	for _, unit := range j.Touched {
		prefix, rest, ok := strings.Cut(unit, ":")
		if !ok || prefix != "layer" {
			continue
		}
		id, _, _ := strings.Cut(rest, ":")
		if j.Base.UnitRevs["layer:"+id] != 0 && !scope.layers[id] {
			return creativeops.Explain(creativeops.ErrValidation, "请先用 read_image_doc 读取试画所用图层 %s 的详情", id)
		}
	}
	return nil
}

func (j *pageJob) commitTrial(ctx context.Context, tx store.TxAccountScope, s RunStep, cur creativedocument.Current) (AgentEditResult, error) {
	var out AgentEditResult
	if j.Kind == "paint_image" {
		var input paintInput
		if json.Unmarshal(j.Input, &input) != nil || !input.supported() {
			return out, ErrResolutionStale
		}
		return input.commitPaint(ctx, tx, j.PageRequest, j.PagePlan, cur, j.Result, s)
	}
	var input pageEditInput
	var result pageEditResult
	if json.Unmarshal(j.Input, &input) != nil || decodeFields(j.Result, &result) != nil {
		return out, ErrResolutionStale
	}
	b, err := result.compile(ctx, tx, j.PageRequest, j.PagePlan, input)
	if err != nil {
		return out, err
	}
	if len(b.Ops) == 0 {
		return out, ErrResolutionStale
	}
	reads, err := input.reads()
	if err != nil {
		return out, err
	}
	return b.commit(context.WithValue(ctx, pageReadsKey{}, reads), tx, s, j.Base)
}

func (j *pageJob) existingTrialTargets() []string {
	targets := []string{}
	for _, unit := range j.Touched {
		if rest, ok := strings.CutPrefix(unit, "layer:"); ok {
			id, _, _ := strings.Cut(rest, ":")
			if j.Base.UnitRevs["layer:"+id] != 0 && !slices.Contains(targets, id) {
				targets = append(targets, id)
			}
		}
	}
	return targets
}

// The document-preferred page that actually handled the trial knows whether
// it still has queued pens. This follow-up job carries no code or pixels.
func (j *pageJob) prepareEditOrDecision(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current) (PagePlan, error) {
	var in AgentEdit
	if j.Kind != "edit_image_doc" || j.Trial || j.Brush != StudioBrush || creativeops.Decode(j.Raw, &in) != nil || singleOperation(in) != "apply_trial" {
		return preparePageEdit(ctx, tx, j.PageRequest)
	}
	var decision struct {
		Op string `json:"op"`
		ID string `json:"trial_id"`
	}
	if decodeFields(in.Operations[0], &decision) != nil || decision.ID == "" || in.LimitToSelection || in.DocumentID != j.DocumentID || int64(in.Revision) != j.Revision {
		return PagePlan{}, creativeops.ErrValidation
	}
	source, err := lockTrial(ctx, tx, j.RunStep, decision.ID)
	if err != nil {
		return PagePlan{}, err
	}
	if source.TrialEditor == "" {
		return PagePlan{}, ErrResolutionStale
	}
	if err = source.recheckTrial(ctx, tx, cur, j.Scope); err != nil {
		return PagePlan{}, err
	}
	j.Decision, j.TrialGate = decision.ID, source.TrialEditor
	plan := source.PagePlan
	plan.BrushFeatures = StudioBrush.features()
	ready := map[string]any{"trial_ready": decision.ID, "targets": source.existingTrialTargets(), "brush_features": plan.BrushFeatures}
	if tab, ok := strings.CutPrefix(source.TrialEditor, "tab:"); ok {
		ready["trial_editor"] = tab
	}
	plan.Input, err = json.Marshal(ready)
	return plan, err
}

func (j *pageJob) finishTrialDecision(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, result json.RawMessage) (any, error) {
	var signal struct {
		Ready string `json:"trial_ready"`
	}
	if decodeFields(result, &signal) != nil || signal.Ready != j.Decision || j.Kind != "edit_image_doc" || j.TrialGate == "" {
		return nil, creativeops.ErrValidation
	}
	source, err := lockTrial(ctx, tx, j.RunStep, j.Decision)
	if err != nil {
		return nil, err
	}
	if source.TrialEditor != j.TrialGate || source.Approval != j.Approval || (source.Approval != "") != (j.ApprovalID != "") {
		return nil, ErrResolutionStale
	}
	scope, err := priorImageRead(ctx, tx, j.RunStep, j.Revision)
	if err != nil {
		return nil, err
	}
	if err = source.recheckTrial(ctx, tx, cur, scope); err != nil {
		return nil, err
	}
	if _, err = j.prepareWrite(ctx, tx, cur, result, nil); err != nil {
		return nil, err
	}
	out, err := source.commitTrial(ctx, tx, j.RunStep, cur)
	if err != nil {
		return nil, err
	}
	return out, source.consumeTrial(ctx, tx, j.Decision)
}
