package creativeagent

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestVisualToolPlacement(t *testing.T) {
	h, ids := visualFixture(t, 256, 300)
	src := visualRead("first", ids[0], 10)
	src[0].ToolCalls = append(src[0].ToolCalls, schema.ToolCall{ID: "other", Function: schema.FunctionCall{Name: readCanvasTool, Arguments: "{}"}})
	src = append(src, schema.ToolMessage(`{"nodes":[]}`, "other"), schema.UserMessage("后续补充"))
	orig := src[1].Content
	for _, provider := range []llmgateway.ProviderKey{llmgateway.ProviderOpenAIResponses, llmgateway.ProviderAnthropicMessage, llmgateway.ProviderGoogleGemini, llmgateway.ProviderOpenAICompatible} {
		h.held.Model.Provider = provider
		msg := visualBind(t, h, src)
		if msg[1].Blocks[0].Text != orig || msg[2].ToolCallID != "other" || msg[len(msg)-1].Blocks[0].Text != "后续补充" {
			t.Errorf("%s image displaced or receipt lost", provider)
			continue
		}
		owner := 1
		if provider == llmgateway.ProviderOpenAICompatible {
			owner = 3
		}
		b := msg[owner].Blocks
		if len(b) < 3 || b[len(b)-1].Image == nil || b[len(b)-1].Image.RevisionID != ids[0] {
			t.Errorf("missing inline image %s", provider)
			continue
		}
		var g receiptGroup
		if json.Unmarshal([]byte(b[len(b)-2].Text), &g) != nil || len(g.Views) != 1 {
			t.Fatal("receipt not adjacent")
		}
		if _, ok := recordedView(msg, g.Views[0].Grid); !ok {
			t.Fatal("original grid not recoverable")
		}
		if src[1].Content != orig {
			t.Fatal("modified input")
		}
	}
}

func TestVisualOmitPreservesBody(t *testing.T) {
	text := llmgateway.Block{Kind: llmgateway.BlockText, Text: `{"next_event":"6","revision":"5"}`}
	img := llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{RevisionID: "p"}}
	sibling := llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{RevisionID: "q"}}
	for _, blocks := range [][]llmgateway.Block{{text, img}, {text, img, sibling}} {
		old := slices.Clone(blocks)
		wire := []llmgateway.Message{{Role: llmgateway.RoleTool, ToolCallID: "a", Blocks: blocks}}
		omitBoundView(wire, "p")
		if !reflect.DeepEqual(blocks, old) || wire[0].Blocks[0] != text || len(wire[0].Blocks) != len(old)-1 || len(old) == 3 && wire[0].Blocks[1] != sibling {
			t.Errorf("退图改写了原始正文、相邻图片或原始消息 %v", wire)
		}
	}
}

func TestDisclosureStableOrder(t *testing.T) {
	h, _ := visualFixture(t, 128)
	h.focus.image = true
	var initial []string
	for _, tool := range []string{"", readCanvasTool, editImageDocTool, readImageDocTool} {
		var src []*schema.Message
		if tool != "" {
			src = []*schema.Message{{Role: schema.Assistant, ToolCalls: []schema.ToolCall{{ID: "c", Function: schema.FunctionCall{Name: tool}}}}, schema.ToolMessage("{}", "c")}
		}
		infos, defs, _, err := h.chooseTools(t.Context(), src, 1<<20)
		checkLive(t, err)
		var names []string
		for i, d := range defs {
			if d.Name != infos[i].Name {
				t.Fatal("different gateway order")
			}
			names = append(names, d.Name)
		}
		if initial == nil {
			initial = names
		}
		if !slices.Equal(names, initial) {
			t.Errorf("unstable order after %s: %s", tool, strings.Join(names, ","))
		}
	}
}

func TestVisualLateImagesStayAfterEdit(t *testing.T) {
	img := llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{RevisionID: "m", Digest: "bytes1"}}
	body := llmgateway.Block{Kind: llmgateway.BlockText, Text: `{"document_id":"doc"}`}
	original := llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "look", Blocks: []llmgateway.Block{body}}
	edit := llmgateway.Message{Role: llmgateway.RoleAssistant, ToolCalls: []llmgateway.ToolCall{{ID: "edit", Name: editImageDocTool}}}
	for _, native := range []bool{false, true} {
		for _, test := range []string{"first", "repeat", "missed", "recall", "changed", "restore"} {
			t.Run(test, visualDeliveryCase(native, test, img, body, original, edit))
		}
	}
}

