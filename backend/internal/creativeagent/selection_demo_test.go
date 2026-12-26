//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/color"
	"io"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"
)

// The second run models the "prepare sheet" action. Only its own imports
// may create nodes. Verify the real prompt, not just the model's tool JSON.
func TestShootDemoSelectionHandoff(t *testing.T) {
	useGenerationStudio(t)
	old, prev, prior := extensionProofTools, extensionImageImport, visualStudio
	t.Cleanup(func() { extensionProofTools, extensionImageImport, visualStudio = old, prev, prior })
	visualStudio = true
	extensionProofTools = map[string]string{}
	data := testPNGBytes(t, 64, 80, color.RGBA{12, 80, 30, 255})
	op := &fakeWebImageOpener{handler: func(_ context.Context, url string) (io.ReadCloser, error) {
		if url != "https://example.org/role.png" {
			return nil, fmt.Errorf("unexpected URL %s", url)
		}
		return io.NopCloser(bytes.NewReader(data)), nil
	}}
	enableResearchProofs(op)
	enableSelections()
	f := setup(t)
	f.queue()
	media := newTestMediaService(t)
	importer, err := creativemedia.NewWebImageImporter(media, op)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{imageResults: map[string][]webfetch.ImageSearchResult{"role": {{ImageURL: "https://example.org/role.png", PageURL: "https://example.org/role", Title: "original"}}}})
	f.service.SetWebImageImporter(importer)
	f.service.SetImageReader(media)
	gen := &stubGenerator{}
	f.service.SetGenerator(gen)
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	t.Chdir(t.TempDir())
	const draft = `{"purpose":"character_sheet","title":"新设定","model":"gpt-image-2","parameters_json":"{\"aspect_ratio\":\"16:9\"}","prompt":"正侧背"}`
	var selection, preview, revision string
	run := func(conv string, text string, fn func(int, map[string]any) (string, string)) {
		i := 0
		f.vendor.script = func(_ context.Context, req llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			i++
			var last map[string]any
			if i > 1 {
				last = lastTool(req)
			}
			key, raw := fn(i, last)
			if key == "" {
				return scriptedResult(req), nil
			}
			return scriptedResult(req, call(fmt.Sprint("c", n), 0, key, raw)), nil
		}
		r, e := f.startRun(f.alice, conv, consent.ID, InstructionSegment{Type: "text", Text: text})
		if e != nil {
			t.Fatal(e)
		}
		if e = f.work(f.alice, r.ID); e != nil {
			t.Fatal(e)
		}
	}
	choose := func(kind string, num int) string {
		return fmt.Sprintf(`{"purpose":%q,"identity":"轮廓和肩章与原设相符","items":[{"preview_id":%q,"number":%d,"use":"正面 · 肩章"}]}`, kind, preview, num)
	}
	run(c.ID, "只调研", func(i int, last map[string]any) (string, string) {
		switch i {
		case 1:
			return searchImagesTool, `{"query":"role"}`
		case 2:
			return previewWebTool, `{"numbers":[1],"purpose":"character"}`
		case 3:
			preview, _ = last["preview_id"].(string)
			return selectRefsTool, choose("pose", 1)
		case 4:
			if last["selection_id"] != nil {
				t.Error("wrong purpose")
			}
			return selectRefsTool, choose("character", 2)
		case 5:
			if last["selection_id"] != nil {
				t.Error("unseen number")
			}
			return selectRefsTool, choose("character", 1)
		case 6:
			selection, _ = last["selection_id"].(string)
			if selection == "" {
				t.Errorf("no selection %v", last)
			}
			return "propose_character", `{"name":"旅人","appearance":"绿披风"}`
		case 7:
			if last["selection_id"] != selection {
				t.Errorf("lost choice %v", last)
			}
			return generationOfferTool, draft
		case 8:
			if last["status"] != nil {
				t.Error("text-only offer")
			}
		}
		return "", ""
	})
	if preview == "" || selection == "" || op.count() != 1 || f.count("creative_nodes", "canvas_id=$1", f.canvasID) != 0 {
		t.Fatal("research should never import", preview, selection, op.count())
	}
	raw := fmt.Sprintf(`{"selection_id":%q,"group_title":"旅人"}`, selection)
	other := f.conversation(f.alice, f.canvasID)
	run(other.ID, "other", func(i int, last map[string]any) (string, string) {
		if i == 1 {
			return importWebImagesTool, raw
		}
		if last["items"] != nil {
			t.Errorf("foreign import %v", last)
		}
		return "", ""
	})
	if op.count() != 1 {
		t.Fatal("foreign download")
	}
	run(c.ID, "继续准备三视图", func(i int, last map[string]any) (string, string) {
		switch i {
		case 1:
			return importWebImagesTool, raw
		case 2:
			buf, _ := json.Marshal(last)
			var out creativecanvas.PlaceWebImagesResult
			if json.Unmarshal(buf, &out) != nil || len(out.Items) != 1 {
				t.Errorf("import %s", buf)
				return "", ""
			}
			revision = out.Items[0].ContentRevisionID
			return "propose_character", fmt.Sprintf(`{"name":"旅人","appearance":"绿披风","references":[%q],"uses":["正面 · 肩章"]}`, revision)
		case 3:
			if last["selection_id"] != selection {
				t.Errorf("no original %v", last)
			}
			return generationOfferTool, draft
		case 4:
			if last["status"] != "awaiting_confirmation" {
				t.Errorf("draft %v", last)
			}
		}
		return "", ""
	})
	canvas, err := creativecanvas.GetCanvas(t.Context(), f.alice, f.canvasID)
	if err != nil || len(canvas.Nodes) != 3 || gen.submitted > 0 || op.count() != 2 || !strings.HasPrefix(revision, "ccrv_") {
		t.Fatal(err, len(canvas.Nodes), gen.submitted, op.count(), revision)
	}
	for _, n := range canvas.Nodes {
		if n.Title == "新设定" && n.Prompt != nil && len(n.Prompt.References) == 1 && *n.Prompt.References[0].ContentRevisionID == revision && n.LatestExecutionID == nil {
			return
		}
	}
	t.Fatal("missing exact original")
}
