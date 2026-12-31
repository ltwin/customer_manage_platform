//go:build shootdemo

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
)

var browsingSlots = make(chan struct{}, 4)

func searchFailure(kind string, err error) (string, string) {
	target := "图片搜索"
	if kind == "note" {
		target = "笔记搜索"
	}
	switch {
	case errors.Is(err, socialsearch.ErrUnknownCharge):
		return "social_unconfirmed", "未收到采集凭据，可能已扣费。已停止重发，请核对供应商账单。"
	case errors.Is(err, socialsearch.ErrCollecting):
		return "social_wait", "暂时无法读取这批结果，可以继续查询原任务，不会重新采集。"
	case errors.Is(err, socialsearch.ErrStopped):
		return "social_stopped", "本批已取消、失败或超时，暂无可用图片。已停止重发，费用以实际采集为准。"
	case errors.Is(err, socialsearch.ErrUnavailable):
		return "social_unavailable", target + "服务暂时不可用，请稍后重试"
	case errors.Is(err, socialsearch.ErrRemote), errors.Is(err, context.DeadlineExceeded):
		return "social_remote", target + "未收到有效响应，请稍后重试"
	case errors.Is(err, socialsearch.ErrQuery):
		return "social_query", "请检查平台和关键词，不要输入链接或特殊符号"
	case errors.Is(err, creativeagent.ErrNotFound), errors.Is(err, socialsearch.ErrPageExpired):
		return "social_expired", "翻页信息已过期，请从第一页重新搜索"
	case errors.Is(err, socialsearch.ErrPageBlocked):
		return "social_page", "暂时无法加载下一页，已保留当前结果"
	case errors.Is(err, socialsearch.ErrSort):
		return "social_sort", "当前结果不支持这种排序，请切换排序方式"
	case errors.Is(err, socialsearch.ErrAuth):
		return "social_auth", "社媒搜索授权失效，请检查供应商配置"
	case errors.Is(err, socialsearch.ErrCredits):
		return "social_credits", "社媒搜索供应商积分不足"
	case errors.Is(err, socialsearch.ErrBusy):
		return "social_busy", "社媒搜索请求过于频繁，请稍后重试"
	case errors.Is(err, socialsearch.ErrBusiness):
		return "social_refused", target + "未成功，请稍后重试"
	default:
		return "social_picker", "未能加载搜索结果，请稍后重试"
	}
}

func (d *demo) socialPicker(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	writeError := func(status int, code, msg string) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "message": msg}})
	}
	fail := func(status int, msg string) { writeError(status, "social_picker", msg) }
	platforms := (d.version == "v29" || d.version == "v30" || usesIntent(d.version)) && r.Method == "GET" && r.URL.Path == "/api/v1/creative/"+d.version+"/social/platforms"
	if !platforms && (r.Method != "POST" || r.Header.Get("Origin") != d.origin) {
		fail(403, "请在当前工作台打开搜索")
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		fail(401, "请重新登录")
		return
	}
	if platforms {
		_ = json.NewEncoder(w).Encode(map[string]any{"platforms": d.deps.CreativeAgent.SocialPlatforms(), "paging": d.deps.CreativeAgent.SocialPaging()})
		return
	}
	var req struct {
		Expand   int                       `json:"expand,omitempty"`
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
	switch strings.TrimPrefix(r.URL.Path, "/api/v1/creative/"+d.version+"/social/") {
	case "album":
		if !usesIntent(d.version) || len(req.Items) != 1 {
			fail(400, "请从搜索结果选择一篇笔记")
			return
		}
		result, err = service.PickerAlbum(ctx, scope, req.Canvas, req.Items[0])
		if err != nil {
			code, msg := searchFailure("note", err)
			if code == "social_expired" {
				msg = "原搜索结果已过期，请重新搜索"
			}
			if code == "social_remote" {
				msg = "未能读取这篇笔记的组图，可继续使用当前图片"
			}
			writeError(422, code, msg)
			return
		}
	case "search":
		started := time.Now()
		result, err = service.BrowseCollection(ctx, scope, req.Canvas, req.Query, req.Previous, r.Header.Get("Idempotency-Key"), req.Expand)
		if err != nil {
			q, _ := req.Query.Normalize()
			code, msg := searchFailure(q.Type, err)
			if !errors.Is(err, context.Canceled) {
				d.deps.Logger.WarnContext(ctx, "social picker search failed", "type", q.Type, "sort", q.Sort, "next_page", req.Previous != nil, "code", code, "duration_ms", time.Since(started).Milliseconds())
			}
			writeError(422, code, msg)
			return
		}
	case "stop":
		if e := service.StopCollection(ctx, scope, req.Canvas, r.Header.Get("Idempotency-Key")); e != nil {
			fail(409, "暂未确认停止，正在核对原任务。")
			return
		}
		result = map[string]bool{"stopping": true}
	case "bill":
		if req.Previous == nil {
			fail(400, "缺少采集批次")
			return
		}
		n, e := service.PickerBill(ctx, scope, req.Canvas, *req.Previous)
		if e != nil {
			fail(404, "暂未结算")
			return
		}
		result = map[string]int{"settled": n}
	case "import":
		result, err = service.PickerImport(ctx, scope, req.Canvas, r.Header.Get("Idempotency-Key"), req.Items)
		if err != nil {
			fail(409, "未能导入。请检查图片是否过期、画布权限或换一张重试。")
			return
		}
	case "image", "detail", "source", "profile":
		if len(req.Items) != 1 {
			fail(400, "请选择一张")
			return
		}
		img, e := service.PickerImage(ctx, scope, req.Canvas, req.Items[0])
		if e != nil {
			fail(404, "预览已失效")
			return
		}
		if strings.HasSuffix(r.URL.Path, "/source") || strings.HasSuffix(r.URL.Path, "/profile") {
			link := img.Source
			if link == "" {
				link = img.Page
			}
			if strings.HasSuffix(r.URL.Path, "/profile") {
				link = img.Profile
			}
			if link == "" || img.MissingSource {
				fail(404, "暂无来源链接")
				return
			}
			result = map[string]string{"link": link}
			break
		}
		select {
		case browsingSlots <- struct{}{}:
			defer func() { <-browsingSlots }()
		case <-ctx.Done():
			return
		}
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		f := creativemedia.NewWebImageFetcherWithOptions(creativemedia.WithAllowLocalDevFakeIP(d.cfg.CreativeWebImageAllowFakeIP))
		url := img.Preview
		if url == "" {
			url = img.Original
		}
		var data []byte
		if strings.HasSuffix(r.URL.Path, "/detail") {
			large := socialsearch.PublicPreview(img.Original, 1600)
			if large == "" {
				large = img.Original
			}
			data, e = readPreview(ctx, f, large, 1600, 1400<<10)
			if e != nil && url != img.Original {
				data, e = readThumbnail(ctx, f, url)
			}
		} else {
			small := socialsearch.PublicPreview(img.Original, 480)
			if small == "" {
				small = url
			}
			data, e = readThumbnail(ctx, f, small)
			if e != nil && small == url && url != img.Original && req.Items[0].Platform == socialsearch.Pinterest {
				data, e = readThumbnail(ctx, f, img.Original)
			}
			if e != nil && small != url {
				data, e = readThumbnail(ctx, f, url)
			}
		}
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

func usesIntent(version string) bool {
	return version == "v31" || version == "v32" || version == "v33" || version == "v34" || version == "v35" || version == "v36" || version == "v37" || version == "v38" || version == "v39" || version == "v40" || version == "v41" || version == "v42"
}
