package httpapi

import (
	"context"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func (h *handlers) LookupCreativeImageTiles(c *gin.Context) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	var in struct {
		DocumentID string                            `json:"document_id"`
		Items      []creativeimagedoc.TileDescriptor `json:"items"`
	}
	if !readSmallJSON(c, &in) {
		return
	}
	items, err := creativeimagedoc.LookupTiles(c.Request.Context(), scope, in.DocumentID, in.Items)
	if err != nil {
		creativeError(c, err)
		return
	}
	c.JSON(200, gin.H{"items": items, "source_formats": creativeimagedoc.SourceFormats()})
}
func (h *handlers) CreateCreativeImageTileUploads(c *gin.Context, _ CreateCreativeImageTileUploadsParams) {
	svc, ok := h.mediaService(c)
	if !ok {
		return
	}
	h.creativeWrite(c, "", "", creativeimagedoc.TileUploads{Media: svc}.Create)
}
func (h *handlers) CompleteCreativeImageTileUploads(c *gin.Context, _ CompleteCreativeImageTileUploadsParams) {
	svc, ok := h.mediaService(c)
	if !ok {
		return
	}
	h.creativeWrite(c, "", "", creativeimagedoc.TileUploads{Media: svc}.Complete)
}
func (h *handlers) IssueCreativeImageTileTickets(c *gin.Context) {
	svc, ok := h.mediaService(c)
	if !ok {
		return
	}
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	var in struct {
		IDs []string `json:"tile_ids"`
	}
	if !readSmallJSON(c, &in) {
		return
	}
	items, err := svc.TileTickets(c.Request.Context(), scope, in.IDs)
	if err != nil {
		creativeMediaError(c, err)
		return
	}
	c.JSON(200, gin.H{"items": items})
}
func (h *handlers) GetCreativeImageTile(c *gin.Context, id string, params GetCreativeImageTileParams) {
	c.Header("Cache-Control", "private, no-store")
	svc, ok := h.mediaService(c)
	if !ok {
		return
	}
	ctx, cancel := context.WithCancel(c.Request.Context())
	defer cancel()
	stream, scope, err := svc.OpenTile(ctx, func(a string) store.AccountScope { return h.scopeFactory.ScopeFor(auth.AccountContext{AccountID: a}) }, id, params.Ticket)
	if err != nil {
		creativeMediaError(c, err)
		return
	}
	defer func() { _ = stream.Body.Close() }()
	c.Header("Content-Type", stream.Mime)
	c.Header("Content-Length", strconv.FormatInt(stream.Size, 10))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cache-Control", stream.CacheControl(time.Now()))
	// A stalled client may take longer than a read pin to receive its tile.
	done := make(chan struct{})
	go func() { defer close(done); renewTilePin(ctx, cancel, scope, svc, stream.PinID) }()
	_, _ = io.Copy(c.Writer, stream.Body)
	cancel()
	<-done
}
func renewTilePin(ctx context.Context, cancel context.CancelFunc, scope store.AccountScope, svc *creativemedia.Service, pin string) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if err := svc.RenewPin(ctx, scope, pin); err != nil {
				cancel()
				return
			}
		}
	}
}
func (h *handlers) CreateCreativeImageManifest(c *gin.Context) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20))
	if err != nil {
		abortError(c, 413, "creative_size_limit", "清单超过大小上限")
		return
	}
	var in creativeimagedoc.ManifestInput
	if err := creativeops.Decode(raw, &in); err != nil {
		creativeError(c, err)
		return
	}
	id, err := creativeimagedoc.CreateManifest(c.Request.Context(), scope, in)
	if err != nil {
		creativeError(c, err)
		return
	}
	c.JSON(200, gin.H{"manifest_id": id})
}
func (h *handlers) ReadCreativeImageManifests(c *gin.Context) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	var in struct {
		IDs []string `json:"manifest_ids"`
	}
	if !readSmallJSON(c, &in) {
		return
	}
	result, err := creativeimagedoc.ReadManifests(c.Request.Context(), scope, in.IDs)
	if err != nil {
		creativeError(c, err)
		return
	}
	c.JSON(200, gin.H{"manifests": result})
}
func (h *handlers) SetCreativeImagePreview(c *gin.Context, id string, _ SetCreativeImagePreviewParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.Preview)
}
func (h *handlers) ExportCreativeImageDocument(c *gin.Context, id string, _ ExportCreativeImageDocumentParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.Export)
}
