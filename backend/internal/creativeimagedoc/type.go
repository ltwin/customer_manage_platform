package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type imageType struct{}

type readerKey struct{}
type readerVersion uint8

const (
	legacyReader readerVersion = iota
	affineReader
	maskReader
	adjustmentReader
	extendedAdjustmentReader
	paintReader
	compositeReader
)

var ErrReaderUpgrade = errors.New("image reader upgrade required")

// WithReader records the HTTP page's declared rendering capabilities.
// Internal consumers do not submit an HTTP capability declaration.
func WithReader(ctx context.Context, render string) context.Context {
	v := legacyReader
	switch render {
	case "affine-v1":
		v = affineReader
	case "masks-v1":
		v = maskReader
	case "composite-v1":
		v = compositeReader
	case "paint-v1":
		v = paintReader
	case "adjustments-v2":
		v = extendedAdjustmentReader
	case "adjustments-v1":
		v = adjustmentReader
	}
	return context.WithValue(ctx, readerKey{}, v)
}

func limitedReader(ctx context.Context) bool {
	v, http := ctx.Value(readerKey{}).(readerVersion)
	return http && v < paintReader
}

func (d *DocumentState) checkReader(ctx context.Context) error {
	v, http := ctx.Value(readerKey{}).(readerVersion)
	if http && d.Composition != nil && v < compositeReader {
		return ErrReaderUpgrade
	}
	if !http || v >= paintReader {
		return nil
	}
	for _, l := range d.Layers {
		if l.Paint != nil || l.Mask != nil && l.Mask.Paint != nil {
			return ErrReaderUpgrade
		}
		if v < extendedAdjustmentReader && l.Kind == "adjustment" && (v < adjustmentReader || l.Adjustment == nil || l.Adjustment.extended) {
			return ErrReaderUpgrade
		}
		if v < maskReader && (l.Mask != nil || l.Clipped || l.PixelsLocked || l.TransparencyLocked) {
			return ErrReaderUpgrade
		}
		if v == legacyReader && l.Source != nil && l.Source.Sampling != nil {
			return ErrReaderUpgrade
		}
	}
	return nil
}

func (imageType) CheckReader(ctx context.Context, p creativecontent.Payload) error {
	d, err := decodeState(p)
	if err != nil {
		return err
	}
	return d.checkReader(ctx)
}

func init()                           { creativedocument.Register(imageType{}) }
func (imageType) Key() string         { return TypeKey }
func (imageType) NodeTypeKey() string { return NodeTypeKey }
func (imageType) ContentKind() string { return TypeKey }
func (imageType) Creatable() bool     { return true }

func (imageType) Empty(ctx context.Context, tx store.TxAccountScope, _ string, opts json.RawMessage) (creativedocument.Snapshot, error) {
	input := struct {
		Canvas Canvas        `json:"canvas"`
		Origin *SourceOrigin `json:"source_origin,omitempty"`
	}{Canvas: Canvas{Width: 1920, Height: 1080, PPI: 72, ColorSpace: "srgb8"}}
	if len(opts) > 0 {
		if err := creativeops.Decode(opts, &input); err != nil {
			return creativedocument.Snapshot{}, err
		}
	}
	if s := input.Origin; s != nil {
		ok, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND id=$3 AND type_key='core.image' AND content_revision_id=$4", s.CanvasID, s.NodeID, s.RevisionID)
		if err != nil {
			return creativedocument.Snapshot{}, err
		}
		if !ok {
			return creativedocument.Snapshot{}, creativedocument.ErrNotFound
		}
	}
	return (&DocumentState{Version: 1, Canvas: input.Canvas, Origin: input.Origin, Layers: []Layer{}}).snapshot()
}

func (imageType) Units(p creativecontent.Payload) ([]string, error) {
	d, err := decodeState(p)
	if err != nil {
		return nil, err
	}
	out := []string{"canvas", "layers"}
	if d.Composition != nil {
		out = append(out, MaterialUnit)
	}
	for _, l := range d.Layers {
		k := "layer:" + l.ID
		out = append(out, k)
		if l.Kind == "pixel" {
			out = append(out, k+":pixels")
		}
		if l.Mask != nil {
			out = append(out, k+":mask")
		}
	}
	return out, nil
}

type manifestFace struct {
	name, root, format string
	bounds             *Bounds
}

func (l Layer) manifestFaces() []manifestFace {
	var faces []manifestFace
	if l.Root != "" && (l.Source == nil || l.Source.Sampling == nil) {
		faces = append(faces, manifestFace{"pixels", l.Root, "rgba8", &l.Bounds})
	}
	if l.Source != nil {
		faces = append(faces, manifestFace{"source", l.Source.Root, "rgba8", &l.Source.Bounds})
	}
	if l.Mask != nil && l.Mask.Root != "" {
		faces = append(faces, manifestFace{"mask", l.Mask.Root, "r8", nil})
	}
	return faces
}

