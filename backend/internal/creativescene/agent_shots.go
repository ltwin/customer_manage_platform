package creativescene

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
)

type addShotOp struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Frame          *int   `json:"frame"`
	CameraObjectID string `json:"camera_object_id"`
}

type updateShotOp struct {
	ID             string  `json:"id"`
	Name           *string `json:"name"`
	Frame          *int    `json:"frame"`
	CameraObjectID *string `json:"camera_object_id"`
}

type removeShotOp struct {
	ID string `json:"id"`
}

var shotOps = []string{"add_shot", "update_shot", "remove_shot"}

// expandShots turns the assistant's pure-bookmark shot operations or frame-keyed
// writes into scene commands, against s before the batch. It returns the ids of
// the shots added.
func expandShots(ops []json.RawMessage, s, shown Scene, frame *int, preserveFrames []int) ([]json.RawMessage, []string, error) {
	structural := false
	byID := indexObjects(s.Objects)
	for i, raw := range ops {
		var head struct {
			Op        string            `json:"op"`
			Animation json.RawMessage   `json:"animation"`
			Objects   []json.RawMessage `json:"objects"`
			Updates   []json.RawMessage `json:"updates"`
			Moves     []struct {
				ObjectID string `json:"object_id"`
			} `json:"moves"`
		}
		if json.Unmarshal(raw, &head) != nil {
			continue // the scene command reports the shape
		}
		structural = structural || slices.Contains(shotOps, head.Op)
		// Keys are in the parent's space: under another parent every frame's
		// world position would jump.
		for _, m := range head.Moves {
			if j, ok := byID[m.ObjectID]; ok && slices.ContainsFunc(slices.Collect(maps.Keys(s.Objects[j].Animation)), func(p string) bool { return strings.HasPrefix(p, "transform.") }) {
				return nil, nil, invalid("物件 %s 的位置、旋转或缩放有关键帧，改挂会让各帧里的位置跳变：先清除它的变换动画再改挂", m.ObjectID)
			}
		}
		patches := []json.RawMessage{head.Animation}
		for _, item := range slices.Concat(head.Objects, head.Updates) {
			var fields map[string]json.RawMessage
			if json.Unmarshal(item, &fields) != nil {
				continue
			}
			for name, value := range fields {
				if strings.EqualFold(name, "animation") {
					patches = append(patches, value)
				}
				if strings.EqualFold(name, "only_in_shot") {
					return nil, nil, invalid("第 %d 个操作：only_in_shot 已移除；请先不带 frame 添加物件，再用 edit_scene(frame=...) 或 animation 写 visible 关键帧", i+1)
				}
			}
		}
		for _, raw := range patches {
			if raw == nil {
				continue
			}
			if frame != nil {
				return nil, nil, invalid("第 %d 个操作：带 frame 写入时不能同时携带 animation，请二选一", i+1)
			}
			if head.Op == "add_objects" {
				return nil, nil, invalid("第 %d 个操作：新增物件后，用 update_objects 的 animation 或带 frame 写关键帧", i+1)
			}
			for name := range jsonFields(raw) {
				if strings.EqualFold(name, "marker_id") {
					return nil, nil, invalid("第 %d 个操作：animation.marker_id 已移除", i+1)
				}
			}
		}
	}
	if frame != nil {
		out, err := expandAtFrame(ops, s, shown, *frame, preserveFrames)
		return out, nil, err
	}
	if err := refuseKeyedBaseWrites(ops, s); err != nil {
		return nil, nil, err
	}
	if structural {
		return expandShotList(ops, s)
	}
	return ops, nil, nil
}

// shotListWork tracks pure bookmark mutations on scene.timeline.markers with
// zero side effects on any animation channel.
type shotListWork struct {
	markers []Marker
}

func (w *shotListWork) marker(id string) (int, error) {
	if id == "" {
		return 0, invalid("缺少分镜 id")
	}
	i := slices.IndexFunc(w.markers, func(m Marker) bool { return m.ID == id })
	if i < 0 {
		return 0, invalid("分镜 %s 不存在", id)
	}
	return i, nil
}

