package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type contrastImages map[string]int64

func (s contrastImages) AgentImage(ctx context.Context, scope store.AccountScope, id string, limit int64) (*llmgateway.ImageInput, error) {
	h, err := (testImageReader{}).AgentImage(ctx, scope, id, limit)
	h.ByteSize = min(s[id], limit)
	h.PixelWidth, h.PixelHeight = 1300, 1300
	if h.ByteSize < s[id] {
		h.PixelWidth, h.PixelHeight = 650, 650
	}
	h.Digest = digestBytes([]byte(fmt.Sprint(id, h.ByteSize)))
	return h, err
}

func visualFixture(t *testing.T, sizes ...int64) (*runtimeHandler, []string) {
	t.Helper()
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	ids := make([]string, len(sizes))
	reader := contrastImages{}
	for i, n := range sizes {
		ids[i] = f.mediaRevision(f.alice, "image", "image/png")
		reader[ids[i]] = n
	}
	f.service.SetImageReader(reader)
	var refs []ContentRef
	for _, id := range ids {
		refs = append(refs, ContentRef{RevisionID: id, Role: "input"})
	}
	appendLookupMessage(t, f, c.ID, refs, "视觉对照")
	consent := contextConsent(t, f, c.ID, ids...)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "对照右手位置"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	return &runtimeHandler{service: f.service, scope: f.alice, held: held, revisions: ids}, ids
}

func visualRead(key, id string, x int) []*schema.Message {
	return []*schema.Message{
		{Role: schema.Assistant, ToolCalls: []schema.ToolCall{{ID: key, Function: schema.FunctionCall{Name: inspectImageTool, Arguments: `{"view":"composite"}`}}}},
		schema.ToolMessage(fmt.Sprintf(`{"document_id":"doc","rendered_revision":"2","image_revision_id":%q,"rect":{"x":%d,"y":500,"width":1300,"height":1300}}`, id, x), key),
	}
}

func visualBind(t *testing.T, h *runtimeHandler, source []*schema.Message) []llmgateway.Message {
	t.Helper()
	msgs := make([]llmgateway.Message, len(source))
	for i, m := range source {
		msgs[i] = llmgateway.Message{Role: llmgateway.Role(m.Role), ToolCallID: m.ToolCallID, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: m.Content}}}
	}
	bound, err := h.bindMessages(t.Context(), source, msgs)
	if err != nil {
		t.Fatal(err)
	}
	return bound
}

func TestVisualContinuityUnevenBudget(t *testing.T) {
	h, ids := visualFixture(t, 187232, 5287889)
	for _, reverse := range []bool{false, true} {
		a, b := visualRead("wide", ids[0], 0), visualRead("detail", ids[1], 1000)
		if reverse {
			a, b = b, a
		}
		source := append(a, b...)
		bound := visualBind(t, h, source)
		var sizes []int64
		for _, m := range bound {
			for _, b := range m.Blocks {
				if b.Image != nil {
					sizes = append(sizes, b.Image.ByteSize)
				}
			}
		}
		if len(sizes) != 2 || sizes[0]+sizes[1] != 5475121 {
			t.Errorf("两图可放下，实发 %v", sizes)
		}
		h.service.limits.ImagePreviewCount = 1
		before, _ := json.Marshal(source)
		limited := visualBind(t, h, source)
		after, _ := json.Marshal(source)
		if string(before) != string(after) {
			t.Error("组装改变了原始工具结果")
		}
		raw, _ := json.Marshal(limited)
		if !strings.Contains(string(raw), "capacity") {
			t.Error("未交代缺图原因")
		}
		h.service.limits.ImagePreviewCount = 2
	}
}

func TestVisualContinuityStoredGrids(t *testing.T) {
	source := visualRead("detail", "same", 1000)
	p := newObservation("run", source[1], inspectImageTool, "", 0)
	other := newObservation("run", visualRead("elsewhere", "same", 2000)[1], inspectImageTool, "", 0)
	var grids []string
	for _, size := range []int{1300, 650} {
		img := &llmgateway.ImageInput{RevisionID: "same", Digest: "pixels", ByteSize: int64(size * size), PixelWidth: size, PixelHeight: size}
		views := []viewReceipt{p.attached(img), other.attached(img)}
		if views[0].Grid == views[1].Grid || views[0].Ref == views[1].Ref {
			t.Fatal("two locations collapsed")
		}
		blocks := []llmgateway.Block{receiptBlock(views), {Kind: llmgateway.BlockImageInput, Image: img}}
		data, err := json.Marshal(llmgateway.ChatRequest{Messages: []llmgateway.Message{{Role: llmgateway.RoleUser, Blocks: blocks}}})
		if err != nil {
			t.Fatal(err)
		}
		var stored llmgateway.ChatRequest
		if err = json.Unmarshal(data, &stored); err != nil {
			t.Fatal(err)
		}
		if stored.Messages[0].Blocks[1].Image.PixelWidth != 0 {
			t.Fatal("transient dimensions accidentally persisted")
		}
		v, ok := recordedView(stored.Messages, views[0].Grid)
		if !ok || v.Width != size || v.Height != size || v.Rect == nil || v.Rect.X != 1000 || v.Rect.Y != 500 || v.bytes != img.ByteSize {
			t.Fatalf("grid not recovered: %+v", v)
		}
		grids = append(grids, v.Grid)
		for _, tc := range []struct{ u, v, x, y int }{{325, 325, 1000 + 325*1300/size, 500 + 325*1300/size}, {size * 2 / 13, size * 9 / 26, 1200, 950}} {
			if v.Rect.X+tc.u*v.Rect.Width/v.Width != tc.x || v.Rect.Y+tc.v*v.Rect.Height/v.Height != tc.y {
				t.Fatal(v, tc)
			}
		}
		stored.Messages[0].Blocks[1].Image.Digest = "other"
		if _, ok := recordedView(stored.Messages, v.Grid); ok {
			t.Error("substituted attachment trusted")
		}
		stored.Messages[0].Blocks = blocks[:1]
		if _, ok := recordedView(stored.Messages, v.Grid); ok {
			t.Error("plain text trusted")
		}
		if _, ok := recordedView([]llmgateway.Message{{Role: llmgateway.RoleTool, Blocks: blocks}}, v.Grid); ok {
			t.Error("tool text trusted")
		}
	}
	if grids[0] == grids[1] {
		t.Error("reused grid across dimensions")
	}
}

