//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/color"
	"io"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type socialStub struct{ calls []string }

func (f *socialStub) Images(_ context.Context, q, token string) (socialsearch.Page, error) {
	f.calls = append(f.calls, q+"/"+token)
	p := socialsearch.Page{Next: "private-token"}
	for i := 1; i <= 20; i++ {
		id := fmt.Sprint(i)
		p.Items = append(p.Items, socialsearch.Candidate{Image: socialsearch.Image{ID: id, Post: "same-post", Title: "cos"},
			Original: "https://img.example.org/private-" + id + ".png", Preview: "https://img.example.org/thumb-" + id, Page: "https://www.xiaohongshu.com/explore/abcdef"})
	}
	return p, nil
}

func TestShootDemoSocialResearch(t *testing.T) {
	useGenerationStudio(t)
	old, turn, imp, prev, dir, delegate := extensionProofTools, extensionTurnTools, extensionImageImport, referenceStudio, sheetDir, extensionDelegate
	defer func() {
		extensionProofTools, extensionTurnTools, extensionImageImport, referenceStudio, sheetDir, extensionDelegate = old, turn, imp, prev, dir, delegate
		childStudio, reviewStudio = false, false
	}()
	extensionProofTools = map[string]string{}
	data := testPNGBytes(t, 32, 36, color.RGBA{12, 34, 56, 255})
	op := &fakeWebImageOpener{handler: func(_ context.Context, url string) (io.ReadCloser, error) {
		if !strings.Contains(url, "thumb-") && !strings.HasSuffix(url, "/private-20.png") {
			return nil, fmt.Errorf("unexpected address")
		}
		return io.NopCloser(bytes.NewReader(data)), nil
	}}
	enableResearchProofs(op)
	enableSelections()
	enableReferenceTools()
	enableSocialTool()
	oldTextOnly := extensionTextOnly
	t.Cleanup(func() { extensionTextOnly = oldTextOnly })
	enablePickerTools()
	sheetDir = t.TempDir()
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	imptr, err := creativemedia.NewWebImageImporter(newTestMediaService(t), op)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebImageImporter(imptr)
	stub := &socialStub{}
	f.service.SetSocialSearch(socialsearch.Routes{socialsearch.XHS: stub})
	before := f.count("creative_nodes", "canvas_id=$1", f.canvasID)
	var id, pv, pick, block string
	first := `{"platform":"xiaohongshu","query":"持剑  cos"}`
	run := func(conv string, fn func(int, map[string]any) (string, string)) string {
		i := 0
		f.vendor.script = func(_ context.Context, req llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			i++
			if i == 8 && len(req.Chat.Tools) != 0 {
				t.Fatalf("unexpected tools after presentation %d", len(req.Chat.Tools))
			}
			var last map[string]any
			if i > 1 {
				last = lastTool(req)
			}
			if strings.Contains(requestText(req), "private-") {
				t.Error("leaked token or media URL")
			}
			name, args := fn(i, last)
			if name == "" {
				return scriptedResult(req), nil
			}
			return scriptedResult(req, call(fmt.Sprint("c", n), 0, name, args)), nil
		}
		r, e := f.startRun(f.alice, conv, consent.ID, InstructionSegment{Type: "text", Text: "只搜索小红书"})
		if e != nil {
			t.Fatal(e)
		}
		if e = f.work(f.alice, r.ID); e != nil {
			t.Fatal(e)
		}
		return r.ID
	}
	rid := run(c.ID, func(i int, last map[string]any) (string, string) {
		switch i {
		case 1:
			return searchSocialTool, first
		case 2:
			id, _ = last["search_id"].(string)
			if id == "" || last["next_cursor"] != id || last["count"] != float64(20) {
				t.Errorf("metadata %v", last)
			}
			return searchSocialTool, `{"platform":"xiaohongshu","query":"持剑 cos","type":"image"}`
		case 3:
			if last["search_id"] != id {
				t.Error("not reused")
			}
			return previewWebTool, fmt.Sprintf(`{"search_id":%q,"purpose":"pose","numbers":[1,2,3,4,5,6,20]}`, id)
		case 4:
			pv, _ = last["preview_id"].(string)
			block, _ = last["search_block"].(string)
			return selectRefsTool, fmt.Sprintf(`{"purpose":"pose","items":[{"preview_id":%q,"number":20,"use":"短边留空"}]}`, pv)
		case 5:
			pick, _ = last["selection_id"].(string)
			if pick == "" {
				t.Errorf("missing pick %v", last)
			}
			return searchSocialTool, fmt.Sprintf(`{"platform":"xiaohongshu","query":"换词","cursor":%q}`, id)
		case 6:
			if last["items"] != nil {
				t.Error("cursor scope")
			}
			return searchSocialTool, fmt.Sprintf(`{"platform":"xiaohongshu","query":"持剑 cos","cursor":%q}`, id)
		case 7:
			if last["items"] == nil {
				t.Errorf("missing page %v", last)
			}
			return presentResultsTool, "{}"
		}
		return "", ""
	})
	if len(stub.calls) != 2 || stub.calls[1] != "持剑 cos/private-token" || pick == "" || before != f.count("creative_nodes", "canvas_id=$1", f.canvasID) {
		t.Fatalf("dispatch %v", stub.calls)
	}
	if f.count("creative_agent_steps", "run_id=$1 AND tool_key='present_search_results' AND state='succeeded'", rid) != 1 {
		t.Fatal("handoff missing")
	}
	other := f.conversation(f.alice, f.canvasID)
	run(other.ID, func(i int, last map[string]any) (string, string) {
		if i == 1 {
			return previewWebTool, fmt.Sprintf(`{"search_id":%q,"numbers":[20]}`, id)
		}
		if last["preview_id"] != nil {
			t.Error("cross conversation")
		}
		return "", ""
	})
	q := ReferenceChoice{Canvas: f.canvasID, Run: rid, Block: block, Indices: []int{19}, Purpose: "pose"}
	if _, e := f.service.PickReferences(t.Context(), f.bob, q); e == nil {
		t.Fatal("cross account")
	}
	if addr, e := f.service.ReferencePreviewAddress(t.Context(), f.alice, q); e != nil || !strings.Contains(addr, "thumb-20") {
		t.Fatal(e)
	}
	firstPick, err := f.service.PickReferences(t.Context(), f.alice, q)
	if err != nil {
		t.Fatal(err)
	}
	var result creativecanvas.PlaceWebImagesResult
	if json.Unmarshal(firstPick, &result) != nil || result.ImportedCount != 1 {
		t.Fatal("no original")
	}
	if _, e := f.service.PickReferences(t.Context(), f.alice, q); e != nil || op.count() != 8 {
		t.Fatal("repeated write", e, op.count())
	}
	if err := os.Remove(socialPath(f.alice.AccountID(), id)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.ReferencePreviewAddress(t.Context(), f.alice, q); err == nil {
		t.Fatal("expired private page")
	}
	var proofBlock string
	if e := f.db.QueryRow("SELECT id FROM creative_agent_blocks WHERE run_id=$1 AND source_key=$2", rid, "call:"+pv).Scan(&proofBlock); e != nil {
		t.Fatal(e)
	}
	history, e := f.service.ShootResult(t.Context(), f.alice, rid, proofBlock)
	if e != nil || !strings.Contains(history.Result, "xiaohongshu.com/explore/") || strings.Contains(history.Result, "private-") {
		t.Fatal("expired note link", e)
	}
	// A channel-only handoff must not consume a lookup, even without any previous hits.
	oldInspiration := inspirationStudio
	t.Cleanup(func() { inspirationStudio = oldInspiration })
	inspirationStudio = true
	manual := f.conversation(f.alice, f.canvasID)
	only := run(manual.ID, func(i int, _ map[string]any) (string, string) {
		if i == 1 {
			return presentResultsTool, `{"title":"近卫阿米娅｜4 镜参考选图","channels":["场照压光","广角  人像"]}`
		}
		return "", ""
	})
	if len(stub.calls) != 2 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='present_search_results' AND state='succeeded'", only) != 1 {
		t.Fatal("channel-only handoff")
	}
	var invite string
	if err := f.db.QueryRow("SELECT output->>'result' FROM creative_agent_steps WHERE run_id=$1 AND tool_key='present_search_results' AND account_id=$2", only, f.alice.AccountID()).Scan(&invite); err != nil || !strings.Contains(invite, "广角 人像") || !strings.Contains(invite, "近卫阿米娅·4 镜参考选图") {
		t.Fatal("missing channel", err)
	}
	// Hand off an authenticated tool record. Browsing must stay completely
	// outside the model's ledger, even when the user reopens another window.
	native := &meteredStub{scope: f.alice.AccountID() + "/" + f.canvasID}
	f.service.SetSocialSearch(socialsearch.Routes{socialsearch.Pinterest: native})
	var head string
	search := run(manual.ID, func(i int, last map[string]any) (string, string) {
		if i == 1 {
			return searchSocialTool, `{"platform":"pinterest","query":"gesture drawing"}`
		}
		head, _ = last["search_id"].(string)
		return "", ""
	})
	var firstBlock string
	if e := f.db.QueryRow("SELECT id FROM creative_agent_blocks WHERE run_id=$1 AND source_key=$2", search, "call:"+head).Scan(&firstBlock); e != nil {
		t.Fatal(e)
	}
	check := func() []int {
		return []int{f.count("creative_agent_messages", "conversation_id=$1", manual.ID), f.count("creative_agent_steps", "run_id=$1", search), f.count("creative_run_inputs", "run_id=$1", search)}
	}
	counts := check()
	req := socialsearch.Request{Query: "gesture drawing", Platform: socialsearch.Pinterest}
	ref := PickerRef{Query: req.Query, Platform: req.Platform, Search: head, Run: search, Block: firstBlock}
	invalidRef := ref
	invalidRef.Block = "invalid"
	if _, e := f.service.PickerSearch(t.Context(), f.alice, f.canvasID, req, &invalidRef); e == nil {
		t.Fatal("bad record")
	}
	for i := 2; i <= 3; i++ {
		out, e := f.service.PickerSearch(t.Context(), f.alice, f.canvasID, req, &ref)
		if e != nil {
			t.Fatal(e)
		}
		next := out.(socialAnswer)
		if next.Batch.Page != i {
			t.Fatal("wrong native page")
		}
		ref = PickerRef{Query: req.Query, Platform: req.Platform, Search: next.Search, ID: next.Items[0].ID, Number: 1}
		if _, e := f.service.PickerImage(t.Context(), f.alice, f.canvasID, ref); e != nil {
			t.Fatal(e)
		}
	}
	if native.calls != 3 || !slices.Equal(counts, check()) {
		t.Fatal("manual browsing added context", counts, check())
	}

}

