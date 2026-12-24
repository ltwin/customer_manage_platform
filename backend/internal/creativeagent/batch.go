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
	"github.com/cloudwego/eino/compose"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// toolConcurrency bounds the calls of one answer that run at once. A call
// waiting for another holds no slot. It is a package constant rather than a
// limit, so checkpoints registered before it stay compatible.
const toolConcurrency = 8

// resource is one thing a tool call touches. Shared uses coexist; an
// exclusive one waits for, and holds off, every other use of the same key.
//
// Keys live within one run, which binds one canvas: "canvas" is its topology,
// "node:<id>" one node's content, "node:*" every node's content, "library"
// the asset library, "plan" the plan block, "search:<query>" and
// "webpage:<url>" one outside lookup, and "run" everything.
type resource struct {
	key       string
	exclusive bool
}

const (
	keyRun     = "run"
	keyCanvas  = "canvas"
	keyNodes   = "node:*"
	keyLibrary = "library"
	keyPlan    = "plan"
)

func nodeKey(id string) string { return "node:" + id }

func keysMeet(a, b string) bool {
	switch {
	case a == b:
		return true
	case a == keyNodes:
		return strings.HasPrefix(b, "node:")
	case b == keyNodes:
		return strings.HasPrefix(a, "node:")
	}
	return false
}

func holdsRun(rs []resource) bool {
	return slices.ContainsFunc(rs, func(r resource) bool { return r.key == keyRun && r.exclusive })
}

// conflicts says whether two calls must keep the order the model gave them:
// they meet on a key and at least one of them writes it. A call holding the
// run meets every call, including one that names nothing.
func conflicts(a, b []resource) bool {
	if holdsRun(a) || holdsRun(b) {
		return true
	}
	for _, x := range a {
		for _, y := range b {
			if (x.exclusive || y.exclusive) && keysMeet(x.key, y.key) {
				return true
			}
		}
	}
	return false
}

// stringArgument reads one string field of a call's arguments; "" when the
// arguments or the field do not parse.
func stringArgument(args, field string) string {
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(args), &fields) != nil {
		return ""
	}
	var s string
	if json.Unmarshal(fields[field], &s) != nil {
		return ""
	}
	return strings.TrimSpace(s)
}

// Serialization alone does not imply a dependency. Only guard named
// producer/consumer pairs: never republish a stale node after its input
// failed, or veto independent edits just because they share a document.
func needsToolOutput(name, args string, prior llmgateway.ToolCall) bool {
	switch prior.Name {
	case setNodePromptTool:
		if name != generateNodeTool {
			return false
		}
	case generateNodeTool, compressImageTool:
		if name != saveLibraryTool && name != compressImageTool {
			return false
		}
	default:
		return false
	}
	node := stringArgument(args, "node_id")
	return node != "" && node == stringArgument(string(prior.Arguments), "node_id")
}

// plannedCall is one call of an answer as the journal recorded it.
type plannedCall struct {
	id, name, args string
	finished       bool
}

// toolBatch is the dispatch plan of one model answer. It is rebuilt from the
// journal and the canvas whenever execution (re)starts, so nothing about it
// is persisted.
type toolBatch struct {
	position map[string]int // framework call ID → place in the answer
	finished []bool         // already in the journal when the plan was made
	deps     [][]int
	done     []chan struct{}
	closing  []sync.Once
	slots    chan struct{}
	mu       sync.Mutex
	// stopped is the first error that ends the run. Calls that have not
	// started by then never will.
	stopped error
}

