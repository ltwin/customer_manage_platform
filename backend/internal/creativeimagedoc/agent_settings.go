package creativeimagedoc

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// Match defaultAdjustment in creative-image/state/adjustment.ts. Optional
// settings stay absent until requested (in particular colorize enables a mode).
// The same concise rules are used for tool help and field-specific retries.
type adjustmentPreset struct {
	defaults string
	help     string
}

var agentPresets = map[string]adjustmentPreset{
	"brightness_contrast": {`{"brightness":0,"contrast":0}`, "brightness -150..150, contrast -50..100, temperature/saturation/tint ±100，默认0"},
	"hue_saturation":      {`{"master":[0,0,0],"reds":[0,0,0],"yellows":[0,0,0],"greens":[0,0,0],"cyans":[0,0,0],"blues":[0,0,0],"magentas":[0,0,0]}`, "master/reds/yellows/greens/cyans/blues/magentas=[色相±180,饱和度±100,明度±100]默认全0，可选colorize=[0..359,0..100,±100]开启着色"},
	"color_balance":       {`{"shadows":[0,0,0],"midtones":[0,0,0],"highlights":[0,0,0],"preserve_luminosity":true}`, "shadows/midtones/highlights=[青红,洋红绿,黄蓝]各±100默认0, preserve_luminosity=true"},
	"curves":              {`{"rgb":[[0,0],[255,255]],"red":[[0,0],[255,255]],"green":[[0,0],[255,255]],"blue":[[0,0],[255,255]]}`, "rgb/red/green/blue=[[0,0],[255,255]]，2..16个[x,y]均0..255，x从0严格递增至255"},
	"levels":              {`{"rgb":[0,100,255,0,255],"red":[0,100,255,0,255],"green":[0,100,255,0,255],"blue":[0,100,255,0,255]}`, "rgb/red/green/blue=[0,100,255,0,255]依次输入黑、gamma×100(10..999)、输入白、输出黑白，黑白0..255且输入黑小于白"},
	"exposure":            {`{"exposure":0,"offset":0,"gamma":100}`, "exposure=0(EV×100,±2000), offset=0(×10000,±5000), gamma=100(×100,1..999)"},
	"vibrance":            {`{"temperature":0,"tint":0,"vibrance":0,"saturation":0}`, "temperature/tint/vibrance/saturation ±100默认0"},
	"clarity_dehaze":      {`{"clarity":0,"dehaze":0}`, "clarity/dehaze ±100, sharpness/masking 0..100，默认0"},
	"grain":               {`{"amount":0,"size":25,"roughness":50}`, "amount=0,size=25,roughness=50，均0..100"},
	"black_white":         {`{"weights":[40,60,40,60,20,80],"tint":false,"color":11897688}`, "weights=[40,60,40,60,20,80]红黄绿青蓝洋红各-200..300, tint=false, color=11897688"},
	"photo_filter":        {`{"color":15501824,"density":25,"preserve_luminosity":true}`, "color=15501824,density=25(0..100),preserve_luminosity=true"},
	"channel_mixer":       {`{"red":[100,0,0,0],"green":[0,100,0,0],"blue":[0,0,100,0],"monochrome":false}`, "red/green/blue=[R,G,B,常数]各±200，默认对应通道100其余0，monochrome=false，可选gray同格式默认沿用red"},
	"color_lookup":        {`{"cube":[],"strength":100}`, "cube=[]或4913个RGB整数，strength=100(0..100)"},
	"selective_color":     {`{"reds":[0,0,0,0],"yellows":[0,0,0,0],"greens":[0,0,0,0],"cyans":[0,0,0,0],"blues":[0,0,0,0],"magentas":[0,0,0,0],"whites":[0,0,0,0],"neutrals":[0,0,0,0],"blacks":[0,0,0,0],"absolute":false}`, "reds/yellows/greens/cyans/blues/magentas/whites/neutrals/blacks=[C,M,Y,K]各±100默认0, absolute=false"},
	"invert":              {`{}`, "无参数"},
	"posterize":           {`{"levels":4}`, "levels=4(2..255)"},
	"threshold":           {`{"level":128}`, "level=128(1..255)"},
	"gradient_map":        {`{"stops":[[0,0],[100,16777215]],"reverse":false,"dither":false}`, "stops=[[0,0],[100,16777215]]，2..16个[位置0..100严格递增,RGB整数]，reverse=false,dither=false"},
}

// AgentAdjustmentHelp is deterministic because checkpoint identities include it.
func AgentAdjustmentHelp() string {
	var lines []string
	for _, k := range slices.Sorted(maps.Keys(agentPresets)) {
		lines = append(lines, k+" "+agentPresets[k].help)
	}
	return strings.Join(lines, "\n")
}

func adjustmentProblem(index int, field, hint string) error {
	path := fmt.Sprintf("layers[%d].adjustment%s", index, field)
	return &creativeops.FieldError{Err: creativeops.ErrValidation, Op: -1, Path: path, Reason: "invalid_adjustment", Message: path + " " + hint}
}

// Only echo identifier-shaped keys, never arbitrary user content or values.
func settingPath(key string) string {
	if len(key) == 0 || len(key) > 40 || strings.Trim(key, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789") != "" {
		return ".settings"
	}
	return ".settings." + key
}

func (preset adjustmentPreset) initial() (map[string]any, error) {
	var settings map[string]any
	if err := creativeops.Decode([]byte(preset.defaults), &settings); err != nil {
		return nil, fmt.Errorf("decode adjustment preset: %w", err)
	}
	return settings, nil
}

