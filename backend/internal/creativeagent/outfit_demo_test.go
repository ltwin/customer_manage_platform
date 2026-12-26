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

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"
)

func TestShootDemoOutfitViews(t *testing.T) {
	useGenerationStudio(t)
	old, prev, prior := extensionProofTools, extensionImageImport, visualStudio
	t.Cleanup(func() {
		extensionProofTools, extensionImageImport, visualStudio = old, prev, prior
		outfitStudio = false
	})
	t.Chdir(t.TempDir())
	outfitStudio = true
	visualStudio = true
	extensionProofTools = map[string]string{}
	op := &fakeWebImageOpener{handler: func(_ context.Context, url string) (io.ReadCloser, error) {
		pixel := color.RGBA{12, 80, 30, 255}
		if url == "https://example.org/back.png" {
			pixel.G = 35
		}
		return io.NopCloser(bytes.NewReader(testPNGBytes(t, 64, 90, pixel))), nil
	}}
	enableResearchProofs(op)
	enableSelections()
	enableOutfitInspection()
	t.Cleanup(func() { extensionInspection = nil; extensionInspectionItems = nil })
	f := setup(t)
	f.queue()
	media := newTestMediaService(t)
	importer, err := creativemedia.NewWebImageImporter(media, op)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebFetcher(&stubFetcher{imageResults: map[string][]webfetch.ImageSearchResult{
		"front":     {{ImageURL: "https://example.org/front.png", PageURL: "https://example.org/f", Title: "front"}},
		"side back": {{ImageURL: "https://example.org/back.png", PageURL: "https://example.org/b", Title: "back"}},
	}})
	f.service.SetWebImageImporter(importer)
	f.service.SetImageReader(media)
	f.service.SetGenerator(&stubGenerator{})
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	var front, back, selection, first, second string
	choose := func() string {
		items := []studyPick{{front, 1, "正面 · 扣带"}}
		if back != "" {
			items = append(items, studyPick{back, 1, "背面 · 背带"})
		}
		a := selectionArgs{OutfitStudy: OutfitStudy{Subject: "旅人 · 绿披风", Supplement: "补查服装侧后，右侧缺失"}, Purpose: "character", Identity: "造型册短发、肩章和绿色披风", Items: items}
		raw, _ := json.Marshal(a)
		return string(raw)
	}
	f.vendor.script = func(_ context.Context, req llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		reply := func(key, raw string) (llmgateway.Result, error) {
			return scriptedResult(req, call(fmt.Sprint("c", n), 0, key, raw)), nil
		}
		switch n {
		case 1:
			return reply(searchImagesTool, `{"query":"front"}`)
		case 2:
			return reply(previewWebTool, `{"numbers":[1],"purpose":"character"}`)
		case 3:
			front, _ = lastTool(req)["preview_id"].(string)
			return reply(selectRefsTool, choose())
		case 4:
			if lastTool(req)["selection_id"] != nil {
				t.Error("未补搜即通过")
			}
			return reply(searchImagesTool, `{"query":"side back"}`)
		case 5:
			return reply(previewWebTool, `{"numbers":[1],"purpose":"character"}`)
		case 6:
			back, _ = lastTool(req)["preview_id"].(string)
			return reply(selectRefsTool, choose())
		case 7:
			selection, _ = lastTool(req)["selection_id"].(string)
			if selection == "" {
				t.Errorf("selection: %v", lastTool(req))
			}
			return reply(importWebImagesTool, fmt.Sprintf(`{"selection_id":%q}`, selection))
		case 8:
			if len(req.Chat.Messages) != 2 || strings.Contains(requestText(req), "example.org") || strings.Contains(requestText(req), "肩章") {
				t.Errorf("核验上下文泄漏 %d %s", len(req.Chat.Messages), excerpt(requestText(req), 160))
				return scriptedResult(req), nil
			}
			return reply(verifyOutfit, `{"items":[{"view":"partial","status":"match","seen":"绿斗篷"},{"view":"back","status":"wrong_person","seen":"蓝盔"}]}`)
		case 9:
			var res outfitReport
			b, _ := json.Marshal(lastTool(req))
			if json.Unmarshal(b, &res) != nil || len(res.Items) != 2 {
				t.Errorf("核验失败 %s", b)
				return scriptedResult(req), nil
			}
			first, second = res.Items[0].Revision, res.Items[1].Revision
			return reply("propose_character", fmt.Sprintf(`{"name":"旅人","appearance":"绿披风","references":[%q,%q],"uses":["正","背"]}`, first, second))
		case 10:
			if lastTool(req)["name"] != nil {
				t.Error("错人通过")
			}
			return reply("propose_character", fmt.Sprintf(`{"name":"旅人","appearance":"绿披风","references":[%q],"uses":["可见斗篷"]}`, first))
		case 11:
			if lastTool(req)["inspection"] == nil || lastTool(req)["missing"] == nil {
				t.Errorf("应提示推演 %v", lastTool(req))
			}
			return reply(generationOfferTool, `{"purpose":"character_sheet","title":"旅人","model":"gpt-image-2","parameters_json":"{\"aspect_ratio\":\"16:9\"}","prompt":"完整正侧背。"}`)
		case 12:
			if lastTool(req)["art_cg"] != outfitArt["cg"] {
				t.Errorf("未生成 %v", lastTool(req))
			}

		}
		return scriptedResult(req), nil
	}
	r, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "查旅人设定视角"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, r.ID); err != nil {
		t.Fatal(err)
	}
	if selection == "" || front == "" || back == "" || front == back || first == "" || f.count("creative_nodes", "canvas_id=$1", f.canvasID) != 4 {
		t.Fatal("没有建立跨批选图", front, back, selection)
	}
	other := f.conversation(f.alice, f.canvasID)
	i := 0
	f.vendor.script = func(_ context.Context, req llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		i++
		switch i {
		case 1:
			return scriptedResult(req, call("a", 0, inspectOutfit, fmt.Sprintf(`{"subject":"旅人","references":[%q,%q]}`, first, second))), nil
		case 2:
			if len(req.Chat.Messages) != 2 || len(req.Chat.Messages[1].Blocks) != 6 {
				t.Errorf("原图未送核验 %s", excerpt(requestText(req), 100))
			}
			return scriptedResult(req, call("b", 0, verifyOutfit, `{"items":[{"view":"front","status":"match","seen":"绿披风"},{"view":"back","status":"match","seen":"背面系带"}]}`)), nil
		case 3:
			return scriptedResult(req, call("c", 0, "propose_character", fmt.Sprintf(`{"name":"旅人","appearance":"绿披风","references":[%q,%q],"uses":["正","背"]}`, first, second))), nil
		case 4:
			if lastTool(req)["inspection"] == nil {
				t.Errorf("未保存手选证据 %v", lastTool(req))
			}
		}
		return scriptedResult(req), nil
	}
	r, err = f.startRun(f.alice, other.ID, consent.ID, InstructionSegment{Type: "text", Text: "手选两张复核"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, r.ID); err != nil || i != 4 {
		t.Fatal(err, i)
	}

}

