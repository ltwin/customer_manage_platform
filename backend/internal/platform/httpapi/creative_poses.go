package httpapi

import (
	"github.com/gin-gonic/gin"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
)

func (h *handlers) CreateCreativePose(c *gin.Context, _ CreateCreativePoseParams) {
	h.creativeWrite(c, "", "", creativescene.SavePoseToLibrary)
}

func (h *handlers) SaveCreativePoseRevision(c *gin.Context, id string, _ SaveCreativePoseRevisionParams) {
	h.creativeWrite(c, "asset_id", id, creativescene.SavePoseRevision)
}
