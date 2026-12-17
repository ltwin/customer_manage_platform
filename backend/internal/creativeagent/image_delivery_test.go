package creativeagent

import (
	"encoding/json"
	"strconv"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestImageEventDelivery(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	ctx := t.Context()
	if _, err := f.db.Exec(`INSERT INTO creative_image_collaboration_events(account_id,document_id,seq,kind,revision)
 SELECT account_id,document_id,seq+i,'protection',revision FROM creative_image_collaboration_events
 CROSS JOIN generate_series(1,101) i WHERE document_id=$1 AND revision=2`, doc); err != nil {
		t.Fatal(err)
	}
	read := func(id, at string) llmgateway.ToolCall {
		v := map[string]any{"document_id": doc}
		if at != "" {
			v["after_event"] = at
		}
		return sceneCall(id, readImageDocTool, v)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read("skip", "100")), imageTurn(read("first", "")),
		imageTurn(imageCall("early", doc, "2", imageRenameLayer("跳过"))),
		imageTurn(read("next", "")), imageTurn(imageCall("ok", doc, "2", imageRenameLayer("已核对"))),
	}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || len(s.seen) != 6 {
		t.Fatal(run.State, run.ErrorCode, len(s.seen))
	}
	first, next := lastTool(s.request(3)), lastTool(s.request(5))
	if first["next_event"] != "100" || first["has_more"] != true || first["history_gap"] != false || next["next_event"] != "103" || len(next["events"].([]any)) != 3 || next["has_more"] != false || imageRevision(t, f, doc) != 3 {
		t.Fatal(first["next_event"], next["next_event"], imageRevision(t, f, doc))
	}
	if f.count("creative_agent_steps", "run_id=$1 AND state='failed' AND kind='tool'", run.ID) != 2 {
		t.Fatal("skip or early write accepted")
	}
	// Reproduce a recovered turn that compacted away the second tool output.
	// A summary, a copied read id and an incomplete JSON object confer no rights.
	if _, err := f.db.Exec("UPDATE creative_image_agent_reads SET delivered_by=NULL WHERE run_id=$1 AND next_event=103", run.ID); err != nil {
		t.Fatal(err)
	}
	var step string
	if err := f.db.QueryRow("SELECT id FROM creative_agent_steps WHERE run_id=$1 AND kind='model' AND state='succeeded' ORDER BY ordinal DESC LIMIT 1", run.ID).Scan(&step); err != nil {
		t.Fatal(err)
	}
	check := func(chat llmgateway.ChatRequest, at string) {
		t.Helper()
		err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := bindImageReadsInTx(ctx, tx, run.ID, step, chat); err != nil {
				return err
			}
			out, err := creativeimagedoc.AgentReadInTx(ctx, tx, creativeimagedoc.RunStep{RunID: run.ID, DocumentID: doc}, nil, false, 1<<20)
			if err == nil && (len(out.Events) == 0 || out.Events[0].Seq != at) {
				t.Fatalf("wrong cursor, expected %s got %+v", at, out.Events)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	check(llmgateway.ChatRequest{Messages: []llmgateway.Message{{Role: llmgateway.RoleTool, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: `{"document_id":"copy","next_event":"103"}`}}}}}, "101")
	check(s.request(5).Chat, "104")
	check(s.request(3).Chat, "104")
}

func TestImageEventGap(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	if _, err := f.db.Exec("DELETE FROM creative_image_collaboration_events WHERE document_id=$1 AND seq=1", doc); err != nil {
		t.Fatal(err)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})), imageTurn(imageCall("skip", doc, "2", imageRenameLayer("不可写")))}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || lastTool(s.request(2))["history_gap"] != true || imageRevision(t, f, doc) != 2 {
		t.Fatal(run.State, lastTool(s.request(2)))
	}
}

func TestImageLedgerDecision(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	ctx := t.Context()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	source := imageRun(t, f, c, doc, &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(imageCall("name", doc, "2", imageRenameLayer("暖色")))}})
	if imageRevision(t, f, doc) != 3 {
		t.Fatal("missing source")
	}
	ledger := sceneCall("ledger", readImageDocTool, map[string]any{"document_id": doc, "changes_run_id": source.ID})
	for i, op := range []string{"revert_run", "reapply_run"} {
		rev := strconv.Itoa(3 + i)
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(ledger),
			func(r llmgateway.ProviderRequest) llmgateway.Result {
				page := lastTool(r)
				if page["entries_read"] != float64(1) {
					t.Errorf("missing ledger: %v", page)
					return scriptedResult(r)
				}
				key := page["entries"].([]any)[0].(map[string]any)["key"].(string)
				return scriptedResult(r, imageCall("decide", doc, rev, map[string]any{"op": op, "run_id": source.ID, "plan_id": page["plan_id"], "read_token": page["read_token"], "scope": "run", "keys": []string{key}}))
			}}}
		run := imageRun(t, f, c, doc, s)
		if run.State != RunWaitingClient || imageRevision(t, f, doc) != 3+i {
			t.Fatalf("not waiting: %v %v %v", run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
		}
		var id string
		if err := f.db.QueryRow("SELECT id FROM creative_image_edit_plans WHERE run_id=$1", run.ID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		_, err := (creativeimagedoc.TileUploads{}).DecideResolution(ctx, f.alice, command(t, map[string]any{"document_id": doc, "at_revision": rev, "resolution_id": id, "action": "delegate", "run_id": run.ID, "strategy": "apply_destructive"}))
		if err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if err = f.service.sweepRun(ctx, f.alice, run.ID); err != nil {
				t.Fatal(err)
			}
		}
		if f.resume(run.ID).State != RunSucceeded || imageRevision(t, f, doc) != 4+i {
			t.Fatal("not adopted", imageRevision(t, f, doc))
		}
		if i == 0 {
			for _, extra := range []map[string]any{nil, {"visible": true}, {"opacity": 0.7}} {
				update := imageRenameLayer("暖色")
				for field, value := range extra {
					update["layers"].([]any)[0].(map[string]any)[field] = value
				}
				retry := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(imageCall("retry", doc, "4", update))}}
				imageRun(t, f, c, doc, retry)
				if imageRevision(t, f, doc) != 4 {
					t.Fatalf("automatically repeated rejected intent with %v", extra)
				}
			}
		}
	}
	f.writeScene(creativedocument.Photographer, doc, []string{"meta"}, map[string]any{"op": "rename", "title": "摄影师"})
	check := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read)}}
	imageRun(t, f, c, doc, check)
	body := lastTool(check.request(2))
	raw, _ := json.Marshal(body)
	if len(body["recent_decisions"].([]any)) == 0 || body["events"].([]any)[0].(map[string]any)["kind"] != "reapply" {
		t.Fatal(string(raw))
	}
}

