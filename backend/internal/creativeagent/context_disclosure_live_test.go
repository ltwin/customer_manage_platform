package creativeagent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Opt-in only. One transport per arm. Count attempts at the network boundary,
// including any with ambiguous acceptance, even if the gateway cannot settle.
type disclosureTrialTransport struct {
	base    http.RoundTripper
	sent    atomic.Int32
	limited atomic.Bool
	observe func([]byte, int32)
	preview []byte
	limit   int32
	trace   *disclosureTrace
	editor  *trialEditor
}

func (g *disclosureTrialTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Method != http.MethodPost || r.URL.String() != "https://api.kbsfdxc.net/backend-api/codex/responses" || r.GetBody == nil {
		return nil, errors.New("outside disclosure trial route")
	}
	reader, err := r.GetBody()
	if err != nil {
		return nil, err
	}
	raw, err := io.ReadAll(reader)
	_ = reader.Close()
	if err != nil {
		return nil, err
	}
	images := bytes.Count(raw, g.preview)
	reviews, previous, crops := 0, 0, 0
	if e := g.editor; e != nil {
		if e.stopped != nil || !e.browser {
			return nil, errors.New("unverified trial renderer")
		}
		if prev := e.previous; prev != nil && prev.x == e.x && prev.browser && prev.stopped == nil && len(prev.url) > 0 {
			previous = bytes.Count(raw, prev.url)
		}
		if len(e.url) > 0 {
			reviews = bytes.Count(raw, e.url)
		}
		seen := make(map[string]bool)
		for _, png := range e.crops {
			url := "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
			if !seen[url] && url != string(g.preview) && url != string(e.url) && (e.previous == nil || url != string(e.previous.url)) {
				seen[url] = true
				crops += bytes.Count(raw, []byte(url))
			}
		}
	}
	if stringArgument(string(raw), "model") != liveImageModel || bytes.Count(raw, []byte("data:image/")) != images+reviews+previous+crops {
		return nil, errors.New("unexpected model or media")
	}
	if n := g.sent.Load(); n >= g.limit || !g.sent.CompareAndSwap(n, n+1) {
		return nil, errors.New("disclosure trial request cap")
	}
	if previous > 0 {
		g.editor.previousSent = true
	}
	if reviews > 0 {
		g.editor.sent = true
	}
	if g.observe != nil {
		g.observe(raw, g.sent.Load())
	}
	if g.trace != nil {
		g.trace.outbound(raw, g.sent.Load(), images, reviews+previous)
		if crops > 0 {
			g.trace.record(map[string]any{"event": "crop_delivery", "request": g.sent.Load(), "count": crops})
		}
	}
	return g.base.RoundTrip(r)
}

type disclosureMeter struct {
	*llmgateway.OpenAIResponses
	t     *testing.T
	guard *disclosureTrialTransport
}

func (m disclosureMeter) Invoke(ctx context.Context, request llmgateway.ProviderRequest) (llmgateway.Result, error) {
	start := time.Now()
	if m.guard.sent.Load() >= m.guard.limit {
		m.guard.limited.Store(true)
		m.guard.trace.record(map[string]any{"event": "local_limit", "sent": m.guard.sent.Load()})
		return llmgateway.Result{}, errors.New("local trial cap reached before network")
	}
	result, err := m.OpenAIResponses.Invoke(ctx, request)
	m.guard.trace.response(int(m.guard.sent.Load()), request, result, time.Since(start))
	value := func(n *int64) int64 {
		if n == nil {
			return -1
		}
		return *n
	}
	m.t.Logf("model elapsed=%v input=%d cached=%d output=%d calls=%d", time.Since(start), value(result.Usage.InputTotalTokens), value(result.Usage.InputCachedTokens), value(result.Usage.OutputTokens), len(result.ToolCalls))
	return result, err
}

