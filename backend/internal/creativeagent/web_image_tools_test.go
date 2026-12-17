package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/cloudwego/eino/schema"
	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func TestParseImportWebImagesArgsValidationPure(t *testing.T) {
	// Valid batch including private/ftp/non-standard-port image URLs (those must
	// pass batch validation so Stage 1 emits per-item failed reasons).
	validRaw := `{"group_title":"芙宁娜 · 网页参考","images":[{"image_url":"https://img.example.com/a.png?sig=1","page_url":"https://wiki.example.com/furina","title":"立绘"},{"image_url":"http://192.168.1.10/a.png"},{"image_url":"ftp://example.com/b.png"}]}`
	args, err := parseImportWebImagesArgs(validRaw)
	if err != nil {
		t.Fatalf("valid batch rejected: %v", err)
	}
	if len(args.Images) != 3 || args.GroupTitle != "芙宁娜 · 网页参考" {
		t.Fatalf("unexpected parsed args: %+v", args)
	}

	nine := make([]map[string]any, 9)
	for i := range nine {
		nine[i] = map[string]any{"image_url": fmt.Sprintf("https://img.example.com/%d.png", i)}
	}
	nineRaw, _ := json.Marshal(map[string]any{"images": nine})

	for _, tc := range []struct {
		name       string
		raw        string
		wantFields []string
	}{
		{name: "empty_images", raw: `{"images":[]}`, wantFields: []string{"images"}},
		{name: "over_8", raw: string(nineRaw), wantFields: []string{"images"}},
		{name: "duplicate_url", raw: `{"images":[{"image_url":"https://img.example.com/a.png"},{"image_url":"https://img.example.com/a.png"}]}`, wantFields: []string{"images[1].image_url"}},
		{name: "bad_page_url", raw: `{"images":[{"image_url":"https://img.example.com/a.png","page_url":"javascript:alert(1)"}]}`, wantFields: []string{"images[0].page_url"}},
		{name: "long_group_title", raw: fmt.Sprintf(`{"group_title":%q,"images":[{"image_url":"https://img.example.com/a.png"}]}`, strings.Repeat("标", 61)), wantFields: []string{"group_title"}},
		{name: "long_item_title", raw: fmt.Sprintf(`{"images":[{"image_url":"https://img.example.com/a.png","title":%q}]}`, strings.Repeat("名", 101)), wantFields: []string{"images[0].title"}},
		{name: "unknown_field", raw: `{"images":[{"image_url":"https://img.example.com/a.png"}],"extra":1}`, wantFields: []string{"extra"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := parseImportWebImagesArgs(tc.raw)
			var refusal *structuredRefusal
			if !errors.As(err, &refusal) {
				t.Fatalf("expected structuredRefusal, got %v", err)
			}
			var body struct {
				Fields []string `json:"fields"`
			}
			if err := json.Unmarshal([]byte(refusal.result), &body); err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(body.Fields, tc.wantFields) {
				t.Fatalf("fields=%v want %v (body=%s)", body.Fields, tc.wantFields, refusal.result)
			}
		})
	}
}

func TestDualProcessWebImageDeploymentPredicatePure(t *testing.T) {
	cases := []struct {
		name      string
		fetcher   WebFetcher
		importer  WebImageImporter
		wantWeb   bool
		wantImage bool
	}{
		{name: "neither", wantWeb: false, wantImage: false},
		{name: "fetcher_only", fetcher: &stubFetcher{}, wantWeb: true, wantImage: false},
		{name: "importer_only", importer: nopWebImageImporter{}, wantWeb: false, wantImage: false},
		{name: "both", fetcher: &stubFetcher{}, importer: nopWebImageImporter{}, wantWeb: true, wantImage: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &Service{fetcher: tc.fetcher, webImporter: tc.importer}
			h := &runtimeHandler{service: svc}
			refs := svc.registeredToolRefs()
			hasWeb := refs[toolRef(searchWebTool, 1)] && refs[toolRef(readWebpageTool, 1)]
			hasSearchImg := refs[toolRef(searchImagesTool, 1)]
			hasImportImg := refs[toolRef(importWebImagesTool, 1)]
			if hasWeb != tc.wantWeb {
				t.Errorf("web tools deployed=%v, want %v", hasWeb, tc.wantWeb)
			}
			if hasSearchImg != tc.wantImage || hasImportImg != tc.wantImage {
				t.Errorf("web image tools deployed=(%v,%v), want %v", hasSearchImg, hasImportImg, tc.wantImage)
			}
			if h.allowed(searchImagesTool) != tc.wantImage || h.allowed(importWebImagesTool) != tc.wantImage {
				t.Errorf("runtime allowed=(%v,%v), want %v", h.allowed(searchImagesTool), h.allowed(importWebImagesTool), tc.wantImage)
			}
			ok, _ := runnableHere(refs, []string{"search_images@1", "import_web_images@1"})
			if ok != tc.wantImage {
				t.Errorf("skill runnableHere=%v, want %v", ok, tc.wantImage)
			}
		})
	}
	// Real cmd/server & cmd/creative-worker composition wiring is verified in
	// cmd/server/creative_web_wiring_test.go and cmd/creative-worker/main_test.go.
}

