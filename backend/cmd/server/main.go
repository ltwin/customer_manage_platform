// Command server 是 CRM 单体后端入口。
// 启动序（design 2.2）：加载 env 配置 → migrate up → HTTP 监听。
package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"sync"
	"syscall"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/accountprofile"
	"github.com/samson/customer-manage-platform/backend/internal/avatarmedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimageedit"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene" // 注册场景文档类型，画布命令和助手工具都要用；客户端任务恢复运行
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/customer"
	"github.com/samson/customer-manage-platform/backend/internal/customer/avatarimage"
	"github.com/samson/customer-manage-platform/backend/internal/customer/avatarstore"
	"github.com/samson/customer-manage-platform/backend/internal/dashboard"
	"github.com/samson/customer-manage-platform/backend/internal/dataexport"
	"github.com/samson/customer-manage-platform/backend/internal/order"
	pkgcatalog "github.com/samson/customer-manage-platform/backend/internal/package"
	"github.com/samson/customer-manage-platform/backend/internal/planningmedia"
	"github.com/samson/customer-manage-platform/backend/internal/planshare"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/authmail"
	"github.com/samson/customer-manage-platform/backend/internal/platform/config"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	"github.com/samson/customer-manage-platform/backend/internal/platform/idempotency"
	"github.com/samson/customer-manage-platform/backend/internal/platform/immutablefs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/oauth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/planningcapability"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"
	"github.com/samson/customer-manage-platform/backend/internal/reminder"
	"github.com/samson/customer-manage-platform/backend/internal/reminder/digest"
	telegramapi "github.com/samson/customer-manage-platform/backend/internal/reminder/digest/telegram"
	"github.com/samson/customer-manage-platform/backend/internal/schedule"
	"github.com/samson/customer-manage-platform/backend/internal/settings"
	"github.com/samson/customer-manage-platform/backend/internal/shootplanning"
	planningbusiness "github.com/samson/customer-manage-platform/backend/internal/shootplanning/business"
	"github.com/samson/customer-manage-platform/backend/internal/shootplanning/ingestion"
)

const telegramAPIBaseURL = "https://api.telegram.org"

func main() {
	os.Exit(runMain())
}

func runMain() int {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, logger); err != nil {
		logStartupFailure(logger, err)
		return 1
	}
	return 0
}

type startupFailure struct {
	operation  string
	configKey  string
	errorClass string
	cause      error
}

func newStartupFailure(operation, configKey, errorClass string, cause error) error {
	return &startupFailure{
		operation:  operation,
		configKey:  configKey,
		errorClass: errorClass,
		cause:      cause,
	}
}

func (e *startupFailure) Error() string { return "application startup failed" }

func (e *startupFailure) Unwrap() error { return e.cause }

func logStartupFailure(logger *slog.Logger, err error) {
	failure := &startupFailure{
		operation:  "application-start",
		configKey:  "none",
		errorClass: "internal",
	}
	var classified *startupFailure
	if errors.As(err, &classified) {
		failure = classified
	}
	logger.Error(
		"startup failed",
		slog.String("operation", failure.operation),
		slog.String("config_key", failure.configKey),
		slog.String("error_class", failure.errorClass),
	)
}

func classifyConfigStartupFailure(err error) error {
	key := "CONFIGURATION"
	errorClass := "invalid_config"
	switch {
	case errors.Is(err, config.ErrDatabaseURLMissing):
		key = "DATABASE_URL"
	case errors.Is(err, config.ErrAuthTokenSecretMissing):
		key = "AUTH_TOKEN_SECRET"
	case errors.Is(err, config.ErrPublicBaseURLMissing), errors.Is(err, config.ErrPublicBaseURLInvalid):
		key = "PUBLIC_BASE_URL"
	case errors.Is(err, config.ErrAuthPublicRegistrationInvalid):
		key = "AUTH_PUBLIC_REGISTRATION_ENABLED"
	case errors.Is(err, config.ErrAuthMailDriverInvalid):
		key = "AUTH_MAIL_DRIVER"
	case errors.Is(err, config.ErrResendAPIKeyMissing):
		key = "RESEND_API_KEY"
	case errors.Is(err, config.ErrTrustedProxyCIDRsInvalid):
		key = "TRUSTED_PROXY_CIDRS"
	case errors.Is(err, config.ErrAvatarStorageDriverInvalid):
		key = "AVATAR_STORAGE_DRIVER"
	case errors.Is(err, config.ErrOSSRegionMissing):
		key = "OSS_REGION"
	case errors.Is(err, config.ErrOSSBucketMissing):
		key = "OSS_BUCKET"
	case errors.Is(err, config.ErrOSSUseCNameInvalid):
		key = "OSS_USE_CNAME"
	case errors.Is(err, config.ErrOSSCNameEndpointMissing):
		key = "OSS_ENDPOINT"
	case errors.Is(err, config.ErrAvatarLocalRootMissing),
		errors.Is(err, config.ErrAvatarLocalRootNotMount),
		errors.Is(err, config.ErrAvatarLocalRootUnavailable):
		key = "AVATAR_LOCAL_ROOT"
		if errors.Is(err, config.ErrAvatarLocalRootUnavailable) {
			errorClass = "filesystem"
		}
	case errors.Is(err, config.ErrAvatarLocalRequireMountInvalid):
		key = "AVATAR_LOCAL_REQUIRE_MOUNT"
	}
	return newStartupFailure("config-load", key, errorClass, err)
}

