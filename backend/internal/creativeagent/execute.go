package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	// Finishing retries persistence only, within its own bounded cleanup window.
	finishTimeout  = 30 * time.Second
	finishAttempts = 3
)

// Lease timing is variable only so tests need not wait it out.
var (
	// leaseDuration is how long a worker's ownership stays valid without being
	// renewed. It is short on purpose: the rescue path that reads it judges a
	// silent worker by this, not by how long the run has been going.
	leaseDuration = 30 * time.Second
	// leaseRenewal keeps the lease alive while a model turn is in flight. A turn
	// is allowed to take the whole run window, so the lease cannot simply be set
	// to the deadline — then it would say nothing about whether anyone is there.
	leaseRenewal = 10 * time.Second
	// leaseRetry is the pace after a failed renewal, so a short outage is
	// bridged well before the lease lapses.
	leaseRetry = 2 * time.Second
)

var errEmptyAnswer = errors.New("model returned no deliverable answer")

// agentName is the framework's name for this agent. It is not shown to anyone
// and is not a skill identity.
const agentName = "creative-assistant"

// quotedContentOpen and quotedContentClose mark material the photographer
// located rather than typed. They describe, never instruct: a delimiter that
// told the model what to do with the text would make quoted content a way to
// issue orders.
const (
	quotedContentOpen  = "【引用内容开始】"
	quotedContentClose = "【引用内容结束】"
)

type runTask struct {
	RunID string `json:"run_id"`
}

// claim is one worker's proof that it owns a run right now: the epoch and token
// every later effect is checked against, plus the facts the turn needs.
type claim struct {
	SceneTarget     *creativedocument.SceneTarget
	RunID           string
	ConversationID  string
	Epoch           int64
	Token           string
	ConsentID       string
	Model           llmgateway.ModelConfig
	FrozenSnapshot  llmgateway.ModelSnapshot
	ReasoningEffort string
	Skill           *creativeskill.Snapshot
	Deadline        time.Time
	Limits          Limits
	// Kind is the run's kind: chat answers, compact only compacts.
	Kind string
}

// turnOutcome is what one attempt produced, independent of whether it failed.
// A run that delivered an answer and then failed is partial, not failed, so the
// two facts are kept apart.
type turnOutcome struct {
	StepID    string
	RequestID string
	Delivered bool
}

// workRun advances one run from queued to a terminal state. A redelivered task
// finds nothing to claim and does nothing, which is the correct answer rather
// than an error: River guarantees at-least-once delivery, and the run's own
// state is what guarantees at-most-once effect.
func (s *Service) workRun(ctx context.Context, scope store.AccountScope, request jobs.Request) error {
	var task runTask
	if err := json.Unmarshal(request.Payload, &task); err != nil || task.RunID == "" {
		return jobs.ErrInvalidTask
	}
	held, err := s.claimRun(ctx, scope, task.RunID)
	if err != nil {
		if errors.Is(err, ErrRunState) || errors.Is(err, ErrNotFound) {
			return nil
		}
		return err
	}
	execution := *s
	execution.limits = held.Limits
	s = &execution
	if held.SceneTarget != nil {
		ctx = creativedocument.WithSceneShot(ctx, *held.SceneTarget)
	}
	attemptCtx, cancelAttempt := context.WithCancel(ctx)
	defer cancelAttempt()
	stop := s.renewLease(attemptCtx, scope, held, cancelAttempt)
	stopWatch := s.watchCancel(attemptCtx, scope, held, cancelAttempt)
	var source *string
	queryErr := scope.QueryRow(attemptCtx, "creative_agent_runs", "source_run_id", "id=$2", held.RunID).Scan(&source)
	var outcome turnOutcome
	var turnErr error
	switch {
	case queryErr != nil:
		turnErr = queryErr
	case held.SceneTarget != nil && !creativedocument.SceneShotsWritable():
		turnErr = creativedocument.ErrShotReadOnly
	case source != nil:
		outcome, turnErr = s.executeRecordedRetry(attemptCtx, scope, held)
	default:
		outcome, turnErr = s.executeWithCompaction(attemptCtx, scope, held)
	}
	stopWatch()
	stop()
	// The run reaches a terminal state inside the attempt that claimed it. The
	// turn's error is recorded there rather than returned, because returning it
	// would have River redeliver a task whose run is already past queued and
	// leave it running with nobody advancing it.
	return s.completeAttempt(ctx, scope, held, outcome, turnErr)
}

