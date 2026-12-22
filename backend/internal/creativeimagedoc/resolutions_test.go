package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Slow reference: look at each field independently in every version,
// including intermediate versions that ended up back at the baseline.
func referenceField(b, p string, timeline []string) (string, bool) {
	h := timeline[len(timeline)-1]
	if b == p || h == p {
		return h, true
	}
	for _, v := range timeline {
		if v != b {
			return h, false
		}
	}
	return p, true
}
func TestResolutionFieldReference(t *testing.T) {
	states := []string{"1", "0.6", "0.8"}
	for _, b := range states {
		for _, p := range states {
			for _, mid := range states {
				for _, h := range states {
					want, ok := referenceField(b, p, []string{mid, h})
					head := fieldSet{"name": "保留手工改名", "opacity": h}
					got, err := resolveFields(fieldSet{"name": "原名", "opacity": b}, fieldSet{"name": "原名", "opacity": p}, head, map[string]bool{"opacity": mid != b})
					if (err == nil) != ok || ok && (got["opacity"] != want || got["name"] != head["name"]) || head["opacity"] != h {
						t.Fatalf("%s -> %s, intervening %s then %s: %v %v", b, p, mid, h, got, err)
					}
				}
			}
		}
	}
}

func adjustmentFrame(t *testing.T, raw string) Layer {
	t.Helper()
	var a Adjustment
	if err := json.Unmarshal([]byte(raw), &a); err != nil {
		t.Fatal(err)
	}
	return Layer{ID: decisionLayer, Kind: "adjustment", Name: "调色", Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Adjustment: &a}
}

func TestResolutionAdjustmentGroups(t *testing.T) {
	base := adjustmentFrame(t, brightnessJSON)
	prop := adjustmentFrame(t, strings.Replace(brightnessJSON, "150", "75", 1))
	head := adjustmentFrame(t, strings.Replace(brightnessJSON, "-50", "30", 1))
	head.Name = "手工命名"
	want := adjustmentFrame(t, strings.Replace(strings.Replace(brightnessJSON, "-50", "30", 1), "150", "75", 1))
	want.Name = head.Name
	for _, test := range []struct{ b, p, h, w Layer }{{base, prop, head, want}, {prop, base, want, head}} {
		got, err := mergeAttributes(test.b, test.p, test.h, []string{"setting.brightness"})
		if err != nil || !reflect.DeepEqual(got, test.w) {
			t.Fatalf("%+v: %v", got, err)
		}
	}
	curve := adjustmentFrame(t, curvesJSON)
	proposal := adjustmentFrame(t, strings.Replace(curvesJSON, "128,127", "128,121", 1))
	live := adjustmentFrame(t, strings.Replace(curvesJSON, "128,127", "112,127", 1))
	if _, err := mergeAttributes(curve, proposal, live, []string{"setting.rgb"}); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("split one curve channel", err)
	}
	for _, change := range []func(*Layer){func(l *Layer) { l.X++ }, func(l *Layer) { l.Locked = true }, func(l *Layer) { l.Clipped = true }, func(l *Layer) { l.ID = "lyr_0123456789ABCDEFGHIJL" }} {
		h := head
		change(&h)
		if _, err := mergeAttributes(base, prop, h, []string{"setting.brightness"}); err == nil {
			t.Fatal("unsafe frame accepted")
		}
	}
}

func TestResolutionDependencyTimeline(t *testing.T) {
	head, err := decodeState(decisionFrame(t, 2, 0, false).Content.Payload)
	if err != nil {
		t.Fatal(err)
	}
	const pixels = decisionUnit + ":pixels"
	for _, tc := range []struct {
		name, u string
		ev      store.ImageEventRow
		blocked bool
	}{
		{"same colour", pixels, store.ImageEventRow{Kind: "protection", Layer: decisionLayer, Face: "image"}, true},
		{"other face", pixels, store.ImageEventRow{Kind: "protection", Layer: decisionLayer, Face: "mask"}, false},
		{"changed then restored", decisionUnit, store.ImageEventRow{Changed: []string{decisionUnit}, FieldWrites: map[string][]string{decisionUnit: {"opacity"}}}, true},
		{"separate field", decisionUnit, store.ImageEventRow{Changed: []string{decisionUnit}, FieldWrites: map[string][]string{decisionUnit: {"name"}}}, false},
		{"missing proof", decisionUnit, store.ImageEventRow{Changed: []string{decisionUnit}}, true},
		{"new layer painted", pixels, store.ImageEventRow{Changed: []string{pixels}}, true},
		{"sampled composite", decisionUnit, store.ImageEventRow{Sampled: true}, true},
		{"paint after resize", "canvas", store.ImageEventRow{Changed: []string{pixels}, HardReads: []string{"canvas"}}, true},
		{"copy read A wrote B", pixels, store.ImageEventRow{Changed: []string{"layer:b:pixels"}, HardReads: []string{pixels}}, true},
		{"unknown evidence", pixels, store.ImageEventRow{Kind: "unknown"}, true},
		{"topology", decisionUnit, store.ImageEventRow{Changed: []string{"layers"}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := runPlan{}
			p.RunID = "r"
			e := store.ImageEventRow{ID: "a", Revision: 2, Run: "r", Actor: "agent", Changed: []string{tc.u}, FieldWrites: map[string][]string{decisionUnit: {"opacity"}}}
			p.events = []store.ImageEventRow{e, tc.ev}
			p.projectEntries(head, []int64{2})
			if (p.Entries[0].Blocked != nil) != tc.blocked || (p.UndoAll == nil) != tc.blocked {
				t.Fatal(p.Entries)
			}
		})
	}
	copyCmd := &creativedocument.AppliedCommand{Kinds: []string{"duplicate_layers"}, Operations: []json.RawMessage{json.RawMessage(`{"op":"duplicate_layers","layers":[{"id":"destination","source_id":"` + decisionLayer + `","order":2,"parent_id":null}]}`)}}
	_, reads := actionDependencies(copyCmd, head, head)
	if !slices.Contains(reads, pixels) {
		t.Fatal("copy omitted pixel source", reads)
	}
}

