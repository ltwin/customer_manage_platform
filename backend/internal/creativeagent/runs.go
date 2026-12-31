package creativeagent

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var extensionCurrentInputsOnly func(*creativeskill.Snapshot) bool

var (
	// ErrBusy means the conversation's write slot is already held. It is not
	// a failure of the request: the same words submitted after the current run
	// finishes will be accepted.
	ErrBusy = errors.New("creative agent write slot is busy")
	// ErrBudgetExceeded is the gateway's refusal translated into this package's
	// vocabulary, the same way the content store's refusals are — llmgateway's
	// own sentinels are not mapped at the HTTP edge.
	ErrBudgetExceeded = errors.New("creative agent budget exceeded")
	// ErrModelCapability covers both "this deployment disabled the model" and
	// "the model cannot serve this request". A photographer can act on either by
	// choosing another model, and neither is a malformed request.
	ErrModelCapability = errors.New("creative agent model cannot serve this request")
	// ErrEgressRequired means the authorisation on file does not cover what this
	// run would send. It is deliberately distinct from ErrConsentRevoked: one
	// was never granted, the other was taken back.
	ErrEgressRequired = errors.New("creative egress consent does not cover this run")
	// ErrLibraryClosed is ErrEgressRequired for one reason the photographer can
	// name: library search was closed while the run still held what library
	// reads returned. It answers to errors.Is(err, ErrEgressRequired) so every
	// gate keeps refusing it; only the reason told to the photographer differs.
	ErrLibraryClosed = fmt.Errorf("%w: library search closed", ErrEgressRequired)
	// ErrRunState is a run asked to do something its current state forbids.
	ErrRunState = errors.New("creative run state does not allow this")
)

// BusyError names the run that actually holds the slot, so the photographer is
// told which piece of work to wait for rather than just "busy". It answers to
// errors.Is(err, ErrBusy) so callers that do not need the id stay simple.
type BusyError struct{ ActiveRunID string }

func (BusyError) Error() string        { return ErrBusy.Error() }
func (BusyError) Is(target error) bool { return target == ErrBusy }

// callerService is this application's name in the gateway's ledger. It is fixed
// forever: the reservation and request identities are derived from it, so a
// change would detach every recorded hold from the run that owns it. The
// underscore is not a style choice — the ledger's own column refuses anything
// outside [a-z0-9_].
const callerService = "creative_agent"

// jobRunKind is the queue task that advances one run. The payload carries the
// run id and nothing else; the worker re-reads every fact from the database.
const jobRunKind = "creative_agent_run"

const runEventSchemaVersion = 1

// Run states. Only a subset is written in this milestone; the set is the
// column's domain, declared whole so a later milestone adds a transition rather
// than discovering the vocabulary.
const (
	RunQueued       = "queued"
	RunRunning      = "running"
	RunWaitingInput = "waiting_input"
	RunWaitingApply = "waiting_apply"
	// RunWaitingClient is a run parked on client jobs (a scene bake or
	// screenshot an open workspace tab runs). It holds no slot and no lease.
	RunWaitingClient = "waiting_client"
	RunReconciling   = "reconciling"
	RunSucceeded     = "succeeded"
	RunPartial       = "partial"
	RunFailed        = "failed"
	RunCancelled     = "cancelled"
)

// Seq is a run's event cursor. It crosses the API as a decimal string for the
// same reason a revision does, but zero is a real value here: it means nothing
// has been recorded yet, where a revision of zero would mean a row that was
// never written. Reusing Revision would make "nothing pruned" unencodable.
type Seq int64

func (s Seq) MarshalJSON() ([]byte, error) {
	if s < 0 {
		return nil, creativeops.ErrValidation
	}
	return json.Marshal(strconv.FormatInt(int64(s), 10))
}

func (s *Seq) UnmarshalJSON(data []byte) error {
	var text string
	if err := json.Unmarshal(data, &text); err != nil || text == "" || (len(text) > 1 && text[0] == '0') {
		return creativeops.ErrValidation
	}
	value, err := strconv.ParseInt(text, 10, 64)
	if err != nil || value < 0 || strconv.FormatInt(value, 10) != text {
		return creativeops.ErrValidation
	}
	*s = Seq(value)
	return nil
}

// Run is what a reader is told about one execution. Sequence counters cross the
// API as decimal strings for the same reason ordinals do.
type Run struct {
	ID               string `json:"id"`
	WaitingToken     string `json:"waiting_token,omitempty"`
	WaitReason       string `json:"wait_reason,omitempty"`
	SourceRunID      string `json:"source_run_id,omitempty"`
	ConversationID   string `json:"conversation_id"`
	CanvasID         string `json:"canvas_id"`
	TriggerMessageID string `json:"trigger_message_id"`
	EgressConsentID  string `json:"egress_consent_id"`
	ModelKey         string `json:"model_key"`
	ReasoningEffort  string `json:"reasoning_effort,omitempty"`
	SkillID          string `json:"skill_id,omitempty"`
	SkillVersionID   string `json:"skill_version_id,omitempty"`
	// Kind is chat for an ordinary turn and compact for a /compact request,
	// which only summarises the conversation and never answers.
	Kind string `json:"kind"`
	// TriggerKind is background_tool for a run a finished background task
	// opened; empty for the existing entries.
	TriggerKind      string               `json:"trigger_kind,omitempty"`
	State            string               `json:"state"`
	SettlementState  string               `json:"settlement_state"`
	ErrorCode        string               `json:"error_code,omitempty"`
	LimitsVersion    string               `json:"limits_version"`
	Revision         creativeops.Revision `json:"revision"`
	LastEventSeq     Seq                  `json:"last_event_seq"`
	PrunedThroughSeq Seq                  `json:"pruned_through_seq"`
	DeadlineAt       time.Time            `json:"deadline_at"`
	CreatedAt        time.Time            `json:"created_at"`
	StartedAt        *time.Time           `json:"started_at,omitempty"`
	FinishedAt       *time.Time           `json:"finished_at,omitempty"`
}

