package creativeimagedoc

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
)

// Reference operates on unpacked pixels and never consults the tile index.
func slowPixelResolution(base, proposed, head, protected []byte, history [][]byte, channels int) (out, conflicts []byte) {
	out = slices.Clone(head)
	conflicts = make([]byte, len(head)/channels)
	for i := range conflicts {
		start, end := i*channels, (i+1)*channels
		b, p, h := base[start:end], proposed[start:end], head[start:end]
		if bytes.Equal(p, b) || bytes.Equal(h, p) {
			continue
		}
		contested := protected[i] != 0 || !bytes.Equal(b, h)
		for _, mid := range history {
			contested = contested || !bytes.Equal(b, mid[start:end])
		}
		if contested {
			conflicts[i] = 255
		} else {
			copy(out[start:end], p)
		}
	}
	return out, conflicts
}

func TestPixelResolutionReference(t *testing.T) {
	rng := rand.New(rand.NewPCG(15, 32))
	for _, format := range []string{"rgba8", "r8"} {
		channels := 1
		if format == "rgba8" {
			channels = 4
		}
		for _, n := range []int{5, 512, 512 * 512} {
			state := map[string][]byte{}
			for _, root := range []string{"b", "p", "h", "m1", "m2"} {
				state[root] = make([]byte, n*channels)
			}
			guard := make([]byte, n)
			for i := range n {
				k := i * channels
				for j := range channels {
					state["b"][k+j] = byte(rng.IntN(256))
				}
				for _, name := range []string{"p", "h", "m1", "m2"} {
					copy(state[name][k:k+channels], state["b"][k:k+channels])
				}
				switch i % 9 {
				case 0:
					state["p"][k] ^= 1 // straight RGBA change, including transparent RGB
				case 1:
					state["p"][k] ^= 1
					state["h"][k+channels-1] ^= 2 // different channels still conflict
				case 2:
					state["p"][k] ^= 4
					state["m1"][k] ^= 8 // ABA
				case 3:
					state["p"][k] ^= 16
					guard[i] = 1 // soft edge of same-colour redraw
				case 4:
					state["p"][k] ^= 32
					state["h"][k] ^= 32
					guard[i] = 255
				case 5:
					state["h"][k] ^= 64
				case 6:
					state["p"][k] ^= 1
					state["m2"][k] ^= 1
				}
			}
			grid := Bounds{X: -621, Y: -12, Width: min(n, 512), Height: max(1, n/512)}
			for _, reverse := range []bool{false, true} {
				b, p := "b", "p"
				if reverse {
					b, p = p, b
				}
				pixels, conflicts := slowPixelResolution(state[b], state[p], state["h"], guard, [][]byte{state["m1"], state["m2"]}, channels)
				var called bool
				access := PixelAccess{
					Manifest: func(_ context.Context, id string) (Manifest, error) {
						return Manifest{Edge: 512, Format: format, Bounds: grid, Tiles: []Slot{{TileID: id}}}, nil
					},
					ReadTile: func(_ context.Context, id string, bounds Bounds, dst []byte) (int, error) {
						if bounds != grid {
							t.Fatal(bounds)
						}
						return copy(dst, state[id]), nil
					},
					Protect: func(_ context.Context, bounds Bounds, dst []byte) error {
						if bounds != grid {
							t.Fatal(bounds)
						}
						copy(dst, guard)
						return nil
					},
					Compare: func(_ context.Context, bounds Bounds, merged, mask []byte) (string, error) {
						called = true
						if bounds != grid || !bytes.Equal(pixels, merged) || !bytes.Equal(conflicts, mask) {
							t.Fatal("different from slow merge", format, n, reverse)
						}
						return "verified", nil
					},
				}
				got, count, err := ResolvePixelFace(t.Context(), PixelMerge{Base: b, Proposed: p, Head: "h", Intermediate: []string{"m1", "m2"}, Format: format, HistoryComplete: true}, access)
				if err != nil || !called || count != bytes.Count(conflicts, []byte{255}) || got.Tiles[0].TileID != "verified" {
					t.Fatal(err, count, called, got)
				}
			}
		}
	}
}

