package creativeimagedoc

import (
	"context"
	"encoding/json"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// VerifyPageEdit runs before the adoption transaction. A page can name a
// candidate raster, but it cannot attest to its own selection or alpha lock.
func (u TileUploads) VerifyPageEdit(ctx context.Context, scope store.AccountScope, p PageRequest, plan PagePlan, result json.RawMessage) error {
	var input pageEditInput
	if json.Unmarshal(plan.Input, &input) != nil {
		return creativeops.ErrValidation
	}
	if input.Repaint != nil {
		return u.verifyPageRepaint(ctx, scope, p, *input.Repaint, result)
	}
	if input.Operations == nil {
		return nil
	}
	var r pageEditResult
	if decodeFields(result, &r) != nil {
		return creativeops.ErrValidation
	}
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return err
	}
	if !r.valid(d.Canvas) {
		return creativeops.ErrValidation
	}
	if plan.SamplesOnly || input.SampleCount > 0 || r.SampleColors != nil || input.BrushFeatures != nil || input.StrokeGroups != nil || plan.BrushFeatures != nil {
		if _, _, err := r.matchPlan(d, plan, input); err != nil {
			return err
		}
		if plan.SamplesOnly {
			return nil
		}
	}
	var add pageAdd
	if len(input.Operations) > 0 && json.Unmarshal(input.Operations[0], &add) == nil && add.Op == "add_layers" {
		d.Layers = append(d.Layers, add.Layers...)
	}
	var region string
	if input.Selection != nil && input.Selection.Usage == "limited" {
		s := p.Selection
		if s == nil || s.Usage != "limited" || s.ManifestID == "" || s.ManifestID != input.Selection.Root || s.ID != input.Selection.ID {
			return ErrResolutionStale
		}
		region = s.ManifestID
	}
	select {
	case candidateSlot <- struct{}{}:
		defer func() { <-candidateSlot }()
	case <-ctx.Done():
		return ctx.Err()
	}
	reader := candidateReader{service: u, scope: scope}
	return reader.verifyPageOps(ctx, d, p.Selection, region, r.Ops)
}

func (reader *candidateReader) verifyPageOps(ctx context.Context, d DocumentState, s *AgentSelection, region string, ops []json.RawMessage) error {
	for _, raw := range ops {
		var op pageCandidate
		if json.Unmarshal(raw, &op) != nil {
			return creativeops.ErrValidation
		}
		if op.Op != "set_layer_pixels" && op.Op != "set_mask_pixels" {
			continue
		}
		l, err := d.find(op.ID)
		if err != nil || op.Root == nil {
			return creativeops.ErrValidation
		}
		mask := op.Op == "set_mask_pixels"
		if mask && l.Mask == nil {
			return creativeops.ErrValidation
		}
		if region == "" && (mask || !l.TransparencyLocked) {
			continue
		}
		if region != "" && (op.ID != s.LayerID || mask != (s.Face == "mask")) {
			return creativeops.ErrValidation
		}
		if err = reader.checkEditRegion(ctx, *l, region, *op.Root, mask); err != nil {
			return err
		}
	}
	return nil
}

type pageRaster struct {
	clip  *Bounds
	m     Manifest
	slots pixelSlots
}

func (r *candidateReader) checkEditRegion(ctx context.Context, l Layer, region, candidate string, mask bool) error {
	return r.checkRasterRegion(ctx, l, region, candidate, rasterPolicy{mask: mask})
}

type rasterPolicy struct {
	mask, supportOnly bool
	clip              *Bounds
}

// A program can only create a mask alongside a new, independently limited
// image. Its mask carries the artist's opacity, not another copy of the
// feather. Standalone edits and old programs retain fractional limits.
func (r *candidateReader) checkProgramRegion(ctx context.Context, l Layer, region, candidate string, mask bool, clip *Bounds, env BrushEnvironment) error {
	return r.checkRasterRegion(ctx, l, region, candidate, rasterPolicy{mask: mask, clip: clip,
		supportOnly: mask && env == ContourBrush && l.Mask != nil && l.Mask.Root == ""})
}

// A resized copy starts from the intersection of the frozen base with
// the new canvas. Clip is in layer coordinates, as are both manifests.
func (r *candidateReader) checkRasterRegion(ctx context.Context, l Layer, region, candidate string, policy rasterPolicy) error {
	mask, clip := policy.mask, policy.clip
	src := l.Root
	r.format = "rgba8"
	channels, fill := 4, byte(0)
	if mask {
		r.format, channels, src = "r8", 1, l.Mask.Root
		if l.Mask.Default == "white" {
			fill = 255
		}
	}
	io := PixelAccess{Manifest: r.manifest, ReadTile: r.read}
	var old, next pageRaster
	var err error
	old.slots, err = io.slots(ctx, src, r.format, &old.m)
	if err != nil {
		return err
	}
	next.slots, err = io.slots(ctx, candidate, r.format, &next.m)
	if err != nil {
		return err
	}
	old.clip = clip
	if clip != nil && candidate != "" {
		box := next.m.Bounds
		if box.X < clip.X || box.Y < clip.Y || box.X+box.Width > clip.X+clip.Width || box.Y+box.Height > clip.Y+clip.Height {
			return creativeops.ErrValidation
		}
	}
	if region != "" {
		selection := PixelAccess{Manifest: r.manifest, ReadTile: func(ctx context.Context, id string, b Bounds, dst []byte) (int, error) {
			return r.readFormat(ctx, id, b, dst, "r8")
		}}
		review, err := selection.reviewRegion(ctx, region, l.X, l.Y)
		if err != nil {
			return err
		}
		io.review = review
		if policy.supportOnly {
			io.review = func(ctx context.Context, box Bounds, coverage []byte) error {
				if err := review(ctx, box, coverage); err != nil {
					return err
				}
				for i, x := range coverage {
					if x != 0 {
						coverage[i] = 255
					}
				}
				return nil
			}
		}
	}
	// Both directions are necessary: a missing candidate tile may have
	// erased old pixels outside the selection. No full-image allocation.
	return verifyEditTiles(ctx, io, old, next, channels, fill, !mask && l.TransparencyLocked)
}

