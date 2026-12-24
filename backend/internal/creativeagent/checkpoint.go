package creativeagent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	checkpointRuntime    = "eino/v0.9.19"
	checkpointSerializer = "adk-gob/creative-1"
	batchSerializer      = "creative-batch-json/1"
	checkpointRegistry   = "creative-runtime/4"
	// The framework's gob holds the conversation about four times over (run
	// session, agent state, root input, interrupt state), reasoning included.
	// A 256K-token window at four bytes per token is ~1 MiB of model input
	// before compaction, so the cap must sit well above four times that; at
	// 1 MiB it ended runs whose context was a quarter full.
	checkpointMaxBytes = 16 << 20

	// Bounded retries for confirmed serialization / deadlock rollbacks when
	// persisting a checkpoint. Only the pure-DB transaction is replayed.
	checkpointSaveAttempts = 4
)

var (
	errCheckpointMissing  = errors.New("creative run has a journal but no checkpoint")
	errCheckpointVersion  = errors.New("creative checkpoint is incompatible with this runtime")
	errCheckpointJournal  = errors.New("creative checkpoint cannot be reconciled with its journal")
	errCheckpointConflict = errors.New("creative checkpoint revision changed")
	errRunInterrupted     = errors.New("creative execution interrupted with a saved checkpoint")
)

// The opaque framework payload supplies control flow, never authority. The
// account, current claim and schema identities come from this fresh adapter.
// One adapter belongs to one execution; revision is its optimistic write fence.
type runCheckpoint struct {
	runtime        *runtimeHandler
	registryDigest string
	// legacyDigest is the registry before run_in_background; a checkpoint
	// saved under it resumes with those tool definitions.
	legacyDigest string
	skillDigest  string
	mu           sync.Mutex
	revision     int64
	// Captured before fan-out. The last synchronous receipt seals this batch.
	outgoing     []*schema.Message
	continuation []*schema.Message
	later        map[string]checkpointStep
}

var _ adk.CheckPointStore = (*runCheckpoint)(nil)
var _ adk.CheckPointDeleter = (*runCheckpoint)(nil)

func newRunCheckpoint(h *runtimeHandler) (*runCheckpoint, error) {
	registry, err := registryDigest(h)
	if err != nil {
		return nil, err
	}
	legacy := h.legacyToolSchemas
	h.legacyToolSchemas = true
	old, err := registryDigest(h)
	h.legacyToolSchemas = legacy
	if err != nil {
		return nil, err
	}
	skill, err := json.Marshal(h.held.Skill)
	if err != nil {
		return nil, err
	}
	return &runCheckpoint{runtime: h, registryDigest: registry, legacyDigest: old, skillDigest: digestBytes(skill)}, nil
}

// A parked run must resume with exactly the schemas it saw, including
// whether background execution or image tools were available at all.
func (c *runCheckpoint) matchOlderRegistry(want string) error {
	h := c.runtime
	// Restoring an earlier run must not expose a new tool or its hint.
	if h.focus.brushDocument != "" {
		h.focus.brushDocument = ""
		got, err := registryDigest(h)
		if err != nil {
			return err
		}
		if got == want {
			c.registryDigest = got
			return nil
		}
	}
	// Match by the stored tool digest. Never infer the environment from
	// module text or from the capabilities of a newly connected page.
	if h.service.imagePages != nil {
		for _, v := range []struct {
			brush                              creativeimagedoc.BrushEnvironment
			contour                            contourSchema
			priorLimits, priorStudio, original bool
		}{
			{brush: creativeimagedoc.ContourBrush, contour: contourScheduled},
			{brush: creativeimagedoc.ContourBrush, contour: contourOriginal},
			{brush: creativeimagedoc.StudioBrush},
			{brush: creativeimagedoc.StudioBrush, priorLimits: true},
			{brush: creativeimagedoc.StudioBrush, priorStudio: true},
			{brush: creativeimagedoc.FineBrush},
			{brush: creativeimagedoc.FineBrush, original: true},
			{brush: creativeimagedoc.LegacyBrush},
		} {
			h.brush, h.originalFineHints = v.brush, v.original
			h.contourSchema = v.contour
			h.priorPaintLimits, h.priorStudioHints = v.priorLimits, v.priorStudio
			got, err := registryDigest(h)
			if err != nil {
				return err
			}
			if got == want {
				c.registryDigest = got
				return nil
			}
		}
	}
	// Pre-continuity checkpoints carry the old image tool descriptions.
	h.preContinuity = true
	got, err := registryDigest(h)
	if err != nil {
		return err
	}
	if got == want {
		c.registryDigest = got
		return nil
	}
	// v4 included a mutable account setting. Try both old projections without
	// modifying the execution's live permissions.
	for _, mode := range []string{"", "v5", "v4-open", "v4-closed"} {
		h.preDiscovery = mode != ""
		if mode == "v5" {
			mode = ""
		}
		h.digestFormat = mode
		if h.preDiscovery {
			for _, old := range []bool{false, true} {
				h.legacyToolSchemas = old
				got, err := registryDigest(h)
				if err != nil {
					return err
				}
				if got == want {
					c.registryDigest = got
					return nil
				}
			}
			h.legacyToolSchemas = false
		}
		if err := c.matchViewRegistry(want); !errors.Is(err, errCheckpointVersion) {
			return err
		}
	}
	h.digestFormat = ""
	h.preDiscovery = false
	return errCheckpointVersion
}

