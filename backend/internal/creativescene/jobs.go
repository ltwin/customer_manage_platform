package creativescene

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Client jobs: work the server hands to an open creative workspace tab (the
// render host). See the C3 design, "客户端任务".

type JobKind string

const (
	KindBakeModel   JobKind = "bake_model"
	KindRenderView  JobKind = "render_view"
	KindExportShots JobKind = "export_shots"
	KindSolvePose   JobKind = "solve_pose"
)

const (
	JobQueued    = "queued"
	JobClaimed   = "claimed"
	JobSucceeded = "succeeded"
	JobFailed    = "failed"
	JobExpired   = "expired"
	JobCancelled = "cancelled"
)

const (
	jobLease       = 30 * time.Second
	jobDeadline    = 30 * time.Minute
	maxJobAttempts = 3
	maxActiveJobs  = 50
)

// legacyDefaultKinds are claimed when a host omits or sends empty kinds (old
// pages that do not know solve_pose). knownKinds are all kinds a claim may ask
// for; executableKinds are the ones a host can run.
var (
	legacyDefaultKinds = []string{string(KindBakeModel), string(KindRenderView), string(KindExportShots)}
	knownKinds         = []string{string(KindBakeModel), string(KindRenderView), string(KindExportShots), string(KindSolvePose)}
	executableKinds    = []string{string(KindBakeModel), string(KindRenderView), string(KindExportShots), string(KindSolvePose)}
	editorSession      = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)
)

var (
	// ErrJobLeaseLost is a claim that no longer holds: the job is not claimed,
	// the token is someone else's or the lease ran out. The host drops its work.
	ErrJobLeaseLost = errors.New("creative scene: job lease lost")
	// ErrRunGate is a run that may no longer write: the account lost the
	// capability, the run passed its deadline or was cancelled, a skill was
	// disabled or the consent withdrawn.
	ErrRunGate = errors.New("creative scene: run may no longer write")
	// ErrJobNotFound is a job that does not exist in this account. It matches
	// creativedocument.ErrNotFound, so it maps to 404 like a missing scene.
	ErrJobNotFound = fmt.Errorf("%w: scene job", creativedocument.ErrNotFound)
)

// Job is one creative_scene_jobs row.
type Job struct {
	Shot       *creativedocument.ShotRef
	ID         string
	DocumentID string
	Kind       JobKind
	State      string
	Request    json.RawMessage
	Attempt    int
	RunID      *string
	ToolCallID *string
	Deadline   time.Time
	Result     json.RawMessage
	// EditorSessionID is the tab holding a claimed job; UpdatedAt is when the
	// job entered its state. Both are for the transition log.
	EditorSessionID *string
	UpdatedAt       time.Time
}

// BakeRequest is a bake_model job's request.
type BakeRequest struct {
	Code       string         `json:"code"`
	Params     map[string]any `json:"params"`
	LibVersion int            `json:"lib_version"`
	NameHint   string         `json:"name_hint,omitempty"`
	Target     BakeTarget     `json:"target"`
	// Expected freezes the replaced instances' content units when the job is
	// created; an add expects nothing and writes at the revision current then.
	Expected map[string]*creativeops.Revision `json:"expected"`
}

// BakeTarget says where the baked model goes: a new object, or the model of
// existing instances. ObjectIDs lists every instance changed by all_instances,
// fixed when the job is created.
type BakeTarget struct {
	Op        string          `json:"op"`
	Object    json.RawMessage `json:"object,omitempty"`
	ObjectID  string          `json:"object_id,omitempty"`
	Scope     string          `json:"scope,omitempty"`
	ObjectIDs []string        `json:"object_ids,omitempty"`
	// BaseContentID appends the new revision to the replaced model's content
	// (R4: unshared, or all instances); empty forks a new content.
	BaseContentID string `json:"base_content_id,omitempty"`
}

// RenderRequest is a render_view job's request: one of a shot, a camera, a
// viewpoint or a preset (data: 场景时间线「客户端任务的分镜字段」). A shot is
// drawn at its frame through its camera; the others at Frame.
type RenderRequest struct {
	MarkerID       string     `json:"marker_id,omitempty"`
	CameraObjectID string     `json:"camera_object_id,omitempty"`
	Viewpoint      *Viewpoint `json:"viewpoint,omitempty"`
	Preset         string     `json:"preset,omitempty"`
	Frame          int        `json:"frame,omitempty"`
	Mode           string     `json:"mode"`
	// DepthOfField renders the camera's aperture and focus the way the clay
	// export does; only with a shot or a camera.
	DepthOfField bool `json:"depth_of_field,omitempty"`
}

type Viewpoint struct {
	Position [3]float64 `json:"position"`
	Target   [3]float64 `json:"target"`
	FocalMM  float64    `json:"focal_mm"`
}

// BakeResult is a successful bake: the committed model and where it went.
type BakeResult struct {
	ContentID         string               `json:"content_id"`
	ContentRevisionID string               `json:"content_revision_id"`
	ObjectIDs         []string             `json:"object_ids"`
	Revision          creativeops.Revision `json:"revision"`
}

// RenderResult is a successful screenshot, kept staged.
type RenderResult struct {
	ImageUploadID     string               `json:"image_upload_id"`
	ContentRevisionID string               `json:"content_revision_id"`
	SceneRevision     creativeops.Revision `json:"scene_revision"`
	RenderCapability  *RenderCapability    `json:"render_capability,omitempty"`
}

// BakeArtifacts is a bake that could not be written; a retry reuses it.
type BakeArtifacts struct {
	GLBUploadID       string          `json:"glb_upload_id"`
	ThumbnailUploadID string          `json:"thumbnail_upload_id"`
	Module            json.RawMessage `json:"module"`
	Manifest          json.RawMessage `json:"manifest"`
}

// JobFailure is a failed, expired or cancelled job's result.
type JobFailure struct {
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	Conflicts []Conflict     `json:"conflicts,omitempty"`
	Bake      *BakeArtifacts `json:"bake,omitempty"`
}