// checkSceneTextures 启动后按材质目录检查内置贴图是否已导入。缺失是部署问题：
// 记错误日志并列出条目，不阻止启动（编辑器按贴图加载失败处理），也不重试；
// 导入用 creativectl textures import。
func checkSceneTextures(ctx context.Context, textures *creativescene.BuiltinTextures, logger *slog.Logger) {
	missing, err := textures.Missing(ctx)
	if err != nil {
		logger.Error("built-in texture check failed", slog.String("error", err.Error()))
		return
	}
	if len(missing) == 0 {
		logger.Info("built-in textures ready")
		return
	}
	materials := map[string]bool{}
	for _, f := range missing {
		materials[f.Material] = true
	}
	logger.Error("built-in textures missing: run creativectl textures import",
		slog.Int("files", len(missing)), slog.Any("materials", slices.Sorted(maps.Keys(materials))))
}

// checkSceneModels 启动后按内置模型清单检查 GLB 是否已导入，处理同 checkSceneTextures；
// 导入用 creativectl models import --dir。
func checkSceneModels(ctx context.Context, models *creativescene.BuiltinModels, logger *slog.Logger) {
	missing, err := models.Missing(ctx)
	if err != nil {
		logger.Error("built-in model check failed", slog.String("error", err.Error()))
		return
	}
	if len(missing) == 0 {
		logger.Info("built-in models ready")
		return
	}
	names := make([]string, 0, len(missing))
	for _, f := range missing {
		names = append(names, f.Model)
	}
	logger.Error("built-in models missing: run creativectl models import",
		slog.Int("files", len(missing)), slog.Any("models", names))
}

// syncPlatformSkills 把镜像里带的内置 Skill 包同步进平台目录：内容没变的跳过，
// 变了的追加新版本并设为当前版本。失败只记日志不阻断启动——目录里已有的版本照常可用，
// 下次启动用同一个 operation id 重放。
func syncPlatformSkills(ctx context.Context, cfg config.Config, skills *creativeskill.Service, logger *slog.Logger) {
	if cfg.CreativeSkillPackagesDir == "" {
		logger.Info("platform skill sync skipped", slog.String("reason", "CREATIVE_SKILL_PACKAGES_DIR unset"))
		return
	}
	syncCtx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	synced, err := skills.SyncPlatform(syncCtx, os.DirFS(cfg.CreativeSkillPackagesDir))
	attrs := []any{
		slog.Any("published", synced.Published),
		slog.Int("unchanged", synced.Unchanged),
		slog.Int("failed", synced.Failed),
	}
	if err != nil {
		logger.Warn("platform skill sync incomplete", append(attrs, slog.String("error", err.Error()))...)
		return
	}
	logger.Info("platform skills synced", attrs...)
}

