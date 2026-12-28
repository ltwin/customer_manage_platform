//go:build shootdemo

package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Local workspace only. Save reversible edits and output references, never
// submit credentials, claims, task tokens or provider download locations.
var selectionLock sync.Mutex

type selectionDraft struct {
	Revision int             `json:"revision"`
	Draft    json.RawMessage `json:"draft"`
}

func (d *demo) selection(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, `{"error":{"code":"shoot_selection","message":"选片记录变化，请重新打开对话核对。"}}`)
	}
	if r.Method != "GET" && (r.Method != "POST" || r.Header.Get("Origin") != d.origin) {
		fail(403)
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		fail(401)
		return
	}
	scope := d.db.ScopeFor(auth.AccountContext{AccountID: account})
	block := r.URL.Query().Get("block")
	canvas := r.URL.Query().Get("canvas")
	ok, err = scope.Exists(r.Context(), "creative_agent_blocks", "id=$2 AND type='tool' AND state='succeeded' AND payload->>'tool_key'='propose_shots' AND run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND canvas_id=$3)", block, canvas)
	if !ok || err != nil {
		fail(404)
		return
	}
	selectionLock.Lock()
	defer selectionLock.Unlock()
	dir := filepath.Join("var", d.version, "selections")
	name := filepath.Join(dir, fmt.Sprintf("%x.json", sha256.Sum256([]byte(scope.AccountID()+"/"+canvas+"/"+block))))
	var state selectionDraft
	raw, err := os.ReadFile(name)
	if err == nil {
		if json.Unmarshal(raw, &state) != nil {
			fail(500)
			return
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		fail(500)
		return
	}
	if r.Method == "POST" {
		var next selectionDraft
		var data struct {
			Rows []struct {
				ID       string
				Revision int
			}
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 384<<10))
		if dec.Decode(&next) != nil || json.Unmarshal(next.Draft, &data) != nil || len(data.Rows) < 1 || len(data.Rows) > 8 {
			fail(400)
			return
		}
		if next.Revision != state.Revision {
			fail(409)
			return
		}
		next.Revision++
		raw, err = json.Marshal(next)
		if err != nil || os.MkdirAll(dir, 0700) != nil || os.WriteFile(name+".tmp", raw, 0600) != nil || os.Rename(name+".tmp", name) != nil {
			fail(500)
			return
		}
		state = next
	}
	_ = json.NewEncoder(w).Encode(state)
}

// Read an accepted grid or resume import only. No model dispatch is exposed.
func (d *demo) results(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil || d.gen.Service == nil {
		w.WriteHeader(401)
		return
	}
	if r.Method != "GET" && (r.Method != "POST" || r.Header.Get("Origin") != d.origin) {
		w.WriteHeader(403)
		return
	}
	q := r.URL.Query()
	scope := d.db.ScopeFor(auth.AccountContext{AccountID: account})
	target := creativecanvas.ExecutionTarget{CanvasID: q.Get("canvas"), ExecutionID: q.Get("execution")}
	ctx := r.Context()
	execution, err := creativecanvas.GetNodeExecution(ctx, scope, target)
	if err != nil || execution.NodeID != q.Get("node") {
		w.WriteHeader(404)
		return
	}
	if r.Method == "POST" {
		permitted, e := scope.Exists(ctx, "creative_generation_bindings", "canvas_id=$2 AND execution_id=$3 AND request_id IN (SELECT request_id FROM llm_generation_outputs WHERE account_id=$1 AND import_state='pending')", target.CanvasID, target.ExecutionID)
		if e != nil || !permitted || d.gen.Service.Resume(ctx, scope, target) != nil {
			w.WriteHeader(409)
			return
		}
	}
	rows, err := scope.QueryPage(ctx, "creative_execution_refs", "content_revision_id,ordinal", "execution_id=$2 AND direction='output'", []store.OrderBy{{Column: "ordinal"}}, 64, 0, target.ExecutionID)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	defer rows.Close()
	type output struct {
		Source string `json:"source"`
		Index  int    `json:"index"`
	}
	items := []output{}
	for rows.Next() {
		var v output
		if rows.Scan(&v.Source, &v.Index) != nil {
			w.WriteHeader(500)
			return
		}
		items = append(items, v)
	}
	if rows.Err() != nil {
		w.WriteHeader(500)
		return
	}
	_ = json.NewEncoder(w).Encode(items)
}
