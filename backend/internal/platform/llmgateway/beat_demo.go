//go:build shootdemo

package llmgateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const BeatVersion = "beatapi-v9-1"
const BeatHost = "media.beatapi.io"
const beatPrice int64 = 85000

// A four-image grid is purchased once. Quote in microdollars so a partial
// moderation charge can be settled from credits_charged without rounding up.
func BeatPolicy(currency string) (ImagePolicy, error) {
	if currency != "USD" {
		return ImagePolicy{}, ErrCapability
	}
	schema, err := imageGenerationInputSchema(map[string]any{"type": "object", "additionalProperties": false, "properties": map[string]any{
		"aspect_ratio": map[string]any{"type": "string", "enum": []string{"2:3", "3:4", "4:5", "1:1", "3:2", "16:9", "9:16", "21:9"}},
		"quality":      map[string]any{"type": "string", "enum": []string{"hd", "standard"}},
		"ceiling":      map[string]any{"type": "integer", "enum": []int64{beatPrice}},
	}})
	if err != nil {
		return ImagePolicy{}, err
	}
	mode := GenerationPolicyMode{
		Definition: GenerationModeDefinition{Key: "image", Version: "1", Kind: GenerationImage, InputSchema: schema},
		Parameters: map[string]GenerationFactType{"aspect_ratio": {Type: "string"}, "quality": {Type: "string"}, "ceiling": {Type: "number", Unit: "count"}},
		Defaults:   map[string]json.RawMessage{"aspect_ratio": json.RawMessage(`"2:3"`), "quality": json.RawMessage(`"hd"`), "ceiling": json.RawMessage("85000")},
		Output:     GenerationOutputPolicy{Kind: GenerationImage, MinOutputs: 4, MaxOutputs: 4, MIMEs: []string{"image/png", "image/jpeg", "image/webp"}, MaxBytes: 96 << 20},
		Pricing:    []GenerationPriceComponent{{ID: "task", Estimate: GenerationValueRef{Source: "parameter", Field: "ceiling", Unit: "count"}, Usage: "charged_micros", Unit: "count", Divisor: 1, QuantityRound: "exact", Tiers: []GenerationPriceTier{{ID: "grid", Fallback: true, Rate: GenerationRatio{Numerator: 1, Denominator: 1}}}}},
	}
	for _, kind := range []GenerationKind{GenerationImage, GenerationText} {
		mode.Rules = append(mode.Rules, GenerationConstraint{ID: "no_" + string(kind), Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: kind, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage("0")}}})
	}
	def := GenerationPolicyDefinition{EngineVersion: GenerationPolicyEngineVersion, Version: "beat-v9-2026-12-2", Profile: GenerationProfileDefinition{ModelKey: "mj-v9", ModelRevision: "2026-12-27", Version: "1"}, DeploymentID: "beatapi-mj-v9", AdapterVersion: BeatVersion, Currency: currency, Modes: []GenerationPolicyMode{mode}}
	ceiling := beatPrice
	target := GenerationPolicyTarget{ModelKey: "mj-v9", ModelRevision: def.Profile.ModelRevision, DeploymentID: def.DeploymentID, AdapterVersion: BeatVersion, Modes: []string{"image"}, Usage: map[string]GenerationUsageDefinition{"charged_micros": {Unit: "count", UpperBound: &ceiling}}}
	raw, err := json.Marshal(def)
	if err != nil {
		return ImagePolicy{}, err
	}
	compiled, err := CompileGenerationPolicy(raw, target)
	if err != nil {
		return ImagePolicy{}, err
	}
	return ImagePolicy{Definition: compiled.Definition(), Target: target, Policy: compiled}, nil
}

type BeatImages struct {
	http *http.Client
	key  func() string
}

func NewBeatImages(client *http.Client, key func() string) *BeatImages {
	c := *client
	c.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	return &BeatImages{&c, key}
}

type beatReply struct {
	Data struct {
		ID     string `json:"id"`
		Status string `json:"status"`
		Usage  struct {
			Charged *float64 `json:"credits_charged"`
		} `json:"usage"`
		Output struct {
			Media []struct {
				URL  string `json:"url"`
				MIME string `json:"mime_type"`
			} `json:"media"`
		} `json:"output"`
	} `json:"data"`
}

