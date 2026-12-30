package creativescene

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sort"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const (
	unitEnvironment = "environment"
	unitRender      = "render"
	unitObjects     = "objects"
	unitTimeline    = "timeline"

	// maxBatchItems matches the object limit, so one confirmed edit of any
	// selection is always one operation and one revision.
	maxBatchItems = maxObjects
)

// sceneOp is one decoded scene operation. touched reads the scene before the
// batch; apply edits the working copy in batch order, with env for the
// operations that read or write content.
type sceneOp interface {
	touched(s Scene, byID map[string]int) ([]string, error)
	apply(env *opEnv, s *Scene, c *changeSet) error
}

type addObjectsOp struct {
	Op      string   `json:"op"`
	Objects []Object `json:"objects"`
}

type updateObjectsOp struct {
	Op      string         `json:"op"`
	Updates []objectUpdate `json:"updates"`
}

// objectUpdate changes only what it carries: placement fields are replaced,
// primitive.params, light, camera and volume are merged by key (mergeLight,
// mergeCamera, mergeVolume), pose by bone (mergePose), and material_slots is
// replaced whole.
type objectUpdate struct {
	ObjectID      string                   `json:"object_id"`
	Name          *string                  `json:"name,omitempty"`
	Transform     *Transform               `json:"transform,omitempty"`
	Visible       *bool                    `json:"visible,omitempty"`
	Locked        *bool                    `json:"locked,omitempty"`
	Tracking      *Tracking                `json:"tracking,omitempty"`
	BoneLinks     *[]BoneLink              `json:"bone_links,omitempty"`
	Primitive     *primitivePatch          `json:"primitive,omitempty"`
	MaterialSlots *map[string]MaterialSlot `json:"material_slots,omitempty"`
	Pose          posePatch                `json:"pose,omitempty"`
	Light         *lightPatch              `json:"light,omitempty"`
	Camera        *Camera                  `json:"camera,omitempty"`
	Volume        *Volume                  `json:"volume,omitempty"`
	Animation     *animationPatch          `json:"animation,omitempty"`
}

// animationPatch edits object or scene channels incrementally (api: 场景时间线命令),
// applied clear, then delete, then set. A channel left without keys goes.
type animationPatch struct {
	Clear  []string   `json:"clear,omitempty"`
	Delete []keyFrame `json:"delete,omitempty"`
	Set    []keyWrite `json:"set,omitempty"`
}

type keyFrame struct {
	Path  string `json:"path"`
	Frame int    `json:"frame"`
}

// keyWrite adds the key at frame, or replaces the one there.
type keyWrite struct {
	Path   string          `json:"path"`
	Frame  int             `json:"frame"`
	Value  json.RawMessage `json:"value"`
	Interp string          `json:"interp,omitempty"`
}

// paths are the channels p writes, in its order.
func (p *animationPatch) paths() []string {
	out := slices.Clone(p.Clear)
	for _, d := range p.Delete {
		out = append(out, d.Path)
	}
	for _, w := range p.Set {
		out = append(out, w.Path)
	}
	return out
}

func (p *animationPatch) checkObject(at string) error {
	return p.check(at, func(path string) bool { return lookupChannel(path) != nil })
}

func (p *animationPatch) checkScene(at, unit string) error {
	return p.check(at, func(path string) bool {
		spec := lookupSceneChannel(path)
		return spec != nil && spec.unit == unit
	})
}

// check validates the patch shape. Compatibility with the resulting scene
// is checked by Validate, after base fields and channels have been applied.
func (p *animationPatch) check(at string, allowed func(string) bool) error {
	if len(p.Clear) == 0 && len(p.Delete) == 0 && len(p.Set) == 0 {
		return invalidAt(at, "animation 至少写一项：clear、delete 或 set")
	}
	for i, path := range p.Clear {
		if !allowed(path) {
			return invalidAt(fmt.Sprintf("%s.clear[%d]", at, i), "%s 不能打关键帧", path)
		}
	}
	for i, d := range p.Delete {
		if !allowed(d.Path) {
			return invalidAt(fmt.Sprintf("%s.delete[%d].path", at, i), "%s 不能打关键帧", d.Path)
		}
		if d.Frame < 0 || d.Frame > maxFrame {
			return invalidAt(fmt.Sprintf("%s.delete[%d].frame", at, i), "帧号须在 0…%d 之间", maxFrame)
		}
	}
	written := make(map[keyFrame]bool, len(p.Set))
	for i, w := range p.Set {
		if !allowed(w.Path) {
			return invalidAt(fmt.Sprintf("%s.set[%d].path", at, i), "%s 不能打关键帧", w.Path)
		}
		if w.Frame < 0 || w.Frame > maxFrame {
			return invalidAt(fmt.Sprintf("%s.set[%d].frame", at, i), "帧号须在 0…%d 之间", maxFrame)
		}
		key := keyFrame{Path: w.Path, Frame: w.Frame}
		if written[key] {
			return invalidAt(fmt.Sprintf("%s.set[%d]", at, i), "%s 第 %d 帧写了两次", w.Path, w.Frame)
		}
		written[key] = true
	}
	return nil
}