// Shared compaction regression scenario with agent-run-context-limit-dead-end:
// small window + import_web_images (multi-image, >1 KiB JSON) + existing images
// + historical truncation must keep protected inputs, current instruction,
// call/result pairing, and valid JSON locators for import_web_images.
func TestSharedCompactionSmallWindowWithWebImportsAndExistingImagesPure(t *testing.T) {
	skillDiscovery := schema.UserMessage("本会话可用 Skill 索引")
	skillDiscovery.Extra = map[string]any{inputKindKey: inputSkillIndex, "creative_history_group": "skill-discovery"}

	oldUser := schema.UserMessage("历史任务")
	historyTag(oldUser, "turn-1")

	oldImg := schema.UserMessage("<<<ccrv_old_img>>>")
	oldImg.Extra = map[string]any{imageRefsKey: "ccrv_old_img"}
	historyTag(oldImg, "turn-1")

	oldCall := &schema.Message{
		Role: schema.Assistant,
		ToolCalls: []schema.ToolCall{
			{ID: "imp_1", Function: schema.FunctionCall{Name: importWebImagesTool, Arguments: `{"images":[]}`}},
			{ID: "read_1", Function: schema.FunctionCall{Name: readCanvasTool, Arguments: `{"offset":0,"limit":10}`}},
		},
	}
	historyTag(oldCall, "turn-1")

	longItems := make([]creativecanvas.PlacedWebImageItem, 4)
	for i := range longItems {
		longItems[i] = creativecanvas.PlacedWebImageItem{
			ImageURL:          "https://img.example.com/" + strings.Repeat("path/", 40) + fmt.Sprintf("%d.png", i),
			PageURL:           "https://wiki.example.com/" + strings.Repeat("page/", 40) + fmt.Sprintf("%d", i),
			Status:            "imported",
			NodeID:            fmt.Sprintf("cwnode_imp_%d", i),
			ContentRevisionID: fmt.Sprintf("ccrv_imp_%d", i),
			Width:             1024,
			Height:            1024,
		}
	}
	longImportJSON, err := json.Marshal(creativecanvas.PlaceWebImagesResult{
		ImportedCount: 4,
		GroupNodeID:   "cwnode_group_1",
		ChangeID:      "cwchg_1",
		Items:         longItems,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(longImportJSON) <= 1024 {
		t.Fatalf("test setup: expected >1024 bytes, got %d", len(longImportJSON))
	}
	oldImportResult := schema.ToolMessage(string(longImportJSON), "imp_1")
	oldImportResult.ToolName = importWebImagesTool
	historyTag(oldImportResult, "turn-1")

	oldReadResult := schema.ToolMessage(strings.Repeat("画布节点详情", 400), "read_1")
	oldReadResult.ToolName = readCanvasTool
	historyTag(oldReadResult, "turn-1")

	currentImg := schema.UserMessage("<<<ccrv_cur_img>>>")
	currentImg.Extra = map[string]any{imageRefsKey: "ccrv_cur_img"}
	currentText := schema.UserMessage("用最新的图建卡")

	// Case A: budget triggers Phase 1 (evict historical images incl. web imports)
	// and Phase 2 (compact >1 KiB tool results), while keeping turn-1 intact.
	msgsA := []*schema.Message{skillDiscovery, oldUser, oldImg, oldCall, oldImportResult, oldReadResult, currentImg, currentText}
	compactedA := compactMessages(msgsA, 7200)
	if len(compactedA) != len(msgsA) {
		t.Fatalf("phase 1+2 should have fit without dropping turn-1: got %d msgs", len(compactedA))
	}
	if !webImportImagesOmitted(oldImportResult) {
		t.Fatal("historical import_web_images did not mark images omitted in Phase 1")
	}
	if !json.Valid([]byte(oldImportResult.Content)) {
		t.Fatalf("Phase 2 corrupted import_web_images JSON: %s", oldImportResult.Content)
	}
	if ids := webImportImageIDs(oldImportResult, importWebImagesTool); len(ids) != 4 || ids[0] != "ccrv_imp_0" {
		t.Fatalf("compacted import_web_images lost revision locators: %v (%s)", ids, oldImportResult.Content)
	}
	if messageImageID(oldImg) != "" || messageImageID(currentImg) != "ccrv_cur_img" {
		t.Fatalf("image eviction wrong: old=%q current=%q", messageImageID(oldImg), messageImageID(currentImg))
	}

	// Case B: tiny budget triggers Phase 3 (drops historical turn-1 atomically,
	// preserving skillDiscovery protected input and current messages).
	compactedB := compactMessages(compactedA, 5000)
	if !slices.Contains(compactedB, skillDiscovery) {
		t.Fatal("protected inputSkillIndex was dropped by compactMessages")
	}
	if !slices.Contains(compactedB, currentImg) || !slices.Contains(compactedB, currentText) {
		t.Fatal("current instruction or image was dropped")
	}
	if slices.Contains(compactedB, oldCall) || slices.Contains(compactedB, oldImportResult) || slices.Contains(compactedB, oldReadResult) {
		t.Fatal("partial historical turn remained after Phase 3")
	}

	// Case C: 8-item import_web_images receipt with max-length (2048-char) URLs
	// exceeds MessageBodyBytes (32 KiB); compactWebImportContent must reduce it
	// cleanly below MessageBodyBytes while keeping valid JSON and all 8 revisions.
	maxItems := make([]creativecanvas.PlacedWebImageItem, webImportMaxPerBatch)
	for i := range maxItems {
		maxItems[i] = creativecanvas.PlacedWebImageItem{
			ImageURL:          "https://img.example.com/" + strings.Repeat("a", 2000) + fmt.Sprintf("/%d.png", i),
			PageURL:           "https://wiki.example.com/" + strings.Repeat("b", 2000) + fmt.Sprintf("/%d", i),
			Status:            "imported",
			NodeID:            fmt.Sprintf("cwnode_max_%d", i),
			ContentRevisionID: fmt.Sprintf("ccrv_max_%d", i),
			Width:             1024,
			Height:            1024,
		}
	}
	hugeJSON, err := json.Marshal(creativecanvas.PlaceWebImagesResult{
		ImportedCount: webImportMaxPerBatch,
		GroupNodeID:   "cwnode_group_max",
		ChangeID:      "cwchg_max",
		Items:         maxItems,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(hugeJSON) <= DefaultLimits().MessageBodyBytes {
		t.Fatalf("expected >MessageBodyBytes, got %d", len(hugeJSON))
	}
	compactedHuge, ok := compactWebImportContent(string(hugeJSON))
	if !ok || len(compactedHuge) > DefaultLimits().MessageBodyBytes || !json.Valid([]byte(compactedHuge)) {
		t.Fatalf("compactWebImportContent failed for >32KiB batch: ok=%v len=%d", ok, len(compactedHuge))
	}
	hugeMsg := schema.ToolMessage(compactedHuge, "imp_max")
	hugeMsg.ToolName = importWebImagesTool
	if ids := webImportImageIDs(hugeMsg, importWebImagesTool); len(ids) != webImportMaxPerBatch {
		t.Fatalf("compacted >32KiB batch lost revisions: %v", ids)
	}
}

func testPNGBytes(t *testing.T, w, h int, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type fakeWebImageOpener struct {
	mu      sync.Mutex
	calls   []string
	handler func(ctx context.Context, rawURL string) (io.ReadCloser, error)
}

func (f *fakeWebImageOpener) Open(ctx context.Context, rawURL string) (io.ReadCloser, error) {
	f.mu.Lock()
	f.calls = append(f.calls, rawURL)
	h := f.handler
	f.mu.Unlock()
	return h(ctx, rawURL)
}

func (f *fakeWebImageOpener) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func newTestMediaService(t *testing.T) *creativemedia.Service {
	t.Helper()
	key := []byte("test-ticket-key-32-bytes-minimum!")
	signer, err := creativemedia.NewPartSigner(key, "http://localhost/part")
	if err != nil {
		t.Fatal(err)
	}
	objects, err := versionedfs.NewLocal(t.TempDir(), signer)
	if err != nil {
		t.Fatal(err)
	}
	cfg := creativemedia.DefaultConfig()
	media, err := creativemedia.NewService(cfg, objects, creativemedia.NewVerifier(cfg), key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	return media
}

func insertToolStep(t *testing.T, f *fixture, runID, stepID, toolKey string, ordinal int64, rawArgs string) {
	t.Helper()
	input, err := json.Marshal(llmgateway.ToolCall{ID: stepID + "_0", Name: toolKey, Arguments: json.RawMessage(rawArgs)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`INSERT INTO creative_agent_steps
		(account_id,id,run_id,ordinal,kind,state,execution_epoch,tool_key,tool_version,input_hash,input,started_at)
		VALUES ('agent-a',$1,$2,$3,'tool','prepared',1,$4,1,'hash',$5,clock_timestamp())`,
		stepID, runID, ordinal, toolKey, input); err != nil {
		t.Fatal(err)
	}
}

func TestSearchImagesToolAndReplay(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := contextConsent(t, f, c.ID)

	fetcher := &stubFetcher{}
	f.service.SetWebFetcher(fetcher)
	// Without WebImageImporter, search_images and import_web_images must NOT be offered.
	var offeredWithoutImporter bool
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
		offeredWithoutImporter = offered(r, searchImagesTool) || offered(r, importWebImagesTool)
		return scriptedResult(r), nil
	}
	run0, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "你好"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run0.ID); err != nil {
		t.Fatal(err)
	}
	if offeredWithoutImporter {
		t.Fatal("web image tools offered without WebImageImporter")
	}

	// With both fetcher and importer, search_images works and replays same query.
	f.service.SetWebImageImporter(nopWebImageImporter{})
	var results [3]string
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		if n == 2 {
			if !offered(r, searchImagesTool) || !offered(r, importWebImagesTool) {
				t.Error("web image tools not offered together")
			}
			return scriptedResult(r,
				call("si0", 0, searchImagesTool, `{"query":"原神 芙宁娜 立绘"}`),
				call("si1", 1, searchImagesTool, `{"query":"  原神   芙宁娜 立绘 "}`),
				call("si2", 2, searchImagesTool, `{"query":"慢"}`),
			), nil
		}
		for i := range results {
			results[i] = toolResult(r, i)
		}
		return scriptedResult(r), nil
	}
	run1, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "搜一下芙宁娜立绘"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run1.ID); err != nil {
		t.Fatal(err)
	}
	if results[0] != results[1] || !strings.Contains(results[0], "https://img.example.com/furina-front.png") {
		t.Fatalf("search_images replay failed: r0=%s r1=%s", results[0], results[1])
	}
	if !strings.Contains(results[2], "超时") {
		t.Fatalf("timeout refusal wrong: %s", results[2])
	}
	if len(fetcher.imageQueries) != 2 {
		t.Fatalf("expected 2 billed image searches, got %v", fetcher.imageQueries)
	}
}

// Priority Experiment 2:
// 3 items with 1 failure (refused_address), fault-recovery replay after
// PlaceWebImages commit before step publish, single group/nodes/creative_changes,
// Undo -> real GC -> Redo restores the exact same content_revision_id, and
// replaying the old step after Undo returns the authoritative receipt without
// re-placing nodes on canvas.
func TestPriorityExperiment2WebImportFaultReplayAndUndoGCRedo(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	media := newTestMediaService(t)
	png1 := testPNGBytes(t, 40, 60, color.RGBA{R: 220, G: 80, B: 80, A: 255})
	png2 := testPNGBytes(t, 50, 70, color.RGBA{R: 80, G: 120, B: 220, A: 255})

	opener := &fakeWebImageOpener{
		handler: func(_ context.Context, rawURL string) (io.ReadCloser, error) {
			switch {
			case strings.HasPrefix(rawURL, "https://img.example.com/1.png"):
				return io.NopCloser(bytes.NewReader(png1)), nil
			case strings.HasPrefix(rawURL, "https://img.example.com/2.png"):
				return io.NopCloser(bytes.NewReader(png2)), nil
			default:
				return nil, &creativemedia.WebImageError{Reason: creativemedia.WebImageReasonRefusedAddress}
			}
		},
	}
	importer, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})
	f.service.SetWebImageImporter(importer)
	f.service.SetImageReader(media)

	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "导入参考图"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, scope: f.alice, held: held}

	stepID := "ccst_" + uuid.NewString()
	args := `{"group_title":"芙宁娜 · 网页参考","images":[{"image_url":"https://img.example.com/1.png?token=secret1","page_url":"https://wiki.example.com/furina?utm=1","title":"正面"},{"image_url":"http://192.168.1.10/private.png"},{"image_url":"https://img.example.com/2.png?token=secret2","page_url":"https://wiki.example.com/furina-side","title":"侧面"}]}`
	insertToolStep(t, f, run.ID, stepID, importWebImagesTool, 1, args)

	// First execution commits PlaceWebImages (simulating crash right before publishResultInTx).
	firstOut, err := h.importWebImages(withToolStep(ctx, stepID), args)
	if err != nil {
		t.Fatalf("first importWebImages: %v", err)
	}
	var firstRes creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal([]byte(firstOut), &firstRes); err != nil {
		t.Fatalf("decode firstOut %s: %v", firstOut, err)
	}
	if firstRes.ImportedCount != 2 || firstRes.GroupNodeID == "" || firstRes.ChangeID == "" || len(firstRes.Items) != 3 {
		t.Fatalf("unexpected firstRes: %+v", firstRes)
	}
	if firstRes.Items[0].Status != "imported" || firstRes.Items[1].Status != "failed" || firstRes.Items[1].Reason != "refused_address" || firstRes.Items[2].Status != "imported" {
		t.Fatalf("per-item statuses wrong: %+v", firstRes.Items)
	}
	if strings.Contains(firstOut, "secret1") || strings.Contains(firstOut, "utm=1") {
		t.Fatalf("query secrets leaked into tool output: %s", firstOut)
	}
	downloadsAfterFirst := opener.count()

	// Replay the exact same step (still prepared in DB): Step 0 LookupCommandLocked
	// returns exact first authoritative receipt with zero extra downloads and zero extra nodes.
	replayOut, err := h.importWebImages(withToolStep(ctx, stepID), args)
	if err != nil {
		t.Fatalf("replay importWebImages: %v", err)
	}
	var replayRes creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal([]byte(replayOut), &replayRes); err != nil {
		t.Fatalf("decode replayOut %s: %v", replayOut, err)
	}
	if !reflect.DeepEqual(replayRes, firstRes) {
		t.Fatalf("replay diverged:\nfirst=%+v\nreplay=%+v", firstRes, replayRes)
	}
	if opener.count() != downloadsAfterFirst {
		t.Fatalf("replay re-downloaded images: before=%d after=%d", downloadsAfterFirst, opener.count())
	}
	if n := f.count("creative_changes", "canvas_id=$1", f.canvasID); n != 1 {
		t.Fatalf("expected 1 creative_changes row, got %d", n)
	}

	// Undo -> real GC -> Redo must preserve the exact same content_revision_ids!
	canvasBefore, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if len(canvasBefore.Nodes) != 3 { // 1 group + 2 images
		t.Fatalf("expected 3 nodes on canvas, got %d", len(canvasBefore.Nodes))
	}
	undoReceipt, err := creativecanvas.Undo(ctx, f.alice, command(t, creativecanvas.UndoInput{
		CanvasID: f.canvasID,
		ChangeID: firstRes.ChangeID,
		ReadSet:  creativecanvas.ReadSetFor(canvasBefore),
	}))
	if err != nil {
		t.Fatalf("canvas undo: %v", err)
	}
	var undoRes creativecanvas.ChangeResult
	if err := json.Unmarshal(undoReceipt.Outcome.Response, &undoRes); err != nil {
		t.Fatal(err)
	}
	canvasAfterUndo, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if len(canvasAfterUndo.Nodes) != 0 {
		t.Fatalf("undo did not remove imported nodes: %d", len(canvasAfterUndo.Nodes))
	}

	// Run real media GC while nodes are undone: 30-day creative_change_content_refs holds them!
	if _, err := media.CollectGarbage(ctx, f.alice, creativemedia.GCDelete); err != nil {
		t.Fatalf("GC after undo: %v", err)
	}

	// Replaying the old step AFTER undo must still return the authoritative receipt
	// and MUST NOT re-place nodes onto the undone canvas.
	afterUndoReplay, err := h.importWebImages(withToolStep(ctx, stepID), args)
	if err != nil {
		t.Fatalf("post-undo replay failed: err=%v", err)
	}
	var afterUndoRes creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal([]byte(afterUndoReplay), &afterUndoRes); err != nil {
		t.Fatalf("decode afterUndoReplay %s: %v", afterUndoReplay, err)
	}
	if !reflect.DeepEqual(afterUndoRes, firstRes) {
		t.Fatalf("post-undo replay diverged:\nfirst=%+v\nreplay=%+v", firstRes, afterUndoRes)
	}
	if cCheck, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID); err != nil || len(cCheck.Nodes) != 0 {
		t.Fatalf("post-undo replay re-placed nodes: len=%d err=%v", len(cCheck.Nodes), err)
	}

	// Redo restores the exact same image content_revision_ids.
	if _, err := creativecanvas.Redo(ctx, f.alice, command(t, creativecanvas.UndoInput{
		CanvasID: f.canvasID,
		ChangeID: undoRes.ChangeID,
		ReadSet:  creativecanvas.ReadSetFor(canvasAfterUndo),
	})); err != nil {
		t.Fatalf("canvas redo: %v", err)
	}
	canvasAfterRedo, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	restoredRevs := map[string]bool{}
	for _, n := range canvasAfterRedo.Nodes {
		if n.ContentRevisionID != nil {
			restoredRevs[*n.ContentRevisionID] = true
		}
	}
	if !restoredRevs[firstRes.Items[0].ContentRevisionID] || !restoredRevs[firstRes.Items[2].ContentRevisionID] {
		t.Fatalf("redo did not restore original image revisions: got %v want %s & %s", restoredRevs, firstRes.Items[0].ContentRevisionID, firstRes.Items[2].ContentRevisionID)
	}
}

