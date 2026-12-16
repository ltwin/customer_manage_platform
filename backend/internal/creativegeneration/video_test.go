package creativegeneration_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativegraph"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs/versionedfstest"
)

type videoEnv struct {
	db      *sql.DB
	st      *store.Store
	scope   store.AccountScope
	gateway *gw.Service
	media   *creativemedia.Service
	fs      versionedfs.Adapter
	mp4     []byte
	png     []byte
	webp    []byte
	mp3     []byte
}

func setupVideoEnv(t *testing.T) *videoEnv {
	t.Helper()
	cfg := creativemedia.DefaultConfig()
	verifier := creativemedia.NewVerifier(cfg)
	if !slices.ContainsFunc(verifier.Formats(), func(f creativemedia.Format) bool { return f.Mime == "video/mp4" }) {
		t.Skip("ffprobe unavailable in test environment")
	}
	url := storetest.NewURL(t)
	db, err := sql.Open("pgx", url)
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	_, err = db.Exec(`INSERT INTO accounts(id,password_hash,status) VALUES('vid','test','active')`)
	must(t, err)
	st, err := store.Open(t.Context(), url)
	must(t, err)
	t.Cleanup(st.Close)
	must(t, st.MigrateCreativeJobs(t.Context()))
	scope := st.ScopeFor(auth.AccountContext{AccountID: "vid"})
	cat, err := gw.DefaultCatalog(func(string) (string, bool) { return "", false })
	must(t, err)
	gateway, err := gw.New(gw.Config{Catalog: cat, DefaultBudget: gw.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 1_000_000}})
	must(t, err)
	fs := versionedfstest.NewMemory("local")
	media, err := creativemedia.NewService(cfg, fs, verifier, bytes.Repeat([]byte{4}, 32), "/media")
	must(t, err)

	mp4, err := os.ReadFile("../creativemedia/testdata/sample.mp4")
	must(t, err)
	png, err := os.ReadFile("../creativemedia/testdata/sample.png")
	must(t, err)
	webp, err := os.ReadFile("../creativemedia/testdata/sample.webp")
	must(t, err)
	mp3, err := os.ReadFile("../creativemedia/testdata/sample.mp3")
	must(t, err)
	return &videoEnv{db: db, st: st, scope: scope, gateway: gateway, media: media, fs: fs, mp4: mp4, png: png, webp: webp, mp3: mp3}
}

func (e *videoEnv) storeMediaRevision(t *testing.T, kind, mime string, data []byte) creativecontent.Revision {
	t.Helper()
	ctx := t.Context()
	verified, stagedPath, err := creativemedia.NewVerifier(creativemedia.DefaultConfig()).Verify(ctx, bytes.NewReader(data), kind, mime, int64(len(data)+1024))
	must(t, err)
	if stagedPath != "" {
		defer func() { _ = os.Remove(stagedPath) }()
	}
	key := "vid-test/" + uuid.NewString()
	objVersion, err := e.fs.PublishVerified(ctx, key, bytes.NewReader(data), int64(len(data)), mime)
	must(t, err)
	blobID := "ccbl_" + uuid.NewString()
	var rev creativecontent.Revision
	must(t, e.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.Insert(ctx, "creative_blobs",
			[]string{"id", "storage_driver", "object_key", "object_version", "sha256", "byte_size", "mime", "width", "height", "duration_ms", "state", "verified_at"},
			blobID, "local", key, objVersion, verified.SHA256, verified.Size, verified.Mime, verified.Width, verified.Height, verified.DurationMs, "ready", time.Now().UTC(),
		); err != nil {
			return err
		}
		var err error
		rev, err = creativecontent.WriteMediaAndRetain(ctx, tx, creativecontent.Draft{Kind: kind}, []creativecontent.ObjectBinding{{Role: "original", BlobID: blobID}}, func(r creativecontent.Revision) error {
			_, err := creativelibrary.SaveRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: kind + "-ref"})
			return err
		})
		return err
	}))
	return rev
}

func (e *videoEnv) advanceVideo(t *testing.T, svc *creativegeneration.Service, target creativecanvas.ExecutionTarget) {
	t.Helper()
	_, err := e.db.Exec(`UPDATE creative_generation_bindings SET next_step_at=clock_timestamp()-interval '1 second';
		UPDATE llm_generation_requests SET next_advance_at=clock_timestamp()-interval '1 second' WHERE next_advance_at IS NOT NULL;
		UPDATE llm_generation_routes SET next_advance_at=clock_timestamp()-interval '1 second' WHERE next_advance_at IS NOT NULL`)
	must(t, err)
	err = svc.Work(t.Context(), e.scope, jobs.Request{Kind: "canvas.generation_handoff", Payload: creativegraph.Canonical(target)})
	var deferred *jobs.DeferredError
	if err != nil && !errors.As(err, &deferred) {
		t.Fatal(err)
	}
}

func runVideoToDone(t *testing.T, e *videoEnv, svc *creativegeneration.Service, target creativecanvas.ExecutionTarget) creativecanvas.NodeExecution {
	t.Helper()
	for range 12 {
		e.advanceVideo(t, svc, target)
		exec, err := creativecanvas.GetNodeExecution(t.Context(), e.scope, target)
		must(t, err)
		if (exec.State == "succeeded" && exec.ApplyState != "pending") || exec.State == "failed" || exec.State == "cancelled" {
			return exec
		}
	}
	exec, _ := creativecanvas.GetNodeExecution(t.Context(), e.scope, target)
	t.Fatalf("video execution did not settle: %+v", exec)
	return exec
}