// Conflict is one unit another writer changed after the baseline.
type Conflict struct {
	Unit     string                `json:"unit"`
	Expected *creativeops.Revision `json:"expected_rev"`
	Current  *creativeops.Revision `json:"current_rev"`
}

// JobResult is what a terminal job holds in result and what the waiter turns
// into the tool result. Exactly one field is set.
type JobResult struct {
	Bake      *BakeResult
	Render    *RenderResult
	Export    *ExportResult
	SolvePose *SolvePoseResult
	Failure   *JobFailure
}

func (r JobResult) state(expired, cancelled bool) string {
	switch {
	case r.Failure == nil:
		return JobSucceeded
	case expired:
		return JobExpired
	case cancelled:
		return JobCancelled
	}
	return JobFailed
}

func (r JobResult) MarshalJSON() ([]byte, error) {
	switch {
	case r.Bake != nil:
		return json.Marshal(r.Bake)
	case r.Render != nil:
		return json.Marshal(r.Render)
	case r.Export != nil:
		return json.Marshal(r.Export)
	case r.SolvePose != nil:
		return json.Marshal(r.SolvePose)
	case r.Failure != nil:
		return json.Marshal(r.Failure)
	}
	return nil, errors.New("empty job result")
}

// ResultOf decodes a terminal job's stored result: a success has the shape
// of its kind, anything else is a failure.
func ResultOf(job Job) (JobResult, error) {
	var res JobResult
	var target any
	switch {
	case job.State != JobSucceeded:
		res.Failure = &JobFailure{}
		target = res.Failure
	case job.Kind == KindBakeModel:
		res.Bake = &BakeResult{}
		target = res.Bake
	case job.Kind == KindRenderView:
		res.Render = &RenderResult{}
		target = res.Render
	case job.Kind == KindExportShots:
		res.Export = &ExportResult{}
		target = res.Export
	case job.Kind == KindSolvePose:
		res.SolvePose = &SolvePoseResult{}
		target = res.SolvePose
	default:
		return JobResult{}, fmt.Errorf("creative scene: job %s of kind %s", job.ID, job.Kind)
	}
	if err := json.Unmarshal(job.Result, target); err != nil {
		return JobResult{}, fmt.Errorf("creative scene: job %s result: %w", job.ID, err)
	}
	return res, nil
}

// RunGate is the waiter's handle on a run admitted in this transaction.
type RunGate any

// JobWaiter is how a job reaches the assistant run that waits on it. The agent
// package implements it and registers it at start-up, so this package never
// imports the agent runtime.
type JobWaiter interface {
	// Admit admits the write of a job a run created. A job its run waits on
	// locks the run in the run lock order (project, slot, gateway group, run,
	// skill, consent) and rechecks what an agent write needs: the agent_start
	// capability, the run's deadline, no cancellation, active skills and a
	// standing consent; a run that fails it returns ErrRunGate. A job the run
	// handed to the background is admitted by what it was accepted for and
	// does not touch the run (agent-tool-background).
	Admit(ctx context.Context, tx store.TxAccountScope, job Job) (RunGate, error)
	// Settle writes the job's tool result into the run and, when the run waits
	// on nothing else, takes the slot and queues it.
	Settle(ctx context.Context, tx store.TxAccountScope, gate RunGate, job Job, res JobResult) error
	// Abort ends a run that failed Admit, in its own transaction; ending a run
	// cancels its jobs. A run that had already ended has the jobs it left
	// behind cancelled.
	Abort(ctx context.Context, scope store.AccountScope, runID string, cause error) error
}

// RefusingGate is a gate that admits the job's completion but not its
// write: the job is recorded with this failure instead of its result.
type RefusingGate interface {
	Refusal() *JobFailure
}

var (
	waiterMu sync.RWMutex
	waiter   JobWaiter
	logger   atomic.Pointer[slog.Logger]
)

// SetJobWaiter registers the agent runtime's waiter. The server and the
// creative worker call it once at start-up.
func SetJobWaiter(w JobWaiter) {
	waiterMu.Lock()
	defer waiterMu.Unlock()
	waiter = w
}

// SetJobWaiterForTest swaps the waiter for one test.
func SetJobWaiterForTest(tb creativedocument.Cleaner, w JobWaiter) {
	tb.Helper()
	waiterMu.Lock()
	old := waiter
	waiter = w
	waiterMu.Unlock()
	tb.Cleanup(func() { SetJobWaiter(old) })
}

func currentWaiter() JobWaiter {
	waiterMu.RLock()
	defer waiterMu.RUnlock()
	return waiter
}

// SetLogger receives the process logger for job transitions.
func SetLogger(l *slog.Logger) {
	if l != nil {
		logger.Store(l)
	}
}

// SetLoggerForTest swaps the transition logger for one test.
func SetLoggerForTest(tb creativedocument.Cleaner, l *slog.Logger) {
	tb.Helper()
	old := logger.Load()
	logger.Store(l)
	tb.Cleanup(func() { logger.Store(old) })
}

func transitionLogger() *slog.Logger {
	if l := logger.Load(); l != nil {
		return l
	}
	return slog.Default()
}

// logTransition records one state change: enough to follow a job across tabs
// and retries without reading the database. in_state is how long the job sat
// in the state it leaves (queued: waiting for a tab; claimed: the tab's work).
func logTransition(job Job, to string, code string, started time.Time) {
	attrs := []any{
		slog.String("job_id", job.ID), slog.String("document_id", job.DocumentID), slog.String("kind", string(job.Kind)),
		slog.String("from", job.State), slog.String("to", to), slog.Int("attempt", job.Attempt),
	}
	if job.RunID != nil {
		attrs = append(attrs, slog.String("run_id", *job.RunID))
	}
	if job.EditorSessionID != nil {
		attrs = append(attrs, slog.String("editor_session_id", *job.EditorSessionID))
	}
	if !job.UpdatedAt.IsZero() {
		attrs = append(attrs, slog.Duration("in_state", time.Since(job.UpdatedAt)))
	}
	if code != "" {
		attrs = append(attrs, slog.String("code", code))
	}
	if !started.IsZero() {
		attrs = append(attrs, slog.Duration("since_created", time.Since(started)))
	}
	transitionLogger().Info("creative scene job", attrs...)
}

