package llmgateway_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func runningHubVideoPolicy(t *testing.T, model string) gw.GenerationPolicy {
	t.Helper()
	ps, err := gw.RunningHubVideoPolicies("USD")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range ps {
		if p.Definition.Profile.ModelKey == model {
			return p
		}
	}
	t.Fatalf("missing video model %s", model)
	return gw.GenerationPolicy{}
}

type trackedReadCloser struct {
	r      io.Reader
	closes atomic.Int32
}

func (c *trackedReadCloser) Read(p []byte) (int, error) { return c.r.Read(p) }
func (c *trackedReadCloser) Close() error {
	c.closes.Add(1)
	return nil
}

type videoTestReferences struct {
	mu       sync.Mutex
	files    map[string][]byte
	openErr  map[string]error
	override map[string][]byte // 返回篡改字节但保留原冻结摘要
	opened   map[string][]*trackedReadCloser
	reads    atomic.Int32
}

func newVideoTestReferences(files map[string][]byte) *videoTestReferences {
	return &videoTestReferences{
		files:    files,
		openErr:  map[string]error{},
		override: map[string][]byte{},
		opened:   map[string][]*trackedReadCloser{},
	}
}

func (r *videoTestReferences) ref(id, mime string, kind gw.GenerationKind) gw.GenerationReference {
	data := r.files[id]
	sum := sha256.Sum256(data)
	return gw.GenerationReference{
		Role:       "reference",
		RevisionID: id,
		Kind:       kind,
		MIME:       mime,
		ByteSize:   int64(len(data)),
		Digest:     hex.EncodeToString(sum[:]),
	}
}

func (r *videoTestReferences) refWithSize(id, mime string, kind gw.GenerationKind, size int64) gw.GenerationReference {
	sum := sha256.Sum256([]byte(id))
	return gw.GenerationReference{
		Role:       "reference",
		RevisionID: id,
		Kind:       kind,
		MIME:       mime,
		ByteSize:   size,
		Digest:     hex.EncodeToString(sum[:]),
	}
}

func (r *videoTestReferences) ResolveGenerationMedia(_ context.Context, ref gw.GenerationReference) (gw.GenerationMediaMetadata, error) {
	return gw.GenerationMediaMetadata{
		RevisionID:       ref.RevisionID,
		Digest:           ref.Digest,
		ExtractorVersion: "test",
		Kind:             ref.Kind,
		MIME:             ref.MIME,
		ByteSize:         ref.ByteSize,
	}, nil
}

func (r *videoTestReferences) OpenGenerationReference(_ context.Context, ref gw.GenerationReference) (io.ReadCloser, error) {
	r.reads.Add(1)
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.openErr[ref.RevisionID]; err != nil {
		return nil, err
	}
	data, ok := r.override[ref.RevisionID]
	if !ok {
		data, ok = r.files[ref.RevisionID]
	}
	if !ok {
		return nil, gw.ErrNotFound
	}
	rc := &trackedReadCloser{r: bytes.NewReader(data)}
	r.opened[ref.RevisionID] = append(r.opened[ref.RevisionID], rc)
	return rc, nil
}

func (r *videoTestReferences) assertAllClosed(t *testing.T) {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	for id, list := range r.opened {
		for i, rc := range list {
			if count := rc.closes.Load(); count != 1 {
				t.Errorf("reference %s reader #%d closed %d times", id, i, count)
			}
		}
	}
}

