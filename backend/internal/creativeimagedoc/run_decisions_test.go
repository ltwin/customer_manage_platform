package creativeimagedoc

import (
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const decisionLayer = "lyr_0123456789ABCDEFGHIJK"
const decisionUnit = "layer:" + decisionLayer

func decisionFrame(t *testing.T, rev int64, x int, locked bool) creativedocument.Current {
	t.Helper()
	d := DocumentState{Version: 1, Canvas: Canvas{Width: 100, Height: 100, PPI: 72, ColorSpace: "srgb8"}, Layers: []Layer{{ID: decisionLayer, Kind: "pixel", Name: "底图", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1, PositionLocked: locked, X: x}}}
	s, err := d.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	c := creativedocument.Current{}
	c.Revision = rev
	c.Title = "图像"
	c.Content.Payload = s.Payload
	return c
}

func TestRunRestoreBoundary(t *testing.T) {
	for _, redo := range []bool{false, true} {
		p := runPlan{}
		p.RunID = "run"
		p.events = []store.ImageEventRow{{ID: "a", Revision: 3, Actor: "agent", Run: "run", Kind: "rename", Changed: []string{"meta"}}}
		action := "revert"
		if redo {
			p.events = append(p.events, store.ImageEventRow{Revision: 3, Kind: "revert", DecisionRun: "run", Targets: []string{"a"}})
			action = "reapply"
		}
		p.events = append(p.events, store.ImageEventRow{ID: "b", Revision: 4, Actor: "agent", Run: "run", Kind: "restore", Changed: []string{"*"}})
		p.projectEntries(DocumentState{}, []int64{3, 4})
		if _, err := p.selectEntries([]string{"a"}, action); err == nil || p.Entries[0].Restore != nil || p.Entries[0].Blocked == nil {
			t.Errorf("crossed restore on %s", action)
		}
	}
}

func TestRunOriginShift(t *testing.T) {
	for _, locked := range []bool{false, true} {
		read := func(rev int64) (creativedocument.Current, error) {
			return decisionFrame(t, rev, map[int64]int{3: 15}[rev], locked), nil
		}
		e := &RunEntry{Units: []string{"canvas", decisionUnit}, event: store.ImageEventRow{Revision: 3, Operations: []string{"resize_canvas"}}}
		for _, forward := range []bool{false, true} {
			from, to := 15, 0
			if forward {
				from, to = to, from
			}
			p := runPlan{head: decisionFrame(t, 5, from, locked)}
			r, err := p.simulate(t.Context(), []*RunEntry{e}, forward, read)
			if err != nil || r.image.Layers[0].X != to || !slices.Contains(r.changes.Changed, "canvas") {
				t.Errorf("locked=%v forward=%v: %v %v", locked, forward, r.changes, err)
			}
		}
		p := runPlan{head: decisionFrame(t, 4, 0, locked)}
		e2 := &RunEntry{Units: e.Units, event: store.ImageEventRow{Revision: 4, Operations: e.event.Operations}}
		r, err := p.simulate(t.Context(), []*RunEntry{e2, e}, false, read)
		if err != nil || len(r.changes.Changed) != 0 {
			t.Errorf("net zero: %v %v", r.changes, err)
		}
		if locked {
			src, _ := read(3)
			if _, _, _, err := restoreUnits(src, p.head, e.Units); err == nil {
				t.Error("plain restore bypassed position lock")
			}
		}
	}
}

func TestReviewedDeltaGuardsSiblingAndReappliesActualResult(t *testing.T) {
	read := func(rev int64) (creativedocument.Current, error) {
		l := pageLayer(decisionLayer, 0)
		l.Root = "m2_" + strings.Repeat(decimal(rev), 64)
		c := agentTestDoc(t, l)
		c.Revision = rev
		c.UnitRevs = map[string]int64{"canvas": 1, "layers": 2, decisionUnit: 2, decisionUnit + ":pixels": rev}
		return c, nil
	}
	p := runPlan{}
	p.RunID = "run"
	p.head, _ = read(6)
	p.Current = "6"
	h, _ := decodeState(p.head.Content.Payload)
	ev := func(id string, rev int64, actor, run string) store.ImageEventRow {
		return store.ImageEventRow{ID: id, Revision: rev, Seq: rev, Actor: actor, Run: run, Kind: "edit", Operations: []string{"set_layer_pixels"}, Changed: []string{decisionUnit + ":pixels"}, HardReads: []string{"canvas"}}
	}
	merged := ev("m", 6, "photographer", "")
	merged.DecisionRun = "run"
	merged.Kind = "revert"
	merged.ResolutionID = "res"
	merged.Targets = []string{"a"}
	p.events = []store.ImageEventRow{ev("a", 3, "agent", "run"), ev("human", 4, "photographer", ""), ev("b", 5, "agent", "run"), merged}
	p.projectEntries(h, []int64{3, 5})

	if p.UndoAll != nil || p.Entries[1].Blocked == nil {
		t.Fatal("manual merge was not protected")
	}
	for _, keys := range [][]string{{"b"}, {"a", "b"}} {
		if _, err := p.selectEntries(keys, "revert"); err == nil {
			t.Fatal("sibling replaced reviewed pixels")
		}
	}
	selected, err := p.selectEntries([]string{"a"}, "reapply")
	if err != nil {
		t.Fatal(err)
	}
	result, err := p.simulate(t.Context(), selected, true, read)
	if err != nil {
		t.Fatal(err)
	}
	if result.image.Layers[0].Root != "m2_"+strings.Repeat("5", 64) {
		t.Fatal("expected the state before manual merge")
	}
}