const jobColumns = "id,document_id,kind,state,request,attempt,run_id,tool_call_id,deadline,result,created_at,editor_session_id,updated_at,shot_ref"

func scanJob(row store.Row) (Job, time.Time, error) {
	var j Job
	var kind string
	var created time.Time
	err := row.Scan(&j.ID, &j.DocumentID, &kind, &j.State, &j.Request, &j.Attempt, &j.RunID, &j.ToolCallID, &j.Deadline, &j.Result, &created, &j.EditorSessionID, &j.UpdatedAt, &j.Shot)
	j.Kind = JobKind(kind)
	if errors.Is(err, store.ErrNoRows) {
		return Job{}, time.Time{}, ErrJobNotFound
	}
	return j, created, err
}

// requireScene is the document check every job entry makes: it exists in this
// account and is a scene.
func requireScene(ctx context.Context, tx store.TxAccountScope, id string) (creativedocument.Document, error) {
	return creativedocument.ReadHeadInTx(ctx, tx, id, TypeKey)
}

// NewJob is a job a tool asks for. RunID and ToolCallID identify the tool call;
// the same call never makes a second job.
type NewJob struct {
	// EvaluatedRevision pins the exact scene used to resolve the camera and dependencies.
	EvaluatedRevision int64
	DocumentID        string
	Kind              JobKind
	Request           any
	RunID             string
	ToolCallID        string
}

// CreateJob queues a job in the caller's transaction, or returns the job this
// tool call already created (a run replayed from its checkpoint calls the tool
// again).
func CreateJob(ctx context.Context, tx store.TxAccountScope, in NewJob) (Job, error) {
	if !slices.Contains(executableKinds, string(in.Kind)) || in.RunID == "" || in.ToolCallID == "" {
		return Job{}, creativeops.ErrValidation
	}
	head, err := requireScene(ctx, tx, in.DocumentID)
	if err != nil {
		return Job{}, err
	}
	var pinned *creativedocument.ShotRef
	if target, ok := creativedocument.SceneShotTarget(ctx); ok {
		if !creativedocument.SceneShotsWritable() {
			return Job{}, creativedocument.ErrShotReadOnly
		}
		if target.DocumentID != in.DocumentID || head.Archived || head.TrashedAt != nil || target.Generation < 1 {
			return Job{}, creativedocument.ErrNotFound
		}
		revision := head.Revision
		if in.EvaluatedRevision > 0 {
			if in.EvaluatedRevision > head.Revision {
				return Job{}, creativeops.ErrValidation
			}
			revision = in.EvaluatedRevision
		}
		pinned = &creativedocument.ShotRef{ShotID: head.ShotID, Generation: head.Generation, Revision: creativeops.Revision(revision)}
	}
	existing, err := ReadRunJob(ctx, tx, in.RunID, in.ToolCallID)
	if err == nil {
		return existing, nil
	}
	if !errors.Is(err, creativedocument.ErrNotFound) {
		return Job{}, err
	}
	request, err := json.Marshal(in.Request)
	if err != nil {
		return Job{}, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return Job{}, err
	}
	job := Job{Shot: pinned, ID: "csjob_" + uuid.NewString(), DocumentID: in.DocumentID, Kind: in.Kind, State: JobQueued, Request: request,
		RunID: &in.RunID, ToolCallID: &in.ToolCallID, Deadline: now.Add(jobDeadline)}
	if err := tx.Insert(ctx, "creative_scene_jobs", []string{"id", "document_id", "kind", "request", "deadline", "run_id", "tool_call_id", "shot_ref"},
		job.ID, job.DocumentID, string(job.Kind), request, job.Deadline, in.RunID, in.ToolCallID, pinned); err != nil {
		return Job{}, err
	}
	createdJob := Job{ID: job.ID, DocumentID: job.DocumentID, Kind: job.Kind, RunID: job.RunID}
	tx.AfterCommit(func() {
		logTransition(createdJob, JobQueued, "", time.Time{})
	})
	return job, nil
}

// ReadRunJob reads the job one tool call created, if any.
func ReadRunJob(ctx context.Context, tx store.TxAccountScope, runID, toolCallID string) (Job, error) {
	job, _, err := scanJob(tx.QueryRow(ctx, "creative_scene_jobs", jobColumns, "run_id=$2 AND tool_call_id=$3", runID, toolCallID))
	if err == nil {
		target, bound := creativedocument.SceneShotTarget(ctx)
		if bound != (job.Shot != nil) || bound && target != job.Shot.Target(job.DocumentID) {
			return Job{}, creativeops.ErrConflict
		}
	}
	return job, err
}

// LockJobs locks the listed jobs (in id order, so concurrent callers agree)
// and returns them; missing ids are skipped.
func LockJobs(ctx context.Context, tx store.TxAccountScope, ids []string) ([]Job, error) {
	sorted := slices.Clone(ids)
	slices.Sort(sorted)
	out := make([]Job, 0, len(sorted))
	for _, id := range slices.Compact(sorted) {
		job, _, err := scanJob(tx.QueryRowForUpdate(ctx, "creative_scene_jobs", jobColumns, "id=$2", id))
		if errors.Is(err, creativedocument.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, job)
	}
	return out, nil
}

// Terminal reports whether a job state is final.
func Terminal(state string) bool {
	return state == JobSucceeded || state == JobFailed || state == JobExpired || state == JobCancelled
}

// ClaimInput is a render host asking for work.
type ClaimInput struct {
	EditorSessionID string   `json:"editor_session_id"`
	DocumentID      string   `json:"document_id,omitempty"`
	Kinds           []string `json:"kinds,omitempty"`
}

// ClaimedJob is what the host gets back: enough to run the job and hold it.
type ClaimedJob struct {
	Shot       *creativedocument.ShotRef `json:"shot,omitempty"`
	ID         string                    `json:"id"`
	DocumentID string                    `json:"document_id"`
	Kind       string                    `json:"kind"`
	Request    json.RawMessage           `json:"request"`
	Attempt    int                       `json:"attempt"`
	ClaimToken string                    `json:"claim_token"`
	LeaseUntil time.Time                 `json:"lease_until"`
	Deadline   time.Time                 `json:"deadline"`
}