func TestVisualContinuityRecallThroughGateway(t *testing.T) {
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	f.service.SetImageReader(positionedImages{})
	f.service.limits.ImagePreviewCount = 2
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	ids := []string{f.mediaRevision(f.alice, "image", "image/png"), f.mediaRevision(f.alice, "image", "image/png"), f.mediaRevision(f.alice, "image", "image/png")}
	consent := contextConsent(t, f, c.ID, ids...)
	appendLookupMessage(t, f, c.ID, []ContentRef{{RevisionID: ids[2], Role: "input"}}, "旧参考 C")
	var turns []llmgateway.ProviderRequest
	var a string
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		turns = append(turns, r)
		var views receiptGroup
		for _, m := range r.Chat.Messages {
			for _, b := range m.Blocks {
				var g receiptGroup
				if strings.HasPrefix(b.Text, `{"views":`) && json.Unmarshal([]byte(b.Text), &g) == nil {
					views.Views = append(views.Views, g.Views...)
				}
			}
		}
		pick := func(id string) viewReceipt {
			for _, v := range views.Views {
				if strings.Contains(v.Source, id) {
					return v
				}
			}
			return viewReceipt{}
		}
		if n == 1 {
			return scriptedResult(r, sceneCall("read", readAssetTool, map[string]any{"content_revision_id": ids[2], "offset": 0, "limit": 8192})), nil
		}
		switch n - 1 {
		case 1:
			a = pick(ids[0]).Grid

			if a == "" || pick(ids[1]).Grid == "" || pick(ids[2]).Reason != "capacity" {
				return scriptedResult(r), nil
			}
			return scriptedResult(r, sceneCall("compare", "recall_views", map[string]any{"refs": []string{pick(ids[1]).Grid, pick(ids[2]).Ref}})), nil
		case 2:
			return scriptedResult(r, sceneCall("previous", "recall_views", map[string]any{"refs": []string{a}})), nil
		case 3:
			return scriptedResult(r, sceneCall("invalid", "recall_views", map[string]any{"refs": []string{"O_unknown"}})), nil
		}
		return scriptedResult(r), nil
	}
	// Most recent two attachments appear first. C has only a source receipt.
	var parts []InstructionSegment
	for i := 1; i >= 0; i-- {
		parts = append(parts, InstructionSegment{Type: "content_ref", ContentRevisionID: ids[i]})
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, parts...)
	if err != nil {
		t.Fatal(err)
	}
	done := f.resume(run.ID)
	if len(turns) != 5 || done.State != RunSucceeded {
		t.Fatalf("turns=%d state=%s code=%s", len(turns), done.State, done.ErrorCode)
	}
	var actual []string
	for _, m := range turns[2].Chat.Messages {
		for _, b := range m.Blocks {
			if b.Image != nil {
				actual = append(actual, b.Image.RevisionID)
			}
		}
	}
	if len(actual) != 2 || actual[0] != ids[1] || actual[1] != ids[2] {
		t.Fatalf("failed joint recall %v: %v", actual, lastTool(turns[2]))
	}
	if _, ok := recordedView(turns[3].Chat.Messages, a); !ok {
		t.Fatalf("original grid not restored: %v", lastTool(turns[3]))
	}
	if lastTool(turns[4])["code"] != "creative_tool_refused" {
		t.Fatal(lastTool(turns[4]))
	}
	if f.service.registeredToolRefs()["recall_views@1"] {
		t.Fatal("private runtime tool leaked to skill catalog")
	}
}

