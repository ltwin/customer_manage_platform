package creativeimagedoc

import "context"

// The decision mask uses document coordinates, independent of a layer's
// origin, tile edge or cropped extent. Bind the grid once, not per tile.
func (io PixelAccess) reviewRegion(ctx context.Context, root string, dx, dy int) (func(context.Context, Bounds, []byte) error, error) {
	var grid Manifest
	slots, err := io.slots(ctx, root, "r8", &grid)
	if err != nil {
		return nil, err
	}
	if grid.Edge == 0 || grid.Bounds.X != 0 || grid.Bounds.Y != 0 {
		return nil, ErrResolutionStale
	}
	// At most one extra 512² single-channel tile, shared by all intersections.
	scratch := make([]byte, grid.Edge*grid.Edge)
	return func(ctx context.Context, box Bounds, dst []byte) error {
		clear(dst)
		box.X += dx
		box.Y += dy
		right := min(grid.Bounds.Width, box.X+box.Width)
		bottom := min(grid.Bounds.Height, box.Y+box.Height)
		if max(0, box.X) >= right || max(0, box.Y) >= bottom {
			return ctx.Err()
		}
		for y := max(0, box.Y) / grid.Edge; y*grid.Edge < bottom; y++ {
			for x := max(0, box.X) / grid.Edge; x*grid.Edge < right; x++ {
				c := Coordinate{x, y}
				if slots[c] == "" {
					continue
				}
				src, _ := grid.slotBounds(c)
				buf := scratch[:src.Width*src.Height]
				if err := io.load(ctx, slots[c], src, buf, 0); err != nil {
					return err
				}
				copyCoverage(box, dst, src, buf)
			}
		}
		return ctx.Err()
	}, nil
}

func copyCoverage(box Bounds, dst []byte, src Bounds, raw []byte) {
	left := max(box.X, src.X)
	width := min(box.X+box.Width, src.X+src.Width) - left
	if width <= 0 {
		return
	}
	bottom := min(box.Y+box.Height, src.Y+src.Height)
	for y := max(box.Y, src.Y); y < bottom; y++ {
		i := (y-box.Y)*box.Width + left - box.X
		j := (y-src.Y)*src.Width + left - src.X
		copy(dst[i:i+width], raw[j:j+width])
	}
}

// Only conflicts can be painted. Keep exact straight bytes at both
// endpoints. Interpolate RGB using unrounded alpha, rounding just once
// to the nearest byte (ties up), as in the editor's conflict preview.
func applyReview(head, proposal, conflicts, coverage []byte, channels int) {
	for i, conflict := range conflicts {
		r := int(coverage[i])
		if conflict == 0 || r == 0 {
			continue
		}
		k := i * channels
		h, p := head[k:k+channels], proposal[k:k+channels]
		switch {
		case r == 255:
			copy(h, p)
		case channels == 1:
			h[0] = byte((int(h[0])*(255-r) + int(p[0])*r + 127) / 255)
		default:
			a, b := int(h[3])*(255-r), int(p[3])*r
			if sum := a + b; sum != 0 {
				for c := range 3 {
					h[c] = byte((int(h[c])*a + int(p[c])*b + sum/2) / sum)
				}
				h[3] = byte((sum + 127) / 255)
			}
		}
	}
}