const runColumns = "id,conversation_id,canvas_id,trigger_message_id,egress_consent_id,model_key," +
	"model_snapshot," +
	"skill_id,skill_version_id,state,settlement_state,error_code,limits_version,revision," +
	"last_event_seq,pruned_through_seq,deadline_at,created_at,started_at,finished_at,waiting_token,wait_reason,source_run_id,kind,trigger_kind"

func reasoningEffortFromSnapshot(raw []byte) string {
	if len(raw) == 0 {
		return ""
	}
	var snap struct {
		ReasoningEffort string `json:"reasoning_effort"`
	}
	if json.Unmarshal(raw, &snap) != nil {
		return ""
	}
	return snap.ReasoningEffort
}

// applyFrozenReasoningEffort binds a run's frozen effort onto the live catalog
// model. Runs created with an explicit or fixed effort must be served at that
// exact effort; withdrawing an effort refuses the run instead of silently
// switching tiers.
func applyFrozenReasoningEffort(model *llmgateway.ModelConfig, frozenEffort string) (string, error) {
	if frozenEffort == "" {
		return "", nil
	}
	if len(model.Capability.ReasoningEfforts) > 0 {
		if !slices.Contains(model.Capability.ReasoningEfforts, frozenEffort) {
			return "", ErrModelCapability
		}
		model.ReasoningEffort = frozenEffort
		return frozenEffort, nil
	}
	if model.ReasoningEffort == frozenEffort {
		return "", nil
	}
	return "", ErrModelCapability
}

// optionalString distinguishes an omitted JSON field from an explicit value
// (including null or ""), so OpenAPI non-nullable enum fields never silently
// coerce null or "" to the model default.
type optionalString struct {
	set   bool
	value string
}

func (o *optionalString) UnmarshalJSON(data []byte) error {
	o.set = true
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		return creativeops.ErrValidation
	}
	return json.Unmarshal(data, &o.value)
}

func scanRun(row interface{ Scan(...any) error }) (Run, error) {
	var r Run
	var modelSnapshot []byte
	var skillID, versionID, errorCode, waiting, reason, source, trigger *string
	var revision, lastSeq, prunedSeq int64
	if err := row.Scan(&r.ID, &r.ConversationID, &r.CanvasID, &r.TriggerMessageID, &r.EgressConsentID,
		&r.ModelKey, &modelSnapshot, &skillID, &versionID, &r.State, &r.SettlementState, &errorCode, &r.LimitsVersion,
		&revision, &lastSeq, &prunedSeq, &r.DeadlineAt, &r.CreatedAt, &r.StartedAt, &r.FinishedAt, &waiting, &reason, &source, &r.Kind, &trigger); err != nil {
		return Run{}, err
	}
	r.ReasoningEffort = reasoningEffortFromSnapshot(modelSnapshot)
	if trigger != nil {
		r.TriggerKind = *trigger
	}
	if waiting != nil {
		r.WaitingToken = *waiting
	}
	if reason != nil {
		r.WaitReason = *reason
	}
	if source != nil {
		r.SourceRunID = *source
	}
	r.Revision = creativeops.Revision(revision)
	r.LastEventSeq, r.PrunedThroughSeq = Seq(lastSeq), Seq(prunedSeq)
	if skillID != nil {
		r.SkillID = *skillID
	}
	if versionID != nil {
		r.SkillVersionID = *versionID
	}
	if errorCode != nil {
		r.ErrorCode = *errorCode
	}
	return r, nil
}

// instructionSchemaVersion is the submission protocol's own number. It is not
// the message body's: one describes what a client may send, the other what the
// server stored, and they change for different reasons.
const instructionSchemaVersion = 1

// Instruction is one submission, exactly as the contract declares it. It is
// nested rather than flattened into the run's own fields so the schema the
// OpenAPI document froze and the struct that parses it are the same shape —
// there is no generated binding between them yet, and two spellings of one
// protocol is how they drift.
type Instruction struct {
	SchemaVersion int                  `json:"schema_version"`
	Segments      []InstructionSegment `json:"instruction_segments"`
}

type createRun struct {
	ConversationID  string                         `json:"conversation_id"`
	Instruction     Instruction                    `json:"instruction"`
	ModelKey        string                         `json:"model_key"`
	ReasoningEffort optionalString                 `json:"reasoning_effort"`
	SceneContext    *SceneContext                  `json:"scene_context"`
	ImageContext    *creativeimagedoc.AgentContext `json:"image_context"`
}

