package creativeimagedoc

import "math"

type canvasPoint struct {
	X *float64 `json:"x"`
	Y *float64 `json:"y"`
}

func (p canvasPoint) inside(b Bounds, margin float64) bool {
	return p.X != nil && p.Y != nil &&
		between(*p.X, float64(b.X)+margin, float64(b.X+b.Width)-margin) &&
		between(*p.Y, float64(b.Y)+margin, float64(b.Y+b.Height)-margin)
}

type inspectionOptions struct {
	Grid    bool         `json:"grid,omitempty"`
	Measure bool         `json:"measure,omitempty"`
	Align   *canvasPoint `json:"align_to,omitempty"`
}

type coverageMeasurement struct {
	Empty    *bool        `json:"empty"`
	Bounds   *Bounds      `json:"bounds,omitempty"`
	Centroid *canvasPoint `json:"centroid,omitempty"`
}

func (m coverageMeasurement) valid(area Bounds, requireCenter bool) bool {
	if m.Empty == nil {
		return false
	}
	if *m.Empty {
		return m.Bounds == nil && m.Centroid == nil
	}
	b := m.Bounds
	if b == nil || !validateBounds(*b) || b.X < area.X || b.Y < area.Y || b.X+b.Width > area.X+area.Width || b.Y+b.Height > area.Y+area.Height {
		return false
	}
	// Each contributing pixel is represented by its centre.
	if m.Centroid == nil {
		return !requireCenter
	}
	return m.Centroid.inside(*b, .5)
}

func (in *deliveryInput) acceptMeasurement(m *coverageMeasurement) bool {
	if !in.Measure {
		return m == nil
	}
	return in.Rect != nil && m != nil && m.valid(*in.Rect, true)
}

// Measurements are bounded observations from the page, never authority to
// move a layer. The model must submit a normal edit against a fresh read.
func (in *deliveryInput) describeInspection(out map[string]any, m *coverageMeasurement) {
	out["view"] = in.View
	if in.LayerID != "" {
		out["layer_id"] = in.LayerID
	}
	if in.Grid {
		out["grid"] = true
	}
	if m == nil {
		return
	}
	out["measurement"] = m
	if m.Centroid == nil {
		return
	}
	b, r := m.Bounds, in.Rect
	if b.X == r.X || b.Y == r.Y || b.X+b.Width == r.X+r.Width || b.Y+b.Height == r.Y+r.Height {
		out["touches_edge"] = true
		out["hint"] = "覆盖范围触及回看边缘，质心可能只代表局部。对齐整层前请核对全幅。"
	}
	if in.Align == nil {
		return
	}
	x, y := *in.Align.X-*m.Centroid.X, *in.Align.Y-*m.Centroid.Y
	out["offset_to_target"] = map[string]float64{"x": x, "y": y}
	if in.View == "layer" && in.LayerID != "" {
		out["suggested_translation"] = map[string]any{"op": "translate", "ids": []string{in.LayerID}, "dx": int(math.Round(x)), "dy": int(math.Round(y))}
	}
}
