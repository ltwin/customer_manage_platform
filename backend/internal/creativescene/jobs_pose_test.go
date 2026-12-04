package creativescene_test

import (
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func floatPtr(v float64) *float64 { return &v }

func mustAgentRead(t *testing.T, scope store.AccountScope, in creativescene.ReadInput) creativescene.SceneRead {
	t.Helper()
	out, err := agentRead(t, scope, in)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func importAnchoredModel(t *testing.T, f fixture, title string, anchors []creativeglb.Anchor) string {
	t.Helper()
	m := basicManifest(t)
	m.Anchors = anchors
	u := stageImport(t, f)
	u.glb = stageWith(t, f, f.a, "model", m)
	in := u.input(t, f)
	in.Target.Title = title
	_, asset, err := importModel(t, f.a, command(t, in))
	if err != nil {
		t.Fatal(err)
	}
	return asset.ContentRevisionID
}

func importRiggedModel(t *testing.T, f fixture, title string, sk creativeglb.Skeleton, rig *creativescene.Rig) string {
	t.Helper()
	u := stageImport(t, f)
	u.glb = stageWith(t, f, f.a, "model", rigged(t, sk))
	in := u.input(t, f)
	in.Target.Title = title
	in.Rig = rig
	_, asset, err := importModel(t, f.a, command(t, in))
	if err != nil {
		t.Fatal(err)
	}
	return asset.ContentRevisionID
}

func createSolvePoseJob(t *testing.T, scope store.AccountScope, in creativescene.SolvePoseInput) (creativescene.Job, *creativescene.WriteConflict, error) {
	t.Helper()
	var job creativescene.Job
	var conflict *creativescene.WriteConflict
	err := scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		job, conflict, err = creativescene.CreateSolvePoseJobInTx(t.Context(), tx, in)
		return err
	})
	return job, conflict, err
}

func claimSolvePose(t *testing.T, scope store.AccountScope) *creativescene.ClaimedJob {
	t.Helper()
	got, err := creativescene.Claim(t.Context(), scope, creativescene.ClaimInput{
		EditorSessionID: tab,
		Kinds:           []string{string(creativescene.KindSolvePose)},
	})
	if err != nil || got == nil {
		t.Fatalf("claim solve_pose: %+v %v", got, err)
	}
	return got
}

func completeSolvePoseJob(t *testing.T, scope store.AccountScope, in map[string]any) (creativescene.CompleteResponse, error) {
	t.Helper()
	cmd := command(t, in)
	receipt, err := creativescene.Complete(t.Context(), scope, cmd)
	if err != nil {
		return creativescene.CompleteResponse{}, err
	}
	var out struct {
		JobID  string          `json:"job_id"`
		State  string          `json:"state"`
		Result json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(receipt.Outcome.Response, &out); err != nil {
		t.Fatal(err)
	}
	resp := creativescene.CompleteResponse{JobID: out.JobID, State: out.State}
	if out.State != creativescene.JobSucceeded {
		resp.Result.Failure = &creativescene.JobFailure{}
		if err := json.Unmarshal(out.Result, resp.Result.Failure); err != nil {
			t.Fatal(err)
		}
		return resp, nil
	}
	resp.Result.SolvePose = &creativescene.SolvePoseResult{}
	if err := json.Unmarshal(out.Result, resp.Result.SolvePose); err != nil {
		t.Fatal(err)
	}
	return resp, nil
}

// ---------------------------------------------------------------------------
// Task 2.2: read_scene model.rig & model.anchors
// ---------------------------------------------------------------------------

func TestAgentReadRigAndAnchors(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)

	// 1. Fingerless imported humanoid (has_fingers MUST serialize explicitly as false).
	xbotSk, xbotRig := rigVector(t, "xbot: 穿刺①/素体检查的映射")
	noFingerHumanoid := make(map[string]int, len(xbotRig.Humanoid))
	for b, n := range xbotRig.Humanoid {
		side := strings.TrimPrefix(strings.TrimPrefix(b, "left"), "right")
		isFinger := false
		for _, d := range []string{"Thumb", "Index", "Middle", "Ring", "Little"} {
			if strings.HasPrefix(side, d) {
				isFinger = true
				break
			}
		}
		if !isFinger {
			noFingerHumanoid[b] = n
		}
	}
	delete(noFingerHumanoid, "neck")
	fingerlessRev := importRiggedModel(t, f, "无指人形", xbotSk, &creativescene.Rig{Humanoid: noFingerHumanoid})

	// 2. Non-humanoid skeleton robot.
	robotSk, _ := rigVector(t, "robot_expressive: Body 作 hips，脚挂在控制骨下")
	robotRev := importRiggedModel(t, f, "非人形机器人", robotSk, nil)

	// 3. Static model without skeleton or anchors.
	plainRev := importAnchoredModel(t, f, "静态方块", nil)

	// 4. Sword model with two anchors (unsorted on input to verify sorted output).
	swordRev := importAnchoredModel(t, f, "长剑", []creativeglb.Anchor{
		{ID: "tip", Position: [3]float64{0, 1.0, 0}},
		{ID: "grip", Position: [3]float64{0.123456, 0.25, 0}},
	})

	heroID := objectID(1)
	fingerlessID := objectID(2)
	robotID := objectID(3)
	plainID := objectID(4)
	groupID := objectID(5)
	swordID := objectID(6)

	// Parent group rotated +90 deg around Y (q = [0, sin(45°), 0, cos(45°)]),
	// positioned at [1, 0, 0] at base and [4, 2, -1] at frame 12.
	s45 := math.Sqrt2 / 2
	parentGrp := group(groupID, nil, 5)
	parentGrp["transform"] = map[string]any{
		"position": []float64{1, 0, 0},
		"rotation": []float64{0, s45, 0, s45},
		"scale":    []float64{1, 1, 1},
	}
	parentGrp["animation"] = map[string]any{
		"transform.position": map[string]any{
			"keys": []any{
				map[string]any{"frame": 0, "value": []float64{1, 0, 0}},
				map[string]any{"frame": 12, "value": []float64{4, 2, -1}},
			},
		},
	}
	swordObj := instance(swordID, 6, map[string]any{"content_revision_id": swordRev})
	swordObj["parent_id"] = groupID
	swordObj["transform"] = at(0, 0.5, 1)

	addObjects(t, f.a, doc,
		body(heroID, 1, testFemale),
		instance(fingerlessID, 2, map[string]any{"content_revision_id": fingerlessRev}),
		instance(robotID, 3, map[string]any{"content_revision_id": robotRev}),
		instance(plainID, 4, map[string]any{"content_revision_id": plainRev}),
		parentGrp,
		swordObj,
	)

	// Read full scene at base values.
	full := mustAgentRead(t, f.a, creativescene.ReadInput{DocumentID: doc})
	byID := map[string]creativescene.ObjectView{}
	for _, o := range full.Objects {
		byID[o.ID] = o
	}

	// Builtin female body: humanoid, has_fingers=true, missing_optional has no finger names, anchors omitted.
	hero := byID[heroID]
	if hero.Model == nil || hero.Model.Rig == nil {
		t.Fatalf("hero missing rig: %+v", hero.Model)
	}
	if hero.Model.Rig.Kind != "humanoid" || hero.Model.Rig.HasFingers == nil || !*hero.Model.Rig.HasFingers {
		t.Fatalf("hero rig: %+v", hero.Model.Rig)
	}
	for _, b := range hero.Model.Rig.MissingOptional {
		if strings.Contains(b, "Thumb") || strings.Contains(b, "Index") || strings.Contains(b, "Middle") {
			t.Fatalf("hero missing_optional leaked finger bone %q: %v", b, hero.Model.Rig.MissingOptional)
		}
	}
	heroRaw, _ := json.Marshal(hero.Model)
	if strings.Contains(string(heroRaw), `"anchors"`) {
		t.Fatalf("hero model unexpectedly serialized empty anchors: %s", heroRaw)
	}

	// Fingerless imported humanoid: raw JSON MUST contain explicit "has_fingers":false.
	fl := byID[fingerlessID]
	if fl.Model == nil || fl.Model.Rig == nil || fl.Model.Rig.Kind != "humanoid" || fl.Model.Rig.HasFingers == nil || *fl.Model.Rig.HasFingers {
		t.Fatalf("fingerless rig: %+v", fl.Model)
	}
	if !slices.Contains(fl.Model.Rig.MissingOptional, "neck") {
		t.Fatalf("fingerless missing_optional should include neck: %v", fl.Model.Rig.MissingOptional)
	}
	for _, b := range fl.Model.Rig.MissingOptional {
		if strings.Contains(b, "Thumb") || strings.Contains(b, "Index") {
			t.Fatalf("fingerless missing_optional leaked finger bone %q: %v", b, fl.Model.Rig.MissingOptional)
		}
	}
	flRaw, _ := json.Marshal(fl.Model.Rig)
	if !strings.Contains(string(flRaw), `"has_fingers":false`) {
		t.Fatalf("fingerless rig JSON dropped has_fingers=false: %s", flRaw)
	}

	// Non-humanoid robot: kind=skeleton with joint_count & skeleton_fingerprint, no has_fingers.
	rb := byID[robotID]
	if rb.Model == nil || rb.Model.Rig == nil {
		t.Fatalf("robot missing rig: %+v", rb.Model)
	}
	if rb.Model.Rig.Kind != "skeleton" || rb.Model.Rig.JointCount != len(robotSk.Joints) || rb.Model.Rig.SkeletonFingerprint != robotSk.Fingerprint {
		t.Fatalf("robot rig: %+v (want %d, %s)", rb.Model.Rig, len(robotSk.Joints), robotSk.Fingerprint)
	}
	rbRaw, _ := json.Marshal(rb.Model.Rig)
	if strings.Contains(string(rbRaw), `"has_fingers"`) {
		t.Fatalf("skeleton rig unexpectedly serialized has_fingers: %s", rbRaw)
	}

	// Static model without skeleton or anchors: both omitted in JSON.
	pl := byID[plainID]
	if pl.Model == nil || pl.Model.Rig != nil || len(pl.Model.Anchors) != 0 {
		t.Fatalf("plain model should omit rig and anchors: %+v", pl.Model)
	}
	plRaw, _ := json.Marshal(pl.Model)
	if strings.Contains(string(plRaw), `"rig"`) || strings.Contains(string(plRaw), `"anchors"`) {
		t.Fatalf("plain model JSON unexpectedly serialized rig or anchors: %s", plRaw)
	}

	// Filtered read at frame 12 with ONLY swordID (omitting animated parent groupID!):
	// Parent at frame 12 has pos=[4, 2, -1], rot=+90° around Y: R_y(90°) * (x, y, z) = (z, y, -x).
	// Sword local pos=[0, 0.5, 1]; grip local=[0.123456, 0.25, 0] -> in parent space: (0.123456, 0.75, 1).
	// Rotated +90° around Y -> (1, 0.75, -0.123456), + [4, 2, -1] = [5, 2.75, -1.1235].
	// tip local=[0, 1.0, 0] -> in parent space: (0, 1.5, 1) -> rotated (1, 1.5, 0) + [4, 2, -1] = [5, 3.5, -1].
	filtered := mustAgentRead(t, f.a, creativescene.ReadInput{
		DocumentID: doc,
		Frame:      intPtr(12),
		ObjectIDs:  []string{swordID},
	})
	if len(filtered.Objects) != 1 || filtered.Objects[0].Model == nil {
		t.Fatalf("filtered read: %+v", filtered.Objects)
	}
	anchors := filtered.Objects[0].Model.Anchors
	wantAnchors := []creativescene.ModelAnchorView{
		{ID: "grip", LocalM: [3]float64{0.1235, 0.25, 0}, WorldM: [3]float64{5, 2.75, -1.1235}},
		{ID: "tip", LocalM: [3]float64{0, 1, 0}, WorldM: [3]float64{5, 3.5, -1}},
	}
	if !reflect.DeepEqual(anchors, wantAnchors) {
		t.Fatalf("frame-12 filtered anchors = %+v, want %+v", anchors, wantAnchors)
	}

	// Base read (frame nil) should use parent's base position [1, 0, 0]:
	// grip world = (1, 0.75, -0.123456) + [1, 0, 0] = [2, 0.75, -0.1235].
	baseSword := byID[swordID].Model.Anchors
	if len(baseSword) != 2 || baseSword[0].WorldM != ([3]float64{2, 0.75, -0.1235}) {
		t.Fatalf("base anchors = %+v, want grip world [2, 0.75, -0.1235]", baseSword)
	}

	// Tight MaxBytes budget: fit() still trims cleanly without breaking.
	tight := mustAgentRead(t, f.a, creativescene.ReadInput{
		DocumentID: doc,
		ObjectIDs:  []string{heroID, fingerlessID, robotID, swordID},
		MaxBytes:   1600,
	})
	rawTight, err := json.Marshal(tight)
	if err != nil {
		t.Fatal(err)
	}
	if tight.OmittedObjects == 0 && len(rawTight) > 1600 {
		t.Fatalf("fit() failed to trim within tight budget: bytes=%d omitted=%d", len(rawTight), tight.OmittedObjects)
	}
}

