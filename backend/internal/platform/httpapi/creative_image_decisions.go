package httpapi

import (
	"github.com/gin-gonic/gin"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

func (h *handlers) CreateCreativeImageInput(c *gin.Context, id string, _ CreateCreativeImageInputParams) {
	h.creativeWrite(c, "document_id", id, (creativeimagedoc.TileUploads{Media: h.creativeMedia}).CreateEditInput)
}

func (h *handlers) CreateCreativeImageProtection(c *gin.Context, id string, _ CreateCreativeImageProtectionParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.ProtectStroke)
}

func (h *handlers) CreateCreativeImageRunDecision(c *gin.Context, id string, _ CreateCreativeImageRunDecisionParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.DecideRun)
}

func (h *handlers) CreateCreativeImageResolutionStart(c *gin.Context, id string, _ CreateCreativeImageResolutionStartParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.StartResolution)
}

func (h *handlers) GetCreativeImageResolution(c *gin.Context, id, rid string, _ GetCreativeImageResolutionParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	creativeRead(c, func() (creativeimagedoc.ResolutionView, error) {
		return creativeimagedoc.ReadResolution(c.Request.Context(), scope, id, rid)
	})
}

func (h *handlers) CreateCreativeImageResolutionDecision(c *gin.Context, id, rid string, _ CreateCreativeImageResolutionDecisionParams) {
	svc := creativeimagedoc.TileUploads{Media: h.creativeMedia}
	h.creativeWriteTargets(c, map[string]string{"document_id": id, "resolution_id": rid}, svc.DecideResolution)
}
