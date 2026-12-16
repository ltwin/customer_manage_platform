package httpapi

import (
	"github.com/gin-gonic/gin"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

func (h *handlers) CreateCreativeImageInput(c *gin.Context, id string, _ CreateCreativeImageInputParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.CreateEditInput)
}

func (h *handlers) CreateCreativeImageProtection(c *gin.Context, id string, _ CreateCreativeImageProtectionParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.ProtectStroke)
}

func (h *handlers) CreateCreativeImageRunDecision(c *gin.Context, id string, _ CreateCreativeImageRunDecisionParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.DecideRun)
}
