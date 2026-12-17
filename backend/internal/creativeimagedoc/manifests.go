package creativeimagedoc

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type Bounds struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

type Coordinate struct {
	X int `json:"tx"`
	Y int `json:"ty"`
}
type Slot struct {
	Coordinate
	TileID string `json:"tile_id"`
}
type Manifest struct {
	Edge   int    `json:"tile_edge"`
	Format string `json:"pixel_format"`
	Bounds Bounds `json:"bounds"`
	Tiles  []Slot `json:"tiles"`
}
type ManifestInput struct {
	DocumentID string       `json:"document_id"`
	Base       string       `json:"base_manifest_id,omitempty"`
	Edge       int          `json:"tile_edge"`
	Format     string       `json:"pixel_format"`
	Bounds     Bounds       `json:"bounds"`
	Put        []Slot       `json:"put"`
	Remove     []Coordinate `json:"remove"`
}

const historicalTile = `EXISTS (SELECT 1 FROM creative_image_manifest_tiles mt
 JOIN creative_image_document_manifests dm ON dm.account_id=mt.account_id AND dm.manifest_id=mt.manifest_id
 WHERE mt.account_id=$1 AND mt.tile_id=creative_image_tiles.id)`
const readyTile = `state='ready' AND EXISTS (SELECT 1 FROM creative_blobs b WHERE b.account_id=$1 AND b.id=creative_image_tiles.blob_id AND b.state='ready')`
const liveTile = readyTile + ` AND (staged_expires_at>clock_timestamp() OR ` + historicalTile + `)`
const maxManifestSlots = 4096

type manifestReader interface {
	Query(context.Context, string, string, string, ...any) (store.Rows, error)
	QueryRow(context.Context, string, string, string, ...any) store.Row
}

func readManifest(ctx context.Context, r manifestReader, id string) (Manifest, error) {
	var m Manifest
	err := r.QueryRow(ctx, "creative_image_manifests", "tile_edge,pixel_format,x,y,width,height", "id=$2", id).Scan(&m.Edge, &m.Format, &m.Bounds.X, &m.Bounds.Y, &m.Bounds.Width, &m.Bounds.Height)
	if errors.Is(err, store.ErrNoRows) {
		return m, creativedocument.ErrNotFound
	}
	if err != nil {
		return m, err
	}
	rows, err := r.Query(ctx, "creative_image_manifest_tiles", "tx,ty,tile_id", "manifest_id=$2", id)
	if err != nil {
		return m, err
	}
	defer rows.Close()
	m.Tiles = []Slot{}
	for rows.Next() {
		var s Slot
		if err := rows.Scan(&s.X, &s.Y, &s.TileID); err != nil {
			return m, err
		}
		m.Tiles = append(m.Tiles, s)
	}
	sortSlots(m.Tiles)
	return m, rows.Err()
}

func sortSlots(slots []Slot) {
	slices.SortFunc(slots, func(a, b Slot) int {
		if a.Y != b.Y {
			return cmp.Compare(a.Y, b.Y)
		}
		return cmp.Compare(a.X, b.X)
	})
}

func validateBounds(b Bounds) bool {
	return b.X >= -100000 && b.X <= 100000 && b.Y >= -100000 && b.Y <= 100000 && validDimensions(b.Width, b.Height)
}
func validDimensions(w, h int) bool {
	return w > 0 && h > 0 && w <= 20000 && h <= 20000 && int64(w)*int64(h) <= 10240*10240
}

func (in ManifestInput) assemble(base Manifest) (Manifest, error) {
	edge := in.Edge
	if edge == 0 {
		edge = 512
	}
	m := Manifest{Edge: edge, Format: in.Format, Bounds: in.Bounds, Tiles: []Slot{}}
	if edge != 256 && edge != 512 || !validateBounds(m.Bounds) || m.Format != "r8" && m.Format != "rgba8" {
		return m, creativeops.ErrValidation
	}
	if in.Base != "" && (base.Edge != edge || base.Format != m.Format) {
		return m, creativeops.ErrValidation
	}
	if len(in.Remove)+len(in.Put) > 2*maxManifestSlots {
		return m, creativedocument.ErrSizeLimit
	}
	slots := map[Coordinate]Slot{}
	for _, s := range base.Tiles {
		slots[s.Coordinate] = s
	}
	seen := map[Coordinate]bool{}
	for _, c := range in.Remove {
		if _, ok := slots[c]; !ok {
			return m, creativeops.ErrValidation
		}
		delete(slots, c)
		seen[c] = true
	}
	for _, s := range in.Put {
		if s.TileID == "" || seen[s.Coordinate] {
			return m, creativeops.ErrValidation
		}
		seen[s.Coordinate] = true
		slots[s.Coordinate] = s
	}
	if len(slots) > maxManifestSlots {
		return m, creativedocument.ErrSizeLimit
	}
	for _, s := range slots {
		m.Tiles = append(m.Tiles, s)
	}
	sortSlots(m.Tiles)
	return m, nil
}