func (c *runCheckpoint) matchViewRegistry(want string) error {
	h := c.runtime
	if err := c.matchEarlierSchemas(want); !errors.Is(err, errCheckpointVersion) || h.preViews {
		return err
	}
	h.preViews = true
	got, err := registryDigest(h)
	if err == nil && got == want {
		c.registryDigest = got
		return nil
	}
	if err == nil {
		err = c.matchEarlierSchemas(want)
	}
	if err != nil {
		h.preViews = false
	}
	return err
}

func (c *runCheckpoint) matchEarlierSchemas(want string) error {
	h := c.runtime
	before, legacy, images, full := h.preImageTools, h.legacyToolSchemas, h.legacyImageSchemas, h.fullAdjustmentSchemas
	prior, position, reset := h.priorBrushSchemas, h.prePositionSchemas, h.preResetSchemas
	selection := h.preSelectionSchemas
	if h.materialTools && !h.previousMaterialSchema {
		h.previousMaterialSchema = true
		got, err := registryDigest(h)
		if err == nil && got == want {
			c.registryDigest = got
			return nil
		}
		h.previousMaterialSchema = false
		if err != nil {
			return err
		}
	}
	h.preSelectionSchemas = true
	for _, version := range []struct{ positioning, priorBrush, full, legacy, absent, reset bool }{
		{positioning: true, reset: true},
		{positioning: true}, {}, {priorBrush: true}, {priorBrush: true, full: true}, {priorBrush: true, legacy: true}, {priorBrush: true, absent: true},
	} {
		h.preResetSchemas = !version.reset
		h.prePositionSchemas = !version.positioning
		h.priorBrushSchemas = version.priorBrush
		h.fullAdjustmentSchemas, h.legacyImageSchemas, h.preImageTools = version.full, version.legacy, version.absent
		for _, old := range []bool{false, true} {
			h.legacyToolSchemas = old
			got, err := registryDigest(h)
			if err != nil {
				h.preSelectionSchemas = selection
				h.preImageTools, h.legacyToolSchemas, h.legacyImageSchemas, h.fullAdjustmentSchemas, h.priorBrushSchemas, h.prePositionSchemas, h.preResetSchemas = before, legacy, images, full, prior, position, reset
				return err
			}
			if got == want {
				c.registryDigest = got
				return nil
			}
		}
	}
	h.preSelectionSchemas = selection
	h.preImageTools, h.legacyToolSchemas, h.legacyImageSchemas, h.fullAdjustmentSchemas, h.priorBrushSchemas, h.prePositionSchemas, h.preResetSchemas = before, legacy, images, full, prior, position, reset
	return errCheckpointVersion
}

