// Package creativeagent owns the photographer's assistant: the conversations
// and durable messages they keep, the explicit record of what was authorised to
// leave the account, and the runs that answer them.
//
// The account's egress consent is the photographer's own act and is recorded
// here; the model deployment's capability is the gateway's and is checked at
// dispatch. Neither substitutes for the other, and a prompt can never open
// either one.
package creativeagent

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/realtime"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var (
	ErrNotFound = errors.New("creative agent record not found")
	// ErrRevisionConflict means another window moved the record first. The
	// caller's draft is still theirs; it was simply never saved.
	ErrRevisionConflict = errors.New("creative agent revision conflict")
	// ErrConsentRevoked is returned once an authorisation has been withdrawn.
	// Content already sent cannot be recalled, and we never pretend otherwise.
	ErrConsentRevoked = errors.New("creative egress consent revoked")
	ErrLimit          = errors.New("creative agent limit exceeded")
	// ErrConversationArchived refuses a write into an archived conversation.
	// Restoring it is the photographer's call, never a side effect of sending.
	ErrConversationArchived = errors.New("creative agent conversation archived")
)

// limitsVersion is frozen with every run. Raising any number below is a
// configuration change that must bump this string, because a run recovered
// tomorrow has to be judged by the limits it was created under.
//
// Adding a dimension bumps it too, even though no existing number moved. A run
// created under -1 was never judged against a segment count or a skill package
// bound; replaying it against -2's set would apply rules it never agreed to.
// What is frozen is the whole judgement, not the individual numbers.
const limitsVersion = "creative-agent-10"

// policyVersion identifies the egress disclosure a photographer agreed to.
// A new disclosure needs a new consent, never a silent rewrite of an old row.
// egress-2026-10-1 moved from "this vendor" to "the platform's contracted
// model providers": which company serves a model is the platform's routing
// decision, recorded per attempt, not something the photographer picks.
// egress-2026-11-1 moved the consent to the account, added the clause that
// the assistant may reply on its own after background work and bill for it,
// and made library search a separate choice. Tests stand in for a later
// notice by aging the stored consent, never by changing this.
const policyVersion = "egress-2026-11-1"

// consentRecipient fills the recipient column every consent row still has.
// The disclosure names the platform's providers as a group (privacy notice).
const consentRecipient = "platform"

