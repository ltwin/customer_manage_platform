package creativemedia

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativepalette"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativegraph"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

// Lease budgets match the job attempt timeouts registered in Handlers: a
// lease must outlive the longest work its holder can still perform, or a
// concurrent claim would treat a live worker as dead.
const (
	leaseDuration = 2 * time.Minute // queue default attempt timeout
	completeLease = 5 * time.Minute
	verifyLease   = 20 * time.Minute
)

// LeaseBudget exposes the per-stage lease so tests can hold the invariant
// "lease covers the job attempt timeout" against Handlers.
func LeaseBudget(kind string) time.Duration {
	switch kind {
	case jobComplete:
		return completeLease
	case jobVerify:
		return verifyLease
	case jobFactsProbe:
		return factsProbeLease
	case PaletteBackfillKind:
		return paletteTimeout + time.Minute
	default:
		return leaseDuration
	}
}

type jobPayload struct {
	UploadID string `json:"upload_id"`
}

func decodeJob(job jobs.Request) (string, error) {
	var p jobPayload
	if err := creativeops.Decode(job.Payload, &p); err != nil {
		return "", err
	}
	if p.UploadID == "" {
		return "", creativeops.ErrValidation
	}
	return p.UploadID, nil
}

// claim takes execution authority for one external stage: the state/phase
// must match, no live lease may exist and the session must not be expired.
// Every later write checks the returned epoch. A live lease held by another
// worker returns jobs.Defer so the queue snoozes instead of burning attempts.
func (s *Service) claim(ctx context.Context, scope store.AccountScope, id, state, phase string, budget time.Duration) (upload, bool, error) {
	var u upload
	claimed := false
	var waitOutLease time.Duration
	err := store.RetryConfirmedRollback(ctx, 4, func() error {
		var next upload
		nextClaimed := false
		var nextWait time.Duration
		txErr := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.RequireCreativeCapability(ctx, "media_write"); err != nil {
				return err
			}
			var err error
			next, err = lockUpload(ctx, tx, id)
			if err != nil {
				return err
			}
			now, err := tx.CreativeNow(ctx)
			if err != nil {
				return err
			}
			// Re-entry into verifying/promoting occurs when a prior worker
			// exhausted DB publish retries, hit an ambiguous COMMIT, or died
			// after preallocating blobs. A live lease snoozes so the queue does
			// not drop the retry; a lapsed lease claims promoting so workVerify
			// can inspect storage and recover or explicitly fail.
			promotingReentry := state == "verifying" && phase == "none" && next.State == "verifying" && next.IOPhase == "promoting"
			if !promotingReentry && (next.State != state || next.IOPhase != phase) {
				return nil
			}
			if !now.Before(next.ExpiresAt) {
				return s.finish(ctx, tx, next, "expired", "expired")
			}
			if next.Lease != nil && now.Before(*next.Lease) {
				// Another worker owns a live lease: snooze until it lapses rather
				// than consuming queue retry attempts with ErrEpoch or dropping
				// a verifying/promoting retry.
				nextWait = next.Lease.Sub(now) + time.Second
				return nil
			}
			next.Epoch++
			lease := now.Add(budget)
			next.Lease = &lease
			if _, err = tx.Update(ctx, "creative_uploads", "execution_epoch=$2,lease_until=$3,updated_at=clock_timestamp()", "id=$4", next.Epoch, lease, next.ID); err != nil {
				return err
			}
			nextClaimed = true
			return nil
		})
		if txErr == nil {
			u, claimed, waitOutLease = next, nextClaimed, nextWait
		}
		return txErr
	})
	if err != nil {
		return u, false, err
	}
	if waitOutLease > 0 {
		return u, false, jobs.Defer(waitOutLease)
	}
	return u, claimed, nil
}

