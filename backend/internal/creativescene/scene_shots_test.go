package creativescene_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"reflect"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	doc "github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func shotContext(t *testing.T, id string, shot doc.SceneShot) context.Context {
	t.Helper()
	return doc.WithSceneShot(t.Context(), doc.SceneTarget{DocumentID: id, ShotID: shot.ID, Generation: shot.Generation})
}

func catalog(t *testing.T, f fixture, id string) doc.SceneCatalog {
	t.Helper()
	c, err := doc.ListShots(t.Context(), f.a, id)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func mutateShot(t *testing.T, f fixture, id string, data op) doc.ShotResult {
	t.Helper()
	data["document_id"] = id
	data["catalog_revision"] = catalog(t, f, id).Revision
	result, err := doc.ChangeShots(t.Context(), f.a, command(t, data))
	if err != nil {
		t.Fatalf("change %v: %v", data, err)
	}
	var r doc.ShotResult
	if err = json.Unmarshal(result.Outcome.Response, &r); err != nil {
		t.Fatal(err)
	}
	return r
}

func expose(t *testing.T, f fixture, id, cam string) doc.SceneShot {
	t.Helper()
	v := readScene(t, f.a, id)
	r := mutateShot(t, f, id, op{"action": "capture", "source": op{"shot_id": "main", "revision": v.Revision}, "camera_object_id": cam, "frame": 36})
	for _, s := range catalog(t, f, id).Items {
		if s.ID == r.ShotID {
			return s
		}
	}
	t.Fatalf("missing shot %v", r)
	return doc.SceneShot{}
}

func viewShot(t *testing.T, f fixture, id string, shot doc.SceneShot) sceneView {
	t.Helper()
	raw, err := doc.Read(shotContext(t, id, shot), f.a, id)
	if err != nil {
		t.Fatal(err)
	}
	var v sceneView
	if err = json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func levelEdit(id string, n int) op {
	return op{"op": "update_objects", "updates": []any{op{"object_id": id, "light": op{"intensity": n}}}}
}

func shotEdit(t *testing.T, f fixture, id string, shot doc.SceneShot, expected map[string]any, ops ...any) doc.CommandResult {
	t.Helper()
	r, err := doc.Command(shotContext(t, id, shot), f.a, command(t, batch{DocumentID: id, Expected: expected, Operations: ops}))
	if err != nil {
		t.Fatal(err)
	}
	var res doc.CommandResult
	if err = json.Unmarshal(r.Outcome.Response, &res); err != nil {
		t.Fatal(err)
	}
	return res
}

func photoSet(t *testing.T, f fixture) (string, string, string) {
	t.Helper()
	useTestBodies(t)
	id := createScene(t, f.a)
	cam, lamp := objectID(1), objectID(3)
	prop := group(objectID(5), nil, 5)
	prop["bone_links"] = []op{{"mode": "follow", "frame": 0, "actor_id": objectID(4), "driver": op{"bone": "rightHand", "position": []int{0, 0, 0}, "rotation": []int{0, 0, 0, 1}, "point": []int{0, 0, 0}}}}
	addObjects(t, f.a, id, camera(cam, 1), box(objectID(2), nil, 2), withContent(lamp, "light", 3, op{"type": "point", "intensity": 50}), body(objectID(4), 4, testFemale), prop)
	newPillar(t, f, id, objectID(6), 6)
	return id, cam, lamp
}

func TestSceneShotsIndependent(t *testing.T) {
	f := setup(t)
	id, cam, lamp := photoSet(t, f)
	main := readScene(t, f.a, id)
	a := expose(t, f, id, cam)
	if !reflect.DeepEqual(main, readScene(t, f.a, id)) {
		t.Fatal("拍摄改动了主世界")
	}
	mustSend(t, f.a, batch{DocumentID: id, Expected: main.expect(content(lamp)), Operations: []any{levelEdit(lamp, 80)}})
	b := expose(t, f, id, cam)
	av := viewShot(t, f, id, a)
	if a.ID == b.ID || a.Frame != 36 || av.Revision != 1 || av.UnitRevs[content(lamp)] != "1" || !reflect.DeepEqual(main.Scene, av.Scene) {
		t.Fatal("起点、帧或单元基线不符")
	}
	res := shotEdit(t, f, id, a, av.expect(content(lamp)), levelEdit(lamp, 90))
	if res.ShotID != a.ID || res.BeforeRevision != 1 || res.Revision != 2 {
		t.Fatalf("未返回本镜前态 %+v", res)
	}
	assertLevels := func(want string) {
		t.Helper()
		actual := fmt.Sprint([]float64{*readScene(t, f.a, id).object(t, lamp).Light.Intensity, *viewShot(t, f, id, a).object(t, lamp).Light.Intensity, *viewShot(t, f, id, b).object(t, lamp).Light.Intensity})
		if actual != want {
			t.Fatalf("%s != %s", actual, want)
		}
	}
	assertLevels("[80 90 80]")
	shotEdit(t, f, id, a, viewShot(t, f, id, a).expect(content(lamp)), op{"op": "restore_units", "units": []string{content(lamp)}, "from_revision": res.BeforeRevision})
	assertLevels("[80 50 80]")
	page, err := doc.ListRevisions(shotContext(t, id, a), f.a, id, doc.RevisionQuery{})
	if err != nil || len(page.Items) != 3 || *page.Items[0].RestoredFrom != 1 {
		t.Fatalf("%+v %v", page, err)
	}
	var docs int
	if err := f.db.QueryRow("SELECT count(*) FROM creative_documents WHERE account_id=$1", "scene-a").Scan(&docs); err != nil || docs != 1 {
		t.Fatalf("docs=%d err=%v", docs, err)
	}
}

func TestSceneShotsFence(t *testing.T) {
	f := setup(t)
	id, cam, lamp := photoSet(t, f)
	a, b := expose(t, f, id, cam), expose(t, f, id, cam)
	v := viewShot(t, f, id, a)
	edit := command(t, batch{DocumentID: id, Expected: v.expect(content(lamp)), Operations: []any{levelEdit(lamp, 90)}})
	apply := func(s store.AccountScope, sh doc.SceneShot, c creativeops.Command) error {
		_, err := doc.Command(shotContext(t, id, sh), s, c)
		return err
	}
	if err := apply(f.a, a, edit); err != nil {
		t.Fatal(err)
	}
	if err := apply(f.a, a, edit); err != nil {
		t.Fatal(err)
	}
	wantErr(t, apply(f.a, b, edit), creativeops.ErrConflict)
	wantErr(t, apply(f.b, a, edit), doc.ErrNotFound)
	_, err := doc.Read(shotContext(t, id, b), f.b, id)
	wantErr(t, err, doc.ErrNotFound)
	late := command(t, batch{DocumentID: id, Expected: v.expect(content(lamp)), Operations: []any{levelEdit(lamp, 10)}})
	wantErr(t, apply(f.a, a, late), doc.ErrConflict)
	mutateShot(t, f, id, op{"action": "archive", "shot_id": b.ID})
	if err := apply(f.a, b, late); err == nil {
		t.Fatal("归档后仍可写")
	}
	mutateShot(t, f, id, op{"action": "unarchive", "shot_id": b.ID})
	if err := apply(f.a, b, late); !errors.Is(err, doc.ErrConflict) {
		t.Fatalf("过期写入 %v", err)
	}
	if *readScene(t, f.a, id).object(t, lamp).Light.Intensity != 50 {
		t.Fatal("错误回落到主世界")
	}
}

func TestSceneShotsFromViewport(t *testing.T) {
	f := setup(t)
	id := createScene(t, f.a)
	before := readScene(t, f.a, id)
	c := command(t, op{"document_id": id, "action": "capture", "catalog_revision": "1", "source": op{"shot_id": "main", "revision": "1"}, "frame": 0, "view_camera": op{"transform": at(3, 2, 1), "camera": op{"focal_mm": 53, "aspect": "21:9"}}})
	for range 2 {
		if _, err := doc.ChangeShots(t.Context(), f.a, c); err != nil {
			t.Fatal(err)
		}
	}
	cat := catalog(t, f, id)
	if len(cat.Items) != 1 || cat.Revision != 2 || !reflect.DeepEqual(before, readScene(t, f.a, id)) {
		t.Fatalf("主世界或目录不符 %+v", cat)
	}
	a := cat.Items[0]
	got := viewShot(t, f, id, a)
	if got.Revision != 1 || len(got.Scene.Objects) != 2 || a.Aspect != "21:9" || a.FocalMM != 53 || got.object(t, a.CameraObjectID).Transform.Position[0] != 3 {
		t.Fatalf("取景未保留 %+v", a)
	}
	// Even a failed first save must not advance the catalog.
	data := op{"action": "capture", "document_id": id, "source": op{"shot_id": "main", "revision": "1"}, "frame": 0, "catalog_revision": "2", "camera_object_id": objectID(99)}
	_, err := doc.ChangeShots(t.Context(), f.a, command(t, data))
	wantErr(t, err, creativeops.ErrValidation)
	if !reflect.DeepEqual(cat, catalog(t, f, id)) {
		t.Fatal("失败污染目录")
	}
	t.Setenv("CREATIVE_SCENE_SHOTS_READONLY", "1")
	_, err = doc.ChangeShots(t.Context(), f.a, command(t, data))
	wantErr(t, err, doc.ErrShotReadOnly)
	if catalog(t, f, id).Writable || !reflect.DeepEqual(viewShot(t, f, id, a), got) {
		t.Fatal("回退后无法读取")
	}
}

func TestSceneShotsLegacyAndHistory(t *testing.T) {
	f := setup(t)
	id, cam, subject := shotScene(t, f.a)
	main := readScene(t, f.a, id)
	mustSend(t, f.a, batch{DocumentID: id, Expected: main.expect(placement(subject)), Operations: []any{animate(subject, sets(keyAt("transform.position", 0, []int{0, 0, 0}), keyAt("transform.position", 120, []int{4, 0, 0})))}})
	main = readScene(t, f.a, id)
	src := op{"shot_id": "main", "revision": main.Revision}
	convert := op{"action": "convert", "source": src, "marker_id": markerID(2)}
	first := mutateShot(t, f, id, convert)
	second := mutateShot(t, f, id, convert)
	if !second.Existing || second.ShotID != first.ShotID || len(catalog(t, f, id).Items) != 1 {
		t.Fatal("重复转换")
	}
	a := catalog(t, f, id).Items[0]
	if a.Frame != 10 || !reflect.DeepEqual(main.Scene, viewShot(t, f, id, a).Scene) {
		t.Fatal("转换破坏原动画")
	}
	copyResult := mutateShot(t, f, id, op{"action": "copy", "source": op{"shot_id": a.ID, "generation": a.Generation, "revision": "1"}})
	b := catalog(t, f, id).Items[1]
	if b.ID != copyResult.ShotID || b.Source.ShotID != a.ID || b.ID == a.ID {
		t.Fatal("复制来源")
	}
	mutateShot(t, f, id, op{"action": "reorder", "order": []string{b.ID, a.ID}})
	mutateShot(t, f, id, op{"action": "rename", "shot_id": b.ID, "title": "回眸"})
	if s := catalog(t, f, id).Items[0]; s.ID != b.ID || s.Title != "回眸" || s.Revision != 1 {
		t.Fatal("重排改名误写内容")
	}
	mutateShot(t, f, id, op{"action": "reframe", "source": op{"shot_id": a.ID, "generation": a.Generation, "revision": "1"}, "camera_object_id": cam, "frame": 36})
	av := viewShot(t, f, id, a)
	shotEdit(t, f, id, a, av.expect(append(units(cam), "objects")...), op{"op": "remove_objects", "object_ids": []string{cam}})
	if !catalog(t, f, id).Items[1].Missing {
		t.Fatal("相机已删除仍假装存在")
	}
	ctx := shotContext(t, id, a)
	old, err := doc.ReadSceneVersion(ctx, f.a, id, 1)
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		ShotFrame doc.ShotFrame `json:"shot_frame"`
	}
	if json.Unmarshal(old, &v) != nil || v.ShotFrame.Frame != 10 || v.ShotFrame.Missing {
		t.Fatal("原拍无法恢复")
	}
	_, err = doc.Command(ctx, f.a, command(t, op{"document_id": id, "expected_revision": "3", "operations": []op{{"op": "restore", "revision": "1"}}}))
	if err != nil {
		t.Fatal(err)
	}
	now := catalog(t, f, id).Items[1]
	if now.Missing || now.Revision != 4 || now.Frame != 10 || !reflect.DeepEqual(main.Scene, viewShot(t, f, id, a).Scene) || !reflect.DeepEqual(main, readScene(t, f.a, id)) {
		t.Fatal("原拍恢复破坏动画或其他镜")
	}
}

func TestSceneShotsOwnership(t *testing.T) {
	f := setup(t)
	id, cam, _ := photoSet(t, f)
	a := expose(t, f, id, cam)
	img := mediaRevision(t, f, f.a, "image")
	hdr := hdriRevision(t, f, f.a)
	av := viewShot(t, f, id, a)
	boxID := objectID(2)
	shotEdit(t, f, id, a, av.expect(content(boxID), "environment"), op{"op": "update_objects", "updates": []op{{"object_id": boxID, "material_slots": op{"main": principled(op{"maps": op{"ao": texture(img)}})}}}}, op{"op": "set_environment", "environment": hdriEnv(op{"kind": "hdri", "content_revision_id": hdr})})
	for _, r := range []string{img, hdr} {
		if _, err := f.db.Exec("DELETE FROM creative_revision_holds WHERE account_id=$1 AND id=$2", "scene-a", "hold-"+r); err != nil {
			t.Fatal(err)
		}
	}
	mutateShot(t, f, id, op{"action": "archive", "shot_id": a.ID})
	if !live(t, f.a, img) || !live(t, f.a, hdr) {
		t.Fatal("已归档分镜资源丢失")
	}
	if _, err := doc.Trash(t.Context(), f.a, command(t, op{"document_id": id})); err != nil {
		t.Fatal(err)
	}
	_, err := doc.Command(shotContext(t, id, a), f.a, command(t, batch{DocumentID: id, Expected: av.expect(content(boxID)), Operations: []any{levelEdit(boxID, 10)}}))
	wantErr(t, err, doc.ErrTrashed)
	if _, err = doc.Purge(t.Context(), f.a, command(t, op{"document_id": id})); err != nil {
		t.Fatal(err)
	}
	if live(t, f.a, img) || live(t, f.a, hdr) {
		t.Fatal("永久清理后资源未释放")
	}
	_, err = doc.Read(shotContext(t, id, a), f.a, id)
	wantErr(t, err, doc.ErrNotFound)
}

func TestSceneShotsReuseAndFork(t *testing.T) {
	f := setup(t)
	id, cam, _ := photoSet(t, f)
	main := readScene(t, f.a, id)
	model := objectID(6)
	first := main.object(t, model).Model.ContentRevisionID
	var a, b doc.SceneShot
	for i := 1; i <= 30; i++ {
		s := expose(t, f, id, cam)
		if i == 1 {
			a = s
		}
		if i == 2 {
			b = s
		}
		if i != 1 && i != 10 && i != 30 {
			continue
		}
		var uniqueContent, count, refs, size, media int
		err := f.db.QueryRow(`SELECT count(distinct j.content_revision_id),count(*),sum(pg_column_size(r.payload)),
 (SELECT count(*) FROM creative_scene_shot_refs WHERE account_id=$1 AND document_id=$2),
 (SELECT COALESCE(sum(byte_size),0) FROM creative_blobs WHERE account_id=$1)
 FROM creative_scene_shot_revisions j JOIN creative_content_revisions r ON j.account_id=r.account_id AND j.content_revision_id=r.id WHERE j.account_id=$1 AND j.document_id=$2`, "scene-a", id).Scan(&uniqueContent, &count, &size, &refs, &media)
		if err != nil || count != i || uniqueContent != 1 || refs != i {
			t.Fatalf("count=%d distinct=%d refs=%d %v", count, uniqueContent, refs, err)
		}
		t.Logf("%d 镜，复用场景 %d 份，引用 %d 行，场景负载 %d 字节，媒体 %d 字节", count, uniqueContent, refs, size/count, media)
	}
	av := viewShot(t, f, id, a)
	res := shotEdit(t, f, id, a, av.expect(content(model)), commit(t, "tall", stagePair(t, f, f.a), pillarGenerator(3), basicManifest(t), nil), op{"op": "set_instance_model", "object_id": model, "model": op{"ref": "tall"}})
	next := receiptModels(t, res)["tall"].ContentRevisionID
	if next == first || viewShot(t, f, id, a).object(t, model).Model.ContentRevisionID != next || viewShot(t, f, id, b).object(t, model).Model.ContentRevisionID != first || !reflect.DeepEqual(main, readScene(t, f.a, id)) {
		t.Fatal("模型串镜")
	}
}

func TestSceneShotsAgentUndo(t *testing.T) {
	f := setup(t)
	id, cam, lamp := photoSet(t, f)
	a, b := expose(t, f, id, cam), expose(t, f, id, cam)
	const run = "ccrn_phototest"
	ctx := shotContext(t, id, a)
	edit := func(in creativescene.EditInput) any {
		t.Helper()
		var out any
		if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			var err error
			out, err = creativescene.AgentEditInTx(ctx, tx, in)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	edit(creativescene.EditInput{DocumentID: id, RunID: run, BasedOn: 1, Operations: raws(t, levelEdit(lamp, 90))})
	shotEdit(t, f, id, b, viewShot(t, f, id, b).expect(content(lamp)), levelEdit(lamp, 80))
	changes, err := creativescene.RunChanges(ctx, f.a, id, run)
	if err != nil || len(changes.UndoAll) != 1 || changes.UndoAll[0].FromRevision != 1 {
		t.Fatalf("产物清单 %+v %v", changes, err)
	}
	if other, err := creativescene.RunChanges(shotContext(t, id, b), f.a, id, run); err != nil || len(other.Entries) > 0 {
		t.Fatalf("B 出现 A 的产物 %v %+v", err, other)
	}
	result := edit(creativescene.EditInput{DocumentID: id, RunID: "ccrn_revert", ConversationRuns: []string{run, "ccrn_revert"}, Operations: raws(t, op{"op": "revert_run", "run_id": "previous"})})
	r, ok := result.(creativescene.RevertResult)
	if !ok || r.RunID != run || r.RestoredCount != 1 || *viewShot(t, f, id, a).object(t, lamp).Light.Intensity != 50 || *viewShot(t, f, id, b).object(t, lamp).Light.Intensity != 80 || *readScene(t, f.a, id).object(t, lamp).Light.Intensity != 50 {
		t.Fatalf("撤回误伤 %+v", result)
	}
}

func TestSceneShotsExportAndFreshness(t *testing.T) {
	f := setup(t)
	sc := newSceneCanvas(t, f.a)
	id, cam, prop := sc.doc, objectID(1), objectID(2)
	addObjects(t, f.a, id, camera(cam, 1), box(prop, nil, 2))
	a, b := expose(t, f, id, cam), expose(t, f, id, cam)
	change := func(s doc.SceneShot, x float64) {
		shotEdit(t, f, id, s, viewShot(t, f, id, s).expect(placement(prop)), moveOp(prop, x))
	}
	change(a, 1)
	change(b, 2)
	rows := map[string][]string{}
	for _, pair := range [][]doc.SceneShot{{a, b}, {b, a}} {
		var shots []any
		for _, s := range pair {
			row := shot(cam, img("clay", stage(t, f, f.a, "image")))
			row["shot"] = op{"shot_id": s.ID, "generation": s.Generation, "revision": "2"}
			row["frame"] = 36
			shots = append(shots, row)
		}
		res, err := export(t, f.a, exportPayload(sc, 2, shots...))
		if err != nil || len(res.Nodes) != 2 {
			t.Fatalf("export %v %+v", err, res)
		}
		for i, n := range res.Nodes {
			if n.Shot == nil || n.Shot.ShotID != pair[i].ID || n.Shot.Revision != 2 {
				t.Fatal("回执来源不符")
			}
			rows[n.Shot.ShotID] = append(rows[n.Shot.ShotID], n.NodeID)
		}
	}
	states := func(aState string) {
		t.Helper()
		for shotID, nodes := range rows {
			for _, n := range nodes {
				got := canvasNode(t, f.a, sc.canvas, n)
				want := creativecanvas.BasedOnCurrent
				if shotID == a.ID {
					want = aState
				}
				if got.BasedOnState != want {
					t.Fatalf("分镜 %s 预期 %s，实际 %s", shotID, want, got.BasedOnState)
				}
			}
		}
	}
	states(creativecanvas.BasedOnCurrent)
	remove(t, f.a, id, []string{prop}, prop)
	states(creativecanvas.BasedOnCurrent)
	mutateShot(t, f, id, op{"action": "reframe", "source": op{"shot_id": a.ID, "revision": "2", "generation": 1}, "camera_object_id": cam, "frame": 43})
	states(creativecanvas.BasedOnStale)
	mutateShot(t, f, id, op{"action": "reframe", "source": op{"shot_id": a.ID, "revision": "3", "generation": 1}, "camera_object_id": cam, "frame": 36})
	states(creativecanvas.BasedOnCurrent)
	change(a, 3)
	states(creativecanvas.BasedOnStale)
}

func TestSceneShotsPinnedJob(t *testing.T) {
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	id, cam, lamp := photoSet(t, f)
	a := expose(t, f, id, cam)
	ctx := shotContext(t, id, a)
	create := func() *creativescene.ClaimedJob {
		t.Helper()
		input := creativescene.RenderInput{DocumentID: id, RunID: "ccrn_pinned", ToolCallID: uuid.NewString(), MarkerID: a.ID}
		if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			_, err := creativescene.CreateRenderJobInTx(ctx, tx, input)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if jobs, err := creativescene.ListActive(t.Context(), f.a, id); err != nil || len(jobs) > 0 {
			t.Fatalf("主世界误收分镜任务 %v %v", jobs, err)
		}
		c := claimOne(t, f.a)
		if c.Shot == nil || c.Shot.ShotID != a.ID || c.Shot.Generation != 1 {
			t.Fatal("任务丢失分镜归属")
		}
		return c
	}
	finish := func(job *creativescene.ClaimedJob, revision string) (creativescene.CompleteResponse, error) {
		return completeJob(t, f.a, uuid.NewString(), op{"job_id": job.ID, "claim_token": job.ClaimToken, "outcome": "succeeded",
			"render": op{"image_upload_id": stage(t, f, f.a, "image"), "scene_revision": revision}})
	}
	first := create()
	shotEdit(t, f, id, a, viewShot(t, f, id, a).expect(content(lamp)), levelEdit(lamp, 100))
	_, err := finish(first, "2")
	wantErr(t, err, creativeops.ErrValidation)
	done, err := finish(first, "1")
	if err != nil || done.State != creativescene.JobSucceeded {
		t.Fatalf("%+v %v", done, err)
	}
	later := create()
	mutateShot(t, f, id, op{"action": "archive", "shot_id": a.ID})
	mutateShot(t, f, id, op{"action": "unarchive", "shot_id": a.ID})
	done, err = finish(later, "2")
	if err != nil || done.State != creativescene.JobFailed {
		t.Fatalf("归档后的旧任务 %+v %v", done, err)
	}
}

func TestSceneShotsRollBackIncompleteCapture(t *testing.T) {
	f := setup(t)
	id, cam, _ := photoSet(t, f)
	before := readScene(t, f.a, id)
	// This constraint only exists inside the disposable test database. Fail
	// the very last write, after both head and initial journal row exist.
	if _, err := f.db.Exec("ALTER TABLE creative_scene_shot_refs ADD CONSTRAINT test_fail_retain CHECK(false)"); err != nil {
		t.Fatal(err)
	}
	c := command(t, op{"document_id": id, "catalog_revision": "1", "action": "capture", "camera_object_id": cam, "frame": 0, "source": op{"shot_id": "main", "revision": before.Revision}})
	if _, err := doc.ChangeShots(t.Context(), f.a, c); err == nil {
		t.Fatal("expected reference insertion to fail")
	}
	var rows int
	if err := f.db.QueryRow("SELECT (SELECT count(*) FROM creative_scene_shot_refs)+(SELECT count(*) FROM creative_scene_shot_revisions)+(SELECT count(*) FROM creative_scene_shots)").Scan(&rows); err != nil || rows != 0 {
		t.Fatal(rows, err)
	}
	if catalog(t, f, id).Revision != 1 || !reflect.DeepEqual(before, readScene(t, f.a, id)) {
		t.Fatal("failed capture changed the document")
	}
	if _, err := f.db.Exec("ALTER TABLE creative_scene_shot_refs DROP CONSTRAINT test_fail_retain"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := doc.ChangeShots(t.Context(), f.a, c); err != nil {
			t.Fatal(err)
		}
	}
	if len(catalog(t, f, id).Items) != 1 {
		t.Fatal("retry duplicated a shot")
	}
}

func TestSceneShotsConcurrentEditsAndDirectory(t *testing.T) {
	f := setup(t)
	id, cam, lamp := photoSet(t, f)
	a, b := expose(t, f, id, cam), expose(t, f, id, cam)
	first := viewShot(t, f, id, a)
	// Commands from two tabs carry the same unit versions. The directory
	// changes alone cannot invalidate an edit to an object.
	old := catalog(t, f, id)
	stale := command(t, op{"document_id": id, "catalog_revision": old.Revision, "action": "reorder", "order": []string{b.ID, a.ID}})
	mutateShot(t, f, id, op{"action": "rename", "shot_id": a.ID, "title": "灯位"})
	_, err := doc.ChangeShots(t.Context(), f.a, stale)
	wantErr(t, err, doc.ErrConflict)
	ctx := shotContext(t, id, a)
	edit := func(n int) creativeops.Command {
		return command(t, batch{DocumentID: id, Expected: first.expect(content(lamp)), Operations: []any{levelEdit(lamp, n)}})
	}
	barrier := make(chan struct{})
	done := make(chan error, 2)
	for _, c := range []creativeops.Command{edit(14), edit(97)} {
		go func() { <-barrier; _, err := doc.Command(ctx, f.a, c); done <- err }()
	}
	close(barrier)
	one, two := <-done, <-done
	if !((one == nil && errors.Is(two, doc.ErrConflict)) || (two == nil && errors.Is(one, doc.ErrConflict))) {
		t.Fatalf("overlapping writes %v / %v", one, two)
	}
	step := objectID(2)
	result := shotEdit(t, f, id, a, first.expect(placement(step)), moveOp(step, 2))
	if result.BeforeRevision != 2 || result.Revision != 3 || viewShot(t, f, id, b).Revision != 1 {
		t.Fatalf("independent unit %+v", result)
	}
	// Same run and object IDs on another target must not authorize an
	// operation replay or adopt numerical revisions from it.
	if _, err = doc.Command(shotContext(t, id, b), f.a, command(t, op{"document_id": id, "expected_revision": "1", "operations": []op{{"op": "restore", "revision": "3"}}})); err == nil {
		t.Fatal("B restored A's revision")
	}
	if viewShot(t, f, id, b).Revision != 1 {
		t.Fatal("bad restore modified B")
	}
}

func TestSceneShotsAssetAndPreview(t *testing.T) {
	f := setup(t)
	id, cam, _ := photoSet(t, f)
	a := expose(t, f, id, cam)
	b := expose(t, f, id, cam)
	boxID := objectID(2)
	img := mediaRevision(t, f, f.a, "image")
	av := viewShot(t, f, id, a)
	shotEdit(t, f, id, a, av.expect(content(boxID)), op{"op": "update_objects", "updates": []op{{"object_id": boxID, "material_slots": op{"main": principled(op{"maps": op{"base_color": texture(img)}})}}}})
	av = viewShot(t, f, id, a)
	input := creativescene.SaveMaterialInput{DocumentID: id, Shot: &creativescene.LibraryShot{ShotID: a.ID, Generation: a.Generation}, ObjectID: boxID, SlotID: "main", ExpectedObjectRev: contentRev(t, av, boxID), ThumbnailUploadID: stage(t, f, f.a, "image"), Target: creativelibrary.ImportTarget{Title: "仅此镜的石板"}}
	_, saved, err := saveMaterial(t, f.a, command(t, input))
	if err != nil {
		t.Fatal(err)
	}
	_, m := materialPayload(t, f.a, saved.ContentRevisionID)
	if m.Source.ShotID != a.ID || m.Source.Revision != 2 || !reflect.DeepEqual(heldTextures(t, f, saved.ContentRevisionID), []string{img}) {
		t.Fatalf("asset source %+v", m.Source)
	}
	var buf bytes.Buffer
	if err = jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, 8, 5)), nil); err != nil {
		t.Fatal(err)
	}
	thumb := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
	data := op{"action": "preview", "source": op{"shot_id": a.ID, "revision": "2", "generation": 1}, "preview": thumb}
	before := catalog(t, f, id)
	mutateShot(t, f, id, data)
	cat := catalog(t, f, id)
	if !cat.Items[0].PreviewReady || cat.Items[1].PreviewReady || cat.Revision != before.Revision || cat.Items[0].Revision != 2 {
		t.Fatalf("preview polluted catalog %+v", cat)
	}
	prev, err := doc.ReadShotPreview(t.Context(), f.a, id, a.ID, 2)
	if err != nil || prev.Preview != thumb {
		t.Fatal(err)
	}
	if _, err = doc.ReadShotPreview(t.Context(), f.b, id, a.ID, 2); err == nil {
		t.Fatal("cross-account preview")
	}
	if _, err = doc.ReadShotPreview(t.Context(), f.a, id, b.ID, 2); err == nil {
		t.Fatal("cross-shot preview")
	}
	shotEdit(t, f, id, a, av.expect(placement(boxID)), moveOp(boxID, 3))
	if catalog(t, f, id).Items[0].PreviewReady {
		t.Fatal("old preview used as current")
	}
	if _, err = doc.ChangeShots(t.Context(), f.a, command(t, data)); err == nil {
		t.Fatal("late preview replaced current")
	}
	revokeDisplay(t, f, img)
	if _, err = doc.ReadShotPreview(t.Context(), f.a, id, a.ID, 2); err == nil {
		t.Fatal("old preview ignores revocation")
	}
}