// Claim gives the host the oldest queued job it can run, or nil.
func Claim(ctx context.Context, scope store.AccountScope, in ClaimInput) (*ClaimedJob, error) {
	if !editorSession.MatchString(in.EditorSessionID) {
		return nil, invalid("editor_session_id 格式不正确")
	}
	kinds := in.Kinds
	if len(kinds) == 0 {
		kinds = legacyDefaultKinds
	}
	for _, k := range kinds {
		if !slices.Contains(knownKinds, k) {
			return nil, invalid("未知的任务类型 %q", k)
		}
	}
	var out *ClaimedJob
	var claimedLog *struct {
		job     Job
		created time.Time
	}
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "creative_read"); err != nil {
			return err
		}
		if in.DocumentID != "" {
			if _, err := requireScene(ctx, tx, in.DocumentID); err != nil {
				return err
			}
		}
		token, err := claimToken()
		if err != nil {
			return err
		}
		job, ok, err := tx.ClaimCreativeSceneJob(ctx, store.SceneJobClaim{MainOnly: !creativedocument.SceneShotsWritable(), DocumentID: in.DocumentID, Kinds: kinds, Token: token, Session: in.EditorSessionID, Lease: jobLease})
		if err != nil || !ok {
			return err
		}
		var shot *creativedocument.ShotRef
		if len(job.Shot) > 0 {
			if json.Unmarshal(job.Shot, &shot) != nil || shot == nil || !shot.Target(job.DocumentID).Valid() || shot.Generation < 1 || shot.Revision < 1 {
				return ErrJobLeaseLost
			}
		}
		out = &ClaimedJob{Shot: shot, ID: job.ID, DocumentID: job.DocumentID, Kind: job.Kind, Request: job.Request, Attempt: job.Attempt,
			ClaimToken: token, LeaseUntil: job.LeaseUntil, Deadline: job.Deadline}
		claimedLog = &struct {
			job     Job
			created time.Time
		}{
			job: Job{ID: job.ID, DocumentID: job.DocumentID, Kind: JobKind(job.Kind), State: JobQueued, Attempt: job.Attempt, RunID: job.RunID,
				EditorSessionID: &in.EditorSessionID, UpdatedAt: job.QueuedAt},
			created: job.CreatedAt,
		}
		return nil
	})
	if err == nil && claimedLog != nil {
		logTransition(claimedLog.job, JobClaimed, "", claimedLog.created)
	}
	return out, err
}

func claimToken() (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "clm_" + hex.EncodeToString(b), nil
}

// Lease extends a held claim by the lease length, never past the deadline.
func Lease(ctx context.Context, scope store.AccountScope, jobID, token string) (time.Time, error) {
	var until time.Time
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "creative_read"); err != nil {
			return err
		}
		_, err := lockClaim(ctx, tx, jobID, token)
		if err != nil {
			return err
		}
		if _, err := tx.Update(ctx, "creative_scene_jobs",
			"lease_until=LEAST(clock_timestamp()+interval '30 seconds', deadline), updated_at=clock_timestamp()", "id=$2", jobID); err != nil {
			return err
		}
		return tx.QueryRow(ctx, "creative_scene_jobs", "lease_until", "id=$2", jobID).Scan(&until)
	})
	return until, err
}

// lockClaim locks a job and checks that this token still holds it.
func lockClaim(ctx context.Context, tx store.TxAccountScope, jobID, token string) (Job, error) {
	var claimToken *string
	var leaseUntil *time.Time
	job, _, err := scanJob(tx.QueryRowForUpdate(ctx, "creative_scene_jobs", jobColumns, "id=$2", jobID))
	if err != nil {
		return Job{}, err
	}
	if err := tx.QueryRow(ctx, "creative_scene_jobs", "claim_token,lease_until", "id=$2", jobID).Scan(&claimToken, &leaseUntil); err != nil {
		return Job{}, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return Job{}, err
	}
	if job.State != JobClaimed || claimToken == nil || *claimToken != token || leaseUntil == nil || !now.Before(*leaseUntil) {
		return Job{}, ErrJobLeaseLost
	}
	return job, nil
}

// ActiveJob is a running job as the editor sees it: no code, params or claim.
type ActiveJob struct {
	ID        string          `json:"id"`
	Kind      string          `json:"kind"`
	State     string          `json:"state"`
	RunID     *string         `json:"run_id"`
	CreatedAt time.Time       `json:"created_at"`
	Target    json.RawMessage `json:"target"`
}

// ListActive lists a scene's queued and claimed jobs, oldest first.
func ListActive(ctx context.Context, scope store.AccountScope, documentID string) ([]ActiveJob, error) {
	out := []ActiveJob{}
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		if _, err := creativedocument.ReadHeadInSnapshot(ctx, tx, documentID, TypeKey); err != nil {
			return err
		}
		target, _ := creativedocument.SceneShotTarget(ctx)
		rows, err := tx.QueryPage(ctx, "creative_scene_jobs", jobColumns, "document_id=$2 AND state IN ('queued','claimed') AND coalesce(shot_ref->>'shot_id','')=$3",
			[]store.OrderBy{{Column: "created_at"}, {Column: "id"}}, maxActiveJobs, 0, documentID, target.ShotID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			job, created, err := scanJob(rows)
			if err != nil {
				return err
			}
			out = append(out, ActiveJob{ID: job.ID, Kind: string(job.Kind), State: job.State, RunID: job.RunID, CreatedAt: created, Target: activeTarget(job)})
		}
		return rows.Err()
	})
	return out, err
}