// registryDigest is the identity of the tools, limits and model a
// checkpoint is saved against.
func registryDigest(h *runtimeHandler) (string, error) {
	var infos []*schema.ToolInfo
	for _, d := range h.service.toolDefinitions() {
		if d.supported(h) && (!d.library || h.digestFormat != "v4-closed") {
			info, err := d.bind(h).Info(context.Background())
			if err != nil {
				return "", err
			}
			infos = append(infos, info)
		}
	}
	schemas, err := llmgateway.EinoToolDefinitions(infos)
	if err != nil {
		return "", err
	}
	entries := h.service.registeredTools()
	if !h.allowed(shareBrushTool) {
		entries = slices.DeleteFunc(entries, func(t ToolEntry) bool { return t.Key == shareBrushTool })
	}
	if !h.selectionTools() {
		entries = slices.DeleteFunc(entries, func(t ToolEntry) bool { return t.Key == getImageSelectionTool })
	}
	if h.preImageTools {
		entries = slices.DeleteFunc(entries, func(t ToolEntry) bool { return imageDocumentKey(t.Key) })
	}
	version := checkpointRegistry
	if h.digestFormat == "" {
		version = "creative-runtime/5"
		slices.SortFunc(entries, func(a, b ToolEntry) int { return strings.Compare(a.Key, b.Key) })
		slices.SortFunc(schemas, func(a, b llmgateway.ToolDefinition) int { return strings.Compare(a.Name, b.Name) })
	}
	registry, err := json.Marshal(struct {
		Version string                      `json:"version"`
		Tools   []ToolEntry                 `json:"tools"`
		Schemas []llmgateway.ToolDefinition `json:"schemas"`
		Limits  Limits                      `json:"limits"`
		Model   any                         `json:"model"`
	}{
		Version: version,
		Tools:   entries,
		Schemas: schemas,
		Limits:  h.service.limits,
		Model:   h.service.models.Snapshot(h.held.Model),
	})
	if err != nil {
		return "", err
	}
	return digestBytes(registry), nil
}
func digestBytes(b []byte) string { sum := sha256.Sum256(b); return hex.EncodeToString(sum[:]) }

type checkpointStep struct {
	ID         string `json:"id"`
	Ordinal    int64  `json:"ordinal"`
	Kind       string `json:"kind"`
	InputHash  string `json:"input_hash"`
	Parent     string `json:"parent"`
	State      string `json:"state"`
	OutputHash string `json:"output_hash"`
}

