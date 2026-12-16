package llmgateway_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/image/webp"

	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func runningHubPolicy(t *testing.T, model string) gw.ImagePolicy {
	t.Helper()
	ps, err := gw.RunningHubImagePolicies("USD")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range ps {
		if p.Definition.Profile.ModelKey == model {
			return p
		}
	}
	t.Fatalf("missing model %s", model)
	return gw.ImagePolicy{}
}
func TestRunningHubUploadAndTaskProtocol(t *testing.T) {
	refs := imageReferences{"ref": []byte("original-image")}
	var calls []string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.URL.Path)
		if r.Header.Get("Authorization") != "Bearer key" {
			t.Error("missing credential")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/openapi/v2/media/upload/binary":
			f, _, err := r.FormFile("file")
			if err != nil {
				t.Error(err)
				return
			}
			defer func() { _ = f.Close() }()
			data, _ := io.ReadAll(f)
			if string(data) != "original-image" {
				t.Error("wrong reference")
			}
			_, _ = w.Write([]byte(`{"code":0,"data":{"type":"image","download_url":"https://rh-images-switch-1252422369.cos.ap-guangzhou.myqcloud.com/input/ref.png"}}`))
		case "/openapi/v2/rhart-image-g-2-official/image-to-image":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if body["aspectRatio"] != "1:1" || body["resolution"] != "2k" || body["quality"] != "medium" || body["imageUrls"] == nil {
				t.Errorf("body %v", body)
			}
			if body["n"] != nil || body["background"] != nil {
				t.Errorf("unsupported fields %v", body)
			}
			_, _ = w.Write([]byte(`{"taskId":"task-1","status":"RUNNING"}`))
		case "/openapi/v2/query":
			_, _ = w.Write([]byte(`{"taskId":"task-1","status":"SUCCESS","results":[{"url":"https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/output/image.jpg","outputType":"jpg"}]}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	a, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
	if err != nil {
		t.Fatal(err)
	}
	policy := runningHubPolicy(t, "gpt-image-2")
	request := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: "gpt-image-2", Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "portrait", References: []gw.GenerationReference{refs.ref("ref", "image/png", gw.GenerationImage)}, Parameters: json.RawMessage(`{}`)}}
	facts, err := gw.ReadGenerationFacts(t.Context(), request, refs)
	if err != nil {
		t.Fatal(err)
	}
	result, err := policy.Policy.Prepare(request, facts)
	if err != nil || result.Verdict != gw.GenerationAllow {
		t.Fatalf("prepare %v %+v", err, result)
	}
	call := gw.GenerationCall{Prepared: result.Prepared, References: refs}
	event, err := a.Submit(t.Context(), call)
	if err != nil || event.Observation.TaskID != "task-1" {
		t.Fatalf("submit %v %+v", err, event)
	}
	call.TaskID = event.Observation.TaskID
	event, err = a.Observe(t.Context(), call)
	if err != nil || event.Observation.State != gw.GenerationCompleted || len(event.Observation.Outputs) != 1 {
		t.Fatalf("observe %v %+v", err, event)
	}
	if len(event.Usage) != 0 {
		t.Fatal("query has no billing evidence; must not invent usage")
	}
	if len(calls) != 3 {
		t.Fatalf("calls %v", calls)
	}
}

func TestRunningHubRejectsUnsupportedParameters(t *testing.T) {
	for _, model := range []string{"gpt-image-2", "nano-banana-pro", "nano-banana-2", "nano-banana-2.1"} {
		p := runningHubPolicy(t, model)
		for _, params := range []string{`{"count":4}`, `{"background":"transparent"}`, `{"unknown":true}`} {
			r := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: model, Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "p", Parameters: json.RawMessage(params)}}
			facts, err := gw.ReadGenerationFacts(t.Context(), r, imageReferences{})
			if err != nil {
				t.Fatal(err)
			}
			got, err := p.Policy.Prepare(r, facts)
			if err == nil && got.Verdict == gw.GenerationAllow {
				t.Fatalf("accepted %s %s", model, params)
			}
		}
	}
}

func TestRunningHubModelEndpoints(t *testing.T) {
	for _, tc := range []struct{ model, path, edit string }{
		{"gpt-image-2", "rhart-image-g-2-official", "image-to-image"},
		{"gpt-image-2.5-sunburst", "rhart-image-g-2.5-official-token/sunburst", "edit"},
		{"gpt-image-2.5-flare", "rhart-image-g-2.5-official-token/flare", "edit"},
		{"gpt-image-2.6-sunburst", "rhart-image-g-2.6-official-token/sunburst", "edit"},
		{"gpt-image-2.6-flare", "rhart-image-g-2.6-official-token/flare", "edit"},
		{"nano-banana-pro", "rhart-image-n-pro-official", "edit"},
		{"nano-banana-2", "rhart-image-n-g31-flash-official", "image-to-image"},
		{"nano-banana-2.1", "rhart-image-n-nb21", "image-to-image"},
	} {
		for _, reference := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/reference=%v", tc.model, reference), func(t *testing.T) {
				refs := imageReferences{"ref": []byte("pixels")}
				endpoint := "text-to-image"
				if reference {
					endpoint = tc.edit
				}
				submits := 0
				server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == "/openapi/v2/media/upload/binary" {
						_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/reference.png"}}`)
						return
					}
					if r.URL.Path != "/openapi/v2/"+tc.path+"/"+endpoint {
						t.Errorf("endpoint %s", r.URL.Path)
					}
					var body map[string]any
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
					}
					if body["prompt"] != "p" {
						t.Errorf("prompt changed: %v", body)
					}
					switch {
					case strings.HasPrefix(tc.model, "gpt-image-2.6-"):
						if body["size"] != "2048x2048" || body["quality"] != "medium" || body["background"] != "auto" || body["outputFormat"] != "png" {
							t.Errorf("2.6 parameters: %v", body)
						}
						if body["aspectRatio"] != nil || body["resolution"] != nil {
							t.Errorf("2.6 official-token must use size instead of aspectRatio/resolution: %v", body)
						}
					case strings.HasPrefix(tc.model, "gpt-image-2.5-"):
						if body["aspectRatio"] != "1:1" || body["resolution"] != "2k" || body["quality"] != "medium" || body["background"] != "auto" || body["outputFormat"] != "png" {
							t.Errorf("2.5 parameters: %v", body)
						}
					default:
						if tc.model != "gpt-image-2" && body["quality"] != nil {
							t.Error("Nano quality leaked")
						}
						if body["resolution"] != "2k" || body["aspectRatio"] != "1:1" {
							t.Errorf("parameters changed: %v", body)
						}
					}
					if reference {
						urls, ok := body["imageUrls"].([]any)
						if !ok || len(urls) != 1 || urls[0] != "https://rh-hk-images-switch.xiaoyaoyou.com/reference.png" {
							t.Errorf("reference mapping: %v", body["imageUrls"])
						}
					} else if body["imageUrls"] != nil {
						t.Error("text generation must omit references")
					}
					submits++
					_, _ = io.WriteString(w, `{"taskId":"task","status":"QUEUED"}`)
				}))
				defer server.Close()
				policy := runningHubPolicy(t, tc.model)
				req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: tc.model, Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "p", Parameters: json.RawMessage(`{}`)}}
				if reference {
					req.Input.References = []gw.GenerationReference{refs.ref("ref", "image/png", gw.GenerationImage)}
				}
				facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
				if err != nil {
					t.Fatal(err)
				}
				prepared, err := policy.Policy.Prepare(req, facts)
				if err != nil {
					t.Fatal(err)
				}
				adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
				if err != nil {
					t.Fatal(err)
				}
				event, err := adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
				if err != nil || event.Observation.State != gw.GenerationRunning || submits != 1 {
					t.Fatalf("submit %v %+v calls=%d", err, event, submits)
				}
			})
		}
	}
}