// withEpoch applies a state transition only while this worker still owns the
// session; a stale epoch is reported, never silently overwritten. Confirmed
// DB serialization/deadlock rollbacks are retried in place so already-completed
// external storage effects (such as CompleteMultipart) are not lost.
func (s *Service) withEpoch(ctx context.Context, scope store.AccountScope, u upload, apply func(store.TxAccountScope, upload) error) error {
	return store.RetryConfirmedRollback(ctx, 4, func() error {
		return scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.RequireCreativeCapability(ctx, "media_write"); err != nil {
				return err
			}
			current, err := lockUpload(ctx, tx, u.ID)
			if err != nil {
				return err
			}
			if current.Epoch != u.Epoch || current.State != u.State || current.IOPhase != u.IOPhase {
				return ErrEpoch
			}
			return apply(tx, current)
		})
	})
}
func (s *Service) fail(ctx context.Context, scope store.AccountScope, u upload, code string, cause error) error {
	s.logger.Warn("creative media upload failed",
		slog.String("upload_id", u.ID), slog.String("account_id", scope.AccountID()),
		slog.String("state", u.State), slog.String("io_phase", u.IOPhase), slog.Int64("epoch", u.Epoch),
		slog.String("kind", u.Kind), slog.Int64("size", u.Size), slog.String("driver", s.adapter.Driver()),
		slog.String("code", code), slog.String("error", cause.Error()))
	return s.withEpoch(ctx, scope, u, func(tx store.TxAccountScope, current upload) error {
		return s.finish(ctx, tx, current, "failed", failureCode(code))
	})
}

// workInit: created/initializing → uploading/none. The multipart id is fixed
// in the database before any client can request part signatures.
func (s *Service) workInit(ctx context.Context, scope store.AccountScope, job jobs.Request) error {
	id, err := decodeJob(job)
	if err != nil {
		return err
	}
	u, claimed, err := s.claim(ctx, scope, id, "created", "none", leaseDuration)
	if err != nil || !claimed {
		return err
	}
	if err := s.withEpoch(ctx, scope, u, func(tx store.TxAccountScope, _ upload) error {
		_, err := tx.Update(ctx, "creative_uploads", "io_phase='initializing',updated_at=clock_timestamp()", "id=$2", u.ID)
		return err
	}); err != nil {
		return err
	}
	u.IOPhase = "initializing"
	session, err := s.adapter.InitMultipart(ctx, u.StagingKey, u.Mime)
	if err != nil {
		return s.fail(ctx, scope, u, "init_failed", err)
	}
	return s.withEpoch(ctx, scope, u, func(tx store.TxAccountScope, _ upload) error {
		_, err := tx.Update(ctx, "creative_uploads", "state='uploading',io_phase='none',multipart_id=$2,lease_until=NULL,revision=revision+1,updated_at=clock_timestamp()", "id=$3", session, u.ID)
		return err
	})
}