func TestRunningHubVideoPoliciesCompileAndModeExclusivity(t *testing.T) {
	models := gw.RunningHubVideoModels()
	if len(models) != 1 || models[0] != "minimax-h3" {
		t.Fatalf("unexpected video models: %v", models)
	}
	var billingCap gw.GenerationBillingCapabilities = (*gw.RunningHubVideos)(nil)
	if billingCap.ProvidesUsageEvidence() {
		t.Fatal("RunningHubVideos must declare ProvidesUsageEvidence() == false")
	}

	h3 := runningHubVideoPolicy(t, "minimax-h3")
	if h3.Definition.Billing != gw.GenerationBillingDisabled ||
		h3.Definition.Version != gw.RunningHubMiniMaxH3PolicyVersion ||
		h3.Definition.AdapterVersion != gw.RunningHubVideoAdapterVersion {
		t.Fatalf("unexpected policy header: %+v", h3.Definition)
	}

	refs := newVideoTestReferences(map[string][]byte{
		"txt":  []byte("hello"),
		"img":  []byte("png-bytes"),
		"img2": []byte("jpg-bytes"),
		"vid":  []byte("mp4-bytes"),
		"aud":  []byte("mp3-bytes"),
	})

	// minimax-h3: 0 media refs (empty or text-only) -> text_to_video; adaptive rejected.
	for _, tc := range []struct {
		name     string
		params   string
		refs     []gw.GenerationReference
		allow    bool
		wantMode string
	}{
		{"text_defaults", `{}`, nil, true, "text_to_video"},
		{"text_explicit_reference", `{"generation_mode":"reference"}`, nil, true, "text_to_video"},
		{"text_with_text_ref", `{"aspect_ratio":"21:9","resolution":"768P","duration":"15"}`, []gw.GenerationReference{refs.ref("txt", "text/plain", gw.GenerationText)}, true, "text_to_video"},
		{"text_rejects_adaptive", `{"aspect_ratio":"adaptive"}`, nil, false, ""},
		{"text_rejects_unknown_mode", `{"generation_mode":"unknown"}`, nil, false, ""},
		{"text_rejects_duration_4", `{"duration":"4"}`, nil, false, ""},
		{"text_rejects_duration_16", `{"duration":"16"}`, nil, false, ""},
		{"text_rejects_unknown_param", `{"unknown":true}`, nil, false, ""},
		{"multimodal_image_adaptive", `{"generation_mode":"reference","aspect_ratio":"adaptive","resolution":"2K","duration":"6"}`, []gw.GenerationReference{refs.ref("img", "image/webp", gw.GenerationImage)}, true, "multimodal_to_video"},
		{"multimodal_video_only", `{"aspect_ratio":"16:9"}`, []gw.GenerationReference{refs.ref("vid", "video/mp4", gw.GenerationVideo)}, true, "multimodal_to_video"},
		{"multimodal_audio_only", `{"aspect_ratio":"adaptive"}`, []gw.GenerationReference{refs.ref("aud", "audio/wav", gw.GenerationAudio)}, true, "multimodal_to_video"},
		{"multimodal_rejects_gif", `{}`, []gw.GenerationReference{refs.ref("img", "image/gif", gw.GenerationImage)}, false, ""},
		{"multimodal_rejects_mov", `{}`, []gw.GenerationReference{refs.ref("vid", "video/quicktime", gw.GenerationVideo)}, false, ""},
		{"multimodal_rejects_ogg", `{}`, []gw.GenerationReference{refs.ref("aud", "audio/ogg", gw.GenerationAudio)}, false, ""},
		{"multimodal_image_30MB_exact", `{}`, []gw.GenerationReference{refs.refWithSize("i30", "image/jpeg", gw.GenerationImage, 30_000_000)}, true, "multimodal_to_video"},
		{"multimodal_image_30MB_over", `{}`, []gw.GenerationReference{refs.refWithSize("i30x", "image/jpeg", gw.GenerationImage, 30_000_001)}, false, ""},
		{"multimodal_video_50MB_exact", `{}`, []gw.GenerationReference{refs.refWithSize("v50", "video/mp4", gw.GenerationVideo, 50_000_000)}, true, "multimodal_to_video"},
		{"multimodal_video_50MB_over", `{}`, []gw.GenerationReference{refs.refWithSize("v50x", "video/mp4", gw.GenerationVideo, 50_000_001)}, false, ""},
		{"multimodal_audio_15MB_exact", `{}`, []gw.GenerationReference{refs.refWithSize("a15", "audio/mpeg", gw.GenerationAudio, 15_000_000)}, true, "multimodal_to_video"},
		{"multimodal_audio_15MB_over", `{}`, []gw.GenerationReference{refs.refWithSize("a15x", "audio/mpeg", gw.GenerationAudio, 15_000_001)}, false, ""},
	} {
		t.Run("h3/"+tc.name, func(t *testing.T) {
			req := gw.GenerationRequest{
				Version:  gw.GenerationContractVersion,
				ModelKey: "minimax-h3",
				Kind:     gw.GenerationVideo,
				Input:    gw.GenerationInput{Prompt: "cinematic shot", References: tc.refs, Parameters: json.RawMessage(tc.params)},
			}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
			if err != nil {
				t.Fatal(err)
			}
			res, err := h3.Policy.Prepare(req, facts)
			if err != nil {
				t.Fatalf("unexpected prepare err: %v", err)
			}
			allowed := res.Verdict == gw.GenerationAllow
			if allowed != tc.allow {
				t.Fatalf("allow=%v want %v issues=%+v", allowed, tc.allow, res.Issues)
			}
			if tc.allow {
				gotMode := res.Prepared.Generation().Snapshot().Request.Mode
				if gotMode != tc.wantMode {
					t.Fatalf("mode=%q want %q", gotMode, tc.wantMode)
				}
			}
		})
	}

	// minimax-h3: 10 images must emit reference_count=9 observation and NO bogus <=0 image count observation.
	tenImages := make([]gw.GenerationReference, 10)
	for i := range tenImages {
		tenImages[i] = refs.ref("img", "image/png", gw.GenerationImage)
	}
	req10 := gw.GenerationRequest{
		Version:  gw.GenerationContractVersion,
		ModelKey: "minimax-h3",
		Kind:     gw.GenerationVideo,
		Input:    gw.GenerationInput{Prompt: "shot", References: tenImages, Parameters: json.RawMessage(`{}`)},
	}
	facts10, err := gw.ReadGenerationFacts(t.Context(), req10, refs)
	if err != nil {
		t.Fatal(err)
	}
	res10, err := h3.Policy.Prepare(req10, facts10)
	if err != nil || res10.Verdict != gw.GenerationDeny {
		t.Fatalf("10 images want deny, got %+v %v", res10, err)
	}
	sawLimit9 := false
	for _, issue := range res10.Issues {
		for _, obs := range issue.Observations {
			if obs.Ref.Source == "references" && obs.Ref.Kind == gw.GenerationImage && obs.Ref.Aggregate == "count" {
				if len(obs.Expected) == 1 && string(obs.Expected[0]) == "0" {
					t.Fatalf("text_to_video leaked bogus image count <= 0 observation: %+v", issue)
				}
				if len(obs.Expected) == 1 && string(obs.Expected[0]) == "9" {
					sawLimit9 = true
				}
			}
		}
	}
	if !sawLimit9 {
		t.Fatalf("expected reference_count limit=9 observation, got %+v", res10.Issues)
	}

	// minimax-h3 (generation_mode=frames): 1-2 images ok -> image_to_video; 0 or 3 images denied, video/audio denied, aspect_ratio denied.
	for _, tc := range []struct {
		name   string
		params string
		refs   []gw.GenerationReference
		allow  bool
	}{
		{"one_webp", `{"generation_mode":"frames"}`, []gw.GenerationReference{refs.ref("img", "image/webp", gw.GenerationImage)}, true},
		{"two_images_plus_text", `{"generation_mode":"frames","resolution":"768P","duration":"10"}`, []gw.GenerationReference{refs.ref("txt", "text/plain", gw.GenerationText), refs.ref("img", "image/png", gw.GenerationImage), refs.ref("img2", "image/jpeg", gw.GenerationImage)}, true},
		{"zero_images", `{"generation_mode":"frames"}`, nil, false},
		{"three_images", `{"generation_mode":"frames"}`, []gw.GenerationReference{refs.ref("img", "image/png", gw.GenerationImage), refs.ref("img", "image/png", gw.GenerationImage), refs.ref("img", "image/png", gw.GenerationImage)}, false},
		{"rejects_aspect_ratio", `{"generation_mode":"frames","aspect_ratio":"16:9"}`, []gw.GenerationReference{refs.ref("img", "image/png", gw.GenerationImage)}, false},
		{"rejects_video_ref", `{"generation_mode":"frames"}`, []gw.GenerationReference{refs.ref("img", "image/png", gw.GenerationImage), refs.ref("vid", "video/mp4", gw.GenerationVideo)}, false},
	} {
		t.Run("frames/"+tc.name, func(t *testing.T) {
			req := gw.GenerationRequest{
				Version:  gw.GenerationContractVersion,
				ModelKey: "minimax-h3",
				Kind:     gw.GenerationVideo,
				Input:    gw.GenerationInput{Prompt: "transition", References: tc.refs, Parameters: json.RawMessage(tc.params)},
			}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
			if err != nil {
				t.Fatal(err)
			}
			res, err := h3.Policy.Prepare(req, facts)
			if err != nil {
				t.Fatalf("unexpected err: %v", err)
			}
			if (res.Verdict == gw.GenerationAllow) != tc.allow {
				t.Fatalf("allow=%v want %v issues=%+v", res.Verdict == gw.GenerationAllow, tc.allow, res.Issues)
			}
			if tc.allow {
				if gotMode := res.Prepared.Generation().Snapshot().Request.Mode; gotMode != "image_to_video" {
					t.Fatalf("mode=%q want image_to_video", gotMode)
				}
			}
			if tc.name == "three_images" {
				sawLimit2 := false
				for _, issue := range res.Issues {
					for _, obs := range issue.Observations {
						if obs.Ref.Source == "references" && obs.Ref.Kind == gw.GenerationImage && obs.Ref.Aggregate == "count" && len(obs.Expected) == 1 && string(obs.Expected[0]) == "2" {
							sawLimit2 = true
						}
					}
				}
				if !sawLimit2 {
					t.Fatalf("expected frames reference_count limit=2 observation, got %+v", res.Issues)
				}
			}
		})
	}
}

