package creativeimagedoc

import (
	"cmp"
	"encoding/json"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func agentSiblings(layers []Layer, parent string) []Layer {
	var list []Layer
	for _, l := range layers {
		if mergeParent(l.Parent) == parent {
			list = append(list, l)
		}
	}
	slices.SortFunc(list, func(a, b Layer) int { return cmp.Compare(a.Order, b.Order) })
	return list
}

func (p *agentCompiler) selected(ids []string, moving bool) ([]Layer, error) {
	if len(ids) == 0 || len(ids) > len(p.doc.Layers) {
		return nil, creativeops.ErrValidation
	}
	var list []Layer
	seen := map[string]bool{}
	for _, id := range ids {
		l, err := p.target(id, moving, false)
		if err != nil {
			return nil, err
		}
		if seen[l.ID] {
			return nil, creativeops.ErrValidation
		}
		seen[l.ID] = true
		list = append(list, l)
	}
	return list, nil
}

func (p *agentCompiler) subtrees(ids []string, moving bool) ([]Layer, error) {
	list, err := p.selected(ids, moving)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, l := range list {
		seen[l.ID] = true
	}
	for i := 0; i < len(list); i++ {
		for _, child := range agentSiblings(p.doc.Layers, list[i].ID) {
			if seen[child.ID] {
				continue
			}
			if _, err := p.target(child.ID, moving, false); err != nil {
				return nil, err
			}
			seen[child.ID] = true
			list = append(list, child)
		}
	}
	return list, nil
}

func (p *agentCompiler) moving(ids []string) ([]Layer, error) {
	list, err := p.selected(ids, true)
	if err != nil {
		return nil, err
	}
	for _, l := range list {
		if mergeParent(l.Parent) != mergeParent(list[0].Parent) {
			return nil, creativeops.ErrValidation
		}
	}
	slices.SortFunc(list, func(a, b Layer) int { return cmp.Compare(a.Order, b.Order) })
	return list, nil
}

func agentIDs(layers []Layer) map[string]bool {
	set := map[string]bool{}
	for _, l := range layers {
		set[l.ID] = true
	}
	return set
}

func (p *agentCompiler) remove(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op  string
		IDs []string
	}
	if decodeFields(raw, &v) != nil {
		return nil, creativeops.ErrValidation
	}
	layers, err := p.subtrees(v.IDs, false)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, l := range layers {
		p.touchFaces(l)
		ids = append(ids, l.ID)
	}
	p.destructive = true
	return agentCommand{"op": "remove_layers", "ids": ids}, nil
}

// Mirror the editor's bottom-to-top allocation. Keep locked slots and
// existing gaps. Read-check every sibling whose placement actually shifts.
func (p *agentCompiler) arrange(list []Layer, parent *string, inserted map[string]bool) ([]placement, error) {
	limits := make([]int, len(list))
	limit := 1<<53 - 1
	for i := len(list) - 1; i >= 0; i-- {
		l := list[i]
		if !inserted[l.ID] && (l.Locked || l.PositionLocked) {
			limit = l.Order
		}
		limits[i] = limit
		limit--
	}
	var placements []placement
	next := 0
	for i, l := range list {
		order := next
		if !inserted[l.ID] {
			order = max(next, min(l.Order, limits[i]))
		}
		if order != l.Order || mergeParent(parent) != mergeParent(l.Parent) || inserted[l.ID] {
			if _, exists := p.original[l.ID]; exists {
				if _, err := p.target(l.ID, true, false); err != nil {
					return nil, err
				}
			}
			placements = append(placements, placement{ID: l.ID, Parent: parent, Order: order})
		}
		next = order + 1
	}
	return placements, nil
}

func (p *agentCompiler) group(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op, Key, Name string
		IDs           []string
	}
	if decodeFields(raw, &v) != nil {
		return nil, creativeops.ErrValidation
	}
	moving, err := p.moving(v.IDs)
	if err != nil {
		return nil, err
	}
	id, err := p.allocate(v.Key)
	if err != nil {
		return nil, err
	}
	top := moving[len(moving)-1]
	group := Layer{ID: id, Kind: "group", Name: v.Name, Visible: true, Opacity: 1, Fill: 1, Color: "none", Blend: "pass_through", Parent: top.Parent, Order: top.Order}
	placements := make([]placement, 0, len(moving))
	for i, l := range moving {
		placements = append(placements, placement{ID: l.ID, Parent: &id, Order: i})
	}
	return agentCommand{"op": "add_layers", "layers": []Layer{group}, "placements": placements}, nil
}

func (p *agentCompiler) ungroup(raw json.RawMessage) (agentCommand, error) {
	var v struct{ Op, ID string }
	if decodeFields(raw, &v) != nil {
		return nil, creativeops.ErrValidation
	}
	group, err := p.target(v.ID, true, false)
	if err != nil || group.Kind != "group" || group.Mask != nil || group.Clipped {
		return nil, creativeops.ErrValidation
	}
	children := agentSiblings(p.doc.Layers, group.ID)
	list := agentSiblings(p.doc.Layers, mergeParent(group.Parent))
	pos := slices.IndexFunc(list, func(l Layer) bool { return l.ID == group.ID })
	list = slices.Replace(list, pos, pos+1, children...)
	placements, err := p.arrange(list, group.Parent, agentIDs(children))
	if err != nil {
		return nil, err
	}
	p.destructive = true
	cmd := agentCommand{"op": "remove_layers", "ids": []string{group.ID}}
	if len(placements) > 0 {
		cmd["placements"] = placements
	}
	return cmd, nil
}

