//go:build shootdemo

package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func (d *demo) projectCard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, message string) {
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "project_character", "message": message}})
	}
	if r.Method != http.MethodPost || r.Header.Get("Origin") != d.origin {
		fail(http.StatusForbidden, "请在本机演示项目中操作")
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		fail(http.StatusUnauthorized, "请重新登录演示库")
		return
	}
	var input struct {
		Created time.Time       `json:"created_at"`
		Payload json.RawMessage `json:"payload"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&input) != nil || input.Created.IsZero() {
		fail(http.StatusBadRequest, "角色卡请求格式不正确")
		return
	}
	cmd := creativeops.Command{OperationID: r.Header.Get("Idempotency-Key"), CreatedAt: input.Created, Payload: input.Payload}
	receipt, err := creativecanvas.SaveProjectCard(r.Context(), d.db.ScopeFor(auth.AccountContext{AccountID: account}), cmd)
	if err != nil {
		var picture *creativecontent.CharacterImageError
		var fields *creativecontent.CharacterFieldError
		switch {
		case errors.As(err, &picture):
			fail(http.StatusUnprocessableEntity, "参考图已不可用，请重新选择")
		case errors.As(err, &fields):
			fail(http.StatusUnprocessableEntity, "请核对角色与图片信息 · "+strings.Join(fields.Fields, "、"))
		case errors.Is(err, creativecanvas.ErrVersionConflict), errors.Is(err, creativelibrary.ErrVersionConflict):
			fail(http.StatusConflict, "卡片已被修改，请刷新后重新核对")
		case errors.Is(err, creativeops.ErrValidation):
			fail(http.StatusUnprocessableEntity, "请核对角色名、造型描述和主参考图")
		default:
			fail(http.StatusConflict, "没有确认角色卡变更，请先核对画布后重试")
		}
		return
	}
	w.WriteHeader(receipt.Outcome.HTTPStatus)
	_, _ = w.Write(receipt.Outcome.Response)
}

func (d *demo) audition(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		http.Error(w, "请重新登录", http.StatusUnauthorized)
		return
	}
	query := r.URL.Query()
	out, err := d.deps.CreativeAgent.AuditionPreview(r.Context(), d.db.ScopeFor(auth.AccountContext{AccountID: account}), query.Get("canvas"), query.Get("run"), query.Get("block"))
	if err != nil {
		http.Error(w, "试摆暂不可用", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}
