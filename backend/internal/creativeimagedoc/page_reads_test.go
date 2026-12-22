package creativeimagedoc

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestPageEditReadsSurviveCompilation(t *testing.T) {
	a, b := pageLayer(testAgentA, 0), pageLayer(testAgentB, 1)
	a.Mask = &LayerMask{Default: "white", Enabled: true, Density: 1, Root: "m2_" + strings.Repeat("a", 64)}
	p := pageFixture(t, a, b)
	plan, err := pagePlanFor(t, p, `{"op":"load_mask","id":"@a"},{"op":"sample","x":2,"y":9},{"op":"fill","id":"@b","color":"#ff3344"}`)
	if err != nil {
		t.Fatal(err)
	}
	var input pageEditInput
	if err = json.Unmarshal(plan.Input, &input); err != nil {
		t.Fatal(err)
	}
	op, _ := json.Marshal(agentCommand{"op": "set_layer_pixels", "id": b.ID, "manifest_root_id": "m2_" + strings.Repeat("b", 64), "pixel_bounds": b.Bounds})
	result := pageEditResult{Ops: []json.RawMessage{op}, Sample: "#39766d"}
	before, _ := decodeState(p.Base.Content.Payload)
	source := "layer:" + a.ID
	target := "layer:" + b.ID + ":pixels"
	for _, replay := range []bool{false, true} {
		if replay {
			input.History, input.Operations = input.Operations[:1], input.Operations[1:]
		}
		batch, err := result.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
		if err != nil {
			t.Fatal(err)
		}
		after, _, _, err := runOps(t.Context(), p.Base, batch.Ops)
		if err != nil {
			t.Fatal(err)
		}
		sources, err := input.reads()
		if err != nil {
			t.Fatal(err)
		}
		_, reads := actionDependencies(&creativedocument.AppliedCommand{Kinds: []string{"set_layer_pixels"}, Operations: batch.Ops, CheckedUnits: batch.Touched, Changed: []string{target}}, before, after, sources...)
		if !slices.Equal(reads, []string{"canvas", source, source + ":mask"}) {
			t.Fatalf("replay=%v reads=%v", replay, reads)
		}
		ev := store.ImageEventRow{Revision: 4, Seq: 4, ID: "b", Kind: "edit", Actor: "agent", Run: "other", Changed: []string{target}, HardReads: reads}
		for _, unit := range []string{source + ":mask", source + ":pixels"} {
			prev := store.ImageEventRow{Revision: 3, Seq: 3, ID: "a", Kind: "edit", Actor: "agent", Run: "run", Changed: []string{unit}}
			rp := runPlan{}
			rp.RunID = "run"
			rp.events = []store.ImageEventRow{prev, ev}
			rp.projectEntries(after, []int64{3})
			want := unit == source+":mask"
			review := reviewPlan{Unit: unit}
			if got := rp.Entries[0].Blocked != nil; got != want || review.stale(ev) != want {
				t.Fatalf("unit=%s blocked=%v stale=%v", unit, got, review.stale(ev))
			}
		}
	}
}

func TestPageEditFixedColourContext(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0), pageLayer(testAgentB, 1))
	const paint = `{"op":"fill","id":"@b","color":"#39766d"}`
	plain, err := pagePlanFor(t, p, paint)
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{
		`{"op":"sample","x":2,"y":9}`,
		`{"op":"sample","id":"@a","x":2,"y":9}`,
		`{"op":"set_context","ids":["@a"],"foreground":"#39766d"}`,
	} {
		raw := source + "," + paint
		plan, err := pagePlanFor(t, p, raw)
		if err != nil || !slices.Equal(plan.Touched, plain.Touched) || !slices.Equal(plan.Targets, plain.Targets) {
			t.Fatal("read-only context changed the independent write", raw, plan.Touched, err)
		}
		delete(p.Scope.layers, testAgentA)
		if _, err = pagePlanFor(t, p, raw); err == nil {
			t.Fatal("unread source accepted", raw)
		}
		p.Scope.layers[testAgentA] = true
	}
}

func TestPageEditSourceFaces(t *testing.T) {
	a := "layer:" + testAgentA
	for raw, want := range map[string][]string{
		`{"op":"sample","id":"@a","face":"mask","x":2,"y":9}`: nil,
		`{"op":"sample","id":"@a","x":2,"y":9}`:               nil,
		`{"op":"sample","x":2,"y":9}`:                         nil,
		`{"op":"copy_selection","id":"@a"}`:                   {a, a + ":pixels"},
		`{"op":"set_context","ids":["@a"]}`:                   nil,
	} {
		input := pageEditInput{Operations: agentTestInputs(t, raw)}
		got, err := input.reads()
		if err != nil || !slices.Equal(got, want) {
			t.Errorf("%s: %v %v", raw, got, err)
		}
	}
}

