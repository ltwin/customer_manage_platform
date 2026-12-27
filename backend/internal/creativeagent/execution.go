package creativeagent

import (
	"context"
	"slices"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Each construction injects the current trusted claim. No account, model or
// transaction handle is recovered from Eino's serialized session values.
type runExecution struct {
	runtime    *runtimeHandler
	checkpoint *runCheckpoint
	config     adk.ChatModelAgentConfig
	prompt     []*schema.Message
	outcome    turnOutcome
}

func (s *Service) newRunExecution(ctx context.Context, scope store.AccountScope, held claim) (*runExecution, error) {
	if err := s.stillRunnable(ctx, scope, held); err != nil {
		return nil, err
	}
	prompt, revisions, history, hasSceneContext, err := s.assemble(ctx, scope, held)
	if err != nil {
		return nil, err
	}
	delivered, err := deliveredInputRevisions(ctx, scope, held.RunID)
	if err != nil {
		return nil, err
	}
	for _, id := range delivered {
		if !slices.Contains(revisions, id) {
			revisions = append(revisions, id)
		}
	}

	execution := &runExecution{prompt: prompt}
	var current currentStep
	runtime := &runtimeHandler{brush: s.brushEnvironment(), BaseChatModelAgentMiddleware: &adk.BaseChatModelAgentMiddleware{}, service: s, scope: scope, held: held, revisions: revisions, current: &current}
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		if runtime.measure, err = conversationMeasureInTx(ctx, tx, held.ConversationID); err != nil {
			return err
		}
		runtime.skillIndex, err = frozenSkillIndexInTx(ctx, tx, held.RunID)
		return err
	}); err != nil {
		return nil, err
	}
	adapter, err := s.gateway.NewEinoModel(llmgateway.ModelSession{
		CallSession: llmgateway.CallSession{
			Scope:           scope,
			Limits:          func(tx store.TxAccountScope) llmgateway.LimitView { return tx.LLMLimitView() },
			CallerService:   callerService,
			CallerGroupID:   held.RunID,
			GroupDeadline:   held.Deadline,
			ModelKey:        held.Model.ModelKey,
			ReasoningEffort: held.ReasoningEffort,
			OutputLimit:     held.Model.Capability.MaxOutputTokens,
			Deadline:        held.Deadline,
			Prelock: func(ctx context.Context, tx store.TxAccountScope) error {
				return tx.LockCreativeWrite(ctx)
			},
			// The last check, inside the transaction that records the dispatch
			// intent. An authorisation withdrawn in a transaction that commits
			// first stops the bytes; one withdrawn after is honestly too late.
			// The inputs this request carries are delivered with the same
			// commit: a request refused before it goes out leaves them unread.
			Admit: func(tx store.TxAccountScope) error {
				return execution.admitDispatchInTx(ctx, tx)
			},
		},
		// Streamed so the photographer sees the answer form; the framework still
		// receives only the complete validated result.
		Stream:       true,
		Sink:         &textSink{service: s, scope: scope, held: held, current: &current, ctx: ctx},
		BindMessages: runtime.bindMessages,
		RestrictTool: extensionRestrictedTool,
		// The step is the durable name of this turn, so a resumed run replays
		// the request it already paid for instead of buying a second one.
		TurnKey: func(ctx context.Context, chat llmgateway.ChatRequest) (string, error) {
			previous, _ := current.get()
			composition := runtime.takeComposition()
			if runtime.replay == nil && !runtime.preDiscovery {
				composition.Continuity = runtime.window.compare(chat, runtime.measure.Ratio)
				if err := checkMeasuredWindow(composition.Continuity, held.Model.InputWindowTokens()); err != nil {
					return "", err
				}
			}
			stepID, bindingKey, err := s.prepareModelStep(ctx, scope, held, previous, chat, composition, runtime.carriedNotices(), runtime.delivery()...)
			if err != nil {
				return "", err
			}
			if runtime.replay == nil {
				runtime.window.remember(chat)
			}
			runtime.toolImages = previousToolImages(stepID, chat.Messages)
			current.set(stepID, bindingKey)
			return bindingKey, nil
		},
		Consume: func(tx store.TxAccountScope, result llmgateway.Result) error {
			return execution.consumeInTx(ctx, tx, result)
		},
	})
	if err != nil {
		return nil, translateGateway(err)
	}
	toolsConfig, handlers, err := runtime.configure(ctx)
	if err != nil {
		return nil, err
	}
	page, hasDiscovery, err := runtime.initializeSkillPage(ctx)
	if err != nil {
		return nil, err
	}
	carried, err := runtime.carrySkills(ctx, history)
	if err != nil {
		return nil, err
	}
	if hasDiscovery {
		hint := sceneFundamentalsHint(hasSceneContext, page, held.Skill, carried)
		discovery, err := skillDiscoveryTextWithHint(page, held.Skill, hint)
		if err != nil {
			return nil, err
		}
		if discovery != "" {
			message := schema.UserMessage(discovery)
			message.Extra = map[string]any{inputKindKey: inputSkillIndex, "creative_history_group": "skill-discovery"}
			execution.prompt = append([]*schema.Message{message}, execution.prompt...)
		}
	}
	execution.config = adk.ChatModelAgentConfig{
		Name:        agentName,
		Description: "创作助手",
		Instruction: instructionOf(held.Skill),
		Model:       adapter,
		ToolsConfig: toolsConfig,
		Handlers:    handlers,
		// Not a policy: the run's duration and the account budget bound it.
		MaxIterations: maxRunSteps,
	}

	execution.runtime = runtime
	execution.checkpoint, err = newRunCheckpoint(runtime)
	if err != nil {
		return nil, err
	}
	runtime.checkpoint = execution.checkpoint
	return execution, nil
}