func (c *runCheckpoint) journal(ctx context.Context, tx store.TxAccountScope) ([]checkpointStep, error) {
	h := c.runtime
	limit := maxRunSteps
	rows, err := tx.QueryPage(ctx, "creative_agent_steps", "id,ordinal,kind,input_hash,parent_model_step_id,state,output",
		"run_id=$2", []store.OrderBy{{Column: "ordinal"}}, limit+1, 0, h.held.RunID)
	if err != nil {
		return nil, err
	}
	var steps []checkpointStep
	for rows.Next() {
		var step checkpointStep
		var output []byte
		var parent *string
		if err = rows.Scan(&step.ID, &step.Ordinal, &step.Kind, &step.InputHash, &parent, &step.State, &output); err != nil {
			rows.Close()
			return nil, err
		}
		if parent != nil {
			step.Parent = *parent
		}
		if len(output) > 0 {
			step.OutputHash = digestBytes(output)
		}
		steps = append(steps, step)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	if len(steps) > limit {
		return nil, errCheckpointJournal
	}
	return steps, nil
}

// A completed prefix is immutable. Prepared read-only plans may have committed
// since the checkpoint; their stored output will be replayed. Later model
// frames are checked against the full request hash at prepareModelStep, never
// selected merely because two prompts happen to look alike.
func compatibleJournal(saved, current []checkpointStep) bool {
	if len(saved) == 0 || len(current) < len(saved) {
		return false
	}
	for i, old := range saved {
		now := current[i]
		if old.ID != now.ID || old.Ordinal != now.Ordinal || old.Kind != now.Kind || old.InputHash != now.InputHash || old.Parent != now.Parent {
			return false
		}
		if old.State == now.State && old.OutputHash == now.OutputHash {
			continue
		}
		if old.Kind != "tool" || old.State != "prepared" {
			return false
		}
		if now.State == "prepared" {
			continue
		}
		if (now.State != "succeeded" && now.State != "failed") || now.OutputHash == "" {
			return false
		}
	}
	return true
}

func (c *runCheckpoint) Get(ctx context.Context, key string) ([]byte, bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	h := c.runtime
	if key != h.held.RunID {
		return nil, false, ErrNotFound
	}
	var payload []byte
	var found bool
	var currentStepID, binding string
	var loadedRevision int64
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := h.service.admitDispatchInTx(ctx, tx, h.held, h.revisions); err != nil {
			return err
		}
		var runtime, serializer, registry, skill, digest string
		var savedEpoch int64
		var journal []byte
		var retained time.Time
		err := tx.QueryRow(ctx, "creative_agent_checkpoints", "runtime_version,serializer_version,registry_digest,skill_catalog_digest,execution_epoch,revision,model_step_id,journal,payload,payload_digest,retained_until",
			"run_id=$2", key).Scan(&runtime, &serializer, &registry, &skill, &savedEpoch, &loadedRevision, &currentStepID, &journal, &payload, &digest, &retained)
		if errors.Is(err, store.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		if registry != c.registryDigest && registry != c.legacyDigest {
			if err := c.matchOlderRegistry(registry); err != nil {
				return err
			}
		}
		if h.preImageTools || h.preViews {
			h.preDiscovery = true
		}
		if registry == c.legacyDigest && registry != c.registryDigest {
			// Saved before run_in_background: the run keeps the tool
			// definitions its model steps were built with.
			c.registryDigest = registry
			h.legacyToolSchemas = true
		}
		if runtime != checkpointRuntime || (serializer != checkpointSerializer && serializer != batchSerializer) || registry != c.registryDigest || skill != c.skillDigest {
			return errCheckpointVersion
		}
		if !now.Before(retained) || savedEpoch > h.held.Epoch || len(payload) == 0 || len(payload) > checkpointMaxBytes || digestBytes(payload) != digest {
			return errCheckpointJournal
		}
		var saved []checkpointStep
		if err = json.Unmarshal(journal, &saved); err != nil {
			return errCheckpointJournal
		}
		current, err := c.journal(ctx, tx)
		if err != nil {
			return err
		}
		if !compatibleJournal(saved, current) {
			return errCheckpointJournal
		}
		var parent *checkpointStep
		for i := range saved {
			if saved[i].ID == currentStepID {
				parent = &saved[i]
			}
		}
		if parent == nil || parent.Kind != "model" || parent.State != "succeeded" {
			return errCheckpointJournal
		}
		// Every saved tool result must still have its complete context bytes. These
		// are controlled B2 outputs; arbitrary opaque payload strings are not roots.
		for _, step := range current {
			if step.Kind != "tool" || step.State == "prepared" || step.OutputHash == "" {
				continue
			}
			var itemPayload []byte
			var itemDigest string
			err = tx.QueryRow(ctx, "creative_agent_context_items", "payload,digest", "run_id=$2 AND source_step_id_snapshot=$3 AND retained_until>clock_timestamp()", key, step.ID).Scan(&itemPayload, &itemDigest)
			if errors.Is(err, store.ErrNoRows) {
				return errCheckpointJournal
			}
			if err != nil {
				return err
			}
			if digestBytes(itemPayload) != itemDigest {
				return errCheckpointJournal
			}
		}
		if serializer == batchSerializer {
			if err := c.restoreBatch(payload, currentStepID); err != nil {
				return err
			}
		}
		c.later = map[string]checkpointStep{}
		previous := parent.ID
		for _, step := range current {
			if step.Ordinal > parent.Ordinal && step.Kind == "model" {
				c.later[previous] = step
				previous = step.ID
			}
		}
		binding = turnBindingKey(key, parent.Ordinal)
		found = true
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	if found {
		c.revision = loadedRevision
		h.current.set(currentStepID, binding)
	}
	return append([]byte(nil), payload...), found, nil
}

func (c *runCheckpoint) Set(ctx context.Context, key string, payload []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	h := c.runtime
	if key != h.held.RunID {
		return ErrNotFound
	}
	if len(payload) == 0 || len(payload) > checkpointMaxBytes {
		return &stagedError{stage: "checkpoint_save", cause: fmt.Errorf("%w: checkpoint %d bytes, cap %d", ErrLimit, len(payload), checkpointMaxBytes)}
	}
	modelStep, _ := h.current.get()
	if modelStep == "" {
		return &stagedError{stage: "checkpoint_save", cause: errCheckpointJournal}
	}
	nextRevision := c.revision + 1
	payloadDigest := digestBytes(payload)
	err := store.RetryConfirmedRollback(ctx, checkpointSaveAttempts, func() error {
		return h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := h.service.admitDispatchInTx(ctx, tx, h.held, h.revisions); err != nil {
				return err
			}
			return c.persistInTx(ctx, tx, modelStep, nextRevision, checkpointSerializer, payload, payloadDigest)
		})
	})
	if err != nil && errors.Is(err, store.ErrCommitOutcomeUnknown) {
		if c.verifyCommitted(ctx, key, h.held.Epoch, nextRevision, modelStep, payloadDigest) {
			err = nil
		}
	}
	if err == nil {
		c.revision = nextRevision
		return nil
	}
	return &stagedError{stage: "checkpoint_save", cause: err}
}