func setKey(keys []Key, k Key) []Key {
	i, found := keyIndex(keys, k.Frame)
	if found {
		keys[i] = k
		return keys
	}
	return slices.Insert(keys, i, k)
}

func keyIndex(keys []Key, frame int) (int, bool) {
	return slices.BinarySearchFunc(keys, frame, func(x Key, f int) int { return x.Frame - f })
}

func (w *shotListWork) addShot(op addShotOp) (string, error) {
	if op.ID == "" {
		op.ID = newMarkerID()
	}
	if slices.ContainsFunc(w.markers, func(m Marker) bool { return m.ID == op.ID }) {
		return "", invalid("分镜 %s 已经存在", op.ID)
	}
	if op.Frame == nil {
		return "", invalid("add_shot 必须填写 frame（0…%d）", maxFrame)
	}
	if *op.Frame < 0 || *op.Frame > maxFrame {
		return "", invalid("add_shot 的 frame 须在 0…%d 之间", maxFrame)
	}
	if op.CameraObjectID == "" {
		return "", invalid("add_shot 必须绑定有效的 camera_object_id")
	}
	w.markers = append(w.markers, Marker{ID: op.ID, Name: op.Name, Frame: *op.Frame, CameraObjectID: op.CameraObjectID})
	return op.ID, nil
}

func (w *shotListWork) updateShot(op updateShotOp) error {
	i, err := w.marker(op.ID)
	if err != nil {
		return err
	}
	m := &w.markers[i]
	if op.Name != nil {
		m.Name = *op.Name
	}
	if op.CameraObjectID != nil {
		if *op.CameraObjectID == "" {
			return invalid("update_shot 的 camera_object_id 不能为空，须绑定有效摄像机")
		}
		m.CameraObjectID = *op.CameraObjectID
	}
	if op.Frame != nil {
		if *op.Frame < 0 || *op.Frame > maxFrame {
			return invalid("update_shot 的 frame 须在 0…%d 之间", maxFrame)
		}
		m.Frame = *op.Frame
	}
	return nil
}

func (w *shotListWork) removeShot(op removeShotOp) error {
	i, err := w.marker(op.ID)
	if err != nil {
		return err
	}
	w.markers = slices.Delete(w.markers, i, i+1)
	return nil
}

// expandShotList runs pure-bookmark shot operations in order and emits a single
// set_timeline without touching any animation channel.
func expandShotList(ops []json.RawMessage, s Scene) ([]json.RawMessage, []string, error) {
	w := &shotListWork{markers: slices.Clone(s.Timeline.Markers)}
	var added []string
	out := make([]json.RawMessage, 0, len(ops)+1)
	timelineAt := -1
	for i, raw := range ops {
		var head struct {
			Op string `json:"op"`
		}
		_ = json.Unmarshal(raw, &head)
		var err error
		switch head.Op {
		case "add_shot":
			var op addShotOp
			if err = decodeShotOp(raw, &op, i); err == nil {
				var id string
				id, err = w.addShot(op)
				added = append(added, id)
			}
		case "update_shot":
			var op updateShotOp
			if err = decodeShotOp(raw, &op, i); err == nil {
				err = w.updateShot(op)
			}
		case "remove_shot":
			var op removeShotOp
			if err = decodeShotOp(raw, &op, i); err == nil {
				err = w.removeShot(op)
			}
		default:
			out = append(out, raw)
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		if timelineAt < 0 {
			timelineAt = len(out)
			out = append(out, nil)
		}
	}
	slices.SortStableFunc(w.markers, func(a, b Marker) int { return a.Frame - b.Frame })
	timeline, err := json.Marshal(map[string]any{"op": "set_timeline", "timeline": map[string]any{"markers": w.markers}})
	if err != nil {
		return nil, nil, err
	}
	out[timelineAt] = timeline
	return out, added, nil
}

func decodeShotOp(raw json.RawMessage, op any, i int) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return invalid("第 %d 个操作格式不合法", i+1)
	}
	for k := range fields {
		if strings.EqualFold(k, "copy_from") {
			return invalid("第 %d 个操作：add_shot 已移除 copy_from，请直接传 frame 和 camera_object_id 创建分镜", i+1)
		}
	}
	delete(fields, "op")
	rest, _ := json.Marshal(fields)
	dec := json.NewDecoder(bytes.NewReader(rest))
	dec.DisallowUnknownFields()
	if err := dec.Decode(op); err != nil {
		return invalid("第 %d 个操作：%v", i+1, err)
	}
	return nil
}

