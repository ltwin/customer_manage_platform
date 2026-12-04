package creativescene_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func TestDecodeRenderCapabilityFieldValidAndSummary(t *testing.T) {
	// Absent field is backward compatible.
	got, err := creativescene.DecodeRenderCapabilityField(json.RawMessage(`{"document_id":"cwdoc_1"}`), true)
	if err != nil || got != nil {
		t.Fatalf("absent field: got %+v err %v", got, err)
	}

	// Viewport snapshot with preparing is allowed when allowPreparing=true.
	got, err = creativescene.DecodeRenderCapabilityField(json.RawMessage(`{
		"render_capability": {
			"backend": "webgpu",
			"max_texture_size": 8192,
			"world_trace": {"state": "preparing"}
		}
	}`), true)
	if err != nil || got == nil || got.Backend != creativescene.RenderBackendWebGPU || got.MaxTextureSize == nil || *got.MaxTextureSize != 8192 || got.WorldTrace == nil || got.WorldTrace.State != creativescene.WorldTracePreparing {
		t.Fatalf("preparing viewport: got %+v err %v", got, err)
	}
	summary := got.EditorSummary()
	if !strings.Contains(summary, "WebGPU（最大纹理 8192 px）") || !strings.Contains(summary, "准备中") || !strings.Contains(summary, "仅代表当前视口") {
		t.Fatalf("unexpected summary: %q", summary)
	}

	// Ready full with maps_over.
	got, err = creativescene.DecodeRenderCapabilityStrict(json.RawMessage(`{
		"backend": "webgpu",
		"max_texture_size": 16384,
		"world_trace": {"state": "ready_full", "maps_over": 3}
	}`), false)
	if err != nil || got == nil || got.WorldTrace == nil || got.WorldTrace.MapsOver == nil || *got.WorldTrace.MapsOver != 3 {
		t.Fatalf("ready_full maps_over: got %+v err %v", got, err)
	}
	if s := got.EditorSummary(); !strings.Contains(s, "屏幕外反射使用原始几何") || !strings.Contains(s, "3 张贴图") {
		t.Fatalf("unexpected ready_full summary: %q", s)
	}

	// Compatibility mode without world_trace.
	got, err = creativescene.DecodeRenderCapabilityStrict(json.RawMessage(`{"backend":"compatibility","max_texture_size":4096}`), false)
	if err != nil || got == nil {
		t.Fatalf("compat no trace: got %+v err %v", got, err)
	}
	if s := got.EditorSummary(); !strings.Contains(s, "兼容模式（最大纹理 4096 px）") || strings.Contains(s, "实时 GI") {
		t.Fatalf("unexpected compat summary: %q", s)
	}

	// Every valid enum produces a non-empty summary without profession wording.
	for _, state := range []string{
		creativescene.WorldTraceReadyFull,
		creativescene.WorldTraceReadyProxy,
		creativescene.WorldTracePreparing,
		creativescene.WorldTraceOffCompatibility,
		creativescene.WorldTraceOffDevice,
		creativescene.WorldTraceOffDisabled,
		creativescene.WorldTraceTooLarge,
		creativescene.WorldTraceFailed,
	} {
		rc := &creativescene.RenderCapability{
			Backend:    creativescene.RenderBackendWebGPU,
			WorldTrace: &creativescene.WorldTraceState{State: state},
		}
		if err := creativescene.ValidateRenderCapability(rc, true); err != nil {
			t.Fatalf("state %s failed validation: %v", state, err)
		}
		s := rc.EditorSummary()
		if s == "" || strings.Contains(s, "摄影师") {
			t.Fatalf("state %s bad summary: %q", state, s)
		}
	}
}

func TestDecodeRenderCapabilityRejectsInvalidInputs(t *testing.T) {
	parentCases := map[string]struct {
		raw            string
		allowPreparing bool
	}{
		"explicit null parent field":  {`{"render_capability":null}`, true},
		"case folded parent field":    {`{"Render_Capability":{"backend":"webgpu"}}`, true},
		"case folded null parent":     {`{"Render_Capability":null}`, true},
		"non-object value":            {`{"render_capability":"webgpu"}`, true},
		"missing backend":             {`{"render_capability":{"max_texture_size":4096}}`, true},
		"case folded backend key":     {`{"render_capability":{"Backend":"webgpu"}}`, true},
		"unknown nested key":          {`{"render_capability":{"backend":"webgpu","extra":1}}`, true},
		"bad backend enum":            {`{"render_capability":{"backend":"webgl2"}}`, true},
		"null max_texture_size":       {`{"render_capability":{"backend":"webgpu","max_texture_size":null}}`, true},
		"float max_texture_size":      {`{"render_capability":{"backend":"webgpu","max_texture_size":4096.5}}`, true},
		"string max_texture_size":     {`{"render_capability":{"backend":"webgpu","max_texture_size":"4096"}}`, true},
		"zero max_texture_size":       {`{"render_capability":{"backend":"webgpu","max_texture_size":0}}`, true},
		"too big max_texture_size":    {`{"render_capability":{"backend":"webgpu","max_texture_size":65537}}`, true},
		"null world_trace":            {`{"render_capability":{"backend":"webgpu","world_trace":null}}`, true},
		"missing world_trace state":   {`{"render_capability":{"backend":"webgpu","world_trace":{}}}`, true},
		"case folded state key":       {`{"render_capability":{"backend":"webgpu","world_trace":{"State":"ready_full"}}}`, true},
		"unknown world_trace key":     {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"ready_full","tier":"full"}}}`, true},
		"bad world_trace enum":        {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"proxy"}}}`, true},
		"preparing disallowed in job": {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"preparing"}}}`, false},
		"null maps_over":              {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"ready_full","maps_over":null}}}`, true},
		"zero maps_over":              {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"ready_full","maps_over":0}}}`, true},
		"too big maps_over":           {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"ready_full","maps_over":10001}}}`, true},
		"maps_over on too_large":      {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"too_large","maps_over":2}}}`, true},
		"maps_over on preparing":      {`{"render_capability":{"backend":"webgpu","world_trace":{"state":"preparing","maps_over":1}}}`, true},
	}
	for name, tc := range parentCases {
		t.Run(name, func(t *testing.T) {
			got, err := creativescene.DecodeRenderCapabilityField(json.RawMessage(tc.raw), tc.allowPreparing)
			if !errors.Is(err, creativeops.ErrValidation) || got != nil {
				t.Fatalf("case %s: expected ErrValidation, got rc=%+v err=%v", name, got, err)
			}
		})
	}
}
