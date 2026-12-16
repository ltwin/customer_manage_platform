package creativescene

import (
	"os"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"
	_ "time/tzdata" // the same zone data on every machine, whatever the server has installed
	"unicode/utf8"
)

// SkyPhysical is the physical sky (W2): the sun from a place, a local date
// and time, or from manual angles, lighting the scene through a physical
// atmosphere. The renderer works it all out; the server only checks the
// fields and fills the ones left out.
const SkyPhysical = "physical"

const maxPlaceRunes = 80

var (
	datePattern      = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	localTimePattern = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)
)

// physicalOnly names the fields set on s that only a physical sky has.
func (s Sky) physicalOnly() []string {
	var names []string
	for _, f := range []struct {
		name string
		set  bool
	}{
		{"sun_mode", s.SunMode != nil}, {"latitude_deg", s.LatitudeDeg != nil}, {"longitude_deg", s.LongitudeDeg != nil},
		{"timezone", s.Timezone != nil}, {"place", s.Place != nil}, {"date", s.Date != nil}, {"local_time", s.LocalTime != nil},
		{"north_azimuth_deg", s.NorthAzimuthDeg != nil}, {"altitude_m", s.AltitudeM != nil}, {"air_density", s.AirDensity != nil},
		{"dust_density", s.DustDensity != nil}, {"ozone_density", s.OzoneDensity != nil}, {"sun_disc", s.SunDisc != nil},
		{"sun_size_deg", s.SunSizeDeg != nil}, {"sun_strength", s.SunStrength != nil}, {"sun_temperature_k", s.SunTemperatureK != nil},
		{"night", s.Night != nil}, {"aerial_perspective", s.AerialPerspective != nil},
	} {
		if f.set {
			names = append(names, f.name)
		}
	}
	return names
}

// completeSky fills what a physical sky leaves out with the contract's
// defaults: Shanghai at noon under a clear sky. The place comes whole or not
// at all, and the date has no default: set_environment replaces the sky, so
// a default would reset the date whenever it was left out. An HDRI sky's
// defaults go the other way: normalizeHDRISky stores them as nil.
func completeSky(s *Sky) error {
	normalizeHDRISky(s)
	if s.Kind != SkyPhysical {
		return nil
	}
	if n := countSet(s.LatitudeDeg != nil, s.LongitudeDeg != nil, s.Timezone != nil); n != 0 && n != 3 {
		return invalid("物理天空的 latitude_deg、longitude_deg、timezone 要么都写，要么都省略（都省略时为上海）")
	}
	fill(&s.SunMode, "location")
	fill(&s.LatitudeDeg, 31.2304)
	fill(&s.LongitudeDeg, 121.4737)
	fill(&s.Timezone, "Asia/Shanghai")
	fill(&s.Place, "")
	fill(&s.LocalTime, "12:00")
	fill(&s.NorthAzimuthDeg, 180.0)
	fill(&s.SunElevationDeg, 35.0)
	fill(&s.SunAzimuthDeg, 135.0)
	fill(&s.AltitudeM, 0.0)
	fill(&s.AirDensity, 1.0)
	fill(&s.DustDensity, 1.0)
	fill(&s.OzoneDensity, 1.0)
	fill(&s.SunDisc, true)
	fill(&s.SunSizeDeg, defaultSunDiameterDeg)
	fill(&s.SunStrength, 1.0)
	fill(&s.SunTemperatureK, 6500.0)
	if s.Night == nil {
		s.Night = &Night{}
	}
	n := s.Night
	fill(&n.Moon, true)
	fill(&n.Stars, true)
	fill(&n.MilkyWay, true)
	fill(&n.MoonStrength, 1.0)
	fill(&n.MoonTemperatureK, 6500.0)
	fill(&n.StarsStrength, 1.0)
	fill(&n.StarsTemperatureK, 6500.0)
	fill(&n.NightLook, 1.0)
	if s.AerialPerspective == nil {
		s.AerialPerspective = &AerialPerspective{}
	}
	fill(&s.AerialPerspective.Enabled, true)
	fill(&s.AerialPerspective.DistanceScale, 1.0)
	return nil
}

func countSet(set ...bool) int {
	n := 0
	for _, s := range set {
		if s {
			n++
		}
	}
	return n
}

