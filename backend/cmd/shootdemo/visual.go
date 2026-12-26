//go:build shootdemo

package main

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
)

func (d *demo) visual(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	fail := func(status int) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "visual_unavailable", "message": "未能核对画布草图或原稿已移除。"}})
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		fail(401)
		return
	}
	if r.Method != "GET" && (r.Method != "POST" || r.Header.Get("Origin") != d.origin) {
		fail(403)
		return
	}
	scope := d.db.ScopeFor(auth.AccountContext{AccountID: account})
	q := r.URL.Query()
	c, err := creativecanvas.GetCanvas(r.Context(), scope, q.Get("canvas"))
	if err != nil {
		fail(404)
		return
	}
	id := q.Get("id")
	var v creativeagent.Visual
	switch {
	case r.Method == "POST":
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 96<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(&v) != nil {
			fail(400)
			return
		}
		v, err = creativeagent.AttachVisual(r.Context(), scope, c, id, v)
	case id != "":
		v, err = creativeagent.LoadVisual(r.Context(), scope, c, id)
	default:
		_ = json.NewEncoder(w).Encode(creativeagent.VisualRevisions(scope, c))
		return
	}
	if err != nil {
		fail(404)
		return
	}
	_ = json.NewEncoder(w).Encode(v)
}
