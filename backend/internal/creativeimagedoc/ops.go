package creativeimagedoc

import (
	"context"
	"encoding/json"
	"maps"
	"reflect"
	"slices"
	"sort"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A missing patch member means preserve. Go's ordinary pointer decoding
// collapses null into missing, so reject null explicitly on the command path.
func decodeFields(raw []byte, dst any, nullable ...string) error {
	if err := creativeops.Decode(raw, dst); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return creativeops.ErrValidation
	}
	for key, v := range fields {
		if key != "adjustment" && strings.EqualFold(key, "adjustment") {
			return creativeops.ErrValidation
		}
		if string(v) == "null" && !slices.Contains(nullable, key) {
			return creativeops.ErrValidation
		}
	}
	return nil
}

type layerInput Layer

func (l *layerInput) UnmarshalJSON(raw []byte) error {
	if err := decodeFields(raw, (*Layer)(l), "parent_id"); err != nil {
		return err
	}
	if l.Paint != nil || l.Mask != nil && l.Mask.Paint != nil {
		return creativeops.ErrValidation
	}
	if l.Kind == "adjustment" {
		return checkAdjustmentInput(raw)
	}
	return nil
}

type maskProperties struct {
	Enabled *bool    `json:"enabled,omitempty"`
	Density *float64 `json:"density,omitempty"`
	Feather *float64 `json:"feather,omitempty"`
}

func (m *maskProperties) UnmarshalJSON(raw []byte) error {
	type fields maskProperties
	if err := decodeFields(raw, (*fields)(m)); err != nil {
		return err
	}
	if *m == (maskProperties{}) {
		return creativeops.ErrValidation
	}
	return nil
}

// The collection owns identity, ordering and parentage. Property patches
// cannot write a manifest reference or silently move a layer between groups.
type LayerPatch struct {
	Adjustment         *Adjustment     `json:"adjustment,omitempty"`
	ID                 string          `json:"id"`
	Name               *string         `json:"name,omitempty"`
	Visible            *bool           `json:"visible,omitempty"`
	Color              *string         `json:"color_tag,omitempty"`
	Blend              *string         `json:"blend_mode,omitempty"`
	Opacity            *float64        `json:"opacity,omitempty"`
	Fill               *float64        `json:"fill_opacity,omitempty"`
	TransparencyLocked *bool           `json:"locked_transparency,omitempty"`
	PixelsLocked       *bool           `json:"locked_pixels,omitempty"`
	Clipped            *bool           `json:"clipped,omitempty"`
	Mask               *maskProperties `json:"mask_properties,omitempty"`
	PositionLocked     *bool           `json:"locked_position,omitempty"`
	Locked             *bool           `json:"locked_all,omitempty"`
	X                  *int            `json:"offset_x,omitempty"`
	Y                  *int            `json:"offset_y,omitempty"`
}

func (p *LayerPatch) UnmarshalJSON(raw []byte) error {
	type fields LayerPatch
	return decodeFields(raw, (*fields)(p))
}

func setField[T any](dst *T, v *T) {
	if v != nil {
		*dst = *v
	}
}
func (p LayerPatch) apply(l *Layer) error {
	if l.Locked && (p.Locked == nil || *p.Locked || p != (LayerPatch{ID: p.ID, Locked: p.Locked})) {
		return creativeops.ErrValidation
	}
	if l.PositionLocked && (p.X != nil || p.Y != nil) {
		return creativeops.ErrValidation
	}
	if l.Kind != "pixel" && (p.PixelsLocked != nil || p.TransparencyLocked != nil) {
		return creativeops.ErrValidation
	}
	if p.Adjustment != nil {
		if l.Adjustment == nil || p.Adjustment.kind != l.Adjustment.kind {
			return creativeops.ErrValidation
		}
		l.Adjustment = p.Adjustment
	}
	if p.Mask != nil {
		if l.Mask == nil {
			return creativeops.ErrValidation
		}
		m := *l.Mask
		setField(&m.Enabled, p.Mask.Enabled)
		setField(&m.Density, p.Mask.Density)
		setField(&m.Feather, p.Mask.Feather)
		l.Mask = &m
	}
	setField(&l.TransparencyLocked, p.TransparencyLocked)
	setField(&l.PixelsLocked, p.PixelsLocked)
	setField(&l.Clipped, p.Clipped)
	setField(&l.Name, p.Name)
	setField(&l.Visible, p.Visible)
	setField(&l.Color, p.Color)
	setField(&l.Blend, p.Blend)
	setField(&l.Opacity, p.Opacity)
	setField(&l.Fill, p.Fill)
	setField(&l.Locked, p.Locked)
	setField(&l.PositionLocked, p.PositionLocked)
	setField(&l.X, p.X)
	setField(&l.Y, p.Y)
	return nil
}