func TestImportWebImagesQuotaAndAllFailedRefusal(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	media := newTestMediaService(t)
	opener := &fakeWebImageOpener{
		handler: func(_ context.Context, _ string) (io.ReadCloser, error) {
			return nil, &creativemedia.WebImageError{Reason: creativemedia.WebImageReasonNotImage}
		},
	}
	importer, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})
	f.service.SetWebImageImporter(importer)

	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "配额测试"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, scope: f.alice, held: held}

	// All-failed batch -> structuredRefusal with items[], zero nodes created.
	step1 := "ccst_" + uuid.NewString()
	raw1 := `{"images":[{"image_url":"https://img.example.com/a.html"},{"image_url":"https://img.example.com/b.html"}]}`
	insertToolStep(t, f, run.ID, step1, importWebImagesTool, 1, raw1)
	_, err = h.importWebImages(withToolStep(ctx, step1), raw1)
	var refusal *structuredRefusal
	if !errors.As(err, &refusal) || !strings.Contains(refusal.result, `"reason":"not_image"`) {
		t.Fatalf("expected all-failed structuredRefusal, got %v", err)
	}
	if n := f.count("creative_nodes", "canvas_id=$1", f.canvasID); n != 0 {
		t.Fatalf("all-failed import left %d nodes", n)
	}

	// Simulate 3 earlier succeeded steps that imported 20 images (20 attempted).
	for i := 1; i <= 2; i++ {
		prevStep := "ccst_" + uuid.NewString()
		items := make([]creativecanvas.PlacedWebImageItem, 8)
		for j := range items {
			items[j] = creativecanvas.PlacedWebImageItem{Status: "imported", ContentRevisionID: fmt.Sprintf("ccrv_prev_%d_%d", i, j)}
		}
		resJSON, _ := json.Marshal(creativecanvas.PlaceWebImagesResult{ImportedCount: 8, GroupNodeID: "cwnode_g", ChangeID: "cwchg_g", Items: items})
		outJSON, _ := json.Marshal(toolProjection{Result: string(resJSON)})
		insertToolStep(t, f, run.ID, prevStep, importWebImagesTool, int64(i+1), `{"images":[]}`)
		if _, err := f.db.Exec(`UPDATE creative_agent_steps SET state='succeeded', output=$2 WHERE id=$1`, prevStep, outJSON); err != nil {
			t.Fatal(err)
		}
	}
	prevStep3 := "ccst_" + uuid.NewString()
	items4 := make([]creativecanvas.PlacedWebImageItem, 4)
	for j := range items4 {
		items4[j] = creativecanvas.PlacedWebImageItem{Status: "imported", ContentRevisionID: fmt.Sprintf("ccrv_prev_3_%d", j)}
	}
	resJSON3, _ := json.Marshal(creativecanvas.PlaceWebImagesResult{ImportedCount: 4, GroupNodeID: "cwnode_g3", ChangeID: "cwchg_g3", Items: items4})
	outJSON3, _ := json.Marshal(toolProjection{Result: string(resJSON3)})
	insertToolStep(t, f, run.ID, prevStep3, importWebImagesTool, 4, `{"images":[]}`)
	if _, err := f.db.Exec(`UPDATE creative_agent_steps SET state='succeeded', output=$2 WHERE id=$1`, prevStep3, outJSON3); err != nil {
		t.Fatal(err)
	}

	// Now 20 imported so far -> requesting 5 must be refused before any download.
	beforeCount := opener.count()
	stepOver := "ccst_" + uuid.NewString()
	raw5 := `{"images":[{"image_url":"https://img.example.com/1.png"},{"image_url":"https://img.example.com/2.png"},{"image_url":"https://img.example.com/3.png"},{"image_url":"https://img.example.com/4.png"},{"image_url":"https://img.example.com/5.png"}]}`
	insertToolStep(t, f, run.ID, stepOver, importWebImagesTool, 5, raw5)
	_, err = h.importWebImages(withToolStep(ctx, stepOver), raw5)
	var pub creativeops.Public
	if !errors.As(err, &pub) || !strings.Contains(pub.PublicMessage(), "最多 24 张") {
		t.Fatalf("expected 24-import quota refusal, got %v", err)
	}
	if opener.count() != beforeCount {
		t.Fatal("quota-refused call still invoked downloader")
	}

	// Simulate 12 failed attempted URLs (total attempted = 20 + 2 (still prepared step1) + 10 = 32 -> next 1 refused).
	failStep := "ccst_" + uuid.NewString()
	failItems := make([]map[string]any, 8)
	for j := range failItems {
		failItems[j] = map[string]any{"image_url": fmt.Sprintf("https://img.example.com/f%d.png", j), "status": "failed", "reason": "not_image"}
	}
	failRes, _ := json.Marshal(map[string]any{"success": false, "items": failItems})
	failOut, _ := json.Marshal(toolProjection{Result: string(failRes)})
	insertToolStep(t, f, run.ID, failStep, importWebImagesTool, 6, `{"images":[]}`)
	if _, err := f.db.Exec(`UPDATE creative_agent_steps SET state='failed', output=$2 WHERE id=$1`, failStep, failOut); err != nil {
		t.Fatal(err)
	}
	// Mark stepOver as failed without items (quota refusal should not count), and add 2 more failed attempts so attempted == 32.
	if _, err := f.db.Exec(`UPDATE creative_agent_steps SET state='failed', output='{"result":"{\"success\":false,\"message\":\"quota\"}"}' WHERE id=$1`, stepOver); err != nil {
		t.Fatal(err)
	}
	failStep2 := "ccst_" + uuid.NewString()
	failRes2, _ := json.Marshal(map[string]any{"success": false, "items": failItems[:2]})
	failOut2, _ := json.Marshal(toolProjection{Result: string(failRes2)})
	insertToolStep(t, f, run.ID, failStep2, importWebImagesTool, 7, `{"images":[]}`)
	if _, err := f.db.Exec(`UPDATE creative_agent_steps SET state='failed', output=$2 WHERE id=$1`, failStep2, failOut2); err != nil {
		t.Fatal(err)
	}

	stepAttemptOver := "ccst_" + uuid.NewString()
	raw1URL := `{"images":[{"image_url":"https://img.example.com/one-more.png"}]}`
	insertToolStep(t, f, run.ID, stepAttemptOver, importWebImagesTool, 8, raw1URL)
	_, err = h.importWebImages(withToolStep(ctx, stepAttemptOver), raw1URL)
	if !errors.As(err, &pub) || !strings.Contains(pub.PublicMessage(), "最多尝试 32 个") {
		t.Fatalf("expected 32-attempt quota refusal, got %v", err)
	}
}