// Limits are the deployment's development baseline, not measured capacity.
// Byte counts are UTF-8 bytes; a rune budget would let one emoji cost as much
// as a paragraph on the wire.
type Limits struct {
	Version string `json:"version"`
	// InputTextBytes caps the bytes of everything sent to the model in one
	// request: the creator's text, frozen inputs, history, skill instructions
	// and tool definitions together. A request's own ceiling is derived from
	// its model's window (requestByteCeiling); this only caps that derivation,
	// because the gateway prices the first hold at one token per byte.
	InputTextBytes   int `json:"input_text_bytes"`
	MessageBodyBytes int `json:"message_body_bytes"`
	// InstructionSegments bounds one submission's ordered pieces. It is the
	// same number as the message body's block count because one is projected
	// from the other: a submission that parses must be able to render.
	InstructionSegments int `json:"instruction_segments"`
	// SkillRefsPerInstruction is 1 in this phase. Two skills in one request is
	// refused rather than concatenated — stitching two sets of instructions
	// together produces a third that neither author wrote.
	SkillRefsPerInstruction int `json:"skill_refs_per_instruction"`
	ActivatedSkillsPerRun   int `json:"activated_skills_per_run"`
	// SkillResourceFiles and SkillPackageBytes are the skill store's own bounds,
	// published here because a run is judged by the limits it was created under.
	SkillResourceFiles int `json:"skill_resource_files"`
	SkillPackageBytes  int `json:"skill_package_bytes"`
	// HistoryMessages bounds how many rows one run scans back to the latest
	// compaction checkpoint. The real cap is the model's window; this only
	// stops a runaway scan, since a thousand one-word turns would fit the
	// window and still be a thousand rows.
	HistoryMessages int `json:"history_messages"`
	// AutoCompactPercent is how full the input window may get before the next
	// run first compacts the conversation. Zero, as in runs created before
	// compaction existed, means never.
	AutoCompactPercent int `json:"auto_compact_percent"`
	// BytesPerWindowToken turns a model's token window into the byte ceiling
	// the gateway is held against. One token is three to four bytes of text,
	// so four keeps the byte line behind the token line for ordinary writing.
	BytesPerWindowToken int `json:"bytes_per_window_token"`
	// CompactUserTokens is how much of the creator's own wording before a
	// checkpoint is carried verbatim, newest first (Codex keeps 20k).
	CompactUserTokens int `json:"compact_user_tokens"`
	// CompactRecentTurns is how many latest turns a checkpoint leaves out of
	// its summary, so "that one" still has something to point at.
	CompactRecentTurns int `json:"compact_recent_turns"`
	// CompactSummaryBytes bounds one checkpoint's summary.
	CompactSummaryBytes int `json:"compact_summary_bytes"`
	InputNodes          int `json:"input_nodes"`
	UpstreamDepth       int `json:"upstream_depth"`
	Attachments         int `json:"attachments"`
	ModelResultBytes    int `json:"model_result_bytes"`
	ToolArgumentBytes   int `json:"tool_argument_bytes"`
	ToolResultBytes     int `json:"tool_result_bytes"`
	// ToolCallsPerTurn bounds one model answer's parallel calls. It is a
	// storage page, not a policy: how many tools a run uses is the model's
	// call. creative-agent-6 dropped the total call and model turn counts; a
	// run is bounded by its duration and the account's budget.
	ToolCallsPerTurn       int   `json:"tool_calls_per_turn"`
	RunDurationSeconds     int   `json:"run_duration_seconds"`
	ImagePreviewBytes      int64 `json:"image_preview_bytes"`
	ImagePreviewCount      int   `json:"image_preview_count"`
	ImagePreviewTotalBytes int64 `json:"image_preview_total_bytes"`
}

// RunDuration is the bounded execution window of one run. Waiting and recovery
// never extend it.
func (l Limits) RunDuration() time.Duration {
	return time.Duration(l.RunDurationSeconds) * time.Second
}

// DefaultLimits reproduces the first-release baseline of the harness design.
func DefaultLimits() Limits {
	return Limits{
		Version:          limitsVersion,
		InputTextBytes:   1 << 20,
		MessageBodyBytes: 32 << 10,
		// Projected, never retyped. Two spellings of one bound is how a package
		// that imports cleanly starts failing at execution.
		InstructionSegments:     maxBlocks,
		SkillRefsPerInstruction: maxSkillRefs,
		ActivatedSkillsPerRun:   20,
		SkillResourceFiles:      creativeskill.MaxResourceCount,
		SkillPackageBytes:       creativeskill.MaxPackageBytes,
		HistoryMessages:         500,
		AutoCompactPercent:      80,
		BytesPerWindowToken:     4,
		CompactUserTokens:       20_000,
		CompactRecentTurns:      2,
		CompactSummaryBytes:     32 << 10,
		InputNodes:              50,
		UpstreamDepth:           2,
		Attachments:             10,
		ModelResultBytes:        256 << 10,
		ToolArgumentBytes:       64 << 10,
		ToolResultBytes:         64 << 10,
		ToolCallsPerTurn:        64,
		// A large task runs two hours and more; the budget, not the clock, is
		// what bounds its cost. Crash recovery follows the lease, not this.
		RunDurationSeconds:     6 * 60 * 60,
		ImagePreviewBytes:      20 << 20,
		ImagePreviewCount:      8,
		ImagePreviewTotalBytes: 20 << 20,
	}
}

