package creativeimagedoc

import "testing"

func TestRepaintClipFrozenSelection(t *testing.T) {
	r := setupReplay(t)
	ctx := t.Context()
	doc := r.doc(t)
	left := r.upload(t, doc, "rgba8", 256, 66)
	right := r.upload(t, doc, "rgba8", 256, 33)
	cover := r.upload(t, doc, "r8", 256, 127)
	root := func(fmt string, width int, tiles ...string) string {
		in := ManifestInput{DocumentID: doc, Format: fmt, Bounds: Bounds{Width: width, Height: 256}, Edge: 256}
		for i, x := range tiles {
			in.Put = append(in.Put, Slot{Coordinate{i, 0}, x})
		}
		id, err := CreateManifest(ctx, r.scope, in)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	reader := candidateReader{service: r.service, scope: r.scope}
	base := Layer{Root: root("rgba8", 512, left, right)}
	mask := root("r8", 512, cover)

	clipped := root("rgba8", 256, left)
	if err := reader.checkEditRegion(ctx, base, mask, clipped, false); err == nil {
		t.Fatal("ordinary edit erased right half")
	}
	clip := &Bounds{Width: 256, Height: 256}
	if err := reader.checkClippedRegion(ctx, base, mask, clipped, false, clip); err != nil {
		t.Fatal(err)
	}
	if err := reader.checkClippedRegion(ctx, base, mask, base.Root, false, clip); err == nil {
		t.Fatal("copy smuggled pixels outside canvas")
	}
	base.X = -256
	clip.X = 256
	if err := reader.checkClippedRegion(ctx, base, mask, "", false, clip); err != nil {
		t.Fatal(err)
	}
	base.X = -1
	clip.X = 1
	if err := reader.checkClippedRegion(ctx, base, mask, "", false, clip); err != nil {
		t.Fatal(err)
	}
	clip.Width = 257
	base.X = 0
	clip.X = 0
	if err := reader.checkClippedRegion(ctx, base, mask, clipped, false, clip); err == nil {
		t.Fatal("lost one unselected in-canvas column")
	}
}
func TestRepaintLockedSiblingInsertion(t *testing.T) {
	for _, pos := range []int{1, 5} {
		for _, lockAll := range []bool{true, false} {
			a, b := pageLayer(testAgentA, 0), pageLayer(testAgentB, pos)
			b.Locked = lockAll
			b.PositionLocked = !lockAll
			d := DocumentState{Layers: []Layer{a, b}}
			_, err := insertPaintGroup(&d, []repaintFace{{repaint: repaint{ID: a.ID, NewID: testAgentGroup, Face: "image"}, layer: a}})
			if err != nil {
				t.Fatal(err)
			}
			want := 1
			if pos == 1 {
				want = 2
			}
			if d.Layers[2].Order != want || checkLocked([]Layer{a, b}, d, false) != nil {
				t.Fatal(d.Layers)
			}
		}
	}
}
