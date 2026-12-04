package httpapi_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestCreativeSceneSolvePoseJobsHTTP(t *testing.T) {
	ctx := context.Background()
	creativescene.SetJobWaiterForTest(t, admitAll{})
	router, st, tokens, url := newCustomerAPIRouterWithURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`UPDATE accounts SET status='active' WHERE id='` + testAcctID + `';
INSERT INTO accounts(id,password_hash,status) VALUES('acct-other','test','active')`); err != nil {
		t.Fatal(err)
	}
	runID := "ccrn_" + uuid.NewString()
	if _, err := db.Exec(`INSERT INTO creative_agent_runs(account_id,id,conversation_id,canvas_id,trigger_message_id,egress_consent_id,
		model_key,model_snapshot,state,claim_token,limits_version,limits_snapshot,deadline_at)
		VALUES($1,$2,'c','v','m','e','k','{}','running','t','v1','{}',now()+interval '1 hour')`, testAcctID, runID); err != nil {
		t.Fatal(err)
	}
	token, other := issueToken(t, tokens, testAcctID), issueToken(t, tokens, "acct-other")
	scope := st.ScopeFor(auth.AccountContext{AccountID: testAcctID})

	// Create a scene document with a built-in humanoid female body.
	typ, _ := creativedocument.Lookup(creativescene.TypeKey)
	var doc creativedocument.Document
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		doc, err = creativedocument.CreateInTx(ctx, tx, typ, "摆姿 HTTP 测试", nil, creativedocument.Photographer)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	heroID := "sobj_H00000000000000000001"
	if _, err := creativedocument.Command(ctx, scope, creativeCommand(t, map[string]any{
		"document_id": doc.ID,
		"expected":    map[string]any{"objects": "1"},
		"operations": []any{map[string]any{
			"op": "add_objects",
			"objects": []any{map[string]any{
				"id": heroID, "kind": "model_instance", "name": "女素体", "parent_id": nil, "order": 1,
				"transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
				"visible":   true, "locked": false,
				"model": map[string]any{"builtin": "body_female@1"},
			}},
		}},
	})); err != nil {
		t.Fatal(err)
	}

	call := func(method, path, tok, key, body string) *httptest.ResponseRecorder {
		t.Helper()
		return shootPlanningRequest(t, router, method, path, tok, key, body)
	}
	want := func(name string, w *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		if w.Code != status || code != "" && documentErrorCode(t, w) != code {
			t.Fatalf("%s: %d %s, want %d %s", name, w.Code, w.Body.String(), status, code)
		}
	}
	complete := func(jobID, tok, key string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(map[string]any{
			"operation_id":      key,
			"client_created_at": time.Now().UTC().Format(time.RFC3339Nano),
			"payload":           payload,
		})
		if err != nil {
			t.Fatal(err)
		}
		return call("POST", "/api/v1/creative/scene-jobs/"+jobID+"/complete", tok, key, string(raw))
	}
	queueSolvePose := func(step string, withLookAtAndIK bool) creativescene.Job {
		t.Helper()
		var job creativescene.Job
		if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			cur, err := creativedocument.ReadCurrentInTx(ctx, tx, doc.ID, creativescene.TypeKey)
			if err != nil {
				return err
			}
			in := creativescene.SolvePoseInput{
				DocumentID: doc.ID,
				RunID:      runID,
				ToolCallID: step,
				ObjectID:   heroID,
				BasedOn:    cur.Revision,
				Joints:     map[string]map[string]float64{"leftUpperArm": {"raise": 30}},
			}
			if withLookAtAndIK {
				in.HeadLookAt = &creativescene.HeadLookAtSpec{Position: []float64{0, 1.6, 3}}
				in.IK = []creativescene.IKTargetSpec{{End: "rightHand", Position: []float64{-0.3, 1.0, 0.2}, PoleHint: &creativescene.PoleHint{Direction: "back"}}}
			}
			var conflict *creativescene.WriteConflict
			job, conflict, err = creativescene.CreateSolvePoseJobInTx(ctx, tx, in)
			if conflict != nil {
				t.Fatalf("unexpected enqueue conflict: %+v", conflict)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return job
	}

	const tab = `"editor_session_id":"tab_0123456789abcdef"`
	claimPath := "/api/v1/creative/scene-jobs/claim"

	// 1. Capability negotiation: omitting kinds, empty kinds, and legacy kinds MUST NOT receive solve_pose.
	job1 := queueSolvePose("step-pose-1", true)
	want("claim omitted kinds skips solve_pose", call("POST", claimPath, token, "", `{`+tab+`}`), 204, "")
	want("claim empty kinds skips solve_pose", call("POST", claimPath, token, "", `{`+tab+`,"kinds":[]}`), 204, "")
	want("claim legacy kinds skips solve_pose", call("POST", claimPath, token, "", `{`+tab+`,"kinds":["bake_model","render_view","export_shots"]}`), 204, "")
	want("other account cannot claim", call("POST", claimPath, other, "", `{`+tab+`,"kinds":["solve_pose"]}`), 204, "")

	// Explicit solve_pose kind claims the job.
	claimed := call("POST", claimPath, token, "", `{`+tab+`,"kinds":["solve_pose"]}`)
	want("claim explicit solve_pose", claimed, 200, "")
	var claimResp struct {
		Job struct {
			ID         string          `json:"id"`
			DocumentID string          `json:"document_id"`
			Kind       string          `json:"kind"`
			ClaimToken string          `json:"claim_token"`
			Request    json.RawMessage `json:"request"`
		} `json:"job"`
	}
	if err := json.Unmarshal(claimed.Body.Bytes(), &claimResp); err != nil || claimResp.Job.ID != job1.ID || claimResp.Job.Kind != "solve_pose" || claimResp.Job.ClaimToken == "" {
		t.Fatalf("unexpected claim response: %s", claimed.Body.String())
	}
	tok1 := claimResp.Job.ClaimToken

	// 2. Capability enforcement: unauthenticated returns 401; non-active account lacking manual_write capability is rejected on complete with 403 (job stays claimed).
	validSolvePosePayload := map[string]any{
		"scene_revision": "2",
		"pose": map[string]any{
			"leftUpperArm":  map[string]any{"rotation": []float64{-0.258819, 0, 0, 0.965926}},
			"rightUpperArm": map[string]any{"rotation": []float64{0, 0.173648, 0, 0.984808}},
			"rightLowerArm": map[string]any{"rotation": []float64{0, 0.258819, 0, 0.965926}},
			"neck":          map[string]any{"rotation": []float64{0, 0.087156, 0, 0.996195}},
			"head":          map[string]any{"rotation": []float64{0, 0.130526, 0, 0.991445}},
		},
		"clamped": []any{},
		"ik_results": []any{map[string]any{
			"end":             "rightHand",
			"target_world_m":  []float64{-0.3, 1.0, 0.2},
			"reached_world_m": []float64{-0.3, 1.0, 0.2},
			"residual_m":      0.002,
			"reached":         true,
		}},
		"head_look_at_result": map[string]any{
			"target_world_m":  []float64{0, 1.6, 3},
			"yaw_error_deg":   0.1,
			"pitch_error_deg": 0.2,
			"clamped":         false,
		},
		"landmarks": map[string]any{
			"hips":      []float64{0, 0.92, 0},
			"head":      []float64{0, 1.62, 0},
			"rightHand": []float64{-0.3, 1.0, 0.2},
		},
	}
	want("unauthenticated complete", complete(job1.ID, "", uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded", "solve_pose": validSolvePosePayload,
	}), 401, "unauthorized")
	if _, err := db.Exec(`UPDATE accounts SET status='pending_verification' WHERE id=$1`, testAcctID); err != nil {
		t.Fatal(err)
	}
	want("inactive account rejected on complete", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded", "solve_pose": validSolvePosePayload,
	}), 403, "forbidden")
	// Restore active write capability.
	if _, err := db.Exec(`UPDATE accounts SET status='active' WHERE id=$1`, testAcctID); err != nil {
		t.Fatal(err)
	}

	// 3. HTTP 400 validation_failed cases (job MUST stay claimed after every 400).
	// 3a. Missing solve_pose payload on succeeded.
	want("missing solve_pose payload", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded",
	}), 400, "validation_failed")
	// 3b. Out-of-whitelist bone (leftUpperLeg was NOT requested).
	want("out-of-whitelist bone", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": "2",
			"pose":           map[string]any{"leftUpperLeg": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"ik_results": []any{map[string]any{
				"end": "rightHand", "target_world_m": []float64{-0.3, 1, 0.2}, "reached_world_m": []float64{-0.3, 1, 0.2}, "residual_m": 0.0, "reached": true,
			}},
			"head_look_at_result": map[string]any{"target_world_m": []float64{0, 1.6, 3}, "yaw_error_deg": 0, "pitch_error_deg": 0, "clamped": false},
		},
	}), 400, "validation_failed")
	// 3c. Non-humanoid node:<index> key rejected.
	want("node key rejected", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": "2",
			"pose":           map[string]any{"node:0": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"ik_results": []any{map[string]any{
				"end": "rightHand", "target_world_m": []float64{-0.3, 1, 0.2}, "reached_world_m": []float64{-0.3, 1, 0.2}, "residual_m": 0.0, "reached": true,
			}},
			"head_look_at_result": map[string]any{"target_world_m": []float64{0, 1.6, 3}, "yaw_error_deg": 0, "pitch_error_deg": 0, "clamped": false},
		},
	}), 400, "validation_failed")
	// 3d. Missing required ik_results.
	want("missing ik_results", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision":      "2",
			"pose":                map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"head_look_at_result": map[string]any{"target_world_m": []float64{0, 1.6, 3}, "yaw_error_deg": 0, "pitch_error_deg": 0, "clamped": false},
		},
	}), 400, "validation_failed")
	// 3e. Missing required head_look_at_result.
	want("missing head_look_at_result", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": "2",
			"pose":           map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"ik_results": []any{map[string]any{
				"end": "rightHand", "target_world_m": []float64{-0.3, 1, 0.2}, "reached_world_m": []float64{-0.3, 1, 0.2}, "residual_m": 0.0, "reached": true,
			}},
		},
	}), 400, "validation_failed")
	// 3f. Inconsistent ik_results.reached vs residual_m.
	want("inconsistent ik reached", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": "2",
			"pose":           map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"ik_results": []any{map[string]any{
				"end": "rightHand", "target_world_m": []float64{-0.3, 1, 0.2}, "reached_world_m": []float64{-0.3, 1, 0.25}, "residual_m": 0.05, "reached": true,
			}},
			"head_look_at_result": map[string]any{"target_world_m": []float64{0, 1.6, 3}, "yaw_error_deg": 0, "pitch_error_deg": 0, "clamped": false},
		},
	}), 400, "validation_failed")
	// 3g. scene_revision below frozen_scene_revision or above head.
	want("scene_revision below frozen", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": "1",
			"pose":           map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"ik_results": []any{map[string]any{
				"end": "rightHand", "target_world_m": []float64{-0.3, 1, 0.2}, "reached_world_m": []float64{-0.3, 1, 0.2}, "residual_m": 0.0, "reached": true,
			}},
			"head_look_at_result": map[string]any{"target_world_m": []float64{0, 1.6, 3}, "yaw_error_deg": 0, "pitch_error_deg": 0, "clamped": false},
		},
	}), 400, "validation_failed")

	// 4. Lost lease / wrong claim_token -> 409 creative_state_conflict, other account -> 404.
	want("lost lease wrong token", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": "clm_wrongtoken", "outcome": "succeeded", "solve_pose": validSolvePosePayload,
	}), 409, "creative_state_conflict")
	want("other account complete", complete(job1.ID, other, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded", "solve_pose": validSolvePosePayload,
	}), 404, "not_found")

	// Confirm job1 is STILL claimed and renewable after all 400s and 409.
	want("lease still valid after 400/409", call("POST", "/api/v1/creative/scene-jobs/"+job1.ID+"/lease", token, "", `{"claim_token":"`+tok1+`"}`), 200, "")

	// 5. End-to-end happy path completes and writes scene revision 3.
	done := complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded", "solve_pose": validSolvePosePayload,
	})
	want("happy path complete", done, 200, "")
	var doneResp struct {
		JobID  string `json:"job_id"`
		State  string `json:"state"`
		Result struct {
			WrittenRevision  string   `json:"written_revision"`
			ObjectID         string   `json:"object_id"`
			AppliedBones     []string `json:"applied_bones"`
			IKResults        []any    `json:"ik_results"`
			HeadLookAtResult any      `json:"head_look_at_result"`
			Landmarks        any      `json:"landmarks"`
		} `json:"result"`
	}
	if err := json.Unmarshal(done.Body.Bytes(), &doneResp); err != nil || doneResp.State != "succeeded" ||
		doneResp.Result.WrittenRevision != "3" || doneResp.Result.ObjectID != heroID ||
		len(doneResp.Result.AppliedBones) != 5 || len(doneResp.Result.IKResults) != 1 ||
		doneResp.Result.HeadLookAtResult == nil || doneResp.Result.Landmarks == nil {
		t.Fatalf("unexpected happy path complete response: %s", done.Body.String())
	}
	// Repeating complete with a new idempotency key returns 409 creative_state_conflict.
	want("complete already succeeded", complete(job1.ID, token, uuid.NewString(), map[string]any{
		"claim_token": tok1, "outcome": "succeeded", "solve_pose": validSolvePosePayload,
	}), 409, "creative_state_conflict")

	// 6. Verify solve_error failure code is accepted via HTTP complete.
	job2 := queueSolvePose("step-pose-2", false)
	claimed2 := call("POST", claimPath, token, "", `{`+tab+`,"kinds":["solve_pose"]}`)
	want("claim job2", claimed2, 200, "")
	var claim2 struct {
		Job struct {
			ID         string `json:"id"`
			ClaimToken string `json:"claim_token"`
		} `json:"job"`
	}
	if err := json.Unmarshal(claimed2.Body.Bytes(), &claim2); err != nil || claim2.Job.ID != job2.ID {
		t.Fatalf("unexpected claim2: %s", claimed2.Body.String())
	}
	failResp := complete(job2.ID, token, uuid.NewString(), map[string]any{
		"claim_token": claim2.Job.ClaimToken,
		"outcome":     "failed",
		"error":       map[string]any{"code": "solve_error", "message": "骨架退化，无法构造求解器"},
	})
	want("solve_error complete", failResp, 200, "")
	var failOut struct {
		State  string `json:"state"`
		Result struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"result"`
	}
	if err := json.Unmarshal(failResp.Body.Bytes(), &failOut); err != nil || failOut.State != "failed" || failOut.Result.Code != "solve_error" {
		t.Fatalf("unexpected solve_error response: %s", failResp.Body.String())
	}
}