func TestVisualContinuityPageResume(t *testing.T) {
	for _, count := range []int{2, 1} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			f, c, doc, node := setupImageHint(t, true)
			f.service.SetImageReader(positionedImages{})
			f.service.EnableImagePages()
			f.service.limits.ImagePreviewCount = count
			overview := f.mediaRevision(f.alice, "image", "image/png")
			cols := []string{"document_id", "rendered_revision", "preview_content_revision_id"}
			if err := f.alice.Upsert(t.Context(), "creative_image_document_previews", cols, []string{"account_id", "document_id"}, cols[1:], doc, 2, overview); err != nil {
				t.Fatal(err)
			}
			read := sceneCall("overview", readImageDocTool, map[string]any{"document_id": doc, "include_preview": true})
			inspect := sceneCall("detail", inspectImageTool, map[string]any{"document_id": doc, "view": "composite", "based_on_revision": "2", "rect": map[string]int{"x": 30, "y": 50, "width": 800, "height": 600}})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
				imageTurn(read), imageTurn(inspect), imageTurn(sceneCall("other", readCanvasTool, map[string]any{"offset": 0, "limit": 10})),
				imageTurn(imageCall("rename", doc, "2", imageRenameLayer("已核对"))),
			}}
			run := imageRun(t, f, c, doc, s)
			if run.State != RunWaitingClient {
				t.Fatal(run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
			}
			job := imageClaim(t, f, doc, "test")
			detail, upload := stageInspection(t, f, doc, node, job)
			result, err := f.service.CompleteImagePage(t.Context(), f.alice, img.TileUploads{}, job.ID, pageAnswer(job, "test", `{"upload_id":"`+upload+`"}`))
			if err != nil || result.State != taskSucceeded {
				t.Fatal(err, result.State)
			}
			done := f.resume(run.ID)
			if done.State != RunSucceeded || imageRevision(t, f, doc) != 3 {
				t.Fatal(done.State, done.ErrorCode, lastTool(s.request(len(s.seen))))
			}
			for _, n := range []int{3, 4} {
				images := map[string]int{}
				for _, m := range s.request(n).Chat.Messages {
					for _, b := range m.Blocks {
						if b.Image != nil {
							images[b.Image.RevisionID]++
						}
						if m.Role == llmgateway.RoleTool && strings.Contains(b.Text, `"views":`) {
							t.Fatal("delivery changed read digest")
						}
					}
				}
				if len(images) != count || images[detail] != 1 || images[overview] != count-1 {
					t.Fatalf("turn %d attachments: %v", n, images)
				}
			}
			if f.count("creative_image_agent_reads", "run_id=$1 AND delivered_by IS NOT NULL", run.ID) == 0 {
				t.Error("lost original projection")
			}
		})
	}
}

func TestVisualContinuitySceneSources(t *testing.T) {
	src := visualRead("view", "render", 300)
	src[1].Content = `{"image_revision_id":"render","scene_revision":6,"render_capability":{"degraded":true},"exposure":1.25}`
	prior := map[string]bool{}
	for _, args := range []string{`{"camera_object_id":"A","frame":0}`, `{"camera_object_id":"A","frame":24}`, `{"camera_object_id":"A","frame":24,"mode":"lit"}`, `{"camera_object_id":"A","frame":24,"mode":"lit","depth_of_field":true}`, `{"camera_object_id":"B","frame":24,"mode":"lit","depth_of_field":true}`, `{"preset":"top"}`} {
		v := newObservation("run", src[1], renderViewTool, args, 0)
		if v.Rect != nil || prior[v.Ref] || !strings.Contains(v.Source, "degraded") || !strings.Contains(v.Source, "exposure=1.25") {
			t.Fatal(v)
		}
		prior[v.Ref] = true
	}
}

func TestVisualContinuityRecallInput(t *testing.T) {
	for _, raw := range []string{`{}`, `{"refs":null}`, `{"refs":[]}`, `{"refs":["a","a"]}`, `{"refs":["a"],"allow":true}`, `{"refs":[""]}`, `{"refs":[null]}`, `{"refs":["观察"]}`, `{"refs":["1","2","3","4","5","6","7","8","9"]}`} {
		if _, err := parseViewRefs(raw); err == nil {
			t.Fatal(raw)
		}
	}
}

func TestVisualContinuityTransportAndOldGrid(t *testing.T) {
	h, ids := visualFixture(t, 3209605, 5287815)
	detail := visualRead("right", ids[1], 1000)
	original := visualBind(t, h, detail)
	get := func(messages []llmgateway.Message) (*llmgateway.ImageInput, viewReceipt) {
		t.Helper()
		var total int64
		var img *llmgateway.ImageInput
		var v viewReceipt
		for _, m := range messages {
			for i, b := range m.Blocks {
				if b.Image != nil {
					total += b.Image.ByteSize
					if b.Image.RevisionID == ids[1] {
						img = b.Image
						var g receiptGroup
						if err := json.Unmarshal([]byte(m.Blocks[i-1].Text), &g); err != nil {
							t.Fatal(err)
						}
						v = g.Views[0]
					}
				}
			}
		}
		if img == nil || total > promptImageBytes {
			t.Fatal(total, img)
		}
		return img, v
	}
	img, v := get(original)
	if v.Width != 1300 {
		t.Fatal(v)
	}
	combined := append(visualRead("wide", ids[0], 0), detail...)
	both := visualBind(t, h, combined)
	small, v2 := get(both)
	if v.Ref != v2.Ref || v.Grid == v2.Grid || v2.Width != 650 || small.ByteSize >= img.ByteSize {
		t.Fatal(v, v2)
	}
	if old, ok := recordedView(original, v.Grid); !ok || old.Width != 1300 {
		t.Fatal(old)
	}
	if _, ok := recordedView(both, v.Grid); ok {
		t.Fatal("old grid falsely attached")
	}
	h.held.Model.Capability.ImageInput = false
	missing, _ := json.Marshal(visualBind(t, h, combined))
	if !strings.Contains(string(missing), "model_unsupported") || strings.Contains(string(missing), "attached") {
		t.Fatal("text-only model claimed images")
	}
}

func TestVisualContinuityRepeatedViews(t *testing.T) {
	h, ids := visualFixture(t, 187232, 5287889)
	h.service.limits.ImagePreviewCount = 2
	var source []*schema.Message
	for i := range 35 {
		source = append(source, visualRead(fmt.Sprintf("call-%d", i), ids[i%2], 1000*(i%2))...)
	}
	bound := visualBind(t, h, source)
	var images, receipts int
	for _, m := range bound {
		for _, b := range m.Blocks {
			if b.Image != nil {
				images++
			}
			var group receiptGroup
			if strings.HasPrefix(b.Text, `{"views":`) && json.Unmarshal([]byte(b.Text), &group) == nil {
				receipts += len(group.Views)
			}
		}
	}
	if images != 2 || receipts != 35 {
		t.Fatalf("inputs=%d references=%d", images, receipts)
	}
}