// composeObjectStores 按 AVATAR_STORAGE_DRIVER 装配对象存储：local 双根目录，
// 或共享 OSS bucket（头像 avatars/ 与策划素材 planning/ 键前缀天然分区）。
func composeObjectStores(ctx context.Context, cfg config.Config) (immutablefs.ObjectStore, avatarmedia.ObjectStore, error) {
	switch cfg.AvatarStorageDriver {
	case config.StorageDriverOSS:
		objects, err := immutablefs.NewOSS(immutablefs.OSSConfig{
			Region:   cfg.OSSRegion,
			Endpoint: cfg.OSSEndpoint,
			Bucket:   cfg.OSSBucket,
			UseCName: cfg.OSSUseCName,
		})
		if err != nil {
			return nil, nil, newStartupFailure("object-store-init", "OSS_BUCKET", "object-storage", err)
		}
		if err := objects.Probe(ctx); err != nil {
			return nil, nil, newStartupFailure("object-store-probe", "OSS_BUCKET", "object-storage", err)
		}
		avatarObjects, err := avatarmedia.NewOSSStore(objects)
		if err != nil {
			return nil, nil, newStartupFailure("avatar-store-init", "OSS_BUCKET", "object-storage", err)
		}
		return objects, avatarObjects, nil
	case config.StorageDriverLocal:
		planningMediaObjects, err := immutablefs.NewLocal(cfg.PlanningMediaLocalRoot)
		if err != nil {
			return nil, nil, newStartupFailure("planning-media-store-init", "PLANNING_MEDIA_LOCAL_ROOT", "filesystem", err)
		}
		avatarObjects, err := avatarstore.NewLocal(cfg.AvatarLocalRoot)
		if err != nil {
			return nil, nil, newStartupFailure("avatar-store-init", "AVATAR_LOCAL_ROOT", "filesystem", err)
		}
		return planningMediaObjects, avatarObjects, nil
	default:
		return nil, nil, newStartupFailure(
			"object-store-init", "AVATAR_STORAGE_DRIVER", "invalid_config", config.ErrAvatarStorageDriverInvalid,
		)
	}
}

