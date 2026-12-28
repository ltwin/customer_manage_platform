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

	"github.com/cloudwego/eino/schema"
	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
)

func TestShootDemoPickerGate(t *testing.T) {
	q := choiceSheet{Kind: "production", Title: "制作方式", Options: productionOptions}
	for _, n := range []string{"01", "02", "03", "04"} {
		q.Rows = append(q.Rows, choiceRow{ID: "s" + n, Label: n})
	}
	for _, mode := range []string{onlineChoice, offlineChoice, mixedChoice, pinChoice} {
		msg := "开始规划 · 逐镜制作方式\n01 · CG 全合成\n02 · CG 半合成\n03 · CG 半合成\n04 · 实拍\n" + mode + "\n选择单 ex"
		if len(methodsFromText(msg, "ex", q)) != 4 || methodsFromText(msg, "other", q) != nil {
			t.Fatal(mode)
		}
		if _, m := splitResearchChoice(strings.Split(msg, "\n")); m != mode {
			t.Fatal(m)
		}
	}
	for _, msg := range []string{`"offline"`, `{"blocks":[{"type":"text","text":"我选择了以下搜索结果"}]}`, `{}`} {
		if guardPickerMessage([]byte(msg), directionTool) == nil {
			t.Fatal(msg)
		}
	}
	for _, msg := range []string{`{"blocks":[{"type":"text","text":"我选择了以下搜索结果\n可参考"},{"type":"content_ref","ref_id":"ccrv_test"}]}`, `{"blocks":[{"type":"text","text":"本次跳过视觉调研，使用现有资料继续规划"}]}`} {
		if guardPickerMessage([]byte(msg), directionTool) != nil || guardPickerMessage([]byte(msg), searchSocialTool) == nil {
			t.Fatal(msg)
		}
	}
}

func TestShootDemoPickerSearch(t *testing.T) {
	old := sheetDir
	sheetDir = t.TempDir()
	defer func() { sheetDir = old }()
	f := setup(t)
	stub := &socialStub{}
	f.service.SetSocialSearch(socialsearch.Routes{socialsearch.XHS: stub})
	q := socialsearch.Request{Platform: socialsearch.XHS, Query: "持剑 cos"}
	ctx := t.Context()
	x, e := f.service.PickerSearch(ctx, f.alice, f.canvasID, q, nil)
	if e != nil {
		t.Fatal(e)
	}
	data, _ := json.Marshal(x)
	if strings.Contains(string(data), "private-") {
		t.Fatal("leak")
	}
	page := x.(socialAnswer)
	ref := PickerRef{Platform: q.Platform, Search: page.Search, Query: q.Query, Number: 2, ID: "2"}
	if _, e = f.service.PickerImage(ctx, f.alice, f.canvasID, ref); e != nil {
		t.Fatal(e)
	}
	if _, e = f.service.PickerImage(ctx, f.bob, f.canvasID, ref); e == nil {
		t.Fatal("account")
	}
	if _, e = f.service.PickerImage(ctx, f.alice, "other", ref); e == nil {
		t.Fatal("canvas")
	}
	if _, e = f.service.PickerSearch(ctx, f.alice, f.canvasID, q, &ref); e != nil || stub.calls[1] != "持剑 cos/private-token" {
		t.Fatal("page", e)
	}
	ref.Number = 3
	if _, e = f.service.PickerImage(ctx, f.alice, f.canvasID, ref); e == nil {
		t.Fatal("wrong number")
	}
	ref.Query = "changed"
	if _, e = f.service.PickerSearch(ctx, f.alice, f.canvasID, q, &ref); e == nil || len(stub.calls) != 2 {
		t.Fatal("scope")
	}
}

