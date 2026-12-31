package creativescene

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	saveAssemblyOperationKey = "library.create_asset_from_scene_assembly"
	maxAssemblyObjects       = 500
	assemblyShearTolerance   = 1e-4
)

// SaveAssemblyInput is the payload of POST /creative/assets/from-scene-assembly.
type SaveAssemblyInput struct {
	Shot              *LibraryShot                    `json:"shot,omitempty"`
	Frame             int                             `json:"frame,omitempty"`
	DocumentID        string                          `json:"document_id"`
	ObjectIDs         []string                        `json:"object_ids"`
	ExpectedUnits     map[string]creativeops.Revision `json:"expected_units"`
	Origin            []float64                       `json:"origin,omitempty"`
	Mount             string                          `json:"mount,omitempty"`
	Bounds            *creativecontent.AssemblyBounds `json:"bounds"`
	ThumbnailUploadID string                          `json:"thumbnail_upload_id"`
	Target            creativelibrary.ImportTarget    `json:"target"`
}

// AssemblyPayload is payload.assembly of assembly content (data: 组合资产).
type AssemblyPayload struct {
	Mount       string                          `json:"mount"`
	Bounds      creativecontent.AssemblyBounds  `json:"bounds"`
	ContentHash string                          `json:"content_hash"`
	Objects     []AssemblyObject                `json:"objects"`
	Source      *creativecontent.AssemblySource `json:"source,omitempty"`
}

type canonicalAssembly struct {
	Mount   string                         `json:"mount"`
	Bounds  creativecontent.AssemblyBounds `json:"bounds"`
	Objects []AssemblyObject               `json:"objects"`
}

type AssemblyBinding struct {
	Mode         string       `json:"mode"`
	ActorLocalID string       `json:"actor_local_id"`
	Driver       *BoneSocket  `json:"driver,omitempty"`
	Targets      []BoneSocket `json:"targets,omitempty"`
}

type AssemblyObject struct {
	Binding       *AssemblyBinding        `json:"binding,omitempty"`
	LocalID       string                  `json:"local_id"`
	ParentLocalID *string                 `json:"parent_local_id"`
	Kind          string                  `json:"kind"`
	Name          string                  `json:"name"`
	Order         int                     `json:"order"`
	Transform     Transform               `json:"transform"`
	Visible       bool                    `json:"visible"`
	Locked        bool                    `json:"locked"`
	Primitive     *Primitive              `json:"primitive,omitempty"`
	Model         *ModelRef               `json:"model,omitempty"`
	MaterialSlots map[string]MaterialSlot `json:"material_slots,omitempty"`
	Pose          Pose                    `json:"pose,omitempty"`
	Light         *Light                  `json:"light,omitempty"`
	Camera        *AssemblyCamera         `json:"camera,omitempty"`
	Volume        *Volume                 `json:"volume,omitempty"`
}

// AssemblyCamera mirrors Camera with focus_local_id instead of focus_object_id.
type AssemblyCamera struct {
	FocalMM              *float64  `json:"focal_mm,omitempty"`
	SensorMM             []float64 `json:"sensor_mm,omitempty"`
	Aspect               *string   `json:"aspect,omitempty"`
	Near                 *float64  `json:"near,omitempty"`
	Far                  *float64  `json:"far,omitempty"`
	Label                *string   `json:"label,omitempty"`
	DepthOfField         *bool     `json:"depth_of_field,omitempty"`
	FStop                *float64  `json:"f_stop,omitempty"`
	Focus                *float64  `json:"focus,omitempty"`
	FocusLocalID         *string   `json:"focus_local_id,omitempty"`
	ISO                  *float64  `json:"iso,omitempty"`
	ShutterS             *float64  `json:"shutter_s,omitempty"`
	ExposureMode         *string   `json:"exposure_mode,omitempty"`
	ExposureCompensation *float64  `json:"exposure_compensation,omitempty"`
}

func toAssemblyCamera(c *Camera, oldToLocal map[string]string) *AssemblyCamera {
	if c == nil {
		return nil
	}
	focusLocal := ""
	if c.FocusObjectID != nil && *c.FocusObjectID != "" {
		if mapped, ok := oldToLocal[*c.FocusObjectID]; ok {
			focusLocal = mapped
		}
	}
	return &AssemblyCamera{
		FocalMM:              c.FocalMM,
		SensorMM:             c.SensorMM,
		Aspect:               c.Aspect,
		Near:                 c.Near,
		Far:                  c.Far,
		Label:                c.Label,
		DepthOfField:         c.DepthOfField,
		FStop:                c.FStop,
		Focus:                c.Focus,
		FocusLocalID:         &focusLocal,
		ISO:                  c.ISO,
		ShutterS:             c.ShutterS,
		ExposureMode:         c.ExposureMode,
		ExposureCompensation: c.ExposureCompensation,
	}
}

