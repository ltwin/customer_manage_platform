package creativeimagedoc

import (
	"context"
	"fmt"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func (c *agentCompiler) structuralOp(ctx context.Context, tx store.TxAccountScope, p PageRequest, o *pageOp, out *PagePlan) error {
	switch o.Op {
	case "crop":
		if !o.Discard {
			return c.touchAll()
		}
		out.Approval = fmt.Sprintf("裁切至 (%d,%d) %d×%d 并删除裁外像素", o.Rect.X, o.Rect.Y, o.Rect.Width, o.Rect.Height)
		for _, l := range c.doc.Layers {
			if l.Kind != "pixel" && l.Mask == nil {
				continue
			}
			if _, err := c.target(l.ID, false, false); err != nil || l.PixelsLocked || l.TransparencyLocked {
				return creativeops.ErrValidation
			}
			out.Targets = append(out.Targets, l.ID)
		}
		return c.touchAll()
	case "merge", "copy_selection", "place":
		id, err := c.allocate("")
		if err != nil {
			return err
		}
		o.OutputID = id
		c.touched["layer:"+id] = true
		c.touched["layer:"+id+":pixels"] = true
	}
	switch o.Op {
	case "place":
		return o.source(ctx, tx, p, true)
	case "merge":
		if err := c.touchAll(); err != nil {
			return err
		}
		m, err := pageMerge(c.doc, o.IDs)
		if err != nil {
			return err
		}
		out.Targets = m.ids
		out.Approval = "将所列可见图层合并为一个像素层，并移除原层和原蒙版"
		return nil
	}
	l, err := c.target(o.ID, false, false)
	if err != nil {
		return err
	}
	out.Targets = []string{l.ID}
	c.touchFaces(l)
	switch o.Op {
	case "copy_selection":
		if l.Kind == "pixel" {
			return nil
		}
	case "mask":
		if l.Mask == nil {
			c.touched["layer:"+l.ID+":mask"] = true
			return nil
		}
	case "apply_mask":
		if l.Kind == "pixel" && !l.PixelsLocked && !l.TransparencyLocked && l.Mask != nil && l.Mask.Enabled {
			out.Approval = "应用蒙版，固定自由变换并删除原蒙版"
			return nil
		}
	}
	return creativeops.ErrValidation
}

// Resolve a project source only from a delivered detail read. The frozen
// job, never the model, names the entry to recheck at adoption.
func (o *pageOp) checkSource(ctx context.Context, tx store.TxAccountScope, p PageRequest, prepare bool) error {
	if o.MaterialEntry == "" {
		ok, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND content_revision_id=$3", p.CanvasID, o.Content)
		if err != nil || ok {
			return err
		}
		if !prepare || p.Base.UnitRevs[MaterialUnit] == 0 {
			return creativeops.ErrValidation
		}
		access, err := materialAccessInTx(ctx, tx, p.RunStep, AgentEdit{Revision: creativeops.Revision(p.Base.Revision)})
		if err != nil {
			return err
		}
		o.MaterialEntry = access.details[o.Content]
		if o.MaterialEntry == "" {
			return creativeops.Explain(creativeops.ErrValidation, "请先读取对应工程素材的单项详情和目标图层，再置入该版本")
		}
	}
	ok, err := tx.Exists(ctx, "creative_image_document_materials", `document_id=$2 AND EXISTS(
	 SELECT FROM creative_documents d JOIN creative_image_material_sets m ON m.account_id=d.account_id AND m.document_id=d.id
	 WHERE d.account_id=$1 AND d.id=$2 AND d.trashed_at IS NULL AND d.revision=creative_image_document_materials.revision
	   AND m.root_id=creative_image_document_materials.root_id AND m.body->$3::text->>'content_revision_id'=$4)`, p.DocumentID, o.MaterialEntry, o.Content)
	if err == nil && !ok {
		return ErrResolutionStale
	}
	return err
}

func (o *pageOp) source(ctx context.Context, tx store.TxAccountScope, p PageRequest, prepare bool) error {
	if err := o.checkSource(ctx, tx, p, prepare); err != nil {
		return err
	}
	r, err := creativecontent.RequireUsable(ctx, tx, o.Content, "display")
	if err != nil {
		return err
	}
	for _, m := range r.Media {
		if r.Kind == "image" && m.Role == "original" && m.Width != nil && m.Height != nil && validDimensions(*m.Width, *m.Height) {
			o.Width, o.Height = *m.Width, *m.Height
			return nil
		}
	}
	return creativeops.ErrValidation
}

type mergeSelection struct {
	ids      []string
	parent   *string
	order    int
	children map[string][]Layer
	hidden   map[string]bool
}

// Mirror planLayerMerge. A hidden descendant survives with its ancestors,
// so a granted merge cannot silently include those hidden pixels.
func pageMerge(d DocumentState, ids []string) (mergeSelection, error) {
	m := mergeSelection{children: map[string][]Layer{}, hidden: map[string]bool{}}
	for _, l := range d.Layers {
		k := mergeParent(l.Parent)
		m.children[k] = append(m.children[k], l)
	}
	for _, layers := range m.children {
		slices.SortFunc(layers, func(a, b Layer) int { return a.Order - b.Order })
		visible := false
		for _, l := range layers {
			if !l.Clipped {
				visible = l.Visible
			}
			m.hidden[l.ID] = !visible || !l.Visible
		}
	}
	wanted, err := m.wanted(d, ids)
	if err != nil {
		return m, err
	}
	siblings := m.children[mergeParent(m.parent)]
	if len(siblings) == 0 {
		return m, creativeops.ErrValidation
	}
	m.order = siblings[len(siblings)-1].Order + 1
	for _, l := range siblings {
		if (ids == nil || wanted[l.ID]) && m.include(l) {
			m.order = min(m.order, l.Order)
		}
	}
	out := layerInput{Parent: m.parent, Order: m.order, Visible: true}
	if !d.validMerge(m.ids, out, &unitBatch{checks: map[string]bool{}}) {
		return m, creativeops.ErrValidation
	}
	return m, nil
}

func (m *mergeSelection) wanted(d DocumentState, ids []string) (map[string]bool, error) {
	chosen := map[string]bool{}
	for _, id := range ids {
		l, err := d.find(id)
		if err != nil || chosen[id] {
			return nil, creativeops.ErrValidation
		}
		if m.hidden[id] {
			continue
		}
		if len(chosen) > 0 && mergeParent(l.Parent) != mergeParent(m.parent) {
			return nil, creativeops.ErrValidation
		}
		m.parent = l.Parent
		chosen[id] = true
		if len(ids) == 1 && l.Kind != "group" {
			siblings := m.children[mergeParent(l.Parent)]
			i := slices.IndexFunc(siblings, func(l Layer) bool { return l.ID == id })
			if i < 1 || siblings[i-1].Kind != "pixel" || m.hidden[siblings[i-1].ID] {
				return nil, creativeops.ErrValidation
			}
			chosen[siblings[i-1].ID] = true
		}
	}
	return chosen, nil
}

func (m *mergeSelection) include(l Layer) bool {
	if m.hidden[l.ID] {
		return false
	}
	if l.Kind == "group" {
		complete := len(m.children[l.ID]) > 0
		for _, child := range m.children[l.ID] {
			if !m.include(child) {
				complete = false
			}
		}
		if !complete {
			return false
		}
	}
	m.ids = append(m.ids, l.ID)
	return true
}