// ---------------------------------------------------------------------------
// Task 3.1: Claim capability negotiation & solve_error
// ---------------------------------------------------------------------------

func TestSolvePoseClaimCapabilityNegotiation(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)
	heroID := objectID(1)
	addObjects(t, f.a, doc, body(heroID, 1, testFemale))
	base := int64(readScene(t, f.a, doc).Revision)

	job, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc,
		RunID:      "ccrn_cap",
		ToolCallID: "step-cap-1",
		ObjectID:   heroID,
		BasedOn:    base,
		Joints:     map[string]map[string]float64{"head": {"yaw": 15}},
	})
	if err != nil || conflict != nil || job.Kind != creativescene.KindSolvePose {
		t.Fatalf("enqueue solve_pose: job=%+v conflict=%+v err=%v", job, conflict, err)
	}

	// Omitted kinds, empty kinds, and legacy 3 kinds MUST NOT claim solve_pose.
	for name, kinds := range map[string][]string{
		"omitted": nil,
		"empty":   {},
		"legacy":  {"bake_model", "render_view", "export_shots"},
	} {
		got, err := creativescene.Claim(t.Context(), f.a, creativescene.ClaimInput{EditorSessionID: tab, Kinds: kinds})
		if err != nil || got != nil {
			t.Fatalf("claim(%s) unexpectedly got %+v err=%v", name, got, err)
		}
	}

	// Legacy default kinds still claim non-solve_pose jobs (e.g. render_view).
	renderJob := newJob(t, f.a, creativescene.NewJob{
		DocumentID: doc, Kind: creativescene.KindRenderView, RunID: "ccrn_cap", ToolCallID: "step-r",
		Request: creativescene.RenderRequest{Preset: "overview", Mode: "clay"},
	})
	gotRender, err := creativescene.Claim(t.Context(), f.a, creativescene.ClaimInput{EditorSessionID: tab})
	if err != nil || gotRender == nil || gotRender.ID != renderJob.ID {
		t.Fatalf("legacy claim missed render_view: %+v %v", gotRender, err)
	}

	// Explicit opt-in claims solve_pose.
	claimed := claimSolvePose(t, f.a)
	if claimed.ID != job.ID || claimed.Kind != string(creativescene.KindSolvePose) {
		t.Fatalf("claimed %+v, want %s", claimed, job.ID)
	}

	// Host may fail solve_pose with solve_error.
	resp, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id":      job.ID,
		"claim_token": claimed.ClaimToken,
		"outcome":     "failed",
		"error":       map[string]any{"code": "solve_error", "message": "skeleton geometry degenerate"},
	})
	if err != nil || resp.State != creativescene.JobFailed || resp.Result.Failure == nil || resp.Result.Failure.Code != "solve_error" {
		t.Fatalf("solve_error completion: %+v %v", resp, err)
	}
}

// ---------------------------------------------------------------------------
// Task 3.1: Enqueue validation, personal pose asset & idempotency
// ---------------------------------------------------------------------------

