//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// An earlier run is eligible only on an explicit, matching human request in
// the same conversation. An interrupted worker may also lose its local PNG.
// Re-render the journaled design and accept only the exact original digest.
func (h *runtimeHandler) childStudy(ctx context.Context, id string) (reviewInput, error) {
	ready, err := h.readStudy(ctx, id, true)
	if ready.Image != nil || stopsRun(ctx, err) {
		return ready, err
	}
	var source, digest string
	var input []byte
	err = h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		ok, err := allowProof(ctx, tx, h)
		if err != nil {
			return err
		}
		if !ok {
			return ErrEgressRequired
		}
		var raw, output []byte
		if err = tx.QueryRow(ctx, "creative_agent_steps", "run_id,input,output", "id=$2 AND tool_key=$3 AND state='succeeded' AND run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=$4)", id, trialTool, h.held.ConversationID).Scan(&source, &raw, &output); err != nil {
			return err
		}
		if source != h.held.RunID {
			if err = explicitRecheck(ctx, tx, h.held.RunID, id); err != nil {
				return err
			}
		}
		var call llmgateway.ToolCall
		var projection toolProjection
		if json.Unmarshal(raw, &call) != nil || json.Unmarshal(output, &projection) != nil {
			return ErrNotFound
		}
		content, e := reviewPayload(ctx, tx, source, trialTool, projection.Result)
		if e != nil {
			return e
		}
		var proof proofStudy
		if json.Unmarshal(content, &proof) != nil || proof.Study != id || proof.Review != "visual-review" || proof.ID == "" {
			return ErrNotFound
		}
		digest = proof.ID
		input, err = h.restoreProof(ctx, tx, source, id, call.Arguments)
		return err
	})
	if err != nil {
		return reviewInput{}, err
	}
	solved, err := runSolver(ctx, "frontend/scripts/shot-series.mjs", input)
	if err != nil {
		return reviewInput{}, err
	}
	rec := map[string]any{}
	h.keepProof(rec, solved.Image)
	if rec["preview_content_revision_id"] != digest {
		return reviewInput{}, refuseTool("无法还原原始试摆图。")
	}
	return h.readStudyFrom(ctx, source, id, true)
}

func explicitRecheck(ctx context.Context, tx store.TxAccountScope, run, id string) error {
	var raw []byte
	if err := tx.QueryRow(ctx, "creative_agent_messages", "body", "role='user' AND id IN (SELECT trigger_message_id FROM creative_agent_runs WHERE account_id=$1 AND id=$2)", run).Scan(&raw); err != nil {
		return err
	}
	var msg Body
	if json.Unmarshal(raw, &msg) != nil {
		return ErrNotFound
	}
	for _, b := range msg.Blocks {
		if b.Type == "text" && strings.TrimSpace(b.Text) == "只补审这组白模，不重新试摆。\n试摆编号 "+id {
			return nil
		}
	}
	return ErrNotFound
}

func (h *runtimeHandler) restoreProof(ctx context.Context, tx store.TxAccountScope, source, id string, raw []byte) ([]byte, error) {
	var a seriesArgs
	if readSeriesArgs(string(raw), &a) != nil {
		return nil, ErrNotFound
	}
	brief, err := confirmedDirection(ctx, tx, source)
	if err != nil || brief.Skip {
		return nil, ErrNotFound
	}
	if _, err = h.setCanvas(ctx, tx, a.ID); err != nil {
		return nil, err
	}
	cur, err := creativedocument.ReadCurrentInTx(ctx, tx, a.ID, "scene")
	if err != nil || cur.Revision != int64(a.Revision) || cur.Document.TrashedAt != nil {
		return nil, ErrNotFound
	}
	cast, err := h.verifiedCast(ctx, tx, a, cur.Content.Payload.Scene)
	if err != nil {
		return nil, err
	}
	return trialInput(a, brief, cur.Content.Payload.Scene, cast, id, true)
}
