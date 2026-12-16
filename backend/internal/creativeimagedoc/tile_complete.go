package creativeimagedoc

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func blobKey(account, blob string) string {
	return "creative-v2/" + account + "/blobs/" + blob + "/original"
}
func (s TileUploads) claim(ctx context.Context, scope store.AccountScope, id string) (tileSession, error) {
	var u tileSession
	err := withUpload(ctx, scope, id, func(tx store.TxAccountScope, stored tileSession) error {
		u = stored
		if u.State == "completed" {
			return nil
		}
		if (u.State != "uploading" && u.State != "verifying") || !time.Now().Before(u.Expires) || u.Session == nil {
			return creativemedia.ErrState
		}
		return s.beginVerification(ctx, tx, &u)
	})
	return u, err
}

func (s TileUploads) beginVerification(ctx context.Context, tx store.TxAccountScope, u *tileSession) error {
	if u.Blob == nil {
		blob := "ccbl_" + uuid.NewString()
		u.Blob = &blob
		a := s.Media.TileStorage()
		// The compressed-byte digest is finalized after verification; the
		// verifying blob is never served.
		if err := tx.Insert(ctx, "creative_blobs", []string{"id", "storage_driver", "bucket", "object_key", "sha256", "byte_size", "mime", "width", "height"}, blob, a.Driver(), a.Bucket(), blobKey(tx.AccountID(), blob), "sha256-"+u.Hash, u.Size, "application/octet-stream", u.Width, u.Height); err != nil {
			return err
		}
	}
	u.Epoch++
	_, err := tx.Update(ctx, "creative_image_tile_uploads", "state='verifying',execution_epoch=$3,blob_id=$4", "id=$2", u.ID, u.Epoch, *u.Blob)
	return err
}
func (s TileUploads) recoverStaging(ctx context.Context, u tileSession) (string, error) {
	if u.Version != nil {
		return *u.Version, nil
	}
	a := s.Media.TileStorage()
	parts, err := a.ListParts(ctx, u.Key, *u.Session)
	if err == nil && len(parts) == 1 && parts[0].Number == 1 && parts[0].Size == int64(u.Size) {
		var version string
		version, err = a.CompleteMultipart(ctx, u.Key, *u.Session, parts)
		if err == nil {
			return version, nil
		}
	}
	// A completed local session can still list its parts. Both drivers can
	// report failure after persisting the object; reconcile the fixed version.
	stat, statErr := a.StatCurrent(ctx, u.Key)
	if statErr == nil && stat.Size == int64(u.Size) {
		return stat.Version, nil
	}
	if err != nil {
		return "", err
	}
	return "", creativeops.ErrValidation
}
func (s TileUploads) readWire(ctx context.Context, u tileSession, version string) ([]byte, error) {
	body, stat, err := s.Media.TileStorage().OpenVersion(ctx, u.Key, version, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = body.Close() }()
	if stat.Size != int64(u.Size) {
		return nil, creativeops.ErrValidation
	}
	wire, err := io.ReadAll(io.LimitReader(body, int64(u.Size)+1))
	if err != nil {
		return nil, err
	}
	if len(wire) != u.Size {
		return nil, creativeops.ErrValidation
	}
	if err := verifyTile(bytes.NewReader(wire), u.Size, u.TileDescriptor); err != nil {
		return nil, creativeops.ErrValidation
	}
	return wire, nil
}
func (s TileUploads) publish(ctx context.Context, account string, u tileSession, wire []byte) (string, error) {
	a := s.Media.TileStorage()
	key := blobKey(account, *u.Blob)
	// A multipart completion may be replaying a published version. Direct
	// imports always own a fresh UUID, so skip a remote HEAD on every tile.
	if u.Session != nil {
		stat, err := a.StatCurrent(ctx, key)
		if err == nil && stat.Size == int64(u.Size) {
			return stat.Version, nil
		}
		if err != nil && !errors.Is(err, versionedfs.ErrNotFound) {
			return "", err
		}
	}
	version, err := a.PublishVerified(ctx, key, bytes.NewReader(wire), int64(u.Size), "application/octet-stream")
	if err != nil {
		if stat, e := a.StatCurrent(ctx, key); e == nil && stat.Size == int64(u.Size) {
			return stat.Version, nil
		}
	}
	return version, err
}

