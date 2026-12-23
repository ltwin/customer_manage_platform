package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestContinuityAccounting(t *testing.T) {
	w := requestWindow{}
	r := llmgateway.ChatRequest{ModelKey: "test", Messages: []llmgateway.Message{
		{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "private user text"}}},
		{Role: llmgateway.RoleTool, ToolCallID: "private id", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{Digest: "private", ByteSize: 17}}}},
	}}
	w.remember(r)
	r.Messages = append(r.Messages, llmgateway.Message{Role: llmgateway.RoleAssistant, Reasoning: "private"})
	if s := w.compare(r, 0); s.Incremental || s.Change != "append" {
		t.Fatal(s)
	}
	w.input = 250
	s := w.compare(r, 0)
	if !s.Incremental || s.Estimate != 250+tokenRatio(defaultTokensPerByte).tokens(16+7) || s.Reasoning != 7 || s.Reserve != llmgateway.EstimateInputTokens(r) {
		t.Fatal(s)
	}
	w.output = 14
	if measured := w.compare(r, 0); measured.Estimate != 264 {
		t.Fatal("charged the previous completion twice", measured)
	}
	raw, _ := json.Marshal(s)
	if strings.Contains(string(raw), "private") {
		t.Fatal("diagnostic contains content")
	}
	r.Tools = []llmgateway.ToolDefinition{{Name: "new"}}
	if s = w.compare(r, 0); !s.Definitions || s.Incremental {
		t.Fatal(s)
	}
	r.Tools = nil
	r.ModelKey = "other"
	if w.compare(r, 0).Incremental {
		t.Fatal("different model")
	}
	r.Messages[1].Blocks = nil
	if s = w.compare(r, 0); s.Change != "tool_result" || s.First != 2 {
		t.Fatal(s)
	}
}

func TestContinuityHints(t *testing.T) {
	h := runtimeHandler{}
	for _, tc := range []struct{ query, hint string }{
		{`{"names":["edit_image_doc"],"domain":"image"}`, "删除 domain"},
		{`{"names":["read_canvas","read_canvas"]}`, "重复"},
	} {
		_, err := parseToolQuery(tc.query)
		if err == nil || !strings.Contains(err.Error(), tc.hint) {
			t.Fatal(err)
		}
	}
	if _, err := h.readRunResult(t.Context(), `{"item_id":"ccrv_wrong","offset":0,"limit":42}`); err == nil || !strings.Contains(err.Error(), "ccci_") {
		t.Fatal(err)
	}
	m := []*schema.Message{schema.AssistantMessage("", []schema.ToolCall{{ID: "first", Function: schema.FunctionCall{Name: searchToolsTool, Arguments: `{"names":["export_shots"]}`}}}), schema.ToolMessage(`{"matches":[{"name":"export_shots"}]}`, "first"), schema.AssistantMessage("next", nil), schema.AssistantMessage("next", nil)}
	if !slices.Contains(h.candidates(h.toolPriorities(m)), exportShotsTool) {
		t.Fatal("discovered tool forgotten")
	}
}

func TestContinuityOriginalSlot(t *testing.T) {
	w := requestWindow{}
	note := llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Text: omissionLabel}, {Text: "data"}}}
	first := llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Text: "original"}}}
	r := llmgateway.ChatRequest{Messages: []llmgateway.Message{first, note}}
	w.remember(r)
	r.Messages = []llmgateway.Message{first, {Role: llmgateway.RoleAssistant}, note}
	w.pinOmission(r.Messages, 2)
	if w.compare(r, 0).Change != "append" {
		t.Fatal(r.Messages)
	}
	doc := func(id string) *schema.Message {
		return schema.ToolMessage(`{"document_id":"doc","preview_content_revision_id":"`+id+`","preview_revision":"1"}`, id)
	}
	m := []*schema.Message{doc("older"), doc("latest")}
	names := map[string]string{"older": readImageDocTool, "latest": readImageDocTool}
	prev := toolImageHistory{near: map[toolImageKey]bool{{"older", "older", "digest"}: true}}
	views := collectViews("run", m, names, nil, nil, prev)
	ready := map[int]preparedView{1: {image: &llmgateway.ImageInput{RevisionID: "latest", ByteSize: 1024}}}
	views.reuseOverview(m, ready, &llmgateway.ImageInput{RevisionID: "older", ByteSize: overviewBytes}, DefaultLimits())
	if len(views.order) != 1 {
		t.Fatal("older version displaced fresh overview")
	}
	views.reuseOverview(m, ready, &llmgateway.ImageInput{RevisionID: "older", ByteSize: 512}, DefaultLimits())
	if len(views.missing) != 0 || !slices.Equal(views.order, []int{1, 0}) || messageImageID(m[0]) != "older" {
		t.Fatal(views)
	}
}

