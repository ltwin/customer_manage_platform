package creativeimagedoc

import (
	"encoding/json"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// A hint is a value, never a reference to an editor, sample or runnable source.
type BrushHint struct {
	Tool     string          `json:"tool"`
	Settings json.RawMessage `json:"settings"`
	Dynamics json.RawMessage `json:"dynamics,omitempty"`
	Color    string          `json:"color,omitempty"`
}

func (h *BrushHint) UnmarshalJSON(raw []byte) error {
	type fields BrushHint
	var v fields
	var keys map[string]json.RawMessage
	if len(raw) > 2048 || decodeFields(raw, &v) != nil || json.Unmarshal(raw, &keys) != nil ||
		(v.Tool != "brush" && v.Tool != "erase") {
		return creativeops.ErrValidation
	}
	for key := range keys {
		switch key {
		case "tool", "settings", "dynamics":
		case "color":
			if v.Tool != "brush" || !mattePattern.MatchString(v.Color) {
				return creativeops.ErrValidation
			}
		default:
			return creativeops.ErrValidation
		}
	}
	*h = BrushHint(v)
	if !h.validTip() {
		return creativeops.ErrValidation
	}
	return nil
}

func (h BrushHint) validTip() bool {
	var fields map[string]json.RawMessage
	if decodeFields(h.Settings, &fields) != nil {
		return false
	}
	required := []string{"size", "spacing", "hardness", "opacity", "flow", "smoothing", "pressureSize", "pressureOpacity"}
	for _, key := range required {
		if !brushSetting(key, fields[key]) {
			return false
		}
	}
	for k, v := range fields {
		if k == "preset" || slices.Contains(required, k) {
			continue
		}
		if !isShapeSetting(k) || !validShapeSetting(k, v) {
			return false
		}
	}
	var tip map[string]json.RawMessage
	if json.Unmarshal(fields["preset"], &tip) != nil || len(tip) != 2 || tip["id"] == nil || tip["version"] == nil {
		return false
	}
	if brushPreset(fields["preset"], 1) {
		return h.Dynamics == nil && (fields["aspect"] == nil || unitAspect(fields["aspect"]))
	}
	if !brushPreset(fields["preset"], 2) {
		return false
	}
	if h.Dynamics == nil {
		return true
	}
	var limits pageBrushLimits
	var d map[string]float64
	if json.Unmarshal(h.Settings, &limits) != nil || decodeFields(h.Dynamics, &d) != nil || len(d) == 0 {
		return false
	}
	for key, value := range d {
		if value < 0 || value > 2*MaxBrushDiameter || key == "min_width_px" && value > float64(limits.Size) ||
			(key != "min_width_px" && key != "start_px" && key != "end_px") {
			return false
		}
	}
	return true
}

func unitAspect(raw json.RawMessage) bool {
	var n float64
	return json.Unmarshal(raw, &n) == nil && n == 1
}

func (c PageCompletion) validHints() bool {
	if c.BrushHints == nil && !c.BrushPartial {
		return true
	}
	if c.Error != nil || c.BrushHints != nil && len(c.BrushHints) == 0 || len(c.BrushHints) > 16 {
		return false
	}
	seen := map[string]bool{}
	for _, hint := range c.BrushHints {
		raw, err := json.Marshal(hint)
		var canonical map[string]any
		if err != nil || json.Unmarshal(raw, new(BrushHint)) != nil || json.Unmarshal(raw, &canonical) != nil {
			return false
		}
		key, _ := json.Marshal(canonical)
		if seen[string(key)] {
			return false
		}
		seen[string(key)] = true
	}
	return true
}

func (c PageCompletion) hintsAllowed(j *pageJob) bool {
	if c.BrushHints == nil && !c.BrushPartial {
		return true
	}
	// The interpreter comes from the frozen plan, including source replays.
	// PageRequest.Brush is restored later, when the arguments are read.
	program := func() bool {
		env, ok := brushEnvironment(j.BrushFeatures)
		return ok && !slices.ContainsFunc(c.BrushHints, func(h BrushHint) bool {
			if h.Tool == "brush" {
				return false
			}
			return env != ContourBrush || h.Tool != "erase" || h.Color != ""
		})
	}
	if j.Kind == "paint_image" {
		return program()
	}
	if j.Kind != "edit_image_doc" || j.Decision != "" {
		return false
	}
	var plan struct {
		Repaint    json.RawMessage
		Operations []struct{ Op string }
	}
	if json.Unmarshal(j.Input, &plan) != nil {
		return false
	}
	if len(plan.Repaint) > 0 {
		return program()
	}
	count := map[string]int{}
	for _, op := range plan.Operations {
		if op.Op == "brush" || op.Op == "erase" {
			count[op.Op]++
		}
	}
	if len(count) == 0 {
		return false
	}
	for _, h := range c.BrushHints {
		count[h.Tool]--
		if count[h.Tool] < 0 {
			return false
		}
	}
	return true
}
