package creativeimagedoc

import (
	"context"
	"encoding/binary"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A later stroke can be visually tied to a move even on another layer.
// Flag the possibility for review without claiming a semantic dependency.
func paints(units []string) bool {
	return slices.ContainsFunc(units, func(u string) bool { return strings.HasSuffix(u, ":pixels") || strings.HasSuffix(u, ":mask") })
}
func (p *reviewPlan) inspect(ctx context.Context, tx store.TxAccountScope, events []store.ImageEventRow) error {
	rev, seq := events[0].Revision, events[0].Seq
	for _, ev := range events[1:] {
		seq++
		if ev.ID != "" {
			rev++
		}
		if ev.Seq != seq || ev.Revision != rev || ev.Kind == "restore" || ev.Kind == "unknown" || slices.Contains(ev.Changed, "*") {
			return ErrResolutionStale
		}
		if err := p.visit(ctx, tx, ev); err != nil {
			return err
		}
	}
	if rev != p.At {
		return ErrResolutionStale
	}
	p.Seq = seq + 1 // reserve our conflict event under the document lock
	return nil
}

func (p *reviewPlan) visit(ctx context.Context, tx store.TxAccountScope, ev store.ImageEventRow) error {
	if ev.Sampled || slices.Contains(hardReads(ev), p.Unit) || slices.Contains(hardReads(ev), "*") {
		p.CopyOnly = true
	}
	if slices.Contains(ev.Changed, "canvas") || slices.Contains(ev.Removed, p.Unit) || slices.Contains(ev.Removed, "layer:"+p.Base.ID) {
		return ErrResolutionStale
	}
	moved := p.Base.X != p.Proposal.X || p.Base.Y != p.Proposal.Y
	if moved && (paints(ev.Changed) || ev.Layer != "") {
		p.Alignment = true
	}
	if slices.Contains(ev.Changed, "layers") && !moved {
		p.CopyOnly = true
	}
	if p.Pixel == nil {
		return nil
	}
	if ev.Kind == "protection" && ev.Layer == "" {
		return ErrResolutionStale
	}
	if ev.Layer == p.Base.ID && ev.Face == p.Face {
		p.Evidence = append(p.Evidence, ev.Seq)
	}
	if slices.Contains(ev.Changed, "layer:"+p.Base.ID) && len(ev.FieldWrites["layer:"+p.Base.ID]) == 0 {
		p.CopyOnly = true
	}
	if !slices.Contains(ev.Changed, p.Unit) || ev.Revision == p.At || p.CopyOnly {
		return nil
	}
	// Bound per-review historical snapshot reads separately from the event scan.
	if len(p.Pixel.Intermediate) >= 128 {
		p.CopyOnly = true
		return nil
	}
	l, err := reviewLayer(ctx, tx, p.Doc, p.Base.ID, ev.Revision)
	if err != nil {
		return err
	}
	if !sameAttributeFrame(p.Base, l) {
		return ErrResolutionStale
	}
	root := l.Root
	if p.Face == "mask" {
		root = l.Mask.Root
	}
	p.Pixel.Intermediate = append(p.Pixel.Intermediate, root)
	return nil
}

func (p *reviewPlan) check(ctx context.Context, tx runReader, cur creativedocument.Current) error {
	if cur.Document.TrashedAt != nil || cur.Revision < p.At {
		return ErrResolutionStale
	}
	if _, err := reviewImage(ctx, cur); err != nil {
		return err
	}
	for unit, version := range p.Expected {
		if cur.UnitRevs[unit] != version {
			return ErrResolutionStale
		}
	}
	events, err := tx.ImageEvents(ctx, p.Doc, p.At, historyLimit+1)
	if err != nil {
		return err
	}
	if len(events) == 0 || events[0].Seq-p.Seq >= historyLimit {
		return ErrResolutionStale
	}
	seq, rev := events[0].Seq, cur.Revision
	for _, ev := range events {
		if ev.Seq != seq || ev.Revision != rev {
			return ErrResolutionStale
		}
		if ev.Seq == p.Seq {
			if rev != p.At || ev.Kind != "conflict" || ev.ResolutionID != p.ID || !slices.Contains(ev.Targets, p.Key) {
				return ErrResolutionStale
			}
			return nil
		}
		if p.stale(ev) {
			return ErrResolutionStale
		}
		if ev.ID != "" {
			rev--
		}
		seq--
	}
	return ErrResolutionStale
}

func (p *reviewPlan) stale(e store.ImageEventRow) bool {
	switch e.Kind {
	case "conflict":
		return e.ID != ""
	case "edit", "rename", "restore_units", "revert", "reapply", "keep", "seal", "keep_current", "propose", "delegate", "revoke", "protection", "manual", "apply_proposal":
	default:
		return true
	}
	if e.Sampled || slices.Contains(e.Changed, "*") {
		return true
	}
	if e.Kind == "protection" && (e.Layer == "" || e.Layer == p.Base.ID) {
		return true
	}
	if e.Kind == "seal" && p.Run != "" && e.DecisionRun == p.Run {
		return true
	}
	if slices.Contains(e.Targets, p.Key) && e.ResolutionID != p.ID {
		return true
	}
	if slices.Contains(hardReads(e), "*") || slices.Contains(hardReads(e), p.Unit) {
		return true
	}
	if (p.Base.X != p.Proposal.X || p.Base.Y != p.Proposal.Y) && (paints(e.Changed) || e.Layer != "") {
		return true
	}
	for _, u := range slices.Concat(e.Changed, e.Removed) {
		if _, ok := p.Expected[u]; ok {
			return true
		}
	}
	return false
}

func (p *reviewPlan) evidence(ctx context.Context, tx runReader, canvas Canvas) ([][]byte, error) {
	raw := make([][]byte, 0)
	total := 0
	if len(p.Evidence) > 128 {
		return nil, creativedocument.ErrSizeLimit
	}
	for _, seq := range p.Evidence {
		var data []byte
		err := tx.QueryRow(ctx, "creative_image_evidence", "coverage", "document_id=$2 AND event_seq=$3 AND layer_id=$4 AND face=$5", p.Doc, seq, p.Base.ID, p.Face).Scan(&data)
		if err != nil || !validCoverage(data, canvas) {
			return nil, ErrResolutionStale
		}
		total += len(data)
		if total > 1<<20 {
			return nil, creativedocument.ErrSizeLimit
		}
		raw = append(raw, data)
	}
	return raw, nil
}

func optionalRoot(id string) *string {
	if id == "" {
		return nil
	}
	return &id
}

func (p *reviewPlan) pixelView(ctx context.Context, tx runReader, c Canvas) (map[string]any, error) {
	m := p.Pixel
	history := make([]*string, 0, len(m.Intermediate))
	for _, id := range m.Intermediate {
		history = append(history, optionalRoot(id))
	}
	proofs, err := p.evidence(ctx, tx, c)
	if err != nil {
		return nil, err
	}
	return map[string]any{"base": optionalRoot(m.Base), "head": optionalRoot(m.Head), "proposal": optionalRoot(m.Proposed), "intermediate": history, "format": m.Format, "default": m.Default, "historyComplete": m.HistoryComplete, "offset_x": m.OffsetX, "offset_y": m.OffsetY, "protections": proofs}, nil
}

// Runs are sorted in document space. Seek the first possible row instead
// of scanning the entire stroke for every tile.
func (p *reviewPlan) protect(c Canvas, proofs [][]byte) func(context.Context, Bounds, []byte) error {
	if len(proofs) == 0 {
		return nil
	}
	return func(ctx context.Context, box Bounds, dst []byte) error {
		box.X += p.Pixel.OffsetX
		box.Y += p.Pixel.OffsetY
		for _, data := range proofs {
			if len(data) == 1 {
				for i := range dst {
					dst[i] = 255
				}
				return ctx.Err()
			}
			lo, hi := 0, len(data)/6
			for lo < hi {
				mid := (hi + lo) / 2
				if int(binary.LittleEndian.Uint32(data[6*mid:]))/c.Width < box.Y {
					lo = mid + 1
				} else {
					hi = mid
				}
			}
			for raw := data[lo*6:]; len(raw) > 0; raw = raw[6:] {
				start := int(binary.LittleEndian.Uint32(raw))
				x, y := start%c.Width-box.X, start/c.Width-box.Y
				if y >= box.Height {
					break
				}
				end := min(box.Width, x+int(binary.LittleEndian.Uint16(raw[4:])))
				for j := max(0, x); j < end; j++ {
					dst[y*box.Width+j] = 255
				}
			}
		}
		return ctx.Err()
	}
}