func fromAssemblyCamera(c *AssemblyCamera, localToID map[string]string) *Camera {
	if c == nil {
		return nil
	}
	focusObj := ""
	if c.FocusLocalID != nil && *c.FocusLocalID != "" {
		if mapped, ok := localToID[*c.FocusLocalID]; ok {
			focusObj = mapped
		}
	}
	return &Camera{
		FocalMM:              c.FocalMM,
		SensorMM:             c.SensorMM,
		Aspect:               c.Aspect,
		Near:                 c.Near,
		Far:                  c.Far,
		Label:                c.Label,
		DepthOfField:         c.DepthOfField,
		FStop:                c.FStop,
		Focus:                c.Focus,
		FocusObjectID:        &focusObj,
		ISO:                  c.ISO,
		ShutterS:             c.ShutterS,
		ExposureMode:         c.ExposureMode,
		ExposureCompensation: c.ExposureCompensation,
	}
}

func validateSaveAssemblyInput(in *SaveAssemblyInput) error {
	if in.Frame < 0 || in.Frame > maxFrame {
		return invalid("组合帧超出范围")
	}
	if in.DocumentID == "" || in.ThumbnailUploadID == "" {
		return invalid("缺少场景文档 ID 或缩略图上传 ID")
	}
	if len(in.ObjectIDs) == 0 {
		return invalid("object_ids 不能为空")
	}
	if len(in.ObjectIDs) > maxAssemblyObjects {
		return &creativedocument.LimitError{Limit: maxAssemblyObjects, Message: fmt.Sprintf("组合最多包含 %d 个物件", maxAssemblyObjects)}
	}
	seen := make(map[string]bool, len(in.ObjectIDs))
	for i, id := range in.ObjectIDs {
		if !objectIDPattern.MatchString(id) || seen[id] {
			return invalid("object_ids[%d] 不合法或重复", i)
		}
		seen[id] = true
	}
	if len(in.ExpectedUnits) == 0 {
		return invalid("expected_units 须包含 objects 及展开子树各物件的版本")
	}
	if rev, ok := in.ExpectedUnits[unitObjects]; !ok || rev < 1 {
		return invalid("expected_units 缺少合法的 objects 版本")
	}
	for unit, rev := range in.ExpectedUnits {
		if unit == "" || rev < 1 {
			return invalid("expected_units[%q] 版本不合法", unit)
		}
	}
	if err := validateAssemblyPlacement(in); err != nil {
		return err
	}
	return creativelibrary.ValidateImportTarget(in.Target)
}

func validateAssemblyPlacement(in *SaveAssemblyInput) error {
	if in.Mount == "" {
		in.Mount = "floor"
	} else if !slices.Contains(mounts, in.Mount) {
		return invalid("mount 须为 floor、wall、ceiling 或 free")
	}
	if len(in.Origin) != 0 {
		if len(in.Origin) != 3 {
			return invalid("origin 须为 3 个数字")
		}
		for _, v := range in.Origin {
			if !inRange(v, -maxPositionM, maxPositionM) {
				return invalid("origin 超出有效范围（±%d m）", maxPositionM)
			}
		}
	}
	if in.Bounds == nil {
		return invalid("缺少 bounds")
	}
	for k := range 3 {
		if !inRange(in.Bounds.Min[k], -maxPositionM, maxPositionM) || !inRange(in.Bounds.Max[k], -maxPositionM, maxPositionM) || in.Bounds.Min[k] > in.Bounds.Max[k] {
			return invalid("bounds 须为有限数值且 min <= max")
		}
	}
	return nil
}

func inRange(v, lo, hi float64) bool {
	return finite(v) && v >= lo && v <= hi
}

// SaveAssemblyToLibrary normalizes a selected scene subtree into an immutable
// assembly asset (api: 组合存入资产库). The scene is read without locking or
// producing a new scene revision.
func SaveAssemblyToLibrary(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	var in SaveAssemblyInput
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: saveAssemblyOperationKey, Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			in = SaveAssemblyInput{}
			if err := creativeops.Decode(raw, &in); err != nil {
				return err
			}
			return validateSaveAssemblyInput(&in)
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
			ctx, err := in.Shot.bind(ctx, in.DocumentID)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			return applySaveAssembly(ctx, tx, in)
		},
	}, c)
}