// workComplete: uploading/completing → verifying/none. The server lists the
// parts the storage really holds; client-reported etags are never trusted.
func (s *Service) workComplete(ctx context.Context, scope store.AccountScope, job jobs.Request) error {
	id, err := decodeJob(job)
	if err != nil {
		return err
	}
	u, claimed, err := s.claim(ctx, scope, id, "uploading", "completing", completeLease)
	if err != nil || !claimed {
		return err
	}
	if u.MultipartID == nil {
		return s.fail(ctx, scope, u, "complete_failed", errors.New("missing multipart session"))
	}
	var version string
	parts, err := s.adapter.ListParts(ctx, u.StagingKey, *u.MultipartID)
	if err != nil {
		// If a prior delivery already finalized CompleteMultipart on storage
		// before its DB write committed (process exit or exhausted retries),
		// the multipart session is gone while the finalized object exists at
		// the upload's fixed staging key. Recover its version when size matches.
		if errors.Is(err, versionedfs.ErrNotFound) || errors.Is(err, versionedfs.ErrState) {
			if stat, statErr := s.adapter.StatCurrent(ctx, u.StagingKey); statErr == nil && stat.Version != "" && stat.Size == u.Size {
				version = stat.Version
				parts = nil
			} else {
				return s.fail(ctx, scope, u, "complete_failed", err)
			}
		} else {
			return s.fail(ctx, scope, u, "complete_failed", err)
		}
	} else {
		sort.Slice(parts, func(i, j int) bool { return parts[i].Number < parts[j].Number })
		var total int64
		for i, p := range parts {
			if p.Number != i+1 {
				return s.fail(ctx, scope, u, "parts_incomplete", fmt.Errorf("part %d missing", i+1))
			}
			total += p.Size
		}
		var target Target
		if err := json.Unmarshal(u.Target, &target); err != nil {
			return s.fail(ctx, scope, u, "complete_failed", err)
		}
		if total > s.uploadMaxBytes(u.Kind, target) {
			return s.fail(ctx, scope, u, "size_limit", ErrSizeLimit)
		}
		if len(parts) != s.partCount(u.Size) || total != u.Size {
			return s.fail(ctx, scope, u, "parts_incomplete", fmt.Errorf("%d parts / %d bytes", len(parts), total))
		}
		version, err = s.adapter.CompleteMultipart(ctx, u.StagingKey, *u.MultipartID, parts)
		if err != nil {
			return s.fail(ctx, scope, u, "complete_failed", err)
		}
	}
	err = s.withEpoch(ctx, scope, u, func(tx store.TxAccountScope, _ upload) error {
		for _, p := range parts {
			if err := tx.Upsert(ctx, "creative_upload_parts", []string{"upload_id", "part_number", "etag", "byte_size"}, []string{"account_id", "upload_id", "part_number"}, []string{"etag", "byte_size"}, u.ID, p.Number, p.ETag, p.Size); err != nil {
				return err
			}
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		if _, err = tx.Update(ctx, "creative_uploads", "state='verifying',io_phase='none',staging_version=$2,lease_until=NULL,revision=revision+1,updated_at=clock_timestamp()", "id=$3", version, u.ID); err != nil {
			return err
		}
		return s.enqueue(ctx, tx, jobVerify, job.OperationID, now, u.ID)
	})
	if err != nil && errors.Is(err, store.ErrCommitOutcomeUnknown) {
		if s.stagingVersionCommitted(ctx, scope, u.ID, version) {
			return nil
		}
	}
	return err
}

func (s *Service) stagingVersionCommitted(ctx context.Context, scope store.AccountScope, uploadID, version string) bool {
	committed := false
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		var state string
		var stagingVersion *string
		if err := tx.QueryRow(ctx, "creative_uploads", "state,staging_version", "id=$2", uploadID).Scan(&state, &stagingVersion); err != nil {
			return err
		}
		committed = state != "uploading" && stagingVersion != nil && *stagingVersion == version
		return nil
	})
	return err == nil && committed
}

