//go:build cgprototype

// Command cg-assistant runs the canvas Agent against an isolated local editor.
// It has no configuration option for an existing database or a TCP listener.
package main

import (
	"context"
	"crypto/rand"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"syscall"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

//go:embed skills
var packages embed.FS

func main() {
	if len(os.Args) != 2 {
		slog.Error("specify a private socket")
		os.Exit(2)
	}
	if os.Args[1] == "--credential-names" {
		names, err := credentialNames()
		if err != nil || json.NewEncoder(os.Stdout).Encode(names) != nil {
			slog.Error("invalid assistant model configuration")
			os.Exit(1)
		}
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	// Closing Vite's private pipe also tears down the worker and its database.
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); stop() }()
	err := run(ctx, os.Args[1])
	stop()
	if err != nil && !errors.Is(err, context.Canceled) {
		slog.Error("CG assistant startup", "error", err)
		os.Exit(1)
	}
}

// Let the gateway name the credentials it needs. Vite can then start the
// worker without forwarding its entire environment or a separate vendor list.
// This inspection mode never starts a database or resolves a secret.
func credentialNames() ([]string, error) {
	opts, err := gw.OptionsFromEnv()
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	names := []string{}
	_, err = gw.OpenCatalog(opts.CatalogPath, func(name string) (string, bool) {
		if name != "" && !seen[name] {
			names = append(names, name)
			seen[name] = true
		}
		return "", false
	})
	sort.Strings(names)
	return names, err
}

// Match the server and creative-worker composition roots. A single routed
// catalog supplies availability, thinking levels, consent and dispatch.
func gateway() (*gw.Service, *gw.Catalog, error) {
	opts, err := gw.OptionsFromEnv()
	if err != nil {
		return nil, nil, err
	}
	opts.Catalog, err = gw.OpenCatalog(opts.CatalogPath, opts.Credential)
	if err != nil {
		return nil, nil, err
	}
	llm, err := gw.Build(opts)
	return llm, opts.Catalog, err
}

func run(ctx context.Context, socket string) error {
	llm, models, err := gateway()
	if err != nil {
		return err
	}
	url, stop, err := storetest.TemporaryPostgres(ctx)
	if err != nil {
		return err
	}
	defer func() {
		if err := stop(); err != nil {
			slog.Warn("temporary store cleanup", "error", err)
		}
	}()
	if err = store.MigrateUp(url); err != nil {
		return err
	}
	return serve(ctx, socket, url, llm, models)
}

func serve(ctx context.Context, socket, url string, llm *gw.Service, models *gw.Catalog) error {
	db, err := store.Open(ctx, url)
	if err != nil {
		return err
	}
	defer db.Close()
	defer db.StopRealtime()
	if err = db.MigrateCreativeJobs(ctx); err != nil {
		return err
	}
	const platform = "cg-platform"
	if err = db.CreateEditorAccount(ctx, platform); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp("", "cg-skill-")
	if err != nil {
		return err
	}
	defer func() {
		if err := os.RemoveAll(tmp); err != nil {
			slog.Warn("temporary files cleanup", "error", err)
		}
	}()
	objects, err := versionedfs.NewLocal(tmp, func(string, string, int, time.Time) versionedfs.PartAuthorization {
		return versionedfs.PartAuthorization{}
	})
	if err != nil {
		return err
	}
	skills, err := creativeskill.NewService(objects, db.ScopeFor(auth.AccountContext{AccountID: platform}))
	if err != nil {
		return err
	}
	root, err := fs.Sub(packages, "skills")
	if err != nil {
		return err
	}
	if _, err = skills.SyncPlatform(ctx, root); err != nil {
		return fmt.Errorf("import skills: %w", err)
	}
	agent, err := creativeagent.NewService(llm, models, skills)
	if err != nil {
		return err
	}
	agent.EnableEditors()
	agent.SetNotifier(db)
	runtime, err := db.NewJobRuntime(agent.Handlers(), slog.Default())
	if err != nil {
		return err
	}
	agent.SetRuntime(runtime)
	if err = runtime.Start(ctx); err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := runtime.Stop(cleanup); err != nil {
			slog.Warn("agent shutdown", "error", err)
		}
	}()
	issuer := auth.NewTokenIssuer(rand.Text())
	stopRecovery := recoverEditorRuns(ctx, db, agent)
	defer stopRecovery()
	identity := auth.NewService(nil, issuer)
	api := httpapi.CGAssistantRoutes(db, agent, identity)
	handler := &sessions{db: db, agent: agent, issuer: issuer, api: api, active: make(map[string]*editor)}
	l, err := (&net.ListenConfig{}).Listen(ctx, "unix", socket)
	if err != nil {
		return err
	}
	// Server.Serve always closes the listener, including its error paths.
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
	done := make(chan error, 1)
	go func() { done <- server.Serve(l) }()
	fmt.Println("CG_ASSISTANT_READY")
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		if err := server.Close(); err != nil {
			return err
		}
		<-done
		return nil
	}
}

// Match creative-worker's database maintenance while this private editor is
// alive. An uncertain provider attempt remains unconfirmed until reconciled
// or stopped by the user. Neither sweep reissues the provider request.
func recoverEditorRuns(parent context.Context, db *store.Store, agent *creativeagent.Service) func() {
	ctx, cancel := context.WithCancel(parent)
	done := make(chan struct{})
	go func() {
		defer close(done)
		gateway := gw.NewRecoveryService()
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		var calls, runs string
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				sweep, stop := context.WithTimeout(ctx, 10*time.Second)
				next, err := gateway.SweepExpiredDispatches(sweep, db, calls, 100)
				calls = next
				if err != nil && ctx.Err() == nil {
					slog.Warn("editor dispatch recovery", "error", err)
				}
				next, err = agent.SweepAllAccounts(sweep, db, runs, 100)
				runs = next
				if err != nil && ctx.Err() == nil {
					slog.Warn("editor run recovery", "error", err)
				}
				stop()
			}
		}
	}()
	return func() { cancel(); <-done }
}
