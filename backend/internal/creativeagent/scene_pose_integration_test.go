package creativeagent

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// localScript tracks its own per-run call index (independent of f.vendor's
// cumulative counter across multiple runs in one test).
type localScript struct {
	mu    sync.Mutex
	seen  []llmgateway.ProviderRequest
	turns []func(r llmgateway.ProviderRequest) llmgateway.Result
}

func (s *localScript) answer(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
	s.mu.Lock()
	idx := len(s.seen)
	s.seen = append(s.seen, r)
	s.mu.Unlock()
	if idx >= len(s.turns) {
		return scriptedResult(r), nil
	}
	return s.turns[idx](r), nil
}

func (s *localScript) request(n int) llmgateway.ProviderRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seen[n-1]
}

func (f *fixture) addHumanoidHero(doc, id, name string) {
	f.t.Helper()
	f.writeScene(creativedocument.Photographer, doc, []string{"objects"}, map[string]any{
		"op": "add_objects",
		"objects": []any{map[string]any{
			"id": id, "kind": "model_instance", "name": name, "parent_id": nil, "order": 1,
			"transform": identityAt(0),
			"visible":   true, "locked": false,
			"model": map[string]any{"builtin": "body_female@1"},
		}},
	})
}

func (f *fixture) claimAndCompleteSolvePose(solvePose map[string]any) creativescene.CompleteResponse {
	f.t.Helper()
	claimed, err := creativescene.Claim(f.t.Context(), f.alice, creativescene.ClaimInput{
		EditorSessionID: "tab_0123456789abcdef",
		Kinds:           []string{string(creativescene.KindSolvePose)},
	})
	if err != nil || claimed == nil {
		f.t.Fatalf("claim solve_pose: %+v %v", claimed, err)
	}
	if claimed.Kind != string(creativescene.KindSolvePose) {
		f.t.Fatalf("claimed kind=%q, want solve_pose", claimed.Kind)
	}
	if _, ok := solvePose["scene_revision"]; !ok {
		var rev int64
		if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, claimed.DocumentID).Scan(&rev); err != nil {
			f.t.Fatal(err)
		}
		solvePose["scene_revision"] = strconv.FormatInt(rev, 10)
	}
	cmd := command(f.t, map[string]any{
		"job_id":      claimed.ID,
		"claim_token": claimed.ClaimToken,
		"outcome":     "succeeded",
		"solve_pose":  solvePose,
	})
	receipt, err := creativescene.Complete(f.t.Context(), f.alice, cmd)
	if err != nil {
		f.t.Fatalf("complete solve_pose: %v", err)
	}
	var out creativescene.CompleteResponse
	if err := json.Unmarshal(receipt.Outcome.Response, &out); err != nil {
		f.t.Fatal(err)
	}
	return out
}

