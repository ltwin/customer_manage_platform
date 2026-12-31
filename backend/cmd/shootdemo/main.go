//go:build shootdemo

// Command shootdemo runs a single-user, loopback-only design lab. It has no
// production entry point. The launcher supplies a dedicated local database.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/config"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const defaultOrigin = "http://127.0.0.1:8788"
const email = "photographer@v8.example.com"

type mailbox struct{ token string }

func (m *mailbox) Send(_ context.Context, mail auth.AuthMail) (auth.MailReceipt, error) {
	u, err := url.Parse(mail.ActionURL)
	if err != nil {
		return auth.MailReceipt{}, err
	}
	values, err := url.ParseQuery(u.Fragment)
	if err != nil {
		return auth.MailReceipt{}, err
	}
	m.token = values.Get("token")
	return auth.MailReceipt{ProviderMessageID: "in-memory", AcceptedAt: time.Now()}, nil
}
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := serve(ctx)
	stop()
	if err != nil {
		slog.Error("local demo", "error", err)
		os.Exit(1)
	}
}

type demo struct {
	cfg                  config.Config
	version, origin, api string
	director             bool
	db                   *store.Store
	deps                 httpapi.RouterDeps
	gen                  creativegeneration.Composed
}

func (d *demo) selectVersion() error {
	switch os.Getenv("EXPO_DEMO") {
	case "v9":
		d.version, d.origin, d.api = "v9", "http://127.0.0.1:8789", "127.0.0.1:18789"
		return creativeagent.EnableExpo("var/v9/expo.json")
	case "v10":
		d.version, d.origin, d.api = "v10", "http://127.0.0.1:8790", "127.0.0.1:18790"
	case "v11":
		d.version, d.origin, d.api = "v11", "http://127.0.0.1:8791", "127.0.0.1:18791"
	case "v42":
		d.version, d.origin, d.api = "v42", "http://127.0.0.1:8822", "127.0.0.1:18822"
	case "v41":
		d.version, d.origin, d.api = "v41", "http://127.0.0.1:8821", "127.0.0.1:18821"
	case "v40":
		d.version, d.origin, d.api = "v40", "http://127.0.0.1:8820", "127.0.0.1:18820"
	case "v39":
		d.version, d.origin, d.api = "v39", "http://127.0.0.1:8819", "127.0.0.1:18819"
	case "v38":
		d.version, d.origin, d.api = "v38", "http://127.0.0.1:8818", "127.0.0.1:18818"
	case "v37":
		d.version, d.origin, d.api = "v37", "http://127.0.0.1:8817", "127.0.0.1:18817"
	case "v36":
		d.version, d.origin, d.api = "v36", "http://127.0.0.1:8816", "127.0.0.1:18816"
	case "v35":
		d.version, d.origin, d.api = "v35", "http://127.0.0.1:8815", "127.0.0.1:18815"
	case "v34":
		d.version, d.origin, d.api = "v34", "http://127.0.0.1:8814", "127.0.0.1:18814"
	case "v33":
		d.version, d.origin, d.api = "v33", "http://127.0.0.1:8813", "127.0.0.1:18813"
	case "v32":
		d.version, d.origin, d.api = "v32", "http://127.0.0.1:8812", "127.0.0.1:18812"
	case "v31":
		d.version, d.origin, d.api = "v31", "http://127.0.0.1:8811", "127.0.0.1:18811"
	case "v30":
		d.version, d.origin, d.api = "v30", "http://127.0.0.1:8810", "127.0.0.1:18810"
	case "v29":
		d.version, d.origin, d.api = "v29", "http://127.0.0.1:8809", "127.0.0.1:18809"
	case "v28":
		d.version, d.origin, d.api = "v28", "http://127.0.0.1:8808", "127.0.0.1:18808"
	case "v27":
		d.version, d.origin, d.api = "v27", "http://127.0.0.1:8807", "127.0.0.1:18807"
	case "v26":
		d.version, d.origin, d.api = "v26", "http://127.0.0.1:8806", "127.0.0.1:18806"
	case "v25":
		d.version, d.origin, d.api = "v25", "http://127.0.0.1:8805", "127.0.0.1:18805"
	case "v24":
		d.version, d.origin, d.api = "v24", "http://127.0.0.1:8804", "127.0.0.1:18804"
	case "v23":
		d.version, d.origin, d.api = "v23", "http://127.0.0.1:8803", "127.0.0.1:18803"
	case "v22":
		d.version, d.origin, d.api = "v22", "http://127.0.0.1:8802", "127.0.0.1:18802"
	case "v21":
		d.version, d.origin, d.api = "v21", "http://127.0.0.1:8801", "127.0.0.1:18801"
	case "v20":
		d.version, d.origin, d.api = "v20", "http://127.0.0.1:8800", "127.0.0.1:18800"
	case "v19":
		d.version, d.origin, d.api = "v19", "http://127.0.0.1:8799", "127.0.0.1:18799"
	case "v18":
		d.version, d.origin, d.api = "v18", "http://127.0.0.1:8798", "127.0.0.1:18798"
	case "v17":
		d.version, d.origin, d.api = "v17", "http://127.0.0.1:8797", "127.0.0.1:18797"
	case "v16":
		d.version, d.origin, d.api = "v16", "http://127.0.0.1:8796", "127.0.0.1:18796"
	case "v15":
		d.version, d.origin, d.api = "v15", "http://127.0.0.1:8795", "127.0.0.1:18795"
	case "v14":
		d.version, d.origin, d.api = "v14", "http://127.0.0.1:8794", "127.0.0.1:18794"
	case "v13":
		d.version, d.origin, d.api = "v13", "http://127.0.0.1:8793", "127.0.0.1:18793"
	case "v12":
		d.version, d.origin, d.api = "v12", "http://127.0.0.1:8792", "127.0.0.1:18792"
	default:
		d.version, d.origin, d.api = "v8", defaultOrigin, "127.0.0.1:18788"
		return nil
	}
	d.director = true
	switch d.version {
	case "v29", "v30", "v31", "v32", "v33", "v34", "v35", "v36", "v37", "v38", "v39", "v40", "v41", "v42":
		creativeagent.EnableInspiration(d.cfg.CreativeWebImageAllowFakeIP, d.version)
	case "v28":
		creativeagent.EnablePickerStudio(d.cfg.CreativeWebImageAllowFakeIP)
	case "v27":
		creativeagent.EnableSocialStudio(d.cfg.CreativeWebImageAllowFakeIP)
	case "v26":
		creativeagent.EnableReferenceStudio(d.cfg.CreativeWebImageAllowFakeIP)
	case "v25":
		creativeagent.EnableChildStudio(d.cfg.CreativeWebImageAllowFakeIP)
	case "v24":
		creativeagent.EnableReviewStudio(d.cfg.CreativeWebImageAllowFakeIP)
	case "v23":
		creativeagent.EnablePhotographer(d.cfg.CreativeWebImageAllowFakeIP)
	case "v22":
		creativeagent.EnableOutfitStudio(d.cfg.CreativeWebImageAllowFakeIP)
	case "v21":
		creativeagent.EnableResearchStudio(d.cfg.CreativeWebImageAllowFakeIP)
	case "v20":
		creativeagent.EnablePoseStudio()
	case "v19":
		creativeagent.EnableVisualStudio()
	case "v18", "v17", "v16":
		creativeagent.EnableGenerationStudio()
	case "v15":
		creativeagent.EnableStudio()
	case "v14":
		creativeagent.EnableShotSeries()
	default:
		creativeagent.EnableDirection(d.version == "v12" || d.version == "v13")
	}
	llmgateway.EnableShootDemoImages()
	return nil
}