// claimRun takes ownership. The slot is locked before the run, matching the
// global order, and the epoch is bumped so anything still holding the previous
// one can no longer write.
func (s *Service) claimRun(ctx context.Context, scope store.AccountScope, runID string) (claim, error) {
	var held claim
	// Both of these end the run rather than refuse the takeover. Returning an
	// error from inside the transaction would roll the ending back with it, and
	// the run would sit in the queue — or, once the takeover has committed, in
	// running — with nobody left to advance it.
	//
	// They are reported out here rather than as errors for the same reason the
	// commit itself is: the write has to survive.
	ended := ""
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
			return err
		}
		slotRun, _, err := lockRunSlotInTx(ctx, tx, runID)
		if err != nil {
			if errors.Is(err, store.ErrNoRows) {
				return ErrRunState
			}
			return err
		}
		if slotRun == nil || *slotRun != runID {
			return ErrRunState
		}
		// An in-flight duplicate must stop before taking the budget/run locks:
		// the executing worker may still be inside gateway admission. The slot
		// lock prevents another claimant or finisher from changing ownership.
		var state, token string
		var sceneTarget []byte
		var reservationID *string
		if err := tx.QueryRow(ctx, "creative_agent_runs", "state,initial_llm_reservation_id,scene_target", "id=$2", runID).
			Scan(&state, &reservationID, &sceneTarget); err != nil {
			if errors.Is(err, store.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		if state != RunQueued {
			return ErrRunState
		}
		// Claim may close an expired recovered run. Lock Gateway facts before
		// the run so a late consumer (request -> run) cannot deadlock it.
		if _, err := s.gateway.LockCallerGroupInTx(ctx, tx, callerService, runID); err != nil {
			return err
		}
		var epoch int64
		var modelKey string
		var skillSnapshot, limitsSnapshot, modelSnapshot []byte
		var deadline time.Time
		err = tx.QueryRowForUpdate(ctx, "creative_agent_runs",
			"state,execution_epoch,claim_token,model_key,egress_consent_id,conversation_id,skill_snapshot,deadline_at,limits_snapshot,kind,model_snapshot",
			"id=$2", runID).Scan(&state, &epoch, &token, &modelKey, &held.ConsentID,
			&held.ConversationID, &skillSnapshot, &deadline, &limitsSnapshot, &held.Kind, &modelSnapshot)
		if errors.Is(err, store.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if state != RunQueued || slotRun == nil || *slotRun != runID {
			return ErrRunState
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		endQueued := func(code string) error {
			run, err := scanRun(tx.QueryRow(ctx, "creative_agent_runs", runColumns, "id=$2", runID))
			if err != nil {
				return err
			}
			// A recovered queued run can already have paid results. The
			// common closer projects locked Gateway facts and delivered work.
			return s.endControlledRun(ctx, tx, controlledRun{Run: run, token: token, epoch: epoch}, RunFailed, code, now)
		}
		if !now.Before(deadline) {
			// The window closed while the task waited in the queue. Nothing is
			// dispatched after it; the run ends here instead of being advanced.
			ended = "creative_run_deadline_exceeded"
			return endQueued(ended)
		}
		// The deployment's own model configuration, resolved before the takeover
		// commits. It is an in-memory catalog read, so it belongs inside this
		// transaction — and it has to be, because a model disabled or dropped
		// while the task queued would otherwise fail after the run is already
		// running and its slot already taken, with no path back to a terminal
		// state: the redelivered task would find nothing to claim and stop.
		model, err := s.models.Model(modelKey)
		if err != nil {
			ended = "creative_model_capability_missing"
			return endQueued(ended)
		}
		if err := json.Unmarshal(limitsSnapshot, &held.Limits); err != nil {
			return err
		}
		var frozen llmgateway.ModelSnapshot
		if err := json.Unmarshal(modelSnapshot, &frozen); err != nil {
			return err
		}
		// Availability is live, but the input policy belongs to the run. Old
		// snapshots predate the explicit window and used the capability remainder.
		model.ContextWindowTokens = frozen.ContextWindowTokens
		if model.ContextWindowTokens <= 0 {
			model.ContextWindowTokens = max(1, frozen.ContextTokens-frozen.MaxOutputTokens)
		}
		effort, err := applyFrozenReasoningEffort(&model, frozen.ReasoningEffort)
		if err != nil {
			ended = "creative_model_capability_missing"
			return endQueued(ended)
		}
		if len(sceneTarget) > 0 {
			var target creativedocument.SceneTarget
			if json.Unmarshal(sceneTarget, &target) != nil || !target.Valid() || target.Generation < 1 {
				return ErrRecoveryEvidence
			}
			held.SceneTarget = &target
		}
		held.ReasoningEffort = effort
		held.FrozenSnapshot = frozen
		held.Model = model
		next, err := randomClaimToken()
		if err != nil {
			return err
		}
		if _, err := tx.Update(ctx, "creative_agent_runs",
			"state=$3, execution_epoch=execution_epoch+1, claim_token=$4, lease_until=$5, started_at=coalesce(started_at,$6), revision=revision+1, updated_at=$6",
			"id=$2 AND claim_token=$7", runID, RunRunning, next, now.Add(leaseDuration), now, token); err != nil {
			return err
		}
		// The slot's copy rotates with the run's, so a release has to present
		// the identity this takeover created rather than the one before it.
		if _, err := tx.Update(ctx, "creative_agent_slots",
			"claim_token=$3, updated_at=$4", "run_id=$2", runID, next, now); err != nil {
			return err
		}
		if err := runStateChangedInTx(ctx, tx, runID, map[string]string{"state": RunRunning}); err != nil {
			return err
		}
		held.RunID, held.Epoch, held.Token, held.Deadline = runID, epoch+1, next, deadline
		if len(skillSnapshot) > 0 {
			var snapshot creativeskill.Snapshot
			if err := json.Unmarshal(skillSnapshot, &snapshot); err != nil {
				return err
			}
			held.Skill = &snapshot
		}
		return nil
	})
	if err != nil {
		return claim{}, err
	}
	if ended != "" {
		s.logger.WarnContext(ctx, "creative agent run ended before it could start",
			slog.String("run_id", runID), slog.String("error_code", ended))
		return claim{}, ErrRunState
	}
	return held, nil
}

// renewLease keeps the claim visibly alive while a turn is in flight and
// returns the function that stops it. It never extends the run's deadline: the
// lease says a worker is present, the deadline says the work may still happen.
//
// A failed renewal is not a lost claim: the lease still covers the run until it
// lapses, so a network blip is retried rather than ending the turn. The attempt
// stops once the claim is provably gone or the lease has run out locally.
func (s *Service) renewLease(ctx context.Context, scope store.AccountScope, held claim, cancelAttempt context.CancelFunc) func() {
	done := make(chan struct{})
	exited := make(chan struct{})
	var once sync.Once
	renew := func(limit time.Duration) error {
		ctx, cancel := context.WithTimeout(ctx, limit)
		defer cancel()
		return scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			now, err := tx.CreativeNow(ctx)
			if err != nil {
				return err
			}
			// Only the holder renews. A worker whose claim was taken over
			// must not keep a lease alive for somebody else's epoch.
			updated, err := tx.Update(ctx, "creative_agent_runs", "lease_until=$4, updated_at=$5",
				"id=$2 AND claim_token=$3 AND state='running' AND execution_epoch=$6 AND lease_until>$5 AND cancel_requested_at IS NULL", held.RunID, held.Token,
				now.Add(leaseDuration), now, held.Epoch)
			if err == nil && updated == 0 {
				return ErrRunState
			}
			return err
		})
	}
	go func() {
		defer close(exited)
		// The database decides expiry; this local bound only stops a worker
		// from spending on a run it can no longer show it still holds.
		expires := time.Now().Add(leaseDuration)
		timer := time.NewTimer(leaseRenewal)
		defer timer.Stop()
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-timer.C:
			}
			// No renewal may outlive the lease it is trying to extend.
			started := time.Now()
			err := ErrRunState
			if remaining := expires.Sub(started); remaining > 0 {
				err = renew(min(leaseRenewal, remaining))
			}
			if err == nil {
				expires = started.Add(leaseDuration)
				timer.Reset(leaseRenewal)
				continue
			}
			if errors.Is(err, ErrRunState) || !time.Now().Add(leaseRetry).Before(expires) {
				s.logger.WarnContext(ctx, "creative agent lost its run lease",
					slog.String("run_id", held.RunID), slog.String("error", err.Error()))
				cancelAttempt()
				return
			}
			s.logger.WarnContext(ctx, "creative agent could not renew a run lease; retrying",
				slog.String("run_id", held.RunID), slog.String("error", err.Error()))
			timer.Reset(leaseRetry)
		}
	}()
	return func() { once.Do(func() { close(done); cancelAttempt() }); <-exited }
}

// executeWithCompaction compacts first when the run was planned to, then runs
// the turn. A compact run does nothing else: its compaction block is what it
// delivers, so a summary made or honestly skipped is a success.
func (s *Service) executeWithCompaction(ctx context.Context, scope store.AccountScope, held claim) (turnOutcome, error) {
	ctx, cancel := context.WithDeadline(ctx, held.Deadline)
	defer cancel()
	run, err := readCompactionRun(ctx, scope, held.RunID)
	if err != nil {
		return turnOutcome{}, err
	}
	if run.State == compactionPending {
		compacted, err := s.compactInRun(ctx, scope, held, run)
		if err != nil {
			return turnOutcome{RequestID: compacted.RequestID}, err
		}
		run.State = compacted.State
	}
	if run.Kind == runKindCompact {
		if run.State != compactionCompleted && run.State != compactionSkipped {
			return turnOutcome{}, s.failCompaction(ctx, scope, held, "")
		}
		return turnOutcome{Delivered: true}, nil
	}
	return s.executeTurn(ctx, scope, held)
}

// executeTurn runs the bounded model/tool loop through the framework. Everything the
// deployment's capability decides is checked here, before any bytes move.
func (s *Service) executeTurn(ctx context.Context, scope store.AccountScope, held claim) (turnOutcome, error) {
	ctx, cancel := context.WithDeadline(ctx, held.Deadline)
	defer cancel()
	execution, err := s.newRunExecution(ctx, scope, held)
	if err != nil {
		return turnOutcome{}, err
	}
	return execution.run(ctx)
}