func TestShootDemoOutfitDirection(t *testing.T) {
	for k, s := range outfitArt {
		got, err := outfitDirection("同一套披风正侧背。", k)
		if err != nil || !strings.HasPrefix(got, s) || !ValidOutfitPrompt(got) {
			t.Fatal(k, got, err)
		}
	}
	for _, v := range []string{"精细干净的赛璐璐上色", "2D 赛璐璐角色设定图", "cel-shaded", "photorealistic"} {
		if _, err := outfitDirection(v, "cg"); err == nil || ValidOutfitPrompt(outfitArt["cg"]+v) {
			t.Fatal(v)
		}
	}
}

func TestShootDemoSheetQuality(t *testing.T) {
	outfitStudio = true
	t.Cleanup(func() { outfitStudio = false })
	v := sheetVerdict{Verdict: "pass"}
	if v.checkQuality() == nil {
		t.Fatal("缺项")
	}
	for _, k := range qualityKeys {
		v.Checks = append(v.Checks, qualityCheck{k, "pass", "正身可见"})
	}
	if v.checkQuality() != nil || v.Verdict != "pass" {
		t.Fatal(v)
	}
	v.Checks[4].Result = "unsure"
	if v.checkQuality() != nil || v.Verdict != "unsure" {
		t.Fatal(v)
	}
	v.Checks[2].Result = "revise"
	if v.checkQuality() != nil || v.Verdict != "revise" {
		t.Fatal(v)
	}
	v.Checks[1].Key = "identity"
	if v.checkQuality() == nil {
		t.Fatal("重复项")
	}
}

func TestShootDemoOutfitCoverage(t *testing.T) {
	for _, tc := range []struct {
		view, status string
		accept       bool
		gaps         int
	}{
		{"turnaround", "match", true, 0}, {"partial", "match", true, 3}, {"detail", "match", true, 3},
		{"side", "match", true, 2}, {"back", "wrong_outfit", false, 0}, {"front", "wrong_person", false, 0},
		{"front", "duplicate", false, 0}, {"front", "unclear", false, 0},
	} {
		v := characterProposal{References: []string{"picture"}}
		err := v.bindVerified(recommendation{}, map[string]outfitItem{"picture": {Revision: "picture", Status: tc.status, View: tc.view}})
		if (err == nil) != tc.accept || tc.accept && len(v.Inspection.Gaps) != tc.gaps {
			t.Fatal(tc, err)
		}
	}
}
