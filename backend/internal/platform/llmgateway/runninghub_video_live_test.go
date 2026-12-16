package llmgateway_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

type runningHubVideoLiveRefs struct {
	files map[string][]byte
}

func (r runningHubVideoLiveRefs) OpenGenerationReference(_ context.Context, ref gw.GenerationReference) (io.ReadCloser, error) {
	data, ok := r.files[ref.RevisionID]
	if !ok {
		return nil, gw.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func (runningHubVideoLiveRefs) ResolveGenerationMedia(_ context.Context, ref gw.GenerationReference) (gw.GenerationMediaMetadata, error) {
	return gw.GenerationMediaMetadata{
		RevisionID:       ref.RevisionID,
		Digest:           ref.Digest,
		ExtractorVersion: "live-test",
		Kind:             ref.Kind,
		MIME:             ref.MIME,
		ByteSize:         ref.ByteSize,
	}, nil
}

func (r runningHubVideoLiveRefs) ref(id, mime string, kind gw.GenerationKind) gw.GenerationReference {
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

func makeSyntheticPNG(t *testing.T, w, h int, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeSyntheticWebP(t *testing.T, pngBytes []byte) []byte {
	t.Helper()
	dir := t.TempDir()
	inPath := filepath.Join(dir, "in.png")
	outPath := filepath.Join(dir, "out.webp")
	if err := os.WriteFile(inPath, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("cwebp", "-quiet", inPath, "-o", outPath).CombinedOutput(); err != nil {
		t.Fatalf("cwebp failed: %v (%s)", err, string(out))
	}
	data, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func makeSyntheticMP4AndMP3(t *testing.T) ([]byte, []byte) {
	t.Helper()
	dir := t.TempDir()
	mp4Path := filepath.Join(dir, "clip.mp4")
	mp3Path := filepath.Join(dir, "tone.mp3")
	if out, err := exec.Command("ffmpeg", "-y", "-f", "lavfi", "-i", "color=c=navy:s=320x240:d=2:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4Path).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg mp4 failed: %v (%s)", err, string(out))
	}
	if out, err := exec.Command("ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "libmp3lame", mp3Path).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg mp3 failed: %v (%s)", err, string(out))
	}
	mp4, err := os.ReadFile(mp4Path)
	if err != nil {
		t.Fatal(err)
	}
	mp3, err := os.ReadFile(mp3Path)
	if err != nil {
		t.Fatal(err)
	}
	return mp4, mp3
}

// TestLiveRunningHubVideos 仅在显式设置 RUNNINGHUB_VIDEO_LIVE=1 时执行低成本（768P/5s）协议抽验，
// 覆盖 text-to-video、image-to-video（单首帧 WebP 与双帧）、multimodal-to-video 及 creativemedia.Verifier。
func TestLiveRunningHubVideos(t *testing.T) {
	if os.Getenv("RUNNINGHUB_VIDEO_LIVE") != "1" {
		t.Skip("set RUNNINGHUB_VIDEO_LIVE=1 to enable paid RunningHub MiniMax H3 video smoke tests")
	}
	key := strings.TrimSpace(os.Getenv("RUNNINGHUB_API_KEY"))
	if key == "" {
		t.Fatal("RUNNINGHUB_API_KEY required")
	}
	adapter, err := gw.NewRunningHubVideos(gw.NewHTTPClient(3*time.Minute), "https://www.runninghub.ai", func() (string, bool) { return key, true })
	if err != nil {
		t.Fatal(err)
	}
	verifier := creativemedia.NewVerifier(creativemedia.DefaultConfig())
	if !slices.ContainsFunc(verifier.Formats(), func(f creativemedia.Format) bool { return f.Mime == "video/mp4" }) {
		t.Fatal("ffprobe video/mp4 verification capability unavailable")
	}
	fetcher, err := creativemedia.NewGenerationHTTPFetcher(gw.RunningHubResultHosts())
	if err != nil {
		t.Fatal(err)
	}

	png1 := makeSyntheticPNG(t, 512, 512, color.RGBA{R: 30, G: 90, B: 180, A: 255})
	png2 := makeSyntheticPNG(t, 512, 512, color.RGBA{R: 220, G: 120, B: 40, A: 255})
	webp1 := makeSyntheticWebP(t, png1)
	mp4Ref, mp3Ref := makeSyntheticMP4AndMP3(t)
	refs := runningHubVideoLiveRefs{files: map[string][]byte{
		"webp1": webp1,
		"png1":  png1,
		"png2":  png2,
		"mp4":   mp4Ref,
		"mp3":   mp3Ref,
	}}

	cases := []struct {
		name     string
		modelKey string
		prompt   string
		params   string
		refList  []gw.GenerationReference
	}{
		{
			name:     "text_to_video",
			modelKey: "minimax-h3",
			prompt:   "A calm sunrise over a quiet lake, gentle ripples, cinematic wide shot.",
			params:   `{"aspect_ratio":"16:9","resolution":"768P","duration":"5"}`,
		},
		{
			name:     "image_to_video_single_webp",
			modelKey: "minimax-h3",
			prompt:   "Slow subtle camera push-in with soft ambient light shifting across the frame.",
			params:   `{"generation_mode":"frames","resolution":"768P","duration":"5"}`,
			refList:  []gw.GenerationReference{refs.ref("webp1", "image/webp", gw.GenerationImage)},
		},
		{
			name:     "image_to_video_two_frames",
			modelKey: "minimax-h3",
			prompt:   "Smooth luminous color transition from the first frame to the last frame.",
			params:   `{"generation_mode":"frames","resolution":"768P","duration":"5"}`,
			refList: []gw.GenerationReference{
				refs.ref("png1", "image/png", gw.GenerationImage),
				refs.ref("png2", "image/png", gw.GenerationImage),
			},
		},
		{
			name:     "multimodal_to_video",
			modelKey: "minimax-h3",
			prompt:   "Use [图1] palette, [视频1] calm motion, and [音频1] gentle rhythm.\n\n参考编号说明：[图1] 对应附件第 1 项；[视频1] 对应附件第 2 项；[音频1] 对应附件第 3 项。按提示词描述使用对应附件，未点名的附件仍作为整体风格与内容参考。",
			params:   `{"aspect_ratio":"adaptive","resolution":"768P","duration":"5"}`,
			refList: []gw.GenerationReference{
				refs.ref("webp1", "image/webp", gw.GenerationImage),
				refs.ref("mp4", "video/mp4", gw.GenerationVideo),
				refs.ref("mp3", "audio/mpeg", gw.GenerationAudio),
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Minute)
			defer cancel()
			policy := runningHubVideoPolicy(t, tc.modelKey)
			req := gw.GenerationRequest{
				Version:  gw.GenerationContractVersion,
				ModelKey: tc.modelKey,
				Kind:     gw.GenerationVideo,
				Input:    gw.GenerationInput{Prompt: tc.prompt, References: tc.refList, Parameters: json.RawMessage(tc.params)},
			}
			facts, err := gw.ReadGenerationFacts(ctx, req, refs)
			if err != nil {
				t.Fatal(err)
			}
			prepared, err := policy.Policy.Prepare(req, facts)
			if err != nil || prepared.Verdict != gw.GenerationAllow {
				t.Fatalf("prepare: %+v %v", prepared, err)
			}
			ev, err := adapter.Submit(ctx, gw.GenerationCall{Prepared: prepared.Prepared, References: refs})
			if err != nil {
				t.Fatal(err)
			}
			if ev.Observation.State != gw.GenerationRunning && ev.Observation.State != gw.GenerationCompleted {
				t.Fatalf("submit state=%s err=%s diag=%s", ev.Observation.State, ev.Observation.ErrorCode, ev.Diagnostic)
			}
			taskID := ev.Observation.TaskID
			for ev.Observation.State == gw.GenerationRunning {
				select {
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				case <-time.After(10 * time.Second):
				}
				ev, err = adapter.Observe(ctx, gw.GenerationCall{TaskID: taskID, Prepared: prepared.Prepared})
				if err != nil {
					t.Fatal(err)
				}
			}
			if ev.Observation.State != gw.GenerationCompleted {
				t.Fatalf("terminal state=%s err=%s diag=%s", ev.Observation.State, ev.Observation.ErrorCode, ev.Diagnostic)
			}
			if err := ev.Observation.Validate(prepared.Prepared.Generation()); err != nil {
				t.Fatal(err)
			}
			out := ev.Observation.Outputs[0]
			rc, err := fetcher.Open(ctx, out.Media.FetchURL)
			if err != nil {
				t.Fatalf("production GenerationHTTPFetcher refused or failed download: %v", err)
			}
			defer func() { _ = rc.Close() }()
			verified, stagedPath, err := verifier.Verify(ctx, rc, "video", "video/mp4", out.Media.ByteSize)
			if stagedPath != "" {
				defer func() { _ = os.Remove(stagedPath) }()
			}
			if err != nil {
				t.Fatalf("creativemedia.Verifier rejected output: %v", err)
			}
			parsedHost := ""
			if u, parseErr := url.Parse(out.Media.FetchURL); parseErr == nil {
				parsedHost = u.Host
			}
			t.Logf("completed %s: %s %dx%d duration=%dms bytes=%d host=%s", tc.name, verified.Mime, *verified.Width, *verified.Height, *verified.DurationMs, verified.Size, parsedHost)
		})
	}
}
