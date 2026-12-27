//go:build shootdemo

package llmgateway

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

type beatTransport func(*http.Request) (*http.Response, error)

func (b beatTransport) RoundTrip(r *http.Request) (*http.Response, error) { return b(r) }
func TestBeatDemo(t *testing.T) {
	policy, err := BeatPolicy("USD")
	if err != nil {
		t.Fatal(err)
	}
	req := GenerationRequest{Version: GenerationContractVersion, Kind: GenerationImage, ModelKey: "mj-v9", Mode: "image", Input: GenerationInput{Prompt: "Photo", Parameters: json.RawMessage(`{"aspect_ratio":"21:9"}`)}}
	res, err := policy.Policy.Prepare(req, GenerationFacts{})
	if err != nil {
		t.Fatal(err)
	}
	q := res.Prepared.Quote()
	if q.EstimateMicros != 85000 {
		t.Fatal(q, res.Issues)
	}
	status := 201
	mode := "queued"
	seen := map[string]string{}
	n := 4
	a := NewBeatImages(&http.Client{Transport: beatTransport(func(r *http.Request) (*http.Response, error) {
		if r.Method == "POST" {
			id := r.Header.Get("Idempotency-Key")
			raw, _ := io.ReadAll(r.Body)
			if id == "" || (seen[id] != "" && seen[id] != string(raw)) || !strings.Contains(string(raw), `"quality":"hd"`) {
				t.Fatal(id)
			}
			seen[id] = string(raw)
		}
		if mode == "timeout" {
			return nil, errors.New("timeout")
		}
		var parts []string
		for i := 0; i < n; i++ {
			parts = append(parts, fmt.Sprintf(`{"mime_type":"image/png","url":"https://media.beatapi.io/%d"}`, i))
		}
		response := fmt.Sprintf(`{"data":{"id":"task_demo","status":"%s","usage":{"credits_charged":0.085},"output":{"media":[%s]}}}`, mode, strings.Join(parts, ","))
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(response))}, nil
	})}, func() string { return "test" })
	c := GenerationCall{Prepared: res.Prepared, TaskID: "task_demo"}
	for i := range 3 {
		c.AttemptID = fmt.Sprint(i)
		status = 201
		for range 2 {
			if e, err := a.Submit(t.Context(), c); err != nil || e.Observation.State != GenerationAccepted {
				t.Fatal(err, e)
			}
		}
		status = 200
		mode = "timeout"
		if _, err := a.Observe(t.Context(), c); err == nil {
			t.Fatal("timeout")
		}
		mode = "succeeded"
		e, err := a.Observe(t.Context(), c)
		if err != nil || e.Observation.Validate(res.Prepared.Generation()) != nil || len(e.Observation.Outputs) != 4 || e.Usage["charged_micros"] != 85000 {
			t.Fatal(err, e)
		}
	}
	if len(seen) != 3 {
		t.Fatal(seen)
	}
	n = 3
	if _, err := a.Observe(t.Context(), c); err == nil {
		t.Fatal("missing")
	}
	mode = "failed"
	if e, err := a.Observe(t.Context(), c); err != nil || e.Observation.State != GenerationFailed {
		t.Fatal(e)
	}
	for code, why := range map[int]string{403: "credential_refused", 402: "insufficient_balance", 429: "rate_limited"} {
		status = code
		if e, err := a.Submit(t.Context(), c); err != nil || e.Observation.ErrorCode != why {
			t.Fatal(err, e)
		}
	}
	for _, v := range []string{"test --ar 1:1", "--sref 42", "https://x", "--repeat 6", "--quality 2"} {
		in := res.Prepared.Generation().Snapshot().Request.Input
		in.Prompt = v
		if _, err = beatBody(in); err == nil {
			t.Fatal(v)
		}
	}
}