func visualDeliveryCase(native bool, test string, img, body llmgateway.Block, original, edit llmgateway.Message) func(*testing.T) {
	return func(t *testing.T) {
		blocks := []llmgateway.Block{{Kind: llmgateway.BlockText, Text: referenceLabel("m")}, img}
		p := visualPlacement{native: native, after: map[int]string{}, fresh: map[string]bool{"look": true}}
		prev := original
		p.put(&prev, blocks, false)
		sent := append([]llmgateway.Message{prev}, p.extra...)
		if test == "missed" {
			sent = []llmgateway.Message{original}
		}
		if test == "restore" {
			data, err := json.Marshal(sent)
			checkLive(t, err)
			sent = nil
			checkLive(t, json.Unmarshal(data, &sent))
		}
		next := visualPlacement{native: native, previous: previousToolImages("ok", sent), fresh: map[string]bool{"look": test == "first"}, after: map[int]string{}}
		if test == "changed" {
			changed := *img.Image
			changed.Digest = "later"
			blocks[1].Image = &changed
		}
		current := original
		next.put(&current, blocks, test == "recall")
		msgs := next.ordered(append([]llmgateway.Message{current, edit}, next.extra...), 2)
		imageAt, editAt := -1, -1
		for i, m := range msgs {
			if len(m.ToolCalls) > 0 {
				editAt = i
			}
			for _, b := range m.Blocks {
				if b.Image != nil {
					if imageAt >= 0 {
						t.Fatal("duplicate image")
					}
					imageAt = i
				}
			}
		}
		wantLater := test == "missed" || test == "recall" || test == "changed"
		if editAt < 0 || imageAt < 0 || (imageAt > editAt) != wantLater || msgs[0].Blocks[0] != body {
			t.Fatalf("native=%v, edit=%d image=%d wantLater=%v", native, editAt, imageAt, wantLater)
		}
	}
}

func TestDisclosureCanvasOnlyAfterRead(t *testing.T) {
	h, _ := visualFixture(t, 300)
	h.focus.image = true
	read := &schema.Message{Role: schema.Assistant, ToolCalls: []schema.ToolCall{{ID: "c", Function: schema.FunctionCall{Name: readCanvasTool, Arguments: "{}"}}}}
	var size int
	tools := func(reply string, budget int) []string {
		t.Helper()
		var src []*schema.Message
		if reply != "" {
			src = []*schema.Message{read, schema.ToolMessage(reply, "c")}
		}
		infos, defs, hint, err := h.chooseTools(t.Context(), src, budget)
		checkLive(t, err)
		size = toolDefinitionBytes(defs) + len(hint)
		var names []string
		for i, d := range defs {
			if infos[i].Name != d.Name {
				t.Fatalf("unpaired tool %s", d.Name)
			}
			names = append(names, d.Name)
		}
		return names
	}
	valid := `{"canvas_id":"canvas_a","nodes":[]}`
	base := tools("", 1<<20)
	exact := size
	if slices.Contains(base, editCanvasTool) || !slices.Contains(base, readCanvasTool) {
		t.Fatal(base)
	}
	failed := tools(`{"success":false,"code":"creative_tool_refused"}`, 1<<20)
	next := tools(valid, 1<<20)
	limited := tools(valid, exact)
	if !slices.Equal(failed, base) || !slices.Equal(limited, base) || !slices.Equal(next, append(slices.Clone(base), editCanvasTool)) {
		t.Fatalf("base=%v failed=%v next=%v limited=%v", base, failed, next, limited)
	}
}