// admitDispatchInTx is the production gateway dispatch admission callback
// wired into llmgateway.ModelSession.Admit. It rechecks run lease, consent,
// bound revisions, library-open state for carried library material, and active
// status of any bound compaction checkpoints under the consent FOR SHARE lock.
func (e *runExecution) admitDispatchInTx(ctx context.Context, tx store.TxAccountScope) error {
	h := e.runtime
	// A recorded provider result may be consumed locally, never redispatched.
	if h.replay != nil {
		return errCheckpointJournal
	}
	consent, err := h.service.admitDispatchConsentInTx(ctx, tx, h.held, slices.Concat(h.revisions, h.boundRevisions()))
	if err != nil {
		return err
	}
	for _, r := range h.boundReviews {
		ok, err := h.validReview(ctx, tx, consent, r)
		if err != nil {
			return err
		}
		if !ok {
			return ErrRunState
		}
	}
	// Bound with library results/arguments while library search was open,
	// and closed before this commit: those results must not go.
	if h.carriesLibrary() && !libraryOpen(consent, true) {
		return ErrLibraryClosed
	}
	// Recheck any compaction checkpoint bound into this request: if it was
	// retired between bindMessages and dispatch, refuse dispatch cleanly.
	for _, cid := range h.boundCompactions() {
		active, err := tx.Exists(ctx, "creative_agent_compactions", "id=$2 AND invalidated_at IS NULL", cid)
		if err != nil {
			return err
		}
		if !active {
			if !libraryOpen(consent, true) {
				return ErrLibraryClosed
			}
			return ErrRunState
		}
	}
	if err := markInputsDeliveredInTx(ctx, tx, h.held.RunID, h.delivery()); err != nil {
		return err
	}
	step, _ := h.current.get()
	return markNoticesDeliveredInTx(ctx, tx, step, h.carriedNotices())
}

