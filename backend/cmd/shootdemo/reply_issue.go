//go:build shootdemo

package main

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
)

func (d *demo) replyIssue(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		http.Error(w, "请重新登录", http.StatusUnauthorized)
		return
	}
	query := r.URL.Query()
	hint, err := d.deps.CreativeAgent.DemoReplyIssue(r.Context(), d.db.ScopeFor(auth.AccountContext{AccountID: account}), query.Get("canvas"), query.Get("run"))
	if err != nil {
		http.Error(w, "暂时无法核对", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(hint)
}