// Flagship case: pose_character foreground registration/wakeup, background
// completion AFTER source run ends, background cancel, empty-patch unchanged,
// frame isolation (preserve_frames), and revert_run rollback.
func TestPoseCharacterForegroundAndBackgroundLifecycle(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	heroID := sceneObjectID("femaleHero")
	f.addHumanoidHero(doc, heroID, "女素体")

	// 1. Foreground: frame=24, preserve_frames=[0], asset+joints+hand+look_at+ik.
	s1 := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("b", poseCharacterTool, map[string]any{
				"document_id":       doc,
				"object_id":         heroID,
				"based_on_revision": lastTool(r)["revision"],
				"frame":             24,
				"preserve_frames":   []int{0},
				"base_pose":         map[string]any{"mode": "asset", "builtin_id": "look_back@1", "blend": 0.85, "reset_unlisted": true},
				"joints":            map[string]any{"leftUpperArm": map[string]any{"raise": 8, "abduct": 14, "twist": 5}},
				"right_hand_pose":   map[string]any{"preset": "grip", "strength": 0.9},
				"head_look_at":      map[string]any{"position": []float64{0.4, 1.55, 2.8}},
				"ik":                []any{map[string]any{"end": "rightHand", "position": []float64{-0.28, 0.96, 0.14}, "pole_hint": "back"}},
			}))
		},
	}}
	f.vendor.script = s1.answer
	run1, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "第 24 帧摆回眸姿态"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run1.ID); got.State != RunWaitingClient {
		t.Fatalf("foreground pose_character should park: %s %s", got.State, got.ErrorCode)
	}
	tasks1 := f.sceneTasks(run1.ID)
	if len(tasks1) != 1 || tasks1[0].Mode != modeForeground || tasks1[0].State != taskRunning {
		t.Fatalf("unexpected foreground task: %+v", tasks1)
	}
	var toolKey string
	if err := f.db.QueryRow(`SELECT tool_key FROM creative_agent_tool_tasks WHERE id=$1`, tasks1[0].ID).Scan(&toolKey); err != nil || toolKey != poseCharacterTool {
		t.Fatalf("tool_key=%q err=%v", toolKey, err)
	}
	// Verify ReadRunSnapshot projects the running task onto the pose_character block.
	snap1, err := f.service.ReadRunSnapshot(t.Context(), f.alice, run1.ID)
	if err != nil {
		t.Fatal(err)
	}
	foundBlockTask := false
	for _, b := range snap1.Blocks {
		if b.Type != BlockTool {
			continue
		}
		var payload toolPayload
		if json.Unmarshal(b.Payload, &payload) == nil && payload.ToolKey == poseCharacterTool && payload.Task != nil && payload.Task.Handle == tasks1[0].ID {
			foundBlockTask = true
		}
	}
	if !foundBlockTask {
		t.Fatalf("ReadRunSnapshot did not project task on pose_character block: %+v", snap1.Blocks)
	}
	// Default/legacy claim without solve_pose must NOT claim this job.
	if legacy, err := creativescene.Claim(t.Context(), f.alice, creativescene.ClaimInput{EditorSessionID: "tab_legacy0000000001"}); err != nil || legacy != nil {
		t.Fatalf("legacy claim received solve_pose: %+v %v", legacy, err)
	}

	resp1 := f.claimAndCompleteSolvePose(map[string]any{
		"pose": map[string]any{
			"leftUpperArm":  map[string]any{"rotation": []float64{-0.1, 0, 0, 0.994987}},
			"rightUpperArm": map[string]any{"rotation": []float64{-0.142108, 0.219834, 0.521041, 0.812403}},
			"rightLowerArm": map[string]any{"rotation": []float64{0, 0.422618, 0, 0.906308}},
			"neck":          map[string]any{"rotation": []float64{0, 0.1, 0, 0.994987}},
			"head":          map[string]any{"rotation": []float64{0, 0.15, 0, 0.988686}},
		},
		"clamped": []any{},
		"ik_results": []any{map[string]any{
			"end": "rightHand", "target_world_m": []float64{-0.28, 0.96, 0.14}, "reached_world_m": []float64{-0.28, 0.96, 0.14}, "residual_m": 0.002, "reached": true,
		}},
		"head_look_at_result": map[string]any{
			"target_world_m": []float64{0.4, 1.55, 2.8}, "yaw_error_deg": 0.0, "pitch_error_deg": 0.0, "clamped": false,
		},
		"landmarks": map[string]any{
			"hips": []float64{0, 0.92, 0}, "head": []float64{0.01, 1.62, 0.02}, "rightHand": []float64{-0.28, 0.96, 0.14},
		},
	})
	if resp1.State != creativescene.JobSucceeded {
		t.Fatalf("foreground complete: %+v", resp1)
	}
	if got := f.resume(run1.ID); got.State != RunSucceeded {
		t.Fatalf("foreground run did not wake/succeed: %s %s", got.State, got.ErrorCode)
	}
	fgOut := lastTool(s1.request(3))
	if fgOut["status"] != "succeeded" || fgOut["object_id"] != heroID || fgOut["frame"] != 24.0 {
		t.Fatalf("unexpected foreground tool output: %#v", fgOut)
	}
	// written_revision MUST be numeric (JSON number -> float64), never string!
	writtenRev, isNum := fgOut["written_revision"].(float64)
	if !isNum || writtenRev < 3 {
		t.Fatalf("written_revision must be numeric >=3, got %T %#v", fgOut["written_revision"], fgOut["written_revision"])
	}
	if _, hasUnchanged := fgOut["unchanged"]; hasUnchanged {
		t.Fatalf("changed pose must omit unchanged: %#v", fgOut)
	}
	if f.sceneTasks(run1.ID)[0].State != taskSucceeded {
		t.Fatalf("foreground task not succeeded: %+v", f.sceneTasks(run1.ID))
	}

	// Verify frame 0 was preserved at rest while frame 24 has the new pose, and revert_run rolls it back.
	var read0, read24 creativescene.SceneRead
	f0, f24 := 0, 24
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		if read0, err = creativescene.AgentReadInTx(t.Context(), tx, creativescene.ReadInput{DocumentID: doc, Frame: &f0, ObjectIDs: []string{heroID}}); err != nil {
			return err
		}
		read24, err = creativescene.AgentReadInTx(t.Context(), tx, creativescene.ReadInput{DocumentID: doc, Frame: &f24, ObjectIDs: []string{heroID}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(read0.Objects[0].Pose) != 0 || len(read24.Objects[0].Pose) == 0 {
		t.Fatalf("frame isolation broken: f0=%+v f24=%+v", read0.Objects[0].Pose, read24.Objects[0].Pose)
	}
	// Revert run1 via edit_scene revert_run.
	sRevert := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("rev", editSceneTool, map[string]any{
				"document_id": doc,
				"operations":  []any{map[string]any{"op": "revert_run", "run_id": run1.ID}},
			}))
		},
	}}
	f.vendor.script = sRevert.answer
	runRevert, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "撤销上一轮摆姿"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(runRevert.ID); got.State != RunSucceeded {
		t.Fatalf("revert_run failed: %s %s", got.State, got.ErrorCode)
	}
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		read24, err = creativescene.AgentReadInTx(t.Context(), tx, creativescene.ReadInput{DocumentID: doc, Frame: &f24, ObjectIDs: []string{heroID}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(read24.Objects[0].Pose) != 0 {
		t.Fatalf("revert_run did not clear frame 24 pose: %+v", read24.Objects[0].Pose)
	}

	// 2. Empty patch (unchanged: true) omits written_revision and does NOT advance scene revision.
	var revBeforeUnchanged int64
	if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, doc).Scan(&revBeforeUnchanged); err != nil {
		t.Fatal(err)
	}
	sUnchanged := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("u", poseCharacterTool, map[string]any{
				"document_id":       doc,
				"object_id":         heroID,
				"based_on_revision": revBeforeUnchanged,
				"base_pose":         map[string]any{"mode": "asset", "builtin_id": "look_back@1", "blend": 0},
			}))
		},
	}}
	f.vendor.script = sUnchanged.answer
	runUnchanged, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "零混合摆姿"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(runUnchanged.ID); got.State != RunWaitingClient {
		t.Fatalf("unchanged run state: %s %s", got.State, got.ErrorCode)
	}
	if resp := f.claimAndCompleteSolvePose(map[string]any{"pose": map[string]any{}}); resp.State != creativescene.JobSucceeded {
		t.Fatalf("empty patch complete: %+v", resp)
	}
	if got := f.resume(runUnchanged.ID); got.State != RunSucceeded {
		t.Fatalf("unchanged run resume: %s %s", got.State, got.ErrorCode)
	}
	unchangedOut := lastTool(sUnchanged.request(2))
	if unchangedOut["status"] != "succeeded" || unchangedOut["unchanged"] != true {
		t.Fatalf("unexpected unchanged output: %#v", unchangedOut)
	}
	if _, hasRev := unchangedOut["written_revision"]; hasRev {
		t.Fatalf("unchanged output must omit written_revision: %#v", unchangedOut)
	}
	if bones, ok := unchangedOut["applied_bones"].([]any); !ok || len(bones) != 0 {
		t.Fatalf("unchanged applied_bones must be []: %#v", unchangedOut["applied_bones"])
	}
	var revAfterUnchanged int64
	if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, doc).Scan(&revAfterUnchanged); err != nil || revAfterUnchanged != revBeforeUnchanged {
		t.Fatalf("unchanged pose advanced revision: %d -> %d (%v)", revBeforeUnchanged, revAfterUnchanged, err)
	}

	// 3. Background completion AFTER source run ends (and consent revoked!).
	sBG := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("r", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("bg", poseCharacterTool, map[string]any{
				"document_id":       doc,
				"object_id":         heroID,
				"based_on_revision": lastTool(r)["revision"],
				"joints":            map[string]any{"leftUpperArm": map[string]any{"raise": 30}},
				"run_in_background": true,
			}))
		},
	}}
	f.vendor.script = sBG.answer
	runBG, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "后台抬左臂"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(runBG.ID); got.State != RunSucceeded {
		t.Fatalf("background run should finish immediately: %s %s", got.State, got.ErrorCode)
	}
	accepted := lastTool(sBG.request(3))
	bgTasks := f.sceneTasks(runBG.ID)
	if len(bgTasks) != 1 || bgTasks[0].Mode != modeBackground || bgTasks[0].State != taskRunning || accepted["task_handle"] != bgTasks[0].ID {
		t.Fatalf("accepted=%v bgTasks=%+v", accepted, bgTasks)
	}
	// Verify job survived source run completion (scene_waiter.go cancelRunSceneJobsInTx whitelist).
	bgJobs := f.runJobs(runBG.ID)
	var bgJobState string
	if err := f.db.QueryRow(`SELECT state FROM creative_scene_jobs WHERE id=$1`, bgJobs[bgTasks[0].Step]).Scan(&bgJobState); err != nil || bgJobState != creativescene.JobQueued {
		t.Fatalf("background solve_pose job was cancelled with its run: state=%q err=%v", bgJobState, err)
	}

	// Revoke consent to prove background completion does NOT need source run or egress consent.
	f.revokeConsent(consent.ID)
	if resp := f.claimAndCompleteSolvePose(map[string]any{
		"pose": map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{-0.258819, 0, 0, 0.965926}}},
	}); resp.State != creativescene.JobSucceeded {
		t.Fatalf("detached background solve_pose complete: %+v", resp)
	}
	if _, err := f.service.FinishDueToolTasks(t.Context(), f.st, 10); err != nil {
		t.Fatal(err)
	}
	finishedTask := f.sceneTasks(runBG.ID)[0]
	var bgResult map[string]any
	if finishedTask.State != taskSucceeded || json.Unmarshal(finishedTask.Result, &bgResult) != nil ||
		bgResult["status"] != "succeeded" || bgResult["object_id"] != heroID {
		t.Fatalf("finished background task=%+v", finishedTask)
	}
	if rev, ok := bgResult["written_revision"].(float64); !ok || rev <= float64(revAfterUnchanged) {
		t.Fatalf("background written_revision must be numeric > %d, got %T %#v", revAfterUnchanged, bgResult["written_revision"], bgResult["written_revision"])
	}
	// System notice must be published with tool title 「角色摆姿态」.
	var noticeBody string
	if err := f.db.QueryRow(`SELECT body::text FROM creative_agent_messages WHERE role='system' AND source_step_id=$1`, finishedTask.Step).Scan(&noticeBody); err != nil || !strings.Contains(noticeBody, "角色摆姿态") {
		t.Fatalf("background notice body=%q err=%v", noticeBody, err)
	}
	// Snapshot of the already-finished run projects the terminal background task result.
	snapBG, err := f.service.ReadRunSnapshot(t.Context(), f.alice, runBG.ID)
	if err != nil {
		t.Fatal(err)
	}
	projectedTerminal := false
	for _, b := range snapBG.Blocks {
		if b.Type != BlockTool {
			continue
		}
		var payload toolPayload
		if json.Unmarshal(b.Payload, &payload) == nil && payload.ToolKey == poseCharacterTool && payload.Task != nil &&
			payload.Task.State == taskSucceeded && len(payload.Task.Result) > 0 {
			projectedTerminal = true
		}
	}
	if !projectedTerminal {
		t.Fatalf("ReadRunSnapshot on finished run did not project terminal background task: %+v", snapBG.Blocks)
	}

	// 4. Cancel a background pose_character task via CancelToolTask (tool_tasks.go cancelSourceInTx).
	consent2 := f.accountConsent(f.alice, false)
	sCancel := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("c1", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("c2", poseCharacterTool, map[string]any{
				"document_id":       doc,
				"object_id":         heroID,
				"based_on_revision": lastTool(r)["revision"],
				"joints":            map[string]any{"rightUpperArm": map[string]any{"raise": 20}},
				"run_in_background": true,
			}))
		},
	}}
	f.vendor.script = sCancel.answer
	runCancel, err := f.startRun(f.alice, c.ID, consent2.ID, InstructionSegment{Type: "text", Text: "后台抬右臂"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(runCancel.ID); got.State != RunSucceeded {
		t.Fatalf("runCancel: %s %s", got.State, got.ErrorCode)
	}
	cancelTaskID := f.sceneTasks(runCancel.ID)[0].ID
	receipt, err := f.service.CancelToolTask(t.Context(), f.alice, cancelTaskID, command(t, map[string]any{}))
	if err != nil {
		t.Fatalf("CancelToolTask: %v", err)
	}
	if got := decodeToolTask(t, receipt); got.State != taskCancelled {
		t.Fatalf("cancelled task state: %+v", got)
	}
}

// Strict in-tx personal pose asset auth:
// - trashed personal pose MUST be refused EVEN IF previously referenced in conversation messages;
// - canvas_metadata WITHOUT media_metadata MUST refuse personal pose while allowing builtin pose;
// - library scope OFF, cross-account (Bob's) pose, and non-humanoid (skeleton) pose MUST be refused;
// - active personal humanoid pose WITH library + media_metadata succeeds and embeds resolved_asset.
func TestPoseCharacterPersonalPoseAuth(t *testing.T) {
	f, c, _, doc := visualScene(t, false)
	heroID := sceneObjectID("authHero")
	f.addHumanoidHero(doc, heroID, "女素体")

	leg := 0.88
	humanoidPose := creativecontent.PosePayload{
		RigKind:    "humanoid",
		LegLengthM: &leg,
		Bones: map[string]creativecontent.PoseBone{
			"leftUpperArm": {Rotation: []float64{-0.258819, 0, 0, 0.965926}},
		},
	}
	fp := "s1-4f3c2b1a09876543"
	skeletonPose := creativecontent.PosePayload{
		RigKind:             "skeleton",
		SkeletonFingerprint: &fp,
		Bones: map[string]creativecontent.PoseBone{
			"node:0": {Rotation: []float64{0, 0, 0, 1}},
		},
	}

	trashedRev := f.poseAsset(f.alice, humanoidPose)
	activeRev := f.poseAsset(f.alice, humanoidPose)
	skeletonRev := f.poseAsset(f.alice, skeletonPose)
	bobRev := f.poseAsset(f.bob, humanoidPose)

	// Insert a prior completed conversation message referencing trashedRev so
	// readableRevisionInTx(..., true) would have returned true via message refs!
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, err := f.service.appendMessageInTx(t.Context(), tx, c.ID, newMessage{
			Role:        "user",
			Status:      "complete",
			Body:        Body{Blocks: []Block{{Type: "text", Text: "历史姿态引用"}}},
			ContentRefs: []ContentRef{{RevisionID: trashedRev, Role: "input"}},
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	// Now move trashedRev's asset into trash.
	if _, err := f.db.Exec(`UPDATE creative_assets SET deleted_at=now() WHERE content_revision_id=$1`, trashedRev); err != nil {
		t.Fatal(err)
	}

	runPoseRef := func(consent Consent, basePose map[string]any, label string) (Run, map[string]any) {
		t.Helper()
		var rev int64
		if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, doc).Scan(&rev); err != nil {
			t.Fatal(err)
		}
		s := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
			func(r llmgateway.ProviderRequest) llmgateway.Result {
				return scriptedResult(r, sceneCall("p", poseCharacterTool, map[string]any{
					"document_id":       doc,
					"object_id":         heroID,
					"based_on_revision": rev,
					"base_pose":         basePose,
				}))
			},
		}}
		f.vendor.script = s.answer
		run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: label})
		if err != nil {
			t.Fatal(err)
		}
		got := f.resume(run.ID)
		if got.State == RunWaitingClient {
			return got, nil
		}
		return got, lastTool(s.request(2))
	}

	// Full library consent (includes media_metadata + canvas_metadata + ScopeAccountLibrary).
	libConsent := libraryConsent(t, f, c.ID)

	// 1. Trashed-even-if-previously-referenced personal pose MUST be refused with 0 jobs!
	runTrashed, outTrashed := runPoseRef(libConsent, map[string]any{"mode": "asset", "content_revision_id": trashedRev}, "回收站姿态")
	if runTrashed.State != RunSucceeded || outTrashed["code"] != "creative_tool_refused" || len(f.runJobs(runTrashed.ID)) != 0 {
		t.Fatalf("trashed-but-referenced pose was not refused: state=%s out=%v jobs=%v", runTrashed.State, outTrashed, f.runJobs(runTrashed.ID))
	}

	// 2. Cross-account (Bob's) pose MUST be refused!
	runBob, outBob := runPoseRef(libConsent, map[string]any{"mode": "asset", "content_revision_id": bobRev}, "他账号姿态")
	if runBob.State != RunSucceeded || outBob["code"] != "creative_tool_refused" || len(f.runJobs(runBob.ID)) != 0 {
		t.Fatalf("cross-account pose was not refused: state=%s out=%v", runBob.State, outBob)
	}

	// 3. Non-humanoid (skeleton) pose MUST be refused!
	runSkel, outSkel := runPoseRef(libConsent, map[string]any{"mode": "asset", "content_revision_id": skeletonRev}, "非人形姿态")
	if runSkel.State != RunSucceeded || outSkel["code"] != "creative_tool_refused" || len(f.runJobs(runSkel.ID)) != 0 {
		t.Fatalf("skeleton pose was not refused: state=%s out=%v", runSkel.State, outSkel)
	}

	// 4. canvas_metadata WITHOUT media_metadata (even with ScopeAccountLibrary!) MUST refuse personal pose...
	f.poseConsentClasses(libConsent, "text", "canvas_metadata", "image_preview")
	runNoMeta, outNoMeta := runPoseRef(libConsent, map[string]any{"mode": "asset", "content_revision_id": activeRev}, "无 media_metadata")
	if runNoMeta.State != RunSucceeded || outNoMeta["code"] != "creative_tool_refused" || len(f.runJobs(runNoMeta.ID)) != 0 {
		t.Fatalf("missing media_metadata was not refused: state=%s out=%v jobs=%v", runNoMeta.State, outNoMeta, f.runJobs(runNoMeta.ID))
	}

	// ...yet built-in pose MUST STILL SUCCEED without media_metadata (and without personal library)!
	noLibConsent := f.accountConsent(f.alice, false)
	f.poseConsentClasses(noLibConsent, "text", "canvas_metadata")
	runBuiltin, _ := runPoseRef(noLibConsent, map[string]any{"mode": "asset", "builtin_id": "look_back@1"}, "内置姿态免库授权")
	if runBuiltin.State != RunWaitingClient || len(f.runJobs(runBuiltin.ID)) != 1 {
		t.Fatalf("builtin pose should enqueue without library/media_metadata: state=%s jobs=%v", runBuiltin.State, f.runJobs(runBuiltin.ID))
	}
	if resp := f.claimAndCompleteSolvePose(map[string]any{
		"pose": map[string]any{"head": map[string]any{"rotation": []float64{0, 0.2, 0, 0.979796}}},
	}); resp.State != creativescene.JobSucceeded {
		t.Fatalf("builtin pose complete: %+v", resp)
	}
	if got := f.resume(runBuiltin.ID); got.State != RunSucceeded {
		t.Fatalf("builtin run resume: %s %s", got.State, got.ErrorCode)
	}

	// 5. Personal library scope OFF MUST refuse active personal pose!
	runOff, outOff := runPoseRef(noLibConsent, map[string]any{"mode": "asset", "content_revision_id": activeRev}, "关库个人姿态")
	if runOff.State != RunSucceeded || outOff["code"] != "creative_tool_refused" || len(f.runJobs(runOff.ID)) != 0 {
		t.Fatalf("personal pose with library off was not refused: state=%s out=%v", runOff.State, outOff)
	}

	// 6. Active personal humanoid pose WITH full libraryConsent (incl. media_metadata) SUCCEEDS and embeds resolved_asset!
	fullLibConsent := libraryConsent(t, f, c.ID)
	runOK, _ := runPoseRef(fullLibConsent, map[string]any{"mode": "asset", "content_revision_id": activeRev}, "有效个人姿态")
	if runOK.State != RunWaitingClient {
		t.Fatalf("authorized personal pose should enqueue: state=%s err=%s", runOK.State, runOK.ErrorCode)
	}
	claimed, err := creativescene.Claim(t.Context(), f.alice, creativescene.ClaimInput{
		EditorSessionID: "tab_0123456789abcdef",
		Kinds:           []string{string(creativescene.KindSolvePose)},
	})
	if err != nil || claimed == nil {
		t.Fatalf("claim authorized personal pose job: %+v %v", claimed, err)
	}
	var req creativescene.SolvePoseRequest
	if err := json.Unmarshal(claimed.Request, &req); err != nil || req.ResolvedAsset == nil || len(req.ResolvedAsset.Bones) != 1 || req.ResolvedAsset.Bones["leftUpperArm"].Rotation == nil {
		t.Fatalf("job request missing resolved_asset: %s (%v)", string(claimed.Request), err)
	}
}

