package creativeagent

import (
	"math"
	"regexp"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
)

// StudioContext is a bounded snapshot, never a command, object grant or
// substitute for a read_scene baseline. Keep all arbitrary text out of it.
type StudioContext struct {
	Aperture   *float64             `json:"f_stop,omitempty"`
	ISO        *float64             `json:"iso,omitempty"`
	Shutter    *float64             `json:"shutter_s,omitempty"`
	Exposure   string               `json:"exposure_mode,omitempty"`
	Frame      int                  `json:"frame"`
	Draft      bool                 `json:"draft"`
	MarkerID   string               `json:"marker_id,omitempty"`
	CameraID   string               `json:"camera_id,omitempty"`
	ActorID    string               `json:"actor_id,omitempty"`
	SelectedID string               `json:"selected_id,omitempty"`
	FocalMM    float64              `json:"focal_mm"`
	Aspect     string               `json:"aspect"`
	Eye        []float64            `json:"eye"`
	Direction  []float64            `json:"direction"`
	Up         []float64            `json:"up,omitempty"`
	SensorMM   []float64            `json:"sensor_mm,omitempty"`
	PendingIDs []string             `json:"pending_ids,omitempty"`
	Joints     map[string][]float64 `json:"joints,omitempty"`
	Lights     []studioLight        `json:"lights"`
	Held       []string             `json:"held,omitempty"`
}
type studioLight struct {
	Fixture   *creativescene.LightFixture `json:"fixture,omitempty"`
	ID        string                      `json:"id"`
	Position  []float64                   `json:"position"`
	Intensity float64                     `json:"intensity"`
}

var (
	studioObject = regexp.MustCompile(`^sobj_[A-Za-z0-9_-]{21}$`)
	studioMarker = regexp.MustCompile(`^smk_[A-Za-z0-9_-]{21}$`)
	studioItem   = regexp.MustCompile(`^[a-zA-Z0-9_@.-]{1,80}$`)
	studioRatio  = regexp.MustCompile(`^([1-9]|[12][0-9]|3[0-2]):([1-9]|[12][0-9]|3[0-2])$`)
)

func finitePoint(v []float64) bool {
	return len(v) == 3 && !slices.ContainsFunc(v, func(n float64) bool { return math.IsNaN(n) || math.Abs(n) > 1e6 })
}
func (s *StudioContext) valid() bool {
	if s == nil {
		return true
	}
	if !s.validExposure() {
		return false
	}
	if s.Frame < 0 || s.Frame > 100000 || math.IsNaN(s.FocalMM) || s.FocalMM < 8 || s.FocalMM > 800 || !studioRatio.MatchString(s.Aspect) || !finitePoint(s.Eye) || !finitePoint(s.Direction) {
		return false
	}
	if s.MarkerID != "" && !studioMarker.MatchString(s.MarkerID) {
		return false
	}
	for _, id := range []string{s.SelectedID, s.ActorID, s.CameraID} {
		if id != "" && !studioObject.MatchString(id) {
			return false
		}
	}
	if s.Up != nil && !finitePoint(s.Up) || len(s.PendingIDs) > 32 || slices.ContainsFunc(s.PendingIDs, func(id string) bool { return !studioObject.MatchString(id) }) {
		return false
	}
	if s.SensorMM != nil && (len(s.SensorMM) != 2 || slices.ContainsFunc(s.SensorMM, func(n float64) bool { return n < 1 || n > 100 || math.IsNaN(n) })) {
		return false
	}
	if len(s.Joints) > 16 || s.Lights == nil || len(s.Lights) > 8 || len(s.Held) > 4 {
		return false
	}
	for k, v := range s.Joints {
		if !slices.Contains([]string{"head", "hips", "chest", "leftHand", "rightHand", "leftFoot", "rightFoot", "crown", "prop_high", "prop_low", "prop_high2", "prop_low2", "prop_high3", "prop_low3", "prop_high4", "prop_low4"}, k) || !finitePoint(v) {
			return false
		}
	}
	for _, lamp := range s.Lights {
		if !lamp.Fixture.ValidHint() || !studioObject.MatchString(lamp.ID) || !finitePoint(lamp.Position) || math.IsNaN(lamp.Intensity) || lamp.Intensity < 0 || lamp.Intensity > 1e12 {
			return false
		}
	}
	for _, prop := range s.Held {
		if !studioItem.MatchString(prop) {
			return false
		}
	}
	return true
}

// Older clients omit the entire set. A partial reading cannot be treated as a
// camera exposure and silently completed with the renderer's defaults.
func (s *StudioContext) validExposure() bool {
	if s.Exposure == "" {
		return s.Aperture == nil && s.ISO == nil && s.Shutter == nil
	}
	if !slices.Contains([]string{"ambient", "manual", "photo"}, s.Exposure) {
		return false
	}
	between := func(value *float64, low, high float64) bool {
		return value != nil && *value >= low && *value <= high
	}
	return between(s.Aperture, 0.5, 64) && between(s.ISO, 25, 102400) && between(s.Shutter, 1.0/8000, 30)
}