func applySaveAssembly(ctx context.Context, tx store.TxAccountScope, in SaveAssemblyInput) (creativeops.Outcome, error) {
	// 1. Lock library root and verify target groups/tags.
	if err := creativelibrary.ValidateImportTargetInTx(ctx, tx, in.Target); err != nil {
		return creativeops.Outcome{}, err
	}
	// 2. Read-only scene snapshot (never locks or modifies the scene).
	head, err := creativedocument.ReadHeadInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if head.TrashedAt != nil {
		return creativeops.Outcome{}, creativedocument.ErrTrashed
	}
	cur, err := creativedocument.ReadAtInTx(ctx, tx, in.DocumentID, TypeKey, head.Revision)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	// 3. Check expected_units["objects"] FIRST so structural concurrent edits
	// always return 409 creative_document_conflict instead of 400/404.
	if err := checkObjectsUnitVersion(cur.UnitRevs, in.ExpectedUnits[unitObjects]); err != nil {
		return creativeops.Outcome{}, err
	}

	// Freeze the channel values and only the active relation. Placement belongs
	// to the old parent, so fold it into the local transform before rebasing.
	scene = assemblyFrame(scene, in.Frame)
	// 4. Verify selected object_ids exist, compute topmost roots and expand subtree.
	byID := indexObjects(scene.Objects)
	for _, id := range in.ObjectIDs {
		if _, ok := byID[id]; !ok {
			return creativeops.Outcome{}, creativedocument.ErrNotFound
		}
	}
	childrenMap := buildSortedChildrenMap(scene.Objects)
	topmost, subtree := collectAssemblySubtree(scene.Objects, byID, childrenMap, in.ObjectIDs)
	if len(subtree) == 0 {
		return creativeops.Outcome{}, invalid("选区为空")
	}
	if len(subtree) > maxAssemblyObjects {
		return creativeops.Outcome{}, &creativedocument.LimitError{
			Limit:   maxAssemblyObjects,
			Message: fmt.Sprintf("组合最多包含 %d 个物件，当前选区展开后有 %d 个", maxAssemblyObjects, len(subtree)),
		}
	}

	// 5. Verify expected_units for every object in the expanded subtree.
	if err := checkSubtreeUnitVersions(cur.UnitRevs, in.ExpectedUnits, subtree); err != nil {
		return creativeops.Outcome{}, err
	}

	// 6. Validate builtin models, collect custom model revisions (<=300),
	// prune material_slots for all three geometry kinds, extract textures (<=64),
	// then lock models + textures in unified two-phase ascending order.
	prunedSlots, usedModels, usedTextures, err := verifyAssemblyResources(ctx, tx, subtree)
	if err != nil {
		return creativeops.Outcome{}, err
	}

	// 7. Normalize transforms, conditional single-group unwrap, remap IDs & focus,
	// quantize values, compute canonical content_hash, and check 512 KiB limit.
	payload, rawPayload, err := buildNormalizedAssemblyPayload(scene, in, cur.Revision, topmost, subtree, childrenMap, prunedSlots)
	if err != nil {
		return creativeops.Outcome{}, err
	}

	// 8. Dedup by content_hash (skipping unusable copies) before touching thumbnail upload.
	hits, err := creativelibrary.FindAssemblyAssetsInTx(ctx, tx, payload.ContentHash)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	reused, found, err := firstUsableAssembly(ctx, tx, hits)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	var result creativelibrary.AssetResult
	if found {
		result, err = creativelibrary.SaveRevisionInTx(ctx, tx, reused, in.Target)
		if err != nil {
			return creativeops.Outcome{}, err
		}
	} else {
		result, err = writeAssemblyAsset(ctx, tx, rawPayload, usedModels, usedTextures, in)
		if err != nil {
			return creativeops.Outcome{}, err
		}
	}
	return assetOutcome(result)
}

func checkObjectsUnitVersion(actual map[string]int64, expected creativeops.Revision) error {
	got, exists := actual[unitObjects]
	if exists && creativeops.Revision(got) == expected {
		return nil
	}
	c := creativedocument.Conflict{Unit: unitObjects, ExpectedRev: &expected}
	if exists {
		cur := creativeops.Revision(got)
		c.CurrentRev = &cur
	}
	return &creativedocument.ConflictError{Conflicts: []creativedocument.Conflict{c}}
}