// activeTarget is what the editor highlights: the replaced instances, or where
// a new object will appear. Code and params stay out.
func activeTarget(job Job) json.RawMessage {
	if job.Kind != KindBakeModel {
		return json.RawMessage("null")
	}
	var req BakeRequest
	if json.Unmarshal(job.Request, &req) != nil {
		return json.RawMessage("null")
	}
	var target any
	switch req.Target.Op {
	case "add":
		var o struct {
			Name      string          `json:"name"`
			ParentID  *string         `json:"parent_id"`
			Transform json.RawMessage `json:"transform"`
		}
		_ = json.Unmarshal(req.Target.Object, &o)
		target = map[string]any{"op": "add", "object": o}
	case "replace":
		ids := req.Target.ObjectIDs
		if len(ids) == 0 {
			ids = []string{req.Target.ObjectID}
		}
		target = map[string]any{"op": "replace", "object_ids": ids}
	default:
		return json.RawMessage("null")
	}
	b, err := json.Marshal(target)
	if err != nil {
		return json.RawMessage("null")
	}
	return b
}

// CancelRunJobs cancels a run's unfinished jobs, in the transaction that ends
// the run (the run row is already locked, so jobs come after it). Jobs in
// keep outlive the run: it handed them to the background.
func CancelRunJobs(ctx context.Context, tx store.TxAccountScope, runID string, keep []string) error {
	if keep == nil {
		keep = []string{}
	}
	rows, err := tx.Query(ctx, "creative_scene_jobs", "id", "run_id=$2 AND state IN ('queued','claimed') AND NOT (id = ANY($3::text[]))", runID, keep)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	jobs, err := LockJobs(ctx, tx, ids)
	if err != nil {
		return err
	}
	for _, job := range jobs {
		if Terminal(job.State) {
			continue // finished between the read and the lock
		}
		if err := finishJob(ctx, tx, job, JobResult{Failure: &JobFailure{Code: JobCancelled, Message: "运行已结束，任务已取消"}}, false, true, time.Time{}); err != nil {
			return err
		}
	}
	return nil
}

// CancelJobInTx cancels one unfinished job in the caller's transaction: a
// background job the photographer cancels from its card. A job that already
// ended keeps its result.
func CancelJobInTx(ctx context.Context, tx store.TxAccountScope, id string) error {
	jobs, err := LockJobs(ctx, tx, []string{id})
	if err != nil || len(jobs) == 0 || Terminal(jobs[0].State) {
		return err
	}
	return finishJob(ctx, tx, jobs[0], JobResult{Failure: &JobFailure{Code: JobCancelled, Message: "任务已取消"}}, false, true, time.Time{})
}

// finishJob moves a locked job to its terminal state with its result.
func finishJob(ctx context.Context, tx store.TxAccountScope, job Job, res JobResult, expired, cancelled bool, created time.Time) error {
	body, err := json.Marshal(res)
	if err != nil {
		return err
	}
	to := res.state(expired, cancelled)
	if _, err := tx.Update(ctx, "creative_scene_jobs",
		"state=$3, result=$4, claim_token=NULL, editor_session_id=NULL, lease_until=NULL, updated_at=clock_timestamp()",
		"id=$2", job.ID, to, body); err != nil {
		return err
	}
	code := ""
	if res.Failure != nil {
		code = res.Failure.Code
	}
	tx.AfterCommit(func() {
		logTransition(job, to, code, created)
	})
	return nil
}

// libVersion is the geometry library a bake runs against (contract_version 1).
const libVersion = 1

// renderPresets are render_view's automatic framings.
var renderPresets = []string{"overview", "top", "front", "side"}

// AddTarget places a baked model as a new object.
type AddTarget struct {
	Name      string    `json:"name"`
	Transform Transform `json:"transform"`
	ParentID  *string   `json:"parent_id,omitempty"`
}

// ReplaceTarget gives an existing instance (scope this) or every instance of
// its model (all_instances) the baked model.
type ReplaceTarget struct {
	ObjectID string `json:"object_id"`
	Scope    string `json:"scope,omitempty"`
}

// BakeInput is write_model's request for a new bake: the code, or the model
// revision whose code is re-baked with other params.
type BakeInput struct {
	DocumentID            string
	RunID                 string
	ToolCallID            string
	BasedOn               int64
	Add                   *AddTarget
	Replace               *ReplaceTarget
	Params                map[string]any
	Code                  string
	BaseContentRevisionID string
	NameHint              string
}

