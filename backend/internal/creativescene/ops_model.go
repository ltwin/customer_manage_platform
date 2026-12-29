package creativescene

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// opEnv is what operations touching content need inside the command
// transaction. A nil tx means a pure replay with no content operations.
type opEnv struct {
	ctx      context.Context
	tx       store.TxAccountScope
	retain   creativedocument.Retain
	document string
	revision int64 // the revision this batch produces

	refs     map[string]creativecontent.Revision // commit_model / derive_model ref → new revision
	order    []string                            // refs in batch order
	held     map[string]bool                     // revisions the current snapshot references
	verified map[string]bool                     // existing revisions checked this batch

	// posesCleared is what set_instance_model's drop_incompatible_pose
	// removed, for the receipt.
	posesCleared []PoseConflict
}

// newOpEnv prepares the operations of a batch on cur; the batch produces the
// next revision.
func newOpEnv(ctx context.Context, tx store.TxAccountScope, retain creativedocument.Retain, cur creativedocument.Current) *opEnv {
	held := make(map[string]bool, len(cur.Refs))
	for _, id := range cur.Refs {
		held[id] = true
	}
	return &opEnv{ctx: ctx, tx: tx, retain: retain, document: cur.Document.ID, revision: cur.Revision + 1,
		refs: map[string]creativecontent.Revision{}, held: held, verified: map[string]bool{}}
}

// verifyExisting checks every existing model revision the batch points at.
// Revisions the current snapshot already references (copies of placed
// instances) are kept alive by its reference rows, under the document lock,
// so they are read together without row locks. New ones are locked one by
// one in sorted order, so concurrent batches take content locks in one order.
func (env *opEnv) verifyExisting(ops []sceneOp) error {
	seen := map[string]bool{}
	var held, fresh, lockRevs, baseContents []string
	add := func(m *ModelRef) {
		if m == nil || m.Ref != "" || m.ContentRevisionID == "" || seen[m.ContentRevisionID] {
			return
		}
		id := m.ContentRevisionID
		seen[id] = true
		if env.held[id] {
			held = append(held, id)
		} else {
			fresh = append(fresh, id)
			lockRevs = append(lockRevs, id)
		}
	}
	for _, op := range ops {
		switch o := op.(type) {
		case *addObjectsOp:
			for i := range o.Objects {
				if o.Objects[i].Kind == KindModelInstance {
					add(o.Objects[i].Model)
				}
			}
		case *replaceObjectsOp:
			for i := range o.AddObjects {
				if o.AddObjects[i].Kind == KindModelInstance {
					add(o.AddObjects[i].Model)
				}
			}
		case *setInstanceModelOp:
			add(&o.Model)
		case *commitModelOp:
			if o.BaseContentID != "" {
				baseContents = append(baseContents, o.BaseContentID)
			}
		case *deriveModelOp:
			add(&ModelRef{ContentRevisionID: o.FromRevisionID})
			// deriveModelOp.apply always calls usableModel(FromRevisionID)
			// even when the scene already held it, so pre-lock its content.
			if o.FromRevisionID != "" {
				lockRevs = append(lockRevs, o.FromRevisionID)
			}
			if o.BaseContentID != "" {
				baseContents = append(baseContents, o.BaseContentID)
			}
		}
	}
	// Also pre-lock creative_contents for any fresh texture images referenced
	// by this batch so Phase 1 locks all content rows before any revision lock.
	for _, u := range opImageUses(ops) {
		if !env.held[u.image] {
			lockRevs = append(lockRevs, u.image)
		}
	}
	// Phase 1: lock all creative_contents rows involved in this batch in
	// ascending content_id order before any RequireUsable revision lock.
	if err := lockContentsInOrder(env.ctx, env.tx, lockRevs, baseContents...); err != nil {
		return err
	}
	if len(held) > 0 {
		batch, err := creativecontent.ReadDisplayBatchInTx(env.ctx, env.tx, held)
		if err != nil {
			return err
		}
		for _, id := range held {
			res := batch[id]
			if _, ok := completeModel(res.Revision); res.Err != nil || !ok {
				return modelUnavailable(id)
			}
			env.verified[id] = true
		}
	}
	sort.Strings(fresh)
	for _, id := range fresh {
		if err := requireModel(env.ctx, env.tx, id); err != nil {
			return err
		}
		env.verified[id] = true
	}
	return nil
}

