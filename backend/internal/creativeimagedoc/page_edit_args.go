package creativeimagedoc

import (
	"encoding/json"
	"math"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

type pageOp struct {
	Op            string   `json:"op"`
	ID            string   `json:"id"`
	IDs           []string `json:"ids"`
	Invert        bool     `json:"invert"`
	Face          string   `json:"face"`
	Rect          *Bounds  `json:"rect"`
	Discard       bool     `json:"discard_pixels"`
	FromSelection bool     `json:"from_selection"`
	Content       string   `json:"content_revision_id"`
	MaterialEntry string   `json:"material_entry,omitempty"`
	OutputID      string   `json:"output_id"`
	Width         int      `json:"width"`
	Height        int      `json:"height"`
	MaskVersion   string   `json:"mask_version"`
	Shape         string   `json:"shape"`
	Input         string   `json:"input_id"`
	X             *float64 `json:"x"`
	Y             *float64 `json:"y"`
	ScaleX        *float64 `json:"scale_x"`
	ScaleY        *float64 `json:"scale_y"`
	Rotation      float64  `json:"rotation_deg"`
	DX            float64  `json:"dx"`
	DY            float64  `json:"dy"`
}

var pageFields = map[string]string{
	"repaint":        "id face mode params",
	"select":         "shape mode points rect feather input_id",
	"load_mask":      "id mode",
	"set_context":    "ids face tool foreground background brush viewport",
	"sample":         "id face x y size",
	"fill":           "id face color opacity settings",
	"bucket":         "id face color opacity seed settings",
	"gradient":       "id face line settings opacity",
	"invert":         "id face",
	"brush":          "id face color settings samples points",
	"erase":          "id face settings samples points",
	"burn":           "id face settings samples points",
	"dodge":          "id face settings samples points",
	"copy_selection": "id",
	"merge":          "ids",
	"place":          "content_revision_id title dx dy rotation_deg scale_x scale_y",
	"mask":           "id from_selection invert",
	"crop":           "rect discard_pixels",
	"apply_mask":     "id",
}

func (o *pageOp) parse(raw json.RawMessage) error {
	var m map[string]json.RawMessage
	if creativeops.Decode(raw, &m) != nil || json.Unmarshal(raw, o) != nil {
		return creativeops.ErrValidation
	}
	if o.Op == "" {
		return layerInputProblem("op", "每项都要提供非空的操作名 op")
	}
	if pageFields[o.Op] == "" || o.Op == "repaint" {
		return creativeops.ErrValidation
	}
	if slices.Contains([]string{"brush", "erase", "burn", "dodge"}, o.Op) {
		if err := validateStrokeFields(m); err != nil {
			return err
		}
	}
	for k, v := range m {
		if k != "op" && !slices.Contains(strings.Fields(pageFields[o.Op]), k) {
			return creativeops.ErrValidation
		}
		if string(v) == "null" || !pageField(k, v, o.Op) {
			return invalidPageField(k, v, o.Op)
		}
	}
	if o.Face == "" {
		o.Face = "image"
	}
	if !o.required(m) {
		return creativeops.ErrValidation
	}
	return nil
}

func invalidPageField(k string, v json.RawMessage, op string) error {
	if (k == "points" || k == "samples") && op != "select" {
		return layerInputProblem(k, "笔迹需要 1–16384 个有效点。points 只含 x、y，samples 可含 pressure 与非递减的 time")
	}
	if k == "brush" || k == "settings" && slices.Contains([]string{"brush", "erase", "dodge", "burn"}, op) {
		var params map[string]json.RawMessage
		if json.Unmarshal(v, &params) != nil || params == nil {
			return layerInputProblem(k, "笔尖参数须为对象。不需要自定义笔尖时可省略该字段")
		}
		if params["size"] != nil && !brushSetting("size", params["size"]) {
			return &creativeops.FieldError{Err: creativeops.ErrValidation, Op: -1, Path: k + ".size",
				Reason: "invalid_brush_size", Message: "笔尖直径必须为 1 到 5000 之间的整数像素"}
		}
		// Paths and hints are fixed. Never echo a model-provided key or value.
		for _, field := range []string{"opacity", "flow", "spacing", "hardness", "smoothing", "exposure", "pressureSize", "pressureOpacity", "protectTones", "range", "preset"} {
			if value, ok := params[field]; ok && (string(value) == "null" || !brushSetting(field, value)) {
				return layerInputProblem(k+"."+field, brushFieldHint(field))
			}
		}
		return layerInputProblem(k, "笔尖包含不支持的字段，请按工具说明使用 settings 内的笔尖参数")
	}
	return creativeops.ErrValidation
}

func brushFieldHint(field string) string {
	switch field {
	case "spacing":
		return "笔尖间距为 1–100 的整数百分比"
	case "pressureSize", "pressureOpacity", "protectTones":
		return "请使用布尔值 true 或 false"
	case "range":
		return "请选择 highlights、midtones 或 shadows"
	case "preset":
		return "笔尖预设须包含 id（round-soft 或 round-hard）和整数 version 1"
	default:
		return "笔画参数使用 0–100 的整数百分比。50% 传 50，1 表示 1%"
	}
}

func validateStrokeFields(m map[string]json.RawMessage) error {
	const path = "选区只限制笔迹范围。请提供非空 points（每点含 x、y）或 samples，二选一"
	if m["brush"] != nil {
		return layerInputProblem("brush", "将笔尖参数从 brush 移到 settings。"+path)
	}
	if m["line"] != nil {
		return layerInputProblem("line", "line 用于渐变。直线笔迹请把起点和终点放进 points。"+path)
	}
	if m["opacity"] != nil {
		return layerInputProblem("opacity", "改用 settings.opacity，整数 0–100，1 表示 1%")
	}
	if (m["points"] == nil) == (m["samples"] == nil) {
		return layerInputProblem("points", path)
	}
	return nil
}

func (o *pageOp) required(m map[string]json.RawMessage) bool {
	switch o.Op {
	case "select":
		switch o.Shape {
		case "lasso":
			return m["points"] != nil && m["rect"] == nil
		case "rect", "ellipse":
			return o.Rect != nil && m["points"] == nil
		case "all", "none", "invert", "undo", "redo":
			return len(m) == 2
		case "shared":
			return o.Input != "" && m["points"] == nil && m["rect"] == nil && m["feather"] == nil
		}
		return false
	case "crop":
		return o.Rect != nil
	case "set_context":
		return len(m) > 1
	case "sample":
		return o.X != nil && o.Y != nil
	case "gradient":
		return m["line"] != nil
	case "bucket":
		return m["seed"] != nil
	case "place":
		return o.Content != ""
	case "mask":
		return o.FromSelection
	}
	return true
}

func (o *pageOp) encode(raw json.RawMessage) (json.RawMessage, error) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	if o.Op == "select" && o.Shape == "shared" {
		m["input_id"], _ = json.Marshal(o.Input)
	}
	if o.ID != "" {
		m["id"], _ = json.Marshal(o.ID)
	}
	if o.IDs != nil {
		m["ids"], _ = json.Marshal(o.IDs)
	}
	if o.OutputID != "" {
		m["output_id"], _ = json.Marshal(o.OutputID)
		if o.Op == "place" {
			if o.MaterialEntry != "" {
				m["material_entry"], _ = json.Marshal(o.MaterialEntry)
			}
			m["width"], _ = json.Marshal(o.Width)
			m["height"], _ = json.Marshal(o.Height)
		}
	}
	if o.MaskVersion != "" {
		m["mask_version"], _ = json.Marshal(o.MaskVersion)
	}
	return json.Marshal(m)
}

