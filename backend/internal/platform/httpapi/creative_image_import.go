package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func (h *handlers) ImportCreativeImageSource(c *gin.Context, id string, p ImportCreativeImageSourceParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	svc, ok := h.mediaService(c)
	if !ok {
		return
	}
	if c.Request.ContentLength > creativeimagedoc.MaxSourceBytes {
		creativeMediaError(c, creativemedia.ErrSizeLimit)
		return
	}
	revision := ""
	if p.RevisionId != nil {
		revision = *p.RevisionId
		if revision == "" || len(revision) > 256 {
			creativeError(c, creativeops.ErrValidation)
			return
		}
	} else if c.ContentType() != "application/octet-stream" {
		creativeMediaError(c, creativemedia.ErrUnsupported)
		return
	}
	body := http.MaxBytesReader(c.Writer, c.Request.Body, creativeimagedoc.MaxSourceBytes+1)
	ready, err := (creativeimagedoc.TileUploads{Media: svc}).ImportSource(c.Request.Context(), scope, id, p.PixelDigest, revision, body)
	if err != nil {
		creativeError(c, err)
		return
	}
	status := "fallback"
	if ready {
		status = "ready"
	}
	c.JSON(http.StatusOK, gin.H{"status": status})
}