type placement struct {
	ID     string  `json:"id"`
	Parent *string `json:"parent_id"`
	Order  int     `json:"order"`
}
type copyLayer struct {
	Source string `json:"source_id"`
	placement
}

// A null parent explicitly selects the root. Missing fields must not silently
// move an existing layer, and a null order must not collapse to a valid zero.
type placementFields struct {
	ID     string          `json:"id"`
	Parent json.RawMessage `json:"parent_id"`
	Order  *int            `json:"order"`
}

func (v placementFields) decode(p *placement) error {
	if v.ID == "" || v.Order == nil || v.Parent == nil {
		return creativeops.ErrValidation
	}
	*p = placement{ID: v.ID, Order: *v.Order}
	if err := json.Unmarshal(v.Parent, &p.Parent); err != nil {
		return creativeops.ErrValidation
	}
	return nil
}

func (p *placement) UnmarshalJSON(raw []byte) error {
	var v placementFields
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	return v.decode(p)
}

func (c *copyLayer) UnmarshalJSON(raw []byte) error {
	var v struct {
		placementFields
		Source string `json:"source_id"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	if v.Source == "" {
		return creativeops.ErrValidation
	}
	c.Source = v.Source
	return v.decode(&c.placement)
}

type pixels struct {
	Source *TransformSource `json:"transform_source,omitempty"`
	ID     string           `json:"id"`
	Root   string           `json:"manifest_root_id"`
	Bounds Bounds           `json:"pixel_bounds"`
}

func (d *DocumentState) find(id string) (*Layer, error) {
	for i := range d.Layers {
		if d.Layers[i].ID == id {
			return &d.Layers[i], nil
		}
	}
	return nil, creativeops.ErrValidation
}
func (d *DocumentState) drop(ids []string) error {
	if len(ids) == 0 {
		return creativeops.ErrValidation
	}
	gone := map[string]bool{}
	for _, id := range ids {
		l, err := d.find(id)
		if err != nil || l.Locked || gone[id] {
			return creativeops.ErrValidation
		}
		gone[id] = true
	}
	d.Layers = slices.DeleteFunc(d.Layers, func(l Layer) bool { return gone[l.ID] })
	return nil
}

func (d *DocumentState) applyOne(op string, raw json.RawMessage) error {
	return d.applyInBatch(op, raw, &unitBatch{checks: map[string]bool{}})
}

func (d *DocumentState) applyInBatch(op string, raw json.RawMessage, b *unitBatch) error {
	switch op {
	case "add_layers":
		return d.addLayers(raw)
	case "update_layers":
		return d.updateLayers(raw)
	case "reparent_layers":
		return d.reparentLayers(raw)
	case "duplicate_layers":
		return d.duplicateLayers(raw, b)
	case "remove_layers":
		return d.removeLayers(raw)
	case "merge_layers":
		return d.mergeLayers(raw, b)
	case "set_layer_pixels":
		return d.setLayerPixels(raw)
	case "set_mask_pixels":
		return d.setMaskPixels(raw)
	case "set_layer_mask":
		return d.setLayerMask(raw)
	case "resize_canvas":
		return d.resizeCanvas(raw)
	default:
		return creativeops.ErrValidation
	}
}

func (d *DocumentState) addLayers(raw json.RawMessage) error {
	var v struct {
		Placements []placement `json:"placements,omitempty"`
		Op         string
		Layers     []layerInput `json:"layers"`
	}
	if err := decodeFields(raw, &v); err != nil {
		return err
	}
	if len(v.Layers) == 0 {
		return creativeops.ErrValidation
	}
	if err := d.placeLayers(v.Placements); err != nil {
		return err
	}
	for _, l := range v.Layers {
		d.Layers = append(d.Layers, Layer(l))
	}
	return nil
}

func (d *DocumentState) updateLayers(raw json.RawMessage) error {
	var v struct {
		Op     string
		Layers []LayerPatch `json:"layers"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	seen := make(map[string]bool, len(v.Layers))
	for _, p := range v.Layers {
		if seen[p.ID] {
			return creativeops.ErrValidation
		}
		seen[p.ID] = true
		l, err := d.find(p.ID)
		if err != nil {
			return err
		}
		if err = p.apply(l); err != nil {
			return err
		}
	}
	return nil
}

func (d *DocumentState) reparentLayers(raw json.RawMessage) error {
	var v struct {
		Op     string
		Layers []placement `json:"layers"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	return d.placeLayers(v.Layers)
}

// Membership and placement share one collection revision. Validate the
// resulting tree once, including when a new group receives existing members.
func (d *DocumentState) placeLayers(placements []placement) error {
	seen := make(map[string]bool, len(placements))
	for _, p := range placements {
		if seen[p.ID] {
			return creativeops.ErrValidation
		}
		seen[p.ID] = true
		l, err := d.find(p.ID)
		if err != nil || l.Locked || l.PositionLocked {
			return creativeops.ErrValidation
		}
		l.Parent, l.Order = p.Parent, p.Order
	}
	return nil
}

func (d *DocumentState) duplicateLayers(raw json.RawMessage, b *unitBatch) error {
	var v struct {
		Placements []placement `json:"placements,omitempty"`
		Op         string
		Layers     []copyLayer `json:"layers"`
	}
	if err := decodeFields(raw, &v); err != nil {
		return err
	}
	if len(v.Layers) == 0 {
		return creativeops.ErrValidation
	}
	if err := d.placeLayers(v.Placements); err != nil {
		return err
	}
	original := len(d.Layers)
	for _, p := range v.Layers {
		l, err := d.find(p.Source)
		if err != nil {
			return err
		}
		if l.Kind == "adjustment" {
			if !slices.ContainsFunc(d.Layers[:original], func(source Layer) bool { return source.ID == p.Source }) {
				return creativeops.ErrValidation
			}
			if err := b.checkAdjustmentSource(*l); err != nil {
				return err
			}
		}
		duplicate := *l
		duplicate.ID, duplicate.Parent, duplicate.Order = p.ID, p.Parent, p.Order
		d.Layers = append(d.Layers, duplicate)
	}
	return nil
}

func (d *DocumentState) removeLayers(raw json.RawMessage) error {
	var v struct {
		Placements []placement `json:"placements,omitempty"`
		Op         string
		IDs        []string `json:"ids"`
	}
	if err := decodeFields(raw, &v); err != nil {
		return err
	}
	if err := d.drop(v.IDs); err != nil {
		return err
	}
	return d.placeLayers(v.Placements)
}

func mergeParent(parent *string) string {
	if parent == nil {
		return ""
	}
	return *parent
}

// A merge renders just its chosen subtree on a transparent backdrop. Group
// nodes with hidden children remain in the document, so read their attributes
// and masks without adding them to the operation's removal list.
func (d *DocumentState) mergeScope(ids []string, output layerInput, b *unitBatch) (map[string]bool, error) {
	included := make(map[string]bool)
	nodes := make(map[string]Layer)
	for _, l := range d.Layers {
		nodes[l.ID] = l
	}
	parent := mergeParent(output.Parent)
	for _, id := range ids {
		l, ok := nodes[id]
		if !ok || !l.Visible || l.Locked || l.PixelsLocked || l.PositionLocked || l.TransparencyLocked {
			return nil, creativeops.ErrValidation
		}
		included[id] = true
	}
	for _, id := range ids {
		for p := mergeParent(nodes[id].Parent); p != parent; {
			if included[p] {
				break
			}
			group, ok := nodes[p]
			if !ok || !group.Visible || group.Locked || group.PositionLocked {
				return nil, creativeops.ErrValidation
			}
			included[p] = true
			k := "layer:" + p
			b.checks[k] = true
			if group.Mask != nil {
				b.checks[k+":mask"] = true
			}
			p = mergeParent(group.Parent)
		}
	}
	for p := parent; p != ""; p = mergeParent(nodes[p].Parent) {
		if !nodes[p].Visible || nodes[p].Locked {
			return nil, creativeops.ErrValidation
		}
	}
	return included, nil
}

// Visit bottom-to-top in the same order as the compositor. A clipped layer
// cannot be lifted out of its stack or silently attached to a different base.
func validMergeStack(children map[string][]Layer, parent string, included, removed map[string]bool, leaves *[]Layer) bool {
	var base Layer
	for _, l := range children[parent] {
		if !l.Clipped {
			base = l
		} else if included[l.ID] && !included[base.ID] || removed[base.ID] && !removed[l.ID] {
			return false
		}
		if !included[l.ID] {
			continue
		}
		if l.Kind != "group" {
			*leaves = append(*leaves, l)
		} else if !validMergeStack(children, l.ID, included, removed, leaves) {
			return false
		}
	}
	return true
}

// Reuse a consumed slot or append above the stack (e.g. when every group
// has hidden contents). Never insert a new base inside an unrelated clip chain.
func validMergePosition(siblings []Layer, removed map[string]bool, order int) bool {
	for _, l := range siblings {
		if l.Order >= order {
			return l.Order == order && removed[l.ID]
		}
	}
	return true
}

func (d *DocumentState) validMerge(ids []string, output layerInput, b *unitBatch) bool {
	included, err := d.mergeScope(ids, output, b)
	if err != nil || output.Clipped || !output.Visible {
		return false
	}
	removed := map[string]bool{}
	for _, id := range ids {
		removed[id] = true
	}
	children := map[string][]Layer{}
	ordered := slices.Clone(d.Layers)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Order < ordered[j].Order })
	for _, l := range ordered {
		parent := mergeParent(l.Parent)
		children[parent] = append(children[parent], l)
	}
	parent := mergeParent(output.Parent)
	if !validMergePosition(children[parent], removed, output.Order) {
		return false
	}
	var leaves []Layer
	return validMergeStack(children, parent, included, removed, &leaves) &&
		len(leaves) >= 2 && leaves[0].Kind == "pixel"
}

func (d *DocumentState) mergeLayers(raw json.RawMessage, b *unitBatch) error {
	var v struct {
		Op    string
		IDs   []string   `json:"ids"`
		Layer layerInput `json:"layer"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	if len(v.IDs) < 2 || v.Layer.Kind != "pixel" {
		return creativeops.ErrValidation
	}
	if !d.validMerge(v.IDs, v.Layer, b) {
		return creativeops.ErrValidation
	}
	if err := d.drop(v.IDs); err != nil {
		return err
	}
	d.Layers = append(d.Layers, Layer(v.Layer))
	return nil
}

func (d *DocumentState) setLayerPixels(raw json.RawMessage) error {
	var v struct {
		Evidence string `json:"evidence_id,omitempty"`
		Op       string
		pixels
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	l, err := d.find(v.ID)
	if err != nil || l.Kind != "pixel" || l.Locked || l.PixelsLocked {
		return creativeops.ErrValidation
	}
	l.Paint = l.Paint.dirty()
	l.Root, l.Bounds, l.Source = v.Root, v.Bounds, v.Source
	return nil
}

func (d *DocumentState) setLayerMask(raw json.RawMessage) error {
	var v struct {
		Op   string
		ID   string
		Mask json.RawMessage
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	l, err := d.find(v.ID)
	if err != nil || l.Locked || v.Mask == nil {
		return creativeops.ErrValidation
	}
	if string(v.Mask) == "null" {
		if l.Mask == nil {
			return creativeops.ErrValidation
		}
		l.Mask = nil
		return nil
	}
	var m LayerMask
	if err := creativeops.Decode(v.Mask, &m); err != nil {
		return err
	}
	if m.Paint != nil || l.Mask != nil && l.Mask.Default != m.Default {
		return creativeops.ErrValidation
	}
	if l.Mask != nil {
		m.Paint = l.Mask.Paint.dirty()
	}
	l.Mask = &m
	return nil
}

func (d *DocumentState) setMaskPixels(raw json.RawMessage) error {
	var v struct {
		Evidence string `json:"evidence_id,omitempty"`
		Op       string
		ID       string
		Root     *string `json:"manifest_root_id"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	l, err := d.find(v.ID)
	if err != nil || l.Locked || l.Mask == nil || v.Root == nil {
		return creativeops.ErrValidation
	}
	m := *l.Mask
	m.Root = *v.Root
	m.Paint = m.Paint.dirty()
	l.Mask = &m
	return nil
}

func (d *DocumentState) resizeCanvas(raw json.RawMessage) error {
	var v struct {
		Op     string
		Canvas Canvas `json:"canvas"`
		ShiftX int    `json:"shift_x,omitempty"`
		ShiftY int    `json:"shift_y,omitempty"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	d.Canvas = v.Canvas
	// A new canvas origin changes the coordinate frame, including for locked layers.
	for i := range d.Layers {
		layer := &d.Layers[i]
		if layer.Kind == "pixel" || layer.Mask != nil {
			layer.X += v.ShiftX
			layer.Y += v.ShiftY
		}
	}
	return nil
}

func layerAttributes(l Layer) Layer {
	l.Parent = nil
	l.Order = 0
	l.Root = ""
	l.Source = nil
	l.Paint = nil
	l.Bounds = Bounds{}
	if l.Mask != nil {
		m := *l.Mask
		m.Root = ""
		m.Paint = nil
		l.Mask = &m
	}
	return l
}

type unitMap map[string]any

func (d *DocumentState) units() unitMap {
	// Structural changes must invalidate stale clipping-base choices and
	// protect mask removal followed by recreation (including all-default masks).
	type member struct {
		placement
		clipped, masked bool
	}
	positions := make(map[string]member, len(d.Layers))
	values := unitMap{"canvas": d.Canvas, "layers": positions}
	for _, l := range d.Layers {
		positions[l.ID] = member{placement{l.ID, l.Parent, l.Order}, l.Clipped, l.Mask != nil}
		k := "layer:" + l.ID
		values[k] = layerAttributes(l)
		if l.Kind == "pixel" {
			values[k+":pixels"] = struct {
				pixels
				Paint *PaintSource
			}{pixels{ID: l.ID, Root: l.Root, Bounds: l.Bounds, Source: l.Source}, l.Paint}
		}
		if l.Mask != nil {
			values[k+":mask"] = struct {
				Root  string
				Paint *PaintSource
			}{l.Mask.Root, l.Mask.Paint}
		}
	}
	return values
}
func unitDiff(before, after unitMap) (touched []string, c creativedocument.Changes) {
	for u, old := range before {
		next, ok := after[u]
		if !ok {
			touched = append(touched, u)
			c.Removed = append(c.Removed, u)
			continue
		}
		if !reflect.DeepEqual(old, next) {
			touched = append(touched, u)
			c.Changed = append(c.Changed, u)
		}
	}
	for u := range after {
		if _, ok := before[u]; !ok {
			c.Changed = append(c.Changed, u)
		}
	}
	sort.Strings(touched)
	sort.Strings(c.Changed)
	sort.Strings(c.Removed)
	return touched, c
}

// The version guard sees dependencies once, while receipts advance only
// actual writes. In particular canvas + layer can be both read and shifted
// when a destructive crop replaces its two faces in the same batch.
type unitBatch struct {
	checks  map[string]bool
	written map[string]bool
	changes creativedocument.Changes
}

func (b *unitBatch) checkFaces(op, id string, before unitMap, masks bool) {
	k := "layer:" + id
	switch op {
	case "set_layer_mask":
		b.checks[k] = true
		if _, exists := before[k+":mask"]; exists {
			b.checks[k+":mask"] = true
			return
		}
	case "set_mask_pixels", "set_layer_pixels":
	default:
		return
	}
	if masks {
		b.checks["canvas"] = true
		b.checks[k] = true
	}
}

// A copy reads the original adjustment and its independent mask. Only
// checks are added: a later edit must still see the original versions.
func (b *unitBatch) checkAdjustmentSource(l Layer) error {
	k := "layer:" + l.ID
	if b.written[k] || b.written[k+":mask"] {
		return creativeops.ErrValidation
	}
	b.checks[k] = true
	if l.Mask != nil {
		b.checks[k+":mask"] = true
		b.checks["canvas"] = true
	}
	return nil
}

func addsMaskedAdjustment(before, after unitMap) bool {
	for k, v := range after {
		if l, ok := v.(Layer); ok && l.Kind == "adjustment" && l.Mask != nil && before[k] == nil {
			return true
		}
	}
	return false
}

func (b *unitBatch) record(op string, before, after unitMap) error {
	if op == "add_layers" && addsMaskedAdjustment(before, after) {
		b.checks["canvas"] = true
	}
	touched, c := unitDiff(before, after)
	if len(c.Changed)+len(c.Removed) == 0 {
		return creativeops.ErrValidation
	}
	// A translated origin revises the canvas even when its dimensions stay the same.
	if op == "resize_canvas" && !slices.Contains(touched, "canvas") {
		touched = append(touched, "canvas")
		c.Changed = append(c.Changed, "canvas")
	}
	for _, u := range touched {
		b.checks[u] = true
	}
	for _, u := range slices.Concat(c.Changed, c.Removed) {
		if b.written[u] {
			return creativeops.ErrValidation
		}
		b.written[u] = true
	}
	b.changes.Changed = append(b.changes.Changed, c.Changed...)
	b.changes.Removed = append(b.changes.Removed, c.Removed...)
	return nil
}

// Check against the starting snapshot too: an unlock followed by a write in
// the same request must not defeat the lock observed at the start of a stroke.
func checkLocked(before []Layer, after DocumentState, resize bool) error {
	for _, old := range before {
		if !old.Locked && !old.PositionLocked && !old.PixelsLocked {
			continue
		}
		next, err := after.find(old.ID)
		if err != nil {
			if old.Locked {
				return creativeops.ErrValidation
			}
			continue
		}
		if resize {
			old.X, old.Y = next.X, next.Y
		}
		if old.Locked {
			old.Locked = next.Locked
			if !reflect.DeepEqual(old, *next) {
				return creativeops.ErrValidation
			}
		}
		if old.PositionLocked && (old.X != next.X || old.Y != next.Y || old.Order != next.Order || !reflect.DeepEqual(old.Parent, next.Parent)) {
			return creativeops.ErrValidation
		}
		if old.PixelsLocked && (old.Root != next.Root || old.Bounds != next.Bounds || !reflect.DeepEqual(old.Source, next.Source)) {
			return creativeops.ErrValidation
		}
	}
	return nil
}

func runOps(ctx context.Context, cur creativedocument.Current, ops []json.RawMessage) (DocumentState, []string, creativedocument.Changes, error) {
	if r, ok := ctx.Value(paintCommitKey{}).(paintCommit); ok && r.doc == cur.Document.ID && r.at == cur.Revision && len(ops) == 1 && string(ops[0]) == paintOp {
		return r.image, r.touched, r.changes, nil
	}
	// A client cannot supply this context. The precomputed, locked image is
	// used by both Touched and Apply only for this one internal command.
	if r, ok := ctx.Value(decisionKey{}).(decisionImage); ok && r.doc == cur.Document.ID && r.at == cur.Revision && len(ops) == 1 && string(ops[0]) == `{"op":"apply_run_decision"}` {
		return r.image, r.touched, r.changes, nil
	}
	d, err := decodeState(cur.Content.Payload)
	b := unitBatch{checks: map[string]bool{}, written: map[string]bool{}}
	if err != nil {
		return d, nil, b.changes, err
	}
	if err := d.checkReader(ctx); err != nil {
		return d, nil, b.changes, err
	}
	start := slices.Clone(d.Layers)
	reader, _ := ctx.Value(readerKey{}).(readerVersion)
	for _, raw := range ops {
		var tag struct {
			Op string `json:"op"`
			ID string `json:"id"`
		}
		if err := json.Unmarshal(raw, &tag); err != nil {
			return d, nil, b.changes, creativeops.ErrValidation
		}
		before := d.units()
		previous, err := adjustmentBases(d.Layers)
		if err != nil {
			return d, nil, b.changes, err
		}
		if err := d.applyInBatch(tag.Op, raw, &b); err != nil {
			return d, nil, b.changes, err
		}
		if err := d.validateTransition(previous); err != nil {
			return d, nil, b.changes, err
		}
		if err := d.checkReader(ctx); err != nil {
			return d, nil, b.changes, err
		}
		b.checkFaces(tag.Op, tag.ID, before, reader >= maskReader)
		if err := b.record(tag.Op, before, d.units()); err != nil {
			return d, nil, b.changes, err
		}
	}
	if err := checkLocked(start, d, b.written["canvas"]); err != nil {
		return d, nil, b.changes, err
	}
	return d, slices.Sorted(maps.Keys(b.checks)), b.changes, nil
}
func (imageType) Touched(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, actor creativedocument.Actor, ops []json.RawMessage) ([]string, error) {
	if isLayerImport(ops) {
		return []string{"layers", "canvas"}, nil
	}
	if materialOp(ops) {
		if v, http := ctx.Value(readerKey{}).(readerVersion); http && v < compositeReader {
			return nil, ErrReaderUpgrade
		}
		if !MaterialsEnabled() {
			return nil, creativeops.ErrToolUnavailable
		}
		return []string{MaterialUnit}, nil
	}
	if isRepaint(ops) {
		_, u, _, err := runRepaint(ctx, tx, cur, actor, ops, false)
		return u, err
	}
	_, u, _, err := runOps(ctx, cur, ops)
	// The caller only supplies expected values. The trusted compiler, not an
	// arbitrary extra expected key, decides what this operation actually sampled.
	if reads, ok := ctx.Value(pageReadsKey{}).([]string); ok && err == nil {
		for _, unit := range reads {
			if unit != MaterialUnit && !slices.Contains(u, unit) {
				u = append(u, unit)
			}
		}
	}
	return u, err
}
func (imageType) Apply(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, actor creativedocument.Actor, retain creativedocument.Retain, ops []json.RawMessage) (creativedocument.Snapshot, creativedocument.Changes, error) {
	var d DocumentState
	var c creativedocument.Changes
	var err error
	if isLayerImport(ops) {
		return importLayers(ctx, tx, cur, actor, ops[0])
	}
	if materialOp(ops) {
		return applyMaterials(ctx, tx, cur, ops[0])
	}
	if isRepaint(ops) {
		d, _, c, err = runRepaint(ctx, tx, cur, actor, ops, true)
	} else {
		d, _, c, err = runOps(ctx, cur, ops)
	}
	if err != nil {
		return creativedocument.Snapshot{}, c, err
	}
	if r, ok := ctx.Value(decisionKey{}).(decisionImage); ok && r.materials != nil && cur.Document.ID == r.doc && cur.Revision == r.at && slices.Contains(c.Changed, MaterialUnit) {
		s, err := r.restoreDirectory(ctx, tx, cur, retain)
		return s, c, err
	}
	s, err := d.nativeSnapshot(cur)
	return s, c, err
}

func restoreCollection(old DocumentState, cur *DocumentState) {
	layers := make([]Layer, 0, len(old.Layers))
	for _, l := range old.Layers {
		if existing, err := cur.find(l.ID); err == nil {
			restored := *existing
			restored.Parent, restored.Order = l.Parent, l.Order
			layers = append(layers, restored)
		} else {
			layers = append(layers, l)
		}
	}
	cur.Layers = layers
}
func restoreOne(old DocumentState, cur *DocumentState, u string) error {
	if u == "canvas" {
		cur.Canvas = old.Canvas
		return nil
	}
	parts := strings.Split(u, ":")
	if len(parts) < 2 || parts[0] != "layer" {
		return creativeops.ErrValidation
	}
	from, err := old.find(parts[1])
	if err != nil {
		return err
	}
	dest, err := cur.find(parts[1])
	if err != nil {
		return err
	}
	switch {
	case len(parts) == 2:
		if from.Kind != dest.Kind || from.Adjustment != nil && (dest.Adjustment == nil || from.Adjustment.kind != dest.Adjustment.kind) {
			return creativeops.ErrValidation
		}
		l := *from
		l.Source = dest.Source
		l.Paint = dest.Paint
		l.Parent, l.Order, l.Root, l.Bounds = dest.Parent, dest.Order, dest.Root, dest.Bounds
		if l.Mask != nil && dest.Mask != nil {
			m := *l.Mask
			m.Root = dest.Mask.Root
			m.Paint = dest.Mask.Paint
			l.Mask = &m
		}
		*dest = l
	case len(parts) == 3 && parts[2] == "pixels" && dest.Kind == "pixel" && from.Kind == "pixel":
		dest.Root, dest.Bounds, dest.Source, dest.Paint = from.Root, from.Bounds, from.Source, from.Paint
	case len(parts) == 3 && parts[2] == "mask" && dest.Mask != nil && from.Mask != nil:
		m := *dest.Mask
		m.Root = from.Mask.Root
		m.Paint = from.Mask.Paint
		dest.Mask = &m
	default:
		return creativeops.ErrValidation
	}
	return nil
}

// Missing tiles inherit the default color. Restoring only the root or
// only the metadata across that boundary would silently invert those tiles.
func checkMaskPairs(src, cur DocumentState, units []string) error {
	requested := map[string]bool{}
	for _, u := range units {
		requested[u] = true
	}
	for _, l := range cur.Layers {
		k := "layer:" + l.ID
		if requested[k] == requested[k+":mask"] {
			continue
		}
		other, err := src.find(l.ID)
		if err != nil {
			continue
		}
		if (other.Mask == nil) != (l.Mask == nil) || l.Mask != nil && other.Mask.Default != l.Mask.Default {
			return creativeops.ErrValidation
		}
	}
	return nil
}

func restoreUnits(old, cur creativedocument.Current, units []string) (DocumentState, []string, creativedocument.Changes, error) {
	return restoreImageUnits(old, cur, units, false)
}

// Only a recorded resize can translate position-locked members. Do not grant
// that exception to arbitrary restore_units requests containing "canvas".
func originTranslation(start []Layer, end DocumentState) (int, int, bool) {
	var dx, dy int
	found := false
	if len(start) != len(end.Layers) {
		return 0, 0, false
	}
	for _, old := range start {
		next, err := end.find(old.ID)
		if err != nil || next.Kind != old.Kind {
			return 0, 0, false
		}
		x, y := next.X-old.X, next.Y-old.Y
		if old.Kind != "pixel" && old.Mask == nil {
			if x != 0 || y != 0 {
				return 0, 0, false
			}
			continue
		}
		if found && (x != dx || y != dy) {
			return 0, 0, false
		}
		dx, dy, found = x, y, true
	}
	return dx, dy, true
}

func restoreImageUnits(old, cur creativedocument.Current, units []string, resize bool) (DocumentState, []string, creativedocument.Changes, error) {
	before, err := decodeState(cur.Content.Payload)
	var c creativedocument.Changes
	if err != nil {
		return before, nil, c, err
	}
	src, err := decodeState(old.Content.Payload)
	if err != nil {
		return before, nil, c, err
	}
	if err := checkMaskPairs(src, before, units); err != nil {
		return before, nil, c, err
	}
	start := slices.Clone(before.Layers)
	initial := before.units()
	if slices.Contains(units, "layers") {
		restoreCollection(src, &before)
	}
	// Restore the shape before its dependent pixel/mask units, regardless of request order.
	ordered := slices.Clone(units)
	sort.Strings(ordered)
	targetUnits := src.units()
	for _, u := range ordered {
		if _, existed := initial[u]; existed && targetUnits[u] == nil {
			if _, exists := before.units()[u]; !exists {
				continue
			}
		}
		if u != "layers" {
			if err := restoreOne(src, &before, u); err != nil {
				return before, nil, c, err
			}
		}
	}
	// Reversing the creation of a group must also remove its locked
	// children. A normal restore, an edit to an existing locked layer or an
	// unrelated history source cannot use this path. guardPersonalHistory
	// verifies the author and every affected unit before commit.
	if cur.HistorySourceRevision > 0 && old.Revision+1 == cur.HistorySourceRevision && slices.Contains(units, "layers") {
		allowGroupReversal(start, before, cur)
	}
	if err := checkLocked(start, before, resize); err != nil {
		return before, nil, c, err
	}
	previous, err := adjustmentBases(start)
	if err != nil {
		return before, nil, c, err
	}
	final := before.units()
	touched, c := unitDiff(initial, final)
	if addsMaskedAdjustment(initial, final) && !slices.Contains(touched, "canvas") {
		touched = append(touched, "canvas")
	}
	for _, u := range units {
		if !slices.Contains(touched, u) {
			touched = append(touched, u)
		}
	}
	return before, touched, c, before.validateTransition(previous)
}
func (imageType) RestoreTouched(_ context.Context, _ store.TxAccountScope, old, cur creativedocument.Current, units []string) ([]string, error) {
	if slices.Contains(units, MaterialUnit) {
		if len(units) != 1 {
			return nil, creativeops.ErrValidation
		}
		return []string{MaterialUnit}, nil
	}
	_, u, _, err := restoreUnits(old, cur, units)
	return u, err
}
func (imageType) RestoreUnits(ctx context.Context, tx store.TxAccountScope, old, cur creativedocument.Current, _ creativedocument.Retain, units []string) (creativedocument.Snapshot, creativedocument.Changes, error) {
	if slices.Equal(units, []string{MaterialUnit}) {
		return restoreMaterials(ctx, tx, old, cur)
	}
	d, _, c, err := restoreUnits(old, cur, units)
	if err != nil {
		return creativedocument.Snapshot{}, c, err
	}
	s, err := d.nativeSnapshot(cur)
	return s, c, err
}
