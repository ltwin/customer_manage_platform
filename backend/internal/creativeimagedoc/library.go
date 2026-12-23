package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// An image opened for retouching has only a frozen source until the editor
// commits its first layer. A copy deliberately drops the write-back origin.
func (d *DocumentState) awaitingSource(units map[string]int64) bool {
	return d.Origin != nil && len(d.Layers) == 0 && units["layers"] == 1
}

func (imageType) RetainAsset(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, id string) error {
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return err
	}
	if d.awaitingSource(cur.UnitRevs) {
		return creativeops.Explain(creativeops.ErrValidation, "底图尚未载入，请打开图像编辑器，等待底图保存后再存入资产库")
	}
	ms, err := readMaterials(ctx, tx, cur, d)
	if err != nil {
		return err
	}
	var preview *string
	rendered := pictureRevision(cur.Revision, cur.UnitRevs)
	err = tx.QueryRow(ctx, "creative_image_document_previews", "preview_content_revision_id", "document_id=$2 AND rendered_revision BETWEEN $3 AND $4", cur.Document.ID, rendered, cur.Revision).Scan(&preview)
	if err != nil && !errors.Is(err, store.ErrNoRows) {
		return err
	}
	if err = tx.Insert(ctx, "creative_layered_assets", []string{"asset_id", "width", "height", "layer_count", "materials", "preview_id", "source_document_id", "picture_revision", "source_revision"}, id, d.Canvas.Width, d.Canvas.Height, len(d.Layers), ms, preview, cur.Document.ID, rendered, cur.Revision); err != nil {
		return err
	}
	return tx.RetainLayeredAsset(ctx, id, cur.Document.ID, cur.Revision)
}

// Lock just the source asset against replacement/purge. An image command already
// owns the destination head and must not take the library-wide lock after it.
func readLayeredAsset(ctx context.Context, tx store.TxAccountScope, ref creativelibrary.AssetReference) (DocumentState, string, error) {
	var title string
	var d DocumentState
	err := tx.QueryRowForShare(ctx, "creative_assets", "title", "id=$2 AND revision=$3 AND content_revision_id=$4 AND kind='layered_image' AND deleted_at IS NULL", ref.ID, int64(ref.Revision), ref.ContentRevisionID).Scan(&title)
	if errors.Is(err, store.ErrNoRows) {
		return d, "", creativelibrary.ErrVersionConflict
	}
	if err != nil {
		return d, "", err
	}
	r, err := creativecontent.RequireUsableShared(ctx, tx, ref.ContentRevisionID, "display")
	if err != nil {
		return d, "", err
	}
	d, err = decodeState(r.Payload)
	if err != nil {
		return d, "", err
	}
	// A copy has no permission to write back to the original canvas.
	d.Origin = nil
	return d, title, d.checkReader(ctx)
}

func (t imageType) FromLibrary(ctx context.Context, tx store.TxAccountScope, ref creativelibrary.AssetReference, actor creativedocument.Actor) (creativedocument.Document, error) {
	d, title, err := readLayeredAsset(ctx, tx, ref)
	if err != nil {
		return creativedocument.Document{}, err
	}
	return creativedocument.CreateCopyInTx(ctx, tx, t, title, actor, func(id string) (creativedocument.Snapshot, error) {
		if err := copyAssetPaint(ctx, tx, ref.ID, id, d.Layers, nil); err != nil {
			return creativedocument.Snapshot{}, err
		}
		if d.Composition == nil {
			return d.snapshot()
		}
		var ms Materials
		if err := tx.QueryRow(ctx, "creative_layered_assets", "materials", "asset_id=$2", ref.ID).Scan(&ms); err != nil {
			return creativedocument.Snapshot{}, err
		}
		return saveMaterials(ctx, tx, id, d, ms)
	})
}

// Paint descriptors are private to a document. Preserve the program and
// parameters while giving each copied output group a separate identity.
func copyAssetPaint(ctx context.Context, tx store.TxAccountScope, asset, doc string, layers []Layer, ids map[string]string) error {
	sources := map[string]string{}
	groups := map[string]string{}
	for _, l := range layers {
		for _, face := range []string{"image", "mask"} {
			p := l.paint(face)
			if p == nil {
				continue
			}
			if copied, ok := sources[p.ID]; ok {
				p.ID = copied
				continue
			}
			var def paintDefinition
			if err := tx.QueryRow(ctx, "creative_layered_asset_paint", "definition", "asset_id=$2 AND source_id=$3", asset, p.ID).Scan(&def); err != nil {
				return err
			}
			if ids != nil {
				remapAssetOutputs(&def, ids, groups)
			}
			copied, err := def.save(ctx, tx, doc, p.Params, true)
			if err != nil {
				return err
			}
			sources[p.ID] = copied.ID
			p.ID = copied.ID
		}
	}
	return nil
}