func pageField(k string, v json.RawMessage, op string) bool {
	var s string
	var n float64
	switch k {
	case "face":
		return json.Unmarshal(v, &s) == nil && (s == "image" || s == "mask")
	case "mode":
		return json.Unmarshal(v, &s) == nil && slices.Contains(strings.Fields("replace add subtract intersect"), s)
	case "tool":
		return json.Unmarshal(v, &s) == nil && slices.Contains(strings.Fields("brush eraser dodge burn rect ellipse lasso move transform hand zoom crop eyedropper bucket gradient"), s)
	case "color", "foreground", "background":
		return json.Unmarshal(v, &s) == nil && mattePattern.MatchString(s)
	case "opacity":
		return json.Unmarshal(v, &n) == nil && between(n, 0, 1)
	case "feather":
		return json.Unmarshal(v, &n) == nil && between(n, 0, 250)
	case "rect":
		var b Bounds
		var keys map[string]json.RawMessage
		return decodeFields(v, &b) == nil && json.Unmarshal(v, &keys) == nil && len(keys) == 4 && validateBounds(b)
	case "points", "samples":
		return validPoints(v, op == "select", k == "samples")
	case "line":
		var line struct{ Start, End json.RawMessage }
		return decodeFields(v, &line) == nil && validPoint(line.Start, false, nil) && validPoint(line.End, false, nil)
	case "seed":
		return validPoint(v, false, nil)
	case "size":
		return json.Unmarshal(v, &n) == nil && slices.Contains([]float64{1, 3, 5, 11, 31, 51, 101}, n)
	case "title":
		return json.Unmarshal(v, &s) == nil && len([]rune(s)) <= 200
	case "scale_x", "scale_y":
		return json.Unmarshal(v, &n) == nil && between(n, 1.0/20000, 20)
	case "dx", "dy", "rotation_deg":
		return json.Unmarshal(v, &n) == nil && math.Abs(n) <= 200000
	case "settings", "brush":
		return validPageSettings(v, k == "brush" || slices.Contains([]string{"brush", "erase", "dodge", "burn"}, op))
	case "viewport":
		var view struct{ PanX, PanY, Zoom *float64 }
		return decodeFields(v, &view) == nil && view.PanX != nil && view.PanY != nil && view.Zoom != nil && between(*view.Zoom, 0.001, 16)
	case "invert":
		var b bool
		return json.Unmarshal(v, &b) == nil
	}
	return true
}

