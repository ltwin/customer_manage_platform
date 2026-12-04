package creativescene

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

const (
	RenderBackendWebGPU        = "webgpu"
	RenderBackendCompatibility = "compatibility"

	WorldTraceReadyFull        = "ready_full"
	WorldTraceReadyProxy       = "ready_proxy"
	WorldTracePreparing        = "preparing"
	WorldTraceOffCompatibility = "off_compatibility"
	WorldTraceOffDevice        = "off_device"
	WorldTraceOffDisabled      = "off_disabled"
	WorldTraceTooLarge         = "too_large"
	WorldTraceFailed           = "failed"

	maxRenderTextureSize  = 65536
	maxWorldTraceMapsOver = 10000
)

// RenderCapability is a closed-whitelist diagnostic snapshot of a client render
// context (either the active 3D editor viewport or the offscreen host that
// executed render_view/export_shots). It never carries free-form client text.
type RenderCapability struct {
	Backend        string           `json:"backend"`
	MaxTextureSize *int             `json:"max_texture_size,omitempty"`
	WorldTrace     *WorldTraceState `json:"world_trace,omitempty"`
}

// WorldTraceState reports the real-time GI world-space layer state.
type WorldTraceState struct {
	State    string `json:"state"`
	MapsOver *int   `json:"maps_over,omitempty"`
}

// DecodeRenderCapabilityField inspects a parent JSON object for an optional
// "render_capability" field. Exact lowercase key naming is enforced; case
// variants, explicit JSON null, unknown nested fields, wrong JSON types, out-
// of-range integers and disallowed states all return creativeops.ErrValidation.
// When the field is absent, it returns (nil, nil).
func DecodeRenderCapabilityField(parentRaw json.RawMessage, allowPreparing bool) (*RenderCapability, error) {
	trimmed := bytes.TrimSpace(parentRaw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) || trimmed[0] != '{' {
		return nil, nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return nil, nil
	}
	var found json.RawMessage
	var has bool
	for k, v := range fields {
		if !strings.EqualFold(k, "render_capability") {
			continue
		}
		if k != "render_capability" {
			return nil, invalid("字段 render_capability 须使用小写键名")
		}
		if bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
			return nil, invalid("字段 render_capability 不能为 null")
		}
		found, has = v, true
	}
	if !has {
		return nil, nil
	}
	return DecodeRenderCapabilityStrict(found, allowPreparing)
}

// DecodeRenderCapabilityStrict decodes and validates a RenderCapability JSON
// object using an exact-case key whitelist and strict scalar types.
func DecodeRenderCapabilityStrict(raw json.RawMessage, allowPreparing bool) (*RenderCapability, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) || trimmed[0] != '{' {
		return nil, invalid("render_capability 须为对象")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return nil, invalid("render_capability 格式不合法")
	}
	for k := range fields {
		switch k {
		case "backend", "max_texture_size", "world_trace":
		default:
			return nil, invalid("render_capability 不支持字段 %q", k)
		}
	}
	backendRaw, ok := fields["backend"]
	if !ok {
		return nil, invalid("render_capability 缺少 backend")
	}
	backend, ok := decodeStrictString(backendRaw)
	if !ok {
		return nil, invalid("render_capability.backend 须为字符串")
	}
	rc := &RenderCapability{Backend: backend}

	if texRaw, ok := fields["max_texture_size"]; ok {
		if bytes.Equal(bytes.TrimSpace(texRaw), []byte("null")) {
			return nil, invalid("字段 render_capability.max_texture_size 不能为 null")
		}
		v, ok := decodeStrictInt(texRaw)
		if !ok {
			return nil, invalid("render_capability.max_texture_size 须为整数")
		}
		rc.MaxTextureSize = &v
	}

	if traceRaw, ok := fields["world_trace"]; ok {
		wt, err := decodeWorldTraceStrict(traceRaw)
		if err != nil {
			return nil, err
		}
		rc.WorldTrace = wt
	}

	if err := ValidateRenderCapability(rc, allowPreparing); err != nil {
		return nil, err
	}
	return rc, nil
}

func decodeWorldTraceStrict(raw json.RawMessage) (*WorldTraceState, error) {
	trimmed := bytes.TrimSpace(raw)
	if bytes.Equal(trimmed, []byte("null")) {
		return nil, invalid("字段 render_capability.world_trace 不能为 null")
	}
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, invalid("render_capability.world_trace 须为对象")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return nil, invalid("render_capability.world_trace 格式不合法")
	}
	for k := range fields {
		switch k {
		case "state", "maps_over":
		default:
			return nil, invalid("render_capability.world_trace 不支持字段 %q", k)
		}
	}
	stateRaw, ok := fields["state"]
	if !ok {
		return nil, invalid("render_capability.world_trace 缺少 state")
	}
	state, ok := decodeStrictString(stateRaw)
	if !ok {
		return nil, invalid("render_capability.world_trace.state 须为字符串")
	}
	wt := &WorldTraceState{State: state}
	if mapsRaw, ok := fields["maps_over"]; ok {
		if bytes.Equal(bytes.TrimSpace(mapsRaw), []byte("null")) {
			return nil, invalid("字段 render_capability.world_trace.maps_over 不能为 null")
		}
		v, ok := decodeStrictInt(mapsRaw)
		if !ok {
			return nil, invalid("render_capability.world_trace.maps_over 须为整数")
		}
		wt.MapsOver = &v
	}
	return wt, nil
}

