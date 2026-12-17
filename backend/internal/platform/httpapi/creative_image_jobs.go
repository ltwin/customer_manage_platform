package httpapi

import (
	"errors"

	"github.com/gin-gonic/gin"
	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

func (h *handlers) ClaimCreativeImageJob(c *gin.Context) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	var in creativeimagedoc.PageClaim
	if !readSmallJSON(c, &in) {
		return
	}
	job, err := creativeimagedoc.ClaimPage(c.Request.Context(), scope, in)
	if err != nil {
		creativeError(c, err)
		return
	}
	setNoStore(c)
	c.JSON(200, gin.H{"job": job})
}
func (h *handlers) ListCreativeImageJobs(c *gin.Context, id string) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	jobs, err := creativeimagedoc.ActivePages(c.Request.Context(), scope, id)
	if err != nil {
		creativeError(c, err)
		return
	}
	setNoStore(c)
	c.JSON(200, gin.H{"jobs": jobs})
}
func (h *handlers) LeaseCreativeImageJob(c *gin.Context, id string) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	var l creativeimagedoc.PageLease
	if !readSmallJSON(c, &l) {
		return
	}
	until, err := creativeimagedoc.RenewPage(c.Request.Context(), scope, id, l)
	if err != nil {
		imagePageError(c, err)
		return
	}
	setNoStore(c)
	c.JSON(200, gin.H{"lease_until": until})
}
func (h *handlers) CompleteCreativeImageJob(c *gin.Context, id string) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	var in creativeimagedoc.PageCompletion
	// A destructive crop can return two candidate roots per layer.
	if !readCreativeJSON(c, &in, 1<<20) {
		return
	}
	if creativeimagedoc.IsPreviewJob(id) {
		receipt, err := creativeimagedoc.CompletePreviewPage(c.Request.Context(), scope, id, in)
		if err != nil {
			imagePageError(c, err)
			return
		}
		setNoStore(c)
		c.JSON(200, receipt)
		return
	}
	agent, ok := h.agentService(c)
	if !ok {
		return
	}
	receipt, err := agent.CompleteImagePage(c.Request.Context(), scope, creativeimagedoc.TileUploads{Media: h.creativeMedia}, id, in)
	if err != nil {
		imagePageError(c, err)
		return
	}
	setNoStore(c)
	c.JSON(200, receipt)
}
func imagePageError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, creativeimagedoc.ErrPageLease):
		abortError(c, 409, "image_job_lease_lost", "图像任务已结束或已由其他页面接手")
	case errors.Is(err, creativeagent.ErrEgressRequired), errors.Is(err, creativeagent.ErrConsentRevoked):
		abortError(c, 403, "creative_access_denied", "图像任务授权已失效")
	default:
		creativeError(c, err)
	}
}