func (p *animationPatch) apply(o *Object) {
	// The light type can still change later in update_objects.
	o.Animation = p.applyChannels(o.Animation, lookupChannel)
}

func (p *animationPatch) applyScene(s *Scene) {
	s.Animation = p.applyChannels(s.Animation, lookupSceneChannel)
}

func (p *animationPatch) applyChannels(current map[string]Channel, lookup func(string) *channelSpec) map[string]Channel {
	anim := make(map[string]Channel, len(current))
	for path, ch := range current {
		anim[path] = Channel{Keys: slices.Clone(ch.Keys)}
	}
	for _, path := range p.Clear {
		delete(anim, path)
	}
	at := func(keys []Key, frame int) (int, bool) {
		return slices.BinarySearchFunc(keys, frame, func(k Key, f int) int { return cmp.Compare(k.Frame, f) })
	}
	for _, d := range p.Delete {
		keys := anim[d.Path].Keys
		if i, found := at(keys, d.Frame); found {
			anim[d.Path] = Channel{Keys: slices.Delete(keys, i, i+1)}
		}
	}
	for _, w := range p.Set {
		keys := anim[w.Path].Keys
		k := Key{Frame: w.Frame, Value: w.Value, Interp: w.Interp}
		if spec := lookup(w.Path); spec != nil {
			completeKey(spec, &k)
		}
		if i, found := at(keys, w.Frame); found {
			keys[i] = k
		} else {
			keys = slices.Insert(keys, i, k)
		}
		anim[w.Path] = Channel{Keys: keys}
	}
	for path, ch := range anim {
		if len(ch.Keys) == 0 {
			delete(anim, path)
		}
	}
	if len(anim) == 0 {
		return nil
	}
	return anim
}

// primitivePatch merges params by key and replaces faces whole; faces written
// null clears the assignment, left out keeps it.
type primitivePatch struct {
	Params map[string]any  `json:"params,omitempty"`
	Faces  json.RawMessage `json:"faces,omitempty" nullable:"true"`
}

type removeObjectsOp struct {
	Op        string   `json:"op"`
	ObjectIDs []string `json:"object_ids"`
}

// reparentObjectsOp runs in three steps: create_groups, then moves, then
// remove_groups. Grouping and ungrouping each touch objects, so they have to
// be one operation.
type reparentObjectsOp struct {
	Op           string   `json:"op"`
	Moves        []move   `json:"moves"`
	CreateGroups []Object `json:"create_groups,omitempty"`
	RemoveGroups []string `json:"remove_groups,omitempty"`
}

// replaceObjectsOp atomically adds replacement objects, optionally moves
// surviving children, and removes replaced objects in one objects-unit touch.
// Unlike remove_objects, it never implicitly cascades deletion to unlisted
// descendants.
type replaceObjectsOp struct {
	Op              string   `json:"op"`
	AddObjects      []Object `json:"add_objects"`
	RemoveObjectIDs []string `json:"remove_object_ids"`
	Moves           []move   `json:"moves,omitempty"`
}

// move with a transform also replaces the local transform; the caller works
// it out to keep the world position.
type move struct {
	ObjectID  string      `json:"object_id"`
	ParentID  *string     `json:"parent_id"`
	Order     int         `json:"order"`
	Transform *Transform  `json:"transform,omitempty"`
	BoneLinks *[]BoneLink `json:"bone_links,omitempty"`
}

func (m move) apply(o *Object, c *changeSet) error {
	o.ParentID, o.Order = m.ParentID, m.Order
	if m.BoneLinks != nil {
		if m.Transform == nil {
			return invalid("改挂时更新骨骼关系须同时指定局部变换")
		}
		o.BoneLinks = *m.BoneLinks
	}
	if m.Transform != nil {
		o.Transform = *m.Transform
		canonicalNumbers(o)
		c.change(placementUnit(o.ID))
	}
	return nil
}

type setEnvironmentOp struct {
	Op          string          `json:"op"`
	Environment *Environment    `json:"environment,omitempty"`
	Animation   *animationPatch `json:"animation,omitempty"`
}

type setRenderOp struct {
	Op        string          `json:"op"`
	Render    *renderPatch    `json:"render,omitempty"`
	Animation *animationPatch `json:"animation,omitempty"`
}

// setTimelineOp merges by key; markers, when written, replace the whole
// list and are stored by frame.
type setTimelineOp struct {
	Op       string        `json:"op"`
	Timeline timelinePatch `json:"timeline"`
}

type timelinePatch struct {
	FPS     *int            `json:"fps,omitempty"`
	Markers *[]Marker       `json:"markers,omitempty"`
	Range   json.RawMessage `json:"range,omitempty" nullable:"true"`
}