// CreateRun turns one submission into work. Everything that makes the run real
// — the photographer's message, the frozen inputs, the write slot, the budget
// hold, the first event and the queue entry — commits together or not at all.
// A visible run with no queued task, or a queued task with no visible run,
// would each be a way for work to disappear.
//
// The skill is resolved before this transaction opens. A platform skill belongs
// to the platform owner, so reading it needs that owner's scope and can
// never happen inside this one; what makes the pre-read sound is that a version
// is immutable. Its availability is the mutable part, and that is re-checked
// before dispatch, which is where the invariant actually has to hold.
func (s *Service) CreateRun(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	var input createRun
	var model llmgateway.ModelConfig
	// The bounded pre-read. Its cost is paid on every call, but its refusal is
	// deferred into Validate, which a replayed operation never reaches: a retry
	// of a submission that already succeeded must return the original receipt
	// even if the skill it named has since been withdrawn.
	var resolved ResolvedInstruction
	var resolveErr error
	if err := creativeops.Decode(command.Payload, &input); err == nil {
		resolved, resolveErr = s.ResolveInstruction(ctx, scope, input.Instruction.Segments)
	}
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: "agent.create_run", Capability: "agent_start",
		Validate: func(raw json.RawMessage) error {
			input = createRun{}
			if err := creativeops.Decode(raw, &input); err != nil {
				return err
			}
			if err := input.validateEditor(raw); err != nil {
				return err
			}
			if input.ConversationID == "" ||
				input.Instruction.SchemaVersion != instructionSchemaVersion || !input.SceneContext.valid() {
				return creativeops.ErrValidation
			}
			if err := validSegments(input.Instruction.Segments); err != nil {
				return err
			}
			if resolveErr != nil {
				return resolveErr
			}
			var err error
			if model, err = s.models.Model(input.ModelKey); err != nil {
				// An unknown key is a malformed request — the client was handed
				// the catalog. A disabled one is a real model this deployment
				// currently cannot reach, which the photographer can act on.
				if errors.Is(err, llmgateway.ErrNotFound) {
					return creativeops.ErrValidation
				}
				return ErrModelCapability
			}
			if input.ReasoningEffort.set {
				if !llmgateway.ValidReasoningEffort(input.ReasoningEffort.value) {
					return creativeops.ErrValidation
				}
				if !slices.Contains(model.Capability.ReasoningEfforts, input.ReasoningEffort.value) {
					return ErrModelCapability
				}
				model.ReasoningEffort = input.ReasoningEffort.value
			}
			return nil
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
			now, err := tx.CreativeNow(ctx)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			runID, err := creativeops.NewResourceID("ccrn")
			if err != nil {
				return creativeops.Outcome{}, err
			}
			claim, err := randomClaimToken()
			if err != nil {
				return creativeops.Outcome{}, err
			}
			deadline := now.Add(s.limits.RunDuration())

			var canvasOfConversation string
			if err := tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", input.ConversationID).Scan(&canvasOfConversation); err != nil {
				if errors.Is(err, store.ErrNoRows) {
					return creativeops.Outcome{}, ErrNotFound
				}
				return creativeops.Outcome{}, err
			}
			if err := creativecanvas.LockProjectForWorkInTx(ctx, tx, canvasOfConversation); err != nil {
				return creativeops.Outcome{}, err
			}
			// Lock order: the project row (above), the conversation's write slot, then the gateway's group and
			// budget rows, then the conversation, then the account's consent
			// state, then the content revisions.
			if err := acquireSlotInTx(ctx, tx, input.ConversationID, runID, claim, now); err != nil {
				return creativeops.Outcome{}, err
			}
			reservation, err := s.reserveInTx(ctx, tx, runID, model, deadline)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			conversation, err := lockOpenConversationInTx(ctx, tx, input.ConversationID)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			canvasID := conversation.CanvasID
			// The account's consent in force. There is no per-message
			// authorisation: what the message references is checked below for
			// ownership, display rights and data class, and the run records
			// the consent it was admitted under.
			consent, err := effectiveConsentInTx(ctx, tx, "")
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if resolved.Skill != nil {
				if modelSupportsSkill(resolved.Skill.Snapshot.Manifest, model.Capability) != "" {
					return creativeops.Outcome{}, ErrModelCapability
				}
				h := runtimeHandler{service: s, libraryEnabled: consent.Scope.Mode == ScopeAccountLibrary && consentHas(consent, "media_metadata")}
				h.held.Model = model
				if h.skillUnavailable(resolved.Skill.Snapshot) != "" {
					return creativeops.Outcome{}, ErrUnsupportedSegment
				}
			}
			// The second read of every named revision, inside the transaction
			// that creates the run. The first one happened before this function
			// and could have been overtaken by a withdrawal; this one cannot.
			imageCount := 0
			for _, ref := range resolved.ContentRefs {
				rev, err := creativecontent.RequireUsable(ctx, tx, ref.RevisionID, "display")
				if err != nil {
					return creativeops.Outcome{}, translateContent(err)
				}
				if rev.Kind == "image" {
					imageCount++
					if imageCount > s.limits.ImagePreviewCount {
						return creativeops.Outcome{}, ErrLimit
					}
					if !model.Capability.ImageInput || s.images == nil {
						return creativeops.Outcome{}, ErrModelCapability
					}
					if !consentHas(consent, "image_preview") {
						return creativeops.Outcome{}, ErrEgressRequired
					}
				}
				// A card's text leaves as media metadata; refuse before the run
				// reserves budget, not when the worker assembles it.
				if rev.Kind == creativecontent.CharacterKind && !consentHas(consent, "media_metadata") {
					return creativeops.Outcome{}, ErrEgressRequired
				}
			}

			// A referenced scene is canvas metadata too, but unlike the
			// editor's scene it is part of what was asked: dropping it would
			// send a different instruction, so its absence is refused.
			if slices.ContainsFunc(resolved.Body.Blocks, func(b Block) bool { return b.Type == "scene_ref" }) &&
				!consentHas(consent, "canvas_metadata") {
				return creativeops.Outcome{}, ErrEgressRequired
			}
			if scene := input.SceneContext; scene != nil && scene.Shot != nil {
				if !creativedocument.SceneShotsWritable() {
					return creativeops.Outcome{}, creativedocument.ErrShotReadOnly
				}
				if !consentHas(consent, "canvas_metadata") {
					return creativeops.Outcome{}, ErrEgressRequired
				}
				ctx = creativedocument.WithSceneShot(ctx, scene.Shot.Target(scene.DocumentID))
				if _, err := creativecanvas.DocumentNodeInTx(ctx, tx, canvasID, scene.DocumentID); err != nil {
					return creativeops.Outcome{}, ErrNotFound
				}
			}
			referenced, err := fillSceneRefsInTx(ctx, tx, resolved.Body)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if err = fillImageRefsInTx(ctx, tx, canvasID, consent, resolved.Body); err != nil {
				return creativeops.Outcome{}, err
			}
			// The references are charged again now that their names are known.
			resolved.Bytes = bodyBytes(resolved.Body)
			// Scenes are canvas metadata: told only under a consent that lets
			// the canvas leave, like the canvas line.
			var scenes []sceneInput
			if consentHas(consent, "canvas_metadata") {
				if scenes, err = sceneInputsInTx(ctx, tx, input.ConversationID, input.SceneContext, referenced); err != nil {
					return creativeops.Outcome{}, err
				}
			}

			var selection *creativeimagedoc.AgentSelection
			if input.ImageContext != nil {
				var line sceneInput
				line, selection, err = imageInputInTx(ctx, tx, canvasID, consent, *input.ImageContext)
				if err != nil {
					return creativeops.Outcome{}, err
				}
				scenes = append(scenes, line)
			}
			trigger, err := s.appendMessageInTx(ctx, tx, input.ConversationID, newMessage{
				Role: "user", Status: "complete", Body: withSceneSelection(resolved.Body, scenes), RunID: runID,
				ContentRefs: resolved.ContentRefs, SkillRefs: resolved.SkillRefs(),
			})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			editing := ""
			if input.SceneContext != nil {
				editing = input.SceneContext.DocumentID
			}
			run, err := s.openRunInTx(ctx, tx, openRun{
				ID: runID, ConversationID: input.ConversationID, CanvasID: canvasID, Trigger: trigger,
				ConsentID: consent.ID, Model: model, Resolved: resolved, Scenes: scenes, EditingScene: editing, ImageSelection: selection,
				ClaimToken: claim, ReservationID: reservation.ID, Deadline: deadline, Now: now,
				// Deterministic per run, so a retried creation cannot enqueue a
				// second task for work that already has one.
				JobOperationID: uuid.NewSHA1(uuid.MustParse(command.OperationID), []byte(jobRunKind+":"+runID)).String(),
				JobCreatedAt:   command.CreatedAt,
			})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if dest, ok := creativedocument.SceneShotTarget(ctx); ok {
				if _, err = tx.Update(ctx, "creative_agent_runs", "scene_target=$3", "id=$2", runID, dest); err != nil {
					return creativeops.Outcome{}, err
				}
			}
			response, err := json.Marshal(run)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			revision := run.Revision
			return creativeops.Outcome{HTTPStatus: 202, Response: response,
				ResultKind: "agent_run", ResultID: &run.ID, ResultRevision: &revision}, nil
		},
	}, command)
}