func TestVisualContinuityPreViewsCheckpoint(t *testing.T) {
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	h := &runtimeHandler{service: f.service, preViews: true}
	h.held.Model, _ = f.service.models.Model(testModelKey)
	prior, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.preViews = false
	now, err := newRunCheckpoint(h)
	if err != nil || now.registryDigest == prior {
		t.Fatal(err)
	}
	if err = now.matchOlderRegistry(prior); err != nil || !h.preViews || h.allowed(recallViewsTool) {
		t.Fatal(err, h.preViews)
	}
}

func TestVisualContinuityWindow(t *testing.T) {
	h, ids := visualFixture(t, 187232, 5287889)
	h.service.limits.InputTextBytes = 7300
	source := append(visualRead("wide", ids[0], 0), visualRead("detail", ids[1], 1000)...)
	bound := visualBind(t, h, source)
	chat := llmgateway.ChatRequest{Messages: bound}
	if got := llmgateway.EstimateInputTokens(chat); got > 7300 {
		t.Fatalf("over window: %d", got)
	}
	raw, _ := json.Marshal(chat)
	if strings.Count(string(raw), "attached") != 1 || !strings.Contains(string(raw), "capacity") {
		t.Fatalf("missing precise window feedback")
	}
	if len(h.boundRevisions()) != 1 || h.boundRevisions()[0] != ids[1] {
		t.Fatal("wrong revision bound")
	}
}

func TestVisualContinuityFirstReadWithoutPixels(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.SetImageReader(oversizedImageReader{})
	id := f.mediaRevision(f.alice, "image", "image/png")
	if err := f.alice.Insert(t.Context(), "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, doc, 2, id); err != nil {
		t.Fatal(err)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(sceneCall("first", readImageDocTool, map[string]any{"document_id": doc, "include_preview": true})),
		imageTurn(imageCall("rename", doc, "2", imageRenameLayer("只改图层名"))),
	}}
	done := imageRun(t, f, c, doc, s)
	if done.State != RunSucceeded || imageRevision(t, f, doc) != 3 {
		t.Fatal(done.State, done.ErrorCode)
	}
	req := s.request(2)
	ready := false
	for _, m := range req.Chat.Messages {
		for _, b := range m.Blocks {
			if b.Image != nil {
				t.Fatal("unexpected image")
			}
			if m.Role == llmgateway.RoleUser && strings.Contains(b.Text, `"reason":"capacity"`) {
				ready = true
			}
		}
	}
	if !ready || lastTool(req)["next_event"] == nil {
		t.Fatal("missing read or omission evidence")
	}
}

func TestVisualContinuityOneSlotRecovery(t *testing.T) {
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	f.service.SetImageReader(positionedImages{})
	f.service.limits.ImagePreviewCount = 1
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	a, b := f.mediaRevision(f.alice, "image", "image/png"), f.mediaRevision(f.alice, "image", "image/png")
	appendLookupMessage(t, f, c.ID, []ContentRef{{RevisionID: b, Role: "input"}}, "上次的参考")
	consent := contextConsent(t, f, c.ID, a, b)
	var refs []string
	var replies []llmgateway.ProviderRequest
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		replies = append(replies, r)
		switch n {
		case 1:
			return scriptedResult(r, sceneCall("read", readAssetTool, map[string]any{"content_revision_id": b, "offset": 0, "limit": 8192})), nil
		case 2:
			for _, m := range r.Chat.Messages {
				for _, block := range m.Blocks {
					var group receiptGroup
					if json.Unmarshal([]byte(block.Text), &group) != nil {
						continue
					}
					for _, v := range group.Views {
						if strings.HasPrefix(v.Source, "素材 ") {
							refs = append([]string{v.Ref}, refs...)
						}
						if strings.Contains(v.Source, a) && v.Grid != "" {
							refs = append(refs, v.Grid)
						}
					}
				}
			}
			return scriptedResult(r, sceneCall("both", recallViewsTool, map[string]any{"refs": refs})), nil
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "content_ref", ContentRevisionID: a})
	if err != nil {
		t.Fatal(err)
	}
	done := f.resume(run.ID)
	if len(refs) != 2 || len(replies) != 3 || done.State != RunSucceeded {
		t.Fatal(refs, len(replies), done.State)
	}
	var attached, missing bool
	for _, m := range replies[2].Chat.Messages {
		for _, block := range m.Blocks {
			if block.Image != nil {
				if block.Image.RevisionID != b {
					t.Fatal("unrequested substitution")
				}
				attached = true
			}
			if strings.Contains(block.Text, `"reason":"capacity"`) && strings.Contains(block.Text, refs[1]) {
				missing = true
			}
		}
	}
	if !attached || !missing {
		t.Fatal("joint comparison incorrectly claimed", attached, missing, lastTool(replies[2]))
	}
}

// Stop the worker directly after a synchronous result, without a page job,
// a deliberate ADK interrupt or another provider request.
type cutAfterReceipt struct {
	*adk.BaseChatModelAgentMiddleware
	key string
}

