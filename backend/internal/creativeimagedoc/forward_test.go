package creativeimagedoc

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestForwardAgentFields(t *testing.T) {
	a := agentTestLayer(testAgentA, 0)
	b := agentTestDoc(t, a)
	a.Name = "人像"
	h := agentTestDoc(t, a)
	key := "layer:" + a.ID
	ev := store.ImageEventRow{Changed: []string{key}, FieldWrites: map[string][]string{key: {"name"}}}
	batch, _ := agentTestCompile(t, b, `{"op":"update_layers","layers":[{"id":"@a","opacity":0.6}]}`)
	if !batch.independentPatch(t.Context(), b, h, []store.ImageEventRow{ev}, ev.Changed) {
		t.Fatal("discarded independent rename")
	}
	for _, field := range []string{"opacity", ""} {
		if field == "" {
			ev.FieldWrites = nil
		} else {
			ev.FieldWrites[key] = []string{field}
		}
		if batch.independentPatch(t.Context(), b, h, []store.ImageEventRow{ev}, ev.Changed) {
			t.Fatal("lost intervening write", field)
		}
	}
}

func TestForwardPageGate(t *testing.T) {
	a := pageLayer(testAgentA, 0)
	a.Mask = &LayerMask{Enabled: true, Default: "white", Density: 1}
	p := pageFixture(t, a)
	for _, face := range []string{"mask", "image"} {
		plan, err := pagePlanFor(t, p, `{"op":"fill","face":"`+face+`","id":"@a","color":"#ff3344"}`)
		if err != nil {
			t.Fatal(err)
		}
		j := pageJob{PageRequest: p, frozenPage: frozenPage{PagePlan: plan}}
		if !j.canMerge([]string{faceUnit(a.ID, face)}) || j.canMerge([]string{"canvas"}) || j.canMerge([]string{faceUnit(a.ID, face), "layers"}) {
			t.Fatal(string(plan.Input))
		}
		j.Approval = "review"
		if j.canMerge([]string{faceUnit(a.ID, face)}) {
			t.Fatal("changed approval target")
		}
	}
}

func TestForwardIgnoresFixedSamplesOnly(t *testing.T) {
	a := pageLayer(testAgentA, 0)
	a.Mask = &LayerMask{Enabled: true, Default: "white", Density: 1}
	p := pageFixture(t, a, pageLayer(testAgentB, 1))
	const pick = `{"op":"sample","id":"@a","x":5,"y":3}`
	const write = `{"op":"invert","id":"@b"}`
	for raw, want := range map[string]bool{
		pick + "," + write: true,
		write + "," + pick: true,
		pick + `,{"op":"load_mask","id":"@a"},` + write: false,
		pick + `,{"op":"invert","id":"@a"},` + write:    false,
	} {
		plan, err := pagePlanFor(t, p, raw)
		j := pageJob{PageRequest: p, frozenPage: frozenPage{PagePlan: plan}}
		if err != nil || j.readOnly() || j.canMerge([]string{faceUnit(testAgentB, "image")}) != want {
			t.Fatal(raw, err, string(plan.Input))
		}
	}
}

func TestForwardFaceAdoption(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	input := makeCommand(t, reviewJSON{"document_id": r.doc, "kind": "forward", "face": "image", "revision": "3", "layer_id": reviewLayerID, "upload_id": r.proposal})
	result, err := r.service.CreateEditInput(ctx, r.scope, input)
	if err != nil {
		t.Fatal(err)
	}
	var reply struct {
		Forward struct {
			Root string `json:"manifest_root_id"`
			Seq  string `json:"event_seq"`
		}
	}
	if err = json.Unmarshal(result.Outcome.Response, &reply); err != nil || reply.Forward.Root != r.candidate {
		t.Fatal(err, string(result.Outcome.Response))
	}
	cmd := reviewJSON{"document_id": r.doc, "expected": map[string]string{reviewUnit + ":pixels": "4", reviewUnit: "2", "canvas": "1"}, "operations": []any{reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": reply.Forward.Root, "pixel_bounds": Bounds{Width: 256, Height: 256}}}}
	cmd["rebase_event_seq"] = "1"
	if _, err = r.service.Command(ctx, r.scope, makeCommand(t, cmd)); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("stale seq", err)
	}
	cmd["rebase_event_seq"] = reply.Forward.Seq
	if _, err = r.service.Command(ctx, r.scope, makeCommand(t, cmd)); err != nil {
		t.Fatal(err)
	}
	if err = r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		cur, e := creativedocument.ReadCurrentInTx(ctx, tx, r.doc, TypeKey)
		if e != nil {
			return e
		}
		d, e := decodeState(cur.Content.Payload)
		if e == nil && (d.Layers[0].Root != r.candidate || cur.Revision != 5) {
			t.Fatal("wrong root or revision")
		}
		return e
	}); err != nil {
		t.Fatal(err)
	}
}

