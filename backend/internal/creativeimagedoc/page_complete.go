package creativeimagedoc

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type PaintUsage struct {
	Used  int64 `json:"used"`
	Limit int64 `json:"limit"`
}

type PageFailure struct {
	Usage   *PaintUsage `json:"usage,omitempty"`
	Code    string      `json:"code"`
	Field   string      `json:"field,omitempty"`
	Message string      `json:"message"`
}
type PageCompletion struct {
	BrushHints   []BrushHint `json:"brush_hints,omitempty"`
	BrushPartial bool        `json:"brush_partial,omitempty"`
	PageLease
	Result json.RawMessage `json:"result,omitempty"`
	Error  *PageFailure    `json:"error,omitempty"`
}

func (c *PageCompletion) UnmarshalJSON(raw []byte) error {
	type fields PageCompletion
	return decodeFields(raw, (*fields)(c))
}
func (c PageCompletion) fingerprint(id string) ([]byte, error) {
	if !c.valid() || !c.validHints() || (c.Error == nil) == (c.Result == nil) {
		return nil, creativeops.ErrValidation
	}
	var candidate map[string]json.RawMessage
	if c.Error != nil {
		if len(c.Error.Field) > 96 || c.Error.Code == "" || len(c.Error.Code) > 100 || c.Error.Message == "" || utf8.RuneCountInString(c.Error.Message) > 2000 {
			return nil, creativeops.ErrValidation
		}
	} else {
		if creativeops.Decode(c.Result, &candidate) != nil {
			return nil, creativeops.ErrValidation
		}
	}
	// Keep numeric precision in the fingerprint. Display rounding must
	// never equate distinct revision IDs or pixel coordinates.
	var normalized any
	if c.Result != nil {
		dec := json.NewDecoder(bytes.NewReader(c.Result))
		dec.UseNumber()
		if err := dec.Decode(&normalized); err != nil {
			return nil, creativeops.ErrValidation
		}
	}
	// Preserve the original digest for older completions, including retries.
	fingerprint := digest(id, c.PageLease, normalized, c.Error)
	if c.BrushHints != nil || c.BrushPartial {
		fingerprint = digest(fingerprint, c.BrushHints, c.BrushPartial)
	}
	sum := sha256.Sum256([]byte(fingerprint))
	return sum[:], nil
}

// PageAttempt can only be obtained after checking the current lease. Neither
// the browser nor its candidate can supply the author, document or step.
type PageAttempt struct {
	job          pageJob
	input        PageCompletion
	hash         []byte
	verification error
	forward      *pageForward
}

func (a *PageAttempt) Step() RunStep    { return a.job.RunStep }
func (a *PageAttempt) CanvasID() string { return a.job.CanvasID }
func (a *PageAttempt) Kind() string     { return a.job.Kind }
func (a *PageAttempt) replay() (*PageReceipt, error) {
	if a.job.State == "running" || a.job.State == "queued" {
		return nil, nil
	}
	if !bytes.Equal(a.job.Hash, a.hash) {
		return nil, ErrPageLease
	}
	return &a.job.PageReceipt, nil
}

const pageColumns = "id,state,result,completion_hash,run_id,tool_step_id,kind,canvas_id,node_id,document_id,revision,expected,input,lease_generation"

func (j *pageJob) read(row store.Row) error {
	var expected []byte
	err := row.Scan(&j.ID, &j.State, &j.Result, &j.Hash, &j.RunID, &j.StepID, &j.Kind, &j.CanvasID, &j.NodeID, &j.DocumentID, &j.Revision, &expected, &j.Input, &j.Generation)
	if errors.Is(err, store.ErrNoRows) {
		return creativedocument.ErrNotFound
	}
	if err != nil {
		return err
	}
	j.JobID = j.ID
	return json.Unmarshal(expected, &j.frozenPage)
}
func (a *PageAttempt) check(ctx context.Context, tx store.TxAccountScope) error {
	ok, err := tx.Exists(ctx, imageJobs, ownsLease, a.input.args(a.job.ID)...)
	if err == nil && !ok {
		return ErrPageLease
	}
	return err
}