func (c *cutAfterReceipt) WrapInvokableToolCall(_ context.Context, next adk.InvokableToolCallEndpoint, tc *adk.ToolContext) (adk.InvokableToolCallEndpoint, error) {
	return func(ctx context.Context, args string, opts ...tool.Option) (string, error) {
		v, err := next(ctx, args, opts...)
		if err == nil && tc.Name == c.key {
			return "", errors.New("worker exit after result")
		}
		return v, err
	}, nil
}
func cutBatch(t *testing.T, f *fixture, id, key string) claim {
	t.Helper()
	held, err := f.service.claimRun(t.Context(), f.alice, id)
	if err != nil {
		t.Fatal(err)
	}
	e, err := f.service.newRunExecution(t.Context(), f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	e.config.Handlers = append([]adk.ChatModelAgentMiddleware{&cutAfterReceipt{&adk.BaseChatModelAgentMiddleware{}, key}}, e.config.Handlers...)
	if _, err = e.run(t.Context()); err == nil || !strings.Contains(err.Error(), "worker exit") {
		t.Fatal(err)
	}
	return held
}
func TestCreativeBatchSyncRecovery(t *testing.T) {
	f := setup(t)
	run, _ := queuedRun(t, f)
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		return scriptedResult(r, sceneCall("look", readCanvasTool, map[string]any{"offset": 0, "limit": 10})), nil
	}
	cutBatch(t, f, run.ID, readCanvasTool)
	resumeSyncBatchInChild(t, f, run)
}
func resumeSyncBatchInChild(t *testing.T, f *fixture, run Run) {
	t.Helper()
	if f.count("creative_agent_checkpoints", "run_id=$1", run.ID) != 1 {
		t.Fatal("no continuation at the synchronous result boundary")
	}
	if _, err := f.db.Exec("UPDATE creative_agent_runs SET lease_until=now()-interval '2 seconds' WHERE id=$1", run.ID); err != nil {
		t.Fatal(err)
	}
	if err := f.service.sweepRun(t.Context(), f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestB3CheckpointChild$", "-test.v")
	cmd.Env = append(os.Environ(), "CREATIVE_B3_TEST_URL="+f.url, "CREATIVE_B3_TEST_RUN="+run.ID)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	if f.count("llm_requests", "caller_group_id=$1", run.ID) != 2 || f.count("creative_agent_context_items", "run_id=$1", run.ID) != 1 {
		t.Fatal("replayed effect")
	}
}
func TestCreativeBatchFinalPreview(t *testing.T) {
	for _, ready := range []bool{true, false} {
		t.Run(fmt.Sprint(ready), func(t *testing.T) {
			f, c, doc, _ := setupImageHint(t, true)
			f.service.EnableImagePages()
			f.service.SetImageReader(positionedImages{})
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(appendCall(doc, "one", 1), appendCall(doc, "two", 2), appendCall(doc, "three", 3))}}
			run := imageRun(t, f, c, doc, s)
			for i := 1; i <= 3; i++ {
				job := claimPainting(t, f, doc, "one")
				if r := finishPaint(t, f, job, i); r.State != taskSucceeded {
					t.Fatal(string(r.Result))
				}
			}
			rev := 4
			if ready {
				rev = 5
			}
			image := f.mediaRevision(f.alice, "image", "image/png")
			cols := []string{"document_id", "rendered_revision", "preview_content_revision_id"}
			if err := f.alice.Upsert(t.Context(), "creative_image_document_previews", cols, []string{"account_id", "document_id"}, cols[1:], doc, rev, image); err != nil {
				t.Fatal(err)
			}
			if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 5 {
				t.Fatal(got.State, got.ErrorCode)
			}
			chat := s.request(3).Chat
			n := 0
			for _, m := range chat.Messages {
				for _, b := range m.Blocks {
					if b.Image != nil {
						n++
						if b.Image.RevisionID != image {
							t.Fatal("wrong image")
						}
					}
				}
			}
			if ready && (n != 1 || occurrences(chat, llmgateway.RoleUser, "第5版") == 0) || !ready && (n != 0 || occurrences(chat, llmgateway.RoleUser, "改动已保存，画面待核对") != 1) {
				t.Fatalf("final images=%d ready=%t", n, ready)
			}
			if f.count("creative_image_actions", "run_id=$1", run.ID) != 3 || f.count("creative_image_agent_reads", "run_id=$1", run.ID) != 1 {
				t.Fatal("a review must not create writes or edit evidence")
			}
		})
	}
}

func TestCreativeBatchResumeWriteAndSteer(t *testing.T) {
	t.Run("original", func(t *testing.T) { testResumeWriteAndSteer(t, false) })
	t.Run("window", func(t *testing.T) { testResumeWriteAndSteer(t, true) })
}