func decodeOp(raw json.RawMessage) (sceneOp, error) {
	var head struct {
		Op string `json:"op"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return nil, invalid("操作格式不合法")
	}
	count := func(n int, what string) error {
		if n == 0 || n > maxBatchItems {
			return invalid("%s须为 1 到 %d 项", what, maxBatchItems)
		}
		return nil
	}
	switch head.Op {
	case "add_objects":
		var op addObjectsOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		if err := validateDecodedObjects(op.Objects, "objects"); err != nil {
			return nil, err
		}
		return &op, count(len(op.Objects), "objects ")
	case "update_objects":
		var op updateObjectsOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		for j, u := range op.Updates {
			if u.MaterialSlots != nil {
				if err := writeSlots(*u.MaterialSlots, fmt.Sprintf("updates[%d].material_slots", j)); err != nil {
					return nil, err
				}
			}
			if u.Pose != nil {
				if err := checkPosePatch(u.Pose, fmt.Sprintf("updates[%d].pose", j)); err != nil {
					return nil, err
				}
			}
			if u.Animation != nil {
				if err := u.Animation.checkObject(fmt.Sprintf("updates[%d].animation", j)); err != nil {
					return nil, err
				}
			}
		}
		return &op, count(len(op.Updates), "updates ")
	case "remove_objects":
		var op removeObjectsOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		return &op, count(len(op.ObjectIDs), "object_ids ")
	case "reparent_objects":
		var op reparentObjectsOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		if err := count(len(op.Moves), "moves "); err != nil {
			return nil, err
		}
		if op.CreateGroups != nil {
			if err := count(len(op.CreateGroups), "create_groups "); err != nil {
				return nil, err
			}
		}
		if op.RemoveGroups != nil {
			if err := count(len(op.RemoveGroups), "remove_groups "); err != nil {
				return nil, err
			}
		}
		return &op, nil
	case "replace_objects":
		return decodeReplaceObjects(raw)
	case "set_environment":
		var op setEnvironmentOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		if op.Environment == nil && op.Animation == nil {
			return nil, invalid("set_environment 至少写一项：environment 或 animation")
		}
		if op.Animation != nil {
			return &op, op.Animation.checkScene("animation", unitEnvironment)
		}
		return &op, nil
	case "set_render":
		var op setRenderOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		if op.Render == nil && op.Animation == nil {
			return nil, invalid("set_render 至少写一项：render 或 animation")
		}
		if r := op.Render; r != nil && *r == (renderPatch{}) {
			return nil, invalid("render 至少写一项：mode、exposure_ev、engine、resolution、transparent_background、exposure_ev100、exposure_mode 或 exposure_compensation")
		}
		if op.Animation != nil {
			return &op, op.Animation.checkScene("animation", unitRender)
		}
		return &op, nil
	case "set_timeline":
		var op setTimelineOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		if op.Timeline.FPS == nil && op.Timeline.Markers == nil && len(op.Timeline.Range) == 0 {
			return nil, invalid("timeline 至少写一项：fps、markers 或 range")
		}
		return &op, nil
	case "commit_model":
		return decodeCommitModel(raw)
	case "derive_model":
		var op deriveModelOp
		return &op, decodeInput(raw, &op)
	case "set_instance_model":
		var op setInstanceModelOp
		if err := decodeInput(raw, &op); err != nil {
			return nil, err
		}
		if op.MaterialSlots != nil {
			if err := writeSlots(*op.MaterialSlots, "material_slots"); err != nil {
				return nil, err
			}
		}
		return &op, op.checkScope()
	}
	return nil, invalid("场景不支持操作 %q", head.Op)
}

func validateDecodedObjects(objects []Object, field string) error {
	for j := range objects {
		if err := writeSlots(objects[j].MaterialSlots, fmt.Sprintf("%s[%d].material_slots", field, j)); err != nil {
			return err
		}
		if o := objects[j]; o.Pose != nil && o.Kind != KindModelInstance {
			return invalidAt(fmt.Sprintf("%s[%d].pose", field, j), "只有模型实例能有姿态")
		}
		if err := validatePose(objects[j].Pose, fmt.Sprintf("%s[%d].pose", field, j)); err != nil {
			return err
		}
		for path := range objects[j].Animation {
			if lookupChannel(path) == nil {
				return invalidAt(fmt.Sprintf("%s[%d].animation", field, j), "%s 不能打关键帧", path)
			}
		}
	}
	return nil
}

func decodeReplaceObjects(raw json.RawMessage) (*replaceObjectsOp, error) {
	var op replaceObjectsOp
	if err := decodeInput(raw, &op); err != nil {
		return nil, err
	}
	if len(op.AddObjects) == 0 || len(op.AddObjects) > maxBatchItems {
		return nil, invalid("add_objects 须为 1 到 %d 项", maxBatchItems)
	}
	if len(op.RemoveObjectIDs) == 0 || len(op.RemoveObjectIDs) > maxBatchItems {
		return nil, invalid("remove_object_ids 须为 1 到 %d 项", maxBatchItems)
	}
	if len(op.Moves) > maxBatchItems {
		return nil, invalid("moves 须为 0 到 %d 项", maxBatchItems)
	}
	if err := validateDecodedObjects(op.AddObjects, "add_objects"); err != nil {
		return nil, err
	}
	return &op, nil
}

func decodeCommitModel(raw json.RawMessage) (*commitModelOp, error) {
	var op commitModelOp
	if err := decodeInput(raw, &op); err != nil {
		return nil, err
	}
	g, err := decodeCommitModelGenerator(op.RawGenerator)
	if err != nil {
		return nil, err
	}
	op.Generator = g
	return &op, nil
}

func decodeCommitModelGenerator(raw json.RawMessage) (Generator, error) {
	var head struct {
		Language string `json:"language"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return Generator{}, invalidAt("generator", "字段 generator 的类型不对")
	}
	switch head.Language {
	case "three-module":
		var g Generator
		if err := decodeInput(raw, &g); err != nil {
			return Generator{}, prefixFieldError(err, "generator")
		}
		return g, nil
	case languageMerged:
		var merged struct {
			Language string `json:"language"`
			Mount    string `json:"mount"`
		}
		if err := decodeInput(raw, &merged); err != nil {
			return Generator{}, prefixFieldError(err, "generator")
		}
		return Generator{Language: merged.Language, Mount: merged.Mount}, nil
	default:
		return Generator{}, invalidAt("generator.language", "generator.language 须为 three-module 或 merged")
	}
}

