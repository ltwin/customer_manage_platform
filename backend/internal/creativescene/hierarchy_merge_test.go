package creativescene_test

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func mergedGenerator(mount string) map[string]any {
	return map[string]any{"language": "merged", "mount": mount}
}

func TestArbitraryParentHierarchySubtreeDeleteAndRestore(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	table, cup, prop, cam := objectID(1), objectID(2), objectID(3), objectID(4)
	pillar := newPillar(t, f, doc, table, 1)

	// Add a primitive under model_instance, a camera at root, and a prop under camera.
	addObjects(t, f.a, doc,
		box(cup, &table, 0),
		withContent(cam, "camera", 2, map[string]any{}),
		box(prop, &cam, 0),
	)
	v := readScene(t, f.a, doc)
	if got := v.object(t, cup).ParentID; got == nil || *got != table {
		t.Fatalf("cup parent = %v, want %s", got, table)
	}
	if got := v.object(t, prop).ParentID; got == nil || *got != cam {
		t.Fatalf("prop parent = %v, want %s", got, cam)
	}

	// Reparent prop under cup (box under box under model_instance), then reject cycles.
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects"), Operations: []any{
		op{"op": "reparent_objects", "moves": []any{map[string]any{"object_id": prop, "parent_id": cup, "order": 0}}},
	}})
	v = readScene(t, f.a, doc)
	if _, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects"), Operations: []any{
		op{"op": "reparent_objects", "moves": []any{map[string]any{"object_id": table, "parent_id": prop, "order": 0}}},
	}}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("cycle table->prop: want ErrValidation, got %v", err)
	}

	// Save revision with table -> cup -> prop intact, then delete table: whole subtree must vanish.
	revBeforeDelete := v.Revision
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects", placement(table), content(table), placement(cup), content(cup), placement(prop), content(prop)), Operations: []any{
		op{"op": "remove_objects", "object_ids": []string{table}},
	}})
	afterDel := readScene(t, f.a, doc)
	for _, gone := range []string{table, cup, prop} {
		if afterDel.has(gone) {
			t.Fatalf("%s survived deletion of non-group ancestor %s", gone, table)
		}
	}

	// Restore table & prop only (skipping cup): prop must re-parent onto surviving non-group ancestor table.
	mustSend(t, f.a, batch{DocumentID: doc, Expected: afterDel.expect("objects", placement(table), content(table), placement(prop), content(prop)), Operations: []any{
		op{"op": "restore_units", "from_revision": strconv.FormatInt(int64(revBeforeDelete), 10), "units": []string{placement(table), content(table), placement(prop), content(prop)}},
	}})
	restored := readScene(t, f.a, doc)
	if restored.has(cup) {
		t.Fatalf("cup should not have been restored")
	}
	if got := restored.object(t, prop).ParentID; got == nil || *got != table {
		t.Fatalf("restored prop parent = %v, want surviving non-group ancestor %s", got, table)
	}

	// Agent write_model addTarget allows non-group parent_id.
	job, conflict, err := bakeJobInTx(t, f.a, creativescene.BakeInput{
		DocumentID: doc, BasedOn: int64(restored.Revision), RunID: "run-parent", ToolCallID: "call-parent",
		Code: pillarCode, NameHint: "杯盖",
		Add: &creativescene.AddTarget{
			Name:      "杯盖",
			ParentID:  &table,
			Transform: creativescene.Transform{Position: []float64{0, 1, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}},
		},
	})
	if err != nil || conflict != nil || job.ID == "" {
		t.Fatalf("write_model under non-group parent %s failed: job=%+v conflict=%+v err=%v", table, job, conflict, err)
	}
	_ = pillar
}

