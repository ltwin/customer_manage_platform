package httpapi_test

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestImageRunChangesHTTP(t *testing.T) {
	ctx := t.Context()
	router, st, tokens, url := newCustomerAPIRouterWithURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err = db.Exec(`UPDATE accounts SET status='active' WHERE id='` + testAcctID + `'; INSERT INTO accounts(id,password_hash,status) VALUES('acct-other','test','active')`); err != nil {
		t.Fatal(err)
	}
	scope := st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	token := issueToken(t, tokens, testAcctID)
	create := func() (string, string) {
		t.Helper()
		r, err := creativecanvas.CreateProject(ctx, scope, creativeCommand(t, creativecanvas.CreateProjectInput{Name: "产物"}))
		if err != nil {
			t.Fatal(err)
		}
		var p creativecanvas.ProjectResult
		if err = json.Unmarshal(r.Outcome.Response, &p); err != nil {
			t.Fatal(err)
		}
		node := "cwnode_" + uuid.NewString()
		if _, err = creativecanvas.AddNode(ctx, scope, creativeCommand(t, creativecanvas.AddNodeInput{CanvasID: p.CanvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, Title: "调色", ExpectedTopologyRevision: 1})); err != nil {
			t.Fatal(err)
		}
		c, err := creativecanvas.GetCanvas(ctx, scope, p.CanvasID)
		if err != nil {
			t.Fatal(err)
		}
		return *c.Nodes[0].DocumentID, seedImageRun(t, scope, p)
	}
	doc, run := create()
	_, foreign := create()
	path := "documents/" + doc
	get := func(tok, id, query string, status int) selectionJSON {
		t.Helper()
		w := shootPlanningRequest(t, router, "GET", "/api/v1/creative/"+path+"/run-changes?run_id="+id+query, tok, "", "")
		if w.Code != status {
			t.Fatalf("GET want %d got %d %s", status, w.Code, w.Body)
		}
		var resp selectionJSON
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		return resp
	}
	get(issueToken(t, tokens, "acct-other"), run, "", 404)
	get(token, foreign, "", 404)
	empty := get(token, run, "", 200)
	if empty["type_key"] != "layered_image" || empty["before_revision"] != nil || empty["undo_all"] != nil {
		t.Fatal(empty)
	}
	const id = "lyr_0123456789ABCDEFGHIJK"
	const key = "layer:" + id
	post := selectionPoster(t, router, token)
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{"layers": "1"}, "operations": []any{selectionJSON{"op": "add_layers", "layers": []creativeimagedoc.Layer{{ID: id, Name: "底图", Kind: "pixel", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}}}}}, true, 200)
	paint := func(rev string, value float64) {
		t.Helper()
		_, err := creativedocument.CommandAs(ctx, scope, creativedocument.Actor{Kind: "agent", RunID: &run}, creativeCommand(t, selectionJSON{"document_id": doc, "expected": selectionJSON{key: rev}, "operations": []any{selectionJSON{"op": "update_layers", "layers": []any{selectionJSON{"id": id, "opacity": value}}}}}))
		if err != nil {
			t.Fatal(err)
		}
	}
	// A same-colour protection changes the plan without updating the image.
	watch := watchImageChanges(t, st, scope, doc)
	cover := []byte{0xff}
	opID := uuid.NewString()
	proof := post(path+"/image-inputs?image_render=adjustments-v2", selectionJSON{
		"kind": "evidence", "revision": "2", "read_revision": "2", "session_id": "other-page",
		"layer_id": id, "face": "image", "target_operation_id": opID, "coverage": cover,
		"upload_id": fmt.Sprintf("cov_%x", sha256.Sum256(cover)),
	}, true, 200)
	selectionPosterKey(t, router, token, opID)(path+"/image-protections?image_render=adjustments-v2",
		selectionJSON{"layer_id": id, "face": "image", "revision": "2", "evidence_id": proof["input_id"]}, true, 200)
	watch(true)
	paint("2", 0.6)
	// The photographer changes the same layer's pixel face between
	// two adjustments. The preview and both directions must keep that root.
	bounds := creativeimagedoc.Bounds{Width: 2, Height: 1}
	root, err := creativeimagedoc.CreateManifest(ctx, scope, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: bounds})
	if err != nil {
		t.Fatal(err)
	}
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{
		"expected": selectionJSON{"meta": "1", "canvas": "1", key: "3", key + ":pixels": "2"},
		"operations": []any{
			selectionJSON{"op": "rename", "title": "手工修订"},
			selectionJSON{"op": "set_layer_pixels", "id": id, "manifest_root_id": root, "pixel_bounds": bounds},
		},
	}, true, 200)
	paint("3", 0.3)
	read := func() selectionJSON { return get(token, run, "", 200) }
	plan := read()
	keys := plan["undo_all"].(selectionJSON)["keys"].([]any)
	if len(keys) != 2 || keys[0] == keys[1] || plan["before_revision"] != "2" {
		t.Fatal(plan)
	}
	decision := func(plan selectionJSON, kind, extent string, keys []any, status int) selectionJSON {
		t.Helper()
		return post(path+"/image-run-decisions?image_render=adjustments-v2", selectionJSON{"action": kind, "scope": extent, "run_id": run, "keys": keys, "at_revision": plan["current_revision"], "plan_id": plan["plan_id"], "event_seq": plan["event_seq"]}, true, status)
	}
	preview := func(k string, want float64) {
		t.Helper()
		image := get(token, run, "&preview_key="+k+"&plan_id="+plan["plan_id"].(string), 200)["preview"].(selectionJSON)
		if image["layers"].([]any)[0].(selectionJSON)["manifest_root_id"] != root || image["layers"].([]any)[0].(selectionJSON)["opacity"] != want {
			t.Fatal(image)
		}
	}
	preview("all", 1)
	preview(keys[1].(string), 0.6)
	decision(plan, "revert", "run", keys[1:], 409)
	decision(plan, "revert", "entries", []any{keys[1], keys[1]}, 400)
	if got := decision(plan, "keep", "entries", keys[1:], 200); got["revision"] != "5" {
		t.Fatal(got)
	}
	decision(plan, "revert", "run", keys, 409)
	plan = read()
	if plan["entries"].([]any)[1].(selectionJSON)["status"] != "kept" {
		t.Fatal(plan)
	}
	if got := decision(plan, "revert", "entries", keys[1:], 200); got["revision"] != "6" {
		t.Fatal(got)
	}
	if got := decision(read(), "reapply", "entries", keys[1:], 200); got["revision"] != "7" {
		t.Fatal(got)
	}
	if got := decision(read(), "revert", "run", keys, 200); got["revision"] != "8" {
		t.Fatal(got)
	}
	check := func(want float64) {
		t.Helper()
		w := shootPlanningRequest(t, router, "GET", "/api/v1/creative/"+path+"?image_render=adjustments-v2", token, "", "")
		var v selectionJSON
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil || v["title"] != "手工修订" || v["image"].(selectionJSON)["layers"].([]any)[0].(selectionJSON)["manifest_root_id"] != root || v["image"].(selectionJSON)["layers"].([]any)[0].(selectionJSON)["opacity"] != want {
			t.Fatal(w.Body)
		}
	}
	check(1)
	if got := decision(read(), "reapply", "run", keys, 200); got["revision"] != "9" {
		t.Fatal(got)
	}
	check(.3)
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{key: "9"}, "operations": []any{selectionJSON{"op": "update_layers", "layers": []any{selectionJSON{"id": id, "opacity": .8}}}}}, true, 200)
	conflicted := read()
	if conflicted["undo_all"] != nil || conflicted["entries"].([]any)[1].(selectionJSON)["status"] != "conflict" {
		t.Fatal(conflicted)
	}
	decision(conflicted, "revert", "run", keys, 409)
	check(.8)
	post(path+"/commands", selectionJSON{"expected": selectionJSON{key: "10"}, "operations": []any{selectionJSON{"op": "apply_run_decision"}}}, true, 400)

	// Agent callbacks and photographer decisions take the same document lock.
	// Hold an adopted transaction open while submitting the old empty plan.
	start := func(id, unit string) creativeimagedoc.RunStep {
		t.Helper()
		step := creativeimagedoc.RunStep{DocumentID: doc, RunID: run, StepID: id}
		if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			return creativeimagedoc.StartRunStepInTx(ctx, tx, step, []string{unit})
		}); err != nil {
			t.Fatal(err)
		}
		return step
	}
	finish := func(step creativeimagedoc.RunStep, hold func()) error {
		raw, _ := json.Marshal(selectionJSON{"document_id": step.DocumentID, "expected": selectionJSON{"meta": "1"}, "operations": []any{selectionJSON{"op": "rename", "title": "助手完成"}}})
		return scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			_, err := creativeimagedoc.FinishRunStepInTx(ctx, tx, step, raw)
			if hold != nil {
				hold()
			}
			return err
		})
	}
	doc, run = create()
	path = "documents/" + doc
	step := start("first", "meta")
	plan = read()
	if plan["pending_count"] != float64(1) || plan["undo_all"] != nil {
		t.Fatal(plan)
	}
	locked, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() { done <- finish(step, func() { close(locked); <-release }) }()
	select {
	case <-locked:
	case err := <-done:
		t.Fatal(err)
	}
	cmd := creativeCommand(t, selectionJSON{"document_id": doc, "run_id": run, "action": "revert", "scope": "run", "keys": []any{}, "at_revision": "1", "plan_id": plan["plan_id"], "event_seq": plan["event_seq"]})
	stale := make(chan error, 1)
	go func() { _, err := creativeimagedoc.DecideRun(ctx, scope, cmd); stale <- err }()
	close(release)
	if err = <-done; err != nil {
		t.Fatal(err)
	}
	if err = <-stale; !errors.Is(err, creativeimagedoc.ErrResolutionStale) {
		t.Fatal("stale plan accepted", err)
	}
	decision(plan, "revert", "run", []any{}, 409)
	if got := read(); got["current_revision"] != "2" || got["sealed"] != false || got["pending_count"] != float64(0) {
		t.Fatal(got)
	}
	// Revoke only the dependency of the selected entry.
	dependent := start("old", "meta")
	unrelated := start("other", "canvas")
	plan = read()
	if got := decision(plan, "revert", "entries", plan["undo_all"].(selectionJSON)["keys"].([]any), 200); got["pending_count"] != float64(1) {
		t.Fatal(got)
	}
	if err := finish(dependent, nil); !errors.Is(err, creativeimagedoc.ErrResolutionStale) {
		t.Fatal(err)
	}
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := creativeimagedoc.FinishRunStepInTx(ctx, tx, unrelated, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	doc, run = create()
	path = "documents/" + doc
	step = start("late", "meta")
	// Page boundaries bind to the pending set even if the revision did not move.
	for i := 0; i < 100; i++ {
		start(fmt.Sprint(i), "canvas")
	}
	plan = read()
	cursor := plan["next_cursor"].(string)
	if len(plan["entries"].([]any)) != 100 || len(get(token, run, "&cursor="+cursor, 200)["entries"].([]any)) != 1 {
		t.Fatal("page size")
	}
	if got := decision(plan, "revert", "run", []any{}, 200); got["revision"] != "1" || got["pending_count"] != float64(0) || got["state"] != "sealed" {
		t.Fatal(got)
	}
	get(token, run, "&cursor="+cursor, 409)
	if err := finish(step, nil); !errors.Is(err, creativeimagedoc.ErrResolutionStale) {
		t.Fatal(err)
	}
	if _, err = creativedocument.CommandAs(ctx, scope, creativedocument.Actor{Kind: "agent", RunID: &run}, creativeCommand(t, selectionJSON{"document_id": doc, "expected": selectionJSON{"meta": "1"}, "operations": []any{selectionJSON{"op": "rename", "title": "迟到"}}})); !errors.Is(err, creativeimagedoc.ErrResolutionStale) {
		t.Fatal(err)
	}
	if got := read(); got["current_revision"] != "1" || got["sealed"] != true || got["pending_count"] != float64(0) || got["event_seq"] != "2" {
		t.Fatal(got)
	}
	// Two changes cancel visually. Retain their keys and receipts but don't
	// manufacture an extra document revision. A missing history must still
	// allow the owner to stop pending work without a partial reversal.
	doc, run = create()
	path = "documents/" + doc
	rename := func(rev, name string) {
		t.Helper()
		if _, err := creativedocument.CommandAs(ctx, scope, creativedocument.Actor{Kind: "agent", RunID: &run}, creativeCommand(t, selectionJSON{
			"document_id": doc, "expected": selectionJSON{"meta": rev}, "operations": []any{selectionJSON{"op": "rename", "title": name}},
		})); err != nil {
			t.Fatal(err)
		}
	}
	old, err := creativedocument.Read(ctx, scope, doc)
	if err != nil {
		t.Fatal(err)
	}
	var initial struct {
		Title string `json:"title"`
	}
	if err := json.Unmarshal(old, &initial); err != nil {
		t.Fatal(err)
	}
	rename("1", "暂定名称")
	rename("2", initial.Title)
	plan = read()
	keys = plan["undo_all"].(selectionJSON)["keys"].([]any)
	watch = watchImageChanges(t, st, scope, doc)
	rollback := errors.New("abandon pending right")
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		step := creativeimagedoc.RunStep{DocumentID: doc, RunID: run, StepID: "abandoned"}
		if err := creativeimagedoc.StartRunStepInTx(ctx, tx, step, []string{"meta"}); err != nil {
			return err
		}
		return rollback
	}); !errors.Is(err, rollback) {
		t.Fatal(err)
	}
	watch(false)
	if got := decision(plan, "keep", "run", keys, 200); got["revision"] != "3" {
		t.Fatal(got)
	}
	watch(true)
	if got := decision(read(), "revert", "entries", keys, 200); got["revision"] != "3" || got["event_seq"] != "5" {
		t.Fatal(got)
	}
	watch(true)
	if got := decision(read(), "reapply", "run", keys, 200); got["revision"] != "3" || got["event_seq"] != "6" {
		t.Fatal(got)
	}
	watch(true)
	cancelled := start("cancel", "meta")
	watch(true)
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := creativeimagedoc.FinishRunStepInTx(ctx, tx, cancelled, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	watch(true)
	start("new", "meta")
	watch(true)
	if _, err := db.Exec(`INSERT INTO creative_image_collaboration_events(account_id,document_id,revision,seq,kind)
   SELECT $1,$2,3,seq,'protection' FROM generate_series(7,5010) seq`, testAcctID, doc); err != nil {
		t.Fatal(err)
	}
	plan = read()
	if plan["truncated"] != true || plan["undo_all"] != nil {
		t.Fatal(plan)
	}
	decision(plan, "revert", "run", keys, 409)
	if got := decision(plan, "seal", "run", []any{}, 200); got["revision"] != "3" || got["pending_count"] != float64(0) {
		t.Fatal(got)
	}
	watch(true)

	// A later independent field must survive both directions. An ABA on
	// the same field must remain visible even though the head matches.
	doc, run = create()
	path = "documents/" + doc
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{"layers": "1"}, "operations": []any{selectionJSON{"op": "add_layers", "layers": []creativeimagedoc.Layer{{ID: id, Name: "原名", Kind: "pixel", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}}}}}, true, 200)
	paint("2", .6)
	manual := func(at, field string, v any) {
		t.Helper()
		post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{key: at}, "operations": []any{selectionJSON{"op": "update_layers", "layers": []selectionJSON{{"id": id, field: v}}}}}, true, 200)
	}
	manual("3", "name", "保留名称")
	plan = read()
	if plan["undo_all"] == nil {
		t.Fatal("independent name blocked opacity", plan)
	}
	keys = plan["undo_all"].(selectionJSON)["keys"].([]any)
	assertLayer := func(img selectionJSON, opacity float64) {
		t.Helper()
		l := img["layers"].([]any)[0].(selectionJSON)
		if l["name"] != "保留名称" || l["opacity"] != opacity {
			t.Fatal(l)
		}
	}
	assertLayer(get(token, run, "&preview_key=all&plan_id="+plan["plan_id"].(string), 200)["preview"].(selectionJSON), 1)
	for _, action := range []string{"revert", "reapply"} {
		decision(read(), action, "run", keys, 200)
		w := shootPlanningRequest(t, router, "GET", "/api/v1/creative/"+path+"?image_render=adjustments-v2", token, "", "")
		var out selectionJSON
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		assertLayer(out["image"].(selectionJSON), map[string]float64{"revert": 1, "reapply": .6}[action])
	}
	manual("6", "opacity", .8)
	manual("7", "opacity", .6)
	plan = read()
	if plan["undo_all"] != nil {
		t.Fatal("ABA not guarded", plan)
	}
	decision(plan, "revert", "run", keys, 409)
	// An intervening edit to B must not turn an A stroke into a
	// document conflict, before staging or between staging and adoption.
	doc, run = create()
	path = "documents/" + doc
	const otherID = "lyr_0123456789ABCDEFGHIJL"
	a := creativeimagedoc.Layer{ID: id, Name: "A", Kind: "pixel", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}
	other := a
	other.ID, other.Name, other.Order = otherID, "B", 1
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{"layers": "1"}, "operations": []any{selectionJSON{"op": "add_layers", "layers": []creativeimagedoc.Layer{a, other}}}}, true, 200)
	changeOther := func(at string, alpha float64) {
		t.Helper()
		post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{"layer:" + otherID: at}, "operations": []any{selectionJSON{"op": "update_layers", "layers": []selectionJSON{{"id": otherID, "opacity": alpha}}}}}, true, 200)
	}
	stageStroke := func(opID, rev string, status int) any {
		t.Helper()
		return post(path+"/image-inputs?image_render=adjustments-v2", selectionJSON{
			"kind": "evidence", "revision": rev, "read_revision": rev, "session_id": "other-page", "layer_id": id, "face": "image",
			"target_operation_id": opID, "coverage": cover, "upload_id": fmt.Sprintf("cov_%x", sha256.Sum256(cover)),
		}, true, status)["input_id"]
	}
	changeOther("2", .8)
	protectID := uuid.NewString()
	proofID := stageStroke(protectID, "2", 200)
	changeOther("3", .7)
	protection := selectionPosterKey(t, router, token, protectID)(path+"/image-protections?image_render=adjustments-v2", selectionJSON{
		"layer_id": id, "face": "image", "revision": "2", "evidence_id": proofID}, true, 200)
	if protection["revision"] != "4" {
		t.Fatal(protection)
	}
	writeID := uuid.NewString()
	proofID = stageStroke(writeID, "4", 200)
	changeOther("4", .6)
	result := selectionPosterKey(t, router, token, writeID)(path+"/commands?image_render=adjustments-v2", selectionJSON{
		"expected":   selectionJSON{"canvas": "1", key: "2", key + ":pixels": "2"},
		"operations": []any{selectionJSON{"op": "set_layer_pixels", "id": id, "manifest_root_id": root, "pixel_bounds": bounds, "evidence_id": proofID}},
	}, true, 200)
	if result["revision"] != "6" {
		t.Fatal(result)
	}
	stageStroke(uuid.NewString(), "4", 409)
	inverse := func(source, at string, status int) {
		t.Helper()
		post(path+"/commands?image_render=adjustments-v2", selectionJSON{
			"history_source_revision": source,
			"expected":                selectionJSON{"canvas": "1", key: "2", key + ":pixels": at},
			"operations":              []any{selectionJSON{"op": "set_layer_pixels", "id": id, "manifest_root_id": "", "pixel_bounds": creativeimagedoc.Bounds{}}},
		}, true, status)
	}
	// The other page's stamp changes only seq. The inverse must fail
	// under the same document lock, without publishing an action or receipt.
	protectID = uuid.NewString()
	proofID = stageStroke(protectID, "6", 200)
	same := selectionPosterKey(t, router, token, protectID)(path+"/image-protections?image_render=adjustments-v2", selectionJSON{
		"layer_id": id, "face": "image", "revision": "6", "evidence_id": proofID}, true, 200)
	inverse("6", "6", 409)
	if got := read(); got["current_revision"] != "6" || got["event_seq"] != same["seq"] {
		t.Fatal(got)
	}
	// A protected A cannot be adopted after another writer has read A
	// to create B, even though A's pixel root itself did not change.
	readID := uuid.NewString()
	readProof := stageStroke(readID, "6", 200)
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{
		"expected":   selectionJSON{"layers": "2"},
		"operations": []any{selectionJSON{"op": "duplicate_layers", "layers": []selectionJSON{{"id": "lyr_0123456789ABCDEFGHIJM", "parent_id": nil, "order": 2, "source_id": id}}}},
	}, true, 200)
	selectionPosterKey(t, router, token, readID)(path+"/image-protections?image_render=adjustments-v2", selectionJSON{
		"layer_id": id, "face": "image", "revision": "6", "evidence_id": readProof}, true, 409)
	if latest := read(); latest["current_revision"] != "7" {
		t.Fatal(latest)
	}

	// On a fresh document the first reversal publishes a linked action.
	// A protection granted on that revision fences the redo too.
	doc, run = create()
	path = "documents/" + doc
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{"layers": "1"}, "operations": []any{selectionJSON{"op": "add_layers", "layers": []creativeimagedoc.Layer{a}}}}, true, 200)
	writePixels := func(at, source string, status int) {
		t.Helper()
		body := selectionJSON{"expected": selectionJSON{"canvas": "1", key: "2", key + ":pixels": at},
			"operations": []any{selectionJSON{"op": "set_layer_pixels", "id": id, "manifest_root_id": root, "pixel_bounds": bounds}}}
		if source != "" {
			body["history_source_revision"] = source
		}
		post(path+"/commands?image_render=adjustments-v2", body, true, status)
	}
	writePixels("2", "", 200)
	inverse("3", "3", 200)
	protectID = uuid.NewString()
	proofID = stageStroke(protectID, "4", 200)
	selectionPosterKey(t, router, token, protectID)(path+"/image-protections?image_render=adjustments-v2", selectionJSON{
		"layer_id": id, "face": "image", "revision": "4", "evidence_id": proofID}, true, 200)
	writePixels("4", "4", 409)
	if got := read(); got["current_revision"] != "4" {
		t.Fatal(got)
	}
	// A staged protection has no priority over an already adopted
	// reversal. Whichever acquires the lock first, only one may publish.
	writePixels("4", "", 200)
	protectID = uuid.NewString()
	proofID = stageStroke(protectID, "5", 200)
	protectCmd := creativeCommand(t, selectionJSON{"document_id": doc, "layer_id": id, "face": "image", "revision": "5", "evidence_id": proofID})
	protectCmd.OperationID = protectID
	reverseCmd := creativeCommand(t, selectionJSON{
		"document_id": doc, "history_source_revision": "5", "expected": selectionJSON{"canvas": "1", key: "2", key + ":pixels": "5"},
		"operations": []any{selectionJSON{"op": "set_layer_pixels", "id": id, "manifest_root_id": "", "pixel_bounds": creativeimagedoc.Bounds{}}},
	})
	protected := make(chan error, 1)
	go func() {
		_, err := creativeimagedoc.ProtectStroke(ctx, scope, protectCmd)
		protected <- err
	}()
	_, reverseErr := creativedocument.Command(ctx, scope, reverseCmd)
	protectErr := <-protected
	if (protectErr == nil) == (reverseErr == nil) || !errors.Is(errors.Join(protectErr, reverseErr), creativeimagedoc.ErrResolutionStale) {
		t.Fatal("expected one winner", protectErr, reverseErr)
	}
	// A published batch B can contain several local gestures. A link
	// to B is insufficient to cross it until *all* its effects are undone.
	doc, run = create()
	path = "documents/" + doc
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{"layers": "1"}, "operations": []any{selectionJSON{"op": "add_layers", "layers": []creativeimagedoc.Layer{a}}}}, true, 200)
	manual("2", "opacity", .8)
	manual("3", "opacity", .6)
	undoOpacity := func(source, at string, opacity float64, status int) {
		t.Helper()
		post(path+"/commands?image_render=adjustments-v2", selectionJSON{
			"history_source_revision": source, "expected": selectionJSON{key: at},
			"operations": []any{selectionJSON{"op": "update_layers", "layers": []selectionJSON{{"id": id, "opacity": opacity}}}},
		}, true, status)
	}
	undoOpacity("4", "4", .7, 200)
	undoOpacity("3", "5", 1, 409)
	undoOpacity("4", "5", .8, 200)
	undoOpacity("3", "6", 1, 200)
	// A whole restore by the same run fences earlier actions too.
	doc, run = create()
	path = "documents/" + doc
	post(path+"/commands?image_render=adjustments-v2", selectionJSON{"expected": selectionJSON{"meta": "1"}, "operations": []any{selectionJSON{"op": "rename", "title": "手工改名"}}}, true, 200)
	rename("2", "助手改名")
	_, err = creativedocument.CommandAs(ctx, scope, creativedocument.Actor{Kind: "agent", RunID: &run}, creativeCommand(t, selectionJSON{"document_id": doc, "expected_revision": "3", "operations": []any{selectionJSON{"op": "restore", "revision": "1"}}}))
	if err != nil {
		t.Fatal(err)
	}
	plan = read()
	item := plan["entries"].([]any)[0].(selectionJSON)
	if item["blocked"] == nil || item["restore"] != nil {
		t.Fatal(item)
	}
	get(token, run, "&preview_key="+item["key"].(string)+"&plan_id="+plan["plan_id"].(string), 409)
	decision(plan, "revert", "entries", []any{item["key"]}, 409)
	if latest := read(); latest["plan_id"] != plan["plan_id"] || latest["current_revision"] != "4" {
		t.Fatal(latest)
	}
}

