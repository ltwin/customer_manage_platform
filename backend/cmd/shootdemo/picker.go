//go:build shootdemo

package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
)

func (d *demo) socialPicker(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	fail := func(status int, msg string) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "social_picker", "message": msg}})
	}
	if r.Method != "POST" || r.Header.Get("Origin") != d.origin {
		fail(403, "请在当前工作台打开搜索")
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		fail(401, "请重新登录")
		return
	}
	var req struct {
		Canvas   string                    `json:"canvas"`
		Query    socialsearch.Request      `json:"query"`
		Previous *creativeagent.PickerRef  `json:"previous"`
		Items    []creativeagent.PickerRef `json:"items"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || req.Canvas == "" {
		fail(400, "搜索参数无效")
		return
	}
	ctx := r.Context()
	scope := d.db.ScopeFor(auth.AccountContext{AccountID: account})
	service := d.deps.CreativeAgent
	var result any
	switch strings.TrimPrefix(r.URL.Path, "/api/v1/creative/v28/social/") {
	case "search":
		result, err = service.PickerSearch(ctx, scope, req.Canvas, req.Query, req.Previous)
		if err != nil {
			msg := "未取到社媒结果，请检查服务或稍后重试"
			switch {
			case errors.Is(err, socialsearch.ErrQuery):
				msg = "请检查平台及公开关键词，不要输入链接"
			case errors.Is(err, creativeagent.ErrNotFound):
				msg = "结果已过期，请重新搜索"
			case errors.Is(err, socialsearch.ErrBusy):
				msg = "社媒搜索暂时繁忙"
			}
			fail(422, msg)
			return
		}
	case "import":
		result, err = service.PickerImport(ctx, scope, req.Canvas, r.Header.Get("Idempotency-Key"), req.Items)
		if err != nil {
			fail(409, "未能导入。请检查图片是否过期、画布权限或换一张重试。")
			return
		}
	case "image":
		if len(req.Items) != 1 {
			fail(400, "请选择一张")
			return
		}
		img, e := service.PickerImage(ctx, scope, req.Canvas, req.Items[0])
		if e != nil {
			fail(404, "预览已失效")
			return
		}
		select {
		case previews <- struct{}{}:
			defer func() { <-previews }()
		case <-ctx.Done():
			return
		}
		f := creativemedia.NewWebImageFetcherWithOptions(creativemedia.WithAllowLocalDevFakeIP(d.cfg.CreativeWebImageAllowFakeIP))
		url := img.Preview
		if url == "" {
			url = img.Original
		}
		data, e := readThumbnail(ctx, f, url)
		if e != nil {
			fail(422, "图片暂不可用")
			return
		}
		result = map[string]string{"image": base64.StdEncoding.EncodeToString(data)}
	default:
		fail(404, "操作不可用")
		return
	}
	_ = json.NewEncoder(w).Encode(result)
}
