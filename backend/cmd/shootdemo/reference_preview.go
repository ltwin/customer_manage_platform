//go:build shootdemo

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"io"
	"net/http"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
)

// An explicit on-demand proof. No third-party URL in HTML, no browser cookies
// sent to the image host, and no media, asset or canvas rows on preview.
var previews = make(chan struct{}, 2)

func (d *demo) previewReference(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	fail := func(status int) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "reference_preview", "message": "原站暂时无法预览这张图，请核对来源或换一张。"}})
	}
	if r.Method != http.MethodPost || r.Header.Get("Origin") != d.origin {
		fail(403)
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if err != nil || !ok {
		fail(401)
		return
	}
	var pick creativeagent.ReferenceChoice
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&pick) != nil || len(pick.Indices) != 1 {
		fail(400)
		return
	}
	scope := d.db.ScopeFor(auth.AccountContext{AccountID: account})
	detail, err := d.deps.CreativeAgent.ShootResult(r.Context(), scope, pick.Run, pick.Block)
	if err != nil || detail.ToolKey != "search_images" {
		fail(404)
		return
	}
	var hits struct {
		Items []struct {
			URL string `json:"image_url"`
		} `json:"items"`
	}
	i := pick.Indices[0]
	if json.Unmarshal([]byte(detail.Result), &hits) != nil || i < 0 || i >= len(hits.Items) {
		fail(400)
		return
	}
	select {
	case previews <- struct{}{}:
		defer func() { <-previews }()
	case <-r.Context().Done():
		return
	}
	f := creativemedia.NewWebImageFetcherWithOptions(creativemedia.WithAllowLocalDevFakeIP(d.cfg.CreativeWebImageAllowFakeIP))
	data, err := readThumbnail(r.Context(), f, hits.Items[i].URL)
	if err != nil {
		fail(422)
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]string{"image": base64.StdEncoding.EncodeToString(data)})
}

func readThumbnail(ctx context.Context, opener creativemedia.WebImageOpener, url string) ([]byte, error) {
	r, err := opener.Open(ctx, url)
	if err != nil {
		return nil, err
	}
	const maxSize = 12 << 20
	data, err := io.ReadAll(io.LimitReader(r, maxSize+1))
	closeErr := r.Close()
	if err != nil || closeErr != nil || len(data) > maxSize {
		return nil, errors.New("invalid preview size")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 8192 || cfg.Height > 8192 || cfg.Width*cfg.Height > 16000000 {
		return nil, errors.New("not a previewable image")
	}
	// An empty input MIME forces transcoding even for small images.
	jpg, _, err := creativemedia.FitPreview(data, "", 720, 384<<10)
	return jpg, err
}