// openRun is what a new run starts from once its slot, budget hold,
// conversation and consent are held and its trigger message exists: the
// photographer's submission, or a background task's notice.
type openRun struct {
	ID, ConversationID, CanvasID string
	Trigger                      Message
	ConsentID                    string
	Model                        llmgateway.ModelConfig
	Resolved                     ResolvedInstruction
	Scenes                       []sceneInput
	EditingScene                 string
	ImageSelection               *creativeimagedoc.AgentSelection
	ClaimToken, ReservationID    string
	Deadline, Now                time.Time
	// TriggerKind is empty for the existing entries, background_tool for a
	// run a finished background task opened.
	TriggerKind    string
	JobOperationID string
	JobCreatedAt   time.Time
}

// openRunInTx is the shared tail of creating a run (agent-tool-background
// 3.2): history, the run row, its frozen inputs, its skill, the accepted
// event and its job, in the caller's transaction.
func (s *Service) openRunInTx(ctx context.Context, tx store.TxAccountScope, in openRun) (Run, error) {
	// The scene lines are sent with every request, so they come out of
	// the history's share like the submission does.
	planned := in.Resolved
	planned.Bytes += sceneInputBytes(in.Scenes)
	history, err := s.planHistoryInTx(ctx, tx, in.ConversationID, in.ConsentID, int64(in.Trigger.Ordinal), in.Model, planned, initialFocus(planned.Body.Blocks, in.Scenes))
	if err != nil {
		return Run{}, err
	}
	run, err := s.insertRunInTx(ctx, tx, runInsert{
		ID: in.ID, ConversationID: in.ConversationID, CanvasID: in.CanvasID,
		TriggerMessageID: in.Trigger.ID, ConsentID: in.ConsentID, Model: in.Model,
		Skill: in.Resolved.Skill, ClaimToken: in.ClaimToken, ReservationID: in.ReservationID,
		Deadline: in.Deadline, Now: in.Now, Kind: history.Kind, Compaction: history.Plan, TriggerKind: in.TriggerKind,
	})
	if err != nil {
		return Run{}, err
	}
	if in.ImageSelection != nil && history.Kind != runKindCompact {
		if err := creativeimagedoc.BindAgentSelectionInTx(ctx, tx, in.ID, in.Deadline, in.ImageSelection); err != nil {
			return Run{}, err
		}
	}
	if err := s.freezePlannedInputsInTx(ctx, tx, in.ID, history, in.Resolved.Body.Blocks, in.Scenes, in.EditingScene); err != nil {
		return Run{}, err
	}
	if in.Resolved.Skill != nil {
		snapshot := in.Resolved.Skill.Snapshot
		if err := tx.Insert(ctx, "creative_run_skill_refs",
			[]string{"run_id", "segment_ordinal", "skill_id", "skill_version_id", "skill_owner_account_id", "digest"},
			in.ID, in.Resolved.Skill.SegmentOrdinal, snapshot.SkillID, snapshot.ID,
			snapshot.OwnerAccountID, snapshot.Digest); err != nil {
			return Run{}, err
		}
	}
	if run.LastEventSeq, err = appendRunEventInTx(ctx, tx, in.ID, "run.accepted",
		map[string]string{"state": RunQueued, "run_revision": "1"}); err != nil {
		return Run{}, err
	}
	task, err := json.Marshal(runTask{RunID: in.ID})
	if err != nil {
		return Run{}, err
	}
	if _, err := jobs.EnqueueInTx(ctx, tx.Jobs(s.runtime), jobs.Request{
		Kind:        jobRunKind,
		OperationID: in.JobOperationID,
		CreatedAt:   in.JobCreatedAt,
		Payload:     task,
	}); err != nil {
		return Run{}, err
	}
	return run, nil
}

