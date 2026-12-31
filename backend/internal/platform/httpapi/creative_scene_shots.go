package httpapi

import (
	"encoding/json"

	"github.com/gin-gonic/gin"
	doc "github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func scopeShot(c *gin.Context, id, shot string, generation int) bool {
	target := doc.SceneTarget{DocumentID: id, ShotID: shot, Generation: generation}
	if !target.Valid() {
		creativeError(c, creativeops.ErrValidation)
		return false
	}
	c.Request = c.Request.WithContext(doc.WithSceneShot(c.Request.Context(), target))
	return true
}

func (h *handlers) ListCreativeSceneShots(c *gin.Context, id string) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	creativeRead(c, func() (doc.SceneCatalog, error) { return doc.ListShots(c.Request.Context(), scope, id) })
}
func (h *handlers) ChangeCreativeSceneShots(c *gin.Context, id string, _ ChangeCreativeSceneShotsParams) {
	h.creativeWrite(c, "document_id", id, doc.ChangeShots)
}
func (h *handlers) GetCreativeSceneShot(c *gin.Context, id, shot string, p GetCreativeSceneShotParams) {
	scope, ok := h.creativeScope(c)
	if !ok || !scopeShot(c, id, shot, 0) {
		return
	}
	creativeRead(c, func() (json.RawMessage, error) {
		var n int64
		if p.Revision != nil {
			r, err := parseRevision(*p.Revision)
			if err != nil {
				return nil, err
			}
			n = r
		}
		return doc.ReadSceneVersion(c.Request.Context(), scope, id, n)
	})
}
func (h *handlers) CommandCreativeSceneShot(c *gin.Context, id, shot string, p CommandCreativeSceneShotParams) {
	if p.Generation < 1 {
		creativeError(c, creativeops.ErrValidation)
		return
	}
	if !scopeShot(c, id, shot, p.Generation) {
		return
	}
	h.creativeWrite(c, "document_id", id, doc.Command)
}
func (h *handlers) ListCreativeSceneShotRevisions(c *gin.Context, id, shot string, p ListCreativeSceneShotRevisionsParams) {
	if !scopeShot(c, id, shot, 0) {
		return
	}
	h.ListCreativeDocumentRevisions(c, id, ListCreativeDocumentRevisionsParams{Limit: p.Limit, Cursor: p.Cursor, RunId: p.RunId, SinceRevision: p.SinceRevision})
}
func (h *handlers) GetCreativeSceneShotRevision(c *gin.Context, id, shot string, revision CreativeRevision) {
	if !scopeShot(c, id, shot, 0) {
		return
	}
	h.GetCreativeDocumentRevision(c, id, revision, GetCreativeDocumentRevisionParams{})
}
func (h *handlers) GetCreativeSceneShotPreview(c *gin.Context, id, shot string, revision CreativeRevision) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	creativeRead(c, func() (doc.ShotPreview, error) {
		n, err := parseRevision(revision)
		if err != nil {
			return doc.ShotPreview{}, err
		}
		return doc.ReadShotPreview(c.Request.Context(), scope, id, shot, n)
	})
}
func (h *handlers) GetCreativeSceneShotRunChanges(c *gin.Context, id, shot string, p GetCreativeSceneShotRunChangesParams) {
	if !scopeShot(c, id, shot, 0) {
		return
	}
	h.GetCreativeSceneRunChanges(c, id, GetCreativeSceneRunChangesParams{RunId: p.RunId})
}
func (h *handlers) ListCreativeSceneShotJobs(c *gin.Context, id, shot string) {
	if !scopeShot(c, id, shot, 0) {
		return
	}
	h.ListCreativeSceneJobs(c, id)
}
