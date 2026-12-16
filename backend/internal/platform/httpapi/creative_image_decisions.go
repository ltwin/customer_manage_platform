package httpapi

import (
	"github.com/gin-gonic/gin"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

func (h *handlers) CreateCreativeImageInput(c *gin.Context, id string, _ CreateCreativeImageInputParams) {
	h.creativeWrite(c, "document_id", id, creativeimagedoc.CreateEditInput)
}
