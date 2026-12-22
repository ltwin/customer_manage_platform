package creativeimagedoc

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type PreviewInput struct {
	DocumentID string               `json:"document_id"`
	UploadID   string               `json:"upload_id"`
	Revision   creativeops.Revision `json:"rendered_revision"`
}

func Preview(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return prepareCommand(ctx, scope, c, "image_document.preview", "manual_write", func(tx store.TxAccountScope, in PreviewInput) (creativeops.Outcome, error) {
		cur, err := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if cur.Document.TrashedAt != nil || in.Revision < 1 || int64(in.Revision) > cur.Revision {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		if v, ok := ctx.Value(readerKey{}).(readerVersion); ok && v < compositeReader {
			source, err := creativedocument.ReadAtInTx(ctx, tx, in.DocumentID, TypeKey, int64(in.Revision))
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if err := (imageType{}).CheckReader(ctx, source.Content.Payload); err != nil {
				return creativeops.Outcome{}, err
			}
		}
		existing, applied, err := publishPreview(ctx, tx, in)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		return cmdOutcome(map[string]any{"applied": applied, "current_rendered_revision": creativeops.Revision(existing)})
	})
}

func publishPreview(ctx context.Context, tx store.TxAccountScope, in PreviewInput) (int64, bool, error) {
	staged, err := creativestaging.LockImagePreview(ctx, tx, in.UploadID, creativestaging.ImagePreviewTarget{DocumentID: in.DocumentID, RenderedRevision: in.Revision})
	if err != nil {
		return 0, false, err
	}
	if _, err := creativecontent.RequireUsable(ctx, tx, staged.ContentRevisionID, "display"); err != nil {
		return 0, false, err
	}
	existing, applied, err := tx.AdvanceImagePreview(ctx, in.DocumentID, int64(in.Revision), staged.ContentRevisionID)
	if err != nil {
		return 0, false, err
	}
	if err := creativestaging.Consume(ctx, tx, staged, in.DocumentID, int64(in.Revision)); err != nil {
		return 0, false, err
	}
	return existing, applied, nil
}

type ExportInput struct {
	creativecanvas.ImageExportParams
	DocumentID      string               `json:"document_id"`
	CanvasID        string               `json:"canvas_id"`
	NodeID          string               `json:"document_node_id"`
	Revision        creativeops.Revision `json:"document_revision"`
	UploadID        string               `json:"upload_id"`
	Mode            string               `json:"mode"`
	Title           string               `json:"title,omitempty"`
	Source          string               `json:"source_node_id,omitempty"`
	ExpectedContent string               `json:"expected_source_content_revision_id,omitempty"`
	ExpectedData    creativeops.Revision `json:"expected_data_revision,omitempty"`
}

var mattePattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func (in ExportInput) validate() error {
	if in.UploadID == "" {
		return creativeops.ErrValidation
	}
	return in.validateRecipe()
}

func (in ExportInput) validateRecipe() error {
	if in.CanvasID == "" || in.NodeID == "" || in.Revision < 1 || !validDimensions(in.Width, in.Height) || utf8.RuneCountInString(in.Title) > 200 {
		return creativeops.ErrValidation
	}
	if in.Mode != "new_node" && in.Mode != "writeback_source" {
		return creativeops.ErrValidation
	}
	if in.Format != "png" && in.Format != "jpeg" && in.Format != "webp" {
		return creativeops.ErrValidation
	}
	if in.Quality != nil && (*in.Quality < 1 || *in.Quality > 100 || in.Format == "png") {
		return creativeops.ErrValidation
	}
	if in.Matte != "" && (in.Format != "jpeg" || !mattePattern.MatchString(in.Matte)) {
		return creativeops.ErrValidation
	}
	return nil
}

func Export(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return prepareCommand(ctx, scope, c, "image_document.export", "manual_write", func(tx store.TxAccountScope, in ExportInput) (creativeops.Outcome, error) {
		return exportInTx(ctx, tx, in, c.OperationID, in.target())
	})
}

func exportInTx(ctx context.Context, tx store.TxAccountScope, in ExportInput, operation string, target creativestaging.ImageExportTarget) (creativeops.Outcome, error) {
	if err := in.validate(); err != nil {
		return creativeops.Outcome{}, err
	}
	if err := creativecanvas.ValidateImageExportTargetInTx(ctx, tx, target); err != nil {
		return creativeops.Outcome{}, err
	}
	cur, err := creativedocument.ReadAtInTx(ctx, tx, in.DocumentID, TypeKey, int64(in.Revision))
	if err != nil {
		return creativeops.Outcome{}, err
	}
	d, err := decodeState(cur.Content.Payload)
	if err != nil || len(d.Layers) == 0 {
		return creativeops.Outcome{}, creativeops.ErrValidation
	}
	if err := d.checkReader(ctx); err != nil {
		return creativeops.Outcome{}, err
	}
	var edit *creativecanvas.ImageEditTarget
	if in.Mode == "writeback_source" {
		if d.Origin == nil || in.Source != d.Origin.NodeID || in.CanvasID != d.Origin.CanvasID {
			return creativeops.Outcome{}, creativecanvas.ErrVersionConflict
		}
		edit, err = creativecanvas.PrepareImageEditInTx(ctx, tx, creativecanvas.NodeTarget{CanvasID: in.CanvasID, NodeID: in.Source, ExpectedDataRevision: in.ExpectedData}, in.ExpectedContent)
		if errors.Is(err, creativecanvas.ErrImageEditSourceChanged) || errors.Is(err, creativecanvas.ErrImageEditNodeBusy) || errors.Is(err, creativecanvas.ErrNotFound) {
			return creativeops.Outcome{}, creativecanvas.ErrVersionConflict
		}
		if err != nil {
			return creativeops.Outcome{}, err
		}
	}
	staged, media, err := lockRender(ctx, tx, in.UploadID, target)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	b := creativecanvas.ImageExportBasedOn{SourceType: TypeKey, DocumentID: in.DocumentID, Revision: in.Revision, ContentID: media.ID, Params: in.ImageExportParams, Fingerprint: fingerprint(d, in.ImageExportParams)}
	var out creativecanvas.ImageExportPlaced
	if edit == nil {
		out, err = creativecanvas.PlaceImageExportInTx(ctx, tx, target, staged, b, in.Title, operation)
	} else {
		out, err = creativecanvas.WritebackImageExportInTx(ctx, edit, d.Origin.RevisionID, staged, media, b, operation)
	}
	if err != nil {
		return creativeops.Outcome{}, err
	}
	return cmdOutcome(out)
}

func (in ExportInput) target() creativestaging.ImageExportTarget {
	return creativestaging.ImageExportTarget{CanvasID: in.CanvasID, DocumentID: in.DocumentID, DocumentNodeID: in.NodeID, RenderedRevision: in.Revision, OutputWidth: in.Width, OutputHeight: in.Height, ExpectedMime: "image/" + in.Format}
}

// Candidate scope and verified dimensions must both match. Client filenames,
// requested encodings and tool result metadata are not evidence of the codec.
func lockRender(ctx context.Context, tx store.TxAccountScope, uploadID string, target creativestaging.ImageExportTarget) (creativestaging.Staged, creativecontent.Revision, error) {
	staged, err := creativestaging.LockImageExport(ctx, tx, uploadID, target)
	if err != nil {
		return staged, creativecontent.Revision{}, err
	}
	media, err := creativecontent.RequireUsable(ctx, tx, staged.ContentRevisionID, "display")
	if err != nil {
		return staged, creativecontent.Revision{}, err
	}
	if !slices.ContainsFunc(media.Media, func(m creativecontent.MediaObject) bool {
		return m.Role == "original" && m.Width != nil && m.Height != nil && *m.Width == target.OutputWidth && *m.Height == target.OutputHeight && m.Mime == target.ExpectedMime
	}) {
		return staged, creativecontent.Revision{}, creativeops.ErrValidation
	}
	return staged, media, nil
}

// Resolve clipping against siblings before filtering hidden layers. Removing
// the hidden base first would silently attach the chain to a different base.
func visibleLayers(layers []Layer) map[string]bool {
	ordered := slices.Clone(layers)
	slices.SortFunc(ordered, func(a, b Layer) int { return a.Order - b.Order })
	base := map[string]bool{}
	shown := map[string]bool{}
	for _, l := range ordered {
		parent := ""
		if l.Parent != nil {
			parent = *l.Parent
		}
		if !l.Clipped {
			base[parent] = l.Visible
		}
		shown[l.ID] = l.Visible && base[parent]
	}
	return shown
}

func fingerprint(d DocumentState, p creativecanvas.ImageExportParams) string {
	byID := make(map[string]Layer, len(d.Layers))
	for _, l := range d.Layers {
		byID[l.ID] = l
	}
	shown := visibleLayers(d.Layers)
	visible := make([]Layer, 0, len(d.Layers))
	for _, l := range d.Layers {
		show := shown[l.ID]
		for parent := l.Parent; parent != nil && show; {
			group := byID[*parent]
			show = shown[group.ID]
			parent = group.Parent
		}
		if !show {
			continue
		}
		if l.Source != nil && l.Source.Sampling == nil {
			l.Source = nil // v5 renders the persisted display raster.
		}
		// Export identity depends on saved pixels, not redraw metadata.
		l.Paint = nil
		if l.Mask != nil && l.Mask.Paint != nil {
			m := *l.Mask
			m.Paint = nil
			l.Mask = &m
		}
		l.Name = ""
		l.Color = ""
		l.Locked = false
		l.PositionLocked = false
		l.TransparencyLocked = false
		l.PixelsLocked = false
		if l.Mask != nil && (!l.Mask.Enabled || l.Mask.Density == 0) {
			l.Mask = nil
		}
		visible = append(visible, l)
	}
	slices.SortFunc(visible, func(a, b Layer) int { return strings.Compare(a.ID, b.ID) })
	raw, _ := json.Marshal([]any{d.Canvas.Width, d.Canvas.Height, visible, p.Width, p.Height, p.Matte})
	return fmt.Sprintf("imgv1:%x", sha256.Sum256(raw))
}

type Freshness struct{}

func (Freshness) Check(sources []creativecanvas.ExportSource, current map[string]creativecontent.Revision) map[string]string {
	states := make(map[string]string, len(sources))
	for _, s := range sources {
		d, err := decodeState(current[s.DocumentID].Payload)
		if err != nil || d.validate() != nil {
			states[s.NodeID] = creativecanvas.BasedOnUnavailable
			continue
		}
		states[s.NodeID] = creativecanvas.BasedOnStale
		if fingerprint(d, s.ExportParams) == s.Fingerprint {
			states[s.NodeID] = creativecanvas.BasedOnCurrent
		}
	}
	return states
}
