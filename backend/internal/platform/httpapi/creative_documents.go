package httpapi

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/oapi-codegen/nullable"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func imageReaderCapability(c *gin.Context) {
	c.Request = c.Request.WithContext(creativeimagedoc.WithReader(c.Request.Context(), c.Query("image_render")))
	c.Next()
}

func registerCreativeDocuments(r *gin.RouterGroup, h *handlers) {
	w := ServerInterfaceWrapper{Handler: h, ErrorHandler: func(c *gin.Context, _ error, status int) {
		abortError(c, status, CodeValidationFailed, "请求参数不合法")
	}}

	r.POST("/creative/image-jobs/claim", w.ClaimCreativeImageJob)
	r.POST("/creative/image-jobs/:job_id/lease", w.LeaseCreativeImageJob)
	r.POST("/creative/image-jobs/:job_id/complete", w.CompleteCreativeImageJob)
	r.GET("/creative/documents/:id/paint-source", imageReaderCapability, w.GetCreativeImagePaintSource)
	r.GET("/creative/documents/:id/image-jobs", w.ListCreativeImageJobs)
	r.POST("/creative/image-tiles/lookup", w.LookupCreativeImageTiles)
	r.POST("/creative/documents/:id/image-import", w.ImportCreativeImageSource)
	r.POST("/creative/image-tiles/read-tickets", w.IssueCreativeImageTileTickets)
	r.POST("/creative/image-tiles/uploads", w.CreateCreativeImageTileUploads)
	r.POST("/creative/image-tiles/uploads/complete", w.CompleteCreativeImageTileUploads)
	r.POST("/creative/image-manifests", w.CreateCreativeImageManifest)
	r.POST("/creative/image-manifests/batch-get", w.ReadCreativeImageManifests)
	r.POST("/creative/documents/:id/image-inputs", imageReaderCapability, w.CreateCreativeImageInput)
	r.POST("/creative/documents/:id/image-resolutions", imageReaderCapability, w.CreateCreativeImageResolutionStart)
	r.GET("/creative/documents/:id/image-resolutions/:resolution_id", imageReaderCapability, w.GetCreativeImageResolution)
	r.POST("/creative/documents/:id/image-resolutions/:resolution_id/decisions", imageReaderCapability, w.CreateCreativeImageResolutionDecision)
	r.POST("/creative/documents/:id/image-run-decisions", imageReaderCapability, w.CreateCreativeImageRunDecision)
	r.POST("/creative/documents/:id/image-protections", imageReaderCapability, w.CreateCreativeImageProtection)
	r.POST("/creative/documents/:id/image-preview", imageReaderCapability, w.SetCreativeImagePreview)
	r.POST("/creative/documents/:id/image-exports", imageReaderCapability, w.ExportCreativeImageDocument)
	r.GET("/creative/documents", w.ListCreativeDocuments)
	r.GET("/creative/documents/:id", imageReaderCapability, w.GetCreativeDocument)
	r.POST("/creative/documents/:id/commands", imageReaderCapability, w.CommandCreativeDocument)
	r.POST("/creative/documents/:id/trash", w.TrashCreativeDocument)
	r.POST("/creative/documents/:id/untrash", w.UntrashCreativeDocument)
	r.POST("/creative/documents/:id/purge", w.PurgeCreativeDocument)
	r.GET("/creative/documents/:id/revisions", w.ListCreativeDocumentRevisions)
	r.GET("/creative/documents/:id/revisions/:revision", imageReaderCapability, w.GetCreativeDocumentRevision)
	r.GET("/creative/documents/:id/conversation", w.GetCreativeDocumentConversation)
	shots := r.Group("/creative/documents/:id/scene-shots")
	shots.GET("", w.ListCreativeSceneShots)
	shots.POST("", w.ChangeCreativeSceneShots)
	shots.GET("/:shot_id", w.GetCreativeSceneShot)
	shots.POST("/:shot_id/commands", w.CommandCreativeSceneShot)
	shots.GET("/:shot_id/revisions", w.ListCreativeSceneShotRevisions)
	shots.GET("/:shot_id/revisions/:revision", w.GetCreativeSceneShotRevision)
	shots.GET("/:shot_id/revisions/:revision/preview", w.GetCreativeSceneShotPreview)
	shots.GET("/:shot_id/run-changes", w.GetCreativeSceneShotRunChanges)
	shots.GET("/:shot_id/scene-jobs", w.ListCreativeSceneShotJobs)
	r.GET("/creative/documents/:id/scene-jobs", w.ListCreativeSceneJobs)
	r.GET("/creative/documents/:id/run-changes", imageReaderCapability, w.GetCreativeSceneRunChanges)
	r.POST("/creative/documents/:id/scene-exports", w.ExportCreativeSceneShots)
	r.POST("/creative/scene-jobs/claim", w.ClaimCreativeSceneJob)
	r.POST("/creative/scene-jobs/:job_id/lease", w.LeaseCreativeSceneJob)
	r.POST("/creative/scene-jobs/:job_id/complete", w.CompleteCreativeSceneJob)
}

