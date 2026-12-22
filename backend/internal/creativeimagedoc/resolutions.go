package creativeimagedoc

import (
	"context"
	"encoding/json"
	"maps"
	"reflect"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A field value is a complete semantic value, never a path supplied by a
// caller. A curve channel, levels tuple or gradient stop list stays atomic.
type fieldSet map[string]string

func attributeValues(l Layer) fieldSet {
	values := fieldSet{
		"name": l.Name, "tag": l.Color, "blend": l.Blend,
		"visible": scalar(l.Visible), "opacity": scalar(l.Opacity), "fill": scalar(l.Fill),
	}
	if a := l.Adjustment; a != nil {
		switch a.kind {
		case "brightness_contrast", "curves", "levels", "color_balance", "exposure", "vibrance", "clarity_dehaze", "grain", "gradient_map":
			var v struct{ Settings map[string]json.RawMessage }
			if json.Unmarshal([]byte(a.canonical), &v) == nil {
				for k, b := range v.Settings {
					values["setting."+k] = string(b)
				}
			}
		default:
			// Flags like monochrome, absolute and colorize change the meaning
			// of the entire vector. Keep those settings together.
			values["adjustment"] = a.canonical
		}
	}
	return values
}

func scalar[T bool | float64](v T) string { raw, _ := json.Marshal(v); return string(raw) }

// Changes to identity, position, sampling, locks, clipping or mask
// parameters invalidate a field-only inverse. Face bytes are separate.
func sameAttributeFrame(a, b Layer) bool {
	if (a.Adjustment == nil) != (b.Adjustment == nil) || a.Adjustment != nil && a.Adjustment.kind != b.Adjustment.kind {
		return false
	}
	a.Name, a.Color, a.Blend, a.Visible, a.Opacity, a.Fill, a.Adjustment = b.Name, b.Color, b.Blend, b.Visible, b.Opacity, b.Fill, b.Adjustment
	a.Root, a.Bounds, a.Paint = b.Root, b.Bounds, b.Paint
	a.Mask = layerAttributes(a).Mask
	b.Mask = layerAttributes(b).Mask
	return reflect.DeepEqual(a, b)
}

func differingFields(base, proposal fieldSet) []string {
	var changed []string
	for k, v := range base {
		if value, ok := proposal[k]; !ok || v != value {
			changed = append(changed, k)
		}
	}
	for k := range proposal {
		if _, ok := base[k]; !ok {
			changed = append(changed, k)
		}
	}
	slices.Sort(changed)
	return changed
}

// B/P/H in either direction. Equality of the endpoints alone never clears
// an intervening claim. The caller supplies all writes and hard reads
// between the action and the head, including writes subsequently reversed.
func resolveFields(base, proposal, head fieldSet, contested map[string]bool) (fieldSet, error) {
	out := maps.Clone(head)
	for _, key := range differingFields(base, proposal) {
		b, bok := base[key]
		p, pok := proposal[key]
		h, hok := head[key]
		if h == p && hok == pok {
			continue
		}
		if contested[key] || h != b || hok != bok {
			return nil, ErrResolutionStale
		}
		if pok {
			out[key] = p
		} else {
			delete(out, key)
		}
	}
	return out, nil
}

func mergeAttributes(base, proposal, head Layer, recorded []string) (Layer, error) {
	if head.Locked || !sameAttributeFrame(base, proposal) || !sameAttributeFrame(base, head) {
		return Layer{}, ErrResolutionStale
	}
	b, p := attributeValues(base), attributeValues(proposal)
	if !slices.Equal(differingFields(b, p), recorded) {
		return Layer{}, ErrResolutionStale
	}
	merged, err := resolveFields(b, p, attributeValues(head), nil)
	if err != nil {
		return Layer{}, err
	}
	return materializeAttributes(head, merged)
}

func materializeAttributes(head Layer, merged fieldSet) (Layer, error) {
	var err error
	out := head
	out.Name, out.Color, out.Blend = merged["name"], merged["tag"], merged["blend"]
	for name, dst := range map[string]any{"visible": &out.Visible, "opacity": &out.Opacity, "fill": &out.Fill} {
		if err := json.Unmarshal([]byte(merged[name]), dst); err != nil {
			return Layer{}, err
		}
	}
	if out.Adjustment != nil {
		out.Adjustment, err = mergedAdjustment(out.Adjustment.kind, merged)
		if err != nil {
			return Layer{}, err
		}
	}
	if !out.valid() {
		return Layer{}, ErrResolutionStale
	}
	return out, nil
}

func mergedAdjustment(kind string, merged fieldSet) (*Adjustment, error) {
	raw, ok := merged["adjustment"]
	if !ok {
		settings := map[string]json.RawMessage{}
		for k, v := range merged {
			if field, ok := strings.CutPrefix(k, "setting."); ok {
				settings[field] = json.RawMessage(v)
			}
		}
		encoded, err := json.Marshal(map[string]any{"version": 1, "type": kind, "settings": settings})
		if err != nil {
			return nil, err
		}
		raw = string(encoded)
	}
	var a Adjustment
	if err := json.Unmarshal([]byte(raw), &a); err != nil {
		return nil, err
	}
	return &a, nil
}

func actionDependencies(cmd *creativedocument.AppliedCommand, before, after DocumentState, reads ...string) (map[string][]string, []string) {
	fields := map[string][]string{}
	required := map[string]bool{}
	for _, u := range reads {
		required[u] = true
	}
	for _, unit := range cmd.Changed {
		id, ok := strings.CutPrefix(unit, "layer:")
		if !ok || strings.Contains(id, ":") {
			continue
		}
		b, err := before.find(id)
		if err != nil {
			continue
		}
		p, err := after.find(id)
		if err != nil || !sameAttributeFrame(*b, *p) {
			continue
		}
		if delta := differingFields(attributeValues(*b), attributeValues(*p)); len(delta) > 0 {
			fields[unit] = delta
		}
	}
	for i, kind := range cmd.Kinds {
		switch kind {
		case "duplicate_layers":
			var op struct{ Layers []copyLayer }
			if json.Unmarshal(cmd.Operations[i], &op) != nil {
				required["*"] = true
				continue
			}
			for _, copy := range op.Layers {
				key := "layer:" + copy.Source
				required[key], required[key+":pixels"], required[key+":mask"] = true, true, true
			}
		case "merge_layers":
			for _, u := range cmd.CheckedUnits {
				required[u] = true
			}
		case "set_layer_pixels", "set_mask_pixels", "set_layer_mask", "paint_image", "repaint_layer":
			required["canvas"] = true
		}
	}
	return fields, slices.Sorted(maps.Keys(required))
}

// For old actions a nil field list means the entire unit. A specific write
// matches either a whole-unit barrier or an overlapping semantic field.
type dependencyIndex struct {
	any, whole map[string]*RunBlock
	fields     map[string]map[string]*RunBlock
}

func newDependencyIndex() dependencyIndex {
	return dependencyIndex{map[string]*RunBlock{}, map[string]*RunBlock{}, map[string]map[string]*RunBlock{}}
}
func (d dependencyIndex) mark(unit string, fields []string, b *RunBlock) {
	d.any[unit] = b
	if len(fields) == 0 {
		d.whole[unit] = b
		return
	}
	if d.fields[unit] == nil {
		d.fields[unit] = map[string]*RunBlock{}
	}
	for _, f := range fields {
		d.fields[unit][f] = b
	}
}
func (d dependencyIndex) conflict(unit string, fields []string) *RunBlock {
	if b := d.whole["*"]; b != nil {
		return b
	}
	if len(fields) == 0 {
		return d.any[unit]
	}
	if b := d.whole[unit]; b != nil {
		return b
	}
	for _, f := range fields {
		if b := d.fields[unit][f]; b != nil {
			return b
		}
	}
	return nil
}

func hardReads(e store.ImageEventRow) []string {
	if e.HardReads != nil {
		return e.HardReads
	}
	// Older actions have no proof of the source of a copy.
	if slices.Contains(e.Operations, "duplicate_layers") {
		return []string{"*"}
	}
	if slices.Contains(e.Operations, "merge_layers") {
		return e.Checked
	}
	if slices.Contains(e.Checked, "canvas") {
		return []string{"canvas"}
	}
	return nil
}

func (d dependencyIndex) markEntry(e *RunEntry, b *RunBlock) {
	for _, u := range e.Units {
		d.mark(u, e.event.FieldWrites[u], b)
	}
	for _, u := range hardReads(e.event) {
		d.mark(u, nil, b)
	}
}
func (d dependencyIndex) blockWrite(e *RunEntry) *RunBlock {
	for _, u := range e.Units {
		if b := d.conflict(u, e.event.FieldWrites[u]); b != nil {
			return b
		}
	}
	return nil
}

func (d dependencyIndex) blockFor(e *RunEntry, head DocumentState, reads map[string]*RunBlock) *RunBlock {
	if b := d.blockWrite(e); b != nil {
		return b
	}
	if b := reads["*"]; b != nil {
		return b
	}
	for _, u := range e.Units {
		if b := reads[u]; b != nil {
			return b
		}
		if b := d.structureBlock(e, head, u); b != nil {
			return b
		}
	}
	for _, u := range slices.Concat(e.event.Checked, hardReads(e.event)) {
		if slices.Contains(e.Units, u) {
			continue
		}
		if b := d.conflict(u, nil); b != nil {
			return b
		}
	}
	return nil
}

func (d dependencyIndex) structureBlock(e *RunEntry, head DocumentState, u string) *RunBlock {
	if !strings.HasPrefix(u, "layer:") {
		return nil
	}
	if b := d.any["layers"]; b != nil {
		return b
	}
	id, _, _ := strings.Cut(u[len("layer:"):], ":")
	l, err := head.find(id)
	if err != nil {
		// Our own deletion (or reversal of an insertion) can remove this
		// member. The ordered simulation checks it after restoring topology.
		return nil
	}
	if (l.Locked && !slices.Contains(e.event.Operations, "resize_canvas")) ||
		(strings.HasSuffix(u, ":pixels") && l.PixelsLocked && !slices.Contains(e.Units, "layers")) {
		return &RunBlock{"hierarchy_not_restorable", e.Revision, "agent"}
	}
	for l.Parent != nil {
		l, err = head.find(*l.Parent)
		if err != nil || l.Locked {
			return &RunBlock{"hierarchy_not_restorable", e.Revision, "agent"}
		}
		if b := d.whole["layer:"+l.ID]; b != nil {
			return b
		}
	}
	return nil
}

// Build the inverse out of the fields that this action actually wrote.
// The current layer's other attributes and both live faces remain intact.
func mergeSourceFields(source *creativedocument.Current, base creativedocument.Current, head DocumentState, fields map[string][]string) error {
	b, err := decodeState(base.Content.Payload)
	if err != nil {
		return err
	}
	proposal, err := decodeState(source.Content.Payload)
	if err != nil {
		return err
	}
	for u, keys := range fields {
		id := strings.TrimPrefix(u, "layer:")
		start, er1 := b.find(id)
		next, er2 := proposal.find(id)
		current, er3 := head.find(id)
		if er1 != nil || er2 != nil || er3 != nil {
			return ErrResolutionStale
		}
		merged, err := mergeAttributes(*start, *next, *current, keys)
		if err != nil {
			return err
		}
		// Preserve the original sources for other units of this same
		// atomic action (e.g. an attribute and pixel write together).
		merged.Root, merged.Bounds, merged.Source, merged.Mask, merged.Paint = next.Root, next.Bounds, next.Source, next.Mask, next.Paint
		*next = merged
	}
	// This is a per-unit source, not a historical document to persist.
	// Its topology can differ from the live one. restoreImageUnits validates
	// the final combined document before the caller can publish it.
	raw, err := json.Marshal(proposal)
	if err != nil {
		return err
	}
	source.Content.Payload.LayeredImage = raw
	return nil
}

// A late stroke reads one face, its placement, parent locks and canvas.
// A source sampled from the merged image needs a broader proof instead.
type strokeDependencies struct {
	sampled bool
	face    string
	units   map[string]bool
}

func (s strokeTarget) dependencies(d DocumentState) (strokeDependencies, error) {
	var deps strokeDependencies
	l, err := d.find(s.LayerID)
	if err != nil || s.Face == "mask" && (l.Mask == nil || !l.Mask.Enabled) || s.Face == "image" && (l.Kind != "pixel" || l.PixelsLocked) {
		return deps, ErrResolutionStale
	}
	face := "pixels"
	if s.Face == "mask" {
		face = "mask"
	}
	deps.face = "layer:" + s.LayerID + ":" + face
	deps.units = map[string]bool{"canvas": true, "layers": true, deps.face: true}
	for l != nil {
		if l.Locked || deps.units["layer:"+l.ID] {
			return deps, ErrResolutionStale
		}
		deps.units["layer:"+l.ID] = true
		if l.Parent == nil {
			break
		}
		l, err = d.find(*l.Parent)
		if err != nil {
			return deps, ErrResolutionStale
		}
	}
	return deps, nil
}

func (d strokeDependencies) intersects(e store.ImageEventRow) bool {
	// A stroke using a colour sampled from the composite can cross only
	// proven directory changes. Unknown events and full restores still stop it.
	if d.sampled {
		return !slices.Contains([]string{"edit", "restore_units", "revert", "reapply"}, e.Kind) ||
			e.ID == "" || e.Sampled || e.Layer != "" || len(e.Removed) != 0 ||
			!slices.Equal(e.Changed, []string{MaterialUnit}) || len(e.FieldWrites[MaterialUnit]) == 0 || len(hardReads(e)) != 0
	}
	switch e.Kind {
	case "protection":
		if e.Layer == "" || (e.Face != "image" && e.Face != "mask") || e.Sampled {
			return true
		}
		face := "pixels"
		if e.Face == "mask" {
			face = "mask"
		}
		return d.units["layer:"+e.Layer+":"+face]
	case "keep", "seal", "conflict", "delegate", "revoke", "propose", "keep_current", "manual", "apply_proposal":
		return false
	case "edit", "rename", "restore_units", "revert", "reapply":
	default:
		return true
	}
	if e.Sampled {
		return true
	}
	for _, u := range slices.Concat(e.Changed, e.Removed) {
		if u == "*" || d.units[u] {
			return true
		}
	}
	for _, u := range hardReads(e) {
		if u == "*" || u == d.face {
			return true
		}
	}
	return false
}

// Events arrive newest first. Both sequences must be continuous: a
// protection advances the event sequence without advancing the revision.
func (d strokeDependencies) validInterval(events []store.ImageEventRow, from, to, base, head int64) bool {
	if from < 0 || to < from || to-from > historyLimit || head < base {
		return false
	}
	for _, ev := range events {
		if to == from {
			break
		}
		if ev.Seq != to || ev.Revision != head || d.intersects(ev) {
			return false
		}
		if ev.ID != "" {
			head--
		}
		to--
	}
	return to == from && head == base
}

func (d strokeDependencies) verify(ctx context.Context, tx store.TxAccountScope, doc string, base, head, from, to int64) error {
	if head < base || head-base > historyLimit {
		return ErrResolutionStale
	}
	events, err := tx.ImageEvents(ctx, doc, base, historyLimit+2)
	if err != nil {
		return err
	}
	// The caller may have tentatively appended its own event under this
	// lock. A refusal rolls that event back along with all of its writes.
	if len(events) > 0 && events[0].Seq == to+1 {
		events = events[1:]
	}
	for _, ev := range events {
		// Before staging, start at the last event at the supplied revision.
		// At adoption the stage can itself have followed a safe prior rebase.
		if from < 0 && ev.Revision == base {
			from = ev.Seq
			break
		}
		if from >= 0 && ev.Seq == from {
			if ev.Revision < base {
				return ErrResolutionStale
			}
			base = ev.Revision
			break
		}
	}
	if !d.validInterval(events, from, to, base, head) {
		return ErrResolutionStale
	}
	return nil
}