// Regression test for P1-7: when a personal humanoid pose asset advances from
// revision R1 to R2 via UpdatePoseRevisionInTx, an older still-usable revision
// R1 remains accepted by pose_character (embedding R1's bones) while the asset
// is active, and once the asset is moved to trash BOTH R1 and R2 are refused.
func TestPoseCharacterPersonalPoseOlderRevisionAndTrash(t *testing.T) {
	f, c, _, doc := visualScene(t, false)
	heroID := sceneObjectID("revHero")
	f.addHumanoidHero(doc, heroID, "女素体")

	leg := 0.88
	poseR1 := creativecontent.PosePayload{
		RigKind:    "humanoid",
		LegLengthM: &leg,
		Bones: map[string]creativecontent.PoseBone{
			"leftUpperArm": {Rotation: []float64{-0.258819, 0, 0, 0.965926}},
		},
	}
	poseR2 := creativecontent.PosePayload{
		RigKind:    "humanoid",
		LegLengthM: &leg,
		Bones: map[string]creativecontent.PoseBone{
			"rightUpperArm": {Rotation: []float64{0, 0, 0.382683, 0.92388}},
		},
	}

	rev1 := f.poseAsset(f.alice, poseR1)
	var assetID string
	var assetRev int64
	if err := f.db.QueryRow(`SELECT id, revision FROM creative_assets WHERE content_revision_id=$1`, rev1).Scan(&assetID, &assetRev); err != nil {
		t.Fatal(err)
	}

	// Retain rev1 via a completed conversation message (mirroring a prior
	// read_asset / user reference) before advancing the asset to rev2 so rev1
	// remains a live usable revision after UpdatePoseRevisionInTx.
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, err := f.service.appendMessageInTx(t.Context(), tx, c.ID, newMessage{
			Role:        "user",
			Status:      "complete",
			Body:        Body{Blocks: []Block{{Type: "text", Text: "旧版姿态引用"}}},
			ContentRefs: []ContentRef{{RevisionID: rev1, Role: "input"}},
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// Advance the same pose asset from rev1 to rev2 via UpdatePoseRevisionInTx.
	normalizedR2, err := creativescene.ValidateNormalizePoseAsset(poseR2)
	if err != nil {
		t.Fatal(err)
	}
	thumbBlob := "ccbl_" + uuid.NewString()
	if _, err := f.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at)
VALUES ($1,$2,'local','blobs/'||$1,'v1','sha256-'||repeat('e',64),100,'image/png',256,256,'ready',clock_timestamp())`, thumbBlob, f.alice.AccountID()); err != nil {
		t.Fatal(err)
	}
	var rev2 string
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		libRev, err := creativelibrary.LockLibraryInTx(t.Context(), tx)
		if err != nil {
			return err
		}
		asset, err := creativelibrary.LockPoseAssetForRevisionInTx(t.Context(), tx, assetID, creativeops.Revision(assetRev))
		if err != nil {
			return err
		}
		_, err = creativecontent.WritePoseAndRetain(t.Context(), tx,
			creativecontent.Draft{Kind: creativecontent.PoseKind, Payload: creativecontent.Payload{Pose: &normalizedR2}},
			asset.ContentID,
			[]creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: thumbBlob}},
			func(r creativecontent.Revision) error {
				rev2 = r.ID
				_, err := creativelibrary.UpdatePoseRevisionInTx(t.Context(), tx, asset, r, libRev)
				return err
			})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if rev2 == "" || rev2 == rev1 {
		t.Fatalf("expected distinct rev2, got rev1=%q rev2=%q", rev1, rev2)
	}

	fullLibConsent := libraryConsent(t, f, c.ID)
	runPoseRev := func(revID, label string) (Run, map[string]any) {
		t.Helper()
		var docRev int64
		if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, doc).Scan(&docRev); err != nil {
			t.Fatal(err)
		}
		s := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
			func(r llmgateway.ProviderRequest) llmgateway.Result {
				return scriptedResult(r, sceneCall("p", poseCharacterTool, map[string]any{
					"document_id":       doc,
					"object_id":         heroID,
					"based_on_revision": docRev,
					"base_pose":         map[string]any{"mode": "asset", "content_revision_id": revID},
				}))
			},
		}}
		f.vendor.script = s.answer
		run, err := f.startRun(f.alice, c.ID, fullLibConsent.ID, InstructionSegment{Type: "text", Text: label})
		if err != nil {
			t.Fatal(err)
		}
		got := f.resume(run.ID)
		if got.State == RunWaitingClient {
			return got, nil
		}
		return got, lastTool(s.request(2))
	}

	// 1. Referencing older live revision R1 MUST succeed and embed R1's bones (leftUpperArm).
	runR1, outR1 := runPoseRev(rev1, "引用旧版 R1")
	if runR1.State != RunWaitingClient {
		t.Fatalf("older valid revision R1 should enqueue: state=%s out=%v", runR1.State, outR1)
	}
	claimedR1, err := creativescene.Claim(t.Context(), f.alice, creativescene.ClaimInput{
		EditorSessionID: "tab_0123456789abcdef",
		Kinds:           []string{string(creativescene.KindSolvePose)},
	})
	if err != nil || claimedR1 == nil {
		t.Fatalf("claim R1 job: %+v %v", claimedR1, err)
	}
	var reqR1 creativescene.SolvePoseRequest
	if err := json.Unmarshal(claimedR1.Request, &reqR1); err != nil || reqR1.ResolvedAsset == nil ||
		reqR1.ResolvedAsset.Bones["leftUpperArm"].Rotation == nil || reqR1.ResolvedAsset.Bones["rightUpperArm"].Rotation != nil {
		t.Fatalf("R1 job should embed R1 bones only: %s (%v)", string(claimedR1.Request), err)
	}
	// Complete R1 job so the queue is empty for R2.
	var curRev int64
	if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, doc).Scan(&curRev); err != nil {
		t.Fatal(err)
	}
	if _, err := creativescene.Complete(t.Context(), f.alice, command(t, map[string]any{
		"job_id":      claimedR1.ID,
		"claim_token": claimedR1.ClaimToken,
		"outcome":     "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": strconv.FormatInt(curRev, 10),
			"pose":           map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{-0.258819, 0, 0, 0.965926}}},
		},
	})); err != nil {
		t.Fatalf("complete R1 job: %v", err)
	}
	if got := f.resume(runR1.ID); got.State != RunSucceeded {
		t.Fatalf("R1 run resume: %s %s", got.State, got.ErrorCode)
	}

	// 2. Referencing latest revision R2 MUST also succeed and embed R2's bones (rightUpperArm).
	runR2, outR2 := runPoseRev(rev2, "引用新版 R2")
	if runR2.State != RunWaitingClient {
		t.Fatalf("latest revision R2 should enqueue: state=%s out=%v", runR2.State, outR2)
	}
	claimedR2, err := creativescene.Claim(t.Context(), f.alice, creativescene.ClaimInput{
		EditorSessionID: "tab_0123456789abcdef",
		Kinds:           []string{string(creativescene.KindSolvePose)},
	})
	if err != nil || claimedR2 == nil {
		t.Fatalf("claim R2 job: %+v %v", claimedR2, err)
	}
	var reqR2 creativescene.SolvePoseRequest
	if err := json.Unmarshal(claimedR2.Request, &reqR2); err != nil || reqR2.ResolvedAsset == nil ||
		reqR2.ResolvedAsset.Bones["rightUpperArm"].Rotation == nil || reqR2.ResolvedAsset.Bones["leftUpperArm"].Rotation != nil {
		t.Fatalf("R2 job should embed R2 bones only: %s (%v)", string(claimedR2.Request), err)
	}
	if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, doc).Scan(&curRev); err != nil {
		t.Fatal(err)
	}
	if _, err := creativescene.Complete(t.Context(), f.alice, command(t, map[string]any{
		"job_id":      claimedR2.ID,
		"claim_token": claimedR2.ClaimToken,
		"outcome":     "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": strconv.FormatInt(curRev, 10),
			"pose":           map[string]any{"rightUpperArm": map[string]any{"rotation": []float64{0, 0, 0.382683, 0.92388}}},
		},
	})); err != nil {
		t.Fatalf("complete R2 job: %v", err)
	}
	if got := f.resume(runR2.ID); got.State != RunSucceeded {
		t.Fatalf("R2 run resume: %s %s", got.State, got.ErrorCode)
	}

	// 3. Trash the asset: BOTH R1 (even though still in message refs!) and R2 MUST be refused with 0 jobs!
	if _, err := f.db.Exec(`UPDATE creative_assets SET deleted_at=now() WHERE id=$1`, assetID); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name  string
		revID string
	}{
		{name: "trashed R1", revID: rev1},
		{name: "trashed R2", revID: rev2},
	} {
		runRefused, outRefused := runPoseRev(tc.revID, tc.name)
		if runRefused.State != RunSucceeded || outRefused["code"] != "creative_tool_refused" || len(f.runJobs(runRefused.ID)) != 0 {
			t.Fatalf("%s was not refused: state=%s out=%v jobs=%v", tc.name, runRefused.State, outRefused, f.runJobs(runRefused.ID))
		}
	}
}

// World-space concurrency: moving the IK target's parent group during solve
// returns structured status="conflict" WITHOUT write_model's retry_job_id,
// while changing an unrelated light during solve succeeds.
func TestPoseCharacterWorldDepsConflictAndUnrelatedEdit(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	heroID := sceneObjectID("ikHero")
	groupID := sceneObjectID("swordGrp")
	swordID := sceneObjectID("swordObj")
	lightID := sceneObjectID("fillLight")
	f.writeScene(creativedocument.Photographer, doc, []string{"objects"}, map[string]any{
		"op": "add_objects",
		"objects": []any{
			map[string]any{
				"id": heroID, "kind": "model_instance", "name": "女素体", "parent_id": nil, "order": 1,
				"transform": identityAt(0), "visible": true, "locked": false,
				"model": map[string]any{"builtin": "body_female@1"},
			},
			map[string]any{
				"id": groupID, "kind": "group", "name": "武器架", "parent_id": nil, "order": 2,
				"transform": identityAt(0), "visible": true, "locked": false,
			},
			map[string]any{
				"id": swordID, "kind": "primitive", "name": "长剑", "parent_id": groupID, "order": 3,
				"transform": map[string]any{"position": []float64{-0.3, 1.0, 0.2}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{0.1, 1.0, 0.1}},
				"visible":   true, "locked": false,
				"primitive": map[string]any{"builtin": "box@1"},
			},
			map[string]any{
				"id": lightID, "kind": "light", "name": "补光灯", "parent_id": nil, "order": 4,
				"transform": map[string]any{"position": []float64{2, 3, 2}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
				"visible":   true, "locked": false,
				"light": map[string]any{"type": "point", "color": "#ffffff", "intensity": 40, "cast_shadow": false},
			},
		},
	})

	startIKRun := func(text string) (Run, *localScript) {
		t.Helper()
		s := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
			func(r llmgateway.ProviderRequest) llmgateway.Result {
				return scriptedResult(r, sceneCall("r", readSceneTool, map[string]any{"document_id": doc}))
			},
			func(r llmgateway.ProviderRequest) llmgateway.Result {
				return scriptedResult(r, sceneCall("p", poseCharacterTool, map[string]any{
					"document_id":       doc,
					"object_id":         heroID,
					"based_on_revision": lastTool(r)["revision"],
					"ik":                []any{map[string]any{"end": "rightHand", "object_id": swordID, "pole_hint": "back"}},
				}))
			},
		}}
		f.vendor.script = s.answer
		run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: text})
		if err != nil {
			t.Fatal(err)
		}
		if got := f.resume(run.ID); got.State != RunWaitingClient {
			t.Fatalf("%s: expected RunWaitingClient, got %s %s", text, got.State, got.ErrorCode)
		}
		return run, s
	}

	// Case A: Move the sword's parent group while solve_pose is in flight -> conflict WITHOUT retry_job_id.
	runConflict, sConflict := startIKRun("右手扶剑但父组移动")
	f.writeScene(creativedocument.Photographer, doc, []string{"object:" + groupID}, map[string]any{
		"op":      "update_objects",
		"updates": []any{map[string]any{"object_id": groupID, "transform": identityAt(1.5)}},
	})
	respConflict := f.claimAndCompleteSolvePose(map[string]any{
		"scene_revision": "2",
		"pose": map[string]any{
			"rightUpperArm": map[string]any{"rotation": []float64{0, 0.1, 0, 0.994987}},
			"rightLowerArm": map[string]any{"rotation": []float64{0, 0.2, 0, 0.979796}},
		},
		"ik_results": []any{map[string]any{
			"end": "rightHand", "target_world_m": []float64{-0.3, 1.0, 0.2}, "reached_world_m": []float64{-0.3, 1.0, 0.2}, "residual_m": 0.001, "reached": true,
		}},
	})
	if respConflict.State != creativescene.JobFailed {
		t.Fatalf("parent group move should cause conflict failure: %+v", respConflict)
	}
	if got := f.resume(runConflict.ID); got.State != RunSucceeded {
		t.Fatalf("conflict run resume: %s %s", got.State, got.ErrorCode)
	}
	conflictOut := lastTool(sConflict.request(3))
	if conflictOut["status"] != "conflict" {
		t.Fatalf("expected structured conflict, got %#v", conflictOut)
	}
	if _, hasRetry := conflictOut["retry_job_id"]; hasRetry {
		t.Fatalf("pose_character conflict MUST NOT include write_model retry_job_id: %#v", conflictOut)
	}

	// Case B: Change an unrelated light while solve_pose is in flight -> succeeds!
	runLight, sLight := startIKRun("右手扶剑且无关灯光变化")
	var frozenRev int64
	if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, doc).Scan(&frozenRev); err != nil {
		t.Fatal(err)
	}
	f.writeScene(creativedocument.Photographer, doc, []string{"object:" + lightID + ":content"}, map[string]any{
		"op":      "update_objects",
		"updates": []any{map[string]any{"object_id": lightID, "light": map[string]any{"intensity": 90}}},
	})
	respLight := f.claimAndCompleteSolvePose(map[string]any{
		"scene_revision": strconv.FormatInt(frozenRev, 10),
		"pose": map[string]any{
			"rightUpperArm": map[string]any{"rotation": []float64{0, 0.1, 0, 0.994987}},
			"rightLowerArm": map[string]any{"rotation": []float64{0, 0.2, 0, 0.979796}},
		},
		"ik_results": []any{map[string]any{
			"end": "rightHand", "target_world_m": []float64{1.2, 1.0, 0.2}, "reached_world_m": []float64{1.2, 1.0, 0.2}, "residual_m": 0.002, "reached": true,
		}},
	})
	if respLight.State != creativescene.JobSucceeded {
		t.Fatalf("unrelated light edit should allow solve_pose commit: %+v", respLight)
	}
	if got := f.resume(runLight.ID); got.State != RunSucceeded {
		t.Fatalf("light run resume: %s %s", got.State, got.ErrorCode)
	}
	if out := lastTool(sLight.request(3)); out["status"] != "succeeded" {
		t.Fatalf("expected succeeded after unrelated light edit, got %#v", out)
	}
}

// Verify edit_scene low-level pose writing and clearing remains 100% intact.
func TestEditSceneLowLevelPoseZeroRegression(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	heroID := sceneObjectID("lowHero")
	f.addHumanoidHero(doc, heroID, "女素体")

	s := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("b", editSceneTool, map[string]any{
				"document_id":       doc,
				"based_on_revision": lastTool(r)["revision"],
				"operations": []any{map[string]any{
					"op": "update_objects",
					"updates": []any{map[string]any{
						"object_id": heroID,
						"pose": map[string]any{
							"hips": map[string]any{"position": []float64{0, -0.1, 0}},
							"head": map[string]any{"rotation": []float64{0, 0.258819, 0, 0.965926}},
						},
					}},
				}},
			}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("c", readSceneTool, map[string]any{"document_id": doc, "object_ids": []string{heroID}}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("d", editSceneTool, map[string]any{
				"document_id":       doc,
				"based_on_revision": lastTool(r)["revision"],
				"operations": []any{map[string]any{
					"op": "update_objects",
					"updates": []any{map[string]any{
						"object_id": heroID,
						"pose":      map[string]any{"head": nil, "hips": nil},
					}},
				}},
			}))
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "底层读写姿态"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("low-level edit_scene pose failed: %s %s", got.State, got.ErrorCode)
	}
	if writeOut := lastTool(s.request(3)); writeOut["written_revision"] != 3.0 || writeOut["changed_count"] != 1.0 {
		t.Fatalf("write low-level pose: %#v", writeOut)
	}
	if clearOut := lastTool(s.request(5)); clearOut["written_revision"] != 4.0 || clearOut["changed_count"] != 1.0 {
		t.Fatalf("clear low-level pose: %#v", clearOut)
	}
	var hero *creativescene.Object
	objs := f.objectsOf(doc)
	for i := range objs {
		if objs[i].ID == heroID {
			hero = &objs[i]
			break
		}
	}
	if hero == nil || len(hero.Pose) != 0 {
		t.Fatalf("low-level pose not cleared: %+v", objs)
	}
}