func newToolBatch(calls []plannedCall, upstream map[string][]string) *toolBatch {
	b := &toolBatch{position: map[string]int{}, finished: make([]bool, len(calls)), deps: make([][]int, len(calls)),
		done: make([]chan struct{}, len(calls)), closing: make([]sync.Once, len(calls)), slots: make(chan struct{}, toolConcurrency)}
	used := make([][]resource, len(calls))
	rewired := false
	for j, c := range calls {
		b.position[c.id] = j
		b.done[j] = make(chan struct{})
		used[j] = toolResources(c.name, c.args, upstream, rewired)
		for i := range j {
			if conflicts(used[i], used[j]) {
				b.deps[j] = append(b.deps[j], i)
			}
		}
		if c.finished {
			// Resumed answers skip finished calls entirely, so their signal
			// cannot wait for a replay that may never come.
			b.finished[j] = true
			b.finish(j)
			continue
		}
		// A finished call is already in the canvas the plan read.
		rewired = rewired || conflicts(used[j], []resource{{keyCanvas, false}})
	}
	return b
}

func (b *toolBatch) finish(i int) { b.closing[i].Do(func() { close(b.done[i]) }) }

// acquire waits for the calls i depends on, then for a slot.
func (b *toolBatch) acquire(ctx context.Context, i int) error {
	for _, dep := range b.deps[i] {
		select {
		case <-b.done[dep]:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	select {
	case b.slots <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (b *toolBatch) release() { <-b.slots }

// start is checked after the slot is taken, so a call that waited cannot
// slip past a stop that happened meanwhile.
func (b *toolBatch) start() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.stopped
}

func (b *toolBatch) stop(err error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.stopped == nil {
		b.stopped = err
	}
}

// pendingBatch is the plan of the answer being executed, built once by the
// first call to arrive while the others wait.
type pendingBatch struct {
	parent string
	ready  chan struct{}
	batch  *toolBatch
	err    error
}

// dispatch runs one call of the answer when what it depends on has finished
// and a slot is free. Admission still happens inside callTool, right before
// the call runs, exactly as when calls ran one by one.
func (h *runtimeHandler) dispatch(ctx context.Context, name, callID, args string, read func(context.Context) (string, error)) (string, error) {
	parent, _ := h.current.get()
	b, err := h.batchFor(ctx, parent)
	if err != nil {
		return "", err
	}
	i, ok := b.position[callID]
	if !ok || b.finished[i] {
		// Unknown calls fail in callTool; finished ones replay from the journal.
		return h.callTool(ctx, name, callID, args, read)
	}
	defer b.finish(i)
	if err := b.acquire(ctx, i); err != nil {
		b.stop(err)
		return "", err
	}
	defer b.release()
	if err := b.start(); err != nil {
		return "", err
	}
	result, err := h.callTool(ctx, name, callID, args, read)
	if err != nil && !parkedCall(err) {
		// Recorded before the slot is given back, so no waiting call starts.
		// A parked call is not a failure: its siblings run and park or finish
		// on their own, or they would all fail with its interrupt.
		b.stop(err)
	}
	return result, err
}

func parkedCall(err error) bool {
	info, ok := compose.IsInterruptRerunError(err)
	if !ok {
		return false
	}
	_, ok = parkedJobOf(info)
	return ok
}

func (h *runtimeHandler) batchFor(ctx context.Context, parent string) (*toolBatch, error) {
	h.mu.Lock()
	p := h.pending
	build := p == nil || p.parent != parent
	if build {
		// A new answer starts only after every call of the last one returned.
		p = &pendingBatch{parent: parent, ready: make(chan struct{})}
		h.pending = p
	}
	h.mu.Unlock()
	if build {
		p.batch, p.err = h.planBatch(ctx, parent)
		close(p.ready)
	}
	select {
	case <-p.ready:
		return p.batch, p.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// planBatch reads the answer's calls from the journal, and the canvas for the
// nodes its generations read.
func (h *runtimeHandler) planBatch(ctx context.Context, parent string) (*toolBatch, error) {
	var calls []plannedCall
	var canvasID *string
	err := h.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", h.held.ConversationID).Scan(&canvasID); err != nil {
			return err
		}
		rows, err := tx.QueryPage(ctx, "creative_agent_steps", "state,input,tool_call_index", "run_id=$2 AND parent_model_step_id=$3 AND retry_of_step_id IS NULL", []store.OrderBy{{Column: "tool_call_index"}}, h.service.limits.ToolCallsPerTurn, 0, h.held.RunID, parent)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var state string
			var raw []byte
			var index int
			if err = rows.Scan(&state, &raw, &index); err != nil {
				return err
			}
			var c llmgateway.ToolCall
			if err = json.Unmarshal(raw, &c); err != nil {
				return err
			}
			calls = append(calls, plannedCall{id: runtimeCallID(parent, index), name: c.Name, args: string(c.Arguments), finished: state == "succeeded" || state == "failed"})
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	var nodes []string
	for _, c := range calls {
		if c.name == generateNodeTool && !c.finished {
			if id := stringArgument(c.args, "node_id"); id != "" {
				nodes = append(nodes, id)
			}
		}
	}
	var upstream map[string][]string
	if len(nodes) > 0 && canvasID != nil {
		// Without the canvas the generations run one at a time, as before.
		if upstream, err = creativecanvas.GenerationUpstream(ctx, h.scope, *canvasID, nodes); err != nil {
			h.service.logger.WarnContext(ctx, "creative agent could not read generation upstream",
				slog.String("run_id", h.held.RunID), slog.String("error", err.Error()))
			upstream = nil
		}
	}
	return newToolBatch(calls, upstream), nil
}

type toolStepKey struct{}

// withToolStep names the journal row of the call ctx runs. Tools that write
// derive their idempotent identity from it, so it travels with the call.
func withToolStep(ctx context.Context, stepID string) context.Context {
	return context.WithValue(ctx, toolStepKey{}, stepID)
}

func toolStepFrom(ctx context.Context) string {
	s, _ := ctx.Value(toolStepKey{}).(string)
	return s
}

// A batch check is a read of a published preview. It never publishes a
// read_image_doc result, advances the event cursor or creates a page job.
const batchReviewKey = "creative_batch_preview"

type batchReview struct {
	Parent, Doc, Revision, Image string
	Canvas                       viewRect
	Active                       bool
}

func latestAnswer(messages []*schema.Message) (int, *schema.Message) {
	for i := len(messages) - 1; i >= 0; i-- {
		if messages[i].Role == schema.Assistant {
			if messages[i].Extra["creative_history_group"] != nil {
				break
			}
			return i, messages[i]
		}
	}
	return -1, nil
}

func changesPicture(name, args string) bool {
	switch name {
	case paintImageTool, transformImageTool:
		return true
	case editImageDocTool:
		var edit struct {
			Operations []struct {
				Op     string
				Layers []map[string]json.RawMessage
			}
		}
		if json.Unmarshal([]byte(args), &edit) != nil {
			return false
		}
		for _, op := range edit.Operations {
			switch op.Op {
			case "rename", "sample", "select", "set_context", "load_mask", "put_image_material", "remove_image_material":
			case "update_layers":
				for _, l := range op.Layers {
					for k := range l {
						switch k {
						case "id", "name", "color_tag", "locked_position", "locked_all", "locked_pixels", "locked_transparency":
						default:
							return true
						}
					}
				}
			default:
				return true
			}
		}
	}
	return false
}

// Use the actual receipt, not the proposed revision, step status or order
// in which page completions arrived. Start over after each later write.
func batchReviews(messages []*schema.Message, parent string) []batchReview {
	at, answer := latestAnswer(messages)
	if answer == nil || len(answer.ToolCalls) == 0 {
		return nil
	}
	results := map[string]*schema.Message{}
	for _, m := range messages[at+1:] {
		if m.Role == schema.Tool {
			results[m.ToolCallID] = m
		}
	}
	var checks []batchReview
	for index, c := range answer.ToolCalls {
		m := results[c.ID]
		if m == nil || c.ID != runtimeCallID(parent, index) {
			continue
		}
		name, args := c.Function.Name, c.Function.Arguments
		doc := stringArgument(args, "document_id")
		if doc == "" {
			continue
		}
		i := slices.IndexFunc(checks, func(v batchReview) bool { return v.Doc == doc })
		if rev := stringArgument(m.Content, "written_revision"); rev != "" && changesPicture(name, args) {
			next := batchReview{Parent: parent, Doc: doc, Revision: rev}
			if i < 0 {
				checks = append(checks, next)
			} else {
				checks[i] = next
			}
			continue
		}
		if i < 0 || !imageReadResult(name) || messageImageID(m) == "" {
			continue
		}
		if coversFinal(m, name, args, checks[i], messages) {
			checks[i].Active = true
			checks[i].Image = messageImageID(m)
		}
	}
	return checks
}

func coversFinal(m *schema.Message, name, args string, v batchReview, history []*schema.Message) bool {
	if stringArgument(m.Content, "document_id") != v.Doc || stringArgument(m.Content, "trial_id") != "" {
		return false
	}
	if name == readImageDocTool {
		var r struct {
			Behind    bool `json:"preview_behind"`
			Materials json.RawMessage
		}
		return json.Unmarshal([]byte(m.Content), &r) == nil && !r.Behind && len(r.Materials) == 0 && stringArgument(m.Content, "preview_revision") == v.Revision
	}
	view := stringArgument(args, "view")
	if view != "" && view != "composite" || stringArgument(m.Content, "rendered_revision") != v.Revision {
		return false
	}
	var r struct {
		Rect viewRect
		Grid bool
	}
	if json.Unmarshal([]byte(m.Content), &r) != nil || r.Grid || r.Rect.Width <= 0 {
		return false
	}
	names := toolNameMap(history)
	for i := len(history) - 1; i >= 0; i-- {
		p := history[i]
		if p.Role != schema.Tool || messageToolName(p, names) != readImageDocTool || stringArgument(p.Content, "document_id") != v.Doc {
			continue
		}
		var d struct{ Canvas viewRect }
		return json.Unmarshal([]byte(p.Content), &d) == nil && r.Rect == d.Canvas
	}
	return false
}

func (h *runtimeHandler) reviewBatch(ctx context.Context, state *adk.ChatModelAgentState) error {
	h.reviews = nil
	if h.preViews || h.current == nil {
		return nil
	}
	parent, _ := h.current.get()
	if parent == "" {
		return nil
	}
	h.reviews = batchReviews(state.Messages, parent)
	// An already published document preview is readable even when live
	// inspection is unavailable. Keep the same consent and vision gates as
	// read_image_doc. currentPreview and validReview recheck the exact head.
	if len(h.reviews) == 0 || !h.previewEnabled || !h.held.Model.Capability.ImageInput || h.service.images == nil || !h.allowed(readImageDocTool) {
		return nil
	}
	// Only wait for a running editor. Without one, sample the pointer once.
	until := time.Now()
	if h.allowed(inspectImageTool) {
		until = until.Add(1200 * time.Millisecond)
	}
	for i := range h.reviews {
		r := &h.reviews[i]
		if r.Active {
			continue
		}
		if err := h.currentPreview(ctx, r, until); err != nil {
			return err
		}
		if r.Image == "" {
			continue
		}
		data, _ := json.Marshal(r)
		m := schema.UserMessage(fmt.Sprintf("批末合成预览，文档 %s 第%s版。按 views 的来源和版本核对实发图片，不作为可写凭据。历史画面会再次附带，附件顺序不代表首次送达时间。", r.Doc, r.Revision))
		m.Extra = map[string]any{batchReviewKey: string(data), imageRefsKey: r.Image, viewInputKey: "review/" + parent + "/" + r.Doc}
		state.Messages = append(state.Messages, m)
	}
	return nil
}

func (h *runtimeHandler) currentPreview(ctx context.Context, r *batchReview, until time.Time) error {
	for {
		var rendered, target *int64
		var failures *int
		err := h.scope.QueryRow(ctx, "creative_image_preview_status", "rendered_revision,target_revision,failures", "document_id=$2", r.Doc).Scan(&rendered, &target, &failures)
		ready := rendered != nil && fmt.Sprint(*rendered) == r.Revision
		pending := target != nil && fmt.Sprint(*target) == r.Revision && failures != nil && *failures == 0
		if errors.Is(err, store.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if ready {
			break
		}
		if !pending || time.Now().After(until) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(120 * time.Millisecond):
		}
	}
	return h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := h.service.admitRunConsentInTx(ctx, tx, h.held)
		if err != nil {
			return err
		}
		if !consentHas(consent, "image_preview") || !consentHas(consent, "canvas_metadata") {
			return nil
		}
		if err = tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		s := creativeimagedoc.RunStep{RunID: h.held.RunID, DocumentID: r.Doc}
		doc, err := creativeimagedoc.AgentReadInTx(ctx, tx, s, nil, true, h.service.limits.ToolResultBytes-1024)
		if err != nil {
			return err
		}
		if doc.PreviewRevision != nil && fmt.Sprint(*doc.PreviewRevision) == r.Revision && fmt.Sprint(doc.Revision) == r.Revision {
			r.Image = doc.PreviewID
			r.Canvas = viewRect{Width: doc.Canvas.Width, Height: doc.Canvas.Height}
		}
		return nil
	})
}

func reviewOf(m *schema.Message) (batchReview, bool) {
	var r batchReview
	raw, ok := m.Extra[batchReviewKey].(string)
	if !ok || json.Unmarshal([]byte(raw), &r) != nil {
		return r, false
	}
	return r, r.Image != "" && r.Image == messageImageID(m)
}

func reviewAttached(messages []llmgateway.Message, id string) bool {
	return id != "" && slices.ContainsFunc(messages, func(m llmgateway.Message) bool {
		return slices.ContainsFunc(m.Blocks, func(b llmgateway.Block) bool { return b.Image != nil && b.Image.RevisionID == id })
	})
}
func (h *runtimeHandler) checkReviews(ctx context.Context, messages []llmgateway.Message) ([]llmgateway.Message, error) {
	for _, r := range h.reviews {
		if reviewAttached(messages, r.Image) {
			continue
		}
		text := "改动已保存，画面待核对。请核对最新合成预览，或让助手只回看画面，无需重做已保存的改动。"
		hint := "若要补看先读取最新版本。"
		switch {
		case !h.held.Model.Capability.ImageInput:
			text = "改动已保存，画面待核对。当前模型无法看图，请在编辑器中检查效果。"
			hint = ""
		case !h.previewEnabled || h.service.images == nil:
			text = "改动已保存，画面待核对。本轮无法查看预览，请在编辑器中检查效果。"
			hint = ""
		case !h.allowed(inspectImageTool):
			text = "改动已保存，画面待核对。尚未收到本版合成预览。"
			hint = "本轮没有实时回看工具，无需搜索。可用 read_image_doc 核对新图层和预览。若预览仍滞后，说明已写入和未目检的部分，不要轮询或重复写入。"
		}
		msg := fmt.Sprintf("文档 %s 第%s版。%s 不能声称已目检。%s", r.Doc, r.Revision, text, hint)
		messages = append(messages, llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: msg}}})
		if err := h.notice(ctx, observationKey("review", r.Parent, r.Doc), "creative_image_review_pending", text); err != nil {
			return nil, err
		}
	}
	return messages, nil
}

func (h *runtimeHandler) notice(ctx context.Context, key, code, text string) error {
	return h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := h.service.admitDispatchInTx(ctx, tx, h.held, h.revisions); err != nil {
			return err
		}
		exists, err := tx.Exists(ctx, "creative_agent_blocks", "run_id=$2 AND source_key=$3", h.held.RunID, key)
		if err != nil || exists {
			return err
		}
		_, err = writeBlockInTx(ctx, tx, h.held.RunID, key, blockChange{Type: BlockNotice, State: "complete", Set: noticePayload{Code: code, Message: text}})
		return err
	})
}
