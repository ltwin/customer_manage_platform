package creativeimagedoc

import (
	"encoding/json"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// Adjustment is immutable. Copies, unit diffs and export fingerprints all see
// the same canonical value even after JSONB reorders the object keys.
type Adjustment struct {
	kind      string
	canonical string
}

func (a Adjustment) MarshalJSON() ([]byte, error) {
	if a.canonical == "" {
		return nil, creativeops.ErrValidation
	}
	return []byte(a.canonical), nil
}

func (a *Adjustment) UnmarshalJSON(raw []byte) error {
	// Decode rejects duplicate keys and keeps json.Number. Maps also avoid Go's
	// case folding and null-to-zero coercions for scalar struct fields.
	var obj map[string]any
	if err := creativeops.Decode(raw, &obj); err != nil {
		return err
	}
	kind, _ := obj["type"].(string)
	settings, _ := obj["settings"].(map[string]any)
	if len(obj) != 3 || obj["version"] != json.Number("1") || !validSettings(kind, settings) {
		return creativeops.ErrValidation
	}
	// JSONB stores the integer -0 as 0. Match that normalization before
	// comparing units or an apparent write could vanish on the next read.
	for key, value := range settings {
		settings[key] = normalizeZero(value)
	}
	canonical, err := json.Marshal(obj)
	if err != nil {
		return err
	}
	*a = Adjustment{kind, string(canonical)}
	return nil
}

func normalizeZero(v any) any {
	if values, ok := v.([]any); ok {
		for i, item := range values {
			values[i] = normalizeZero(item)
		}
	} else if v == json.Number("-0") {
		return json.Number("0")
	}
	return v
}

func validSettings(kind string, s map[string]any) bool {
	switch kind {
	case "curves", "levels":
		if len(s) != 4 {
			return false
		}
		for _, k := range []string{"rgb", "red", "green", "blue"} {
			if kind == "curves" && !validCurve(s[k]) || kind == "levels" && !validLevels(s[k]) {
				return false
			}
		}
		return true
	case "hue_saturation":
		return len(s) == 7 && validTriples(s, 180, "master", "reds", "yellows", "greens", "cyans", "blues", "magentas")
	case "brightness_contrast":
		return len(s) == 2 && inRange(s["brightness"], -150, 150) && inRange(s["contrast"], -50, 100)
	case "color_balance":
		_, ok := s["preserve_luminosity"].(bool)
		return ok && len(s) == 4 && validTriples(s, 100, "shadows", "midtones", "highlights")
	}
	return false
}

func integer(v any) (int64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, err := n.Int64()
	return i, err == nil
}

func inRange(v any, minValue, maxValue int64) bool {
	n, ok := integer(v)
	return ok && n >= minValue && n <= maxValue
}

func validCurve(v any) bool {
	points, _ := v.([]any)
	if len(points) < 2 || len(points) > 16 {
		return false
	}
	prev := int64(-1)
	for i, p := range points {
		xy, _ := p.([]any)
		if len(xy) != 2 || !inRange(xy[1], 0, 255) {
			return false
		}
		x, ok := integer(xy[0])
		if !ok || i == 0 && x != 0 || x <= prev {
			return false
		}
		prev = x
	}
	return prev == 255
}

func validLevels(v any) bool {
	a, _ := v.([]any)
	if len(a) != 5 {
		return false
	}
	black, okBlack := integer(a[0])
	white, okWhite := integer(a[2])
	return okBlack && okWhite && 0 <= black && black < white && white <= 255 &&
		inRange(a[1], 10, 999) && inRange(a[3], 0, 255) && inRange(a[4], 0, 255)
}

func validTriples(s map[string]any, firstMax int64, keys ...string) bool {
	for _, k := range keys {
		a, _ := s[k].([]any)
		if len(a) != 3 || !inRange(a[0], -firstMax, firstMax) || !inRange(a[1], -100, 100) || !inRange(a[2], -100, 100) {
			return false
		}
	}
	return true
}

// Zero is meaningful for most layer fields. Missing coordinates or bounds
// must not silently create a well-formed adjustment with an empty rectangle.
func checkAdjustmentInput(raw []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return creativeops.ErrValidation
	}
	for _, key := range []string{"id", "kind", "name", "parent_id", "order", "visible", "color_tag", "blend_mode", "opacity", "fill_opacity", "locked_position", "locked_all", "offset_x", "offset_y", "pixel_bounds", "adjustment"} {
		if fields[key] == nil {
			return creativeops.ErrValidation
		}
	}
	var bounds map[string]*int
	if fields["manifest_root_id"] != nil || fields["transform_source"] != nil ||
		json.Unmarshal(fields["pixel_bounds"], &bounds) != nil || len(bounds) != 4 ||
		bounds["x"] == nil || bounds["y"] == nil || bounds["width"] == nil || bounds["height"] == nil {
		return creativeops.ErrValidation
	}
	return nil
}