// validatePhysicalSky checks a completed physical sky against the contract,
// naming the field it finds wrong.
func validatePhysicalSky(s Sky) error {
	var other []string
	if s.Turbidity != nil {
		other = append(other, "turbidity")
	}
	if s.HDRI != nil {
		other = append(other, "hdri")
	}
	if s.Color != nil {
		other = append(other, "color")
	}
	if len(other) > 0 {
		return invalid("物理天空不带 %s：天空只带自己类型的字段", strings.Join(other, "、"))
	}
	if s.SunMode == nil || (*s.SunMode != "location" && *s.SunMode != "manual") {
		return invalid("物理天空的 sun_mode 须为 location（按地点和时间推算太阳）或 manual（手动角度）")
	}
	if s.Date == nil {
		return invalid("物理天空须有 date：当地日期，写作 YYYY-MM-DD")
	}
	if !validDate(*s.Date) {
		return invalid("date 须为 1900-01-01…2100-12-31 之间存在的日期，写作 YYYY-MM-DD，现在是 %q", *s.Date)
	}
	if s.LocalTime == nil || !localTimePattern.MatchString(*s.LocalTime) {
		return invalid("local_time 须为当地时刻 HH:MM（00:00…23:59）")
	}
	if s.Timezone == nil || !validTimezone(*s.Timezone) {
		return invalid("timezone 须为 IANA 时区名，大小写与时区库一致，例如 Asia/Shanghai、America/New_York")
	}
	if s.Place == nil || utf8.RuneCountInString(*s.Place) > maxPlaceRunes {
		return invalid("place 不能超过 %d 个字", maxPlaceRunes)
	}
	if s.SunDisc == nil {
		return invalid("物理天空缺少 sun_disc")
	}
	n := s.Night
	if n == nil || n.Moon == nil || n.Stars == nil || n.MilkyWay == nil {
		return invalid("物理天空缺少 night（夜空）的开关")
	}
	ap := s.AerialPerspective
	if ap == nil || ap.Enabled == nil {
		return invalid("物理天空缺少 aerial_perspective（空气透视）的开关")
	}
	for _, r := range []struct {
		name   string
		v      *float64
		lo, hi float64
	}{
		{"latitude_deg", s.LatitudeDeg, -90, 90},
		{"longitude_deg", s.LongitudeDeg, -180, 180},
		{"north_azimuth_deg", s.NorthAzimuthDeg, 0, 360},
		{"sun_elevation_deg", s.SunElevationDeg, -10, 90},
		{"sun_azimuth_deg", s.SunAzimuthDeg, 0, 360},
		{"altitude_m", s.AltitudeM, 0, 20000},
		{"air_density", s.AirDensity, 0, 10},
		{"dust_density", s.DustDensity, 0, 50},
		{"ozone_density", s.OzoneDensity, 0, 10},
		{"sun_size_deg", s.SunSizeDeg, 0.1, 10},
		{"sun_strength", s.SunStrength, 0, 10},
		{"sun_temperature_k", s.SunTemperatureK, 2000, 12000},
		{"night.moon_strength", n.MoonStrength, 0, 10},
		{"night.moon_temperature_k", n.MoonTemperatureK, 2000, 12000},
		{"night.stars_strength", n.StarsStrength, 0, 10},
		{"night.stars_temperature_k", n.StarsTemperatureK, 2000, 12000},
		{"night.night_look", n.NightLook, 0, 1},
		{"aerial_perspective.distance_scale", ap.DistanceScale, 0.1, 1000},
	} {
		if !between(r.v, r.lo, r.hi) {
			return invalid("%s 须在 %g…%g 之间", r.name, r.lo, r.hi)
		}
	}
	return nil
}

// validDate accepts a date that exists, from 1900 to 2100.
func validDate(s string) bool {
	if !datePattern.MatchString(s) {
		return false
	}
	d, err := time.Parse(time.DateOnly, s)
	return err == nil && s >= "1900-01-01" && s <= "2100-12-31" && d.Format(time.DateOnly) == s
}

// zoneChecks remembers validTimezone's answers: every write validates the
// whole scene, and LoadLocation reads the zone file each time.
var zoneChecks sync.Map

// validTimezone accepts an IANA zone name as the zone database spells it.
// "" and "Local" load too, as UTC and as the server's own zone.
func validTimezone(name string) bool {
	if raw, seen := zoneChecks.Load(name); seen {
		if ok, valid := raw.(bool); valid {
			return ok
		}
	}
	ok := name != "" && name != "Local"
	if ok {
		_, err := time.LoadLocation(name)
		ok = err == nil && spelledAsStored(name)
	}
	zoneChecks.Store(name, ok)
	return ok
}

// zoneDirs are where Go looks for zone files before its embedded copy
// (time/zoneinfo_unix.go).
var zoneDirs = []string{"/usr/share/zoneinfo/", "/usr/share/lib/zoneinfo/", "/usr/lib/locale/TZ/", "/etc/zoneinfo/"}

// spelledAsStored reports whether name, which LoadLocation found, is spelled
// as the zone files are. On a case-insensitive file system (macOS)
// LoadLocation also finds asia/shanghai, which Linux and the embedded zone
// data refuse; the location's String() only echoes the name it was given.
// A name the file system does not hold at all came from the embedded data,
// whose lookup is case-sensitive already.
func spelledAsStored(name string) bool {
	for _, dir := range zoneDirs {
		if _, err := os.Stat(dir); err != nil {
			continue
		}
		for part := range strings.SplitSeq(name, "/") {
			entries, err := os.ReadDir(dir)
			if err != nil {
				return true
			}
			exact, folded := false, false
			for _, e := range entries {
				exact = exact || e.Name() == part
				folded = folded || strings.EqualFold(e.Name(), part)
			}
			if !exact {
				return !folded
			}
			dir = path.Join(dir, part)
		}
		return true
	}
	return true
}

