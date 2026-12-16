package creativeagent

import (
	"context"
	"errors"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// EnableImagePages installs foreground-only sources. A service that does
// not have a page executor must not advertise rendering tools.
func (s *Service) EnableImagePages() {
	s.imagePages = dispatchPage
	for _, k := range []string{editImageDocTool, transformImageTool, inspectImageTool, exportImageTool} {
		s.toolSources[k] = imagePageSource{}
	}
}
func dispatchPage(ctx context.Context, h *runtimeHandler, kind string, step creativeimagedoc.RunStep, raw string) (string, error) {
	var r creativeimagedoc.PageReceipt
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := h.service.admitRunConsentInTx(ctx, tx, h.held)
		if err != nil {
			return err
		}
		if err = h.service.admitPageInTx(ctx, tx, h.held, consent, kind); err != nil {
			return err
		}
		r, err = creativeimagedoc.EnqueuePageInTx(ctx, tx, step, kind, []byte(raw))
		if err != nil || r.Result != nil {
			return err
		}
		if err = h.registerToolTaskInTx(ctx, tx, newToolTask{StepID: step.StepID, ToolKey: kind, SourceID: r.ID, Mode: modeForeground, Due: true}); err != nil {
			return err
		}
		return h.service.writeToolBlockInTx(ctx, tx, step.RunID, step.StepID)
	})
	if err != nil {
		return "", err
	}
	if r.Result == nil {
		return "", errParked{jobID: toolTaskID(step.StepID)}
	}
	if r.State != taskSucceeded {
		return "", &structuredRefusal{result: string(r.Result)}
	}
	return string(r.Result), nil
}

type imagePageSource struct{}

func (imagePageSource) settle(ctx context.Context, tx store.TxAccountScope, t toolTask) (toolTaskOutcome, error) {
	r, recheck, err := creativeimagedoc.SweepPageInTx(ctx, tx, t.SourceID, t.RunGone)
	if err != nil {
		return toolTaskOutcome{}, err
	}
	return imageOutcome(r, recheck), nil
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
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
			return err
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
		g, err := (sceneWaiter{s: s}).admitRun(ctx, tx, step.RunID)
		if errors.Is(err, creativescene.ErrRunGate) {
			return creativeimagedoc.ErrPageLease
		}
		if err != nil {
			return err
		}
		consent, err := effectiveConsentInTx(ctx, tx, g.held.ConsentID)
		if err != nil {
			return err
		}
		if err = s.admitPageInTx(ctx, tx, g.held, consent, a.Kind()); err != nil {
			return err
		}
		r, err = a.CompleteInTx(ctx, tx)
		if err != nil {
			return err
		}
		task, err := scanToolTask(tx.QueryRowForUpdate(ctx, "creative_agent_tool_tasks", toolTaskColumns, "source_id=$2 AND tool_key=$3 AND tool_step_id=$4 AND source_run_id=$5", id, a.Kind(), step.StepID, step.RunID))
		if errors.Is(err, store.ErrNoRows) {
			return creativeimagedoc.ErrPageLease
		}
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
	})
	return r, err
}

func (s *Service) admitPageInTx(ctx context.Context, tx store.TxAccountScope, held claim, consent Consent, kind string) error {
	if !consentHas(consent, "canvas_metadata") || kind == inspectImageTool && (!consentHas(consent, "image_preview") || !held.Model.Capability.ImageInput || s.images == nil) {
		return ErrEgressRequired
	}
	return s.admitImageDispatchInTx(ctx, tx, held, consent)
}