func TestRunningHubGPT26And25CapabilitiesAndWirePayload(t *testing.T) {
	// 2.6 官方稳定渠道支持全部五档 quality、三种背景、auto 比例和 15 种比例。
	for _, model := range []string{"gpt-image-2.6-sunburst", "gpt-image-2.6-flare"} {
		policy := runningHubPolicy(t, model)
		if policy.Definition.Billing != gw.GenerationBillingDisabled || policy.Definition.Version != gw.RunningHubGPT2526PolicyVersion {
			t.Fatalf("%s policy header %+v", model, policy.Definition)
		}
		for _, tc := range []struct {
			name, params, mime string
			count              int
			allow              bool
		}{
			{"low_auto", `{"aspect_ratio":"auto","quality":"low","background":"transparent"}`, "image/webp", 1, true},
			{"medium", `{"quality":"medium","background":"opaque"}`, "image/png", 0, true},
			{"high", `{"quality":"high","resolution":"4K","aspect_ratio":"1:3"}`, "image/jpeg", 9, true},
			{"xhigh", `{"quality":"xhigh"}`, "image/png", 0, true},
			{"max_4k_16_9", `{"aspect_ratio":"16:9","resolution":"4K","quality":"max","background":"transparent"}`, "image/png", 0, true},
			{"unknown_quality", `{"quality":"ultra"}`, "image/png", 0, false},
			{"batch_count", `{"count":2}`, "image/png", 0, false},
			{"extra_field", `{"complexity":"high"}`, "image/png", 0, false},
			{"tenth_ref", `{}`, "image/png", 10, false},
			{"gif_ref", `{}`, "image/gif", 1, false},
		} {
			t.Run(model+"/"+tc.name, func(t *testing.T) {
				refs := imageReferences{}
				req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: model, Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "editorial portrait", Parameters: json.RawMessage(tc.params)}}
				for i := range tc.count {
					id := fmt.Sprint(i)
					refs[id] = []byte("pixels")
					req.Input.References = append(req.Input.References, refs.ref(id, tc.mime, gw.GenerationImage))
				}
				facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
				if err != nil {
					t.Fatal(err)
				}
				res, err := policy.Policy.Prepare(req, facts)
				allowed := err == nil && res.Verdict == gw.GenerationAllow
				if allowed != tc.allow {
					t.Fatalf("allow=%v want %v (%+v, %v)", allowed, tc.allow, res, err)
				}
			})
		}
	}
	// 2.5 官方稳定渠道支持三档 quality 与三种背景，拒绝 2.6 专属档位与未核实的 auto 比例。
	for _, model := range []string{"gpt-image-2.5-sunburst", "gpt-image-2.5-flare"} {
		policy := runningHubPolicy(t, model)
		for _, tc := range []struct {
			params string
			allow  bool
		}{
			{`{"aspect_ratio":"2:3","resolution":"4K","quality":"high","background":"transparent"}`, true},
			{`{"quality":"xhigh"}`, false},
			{`{"aspect_ratio":"auto"}`, false},
			{`{"count":2}`, false},
		} {
			req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: model, Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "portrait", Parameters: json.RawMessage(tc.params)}}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, imageReferences{})
			if err != nil {
				t.Fatal(err)
			}
			res, err := policy.Policy.Prepare(req, facts)
			if (err == nil && res.Verdict == gw.GenerationAllow) != tc.allow {
				t.Fatalf("%s %s allow=%v want %v", model, tc.params, err == nil && res.Verdict == gw.GenerationAllow, tc.allow)
			}
		}
	}
	// 验证 2.6 auto、1:3/4K 与五档 quality 精确序列化到官方端点。
	for _, tc := range []struct {
		params, wantSize, wantQuality, wantBg string
	}{
		{`{"aspect_ratio":"auto","resolution":"4K","quality":"low","background":"transparent"}`, "auto", "low", "transparent"},
		{`{"aspect_ratio":"16:9","resolution":"4K","quality":"max","background":"opaque"}`, "3840x2160", "max", "opaque"},
		{`{"aspect_ratio":"1:3","resolution":"4K","quality":"xhigh","background":"auto"}`, "1280x3840", "xhigh", "auto"},
	} {
		var sent map[string]any
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/openapi/v2/rhart-image-g-2.6-official-token/sunburst/text-to-image" {
				t.Errorf("path %s", r.URL.Path)
			}
			_ = json.NewDecoder(r.Body).Decode(&sent)
			_, _ = io.WriteString(w, `{"taskId":"t26","status":"QUEUED"}`)
		}))
		defer server.Close()
		policy := runningHubPolicy(t, "gpt-image-2.6-sunburst")
		req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: "gpt-image-2.6-sunburst", Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "editorial", Parameters: json.RawMessage(tc.params)}}
		facts, err := gw.ReadGenerationFacts(t.Context(), req, imageReferences{})
		if err != nil {
			t.Fatal(err)
		}
		res, err := policy.Policy.Prepare(req, facts)
		if err != nil || res.Verdict != gw.GenerationAllow {
			t.Fatalf("prepare %v %+v", err, res)
		}
		adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
		if err != nil {
			t.Fatal(err)
		}
		if _, err := adapter.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared}); err != nil {
			t.Fatal(err)
		}
		if sent["size"] != tc.wantSize || sent["quality"] != tc.wantQuality || sent["background"] != tc.wantBg || sent["outputFormat"] != "png" {
			t.Fatalf("sent %v want size=%s quality=%s bg=%s", sent, tc.wantSize, tc.wantQuality, tc.wantBg)
		}
	}
}

