package creativecanvas

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type ImageExportParams struct {
	Width   int    `json:"output_width"`
	Height  int    `json:"output_height"`
	Format  string `json:"format"`
	Quality *int   `json:"quality,omitempty"`
	Matte   string `json:"matte_color,omitempty"`
}
type ImageExportBasedOn struct {
	SourceType  string               `json:"source_type"`
	DocumentID  string               `json:"document_id"`
	Revision    creativeops.Revision `json:"document_revision"`
	ContentID   string               `json:"content_revision_id"`
	Params      ImageExportParams    `json:"export_params"`
	Fingerprint string               `json:"fingerprint"`
}

func imageExportOf(n Node) (ImageExportBasedOn, bool) {
	if n.TypeKey != exportImageTypeKey || n.ContentRevisionID == nil {
		return ImageExportBasedOn{}, false
	}
	var cfg struct {
		BasedOn ImageExportBasedOn `json:"based_on"`
	}
	if json.Unmarshal(n.Config, &cfg) != nil {
		return ImageExportBasedOn{}, false
	}
	b := cfg.BasedOn
	return b, b.SourceType == "layered_image" && b.DocumentID != "" && b.ContentID == *n.ContentRevisionID
}

type ImageExportPlaced struct {
	NodeID       string               `json:"node_id"`
	ChangeID     string               `json:"change_id"`
	RevisionID   string               `json:"content_revision_id"`
	DataRevision creativeops.Revision `json:"data_revision"`
}

func placementResult(id, content string, r ChangeResult) (ImageExportPlaced, error) {
	for _, obj := range r.ObjectResults {
		if obj.ID == id && obj.Kind == "node" {
			return ImageExportPlaced{id, r.ChangeID, content, obj.DataRevision}, nil
		}
	}
	return ImageExportPlaced{}, ErrGraphIntegrity
}
func PlaceImageExportInTx(ctx context.Context, tx store.TxAccountScope, target creativestaging.ImageExportTarget, staged creativestaging.Staged, b ImageExportBasedOn, title, operation string) (ImageExportPlaced, error) {
	c, err := lockCanvas(ctx, tx, target.CanvasID, true)
	if err != nil {
		return ImageExportPlaced{}, err
	}
	g, ids, err := loadGraph(ctx, tx, c.ID)
	if err != nil {
		return ImageExportPlaced{}, err
	}
	source, ok := g.Nodes[target.DocumentNodeID]
	if !ok || source.DocumentID == nil || *source.DocumentID != target.DocumentID || source.TypeKey != "core.layered_image" {
		return ImageExportPlaced{}, ErrNotFound
	}
	x, y := exportOrigin(g, source, []SceneExportRow{{Aspect: float64(target.OutputWidth) / float64(target.OutputHeight), Images: []SceneExportImage{{}}}})
	id := "cwnode_" + uuid.NewString()
	reads := make([]ObjectRead, 0, len(g.Nodes))
	for n := range g.Nodes {
		ident := ids[n]
		reads = append(reads, ObjectRead{Kind: "node", ID: n, PlacementRevision: ident.P, DataRevision: ident.D})
	}
	in := BatchInput{CanvasID: c.ID, ExpectedTopologyRevision: c.TopologyRevision, ReadSet: reads, Actions: []Action{
		{Type: "add_node", NodeID: id, TypeKey: "core.image", Title: title, ParentID: source.ParentID, X: x, Y: y, Config: map[string]any{exportBasedOnKey: b}},
		{Type: "fill_from_upload", NodeID: id, UploadID: staged.UploadID},
	}}
	r, err := applyBatchAs(ctx, tx, in, operation, creativedocument.Photographer, map[string]creativestaging.Staged{staged.UploadID: staged})
	if err != nil {
		return ImageExportPlaced{}, err
	}
	return placementResult(id, staged.ContentRevisionID, r)
}

// FreezeImageWritebackInTx snapshots the exact data and content the
// photographer is asked to replace. A prior export from this same document
// can be refreshed, but an unrelated replacement is never a valid source.
func FreezeImageWritebackInTx(ctx context.Context, tx store.TxAccountScope, canvasID, nodeID, documentID, initial string) (string, creativeops.Revision, error) {
	if _, err := lockCanvas(ctx, tx, canvasID, true); err != nil {
		return "", 0, err
	}
	n, err := scanNode(tx.QueryRowForUpdate(ctx, "creative_nodes", nodeColumns, "id=$2 AND canvas_id=$3", nodeID, canvasID))
	if err != nil {
		return "", 0, err
	}
	if n.TypeKey != MediaTypeKey("image") || n.TypeVersion != 1 || n.ContentRevisionID == nil || n.ActiveExecutionID != nil {
		return "", 0, ErrVersionConflict
	}
	if *n.ContentRevisionID != initial {
		prior, ok := imageExportOf(n)
		if !ok || prior.DocumentID != documentID {
			return "", 0, ErrVersionConflict
		}
	}
	return *n.ContentRevisionID, n.DataRevision, nil
}

func WritebackImageExportInTx(ctx context.Context, target *ImageEditTarget, initial string, staged creativestaging.Staged, revision creativecontent.Revision, b ImageExportBasedOn, operation string) (ImageExportPlaced, error) {
	if target.source != initial {
		n, err := scanNode(target.tx.QueryRow(ctx, "creative_nodes", nodeColumns, "id=$2", target.nodeID))
		if err != nil {
			return ImageExportPlaced{}, err
		}
		prior, ok := imageExportOf(n)
		if !ok || prior.DocumentID != b.DocumentID {
			return ImageExportPlaced{}, ErrImageEditSourceChanged
		}
	}
	provenance, err := json.Marshal(b)
	if err != nil {
		return ImageExportPlaced{}, err
	}
	_, r, err := target.apply(ctx, revision, provenance, operation, &b)
	if err != nil {
		return ImageExportPlaced{}, err
	}
	out, err := placementResult(target.nodeID, revision.ID, r)
	if err != nil {
		return out, err
	}
	return out, creativestaging.Place(ctx, target.tx, staged, r.ChangeID, target.nodeID, int64(out.DataRevision))
}