// Real journal, document, selection, and edit. Only the model is scripted.
// An optional local Chrome renderer replaces the in-memory preview stand-in.
func TestContinuityLongRevision(t *testing.T) {
	for _, full := range []bool{false, true} {
		t.Run(fmt.Sprintf("full=%v", full), func(t *testing.T) {
			x, c := newSyntheticImage(t, t.TempDir())
			useModel(t, x.fixture, func(m *llmgateway.ModelConfig) {
				m.Capability.ImageInput = true
				m.ContextWindowTokens = 128000
				m.Capability.ContextTokens = 128000 + m.Capability.MaxOutputTokens
			})
			x.queue()
			x.service.testFullToolSet = full
			x.service.EnableImagePages()
			before := trialLayers(t, x)
			x.preview = x.savePNG(t, "synthetic", x.pixels, img.Bounds{Width: 512, Height: 512})
			id := x.mediaRevision(x.alice, "image", "image/png")
			checkLive(t, x.alice.Insert(t.Context(), "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, x.doc, 4, id))
			editor := attachTrialEditor(x, id, before[0], openDisclosureTrace(t, t.TempDir()), os.Getenv("P1B_DISCLOSURE_TRIAL") == "review-offline")
			input := imageHintPayload(c, x.doc)
			hint := input["image_context"].(map[string]any)
			hint["revision"] = "4"
			hint["selection_input_id"] = x.region(t, "background", "4")
			input["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: imageTrials["A8"]}}}
			s := &script{}
			turns := 55
			if os.Getenv("P1D_LONG_TOOLS") == "100" {
				turns = 100
			}
			for n := range turns {
				s.turns = append(s.turns, func(r llmgateway.ProviderRequest) llmgateway.Result {
					action := call("method", 0, searchSkillsTool, `{"query":"局部调整"}`)
					if n%3 == 0 {
						action = sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc, "include_preview": true, "layer_ids": []string{imageHintLayer}})
					}
					if n == turns-1 {
						action = sceneCall("adjust", editImageDocTool, map[string]any{"document_id": x.doc, "based_on_revision": "4", "operations": json.RawMessage(limitedAdjustmentExample)})
					}
					result := scriptedResult(r, action)
					// 407161 bytes through round 54, followed by another 16678.
					size := 7540
					if n == 53 {
						size++
					}
					if n == 54 {
						size = 16678
					}
					result.Reasoning = strings.Repeat("r", size)
					return result
				})
			}
			declaredTurns(t, s)
			x.vendor.script = s.answer
			rec, err := x.service.CreateRun(t.Context(), x.alice, command(t, input))
			checkLive(t, err)
			var run Run
			checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
			done := x.resume(run.ID)
			if done.State != RunSucceeded || len(s.seen) != turns+1 {
				t.Fatalf("%s %s after %d requests", done.State, done.ErrorCode, len(s.seen))
			}
			for j, r := range s.seen {
				requirePaired(t, r.Chat)
				for _, name := range []string{editImageDocTool, paintImageTool, readImageDocTool, recallViewsTool} {
					if !offered(r, name) {
						t.Fatalf("request %d lost %s", j+1, name)
					}
				}
				if !strings.Contains(requestText(r), imageTrials["A8"]) {
					t.Fatalf("instruction lost at %d", j)
				}
			}
			after := trialLayers(t, x)
			if len(after) != 2 || !reflect.DeepEqual(before[0], after[0]) || imageRevision(t, x.fixture, x.doc) != 5 {
				t.Fatal("original changed, edit missing or duplicate")
			}
			x.verifyTrial(t, "A8", run.ID)
			if !slices.Contains(materialImages(s.request(turns+1)), editor.after) || editor.browser && bytes.Equal(editor.rendered, x.preview) {
				t.Fatal("final preview missing")
			}
			if failures := x.count("creative_agent_steps", "account_id=$1 AND run_id=$2 AND kind='tool' AND state<>'succeeded'", x.alice.AccountID(), run.ID); failures > 0 {
				t.Fatal("failed tools", failures)
			}
			handoffs := x.count("creative_agent_steps", "account_id=$1 AND run_id=$2 AND context_composition->'continuity'->>'transition' IS NOT NULL", x.alice.AccountID(), run.ID)
			t.Logf("%d calls, %d handoffs, browser=%t", len(s.seen), handoffs, editor.browser)
			if handoffs < 1 || handoffs > turns/10 {
				t.Fatal("unexpected handoff count")
			}
		})
	}
}

func TestContinuityGuards(t *testing.T) {
	h := &runtimeHandler{service: &Service{limits: DefaultLimits()}, held: claim{Model: llmgateway.ModelConfig{ContextWindowTokens: 128000}}}
	h.window.messages = []string{"previous"}
	req := llmgateway.ChatRequest{Messages: []llmgateway.Message{{Role: llmgateway.RoleAssistant, Reasoning: strings.Repeat("r", 512001)}}}
	if failureCode(h.windowLimit(req, 1)) != "creative_turn_reserve_limit" || failureCode(h.windowLimit(llmgateway.ChatRequest{}, 1)) != "creative_turn_window_limit" || failureCode(errTurnMessages) != "creative_turn_message_limit" || failureCode(errModelRequestTooLarge) != "creative_model_request_too_large" {
		t.Fatal("wrong limit")
	}
	m := schema.AssistantMessage("", []schema.ToolCall{{ID: "a"}, {ID: "b"}})
	m.ReasoningContent = req.Messages[0].Reasoning
	src := []*schema.Message{schema.UserMessage("retain foreground"), m, schema.ToolMessage("done", "a")}
	if _, err := h.beginPromptWindow(t.Context(), copyForPrompt(src), nil, ""); err != errCheckpointJournal {
		t.Fatal("accepted partial batch", err)
	}
	src = append(src, schema.ToolMessage("confirmed", "b"), schema.UserMessage("keep my new edits"))
	next, err := h.beginPromptWindow(t.Context(), copyForPrompt(src), nil, "")
	if err != nil || len(next) != 6 || next[1].ReasoningContent != "" || m.ReasoningContent == "" || next[4].Content != src[4].Content || next[3].Content != "confirmed" || next[5].Content != handoffHint {
		t.Fatal("broken handoff", err)
	}
	again, err := h.beginPromptWindow(t.Context(), copyForPrompt(next), nil, "")
	if err != nil || len(again) != len(next) {
		t.Fatal("repeated handoff")
	}
}

func TestContinuityOldStrokeCheckpoint(t *testing.T) {
	f, _, _, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	model, _ := f.service.models.Model(testModelKey)
	h := &runtimeHandler{service: f.service, held: claim{Model: model}, preContinuity: true}
	prior, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.preContinuity = false
	info, err := (&imageDocumentTool{h, editImageDocTool}).Info(t.Context())
	if err != nil || !strings.Contains(info.Desc, "brush(id,face?,color?,points") || !strings.Contains(info.Desc, "erase/burn/dodge(id,face?,points") {
		t.Fatal("lost stroke guidance", err)
	}
	cp, err := newRunCheckpoint(h)
	if err != nil || prior == cp.registryDigest {
		t.Fatal("schema unchanged", err)
	}
	if err = cp.matchOlderRegistry(prior); err != nil || !h.preContinuity || h.preDiscovery {
		t.Fatal("lost prior registry", err)
	}
}

func TestContinuityEditCorrectionsReachModel(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	eraser := map[string]any{"op": "erase", "face": "image", "id": imageHintLayer, "settings": map[string]int{"opacity": 1}}
	missing := imageCall("path", doc, "2", eraser)
	delete(eraser, "settings")
	eraser["brush"] = map[string]int{"size": 10}
	brush := imageCall("wrong", doc, "2", eraser)
	missingOp := imageCall("op", doc, "2", imageRenameLayer("未提交"), map[string]any{"id": imageHintLayer})
	selection := sceneCall("selection", getImageSelectionTool, map[string]any{"document_id": doc, "based_on_revision": "2", "layer_id": imageHintLayer})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read), imageTurn(missing), imageTurn(brush), imageTurn(missingOp), imageTurn(selection),
		imageTurn(call("conflict", 0, searchToolsTool, `{"names":["edit_image_doc"],"domain":"image"}`)),
		imageTurn(call("wrong_id", 0, readResultTool, `{"item_id":"ccrv_wrong","offset":0,"limit":8192}`)),
		imageTurn(imageCall("fix", doc, "2", imageRenameLayer("只写这次"))),
	}}
	done := imageRun(t, f, c, doc, s)
	if len(s.seen) != 9 || done.State != RunSucceeded || imageRevision(t, f, doc) != 3 {
		t.Fatal(len(s.seen), done.State, done.ErrorCode)
	}
	for j, check := range [][2]string{{"operations[0].points", "samples"}, {"operations[0].brush", "settings"}, {"operations[1].op", "整批未写入"}, {"", "套索"}, {"names", "删除 domain"}, {"item_id", "ccci_"}} {
		result := lastTool(s.request(j + 3))
		if result["success"] != false || check[0] != "" && (result["effect"] != "none" || result["field"] != check[0]) || !strings.Contains(fmt.Sprint(result["message"]), check[1]) {
			t.Error(j, result)
		}
	}
}