func run(ctx context.Context, logger *slog.Logger) error {
	cfg, err := config.Load()
	if err != nil {
		return classifyConfigStartupFailure(err)
	}

	if err := store.MigrateUp(cfg.DatabaseURL); err != nil {
		return newStartupFailure("database-migrate", "DATABASE_URL", "database", err)
	}

	s, err := store.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return newStartupFailure("database-open", "DATABASE_URL", "database", err)
	}
	defer s.Close()
	idempotencyExecutor := idempotency.NewExecutor()
	planningMediaObjects, avatarObjects, err := composeObjectStores(ctx, cfg)
	if err != nil {
		return err
	}
	creativeMedia, err := creativemedia.Compose(cfg, deriveCreativeMediaTicketKey(cfg.AuthTokenSecret), logger)
	if err != nil {
		return newStartupFailure("creative-media-init", "CREATIVE_MEDIA_LOCAL_ROOT", "object-storage", err)
	}
	sceneTextures, err := creativescene.ComposeBuiltinTextures(cfg)
	if err != nil {
		return newStartupFailure("scene-textures-init", "SCENE_TEXTURE_LOCAL_ROOT", "object-storage", err)
	}
	go checkSceneTextures(ctx, sceneTextures, logger)
	sceneHDRIs, err := creativescene.ComposeBuiltinHDRIs(cfg)
	if err != nil {
		return newStartupFailure("scene-hdris-init", "SCENE_HDRI_LOCAL_ROOT", "object-storage", err)
	}
	go func() {
		missing, err := sceneHDRIs.Missing(ctx)
		if err != nil {
			logger.Error("built-in HDRI check failed", slog.String("error", err.Error()))
		} else if len(missing) > 0 {
			logger.Error("built-in HDRIs missing: run creativectl hdris import", slog.Int("files", len(missing)))
		}
	}()
	sceneModels, err := creativescene.ComposeBuiltinModels(cfg)
	if err != nil {
		return newStartupFailure("scene-models-init", "SCENE_MODEL_LOCAL_ROOT", "object-storage", err)
	}
	go checkSceneModels(ctx, sceneModels, logger)
	imageEditEnabled, err := creativeimageedit.EnabledFromValues(os.Getenv("CREATIVE_IMAGE_EDIT"), os.Getenv("CREATIVE_MEDIA_GC_MODE"))
	if err != nil {
		return newStartupFailure("creative-image-edit-init", "CREATIVE_IMAGE_EDIT", "configuration", err)
	}
	var imageEdit *creativeimageedit.Service
	if imageEditEnabled {
		imageEdit = creativeimageedit.NewService(creativeMedia, nil, "")
	}
	// One catalog for the whole process, resolved from the same configuration the
	// gateway itself reads. Milestone B passes these options, Catalog already
	// set, straight to llmgateway.Build, so the vendors a photographer authorises
	// are exactly the ones the dispatcher can reach.
	gatewayOptions, err := llmgateway.OptionsFromEnv()
	if err != nil {
		return newStartupFailure("creative-agent-init", "CREATIVE_LLM_CATALOG", "model-catalog", err)
	}
	gatewayOptions.Catalog, err = llmgateway.OpenCatalog(gatewayOptions.CatalogPath, gatewayOptions.Credential)
	if err != nil {
		return newStartupFailure("creative-agent-init", "CREATIVE_LLM_CATALOG", "model-catalog", err)
	}
	gatewayOptions.Logger = logger
	creativeGateway, err := llmgateway.Build(gatewayOptions)
	if err != nil {
		return newStartupFailure("creative-agent-init", "CREATIVE_LLM_CATALOG", "model-catalog", err)
	}
	// Skills come from the database and the object store, not from this binary.
	// A deployment with no platform skills yet starts fine and reports an empty
	// skill catalog; ordinary conversation does not depend on it.
	creativeSkills, err := creativeskill.Compose(cfg, s)
	if err != nil {
		return newStartupFailure("creative-skill-init", "CREATIVE_SKILL_LOCAL_ROOT", "object-storage", err)
	}
	syncPlatformSkills(ctx, cfg, creativeSkills, logger)
	creativeAgent, err := creativeagent.NewService(creativeGateway, gatewayOptions.Catalog, creativeSkills)
	if err != nil {
		return newStartupFailure("creative-agent-init", "skill-directory", "model-catalog", err)
	}
	creativeAgent.SetBackgroundTasksDisabled(os.Getenv("CREATIVE_AGENT_BACKGROUND_TASKS_DISABLED") == "1")
	creativeAgent.SetLogger(logger)
	creativeAgent.EnableImagePages()
	creativeAgent.SetImageReader(creativeMedia)
	// A completed scene job resumes the run that parked on it.
	creativescene.SetJobWaiter(creativeAgent.SceneJobWaiter())
	creativecanvas.SetExportFreshness(creativescene.Freshness{})
	creativecanvas.RegisterExportFreshness("layered_image", creativeimagedoc.Freshness{})
	// 缺凭证或保护密钥时生成关闭，目录为空；草稿与历史入口照常可用。
	generation, err := creativegeneration.Compose(creativeGateway, gatewayOptions.Catalog.Currency(), creativeMedia, gatewayOptions.Credential)
	if err != nil {
		return newStartupFailure("creative-generation-init", "CREATIVE_GENERATION_PROTECTION_KEY", "model-catalog", err)
	}
	if generation.Disabled != "" {
		logger.Info("creative generation configuration", slog.String("reason", generation.Disabled))
	}
	if generation.Service != nil {
		creativeAgent.SetGenerator(generation.Product)
	}
	if imageEdit != nil {
		creativeAgent.SetImageCompressor(imageEdit)
	}
	if err := wireCreativeWebCapabilities(creativeAgent, creativeMedia, os.Getenv, cfg.CreativeWebImageAllowFakeIP); err != nil {
		return err
	}
	creativeGeneration := generation.Product
	handlers := append(creativeMedia.Handlers(), creativeAgent.Handlers()...)
	if generation.Service != nil {
		handlers = append(handlers, generation.Service.Handlers()...)
	}
	if imageEdit != nil {
		handlers = append(handlers, imageEdit.Handlers()...)
	}
	// The API only enqueues; the creative-worker process executes the tasks.
	creativeJobs, err := s.NewJobRuntime(handlers, logger)
	if err != nil {
		return newStartupFailure("creative-jobs-init", "DATABASE_URL", "database", err)
	}
	// River owns its schema; it is created by `creative-worker -migrate`, not by
	// the business migrations above. Without it uploads answer 503 with the
	// reason instead of failing inside the enqueue transaction.
	if err := creativeJobs.Check(ctx); err != nil {
		logger.Warn("creative media uploads disabled until the queue schema exists",
			slog.String("status", "queue_not_migrated"),
			slog.String("fix", "run `go run ./cmd/creative-worker -migrate`, then start creative-worker"),
			slog.String("error", err.Error()))
	} else {
		creativeMedia.SetRuntime(creativeJobs)
		if imageEdit != nil {
			imageEdit.SetRuntime(creativeJobs)
		}
		creativeAgent.SetRuntime(creativeJobs)
		if generation.Service != nil {
			generation.Service.SetRuntime(creativeJobs)
		}
	}
	planningMediaApp := planningmedia.NewApplication(
		planningmedia.Repository{},
		idempotencyExecutor,
		planningMediaObjects,
		planningmedia.WithHolderAuthorizer(shootplanning.NewMediaHolderAuthorizer(shootplanning.NewPostgresRepository())),
	)
	ingestionRepo := ingestion.NewRepository()
	shootPlanningApp, err := composeShootPlanningApplicationWithIngestion(
		ctx,
		s.ArchiveCapabilityStartupReader(),
		idempotencyExecutor,
		planningMediaApp,
		ingestion.NewPlanReadyObservationAdapter(ingestionRepo),
	)
	if err != nil {
		return err
	}
	shootPlanningBusiness, err := planningbusiness.NewApplication(
		planningbusiness.NewRepository(),
		idempotencyExecutor,
		order.NewBusinessAdjustmentParticipant(),
		schedule.NewBusinessDurationParticipant(shootPlanningApp.CRM()),
	)
	if err != nil {
		return newStartupFailure("shoot-planning-business-wiring", "PLANNING_BUSINESS", "invalid_config", err)
	}
	planningIngestionApp := ingestion.NewApplication(ingestionRepo, idempotencyExecutor,
		ingestion.WithCoreApplication(shootPlanningApp), ingestion.WithPlanningMediaApplication(planningMediaApp))
	planShareApp := planshare.NewApplication(idempotencyExecutor)
	planShareResolver := planshare.NewResolver(
		planshare.StoreTokenLookup{Store: s},
		planshare.DefaultTrustedCapabilityFactory{},
	)
	planShareRunner := planshare.StoreShareTransactionRunner{Store: s, Media: planningMediaApp}
	planShareIPDigest := planshare.FailClosedIPDigestResolver{
		Key: derivePlanshareIPDigestKey(cfg.AuthTokenSecret),
	}
	planShareReadBudget := planshare.SecurityBudgetReadGate{
		Gate: store.SecurityAttemptBudgetGate{Store: s},
	}
	planShareMutationDigest := planshare.FailClosedMutationIPDigestResolver{
		Key: derivePlanshareIPDigestKey(cfg.AuthTokenSecret),
	}
	planShareMutationBudget := planshare.SecurityBudgetMutationGate{
		Gate: store.SecurityAttemptBudgetGate{Store: s},
	}

	avatarRepo := customer.NewPostgresAvatarRepository()
	avatarApp := customer.NewAvatarApplication(avatarRepo, avatarObjects)
	maintenance := customer.NewAvatarMaintenanceRunner(s, avatarRepo, avatarObjects, logger)
	profileRepo := accountprofile.NewPostgresRepository()
	profileSvc := accountprofile.NewService(profileRepo, avatarObjects)
	profileMaintenance := accountprofile.NewMaintenanceRunner(s, profileRepo, avatarObjects, logger)

	settingsSvc := settings.NewService(settings.NewPostgresRepository()).WithScopeFactory(func(accountID string) store.AccountScope {
		return s.ScopeFor(auth.AccountContext{AccountID: accountID})
	})
	var settingsErr error
	settingsSvc, settingsErr = settingsSvc.WithPlanningReminderTimezone(
		true,
		reminder.NewTimezoneChangePlanningParticipant(nil, nil),
	)
	if settingsErr != nil {
		return newStartupFailure("settings-timezone-wiring", "SETTINGS", "invalid_config", settingsErr)
	}
	assignmentFreshness := reminder.NewAssignmentReminderFreshness()
	reminderSvc := reminder.NewService(
		reminder.NewPostgresRepository(),
		reminder.NewSettingsAdapter(settingsSvc),
		logger,
	).WithFreshness(assignmentFreshness)
	reminderRunner := reminder.NewScanRunner(s, reminderSvc, settingsSvc, logger)
	assignmentReminderRunner := reminder.NewPlanningAssignmentRunner(s, logger)
	dashboardSvc := dashboard.NewService(dashboard.NewPostgresRepository(), settingsSvc)
	dataExportSvc := dataexport.NewService(dataexport.NewPostgresRepository(), dataexport.ClockFunc(time.Now))
	telegramBinding, telegramRunner, telegramErr := buildTelegramIntegration(
		cfg,
		s,
		settingsSvc,
		reminderSvc,
		assignmentFreshness,
		logger,
	)
	switch {
	case telegramErr != nil:
		logger.Warn(
			"telegram integration unavailable",
			slog.String("status", "invalid_config"),
			slog.String("config_key", "TELEGRAM_BOT_TOKEN/TELEGRAM_BOT_USERNAME"),
			slog.String("error_class", "invalid_config"),
		)
	case telegramRunner == nil:
		logger.Info("telegram integration disabled", slog.String("status", "disabled"))
	default:
		logger.Info("telegram integration enabled", slog.String("status", "active"))
	}

	tokenIssuer := auth.NewTokenIssuer(cfg.AuthTokenSecret).WithIdentity(cfg.AuthTokenIssuer, "photographer-crm-web")
	authOptions := []auth.ServiceOption{auth.WithPublicBaseURL(cfg.PublicBaseURL), auth.WithAttemptLimiter(s)}
	switch cfg.AuthMailDriver {
	case "sink":
		authOptions = append(authOptions, auth.WithAuthMailSender(authmail.NewSink(logger, time.Now)))
	case "resend":
		authOptions = append(authOptions, auth.WithAuthMailSender(
			authmail.NewResend(cfg.ResendAPIKey, cfg.AuthMailFrom, logger),
		))
	}
	authService := auth.NewService(s, tokenIssuer, authOptions...)
	authReplayRunner := newAuthReplaySweepRunner(authService, logger)
	// External agents (epic creative-mcp-server) stay unreachable until the
	// deployment opts in: no authorization server, no /mcp, no metadata.
	var externalAuth *oauth.Service
	if cfg.MCPEnabled {
		externalAuth, err = oauth.New(oauth.Config{BaseURL: cfg.PublicBaseURL, Secret: cfg.AuthTokenSecret, Store: s, Logger: logger})
		if err != nil {
			return err
		}
		logger.Info("external agent MCP endpoint enabled", slog.String("resource", externalAuth.Resource()))
	}
	router := httpapi.NewRouter(httpapi.RouterDeps{
		Logger:                    logger,
		DB:                        s,
		ScopeFactory:              s,
		Auth:                      authService,
		PublicBaseURL:             cfg.PublicBaseURL,
		PublicRegistrationEnabled: cfg.AuthPublicRegistrationEnabled,
		TrustedProxyCIDRs:         cfg.TrustedProxyPrefixes,
		Customer:                  customer.NewService(customer.NewPostgresRepository().WithPlanMergeParticipant(shootPlanningApp.CRM())),
		Orders: order.NewService(
			order.NewPostgresRepository().WithLifecycleParticipant(shootPlanningApp.CRM()),
		).WithDeliveryPolicyProvider(order.NewSettingsDeliveryPolicyAdapter(settingsSvc)),
		Packages:              pkgcatalog.NewService(pkgcatalog.NewPostgresRepository()),
		Idempotency:           idempotencyExecutor,
		AccountTimezone:       settingsSvc,
		Schedule:              schedule.NewService(schedule.NewPostgresRepository().WithProjectionSink(shootPlanningApp.CRM()), schedule.ClockFunc(time.Now)),
		Avatar:                avatarApp,
		AvatarProcessor:       avatarimage.NewProcessor(),
		AccountProfile:        profileSvc,
		Settings:              settingsSvc,
		Reminders:             reminderSvc,
		Dashboard:             dashboardSvc,
		DataExport:            dataExportSvc,
		TelegramBinding:       telegramBinding,
		ShootPlanning:         shootPlanningApp,
		ShootPlanningBusiness: shootPlanningBusiness,
		PlanShare:             planShareApp,
		AnonymousShare: httpapi.AnonymousShareDeps{
			App:            planShareApp,
			Resolver:       planShareResolver,
			Runner:         planShareRunner,
			PlanningMedia:  planningMediaApp,
			ReadBudget:     planShareReadBudget,
			IPDigest:       planShareIPDigest,
			MutationBudget: planShareMutationBudget,
			MutationDigest: planShareMutationDigest,
			PublicBaseURL:  cfg.PublicBaseURL,
		},
		PlanningMedia:      planningMediaApp,
		PlanningIngestion:  planningIngestionApp,
		CreativeMedia:      creativeMedia,
		SceneTextures:      sceneTextures,
		SceneHDRIs:         sceneHDRIs,
		SceneModels:        sceneModels,
		CreativeImageEdit:  imageEdit,
		CreativeAgent:      creativeAgent,
		CreativeGeneration: creativeGeneration,
		OAuth:              externalAuth,
	})

	logger.Info("HTTP 监听", slog.String("addr", cfg.HTTPAddr))
	// 公网直挂无反代（design D6），ReadHeaderTimeout 防 Slowloris 慢连接耗尽 fd。
	server := newHTTPServer(cfg.HTTPAddr, router)
	server.RegisterOnShutdown(s.StopRealtime)
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	runnerDone := make(chan struct{})
	runners := []backgroundRunner{maintenance, profileMaintenance, reminderRunner, assignmentReminderRunner, authReplayRunner}
	if telegramRunner != nil {
		runners = append(runners, telegramRunner)
	}
	go func() {
		// 所有后台任务共享同一 lifecycle，并在返回前全部响应 cancellation。
		var running sync.WaitGroup
		running.Add(len(runners))
		for _, runner := range runners {

			go func() {
				defer running.Done()
				runner.Run(runCtx)
			}()
		}
		running.Wait()
		close(runnerDone)
	}()
	serverResult := make(chan error, 1)
	go func() { serverResult <- server.ListenAndServe() }()
	lifecycle := serverLifecycle{
		timeout:      10 * time.Second,
		cancel:       cancel,
		shutdown:     server.Shutdown,
		serverResult: serverResult,
		runnerDone:   runnerDone,
	}
	if err := lifecycle.wait(ctx); err != nil {
		return newStartupFailure("http-serve", "HTTP_ADDR", "network", err)
	}
	return nil
}

func newHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
}

type archiveCapabilityStartupReader interface {
	Current(context.Context) (planningcapability.ArchiveCapabilityState, error)
}

func composeShootPlanningApplication(
	ctx context.Context,
	startupReader archiveCapabilityStartupReader,
	executor *idempotency.Executor,
	projectors ...shootplanning.ShotAccessRefProjector,
) (*shootplanning.Application, error) {
	if startupReader == nil {
		return nil, errors.New("shoot planning archive capability startup reader is required")
	}
	archiveCapability, err := startupReader.Current(ctx)
	if err != nil {
		return nil, fmt.Errorf("read shoot planning archive capability at startup: %w", err)
	}
	options, err := shootPlanningOptionsForCapability(archiveCapability.Capability)
	if err != nil {
		return nil, err
	}
	if len(projectors) > 0 && projectors[0] != nil {
		options = append(options, shootplanning.WithShotAccessRefProjector(projectors[0]))
	}
	application, err := shootplanning.NewApplication(shootplanning.NewPostgresRepository(), executor, options...)
	if err != nil {
		return nil, fmt.Errorf("compose shoot planning application: %w", err)
	}
	return application, nil
}

func composeShootPlanningApplicationWithIngestion(
	ctx context.Context,
	startupReader archiveCapabilityStartupReader,
	executor *idempotency.Executor,
	projector shootplanning.ShotAccessRefProjector,
	sink shootplanning.PlanReadyObservationSink,
) (*shootplanning.Application, error) {
	if startupReader == nil {
		return nil, errors.New("shoot planning archive capability startup reader is required")
	}
	archiveCapability, err := startupReader.Current(ctx)
	if err != nil {
		return nil, fmt.Errorf("read shoot planning archive capability at startup: %w", err)
	}
	options, err := shootPlanningOptionsForCapability(archiveCapability.Capability)
	if err != nil {
		return nil, err
	}
	options = append(options,
		shootplanning.WithIngestionRoutesEnabled(),
		shootplanning.WithPlanReadyObservationSink(sink),
	)
	if projector != nil {
		options = append(options, shootplanning.WithShotAccessRefProjector(projector))
	}
	application, err := shootplanning.NewApplication(shootplanning.NewPostgresRepository(), executor, options...)
	if err != nil {
		return nil, fmt.Errorf("compose shoot planning application with ingestion: %w", err)
	}
	return application, nil
}