func serve(ctx context.Context) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	d := &demo{cfg: cfg}
	if err = d.selectVersion(); err != nil {
		return err
	}
	version, origin := d.version, d.origin
	addr, err := url.Parse(cfg.DatabaseURL)
	if err != nil || addr.Hostname() != "127.0.0.1" || addr.Path != "/eurika_"+version || cfg.PublicBaseURL != origin || cfg.AvatarStorageDriver != "local" || len(os.Getenv("V8_PASSWORD")) < 20 {
		return errors.New("requires isolated demo launcher")
	}
	if err = store.MigrateUp(cfg.DatabaseURL); err != nil {
		return err
	}
	db, err := store.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	if err = db.MigrateCreativeJobs(ctx); err != nil {
		return err
	}

	d.db = db
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))
	d.deps = httpapi.RouterDeps{Logger: log, DB: db, ScopeFactory: db, PublicBaseURL: origin}
	if err = d.account(ctx); err != nil {
		return err
	}
	if err = d.assets(ctx); err != nil {
		return err
	}
	if err = d.agent(ctx); err != nil {
		return err
	}
	return d.run(ctx)
}

func (d *demo) account(ctx context.Context) error {
	db, cfg, origin := d.db, d.cfg, d.origin
	tokens := auth.NewTokenIssuer(cfg.AuthTokenSecret).WithIdentity(cfg.AuthTokenIssuer, "photographer-crm-web")
	n, err := db.AccountCount(ctx)
	if err != nil {
		return err
	}
	if n == 0 {
		m := &mailbox{}
		bootstrap := auth.NewService(db, tokens, auth.WithAttemptLimiter(db), auth.WithPublicBaseURL(origin), auth.WithAuthMailSender(m), auth.WithRegistrationAdmissionMode(auth.RegistrationBootstrapFirstAccount))
		meta := auth.ClientMeta{SourceIP: netip.MustParseAddr("127.0.0.1"), UserAgent: "local-shootdemo"}
		if _, err = bootstrap.Register(ctx, email, os.Getenv("V8_PASSWORD"), meta); err != nil {
			return err
		}
		if _, err = bootstrap.VerifyEmail(ctx, m.token, meta); err != nil {
			return err
		}
	} else if n != 1 {
		return errors.New("unexpected accounts in demo database")
	}

	d.deps.Auth = auth.NewService(db, tokens, auth.WithPublicBaseURL(origin), auth.WithAttemptLimiter(db))
	return nil
}

