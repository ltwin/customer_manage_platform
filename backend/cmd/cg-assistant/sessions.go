//go:build cgprototype

package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type editor struct {
	owner  string
	canvas string
	port   *creativeagent.EditorPort
}
type sessions struct {
	db     *store.Store
	agent  *creativeagent.Service
	issuer *auth.TokenIssuer
	api    http.Handler
	mu     sync.Mutex
	active map[string]*editor
}

// Only the random handle for a mounted Shot crosses this boundary. An editor
// never selects an account and cannot name a project in another session.
func (s *sessions) get(ctx context.Context, key string, create bool) (*editor, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.active[key]; e != nil || !create {
		return e, nil
	}
	owner := "cg-" + uuid.NewString()
	project := "ccpj_" + uuid.NewString()
	canvas := "cccv_" + uuid.NewString()
	if err := s.db.CreateEditorAccount(ctx, owner); err != nil {
		return nil, err
	}
	scope := s.db.ScopeFor(auth.AccountContext{AccountID: owner})
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.Insert(ctx, "creative_projects", []string{"id", "name"}, project, "摄影后期合成"); err != nil {
			return err
		}
		return tx.Insert(ctx, "creative_canvases", []string{"id", "project_id", "name"}, canvas, project, "合成工作台")
	}); err != nil {
		return nil, err
	}
	e := &editor{owner: owner, canvas: canvas, port: s.agent.OpenEditor(owner)}
	if e.port == nil {
		return nil, errors.New("no editor host")
	}
	s.active[key] = e
	return e, nil
}

func (s *sessions) close(ctx context.Context, key string, e *editor) error {
	s.mu.Lock()
	if s.active[key] != e {
		s.mu.Unlock()
		return nil
	}
	delete(s.active, key)
	s.mu.Unlock()
	// A navigating browser may drop its request at any instant. Revoke first
	// so a tool awaiting the editor cannot advance another model turn.
	defer s.agent.CloseEditor(e.owner)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
	defer cancel()
	_, err := s.agent.RevokeAccountConsent(ctx, s.db.ScopeFor(auth.AccountContext{AccountID: e.owner}), creativeops.Command{
		OperationID: uuid.NewString(), CreatedAt: time.Now().UTC(), Payload: json.RawMessage("{}"),
	})
	return err
}

func (s *sessions) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	key := r.Header.Get("X-CG-Session")
	if id, err := uuid.Parse(key); err != nil || id.Version() != 4 || id.String() != key {
		w.WriteHeader(403)
		return
	}
	create := r.Method == "POST" && r.URL.Path == "/session"
	e, err := s.get(r.Context(), key, create)
	if err != nil {
		slog.Error("local editor", "error", err)
		w.WriteHeader(503)
		return
	}
	if e == nil {
		w.WriteHeader(410)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/creative/") {
		token, err := s.issuer.Issue(e.owner)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		owner, err := s.issuer.Parse(token)
		if err != nil || owner != e.owner {
			w.WriteHeader(403)
			return
		}
		r.Header.Set("Authorization", "Bearer "+token)
		s.api.ServeHTTP(w, r.WithContext(auth.WithAccountContext(r.Context(), auth.AccountContext{AccountID: owner})))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	switch {
	case create:
		if err := json.NewEncoder(w).Encode(map[string]string{"canvasID": e.canvas}); err != nil {
			slog.Warn("editor disconnected")
		}
	case r.Method == "POST" && r.URL.Path == "/close":
		if err := s.close(r.Context(), key, e); err != nil {
			slog.Warn("local consent cleanup", "error", err)
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(204)
	case r.Method == "POST" && r.URL.Path == "/forget":
		var ids []string
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&ids) != nil {
			w.WriteHeader(400)
			return
		}
		s.agent.ForgetEditorPreviews(e.owner, ids)
		w.WriteHeader(204)
	case r.Method == "GET" && r.URL.Path == "/take":
		ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
		defer cancel()
		call, ok := e.port.Take(ctx)
		if !ok {
			w.WriteHeader(204)
			return
		}
		if err := json.NewEncoder(w).Encode(call); err != nil {
			slog.Warn("editor disconnected")
		}
	case r.Method == "GET" && r.URL.Path == "/pending":
		if err := json.NewEncoder(w).Encode(map[string]bool{"pending": e.port.Pending(r.URL.Query().Get("id"))}); err != nil {
			slog.Warn("editor disconnected")
		}
	case r.Method == "POST" && r.URL.Path == "/reply":
		var reply creativeagent.EditorReply
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 3<<20)).Decode(&reply) != nil {
			w.WriteHeader(400)
			return
		}
		if !e.port.Deliver(reply) {
			w.WriteHeader(409)
			return
		}
		w.WriteHeader(204)
	default:
		http.NotFound(w, r)
	}
}
