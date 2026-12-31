package creativescene

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"slices"
	"sort"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	// maxSummaryLines bounds a change summary; the rest is counted.
	maxSummaryLines = 30
	// maxSummaryRows bounds the history one summary reads.
	maxSummaryRows = 2000
)

// ChangeSummary is what others changed in a scene after a revision, in words
// the model reads: who changed which objects, what was added or deleted, and
// what was restored. Revisions the assistant reads are plain integers; the
// API's decimal strings are for browsers, and a model copies what it sees.
type ChangeSummary struct {
	DocumentID    string   `json:"document_id"`
	Title         string   `json:"title"`
	SinceRevision int64    `json:"since_revision"`
	Revision      int64    `json:"revision"`
	Lines         []string `json:"lines"`
	More          int      `json:"more,omitempty"`
}

// ChangesSinceInTx summarizes what others changed since the conversation's
// runs last wrote the scene. It is nil when they never wrote it.
func ChangesSinceInTx(ctx context.Context, tx store.TxAccountScope, documentID string, conversationRuns []string) (*ChangeSummary, error) {
	return changesSinceInTx(ctx, tx, documentID, conversationRuns, nil)
}

func changesSinceInTx(ctx context.Context, tx store.TxAccountScope, documentID string, conversationRuns []string, snapshot *creativedocument.Current) (*ChangeSummary, error) {
	last, err := creativedocument.LastRunRevision(ctx, tx, documentID, conversationRuns)
	if err != nil || last == 0 {
		return nil, err
	}
	s, err := changesAfter(ctx, tx, func(revision int64) (creativedocument.Current, error) {
		if revision == 0 && snapshot != nil {
			return *snapshot, nil
		}
		return creativedocument.ReadAtInTx(ctx, tx, documentID, TypeKey, revision)
	}, documentID, last, conversationRuns)
	return &s, err
}

// ChangesAfterInTx summarizes what others than the run changed after base:
// the gap between a stale baseline and now, which a conflict reports.
func ChangesAfterInTx(ctx context.Context, tx store.TxAccountScope, documentID string, base int64, runID string) (ChangeSummary, error) {
	return changesAfter(ctx, tx, func(revision int64) (creativedocument.Current, error) {
		return creativedocument.ReadAtInTx(ctx, tx, documentID, TypeKey, revision)
	}, documentID, base, []string{runID})
}

func changesAfter(ctx context.Context, pages creativedocument.PageReader, at func(int64) (creativedocument.Current, error), documentID string, base int64, excluded []string) (ChangeSummary, error) {
	head, err := at(0)
	if err != nil {
		return ChangeSummary{}, err
	}
	out := ChangeSummary{DocumentID: documentID, Title: head.Title, SinceRevision: base, Revision: head.Revision, Lines: []string{}}
	if base >= head.Revision {
		return out, nil
	}
	history, err := creativedocument.History(ctx, pages, documentID, base, maxSummaryRows)
	if err != nil {
		return ChangeSummary{}, err
	}
	var rows []creativedocument.HistoryRow
	for _, row := range history {
		if row.Revision > head.Revision {
			break
		}
		if row.RunID == "" || !slices.Contains(excluded, row.RunID) {
			rows = append(rows, row)
		}
	}
	if len(rows) == 0 {
		return out, nil
	}
	old, err := at(base)
	if err != nil {
		return ChangeSummary{}, err
	}
	before, err := decodeScene(old.Content.Payload)
	if err != nil {
		return ChangeSummary{}, err
	}
	now, err := decodeScene(head.Content.Payload)
	if err != nil {
		return ChangeSummary{}, err
	}
	lines := summarizeChanges(rows, before, now)
	if len(history) == maxSummaryRows && history[len(history)-1].Revision < head.Revision {
		lines = append(lines, fmt.Sprintf("第 %d 版之后还有改动未列出", history[len(history)-1].Revision))
	}
	if len(lines) > maxSummaryLines {
		out.More = len(lines) - maxSummaryLines
		lines = lines[:maxSummaryLines]
	}
	out.Lines = lines
	return out, nil
}

// Prompt words the summary for a run's input: which scene, since when, and
// what changed. It is empty when nothing did.
func (s ChangeSummary) Prompt() string {
	if len(s.Lines) == 0 {
		return ""
	}
	var b strings.Builder
	fmt.Fprintf(&b, "场景「%s」(%s)在本会话上次写入（第 %d 版）之后被改过，现在是第 %d 版：", s.Title, s.DocumentID, s.SinceRevision, s.Revision)
	for _, l := range s.Lines {
		b.WriteString("\n- ")
		b.WriteString(l)
	}
	if s.More > 0 {
		fmt.Fprintf(&b, "\n另有 %d 处改动未列出。", s.More)
	}
	b.WriteString("\n改这个场景前先用 read_scene 读当前状态。")
	return b.String()
}

// EditorContext is the scene open in the photographer's editor when they
// asked, and the objects they had selected there that are still in it.
type EditorContext struct {
	DocumentID string   `json:"document_id"`
	Title      string   `json:"title"`
	Revision   int64    `json:"revision"`
	Selected   []string `json:"selected_object_ids"`
	// Objects are the selected objects with the names they had when asked,
	// in Selected's order, for the photographer's message to show.
	Objects []EditorObject `json:"-"`
	Prompt  string         `json:"-"`
}

// EditorObject is one selected object as the editor showed it.
type EditorObject struct {
	ID   string
	Name string
}

// PhotoTarget carries the framing of this exact revision into the run.
func (s ReferenceContext) PhotoTarget() (string, creativedocument.ShotFrame) {
	return s.current.Document.ShotID, s.current.Document.Framing
}

// EditorContext words this snapshot as the open scene. It omits selected
// objects that were already gone at the snapshot revision.
func (s ReferenceContext) EditorContext(selected []string) EditorContext {
	out := EditorContext{DocumentID: s.DocumentID, Title: s.Title, Revision: s.Revision, Selected: []string{}}
	var names []string
	for _, id := range selected {
		name, ok := s.Names[id]
		if !ok || slices.Contains(out.Selected, id) {
			continue
		}
		out.Selected = append(out.Selected, id)
		out.Objects = append(out.Objects, EditorObject{ID: id, Name: name})
		if name != "" {
			names = append(names, fmt.Sprintf("「%s」(%s)", name, id))
		} else {
			names = append(names, id)
		}
	}
	out.Prompt = fmt.Sprintf("创作者正在编辑场景「%s」(%s，第 %d 版)", s.Title, s.DocumentID, s.Revision)
	if len(names) == 0 {
		out.Prompt += "。"
	} else {
		out.Prompt += "，选中了：" + strings.Join(names, "、") + "。说「这个」「它们」时指的是选中的物件。"
	}
	return out
}

// ChangesSinceInTx summarizes changes through this snapshot's revision.
func (s ReferenceContext) ChangesSinceInTx(ctx context.Context, tx store.TxAccountScope, conversationRuns []string) (*ChangeSummary, error) {
	return changesSinceInTx(ctx, tx, s.DocumentID, conversationRuns, &s.current)
}

// ReferenceContext is a scene as a message referencing it saw it: its title
// and revision, and the name of every object then in it.
type ReferenceContext struct {
	DocumentID string
	Title      string
	Revision   int64
	// Names maps every object in the scene to its name; an object absent
	// from it was not in the scene.
	Names   map[string]string
	current creativedocument.Current
}

// ReferenceContextInTx reads a referenced scene in the account's scope. A
// scene in the trash, of another type or another account is not found.
func ReferenceContextInTx(ctx context.Context, tx store.TxAccountScope, documentID string) (ReferenceContext, error) {
	cur, err := creativedocument.ReadCurrentInTx(ctx, tx, documentID, TypeKey)
	if err != nil {
		return ReferenceContext{}, err
	}
	if cur.Document.TrashedAt != nil {
		return ReferenceContext{}, creativedocument.ErrNotFound
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return ReferenceContext{}, err
	}
	out := ReferenceContext{DocumentID: documentID, Title: cur.Title, Revision: cur.Revision, Names: make(map[string]string, len(scene.Objects)), current: cur}
	for _, o := range scene.Objects {
		out.Names[o.ID] = o.Name
	}
	return out, nil
}

