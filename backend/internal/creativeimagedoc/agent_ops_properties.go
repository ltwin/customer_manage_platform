package creativeimagedoc

import (
	"encoding/json"
	"fmt"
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

// Preserve the source operation and layer indices. Only fixed field names
// and hints are safe to publish, never arbitrary layer names or JSON values.
func layerInputProblem(path, hint string) error {
	return &creativeops.FieldError{Err: creativeops.ErrValidation, Op: -1, Path: path, Reason: "invalid_layer_input", Message: hint}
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
	problem := func(field, hint string) (Layer, error) {
		return Layer{}, layerInputProblem(fmt.Sprintf("layers[%d].%s", len(pending), field), hint)
	}
	if fields["id"] != nil {
		return problem("id", "新增图层的 id 由系统分配，请省略。要在本批引用新层，可设置 key 并用 $key 引用")
	}
	for key := range fields {
		if strings.ToLower(key) != key || slices.Contains([]string{"pixel_bounds", "transform_source", "manifest_root_id"}, key) {
			return Layer{}, creativeops.ErrValidation
		}
	}
	var key string
	const keyHint = "key 请用本批唯一的英文标识，以字母开头，后接字母、数字、下划线或短横线，最多 64 字符。无需引用时可省略"
	if fields["key"] != nil && (json.Unmarshal(fields["key"], &key) != nil || key == "") {
		return problem("key", keyHint)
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
	if !between(l.Opacity, 0, 1) {
		return problem("opacity", "opacity 取 0 到 1，完全不透明时填 1 或省略")
	}
	if !between(l.Fill, 0, 1) {
		return problem("fill_opacity", "fill_opacity 取 0 到 1，默认 1")
	}
	if strings.TrimSpace(l.Name) == "" {
		return problem("name", "请给新图层填写非空名称")
	}
	if err := p.placeNewLayer(&l, pending, fields["order"] != nil); err != nil {
		return Layer{}, err
	}
	l.ID, err = p.allocate(key)
	if err != nil {
		return problem("key", keyHint)
	}
	return l, nil
}

func (p *agentCompiler) placeNewLayer(l *Layer, pending []Layer, explicit bool) error {
	path := fmt.Sprintf("layers[%d].order", len(pending))
	if l.Order < 0 {
		return layerInputProblem(path, "order 须为非负整数，省略时放在同级最上方")
	}
	for _, layers := range [][]Layer{p.doc.Layers, pending} {
		for _, other := range layers {
			if mergeParent(l.Parent) != mergeParent(other.Parent) {
				continue
			}
			if !explicit {
				l.Order = max(l.Order, other.Order+1)
			} else if l.Order == other.Order {
				return layerInputProblem(path, "同级已有图层使用该 order。放在最上方请省略 order，指定位置须用空闲层序")
			}
		}
	}
	return nil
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
