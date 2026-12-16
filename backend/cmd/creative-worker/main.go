// Command creative-worker owns the new queue process, separate from the API.
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	_ "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimageedit"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene" // 注册场景文档类型；客户端任务清扫
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/config"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"
)

func run() error {
	migrate := flag.Bool("migrate", false, "apply River-owned migrations in the creative_jobs schema")
	check := flag.Bool("check", false, "check queue schema without starting workers")
	flag.Parse()
	if os.Getenv("DATABASE_URL") == "" {
		return errors.New("DATABASE_URL is required")
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	db, err := store.Open(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close()
	if *migrate {
		return db.MigrateCreativeJobs(ctx)
	}
	if *check {
		runtime, err := db.NewJobRuntime(nil, slog.Default())
		if err != nil {
			return err
		}
		return runtime.Check(ctx)
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	media, err := creativemedia.Compose(cfg, deriveTicketKey(cfg.AuthTokenSecret), slog.Default())
	if err != nil {
		return err
	}
	gcMode, err := creativemedia.ParseGCMode(strings.TrimSpace(os.Getenv("CREATIVE_MEDIA_GC_MODE")))
	if err != nil {
		return err
	}
	imageEdit, err := composeImageEdit(ctx, media, gcMode)
	if err != nil {
		return err
	}
	// The worker is the process that actually executes a run, so it needs the
	// same gateway and skill directory the API composed — not a second, quietly
	// different one. Both read the deployment's own configuration.
	gatewayOptions, err := llmgateway.OptionsFromEnv()
	if err != nil {
		return err
	}
	if gatewayOptions.Catalog, err = llmgateway.OpenCatalog(gatewayOptions.CatalogPath, gatewayOptions.Credential); err != nil {
		return err
	}
	gatewayOptions.Logger = slog.Default()
	gateway, err := llmgateway.Build(gatewayOptions)
	if err != nil {
		return err
	}
	skills, err := creativeskill.Compose(cfg, db)
	if err != nil {
		return err
	}
	agent, err := creativeagent.NewService(gateway, gatewayOptions.Catalog, skills)
	if err != nil {
		return err
	}
	agent.SetBackgroundTasksDisabled(os.Getenv("CREATIVE_AGENT_BACKGROUND_TASKS_DISABLED") == "1")
	agent.SetLogger(slog.Default())
	// A stop reaches the model call through the run's notifications.
	agent.SetNotifier(db)
	agent.EnableImagePages()
	agent.SetImageReader(media)
	// Expired scene jobs settle the runs that parked on them.
	creativescene.SetJobWaiter(agent.SceneJobWaiter())
	generation, err := creativegeneration.Compose(gateway, gatewayOptions.Catalog.Currency(), media, gatewayOptions.Credential)
	if err != nil {
		return err
	}
	if generation.Disabled != "" {
		slog.Info("creative generation configuration", slog.String("reason", generation.Disabled))
	}
	if generation.Service != nil {
		agent.SetGenerator(generation.Product)
	}
	if imageEdit != nil {
		agent.SetImageCompressor(imageEdit)
	}
	if err := wireCreativeWebCapabilities(agent, media, os.Getenv, cfg.CreativeWebImageAllowFakeIP); err != nil {
		return err
	}
	trashExpiry := creativelibrary.NewTrashExpiry(nil)
	handlers := append(media.Handlers(), agent.Handlers()...)
	handlers = append(handlers, trashExpiry.Handler())
	if imageEdit != nil {
		handlers = append(handlers, imageEdit.Handlers()...)
	}
	if generation.Service != nil {
		handlers = append(handlers, generation.Service.Handlers()...)
	}
	runtime, err := db.NewJobRuntime(handlers, slog.Default())
	if err != nil {
		return err
	}
	media.SetRuntime(runtime)
	trashExpiry.SetRuntime(runtime)
	if imageEdit != nil {
		imageEdit.SetRuntime(runtime)
	}
	agent.SetRuntime(runtime)
	if generation.Service != nil {
		generation.Service.SetRuntime(runtime)
	}
	if err := runtime.Start(ctx); err != nil {
		return err
	}
	go sweepExpiredUploads(ctx, db, media)
	paletteDone := make(chan struct{})
	go func() { defer close(paletteDone); media.RunPaletteBackfill(ctx, db, slog.Default()) }()
	gcDone := make(chan struct{})
	go func() { defer close(gcDone); media.RunGC(ctx, db, gcMode, slog.Default()) }()
	trashDone := make(chan struct{})
	go func() { defer close(trashDone); trashExpiry.Run(ctx, db, slog.Default()) }()
	imageEditDone := make(chan struct{})
	go func() {
		defer close(imageEditDone)
		if imageEdit != nil {
			imageEdit.RunSweep(ctx, db, slog.Default())
		}
	}()
	// Recovery needs no provider credentials or catalog: it only reconciles
	// persisted dispatches through account-scoped transactions.
	agentDone := make(chan struct{})
	go func() { defer close(agentDone); sweepAgentRuns(ctx, db, agent) }()
	sceneJobsDone := make(chan struct{})
	go func() { defer close(sceneJobsDone); creativescene.RunSweep(ctx, db, slog.Default()) }()
	// Agent tool tasks: woken by NOTIFY from the source triggers, with a
	// fallback scan (agent-tool-background).
	toolTasksDone := make(chan struct{})
	go func() { defer close(toolTasksDone); agent.RunToolTaskFinisher(ctx, db) }()
	recoveryDone := make(chan struct{})
	go func() {
		defer close(recoveryDone)
		sweepLLMDispatches(ctx, db)
	}()
	generationDone := make(chan struct{})
	go func() {
		defer close(generationDone)
		if generation.Service != nil {
			generation.Service.RunRecovery(ctx, db, slog.Default())
		}
	}()
	<-ctx.Done()
	<-recoveryDone
	<-agentDone
	<-sceneJobsDone
	<-toolTasksDone
	<-generationDone
	<-trashDone
	<-imageEditDone
	<-gcDone
	<-paletteDone
	stopCtx, stop := context.WithTimeout(context.Background(), 30*time.Second)
	defer stop()
	return runtime.Stop(stopCtx)
}

// composeImageEdit returns nil when image editing is off. When on, the
// worker refuses to start without GC deletion (unapplied results would only
// accumulate) or without a codec that passes its self-check.
func composeImageEdit(ctx context.Context, media *creativemedia.Service, gcMode creativemedia.GCMode) (*creativeimageedit.Service, error) {
	on, err := creativeimageedit.Enabled(os.Getenv("CREATIVE_IMAGE_EDIT"), gcMode)
	if err != nil || !on {
		return nil, err
	}
	codecConfig := creativeimageedit.DefaultCodecConfig()
	edge, pixels, _ := media.ImageEditLimits()
	codecConfig.MaxEdge = min(codecConfig.MaxEdge, edge)
	codecConfig.MaxPixels = pixels
	codec, err := creativeimageedit.NewCodec(codecConfig)
	if err != nil {
		return nil, fmt.Errorf("creative image edit: %w", err)
	}
	if err := codec.SweepTemp(); err != nil {
		return nil, fmt.Errorf("creative image edit: %w", err)
	}
	version, err := codec.SelfCheck(ctx)
	if err != nil {
		return nil, fmt.Errorf("creative image edit self-check: %w", err)
	}
	slog.Info("creative image edit enabled", slog.String("vips", version), slog.String("policy", creativeimageedit.PolicyVersion))
	return creativeimageedit.NewService(media, codec, codecConfig.TempRoot), nil
}

// deriveTicketKey must match cmd/server so tickets issued by the API and
// part signatures produced here validate in both processes.
func deriveTicketKey(rootSecret string) []byte {
	extract := hmac.New(sha256.New, make([]byte, sha256.Size))
	_, _ = extract.Write([]byte(rootSecret))
	prk := extract.Sum(nil)
	expand := hmac.New(sha256.New, prk)
	_, _ = expand.Write([]byte("creative-media/v1/ticket"))
	_, _ = expand.Write([]byte{1})
	return expand.Sum(nil)
}

// sweepExpiredUploads marks overdue sessions per active account. Objects
// are never deleted here; media GC (RunGC) reclaims them.
func sweepExpiredUploads(ctx context.Context, db *store.Store, media *creativemedia.Service) {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := media.SweepAllAccounts(ctx, db, 200); err != nil {
				slog.Warn("creative media sweep", slog.String("error", err.Error()))
			}
		}
	}
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "creative worker: %v\n", err)
		os.Exit(1)
	}
}

