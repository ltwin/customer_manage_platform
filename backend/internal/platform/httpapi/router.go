package httpapi

import (
	"context"
	"io/fs"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimageedit"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"

	"github.com/samson/customer-manage-platform/backend/internal/accountprofile"
	customerdomain "github.com/samson/customer-manage-platform/backend/internal/customer"
	dashboarddomain "github.com/samson/customer-manage-platform/backend/internal/dashboard"
	orderdomain "github.com/samson/customer-manage-platform/backend/internal/order"
	pkgcatalog "github.com/samson/customer-manage-platform/backend/internal/package"
	"github.com/samson/customer-manage-platform/backend/internal/planningmedia"
	"github.com/samson/customer-manage-platform/backend/internal/planshare"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/idempotency"
	"github.com/samson/customer-manage-platform/backend/internal/platform/oauth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/realtime"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webui"
	"github.com/samson/customer-manage-platform/backend/internal/reminder"
	scheduledomain "github.com/samson/customer-manage-platform/backend/internal/schedule"
	"github.com/samson/customer-manage-platform/backend/internal/settings"
	"github.com/samson/customer-manage-platform/backend/internal/shootplanning"
	"github.com/samson/customer-manage-platform/backend/internal/shootplanning/business"
	"github.com/samson/customer-manage-platform/backend/internal/shootplanning/ingestion"
)

// Pinger 是健康检查所需的最小数据库探测面（测试注入失败用）。
type Pinger interface {
	Ping(ctx context.Context) error
}

// ScopeFactory 是业务路由获取账号隔离数据库句柄的最小依赖。
type ScopeFactory interface {
	ScopeFor(auth.AccountContext) store.AccountScope
}

// RouterDeps 是路由骨架的全部依赖。
type RouterDeps struct {
	Logger                    *slog.Logger
	DB                        Pinger
	ScopeFactory              ScopeFactory
	Auth                      *auth.Service
	Customer                  *customerdomain.Service
	Orders                    *orderdomain.Service
	Packages                  *pkgcatalog.Service
	Idempotency               *idempotency.Executor
	AccountTimezone           AccountTimezoneProvider
	Schedule                  *scheduledomain.Service
	Avatar                    *customerdomain.AvatarApplication
	AvatarProcessor           AvatarProcessor
	AccountProfile            *accountprofile.Service
	Settings                  *settings.Service
	Reminders                 *reminder.Service
	Dashboard                 *dashboarddomain.Service
	DataExport                DataExportService
	TelegramBinding           TelegramBindingIssuer
	PublicBaseURL             string
	PublicRegistrationEnabled bool
	TrustedProxyCIDRs         []netip.Prefix
	Now                       func() time.Time
	ShootPlanning             *shootplanning.Application
	ShootPlanningBusiness     *business.Application
	PlanShare                 *planshare.Application
	AnonymousShare            AnonymousShareDeps
	PlanningMedia             *planningmedia.Application
	PlanningIngestion         *ingestion.Application
	CreativeImageEdit         *creativeimageedit.Service
	CreativeMedia             *creativemedia.Service
	// SceneTextures reads the built-in textures; nil answers 503.
	SceneTextures *creativescene.BuiltinTextures
	SceneHDRIs    *creativescene.BuiltinTextures
	// SceneModels reads the built-in models' files; nil answers 503.
	SceneModels        SceneModelFiles
	CreativeGeneration *creativegeneration.Product
	CreativeAgent      *creativeagent.Service
	// OAuth is the external agents' authorization server. Nil (MCP_ENABLED
	// off) mounts neither it nor /mcp.
	OAuth *oauth.Service
}