func TestForwardStageSoftPixels(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	ctx := t.Context()
	box := Bounds{Width: 256, Height: 256}
	for _, format := range []string{"r8", "rgba8"} {
		d := TileDescriptor{Format: format, Width: 256, Height: 256}
		_, channels := d.channels()
		raw := make([]byte, 256*256*channels)
		root := func(x, y byte) string {
			raw[channels-1], raw[len(raw)-1] = x, y
			desc, wire := pixelWire(t, d, raw)
			start := r.start(t, doc, desc, wire)
			res, err := r.service.Complete(ctx, r.scope, makeCommand(t, CompleteRequest{[]string{start.UploadID}}))
			if err != nil {
				t.Fatal(err)
			}
			id, err := CreateManifest(ctx, r.scope, ManifestInput{DocumentID: doc, Format: format, Edge: 256, Bounds: box, Put: []Slot{{Coordinate{}, first(t, res).TileID}}})
			if err != nil {
				t.Fatal(err)
			}
			return id
		}
		m := PixelMerge{Base: root(25, 49), Head: root(128, 49), Proposed: root(25, 192), Format: format, HistoryComplete: true}
		f := forwardFace{reviewPlan: reviewPlan{Doc: doc, Pixel: &m}}
		id, err := f.stage(ctx, r.scope, r.service)
		if err != nil {
			t.Fatal(err)
		}
		reader := candidateReader{service: r.service, scope: r.scope, format: format}
		manifest, err := reader.manifest(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		got := make([]byte, len(raw))
		raw[channels-1] = 128
		if _, err = reader.read(ctx, manifest.Tiles[0].TileID, box, got); err != nil || !bytes.Equal(raw, got) {
			t.Fatal("lost independent corner", format, err)
		}
		m.Intermediate = []string{root(55, 100)}
		if _, err = f.stage(ctx, r.scope, r.service); !errors.Is(err, ErrResolutionStale) {
			t.Fatal("lost change-back", err)
		}
	}
}

func TestForwardProtectAndErase(t *testing.T) {
	r := newReview(t)
	ctx := t.Context()
	r.protect(t)
	input := makeCommand(t, reviewJSON{"document_id": r.doc, "kind": "forward", "face": "image", "revision": "3", "layer_id": reviewLayerID, "upload_id": r.proposal})
	if _, err := r.service.CreateEditInput(ctx, r.scope, input); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("ignored same-value stroke", err)
	}
	left, right := r.upload(t, r.doc, "rgba8", 256, 112), r.upload(t, r.doc, "rgba8", 256, 213)
	root := func(tiles ...Slot) string {
		id, err := CreateManifest(ctx, r.scope, ManifestInput{DocumentID: r.doc, Format: "rgba8", Edge: 256, Bounds: Bounds{Width: 512, Height: 256}, Put: tiles})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	a, b := Slot{Coordinate{0, 0}, left}, Slot{Coordinate{1, 0}, right}
	f := forwardFace{reviewPlan: reviewPlan{Doc: r.doc, Pixel: &PixelMerge{Base: root(a), Head: root(a, b), Proposed: "", Format: "rgba8", HistoryComplete: true}}}
	// Disjoint tiles are spliced without reading objects, even with no media client.
	out, err := f.stage(ctx, r.scope, TileUploads{})
	if err != nil || out != root(b) {
		t.Fatal("lost unrelated tile", out, err)
	}
	f.Pixel.Head = f.Pixel.Base
	if out, err = f.stage(ctx, r.scope, TileUploads{}); err != nil || out != "" {
		t.Fatal("failed to clear", out, err)
	}
}