func (c *runCheckpoint) verifyCommitted(ctx context.Context, runID string, epoch, revision int64, modelStep, payloadDigest string) bool {
	verified := false
	err := c.runtime.scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		var gotEpoch, gotRevision int64
		var gotModelStep, gotDigest string
		if err := tx.QueryRow(ctx, "creative_agent_checkpoints", "execution_epoch,revision,model_step_id,payload_digest", "run_id=$2", runID).
			Scan(&gotEpoch, &gotRevision, &gotModelStep, &gotDigest); err != nil {
			return err
		}
		verified = gotEpoch == epoch && gotRevision == revision && gotModelStep == modelStep && gotDigest == payloadDigest
		return nil
	})
	return err == nil && verified
}

func (c *runCheckpoint) Delete(ctx context.Context, key string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	h := c.runtime
	if key != h.held.RunID {
		return ErrNotFound
	}
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := h.service.admitDispatchInTx(ctx, tx, h.held, h.revisions); err != nil {
			return err
		}
		var id string
		var revision int64
		err := tx.QueryRowForUpdate(ctx, "creative_agent_checkpoints", "id,revision", "run_id=$2", key).Scan(&id, &revision)
		if errors.Is(err, store.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if revision != c.revision {
			return errCheckpointConflict
		}
		if _, err = tx.Delete(ctx, "creative_checkpoint_content_refs", "checkpoint_id=$2", id); err != nil {
			return err
		}
		_, err = tx.Delete(ctx, "creative_agent_checkpoints", "id=$2", id)
		return err
	})
	if err == nil {
		c.revision = 0
	}
	return err
}

