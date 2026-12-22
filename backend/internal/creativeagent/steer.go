package creativeagent

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// SteerRun puts a photographer's message into a run that is still going. The
// run keeps its state; the message reaches the model before its next request,
// or, if the final answer was being written, the run answers it once more
// before it ends. Accepted is not delivered: the input block says which.
func (s *Service) SteerRun(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	var in struct {
		RunID    string               `json:"run_id"`
		Segments []InstructionSegment `json:"instruction_segments"`
	}
	var resolved ResolvedInstruction
	var resolveErr error
	if err := creativeops.Decode(command.Payload, &in); err == nil {
		resolved, resolveErr = s.resolveInput(ctx, scope, "", in.Segments)
	}
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{Key: "agent.steer_run", Capability: "agent_start", Validate: func(raw json.RawMessage) error {
		if err := creativeops.Decode(raw, &in); err != nil {
			return err
		}
		if in.RunID == "" || len(in.Segments) == 0 {
			return creativeops.ErrValidation
		}
		return resolveErr
	}, Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
		var canvasID string
		if err := tx.QueryRow(ctx, "creative_agent_runs", "canvas_id", "id=$2", in.RunID).Scan(&canvasID); err != nil {
			if errors.Is(err, store.ErrNoRows) {
				return creativeops.Outcome{}, ErrNotFound
			}
			return creativeops.Outcome{}, err
		}
		if err := creativecanvas.LockProjectForWorkInTx(ctx, tx, canvasID); err != nil {
			return creativeops.Outcome{}, err
		}
		// The run row is also what recording a model result locks, so a steer
		// and the final answer are ordered: one is before the other.
		c, err := s.lockControlledRun(ctx, tx, in.RunID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		switch c.State {
		case RunQueued, RunRunning, RunWaitingClient:
		default:
			return creativeops.Outcome{}, ErrRunState
		}
		// A compaction asks the model about the history, never with the
		// run's inputs: a steer there would be accepted and never read.
		if c.cancelled != nil || c.Kind == runKindCompact {
			return creativeops.Outcome{}, ErrRunState
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if !now.Before(c.DeadlineAt) {
			return creativeops.Outcome{}, creativeops.ErrExpired
		}
		final, err := finalModelStepInTx(ctx, tx, c.ID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if final {
			// The answer is recorded; the run is closing. Refused here, the
			// message becomes the next turn instead of going unread.
			return creativeops.Outcome{}, ErrRunState
		}
		consent, err := effectiveConsentInTx(ctx, tx, c.EgressConsentID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if err = s.appendInputBatchInTx(ctx, tx, c, resolved, consent); err != nil {
			return creativeops.Outcome{}, err
		}
		run, err := scanRun(tx.QueryRow(ctx, "creative_agent_runs", runColumns, "id=$2", c.ID))
		if err != nil {
			return creativeops.Outcome{}, err
		}
		return runOutcome(run, 202)
	}}, command)
}

// finalModelStepInTx reports whether the run's latest model step will be its
// last: it is no longer prepared and asked for no tools. A failed or unknown
// step has no tool calls either. A run without a model step has not begun.
func finalModelStepInTx(ctx context.Context, tx store.TxAccountScope, runID string) (bool, error) {
	rows, err := tx.QueryPage(ctx, "creative_agent_steps", "state,output", "run_id=$2 AND kind='model'", []store.OrderBy{{Column: "ordinal", Desc: true}}, 1, 0, runID)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	if !rows.Next() {
		return false, rows.Err()
	}
	var state string
	var output []byte
	if err := rows.Scan(&state, &output); err != nil {
		return false, err
	}
	if state == "prepared" {
		return false, nil
	}
	var result struct {
		ToolCalls []json.RawMessage `json:"tool_calls"`
	}
	if len(output) > 0 {
		if err := json.Unmarshal(output, &result); err != nil {
			return false, err
		}
	}
	return len(result.ToolCalls) == 0, nil
}

// A steer can arrive after the last delivered page or a synchronous
// checkpoint. Surface unread edits, not an interpretation of their intent.
// Only the next real read may grant a new layer or advance the event cursor.
func (h *runtimeHandler) steeringContext(ctx context.Context) (*schema.Message, error) {
	rows, err := h.scope.QueryPage(ctx, "creative_image_agent_reads", "document_id", `run_id=$2 AND material_read IS NULL
 AND EXISTS (SELECT FROM creative_agent_steps m WHERE m.account_id=$1 AND m.id=creative_image_agent_reads.delivered_by AND m.run_id=$2 AND m.state='succeeded')
 AND EXISTS (SELECT FROM creative_image_collaboration_events e WHERE e.account_id=$1 AND e.document_id=creative_image_agent_reads.document_id
 AND e.seq>COALESCE((SELECT max(r.next_event) FROM creative_image_agent_reads r
 JOIN creative_agent_steps m ON (m.account_id,m.id)=(r.account_id,r.delivered_by)
 WHERE r.account_id=$1 AND r.run_id=$2 AND r.document_id=e.document_id AND m.state='succeeded'),0))`, []store.OrderBy{{Column: "document_id"}}, 1, 0, h.held.RunID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		return nil, rows.Err()
	}
	var doc string
	if err = rows.Scan(&doc); err != nil {
		return nil, err
	}
	return schema.UserMessage("图像文档 " + doc + " 有尚未读到的编辑记录。以下是创作者的最新要求。涉及该文档时先用 read_image_doc 核对作者、撤销和保留的手修，无关事项可继续。"), nil
}
