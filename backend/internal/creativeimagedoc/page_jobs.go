package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const imageJobs = "creative_image_jobs"
const fineBrushFeature = "fine-v1"
const studioBrushFeature = "studio-v1"
const contourFeature = "contour-v1"

// BrushEnvironment is frozen by the tool registry at admission and by
// the actual page plan on completion. It is not a client-supplied setting.
type BrushEnvironment uint8

const (
	LegacyBrush BrushEnvironment = iota
	FineBrush
	StudioBrush
	ContourBrush
)

func (e BrushEnvironment) features() []string {
	switch e {
	case FineBrush:
		return []string{fineBrushFeature}
	case ContourBrush:
		return []string{fineBrushFeature, studioBrushFeature, contourFeature}
	case StudioBrush:
		return []string{fineBrushFeature, studioBrushFeature}
	default:
		return nil
	}
}

func brushEnvironment(features []string) (BrushEnvironment, bool) {
	switch len(features) {
	case 0:
		return LegacyBrush, true
	case 1:
		return FineBrush, features[0] == fineBrushFeature
	case 3:
		return ContourBrush, slices.Contains(features, fineBrushFeature) && slices.Contains(features, studioBrushFeature) && slices.Contains(features, contourFeature)
	case 2:
		return StudioBrush, slices.Contains(features, fineBrushFeature) && slices.Contains(features, studioBrushFeature)
	default:
		return LegacyBrush, false
	}
}

type PageRequest struct {
	RunStep
	Kind, JobID, CanvasID, NodeID string
	Generation                    int64
	Raw                           json.RawMessage
	Base                          creativedocument.Current
	Scope                         agentScope
	Selection                     *AgentSelection
	sharedLayout                  *paintLayout
	Brush                         BrushEnvironment
}

type PagePlan struct {
	SamplesOnly         bool            `json:"samples_only,omitempty"`
	BrushFeatures       []string        `json:"brush_features,omitempty"`
	RequiresPositioning bool            `json:",omitempty"`
	Input               json.RawMessage `json:"-"`
	Touched, Targets    []string
	Approval            string
}

type frozenPage struct {
	TrialEditor string `json:"trial_editor,omitempty"`
	TrialGate   string `json:"trial_gate,omitempty"`
	Decision    string `json:"trial_choice,omitempty"`
	Trial       bool   `json:"trial,omitempty"`
	PagePlan
	Sequence        int64
	SelectionDigest string `json:",omitempty"`
	Arguments       string
	ApprovalID      string
}
type PageReceipt struct {
	ID     string          `json:"id"`
	State  string          `json:"state"`
	Result json.RawMessage `json:"result"`
}
type pageJob struct {
	PageRequest
	frozenPage
	PageReceipt
	Revision int64
	Hash     []byte
}

func argumentsDigest(raw json.RawMessage) (string, error) {
	// The step journal is JSONB. Normalize numeric spellings the
	// same way at dispatch and on recovery (for example 1e2 and 100).
	var args map[string]any
	if err := creativeops.Decode(raw, &args); err != nil {
		return "", err
	}
	return digest(args), nil
}

// Keep the wait mode in the step fingerprint but never pass transport
// options to the renderer or operation decoders.
func renderingArgs(kind string, raw json.RawMessage) (json.RawMessage, error) {
	var args map[string]any
	if creativeops.Decode(raw, &args) != nil {
		return nil, creativeops.ErrValidation
	}
	if mode, ok := args["run_in_background"]; ok {
		if _, valid := mode.(bool); !valid || (kind != "paint_image" && kind != "transform_image_layer" && kind != "export_image") {
			return nil, creativeops.ErrValidation
		}
		delete(args, "run_in_background")
	} else if kind != "paint_image" && kind != "edit_image_doc" {
		return raw, nil
	}
	delete(args, "trial")
	if err := expandImageFields(kind, args); err != nil {
		return nil, err
	}
	return json.Marshal(args)
}

