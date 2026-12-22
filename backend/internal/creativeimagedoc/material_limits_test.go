package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestMaterialSampledMaskGuard(t *testing.T) {
	r := newReview(t)
	unit := reviewUnit + ":mask"
	attrs := map[string]string{"canvas": "1", reviewUnit: "2", "layers": "2"}
	mask := LayerMask{Default: "black", Density: 1, Enabled: true}
	if err := r.command(t, r.doc, attrs, "", reviewJSON{"op": "set_layer_mask", "id": reviewLayerID, "mask": mask}); err != nil {
		t.Fatal(err)
	}
	source := pageEditInput{Operations: []json.RawMessage{json.RawMessage(`{"op":"load_mask","id":"` + reviewLayerID + `"}`)}}
	reads, err := source.reads([]string{unit})
	if err != nil || !slices.Contains(reads, unit) {
		t.Fatal(err, reads)
	}
	root := r.root(t, r.doc, "r8", 512, 81)
	if err = r.command(t, r.doc, map[string]string{"canvas": "1", reviewUnit: "5", unit: "5"}, "", reviewJSON{"op": "set_mask_pixels", "id": reviewLayerID, "manifest_root_id": root}); err != nil {
		t.Fatal(err)
	}
	old := map[string]string{"canvas": "1", reviewUnit: "5", reviewUnit + ":pixels": "4", unit: "5"}
	update := reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": r.candidate, "pixel_bounds": Bounds{Width: 256, Height: 256}}
	params := reviewJSON{"document_id": r.doc, "expected": old, "operations": []any{update}}
	ctx := context.WithValue(WithReader(t.Context(), "composite-v1"), pageReadsKey{}, reads)
	_, err = creativedocument.Command(ctx, r.scope, makeCommand(t, params))
	if e, ok := creativedocument.IsPublicConflict(err); !ok || e.Conflicts[0].Unit != unit {
		t.Fatalf("stale mask not rejected: %v", err)
	}
	if _, err = creativedocument.Command(WithReader(t.Context(), "composite-v1"), r.scope, makeCommand(t, params)); err != nil {
		t.Fatal(err)
	}
	err = r.scope.WithReadSnapshot(t.Context(), func(tx store.ReadTxAccountScope) error {
		head, err := creativedocument.ReadAtInSnapshot(t.Context(), tx, r.doc, TypeKey, 0)
		if err != nil {
			return err
		}
		d, err := decodeState(head.Content.Payload)
		if err == nil && (head.Revision != 7 || head.UnitRevs[unit] != 6 || d.Layers[0].Mask.Root != root || d.Layers[0].Root != r.candidate) {
			t.Fatal("independent write touched mask")
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestMaterialProjectionBudget(t *testing.T) {
	ms := Materials{}
	name := strings.Repeat("剑", 200)
	for range 256 {
		ms[uuid.NewString()] = Material{Name: name, Description: strings.Repeat("铜", 200), RevisionID: "ccrv_" + uuid.NewString()}
	}
	cursor := ""
	seen := map[string]bool{}
	for {
		p := AgentRead{DocumentID: "test", Materials: &AgentMaterialPage{Revision: "3", Entries: []materialSummary{}}}
		q := MaterialQuery{Next: cursor, Query: "铜"}
		if err := p.searchMaterials(ms, q, 4096); err != nil || p.Materials.Total != 256 || p.size() > 4096 {
			t.Fatal(p.size(), err)
		}
		for _, row := range p.Materials.Entries {
			if seen[row.EntryID] || !row.Truncated {
				t.Fatal(row)
			}
			seen[row.EntryID] = true
		}
		if !p.Materials.More {
			break
		}
		cursor = p.Materials.Next
		if cursor == "" {
			t.Fatal("lost continuation")
		}
		if _, _, err := (MaterialQuery{Next: cursor, Query: "铜"}).offset("test", "4"); !errors.Is(err, ErrResolutionStale) {
			t.Fatal(err)
		}
	}
	if len(seen) != 256 {
		t.Fatal(len(seen))
	}
}

func TestMaterialScale(t *testing.T) {
	if os.Getenv("D1_IMAGE_STRESS") != "1" {
		t.Skip("set D1_IMAGE_STRESS=1 for 8K and history measurements")
	}
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	r := setupReplay(t)
	for _, test := range []struct {
		edge, count int
		dense, long bool
	}{
		{512, 80, true, false}, {256, 20, true, false}, {512, 512, false, false}, {512, 456, false, true},
	} {
		t.Run(fmt.Sprintf("8K_%d_%d", test.edge, test.count), func(t *testing.T) {
			dirEightK(t, r, test.edge, test.count, test.dense, test.long)
		})
	}
	// Keep all stored inputs constant between cases.
	images := make([]MaterialPatch, 256)
	for j := range images {
		images[j] = savedImage(t, r)
	}
	for _, size := range []int{0, 1, 16, 64, 256} {
		for _, unique := range []bool{false, true} {
			if size < 2 && unique {
				continue
			}
			t.Run(fmt.Sprintf("items_%d_unique_%t", size, unique), func(t *testing.T) {
				measureDirectory(t, r, images[:size], unique)
			})
		}
	}
}

func dirEightK(t *testing.T, r replay, edge, n int, dense, long bool) {
	t.Helper()
	doc := r.doc(t)
	bounds := Bounds{Width: 8192, Height: 8192}
	root := func(format string, fill byte) string {
		if dense {
			return r.root(t, doc, format, edge, fill)
		}
		tile := r.upload(t, doc, format, edge, fill)
		key, err := CreateManifest(t.Context(), r.scope, ManifestInput{DocumentID: doc, Edge: edge, Bounds: bounds, Format: format, Put: []Slot{{Coordinate{}, tile}}})
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	a, b, mask := root("rgba8", 137), root("rgba8", 144), root("r8", 137)
	name := "层"
	if long {
		name = strings.Repeat("图", 200)
	}
	layers := make([]Layer, n+1)
	for j := range layers {
		layers[j] = Layer{ID: fmt.Sprintf("lyr_%021d", j), Name: name, Kind: "pixel", Order: j, Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Visible: true, Root: a, Bounds: bounds, Mask: &LayerMask{Root: mask, Enabled: true, Density: 1, Default: "black"}}
	}
	add := func(items []Layer) reviewJSON { return reviewJSON{"op": "add_layers", "layers": items} }
	rev := int64(1)
	for start := 0; start < n; start += 48 {
		if err := r.command(t, doc, map[string]string{"layers": decimal(rev)}, "", add(layers[start:min(n, start+48)])); err != nil {
			t.Fatalf("layer %d: %v", start, err)
		}
		rev++
	}
	limit := map[string]string{"layers": decimal(rev)}
	if err := r.command(t, doc, limit, "", add(layers[n:])); !errors.Is(err, creativedocument.ErrSizeLimit) {
		t.Fatalf("old boundary: %v", err)
	}
	item := savedImage(t, r)
	matDo(t, r, matCommand(t, doc, 0, rev, item), rev+1)
	if err := r.command(t, doc, limit, "", add(layers[n:])); !errors.Is(err, creativedocument.ErrSizeLimit) {
		t.Fatalf("new boundary: %v", err)
	}
	unit := "layer:" + layers[0].ID
	err := r.command(t, doc, map[string]string{unit: "2", unit + ":pixels": "2", "canvas": "1"}, "", reviewJSON{"op": "set_layer_pixels", "id": layers[0].ID, "manifest_root_id": b, "pixel_bounds": bounds})
	if err != nil {
		t.Fatal(err)
	}
	stored := readSet(t, r, doc, rev+2)
	if len(stored) != 1 {
		t.Fatal("lost directory")
	}
	err = r.scope.WithReadSnapshot(t.Context(), func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(t.Context(), tx, doc, TypeKey, 0)
		if err != nil {
			return err
		}
		d, err := decodeState(cur.Content.Payload)
		if err != nil {
			return err
		}
		if len(d.Layers) != n || d.Layers[0].Root != b || d.Layers[0].Mask.Root != mask {
			t.Fatal("unexpected pixel change")
		}
		raw, _ := json.Marshal(cur.Content.Payload)
		overhead := cur.Content.Payload.ImageDirectoryBytes()
		slots := 2 * n
		if dense {
			slots *= 8192 / edge * (8192 / edge)
		}
		t.Logf("edge=%d layers=%d/%d slots=%d native=%d header=%d", edge, n, n+1, slots, len(raw)-overhead, overhead)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = r.command(t, doc, nil, decimal(rev+2), reviewJSON{"op": "restore", "revision": decimal(rev + 1)}); err != nil {
		t.Fatal(err)
	}
	countRows(t, r, doc, materialSets, 1)
}

func measureDirectory(t *testing.T, r replay, inputs []MaterialPatch, unique bool) {
	doc := r.doc(t)
	bounds := Bounds{Width: 256, Height: 256}
	roots := []string{}
	for _, fill := range []byte{1, 2} {
		tile := r.upload(t, doc, "rgba8", 256, fill)
		root, err := CreateManifest(t.Context(), r.scope, ManifestInput{DocumentID: doc, Edge: 256, Bounds: bounds, Format: "rgba8", Put: []Slot{{Coordinate{}, tile}}})
		if err != nil {
			t.Fatal(err)
		}
		roots = append(roots, root)
	}
	r.add(t, doc, []Layer{{ID: reviewLayerID, Name: "底图", Kind: "pixel", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Root: roots[0], Bounds: bounds}})
	rev := int64(2)
	start := time.Now()
	if len(inputs) > 0 {
		entries := make([]MaterialPatch, len(inputs))
		for j, v := range inputs {
			if !unique {
				v = inputs[0]
			}
			v.EntryID = uuid.NewString()
			name := strings.Repeat("剑", 200)
			v.Name = &name
			entries[j] = v
		}
		matDo(t, r, matCommand(t, doc, 0, 2, entries...), 3)
		rev++
	}
	add := time.Since(start)
	samples := make([]int, 0, 100)
	prev := int64(2)
	for j := range 100 {
		started := time.Now()
		err := r.command(t, doc, map[string]string{"canvas": "1", reviewUnit: "2", reviewUnit + ":pixels": decimal(prev)}, "", reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": roots[(j+1)%2], "pixel_bounds": bounds})
		if err != nil {
			t.Fatal(err)
		}
		rev++
		prev = rev
		samples = append(samples, int(time.Since(started).Microseconds()))
	}
	start = time.Now()
	if len(readSet(t, r, doc, rev)) != len(inputs) {
		t.Fatal("lost rows")
	}
	read := time.Since(start)
	slices.Sort(samples)
	var n, bytes int
	if err := r.db.QueryRow("SELECT count(*),coalesce(sum(pg_column_size(r)),0) FROM creative_document_content_refs r WHERE account_id='tile-a' AND document_id=$1", doc).Scan(&n, &bytes); err != nil {
		t.Fatal(err)
	}
	want := len(inputs)
	if want > 0 {
		if !unique {
			want = 1
		}
		countRows(t, r, doc, materialHolders, 101)
		countRows(t, r, doc, materialSets, 1)
	}
	if n != want*101 {
		t.Fatal("incomplete references", n)
	}
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	t.Logf("items=%d unique=%d add=%s p50=%dus p95=%dus read=%s refs=%d bytes=%d heapMiB=%d", len(inputs), want, add, samples[49], samples[94], read, n, bytes, mem.HeapAlloc>>20)
	measureNativeUndo(t, r, doc, rev, roots, bounds, want, len(inputs))
}

// Replay personal compensating writes against the real original action ids.
// Each undo must preserve the directory and all previous image holds.
func measureNativeUndo(t *testing.T, r replay, doc string, last int64, roots []string, bounds Bounds, distinct, count int) {
	t.Helper()
	samples := make([]int, 100)
	for j := range samples {
		source := last - int64(j)
		current := last + int64(j)
		c := makeCommand(t, reviewJSON{
			"document_id": doc, "expected": map[string]string{"canvas": "1", reviewUnit: "2", reviewUnit + ":pixels": decimal(current)},
			"history_source_revision": decimal(source),
			"operations":              []any{reviewJSON{"op": "set_layer_pixels", "id": reviewLayerID, "manifest_root_id": roots[(j+1)%2], "pixel_bounds": bounds}},
		})
		start := time.Now()
		if _, err := r.service.Command(WithReader(t.Context(), "composite-v1"), r.scope, c); err != nil {
			t.Fatalf("undo %d: %v", j, err)
		}
		samples[j] = int(time.Since(start).Microseconds())
	}
	if len(readSet(t, r, doc, last+100)) != count {
		t.Fatal("undo changed material count")
	}
	if distinct > 0 {
		countRows(t, r, doc, materialSets, 1)
		countRows(t, r, doc, materialHolders, 201)
	}
	countRows(t, r, doc, "creative_document_content_refs", 201*distinct)
	slices.Sort(samples)
	t.Logf("undo items=%d unique=%d p50=%dus p95=%dus refs=%d", count, distinct, samples[49], samples[94], 201*distinct)
}
