package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
)

func TestImageResolutionHTTP(t *testing.T) {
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
	const render = "?image_render=adjustments-v2"
	paint("2", .6)
	post(path+"/commands"+render, selectionJSON{"expected": selectionJSON{key: "3"}, "operations": []any{selectionJSON{"op": "update_layers", "layers": []any{selectionJSON{"id": id, "opacity": .8, "name": "改过的名字"}}}}}, true, 200)
	open := func() string {
		t.Helper()
		plan := get(token, run, "", 200)
		e := plan["entries"].([]any)[0].(selectionJSON)
		if e["status"] != "conflict" || plan["undo_all"] != nil {
			t.Fatal(plan)
		}
		req := selectionJSON{"at_revision": plan["current_revision"], "direction": "undo", "run_id": run, "key": e["key"], "plan_id": plan["plan_id"]}
		info := post(path+"/image-resolutions"+render, req, true, 200)
		post(path+"/image-resolutions"+render, req, true, 409)
		return path + "/image-resolutions/" + info["resolution_id"].(string)
	}
	view := func(target, tok string, status int) selectionJSON {
		t.Helper()
		w := shootPlanningRequest(t, router, "GET", "/api/v1/creative/"+target+render, tok, "", "")
		if w.Code != status {
			t.Fatalf("review GET %d %s", w.Code, w.Body)
		}
		var out selectionJSON
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	first := open()
	view(first, issueToken(t, tokens, "acct-other"), 404)
	a := view(first, token, 200)
	for k, v := range map[string]float64{"base": .6, "proposal": 1, "current": .8} {
		layer := a[k].(selectionJSON)["layers"].([]any)[0].(selectionJSON)
		if layer["opacity"] != v || layer["name"] != "改过的名字" {
			t.Fatal(layer)
		}
	}
	action := func(target, rev, act string, status int) selectionJSON {
		t.Helper()
		return post(target+"/decisions"+render, selectionJSON{"at_revision": rev, "action": act}, true, status)
	}
	action(first, "3", "apply_proposal", 409)
	post(first+"/decisions"+render, selectionJSON{"at_revision": "4", "action": "apply_proposal", "candidate_root_id": "bogus"}, true, 400)
	action(first, "4", "propose", 200)
	// A title-only edit does not invalidate the reviewed layer.
	post(path+"/commands"+render, selectionJSON{"expected": selectionJSON{"meta": "1"}, "operations": []any{selectionJSON{"op": "rename", "title": "独立改名"}}}, true, 200)
	got := action(first, "4", "apply_proposal", 200)
	if got["written_revision"] != "6" || got["previous_revision"] != "5" || len(got["action_ids"].([]any)) != 1 {
		t.Fatal(got)
	}
	action(first, "4", "apply_proposal", 409)
	head := view(path, token, 200)
	if head["title"] != "独立改名" || head["image"].(selectionJSON)["layers"].([]any)[0].(selectionJSON)["opacity"] != float64(1) {
		t.Fatal(head)
	}
	if get(token, run, "", 200)["entries"].([]any)[0].(selectionJSON)["status"] != "reverted" {
		t.Fatal("missing linked decision")
	}
	// Declining a reapplication must not resurrect the action in the run.
	current := get(token, run, "", 200)
	keyToRedo := current["entries"].([]any)[0].(selectionJSON)["key"]
	info := post(path+"/image-resolutions"+render, selectionJSON{"at_revision": "6", "direction": "redo", "run_id": run, "key": keyToRedo, "plan_id": current["plan_id"]}, true, 200)
	redo := path + "/image-resolutions/" + info["resolution_id"].(string)
	if view(redo, token, 200)["proposal"].(selectionJSON)["layers"].([]any)[0].(selectionJSON)["opacity"] != .6 {
		t.Fatal("wrong reapply source")
	}
	action(redo, "6", "keep_current", 200)
	if get(token, run, "", 200)["entries"].([]any)[0].(selectionJSON)["status"] != "reverted" {
		t.Fatal("rejected reapply resurrected action")
	}
	// A personal inverse uses the same projection and cannot claim an agent action.
	personal := func(source, at string, status int) selectionJSON {
		t.Helper()
		return post(path+"/image-resolutions"+render, selectionJSON{"at_revision": at, "direction": "undo", "source_revision": source}, true, status)
	}
	personal("3", "6", 409)
	own := path + "/image-resolutions/" + personal("6", "6", 200)["resolution_id"].(string)
	if out := action(own, "6", "save_copy", 200); out["written_revision"] != "7" || out["layer_id"] == id {
		t.Fatal(out)
	}
	layers := view(path, token, 200)["image"].(selectionJSON)["layers"].([]any)
	if len(layers) != 2 || layers[1].(selectionJSON)["visible"] != false || layers[1].(selectionJSON)["opacity"] != .8 {
		t.Fatal(layers)
	}
	own = path + "/image-resolutions/" + personal("6", "7", 200)["resolution_id"].(string)
	if out := action(own, "7", "keep_current", 200); out["written_revision"] != nil || out["state"] != "kept" {
		t.Fatal(out)
	}
}