func validPoints(v json.RawMessage, lasso, samples bool) bool {
	var pts []json.RawMessage
	if json.Unmarshal(v, &pts) != nil || len(pts) == 0 || len(pts) > 16384 || lasso && len(pts) < 3 {
		return false
	}
	last := -math.MaxFloat64
	for _, pt := range pts {
		if !validPoint(pt, samples, &last) {
			return false
		}
	}
	return true
}

func validPoint(v json.RawMessage, samples bool, last *float64) bool {
	var p struct{ X, Y, Time, Pressure *float64 }
	if decodeFields(v, &p) != nil || p.X == nil || p.Y == nil || math.Abs(*p.X) > 100000 || math.Abs(*p.Y) > 100000 {
		return false
	}
	if !samples {
		return p.Time == nil && p.Pressure == nil
	}
	if p.Time != nil {
		if *p.Time < *last {
			return false
		}
		*last = *p.Time
	}
	return p.Pressure == nil || between(*p.Pressure, 0, 1)
}

func validPageSettings(raw json.RawMessage, brush bool) bool {
	var m map[string]json.RawMessage
	if decodeFields(raw, &m) != nil {
		return false
	}
	for k, v := range m {
		if brush && !brushSetting(k, v) || !brush && !fillSetting(k, v) {
			return false
		}
	}
	return true
}

// Manual and agent tools use diameter. The painting module takes half this value.
const MaxBrushDiameter = 5000