// Document writes go through creativeWrite, which puts the path id into the
// payload so it is part of the idempotency hash.

func (h *handlers) GetCreativeImagePaintSource(c *gin.Context, id string, p GetCreativeImagePaintSourceParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	rev, err := parseRevision(p.Revision)
	if err != nil {
		creativeError(c, err)
		return
	}
	face := "image"
	if p.Face != nil {
		face = string(*p.Face)
	}
	if face != "image" && face != "mask" || p.LayerId == "" {
		creativeError(c, creativeops.ErrValidation)
		return
	}
	setNoStore(c)
	var features []string
	if values, ok := c.GetQueryArray("brush_features"); ok {
		if len(values) != 1 || values[0] == "" || p.BrushFeatures == nil || len(*p.BrushFeatures) == 0 {
			creativeError(c, creativeops.ErrValidation)
			return
		}
		for _, feature := range *p.BrushFeatures {
			features = append(features, string(feature))
		}
	}
	out, err := creativeimagedoc.ReadPaintSource(c.Request.Context(), scope, id, rev, p.LayerId, face, features...)
	if err != nil {
		creativeError(c, err)
		return
	}
	c.JSON(200, out)
}

func (h *handlers) GetCreativeDocument(c *gin.Context, id string, _ GetCreativeDocumentParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	creativeRead(c, func() (json.RawMessage, error) {
		return creativedocument.Read(c.Request.Context(), scope, id)
	})
}

func (h *handlers) CommandCreativeDocument(c *gin.Context, id string, _ CommandCreativeDocumentParams) {
	h.creativeWrite(c, "document_id", id, (creativeimagedoc.TileUploads{Media: h.creativeMedia}).Command)
}

func (h *handlers) TrashCreativeDocument(c *gin.Context, id string, _ TrashCreativeDocumentParams) {
	h.creativeWrite(c, "document_id", id, creativedocument.Trash)
}

func (h *handlers) UntrashCreativeDocument(c *gin.Context, id string, _ UntrashCreativeDocumentParams) {
	h.creativeWrite(c, "document_id", id, creativedocument.Untrash)
}

func (h *handlers) PurgeCreativeDocument(c *gin.Context, id string, _ PurgeCreativeDocumentParams) {
	h.creativeWrite(c, "document_id", id, creativedocument.Purge)
}

func (h *handlers) ListCreativeDocuments(c *gin.Context, p ListCreativeDocumentsParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	q := creativedocument.ListQuery{Type: valueOf(p.Type), Q: valueOf(p.Q), Trashed: valueOf(p.Trashed), Cursor: valueOf(p.Cursor)}
	if p.Limit != nil {
		if *p.Limit < 1 {
			creativeError(c, creativeops.Explain(creativeops.ErrValidation, "limit 必须在 1 到 50 之间"))
			return
		}
		q.Limit = *p.Limit
	}
	creativeRead(c, func() (creativedocument.ListPage, error) {
		return creativedocument.List(c.Request.Context(), scope, q)
	})
}

func (h *handlers) ListCreativeDocumentRevisions(c *gin.Context, id string, p ListCreativeDocumentRevisionsParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	q := creativedocument.RevisionQuery{RunID: valueOf(p.RunId), Cursor: valueOf(p.Cursor)}
	if p.Limit != nil {
		if *p.Limit < 1 {
			creativeError(c, creativeops.Explain(creativeops.ErrValidation, "limit 必须在 1 到 100 之间"))
			return
		}
		q.Limit = *p.Limit
	}
	if p.SinceRevision != nil {
		since, err := parseRevision(*p.SinceRevision)
		if err != nil {
			creativeError(c, err)
			return
		}
		q.SinceRevision = since
	}
	creativeRead(c, func() (creativedocument.RevisionPage, error) {
		return creativedocument.ListRevisions(c.Request.Context(), scope, id, q)
	})
}

func (h *handlers) GetCreativeDocumentRevision(c *gin.Context, id string, revision CreativeRevision, p GetCreativeDocumentRevisionParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	n, err := parseRevision(revision)
	if err != nil {
		creativeError(c, err)
		return
	}
	var units []string
	if p.Units != nil {
		units = strings.Split(*p.Units, ",")
	}
	creativeRead(c, func() (json.RawMessage, error) {
		return creativedocument.ReadRevision(c.Request.Context(), scope, id, n, units)
	})
}

