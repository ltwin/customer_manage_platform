package creativeimagedoc

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

type TileUploads struct{ Media *creativemedia.Service }
type TileUploadInput struct {
	TileDescriptor
	Size int `json:"declared_size"`
}
type TileResult struct {
	Status   string                         `json:"status"`
	TileID   string                         `json:"tile_id,omitempty"`
	UploadID string                         `json:"upload_id,omitempty"`
	Part     *versionedfs.PartAuthorization `json:"part,omitempty"`
}
type tileBatch struct {
	Items []TileResult `json:"items"`
}
type uploadRequest struct {
	DocumentID string            `json:"document_id"`
	Items      []TileUploadInput `json:"items"`
}
type CompleteRequest struct {
	IDs []string `json:"upload_ids"`
}

func (d TileDescriptor) valid() bool {
	_, channels := d.channels()
	decoded, err := hex.DecodeString(d.Hash)
	return err == nil && len(decoded) == 32 && strings.ToLower(d.Hash) == d.Hash && channels > 0 && d.Width > 0 && d.Width <= 512 && d.Height > 0 && d.Height <= 512
}

const tileKey = "tile_hash=$2 AND pixel_format=$3 AND width=$4 AND height=$5"

func (d TileDescriptor) keyArgs() []any { return []any{d.Hash, d.Format, d.Width, d.Height} }

// lookup is conservative in the last five minutes. A writer can renew that
// same tile under the account lock before giving the client its id.
func LookupTiles(ctx context.Context, scope store.AccountScope, doc string, items []TileDescriptor) ([]TileResult, error) {
	if len(items) < 1 || len(items) > 256 {
		return nil, creativeops.ErrValidation
	}
	hashes := make([]string, len(items))
	for i, d := range items {
		if !d.valid() {
			return nil, creativeops.ErrValidation
		}
		hashes[i] = d.Hash
	}
	results := make([]TileResult, len(items))
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		if _, err := creativedocument.ReadHeadInSnapshot(ctx, tx, doc, TypeKey); err != nil {
			return err
		}
		matched := map[TileDescriptor]TileResult{}
		if err := lookupStates(ctx, tx, hashes, false, matched); err != nil {
			return err
		}
		if err := lookupStates(ctx, tx, hashes, true, matched); err != nil {
			return err
		}
		for i, d := range items {
			v, ok := matched[d]
			if !ok {
				v.Status = "missing"
			}
			results[i] = v
		}
		return nil
	})
	return results, err
}

// Fetch all formats and edge dimensions for these account-local hashes in
// two indexed reads, then project results back to the caller's order.
func lookupStates(ctx context.Context, tx store.ReadTxAccountScope, hashes []string, ready bool, matched map[TileDescriptor]TileResult) error {
	table, cond := "creative_image_tile_uploads", "state IN ('created','uploading','verifying') AND expires_at>clock_timestamp()"
	if ready {
		table = "creative_image_tiles"
		cond = readyTile + " AND (staged_expires_at>clock_timestamp()+interval '5 minutes' OR " + historicalTile + ")"
	}
	rows, err := tx.Query(ctx, table, "id,tile_hash,pixel_format,width,height", "tile_hash=ANY($2) AND "+cond, hashes)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var d TileDescriptor
		if err := rows.Scan(&id, &d.Hash, &d.Format, &d.Width, &d.Height); err != nil {
			return err
		}
		result := TileResult{Status: "verifying"}
		if ready {
			result = TileResult{Status: "ready", TileID: id}
		}
		matched[d] = result
	}
	return rows.Err()
}

func reusableTile(ctx context.Context, tx store.TxAccountScope, d TileDescriptor) (string, error) {
	var id string
	err := tx.QueryRow(ctx, "creative_image_tiles", "id", tileKey+" AND "+liveTile, d.keyArgs()...).Scan(&id)
	if err == nil {
		_, err = tx.Update(ctx, "creative_image_tiles", "staged_expires_at=clock_timestamp()+interval '24 hours'", "id=$2 AND staged_expires_at<clock_timestamp()+interval '1 hour' AND NOT "+historicalTile, id)
		return id, err
	}
	if !errors.Is(err, store.ErrNoRows) {
		return "", err
	}
	// Retire the key immediately. The collector rechecks outstanding read pins
	// and the quota before deleting this blob, even if a new tile has won.
	var blob string
	cond := tileKey + " AND state='ready' AND staged_expires_at<=clock_timestamp() AND NOT " + historicalTile
	err = tx.QueryRowForUpdate(ctx, "creative_image_tiles", "blob_id", cond, d.keyArgs()...).Scan(&blob)
	if errors.Is(err, store.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if _, err = tx.Update(ctx, "creative_image_tiles", "state='deleting'", "blob_id=$2", blob); err != nil {
		return "", err
	}
	err = creativemedia.RetireTileBlobInTx(ctx, tx, blob)
	return "", err
}

func cmdOutcome(v any) (creativeops.Outcome, error) {
	b, err := json.Marshal(v)
	return creativeops.Outcome{HTTPStatus: 200, ResultKind: "image_document", Response: b}, err
}
func prepareCommand[T any](ctx context.Context, scope store.AccountScope, c creativeops.Command, key, capability string, run func(store.TxAccountScope, T) (creativeops.Outcome, error)) (creativeops.Receipt, error) {
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{Key: key, Capability: capability, Validate: func(raw json.RawMessage) error { var in T; return creativeops.Decode(raw, &in) }, Apply: func(ctx context.Context, tx store.TxAccountScope, raw json.RawMessage) (creativeops.Outcome, error) {
		var in T
		if err := creativeops.Decode(raw, &in); err != nil {
			return creativeops.Outcome{}, err
		}
		return run(tx, in)
	}}, c)
}