func TestRunningHubVideosThreeEndpointsAndWirePromptAlignment(t *testing.T) {
	t.Run("text_to_video", func(t *testing.T) {
		var gotBody map[string]any
		var gotPath string
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer test-key" {
				t.Error("missing bearer key")
			}
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/openapi/v2/minimax/hailuo-h3/text-to-video":
				gotPath = r.URL.Path
				_ = json.NewDecoder(r.Body).Decode(&gotBody)
				_, _ = io.WriteString(w, `{"taskId":"vid-t2v-1","status":"QUEUED"}`)
			case "/openapi/v2/query":
				_, _ = io.WriteString(w, `{"taskId":"vid-t2v-1","status":"SUCCESS","results":[{"url":"https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/output/video.mp4","outputType":"mp4"}]}`)
			default:
				t.Errorf("unexpected path %s", r.URL.Path)
			}
		}))
		defer server.Close()

		a, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "test-key", true })
		if err != nil {
			t.Fatal(err)
		}
		p := runningHubVideoPolicy(t, "minimax-h3")
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "minimax-h3",
			Kind:     gw.GenerationVideo,
			Input:    gw.GenerationInput{Prompt: "A sailboat glides across sunlit water", Parameters: json.RawMessage(`{"aspect_ratio":"16:9","resolution":"768P","duration":"5"}`)},
		}
		facts, err := gw.ReadGenerationFacts(t.Context(), req, newVideoTestReferences(nil))
		if err != nil {
			t.Fatal(err)
		}
		res, err := p.Policy.Prepare(req, facts)
		if err != nil || res.Verdict != gw.GenerationAllow {
			t.Fatalf("prepare: %v %+v", err, res)
		}
		ev, err := a.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared})
		if err != nil || ev.Observation.State != gw.GenerationRunning || ev.Observation.TaskID != "vid-t2v-1" {
			t.Fatalf("submit: %v %+v", err, ev)
		}
		if gotPath != "/openapi/v2/minimax/hailuo-h3/text-to-video" ||
			gotBody["ratio"] != "16:9" || gotBody["resolution"] != "768P" || gotBody["duration"] != "5" ||
			gotBody["aigc_watermark"] != false || gotBody["imageUrls"] != nil || gotBody["firstFrameUrl"] != nil {
			t.Fatalf("unexpected text-to-video payload: %+v", gotBody)
		}
		obs, err := a.Observe(t.Context(), gw.GenerationCall{TaskID: "vid-t2v-1", Prepared: res.Prepared})
		if err != nil || obs.Observation.State != gw.GenerationCompleted || !obs.RefreshableMedia || len(obs.Usage) != 0 {
			t.Fatalf("observe: %v %+v", err, obs)
		}
		if len(obs.Observation.Outputs) != 1 || obs.Observation.Outputs[0].Kind != gw.GenerationVideo ||
			obs.Observation.Outputs[0].Media.MIME != "video/mp4" || !obs.Observation.Outputs[0].Media.SizeIsLimit ||
			obs.Observation.Outputs[0].Media.ByteSize != 250<<20 {
			t.Fatalf("unexpected video output: %+v", obs.Observation.Outputs)
		}
	})

	t.Run("multimodal_order_content_length_and_prompt_alignment", func(t *testing.T) {
		refs := newVideoTestReferences(map[string][]byte{
			"txt1": []byte("sunny coastal mood"),
			"img1": []byte("first-image-payload"),
			"vid1": []byte("first-video-payload"),
			"img2": []byte("second-image-character"),
			"aud1": []byte("first-audio-payload"),
		})
		var gotBody map[string]any
		var uploadCount atomic.Int32
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/openapi/v2/media/upload/binary":
				if r.ContentLength <= 0 {
					t.Errorf("upload must send exact Content-Length, got %d", r.ContentLength)
				}
				f, hdr, err := r.FormFile("file")
				if err != nil {
					t.Errorf("form file: %v", err)
					return
				}
				data, _ := io.ReadAll(f)
				_ = f.Close()
				uploadCount.Add(1)
				// 人为延迟第一张图上传，证明回填严格保持参考原序而非完成先后顺序。
				if string(data) == "first-image-payload" {
					time.Sleep(40 * time.Millisecond)
				}
				switch string(data) {
				case "first-image-payload":
					if hdr.Filename != "reference.webp" {
						t.Errorf("want reference.webp, got %s", hdr.Filename)
					}
					_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/img-1.webp"}}`)
				case "second-image-character":
					_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/img-2.png"}}`)
				case "first-video-payload":
					_, _ = io.WriteString(w, `{"code":0,"data":{"type":"video","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/vid-1.mp4"}}`)
				case "first-audio-payload":
					_, _ = io.WriteString(w, `{"code":0,"data":{"type":"audio","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/aud-1.mp3"}}`)
				default:
					t.Errorf("unexpected upload bytes %q", string(data))
				}
			case "/openapi/v2/minimax/hailuo-h3/multimodal-to-video":
				_ = json.NewDecoder(r.Body).Decode(&gotBody)
				_, _ = io.WriteString(w, `{"taskId":"vid-mm-1","status":"RUNNING"}`)
			default:
				t.Errorf("unexpected path %s", r.URL.Path)
			}
		}))
		defer server.Close()

		a, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "test-key", true })
		if err != nil {
			t.Fatal(err)
		}
		p := runningHubVideoPolicy(t, "minimax-h3")
		canvasPrompt := "保留[图1]氛围，参考[视频1]运镜，角色「芙宁娜」（[图2]）伴随[音频1]回头微笑" +
			"\n\n参考编号说明：[图1] 对应附件第 2 项；[视频1] 对应附件第 3 项；[图2] 对应附件第 4 项（角色「芙宁娜」· 正面）；[音频1] 对应附件第 5 项。按提示词描述使用对应附件，未点名的附件仍作为整体风格与内容参考。" +
			"\n\n角色设定：\n- 「芙宁娜」（[图2]）：蓝白礼服"
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "minimax-h3",
			Kind:     gw.GenerationVideo,
			Input: gw.GenerationInput{
				Prompt: canvasPrompt,
				References: []gw.GenerationReference{
					refs.ref("txt1", "text/plain", gw.GenerationText),
					refs.ref("img1", "image/webp", gw.GenerationImage),
					refs.ref("vid1", "video/mp4", gw.GenerationVideo),
					refs.ref("img2", "image/png", gw.GenerationImage),
					refs.ref("aud1", "audio/mpeg", gw.GenerationAudio),
				},
				Parameters: json.RawMessage(`{"aspect_ratio":"adaptive","resolution":"2K","duration":"6"}`),
			},
		}
		facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
		if err != nil {
			t.Fatal(err)
		}
		res, err := p.Policy.Prepare(req, facts)
		if err != nil || res.Verdict != gw.GenerationAllow {
			t.Fatalf("prepare: %v %+v", err, res)
		}
		ev, err := a.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared, References: refs})
		if err != nil || ev.Observation.TaskID != "vid-mm-1" {
			t.Fatalf("submit: %v %+v", err, ev)
		}
		refs.assertAllClosed(t)
		if uploadCount.Load() != 4 {
			t.Fatalf("want 4 uploads, got %d", uploadCount.Load())
		}
		wantImgURLs := []any{"https://rh-hk-images-switch.xiaoyaoyou.com/img-1.webp", "https://rh-hk-images-switch.xiaoyaoyou.com/img-2.png"}
		gotImgURLs, _ := gotBody["imageUrls"].([]any)
		if len(gotImgURLs) != 2 || gotImgURLs[0] != wantImgURLs[0] || gotImgURLs[1] != wantImgURLs[1] {
			t.Fatalf("imageUrls order mismatch: got %v want %v", gotImgURLs, wantImgURLs)
		}
		if gotBody["ratio"] != "adaptive" || gotBody["aigc_watermark"] != false {
			t.Fatalf("unexpected body params: %+v", gotBody)
		}
		gotPrompt, _ := gotBody["prompt"].(string)
		for _, wantSub := range []string{
			"[图1] 对应参考图 1",
			"[视频1] 对应参考视频 1",
			"[图2] 对应参考图 2（角色「芙宁娜」· 正面）",
			"[音频1] 对应参考音频 1",
			"角色设定：\n- 「芙宁娜」（[图2]）：蓝白礼服",
		} {
			if !strings.Contains(gotPrompt, wantSub) {
				t.Errorf("wire prompt missing %q:\n%s", wantSub, gotPrompt)
			}
		}
		if strings.Contains(gotPrompt, "对应附件第") {
			t.Errorf("wire prompt still contains stale flat ordinal:\n%s", gotPrompt)
		}
	})

	t.Run("multimodal_prompt_alignment_character_lookalike_and_16000_rune_limit", func(t *testing.T) {
		refs := newVideoTestReferences(map[string][]byte{
			"img1": []byte("webp-image-1"),
			"vid1": []byte("mp4-video-1"),
			"aud1": []byte("mp3-audio-1"),
		})
		var gotBody map[string]any
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/openapi/v2/media/upload/binary":
				f, _, _ := r.FormFile("file")
				data, _ := io.ReadAll(f)
				_ = f.Close()
				switch string(data) {
				case "webp-image-1":
					_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/img-1.webp"}}`)
				case "mp4-video-1":
					_, _ = io.WriteString(w, `{"code":0,"data":{"type":"video","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/vid-1.mp4"}}`)
				default:
					_, _ = io.WriteString(w, `{"code":0,"data":{"type":"audio","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/aud-1.mp3"}}`)
				}
			case "/openapi/v2/minimax/hailuo-h3/multimodal-to-video":
				_ = json.NewDecoder(r.Body).Decode(&gotBody)
				_, _ = io.WriteString(w, `{"taskId":"vid-mm-edge","status":"QUEUED"}`)
			}
		}))
		defer server.Close()

		a, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "test-key", true })
		if err != nil {
			t.Fatal(err)
		}
		p := runningHubVideoPolicy(t, "minimax-h3")
		legend := "\n\n参考编号说明：[图1] 对应附件第 1 项；[视频1] 对应附件第 2 项；[音频1] 对应附件第 3 项。按提示词描述使用对应附件，未点名的附件仍作为整体风格与内容参考。"
		// 角色外貌故意夹带同名段落「\n\n参考编号说明：」，对齐逻辑不得误改外貌也不得跳过真正说明。
		appearanceTail := "\n\n角色设定：\n- 「测试角色」（[图1]）：外貌笔记\n\n参考编号说明：[图1] 对应附件第 1 项（外貌原文保留）"
		padLen := 16000 - utf8.RuneCountInString(legend) - utf8.RuneCountInString(appearanceTail)
		canvasPrompt := strings.Repeat("镜", padLen) + legend + appearanceTail
		if utf8.RuneCountInString(canvasPrompt) != 16000 {
			t.Fatalf("want exact 16000 runes, got %d", utf8.RuneCountInString(canvasPrompt))
		}
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "minimax-h3",
			Kind:     gw.GenerationVideo,
			Input: gw.GenerationInput{
				Prompt: canvasPrompt,
				References: []gw.GenerationReference{
					refs.ref("img1", "image/webp", gw.GenerationImage),
					refs.ref("vid1", "video/mp4", gw.GenerationVideo),
					refs.ref("aud1", "audio/mpeg", gw.GenerationAudio),
				},
				Parameters: json.RawMessage(`{"aspect_ratio":"adaptive","resolution":"768P","duration":"5"}`),
			},
		}
		facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
		if err != nil {
			t.Fatal(err)
		}
		res, err := p.Policy.Prepare(req, facts)
		if err != nil || res.Verdict != gw.GenerationAllow {
			t.Fatalf("prepare: %v %+v", err, res)
		}
		if _, err := a.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared, References: refs}); err != nil {
			t.Fatal(err)
		}
		gotPrompt, _ := gotBody["prompt"].(string)
		if utf8.RuneCountInString(gotPrompt) > 16000 {
			t.Fatalf("aligned wire prompt exceeded 16000 runes: %d", utf8.RuneCountInString(gotPrompt))
		}
		if !strings.Contains(gotPrompt, "[图1] 对应参考图 1；[视频1] 对应参考视频 1；[音频1] 对应参考音频 1。") {
			t.Fatalf("auto legend was not aligned when character appearance contained lookalike prefix")
		}
		if !strings.HasSuffix(gotPrompt, appearanceTail) {
			t.Fatalf("character appearance text must remain untouched")
		}
	})

	t.Run("image_to_video_single_and_two_frames", func(t *testing.T) {
		for _, twoFrames := range []bool{false, true} {
			name := "single_first_frame_webp"
			if twoFrames {
				name = "first_and_last_frames"
			}
			t.Run(name, func(t *testing.T) {
				refs := newVideoTestReferences(map[string][]byte{
					"f1": []byte("first-frame-webp"),
					"f2": []byte("last-frame-png"),
				})
				var gotBody map[string]any
				server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					switch r.URL.Path {
					case "/openapi/v2/media/upload/binary":
						f, _, _ := r.FormFile("file")
						data, _ := io.ReadAll(f)
						_ = f.Close()
						if string(data) == "first-frame-webp" {
							_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/first.webp"}}`)
						} else {
							_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/last.png"}}`)
						}
					case "/openapi/v2/minimax/hailuo-h3/image-to-video":
						_ = json.NewDecoder(r.Body).Decode(&gotBody)
						_, _ = io.WriteString(w, `{"taskId":"vid-i2v-1","status":"QUEUED"}`)
					default:
						t.Errorf("unexpected path %s", r.URL.Path)
					}
				}))
				defer server.Close()

				a, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "test-key", true })
				if err != nil {
					t.Fatal(err)
				}
				p := runningHubVideoPolicy(t, "minimax-h3")
				refList := []gw.GenerationReference{refs.ref("f1", "image/webp", gw.GenerationImage)}
				prompt := "平滑过渡\n\n参考编号说明：[图1] 对应附件第 1 项。按提示词描述使用对应附件，未点名的附件仍作为整体风格与内容参考。"
				if twoFrames {
					refList = append(refList, refs.ref("f2", "image/png", gw.GenerationImage))
					prompt = "平滑过渡\n\n参考编号说明：[图1] 对应附件第 1 项；[图2] 对应附件第 2 项。按提示词描述使用对应附件，未点名的附件仍作为整体风格与内容参考。"
				}
				req := gw.GenerationRequest{
					Version:  gw.GenerationContractVersion,
					ModelKey: "minimax-h3",
					Kind:     gw.GenerationVideo,
					Input:    gw.GenerationInput{Prompt: prompt, References: refList, Parameters: json.RawMessage(`{"generation_mode":"frames","resolution":"2K","duration":"5"}`)},
				}
				facts, err := gw.ReadGenerationFacts(t.Context(), req, refs)
				if err != nil {
					t.Fatal(err)
				}
				res, err := p.Policy.Prepare(req, facts)
				if err != nil || res.Verdict != gw.GenerationAllow {
					t.Fatalf("prepare: %v %+v", err, res)
				}
				ev, err := a.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared, References: refs})
				if err != nil || ev.Observation.TaskID != "vid-i2v-1" {
					t.Fatalf("submit: %v %+v", err, ev)
				}
				refs.assertAllClosed(t)
				if gotBody["ratio"] != nil || gotBody["generation_mode"] != nil {
					t.Fatalf("image-to-video must omit ratio and generation_mode: %+v", gotBody)
				}
				if gotBody["firstFrameUrl"] != "https://rh-hk-images-switch.xiaoyaoyou.com/first.webp" {
					t.Fatalf("firstFrameUrl mismatch: %+v", gotBody)
				}
				gotPrompt, _ := gotBody["prompt"].(string)
				if !strings.Contains(gotPrompt, "[图1] 对应首帧图") {
					t.Fatalf("missing first frame alignment: %s", gotPrompt)
				}
				if twoFrames {
					if gotBody["lastFrameUrl"] != "https://rh-hk-images-switch.xiaoyaoyou.com/last.png" || !strings.Contains(gotPrompt, "[图2] 对应尾帧图") {
						t.Fatalf("two-frame mismatch: body=%+v", gotBody)
					}
				} else if gotBody["lastFrameUrl"] != nil {
					t.Fatalf("single-frame must omit lastFrameUrl: %+v", gotBody)
				}
			})
		}
	})
}

