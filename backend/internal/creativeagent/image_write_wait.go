package creativeagent

import (
	"context"
	"encoding/json"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const imageWriteWait = "image_write:"

// A deferred call has no job yet. Wait for its actual predecessor, not for
// the deferred call to publish an answer it can only produce on resumption.
// The sweep handles jobs detached into the background while we were waiting.
const waitingSteps = `run_id=$2 AND state='prepared' AND (
 output->>'waiting_image_write' IS NULL OR EXISTS (
   SELECT 1 FROM creative_image_run_steps w
   JOIN creative_agent_steps s ON (s.account_id,s.run_id,s.id)=(w.account_id,w.run_id,w.step_id)
   WHERE w.account_id=$1 AND w.run_id=$2 AND w.state='pending'
   AND w.document_id=creative_agent_steps.output->>'waiting_image_write'
   AND s.ordinal<creative_agent_steps.ordinal))`

// Called after dispatch admission, under the run lock. In particular the
// selection history, synchronous edit or destructive plan for the next call
// must not be computed before the previous image write has actually settled.
// Independent new paint layers can freeze their inputs now: the page queue
// orders their leases and the document verifies the intervening history.
func waitForImageWrite(ctx context.Context, tx store.TxAccountScope, run, step, name, args string, saved []byte) (bool, error) {
	doc := stringArgument(args, "document_id")
	if doc == "" {
		return false, nil
	}
	var marker struct {
		Doc string `json:"waiting_image_write"`
	}
	if len(saved) > 0 && (json.Unmarshal(saved, &marker) != nil || marker.Doc == "") {
		return false, nil
	}
	appendOnly := name == paintImageTool && stringArgument(args, "layer_id") == ""
	wait, err := tx.Exists(ctx, "creative_agent_steps", `run_id=$2 AND id=$3
 AND NOT EXISTS (SELECT FROM creative_image_jobs own WHERE own.account_id=$1 AND own.tool_step_id=$3)
 AND EXISTS (
   SELECT FROM creative_agent_steps s
   LEFT JOIN creative_image_run_steps w ON (w.account_id,w.run_id,w.step_id,w.document_id)=(s.account_id,s.run_id,s.id,$4)
   WHERE s.account_id=$1 AND s.run_id=$2 AND s.ordinal<creative_agent_steps.ordinal AND
   ((s.state='prepared' AND s.output->>'waiting_image_write'=$4)
    OR (w.state='pending' AND NOT ($5::boolean AND s.tool_key='paint_image' AND NOT (s.input->'Arguments' ? 'layer_id')))))`, run, step, doc, appendOnly)
	if err != nil || wait == (marker.Doc != "") {
		return wait, err
	}
	var output any
	if wait {
		output = map[string]string{"waiting_image_write": doc}
	}
	n, err := tx.Update(ctx, "creative_agent_steps", "output=$4", "run_id=$2 AND id=$3 AND state='prepared'", run, step, output)
	if err == nil && n != 1 {
		err = ErrRunState
	}
	return wait, err
}