// An HDRI sky's defaults (data: HDRI 环境配置与内置库). normalizeHDRISky
// stores them as nil: a sky written with them reads, stores and fingerprints
// the same as one that leaves them out.
const (
	defaultHDRIIntensity       = 1.0
	defaultHDRIBackgroundColor = "#1a1a1a"
	maxHDRIIntensity           = 20
)

// hdriOnly names the fields set on s that only an HDRI sky has.
func (s Sky) hdriOnly() []string {
	var names []string
	for _, f := range []struct {
		name string
		set  bool
	}{
		{"content_revision_id", s.ContentRevisionID != nil}, {"rotation_deg", s.RotationDeg != nil}, {"intensity", s.Intensity != nil},
		{"background_visible", s.BackgroundVisible != nil}, {"background_blur", s.BackgroundBlur != nil}, {"background_color", s.BackgroundColor != nil},
	} {
		if f.set {
			names = append(names, f.name)
		}
	}
	return names
}

// validateHDRISky checks an HDRI sky: exactly one source, the builtin one a
// versioned ID (its presence in the catalog is the command's to check), the
// account one a revision ID, and the optional fields in range. It names the
// field it finds wrong.
func validateHDRISky(s Sky) error {
	const at = "environment.sky."
	switch {
	case s.HDRI == nil && s.ContentRevisionID == nil:
		return invalidAt(at+"hdri", "HDRI 天空须写 hdri（内置 HDRI）或 content_revision_id（自己上传的 HDRI）之一")
	case s.HDRI != nil && s.ContentRevisionID != nil:
		return invalidAt(at+"content_revision_id", "HDRI 天空的 hdri 与 content_revision_id 只能写一个")
	case s.HDRI != nil && !versionedID.MatchString(*s.HDRI):
		return invalidAt(at+"hdri", "内置 HDRI 的 ID 须形如 studio_softbox@1")
	case s.ContentRevisionID != nil && !revisionIDPattern.MatchString(*s.ContentRevisionID):
		return invalidAt(at+"content_revision_id", "content_revision_id 须是内容修订 ID（ccrv_…）")
	}
	for _, f := range []struct {
		name string
		set  bool
	}{{"color", s.Color != nil}, {"sun_elevation_deg", s.SunElevationDeg != nil}, {"sun_azimuth_deg", s.SunAzimuthDeg != nil}, {"turbidity", s.Turbidity != nil}} {
		if f.set {
			return invalidAt(at+f.name, "HDRI 天空不带 %s：天空只带自己类型的字段", f.name)
		}
	}
	if s.RotationDeg != nil && !in(*s.RotationDeg, 0, 360) {
		return invalidAt(at+"rotation_deg", "HDRI 旋转 rotation_deg 须在 0…360 度之间")
	}
	if s.Intensity != nil && !in(*s.Intensity, 0, maxHDRIIntensity) {
		return invalidAt(at+"intensity", "HDRI 强度 intensity 须在 0…%d 之间", maxHDRIIntensity)
	}
	if s.BackgroundBlur != nil && !in(*s.BackgroundBlur, 0, 1) {
		return invalidAt(at+"background_blur", "背景模糊 background_blur 须在 0…1 之间")
	}
	if s.BackgroundColor != nil && !colorPattern.MatchString(*s.BackgroundColor) {
		return invalidAt(at+"background_color", "背景颜色 background_color 须为 #rrggbb")
	}
	return nil
}

// normalizeHDRISky stores an HDRI sky's defaults as nil; 360° is 0°. It
// leaves values out of range alone for validateHDRISky to refuse, so it can
// run first, inside completeSky. Other skies pass through.
func normalizeHDRISky(s *Sky) {
	if s.Kind != "hdri" {
		return
	}
	if r := s.RotationDeg; r != nil && (*r == 0 || *r == 360) {
		s.RotationDeg = nil
	}
	if s.Intensity != nil && *s.Intensity == defaultHDRIIntensity {
		s.Intensity = nil
	}
	if s.BackgroundVisible != nil && *s.BackgroundVisible {
		s.BackgroundVisible = nil
	}
	if s.BackgroundBlur != nil && *s.BackgroundBlur == 0 {
		s.BackgroundBlur = nil
	}
	if c := s.BackgroundColor; c != nil {
		color := strings.ToLower(*c)
		s.BackgroundColor = &color
		if color == defaultHDRIBackgroundColor {
			s.BackgroundColor = nil
		}
	}
}