// NewRouter 组装 HTTP 编排骨架。中间件链固定顺序：
// recovery → 请求日志 → 封套渲染 → auth（healthz 与 login 豁免）。
func NewRouter(deps RouterDeps) *gin.Engine {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.RedirectTrailingSlash = false
	r.Use(
		recoveryMiddleware(deps.Logger),
		requestLogMiddleware(deps.Logger),
		errorEnvelopeMiddleware(deps.Logger),
	)

	// 运维端点：无鉴权、不进 OpenAPI、不套业务封套（design 2.1）
	r.GET("/healthz", healthzHandler(deps.DB))

	// API 路由：handlers 实现 codegen ServerInterface；login 豁免 auth，其余一律先过 auth
	timezone := deps.AccountTimezone
	if timezone == nil {
		timezone = defaultTimezoneProvider{}
	}
	now := deps.Now
	if now == nil {
		now = time.Now
	}
	h := &handlers{
		logger:              deps.Logger,
		auth:                deps.Auth,
		scopeFactory:        deps.ScopeFactory,
		customer:            deps.Customer,
		orders:              deps.Orders,
		packages:            deps.Packages,
		idempotency:         deps.Idempotency,
		timezone:            timezone,
		schedule:            deps.Schedule,
		avatar:              deps.Avatar,
		avatarProcessor:     deps.AvatarProcessor,
		accountProfile:      deps.AccountProfile,
		settings:            deps.Settings,
		reminders:           deps.Reminders,
		dashboard:           deps.Dashboard,
		dataExport:          deps.DataExport,
		telegramBinding:     deps.TelegramBinding,
		publicBaseURL:       deps.PublicBaseURL,
		registrationEnabled: deps.PublicRegistrationEnabled,
		trustedProxyCIDRs:   append([]netip.Prefix(nil), deps.TrustedProxyCIDRs...),
		now:                 now,
		anonymousShare:      deps.AnonymousShare,
		creativeMedia:       deps.CreativeMedia,
		sceneTextures:       deps.SceneTextures,
		sceneHDRIs:          deps.SceneHDRIs,
		sceneModels:         deps.SceneModels,
		creativeImageEdit:   deps.CreativeImageEdit,
		creativeGeneration:  deps.CreativeGeneration,
		creativeAgent:       deps.CreativeAgent,
		oauth:               deps.OAuth,
	}
	// The store's LISTEN hub is the wake-up bus; a factory without one (unit
	// fakes) simply serves no streams.
	if notifier, ok := deps.ScopeFactory.(realtime.Notifier); ok {
		h.realtime = realtime.NewServer(notifier, realtime.Options{})
	}
	h.creativeTools, h.creativeToolsError = creativecanvas.NewToolRuntime(nil, creativeops.WithObserver(func(ctx context.Context, event creativeops.ToolObservation) {
		if h.logger != nil {
			h.logger.DebugContext(ctx, "creative tool completed", "tool", event.Key, "version", event.Version, "entrypoint", event.Entrypoint, "duration", event.Duration, "outcome", event.Outcome)
		}
	}))
	if deps.PlanningMedia != nil {
		h.planningMedia = &planningMediaHandlers{app: deps.PlanningMedia, scopeFactory: deps.ScopeFactory}
	}
	api := r.Group("/api/v1")
	api.GET("/auth/capabilities", h.GetAuthCapabilities)
	api.POST("/auth/register", h.Register)
	api.POST("/auth/email/resend", h.ResendVerification)
	api.POST("/auth/email/verify", h.VerifyEmail)
	api.POST("/auth/login", h.Login)
	api.POST("/auth/refresh", h.Refresh)
	api.POST("/auth/logout", h.Logout)
	api.POST("/auth/password/forgot", h.ForgotPassword)
	api.POST("/auth/password/reset", h.ResetPassword)
	// Anonymous plan-share projection: same unauthenticated group as login.
	api.GET("/shared/plans/:token", func(c *gin.Context) {
		h.GetSharedPlan(c, c.Param("token"))
	})
	api.GET("/shared/plans/:token/assets/:ref/content", func(c *gin.Context) {
		h.GetSharedPlanAssetContent(c, c.Param("token"), c.Param("ref"), GetSharedPlanAssetContentParams{
			V: c.Query("v"),
		})
	})
	api.POST("/shared/plans/:token/feedback", func(c *gin.Context) {
		key := c.GetHeader("Idempotency-Key")
		h.CreateSharedPlanFeedback(c, c.Param("token"), CreateSharedPlanFeedbackParams{IdempotencyKey: key})
	})
	api.POST("/shared/plans/:token/shots/:shotRef/feedback", func(c *gin.Context) {
		key := c.GetHeader("Idempotency-Key")
		h.CreateSharedShotFeedback(c, c.Param("token"), c.Param("shotRef"), CreateSharedShotFeedbackParams{IdempotencyKey: key})
	})
	api.POST("/shared/plans/:token/assignments", func(c *gin.Context) {
		key := c.GetHeader("Idempotency-Key")
		h.ClaimSharedAssignment(c, c.Param("token"), ClaimSharedAssignmentParams{IdempotencyKey: key})
	})
	api.DELETE("/shared/plans/:token/assignments/:assignmentRef", func(c *gin.Context) {
		key := c.GetHeader("Idempotency-Key")
		h.SelfRevokeSharedAssignment(c, c.Param("token"), c.Param("assignmentRef"), SelfRevokeSharedAssignmentParams{IdempotencyKey: key})
	})
	// Ticket/signature-authorized byte routes live outside the bearer group.
	registerCreativeMediaBytes(api, h)
	protected := api.Group("", authMiddleware(deps.Auth))
	registerCreativeCanvas(protected, h)
	registerCreativeAgent(protected, h)
	registerAgentConnections(protected, h)
	if h.oauth != nil && deps.CreativeAgent != nil {
		registerOAuth(r, h)
		if err := registerMCP(r, h, deps.CreativeAgent, timezone); err != nil {
			deps.Logger.Error("mcp endpoint not mounted", "error", err.Error())
		}
	}
	protected.GET("/creative/capabilities", h.GetCreativeCapabilities)
	protected.GET("/creative/operations/:operation_id", func(c *gin.Context) {
		id, err := uuid.Parse(c.Param("operation_id"))
		if err != nil || !creativeops.ValidOperationID(c.Param("operation_id")) {
			abortError(c, 400, CodeValidationFailed, "操作标识不合法")
			return
		}
		h.GetCreativeOperation(c, id)
	})
	protected.GET("/me", h.GetMe)
	protected.POST("/auth/password/change", h.ChangePassword)
	protected.GET("/customers", h.listCustomersRoute)
	protected.POST("/customers", h.CreateCustomer)
	protected.GET("/customers/:id", h.getCustomerRoute)
	protected.PUT("/customers/:id/avatar", h.putCustomerAvatarRoute)
	protected.DELETE("/customers/:id/avatar", h.deleteCustomerAvatarRoute)
	protected.GET("/customers/:id/avatar/content", h.getCustomerAvatarContentRoute)
	// customer-profile-complete：档案五操作
	protected.PATCH("/customers/:id", func(c *gin.Context) { h.UpdateCustomer(c, c.Param("id")) })
	protected.POST("/customers/:id/identities", func(c *gin.Context) { h.AddCustomerIdentity(c, c.Param("id")) })
	protected.DELETE("/customers/:id/identities/:identity_id", func(c *gin.Context) {
		h.DeleteCustomerIdentity(c, c.Param("id"), c.Param("identity_id"))
	})
	protected.POST("/customers/:id/notes", func(c *gin.Context) { h.AddCustomerNote(c, c.Param("id")) })
	protected.POST("/customers/:id/merge", func(c *gin.Context) { h.MergeCustomer(c, c.Param("id")) })
	protected.GET("/orders", h.listOrdersRoute)
	protected.POST("/orders", h.createOrderRoute)
	protected.PATCH("/orders/:id", func(c *gin.Context) { h.UpdateOrder(c, c.Param("id")) })
	protected.DELETE("/orders/:id", func(c *gin.Context) { h.DeleteOrder(c, c.Param("id")) })
	protected.GET("/schedule/slots", h.listScheduleSlotsRoute)
	protected.POST("/schedule/slots", h.createScheduleSlotRoute)
	protected.GET("/schedule/slots/:id", func(c *gin.Context) { h.GetScheduleSlot(c, c.Param("id")) })
	protected.PATCH("/schedule/slots/:id", func(c *gin.Context) { h.UpdateScheduleSlot(c, c.Param("id")) })
	protected.DELETE("/schedule/slots/:id", func(c *gin.Context) { h.DeleteScheduleSlot(c, c.Param("id")) })
	protected.GET("/packages", h.listPackagesRoute)
	protected.POST("/packages", h.CreatePackage)
	protected.PATCH("/packages/:id", func(c *gin.Context) { h.UpdatePackage(c, c.Param("id")) })
	protected.DELETE("/packages/:id", func(c *gin.Context) { h.DeletePackage(c, c.Param("id")) })
	// reminder-engine：提醒五操作 + 设置读写 + plan assignment reminder read
	protected.GET("/reminders", h.listRemindersRoute)
	protected.POST("/reminders", h.CreateReminder)
	protected.POST("/reminders/:id/done", func(c *gin.Context) { h.MarkReminderDone(c, c.Param("id")) })
	protected.POST("/reminders/:id/dismiss", func(c *gin.Context) { h.DismissReminder(c, c.Param("id")) })
	protected.POST("/admin/reminders/scan", h.ScanReminders)
	protected.GET("/shoot-plans/:id/assignment-reminders", func(c *gin.Context) {
		h.GetShootPlanAssignmentReminders(c, c.Param("id"))
	})
	protected.GET("/settings", h.GetSettings)
	protected.PATCH("/settings", h.UpdateSettings)
	protected.POST("/settings/telegram/bind-token", h.CreateTelegramBindToken)
	// dashboard：登录后默认落地经营台聚合（D7 手工注册，不走全量 RegisterHandlers）
	protected.GET("/dashboard", h.GetDashboard)
	// dashboard v2：分层聚合读模型（dashboard-v2-redesign DEC-7 并存不迁移）
	protected.GET("/dashboard/v2", h.GetDashboardV2)
	// data-export：真实 read-model repository 完成后才暴露受保护附件路由。
	protected.GET("/export", h.ExportAll)
	// account-profile：账号资料与头像
	protected.GET("/account/profile", h.GetAccountProfile)
	protected.PATCH("/account/profile", h.patchAccountProfileRoute)
	protected.PUT("/account/profile/avatar", h.putAccountProfileAvatarRoute)
	protected.DELETE("/account/profile/avatar", h.deleteAccountProfileAvatarRoute)
	protected.GET("/account/profile/avatar/content", h.getAccountProfileAvatarContentRoute)
	if deps.ShootPlanning != nil {
		registerShootPlanningHandlers(protected, deps.ShootPlanning, deps.PlanShare, deps.ShootPlanningBusiness, deps.ScopeFactory)
	}
	if deps.PlanningMedia != nil {
		registerPlanningMediaHandlers(protected, deps.PlanningMedia, deps.ScopeFactory)
	}
	if deps.PlanningIngestion != nil {
		registerPlanningIngestionHandlers(protected, deps.PlanningIngestion, deps.ScopeFactory)
	}

	// 未注册 API 路径与方法不匹配一律 404 not_found（不开启 405 区分，§4.1 无此错误码）；
	// 非 API 路径恒由 go:embed 静态 + SPA fallback 承接（D7，不适用封套）
	serveStatic := staticHandler(webui.Dist(), deps.PublicBaseURL)
	r.NoRoute(func(c *gin.Context) {
		if isAPIPath(c.Request.URL.Path) {
			abortError(c, http.StatusNotFound, CodeNotFound, "资源不存在")
			return
		}
		if protocolPath(c.Request.URL.Path) {
			c.Status(http.StatusNotFound)
			return
		}
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
			c.Status(http.StatusNotFound)
			return
		}
		serveStatic(c)
	})

	return r
}