func TestImageLedgerPageEvidence(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	source := imageRun(t, f, c, doc, &script{})
	_, err := f.db.Exec(`INSERT INTO creative_image_run_steps(account_id,document_id,revision,run_id,step_id,dependencies,state)
 SELECT account_id,$2,2,id,'pending'||i,ARRAY['*'],'pending' FROM creative_agent_runs CROSS JOIN generate_series(1,102) i WHERE id=$1`, source.ID, doc)
	if err != nil {
		t.Fatal(err)
	}
	page := func(call, token string) llmgateway.ToolCall {
		return sceneCall(call, readImageDocTool, map[string]any{"document_id": doc, "changes_run_id": source.ID, "cursor": token})
	}
	var cursor, plan string
	seal := func(id, token string) llmgateway.ToolCall {
		return imageCall(id, doc, "2", map[string]any{"op": "revert_run", "run_id": source.ID, "plan_id": plan, "read_token": token, "scope": "run", "keys": []string{}})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(page("first", "")),
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			p := lastTool(r)
			cursor, _ = p["next_cursor"].(string)
			plan, _ = p["plan_id"].(string)
			if cursor == "" || plan == "" {
				t.Errorf("missing page %v", p)
			}
			return scriptedResult(r, seal("too_early", cursor))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result { return scriptedResult(r, page("next", cursor)) },
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			p := lastTool(r)
			if p["entries_read"] != float64(102) || p["next_cursor"] != nil {
				t.Errorf("last page entries_read=%v, cursor=%v", p["entries_read"], p["next_cursor"])
			}
			return scriptedResult(r, seal("forged", "bogus"))
		}}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || f.count("creative_agent_steps", "run_id=$1 AND state='failed' AND tool_key='edit_image_doc'", run.ID) != 2 {
		t.Fatal(run.State, run.ErrorCode)
	}
	if f.count("creative_image_run_steps", "run_id=$1 AND state='pending'", source.ID) != 102 {
		t.Fatal("lost pending steps")
	}
}

func TestImagePageReplayedMaskDependency(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	ctx := t.Context()
	source := creativeimagedoc.Layer{ID: "lyr_aaaaaaaaaaaaaaaaaaaaa", Kind: "pixel", Name: "蒙版来源", Order: 1, Visible: true, Color: "none", Blend: "normal", Fill: 1, Opacity: 1, Mask: &creativeimagedoc.LayerMask{Default: "white", Enabled: true, Density: 1}}
	f.writeScene(creativedocument.Photographer, doc, []string{"layers"}, map[string]any{"op": "add_layers", "layers": []creativeimagedoc.Layer{source}})
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc, "layer_ids": []string{imageHintLayer, source.ID}})
	load := imageCall("load", doc, "3", map[string]any{"op": "load_mask", "id": source.ID})
	fill := imageCall("fill", doc, "3", map[string]any{"op": "fill", "id": imageHintLayer, "color": "#eecc22"})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(load), imageTurn(fill)}}
	run := imageRun(t, f, c, doc, s)
	box := creativeimagedoc.Bounds{Width: 32, Height: 32}
	root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: box})
	if err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		job := imageClaim(t, f, doc, "a")
		if job == nil || run.State != RunWaitingClient {
			t.Fatalf("missing job %d: %v %v", i, run.State, lastTool(s.request(len(s.seen))))
		}
		ops := []map[string]any{}
		if i == 1 {
			ops = append(ops, map[string]any{"op": "set_layer_pixels", "id": imageHintLayer, "pixel_bounds": box, "manifest_root_id": root})
		}
		result, _ := json.Marshal(map[string]any{"operations": ops})
		r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, pageAnswer(job, "a", string(result)))
		if err != nil || r.State != taskSucceeded {
			t.Fatal(err, string(r.Result))
		}
		run = f.resume(run.ID)
	}
	if run.State != RunSucceeded || f.count("creative_image_actions", "run_id=$1 AND $2=ANY(hard_reads) AND NOT ($3=ANY(hard_reads))", run.ID, "layer:"+source.ID+":mask", "layer:"+source.ID+":pixels") != 1 {
		t.Fatal("mask source wasn't recorded independently", run.State)
	}
}