func TestShootDemoSocialClose(t *testing.T) {
	offer := `{"kind":"production","title":"制作方式","options":["实拍","CG 半合成","CG 全合成"],"rows":[{"id":"s1","label":"01"}]}`
	for _, tc := range []struct {
		body    string
		history bool
		compact bool
	}{{offer, false, true}, {offer, true, false}, {"{}", false, false}} {
		m := &schema.Message{Role: schema.Tool, Content: tc.body}
		if tc.history {
			m.Extra = map[string]any{"creative_history_group": 1}
		}
		reply, ids, err := finishSocialTurn(t.Context(), nil, m, choicesTool)
		if err != nil || len(ids) != 0 || (len(reply) == 2) != tc.compact {
			t.Fatal(tc)
		}
	}
}

func TestSocialPerShot(t *testing.T) {
	refs := []shotSource{{Number: 5}, {Number: 11}, {Number: 5}}
	for n, ok := range map[int]bool{11: true, 5: false, 1: false, -1: false} {
		if _, got := oneSource(refs, n); got != ok {
			t.Fatal(n)
		}
	}
	a := shotResearch{Basis: "selected", Inspiration: "借手臂", Selections: []string{"a", "b"}, Numbers: []int{11}}
	if a.validate(0) == nil {
		t.Fatal("unaligned selection")
	}
}
func checkSocialChoice(t *testing.T, f *fixture, conv string, want bool) {
	t.Helper()
	h := &runtimeHandler{service: f.service, current: &currentStep{}, scope: f.alice}
	h.held.ConversationID = conv
	h.held.Skill = &creativeskill.Snapshot{Origin: "platform"}
	h.held.Skill.Manifest.Metadata = map[string]any{"metadata": map[string]string{"social-after": "production"}}
	err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		return socialAdmission(t.Context(), tx, h, searchSocialTool, "{}")
	})
	if (err == nil) != want {
		t.Fatalf("social permission for current choice %v: %v", want, err)
	}
}

