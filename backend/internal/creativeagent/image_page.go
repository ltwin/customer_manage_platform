package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// EnableImagePages installs the image task sources. A service that does
// not have a page executor must not advertise rendering tools.
func (s *Service) EnableImagePages() {
	s.imagePages = dispatchPage
	for _, k := range []string{getImageSelectionTool, editImageDocTool, paintImageTool, transformImageTool, inspectImageTool, exportImageTool} {
		s.toolSources[k] = imagePageSource{}
	}
}

// The production registry follows the complete page contract. A page
// must also support trial inspection/adoption before advertising Studio.
func (s *Service) brushEnvironment() creativeimagedoc.BrushEnvironment {
	if s.imagePages == nil {
		return creativeimagedoc.LegacyBrush
	}
	return creativeimagedoc.ContourBrush
}

func dispatchPage(ctx context.Context, h *runtimeHandler, kind string, step creativeimagedoc.RunStep, raw string) (string, error) {
	_, background, err := h.backgroundArgument(ctx, raw)
	if err != nil {
		return "", err
	}
	mode := modeForeground
	if background {
		if !imageBackgroundKey(kind) {
			return "", errToolArguments
		}
		mode = modeBackground
	}
	var r creativeimagedoc.PageReceipt
	err = h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := h.service.admitRunConsentInTx(ctx, tx, h.held)
		if err != nil {
			return err
		}
		if err = h.service.admitPageInTx(ctx, tx, h.held, consent, kind); err != nil {
			return err
		}
		r, err = creativeimagedoc.EnqueuePageInTx(ctx, tx, step, kind, []byte(raw), h.brush)
		if err != nil || r.Result != nil {
			return err
		}
		if err = h.registerToolTaskInTx(ctx, tx, newToolTask{StepID: step.StepID, ToolKey: kind, SourceID: r.ID, Mode: mode, Due: true}); err != nil {
			return err
		}
		return h.service.writeToolBlockInTx(ctx, tx, step.RunID, step.StepID)
	})
	if err != nil {
		return "", err
	}
	if background {
		data, err := json.Marshal(acceptedInBackground(step.StepID))
		return string(data), err
	}
	if r.Result == nil {
		return "", errParked{jobID: toolTaskID(step.StepID)}
	}
	if r.State != taskSucceeded {
		return "", &structuredRefusal{result: string(r.Result)}
	}
	return string(modelImageResult(r.Result)), nil
}

type imagePageSource struct{}

func (imagePageSource) settle(ctx context.Context, tx store.TxAccountScope, t toolTask) (toolTaskOutcome, error) {
	r, recheck, err := creativeimagedoc.SweepPageInTx(ctx, tx, t.SourceID, t.RunGone)
	if err != nil {
		return toolTaskOutcome{}, err
	}
	return imageOutcome(r, recheck), nil
}

// These groups are for the artist's brush picker. Never replay a palette
// into every model turn, including background notices and parked retries.
func modelImageResult(raw json.RawMessage) json.RawMessage {
	if !bytes.Contains(raw, []byte(`"brush_`)) {
		return raw
	}
	var result map[string]json.RawMessage
	if json.Unmarshal(raw, &result) != nil || result["brush_hints"] == nil && result["brush_partial"] == nil {
		return raw
	}
	delete(result, "brush_hints")
	delete(result, "brush_partial")
	data, _ := json.Marshal(result)
	return data
}

func imageOutcome(r creativeimagedoc.PageReceipt, recheck time.Time) toolTaskOutcome {
	return toolTaskOutcome{Done: r.Result != nil, Result: string(r.Result), State: r.State, Failed: r.State != taskSucceeded, RecheckAt: recheck}
}

