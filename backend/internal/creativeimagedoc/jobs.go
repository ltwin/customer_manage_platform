package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// RunStep identifies the right to adopt a result, not the job itself. Jobs
// acquire their own locks before entering this document-owned boundary.
type RunStep struct{ DocumentID, RunID, StepID string }

func runNode(ctx context.Context, tx runReader, doc, run string) (string, string, error) {
	var canvas, node string
	err := tx.QueryRow(ctx, "creative_nodes", "canvas_id,id", `
 document_id=$2 AND type_key='core.layered_image' AND EXISTS (
 SELECT 1 FROM creative_agent_runs r
 JOIN creative_agent_conversations c ON (c.account_id,c.id,c.canvas_id)=(r.account_id,r.conversation_id,r.canvas_id)
 JOIN creative_canvases v ON (v.account_id,v.id,v.project_id)=(c.account_id,c.canvas_id,c.project_id)
 JOIN creative_projects p ON (p.account_id,p.id)=(v.account_id,v.project_id)
 WHERE r.account_id=$1 AND r.id=$3 AND r.canvas_id=creative_nodes.canvas_id AND p.archived_at IS NULL)`, doc, run).Scan(&canvas, &node)
	if errors.Is(err, store.ErrNoRows) {
		err = creativedocument.ErrNotFound
	}
	return canvas, node, err
}

func lockRun(ctx context.Context, tx store.TxAccountScope, doc, run string) (creativedocument.Current, error) {
	canvas, node, err := runNode(ctx, tx, doc, run)
	if err != nil {
		return creativedocument.Current{}, err
	}
	if _, err = creativecanvas.LockImageDocumentNodeInTx(ctx, tx, canvas, node, doc, 1); err != nil {
		return creativedocument.Current{}, err
	}
	return creativedocument.LockCurrentInTx(ctx, tx, doc, TypeKey)
}

func isSealed(ctx context.Context, tx runReader, doc, run string) (bool, error) {
	return tx.Exists(ctx, "creative_image_collaboration_events", "document_id=$2 AND decision_run_id=$3 AND decision_scope='run' AND kind IN ('revert','seal')", doc, run)
}

// StartRunStepInTx is called when accepting a writing step. The caller
// derives dependencies from the trusted plan, using * for unknown reads.
func StartRunStepInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, dependencies []string) error {
	if s.StepID == "" || len(dependencies) == 0 {
		return creativeops.ErrValidation
	}
	cur, err := lockRun(ctx, tx, s.DocumentID, s.RunID)
	if err != nil {
		return err
	}
	sealed, err := isSealed(ctx, tx, s.DocumentID, s.RunID)
	if err != nil {
		return err
	}
	if sealed {
		return ErrResolutionStale
	}
	if err = tx.Insert(ctx, "creative_image_run_steps", []string{"document_id", "revision", "run_id", "step_id", "dependencies", "state"}, s.DocumentID, cur.Revision, s.RunID, s.StepID, dependencies, "pending"); err != nil {
		return err
	}
	return tx.NotifyImageChange(ctx, s.DocumentID)
}

// FinishRunStepInTx consumes the right exactly once. A nil command releases
// it on cancellation or failure. The caller rolls back on any error.
func FinishRunStepInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, payload json.RawMessage) (creativedocument.CommandResult, error) {
	var zero creativedocument.CommandResult
	if _, err := lockRun(ctx, tx, s.DocumentID, s.RunID); err != nil {
		return zero, err
	}
	n, err := tx.Update(ctx, "creative_image_run_steps", "state='finished'", "document_id=$2 AND run_id=$3 AND step_id=$4 AND state='pending'", s.DocumentID, s.RunID, s.StepID)
	if err != nil {
		return zero, err
	}
	if n != 1 {
		return zero, ErrResolutionStale
	}
	if payload == nil {
		return zero, tx.NotifyImageChange(ctx, s.DocumentID)
	}
	var cmd struct {
		DocumentID string `json:"document_id"`
	}
	if json.Unmarshal(payload, &cmd) != nil || cmd.DocumentID != s.DocumentID {
		return zero, creativeops.ErrValidation
	}
	return creativedocument.CommandInTx(ctx, tx, creativedocument.Actor{Kind: "agent", RunID: &s.RunID}, payload)
}