// Verify immutable tile data outside the adoption transaction. The final
// lease, revision and protected unit checks are done again under lock.
func (u TileUploads) InspectPageAttempt(ctx context.Context, scope store.AccountScope, id string, c PageCompletion) (*PageAttempt, *PageReceipt, error) {
	hash, err := c.fingerprint(id)
	if err != nil {
		return nil, nil, err
	}
	a := &PageAttempt{input: c, hash: hash}
	j := &a.job
	var prior *PageReceipt
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if e := tx.RequireCreativeMediaRead(ctx); e != nil {
			return e
		}
		if e := j.read(tx.QueryRow(ctx, imageJobs, pageColumns, "id=$2", id)); e != nil {
			return e
		}
		var e error
		if prior, e = a.replay(); e != nil || prior != nil {
			return e
		}
		if e = a.check(ctx, tx); e != nil {
			return e
		}
		if !c.hintsAllowed(j) {
			// Keep the fingerprint of the original envelope, but never let a
			// well-formed, incompatible picker projection discard a drawing.
			// Malformed hints and hints on unrelated jobs are still invalid.
			a.input.BrushHints, a.input.BrushPartial = nil, true
			if !a.input.hintsAllowed(j) {
				return creativeops.ErrValidation
			}
		}
		if (j.Kind != "edit_image_doc" && j.Kind != "paint_image") || c.Error != nil {
			return nil
		}
		j.Base, e = creativedocument.ReadAtInTx(ctx, tx, j.DocumentID, TypeKey, j.Revision)
		if e != nil {
			return e
		}
		e = j.readSelection(ctx, tx)
		if e != nil {
			return e
		}
		return j.readArgs(ctx, tx)
	})
	if err != nil || prior != nil {
		return nil, prior, err
	}
	if j.Decision == "" && j.Kind == "edit_image_doc" && c.Error == nil {
		a.verification = u.VerifyPageEdit(ctx, scope, j.PageRequest, j.PagePlan, c.Result)
	}
	if j.Kind == "paint_image" && c.Error == nil {
		a.verification = u.verifyPaint(ctx, scope, j.PageRequest, c.Result)
	}
	if j.Decision == "" && !j.Trial && !j.SamplesOnly && a.verification == nil && c.Error == nil && (j.Kind == "paint_image" || j.Kind == "edit_image_doc") {
		a.forward, a.verification = u.preparePageForward(ctx, scope, a, c.Result)
		if errors.Is(a.verification, ErrResolutionStale) {
			// No proof of an independent delta. Let locked adoption report
			// the original conflict units instead of a generic render error.
			a.forward, a.verification = nil, nil
		}
	}
	return a, nil, nil
}

func (j *pageJob) readArgs(ctx context.Context, tx store.TxAccountScope) error {
	var input []byte
	if err := tx.QueryRow(ctx, "creative_agent_steps", "input", `id=$2 AND run_id=$3 AND tool_key=$4 AND kind='tool' AND (state='prepared' OR EXISTS (
 SELECT 1 FROM creative_agent_tool_tasks t WHERE t.account_id=$1 AND t.tool_step_id=$2 AND t.source_run_id=$3
 AND t.tool_key=$4 AND t.source_id=$5 AND t.mode='background' AND t.state='running'))`, j.StepID, j.RunID, j.Kind, j.ID).Scan(&input); err != nil {
		if errors.Is(err, store.ErrNoRows) {
			return ErrPageLease
		}
		return err
	}
	var call struct{ Arguments json.RawMessage }
	if err := json.Unmarshal(input, &call); err != nil {
		return err
	}
	d, err := argumentsDigest(call.Arguments)
	if err != nil || d != j.Arguments {
		return ErrResolutionStale
	}
	if err = j.checkBrushFeatures(); err != nil {
		return err
	}
	if j.Kind == "paint_image" {
		// The recipe was resolved under the document lock. Never re-resolve a
		// reference against a different revision during verification or adoption.
		var frozen paintInput
		if err = json.Unmarshal(j.Input, &frozen); err != nil {
			return err
		}
		if !frozen.supported() || (frozen.Layout != nil) != j.RequiresPositioning {
			return ErrResolutionStale
		}
		j.sharedLayout = frozen.Layout
	}
	j.Raw, err = renderingArgs(j.Kind, call.Arguments)
	return err
}

// Recheck after waiting on the account barrier, including the case where
// another response already resumed (or finished) this run.
func (a *PageAttempt) ReplayedInTx(ctx context.Context, tx store.TxAccountScope) (*PageReceipt, error) {
	var j pageJob
	if err := j.read(tx.QueryRow(ctx, imageJobs, pageColumns, "id=$2", a.job.ID)); err != nil {
		return nil, err
	}
	a.job = j
	if r, err := a.replay(); r != nil || err != nil {
		return r, err
	}
	return nil, a.check(ctx, tx)
}

// RefuseArchive settles the exact lease as failed without trying to write
// to an archived project, just as a refused background scene job does.
func (a *PageAttempt) RefuseArchive() { a.verification = creativecanvas.ErrArchived }