func shootPlanningOptionsForCapability(
	capability planningcapability.ArchiveCapability,
) ([]shootplanning.ApplicationOption, error) {
	// CRM reminder + settings timezone are decoupled from archive capability:
	// ITEM-6 production always wires the real CRM adapter (never Disabled/Noop).
	crmReminder := shootplanning.WithCRMReminder(reminder.NewCRMReminderLifecycleAdapter(nil), true)
	switch capability {
	case planningcapability.ArchiveCapabilityCore:
		return []shootplanning.ApplicationOption{crmReminder}, nil
	case planningcapability.ArchiveCapabilityPlanningShare:
		return []shootplanning.ApplicationOption{
			shootplanning.WithArchiveImpactPolicy(shootplanning.PlanningShareArchiveImpactPolicyV1{}),
			shootplanning.WithReadinessRemovalGuard(planshare.ReadinessRemovalGuard{}),
			crmReminder,
		}, nil
	case planningcapability.ArchiveCapabilityReminder:
		return []shootplanning.ApplicationOption{
			shootplanning.WithArchiveImpactPolicy(shootplanning.PlanningShareReminderArchiveImpactPolicyV1{}),
			shootplanning.WithReadinessRemovalGuard(planshare.ReadinessRemovalGuard{}),
			shootplanning.WithArchiveReminderParticipant(reminder.NewPlanArchiveReminderAdapter()),
			crmReminder,
		}, nil
	default:
		return nil, fmt.Errorf("shoot planning archive capability requires unavailable server wiring: %s", capability)
	}
}

