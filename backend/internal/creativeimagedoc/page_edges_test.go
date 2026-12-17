package creativeimagedoc

import (
	"context"
	"testing"
)

func TestPartialEdgeIntersection(t *testing.T) {
	ctx := t.Context()
	for _, edge := range []int{256, 512} {
		m := Manifest{Edge: edge, Format: "r8", Bounds: Bounds{0, 0, 100, 100}, Tiles: []Slot{{Coordinate{0, 0}, "tile"}}}
		loads := 0
		io := PixelAccess{Manifest: func(context.Context, string) (Manifest, error) { return m, nil }, ReadTile: func(_ context.Context, _ string, _ Bounds, dst []byte) (int, error) {
			loads++
			for i := range dst {
				dst[i] = 42
			}
			return len(dst), nil
		}}
		read, err := io.reviewRegion(ctx, "region", 17, 0)
		if err != nil {
			t.Fatal(err)
		}
		raster := pageRaster{m: m, slots: pixelSlots{{0, 0}: "tile"}}
		for _, x := range []int{200, 100, 99} {
			box := Bounds{x, 0, 2, 1}
			loads = 0
			dst := []byte{3, 4}
			if err := raster.readBox(ctx, io, box, dst, make([]byte, edge*edge), 1, 255); err != nil {
				t.Fatal(err)
			}
			if dst[1] != 255 || (x < 100 && dst[0] != 42) || (x >= 100 && dst[0] != 255) {
				t.Fatal(x, dst)
			}
			box.X -= 17
			if err := read(ctx, box, dst); err != nil {
				t.Fatal(err)
			}
			if dst[1] != 0 || (x < 100 && dst[0] != 42) || (x >= 100 && (dst[0] != 0 || loads != 0)) {
				t.Fatal(x, dst, loads)
			}
		}
	}
}