func testResumeWriteAndSteer(t *testing.T, roll bool) {
	f, c, doc, _ := setupImageHint(t, false)
	if roll {
		f.service.limits.InputTextBytes = 192 << 10
	}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	adjust := materialArgs{"op": "add_layers", "layers": []any{materialArgs{"kind": "adjustment", "name": "第二次调色", "adjustment": materialArgs{"type": "brightness_contrast", "version": 1, "settings": materialArgs{"brightness": 10, "contrast": 0}}}}}
	glow := materialArgs{"op": "add_layers", "layers": []any{materialArgs{"kind": "pixel", "name": "辉光", "blend_mode": "screen"}}}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(imageCall("adjust", doc, "2", adjust)), imageTurn(read), imageTurn(imageCall("wrong", doc, "5", adjust), imageCall("glow", doc, "5", glow))}}
	if roll {
		step := s.turns[1]
		s.turns[1] = func(r llmgateway.ProviderRequest) llmgateway.Result {
			answer := step(r)
			answer.Reasoning = strings.Repeat("r", 160<<10)
			return answer
		}
	}
	f.vendor.script = s.answer
	receipt, err := f.service.CreateRun(t.Context(), f.alice, command(t, imageHintPayload(c, doc)))
	var run Run
	if err != nil || json.Unmarshal(receipt.Outcome.Response, &run) != nil {
		t.Fatal(err)
	}
	held := cutBatch(t, f, run.ID, editImageDocTool)
	if imageRevision(t, f, doc) != 3 {
		t.Fatal("missing write")
	}
	plan, err := img.RunChanges(t.Context(), f.alice, doc, run.ID, "", "", "")
	if err != nil || plan.UndoAll == nil {
		t.Fatal(err, plan)
	}
	_, err = img.DecideRun(t.Context(), f.alice, command(t, materialArgs{"document_id": doc, "run_id": run.ID, "scope": "entries", "action": "revert", "at_revision": plan.Current, "event_seq": plan.Seq, "plan_id": plan.PlanID, "keys": plan.UndoAll.Keys}))
	if err != nil {
		t.Fatal(err)
	}
	f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("眼部手修"))
	steerDuringAnswer(t, f, run.ID, "保留眼部手修，只继续画发光")
	out, err := f.service.executeTurn(t.Context(), f.alice, held)
	if err != nil || !out.Delivered || len(s.seen) != 5 {
		t.Fatal(err, len(s.seen))
	}
	if roll && occurrences(s.request(3).Chat, llmgateway.RoleUser, handoffHint) != 1 {
		t.Fatal("missing in-run handoff on resume")
	}
	last := lastTool(s.request(4))
	if occurrences(s.request(3).Chat, llmgateway.RoleUser, "尚未读到的编辑记录") != 1 || occurrences(s.request(3).Chat, llmgateway.RoleUser, "保留眼部手修，只继续画发光") != 1 || last["revision"] != "5" || !strings.Contains(fmt.Sprint(last["events"]), "photographer") || !strings.Contains(fmt.Sprint(last["events"]), "revert") || !strings.Contains(fmt.Sprint(last["layers"]), "眼部手修") {
		t.Fatal(last)
	}
	raw, err := creativedocument.Read(img.WithReader(t.Context(), "paint-v1"), f.alice, doc)
	if err != nil || !strings.Contains(string(raw), "辉光") || !strings.Contains(string(raw), "眼部手修") || strings.Contains(string(raw), "第二次调色") {
		t.Fatal(lastTool(s.request(5)), err, string(raw))
	}
	if !strings.Contains(requestText(s.request(5)), "这项改动已被撤回") {
		t.Fatal("missing veto")
	}
	if imageRevision(t, f, doc) != 6 || f.count("creative_agent_steps", "run_id=$1 AND state='succeeded' AND tool_key='edit_image_doc'", run.ID) != 2 {
		t.Fatal("repeated rejected operation")
	}
}

func TestCreativeBatchResumeLibrary(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	f.agree(f.alice, true)
	run, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "查找参考图"})
	if err != nil {
		t.Fatal(err)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(call("lib", 0, readLibraryTool, "{}")), imageTurn(call("more", 0, readCanvasTool, `{"offset":0,"limit":10}`))}}
	f.vendor.script = s.answer
	held := cutBatch(t, f, run.ID, readLibraryTool)
	f.agree(f.alice, false)
	if _, err = f.service.executeTurn(t.Context(), f.alice, held); err != nil {
		t.Fatal(err)
	}
	if slices.Contains(toolNames(s.request(2)), readLibraryTool) || !slices.Contains(toolNames(s.request(2)), searchAssetsTool) || !strings.Contains(requestText(s.request(2)), libraryWithheld) {
		t.Fatal("live policy not applied")
	}
	f.agree(f.alice, true)
	if _, err = f.service.executeTurn(t.Context(), f.alice, held); err != nil || len(s.seen) != 3 {
		t.Fatal("paid answer not replayed", err, len(s.seen))
	}
	if _, err = f.db.Exec(`UPDATE creative_agent_steps SET input=jsonb_set(input,'{Tools}',(SELECT jsonb_agg(v ORDER BY idx DESC) FROM jsonb_array_elements(input->'Tools') WITH ORDINALITY x(v,idx))) WHERE run_id=$1 AND kind='model' AND ordinal=(SELECT max(ordinal) FROM creative_agent_steps WHERE run_id=$1)`, run.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.executeTurn(t.Context(), f.alice, held); !errors.Is(err, errCheckpointJournal) || len(s.seen) != 3 {
		t.Fatal("changed order accepted", err, len(s.seen))
	}
}

func TestCreativeBatchSyncSkill(t *testing.T) {
	f := setup(t)
	v := publishMethod(t, f, "method")
	run, _ := queuedRun(t, f)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(sceneCall("load", loadSkillTool, map[string]any{"skill_version_id": v.ID})), imageTurn(call("resource", 0, readSkillTool, resourceCall(v.ID)))}}
	f.vendor.script = s.answer
	held := cutBatch(t, f, run.ID, loadSkillTool)
	out, err := f.service.executeTurn(t.Context(), f.alice, held)
	if err != nil || !out.Delivered || len(s.seen) != 3 || !strings.Contains(requestText(s.request(3)), string(skillBody)) {
		t.Fatal(err, len(s.seen))
	}
	if f.count("creative_run_skills", "run_id=$1 AND activated_at IS NOT NULL", run.ID) != 1 {
		t.Fatal("activation missing or replayed")
	}
}

