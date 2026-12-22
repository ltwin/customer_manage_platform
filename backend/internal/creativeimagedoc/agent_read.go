package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type AgentRead struct {
	Materials *AgentMaterialPage `json:"materials,omitempty"`
	AgentCollaboration
	paint           map[paintAddress]PaintDetail
	SourceNodeID    string                `json:"source_node_id,omitempty"`
	DocumentID      string                `json:"document_id"`
	Revision        creativeops.Revision  `json:"revision"`
	EventSeq        string                `json:"event_seq"`
	Title           string                `json:"title"`
	Canvas          Canvas                `json:"canvas"`
	Layers          []map[string]any      `json:"layers"`
	DetailIDs       []string              `json:"detail_ids"`
	Changes         []agentChange         `json:"changes_since_last_write"`
	More            bool                  `json:"changes_truncated,omitempty"`
	PreviewID       string                `json:"preview_content_revision_id,omitempty"`
	PreviewRevision *creativeops.Revision `json:"preview_revision,omitempty"`
	PreviewBehind   *bool                 `json:"preview_behind,omitempty"`
}
type agentChange struct {
	Revision string   `json:"revision"`
	Actor    string   `json:"actor"`
	Kind     string   `json:"kind"`
	Units    []string `json:"units"`
}

// Project by allowlist. A root or the original sampling grid must never be
// supplied by the model, even when editing an already-transformed layer.
func agentLayer(l Layer, detail bool) map[string]any {
	v := map[string]any{"id": l.ID, "kind": l.Kind, "name": l.Name, "parent_id": l.Parent, "order": l.Order}
	if !detail {
		return v
	}
	v["visible"], v["color_tag"], v["blend_mode"] = l.Visible, l.Color, l.Blend
	v["opacity"], v["fill_opacity"], v["clipped"] = l.Opacity, l.Fill, l.Clipped
	v["locked_position"], v["locked_all"] = l.PositionLocked, l.Locked
	v["locked_transparency"], v["locked_pixels"] = l.TransparencyLocked, l.PixelsLocked
	v["offset_x"], v["offset_y"], v["pixel_bounds"] = l.X, l.Y, l.Bounds
	if l.Kind == "pixel" && l.Bounds.Width > 0 {
		b := l.Bounds
		b.X += l.X
		b.Y += l.Y
		v["canvas_bounds"] = b
	}
	if m := l.Mask; m != nil {
		v["mask"] = map[string]any{"enabled": m.Enabled, "density": m.Density, "feather": m.Feather, "default_fill": m.Default}
	}
	if s := l.Source; s != nil {
		v["transform"] = map[string]float64{"scale_x": s.ScaleX, "scale_y": s.ScaleY, "rotation_rad": s.Rotation}
	}
	if a := l.Adjustment; a != nil {
		v["adjustment"] = a
		if a.kind == "color_lookup" {
			var lut struct {
				Settings struct {
					Strength int   `json:"strength"`
					Cube     []int `json:"cube"`
				} `json:"settings"`
			}
			if json.Unmarshal([]byte(a.canonical), &lut) == nil {
				v["adjustment"] = map[string]any{"type": a.kind, "version": 1, "strength": lut.Settings.Strength, "entries": len(lut.Settings.Cube), "digest": digest(lut.Settings.Cube)}
			} else {
				delete(v, "adjustment")
			}
		}
	}
	return v
}

// The assistant sees editing controls, never code, source identities, base
// manifests or frozen coverage. Directory rows carry no editing grants.
func (out *AgentRead) layer(l Layer, detail bool) map[string]any {
	v := agentLayer(l, detail)
	if detail {
		for _, face := range []string{"image", "mask"} {
			if p, ok := out.paint[paintAddress{l.ID, face}]; ok {
				meta := map[string]any{"clean": p.Clean, "params": p.Params, "params_schema": p.Schema, "outputs": p.Outputs}
				if p.Clean && p.Layout != nil && face == "image" {
					meta["layout"] = p.Layout
				}
				v[face+"_repaint"] = meta
			}
		}
	}
	return v
}

func (out *AgentRead) project(d DocumentState, ids []string, limit int) error {
	requested := map[string]bool{}
	if ids != nil && len(ids) == 0 {
		return creativeops.Explain(creativeops.ErrValidation, "layer_ids 不能为空数组，读取目录请省略该字段")
	}
	for _, id := range ids {
		if requested[id] || !layerID.MatchString(id) {
			return creativeops.Explain(creativeops.ErrValidation, "layer_ids 需使用目录返回的图层 ID，不能重复")
		}
		requested[id] = true
	}
	for _, l := range d.Layers {
		detail := ids == nil || requested[l.ID]
		if detail {
			out.DetailIDs = append(out.DetailIDs, l.ID)
			delete(requested, l.ID)
		}
		out.Layers = append(out.Layers, out.layer(l, detail))
	}
	if len(requested) != 0 {
		return creativeops.Explain(creativeops.ErrValidation, "部分图层已不在当前文档，请省略 layer_ids 重新读取目录")
	}
	raw, err := json.Marshal(out)
	if err != nil || len(raw) <= limit {
		return err
	}
	// Fall back to a directory with no write grants, or a targeted detail page.
	out.Layers = nil
	if ids == nil {
		out.DetailIDs = []string{}
	}
	for _, l := range d.Layers {
		if ids == nil || slices.Contains(ids, l.ID) {
			out.Layers = append(out.Layers, out.layer(l, ids != nil))
		}
	}
	raw, err = json.Marshal(out)
	if err != nil {
		return err
	}
	if len(raw) > limit && ids == nil {
		// With 512 long names even the directory may exceed the response
		// budget. Return every address so the caller can still fetch details.
		out.Layers = out.Layers[:0]
		for _, l := range d.Layers {
			out.Layers = append(out.Layers, map[string]any{"id": l.ID})
		}
		raw, err = json.Marshal(out)
		if err != nil {
			return err
		}
	}
	if len(raw) > limit {
		return creativeops.Explain(creativeops.ErrValidation, "图层详情较长，请用 layer_ids 分批读取")
	}
	return nil
}

