//go:build shootdemo

package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Only the local shoot demo uses this optional per-revision attachment. The
// normal library owns the asset, thumbnail, metadata, access and all search.
// Never hide data in descriptions, searchable fields or downloadable images.
const attachmentPath = "/api/v1/creative/v11/attachment/"

func handleAttachment(w http.ResponseWriter, r *http.Request, origin string, service *auth.Service, db *store.Store) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	fail := func(status int, message string) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "demo_attachment", "message": message}})
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := service.ParseToken(token)
	if !ok || err != nil {
		fail(401, "请重新打开本地演示")
		return
	}
	if r.Method != http.MethodGet && (r.Method != http.MethodPost || r.Header.Get("Origin") != origin) {
		fail(403, "仅在本机演示中保存")
		return
	}
	id := strings.TrimPrefix(r.URL.Path, attachmentPath)
	if id == "" || len(id) > 100 || strings.Contains(id, "/") {
		fail(400, "请选择资产")
		return
	}
	scope := db.ScopeFor(auth.AccountContext{AccountID: account})
	asset, err := creativelibrary.GetAsset(r.Context(), scope, id)
	if err != nil || asset.DeletedAt != nil || asset.Unavailable || (asset.Kind != "pose" && asset.Kind != "image") {
		fail(404, "无法访问这份资产")
		return
	}
	if r.URL.Query().Get("rev") != asset.ContentRevisionID {
		fail(409, "资产版本已变化，请重新选择")
		return
	}
	dir := filepath.Join("var", os.Getenv("EXPO_DEMO"), "attachments", hex.EncodeToString([]byte(account)))
	path := filepath.Join(dir, hex.EncodeToString([]byte(asset.ID+"-"+asset.ContentRevisionID))+".json")
	if r.Method == http.MethodGet {
		data, err := os.ReadFile(path)
		switch {
		case errors.Is(err, os.ErrNotExist):
			_, _ = io.WriteString(w, "null")
		case err != nil:
			fail(500, "读取结构附件失败")
		default:
			_, _ = w.Write(data)
		}
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 512<<10))
	var v struct {
		Version int `json:"version"`
	}
	if err != nil || json.Unmarshal(b, &v) != nil || v.Version != 1 {
		fail(400, "分镜结构附件的版本不受支持")
		return
	}
	if err := attachOnce(path, b); err != nil {
		if errors.Is(err, os.ErrExist) {
			fail(409, "该版本已有结构附件，原件已保留")
			return
		}
		fail(500, "无法保存结构附件")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// Publish only a complete file. Concurrent saves of identical bytes and
// network retries are safe, a different take needs a new asset revision.
func attachOnce(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "draft-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	_, writeErr := f.Write(data)
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Link(f.Name(), path); errors.Is(err, os.ErrExist) {
		old, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		if bytes.Equal(old, data) {
			return nil
		}
	}
	return err
}