// Keep object-storage round trips outside the account write barrier. Every
// job takes its own short transactions. On failure, drain in-flight jobs
// before the caller compensates reservations or retries the ordered batch.
const tileBatchConcurrency = 4

func runTileBatch(ctx context.Context, count int, run func(int) error) error {
	if count == 1 {
		return run(0)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	var firstErr error
	next := 0
	for range min(count, tileBatchConcurrency) {
		wg.Go(func() {
			for {
				mu.Lock()
				if firstErr != nil || next == count || ctx.Err() != nil {
					mu.Unlock()
					return
				}
				i := next
				next++
				mu.Unlock()
				if err := run(i); err != nil {
					mu.Lock()
					if firstErr == nil {
						firstErr = err
					}
					mu.Unlock()
					return
				}
			}
		})
	}
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	return ctx.Err()
}

func (s TileUploads) Create(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	receipt, err := prepareCommand(ctx, scope, c, "image_tiles.create", "media_write", func(tx store.TxAccountScope, in uploadRequest) (creativeops.Outcome, error) {
		head, err := creativedocument.ReadHeadInTx(ctx, tx, in.DocumentID, TypeKey)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if head.TrashedAt != nil || len(in.Items) < 1 || len(in.Items) > 64 {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		results := make([]TileResult, len(in.Items))
		for i, d := range in.Items {
			results[i], err = s.prepareUpload(ctx, tx, in.DocumentID, c.OperationID, i, d)
			if err != nil {
				return creativeops.Outcome{}, err
			}
		}
		return cmdOutcome(tileBatch{results})
	})
	if err != nil {
		return receipt, err
	}
	var result tileBatch
	if err = json.Unmarshal(receipt.Outcome.Response, &result); err != nil {
		return receipt, err
	}
	err = runTileBatch(ctx, len(result.Items), func(i int) error {
		id := result.Items[i].UploadID
		if id == "" {
			return nil
		}
		res, e := s.authorize(ctx, scope, id)
		if e == nil {
			result.Items[i] = res
		}
		return e
	})
	if err != nil {
		for _, pending := range result.Items {
			if pending.UploadID != "" {
				err = errors.Join(err, s.cancelInit(ctx, scope, pending.UploadID))
			}
		}
		return receipt, err
	}
	receipt.Outcome.Response, err = json.Marshal(result)
	return receipt, err
}
func (s TileUploads) prepareUpload(ctx context.Context, tx store.TxAccountScope, doc, op string, i int, d TileUploadInput) (TileResult, error) {
	if !d.valid() || d.Size <= tileHeaderSize || d.Size > maxTileBytes {
		return TileResult{}, creativeops.ErrValidation
	}
	id, err := reusableTile(ctx, tx, d.TileDescriptor)
	if err != nil {
		return TileResult{}, err
	}
	if id != "" {
		return TileResult{Status: "ready", TileID: id}, nil
	}
	if err = s.Media.ReserveTileBytes(ctx, tx, int64(d.Size)); err != nil {
		return TileResult{}, err
	}
	id = "cimgtu_" + uuid.NewString()
	key := "creative-v2/" + tx.AccountID() + "/staging/tile-" + id + "/payload"
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return TileResult{}, err
	}
	err = tx.Insert(ctx, "creative_image_tile_uploads", []string{"id", "document_id", "operation_id", "item_index", "tile_hash", "pixel_format", "width", "height", "declared_size", "reserved_bytes", "state", "staging_key", "expires_at"}, id, doc, op, i, d.Hash, d.Format, d.Width, d.Height, d.Size, d.Size, "created", key, now.Add(24*time.Hour))
	return TileResult{Status: "created", UploadID: id}, err
}

type tileSession struct {
	TileUploadInput
	ID, State, Key                 string
	Session, Version, Blob, Winner *string
	Epoch                          int64
	Reserved                       int
	Expires                        time.Time
}

func loadUpload(ctx context.Context, tx store.TxAccountScope, id string) (tileSession, error) {
	u := tileSession{ID: id}
	err := tx.QueryRowForUpdate(ctx, "creative_image_tile_uploads", "tile_hash,pixel_format,width,height,declared_size,state,staging_key,multipart_id,staging_version,blob_id,tile_id,execution_epoch,reserved_bytes,expires_at", "id=$2", id).Scan(&u.Hash, &u.Format, &u.Width, &u.Height, &u.Size, &u.State, &u.Key, &u.Session, &u.Version, &u.Blob, &u.Winner, &u.Epoch, &u.Reserved, &u.Expires)
	if errors.Is(err, store.ErrNoRows) {
		return u, creativedocument.ErrNotFound
	}
	return u, err
}
func withUpload(ctx context.Context, scope store.AccountScope, id string, f func(store.TxAccountScope, tileSession) error) error {
	return scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "media_write"); err != nil {
			return err
		}
		u, err := loadUpload(ctx, tx, id)
		if err != nil {
			return err
		}
		return f(tx, u)
	})
}
func (s TileUploads) authorize(ctx context.Context, scope store.AccountScope, id string) (TileResult, error) {
	var u tileSession
	err := withUpload(ctx, scope, id, func(_ store.TxAccountScope, stored tileSession) error { u = stored; return nil })
	if err != nil {
		return TileResult{}, err
	}
	if u.Winner != nil {
		return TileResult{Status: "ready", TileID: *u.Winner, UploadID: id}, nil
	}
	if !time.Now().Before(u.Expires) || u.State != "created" && u.State != "uploading" {
		return TileResult{}, creativemedia.ErrState
	}
	a := s.Media.TileStorage()
	if u.Session == nil {
		session, err := a.InitMultipart(ctx, u.Key, "application/octet-stream")
		if err != nil {
			return TileResult{}, err
		}
		used := false
		err = withUpload(ctx, scope, id, func(tx store.TxAccountScope, current tileSession) error {
			if current.State == "uploading" && current.Session != nil {
				u = current
				return nil
			}
			if current.State != "created" || current.Epoch != u.Epoch {
				return creativemedia.ErrState
			}
			_, err := tx.Update(ctx, "creative_image_tile_uploads", "multipart_id=$3,state='uploading'", "id=$2", id, session)
			u.Session = &session
			used = err == nil
			return err
		})
		if !used || err != nil {
			err = errors.Join(err, a.AbortMultipart(ctx, u.Key, session))
		}
		if err != nil {
			return TileResult{}, err
		}
	}
	part, err := a.AuthorizePart(ctx, u.Key, *u.Session, 1, time.Now().Add(10*time.Minute))
	return TileResult{Status: "uploading", UploadID: id, Part: &part}, err
}

