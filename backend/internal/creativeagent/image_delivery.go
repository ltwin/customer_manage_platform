package creativeagent

import (
	"context"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Bind only complete tool blocks from the final request, after compaction,
// preview omission and byte limits. A prepared, failed or cancelled model
// step never advances a cursor. Replay uses the same persisted binding.
func bindImageReadsInTx(ctx context.Context, tx store.TxAccountScope, run, step string, chat llmgateway.ChatRequest) error {
	var ids []string
	for _, m := range chat.Messages {
		if m.Role != llmgateway.RoleTool {
			continue
		}
		for _, b := range m.Blocks {
			if b.Kind != llmgateway.BlockText || !strings.Contains(b.Text, `"next_event"`) {
				continue
			}
			if hash := creativeimagedoc.ImageProjectionDigest(b.Text); hash != "" {
				ids = append(ids, hash)
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	_, err := tx.Update(ctx, "creative_image_agent_reads", "delivered_by=$3", `run_id=$2 AND projection_digest=ANY($4::text[])
 AND NOT EXISTS (SELECT 1 FROM creative_agent_steps m WHERE m.account_id=$1 AND m.id=creative_image_agent_reads.delivered_by AND m.state='succeeded')`, run, step, ids)
	return err
}