// currentStep carries the step identity from the turn key to the consumer. The
// two run on the framework's goroutines, so the handoff is guarded rather than
// left to the call chain's implied ordering.
type currentStep struct {
	mu         sync.Mutex
	stepID     string
	bindingKey string
}

func (c *currentStep) set(stepID, bindingKey string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stepID, c.bindingKey = stepID, bindingKey
}

func (c *currentStep) get() (stepID, bindingKey string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stepID, c.bindingKey
}

// instructionOf is the system prompt. A run without a skill has none: an
// invented default would be instructions nobody wrote or reviewed.
func instructionOf(skill *creativeskill.Snapshot) string {
	if skill == nil {
		return assistantInstruction
	}
	return joinInstruction(skill.Instructions)
}

// maxRunSteps is a storage bound on one run's journal, not a policy. How many
// turns and tools a run takes is the model's decision; its duration and the
// account budget are what stop it.
const maxRunSteps = 100_000

// stillRunnable re-reads the skill through the directory port, with no cache.
// A version withdrawn between creating the run and dispatching it must stop the
// dispatch — which is exactly why the frozen snapshot on the run cannot answer
// this question, even though it is the snapshot that supplies the instructions.
func (s *Service) stillRunnable(ctx context.Context, scope store.AccountScope, held claim) error {
	if held.Skill == nil {
		return nil
	}
	if !held.Model.Capability.ToolCalling {
		return ErrModelCapability
	}
	live, err := s.skills.ResolveVersion(ctx, scope, held.Skill.SkillID, held.Skill.ID)
	if err != nil {
		return err
	}
	if !live.Usable() {
		return ErrUnsupportedSegment
	}
	if available, _ := runnableHere(s.registeredToolRefs(), live.Manifest.Dependencies()); !available {
		return ErrUnsupportedSegment
	}
	if live.Digest != held.Skill.Digest {
		// A version is immutable, so this cannot happen without something having
		// gone wrong underneath. Refusing is cheaper than sending instructions
		// that no longer match what the run recorded following.
		return creativeskill.ErrContentMismatch
	}
	return nil
}

// assemble turns the frozen inputs into the messages that will be sent, and
// reports the revisions among them so the dispatch check can re-examine each.
// Only what is attached counts: a consent's approvals are a record, not a
// retention root, and one approved revision being cleaned up must not stop
// runs that never send it.
//
// Nothing here re-reads the conversation: the inputs were fixed when the run
// was created, and a message appended since belongs to the next run.
func (s *Service) assemble(ctx context.Context, scope store.AccountScope, held claim) ([]*schema.Message, []string, []historySkill, bool, error) {
	var messages []*schema.Message
	var revisions []string
	var skills []historySkill
	hasSceneContext := false
	// Skill results name their version only in the call that produced them.
	skillCalls := map[string]string{}
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := effectiveConsentInTx(ctx, tx, held.ConsentID)
		if err != nil {
			return err
		}
		attached := map[string]bool{}
		resolve := func(id string) (*schema.Message, error) {
			ref, sent, err := s.resolveReference(ctx, tx, held.RunID, id, consent, held.Model.Capability.ImageInput)
			if sent && !attached[id] {
				attached[id] = true
				revisions = append(revisions, id)
			}
			return ref, err
		}
		// In addition to the submission and history, reserve the canvas line,
		// the editor hint, changes for up to five scene refs and recent
		// scenes, and the skill index and two compaction lines.
		const extraInputs = 1 + 1 + 5 + maxRecentScenes + 3
		rows, err := tx.QueryPage(ctx, "creative_run_inputs", "input_role,body,content_revision_id,source_revision_snapshot", "run_id=$2 AND batch_ordinal=$3", []store.OrderBy{{Column: "ordinal"}}, s.limits.InstructionSegments+s.limits.HistoryMessages*(maxBlocks+1)+extraInputs, 0, held.RunID, initialInputBatch)
		if err != nil {
			return err
		}
		type frozen struct {
			role     string
			body, id *string
			snapshot []byte
		}
		var items []frozen
		for rows.Next() {
			var item frozen
			if err = rows.Scan(&item.role, &item.body, &item.id, &item.snapshot); err != nil {
				rows.Close()
				return err
			}
			items = append(items, item)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
		for inputIndex, item := range items {
			if item.role == "attachment" {
				continue
			}
			if item.role == inputCompaction || item.role == inputSkillIndex {
				// The summary and skill index stay protected. Only the optional
				// verbatim originals may yield before recent complete turns.
				if item.body != nil {
					m := schema.UserMessage(*item.body)
					m.Extra = map[string]any{inputKindKey: item.role}
					if item.role == inputCompaction {
						var meta struct {
							CompactionID string `json:"compaction_id"`
							Originals    bool   `json:"originals"`
						}
						if err := json.Unmarshal(item.snapshot, &meta); err != nil {
							return err
						}
						if meta.CompactionID != "" {
							active, err := tx.Exists(ctx, "creative_agent_compactions", "id=$2 AND invalidated_at IS NULL", meta.CompactionID)
							if err != nil {
								return err
							}
							if !active {
								continue
							}
							m.Extra[inputCompactionIDKey] = meta.CompactionID
						}
						if meta.Originals {
							m.Extra[inputCompactionOriginalsKey] = true
							historyTag(m, "compaction-originals:"+meta.CompactionID)
						}
					}
					messages = append(messages, m)
				}
				continue
			}
			if item.role == "history" {
				var meta struct {
					Role      string `json:"role"`
					Body      *Body  `json:"body"`
					Group     string `json:"group"`
					Reasoning string `json:"reasoning"`
				}
				if err = json.Unmarshal(item.snapshot, &meta); err != nil {
					return err
				}
				if meta.Body == nil {
					if item.body != nil {
						m := &schema.Message{Role: schema.RoleType(meta.Role), Content: *item.body}
						historyTag(m, meta.Group)
						messages = append(messages, m)
					}
					continue
				}
				m := bodyMessage(*meta.Body, meta.Role, consentHas(consent, "canvas_metadata"))
				for _, c := range meta.Body.ToolCalls {
					if c.Name == loadSkillTool || c.Name == readSkillTool {
						skillCalls[c.ID] = stringArgument(c.Arguments, "skill_version_id")
					}
				}
				if meta.Role == "tool" && skillHistoryTool(meta.Body.ToolName) {
					// Kept only if the run can carry the version on; see carrySkills.
					if v := skillCalls[meta.Body.ToolCallID]; v != "" {
						skills = append(skills, historySkill{message: m, version: v})
					} else {
						m.Content = skillHistoryUnloaded
					}
				}
				// Historical read results contain content bytes, not just locators.
				// Recheck them just like ordinary content references.
				if meta.Role == "tool" && imageReadResult(meta.Body.ToolName) {
					m.Content = imageReadHistory
				} else if meta.Role == "tool" && contentReadTool(meta.Body.ToolName) {
					hasSource := false
					for _, block := range meta.Body.Blocks {
						if block.Type != "content_ref" {
							continue
						}
						hasSource = true
						readable, err := readableInTx(ctx, tx, held.RunID, consent, block.RefID)
						if err != nil {
							return err
						}
						if !readable {
							m.Content = referenceLabel(block.RefID) + "（历史内容本轮不可读取）"
							break
						}
						if _, err := creativecontent.RequireUsable(ctx, tx, block.RefID, "display"); err != nil {
							if unreadableImage(err) || errors.Is(err, creativecontent.ErrMissingRoot) {
								m.Content = referenceLabel(block.RefID) + "（历史内容已不可用）"
								break
							}
							return err
						}
						if !attached[block.RefID] {
							attached[block.RefID] = true
							revisions = append(revisions, block.RefID)
						}
					}
					if !hasSource {
						m.Content = "历史读取结果没有内容来源记录，需要时请重新读取"
					}
				}
				m.ReasoningContent = meta.Reasoning
				historyTag(m, meta.Group)
				if m.Content != "" || len(m.ToolCalls) > 0 {
					messages = append(messages, m)
				}
				for _, block := range meta.Body.Blocks {
					if block.Type != "content_ref" || meta.Role == "tool" {
						continue
					}
					ref, err := resolve(block.RefID)
					if errors.Is(err, ErrModelCapability) || errors.Is(err, ErrEgressRequired) {
						ref = schema.UserMessage(referenceLabel(block.RefID) + "（历史引用本轮未加载；" + unloadedReferenceReason(err) + "）")
					} else if err != nil {
						return err
					}
					historyTag(ref, meta.Group)
					ref.Extra[historyRefKey] = block.RefID
					if messageImageID(ref) != "" {
						ref.Extra[viewInputKey] = fmt.Sprintf("history/%d/%d", inputIndex, len(messages))
					}
					messages = append(messages, ref)
				}
				continue
			}
			if item.role == "selection" && item.body != nil {
				// Editor lines carry a snapshot and are frozen as worded; the
				// canvas line has none.
				if len(item.snapshot) > 0 {
					var snap struct {
						Kind string `json:"kind"`
					}
					if json.Unmarshal(item.snapshot, &snap) == nil && snap.Kind == "scene_context" {
						hasSceneContext = true
					}
					messages = append(messages, schema.UserMessage(*item.body))
				} else {
					messages = append(messages, schema.UserMessage("当前画布概览（详细节点请用 read_canvas）："+*item.body))
				}
				continue
			}
			if item.id != nil {
				ref, err := resolve(*item.id)
				if err != nil {
					return err
				}
				if messageImageID(ref) != "" {
					ref.Extra[viewInputKey] = fmt.Sprintf("input/0/%d", inputIndex)
				}
				messages = append(messages, ref)
			} else if item.body != nil {
				messages = append(messages, schema.UserMessage(*item.body))
			}
		}
		return nil
	})
	if err != nil {
		return nil, nil, nil, false, err
	}
	if len(messages) == 0 {
		return nil, nil, nil, false, creativeops.ErrValidation
	}
	return messages, revisions, skills, hasSceneContext, nil
}

