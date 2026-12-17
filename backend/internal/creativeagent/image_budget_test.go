package creativeagent

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestImagePreviewWindow(t *testing.T) {
	var messages []*schema.Message
	add := func(name, body string) {
		id := fmt.Sprint(len(messages))
		messages = append(messages, &schema.Message{Role: schema.Assistant, ToolCalls: []schema.ToolCall{{ID: id, Function: schema.FunctionCall{Name: name}}}}, schema.ToolMessage(body, id))
	}
	add(readImageDocTool, `{"document_id":"other","preview_content_revision_id":"compare","preview_revision":"7"}`)
	add(inspectImageTool, `{"image_revision_id":"detail"}`)
	for n := 1; n <= 20; n++ {
		add(readImageDocTool, fmt.Sprintf(`{"document_id":"doc","next_event":"%d","preview_content_revision_id":"img%d","preview_revision":"%d","layers":["背景"]}`, n, n, n))
	}
	add(readImageDocTool, `{"document_id":"doc","preview_content_revision_id":"late","preview_revision":"19","preview_behind":true}`)
	add(readImageDocTool, `{"document_id":"doc","revision":"21"}`)
	ref := schema.UserMessage("参考")
	ref.Extra = map[string]any{imageRefsKey: "explicit"}
	messages = append(messages, ref)
	original := messages[5]
	digest := creativeimagedoc.ImageProjectionDigest(original.Content)
	for range 2 {
		limitHistoryImages(messages, 4)
		if len(imageMessageOrder(messages)) != 4 || messageImageID(messages[1]) != "compare" || messageImageID(messages[3]) != "detail" || messageImageID(messages[43]) != "img20" || messageImageID(ref) != "explicit" {
			t.Fatalf("wrong attachments: %v", imageMessageOrder(messages))
		}
		if digest == "" || creativeimagedoc.ImageProjectionDigest(messages[5].Content) != digest || !strings.Contains(messages[5].Content, "superseded_preview") || messageImageID(original) != "img1" {
			t.Fatal("changed delivery evidence or original message", messages[5].Content)
		}
	}
}

type sizedPreviewReader struct{ calls int }

func (r *sizedPreviewReader) AgentImage(ctx context.Context, s store.AccountScope, id string, limit int64) (*llmgateway.ImageInput, error) {
	r.calls++
	h, err := (testImageReader{}).AgentImage(ctx, s, id, limit)
	h.ByteSize = min(4215766, limit)
	h.Open = func(context.Context) (io.ReadCloser, error) {
		return io.NopCloser(strings.NewReader(strings.Repeat("x", int(h.ByteSize)))), nil
	}
	return h, err
}

// Change actual synthetic pixels and publish a new preview reference between
// calls. Only media size and the vendor are stubbed. The framework must keep
// tool pairings and delivery evidence across all twenty reads.
func TestImageTwentyPreviewBindings(t *testing.T) {
	x, c := newSyntheticImage(t, t.TempDir())
	reader := new(sizedPreviewReader)
	x.service.SetImageReader(reader)
	var script script
	ids := make([]string, 20)
	for i := range ids {
		ids[i] = x.mediaRevision(x.alice, "image", "image/png")
		script.turns = append(script.turns, func(r llmgateway.ProviderRequest) llmgateway.Result {
			x.pixels[i*4] = byte(200 + i)
			x.writePixels(t, x.pixels)
			revision := imageRevision(t, x.fixture, x.doc)
			cols := []string{"document_id", "rendered_revision", "preview_content_revision_id"}
			err := x.alice.Upsert(t.Context(), "creative_image_document_previews", cols, []string{"account_id", "document_id"}, cols[1:], x.doc, revision, ids[i])
			checkLive(t, err)
			return scriptedResult(r, sceneCall(fmt.Sprintf("read-%d", i), readImageDocTool, map[string]any{"document_id": x.doc, "include_preview": true}))
		})
	}
	run := imageRun(t, x.fixture, c, x.doc, &script)
	if run.State != RunSucceeded || len(script.seen) != len(ids)+1 || reader.calls != len(ids) {
		t.Fatalf("state=%s code=%s requests=%d fetches=%d", run.State, run.ErrorCode, len(script.seen), reader.calls)
	}
	for i, r := range script.seen[1:] {
		var images []*llmgateway.ImageInput
		for _, m := range r.Chat.Messages {
			for _, b := range m.Blocks {
				if b.Image != nil {
					images = append(images, b.Image)
				}
			}
		}
		if len(images) != 1 || images[0].RevisionID != ids[i] || images[0].ByteSize > 1<<20 {
			t.Fatalf("round %d: wrong previews (%d)", i+1, len(images))
		}
	}
	if n := x.count("creative_image_agent_reads", "run_id=$1 AND delivered_by IS NOT NULL", run.ID); n != len(ids) {
		t.Fatalf("only %d reads delivered", n)
	}
}