// expandAtFrame rewrites keyable fields into animation patches at targetFrame,
// optionally anchoring preserveFrames without reading or touching timeline.markers.
func expandAtFrame(ops []json.RawMessage, s, shown Scene, targetFrame int, preserveFrames []int) ([]json.RawMessage, error) {
	byID := indexObjects(s.Objects)
	out := make([]json.RawMessage, 0, len(ops))
	for _, raw := range ops {
		fields := jsonFields(raw)
		var kind string
		_ = json.Unmarshal(fields["op"], &kind)
		switch kind {
		case "update_objects":
			var items []map[string]json.RawMessage
			if json.Unmarshal(fields["updates"], &items) != nil || len(items) == 0 || len(items) > maxObjects {
				return nil, invalid("update_objects 的 updates 须为非空对象列表，最多 %d 项", maxObjects)
			}
			if len(fields) != 2 {
				return nil, invalid("update_objects 只接受 op 和 updates")
			}
			kept := items[:0]
			seen := make(map[string]bool, len(items))
			for _, item := range items {
				var id string
				if json.Unmarshal(item["object_id"], &id) != nil || id == "" {
					return nil, invalid("update_objects 的条目须有 object_id")
				}
				i, ok := byID[id]
				if !ok {
					return nil, invalid("物件 %s 不存在", id)
				}
				if seen[id] {
					return nil, invalid("物件 %s 在 updates 中出现了两次", id)
				}
				seen[id] = true
				patch, err := keyObjectAtFrame(item, s.Objects[i], shown.Objects[i], targetFrame, preserveFrames)
				if err != nil {
					return nil, err
				}
				if len(patch.Set) > 0 {
					kept = append(kept, map[string]json.RawMessage{"object_id": item["object_id"], "animation": mustJSON(patch)})
				}
			}
			if len(kept) > 0 {
				fields["updates"] = mustJSON(kept)
				out = append(out, mustJSON(fields))
			}
		case "set_environment", "set_render":
			unit := strings.TrimPrefix(kind, "set_")
			if len(fields) != 2 || fields[unit] == nil {
				return nil, invalid("%s 须填写 %s", kind, unit)
			}
			patch, err := keySettingsAtFrame(fields[unit], s, shown, unit, targetFrame, preserveFrames)
			if err != nil {
				return nil, err
			}
			if len(patch.Set) > 0 {
				out = append(out, mustJSON(map[string]any{"op": kind, "animation": patch}))
			}
		default:
			return nil, invalid("%s 不能随 frame 写入关键帧，请不带 frame 单独提交", kind)
		}
	}
	return out, nil
}

func globalFrameField(path string) error {
	return invalid("%s 是全局字段，不能随 frame 写入关键帧，请不带 frame 单独提交", path)
}

