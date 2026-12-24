package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Only context operations survive a tool call. Replay them over a clean
// editor so undo/redo stays private even if another browser takes the lease.
type pageEditInput struct {
	SampleCount   int                  `json:"sample_count,omitempty"`
	SamplesOnly   bool                 `json:"samples_only,omitempty"`
	BrushFeatures []string             `json:"brush_features,omitempty"`
	StrokeGroups  []strokeGroup        `json:"stroke_groups,omitempty"`
	Repaint       *pageRepaint         `json:"repaint,omitempty"`
	Context       string               `json:"context_id"`
	Frame         int64                `json:"frame"`
	History       []json.RawMessage    `json:"history"`
	Operations    []json.RawMessage    `json:"operations"`
	Selection     *pageSharedSelection `json:"selection,omitempty"`
	Reference     *pageSharedSelection `json:"reference_selection,omitempty"`
}

// A group keeps the original indices even when a preceding operation produces
// no output, or allocates several layers. Only adjacent strokes may share a slot.
type strokeGroup struct {
	First int `json:"first"`
	Last  int `json:"last"`
}

func (o *pageOp) stroke() bool { return o.Op == "brush" || o.Op == "erase" }

func (o *pageOp) follows(prev pageOp) bool {
	return o.stroke() && prev.stroke() && o.ID == prev.ID && o.Face == prev.Face
}

func appendStroke(groups []strokeGroup, i int) []strokeGroup {
	if n := len(groups); n != 0 && groups[n-1].Last == i-1 {
		groups[n-1].Last = i
		return groups
	}
	return append(groups, strokeGroup{First: i - 1, Last: i})
}

type pageSharedSelection struct {
	ID      string `json:"input_id"`
	Usage   string `json:"usage"`
	Root    string `json:"manifest_root_id"`
	IDLayer string `json:"layer_id"`
	Face    string `json:"face"`
}

func pageHistory(ctx context.Context, tx store.TxAccountScope, p PageRequest) (pageEditInput, error) {
	out := pageEditInput{Frame: p.Base.UnitRevs["canvas"], History: []json.RawMessage{}}
	var prev []byte
	var id string
	err := tx.QueryRow(ctx, "creative_image_jobs", "id,input", `id=(SELECT id FROM creative_image_jobs WHERE account_id=$1 AND run_id=$2 AND document_id=$3 AND kind='edit_image_doc' AND state='succeeded'
 AND input ? 'history' ORDER BY finished_at DESC,id DESC LIMIT 1)`, p.RunID, p.DocumentID).Scan(&id, &prev)
	if errors.Is(err, store.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	var input pageEditInput
	if err = json.Unmarshal(prev, &input); err != nil {
		return out, err
	}
	out.Context = "ctx_" + digest(p.RunID, p.DocumentID, id)[:24]

	out.History = input.History
	for _, raw := range input.Operations {
		var op struct{ Op string }
		if err = json.Unmarshal(raw, &op); err != nil {
			return out, err
		}
		switch op.Op {
		case "set_context", "select", "load_mask":
			out.History = append(out.History, raw)
		}
	}
	// A changed canvas must not silently turn an earlier selection into
	// unrestricted painting. A deliberate new selection starts a fresh frame.
	if input.Frame != out.Frame {
		if !resetsSelection(p.Raw) && hasPageSelection(out.History) {
			return out, ErrResolutionStale
		}
		out.History = []json.RawMessage{}
	}
	return out, nil
}

// Observing an outline doesn't install an active tool selection. Only a
// specific select(shared) command or an explicit persistent limit uses it.
func selectsShared(ops []json.RawMessage) bool {
	for _, raw := range ops {
		var op struct{ Op, Shape string }
		if json.Unmarshal(raw, &op) == nil && op.Op == "select" && op.Shape == "shared" {
			return true
		}
	}
	return false
}

func hasPageSelection(ops []json.RawMessage) bool {
	for _, raw := range ops {
		var o pageOp
		if json.Unmarshal(raw, &o) != nil || o.Op == "select" || o.Op == "load_mask" {
			return true
		}
	}
	return false
}

func resetsSelection(raw json.RawMessage) bool {
	var in struct {
		Operations []struct{ Op, Shape, Mode string }
	}
	if json.Unmarshal(raw, &in) != nil || len(in.Operations) == 0 {
		return false
	}
	op := in.Operations[0]
	if op.Mode != "" && op.Mode != "replace" {
		return false
	}
	return op.Op == "load_mask" || op.Op == "select" && slices.Contains([]string{"rect", "ellipse", "lasso", "all", "none", "shared"}, op.Shape)
}

func newPageCompiler(p PageRequest) (*agentCompiler, error) {
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return nil, err
	}
	if err = d.validate(); err != nil {
		return nil, err
	}
	c := &agentCompiler{doc: d, read: p.Scope.layers, touched: map[string]bool{"canvas": true, "layers": true}, original: map[string]Layer{}, keys: map[string]string{}}
	for _, l := range d.Layers {
		c.original[l.ID] = l
	}
	c.reindex()
	return c, nil
}