func TestResolutionInsertionReapply(t *testing.T) {
	p := runPlan{}
	p.RunID = "run"
	p.events = []store.ImageEventRow{
		{ID: "a", Kind: "edit", Run: p.RunID, Actor: "agent", Revision: 2, Operations: []string{"add_layers"}, Changed: []string{"layers", decisionUnit, decisionUnit + ":pixels"}},
		{ID: "d", Kind: "revert", DecisionRun: p.RunID, Revision: 3, Targets: []string{"a"}},
	}
	p.projectEntries(DocumentState{}, []int64{2})
	if p.Entries[0].Restore == nil {
		t.Fatal("an intentionally absent layer must be recreatable")
	}
	if _, err := p.selectEntries([]string{"a"}, "reapply"); err != nil {
		t.Fatal(err)
	}
}

func TestSampledStrokeProtectsEarlierWriteInSameRun(t *testing.T) {
	p := runPlan{}
	p.RunID = "r"
	first := store.ImageEventRow{ID: "first", Kind: "edit", Revision: 2, Run: "r", Actor: "agent", Changed: []string{decisionUnit}, FieldWrites: map[string][]string{decisionUnit: {"opacity"}}}
	second := first
	second.ID, second.Revision = "second", 3
	p.events = []store.ImageEventRow{first, {Kind: "protection", Revision: 2, Actor: "photographer", Layer: "B", Face: "image", Sampled: true}, second}
	p.projectEntries(DocumentState{}, []int64{2, 3})
	if p.UndoAll != nil || len(p.Entries) != 2 || p.Entries[0].Blocked == nil || p.Entries[0].Blocked.Reason != "changed_by_others" {
		t.Fatal("a later edit hid the sampled colour", p.Entries)
	}
	if _, err := p.selectEntries(p.keys(false), "revert"); err == nil {
		t.Fatal("group undo bypassed a protected stroke")
	}
	if _, err := p.selectEntries([]string{p.Entries[1].Key}, "revert"); err != nil {
		t.Fatal("the later write alone must be reversible", err)
	}
}

func TestSampledStrokeDirectoryWindow(t *testing.T) {
	deps := strokeDependencies{sampled: true}
	event := store.ImageEventRow{ID: "added", Kind: "edit", Changed: []string{MaterialUnit}, FieldWrites: map[string][]string{MaterialUnit: {"one"}}, Seq: 5, Revision: 3}
	if !deps.validInterval([]store.ImageEventRow{event}, 4, 5, 2, 3) {
		t.Fatal("pure directory change blocked sampled stroke")
	}
	for _, unit := range []string{"layers", "layer:b:pixels", "*"} {
		event.Changed = []string{unit}
		if deps.validInterval([]store.ImageEventRow{event}, 4, 5, 2, 3) {
			t.Fatalf("sampled stroke crossed %s", unit)
		}
	}
}

func TestResolutionWindow(t *testing.T) {
	deps := strokeDependencies{face: decisionUnit + ":pixels", units: map[string]bool{"canvas": true, "layers": true, decisionUnit: true, decisionUnit + ":pixels": true, "layer:parent": true}}
	const other = "layer:targetB:pixels"
	ev := store.ImageEventRow{ID: "later", Revision: 3, Seq: 5, Changed: []string{other}, Kind: "edit"}
	for _, tc := range []struct {
		name   string
		mutate func(*store.ImageEventRow)
		stale  bool
	}{
		{"unrelated", func(*store.ImageEventRow) {}, false},
		{"read A write B", func(e *store.ImageEventRow) { e.HardReads = []string{deps.face} }, true},
		{"ancestor", func(e *store.ImageEventRow) { e.Changed = []string{"layer:parent"} }, true},
		{"gap", func(e *store.ImageEventRow) { e.Seq-- }, true},
		{"unknown", func(e *store.ImageEventRow) { e.Kind = "unknown" }, true},
		{"restore", func(e *store.ImageEventRow) { e.Changed = []string{"*"} }, true},
		{"sample", func(e *store.ImageEventRow) { e.Sampled = true }, true},
		{"removed", func(e *store.ImageEventRow) { e.Removed = []string{decisionUnit} }, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := ev
			tc.mutate(&e)
			if deps.validInterval([]store.ImageEventRow{e}, 4, 5, 2, 3) == tc.stale {
				t.Fatal(e)
			}
		})
	}
	protection := store.ImageEventRow{Kind: "protection", Revision: 2, Seq: 4, Layer: decisionLayer, Face: "image"}
	if deps.validInterval([]store.ImageEventRow{ev, protection}, 3, 5, 2, 3) {
		t.Fatal("missed same-color stamp")
	}
	protection.Layer = "other"
	if !deps.validInterval([]store.ImageEventRow{ev, protection}, 3, 5, 2, 3) {
		t.Fatal("unrelated protection blocked")
	}
	if deps.validInterval([]store.ImageEventRow{ev}, 3, 5, 2, 3) {
		t.Fatal("missing non-revision event")
	}
}