func TestVideoGenerationDualModeAndFramesFlow(t *testing.T) {
	e := setupVideoEnv(t)

	var mu sync.Mutex
	var submittedPaths []string
	var submittedBodies []map[string]any
	var uploadSeq atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/openapi/v2/media/upload/binary":
			f, hdr, err := r.FormFile("file")
			if err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			_, _ = io.ReadAll(f)
			_ = f.Close()
			seq := uploadSeq.Add(1)
			typ := "image"
			switch {
			case strings.HasSuffix(hdr.Filename, ".mp4"):
				typ = "video"
			case strings.HasSuffix(hdr.Filename, ".mp3"), strings.HasSuffix(hdr.Filename, ".wav"):
				typ = "audio"
			}
			_, _ = io.WriteString(w, `{"code":0,"data":{"type":"`+typ+`","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/ref-`+string(rune('0'+seq))+`"}}`)
		case "/openapi/v2/minimax/hailuo-h3/text-to-video",
			"/openapi/v2/minimax/hailuo-h3/multimodal-to-video",
			"/openapi/v2/minimax/hailuo-h3/image-to-video":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			submittedPaths = append(submittedPaths, r.URL.Path)
			submittedBodies = append(submittedBodies, body)
			id := "vid-" + uuid.NewString()
			mu.Unlock()
			_, _ = io.WriteString(w, `{"taskId":"`+id+`","status":"QUEUED"}`)
		case "/openapi/v2/query":
			var req map[string]string
			_ = json.NewDecoder(r.Body).Decode(&req)
			_, _ = io.WriteString(w, `{"taskId":"`+req["taskId"]+`","status":"SUCCESS","results":[{"url":"https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/output/video.mp4","outputType":"mp4"}]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	policies, err := gw.RunningHubVideoPolicies("USD")
	must(t, err)
	adapter, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "rh-key", true })
	must(t, err)
	cfg := creativegeneration.Config{
		Gateway:       e.gateway,
		Media:         e.media,
		ProtectionKey: bytes.Repeat([]byte{9}, 32),
		Fetchers:      map[string]creativemedia.GenerationFetcher{},
		References: func(s store.AccountScope) gw.GenerationReferenceOpener {
			return e.media.GenerationReferenceOpenerFor(s)
		},
	}
	for _, p := range policies {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: adapter})
		cfg.Fetchers[p.Definition.DeploymentID] = &fetcher{data: e.mp4}
	}
	svc, err := creativegeneration.New(cfg)
	must(t, err)
	q, err := e.st.NewJobRuntime(svc.Handlers(), nil)
	must(t, err)
	svc.SetRuntime(q)
	product, err := creativegeneration.NewProduct(svc, creativegeneration.VideoRegistrations(svc, policies))
	must(t, err)

	r, err := creativecanvas.CreateProject(t.Context(), e.scope, cmd(creativecanvas.CreateProjectInput{Name: "视频生成"}))
	must(t, err)
	var proj creativecanvas.ProjectResult
	must(t, json.Unmarshal(r.Outcome.Response, &proj))

	vidNode := "cwnode_" + uuid.NewString()
	imgNode := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID:                 proj.CanvasID,
		ExpectedTopologyRevision: 1,
		ReadSet:                  []creativecanvas.ObjectRead{},
		Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: vidNode, TypeKey: "core.video"},
			{Type: "add_node", NodeID: imgNode, TypeKey: "core.image", X: 400},
		},
	}))
	must(t, err)

	submitDraft := func(nodeID, modelKey, prompt string, params string) (creativeops.Receipt, error) {
		canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
		must(t, err)
		var target creativecanvas.Node
		for _, n := range canvas.Nodes {
			if n.ID == nodeID {
				target = n
			}
		}
		var expRev *creativeops.Revision
		if target.Prompt != nil {
			expRev = &target.Prompt.Revision
		}
		_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
			CanvasID: proj.CanvasID, NodeID: nodeID, ExpectedRevision: expRev, ExpectedTopologyRevision: canvas.TopologyRevision,
			ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
			Text: prompt, ModelKey: modelKey, Parameters: json.RawMessage(params),
		}))
		must(t, err)
		canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
		must(t, err)
		for _, n := range canvas.Nodes {
			if n.ID == nodeID {
				target = n
			}
		}
		in := creativecanvas.RequestExecutionInput{
			CanvasID: proj.CanvasID, NodeID: nodeID, ExpectedDataRevision: target.DataRevision,
			DraftRevision: target.Prompt.Revision, ActionKey: creativecanvas.GenerationAction,
			ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: gw.RunningHubMiniMaxH3PolicyVersion,
		}
		c := cmd(nil)
		c.Payload = creativegraph.Canonical(in)
		return product.Request(t.Context(), e.scope, c)
	}

	// 1. 跨模态拒绝：core.image 节点提交视频模型（画布按节点类型不匹配返回 ErrVersionConflict / 409 creative_revision_conflict）。
	if _, err := submitDraft(imgNode, "minimax-h3", "海浪拍岸", `{}`); !errors.Is(err, creativecanvas.ErrVersionConflict) && !errors.Is(err, creativeops.ErrValidation) && !errors.Is(err, gw.ErrConflict) {
		t.Fatalf("video model on core.image should fail precheck, got %v", err)
	}

	// 2. 文生视频拒绝 adaptive 比例。
	if _, err := submitDraft(vidNode, "minimax-h3", "海浪拍岸", `{"aspect_ratio":"adaptive"}`); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("text_to_video adaptive must be rejected, got %v", err)
	}

	// 3. 首尾帧无图预检拒绝；助手 DraftParameters 拒绝在 frames 下传 aspect_ratio。
	if _, err := submitDraft(vidNode, "minimax-h3", "过渡", `{"generation_mode":"frames"}`); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("frames without image must be rejected, got %v", err)
	}
	if _, err := product.DraftParameters("minimax-h3", "core.video", map[string]any{"generation_mode": "frames", "aspect_ratio": "16:9"}); err == nil {
		t.Fatal("DraftParameters must reject aspect_ratio in frames mode")
	}
	if raw, err := product.DraftParameters("minimax-h3", "core.video", map[string]any{"generation_mode": "frames", "resolution": "768P", "duration": "6"}); err != nil || !strings.Contains(string(raw), `"generation_mode":"frames"`) {
		t.Fatalf("DraftParameters valid frames params failed: raw=%s err=%v", raw, err)
	}

	// 4. 文生视频成功入库并采用。
	receipt, err := submitDraft(vidNode, "minimax-h3", "清晨海风吹过帆船", `{"aspect_ratio":"16:9","resolution":"768P","duration":"5"}`)
	must(t, err)
	var exec creativecanvas.NodeExecution
	must(t, json.Unmarshal(receipt.Outcome.Response, &exec))
	done := runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec.ID})
	if done.State != "succeeded" || done.ApplyState != "applied" {
		t.Fatalf("text-to-video execution: %+v", done)
	}
	versions, err := creativecanvas.ListNodeVersions(t.Context(), e.scope, proj.CanvasID, vidNode)
	must(t, err)
	if len(versions.Items) != 1 || versions.Items[0].ContentRevisionID == "" {
		t.Fatalf("expected 1 video version, got %+v", versions.Items)
	}
	afterCanvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	for _, n := range afterCanvas.Nodes {
		if n.ID == vidNode && (n.Content == nil || n.Content.Kind != "video") {
			t.Fatalf("expected video node content adopted, got %+v", n.Content)
		}
	}

	// 固定主版本后再次生成仍为 applied，助手须区分登记成功和当前显示。
	checkDisplay := func(executionID string, want bool) {
		t.Helper()
		must(t, e.scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			result, settled, err := product.AgentGenerationInTx(t.Context(), tx, proj.CanvasID, vidNode, executionID)
			if err != nil {
				return err
			}
			if !settled || result.ApplyState != "applied" || result.CurrentlyDisplayed != want || len(result.ContentRevisionIDs) != 1 {
				t.Errorf("want displayed=%t, got %+v", want, result)
			}
			return nil
		}))
	}
	checkDisplay(exec.ID, true)
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID: proj.CanvasID, ExpectedTopologyRevision: afterCanvas.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(afterCanvas),
		Actions: []creativecanvas.Action{{Type: "select_version", NodeID: vidNode, VersionID: versions.Items[0].ID}},
	}))
	must(t, err)
	pinned, err := submitDraft(vidNode, "minimax-h3", "保留固定版本", `{}`)
	must(t, err)
	var pinnedExec creativecanvas.NodeExecution
	must(t, json.Unmarshal(pinned.Outcome.Response, &pinnedExec))
	runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: pinnedExec.ID})
	checkDisplay(pinnedExec.ID, false)
	checkDisplay(exec.ID, true)

	// 5. 连接 WebP 图片 + MP4 视频 + MP3 音频，多模态 adaptive 成功；并在新视频节点测双帧首尾帧。
	webpRev := e.storeMediaRevision(t, "image", "image/webp", e.webp)
	pngRev := e.storeMediaRevision(t, "image", "image/png", e.png)
	mp4Rev := e.storeMediaRevision(t, "video", "video/mp4", e.mp4)
	mp3Rev := e.storeMediaRevision(t, "audio", "audio/mpeg", e.mp3)

	mmNode := "cwnode_" + uuid.NewString()
	refImg1 := "cwnode_" + uuid.NewString()
	refVid1 := "cwnode_" + uuid.NewString()
	refAud1 := "cwnode_" + uuid.NewString()
	framesNode := "cwnode_" + uuid.NewString()
	refImg2 := "cwnode_" + uuid.NewString()
	canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID: proj.CanvasID, ExpectedTopologyRevision: canvas.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(canvas),
		Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: mmNode, TypeKey: "core.video", X: 200, Y: 300},
			{Type: "add_node", NodeID: refImg1, TypeKey: "core.image", ContentRevisionID: webpRev.ID, X: 0, Y: 300},
			{Type: "add_node", NodeID: refVid1, TypeKey: "core.video", ContentRevisionID: mp4Rev.ID, X: 0, Y: 500},
			{Type: "add_node", NodeID: refAud1, TypeKey: "core.audio", ContentRevisionID: mp3Rev.ID, X: 0, Y: 700},
			{Type: "connect_reference", SourceNodeID: refImg1, TargetNodeID: mmNode, SourcePort: "output", TargetPort: "reference", Role: "reference"},
			{Type: "connect_reference", SourceNodeID: refVid1, TargetNodeID: mmNode, SourcePort: "output", TargetPort: "reference", Role: "reference"},
			{Type: "connect_reference", SourceNodeID: refAud1, TargetNodeID: mmNode, SourcePort: "output", TargetPort: "reference", Role: "reference"},
			{Type: "add_node", NodeID: framesNode, TypeKey: "core.video", X: 600, Y: 300},
			{Type: "add_node", NodeID: refImg2, TypeKey: "core.image", ContentRevisionID: pngRev.ID, X: 400, Y: 500},
			{Type: "connect_reference", SourceNodeID: refImg1, TargetNodeID: framesNode, SourcePort: "output", TargetPort: "reference", Role: "reference"},
			{Type: "connect_reference", SourceNodeID: refImg2, TargetNodeID: framesNode, SourcePort: "output", TargetPort: "reference", Role: "reference"},
		},
	}))
	must(t, err)

	// 多模态提交
	receipt, err = submitDraft(mmNode, "minimax-h3", "按 @["+refImg1+"] 色彩与 @["+refVid1+"] 运镜配 @["+refAud1+"]", `{"aspect_ratio":"adaptive","resolution":"2K","duration":"6"}`)
	must(t, err)
	must(t, json.Unmarshal(receipt.Outcome.Response, &exec))
	done = runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec.ID})
	if done.State != "succeeded" || done.ApplyState != "applied" {
		t.Fatalf("multimodal execution: %+v", done)
	}

	// 首尾帧拒绝 aspect_ratio，正常参数通过
	if _, err := submitDraft(framesNode, "minimax-h3", "首尾帧过渡", `{"generation_mode":"frames","aspect_ratio":"16:9"}`); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("frames with aspect_ratio must be rejected, got %v", err)
	}
	receipt, err = submitDraft(framesNode, "minimax-h3", "从 @["+refImg1+"] 过渡到 @["+refImg2+"]", `{"generation_mode":"frames","resolution":"768P","duration":"5"}`)
	must(t, err)
	must(t, json.Unmarshal(receipt.Outcome.Response, &exec))
	done = runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec.ID})
	if done.State != "succeeded" || done.ApplyState != "applied" {
		t.Fatalf("frames execution: %+v", done)
	}

	mu.Lock()
	defer mu.Unlock()
	if !slices.Equal(submittedPaths, []string{
		"/openapi/v2/minimax/hailuo-h3/text-to-video",
		"/openapi/v2/minimax/hailuo-h3/text-to-video",
		"/openapi/v2/minimax/hailuo-h3/multimodal-to-video",
		"/openapi/v2/minimax/hailuo-h3/image-to-video",
	}) {
		t.Fatalf("unexpected submitted paths: %v", submittedPaths)
	}
	if submittedBodies[2]["ratio"] != "adaptive" || !strings.Contains(submittedBodies[2]["prompt"].(string), "对应参考图 1") {
		t.Fatalf("multimodal wire payload mismatch: %+v", submittedBodies[2])
	}
	if submittedBodies[3]["ratio"] != nil || submittedBodies[3]["firstFrameUrl"] == nil || submittedBodies[3]["lastFrameUrl"] == nil || !strings.Contains(submittedBodies[3]["prompt"].(string), "对应首帧图") {
		t.Fatalf("frames wire payload mismatch: %+v", submittedBodies[3])
	}
}

type stubVideoAdapter struct {
	submitCalls atomic.Int32
	onSubmit    func(call gw.GenerationCall, n int32) (gw.GenerationEvent, error)
}

func (a *stubVideoAdapter) Submit(_ context.Context, call gw.GenerationCall) (gw.GenerationEvent, error) {
	return a.onSubmit(call, a.submitCalls.Add(1))
}

func (a *stubVideoAdapter) Observe(_ context.Context, call gw.GenerationCall) (gw.GenerationEvent, error) {
	return gw.GenerationEvent{EventKey: "failed", Observation: gw.GenerationObservation{State: gw.GenerationFailed, TaskID: call.TaskID, ErrorCode: "server_error"}}, nil
}

func (a *stubVideoAdapter) Cancel(ctx context.Context, call gw.GenerationCall) (gw.GenerationEvent, error) {
	return a.Observe(ctx, call)
}

func (a *stubVideoAdapter) ProvidesUsageEvidence() bool { return false }

func makeCustomVideoPolicy(t *testing.T, deploymentID, currency, defaultRes string, extraDefault bool) gw.GenerationPolicy {
	t.Helper()
	props := map[string]any{
		"aspect_ratio": map[string]any{"type": "string", "enum": []string{"16:9", "9:16"}},
		"resolution":   map[string]any{"type": "string", "enum": []string{"768P", "2K"}},
		"duration":     map[string]any{"type": "string", "enum": []string{"5", "6"}},
	}
	params := map[string]gw.GenerationFactType{
		"aspect_ratio": {Type: "string"},
		"resolution":   {Type: "string"},
		"duration":     {Type: "string"},
	}
	defaults := map[string]json.RawMessage{
		"aspect_ratio": json.RawMessage(`"16:9"`),
		"resolution":   json.RawMessage(`"` + defaultRes + `"`),
		"duration":     json.RawMessage(`"5"`),
	}
	if extraDefault {
		props["seed"] = map[string]any{"type": "string", "enum": []string{"fixed"}}
		params["seed"] = gw.GenerationFactType{Type: "string"}
		defaults["seed"] = json.RawMessage(`"fixed"`)
	}
	schema, err := json.Marshal(map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"required":             []string{"prompt", "parameters"},
		"properties": map[string]any{
			"prompt":     map[string]any{"type": "string", "minLength": 1, "maxLength": 16000},
			"parameters": map[string]any{"type": "object", "additionalProperties": false, "properties": props},
			"references": map[string]any{"type": "array", "maxItems": 50, "items": map[string]any{
				"type": "object", "additionalProperties": false,
				"required": []string{"role", "revision_id", "digest", "kind", "mime", "byte_size"},
				"properties": map[string]any{
					"role":        map[string]any{"type": "string", "enum": []string{"reference"}},
					"kind":        map[string]any{"type": "string", "enum": []string{"text"}},
					"revision_id": map[string]any{"type": "string"}, "digest": map[string]any{"type": "string"},
					"mime": map[string]any{"type": "string"}, "byte_size": map[string]any{"type": "integer"},
				},
			}},
		},
	})
	must(t, err)
	def := gw.GenerationPolicyDefinition{
		EngineVersion:  gw.GenerationPolicyEngineVersion,
		Version:        "custom-video-v1",
		Profile:        gw.GenerationProfileDefinition{ModelKey: "minimax-h3", ModelRevision: "1", Version: "1"},
		DeploymentID:   deploymentID,
		AdapterVersion: "stub-video-1",
		Currency:       currency,
		Billing:        gw.GenerationBillingDisabled,
		Modes: []gw.GenerationPolicyMode{{
			Definition: gw.GenerationModeDefinition{Key: "text_to_video", Version: "1", Kind: gw.GenerationVideo, InputSchema: schema},
			Parameters: params,
			Defaults:   defaults,
			Pricing:    []gw.GenerationPriceComponent{},
			Output:     gw.GenerationOutputPolicy{Kind: gw.GenerationVideo, MinOutputs: 1, MaxOutputs: 1, MIMEs: []string{"video/mp4"}, MaxBytes: 250 << 20},
		}},
	}
	target := gw.GenerationPolicyTarget{
		ModelKey: "minimax-h3", ModelRevision: "1", DeploymentID: deploymentID,
		AdapterVersion: "stub-video-1", Modes: []string{"text_to_video"}, Billing: gw.GenerationBillingDisabled,
	}
	raw, err := json.Marshal(def)
	must(t, err)
	compiled, err := gw.CompileGenerationPolicy(raw, target)
	must(t, err)
	return gw.GenerationPolicy{Definition: compiled.Definition(), Target: target, Policy: compiled}
}

func TestVideoMultiSupplierPriorityFailoverAndRouteConsistency(t *testing.T) {
	e := setupVideoEnv(t)

	// 主候选：默认 768P；兼容备选：默认 2K；不兼容备选1：不同币种 EUR；不兼容备选2：多出额外默认键 seed。
	primary := makeCustomVideoPolicy(t, "video-primary", "USD", "768P", false)
	backup := makeCustomVideoPolicy(t, "video-backup", "USD", "2K", false)
	badCurrency := makeCustomVideoPolicy(t, "video-eur", "EUR", "2K", false)
	badExtraDefault := makeCustomVideoPolicy(t, "video-extra", "USD", "2K", true)

	primaryAdapter := &stubVideoAdapter{
		onSubmit: func(_ gw.GenerationCall, n int32) (gw.GenerationEvent, error) {
			// 已知任务在 Observe 返回 server_error，耗尽每候选最多 2 次提交（含首次）后切往备选。
			return gw.GenerationEvent{EventKey: "accepted", Observation: gw.GenerationObservation{State: gw.GenerationRunning, TaskID: "prim-task-" + string(rune('0'+n))}}, nil
		},
	}
	var backupGotRes string
	backupAdapter := &stubVideoAdapter{
		onSubmit: func(call gw.GenerationCall, n int32) (gw.GenerationEvent, error) {
			var p map[string]string
			_ = json.Unmarshal(call.Prepared.Generation().Snapshot().Request.Input.Parameters, &p)
			backupGotRes = p["resolution"]
			return gw.GenerationEvent{
				EventKey:         "completed",
				RefreshableMedia: true,
				Observation: gw.GenerationObservation{
					State:  gw.GenerationCompleted,
					TaskID: "backup-task-" + string(rune('0'+n)),
					Outputs: []gw.GenerationOutput{{
						ID: "video-0", Index: 0, Kind: gw.GenerationVideo,
						Media: &gw.GeneratedMedia{MIME: "video/mp4", ByteSize: 250 << 20, SizeIsLimit: true, FetchURL: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/ok.mp4", ExpiresAt: time.Now().Add(15 * time.Minute)},
					}},
				},
			}, nil
		},
	}

	cfg := creativegeneration.Config{
		Gateway:       e.gateway,
		Media:         e.media,
		ProtectionKey: bytes.Repeat([]byte{7}, 32),
		Fetchers: map[string]creativemedia.GenerationFetcher{
			primary.Definition.DeploymentID:         &fetcher{data: e.mp4},
			backup.Definition.DeploymentID:          &fetcher{data: e.mp4},
			badCurrency.Definition.DeploymentID:     &fetcher{data: e.mp4},
			badExtraDefault.Definition.DeploymentID: &fetcher{data: e.mp4},
		},
		Adapters: []gw.GenerationAdapterRegistration{
			{DeploymentID: primary.Definition.DeploymentID, Version: primary.Definition.AdapterVersion, Adapter: primaryAdapter},
			{DeploymentID: backup.Definition.DeploymentID, Version: backup.Definition.AdapterVersion, Adapter: backupAdapter},
			{DeploymentID: badCurrency.Definition.DeploymentID, Version: badCurrency.Definition.AdapterVersion, Adapter: backupAdapter},
			{DeploymentID: badExtraDefault.Definition.DeploymentID, Version: badExtraDefault.Definition.AdapterVersion, Adapter: backupAdapter},
		},
	}
	svc, err := creativegeneration.New(cfg)
	must(t, err)
	q, err := e.st.NewJobRuntime(svc.Handlers(), nil)
	must(t, err)
	svc.SetRuntime(q)
	product, err := creativegeneration.NewProduct(svc, creativegeneration.VideoRegistrations(svc, []gw.GenerationPolicy{primary, backup, badCurrency, badExtraDefault}))
	must(t, err)

	r, err := creativecanvas.CreateProject(t.Context(), e.scope, cmd(creativecanvas.CreateProjectInput{Name: "切换"}))
	must(t, err)
	var proj creativecanvas.ProjectResult
	must(t, json.Unmarshal(r.Outcome.Response, &proj))
	node1 := "cwnode_" + uuid.NewString()
	node2 := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID: proj.CanvasID, ExpectedTopologyRevision: 1, ReadSet: []creativecanvas.ObjectRead{},
		Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: node1, TypeKey: "core.video"},
			{Type: "add_node", NodeID: node2, TypeKey: "core.video", X: 400},
		},
	}))
	must(t, err)

	submitNode := func(nodeID string) creativecanvas.NodeExecution {
		canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
		must(t, err)
		_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
			CanvasID: proj.CanvasID, NodeID: nodeID, ExpectedTopologyRevision: canvas.TopologyRevision,
			ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
			Text: "山谷晨雾", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{}`),
		}))
		must(t, err)
		canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
		must(t, err)
		var target creativecanvas.Node
		for _, n := range canvas.Nodes {
			if n.ID == nodeID {
				target = n
			}
		}
		in := creativecanvas.RequestExecutionInput{
			CanvasID: proj.CanvasID, NodeID: nodeID, ExpectedDataRevision: target.DataRevision,
			DraftRevision: target.Prompt.Revision, ActionKey: creativecanvas.GenerationAction,
			ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: "custom-video-v1",
		}
		c := cmd(nil)
		c.Payload = creativegraph.Canonical(in)
		receipt, err := product.Request(t.Context(), e.scope, c)
		must(t, err)
		var exec creativecanvas.NodeExecution
		must(t, json.Unmarshal(receipt.Outcome.Response, &exec))
		return exec
	}

	// 场景 A：不兼容备选（异币种/多出默认键）被跳过而不毒化主候选；主候选耗尽 2 次提交后切换至备选，仅发布 1 次版本。
	exec1 := submitNode(node1)
	// 让退避时间过去以便路由在多次 advance 中立即推进
	for range 20 {
		_, err := e.db.Exec(`UPDATE llm_requests SET updated_at=clock_timestamp()-interval '10 seconds' WHERE state IN ('failed','cancelled')`)
		must(t, err)
		e.advanceVideo(t, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec1.ID})
		cur, err := creativecanvas.GetNodeExecution(t.Context(), e.scope, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec1.ID})
		must(t, err)
		if cur.State == "succeeded" && cur.ApplyState == "applied" {
			break
		}
		if cur.State == "failed" || cur.State == "cancelled" {
			t.Fatalf("failover should succeed via backup, got %+v", cur)
		}
	}
	if primaryAdapter.submitCalls.Load() != 2 || backupAdapter.submitCalls.Load() != 1 {
		t.Fatalf("expected primary=2 submits then backup=1 submit, got primary=%d backup=%d", primaryAdapter.submitCalls.Load(), backupAdapter.submitCalls.Load())
	}
	if backupGotRes != "768P" {
		t.Fatalf("failover backup should inherit primary frozen resolution=768P, got %q", backupGotRes)
	}
	vers1, err := creativecanvas.ListNodeVersions(t.Context(), e.scope, proj.CanvasID, node1)
	must(t, err)
	if len(vers1.Items) != 1 {
		t.Fatalf("failover must publish exactly 1 version, got %d", len(vers1.Items))
	}

	// 场景 B：首候选在控制面被停用（默认 768P），备选默认 2K；草稿省略 resolution 时不得因提前冻结触发 ErrVersionConflict。
	must(t, e.scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		rev, err := svc.GatewayRuntime().DeploymentRevisionInTx(t.Context(), tx, primary.Definition.DeploymentID)
		if err != nil {
			return err
		}
		_, err = svc.GatewayRuntime().ConfigureDeploymentInTx(t.Context(), tx, primary.Definition, false, time.Now().UTC().Add(24*time.Hour), rev)
		return err
	}))
	backupGotRes = ""
	exec2 := submitNode(node2)
	done2 := runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec2.ID})
	if done2.State != "succeeded" || done2.ApplyState != "applied" || backupGotRes != "2K" {
		t.Fatalf("disabled primary must freeze backup's own default 2K without version conflict: done=%+v res=%q", done2, backupGotRes)
	}
}