// This only chooses the read path. Every sample is still decoded, checked
// against the frozen canvas and authorized by validateSample.
func samplesOnly(ops []json.RawMessage) bool {
	if len(ops) == 0 || len(ops) > 64 {
		return false
	}
	for _, raw := range ops {
		var o struct{ Op string }
		if json.Unmarshal(raw, &o) != nil || o.Op != "sample" {
			return false
		}
	}
	return true
}

func preparePageEdit(ctx context.Context, tx store.TxAccountScope, p PageRequest) (PagePlan, error) {
	c, err := newPageCompiler(p)
	if err != nil {
		return PagePlan{}, err
	}
	if p.Kind == "transform_image_layer" {
		return preparePageTransform(p, c, p.Raw)
	}
	var edit AgentEdit
	if creativeops.Decode(p.Raw, &edit) != nil || edit.DocumentID != p.DocumentID || int64(edit.Revision) != p.Base.Revision || len(edit.Operations) < 1 || len(edit.Operations) > 64 {
		return PagePlan{}, creativeops.ErrValidation
	}
	// Native edits implement this option only for adjustments. A trial
	// reaches the page directly and must never silently widen that intent.
	if edit.LimitToSelection {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "画擦请用 select 设置选区或共享的限改范围，不要用调整层专用的 limit_to_selection。未写入。")
	}
	var op map[string]any
	if len(edit.Operations) == 1 && creativeops.Decode(edit.Operations[0], &op) != nil {
		return PagePlan{}, creativeops.ErrValidation
	}
	if op["op"] == "repaint" {
		return preparePageRepaint(ctx, tx, p, c, edit.Operations[0])
	}
	if op["op"] == "transform" {
		if !validAgentFields(op, "transform") || op["layer_id"] != nil || op["document_id"] != nil || op["based_on_revision"] != nil {
			return PagePlan{}, creativeops.ErrValidation
		}
		op["document_id"], op["based_on_revision"], op["layer_id"] = p.DocumentID, edit.Revision, op["id"]
		delete(op, "op")
		delete(op, "id")
		raw, err := json.Marshal(op)
		if err != nil {
			return PagePlan{}, err
		}
		return preparePageTransform(p, c, raw)
	}
	if samplesOnly(edit.Operations) {
		p.Selection = nil
		return c.preparePageOps(ctx, tx, p, pageEditInput{History: []json.RawMessage{}}, edit.Operations)
	}
	input, err := pageHistory(ctx, tx, p)
	if err != nil {
		return PagePlan{}, err
	}
	return c.preparePageOps(ctx, tx, p, input, edit.Operations)
}

// Discard a stale selection chain only if the new command starts over or
// the last tool selection was explicitly cleared. Never turn a failed
// selection undo into a wider edit.
func releaseStaleReference(input *pageEditInput, raw json.RawMessage) bool {
	reset := resetsSelection(raw)
	if !reset {
		for j := len(input.History) - 1; j >= 0; j-- {
			var op struct{ Op, Shape string }
			if json.Unmarshal(input.History[j], &op) != nil {
				return false
			}
			if op.Op == "set_context" {
				continue
			}
			reset = op.Op == "select" && op.Shape == "none"
			break
		}
	}
	if !reset {
		return false
	}
	input.History = slices.DeleteFunc(input.History, func(raw json.RawMessage) bool {
		var op struct{ Op string }
		return json.Unmarshal(raw, &op) != nil || op.Op != "set_context"
	})
	return true
}

// Only the old I5 protocol and a continuous limit seed the tool selection.
// A passive reference is a source for select(shared) at its actual position.
func (c *agentCompiler) bindSelection(p *PageRequest, input *pageEditInput, ops []json.RawMessage) error {
	s := p.Selection
	history := selectsShared(input.History)
	requested := selectsShared(ops)
	if s == nil {
		if requested || history && !releaseStaleReference(input, p.Raw) {
			return ErrResolutionStale
		}
		return nil
	}
	if s.passive && !history && !requested {
		p.Selection = nil
		return nil
	}
	if err := c.checkShared(*p, *s); err != nil {
		if !s.passive || requested || !releaseStaleReference(input, p.Raw) {
			return err
		}
		p.Selection = nil
		return nil
	}
	shared := &pageSharedSelection{s.ID, s.Usage, s.ManifestID, s.LayerID, s.Face}
	if s.passive {
		input.Reference = shared
	} else {
		input.Selection = shared
	}
	return nil
}