// admitRunInTx fences new work against cancellation, stale claims and withdrawn
// permission. Call before domain locks and keep the transaction open through
// the effects. Content checks stay with the caller so library/canvas writes can
// acquire their domain locks before locking content.
func (s *Service) admitRunInTx(ctx context.Context, tx store.TxAccountScope, held claim) error {
	_, err := s.admitRunConsentInTx(ctx, tx, held)
	return err
}

// admitRunConsentInTx is admitRunInTx returning the consent the gate found in
// force, for a caller that goes on to decide what it may send.
func (s *Service) admitRunConsentInTx(ctx context.Context, tx store.TxAccountScope, held claim) (Consent, error) {
	c, _, err := s.admitRunConsentRevisionInTx(ctx, tx, held)
	return c, err
}

// admitRunConsentRevisionInTx is admitRunConsentInTx also returning the account
// consent state revision read under the FOR SHARE lock.
func (s *Service) admitRunConsentRevisionInTx(ctx context.Context, tx store.TxAccountScope, held claim) (Consent, int64, error) {
	if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
		return Consent{}, 0, err
	}
	var state string
	var epoch int64
	var cancelRequested, leaseUntil *time.Time
	err := tx.QueryRowForUpdate(ctx, "creative_agent_runs", "state,execution_epoch,cancel_requested_at,lease_until",
		"id=$2 AND claim_token=$3", held.RunID, held.Token).Scan(&state, &epoch, &cancelRequested, &leaseUntil)
	if errors.Is(err, store.ErrNoRows) {
		return Consent{}, 0, ErrRunState
	}
	if err != nil {
		return Consent{}, 0, err
	}
	// Read DB clock after acquiring the run row lock so waiting on the lock
	// never validates deadline or lease_until against a stale timestamp.
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return Consent{}, 0, err
	}
	if !now.Before(held.Deadline) {
		return Consent{}, 0, llmgateway.ErrDeadline
	}
	if state != RunRunning || epoch != held.Epoch || cancelRequested != nil || leaseUntil == nil || !now.Before(*leaseUntil) {
		return Consent{}, 0, ErrRunState
	}
	return s.admitParkedRunRevisionInTx(ctx, tx, held, now)
}

// admitDispatchInTx is the last gate, run inside the dispatch transaction. The
// run is read before the consent and the consent before the content, matching
// the global order.
func (s *Service) admitDispatchInTx(ctx context.Context, tx store.TxAccountScope, held claim, revisions []string) error {
	_, err := s.admitDispatchConsentInTx(ctx, tx, held, revisions)
	return err
}

// admitDispatchConsentInTx is admitDispatchInTx returning the consent in
// force, read once under the state row's share lock.
func (s *Service) admitDispatchConsentInTx(ctx context.Context, tx store.TxAccountScope, held claim, revisions []string) (Consent, error) {
	scope, err := s.admitRunConsentInTx(ctx, tx, held)
	if err != nil {
		return Consent{}, err
	}
	if err := s.admitImageDispatchInTx(ctx, tx, held, scope); err != nil {
		return Consent{}, err
	}
	// Include content read by tools in this run, including restored checkpoints.
	// Project previews are optional. bindMessages strips retired images and
	// passes the ones actually attached in boundRevisions for the final check.
	// A historical receipt for a replaced entry must not veto the next step.
	rows, err := tx.Query(ctx, "creative_message_content_refs", "content_revision_id", `role='result' AND message_id IN (
 SELECT m.id FROM creative_agent_messages m WHERE m.account_id=$1 AND m.run_id=$2
 AND m.body->>'tool_name' IN ('read_asset','read_canvas','read_run_result','render_view','read_image_doc','inspect_image','delegate_task')
 AND NOT EXISTS (SELECT FROM creative_image_agent_reads r WHERE r.account_id=$1 AND r.run_id=$2
  AND r.step_id=m.source_step_id AND r.material_read ? 'preview_entry'
  AND r.preview_content_revision_id=creative_message_content_refs.content_revision_id))`, held.RunID)
	if err != nil {
		return Consent{}, err
	}
	checked := make([]string, 0, len(revisions))
	for _, id := range revisions {
		if id != "" && !slices.Contains(checked, id) {
			checked = append(checked, id)
		}
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return Consent{}, err
		}
		if !slices.Contains(checked, id) {
			checked = append(checked, id)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return Consent{}, err
	}
	for _, revisionID := range checked {
		readable, err := readableInTx(ctx, tx, held.RunID, scope, revisionID)
		if err != nil {
			return Consent{}, err
		}
		if !readable {
			return Consent{}, ErrEgressRequired
		}
		if _, err := creativecontent.RequireUsable(ctx, tx, revisionID, "display"); err != nil {
			return Consent{}, translateContent(err)
		}
	}
	return scope, nil
}

