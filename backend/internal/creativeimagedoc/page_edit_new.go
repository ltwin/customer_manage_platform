package creativeimagedoc

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

type pageAdd struct {
	Op      string   `json:"op"`
	Layers  []Layer  `json:"layers"`
	Neutral []string `json:"neutral"`
}

func neutralRequested(fields map[string]any) bool {
	layers, _ := fields["layers"].([]any)
	for _, raw := range layers {
		l, _ := raw.(map[string]any)
		if _, ok := l["fill_neutral"]; ok {
			return true
		}
	}
	return false
}

// Forged IDs and roots have no representation in the model protocol.
// Allocate once before dispatch and never accept alternate layer properties.
func (c *agentCompiler) prepareAddition(p PageRequest, raw json.RawMessage) (json.RawMessage, error) {
	var input struct {
		Op     string
		Layers []map[string]any
	}
	if p.Selection != nil && p.Selection.Usage == "limited" || decodeFields(raw, &input) != nil || len(input.Layers) == 0 {
		return nil, creativeops.ErrValidation
	}
	var at []int
	for i, l := range input.Layers {
		if flag, ok := l["fill_neutral"]; ok {
			if flag != true || l["kind"] != "pixel" {
				return nil, creativeops.ErrValidation
			}
			at = append(at, i)
			delete(l, "fill_neutral")
		}
		if !validAgentFields(l, "add_layers") {
			return nil, creativeops.ErrValidation
		}
	}
	data, err := json.Marshal(agentCommand{"op": "add_layers", "layers": input.Layers})
	if err != nil {
		return nil, err
	}
	n := len(c.doc.Layers)
	if err = c.step(data); err != nil {
		return nil, err
	}
	add := pageAdd{Op: "add_layers", Layers: c.doc.Layers[n:], Neutral: []string{}}
	for _, i := range at {
		l := add.Layers[i]
		if l.X != 0 || l.Y != 0 || slices.Contains(strings.Fields("normal dissolve darker_color lighter_color hard_mix hue saturation color luminosity"), l.Blend) {
			return nil, creativeops.ErrValidation
		}
		add.Neutral = append(add.Neutral, l.ID)
	}
	for _, l := range add.Layers {
		c.touchFaces(l)
	}
	return json.Marshal(add)
}

func (add pageAdd) validate(canvas Canvas, raw json.RawMessage) ([]Layer, error) {
	var cmd struct {
		Op     string
		Layers []Layer
	}
	if decodeFields(raw, &cmd) != nil || cmd.Op != "add_layers" || len(cmd.Layers) != len(add.Layers) {
		return nil, creativeops.ErrValidation
	}
	for i, l := range cmd.Layers {
		if slices.Contains(add.Neutral, l.ID) {
			if !rootID.MatchString(l.Root) || l.Bounds != (Bounds{Width: canvas.Width, Height: canvas.Height}) {
				return nil, creativeops.ErrValidation
			}
			l.Root = ""
			l.Bounds = Bounds{}
		}
		if !reflect.DeepEqual(l, add.Layers[i]) {
			return nil, creativeops.ErrValidation
		}
	}
	return cmd.Layers, nil
}

// The document allows a single write to each unit. Fold a new layer's
// subsequent painting into its initial raster; never fold existing targets.
func foldPageAdd(d DocumentState, input pageEditInput, ops []json.RawMessage) ([]json.RawMessage, error) {
	var add pageAdd
	if err := json.Unmarshal(input.Operations[0], &add); err != nil {
		return nil, err
	}
	if add.Op != "add_layers" {
		return ops, nil
	}
	if len(ops) == 0 {
		return nil, creativeops.ErrValidation
	}
	layers, err := add.validate(d.Canvas, ops[0])
	if err != nil {
		return nil, err
	}
	out := []json.RawMessage{ops[0]}
	for _, op := range ops[1:] {
		var tag struct{ ID string }
		if err = json.Unmarshal(op, &tag); err != nil {
			return nil, err
		}
		i := slices.IndexFunc(layers, func(l Layer) bool { return l.ID == tag.ID })
		if i < 0 {
			out = append(out, op)
			continue
		}
		if !pagePixels(op, tag.ID, "image") && !pagePixels(op, tag.ID, "mask") {
			return nil, creativeops.ErrValidation
		}
		cmd := DocumentState{Layers: layers}
		var typ struct{ Op string }
		if err = json.Unmarshal(op, &typ); err != nil {
			return nil, err
		}
		if err = cmd.applyOne(typ.Op, op); err != nil {
			return nil, err
		}
	}
	// Validate the full response before dropping only a newly painted
	// transparent target. A sibling adjustment or a deliberately blank
	// layer has its own meaning, even when a stroke elsewhere cancels.
	if len(input.BrushFeatures) > 0 {
		layers = omitCancelledTargets(input, layers)
		if len(layers) == 0 {
			return out[1:], nil
		}
	}
	out[0], err = json.Marshal(agentCommand{"op": "add_layers", "layers": layers})
	return out, err
}

func omitCancelledTargets(input pageEditInput, layers []Layer) []Layer {
	painted := make(map[string]bool)
	for _, raw := range input.Operations {
		var op pageOp
		if json.Unmarshal(raw, &op) == nil && op.stroke() && op.Face != "mask" {
			painted[op.ID] = true
		}
	}
	// Do not detach a clipping group from its base. Only collapse gaps
	// within the same parent, preserving the other IDs and relative order.
	var removed []Layer
	for _, l := range layers {
		if !painted[l.ID] || l.Kind != "pixel" || l.Root != "" || l.Mask != nil || l.Clipped {
			continue
		}
		if !slices.ContainsFunc(layers, func(next Layer) bool {
			return next.Clipped && next.Order == l.Order+1 && reflect.DeepEqual(l.Parent, next.Parent)
		}) {
			removed = append(removed, l)
		}
	}
	if len(removed) == 0 {
		return layers
	}
	out := make([]Layer, 0, len(layers)-len(removed))
	for _, l := range layers {
		if slices.ContainsFunc(removed, func(drop Layer) bool { return drop.ID == l.ID }) {
			continue
		}
		order := l.Order
		for _, drop := range removed {
			if drop.Order < order && reflect.DeepEqual(drop.Parent, l.Parent) {
				l.Order--
			}
		}
		out = append(out, l)
	}
	return out
}