// collectFrameFields records channel writes while checking all supplied global
// fields against the stored values. Missing fields in a frame-scoped edit stay put.
func collectFrameFields(input, stored map[string]json.RawMessage, prefix string, lookup func(string) *channelSpec, written map[string]json.RawMessage) error {
	// Report a changed discriminator before fields specific to the new kind.
	discriminator := ""
	switch prefix {
	case "environment.sky.":
		discriminator = "kind"
	case "light.":
		discriminator = "type"
	}
	if value, ok := input[discriminator]; discriminator != "" && ok && !jsonEqual(value, stored[discriminator]) {
		return globalFrameField(prefix + discriminator)
	}
	for _, name := range slices.Sorted(maps.Keys(input)) {
		path := prefix + name
		if strings.Contains(name, ".") {
			return invalid("%s 字段名不合法", path)
		}
		value, before := input[name], stored[name]
		if lookup(path) != nil {
			if bytes.Equal(value, []byte("null")) {
				return invalid("%s 不能为 null", path)
			}
			written[path] = value
			continue
		}
		switch path {
		case "camera", "light", "volume", "environment.sky", "environment.ambient", "environment.fog", "environment.sky.night", "environment.sky.aerial_perspective":
			fields, base := jsonFields(value), jsonFields(before)
			if fields != nil && base != nil {
				if err := collectFrameFields(fields, base, path+".", lookup, written); err != nil {
					return err
				}
				continue
			}
		}
		if !jsonEqual(value, before) {
			return globalFrameField(path)
		}
	}
	return nil
}

func jsonFields(raw json.RawMessage) map[string]json.RawMessage {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return nil
	}
	return fields
}

func keyObjectAtFrame(item map[string]json.RawMessage, stored, shown Object, targetFrame int, preserveFrames []int) (animationPatch, error) {
	var patch animationPatch
	written := make(map[string]json.RawMessage)
	fields := maps.Clone(item)
	delete(fields, "object_id")
	// The assistant can supply just one transform component. prepareAgentObjects
	// has already checked its shape and resolved yaw, and look_at is now rotation.
	for name, value := range jsonFields(fields["transform"]) {
		written["transform."+name] = value
	}
	delete(fields, "transform")

	if raw, ok := fields["pose"]; ok {
		var pose posePatch
		if err := decodeInput(raw, &pose); err != nil {
			return patch, err
		}
		if err := checkPosePatch(pose, "pose"); err != nil {
			return patch, err
		}
		maps.Copy(written, poseChannels(pose))
		delete(fields, "pose")
	}
	if raw, ok := fields["primitive"]; ok {
		if err := checkFramePrimitive(raw, stored); err != nil {
			return patch, err
		}
		delete(fields, "primitive")
	}
	if raw, ok := fields["material_slots"]; ok {
		// resolveSlots has already merged the supplied slots with storage.
		slots := stored.MaterialSlots
		if slots == nil {
			slots = map[string]MaterialSlot{}
		}
		if !jsonEqual(raw, mustJSON(slots)) {
			return patch, globalFrameField("material_slots")
		}
		delete(fields, "material_slots")
	}
	base := stored
	base.Animation = nil
	if err := collectFrameFields(fields, jsonFields(mustJSON(base)), "", lookupChannel, written); err != nil {
		return patch, err
	}
	for _, path := range slices.Sorted(maps.Keys(written)) {
		spec := channelOf(path, stored.Kind)
		if spec == nil {
			return patch, invalid("物件 %s 的 %s 不能打关键帧", stored.ID, path)
		}
		if len(spec.lightTypes) > 0 && (stored.Light == nil || !slices.Contains(spec.lightTypes, stored.Light.Type)) {
			return patch, invalid("物件 %s 的灯光类型与通道 %s 不兼容", stored.ID, path)
		}
		before, err := baseValue(stored, spec)
		if err != nil {
			return patch, err
		}
		current, err := baseValue(shown, spec)
		if err != nil {
			return patch, err
		}
		value := written[path]
		if jsonEqual(current, value) {
			continue
		}
		if err := validateFrameKey(spec, targetFrame, value, func(k Key) error { return checkObjectKey(&stored, spec, k) }); err != nil {
			return patch, err
		}
		if err := patch.isolate(spec, stored.Animation[path], before, value, targetFrame, preserveFrames); err != nil {
			return patch, err
		}
	}
	return patch, nil
}

