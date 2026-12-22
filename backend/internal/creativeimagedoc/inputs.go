package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type selectionInput struct {
	DocumentID string               `json:"document_id"`
	CanvasID   string               `json:"canvas_id"`
	NodeID     string               `json:"document_node_id"`
	SessionID  string               `json:"session_id"`
	LayerID    string               `json:"layer_id"`
	Face       string               `json:"face"`
	Revision   creativeops.Revision `json:"revision"`
	Kind       string               `json:"kind"`
	Usage      string               `json:"usage"`
	UploadID   string               `json:"upload_id"`
	Width      int                  `json:"width"`
	Height     int                  `json:"height"`
}

func (in selectionInput) valid() bool {
	return in.Kind == "selection" && (in.Usage == "limited" || in.Usage == "reference") &&
		in.DocumentID != "" && in.CanvasID != "" && in.NodeID != "" && in.Revision > 0 &&
		strings.TrimSpace(in.SessionID) != "" && utf8.RuneCountInString(in.SessionID) <= 128 && !strings.ContainsRune(in.SessionID, 0) &&
		layerID.MatchString(in.LayerID) && (in.Face == "image" || in.Face == "mask") &&
		rootID.MatchString(in.UploadID) && validDimensions(in.Width, in.Height)
}

func (in selectionInput) matches(state DocumentState) bool {
	if state.Canvas.Width != in.Width || state.Canvas.Height != in.Height {
		return false
	}
	for _, layer := range state.Layers {
		if layer.ID == in.LayerID {
			return in.Face != "mask" || layer.Mask != nil
		}
	}
	return false
}

// CreateEditInput stages a shared selection or stroke evidence without advancing the
// document. An input id identifies a draft, it is not itself an editing grant.
func CreateEditInput(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return prepareCommand(ctx, scope, c, "image_document.input", "manual_write", func(tx store.TxAccountScope, raw json.RawMessage) (creativeops.Outcome, error) {
		var tag struct {
			Kind string `json:"kind"`
		}
		if err := json.Unmarshal(raw, &tag); err != nil {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		if tag.Kind == "evidence" {
			var in evidenceInput
			if err := creativeops.Decode(raw, &in); err != nil {
				return creativeops.Outcome{}, err
			}
			return in.stage(ctx, tx, c.OperationID)
		}
		var in selectionInput
		if err := creativeops.Decode(raw, &in); err != nil {
			return creativeops.Outcome{}, err
		}
		if !in.valid() {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		projectID, err := creativecanvas.LockImageDocumentNodeInTx(ctx, tx, in.CanvasID, in.NodeID, in.DocumentID, 1)
		if errors.Is(err, creativecanvas.ErrTargetChanged) {
			return creativeops.Outcome{}, creativedocument.ErrNotFound
		}
		if err != nil {
			return creativeops.Outcome{}, err
		}
		cur, err := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		state, err := decodeState(cur.Content.Payload)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if err = state.checkReader(ctx); err != nil {
			return creativeops.Outcome{}, err
		}
		if !samePicture(cur, int64(in.Revision)) || !in.matches(state) {
			return creativeops.Outcome{}, creativecanvas.ErrVersionConflict
		}
		return in.stage(ctx, tx, projectID)
	})
}

func (in selectionInput) stage(ctx context.Context, tx store.TxAccountScope, projectID string) (creativeops.Outcome, error) {
	// The upload is the account's verified R8 manifest. Missing tiles mean zero
	// coverage, including an entirely empty selection.
	m, err := readManifest(ctx, tx, in.UploadID)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if m.Format != "r8" || m.Bounds != (Bounds{Width: in.Width, Height: in.Height}) {
		return creativeops.Outcome{}, creativeops.ErrValidation
	}
	if err = checkSlots(ctx, tx, m); err != nil {
		return creativeops.Outcome{}, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	expires := now.Add(30 * time.Minute)
	// Even a tile whose only permanent holder is purged immediately after
	// sharing must remain valid until this input expires.
	if len(m.Tiles) > 0 {
		ids := make([]string, len(m.Tiles))
		for i, t := range m.Tiles {
			ids[i] = t.TileID
		}
		if _, err = tx.Update(ctx, "creative_image_tiles", "staged_expires_at=$3", "id=ANY($2) AND staged_expires_at<$3", ids, expires); err != nil {
			return creativeops.Outcome{}, err
		}
	}
	id := "input_" + uuid.NewString()
	err = tx.Insert(ctx, "creative_image_edit_inputs",
		[]string{"id", "project_id", "canvas_id", "node_id", "document_id", "session_id", "kind", "usage", "revision", "layer_id", "face", "width", "height", "manifest_id", "expires_at"},
		id, projectID, in.CanvasID, in.NodeID, in.DocumentID, in.SessionID, in.Kind, in.Usage, int64(in.Revision), in.LayerID, in.Face, in.Width, in.Height, in.UploadID, expires)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	return cmdOutcome(map[string]any{"input_id": id, "expires_at": expires})
}
