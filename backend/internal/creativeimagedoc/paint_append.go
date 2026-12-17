package creativeimagedoc

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A new paint starts on transparent pixels. It can follow earlier appends in
// the same run without changing what was rendered. Check the entire interval
// (including events without a revision), then prove the exact stack suffix
// against server-issued receipts. Never advance the model's read baseline.
func (j *pageJob) canAppendPaint(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, events []store.ImageEventRow) (bool, error) {
	if j.Kind != "paint_image" || len(j.Targets) != 0 || j.Approval != "" || j.ApprovalID != "" || j.Selection != nil ||
		!j.appendInputs() || cur.Title != j.Base.Title {
		return false, nil
	}
	if len(events) == 0 || int64(len(events)) != cur.Revision-j.Revision {
		return false, nil
	}
	ids := make([]string, len(events))
	for i, e := range events {
		if e.Seq != j.Sequence+int64(len(events)-i) || e.Revision != cur.Revision-int64(i) || !j.earlierPaint(e) {
			return false, nil
		}
		ids[i] = e.ID
	}
	added, err := j.appendReceipts(ctx, tx, ids, events)
	if err != nil || len(added) == 0 {
		return false, err
	}
	before, err := decodeState(j.Base.Content.Payload)
	if err != nil {
		return false, err
	}
	after, err := decodeState(cur.Content.Payload)
	if err != nil {
		return false, err
	}
	return matchesPaintSuffix(before, after, added), nil
}

// A reused layout adds read dependencies on its anchor layer. Only those
// dependencies qualify. The receipt chain and the complete unchanged base
// prefix below still have to prove that the source has not been touched.
func (j *pageJob) appendInputs() bool {
	if slices.Equal(j.Touched, []string{"canvas", "layers"}) {
		return true
	}
	var ref struct {
		ID string `json:"reuse_layout_from"`
	}
	if j.sharedLayout == nil || json.Unmarshal(j.Raw, &ref) != nil || ref.ID == "" {
		return false
	}
	k := "layer:" + ref.ID
	return slices.Equal(j.Touched, []string{"canvas", k, k + ":pixels", "layers"}) ||
		slices.Equal(j.Touched, []string{"canvas", k, k + ":mask", k + ":pixels", "layers"})
}

func (j *pageJob) earlierPaint(e store.ImageEventRow) bool {
	return e.ID != "" && e.Kind == "edit" && e.Actor == "agent" && e.Run == j.RunID &&
		slices.Equal(e.Operations, []string{"paint_image"}) && slices.Contains(e.Changed, "layers") &&
		len(e.Removed) == 0 && e.Layer == "" && !e.Sampled && e.DecisionRun == "" && e.ResolutionID == ""
}

func (j *pageJob) appendReceipts(ctx context.Context, tx store.TxAccountScope, ids []string, events []store.ImageEventRow) ([]string, error) {
	rows, err := tx.Query(ctx, imageJobs, "result", `document_id=$2 AND run_id=$3 AND kind='paint_image'
 AND state='succeeded' AND result->'action_ids'->>0=ANY($5::text[])
 AND EXISTS (SELECT FROM creative_agent_steps prior JOIN creative_agent_steps current_step
 ON (prior.account_id,prior.run_id)=(current_step.account_id,current_step.run_id)
 WHERE prior.account_id=$1 AND prior.run_id=$3 AND current_step.id=$4
 AND prior.id=creative_image_jobs.tool_step_id AND prior.ordinal<current_step.ordinal)`, j.DocumentID, j.RunID, j.StepID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	receipts := map[string]AgentEditResult{}
	for rows.Next() {
		var raw []byte
		var r AgentEditResult
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if json.Unmarshal(raw, &r) != nil || len(r.Actions) != 1 || r.DocumentID != j.DocumentID || len(r.Layers) == 0 {
			return nil, nil
		}
		receipts[r.Actions[0]] = r
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	var added []string
	for i := len(events) - 1; i >= 0; i-- {
		r := receipts[events[i].ID]
		if r.Written != decimal(events[i].Revision) {
			return nil, nil
		}
		added = append(added, r.Layers...)
	}
	return added, nil
}

func matchesPaintSuffix(before, after DocumentState, added []string) bool {
	n := len(before.Layers)
	if len(after.Layers) != n+len(added) {
		return false
	}
	order := 0
	for _, l := range before.Layers {
		if l.Parent == nil {
			order = max(order, l.Order+1)
		}
	}
	for i, l := range after.Layers[n:] {
		if l.ID != added[i] || l.Kind != "pixel" || l.Parent != nil || l.Order != order+i || l.Paint == nil || !l.Paint.Clean || l.Source != nil || l.Clipped || l.Locked || l.PixelsLocked || l.PositionLocked || l.TransparencyLocked {
			return false
		}
	}
	// A blank document may encode the empty layer stack as null or [].
	if n == 0 {
		after.Layers = before.Layers
	} else {
		after.Layers = after.Layers[:n]
	}
	return reflect.DeepEqual(before, after)
}