func (c *agentCompiler) preparePageOps(ctx context.Context, tx store.TxAccountScope, p PageRequest, input pageEditInput, ops []json.RawMessage) (PagePlan, error) {
	var out PagePlan
	if err := c.bindSelection(&p, &input, ops); err != nil {
		return out, err
	}
	if err := c.validatePageHistory(p, input.History); err != nil {
		if !resetsSelection(p.Raw) {
			return out, err
		}
		input.History = []json.RawMessage{}
	}
	if len(ops) == 0 {
		return out, creativeops.ErrValidation
	}
	var brushes *pageBrushContext
	if p.Brush != LegacyBrush {
		brushes = newPageBrushContext(p.Brush)
		for _, raw := range input.History {
			var op pageOp
			if json.Unmarshal(raw, &op) != nil {
				return out, creativeops.ErrValidation
			}
			if err := brushes.apply(&op, raw); err != nil {
				return out, err
			}
		}
	}
	writes := map[string]bool{}
	var first struct{ Op string }
	if json.Unmarshal(ops[0], &first) == nil && first.Op == "add_layers" {
		added, err := c.prepareAddition(p, ops[0])
		if err != nil {
			return out, pageOpError(0, err)
		}
		input.Operations = append(input.Operations, added)
		writes["add_layers"] = true
		ops = ops[1:]
	}
	var prev pageOp
	for _, raw := range ops {
		i := len(input.Operations)
		var op pageOp
		if err := op.parseForBrush(raw, brushes); err != nil {
			return out, pageOpError(i, err)
		}
		if !c.resolvePageKeys(&op) {
			return out, invalidPageOp(i)
		}
		continuing := brushes != nil && op.follows(prev)
		if err := c.pageOp(ctx, tx, p, &op, &out, writes, continuing); err != nil {
			if errors.Is(err, creativeops.ErrValidation) {
				return out, pageOpError(i, err)
			}
			return out, err
		}
		if continuing {
			input.StrokeGroups = appendStroke(input.StrokeGroups, i)
		}
		if op.Op == "sample" {
			input.SampleCount++
		}
		prev = op
		b, err := op.encode(raw)
		if err != nil {
			return out, err
		}
		input.Operations = append(input.Operations, b)
	}
	input.SamplesOnly = input.SampleCount > 0 && input.SampleCount == len(input.Operations)
	out.SamplesOnly = input.SamplesOnly
	if brushes != nil && brushes.required != LegacyBrush {
		out.BrushFeatures = brushes.required.features()
		input.BrushFeatures = out.BrushFeatures
	}
	out.Touched = slices.Sorted(maps.Keys(c.touched))
	slices.Sort(out.Targets)
	out.Targets = slices.Compact(out.Targets)
	out.Targets = append([]string{}, out.Targets...)
	data, err := json.Marshal(input)
	if len(data) > 1<<20 || len(input.History) > 256 {
		return out, creativeops.Explain(creativeops.ErrValidation, "图像上下文过长，请另开一轮")
	}
	out.Input = data
	return out, err
}

func pageOpError(i int, err error) error {
	var field *creativeops.FieldError
	if errors.As(err, &field) {
		return atAgentOperation(i, err)
	}
	return invalidPageOp(i)
}

func invalidPageOp(i int) error {
	return creativeops.Explain(creativeops.ErrValidation, "第 %d 项无效。请核对已读图层、锁和选区，结构改动或重复写同一面请从此项起拆分", i+1)
}

func maskStamp(p PageRequest, l Layer) string {
	key := "layer:" + l.ID
	return digest(p.DocumentID, l.ID, p.Base.UnitRevs[key], p.Base.UnitRevs[key+":mask"], p.Base.UnitRevs["layers"])
}

func (c *agentCompiler) checkShared(p PageRequest, s AgentSelection) error {
	l := c.index[s.LayerID]
	if s.DocumentID != p.DocumentID || l == nil || !c.read[s.LayerID] || s.Face == "mask" && l.Mask == nil {
		return ErrResolutionStale
	}
	for _, unit := range []string{"canvas", "layers", "layer:" + s.LayerID} {
		if p.Base.UnitRevs[unit] > s.Revision {
			return ErrResolutionStale
		}
	}
	c.touchFaces(*l)
	return nil
}

func (c *agentCompiler) checkAllReadable() error {
	for _, l := range c.doc.Layers {
		// A composite sample can follow add_layers. Only layers from the
		// base revision have a read receipt; new IDs are compiler-issued.
		if _, existing := c.original[l.ID]; existing && !c.read[l.ID] {
			return creativeops.ErrValidation
		}
	}
	return nil
}

