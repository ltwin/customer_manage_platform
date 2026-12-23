package creativeagent

import (
	"bytes"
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
			if failures := x.count("creative_agent_steps", "run_id=$1 AND kind='tool' AND state<>'succeeded'", run.ID); failures > 0 {
				t.Fatal("failed tools", failures)
			}
			handoffs := x.count("creative_agent_steps", "run_id=$1 AND context_composition->'continuity'->>'transition' IS NOT NULL", run.ID)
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
	h.window.remember(llmgateway.ChatRequest{ModelKey: "local", Messages: []llmgateway.Message{{Role: llmgateway.RoleUser}}})
	h.window.input = 100000
	h.window.output = 1000
	msg := schema.AssistantMessage("", []schema.ToolCall{{ID: "tool"}})
	msg.ReasoningContent = strings.Repeat("r", 2048)
	previous := schema.AssistantMessage("finished", nil)
	src := []*schema.Message{schema.UserMessage("keep"), previous, msg, schema.ToolMessage(strings.Repeat("a", 90000), "tool")}
	for _, size := range []int{2048, 11000} {
		msg.ReasoningContent = strings.Repeat("r", size)
		if _, err := h.beginPromptWindow(t.Context(), copyForPrompt(src), nil, ""); failureCode(err) != "creative_turn_window_limit" || h.window.transition != "" {
			t.Fatal("insufficient relief counted as a successful handoff", err)
		}
	}
	previous.ReasoningContent = strings.Repeat("s", 11000)
	if n := h.projectedUse(src, nil); n < 131000 || n > 131020 {
		t.Fatal(n)
	}
	next, err := h.beginPromptWindow(t.Context(), copyForPrompt(src), nil, "")
	if err != nil || !hasWindowCue(next) || h.window.transition != "measured" || next[1].ReasoningContent != "" || next[2].ReasoningContent != "" || next[3].Content != src[3].Content {
		t.Fatal("did not hand off", err)
	}
	if checkMeasuredWindow(&windowStats{Incremental: true, Estimate: 131000}, 128000) == nil {
		t.Fatal("over-window dispatch")
	}
}