func TestShootDemoSocialOrder(t *testing.T) {
	runSocialOrder(t)
}
func TestShootDemoSocialOrderV31(t *testing.T) {
	oldIntent := intentStudio
	intentStudio = true
	defer func() { intentStudio = oldIntent }()
	runSocialOrder(t)
}
func runSocialOrder(t *testing.T) {
	useGenerationStudio(t)
	oldInspiration := inspirationStudio
	inspirationStudio = true
	t.Cleanup(func() { inspirationStudio = oldInspiration })
	old, turn, prev, dir, delegate := extensionProofTools, extensionTurnTools, referenceStudio, sheetDir, extensionDelegate
	defer func() {
		extensionProofTools, extensionTurnTools, referenceStudio, sheetDir, extensionDelegate = old, turn, prev, dir, delegate
		childStudio, reviewStudio = false, false
	}()
	extensionProofTools = map[string]string{}
	enableResearchProofs(&fakeWebImageOpener{})
	enableReferenceTools()
	enableSocialTool()
	oldTextOnly := extensionTextOnly
	t.Cleanup(func() { extensionTextOnly = oldTextOnly })
	enablePickerTools()
	sheetDir = t.TempDir()
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := libraryConsent(t, f, c.ID)
	stub := &socialStub{}
	pins := &socialStub{}
	f.service.SetSocialSearch(socialsearch.Routes{socialsearch.XHS: stub, socialsearch.Pinterest: pins})
	f.service.SetWebImageImporter(nopWebImageImporter{})
	pkg, err := creativeskill.ReadPackage(fstest.MapFS{"SKILL.md": {Data: []byte(`---
name: shoot-set
description: 先确认再调研
metadata:
  social-after: production
allowed-tools: offer_choices search_social present_search_results
---
先逐镜确认。`)}})
	if err != nil {
		t.Fatal(err)
	}
	v := publishStudioSkill(t, f, pkg)
	run := func(text string, commands ...string) string {
		i := 0
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
			if i >= len(commands) {
				return scriptedResult(r), nil
			}
			toolName := commands[i]
			i++
			input := `{"platform":"xiaohongshu","query":"近卫阿米娅 场照拍摄"}`
			if toolName == "testPins" {
				toolName = searchSocialTool
				input = `{"platform":"pinterest","query":"female sword lunge"}`
			}
			if q, ok := strings.CutPrefix(toolName, "pin:"); ok {
				toolName = searchSocialTool
				input = fmt.Sprintf(`{"platform":"pinterest","query":%q}`, q)
			}
			if toolName == "channels" {
				toolName = presentResultsTool
				input = `{"channels":["idol dance pose"],"channel_platform":"pinterest"}`
			}
			if toolName == choicesTool {
				input = `{"kind":"production","title":"制作方式","options":["实拍","CG 半合成","CG 全合成"],"rows":[{"id":"s1","label":"01","value":"CG 全合成"},{"id":"s2","label":"02","value":"CG 半合成"},{"id":"s3","label":"03","value":"实拍"}]}`
			}
			return scriptedResult(r, call(fmt.Sprintf("test%d", n), 0, toolName, input)), nil
		}
		r, e := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: text}, InstructionSegment{Type: "skill_ref", SkillID: v.SkillID, SkillVersionID: v.ID})
		if e != nil {
			t.Fatal(e)
		}
		if e = f.work(f.alice, r.ID); e != nil {
			t.Fatal(e)
		}
		return r.ID
	}
	id := run("三镜全合成、半合成、实拍，确认后调研", searchSocialTool, choicesTool)
	if len(stub.calls) != 0 {
		t.Fatal("search before approval")
	}
	run("按建议来", searchSocialTool)
	if len(stub.calls) != 0 {
		t.Fatal("unbound choice")
	}
	approved := run("开始规划 · 逐镜制作方式\n01 · CG 全合成\n02 · CG 半合成\n03 · 实拍\n视觉调研 · 允许小红书公开搜图与看图，先交我选图\n选择单 "+id, searchSocialTool)
	if len(stub.calls) != 1 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='search_social' AND state='succeeded'", approved) != 1 {
		t.Fatal("missing approved search", stub.calls)
	}
	run("沿用上次范围", "testPins")
	if len(pins.calls) != 0 {
		t.Fatal("legacy approval widened")
	}
	run("开始规划 · 逐镜制作方式\n01 · CG 全合成\n02 · CG 半合成\n03 · 实拍\n"+mixedChoice+"\n选择单 "+id, "testPins")
	if len(pins.calls) != 1 || pins.calls[0] != "female sword lunge/" {
		t.Fatal("missing pin search", pins.calls)
	}
	run("开始规划 · 逐镜制作方式\n01 · CG 全合成\n02 · CG 半合成\n03 · 实拍\n"+pinChoice+"\n选择单 "+id, searchSocialTool)
	if len(stub.calls) != 1 {
		t.Fatal("unexpected xhs search")
	}

	answer := func(mode string) string {
		return "开始规划 · 逐镜制作方式\n01 · CG 全合成\n02 · CG 半合成\n03 · 实拍\n" + mode + "\n选择单 " + id
	}
	invite := run(answer(pinChoice), "channels")
	if len(pins.calls) != 1 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='present_search_results' AND state='succeeded'", invite) != 1 {
		t.Fatal("keywords only")
	}
	run("只查可爱偶像，无剑", "pin:idol dance pose reference")
	run("只补低角度透视", "pin:low angle foreshortening pose")
	if len(pins.calls) != 3 || pins.calls[1] != "idol dance pose reference/" || pins.calls[2] != "low angle foreshortening pose/" {
		t.Fatal(pins.calls)
	}
	if intentStudio {
		run(answer(manualChoice), "testPins", "channels")
		if len(pins.calls) != 3 {
			t.Fatal("manual query sent")
		}
	}
	deny := run(answer(offlineChoice), "channels", searchSocialTool, "testPins")
	if len(pins.calls) != 3 || len(stub.calls) != 1 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='present_search_results' AND state='succeeded'", deny) != 0 {
		t.Fatal("offline search")
	}
	run(answer(mixedChoice), "pin:cute shy pose", searchSocialTool, "pin:telephoto portrait", "pin:fisheye pose")
	if len(pins.calls) != 5 || len(stub.calls) != 2 {
		t.Fatal("shared budget", pins.calls, stub.calls)
	}
}