func TestCommitModelMergedValidationAndLifecycle(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	baseBoxA, baseBoxB := objectID(1), objectID(2)
	addObjects(t, f.a, doc, box(baseBoxA, nil, 1), box(baseBoxB, nil, 2))
	v := readScene(t, f.a, doc)

	// Reject malformed merged commit_model payloads.
	badCases := []struct {
		name  string
		extra map[string]any
		gen   map[string]any
		m     creativeglb.Manifest
	}{
		{
			name: "zero_value_code_key",
			gen:  map[string]any{"language": "merged", "mount": "floor", "code": ""},
			m:    basicManifest(t),
		},
		{
			name: "zero_value_params_key",
			gen:  map[string]any{"language": "merged", "mount": "floor", "params": map[string]any{}},
			m:    basicManifest(t),
		},
		{
			name:  "base_content_id_forbidden",
			gen:   mergedGenerator("floor"),
			extra: map[string]any{"base_content_id": "ccnt_fake"},
			m:     basicManifest(t),
		},
		{
			name:  "merge_source_count_too_small",
			gen:   mergedGenerator("floor"),
			extra: map[string]any{"merge": map[string]any{"source_count": 1}},
			m:     basicManifest(t),
		},
		{
			name:  "merge_on_three_module_forbidden",
			gen:   pillarGenerator(2),
			extra: map[string]any{"merge": map[string]any{"source_count": 2}},
			m:     basicManifest(t),
		},
		{
			name: "skinned_glb_forbidden",
			gen:  mergedGenerator("floor"),
			m: func() creativeglb.Manifest {
				m := basicManifest(t)
				m.Skeleton = &creativeglb.Skeleton{
					Joints:      []creativeglb.Joint{{Node: 0, Name: "hips", Parent: nil}},
					Fingerprint: "s1-0123456789abcdef",
				}
				return m
			}(),
		},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			u := uploads{glb: stageWith(t, f, f.a, "model", tc.m), thumb: stage(t, f, f.a, "image")}
			_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects"), Operations: []any{
				commit(t, "bad", u, tc.gen, tc.m, tc.extra),
				op{"op": "add_objects", "objects": []any{instance(objectID(50), 50, map[string]any{"ref": "bad"})}},
			}})
			wantErr(t, err, creativeops.ErrValidation)
		})
	}

	// Commit a valid merged model with merge.source_count=2 via replace_objects (0 moves).
	mergedID := objectID(10)
	res := mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("objects", placement(baseBoxA), content(baseBoxA), placement(baseBoxB), content(baseBoxB)),
		Operations: []any{
			commit(t, "merged_desk", stagePair(t, f, f.a), mergedGenerator("floor"), basicManifest(t), map[string]any{
				"name_hint": "合并餐桌",
				"merge":     map[string]any{"source_count": 2},
			}),
			op{
				"op":                "replace_objects",
				"add_objects":       []any{slotted(instance(mergedID, 1, map[string]any{"ref": "merged_desk"}), map[string]any{"stone": material("wood@1")})},
				"remove_object_ids": []string{baseBoxA, baseBoxB},
				"moves":             []any{},
			},
		},
	})
	cm := receiptModels(t, res)["merged_desk"]

	// 1. Document read (modelView) preserves generator.language=merged and merge.source_count=2.
	sv, models := readModels(t, f.a, doc)
	me := models[cm.ContentRevisionID]
	if !me.Usable || me.Generator == nil || !me.Generator.Merged() || !me.Generator.Static() || me.Merge == nil || me.Merge.SourceCount != 2 {
		t.Fatalf("modelView = %+v, want merged with source_count=2", me)
	}
	if !sv.has(mergedID) || sv.has(baseBoxA) || sv.has(baseBoxB) {
		t.Fatalf("unexpected objects after replace: %+v", sv.Scene.Objects)
	}

	// 2. derive_model (face material assignment) preserves generator=merged and merge.source_count=2.
	deriveRes := mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   sv.expect(content(mergedID)),
		Operations: []any{
			op{"op": "derive_model", "ref": "painted", "from_revision_id": cm.ContentRevisionID, "faces": nil},
			op{"op": "set_instance_model", "object_id": mergedID, "model": map[string]any{"ref": "painted"}},
		},
	})
	derived := receiptModels(t, deriveRes)["painted"]
	_, derivedPayload := readRevision(t, f.a, derived.ContentRevisionID)
	if derivedPayload.Generator == nil || !derivedPayload.Generator.Merged() || derivedPayload.Merge == nil || derivedPayload.Merge.SourceCount != 2 {
		t.Fatalf("derived payload = %+v, want merged + source_count=2", derivedPayload)
	}

	// 3. SaveModelToLibrary preserves generator=merged and merge.source_count=2.
	sv = readScene(t, f.a, doc)
	_, savedAsset, err := saveModel(t, f.a, command(t, creativescene.SaveModelInput{
		DocumentID:        doc,
		ObjectID:          mergedID,
		ExpectedObjectRev: contentRev(t, sv, mergedID),
		ThumbnailUploadID: stage(t, f, f.a, "image"),
		Target:            creativelibrary.ImportTarget{Title: "合并餐桌"},
	}))
	if err != nil {
		t.Fatalf("SaveModelToLibrary merged model: %v", err)
	}
	_, libPayload := readRevision(t, f.a, savedAsset.ContentRevisionID)
	if libPayload.Generator == nil || !libPayload.Generator.Merged() || libPayload.Merge == nil || libPayload.Merge.SourceCount != 2 {
		t.Fatalf("library copy payload = %+v, want merged + source_count=2", libPayload)
	}

	// 4. Agent read_scene reports merged=true, source_count=2, and include_code skips code cleanly.
	var sr creativescene.SceneRead
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		sr, err = creativescene.AgentReadInTx(t.Context(), tx, creativescene.ReadInput{
			DocumentID:  doc,
			IncludeCode: []string{derived.ContentRevisionID},
		})
		return err
	}); err != nil {
		t.Fatalf("AgentReadInTx: %v", err)
	}
	if len(sr.Code) != 0 {
		t.Fatalf("merged model returned code: %v", sr.Code)
	}
	var foundMerged bool
	for _, o := range sr.Objects {
		if o.ID == mergedID && o.Model != nil {
			foundMerged = true
			if !o.Model.Merged || o.Model.Imported || o.Model.SourceCount != 2 {
				t.Fatalf("read_scene model = %+v, want merged=true source_count=2", o.Model)
			}
		}
	}
	if !foundMerged {
		t.Fatalf("merged object %s missing in read_scene", mergedID)
	}

	// 5. Agent write_model rejects both base_content_revision_id AND target.replace on merged model.
	_, _, err = bakeJobInTx(t, f.a, creativescene.BakeInput{
		DocumentID: doc, BasedOn: int64(sv.Revision), RunID: "run-m1", ToolCallID: "call-m1",
		BaseContentRevisionID: derived.ContentRevisionID,
		Add:                   &creativescene.AddTarget{Name: "x", Transform: creativescene.Transform{Position: []float64{0, 0, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}},
	})
	wantErr(t, err, creativeops.ErrValidation)
	if !strings.Contains(err.Error(), "合并的模型") {
		t.Fatalf("base_content_revision_id err = %v, want 合并的模型", err)
	}
	_, _, err = bakeJobInTx(t, f.a, creativescene.BakeInput{
		DocumentID: doc, BasedOn: int64(sv.Revision), RunID: "run-m2", ToolCallID: "call-m2",
		Code:    pillarCode,
		Replace: &creativescene.ReplaceTarget{ObjectID: mergedID, Scope: "this"},
	})
	wantErr(t, err, creativeops.ErrValidation)
	if !strings.Contains(err.Error(), "合并的模型") {
		t.Fatalf("target.replace merged err = %v, want 合并的模型", err)
	}
}

