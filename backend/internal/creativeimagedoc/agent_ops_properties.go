package creativeimagedoc

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func (p *agentCompiler) update(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op     string
		Layers []LayerPatch
	}
	if decodeFields(raw, &v) != nil || len(v.Layers) == 0 || len(v.Layers) > 512 {
		return nil, creativeops.ErrValidation
	}
	for i, patch := range v.Layers {
		if patch == (LayerPatch{ID: patch.ID}) {
			return nil, creativeops.ErrValidation
		}
		pos := patch.X != nil || patch.Y != nil
		unlock := patch.Locked != nil && !*patch.Locked && patch == (LayerPatch{ID: patch.ID, Locked: patch.Locked})
		l, err := p.target(patch.ID, pos, unlock)
		if err != nil || pos && l.Kind != "pixel" && l.Mask == nil {
			return nil, creativeops.ErrValidation
		}
		v.Layers[i].ID = l.ID
	}
	return agentCommand{"op": "update_layers", "layers": v.Layers}, nil
}

func (p *agentCompiler) mask(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op, ID string
		Mask   json.RawMessage
	}
	if decodeFields(raw, &v, "mask") != nil || v.Mask == nil {
		return nil, creativeops.ErrValidation
	}
	l, err := p.target(v.ID, false, false)
	if err != nil {
		return nil, err
	}
	var mask *LayerMask
	if json.Unmarshal(v.Mask, &mask) != nil || (l.Mask == nil) == (mask == nil) || mask != nil && mask.Root != "" {
		return nil, creativeops.ErrValidation
	}
	if mask == nil {
		p.destructive = true
	}
	p.touched["canvas"] = true
	p.touched["layer:"+l.ID+":mask"] = true
	return agentCommand{"op": "set_layer_mask", "id": l.ID, "mask": mask}, nil
}

func (p *agentCompiler) resize(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op     string
		Canvas Canvas
		X      int `json:"shift_x"`
		Y      int `json:"shift_y"`
	}
	if decodeFields(raw, &v) != nil || v.X < -200000 || v.X > 200000 || v.Y < -200000 || v.Y > 200000 {
		return nil, creativeops.ErrValidation
	}
	// Changing the frame is a document operation. Like the editor it shifts
	// locked layers along with the origin, but still needs a full read.
	p.touched["layers"] = true
	for _, l := range p.doc.Layers {
		if _, exists := p.original[l.ID]; exists && !p.read[l.ID] {
			return nil, creativeops.ErrValidation
		}
		p.touched["layer:"+l.ID] = true
	}
	return agentCommand{"op": "resize_canvas", "canvas": v.Canvas, "shift_x": v.X, "shift_y": v.Y}, nil
}

func (p *agentCompiler) translate(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op     string
		IDs    []string
		DX, DY *int
	}
	if decodeFields(raw, &v) != nil || v.DX == nil || v.DY == nil {
		return nil, creativeops.ErrValidation
	}
	layers, err := p.subtrees(v.IDs, true)
	if err != nil {
		return nil, err
	}
	var patches []LayerPatch
	for _, l := range layers {
		if l.Kind == "pixel" || l.Mask != nil {
			x, y := l.X+*v.DX, l.Y+*v.DY
			patches = append(patches, LayerPatch{ID: l.ID, X: &x, Y: &y})
		}
	}
	if len(patches) == 0 {
		return nil, creativeops.ErrValidation
	}
	return agentCommand{"op": "update_layers", "layers": patches}, nil
}

func (p *agentCompiler) add(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op     string
		Layers []json.RawMessage
	}
	if decodeFields(raw, &v) != nil || len(v.Layers) == 0 || len(v.Layers)+len(p.doc.Layers) > 512 {
		return nil, creativeops.ErrValidation
	}
	p.touched["layers"] = true
	var layers []Layer
	for _, r := range v.Layers {
		l, err := p.newLayer(r, layers)
		if err != nil {
			return nil, err
		}
		layers = append(layers, l)
	}
	return agentCommand{"op": "add_layers", "layers": layers}, nil
}