func TestSolvePoseEnqueueValidationAndIdempotency(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)

	robotSk, _ := rigVector(t, "robot_expressive: Body 作 hips，脚挂在控制骨下")
	robotRev := importRiggedModel(t, f, "机器人", robotSk, nil)
	swordRev := importAnchoredModel(t, f, "剑", []creativeglb.Anchor{{ID: "grip", Position: [3]float64{0, 0.1, 0}}})

	heroID, cubeID, robotID, swordID := objectID(1), objectID(2), objectID(3), objectID(4)
	addObjects(t, f.a, doc,
		body(heroID, 1, testFemale),
		box(cubeID, nil, 2),
		instance(robotID, 3, map[string]any{"content_revision_id": robotRev}),
		instance(swordID, 4, map[string]any{"content_revision_id": swordRev}),
	)
	base := int64(readScene(t, f.a, doc).Revision)

	// PoleHint JSON round-trip (enum + vector) and invalid cases.
	for _, raw := range []string{`"back"`, `[0, 0, -1]`} {
		var ph creativescene.PoleHint
		if err := json.Unmarshal([]byte(raw), &ph); err != nil {
			t.Fatalf("valid pole_hint %s: %v", raw, err)
		}
		back, err := json.Marshal(ph)
		if err != nil {
			t.Fatalf("marshal pole_hint %s: %v", raw, err)
		}
		if strings.ReplaceAll(string(back), " ", "") != strings.ReplaceAll(raw, " ", "") {
			t.Fatalf("round-trip %s -> %s", raw, back)
		}
	}
	for _, raw := range []string{`null`, `"sideways"`, `[0,0,0]`, `[1,2]`, `[1,null,0]`, `123`} {
		var ph creativescene.PoleHint
		if err := json.Unmarshal([]byte(raw), &ph); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("bad pole_hint %s got err=%v", raw, err)
		}
	}

	validJoints := map[string]map[string]float64{"head": {"yaw": 10}}
	cases := map[string]creativescene.SolvePoseInput{
		"no-op keep": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v1", ObjectID: heroID, BasedOn: base,
			BasePose: &creativescene.SolvePoseBase{Mode: "keep"},
		},
		"non-asset with blend": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v2", ObjectID: heroID, BasedOn: base,
			BasePose: &creativescene.SolvePoseBase{Mode: "reset", Blend: floatPtr(0.5)},
		},
		"unknown builtin pose": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v3", ObjectID: heroID, BasedOn: base,
			BasePose: &creativescene.SolvePoseBase{Mode: "asset", BuiltinID: "does_not_exist@1"},
		},
		"personal pose without resolved asset": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v4", ObjectID: heroID, BasedOn: base,
			BasePose: &creativescene.SolvePoseBase{Mode: "asset", ContentRevisionID: "ccrv_fake"},
		},
		"finger bone in joints": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v5", ObjectID: heroID, BasedOn: base,
			Joints: map[string]map[string]float64{"leftIndexProximal": {"curl": 10}},
		},
		"unknown axis for bone": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v6", ObjectID: heroID, BasedOn: base,
			Joints: map[string]map[string]float64{"leftLowerLeg": {"yaw": 10}},
		},
		"duplicate IK end": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v7", ObjectID: heroID, BasedOn: base,
			IK: []creativescene.IKTargetSpec{
				{End: "rightHand", Position: []float64{0, 1, 0}},
				{End: "rightHand", Position: []float64{0, 1, 0.1}},
			},
		},
		"preserve_frames without frame": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v8", ObjectID: heroID, BasedOn: base,
			PreserveFrames: []int{0}, Joints: validJoints,
		},
		"head_look_at self": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v9", ObjectID: heroID, BasedOn: base,
			HeadLookAt: &creativescene.HeadLookAtSpec{ObjectID: heroID},
		},
		"target primitive": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v10", ObjectID: cubeID, BasedOn: base,
			Joints: validJoints,
		},
		"target non-humanoid robot": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v11", ObjectID: robotID, BasedOn: base,
			Joints: validJoints,
		},
		"missing anchor on sword": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v12", ObjectID: heroID, BasedOn: base,
			IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: swordID, Anchor: "pommel"}},
		},
		"missing target object": {
			DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v13", ObjectID: heroID, BasedOn: base,
			HeadLookAt: &creativescene.HeadLookAtSpec{ObjectID: objectID(99)},
		},
	}
	for name, in := range cases {
		t.Run(name, func(t *testing.T) {
			_, conflict, err := createSolvePoseJob(t, f.a, in)
			if conflict != nil || !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("%s: conflict=%+v err=%v, want validation error", name, conflict, err)
			}
		})
	}

	// ValidateSolvePoseInput allows unresolved personal ContentRevisionID before DB tx.
	if err := creativescene.ValidateSolvePoseInput(creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v-pre", ObjectID: heroID, BasedOn: base,
		BasePose: &creativescene.SolvePoseBase{Mode: "asset", ContentRevisionID: "ccrv_personal"},
	}); err != nil {
		t.Fatalf("ValidateSolvePoseInput refused unresolved personal asset: %v", err)
	}

	// Cross-account enqueue returns NotFound.
	if _, _, err := createSolvePoseJob(t, f.b, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_v", ToolCallID: "v-cross", ObjectID: heroID, BasedOn: base, Joints: validJoints,
	}); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatalf("cross-account err=%v, want ErrNotFound", err)
	}

	// Personal pose with authenticated ResolvedAsset + idempotent replay on (RunID, ToolCallID).
	personalIn := creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_v", ToolCallID: "step-idem", ObjectID: heroID, BasedOn: base,
		BasePose: &creativescene.SolvePoseBase{Mode: "asset", ContentRevisionID: "ccrv_personal", Parts: []string{"upper"}},
		ResolvedAsset: &creativescene.ResolvedPoseAsset{
			Bones:      map[string]creativecontent.PoseBone{"head": {Rotation: []float64{0, 0.382683, 0, 0.92388}}},
			LegLengthM: floatPtr(0.9),
		},
	}
	first, conflict, err := createSolvePoseJob(t, f.a, personalIn)
	if err != nil || conflict != nil {
		t.Fatalf("personal asset enqueue: conflict=%+v err=%v", conflict, err)
	}
	again, conflict, err := createSolvePoseJob(t, f.a, personalIn)
	if err != nil || conflict != nil || again.ID != first.ID {
		t.Fatalf("idempotent replay: %+v vs %+v err=%v", again, first, err)
	}
	var decodedReq creativescene.SolvePoseRequest
	if err := json.Unmarshal(first.Request, &decodedReq); err != nil || decodedReq.ResolvedAsset == nil || decodedReq.ResolvedAsset.Bones["head"].Rotation == nil {
		t.Fatalf("embedded resolved_asset: %s err=%v", first.Request, err)
	}
}

// ---------------------------------------------------------------------------
// Flagship Case: World-space concurrency (move sword's parent group -> conflict
// vs modify unrelated light -> succeeds)
// ---------------------------------------------------------------------------