func (d *demo) assets(ctx context.Context) error {
	cfg := d.cfg
	media, err := creativemedia.Compose(cfg, []byte(os.Getenv("V8_TICKET_KEY")), d.deps.Logger)
	if err != nil {
		return err
	}
	d.deps.CreativeMedia = media
	// Only the platform's published built-in catalogs are read from the asset store.
	// All writable media, skill packages and demo content stay in the local sandbox.
	assets := cfg
	if os.Getenv("V8_USE_BUILTINS") == "1" {
		assets.AvatarStorageDriver = config.StorageDriverOSS
		assets.OSSUseCName = os.Getenv("OSS_USE_CNAME") == "true"
	}
	// When a locally converted catalog is present, use only the demo's
	// local stores for the bodies and their textures. Never import into OSS.
	_, localErr := os.Stat("var/v9/builtin/catalog.json")
	offline := localErr == nil
	bodyStore := assets
	if offline {
		bodyStore = cfg
	}
	models, err := creativescene.ComposeBuiltinModels(bodyStore)
	if err != nil {
		return err
	}
	textures, err := creativescene.ComposeBuiltinTextures(bodyStore)
	if err != nil {
		return err
	}
	if offline {
		result := models.Import(ctx, func(_ context.Context, f creativescene.BuiltinModelFile) ([]byte, error) {
			return os.ReadFile(filepath.Join("var/v9/builtin/models", f.Name))
		})
		if len(result.Failed) > 0 {
			return errors.New(result.Failed[0].Reason)
		}
		subset, err := textures.ForMaterials([]string{"ubc_female_body@1", "ubc_female_brows@1", "ubc_male_body@1", "ubc_male_brows@1", "ubc_eyes@1"})
		if err != nil {
			return err
		}
		textureResult := subset.Import(ctx, func(_ context.Context, f creativescene.BuiltinTextureFile) ([]byte, error) {
			return os.ReadFile(filepath.Join("var/v9/builtin/textures", f.Name))
		})
		if len(textureResult.Failed) > 0 {
			return errors.New(textureResult.Failed[0].Reason)
		}
	}
	if offline && (d.version == "v34" || d.version == "v35" || d.version == "v36" || d.version == "v37" || d.version == "v38" || d.version == "v39" || d.version == "v40" || d.version == "v41" || d.version == "v42") && assets.AvatarStorageDriver == config.StorageDriverOSS {
		textures, err = textureReader(cfg, assets)
		if err != nil {
			return err
		}
	}
	hdris, err := creativescene.ComposeBuiltinHDRIs(assets)
	if err != nil {
		return err
	}

	d.deps.SceneModels = models
	d.deps.SceneTextures = textures
	d.deps.SceneHDRIs = hdris
	return nil
}

