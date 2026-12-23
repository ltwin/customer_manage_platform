package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

var errImagePageRequired = errors.New("image operation needs a page")
var agentLayerKey = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)

// Touched includes dependencies beyond the document command's writes (e.g.
// source pixels for a copy). The caller checks them against the read receipt.
type agentBatch struct {
	Effects     []string
	RangeKey    string
	Ops         []json.RawMessage
	LayerIDs    []string
	Touched     []string
	Destructive bool
}

type agentCompiler struct {
	doc           DocumentState
	read, touched map[string]bool
	original      map[string]Layer
	index         map[string]*Layer
	keys          map[string]string
	ops           []agentCommand
	positions     []int
	rename        json.RawMessage
	destructive   bool
}

// Only the compiler creates internal commands. A model never supplies a
// manifest id, source transform, destination id, evidence or actor.
type agentCommand map[string]any

func compileAgentOps(ctx context.Context, cur creativedocument.Current, operations []json.RawMessage, readIDs map[string]bool) (agentBatch, error) {
	if len(operations) < 1 || len(operations) > 64 {
		return agentBatch{}, creativeops.ErrValidation
	}
	doc, err := decodeState(cur.Content.Payload)
	if err != nil {
		return agentBatch{}, err
	}
	if err := doc.validate(); err != nil {
		return agentBatch{}, err
	}
	p := agentCompiler{doc: doc, read: readIDs, touched: map[string]bool{}, original: map[string]Layer{}, keys: map[string]string{}}
	for _, l := range doc.Layers {
		p.original[l.ID] = l
	}
	p.reindex()
	for i, raw := range operations {
		if err := ctx.Err(); err != nil {
			return agentBatch{}, err
		}
		if err := p.step(raw); err != nil {
			return agentBatch{}, atAgentOperation(i, err)
		}
		if len(p.ops) > len(p.positions) {
			p.positions = append(p.positions, i+1)
		}
	}
	return p.finish(ctx, cur)
}

func (p *agentCompiler) reindex() {
	p.index = make(map[string]*Layer, len(p.doc.Layers))
	for i := range p.doc.Layers {
		l := &p.doc.Layers[i]
		p.index[l.ID] = l
	}
}

// Match exact field names on model input. Go's JSON decoder otherwise
// accepts case variants and silently turns a scalar null into its zero.
func validAgentFields(v any, op string) bool {
	switch val := v.(type) {
	case map[string]any:
		for k, x := range val {
			if strings.ToLower(k) != k || k == "manifest_root_id" || k == "transform_source" {
				return false
			}
			if x == nil && (k == "parent_id" && op == "add_layers" || k == "mask" && op == "mask") {
				continue
			}
			if !validAgentFields(x, op) {
				return false
			}
		}
	case []any:
		for _, x := range val {
			if !validAgentFields(x, op) {
				return false
			}
		}
	case nil:
		return false
	}
	return true
}

func (p *agentCompiler) step(raw json.RawMessage) error {
	var fields map[string]any
	if creativeops.Decode(raw, &fields) != nil {
		return creativeops.ErrValidation
	}
	name, _ := fields["op"].(string)
	if name == "" {
		return layerInputProblem("op", "每项都要提供非空的操作名 op，按目标补上缺失项")
	}
	// The page protocol owns nested tool settings, including the same
	// camel-cased pressure and viewport properties as the manual editor.
	if changed, err := expandAdjustments(fields, p); err != nil {
		return err
	} else if changed {
		raw, err = json.Marshal(fields)
		if err != nil {
			return err
		}
	}
	if name == "add_layers" && neutralRequested(fields) {
		return errImagePageRequired
	}
	if pageFields[name] != "" && (name != "mask" || fields["from_selection"] != nil) {
		return errImagePageRequired
	}
	if _, supplied := fields["destination"]; name == "add_layers" && supplied {
		return layerInputProblem("destination", "add_layers 不接受 destination。新增到顶层请省略 destination、parent_id 和 order。移动已有层才用 reparent_layers 的 destination")
	}
	if !validAgentFields(fields, name) {
		return creativeops.ErrValidation
	}
	if name == "rename" {
		var in struct{ Op, Title string }
		if decodeFields(raw, &in) != nil || strings.TrimSpace(in.Title) == "" || utf8.RuneCountInString(strings.TrimSpace(in.Title)) > 200 {
			return creativeops.ErrValidation
		}
		p.rename = raw
		p.touched["meta"] = true
		return nil
	}
	cmd, err := p.command(name, raw)
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(cmd)
	if err != nil {
		return err
	}
	before := slices.Clone(p.doc.Layers)
	bases, err := adjustmentBases(before)
	if err != nil {
		return err
	}
	op, _ := cmd["op"].(string)
	if err := p.doc.applyOne(op, encoded); err != nil {
		return err
	}
	if err := p.doc.validateTransition(bases); err != nil {
		return err
	}
	p.reindex()
	if err := p.guardClipping(before, name); err != nil {
		return err
	}
	return p.appendCommand(cmd)
}

func (p *agentCompiler) command(op string, raw json.RawMessage) (agentCommand, error) {
	switch op {
	case "update_layers":
		return p.update(raw)
	case "add_layers":
		return p.add(raw)
	case "translate":
		return p.translate(raw)
	case "resize_canvas":
		return p.resize(raw)
	case "duplicate_layers":
		return p.duplicate(raw)
	case "remove_layers":
		return p.remove(raw)
	case "reparent_layers":
		return p.reparent(raw)
	case "group":
		return p.group(raw)
	case "ungroup":
		return p.ungroup(raw)
	case "mask":
		return p.mask(raw)
	case "transform", "repaint":
		return nil, errImagePageRequired
	}
	return nil, creativeops.ErrValidation
}