// Neither the previous measurement nor the byte-only draft crosses the
// watermark. Only including the fresh tool answer reveals the pressure.
func TestContinuityFreshDelta(t *testing.T) {
	h := &runtimeHandler{service: &Service{limits: DefaultLimits()}, held: claim{Model: llmgateway.ModelConfig{ModelKey: "local", ContextWindowTokens: 128000}}}
	old := schema.AssistantMessage("finished", nil)
	msg := schema.AssistantMessage("", []schema.ToolCall{{ID: "tool"}})
	src := []*schema.Message{schema.UserMessage("keep"), old, msg, schema.ToolMessage(strings.Repeat("a", 90000), "tool")}
	for _, size := range []int{2048, 11000} {
		msg.ReasoningContent = strings.Repeat("r", size)
		old.ReasoningContent = strings.Repeat("s", size)
		wire := llmgateway.ChatRequest{ModelKey: "local", Messages: []llmgateway.Message{{Role: llmgateway.RoleUser}, {Role: llmgateway.RoleAssistant, Reasoning: old.ReasoningContent}}}
		h.window.remember(wire)
		h.window.input, h.window.output = 100000, 1000
		if n := h.projectedUse(src, nil); n < 131000 || n > 131020 {
			t.Fatal(n)
		}
		next, err := h.beginPromptWindow(t.Context(), src, nil, "")
		if err != nil || h.window.transition != "" || next[1].ReasoningContent == "" || hasWindowCue(next) {
			t.Fatal("draft counted private bytes as measured relief", err)
		}
		wire.Messages = append(wire.Messages, llmgateway.Message{Role: llmgateway.RoleAssistant, Reasoning: msg.ReasoningContent}, llmgateway.Message{Role: llmgateway.RoleTool, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: src[3].Content}}})
		stats := h.window.compare(wire, 0)
		if failureCode(checkMeasuredWindow(stats, 128000)) != "creative_turn_window_limit" {
			t.Fatal("over-window dispatch", stats)
		}
		// The bound result can differ from the draft, e.g. revoked content.
		wire.Messages[3].Blocks[0].Text = "unavailable"
		if err := checkMeasuredWindow(h.window.compare(wire, 0), 128000); err != nil {
			t.Fatal(err)
		}
	}
}