// SkillDirectory is the slice of the skill store this assistant consumes. The
// write ports — import, activate, disable — are deliberately absent: publishing
// is a deployment act reached through the administrative command, and no HTTP
// handler should be one interface assertion away from it.
//
// Cross-account resolution of a platform skill happens behind this port, in the
// skill package, which is why nothing here takes an account other than the
// caller's own (§5).
type SkillDirectory interface {
	ReadResource(context.Context, store.AccountScope, string, string, string) ([]byte, error)
	ListAccessibleSkills(ctx context.Context, scope store.AccountScope, query, cursor string, limit int) (creativeskill.CatalogPage, error)
	ListAccessibleSkillsInSnapshot(ctx context.Context, tx store.ReadTxAccountScope, query, cursor string, limit int) (creativeskill.CatalogPage, error)
	ResolveVersion(ctx context.Context, scope store.AccountScope, skillID, versionID string) (creativeskill.Snapshot, error)
	ResolveVersionInSnapshot(ctx context.Context, tx store.ReadTxAccountScope, skillID, versionID string) (creativeskill.Snapshot, error)
	// RequireRunnableInTx re-checks the mutable half — may this version still
	// start work — inside the caller's own transaction, holding the version
	// control lock. It takes a transaction rather than a scope because that is
	// the whole point: an answer in a transaction of its own is already stale
	// by the time the dispatch intent commits.
	RequireRunnableInTx(ctx context.Context, tx store.TxAccountScope, skillID, versionID string) error
}

// Service is application composition. The model catalog, the gateway and the
// skill directory are deployment facts; none is ever selected by a request
// field.
//
// Skills no longer ship inside the binary. Until an administrator has run the
// import, the directory is simply empty and the catalog says so — which is a
// better answer than a copy compiled in months ago.
type ImageReader interface {
	AgentImage(context.Context, store.AccountScope, string, int64) (*llmgateway.ImageInput, error)
}

// WebImageImporter prepares, commits, and aborts public web images for
// import_web_images. Composition roots inject creativemedia.WebImageImporter;
// leaving it nil disables both search_images and import_web_images.
type WebImageImporter interface {
	PrepareWebImage(ctx context.Context, scope store.AccountScope, identity, imageURL, pageURL string, admitInTx creativemedia.WebImageAdmitFunc) (creativemedia.PreparedWebImage, error)
	CommitWebImageInTx(ctx context.Context, tx store.TxAccountScope, p creativemedia.PreparedWebImage, rights creativecontent.RightsDeclarationInput, retain func(creativecontent.Revision) error) (creativecontent.Revision, error)
	AbortPreparedWebImage(ctx context.Context, scope store.AccountScope, p creativemedia.PreparedWebImage) error
}

// The runtime must have a bound executor before offering a page-only tool.
func (s *Service) imageToolEnabled(key string) bool {
	switch key {
	case readImageDocTool, editImageDocTool:
		return true
	default:
		return s != nil && s.imagePages != nil && s.toolSources[key] != nil
	}
}

type Service struct {
	definitions []agentToolDefinition // immutable after construction
	imagePages  imagePageDispatch
	images      ImageReader
	// generator is nil until composition binds node generation.
	generator Generator
	// compressor is nil while image editing is switched off.
	compressor ImageCompressor
	// fetcher is nil while web page reading is switched off.
	fetcher WebFetcher
	social  socialsearch.Routes
	// webImporter is nil while web image importing is not wired.
	webImporter WebImageImporter
	gateway     *llmgateway.Service
	models      *llmgateway.Catalog
	skills      SkillDirectory
	limits      Limits
	// runtime is the queue this service enqueues into inside its own
	// transaction. A deployment whose queue schema is absent leaves it nil, and
	// creating a run then fails in the transaction rather than leaving a run
	// nobody will ever execute.
	runtime jobs.Runtime
	// notifier wakes a worker when the run it is executing changes, so a stop
	// reaches the model call without waiting for the lease renewal. Nil in a
	// process that does not execute runs.
	notifier realtime.Notifier
	logger   *slog.Logger
	// unavailableLogged remembers which skill versions were already reported
	// as unavailable, so the reason is logged once per process, not on every
	// catalog read. A pointer, because a run executes on a copy of the service
	// and every copy should share one record.
	unavailableLogged *sync.Map
	// toolSources finish agent tool tasks by tool key (tool_task_finisher.go).
	toolSources             map[string]toolTaskSource
	backgroundTasksDisabled bool
	// testBeforeCompactionDispatch is an optional test hook invoked in
	// compactInRun after the build transaction commits and before gateway
	// dispatch admission runs. Always nil in production.
	testBeforeCompactionDispatch func()
	// Isolated comparison only. Identical registry, prompts and consent.
	testFullToolSet  bool
	testFirstHandoff bool // isolated one-boundary experiment, never set in production
	testCanvasAlways bool // isolated comparison of opt-in canvas definitions
}

