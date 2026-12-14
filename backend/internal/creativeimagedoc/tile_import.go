package creativeimagedoc

import (
	"context"
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Only one full-size source per API process. Other imports can always use
// the independent client pipeline. No detached work survives cancellation.
var sourceSlot = make(chan struct{}, 1)

const MaxSourceBytes = 50 << 20

func requireImport(ctx context.Context, tx store.TxAccountScope, doc string) error {
	if err := tx.RequireCreativeCapability(ctx, "media_write"); err != nil {
		return err
	}
	head, err := creativedocument.ReadHeadInTx(ctx, tx, doc, TypeKey)
	if err != nil {
		return err
	}
	if head.TrashedAt != nil {
		return creativedocument.ErrNotFound
	}
	return nil
}

func (s TileUploads) readSource(ctx context.Context, scope store.AccountScope, revision string, body io.Reader) ([]byte, error) {
	if revision != "" {
		if n, err := io.Copy(io.Discard, io.LimitReader(body, 1)); n != 0 || err != nil {
			return nil, creativeops.ErrValidation
		}
		stream, err := s.Media.OpenImageOriginal(ctx, scope, revision)
		if errors.Is(err, creativecontent.ErrNotFound) {
			return nil, errSourceFallback
		}
		if err != nil {
			return nil, err
		}
		defer func() { _ = stream.Body.Close() }()
		if !strings.HasPrefix(stream.Mime, "image/") || stream.Size > MaxSourceBytes {
			return nil, errSourceFallback
		}
		body = stream.Body
	}
	data, err := io.ReadAll(io.LimitReader(body, MaxSourceBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > MaxSourceBytes {
		return nil, creativemedia.ErrSizeLimit
	}
	if len(data) == 0 {
		return nil, creativeops.ErrValidation
	}
	return data, nil
}

// ImportSource is a content-addressed cache fill, never a document mutation.
// The caller looks up its own descriptors again before creating a manifest.
func (s TileUploads) ImportSource(ctx context.Context, scope store.AccountScope, doc, digest, revision string, body io.Reader) (bool, error) {
	if raw, err := hex.DecodeString(digest); err != nil || len(raw) != 32 || strings.ToLower(digest) != digest {
		return false, creativeops.ErrValidation
	}
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error { return requireImport(ctx, tx, doc) }); err != nil {
		return false, err
	}
	select {
	case sourceSlot <- struct{}{}:
		defer func() { <-sourceSlot }()
	default:
		return false, nil
	}
	data, err := s.readSource(ctx, scope, revision, body)
	if errors.Is(err, errSourceFallback) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	tiles, err := decodeSource(ctx, data, digest)
	if errors.Is(err, errSourceFallback) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	err = runTileBatch(ctx, len(tiles), func(i int) error {
		return s.stageSourceTile(ctx, scope, doc, tiles[i])
	})
	return err == nil, err
}

// Reserve and claim in one short transaction. There is no multipart object
// to clean. A crash still leaves a normal verifying upload for the GC sweep.
func (s TileUploads) stageSourceTile(ctx context.Context, scope store.AccountScope, doc string, t sourceTile) error {
	var u tileSession
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := requireImport(ctx, tx, doc); err != nil {
			return err
		}
		in := TileUploadInput{t.TileDescriptor, len(t.wire)}
		res, err := s.prepareUpload(ctx, tx, doc, uuid.NewString(), 0, in)
		if err != nil || res.UploadID == "" {
			return err
		}
		u, err = loadUpload(ctx, tx, res.UploadID)
		if err != nil {
			return err
		}
		if err = s.beginVerification(ctx, tx, &u); err != nil {
			return err
		}
		_, err = tx.Update(ctx, "creative_image_tile_uploads", "staging_cleaned_at=clock_timestamp()", "id=$2", u.ID)
		return err
	})
	if err != nil || u.ID == "" {
		return err
	}
	if err = s.publishTile(ctx, scope, &u, t.wire); err == nil {
		return nil
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return errors.Join(err, failVerification(cleanup, scope, u))
}