func (out *AgentRead) changes(ctx context.Context, tx store.TxAccountScope, run string) error {
	rows, err := tx.QueryPage(ctx, "creative_image_actions", "revision,actor_kind,kind,changed_units,removed_units", `
 document_id=$2 AND revision<=$3 AND revision>(
 SELECT max(a.revision) FROM creative_image_actions a JOIN creative_agent_runs r
 ON (a.account_id,a.run_id)=(r.account_id,r.id)
 WHERE a.account_id=$1 AND a.document_id=$2 AND a.revision<=$3
 AND r.conversation_id=(SELECT conversation_id FROM creative_agent_runs WHERE account_id=$1 AND id=$4))`,
		[]store.OrderBy{{Column: "revision", Desc: true}}, 21, 0, out.DocumentID, int64(out.Revision), run)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var c agentChange
		var revision int64
		var removed []string
		if err = rows.Scan(&revision, &c.Actor, &c.Kind, &c.Units, &removed); err != nil {
			return err
		}
		if len(out.Changes) == 20 {
			out.More = true
			break
		}
		c.Revision = decimal(revision)
		c.Units = append(c.Units, removed...)
		if len(c.Units) > 16 {
			out.More = true
			c.Units = c.Units[:16]
		}
		out.Changes = append(out.Changes, c)
	}
	slices.Reverse(out.Changes)
	return rows.Err()
}

func AgentReadInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, ids []string, preview bool, limit int) (AgentRead, error) {
	return ReadForAgentInTx(ctx, tx, s, AgentReadRequest{IDs: ids}, preview, limit)
}

func ReadForAgentInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentReadRequest, preview bool, limit int) (AgentRead, error) {
	ids := in.IDs
	out := AgentRead{DocumentID: s.DocumentID, Layers: []map[string]any{}, DetailIDs: []string{}, Changes: []agentChange{}}
	cur, err := lockRun(ctx, tx, s.DocumentID, s.RunID)
	if err != nil {
		return out, err
	}
	seq, err := tx.ImageEventHead(ctx, s.DocumentID)
	if err != nil {
		return out, err
	}
	out.EventSeq = decimal(seq)
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return out, err
	}
	out.Revision, out.Title, out.Canvas = creativeops.Revision(cur.Revision), cur.Title, d.Canvas
	if d.Origin != nil {
		ok, err := tx.Exists(ctx, "creative_nodes", "id=$2 AND canvas_id=$3 AND canvas_id=(SELECT canvas_id FROM creative_agent_runs WHERE account_id=$1 AND id=$4)", d.Origin.NodeID, d.Origin.CanvasID, s.RunID)
		if err != nil {
			return out, err
		}
		if ok {
			out.SourceNodeID = d.Origin.NodeID
		}
	}
	if err = out.collaboration(ctx, tx, s, cur, in, seq, limit); err != nil {
		return out, err
	}
	if in.Materials != nil {
		return out.projectMaterials(ctx, tx, s, cur, d, in, preview, limit)
	}
	if err = out.changes(ctx, tx, s.RunID); err != nil {
		return out, err
	}
	if preview {
		var rev int64
		err = tx.QueryRow(ctx, "creative_image_document_previews", "preview_content_revision_id,rendered_revision", "document_id=$2 AND rendered_revision<=$3", s.DocumentID, cur.Revision).Scan(&out.PreviewID, &rev)
		if err != nil && !errors.Is(err, store.ErrNoRows) {
			return out, err
		}
		if err == nil {
			r, behind := creativeops.Revision(rev), rev < pictureRevision(cur.Revision, cur.UnitRevs)
			out.PreviewRevision = &r
			out.PreviewBehind = &behind
		}
	}
	var painted []string
	for _, l := range d.Layers {
		if (l.Paint != nil || l.Mask != nil && l.Mask.Paint != nil) && (ids == nil || slices.Contains(ids, l.ID)) {
			painted = append(painted, l.ID)
		}
	}
	if len(painted) > 0 {
		out.paint, err = projectPaintDetails(ctx, tx, cur, d, painted, true)
		if err != nil {
			return out, err
		}
	}
	err = out.project(d, ids, limit)
	out.paint = nil
	return out, err
}