func (d *demo) gatewayOptions(ctx context.Context) (llmgateway.Options, error) {
	db, version, director, log := d.db, d.version, d.director, d.deps.Logger
	opts, err := llmgateway.OptionsFromEnv()
	if err != nil {
		return opts, err
	}
	opts.Catalog, err = llmgateway.OpenCatalog(opts.CatalogPath, opts.Credential)
	if err != nil {
		return opts, err
	}
	if director {
		ids, err := db.MaintenanceAccountIDs(ctx, "", 2)
		if err != nil {
			return opts, err
		}
		if len(ids) != 1 {
			return opts, errors.New("director requires a single local demo account")
		}
		scope := db.ScopeFor(auth.AccountContext{AccountID: ids[0]})
		configure := llmgateway.ConfigureShootV10
		if version == "v22" || version == "v23" || version == "v24" || version == "v25" || version == "v26" || version == "v27" || (version == "v28" || version == "v29" || version == "v30" || usesIntent(version)) {
			configure = llmgateway.ConfigureShootV22
		}
		if err = configure(ctx, scope, &opts); err != nil {
			return opts, err
		}
	}
	if version == "v9" {
		// Bound the initial reservation as well as the actual request. Keep
		// the deployment's prices and the isolated monthly cap unchanged.
		model, err := opts.Catalog.Model("deepseek-flash-thinking")
		if err != nil {
			return opts, err
		}
		model.Capability.ContextTokens = min(model.Capability.ContextTokens, 196608)
		model.Capability.MaxOutputTokens = min(model.Capability.MaxOutputTokens, 16384)
		model.ContextWindowTokens = min(model.InputWindowTokens(), 160000)
		opts.Catalog, err = llmgateway.NewCatalog(opts.Catalog.Version()+"-expo", opts.Catalog.Currency(), []llmgateway.ModelConfig{model})
		if err != nil {
			return opts, err
		}
	}
	opts.Logger = log

	return opts, nil
}

func isGeneration(version string) bool {
	return version == "v16" || version == "v17" || version == "v18" || version == "v19" || version == "v20" || version == "v21" || version == "v22" || version == "v23" || version == "v24" || version == "v25" || version == "v26" || version == "v27" || (version == "v28" || version == "v29" || version == "v30" || usesIntent(version))
}
func hasStudio(version string) bool { return version == "v15" || isGeneration(version) }
func hasStudy(version string) bool  { return version == "v14" || hasStudio(version) }

// V14 supplies a different method under the same platform slug. Exclude
// the production package during sync so restarts do not alternate versions.
type studioPackages struct {
	fs.FS
	generation bool
}

func (p studioPackages) ReadDir(name string) ([]fs.DirEntry, error) {
	entries, err := fs.ReadDir(p.FS, name)
	if err != nil || name != "." {
		return entries, err
	}
	filtered := entries[:0]
	for _, e := range entries {
		if p.generation && (e.Name() == "character-card.v1" || e.Name() == "character-sheet.v1") {
			continue
		}
		if e.Name() != "cosplay-shoot-planning.v1" {
			filtered = append(filtered, e)
		}
	}
	return filtered, nil
}

