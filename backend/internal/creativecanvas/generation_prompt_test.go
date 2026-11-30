package creativecanvas

import (
	"errors"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func TestCompilePromptReferencesPreservesAttachmentOrder(t *testing.T) {
	refs := []numberedPromptRef{
		{source: "text", kind: "text", text: "写实的夕阳", label: "文本1", ordinal: 1},
		{source: "image", kind: "image", label: "图1", ordinal: 2},
		{source: "video", kind: "video", label: "视频1", ordinal: 3},
		{source: "image", kind: "image", label: "图2", ordinal: 4},
	}
	got, err := compilePromptText("让 @[image] 按 @[video] 的构图，@[text]；再次使用 @[image]", refs)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(got, "让 [图1] 按 [视频1] 的构图，写实的夕阳；再次使用 [图1]") {
		t.Fatal(got)
	}
	for _, rule := range []string{"[图1] 对应附件第 2 项", "[视频1] 对应附件第 3 项", "[图2] 对应附件第 4 项"} {
		if !strings.Contains(got, rule) {
			t.Fatalf("missing %s: %s", rule, got)
		}
	}
	if _, err = compilePromptText("@[disconnected]", refs); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("dangling mention: %v", err)
	}
	text, err := compilePromptText("@[text]", refs[:1])
	if err != nil || text != "写实的夕阳" {
		t.Fatalf("text expansion: %s %v", text, err)
	}
}

func TestOrderedGenerationReferencesDraftThenInputsThenEdges(t *testing.T) {
	source, rev, draft := "source", "revision", "draft"
	g := graphState{Nodes: map[string]Node{source: {ID: source, ContentRevisionID: &rev}}, Inputs: map[string]NodeInput{
		"input":   {ID: "input", NodeID: "target", SourceNodeID: &source, Slot: "a", Ordinal: 0},
		"draft-z": {ID: "draft-z", NodeID: "target", DraftID: &draft, ContentRevisionID: &rev, Slot: "z", Ordinal: 0},
		"draft-a": {ID: "draft-a", NodeID: "target", DraftID: &draft, ContentRevisionID: &rev, Slot: "a", Ordinal: 1},
	}, Edges: map[string]Edge{"edge": {ID: "edge", SourceNodeID: source, TargetNodeID: "target", TargetPort: "a"}}}
	refs, readset, err := orderedGenerationRefs(g, "target")
	if err != nil {
		t.Fatal(err)
	}
	if len(refs) != 4 {
		t.Fatal(refs)
	}
	for i, want := range []string{"draft-a", "draft-z", "input", "edge"} {
		if refs[i].id != want {
			t.Fatal(refs)
		}
	}
	if !readset[source]["data"] || !readset["target"]["data"] {
		t.Fatal(readset)
	}
	n := g.Nodes[source]
	n.ContentRevisionID = nil
	g.Nodes[source] = n
	if _, _, err := orderedGenerationRefs(g, "target"); !errors.Is(err, ErrGraphIntegrity) {
		t.Fatalf("empty reference: %v", err)
	}
}

func TestCharacterPromptViewLabels(t *testing.T) {
	cases := map[string]string{
		"front":         "正面",
		"three_quarter": "四分之三侧",
		"side":          "侧面",
		"back":          "背面",
		"face":          "脸部特写",
		"full_body":     "全身",
		"detail":        "细节",
		"turnaround":    "设定图（多视角同框）",
		"other":         "参考图",
		"unknown":       "参考图",
		"":              "参考图",
	}
	for view, want := range cases {
		if got := characterViewPromptLabel(view); got != want {
			t.Fatalf("characterViewPromptLabel(%q) = %q, want %q", view, got, want)
		}
	}
}

func TestCharacterPromptCompilationWithMetadataViewsAndNoAliases(t *testing.T) {
	// Multi-view character with IP, Work, Variant, turnaround + face(with note).
	// Aliases (such as "木偶") are never stored on GenerationCharacter or emitted.
	charMulti := &GenerationCharacter{
		NodeID:     "node-char-1",
		Name:       "桑多涅",
		Images:     [2]int{1, 2},
		ipName:     "原神",
		work:       "提瓦特篇",
		variant:    "愚人众执行官",
		appearance: "浅金短发，浅蓝眼瞳，深色宫廷裙与机械护手。",
	}
	// Single-view simple character without IP/Work/Variant stays free of empty separators.
	charSimple := &GenerationCharacter{
		NodeID:     "node-char-2",
		Name:       "云",
		Images:     [2]int{3, 3},
		appearance: "青绿色短发。",
	}
	refs := []numberedPromptRef{
		{source: charMulti.NodeID, kind: "image", label: "图1", ordinal: 1, character: charMulti, view: "turnaround"},
		{source: charMulti.NodeID, kind: "image", label: "图2", ordinal: 2, character: charMulti, view: "face", viewNote: "瞳色与发饰以此为准"},
		{source: charSimple.NodeID, kind: "image", label: "图3", ordinal: 3, character: charSimple, view: "front"},
		{source: "bg-img", kind: "image", label: "图4", ordinal: 4},
	}

	compiled, err := compilePromptText("@[node-char-1] 与 @[node-char-2] 在 @[bg-img] 场景中合影", refs)
	if err != nil {
		t.Fatal(err)
	}
	full := appendCharacterSettings(compiled, []*GenerationCharacter{charMulti, charSimple})

	if !strings.HasPrefix(full, "「桑多涅」（[图1]–[图2]） 与 「云」（[图3]） 在 [图4] 场景中合影") {
		t.Fatalf("inline mention formatting changed: %s", full)
	}
	for _, want := range []string{
		"[图1] 对应附件第 1 项（角色「桑多涅」· 设定图（多视角同框））",
		"[图2] 对应附件第 2 项（角色「桑多涅」· 脸部特写：瞳色与发饰以此为准）",
		"[图3] 对应附件第 3 项（角色「云」· 正面）",
		"[图4] 对应附件第 4 项。",
		"- 「桑多涅」（[图1]–[图2]；IP：原神 / 作品：提瓦特篇 / 版本：愚人众执行官）：浅金短发，浅蓝眼瞳，深色宫廷裙与机械护手。",
		"- 「云」（[图3]）：青绿色短发。",
	} {
		if !strings.Contains(full, want) {
			t.Fatalf("missing %q in compiled prompt:\n%s", want, full)
		}
	}
	for _, forbidden := range []string{"木偶", "（[图3]；", "IP： /", "/ 版本：）"} {
		if strings.Contains(full, forbidden) {
			t.Fatalf("unexpected %q in compiled prompt:\n%s", forbidden, full)
		}
	}

	// Partial metadata (IP + Variant, no Work) formats cleanly without empty middle segment.
	charPartial := GenerationCharacter{Name: "芙宁娜", Images: [2]int{1, 2}, ipName: "原神", variant: "常服"}
	if got, want := charPartial.promptHeading(), "「芙宁娜」（[图1]–[图2]；IP：原神 / 版本：常服）"; got != want {
		t.Fatalf("promptHeading = %q, want %q", got, want)
	}
}