func checkFramePrimitive(raw json.RawMessage, stored Object) error {
	if stored.Primitive == nil {
		return globalFrameField("primitive")
	}
	fields := jsonFields(raw)
	if fields == nil {
		return globalFrameField("primitive")
	}
	if builtin, ok := fields["builtin"]; ok {
		if !jsonEqual(builtin, mustJSON(stored.Primitive.Builtin)) {
			return globalFrameField("primitive.builtin")
		}
		delete(fields, "builtin")
	}
	var patch primitivePatch
	if err := decodeInput(mustJSON(fields), &patch); err != nil {
		return err
	}
	b, err := lookupBuiltin(stored.Primitive.Builtin)
	if err != nil {
		return err
	}
	params, err := b.mergeParams(stored.Primitive.Params, patch.Params)
	if err != nil || !jsonEqual(mustJSON(params), mustJSON(stored.Primitive.Params)) {
		return globalFrameField("primitive.params")
	}
	faces, err := nextPrimitiveFaces(b, stored.Primitive, params, patch.Faces)
	if err != nil || !jsonEqual(mustJSON(faces), mustJSON(stored.Primitive.Faces)) {
		return globalFrameField("primitive.faces")
	}
	return nil
}

func keySettingsAtFrame(raw json.RawMessage, stored, shown Scene, unit string, targetFrame int, preserveFrames []int) (animationPatch, error) {
	var patch animationPatch
	fields := jsonFields(raw)
	if len(fields) == 0 {
		return patch, invalid("%s 须填写要修改的属性", unit)
	}
	var base any = stored.Environment
	if unit == unitRender {
		base = stored.Render
	}
	written := make(map[string]json.RawMessage)
	if err := collectFrameFields(fields, jsonFields(mustJSON(base)), unit+".", lookupSceneChannel, written); err != nil {
		return patch, err
	}
	for _, path := range slices.Sorted(maps.Keys(written)) {
		spec := lookupSceneChannel(path)
		if err := checkSceneChannelCompat(stored, spec, false /* withClearHint */); err != nil {
			return patch, err
		}
		before, current := sceneBaseValue(stored, spec), sceneBaseValue(shown, spec)
		value := written[path]
		if jsonEqual(current, value) {
			continue
		}
		if err := validateFrameKey(spec, targetFrame, value, func(k Key) error { return checkSceneKey(&stored, spec, k) }); err != nil {
			return patch, err
		}
		if err := patch.isolate(spec, stored.Animation[path], before, value, targetFrame, preserveFrames); err != nil {
			return patch, err
		}
	}
	return patch, nil
}

func validateFrameKey(spec *channelSpec, frame int, value json.RawMessage, checkValue func(Key) error) error {
	k := Key{Frame: frame, Value: value}
	completeKey(spec, &k)
	if err := checkKeyShape(spec, k); err != nil {
		return invalid("%s：%v", spec.path, err)
	}
	if err := checkValue(k); err != nil {
		return invalid("%s：%v", spec.path, err)
	}
	return nil
}

func (p *animationPatch) isolate(spec *channelSpec, ch Channel, base, value json.RawMessage, targetFrame int, preserveFrames []int) error {
	keys, err := isolateFrameKeys(ch.Keys, base, spec, targetFrame, preserveFrames, value)
	if err != nil {
		return err
	}
	for _, k := range keys {
		p.Set = append(p.Set, keyWrite{Path: spec.path, Frame: k.Frame, Value: k.Value, Interp: k.Interp})
	}
	return nil
}