func TestPagePaintLimitedClarity(t *testing.T) {
	l := pageLayer(testAgentA, 0)
	top := agentTestLayer(testAgentB, 1)
	top.Kind = "adjustment"
	if err := json.Unmarshal([]byte(`{"type":"clarity_dehaze","version":1,"settings":{"clarity":60,"dehaze":0,"sharpness":80,"masking":0}}`), &top.Adjustment); err != nil {
		t.Fatal(err)
	}
	p := pageFixture(t, l, top)
	p.Selection = &AgentSelection{DocumentID: p.DocumentID, Revision: 3, LayerID: l.ID, ID: "s", Face: "image", Usage: "limited", ManifestID: "m2_" + strings.Repeat("a", 64)}
	p.Kind = "paint_image"
	targeted := agentTestInputs(t, `{"document_id":"cwdoc_a","based_on_revision":"3","layer_id":"@a","params_schema":{"gain":{"min":0,"max":1,"step":0.1}},"params":{"gain":0.3},"code":"export default ({params}) => [{op:'fill',color:16777215,opacity:params.gain}]","seed":12}`)[0]
	p.Raw = targeted
	c, err := newPageCompiler(p)
	if err != nil {
		t.Fatal(err)
	}
	plainErr := c.allowLimited(*p.Selection, &pageOp{Op: "fill", ID: l.ID, Face: "image"})
	plan, codeErr := preparePaint(p)
	if plainErr == nil || codeErr == nil {
		t.Fatal("restricted paint accepted through neighborhood filter", plan)
	}
	p.Raw = []byte(strings.Replace(string(p.Raw), `"layer_id":"`+l.ID+`",`, "", 1))
	if _, err := preparePaint(p); err != nil {
		t.Fatalf("isolated effect rejected: %v", err)
	}
	top.Visible = false
	p.Base = pageFixture(t, l, top).Base
	p.Raw = targeted
	plan, err = preparePaint(p)
	if err != nil || !slices.Contains(plan.Touched, "layer:"+top.ID) {
		t.Fatal("hidden adjustment must be frozen", plan.Touched, err)
	}
	top.Visible = true
	cur := pageFixture(t, l, top).Base
	raw, _ := json.Marshal(map[string]any{"layers": []map[string]any{{"key": "default", "name": l.Name, "blend": l.Blend, "opacity": l.Opacity, "manifest_root_id": "m2_" + strings.Repeat("b", 64), "pixel_bounds": l.Bounds}}})
	if _, err := paintResult(raw, l.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := adoptPaint(t.Context(), store.TxAccountScope{}, p, plan, cur, raw); err == nil {
		t.Fatal("adjustment enabled during work")
	}
}

func TestPageEditStaleSelectionNeedsExplicitSource(t *testing.T) {
	b := pageLayer(testAgentB, 0)
	b.Mask = &LayerMask{Default: "white", Enabled: true, Density: 1}
	p := pageFixture(t, b)
	input := pageEditInput{History: agentTestInputs(t, `{"op":"load_mask","id":"@a","mask_version":"stale"}`)}
	for raw, valid := range map[string]bool{
		`{"op":"set_context","ids":["@b"]}`:             false,
		`{"op":"load_mask","id":"@b","mode":"add"}`:     false,
		`{"op":"load_mask","id":"@b","mode":"replace"}`: true,
		`{"op":"load_mask","id":"@b"}`:                  true,
		`{"op":"load_mask","id":"@a"}`:                  false,
		`{"op":"select","shape":"none"}`:                true,
	} {
		ops := agentTestInputs(t, raw)
		p.Raw, _ = json.Marshal(map[string]any{"operations": ops})
		c, err := newPageCompiler(p)
		if err != nil {
			t.Fatal(err)
		}
		plan, err := c.preparePageOps(t.Context(), store.TxAccountScope{}, p, input, ops)
		if (err == nil) != valid {
			t.Errorf("%s: %v", raw, err)
		}
		if valid {
			var frozen pageEditInput
			if json.Unmarshal(plan.Input, &frozen) != nil || len(frozen.History) != 0 {
				t.Errorf("stale selection retained: %s", plan.Input)
			}
		}
	}
}

func TestReferenceActivationAndReset(t *testing.T) {
	l := pageLayer(testAgentA, 0)
	p := pageFixture(t, l)
	p.Selection = &AgentSelection{DocumentID: p.DocumentID, Revision: 3, LayerID: l.ID, ID: "s", Face: "image", Usage: "reference", ManifestID: "m2_" + strings.Repeat("a", 64)}
	invert := json.RawMessage(`{"op":"select","shape":"invert"}`)
	shared := json.RawMessage(`{"op":"select","shape":"shared","input_id":"$shared"}`)
	none := json.RawMessage(`{"op":"select","shape":"none"}`)
	c, err := newPageCompiler(p)
	if err != nil {
		t.Fatal(err)
	}
	var input pageEditInput
	if err = c.bindSelection(&p, &input, []json.RawMessage{invert}); err != nil || input.Selection == nil || input.Reference != nil {
		t.Fatal("I5 lost its original explicit input", err)
	}
	p.Selection.passive = true
	input = pageEditInput{}
	if err = c.bindSelection(&p, &input, []json.RawMessage{shared}); err != nil || input.Selection != nil || input.Reference == nil {
		t.Fatal("D1 reference activated too early", err)
	}
	p.Base.UnitRevs["layers"] = 4
	input = pageEditInput{History: []json.RawMessage{shared}}
	if err = c.bindSelection(&p, &input, nil); err == nil {
		t.Fatal("lost an active selection")
	}
	input.History = append(input.History, none)
	if err = c.bindSelection(&p, &input, nil); err != nil || len(input.History) != 0 || p.Selection != nil {
		t.Fatal("selection still active after clear", err)
	}
}