func prefixFieldError(err error, prefix string) error {
	var field *creativeops.FieldError
	if errors.As(err, &field) {
		if field.Path == "" {
			field.Path = prefix
		} else {
			field.Path = prefix + "." + field.Path
		}
	}
	return err
}

func decodeOps(raws []json.RawMessage) ([]sceneOp, error) {
	ops := make([]sceneOp, 0, len(raws))
	commits := 0
	for i, raw := range raws {
		op, err := decodeOp(raw)
		if err != nil {
			// Field errors of an operation name a path inside it.
			var field *creativeops.FieldError
			if errors.As(err, &field) {
				field.Op = i
			}
			return nil, err
		}
		switch op.(type) {
		case *commitModelOp, *deriveModelOp:
			commits++
		}
		ops = append(ops, op)
	}
	if commits > maxCommitsPerBatch {
		return nil, invalid("一次最多提交 %d 个 commit_model 与 derive_model", maxCommitsPerBatch)
	}
	return ops, nil
}

func indexObjects(objects []Object) map[string]int {
	out := make(map[string]int, len(objects))
	for i, o := range objects {
		out[o.ID] = i
	}
	return out
}

// changeSet collects Changes; both lists come out sorted so receipts are
// stable.
type changeSet struct {
	changed map[string]bool
	removed map[string]bool
	// focus lists the cameras whose focus_object_id the batch wrote; Apply
	// checks their targets against the scene after the whole batch.
	focus map[string]bool
	// markers records writes that need their camera bindings checked.
	markers     bool
	markersOp   int
	markerIndex map[string]int
}

func newChangeSet() *changeSet {
	return &changeSet{changed: map[string]bool{}, removed: map[string]bool{}, focus: map[string]bool{}}
}

func (c *changeSet) change(units ...string) {
	for _, u := range units {
		c.changed[u] = true
	}
}

// recordAnimatedFocus tracks cameras whose focus keys were written.
func (c *changeSet) recordAnimatedFocus(objectID string, paths []string) {
	if slices.Contains(paths, "camera.focus_object_id") {
		c.focus[objectID] = true
	}
}

func (c *changeSet) remove(units ...string) {
	for _, u := range units {
		c.removed[u] = true
	}
}

func (c *changeSet) result() creativedocument.Changes {
	sorted := func(set map[string]bool) []string {
		out := make([]string, 0, len(set))
		for u := range set {
			out = append(out, u)
		}
		sort.Strings(out)
		return out
	}
	return creativedocument.Changes{Changed: sorted(c.changed), Removed: sorted(c.removed)}
}

func (op *addObjectsOp) touched(Scene, map[string]int) ([]string, error) {
	return []string{unitObjects}, nil
}

func (op *addObjectsOp) apply(env *opEnv, s *Scene, c *changeSet) error {
	for _, o := range op.Objects {
		if err := addOneObject(env, s, c, o); err != nil {
			return err
		}
	}
	return nil
}