// workVerify: verifying/none → verifying/promoting → ready (or failed). The
// blob identity and final key are fixed before the object write so an
// unknown result can be reconciled against a known location.
func (s *Service) workVerify(ctx context.Context, scope store.AccountScope, job jobs.Request) error {
	id, err := decodeJob(job)
	if err != nil {
		return err
	}
	u, claimed, err := s.claim(ctx, scope, id, "verifying", "none", verifyLease)
	if err != nil || !claimed {
		return err
	}
	if u.IOPhase == "promoting" {
		return s.recoverPromote(ctx, scope, u)
	}
	if u.StagingVersion == nil {
		return s.fail(ctx, scope, u, "verify_failed", errors.New("missing staging version"))
	}
	var target Target
	if err := json.Unmarshal(u.Target, &target); err != nil {
		return s.fail(ctx, scope, u, "verify_failed", err)
	}
	body, _, err := s.adapter.OpenVersion(ctx, u.StagingKey, *u.StagingVersion, nil)
	if err != nil {
		return s.fail(ctx, scope, u, "verify_failed", err)
	}
	verified, tmp, err := s.verifier.verifyUpload(ctx, body, u, s.uploadMaxBytes(u.Kind, target))
	_ = body.Close()
	if err != nil {
		code := "verify_failed"
		if errors.Is(err, ErrUnsupported) {
			code = "media_unsupported"
			if u.Kind == creativecontent.HDRIKind {
				code = hdriFailure(err)
			}
		} else if errors.Is(err, ErrSizeLimit) {
			code = "size_limit"
		}
		return s.fail(ctx, scope, u, code, err)
	}
	defer func() {
		_ = os.Remove(tmp)
		if verified.Display != nil {
			_ = os.Remove(verified.Display.Path)
		}
	}()
	if verified.Size != u.Size {
		return s.fail(ctx, scope, u, "size_mismatch", fmt.Errorf("declared %d actual %d", u.Size, verified.Size))
	}
	// Preallocate blob identities and final keys inside the database first.
	blobID := "ccbl_" + uuid.NewString()
	var displayID string
	if verified.Display != nil {
		displayID = "ccbl_" + uuid.NewString()
	}
	account := scope.AccountID()
	key := func(id, rendition string) string {
		return path.Join("creative-v2", account, "blobs", id, rendition)
	}
	if err := s.withEpoch(ctx, scope, u, func(tx store.TxAccountScope, _ upload) error {
		if err := tx.Insert(ctx, "creative_blobs", []string{"id", "storage_driver", "bucket", "object_key", "sha256", "byte_size", "mime", "width", "height", "duration_ms", "codec_metadata", "state"}, blobID, s.adapter.Driver(), s.adapter.Bucket(), key(blobID, "original"), verified.SHA256, verified.Size, verified.Mime, verified.Width, verified.Height, verified.DurationMs, verified.Codecs, "verifying"); err != nil {
			return err
		}
		if displayID != "" {
			d := verified.Display
			recipe := "display-v1"
			if verified.HDRI != nil {
				recipe = "hdri-display-v1"
			}
			if err := tx.Insert(ctx, "creative_blobs", []string{"id", "storage_driver", "bucket", "object_key", "sha256", "byte_size", "mime", "width", "height", "codec_metadata", "state"}, displayID, s.adapter.Driver(), s.adapter.Bucket(), key(displayID, "display"), d.SHA256, d.Size, d.Mime, d.Width, d.Height, creativegraph.Canonical(map[string]string{"derived_from": blobID, "recipe": recipe}), "verifying"); err != nil {
				return err
			}
		}
		_, err := tx.Update(ctx, "creative_uploads", "io_phase='promoting',blob_id=$2,updated_at=clock_timestamp()", "id=$3", blobID, u.ID)
		return err
	}); err != nil {
		return err
	}
	u.IOPhase = "promoting"
	u.BlobID = &blobID
	publish := func(id, rendition, filePath, mime string, size int64) (string, error) {
		f, err := os.Open(filePath)
		if err != nil {
			return "", err
		}
		defer func() { _ = f.Close() }()
		return s.adapter.PublishVerified(ctx, key(id, rendition), f, size, mime)
	}
	originalVersion, err := publish(blobID, "original", tmp, verified.Mime, verified.Size)
	if err != nil {
		return s.fail(ctx, scope, u, "promote_failed", err)
	}
	var displayVersion string
	if displayID != "" {
		displayVersion, err = publish(displayID, "display", verified.Display.Path, verified.Display.Mime, verified.Display.Size)
		if err != nil {
			return s.fail(ctx, scope, u, "promote_failed", err)
		}
	}
	return s.publish(ctx, scope, u, blobID, originalVersion, displayID, displayVersion, verified)
}