// Layer keys live only in this compile. They never name an existing layer,
// even if the model guesses a future layer id.
func (p *agentCompiler) allocate(key string) (string, error) {
	id := "lyr_" + digest(uuid.NewString())[:21]
	if key != "" {
		if !agentLayerKey.MatchString(key) || p.keys["$"+key] != "" {
			return "", creativeops.ErrValidation
		}
		p.keys["$"+key] = id
	}
	return id, nil
}

func (p *agentCompiler) resolve(id string) string {
	if strings.HasPrefix(id, "$") {
		return p.keys[id]
	}
	return id
}

// Verify the whole path. In particular, removing an ancestor lock in an
// earlier operation of this same batch cannot be used to bypass it.
func (p *agentCompiler) target(id string, moving, unlock bool) (Layer, error) {
	l := p.index[p.resolve(id)]
	if l == nil {
		return Layer{}, creativeops.ErrValidation
	}
	p.touched["layers"] = true
	for node := l; ; {
		old, exists := p.original[node.ID]
		if exists && !p.read[node.ID] {
			return Layer{}, layerInputProblem("", "缺少目标层或祖先组的详情。用 read_image_doc 的 layer_ids 补读并核对 detail_ids 后再试")
		}
		if ((node.Locked || old.Locked) && (!unlock || l != node)) || (moving && (node.PositionLocked || old.PositionLocked)) {
			return Layer{}, creativeops.ErrValidation
		}
		p.touched["layer:"+node.ID] = true
		if node.Parent == nil {
			return *l, nil
		}
		node = p.index[*node.Parent]
		if node == nil {
			return Layer{}, creativeops.ErrValidation
		}
	}
}

func (p *agentCompiler) finish(ctx context.Context, cur creativedocument.Current) (agentBatch, error) {
	ops := make([]json.RawMessage, 0, len(p.ops)+1)
	for _, cmd := range p.ops {
		raw, err := json.Marshal(cmd)
		if err != nil {
			return agentBatch{}, err
		}
		ops = append(ops, raw)
	}
	// Re-run the exact normalized batch through the document implementation.
	// Refuse requests that would require two writes to the same unit or
	// whose composition would read a different intermediate value.
	result, units, _, err := runOps(ctx, cur, ops)
	if err != nil || !reflect.DeepEqual(result, p.doc) {
		if err != nil && !errors.Is(err, creativeops.ErrValidation) {
			return agentBatch{}, err
		}
		return agentBatch{}, p.splitReason(ctx, cur, ops, err)
	}
	for _, key := range units {
		p.touched[key] = true
	}
	if p.rename != nil {
		ops = append(ops, p.rename)
	}
	ids := []string{}
	seen := map[string]bool{}
	for _, l := range result.Layers {
		old, exists := p.original[l.ID]
		if !exists {
			p.touchFaces(l)
		}
		if !reflect.DeepEqual(old, l) {
			ids = append(ids, l.ID)
		}
		seen[l.ID] = true
	}
	for _, id := range slices.Sorted(maps.Keys(p.original)) {
		if !seen[id] {
			ids = append(ids, id)
		}
	}
	return agentBatch{
		Effects: p.fieldEffects(cur.Title, result.Layers),
		Ops:     ops, LayerIDs: ids, Touched: slices.Sorted(maps.Keys(p.touched)), Destructive: p.destructive,
	}, nil
}

func (p *agentCompiler) touchFaces(l Layer) {
	key := "layer:" + l.ID
	p.touched[key] = true
	if l.Kind == "pixel" {
		p.touched[key+":pixels"] = true
	}
	if l.Mask != nil {
		p.touched[key+":mask"] = true
	}
}

// On an invalid composition only, identify the first failing document
// command in at most six extra preflights and report its source position.
func (p *agentCompiler) splitReason(ctx context.Context, cur creativedocument.Current, ops []json.RawMessage, err error) error {
	if err == nil || len(ops) == 0 {
		return creativeops.Explain(creativeops.ErrValidation, "合并会改变中间结果，请将创建图层和修改属性分成两次提交")
	}
	i := sort.Search(len(ops)-1, func(i int) bool {
		_, _, _, err := runOps(ctx, cur, ops[:i+1])
		return err != nil
	})
	if i == 0 {
		return creativeops.Explain(creativeops.ErrValidation, "从第 %d 项开始的图像修改未产生有效变化，请核对锁定状态和参数", p.positions[i])
	}
	return creativeops.Explain(creativeops.ErrValidation, "第 %d 项无法与前面的操作合并，请在此项前拆分，重新读取后再提交", p.positions[i])
}

func atAgentOperation(i int, err error) error {
	var field *creativeops.FieldError
	if errors.As(err, &field) && field.Op < 0 {
		located := *field
		located.Op = i
		return &located
	}
	var public creativeops.Public
	if errors.As(err, &public) {
		return creativeops.Explain(err, "第 %d 项：%s", i+1, public.PublicMessage())
	}
	if errors.Is(err, creativeops.ErrValidation) {
		return creativeops.Explain(creativeops.ErrValidation, "第 %d 项无效，请核对参数、已读图层和锁定状态", i+1)
	}
	return err
}