// sweepLLMDispatches runs immediately on restart, then drains account pages.
func sweepLLMDispatches(ctx context.Context, db *store.Store) {
	gateway := llmgateway.NewRecoveryService()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	cursor := ""
	for {
		sweepCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		next, err := gateway.SweepExpiredDispatches(sweepCtx, db, cursor, 100)
		cancel()
		cursor = next
		if err != nil && ctx.Err() == nil {
			slog.Warn("llm dispatch recovery", slog.String("error", err.Error()))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func wireCreativeWebCapabilities(agent *creativeagent.Service, media *creativemedia.Service, getenv func(string) string, allowFakeIP bool) error {
	webFetcher, err := webfetch.FromEnv(getenv)
	if err != nil {
		return err
	}
	if webFetcher != nil {
		agent.SetWebFetcher(webFetcher)
	}
	var opener creativemedia.WebImageOpener
	if allowFakeIP {
		opener = creativemedia.NewWebImageFetcherWithOptions(creativemedia.WithAllowLocalDevFakeIP(true))
		slog.Warn("creative web image fetcher allowing local-dev Fake-IP 198.18.0.0/15 for domain DNS")
	}
	webImageImporter, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		return err
	}
	agent.SetWebImageImporter(webImageImporter)
	return nil
}

// Every tick processes a bounded account page. Persisted run facts survive a
// worker restart; browser polling is never responsible for advancing them.
func sweepAgentRuns(ctx context.Context, db *store.Store, agent *creativeagent.Service) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	cursor := ""
	for {
		sweepCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		next, err := agent.SweepAllAccounts(sweepCtx, db, cursor, 100)
		cancel()
		cursor = next
		if err != nil && ctx.Err() == nil {
			slog.Warn("creative agent recovery", slog.String("error", err.Error()))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