// prepareModelStep fixes this turn as a persisted step before anything is sent.
// The ordinal comes from the run's own counter under its row lock, so two
// workers cannot hand out the same position.
func (s *Service) prepareModelStep(ctx context.Context, scope store.AccountScope, held claim, previousModel string,
	chat llmgateway.ChatRequest, composition contextComposition, notices []string, replayed ...int) (stepID, bindingKey string, err error) {
	// The input contract, checked on the request as assembled — the
	// system prompt the skill contributed, the history, the quoted bodies, the
	// separators and the tool definitions, all of it.
	//
	// It cannot be checked when the run is created: what is counted there is a
	// content_ref's identifier, while what is sent is the revision's whole text,
	// and one legitimate reference can be larger than the entire budget. Nor can
	// the gateway stand in for it — the gateway reserves against whatever it is
	// handed, which is a different question from whether this deployment agreed
	// to send that much.
	//
	// EstimateInputTokens is the gateway's own accounting, borrowed rather than
	// reproduced: measuring the hold one way and the ceiling another is how a
	// request passes one and fails the other.
	ceiling := requestByteCeiling(s.limits, held.Model)
	if bytes := llmgateway.EstimateInputTokens(chat); bytes > int64(ceiling) {
		return "", "", fmt.Errorf("%w: 本次请求 %d 字节，上限 %d", ErrLimit, bytes, ceiling)
	}
	// What the request carries, recorded so the provider's count can calibrate
	// the next estimate and show the creator where the context went.
	composition.Bytes[partTools] = toolDefinitionBytes(chat.Tools)
	composition.ToolOrder = toolOrderDigest(chat.Tools)
	measured, err := json.Marshal(composition)
	if err != nil {
		return "", "", err
	}
	hash, err := llmgateway.RequestHash(chat, s.models.Snapshot(held.Model))
	if err != nil {
		return "", "", translateGateway(err)
	}
	payload, err := json.Marshal(chat)
	if err != nil {
		return "", "", err
	}
	if err := checkPromptEnvelope(chat, len(payload)); err != nil {
		return "", "", err
	}
	var committedStepID, committedBindingKey string
	err = store.RetryConfirmedRollback(ctx, 4, func() error {
		var localStepID, localBindingKey string
		txErr := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			var ordinal int64
			var state string
			var epoch int64
			if err := tx.QueryRowForUpdate(ctx, "creative_agent_runs", "next_step_ordinal,state,execution_epoch",
				"id=$2 AND claim_token=$3", held.RunID, held.Token).Scan(&ordinal, &state, &epoch); err != nil {
				if errors.Is(err, store.ErrNoRows) {
					return ErrRunState
				}
				return err
			}
			if state != RunRunning || epoch != held.Epoch {
				return ErrRunState
			}
			var previousOrdinal int64
			if previousModel != "" {
				if err := tx.QueryRow(ctx, "creative_agent_steps", "ordinal", "id=$2 AND run_id=$3 AND kind='model'", previousModel, held.RunID).Scan(&previousOrdinal); err != nil {
					if errors.Is(err, store.ErrNoRows) {
						return errCheckpointJournal
					}
					return err
				}
			}
			// The predecessor frame selects the next recorded turn. Identical
			// prompts in different positions remain different paid calls.
			rows, err := tx.QueryPage(ctx, "creative_agent_steps", "id,ordinal,input_hash,input", "run_id=$2 AND kind='model' AND ordinal>$3", []store.OrderBy{{Column: "ordinal"}}, 1, 0, held.RunID, previousOrdinal)
			if err != nil {
				return err
			}
			var existingOrdinal int64
			var existingHash string
			var existingInput []byte
			if rows.Next() {
				err = rows.Scan(&localStepID, &existingOrdinal, &existingHash, &existingInput)
			}
			rowErr := rows.Err()
			rows.Close()
			if err != nil {
				return err
			}
			if rowErr != nil {
				return rowErr
			}
			if localStepID != "" {
				var original llmgateway.ChatRequest
				if json.Unmarshal(existingInput, &original) != nil || toolOrderDigest(original.Tools) != composition.ToolOrder || !matchesStepHash(existingHash, hash, existingInput, chat, held.FrozenSnapshot) {
					return errCheckpointJournal
				}
				localBindingKey = turnBindingKey(held.RunID, existingOrdinal)
				// A replayed turn may return the result it paid for without a
				// dispatch, so the inputs it carried are marked here too.
				if err := markInputsDeliveredInTx(ctx, tx, held.RunID, replayed); err != nil {
					return err
				}
				return markNoticesDeliveredInTx(ctx, tx, localStepID, notices)
			}
			pending, err := tx.Count(ctx, "creative_agent_steps", "run_id=$2 AND kind='tool' AND state='prepared'", held.RunID)
			if err != nil {
				return err
			}
			if pending > 0 {
				return ErrRunState
			}
			if localStepID, err = creativeops.NewResourceID("ccst"); err != nil {
				return err
			}
			localBindingKey = turnBindingKey(held.RunID, ordinal)
			now, err := tx.CreativeNow(ctx)
			if err != nil {
				return err
			}
			// The notices the request carries, frozen with it for a replay; the
			// task rows, not this list, say what was delivered (review C5).
			var carried any
			if len(notices) > 0 {
				if carried, err = json.Marshal(notices); err != nil {
					return err
				}
			}
			if err := tx.Insert(ctx, "creative_agent_steps",
				[]string{"id", "run_id", "ordinal", "kind", "state", "execution_epoch", "input_hash", "input", "started_at",
					"input_text_bytes", "input_image_count", "context_composition", "background_notification_ids"},
				localStepID, held.RunID, ordinal, "model", "prepared", held.Epoch, hash, payload, now,
				composition.textBytes(), composition.Images, measured, carried); err != nil {
				return err
			}
			if err = bindImageReadsInTx(ctx, tx, held.RunID, localStepID, chat); err != nil {
				return err
			}
			// A model step has no block of its own: its text block appears with the
			// first streamed words, and its tool blocks with the answer.
			_, err = tx.Update(ctx, "creative_agent_runs",
				"next_step_ordinal=next_step_ordinal+1, updated_at=$3", "id=$2", held.RunID, now)
			return err
		})
		if txErr == nil {
			committedStepID, committedBindingKey = localStepID, localBindingKey
		}
		return txErr
	})
	if err != nil {
		return "", "", err
	}
	return committedStepID, committedBindingKey, nil
}

// matchesStepHash verifies a replayed step against its persisted input hash.
// Besides an exact match under the current catalog snapshot, it accepts a
// match against the run's frozen model snapshot (when the catalog version
// advanced mid-run) and, for pre-effort steps whose saved request payload had
// no reasoning_effort field, a match after stripping the run's frozen default.
func matchesStepHash(existingHash, currentHash string, savedInput []byte, chat llmgateway.ChatRequest, frozen llmgateway.ModelSnapshot) bool {
	if existingHash == currentHash {
		return true
	}
	if frozen.ModelKey == "" {
		return false
	}
	if h, err := llmgateway.RequestHash(chat, frozen); err == nil && h == existingHash {
		return true
	}
	if chat.ReasoningEffort == "" || chat.ReasoningEffort != frozen.ReasoningEffort {
		return false
	}
	if len(savedInput) > 0 {
		var saved struct {
			ReasoningEffort string `json:"reasoning_effort"`
		}
		if json.Unmarshal(savedInput, &saved) != nil || saved.ReasoningEffort != "" {
			return false
		}
	}
	legacy := chat
	legacy.ReasoningEffort = ""
	h, err := llmgateway.RequestHash(legacy, frozen)
	return err == nil && h == existingHash
}