func verifyEditTiles(ctx context.Context, io PixelAccess, old, next pageRaster, channels int, fill byte, alpha bool) error {
	const maxTile = 512 * 512
	a, b, scratch := make([]byte, maxTile*channels), make([]byte, maxTile*channels), make([]byte, maxTile*channels)
	coverage := make([]byte, maxTile)
	for index, pass := range [][2]pageRaster{{old, next}, {next, old}} {
		from, to := pass[0], pass[1]
		for c, id := range from.slots {
			box, ok := from.m.slotBounds(c)
			if !ok {
				return ErrResolutionStale
			}
			if from.skipEditTile(to, c, box, id, index == 1) {
				continue
			}
			size := box.Width * box.Height
			if err := io.load(ctx, id, box, a[:size*channels], fill); err != nil {
				return err
			}
			if err := to.readBox(ctx, io, box, b[:size*channels], scratch, channels, fill); err != nil {
				return err
			}
			if from.clip != nil {
				// The candidate is proven to have no pixels outside
				// clip. Discard only the cropped part of the old tile.
				from.clipBase(box, a, b, channels)
			}
			var limit []byte
			if io.review != nil {
				limit = coverage[:size]
				if err := io.review(ctx, box, limit); err != nil {
					return err
				}
			}
			if !editDeltaAllowed(a[:size*channels], b[:size*channels], limit, channels, alpha) {
				return creativeops.ErrValidation
			}
		}
	}
	return ctx.Err()
}

// Skip tiles outside the crop and compare changed pairs on a common
// grid once. The reverse pass must still visit missing tiles.
func (from pageRaster) skipEditTile(to pageRaster, c Coordinate, box Bounds, id string, reverse bool) bool {
	if clip := from.clip; clip != nil && (box.X >= clip.X+clip.Width || box.Y >= clip.Y+clip.Height || box.X+box.Width <= clip.X || box.Y+box.Height <= clip.Y) {
		return true
	}
	same := from.m.Edge == to.m.Edge && from.m.Bounds == to.m.Bounds
	return same && (to.slots[c] == id || reverse && to.slots[c] != "")
}

func (r pageRaster) clipBase(box Bounds, base, candidate []byte, channels int) {
	c := r.clip
	left, right := max(0, c.X-box.X), min(box.Width, c.X+c.Width-box.X)
	for y := range box.Height {
		start, end := y*box.Width*channels, (y+1)*box.Width*channels
		if y+box.Y < c.Y || y+box.Y >= c.Y+c.Height {
			copy(base[start:end], candidate[start:end])
			continue
		}
		copy(base[start:start+left*channels], candidate[start:start+left*channels])
		copy(base[start+right*channels:end], candidate[start+right*channels:end])
	}
}

// A paint may grow a sparse raster or change its tile grid. Compare in
// layer coordinates so changing the raster's origin cannot hide a write.
func (r pageRaster) readBox(ctx context.Context, io PixelAccess, b Bounds, dst, tmp []byte, n int, fill byte) error {
	for i := range dst {
		dst[i] = fill
	}
	edge := r.m.Edge
	if edge == 0 {
		return nil
	}
	origin := r.m.Bounds
	endX, endY := min(origin.X+origin.Width, b.X+b.Width), min(origin.Y+origin.Height, b.Y+b.Height)
	if max(origin.X, b.X) >= endX || max(origin.Y, b.Y) >= endY {
		return ctx.Err()
	}
	for y := max(0, b.Y-origin.Y) / edge; origin.Y+y*edge < endY; y++ {
		for x := max(0, b.X-origin.X) / edge; origin.X+x*edge < endX; x++ {
			c := Coordinate{x, y}
			id := r.slots[c]
			if id == "" {
				continue
			}
			box, ok := r.m.slotBounds(c)
			if !ok {
				return ErrResolutionStale
			}
			if err := io.load(ctx, id, box, tmp[:box.Width*box.Height*n], fill); err != nil {
				return err
			}
			left := max(b.X, box.X)
			count := (min(endX, box.X+box.Width) - left) * n
			if count <= 0 {
				continue
			}
			for line := max(box.Y, b.Y); line < min(endY, box.Y+box.Height); line++ {
				i := ((line-b.Y)*b.Width + left - b.X) * n
				j := ((line-box.Y)*box.Width + left - box.X) * n
				copy(dst[i:i+count], tmp[j:j+count])
			}
		}
	}
	return nil
}

func editDeltaAllowed(a, b, limit []byte, n int, alpha bool) bool {
	for i := 0; i < len(a); i += n {
		if alpha && a[i+3] != b[i+3] {
			return false
		}
		if limit == nil {
			continue
		}
		capByte := int(limit[i/n])
		for j := range n {
			x, y := int(a[i+j]), int(b[i+j])
			if n == 4 && j < 3 && capByte != 0 {
				// Straight RGB can change arbitrarily under low alpha. Bound the
				// premultiplied delta, allowing one unit of rounding at soft edges.
				x = (x*int(a[i+3]) + 127) / 255
				y = (y*int(b[i+3]) + 127) / 255
				if max(x, y)-min(x, y) > capByte+1 {
					return false
				}
			} else if max(x, y)-min(x, y) > capByte {
				return false
			}
		}
	}
	return true
}