func addOneObject(env *opEnv, s *Scene, c *changeSet, o Object) error {
	if o.Kind == KindModelInstance && o.Model != nil {
		if err := env.resolve(o.Model); err != nil {
			return err
		}
	}
	if o.Primitive != nil {
		b, err := lookupBuiltin(o.Primitive.Builtin)
		if err != nil {
			return invalid("物件 %s：%v", o.ID, err)
		}
		params, err := b.mergeParams(b.defaults(), o.Primitive.Params)
		if err != nil {
			return invalid("物件 %s：%v", o.ID, err)
		}
		if err := checkFaces(o.Primitive.Faces, builtinSlots, true); err != nil {
			return invalid("物件 %s：%v", o.ID, err)
		}
		o.Primitive = &Primitive{Builtin: b.Builtin, Params: params, Faces: o.Primitive.Faces}
	}
	if o.Light != nil {
		if err := completeLight(o.Light); err != nil {
			return invalid("物件 %s：%v", o.ID, err)
		}
	}
	if o.Camera != nil {
		if o.Camera.FocusObjectID != nil {
			c.focus[o.ID] = true
		}
		completeCamera(o.Camera, ExposureAmbient)
	}
	if o.Volume != nil {
		completeVolume(o.Volume)
	}
	if o.Pose != nil {
		o.Pose = normalizePose(o.Pose)
	}
	canonicalNumbers(&o)
	completeAnimation(&o)
	c.recordAnimatedFocus(o.ID, slices.Collect(maps.Keys(o.Animation)))
	s.Objects = append(s.Objects, o)
	c.change(unitObjects, placementUnit(o.ID), contentUnit(o.ID))
	return nil
}

// placement and content say which units u writes; a channel is in the unit
// of the base field it keys.
func (u objectUpdate) placement() bool {
	return u.Name != nil || u.Transform != nil || u.Visible != nil || u.Locked != nil || u.Tracking != nil || u.BoneLinks != nil || u.keys(false)
}

func (u objectUpdate) content() bool {
	return u.Primitive != nil || u.MaterialSlots != nil || u.Pose != nil || u.Light != nil || u.Camera != nil || u.Volume != nil || u.keys(true)
}

func (u objectUpdate) keys(content bool) bool {
	if u.Animation == nil {
		return false
	}
	return slices.ContainsFunc(u.Animation.paths(), func(p string) bool {
		spec := lookupChannel(p)
		return spec != nil && spec.content == content
	})
}

func (u objectUpdate) units() []string {
	var out []string
	if u.placement() {
		out = append(out, placementUnit(u.ObjectID))
	}
	if u.content() {
		out = append(out, contentUnit(u.ObjectID))
	}
	return out
}

func (op *updateObjectsOp) touched(_ Scene, byID map[string]int) ([]string, error) {
	seen := make(map[string]bool, len(op.Updates))
	var out []string
	for _, u := range op.Updates {
		if _, ok := byID[u.ObjectID]; !ok {
			return nil, invalid("物件 %s 不存在", u.ObjectID)
		}
		if seen[u.ObjectID] {
			return nil, invalid("物件 %s 在 updates 中出现了两次", u.ObjectID)
		}
		seen[u.ObjectID] = true
		units := u.units()
		if len(units) == 0 {
			return nil, invalid("物件 %s 的更新没有任何字段", u.ObjectID)
		}
		out = append(out, units...)
	}
	return out, nil
}