// publish runs the publication as a command under the server-generated
// publish_operation_id: exactly one receipt, target re-validation under the
// shared lock order, content creation and the ready handoff in one transaction.
func (s *Service) publish(ctx context.Context, scope store.AccountScope, u upload, blobID, originalVersion, displayID, displayVersion string, verified Verified) error {
	command := creativeops.Command{OperationID: u.PublishOperation, CreatedAt: u.CreatedAt, Payload: creativegraph.Canonical(map[string]any{"action": "publish_upload", "upload_id": u.ID, "blob_id": blobID})}
	err := store.RetryConfirmedRollback(ctx, 4, func() error {
		_, runErr := run(ctx, scope, "media.publish_upload", command, func(map[string]any) error { return nil }, func(ctx context.Context, tx store.TxAccountScope, _ map[string]any) (creativeops.Outcome, error) {
			// Library root first: asset targets and node targets share this order.
			if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
				return creativeops.Outcome{}, err
			}
			current, err := lockUpload(ctx, tx, u.ID)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if current.Epoch != u.Epoch || current.State != "verifying" || current.IOPhase != "promoting" || current.BlobID == nil || *current.BlobID != blobID {
				return creativeops.Outcome{}, ErrEpoch
			}
			now, err := tx.CreativeNow(ctx)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if !now.Before(current.ExpiresAt) {
				if err := s.finish(ctx, tx, current, "expired", "expired"); err != nil {
					return creativeops.Outcome{}, err
				}
				return outcome(200, "upload", u.ID, creativeops.Revision(current.Revision+1), map[string]string{"state": "expired"})
			}

			stored := verified.Size
			if verified.Display != nil {
				stored += verified.Display.Size
			}
			// Renditions were not part of the reservation; settle only when the
			// total still fits, otherwise fail the session instead of tripping the
			// quota constraint mid-transaction.
			var reserved, storedNow, limit int64
			if err := tx.QueryRowForUpdate(ctx, "creative_media_quotas", "reserved_bytes,stored_bytes,limit_bytes", "").Scan(&reserved, &storedNow, &limit); err != nil {
				return creativeops.Outcome{}, err
			}
			if reserved-current.Reserved+storedNow+stored > limit {
				if err := s.finish(ctx, tx, current, "failed", "quota_exceeded"); err != nil {
					return creativeops.Outcome{}, err
				}
				return outcome(200, "upload", u.ID, creativeops.Revision(current.Revision+1), map[string]string{"state": "failed"})
			}
			// Only book blobs after the full original + rendition quota check.
			// A rejected upload keeps verifying blobs for finish to retire unbooked.
			if _, err := tx.Update(ctx, "creative_blobs", "state='ready',object_version=$2,verified_at=$3,quota_booked_at=$3", "id=$4 AND state='verifying'", originalVersion, now, blobID); err != nil {
				return creativeops.Outcome{}, err
			}
			if err := creativepalette.WriteInTx(ctx, tx, blobID, verified.Palette); err != nil {
				return creativeops.Outcome{}, err
			}
			objects := []creativecontent.ObjectBinding{{Role: "original", BlobID: blobID}}
			if displayID != "" {
				if _, err := tx.Update(ctx, "creative_blobs", "state='ready',object_version=$2,verified_at=$3,quota_booked_at=$3", "id=$4 AND state='verifying'", displayVersion, now, displayID); err != nil {
					return creativeops.Outcome{}, err
				}
				objects = append(objects, creativecontent.ObjectBinding{Role: "display", BlobID: displayID})
			}
			if _, err := tx.Update(ctx, "creative_media_quotas", "reserved_bytes=GREATEST(reserved_bytes-$2,0),stored_bytes=stored_bytes+$3,revision=revision+1", "", current.Reserved, stored); err != nil {
				return creativeops.Outcome{}, err
			}
			target, err := targetOf(current)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			draft := creativecontent.Draft{Kind: current.Kind, DeclarationID: current.DeclarationID}
			draft.Payload.HDRI = verified.HDRI
			if verified.Manifest != nil {
				// The staged form of a model carries the manifest the server
				// computed; commit_model compares the client's against it.
				model, err := json.Marshal(stagedModel{Format: "glb", Manifest: *verified.Manifest})
				if err != nil {
					return creativeops.Outcome{}, err
				}
				draft.Payload.Model = model
			}
			publication, err := s.bindOrCandidate(ctx, tx, current, target, draft, objects, command.OperationID, now)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if _, err := tx.Update(ctx, "creative_uploads", "state='ready',io_phase='none',blob_id=NULL,handed_off_at=$2,published_blob_id_snapshot=$3,publication_result_kind=$4,publication_result_id=$5,publication_result_revision=$6,reserved_bytes=0,quota_settled_at=$2,lease_until=NULL,execution_epoch=execution_epoch+1,revision=revision+1,updated_at=clock_timestamp()", "id=$7", now, blobID, publication.Kind, publication.ID, int64(publication.Revision), current.ID); err != nil {
				return creativeops.Outcome{}, err
			}
			return outcome(200, "upload", current.ID, creativeops.Revision(current.Revision+1), publication)
		})
		return runErr
	})
	switch {
	case err == nil:
		return nil
	case errors.Is(err, store.ErrCommitOutcomeUnknown):
		if s.publishCommitted(ctx, scope, u.ID, blobID) {
			return nil
		}
		return err
	case errors.Is(err, ErrEpoch), store.IsSerializationFailure(err), errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		// Someone else owns the session, or DB serialization retries were
		// exhausted. Never mark a valid upload as permanent publish_failed on a
		// transient database conflict; the next delivery recovers promoting.
		return err
	default:
		// A definite business failure (including creativeops.ErrConflict from a
		// mismatched command hash) lands as failed with its reason; the written
		// objects stay behind deleting blob rows for reconciliation.
		if failErr := s.fail(ctx, scope, u, "publish_failed", err); failErr != nil {
			return failErr
		}
		return nil
	}
}