// slotBounds returns the actual, possibly clipped, tile rectangle in the
// coordinate space of this manifest. Validate indices before multiplication.
func (m Manifest) slotBounds(c Coordinate) (Bounds, bool) {
	if m.Edge <= 0 || c.X < 0 || c.Y < 0 || c.X > (m.Bounds.Width-1)/m.Edge || c.Y > (m.Bounds.Height-1)/m.Edge {
		return Bounds{}, false
	}
	x, y := c.X*m.Edge, c.Y*m.Edge
	return Bounds{X: m.Bounds.X + x, Y: m.Bounds.Y + y, Width: min(m.Edge, m.Bounds.Width-x), Height: min(m.Edge, m.Bounds.Height-y)}, true
}

type storedTile struct {
	format        string
	width, height int
}

func checkSlots(ctx context.Context, tx store.TxAccountScope, m Manifest) error {
	if len(m.Tiles) == 0 {
		return nil
	}
	ids := make([]string, 0, len(m.Tiles))
	for _, s := range m.Tiles {
		ids = append(ids, s.TileID)
	}
	rows, err := tx.Query(ctx, "creative_image_tiles", "id,pixel_format,width,height", "id=ANY($2) AND "+liveTile, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	found := map[string]storedTile{}
	for rows.Next() {
		var id string
		var t storedTile
		if err := rows.Scan(&id, &t.format, &t.width, &t.height); err != nil {
			return err
		}
		found[id] = t
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, s := range m.Tiles {
		t, ok := found[s.TileID]
		if !ok {
			return creativedocument.ErrNotFound
		}
		box, valid := m.slotBounds(s.Coordinate)
		if !valid || t.format != m.Format || t.width != box.Width || t.height != box.Height {
			return creativeops.ErrValidation
		}
	}
	_, err = tx.Update(ctx, "creative_image_tiles", "staged_expires_at=clock_timestamp()+interval '24 hours'", "id=ANY($2) AND staged_expires_at<clock_timestamp()+interval '1 hour' AND NOT "+historicalTile, ids)
	return err
}

func CreateManifest(ctx context.Context, scope store.AccountScope, in ManifestInput) (string, error) {
	var id string
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
			return err
		}
		ok, err := tx.Exists(ctx, "creative_documents", "id=$2 AND type_key='layered_image' AND trashed_at IS NULL", in.DocumentID)
		if err != nil {
			return err
		}
		if !ok {
			return creativedocument.ErrNotFound
		}
		var base Manifest
		if in.Base != "" {
			base, err = readManifest(ctx, tx, in.Base)
			if err != nil {
				return err
			}
		}
		m, err := in.assemble(base)
		if err != nil {
			return err
		}
		if err := checkSlots(ctx, tx, m); err != nil {
			return err
		}
		id, err = storeManifest(ctx, tx, m)
		return err
	})
	return id, err
}

func storeManifest(ctx context.Context, tx store.TxAccountScope, m Manifest) (string, error) {
	raw, err := json.Marshal(m)
	if err != nil {
		return "", err
	}
	id := fmt.Sprintf("m2_%x", sha256.Sum256(raw))
	ok, err := tx.Exists(ctx, "creative_image_manifests", "id=$2", id)
	if err != nil || ok {
		return id, err
	}
	b := m.Bounds
	if err := tx.Insert(ctx, "creative_image_manifests", []string{"id", "tile_edge", "pixel_format", "x", "y", "width", "height", "tile_count"}, id, m.Edge, m.Format, b.X, b.Y, b.Width, b.Height, len(m.Tiles)); err != nil {
		return "", err
	}
	rows := make([][]any, 0, len(m.Tiles))
	for _, s := range m.Tiles {
		rows = append(rows, []any{id, s.X, s.Y, s.TileID})
	}
	if len(rows) > 0 {
		err = tx.InsertRows(ctx, "creative_image_manifest_tiles", []string{"manifest_id", "tx", "ty", "tile_id"}, rows)
	}
	return id, err
}

func ReadManifests(ctx context.Context, scope store.AccountScope, ids []string) (map[string]Manifest, error) {
	if len(ids) < 1 || len(ids) > 256 {
		return nil, creativeops.ErrValidation
	}
	result := make(map[string]Manifest, len(ids))
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, "creative_image_manifests", "id,tile_edge,pixel_format,x,y,width,height", "id=ANY($2)", ids)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var m Manifest
			if err := rows.Scan(&id, &m.Edge, &m.Format, &m.Bounds.X, &m.Bounds.Y, &m.Bounds.Width, &m.Bounds.Height); err != nil {
				return err
			}
			m.Tiles = []Slot{}
			result[id] = m
		}
		if err := rows.Err(); err != nil {
			return err
		}
		rows.Close()
		for _, id := range ids {
			if _, ok := result[id]; !ok {
				return creativedocument.ErrNotFound
			}
		}
		slots, err := tx.Query(ctx, "creative_image_manifest_tiles", "manifest_id,tx,ty,tile_id", "manifest_id=ANY($2)", ids)
		if err != nil {
			return err
		}
		defer slots.Close()
		for slots.Next() {
			var id string
			var slot Slot
			if err := slots.Scan(&id, &slot.X, &slot.Y, &slot.TileID); err != nil {
				return err
			}
			m := result[id]
			m.Tiles = append(m.Tiles, slot)
			result[id] = m
		}
		if err := slots.Err(); err != nil {
			return err
		}
		for _, m := range result {
			sortSlots(m.Tiles)
		}
		return nil
	})
	return result, err
}