func makeUnquotableBilledVideoPolicy(t *testing.T, deploymentID string) gw.GenerationPolicy {
	t.Helper()
	base := makeCustomVideoPolicy(t, deploymentID, "USD", "768P", false)
	def := base.Definition
	def.Billing = ""
	def.Modes[0].Pricing = []gw.GenerationPriceComponent{{
		ID:            "video",
		Estimate:      gw.GenerationValueRef{Source: "references", Aggregate: "count", Kind: gw.GenerationText, Role: "reference", Unit: "count"},
		Usage:         "output_items",
		Unit:          "count",
		Divisor:       1,
		QuantityRound: "ceil",
		Tiers:         []gw.GenerationPriceTier{{ID: "base", Fallback: true, Rate: gw.GenerationRatio{Numerator: 1000, Denominator: 1}}},
	}}
	target := base.Target
	target.Billing = ""
	target.Usage = map[string]gw.GenerationUsageDefinition{"output_items": {Unit: "count"}}
	raw, err := json.Marshal(def)
	must(t, err)
	compiled, err := gw.CompileGenerationPolicy(raw, target)
	must(t, err)
	return gw.GenerationPolicy{Definition: compiled.Definition(), Target: target, Policy: compiled}
}

func TestVideoRouteMixedBillingDuplicateDeploymentAndReplayEnsure(t *testing.T) {
	e := setupVideoEnv(t)

	// 1. 同一 DeploymentID 出现低优先级重复定义（不同默认 2K），以及同币种但无可靠预留上界的计费备选；
	//    两者均不得覆盖主定义（768P）、不得反复翻修订号，也不得毒化主候选。
	primary := makeCustomVideoPolicy(t, "video-dup-primary", "USD", "768P", false)
	dupLowPriority := makeCustomVideoPolicy(t, "video-dup-primary", "USD", "2K", false)
	unquotableBackup := makeUnquotableBilledVideoPolicy(t, "video-unquotable")

	var gotResolutions []string
	primaryAdapter := &stubVideoAdapter{
		onSubmit: func(call gw.GenerationCall, n int32) (gw.GenerationEvent, error) {
			var p map[string]string
			_ = json.Unmarshal(call.Prepared.Generation().Snapshot().Request.Input.Parameters, &p)
			gotResolutions = append(gotResolutions, p["resolution"])
			return gw.GenerationEvent{
				EventKey:         "completed",
				RefreshableMedia: true,
				Observation: gw.GenerationObservation{
					State:  gw.GenerationCompleted,
					TaskID: "dup-task-" + string(rune('0'+n)),
					Outputs: []gw.GenerationOutput{{
						ID: "video-0", Index: 0, Kind: gw.GenerationVideo,
						Media: &gw.GeneratedMedia{MIME: "video/mp4", ByteSize: 250 << 20, SizeIsLimit: true, FetchURL: "https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/ok.mp4", ExpiresAt: time.Now().Add(15 * time.Minute)},
					}},
				},
			}, nil
		},
	}
	svc, err := creativegeneration.New(creativegeneration.Config{
		Gateway:       e.gateway,
		Media:         e.media,
		ProtectionKey: bytes.Repeat([]byte{11}, 32),
		Fetchers: map[string]creativemedia.GenerationFetcher{
			primary.Definition.DeploymentID:          &fetcher{data: e.mp4},
			unquotableBackup.Definition.DeploymentID: &fetcher{data: e.mp4},
		},
		Adapters: []gw.GenerationAdapterRegistration{
			{DeploymentID: primary.Definition.DeploymentID, Version: primary.Definition.AdapterVersion, Adapter: primaryAdapter},
			{DeploymentID: unquotableBackup.Definition.DeploymentID, Version: unquotableBackup.Definition.AdapterVersion, Adapter: primaryAdapter},
		},
	})
	must(t, err)
	q, err := e.st.NewJobRuntime(svc.Handlers(), nil)
	must(t, err)
	svc.SetRuntime(q)

	regs := creativegeneration.VideoRegistrations(svc, []gw.GenerationPolicy{primary, dupLowPriority, unquotableBackup})
	var ensureCalls atomic.Int32
	var failEnsure atomic.Bool
	origEnsure := regs[0].Ensure
	regs[0].Ensure = func(ctx context.Context, scope store.AccountScope) error {
		ensureCalls.Add(1)
		if failEnsure.Load() {
			return errors.New("ensure temporarily unavailable")
		}
		return origEnsure(ctx, scope)
	}
	product, err := creativegeneration.NewProduct(svc, regs)
	must(t, err)

	r, err := creativecanvas.CreateProject(t.Context(), e.scope, cmd(creativecanvas.CreateProjectInput{Name: "去重与重放"}))
	must(t, err)
	var proj creativecanvas.ProjectResult
	must(t, json.Unmarshal(r.Outcome.Response, &proj))
	node1 := "cwnode_" + uuid.NewString()
	node2 := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID: proj.CanvasID, ExpectedTopologyRevision: 1, ReadSet: []creativecanvas.ObjectRead{},
		Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: node1, TypeKey: "core.video"},
			{Type: "add_node", NodeID: node2, TypeKey: "core.video", X: 400},
		},
	}))
	must(t, err)

	submitCmd := func(nodeID string) creativeops.Command {
		canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
		must(t, err)
		_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
			CanvasID: proj.CanvasID, NodeID: nodeID, ExpectedTopologyRevision: canvas.TopologyRevision,
			ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
			Text: "稳定路由", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{}`),
		}))
		must(t, err)
		canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
		must(t, err)
		var target creativecanvas.Node
		for _, n := range canvas.Nodes {
			if n.ID == nodeID {
				target = n
			}
		}
		c := cmd(nil)
		c.Payload = creativegraph.Canonical(creativecanvas.RequestExecutionInput{
			CanvasID: proj.CanvasID, NodeID: nodeID, ExpectedDataRevision: target.DataRevision,
			DraftRevision: target.Prompt.Revision, ActionKey: creativecanvas.GenerationAction,
			ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: "custom-video-v1",
		})
		return c
	}

	c1 := submitCmd(node1)
	rec1, err := product.Request(t.Context(), e.scope, c1)
	must(t, err)
	var revAfterFirst int64
	must(t, e.scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		revAfterFirst, err = svc.GatewayRuntime().DeploymentRevisionInTx(t.Context(), tx, primary.Definition.DeploymentID)
		return err
	}))

	// 2. 成功操作的幂等重放：即使目标模型 Ensure 临时报错，重放仍须直接返回原回执且不调用 Ensure。
	callsBeforeReplay := ensureCalls.Load()
	failEnsure.Store(true)
	replayRec, err := product.Request(t.Context(), e.scope, c1)
	must(t, err)
	var recExec, replayExec creativecanvas.NodeExecution
	must(t, json.Unmarshal(rec1.Outcome.Response, &recExec))
	must(t, json.Unmarshal(replayRec.Outcome.Response, &replayExec))
	if replayExec.ID != recExec.ID || replayExec.NodeID != recExec.NodeID {
		t.Fatalf("replay receipt mismatch: got %+v want %+v", replayExec, recExec)
	}
	if ensureCalls.Load() != callsBeforeReplay {
		t.Fatalf("idempotent replay must not invoke Ensure: before=%d after=%d", callsBeforeReplay, ensureCalls.Load())
	}
	failEnsure.Store(false)

	// 3. 连续第二次新请求：控制面修订号稳定不震荡，且始终命中主定义默认值 768P。
	c2 := submitCmd(node2)
	rec2, err := product.Request(t.Context(), e.scope, c2)
	must(t, err)
	var revAfterSecond int64
	must(t, e.scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		revAfterSecond, err = svc.GatewayRuntime().DeploymentRevisionInTx(t.Context(), tx, primary.Definition.DeploymentID)
		return err
	}))
	if revAfterSecond != revAfterFirst {
		t.Fatalf("duplicate deployment must not oscillate control revision: rev1=%d rev2=%d", revAfterFirst, revAfterSecond)
	}
	var exec1, exec2 creativecanvas.NodeExecution
	must(t, json.Unmarshal(rec1.Outcome.Response, &exec1))
	must(t, json.Unmarshal(rec2.Outcome.Response, &exec2))
	done1 := runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec1.ID})
	done2 := runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec2.ID})
	if done1.State != "succeeded" || done2.State != "succeeded" {
		t.Fatalf("expected both runs succeeded, got %+v %+v", done1, done2)
	}
	if !slices.Equal(gotResolutions, []string{"768P", "768P"}) {
		t.Fatalf("primary 768P must win over lower-priority duplicate 2K: got %v", gotResolutions)
	}
}

func TestVideoRealOpenerRevocationStopsRouteImmediately(t *testing.T) {
	e := setupVideoEnv(t)
	imgRev := e.storeMediaRevision(t, "image", "image/png", e.png)

	var uploads, submits atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/openapi/v2/media/upload/binary" {
			uploads.Add(1)
		} else {
			submits.Add(1)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	policies, err := gw.RunningHubVideoPolicies("USD")
	must(t, err)
	adapter, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "k", true })
	must(t, err)
	cfg := creativegeneration.Config{
		Gateway: e.gateway, Media: e.media, ProtectionKey: bytes.Repeat([]byte{12}, 32),
		Fetchers: map[string]creativemedia.GenerationFetcher{},
		References: func(s store.AccountScope) gw.GenerationReferenceOpener {
			return e.media.GenerationReferenceOpenerFor(s)
		},
	}
	for _, p := range policies {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: adapter})
		cfg.Fetchers[p.Definition.DeploymentID] = &fetcher{data: e.mp4}
	}
	svc, err := creativegeneration.New(cfg)
	must(t, err)
	q, err := e.st.NewJobRuntime(svc.Handlers(), nil)
	must(t, err)
	svc.SetRuntime(q)
	product, err := creativegeneration.NewProduct(svc, creativegeneration.VideoRegistrations(svc, policies))
	must(t, err)

	r, err := creativecanvas.CreateProject(t.Context(), e.scope, cmd(creativecanvas.CreateProjectInput{Name: "撤权直停"}))
	must(t, err)
	var proj creativecanvas.ProjectResult
	must(t, json.Unmarshal(r.Outcome.Response, &proj))
	refNode := "cwnode_" + uuid.NewString()
	vidNode := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID: proj.CanvasID, ExpectedTopologyRevision: 1, ReadSet: []creativecanvas.ObjectRead{},
		Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: refNode, TypeKey: "core.image", ContentRevisionID: imgRev.ID},
			{Type: "add_node", NodeID: vidNode, TypeKey: "core.video", X: 400},
			{Type: "connect_reference", SourceNodeID: refNode, TargetNodeID: vidNode, SourcePort: "output", TargetPort: "reference", Role: "reference"},
		},
	}))
	must(t, err)
	canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
		CanvasID: proj.CanvasID, NodeID: vidNode, ExpectedTopologyRevision: canvas.TopologyRevision,
		ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
		Text: "撤权测试", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{"generation_mode":"frames"}`),
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	var target creativecanvas.Node
	for _, n := range canvas.Nodes {
		if n.ID == vidNode {
			target = n
		}
	}
	c := cmd(nil)
	c.Payload = creativegraph.Canonical(creativecanvas.RequestExecutionInput{
		CanvasID: proj.CanvasID, NodeID: vidNode, ExpectedDataRevision: target.DataRevision,
		DraftRevision: target.Prompt.Revision, ActionKey: creativecanvas.GenerationAction,
		ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: gw.RunningHubMiniMaxH3PolicyVersion,
	})
	rec, err := product.Request(t.Context(), e.scope, c)
	must(t, err)
	var exec creativecanvas.NodeExecution
	must(t, json.Unmarshal(rec.Outcome.Response, &exec))

	// 受理后、实际派发上传前让固定对象大小与冻结身份不符：真实 opener 须双层包装为永久不可用，路由立即终止不重试。
	_, err = e.db.Exec(`UPDATE creative_blobs SET byte_size=byte_size+1 WHERE id=$1`, imgRev.Media[0].BlobID)
	must(t, err)
	e.advanceVideo(t, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec.ID})
	cur, err := creativecanvas.GetNodeExecution(t.Context(), e.scope, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec.ID})
	must(t, err)
	if cur.State != "failed" {
		t.Fatalf("revoked grant via real opener must stop route on first advance, got %+v", cur)
	}
	var callCount int
	must(t, e.db.QueryRow(`SELECT count(*) FROM llm_generation_route_calls`).Scan(&callCount))
	if callCount != 1 || uploads.Load() != 0 || submits.Load() != 0 {
		t.Fatalf("revoked grant must not retry or egress: calls=%d uploads=%d submits=%d", callCount, uploads.Load(), submits.Load())
	}
}