type backgroundRunner interface {
	Run(context.Context)
}

func buildTelegramIntegration(
	cfg config.Config,
	accounts *store.Store,
	settingsSvc *settings.Service,
	reminderSvc *reminder.Service,
	freshness *reminder.AssignmentReminderFreshness,
	logger *slog.Logger,
) (httpapi.TelegramBindingIssuer, *digest.TelegramRunner, error) {
	enabled, err := cfg.TelegramStatus()
	if err != nil || !enabled {
		return nil, nil, err
	}
	if freshness == nil {
		return nil, nil, errors.New("assignment reminder freshness required for telegram digest intent")
	}

	gate := digest.NewRecipientGate()
	integrationState := digest.NewIntegrationState(logger)
	bindingRepo := digest.NewPostgresBindingRepository()
	tokenResolver := digest.NewBindTokenResolver(accounts, bindingRepo)
	binding := digest.NewBindingService(bindingRepo, tokenResolver, gate, cfg.TelegramBotUsername)
	targets := digest.NewSettingsTargetProvider(settingsSvc)
	scan := digest.NewReminderScanEnsurer(reminderSvc)
	chatResolver := digest.NewChatAccountResolver(accounts, bindingRepo)
	updateHandler := digest.NewUpdateHandler(binding, chatResolver, scan, targets, bindingRepo)
	telegramClient := telegramapi.NewClient(cfg.TelegramBotToken, telegramAPIBaseURL, nil)
	poller := digest.NewPoller(telegramClient, updateHandler).WithIntegrationState(integrationState)

	snapshots := digest.NewPostgresSnapshotRepository()
	messages := digest.NewDigestMessageBuilder(snapshots, digest.NewRenderer())
	recipients := digest.NewSettingsRecipientResolver(settingsSvc)
	deliveryRepo := digest.NewPostgresDeliveryRepository()
	intent := digest.NewDigestIntentService(messages, freshness)
	sender := digest.NewDeliverySender(deliveryRepo, gate, recipients, messages, telegramClient).
		WithIntegrationState(integrationState).
		WithIntentService(intent)
	senderRunner := digest.NewDeliverySenderRunner(accounts, sender).WithIntegrationState(integrationState)
	daily := digest.NewDailyScheduler(accounts, targets, scan, digest.NewPostgresDailyRepository(), logger)

	guardedBinding := digest.NewGuardedBindingIssuer(binding, integrationState)
	return guardedBinding, digest.NewTelegramRunner(poller, daily, senderRunner, logger), nil
}