func (c *agentCompiler) touchAll() error {
	if err := c.checkAllReadable(); err != nil {
		return err
	}
	for _, l := range c.doc.Layers {
		c.touchFaces(l)
	}
	return nil
}

func (c *agentCompiler) pageOp(ctx context.Context, tx store.TxAccountScope, p PageRequest, o *pageOp, out *PagePlan, writes map[string]bool, continuing bool) error {
	switch o.Op {
	case "set_context", "select", "sample", "load_mask":
		return c.contextOp(p, o)
	}
	if writes["*"] {
		return creativeops.ErrValidation
	}
	if p.Selection != nil && p.Selection.Usage == "limited" {
		if err := c.allowLimited(*p.Selection, o); err != nil {
			return err
		}
	}
	if o.Op == "place" || o.Op == "merge" || o.Op == "crop" || o.Op == "copy_selection" || o.Op == "apply_mask" || o.Op == "mask" {
		if len(writes) > 0 {
			return creativeops.ErrValidation
		}
		writes["*"] = true
		return c.structuralOp(ctx, tx, p, o, out)
	}
	l, err := c.target(o.ID, false, false)
	if err != nil {
		return err
	}
	if !c.canPaint(l, o) || l.TransparencyLocked && c.original[l.ID].ID == "" {
		return creativeops.ErrValidation
	}
	key := o.ID + ":" + o.Face
	if writes[key] && !continuing {
		return layerInputProblem("face", "同批重复写入同一个图层面，请拆成两批，首批成功后重新读取版本")
	}
	writes[key] = true
	c.touchFaces(l)
	out.Targets = append(out.Targets, l.ID)
	if o.Face == "image" && l.Source != nil {
		out.Approval = "固定所选图层的自由变换并修改像素"
	}
	return nil
}

func (c *agentCompiler) canPaint(l Layer, o *pageOp) bool {
	if o.Face == "mask" && l.Mask == nil || o.Face == "image" && (l.Kind != "pixel" || l.PixelsLocked) {
		return false
	}
	switch o.Op {
	case "brush", "erase", "burn", "dodge":
		if o.Face == "mask" && !l.Mask.Enabled || o.Face == "image" && o.Op == "erase" && l.TransparencyLocked {
			return false
		}
		for {
			if !l.Visible {
				return false
			}
			if l.Parent == nil {
				return true
			}
			l = *c.index[*l.Parent]
		}
	case "fill", "bucket", "gradient", "invert":
		return true
	}
	return false
}

func (c *agentCompiler) allowLimited(s AgentSelection, o *pageOp) error {
	l := c.index[s.LayerID]
	if s.LayerID != o.ID || s.Face != o.Face || l.Source != nil || o.Face == "mask" && (l.Mask == nil || l.Mask.Feather != 0) {
		return creativeops.ErrValidation
	}
	if !slices.Contains(strings.Fields("brush erase burn dodge fill gradient invert bucket"), o.Op) {
		return creativeops.ErrValidation
	}
	return c.freezeLimitedAdjustments()
}

func (c *agentCompiler) freezeLimitedAdjustments() error {
	// Local contrast and sharpening above this layer can spread even a single
	// authorized pixel beyond the boundary. Require a new isolated adjustment.
	for _, other := range c.doc.Layers {
		if other.Adjustment != nil && other.Visible && other.Adjustment.kind == "clarity_dehaze" {
			return creativeops.Explain(creativeops.ErrValidation, "清晰度或锐化可能影响选区外的像素，请改为在顶层新建独立效果")
		}
		if other.Kind == "adjustment" {
			c.touchFaces(other)
		}
	}
	return nil
}

func (c *agentCompiler) validatePageHistory(p PageRequest, history []json.RawMessage) error {
	for _, raw := range history {
		var op pageOp
		if err := json.Unmarshal(raw, &op); err != nil {
			return err
		}
		if op.Op != "load_mask" {
			continue
		}
		if !c.read[op.ID] || c.index[op.ID] == nil || c.index[op.ID].Mask == nil || op.MaskVersion != maskStamp(p, *c.index[op.ID]) {
			return ErrResolutionStale
		}
		c.touchFaces(*c.index[op.ID])
	}
	return nil
}

func (c *agentCompiler) resolvePageKeys(o *pageOp) bool {
	if strings.HasPrefix(o.ID, "$") {
		o.ID = c.resolve(o.ID)
		if o.ID == "" || o.Op == "load_mask" {
			return false
		}
	}
	for i, id := range o.IDs {
		o.IDs[i] = c.resolve(id)
		if o.IDs[i] == "" || slices.Contains(o.IDs[:i], o.IDs[i]) {
			return false
		}
	}
	return true
}