func TestRunningHubFailureAndOutputValidation(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
		state      gw.GenerationObservationState
		code       string
		invalid    bool
	}{
		{"credential", `unauthorized`, 401, gw.GenerationRejected, "credential_refused", false},
		{"balance", `payment`, 402, gw.GenerationRejected, "insufficient_balance", false},
		{"invalid", `{"errorCode":"1007"}`, 400, gw.GenerationRejected, "invalid_parameter", false},
		{"shared_concurrency", `{"errorCode":"421"}`, 200, gw.GenerationRejected, "rate_limited", false},
		{"instance_busy", `{"errorCode":"415"}`, 429, gw.GenerationRejected, "rate_limited", false},
		{"conflicting_numeric_error", `{"taskId":"t","errorCode":416}`, 402, "", "", true},
		{"conflicting_running", `{"status":"RUNNING","errorCode":"421"}`, 200, "", "", true},
		{"queued_is_accepted", `{"errorCode":"813"}`, 200, "", "", true},
		{"ambiguous", `{"errorCode":"1005"}`, 503, "", "", true},
		{"terminated", `{"taskId":"t","status":"FAILED","errorCode":"1006"}`, 200, gw.GenerationFailed, "execution_timeout", false},
		{"upload_host_not_output", `{"taskId":"t","status":"SUCCESS","results":[{"url":"https://rh-hk-images-switch.xiaoyaoyou.com/result.png","outputType":"png"}]}`, 200, gw.GenerationFailed, gw.GenerationResultBlocked, false},
		{"unsafe_result", `{"taskId":"t","status":"SUCCESS","results":[{"url":"https://evil.invalid/x.png","outputType":"png"}]}`, 200, gw.GenerationFailed, gw.GenerationResultBlocked, false},
		{"hk_suffix_attack", `{"taskId":"t","status":"SUCCESS","results":[{"url":"https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com.evil.invalid/x.png","outputType":"png"}]}`, 200, gw.GenerationFailed, gw.GenerationResultBlocked, false},
		{"upload_only_host", `{"taskId":"t","status":"SUCCESS","results":[{"url":"https://rh-hk-images-switch.xiaoyaoyou.com/x.png","outputType":"png"}]}`, 200, gw.GenerationFailed, gw.GenerationResultBlocked, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			policy := runningHubPolicy(t, "nano-banana-2")
			req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: "nano-banana-2", Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "p", Parameters: json.RawMessage(`{}`)}}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, imageReferences{})
			if err != nil {
				t.Fatal(err)
			}
			prepared, err := policy.Policy.Prepare(req, facts)
			if err != nil {
				t.Fatal(err)
			}
			adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
			if err != nil {
				t.Fatal(err)
			}
			event, err := adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared})
			if (err != nil) != tc.invalid || !tc.invalid && (event.Observation.State != tc.state || event.Observation.ErrorCode != tc.code) {
				t.Fatalf("event %+v error %v", event, err)
			}
			// 拒绝/失败须带上可排查的HTTP状态或原始错误码，且不进入证据JSON。
			if !tc.invalid && event.Diagnostic == "" {
				t.Fatalf("missing diagnostic: %+v", event)
			}
			if raw, _ := json.Marshal(event); strings.Contains(string(raw), "provider_error") || strings.Contains(string(raw), "http_status") {
				t.Fatalf("diagnostic leaked into evidence: %s", raw)
			}
		})
	}
}