// persistInTx shares the lease, journal, retention and CAS rules for both
// ADK interrupts and synchronous boundaries. The caller holds the run lock.
func (c *runCheckpoint) persistInTx(ctx context.Context, tx store.TxAccountScope, modelStep string, nextRevision int64, serializer string, payload []byte, payloadDigest string) error {
	h := c.runtime
	key := h.held.RunID
	steps, err := c.journal(ctx, tx)
	if err != nil {
		return err
	}
	hasParent := false
	for _, step := range steps {
		if step.ID == modelStep && step.Kind == "model" && step.State == "succeeded" {
			hasParent = true
		}
	}
	if !hasParent {
		return errCheckpointJournal
	}
	journal, err := json.Marshal(steps)
	if err != nil {
		return err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return err
	}
	retained := now.Add(contextRetention)
	if retained.Before(h.held.Deadline) {
		retained = h.held.Deadline
	}
	var id string
	var revision int64
	err = tx.QueryRowForUpdate(ctx, "creative_agent_checkpoints", "id,revision", "run_id=$2", key).Scan(&id, &revision)
	switch {
	case errors.Is(err, store.ErrNoRows):
		if c.revision != 0 {
			return errCheckpointConflict
		}
		id, err = creativeops.NewResourceID("cccp")
		if err != nil {
			return err
		}
		err = tx.Insert(ctx, "creative_agent_checkpoints", []string{"id", "run_id", "runtime_version", "serializer_version", "registry_digest", "skill_catalog_digest", "execution_epoch", "revision", "model_step_id", "journal", "payload", "payload_digest", "created_at", "updated_at", "retained_until"}, id, key, checkpointRuntime, serializer, c.registryDigest, c.skillDigest, h.held.Epoch, nextRevision, modelStep, journal, payload, payloadDigest, now, now, retained)
	case err != nil:
		return err
	default:
		if revision != c.revision {
			return errCheckpointConflict
		}
		_, err = tx.Update(ctx, "creative_agent_checkpoints", "execution_epoch=$3,revision=$4,model_step_id=$5,journal=$6,payload=$7,payload_digest=$8,updated_at=$9,retained_until=$10,serializer_version=$11,registry_digest=$12", "id=$2", id, h.held.Epoch, nextRevision, modelStep, journal, payload, payloadDigest, now, retained, serializer, c.registryDigest)
	}
	if err != nil {
		return err
	}
	if _, err = tx.Delete(ctx, "creative_checkpoint_content_refs", "checkpoint_id=$2", id); err != nil {
		return err
	}
	for _, revision := range h.revisions {
		if err = tx.Insert(ctx, "creative_checkpoint_content_refs", []string{"checkpoint_id", "content_revision_id"}, id, revision); err != nil {
			return err
		}
	}
	return nil
}

// Only the last synchronous publication reaches this point with a complete
// batch. Parked tools keep ADK's own continuation and original interrupt state.
// No model input is regenerated from today's tool list or from the canvas.
func (c *runCheckpoint) sealBatch(ctx context.Context, tx store.TxAccountScope, parent string) (bool, error) {
	if c == nil || len(c.outgoing) == 0 {
		return false, nil
	}
	h := c.runtime
	calls := c.outgoing[len(c.outgoing)-1].ToolCalls
	if len(calls) > 1 {
		pending, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND parent_model_step_id=$3 AND state='prepared'", h.held.RunID, parent)
		if err != nil || pending {
			return false, err
		}
	}
	rows, err := tx.QueryPage(ctx, "creative_agent_steps", "tool_call_index,tool_key,state,output", "run_id=$2 AND parent_model_step_id=$3 AND retry_of_step_id IS NULL", []store.OrderBy{{Column: "tool_call_index"}}, len(calls)+1, 0, h.held.RunID, parent)
	if err != nil {
		return false, err
	}
	messages := slices.Clone(c.outgoing)
	i := 0
	for rows.Next() {
		var index int
		var name, state string
		var raw []byte
		var out toolProjection
		if err = rows.Scan(&index, &name, &state, &raw); err != nil {
			rows.Close()
			return false, err
		}
		if index != i || i >= len(calls) || calls[i].Function.Name != name || calls[i].ID != runtimeCallID(parent, i) || (state != "succeeded" && state != "failed") || json.Unmarshal(raw, &out) != nil || out.ItemID == "" {
			rows.Close()
			return false, errCheckpointJournal
		}
		messages = append(messages, schema.ToolMessage(out.Result, calls[i].ID))
		i++
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return false, err
	}
	if i != len(calls) {
		return false, errCheckpointJournal
	}
	payload, err := json.Marshal(messages)
	if err != nil {
		return false, err
	}
	if len(payload) > checkpointMaxBytes {
		return false, ErrLimit
	}
	err = c.persistInTx(ctx, tx, parent, c.revision+1, batchSerializer, payload, digestBytes(payload))
	return err == nil, err
}

