//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"fmt"
	"image/color"
	"io"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"
)

func TestShootDemoShotBasis(t *testing.T) {
	for _, basis := range []string{"provided", "offline", "skip", "no_match"} {
		s := shotResearch{Basis: basis, Inspiration: "现场退距短，先用近侧肩甲压前景"}
		if err := s.validate(0); err != nil {
			t.Fatal(err)
		}
		s.Selections = []string{"ccst_fake"}
		if s.validate(0) == nil {
			t.Fatal(basis)
		}
	}
	for _, r := range []shotResearch{
		{}, {Basis: "selected", Inspiration: "标题"}, {Basis: "offline", Inspiration: "https://example.org"},
		{Basis: "selected", Inspiration: "重复", Selections: []string{"id", "id"}},
		{Basis: "provided", Inspiration: "来源", Sources: []shotSource{{Host: "fake"}}},
	} {
		if r.validate(1) == nil {
			t.Fatal(r)
		}
	}
}

func TestShootDemoShotEvidence(t *testing.T) {
	useGenerationStudio(t)
	old, turn, imp, prev, dir := extensionProofTools, extensionTurnTools, extensionImageImport, referenceStudio, sheetDir
	oldDelegate := extensionDelegate
	defer func() {
		extensionDelegate = oldDelegate
		extensionProofTools, extensionTurnTools, extensionImageImport, referenceStudio, sheetDir = old, turn, imp, prev, dir
		childStudio, reviewStudio = false, false
	}()
	extensionProofTools = map[string]string{}
	data := testPNGBytes(t, 32, 24, color.RGBA{33, 80, 32, 255})
	op := &fakeWebImageOpener{handler: func(_ context.Context, addr string) (io.ReadCloser, error) {
		if strings.HasSuffix(addr, "bad") {
			return nil, fmt.Errorf("no pixels")
		}
		return io.NopCloser(bytes.NewReader(data)), nil
	}}
	enableResearchProofs(op)
	enableSelections()
	enableReferenceTools()
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	f.service.SetWebFetcher(&stubFetcher{imageResults: map[string][]webfetch.ImageSearchResult{"gesture": {
		{ImageURL: "https://example.org/pose.png", PageURL: "https://www.example.org/photo?private=123"},
		{ImageURL: "https://example.org/bad"},
	}}})
	f.service.SetWebImageImporter(nopWebImageImporter{})
	t.Chdir(t.TempDir())
	before := f.count("creative_nodes", "canvas_id=$1", f.canvasID)
	run := func(conv, msg string, script func(int, map[string]any) (string, string)) string {
		i := 0
		f.vendor.script = func(_ context.Context, req llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			i++
			var last map[string]any
			if i > 1 && len(req.Chat.Messages) == 2 && (strings.Contains(requestText(req), "分镜方向卡已展示") || strings.Contains(requestText(req), "确认脚本，准备 MJ 初稿")) {
				last = map[string]any{"compact": true}
			} else if i > 1 {
				last = lastTool(req)
			}
			name, raw := script(i, last)
			if name == "" {
				return scriptedResult(req), nil
			}
			return scriptedResult(req, call(fmt.Sprintf("c%d", n), 0, name, raw)), nil
		}
		r, err := f.startRun(f.alice, conv, consent.ID, InstructionSegment{Type: "text", Text: msg})
		if err != nil {
			t.Fatal(err)
		}
		if err = f.work(f.alice, r.ID); err != nil {
			t.Fatal(err)
		}
		return r.ID
	}
	offer := func(conv string) string {
		return run(conv, "两张场照", func(n int, _ map[string]any) (string, string) {
			if n == 1 {
				return choicesTool, `{"kind":"production","title":"制作方式","options":["实拍","CG 半合成","CG 全合成"],"rows":[{"id":"s1","label":"01"},{"id":"s2","label":"02"}]}`
			}
			return "", ""
		})
	}
	confirm := func(id string) string {
		return "开始规划 · 逐镜制作方式\n01 · 实拍 · 35mm · 2:3\n02 · 实拍\n选择单 " + id
	}
	proposal := func(id string) string {
		basis := `"basis":"offline"`
		if id != "" {
			basis = fmt.Sprintf(`"basis":"selected","selection_ids":[%q]`, id)
		}
		shot := `{"plate":"现场成片","focal_mm":35,"viewpoint":"低机位","tilt":"保持水平","camera":"退三米","light":"单灯","practical":"拍人","post":"无需合成","prompt":"full length, bent knee","title":"转身","mood":"坚定","beat":"前膝向外","framing":"全身","aspect":"2:3","inspiration":"前膝错开脸",` + basis + "}"
		return `{"subject":"展厅","shots":[` + shot + "," + shot + "]}"
	}
	var preview, selection string
	var wrapped bool
	run(c.ID, confirm(offer(c.ID)), func(n int, last map[string]any) (string, string) {
		switch n {
		case 1:
			return searchImagesTool, `{"query":"gesture"}`
		case 2:
			return previewWebTool, `{"purpose":"pose","numbers":[1,2]}`
		case 3, 4:
			if n == 3 {
				preview, _ = last["preview_id"].(string)
			} else if last["selection_id"] != nil {
				t.Error("claimed unreadable image")
			}
			return selectRefsTool, fmt.Sprintf(`{"purpose":"pose","items":[{"preview_id":%q,"number":%d,"use":"前膝与肩反向"}]}`, preview, 5-n)
		case 5:
			selection, _ = last["selection_id"].(string)
			if selection == "" {
				t.Errorf("no selection %v", last)
			}
			return directionTool, proposal(preview)
		case 6:
			if last["shots"] != nil {
				t.Error("accepted raw preview")
			}
			return directionTool, proposal(selection)
		case 7:
			wrapped = last["compact"] == true
		}
		return "", ""
	})
	if selection == "" || !wrapped {
		t.Fatalf("missing evidence or compact reply %v", wrapped)
	}
	var published string
	if err := f.db.QueryRow("SELECT output->>'result' FROM creative_agent_steps WHERE state='succeeded' AND tool_key='propose_shots' AND account_id=$1", f.alice.AccountID()).Scan(&published); err != nil || strings.Count(published, "example.org") != 2 || strings.Contains(published, "private") {
		t.Fatalf("missing source or URL leaked %v %.180s", err, published)
	}
	verify := func(conv, text, id string, want bool) {
		done := false
		run(conv, text, func(n int, last map[string]any) (string, string) {
			if n == 1 {
				return directionTool, proposal(id)
			}
			done = true
			if (last["compact"] == true) != want {
				t.Errorf("evidence scope %v %v", want, last)
			}
			return "", ""
		})
		if !done {
			t.Error("not checked")
		}
	}
	verify(c.ID, "沿用参考", selection, true)
	checkSocialChoice(t, f, c.ID, true)
	verify(c.ID, "离线改稿", "", true)
	// A valid character selection still cannot authorize a pose or composition.
	var role string
	run(c.ID, "只核对服装", func(n int, last map[string]any) (string, string) {
		switch n {
		case 1:
			return searchImagesTool, `{"query":"gesture"}`
		case 2:
			return previewWebTool, `{"purpose":"character","numbers":[1]}`
		case 3:
			return selectRefsTool, fmt.Sprintf(`{"purpose":"character","identity":"服装示意","items":[{"preview_id":%q,"number":1,"use":"正面肩甲"}]}`, last["preview_id"])
		case 4:
			role, _ = last["selection_id"].(string)
		}
		return "", ""
	})
	if role == "" {
		t.Fatal("missing character selection")
	}
	verify(c.ID, "误把设定当动作", role, false)
	other := f.conversation(f.alice, f.canvasID)
	checkSocialChoice(t, f, other.ID, false)
	verify(other.ID, confirm(offer(other.ID)), selection, false)
	if _, err := f.db.Exec("UPDATE creative_agent_blocks SET hidden=true WHERE account_id=$1 AND source_key=$2", f.alice.AccountID(), "call:"+selection); err != nil {
		t.Fatal(err)
	}
	verify(c.ID, "不可使用已隐藏的依据", selection, false)
	// The V31 tool should return a correction for the affected shot before
	// publishing a compact acknowledgement. No second lookup is required.
	oldIntent := intentStudio
	intentStudio = true
	defer func() { intentStudio = oldIntent }()
	rev := f.conversation(f.alice, f.canvasID)
	good := strings.ReplaceAll(proposal(""), `"prompt":"full length, bent knee"`, `"projection":"Sky above her head and below both boots, roof beams behind.","prompt":"A dancer springs forward, knee folded."`)
	bad := strings.Replace(good, "A dancer springs forward", "Overhead view of the dancer", 1)
	recovered := false
	run(rev.ID, confirm(offer(rev.ID)), func(n int, last map[string]any) (string, string) {
		switch n {
		case 1:
			return directionTool, bad
		case 2:
			if last["compact"] == true {
				t.Fatal("published an overhead view against a low camera")
			}
			return directionTool, good
		case 3:
			recovered = last["compact"] == true
		}
		return "", ""
	})
	if !recovered {
		t.Fatal("corrected proposal was not published")
	}
	if op.count() != 3 || before != f.count("creative_nodes", "canvas_id=$1", f.canvasID) {
		t.Fatal("unexpected fetch or write", op.count())
	}
}