func checkSubtreeUnitVersions(actual map[string]int64, expected map[string]creativeops.Revision, subtree []Object) error {
	var conflicts []creativedocument.Conflict
	for _, o := range subtree {
		for _, unit := range []string{placementUnit(o.ID), contentUnit(o.ID)} {
			exp, ok := expected[unit]
			if !ok {
				return invalid("expected_units 缺少单元 %s", unit)
			}
			got, exists := actual[unit]
			if !exists || creativeops.Revision(got) != exp {
				expCopy := exp
				c := creativedocument.Conflict{Unit: unit, ExpectedRev: &expCopy}
				if exists {
					cur := creativeops.Revision(got)
					c.CurrentRev = &cur
				}
				conflicts = append(conflicts, c)
			}
		}
	}
	if len(conflicts) > 0 {
		return &creativedocument.ConflictError{Conflicts: conflicts}
	}
	return nil
}

func buildSortedChildrenMap(objects []Object) map[string][]Object {
	children := make(map[string][]Object)
	for _, o := range objects {
		if o.ParentID != nil {
			children[*o.ParentID] = append(children[*o.ParentID], o)
		}
	}
	for k := range children {
		slices.SortFunc(children[k], compareObjectsDeterministically)
	}
	return children
}

func compareObjectsDeterministically(a, b Object) int {
	return cmp.Or(cmp.Compare(a.Order, b.Order), cmp.Compare(a.ID, b.ID))
}

func collectAssemblySubtree(objects []Object, byID map[string]int, childrenMap map[string][]Object, selectedIDs []string) (topmost, subtree []Object) {
	selected := make(map[string]bool, len(selectedIDs))
	for _, id := range selectedIDs {
		selected[id] = true
	}
	for _, id := range selectedIDs {
		o := objects[byID[id]]
		hasSelectedAnc := false
		for p := o.ParentID; p != nil; {
			if selected[*p] {
				hasSelectedAnc = true
				break
			}
			idx, ok := byID[*p]
			if !ok {
				break
			}
			p = objects[idx].ParentID
		}
		if !hasSelectedAnc {
			topmost = append(topmost, o)
		}
	}
	slices.SortFunc(topmost, compareObjectsDeterministically)

	visited := make(map[string]bool)
	var walk func(o Object)
	walk = func(o Object) {
		if visited[o.ID] {
			return
		}
		visited[o.ID] = true
		subtree = append(subtree, o)
		for _, ch := range childrenMap[o.ID] {
			walk(ch)
		}
	}
	for _, root := range topmost {
		walk(root)
	}
	return topmost, subtree
}

func collectAssemblyModels(subtree []Object) ([]string, error) {
	modelSeen := map[string]bool{}
	var modelRevIDs []string
	for _, o := range subtree {
		if o.Kind != KindModelInstance || o.Model == nil {
			continue
		}
		if o.Model.Builtin != "" {
			if _, ok := builtinModels.byID[o.Model.Builtin]; !ok {
				return nil, builtinModelUnavailable(o.Model.Builtin)
			}
			continue
		}
		if o.Model.ContentRevisionID == "" {
			return nil, invalid("物件 %s 缺少模型引用", o.ID)
		}
		if !modelSeen[o.Model.ContentRevisionID] {
			modelSeen[o.Model.ContentRevisionID] = true
			modelRevIDs = append(modelRevIDs, o.Model.ContentRevisionID)
		}
	}
	if len(modelRevIDs) > maxSceneModels {
		return nil, &creativedocument.LimitError{
			Limit:   maxSceneModels,
			Message: fmt.Sprintf("组合最多引用 %d 个不同模型，现有 %d 个", maxSceneModels, len(modelRevIDs)),
		}
	}
	return modelRevIDs, nil
}

func extractAssemblyTextureUses(subtree []Object, prunedSlots map[string]map[string]MaterialSlot) ([]imageUse, []string, error) {
	var texUses []imageUse
	for _, o := range subtree {
		if slots := prunedSlots[o.ID]; len(slots) > 0 {
			texUses = append(texUses, slotTextures(slots, -1, fmt.Sprintf("objects.%s.material_slots", o.ID))...)
		}
	}
	texRevIDs := usedImages(texUses)
	if len(texRevIDs) > maxSceneImages {
		return nil, nil, &creativedocument.LimitError{
			Limit:   maxSceneImages,
			Message: fmt.Sprintf("组合最多引用 %d 张不同贴图，现有 %d 张", maxSceneImages, len(texRevIDs)),
		}
	}
	return texUses, texRevIDs, nil
}