func TestRunningHubDiagnosticsNameFailingStep(t *testing.T) {
	for _, tc := range []struct {
		name, uploadBody string
		uploadStatus     int
		want             []string
	}{
		{"upload_code", `{"code":500,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/r.png"}}`, 200, []string{"reference 0 (rev-ref, image/png, 6 bytes) upload", "code=500"}},
		{"upload_status", `{}`, 502, []string{"reference 0", "status=502"}},
		{"upload_host", `{"code":0,"data":{"type":"image","download_url":"https://new-host.invalid/sig/r.png?token=secret"}}`, 200, []string{"location=https://new-host.invalid"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.uploadStatus)
				_, _ = io.WriteString(w, tc.uploadBody)
			}))
			defer server.Close()
			refs := imageReferences{"rev-ref": []byte("pixels")}
			ref := refs.ref("rev-ref", "image/png", gw.GenerationImage)
			req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: "nano-banana-2.1", Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "p", References: []gw.GenerationReference{ref}, Parameters: json.RawMessage(`{}`)}}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
			if err != nil {
				t.Fatal(err)
			}
			prepared, err := runningHubPolicy(t, req.ModelKey).Policy.Prepare(req, facts)
			if err != nil {
				t.Fatal(err)
			}
			adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
			if err != nil {
				t.Fatal(err)
			}
			_, err = adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
			if !errors.Is(err, gw.ErrNotDispatched) {
				t.Fatalf("want not dispatched, got %v", err)
			}
			for _, want := range tc.want {
				if !strings.Contains(err.Error(), want) {
					t.Fatalf("error %q missing %q", err, want)
				}
			}
			if strings.Contains(err.Error(), "secret") || strings.Contains(err.Error(), "/sig/") {
				t.Fatalf("error leaks provider location: %v", err)
			}
		})
	}
}