// The binder's own receipt may follow the native body. No text in a tool's
// first block, even valid JSON and an image next to it, is a grid receipt.
func TestVisualToolReceiptIsSeparate(t *testing.T) {
	img := &llmgateway.ImageInput{RevisionID: "img", Digest: "bytes", PixelWidth: 64, PixelHeight: 80}
	v := viewReceipt{Ref: "O_test"}.attached(img)
	wire := []llmgateway.Message{{Role: llmgateway.RoleTool, ToolCallID: "look", Blocks: []llmgateway.Block{receiptBlock([]viewReceipt{v}), {Kind: llmgateway.BlockImageInput, Image: img}}}}
	if _, ok := recordedView(wire, v.Grid); ok {
		t.Fatal("trusted the tool's own text")
	}
	wire[0].Blocks = append([]llmgateway.Block{{Kind: llmgateway.BlockText, Text: "{}"}}, wire[0].Blocks...)
	if _, ok := recordedView(wire, v.Grid); !ok {
		t.Fatal("missing server receipt")
	}
}

func TestVisualRecallDoesNotBackdate(t *testing.T) {
	img := llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{RevisionID: "m", Digest: "bytes"}}
	body := llmgateway.Block{Kind: llmgateway.BlockText, Text: "{}"}
	read := llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "read", Blocks: []llmgateway.Block{body}}
	edit := llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "edit", Blocks: []llmgateway.Block{body}}
	recall := llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: referenceLabel("m")}, receiptBlock(nil), img}}
	prior := previousToolImages("done", []llmgateway.Message{read, edit, recall})
	if len(prior.near) != 0 {
		t.Fatal("batch-end image counted as synchronous read", prior)
	}
	p := visualPlacement{native: true, previous: prior, fresh: map[string]bool{}, after: map[int]string{}}
	p.put(&read, []llmgateway.Block{body, img}, false)
	if len(read.Blocks) != 1 || len(p.extra) != 1 {
		t.Fatal("late recall moved into old tool")
	}
	compat := visualPlacement{fresh: map[string]bool{"read": true}, after: map[int]string{}}
	compat.put(&read, []llmgateway.Block{{Kind: llmgateway.BlockText, Text: referenceLabel("m")}, img}, false)
	sent := compat.ordered(append([]llmgateway.Message{read, edit}, compat.extra...), 2)
	keyed := previousToolImages("ok", sent)
	if len(keyed.near) != 1 || !keyed.near[toolImageKey{"read", "m", "bytes"}] {
		t.Fatal("image leaked into a sibling result", keyed)
	}
}

func TestVisualIndividualMultiImagePlacement(t *testing.T) {
	for _, card := range []string{"", "card"} {
		for _, native := range []bool{false, true} {
			var pics []llmgateway.Block
			var web []webImportImageItem
			var views []characterAttachmentView
			for i, id := range []string{"A", "B"} {
				if card == "" {
					item := webImportImageItem{ContentRevisionID: id, NodeID: "node" + id}
					web = append(web, item)
					pics = append(pics, llmgateway.Block{Kind: llmgateway.BlockText, Text: formatWebImportAnchor(i+1, 2, item)})
				} else {
					views = append(views, characterAttachmentView{id, i + 1})
				}
				pics = append(pics, llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{RevisionID: id, Digest: "bytes" + id}})
			}
			p := &visualPlacement{native: native, previous: toolImageHistory{near: map[toolImageKey]bool{{"read", "A", "bytesA"}: true}}, fresh: map[string]bool{}, after: map[int]string{}}
			p.addSet(0, card, views, web, pics, map[string]bool{"A": true, "B": true})
			raw := `{"items":[],"title":"keep","images_omitted":[{"content_revision_id":"C","reason":"image_unreadable"}]}`
			if card != "" {
				raw = strings.Replace(raw, `"items":[]`, `"character":{}`, 1)
			}
			src := []*schema.Message{schema.ToolMessage(raw, "read")}
			wire := []llmgateway.Message{{Role: llmgateway.RoleTool, ToolCallID: "read", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: raw}}}, {Role: llmgateway.RoleAssistant, ToolCalls: []llmgateway.ToolCall{{ID: "edit"}}}}
			priority := &promptViews{order: []int{0}}
			if got := boundViewOrder(src, wire, priority, p.sets); !slices.Equal(got, []string{"A", "B"}) {
				t.Fatal(got)
			}
			all, err := p.withSets(wire, nil)
			checkLive(t, err)
			all = p.ordered(all, 2)
			var items []string
			for _, m := range all {
				if m.Role == llmgateway.RoleAssistant {
					items = append(items, "edit")
				}
				for _, b := range m.Blocks {
					if b.Image != nil {
						items = append(items, b.Image.RevisionID)
					}
				}
			}
			if !slices.Equal(items, []string{"A", "edit", "B"}) {
				t.Fatal(items)
			}
			kept, err := p.withSets(wire, map[string]bool{"B": true})
			checkLive(t, err)
			kept = p.ordered(kept, 2)
			b, err := json.Marshal(kept)
			checkLive(t, err)
			if !strings.Contains(string(b), "第 1 张") || strings.Contains(string(b), "第 2 张") || strings.Contains(string(b), "nodeB") ||
				!strings.Contains(string(b), "image_unreadable") || !strings.Contains(string(b), "context_image_byte_limit") || !strings.Contains(string(b), "keep") || wire[0].Blocks[0].Text != raw {
				t.Fatal(string(b))
			}
		}
	}
}

