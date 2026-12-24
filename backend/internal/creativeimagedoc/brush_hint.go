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
	var settings map[string]json.RawMessage
	if creativeops.Decode(v.Settings, &settings) != nil || brushTipIssue(settings, v.Dynamics) != "" {
		return creativeops.ErrValidation
	}
	*h = BrushHint(v)
	return nil
}

// Validate both directions with the same controls. Only report known
// field names to the caller, never copy an unknown key into a diagnostic.
func brushTipIssue(fields map[string]json.RawMessage, dynamics json.RawMessage) string {
	required := []string{"size", "spacing", "hardness", "opacity", "flow", "smoothing", "pressureSize", "pressureOpacity"}
	for _, key := range required {
		if string(fields[key]) == "null" || !brushSetting(key, fields[key]) {
			return ".settings." + key
		}
	}
	for k, v := range fields {
		if k == "preset" || slices.Contains(required, k) {
			continue
		}
		if !isShapeSetting(k) {
			return ".settings"
		}
		if !validShapeSetting(k, v) {
			return ".settings." + k
		}
	}
	var tip map[string]json.RawMessage
	preset := fields["preset"]
	if json.Unmarshal(preset, &tip) != nil || len(tip) != 2 || tip["id"] == nil || tip["version"] == nil {
		return ".settings.preset"
	}
	if brushPreset(preset, 1) {
		if dynamics != nil || (fields["aspect"] != nil && !unitAspect(fields["aspect"])) {
			return ".settings.preset"
		}
		return ""
	}
	if !brushPreset(preset, 2) {
		return ".settings.preset"
	}
	if dynamics == nil {
		return ""
	}
	var size int
	if json.Unmarshal(fields["size"], &size) != nil {
		return ".settings.size"
	}
	return brushTaperIssue(dynamics, size)
}

func brushTaperIssue(raw json.RawMessage, size int) string {
	var d map[string]json.RawMessage
	if creativeops.Decode(raw, &d) != nil || len(d) == 0 {
		return ".dynamics"
	}
	for key, v := range d {
		if key != "min_width_px" && key != "start_px" && key != "end_px" {
			return ".dynamics"
		}
		var n float64
		if string(v) == "null" || json.Unmarshal(v, &n) != nil || n < 0 || n > 2*MaxBrushDiameter || key == "min_width_px" && n > float64(size) {
			return ".dynamics." + key
		}
	}
	return ""
}

func unitAspect(raw json.RawMessage) bool {
	var n float64
	return json.Unmarshal(raw, &n) == nil && n == 1
}

// SuggestBrush supplies defaults only for explicitly shared suggestions.
// An inbound user brush still has to be a complete, frozen snapshot.
func SuggestBrush(fields map[string]json.RawMessage) (BrushHint, string) {
	h := BrushHint{Tool: "brush", Dynamics: fields["dynamics"]}
	if v := fields["tool"]; v != nil && (string(v) == "null" || json.Unmarshal(v, &h.Tool) != nil || h.Tool != "brush" && h.Tool != "erase") {
		return h, ".tool"
	}
	if v := fields["color"]; v != nil && (h.Tool != "brush" || json.Unmarshal(v, &h.Color) != nil || !mattePattern.MatchString(h.Color)) {
		return h, ".color"
	}
	settings := map[string]json.RawMessage{
		"preset":  json.RawMessage(`{"id":"round-hard","version":2}`),
		"spacing": json.RawMessage("25"), "flow": json.RawMessage("100"),
		"opacity": json.RawMessage("100"), "smoothing": json.RawMessage("0"),
		"pressureSize": json.RawMessage("false"), "pressureOpacity": json.RawMessage("false"),
	}
	if creativeops.Decode(fields["settings"], &settings) != nil {
		return h, ".settings"
	}
	if settings["hardness"] == nil {
		var p struct{ ID string }
		if json.Unmarshal(settings["preset"], &p) != nil {
			return h, ".settings.preset"
		}
		settings["hardness"] = json.RawMessage("100")
		if p.ID == "round-soft" {
			settings["hardness"] = json.RawMessage("0")
		}
	}
	if issue := brushTipIssue(settings, h.Dynamics); issue != "" {
		return h, issue
	}
	h.Settings, _ = json.Marshal(settings)
	if raw, err := json.Marshal(h); err != nil || len(raw) > 2048 {
		return h, ".settings"
	}
	return h, ""
}

// Only pre-share clients still send a palette. Validate their original
// envelope and fingerprint for idempotent completion, never publish it.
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

// Old clients may report a partial or mismatched set. It never reaches
// the document, the task result or the artist's picker. Still require a
// genuine paint job, as before.
func (c PageCompletion) legacyHintsAllowed(j *pageJob) bool {
	if c.BrushHints == nil && !c.BrushPartial {
		return true
	}
	if j.Kind == "paint_image" {
		return true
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
		return true
	}
	for _, op := range plan.Operations {
		if op.Op == "brush" || op.Op == "erase" {
			return true
		}
	}
	return false
}