func newDisclosureTrial(t *testing.T, x *syntheticImage, full, live bool, limit int32, trace *disclosureTrace) *disclosureTrialTransport {
	t.Helper()
	credential := func(k string) (string, bool) {
		if k != "KRILL_AI_API_KEY" {
			return "", false
		}
		if !live {
			return "isolated-rehearsal", true
		}
		return os.LookupEnv(k)
	}
	defaults, err := llmgateway.DefaultCatalog(credential)
	checkLive(t, err)
	model, err := defaults.Model(liveImageModel)
	checkLive(t, err)
	if model.VendorKey != "krill-ai" || model.Provider != llmgateway.ProviderOpenAIResponses || model.RequestModelID != liveImageModel {
		t.Fatal("trial route changed")
	}
	catalog, err := llmgateway.NewCatalog(defaults.Version(), model.Price.Currency, []llmgateway.ModelConfig{model})
	checkLive(t, err)
	client := llmgateway.NewHTTPClient(120 * time.Second)
	guard := &disclosureTrialTransport{base: client.Transport, limit: limit, trace: trace, preview: []byte("data:image/png;base64," + base64.StdEncoding.EncodeToString(x.preview))}
	client.Transport = guard
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	if !live {
		guard.base = trialDryRun{t: t}
	}
	vendors := map[llmgateway.ProviderKey]llmgateway.Provider{model.Provider: disclosureMeter{llmgateway.NewOpenAIResponses(client), t, guard}}
	gw, err := llmgateway.New(llmgateway.Config{Catalog: catalog, Credential: credential, Providers: vendors, ChatRetry: false, DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 5_000_000}})
	checkLive(t, err)
	x.service, err = NewService(gw, catalog, x.skills)
	checkLive(t, err)
	x.service.testFullToolSet = full
	x.service.SetImageReader(disclosurePreview{x})
	x.queue()
	x.accountConsent(x.alice, false)
	return guard
}

type disclosurePreview struct{ *syntheticImage }

func (p disclosurePreview) AgentImage(ctx context.Context, scope store.AccountScope, id string, n int64) (*llmgateway.ImageInput, error) {
	image, err := p.syntheticImage.AgentImage(ctx, scope, id, n)
	if err == nil {
		image.PixelWidth, image.PixelHeight = 512, 512
	}
	return image, err
}

func trialLayers(t *testing.T, x *syntheticImage) []img.Layer {
	t.Helper()
	var d img.DocumentState
	checkLive(t, x.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		cur, err := creativedocument.ReadCurrentInTx(t.Context(), tx, x.doc, img.TypeKey)
		if err != nil {
			return err
		}
		return json.Unmarshal(cur.Content.Payload.LayeredImage, &d)
	}))
	return d.Layers
}

type trialDryRun struct{ t *testing.T }

func (d trialDryRun) RoundTrip(_ *http.Request) (*http.Response, error) {
	d.t.Log("offline: reached guarded transport")
	return nil, errors.New("offline trial")
}

// Requires fresh external-call approval for every invocation. No files,
// images or instructions are supplied from the user's workspace.
func TestDisclosureImageTrial(t *testing.T) {
	mode := os.Getenv("P1B_DISCLOSURE_TRIAL")
	arms, limit := []bool{true, false}, int32(3)
	dir := os.Getenv("P1B_DISCLOSURE_OUT")
	switch mode {
	case "krill-p1d-handoff":
		limit = 5
	case "krill-a8-repro":
		arms = []bool{false}
	case "krill-a8-verify", "krill-a8-review":
		arms, limit = []bool{false}, 5
	case "offline", "krill-a8":
	default:
		t.Skip("explicit disclosure trial only")
	}
	if dir == "" {
		if mode != "offline" {
			t.Fatal("provide a private P1B_DISCLOSURE_OUT for the synthetic tool trace")
		}
		dir = t.TempDir()
	}
	if mode == "krill-p1d-handoff" {
		checkLive(t, os.Mkdir(filepath.Join(dir, "started"), 0700))
	}
	for _, full := range arms {
		t.Run(fmt.Sprintf("full=%t", full), func(t *testing.T) {
			runDisclosureTrial(t, disclosureCase{mode: mode, dir: dir, full: full, limit: limit, live: mode != "offline", review: mode == "krill-a8-review" || mode == "krill-p1d-handoff"})
		})
	}
}