var actorLabels = map[string]string{"photographer": "创作者", "agent": "另一次助手对话", "system": "系统"}

func actorLabel(kind string) string {
	if l, ok := actorLabels[kind]; ok {
		return l
	}
	return kind
}

// summarizeChanges words other writers' revisions over before → now, in the
// order they happened: restores one line each, and ordinary edits one line per
// writer and object (added, deleted, or which parts changed).
func summarizeChanges(rows []creativedocument.HistoryRow, before, now Scene) []string {
	beforeIdx, nowIdx := indexObjects(before.Objects), indexObjects(now.Objects)
	label := func(id string) string {
		name := ""
		if i, ok := nowIdx[id]; ok {
			name = now.Objects[i].Name
		} else if i, ok := beforeIdx[id]; ok {
			name = before.Objects[i].Name
		}
		if name == "" {
			return id
		}
		return fmt.Sprintf("「%s」(%s)", name, id)
	}
	// reparentedTo words a parent that differs between before and now. Only
	// edits that changed placement say it: a keep-world reparent always
	// does, and an object's mere order is not news.
	reparentedTo := func(id string) string {
		bi, ok1 := beforeIdx[id]
		ni, ok2 := nowIdx[id]
		if !ok1 || !ok2 {
			return ""
		}
		was, is := before.Objects[bi].ParentID, now.Objects[ni].ParentID
		switch {
		case is == nil && was == nil, is != nil && was != nil && *is == *was:
			return ""
		case is == nil:
			return "，并改挂到根"
		}
		return "，并改挂到" + label(*is)
	}
	type edit struct {
		at                 int64
		actor, target      string
		object             bool
		placement, content bool
		added, removed     bool
	}
	var order []string
	edits := map[string]*edit{}
	type line struct {
		at   int64
		text string
	}
	var restores []line
	for _, row := range rows {
		actor := actorLabel(row.ActorKind)
		switch {
		case row.WholeRestore():
			restores = append(restores, line{row.Revision, fmt.Sprintf("%s把整个场景恢复到第 %d 版", actor, row.RestoredFrom)})
			continue
		case row.RestoredFrom > 0:
			var names []string
			for _, target := range restoredTargets(append(slices.Clone(row.Changed), row.Removed...)) {
				if strings.HasPrefix(target, "sobj_") {
					names = append(names, label(target))
				} else {
					names = append(names, unitLabels[target])
				}
			}
			restores = append(restores, line{row.Revision, fmt.Sprintf("%s把%s恢复到第 %d 版", actor, strings.Join(names, "、"), row.RestoredFrom)})
			continue
		}
		note := func(target string, object bool) *edit {
			key := actor + "\x00" + target
			e := edits[key]
			if e == nil {
				e = &edit{at: row.Revision, actor: actor, target: target, object: object}
				edits[key] = e
				order = append(order, key)
			}
			return e
		}
		for _, u := range row.Changed {
			if id, isContent, ok := objectOfUnit(u); ok {
				e := note(id, true)
				_, existed := beforeIdx[id]
				switch {
				case !existed && !isContent:
					e.added = true
				case isContent:
					e.content = true
				default:
					e.placement = true
				}
			} else if u != unitObjects {
				note(u, false)
			}
		}
		for _, u := range row.Removed {
			if id, _, ok := objectOfUnit(u); ok {
				note(id, true).removed = true
			}
		}
	}
	for _, key := range order {
		e := edits[key]
		var text string
		_, inNow := nowIdx[e.target]
		switch {
		case !e.object:
			text = fmt.Sprintf("%s改了%s", e.actor, unitLabels[e.target])
		case e.added && e.removed || e.added && !inNow:
			continue // came and went after the baseline
		case e.added:
			text = fmt.Sprintf("%s新增了%s", e.actor, label(e.target))
		case e.removed:
			text = fmt.Sprintf("%s删除了%s", e.actor, label(e.target))
		default:
			var parts []string
			if e.placement {
				parts = append(parts, "摆放")
			}
			if e.content {
				parts = append(parts, "内容")
			}
			text = fmt.Sprintf("%s改了%s的%s", e.actor, label(e.target), strings.Join(parts, "和"))
			if e.placement {
				text += reparentedTo(e.target)
			}
		}
		restores = append(restores, line{e.at, text})
	}
	sort.SliceStable(restores, func(i, j int) bool { return restores[i].at < restores[j].at })
	out := make([]string, len(restores))
	for i, l := range restores {
		out[i] = l.text
	}
	return out
}

// restoredTargets is the objects and scene-wide units a restore named, once
// each and in a stable order.
func restoredTargets(units []string) []string {
	var out []string
	for _, u := range units {
		target := u
		if id, _, ok := objectOfUnit(u); ok {
			target = id
		} else if u == unitObjects {
			continue
		}
		if !slices.Contains(out, target) {
			out = append(out, target)
		}
	}
	sort.Strings(out)
	return out
}

const (
	// maxReadObjects is how many objects read_scene details; past it, unless
	// object_ids narrows the read, objects come in brief.
	maxReadObjects   = 300
	maxReadObjectIDs = 200
	maxReadCode      = 3
	// maxConflictEntries bounds a conflict result; the rest is counted.
	maxConflictEntries = 50
)

// ReadInput is read_scene's arguments with the conversation's runs, whose
// writes are the conversation's own, and the bytes the result may take.
// FrameResolver resolves attachments after numeric channels, before world
// transforms or object filtering. Hosts without a rig runtime say so explicitly.
type FrameResolver func(context.Context, Scene, int) (Scene, error)

type ReadInput struct {
	ResolveBindings FrameResolver
	DocumentID      string
	// Frame reads the objects evaluated at that frame (nil reads base values).
	Frame            *int
	ObjectIDs        []string
	IncludeCode      []string
	ConversationRuns []string
	MaxBytes         int
}

// SceneRead is what read_scene returns. Revision is the baseline the next
// write may be based on.
type SceneRead struct {
	BindingEvaluation string             `json:"binding_evaluation,omitempty"`
	DocumentID        string             `json:"document_id"`
	Title             string             `json:"title"`
	Revision          int64              `json:"revision"`
	Environment       Environment        `json:"environment"`
	Render            Render             `json:"render"`
	Animated          []string           `json:"animated,omitempty"`
	Animation         map[string]Channel `json:"animation,omitempty"`
	// Sun and Moon are where a physical sky placed by location puts the sun
	// and the moon (sun.go, moon.go).
	Sun                   *SunReport        `json:"sun,omitempty"`
	Moon                  *MoonReport       `json:"moon,omitempty"`
	ObjectCount           int               `json:"object_count"`
	Brief                 bool              `json:"brief,omitempty"`
	Objects               []ObjectView      `json:"objects"`
	OmittedObjects        int               `json:"omitted_objects,omitempty"`
	Missing               []string          `json:"missing_object_ids,omitempty"`
	Code                  map[string]string `json:"code,omitempty"`
	CodeOmitted           []string          `json:"code_omitted,omitempty"`
	ChangesSinceLastWrite *ChangeSummary    `json:"changes_since_last_write"`
	Note                  string            `json:"note,omitempty"`
	// Timeline lists the shots and AtFrame is the frame the objects are read at.
	Timeline *TimelineView `json:"timeline,omitempty"`
	AtFrame  *int          `json:"at_frame,omitempty"`
}

// TimelineView lists the shots in frame order and the optional playback range.
type TimelineView struct {
	Shots []ShotView  `json:"shots"`
	Range *FrameRange `json:"range,omitempty"`
	Note  string      `json:"note"`
}

// ShotView is one shot; CameraName is empty when it has no camera to shoot
// through.
type ShotView struct {
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Frame          int             `json:"frame"`
	CameraObjectID string          `json:"camera_object_id"`
	CameraName     string          `json:"camera_name"`
	CastRefs       []CastReference `json:"cast_refs,omitempty"`
	VariantOf      string          `json:"variant_of,omitempty"`
	VariantKind    string          `json:"variant_kind,omitempty"`
}