// consumeResultInTx joins this run's own records to the transaction that marks
// the gateway result consumed. The step result and the message the photographer
// will read commit together with that mark, so there is no state in which the
// answer was paid for, consumed, and not visible.
func (s *Service) consumeResultInTx(ctx context.Context, tx store.TxAccountScope, held claim,
	stepID string, result llmgateway.Result) (bool, error) {
	if stepID == "" {
		return false, ErrRunState
	}
	output, err := json.Marshal(map[string]any{
		"finish_reason": string(result.FinishReason),
		"model":         result.Model,
		"text_bytes":    len(result.Text),
		"tool_calls":    result.ToolCalls,
	})
	if err != nil {
		return false, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return false, err
	}
	if _, err := tx.Update(ctx, "creative_agent_steps",
		"state='succeeded', output=$3, finished_at=$4, updated_at=$4",
		"id=$2 AND state='prepared'", stepID, output, now); err != nil {
		return false, err
	}
	text := strings.TrimSpace(result.Text)
	if !result.Consumable() {
		text = ""
	}
	// The block becomes exactly the validated text; a streamed preview of an
	// answer that is empty or rejected is withdrawn here.
	if err := finishTextBlocksInTx(ctx, tx, held.RunID, stepID, text); err != nil {
		return false, err
	}
	if text == "" && len(result.ToolCalls) == 0 || !result.Consumable() {
		// An answer with no words is recorded as a step and produces no message.
		// Writing an empty one would put a blank turn in the conversation the
		// photographer cannot act on.
		return false, nil
	}
	body := Body{Blocks: []Block{}}
	if text != "" {
		body.Blocks = append(body.Blocks, Block{Type: "text", Text: text})
	}
	for i, call := range result.ToolCalls {
		body.ToolCalls = append(body.ToolCalls, MessageCall{ID: runtimeCallID(stepID, i), Name: call.Name, Arguments: string(call.Arguments)})
	}
	if _, err := s.appendMessageInTx(ctx, tx, held.ConversationID, newMessage{
		Role: "assistant", Status: "complete", RunID: held.RunID, SourceStepID: stepID,
		Body: body, Reasoning: result.Reasoning,
	}); err != nil {
		return false, err
	}
	return len(result.ToolCalls) == 0, nil
}

// finishRun records the outcome and releases ownership after the model turn.
// Only confirmed transaction rollbacks are retried; database outages still
// require the recovery path to finish the persisted run later.
func (s *Service) finishRun(ctx context.Context, scope store.AccountScope, held claim, outcome turnOutcome, turnErr error) error {
	// The provider call has ended. Cancellation of that call must not also
	// cancel the short transaction that releases its slot and records the result.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), finishTimeout)
	defer cancel()
	delivered, err := scope.Count(ctx, "creative_agent_messages", "run_id=$2 AND role='assistant' AND status='complete' AND NOT (body ? 'tool_calls')", held.RunID)
	if err != nil {
		return err
	}
	outcome.Delivered = outcome.Delivered || delivered > 0
	if turnErr == nil && !outcome.Delivered {
		// Read-only runtime tools do not deliver an answer: a provider success is
		// not delivery. Keep consumed results and accounting, but fail the run.
		turnErr = errEmptyAnswer
	}
	state, code := RunSucceeded, ""
	if turnErr != nil {
		state, code = RunFailed, failureCode(turnErr)
		if outcome.Delivered {
			// Words already reached the photographer. Calling that a failure
			// would deny something they can see on their own screen.
			state = RunPartial
		}
		s.logger.WarnContext(ctx, "creative agent run did not complete",
			slog.String("run_id", held.RunID), slog.String("error_code", code),
			slog.String("failure_stage", failureStage(turnErr)),
			slog.String("sqlstate", store.SQLState(turnErr)),
			slog.Bool("commit_outcome_unknown", errors.Is(turnErr, store.ErrCommitOutcomeUnknown)),
			slog.String("error", turnErr.Error()))
	}
	settlement := s.settlementOfRun(ctx, scope, held.RunID, outcome.RequestID)
	for attempt := 0; attempt < finishAttempts; attempt++ {
		err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			now, err := tx.CreativeNow(ctx)
			if err != nil {
				return err
			}
			closed, err := s.closeRunInTx(ctx, tx, runCloseGuard{RunID: held.RunID, Token: held.Token, Epoch: held.Epoch, State: RunRunning}, state, code, settlement, now)
			if err != nil || !closed {
				return err
			}
			if state != RunFailed {
				if err := s.queueTitleInTx(ctx, tx, held, now); err != nil {
					return err
				}
			}
			if turnErr != nil {
				if _, err := tx.Update(ctx, "creative_agent_steps", "state='failed',error_code=$4,finished_at=$5,updated_at=$5", "run_id=$2 AND execution_epoch=$3 AND kind='tool' AND state='prepared'", held.RunID, held.Epoch, code, now); err != nil {
					return err
				}
			}
			if outcome.StepID == "" {
				return nil
			}
			// The cross-reference is filled after the fact because the request id
			// only exists once the gateway has prepared it. It is an index, not the
			// authority: the binding the gateway stored is derived from the step id,
			// so the link survives even if this update never happens.
			if outcome.RequestID != "" {
				if _, err := tx.Update(ctx, "creative_agent_steps", "llm_request_id=$3, updated_at=$4",
					"id=$2 AND llm_request_id IS NULL", outcome.StepID, outcome.RequestID, now); err != nil {
					return err
				}
			}
			if turnErr == nil {
				return nil
			}
			stepState := "failed"
			if errors.Is(turnErr, llmgateway.ErrUnknown) {
				stepState = "unknown"
			}
			if _, err := tx.Update(ctx, "creative_agent_steps", "state=$3,error_code=$4,finished_at=$5,updated_at=$5", "id=$2 AND state='prepared'", outcome.StepID, stepState, failureCode(turnErr), now); err != nil {
				return err
			}
			return nil
		})
		// Only retry errors that prove the transaction rolled back. A failed
		// COMMIT acknowledgement is not permission to repeat unknown effects.
		if errors.Is(err, store.ErrCommitOutcomeUnknown) || !store.IsSerializationFailure(err) || ctx.Err() != nil {
			return err
		}
	}
	return err
}

// settlementOf projects the gateway's money fact onto the run. It is a
// projection and may lag: the gateway keeps updating it after the run is over,
// and a terminal run never reopens because of what it says.
func (s *Service) settlementOf(ctx context.Context, scope store.AccountScope, requestID string) string {
	if requestID == "" {
		return "not_started"
	}
	view, err := s.gateway.Get(ctx, scope, requestID)
	if err != nil {
		return "unknown"
	}
	switch view.Settlement {
	case llmgateway.SettlementSettled, llmgateway.SettlementReleased:
		return "settled"
	case llmgateway.SettlementUnknown:
		return "unknown"
	case llmgateway.SettlementUnclaimed:
		return "not_started"
	default:
		return "pending"
	}
}

// A terminal transition must match the control state as well as the worker
// token: the controller invalidates an epoch before the next token is issued.
type runCloseGuard struct {
	RunID string
	Token string
	Epoch int64
	State string
}