func TestPixelResolutionSkipsDisjointSlots(t *testing.T) {
	left, right := Coordinate{}, Coordinate{X: 1}
	slots := map[string][]Slot{
		"b": {{left, "a"}, {right, "b"}},
		"p": {{right, "b"}}, // deleting the left tile
		"m": {{left, "a"}, {right, "m"}},
		"h": {{left, "a"}, {right, "c"}},
	}
	grid := Bounds{X: -512, Y: -20, Width: 513, Height: 1}
	access := PixelAccess{Manifest: func(_ context.Context, id string) (Manifest, error) {
		return Manifest{Edge: 512, Format: "rgba8", Bounds: grid, Tiles: slots[id]}, nil
	}}
	req := PixelMerge{Base: "b", Proposed: "p", Head: "h", HistoryComplete: true, Intermediate: []string{"m"}, Format: "rgba8"}
	m, count, err := ResolvePixelFace(t.Context(), req, access)
	if err != nil || count != 0 || !reflect.DeepEqual(m.Tiles, []Slot{{right, "c"}}) {
		t.Fatal(m, count, err)
	}
	req.Base, req.Proposed = "p", "b"
	slots["h"] = []Slot{{right, "c"}}
	slots["m"] = []Slot{{right, "m"}}
	m, count, err = ResolvePixelFace(t.Context(), req, access)
	if err != nil || count != 0 || !reflect.DeepEqual(m.Tiles, []Slot{{left, "a"}, {right, "c"}}) {
		t.Fatal(m, count, err)
	}
	req.Proposed = "h"
	reads := 0
	load := access.Manifest
	access.Manifest = func(ctx context.Context, id string) (Manifest, error) { reads++; return load(ctx, id) }
	_, _, err = ResolvePixelFace(t.Context(), req, access)
	if err != nil || reads != 1 {
		t.Fatal("equal roots must only read head", reads, err)
	}
}

func TestPixelResolutionR8EdgeAndMissing(t *testing.T) {
	grid := Bounds{X: -263, Y: -1, Width: 259, Height: 1}
	req := PixelMerge{Proposed: "p", Head: "h", HistoryComplete: true, Format: "r8", Default: 255}
	access := PixelAccess{
		Manifest: func(_ context.Context, id string) (Manifest, error) {
			return Manifest{Edge: 256, Format: "r8", Bounds: grid, Tiles: []Slot{{Coordinate{X: 1}, id}}}, nil
		},
		ReadTile: func(_ context.Context, id string, box Bounds, dst []byte) (int, error) {
			if box != (Bounds{X: -7, Y: -1, Width: 3, Height: 1}) {
				t.Fatal(box)
			}
			if id == "h" {
				return copy(dst, []byte{255, 38, 88}), nil
			}
			return copy(dst, []byte{127, 255, 33}), nil
		},
		Compare: func(_ context.Context, _ Bounds, merged, conflicts []byte) (string, error) {
			if !bytes.Equal(merged, []byte{127, 38, 88}) || !bytes.Equal(conflicts, []byte{0, 0, 255}) {
				t.Fatal(merged, conflicts)
			}
			return "edge", nil
		},
	}
	m, count, err := ResolvePixelFace(t.Context(), req, access)
	if err != nil || count != 1 || m.Tiles[0].TileID != "edge" {
		t.Fatal(m, count, err)
	}
	req.HistoryComplete = false
	if _, _, err := ResolvePixelFace(t.Context(), req, access); !errors.Is(err, ErrResolutionStale) {
		t.Fatal(err)
	}
	req.HistoryComplete = true
	req.Intermediate = []string{"gap"}
	read := access.Manifest
	missing := errors.New("missing revision")
	access.Manifest = func(ctx context.Context, id string) (Manifest, error) {
		if id == "gap" {
			return Manifest{}, missing
		}
		return read(ctx, id)
	}
	if _, _, err := ResolvePixelFace(t.Context(), req, access); !errors.Is(err, missing) {
		t.Fatal(err)
	}
	access.Manifest = func(ctx context.Context, id string) (Manifest, error) {
		m, _ := read(ctx, id)
		if id == "gap" {
			m.Bounds.X++
		}
		return m, nil
	}
	if _, _, err := ResolvePixelFace(t.Context(), req, access); !errors.Is(err, ErrResolutionStale) {
		t.Fatal(err)
	}
	req.Intermediate = nil
	access.ReadTile = func(_ context.Context, _ string, _ Bounds, dst []byte) (int, error) { return len(dst) - 1, nil }
	if _, _, err := ResolvePixelFace(t.Context(), req, access); err == nil {
		t.Fatal("short tile accepted")
	}
}

func TestPixelResolutionStreaming(t *testing.T) {
	if pixelScratchBytes(512, 4) > 8<<20 {
		t.Fatal("scratch exceeds 8 MiB")
	}
	req := PixelMerge{Base: "base", Proposed: "p", Head: "h", HistoryComplete: true, Format: "rgba8"}
	buffers := map[*byte]int{}
	compared := 0
	access := PixelAccess{
		Manifest: func(_ context.Context, id string) (Manifest, error) {
			var tiles []Slot
			for i := range 4 {
				tiles = append(tiles, Slot{Coordinate{X: i}, fmt.Sprint(id, i)})
			}
			return Manifest{Edge: 512, Format: "rgba8", Bounds: Bounds{Width: 2048, Height: 512}, Tiles: tiles}, nil
		},
		ReadTile: func(_ context.Context, id string, _ Bounds, dst []byte) (int, error) {
			buffers[&dst[0]] = len(dst)
			clear(dst)
			dst[0] = id[0]
			return len(dst), nil
		},
		Compare: func(_ context.Context, box Bounds, merged, conflicts []byte) (string, error) {
			if box.X != 512*compared {
				t.Fatal("out of order", box)
			}
			buffers[&merged[0]] = len(merged)
			buffers[&conflicts[0]] = len(conflicts)
			compared++
			return fmt.Sprint(compared), nil
		},
	}
	got, count, err := ResolvePixelFace(t.Context(), req, access)
	total := 0
	for _, n := range buffers {
		total += n
	}
	if err != nil || count != 4 || compared != 4 || len(got.Tiles) != 4 || total > 8<<20 {
		t.Fatal(got, count, err, compared, total)
	}
}