func TestSceneShotsLegacyCastIdentityAndDeletedMarker(t *testing.T) {
	f := setup(t)
	id, cam, _ := photoSet(t, f)
	other := objectID(8)
	addObjects(t, f.a, id, camera(other, 8))
	before := readScene(t, f.a, id)
	old, variant, third := shotMarker(1, 36, cam), shotMarker(2, 36, cam), shotMarker(3, 36, other)
	old["cast_refs"] = []op{{"actor_id": objectID(4), "node_id": "cwnode_" + uuid.NewString(), "revision_id": "ccrv_" + uuid.NewString()}}
	ref := creativescene.CastReference{ActorID: objectID(4), NodeID: "cwnode_" + uuid.NewString(), RevisionID: "ccrv_" + uuid.NewString()}
	variant["cast_refs"] = []creativescene.CastReference{ref}
	variant["variant_of"], variant["variant_kind"] = markerID(1), "pose"
	mustSend(t, f.a, batch{DocumentID: id, Expected: before.expect("timeline"), Operations: []any{setMarkers(old, variant, third)}})
	source := readScene(t, f.a, id)
	mustSend(t, f.a, batch{DocumentID: id, Expected: source.expect("timeline"), Operations: []any{setMarkers()}})
	now := readScene(t, f.a, id)
	convert := op{"action": "convert", "marker_id": markerID(2), "source": op{"shot_id": "main", "revision": source.Revision}}
	mutateShot(t, f, id, convert)
	mutateShot(t, f, id, convert)
	shots := catalog(t, f, id)
	if len(shots.Items) != 1 {
		t.Fatal("conversion was not idempotent")
	}
	s := shots.Items[0]
	raw, err := doc.ReadSceneVersion(shotContext(t, id, s), f.a, id, 1)
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Frame doc.ShotFrame `json:"shot_frame"`
	}
	var refs []creativescene.CastReference
	if json.Unmarshal(raw, &v) != nil || json.Unmarshal(v.Frame.CastRefs, &refs) != nil || !reflect.DeepEqual(refs, []creativescene.CastReference{ref}) {
		t.Fatalf("incorrect cast %v", refs)
	}
	saved := viewShot(t, f, id, s)
	if !reflect.DeepEqual(saved.Scene, source.Scene) || s.Frame != 36 || s.CameraObjectID != cam || s.Source.Revision != source.Revision {
		t.Fatal("lost timeline, cast or relationship")
	}
	convert["source"] = op{"shot_id": "main", "revision": now.Revision}
	convert["catalog_revision"] = shots.Revision
	if _, err = doc.ChangeShots(t.Context(), f.a, command(t, convert)); err == nil {
		t.Fatal("created old shot from unrelated current scene")
	}
	if !reflect.DeepEqual(readScene(t, f.a, id), now) {
		t.Fatal("converting history changed the current world")
	}
}