func lockAssemblyModelsAndTextures(
	ctx context.Context,
	tx store.TxAccountScope,
	modelRevIDs []string,
	texUses []imageUse,
	texRevIDs []string,
) (map[string]ModelPayload, error) {
	// Phase 1: lock creative_contents ascending by content_id.
	allRevs := make([]string, 0, len(modelRevIDs)+len(texRevIDs))
	allRevs = append(allRevs, modelRevIDs...)
	allRevs = append(allRevs, texRevIDs...)
	if err := lockContentsInOrder(ctx, tx, allRevs); err != nil {
		return nil, err
	}

	// Phase 2: lock creative_content_revisions ascending by revision_id (matches gc.go).
	type lockTarget struct {
		id      string
		isModel bool
	}
	targets := make([]lockTarget, 0, len(allRevs))
	for _, id := range modelRevIDs {
		targets = append(targets, lockTarget{id: id, isModel: true})
	}
	for _, id := range texRevIDs {
		targets = append(targets, lockTarget{id: id, isModel: false})
	}
	slices.SortFunc(targets, func(a, b lockTarget) int { return cmp.Compare(a.id, b.id) })

	lockedModels := make(map[string]ModelPayload, len(modelRevIDs))
	badImages := map[string]bool{}
	for _, t := range targets {
		if t.isModel {
			r, err := usableModel(ctx, tx, t.id)
			if err != nil {
				return nil, err
			}
			p, _ := completeModel(r)
			lockedModels[t.id] = p
		} else {
			ok, err := usableImage(ctx, tx, t.id)
			if err != nil {
				return nil, err
			}
			if !ok {
				badImages[t.id] = true
			}
		}
	}
	for _, u := range texUses {
		if badImages[u.image] {
			return nil, &creativeops.FieldError{
				Err:               ErrImageUnavailable,
				Op:                -1,
				Path:              u.path,
				ContentRevisionID: u.image,
				Message:           fmt.Sprintf("引用的图片 %s 不可用", u.image),
			}
		}
	}
	return lockedModels, nil
}

func verifyAssemblyResources(ctx context.Context, tx store.TxAccountScope, subtree []Object) (map[string]map[string]MaterialSlot, []string, []string, error) {
	modelRevIDs, err := collectAssemblyModels(subtree)
	if err != nil {
		return nil, nil, nil, err
	}
	modelPayloads := map[string]ModelPayload{}
	if len(modelRevIDs) > 0 {
		batch, err := creativecontent.ReadDisplayBatchInTx(ctx, tx, modelRevIDs)
		if err != nil {
			return nil, nil, nil, err
		}
		for _, id := range modelRevIDs {
			if res := batch[id]; res.Err == nil {
				if p, ok := completeModel(res.Revision); ok {
					modelPayloads[id] = p
				}
			}
		}
	}
	prunedSlots := pruneSubtreeMaterialSlots(subtree, modelPayloads)
	texUses, texRevIDs, err := extractAssemblyTextureUses(subtree, prunedSlots)
	if err != nil {
		return nil, nil, nil, err
	}
	lockedModels, err := lockAssemblyModelsAndTextures(ctx, tx, modelRevIDs, texUses, texRevIDs)
	if err != nil {
		return nil, nil, nil, err
	}
	prunedSlots = pruneSubtreeMaterialSlots(subtree, lockedModels)
	slices.Sort(modelRevIDs)
	return prunedSlots, modelRevIDs, texRevIDs, nil
}

func pruneSubtreeMaterialSlots(subtree []Object, models map[string]ModelPayload) map[string]map[string]MaterialSlot {
	out := make(map[string]map[string]MaterialSlot, len(subtree))
	for _, o := range subtree {
		if len(o.MaterialSlots) == 0 {
			continue
		}
		var valid []string
		switch o.Kind {
		case KindPrimitive:
			var faces *Faces
			if o.Primitive != nil {
				faces = o.Primitive.Faces
			}
			valid = effectiveSlotIDs(builtinSlots, faces)
		case KindModelInstance:
			if o.Model == nil {
				continue
			}
			if o.Model.Builtin != "" {
				if b, ok := builtinModels.byID[o.Model.Builtin]; ok {
					valid = slotIDs(b.Manifest)
				}
			} else if p, ok := models[o.Model.ContentRevisionID]; ok {
				valid = effectiveSlotIDs(slotIDs(p.Manifest), p.Faces)
			}
		default:
			continue
		}
		pruned := assignedSlots(valid, o.MaterialSlots)
		if len(pruned) > 0 {
			out[o.ID] = pruned
		}
	}
	return out
}

