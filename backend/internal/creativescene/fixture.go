package creativescene

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// LightFixture is replaced atomically. A missing fixture on a legacy area
// light and none/none on a discrete key both describe an ordinary emitter.
type LightFixture struct {
	Head        string            `json:"head"`
	Calibration *FlashCalibration `json:"calibration,omitempty"`
	FlashThirds *int              `json:"flash_thirds,omitempty"`
	Modifier    string            `json:"modifier"`
	Grid        int               `json:"grid,omitempty"`
	Cloth       *int              `json:"cloth,omitempty"`
	Gel         string            `json:"gel,omitempty"`
	Profile     *Photometry       `json:"profile,omitempty"`
}

// FlashCalibration records an actual reading entered for this assembly.
// The measurement has no account information, text field or external URL.
type FlashCalibration struct {
	Setup       string  `json:"setup"`
	DistanceM   float64 `json:"distance_m"`
	FlashThirds *int    `json:"flash_thirds"`
	ISO         float64 `json:"iso"`
	FStop       float64 `json:"f_stop"`
}

func (f *LightFixture) validStep(step int) bool {
	return step <= 0 && ((f.Head == "ad200" && step >= -21) || (f.Head == "ad400pro" && step >= -24))
}
func (f *LightFixture) validReading(c *FlashCalibration) bool {
	if c == nil {
		return true
	}
	if c.FlashThirds == nil || !f.validStep(*c.FlashThirds) || !in(c.DistanceM, .2, 30) || !in(c.ISO, 25, 102400) || !in(c.FStop, .5, 128) {
		return false
	}
	cloth := 0
	if v := optics[f.Modifier].Cloth; len(v) > 0 {
		cloth = v[0]
	}
	if f.Cloth != nil {
		cloth = *f.Cloth
	}
	gel := f.Gel
	if gel == "" {
		gel = "clear"
	}
	return c.Setup == fmt.Sprintf("%s/%s/%d/%d/%s", f.Head, f.Modifier, f.Grid, cloth, gel)
}

// Photometry stores forward type C intensity samples, not the input file or
// a remote URL. One row per ten degrees, including the seam at C360.
type Photometry struct {
	Label   string   `json:"label"`
	PeakCD  float64  `json:"peak_cd"`
	Samples []uint16 `json:"samples"`
}

//go:embed fixture_optics.json
var opticsJSON []byte

type optic struct {
	Heads []string `json:"heads"`
	Grids []int    `json:"grids"`
	Cloth []int    `json:"cloth"`
}

var optics = func() map[string]optic {
	var data map[string]optic
	if err := json.Unmarshal(opticsJSON, &data); err != nil {
		panic(err)
	}
	return data
}()

// ValidHint accepts only the enum summary frozen in the assistant context.
// Imported photometry stays in the scene. No filenames or arrays in prompts.
func (f *LightFixture) ValidHint() bool {
	return f == nil || (f.Profile == nil && f.validateConfiguration() == nil)
}

func (f *LightFixture) validateConfiguration() error {
	if f.FlashThirds != nil && !f.validStep(*f.FlashThirds) {
		return errors.New("闪灯功率超出这款灯头的可用范围")
	}
	if !f.validReading(f.Calibration) {
		return errors.New("实测参数越界或器材已换装，请核对这组校准读数")
	}
	if f.Head == "none" && f.Modifier == "none" && f.Gel == "" && f.Grid == 0 && f.Cloth == nil && f.Profile == nil {
		return nil
	}
	m, ok := optics[f.Modifier]
	switch {
	case !ok || !slices.Contains(m.Heads, f.Head):
		return errors.New("灯头和附件不兼容")
	case f.Grid != 0 && !slices.Contains(m.Grids, f.Grid):
		return errors.New("该附件不支持此栅格")
	case f.Cloth != nil && !slices.Contains(m.Cloth, *f.Cloth):
		return errors.New("该附件不支持此柔光布")
	case !slices.Contains([]string{"", "clear", "red", "blue", "amber", "cyan", "pink"}, f.Gel):
		return errors.New("不支持的色片")
	}
	return nil
}

func (f *LightFixture) validate() error {
	if err := f.validateConfiguration(); err != nil {
		return err
	}
	if (f.Profile != nil) != (f.Head == "custom") {
		return errors.New("自定义灯头须且仅可使用自带的 IES 配光")
	}
	if f.Profile == nil {
		return nil
	}
	p := f.Profile
	if strings.TrimSpace(p.Label) == "" || utf8.RuneCountInString(p.Label) > 80 || strings.IndexFunc(p.Label, unicode.IsControl) >= 0 {
		return errors.New("IES 名称须为 1 至 80 个字符")
	}
	if !(p.PeakCD > 0 && p.PeakCD <= 1e10) || len(p.Samples) != 37*91 || !slices.Contains(p.Samples, uint16(65535)) || !slices.Equal(p.Samples[:91], p.Samples[36*91:]) {
		return errors.New("IES 需要完整、首尾闭合的归一化 C 型配光")
	}
	return nil
}

// Never give an LLM thousands of candela samples or metadata supplied in
// the header of an imported IES file. Preserve the editable scene unchanged.
func fixtureHints(tracks map[string]Channel) map[string]Channel {
	channel, ok := tracks["light.fixture"]
	if !ok {
		return tracks
	}
	hints := maps.Clone(tracks)
	channel.Keys = slices.Clone(channel.Keys)
	for i, k := range channel.Keys {
		var f LightFixture
		if json.Unmarshal(k.Value, &f) != nil {
			delete(hints, "light.fixture")
			return hints
		}
		if f.Profile != nil {
			f.Profile = nil
			channel.Keys[i].Value = mustJSON(f)
		}
	}
	hints["light.fixture"] = channel
	return hints
}