func TestSolvePoseFlagshipWorldConcurrency(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	waiter := &fakeWaiter{}
	creativescene.SetJobWaiterForTest(t, waiter)
	doc := createScene(t, f.a)

	swordRev1 := importAnchoredModel(t, f, "长剑v1", []creativeglb.Anchor{{ID: "grip", Position: [3]float64{0, 0.12, 0}}})
	swordRev2 := importAnchoredModel(t, f, "长剑v2", []creativeglb.Anchor{{ID: "grip", Position: [3]float64{0, 0.65, 0}}})

	heroID, grpID, swordID, lightID, camID := objectID(1), objectID(2), objectID(3), objectID(4), objectID(5)
	grpObj := group(grpID, nil, 2)
	grpObj["name"] = "剑父组"
	swordObj := instance(swordID, 3, map[string]any{"content_revision_id": swordRev1})
	swordObj["name"] = "长剑"
	swordObj["parent_id"] = grpID
	swordObj["transform"] = at(-0.3, 0.8, 0.1)
	lightObj := object(lightID, "light", nil, 4)
	lightObj["name"] = "补光灯"
	lightObj["light"] = map[string]any{"type": "point", "color": "#ffffff", "intensity": 50, "cast_shadow": false}

	addObjects(t, f.a, doc,
		body(heroID, 1, testFemale),
		grpObj,
		swordObj,
		lightObj,
		camera(camID, 5),
	)

	const runID = "ccrn_flagship"
	makePoseInput := func(step string, base int64) creativescene.SolvePoseInput {
		return creativescene.SolvePoseInput{
			DocumentID: doc,
			RunID:      runID,
			ToolCallID: step,
			ObjectID:   heroID,
			BasedOn:    base,
			HeadLookAt: &creativescene.HeadLookAtSpec{ObjectID: camID},
			IK: []creativescene.IKTargetSpec{{
				End:      "rightHand",
				ObjectID: swordID,
				Anchor:   "grip",
				PoleHint: &creativescene.PoleHint{Direction: "back"},
			}},
		}
	}
	validOutput := func(sceneRev int64) map[string]any {
		return map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(sceneRev)),
			"pose": map[string]any{
				"rightUpperArm": map[string]any{"rotation": []float64{0, 0, -0.382683, 0.92388}},
				"rightLowerArm": map[string]any{"rotation": []float64{0, 0.382683, 0, 0.92388}},
				"head":          map[string]any{"rotation": []float64{0, 0.19509, 0, 0.980785}},
			},
			"clamped": []any{},
			"ik_results": []any{map[string]any{
				"end":             "rightHand",
				"target_world_m":  []float64{-0.3, 0.92, 0.1},
				"reached_world_m": []float64{-0.3, 0.92, 0.1},
				"residual_m":      0.002,
				"reached":         true,
			}},
			"head_look_at_result": map[string]any{
				"target_world_m":  []float64{0, 0, 0},
				"yaw_error_deg":   0.0,
				"pitch_error_deg": 0.0,
				"clamped":         false,
			},
			"landmarks": map[string]any{
				"hips":      []float64{0, 0.92, 0},
				"head":      []float64{0, 1.62, 0},
				"rightHand": []float64{-0.3, 0.92, 0.1},
			},
		}
	}

	// Subcase A: modifying an unrelated light during solve MUST SUCCEED.
	baseA := int64(readScene(t, f.a, doc).Revision)
	jobA, conflict, err := createSolvePoseJob(t, f.a, makePoseInput("step-light", baseA))
	if err != nil || conflict != nil {
		t.Fatalf("enqueue A: conflict=%+v err=%v", conflict, err)
	}
	claimA := claimSolvePose(t, f.a)

	// Photographer edits unrelated light L while jobA is claimed.
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(content(lightID)),
		Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": lightID, "light": op{"intensity": 120}}}}},
	})
	respA, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobA.ID, "claim_token": claimA.ClaimToken, "outcome": "succeeded",
		"solve_pose": validOutput(baseA),
	})
	if err != nil || respA.State != creativescene.JobSucceeded || respA.Result.SolvePose == nil || respA.Result.SolvePose.WrittenRevision == nil || respA.Result.SolvePose.Unchanged {
		t.Fatalf("unrelated light edit should succeed: resp=%+v err=%v", respA, err)
	}
	if !slices.Equal(respA.Result.SolvePose.AppliedBones, []string{"head", "rightLowerArm", "rightUpperArm"}) {
		t.Fatalf("applied_bones=%v", respA.Result.SolvePose.AppliedBones)
	}
	var actor, gotRunID string
	if err := f.db.QueryRow(`SELECT actor_kind, run_id FROM creative_document_revisions WHERE document_id=$1 AND revision=$2`,
		doc, int64(*respA.Result.SolvePose.WrittenRevision)).Scan(&actor, &gotRunID); err != nil || actor != "agent" || gotRunID != runID {
		t.Fatalf("writer actor=%s run=%s err=%v", actor, gotRunID, err)
	}

	// Subcase B: moving sword's parent group G during solve MUST CONFLICT (no retry_job_id).
	baseB := int64(readScene(t, f.a, doc).Revision)
	jobB, conflict, err := createSolvePoseJob(t, f.a, makePoseInput("step-parent-move", baseB))
	if err != nil || conflict != nil {
		t.Fatalf("enqueue B: conflict=%+v err=%v", conflict, err)
	}
	claimB := claimSolvePose(t, f.a)

	// Photographer moves parent group G while jobB is claimed (sword itself untouched!).
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(placement(grpID)),
		Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": grpID, "transform": at(2.5, 0, 0)}}}},
	})
	revAfterMove := readScene(t, f.a, doc).Revision

	respB, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobB.ID, "claim_token": claimB.ClaimToken, "outcome": "succeeded",
		"solve_pose": validOutput(baseB),
	})
	if err != nil || respB.State != creativescene.JobFailed || respB.Result.Failure == nil || respB.Result.Failure.Code != "conflict" {
		t.Fatalf("parent move during solve should conflict: resp=%+v err=%v", respB, err)
	}
	if respB.Result.Failure.Bake != nil {
		t.Fatalf("solve_pose conflict must not carry bake artifacts: %+v", respB.Result.Failure.Bake)
	}
	if len(respB.Result.Failure.Conflicts) != 1 || respB.Result.Failure.Conflicts[0].Unit != placement(grpID) {
		t.Fatalf("expected conflict on parent group %s, got %+v", placement(grpID), respB.Result.Failure.Conflicts)
	}
	if readScene(t, f.a, doc).Revision != revAfterMove {
		t.Fatal("conflicted solve_pose unexpectedly advanced scene revision")
	}

	// Verify JobConflictInTx produces structured WriteConflict WITHOUT retry_job_id.
	var wc creativescene.WriteConflict
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		wc, err = creativescene.JobConflictInTx(t.Context(), tx, jobB, *respB.Result.Failure, baseB)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if wc.Status != "conflict" || wc.RetryJobID != "" || wc.Revision != int64(revAfterMove) || len(wc.Conflicts) != 1 || wc.Conflicts[0].ObjectID != grpID || wc.Conflicts[0].Part != "摆放" {
		t.Fatalf("JobConflictInTx = %+v", wc)
	}
	if strings.Contains(wc.Message, "烘焙") || strings.Contains(wc.Message, "用户") {
		t.Fatalf("unexpected conflict wording: %q", wc.Message)
	}

	// Subcase C: stale based_on_revision before parent group move conflicts at ENQUEUE without creating a job.
	jobC, conflictC, err := createSolvePoseJob(t, f.a, makePoseInput("step-stale-parent", baseB))
	if err != nil || jobC.ID != "" || conflictC == nil || conflictC.Status != "conflict" || conflictC.RetryJobID != "" {
		t.Fatalf("enqueue stale parent move: job=%+v conflict=%+v err=%v", jobC, conflictC, err)
	}
	if len(conflictC.Conflicts) == 0 || conflictC.Conflicts[0].ObjectID != grpID {
		t.Fatalf("enqueue conflict should name parent group %s: %+v", grpID, conflictC.Conflicts)
	}

	// Subcase D: swapping sword model (changing grip anchor local_m) during solve MUST CONFLICT.
	baseD := int64(readScene(t, f.a, doc).Revision)
	jobD, conflict, err := createSolvePoseJob(t, f.a, makePoseInput("step-anchor-swap", baseD))
	if err != nil || conflict != nil {
		t.Fatalf("enqueue D: conflict=%+v err=%v", conflict, err)
	}
	claimD := claimSolvePose(t, f.a)
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(content(swordID)),
		Operations: []any{swapModel(swordID, map[string]any{"content_revision_id": swordRev2})},
	})
	respD, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobD.ID, "claim_token": claimD.ClaimToken, "outcome": "succeeded",
		"solve_pose": validOutput(baseD),
	})
	if err != nil || respD.State != creativescene.JobFailed || respD.Result.Failure == nil || respD.Result.Failure.Code != "conflict" {
		t.Fatalf("sword anchor change during solve should conflict: resp=%+v err=%v", respD, err)
	}
	if len(respD.Result.Failure.Conflicts) == 0 || respD.Result.Failure.Conflicts[0].Unit != content(swordID) {
		t.Fatalf("expected conflict on sword content %s, got %+v", content(swordID), respD.Result.Failure.Conflicts)
	}
}

// ---------------------------------------------------------------------------
// Empty patch (unchanged: true), HTTP 400 validation keeping job claimed,
// field-level channel protection, frame isolation & revert_run
// ---------------------------------------------------------------------------

func TestSolvePoseEmptyPatchUnchanged(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)
	heroID := objectID(1)
	addObjects(t, f.a, doc, body(heroID, 1, testFemale))
	base := int64(readScene(t, f.a, doc).Revision)

	job, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_empty", ToolCallID: "step-empty", ObjectID: heroID, BasedOn: base,
		BasePose: &creativescene.SolvePoseBase{Mode: "asset", BuiltinID: "look_back@1", Blend: floatPtr(0)},
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue empty: conflict=%+v err=%v", conflict, err)
	}
	claimed := claimSolvePose(t, f.a)
	resp, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": job.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(base)),
			"pose":           map[string]any{},
		},
	})
	if err != nil || resp.State != creativescene.JobSucceeded || resp.Result.SolvePose == nil {
		t.Fatalf("empty completion: %+v %v", resp, err)
	}
	res := resp.Result.SolvePose
	if !res.Unchanged || res.WrittenRevision != nil || res.ObjectID != heroID || res.AppliedBones == nil || len(res.AppliedBones) != 0 {
		t.Fatalf("unexpected unchanged result: %+v", res)
	}
	raw, _ := json.Marshal(res)
	if !strings.Contains(string(raw), `"applied_bones":[]`) || strings.Contains(string(raw), `"written_revision"`) {
		t.Fatalf("unchanged JSON shape wrong: %s", raw)
	}
	if int64(readScene(t, f.a, doc).Revision) != base {
		t.Fatal("empty pose patch unexpectedly bumped scene revision")
	}
}