func TestRunningHubH3HongKongResult(t *testing.T) {
	const location = "https://rh-hk-images.xiaoyaoyou.com/output/video.mp4"
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/openapi/v2/query" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		_, _ = io.WriteString(w, `{"taskId":"t1","status":"SUCCESS","results":[{"url":"`+location+`","outputType":"mp4"}]}`)
	}))
	defer server.Close()
	a, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
	if err != nil {
		t.Fatal(err)
	}
	ev, err := a.Observe(t.Context(), gw.GenerationCall{TaskID: "t1"})
	if err != nil {
		t.Fatal(err)
	}
	if ev.Observation.State != gw.GenerationCompleted || len(ev.Observation.Outputs) != 1 || ev.Observation.Outputs[0].Media == nil || ev.Observation.Outputs[0].Media.FetchURL != location {
		t.Fatal("missing completed mp4")
	}
}

func TestRunningHubVideosErrorClassificationAndSecurity(t *testing.T) {
	t.Run("tampered_digest_zero_egress_permanent_reject_and_cleanup", func(t *testing.T) {
		refs := newVideoTestReferences(map[string][]byte{
			"bad": []byte("original-valid-bytes"),
		})
		refs.override["bad"] = []byte("tampered-other-bytes")

		var uploads, submits atomic.Int32
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/openapi/v2/media/upload/binary" {
				uploads.Add(1)
			} else {
				submits.Add(1)
			}
			w.WriteHeader(http.StatusOK)
		}))
		defer server.Close()

		a, _ := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
		p := runningHubVideoPolicy(t, "minimax-h3")
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "minimax-h3",
			Kind:     gw.GenerationVideo,
			Input:    gw.GenerationInput{Prompt: "go", References: []gw.GenerationReference{refs.ref("bad", "image/png", gw.GenerationImage)}, Parameters: json.RawMessage(`{"generation_mode":"frames"}`)},
		}
		facts, _ := gw.ReadGenerationFacts(t.Context(), req, refs)
		res, _ := p.Policy.Prepare(req, facts)
		ev, err := a.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared, References: refs})
		if err != nil {
			t.Fatalf("tampered digest must return permanent GenerationRejected (nil error), got err=%v", err)
		}
		if ev.Observation.State != gw.GenerationRejected || ev.Observation.ErrorCode != "generation_failed" {
			t.Fatalf("want GenerationRejected/generation_failed, got %+v", ev)
		}
		if uploads.Load() != 0 || submits.Load() != 0 {
			t.Fatalf("tampered file must have zero egress: uploads=%d submits=%d", uploads.Load(), submits.Load())
		}
		refs.assertAllClosed(t)
	})

	t.Run("transient_upload_failure_returns_not_dispatched", func(t *testing.T) {
		refs := newVideoTestReferences(map[string][]byte{"f1": []byte("img")})
		var submits atomic.Int32
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/openapi/v2/media/upload/binary" {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			submits.Add(1)
		}))
		defer server.Close()

		a, _ := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
		p := runningHubVideoPolicy(t, "minimax-h3")
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "minimax-h3",
			Kind:     gw.GenerationVideo,
			Input:    gw.GenerationInput{Prompt: "go", References: []gw.GenerationReference{refs.ref("f1", "image/png", gw.GenerationImage)}, Parameters: json.RawMessage(`{"generation_mode":"frames"}`)},
		}
		facts, _ := gw.ReadGenerationFacts(t.Context(), req, refs)
		res, _ := p.Policy.Prepare(req, facts)
		_, err := a.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared, References: refs})
		if !errors.Is(err, gw.ErrNotDispatched) || submits.Load() != 0 {
			t.Fatalf("want ErrNotDispatched and 0 submits, got err=%v submits=%d", err, submits.Load())
		}
		refs.assertAllClosed(t)
	})

	t.Run("insufficient_15s_guard_returns_not_dispatched", func(t *testing.T) {
		var submits atomic.Int32
		server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			submits.Add(1)
		}))
		defer server.Close()

		a, _ := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
		p := runningHubVideoPolicy(t, "minimax-h3")
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "minimax-h3",
			Kind:     gw.GenerationVideo,
			Input:    gw.GenerationInput{Prompt: "go", Parameters: json.RawMessage(`{}`)},
		}
		facts, _ := gw.ReadGenerationFacts(t.Context(), req, newVideoTestReferences(nil))
		res, _ := p.Policy.Prepare(req, facts)
		shortCtx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		_, err := a.Submit(shortCtx, gw.GenerationCall{Prepared: res.Prepared})
		if !errors.Is(err, gw.ErrNotDispatched) || submits.Load() != 0 {
			t.Fatalf("want ErrNotDispatched with <15s remaining, got err=%v submits=%d", err, submits.Load())
		}
	})

	t.Run("submit_explicit_reject_vs_unknown_outcome", func(t *testing.T) {
		p := runningHubVideoPolicy(t, "minimax-h3")
		req := gw.GenerationRequest{
			Version:  gw.GenerationContractVersion,
			ModelKey: "minimax-h3",
			Kind:     gw.GenerationVideo,
			Input:    gw.GenerationInput{Prompt: "go", Parameters: json.RawMessage(`{}`)},
		}
		facts, _ := gw.ReadGenerationFacts(t.Context(), req, newVideoTestReferences(nil))
		res, _ := p.Policy.Prepare(req, facts)

		for _, tc := range []struct {
			name       string
			status     int
			body       string
			wantReject string // empty -> expect ErrProtocol (submission outcome unknown)
		}{
			{"http_401", http.StatusUnauthorized, `{}`, "credential_refused"},
			{"http_402", http.StatusPaymentRequired, `{}`, "insufficient_balance"},
			{"http_401_with_task_id_unknown", http.StatusUnauthorized, `{"taskId":"t-conflict"}`, ""},
			{"http_402_with_task_id_unknown", http.StatusPaymentRequired, `{"taskId":"t-conflict"}`, ""},
			{"no_id_rate_limited_421", http.StatusOK, `{"errorCode":"421"}`, "rate_limited"},
			{"no_id_content_rejected_1501", http.StatusOK, `{"errorCode":"1501"}`, "content_rejected"},
			{"no_id_invalid_param_1007", http.StatusOK, `{"errorCode":"1007"}`, "invalid_parameter"},
			{"no_id_server_error_1005_unknown", http.StatusOK, `{"errorCode":"1005"}`, ""},
			{"no_id_timeout_1006_unknown", http.StatusOK, `{"errorCode":"1006"}`, ""},
			{"http_503_with_421_unknown", http.StatusServiceUnavailable, `{"errorCode":"421"}`, ""},
			{"http_502_with_balance_412_unknown", http.StatusBadGateway, `{"errorCode":"412"}`, ""},
			{"http_502_unknown", http.StatusBadGateway, `<html>bad gateway</html>`, ""},
		} {
			t.Run(tc.name, func(t *testing.T) {
				server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.WriteHeader(tc.status)
					_, _ = io.WriteString(w, tc.body)
				}))
				defer server.Close()
				a, _ := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
				ev, err := a.Submit(t.Context(), gw.GenerationCall{Prepared: res.Prepared})
				if tc.wantReject != "" {
					if err != nil || ev.Observation.State != gw.GenerationRejected || ev.Observation.ErrorCode != tc.wantReject {
						t.Fatalf("want rejected/%s, got ev=%+v err=%v", tc.wantReject, ev, err)
					}
					return
				}
				if !errors.Is(err, gw.ErrProtocol) || errors.Is(err, gw.ErrNotDispatched) {
					t.Fatalf("no-taskId uncertain error must return ErrProtocol (not ErrNotDispatched), got ev=%+v err=%v", ev, err)
				}
			})
		}
	})

	t.Run("observe_failed_and_untrusted_output_rejected", func(t *testing.T) {
		for _, tc := range []struct {
			name      string
			body      string
			wantCode  string
			wantProto bool
		}{
			{"known_task_server_error", `{"taskId":"t1","status":"FAILED","errorCode":"1005"}`, "server_error", false},
			{"known_task_timeout", `{"taskId":"t1","status":"FAILED","errorCode":"1006"}`, "execution_timeout", false},
			{"upload_only_host", `{"taskId":"t1","status":"SUCCESS","results":[{"url":"https://rh-hk-images-switch.xiaoyaoyou.com/out.mp4","outputType":"mp4"}]}`, gw.GenerationResultBlocked, false},
			{"result_host_suffix", `{"taskId":"t1","status":"SUCCESS","results":[{"url":"https://rh-hk-images.xiaoyaoyou.com.evil.invalid/out.mp4","outputType":"mp4"}]}`, gw.GenerationResultBlocked, false},
			{"untrusted_host", `{"taskId":"t1","status":"SUCCESS","results":[{"url":"https://evil.example/private.mp4?signature=secret","outputType":"mp4"}]}`, gw.GenerationResultBlocked, false},
			{"wrong_output_type", `{"taskId":"t1","status":"SUCCESS","results":[{"url":"https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/out.mov","outputType":"mov"}]}`, "", true},
			{"empty_results", `{"taskId":"t1","status":"SUCCESS","results":[]}`, "", true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					_, _ = io.WriteString(w, tc.body)
				}))
				defer server.Close()
				a, _ := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
				ev, err := a.Observe(t.Context(), gw.GenerationCall{TaskID: "t1"})
				if tc.wantProto {
					if !errors.Is(err, gw.ErrProtocol) {
						t.Fatalf("want ErrProtocol, got ev=%+v err=%v", ev, err)
					}
					return
				}
				if tc.wantCode == gw.GenerationResultBlocked && (ev.Observation.TaskID != "t1" || len(ev.Observation.Outputs) != 0 || strings.Contains(ev.Diagnostic, ".mp4") || strings.Contains(ev.Diagnostic, "secret")) {
					t.Fatalf("blocked result must retain only task identity and safe diagnostics: %+v", ev)
				}
				if err != nil || ev.Observation.State != gw.GenerationFailed || ev.Observation.ErrorCode != tc.wantCode {
					t.Fatalf("want failed/%s, got ev=%+v err=%v", tc.wantCode, ev, err)
				}
			})
		}
	})
}

