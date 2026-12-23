package creativecanvas

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// ErrTargetChanged reports a classifiable binding conflict so the media
// coordinator can turn the publication into a candidate instead of failing.
var ErrTargetChanged = errors.New("creative node target changed")

// NodeTarget is the canvas-side publication target of an upload.
type NodeTarget struct {
	CanvasID             string               `json:"canvas_id"`
	NodeID               string               `json:"node_id"`
	ExpectedDataRevision creativeops.Revision `json:"expected_data_revision"`
	// ChangeGroupID 让绑定与创建该节点的批量命令同组，一次撤销整批。
	ChangeGroupID string `json:"change_group_id,omitempty"`
	// Title 在节点标题为空时补上（上传文件名）。
	Title string `json:"-"`
}

// ValidateNodeTargetInTx locks the project/canvas and checks the node can
// still receive media of the given kind at the expected data revision.
// The caller must already hold library-side locks when it needs them.
func ValidateNodeTargetInTx(ctx context.Context, tx store.TxAccountScope, t NodeTarget, kind string) error {
	if t.CanvasID == "" || !validNodeID(t.NodeID) || t.ExpectedDataRevision < 1 || !creativecontent.IsMediaKind(kind) {
		return creativeops.ErrValidation
	}
	_, err := lockCanvas(ctx, tx, t.CanvasID, true)
	if errors.Is(err, ErrArchived) || errors.Is(err, ErrNotFound) {
		return ErrTargetChanged
	}
	if err != nil {
		return err
	}
	n, err := scanNode(tx.QueryRowForUpdate(ctx, "creative_nodes", nodeColumns, "id=$2 AND canvas_id=$3", t.NodeID, t.CanvasID))
	if errors.Is(err, ErrNotFound) {
		return ErrTargetChanged
	}
	if err != nil {
		return err
	}
	if n.TypeKey != MediaTypeKey(kind) || n.TypeVersion != 1 || n.DataRevision != t.ExpectedDataRevision || n.ActiveExecutionID != nil {
		return ErrTargetChanged
	}
	return nil
}

// BindNodeRevisionInTx installs an already retained media revision as the
// node's content, recording a reversible change under the caller's operation.
func BindNodeRevisionInTx(ctx context.Context, tx store.TxAccountScope, t NodeTarget, r creativecontent.Revision, operation string) (ChangeResult, error) {
	if err := ValidateNodeTargetInTx(ctx, tx, t, r.Kind); err != nil {
		return ChangeResult{}, err
	}
	c, err := lockCanvas(ctx, tx, t.CanvasID, true)
	if err != nil {
		return ChangeResult{}, err
	}
	before, ids, err := loadGraph(ctx, tx, c.ID)
	if err != nil {
		return ChangeResult{}, err
	}
	after := cloneGraph(before)
	n := after.Nodes[t.NodeID]
	n.ContentID = &r.ContentID
	n.ContentRevisionID = &r.ID
	if err = manualVersion(ctx, tx, &after, &n, r, "upload"); err != nil {
		return ChangeResult{}, err
	}
	if strings.TrimSpace(n.Title) == "" {
		n.Title = t.Title
	}
	fitMediaSize(&n, r)
	after.Nodes[n.ID] = n
	changes, err := planChanges(before, after, ids)
	if err != nil {
		return ChangeResult{}, err
	}
	return persistGraph(ctx, tx, c, before, after, ids, changes, operation, newChangeID(), t.ChangeGroupID, "", nil, nil)
}

// SaveNodeInput saves a node's current content into the personal library.
type SaveNodeInput struct {
	ExpectedDocumentRevision creativeops.Revision         `json:"expected_document_revision,omitempty"`
	CanvasID                 string                       `json:"canvas_id"`
	NodeID                   string                       `json:"node_id"`
	ExpectedDataRevision     creativeops.Revision         `json:"expected_data_revision"`
	Target                   creativelibrary.ImportTarget `json:"target"`
}

// SaveNodeToLibrary fixes the node's current revision as an asset; the same
// revision saved again only gains classification. Library
// root, then project/canvas, then content: the shared lock order.
func SaveNodeToLibrary(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return run(ctx, scope, "library.create_asset_from_node", c, func(v SaveNodeInput) error {
		if v.CanvasID == "" || !validNodeID(v.NodeID) || v.ExpectedDataRevision < 1 || strings.TrimSpace(v.Target.Title) == "" || utf8.RuneCountInString(v.Target.Title) > 200 {
			return creativeops.ErrValidation
		}
		return creativelibrary.ValidateImportTarget(v.Target)
	}, func(ctx context.Context, tx store.TxAccountScope, v SaveNodeInput) (creativeops.Outcome, error) {
		if err := creativelibrary.ValidateImportTargetInTx(ctx, tx, v.Target); err != nil {
			return creativeops.Outcome{}, err
		}
		if _, err := lockCanvas(ctx, tx, v.CanvasID, false); err != nil {
			return creativeops.Outcome{}, err
		}
		n, err := scanNode(tx.QueryRow(ctx, "creative_nodes", nodeColumns, "id=$2 AND canvas_id=$3", v.NodeID, v.CanvasID))
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if d, ok := definition(n.TypeKey); !ok || !strings.HasPrefix(n.TypeKey, "core.") || n.TypeKey == "core.group" || d.SchemaVersion != n.TypeVersion {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		if n.DataRevision != v.ExpectedDataRevision {
			return creativeops.Outcome{}, ErrVersionConflict
		}
		if n.DocumentID != nil {
			return saveLibraryDocument(ctx, tx, n, v)
		}
		if n.ContentRevisionID == nil || v.ExpectedDocumentRevision != 0 {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		r, err := creativecontent.RequireUsable(ctx, tx, *n.ContentRevisionID, "display")
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if n.TypeKey != "core."+r.Kind {
			return creativeops.Outcome{}, creativecontent.ErrMissingRoot
		}
		result, err := creativelibrary.SaveRevisionInTx(ctx, tx, r, v.Target)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		status := 201
		if result.Reused {
			status = 200
		}
		return outcome(status, "asset", result.ID, result.Revision, result)
	})
}

// v6 标题和版本条悬浮在卡片外/内，内容区不再额外预留 74px。
// 真实媒体始终按当前宽度适配原始画幅；音频保持播放器布局。
func fitMediaSize(n *Node, r creativecontent.Revision) {
	if r.Kind != "image" && r.Kind != "video" {
		return
	}
	for _, m := range r.Media {
		if m.Role != "original" || m.Width == nil || m.Height == nil || *m.Width <= 0 || *m.Height <= 0 {
			continue
		}
		n.Height = n.Width * float64(*m.Height) / float64(*m.Width)
		// 图布局有 100000 的维度上限，超长媒体等比缩小。
		if n.Height > 100000 {
			n.Width *= 100000 / n.Height
			n.Height = 100000
		}
		return
	}
}