// plannedHistory is what a new run will carry as history and whether it
// compacts first. A run that compacts freezes its history in the worker, from
// the checkpoint the compaction leaves; every other run freezes it here.
type plannedHistory struct {
	Kind       string
	Projection historyProjection
	Plan       *compactionPlan
}

// planHistoryInTx projects the conversation for a new run and decides whether
// the run compacts first: when the request it would send reaches the
// compaction line of the model's window (design §8.1), or when the creator
// asked with /compact.
func (s *Service) planHistoryInTx(ctx context.Context, tx store.TxAccountScope, conversationID, consentID string, before int64,
	model llmgateway.ModelConfig, resolved ResolvedInstruction, entry toolFocus) (plannedHistory, error) {
	var skill *creativeskill.Snapshot
	if resolved.Skill != nil {
		skill = &resolved.Skill.Snapshot
		// A narrowly scoped platform review uses only the submitted images
		// and instruction. Older guesses and tool previews stay in chat.
		if extensionCurrentInputsOnly != nil && resolved.Command == "" && extensionCurrentInputsOnly(skill) {
			return plannedHistory{Kind: runKindChat}, nil
		}
	}
	measure, err := s.currentMeasureInTx(ctx, tx, conversationID, consentID, model, skill, entry)
	if err != nil {
		return plannedHistory{}, err
	}
	// What is left of one request after the submission and the skill's own
	// instructions have taken their share. History fills the remainder rather
	// than competing for a second budget: instructions the creator chose
	// outrank turns they can still scroll back to.
	own := resolved.Bytes + skillInstructionBytes(resolved.Skill)
	budget := s.historyBudget(model, measure).without(own)
	query := projectionQuery{ConversationID: conversationID, Before: before, Budget: budget, WithReasoning: model.HandsBackReasoning()}
	if resolved.Skill != nil {
		query.CurrentSkill = resolved.Skill.Snapshot.ID
	}
	projection, err := s.projectHistoryInTx(ctx, tx, query)
	if err != nil {
		return plannedHistory{}, err
	}
	out := plannedHistory{Kind: runKindChat, Projection: projection}
	tokens := measure.Ratio.tokens(measure.Fixed+own) + projection.estimatedTokens(measure.Ratio)
	// What the provider last counted, unless a checkpoint has changed what
	// the conversation carries since.
	if measure.Last > 0 && (projection.Checkpoint == nil || projection.Checkpoint.CreatedAt.Before(measure.LastAt)) {
		tokens = max(tokens, int(measure.Last)+measure.Ratio.tokens(own))
	}
	if resolved.Command == compactCommand {
		plan := s.planCompaction(projection, compactTriggerManual, resolved.CommandArgs, before, tokens)
		out.Kind, out.Plan = runKindCompact, &plan
		return out, nil
	}
	if line := compactAt(s.limits, model); line > 0 && (tokens >= line || projection.Unscanned || projection.Kept < len(projection.Turns)) {
		if plan := s.planCompaction(projection, compactTrigger, "", before, tokens); plan.CoversThrough > plan.From {
			plan.RequestBytes = own
			out.Plan = &plan
		}
	}
	return out, nil
}