// ValidateRenderCapability checks whitelist enums, integer bounds, maps_over
// state gating and whether the transient "preparing" state is allowed.
func ValidateRenderCapability(rc *RenderCapability, allowPreparing bool) error {
	if rc == nil {
		return nil
	}
	switch rc.Backend {
	case RenderBackendWebGPU, RenderBackendCompatibility:
	default:
		return invalid("render_capability.backend %q 不合法", rc.Backend)
	}
	if rc.MaxTextureSize != nil && (*rc.MaxTextureSize < 1 || *rc.MaxTextureSize > maxRenderTextureSize) {
		return invalid("render_capability.max_texture_size 须在 1…%d 之间", maxRenderTextureSize)
	}
	if rc.WorldTrace == nil {
		return nil
	}
	switch rc.WorldTrace.State {
	case WorldTraceReadyFull, WorldTraceReadyProxy:
		if rc.WorldTrace.MapsOver != nil && (*rc.WorldTrace.MapsOver < 1 || *rc.WorldTrace.MapsOver > maxWorldTraceMapsOver) {
			return invalid("render_capability.world_trace.maps_over 须在 1…%d 之间", maxWorldTraceMapsOver)
		}
	case WorldTracePreparing:
		if !allowPreparing {
			return invalid("已完成的渲染任务不能上报 preparing 状态")
		}
		if rc.WorldTrace.MapsOver != nil {
			return invalid("render_capability.world_trace.maps_over 仅在 ready_full 或 ready_proxy 状态下允许")
		}
	case WorldTraceOffCompatibility, WorldTraceOffDevice, WorldTraceOffDisabled, WorldTraceTooLarge, WorldTraceFailed:
		if rc.WorldTrace.MapsOver != nil {
			return invalid("render_capability.world_trace.maps_over 仅在 ready_full 或 ready_proxy 状态下允许")
		}
	default:
		return invalid("render_capability.world_trace.state %q 不合法", rc.WorldTrace.State)
	}
	return nil
}

// EditorSummary renders a fixed server-authored Chinese summary of the active
// 3D editor viewport capability for model consumption. No client string is
// interpolated directly.
func (rc *RenderCapability) EditorSummary() string {
	if rc == nil {
		return ""
	}
	var backend string
	switch rc.Backend {
	case RenderBackendWebGPU:
		backend = "WebGPU"
	case RenderBackendCompatibility:
		backend = "兼容模式"
	default:
		return ""
	}
	if rc.MaxTextureSize != nil && *rc.MaxTextureSize >= 1 && *rc.MaxTextureSize <= maxRenderTextureSize {
		backend += fmt.Sprintf("（最大纹理 %d px）", *rc.MaxTextureSize)
	}
	var trace string
	if rc.WorldTrace != nil {
		switch rc.WorldTrace.State {
		case WorldTraceReadyFull:
			trace = "已就绪（屏幕外反射使用原始几何，探针使用代理）"
		case WorldTraceReadyProxy:
			trace = "已就绪（场景较大，屏幕外反射使用简化几何代理）"
		case WorldTracePreparing:
			trace = "准备中（底座构建或探针预热尚未完成）"
		case WorldTraceOffCompatibility:
			trace = "未启用（兼容模式，仅屏幕空间）"
		case WorldTraceOffDevice:
			trace = "未启用（当前设备上限不足，仅屏幕空间）"
		case WorldTraceOffDisabled:
			trace = "未启用（已关闭世界空间层，仅屏幕空间）"
		case WorldTraceTooLarge:
			trace = "场景过大，已回落至纯屏幕空间"
		case WorldTraceFailed:
			trace = "暂时不可用，已回落至纯屏幕空间"
		}
		if trace != "" && rc.WorldTrace.MapsOver != nil && *rc.WorldTrace.MapsOver >= 1 && *rc.WorldTrace.MapsOver <= maxWorldTraceMapsOver &&
			(rc.WorldTrace.State == WorldTraceReadyFull || rc.WorldTrace.State == WorldTraceReadyProxy) {
			trace += fmt.Sprintf("，%d 张贴图超出纹理数组或显存预算而按材质参数显示", *rc.WorldTrace.MapsOver)
		}
	}
	if trace != "" {
		return fmt.Sprintf("当前视口渲染环境：%s；实时 GI 屏幕外光照与反射：%s。（仅代表当前视口，实际导出能力取决于最终执行任务的页面设备）", backend, trace)
	}
	return fmt.Sprintf("当前视口渲染环境：%s。（仅代表当前视口，实际导出能力取决于最终执行任务的页面设备）", backend)
}

func decodeStrictString(raw json.RawMessage) (string, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) < 2 || trimmed[0] != '"' {
		return "", false
	}
	var s string
	if err := json.Unmarshal(trimmed, &s); err != nil {
		return "", false
	}
	return s, true
}

func decodeStrictInt(raw json.RawMessage) (int, bool) {
	s := strings.TrimSpace(string(raw))
	if s == "" {
		return 0, false
	}
	start := 0
	if s[0] == '-' {
		if len(s) == 1 {
			return 0, false
		}
		start = 1
	}
	for i := start; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
	}
	v, err := strconv.Atoi(s)
	if err != nil {
		return 0, false
	}
	return v, true
}
