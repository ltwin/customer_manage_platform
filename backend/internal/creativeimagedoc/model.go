package creativeimagedoc

import (
	"bytes"
	"cmp"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const TypeKey = "layered_image"
const NodeTypeKey = "core.layered_image"

type Canvas struct {
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	PPI        int    `json:"ppi"`
	ColorSpace string `json:"color_space"`
}
type SourceOrigin struct {
	CanvasID   string `json:"canvas_id"`
	NodeID     string `json:"node_id"`
	RevisionID string `json:"initial_content_revision_id"`
}
type LayerMask struct {
	Paint   *PaintSource `json:"paint_source,omitempty"`
	Root    string       `json:"manifest_root_id,omitempty"`
	Enabled bool         `json:"enabled"`
	Density float64      `json:"density"`
	Feather float64      `json:"feather"`
	Default string       `json:"default_fill"`
}

// Complete masks have no implicit parameters. In particular, zero density and
// disabled are valid edits, distinct from a missing field.
func (m *LayerMask) UnmarshalJSON(raw []byte) error {
	var v struct {
		Root    json.RawMessage `json:"manifest_root_id"`
		Paint   *PaintSource    `json:"paint_source,omitempty"`
		Enabled *bool           `json:"enabled"`
		Density *float64        `json:"density"`
		Feather *float64        `json:"feather"`
		Default string          `json:"default_fill"`
	}
	if err := creativeops.Decode(raw, &v); err != nil {
		return err
	}
	if v.Enabled == nil || v.Density == nil || v.Feather == nil || v.Default == "" {
		return creativeops.ErrValidation
	}
	var root string
	if v.Root != nil && (json.Unmarshal(v.Root, &root) != nil || root == "") {
		return creativeops.ErrValidation
	}
	*m = LayerMask{Paint: v.Paint, Root: root, Enabled: *v.Enabled, Density: *v.Density, Feather: *v.Feather, Default: v.Default}
	return nil
}

// Sampling freezes the coordinate system used by the RGBA8 resampler.
// Moving a committed layer changes its displayed location only.
type Sampling struct {
	OriginX int `json:"origin_x"`
	OriginY int `json:"origin_y"`
	Left    int `json:"left"`
	Top     int `json:"top"`
}

func (g *Sampling) UnmarshalJSON(raw []byte) error {
	var value struct {
		OriginX *int `json:"origin_x"`
		OriginY *int `json:"origin_y"`
		Left    *int `json:"left"`
		Top     *int `json:"top"`
	}
	if err := creativeops.Decode(raw, &value); err != nil {
		return err
	}
	if value.OriginX == nil || value.OriginY == nil || value.Left == nil || value.Top == nil {
		return creativeops.ErrValidation
	}
	*g = Sampling{*value.OriginX, *value.OriginY, *value.Left, *value.Top}
	return nil
}

func (g *Sampling) valid() bool {
	for _, n := range []int{g.OriginX, g.OriginY, g.Left, g.Top} {
		if n < -300000 || n > 300000 {
			return false
		}
	}
	return true
}

// Older layers reference a baked display raster. With Sampling the source
// is the only raster and Bounds on the layer describes the displayed result.
type TransformSource struct {
	Sampling *Sampling `json:"sampling,omitempty"`
	Root     string    `json:"manifest_root_id"`
	Bounds   Bounds    `json:"pixel_bounds"`
	ScaleX   float64   `json:"scale_x"`
	ScaleY   float64   `json:"scale_y"`
	Rotation float64   `json:"rotation_rad"`
}

func (s *TransformSource) valid() bool {
	return rootID.MatchString(s.Root) && validateBounds(s.Bounds) &&
		between(s.ScaleX, 1.0/20000, 20) && between(s.ScaleY, 1.0/20000, 20) && between(s.Rotation, -2*math.Pi, 2*math.Pi)
}

func (s *TransformSource) matchesDisplay(root string, bounds Bounds) bool {
	if root != s.Root || !s.Sampling.valid() {
		return false
	}
	w := math.Max(1, math.Round(float64(s.Bounds.Width)*s.ScaleX))
	h := math.Max(1, math.Round(float64(s.Bounds.Height)*s.ScaleY))
	cx, cy := float64(s.Sampling.Left)+w/2, float64(s.Sampling.Top)+h/2
	sin, cos := math.Sincos(s.Rotation)
	dx, dy := (math.Abs(cos)*w+math.Abs(sin)*h)/2, (math.Abs(sin)*w+math.Abs(cos)*h)/2
	span := func(center, half float64) int { return int(math.Ceil(center+half-1e-9) - math.Floor(center-half+1e-9)) }
	if bounds.Width != span(cx, dx) || bounds.Height != span(cy, dy) {
		return false
	}
	return true
}

type Layer struct {
	Paint              *PaintSource     `json:"paint_source,omitempty"`
	Adjustment         *Adjustment      `json:"adjustment,omitempty"`
	ID                 string           `json:"id"`
	Kind               string           `json:"kind"`
	Name               string           `json:"name"`
	Parent             *string          `json:"parent_id"`
	Order              int              `json:"order"`
	Visible            bool             `json:"visible"`
	Color              string           `json:"color_tag"`
	Blend              string           `json:"blend_mode"`
	Opacity            float64          `json:"opacity"`
	Fill               float64          `json:"fill_opacity"`
	TransparencyLocked bool             `json:"locked_transparency,omitempty"`
	PixelsLocked       bool             `json:"locked_pixels,omitempty"`
	Clipped            bool             `json:"clipped,omitempty"`
	PositionLocked     bool             `json:"locked_position"`
	Locked             bool             `json:"locked_all"`
	X                  int              `json:"offset_x"`
	Y                  int              `json:"offset_y"`
	Bounds             Bounds           `json:"pixel_bounds"`
	Root               string           `json:"manifest_root_id,omitempty"`
	Source             *TransformSource `json:"transform_source,omitempty"`
	Mask               *LayerMask       `json:"mask,omitempty"`
}
type DocumentState struct {
	Composition *creativecontent.ImageDirectory `json:"composition,omitempty"`
	Version     int                             `json:"schema_version"`
	Canvas      Canvas                          `json:"canvas"`
	Origin      *SourceOrigin                   `json:"source_origin,omitempty"`
	Layers      []Layer                         `json:"layers"`
}

var layerID = regexp.MustCompile(`^lyr_[A-Za-z0-9_-]{21}$`)
var rootID = regexp.MustCompile(`^m2_[0-9a-f]{64}$`)
var blends = strings.Fields("normal dissolve darken multiply color_burn linear_burn darker_color lighten screen color_dodge linear_dodge lighter_color overlay soft_light hard_light vivid_light linear_light pin_light hard_mix difference exclusion subtract divide hue saturation color luminosity")
var colors = strings.Fields("none red orange yellow green blue gray")

func between(n, lo, hi float64) bool { return !math.IsNaN(n) && n >= lo && n <= hi }

func (l Layer) valid() bool {
	if !layerID.MatchString(l.ID) || l.Order < 0 || strings.TrimSpace(l.Name) == "" || utf8.RuneCountInString(l.Name) > 200 {
		return false
	}
	switch l.Kind {
	case "pixel", "group":
		if l.Adjustment != nil {
			return false
		}
	case "adjustment":
		if l.Adjustment == nil || l.Adjustment.canonical == "" || l.Bounds != (Bounds{}) {
			return false
		}
	default:
		return false
	}
	if l.Kind != "pixel" && (l.TransparencyLocked || l.PixelsLocked) {
		return false
	}
	if !slices.Contains(colors, l.Color) || !slices.Contains(blends, l.Blend) && (l.Kind != "group" || l.Blend != "pass_through") {
		return false
	}
	if !between(l.Opacity, 0, 1) || !between(l.Fill, 0, 1) || !between(float64(l.X), -100000, 100000) || !between(float64(l.Y), -100000, 100000) {
		return false
	}
	if l.Root == "" && (l.Bounds.Width != 0 || l.Bounds.Height != 0) {
		return false
	}
	if l.Root != "" && (l.Kind != "pixel" || !rootID.MatchString(l.Root) || !validateBounds(l.Bounds)) {
		return false
	}
	if l.Source != nil && (l.Root == "" || !l.Source.valid()) {
		return false
	}
	if s := l.Source; s != nil && s.Sampling != nil && !s.matchesDisplay(l.Root, l.Bounds) {
		return false
	}

	m := l.Mask
	return m == nil || (m.Root == "" || rootID.MatchString(m.Root)) && between(m.Density, 0, 1) && between(m.Feather, 0, 250) && (m.Default == "white" || m.Default == "black")
}

// Resolve chains before filtering hidden layers. A non-clipped adjustment
// ends the previous chain and cannot itself serve as the next base.
func adjustmentBases(layers []Layer) (map[string]string, error) {
	if !slices.ContainsFunc(layers, func(l Layer) bool { return l.Clipped }) {
		return nil, nil
	}
	ordered := slices.Clone(layers)
	slices.SortFunc(ordered, func(a, b Layer) int { return cmp.Compare(a.Order, b.Order) })
	bases := map[string]string{}
	targets := map[string]string{}
	for _, l := range ordered {
		parent := ""
		if l.Parent != nil {
			parent = *l.Parent
		}
		switch {
		case !l.Clipped && l.Kind == "adjustment":
			delete(bases, parent)
		case !l.Clipped:
			bases[parent] = l.ID
		case bases[parent] == "":
			return nil, creativeops.ErrValidation
		case l.Kind == "adjustment":
			targets[l.ID] = bases[parent]
		}
	}
	return targets, nil
}

func (d *DocumentState) validate() error {
	return d.validateTransition(nil)
}

func (d *DocumentState) validateTransition(previous map[string]string) error {
	c := d.Canvas
	if d.Version != 1 || !validDimensions(c.Width, c.Height) || c.PPI < 1 || c.PPI > 2400 || c.ColorSpace != "srgb8" || d.Layers == nil {
		return creativeops.ErrValidation
	}
	if len(d.Layers) > 512 {
		return creativedocument.ErrSizeLimit
	}
	nodes := map[string]Layer{}
	type position struct {
		parent string
		order  int
	}
	places := map[position]bool{}

	for _, l := range d.Layers {
		if !l.valid() {
			return creativeops.ErrValidation
		}
		if _, ok := nodes[l.ID]; ok {
			return creativeops.ErrValidation
		}
		key := position{order: l.Order}
		if l.Parent != nil {
			key.parent = *l.Parent
		}
		if places[key] {
			return creativeops.ErrValidation
		}
		places[key] = true
		nodes[l.ID] = l
	}
	current, err := adjustmentBases(d.Layers)
	if err != nil {
		return err
	}
	for id, base := range previous {
		if next, clipped := current[id]; clipped && next != base {
			return creativeops.ErrValidation
		}
	}
	for _, l := range nodes {
		for depth := 0; l.Parent != nil; depth++ {
			parent, ok := nodes[*l.Parent]
			if !ok || parent.Kind != "group" || depth >= len(nodes) {
				return creativeops.ErrValidation
			}
			l = parent
		}
	}
	return nil
}

func decodeState(p creativecontent.Payload) (DocumentState, error) {
	var d DocumentState
	if err := creativeops.Decode(p.LayeredImage, &d); err != nil {
		return d, ErrReaderUpgrade
	}
	if d.Version != 1 || d.Composition != nil && !d.Composition.Valid() {
		return d, ErrReaderUpgrade
	}
	if d.Composition == nil && bytes.Contains(p.LayeredImage, []byte(`"composition"`)) {
		var all map[string]json.RawMessage
		if json.Unmarshal(p.LayeredImage, &all) != nil || all["composition"] != nil {
			return d, ErrReaderUpgrade
		}
	}
	return d, nil
}
func (d *DocumentState) snapshot() (creativedocument.Snapshot, error) {
	if err := d.validate(); err != nil {
		return creativedocument.Snapshot{}, err
	}
	raw, err := json.Marshal(d)
	s := creativedocument.Snapshot{Payload: creativecontent.Payload{LayeredImage: raw}}
	if d.Origin != nil {
		s.Refs = []string{d.Origin.RevisionID}
	}
	return s, err
}
