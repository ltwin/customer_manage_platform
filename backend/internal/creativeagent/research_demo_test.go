//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"image/color"
	"image/png"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"
)

func TestShootDemoResearchSheet(t *testing.T) {
	t.Chdir(t.TempDir())
	for _, a := range []researchArgs{{}, {Numbers: []int{0}}, {Numbers: []int{1, 1}}, {Numbers: []int{3}}, {Numbers: []int{1}, Crop: []int{0, 0, 101, 1}}, {Numbers: []int{1, 2}, Crop: []int{0, 0, 50, 50}}} {
		if a.valid(2) {
			t.Fatal(a)
		}
	}
	data := testPNGBytes(t, 28, 18, color.RGBA{12, 50, 100, 255})
	op := &fakeWebImageOpener{handler: func(_ context.Context, addr string) (io.ReadCloser, error) {
		if strings.HasSuffix(addr, "bad") {
			return nil, errors.New("offline")
		}
		return io.NopCloser(bytes.NewReader(data)), nil
	}}
	cells, sheet, err := renderStudySheet(t.Context(), op, []imageSearchHit{{ImageURL: "https://test.invalid/a"}, {ImageURL: "https://test.invalid/bad"}}, []int{2, 1}, nil)
	if err != nil || len(cells) != 2 || cells[0].Number != 2 || cells[0].Available || !cells[1].Available {
		t.Fatal(cells, err)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(sheet))
	if err != nil || cfg.Width != 880 || cfg.Height != 440 {
		t.Fatal(cfg, err)
	}
	unit, err := readStudyCell(t.Context(), op, "https://test.invalid/a", []int{0, 0, 25, 100}, 200)
	if err != nil || unit.Bounds().Dx() >= unit.Bounds().Dy() {
		t.Fatal(err)
	}
	id := fmt.Sprintf("proof:%x", sha256.Sum256(data))
	rememberSheet("step", id, data)
	if !bytes.Equal(data, recallSheet("step", id)) || recallSheet("other", id) != nil {
		t.Fatal("cache scope")
	}
	old := time.Now().Add(-sheetLifetime - time.Minute)
	if err := os.Chtimes(sheetPath("step", id), old, old); err != nil {
		t.Fatal(err)
	}
	if recallSheet("step", id) != nil {
		t.Fatal("expired sheet")
	}
}

func TestShootDemoResearchScoped(t *testing.T) {
	old, keys := extensionProofTools, extensionTools
	t.Cleanup(func() { extensionProofTools = old; extensionTools = keys })
	extensionProofTools = map[string]string{}
	data := testPNGBytes(t, 32, 24, color.RGBA{65, 20, 125, 255})
	op := &fakeWebImageOpener{handler: func(_ context.Context, addr string) (io.ReadCloser, error) {
		if addr != "https://example.org/rig.png" {
			return nil, errors.New("unexpected URL")
		}
		return io.NopCloser(bytes.NewReader(data)), nil
	}}
	enableResearchProofs(op)
	f, c, _ := studioSet(t)
	t.Chdir(t.TempDir())
	f.service.SetWebFetcher(&stubFetcher{imageResults: map[string][]webfetch.ImageSearchResult{"test": {{ImageURL: "https://example.org/rig.png", PageURL: "https://example.org/page", Title: "ref"}}}})
	f.service.SetWebImageImporter(nopWebImageImporter{})
	consent := libraryConsent(t, f, c.ID)
	before := f.count("creative_nodes", "canvas_id=$1", f.canvasID)
	var search string
	checked := false
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		switch n {
		case 1:
			return scriptedResult(r, call("s", 0, searchImagesTool, `{"query":"test"}`)), nil
		case 2:
			search, _ = lastTool(r)["search_id"].(string)
			if search == "" {
				t.Errorf("missing search id: %v", lastTool(r))
			}
			return scriptedResult(r, call("p", 0, previewWebTool, `{"numbers":[1]}`)), nil
		case 3:
			for _, m := range r.Chat.Messages {
				for _, b := range m.Blocks {
					if b.Image != nil && strings.HasPrefix(b.Image.RevisionID, "proof:") {
						checked = true
					}
				}
			}
			if !checked {
				t.Errorf("missing preview: %v", lastTool(r))
			}
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "只看图"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil || !checked || op.count() != 1 {
		t.Fatal(err, checked, op.count())
	}
	var block string
	if err = f.db.QueryRow("SELECT id FROM creative_agent_blocks WHERE run_id=$1 AND payload->>'tool_key'=$2", run.ID, previewWebTool).Scan(&block); err != nil {
		t.Fatal(err)
	}
	detail, err := f.service.ShootResult(t.Context(), f.alice, run.ID, block)
	if err != nil || !strings.Contains(detail.Result, "iVBOR") || !strings.Contains(detail.Result, "example.org/page") {
		t.Fatal("no sheet", err)
	}
	if _, err = f.service.ShootResult(t.Context(), f.bob, run.ID, block); err == nil {
		t.Fatal("other account")
	}
	try := func(conv string, allowed bool) {
		hit := false
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			if !hit {
				hit = true
				return scriptedResult(r, call("pick", 0, previewWebTool, `{"search_id":"`+search+`","numbers":[1],"crop":[0,0,50,50]}`)), nil
			}
			if _, ok := lastTool(r)["preview_content_revision_id"]; ok != allowed {
				t.Errorf("preview access %v", lastTool(r))
			}
			return scriptedResult(r), nil
		}
		next, e := f.startRun(f.alice, conv, consent.ID, InstructionSegment{Type: "text", Text: "局部"})
		if e != nil {
			t.Fatal(e)
		}
		if e = f.work(f.alice, next.ID); e != nil || !hit {
			t.Fatal(e)
		}
	}
	try(c.ID, true)
	other := f.conversation(f.alice, f.canvasID)
	try(other.ID, false)
	if _, err = f.db.Exec(`UPDATE creative_egress_consents SET scope='{"mode":"account_library","data_classes":["text","media_metadata","canvas_metadata"]}' WHERE id=$1`, consent.ID); err != nil {
		t.Fatal(err)
	}
	try(c.ID, false)
	if op.count() != 2 || before != f.count("creative_nodes", "canvas_id=$1", f.canvasID) {
		t.Fatal("unexpected download or write", op.count())
	}
}