func TestSolvePoseCompleteValidationKeepsClaimed(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)
	heroID, camID := objectID(1), objectID(2)
	addObjects(t, f.a, doc, body(heroID, 1, testFemale), camera(camID, 2))
	// Advance one extra revision so FrozenSceneRevision > 1 (lets us test < frozen_scene_revision!).
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(placement(camID)),
		Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": camID, "transform": at(0, 1.5, 3)}}}},
	})
	frozen := int64(readScene(t, f.a, doc).Revision)

	job, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_val", ToolCallID: "step-val", ObjectID: heroID, BasedOn: frozen,
		Joints:     map[string]map[string]float64{"hips": {"yaw": 15}, "leftUpperArm": {"raise": 30}},
		HeadLookAt: &creativescene.HeadLookAtSpec{ObjectID: camID},
		IK:         []creativescene.IKTargetSpec{{End: "rightHand", Position: []float64{-0.3, 1.0, 0.2}}},
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue: conflict=%+v err=%v", conflict, err)
	}
	claimed := claimSolvePose(t, f.a)

	goodIK := []any{map[string]any{
		"end": "rightHand", "target_world_m": []float64{-0.3, 1.0, 0.2}, "reached_world_m": []float64{-0.3, 1.0, 0.2},
		"residual_m": 0.005, "reached": true,
	}}
	goodHead := map[string]any{
		"target_world_m": []float64{0, 1.5, 3}, "yaw_error_deg": 0.0, "pitch_error_deg": 0.0, "clamped": false,
	}
	goodPose := map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0.382683, 0.92388}}}

	tooManyClamps := make([]any, 65)
	for i := range tooManyClamps {
		tooManyClamps[i] = map[string]any{"bone": "head", "axis": "yaw", "requested_deg": 90, "applied_deg": 55, "reason": "rom"}
	}

	badPayloads := map[string]map[string]any{
		"out-of-whitelist bone": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           map[string]any{"leftFoot": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"ik_results":     goodIK, "head_look_at_result": goodHead,
		},
		"node key forbidden": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           map[string]any{"node:3": map[string]any{"rotation": []float64{0, 0, 0, 1}}},
			"ik_results":     goodIK, "head_look_at_result": goodHead,
		},
		"hips null when position not allowed": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           map[string]any{"hips": nil},
			"ik_results":     goodIK, "head_look_at_result": goodHead,
		},
		"hips position not allowed": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           map[string]any{"hips": map[string]any{"position": []float64{0, 0.1, 0}}},
			"ik_results":     goodIK, "head_look_at_result": goodHead,
		},
		"scene_revision below frozen": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen - 1)),
			"pose":           goodPose, "ik_results": goodIK, "head_look_at_result": goodHead,
		},
		"scene_revision above current": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen + 1)),
			"pose":           goodPose, "ik_results": goodIK, "head_look_at_result": goodHead,
		},
		"missing ik_results": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           goodPose, "head_look_at_result": goodHead,
		},
		"ik_results wrong end": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           goodPose, "head_look_at_result": goodHead,
			"ik_results": []any{map[string]any{
				"end": "leftHand", "target_world_m": []float64{0, 1, 0}, "reached_world_m": []float64{0, 1, 0},
				"residual_m": 0.0, "reached": true,
			}},
		},
		"ik_results reached mismatches residual": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           goodPose, "head_look_at_result": goodHead,
			"ik_results": []any{map[string]any{
				"end": "rightHand", "target_world_m": []float64{0, 1, 0}, "reached_world_m": []float64{0, 1.05, 0},
				"residual_m": 0.05, "reached": true,
			}},
		},
		"missing head_look_at_result": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           goodPose, "ik_results": goodIK,
		},
		"clamped over 64": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           goodPose, "ik_results": goodIK, "head_look_at_result": goodHead,
			"clamped": tooManyClamps,
		},
		"unknown landmark key": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           goodPose, "ik_results": goodIK, "head_look_at_result": goodHead,
			"landmarks": map[string]any{"nose": []float64{0, 1.6, 0.1}},
		},
		"short landmark vec": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           goodPose, "ik_results": goodIK, "head_look_at_result": goodHead,
			"landmarks": map[string]any{"head": []float64{0, 1.6}},
		},
		"null pose": {
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose":           nil, "ik_results": goodIK, "head_look_at_result": goodHead,
		},
	}

	for name, sp := range badPayloads {
		t.Run(name, func(t *testing.T) {
			_, err := completeSolvePoseJob(t, f.a, map[string]any{
				"job_id": job.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded",
				"solve_pose": sp,
			})
			wantErr(t, err, creativeops.ErrValidation)
			active, err := creativescene.ListActive(t.Context(), f.a, doc)
			if err != nil || len(active) != 1 || active[0].State != creativescene.JobClaimed {
				t.Fatalf("after 400 (%s), job should stay claimed: %+v %v", name, active, err)
			}
		})
	}

	// Valid completion with the same claim_token still succeeds (job remained claimed!).
	resp, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": job.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(frozen)),
			"pose": map[string]any{
				"hips":         map[string]any{"rotation": []float64{0, 0, 0, 1}},
				"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0.382683, 0.92388}},
			},
			"ik_results": goodIK, "head_look_at_result": goodHead,
		},
	})
	if err != nil || resp.State != creativescene.JobSucceeded {
		t.Fatalf("valid completion after 400s failed: %+v %v", resp, err)
	}
}

func TestSolvePoseFieldLevelChannelProtection(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)
	heroID := objectID(1)
	addObjects(t, f.a, doc, body(heroID, 1, testFemale))

	// Key ONLY pose.hips.position (NOT pose.hips.rotation).
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(content(heroID)),
		Operations: []any{animate(heroID, sets(keyAt("pose.hips.position", 0, []float64{0, 0.05, 0})))},
	})
	base := int64(readScene(t, f.a, doc).Revision)

	// 1. Enqueue writing hips_position without frame -> refused at enqueue time.
	if _, _, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_ch", ToolCallID: "step-blocked", ObjectID: heroID, BasedOn: base,
		HipsPosition: []float64{0, 0.2, 0},
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("expected enqueue refusal on keyed hips.position, got %v", err)
	}

	// 2. Enqueue & complete writing ONLY hips.rotation without frame -> MUST SUCCEED!
	jobRot, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_ch", ToolCallID: "step-rot-ok", ObjectID: heroID, BasedOn: base,
		Joints: map[string]map[string]float64{"hips": {"yaw": 30}},
	})
	if err != nil || conflict != nil {
		t.Fatalf("hips.rotation should not be blocked by hips.position channel: conflict=%+v err=%v", conflict, err)
	}
	claimRot := claimSolvePose(t, f.a)
	respRot, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobRot.ID, "claim_token": claimRot.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(base)),
			"pose":           map[string]any{"hips": map[string]any{"rotation": []float64{0, 0.258819, 0, 0.965926}}},
		},
	})
	if err != nil || respRot.State != creativescene.JobSucceeded {
		t.Fatalf("hips.rotation completion failed: %+v %v", respRot, err)
	}

	// 3. Completion-time invalid_result via legitimate CreateSolvePoseJobInTx enqueue:
	//    pose.hips.position is ALREADY keyed (while base hips.position is rest/nil),
	//    so BasePose{Mode:"reset"} enqueues legitimately; if the host tries to touch
	//    hips.position via "hips": null, completeSolvePose fails with invalid_result.
	afterRot := readScene(t, f.a, doc)
	jobReset, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_ch", ToolCallID: "step-reset-complete", ObjectID: heroID, BasedOn: int64(afterRot.Revision),
		BasePose: &creativescene.SolvePoseBase{Mode: "reset"},
	})
	if err != nil || conflict != nil {
		t.Fatalf("legitimate reset enqueue failed: conflict=%+v err=%v", conflict, err)
	}
	claimReset := claimSolvePose(t, f.a)
	respReset, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobReset.ID, "claim_token": claimReset.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(afterRot.Revision),
			"pose":           map[string]any{"hips": nil},
		},
	})
	if err != nil || respReset.State != creativescene.JobFailed || respReset.Result.Failure == nil || respReset.Result.Failure.Code != "invalid_result" {
		t.Fatalf("expected invalid_result on keyed hips.position at complete: %+v %v", respReset, err)
	}
	if readScene(t, f.a, doc).Revision != afterRot.Revision {
		t.Fatal("failed keyed-channel completion modified scene revision")
	}

	// 4. Concurrent keyframe insertion during solve MUST keep conflict priority
	//    over invalid_result (object:<hero>:content changed while job was claimed).
	baseHead := int64(readScene(t, f.a, doc).Revision)
	jobHead, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_ch", ToolCallID: "step-head-concurrent-key", ObjectID: heroID, BasedOn: baseHead,
		Joints: map[string]map[string]float64{"head": {"yaw": 20}},
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue head job: conflict=%+v err=%v", conflict, err)
	}
	claimHead := claimSolvePose(t, f.a)
	vCur := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   vCur.expect(content(heroID)),
		Operations: []any{animate(heroID, sets(keyAt("pose.head.rotation", 0, []float64{0, 0.173648, 0, 0.984808})))},
	})
	revAfterKey := readScene(t, f.a, doc).Revision
	respHead, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobHead.ID, "claim_token": claimHead.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(baseHead)),
			"pose":           map[string]any{"head": map[string]any{"rotation": []float64{0, 0.173648, 0, 0.984808}}},
		},
	})
	if err != nil || respHead.State != creativescene.JobFailed || respHead.Result.Failure == nil || respHead.Result.Failure.Code != "conflict" {
		t.Fatalf("expected conflict priority on concurrent keyframe insertion: %+v %v", respHead, err)
	}
	if readScene(t, f.a, doc).Revision != revAfterKey {
		t.Fatal("conflicted head completion modified scene revision")
	}
}