func (s *Service) publishCommitted(ctx context.Context, scope store.AccountScope, uploadID, blobID string) bool {
	committed := false
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		var state string
		var published *string
		if err := tx.QueryRow(ctx, "creative_uploads", "state,published_blob_id_snapshot", "id=$2", uploadID).Scan(&state, &published); err != nil {
			return err
		}
		committed = state == "ready" && published != nil && *published == blobID
		return nil
	})
	return err == nil && committed
}

type preallocatedBlob struct {
	id        string
	objectKey string
	sha256    string
	byteSize  int64
}

// recoverPromote resumes a verifying/promoting session whose prior worker
// crashed or exhausted DB retries after preallocating blobs. When the fixed
// object keys already hold complete, hash-verified objects, it re-runs only the
// idempotent DB publish under the frozen publish_operation_id. Otherwise it
// marks the session promote_interrupted and retires verifying blobs.
func (s *Service) recoverPromote(ctx context.Context, scope store.AccountScope, u upload) error {
	failInterrupted := func() error {
		if err := s.withEpoch(ctx, scope, u, func(tx store.TxAccountScope, current upload) error {
			return s.finish(ctx, tx, current, "failed", "promote_interrupted")
		}); err != nil {
			return err
		}
		s.logger.Warn("creative media promotion interrupted; failing session for reconciliation",
			slog.String("upload_id", u.ID), slog.String("account_id", scope.AccountID()), slog.Int64("epoch", u.Epoch))
		return nil
	}
	if u.BlobID == nil || *u.BlobID == "" {
		return failInterrupted()
	}
	blobID := *u.BlobID
	var orig *preallocatedBlob
	var disp *preallocatedBlob
	if err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		rows, err := tx.Query(ctx, "creative_blobs", "id,object_key,sha256,byte_size",
			"(id=$2 OR codec_metadata->>'derived_from'=$2) AND state='verifying'", blobID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var b preallocatedBlob
			if err := rows.Scan(&b.id, &b.objectKey, &b.sha256, &b.byteSize); err != nil {
				return err
			}
			if b.id == blobID {
				cp := b
				orig = &cp
			} else {
				cp := b
				disp = &cp
			}
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	if orig == nil {
		return failInterrupted()
	}
	origStat, err := s.adapter.StatCurrent(ctx, orig.objectKey)
	if err != nil || origStat.Version == "" || origStat.Size != orig.byteSize {
		return failInterrupted()
	}
	var displayID, displayVersion string
	if disp != nil {
		dispStat, err := s.adapter.StatCurrent(ctx, disp.objectKey)
		if err != nil || dispStat.Version == "" || dispStat.Size != disp.byteSize {
			return failInterrupted()
		}
		dispBody, _, err := s.adapter.OpenVersion(ctx, disp.objectKey, dispStat.Version, nil)
		if err != nil {
			return failInterrupted()
		}
		h := sha256.New()
		n, copyErr := io.Copy(h, dispBody)
		_ = dispBody.Close()
		if copyErr != nil || n != disp.byteSize || "sha256-"+hex.EncodeToString(h.Sum(nil)) != disp.sha256 {
			return failInterrupted()
		}
		displayID = disp.id
		displayVersion = dispStat.Version
	}
	var target Target
	if err := json.Unmarshal(u.Target, &target); err != nil {
		return failInterrupted()
	}
	origBody, _, err := s.adapter.OpenVersion(ctx, orig.objectKey, origStat.Version, nil)
	if err != nil {
		return failInterrupted()
	}
	verified, tmp, err := s.verifier.verifyUpload(ctx, origBody, u, s.uploadMaxBytes(u.Kind, target))
	_ = origBody.Close()
	if err != nil {
		return failInterrupted()
	}
	defer func() {
		_ = os.Remove(tmp)
		if verified.Display != nil {
			_ = os.Remove(verified.Display.Path)
		}
	}()
	if verified.SHA256 != orig.sha256 || verified.Size != orig.byteSize {
		return failInterrupted()
	}
	if disp != nil {
		if verified.Display == nil {
			verified.Display = &Rendition{}
		}
		verified.Display.Size = disp.byteSize
		verified.Display.SHA256 = disp.sha256
	} else {
		verified.Display = nil
	}
	return s.publish(ctx, scope, u, blobID, origStat.Version, displayID, displayVersion, verified)
}

// bindOrCandidate publishes the verified content to the intended target, or,
// when the target changed since the session was created, into a pending
// candidate. Either way the revision gets a real root in this transaction.
func (s *Service) bindOrCandidate(ctx context.Context, tx store.TxAccountScope, current upload, target Target, draft creativecontent.Draft, objects []creativecontent.ObjectBinding, operation string, now time.Time) (Publication, error) {
	if target.Kind == "staged" {
		// 暂存：只发布内容，等用户在画布上用 fill_from_upload 放进节点。
		id := "ccuc_" + uuid.NewString()
		if _, err := creativecontent.WriteMediaAndRetain(ctx, tx, draft, objects, func(r creativecontent.Revision) error {
			return tx.Insert(ctx, "creative_upload_candidates", []string{"id", "upload_id", "content_id", "content_revision_id", "state", "reason", "target_snapshot", "original_name", "declared_kind", "expires_at"}, id, current.ID, r.ContentID, r.ID, "pending", creativestaging.Reason, current.Target, current.Name, current.Kind, now.Add(s.cfg.CandidateTTL))
		}); err != nil {
			return Publication{}, err
		}
		return Publication{Kind: "candidate", ID: id, Revision: 1}, nil
	}
	targetErr := validateTargetInTx(ctx, tx, target, current.Kind)
	if targetErr != nil && !errors.Is(targetErr, creativecanvas.ErrTargetChanged) {
		return Publication{}, targetErr
	}
	if targetErr == nil && target.Kind == "asset" {
		var asset creativelibrary.AssetResult
		if _, err := creativecontent.WriteMediaAndRetain(ctx, tx, draft, objects, func(r creativecontent.Revision) error {
			var e error
			asset, e = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, target.Asset.library())
			return e
		}); err != nil {
			return Publication{}, err
		}
		return Publication{Kind: "asset", ID: asset.ID, Revision: asset.Revision}, nil
	}
	if targetErr == nil {
		var change creativecanvas.ChangeResult
		_, err := creativecontent.WriteMediaAndRetain(ctx, tx, draft, objects, func(r creativecontent.Revision) error {
			var e error
			node := target.Node.canvas()
			node.Title = creativestaging.Title(current.Name)
			change, e = creativecanvas.BindNodeRevisionInTx(ctx, tx, node, r, operation)
			return e
		})
		if err == nil {
			return Publication{Kind: "node", ID: target.Node.NodeID, Revision: change.ResultRevision}, nil
		}
		if !errors.Is(err, creativecanvas.ErrTargetChanged) {
			return Publication{}, err
		}
	}
	candidateID := "ccuc_" + uuid.NewString()
	if _, err := creativecontent.WriteMediaAndRetain(ctx, tx, draft, objects, func(r creativecontent.Revision) error {
		return tx.Insert(ctx, "creative_upload_candidates", []string{"id", "upload_id", "content_id", "content_revision_id", "state", "reason", "target_snapshot", "original_name", "declared_kind", "expires_at"}, candidateID, current.ID, r.ContentID, r.ID, "pending", "target_changed", current.Target, current.Name, current.Kind, now.Add(s.cfg.CandidateTTL))
	}); err != nil {
		return Publication{}, err
	}
	return Publication{Kind: "candidate", ID: candidateID, Revision: 1}, nil
}

