package creativeimagedoc

import (
	"bytes"
	"context"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
)

// PixelMerge contains immutable roots of one face in a common coordinate
// frame. For an inverse Base is the state after the action, Proposed before.
// Empty root means the default fill, never an unreadable revision. The caller
// verifies layer identity, locks, transform, default and history continuity.
type PixelMerge struct {
	Base, Proposed, Head string
	Intermediate         []string
	HistoryComplete      bool
	Format               string
	Default              byte
	OffsetX, OffsetY     int // face-to-document translation for the reviewed region
}

// PixelAccess is scoped to frozen, authorized inputs. Bounds are layer-local.
// ReadTile decodes exactly len(dst) straight bytes. Protect adds any explicit
// coverage (nonzero means protected) to a cleared R8 tile. Nil Protect means
// no additional evidence. Compare checks an intersecting tile against the
// staged result, returning its verified ID (empty only for the default fill).
// Slices are borrowed until the callback returns. Never publish in a callback.
type PixelAccess struct {
	Manifest func(context.Context, string) (Manifest, error)
	ReadTile func(ctx context.Context, tileID string, box Bounds, dst []byte) (int, error)
	Protect  func(ctx context.Context, box Bounds, dst []byte) error
	Compare  func(ctx context.Context, box Bounds, merged, conflicts []byte) (string, error)
	review   func(ctx context.Context, box Bounds, coverage []byte) error
}

type pixelSlots map[Coordinate]string
type pixelChange struct {
	base, proposed, head string
	history              map[string]bool
}

func (io PixelAccess) slots(ctx context.Context, root, format string, grid *Manifest) (pixelSlots, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if root == "" {
		return pixelSlots{}, nil
	}
	if io.Manifest == nil {
		return nil, ErrResolutionStale
	}
	m, err := io.Manifest(ctx, root)
	if err != nil {
		return nil, err
	}
	if m.Format != format || (m.Edge != 256 && m.Edge != 512) || !validateBounds(m.Bounds) || len(m.Tiles) > maxManifestSlots {
		return nil, ErrResolutionStale
	}
	if grid.Edge == 0 {
		*grid = Manifest{Edge: m.Edge, Format: format, Bounds: m.Bounds}
	} else if m.Edge != grid.Edge || m.Bounds != grid.Bounds {
		return nil, ErrResolutionStale
	}
	slots := make(pixelSlots, len(m.Tiles))
	for _, s := range m.Tiles {
		if _, ok := grid.slotBounds(s.Coordinate); !ok || s.TileID == "" || slots[s.Coordinate] != "" {
			return nil, ErrResolutionStale
		}
		slots[s.Coordinate] = s.TileID
	}
	return slots, nil
}

// Compute only the candidate delta. Missing entries participate in the diff
// in both directions, including deletion of the last explicit tile.
func pixelChanges(base, proposed, head pixelSlots) map[Coordinate]*pixelChange {
	out := map[Coordinate]*pixelChange{}
	for _, source := range []pixelSlots{base, proposed} {
		for c := range source {
			b, p, h := base[c], proposed[c], head[c]
			if p != b && p != h {
				out[c] = &pixelChange{base: b, proposed: p, head: h}
			}
		}
	}
	return out
}

// Intervening versions can change a pixel and change it back. Keep references
// only for affected candidate coordinates, not one decoded raster per version.
func (m PixelMerge) history(ctx context.Context, io PixelAccess, grid *Manifest, changes map[Coordinate]*pixelChange) error {
	seen := map[string]bool{m.Base: true, m.Head: true}
	refs := 0
	for _, root := range m.Intermediate {
		if err := ctx.Err(); err != nil {
			return err
		}
		if seen[root] {
			continue
		}
		seen[root] = true
		slots, err := io.slots(ctx, root, m.Format, grid)
		if err != nil {
			return err
		}
		for c, change := range changes {
			id := slots[c]
			if id == change.base || id == change.head {
				continue
			}
			if change.history[id] {
				continue
			}
			if change.history == nil {
				change.history = make(map[string]bool)
			}
			// Bound the reference list too, independently of the byte scratch.
			if refs >= 8*maxManifestSlots {
				return creativedocument.ErrSizeLimit
			}
			change.history[id] = true
			refs++
		}
	}
	return nil
}