// Each return is a fresh upload. A new revision ID for identical pixels
// cannot by itself establish visual progress.
func TestCreativeBatchObservationLoop(t *testing.T) {
	for _, respond := range []bool{false, true} {
		t.Run(fmt.Sprint(respond), func(t *testing.T) {
			f, c, doc, node := setupImageHint(t, true)
			f.service.EnableImagePages()
			f.service.SetImageReader(positionedImages{})
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read)}}
			for i := range 11 {
				s.turns = append(s.turns, func(r llmgateway.ProviderRequest) llmgateway.Result {
					if respond && strings.Contains(requestText(r), "回看进展") && len(materialImages(r)) >= 2 {
						return scriptedResult(r, appendCall(doc, "paint", 1))
					}
					args := materialArgs{"document_id": doc, "based_on_revision": "2", "view": "composite"}
					if i%2 == 0 {
						args["zoom"] = 4 + i
					} else {
						args["rect"] = map[string]int{"x": 30, "y": 50, "width": 800, "height": 600}
						if i%4 == 1 {
							args["coordinate_space"] = "pixel"
						}
					}
					return scriptedResult(r, sceneCall("look", inspectImageTool, args))
				})
			}
			run := imageRun(t, f, c, doc, s)
			for run.State == RunWaitingClient && len(s.seen) < 13 {
				if f.count("creative_agent_steps", "run_id=$1 AND tool_key='paint_image'", run.ID) > 0 {
					finishPaint(t, f, claimPainting(t, f, doc, "one"), 1)
					s.turns = nil
					run = f.resume(run.ID)
					break
				}
				job := imageClaim(t, f, doc, "test")
				var recipe struct{ Width, Height int }
				if job == nil || json.Unmarshal(job.Input, &recipe) != nil {
					t.Fatal("no inspect job")
				}
				_, upload := stagePageMedia(t, f, doc, node, job, recipe.Width, recipe.Height, "image/png")
				result, err := f.service.CompleteImagePage(t.Context(), f.alice, img.TileUploads{}, job.ID, pageAnswer(job, "test", `{"upload_id":"`+upload+`"}`))
				if err != nil || result.State != taskSucceeded {
					t.Fatal(err, result.State)
				}
				run = f.resume(run.ID)
			}
			if respond {
				if run.State != RunSucceeded || imageRevision(t, f, doc) != 3 || f.count("creative_image_actions", "run_id=$1", run.ID) != 1 {
					t.Fatal("failed to draw", run.State, run.ErrorCode, len(s.seen))
				}
			} else if run.State != RunFailed || run.ErrorCode != "creative_observation_stalled" || len(s.seen) >= 12 || f.count("creative_agent_blocks", "run_id=$1 AND type='notice'", run.ID) < 1 {
				t.Fatal("no actionable exit", run.State, run.ErrorCode, len(s.seen))
			}
		})
	}
}

func TestCreativeBatchFinalCoverage(t *testing.T) {
	calls := []schema.ToolCall{}
	var results []*schema.Message
	add := func(name, args, reply string) {
		id := runtimeCallID("step", len(calls))
		calls = append(calls, schema.ToolCall{ID: id, Function: schema.FunctionCall{Name: name, Arguments: args}})
		results = append(results, schema.ToolMessage(reply, id))
	}
	check := func(want string, active bool) {
		t.Helper()
		found := batchReviews(append([]*schema.Message{{Role: schema.Assistant, ToolCalls: calls}}, results...), "step")
		if want == "" && len(found) == 0 {
			return
		}
		if len(found) != 1 || found[0].Revision != want || found[0].Active != active {
			t.Fatal(found)
		}
	}
	const doc = `{"document_id":"doc"}`
	add(readImageDocTool, doc, `{"document_id":"doc","canvas":{"width":800,"height":600}}`)
	add(editImageDocTool, `{"document_id":"doc","operations":[{"op":"rename"},{"op":"put_image_material"},{"op":"sample"}]}`, `{"written_revision":"2"}`)
	add(paintImageTool, doc, `{"status":"conflict"}`)
	add(paintImageTool, doc, `{"task_handle":"pending"}`)
	check("", false)
	add(paintImageTool, doc, `{"written_revision":"3"}`)
	add(inspectImageTool, doc, `{"document_id":"doc","rendered_revision":"3","image_revision_id":"img","rect":{"width":800,"height":600}}`)
	check("3", true)
	add(paintImageTool, doc, `{"written_revision":"4"}`)
	check("4", false)
	add(inspectImageTool, doc, `{"document_id":"doc","rendered_revision":"4","image_revision_id":"part","rect":{"width":80,"height":60}}`)
	add(inspectImageTool, `{"document_id":"doc","view":"mask"}`, `{"document_id":"doc","rendered_revision":"4","image_revision_id":"mask","rect":{"width":800,"height":600}}`)
	check("4", false)
	add(readImageDocTool, doc, `{"document_id":"doc","preview_revision":"4","preview_content_revision_id":"final"}`)
	check("4", true)
}

