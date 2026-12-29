package creativescene_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func stageAssemblyThumb(t *testing.T, f fixture, scope store.AccountScope, w, h int) string {
	t.Helper()
	upload := stage(t, f, scope, "image")
	if _, err := f.db.Exec(`UPDATE creative_blobs SET width=$1,height=$2 WHERE id=(SELECT o.blob_id FROM creative_upload_candidates c JOIN creative_content_objects o ON o.account_id=c.account_id AND o.content_revision_id=c.content_revision_id WHERE c.upload_id=$3)`, w, h, upload); err != nil {
		t.Fatal(err)
	}
	return upload
}

func saveAssembly(t *testing.T, scope store.AccountScope, in creativescene.SaveAssemblyInput) (creativeops.Receipt, creativelibrary.AssetResult, error) {
	t.Helper()
	receipt, err := creativescene.SaveAssemblyToLibrary(t.Context(), scope, command(t, in))
	if err != nil {
		return receipt, creativelibrary.AssetResult{}, err
	}
	var out creativelibrary.AssetResult
	if err := json.Unmarshal(receipt.Outcome.Response, &out); err != nil {
		t.Fatal(err)
	}
	return receipt, out, nil
}

func expectUnitsFor(t *testing.T, v sceneView, ids ...string) map[string]creativeops.Revision {
	t.Helper()
	parse := func(u string) creativeops.Revision {
		n, err := strconv.ParseInt(v.UnitRevs[u], 10, 64)
		if err != nil {
			t.Fatalf("missing or invalid unit %s: %v", u, err)
		}
		return creativeops.Revision(n)
	}
	out := map[string]creativeops.Revision{"objects": parse("objects")}
	for _, id := range ids {
		out[placement(id)] = parse(placement(id))
		out[content(id)] = parse(content(id))
	}
	return out
}