func TestImageEnvelopeBudget(t *testing.T) {
	var chat llmgateway.ChatRequest
	var encoded int
	for _, n := range []int{4215766, 4216029, 4218131} {
		chat.Messages = append(chat.Messages, llmgateway.Message{Blocks: []llmgateway.Block{{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{ByteSize: int64(n)}}}})
		encoded += base64.StdEncoding.EncodedLen(n)
		err := checkPromptEnvelope(chat, 163700)
		if (err != nil) != (encoded+163700 > 12<<20) {
			t.Fatalf("bytes=%d err=%v", encoded, err)
		}
	}
	if failureCode(checkPromptEnvelope(chat, 163700)) != "creative_model_request_too_large" {
		t.Fatal("missing local size failure")
	}
	var source []*schema.Message
	var order []int
	for i := range 8 {
		m := schema.UserMessage("ref")
		m.Extra = map[string]any{imageRefsKey: fmt.Sprint(i)}
		source = append(source, m)
		order = append(order, i)
		limit := promptImageLimit(DefaultLimits(), source, order, nil, nil)
		if limit < 1<<20 || int64(i+1)*limit > 8<<20 {
			t.Fatalf("count %d: limit %d", i+1, limit)
		}
	}
}

func TestImagePayloadRefusal(t *testing.T) {
	f := setup(t)
	waits := useRetryingGateway(t, f)
	f.queue()
	f.vendor.fail = &llmgateway.ProviderError{Outcome: llmgateway.OutcomeUnknown, Class: "request_too_large", StatusCode: 413}
	c := f.conversation(f.alice, f.canvasID)
	run, err := f.startRun(f.alice, c.ID, f.consent(f.alice, c.ID).ID, InstructionSegment{Type: "text", Text: "检查"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	after, err := f.service.ReadRun(t.Context(), f.alice, run.ID)
	if err != nil || after.ErrorCode != "creative_model_request_too_large" || after.SettlementState != "unknown" || after.State != RunFailed || f.vendor.calls() != 1 || *waits != 0 {
		t.Fatalf("code=%s state=%s settlement=%s calls=%d err=%v", after.ErrorCode, after.State, after.SettlementState, f.vendor.calls(), err)
	}
}

func TestImageOverviewCache(t *testing.T) {
	reader := new(sizedPreviewReader)
	h := &runtimeHandler{service: &Service{images: reader}}
	for _, id := range []string{"a", "a", "b", "a"} {
		im, err := h.promptImage(t.Context(), id, 8<<20, true)
		if err != nil || im.RevisionID != id || im.ByteSize != 1<<20 {
			t.Fatal(id, err)
		}
	}
	if reader.calls != 3 {
		t.Fatal(reader.calls)
	}
	crop, err := h.promptImage(t.Context(), "a", 8<<20, false)
	if err != nil || crop.ByteSize != 4215766 || reader.calls != 4 {
		t.Fatal("overview leaked to detail", err)
	}
	opens := 0
	open := cachedImageOpen(&llmgateway.ImageInput{ByteSize: 3, Open: func(context.Context) (io.ReadCloser, error) {
		opens++
		if opens == 1 {
			return io.NopCloser(strings.NewReader("x")), nil
		}
		return io.NopCloser(strings.NewReader("abc")), nil
	}})
	if _, err = open(t.Context()); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("cached truncated data: %v", err)
	}
	for range 3 {
		r, e := open(t.Context())
		if e != nil {
			t.Fatal(e)
		}
		got, e := io.ReadAll(r)
		_ = r.Close()
		if e != nil || string(got) != "abc" {
			t.Fatal(string(got), e)
		}
	}
	if opens != 2 {
		t.Fatalf("downloads=%d", opens)
	}
}