func (h *handlers) GetCreativeDocumentConversation(c *gin.Context, id string, p GetCreativeDocumentConversationParams) {
	scope, ok := h.creativeScope(c)
	if !ok {
		return
	}
	creativeRead(c, func() (CreativeDocumentConversation, error) {
		conversation, err := creativedocument.ReadConversation(c.Request.Context(), scope, id, p.CanvasId)
		out := CreativeDocumentConversation{ConversationId: nullable.NewNullNullable[string]()}
		if conversation != nil {
			out.ConversationId = nullable.NewNullableWithValue(*conversation)
		}
		return out, err
	})
}

func valueOf[T any](p *T) T {
	var zero T
	if p == nil {
		return zero
	}
	return *p
}

func parseRevision(s string) (int64, error) {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 1 || strconv.FormatInt(n, 10) != s {
		return 0, creativeops.Explain(creativeops.ErrValidation, "修订号 %q 不合法", s)
	}
	return n, nil
}

func revisionOrNull(r *creativeops.Revision) nullable.Nullable[CreativeRevision] {
	if r == nil {
		return nullable.NewNullNullable[CreativeRevision]()
	}
	return nullable.NewNullableWithValue(strconv.FormatInt(int64(*r), 10))
}

// creativeDocumentError maps document errors, including those a canvas
// add_node meets when it creates or places a document.
// abortFieldError answers with details.field when err names one, and
// without details otherwise.
func abortFieldError(c *gin.Context, status int, code, message string, err error) {
	var field *creativeops.FieldError
	if !errors.As(err, &field) {
		abortError(c, status, code, message)
		return
	}
	d := CreativeFieldDetails{Field: field.Field()}
	if field.ContentRevisionID != "" {
		d.ContentRevisionId = &field.ContentRevisionID
	}
	if field.Reason != "" {
		d.Reason = &field.Reason
	}
	var details ErrorDetails
	if e := details.FromCreativeFieldDetails(d); e != nil {
		abortError(c, 500, CodeInternal, "内部错误")
		return
	}
	abortErrorWithTypedDetails(c, status, code, message, details)
}

func materialEntryError(c *gin.Context, e *creativeimagedoc.MaterialError) bool {
	status, code := 400, CodeValidationFailed
	switch {
	case errors.Is(e, creativecontent.ErrUsageDenied):
		status, code = 403, "creative_usage_denied"
	case errors.Is(e, creativecontent.ErrNotFound):
		status, code = 404, CodeNotFound
	case !errors.Is(e, creativeops.ErrValidation):
		return false
	}
	var details ErrorDetails
	if err := details.FromCreativeImageMaterialEntryDetails(CreativeImageMaterialEntryDetails{EntryIndex: e.Index}); err != nil {
		abortError(c, 500, CodeInternal, "内部错误")
	} else {
		abortErrorWithTypedDetails(c, status, code, e.Error()+"，请重新选择", details)
	}
	return true
}