func runDisclosureTrial(t *testing.T, tc disclosureCase) {
	mode, dir, full, limit := tc.mode, tc.dir, tc.full, tc.limit
	ctx := t.Context()
	x, c := newSyntheticImage(t, t.TempDir())
	revision := 4
	if tc.canvas != "" {
		tc.setBlindBackground(t, x)
		revision++
	}
	before := trialLayers(t, x)
	input := imageHintPayload(c, x.doc)
	hint := input["image_context"].(map[string]any)
	hint["revision"] = fmt.Sprint(revision)
	selection := "none"
	if !tc.note {
		selection = "limited"
		hint["selection_input_id"] = x.region(t, "background", "4")
	}
	x.preview = x.savePNG(t, "synthetic", x.pixels, img.Bounds{Width: 512, Height: 512})
	id := x.mediaRevision(x.alice, "image", "image/png")
	checkLive(t, x.alice.Insert(ctx, "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, x.doc, revision, id))
	trace := openDisclosureTrace(t, dir)
	guard := newDisclosureTrial(t, x, full, tc.live, limit, trace)
	x.service.testFirstHandoff = mode == "krill-p1d-handoff"
	if tc.pair > 0 {
		tc.prepare(t, x, guard)
	}
	if tc.review {
		guard.editor = attachTrialEditor(x, id, before[0], trace, true)
	}
	input["model_key"] = liveImageModel
	prompt := "请先查看当前图像文档的预览和图层，再根据画面决定调整幅度。" + imageTrials["A8"]
	if tc.note {
		prompt = canvasNotePrompt
		if tc.canvas != "" {
			prompt = blindNotePrompt
		}
	}
	input["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: prompt}}}
	rec, err := x.service.CreateRun(ctx, x.alice, command(t, input))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	start := time.Now()
	trace.started = start
	trace.record(map[string]any{"event": "start", "mode": mode, "full": full, "prompt": prompt, "document_id": x.doc, "revision": revision, "canvas_policy": tc.canvas, "selection": selection, "max_requests": limit, "order": tc.pair})
	defer func() {
		t.Logf("guarded transport attempts=%d elapsed=%v", guard.sent.Load(), time.Since(start))
		trace.record(map[string]any{"event": "end", "attempts": guard.sent.Load()})
	}()
	defer trace.journal(x, run.ID)
	err = x.work(x.alice, run.ID)
	trace.record(map[string]any{"event": "worker_return", "elapsed_ms": time.Since(start).Milliseconds()})
	checkLive(t, err)
	done, err := x.service.ReadRun(ctx, x.alice, run.ID)
	checkLive(t, err)
	after := trialLayers(t, x)
	if x.service.testFirstHandoff {
		trace.handoffStats(x, run.ID)
	}
	if tc.note {
		trace.checkNote(x, done, before, after, tc, revision)
		return
	}
	valid := trace.outcome(x, done, before, after)
	t.Logf("run=%s error=%s", done.State, done.ErrorCode)
	rows, err := x.db.Query(`SELECT COALESCE(tool_key,kind),state,coalesce(input_text_bytes,0),coalesce(input_image_count,0),coalesce(input_tokens,0),coalesce(context_composition->'bytes'->>'tools','0'),coalesce(error_code,'') FROM creative_agent_steps WHERE account_id=$1 AND run_id=$2 ORDER BY ordinal`, x.alice.AccountID(), run.ID)
	checkLive(t, err)
	defer func() { _ = rows.Close() }()
	sawImage := false
	var routes string
	checkLive(t, x.db.QueryRow("SELECT coalesce(string_agg(state||'/'||COALESCE(failure_class,'')||'/'||COALESCE(failure_http_status,0)::text,',' ORDER BY created_at),'') FROM llm_requests WHERE account_id=$1 AND caller_group_id=$2", x.alice.AccountID(), run.ID).Scan(&routes))
	t.Log("gateway outcomes", routes)
	for rows.Next() {
		var name, state, tools, code string
		var n, images, tokens int
		checkLive(t, rows.Scan(&name, &state, &n, &images, &tokens, &tools, &code))
		t.Logf("step=%s state=%s text_bytes=%d images=%d input_tokens=%d tool_bytes=%s code=%s", name, state, n, images, tokens, tools, code)
		if state == "succeeded" && images > 0 {
			sawImage = true
		}
	}
	checkLive(t, rows.Err())
	checkLive(t, rows.Close())
	if mode == "offline" {
		if guard.sent.Load() != 1 || !reflect.DeepEqual(before, after) {
			t.Fatal("rehearsal failed")
		}
		return
	}
	if len(after) > 1 {
		a, _ := json.Marshal(after[1].Adjustment)
		t.Logf("adjustment=%s", strings.TrimSpace(string(a)))
	}
	if guard.editor != nil && !guard.editor.sent {
		t.Error("missing rendered composite at transport")
	}
	if !valid || !sawImage {
		t.Error("incomplete trial or missing evidence")
	}
	if len(after) != 2 {
		t.Error("expected exactly one new layer")
	} else {
		x.verifyTrial(t, "A8", run.ID)
	}
}

const limitedAdjustmentExample = `[{"op":"add_layers","layers":[{"kind":"adjustment","name":"提亮","adjustment":{"type":"brightness_contrast","settings":{"brightness":10}}}]}]`

func TestPressureLimitedAdjustment(t *testing.T) {
	for _, search := range []bool{false, true} {
		t.Run(fmt.Sprint(search), func(t *testing.T) {
			x, c := newSyntheticImage(t, t.TempDir())
			before := trialLayers(t, x)
			x.preview = x.savePNG(t, "synthetic", x.pixels, img.Bounds{Width: 512, Height: 512})
			id := x.mediaRevision(x.alice, "image", "image/png")
			checkLive(t, x.alice.Insert(t.Context(), "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, x.doc, 4, id))
			x.service.SetImageReader(disclosurePreview{x})
			var editor *trialEditor
			if !search {
				editor = attachTrialEditor(x, id, before[0], openDisclosureTrace(t, t.TempDir()), os.Getenv("P1B_DISCLOSURE_TRIAL") == "review-offline")
			}
			input := imageHintPayload(c, x.doc)
			hint := input["image_context"].(map[string]any)
			hint["revision"] = "4"
			hint["selection_input_id"] = x.region(t, "background", "4")
			input["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: imageTrials["A8"]}}}
			s := &script{}
			if search {
				s.turns = append(s.turns, imageTurn(call("find", 0, searchSkillsTool, `{"query":"局部调整"}`)))
			}
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc, "include_preview": true, "layer_ids": []string{imageHintLayer}})
			s.turns = append(s.turns, imageTurn(read), func(r llmgateway.ProviderRequest) llmgateway.Result {
				text := requestText(r)
				if !strings.Contains(text, "无需先搜索方法") || !strings.Contains(text, localAdjustmentHint) || strings.Contains(text, limitedAdjustmentExample) || !slices.Contains(materialImages(r), id) || !strings.Contains(toolResult(r, 0), "locked_pixels") {
					t.Error("required guidance, image or layer read missing")
					return scriptedResult(r)
				}
				rev := stringArgument(toolResult(r, 0), "revision")
				return scriptedResult(r, sceneCall("adjust", editImageDocTool, map[string]any{"document_id": x.doc, "based_on_revision": rev, "operations": json.RawMessage(limitedAdjustmentExample)}))
			})
			declaredTurns(t, s)
			x.vendor.script = s.answer
			rec, err := x.service.CreateRun(t.Context(), x.alice, command(t, input))
			checkLive(t, err)
			var run Run
			checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
			done := x.resume(run.ID)
			after := trialLayers(t, x)
			if done.State != RunSucceeded || len(s.seen) != len(s.turns)+1 || len(after) != 2 || !reflect.DeepEqual(before[0], after[0]) {
				openDisclosureTrace(t, t.TempDir()).journal(x, run.ID)
				t.Fatal(done.State, done.ErrorCode, len(s.seen), len(after))
			}
			x.verifyTrial(t, "A8", run.ID)
			last := s.request(len(s.seen))
			if editor != nil {
				if !slices.Contains(materialImages(last), editor.before) || !slices.Contains(materialImages(last), editor.after) || !strings.Contains(requestText(last), "附件顺序不代表首次送达时间") || strings.Contains(requestText(last), "改动已保存，画面待核对") {
					t.Errorf("ready composite not delivered: images=%v, wanted=%s", materialImages(last), editor.after)
				}
				if editor.browser && (len(editor.url) == 0 || bytes.Equal(editor.rendered, x.preview)) {
					t.Error("missing Chrome readback")
				}
			} else if !strings.Contains(requestText(last), "画面待核对") || !strings.Contains(requestText(last), "无需搜索") {
				t.Error("missing fallback for stale preview without an inspector")
			}
			if x.count("creative_image_agent_reads", "account_id=$1 AND run_id=$2", x.alice.AccountID(), run.ID) != 1 {
				t.Fatal("review granted an extra read")
			}
		})
	}
}

// Exercise both spending limits without credentials or network access.
func TestDisclosureTransportLimits(t *testing.T) {
	const endpoint = "https://api.kbsfdxc.net/backend-api/codex/responses"
	const known = "data:image/png;base64,QUJD"
	for _, cap := range []int32{3, 5, 6} {
		guard := &disclosureTrialTransport{base: trialDryRun{t: t}, limit: cap, preview: []byte(known)}
		attempt := func(url, model, preview string) {
			b, _ := json.Marshal(map[string]string{"model": model, "image_url": preview})
			r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url, bytes.NewReader(b))
			checkLive(t, err)
			_, err = guard.RoundTrip(r)
			if err == nil {
				t.Fatal("unexpected outbound request")
			}
		}
		attempt(endpoint, "other", known)
		attempt(endpoint+"/other", liveImageModel, known)
		attempt(endpoint, liveImageModel, "data:image/png;base64,REVG")
		if guard.sent.Load() != 0 {
			t.Fatal("foreign target counted")
		}
		const composite = "data:image/png;base64,REVG"
		guard.editor = &trialEditor{browser: true, url: []byte(composite)}
		attempt(endpoint, liveImageModel, "data:image/png;base64,V1hZ")
		if guard.sent.Load() != 0 || guard.editor.sent {
			t.Fatal("unexpected image allowed")
		}
		attempt(endpoint, liveImageModel, composite)
		if !guard.editor.sent || guard.sent.Load() != 1 {
			t.Fatal("verified composite was not counted")
		}
		for range cap {
			attempt(endpoint, liveImageModel, known)
		}
		if n := guard.sent.Load(); n != cap {
			t.Fatal("trial cap", cap, n)
		}
	}
}