func (e *videoEnv) requestH3(t *testing.T, product *creativegeneration.Product) creativecanvas.ExecutionTarget {
	t.Helper()
	r, err := creativecanvas.CreateProject(t.Context(), e.scope, cmd(creativecanvas.CreateProjectInput{Name: "在途恢复"}))
	must(t, err)
	var proj creativecanvas.ProjectResult
	must(t, json.Unmarshal(r.Outcome.Response, &proj))
	vidNode := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.AddNode(t.Context(), e.scope, cmd(creativecanvas.AddNodeInput{CanvasID: proj.CanvasID, NodeID: vidNode, TypeKey: "core.video", ExpectedTopologyRevision: 1}))
	must(t, err)
	canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
		CanvasID: proj.CanvasID, NodeID: vidNode, ExpectedTopologyRevision: canvas.TopologyRevision,
		ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
		Text: "在途恢复检查", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{}`),
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	c := cmd(nil)
	c.Payload = creativegraph.Canonical(creativecanvas.RequestExecutionInput{
		CanvasID: proj.CanvasID, NodeID: vidNode, ExpectedDataRevision: canvas.Nodes[0].DataRevision,
		DraftRevision: canvas.Nodes[0].Prompt.Revision, ActionKey: creativecanvas.GenerationAction,
		ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: gw.RunningHubMiniMaxH3PolicyVersion,
	})
	rec, err := product.Request(t.Context(), e.scope, c)
	must(t, err)
	var exec creativecanvas.NodeExecution
	must(t, json.Unmarshal(rec.Outcome.Response, &exec))
	return creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec.ID}
}

func TestVideoBlockedResultEndsPolling(t *testing.T) {
	e := setupVideoEnv(t)
	var submits, queries atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/openapi/v2/minimax/hailuo-h3/text-to-video":
			submits.Add(1)
			_, _ = io.WriteString(w, `{"taskId":"h3","status":"QUEUED"}`)
		case "/openapi/v2/query":
			if queries.Add(1) == 1 {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			_, _ = io.WriteString(w, `{"taskId":"h3","status":"SUCCESS","results":[{"url":"https://unknown.invalid/private.mp4?signature=secret","outputType":"mp4"}]}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	policies, err := gw.RunningHubVideoPolicies("USD")
	must(t, err)
	adapter, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "key", true })
	must(t, err)
	fetch := &fetcher{data: e.mp4}
	cfg := creativegeneration.Config{
		Gateway: e.gateway, Media: e.media, ProtectionKey: bytes.Repeat([]byte{9}, 32),
		Fetchers: map[string]creativemedia.GenerationFetcher{},
	}
	for _, p := range policies {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: adapter})
		cfg.Fetchers[p.Definition.DeploymentID] = fetch
	}
	svc, err := creativegeneration.New(cfg)
	must(t, err)
	q, err := e.st.NewJobRuntime(svc.Handlers(), nil)
	must(t, err)
	svc.SetRuntime(q)
	product, err := creativegeneration.NewProduct(svc, creativegeneration.VideoRegistrations(svc, policies))
	must(t, err)
	target := e.requestH3(t, product)
	e.advanceVideo(t, svc, target)
	e.advanceVideo(t, svc, target)
	cur, err := creativecanvas.GetNodeExecution(t.Context(), e.scope, target)
	must(t, err)
	if cur.State != "running" || queries.Load() != 1 {
		t.Fatalf("temporary query error must remain retryable: %s, queries=%d", cur.State, queries.Load())
	}
	e.advanceVideo(t, svc, target)
	cur, err = creativecanvas.GetNodeExecution(t.Context(), e.scope, target)
	must(t, err)
	if cur.State != "failed" || cur.ApplyState != "discarded" || cur.Error != "generation_result_blocked" {
		t.Fatalf("blocked result must fail the node on this step: %+v", cur)
	}
	if count(t, e.db, `SELECT count(*) FROM creative_generation_bindings WHERE next_step_at IS NULL`) != 1 ||
		count(t, e.db, `SELECT count(*) FROM llm_generation_requests WHERE next_advance_at IS NULL AND NOT verification_required`) != 1 ||
		count(t, e.db, `SELECT count(*) FROM llm_generation_routes WHERE state='finished' AND next_advance_at IS NULL`) != 1 ||
		count(t, e.db, `SELECT count(*) FROM llm_generation_outputs`) != 0 {
		t.Fatal("blocked result left pending work or an output")
	}
	var root string
	must(t, e.db.QueryRow(`SELECT request_id FROM creative_generation_bindings WHERE execution_id=$1`, target.ExecutionID).Scan(&root))
	_, err = svc.GatewayRuntime().AdvanceGeneration(t.Context(), e.scope, root)
	must(t, err)
	if submits.Load() != 1 || queries.Load() != 2 || fetch.calls.Load() != 0 {
		t.Fatalf("submits=%d queries=%d fetches=%d", submits.Load(), queries.Load(), fetch.calls.Load())
	}
}