// isolateFrameKeys returns the target key and only the anchors needed so every
// frame in preserveFrames keeps its pre-edit evaluated sample.
func isolateFrameKeys(beforeKeys []Key, base json.RawMessage, spec *channelSpec, targetFrame int, preserveFrames []int, value json.RawMessage) ([]Key, error) {
	target := Key{Frame: targetFrame, Value: value}
	for _, k := range beforeKeys {
		if k.Frame == targetFrame {
			target.Interp = k.Interp
			break
		}
	}
	completeKey(spec, &target)
	if len(preserveFrames) == 0 {
		return []Key{target}, nil
	}
	before := make(map[int]json.RawMessage, len(preserveFrames))
	for _, pf := range preserveFrames {
		if pf == targetFrame {
			continue
		}
		v, err := evalChannel(beforeKeys, base, spec, pf)
		if err != nil {
			return nil, err
		}
		before[pf] = v
	}

	afterKeys := setKey(slices.Clone(beforeKeys), target)
	writes := []Key{target}
	for range len(preserveFrames) {
		n := len(writes)
		for _, pf := range preserveFrames {
			want, ok := before[pf]
			if !ok {
				continue
			}
			now, err := evalChannel(afterKeys, base, spec, pf)
			if err != nil {
				return nil, err
			}
			if !jsonEqual(now, want) {
				anchor := Key{Frame: pf, Value: want}
				completeKey(spec, &anchor)
				afterKeys = setKey(afterKeys, anchor)
				writes = append(writes, anchor)
				// This frame now samples the stored anchor directly. Bone keys
				// can round the sample, so comparing it again could add it twice.
				delete(before, pf)
			}
		}
		if len(writes) == n {
			break
		}
	}
	slices.SortFunc(writes, func(a, b Key) int { return a.Frame - b.Frame })
	return writes, nil
}

// refuseKeyedBaseWrites is the rule for writes without a frame: changing the
// base value of a property with a channel would be overridden at every key,
// so the tool refuses it and says what to do. A channel cleared in the same
// item goes, and its base value becomes effective across all frames.
func refuseKeyedBaseWrites(ops []json.RawMessage, s Scene) error {
	byID := indexObjects(s.Objects)
	var keyed []string
	for _, raw := range ops {
		var op struct {
			Op          string          `json:"op"`
			Environment *Environment    `json:"environment"`
			Render      *renderPatch    `json:"render"`
			Animation   *animationPatch `json:"animation"`
			Updates     []objectUpdate  `json:"updates"`
		}
		if json.Unmarshal(raw, &op) != nil {
			continue
		}
		for _, u := range op.Updates {
			i, ok := byID[u.ObjectID]
			if !ok {
				continue
			}
			o, written := s.Objects[i], writtenChannels(u)
			for _, path := range slices.Sorted(maps.Keys(written)) {
				spec := channelOf(path, o.Kind)
				if !keepsChannel(o.Animation, u.Animation, path) || spec == nil {
					continue
				}
				if base, err := baseValue(o, spec); err == nil && !jsonEqual(base, written[path]) {
					keyed = append(keyed, fmt.Sprintf("%s 的 %s", o.ID, path))
				}
			}
		}
		next := s
		var unit string
		switch {
		case op.Op == "set_environment" && op.Environment != nil:
			unit = unitEnvironment
			next.Environment = *op.Environment
			if err := completeSky(&next.Environment.Sky); err != nil {
				return err
			}
		case op.Op == "set_render" && op.Render != nil:
			unit = unitRender
			op.Render.apply(&next.Render)
		default:
			continue
		}
		for _, path := range slices.Sorted(maps.Keys(s.Animation)) {
			spec := lookupSceneChannel(path)
			if spec != nil && spec.unit == unit && keepsChannel(s.Animation, op.Animation, path) &&
				!jsonEqual(sceneBaseValue(s, spec), sceneBaseValue(next, spec)) {
				keyed = append(keyed, path)
			}
		}
	}
	if len(keyed) > 0 {
		return invalid("这些属性已有关键帧：%s。请传 frame 修改指定帧关键帧、用 animation 写关键帧，或在同一操作中用 animation:{clear:[路径]} 清除动画并写入新的基础值", strings.Join(keyed, "、"))
	}
	return nil
}

func keepsChannel(channels map[string]Channel, patch *animationPatch, path string) bool {
	_, exists := channels[path]
	return exists && (patch == nil || !slices.Contains(patch.Clear, path))
}