func TestDisclosureSameSetDifferentEntry(t *testing.T) {
	h, _ := visualFixture(t, 100)
	h.focus = toolFocus{image: true, scene: true}
	_, mixed, _, err := h.chooseTools(t.Context(), nil, 1<<20)
	checkLive(t, err)
	h.focus.scene = false
	names := []string{editSceneTool, readSceneTool, renderViewTool, exportShotsTool, poseCharacterTool, writeModelTool}
	page := toolPage{}
	for _, k := range names {
		page.Matches = append(page.Matches, toolMatch{Name: k})
	}
	args, _ := json.Marshal(map[string][]string{"names": names})
	result, _ := json.Marshal(page)
	src := []*schema.Message{{Role: schema.Assistant, ToolCalls: []schema.ToolCall{{ID: "q", Function: schema.FunctionCall{Name: searchToolsTool, Arguments: string(args)}}}}, schema.ToolMessage(string(result), "q")}
	_, found, _, err := h.chooseTools(t.Context(), src, 1<<20)
	checkLive(t, err)
	if !reflect.DeepEqual(mixed, found) {
		t.Fatalf("entry reordered tools: %s vs %s", toolOrderDigest(mixed), toolOrderDigest(found))
	}
}

func TestVisualSetFinalByteBoundary(t *testing.T) {
	h, ids := visualFixture(t, 1200, 1200)
	h.held.Model.Provider = llmgateway.ProviderOpenAIResponses
	src := []*schema.Message{schema.ToolMessage(`{"character":{},"title":"原始记录"}`, "look")}
	wire := []llmgateway.Message{{Role: llmgateway.RoleTool, ToolCallID: "look", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: src[0].Content}}}}
	var pics []llmgateway.Block
	for _, id := range ids {
		img, err := h.promptImage(t.Context(), id, 4096, false)
		checkLive(t, err)
		pics = append(pics, llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: img})
	}
	p := &visualPlacement{native: true, fresh: map[string]bool{"look": true}, after: map[int]string{}}
	p.addSet(0, "card", []characterAttachmentView{{ids[0], 1}, {ids[1], 2}}, nil, pics, map[string]bool{ids[0]: true, ids[1]: true})
	bind := func() llmgateway.ChatRequest {
		t.Helper()
		v := &promptViews{order: []int{0}}
		msg, _, _, err := h.fitViews(t.Context(), src, wire, v, nil, p)
		checkLive(t, err)
		return llmgateway.ChatRequest{Messages: msg, ModelKey: h.held.Model.ModelKey}
	}
	exact := int(llmgateway.EstimateInputTokens(bind()))
	for _, budget := range []int{exact, exact - 1, exact} {
		h.service.limits.InputTextBytes = budget
		actual := bind()
		got := materialImages(llmgateway.ProviderRequest{Chat: actual})
		if budget == exact && !slices.Equal(got, ids) {
			t.Fatal(got)
		}
		if budget < exact && (!slices.Equal(got, ids[:1]) || !strings.Contains(actual.Messages[0].Blocks[0].Text, "context_image_byte_limit")) {
			t.Fatal(actual.Messages)
		}
		if wire[0].Blocks[0].Text != src[0].Content || int(llmgateway.EstimateInputTokens(actual)) > budget {
			t.Fatal("source changed or overspent")
		}
	}
}