func TestComposeWithoutFFProbeRetainsInFlightVideoRecovery(t *testing.T) {
	e := setupVideoEnv(t)

	var queryPolls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/openapi/v2/minimax/hailuo-h3/text-to-video":
			_, _ = io.WriteString(w, `{"taskId":"vid-inflight-1","status":"QUEUED"}`)
		case "/openapi/v2/query":
			queryPolls.Add(1)
			_, _ = io.WriteString(w, `{"taskId":"vid-inflight-1","status":"RUNNING"}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	transport := server.Client().Transport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.TLSClientConfig.ServerName = "127.0.0.1"
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	prior := http.DefaultTransport
	http.DefaultTransport = transport
	t.Cleanup(func() { http.DefaultTransport = prior; transport.CloseIdleConnections() })

	t.Setenv("CREATIVE_GENERATION_PROTECTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{13}, 32)))
	creds := func(k string) (string, bool) {
		if k == "RUNNINGHUB_API_KEY" {
			return "rh-key", true
		}
		return "", false
	}

	// 1. 先在正常有 ffprobe 的环境提交并取得远端 taskId。
	c1, err := creativegeneration.Compose(e.gateway, "USD", e.media, creds)
	must(t, err)
	q1, err := e.st.NewJobRuntime(c1.Service.Handlers(), nil)
	must(t, err)
	c1.Service.SetRuntime(q1)

	target := e.requestH3(t, c1.Product)
	var rootReqID string
	must(t, e.db.QueryRow(`SELECT request_id FROM creative_generation_bindings WHERE execution_id=$1`, target.ExecutionID).Scan(&rootReqID))
	p1, err := c1.Service.GatewayRuntime().AdvanceGeneration(t.Context(), e.scope, rootReqID)
	must(t, err)
	if p1.Request.State != gw.StateStreaming || p1.VerificationRequired {
		t.Fatalf("expected streaming after submit, got %+v", p1.Request)
	}

	// 2. 用缺少 ffprobe 的组合根重启：目录不再暴露视频模型，但在途任务仍可通过恢复适配器继续轮询，不会被误标为 needs_reconciliation。
	noFFProbe := creativemedia.DefaultConfig()
	noFFProbe.FFProbe = ""
	mediaNoAV, err := creativemedia.NewService(noFFProbe, e.fs, creativemedia.NewVerifier(noFFProbe), bytes.Repeat([]byte{2}, 32), "/media")
	must(t, err)
	c2, err := creativegeneration.Compose(e.gateway, "USD", mediaNoAV, creds)
	must(t, err)
	q2, err := e.st.NewJobRuntime(c2.Service.Handlers(), nil)
	must(t, err)
	c2.Service.SetRuntime(q2)
	for _, m := range c2.Product.Models() {
		if m.Kind == "video" {
			t.Fatalf("catalog without ffprobe must hide video model %s", m.Key)
		}
	}
	_, err = e.db.Exec(`UPDATE llm_generation_requests SET next_advance_at=clock_timestamp()-interval '1 second' WHERE request_id=$1`, rootReqID)
	must(t, err)
	p2, err := c2.Service.GatewayRuntime().AdvanceGeneration(t.Context(), e.scope, rootReqID)
	must(t, err)
	if p2.Request.State != gw.StateStreaming || p2.VerificationRequired || queryPolls.Load() != 1 {
		t.Fatalf("no-ffprobe restart must continue observing in-flight video task: state=%s verify=%v polls=%d", p2.Request.State, p2.VerificationRequired, queryPolls.Load())
	}
}

func TestProductRequestTargetedEnsure(t *testing.T) {
	e := setupVideoEnv(t)
	svc, err := creativegeneration.New(creativegeneration.Config{
		Gateway:       e.gateway,
		Media:         e.media,
		ProtectionKey: bytes.Repeat([]byte{8}, 32),
	})
	must(t, err)
	q, err := e.st.NewJobRuntime(svc.Handlers(), nil)
	must(t, err)
	svc.SetRuntime(q)

	var ensureA, ensureB atomic.Int32
	product, err := creativegeneration.NewProduct(svc, []creativegeneration.Registration{
		{
			Model: creativegeneration.Model{ConfigurationRevision: "v1", Key: "model-a", Label: "A", Kind: "video"},
			Ensure: func(context.Context, store.AccountScope) error {
				ensureA.Add(1)
				return nil
			},
			PrepareInTx: func(context.Context, store.TxAccountScope, creativecanvas.RequestExecutionInput) (gw.GenerationAdmission, int64, error) {
				return gw.GenerationAdmission{}, 0, creativeops.ErrValidation
			},
		},
		{
			Model: creativegeneration.Model{ConfigurationRevision: "v1", Key: "model-b", Label: "B", Kind: "image"},
			Ensure: func(context.Context, store.AccountScope) error {
				ensureB.Add(1)
				return errors.New("unrelated model-b ensure must not be called")
			},
			PrepareInTx: func(context.Context, store.TxAccountScope, creativecanvas.RequestExecutionInput) (gw.GenerationAdmission, int64, error) {
				return gw.GenerationAdmission{}, 0, creativeops.ErrValidation
			},
		},
	})
	must(t, err)

	r, err := creativecanvas.CreateProject(t.Context(), e.scope, cmd(creativecanvas.CreateProjectInput{Name: "精确Ensure"}))
	must(t, err)
	var proj creativecanvas.ProjectResult
	must(t, json.Unmarshal(r.Outcome.Response, &proj))
	node := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.AddNode(t.Context(), e.scope, cmd(creativecanvas.AddNodeInput{CanvasID: proj.CanvasID, NodeID: node, TypeKey: "core.video", ExpectedTopologyRevision: 1}))
	must(t, err)
	canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
		CanvasID: proj.CanvasID, NodeID: node, ExpectedTopologyRevision: canvas.TopologyRevision,
		ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
		Text: "镜头", ModelKey: "model-a", Parameters: json.RawMessage(`{}`),
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)

	in := creativecanvas.RequestExecutionInput{
		CanvasID: proj.CanvasID, NodeID: node, ExpectedDataRevision: canvas.Nodes[0].DataRevision,
		DraftRevision: canvas.Nodes[0].Prompt.Revision, ActionKey: creativecanvas.GenerationAction,
		ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: "v1",
	}
	c := cmd(nil)
	c.Payload = creativegraph.Canonical(in)
	if _, err := product.Request(t.Context(), e.scope, c); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("expected PrepareInTx ErrValidation, got %v", err)
	}
	if ensureA.Load() != 1 || ensureB.Load() != 0 {
		t.Fatalf("targeted Ensure failed: ensureA=%d ensureB=%d", ensureA.Load(), ensureB.Load())
	}

	// 过期草稿修订不调用任何 Ensure，直接返回 ErrVersionConflict。
	in.DraftRevision = 999
	c2 := cmd(nil)
	c2.Payload = creativegraph.Canonical(in)
	if _, err := product.Request(t.Context(), e.scope, c2); !errors.Is(err, creativecanvas.ErrVersionConflict) {
		t.Fatalf("stale draft want ErrVersionConflict, got %v", err)
	}
	if ensureA.Load() != 1 || ensureB.Load() != 0 {
		t.Fatalf("stale draft must not invoke Ensure: ensureA=%d ensureB=%d", ensureA.Load(), ensureB.Load())
	}
}

func TestVideoCharacterCardExpansionDiagnosticsAndAgentRefusal(t *testing.T) {
	e := setupVideoEnv(t)

	// 1. 验证裸 AgentRefusal(ErrValidation) 仍保留既有生图文案（防 canvas_tools_test 回归），
	//    同时 CharacterGenerationError 格式化出角色卡名与张数/坏图序号。
	if msg := creativegeneration.AgentRefusal(creativeops.ErrValidation).Error(); !strings.Contains(msg, "25MiB") {
		t.Fatalf("bare AgentRefusal(ErrValidation) regressed: %s", msg)
	}
	limitRefusal := creativegeneration.AgentRefusal(&creativecanvas.CharacterGenerationError{
		Limit: 2, Total: 3,
		Characters: []*creativecanvas.GenerationCharacter{{Name: "芙宁娜", ViewCount: 3}},
	})
	if !strings.Contains(limitRefusal.Error(), "芙宁娜") || !strings.Contains(limitRefusal.Error(), "2 张") || !strings.Contains(limitRefusal.Error(), "3 张") {
		t.Fatalf("character limit refusal missing details: %s", limitRefusal.Error())
	}
	badViewRefusal := creativegeneration.AgentRefusal(&creativecanvas.CharacterGenerationError{
		ImageIndex: 2,
		Characters: []*creativecanvas.GenerationCharacter{{Name: "芙宁娜", ViewCount: 3}},
	})
	if !strings.Contains(badViewRefusal.Error(), "芙宁娜") || !strings.Contains(badViewRefusal.Error(), "第 2 张") {
		t.Fatalf("character view refusal missing details: %s", badViewRefusal.Error())
	}

	// 2. 端到端角色卡（3 视角含 aliases）连到 core.video：
	//    - minimax-h3-frames 超限（上限 2）返回结构化 CharacterGenerationError 且 AgentRefusal 含角色卡详情；
	//    - minimax-h3 正常展开 3 图并排除 aliases；
	//    - SubmitAgentGeneration 在 minimax-h3-frames 无图时返回视频专属拒绝文案。
	v1 := e.storeMediaRevision(t, "image", "image/png", e.png)
	v2 := e.storeMediaRevision(t, "image", "image/png", e.png)
	v3 := e.storeMediaRevision(t, "image", "image/png", e.png)
	created, err := creativelibrary.CreateCharacter(t.Context(), e.scope, cmd(creativelibrary.CreateCharacterInput{
		Character: creativecontent.CharacterPayload{
			Name:       "芙宁娜",
			Appearance: "蓝白礼服、异色瞳",
			Aliases:    []string{"秘密外号绝不进提示词"},
			Sources:    []creativecontent.CharacterSource{},
			Views: []creativecontent.CharacterView{
				{ContentRevisionID: v1.ID, View: "front"},
				{ContentRevisionID: v2.ID, View: "side"},
				{ContentRevisionID: v3.ID, View: "back"},
			},
		},
	}))
	must(t, err)
	var savedCard creativelibrary.AssetResult
	must(t, json.Unmarshal(created.Outcome.Response, &savedCard))

	var sentPrompt string
	var sentImgCount int
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/openapi/v2/media/upload/binary":
			f, _, _ := r.FormFile("file")
			_, _ = io.ReadAll(f)
			_ = f.Close()
			_, _ = io.WriteString(w, `{"code":0,"data":{"type":"image","download_url":"https://rh-hk-images-switch.xiaoyaoyou.com/view.png"}}`)
		case "/openapi/v2/minimax/hailuo-h3/multimodal-to-video":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			sentPrompt, _ = body["prompt"].(string)
			if urls, ok := body["imageUrls"].([]any); ok {
				sentImgCount = len(urls)
			}
			_, _ = io.WriteString(w, `{"taskId":"char-vid-1","status":"QUEUED"}`)
		case "/openapi/v2/query":
			_, _ = io.WriteString(w, `{"taskId":"char-vid-1","status":"SUCCESS","results":[{"url":"https://rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com/char.mp4","outputType":"mp4"}]}`)
		}
	}))
	defer server.Close()

	policies, err := gw.RunningHubVideoPolicies("USD")
	must(t, err)
	adapter, err := gw.NewRunningHubVideos(server.Client(), server.URL, func() (string, bool) { return "rh-key", true })
	must(t, err)
	cfg := creativegeneration.Config{
		Gateway: e.gateway, Media: e.media, ProtectionKey: bytes.Repeat([]byte{6}, 32),
		Fetchers: map[string]creativemedia.GenerationFetcher{},
		References: func(s store.AccountScope) gw.GenerationReferenceOpener {
			return e.media.GenerationReferenceOpenerFor(s)
		},
	}
	for _, p := range policies {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: adapter})
		cfg.Fetchers[p.Definition.DeploymentID] = &fetcher{data: e.mp4}
	}
	svc, err := creativegeneration.New(cfg)
	must(t, err)
	q, err := e.st.NewJobRuntime(svc.Handlers(), nil)
	must(t, err)
	svc.SetRuntime(q)
	product, err := creativegeneration.NewProduct(svc, creativegeneration.VideoRegistrations(svc, policies))
	must(t, err)

	r, err := creativecanvas.CreateProject(t.Context(), e.scope, cmd(creativecanvas.CreateProjectInput{Name: "角色视频"}))
	must(t, err)
	var proj creativecanvas.ProjectResult
	must(t, json.Unmarshal(r.Outcome.Response, &proj))
	cardNode := "cwnode_" + uuid.NewString()
	vidNode := "cwnode_" + uuid.NewString()
	emptyVid := "cwnode_" + uuid.NewString()
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID: proj.CanvasID, ExpectedTopologyRevision: 1, ReadSet: []creativecanvas.ObjectRead{},
		Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: cardNode, TypeKey: "core.character", Asset: &creativelibrary.AssetReference{ID: savedCard.ID, Revision: savedCard.Revision, ContentRevisionID: savedCard.ContentRevisionID}},
			{Type: "add_node", NodeID: vidNode, TypeKey: "core.video", X: 400},
			{Type: "connect_reference", SourceNodeID: cardNode, TargetNodeID: vidNode, SourcePort: "output", TargetPort: "reference", Role: "reference"},
			{Type: "add_node", NodeID: emptyVid, TypeKey: "core.video", X: 800},
		},
	}))
	must(t, err)

	// (a) minimax-h3 (generation_mode=frames) 连 3 视图角色卡 -> CharacterGenerationError{Limit: 2, Total: 3}
	canvas, err := creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
		CanvasID: proj.CanvasID, NodeID: vidNode, ExpectedTopologyRevision: canvas.TopologyRevision,
		ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
		Text: "@[" + cardNode + "] 迎着海风回头微笑", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{"generation_mode":"frames"}`),
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	var vNode creativecanvas.Node
	for _, n := range canvas.Nodes {
		if n.ID == vidNode {
			vNode = n
		}
	}
	in := creativecanvas.RequestExecutionInput{
		CanvasID: proj.CanvasID, NodeID: vidNode, ExpectedDataRevision: vNode.DataRevision,
		DraftRevision: vNode.Prompt.Revision, ActionKey: creativecanvas.GenerationAction,
		ReadSet: creativecanvas.ReadSetFor(canvas), ConfigurationRevision: gw.RunningHubMiniMaxH3PolicyVersion,
	}
	c := cmd(nil)
	c.Payload = creativegraph.Canonical(in)
	_, err = product.Request(t.Context(), e.scope, c)
	var charErr *creativecanvas.CharacterGenerationError
	if !errors.As(err, &charErr) || charErr.Limit != 2 || charErr.Total != 3 {
		t.Fatalf("frames with 3-view character want CharacterGenerationError(limit=2,total=3), got %+v (%v)", charErr, err)
	}

	// (b) SubmitAgentGeneration 在空首尾帧视频节点提交 -> 返回首尾帧专属视频拒绝文案
	_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
		CanvasID: proj.CanvasID, NodeID: emptyVid, ExpectedTopologyRevision: canvas.TopologyRevision,
		ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
		Text: "无图首尾帧", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{"generation_mode":"frames"}`),
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	var evNode creativecanvas.Node
	for _, n := range canvas.Nodes {
		if n.ID == emptyVid {
			evNode = n
		}
	}
	_, err = product.SubmitAgentGeneration(t.Context(), e.scope, creativegeneration.AgentGeneration{
		Seed: "agent-vid-empty-frames", CanvasID: proj.CanvasID, NodeID: emptyVid, DraftRevision: int64(evNode.Prompt.Revision),
	})
	var refusal *creativegeneration.Refusal
	if !errors.As(err, &refusal) || !strings.Contains(refusal.Message, "generation_mode=frames") || strings.Contains(refusal.Message, "25MiB") {
		t.Fatalf("agent video refusal mismatch: %v", err)
	}

	// (c) 改选 minimax-h3 -> 展开 3 张图、提示词含外貌描述不含 aliases、成功入库并记录角色卡溯源
	_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
		CanvasID: proj.CanvasID, NodeID: vidNode, ExpectedRevision: &vNode.Prompt.Revision, ExpectedTopologyRevision: canvas.TopologyRevision,
		ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
		Text: "@[" + cardNode + "] 迎着海风回头微笑", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{"aspect_ratio":"adaptive"}`),
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	for _, n := range canvas.Nodes {
		if n.ID == vidNode {
			vNode = n
		}
	}
	in.DraftRevision = vNode.Prompt.Revision
	in.ExpectedDataRevision = vNode.DataRevision
	in.ReadSet = creativecanvas.ReadSetFor(canvas)
	c2 := cmd(nil)
	c2.Payload = creativegraph.Canonical(in)
	receipt, err := product.Request(t.Context(), e.scope, c2)
	must(t, err)
	var exec creativecanvas.NodeExecution
	must(t, json.Unmarshal(receipt.Outcome.Response, &exec))
	done := runVideoToDone(t, e, svc, creativecanvas.ExecutionTarget{CanvasID: proj.CanvasID, ExecutionID: exec.ID})
	if done.State != "succeeded" || done.ApplyState != "applied" {
		t.Fatalf("character video execution failed: %+v", done)
	}
	if sentImgCount != 3 || !strings.Contains(sentPrompt, "蓝白礼服、异色瞳") || strings.Contains(sentPrompt, "秘密外号绝不进提示词") {
		t.Fatalf("character prompt/images mismatch: count=%d prompt=%s", sentImgCount, sentPrompt)
	}
	versions, err := creativecanvas.ListNodeVersions(t.Context(), e.scope, proj.CanvasID, vidNode)
	must(t, err)
	if len(versions.Items) != 1 || !strings.Contains(string(versions.Items[0].Provenance), savedCard.ContentRevisionID) {
		t.Fatalf("video version missing character provenance: %+v", versions.Items)
	}

	// (d) 连接 9 张单视角角色卡（总图数 9 未超 minimax-h3 限制，但超过画布最多 8 张角色卡限制）：
	//     SubmitAgentGeneration 与 AgentRefusal 必须保留 creativeops.Explain 的准确公开说明，而非覆盖为通用视频文案。
	nineVid := "cwnode_" + uuid.NewString()
	var nineActions []creativecanvas.Action
	nineActions = append(nineActions, creativecanvas.Action{Type: "add_node", NodeID: nineVid, TypeKey: "core.video", X: 1200})
	for i := range 9 {
		createdSingle, err := creativelibrary.CreateCharacter(t.Context(), e.scope, cmd(creativelibrary.CreateCharacterInput{
			Character: creativecontent.CharacterPayload{
				Name:       "角色" + string(rune('A'+i)),
				Appearance: "测试外观",
				Sources:    []creativecontent.CharacterSource{},
				Views:      []creativecontent.CharacterView{{ContentRevisionID: v1.ID, View: "front"}},
			},
		}))
		must(t, err)
		var singleCard creativelibrary.AssetResult
		must(t, json.Unmarshal(createdSingle.Outcome.Response, &singleCard))
		cn := "cwnode_" + uuid.NewString()
		nineActions = append(nineActions,
			creativecanvas.Action{Type: "add_node", NodeID: cn, TypeKey: "core.character", X: float64(1200 + i*10), Asset: &creativelibrary.AssetReference{ID: singleCard.ID, Revision: singleCard.Revision, ContentRevisionID: singleCard.ContentRevisionID}},
			creativecanvas.Action{Type: "connect_reference", SourceNodeID: cn, TargetNodeID: nineVid, SourcePort: "output", TargetPort: "reference", Role: "reference"},
		)
	}
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	_, err = creativecanvas.ApplyCommands(t.Context(), e.scope, cmd(creativecanvas.BatchInput{
		CanvasID: proj.CanvasID, ExpectedTopologyRevision: canvas.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(canvas),
		Actions: nineActions,
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	_, err = creativecanvas.SaveNodePrompt(t.Context(), e.scope, cmd(creativecanvas.SavePromptInput{
		CanvasID: proj.CanvasID, NodeID: nineVid, ExpectedTopologyRevision: canvas.TopologyRevision,
		ReadSet: creativecanvas.ReadSetFor(canvas), ActionKey: creativecanvas.GenerationAction,
		Text: "九角色测试", ModelKey: "minimax-h3", Parameters: json.RawMessage(`{}`),
	}))
	must(t, err)
	canvas, err = creativecanvas.GetCanvas(t.Context(), e.scope, proj.CanvasID)
	must(t, err)
	var nineNode creativecanvas.Node
	for _, n := range canvas.Nodes {
		if n.ID == nineVid {
			nineNode = n
		}
	}
	_, err = product.SubmitAgentGeneration(t.Context(), e.scope, creativegeneration.AgentGeneration{
		Seed: "agent-vid-9-chars", CanvasID: proj.CanvasID, NodeID: nineVid, DraftRevision: int64(nineNode.Prompt.Revision),
	})
	var nineRefusal *creativegeneration.Refusal
	if !errors.As(err, &nineRefusal) || !strings.Contains(nineRefusal.Message, "最多引用 8 张角色卡") || !strings.Contains(nineRefusal.Message, "9 张") {
		t.Fatalf("9-character video refusal must preserve PublicMessage instead of generic video refusal, got %v", err)
	}
}