// CreateBakeJobInTx queues write_model's bake as the run's job. A replace is
// checked against the baseline first, and its target's content units are
// frozen into the job's expected; a conflict there returns no job. The same
// tool call finds the job it already made.
func CreateBakeJobInTx(ctx context.Context, tx store.TxAccountScope, in BakeInput) (Job, *WriteConflict, error) {
	if existing, err := ReadRunJob(ctx, tx, in.RunID, in.ToolCallID); err == nil {
		return existing, nil, nil
	} else if !errors.Is(err, creativedocument.ErrNotFound) {
		return Job{}, nil, err
	}
	if (in.Add == nil) == (in.Replace == nil) {
		return Job{}, nil, invalid("target 须为 add 或 replace 其中之一")
	}
	switch {
	case in.Code == "" && in.BaseContentRevisionID == "":
		return Job{}, nil, invalid("缺少模型来源：生成或重写模型请给 code；只改参数请给 read_scene 返回的 model.content_revision_id，填入 base_content_revision_id")
	case in.Code != "" && in.BaseContentRevisionID != "":
		return Job{}, nil, invalid("code 和 base_content_revision_id 互斥：生成或重写模型保留 code，只改参数保留 base_content_revision_id")
	}
	if len(in.Params) > maxModelParams {
		return Job{}, nil, invalid("params 最多 %d 个", maxModelParams)
	}
	if utf8.RuneCountInString(in.NameHint) > maxNameHintRunes {
		return Job{}, nil, invalid("name_hint 不能超过 %d 个字", maxNameHintRunes)
	}
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return Job{}, nil, err
	}
	if cur.Document.TrashedAt != nil {
		return Job{}, nil, creativedocument.ErrTrashed
	}
	if in.BasedOn < 1 || in.BasedOn > cur.Revision {
		return Job{}, nil, invalid("based_on_revision 须在 1 到当前修订 %d 之间", cur.Revision)
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return Job{}, nil, err
	}
	req := BakeRequest{Code: in.Code, Params: in.Params, LibVersion: libVersion, NameHint: in.NameHint, Expected: map[string]*creativeops.Revision{}}
	if req.Params == nil {
		req.Params = map[string]any{}
	}
	if in.BaseContentRevisionID != "" {
		// Only the params change: the code is the base revision's.
		if err := requireModel(ctx, tx, in.BaseContentRevisionID); err != nil {
			return Job{}, nil, err
		}
		models, err := placedModelsInTx(ctx, tx, []string{in.BaseContentRevisionID})
		if err != nil {
			return Job{}, nil, err
		}
		base := models[in.BaseContentRevisionID].payload.Generator
		if base.Imported() {
			return Job{}, nil, invalid("模型修订 %s 是导入的模型，没有代码，只能换材质或摆放", in.BaseContentRevisionID)
		}
		if base.Merged() {
			return Job{}, nil, invalid("模型修订 %s 是合并的模型，没有代码，只能换材质、做面分配或重新生成", in.BaseContentRevisionID)
		}
		req.Code, req.LibVersion = base.Code, base.LibVersion
	} else if len(in.Code) > maxCodeBytes || !utf8.ValidString(in.Code) {
		return Job{}, nil, invalid("代码须为 1 字节到 64 KiB 的 UTF-8 文本")
	}
	idx := indexObjects(scene.Objects)
	if in.Add != nil {
		target, err := addTarget(scene, idx, *in.Add, in.NameHint)
		if err != nil {
			return Job{}, nil, err
		}
		req.Target = target
	} else {
		target, units, err := replaceTarget(ctx, tx, scene, idx, *in.Replace)
		if err != nil {
			return Job{}, nil, err
		}
		conflict, err := checkBaseline(ctx, tx, cur, in.BasedOn, in.RunID, units)
		if err != nil || conflict != nil {
			return Job{}, conflict, err
		}
		for _, u := range units {
			req.Expected[u] = currentRev(cur.UnitRevs, u)
		}
		req.Target = target
	}
	job, err := CreateJob(ctx, tx, NewJob{DocumentID: in.DocumentID, Kind: KindBakeModel, Request: req, RunID: in.RunID, ToolCallID: in.ToolCallID})
	return job, nil, err
}

// addTarget is a new object for the baked model, its id fixed now so the run
// can refer to it once written.
func addTarget(scene Scene, idx map[string]int, add AddTarget, nameHint string) (BakeTarget, error) {
	name := add.Name
	if name == "" {
		name = nameHint
	}
	if utf8.RuneCountInString(name) > maxNameRunes {
		return BakeTarget{}, invalid("名称不能超过 %d 个字", maxNameRunes)
	}
	if err := validateTransform(add.Transform); err != nil {
		return BakeTarget{}, invalid("transform：%v", err)
	}
	if add.ParentID != nil {
		if _, ok := idx[*add.ParentID]; !ok {
			return BakeTarget{}, invalid("父物件 %s 不存在", *add.ParentID)
		}
	}
	object, err := json.Marshal(map[string]any{"id": newObjectID(), "name": name, "parent_id": add.ParentID, "transform": add.Transform})
	if err != nil {
		return BakeTarget{}, err
	}
	return BakeTarget{Op: "add", Object: object}, nil
}

// replaceTarget applies R4 to a replaced instance: one that shares its model
// revision forks a new model unless every instance changes; otherwise the
// bake becomes the model's next revision. units are the content units the job
// changes.
func replaceTarget(ctx context.Context, tx store.TxAccountScope, scene Scene, idx map[string]int, r ReplaceTarget) (BakeTarget, []string, error) {
	i, ok := idx[r.ObjectID]
	if !ok {
		return BakeTarget{}, nil, invalid("物件 %s 不存在", r.ObjectID)
	}
	o := scene.Objects[i]
	if o.Kind != KindModelInstance || o.Model == nil {
		return BakeTarget{}, nil, invalid("物件 %s 不是模型实例，只能替换模型实例", r.ObjectID)
	}
	if o.Model.Builtin != "" {
		return BakeTarget{}, nil, invalid("物件 %s 是内置模型 %s，不能用代码替换：换模型用 edit_scene 的 set_instance_model，换材质改 material_slots", r.ObjectID, o.Model.Builtin)
	}
	scope := r.Scope
	if scope == "" {
		scope = "this"
	}
	if scope != "this" && scope != "all_instances" {
		return BakeTarget{}, nil, invalid("scope 须为 this 或 all_instances")
	}
	var sharing []string
	for _, other := range scene.Objects {
		if other.ID != o.ID && other.Kind == KindModelInstance && other.Model != nil && other.Model.ContentRevisionID == o.Model.ContentRevisionID {
			sharing = append(sharing, other.ID)
		}
	}
	models, err := placedModelsInTx(ctx, tx, []string{o.Model.ContentRevisionID})
	if err != nil {
		return BakeTarget{}, nil, err
	}
	if m := models[o.Model.ContentRevisionID]; m.usable && m.payload.Generator != nil && m.payload.Generator.Merged() {
		return BakeTarget{}, nil, invalid("物件 %s 的模型是合并的模型，没有代码，只能换材质、做面分配或重新生成", r.ObjectID)
	}
	contentID := models[o.Model.ContentRevisionID].contentID
	target := BakeTarget{Op: "replace", ObjectID: o.ID, Scope: "this"}
	switch {
	case len(sharing) == 0:
		target.BaseContentID = contentID
	case scope == "all_instances":
		target.BaseContentID, target.Scope, target.ObjectIDs = contentID, scope, append([]string{o.ID}, sharing...)
	}
	units := []string{contentUnit(o.ID)}
	for _, id := range target.ObjectIDs[min(1, len(target.ObjectIDs)):] {
		units = append(units, contentUnit(id))
	}
	return target, units, nil
}

// RenderInput is render_view's request: one of a shot, a camera in the
// scene, a viewpoint or a preset framing, the last three at Frame.
type RenderInput struct {
	DocumentID     string
	RunID          string
	ToolCallID     string
	MarkerID       string
	CameraObjectID string
	Viewpoint      *Viewpoint
	Preset         string
	Frame          int
	// Mode is clay (the default when empty) or lit.
	Mode         string
	DepthOfField bool
}