var beatID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,160}$`)
var beatForbidden = regexp.MustCompile(`(?i)(https?:|www\.|--(ar|aspect|quality|q|v|version|cref|oref|sref|iw|video|repeat|r|profile|p)\b)`)

func (a *BeatImages) request(ctx context.Context, method, path, op string, body []byte) (beatReply, int, error) {
	var reply beatReply
	key := a.key()
	if key == "" {
		return reply, 0, ErrNotDispatched
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://api.beatapi.io"+path, bytes.NewReader(body))
	if err != nil {
		return reply, 0, ErrNotDispatched
	}
	req.Header.Set("Authorization", "Bearer "+key)
	if op != "" {
		req.Header.Set("Idempotency-Key", op)
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := a.http.Do(req)
	if err != nil {
		return reply, 0, fmt.Errorf("%w: BeatAPI response unavailable", ErrProtocol)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&reply) != nil || !beatID.MatchString(reply.Data.ID) {
			return reply, resp.StatusCode, ErrProtocol
		}
	}
	return reply, resp.StatusCode, nil
}
func beatBody(input GenerationInput) ([]byte, error) {
	var p struct {
		Aspect  string `json:"aspect_ratio"`
		Quality string `json:"quality"`
	}
	text := strings.TrimSpace(input.Prompt)
	if json.Unmarshal(input.Parameters, &p) != nil || p.Aspect == "" || (p.Quality != "hd" && p.Quality != "standard") || len(input.References) > 0 || text == "" || utf8.RuneCountInString(text) > 2048 || utf8.RuneCountInString(strings.Split(text, "--")[0]) > 1024 || beatForbidden.MatchString(text) {
		return nil, ErrCapability
	}
	return json.Marshal(map[string]string{"model": "mj-v9", "quality": p.Quality, "aspect_ratio": p.Aspect, "prompt": text})
}
func (a *BeatImages) Submit(ctx context.Context, call GenerationCall) (GenerationEvent, error) {
	r := call.Prepared.Generation().Snapshot().Request
	if call.AttemptID == "" || r.ModelKey != "mj-v9" || call.Prepared.PolicyDefinition().AdapterVersion != BeatVersion {
		return GenerationEvent{}, ErrNotDispatched
	}
	raw, err := beatBody(r.Input)
	if err != nil {
		return GenerationEvent{}, fmt.Errorf("%w: invalid text or ratio", ErrNotDispatched)
	}
	reply, status, err := a.request(ctx, http.MethodPost, "/v1/images/tasks", call.AttemptID, raw)
	if err != nil {
		return GenerationEvent{}, err
	}
	if code := map[int]string{400: "invalid_parameter", 401: "credential_refused", 403: "credential_refused", 402: "insufficient_balance", 422: "invalid_parameter", 429: "rate_limited"}[status]; code != "" {
		return GenerationEvent{EventKey: "submit", Observation: GenerationObservation{State: GenerationRejected, ErrorCode: code}, Diagnostic: fmt.Sprintf("http_status=%d", status)}, nil
	}
	if status != 201 {
		return GenerationEvent{}, ErrProtocol
	}
	return GenerationEvent{EventKey: "submit", Observation: GenerationObservation{State: GenerationAccepted, TaskID: reply.Data.ID}}, nil
}
func (a *BeatImages) Cancel(ctx context.Context, c GenerationCall) (GenerationEvent, error) {
	return a.Observe(ctx, c)
}
func (a *BeatImages) Observe(ctx context.Context, c GenerationCall) (GenerationEvent, error) {
	if !beatID.MatchString(c.TaskID) {
		return GenerationEvent{}, ErrProtocol
	}
	r, status, err := a.request(ctx, http.MethodGet, "/v1/tasks/"+c.TaskID, "", nil)
	if err != nil || status != 200 || r.Data.ID != c.TaskID {
		return GenerationEvent{}, ErrProtocol
	}
	return beatEvent(r)
}
func beatEvent(r beatReply) (GenerationEvent, error) {
	d := r.Data
	e := GenerationEvent{EventKey: d.Status, Observation: GenerationObservation{TaskID: d.ID}}
	if d.Status == "queued" || d.Status == "processing" || d.Status == "running" {
		e.Observation.State = GenerationRunning
		return e, nil
	}
	if d.Usage.Charged == nil || *d.Usage.Charged < 0 {
		return GenerationEvent{}, ErrProtocol
	}
	e.Usage = map[string]int64{"charged_micros": int64(math.Round(*d.Usage.Charged * 1e6))}
	if d.Status == "failed" {
		e.Observation.State = GenerationFailed
		e.Observation.ErrorCode = "provider_failed"
		return e, nil
	}
	if d.Status != "succeeded" || len(d.Output.Media) != 4 {
		return GenerationEvent{}, ErrProtocol
	}
	e.Observation.State = GenerationCompleted
	e.RefreshableMedia = true
	for i, m := range d.Output.Media {
		u, err := url.Parse(m.URL)
		if err != nil || u.Scheme != "https" || (u.Host != BeatHost && (u.Host != "api.beatapi.io" || !strings.HasPrefix(u.Path, "/v1/tasks/"+d.ID+"/artifacts/"))) || u.User != nil || u.Fragment != "" {
			return GenerationEvent{}, ErrProtocol
		}
		e.Observation.Outputs = append(e.Observation.Outputs, GenerationOutput{ID: fmt.Sprintf("image-%d", i), Index: i, Kind: GenerationImage, Media: &GeneratedMedia{MIME: m.MIME, ByteSize: 24 << 20, SizeIsLimit: true, FetchURL: m.URL, ExpiresAt: time.Now().Add(6 * time.Hour)}})
	}
	return e, nil
}
