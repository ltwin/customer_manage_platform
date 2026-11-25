package creativescene

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"reflect"
	"slices"
	"strconv"
)

// EvaluateAt is the scene as it stands at frame (patterns: 关键帧求值): every
// channel's value written into its base field, with Animation and Timeline
// left out. Fields shared with the input snapshot are never mutated.
func EvaluateAt(s Scene, frame int) Scene {
	s.Timeline = nil
	if len(s.Animation) > 0 {
		if s.Environment.Fog != nil {
			fog := *s.Environment.Fog
			s.Environment.Fog = &fog
		}
		for path, ch := range s.Animation {
			spec := lookupSceneChannel(path)
			if spec == nil || (spec.requiresFog && s.Environment.Fog == nil) ||
				(len(spec.skyKinds) > 0 && !slices.Contains(spec.skyKinds, s.Environment.Sky.Kind)) {
				continue
			}
			// A malformed stored key leaves the base value in place.
			_ = setSample(spec.sceneField(&s), spec.sample, ch.Keys, frame)
		}
	}
	s.Animation = nil
	if fog := s.Environment.Fog; fog != nil && fog.Far <= fog.Near {
		clamped := *fog
		clamped.Far = fog.Near + 0.001
		s.Environment.Fog = &clamped
	}
	s.Objects = slices.Clone(s.Objects)
	for i := range s.Objects {
		o := &s.Objects[i]
		if o.Animation == nil {
			continue
		}
		animation := o.Animation
		o.Animation = nil
		// Make room for new field pointers without altering the input objects.
		if o.Camera != nil {
			c := *o.Camera
			o.Camera = &c
		}
		if o.Light != nil {
			l := *o.Light
			o.Light = &l
		}
		o.Pose = maps.Clone(o.Pose)
		for path, ch := range animation {
			spec := channelOf(path, o.Kind)
			if spec == nil || (spec.camera && o.Camera == nil) ||
				(len(spec.lightTypes) > 0 && (o.Light == nil || !slices.Contains(spec.lightTypes, o.Light.Type))) {
				continue // Validate rejects it; nothing to show
			}
			// Stored keys are validated, so a value that fails to decode is
			// not expected; the base value then stands.
			field := spec.field(o)
			if err := setSample(field, spec.sample, ch.Keys, frame); err == nil {
				if bf, ok := field.(*boneField); ok && len(ch.Keys) > 0 {
					bf.normalizeWritten()
				}
			}
		}
		if len(o.Pose) == 0 {
			o.Pose = nil
		}
	}
	return s
}

// setSample sets field, a pointer to the keyed base field, to the value of
// keys at frame: a new value, never one written through the old pointer or
// slice the field may share with another scene. An empty channel sets nothing.
func setSample(field any, kind sampleKind, keys []Key, frame int) error {
	if len(keys) == 0 {
		return nil
	}
	if b, ok := field.(*boneField); ok {
		v := b.get()
		if err := setSample(&v, kind, keys, frame); err != nil {
			return err
		}
		b.set(v)
		return nil
	}
	raw, nums, err := sampleKeys(kind, keys, frame)
	if err != nil {
		return err
	}
	if nums == nil {
		fresh := reflect.New(reflect.TypeOf(field).Elem())
		if err := json.Unmarshal(raw, fresh.Interface()); err != nil {
			return err
		}
		reflect.ValueOf(field).Elem().Set(fresh.Elem())
		return nil
	}
	switch p := field.(type) {
	case *float64:
		*p = nums[0]
	case **float64:
		v := nums[0]
		*p = &v
	case *[]float64:
		*p = nums
	}
	return nil
}