func (slots pixelSlots) manifest(grid Manifest) Manifest {
	if grid.Edge == 0 {
		return Manifest{}
	}
	grid.Tiles = make([]Slot, 0, len(slots))
	for c, id := range slots {
		grid.Tiles = append(grid.Tiles, Slot{Coordinate: c, TileID: id})
	}
	sortSlots(grid.Tiles)
	return grid
}

// ResolvePixelFace returns a row-major preview and its conflict count. A zero
// manifest denotes the implicit default face. A nonzero count must never be
// auto-adopted. An error invalidates the whole result.
func ResolvePixelFace(ctx context.Context, m PixelMerge, io PixelAccess) (Manifest, int, error) {
	validFormat := m.Format == "rgba8" && m.Default == 0 || m.Format == "r8" && (m.Default == 0 || m.Default == 255)
	if !m.HistoryComplete || !validFormat {
		return Manifest{}, 0, ErrResolutionStale
	}
	if len(m.Intermediate) > historyLimit {
		return Manifest{}, 0, creativedocument.ErrSizeLimit
	}
	var grid Manifest
	head, err := io.slots(ctx, m.Head, m.Format, &grid)
	if err != nil {
		return Manifest{}, 0, err
	}
	if m.Base == m.Proposed || m.Head == m.Proposed {
		return head.manifest(grid), 0, nil
	}
	base := head
	if m.Base != m.Head {
		base, err = io.slots(ctx, m.Base, m.Format, &grid)
		if err != nil {
			return Manifest{}, 0, err
		}
	}
	proposed, err := io.slots(ctx, m.Proposed, m.Format, &grid)
	if err != nil {
		return Manifest{}, 0, err
	}
	changes := pixelChanges(base, proposed, head)
	if err = m.history(ctx, io, &grid, changes); err != nil {
		return Manifest{}, 0, err
	}
	conflicts, err := m.apply(ctx, io, grid, changes, head)
	if err != nil {
		return Manifest{}, 0, err
	}
	if err = ctx.Err(); err != nil {
		return Manifest{}, 0, err
	}
	if len(head) > maxManifestSlots {
		return Manifest{}, 0, creativedocument.ErrSizeLimit
	}
	// Keep explicit empty bounds when present. Only a successful removal or
	// a still-empty implicit head can return an implicit face.
	if len(head) == 0 && (m.Proposed == "" && conflicts == 0 || m.Head == "") {
		return Manifest{}, conflicts, nil
	}
	return head.manifest(grid), conflicts, nil
}

// Four straight pixel buffers plus a single R8 evidence/conflict plane, reused
// across every slot and every version. At 512x512 RGBA this is 4.25 MiB.
func pixelScratchBytes(edge, channels int) int { return edge * edge * (4*channels + 1) }

func (m PixelMerge) apply(ctx context.Context, io PixelAccess, grid Manifest, changes map[Coordinate]*pixelChange, head pixelSlots) (int, error) {
	order := make([]Slot, 0, len(changes))
	for c := range changes {
		order = append(order, Slot{Coordinate: c})
	}
	sortSlots(order)
	channels := 1
	if m.Format == "rgba8" {
		channels = 4
	}
	var scratch []byte
	total := 0
	for _, slot := range order {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		c := slot.Coordinate
		change := changes[c]
		box, _ := grid.slotBounds(c)
		id := change.proposed
		if change.head != change.base || len(change.history) > 0 || io.Protect != nil {
			if scratch == nil {
				scratch = make([]byte, pixelScratchBytes(grid.Edge, channels))
			}
			var n int
			var err error
			id, n, err = change.resolve(ctx, io, box, scratch, channels, m.Default)
			if err != nil {
				return 0, err
			}
			total += n
		}
		if id == "" {
			delete(head, c)
		} else {
			head[c] = id
		}
	}
	return total, nil
}

