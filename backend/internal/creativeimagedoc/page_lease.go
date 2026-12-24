package creativeimagedoc

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var ErrPageLease = errors.New("image job lease lost")

type PageClaim struct {
	EditorSessionID string               `json:"editor_session_id,omitempty"`
	BrushFeatures   []string             `json:"brush_features,omitempty"`
	Positioning     bool                 `json:"positioning,omitempty"`
	RetryPreview    creativeops.Revision `json:"retry_preview_revision,omitempty"`
	Scope           string               `json:"scope,omitempty"`
	CanvasID        string               `json:"canvas_id,omitempty"`
	DocumentID      string               `json:"document_id,omitempty"`
	SessionID       string               `json:"session_id"`
	Kinds           []string             `json:"kinds"`
	Render          string               `json:"image_render"`
}

func (c *PageClaim) UnmarshalJSON(raw []byte) error {
	type fields PageClaim
	if err := decodeFields(raw, (*fields)(c)); err != nil {
		return err
	}
	var attrs map[string]json.RawMessage
	if json.Unmarshal(raw, &attrs) != nil || (attrs["editor_session_id"] != nil && c.EditorSessionID == "") || (attrs["scope"] != nil && c.Scope != "account") ||
		(attrs["canvas_id"] != nil && strings.TrimSpace(c.CanvasID) == "") || attrs["document_id"] != nil && c.DocumentID == "" || attrs["retry_preview_revision"] != nil && c.RetryPreview < 1 {
		return creativeops.ErrValidation
	}
	return nil
}

type PageLease struct {
	SessionID  string `json:"session_id"`
	Generation int64  `json:"generation"`
	Token      string `json:"lease_token"`
}
type ClaimedPage struct {
	ToolStepID string               `json:"tool_step_id,omitempty"`
	CanvasID   string               `json:"canvas_id"`
	ID         string               `json:"id"`
	DocumentID string               `json:"document_id"`
	Kind       string               `json:"kind"`
	Revision   creativeops.Revision `json:"revision"`
	Input      json.RawMessage      `json:"input"`
	Generation int64                `json:"generation"`
	Token      string               `json:"lease_token"`
	Until      time.Time            `json:"lease_until"`
	Deadline   time.Time            `json:"deadline_at"`
}