// All fields in a settings object are independent. Use the document validator
// with neutral siblings to identify the offending key, including tuple arity.
// Only run this slower path for rejected inputs.
func invalidSetting(index int, kind string, patch map[string]any) error {
	preset := agentPresets[kind]
	for _, key := range slices.Sorted(maps.Keys(patch)) {
		probe, err := preset.initial()
		if err != nil {
			return err
		}
		probe[key] = patch[key]
		if !validSettings(kind, probe) {
			return adjustmentProblem(index, settingPath(key), "不符合 "+kind+" 的参数要求。请按以下格式修正或省略该字段。"+preset.help)
		}
	}
	return adjustmentProblem(index, ".settings", preset.help)
}

// A nil compiler is used for the page request and the veto fingerprint.
// New layers can be expanded there too. Updates need the actual read state;
// their effective values are also covered by agentCompiler.fieldEffects.
func expandAdjustments(op map[string]any, p *agentCompiler) (bool, error) {
	if op["op"] != "add_layers" && op["op"] != "update_layers" {
		return false, nil
	}
	layers, _ := op["layers"].([]any)
	if len(layers) > 512 {
		return false, creativeops.ErrValidation
	}
	changed := false
	seen := map[string]bool{}
	for i, item := range layers {
		layer, _ := item.(map[string]any)
		raw, present := layer["adjustment"]
		if !present {
			if op["op"] == "add_layers" && layer["kind"] == "adjustment" {
				return false, adjustmentProblem(i, "", "请提供 type 和需要调整的 settings")
			}
			continue
		}
		a, ok := raw.(map[string]any)
		if !ok {
			return false, adjustmentProblem(i, "", "请使用对象")
		}
		if p != nil && op["op"] == "update_layers" {
			id, _ := layer["id"].(string)
			target := p.resolve(id)
			if seen[target] {
				return false, adjustmentProblem(i, "", "同一操作请合并同一图层的调整参数")
			}
			seen[target] = true
		}
		if err := completeAdjustment(p, i, op["op"] == "add_layers", layer, a); err != nil {
			return false, err
		}
		changed = true
	}
	return changed, nil
}

func adjustmentPatch(i int, a map[string]any) (map[string]any, error) {
	if raw, ok := a["settings_json"]; ok {
		_, both := a["settings"]
		s, _ := raw.(string)
		var patch map[string]any
		if both || creativeops.Decode([]byte(s), &patch) != nil || patch == nil {
			return nil, adjustmentProblem(i, ".settings_json", "请使用 JSON 对象字符串，不可与 settings 同时提供")
		}
		delete(a, "settings_json")
		a["settings"] = patch
	}
	if _, ok := a["settings"]; !ok {
		return map[string]any{}, nil
	}
	patch, ok := a["settings"].(map[string]any)
	if !ok || len(patch) > 10 {
		return nil, adjustmentProblem(i, ".settings", "请使用对象，仅填写要修改的字段")
	}
	// Match Adjustment.UnmarshalJSON before computing an intent, including
	// tuples inside the JSON-string form that PostgreSQL cannot normalize.
	for key, value := range patch {
		patch[key] = normalizeZero(value)
	}
	return patch, nil
}

func completeAdjustment(p *agentCompiler, i int, add bool, layer, a map[string]any) error {
	patch, err := adjustmentPatch(i, a)
	if err != nil {
		return err
	}
	if _, ok := a["version"]; !ok {
		a["version"] = json.Number("1")
	}
	if p != nil && a["version"] != json.Number("1") {
		return adjustmentProblem(i, ".version", "仅支持整数 1")
	}
	for k := range a {
		if k != "type" && k != "settings" && k != "version" {
			return adjustmentProblem(i, "", "仅支持 type、version 和 settings 或 settings_json")
		}
	}
	if !add && p == nil {
		return nil
	}
	var settings map[string]any
	if add {
		if layer["kind"] != "adjustment" {
			return adjustmentProblem(i, "", "新增调整层时请设置 kind=adjustment")
		}
		kind, _ := a["type"].(string)
		preset, ok := agentPresets[kind]
		if !ok {
			return adjustmentProblem(i, ".type", "请使用支持的调整类型，如 hue_saturation")
		}
		settings, err = preset.initial()
		if err != nil {
			return err
		}
	} else {
		settings, err = p.priorSettings(i, layer, a)
		if err != nil {
			return err
		}
	}
	kind, _ := a["type"].(string)
	maps.Copy(settings, patch)
	// Omission preserves an existing override. Only these two documented
	// optional fields can be explicitly reset on an existing layer.
	if !add {
		if v, ok := patch["colorize"]; kind == "hue_saturation" && ok && v == nil {
			delete(settings, "colorize")
		}
		if v, ok := patch["gray"]; kind == "channel_mixer" && ok && v == nil {
			delete(settings, "gray")
		}
	}
	if p != nil && !validSettings(kind, settings) {
		return invalidSetting(i, kind, patch)
	}
	a["settings"] = settings
	return nil
}

func (p *agentCompiler) priorSettings(i int, layer, a map[string]any) (map[string]any, error) {
	id, _ := layer["id"].(string)
	l, err := p.target(id, false, false)
	if err != nil || l.Adjustment == nil {
		return nil, adjustmentProblem(i, "", "请指定已读取且未锁定的调整层 id")
	}
	kind := l.Adjustment.kind
	if k, ok := a["type"]; ok && k != kind {
		return nil, adjustmentProblem(i, ".type", "不能更换调整类型，请使用 "+kind+" 或新增调整层")
	}
	a["type"] = kind
	var prev struct {
		Type     string
		Version  int
		Settings map[string]any
	}
	if err := creativeops.Decode([]byte(l.Adjustment.canonical), &prev); err != nil {
		return nil, err
	}
	return prev.Settings, nil
}