// CreateRenderJobInTx queues render_view's screenshot as the run's job; the
// same tool call finds the job it already made.
func CreateRenderJobInTx(ctx context.Context, tx store.TxAccountScope, r RenderInput) (Job, error) {
	if existing, err := ReadRunJob(ctx, tx, r.RunID, r.ToolCallID); err == nil {
		return existing, nil
	} else if !errors.Is(err, creativedocument.ErrNotFound) {
		return Job{}, err
	}
	given := 0
	for _, set := range []bool{r.MarkerID != "", r.CameraObjectID != "", r.Viewpoint != nil, r.Preset != ""} {
		if set {
			given++
		}
	}
	if given != 1 {
		return Job{}, invalid("shot（marker_id）、camera_object_id、viewpoint、preset 须给出其中一个")
	}
	if r.Frame < 0 || r.Frame > maxFrame {
		return Job{}, invalid("frame 须在 0…%d 之间", maxFrame)
	}
	if r.MarkerID != "" && r.Frame != 0 {
		return Job{}, invalid("按分镜回看时帧由分镜决定，不要再写 frame")
	}
	mode := r.Mode
	if mode == "" {
		mode = PassClay
	}
	if mode != PassClay && mode != PassLit {
		return Job{}, invalid("mode 只能是 clay 或 lit")
	}
	if r.DepthOfField && r.CameraObjectID == "" && r.MarkerID == "" {
		return Job{}, invalid("depth_of_field 只能与分镜或 camera_object_id 一起用：临时视点和预设视角没有光圈和对焦")
	}
	cur, err := creativedocument.ReadCurrentInTx(ctx, tx, r.DocumentID, TypeKey)
	if err != nil {
		return Job{}, err
	}
	if cur.Document.TrashedAt != nil {
		return Job{}, creativedocument.ErrTrashed
	}
	if cur.Document.ShotID != "" && r.MarkerID == cur.Document.ShotID {
		if cur.Document.Framing.Missing {
			return Job{}, invalid("当前分镜需要重新指定机位")
		}
		r.MarkerID, r.CameraObjectID, r.Frame = "", cur.Document.Framing.CameraObjectID, cur.Document.Framing.Frame
	}
	switch {
	case r.MarkerID != "" || r.CameraObjectID != "":
		scene, err := decodeScene(cur.Content.Payload)
		if err != nil {
			return Job{}, err
		}
		camera, frame := r.CameraObjectID, r.Frame
		if r.MarkerID != "" {
			m, err := boundMarker(scene, r.MarkerID)
			if err != nil {
				return Job{}, err
			}
			camera, frame = m.CameraObjectID, m.Frame
		}
		shown := EvaluateAt(scene, frame)
		i, ok := indexObjects(shown.Objects)[camera]
		if !ok || shown.Objects[i].Kind != KindCamera {
			return Job{}, invalid("物件 %s 不是场景里的摄像机", camera)
		}
		if c := shown.Objects[i].Camera; r.DepthOfField && (c == nil || c.DepthOfField == nil || !*c.DepthOfField) {
			return Job{}, invalid("摄像机 %s 在第 %d 帧没有打开景深：先用 edit_scene 把 depth_of_field 设为 true，再按景深回看", camera, frame)
		}
	case r.Viewpoint != nil:
		v := r.Viewpoint
		for _, x := range append(v.Position[:], v.Target[:]...) {
			if !in(x, -maxPositionM, maxPositionM) {
				return Job{}, invalid("视点坐标每轴须在 ±%d m 以内", maxPositionM)
			}
		}
		if v.Position == v.Target {
			return Job{}, invalid("视点位置与目标不能重合")
		}
		if !in(v.FocalMM, 8, 800) {
			return Job{}, invalid("focal_mm 须在 8 到 800 之间")
		}
	case !slices.Contains(renderPresets, r.Preset):
		return Job{}, invalid("preset 须为 overview、top、front 或 side")
	}
	req := RenderRequest{MarkerID: r.MarkerID, CameraObjectID: r.CameraObjectID, Viewpoint: r.Viewpoint, Preset: r.Preset, Frame: r.Frame, Mode: mode, DepthOfField: r.DepthOfField}
	return CreateJob(ctx, tx, NewJob{EvaluatedRevision: cur.Revision, DocumentID: r.DocumentID, Kind: KindRenderView, Request: req, RunID: r.RunID, ToolCallID: r.ToolCallID})
}

// ExportRequest is an export_shots job's request: the shots, or for a scene
// without shots the cameras, and passes to render, and where the images go
// (design「export_shots 任务」). Exactly one of MarkerIDs and CameraObjectIDs
// is set.
type ExportRequest struct {
	MarkerIDs             []string `json:"marker_ids,omitempty"`
	CameraObjectIDs       []string `json:"camera_object_ids,omitempty"`
	Frame                 *int     `json:"frame,omitempty"`
	Passes                []string `json:"passes"`
	CanvasID              string   `json:"canvas_id"`
	SceneNodeID           string   `json:"scene_node_id"`
	TransparentBackground *bool    `json:"transparent_background,omitempty"`
}

// ExportJobInput is export_shots: shots and cameras both left out mean
// every shot in frame order, or every camera in object order for a scene
// without shots; passes left out mean clay and line.
type ExportJobInput struct {
	DocumentID            string
	RunID                 string
	ToolCallID            string
	CanvasID              string
	MarkerIDs             []string
	CameraObjectIDs       []string
	Frame                 *int
	Passes                []string
	TransparentBackground *bool
}

// defaultExportPasses are export_shots' passes when it names none: lit is
// asked for, as the photographer's dialog leaves it off in the clay look.
var defaultExportPasses = []string{PassClay, PassLine}