func TestShootDemoPickerBatch(t *testing.T) {
	old := sheetDir
	sheetDir = t.TempDir()
	defer func() { sheetDir = old }()
	f := setup(t)
	ctx := t.Context()
	data := testPNGBytes(t, 50, 54, color.RGBA{52, 40, 73, 255})
	op := &fakeWebImageOpener{handler: func(_ context.Context, url string) (io.ReadCloser, error) {
		if strings.HasSuffix(url, "-1.png") {
			return io.NopCloser(strings.NewReader("broken")), nil
		}
		return io.NopCloser(bytes.NewReader(data)), nil
	}}
	imp, err := creativemedia.NewWebImageImporter(newTestMediaService(t), op)
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetWebImageImporter(imp)
	f.service.SetSocialSearch(socialsearch.Routes{socialsearch.XHS: &socialStub{}})
	get := func(q string, i int) PickerRef {
		v, e := f.service.PickerSearch(ctx, f.alice, f.canvasID, socialsearch.Request{Query: q, Platform: socialsearch.XHS}, nil)
		if e != nil {
			t.Fatal(e)
		}
		p := v.(socialAnswer)
		return PickerRef{Platform: p.Platform, Search: p.Search, Query: p.Query, Number: i, ID: p.Items[i-1].ID}
	}
	refs := []PickerRef{get("压光", 3), get("人像", 1), get("持剑", 2)}
	batch := func(rs []PickerRef) PickerReceipt {
		res, e := f.service.PickerImport(ctx, f.alice, f.canvasID, uuid.NewString(), rs)
		if e != nil {
			t.Fatal(e)
		}
		return res
	}
	count := func() int { return f.count("creative_nodes", "canvas_id=$1", f.canvasID) }
	before := count()
	result := batch(refs)
	if count() != before+3 || result.Items[1].Status != "failed" || result.Items[2].Revision == "" {
		t.Fatalf("batch %+v", result)
	}
	bad := batch(refs[1:2])
	if bad.Items[0].Reason == "" || !bad.Items[0].Fallback {
		t.Fatal(bad)
	}
	swap := batch([]PickerRef{refs[2], refs[0]})
	if count() != before+3 || swap.Items[0].Node != result.Items[2].Node || swap.Items[0].Status != "existing" {
		t.Fatal("duplicate")
	}
	canvas, e := creativecanvas.GetCanvas(ctx, f.alice, f.canvasID)
	if e != nil {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(creativecanvas.UndoInput{CanvasID: f.canvasID, ChangeID: result.Change, ReadSet: creativecanvas.ReadSetFor(canvas)})
	if _, e := creativecanvas.Undo(ctx, f.alice, creativeops.Command{OperationID: uuid.NewString(), CreatedAt: time.Now().UTC(), Payload: raw}); e != nil || count() != before {
		t.Fatal("undo", e)
	}
	refs[1].UsePreview = true
	if batch(refs[1:2]).Items[0].Revision == "" {
		t.Fatal("explicit fallback")
	}
	if batch(refs[2:]).Items[0].Node == result.Items[2].Node {
		t.Fatal("reused retired id")
	}
}

func TestShootDemoPickerHandoff(t *testing.T) {
	proposal := &schema.Message{Role: schema.Tool, ToolName: directionTool, Content: `{"source":"ccrn_test","subject":"漫展","shots":[{"title":"回身","mood":"低调","beat":"收剑","aspect":"2:3","framing":"全身"}]}`}
	if !pickerAcknowledgement([]*schema.Message{proposal}) {
		t.Fatal("proposal not final")
	}
	if pickerAcknowledgement([]*schema.Message{proposal, schema.UserMessage("请继续")}) {
		t.Fatal("new input")
	}
	proposal.Content = "failed"
	if pickerAcknowledgement([]*schema.Message{proposal}) {
		t.Fatal("error must allow recovery")
	}
}

func TestShootDemoPickerCountsCanvasImages(t *testing.T) {
	var d directionBrief
	for i := 0; i < 4; i++ {
		d.Shots = append(d.Shots, directionShot{shotResearch: shotResearch{PickRevisions: []string{"r"}}})
	}
	_, note := proposalAcknowledgement(d)
	if !strings.Contains(note, "4 镜已关联参考") {
		t.Fatal(note)
	}
	d.Shots[0].PickRevisions = nil
	_, note = proposalAcknowledgement(d)
	if !strings.Contains(note, "3 镜已关联参考") {
		t.Fatal(note)
	}
}

func (f *socialStub) Notes(ctx context.Context, q, sort, token string) (socialsearch.Page, error) {
	return f.Images(ctx, q+sort, token)
}
func TestShootDemoBrowsePage(t *testing.T) {
	old := sheetDir
	sheetDir = t.TempDir()
	defer func() { sheetDir = old }()
	f := setup(t)
	stub := &socialStub{}
	f.service.SetSocialSearch(socialsearch.Routes{socialsearch.XHS: stub})
	q := socialsearch.Request{Platform: socialsearch.XHS, Query: "场照", Type: "note", Sort: "time_descending"}
	op := uuid.NewString()
	var page socialAnswer
	for range 2 {
		x, e := f.service.BrowsePage(t.Context(), f.alice, f.canvasID, q, nil, op)
		if e != nil {
			t.Fatal(e)
		}
		page = x.(socialAnswer)
	}
	if len(stub.calls) != 1 || page.Sort != q.Sort {
		t.Fatal("replay")
	}
	ref := PickerRef{Platform: q.Platform, Search: page.Search, Query: q.Query}
	q.Sort = "general"
	if _, err := f.service.PickerSearch(t.Context(), f.alice, f.canvasID, q, &ref); err == nil || len(stub.calls) != 1 {
		t.Fatal("cursor crossed order")
	}
	q.Sort = page.Sort
	if _, err := f.service.PickerSearch(t.Context(), f.alice, f.canvasID, q, &ref); err != nil || len(stub.calls) != 2 {
		t.Fatal("next", err)
	}
}

func TestShootDemoInspirationRecallWindow(t *testing.T) {
	call := func(name string) *schema.Message {
		c := schema.ToolCall{}
		c.Function.Name = name
		return &schema.Message{Role: schema.Assistant, ToolCalls: []schema.ToolCall{c}}
	}
	a := call(recallViewsTool)
	batch := []*schema.Message{a, call(readResultTool), a}
	if !usedRecallWindow(batch) || usedRecallWindow(batch[:1]) || usedRecallWindow(append(batch, call(previewWebTool))) || usedRecallWindow(append(batch, &schema.Message{Role: schema.User})) {
		t.Fatal("recall window")
	}
}

func TestShootDemoPinterestPermission(t *testing.T) {
	for _, tc := range []struct {
		mode      string
		xhs, pins bool
	}{
		{onlineChoice, true, false}, {mixedChoice, true, true}, {pinChoice, false, true}, {offlineChoice, false, false}, {"", false, false},
	} {
		if permitsSocial(tc.mode, socialsearch.XHS) != tc.xhs || permitsSocial(tc.mode, socialsearch.Pinterest) != tc.pins || permitsSocial(tc.mode, "other") {
			t.Fatal(tc.mode)
		}
	}
}

type albumStub struct {
	socialStub
	albums int
}

func (f *albumStub) Album(_ context.Context, post string) (socialsearch.Page, error) {
	f.albums++
	return socialsearch.Page{Kind: "album", Cost: 10, Items: []socialsearch.Candidate{
		{Image: socialsearch.Image{ID: "new", Post: post}, Original: "https://a.xhscdn.com/private-2.png!test?secret"},
		{Image: socialsearch.Image{ID: "other", Post: post}, Original: "https://a.xhscdn.com/another.png"},
	}}, nil
}
func TestShootDemoPickerAlbum(t *testing.T) {
	old := sheetDir
	sheetDir = t.TempDir()
	defer func() { sheetDir = old }()
	f := setup(t)
	stub := &albumStub{}
	f.service.SetSocialSearch(socialsearch.Routes{socialsearch.XHS: stub})
	ctx := t.Context()
	for _, query := range []string{"场照", "场照", "持剑"} {
		q := socialsearch.Request{Platform: socialsearch.XHS, Query: query}
		x, e := f.service.PickerSearch(ctx, f.alice, f.canvasID, q, nil)
		if e != nil {
			t.Fatal(e)
		}
		ref := PickerRef{Platform: q.Platform, Search: x.(socialAnswer).Search, Query: q.Query, Number: 2, ID: "2"}
		if _, e = f.service.PickerAlbum(ctx, f.bob, f.canvasID, ref); e == nil {
			t.Fatal("other account")
		}
		a, e := f.service.PickerAlbum(ctx, f.alice, f.canvasID, ref)
		if e != nil {
			t.Fatal(e)
		}
		p := a.(socialAnswer)
		if p.Kind != "album" || len(p.Items) != 2 || p.Items[0].ID != "2" || stub.albums != 1 || p.Cursor != "" {
			t.Fatal(p, stub.albums)
		}
		raw, _ := json.Marshal(p)
		if strings.Contains(string(raw), "secret") {
			t.Fatal("url leak")
		}
		ref.Search = p.Search
		ref.ID = "other"
		if v, e := f.service.PickerImage(ctx, f.alice, f.canvasID, ref); e != nil || v.ID != "other" {
			t.Fatal("lost album position", e)
		}
		if _, e = f.service.PickerAlbum(ctx, f.alice, f.canvasID, ref); e == nil {
			t.Fatal("nested album")
		}
	}
}

func TestShootDemoPickerScopes(t *testing.T) {
	const header = "我选择了以下搜索结果\n参考范围\n"
	const good = "图片 1 · 仅第 01、03 镜 · 重心\n图片 2 · 整组通用 · 光线"
	scoped, err := readPickerScopes(header+good, 2, 4)
	if err != nil || len(scoped) != 2 {
		t.Fatal(err)
	}
	for _, c := range []struct {
		i       int
		basis   string
		numbers []int
		ok      bool
	}{
		{1, "provided", []int{2, 1}, true}, {2, "no_match", nil, true}, {3, "provided", []int{1}, true},
		{2, "provided", []int{1}, false}, {3, "provided", []int{2}, false}, {1, "no_match", nil, false}, {4, "provided", nil, false}, {4, "provided", []int{3}, false},
	} {
		if (scoped.check(c.i, directionShot{shotResearch: shotResearch{Basis: c.basis, PickNumbers: c.numbers}}) == nil) != c.ok {
			t.Fatal(c)
		}
	}
	for _, bad := range []string{"", strings.Replace(good, "03", "01", 1), strings.Replace(good, "03", "05", 1), strings.Replace(good, "图片 2", "图片 1", 1)} {
		if _, e := readPickerScopes(header+bad, 2, 4); e == nil {
			t.Fatal("bad scopes", bad)
		}
	}
	if v, e := readPickerScopes("我选择了以下搜索结果\n图片 1 · old", 1, 2); v != nil || e != nil {
		t.Fatal("legacy")
	}
}

func TestShootDemoPickerRehearsal(t *testing.T) {
	old := intentStudio
	intentStudio = true
	defer func() { intentStudio = old }()
	msg := "确认分镜方向，现在请执行白模试摆并给我看候选图 · 跳过审片\n展馆\n01｜独立｜起势｜战斗｜全身｜21:9｜屈膝｜28mm · 低机位｜CG 全合成 · 图 1、2\n02｜独立｜回看｜温和｜半身｜2:3｜侧面回头｜｜实拍"
	d, ok := parseDirection(msg)
	if !ok || len(d.Shots) != 2 || d.Shots[0].Method != "CG 全合成" || len(d.Shots[0].PickNumbers) != 2 || len(d.Shots[1].PickNumbers) != 0 {
		t.Fatal(d)
	}
	for _, bad := range []string{"0", "1、1", "9", ""} {
		if _, ok = parseDirection(strings.Replace(msg, "1、2", bad, 1)); ok {
			t.Fatal("bad number", bad)
		}
	}
}