func (a *PageAttempt) CompleteInTx(ctx context.Context, tx store.TxAccountScope) (PageReceipt, error) {
	j := &a.job
	if err := j.read(tx.QueryRowForUpdate(ctx, imageJobs, pageColumns, "id=$2", j.ID)); err != nil {
		return PageReceipt{}, err
	}
	if err := a.check(ctx, tx); err != nil {
		return PageReceipt{}, err
	}
	var result any
	err := tx.Savepoint(ctx, "image_candidate", func() error {
		if a.input.Error != nil {
			return errPageRender
		}
		if a.verification != nil {
			return a.verification
		}
		var err error
		result, err = j.adopt(ctx, tx, a.input.Result, a.forward)
		return err
	})
	state := "succeeded"
	if err != nil {
		message := pageFailure(j.Kind, err)
		if message == "" {
			return PageReceipt{}, err
		}
		state = "failed"
		result = map[string]any{"message": message}
		if errors.Is(err, errPageRender) {
			result = renderFailure(j.Kind, a.input.Error)
			if j.Decision != "" {
				result = map[string]any{"message": "原页面手修尚未同步，试画未采用。请先保留草稿，处理保存问题后再选择。"}
			}
		}
		var conflict *ImageConflict
		if errors.As(err, &conflict) {
			result = conflict.AgentEditResult
		}
	}
	data, err := json.Marshal(result)
	if err != nil {
		return PageReceipt{}, err
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(data, &obj) != nil || obj == nil {
		return PageReceipt{}, creativeops.ErrValidation
	}
	// Keep display metadata outside candidate pixels, history and source definitions.
	if state == "succeeded" && (obj["written_revision"] != nil || obj["trial_id"] != nil) {
		if a.input.BrushHints != nil {
			obj["brush_hints"], err = json.Marshal(a.input.BrushHints)
			if err != nil {
				return PageReceipt{}, err
			}
		}
		if a.input.BrushPartial {
			obj["brush_partial"] = json.RawMessage("true")
		}
	}
	obj["state"], err = json.Marshal(state)
	if err != nil {
		return PageReceipt{}, err
	}
	data, err = json.Marshal(obj)
	if err != nil {
		return PageReceipt{}, err
	}
	return j.finish(ctx, tx, state, data, a.hash, a.input.PageLease)
}

var errPageRender = errors.New("page failed to render")

func pageFailure(kind string, err error) string {
	var public creativeops.Public
	var conflict *creativedocument.ConflictError
	switch {
	case errors.As(err, &public):
		return public.PublicMessage()
	case errors.Is(err, creativecanvas.ErrArchived):
		return "项目已归档，无法完成此次请求"
	case errors.Is(err, errPageRender):
		return "图像处理未完成，请稍后重试"
	case errors.Is(err, creativeops.ErrValidation):
		if kind == "inspect_image" {
			return "回看结果与请求不符，请重新读取文档并核对回看范围"
		}
		return "候选与请求不符，未写入"
	case errors.Is(err, store.ErrCreativeAccessDenied):
		return "本次请求超出授权范围"
	case errors.Is(err, ErrResolutionStale), errors.Is(err, creativeops.ErrConflict), errors.As(err, &conflict),
		errors.Is(err, creativedocument.ErrNotFound), errors.Is(err, creativedocument.ErrTrashed), errors.Is(err, creativecanvas.ErrTargetChanged):
		return "图像、来源或授权已变更，请重新读取"
	}
	return ""
}

// Read-only inspection never consumes a write approval or finishes an edit step.
func (j *pageJob) prepareWrite(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, result json.RawMessage, forward *pageForward) (json.RawMessage, error) {
	conflict, err := j.conflicts(ctx, tx, cur)
	if err != nil {
		return nil, err
	}
	if conflict != nil {
		if forward == nil || !j.canMerge(conflict.Units) || forward.At != cur.Revision {
			return nil, conflict
		}
		if err = forward.current(ctx, tx); err != nil {
			if errors.Is(err, ErrResolutionStale) {
				return nil, conflict
			}
			return nil, err
		}
		result = forward.result
		if j.Kind == "edit_image_doc" {
			j.Base = cur
		}
	}
	if err = j.consume(ctx, tx); err != nil {
		return nil, err
	}
	if _, err = FinishRunStepInTx(ctx, tx, j.RunStep, nil); err != nil {
		return nil, err
	}
	return result, nil
}

func (j *pageJob) adopt(ctx context.Context, tx store.TxAccountScope, result json.RawMessage, forward *pageForward) (any, error) {
	if err := j.readArgs(ctx, tx); err != nil {
		return nil, err
	}
	if _, err := creativecanvas.LockImageDocumentNodeInTx(ctx, tx, j.CanvasID, j.NodeID, j.DocumentID, j.Revision); err != nil {
		return nil, err
	}
	cur, err := j.load(ctx, tx)
	if err != nil {
		return nil, err
	}
	if j.Trial {
		return j.stageTrial(ctx, tx, result)
	}
	if j.Decision != "" {
		return j.finishTrialDecision(ctx, tx, cur, result)
	}
	if !j.readOnly() {
		result, err = j.prepareWrite(ctx, tx, cur, result, forward)
		if err != nil {
			return nil, err
		}
	}
	var out any
	switch j.Kind {
	case selectionTool:
		if !samePicture(cur, j.Revision) {
			return nil, ErrResolutionStale
		}
		return j.adoptSelection(ctx, tx, result)
	case "paint_image":
		out, err = adoptPaint(ctx, tx, j.PageRequest, j.PagePlan, cur, result)
	case "edit_image_doc", "transform_image_layer":
		out, err = adoptPageEdit(ctx, tx, j.PageRequest, j.PagePlan, result)
	case "inspect_image", "export_image":
		out, err = adoptPageDelivery(ctx, tx, j.PageRequest, j.PagePlan, result)
	default:
		err = creativeops.ErrValidation
	}
	if err == nil && j.Kind == "inspect_image" {
		// Record display rights on this run, with zero editing grants.
		// A crop must not advance the baseline maintained by read_image_doc.
		result, ok := out.(map[string]any)
		if !ok || result["content_revision_id"] == nil {
			return nil, creativeops.ErrValidation
		}
		err = tx.Insert(ctx, "creative_image_agent_reads", []string{"run_id", "step_id", "document_id", "revision", "event_seq", "layer_ids", "preview_content_revision_id"}, j.RunID, j.StepID, j.DocumentID, j.Revision, j.Sequence, []string{}, result["content_revision_id"])
	}
	return out, err
}

func (j *pageJob) finish(ctx context.Context, tx store.TxAccountScope, state string, result, hash []byte, l PageLease) (PageReceipt, error) {
	if state != "succeeded" {
		if err := DiscardEditPlanInTx(ctx, tx, j.RunStep, j.ApprovalID); err != nil {
			return PageReceipt{}, err
		}
	}
	cond := "id=$2 AND state IN ('queued','running')"
	args := []any{j.ID, state, result, hash}
	if hash != nil {
		cond = ownsLease
		args = append(l.args(j.ID), state, result, hash)
	}
	set := "state=$3,result=$4,completion_hash=$5"
	if hash != nil {
		set = "state=$6,result=$7,completion_hash=$8"
	}
	// Only a live edit context may be needed for another tool on this run.
	// Replay uses the argument digest and completion hash, never the code or roots.
	if state != "succeeded" || j.Kind != "edit_image_doc" || j.Trial || j.Decision != "" || j.SamplesOnly {
		set += ",input='{}'::jsonb"
	}
	set += ",expected=jsonb_build_object('Arguments',expected->'Arguments')"
	if j.Kind == "inspect_image" || j.Kind == "export_image" {
		if err := discardPageCandidates(ctx, tx, j.ID); err != nil {
			return PageReceipt{}, err
		}
	}
	n, err := tx.Update(ctx, imageJobs, set+",lease_hash=NULL,session_id=NULL,lease_until=NULL,updated_at=clock_timestamp(),finished_at=clock_timestamp()", cond, args...)
	if err != nil {
		return PageReceipt{}, err
	}
	if n != 1 {
		return PageReceipt{}, ErrPageLease
	}
	return PageReceipt{ID: j.ID, State: state, Result: result}, j.notifyCompletion(ctx, tx)
}

// Preserve the document notification. Wake hosts on other canvases only
// when a queued writer could have been blocked by this job.
func (j *pageJob) notifyCompletion(ctx context.Context, tx store.TxAccountScope) error {
	if err := tx.NotifyImageChange(ctx, j.DocumentID); err != nil || j.readOnly() {
		return err
	}
	waiting, err := tx.Exists(ctx, imageJobs, "document_id=$2 AND state='queued' AND kind<>'inspect_image' AND deadline_at>clock_timestamp()", j.DocumentID)
	if err != nil || !waiting {
		return err
	}
	return tx.NotifyImageWork(ctx)
}