func stageTextureImage(t *testing.T, f fixture, scope store.AccountScope) string {
	t.Helper()
	blob := "ccbl_" + uuid.NewString()
	if _, err := f.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at)
 VALUES($1,$2,'local','creative-v2/'||$2||'/blobs/'||$1,'v1','sha256-'||repeat('8',64),120,'image/png',512,512,'ready',clock_timestamp())`,
		blob, scope.AccountID()); err != nil {
		t.Fatal(err)
	}
	var revID string
	if err := scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, err := creativecontent.WriteMediaAndRetain(t.Context(), tx, creativecontent.Draft{Kind: "image"},
			[]creativecontent.ObjectBinding{{Role: "original", BlobID: blob}},
			func(r creativecontent.Revision) error {
				revID = r.ID
				_, err := creativelibrary.CreateFromRevisionInTx(t.Context(), tx, r, creativelibrary.ImportTarget{Title: "贴图"})
				return err
			})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return revID
}

func TestSaveAssemblyToLibraryFullFlowDedupUnwrapAndI7Fork(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	doc := createScene(t, f.a)
	texRev := stageTextureImage(t, f, f.a)

	grpID, modID, boxID, lightID, camInID, camOutID, extID := objectID(10), objectID(11), objectID(12), objectID(13), objectID(14), objectID(15), objectID(16)
	texturedSlot := map[string]any{
		"preset": "principled@1",
		"params": map[string]any{"color": "#d9b99b"},
		"maps":   map[string]any{"base_color": map[string]any{"content_revision_id": texRev}},
	}
	staleSlot := map[string]any{"preset": "wood@1", "params": map[string]any{}}

	res := mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   readScene(t, f.a, doc).expect("objects"),
		Operations: []any{
			commit(t, "pillar", stagePair(t, f, f.a), pillarGenerator(2), basicManifest(t), nil),
			op{"op": "add_objects", "objects": []any{
				map[string]any{
					"id": extID, "kind": "primitive", "name": "外部参照", "parent_id": nil, "order": 1,
					"transform": map[string]any{"position": []float64{5, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
					"visible":   true, "locked": false, "primitive": map[string]any{"builtin": "box@1"},
				},
				map[string]any{
					"id": grpID, "kind": "group", "name": "复古灯组", "parent_id": nil, "order": 2,
					"transform": map[string]any{"position": []float64{2, 0, -1}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
					"visible":   true, "locked": false,
				},
				slotted(map[string]any{
					"id": modID, "kind": "model_instance", "name": "灯架", "parent_id": grpID, "order": 0,
					"transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
					"visible":   true, "locked": false, "model": map[string]any{"ref": "pillar"},
					"animation": map[string]any{"transform.position": map[string]any{"keys": []any{map[string]any{"frame": 0, "value": []float64{0, 0, 0}}, map[string]any{"frame": 30, "value": []float64{1, 0, 0}}}}},
				}, map[string]any{"stone": texturedSlot, "ghost_slot": staleSlot}),
				slotted(map[string]any{
					"id": boxID, "kind": "primitive", "name": "底座", "parent_id": grpID, "order": 1,
					"transform": map[string]any{"position": []float64{0.5, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
					"visible":   true, "locked": false, "primitive": map[string]any{"builtin": "box@1"},
				}, map[string]any{"main": staleSlot, "removed_slot": staleSlot}),
				map[string]any{
					"id": lightID, "kind": "light", "name": "灯泡", "parent_id": modID, "order": 0,
					"transform": map[string]any{"position": []float64{0, 1.5, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
					"visible":   true, "locked": false, "light": map[string]any{"type": "point", "color": "#ffd8a8", "intensity": 45},
				},
				map[string]any{
					"id": camInID, "kind": "camera", "name": "内焦机位", "parent_id": grpID, "order": 2,
					"transform": map[string]any{"position": []float64{0, 1, 3}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
					"visible":   true, "locked": false, "camera": map[string]any{"focal_mm": 50, "focus_object_id": modID},
				},
				map[string]any{
					"id": camOutID, "kind": "camera", "name": "外焦机位", "parent_id": grpID, "order": 3,
					"transform": map[string]any{"position": []float64{1, 1, 3}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
					"visible":   true, "locked": false, "camera": map[string]any{"focal_mm": 35, "focus_object_id": extID},
				},
			}},
		},
	})
	modelInfo := receiptModels(t, res)["pillar"]
	v := readScene(t, f.a, doc)
	bounds := &creativecontent.AssemblyBounds{Min: [3]float64{-0.5, 0, -0.5}, Max: [3]float64{1.0, 2.0, 3.0}}
	thumb1 := stageAssemblyThumb(t, f, f.a, 256, 256)

	// 1) Priority 409 on expected_units["objects"] BEFORE missing object_id / missing per-object units!
	_, _, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{objectID(99)}, // nonexistent!
		ExpectedUnits:     map[string]creativeops.Revision{"objects": 999},
		Bounds:            bounds,
		ThumbnailUploadID: thumb1,
		Target:            creativelibrary.ImportTarget{Title: "冲突测试"},
	})
	var conflict *creativedocument.ConflictError
	if !errors.As(err, &conflict) || len(conflict.Conflicts) != 1 || conflict.Conflicts[0].Unit != "objects" {
		t.Fatalf("stale objects expected 409 on objects first, got %v", err)
	}

	// 2) Stale per-object unit returns 409 naming that unit.
	units := expectUnitsFor(t, v, grpID, modID, boxID, lightID, camInID, camOutID)
	staleUnits := map[string]creativeops.Revision{}
	for k, val := range units {
		staleUnits[k] = val
	}
	staleUnits[content(lightID)] = 999
	_, _, err = saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{grpID},
		ExpectedUnits:     staleUnits,
		Origin:            []float64{2, 0, -1},
		Bounds:            bounds,
		ThumbnailUploadID: thumb1,
		Target:            creativelibrary.ImportTarget{Title: "子单元冲突"},
	})
	if !errors.As(err, &conflict) || len(conflict.Conflicts) != 1 || conflict.Conflicts[0].Unit != content(lightID) {
		t.Fatalf("stale light content expected 409, got %v", err)
	}

	// 3) Reject non-256x256 thumbnail.
	smallThumb := stageAssemblyThumb(t, f, f.a, 128, 128)
	if _, _, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{grpID},
		ExpectedUnits:     units,
		Origin:            []float64{2, 0, -1},
		Bounds:            bounds,
		ThumbnailUploadID: smallThumb,
		Target:            creativelibrary.ImportTarget{Title: "小缩略图"},
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("128x128 thumb should fail validation, got %v", err)
	}

	// 4) Cross-account save is refused with NotFound.
	if _, _, err := saveAssembly(t, f.b, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{grpID},
		ExpectedUnits:     units,
		Origin:            []float64{2, 0, -1},
		Bounds:            bounds,
		ThumbnailUploadID: stageAssemblyThumb(t, f, f.b, 256, 256),
		Target:            creativelibrary.ImportTarget{Title: "跨账号"},
	}); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatalf("cross-account save = %v, want ErrNotFound", err)
	}

	// 5) Happy path: single visible unlocked group unwraps its children, strips
	// animation & stale slots, remaps internal camera focus and clears external focus.
	receipt, saved, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{grpID},
		ExpectedUnits:     units,
		Origin:            []float64{2, 0, -1},
		Bounds:            bounds,
		ThumbnailUploadID: thumb1,
		Target:            creativelibrary.ImportTarget{Title: "复古落地灯套件"},
	})
	if err != nil || receipt.Outcome.HTTPStatus != 201 || saved.Reused {
		t.Fatalf("save assembly: status=%d reused=%v err=%v", receipt.Outcome.HTTPStatus, saved.Reused, err)
	}
	if s := stagedUpload(t, f, thumb1); s.state != "applied" || s.target != saved.ID {
		t.Fatalf("thumbnail upload not consumed: %+v", s)
	}
	detail, err := creativelibrary.GetAsset(ctx, f.a, saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	var payload creativescene.AssemblyPayload
	if err := json.Unmarshal(detail.Content.Payload.Assembly, &payload); err != nil {
		t.Fatal(err)
	}
	// Outer group unwrapped -> 5 objects (modID, lightID, boxID, camInID, camOutID).
	if len(payload.Objects) != 5 {
		t.Fatalf("expected 5 unwrapped objects, got %d: %+v", len(payload.Objects), payload.Objects)
	}
	if strings.Contains(string(detail.Content.Payload.Assembly), `"animation"`) ||
		strings.Contains(string(detail.Content.Payload.Assembly), `"ghost_slot"`) ||
		strings.Contains(string(detail.Content.Payload.Assembly), `"removed_slot"`) {
		t.Fatalf("assembly leaked animation or stale slots: %s", detail.Content.Payload.Assembly)
	}
	if payload.Objects[0].Kind != "model_instance" || payload.Objects[0].ParentLocalID != nil || payload.Objects[0].LocalID != "o_0" {
		t.Fatalf("unexpected first root object: %+v", payload.Objects[0])
	}
	// Light is child of o_0.
	if payload.Objects[1].Kind != "light" || payload.Objects[1].ParentLocalID == nil || *payload.Objects[1].ParentLocalID != "o_0" {
		t.Fatalf("unexpected light child: %+v", payload.Objects[1])
	}
	// Internal camera focus remapped to o_0; external camera focus cleared to "".
	if payload.Objects[3].Camera == nil || payload.Objects[3].Camera.FocusLocalID == nil || *payload.Objects[3].Camera.FocusLocalID != "o_0" {
		t.Fatalf("internal camera focus not remapped: %+v", payload.Objects[3].Camera)
	}
	if payload.Objects[4].Camera == nil || payload.Objects[4].Camera.FocusLocalID == nil || *payload.Objects[4].Camera.FocusLocalID != "" {
		t.Fatalf("external camera focus not cleared: %+v", payload.Objects[4].Camera)
	}

	// 6) Dedup reuse: saving again into a new group returns 200 reused=true without consuming new thumb.
	grp := libraryGroup(t, f.a, "灯具", 1)
	thumb2 := stageAssemblyThumb(t, f, f.a, 256, 256)
	receipt2, reused, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{grpID},
		ExpectedUnits:     units,
		Origin:            []float64{2, 0, -1},
		Bounds:            bounds,
		ThumbnailUploadID: thumb2,
		Target:            creativelibrary.ImportTarget{Title: "新标题应忽略", GroupIDs: []string{grp.ID}},
	})
	if err != nil || receipt2.Outcome.HTTPStatus != 200 || !reused.Reused || reused.ID != saved.ID || reused.Title != "复古落地灯套件" {
		t.Fatalf("dedup reuse failed: status=%d res=%+v err=%v", receipt2.Outcome.HTTPStatus, reused, err)
	}
	if s := stagedUpload(t, f, thumb2); s.state != "pending" {
		t.Fatalf("dedup reuse should not consume thumb2, got state=%s", s.state)
	}

	// 7) Locked isLibraryOwned I7 fork: committing a new revision with base_content_id
	// pointing to the scene model now held by the assembly forks a NEW content_id!
	forkRes := mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   readScene(t, f.a, doc).expect(content(modID)),
		Operations: []any{
			commit(t, "forked", stagePair(t, f, f.a), pillarGenerator(3), basicManifest(t), map[string]any{"base_content_id": modelInfo.ContentID}),
			op{"op": "set_instance_model", "object_id": modID, "model": map[string]any{"ref": "forked"}},
		},
	})
	if receiptModels(t, forkRes)["forked"].ContentID == modelInfo.ContentID {
		t.Fatalf("expected I7 fork for assembly-held model %s, stayed on same content_id", modelInfo.ContentID)
	}

	// 8) Nonexistent base_content_id in writeModel returns 400 ErrValidation (never 500!).
	if _, err := send(t, f.a, batch{
		DocumentID: doc,
		Expected:   readScene(t, f.a, doc).expect(content(modID)),
		Operations: []any{
			commit(t, "badbase", stagePair(t, f, f.a), pillarGenerator(3.5), basicManifest(t), map[string]any{"base_content_id": "ccnt_nonexistent"}),
			op{"op": "set_instance_model", "object_id": modID, "model": map[string]any{"ref": "badbase"}},
		},
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("nonexistent base_content_id = %v, want ErrValidation", err)
	}

	// 9) Dedup skips revoked/unusable assembly and creates a fresh usable one.
	if _, err := f.db.Exec(`UPDATE creative_usage_grants SET revoked_at=clock_timestamp()
		WHERE declaration_id=(SELECT rights_declaration_id FROM creative_content_revisions WHERE id=$1)`, saved.ContentRevisionID); err != nil {
		t.Fatal(err)
	}
	vNow := readScene(t, f.a, doc)
	// Restore original model revision so content_hash matches saved assembly!
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   vNow.expect(content(modID)),
		Operations: []any{
			op{"op": "set_instance_model", "object_id": modID, "model": map[string]any{"content_revision_id": modelInfo.ContentRevisionID}},
		},
	})
	vBack := readScene(t, f.a, doc)
	receipt3, fresh, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{grpID},
		ExpectedUnits:     expectUnitsFor(t, vBack, grpID, modID, boxID, lightID, camInID, camOutID),
		Origin:            []float64{2, 0, -1},
		Bounds:            bounds,
		ThumbnailUploadID: thumb2,
		Target:            creativelibrary.ImportTarget{Title: "重新入库套件"},
	})
	if err != nil || receipt3.Outcome.HTTPStatus != 201 || fresh.Reused || fresh.ID == saved.ID {
		t.Fatalf("revoked copy should be skipped for fresh creation: status=%d res=%+v err=%v", receipt3.Outcome.HTTPStatus, fresh, err)
	}
}

func TestSaveAssemblyGroupKeepShellAndShearGuards(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	doc := createScene(t, f.a)

	hiddenGrp, hiddenChild := objectID(20), objectID(21)
	focusGrp, focusCam := objectID(22), objectID(23)
	shearGrp, shearChild := objectID(24), objectID(25)
	outerScale, outerChildGrp := objectID(26), objectID(27)
	emptyGrp := objectID(28)
	rot45 := []float64{0, math.Sin(math.Pi / 8), 0, math.Cos(math.Pi / 8)}

	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   readScene(t, f.a, doc).expect("objects"),
		Operations: []any{
			op{"op": "add_objects", "objects": []any{
				map[string]any{"id": emptyGrp, "kind": "group", "name": "空组", "parent_id": nil, "order": 1, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false},
				map[string]any{"id": hiddenGrp, "kind": "group", "name": "隐藏组", "parent_id": nil, "order": 2, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": false, "locked": false},
				map[string]any{"id": hiddenChild, "kind": "primitive", "name": "块", "parent_id": hiddenGrp, "order": 0, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false, "primitive": map[string]any{"builtin": "box@1"}},
				map[string]any{"id": focusGrp, "kind": "group", "name": "对焦组", "parent_id": nil, "order": 3, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false},
				map[string]any{"id": focusCam, "kind": "camera", "name": "相机", "parent_id": focusGrp, "order": 0, "transform": map[string]any{"position": []float64{0, 1, 3}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false, "camera": map[string]any{"focal_mm": 50, "focus_object_id": focusGrp}},
				map[string]any{"id": shearGrp, "kind": "group", "name": "非均匀组", "parent_id": nil, "order": 4, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{2, 1, 1}}, "visible": true, "locked": false},
				map[string]any{"id": shearChild, "kind": "primitive", "name": "斜块", "parent_id": shearGrp, "order": 0, "transform": map[string]any{"position": []float64{1, 0, 0}, "rotation": rot45, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false, "primitive": map[string]any{"builtin": "box@1"}},
				map[string]any{"id": outerScale, "kind": "group", "name": "外部拉伸", "parent_id": nil, "order": 5, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{2, 1, 1}}, "visible": true, "locked": false},
				map[string]any{"id": outerChildGrp, "kind": "group", "name": "被拉伸子组", "parent_id": outerScale, "order": 0, "transform": map[string]any{"position": []float64{1, 0, 0}, "rotation": rot45, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false},
			}},
		},
	})
	v := readScene(t, f.a, doc)
	bounds := &creativecontent.AssemblyBounds{Min: [3]float64{-1, 0, -1}, Max: [3]float64{1, 1, 1}}

	keepCases := []struct {
		name      string
		root      string
		subtree   []string
		wantCount int
	}{
		{"empty group", emptyGrp, []string{emptyGrp}, 1},
		{"hidden group", hiddenGrp, []string{hiddenGrp, hiddenChild}, 2},
		{"camera focuses group", focusGrp, []string{focusGrp, focusCam}, 2},
		{"non-uniform scaled group with rotated child", shearGrp, []string{shearGrp, shearChild}, 2},
	}
	for _, tc := range keepCases {
		t.Run(tc.name, func(t *testing.T) {
			_, res, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
				DocumentID:        doc,
				ObjectIDs:         []string{tc.root},
				ExpectedUnits:     expectUnitsFor(t, v, tc.subtree...),
				Bounds:            bounds,
				ThumbnailUploadID: stageAssemblyThumb(t, f, f.a, 256, 256),
				Target:            creativelibrary.ImportTarget{Title: tc.name},
			})
			if err != nil {
				t.Fatal(err)
			}
			detail, err := creativelibrary.GetAsset(ctx, f.a, res.ID)
			if err != nil {
				t.Fatal(err)
			}
			var p creativescene.AssemblyPayload
			if err := json.Unmarshal(detail.Content.Payload.Assembly, &p); err != nil {
				t.Fatal(err)
			}
			if len(p.Objects) != tc.wantCount || p.Objects[0].Kind != "group" {
				t.Fatalf("%s: expected kept group root (%d objs), got %+v", tc.name, tc.wantCount, p.Objects)
			}
			if tc.root == focusGrp && (p.Objects[1].Camera == nil || p.Objects[1].Camera.FocusLocalID == nil || *p.Objects[1].Camera.FocusLocalID != "o_0") {
				t.Fatalf("camera focusing preserved group lost focus_local_id: %+v", p.Objects[1].Camera)
			}
		})
	}

	// Non-uniform scaled ancestor OUTSIDE selection shears the preserved root itself -> 400.
	if _, _, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        doc,
		ObjectIDs:         []string{outerChildGrp},
		ExpectedUnits:     expectUnitsFor(t, v, outerChildGrp),
		Bounds:            bounds,
		ThumbnailUploadID: stageAssemblyThumb(t, f, f.a, 256, 256),
		Target:            creativelibrary.ImportTarget{Title: "外部剪切"},
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("sheared root under external ancestor = %v, want ErrValidation", err)
	}
}

func TestAgentPlaceAssemblyAndLarge210ObjectsBenchmark(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	srcDoc := createScene(t, f.a)
	dstDoc := createScene(t, f.a)

	// Build a 210-object subtree including a builtin model with custom material_slots and an internal camera focus.
	rootGrp := objectID(30)
	builtinID := objectID(31)
	camID := objectID(32)
	objs := []any{
		map[string]any{"id": rootGrp, "kind": "group", "name": "大组合", "parent_id": nil, "order": 1, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false},
		slotted(map[string]any{"id": builtinID, "kind": "model_instance", "name": "素体", "parent_id": rootGrp, "order": 0, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false, "model": map[string]any{"builtin": "body_female@1"}},
			map[string]any{"body": map[string]any{"preset": "principled@1", "params": map[string]any{"color": "#ffaa88"}}, "bogus": map[string]any{"preset": "wood@1", "params": map[string]any{}}}),
		map[string]any{"id": camID, "kind": "camera", "name": "镜头", "parent_id": rootGrp, "order": 1, "transform": map[string]any{"position": []float64{0, 1.5, 3}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false, "camera": map[string]any{"focal_mm": 50, "focus_object_id": builtinID}},
	}
	subtreeIDs := []string{rootGrp, builtinID, camID}
	for i := 0; i < 208; i++ {
		id := fmt.Sprintf("sobj_LargeAsmObj%010d", i)
		subtreeIDs = append(subtreeIDs, id)
		objs = append(objs, map[string]any{
			"id": id, "kind": "primitive", "name": fmt.Sprintf("零件%d", i), "parent_id": rootGrp, "order": i + 2,
			"transform": map[string]any{"position": []float64{float64(i%10) * 0.5, 0, float64(i/10) * 0.5}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{0.2, 0.2, 0.2}},
			"visible":   true, "locked": false, "primitive": map[string]any{"builtin": "box@1"},
		})
	}
	mustSend(t, f.a, batch{
		DocumentID: srcDoc,
		Expected:   readScene(t, f.a, srcDoc).expect("objects"),
		Operations: []any{op{"op": "add_objects", "objects": objs}},
	})
	vSrc := readScene(t, f.a, srcDoc)

	t0 := time.Now()
	_, saved, err := saveAssembly(t, f.a, creativescene.SaveAssemblyInput{
		DocumentID:        srcDoc,
		ObjectIDs:         []string{rootGrp},
		ExpectedUnits:     expectUnitsFor(t, vSrc, subtreeIDs...),
		Bounds:            &creativecontent.AssemblyBounds{Min: [3]float64{-1, 0, -1}, Max: [3]float64{6, 2, 12}},
		ThumbnailUploadID: stageAssemblyThumb(t, f, f.a, 256, 256),
		Target:            creativelibrary.ImportTarget{Title: "大型布景210件"},
	})
	if err != nil {
		t.Fatal(err)
	}
	saveDur := time.Since(t0)

	detail, err := creativelibrary.GetAsset(ctx, f.a, saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	readAsm := func(_ context.Context, _ store.TxAccountScope, revID string) (creativescene.AssemblyRead, error) {
		if revID != saved.ContentRevisionID {
			return creativescene.AssemblyRead{}, creativedocument.ErrNotFound
		}
		return creativescene.AssemblyRead{Payload: detail.Content.Payload.Assembly, Title: detail.Title}, nil
	}

	// Reject mixing place_assembly with frame or add_objects.
	frame0 := 0
	if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := creativescene.AgentEditInTx(ctx, tx, creativescene.EditInput{
			DocumentID: dstDoc, RunID: "ccrn_1", BasedOn: 1, Frame: &frame0,
			Operations:       []json.RawMessage{json.RawMessage(fmt.Sprintf(`{"op":"place_assembly","assembly_revision_id":%q}`, saved.ContentRevisionID))},
			ReadableAssembly: readAsm,
		})
		return err
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("place_assembly with frame = %v, want ErrValidation", err)
	}
	if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := creativescene.AgentEditInTx(ctx, tx, creativescene.EditInput{
			DocumentID: dstDoc, RunID: "ccrn_1", BasedOn: 1,
			Operations: []json.RawMessage{
				json.RawMessage(fmt.Sprintf(`{"op":"place_assembly","assembly_revision_id":%q}`, saved.ContentRevisionID)),
				json.RawMessage(`{"op":"add_objects","objects":[{"kind":"group","name":"g"}]}`),
			},
			ReadableAssembly: readAsm,
		})
		return err
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("place_assembly + add_objects = %v, want ErrValidation", err)
	}

	// Normal add_objects leaves RootObjectID empty.
	var plainOut creativescene.EditResult
	if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		res, err := creativescene.AgentEditInTx(ctx, tx, creativescene.EditInput{
			DocumentID: dstDoc, RunID: "ccrn_1", BasedOn: 1,
			Operations: []json.RawMessage{json.RawMessage(`{"op":"add_objects","objects":[{"kind":"group","name":"普通组"}]}`)},
		})
		if err != nil {
			return err
		}
		plainOut = res.(creativescene.EditResult)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if plainOut.RootObjectID != "" {
		t.Fatalf("plain add_objects set RootObjectID=%s", plainOut.RootObjectID)
	}

	// Place the 210-object assembly with yaw_deg; verify RootObjectID, 200 truncation,
	// preserved builtin material slot, and remapped internal camera focus!
	t1 := time.Now()
	var placed creativescene.EditResult
	if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		res, err := creativescene.AgentEditInTx(ctx, tx, creativescene.EditInput{
			DocumentID: dstDoc, RunID: "ccrn_2", BasedOn: plainOut.WrittenRevision,
			Operations: []json.RawMessage{json.RawMessage(fmt.Sprintf(
				`{"op":"place_assembly","assembly_revision_id":%q,"transform":{"position":[3,0,-2]},"yaw_deg":90}`, saved.ContentRevisionID))},
			ReadableAssembly: readAsm,
		})
		if err != nil {
			return err
		}
		placed = res.(creativescene.EditResult)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	placeDur := time.Since(t1)
	t.Logf("210-object assembly benchmark: save=%v place=%v", saveDur, placeDur)

	// 1 root group + 210 unwrapped objects = 211 added -> 200 listed + 11 omitted.
	if placed.RootObjectID == "" || len(placed.AddedObjectIDs) != 200 || placed.AddedObjectIDs[0] != placed.RootObjectID || placed.AddedObjectsOmitted != 11 {
		t.Fatalf("unexpected place result: root=%s listed=%d omitted=%d", placed.RootObjectID, len(placed.AddedObjectIDs), placed.AddedObjectsOmitted)
	}

	vDst := readScene(t, f.a, dstDoc)
	var newBuiltinID string
	var newCam *creativescene.Object
	for i := range vDst.Scene.Objects {
		o := &vDst.Scene.Objects[i]
		if o.Name == "素体" {
			newBuiltinID = o.ID
			if slot, ok := o.MaterialSlots["body"]; !ok || slot.Params["color"] != "#ffaa88" || len(o.MaterialSlots) != 1 {
				t.Fatalf("builtin custom material slot lost or unpruned on place_assembly: %+v", o.MaterialSlots)
			}
		}
		if o.Name == "镜头" {
			newCam = o
		}
	}
	if newBuiltinID == "" || newCam == nil || newCam.Camera == nil || newCam.Camera.FocusObjectID == nil || *newCam.Camera.FocusObjectID != newBuiltinID {
		t.Fatalf("remapped focus mismatch: builtin=%s cam=%+v", newBuiltinID, newCam)
	}
}