func brushSetting(k string, v json.RawMessage) bool {
	var n int
	var b bool
	var s string
	switch k {
	case "size":
		return json.Unmarshal(v, &n) == nil && n >= 1 && n <= MaxBrushDiameter
	case "spacing", "hardness", "opacity", "flow", "exposure", "smoothing":
		return json.Unmarshal(v, &n) == nil && n >= 0 && n <= 100 && (k != "spacing" || n > 0)
	case "pressureSize", "pressureOpacity", "protectTones":
		return json.Unmarshal(v, &b) == nil
	case "range":
		return json.Unmarshal(v, &s) == nil && slices.Contains([]string{"highlights", "midtones", "shadows"}, s)
	case "preset":
		var p struct {
			ID      string
			Version int
		}
		return decodeFields(v, &p) == nil && p.Version == 1 && (p.ID == "round-soft" || p.ID == "round-hard")
	}
	return false
}

func fillSetting(k string, v json.RawMessage) bool {
	var n int
	var b bool
	var s string
	switch k {
	case "opacity", "foreground", "background":
		return pageField(k, v, "fill")
	case "tolerance":
		return json.Unmarshal(v, &n) == nil && n >= 0 && n <= 255
	case "reverse", "dither", "contiguous":
		return json.Unmarshal(v, &b) == nil
	case "kind":
		return json.Unmarshal(v, &s) == nil && (s == "linear" || s == "radial")
	case "colors", "alphas":
		var stops []json.RawMessage
		if json.Unmarshal(v, &stops) != nil || len(stops) < 2 || len(stops) > 64 {
			return false
		}
		for _, raw := range stops {
			var p struct {
				At      *float64
				Color   string
				Opacity *float64
			}
			if decodeFields(raw, &p) != nil || p.At == nil || !between(*p.At, 0, 1) {
				return false
			}
			if k == "colors" && !mattePattern.MatchString(p.Color) || k == "alphas" && (p.Opacity == nil || !between(*p.Opacity, 0, 1)) {
				return false
			}
		}
		return true
	}
	return false
}

func (c *agentCompiler) contextOp(p PageRequest, o *pageOp) error {
	switch o.Op {
	case "select":
		if o.Shape == "shared" && o.Input == "$shared" && p.Selection != nil {
			// Resolved only after checkShared verifies the frozen grant.
			o.Input = p.Selection.ID
		}
		if o.Input != "" && (o.Shape != "shared" || p.Selection == nil || p.Selection.ID != o.Input) {
			return creativeops.ErrValidation
		}
	case "sample":
		return c.validateSample(o)
	case "load_mask":
		l := c.index[o.ID]
		if l == nil || !c.read[o.ID] || l.Mask == nil {
			return creativeops.ErrValidation
		}
		c.touchFaces(*l)
		o.MaskVersion = maskStamp(p, *l)
	case "set_context":
		if o.Face == "mask" && o.IDs != nil && len(o.IDs) != 1 {
			return creativeops.ErrValidation
		}
		// A context selection is local to the tool. Each edit registers its own targets.
		for _, id := range o.IDs {
			if c.index[id] == nil || !c.read[id] || o.Face == "mask" && (len(o.IDs) != 1 || c.index[id].Mask == nil) {
				return creativeops.ErrValidation
			}
		}
	}
	return nil
}

// A sample reads the frozen view. Its source is not a write target or a condition on an unrelated edit.
func (c *agentCompiler) validateSample(o *pageOp) error {
	if !between(*o.X, 0, float64(c.doc.Canvas.Width-1)) || !between(*o.Y, 0, float64(c.doc.Canvas.Height-1)) {
		return creativeops.ErrValidation
	}
	if o.ID == "" && o.Face == "image" {
		return c.checkAllReadable()
	}
	l := c.index[o.ID]
	if l == nil || !c.read[o.ID] || o.Face == "mask" && l.Mask == nil {
		return creativeops.ErrValidation
	}
	if l.Kind != "pixel" && o.Face != "mask" {
		return c.checkAllReadable()
	}
	return nil
}