// freezePlannedInputsInTx writes what the run was planned to carry. A compact
// run carries nothing; a run that compacts first leaves room for the history
// its worker will freeze.
func (s *Service) freezePlannedInputsInTx(ctx context.Context, tx store.TxAccountScope, runID string, planned plannedHistory, blocks []Block, scenes []sceneInput, editing string) error {
	switch {
	case planned.Kind == runKindCompact:
		return nil
	case planned.Plan != nil:
		return s.freezeRequestInputsInTx(ctx, tx, runID, blocks, scenes, deferredHistoryOrdinal, editing)
	}
	next, err := freezeHistoryInputsInTx(ctx, tx, runID, planned.Projection)
	if err != nil {
		return err
	}
	return s.freezeRequestInputsInTx(ctx, tx, runID, blocks, scenes, next, editing)
}

// fillSceneRefsInTx completes the scene_ref placeholders with the scenes as
// they are in this transaction, so the message's snapshot and the run's
// inputs are one read. It returns the distinct scenes referenced. An object
// no longer in its scene is kept and marked, never dropped: it was part of
// what the photographer asked about.
func fillSceneRefsInTx(ctx context.Context, tx store.TxAccountScope, body Body) ([]creativescene.ReferenceContext, error) {
	var snapshots []creativescene.ReferenceContext
	read := map[string]creativescene.ReferenceContext{}
	for _, block := range body.Blocks {
		if block.Type != "scene_ref" || block.Scene == nil {
			continue
		}
		ref, ok := read[block.Scene.DocumentID]
		if !ok {
			var err error
			ref, err = creativescene.ReferenceContextInTx(ctx, tx, block.Scene.DocumentID)
			if errors.Is(err, creativedocument.ErrNotFound) {
				return nil, ErrNotFound
			}
			if err != nil {
				return nil, err
			}
			read[block.Scene.DocumentID] = ref
			snapshots = append(snapshots, ref)
		}
		block.Scene.Title, block.Scene.Revision = ref.Title, ref.Revision
		for i := range block.Scene.Objects {
			name, ok := ref.Names[block.Scene.Objects[i].ID]
			block.Scene.Objects[i].Name, block.Scene.Objects[i].Missing = name, !ok
		}
	}
	return snapshots, nil
}

// skillInstructionBytes is what the chosen skill will cost in every request. It
// is charged against the input ceiling before history is allowed to fill the
// rest, because instructions the creator chose outrank turns they can still
// scroll back to.
func skillInstructionBytes(skill *ResolvedSkill) int {
	if skill == nil {
		return 0
	}
	return len(skill.Snapshot.Instructions)
}

// unmarshalBody is the one place a stored body re-enters the program. Reading
// never revalidates: a v1 row was written under a v1 rule and is rendered as it
// was, not re-judged against today's block types.
func unmarshalBody(raw []byte, body *Body) error { return json.Unmarshal(raw, body) }

// jsonValue encodes a nullable JSON column. A nil value must reach the driver
// as NULL rather than as the four bytes "null", which the column would happily
// store as a JSON null nobody can tell from a real one.
func jsonValue(value any) (any, error) {
	if value == nil {
		return nil, nil
	}
	return json.Marshal(value)
}

// turnBindingKey is the durable name of one model turn. It is derived from the
// run and the step's ordinal rather than the step id, because the hold for the
// first turn has to exist before that turn does: a run is admitted against the
// budget when it is created, and the worker that later runs it must claim that
// same hold instead of taking a second one beside it.
//
// It is durable in both directions — the ordinal comes from the run's own
// counter under its row lock, never from anything this process invented — which
// is what lets a resumed turn replay the request it already paid for.
func turnBindingKey(runID string, ordinal int64) string {
	return runID + "#" + strconv.FormatInt(ordinal, 10)
}

// firstTurnOrdinal is what creative_agent_runs.next_step_ordinal starts at, so
// the hold taken at creation and the first turn's binding name the same thing.
const firstTurnOrdinal = 1

// reserveInTx takes the conservative hold before any request exists. The bound
// is this run's own per-request ceiling rather than a measurement of the first
// prompt: the limits snapshot is what the run will be judged by, and a hold
// derived from it cannot be undercut by an assembly that grows later.
//
// The reservation is created under the first turn's own identity. Any other id
// would leave this hold unclaimed forever while the turn took a second one, and
// two holds per run is how an account's month is spent without a single model
// call being made.
func (s *Service) reserveInTx(ctx context.Context, tx store.TxAccountScope, runID string,
	model llmgateway.ModelConfig, deadline time.Time) (llmgateway.Reservation, error) {
	reservation, err := s.gateway.ReserveInTx(ctx, tx, llmgateway.ReserveInput{
		CallerService:     callerService,
		CallerOperationID: llmgateway.ReserveOperationID(callerService, turnBindingKey(runID, firstTurnOrdinal)),
		// One run is one caller group, so its whole ceiling is enforced across
		// every turn it will make and cannot reset at a month boundary.
		CallerGroupID: runID,
		// No group ceiling of its own: the account's monthly budget bounds it.
		GroupDeadline:        deadline,
		ModelKey:             model.ModelKey,
		InputTokenUpperBound: int64(requestByteCeiling(s.limits, model)),
		OutputLimit:          model.Capability.MaxOutputTokens,
		ExpiresAt:            deadline,
	})
	if err != nil {
		return llmgateway.Reservation{}, translateGateway(err)
	}
	return reservation, nil
}