func TestContinuityRepeatedPreview(t *testing.T) {
	h := &runtimeHandler{service: &Service{limits: DefaultLimits()}, held: claim{Model: llmgateway.ModelConfig{ModelKey: "local", ContextWindowTokens: 128000}}, previewEnabled: true}
	h.held.Model.Capability.ImageInput = true
	h.window.remember(llmgateway.ChatRequest{ModelKey: "local", Messages: []llmgateway.Message{{Role: llmgateway.RoleUser}, {Role: llmgateway.RoleAssistant}, {Role: llmgateway.RoleTool, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{RevisionID: "same"}}}}}})
	h.window.input = 127000
	h.window.output = 100
	body := `{"document_id":"doc","preview_content_revision_id":"same","preview_revision":"1"}`
	m := []*schema.Message{schema.UserMessage("keep")}
	for _, id := range []string{"1", "2"} {
		m = append(m, schema.AssistantMessage("", []schema.ToolCall{{ID: id, Function: schema.FunctionCall{Name: readImageDocTool, Arguments: "{}"}}}), schema.ToolMessage(body, id))
	}
	_, pre := h.draftSize(m[:3], false)
	_, post := h.draftSize(m, false)
	t.Logf("before=%d, after=%d, predicted=%d", pre, post, h.projectedUse(m, nil))
	if got := h.projectedUse(m, nil); got >= 128000 || pre != 1 || post != 1 {
		t.Fatal(got)
	}
	if _, err := h.beginPromptWindow(t.Context(), m, nil, ""); err != nil {
		t.Errorf("reject duplicate %v", err)
	}
}

