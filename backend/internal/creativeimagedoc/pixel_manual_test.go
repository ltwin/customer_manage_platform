package creativeimagedoc

import (
	"bytes"
	"context"
	"errors"
	"math"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
)

func TestPixelReviewQuantization(t *testing.T) {
	for r := range 256 {
		c := []byte{byte(r)}
		mask := []byte{53}
		applyReview(mask, []byte{186}, []byte{255}, c, 1)
		if mask[0] != byte(math.Round(float64(53*(255-r)+186*r)/255)) {
			t.Fatal(r, mask)
		}
		for _, alpha := range [][2]int{{0, 0}, {0, 1}, {1, 0}, {1, 128}, {34, 60}, {255, 128}, {255, 255}} {
			h := []byte{190, 18, 234, byte(alpha[0])}
			p := []byte{28, 227, 0, byte(alpha[1])}
			want := bytes.Clone(h)
			a, b := float64(alpha[0]*(255-r)), float64(alpha[1]*r)
			switch {
			case r == 255:
				copy(want, p)
			case a+b > 0:
				for j := range 3 {
					want[j] = byte(math.Round((float64(h[j])*a + float64(p[j])*b) / (a + b)))
				}
				want[3] = byte(math.Round((a + b) / 255))
			}
			applyReview(h, p, []byte{255}, c, 4)
			if !bytes.Equal(h, want) {
				t.Fatal(r, alpha, h, want)
			}
		}
	}
}

func TestPixelReviewGrid(t *testing.T) {
	ctx := t.Context()
	grid := Manifest{Format: "r8", Edge: 256, Bounds: Bounds{Width: 257, Height: 258}, Tiles: []Slot{
		{Coordinate{0, 0}, "a"}, {Coordinate{0, 1}, "b"}, {Coordinate{1, 1}, "c"},
	}}
	reads := 0
	io := PixelAccess{
		Manifest: func(context.Context, string) (Manifest, error) { return grid, nil },
		ReadTile: func(_ context.Context, id string, box Bounds, dst []byte) (int, error) {
			reads++
			if len(dst) != box.Width*box.Height {
				t.Fatal(box)
			}
			for i := range dst {
				dst[i] = id[0] + byte(i)
			}
			return len(dst), nil
		},
	}
	review, err := io.reviewRegion(ctx, "region", 12, -7)
	if err != nil {
		t.Fatal(err)
	}
	// A single face tile can cross four selection tiles and all four
	// canvas edges. Missing tiles and cropped bytes both preserve H.
	box := Bounds{X: -13, Y: 6, Width: 259, Height: 260}
	buf := bytes.Repeat([]byte{255}, box.Width*box.Height)
	if err = review(ctx, box, buf); err != nil {
		t.Fatal(err)
	}
	if reads != 3 {
		t.Fatalf("read %d region tiles", reads)
	}
	for i, v := range buf {
		x, y := i%box.Width-1, i/box.Width-1
		var want byte
		switch {
		case x < 0 || x > 256 || y < 0 || y > 257:
		case x < 256 && y < 256:
			want = 'a' + byte(x)
		case x < 256:
			want = 'b' + byte(x)
		case y >= 256:
			want = 'c' + byte(y-256)
		}
		if v != want {
			t.Fatal(x, y, v, want)
		}
	}
	grid.Bounds.X = 1
	if _, err = io.reviewRegion(ctx, "region", 0, 0); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("offset region accepted", err)
	}
	grid.Bounds.X = 0
	grid.Format = "rgba8"
	if _, err = io.reviewRegion(ctx, "region", 0, 0); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("color region accepted", err)
	}
	grid.Format = "r8"
	io.ReadTile = func(context.Context, string, Bounds, []byte) (int, error) { return 0, nil }
	review, err = io.reviewRegion(ctx, "region", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err = review(ctx, box, buf); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("short region accepted", err)
	}
}

func TestPixelReviewConflictsOnly(t *testing.T) {
	ctx := t.Context()
	// delta, conflict, no delta, ABA, protected stroke, already equal
	raw := map[string][]byte{
		"base":     {10, 10, 10, 10, 10, 10},
		"head":     {10, 90, 90, 10, 10, 30},
		"proposal": {30, 30, 10, 30, 30, 30},
		"mid":      {10, 10, 10, 30, 10, 10},
		"region":   {0, 128, 255, 0, 128, 255},
	}
	m := PixelMerge{Format: "r8", Head: "head", Base: "base", Proposed: "proposal", Intermediate: []string{"mid"}, HistoryComplete: true}
	verified := false
	io := PixelAccess{
		Manifest: func(_ context.Context, id string) (Manifest, error) {
			return Manifest{Format: "r8", Edge: 256, Bounds: Bounds{Width: 6, Height: 1}, Tiles: []Slot{{TileID: id}}}, nil
		},
		ReadTile: func(_ context.Context, id string, _ Bounds, dst []byte) (int, error) { return copy(dst, raw[id]), nil },
		Protect:  func(_ context.Context, _ Bounds, dst []byte) error { dst[4] = 1; return nil },
		Compare: func(_ context.Context, _ Bounds, merged, conflicts []byte) (string, error) {
			if !bytes.Equal(merged, []byte{30, 60, 90, 10, 20, 30}) || !bytes.Equal(conflicts, make([]byte, 6)) {
				t.Fatal(merged, conflicts)
			}
			verified = true
			return "ok", nil
		},
	}
	var err error
	io.review, err = io.reviewRegion(ctx, "region", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, count, err := ResolvePixelFace(ctx, m, io)
	if err != nil || count != 0 || !verified {
		t.Fatal(count, err, verified)
	}
	verified = false
	io.review = func(context.Context, Bounds, []byte) error { return creativedocument.ErrSizeLimit }
	if _, _, err = ResolvePixelFace(ctx, m, io); !errors.Is(err, creativedocument.ErrSizeLimit) || verified {
		t.Fatal("budget overrun ignored", err, verified)
	}
	reader := candidateReader{reads: 8 * maxManifestSlots}
	if _, err = reader.readFormat(ctx, "region", Bounds{}, nil, "r8"); !errors.Is(err, creativedocument.ErrSizeLimit) {
		t.Fatal("read budget bypassed", err)
	}
}
