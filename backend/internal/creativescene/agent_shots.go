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

// shotFrameStep is how far after the last shot a new one goes by default,
// leaving frames between for animation later.
const shotFrameStep = 10

type addShotOp struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Frame          *int   `json:"frame"`
	CameraObjectID string `json:"camera_object_id"`
	CopyFrom       string `json:"copy_from"`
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

// expandShots turns the assistant's shot operations and its writes at shot
// into scene commands, against s before the batch. It returns the ids of
// the shots added.
func expandShots(ops []json.RawMessage, s, shown Scene, shot string) ([]json.RawMessage, []string, error) {
	structural, scoped, animated := false, shot != "", false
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
		// Keys are in the parent's space: under another parent every shot's
		// position would jump.
		for _, m := range head.Moves {
			if j, ok := byID[m.ObjectID]; ok && slices.ContainsFunc(slices.Collect(maps.Keys(s.Objects[j].Animation)), func(p string) bool { return strings.HasPrefix(p, "transform.") }) {
				return nil, nil, invalid("物件 %s 的位置、旋转或缩放按分镜记了关键帧，改挂会让各分镜里的位置跳变：先清除它的变换动画再改挂", m.ObjectID)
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
			}
			if _, ok := fields["only_in_shot"]; ok {
				scoped = true
			}
		}
		for _, raw := range patches {
			if raw == nil {
				continue
			}
			animated = true
			if shot != "" {
				return nil, nil, invalid("第 %d 个操作：animation 请不带 shot 单独提交", i+1)
			}
			if head.Op == "add_objects" {
				return nil, nil, invalid("第 %d 个操作：新增物件后，用 update_objects 的 animation 写关键帧", i+1)
			}
			for name := range jsonFields(raw) {
				if strings.EqualFold(name, "marker_id") {
					return nil, nil, invalid("第 %d 个操作：自由关键帧不能携带 marker_id", i+1)
				}
			}
		}
	}
	switch {
	case structural && (scoped || animated):
		return nil, nil, invalid("add_shot、update_shot、remove_shot 改分镜列表，要单独提交，不能和 shot、only_in_shot 或 animation 写在同一次修改里")
	case shot != "":
		out, err := expandAtShot(ops, s, shown, shot)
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

// shotWork is the shot list and the channels as the shot operations of one
// edit leave them, before they are written as commands.
type shotWork struct {
	markers  []Marker
	channels []shotChannel
}

type shotChannel struct {
	target string // object ID or scene unit
	spec   *channelSpec
	base   json.RawMessage
	before []Key
	keys   []Key
}

func newShotWork(s Scene) (*shotWork, error) {
	w := &shotWork{markers: slices.Clone(s.Timeline.Markers)}
	for _, o := range s.Objects {
		for _, path := range slices.Sorted(maps.Keys(o.Animation)) {
			spec := channelOf(path, o.Kind)
			if spec == nil {
				return nil, invalid("物件 %s 的 %s 不能打关键帧", o.ID, path)
			}
			base, err := baseValue(o, spec)
			if err != nil {
				return nil, err
			}
			keys := o.Animation[path].Keys
			w.channels = append(w.channels, shotChannel{target: o.ID, spec: spec, base: base, before: keys, keys: slices.Clone(keys)})
		}
	}
	for _, path := range slices.Sorted(maps.Keys(s.Animation)) {
		spec := lookupSceneChannel(path)
		if spec == nil {
			return nil, invalid("场景的 %s 不能打关键帧", path)
		}
		keys := s.Animation[path].Keys
		w.channels = append(w.channels, shotChannel{
			target: spec.unit, spec: spec, base: sceneBaseValue(s, spec), before: keys, keys: slices.Clone(keys),
		})
	}
	return w, nil
}

func (w *shotWork) marker(id string) (int, error) {
	if id == "" {
		return 0, invalid("缺少分镜 id")
	}
	i := slices.IndexFunc(w.markers, func(m Marker) bool { return m.ID == id })
	if i < 0 {
		return 0, invalid("分镜 %s 不存在", id)
	}
	return i, nil
}

func (w *shotWork) frameTaken(frame int, except string) error {
	if i := slices.IndexFunc(w.markers, func(m Marker) bool { return m.Frame == frame && m.ID != except }); i >= 0 {
		return invalid("第 %d 帧已经是分镜 %s，一个分镜占一帧", frame, w.markers[i].ID)
	}
	return nil
}

func setKey(keys []Key, k Key) []Key {
	i, found := keyIndex(keys, k.Frame)
	if found {
		keys[i] = k
		return keys
	}
	return slices.Insert(keys, i, k)
}

func deleteKey(keys []Key, frame int) ([]Key, Key, bool) {
	i, found := keyIndex(keys, frame)
	if !found {
		return keys, Key{}, false
	}
	k := keys[i]
	return slices.Delete(keys, i, i+1), k, true
}

func keyIndex(keys []Key, frame int) (int, bool) {
	return slices.BinarySearchFunc(keys, frame, func(x Key, f int) int { return x.Frame - f })
}

func (w *shotWork) addShot(op addShotOp) (string, error) {
	if op.ID == "" {
		op.ID = newMarkerID()
	}
	if slices.ContainsFunc(w.markers, func(m Marker) bool { return m.ID == op.ID }) {
		return "", invalid("分镜 %s 已经存在", op.ID)
	}
	frame := 0
	if len(w.markers) > 0 {
		frame = slices.MaxFunc(w.markers, func(a, b Marker) int { return a.Frame - b.Frame }).Frame + shotFrameStep
	}
	if op.Frame != nil {
		frame = *op.Frame
	}
	if err := w.frameTaken(frame, ""); err != nil {
		return "", err
	}
	// S2b takes the copied shot as it stands, S2a the default state.
	from := -1
	if op.CopyFrom != "" {
		i, err := w.marker(op.CopyFrom)
		if err != nil {
			return "", err
		}
		from = w.markers[i].Frame
	}
	for i := range w.channels {
		ch := &w.channels[i]
		value := ch.base
		if from >= 0 {
			var err error
			value, err = evalChannel(ch.keys, ch.base, ch.spec, from)
			if err != nil {
				return "", err
			}
		}
		keys, err := isolateShotKeys(ch.keys, ch.base, ch.spec, w.markers, frame, value)
		if err != nil {
			return "", err
		}
		for _, k := range keys {
			ch.keys = setKey(ch.keys, k)
		}
	}
	w.markers = append(w.markers, Marker{ID: op.ID, Name: op.Name, Frame: frame, CameraObjectID: op.CameraObjectID})
	return op.ID, nil
}

func (w *shotWork) updateShot(op updateShotOp) error {
	i, err := w.marker(op.ID)
	if err != nil {
		return err
	}
	m := &w.markers[i]
	if op.Name != nil {
		m.Name = *op.Name
	}
	if op.CameraObjectID != nil {
		m.CameraObjectID = *op.CameraObjectID
	}
	if op.Frame == nil || *op.Frame == m.Frame {
		return nil
	}
	if err := w.frameTaken(*op.Frame, m.ID); err != nil {
		return err
	}
	// Move direct keys, leaving interpolated channels to sample at the new frame.
	old, frame := m.Frame, *op.Frame
	m.Frame = frame
	for i := range w.channels {
		ch := &w.channels[i]
		keys, k, found := deleteKey(ch.keys, old)
		if found {
			k.Frame = frame
			ch.keys = setKey(keys, k)
		}
	}
	return nil
}

func (w *shotWork) removeShot(op removeShotOp) error {
	i, err := w.marker(op.ID)
	if err != nil {
		return err
	}
	frame := w.markers[i].Frame
	w.markers = slices.Delete(w.markers, i, i+1)
	// S4: the keys at the shot go with it.
	for i := range w.channels {
		ch := &w.channels[i]
		ch.keys, _, _ = deleteKey(ch.keys, frame)
	}
	return nil
}

// patches collects the moved, added and deleted keys by object or scene unit.
func (w *shotWork) patches() map[string]animationPatch {
	out := map[string]animationPatch{}
	for _, ch := range w.channels {
		p := out[ch.target]
		path := ch.spec.path
		for _, k := range ch.before {
			if _, found := keyIndex(ch.keys, k.Frame); !found {
				p.Delete = append(p.Delete, keyFrame{Path: path, Frame: k.Frame})
			}
		}
		for _, k := range ch.keys {
			i, found := keyIndex(ch.before, k.Frame)
			if !found || ch.before[i].Interp != k.Interp || !bytes.Equal(ch.before[i].Value, k.Value) {
				p.Set = append(p.Set, keyWrite{Path: path, Frame: k.Frame, Value: k.Value, Interp: k.Interp})
			}
		}
		if len(p.Delete) > 0 || len(p.Set) > 0 {
			out[ch.target] = p
		}
	}
	return out
}

// expandShotList runs the shot operations in order and writes the result as
// one set_timeline, where the first of them was, and the keys they moved,
// merged into the batch's update_objects so each object unit is written once.
func expandShotList(ops []json.RawMessage, s Scene) ([]json.RawMessage, []string, error) {
	w, err := newShotWork(s)
	if err != nil {
		return nil, nil, err
	}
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
	patches := w.patches()
	for _, unit := range []string{unitEnvironment, unitRender} {
		if p, ok := patches[unit]; ok {
			out = mergeSceneAnimation(out, unit, p)
			delete(patches, unit)
		}
	}
	out, err = mergeAnimation(out, patches)
	return out, added, err
}

func decodeShotOp(raw json.RawMessage, op any, i int) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return invalid("第 %d 个操作格式不合法", i+1)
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

// mergeAnimation adds patches to the batch's first update_objects, to the
// object's own item when it has one, or as a new update_objects at the end.
func mergeAnimation(ops []json.RawMessage, patches map[string]animationPatch) ([]json.RawMessage, error) {
	if len(patches) == 0 {
		return ops, nil
	}
	at := slices.IndexFunc(ops, func(raw json.RawMessage) bool {
		var head struct {
			Op string `json:"op"`
		}
		return json.Unmarshal(raw, &head) == nil && head.Op == "update_objects"
	})
	op := map[string]json.RawMessage{"op": mustJSON("update_objects")}
	var items []map[string]json.RawMessage
	if at >= 0 {
		if err := json.Unmarshal(ops[at], &op); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(op["updates"], &items); err != nil || len(items) == 0 || slices.ContainsFunc(items, func(it map[string]json.RawMessage) bool { return it == nil }) {
			return nil, invalid("update_objects 的 updates 须为非空对象列表")
		}
	}
	for _, id := range slices.Sorted(maps.Keys(patches)) {
		i := slices.IndexFunc(items, func(it map[string]json.RawMessage) bool { return jsonEqual(it["object_id"], mustJSON(id)) })
		if i < 0 {
			items = append(items, map[string]json.RawMessage{"object_id": mustJSON(id)})
			i = len(items) - 1
		}
		items[i]["animation"] = mustJSON(patches[id])
	}
	op["updates"] = mustJSON(items)
	raw, err := json.Marshal(op)
	if err != nil {
		return nil, err
	}
	if at < 0 {
		return append(ops, raw), nil
	}
	out := slices.Clone(ops)
	out[at] = raw
	return out, nil
}

func mergeSceneAnimation(ops []json.RawMessage, unit string, patch animationPatch) []json.RawMessage {
	kind := "set_" + unit
	for i, raw := range ops {
		var op map[string]json.RawMessage
		if json.Unmarshal(raw, &op) == nil && jsonEqual(op["op"], mustJSON(kind)) {
			op["animation"] = mustJSON(patch)
			ops[i] = mustJSON(op)
			return ops
		}
	}
	return append(ops, mustJSON(map[string]any{"op": kind, "animation": patch}))
}

// expandAtShot rewrites scoped fields as animation patches against the locked
// scene. Every surviving operation either writes isolated keys or adds a
// shot-only object.
func expandAtShot(ops []json.RawMessage, s, shown Scene, shot string) ([]json.RawMessage, error) {
	mi := slices.IndexFunc(s.Timeline.Markers, func(m Marker) bool { return m.ID == shot })
	if mi < 0 {
		return nil, invalid("分镜 %s 不存在：read_scene 的 timeline 里列着现有的分镜", shot)
	}
	target := s.Timeline.Markers[mi]
	byID := indexObjects(s.Objects)
	out := make([]json.RawMessage, 0, len(ops))
	for _, raw := range ops {
		fields := jsonFields(raw)
		var kind string
		_ = json.Unmarshal(fields["op"], &kind)
		switch kind {
		case "add_objects", "update_objects":
			key := "updates"
			if kind == "add_objects" {
				key = "objects"
			}
			var items []map[string]json.RawMessage
			if json.Unmarshal(fields[key], &items) != nil || len(items) == 0 || len(items) > maxObjects {
				return nil, invalid("%s 的 %s 须为非空对象列表，最多 %d 项", kind, key, maxObjects)
			}
			if len(fields) != 2 {
				return nil, invalid("%s 只接受 op 和 %s", kind, key)
			}
			kept := items[:0]
			seen := make(map[string]bool, len(items))
			for _, item := range items {
				if kind == "add_objects" {
					if err := onlyInShot(item, s.Timeline.Markers, target); err != nil {
						return nil, err
					}
					kept = append(kept, item)
					continue
				}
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
				patch, err := keyObjectAtShot(item, s.Objects[i], shown.Objects[i], s.Timeline.Markers, target)
				if err != nil {
					return nil, err
				}
				if len(patch.Set) > 0 {
					kept = append(kept, map[string]json.RawMessage{"object_id": item["object_id"], "animation": mustJSON(patch)})
				}
			}
			if len(kept) > 0 {
				fields[key] = mustJSON(kept)
				out = append(out, mustJSON(fields))
			}
		case "set_environment", "set_render":
			unit := strings.TrimPrefix(kind, "set_")
			if len(fields) != 2 || fields[unit] == nil {
				return nil, invalid("%s 须填写 %s", kind, unit)
			}
			patch, err := keySettingsAtShot(fields[unit], s, shown, unit, target)
			if err != nil {
				return nil, err
			}
			if len(patch.Set) > 0 {
				out = append(out, mustJSON(map[string]any{"op": kind, "animation": patch}))
			}
		default:
			return nil, invalid("%s 不能按分镜修改，请不带 shot 单独提交", kind)
		}
	}
	return out, nil
}

func onlyInShot(item map[string]json.RawMessage, markers []Marker, target Marker) error {
	var only bool
	if raw, ok := item["only_in_shot"]; ok && json.Unmarshal(raw, &only) != nil {
		return invalid("only_in_shot 须为 true 或 false")
	}
	if !only {
		return invalid("add_objects 未带 only_in_shot: true 是全局操作，影响全部分镜，请不带 shot 单独提交")
	}
	delete(item, "only_in_shot")
	// A direct key moves with its shot, even when its value matches the previous key.
	keys := make([]Key, 0, len(markers))
	for _, m := range markers {
		keys = append(keys, Key{Frame: m.Frame, Value: mustJSON(m.ID == target.ID), Interp: interpConstant})
	}
	slices.SortFunc(keys, func(a, b Key) int { return a.Frame - b.Frame })
	item["visible"] = mustJSON(false)
	item["animation"] = mustJSON(map[string]Channel{"visible": {Keys: keys}})
	return nil
}

func globalShotField(path string) error {
	return invalid("%s 是全局字段，影响全部分镜，请不带 shot 单独提交", path)
}

// collectShotFields records channel writes while checking all supplied global
// fields against the stored values. Missing fields in a scoped edit stay put.
func collectShotFields(input, stored map[string]json.RawMessage, prefix string, lookup func(string) *channelSpec, written map[string]json.RawMessage) error {
	// Report a changed discriminator before fields specific to the new kind.
	discriminator := ""
	switch prefix {
	case "environment.sky.":
		discriminator = "kind"
	case "light.":
		discriminator = "type"
	}
	if value, ok := input[discriminator]; discriminator != "" && ok && !jsonEqual(value, stored[discriminator]) {
		return globalShotField(prefix + discriminator)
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
				if err := collectShotFields(fields, base, path+".", lookup, written); err != nil {
					return err
				}
				continue
			}
		}
		if !jsonEqual(value, before) {
			return globalShotField(path)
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

func keyObjectAtShot(item map[string]json.RawMessage, stored, shown Object, markers []Marker, target Marker) (animationPatch, error) {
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
		if err := checkShotPrimitive(raw, stored); err != nil {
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
			return patch, globalShotField("material_slots")
		}
		delete(fields, "material_slots")
	}
	base := stored
	base.Animation = nil
	if err := collectShotFields(fields, jsonFields(mustJSON(base)), "", lookupChannel, written); err != nil {
		return patch, err
	}
	patch.MarkerID = &target.ID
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
		if err := validateShotKey(spec, target.Frame, value, func(k Key) error { return checkObjectKey(&stored, spec, k) }); err != nil {
			return patch, err
		}
		if err := patch.isolate(spec, stored.Animation[path], before, value, markers, target.Frame); err != nil {
			return patch, err
		}
	}
	return patch, nil
}