// lockContentsInOrder resolves revision IDs to their parent creative_contents
// rows without locking, merges any explicit content IDs, sorts and compacts
// them, and locks each creative_contents row FOR UPDATE in ascending order.
// Taking all content locks before any creative_content_revisions lock prevents
// AB-BA deadlocks across Command, SaveAssemblyToLibrary, and media GC.
func lockContentsInOrder(ctx context.Context, tx store.TxAccountScope, revIDs []string, extraContentIDs ...string) error {
	var validRevs []string
	for _, id := range revIDs {
		if revisionIDPattern.MatchString(id) {
			validRevs = append(validRevs, id)
		}
	}
	slices.Sort(validRevs)
	validRevs = slices.Compact(validRevs)

	var contentIDs []string
	if len(validRevs) > 0 {
		rows, err := tx.Query(ctx, "creative_content_revisions", "content_id", "id=ANY($2)", validRevs)
		if err != nil {
			return err
		}
		for rows.Next() {
			var cid string
			if err := rows.Scan(&cid); err != nil {
				rows.Close()
				return err
			}
			contentIDs = append(contentIDs, cid)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
	}
	for _, cid := range extraContentIDs {
		if cid != "" {
			contentIDs = append(contentIDs, cid)
		}
	}
	slices.Sort(contentIDs)
	contentIDs = slices.Compact(contentIDs)
	for _, cid := range contentIDs {
		var got string
		err := tx.QueryRowForUpdate(ctx, "creative_contents", "id", "id=$2", cid).Scan(&got)
		if errors.Is(err, store.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// resolve turns {ref} into the revision committed earlier in the batch and
// checks {content_revision_id} and {builtin}; afterwards m holds only a
// revision id or a built-in model's ID.
func (env *opEnv) resolve(m *ModelRef) error {
	switch {
	case m.Builtin != "" && (m.Ref != "" || m.ContentRevisionID != ""):
		return invalid("model 只能写 ref、content_revision_id 或 builtin 其中之一")
	case m.Builtin != "":
		if _, ok := builtinModels.byID[m.Builtin]; !ok {
			return builtinModelUnavailable(m.Builtin)
		}
		return nil
	case m.Ref != "" && m.ContentRevisionID != "":
		return invalid("model 只能写 ref 或 content_revision_id 其中之一")
	case m.Ref != "":
		r, ok := env.refs[m.Ref]
		if !ok {
			return invalid("model 引用的 ref %q 没有在它之前的 commit_model 或 derive_model 中定义", m.Ref)
		}
		*m = ModelRef{ContentRevisionID: r.ID}
		return nil
	case m.ContentRevisionID == "":
		return invalid("model 缺少 content_revision_id 或 ref")
	case !env.verified[m.ContentRevisionID]:
		if err := requireModel(env.ctx, env.tx, m.ContentRevisionID); err != nil {
			return err
		}
		env.verified[m.ContentRevisionID] = true
	}
	return nil
}

// finish requires every committed model to stay referenced by the resulting
// scene s, so a commit never creates content the snapshot does not hold (the
// document layer would report that as a type contract violation), and returns
// the receipt's models.
func (env *opEnv) finish(s Scene) (map[string]json.RawMessage, error) {
	out := map[string]json.RawMessage{}
	if len(env.posesCleared) > 0 {
		list := slices.Clone(env.posesCleared)
		slices.SortStableFunc(list, func(a, b PoseConflict) int {
			return cmp.Or(strings.Compare(a.ObjectID, b.ObjectID), strings.Compare(a.Key, b.Key))
		})
		raw, err := json.Marshal(list)
		if err != nil {
			return nil, err
		}
		out["poses_cleared"] = raw
	}
	if len(env.refs) == 0 {
		if len(out) == 0 {
			return nil, nil
		}
		return out, nil
	}
	type committed struct {
		ContentID         string `json:"content_id"`
		ContentRevisionID string `json:"content_revision_id"`
	}
	inScene := map[string]bool{}
	for _, id := range modelRefs(s.Objects) {
		inScene[id] = true
	}
	models := make(map[string]committed, len(env.refs))
	for _, ref := range env.order {
		r := env.refs[ref]
		if !inScene[r.ID] {
			return nil, invalid("%s 写入的模型没有被场景中的物件引用", ref)
		}
		models[ref] = committed{ContentID: r.ContentID, ContentRevisionID: r.ID}
	}
	raw, err := json.Marshal(models)
	if err != nil {
		return nil, err
	}
	out["models"] = raw
	return out, nil
}

// commitModelOp writes the complete form of a model from two consumed staged
// uploads: the GLB (whose staged form carries the server's manifest) and a PNG
// thumbnail. It changes no scene unit; a later operation places the model.
type commitModelOp struct {
	Op                string               `json:"op"`
	Ref               string               `json:"ref"`
	GLBUploadID       string               `json:"glb_upload_id"`
	ThumbnailUploadID string               `json:"thumbnail_upload_id"`
	RawGenerator      json.RawMessage      `json:"generator"`
	Generator         Generator            `json:"-"`
	Manifest          creativeglb.Manifest `json:"manifest"`
	NameHint          string               `json:"name_hint,omitempty"`
	BaseContentID     string               `json:"base_content_id,omitempty"`
	Faces             *Faces               `json:"faces,omitempty"`
	Merge             *ModelMerge          `json:"merge,omitempty"`
}

func (op *commitModelOp) touched(Scene, map[string]int) ([]string, error) { return nil, nil }

func (op *commitModelOp) checkGeneratorAndMerge() (Generator, error) {
	if op.Generator.Merged() {
		if !slices.Contains(mounts, op.Generator.Mount) {
			return Generator{}, invalid("mount 须为 floor、wall、ceiling 或 free")
		}
		if op.BaseContentID != "" {
			return Generator{}, invalid("合并的模型不能指定 base_content_id")
		}
		if op.Merge != nil && (op.Merge.SourceCount < 2 || op.Merge.SourceCount > maxObjects) {
			return Generator{}, invalid("merge.source_count 须在 2…%d 之间", maxObjects)
		}
		return Generator{Language: languageMerged, Mount: op.Generator.Mount}, nil
	}
	if op.Merge != nil {
		return Generator{}, invalid("只有合并的模型（language = merged）能携带 merge")
	}
	return checkGenerator(op.Generator)
}

func (op *commitModelOp) apply(env *opEnv, _ *Scene, _ *changeSet) error {
	if err := env.checkRef(op.Ref); err != nil {
		return err
	}
	if utf8.RuneCountInString(op.NameHint) > maxNameHintRunes {
		return invalid("name_hint 不能超过 %d 个字", maxNameHintRunes)
	}
	generator, err := op.checkGeneratorAndMerge()
	if err != nil {
		return err
	}
	ctx, tx := env.ctx, env.tx
	glb, glbStaged, err := lockStaged(ctx, tx, op.GLBUploadID, modelKind)
	if err != nil {
		return err
	}
	staged, ok := decodeModelPayload(glbStaged.Payload.Model)
	if glbStaged.Kind != modelKind || !ok || staged.Generator != nil {
		return invalid("上传 %s 不是模型", op.GLBUploadID)
	}
	thumb, thumbStaged, err := lockStaged(ctx, tx, op.ThumbnailUploadID, "image")
	if err != nil {
		return err
	}
	glbBlob, glbOK := original(glbStaged)
	thumbBlob, thumbOK := original(thumbStaged)
	if !glbOK || !thumbOK || thumbBlob.Mime != "image/png" {
		return invalid("缩略图须为 PNG 图片")
	}
	// Code and merged models carry no bones.
	if staged.Manifest.Skeleton != nil {
		if generator.Merged() {
			return invalid("合并的模型不能带骨骼：上传 %s 的 GLB 有 skins", op.GLBUploadID)
		}
		return invalid("代码模型不能带骨骼：上传 %s 的 GLB 有 skins", op.GLBUploadID)
	}
	if !op.Manifest.Matches(staged.Manifest) {
		return invalid("manifest 与上传的 GLB 不符")
	}
	if err := checkFaces(op.Faces, slotIDs(staged.Manifest), false); err != nil {
		return err
	}
	payload := ModelPayload{Format: "glb", Generator: &generator, Manifest: staged.Manifest, NameHint: op.NameHint, Faces: op.Faces, Merge: op.Merge}
	objects := []creativecontent.ObjectBinding{{Role: "original", BlobID: glbBlob.BlobID}, {Role: "thumbnail", BlobID: thumbBlob.BlobID}}
	if err := env.writeModel(op.Ref, payload, glbStaged.DeclarationID, op.BaseContentID, objects); err != nil {
		return err
	}
	if err := creativestaging.Consume(ctx, tx, glb, env.document, env.revision); err != nil {
		return err
	}
	return creativestaging.Consume(ctx, tx, thumb, env.document, env.revision)
}

// deriveModelOp writes a revision that differs from an existing one only in its
// face assignment (data: 模型内容「写入口」): the source's generator, manifest,
// name hint, import and rig, its GLB and thumbnail blobs reused, nothing
// uploaded or compiled. A library copy's or an import's materials and source
// stay with the library. A skinned source is refused: rigged models take no
// face assignment yet (Epic 修订 v7).
type deriveModelOp struct {
	Op             string `json:"op"`
	Ref            string `json:"ref"`
	FromRevisionID string `json:"from_revision_id"`
	Faces          *Faces `json:"faces"`
	BaseContentID  string `json:"base_content_id,omitempty"`
}

func (op *deriveModelOp) touched(Scene, map[string]int) ([]string, error) { return nil, nil }

func (op *deriveModelOp) apply(env *opEnv, _ *Scene, _ *changeSet) error {
	if err := env.checkRef(op.Ref); err != nil {
		return err
	}
	src, err := usableModel(env.ctx, env.tx, op.FromRevisionID)
	if err != nil {
		return err
	}
	p, _ := completeModel(src)
	if p.Manifest.Skeleton != nil {
		return invalid("带骨骼的模型 %s 不能做面级材质分配", op.FromRevisionID)
	}
	if err := checkFaces(op.Faces, slotIDs(p.Manifest), false); err != nil {
		return err
	}
	glbBlob, glbOK := mediaObject(src, "original")
	thumbBlob, thumbOK := mediaObject(src, "thumbnail")
	if !glbOK || !thumbOK {
		return modelUnavailable(src.ID)
	}
	payload := ModelPayload{Format: "glb", Generator: p.Generator, Manifest: p.Manifest, NameHint: p.NameHint, Faces: op.Faces, Import: p.Import, Merge: p.Merge, Rig: p.Rig}
	objects := []creativecontent.ObjectBinding{{Role: "original", BlobID: glbBlob.BlobID}, {Role: "thumbnail", BlobID: thumbBlob.BlobID}}
	return env.writeModel(op.Ref, payload, src.DeclarationID, op.BaseContentID, objects)
}

func (env *opEnv) checkRef(ref string) error {
	if !refPattern.MatchString(ref) {
		return invalid("ref %q 不合法", ref)
	}
	if _, dup := env.refs[ref]; dup {
		return invalid("ref %s 在本批中重复", ref)
	}
	return nil
}

// writeModel writes a complete model revision over the given blobs, as a new
// revision of base or, without one, as new content, and records it under ref.
func (env *opEnv) writeModel(ref string, payload ModelPayload, declaration, base string, objects []creativecontent.ObjectBinding) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	given := base
	if base != "" {
		// Lock the base content row first so isLibraryOwned cannot race
		// against a concurrent SaveAssemblyToLibrary holding it under READ COMMITTED.
		var kind string
		err := env.tx.QueryRowForUpdate(env.ctx, "creative_contents", "kind", "id=$2", base).Scan(&kind)
		if errors.Is(err, store.ErrNoRows) || err == nil && kind != modelKind {
			return invalid("base_content_id %s 不是本账号的模型", given)
		}
		if err != nil {
			return err
		}
		// A library copy, an imported model, or a model held by a live
		// assembly belongs to the library: an edit of an instance placed from
		// it forks, whoever makes it.
		copied, err := isLibraryOwned(env.ctx, env.tx, base)
		if err != nil {
			return err
		}
		if copied {
			base = ""
		}
	}
	draft := creativecontent.Draft{Kind: modelKind, DeclarationID: declaration, Payload: creativecontent.Payload{Model: raw}}
	r, err := creativecontent.WriteModelAndRetain(env.ctx, env.tx, draft, base, objects, env.retain)
	if base != "" && (errors.Is(err, creativecontent.ErrNotFound) || errors.Is(err, creativeops.ErrValidation)) {
		return invalid("base_content_id %s 不是本账号的模型", given)
	}
	if err != nil {
		return err
	}
	env.refs[ref] = r
	env.order = append(env.order, ref)
	return nil
}

// slotIDs are the slots a model's GLB has.
func slotIDs(m creativeglb.Manifest) []string {
	out := make([]string, len(m.Slots))
	for i, s := range m.Slots {
		out[i] = s.ID
	}
	return out
}

// isLibraryOwned reports whether a content belongs to the library: a library
// copy, an imported model (revisions carrying materials), or a model revision
// currently held by a non-deleted assembly (role='assembly_model'). Callers
// must hold the creative_contents row lock for contentID before checking.
func isLibraryOwned(ctx context.Context, tx store.TxAccountScope, contentID string) (bool, error) {
	return tx.Exists(ctx, "creative_content_revisions",
		`content_id=$2 AND (payload->'model' ? 'materials' OR EXISTS (
			SELECT 1 FROM creative_content_revision_refs r
			JOIN creative_content_revisions h ON h.account_id=r.account_id AND h.id=r.holder_revision_id
			WHERE r.account_id=$1 AND r.content_revision_id=creative_content_revisions.id
			  AND r.role='assembly_model' AND h.state<>'deleted'
		))`, contentID)
}

// lockStaged locks a staged upload of the given declared kind and reads the
// content revision it holds.
func lockStaged(ctx context.Context, tx store.TxAccountScope, uploadID, kind string) (creativestaging.Staged, creativecontent.Revision, error) {
	s, err := creativestaging.Lock(ctx, tx, uploadID)
	if errors.Is(err, creativestaging.ErrUnavailable) {
		return s, creativecontent.Revision{}, &UploadUnavailableError{UploadID: uploadID}
	}
	if err != nil {
		return s, creativecontent.Revision{}, err
	}
	if s.Kind != kind {
		return s, creativecontent.Revision{}, invalid("上传 %s 的类型须为 %s", uploadID, kind)
	}
	r, err := creativecontent.RequireUsable(ctx, tx, s.ContentRevisionID, "display")
	if errors.Is(err, creativecontent.ErrNotFound) || errors.Is(err, creativecontent.ErrUsageDenied) || errors.Is(err, creativecontent.ErrMissingRoot) {
		return s, creativecontent.Revision{}, &UploadUnavailableError{UploadID: uploadID}
	}
	return s, r, err
}

func original(r creativecontent.Revision) (creativecontent.MediaObject, bool) {
	return mediaObject(r, "original")
}

func mediaObject(r creativecontent.Revision, role string) (creativecontent.MediaObject, bool) {
	for _, m := range r.Media {
		if m.Role == role {
			return m, true
		}
	}
	return creativecontent.MediaObject{}, false
}

// setInstanceModelOp points model instances at another model revision. Only
// content units change, so moving the same object concurrently never
// conflicts. all_instances lists the instances explicitly: expanding them on
// the server would miss units for instances added concurrently.
// MaterialSlots, when given, replaces the instances' slots whole in the same
// content unit: swapping one base body for another takes the new one's
// materials (Epic 修订 v7).
type setInstanceModelOp struct {
	Op            string                   `json:"op"`
	ObjectID      string                   `json:"object_id"`
	Model         ModelRef                 `json:"model"`
	MaterialSlots *map[string]MaterialSlot `json:"material_slots,omitempty"`
	Scope         string                   `json:"scope,omitempty"`
	ObjectIDs     []string                 `json:"object_ids,omitempty"`
	// DropIncompatiblePose removes, from each target, the pose keys and bone
	// channels the new model cannot take (api: 场景模型命令, Epic revision
	// v11): a unit appears once a batch, so a separate update could not.
	DropIncompatiblePose bool `json:"drop_incompatible_pose,omitempty"`
}

func (op *setInstanceModelOp) checkScope() error {
	switch op.Scope {
	case "", "this":
		if len(op.ObjectIDs) != 0 {
			return invalid("只改当前实例时不能带 object_ids")
		}
	case "all_instances":
		if len(op.ObjectIDs) == 0 || len(op.ObjectIDs) > maxBatchItems || !slices.Contains(op.ObjectIDs, op.ObjectID) {
			return invalid("all_instances 须在 object_ids 中列出全部共用实例，并包含 object_id")
		}
	default:
		return invalid("scope 须为 this 或 all_instances")
	}
	return nil
}

// targets are the instances to change; with all_instances each must reference
// the same model as object_id in s.
func (op *setInstanceModelOp) targets(s Scene, byID map[string]int) ([]string, error) {
	instance := func(id string) (*Object, error) {
		i, ok := byID[id]
		if !ok {
			return nil, invalid("物件 %s 不存在", id)
		}
		if s.Objects[i].Kind != KindModelInstance || s.Objects[i].Model == nil {
			return nil, invalid("物件 %s 不是模型实例", id)
		}
		return &s.Objects[i], nil
	}
	base, err := instance(op.ObjectID)
	if err != nil {
		return nil, err
	}
	if op.Scope != "all_instances" {
		return []string{op.ObjectID}, nil
	}
	seen := make(map[string]bool, len(op.ObjectIDs))
	for _, id := range op.ObjectIDs {
		if seen[id] {
			return nil, invalid("物件 %s 在 object_ids 中出现了两次", id)
		}
		seen[id] = true
		o, err := instance(id)
		if err != nil {
			return nil, err
		}
		if *o.Model != *base.Model {
			return nil, invalid("物件 %s 与 %s 引用的不是同一个模型", id, op.ObjectID)
		}
	}
	return op.ObjectIDs, nil
}

func (op *setInstanceModelOp) touched(s Scene, byID map[string]int) ([]string, error) {
	ids, err := op.targets(s, byID)
	if err != nil {
		return nil, err
	}
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = contentUnit(id)
	}
	return out, nil
}

func (op *setInstanceModelOp) apply(env *opEnv, s *Scene, c *changeSet) error {
	byID := indexObjects(s.Objects)
	ids, err := op.targets(*s, byID)
	if err != nil {
		return err
	}
	model := op.Model
	if err := env.resolve(&model); err != nil {
		return err
	}
	var rigOf func(*ModelRef) poseRig
	if op.DropIncompatiblePose {
		refs := []*ModelRef{&model}
		for _, id := range ids {
			refs = append(refs, s.Objects[byID[id]].Model)
		}
		if rigOf, err = readPoseRigs(env.ctx, env.tx, refs); err != nil {
			return err
		}
	}
	for _, id := range ids {
		m := model
		o := &s.Objects[byID[id]]
		prev := o.Model
		o.Model = &m
		if op.MaterialSlots != nil {
			o.MaterialSlots = maps.Clone(*op.MaterialSlots)
		}
		if rigOf != nil {
			env.posesCleared = append(env.posesCleared, dropIncompatiblePose(o, prev, rigOf)...)
		}
		c.change(contentUnit(id))
	}
	return nil
}
