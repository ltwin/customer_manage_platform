//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"image/color"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestShootDemoProposal(t *testing.T) {
	tool := &proposalTool{}
	for _, bad := range []string{`{"name":"A"}`, `{"name":"A","performance":"伸手","style":"ink"}`, `{"name":"A","performance":"伸手","picks":[2,2]}`, `{"name":"A","performance":"伸手","url":"https://example.org"}`} {
		if _, err := tool.InvokableRun(t.Context(), bad); err == nil {
			t.Fatal("accepted invalid proposal", bad)
		}
	}
	ok, err := tool.InvokableRun(t.Context(), `{"name":"  A ","performance":"看向左后，在跨步前停住","missing":"背面","style":"cg","picks":[2,1]}`)
	var got characterProposal
	if err != nil || json.Unmarshal([]byte(ok), &got) != nil || got.Name != "A" || len(got.Picks) != 2 {
		t.Fatalf("proposal %s %v", ok, err)
	}
}
func TestShootDemoPickedReference(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	c := f.conversation(f.alice, f.canvasID)
	consent := contextConsent(t, f, c.ID)
	media := newTestMediaService(t)
	image := testPNGBytes(t, 80, 90, color.RGBA{G: 185, A: 255})
	opener := &fakeWebImageOpener{handler: func(_ context.Context, url string) (io.ReadCloser, error) {
		if url != "https://img.example.com/furina-front.png" {
			t.Fatalf("not a result of this search: %s", url)
		}
		return io.NopCloser(bytes.NewReader(image)), nil
	}}
	importer, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{})
	f.service.SetWebImageImporter(importer)
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		if n == 1 {
			return scriptedResult(r, call("si0", 0, searchImagesTool, `{"query":"公开设定"}`)), nil
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "找造型候选"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	p := ReferenceChoice{Canvas: f.canvasID, Run: run.ID, Indices: []int{0}}
	if err = f.db.QueryRow("SELECT id FROM creative_agent_blocks WHERE run_id=$1 AND type='tool' LIMIT 1", run.ID).Scan(&p.Block); err != nil {
		t.Fatal(err)
	}
	old, err := creativecanvas.GetCanvas(ctx, f.alice, p.Canvas)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]int{{}, {-1}, {0, 0}, {1000}} {
		q := p
		q.Indices = bad
		if _, err = f.service.PickReferences(ctx, f.alice, q); err == nil {
			t.Fatal("bad reference accepted", bad)
		}
	}
	q := p
	q.Canvas += "-other"
	if _, err = f.service.PickReferences(ctx, f.alice, q); err == nil {
		t.Fatal("cross canvas")
	}
	if _, err = f.service.PickReferences(ctx, f.bob, p); err == nil {
		t.Fatal("cross account")
	}
	if opener.count() != 0 {
		t.Fatal("unexpected download")
	}
	first, err := f.service.PickReferences(ctx, f.alice, p)
	if err != nil {
		t.Fatal(err)
	}
	second, err := f.service.PickReferences(ctx, f.alice, p)
	var a, b creativecanvas.PlaceWebImagesResult
	if err != nil || json.Unmarshal(first, &a) != nil || json.Unmarshal(second, &b) != nil || a.ImportedCount != 1 || a.ChangeID != b.ChangeID || opener.count() != 1 {
		t.Fatalf("expected one import %s %s %v", first, second, err)
	}
	after, err := creativecanvas.GetCanvas(ctx, f.alice, p.Canvas)
	if err != nil || len(after.Nodes) != len(old.Nodes)+2 {
		t.Fatalf("wanted group + image, got %d %v", len(after.Nodes), err)
	}
}

type shootLongPage struct{ stubFetcher }

func (*shootLongPage) Scrape(_ context.Context, url string, _ time.Duration) (webfetch.Page, error) {
	return webfetch.Page{SourceURL: url, FinalURL: url, Title: "资料页", StatusCode: 200, Markdown: strings.Repeat("研究参考", 2000)}, nil
}
func TestShootDemoLongSource(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := contextConsent(t, f, c.ID)
	f.service.SetWebFetcher(&shootLongPage{})
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		if n == 1 {
			return scriptedResult(r, readCall("src", 0, "https://example.com/role")), nil
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "查公开资料"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	var key string
	if err = f.db.QueryRow("SELECT id FROM creative_agent_blocks WHERE run_id=$1 AND type='tool' LIMIT 1", run.ID).Scan(&key); err != nil {
		t.Fatal(err)
	}
	raw, err := f.service.ReadBlockDetail(t.Context(), f.alice, run.ID, key)
	if err != nil || !strings.Contains(raw.Result, "item_id") {
		t.Fatal("expected abbreviated output", err)
	}
	got, err := f.service.ShootResult(t.Context(), f.alice, run.ID, key)
	if err != nil || !strings.Contains(got.Result, `"has_body":true`) || !strings.Contains(got.Result, "资料页") || strings.Contains(got.Result, "研究参考") {
		t.Fatalf("projection %s %v", got.Result, err)
	}
	if _, err = f.service.ShootResult(t.Context(), f.bob, run.ID, key); err == nil {
		t.Fatal("cross account detail")
	}
}