func TestGenerationDispatchVideoSubmitDeadlineClamping(t *testing.T) {
	f := setupGateway(t, defaultBudget())
	policy := runningHubVideoPolicy(t, "minimax-h3")
	req := gw.GenerationRequest{
		Version:  gw.GenerationContractVersion,
		ModelKey: "minimax-h3",
		Kind:     gw.GenerationVideo,
		Input:    gw.GenerationInput{Prompt: "clamped deadline check", Parameters: json.RawMessage(`{}`)},
	}
	facts, err := gw.ReadGenerationFacts(t.Context(), req, newVideoTestReferences(nil))
	if err != nil {
		t.Fatal(err)
	}
	preparedRes, err := policy.Policy.Prepare(req, facts)
	if err != nil || preparedRes.Verdict != gw.GenerationAllow {
		t.Fatalf("prepare: %v %+v", err, preparedRes)
	}

	var submitRemaining, observeRemaining time.Duration
	a := &generationAdapter{}
	a.submit = func(ctx context.Context, _ gw.GenerationCall) (gw.GenerationEvent, error) {
		dl, ok := ctx.Deadline()
		if !ok {
			t.Error("submit ctx missing deadline")
		} else {
			submitRemaining = time.Until(dl)
		}
		return gw.GenerationEvent{EventKey: "accepted", Observation: gw.GenerationObservation{State: gw.GenerationRunning, TaskID: "vid-task-1"}}, nil
	}
	a.observe = func(ctx context.Context, _ gw.GenerationCall) (gw.GenerationEvent, error) {
		dl, ok := ctx.Deadline()
		if !ok {
			t.Error("observe ctx missing deadline")
		} else {
			observeRemaining = time.Until(dl)
		}
		return gw.GenerationEvent{EventKey: "completed", Observation: gw.GenerationObservation{State: gw.GenerationCompleted, TaskID: "vid-task-1", Outputs: []gw.GenerationOutput{{ID: "video-0", Index: 0, Kind: gw.GenerationVideo, Media: &gw.GeneratedMedia{MIME: "video/mp4", ByteSize: 250 << 20, SizeIsLimit: true, FetchURL: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/out.mp4", ExpiresAt: f.now.Add(15 * time.Minute)}}}}}, nil
	}
	a.cancel = a.observe

	r, err := gw.NewGenerationRuntime(gw.GenerationRuntimeConfig{
		Gateway:       f.gateway,
		ProtectionKey: []byte(strings.Repeat("v", 32)),
		Adapters:      []gw.GenerationAdapterRegistration{{DeploymentID: policy.Definition.DeploymentID, Version: policy.Definition.AdapterVersion, Adapter: a}},
		Guard: func(context.Context, store.TxAccountScope, gw.GenerationGuardRequest, gw.PreparedPolicyGeneration) error {
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.database.MigrateCreativeJobs(t.Context()); err != nil {
		t.Fatal(err)
	}
	queue, err := f.database.NewJobRuntime(r.Handlers(), nil)
	if err != nil {
		t.Fatal(err)
	}
	r.SetRuntime(queue)
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, err := r.ConfigureDeploymentInTx(t.Context(), tx, policy.Definition, true, f.now.Add(24*time.Hour), 0)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// Case 1: 20 minutes remaining -> video submit gets >2m and <=3m (videoSubmitCallLifetime).
	var longView gw.RequestView
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		longView, err = r.PrepareInTx(t.Context(), tx, gw.GenerationAdmission{
			CallerService: "creative_agent", CallerOperationID: uuid.NewString(), CallerGroupID: "gv1",
			GroupLimitMicros: 5000000, GroupTokenLimit: 1000, GroupDeadline: f.now.Add(20 * time.Minute),
			ConsumerKey: "canvas:gv1", Deadline: f.now.Add(20 * time.Minute), Prepared: preparedRes.Prepared,
		}, 1)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AdvanceGeneration(t.Context(), f.a, longView.ID); err != nil {
		t.Fatal(err)
	}
	if submitRemaining <= 2*time.Minute || submitRemaining > 3*time.Minute+5*time.Second {
		t.Fatalf("video submit with 20m budget should use ~3m call lifetime, got %s", submitRemaining)
	}

	// Advance fake clock past deadline (21m) -> cancel/observe must NOT be clamped to <=0!
	f.now = f.now.Add(21 * time.Minute)
	if _, err := r.AdvanceGeneration(t.Context(), f.a, longView.ID); err != nil {
		t.Fatal(err)
	}
	if observeRemaining < time.Minute {
		t.Fatalf("post-deadline observe/cancel must remain unclamped (~2m), got %s", observeRemaining)
	}

	// Case 2: only 40 seconds remaining before business deadline -> submit callCtx clamped to <=40s!
	submitRemaining = 0
	var shortView gw.RequestView
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		shortView, err = r.PrepareInTx(t.Context(), tx, gw.GenerationAdmission{
			CallerService: "creative_agent", CallerOperationID: uuid.NewString(), CallerGroupID: "gv2",
			GroupLimitMicros: 5000000, GroupTokenLimit: 1000, GroupDeadline: f.now.Add(40 * time.Second),
			ConsumerKey: "canvas:gv2", Deadline: f.now.Add(40 * time.Second), Prepared: preparedRes.Prepared,
		}, 1)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AdvanceGeneration(t.Context(), f.a, shortView.ID); err != nil {
		t.Fatal(err)
	}
	if submitRemaining <= 0 || submitRemaining > 42*time.Second {
		t.Fatalf("video submit with 40s business deadline must be clamped to <=40s, got %s", submitRemaining)
	}
}

func TestRunningHubSubmitContradictoryStatusSubmitsOnceOnly(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"503_with_421", http.StatusServiceUnavailable, `{"errorCode":"421"}`},
		{"502_with_412", http.StatusBadGateway, `{"errorCode":"412"}`},
		{"402_numeric_error", http.StatusPaymentRequired, `{"taskId":"t1","errorCode":416}`},
		{"401_numeric_task", http.StatusUnauthorized, `{"taskId":123}`},
		{"403_truncated", http.StatusForbidden, `{"taskId":"t1",`},
		{"running_without_id", http.StatusOK, `{"status":"RUNNING","errorCode":"421"}`},
		{"results_without_id", http.StatusOK, `{"results":[{"outputType":"mp4"}],"errorCode":"421"}`},
		{"402_with_task_id", http.StatusPaymentRequired, `{"taskId":"ambiguous-1"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := setupGateway(t, defaultBudget())
			policy := runningHubVideoPolicy(t, "minimax-h3")
			backup := policy
			backup.Definition.DeploymentID = "backup-h3"
			backup.Target.DeploymentID = backup.Definition.DeploymentID
			raw, err := json.Marshal(backup.Definition)
			if err != nil {
				t.Fatal(err)
			}
			backup.Policy, err = gw.CompileGenerationPolicy(raw, backup.Target)
			if err != nil {
				t.Fatal(err)
			}
			var submits atomic.Int32
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				submits.Add(1)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			adapter, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
			if err != nil {
				t.Fatal(err)
			}
			r, err := gw.NewGenerationRuntime(gw.GenerationRuntimeConfig{
				Gateway:       f.gateway,
				ProtectionKey: []byte(strings.Repeat("u", 32)),
				Adapters:      []gw.GenerationAdapterRegistration{{DeploymentID: policy.Definition.DeploymentID, Version: policy.Definition.AdapterVersion, Adapter: adapter}, {DeploymentID: backup.Definition.DeploymentID, Version: backup.Definition.AdapterVersion, Adapter: adapter}},
				Guard: func(context.Context, store.TxAccountScope, gw.GenerationGuardRequest, gw.PreparedPolicyGeneration) error {
					return nil
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := f.database.MigrateCreativeJobs(t.Context()); err != nil {
				t.Fatal(err)
			}
			queue, err := f.database.NewJobRuntime(r.Handlers(), nil)
			if err != nil {
				t.Fatal(err)
			}
			r.SetRuntime(queue)
			if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
				if _, err := r.ConfigureDeploymentInTx(t.Context(), tx, policy.Definition, true, f.now.Add(24*time.Hour), 0); err != nil {
					return err
				}
				_, err := r.ConfigureDeploymentInTx(t.Context(), tx, backup.Definition, true, f.now.Add(24*time.Hour), 0)
				return err
			}); err != nil {
				t.Fatal(err)
			}

			req := gw.GenerationRequest{
				Version:  gw.GenerationContractVersion,
				ModelKey: "minimax-h3",
				Kind:     gw.GenerationVideo,
				Input:    gw.GenerationInput{Prompt: "single submit check", Parameters: json.RawMessage(`{}`)},
			}
			facts, err := gw.ReadGenerationFacts(t.Context(), req, newVideoTestReferences(nil))
			if err != nil {
				t.Fatal(err)
			}
			res, err := policy.Policy.Prepare(req, facts)
			if err != nil || res.Verdict != gw.GenerationAllow {
				t.Fatalf("prepare: %v %+v", err, res)
			}
			alt, err := backup.Policy.Prepare(req, facts)
			if err != nil || alt.Verdict != gw.GenerationAllow {
				t.Fatalf("prepare backup: %v %+v", err, alt)
			}
			var view gw.RequestView
			if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
				var err error
				view, err = r.PrepareRouteInTx(t.Context(), tx, gw.GenerationAdmission{
					CallerService: "creative_agent", CallerOperationID: uuid.NewString(), CallerGroupID: "g-" + tc.name,
					GroupLimitMicros: 5000000, GroupTokenLimit: 1000, GroupDeadline: f.now.Add(25 * time.Minute),
					ConsumerKey: "canvas:g-" + tc.name, Deadline: f.now.Add(25 * time.Minute),
					Prepared: res.Prepared,
					Route:    []gw.GenerationRouteCandidate{{Prepared: res.Prepared, ControlRevision: 1}, {Prepared: alt.Prepared, ControlRevision: 1}},
				}, 1)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			progress, err := r.AdvanceGeneration(t.Context(), f.a, view.ID)
			if err != nil {
				t.Fatal(err)
			}
			// 推进时间并再次 Advance，路由绝不可重复提交建单。
			f.now = f.now.Add(30 * time.Second)
			progress, err = r.AdvanceGeneration(t.Context(), f.a, view.ID)
			if err != nil {
				t.Fatal(err)
			}
			if submits.Load() != 1 {
				t.Fatalf("%s must submit strictly once, got %d submits (progress=%+v)", tc.name, submits.Load(), progress)
			}
			if progress.Request.State != gw.StateUnknown || !progress.VerificationRequired {
				t.Fatalf("%s want StateUnknown + VerificationRequired, got state=%s verify=%v failure=%s", tc.name, progress.Request.State, progress.VerificationRequired, progress.Request.FailureClass)
			}
		})
	}
}