// writtenChannels are the whitelisted properties u writes, as values.
func writtenChannels(u objectUpdate) map[string]json.RawMessage {
	o := Object{Visible: u.Visible != nil && *u.Visible, Camera: u.Camera, Tracking: u.Tracking}
	if u.Transform != nil {
		o.Transform = *u.Transform
	}
	out := map[string]json.RawMessage{}
	for path, value := range poseChannels(u.Pose) {
		out[path] = value
	}
	for path, spec := range channelByPath {
		switch {
		case len(spec.lightTypes) > 0:
			continue
		case spec.camera && u.Camera == nil, path == "visible" && u.Visible == nil, strings.HasPrefix(path, "transform.") && u.Transform == nil:
			continue
		}
		field := reflect.ValueOf(spec.field(&o)).Elem()
		if (field.Kind() == reflect.Pointer || field.Kind() == reflect.Slice) && field.IsNil() {
			continue
		}
		out[path] = mustJSON(field.Interface())
	}
	if u.Light != nil {
		for field, value := range jsonFields(mustJSON(u.Light)) {
			path := "light." + field
			if lookupChannel(path) != nil {
				out[path] = value
			}
		}
	}
	return out
}

// poseChannels are the bone channels a pose write sets, as values: a null
// bone is rest, rotation and, on the hips, position.
func poseChannels(p posePatch) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	for bone, b := range p {
		switch b {
		case nil:
			out[posePrefix+bone+".rotation"] = mustJSON([]float64{0, 0, 0, 1})
			if bone == hipsBone {
				out[posePrefix+bone+".position"] = mustJSON([]float64{0, 0, 0})
			}
		default:
			if b.Rotation != nil {
				out[posePrefix+bone+".rotation"] = mustJSON(b.Rotation)
			}
			if b.Position != nil {
				out[posePrefix+bone+".position"] = mustJSON(b.Position)
			}
		}
	}
	return out
}

// baseValue is o's value of the property spec keys, as JSON.
func baseValue(o Object, spec *channelSpec) (json.RawMessage, error) {
	if spec.camera && o.Camera == nil {
		return nil, invalid("物件 %s 不是摄像机", o.ID)
	}
	if len(spec.lightTypes) > 0 && o.Light == nil {
		return nil, invalid("物件 %s 不是灯光", o.ID)
	}
	if spec.path == "tracking" && o.Tracking == nil {
		return json.Marshal(Tracking{})
	}
	if spec.path == "light.fixture" && o.Light.Fixture == nil {
		return json.Marshal(LightFixture{Head: "none", Modifier: "none"})
	}
	if b, ok := spec.field(&o).(*boneField); ok {
		return json.Marshal(b.get())
	}
	return json.Marshal(reflect.ValueOf(spec.field(&o)).Elem().Interface())
}

func sceneBaseValue(s Scene, spec *channelSpec) json.RawMessage {
	if spec.requiresFog && s.Environment.Fog == nil {
		return mustJSON(nil)
	}
	return mustJSON(reflect.ValueOf(spec.sceneField(&s)).Elem().Interface())
}

func evalChannel(keys []Key, base json.RawMessage, spec *channelSpec, frame int) (json.RawMessage, error) {
	if len(keys) == 0 {
		return base, nil
	}
	raw, nums, err := sampleKeys(spec.sample, keys, frame)
	switch {
	case err != nil || nums == nil:
		return raw, err
	case spec.sample == sampleNumber:
		return json.Marshal(nums[0])
	}
	return json.Marshal(nums)
}

func jsonEqual(a, b json.RawMessage) bool {
	if len(a) > 0 && bytes.Equal(a, b) {
		return true
	}
	var x, y any
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && bytes.Equal(mustJSON(x), mustJSON(y))
}

func mustJSON(v any) json.RawMessage {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return raw
}

func newMarkerID() string { return "smk_" + newObjectID()[len("sobj_"):] }