func creativeDocumentError(c *gin.Context, err error) bool {
	var entry *creativeimagedoc.MaterialError
	if errors.As(err, &entry) && materialEntryError(c, entry) {
		return true
	}
	var conflict *creativedocument.ConflictError
	var limit *creativedocument.LimitError
	var empty *creativescene.SlotEmptyError
	var poses *creativescene.PoseIncompatibleError
	var upload *creativescene.UploadUnavailableError
	switch {
	case errors.Is(err, creativeimagedoc.ErrEvidenceExpired):
		var details ErrorDetails
		if e := details.FromCreativeImageEvidenceExpiredDetails(CreativeImageEvidenceExpiredDetails{EvidenceExpired: true}); e != nil {
			abortError(c, 500, CodeInternal, "内部错误")
			return true
		}
		abortErrorWithTypedDetails(c, 409, "image_resolution_stale", "笔迹暂存已过期，请重新暂存", details)
	case errors.Is(err, creativeimagedoc.ErrResolutionStale):
		abortError(c, 409, "image_resolution_stale", "图层、笔迹或授权已变化，请保留草稿并重新核对")
	case errors.Is(err, creativeimagedoc.ErrReaderUpgrade):
		abortError(c, 426, "image_reader_upgrade", "此修订包含新版图层功能，请保留本地草稿并刷新编辑器")
	case errors.As(err, &poses):
		var details ErrorDetails
		if e := details.FromCreativePoseIncompatibleDetails(poseDetails(poses)); e != nil {
			abortError(c, 500, CodeInternal, "内部错误")
			return true
		}
		abortErrorWithTypedDetails(c, 400, CodeValidationFailed, poses.PublicMessage(), details)
	case errors.As(err, &conflict):
		details := CreativeDocumentConflictDetails{Conflicts: make([]CreativeDocumentConflict, 0, len(conflict.Conflicts))}
		for _, x := range conflict.Conflicts {
			details.Conflicts = append(details.Conflicts, CreativeDocumentConflict{Unit: x.Unit, ExpectedRev: revisionOrNull(x.ExpectedRev), CurrentRev: revisionOrNull(x.CurrentRev)})
		}
		var union ErrorDetails
		if e := union.FromCreativeDocumentConflictDetails(details); e != nil {
			abortError(c, 500, CodeInternal, "内部错误")
			return true
		}
		abortErrorWithTypedDetails(c, 409, "creative_document_conflict", "文档已被修改", union)
	case errors.Is(err, creativestaging.ErrUnavailable):
		abortError(c, 409, "creative_upload_unavailable", "暂存图片不可用，请重新上传")
	case errors.Is(err, creativedocument.ErrShotReadOnly):
		abortError(c, 409, "creative_state_conflict", "分镜当前只读，请保留编辑后重试")
	case errors.Is(err, creativedocument.ErrTrashed):
		abortError(c, 409, "creative_state_conflict", "文档在回收站，请先恢复")
	case errors.Is(err, creativedocument.ErrNotTrashed):
		abortError(c, 409, "creative_state_conflict", "只能彻底删除回收站中的文档")
	case errors.As(err, &limit):
		var details ErrorDetails
		if e := details.FromCreativeLimitDetails(CreativeLimitDetails{Limit: limit.Limit}); e != nil {
			abortError(c, 500, CodeInternal, "内部错误")
			return true
		}
		abortErrorWithTypedDetails(c, 413, "creative_size_limit", limit.Message, details)
	case errors.Is(err, creativedocument.ErrSizeLimit):
		abortError(c, 413, "creative_size_limit", "文档超过大小上限")
	case errors.Is(err, creativedocument.ErrRevisionNotFound):
		abortError(c, 404, CodeNotFound, "修订不存在")
	case errors.Is(err, creativescene.ErrJobNotFound):
		abortError(c, 404, CodeNotFound, "任务不存在")
	// The host drops its work: the job was reclaimed, finished or cancelled, or
	// the run it belongs to may no longer write.
	case errors.Is(err, creativescene.ErrJobLeaseLost):
		abortError(c, 409, "creative_state_conflict", "任务已被回收或已结束，请丢弃这次的结果")
	case errors.Is(err, creativedocument.ErrNotFound):
		abortError(c, 404, CodeNotFound, "文档不存在")
	// Model failures never use 404 or creative_state_conflict: the editor reads
	// those as "the document is gone" and "the document is in the trash".
	case errors.As(err, &upload):
		var details ErrorDetails
		if e := details.FromCreativeUploadDetails(CreativeUploadDetails{UploadId: upload.UploadID}); e != nil {
			abortError(c, 500, CodeInternal, "内部错误")
			return true
		}
		abortErrorWithTypedDetails(c, 409, "creative_upload_unavailable", "上传已失效或已被使用，请重新上传", details)
	case errors.Is(err, creativescene.ErrUploadUnavailable):
		abortError(c, 409, "creative_upload_unavailable", "上传已失效或已被使用，请重新上传")
	case errors.Is(err, creativescene.ErrModelUnavailable):
		abortFieldError(c, 400, "creative_model_unavailable", "引用的模型不可用，请重新读取场景", err)
	case errors.Is(err, creativescene.ErrImageUnavailable):
		abortFieldError(c, 400, "creative_image_unavailable", "引用的图片不可用", err)
	case errors.Is(err, creativescene.ErrHDRIUnavailable):
		abortFieldError(c, 400, "creative_hdri_unavailable", "引用的 HDRI 不可用", err)
	case errors.As(err, &empty):
		var details ErrorDetails
		if e := details.FromCreativeMaterialSlotDetails(CreativeMaterialSlotDetails{ObjectId: empty.ObjectID, SlotId: empty.SlotID}); e != nil {
			abortError(c, 500, CodeInternal, "内部错误")
			return true
		}
		abortErrorWithTypedDetails(c, 400, "creative_material_slot_empty", empty.PublicMessage(), details)
	default:
		return false
	}
	return true
}

func poseDetails(e *creativescene.PoseIncompatibleError) CreativePoseIncompatibleDetails {
	d := CreativePoseIncompatibleDetails{Field: e.Field}
	for _, x := range e.Incompatible {
		d.Incompatible = append(d.Incompatible, struct {
			Key      string `json:"key"`
			ObjectId string `json:"object_id"`
		}{Key: x.Key, ObjectId: x.ObjectID})
	}
	return d
}