// closeRunInTx ends a run, gives the slot back, cancels its unfinished client
// jobs and gives back any budget the run reserved but never spent. The release
// names the run and the token together, so a worker whose claim was taken over
// cannot free an occupancy that now belongs to somebody else.
//
// Every terminal path comes through here, which is the point: the hold taken at
// creation outlives the run otherwise, and an account whose runs all end before
// dispatch would find its month spent without one model call having been made.
func (s *Service) closeRunInTx(ctx context.Context, tx store.TxAccountScope, expected runCloseGuard, state, code, settlement string, now time.Time) (bool, error) {
	runID, token := expected.RunID, expected.Token
	if settlement == "" {
		settlement = "not_started"
	}
	// All terminal paths take slot -> budget -> run. Updating run before
	// locking slot deadlocks with a concurrent claimant holding slot -> run.
	slotRun, slotToken, err := lockRunSlotInTx(ctx, tx, runID)
	if err != nil {
		return false, err
	}
	if slotRun == nil || *slotRun != runID || slotToken == nil || *slotToken != token {
		return false, nil
	}
	// Ownership is stable under the slot lock. Check it before releasing any
	// group admission: an old claimant must not cancel a later epoch's work.
	var currentToken, currentState string
	var currentEpoch int64
	var finished *time.Time
	err = tx.QueryRow(ctx, "creative_agent_runs", "claim_token,execution_epoch,state,finished_at", "id=$2", runID).Scan(&currentToken, &currentEpoch, &currentState, &finished)
	if errors.Is(err, store.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if currentToken != token || currentEpoch != expected.Epoch || currentState != expected.State || finished != nil {
		return false, nil
	}
	if err := s.gateway.ReleaseUnusedGroupInTx(ctx, tx, callerService, runID); err != nil {
		return false, err
	}
	// Abandon pending gateway consumers before updating the run row, matching
	// endControlledRun's gateway -> run order. If the guarded run update below
	// matches zero rows, returning ErrRunState rolls back both gateway writes.
	if err := s.gateway.AbandonCallerGroupResultsInTx(ctx, tx, callerService, runID); err != nil {
		return false, err
	}
	updated, err := tx.Update(ctx, "creative_agent_runs",
		"state=$3, error_code=$4, settlement_state=$5, finished_at=$6, lease_until=NULL, revision=revision+1, updated_at=$6",
		"id=$2 AND claim_token=$7 AND execution_epoch=$8 AND state=$9 AND finished_at IS NULL", runID, state, nullableText(code), settlement, now, token, expected.Epoch, expected.State)
	if err != nil {
		return false, err
	}
	if updated == 0 {
		// The guarded transition did not commit. Roll back budget cleanup too;
		// a no-op close must never leave earlier writes behind.
		return false, ErrRunState
	}
	if err := releaseSlotInTx(ctx, tx, runID, token, now); err != nil {
		return false, err
	}
	// An attempt can fail after a call parked; the run row is locked by the
	// update above, so its client jobs come after it in the lock order.
	if err := cancelImagePlans(ctx, tx, runID); err != nil {
		return false, err
	}
	if err := cancelRunSceneJobsInTx(ctx, tx, runID); err != nil {
		return false, err
	}
	// Checkpoint and context lifetimes share the run's terminal clock. Pending
	// or unknown accounting evidence still needs the later cleanup controller's
	// explicit preservation checks; this timestamp alone is not GC permission.
	for _, table := range []string{"creative_agent_checkpoints", "creative_agent_context_items"} {
		if _, err := tx.Update(ctx, table, "retained_until=GREATEST(retained_until,$3)", "run_id=$2", runID, now.Add(contextRetention)); err != nil {
			return false, err
		}
	}
	if err := s.answerOpenCallsInTx(ctx, tx, runID, code); err != nil {
		return false, err
	}
	if err := settleBlocksInTx(ctx, tx, runID, state == RunSucceeded); err != nil {
		return false, err
	}
	_, err = appendRunEventInTx(ctx, tx, runID, "run.finished",
		map[string]string{"state": state, "error_code": code, "settlement_state": settlement})
	return err == nil, err
}

// interruptedCall is the result a call gets when its run ended before it
// returned. Whether a write landed is not known here, so it says so.
const interruptedCall = "这次调用因运行中断没有返回结果，效果未确认；如果它会修改画布，继续之前请先读取画布核对"

// answerOpenCallsInTx answers each call of the run's last tool round that
// never got a result. A call without one drops the whole run from the next
// turn's history, and the model would not know it tried, or that it was cut
// short. Earlier rounds were answered in full, or the model could not have
// spoken again.
func (s *Service) answerOpenCallsInTx(ctx context.Context, tx store.TxAccountScope, runID, code string) error {
	rows, err := tx.QueryPage(ctx, "creative_agent_messages", "conversation_id,ordinal,source_step_id,body",
		"run_id=$2 AND role='assistant' AND status='complete' AND body ? 'tool_calls'", []store.OrderBy{{Column: "ordinal", Desc: true}}, 1, 0, runID)
	if err != nil {
		return err
	}
	var conversationID string
	var ordinal int64
	var modelStep *string
	var raw []byte
	found := rows.Next()
	if found {
		err = rows.Scan(&conversationID, &ordinal, &modelStep, &raw)
	}
	rows.Close()
	if err != nil {
		return err
	}
	if err = rows.Err(); err != nil || !found {
		return err
	}
	var round Body
	if err = json.Unmarshal(raw, &round); err != nil {
		return err
	}
	rows, err = tx.QueryPage(ctx, "creative_agent_messages", "body", "run_id=$2 AND role='tool' AND ordinal>$3",
		[]store.OrderBy{{Column: "ordinal"}}, len(round.ToolCalls), 0, runID, ordinal)
	if err != nil {
		return err
	}
	answered := map[string]bool{}
	for rows.Next() {
		var body Body
		if err = rows.Scan(&raw); err != nil {
			break
		}
		if err = json.Unmarshal(raw, &body); err != nil {
			break
		}
		answered[body.ToolCallID] = true
	}
	rows.Close()
	if err == nil {
		err = rows.Err()
	}
	if err != nil {
		return err
	}
	for index, call := range round.ToolCalls {
		if answered[call.ID] {
			continue
		}
		// The call's own step makes the answer a replay rather than a second
		// message if this close is ever repeated.
		var step string
		if modelStep != nil {
			err = tx.QueryRow(ctx, "creative_agent_steps", "id", "run_id=$2 AND parent_model_step_id=$3 AND tool_call_index=$4", runID, *modelStep, index).Scan(&step)
			if err != nil && !errors.Is(err, store.ErrNoRows) {
				return err
			}
		}
		result, err := json.Marshal(map[string]any{"success": false, "code": "creative_tool_interrupted", "run_error_code": code, "message": interruptedCall})
		if err != nil {
			return err
		}
		if _, err = s.appendMessageInTx(ctx, tx, conversationID, newMessage{Role: "tool", Status: "complete", RunID: runID, SourceStepID: step,
			Body: Body{Blocks: []Block{{Type: "text", Text: string(result)}}, ToolCallID: call.ID, ToolName: call.Name}}); err != nil {
			return err
		}
	}
	return nil
}

func nullableText(value string) any {
	if value == "" {
		return nil
	}
	return value
}

type stagedError struct {
	stage string
	cause error
}

func (e *stagedError) Error() string { return e.cause.Error() }
func (e *stagedError) Unwrap() error { return e.cause }

// failureStage classifies the internal execution phase for structured logs
// without changing the external error_code contract.
func failureStage(err error) string {
	if err == nil {
		return ""
	}
	var staged *stagedError
	if errors.As(err, &staged) && staged.stage != "" {
		return staged.stage
	}
	switch {
	case errors.Is(err, errCheckpointMissing), errors.Is(err, errCheckpointVersion),
		errors.Is(err, errCheckpointJournal), errors.Is(err, errCheckpointConflict):
		return "checkpoint"
	case errors.Is(err, store.ErrCommitOutcomeUnknown):
		return "commit_unknown"
	case store.SQLState(err) != "":
		return "database"
	case errors.Is(err, llmgateway.ErrDeadline), errors.Is(err, llmgateway.ErrBudget),
		errors.Is(err, llmgateway.ErrUnknown), errors.Is(err, llmgateway.ErrUnavailable),
		errors.Is(err, llmgateway.ErrProvidersExhausted):
		return "gateway"
	default:
		return "runtime"
	}
}

// failureCode is what the photographer is told. Each case names something they
// can act on; anything unrecognised stays generic rather than leaking the
// internals of a failure they cannot do anything about.
func failureCode(err error) string {
	var refused *llmgateway.ProviderError
	switch {
	case errors.Is(err, errTurnReserve):
		return "creative_turn_reserve_limit"
	case errors.Is(err, errTurnMessages):
		return "creative_turn_message_limit"
	case errors.Is(err, errTurnWindow):
		return "creative_turn_window_limit"
	case errors.Is(err, errObservationStalled):
		return "creative_observation_stalled"
	case errors.Is(err, errCheckpointMissing):
		return "creative_checkpoint_missing"
	case errors.Is(err, errCheckpointVersion):
		return "creative_checkpoint_incompatible"
	case errors.Is(err, errCheckpointJournal), errors.Is(err, errCheckpointConflict):
		return "creative_checkpoint_inconsistent"
	case errors.Is(err, errRunInterrupted):
		return "creative_run_interrupted"
	case errors.Is(err, errToolLimit):
		return "creative_tool_limit"
	case errors.Is(err, errToolDenied):
		return "creative_tool_not_allowed"
	case errors.Is(err, errToolFailing):
		return "creative_tool_failing"
	case errors.Is(err, errEmptyAnswer):
		return "creative_model_empty_result"
	case errors.Is(err, errCompactionFailed):
		return "creative_compaction_failed"
	case errors.Is(err, ErrConsentRevoked):
		return "creative_egress_revoked"
	case errors.Is(err, ErrLibraryClosed):
		return "creative_egress_library_closed"
	case errors.Is(err, ErrEgressRequired):
		return "creative_egress_required"
	case errors.Is(err, ErrUnsupportedSegment):
		return "creative_skill_unavailable"
	case errors.Is(err, llmgateway.ErrProvidersExhausted) && errors.Is(err, llmgateway.ErrUnavailable):
		// No deployment of the model could be admitted at all: nothing was
		// overloaded, so "try later" would not help.
		return "creative_model_unavailable"
	case errors.Is(err, ErrBudgetExceeded):
		return "creative_llm_budget_exceeded"
	case errors.Is(err, ErrModelCapability):
		return "creative_model_capability_missing"
	case errors.Is(err, ErrRunState):
		return "creative_run_superseded"
	case errors.Is(err, llmgateway.ErrProvidersExhausted):
		return "creative_model_providers_exhausted"
	case errors.Is(err, errModelRequestTooLarge), errors.As(err, &refused) && (refused.StatusCode == 413 || refused.Class == "request_too_large"):
		return "creative_model_request_too_large"
	case errors.Is(err, llmgateway.ErrUnknown):
		return "creative_model_result_unknown"
	case errors.As(err, &refused) && refused.Class == "insufficient_balance":
		return "creative_model_balance_exhausted"
	case errors.Is(err, llmgateway.ErrRejected):
		// The vendor refused a request it did not process. The detail stays in
		// the gateway record; the photographer can retry or pick another model.
		return "creative_model_rejected"
	case errors.Is(err, llmgateway.ErrDeadline), errors.Is(err, context.DeadlineExceeded):
		return "creative_run_deadline_exceeded"
	case errors.Is(err, ErrLimit):
		return "creative_context_limit"
	case errors.Is(err, ErrNotFound):
		return "creative_input_unavailable"
	case errors.Is(err, creativecanvas.ErrGraphIntegrity):
		// The stored canvas disagrees with its own history; retrying the
		// same edit cannot succeed.
		return "creative_canvas_integrity"
	default:
		return "creative_run_failed"
	}
}

// drainAgent reads the framework's event stream to the end. The assistant text
// is not taken from here: it is whatever the gateway persisted and this run
// already consumed, so a stream that ends early cannot invent an answer.
//
// An interruption whose calls parked on client jobs comes back as a parkedRun
// naming the jobs.
func drainAgent(it *adk.AsyncIterator[*adk.AgentEvent]) error {
	var first error
	var jobs []string
	for {
		event, ok := it.Next()
		if !ok {
			if errors.Is(first, errRunInterrupted) && len(jobs) > 0 {
				return &parkedRun{jobIDs: jobs}
			}
			return first
		}
		if event.Err != nil && first == nil {
			first = event.Err
		}
		if event.Action != nil && event.Action.Interrupted != nil {
			for _, c := range event.Action.Interrupted.InterruptContexts {
				if id, ok := parkedJobOf(c.Info); ok {
					jobs = append(jobs, id)
				}
			}
			if first == nil {
				first = errRunInterrupted
			}
		}
	}
}

func (s *Service) settlementOfRun(ctx context.Context, scope store.AccountScope, runID, lastRequest string) string {
	rows, err := scope.QueryPage(ctx, "creative_agent_steps", "llm_request_id,ordinal", "run_id=$2 AND kind='model'", []store.OrderBy{{Column: "ordinal"}}, maxRunSteps, 0, runID)
	if err != nil {
		return "unknown"
	}
	type requestLink struct {
		id      *string
		ordinal int64
	}
	var links []requestLink
	for rows.Next() {
		var link requestLink
		if err = rows.Scan(&link.id, &link.ordinal); err != nil {
			rows.Close()
			return "unknown"
		}
		links = append(links, link)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return "unknown"
	}
	requests := map[string]bool{}
	for _, link := range links {
		if link.id != nil {
			requests[*link.id] = true
			continue
		}
		// The request may have reached the provider before its secondary index was
		// written. A missing checkpoint must not turn that unknown bill into zero.
		view, err := s.gateway.RequestForBinding(ctx, scope, callerService, turnBindingKey(runID, link.ordinal))
		if errors.Is(err, llmgateway.ErrNotFound) {
			continue
		}
		if err != nil {
			return "unknown"
		}
		requests[view.ID] = true
	}
	if lastRequest != "" {
		requests[lastRequest] = true
	}
	// A step links only the request that finally answered. Attempts a retry
	// superseded belong to the same run group and keep their own money facts.
	grouped, err := s.gateway.CallerGroupRequestIDs(ctx, scope, callerService, runID)
	if err != nil {
		return "unknown"
	}
	for _, id := range grouped {
		requests[id] = true
	}
	state := "not_started"
	for id := range requests {
		next := s.settlementOf(ctx, scope, id)
		if next == "unknown" {
			return next
		}
		if next == "pending" || state == "pending" {
			state = "pending"
		} else if next == "settled" {
			state = "settled"
		}
	}
	return state
}

// unloadedReferenceReason says why a history reference is told by label only.
func unloadedReferenceReason(err error) string {
	if errors.Is(err, ErrModelCapability) {
		return "当前模型不能看图"
	}
	return "本会话的外发授权不含这类内容"
}