func (p *agentCompiler) newLayer(raw json.RawMessage, pending []Layer) (Layer, error) {
	var fields map[string]json.RawMessage
	if decodeFields(raw, &fields, "parent_id") != nil {
		return Layer{}, creativeops.ErrValidation
	}
	for key := range fields {
		if strings.ToLower(key) != key || slices.Contains([]string{"id", "pixel_bounds", "transform_source", "manifest_root_id"}, key) {
			return Layer{}, creativeops.ErrValidation
		}
	}
	var key string
	if fields["key"] != nil && (json.Unmarshal(fields["key"], &key) != nil || key == "") {
		return Layer{}, creativeops.ErrValidation
	}
	delete(fields, "key")
	body, err := json.Marshal(fields)
	if err != nil {
		return Layer{}, err
	}
	l := Layer{Visible: true, Opacity: 1, Fill: 1, Blend: "normal", Color: "none"}
	if creativeops.Decode(body, &l) != nil || l.ID != "" || l.Source != nil || l.Root != "" || l.Mask != nil && l.Mask.Root != "" {
		return Layer{}, creativeops.ErrValidation
	}
	if l.Kind == "group" && fields["blend_mode"] == nil {
		l.Blend = "pass_through"
	}
	if l.Parent != nil {
		id := p.resolve(*l.Parent)
		if !slices.ContainsFunc(pending, func(prev Layer) bool {
			return prev.ID == id && prev.Kind == "group" && !prev.Locked && !prev.PositionLocked
		}) {
			if _, err := p.target(id, true, false); err != nil {
				return Layer{}, err
			}
		}
		l.Parent = &id
	}
	if fields["order"] == nil {
		for _, other := range slices.Concat(p.doc.Layers, pending) {
			if mergeParent(l.Parent) == mergeParent(other.Parent) {
				l.Order = max(l.Order, other.Order+1)
			}
		}
	}
	l.ID, err = p.allocate(key)
	return l, err
}

// Normalize consecutive property edits into a single document write. A
// newly added layer can absorb its own properties without a second write.
// finish checks semantic equivalence, even if another op has read this layer.
func (p *agentCompiler) appendCommand(cmd agentCommand) error {
	if len(p.ops) == 0 {
		p.ops = append(p.ops, cmd)
		return nil
	}
	last := p.ops[len(p.ops)-1]
	if cmd["op"] == "add_layers" && last["op"] == "add_layers" && cmd["placements"] == nil && last["placements"] == nil {
		current, _ := last["layers"].([]Layer)
		add, _ := cmd["layers"].([]Layer)
		last["layers"] = append(current, add...)
		return nil
	}
	patches, ok := cmd["layers"].([]LayerPatch)
	if !ok {
		p.ops = append(p.ops, cmd)
		return nil
	}
	left := []LayerPatch{}
	for _, patch := range patches {
		if !p.foldNewLayer(patch) {
			left = append(left, patch)
		}
	}
	if len(left) == 0 {
		return nil
	}
	if existing, ok := last["layers"].([]LayerPatch); ok {
		return mergeAgentPatches(last, append(existing, left...))
	}
	cmd["layers"] = left
	p.ops = append(p.ops, cmd)
	return nil
}

func (p *agentCompiler) foldNewLayer(patch LayerPatch) bool {
	if _, exists := p.original[patch.ID]; exists {
		return false
	}
	for _, prior := range p.ops {
		layers, _ := prior["layers"].([]Layer)
		for i := range layers {
			if layers[i].ID == patch.ID {
				return patch.apply(&layers[i]) == nil
			}
		}
	}
	return false
}

func mergeAgentPatches(cmd agentCommand, patches []LayerPatch) error {
	byID := map[string]map[string]any{}
	var ids []string
	for _, patch := range patches {
		raw, err := json.Marshal(patch)
		if err != nil {
			return err
		}
		var fields map[string]any
		if err = creativeops.Decode(raw, &fields); err != nil {
			return err
		}
		prev := byID[patch.ID]
		if prev == nil {
			byID[patch.ID] = fields
			ids = append(ids, patch.ID)
			continue
		}
		oldMask, _ := prev["mask_properties"].(map[string]any)
		newMask, _ := fields["mask_properties"].(map[string]any)
		if oldMask != nil && newMask != nil {
			maps.Copy(oldMask, newMask)
			delete(fields, "mask_properties")
		}
		maps.Copy(prev, fields)
	}
	merged := make([]LayerPatch, len(ids))
	for i, id := range ids {
		raw, err := json.Marshal(byID[id])
		if err != nil {
			return err
		}
		if err = json.Unmarshal(raw, &merged[i]); err != nil {
			return err
		}
	}
	cmd["layers"] = merged
	return nil
}