func (op *updateObjectsOp) apply(_ *opEnv, s *Scene, c *changeSet) error {
	byID := indexObjects(s.Objects)
	// Retained intensities use the old area at the world scale before the
	// update and the new area at the scale after. Merge lights once all
	// transforms in the batch are written.
	var before []Object
	var lights []objectUpdate
	for _, u := range op.Updates {
		if o := s.Objects[byID[u.ObjectID]]; u.Light != nil && o.Light != nil && convertsArea(*o.Light, *u.Light) {
			before = slices.Clone(s.Objects)
			break
		}
	}
	for _, u := range op.Updates {
		o := &s.Objects[byID[u.ObjectID]]
		if u.Name != nil {
			o.Name = *u.Name
		}
		if u.Transform != nil {
			o.Transform = *u.Transform
		}
		if u.Visible != nil {
			o.Visible = *u.Visible
		}
		if u.Tracking != nil {
			o.Tracking = u.Tracking
			if u.Tracking.empty() {
				if err := u.Tracking.check(o, nil); err != nil {
					return err
				}
				o.Tracking = nil
			}
		}
		if u.BoneLinks != nil {
			o.BoneLinks = *u.BoneLinks
		}
		if u.Locked != nil {
			o.Locked = *u.Locked
		}
		if u.Primitive != nil {
			if o.Primitive == nil {
				return invalid("物件 %s 不是基础体", o.ID)
			}
			b, err := lookupBuiltin(o.Primitive.Builtin)
			if err != nil {
				return invalid("物件 %s：%v", o.ID, err)
			}
			params, err := b.mergeParams(o.Primitive.Params, u.Primitive.Params)
			if err != nil {
				return invalid("物件 %s：%v", o.ID, err)
			}
			faces, err := nextPrimitiveFaces(b, o.Primitive, params, u.Primitive.Faces)
			if err != nil {
				return invalid("物件 %s：%v", o.ID, err)
			}
			o.Primitive = &Primitive{Builtin: b.Builtin, Params: params, Faces: faces}
		}
		if u.MaterialSlots != nil {
			o.MaterialSlots = *u.MaterialSlots
		}
		if u.Pose != nil {
			if o.Kind != KindModelInstance {
				return invalid("物件 %s 不是模型实例，不能有姿态", o.ID)
			}
			o.Pose = mergePose(o.Pose, u.Pose)
		}
		if u.Light != nil {
			if o.Light == nil {
				return invalid("物件 %s 不是灯光", o.ID)
			}
			lights = append(lights, u)
		}
		if u.Camera != nil {
			if o.Camera == nil {
				return invalid("物件 %s 不是摄像机", o.ID)
			}
			if u.Camera.FocusObjectID != nil {
				c.focus[o.ID] = true
			}
			cam := mergeCamera(*o.Camera, *u.Camera)
			o.Camera = &cam
		}
		if u.Volume != nil {
			if o.Volume == nil {
				return invalid("物件 %s 不是体积物件", o.ID)
			}
			v := mergeVolume(*o.Volume, *u.Volume)
			o.Volume = &v
		}
		if u.Animation != nil {
			u.Animation.apply(o)
			c.recordAnimatedFocus(o.ID, u.Animation.paths())
		}
		canonicalNumbers(o)
		c.change(u.units()...)
	}
	for _, u := range lights {
		o := &s.Objects[byID[u.ObjectID]]
		prev := *o.Light
		b, a := 1.0, 1.0
		if convertsArea(prev, *u.Light) {
			b, a = worldAreaScale(before, o.ID), worldAreaScale(s.Objects, o.ID)
		}
		l, err := mergeLight(prev, *u.Light, b, a)
		if err != nil {
			return invalid("物件 %s：%v", o.ID, err)
		}
		o.Light = &l
		const intensityPath = "light.intensity"
		track, ok := o.Animation[intensityPath]
		if l.Type == prev.Type || !ok || (u.Animation != nil && slices.Contains(u.Animation.paths(), intensityPath)) {
			continue
		}
		for i := range track.Keys {
			k := &track.Keys[i]
			var value *float64
			if err := json.Unmarshal(k.Value, &value); err != nil || value == nil {
				return invalid("物件 %s：通道 %s 第 %d 帧的强度须为数值", o.ID, intensityPath, k.Frame)
			}
			raw, err := json.Marshal(convertLightIntensity(prev, l, b, a, *value))
			if err != nil {
				return invalid("物件 %s：通道 %s 第 %d 帧换算后的强度须为有限数", o.ID, intensityPath, k.Frame)
			}
			k.Value = raw
		}
	}
	return nil
}

// subtree is ids plus every descendant in s, in snapshot order.
func subtree(s Scene, ids map[string]bool) map[string]bool {
	children := make(map[string][]string, len(s.Objects))
	for _, o := range s.Objects {
		if o.ParentID != nil {
			children[*o.ParentID] = append(children[*o.ParentID], o.ID)
		}
	}
	out := make(map[string]bool, len(ids))
	var walk func(id string)
	walk = func(id string) {
		if out[id] {
			return
		}
		out[id] = true
		for _, child := range children[id] {
			walk(child)
		}
	}
	for id := range ids {
		walk(id)
	}
	return out
}

// removed is the listed objects plus their descendants; listing an object
// whose ancestor is also listed is fine, listing it twice is not.
func (op *removeObjectsOp) removed(s Scene, byID map[string]int) (map[string]bool, error) {
	listed := make(map[string]bool, len(op.ObjectIDs))
	for _, id := range op.ObjectIDs {
		if _, ok := byID[id]; !ok {
			return nil, invalid("物件 %s 不存在", id)
		}
		if listed[id] {
			return nil, invalid("物件 %s 在 object_ids 中出现了两次", id)
		}
		listed[id] = true
	}
	return subtree(s, listed), nil
}

func (op *removeObjectsOp) touched(s Scene, byID map[string]int) ([]string, error) {
	gone, err := op.removed(s, byID)
	if err != nil {
		return nil, err
	}
	out := []string{unitObjects}
	for _, o := range s.Objects {
		if gone[o.ID] {
			out = append(out, placementUnit(o.ID), contentUnit(o.ID))
		}
	}
	return out, nil
}

func (op *removeObjectsOp) apply(_ *opEnv, s *Scene, c *changeSet) error {
	gone, err := op.removed(*s, indexObjects(s.Objects))
	if err != nil {
		return err
	}
	kept := s.Objects[:0:0]
	for _, o := range s.Objects {
		if gone[o.ID] {
			c.remove(placementUnit(o.ID), contentUnit(o.ID))
			continue
		}
		kept = append(kept, o)
	}
	s.Objects = kept
	c.change(unitObjects)
	return nil
}

