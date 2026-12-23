package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/cloudwego/eino/components/tool"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// Only the read payload is artificial. Keep the registration, tool admission,
// durable item, delivery, history, replay and provider boundaries in the loop.
type largeCatalog struct{ tool.InvokableTool }

func (largeCatalog) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	return marshalContext(map[string]any{"success": true, "query": stringArgument(raw, "query"), "detail": strings.Repeat("ab", 20<<10)})
}
func pressureCatalog(f *fixture) {
	defs := agentToolDefinitions()
	for i, d := range defs {
		if d.entry.Key == searchAssetsTool {
			defs[i].bind = func(h *runtimeHandler) tool.InvokableTool { return largeCatalog{d.bind(h)} }
		}
	}
	f.service.definitions = defs
	f.service.limits.InputTextBytes = 168 << 10
}
func pressureCall(i int) llmgateway.ToolCall {
	return sceneCall("catalog", searchAssetsTool, map[string]any{"source": "builtin", "query": fmt.Sprintf("prop-%02d", i)})
}
func requirePaired(t *testing.T, chat llmgateway.ChatRequest) {
	t.Helper()
	open := map[string]bool{}
	for _, m := range chat.Messages {
		for _, c := range m.ToolCalls {
			open[c.ID] = true
		}
		if m.Role == llmgateway.RoleTool {
			if !open[m.ToolCallID] {
				t.Error("orphan", m.ToolCallID)
			}
			delete(open, m.ToolCallID)
		}
	}
	if len(open) != 0 {
		t.Errorf("unpaired calls %v", open)
	}
}
func TestPressureLongRun(t *testing.T) {
	f := setup(t)
	pressureCatalog(f)
	run, _ := queuedRun(t, f)
	const correction = "保留眼部手修，下一步只加辉光"
	var item string
	var full, pages, reads int
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		requirePaired(t, r.Chat)
		if n == 4 {
			steerDuringAnswer(t, f, run.ID, correction)
		}
		if n > 4 && occurrences(r.Chat, llmgateway.RoleUser, correction) != 1 {
			t.Errorf("lost decision at %d", n)
		}
		last := toolResult(r, 0)
		if strings.Contains(last, "prop-") && len(last) >= 40<<10 {
			full++
		}
		if n > 1 && len(last) < 40<<10 && !strings.Contains(last, `"next_offset"`) {
			t.Errorf("lost new result at %d (%d bytes)", n, len(last))
		}
		if n == 9 {
			for _, m := range r.Chat.Messages {
				if m.Role == llmgateway.RoleTool {
					item = stringArgument(m.Blocks[0].Text, "item_id")
					break
				}
			}
			if item == "" {
				t.Error("no locator for the first result")
			}
		}
		if n == 10 || n == 11 || n == 33 {
			var page struct {
				Text string
				Next int `json:"next_offset"`
			}
			if json.Unmarshal([]byte(last), &page) != nil || len(page.Text) != 8192 || (n == 11) != (page.Next == 16384) {
				t.Errorf("page at %d: %d", n, page.Next)
			}
			pages++
		}
		if n == 9 || n == 10 || n == 32 {
			offset := 0
			if n == 10 {
				offset = 8192
			}
			if !offered(r, readResultTool) {
				t.Error("no retrieval tool")
			}
			return scriptedResult(r, sceneCall("read", readResultTool, map[string]any{"item_id": item, "offset": offset, "limit": 8192})), nil
		}
		if n == 34 {
			var found bool
			for _, m := range r.Chat.Messages {
				if m.Role == llmgateway.RoleTool && stringArgument(m.Blocks[0].Text, "source_tool") == readResultTool && stringArgument(m.Blocks[0].Text, "item_id") == item {
					found = true
				}
			}
			if !found {
				t.Error("earlier pages lost their original locator")
			}
		}
		if reads < 30 {
			if !offered(r, searchAssetsTool) {
				t.Errorf("working tool hidden at %d", n)
			}
			reads++
			return scriptedResult(r, pressureCall(reads)), nil
		}
		return scriptedResult(r), nil
	}
	done := f.resume(run.ID)
	if done.State != RunSucceeded || full != 30 || pages != 3 {
		t.Fatalf("state %s %s, full=%d pages=%d requests=%d", done.State, done.ErrorCode, full, pages, f.vendor.calls())
	}
	if f.count("creative_agent_context_items", "run_id=$1 AND octet_length(payload)>=40960", run.ID) != 30 {
		t.Fatal("source payloads changed")
	}
}
func TestPressureAcrossRuns(t *testing.T) {
	f := newCompactionFixture(t, testSummary)
	pressureCatalog(f.fixture)
	const decision = "眼睛不再调色，等我决定下一步"
	var latest llmgateway.ChatRequest
	var calls int
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		requirePaired(t, r.Chat)
		calls++
		if calls%2 == 1 {
			return scriptedResult(r, pressureCall(calls/2)), nil
		}
		if len(toolResult(r, 0)) < 40<<10 {
			t.Errorf("first delivery shortened at %d", n)
		}
		latest = r.Chat
		return scriptedResult(r), nil
	}
	for i := 1; i <= 30; i++ {
		text := fmt.Sprintf("请核对第%d件道具", i)
		if i == 12 {
			text = decision
		}
		if r := f.text(text); r.State != RunSucceeded {
			t.Fatal(i, r.State, r.ErrorCode)
		}
	}
	if calls != 60 || occurrences(latest, llmgateway.RoleUser, decision) != 1 || occurrences(latest, llmgateway.RoleUser, "请核对第1件道具") != 1 {
		t.Fatal("long reads crowded out the creator", calls, len(latest.Messages))
	}
}