func checkShotPrimitive(raw json.RawMessage, stored Object) error {
	if stored.Primitive == nil {
		return globalShotField("primitive")
	}
	fields := jsonFields(raw)
	if fields == nil {
		return globalShotField("primitive")
	}
	if builtin, ok := fields["builtin"]; ok {
		if !jsonEqual(builtin, mustJSON(stored.Primitive.Builtin)) {
			return globalShotField("primitive.builtin")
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
		return globalShotField("primitive.params")
	}
	faces, err := nextPrimitiveFaces(b, stored.Primitive, params, patch.Faces)
	if err != nil || !jsonEqual(mustJSON(faces), mustJSON(stored.Primitive.Faces)) {
		return globalShotField("primitive.faces")
	}
	return nil
}

func keySettingsAtShot(raw json.RawMessage, stored, shown Scene, unit string, target Marker) (animationPatch, error) {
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
	if err := collectShotFields(fields, jsonFields(mustJSON(base)), unit+".", lookupSceneChannel, written); err != nil {
		return patch, err
	}
	patch.MarkerID = &target.ID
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
		if err := validateShotKey(spec, target.Frame, value, func(k Key) error { return checkSceneKey(&stored, spec, k) }); err != nil {
			return patch, err
		}
		if err := patch.isolate(spec, stored.Animation[path], before, value, stored.Timeline.Markers, target.Frame); err != nil {
			return patch, err
		}
	}
	return patch, nil
}