func TestSolvePoseFrameIsolationAndRevertRun(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)
	camID, heroID := objectID(1), objectID(2)
	addObjects(t, f.a, doc, camera(camID, 1), body(heroID, 2, testFemale))

	// Add two shots at frames 0 and 24 so we can assert zero timeline mutation.
	a := shotAgent{t: t, scope: f.a, doc: doc}
	a.mustEdit(nil, nil, addShotAt("开场", 0, camID), addShotAt("回头", 24, camID))
	before := readScene(t, f.a, doc)
	beforeTimelineRev := before.UnitRevs["timeline"]
	beforeFrame0FP, ok := creativescene.Fingerprint(creativescene.EvaluateAt(before.Scene, 0), camID, creativescene.PassLit)
	if !ok {
		t.Fatal("no camera fingerprint")
	}

	const poseRun = "ccrn_pose_frame"
	// Use mirrored fist_right@1 with parts=["left_hand"] to also exercise post-mirror parts whitelist!
	// fist_right@1 has right* finger bones; mirrored -> left* finger bones -> passes parts=["left_hand"].
	job, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID:     doc,
		RunID:          poseRun,
		ToolCallID:     "step-frame24",
		ObjectID:       heroID,
		BasedOn:        int64(before.Revision),
		Frame:          intPtr(24),
		PreserveFrames: []int{0},
		BasePose: &creativescene.SolvePoseBase{
			Mode:      "asset",
			BuiltinID: "fist_right@1",
			Mirror:    true,
			Parts:     []string{"left_hand"},
		},
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue frame24: conflict=%+v err=%v", conflict, err)
	}
	claimed := claimSolvePose(t, f.a)
	rot := []float64{0, 0, -0.5, 0.866025}
	resp, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": job.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(before.Revision),
			"pose": map[string]any{
				"leftIndexProximal": map[string]any{"rotation": rot},
			},
		},
	})
	if err != nil || resp.State != creativescene.JobSucceeded || resp.Result.SolvePose == nil || resp.Result.SolvePose.Frame == nil || *resp.Result.SolvePose.Frame != 24 {
		t.Fatalf("frame24 completion: %+v %v", resp, err)
	}

	after := readScene(t, f.a, doc)
	if after.UnitRevs["timeline"] != beforeTimelineRev {
		t.Fatalf("solve_pose touched timeline unit: %s -> %s", beforeTimelineRev, after.UnitRevs["timeline"])
	}
	// Frame 24 has new pose; frame 0 is anchored at rest and fingerprint is identical.
	eval0 := creativescene.EvaluateAt(after.Scene, 0)
	eval24 := creativescene.EvaluateAt(after.Scene, 24)
	afterFrame0FP, _ := creativescene.Fingerprint(eval0, camID, creativescene.PassLit)
	if afterFrame0FP != beforeFrame0FP {
		t.Fatalf("frame 0 fingerprint drifted: %s -> %s", beforeFrame0FP, afterFrame0FP)
	}
	heroAt := func(s creativescene.Scene) creativescene.Object {
		for _, o := range s.Objects {
			if o.ID == heroID {
				return o
			}
		}
		t.Fatal("hero missing")
		return creativescene.Object{}
	}
	if got := heroAt(eval0).Pose["leftIndexProximal"].Rotation; got != nil {
		t.Fatalf("frame 0 should stay at rest, got %v", got)
	}
	if got := heroAt(eval24).Pose["leftIndexProximal"].Rotation; !reflect.DeepEqual(got, rot) {
		t.Fatalf("frame 24 leftIndexProximal = %v, want %v", got, rot)
	}

	// revert_run rolls back the solve_pose write cleanly.
	reverted, err := agentEdit(t, f.a, creativescene.EditInput{
		DocumentID:       doc,
		RunID:            "ccrn_revert",
		ConversationRuns: []string{poseRun, "ccrn_revert"},
		Operations:       raws(t, op{"op": "revert_run", "run_id": poseRun}),
	})
	if err != nil {
		t.Fatalf("revert_run: %v", err)
	}
	rr, ok := reverted.(creativescene.RevertResult)
	if !ok || rr.WrittenRevision == nil || rr.RestoredCount != 1 {
		t.Fatalf("revert result: %#v", reverted)
	}
	final := readScene(t, f.a, doc)
	if got := final.object(t, heroID); len(got.Pose) != 0 || len(got.Animation) != 0 {
		t.Fatalf("after revert_run hero still posed: pose=%+v anim=%+v", got.Pose, got.Animation)
	}
}

func TestEditSceneLowLevelPoseAndNodeKeysNonRegression(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	robotSk, _ := rigVector(t, "robot_expressive: Body 作 hips，脚挂在控制骨下")
	robotRev := importRiggedModel(t, f, "非人形机器人", robotSk, nil)
	nodeIdx := robotSk.Joints[0].Node
	nodeKey := "node:" + strconv.Itoa(nodeIdx)
	robotID := objectID(1)
	addObjects(t, f.a, doc, instance(robotID, 1, map[string]any{"content_revision_id": robotRev}))
	base := int64(readScene(t, f.a, doc).Revision)

	rot := []float64{0, 0.382683, 0, 0.92388}
	got, err := agentEdit(t, f.a, creativescene.EditInput{
		DocumentID: doc, RunID: "ccrn_lowlevel", BasedOn: base,
		Operations: raws(t, op{"op": "update_objects", "updates": []any{
			op{"object_id": robotID, "pose": map[string]any{nodeKey: map[string]any{"rotation": rot}}},
		}}),
	})
	if err != nil {
		t.Fatalf("edit_scene node pose write: %v", err)
	}
	if _, ok := got.(creativescene.EditResult); !ok {
		t.Fatalf("edit_scene result: %#v", got)
	}
	if stored := readScene(t, f.a, doc).object(t, robotID).Pose[nodeKey].Rotation; !reflect.DeepEqual(stored, rot) {
		t.Fatalf("stored %s = %v, want %v", nodeKey, stored, rot)
	}
	// Clear via null.
	base2 := int64(readScene(t, f.a, doc).Revision)
	if _, err := agentEdit(t, f.a, creativescene.EditInput{
		DocumentID: doc, RunID: "ccrn_lowlevel", BasedOn: base2,
		Operations: raws(t, op{"op": "update_objects", "updates": []any{
			op{"object_id": robotID, "pose": map[string]any{nodeKey: nil}},
		}}),
	}); err != nil {
		t.Fatalf("edit_scene node pose clear: %v", err)
	}
	if stored := readScene(t, f.a, doc).object(t, robotID).Pose; len(stored) != 0 {
		t.Fatalf("cleared pose still has %+v", stored)
	}
}