// sampleKeys is the value of a non-empty channel at frame: the left key's raw
// value when it holds there unchanged, otherwise interpolated numbers or
// a JSON string for interpolated colors and times.
func sampleKeys(kind sampleKind, keys []Key, frame int) (json.RawMessage, []float64, error) {
	i, _ := slices.BinarySearchFunc(keys, frame, func(k Key, f int) int { return cmp.Compare(k.Frame, f) })
	switch {
	case i < len(keys) && keys[i].Frame == frame:
		return keys[i].Value, nil, nil
	case i == 0:
		return keys[0].Value, nil, nil
	case i == len(keys):
		return keys[i-1].Value, nil, nil
	}
	a, b := keys[i-1], keys[i]
	if kind == sampleDiscrete || a.Interp == interpConstant {
		return a.Value, nil, nil
	}
	t := float64(frame-a.Frame) / float64(b.Frame-a.Frame)
	u := easedProgress(a.Interp, t)
	if kind == sampleColor || kind == sampleTimeHHMM {
		raw, err := interpolateString(kind, a.Value, b.Value, u)
		return raw, nil, err
	}
	va, err := decodeNumbers(a.Value)
	if err != nil {
		return nil, nil, err
	}
	vb, err := decodeNumbers(b.Value)
	if err != nil {
		return nil, nil, err
	}
	if kind == sampleQuaternion {
		return nil, slerp(va, vb, u), nil
	}
	return nil, lerp(va, vb, u), nil
}

func easedProgress(interp string, t float64) float64 {
	switch interp {
	case interpEaseIn:
		return t * t * t
	case interpEaseOut:
		u := 1 - t
		return 1 - u*u*u
	case interpEaseInOut:
		if t < 0.5 {
			return 4 * (t * t * t)
		}
		u := -2*t + 2
		return 1 - (u*u*u)/2
	default:
		return t
	}
}

func interpolateString(kind sampleKind, left, right json.RawMessage, u float64) (json.RawMessage, error) {
	var a, b string
	if err := json.Unmarshal(left, &a); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(right, &b); err != nil {
		return nil, err
	}
	if kind == sampleTimeHHMM {
		if !localTimePattern.MatchString(a) || !localTimePattern.MatchString(b) {
			return nil, errors.New("当地时刻须为 00:00…23:59 的 HH:MM")
		}
		minutes := func(clock string) int {
			return (int(clock[0]-'0')*10+int(clock[1]-'0'))*60 + int(clock[3]-'0')*10 + int(clock[4]-'0')
		}
		m := sampleRounded(minutes(a), minutes(b), u, 1439)
		return json.Marshal(fmt.Sprintf("%02d:%02d", m/60, m%60))
	}
	if !colorPattern.MatchString(a) || !colorPattern.MatchString(b) {
		return nil, errors.New("颜色须为 #rrggbb")
	}
	// colorPattern has already checked all six hex digits.
	ca, _ := strconv.ParseUint(a[1:], 16, 24)
	cb, _ := strconv.ParseUint(b[1:], 16, 24)
	r := sampleRounded(int(ca>>16), int(cb>>16), u, 255)
	g := sampleRounded(int(ca>>8&255), int(cb>>8&255), u, 255)
	blue := sampleRounded(int(ca&255), int(cb&255), u, 255)
	return json.Marshal(fmt.Sprintf("#%02x%02x%02x", r, g, blue))
}

func sampleRounded(a, b int, u float64, upper int) int {
	return min(upper, max(0, int(math.Floor(float64(a)+float64(b-a)*u+0.5))))
}

// decodeNumbers reads a number as a one-element slice, an array as is.
func decodeNumbers(raw json.RawMessage) ([]float64, error) {
	var v float64
	if json.Unmarshal(raw, &v) == nil {
		return []float64{v}, nil
	}
	var vs []float64
	err := json.Unmarshal(raw, &vs)
	return vs, err
}

func lerp(a, b []float64, t float64) []float64 {
	out := make([]float64, len(a))
	for i := range a {
		out[i] = a[i] + (b[i]-a[i])*t
	}
	return out
}

// slerp takes the shorter way round and falls back to a normalized lerp when
// the two are less than 1e-6 rad apart, where sin θ loses precision.
func slerp(a, b []float64, t float64) []float64 {
	dot := a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3]
	if dot < 0 {
		b = []float64{-b[0], -b[1], -b[2], -b[3]}
		dot = -dot
	}
	var q []float64
	if theta := math.Acos(math.Min(dot, 1)); theta < 1e-6 {
		q = lerp(a, b, t)
	} else {
		s := math.Sin(theta)
		wa, wb := math.Sin((1-t)*theta)/s, math.Sin(t*theta)/s
		q = []float64{wa*a[0] + wb*b[0], wa*a[1] + wb*b[1], wa*a[2] + wb*b[2], wa*a[3] + wb*b[3]}
	}
	n := quat(q).normalize()
	return n[:]
}