func (s *Service) CompleteImagePage(ctx context.Context, scope store.AccountScope, u creativeimagedoc.TileUploads, id string, c creativeimagedoc.PageCompletion) (creativeimagedoc.PageReceipt, error) {
	a, prior, err := u.InspectPageAttempt(ctx, scope, id, c)
	if err != nil {
		return creativeimagedoc.PageReceipt{}, err
	}
	if prior != nil {
		return *prior, nil
	}
	var r creativeimagedoc.PageReceipt
	var refusal error
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
			return err
		}
		// Detach/cancel take the same project lock. Recheck replay after
		// waiting for it so two concurrent completions see the same receipt.
		projectErr := creativecanvas.LockProjectForWorkInTx(ctx, tx, a.CanvasID())
		if projectErr != nil && !errors.Is(projectErr, creativecanvas.ErrArchived) {
			return projectErr
		}
		old, err := a.ReplayedInTx(ctx, tx)
		if err != nil {
			return err
		}
		if old != nil {
			r = *old
			return nil
		}
		step := a.Step()
		handle := toolTaskID(step.StepID)
		// Keep the task row last: the terminal trigger takes it after the job.
		peek, err := peekToolTask(ctx, tx, handle)
		if err != nil {
			return err
		}
		if !matchesImagePage(peek, a, id) {
			return creativeimagedoc.ErrPageLease
		}
		if peek.Mode == modeBackground {
			r, err = completeBackgroundImageInTx(ctx, tx, a, projectErr != nil)
			return err
		}
		if projectErr != nil {
			return projectErr
		}
		g, err := s.admitForegroundPageInTx(ctx, tx, step.RunID, a.Kind())
		if errors.Is(err, creativescene.ErrRunGate) {
			refusal = err
			return s.rejectImagePageInTx(ctx, tx, g, id, err)
		}
		if err != nil {
			return err
		}
		r, err = a.CompleteInTx(ctx, tx)
		if err != nil {
			return err
		}
		return s.finishForegroundImage(ctx, tx, g, handle, r)
	})
	if err == nil && refusal != nil {
		return r, refusal
	}
	return r, err
}

func completeBackgroundImageInTx(ctx context.Context, tx store.TxAccountScope, a *creativeimagedoc.PageAttempt, archived bool) (creativeimagedoc.PageReceipt, error) {
	if err := lockToolTaskRunInTx(ctx, tx, a.Step().RunID); err != nil {
		return creativeimagedoc.PageReceipt{}, err
	}
	if archived {
		a.RefuseArchive()
	}
	return a.CompleteInTx(ctx, tx)
}

// Only a verified lease can reach this point. A stale run gate conveys
// no ownership. A verified run that lost document rights must release the
// waiting work before we report the refusal to the page.
func (s *Service) rejectImagePageInTx(ctx context.Context, tx store.TxAccountScope, g *sceneGate, id string, cause error) error {
	if g == nil {
		return creativeimagedoc.ErrPageLease
	}
	if g.c.State != RunWaitingClient {
		// A worker still owns the run. Stop only this refused page.
		_, _, err := creativeimagedoc.SweepPageInTx(ctx, tx, id, true)
		return err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return err
	}
	return s.endControlledRun(ctx, tx, g.c, RunFailed, failureCode(cause), now)
}

func (s *Service) finishForegroundImage(ctx context.Context, tx store.TxAccountScope, g *sceneGate, handle string, r creativeimagedoc.PageReceipt) error {
	task, err := scanToolTask(tx.QueryRowForUpdate(ctx, "creative_agent_tool_tasks", toolTaskColumns, "id=$2", handle))
	if err != nil {
		return err
	}
	if task.Mode != modeForeground || task.State != taskRunning {
		return creativeimagedoc.ErrPageLease
	}
	outcome := imageOutcome(r, time.Time{})
	if err = s.finishTaskInTx(ctx, tx, task, outcome); err != nil {
		return err
	}
	return s.publishForegroundInTx(ctx, tx, g, task, outcome)
}

// A background adoption has no model dispatch or slot. Its execution
// right is the exact accepted task, even after its source run has stopped.
func matchesImagePage(t toolTask, a *creativeimagedoc.PageAttempt, id string) bool {
	step := a.Step()
	return t.State == taskRunning && t.ToolKey == a.Kind() && t.SourceID == id && t.SourceRunID == step.RunID && t.ToolStepID == step.StepID && t.CanvasID == a.CanvasID() &&
		(t.Mode == modeForeground || (t.Mode == modeBackground && imageBackgroundKey(t.ToolKey)))
}

func (s *Service) admitForegroundPageInTx(ctx context.Context, tx store.TxAccountScope, run, kind string) (*sceneGate, error) {
	g, err := (sceneWaiter{s: s}).admitRun(ctx, tx, run)
	if err != nil {
		return nil, err
	}
	err = s.admitPageInTx(ctx, tx, g.held, g.consent, kind)
	if runGateRefusal(err) {
		return g, errors.Join(creativescene.ErrRunGate, err)
	}
	return g, err
}

func (s *Service) admitPageInTx(ctx context.Context, tx store.TxAccountScope, held claim, consent Consent, kind string) error {
	if !consentHas(consent, "canvas_metadata") || kind == inspectImageTool && (!consentHas(consent, "image_preview") || !held.Model.Capability.ImageInput || s.images == nil) {
		return ErrEgressRequired
	}
	return s.admitImageDispatchInTx(ctx, tx, held, consent)
}
