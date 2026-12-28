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