func TestSolvePosePartsHipsPositionAndBlendZeroResetUnlisted(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)
	heroID := objectID(1)
	addObjects(t, f.a, doc, body(heroID, 1, testFemale))
	base := int64(readScene(t, f.a, doc).Revision)

	personalWithHips := &creativescene.ResolvedPoseAsset{
		Bones: map[string]creativecontent.PoseBone{
			"hips":         {Rotation: []float64{0, 0.258819, 0, 0.965926}, Position: []float64{0, -0.15, 0}},
			"leftUpperArm": {Rotation: []float64{0, 0, 0.382683, 0.92388}},
		},
	}

	// 1. parts=["upper"] allows hips.rotation, FORBIDS hips.position (contracts.md L1652).
	jobUpper, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_parts", ToolCallID: "step-upper", ObjectID: heroID, BasedOn: base,
		BasePose: &creativescene.SolvePoseBase{
			Mode: "asset", ContentRevisionID: "ccrv_hips", Parts: []string{"upper"},
		},
		ResolvedAsset: personalWithHips,
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue upper: conflict=%+v err=%v", conflict, err)
	}
	claimUpper := claimSolvePose(t, f.a)
	_, err = completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobUpper.ID, "claim_token": claimUpper.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(base)),
			"pose":           map[string]any{"hips": map[string]any{"position": []float64{0, -0.15, 0}}},
		},
	})
	wantErr(t, err, creativeops.ErrValidation)

	// Completing with hips.rotation only succeeds.
	respUpper, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobUpper.ID, "claim_token": claimUpper.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(base)),
			"pose":           map[string]any{"hips": map[string]any{"rotation": []float64{0, 0.258819, 0, 0.965926}}},
		},
	})
	if err != nil || respUpper.State != creativescene.JobSucceeded {
		t.Fatalf("upper hips.rotation completion: %+v %v", respUpper, err)
	}

	// 2. blend=0 with reset_unlisted=true allows resetting unlisted bones (e.g. rightFoot),
	// but forbids writing hit asset bones (leftUpperArm).
	base2 := int64(readScene(t, f.a, doc).Revision)
	jobZero, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_parts", ToolCallID: "step-blend0-reset", ObjectID: heroID, BasedOn: base2,
		BasePose: &creativescene.SolvePoseBase{
			Mode: "asset", ContentRevisionID: "ccrv_hips", Blend: floatPtr(0), Parts: []string{"left_arm"}, ResetUnlisted: true,
		},
		ResolvedAsset: personalWithHips,
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue blend0 reset_unlisted: conflict=%+v err=%v", conflict, err)
	}
	claimZero := claimSolvePose(t, f.a)
	_, err = completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobZero.ID, "claim_token": claimZero.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(base2)),
			"pose":           map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0.382683, 0.92388}}},
		},
	})
	wantErr(t, err, creativeops.ErrValidation)

	respZero, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobZero.ID, "claim_token": claimZero.ClaimToken, "outcome": "succeeded",
		"solve_pose": map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(base2)),
			"pose":           map[string]any{"hips": nil},
		},
	})
	if err != nil || respZero.State != creativescene.JobSucceeded {
		t.Fatalf("blend0 reset_unlisted unlisted bone reset: %+v %v", respZero, err)
	}
}

// ---------------------------------------------------------------------------
// P0-2: ABA world-deps race (A -> B -> A while host solves at intermediate rev B)
// ---------------------------------------------------------------------------

func TestSolvePoseABAWorldDepsRace(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)

	swordRev := importAnchoredModel(t, f, "长剑", []creativeglb.Anchor{{ID: "grip", Position: [3]float64{0, 0.12, 0}}})
	heroID, grpID, swordID, lightID := objectID(1), objectID(2), objectID(3), objectID(4)
	grpObj := group(grpID, nil, 2)
	grpObj["name"] = "剑父组"
	swordObj := instance(swordID, 3, map[string]any{"content_revision_id": swordRev})
	swordObj["name"] = "长剑"
	swordObj["parent_id"] = grpID
	swordObj["transform"] = at(-0.3, 0.8, 0.1)
	lightObj := object(lightID, "light", nil, 4)
	lightObj["name"] = "补光灯"
	lightObj["light"] = map[string]any{"type": "point", "color": "#ffffff", "intensity": 50, "cast_shadow": false}

	addObjects(t, f.a, doc, body(heroID, 1, testFemale), grpObj, swordObj, lightObj)

	makeInput := func(step string, base int64) creativescene.SolvePoseInput {
		return creativescene.SolvePoseInput{
			DocumentID: doc,
			RunID:      "ccrn_aba",
			ToolCallID: step,
			ObjectID:   heroID,
			BasedOn:    base,
			IK: []creativescene.IKTargetSpec{{
				End:      "rightHand",
				ObjectID: swordID,
				Anchor:   "grip",
			}},
		}
	}
	solveOutput := func(sceneRev int64) map[string]any {
		return map[string]any{
			"scene_revision": jsonRevision(creativeops.Revision(sceneRev)),
			"pose": map[string]any{
				"rightUpperArm": map[string]any{"rotation": []float64{0, 0, -0.382683, 0.92388}},
				"rightLowerArm": map[string]any{"rotation": []float64{0, 0.382683, 0, 0.92388}},
			},
			"ik_results": []any{map[string]any{
				"end":             "rightHand",
				"target_world_m":  []float64{1.7, 0.92, 0.1},
				"reached_world_m": []float64{1.7, 0.92, 0.1},
				"residual_m":      0.001,
				"reached":         true,
			}},
		}
	}

	// Subcase A: A -> B -> A race.
	// rA: sword parent at A (0,0,0). Job enqueued & claimed.
	// rB: creator moves parent to B (2,0,0). Host solves against rB!
	// rA2: creator moves parent BACK to A (0,0,0).
	// Host submits complete with scene_revision = rB -> MUST CONFLICT (no retry_job_id).
	rA := int64(readScene(t, f.a, doc).Revision)
	jobABA, conflict, err := createSolvePoseJob(t, f.a, makeInput("step-aba", rA))
	if err != nil || conflict != nil {
		t.Fatalf("enqueue ABA: conflict=%+v err=%v", conflict, err)
	}
	claimABA := claimSolvePose(t, f.a)

	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(placement(grpID)),
		Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": grpID, "transform": at(2, 0, 0)}}}},
	})
	rB := int64(readScene(t, f.a, doc).Revision)

	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(placement(grpID)),
		Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": grpID, "transform": at(0, 0, 0)}}}},
	})
	rA2 := readScene(t, f.a, doc).Revision

	respABA, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobABA.ID, "claim_token": claimABA.ClaimToken, "outcome": "succeeded",
		"solve_pose": solveOutput(rB),
	})
	if err != nil || respABA.State != creativescene.JobFailed || respABA.Result.Failure == nil || respABA.Result.Failure.Code != "conflict" {
		t.Fatalf("ABA race solved at rB should conflict: resp=%+v err=%v", respABA, err)
	}
	if respABA.Result.Failure.Bake != nil {
		t.Fatalf("ABA conflict must not carry bake artifacts: %+v", respABA.Result.Failure.Bake)
	}
	if len(respABA.Result.Failure.Conflicts) == 0 || respABA.Result.Failure.Conflicts[0].Unit != placement(grpID) {
		t.Fatalf("ABA conflict should name parent group %s: %+v", placement(grpID), respABA.Result.Failure.Conflicts)
	}
	if readScene(t, f.a, doc).Revision != rA2 {
		t.Fatal("ABA conflict unexpectedly advanced scene revision")
	}
	var wc creativescene.WriteConflict
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		wc, err = creativescene.JobConflictInTx(t.Context(), tx, jobABA, *respABA.Result.Failure, rA)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if wc.Status != "conflict" || wc.RetryJobID != "" || wc.Revision != int64(rA2) {
		t.Fatalf("ABA JobConflictInTx = %+v", wc)
	}

	// Subcase B: unrelated light edits at intermediate rMid and current rCur;
	// host solves at rMid (frozen < rMid < rCur) -> world_deps unchanged -> MUST SUCCEED.
	r0 := int64(readScene(t, f.a, doc).Revision)
	jobLight, conflict, err := createSolvePoseJob(t, f.a, makeInput("step-mid-light", r0))
	if err != nil || conflict != nil {
		t.Fatalf("enqueue mid-light: conflict=%+v err=%v", conflict, err)
	}
	claimLight := claimSolvePose(t, f.a)

	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(content(lightID)),
		Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": lightID, "light": op{"intensity": 80}}}}},
	})
	rMid := int64(readScene(t, f.a, doc).Revision)

	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(content(lightID)),
		Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": lightID, "light": op{"intensity": 120}}}}},
	})

	respLight, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobLight.ID, "claim_token": claimLight.ClaimToken, "outcome": "succeeded",
		"solve_pose": solveOutput(rMid),
	})
	if err != nil || respLight.State != creativescene.JobSucceeded || respLight.Result.SolvePose == nil || respLight.Result.SolvePose.WrittenRevision == nil {
		t.Fatalf("unrelated light edit at intermediate rMid should succeed: resp=%+v err=%v", respLight, err)
	}
}

// ---------------------------------------------------------------------------
// P1-6: Concurrent target deletion / anchor removal -> structured conflict
// (both at enqueue and on complete solve_error upgrade)
// ---------------------------------------------------------------------------