func (c *runCheckpoint) restoreBatch(payload []byte, parent string) error {
	var messages []*schema.Message
	if json.Unmarshal(payload, &messages) != nil || len(messages) < 2 || slices.Contains(messages, nil) {
		return errCheckpointJournal
	}
	last := len(messages) - 1
	for last >= 0 && messages[last].Role == schema.Tool {
		last--
	}
	if last < 0 || messages[last].Role != schema.Assistant || len(messages[last].ToolCalls) == 0 || len(messages[last].ToolCalls) != len(messages)-last-1 {
		return errCheckpointJournal
	}
	for i, call := range messages[last].ToolCalls {
		if call.ID != runtimeCallID(parent, i) || messages[last+i+1].ToolCallID != call.ID {
			return errCheckpointJournal
		}
	}
	c.continuation = slices.DeleteFunc(messages, func(m *schema.Message) bool { return m.Role == schema.System })
	return nil
}

// Find the paid frame by predecessor before adding new input or binding
// images. No dispatch is admitted for this projection, even if a gateway
// record disappears between this lookup and the adapter's call.
func (h *runtimeHandler) replayRecorded(ctx context.Context, state *adk.ChatModelAgentState) (bool, error) {
	h.replay = nil
	if h.checkpoint == nil || h.current == nil {
		return false, nil
	}
	previous, _ := h.current.get()
	next, ok := h.checkpoint.later[previous]
	if !ok {
		return false, nil
	}
	binding := turnBindingKey(h.held.RunID, next.Ordinal)
	request, err := h.service.gateway.RequestForBinding(ctx, h.scope, callerService, binding)
	if errors.Is(err, llmgateway.ErrNotFound) && next.State == "prepared" {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if request.State == llmgateway.StateUnknown {
		return false, llmgateway.ErrUnknown
	}
	if request.State != llmgateway.StateSucceeded || request.GroupID != h.held.RunID {
		return false, errCheckpointJournal
	}
	var raw, composition []byte
	var input *int64
	if err := h.scope.QueryRow(ctx, "creative_agent_steps", "input,context_composition,input_tokens", "run_id=$2 AND id=$3", h.held.RunID, next.ID).Scan(&raw, &composition, &input); err != nil {
		return false, err
	}
	var saved llmgateway.ChatRequest
	var meta contextComposition
	if json.Unmarshal(raw, &saved) != nil || len(composition) > 0 && json.Unmarshal(composition, &meta) != nil {
		return false, errCheckpointJournal
	}
	if meta.ToolOrder != "" && meta.ToolOrder != toolOrderDigest(saved.Tools) {
		return false, errCheckpointJournal
	}
	order := make([]*schema.ToolInfo, 0, len(saved.Tools))
	for _, t := range saved.Tools {
		info, err := h.runtimeInfo(ctx, t.Name)
		if err != nil {
			return false, err
		}
		order = append(order, info)
	}
	// The gateway validates descriptors before looking up a consumed
	// result. A replay-only handle has no authority to reopen the image.
	// Fail closed even if a future adapter tries to read prior to Admit.
	for _, message := range saved.Messages {
		for _, block := range message.Blocks {
			if block.Image != nil {
				block.Image.Open = func(context.Context) (io.ReadCloser, error) { return nil, errCheckpointJournal }
			}
		}
	}
	// A consumed result bypasses Consume. Restore its measurements here,
	// before the next tool batch can publish a new framework checkpoint.
	h.window.remember(saved)
	h.restoreWindowUsage(input, meta.Continuity)
	if meta.Continuity != nil && meta.Continuity.Transition != "" {
		state.Messages = restoreWindowBoundary(state.Messages, saved.Messages)
	}
	state.ToolInfos = order
	h.replay = &saved
	h.setDelivery(nil)
	h.setNotices(nil)
	return true, nil
}

func toolOrderDigest(tools []llmgateway.ToolDefinition) string {
	var names []string
	for _, t := range tools {
		names = append(names, t.Name)
	}
	b, _ := json.Marshal(names)
	return digestBytes(b)
}

func (h *runtimeHandler) runtimeInfo(ctx context.Context, name string) (*schema.ToolInfo, error) {
	for _, d := range h.service.toolDefinitions() {
		if d.entry.Key == name && d.supported(h) {
			return d.bind(h).Info(ctx)
		}
	}
	return nil, errCheckpointVersion
}