func isAPIPath(path string) bool {
	cleaned := path
	for strings.HasPrefix(cleaned, "//") {
		cleaned = strings.TrimPrefix(cleaned, "/")
	}
	return cleaned == "/api" || strings.HasPrefix(cleaned, "/api/")
}

// HTML CSP for the anonymous share SPA shell (not the anonymous JSON API CSP).
const sharedPlanHTMLCSP = "default-src 'self'; connect-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

// staticHandler 托管 go:embed 静态产物：命中文件直接服务，其余路径 SPA fallback 到 index.html；
// 产物未同步（仅 .gitkeep 的空 dist）时非 API 路径纯 404。scene-sandbox/ 前缀单独处理，见 serveSceneSandbox。
func staticHandler(dist fs.FS, publicBaseURL string) gin.HandlerFunc {
	httpFS := http.FS(dist)
	sandboxOrigin := siteOrigin(publicBaseURL)
	return func(c *gin.Context) {
		path := strings.TrimPrefix(c.Request.URL.Path, "/")
		if strings.HasPrefix(path, sceneSandboxPrefix) {
			serveSceneSandbox(c, dist, httpFS, path, sandboxOrigin)
			return
		}
		actionPath := strings.Trim(path, "/")
		if actionPath == "verify-email" || actionPath == "reset-password" {
			c.Header("Referrer-Policy", "no-referrer")
		}
		if strings.HasPrefix(actionPath, "shared/plans/") {
			c.Header("Referrer-Policy", "no-referrer")
			c.Header("Cache-Control", "private, no-store")
			c.Header("Content-Security-Policy", sharedPlanHTMLCSP)
		}
		if path != "" && path != "index.html" {
			if info, err := fs.Stat(dist, path); err == nil && !info.IsDir() {
				c.FileFromFS(path, httpFS)
				return
			}
		}
		index, err := fs.ReadFile(dist, "index.html")
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		c.Data(http.StatusOK, "text/html; charset=utf-8", index)
	}
}

