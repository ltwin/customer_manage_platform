package creativemedia

import (
	"context"
	"errors"
	"net/url"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type TileTicket struct {
	ID      string    `json:"tile_id"`
	URL     string    `json:"url"`
	Expires time.Time `json:"expires_at"`
}

const readableTile = `state='ready' AND EXISTS (SELECT 1 FROM creative_blobs b WHERE b.account_id=$1 AND b.id=creative_image_tiles.blob_id AND b.state='ready')
 AND (staged_expires_at>clock_timestamp() OR EXISTS(SELECT 1 FROM creative_image_manifest_tiles mt JOIN creative_image_document_manifests dm USING(account_id,manifest_id)
 WHERE mt.account_id=$1 AND mt.tile_id=creative_image_tiles.id))`

func (s *Service) TileTickets(ctx context.Context, scope store.AccountScope, ids []string) ([]TileTicket, error) {
	if len(ids) < 1 || len(ids) > 256 {
		return nil, creativeops.ErrValidation
	}
	var out []TileTicket
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, "creative_image_tiles", "id", "id=ANY($2) AND "+readableTile, ids)
		if err != nil {
			return err
		}
		defer rows.Close()
		found := map[string]bool{}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			found[id] = true
		}
		if err := rows.Err(); err != nil {
			return err
		}
		expires := time.Now().UTC().Truncate(time.Second).Add(10 * time.Minute)
		for _, id := range ids {
			if !found[id] {
				return creativecontent.ErrNotFound
			}
			token := s.tickets.sign(ticketClaims{Account: scope.AccountID(), Revision: id, Purpose: "image_tile", ExpiresAt: expires.Unix()})
			out = append(out, TileTicket{id, "/api/v1/creative/image-tiles/" + url.PathEscape(id) + "?ticket=" + url.QueryEscape(token), expires})
		}
		return nil
	})
	return out, err
}
func (s *Service) OpenTile(ctx context.Context, scopeFor func(string) store.AccountScope, id, token string) (*Stream, store.AccountScope, error) {
	c, err := s.tickets.verify(token, time.Now())
	if err != nil || c.Purpose != "image_tile" || c.Revision != id {
		return nil, store.AccountScope{}, ErrTicket
	}
	scope := scopeFor(c.Account)
	pin := "crpin_" + uuid.NewString()
	var blob, key, version string
	var size int64
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "creative_image_tiles", "blob_id", "id=$2 AND "+readableTile, id).Scan(&blob); err != nil {
			return err
		}
		if err := tx.QueryRowForShare(ctx, "creative_blobs", "object_key,object_version,byte_size", "id=$2 AND state='ready' AND storage_driver=$3 AND bucket=$4", blob, s.adapter.Driver(), s.adapter.Bucket()).Scan(&key, &version, &size); err != nil {
			return err
		}
		if time.Now().Unix() >= c.ExpiresAt {
			return ErrTicket
		}
		return tx.Insert(ctx, "creative_blob_read_pins", []string{"id", "blob_id", "owner_kind", "expires_at"}, pin, blob, "display", time.Now().Add(s.cfg.ReadPinTTL))
	})
	if errors.Is(err, store.ErrNoRows) {
		err = creativecontent.ErrNotFound
	}
	if err != nil {
		return nil, scope, err
	}
	body, stat, err := s.adapter.OpenVersion(ctx, key, version, nil)
	if err != nil {
		return nil, scope, err
	}
	if time.Now().Unix() >= c.ExpiresAt {
		_ = body.Close()
		return nil, scope, ErrTicket
	}
	if stat.Size != size {
		_ = body.Close()
		return nil, scope, creativecontent.ErrNotFound
	}
	return &Stream{Body: body, Mime: "application/octet-stream", Size: size, ETag: blob + ":" + version, PinID: pin, CacheUntil: time.Unix(c.ExpiresAt, 0)}, scope, nil
}
