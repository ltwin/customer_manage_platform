package creativeimagedoc

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Never hold the document/account transaction over object I/O. The frozen
// inputs come from the server planner; a successful check alone grants no
// right to adopt a candidate. Adoption must check the live event sequence,
// grants, and tile holds in its own transaction.
type candidateReader struct {
	service TileUploads
	scope   store.AccountScope
	format  string
	reads   int
}

type candidateTile struct {
	TileDescriptor
	key, version string
	size         int
}

func (r *candidateReader) tile(ctx context.Context, id string, box Bounds, format string) (candidateTile, error) {
	var tile candidateTile
	err := r.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var blob string
		if err := tx.QueryRow(ctx, "creative_image_tiles", "tile_hash,pixel_format,width,height,blob_id", "id=$2 AND "+liveTile, id).Scan(&tile.Hash, &tile.Format, &tile.Width, &tile.Height, &blob); err != nil {
			return err
		}
		if tile.Format != format || tile.Width != box.Width || tile.Height != box.Height {
			return ErrResolutionStale
		}
		storage := r.service.Media.TileStorage()
		return tx.QueryRow(ctx, "creative_blobs", "object_key,object_version,byte_size", "id=$2 AND storage_driver=$3 AND bucket=$4 AND state='ready'", blob, storage.Driver(), storage.Bucket()).Scan(&tile.key, &tile.version, &tile.size)
	})
	if errors.Is(err, store.ErrNoRows) {
		return tile, creativedocument.ErrNotFound
	}
	return tile, err
}

func (r *candidateReader) read(ctx context.Context, id string, box Bounds, dst []byte) (int, error) {
	return r.readFormat(ctx, id, box, dst, r.format)
}

func (r *candidateReader) readFormat(ctx context.Context, id string, box Bounds, dst []byte, format string) (int, error) {
	if r.reads >= 8*maxManifestSlots {
		return 0, creativedocument.ErrSizeLimit
	}
	r.reads++
	tile, err := r.tile(ctx, id, box, format)
	if err != nil {
		return 0, err
	}
	body, stat, err := r.service.Media.TileStorage().OpenVersion(ctx, tile.key, tile.version, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = body.Close() }()
	if stat.Size != int64(tile.size) {
		return 0, ErrResolutionStale
	}
	if err = decodeVerifiedTile(body, tile.size, tile.TileDescriptor, dst); err != nil {
		return 0, err
	}
	return len(dst), ctx.Err()
}

func (r *candidateReader) manifest(ctx context.Context, id string) (Manifest, error) {
	m, err := ReadManifests(ctx, r.scope, []string{id})
	return m[id], err
}

// One active verifier bounds the process-wide decode and comparison
// scratch, including the compressed input. Waiting callers can cancel.
var candidateSlot = make(chan struct{}, 1)

// Compare each intersection to the raw pixel hash certified at upload.
// Missing candidate slots must equal the exact default at every byte.
// The final manifest check covers even untouched slots and edge bounds.
func (s TileUploads) VerifyPixelCandidate(ctx context.Context, scope store.AccountScope, m PixelMerge, candidate string, protect func(context.Context, Bounds, []byte) error) error {
	return s.VerifyReviewedPixels(ctx, scope, m, candidate, "", protect)
}

// VerifyReviewedPixels requires a trusted, frozen region root to resolve
// contested pixels. The caller binds that root to the authorized canvas,
// face and decision. An absent region cannot resolve any conflict.
func (s TileUploads) VerifyReviewedPixels(ctx context.Context, scope store.AccountScope, m PixelMerge, candidate, region string, protect func(context.Context, Bounds, []byte) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case candidateSlot <- struct{}{}:
		defer func() { <-candidateSlot }()
	case <-ctx.Done():
		return ctx.Err()
	}
	reader := candidateReader{service: s, scope: scope, format: m.Format}
	access := PixelAccess{ReadTile: reader.read, Manifest: reader.manifest, Protect: protect}
	var actual Manifest
	slots, err := access.slots(ctx, candidate, m.Format, &actual)
	if err != nil {
		return err
	}
	if region != "" {
		selection := PixelAccess{Manifest: reader.manifest, ReadTile: func(ctx context.Context, id string, box Bounds, dst []byte) (int, error) {
			return reader.readFormat(ctx, id, box, dst, "r8")
		}}
		access.review, err = selection.reviewRegion(ctx, region, m.OffsetX, m.OffsetY)
		if err != nil {
			return err
		}
	}
	access.Compare = func(ctx context.Context, box Bounds, raw, conflicts []byte) (string, error) {
		if slices.Contains(conflicts, 255) {
			return "", ErrResolutionStale
		}
		if actual.Edge == 0 {
			return "", nil
		}
		coord := Coordinate{(box.X - actual.Bounds.X) / actual.Edge, (box.Y - actual.Bounds.Y) / actual.Edge}
		if want, ok := actual.slotBounds(coord); !ok || want != box {
			return "", ErrResolutionStale
		}
		id := slots[coord]
		if id == "" {
			return "", nil
		}
		tile, err := reader.tile(ctx, id, box, m.Format)
		if err != nil {
			return "", err
		}
		hash := sha256.Sum256(raw)
		if tile.Hash != hex.EncodeToString(hash[:]) {
			return "", ErrResolutionStale
		}
		return id, nil
	}
	expected, count, err := ResolvePixelFace(ctx, m, access)
	if err != nil {
		return err
	}
	if count != 0 || actual.Bounds != expected.Bounds || actual.Edge != expected.Edge || actual.Format != expected.Format || !slices.Equal(expected.Tiles, slots.manifest(actual).Tiles) {
		return ErrResolutionStale
	}
	return ctx.Err()
}