func (d *demo) agent(ctx context.Context) error {
	cfg, db, version, director, log, media := d.cfg, d.db, d.version, d.director, d.deps.Logger, d.deps.CreativeMedia
	skills, err := creativeskill.Compose(cfg, db)
	if err != nil {
		return err
	}
	basePackages := os.DirFS(cfg.CreativeSkillPackagesDir)
	if hasStudy(version) {
		basePackages = studioPackages{basePackages, isGeneration(version)}
	}
	if _, err = skills.SyncPlatform(ctx, basePackages); err != nil {
		return err
	}
	pack := version
	if director && !hasStudy(version) {
		pack = "v10"
	}
	// V17 reuses the V16 skill pack (direction, previs, lighting, review…).
	if version == "v17" || version == "v18" {
		pack = "v16"
	}
	packages := "docs/prototypes/creative-workspace/" + pack + "/skills"
	if version == "v19" || version == "v20" || version == "v21" || version == "v22" || version == "v23" || version == "v24" || version == "v25" || version == "v26" || version == "v27" || (version == "v28" || version == "v29" || version == "v30" || usesIntent(version)) {
		packages = "var/" + version + "/skills"
	}
	if _, err = skills.SyncPlatform(ctx, os.DirFS(packages)); err != nil {
		return err
	}
	if version == "v18" {
		if _, err = skills.SyncPlatform(ctx, os.DirFS("docs/prototypes/creative-workspace/v18/skills")); err != nil {
			return err
		}
	}
	if version == "v12" || version == "v13" || hasStudy(version) {
		if _, err = skills.SyncPlatform(ctx, os.DirFS("docs/prototypes/creative-workspace/v12/skills")); err != nil {
			return err
		}
	}

	if version == "v13" {
		if _, err = skills.SyncPlatform(ctx, os.DirFS("docs/prototypes/creative-workspace/"+version+"/skills")); err != nil {
			return err
		}
	}
	opts, err := d.gatewayOptions(ctx)
	if err != nil {
		return err
	}
	gateway, err := llmgateway.Build(opts)
	if err != nil {
		return err
	}
	agent, err := creativeagent.NewService(gateway, opts.Catalog, skills)
	if err != nil {
		return err
	}
	agent.SetLogger(log)
	agent.SetNotifier(db)
	agent.SetImageReader(media)
	agent.EnableImagePages()
	if hasStudy(version) {
		if err = enableResearch(agent, media, cfg.CreativeWebImageAllowFakeIP, version); err != nil {
			return err
		}
	}
	creativecanvas.SetExportFreshness(creativescene.Freshness{})
	creativecanvas.RegisterExportFreshness("layered_image", creativeimagedoc.Freshness{})
	creativescene.SetJobWaiter(agent.SceneJobWaiter())

	d.deps.CreativeAgent = agent
	// Generation requires a photographer action on the frozen inputs.
	if director {
		generationCredential := opts.Credential
		if version == "v15" {
			generationCredential = v15ImageCredential
		}
		compose := creativegeneration.Compose
		if version == "v26" || version == "v27" || (version == "v28" || version == "v29" || version == "v30" || usesIntent(version)) {
			compose = creativegeneration.ComposeReferences
		}
		d.gen, err = compose(gateway, opts.Catalog.Currency(), media, generationCredential)
		if err != nil {
			return err
		}

		if d.gen.Service != nil {
			d.deps.CreativeGeneration = d.gen.Product
			if isGeneration(version) {
				// Expose the account catalogue and draft validator. Dispatch still
				// refuses direct paid tools, including unscoped and restored chats.
				d.gen.Product.GuardStudioImages(func(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput) error {
					return checkStudioRender(ctx, tx, in, version)
				})
				agent.SetGenerator(d.gen.Product)
			}
		}
	}
	return nil
}

// Adding a chat credential must not change who receives a photographer's
// reference images when they explicitly submit the separate image job.
func v15ImageCredential(key string) (string, bool) {
	if key != "AICODEWITH_API_KEY" {
		return "", false
	}
	return os.LookupEnv(key)
}

func (d *demo) run(ctx context.Context) error {
	media, agent, db, log, gen := d.deps.CreativeMedia, d.deps.CreativeAgent, d.db, d.deps.Logger, d.gen
	handlers := append(media.Handlers(), agent.Handlers()...)
	if gen.Service != nil {
		handlers = append(handlers, gen.Service.Handlers()...)
	}
	jobs, err := db.NewJobRuntime(handlers, log)
	if err != nil {
		return err
	}
	media.SetRuntime(jobs)
	agent.SetRuntime(jobs)
	if gen.Service != nil {
		gen.Service.SetRuntime(jobs)
	}
	if err = jobs.Start(ctx); err != nil {
		return err
	}
	defer func() {
		stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = jobs.Stop(stop)
	}()
	if gen.Service != nil {
		go gen.Service.RunRecovery(ctx, db, log)
	}
	go creativescene.RunSweep(ctx, db, log)
	go agent.RunToolTaskFinisher(ctx, db)

	return d.listen(ctx)
}