func TestPressureObservationAfterRecovery(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	pressureCatalog(f)
	f.service.SetImageReader(positionedImages{})
	image := f.mediaRevision(f.alice, "image", "image/png")
	checkLive(t, f.alice.Insert(t.Context(), "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, doc, 2, image))
	var grid string
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc, "layer_ids": []string{imageHintLayer}, "include_preview": true})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read),
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			for _, m := range r.Chat.Messages {
				for _, b := range m.Blocks {
					var g receiptGroup
					if json.Unmarshal([]byte(b.Text), &g) == nil && len(g.Views) == 1 {
						grid = g.Views[0].Grid
					}
				}
			}
			if grid == "" || !strings.Contains(toolResult(r, 0), "locked_pixels") {
				t.Error("first view or detail missing")
			}
			return scriptedResult(r, read)
		},
		imageTurn(call("find", 0, searchToolsTool, `{"names":["search_assets"]}`)),
	}}
	for i := range 6 {
		s.turns = append(s.turns, imageTurn(pressureCall(i)))
	}
	s.turns = append(s.turns, func(r llmgateway.ProviderRequest) llmgateway.Result {
		if !strings.Contains(requestText(r), `"shortened":true`) {
			t.Error("no actual pressure")
		}
		return scriptedResult(r, sceneCall("see", recallViewsTool, map[string]any{"refs": []string{grid}}))
	}, func(r llmgateway.ProviderRequest) llmgateway.Result {
		if _, ok := recordedView(r.Chat.Messages, grid); !ok || len(materialImages(r)) != 1 || !strings.Contains(requestText(r), "locked_pixels") {
			t.Error("failed to recall original grid alongside current detail")
			return scriptedResult(r)
		}
		return scriptedResult(r, imageCall("rename", doc, "2", imageRenameLayer("手修保护")))
	})
	declaredTurns(t, s)
	f.vendor.script = s.answer
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, imageHintPayload(c, doc)))
	var run Run
	if err != nil || json.Unmarshal(rec.Outcome.Response, &run) != nil {
		t.Fatal(err)
	}
	held := cutBatch(t, f, run.ID, recallViewsTool)
	if len(s.seen) != 10 {
		t.Fatal("did not reach recall", len(s.seen))
	}
	if out, err := f.service.executeTurn(t.Context(), f.alice, held); err != nil || !out.Delivered || len(s.seen) != 12 || imageRevision(t, f, doc) != 3 {
		t.Fatal(err, len(s.seen))
	}
	if f.count("creative_image_agent_reads", "run_id=$1 AND delivered_by IS NOT NULL", run.ID) != 2 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='recall_views'", run.ID) != 1 {
		t.Fatal("changed delivery or repeated recall")
	}
	verifyMeasures(t, f, run, s.seen)
}
func TestPressureMarkerPreservesMeaning(t *testing.T) {
	r := oldRead{"ccst_step", "ccci_item"}
	body := `{"document_id":"doc","revision":"7","preview_content_revision_id":"asset","preview_revision":"7","next_event":"9","recent_decisions":[{"actor":"photographer","kind":"revert"}],"canvas":{"width":500,"height":700},"layers":[{"name":"` + strings.Repeat("x", 4000) + `"}]}`
	shortened := r.marker(readImageDocTool, "{}", body)
	if strings.Contains(shortened, "next_event") || !strings.Contains(shortened, "photographer") || !strings.Contains(shortened, "revert") || stringArgument(shortened, "item_id") != r.item {
		t.Fatal("missing decision or manufactured cursor")
	}
	for _, key := range []string{"item", "layers"} {
		old := visualRead(key, "asset", 0)[1]
		old.Content = body
		before := newObservation("run", old, readImageDocTool, "{}", 0)
		old.Content = shortened
		after := newObservation("run", old, readImageDocTool, "{}", 0)
		if before.Ref != after.Ref || before.Rect == nil || *before.Rect != *after.Rect {
			t.Fatal("observation moved")
		}
	}
}

func TestPressureSharedImageCharge(t *testing.T) {
	h, ids := visualFixture(t, 187232, 5287889)
	h.previewEnabled = true
	src := append(visualRead("a_0", ids[0], 0), visualRead("b_0", ids[0], 1000)...)
	_, count := h.draftSize(src, false)
	if count != 1 {
		t.Fatal("one image billed repeatedly", count)
	}
	wire := visualBind(t, h, src)
	chat := llmgateway.ChatRequest{Messages: wire, ModelKey: h.held.Model.ModelKey}
	exact := int(llmgateway.EstimateInputTokens(chat))
	for _, budget := range []int{exact, exact - 1, exact} {
		h.service.limits.InputTextBytes = budget
		bound := visualBind(t, h, src)
		chat.Messages = bound
		if got := int(llmgateway.EstimateInputTokens(chat)); got > budget {
			t.Fatal(got, budget)
		}
		if (budget == exact) != (len(materialImages(llmgateway.ProviderRequest{Chat: chat})) == 1) {
			t.Fatal("wrong attachment on boundary", budget)
		}
	}
}