func resolveAssemblyOrigin(world *lookAtScene, topmost []Object, rawOrigin []float64) vec3 {
	if len(rawOrigin) == 3 {
		return vec3{rawOrigin[0], rawOrigin[1], rawOrigin[2]}
	}
	var sum vec3
	n := 0
	for _, o := range topmost {
		if m, ok := world.worldMatrix(o.ID); ok {
			sum[0] += m[12]
			sum[1] += m[13]
			sum[2] += m[14]
			n++
		}
	}
	if n == 0 {
		return vec3{}
	}
	return vec3{sum[0] / float64(n), sum[1] / float64(n), sum[2] / float64(n)}
}

func resolveAssemblyRoots(world *lookAtScene, topmost, subtree []Object, childrenMap map[string][]Object, origin vec3) []Object {
	if len(topmost) != 1 || topmost[0].Kind != KindGroup {
		return topmost
	}
	g := topmost[0]
	directChildren := childrenMap[g.ID]
	if len(directChildren) == 0 || len(g.BoneLinks) > 0 || !g.Visible || g.Locked || anyCameraFocuses(subtree, g.ID) {
		return topmost
	}
	for _, ch := range directChildren {
		m, ok := world.worldMatrix(ch.ID)
		if !ok {
			return topmost
		}
		if _, ok := decomposeAssemblyRoot(m, origin); !ok {
			return topmost
		}
	}
	return directChildren
}

func buildNormalizedAssemblyObjects(
	finalRoots []Object,
	rootTransforms map[string]Transform,
	childrenMap map[string][]Object,
	prunedSlots map[string]map[string]MaterialSlot,
) []AssemblyObject {
	type entry struct {
		obj           Object
		localID       string
		parentLocalID *string
		order         int
	}
	var ordered []entry
	oldToLocal := make(map[string]string)
	var walk func(obj Object, parentLocal *string, siblingOrder int)
	walk = func(obj Object, parentLocal *string, siblingOrder int) {
		lid := fmt.Sprintf("o_%d", len(ordered))
		oldToLocal[obj.ID] = lid
		ordered = append(ordered, entry{obj: obj, localID: lid, parentLocalID: parentLocal, order: siblingOrder})
		for idx, ch := range childrenMap[obj.ID] {
			p := lid
			walk(ch, &p, idx)
		}
	}
	for idx, root := range finalRoots {
		walk(root, nil, idx)
	}
	asmObjs := make([]AssemblyObject, 0, len(ordered))
	for _, e := range ordered {
		o := e.obj
		tr := o.Transform
		if e.parentLocalID == nil {
			tr = rootTransforms[o.ID]
		}
		asmObjs = append(asmObjs, AssemblyObject{
			Binding: assemblyBinding(o, oldToLocal),
			LocalID: e.localID, ParentLocalID: e.parentLocalID, Kind: o.Kind, Name: o.Name, Order: e.order,
			Transform: quantizeTransform(tr), Visible: o.Visible, Locked: o.Locked,
			Primitive: o.Primitive, Model: o.Model, MaterialSlots: prunedSlots[o.ID],
			Pose: o.Pose, Light: o.Light, Camera: toAssemblyCamera(o.Camera, oldToLocal), Volume: o.Volume,
		})
	}
	return asmObjs
}