func (io PixelAccess) load(ctx context.Context, id string, box Bounds, dst []byte, fill byte) error {
	if id == "" {
		for i := range dst {
			dst[i] = fill
		}
		return nil
	}
	if io.ReadTile == nil {
		return ErrResolutionStale
	}
	n, err := io.ReadTile(ctx, id, box, dst)
	if err != nil {
		return err
	}
	if n != len(dst) {
		return ErrResolutionStale
	}
	return nil
}

func (c pixelChange) resolve(ctx context.Context, io PixelAccess, box Bounds, scratch []byte, channels int, fill byte) (string, int, error) {
	size := box.Width * box.Height
	mask := scratch[:size:size]
	clear(mask)
	if io.Protect != nil {
		if err := io.Protect(ctx, box, mask); err != nil {
			return "", 0, err
		}
	}
	if c.head == c.base && len(c.history) == 0 && !slices.ContainsFunc(mask, func(b byte) bool { return b != 0 }) {
		return c.proposed, 0, nil
	}
	size *= channels
	data := scratch[len(mask):]
	base, proposed, head, temp := data[:size:size], data[size:2*size:2*size], data[2*size:3*size:3*size], data[3*size:4*size:4*size]
	if err := io.load(ctx, c.base, box, base, fill); err != nil {
		return "", 0, err
	}
	if err := io.load(ctx, c.proposed, box, proposed, fill); err != nil {
		return "", 0, err
	}
	if c.head == c.base {
		copy(head, base)
	} else if err := io.load(ctx, c.head, box, head, fill); err != nil {
		return "", 0, err
	}
	if err := c.markHistory(ctx, io, box, base, proposed, temp, mask, channels, fill); err != nil {
		return "", 0, err
	}
	n := mergePixels(base, proposed, head, mask, channels)
	if n > 0 && io.review != nil {
		// Intermediate scratch is free now. Reuse it for one R8 coverage plane.
		coverage := temp[:len(mask)]
		if err := io.review(ctx, box, coverage); err != nil {
			return "", 0, err
		}
		applyReview(head, proposed, mask, coverage, channels)
		clear(mask)
		n = 0
	}
	if err := ctx.Err(); err != nil {
		return "", 0, err
	}
	if io.Compare == nil {
		return "", 0, ErrResolutionStale
	}
	id, err := io.Compare(ctx, box, head, mask)
	if err != nil {
		return "", 0, err
	}
	if id == "" && slices.ContainsFunc(head, func(b byte) bool { return b != fill }) {
		return "", 0, ErrResolutionStale
	}
	return id, n, nil
}

func (c pixelChange) markHistory(ctx context.Context, io PixelAccess, box Bounds, base, proposed, temp, mask []byte, channels int, fill byte) error {
	for id := range c.history {
		if err := ctx.Err(); err != nil {
			return err
		}
		if id == c.proposed {
			copy(temp, proposed)
		} else if err := io.load(ctx, id, box, temp, fill); err != nil {
			return err
		}
		for i := range mask {
			j := i * channels
			if !bytes.Equal(base[j:j+channels], temp[j:j+channels]) {
				mask[i] = 255
			}
		}
	}
	return nil
}

// Never merge individual colour channels. The head and mask buffers become
// the preview and its conflict plane after their inputs have been consumed.
func mergePixels(base, proposed, head, mask []byte, channels int) int {
	n := 0
	for i, evidence := range mask {
		start, end := i*channels, (i+1)*channels
		b, p, h := base[start:end], proposed[start:end], head[start:end]
		mask[i] = 0
		switch {
		case bytes.Equal(p, b), bytes.Equal(h, p):
		case evidence == 0 && bytes.Equal(h, b):
			copy(h, p)
		default:
			mask[i] = 255
			n++
		}
	}
	return n
}