func releaseUpload(ctx context.Context, tx store.TxAccountScope, u tileSession, state string) error {
	if _, err := tx.Update(ctx, "creative_image_tile_uploads", "state=$3,reserved_bytes=0,execution_epoch=execution_epoch+1", "id=$2", u.ID, state); err != nil {
		return err
	}
	_, err := tx.Update(ctx, "creative_media_quotas", "reserved_bytes=reserved_bytes-$2,revision=revision+1", "", u.Reserved)
	return err
}
func (s TileUploads) cancelInit(ctx context.Context, scope store.AccountScope, id string) error {
	var u tileSession
	err := withUpload(ctx, scope, id, func(tx store.TxAccountScope, v tileSession) error {
		if v.State != "uploading" && v.State != "created" {
			return nil
		}
		u = v
		return releaseUpload(ctx, tx, v, "failed")
	})
	if err == nil && u.Session != nil {
		err = s.Media.TileStorage().AbortMultipart(ctx, u.Key, *u.Session)
	}
	return err
}

func (s TileUploads) Complete(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	receipt, err := prepareCommand(ctx, scope, c, "image_tiles.complete", "media_write", func(tx store.TxAccountScope, in CompleteRequest) (creativeops.Outcome, error) {
		if len(in.IDs) < 1 || len(in.IDs) > 64 {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		ids := slices.Clone(in.IDs)
		slices.Sort(ids)
		if len(slices.Compact(ids)) != len(in.IDs) {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		for _, id := range ids {
			if _, err := loadUpload(ctx, tx, id); err != nil {
				return creativeops.Outcome{}, err
			}
		}
		return cmdOutcome(in)
	})
	if err != nil {
		return receipt, err
	}
	var ids CompleteRequest
	if err := json.Unmarshal(receipt.Outcome.Response, &ids); err != nil {
		return receipt, err
	}
	res := tileBatch{Items: make([]TileResult, len(ids.IDs))}
	err = runTileBatch(ctx, len(ids.IDs), func(i int) error {
		v, e := s.completeOne(ctx, scope, ids.IDs[i])
		res.Items[i] = v
		return e
	})
	if err != nil {
		return receipt, err
	}
	receipt.Outcome.Response, err = json.Marshal(res)
	return receipt, err
}