// translateGateway maps the gateway's vocabulary into this package's, because
// llmgateway's sentinels have no mapping at the HTTP edge — the same reason
// creativecontent's are translated in the resolver. The original is kept as the
// wrapped cause: the edge renders a fixed message either way, and a log that
// says only "invalid" cannot be acted on.
func translateGateway(err error) error {
	switch {
	case errors.Is(err, llmgateway.ErrBudget):
		return fmt.Errorf("%w: %w", ErrBudgetExceeded, err)
	case errors.Is(err, llmgateway.ErrCapability), errors.Is(err, llmgateway.ErrUnavailable):
		return fmt.Errorf("%w: %w", ErrModelCapability, err)
	case errors.Is(err, llmgateway.ErrValidation):
		return fmt.Errorf("%w: %w", creativeops.ErrValidation, err)
	default:
		return err
	}
}

// translateSkill maps the skill store's refusals for the dispatch path. Absence
// passes through — the edge maps creativeskill.ErrNotFound already — but a
// withdrawal becomes this package's "this deployment cannot run that", because
// it is the same fact the resolver reports when a skill is switched off and the
// photographer acts on it the same way.
func translateSkill(err error) error {
	if errors.Is(err, creativeskill.ErrDisabled) {
		return fmt.Errorf("%w: %w", ErrUnsupportedSegment, err)
	}
	return err
}

func translateContent(err error) error {
	switch {
	case errors.Is(err, creativecontent.ErrNotFound), errors.Is(err, creativecontent.ErrMissingRoot):
		return ErrNotFound
	case errors.Is(err, creativecontent.ErrUsageDenied):
		return ErrEgressRequired
	default:
		return err
	}
}

type runInsert struct {
	ID, ConversationID, CanvasID string
	TriggerMessageID, ConsentID  string
	Model                        llmgateway.ModelConfig
	Skill                        *ResolvedSkill
	ClaimToken, ReservationID    string
	Deadline, Now                time.Time
	// Kind defaults to chat. Compaction, when set, is the plan the worker
	// carries out before (or, for a compact run, instead of) the turn.
	Kind        string
	Compaction  *compactionPlan
	TriggerKind string
}

func (s *Service) insertRunInTx(ctx context.Context, tx store.TxAccountScope, in runInsert) (Run, error) {
	modelSnapshot, err := json.Marshal(s.models.Snapshot(in.Model))
	if err != nil {
		return Run{}, err
	}
	limitsSnapshot, err := json.Marshal(s.limits)
	if err != nil {
		return Run{}, err
	}
	if in.Kind == "" {
		in.Kind = runKindChat
	}
	var compactionState, compactionPlanJSON any
	if in.Compaction != nil {
		raw, err := json.Marshal(in.Compaction)
		if err != nil {
			return Run{}, err
		}
		compactionState, compactionPlanJSON = compactionPending, raw
	}
	var skillID, versionID *string
	var skillSnapshot []byte
	if in.Skill != nil {
		// The whole frozen version travels with the run. Resolving it again is
		// how availability is re-checked, not how the instructions are found:
		// a version withdrawn mid-run must still render what it already said.
		if skillSnapshot, err = json.Marshal(in.Skill.Snapshot); err != nil {
			return Run{}, err
		}
		skillID, versionID = &in.Skill.Snapshot.SkillID, &in.Skill.Snapshot.ID
	}
	if err := tx.Insert(ctx, "creative_agent_runs",
		[]string{"id", "conversation_id", "canvas_id", "trigger_message_id", "egress_consent_id",
			"model_key", "model_snapshot", "skill_id", "skill_version_id", "skill_snapshot",
			"state", "claim_token", "next_step_ordinal", "last_event_seq", "limits_version",
			"limits_snapshot", "initial_llm_reservation_id", "deadline_at", "created_at", "updated_at",
			"kind", "compaction_state", "compaction_plan", "trigger_kind"},
		in.ID, in.ConversationID, in.CanvasID, in.TriggerMessageID, in.ConsentID,
		in.Model.ModelKey, modelSnapshot, skillID, versionID, nullableJSON(skillSnapshot),
		RunQueued, in.ClaimToken, 1, 0, limitsVersion,
		limitsSnapshot, in.ReservationID, in.Deadline, in.Now, in.Now,
		in.Kind, compactionState, compactionPlanJSON, nullableText(in.TriggerKind)); err != nil {
		return Run{}, err
	}
	run := Run{
		ID: in.ID, ConversationID: in.ConversationID, CanvasID: in.CanvasID,
		TriggerMessageID: in.TriggerMessageID, EgressConsentID: in.ConsentID,
		ModelKey: in.Model.ModelKey, ReasoningEffort: in.Model.ReasoningEffort, Kind: in.Kind, TriggerKind: in.TriggerKind, State: RunQueued, SettlementState: "not_started",
		LimitsVersion: limitsVersion, Revision: 1,
		DeadlineAt: in.Deadline, CreatedAt: in.Now,
	}
	if in.Skill != nil {
		run.SkillID, run.SkillVersionID = in.Skill.Snapshot.SkillID, in.Skill.Snapshot.ID
	}
	return run, nil
}

func nullableJSON(raw []byte) any {
	if raw == nil {
		return nil
	}
	return raw
}