func TestReplaceObjectsAtomicSurvivingChildUndoAndGuards(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	grp, boxA, boxB, childLight, mergedID := objectID(1), objectID(2), objectID(3), objectID(4), objectID(5)
	texA := mediaRevision(t, f, f.a, "image")
	texForeign := mediaRevision(t, f, f.b, "image")

	// Set up grp -> (boxA with texture, boxB), and boxA -> childLight (surviving child).
	lightObj := object(childLight, "light", &boxA, 0)
	lightObj["light"] = map[string]any{"type": "point", "intensity": 40}
	addObjects(t, f.a, doc,
		group(grp, nil, 1),
		slotted(box(boxA, &grp, 0), map[string]any{"main": principled(map[string]any{"maps": map[string]any{"base_color": texture(texA)}})}),
		box(boxB, &grp, 1),
		lightObj,
	)
	v := readScene(t, f.a, doc)

	// Guard 1: reusing pre-batch object ID in add_objects (including one in remove_object_ids) MUST return 400 ErrValidation, never 500 ErrTypeContract.
	_, err := send(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("objects", placement(boxB), content(boxB)),
		Operations: []any{op{
			"op":                "replace_objects",
			"add_objects":       []any{box(boxB, &grp, 1)},
			"remove_object_ids": []string{boxB},
		}},
	})
	wantErr(t, err, creativeops.ErrValidation)
	if errors.Is(err, creativedocument.ErrTypeContract) {
		t.Fatalf("reusing removed ID triggered 500 ErrTypeContract: %v", err)
	}

	// Guard 2: omitting surviving child from moves MUST return 400 (no silent cascading delete).
	_, err = send(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("objects", placement(grp), content(grp), placement(boxA), content(boxA), placement(boxB), content(boxB)),
		Operations: []any{op{
			"op":                "replace_objects",
			"add_objects":       []any{box(mergedID, nil, 1)},
			"remove_object_ids": []string{grp, boxA, boxB},
		}},
	})
	wantErr(t, err, creativeops.ErrValidation)
	if !readScene(t, f.a, doc).has(childLight) {
		t.Fatal("failed replace_objects dropped surviving child")
	}

	// Guard 3: cross-account texture in replace_objects.add_objects is rejected.
	_, err = send(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("objects", placement(boxB), content(boxB)),
		Operations: []any{op{
			"op": "replace_objects",
			"add_objects": []any{slotted(box(objectID(9), &grp, 2), map[string]any{
				"main": principled(map[string]any{"maps": map[string]any{"base_color": texture(texForeign)}}),
			})},
			"remove_object_ids": []string{boxB},
		}},
	})
	if err == nil {
		t.Fatal("cross-account texture in replace_objects.add_objects was accepted")
	}

	// Guard 4: assistant edit_scene rejects replace_objects.
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		raw, _ := json.Marshal(op{
			"op":                "replace_objects",
			"add_objects":       []any{box(objectID(8), nil, 9)},
			"remove_object_ids": []string{boxB},
		})
		_, err := creativescene.AgentEditInTx(t.Context(), tx, creativescene.EditInput{
			DocumentID: doc, BasedOn: int64(v.Revision), RunID: "run-r1", Operations: []json.RawMessage{raw},
		})
		return err
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("assistant replace_objects: want ErrValidation, got %v", err)
	}

	// Forward merge: commit_model(merged) + replace_objects (moving surviving childLight under mergedID).
	res := mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("objects", placement(grp), content(grp), placement(boxA), content(boxA), placement(boxB), content(boxB), placement(childLight)),
		Operations: []any{
			commit(t, "m", stagePair(t, f, f.a), mergedGenerator("floor"), basicManifest(t), map[string]any{"merge": map[string]any{"source_count": 2}}),
			op{
				"op":                "replace_objects",
				"add_objects":       []any{instance(mergedID, 1, map[string]any{"ref": "m"})},
				"moves":             []any{map[string]any{"object_id": childLight, "parent_id": mergedID, "order": 0, "transform": map[string]any{"position": []float64{0, 1, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}}},
				"remove_object_ids": []string{grp, boxA, boxB},
			},
		},
	})
	_ = receiptModels(t, res)["m"]
	afterMerge := readScene(t, f.a, doc)
	if !afterMerge.has(mergedID) || afterMerge.has(grp) || afterMerge.has(boxA) || afterMerge.has(boxB) {
		t.Fatalf("after merge objects unexpected")
	}
	if p := afterMerge.object(t, childLight).ParentID; p == nil || *p != mergedID {
		t.Fatalf("surviving child parent = %v, want %s", p, mergedID)
	}

	// Symmetric 1-step undo: restore grp + textured boxA + boxB, move childLight back under boxA, remove mergedID.
	// Note that boxA has a texture slot, verifying replace_objects runs writeSlots + verifyImages on undo!
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   afterMerge.expect("objects", placement(mergedID), content(mergedID), placement(childLight)),
		Operations: []any{op{
			"op": "replace_objects",
			"add_objects": []any{
				group(grp, nil, 1),
				slotted(box(boxA, &grp, 0), map[string]any{"main": principled(map[string]any{"maps": map[string]any{"base_color": texture(texA)}})}),
				box(boxB, &grp, 1),
			},
			"moves":             []any{map[string]any{"object_id": childLight, "parent_id": boxA, "order": 0, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}}},
			"remove_object_ids": []string{mergedID},
		}},
	})
	afterUndo := readScene(t, f.a, doc)
	if afterUndo.has(mergedID) || !afterUndo.has(grp) || !afterUndo.has(boxA) || !afterUndo.has(boxB) {
		t.Fatalf("after undo objects unexpected")
	}
	if p := afterUndo.object(t, childLight).ParentID; p == nil || *p != boxA {
		t.Fatalf("childLight after undo parent = %v, want %s", p, boxA)
	}
	if got := afterUndo.object(t, boxA).MaterialSlots["main"].Maps; got == nil || got.BaseColor == nil || got.BaseColor.ContentRevisionID != texA {
		t.Fatalf("restored boxA lost texture slot: %+v", afterUndo.object(t, boxA).MaterialSlots)
	}
}