func (s TileUploads) completeOne(ctx context.Context, scope store.AccountScope, id string) (TileResult, error) {
	u, err := s.claim(ctx, scope, id)
	if err != nil {
		return TileResult{}, err
	}
	if u.State == "completed" {
		return s.cleanupCompleted(ctx, u)
	}
	version, err := s.recoverStaging(ctx, u)
	if errors.Is(err, creativeops.ErrValidation) {
		return TileResult{}, errors.Join(err, s.reject(ctx, scope, u))
	}
	if err != nil {
		return TileResult{}, err
	}
	err = withUpload(ctx, scope, id, func(tx store.TxAccountScope, current tileSession) error {
		if current.Epoch != u.Epoch || current.State != "verifying" {
			return creativemedia.ErrState
		}
		_, err := tx.Update(ctx, "creative_image_tile_uploads", "staging_version=$3", "id=$2", id, version)
		return err
	})
	if err != nil {
		return TileResult{}, err
	}
	u.Version = &version
	wire, err := s.readWire(ctx, u, version)
	if errors.Is(err, creativeops.ErrValidation) {
		return TileResult{}, errors.Join(err, s.reject(ctx, scope, u))
	}
	if err != nil {
		return TileResult{}, err
	}
	err = s.publishTile(ctx, scope, &u, wire)
	if err != nil {
		return TileResult{}, err
	}
	return s.cleanupCompleted(ctx, u)
}
func (s TileUploads) publishTile(ctx context.Context, scope store.AccountScope, u *tileSession, wire []byte) error {
	object, err := s.publish(ctx, scope.AccountID(), *u, wire)
	if err != nil {
		return err
	}
	digest := fmt.Sprintf("sha256-%x", sha256.Sum256(wire))
	return withUpload(ctx, scope, u.ID, func(tx store.TxAccountScope, current tileSession) error {
		if current.Winner != nil {
			*u = current
			return nil
		}
		if current.Epoch != u.Epoch || current.State != "verifying" || !time.Now().Before(current.Expires) {
			return creativemedia.ErrState
		}
		winner, err := settleTile(ctx, tx, current, object, digest)
		u.Winner = &winner
		return err
	})
}

func (s TileUploads) cleanupCompleted(ctx context.Context, u tileSession) (TileResult, error) {
	if u.Version != nil {
		if err := s.Media.TileStorage().DeleteExact(ctx, u.Key, *u.Version); err != nil {
			return TileResult{}, err
		}
	}
	return TileResult{Status: "ready", UploadID: u.ID, TileID: *u.Winner}, nil
}
func (s TileUploads) reject(ctx context.Context, scope store.AccountScope, u tileSession) error {
	err := failVerification(ctx, scope, u)
	if err != nil {
		return err
	}
	a := s.Media.TileStorage()
	if u.Version != nil {
		return a.DeleteExact(ctx, u.Key, *u.Version)
	}
	if err = a.AbortMultipartAtKey(ctx, u.Key); err != nil {
		return err
	}
	stat, err := a.StatCurrent(ctx, u.Key)
	if errors.Is(err, versionedfs.ErrNotFound) {
		return nil
	}
	if err == nil {
		err = a.DeleteExact(ctx, u.Key, stat.Version)
	}
	return err
}
func settleTile(ctx context.Context, tx store.TxAccountScope, u tileSession, object, digest string) (string, error) {
	winner, err := reusableTile(ctx, tx, u.TileDescriptor)
	if err != nil {
		return "", err
	}
	var charge int
	if winner == "" {
		winner = "cimgt_" + uuid.NewString()
		charge = u.Size
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return "", err
		}
		if err := tx.Insert(ctx, "creative_image_tiles", []string{"id", "blob_id", "tile_hash", "pixel_format", "width", "height", "state", "staged_expires_at"}, winner, *u.Blob, u.Hash, u.Format, u.Width, u.Height, "ready", now.Add(24*time.Hour)); err != nil {
			return "", err
		}
		_, err = tx.Update(ctx, "creative_blobs", "state='ready',verified_at=$3,quota_booked_at=$3,object_version=$4,sha256=$5", "id=$2", *u.Blob, now, object, digest)
		if err != nil {
			return "", err
		}
	} else {
		_, err = tx.Update(ctx, "creative_blobs", "state='deleting',delete_after=clock_timestamp()+interval '20 minutes',object_version=$3,sha256=$4", "id=$2", *u.Blob, object, digest)
		if err != nil {
			return "", err
		}
	}
	if _, err := tx.Update(ctx, "creative_media_quotas", "reserved_bytes=reserved_bytes-$2,stored_bytes=stored_bytes+$3,revision=revision+1", "", u.Reserved, charge); err != nil {
		return "", err
	}
	_, err = tx.Update(ctx, "creative_image_tile_uploads", "state='completed',reserved_bytes=0,tile_id=$3", "id=$2", u.ID, winner)
	return winner, err
}

func failVerification(ctx context.Context, scope store.AccountScope, u tileSession) error {
	return withUpload(ctx, scope, u.ID, func(tx store.TxAccountScope, current tileSession) error {
		if current.Epoch != u.Epoch || current.State != "verifying" {
			return creativemedia.ErrState
		}
		if _, err := tx.Update(ctx, "creative_blobs", "state='deleting',delete_after=clock_timestamp()+interval '20 minutes'", "id=$2 AND quota_booked_at IS NULL", *u.Blob); err != nil {
			return err
		}
		return releaseUpload(ctx, tx, current, "failed")
	})
}