func (d *demo) listen(ctx context.Context) error {
	version, origin, api := d.version, d.origin, d.api
	db, service := d.db, d.deps.Auth
	router := httpapi.NewRouter(d.deps)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if "http://"+r.Host != origin && r.Host != api {
			http.NotFound(w, r)
			return
		}
		if (version == "v19" || version == "v20" || version == "v21" || version == "v22" || version == "v23" || version == "v24" || version == "v25" || version == "v26" || version == "v27" || (version == "v28" || version == "v29" || version == "v30" || usesIntent(version))) && r.URL.Path == "/api/v1/creative/v19/visual" {
			d.visual(w, r)
			return
		}
		if isGeneration(version) &&
			(r.URL.Path == "/api/v1/creative/v16/estimate" || r.URL.Path == "/api/v1/creative/v17/estimate") {
			d.studioEstimate(w, r)
			return
		}
		if hasStudio(version) && r.Method == "GET" && r.URL.Path == "/api/v1/creative/"+version+"/reply-issue" {
			d.replyIssue(w, r)
			return
		}
		if hasStudio(version) && r.Method == "GET" && r.URL.Path == "/api/v1/creative/"+version+"/auditions" {
			d.audition(w, r)
			return
		}
		if (version == "v26" || version == "v27" || (version == "v28" || version == "v29" || version == "v30" || usesIntent(version))) && r.URL.Path == "/api/v1/creative/v26/results" {
			d.results(w, r)
			return
		}
		if (version == "v26" || version == "v27" || (version == "v28" || version == "v29" || version == "v30" || usesIntent(version))) && r.URL.Path == "/api/v1/creative/v26/selection" {
			d.selection(w, r)
			return
		}
		if hasStudio(version) && r.URL.Path == "/api/v1/creative/"+version+"/project-card" {
			d.projectCard(w, r)
			return
		}
		if (version == "v28" || version == "v29" || version == "v30" || usesIntent(version)) && strings.HasPrefix(r.URL.Path, "/api/v1/creative/"+version+"/social/") {
			d.socialPicker(w, r)
			return
		}
		if hasStudy(version) && r.URL.Path == "/api/v1/creative/"+version+"/reference-preview" {
			d.previewReference(w, r)
			return
		}
		if hasStudy(version) && r.URL.Path == "/api/v1/creative/"+version+"/reference-choice" {
			d.referenceChoice(w, r)
			return
		}
		if (version == "v13" || hasStudy(version)) && strings.HasPrefix(r.URL.Path, proofPath(version)) {
			handleProof(w, r, origin, version, service, db)
			return
		}
		if (version == "v11" || version == "v12" || version == "v13" || hasStudy(version)) && strings.HasPrefix(r.URL.Path, attachmentPath) {
			handleAttachment(w, r, origin, service, db)
			return
		}
		if version == "v9" && strings.HasPrefix(r.URL.Path, "/api/v9/venue/") && r.Method == "GET" {
			s := creativeagent.ExpoSet(strings.TrimPrefix(r.URL.Path, "/api/v9/venue/"))
			if len(s) == 0 {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			_, _ = w.Write(s)
			return
		}
		if r.URL.Path == "/api/"+version+"/session" {
			if r.Method != "POST" || r.Header.Get("Origin") != origin || r.Header.Get("X-Shoot-Demo") != version {
				http.NotFound(w, r)
				return
			}
			// Use the real login flow. No demo password is shipped in the page.
			body, _ := json.Marshal(map[string]string{"email": email, "password": os.Getenv("V8_PASSWORD")})
			r.Body = io.NopCloser(bytes.NewReader(body))
			r.ContentLength = int64(len(body))
			r.Header.Set("Content-Type", "application/json")
			r.URL.Path = "/api/v1/auth/login"
		}
		if r.URL.Path != "/healthz" && r.URL.Path != "/api/v1/me" && !strings.HasPrefix(r.URL.Path, "/api/v1/creative/") && !strings.HasPrefix(r.URL.Path, "/api/v1/auth/") {
			http.NotFound(w, r)
			return
		}
		router.ServeHTTP(w, r)
	})
	srv := &http.Server{Addr: api, Handler: handler, ReadHeaderTimeout: 8 * time.Second}
	go func() {
		<-ctx.Done()
		stop, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		_ = srv.Shutdown(stop)
	}()
	slog.Info(version+" local server ready", "media", filepath.Base(d.cfg.CreativeMediaLocalRoot))
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
