package creativescene

import (
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// L1 (data: HDRI 环境配置与内置库): an HDRI sky written with its defaults
// fingerprints as the anchored minimal one, under every pass and engine, so
// scenes saved before the new fields stay current.
func TestHDRISkyDefaultsKeepAnchoredFingerprints(t *testing.T) {
	const withDefaults = `{"kind":"hdri","hdri":"studio@1","rotation_deg":360,"intensity":1,"background_visible":true,"background_blur":0,"background_color":"#1A1A1A"}`
	for _, tc := range []struct {
		name, render, lit string
	}{
		{"workbench", `{"mode":"lit"}`, "v1:c6a99fe4675fcd37fc0dfd20ff3ab15f85a578b65debb2a22b0041e58101cc30"},
		{"realtime_gi", `{"mode":"lit","engine":"realtime_gi"}`, "v1:b014dab2a6811e38e453f6346906d6e50d288594401d3125679e7fefda1adb4c"},
	} {
		s, err := decodeScene(payloadWithoutLights(withDefaults, tc.render, `{}`))
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if sky := s.Environment.Sky; len(sky.hdriOnly()) != 0 {
			t.Fatalf("%s: defaults kept: %v", tc.name, sky.hdriOnly())
		}
		want := map[string]string{PassClay: pinned[PassClay], PassLine: pinned[PassLine], PassLit: tc.lit}
		for _, pass := range Passes {
			if got, _ := Fingerprint(s, pinnedCamera, pass); got != want[pass] {
				t.Errorf("%s, %s: %s, want %s", tc.name, pass, got, want[pass])
			}
		}
	}
}

// Any value off its default is the lit image's and only the lit image's.
func TestHDRISkyFieldsStaleOnlyLit(t *testing.T) {
	base, err := decodeScene(payloadWithoutLights(hdriSky, `{"mode":"lit"}`, `{}`))
	if err != nil {
		t.Fatal(err)
	}
	for name, sky := range map[string]string{
		"rotation":   `{"kind":"hdri","hdri":"studio@1","rotation_deg":45}`,
		"intensity":  `{"kind":"hdri","hdri":"studio@1","intensity":1.5}`,
		"hidden":     `{"kind":"hdri","hdri":"studio@1","background_visible":false}`,
		"blur":       `{"kind":"hdri","hdri":"studio@1","background_blur":0.3}`,
		"colour":     `{"kind":"hdri","hdri":"studio@1","background_color":"#202020"}`,
		"account":    `{"kind":"hdri","content_revision_id":"ccrv_4d5e6f7a"}`,
		"other item": `{"kind":"hdri","hdri":"studio@2"}`,
	} {
		s, err := decodeScene(payloadWithoutLights(sky, `{"mode":"lit"}`, `{}`))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		for _, pass := range Passes {
			a, _ := Fingerprint(base, pinnedCamera, pass)
			b, _ := Fingerprint(s, pinnedCamera, pass)
			if (a != b) != (pass == PassLit) {
				t.Errorf("%s, %s: base %s, changed %s", name, pass, a, b)
			}
		}
	}
}

func TestValidateHDRISky(t *testing.T) {
	str := func(v string) *string { return &v }
	num := func(v float64) *float64 { return &v }
	yes := true
	env := func(s Sky) Environment {
		return Environment{Sky: s, Ambient: Ambient{Color: "#ffffff", Intensity: 0.4}}
	}
	hdri := func(f func(*Sky)) Sky {
		s := Sky{Kind: "hdri", HDRI: str("studio_softbox@1")}
		f(&s)
		return s
	}
	for name, tc := range map[string]struct {
		sky   Sky
		field string
	}{
		"no source":          {Sky{Kind: "hdri"}, "environment.sky.hdri"},
		"both sources":       {hdri(func(s *Sky) { s.ContentRevisionID = str("ccrv_x") }), "environment.sky.content_revision_id"},
		"bad builtin id":     {Sky{Kind: "hdri", HDRI: str("Studio")}, "environment.sky.hdri"},
		"bad revision id":    {Sky{Kind: "hdri", ContentRevisionID: str("cimg_x")}, "environment.sky.content_revision_id"},
		"with colour":        {hdri(func(s *Sky) { s.Color = str("#808080") }), "environment.sky.color"},
		"with turbidity":     {hdri(func(s *Sky) { s.Turbidity = num(3) }), "environment.sky.turbidity"},
		"rotation over":      {hdri(func(s *Sky) { s.RotationDeg = num(361) }), "environment.sky.rotation_deg"},
		"rotation under":     {hdri(func(s *Sky) { s.RotationDeg = num(-1) }), "environment.sky.rotation_deg"},
		"intensity over":     {hdri(func(s *Sky) { s.Intensity = num(20.5) }), "environment.sky.intensity"},
		"blur over":          {hdri(func(s *Sky) { s.BackgroundBlur = num(1.1) }), "environment.sky.background_blur"},
		"background colour":  {hdri(func(s *Sky) { s.BackgroundColor = str("black") }), "environment.sky.background_color"},
		"procedural rotated": {Sky{Kind: "color", Color: str("#808080"), RotationDeg: num(10)}, "environment.sky.rotation_deg"},
		"colour shown":       {Sky{Kind: "color", Color: str("#808080"), BackgroundVisible: &yes}, "environment.sky.background_visible"},
	} {
		t.Run(name, func(t *testing.T) {
			err := validateEnvironment(env(tc.sky))
			var fe *creativeops.FieldError
			if !errors.Is(err, creativeops.ErrValidation) || !errors.As(err, &fe) || fe.Path != tc.field {
				t.Fatalf("want a refusal at %s, got %v", tc.field, err)
			}
		})
	}
	for name, sky := range map[string]Sky{
		"builtin": {Kind: "hdri", HDRI: str("studio_softbox@1")},
		"account": {Kind: "hdri", ContentRevisionID: str("ccrv_4d5e6f7a-8b9c")},
		"all set": hdri(func(s *Sky) {
			s.RotationDeg, s.Intensity, s.BackgroundBlur, s.BackgroundColor = num(359.5), num(20), num(1), str("#14161A")
		}),
		"dark off": hdri(func(s *Sky) { s.Intensity = num(0) }),
	} {
		if err := validateEnvironment(env(sky)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// A saved non-HDRI scene crosses the storage boundary before each export.
// The pins predate L1 and cover all three export passes.
func TestLegacyExportAfterHDRIUpgrade(t *testing.T) {
	scene := pinnedScene(t, `{"mode":"lit"}`)
	saved, err := encodeScene(scene)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := decodeScene(saved.Payload)
	if err != nil {
		t.Fatal(err)
	}
	for _, pass := range Passes {
		got, ok := Fingerprint(EvaluateAt(reopened, 0), pinnedCamera, pass)
		if !ok || got != pinned[pass] {
			t.Errorf("%s after reopen = %s, want %s", pass, got, pinned[pass])
		}
	}
}

func TestHDRIBackgroundColorCase(t *testing.T) {
	upper := "#ABCDEF"
	s := Sky{Kind: "hdri", BackgroundColor: &upper}
	normalizeHDRISky(&s)
	if s.BackgroundColor == nil || *s.BackgroundColor != "#abcdef" || upper != "#ABCDEF" {
		t.Fatal("expected a normalized copy")
	}
}