// Priority Experiment 3 (web import binding, omissions, pagination exemption,
// and dispatch Admit recheck without creative_message_content_refs pinning).
func TestPriorityExperiment3WebImportBindingOmissionsAndDispatchGuard(t *testing.T) {
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	f.queue()
	ctx := t.Context()

	media := newTestMediaService(t)
	pngA := testPNGBytes(t, 20, 20, color.RGBA{R: 200, A: 255})
	pngB := testPNGBytes(t, 20, 20, color.RGBA{G: 200, A: 255})
	pngC := testPNGBytes(t, 20, 20, color.RGBA{B: 200, A: 255})
	opener := &fakeWebImageOpener{
		handler: func(_ context.Context, rawURL string) (io.ReadCloser, error) {
			switch {
			case strings.Contains(rawURL, "/img-a"):
				return io.NopCloser(bytes.NewReader(pngA)), nil
			case strings.Contains(rawURL, "/img-b"):
				return io.NopCloser(bytes.NewReader(pngB)), nil
			default:
				return io.NopCloser(bytes.NewReader(pngC)), nil
			}
		},
	}
	importer, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})
	f.service.SetWebImageImporter(importer)
	f.service.SetImageReader(testImageReader{})

	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "导入看图"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, scope: f.alice, held: held}

	// Long URLs produce > 8 KiB result -> verify publishResultInTx does NOT replace
	// import_web_images with a read_run_result pointer AND does NOT insert into
	// creative_message_content_refs!
	longPath := strings.Repeat("segment/", 180)
	stepID := "ccst_" + uuid.NewString()
	args := fmt.Sprintf(`{"images":[{"image_url":"https://img.example.com/%s/img-a.png","page_url":"https://wiki.example.com/%s/page-a","title":"立绘 A"},{"image_url":"https://img.example.com/%s/img-b.png","page_url":"https://wiki.example.com/%s/page-b","title":"背面\n\t立绘 B"},{"image_url":"https://img.example.com/%s/img-c.png","page_url":"https://wiki.example.com/%s/page-c","title":"侧面立绘 C"}]}`,
		longPath, longPath, longPath, longPath, longPath, longPath)
	insertToolStep(t, f, run.ID, stepID, importWebImagesTool, 1, args)
	resJSON, err := h.importWebImages(withToolStep(ctx, stepID), args)
	if err != nil {
		t.Fatalf("importWebImages: %v", err)
	}
	if len(resJSON) <= inlineResultBytes {
		t.Fatalf("expected >8 KiB result to verify pagination exemption, got %d bytes", len(resJSON))
	}
	var published string
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		published, err = h.publishResultInTx(ctx, tx, publishedCall{
			StepID: stepID, CallID: stepID + "_0", Name: importWebImagesTool, Args: args, Result: resJSON,
		})
		return err
	}); err != nil {
		t.Fatalf("publishResultInTx: %v", err)
	}
	if published != resJSON || strings.Contains(published, `"item_id"`) {
		t.Fatalf("import_web_images was paginated instead of exempted: %s", published[:min(200, len(published))])
	}
	if n := f.count("creative_message_content_refs", "message_id IN (SELECT id FROM creative_agent_messages WHERE run_id=$1)", run.ID); n != 0 {
		t.Fatalf("import_web_images must NOT write creative_message_content_refs, found %d", n)
	}

	var res creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal([]byte(resJSON), &res); err != nil {
		t.Fatal(err)
	}
	revA, revB, revC := res.Items[0].ContentRevisionID, res.Items[1].ContentRevisionID, res.Items[2].ContentRevisionID

	bindWith := func(hTest *runtimeHandler, extraCurrent string) ([]llmgateway.Message, string) {
		t.Helper()
		var src []*schema.Message
		if extraCurrent != "" {
			u := schema.UserMessage(referenceLabel(extraCurrent))
			u.Extra = map[string]any{imageRefsKey: extraCurrent}
			src = append(src, u)
		}
		src = append(src,
			&schema.Message{Role: schema.Assistant, ToolCalls: []schema.ToolCall{{ID: "imp", Function: schema.FunctionCall{Name: importWebImagesTool, Arguments: args}}}},
			schema.ToolMessage(resJSON, "imp"),
		)
		gw := make([]llmgateway.Message, len(src))
		for i, m := range src {
			gw[i] = llmgateway.Message{Role: llmgateway.Role(m.Role), Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: m.Content}}, ToolCallID: m.ToolCallID}
		}
		bound, err := hTest.bindMessages(ctx, src, gw)
		if err != nil {
			t.Fatalf("bindMessages: %v", err)
		}
		toolIdx := len(src) - 1
		return bound, bound[toolIdx].Blocks[0].Text
	}

	// 1. Duplicate revA in current ref + tight byte budget (10 bytes, each testImageReader image is 5 bytes):
	// revA is shared (not omitted!), revB is attached (5+5=10), revC hits context_image_byte_limit.
	f.service.limits.ImagePreviewTotalBytes = 10
	bound1, toolText1 := bindWith(h, revA)
	var attached1 []string
	var captionText string
	var anchorBeforeB string
	for _, m := range bound1 {
		for idx, b := range m.Blocks {
			if b.Image != nil {
				attached1 = append(attached1, b.Image.RevisionID)
				if b.Image.RevisionID == revB && idx > 0 && m.Blocks[idx-1].Kind == llmgateway.BlockText {
					anchorBeforeB = m.Blocks[idx-1].Text
				}
			}
			if strings.Contains(b.Text, "import_web_images 导入的网页参考图") {
				captionText = b.Text
			}
		}
	}
	if !slices.Equal(attached1, []string{revA, revB}) {
		t.Fatalf("attached=%v want [%s %s]", attached1, revA, revB)
	}
	if !strings.Contains(captionText, "第 1 张与其他引用是同一张图") || !strings.Contains(captionText, "依次为导入成功的第 2 张") || !strings.Contains(captionText, "每张图上方标明对应 node_id 与修订") {
		t.Fatalf("caption missing shared/attached ordering: %q", captionText)
	}
	if !strings.Contains(anchorBeforeB, "[导入图 2/3]") ||
		!strings.Contains(anchorBeforeB, "node_id="+res.Items[1].NodeID) ||
		!strings.Contains(anchorBeforeB, "content_revision_id="+revB) ||
		!strings.Contains(anchorBeforeB, "标题：背面 立绘 B") ||
		strings.ContainsAny(anchorBeforeB, "\r\n\t") ||
		!strings.Contains(anchorBeforeB, "来源：wiki.example.com") ||
		!strings.Contains(anchorBeforeB, fmt.Sprintf("尺寸：%dx%d", res.Items[1].Width, res.Items[1].Height)) {
		t.Fatalf("missing or malformed anchor before revB: %q", anchorBeforeB)
	}
	if !strings.Contains(toolText1, revC) || !strings.Contains(toolText1, `"reason":"context_image_byte_limit"`) || strings.Contains(toolText1, revA+`","reason"`) {
		t.Fatalf("images_omitted wrong: %s", toolText1)
	}
	if !slices.Equal(h.boundRevisions(), []string{revB}) {
		t.Fatalf("boundRevisions=%v want [%s]", h.boundRevisions(), revB)
	}

	// 2. Non-visual model -> images_omitted carries model_no_image_input.
	f.service.limits.ImagePreviewTotalBytes = 20 << 20
	nonVisHeld := h.held
	nonVisHeld.Model.Capability.ImageInput = false
	nonVis := &runtimeHandler{service: h.service, scope: h.scope, held: nonVisHeld}
	_, toolTextNoVis := bindWith(nonVis, "")
	if strings.Count(toolTextNoVis, `"reason":"model_no_image_input"`) != 3 {
		t.Fatalf("non-visual omission wrong: %s", toolTextNoVis)
	}

	// 3. Consent without image_preview -> images_omitted carries image_preview_not_authorized.
	if _, err := f.db.Exec(`UPDATE creative_egress_consents SET scope='{"mode":"account_library","data_classes":["text","media_metadata","canvas_metadata"]}' WHERE id=$1`, consent.ID); err != nil {
		t.Fatal(err)
	}
	_, toolTextNoAuth := bindWith(h, "")
	if strings.Count(toolTextNoAuth, `"reason":"image_preview_not_authorized"`) != 3 {
		t.Fatalf("unauthorized preview omission wrong: %s", toolTextNoAuth)
	}
	// Restore image_preview data class.
	if _, err := f.db.Exec(`UPDATE creative_egress_consents SET scope='{"mode":"account_library","data_classes":["text","image_preview","media_metadata","canvas_metadata"]}' WHERE id=$1`, consent.ID); err != nil {
		t.Fatal(err)
	}

	// 4. Bind while nodes exist -> delete canvas nodes BEFORE dispatch Admit -> Admit fails ErrEgressRequired!
	bindWith(h, "")
	if len(h.boundRevisions()) != 3 {
		t.Fatalf("expected 3 bound revisions, got %v", h.boundRevisions())
	}
	canvasNow, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := creativecanvas.Undo(ctx, f.alice, command(t, creativecanvas.UndoInput{
		CanvasID: f.canvasID,
		ChangeID: res.ChangeID,
		ReadSet:  creativecanvas.ReadSetFor(canvasNow),
	})); err != nil {
		t.Fatal(err)
	}
	err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := f.service.admitDispatchConsentInTx(ctx, tx, held, slices.Concat(h.revisions, h.boundRevisions()))
		return err
	})
	if !errors.Is(err, ErrEgressRequired) {
		t.Fatalf("dispatch Admit must reject deleted web-import revision: got %v", err)
	}

	// 5. Next turn's bindMessages sees nodes are gone -> marks image_unreadable and succeeds (boundRevisions empty).
	_, toolTextDeleted := bindWith(h, "")
	if strings.Count(toolTextDeleted, `"reason":"image_unreadable"`) != 3 || len(h.boundRevisions()) != 0 {
		t.Fatalf("deleted nodes next-turn bind wrong: bound=%v text=%s", h.boundRevisions(), toolTextDeleted)
	}
}

