//go:build cgprototype

package httpapi

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/realtime"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// CGAssistantRoutes exposes only the regular Agent endpoints on the prototype's
// private socket. The process provisions its own short-lived accounts.
func CGAssistantRoutes(db *store.Store, agent *creativeagent.Service, identity *auth.Service) http.Handler {
	h := &handlers{
		logger: slog.Default(), auth: identity, scopeFactory: db,
		now: time.Now, creativeAgent: agent, realtime: realtime.NewServer(db, realtime.Options{}),
	}
	r := gin.New()
	r.Use(gin.Recovery(), func(c *gin.Context) {
		c.Next()
		if c.Request.Context().Err() == nil && len(c.Errors) > 0 && !c.Writer.Written() {
			slog.Error("assistant request failed", "path", c.FullPath(), "err", c.Errors.Last().Err)
			abortError(c, http.StatusInternalServerError, "internal", "助手服务暂时无法完成这项操作")
		}
	})
	registerCreativeAgent(r.Group(""), h)
	return r
}