// ObjectView is one object as the assistant reads it. A brief listing carries
// only the id, name, kind, parent and position.
type ObjectView struct {
	WorldPosition *[3]float64             `json:"world_position_m,omitempty"`
	Tracking      *Tracking               `json:"tracking,omitempty"`
	BoneLinks     []BoneLink              `json:"bone_links,omitempty"`
	ID            string                  `json:"id"`
	Name          string                  `json:"name"`
	Kind          string                  `json:"kind"`
	ParentID      *string                 `json:"parent_id"`
	Position      []float64               `json:"position,omitempty"`
	Transform     *Transform              `json:"transform,omitempty"`
	Visible       *bool                   `json:"visible,omitempty"`
	Locked        *bool                   `json:"locked,omitempty"`
	Builtin       string                  `json:"builtin,omitempty"`
	Params        map[string]any          `json:"params,omitempty"`
	Model         *ModelView              `json:"model,omitempty"`
	MaterialSlots map[string]MaterialSlot `json:"material_slots,omitempty"`
	// Slots are a builtin's slots when a face assignment adds to its main.
	Slots  []creativecontent.Slot `json:"slots,omitempty"`
	Light  *LightView             `json:"light,omitempty"`
	Camera *Camera                `json:"camera,omitempty"`
	Volume *Volume                `json:"volume,omitempty"`
	// Pose is a model instance's pose (data: 场景文档「姿态」): the base pose,
	// or at a frame the pose that frame shows, as the scene read is evaluated.
	Pose Pose `json:"pose,omitempty"`
	// Animated lists the properties with keyframes (data: 场景时间线).
	Animated  []string           `json:"animated,omitempty"`
	Animation map[string]Channel `json:"animation,omitempty"`
}

// LightView is a light with whether it casts shadows on surfaces: on, off,
// or over_budget when cast_shadow is on but the shadow maps ran out.
type LightView struct {
	Light
	Shadow string `json:"shadow"`
}

// ModelView is a placed model: its revision and what was baked, never its
// code (read_scene's include_code asks for that). An imported model has
// neither code nor parameters; a built-in one has its catalog ID instead of a
// revision.
type ModelView struct {
	ContentRevisionID string                 `json:"content_revision_id,omitempty"`
	Builtin           string                 `json:"builtin,omitempty"`
	Usable            bool                   `json:"usable"`
	Imported          bool                   `json:"imported,omitempty"`
	Merged            bool                   `json:"merged,omitempty"`
	SourceCount       int                    `json:"source_count,omitempty"`
	NameHint          string                 `json:"name_hint,omitempty"`
	Params            map[string]any         `json:"params,omitempty"`
	ParamsSchema      map[string]paramSpec   `json:"params_schema,omitempty"`
	BoundsM           *creativeglb.Bounds    `json:"bounds_m,omitempty"`
	Triangles         int                    `json:"triangles,omitempty"`
	Slots             []creativecontent.Slot `json:"slots,omitempty"`
	// UV is whether every mesh has UVs, absent when the model predates it;
	// UVFallbackSlots are the slots mapped by uv that show triplanar since
	// it has none.
	UV              *bool             `json:"uv,omitempty"`
	UVFallbackSlots []string          `json:"uv_fallback_slots,omitempty"`
	Rig             *ModelRigView     `json:"rig,omitempty"`
	Anchors         []ModelAnchorView `json:"anchors,omitempty"`
}

// ModelRigView summarizes a skinned model's skeleton for read_scene.
type ModelRigView struct {
	Kind                string   `json:"kind"`
	HasFingers          *bool    `json:"has_fingers,omitempty"`
	MissingOptional     []string `json:"missing_optional,omitempty"`
	JointCount          int      `json:"joint_count,omitempty"`
	SkeletonFingerprint string   `json:"skeleton_fingerprint,omitempty"`
}

// ModelAnchorView is one model anchor (`anchor:<id>`) in local and world metres.
type ModelAnchorView struct {
	ID     string     `json:"id"`
	LocalM [3]float64 `json:"local_m"`
	WorldM [3]float64 `json:"world_m"`
}

const anchorCoordScale = 1e4

func isFingerBone(bone string) bool {
	side := strings.TrimPrefix(strings.TrimPrefix(bone, "left"), "right")
	if side == bone {
		return false
	}
	for _, digit := range []string{"Thumb", "Index", "Middle", "Ring", "Little"} {
		if strings.HasPrefix(side, digit) {
			return true
		}
	}
	return false
}

var humanoidOptionalNonFingerBones = func() []string {
	var out []string
	for _, b := range humanoidBones {
		if !slices.Contains(requiredBones, b) && !isFingerBone(b) {
			out = append(out, b)
		}
	}
	return out
}()

func modelRigView(m *creativeglb.Manifest, rig *Rig) *ModelRigView {
	if m == nil || m.Skeleton == nil {
		return nil
	}
	if rig != nil && len(rig.Humanoid) > 0 {
		hasFingers := false
		for bone := range rig.Humanoid {
			if isFingerBone(bone) {
				hasFingers = true
				break
			}
		}
		var missing []string
		for _, bone := range humanoidOptionalNonFingerBones {
			if _, ok := rig.Humanoid[bone]; !ok {
				missing = append(missing, bone)
			}
		}
		return &ModelRigView{
			Kind:            rigHumanoid,
			HasFingers:      &hasFingers,
			MissingOptional: missing,
		}
	}
	return &ModelRigView{
		Kind:                rigSkeleton,
		JointCount:          len(m.Skeleton.Joints),
		SkeletonFingerprint: m.Skeleton.Fingerprint,
	}
}

func roundVec3(v [3]float64, scale float64) [3]float64 {
	var out [3]float64
	for i, x := range v {
		r := math.Round(x*scale) / scale
		if r == 0 {
			r = 0 // no -0
		}
		out[i] = r
	}
	return out
}