func buildNormalizedAssemblyPayload(
	scene Scene,
	in SaveAssemblyInput,
	sceneRev int64,
	topmost []Object,
	subtree []Object,
	childrenMap map[string][]Object,
	prunedSlots map[string]map[string]MaterialSlot,
) (AssemblyPayload, json.RawMessage, error) {
	world := sceneWorld(scene.Objects)
	origin := resolveAssemblyOrigin(world, topmost, in.Origin)
	finalRoots := resolveAssemblyRoots(world, topmost, subtree, childrenMap, origin)

	rootTransforms := make(map[string]Transform, len(finalRoots))
	for _, root := range finalRoots {
		m, ok := world.worldMatrix(root.ID)
		if !ok {
			return AssemblyPayload{}, nil, invalid("物件 %s 的世界变换不完整", root.Name)
		}
		t, ok := decomposeAssemblyRoot(m, origin)
		if !ok {
			return AssemblyPayload{}, nil, invalid("物件 %s 无法在当前原点下无剪切规范化（存在非均匀父级缩放剪切、镜像或坐标越界）", root.Name)
		}
		rootTransforms[root.ID] = t
	}

	if err := checkAssemblyBindings(subtree); err != nil {
		return AssemblyPayload{}, nil, err
	}
	asmObjs := buildNormalizedAssemblyObjects(finalRoots, rootTransforms, childrenMap, prunedSlots)
	bounds := quantizeBounds(*in.Bounds)
	canonicalBytes, err := json.Marshal(canonicalAssembly{Mount: in.Mount, Bounds: bounds, Objects: asmObjs})
	if err != nil {
		return AssemblyPayload{}, nil, err
	}
	sum := sha256.Sum256(canonicalBytes)
	payload := AssemblyPayload{
		Mount: in.Mount, Bounds: bounds, ContentHash: "sha256-" + hex.EncodeToString(sum[:]), Objects: asmObjs,
		Source: &creativecontent.AssemblySource{ShotID: in.Shot.key(), DocumentID: in.DocumentID, Revision: creativeops.Revision(sceneRev), RootCount: len(finalRoots)},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return AssemblyPayload{}, nil, err
	}
	if len(raw) > creativecontent.MaxAssemblyPayloadBytes {
		return AssemblyPayload{}, nil, &creativedocument.LimitError{
			Limit:   creativecontent.MaxAssemblyPayloadBytes,
			Message: "组合内容超过 512 KiB 上限，请拆分后分别收藏",
		}
	}
	return payload, raw, nil
}

func anyCameraFocuses(subtree []Object, targetID string) bool {
	for _, o := range subtree {
		if o.Kind == KindCamera && o.Camera != nil && o.Camera.FocusObjectID != nil && *o.Camera.FocusObjectID == targetID {
			return true
		}
	}
	return false
}

// decomposeAssemblyRoot computes inverse(Translation(origin)) * world and
// checks positive determinant, column orthogonality (shear <= 1e-4), and scene
// position/scale bounds.
func decomposeAssemblyRoot(world mat4, origin vec3) (Transform, bool) {
	m := world
	m[12] -= origin[0]
	m[13] -= origin[1]
	m[14] -= origin[2]

	det := m.determinant()
	if !finite(det) || det <= 0 {
		return Transform{}, false
	}
	c0 := vec3{m[0], m[1], m[2]}
	c1 := vec3{m[4], m[5], m[6]}
	c2 := vec3{m[8], m[9], m[10]}
	sx, sy, sz := math.Sqrt(c0.lengthSq()), math.Sqrt(c1.lengthSq()), math.Sqrt(c2.lengthSq())
	for _, s := range []float64{sx, sy, sz} {
		if !inRange(s, minScale, maxScale) {
			return Transform{}, false
		}
	}
	if math.Abs(dot3(c0, c1))/(sx*sy) > assemblyShearTolerance ||
		math.Abs(dot3(c0, c2))/(sx*sz) > assemblyShearTolerance ||
		math.Abs(dot3(c1, c2))/(sy*sz) > assemblyShearTolerance {
		return Transform{}, false
	}
	pos, rot, scale := m.decompose()
	for k := range 3 {
		if !inRange(pos[k], -maxPositionM, maxPositionM) || !inRange(scale[k], minScale, maxScale) {
			return Transform{}, false
		}
	}
	for k := range 4 {
		if !finite(rot[k]) {
			return Transform{}, false
		}
	}
	return Transform{
		Position: []float64{pos[0], pos[1], pos[2]},
		Rotation: []float64{rot[0], rot[1], rot[2], rot[3]},
		Scale:    []float64{scale[0], scale[1], scale[2]},
	}, true
}

func dot3(a, b vec3) float64 { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }

func quantize5(v float64) float64 {
	q := math.Round(v*1e5) / 1e5
	if q == 0 {
		return 0
	}
	return q
}

func quantize6(v float64) float64 {
	q := math.Round(v*1e6) / 1e6
	if q == 0 {
		return 0
	}
	return q
}

func quantizeBounds(b creativecontent.AssemblyBounds) creativecontent.AssemblyBounds {
	var out creativecontent.AssemblyBounds
	for k := range 3 {
		out.Min[k] = quantize5(b.Min[k])
		out.Max[k] = quantize5(b.Max[k])
		if out.Min[k] > out.Max[k] {
			out.Max[k] = out.Min[k]
		}
	}
	return out
}