func validateShotKey(spec *channelSpec, frame int, value json.RawMessage, checkValue func(Key) error) error {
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

func (p *animationPatch) isolate(spec *channelSpec, ch Channel, base, value json.RawMessage, markers []Marker, frame int) error {
	keys, err := isolateShotKeys(ch.Keys, base, spec, markers, frame, value)
	if err != nil {
		return err
	}
	for _, k := range keys {
		p.Set = append(p.Set, keyWrite{Path: spec.path, Frame: k.Frame, Value: k.Value, Interp: k.Interp})
	}
	return nil
}

// isolateShotKeys returns only the target key and anchors needed to preserve
// the other shots. Each new anchor can affect samples at unvisited frames,
// so revisit the shots until all their samples agree with the original track.
func isolateShotKeys(beforeKeys []Key, base json.RawMessage, spec *channelSpec, markers []Marker, targetFrame int, value json.RawMessage) ([]Key, error) {
	before := make(map[int]json.RawMessage, len(markers))
	for _, m := range markers {
		if m.Frame == targetFrame {
			continue
		}
		v, err := evalChannel(beforeKeys, base, spec, m.Frame)
		if err != nil {
			return nil, err
		}
		before[m.Frame] = v
	}

	target := Key{Frame: targetFrame, Value: value}
	completeKey(spec, &target)
	afterKeys := setKey(slices.Clone(beforeKeys), target)
	writes := []Key{target}
	for range markers {
		n := len(writes)
		for _, m := range markers {
			want, ok := before[m.Frame]
			if !ok {
				continue
			}
			now, err := evalChannel(afterKeys, base, spec, m.Frame)
			if err != nil {
				return nil, err
			}
			if !jsonEqual(now, want) {
				anchor := Key{Frame: m.Frame, Value: want, Interp: target.Interp}
				completeKey(spec, &anchor)
				afterKeys = setKey(afterKeys, anchor)
				writes = append(writes, anchor)
				// This frame now samples the stored anchor directly. Bone keys
				// can round the sample, so comparing it again could add it twice.
				delete(before, m.Frame)
			}
		}
		if len(writes) == n {
			break
		}
	}
	slices.SortFunc(writes, func(a, b Key) int { return a.Frame - b.Frame })
	return writes, nil
}

// refuseKeyedBaseWrites is the rule for writes without a shot: changing the
// base value of a property with a channel would be overridden at every key,
// so the tool refuses it and says what to do. A channel cleared in the same
// item goes, and its base value is what every shot shows.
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
			Objects     []struct {
				OnlyInShot *bool `json:"only_in_shot"`
			} `json:"objects"`
		}
		if json.Unmarshal(raw, &op) != nil {
			continue
		}
		for _, o := range op.Objects {
			if o.OnlyInShot != nil {
				return invalid("only_in_shot 要和 shot 一起用：shot 指明物件只出现在哪个分镜")
			}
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
		return invalid("这些属性已有关键帧：%s。请指定 shot 修改该分镜，或在同一操作中用 animation:{clear:[路径]} 清除动画并写入新的基础值", strings.Join(keyed, "、"))
	}
	return nil
}

func keepsChannel(channels map[string]Channel, patch *animationPatch, path string) bool {
	_, exists := channels[path]
	return exists && (patch == nil || !slices.Contains(patch.Clear, path))
}

// writtenChannels are the whitelisted properties u writes, as values.
func writtenChannels(u objectUpdate) map[string]json.RawMessage {
	o := Object{Visible: u.Visible != nil && *u.Visible, Camera: u.Camera}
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
