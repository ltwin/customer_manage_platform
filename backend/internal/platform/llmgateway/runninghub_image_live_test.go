package llmgateway_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"image/png"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

type runningHubLiveReference struct{ data []byte }

func (r runningHubLiveReference) OpenGenerationReference(context.Context, gw.GenerationReference) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(r.data)), nil
}

func (runningHubLiveReference) ResolveGenerationMedia(_ context.Context, ref gw.GenerationReference) (gw.GenerationMediaMetadata, error) {
	return gw.GenerationMediaMetadata{RevisionID: ref.RevisionID, Digest: ref.Digest, ExtractorVersion: "test", Kind: ref.Kind, MIME: ref.MIME, ByteSize: ref.ByteSize}, nil
}

// TestLiveRunningHubGPTImage26 仅显式设置 RUNNINGHUB_IMAGE_LIVE=1 时消费真实额度；
// 覆盖 2.6 官方稳定渠道（official-token）的文生图与参考图编辑、质量参数及受控取件。
func TestLiveRunningHubGPTImage26(t *testing.T) {
	if os.Getenv("RUNNINGHUB_IMAGE_LIVE") != "1" {
		t.Skip("set RUNNINGHUB_IMAGE_LIVE=1 to enable paid RunningHub image checks")
	}
	key := strings.TrimSpace(os.Getenv("RUNNINGHUB_API_KEY"))
	if key == "" {
		t.Fatal("RUNNINGHUB_API_KEY required")
	}
	a, err := gw.NewRunningHubImages(gw.NewHTTPClient(2*time.Minute), "https://www.runninghub.ai", func() (string, bool) { return key, true })
	if err != nil {
		t.Fatal(err)
	}
	parameters := os.Getenv("RUNNINGHUB_IMAGE_LIVE_PARAMETERS")
	if parameters == "" {
		parameters = `{"aspect_ratio":"1:1","resolution":"1K","quality":"low","background":"transparent"}`
	}
	models := []string{"gpt-image-2.6-sunburst", "gpt-image-2.6-flare"}
	if os.Getenv("RUNNINGHUB_IMAGE_LIVE_INCLUDE_25") == "1" {
		models = append(models, "gpt-image-2.5-sunburst", "gpt-image-2.5-flare")
	}
	var previous []byte
	for i, model := range models {
		t.Run(model, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Minute)
			defer cancel()
			p := runningHubPolicy(t, model)
			prompt := "A small blue geometric cube centered on a clean background."
			var refsList []gw.GenerationReference
			useRef := i%2 == 1 && len(previous) > 0
			if useRef {
				sum := sha256.Sum256(previous)
				refsList = []gw.GenerationReference{{Role: "reference", RevisionID: "live_reference", Kind: gw.GenerationImage, MIME: "image/png", ByteSize: int64(len(previous)), Digest: hex.EncodeToString(sum[:])}}
				prompt = "Change the blue geometric cube to emerald green, keeping the exact composition."
			}
			r := gw.GenerationRequest{
				Version:  gw.GenerationContractVersion,
				ModelKey: model,
				Kind:     gw.GenerationImage,
				Mode:     "image",
				Input:    gw.GenerationInput{Prompt: prompt, References: refsList, Parameters: json.RawMessage(parameters)},
			}
			refs := runningHubLiveReference{data: previous}
			facts, err := gw.ReadGenerationFacts(ctx, r, refs)
			if err != nil {
				t.Fatal(err)
			}
			prepared, err := p.Policy.Prepare(r, facts)
			if err != nil || prepared.Verdict != gw.GenerationAllow {
				t.Fatalf("prepare: %+v %v", prepared, err)
			}
			call := gw.GenerationCall{Prepared: prepared.Prepared, References: refs}
			event, err := a.Submit(ctx, call)
			if err != nil {
				t.Fatal(err)
			}
			if event.Observation.State != gw.GenerationRunning && event.Observation.State != gw.GenerationCompleted {
				t.Fatalf("submit state=%s error=%s diag=%s", event.Observation.State, event.Observation.ErrorCode, event.Diagnostic)
			}
			call.TaskID = event.Observation.TaskID
			for event.Observation.State == gw.GenerationRunning {
				select {
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				case <-time.After(5 * time.Second):
				}
				event, err = a.Observe(ctx, call)
				if err != nil {
					t.Fatal(err)
				}
			}
			if event.Observation.State != gw.GenerationCompleted {
				t.Fatalf("terminal state=%s error=%s diag=%s", event.Observation.State, event.Observation.ErrorCode, event.Diagnostic)
			}
			if err := event.Observation.Validate(prepared.Prepared.Generation()); err != nil {
				t.Fatal(err)
			}
			out := event.Observation.Outputs[0]
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, out.Media.FetchURL, nil)
			if err != nil {
				t.Fatal(err)
			}
			resp, err := gw.NewHTTPClient(2 * time.Minute).Do(req)
			if err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(io.LimitReader(resp.Body, out.Media.ByteSize+1))
			_ = resp.Body.Close()
			if err != nil || resp.StatusCode != http.StatusOK {
				t.Fatalf("download status=%d err=%v", resp.StatusCode, err)
			}
			cfg, err := png.DecodeConfig(bytes.NewReader(data))
			if err != nil || int64(len(data)) > out.Media.ByteSize {
				t.Fatalf("invalid PNG (%d bytes): %v", len(data), err)
			}
			t.Logf("completed %s: %dx%d PNG, %d bytes, references=%d, host=%s", model, cfg.Width, cfg.Height, len(data), len(refsList), req.URL.Host)
			previous = data
		})
	}
}