func TestSceneShotsMissingBuiltinDoesNotInventAnOriginal(t *testing.T) {
	f := setup(t)
	id := createScene(t, f.a)
	cam := objectID(1)
	t.Run("place versioned builtin", func(t *testing.T) {
		useTestBodies(t)
		addObjects(t, f.a, id, camera(cam, 1), body(objectID(4), 4, testFemale))
	})
	if _, exists := creativescene.BuiltinModelByID(testFemale); exists {
		t.Fatal("temporary fixture still installed")
	}
	_, err := doc.ChangeShots(t.Context(), f.a, command(t, op{"document_id": id, "action": "capture", "catalog_revision": "1", "source": op{"shot_id": "main", "revision": "2"}, "frame": 0, "camera_object_id": cam}))
	if !errors.Is(err, creativescene.ErrModelUnavailable) {
		t.Fatalf("missing builtin %v", err)
	}
	if len(catalog(t, f, id).Items) != 0 {
		t.Fatal("partial capture")
	}
}

func TestSceneShotsReadOnlyDrain(t *testing.T) {
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	id, cameraID, lamp := photoSet(t, f)
	a := expose(t, f, id, cameraID)
	ctx := shotContext(t, id, a)
	before := viewShot(t, f, id, a)
	queue := func(at context.Context) (creativescene.Job, error) {
		args := creativescene.RenderInput{DocumentID: id, RunID: "ccrn_frozen", ToolCallID: uuid.NewString(), CameraObjectID: cameraID}
		var task creativescene.Job
		err := f.a.WithTxScope(at, func(tx store.TxAccountScope) error {
			var err error
			task, err = creativescene.CreateRenderJobInTx(at, tx, args)
			return err
		})
		return task, err
	}
	if _, err := queue(ctx); err != nil {
		t.Fatal(err)
	}
	inFlight := claimOne(t, f.a)
	held, err := queue(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("CREATIVE_SCENE_SHOTS_READONLY", "1")
	_, err = queue(ctx)
	wantErr(t, err, doc.ErrShotReadOnly)
	_, err = doc.Command(ctx, f.a, command(t, batch{DocumentID: id, Expected: before.expect(content(lamp)), Operations: []any{levelEdit(lamp, 90)}}))
	wantErr(t, err, doc.ErrShotReadOnly)
	world, err := queue(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if j := claimOne(t, f.a); j.ID != world.ID || j.Shot != nil {
		t.Fatal("只读分镜阻塞主世界")
	}
	done, err := completeJob(t, f.a, uuid.NewString(), op{"job_id": inFlight.ID, "claim_token": inFlight.ClaimToken,
		"outcome": "succeeded", "render": op{"image_upload_id": stage(t, f, f.a, "image"), "scene_revision": "1"}})
	if err != nil || done.State != creativescene.JobFailed || done.Result.Failure == nil {
		t.Fatalf("只读期间接纳了迟到结果 %+v %v", done, err)
	}
	main := readScene(t, f.a, id)
	mustSend(t, f.a, batch{DocumentID: id, Expected: main.expect(content(lamp)), Operations: []any{levelEdit(lamp, 80)}})
	if !reflect.DeepEqual(viewShot(t, f, id, a), before) || catalog(t, f, id).Writable {
		t.Fatal("只读期间分镜发生变化")
	}
	t.Setenv("CREATIVE_SCENE_SHOTS_READONLY", "0")
	if j := claimOne(t, f.a); j.ID != held.ID || j.Shot == nil || j.Shot.ShotID != a.ID {
		t.Fatal("恢复后未能领回先前的原镜任务")
	}
}