func TestContinuityJSONB(t *testing.T) {
	f := setup(t)
	r := llmgateway.ChatRequest{ModelKey: "local", Tools: []llmgateway.ToolDefinition{{Name: "test", InputSchema: json.RawMessage(`{"additionalProperties":false,"properties":{},"type":"object"}`)}}, Messages: []llmgateway.Message{{Role: llmgateway.RoleUser}}}
	r.Messages = append(r.Messages, llmgateway.Message{Role: llmgateway.RoleAssistant, ToolCalls: []llmgateway.ToolCall{{ID: "call", Name: "test", Arguments: json.RawMessage(`{"large":9007199254740993,"n":1e-3}`)}}})
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	var raw []byte
	if err := f.db.QueryRow("SELECT $1::jsonb", b).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var stored llmgateway.ChatRequest
	if err := json.Unmarshal(raw, &stored); err != nil {
		t.Fatal(err)
	}
	var win requestWindow
	win.remember(stored)
	win.input = 100
	stats := win.compare(r, 0)
	if stats.Definitions || !stats.Incremental {
		t.Errorf("before=%s after=%s changed=%v incremental=%v", r.Tools[0].InputSchema, stored.Tools[0].InputSchema, stats.Definitions, stats.Incremental)
	}
	r.Messages[1].ToolCalls[0].Arguments = json.RawMessage(`{"large":9007199254740992,"n":0.001}`)
	if win.compare(r, 0).Incremental {
		t.Fatal("ignored changed integer beyond float64 precision")
	}
}

func TestContinuityBrushOpacity(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	bad := imageCall("wrong", doc, "2", map[string]any{"op": "erase", "face": "image", "id": imageHintLayer, "points": []map[string]int{{"x": 3, "y": 5}}, "settings": map[string]float64{"opacity": 0.5}})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(bad)}}
	imageRun(t, f, c, doc, s)
	result := lastTool(s.request(3))
	if result["effect"] != "none" || imageRevision(t, f, doc) != 2 || result["field"] != "operations[0].settings.opacity" {
		t.Errorf("actual=%v", result)
	}
}

func TestContinuityHandoffRecovery(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := f.consent(f.alice, c.ID)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "probe"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.db.Exec(`CREATE SEQUENCE tool_crash;
  CREATE FUNCTION fail_2nd_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('tool_crash')=2 THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN NEW; END $$;
  CREATE TRIGGER fail_2nd_checkpoint AFTER INSERT OR UPDATE OF revision ON creative_agent_checkpoints FOR EACH ROW EXECUTE FUNCTION fail_2nd_checkpoint()`)
	if err != nil {
		t.Fatal(err)
	}
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		old, cue := false, false
		for _, m := range r.Chat.Messages {
			old = old || strings.Contains(m.Reasoning, "review-synthetic")
			for _, b := range m.Blocks {
				cue = cue || strings.Contains(b.Text, handoffHint)
			}
		}
		t.Logf("vendor step=%d priorReasoning=%v cue=%v", n, old, cue)
		if n == 2 && (old || !cue) {
			t.Error("no initial handoff")
		}
		if n == 3 && (old || !cue) {
			t.Error("handoff lost after replay")
		}
		if n <= 2 {
			rr := scriptedResult(r, llmgateway.ToolCall{ID: "reused-id", Name: readResultTool, Arguments: json.RawMessage(`{"item_id":"missing","offset":0,"limit":100}`)})
			if n == 1 {
				rr.Reasoning = strings.Repeat("review-synthetic", 1300)
				observed := int64(held.Model.InputWindowTokens() * 85 / 100)
				rr.Usage.InputTotalTokens = &observed
				t.Logf("input tokens=%d window=%d", observed, held.Model.InputWindowTokens())
			}
			return rr, nil
		}
		return scriptedResult(r), nil
	}

	x, err := f.service.newRunExecution(t.Context(), f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	_, err = x.run(t.Context())
	t.Logf("injected stop=%v, calls=%d", err, f.vendor.calls())
	if err == nil || !strings.Contains(err.Error(), "simulated failure") || f.vendor.calls() != 2 {
		t.Fatal("not the expected stop")
	}

	x, err = f.service.newRunExecution(t.Context(), f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	out, err := x.run(t.Context())
	if err != nil || !out.Delivered || f.vendor.calls() != 3 {
		t.Fatalf("recovery %+v %v calls=%d", out, err, f.vendor.calls())
	}
}

func TestContinuityRecoveredUsage(t *testing.T) {
	f := setup(t)
	_, held, first := pauseCheckpointRun(t, f, false)
	h := &runtimeHandler{held: held, current: first.runtime.current}
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		return h.recoverToolImages(t.Context(), tx)
	}); err != nil {
		t.Fatal(err)
	}
	if h.window.input != 120 || h.window.output != 40 {
		t.Fatal("incomplete restored usage", h.window.input, h.window.output)
	}
	input, output := int64(125000), int64(2500)
	for _, test := range []struct {
		primary bool
		key     string
	}{
		{false, held.Model.DeploymentKey}, {true, "other"}, {true, ""},
	} {
		h.held.Model.DeploymentKey = test.key
		h.restoreWindowUsage(&input, &windowStats{Primary: test.primary, Output: &output})
		if h.window.input != 0 || h.window.output != 0 {
			t.Error("unexpected cross-deployment measurement")
		}
	}
}