// touched is objects, the placement of every move that carries a transform,
// and both units of every removed group. Created groups are new units, as in
// add_objects.
func (op *reparentObjectsOp) touched(s Scene, byID map[string]int) ([]string, error) {
	seen := make(map[string]bool, len(op.CreateGroups)+len(op.Moves)+len(op.RemoveGroups))
	once := func(id string) error {
		if seen[id] {
			return invalid("物件 %s 在 reparent_objects 中出现了两次", id)
		}
		seen[id] = true
		return nil
	}
	created := make(map[string]bool, len(op.CreateGroups))
	for _, g := range op.CreateGroups {
		if g.Kind != KindGroup {
			return nil, invalid("create_groups 里的物件 %s 不是分组", g.ID)
		}
		if err := once(g.ID); err != nil {
			return nil, err
		}
		created[g.ID] = true
	}
	out := []string{unitObjects}
	for _, m := range op.Moves {
		if _, ok := byID[m.ObjectID]; !ok {
			return nil, invalid("物件 %s 不存在", m.ObjectID)
		}
		if m.ParentID != nil && !created[*m.ParentID] {
			if _, ok := byID[*m.ParentID]; !ok {
				return nil, invalid("父物件 %s 不存在", *m.ParentID)
			}
		}
		if err := once(m.ObjectID); err != nil {
			return nil, err
		}
		if m.Transform != nil {
			out = append(out, placementUnit(m.ObjectID))
		}
	}
	for _, id := range op.RemoveGroups {
		i, ok := byID[id]
		if !ok {
			return nil, invalid("分组 %s 不存在", id)
		}
		if s.Objects[i].Kind != KindGroup {
			return nil, invalid("remove_groups 里的物件 %s 不是分组", id)
		}
		if err := once(id); err != nil {
			return nil, err
		}
		out = append(out, placementUnit(id), contentUnit(id))
	}
	return out, nil
}

// apply creates, moves, then removes; Validate then rejects a missing parent,
// a cycle or a clashing order.
func (op *reparentObjectsOp) apply(_ *opEnv, s *Scene, c *changeSet) error {
	for _, g := range op.CreateGroups {
		canonicalNumbers(&g)
		completeAnimation(&g)
		c.recordAnimatedFocus(g.ID, slices.Collect(maps.Keys(g.Animation)))
		s.Objects = append(s.Objects, g)
		c.change(placementUnit(g.ID), contentUnit(g.ID))
	}
	byID := indexObjects(s.Objects)
	for _, m := range op.Moves {
		if err := m.apply(&s.Objects[byID[m.ObjectID]], c); err != nil {
			return err
		}
	}
	if len(op.RemoveGroups) > 0 {
		gone := make(map[string]bool, len(op.RemoveGroups))
		for _, id := range op.RemoveGroups {
			gone[id] = true
		}
		// A child that is itself removed does not count: ungrouping nested
		// groups removes both.
		kept := s.Objects[:0:0]
		for _, o := range s.Objects {
			if o.ParentID != nil && gone[*o.ParentID] && !gone[o.ID] {
				return invalid("分组 %s 仍有子物件 %s，不能删除", *o.ParentID, o.ID)
			}
			if gone[o.ID] {
				c.remove(placementUnit(o.ID), contentUnit(o.ID))
				continue
			}
			kept = append(kept, o)
		}
		s.Objects = kept
	}
	c.change(unitObjects)
	return nil
}

func (op *replaceObjectsOp) validateIDs(byID map[string]int) error {
	seen := make(map[string]bool, len(op.AddObjects)+len(op.RemoveObjectIDs)+len(op.Moves))
	once := func(id string) error {
		if seen[id] {
			return invalid("物件 %s 在 replace_objects 中出现了两次", id)
		}
		seen[id] = true
		return nil
	}
	added := make(map[string]bool, len(op.AddObjects))
	for _, o := range op.AddObjects {
		if _, exists := byID[o.ID]; exists {
			return invalid("物件 %s 已存在，replace_objects 不能复用批前存量 ID", o.ID)
		}
		if err := once(o.ID); err != nil {
			return err
		}
		added[o.ID] = true
	}
	for _, m := range op.Moves {
		if _, ok := byID[m.ObjectID]; !ok {
			return invalid("物件 %s 不存在", m.ObjectID)
		}
		if m.ParentID != nil && !added[*m.ParentID] {
			if _, ok := byID[*m.ParentID]; !ok {
				return invalid("父物件 %s 不存在", *m.ParentID)
			}
		}
		if err := once(m.ObjectID); err != nil {
			return err
		}
	}
	for _, id := range op.RemoveObjectIDs {
		if _, ok := byID[id]; !ok {
			return invalid("物件 %s 不存在", id)
		}
		if err := once(id); err != nil {
			return err
		}
	}
	return nil
}

func (op *replaceObjectsOp) touched(_ Scene, byID map[string]int) ([]string, error) {
	if err := op.validateIDs(byID); err != nil {
		return nil, err
	}
	out := []string{unitObjects}
	for _, m := range op.Moves {
		if m.Transform != nil {
			out = append(out, placementUnit(m.ObjectID))
		}
	}
	for _, id := range op.RemoveObjectIDs {
		out = append(out, placementUnit(id), contentUnit(id))
	}
	return out, nil
}

