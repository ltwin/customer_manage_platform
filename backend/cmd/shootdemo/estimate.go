//go:build shootdemo

package main

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
)

func (d *demo) studioEstimate(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	if (r.Method != http.MethodGet && (r.Method != http.MethodPost || r.Header.Get("Origin") != d.origin)) || d.gen.Product == nil {
		http.NotFound(w, r)
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		http.Error(w, "请登录演示库", http.StatusUnauthorized)
		return
	}
	if r.Method == http.MethodGet {
		catalog, e := d.gen.Product.Catalog(r.Context(), d.db.ScopeFor(auth.AccountContext{AccountID: account}))
		if e != nil {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		models := []string{}
		for _, m := range catalog.Models {
			if creativegeneration.StudioImageReference(m) {
				models = append(models, m.Key)
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"image_references": models})
		return
	}
	var input creativecanvas.RequestExecutionInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&input) != nil || input.CanvasID == "" || input.NodeID == "" || input.DraftRevision < 1 {
		http.Error(w, "请核对草稿", http.StatusBadRequest)
		return
	}
	estimate, err := d.gen.Product.StudioEstimate(r.Context(), d.db.ScopeFor(auth.AccountContext{AccountID: account}), input)
	if err != nil {
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "studio_estimate", "message": "无法核算这份草稿，请核对模型、输入图片、参数和最新版本。"}})
		return
	}
	_ = json.NewEncoder(w).Encode(estimate)
}