func TestRunningHubNanoBanana21Capabilities(t *testing.T) {
	policy := runningHubPolicy(t, "nano-banana-2.1")
	if policy.Definition.Version != "runninghub-capabilities-2" {
		t.Fatalf("policy version=%q want runninghub-capabilities-2", policy.Definition.Version)
	}
	if policy.Definition.AdapterVersion != gw.RunningHubImageAdapterVersion {
		t.Fatalf("adapter version=%q want %q", policy.Definition.AdapterVersion, gw.RunningHubImageAdapterVersion)
	}
	for _, tc := range []struct {
		name, parameters, mime string
		count, bytes           int
		allow                  bool
	}{
		{"defaults", `{}`, "image/png", 0, 0, true},
		{"wide_4k", `{"aspect_ratio":"8:1","resolution":"4K"}`, "image/jpeg", 9, 1, true},
		{"reference_limit", `{}`, "image/png", 1, 10 << 20, true},
		{"reference_too_large", `{}`, "image/png", 1, (10 << 20) + 1, false},
		{"too_many_references", `{}`, "image/png", 10, 1, false},
		{"webp_allowed", `{}`, "image/webp", 1, 1, true},
		{"unsupported_gif", `{}`, "image/gif", 1, 1, false},
		{"unsupported_quality", `{"quality":"high"}`, "image/png", 0, 0, false},
		{"unsupported_thinking", `{"thinking_level":"high"}`, "image/png", 0, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			refs := imageReferences{}
			req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: "nano-banana-2.1", Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "portrait", Parameters: json.RawMessage(tc.parameters)}}
			for i := range tc.count {
				id := fmt.Sprint(i)
				refs[id] = make([]byte, tc.bytes)
				req.Input.References = append(req.Input.References, refs.ref(id, tc.mime, gw.GenerationImage))
			}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
			if err != nil {
				t.Fatal(err)
			}
			result, err := policy.Policy.Prepare(req, facts)
			allowed := err == nil && result.Verdict == gw.GenerationAllow
			if allowed != tc.allow {
				t.Fatalf("allow=%v want %v: %+v, %v", allowed, tc.allow, result, err)
			}
			if allowed && (result.Prepared.PolicyDefinition().Billing != gw.GenerationBillingDisabled) {
				t.Fatal("new model must retain unbilled policy")
			}
		})
	}
}

