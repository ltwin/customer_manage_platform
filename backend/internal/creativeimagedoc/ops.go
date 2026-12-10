package creativeimagedoc

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"sort"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The collection owns identity, ordering and parentage. Property patches
// cannot write a manifest reference or silently move a layer between groups.
type LayerPatch struct {
	ID             string   `json:"id"`
	Name           *string  `json:"name,omitempty"`
	Visible        *bool    `json:"visible,omitempty"`
	Color          *string  `json:"color_tag,omitempty"`
	Blend          *string  `json:"blend_mode,omitempty"`
	Opacity        *float64 `json:"opacity,omitempty"`
	Fill           *float64 `json:"fill_opacity,omitempty"`
	PositionLocked *bool    `json:"locked_position,omitempty"`
	Locked         *bool    `json:"locked_all,omitempty"`
	X              *int     `json:"offset_x,omitempty"`
	Y              *int     `json:"offset_y,omitempty"`
}

func setField[T any](dst *T, v *T) {
	if v != nil {
		*dst = *v
	}
}
func (p LayerPatch) apply(l *Layer) error {
	if l.Locked && (p.Locked == nil || *p.Locked) {
		return creativeops.ErrValidation
	}
	if l.PositionLocked && (p.X != nil || p.Y != nil) {
		return creativeops.ErrValidation
	}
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
	switch op {
	case "add_layers":
		return d.addLayers(raw)
	case "update_layers":
		return d.updateLayers(raw)
	case "reparent_layers":
		return d.reparentLayers(raw)
	case "duplicate_layers":
		return d.duplicateLayers(raw)
	case "remove_layers":
		return d.removeLayers(raw)
	case "merge_layers":
		return d.mergeLayers(raw)
	case "set_layer_pixels":
		return d.setLayerPixels(raw)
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
		Op     string
		Layers []Layer `json:"layers"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	d.Layers = append(d.Layers, v.Layers...)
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
	for _, p := range v.Layers {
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
	for _, p := range v.Layers {
		l, err := d.find(p.ID)
		if err != nil || l.Locked || l.PositionLocked {
			return creativeops.ErrValidation
		}
		l.Parent, l.Order = p.Parent, p.Order
	}
	return nil
}

func (d *DocumentState) duplicateLayers(raw json.RawMessage) error {
	var v struct {
		Op     string
		Layers []copyLayer `json:"layers"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	for _, p := range v.Layers {
		l, err := d.find(p.Source)
		if err != nil {
			return err
		}
		duplicate := *l
		duplicate.ID, duplicate.Parent, duplicate.Order = p.ID, p.Parent, p.Order
		d.Layers = append(d.Layers, duplicate)
	}
	return nil
}

func (d *DocumentState) removeLayers(raw json.RawMessage) error {
	var v struct {
		Op  string
		IDs []string `json:"ids"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	return d.drop(v.IDs)
}

func (d *DocumentState) mergeLayers(raw json.RawMessage) error {
	var v struct {
		Op    string
		IDs   []string `json:"ids"`
		Layer Layer    `json:"layer"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	if len(v.IDs) < 2 || v.Layer.Kind != "pixel" {
		return creativeops.ErrValidation
	}
	if err := d.drop(v.IDs); err != nil {
		return err
	}
	d.Layers = append(d.Layers, v.Layer)
	return nil
}

func (d *DocumentState) setLayerPixels(raw json.RawMessage) error {
	var v struct {
		Op string
		pixels
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	l, err := d.find(v.ID)
	if err != nil || l.Kind != "pixel" || l.Locked {
		return creativeops.ErrValidation
	}
	l.Root, l.Bounds, l.Source = v.Root, v.Bounds, v.Source
	return nil
}

func (d *DocumentState) setLayerMask(raw json.RawMessage) error {
	var v struct {
		Op   string
		ID   string
		Mask *LayerMask
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	l, err := d.find(v.ID)
	if err != nil || l.Locked {
		return creativeops.ErrValidation
	}
	l.Mask = v.Mask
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
		if layer.Kind == "pixel" {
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
	l.Bounds = Bounds{}
	if l.Mask != nil {
		m := *l.Mask
		m.Root = ""
		l.Mask = &m
	}
	return l
}

type unitMap map[string]any

func (d *DocumentState) units() unitMap {
	positions := make(map[string]placement, len(d.Layers))
	values := unitMap{"canvas": d.Canvas, "layers": positions}
	for _, l := range d.Layers {
		positions[l.ID] = placement{l.ID, l.Parent, l.Order}
		k := "layer:" + l.ID
		values[k] = layerAttributes(l)
		if l.Kind == "pixel" {
			values[k+":pixels"] = pixels{ID: l.ID, Root: l.Root, Bounds: l.Bounds, Source: l.Source}
		}
		if l.Mask != nil {
			values[k+":mask"] = l.Mask.Root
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
func runOps(cur creativedocument.Current, ops []json.RawMessage) (DocumentState, []string, creativedocument.Changes, error) {
	d, err := decodeState(cur.Content.Payload)
	var touched []string
	var changes creativedocument.Changes
	if err != nil {
		return d, nil, changes, err
	}
	for _, raw := range ops {
		var tag struct {
			Op string `json:"op"`
		}
		if err := json.Unmarshal(raw, &tag); err != nil {
			return d, nil, changes, err
		}
		before := d.units()
		if err := d.applyOne(tag.Op, raw); err != nil {
			return d, nil, changes, err
		}
		if err := d.validate(); err != nil {
			return d, nil, changes, err
		}
		units, c := unitDiff(before, d.units())
		if len(c.Changed)+len(c.Removed) == 0 {
			return d, nil, changes, creativeops.ErrValidation
		}
		// A translated origin revises the canvas even when its dimensions stay the same.
		if tag.Op == "resize_canvas" && !slices.Contains(units, "canvas") {
			units = append(units, "canvas")
			c.Changed = append(c.Changed, "canvas")
		}
		touched = append(touched, units...)
		changes.Changed = append(changes.Changed, c.Changed...)
		changes.Removed = append(changes.Removed, c.Removed...)
	}
	return d, touched, changes, nil
}
func (imageType) Touched(_ context.Context, _ store.TxAccountScope, cur creativedocument.Current, _ creativedocument.Actor, ops []json.RawMessage) ([]string, error) {
	_, u, _, err := runOps(cur, ops)
	return u, err
}
func (imageType) Apply(_ context.Context, _ store.TxAccountScope, cur creativedocument.Current, _ creativedocument.Actor, _ creativedocument.Retain, ops []json.RawMessage) (creativedocument.Snapshot, creativedocument.Changes, error) {
	d, _, c, err := runOps(cur, ops)
	if err != nil {
		return creativedocument.Snapshot{}, c, err
	}
	s, err := d.snapshot()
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
		l := *from
		l.Source = dest.Source
		l.Parent, l.Order, l.Root, l.Bounds = dest.Parent, dest.Order, dest.Root, dest.Bounds
		if l.Mask != nil && dest.Mask != nil {
			m := *l.Mask
			m.Root = dest.Mask.Root
			l.Mask = &m
		}
		*dest = l
	case len(parts) == 3 && parts[2] == "pixels" && dest.Kind == "pixel" && from.Kind == "pixel":
		dest.Root, dest.Bounds, dest.Source = from.Root, from.Bounds, from.Source
	case len(parts) == 3 && parts[2] == "mask" && dest.Mask != nil && from.Mask != nil:
		m := *dest.Mask
		m.Root = from.Mask.Root
		dest.Mask = &m
	default:
		return creativeops.ErrValidation
	}
	return nil
}
func restoreUnits(old, cur creativedocument.Current, units []string) (DocumentState, []string, creativedocument.Changes, error) {
	before, err := decodeState(cur.Content.Payload)
	var c creativedocument.Changes
	if err != nil {
		return before, nil, c, err
	}
	src, err := decodeState(old.Content.Payload)
	if err != nil {
		return before, nil, c, err
	}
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
	touched, c := unitDiff(initial, before.units())
	for _, u := range units {
		if !slices.Contains(touched, u) {
			touched = append(touched, u)
		}
	}
	return before, touched, c, before.validate()
}
func (imageType) RestoreTouched(_ context.Context, _ store.TxAccountScope, old, cur creativedocument.Current, units []string) ([]string, error) {
	_, u, _, err := restoreUnits(old, cur, units)
	return u, err
}
func (imageType) RestoreUnits(_ context.Context, _ store.TxAccountScope, old, cur creativedocument.Current, _ creativedocument.Retain, units []string) (creativedocument.Snapshot, creativedocument.Changes, error) {
	d, _, c, err := restoreUnits(old, cur, units)
	if err != nil {
		return creativedocument.Snapshot{}, c, err
	}
	s, err := d.snapshot()
	return s, c, err
}