// healthzHandler 探测数据库可达性：可达 200 ok，不可达 503 degraded。
func healthzHandler(db Pinger) gin.HandlerFunc {
	return func(c *gin.Context) {
		if err := db.Ping(c.Request.Context()); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"status": "degraded"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	}
}

const (
	sceneSandboxPrefix = "scene-sandbox/"
	sceneSandboxPage   = sceneSandboxPrefix + "sandbox.html"
	sceneSandboxCSP    = sceneSandboxPrefix + "csp.txt"
)

// serveSceneSandbox serves the geometry code sandbox (patterns: 客户端代码沙箱).
// The page always carries its CSP, with the site origin written out because
// WebKit does not match 'self' inside the opaque-origin iframe; without the
// template or a configured origin the page is not served at all. Nothing under
// the prefix falls back to the application shell.
func serveSceneSandbox(c *gin.Context, dist fs.FS, httpFS http.FileSystem, path, origin string) {
	if path == sceneSandboxPage {
		page, pageErr := fs.ReadFile(dist, sceneSandboxPage)
		template, cspErr := fs.ReadFile(dist, sceneSandboxCSP)
		if pageErr != nil || cspErr != nil || origin == "" {
			c.Status(http.StatusNotFound)
			return
		}
		c.Header("Content-Security-Policy", strings.TrimSpace(strings.ReplaceAll(string(template), "{origin}", origin)))
		c.Header("Cache-Control", "no-cache")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Data(http.StatusOK, "text/html; charset=utf-8", page)
		return
	}
	if info, err := fs.Stat(dist, path); err == nil && !info.IsDir() {
		c.FileFromFS(path, httpFS)
		return
	}
	c.Status(http.StatusNotFound)
}

// siteOrigin is scheme://host of the public base URL, or "" when it is not an
// absolute http(s) URL.
func siteOrigin(base string) string {
	u, err := url.Parse(strings.TrimSpace(base))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}