// workAbort removes staging parts of a cancelled/failed session. It is safe
// to repeat and never touches a session that is still active.
func (s *Service) workAbort(ctx context.Context, scope store.AccountScope, job jobs.Request) error {
	id, err := decodeJob(job)
	if err != nil {
		return err
	}
	var u upload
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "creative_read"); err != nil {
			return err
		}
		var err error
		u, err = scanUpload(tx.QueryRow(ctx, "creative_uploads", uploadColumns, "id=$2", id))
		return err
	}); err != nil {
		return err
	}
	switch u.State {
	case "cancelled", "failed", "expired":
	default:
		return nil
	}
	if u.MultipartID != nil {
		if err := s.adapter.AbortMultipart(ctx, u.StagingKey, *u.MultipartID); err != nil {
			return err
		}
	}
	if u.StagingVersion != nil {
		if err := s.adapter.DeleteExact(ctx, u.StagingKey, *u.StagingVersion); err != nil {
			return err
		}
	} else if u.MultipartID != nil {
		// Clean up any finalized staging object written before a crash left
		// staging_version unrecorded in the database.
		if err := s.adapter.DeleteCurrent(ctx, u.StagingKey); err != nil {
			return err
		}
	}
	return nil
}

// SweepExpired marks overdue sessions expired and releases reservations. It
// never deletes objects; physical cleanup belongs to the retention feature.
func (s *Service) SweepExpired(ctx context.Context, scope store.AccountScope, limit int) (int, error) {
	swept := 0
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "media_write"); err != nil {
			return err
		}
		rows, err := tx.QueryPage(ctx, "creative_uploads", "id", "state IN ('created','uploading','verifying') AND expires_at<=clock_timestamp() AND (lease_until IS NULL OR lease_until<=clock_timestamp())", []store.OrderBy{{Column: "expires_at"}}, limit, 0)
		if err != nil {
			return err
		}
		ids := []string{}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
		}
		rows.Close()
		for _, id := range ids {
			u, err := lockUpload(ctx, tx, id)
			if err != nil {
				return err
			}
			if err := s.finish(ctx, tx, u, "expired", "expired"); err != nil {
				return err
			}
			swept++
		}
		_, err = tx.Update(ctx, "creative_upload_candidates", "state='expired',content_id=NULL,content_revision_id=NULL,revision=revision+1,updated_at=clock_timestamp()", "state='pending' AND expires_at<=clock_timestamp()")
		return err
	})
	return swept, err
}