func TestSolvePoseConcurrentDeletionAndSolveErrorUpgrade(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	creativescene.SetJobWaiterForTest(t, &fakeWaiter{})
	doc := createScene(t, f.a)

	swordWithAnchor := importAnchoredModel(t, f, "带挂点长剑", []creativeglb.Anchor{{ID: "grip", Position: [3]float64{0, 0.12, 0}}})
	swordNoAnchor := importAnchoredModel(t, f, "无挂点长剑", nil)

	heroID := objectID(1)
	swordDelEnqueue := objectID(2)
	swordSwapEnqueue := objectID(3)
	swordDelComplete := objectID(4)
	swordSwapComplete := objectID(5)
	swordStable := objectID(6)

	mkSword := func(id string, order int, name string) map[string]any {
		o := instance(id, order, map[string]any{"content_revision_id": swordWithAnchor})
		o["name"] = name
		return o
	}
	addObjects(t, f.a, doc,
		body(heroID, 1, testFemale),
		mkSword(swordDelEnqueue, 2, "待删长剑A"),
		mkSword(swordSwapEnqueue, 3, "待换长剑B"),
		mkSword(swordDelComplete, 4, "求解时删长剑C"),
		mkSword(swordSwapComplete, 5, "求解时换长剑D"),
		mkSword(swordStable, 6, "稳定长剑E"),
	)

	// 1. Enqueue-time concurrent target deletion -> structured WriteConflict (not validation error).
	baseDel := int64(readScene(t, f.a, doc).Revision)
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("objects", placement(swordDelEnqueue), content(swordDelEnqueue)),
		Operations: []any{op{"op": "remove_objects", "object_ids": []string{swordDelEnqueue}}},
	})
	revAfterDel := int64(readScene(t, f.a, doc).Revision)

	jobDel, conflictDel, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_p16", ToolCallID: "step-del-enq", ObjectID: heroID, BasedOn: baseDel,
		IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: swordDelEnqueue, Anchor: "grip"}},
	})
	if err != nil || jobDel.ID != "" || conflictDel == nil || conflictDel.Status != "conflict" || conflictDel.RetryJobID != "" || conflictDel.Revision != revAfterDel {
		t.Fatalf("enqueue concurrent target deletion should conflict: job=%+v conflict=%+v err=%v", jobDel, conflictDel, err)
	}
	if len(conflictDel.Conflicts) == 0 || conflictDel.Conflicts[0].ObjectID != swordDelEnqueue || len(conflictDel.ChangesSince.Lines) == 0 {
		t.Fatalf("enqueue deletion conflict details: %+v", conflictDel)
	}

	// Contrast: a target that NEVER existed in baseDel still returns validation error.
	if _, cNever, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_p16", ToolCallID: "step-never-obj", ObjectID: heroID, BasedOn: baseDel,
		IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: objectID(99), Anchor: "grip"}},
	}); cNever != nil || !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("never-existed target should return validation error: conflict=%+v err=%v", cNever, err)
	}

	// 2. Enqueue-time concurrent anchor removal (model swap) -> structured WriteConflict.
	baseSwap := int64(readScene(t, f.a, doc).Revision)
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(content(swordSwapEnqueue)),
		Operations: []any{swapModel(swordSwapEnqueue, map[string]any{"content_revision_id": swordNoAnchor})},
	})
	revAfterSwap := int64(readScene(t, f.a, doc).Revision)

	jobSwap, conflictSwap, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_p16", ToolCallID: "step-swap-enq", ObjectID: heroID, BasedOn: baseSwap,
		IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: swordSwapEnqueue, Anchor: "grip"}},
	})
	if err != nil || jobSwap.ID != "" || conflictSwap == nil || conflictSwap.Status != "conflict" || conflictSwap.RetryJobID != "" || conflictSwap.Revision != revAfterSwap {
		t.Fatalf("enqueue concurrent anchor removal should conflict: job=%+v conflict=%+v err=%v", jobSwap, conflictSwap, err)
	}
	if len(conflictSwap.Conflicts) == 0 || conflictSwap.Conflicts[0].ObjectID != swordSwapEnqueue || conflictSwap.Conflicts[0].Part != "内容" {
		t.Fatalf("enqueue anchor removal conflict details: %+v", conflictSwap)
	}

	// Contrast: an anchor ("pommel") that NEVER existed in baseSwap still returns validation error.
	if _, cNeverAnchor, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_p16", ToolCallID: "step-never-anchor", ObjectID: heroID, BasedOn: baseSwap,
		IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: swordSwapEnqueue, Anchor: "pommel"}},
	}); cNeverAnchor != nil || !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("never-existed anchor should return validation error: conflict=%+v err=%v", cNeverAnchor, err)
	}

	// 3. Complete-time solve_error upgraded to conflict when target was deleted after enqueue.
	baseCompDel := int64(readScene(t, f.a, doc).Revision)
	jobCompDel, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_p16", ToolCallID: "step-comp-del", ObjectID: heroID, BasedOn: baseCompDel,
		IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: swordDelComplete, Anchor: "grip"}},
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue comp-del: conflict=%+v err=%v", conflict, err)
	}
	claimCompDel := claimSolvePose(t, f.a)
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("objects", placement(swordDelComplete), content(swordDelComplete)),
		Operations: []any{op{"op": "remove_objects", "object_ids": []string{swordDelComplete}}},
	})
	respCompDel, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobCompDel.ID, "claim_token": claimCompDel.ClaimToken, "outcome": "failed",
		"error": map[string]any{"code": "solve_error", "message": "target object missing from snapshot"},
	})
	if err != nil || respCompDel.State != creativescene.JobFailed || respCompDel.Result.Failure == nil || respCompDel.Result.Failure.Code != "conflict" {
		t.Fatalf("solve_error after concurrent target deletion should upgrade to conflict: %+v %v", respCompDel, err)
	}
	if len(respCompDel.Result.Failure.Conflicts) == 0 || respCompDel.Result.Failure.Conflicts[0].Unit != placement(swordDelComplete) {
		t.Fatalf("upgraded conflict units: %+v", respCompDel.Result.Failure.Conflicts)
	}
	var wcDel creativescene.WriteConflict
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		wcDel, err = creativescene.JobConflictInTx(t.Context(), tx, jobCompDel, *respCompDel.Result.Failure, baseCompDel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if wcDel.Status != "conflict" || wcDel.RetryJobID != "" || len(wcDel.Conflicts) == 0 || wcDel.Conflicts[0].ObjectID != swordDelComplete {
		t.Fatalf("upgraded JobConflictInTx = %+v", wcDel)
	}

	// 4. Complete-time solve_error upgraded to conflict when target anchor was removed after enqueue.
	baseCompSwap := int64(readScene(t, f.a, doc).Revision)
	jobCompSwap, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_p16", ToolCallID: "step-comp-swap", ObjectID: heroID, BasedOn: baseCompSwap,
		IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: swordSwapComplete, Anchor: "grip"}},
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue comp-swap: conflict=%+v err=%v", conflict, err)
	}
	claimCompSwap := claimSolvePose(t, f.a)
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect(content(swordSwapComplete)),
		Operations: []any{swapModel(swordSwapComplete, map[string]any{"content_revision_id": swordNoAnchor})},
	})
	respCompSwap, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobCompSwap.ID, "claim_token": claimCompSwap.ClaimToken, "outcome": "failed",
		"error": map[string]any{"code": "solve_error", "message": "anchor grip not found"},
	})
	if err != nil || respCompSwap.State != creativescene.JobFailed || respCompSwap.Result.Failure == nil || respCompSwap.Result.Failure.Code != "conflict" {
		t.Fatalf("solve_error after concurrent anchor removal should upgrade to conflict: %+v %v", respCompSwap, err)
	}
	if len(respCompSwap.Result.Failure.Conflicts) == 0 || respCompSwap.Result.Failure.Conflicts[0].Unit != content(swordSwapComplete) {
		t.Fatalf("upgraded anchor-removal conflict units: %+v", respCompSwap.Result.Failure.Conflicts)
	}

	// 5. Genuine solve_error with NO scene drift stays solve_error.
	baseStable := int64(readScene(t, f.a, doc).Revision)
	jobStable, conflict, err := createSolvePoseJob(t, f.a, creativescene.SolvePoseInput{
		DocumentID: doc, RunID: "ccrn_p16", ToolCallID: "step-stable-err", ObjectID: heroID, BasedOn: baseStable,
		IK: []creativescene.IKTargetSpec{{End: "rightHand", ObjectID: swordStable, Anchor: "grip"}},
	})
	if err != nil || conflict != nil {
		t.Fatalf("enqueue stable: conflict=%+v err=%v", conflict, err)
	}
	claimStable := claimSolvePose(t, f.a)
	respStable, err := completeSolvePoseJob(t, f.a, map[string]any{
		"job_id": jobStable.ID, "claim_token": claimStable.ClaimToken, "outcome": "failed",
		"error": map[string]any{"code": "solve_error", "message": "degenerate skeleton"},
	})
	if err != nil || respStable.State != creativescene.JobFailed || respStable.Result.Failure == nil || respStable.Result.Failure.Code != "solve_error" {
		t.Fatalf("genuine solve_error without drift should remain solve_error: %+v %v", respStable, err)
	}
}