// NewService takes the gateway as well as its catalog. The two must be the same
// deployment's: a consent whitelist built from one directory and a dispatcher
// reading another could authorise a vendor this process never reaches.
func NewService(gateway *llmgateway.Service, models *llmgateway.Catalog, skills SkillDirectory) (*Service, error) {
	if gateway == nil || models == nil || skills == nil {
		return nil, errors.New("creative agent needs a gateway, a model catalog and a skill directory")
	}
	definitions := agentToolDefinitions()
	if err := validateToolDefinitions(definitions); err != nil {
		return nil, err
	}
	s := &Service{definitions: definitions, gateway: gateway, models: models, skills: skills, limits: DefaultLimits(), logger: slog.Default(), unavailableLogged: &sync.Map{},
		toolSources: map[string]toolTaskSource{"write_model": sceneTaskSource{}, "render_view": sceneTaskSource{}, "export_shots": sceneTaskSource{}, poseCharacterTool: sceneTaskSource{}}}
	s.toolSources[generateNodeTool] = generationTaskSource{s: s}
	s.toolSources[compressImageTool] = compressionTaskSource{s: s}
	return s, nil
}

// SetRuntime binds the queue used for same-transaction enqueue.
func (s *Service) SetRuntime(runtime jobs.Runtime) { s.runtime = runtime }

// SetBackgroundTasksDisabled is a rollout switch set before the service starts.
// Existing work keeps its finisher and control surface.
func (s *Service) SetBackgroundTasksDisabled(disabled bool) { s.backgroundTasksDisabled = disabled }

// SetNotifier binds the realtime notifications a worker listens on for stops.
func (s *Service) SetNotifier(notifier realtime.Notifier) { s.notifier = notifier }

// SetLogger receives the process logger. Failure detail goes here, never into a
// client-visible error code.
func (s *Service) SetLogger(logger *slog.Logger) {
	if logger != nil {
		s.logger = logger
	}
}

// Handlers registers the worker stages this service owns. One run advances
// through one task kind; the payload names the run and nothing else, so the
// worker re-reads every fact from the database.
func (s *Service) Handlers() []store.JobHandler {
	return []store.JobHandler{
		// The attempt budget covers a whole bounded run, which is allowed to
		// spend its full execution window inside one model turn.
		{Kind: jobRunKind, Work: s.workRun, Timeout: s.limits.RunDuration() + time.Minute},
		{Kind: jobTitleKind, Work: s.workTitle, Timeout: titleTimeout + time.Minute},
	}
}

// Limits reports the frozen baseline so callers record the same numbers a run
// will be judged by.
func (s *Service) Limits() Limits { return s.limits }

// SetImageReader binds the account-scoped media service at composition time.
func (s *Service) SetImageReader(reader ImageReader) { s.images = reader }

// SetWebImageImporter binds web image importing at composition time. Both
// cmd/server and cmd/creative-worker wire this identically so catalog
// availability and worker execution agree.
func (s *Service) SetWebImageImporter(importer WebImageImporter) { s.webImporter = importer }

// DeployedTools returns the tool catalog entries enabled for this process's
// wired dependencies (used by composition verification).
func (s *Service) DeployedTools() []ToolEntry { return s.registeredTools() }
