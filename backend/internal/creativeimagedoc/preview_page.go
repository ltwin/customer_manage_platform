package creativeimagedoc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	previewKind     = "refresh_preview"
	previewRequests = "creative_image_preview_requests"
	previewReceipts = "creative_image_preview_receipts"
	ownsPreview     = "id=$2 AND session_id=$3 AND lease_generation=$4 AND lease_hash=$5 AND lease_until>clock_timestamp()"
)

func IsPreviewJob(id string) bool { return strings.HasPrefix(id, "cipreview_") }

// Even after a successful refresh removes the request, its last response
// can be replayed without consuming a second staged upload.
func CompletePreviewPage(ctx context.Context, scope store.AccountScope, id string, c PageCompletion) (PageReceipt, error) {
	var r PageReceipt
	hash, err := c.fingerprint(id)
	if err != nil {
		return r, err
	}
	var candidate struct {
		UploadID string `json:"upload_id"`
	}
	if c.Error == nil && (decodeFields(c.Result, &candidate) != nil || candidate.UploadID == "") {
		return r, creativeops.ErrValidation
	}
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
			return err
		}
		var saved []byte
		err := tx.QueryRow(ctx, previewReceipts, "fingerprint,receipt", "id=$2 AND generation=$3 AND expires_at>clock_timestamp()", id, c.Generation).Scan(&saved, &r)
		if err == nil {
			if !bytes.Equal(hash, saved) {
				return ErrPageLease
			}
			return nil
		}
		if !errors.Is(err, store.ErrNoRows) {
			return err
		}
		var in PreviewInput
		in.UploadID = candidate.UploadID
		err = tx.QueryRowForUpdate(ctx, previewRequests, "document_id,claimed_revision", ownsPreview, c.args(id)...).Scan(&in.DocumentID, &in.Revision)
		if errors.Is(err, store.ErrNoRows) {
			return missingPreviewLease(ctx, tx, id)
		}
		if err != nil {
			return err
		}
		r, err = finishPreview(ctx, tx, id, c, in)
		if err != nil {
			return err
		}
		if err = tx.Insert(ctx, previewReceipts, []string{"id", "generation", "document_id", "fingerprint", "receipt"}, id, c.Generation, in.DocumentID, hash, r); err != nil {
			return err
		}
		return tx.NotifyImageChange(ctx, in.DocumentID)
	})
	return r, err
}

func missingPreviewLease(ctx context.Context, tx store.TxAccountScope, id string) error {
	ok, err := tx.Exists(ctx, previewRequests, "id=$2", id)
	if err != nil {
		return err
	}
	if !ok {
		return creativedocument.ErrNotFound
	}
	return ErrPageLease
}

// Back off a failed revision only. If a newer target arrived while the
// browser rendered, release it immediately regardless of the old outcome.
func finishPreview(ctx context.Context, tx store.TxAccountScope, id string, c PageCompletion, in PreviewInput) (PageReceipt, error) {
	r := PageReceipt{ID: id, State: "failed", Result: json.RawMessage("{}")}
	const release = `claimed_revision=NULL,session_id=NULL,lease_hash=NULL,lease_until=NULL,deadline_at=NULL,
 failures=CASE WHEN target_revision>claimed_revision OR $6 THEN 0 ELSE failures+1 END,
 wake_pending=(target_revision=claimed_revision AND NOT $6 AND failures<2),
 retry_at=clock_timestamp()+CASE WHEN target_revision>claimed_revision OR $6 THEN interval '0 seconds'
 ELSE interval '5 seconds' END`
	n, err := tx.Update(ctx, previewRequests, release, ownsPreview, append(c.args(id), c.Error == nil)...)
	if err != nil {
		return r, err
	}
	if n != 1 {
		return r, ErrPageLease
	}
	if c.Error != nil {
		return r, nil
	}
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return r, err
	}
	if cur.Document.TrashedAt != nil || cur.Revision < int64(in.Revision) {
		return r, ErrPageLease
	}
	if _, _, err = publishPreview(ctx, tx, in); err != nil {
		return r, err
	}
	r.State = "succeeded"
	r.Result, err = json.Marshal(map[string]any{"rendered_revision": in.Revision})
	return r, err
}