func quantizeTransform(t Transform) Transform {
	pos := make([]float64, 3)
	scale := make([]float64, 3)
	for k := range 3 {
		if k < len(t.Position) {
			pos[k] = quantize5(t.Position[k])
		}
		if k < len(t.Scale) {
			scale[k] = quantize5(t.Scale[k])
		} else {
			scale[k] = 1
		}
	}
	var q quat
	if len(t.Rotation) == 4 {
		q = quat{t.Rotation[0], t.Rotation[1], t.Rotation[2], t.Rotation[3]}.normalize()
	} else {
		q = quat{0, 0, 0, 1}
	}
	// Canonical quaternion sign: w > 0, or if w == 0 first non-zero component > 0.
	flip := false
	if q[3] < 0 {
		flip = true
	} else if q[3] == 0 {
		for k := range 3 {
			if q[k] != 0 {
				flip = q[k] < 0
				break
			}
		}
	}
	if flip {
		for k := range 4 {
			q[k] = -q[k]
		}
	}
	rot := []float64{quantize6(q[0]), quantize6(q[1]), quantize6(q[2]), quantize6(q[3])}
	return Transform{Position: pos, Rotation: rot, Scale: scale}
}

// firstUsableAssembly picks the first matching live assembly revision whose
// own revision, referenced models, and referenced textures are all displayable.
// Uses FOR SHARE (RequireUsableShared) so concurrent place_assembly readers
// never block or deadlock against dedup checks.
func firstUsableAssembly(ctx context.Context, tx store.TxAccountScope, revisions []string) (creativecontent.Revision, bool, error) {
	for _, id := range revisions {
		r, err := creativecontent.RequireUsableShared(ctx, tx, id, "display")
		if errors.Is(err, creativecontent.ErrUsageDenied) || errors.Is(err, creativecontent.ErrNotFound) || errors.Is(err, creativecontent.ErrMissingRoot) {
			continue
		}
		if err != nil {
			return creativecontent.Revision{}, false, err
		}
		if r.Kind != creativecontent.AssemblyKind {
			continue
		}
		if !assemblyDepsDisplayable(ctx, tx, r.Payload) {
			continue
		}
		return r, true, nil
	}
	return creativecontent.Revision{}, false, nil
}

func assemblyDepsDisplayable(ctx context.Context, tx store.TxAccountScope, p creativecontent.Payload) bool {
	models := creativecontent.AssemblyModelRevisionIDs(p)
	if len(models) > 0 {
		batch, err := creativecontent.ReadDisplayBatchInTx(ctx, tx, models)
		if err != nil {
			return false
		}
		for _, id := range models {
			res := batch[id]
			if _, ok := completeModel(res.Revision); res.Err != nil || !ok {
				return false
			}
		}
	}
	textures := creativecontent.AssemblyTextureRevisionIDs(p)
	if len(textures) > 0 {
		batch, err := creativecontent.ReadDisplayBatchInTx(ctx, tx, textures)
		if err != nil {
			return false
		}
		for _, id := range textures {
			res := batch[id]
			if res.Err != nil || res.Revision.Kind != imageKind {
				return false
			}
		}
	}
	return true
}

func writeAssemblyAsset(
	ctx context.Context,
	tx store.TxAccountScope,
	rawPayload json.RawMessage,
	modelRevIDs, textureRevIDs []string,
	in SaveAssemblyInput,
) (creativelibrary.AssetResult, error) {
	thumb, thumbStaged, err := lockStaged(ctx, tx, in.ThumbnailUploadID, "image")
	if err != nil {
		return creativelibrary.AssetResult{}, err
	}
	thumbBlob, thumbOK := original(thumbStaged)
	if !thumbOK || !creativecontent.IsPoseThumbnail(thumbBlob) {
		return creativelibrary.AssetResult{}, invalid("缩略图须为 256×256 的 PNG 图片")
	}
	draft := creativecontent.Draft{
		Kind:          creativecontent.AssemblyKind,
		DeclarationID: thumbStaged.DeclarationID,
		Payload:       creativecontent.Payload{Assembly: rawPayload},
	}
	objects := []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: thumbBlob.BlobID, Position: 0}}
	var result creativelibrary.AssetResult
	if _, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, draft, objects, func(r creativecontent.Revision) error {
		if err := creativecontent.HoldAssemblyRefs(ctx, tx, r.ID, modelRevIDs, textureRevIDs); err != nil {
			return err
		}
		var err error
		result, err = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, in.Target)
		return err
	}); err != nil {
		return creativelibrary.AssetResult{}, err
	}
	return result, creativestaging.ConsumeForAsset(ctx, tx, thumb, result.ID)
}