type layerImport struct {
	Op    string                         `json:"op"`
	Asset creativelibrary.AssetReference `json:"layered_asset"`
	X     *int                           `json:"drop_x,omitempty"`
	Y     *int                           `json:"drop_y,omitempty"`
}

func isLayerImport(ops []json.RawMessage) bool {
	var tag struct {
		Op string `json:"op"`
	}
	return len(ops) == 1 && json.Unmarshal(ops[0], &tag) == nil && tag.Op == "import_layered_asset"
}

func importLayers(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, actor creativedocument.Actor, raw json.RawMessage) (creativedocument.Snapshot, creativedocument.Changes, error) {
	var input layerImport
	var empty creativedocument.Snapshot
	var changes creativedocument.Changes
	if actor.Kind != "photographer" || decodeFields(raw, &input) != nil || (input.X == nil) != (input.Y == nil) {
		return empty, changes, creativeops.ErrValidation
	}
	dest, err := decodeState(cur.Content.Payload)
	if err != nil {
		return empty, changes, err
	}
	source, title, err := readLayeredAsset(ctx, tx, input.Asset)
	if err != nil {
		return empty, changes, err
	}
	if len(source.Layers) == 0 {
		return empty, changes, creativeops.Explain(creativeops.ErrValidation, "空白分层图像没有可导入的图层")
	}
	if len(dest.Layers)+len(source.Layers)+1 > 512 {
		return empty, changes, creativeops.Explain(creativedocument.ErrSizeLimit, "导入后超过 512 个图层（含图层组）")
	}
	before := dest.units()
	first := len(dest.Layers) == 0 && dest.Origin == nil && cur.UnitRevs["canvas"] == 1 && cur.UnitRevs["layers"] == 1 && dest.Canvas.Width == 1920 && dest.Canvas.Height == 1080
	if first {
		dest.Canvas = source.Canvas
		input.X = nil
	}
	ids := dest.appendAssetGroup(source, title, input)
	if err = copyAssetPaint(ctx, tx, input.Asset.ID, cur.Document.ID, source.Layers, ids); err != nil {
		return empty, changes, err
	}
	_, changes = unitDiff(before, dest.units())
	s, err := dest.nativeSnapshot(cur)
	return s, changes, err
}

func (d *DocumentState) appendAssetGroup(source DocumentState, title string, drop layerImport) map[string]string {
	fresh := func() string { return "lyr_" + digest(uuid.NewString())[:21] }
	group := Layer{ID: fresh(), Kind: "group", Name: strings.TrimSpace(title), Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}
	for _, l := range d.Layers {
		if l.Parent == nil && l.Order >= group.Order {
			group.Order = l.Order + 1
		}
	}
	x, y := d.Canvas.Width/2, d.Canvas.Height/2
	if drop.X != nil {
		x, y = *drop.X, *drop.Y
	}
	ids := map[string]string{}
	for _, l := range source.Layers {
		ids[l.ID] = fresh()
	}
	d.Layers = append(d.Layers, group)
	for _, l := range source.Layers {
		l.ID = ids[l.ID]
		parent := group.ID
		if l.Parent != nil {
			parent = ids[*l.Parent]
		}
		l.Parent = &parent
		if l.Kind == "pixel" || l.Mask != nil {
			l.X += x - source.Canvas.Width/2
			l.Y += y - source.Canvas.Height/2
		}
		d.Layers = append(d.Layers, l)
	}
	return ids
}

func remapAssetOutputs(def *paintDefinition, ids, groups map[string]string) {
	for j, o := range def.Outputs {
		id, ok := ids[o.ID]
		if !ok {
			id = "lyr_" + digest(uuid.NewString())[:21]
			ids[o.ID] = id
		}
		def.Outputs[j].ID = id
	}
	if def.Group != "" {
		if groups[def.Group] == "" {
			groups[def.Group] = "pg_" + digest(uuid.NewString())[:32]
		}
		def.Group = groups[def.Group]
	}
}

// Both members must disappear when restoring the pre-import collection.
// A paired edit and its inverse advance the unit revisions. The transaction's
// guardPersonalHistory checks the source write set, reversal links and exact
// restored values, and rejects any intervening unpaired edits.
func allowGroupReversal(start []Layer, restored DocumentState, cur creativedocument.Current) {
	live := restored.units()
	for j, l := range start {
		unit := "layer:" + l.ID
		if l.Locked && l.Parent != nil && live[unit] == nil && live["layer:"+*l.Parent] == nil &&
			cur.UnitRevs[unit] >= cur.HistorySourceRevision && cur.UnitRevs["layer:"+*l.Parent] >= cur.HistorySourceRevision {
			start[j].Locked = false
		}
	}
}