// The Gateway calls this inside its consumer transaction. Losing execution
// authority must roll back consumption so the current holder can save the result.
func (e *runExecution) consumeInTx(ctx context.Context, tx store.TxAccountScope, result llmgateway.Result) error {
	h := e.runtime
	stepID, _ := h.current.get()
	if err := h.planInTx(ctx, tx, stepID, result); err != nil {
		return err
	}
	h.mu.Lock()
	rejected := h.resultErr != nil
	h.mu.Unlock()
	if rejected {
		result.ToolCalls = nil
		result.Text = ""
	}
	delivered, err := h.service.consumeResultInTx(ctx, tx, h.held, stepID, result)
	if err != nil {
		return err
	}
	if err := h.recordMeasureInTx(ctx, tx, stepID, result.Usage); err != nil {
		return err
	}
	if err := h.service.writeToolBlocksForModelStepInTx(ctx, tx, h.held.RunID, stepID); err != nil {
		return err
	}
	if len(result.ToolCalls) == 0 {
		// The final answer's watermark: notices up to here are this run's to
		// answer, later ones the next run's.
		if _, err := tx.Update(ctx, "creative_agent_steps",
			"background_notification_through_ordinal=(SELECT next_message_ordinal-1 FROM creative_agent_conversations WHERE account_id=$1 AND id=$3)",
			"id=$2", stepID, h.held.ConversationID); err != nil {
			return err
		}
	}
	e.outcome.Delivered = e.outcome.Delivered || delivered
	return nil
}

func (e *runExecution) run(ctx context.Context) (turnOutcome, error) {
	h := e.runtime
	_, found, err := e.checkpoint.Get(ctx, h.held.RunID)
	if err != nil {
		return e.outcome, err
	}
	if !found {
		// A compaction step precedes the framework's first checkpoint; it is
		// the run's own journal, not a turn the framework lost.
		count, err := h.scope.Count(ctx, "creative_agent_steps", "run_id=$2 AND kind<>'compaction'", h.held.RunID)
		if err != nil {
			return e.outcome, err
		}
		if count != 0 {
			return e.outcome, errCheckpointMissing
		}
	}
	if h.preImageTools || h.preViews || h.preDiscovery {
		e.config.ToolsConfig, e.config.Handlers, err = h.configureTools(ctx)
		if err != nil {
			return e.outcome, err
		}
	}
	agent, err := adk.NewChatModelAgent(ctx, &e.config)
	if err != nil {
		return e.outcome, err
	}
	runner := adk.NewRunner(ctx, adk.RunnerConfig{Agent: agent, CheckPointStore: e.checkpoint})
	var iterator *adk.AsyncIterator[*adk.AgentEvent]
	switch {
	case len(e.checkpoint.continuation) > 0:
		iterator = runner.Run(ctx, e.checkpoint.continuation, adk.WithCheckPointID(h.held.RunID))
	case found:
		iterator, err = runner.Resume(ctx, h.held.RunID)
		if err != nil {
			return e.outcome, err
		}
	default:
		iterator = runner.Run(ctx, e.prompt, adk.WithCheckPointID(h.held.RunID))
	}
	runErr := drainAgent(iterator)
	// A steer accepted while the final answer was being written was not in
	// that request. The run answers it before it ends (design R4); a steer
	// after the answer was recorded is refused, so this sees all of them.
	for runErr == nil {
		pending, err := h.undeliveredInputs(ctx)
		if err != nil {
			runErr = err
			break
		}
		if !pending {
			// A background result that arrived before the final answer was
			// recorded is answered by this run as well.
			if pending, err = noticesWithinInTx(ctx, h.scope, h.held.RunID, h.held.ConversationID); err != nil {
				runErr = err
				break
			}
		}
		if !pending {
			break
		}
		iterator = runner.Run(ctx, h.finalMessages(), adk.WithCheckPointID(h.held.RunID))
		runErr = drainAgent(iterator)
	}
	// Keep queries after cancellation bounded, and derive delivery from the
	// journal: a replayed Gateway result does not invoke Consume a second time.
	lookupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), finishTimeout)
	defer cancel()
	step, binding := h.current.get()
	e.outcome.StepID = step
	if binding != "" {
		if view, err := h.service.gateway.RequestForBinding(lookupCtx, h.scope, callerService, binding); err == nil {
			e.outcome.RequestID = view.ID
		}
	}
	delivered, err := h.scope.Count(lookupCtx, "creative_agent_messages", "run_id=$2 AND role='assistant' AND status='complete' AND NOT (body ? 'tool_calls')", h.held.RunID)
	if err != nil && runErr == nil {
		runErr = err
	}
	e.outcome.Delivered = e.outcome.Delivered || delivered > 0
	return e.outcome, translateGateway(runErr)
}