// CreateExportJobInTx queues export_shots for the run's canvas. The scene
// node on that canvas is fixed now; a scene not on it makes no job.
func CreateExportJobInTx(ctx context.Context, tx store.TxAccountScope, in ExportJobInput) (Job, error) {
	if existing, err := ReadRunJob(ctx, tx, in.RunID, in.ToolCallID); err == nil {
		return existing, nil
	} else if !errors.Is(err, creativedocument.ErrNotFound) {
		return Job{}, err
	}
	if in.CanvasID == "" {
		return Job{}, invalid("这次对话没有画布，导出图无处可放")
	}
	cur, err := creativedocument.ReadCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return Job{}, err
	}
	if cur.Document.TrashedAt != nil {
		return Job{}, creativedocument.ErrTrashed
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return Job{}, err
	}
	if in.Frame != nil && (*in.Frame < 0 || *in.Frame > maxFrame) {
		return Job{}, invalid("frame 须在 0…%d 之间", maxFrame)
	}
	if len(in.MarkerIDs) > 0 && len(in.CameraObjectIDs) > 0 {
		return Job{}, invalid("shots（marker_ids）与 camera_object_ids 只能给一个")
	}
	markers, cameras := in.MarkerIDs, in.CameraObjectIDs
	if cur.Document.ShotID != "" && len(cameras) == 0 && (len(markers) == 0 || len(markers) == 1 && markers[0] == cur.Document.ShotID) {
		frame := cur.Document.Framing
		if frame.Missing {
			return Job{}, invalid("当前分镜需要重新指定机位")
		}
		markers = nil
		cameras = []string{frame.CameraObjectID}
		in.Frame = &frame.Frame
	}
	if len(markers) == 0 && len(cameras) == 0 {
		for _, m := range scene.Timeline.Markers {
			markers = append(markers, m.ID)
		}
		if len(markers) == 0 {
			for _, o := range scene.Objects {
				if o.Kind == KindCamera {
					cameras = append(cameras, o.ID)
				}
			}
		}
		if len(markers) == 0 && len(cameras) == 0 {
			return Job{}, invalid("场景里还没有摄像机：先用 edit_scene 添加摄像机再导出")
		}
	}
	if len(markers) > 0 && in.Frame != nil {
		return Job{}, invalid("按分镜导出时帧号由分镜决定，不能传 frame；若要导出指定帧请传 camera_object_ids")
	}
	if err := checkExportMarkers(scene, markers); err != nil {
		return Job{}, err
	}
	idx := indexObjects(scene.Objects)
	seen := map[string]bool{}
	for _, id := range cameras {
		i, ok := idx[id]
		if !ok || scene.Objects[i].Kind != KindCamera {
			return Job{}, invalid("物件 %s 不是场景里的摄像机", id)
		}
		if seen[id] {
			return Job{}, invalid("摄像机 %s 重复", id)
		}
		seen[id] = true
	}
	rows := len(markers) + len(cameras)
	passes := in.Passes
	if len(passes) == 0 {
		passes = defaultExportPasses
	}
	used := map[string]bool{}
	for _, p := range passes {
		if !slices.Contains(Passes, p) || used[p] {
			return Job{}, invalid("passes 只能是 clay、line、lit，且不重复")
		}
		used[p] = true
	}
	// Columns go in the canonical pass order whatever order was asked.
	passes = slices.DeleteFunc(slices.Clone(Passes), func(p string) bool { return !used[p] })
	if n := rows * len(passes); rows > maxExportShots || n > maxExportImages {
		return Job{}, creativeops.Explain(creativedocument.ErrSizeLimit, "一次最多导出 %d 张图（%d 个分镜或摄像机），现在是 %d 张", maxExportImages, maxExportShots, n)
	}
	node, err := creativecanvas.DocumentNodeInTx(ctx, tx, in.CanvasID, in.DocumentID)
	if errors.Is(err, creativecanvas.ErrNotFound) {
		return Job{}, invalid("这个场景不在当前画布上，导出图无处可放")
	}
	if err != nil {
		return Job{}, err
	}
	req := ExportRequest{MarkerIDs: markers, CameraObjectIDs: cameras, Frame: in.Frame, Passes: passes, CanvasID: in.CanvasID, SceneNodeID: node, TransparentBackground: in.TransparentBackground}
	return CreateJob(ctx, tx, NewJob{EvaluatedRevision: cur.Revision, DocumentID: in.DocumentID, Kind: KindExportShots, Request: req, RunID: in.RunID, ToolCallID: in.ToolCallID})
}

// boundMarker is shot id of s with the camera it is bound to in s.
func boundMarker(s Scene, id string) (Marker, error) {
	i := slices.IndexFunc(s.Timeline.Markers, func(m Marker) bool { return m.ID == id })
	if i < 0 {
		return Marker{}, invalid("分镜 %s 不存在", id)
	}
	m := s.Timeline.Markers[i]
	if m.CameraObjectID == "" {
		return Marker{}, invalid("%s未绑定摄像机：先用 edit_scene 的 update_shot 给它绑定摄像机", markerLabel(*s.Timeline, id))
	}
	if j, ok := indexObjects(s.Objects)[m.CameraObjectID]; !ok || s.Objects[j].Kind != KindCamera {
		return Marker{}, invalid("%s绑定的摄像机 %s 已删除：先用 edit_scene 的 update_shot 换绑摄像机", markerLabel(*s.Timeline, id), m.CameraObjectID)
	}
	return m, nil
}

// checkExportMarkers refuses repeated or unknown shots and lists every shot
// that has no camera to export through.
func checkExportMarkers(s Scene, ids []string) error {
	seen := map[string]bool{}
	var unbound []string
	for _, id := range ids {
		if seen[id] {
			return invalid("分镜 %s 重复", id)
		}
		seen[id] = true
		if _, err := boundMarker(s, id); err != nil {
			if !slices.ContainsFunc(s.Timeline.Markers, func(m Marker) bool { return m.ID == id }) {
				return err
			}
			unbound = append(unbound, markerLabel(*s.Timeline, id)+"（"+id+"）")
		}
	}
	if len(unbound) > 0 {
		return invalid("这些分镜没有可用的摄像机，不能导出：%s。先用 edit_scene 的 update_shot 绑定摄像机", strings.Join(unbound, "、"))
	}
	return nil
}