type serverLifecycle struct {
	timeout      time.Duration
	cancel       context.CancelFunc
	shutdown     func(context.Context) error
	serverResult <-chan error
	runnerDone   <-chan struct{}
}

func (l serverLifecycle) wait(ctx context.Context) error {
	select {
	case err := <-l.serverResult:
		l.cancel()
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), l.timeout)
		defer shutdownCancel()
		if waitErr := waitForRunner(shutdownCtx, l.runnerDone); waitErr != nil {
			return waitErr
		}
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		l.cancel()
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), l.timeout)
		defer shutdownCancel()
		shutdownErr := l.shutdown(shutdownCtx)
		if waitErr := waitForRunner(shutdownCtx, l.runnerDone); waitErr != nil {
			return waitErr
		}
		if shutdownErr != nil {
			return shutdownErr
		}
		return nil
	}
}

func waitForRunner(ctx context.Context, runnerDone <-chan struct{}) error {
	select {
	case <-runnerDone:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("background runner shutdown timeout: %w", ctx.Err())
	}
}

func deriveCreativeMediaTicketKey(rootSecret string) []byte {
	extract := hmac.New(sha256.New, make([]byte, sha256.Size))
	_, _ = extract.Write([]byte(rootSecret))
	prk := extract.Sum(nil)
	expand := hmac.New(sha256.New, prk)
	_, _ = expand.Write([]byte("creative-media/v1/ticket"))
	_, _ = expand.Write([]byte{1})
	return expand.Sum(nil)
}

func derivePlanshareIPDigestKey(rootSecret string) []byte {
	extract := hmac.New(sha256.New, make([]byte, sha256.Size))
	_, _ = extract.Write([]byte(rootSecret))
	prk := extract.Sum(nil)
	expand := hmac.New(sha256.New, prk)
	_, _ = expand.Write([]byte("planshare/v1/ip-digest"))
	_, _ = expand.Write([]byte{1})
	return expand.Sum(nil)
}

func wireCreativeWebCapabilities(agent *creativeagent.Service, media *creativemedia.Service, getenv func(string) string, allowFakeIP bool) error {
	webFetcher, err := webfetch.FromEnv(getenv)
	if err != nil {
		return newStartupFailure("creative-webpage-init", "FIRECRAWL_BASE_URL", "configuration", err)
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
		return newStartupFailure("creative-web-image-init", "CREATIVE_MEDIA_LOCAL_ROOT", "object-storage", err)
	}
	agent.SetWebImageImporter(webImageImporter)
	return nil
}