// A replay consults the immutable step before planning or generating new IDs.
func EnqueuePageInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, kind string, raw json.RawMessage, brush BrushEnvironment) (PageReceipt, error) {
	// Contour only changes program strokes. Direct edits and trial commands
	// retain their existing contract. Repaint uses the source's frozen features.
	if brush == ContourBrush && kind != "paint_image" {
		brush = StudioBrush
	}
	if brush > ContourBrush {
		return PageReceipt{}, creativeops.ErrValidation
	}
	var j pageJob
	fp, err := argumentsDigest(raw)
	if err != nil {
		return PageReceipt{}, err
	}
	var expected []byte
	err = tx.QueryRow(ctx, imageJobs, "id,state,result,expected", "tool_step_id=$2 AND run_id=$3 AND kind=$4 AND document_id=$5", s.StepID, s.RunID, kind, s.DocumentID).Scan(&j.ID, &j.State, &j.Result, &expected)
	if err == nil {
		if json.Unmarshal(expected, &j.frozenPage) != nil || j.Arguments != fp {
			return PageReceipt{}, creativeops.ErrConflict
		}
		return j.PageReceipt, nil
	}
	if !errors.Is(err, store.ErrNoRows) {
		return PageReceipt{}, err
	}
	var args struct {
		Revision   creativeops.Revision `json:"based_on_revision"`
		Operations []json.RawMessage    `json:"operations"`
	}
	if json.Unmarshal(raw, &args) != nil || args.Revision < 1 {
		return PageReceipt{}, creativeops.ErrValidation
	}
	j.Trial, err = trialFlag(kind, raw, brush)
	if err != nil {
		return PageReceipt{}, err
	}
	raw, err = renderingArgs(kind, raw)
	if err != nil {
		return PageReceipt{}, err
	}
	j.PageRequest = PageRequest{Brush: brush, RunStep: s, Kind: kind, JobID: "cijob_" + uuid.NewString(), Raw: raw}
	j.Arguments = fp
	j.Revision = int64(args.Revision)
	// Skip fetching a tool selection for a standalone observation. The
	// compiler derives the persisted flag again from the validated slots.
	j.SamplesOnly = kind == "edit_image_doc" && !j.Trial && samplesOnly(args.Operations)
	project, err := j.prepare(ctx, tx)
	if err != nil {
		return PageReceipt{}, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return PageReceipt{}, err
	}
	until := now.Add(10 * time.Minute)
	// Waiting for an explicit destructive edit approval keeps the normal
	// decision window. Only shorten a stand-alone editor readiness probe.
	if j.Decision != "" && j.Approval == "" {
		until = now.Add(45 * time.Second)
	}
	j.SelectionDigest = digest(j.effectiveSelection(j.Selection))
	if j.Kind == selectionTool {
		until = now.Add(90 * time.Second)
	}
	if !j.readOnly() {
		if err = StartRunStepInTx(ctx, tx, s, j.Touched); err != nil {
			return PageReceipt{}, err
		}
	}
	if j.Approval != "" && !j.Trial {
		if err = j.requestApproval(ctx, tx, until); err != nil {
			return PageReceipt{}, err
		}
	}
	err = tx.Insert(ctx, imageJobs, []string{"id", "project_id", "canvas_id", "node_id", "document_id", "run_id", "tool_step_id", "kind", "revision", "expected", "input", "deadline_at"},
		j.JobID, project, j.CanvasID, j.NodeID, s.DocumentID, s.RunID, s.StepID, kind, j.Revision, j.frozenPage, j.Input, until)
	if err != nil {
		return PageReceipt{}, err
	}
	return PageReceipt{ID: j.JobID, State: "queued"}, tx.NotifyImageWork(ctx)
}

func (j *pageJob) prepare(ctx context.Context, tx store.TxAccountScope) (string, error) {
	var err error
	j.Scope, err = priorImageRead(ctx, tx, j.RunStep, j.Revision)
	if err != nil {
		return "", err
	}
	j.CanvasID, j.NodeID, err = runNode(ctx, tx, j.DocumentID, j.RunID)
	if err != nil {
		return "", err
	}
	project, err := creativecanvas.LockImageDocumentNodeInTx(ctx, tx, j.CanvasID, j.NodeID, j.DocumentID, j.Revision)
	if err != nil {
		return "", err
	}
	cur, err := j.load(ctx, tx)
	if err != nil {
		return "", err
	}
	switch j.Kind {
	case selectionTool:
		if !samePicture(cur, j.Revision) {
			return "", ErrResolutionStale
		}
		j.PagePlan, err = prepareSelection(ctx, tx, j.PageRequest)
	case "paint_image":
		if err = j.loadLayout(ctx, tx); err == nil {
			j.PagePlan, err = preparePaint(j.PageRequest)
		}
	case "edit_image_doc", "transform_image_layer":
		j.PagePlan, err = j.prepareEditOrDecision(ctx, tx, cur)
	case "inspect_image", "export_image":
		j.PagePlan, err = j.prepareDelivery(ctx, tx)
	default:
		return "", creativeops.ErrValidation
	}
	if err != nil {
		return "", err
	}
	if j.Trial {
		if err = j.prepareTrial(); err != nil {
			return "", err
		}
	}
	if err = j.checkBrushFeatures(); err != nil {
		return "", err
	}
	if len(j.Touched) == 0 {
		j.Touched = []string{"canvas"}
	}
	j.Sequence = j.Scope.start(j.Touched)
	if j.Approval != "" && cur.Revision != j.Revision {
		return "", ErrResolutionStale
	}
	if j.readOnly() {
		return project, nil
	}
	if err = RejectConflictBypassInTx(ctx, tx, j.RunStep); err != nil {
		return "", err
	}
	if _, err = authorizedIntent(ctx, tx, j.RunStep, intentRange(j.Selection), nil); err != nil {
		return "", err
	}
	conflict, err := j.conflicts(ctx, tx, cur)
	if err == nil && conflict != nil && !j.canMerge(conflict.Units) {
		err = conflict
	}
	return project, err
}