func (c PageClaim) valid() bool {
	account := c.Scope == "account" && c.CanvasID == ""
	local := c.Scope == "" && strings.TrimSpace(c.CanvasID) != ""
	if c.EditorSessionID != "" && (!account || c.DocumentID == "" || len(c.EditorSessionID) > 128 || strings.TrimSpace(c.EditorSessionID) == "") {
		return false
	}
	if !account && !local || !validBrushFeatures(c.BrushFeatures) {
		return false
	}
	if (c.Render != "paint-v1" && c.Render != "composite-v1") || strings.TrimSpace(c.SessionID) == "" || len(c.SessionID) > 128 || len(c.Kinds) == 0 {
		return false
	}
	if c.RetryPreview != 0 && (c.RetryPreview < 1 || c.DocumentID == "" || !slices.Equal(c.Kinds, []string{previewKind})) {
		return false
	}
	seen := map[string]bool{}
	for _, k := range c.Kinds {
		if seen[k] {
			return false
		}
		switch k {
		case selectionTool, "inspect_image", "export_image", "edit_image_doc", "transform_image_layer", "paint_image", previewKind:
			seen[k] = true
		default:
			return false
		}
	}
	return true
}
func ClaimPage(ctx context.Context, scope store.AccountScope, c PageClaim) (*ClaimedPage, error) {
	if !c.valid() {
		return nil, creativeops.ErrValidation
	}
	data := make([]byte, 32)
	if _, err := rand.Read(data); err != nil {
		return nil, err
	}
	p := ClaimedPage{Token: base64.RawURLEncoding.EncodeToString(data)}
	sum := sha256.Sum256([]byte(p.Token))
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		if c.CanvasID != "" {
			ok, err := tx.Exists(ctx, "creative_canvases", "id=$2", c.CanvasID)
			if err != nil {
				return err
			}
			if !ok {
				return creativedocument.ErrNotFound
			}
		}
		err := tx.ClaimImageJob(ctx, c.CanvasID, c.DocumentID, c.Kinds, c.SessionID, c.EditorSessionID, sum[:], c.Positioning, c.Render == "composite-v1", c.BrushFeatures).Scan(&p.ID, &p.CanvasID, &p.DocumentID, &p.Kind, &p.Revision, &p.Input, &p.Generation, &p.Until, &p.Deadline, &p.ToolStepID)
		if errors.Is(err, store.ErrNoRows) && slices.Contains(c.Kinds, previewKind) {
			p.Kind, p.Input = previewKind, json.RawMessage("{}")
			return tx.ClaimImagePreview(ctx, c.CanvasID, c.DocumentID, c.SessionID, sum[:], int64(c.RetryPreview), c.Render == "composite-v1").Scan(&p.ID, &p.CanvasID, &p.DocumentID, &p.Revision, &p.Generation, &p.Until, &p.Deadline)
		}
		if err != nil {
			return err
		}
		_, err = tx.Update(ctx, "creative_agent_tool_tasks", "next_check_at=LEAST(next_check_at,$3)", "source_id=$2 AND tool_key=$4 AND state='running'", p.ID, p.Until, p.Kind)
		return err
	})
	if errors.Is(err, store.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

func (l PageLease) valid() bool {
	return strings.TrimSpace(l.SessionID) != "" && len(l.SessionID) <= 128 && l.Generation > 0 && l.Token != ""
}

const ownsLease = `id=$2 AND state='running' AND session_id=$3 AND lease_generation=$4 AND lease_hash=$5 AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp()`

func (l PageLease) args(id string) []any {
	sum := sha256.Sum256([]byte(l.Token))
	return []any{id, l.SessionID, l.Generation, sum[:]}
}
func RenewPage(ctx context.Context, scope store.AccountScope, id string, l PageLease) (time.Time, error) {
	var until time.Time
	if !l.valid() {
		return until, creativeops.ErrValidation
	}
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		table, where, updates := imageJobs, ownsLease, "lease_until=LEAST(deadline_at,clock_timestamp()+interval '30 seconds'),updated_at=clock_timestamp()"
		if IsPreviewJob(id) {
			table, where, updates = previewRequests, ownsPreview, "lease_until=LEAST(deadline_at,clock_timestamp()+interval '30 seconds')"
		}
		n, err := tx.Update(ctx, table, updates, where, l.args(id)...)
		if err != nil {
			return err
		}
		var renewed *time.Time
		if err = tx.QueryRow(ctx, table, "lease_until", "id=$2", id).Scan(&renewed); err != nil {
			if errors.Is(err, store.ErrNoRows) {
				return creativedocument.ErrNotFound
			}
			return err
		}
		if n != 1 || renewed == nil {
			return ErrPageLease
		}
		until = *renewed
		return nil
	})
	return until, err
}

type ActivePage struct {
	BrushFeatures []string             `json:"brush_features,omitempty"`
	ID            string               `json:"id"`
	Run           string               `json:"run_id"`
	Kind          string               `json:"kind"`
	State         string               `json:"state"`
	Revision      creativeops.Revision `json:"revision"`
	Layer         string               `json:"layer_id,omitempty"`
}

func ActivePages(ctx context.Context, scope store.AccountScope, doc string) ([]ActivePage, error) {
	list := []ActivePage{}
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		ok, err := tx.Exists(ctx, "creative_documents", "id=$2 AND type_key=$3 AND trashed_at IS NULL", doc, TypeKey)
		if err != nil {
			return err
		}
		if !ok {
			return creativedocument.ErrNotFound
		}
		rows, err := tx.Query(ctx, imageJobs, "id,run_id,kind,state,revision,expected", "document_id=$2 AND state IN ('queued','running') AND deadline_at>clock_timestamp()", doc)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var a ActivePage
			var raw []byte
			if err := rows.Scan(&a.ID, &a.Run, &a.Kind, &a.State, &a.Revision, &raw); err != nil {
				return err
			}
			var f frozenPage
			if err := json.Unmarshal(raw, &f); err != nil {
				return err
			}
			a.BrushFeatures = f.BrushFeatures
			if len(f.Targets) == 1 && layerID.MatchString(f.Targets[0]) {
				a.Layer = f.Targets[0]
			}
			list = append(list, a)
		}
		return rows.Err()
	})
	return list, err
}