func (op *replaceObjectsOp) apply(env *opEnv, s *Scene, c *changeSet) error {
	if err := op.validateIDs(indexObjects(s.Objects)); err != nil {
		return err
	}
	for _, o := range op.AddObjects {
		if err := addOneObject(env, s, c, o); err != nil {
			return err
		}
	}
	byID := indexObjects(s.Objects)
	for _, m := range op.Moves {
		if err := m.apply(&s.Objects[byID[m.ObjectID]], c); err != nil {
			return err
		}
	}
	gone := make(map[string]bool, len(op.RemoveObjectIDs))
	for _, id := range op.RemoveObjectIDs {
		gone[id] = true
	}
	kept := s.Objects[:0:0]
	for _, o := range s.Objects {
		if o.ParentID != nil && gone[*o.ParentID] && !gone[o.ID] {
			return invalidAt("remove_object_ids", "物件 %s 的父物件 %s 将被移除，须在 moves 中改挂", o.ID, *o.ParentID)
		}
		if gone[o.ID] {
			c.remove(placementUnit(o.ID), contentUnit(o.ID))
			continue
		}
		kept = append(kept, o)
	}
	s.Objects = kept
	c.change(unitObjects)
	return nil
}

func (op *setEnvironmentOp) touched(Scene, map[string]int) ([]string, error) {
	return []string{unitEnvironment}, nil
}

// apply replaces the environment whole; a physical sky is stored complete.
func (op *setEnvironmentOp) apply(_ *opEnv, s *Scene, c *changeSet) error {
	if op.Environment != nil {
		env := *op.Environment
		if err := completeSky(&env.Sky); err != nil {
			return err
		}
		if err := validateEnvironment(env); err != nil {
			return err
		}
		if err := checkHDRISelection(env.Sky); err != nil {
			return err
		}
		s.Environment = env
	}
	if op.Animation != nil {
		op.Animation.applyScene(s)
	}
	c.change(unitEnvironment)
	return nil
}

func (op *setRenderOp) touched(Scene, map[string]int) ([]string, error) {
	return []string{unitRender}, nil
}

func (op *setRenderOp) apply(_ *opEnv, s *Scene, c *changeSet) error {
	if op.Render != nil {
		op.Render.apply(&s.Render)
	}
	if op.Animation != nil {
		op.Animation.applyScene(s)
	}
	c.change(unitRender)
	return nil
}

// apply merges by key: writing only the mode keeps the exposure.
func (p *renderPatch) apply(r *Render) {
	if p.Mode != nil {
		r.Mode = *p.Mode
	}
	if p.ExposureEV != nil {
		r.ExposureEV = *p.ExposureEV
	}
	if p.Engine != nil {
		r.Engine = *p.Engine
	}
	if p.Resolution != nil {
		r.Resolution = *p.Resolution
	}
	if p.TransparentBackground != nil {
		r.TransparentBackground = *p.TransparentBackground
	}
	if p.ExposureEV100 != nil {
		r.ExposureEV100 = *p.ExposureEV100
	}
	if p.ExposureMode != nil {
		r.ExposureMode = *p.ExposureMode
	}
	if p.ExposureCompensation != nil {
		r.ExposureCompensation = *p.ExposureCompensation
	}
}

func (op *setTimelineOp) touched(Scene, map[string]int) ([]string, error) {
	return []string{unitTimeline}, nil
}

func (op *setTimelineOp) apply(_ *opEnv, s *Scene, c *changeSet) error {
	t := *s.Timeline
	if op.Timeline.FPS != nil {
		t.FPS = *op.Timeline.FPS
	}
	if op.Timeline.Markers != nil {
		t.Markers = slices.Clone(*op.Timeline.Markers)
		c.markerIndex = make(map[string]int, len(t.Markers))
		for i, m := range t.Markers {
			if _, seen := c.markerIndex[m.ID]; !seen {
				c.markerIndex[m.ID] = i
			}
		}
		slices.SortStableFunc(t.Markers, func(a, b Marker) int { return a.Frame - b.Frame })
		c.markers = true
	}
	if raw := op.Timeline.Range; len(raw) > 0 {
		t.Range = nil
		if !bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
			var r FrameRange
			if err := decodeInput(raw, &r); err != nil {
				var field *creativeops.FieldError
				if errors.As(err, &field) && field.Path != "" {
					return invalidAt("timeline.range."+field.Path, "播放区间：%s", field.PublicMessage())
				}
				return invalidAt("timeline.range", "播放区间须提供整数 start 和 end")
			}
			if err := validateFrameRange(&r); err != nil {
				return err
			}
			t.Range = &r
		}
	}
	s.Timeline = &t
	c.change(unitTimeline)
	return nil
}