// The page may not select an interpreter on completion. Cross-check both
// server-owned records before dispatch, verification and adoption.
func (j *pageJob) checkBrushFeatures() error {
	if j.Kind != "paint_image" && j.Kind != "edit_image_doc" {
		return nil
	}
	var input struct {
		BrushFeatures []string `json:"brush_features"`
		SamplesOnly   bool     `json:"samples_only"`
	}
	env, ok := brushEnvironment(j.BrushFeatures)
	if !ok || json.Unmarshal(j.Input, &input) != nil {
		return creativeops.ErrValidation
	}
	fromInput, ok := brushEnvironment(input.BrushFeatures)
	if !ok || env != fromInput || input.SamplesOnly != j.SamplesOnly ||
		j.SamplesOnly && (j.Kind != "edit_image_doc" || j.Trial || j.Decision != "") {
		return creativeops.ErrValidation
	}
	j.Brush = env
	return nil
}

func (j *pageJob) load(ctx context.Context, tx store.TxAccountScope) (creativedocument.Current, error) {
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, j.DocumentID, TypeKey)
	if err != nil {
		return cur, err
	}
	j.Base = cur
	if j.Revision != cur.Revision {
		j.Base, err = creativedocument.ReadAtInTx(ctx, tx, j.DocumentID, TypeKey, j.Revision)
		if err != nil {
			return cur, err
		}
	}
	err = j.readSelection(ctx, tx)
	return cur, err
}

// A passive I5 reference is only an editing input if this trial actually
// loads it. The ready job is checked against its source again on commit.
func (j *pageJob) effectiveSelection(s *AgentSelection) *AgentSelection {
	if s == nil || !s.passive || (!j.Trial && j.Decision == "") {
		return s
	}
	if j.Kind == "edit_image_doc" && j.Trial {
		var input pageEditInput
		if json.Unmarshal(j.Input, &input) != nil || selectsShared(input.History) || selectsShared(input.Operations) {
			return s
		}
	}
	return nil
}

func (j *pageJob) readSelection(ctx context.Context, tx store.TxAccountScope) error {
	if j.SamplesOnly {
		return nil
	}
	selection, err := AgentSelectionInTx(ctx, tx, j.RunID)
	if err != nil {
		return err
	}
	if j.SelectionDigest != "" && j.SelectionDigest != digest(j.effectiveSelection(selection)) {
		return ErrResolutionStale
	}
	j.Selection = selection
	return nil
}

func (j *pageJob) requestApproval(ctx context.Context, tx store.TxAccountScope, until time.Time) error {
	j.ApprovalID = "res_edit_" + uuid.NewString()
	seq, err := tx.ImageEventHead(ctx, j.DocumentID)
	if err != nil {
		return err
	}
	targets := append([]string{}, j.Targets...)
	if len(targets) == 0 {
		targets = []string{"整个画幅"}
	}
	plan := EditPlanSummary{ID: j.ApprovalID, At: decimal(j.Revision), Run: j.RunID, State: "open", Targets: targets, Operations: []string{j.Approval}}
	return tx.Insert(ctx, "creative_image_edit_plans", []string{"id", "document_id", "revision", "event_seq", "run_id", "step_id", "digest", "targets", "summary", "expires_at", "state"},
		plan.ID, j.DocumentID, j.Revision, seq, j.RunID, j.StepID, j.Arguments, targets, plan, until, "open")
}
func (j *pageJob) consume(ctx context.Context, tx store.TxAccountScope) error {
	if j.ApprovalID == "" {
		return nil
	}
	seq, err := tx.ImageEventHead(ctx, j.DocumentID)
	if err != nil {
		return err
	}
	n, err := tx.Update(ctx, "creative_image_edit_plans", "state='applied'", `id=$2 AND document_id=$3 AND revision=$4 AND event_seq=$5 AND run_id=$6 AND step_id=$7 AND digest=$8 AND state='delegated' AND expires_at>clock_timestamp()`,
		j.ApprovalID, j.DocumentID, j.Revision, seq, j.RunID, j.StepID, j.Arguments)
	if err == nil && n != 1 {
		return ErrResolutionStale
	}
	return err
}
