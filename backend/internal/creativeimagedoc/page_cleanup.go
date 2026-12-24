package creativeimagedoc

import (
	"context"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Only unconsumed, job-scoped uploads can be discarded. The media sweeper
// also expires uploads which finish after cancellation or after lease loss.
func discardPageCandidates(ctx context.Context, tx store.TxAccountScope, job string) error {
	_, err := tx.Update(ctx, "creative_upload_candidates",
		"state='discarded',content_id=NULL,content_revision_id=NULL,revision=revision+1,updated_at=clock_timestamp()",
		"state='pending' AND reason='staged' AND target_snapshot->'image_export'->>'job_id'=$2", job)
	return err
}

func (imageType) BeforePurge(ctx context.Context, tx store.TxAccountScope, doc string) error {
	if _, err := tx.Delete(ctx, trialTable, "job_id IN (SELECT id FROM creative_image_jobs WHERE account_id=$1 AND document_id=$2)", doc); err != nil {
		return err
	}
	// Close the cursor before taking job locks. Terminal triggers wake the
	// tool finisher even when the job itself cascades away in this transaction.
	rows, err := tx.Query(ctx, imageJobs, "id", "document_id=$2 AND state IN ('queued','running')", doc)
	if err != nil {
		return err
	}
	var jobs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		jobs = append(jobs, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range jobs {
		if _, _, err := SweepPageInTx(ctx, tx, id, true); err != nil {
			return err
		}
	}
	for _, table := range []string{materialHolders, materialSets} {
		if _, err = tx.Delete(ctx, table, "document_id=$2", doc); err != nil {
			return err
		}
	}
	return nil
}