func TestContinuityReplayBoundary(t *testing.T) {
	const call = "step_0"
	const body = `{"matches":[{"name":"export_shots","description":"`
	original := body + strings.Repeat("a", 2048) + `"}]}`
	short := oldRead{"step", "item"}.marker(searchToolsTool, "{}", original)
	old := schema.AssistantMessage("visible", []schema.ToolCall{{ID: call, Function: schema.FunctionCall{Name: searchToolsTool, Arguments: "{}"}}})
	old.ReasoningContent = `{"format":"openai_responses","order":[{"Kind":"reasoning"},{"Kind":"function_call","CallID":"a"}],"visible":"digest","items":[{"type":"reasoning","encrypted_content":"sealed"}]}`
	src := []*schema.Message{schema.UserMessage("keep"), old, schema.ToolMessage(original, call)}
	sent := []llmgateway.Message{{Role: llmgateway.RoleTool, ToolCallID: call, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: short}, {Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{RevisionID: "no-replay"}}}}}
	next := restoreWindowBoundary(restoreWindowBoundary(src, sent), sent)
	if len(next) != 4 || next[2].Content != short || !hasWindowCue(next) || next[1].Content != "visible" || !strings.Contains(next[1].ReasoningContent, "function_call") || strings.Contains(next[1].ReasoningContent, "sealed") || src[2].Content != original {
		t.Fatal("replayed past the window boundary")
	}
	if saved := clearWindowReasoning(next); saved != 0 {
		t.Fatal("counted order metadata as relief", saved)
	}
}

// The same eligible read is tested on both sides of the threshold. A failed
// trial must leave the framework, its historical receipt and the cue intact.
func TestContinuityDeclinedTrialPreservesRead(t *testing.T) {
	f := setup(t)
	pressureCatalog(f)
	run, _ := queuedRun(t, f)
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(pressureCall(1))}}
	f.vendor.script = s.answer
	x, err := f.service.newRunExecution(t.Context(), f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := x.run(t.Context()); err != nil || !out.Delivered || len(s.seen) != 2 {
		t.Fatal(out, err)
	}
	h := x.runtime
	r := s.request(2)
	var call llmgateway.ToolCall
	for _, m := range r.Chat.Messages {
		if len(m.ToolCalls) == 1 {
			call = m.ToolCalls[0]
		}
	}
	body := toolResult(r, 0)
	if len(body) < 40000 || call.ID == "" {
		t.Fatal(len(body), call.ID)
	}
	old := schema.AssistantMessage("", []schema.ToolCall{{ID: call.ID, Function: schema.FunctionCall{Name: call.Name, Arguments: string(call.Arguments)}}})
	old.ReasoningContent = "private"
	messages := []*schema.Message{old, schema.ToolMessage(body, call.ID), schema.AssistantMessage("done", nil), schema.UserMessage(strings.Repeat("a", 70000))}
	h.window.input = held.Model.InputWindowTokens()
	h.window.output = 40
	next, err := h.beginPromptWindow(t.Context(), messages, r.Chat.Tools, "")
	if err != nil || hasWindowCue(next) || h.window.transition != "" || next[1].Content != body || old.ReasoningContent != "private" {
		t.Fatal("declined candidate leaked", err)
	}
	messages[3] = schema.UserMessage(strings.Repeat("b", 500))
	next, err = h.beginPromptWindow(t.Context(), messages, r.Chat.Tools, "")
	if err != nil || !hasWindowCue(next) || h.window.transition == "" || next[1].Content == body || messages[1].Content != body || old.ReasoningContent != "private" {
		t.Fatal("eligible trial did not commit independently", err)
	}
}