func TestRunningHubUploadResponseValidation(t *testing.T) {
	const validURL = "https://rh-hk-images-switch.xiaoyaoyou.com/reference.png"
	for _, tc := range []struct {
		name, code, location, kind string
		status                     int
		allow                      bool
	}{
		{"actual_success", `"code":0,`, validURL, "image", 200, true},
		{"result_only_host", `"code":0,`, "https://rh-hk-images.xiaoyaoyou.com/ref.png", "image", 200, false},
		{"legacy_host", `"code":0,`, "https://rh-images.xiaoyaoyou.com/ref.png", "image", 200, true},
		{"missing_code", "", validURL, "image", 200, false},
		{"null_code", `"code":null,`, validURL, "image", 200, false},
		{"wrong_code", `"code":200,`, validURL, "image", 200, false},
		{"error_code", `"code":500,`, validURL, "image", 200, false},
		{"http_error", `"code":0,`, validURL, "image", 500, false},
		{"redirect", `"code":0,`, validURL, "image", 302, false},
		{"wrong_type", `"code":0,`, validURL, "video", 200, false},
		{"insecure", `"code":0,`, "http://rh-hk-images-switch.xiaoyaoyou.com/ref.png", "image", 200, false},
		{"suffix_attack", `"code":0,`, "https://rh-hk-images-switch.xiaoyaoyou.com.evil.invalid/ref.png", "image", 200, false},
		{"userinfo", `"code":0,`, "https://evil@rh-hk-images-switch.xiaoyaoyou.com/ref.png", "image", 200, false},
		{"port", `"code":0,`, "https://rh-hk-images-switch.xiaoyaoyou.com:8443/ref.png", "image", 200, false},
		{"fragment", `"code":0,`, validURL + "#fragment", "image", 200, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			submits, uploads := 0, 0
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/openapi/v2/media/upload/binary" {
					uploads++
					w.Header().Set("Location", "/must-not-follow")
					w.WriteHeader(tc.status)
					_, _ = fmt.Fprintf(w, `{%s"data":{"type":%q,"download_url":%q}}`, tc.code, tc.kind, tc.location)
					return
				}
				submits++
				if r.URL.Path != "/openapi/v2/rhart-image-n-nb21/image-to-image" {
					t.Errorf("unexpected path %s", r.URL.Path)
				}
				var body struct {
					URLs []string `json:"imageUrls"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.URLs) != 1 || body.URLs[0] != tc.location {
					t.Errorf("reference mapping: %+v %v", body, err)
				}
				_, _ = io.WriteString(w, `{"taskId":"task","status":"QUEUED"}`)
			}))
			defer server.Close()
			refs := imageReferences{"ref": []byte("pixels")}
			req := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: "nano-banana-2.1", Kind: gw.GenerationImage, Mode: "image", Input: gw.GenerationInput{Prompt: "p", References: []gw.GenerationReference{refs.ref("ref", "image/png", gw.GenerationImage)}, Parameters: json.RawMessage(`{}`)}}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
			if err != nil {
				t.Fatal(err)
			}
			prepared, err := runningHubPolicy(t, req.ModelKey).Policy.Prepare(req, facts)
			if err != nil {
				t.Fatal(err)
			}
			adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
			if err != nil {
				t.Fatal(err)
			}
			event, err := adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
			if tc.allow {
				if err != nil || event.Observation.TaskID != "task" || submits != 1 || uploads != 1 {
					t.Fatalf("valid upload: %v, %+v, submits=%d uploads=%d", err, event, submits, uploads)
				}
			} else if !errors.Is(err, gw.ErrNotDispatched) || submits != 0 || uploads != 1 {
				t.Fatalf("invalid upload: %v, submits=%d uploads=%d", err, submits, uploads)
			}
		})
	}
}

func TestRunningHubWebPPolicyAndSubmission(t *testing.T) {
	alphaWebP, err := os.ReadFile(filepath.Join("..", "..", "creativemedia", "testdata", "sample.webp"))
	if err != nil {
		t.Fatalf("read alpha webp fixture: %v", err)
	}
	alphaOrig, err := webp.Decode(bytes.NewReader(alphaWebP))
	if err != nil {
		t.Fatalf("decode alpha webp fixture: %v", err)
	}
	tx, ty, foundAlpha := 0, 0, false
	for y := alphaOrig.Bounds().Min.Y; y < alphaOrig.Bounds().Max.Y && !foundAlpha; y++ {
		for x := alphaOrig.Bounds().Min.X; x < alphaOrig.Bounds().Max.X; x++ {
			if _, _, _, a := alphaOrig.At(x, y).RGBA(); a == 0 {
				tx, ty, foundAlpha = x, y, true
				break
			}
		}
	}
	if !foundAlpha {
		t.Fatal("alpha webp fixture must have at least one transparent pixel")
	}

	opaqueWebP := []byte{
		0x52, 0x49, 0x46, 0x46, 0x3e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
		0x32, 0x00, 0x00, 0x00, 0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x04, 0x00, 0x04, 0x00, 0x00, 0xc0,
		0x12, 0x25, 0xa0, 0x02, 0x74, 0xba, 0x01, 0xf8, 0x01, 0xf8, 0x80, 0x03, 0xc8, 0x00, 0xfe, 0xee,
		0x76, 0x7f, 0xfe, 0xd6, 0x83, 0x93, 0x77, 0xaf, 0xd3, 0xb3, 0xff, 0xbf, 0x69, 0x7c, 0x09, 0xde,
		0x33, 0xff, 0x45, 0x80, 0x00, 0x00,
	}
	opaqueOrig, err := webp.Decode(bytes.NewReader(opaqueWebP))
	if err != nil {
		t.Fatalf("decode opaque webp fixture: %v", err)
	}
	for y := opaqueOrig.Bounds().Min.Y; y < opaqueOrig.Bounds().Max.Y; y++ {
		for x := opaqueOrig.Bounds().Min.X; x < opaqueOrig.Bounds().Max.X; x++ {
			if _, _, _, a := opaqueOrig.At(x, y).RGBA(); a != 0xffff {
				t.Fatalf("opaque webp fixture has non-opaque pixel (%d,%d) alpha=%d", x, y, a)
			}
		}
	}

	fixtures := []struct {
		name  string
		raw   []byte
		w, h  int
		alpha bool
	}{
		{"alpha", alphaWebP, alphaOrig.Bounds().Dx(), alphaOrig.Bounds().Dy(), true},
		{"opaque", opaqueWebP, opaqueOrig.Bounds().Dx(), opaqueOrig.Bounds().Dy(), false},
	}

	models := []struct {
		model     string
		path      string
		transcode bool
	}{
		{"gpt-image-2", "/openapi/v2/rhart-image-g-2-official/image-to-image", false},
		{"nano-banana-pro", "/openapi/v2/rhart-image-n-pro-official/edit", true},
		{"nano-banana-2", "/openapi/v2/rhart-image-n-g31-flash-official/image-to-image", true},
		{"nano-banana-2.1", "/openapi/v2/rhart-image-n-nb21/image-to-image", true},
	}

	for _, m := range models {
		policy := runningHubPolicy(t, m.model)
		if policy.Definition.Version != "runninghub-capabilities-2" {
			t.Fatalf("%s policy version=%q want runninghub-capabilities-2", m.model, policy.Definition.Version)
		}
		for _, fx := range fixtures {
			t.Run(m.model+"/"+fx.name, func(t *testing.T) {
				var uploadedName string
				var uploadedBytes []byte
				submits := 0
				server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					switch r.URL.Path {
					case "/openapi/v2/media/upload/binary":
						f, hdr, err := r.FormFile("file")
						if err != nil {
							t.Errorf("form file: %v", err)
							w.WriteHeader(http.StatusBadRequest)
							return
						}
						defer func() { _ = f.Close() }()
						uploadedName = hdr.Filename
						uploadedBytes, _ = io.ReadAll(f)
						_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/ref-uploaded.png"}}`)
					case m.path:
						submits++
						_, _ = io.WriteString(w, `{"taskId":"task-webp","status":"QUEUED"}`)
					default:
						t.Errorf("unexpected path %s", r.URL.Path)
						w.WriteHeader(http.StatusNotFound)
					}
				}))
				defer server.Close()

				refs := imageReferences{"ref": fx.raw}
				req := gw.GenerationRequest{
					Version:  gw.GenerationContractVersion,
					ModelKey: m.model,
					Kind:     gw.GenerationImage,
					Mode:     "image",
					Input: gw.GenerationInput{
						Prompt:     "character turnaround",
						References: []gw.GenerationReference{refs.ref("ref", "image/webp", gw.GenerationImage)},
						Parameters: json.RawMessage(`{}`),
					},
				}
				facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
				if err != nil {
					t.Fatal(err)
				}
				prepared, err := policy.Policy.Prepare(req, facts)
				if err != nil || prepared.Verdict != gw.GenerationAllow {
					t.Fatalf("prepare %s webp: verdict=%v err=%v", m.model, prepared.Verdict, err)
				}
				adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
				if err != nil {
					t.Fatal(err)
				}
				event, err := adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
				if err != nil || event.Observation.TaskID != "task-webp" || submits != 1 {
					t.Fatalf("submit %s/%s: event=%+v submits=%d err=%v", m.model, fx.name, event, submits, err)
				}

				if !m.transcode {
					if uploadedName != "reference.webp" {
						t.Fatalf("gpt-image-2 uploaded filename=%q want reference.webp", uploadedName)
					}
					if !bytes.Equal(uploadedBytes, fx.raw) {
						t.Fatalf("gpt-image-2 must upload raw webp untouched (got %d bytes, want %d)", len(uploadedBytes), len(fx.raw))
					}
					return
				}

				if uploadedName != "reference.png" {
					t.Fatalf("%s uploaded filename=%q want reference.png", m.model, uploadedName)
				}
				decoded, err := png.Decode(bytes.NewReader(uploadedBytes))
				if err != nil {
					t.Fatalf("%s uploaded bytes are not valid png: %v", m.model, err)
				}
				if decoded.Bounds().Dx() != fx.w || decoded.Bounds().Dy() != fx.h {
					t.Fatalf("%s png dims=%dx%d want %dx%d", m.model, decoded.Bounds().Dx(), decoded.Bounds().Dy(), fx.w, fx.h)
				}
				if fx.alpha {
					if _, _, _, a := decoded.At(tx, ty).RGBA(); a != 0 {
						t.Fatalf("%s png did not preserve transparent pixel (%d,%d): alpha=%d", m.model, tx, ty, a)
					}
				}
			})
		}
	}

	t.Run("corrupted_webp_rejected_before_upload", func(t *testing.T) {
		for _, model := range []string{"nano-banana-2", "nano-banana-2.1"} {
			calls := 0
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.WriteHeader(http.StatusInternalServerError)
			}))
			defer server.Close()

			refs := imageReferences{"bad": []byte("corrupted-webp-bytes")}
			req := gw.GenerationRequest{
				Version:  gw.GenerationContractVersion,
				ModelKey: model,
				Kind:     gw.GenerationImage,
				Mode:     "image",
				Input: gw.GenerationInput{
					Prompt:     "portrait",
					References: []gw.GenerationReference{refs.ref("bad", "image/webp", gw.GenerationImage)},
					Parameters: json.RawMessage(`{}`),
				},
			}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
			if err != nil {
				t.Fatal(err)
			}
			prepared, err := runningHubPolicy(t, model).Policy.Prepare(req, facts)
			if err != nil || prepared.Verdict != gw.GenerationAllow {
				t.Fatalf("prepare: %+v %v", prepared, err)
			}
			adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
			if err != nil {
				t.Fatal(err)
			}
			_, err = adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
			if !errors.Is(err, gw.ErrNotDispatched) || !errors.Is(err, gw.ErrCapability) {
				t.Fatalf("%s corrupted webp: want ErrNotDispatched+ErrCapability, got %v", model, err)
			}
			if calls != 0 {
				t.Fatalf("%s corrupted webp must not call upstream, got %d calls", model, calls)
			}
		}
	})

	t.Run("frozen_digest_verified_before_transcode", func(t *testing.T) {
		calls := 0
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer server.Close()

		refs := imageReferences{"ref": alphaWebP}
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "nano-banana-2",
			Kind:     gw.GenerationImage,
			Mode:     "image",
			Input: gw.GenerationInput{
				Prompt:     "portrait",
				References: []gw.GenerationReference{refs.ref("ref", "image/webp", gw.GenerationImage)},
				Parameters: json.RawMessage(`{}`),
			},
		}
		facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
		if err != nil {
			t.Fatal(err)
		}
		prepared, err := runningHubPolicy(t, "nano-banana-2").Policy.Prepare(req, facts)
		if err != nil {
			t.Fatal(err)
		}
		// Tamper stored bytes after Prepare to prove frozen digest check runs before transcode/upload.
		tampered := append([]byte(nil), alphaWebP...)
		tampered[len(tampered)-1] ^= 0xff
		refs["ref"] = tampered

		adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
		if err != nil {
			t.Fatal(err)
		}
		_, err = adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
		if !errors.Is(err, gw.ErrNotDispatched) || !strings.Contains(err.Error(), "read:") {
			t.Fatalf("tampered webp must fail at read step before transcode, got %v", err)
		}
		if calls != 0 {
			t.Fatalf("tampered webp must not call upstream, got %d calls", calls)
		}
	})

	t.Run("transcoded_upload_error_names_conversion", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, `{}`)
		}))
		defer server.Close()

		refs := imageReferences{"rev-webp": alphaWebP}
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "nano-banana-2",
			Kind:     gw.GenerationImage,
			Mode:     "image",
			Input: gw.GenerationInput{
				Prompt:     "portrait",
				References: []gw.GenerationReference{refs.ref("rev-webp", "image/webp", gw.GenerationImage)},
				Parameters: json.RawMessage(`{}`),
			},
		}
		facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
		if err != nil {
			t.Fatal(err)
		}
		prepared, err := runningHubPolicy(t, "nano-banana-2").Policy.Prepare(req, facts)
		if err != nil {
			t.Fatal(err)
		}
		adapter, err := gw.NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
		if err != nil {
			t.Fatal(err)
		}
		_, err = adapter.Submit(t.Context(), gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
		if !errors.Is(err, gw.ErrNotDispatched) {
			t.Fatalf("want ErrNotDispatched, got %v", err)
		}
		if !strings.Contains(err.Error(), "image/webp->image/png") || !strings.Contains(err.Error(), "status=502") {
			t.Fatalf("error %q missing image/webp->image/png or status=502", err)
		}
	})
}