func TestCreativeBatchNewEvidence(t *testing.T) {
	var src []*schema.Message
	views := &promptViews{byIndex: map[int]viewReceipt{}}
	for i := range 6 {
		id := runtimeCallID(fmt.Sprint(i), 0)
		src = append(src, visualRead(id, "same", 0)...)
		m := src[len(src)-1]
		m.Content = strings.Replace(m.Content, `"rect":`, `"width":1300,"height":1300,"rect":`, 1)
		views.byIndex[len(src)-1] = newObservation("run", m, inspectImageTool, `{"view":"composite"}`, i)
	}
	tail := inspectionTail(src, views)
	if len(tail) != 6 {
		t.Fatal(tail)
	}
	tail[0].Rect.X++
	if key, hint := inspectionEvidence(tail, nil); key != "" || hint == "" {
		t.Fatal("nearby pixels must not trigger a stop")
	}
	tail[0].Rect.X--
	tail[0].Width *= 2
	if key, hint := inspectionEvidence(tail, nil); key != "" || hint != "" {
		t.Fatal("precision changed")
	}
	for _, target := range []string{"layer eye", "mask eye", "另一修订", "另一机位"} {
		views.byIndex[11] = viewReceipt{Source: target, Rect: &viewRect{Width: 50, Height: 50}}
		if len(inspectionTail(src, views)) > 1 {
			t.Fatal(target)
		}
	}
	views.byIndex[11] = views.byIndex[9]
	if len(inspectionTail(append(src, schema.UserMessage("请继续对比")), views)) != 0 {
		t.Fatal("missed correction")
	}
	src[10].Content = "继续对比两处边缘"
	if len(inspectionTail(src, views)) != 0 {
		t.Fatal("explicit comparison")
	}
}

func TestCreativeBatchLegacyLibraryCheckpoint(t *testing.T) {
	f := setup(t)
	model, _ := f.service.models.Model(testModelKey)
	h := &runtimeHandler{service: f.service, held: claim{Model: model}}
	c, err := newRunCheckpoint(h)
	if err != nil {
		t.Fatal(err)
	}
	h.setLibraryEnabled(true)
	if got, err := registryDigest(h); err != nil || got != c.registryDigest {
		t.Fatal("visibility altered compatibility", err)
	}
	h.digestFormat = "v4-closed"
	old, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.digestFormat = ""
	if err = c.matchOlderRegistry(old); err != nil || !h.allowed(readLibraryTool) {
		t.Fatal("old visibility overrode live policy", err)
	}
}

type noReplayReads struct{ t *testing.T }

func (n noReplayReads) AgentImage(context.Context, store.AccountScope, string, int64) (*llmgateway.ImageInput, error) {
	n.t.Error("replay reopened an image")
	return nil, errCheckpointJournal
}

// A consumed answer can outlive a particular encoded preview. The gateway
// must still validate its frozen descriptors without reopening any media.
func TestCreativeBatchPaidVisionReplay(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.SetImageReader(positionedImages{})
	image := f.mediaRevision(f.alice, "image", "image/png")
	cols := []string{"document_id", "rendered_revision", "preview_content_revision_id"}
	if err := f.alice.Upsert(t.Context(), "creative_image_document_previews", cols, []string{"account_id", "document_id"}, cols[1:], doc, 2, image); err != nil {
		t.Fatal(err)
	}
	read := sceneCall("overview", readImageDocTool, materialArgs{"document_id": doc, "include_preview": true})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read)}}
	f.vendor.script = s.answer
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, imageHintPayload(c, doc)))
	var run Run
	if err != nil || json.Unmarshal(rec.Outcome.Response, &run) != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		if i == 1 {
			f.service.SetImageReader(noReplayReads{t})
		}
		out, err := f.service.executeTurn(t.Context(), f.alice, held)
		if err != nil || !out.Delivered || len(s.seen) != 2 || !slices.Equal(materialImages(s.request(2)), []string{image}) {
			t.Fatalf("attempt=%d requests=%d err=%v", i, len(s.seen), err)
		}
	}
}

func TestCreativeBatchRemovedSelection(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	p := imageHintPayload(c, doc)
	p["image_context"].(map[string]any)["materials_version"] = 1
	read := sceneCall("read", readImageDocTool, materialArgs{"document_id": doc})
	fetch := sceneCall("fetch", getImageSelectionTool, materialArgs{"document_id": doc, "based_on_revision": "2", "layer_id": imageHintLayer, "usage": "reference"})
	layer := materialArgs{"kind": "adjustment", "name": "局部", "adjustment": materialArgs{"type": "brightness_contrast", "version": 1, "settings": materialArgs{"brightness": 10, "contrast": 0}}}
	local := sceneCall("local", editImageDocTool, materialArgs{"document_id": doc, "based_on_revision": "2", "limit_to_selection": true, "operations": []any{materialArgs{"op": "add_layers", "layers": []any{layer}}}})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(fetch), imageTurn(local), imageTurn(imageCall("independent", doc, "2", imageRenameLayer("保留")))}}
	f.vendor.script = s.answer
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, p))
	var run Run
	if err != nil || json.Unmarshal(rec.Outcome.Response, &run) != nil {
		t.Fatal(err)
	}
	got := f.resume(run.ID)
	if got.State != RunSucceeded || len(s.seen) != 5 || lastTool(s.request(3))["success"] != false || lastTool(s.request(4))["success"] != false || lastTool(s.request(5))["written_revision"] != "3" {
		t.Fatal(got.State, got.ErrorCode, len(s.seen), lastTool(s.request(len(s.seen))))
	}
	if !strings.Contains(requestText(s.request(1)), "没有携带精确选区") || f.count("creative_image_jobs", "run_id=$1", run.ID) != 0 || imageRevision(t, f, doc) != 3 {
		t.Fatal("removed marker restored or fallback write")
	}
}