func (imageType) AfterPersist(ctx context.Context, tx store.TxAccountScope, id string, rev int64, snapshot creativedocument.Snapshot) error {
	d, err := decodeState(snapshot.Payload)
	if err != nil {
		return err
	}
	if err := d.checkReader(ctx); err != nil {
		return err
	}
	if err := holdDirectory(ctx, tx, id, rev, d, snapshot); err != nil {
		return err
	}
	rows := make([][]any, 0, len(d.Layers)*2)
	manifests := make(map[string]Manifest)
	count := 0
	hold := func(face, root, format string, bounds *Bounds) error {
		m, ok := manifests[root]
		if !ok {
			var err error
			m, err = readManifest(ctx, tx, root)
			if err != nil {
				return err
			}
			if err = checkSlots(ctx, tx, m); err != nil {
				return err
			}
			manifests[root] = m
		}
		if m.Format != format || bounds != nil && m.Bounds != *bounds {
			return creativeops.ErrValidation
		}
		count += len(m.Tiles)
		if count > 40960 {
			return creativedocument.ErrSizeLimit
		}
		rows = append(rows, []any{id, rev, face, root})
		return nil
	}
	for _, layer := range d.Layers {
		for _, face := range layer.manifestFaces() {
			if err := hold("layer:"+layer.ID+":"+face.name, face.root, face.format, face.bounds); err != nil {
				return err
			}
		}
	}
	if err := holdPaint(ctx, tx, id, rev, d, hold); err != nil {
		return err
	}
	if err := tx.InsertRows(ctx, "creative_image_document_manifests", []string{"document_id", "revision", "face", "manifest_id"}, rows); err != nil {
		return err
	}
	return recordRevisionAction(ctx, tx, id, rev, snapshot.Applied, d)
}

func (imageType) Summary(ctx context.Context, tx store.ReadTxAccountScope, cur creativedocument.Current) (json.RawMessage, error) {
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"width": d.Canvas.Width, "height": d.Canvas.Height, "layer_count": len(d.Layers), "revision": creativeops.Revision(cur.Revision)}
	if d.awaitingSource(cur.UnitRevs) {
		out["source_pending"] = true
	}
	var preview *string
	var rev, target *int64
	var failures *int
	err = tx.QueryRow(ctx, "creative_image_preview_status", "preview_content_revision_id,rendered_revision,target_revision,failures", "document_id=$2", cur.Document.ID).Scan(&preview, &rev, &target, &failures)
	if err != nil && !errors.Is(err, store.ErrNoRows) {
		return nil, err
	}
	if preview != nil && rev != nil && *rev <= cur.Revision {
		out["preview_content_revision_id"] = *preview
		out["preview_revision"] = creativeops.Revision(*rev)
	}
	if target != nil && *target <= cur.Revision {
		out["preview_target_revision"] = creativeops.Revision(*target)
		out["preview_failed"] = failures != nil && *failures >= 3
	}
	return json.Marshal(map[string]any{"image": out})
}

func (imageType) View(ctx context.Context, tx store.ReadTxAccountScope, cur creativedocument.Current, units []string) (json.RawMessage, error) {
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	if err := d.checkReader(ctx); err != nil {
		return nil, err
	}
	if (d.Composition != nil) != (cur.UnitRevs[MaterialUnit] > 0) {
		return nil, errDirectoryIntegrity
	}
	var entries Materials
	if d.Composition != nil && (len(units) == 0 || slices.Contains(units, MaterialUnit)) {
		entries, err = readMaterials(ctx, tx, cur, d)
		if err != nil {
			return nil, err
		}
	}
	if len(units) == 0 {
		type publicState struct {
			DocumentState
			Composition *materialView `json:"composition,omitempty"`
		}
		image := publicState{DocumentState: d}
		if entries != nil {
			image.Composition = &materialView{1, entries}
		}
		out := map[string]any{"image": image}
		if v, ok := ctx.Value(readerKey{}).(readerVersion); ok && v >= compositeReader && MaterialsEnabled() {
			out["image_materials_enabled"] = true
		}
		return json.Marshal(out)
	}
	return unitView(d, entries, units)
}

func unitView(d DocumentState, entries Materials, units []string) (json.RawMessage, error) {
	result := make(map[string]any, len(units))
	for _, u := range units {
		switch u {
		case MaterialUnit:
			if entries != nil {
				result[u] = entries
			}
		case "canvas":
			result[u] = d.Canvas
		case "layers":
			order := make([]any, 0, len(d.Layers))
			for _, l := range d.Layers {
				order = append(order, map[string]any{"id": l.ID, "kind": l.Kind, "order": l.Order, "parent_id": l.Parent})
			}
			result[u] = order
		default:
			parts := strings.Split(u, ":")
			if len(parts) < 2 || parts[0] != "layer" {
				continue
			}
			i := slices.IndexFunc(d.Layers, func(l Layer) bool { return l.ID == parts[1] })
			if i < 0 {
				continue
			}
			if value := layerUnitView(d.Layers[i], parts[2:]); value != nil {
				result[u] = value
			}
		}
	}
	return json.Marshal(map[string]any{"image_units": result})
}

func layerUnitView(l Layer, face []string) map[string]any {
	switch {
	case len(face) == 0:
		return propertyView(l)
	case len(face) == 1 && face[0] == "pixels" && l.Kind == "pixel":
		px := map[string]any{"pixel_bounds": l.Bounds, "manifest_root_id": l.Root}
		if l.Paint != nil {
			px["paint_source"] = l.Paint
		}
		if l.Source != nil {
			px["transform_source"] = l.Source
		}
		return px
	case len(face) == 1 && face[0] == "mask" && l.Mask != nil:
		mask := map[string]any{"manifest_root_id": l.Mask.Root}
		if l.Mask.Paint != nil {
			mask["paint_source"] = l.Mask.Paint
		}
		return mask
	}
	return nil
}

func propertyView(l Layer) map[string]any {
	attr := layerAttributes(l)
	view := map[string]any{
		"id": attr.ID, "name": attr.Name, "visible": attr.Visible, "color_tag": attr.Color,
		"blend_mode": attr.Blend, "opacity": attr.Opacity, "fill_opacity": attr.Fill,
		"locked_position": attr.PositionLocked, "locked_all": attr.Locked,
		"locked_pixels": attr.PixelsLocked, "locked_transparency": attr.TransparencyLocked,
		"clipped": attr.Clipped, "offset_x": attr.X, "offset_y": attr.Y, "mask": attr.Mask,
	}
	if attr.Adjustment != nil {
		view["adjustment"] = attr.Adjustment
	}
	return view
}
