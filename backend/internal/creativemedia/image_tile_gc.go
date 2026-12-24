package creativemedia

import (
	"context"
	"errors"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

// Claim expired uploads under the account barrier before touching storage.
// Keep cleanup information until storage confirms deletion, including when a
// client never comes back after settlement.
func (s *Service) expireImageTileUploads(ctx context.Context, scope store.AccountScope) error {
	var pending []tileCleanup
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		// Keep the manifest edge until physical removal, including when GC
		// runs concurrently with a decision near the deadline.
		if _, err := tx.Delete(ctx, "creative_image_paint_trials", `id IN (
   SELECT id FROM creative_image_paint_trials WHERE account_id=$1 AND expires_at<=clock_timestamp()
   ORDER BY expires_at,id LIMIT $2 FOR UPDATE SKIP LOCKED) AND expires_at<=clock_timestamp()`, gcBatch); err != nil {
			return err
		}
		// The input is only a short-lived authority. Tiles still follow the
		// existing staging deadline and document/revision ownership rules.
		if _, err := tx.Delete(ctx, "creative_image_edit_plans", "expires_at<=clock_timestamp()"); err != nil {
			return err
		}
		if _, err := tx.Delete(ctx, "creative_image_resolutions", "expires_at<=clock_timestamp()"); err != nil {
			return err
		}
		if _, err := tx.Delete(ctx, "creative_image_edit_inputs", "expires_at<=clock_timestamp()"); err != nil {
			return err
		}
		if _, err := tx.Delete(ctx, "creative_image_evidence", "expires_at<=clock_timestamp()"); err != nil {
			return err
		}
		const due = "state IN ('created','uploading','verifying') AND expires_at<=clock_timestamp()"
		ids, err := scanIDs(ctx, tx, "creative_image_tile_uploads", due)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if err := expireTile(ctx, tx, id); err != nil {
				return err
			}
		}
		rows, err := tx.QueryPage(ctx, "creative_image_tile_uploads", "id,staging_key,staging_version,multipart_id", "state IN ('completed','failed','expired') AND staging_cleaned_at IS NULL", []store.OrderBy{{Column: "expires_at"}, {Column: "id"}}, gcBatch, 0)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var v tileCleanup
			if err := rows.Scan(&v.id, &v.key, &v.version, &v.session); err != nil {
				return err
			}
			pending = append(pending, v)
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}
	var failed error
	for _, u := range pending {
		if err := s.cleanTileSession(ctx, u); err != nil {
			failed = errors.Join(failed, err)
			continue
		}
		_, err := scope.Update(ctx, "creative_image_tile_uploads", "staging_cleaned_at=clock_timestamp(),staging_version=NULL,multipart_id=NULL", "id=$2 AND state IN ('completed','failed','expired')", u.id)
		failed = errors.Join(failed, err)
	}
	return failed
}

type tileCleanup struct {
	id, key          string
	version, session *string
}

func (s *Service) cleanTileSession(ctx context.Context, u tileCleanup) error {
	if err := s.adapter.AbortMultipartAtKey(ctx, u.key); err != nil {
		return err
	}
	if u.version == nil {
		stat, err := s.adapter.StatCurrent(ctx, u.key)
		if errors.Is(err, versionedfs.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		u.version = &stat.Version
	}
	return s.adapter.DeleteExact(ctx, u.key, *u.version)
}

func expireTile(ctx context.Context, tx store.TxAccountScope, id string) error {
	var reserved int
	var blob *string
	if err := tx.QueryRowForUpdate(ctx, "creative_image_tile_uploads", "reserved_bytes,blob_id", "id=$2", id).Scan(&reserved, &blob); err != nil {
		return err
	}
	if blob != nil {
		if _, err := tx.Update(ctx, "creative_blobs", "state='deleting',delete_after=clock_timestamp()+interval '20 minutes'", "id=$2 AND state='verifying' AND quota_booked_at IS NULL", *blob); err != nil {
			return err
		}
	}
	if _, err := tx.Update(ctx, "creative_image_tile_uploads", "state='expired',execution_epoch=execution_epoch+1,reserved_bytes=0", "id=$2", id); err != nil {
		return err
	}
	if _, err := tx.Update(ctx, "creative_media_quotas", "reserved_bytes=reserved_bytes-$2,revision=revision+1", "", reserved); err != nil {
		return err
	}
	return nil
}

// RetireTileBlobInTx starts the grace period when an expired tile gives up
// its active key. An outstanding read pin keeps the blob ready until GC.
func RetireTileBlobInTx(ctx context.Context, tx store.TxAccountScope, blob string) error {
	_, err := tx.Update(ctx, "creative_blobs", "state='deleting',delete_after=clock_timestamp()+interval '24 hours'", "id=$2 AND "+unheldBlob, blob)
	return err
}