func TestPixelResolutionAbort(t *testing.T) {
	req := PixelMerge{Head: "a", Base: "a", Proposed: "", Format: "rgba8", HistoryComplete: true}
	meta := func(_ context.Context, id string) (Manifest, error) {
		return Manifest{Format: "rgba8", Edge: 512, Bounds: Bounds{Width: 2, Height: 1}, Tiles: []Slot{{TileID: id}}}, nil
	}
	access := PixelAccess{Manifest: meta}
	m, count, err := ResolvePixelFace(t.Context(), req, access)
	if err != nil || count != 0 || !reflect.DeepEqual(m, Manifest{}) {
		t.Fatal("removed last explicit tile", m, count, err)
	}
	req.Intermediate = []string{"b"}
	access.ReadTile = func(_ context.Context, id string, _ Bounds, dst []byte) (int, error) {
		switch id {
		case "a":
			return copy(dst, []byte{10, 25, 65, 0, 20, 60, 35, 127}), nil
		case "b":
			return copy(dst, []byte{10, 25, 66, 0, 20, 60, 35, 127}), nil
		default:
			t.Fatalf("unknown tile %q", id)
			return 0, nil
		}
	}
	access.Compare = func(_ context.Context, _ Bounds, merged, conflicts []byte) (string, error) {
		if !bytes.Equal(merged, []byte{10, 25, 65, 0, 0, 0, 0, 0}) || !bytes.Equal(conflicts, []byte{255, 0}) {
			t.Fatal(merged, conflicts)
		}
		return "merged", nil
	}
	m, count, err = ResolvePixelFace(t.Context(), req, access)
	if err != nil || count != 1 || m.Tiles[0].TileID != "merged" {
		t.Fatal(m, count, err)
	}
	aborted := errors.New("comparison failed")
	check := func(ctx context.Context, want error) {
		t.Helper()
		m, n, err := ResolvePixelFace(ctx, req, access)
		if !errors.Is(err, want) || n != 0 || !reflect.DeepEqual(m, Manifest{}) {
			t.Fatal(m, n, err, want)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	access.Compare = func(context.Context, Bounds, []byte, []byte) (string, error) { cancel(); return "merged", nil }
	check(ctx, context.Canceled)
	access.Compare = func(context.Context, Bounds, []byte, []byte) (string, error) { return "", nil }
	check(t.Context(), ErrResolutionStale) // no implicit default for non-default bytes
	access.Compare = func(context.Context, Bounds, []byte, []byte) (string, error) { return "", aborted }
	check(t.Context(), aborted)
	access.Protect = func(context.Context, Bounds, []byte) error { return aborted }
	check(t.Context(), aborted)
	req.Intermediate = make([]string, historyLimit+1)
	check(t.Context(), creativedocument.ErrSizeLimit)
}

func TestPixelResolutionEmptyAndRepeatedHistory(t *testing.T) {
	req := PixelMerge{Base: "a", Head: "a", Proposed: "empty", Format: "r8", HistoryComplete: true}
	bounds := Bounds{X: -10, Y: 50, Width: 3, Height: 1}
	io := PixelAccess{
		Manifest: func(_ context.Context, id string) (Manifest, error) {
			m := Manifest{Format: "r8", Edge: 512, Bounds: bounds, Tiles: []Slot{}}
			if id != "empty" {
				m.Tiles = []Slot{{TileID: string(id[0])}}
			}
			return m, nil
		},
		Protect: func(context.Context, Bounds, []byte) error { return nil },
	}
	out, n, err := ResolvePixelFace(t.Context(), req, io)
	if err != nil || n != 0 || out.Bounds != bounds || out.Tiles == nil || len(out.Tiles) != 0 {
		t.Fatal(out, n, err)
	}
	req.Intermediate = []string{"b1", "c1", "b2", "c2", "b1"}
	reads := map[string]int{}
	io.ReadTile = func(_ context.Context, id string, _ Bounds, dst []byte) (int, error) {
		reads[id]++
		return copy(dst, []byte{id[0], 1, 32}), nil
	}
	io.Compare = func(_ context.Context, _ Bounds, merged, mask []byte) (string, error) {
		if !bytes.Equal(merged, []byte{'a', 0, 0}) || !bytes.Equal(mask, []byte{255, 0, 0}) {
			t.Fatal(merged, mask)
		}
		return "merged", nil
	}
	_, n, err = ResolvePixelFace(t.Context(), req, io)
	if err != nil || n != 1 || !reflect.DeepEqual(reads, map[string]int{"a": 1, "b": 1, "c": 1}) {
		t.Fatal(n, err, reads)
	}
}