// acquireSlotInTx takes the conversation's one write slot. The row is locked
// before it is read, so two submissions racing for the slot do not both see it
// free. Other conversations of the account have slots of their own.
func acquireSlotInTx(ctx context.Context, tx store.TxAccountScope, conversationID, runID, claim string, now time.Time) error {
	heldRun, heldToken, err := lockConversationSlotInTx(ctx, tx, conversationID)
	if err != nil {
		return err
	}
	if heldRun != nil {
		if *heldRun == runID && heldToken != nil && *heldToken == claim {
			return nil // Replay of this very acquisition.
		}
		return BusyError{ActiveRunID: *heldRun}
	}
	_, err = tx.Update(ctx, "creative_agent_slots",
		"run_id=$3, claim_token=$4, acquired_at=$5, updated_at=$5", "conversation_id=$2",
		conversationID, runID, claim, now)
	return err
}

// lockConversationSlotInTx locks a conversation's slot and reports who holds
// it. The empty row is the slot; creating it is not taking it, and a racing
// creator's row is simply the one locked.
func lockConversationSlotInTx(ctx context.Context, tx store.TxAccountScope, conversationID string) (run, token *string, err error) {
	var created string
	err = tx.InsertOnConflictDoNothingReturning(ctx, "creative_agent_slots",
		[]string{"conversation_id"}, []string{"account_id", "conversation_id"}, []string{"conversation_id"},
		conversationID).Scan(&created)
	if err != nil && !errors.Is(err, store.ErrNoRows) {
		return nil, nil, err
	}
	err = tx.QueryRowForUpdate(ctx, "creative_agent_slots", "run_id,claim_token", "conversation_id=$2", conversationID).
		Scan(&run, &token)
	return run, token, err
}

// lockRunSlotInTx locks the slot of the conversation a run belongs to, whoever
// holds it now. The conversation is fixed for a run's life, so reading it
// unlocked keeps the slot first in the lock order. A missing run is ErrNoRows.
func lockRunSlotInTx(ctx context.Context, tx store.TxAccountScope, runID string) (run, token *string, err error) {
	var conversationID string
	if err := tx.QueryRow(ctx, "creative_agent_runs", "conversation_id", "id=$2", runID).Scan(&conversationID); err != nil {
		return nil, nil, err
	}
	return lockConversationSlotInTx(ctx, tx, conversationID)
}

// releaseSlotInTx frees the slot only for the holder that still matches. An old
// run whose work ended long ago must never clear an occupancy somebody else has
// since taken.
func releaseSlotInTx(ctx context.Context, tx store.TxAccountScope, runID, claim string, now time.Time) error {
	_, err := tx.Update(ctx, "creative_agent_slots",
		"run_id=NULL, claim_token=NULL, acquired_at=NULL, updated_at=$4",
		"run_id=$2 AND claim_token=$3", runID, claim, now)
	return err
}

// appendRunEventInTx hands out the next sequence under the run's row lock. A
// gap would make a reader that is following along stop and ask for a fresh
// snapshot, so the counter may never be derived from MAX(seq)+1.
func appendRunEventInTx(ctx context.Context, tx store.TxAccountScope, runID, eventType string, payload any) (Seq, error) {
	var last int64
	err := tx.QueryRowForUpdate(ctx, "creative_agent_runs", "last_event_seq", "id=$2", runID).Scan(&last)
	if errors.Is(err, store.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	seq := last + 1
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, err
	}
	if err := tx.Insert(ctx, "creative_run_events",
		[]string{"run_id", "seq", "schema_version", "event_type", "payload"},
		runID, seq, runEventSchemaVersion, eventType, body); err != nil {
		return 0, err
	}
	if _, err := tx.Update(ctx, "creative_agent_runs", "last_event_seq=$3", "id=$2", runID, seq); err != nil {
		return 0, err
	}
	return Seq(seq), nil
}

func randomClaimToken() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

// ReadRun answers about one run. It is the panel's query and the test's, and it
// never reveals another account's work because the scope decides what is
// visible before the id does.
// RequireRun reports ErrNotFound unless the run belongs to the account. It
// needs no service, for readers that only name a run (a scene's run changes).
func RequireRun(ctx context.Context, scope store.AccountScope, runID string) error {
	if runID == "" {
		return creativeops.ErrValidation
	}
	return scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		exists, err := tx.Exists(ctx, "creative_agent_runs", "id=$2", runID)
		if err == nil && !exists {
			err = ErrNotFound
		}
		return err
	})
}

func (s *Service) ReadRun(ctx context.Context, scope store.AccountScope, runID string) (Run, error) {
	if runID == "" {
		return Run{}, creativeops.ErrValidation
	}
	var run Run
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var err error
		run, err = scanRun(tx.QueryRow(ctx, "creative_agent_runs", runColumns, "id=$2", runID))
		if errors.Is(err, store.ErrNoRows) {
			return ErrNotFound
		}
		return err
	})
	if err != nil {
		return Run{}, err
	}
	return run, nil
}

func (input *createRun) validateEditor(raw json.RawMessage) error {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		return creativeops.ErrValidation
	}
	for k, v := range top {
		if strings.EqualFold(k, "image_context") && (k != "image_context" || input.ImageContext == nil) {
			return creativeops.ErrValidation
		}
		if !strings.EqualFold(k, "scene_context") {
			continue
		}
		if input.ImageContext != nil {
			return creativeops.ErrValidation
		}
		rc, err := creativescene.DecodeRenderCapabilityField(v, true)
		if err != nil {
			return err
		}
		if input.SceneContext != nil {
			input.SceneContext.RenderCapability = rc
		}
	}
	return nil
}