func (p *agentCompiler) reparent(raw json.RawMessage) (agentCommand, error) {
	var v struct {
		Op          string
		IDs         []string
		Destination struct{ ID, Position string }
	}
	if decodeFields(raw, &v) != nil {
		return nil, creativeops.ErrValidation
	}
	moving, err := p.moving(v.IDs)
	if err != nil {
		return nil, err
	}
	ids := agentIDs(moving)
	dest, err := p.doc.find(p.resolve(v.Destination.ID))
	if err != nil || ids[dest.ID] {
		return nil, creativeops.ErrValidation
	}
	if _, exists := p.original[dest.ID]; exists && !p.read[dest.ID] {
		return nil, creativeops.ErrValidation
	}
	p.touched["layer:"+dest.ID] = true
	parent := dest.Parent
	switch v.Destination.Position {
	case "inside":
		if dest.Kind != "group" {
			return nil, creativeops.ErrValidation
		}
		parent = &dest.ID
	case "above", "below":
	default:
		return nil, creativeops.ErrValidation
	}
	if parent != nil {
		if _, err := p.target(*parent, true, false); err != nil {
			return nil, err
		}
	}
	list := agentSiblings(p.doc.Layers, mergeParent(parent))
	list = slices.DeleteFunc(list, func(l Layer) bool { return ids[l.ID] })
	pos := len(list)
	if v.Destination.Position != "inside" {
		pos = slices.IndexFunc(list, func(l Layer) bool { return l.ID == dest.ID })
		if v.Destination.Position == "above" {
			pos++
		}
	}
	list = slices.Insert(list, pos, moving...)
	placements, err := p.arrange(list, parent, ids)
	if err != nil {
		return nil, err
	}
	return agentCommand{"op": "reparent_layers", "layers": placements}, nil
}

func (p *agentCompiler) duplicate(raw json.RawMessage) (agentCommand, error) {
	var v struct{ Op, ID, Key string }
	if decodeFields(raw, &v) != nil {
		return nil, creativeops.ErrValidation
	}
	tree, err := p.subtrees([]string{v.ID}, false)
	if err != nil {
		return nil, err
	}
	source := tree[0]
	if source.Parent != nil {
		if _, err := p.target(*source.Parent, true, false); err != nil {
			return nil, err
		}
	}
	id, err := p.allocate(v.Key)
	if err != nil {
		return nil, err
	}
	list := agentSiblings(p.doc.Layers, mergeParent(source.Parent))
	pos := slices.IndexFunc(list, func(l Layer) bool { return l.ID == source.ID }) + 1
	if !source.Clipped {
		for i := pos; i < len(list) && list[i].Clipped; i++ {
			if source.Kind == "adjustment" || list[i].Kind == "adjustment" {
				pos = i + 1
			}
		}
	}
	index := slices.Insert(list, pos, Layer{ID: id})
	placements, err := p.arrange(index, source.Parent, map[string]bool{id: true})
	if err != nil {
		return nil, err
	}
	at := slices.IndexFunc(placements, func(a placement) bool { return a.ID == id })
	copies := []copyLayer{{Source: source.ID, placement: placements[at]}}
	placements = slices.Delete(placements, at, at+1)
	names := map[string]string{source.ID: id}
	p.touchFaces(source)
	for _, child := range tree[1:] {
		p.touchFaces(child)
		newID, err := p.allocate("")
		if err != nil {
			return nil, err
		}
		parent := names[*child.Parent]
		names[child.ID] = newID
		copies = append(copies, copyLayer{Source: child.ID, placement: placement{ID: newID, Parent: &parent, Order: child.Order}})
	}
	cmd := agentCommand{"op": "duplicate_layers", "layers": copies}
	if len(placements) > 0 {
		cmd["placements"] = placements
	}
	return cmd, nil
}

func agentClips(layers []Layer) map[string]string {
	sorted := slices.Clone(layers)
	slices.SortFunc(sorted, func(a, b Layer) int { return cmp.Compare(a.Order, b.Order) })
	bases, clips := map[string]string{}, map[string]string{}
	for _, l := range sorted {
		parent := mergeParent(l.Parent)
		if !l.Clipped {
			bases[parent] = l.ID
		} else {
			clips[l.ID] = bases[parent]
		}
	}
	return clips
}

// An insertion, removal or move can silently retarget a clipped sibling
// even when none of that sibling's own fields changed.
func (p *agentCompiler) guardClipping(before []Layer, op string) error {
	old, next := agentClips(before), agentClips(p.doc.Layers)
	for id, base := range old {
		if next[id] == "" && p.index[id] != nil {
			if _, exists := p.original[base]; exists && !p.read[base] {
				return creativeops.ErrValidation
			}
			p.touched["layer:"+base] = true
		}
	}
	for id, base := range next {
		if old[id] == base {
			continue
		}
		if old[id] != "" && (op == "remove_layers" || op == "group" || op == "ungroup") {
			return creativeops.ErrValidation
		}
		if _, err := p.target(id, false, false); err != nil {
			return err
		}
		for _, ref := range []string{old[id], base} {
			if ref != "" {
				if _, exists := p.original[ref]; exists && !p.read[ref] {
					return creativeops.ErrValidation
				}
				p.touched["layer:"+ref] = true
			}
		}
	}
	return nil
}