type quotaFailImporter struct {
	inner      *creativemedia.WebImageImporter
	failOnCall int
	mu         sync.Mutex
	calls      int
	aborted    int
}

func (q *quotaFailImporter) PrepareWebImage(ctx context.Context, scope store.AccountScope, identity, imageURL, pageURL string, admitInTx creativemedia.WebImageAdmitFunc) (creativemedia.PreparedWebImage, error) {
	q.mu.Lock()
	q.calls++
	n := q.calls
	q.mu.Unlock()
	if n == q.failOnCall {
		return creativemedia.PreparedWebImage{}, creativemedia.ErrQuota
	}
	return q.inner.PrepareWebImage(ctx, scope, identity, imageURL, pageURL, admitInTx)
}

func (q *quotaFailImporter) CommitWebImageInTx(ctx context.Context, tx store.TxAccountScope, p creativemedia.PreparedWebImage, rights creativecontent.RightsDeclarationInput, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
	return q.inner.CommitWebImageInTx(ctx, tx, p, rights, retain)
}

func (q *quotaFailImporter) AbortPreparedWebImage(ctx context.Context, scope store.AccountScope, p creativemedia.PreparedWebImage) error {
	q.mu.Lock()
	q.aborted++
	q.mu.Unlock()
	return q.inner.AbortPreparedWebImage(ctx, scope, p)
}

// Priority Experiment 4:
// Cross-account isolation, mid-download cancellation, execution_epoch takeover
// before Stage 2 canvas commit, and storage ErrQuota immediate abort with
// best-effort release of uncommitted stored imports.
func TestPriorityExperiment4WebImportCrossAccountCancelEpochAndQuota(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	media := newTestMediaService(t)
	pngBytes := testPNGBytes(t, 30, 30, color.RGBA{R: 100, G: 200, B: 150, A: 255})

	opener := &fakeWebImageOpener{
		handler: func(_ context.Context, _ string) (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(pngBytes)), nil
		},
	}
	baseImporter, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})

	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "隔离与失租测试"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Storage ErrQuota on item 2 aborts immediately and releases item 1's stored import.
	qImp := &quotaFailImporter{inner: baseImporter, failOnCall: 2}
	f.service.SetWebImageImporter(qImp)
	h := &runtimeHandler{service: f.service, scope: f.alice, held: held}
	stepQuota := "ccst_" + uuid.NewString()
	raw2 := `{"images":[{"image_url":"https://img.example.com/q1.png"},{"image_url":"https://img.example.com/q2.png"}]}`
	insertToolStep(t, f, run.ID, stepQuota, importWebImagesTool, 1, raw2)
	_, err = h.importWebImages(withToolStep(ctx, stepQuota), raw2)
	var pub creativeops.Public
	if !errors.As(err, &pub) || !strings.Contains(pub.PublicMessage(), "存储空间") {
		t.Fatalf("expected storage quota refusal, got %v", err)
	}
	if qImp.aborted != 1 {
		t.Fatalf("expected item 1 stored import to be aborted on item 2 ErrQuota, aborted=%d", qImp.aborted)
	}
	if n := f.count("creative_nodes", "canvas_id=$1", f.canvasID); n != 0 {
		t.Fatalf("quota-aborted import wrote %d nodes", n)
	}

	// 2. Context cancellation during Stage 1 aborts immediately and releases stored imports.
	cancelCtx, cancel := context.WithCancel(ctx)
	cancelOpener := &fakeWebImageOpener{
		handler: func(callCtx context.Context, rawURL string) (io.ReadCloser, error) {
			if strings.Contains(rawURL, "c2.png") {
				cancel()
				return nil, callCtx.Err()
			}
			return io.NopCloser(bytes.NewReader(pngBytes)), nil
		},
	}
	cancelImp, err := creativemedia.NewWebImageImporter(media, cancelOpener)
	if err != nil {
		t.Fatal(err)
	}
	cancelWrap := &quotaFailImporter{inner: cancelImp}
	f.service.SetWebImageImporter(cancelWrap)
	stepCancel := "ccst_" + uuid.NewString()
	rawCancel := `{"images":[{"image_url":"https://img.example.com/c1.png"},{"image_url":"https://img.example.com/c2.png"}]}`
	insertToolStep(t, f, run.ID, stepCancel, importWebImagesTool, 2, rawCancel)
	if _, err := h.importWebImages(withToolStep(cancelCtx, stepCancel), rawCancel); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	if cancelWrap.aborted != 1 || f.count("creative_nodes", "canvas_id=$1", f.canvasID) != 0 {
		t.Fatalf("cancelled import leaked nodes or did not abort stored item: aborted=%d", cancelWrap.aborted)
	}

	// 3. Stale execution_epoch (another worker took over before Stage 1 begins):
	// Lease pre-check stops immediately with ErrRunState: zero downloads, zero aborts, zero nodes.
	epochWrap := &quotaFailImporter{inner: baseImporter}
	f.service.SetWebImageImporter(epochWrap)
	stepEpoch := "ccst_" + uuid.NewString()
	rawEpoch := `{"images":[{"image_url":"https://img.example.com/e1.png"}]}`
	insertToolStep(t, f, run.ID, stepEpoch, importWebImagesTool, 3, rawEpoch)
	if _, err := f.db.Exec(`UPDATE creative_agent_runs SET execution_epoch=execution_epoch+1 WHERE id=$1`, run.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := h.importWebImages(withToolStep(ctx, stepEpoch), rawEpoch); !errors.Is(err, ErrRunState) {
		t.Fatalf("stale epoch worker was not fenced before download: got %v", err)
	}
	if epochWrap.calls != 0 || epochWrap.aborted != 0 || f.count("creative_nodes", "canvas_id=$1", f.canvasID) != 0 {
		t.Fatalf("stale epoch worker downloaded or wrote nodes: calls=%d aborted=%d", epochWrap.calls, epochWrap.aborted)
	}

	// 4. Cross-account isolation: Bob's prepared image cannot be committed in Alice's tx.
	bobPrepared, err := baseImporter.PrepareWebImage(ctx, f.bob, "bob-cross-account", "https://img.example.com/bob.png", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := baseImporter.CommitWebImageInTx(ctx, tx, bobPrepared, creativecontent.RightsDeclarationInput{}, func(creativecontent.Revision) error { return nil })
		return err
	})
	if err == nil {
		t.Fatal("cross-account CommitWebImageInTx succeeded")
	}
}