func modelAnchorViews(anchors []creativeglb.Anchor, world *lookAtScene, objectID string) []ModelAnchorView {
	if len(anchors) == 0 {
		return nil
	}
	w := identity4()
	if world != nil {
		if m, ok := world.worldMatrix(objectID); ok {
			w = m
		}
	}
	out := make([]ModelAnchorView, 0, len(anchors))
	for _, a := range anchors {
		wp := w.apply(vec3(a.Position))
		out = append(out, ModelAnchorView{
			ID:     a.ID,
			LocalM: roundVec3(a.Position, anchorCoordScale),
			WorldM: roundVec3(wp, anchorCoordScale),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// placedModel is a model revision as a write transaction reads it.
type placedModel struct {
	contentID string
	payload   ModelPayload
	usable    bool
}

func placedModelsInTx(ctx context.Context, tx store.TxAccountScope, ids []string) (map[string]placedModel, error) {
	out := make(map[string]placedModel, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	batch, err := creativecontent.ReadDisplayBatchInTx(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		res := batch[id]
		m := placedModel{contentID: res.Revision.ContentID}
		if p, ok := completeModel(res.Revision); res.Err == nil && ok {
			m.payload, m.usable = p, true
		}
		out[id] = m
	}
	return out, nil
}

// objectView is an object in detail; shadows are the scene's shadowStates and
// world is the full-scene hierarchy evaluated at the read frame.
func objectView(o Object, models map[string]placedModel, shadows map[string]string, world *lookAtScene) ObjectView {
	v := ObjectView{ID: o.ID, Name: o.Name, Kind: o.Kind, ParentID: o.ParentID, Tracking: o.Tracking, BoneLinks: o.BoneLinks, MaterialSlots: o.MaterialSlots, Camera: o.Camera, Volume: o.Volume, Pose: o.Pose}
	if o.Light != nil {
		v.Light = &LightView{Light: *o.Light, Shadow: shadows[o.ID]}
		if f := o.Light.Fixture; f != nil && f.Profile != nil {
			summary := *f
			summary.Profile = nil
			v.Light.Fixture = &summary
		}
	}
	t, visible, locked := o.Transform, o.Visible, o.Locked
	v.Transform, v.Visible, v.Locked = &t, &visible, &locked
	if o.Primitive != nil {
		v.Builtin, v.Params = o.Primitive.Builtin, o.Primitive.Params
		if o.Primitive.Faces != nil {
			v.Slots = o.Primitive.Faces.effectiveSlots([]creativeglb.Slot{{ID: "main"}})
		}
	}
	if o.Model != nil && o.Model.Builtin != "" {
		mv := &ModelView{Builtin: o.Model.Builtin}
		if b, ok := builtinModels.byID[o.Model.Builtin]; ok {
			bounds := b.Manifest.Bounds
			mv.Usable, mv.NameHint, mv.BoundsM = true, b.Label, &bounds
			mv.Triangles, mv.Slots, mv.UV = b.Manifest.Triangles, (*Faces)(nil).effectiveSlots(b.Manifest.Slots), b.Manifest.UV
			if mv.UV != nil && !*mv.UV {
				mv.UVFallbackSlots = uvMappedSlots(o.MaterialSlots)
			}
			mv.Rig = modelRigView(&b.Manifest, b.Rig)
			mv.Anchors = modelAnchorViews(b.Manifest.Anchors, world, o.ID)
		}
		v.Model = mv
	} else if o.Model != nil {
		mv := &ModelView{ContentRevisionID: o.Model.ContentRevisionID}
		if m, ok := models[o.Model.ContentRevisionID]; ok && m.usable {
			bounds := m.payload.Manifest.Bounds
			mv.Usable, mv.NameHint, mv.BoundsM, mv.Imported, mv.Merged = true, m.payload.NameHint, &bounds, m.payload.Generator.Imported(), m.payload.Generator.Merged()
			if m.payload.Merge != nil {
				mv.SourceCount = m.payload.Merge.SourceCount
			}
			mv.Params, mv.ParamsSchema = m.payload.Generator.Params, m.payload.Generator.ParamsSchema
			mv.Triangles, mv.Slots = m.payload.Manifest.Triangles, m.payload.Faces.effectiveSlots(m.payload.Manifest.Slots)
			if mv.UV = m.payload.Manifest.UV; mv.UV != nil && !*mv.UV {
				mv.UVFallbackSlots = uvMappedSlots(o.MaterialSlots)
			}
			mv.Rig = modelRigView(&m.payload.Manifest, m.payload.Rig)
			mv.Anchors = modelAnchorViews(m.payload.Manifest.Anchors, world, o.ID)
		}
		v.Model = mv
	}
	return v
}

// uvMappedSlots are the slots whose textures are mapped by the model's UVs,
// sorted.
func uvMappedSlots(slots map[string]MaterialSlot) []string {
	var out []string
	for _, name := range slices.Sorted(maps.Keys(slots)) {
		if m := slots[name].Mapping; slots[name].Maps != nil && m != nil && m.Kind == mappingUV {
			out = append(out, name)
		}
	}
	return out
}

// timelineView describes the timeline when a shot or playback range exists.
func timelineView(s Scene) *TimelineView {
	if s.Timeline == nil || len(s.Timeline.Markers) == 0 && s.Timeline.Range == nil {
		return nil
	}
	idx := indexObjects(s.Objects)
	v := &TimelineView{Shots: make([]ShotView, 0, len(s.Timeline.Markers)), Range: s.Timeline.Range,
		Note: "分镜是时间线上的书签（id、name、frame、camera_object_id），不控制关键帧。animated 列有关键帧的属性，animation 给出具体关键帧。带 frame 按该帧求值读取（省略读基础值）；改指定分镜先从 timeline.shots 取其 frame 和机位，再用 edit_scene(frame=..., preserve_frames=[...]) 写入关键帧。"}
	for i, m := range s.Timeline.Markers {
		sv := ShotView{CastRefs: m.CastRefs, ID: m.ID, Name: markerTitle(*s.Timeline, i), Frame: m.Frame, CameraObjectID: m.CameraObjectID, VariantOf: m.VariantOf, VariantKind: m.VariantKind}
		if j, ok := idx[m.CameraObjectID]; ok && s.Objects[j].Kind == KindCamera {
			sv.CameraName = s.Objects[j].Name
			if label := *s.Objects[j].Camera.Label; label != "" {
				sv.CameraName = label
			}
			if sv.CameraName == "" {
				sv.CameraName = "摄像机"
			}
		}
		v.Shots = append(v.Shots, sv)
	}
	return v
}

// AgentReadInTx is read_scene: the scene in full, or in brief past 300
// objects unless object_ids narrows it; the code of up to three placed models;
// and what others changed since the conversation last wrote it. A result past
// MaxBytes drops code, then object animation keyframes, then top-level scene
// animation keyframes, then object details, then trailing objects, and says so.
func AgentReadInTx(ctx context.Context, tx store.TxAccountScope, in ReadInput) (SceneRead, error) {
	if in.Frame != nil && (*in.Frame < 0 || *in.Frame > maxFrame) {
		return SceneRead{}, invalid("frame 须在 0…%d 之间", maxFrame)
	}
	if len(in.ObjectIDs) > maxReadObjectIDs {
		return SceneRead{}, invalid("object_ids 最多 %d 个", maxReadObjectIDs)
	}
	if len(in.IncludeCode) > maxReadCode {
		return SceneRead{}, invalid("include_code 最多 %d 个模型修订", maxReadCode)
	}
	cur, err := creativedocument.ReadCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return SceneRead{}, err
	}
	if cur.Document.TrashedAt != nil {
		return SceneRead{}, creativedocument.ErrTrashed
	}
	stored, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return SceneRead{}, err
	}
	scene := stored
	if in.Frame != nil {
		scene = EvaluateAt(stored, *in.Frame)
	}
	evaluation := ""
	if slices.ContainsFunc(scene.Objects, func(o Object) bool { return len(o.BoneLinks) > 0 || !o.Tracking.empty() }) {
		switch {
		case in.Frame == nil:
			evaluation = "base_only"
		case in.ResolveBindings == nil:
			evaluation = "channels_only"
		default:
			scene, err = in.ResolveBindings(ctx, scene, *in.Frame)
			if err != nil {
				return SceneRead{}, err
			}
			evaluation = "resolved"
		}
	}
	// Compute full-scene world hierarchy before filtering by object_ids so
	// animated parents omitted from object_ids still contribute exact world_m.
	world := sceneWorld(scene.Objects)
	out := SceneRead{DocumentID: in.DocumentID, Title: cur.Title, Revision: cur.Revision,
		Environment: scene.Environment, Render: scene.Render, Sun: sunReport(scene.Environment.Sky), Moon: moonReport(scene.Environment.Sky), ObjectCount: len(scene.Objects), Objects: []ObjectView{},
		Animated: slices.Sorted(maps.Keys(stored.Animation)), Animation: stored.Animation, Timeline: timelineView(stored), AtFrame: in.Frame}
	out.BindingEvaluation = evaluation
	if evaluation == "channels_only" || evaluation == "base_only" {
		out.Note = "本次只返回原始通道，未求解骨骼关系。物件位置与挂点不能作为最终机位或接触依据。请使用支持骨骼的按帧读取。"
	}
	listed := scene.Objects
	if len(in.ObjectIDs) > 0 {
		idx := indexObjects(scene.Objects)
		listed = nil
		for _, id := range in.ObjectIDs {
			if i, ok := idx[id]; ok {
				listed = append(listed, scene.Objects[i])
			} else if !slices.Contains(out.Missing, id) {
				out.Missing = append(out.Missing, id)
			}
		}
	} else if len(scene.Objects) > maxReadObjects {
		out.Brief = true
		for _, o := range scene.Objects {
			out.Objects = append(out.Objects, ObjectView{ID: o.ID, Name: o.Name, Kind: o.Kind, ParentID: o.ParentID, Position: o.Transform.Position})
		}
		listed = nil
	}
	ids := modelRefs(listed)
	for _, id := range in.IncludeCode {
		if !slices.Contains(cur.Refs, id) {
			return SceneRead{}, invalid("模型修订 %s 不在这个场景里", id)
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	models, err := placedModelsInTx(ctx, tx, ids)
	if err != nil {
		return SceneRead{}, err
	}
	shadows := shadowStates(scene)
	storedIdx := indexObjects(stored.Objects)
	for _, o := range listed {
		v := objectView(o, models, shadows, world)
		if in.Frame != nil && evaluation != "channels_only" {
			if m, ok := world.worldMatrix(o.ID); ok {
				position := roundVec3(m.apply(vec3([]float64{0, 0, 0})), anchorCoordScale)
				v.WorldPosition = &position
			}
		}
		storedObj := stored.Objects[storedIdx[o.ID]]
		v.Animated = slices.Sorted(maps.Keys(storedObj.Animation))
		v.Animation = fixtureHints(storedObj.Animation)
		out.Objects = append(out.Objects, v)
	}
	code := map[string]string{}
	for _, id := range in.IncludeCode {
		m := models[id]
		if !m.usable {
			return SceneRead{}, modelUnavailable(id)
		}
		if !m.payload.Generator.Static() { // no code to give; its view says imported or merged
			code[id] = m.payload.Generator.Code
		}
	}
	if out.ChangesSinceLastWrite, err = ChangesSinceInTx(ctx, tx, in.DocumentID, in.ConversationRuns); err != nil {
		return SceneRead{}, err
	}
	if in.MaxBytes > 0 {
		err = out.fit(in.MaxBytes, code, in.IncludeCode, scene.Objects, len(in.ObjectIDs) > 0)
	} else if len(code) > 0 {
		out.Code = code
	}
	return out, err
}

// fit keeps a read within budget bytes: requested model code that fits first,
// then objects, dropping objects[].animation -> top-level animation -> object
// details -> trailing objects as needed.
func (r *SceneRead) fit(budget int, code map[string]string, order []string, all []Object, narrowed bool) error {
	size := func(v any) (int, error) {
		raw, err := json.Marshal(v)
		return len(raw), err
	}
	objects := r.Objects
	r.Objects = []ObjectView{}
	headerBytes := func() (int, error) {
		n, err := size(r)
		return n + 380, err // room for brief flag, omission count and notes
	}
	used, err := headerBytes()
	if err != nil {
		return err
	}
	for _, id := range order {
		if _, ok := code[id]; !ok {
			continue // an imported model, which has no code
		}
		n, err := size(map[string]string{id: code[id]})
		if err != nil {
			return err
		}
		if used+n > budget {
			r.CodeOmitted = append(r.CodeOmitted, id)
			continue
		}
		if r.Code == nil {
			r.Code = map[string]string{}
		}
		r.Code[id] = code[id]
		used += n
	}
	if len(r.CodeOmitted) > 0 {
		r.Note = "部分模型代码太长没有附上，一次只读一个模型的代码。"
	}
	take := func(list []ObjectView, base int) ([]ObjectView, error) {
		total := base
		for i, o := range list {
			n, err := size(o)
			if err != nil {
				return nil, err
			}
			if total+n+1 > budget {
				return list[:i], nil
			}
			total += n + 1
		}
		return list, nil
	}
	kept, err := take(objects, used)
	if err != nil {
		return err
	}
	animOmitted := false
	hasObjAnim := slices.ContainsFunc(objects, func(o ObjectView) bool { return len(o.Animation) > 0 })
	if len(kept) < len(objects) && hasObjAnim {
		stripped := make([]ObjectView, len(objects))
		for i, o := range objects {
			o.Animation = nil
			stripped[i] = o
		}
		objects = stripped
		animOmitted = true
		if kept, err = take(objects, used); err != nil {
			return err
		}
	}
	if (len(kept) < len(objects) || used > budget) && len(r.Animation) > 0 {
		r.Animation = nil
		animOmitted = true
		if used, err = headerBytes(); err != nil {
			return err
		}
		if kept, err = take(objects, used); err != nil {
			return err
		}
	}
	if animOmitted {
		r.Note = strings.TrimSpace(r.Note + " 部分关键帧数组太长已省略（已保留当前求值与 animated 通道清单）；缩小 object_ids 或用 read_scene(frame=...) 按需读取指定帧求值。")
	}
	if len(kept) < len(objects) && !narrowed && !r.Brief {
		brief := make([]ObjectView, 0, len(all))
		for _, o := range all {
			brief = append(brief, ObjectView{ID: o.ID, Name: o.Name, Kind: o.Kind, ParentID: o.ParentID, Position: o.Transform.Position})
		}
		r.Brief, objects = true, brief
		if kept, err = take(objects, used); err != nil {
			return err
		}
	}
	r.Objects = kept
	if r.OmittedObjects = len(objects) - len(kept); r.OmittedObjects > 0 {
		r.Note = strings.TrimSpace(r.Note + " 结果太长，后面的物件没有列出；用 object_ids 分批读取。")
	}
	return nil
}

// WriteConflict is an assistant write refused because someone else changed
// what it touches after its baseline. Revision is the new baseline; the
// summary says what happened in between.
type WriteConflict struct {
	Status       string          `json:"status"`
	Message      string          `json:"message"`
	Conflicts    []ConflictEntry `json:"conflicts"`
	More         int             `json:"more,omitempty"`
	ChangesSince ChangeSummary   `json:"changes_since"`
	Revision     int64           `json:"revision"`
	RetryJobID   string          `json:"retry_job_id,omitempty"`
}

// ConflictEntry is one unit that changed: an object's placement or content,
// or a scene-wide unit, with who changed it last and what it is now (null
// when the object is gone).
type ConflictEntry struct {
	ObjectID  string `json:"object_id,omitempty"`
	Unit      string `json:"unit,omitempty"`
	Name      string `json:"name"`
	Part      string `json:"part"`
	ChangedBy string `json:"changed_by"`
	Current   any    `json:"current"`
}

// othersChanges is who other than the run last changed each unit after a
// baseline; a whole restore counts for every unit.
type othersChanges struct {
	units map[string]creativedocument.HistoryRow
	whole *creativedocument.HistoryRow
}

func (o othersChanges) by(u string) (string, bool) {
	row, ok := o.units[u]
	switch {
	case o.whole != nil && (!ok || o.whole.Revision > row.Revision):
		return o.whole.ActorKind, true
	case ok:
		return row.ActorKind, true
	}
	return "", false
}

func othersSince(ctx context.Context, pages creativedocument.PageReader, documentID string, base int64, runID string) (othersChanges, error) {
	rows, err := creativedocument.History(ctx, pages, documentID, base, maxHistoryRows+1)
	if err != nil {
		return othersChanges{}, err
	}
	if len(rows) > maxHistoryRows {
		return othersChanges{}, invalid("第 %d 版之后的修订太多，请先用 read_scene 读取当前场景，按新的 revision 写入", base)
	}
	out := othersChanges{units: map[string]creativedocument.HistoryRow{}}
	for i, row := range rows {
		if row.RunID == runID && runID != "" {
			continue
		}
		if row.WholeRestore() {
			out.whole = &rows[i]
			continue
		}
		for _, u := range append(slices.Clone(row.Changed), row.Removed...) {
			out.units[u] = row
		}
	}
	return out, nil
}

// checkBaseline is the conflict a write of touched units based on base meets:
// units someone else than the run changed after base. It is nil when there is
// none. Writes of the run itself never conflict, so the baseline need not
// move past them.
func checkBaseline(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, base int64, runID string, touched []string) (*WriteConflict, error) {
	if base < 1 || base > cur.Revision {
		return nil, invalid("based_on_revision 须在 1 到当前修订 %d 之间", cur.Revision)
	}
	others, err := othersSince(ctx, tx, cur.Document.ID, base, runID)
	if err != nil {
		return nil, err
	}
	var hits []string
	for _, u := range touched {
		if _, ok := others.by(u); ok && !slices.Contains(hits, u) {
			hits = append(hits, u)
		}
	}
	if len(hits) == 0 {
		return nil, nil
	}
	c, err := describeConflict(ctx, tx, cur, base, runID, hits, others)
	return &c, err
}

var partLabels = map[bool]string{false: "摆放", true: "内容"}

// describeConflict words a conflict on units for the model: each unit with
// who changed it and its current state, the summary since base and the new
// baseline.
func describeConflict(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, base int64, runID string, units []string, others othersChanges) (WriteConflict, error) {
	now, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return WriteConflict{}, err
	}
	old, err := creativedocument.ReadAtInTx(ctx, tx, cur.Document.ID, TypeKey, base)
	if err != nil {
		return WriteConflict{}, err
	}
	before, err := decodeScene(old.Content.Payload)
	if err != nil {
		return WriteConflict{}, err
	}
	nowIdx, beforeIdx := indexObjects(now.Objects), indexObjects(before.Objects)
	models, err := placedModelsInTx(ctx, tx, modelRefs(now.Objects))
	if err != nil {
		return WriteConflict{}, err
	}
	out := WriteConflict{Status: "conflict", Conflicts: []ConflictEntry{}, Revision: cur.Revision}
	shadows := shadowStates(now)
	world := sceneWorld(now.Objects)
	sort.Strings(units)
	for _, u := range units {
		e := ConflictEntry{ChangedBy: "本次运行"}
		if actor, ok := others.by(u); ok {
			e.ChangedBy = actorLabel(actor)
		}
		if id, content, ok := objectOfUnit(u); ok {
			e.ObjectID, e.Part = id, partLabels[content]
			if i, ok := nowIdx[id]; ok {
				e.Name, e.Current = now.Objects[i].Name, objectView(now.Objects[i], models, shadows, world)
			} else if i, ok := beforeIdx[id]; ok {
				e.Name = before.Objects[i].Name
			}
		} else {
			e.Unit, e.Name, e.Part = u, unitLabels[u], unitLabels[u]
			switch u {
			case unitEnvironment:
				e.Current = now.Environment
			case unitRender:
				e.Current = now.Render
			case unitTimeline:
				e.Current = timelineView(now)
			case creativedocument.MetaUnit:
				e.Current = cur.Title
			}
		}
		if len(out.Conflicts) == maxConflictEntries {
			out.More++
			continue
		}
		out.Conflicts = append(out.Conflicts, e)
	}
	if out.ChangesSince, err = ChangesAfterInTx(ctx, tx, cur.Document.ID, base, runID); err != nil {
		return WriteConflict{}, err
	}
	out.Message = fmt.Sprintf("第 %d 版之后有人改了这些内容，这次没有写入。按它们现在的状态重新决定；再写入时 based_on_revision 用 %d。", base, cur.Revision)
	return out, nil
}

// EditInput is edit_scene's arguments with the run writing and the
// conversation's runs (revert_run's "previous").
type EditInput struct {
	DocumentID string
	RunID      string
	// Frame writes the batch's keyable fields into that timeline frame,
	// optionally anchoring PreserveFrames so their pre-edit samples stay put.
	Frame            *int
	PreserveFrames   []int
	BasedOn          int64
	Operations       []json.RawMessage
	ConversationRuns []string
	// ReadableImage says whether the run may use an image as a texture; it is
	// asked of images the scene does not reference yet.
	ReadableImage func(ctx context.Context, tx store.TxAccountScope, id string) (bool, error)
	// A new personal panorama requires direct access, never borrowed texture rights.
	ReadableHDRI func(ctx context.Context, tx store.TxAccountScope, id string) (bool, error)
	// ReadableAssembly authorizes and reads an assembly revision inside the
	// write transaction for place_assembly.
	ReadableAssembly func(ctx context.Context, tx store.TxAccountScope, id string) (AssemblyRead, error)
}

// EditResult is a written edit. WrittenRevision only reports what was
// written: it is never a baseline, since others may have written before it.
// Sun and Moon are the sun and moon references of an environment the edit
// wrote, so the assistant learns where they went without reading again.
type EditResult struct {
	WrittenRevision int64       `json:"written_revision"`
	ChangedObjects  []string    `json:"changed_objects"`
	ChangedCount    int         `json:"changed_count"`
	Sun             *SunReport  `json:"sun,omitempty"`
	Moon            *MoonReport `json:"moon,omitempty"`
	// FacesCleared are builtins whose face assignment a change of a topology
	// parameter cleared (data: 场景内置基础体「topology」).
	FacesCleared []string `json:"faces_cleared,omitempty"`
	// AddedShots are the ids of the shots add_shot made, in order.
	AddedShots          []string `json:"added_shots,omitempty"`
	RootObjectID        string   `json:"root_object_id,omitempty"`
	AddedObjectIDs      []string `json:"added_object_ids,omitempty"`
	AddedObjectsOmitted int      `json:"added_objects_omitted,omitempty"`
	// PosesCleared are the pose keys and bone channels a model change took off
	// because the new model cannot hold them (the receipt's poses_cleared,
	// Epic 修订 v11): for the assistant to tell the photographer.
	PosesCleared []PoseConflict `json:"poses_cleared,omitempty"`
}

// maxListedEntries bounds the lists an edit or revert result carries; counts
// say how many there were.
const maxListedEntries = 200

// RevertResult is a taken-back run: what was put back and what was left
// because someone else changed it since.
type RevertResult struct {
	WrittenRevision *int64          `json:"written_revision"`
	RunID           string          `json:"run_id"`
	Restored        []RevertedEntry `json:"restored"`
	RestoredCount   int             `json:"restored_count"`
	Skipped         []RevertedEntry `json:"skipped"`
	SkippedCount    int             `json:"skipped_count"`
}

type RevertedEntry struct {
	ObjectID string `json:"object_id,omitempty"`
	Unit     string `json:"unit,omitempty"`
	Name     string `json:"name"`
	Change   string `json:"change,omitempty"`
	Reason   string `json:"reason,omitempty"`
}

// opsNotForTheAssistant are scene command operations edit_scene leaves out:
// models come from write_model, and taking changes back is revert_run.
var opsNotForTheAssistant = map[string]string{
	"commit_model":    "模型用 write_model 写入",
	"replace_objects": "合并模型请由用户在编辑器中执行",
	"restore":         "撤回改动用 revert_run",
	"restore_units":   "撤回改动用 revert_run",
	"rename":          "不能改场景标题",
	"set_timeline":    "分镜用 add_shot、update_shot、remove_shot",
}

// opsOnTheObjectList all change the objects unit, which a revision changes
// once: the scene command would refuse a second one only after the batch has
// been resolved, with a reason that does not say what to do.
var opsOnTheObjectList = []string{"add_objects", "remove_objects", "reparent_objects", "place_assembly"}

// AgentEditInTx is edit_scene: scene operations checked against the
// baseline and written as the run, or a single revert_run. It returns an
// EditResult, a RevertResult or a *WriteConflict.
func AgentEditInTx(ctx context.Context, tx store.TxAccountScope, in EditInput) (any, error) {
	if in.RunID == "" || len(in.Operations) == 0 {
		return nil, creativeops.ErrValidation
	}
	if in.Frame != nil && (*in.Frame < 0 || *in.Frame > maxFrame) {
		return nil, invalid("frame 须在 0…%d 之间", maxFrame)
	}
	if len(in.PreserveFrames) > 0 && in.Frame == nil {
		return nil, invalid("preserve_frames 只能与 frame 一起使用")
	}
	var preserveFrames []int
	if in.Frame != nil && len(in.PreserveFrames) > 0 {
		seen := make(map[int]bool, len(in.PreserveFrames))
		for _, pf := range in.PreserveFrames {
			if pf < 0 || pf > maxFrame {
				return nil, invalid("preserve_frames 帧号须在 0…%d 之间", maxFrame)
			}
			if pf == *in.Frame || seen[pf] {
				continue
			}
			seen[pf] = true
			preserveFrames = append(preserveFrames, pf)
		}
		if len(preserveFrames) > maxMarkers {
			return nil, invalid("preserve_frames 最多 %d 项", maxMarkers)
		}
		slices.Sort(preserveFrames)
	}
	kinds := make([]string, len(in.Operations))
	onTheList := 0
	for i, raw := range in.Operations {
		var head struct {
			Op          string `json:"op"`
			Environment *struct {
				Sky Sky `json:"sky"`
			} `json:"environment"`
		}
		if json.Unmarshal(raw, &head) != nil || head.Op == "" {
			return nil, invalid("第 %d 个操作缺少 op", i+1)
		}
		if why, ok := opsNotForTheAssistant[head.Op]; ok {
			return nil, invalid("第 %d 个操作 %s 不可用：%s", i+1, head.Op, why)
		}
		if in.Frame != nil {
			switch head.Op {
			case "update_objects", "set_environment", "set_render":
			case "add_shot", "update_shot", "remove_shot":
				return nil, invalid("%s 只改分镜书签，不能与 frame 一起使用，请不带 frame 单独提交", head.Op)
			default:
				return nil, invalid("%s 是全局结构操作，不能与 frame 一起使用，请不带 frame 单独提交", head.Op)
			}
		}
		if in.Frame == nil && head.Op == "set_environment" && head.Environment != nil && head.Environment.Sky.Kind == "hdri" {
			if err := checkHDRISelection(head.Environment.Sky); err != nil {
				return nil, err
			}
		}
		if slices.Contains(opsOnTheObjectList, head.Op) {
			onTheList++
		}
		kinds[i] = head.Op
	}
	if slices.Contains(kinds, "revert_run") {
		if len(kinds) != 1 {
			return nil, invalid("revert_run 必须单独提交")
		}
		return agentRevertInTx(ctx, tx, in)
	}
	if in.BasedOn == 0 {
		return nil, invalid("缺少有效的 based_on_revision：先用 read_scene 读取这个场景，再传回它的 revision")
	}
	if onTheList > 1 {
		return nil, invalid("add_objects、remove_objects、reparent_objects 和 place_assembly 都改物件列表，一次修改里只能有其中一个：同类的条目合进一个操作（新分组和挂进它的物件写在同一个 reparent_objects 里，新物件在 add_objects 里直接写 parent_id），不同类的分次提交")
	}
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return nil, err
	}
	if cur.Document.TrashedAt != nil {
		return nil, creativedocument.ErrTrashed
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	if in.Operations, err = fillBuiltinMaterials(in.Operations); err != nil {
		return nil, err
	}
	if in.Operations, err = withDropIncompatiblePose(in.Operations); err != nil {
		return nil, err
	}
	if in.Operations, err = resolveSlots(ctx, tx, in.Operations, scene); err != nil {
		return nil, err
	}
	var placedRootID string
	if in.Operations, placedRootID, err = expandPlaceAssembly(ctx, tx, in, scene); err != nil {
		return nil, err
	}
	// World positions are evaluated at in.Frame so look_at aims at where objects
	// stand on that frame.
	shown := scene
	if in.Frame != nil {
		shown = EvaluateAt(scene, *in.Frame)
	}
	var addedObjects []string
	if in.Operations, addedObjects, err = prepareAgentObjects(in.Operations, scene); err != nil {
		return nil, err
	}
	if in.Operations, err = resolveReparent(in.Operations, shown); err != nil {
		return nil, err
	}
	if in.Operations, err = resolveLookAt(in.Operations, shown); err != nil {
		return nil, err
	}
	// Before the baseline check, so it covers every unit the keys touch.
	var added []string
	if in.Operations, added, err = expandShots(in.Operations, scene, shown, in.Frame, preserveFrames); err != nil {
		return nil, err
	}
	if in.Operations, err = completeAgentTransforms(in.Operations, scene); err != nil {
		return nil, err
	}
	if err := readableImages(ctx, tx, in, cur.Refs); err != nil {
		return nil, err
	}
	actor := creativedocument.Actor{Kind: "agent", RunID: &in.RunID}
	var touched []string
	if len(in.Operations) > 0 {
		touched, err = sceneType{}.Touched(ctx, tx, cur, actor, in.Operations)
		if err != nil {
			return nil, err
		}
	}
	conflict, err := checkBaseline(ctx, tx, cur, in.BasedOn, in.RunID, touched)
	if err != nil || conflict != nil {
		return conflict, err
	}
	if len(in.Operations) == 0 {
		if in.Frame != nil {
			return nil, invalid("第 %d 帧没有实际改动，请填写要修改的动画属性", *in.Frame)
		}
		return nil, invalid("没有实际改动，请填写要修改的属性")
	}
	expected := make(map[string]*creativeops.Revision, len(touched))
	for _, u := range touched {
		expected[u] = currentRev(cur.UnitRevs, u)
	}
	payload, err := json.Marshal(map[string]any{"document_id": in.DocumentID, "expected": expected, "operations": in.Operations})
	if err != nil {
		return nil, err
	}
	written, err := creativedocument.CommandInTx(ctx, tx, actor, payload)
	if err != nil {
		return nil, err
	}
	changed := changedObjects(append(slices.Clone(written.ChangedUnits), written.RemovedUnits...))
	listedAdded := addedObjects
	omittedAdded := 0
	if len(listedAdded) > maxListedEntries {
		omittedAdded = len(listedAdded) - maxListedEntries
		listedAdded = listedAdded[:maxListedEntries]
	}
	out := EditResult{
		WrittenRevision:     int64(written.Revision),
		ChangedObjects:      changed[:min(len(changed), maxListedEntries)],
		ChangedCount:        len(changed),
		AddedShots:          added,
		RootObjectID:        placedRootID,
		AddedObjectIDs:      listedAdded,
		AddedObjectsOmitted: omittedAdded,
	}
	if raw, ok := written.Extra["poses_cleared"]; ok {
		if err := json.Unmarshal(raw, &out.PosesCleared); err != nil {
			return nil, err
		}
	}
	if out.FacesCleared, err = clearedFaces(ctx, tx, in.DocumentID, scene, in.Operations); err != nil {
		return nil, err
	}
	if sky := writtenSky(in.Operations); sky != nil {
		out.Sun, out.Moon = sunReport(*sky), moonReport(*sky)
	}
	return out, nil
}

// readableImages refuses an edit that brings in an image the run may not
// read. An image the scene already references needs no asking: copying a
// texture from one slot to another uses nothing new.
func readableImages(ctx context.Context, tx store.TxAccountScope, in EditInput, refs []string) error {
	// Only operations writing slots or the sky, at their places in the request;
	// one that does not decode is the scene command's to report.
	ops := make([]sceneOp, len(in.Operations))
	for i, raw := range in.Operations {
		var head struct {
			Op string `json:"op"`
		}
		if json.Unmarshal(raw, &head) != nil || head.Op != "add_objects" && head.Op != "update_objects" && head.Op != "set_environment" {
			continue
		}
		op, err := decodeOp(raw)
		if err != nil {
			return nil
		}
		ops[i] = op
	}
	if u, ok := opHDRIUse(ops); ok && !slices.Contains(refs, u.image) {
		if err := requireAgentHDRI(ctx, tx, in, u); err != nil {
			return err
		}
	}
	if in.ReadableImage == nil {
		return nil
	}
	asked := map[string]bool{}
	for _, u := range opImageUses(ops) {
		if asked[u.image] || slices.Contains(refs, u.image) {
			continue
		}
		asked[u.image] = true
		readable, err := in.ReadableImage(ctx, tx, u.image)
		if err != nil {
			return err
		}
		if !readable {
			return &creativeops.FieldError{Err: ErrImageUnavailable, Op: u.op, Path: u.path, ContentRevisionID: u.image,
				Message: fmt.Sprintf("图片 %s 这一轮读不到，不能用作贴图：它不在画布上、不在对话里，也不在已授权的资产库或你读到的材质、模型里（或已撤销授权）。请创作者把图片放到画布或发到对话里", u.image)}
		}
	}
	return nil
}

// writtenSky is the sky, completed, that the last set_environment of a
// written edit stored; nil when the edit left the environment.
func writtenSky(ops []json.RawMessage) *Sky {
	for i := len(ops) - 1; i >= 0; i-- {
		var op setEnvironmentOp
		if json.Unmarshal(ops[i], &op) != nil || op.Op != "set_environment" || op.Environment == nil {
			continue
		}
		if completeSky(&op.Environment.Sky) != nil {
			return nil
		}
		return &op.Environment.Sky
	}
	return nil
}

func changedObjects(units []string) []string {
	out := []string{}
	for _, u := range units {
		if id, _, ok := objectOfUnit(u); ok && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// revertRunOp is edit_scene's revert_run: a run of this conversation
// ("previous" for the last one before this that wrote the scene), and
// optionally only some of the objects it changed.
type revertRunOp struct {
	Op        string   `json:"op"`
	RunID     string   `json:"run_id"`
	ObjectIDs []string `json:"object_ids,omitempty"`
}

var blockedReasons = map[string]string{
	BlockedByOthers:       "之后被%s改过",
	BlockedByWholeRestore: "之后%s把整个场景恢复过",
	BlockedHierarchy:      "层级调整不能单独恢复",
}

// agentRevertInTx puts back what a run changed, the way the photographer's
// 撤销本轮 does: entries someone else changed since are skipped and said so,
// never overwritten.
func agentRevertInTx(ctx context.Context, tx store.TxAccountScope, in EditInput) (RevertResult, error) {
	var op revertRunOp
	if err := decodeInput(in.Operations[0], &op); err != nil {
		return RevertResult{}, err
	}
	if len(op.ObjectIDs) > maxBatchItems {
		return RevertResult{}, invalid("object_ids 最多 %d 个", maxBatchItems)
	}
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return RevertResult{}, err
	}
	if cur.Document.TrashedAt != nil {
		return RevertResult{}, creativedocument.ErrTrashed
	}
	runID := op.RunID
	switch {
	case runID == "previous":
		var earlier []string
		for _, r := range in.ConversationRuns {
			if r != in.RunID {
				earlier = append(earlier, r)
			}
		}
		if runID, err = creativedocument.LastRunWriter(ctx, tx, in.DocumentID, earlier); err != nil {
			return RevertResult{}, err
		}
		if runID == "" {
			return RevertResult{}, invalid("本会话之前的运行没有改过这个场景")
		}
	case runID != in.RunID && !slices.Contains(in.ConversationRuns, runID):
		return RevertResult{}, invalid("run_id 须是本会话的运行，或写 previous")
	}
	selected := func(t ChangeTarget) bool {
		return len(op.ObjectIDs) == 0 || t.Kind == "object" && slices.Contains(op.ObjectIDs, t.ObjectID)
	}
	set, err := runChangesFor(ctx, tx, func(revision int64) (creativedocument.Current, error) {
		return creativedocument.ReadAtInTx(ctx, tx, in.DocumentID, TypeKey, revision)
	}, in.DocumentID, runID, selected)
	if err != nil {
		return RevertResult{}, err
	}
	out := RevertResult{RunID: runID, Restored: []RevertedEntry{}, Skipped: []RevertedEntry{}}
	seen := map[string]bool{}
	for _, e := range set.Entries {
		if !selected(e.Target) {
			continue
		}
		seen[e.Target.ObjectID] = true
		entry := RevertedEntry{ObjectID: e.Target.ObjectID, Unit: e.Target.Unit, Name: e.Name, Change: e.Change}
		if e.Blocked != nil {
			reason := blockedReasons[e.Blocked.Reason]
			if strings.Contains(reason, "%s") {
				reason = fmt.Sprintf(reason, actorLabel(e.Blocked.ActorKind))
			}
			entry.Reason = reason
			out.Skipped = append(out.Skipped, entry)
			continue
		}
		out.Restored = append(out.Restored, entry)
	}
	for _, id := range op.ObjectIDs {
		if !seen[id] {
			seen[id] = true
			out.Skipped = append(out.Skipped, RevertedEntry{ObjectID: id, Name: id, Reason: "这次运行没有改过它"})
		}
	}
	actor := creativedocument.Actor{Kind: "agent", RunID: &in.RunID}
	revs := cur.UnitRevs
	for _, batch := range set.UndoAll {
		// Batches take disjoint units but may share the object list, which an
		// earlier batch moves on; the document is locked, so now is what counts.
		expected := make(map[string]*creativeops.Revision, len(batch.Expected))
		for u := range batch.Expected {
			expected[u] = currentRev(revs, u)
		}
		payload, err := json.Marshal(map[string]any{"document_id": in.DocumentID, "expected": expected,
			"operations": []any{map[string]any{"op": "restore_units", "from_revision": batch.FromRevision, "units": batch.Units}}})
		if err != nil {
			return RevertResult{}, err
		}
		written, err := creativedocument.CommandInTx(ctx, tx, actor, payload)
		if err != nil {
			return RevertResult{}, err
		}
		r := int64(written.Revision)
		out.WrittenRevision = &r
		head, err := creativedocument.ReadHeadInTx(ctx, tx, in.DocumentID, TypeKey)
		if err != nil {
			return RevertResult{}, err
		}
		revs = head.UnitRevs
	}
	out.RestoredCount, out.SkippedCount = len(out.Restored), len(out.Skipped)
	out.Restored, out.Skipped = out.Restored[:min(len(out.Restored), maxListedEntries)], out.Skipped[:min(len(out.Skipped), maxListedEntries)]
	return out, nil
}

// JobConflictInTx words a bake or solve_pose job that failed on a conflict for
// the run that asked for it, from the baseline its call was based on: what
// changed, the new baseline, and for bakes the job to retry with.
func JobConflictInTx(ctx context.Context, tx store.TxAccountScope, job Job, failure JobFailure, base int64) (WriteConflict, error) {
	if job.RunID == nil {
		return WriteConflict{}, creativeops.ErrValidation
	}
	cur, err := creativedocument.ReadCurrentInTx(ctx, tx, job.DocumentID, TypeKey)
	if err != nil {
		return WriteConflict{}, err
	}
	if base <= 0 && job.Kind == KindSolvePose {
		var req SolvePoseRequest
		if json.Unmarshal(job.Request, &req) == nil && req.FrozenSceneRevision > 0 {
			base = req.FrozenSceneRevision
		}
	}
	base = min(max(base, 1), cur.Revision)
	others, err := othersSince(ctx, tx, job.DocumentID, base, *job.RunID)
	if err != nil {
		return WriteConflict{}, err
	}
	units := make([]string, 0, len(failure.Conflicts))
	for _, c := range failure.Conflicts {
		units = append(units, c.Unit)
	}
	out, err := describeConflict(ctx, tx, cur, base, *job.RunID, units, others)
	if err != nil {
		return WriteConflict{}, err
	}
	if job.Kind == KindSolvePose {
		out.Message = fmt.Sprintf("提交修改期间，场景里你要改的内容已被他人更新，本次没有写入。按它们现在的状态重新决定；再写入时 based_on_revision 用 %d。", cur.Revision)
		return out, nil
	}
	out.RetryJobID = job.ID
	out.Message = fmt.Sprintf("烘焙期间这些内容被改过，模型没有写入。按它们现在的状态决定后，用 retry_job_id 重试即可写入，不用重新烘焙；based_on_revision 用 %d。", cur.Revision)
	return out, nil
}

// BakedModel is what write_model reports of a written model, the same facts
// read_asset gives of a library model.
type BakedModel = creativecontent.ManifestFacts

// BakedModelInTx reads a written model's manifest facts.
func BakedModelInTx(ctx context.Context, tx store.TxAccountScope, revisionID string) (BakedModel, error) {
	models, err := placedModelsInTx(ctx, tx, []string{revisionID})
	if err != nil {
		return BakedModel{}, err
	}
	m := models[revisionID]
	if !m.usable {
		return BakedModel{}, modelUnavailable(revisionID)
	}
	return creativecontent.ManifestFactsOf(m.payload.Manifest, rawFaces(m.payload.Faces)), nil
}

// BuiltinCatalog lists the builtin primitives for the assistant: each with
// its parameters, sorted, and the range and default each accepts, so the
// assistant writes valid values instead of learning them from refusals.
func BuiltinCatalog() string {
	keys := make([]string, 0, len(builtins))
	for k := range builtins {
		if k != "ground@1" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		spec := builtins[k]
		names := make([]string, 0, len(spec.Params))
		for n := range spec.Params {
			names = append(names, n)
		}
		sort.Strings(names)
		params := make([]string, len(names))
		for i, n := range names {
			params[i] = n + " " + spec.Params[n].hint()
		}
		parts = append(parts, fmt.Sprintf("%s %s(%s)", k, spec.Label, strings.Join(params, ",")))
	}
	return strings.Join(parts, "；")
}
