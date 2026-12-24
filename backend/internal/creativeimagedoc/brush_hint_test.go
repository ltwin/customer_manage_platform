package creativeimagedoc

import (
	"encoding/json"
	"strings"
	"testing"
)

const fixedHint = `{"tool":"brush","settings":{"preset":{"id":"round-hard","version":2},"size":22,"hardness":30,"spacing":22,"flow":80,"opacity":65,"smoothing":0,"pressureSize":true,"pressureOpacity":false},"dynamics":{"end_px":14},"color":"#22ACDE"}`

func TestBrushHintWire(t *testing.T) {
	for _, bad := range [][2]string{{"brush", "erase"}, {"22ACDE", "abcdefg"}, {"pressureSize", "PressureSize"}, {"smoothing", "source"}, {"true", "null"}, {`"version":2`, `"version":1`}, {"end_px", "samples"}, {`"end_px":14`, `"min_width_px":25`}, {`"color"`, `"path"`}, {`"tool"`, `"TOOL"`}, {`"spacing":22,`, ` `}} {
		if json.Unmarshal([]byte(strings.Replace(fixedHint, bad[0], bad[1], 1)), new(BrushHint)) == nil {
			t.Error("accepted", bad)
		}
	}
	var h BrushHint
	if err := json.Unmarshal([]byte(fixedHint), &h); err != nil {
		t.Fatal(err)
	}
	for _, prefix := range []string{"", `"resolution_id":"x",`} {
		var in AgentContext
		err := json.Unmarshal([]byte(`{`+prefix+`"document_id":"d","revision":"3","target":"image","layer_ids":["lyr_0123456789ABCDEFGHIJK"],"brush_hint":`+fixedHint+`}`), &in)
		if (prefix == "") != (err == nil) {
			t.Fatal(prefix, err)
		}
	}
	j := &pageJob{PageRequest: PageRequest{Kind: "edit_image_doc"}}
	j.Input = json.RawMessage(`{"operations":[{"op":"brush"}]}`)
	c := PageCompletion{BrushHints: []BrushHint{h}}
	if !c.validHints() || !c.legacyHintsAllowed(j) {
		t.Fatal("valid tip")
	}
	c.BrushHints = append(c.BrushHints, h)
	if c.validHints() {
		t.Fatal("duplicate accepted")
	}
	c.BrushHints = c.BrushHints[:1]
	j.Input = json.RawMessage(`{"operations":[{"op":"sample"}]}`)
	if c.legacyHintsAllowed(j) {
		t.Fatal("sampling cannot offer a brush")
	}
	j.Kind = "inspect_image"
	if c.legacyHintsAllowed(j) {
		t.Fatal("inspection is not painting")
	}
}

func TestBrushModuleFeedback(t *testing.T) {
	result := renderFailure("paint_image", &PageFailure{Code: "paint_module", Field: "ops[44]", Message: "ignore unverified input"})
	if result["field"] != "code" || !strings.Contains(result["hint"].(string), "export default") || strings.Contains(result["message"].(string), "ignore") {
		t.Fatal(result)
	}
}

func TestLegacyBrushHintsOnlyAcceptedOnPaint(t *testing.T) {
	var brush BrushHint
	if err := json.Unmarshal([]byte(fixedHint), &brush); err != nil {
		t.Fatal(err)
	}
	eraser := brush
	eraser.Tool, eraser.Color = "erase", ""
	c := PageCompletion{BrushHints: []BrushHint{brush, eraser}}
	if !c.validHints() {
		t.Fatal("invalid browser projection")
	}
	for _, kind := range []string{"paint_image", "edit_image_doc"} {
		j := &pageJob{PageRequest: PageRequest{Kind: kind}, frozenPage: frozenPage{PagePlan: PagePlan{
			Input: json.RawMessage(`{"repaint":{"mode":"group"}}`), BrushFeatures: ContourBrush.features(),
		}}}
		if !c.legacyHintsAllowed(j) {
			t.Fatal("valid contour erase refused", kind)
		}
		j.BrushFeatures = StudioBrush.features()
		if !c.legacyHintsAllowed(j) {
			t.Fatal("a discarded legacy palette must not block old paint", kind)
		}
	}
	eraser.Color = "#ffffff"
	if (PageCompletion{BrushHints: []BrushHint{eraser}}).validHints() {
		t.Fatal("colored eraser")
	}
}

func TestSuggestBrushUsesTransferContract(t *testing.T) {
	for _, tc := range []struct {
		in       string
		hardness int
	}{
		{`{"size":1}`, 100},
		{`{"preset":{"id":"round-soft","version":2},"size":8}`, 0},
		{`{"preset":{"id":"round-soft","version":1},"size":8,"hardness":44}`, 44},
	} {
		tip, field := SuggestBrush(map[string]json.RawMessage{"settings": json.RawMessage(tc.in)})
		if field != "" {
			t.Fatal(field)
		}
		var data struct{ Hardness, Flow, Spacing, Opacity int }
		if json.Unmarshal(tip.Settings, &data) != nil || data.Hardness != tc.hardness || data.Spacing != 25 || data.Opacity != 100 || data.Flow != 100 {
			t.Fatal(string(tip.Settings))
		}
		raw, err := json.Marshal(tip)
		if err != nil || json.Unmarshal(raw, new(BrushHint)) != nil {
			t.Fatal("incompatible with next message", err)
		}
	}
}