// P1-2: Mid-batch storage ErrQuota after 2 fetches and archived-canvas failure
// after 4 fetches both accurately count toward the 32-URL per-run attempt cap
// (while validation/quota refusals that never start Stage 1 count 0).
func TestP12WebImportAttemptQuotaCountsQuotaAndArchivedFailures(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	media := newTestMediaService(t)
	pngBytes := testPNGBytes(t, 20, 20, color.RGBA{R: 120, G: 180, B: 240, A: 255})

	opener := &fakeWebImageOpener{
		handler: func(_ context.Context, _ string) (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(pngBytes)), nil
		},
	}
	baseImporter, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})

	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "配额记账测试"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, scope: f.alice, held: held}

	// Step 1: 3-image batch hits ErrQuota on item 2 (after 2 Stage-1 fetches recorded).
	qImp := &quotaFailImporter{inner: baseImporter, failOnCall: 2}
	f.service.SetWebImageImporter(qImp)
	step1 := "ccst_" + uuid.NewString()
	raw1 := `{"images":[{"image_url":"https://img.example.com/qa1.png"},{"image_url":"https://img.example.com/qa2.png"},{"image_url":"https://img.example.com/qa3.png"}]}`
	insertToolStep(t, f, run.ID, step1, importWebImagesTool, 1, raw1)
	_, err = h.importWebImages(withToolStep(ctx, step1), raw1)
	if err == nil {
		t.Fatal("expected quota failure on step 1")
	}
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := h.publishResultInTx(ctx, tx, publishedCall{
			StepID: step1, CallID: step1 + "_0", Name: importWebImagesTool, Args: raw1,
			Result: `{"success":false,"code":"creative_tool_refused","message":"账号存储空间已达上限"}`, Failed: true, Code: "creative_tool_refused",
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, attempted, err := h.webImportRunUsage(ctx, 2); err != nil || attempted != 2 {
		t.Fatalf("after mid-batch ErrQuota: attempted=%d err=%v, want 2", attempted, err)
	}

	// Step 2: 4-image batch downloads all 4 then fails at Stage 2 because project is archived.
	f.service.SetWebImageImporter(baseImporter)
	if _, err := f.db.Exec(`UPDATE creative_projects SET archived_at=clock_timestamp() WHERE id='ccpj_a'`); err != nil {
		t.Fatal(err)
	}
	step2 := "ccst_" + uuid.NewString()
	raw2 := `{"images":[{"image_url":"https://img.example.com/ar1.png"},{"image_url":"https://img.example.com/ar2.png"},{"image_url":"https://img.example.com/ar3.png"},{"image_url":"https://img.example.com/ar4.png"}]}`
	insertToolStep(t, f, run.ID, step2, importWebImagesTool, 2, raw2)
	_, err = h.importWebImages(withToolStep(ctx, step2), raw2)
	var pub creativeops.Public
	if !errors.As(err, &pub) || !strings.Contains(pub.PublicMessage(), "已归档") {
		t.Fatalf("expected archived refusal, got %v", err)
	}
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := h.publishResultInTx(ctx, tx, publishedCall{
			StepID: step2, CallID: step2 + "_0", Name: importWebImagesTool, Args: raw2,
			Result: `{"success":false,"code":"creative_tool_refused","message":"项目已归档"}`, Failed: true, Code: "creative_tool_refused",
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE creative_projects SET archived_at=NULL WHERE id='ccpj_a'`); err != nil {
		t.Fatal(err)
	}
	if _, attempted, err := h.webImportRunUsage(ctx, 3); err != nil || attempted != 6 {
		t.Fatalf("after ErrQuota(2)+ErrArchived(4): attempted=%d err=%v, want 6", attempted, err)
	}

	// Step 3: validation refusal before Stage 1 records 0 attempts.
	step3 := "ccst_" + uuid.NewString()
	insertToolStep(t, f, run.ID, step3, importWebImagesTool, 3, `{"images":[]}`)
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := h.publishResultInTx(ctx, tx, publishedCall{
			StepID: step3, CallID: step3 + "_0", Name: importWebImagesTool, Args: `{"images":[]}`,
			Result: `{"success":false,"code":"creative_tool_refused","fields":["images"]}`, Failed: true, Code: "creative_tool_refused",
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, attempted, err := h.webImportRunUsage(ctx, 4); err != nil || attempted != 6 {
		t.Fatalf("validation refusal must count 0: attempted=%d err=%v, want 6", attempted, err)
	}

	// Seed 24 more attempts (total 30) -> a 3-item batch exceeds 32 and is refused.
	for ord := int64(4); ord <= 6; ord++ {
		sid := "ccst_" + uuid.NewString()
		insertToolStep(t, f, run.ID, sid, importWebImagesTool, ord, raw2)
		outBytes, _ := json.Marshal(toolProjection{
			Result:                    `{"success":false,"code":"creative_tool_refused"}`,
			WebImportAttempted:        8,
			WebImportAttemptedIndices: []int{0, 1, 2, 3, 4, 5, 6, 7},
		})
		if _, err := f.db.Exec(`UPDATE creative_agent_steps SET state='failed', output=$2 WHERE id=$1`, sid, outBytes); err != nil {
			t.Fatal(err)
		}
	}
	stepCap := "ccst_" + uuid.NewString()
	insertToolStep(t, f, run.ID, stepCap, importWebImagesTool, 7, raw1)
	_, err = h.importWebImages(withToolStep(ctx, stepCap), raw1)
	if !errors.As(err, &pub) || !strings.Contains(pub.PublicMessage(), "32") {
		t.Fatalf("expected 32-URL attempt cap refusal (30+3>32), got %v", err)
	}
}

// P1-3: Interleaved 2-worker takeover on the same import_web_images step:
// Worker A prepares item 0 -> Worker B takes over run lease -> Worker B takes
// over item 0 (bumping media epoch) and prepares item 1 -> evicted Worker A
// stops before item 1 (ErrRunState), AND even a late Stage 2 + AbortPreparedWebImage
// from Worker A cannot poison Worker B -> Worker B commits cleanly with zero
// ErrEpoch and exact expected canvas nodes.
func TestP13WebImportInterleavedWorkerTakeover(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	media := newTestMediaService(t)
	pngA := testPNGBytes(t, 32, 32, color.RGBA{R: 200, G: 80, B: 80, A: 255})
	pngB := testPNGBytes(t, 32, 32, color.RGBA{R: 80, G: 200, B: 80, A: 255})

	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "双 worker 交错接管"})
	if err != nil {
		t.Fatal(err)
	}
	heldA, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	stepID := "ccst_" + uuid.NewString()
	args := `{"group_title":"交错接管","images":[{"image_url":"https://img.example.com/takeover-0.png"},{"image_url":"https://img.example.com/takeover-1.png"}]}`
	insertToolStep(t, f, run.ID, stepID, importWebImagesTool, 1, args)
	// Seed a valid checkpoint so SweepRuns requeues the expired lease rather
	// than ending the run with creative_checkpoint_missing (control.go:502).
	ckptPayload := []byte("{}")
	if _, err := f.db.Exec(`INSERT INTO creative_agent_checkpoints
		(id,account_id,run_id,runtime_version,serializer_version,registry_digest,skill_catalog_digest,execution_epoch,revision,model_step_id,journal,payload,payload_digest,created_at,updated_at,retained_until)
		VALUES ($1,'agent-a',$2,$3,$4,'test','test',$5,1,$6,'{}'::jsonb,$7,$8,now(),now(),now()+interval '1 hour')`,
		"cccp_"+uuid.NewString(), run.ID, checkpointRuntime, checkpointSerializer, heldA.Epoch, stepID, ckptPayload, digestBytes(ckptPayload)); err != nil {
		t.Fatal(err)
	}

	opener := &fakeWebImageOpener{
		handler: func(_ context.Context, rawURL string) (io.ReadCloser, error) {
			if strings.Contains(rawURL, "takeover-0") {
				return io.NopCloser(bytes.NewReader(pngA)), nil
			}
			return io.NopCloser(bytes.NewReader(pngB)), nil
		},
	}
	importer, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})
	f.service.SetWebImageImporter(importer)

	// 1. Worker A prepares item 0 (media epoch=1) under heldA.
	admitA := func(ctx context.Context, tx store.TxAccountScope) error {
		_, err := f.service.admitRunConsentInTx(ctx, tx, heldA)
		return err
	}
	identity0 := fmt.Sprintf("%s/%s/0", run.ID, stepID)
	pA0, err := importer.PrepareWebImage(ctx, f.alice, identity0, "https://img.example.com/takeover-0.png", "", admitA)
	if err != nil {
		t.Fatalf("worker A prepare item 0: %v", err)
	}

	// 2. Worker A's lease expires -> SweepRuns requeues -> Worker B claims takeover (epoch bumped, new claim token).
	if _, err := f.db.Exec(`UPDATE creative_agent_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1`, run.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.SweepRuns(ctx, f.alice, 10); err != nil {
		t.Fatal(err)
	}
	heldB, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatalf("worker B claimRun: %v", err)
	}
	if heldB.Epoch <= heldA.Epoch || heldB.Token == heldA.Token {
		t.Fatalf("takeover did not rotate epoch/token: A=%+v B=%+v", heldA, heldB)
	}

	// 3. Evicted Worker A tries importWebImages -> lease pre-check rejects immediately with ErrRunState (0 extra downloads).
	downloadsBeforeEvicted := opener.count()
	hA := &runtimeHandler{service: f.service, scope: f.alice, held: heldA}
	if _, err := hA.importWebImages(withToolStep(ctx, stepID), args); !errors.Is(err, ErrRunState) {
		t.Fatalf("evicted worker A not stopped with ErrRunState: %v", err)
	}
	if opener.count() != downloadsBeforeEvicted {
		t.Fatalf("evicted worker A still performed downloads: before=%d after=%d", downloadsBeforeEvicted, opener.count())
	}

	// 4. Worker B takes over item 0 (bumps media epoch=2) and prepares item 1.
	admitB := func(ctx context.Context, tx store.TxAccountScope) error {
		_, err := f.service.admitRunConsentInTx(ctx, tx, heldB)
		return err
	}
	pB0, err := importer.PrepareWebImage(ctx, f.alice, identity0, "https://img.example.com/takeover-0.png", "", admitB)
	if err != nil {
		t.Fatalf("worker B takeover item 0: %v", err)
	}
	pB1, err := importer.PrepareWebImage(ctx, f.alice, fmt.Sprintf("%s/%s/1", run.ID, stepID), "https://img.example.com/takeover-1.png", "", admitB)
	if err != nil {
		t.Fatalf("worker B prepare item 1: %v", err)
	}

	// 5. Evicted Worker A attempts late Stage 2 AND late AbortPreparedWebImage(pA0):
	//    Stage 2 Guard fails ErrRunState; late AbortPreparedWebImage(pA0) is fenced by epoch=2!
	var stepCreatedAt time.Time
	if err := f.db.QueryRow(`SELECT created_at FROM creative_agent_steps WHERE id=$1`, stepID).Scan(&stepCreatedAt); err != nil {
		t.Fatal(err)
	}
	payloadRaw, _ := json.Marshal(creativecanvas.PlaceWebImagesCommandPayload{
		CanvasID:    f.canvasID,
		GroupNodeID: webImportGroupNodeID(run.ID, stepID),
		GroupTitle:  "交错接管",
		StepID:      stepID,
		Items: []creativecanvas.FrozenWebImageSpec{
			{Index: 0, ImageURL: "https://img.example.com/takeover-0.png", NodeID: webImportItemNodeID(run.ID, stepID, 0)},
			{Index: 1, ImageURL: "https://img.example.com/takeover-1.png", NodeID: webImportItemNodeID(run.ID, stepID, 1)},
		},
	})
	cmdA := creativeops.Command{
		OperationID: webImportOperationID(run.ID, stepID),
		CreatedAt:   stepCreatedAt.UTC(),
		Payload:     payloadRaw,
		Guard: func(ctx context.Context, tx store.TxAccountScope, _ string, _ creativeops.Command) error {
			return admitA(ctx, tx)
		},
	}
	if _, err := creativecanvas.PlaceWebImages(ctx, f.alice, cmdA, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return importer.CommitWebImageInTx(ctx, tx, pA0, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
	}); !errors.Is(err, ErrRunState) {
		t.Fatalf("evicted worker A Stage 2 not rejected with ErrRunState: %v", err)
	}
	if err := importer.AbortPreparedWebImage(ctx, f.alice, pA0); err != nil {
		t.Fatalf("stale abort returned unexpected error: %v", err)
	}

	// 6. Worker B commits Stage 2 cleanly with ZERO ErrEpoch and exact expected 3 canvas nodes!
	cmdB := cmdA
	cmdB.Guard = func(ctx context.Context, tx store.TxAccountScope, _ string, _ creativeops.Command) error {
		return admitB(ctx, tx)
	}
	if _, err := creativecanvas.PlaceWebImages(ctx, f.alice, cmdB, creativecanvas.PlaceWebImagesRunOutcome{
		Commits: map[int]creativecanvas.WebImageCommitFunc{
			0: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return importer.CommitWebImageInTx(ctx, tx, pB0, creativecontent.RightsDeclarationInput{}, retain)
			},
			1: func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
				return importer.CommitWebImageInTx(ctx, tx, pB1, creativecontent.RightsDeclarationInput{}, retain)
			},
		},
	}); err != nil {
		t.Fatalf("worker B Stage 2 commit failed after worker A stale abort: %v", err)
	}
	canvasAfter, err := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if len(canvasAfter.Nodes) != 3 {
		t.Fatalf("expected 3 nodes (1 group + 2 images) after worker B commit, got %d", len(canvasAfter.Nodes))
	}
}

// P1-4 & P1-6:
// (a) 8 images each with a 1,000-Chinese-character page_url (whose raw
//
//	percent-encoded URLs would exceed creativeops's 64 KiB receipt limit)
//	must commit cleanly without rollback, preserving all 8 node_id &
//	content_revision_id entries.
//
// (b) All-failed batch containing a malformed URL with userinfo credentials
//
//	must return "[invalid_url]" and never echo credentials.
func TestP14P16WebImportEightLongCJKPageURLsAndMalformedCredentialURL(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	media := newTestMediaService(t)
	pngBytes := testPNGBytes(t, 24, 24, color.RGBA{R: 90, G: 130, B: 210, A: 255})

	opener := &fakeWebImageOpener{
		handler: func(_ context.Context, rawURL string) (io.ReadCloser, error) {
			if strings.Contains(rawURL, "%zz") {
				return nil, &creativemedia.WebImageError{Reason: creativemedia.WebImageReasonUnsupportedURL}
			}
			return io.NopCloser(bytes.NewReader(pngBytes)), nil
		},
	}
	importer, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})
	f.service.SetWebImageImporter(importer)

	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "长中文URL与畸形凭据测试"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, scope: f.alice, held: held}

	// (a) 8 images each with a 1,000-Chinese-character page_url.
	cjkPath := strings.Repeat("角色设定", 250) // 1,000 Chinese runes (~9,000 bytes percent-encoded!)
	imgs := make([]map[string]string, webImportMaxPerBatch)
	for i := range imgs {
		imgs[i] = map[string]string{
			"image_url": fmt.Sprintf("https://img.example.com/cjk-%d.png", i),
			"page_url":  fmt.Sprintf("https://wiki.example.com/%s/%d", cjkPath, i),
			"title":     fmt.Sprintf("候选%d", i+1),
		}
	}
	rawCJK, err := json.Marshal(map[string]any{"group_title": "长中文来源页", "images": imgs})
	if err != nil {
		t.Fatal(err)
	}
	stepCJK := "ccst_" + uuid.NewString()
	insertToolStep(t, f, run.ID, stepCJK, importWebImagesTool, 1, string(rawCJK))
	outCJK, err := h.importWebImages(withToolStep(ctx, stepCJK), string(rawCJK))
	if err != nil {
		t.Fatalf("8x1000-CJK page_url import failed (64 KiB receipt rollback?): %v", err)
	}
	if len(outCJK) >= 64<<10 {
		t.Fatalf("receipt exceeded 64 KiB: %d bytes", len(outCJK))
	}
	var resCJK creativecanvas.PlaceWebImagesResult
	if err := json.Unmarshal([]byte(outCJK), &resCJK); err != nil {
		t.Fatal(err)
	}
	if resCJK.ImportedCount != webImportMaxPerBatch || len(resCJK.Items) != webImportMaxPerBatch {
		t.Fatalf("unexpected CJK batch result: imported=%d items=%d", resCJK.ImportedCount, len(resCJK.Items))
	}
	for i, item := range resCJK.Items {
		if item.Status != "imported" || item.NodeID == "" || item.ContentRevisionID == "" {
			t.Fatalf("item %d lost node_id/content_revision_id: %+v", i, item)
		}
	}

	// (b) All-failed batch with malformed credential URL must never echo credentials.
	stepBad := "ccst_" + uuid.NewString()
	rawBad := `{"images":[{"image_url":"https://alice:supersecret@img.example.com/%zz?token=99"}]}`
	insertToolStep(t, f, run.ID, stepBad, importWebImagesTool, 2, rawBad)
	_, err = h.importWebImages(withToolStep(ctx, stepBad), rawBad)
	var refusal *structuredRefusal
	if !errors.As(err, &refusal) {
		t.Fatalf("expected structuredRefusal for all-failed malformed URL, got %v", err)
	}
	for _, secret := range []string{"alice", "supersecret", "token=99"} {
		if strings.Contains(refusal.result, secret) {
			t.Fatalf("all-failed refusal leaked %q: %s", secret, refusal.result)
		}
	}
	if !strings.Contains(refusal.result, creativecontent.WebURLInvalidPlaceholder) {
		t.Fatalf("all-failed refusal missing %q placeholder: %s", creativecontent.WebURLInvalidPlaceholder, refusal.result)
	}
}

func TestWebImportImageItemsAndAnchorBindingPure(t *testing.T) {
	longTitle := "  官方\r\n立绘\t正视图\x00" + strings.Repeat("字", 60)
	longTitleJSON, err := json.Marshal(longTitle)
	if err != nil {
		t.Fatal(err)
	}
	toolJSON := `{
		"imported_count": 2,
		"group_node_id": "cwnode_grp",
		"change_id": "cwchg_1",
		"items": [
			{"status":"failed","reason":"http_error","image_url":"https://bad.example.com/0.png"},
			{"status":"imported","node_id":"cwnode_n1","content_revision_id":"ccrv_1","title":` + string(longTitleJSON) + `,"page_url":"https://Wiki.BiliGame.com/ys/page?secret=1#frag","image_url":"https://cdn.example.com/1.png?sig=x","width":1024,"height":1536},
			{"status":"failed","reason":"refused_address","image_url":"http://127.0.0.1/2.png"},
			{"status":"imported","node_id":"cwnode_n2","content_revision_id":"ccrv_2","image_url":"https://CDN.Official.Example/back.png?token=abc","width":0,"height":0}
		]
	}`
	toolMsg := schema.ToolMessage(toolJSON, "imp_1")
	items := webImportImageItems(toolMsg, importWebImagesTool)
	if len(items) != 2 {
		t.Fatalf("len(items)=%d want 2: %+v", len(items), items)
	}
	// Enrich item 2 title from tool call arguments (preserving request index 3 after failed items 0 & 2).
	rawArgs := `{"images":[
		{"image_url":"https://bad.example.com/0.png","title":"failed-0"},
		{"image_url":"https://cdn.example.com/1.png","title":"arg-title-ignored-when-result-has-title"},
		{"image_url":"http://127.0.0.1/2.png","title":"failed-2"},
		{"image_url":"https://CDN.Official.Example/back.png","title":"背面\n\t三视图\r参考"}
	]}`
	enrichWebImportTitles(items, rawArgs)

	// Verify title sanitization & clamping on item 0, and request-index-aligned enrichment on item 1.
	if strings.ContainsAny(items[0].Title, "\r\n\t\x00") {
		t.Fatalf("item 0 title kept control chars: %q", items[0].Title)
	}
	if !strings.HasPrefix(items[0].Title, "官方 立绘 正视图") || utf8.RuneCountInString(items[0].Title) != webImportAnchorTitleRunes {
		t.Fatalf("item 0 title unexpected: %q (runes=%d)", items[0].Title, utf8.RuneCountInString(items[0].Title))
	}
	if items[0].SourceHost != "wiki.biligame.com" {
		t.Fatalf("item 0 host=%q want wiki.biligame.com", items[0].SourceHost)
	}
	if items[1].Title != "背面 三视图 参考" || items[1].SourceHost != "cdn.official.example" {
		t.Fatalf("item 1 mismatch: %+v", items[1])
	}
	if gotIDs := webImportImageIDs(toolMsg, importWebImagesTool); !slices.Equal(gotIDs, []string{"ccrv_1", "ccrv_2"}) {
		t.Fatalf("webImportImageIDs=%v want [ccrv_1 ccrv_2]", gotIDs)
	}

	// Bind with testImageReader and verify 1-to-1 [导入图 k/N] anchor immediately precedes each BlockImageInput.
	svc := &Service{
		limits: Limits{
			ImagePreviewCount:      8,
			ImagePreviewBytes:      1 << 20,
			ImagePreviewTotalBytes: 2 << 20,
		},
		images: testImageReader{},
	}
	var held claim
	held.Model.Capability.ImageInput = true
	h := &runtimeHandler{
		service: svc,
		held:    held,
	}
	gwTool := llmgateway.Message{
		Role:   llmgateway.RoleTool,
		Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: toolJSON}},
	}
	readable := map[string]bool{"ccrv_1": true, "ccrv_2": true}
	seen := map[string]bool{}
	var total int64
	blocks, caption, bound, err := h.bindWebImportImages(t.Context(), items, readable, true, false, 1<<20, seen, &total, &gwTool)
	if err != nil {
		t.Fatalf("bindWebImportImages: %v", err)
	}
	if !slices.Equal(bound, []string{"ccrv_1", "ccrv_2"}) {
		t.Fatalf("bound=%v want [ccrv_1 ccrv_2]", bound)
	}
	if caption != "依次为导入成功的第 1、2 张" {
		t.Fatalf("caption=%q", caption)
	}
	if len(blocks) != 4 {
		t.Fatalf("expected 4 blocks (2x [text anchor + image]), got %d: %+v", len(blocks), blocks)
	}
	if blocks[0].Kind != llmgateway.BlockText || blocks[1].Kind != llmgateway.BlockImageInput || blocks[1].Image.RevisionID != "ccrv_1" {
		t.Fatalf("pair 1 mismatch: %+v %+v", blocks[0], blocks[1])
	}
	wantAnchor1Prefix := "[导入图 1/2] node_id=cwnode_n1 | content_revision_id=ccrv_1 | 标题：官方 立绘 正视图"
	if !strings.HasPrefix(blocks[0].Text, wantAnchor1Prefix) ||
		!strings.HasSuffix(blocks[0].Text, " | 来源：wiki.biligame.com | 尺寸：1024x1536") ||
		strings.Contains(blocks[0].Text, "secret=1") || strings.Contains(blocks[0].Text, "/ys/page") {
		t.Fatalf("anchor 1 unexpected: %q", blocks[0].Text)
	}
	if blocks[2].Kind != llmgateway.BlockText || blocks[3].Kind != llmgateway.BlockImageInput || blocks[3].Image.RevisionID != "ccrv_2" {
		t.Fatalf("pair 2 mismatch: %+v %+v", blocks[2], blocks[3])
	}
	wantAnchor2 := "[导入图 2/2] node_id=cwnode_n2 | content_revision_id=ccrv_2 | 标题：背面 三视图 参考 | 来源：cdn.official.example"
	if blocks[2].Text != wantAnchor2 {
		t.Fatalf("anchor 2=%q want %q", blocks[2].Text, wantAnchor2)
	}
	if strings.Contains(gwTool.Blocks[0].Text, "images_omitted") {
		t.Fatalf("unexpected images_omitted on fully bound tool msg: %s", gwTool.Blocks[0].Text)
	}

	// Verify shared + attached caption ordering stays intact when item 1 is already seen.
	seen2 := map[string]bool{"ccrv_1": true}
	var total2 int64
	gwTool2 := llmgateway.Message{
		Role:   llmgateway.RoleTool,
		Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: toolJSON}},
	}
	blocks2, caption2, bound2, err := h.bindWebImportImages(t.Context(), items, readable, true, false, 1<<20, seen2, &total2, &gwTool2)
	if err != nil {
		t.Fatalf("bindWebImportImages shared: %v", err)
	}
	if !slices.Equal(bound2, []string{"ccrv_2"}) || len(blocks2) != 2 || blocks2[0].Text != wantAnchor2 || blocks2[1].Image.RevisionID != "ccrv_2" {
		t.Fatalf("shared bind mismatch: bound=%v blocks=%+v", bound2, blocks2)
	}
	if !strings.Contains(caption2, "依次为导入成功的第 2 张") || !strings.Contains(caption2, "第 1 张与其他引用是同一张图") {
		t.Fatalf("shared caption=%q", caption2)
	}
}