// Watch the same commit-time channel as another open canvas tab. No polling or
// document revision bump can make these assertions pass.
func watchImageChanges(t *testing.T, st *store.Store, scope store.AccountScope, doc string) func(bool) {
	t.Helper()
	var canvas string
	if err := scope.QueryRow(t.Context(), "creative_nodes", "canvas_id", "document_id=$2", doc).Scan(&canvas); err != nil {
		t.Fatal(err)
	}
	subscribe := func(id string) <-chan struct{} {
		t.Helper()
		ch, stop, err := st.SubscribeRealtime(t.Context(), scope, "canvas", id)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(stop)
		select {
		case <-ch: // initial resync
		case <-time.After(5 * time.Second):
			t.Fatal("missing initial resync")
		}
		return ch
	}
	page, other := subscribe(canvas), subscribe("unrelated-canvas")
	return func(want bool) {
		t.Helper()
		wait := 100 * time.Millisecond
		if want {
			wait = 5 * time.Second
		}
		select {
		case <-page:
			if !want {
				t.Fatal("rolled back image change notified")
			}
		case <-other:
			t.Fatal("unrelated canvas notified")
		case <-time.After(wait):
			if want {
				t.Fatal("missing committed image change notification")
			}
		}
	}
}

func seedImageRun(t *testing.T, scope store.AccountScope, p creativecanvas.ProjectResult) string {
	t.Helper()
	run, conv := "ccrn_"+uuid.NewString(), "ccco_"+uuid.NewString()
	if err := scope.Insert(t.Context(), "creative_agent_conversations", []string{"id", "project_id", "canvas_id", "title"}, conv, p.ProjectID, p.CanvasID, "润色"); err != nil {
		t.Fatal(err)
	}
	if err := scope.Insert(t.Context(), "creative_agent_runs", []string{"id", "conversation_id", "canvas_id", "trigger_message_id", "egress_consent_id",
		"model_key", "model_snapshot", "state", "claim_token", "limits_version", "limits_snapshot", "deadline_at"},
		run, conv, p.CanvasID, run, "e", "k", json.RawMessage("{}"), "running", "t", "v1", json.RawMessage("{}"), time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	return run
}
