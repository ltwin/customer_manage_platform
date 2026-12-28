//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type pickerItem struct {
	Reason   string `json:"reason,omitempty"`
	Fallback bool   `json:"fallback,omitempty"`
	Node     string `json:"node_id,omitempty"`
	Revision string `json:"content_revision_id,omitempty"`
	Status   string `json:"status"`
}
type PickerReceipt struct {
	Items  []pickerItem `json:"items"`
	Change string       `json:"change_id,omitempty"`
}

// A stable identity blocks concurrent duplicate placements. After undo or
// replacement the old identity stays reserved; never attach the replacement.
func existingPick(ctx context.Context, scope store.AccountScope, canvas, key string) (pickerItem, error) {
	for i := 0; i < 128; i++ {
		id := webImportItemNodeID(canvas, "social/"+key, i)
		used, err := scope.Exists(ctx, "creative_graph_identities", "id=$2", id)
		if err != nil {
			return pickerItem{}, err
		}
		if !used {
			return pickerItem{Node: id}, nil
		}
		var rev string
		err = scope.QueryRow(ctx, "creative_nodes", "content_revision_id", `canvas_id=$2 AND id=$3 AND type_key='core.image' AND content_revision_id IN
 (SELECT content_revision_id FROM creative_node_versions WHERE account_id=$1 AND canvas_id=$2 AND node_id=$3 AND origin_kind='web_import' AND deleted_at IS NULL)`, canvas, id).Scan(&rev)
		if err == nil {
			return pickerItem{Node: id, Revision: rev, Status: "existing"}, nil
		}
		if !errors.Is(err, store.ErrNoRows) {
			return pickerItem{}, err
		}
	}
	return pickerItem{}, creativeops.ErrValidation
}
func (s *Service) PickerImport(ctx context.Context, scope store.AccountScope, canvas, operation string, refs []PickerRef) (PickerReceipt, error) {
	var out PickerReceipt
	if _, err := uuid.Parse(operation); err != nil || len(refs) < 1 || len(refs) > 8 || s.webImporter == nil {
		return out, creativeops.ErrValidation
	}
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error { return tx.RequireCreativeCapability(ctx, "manual_write") }); err != nil {
		return out, err
	}
	payload := creativecanvas.PlaceWebImagesCommandPayload{CanvasID: canvas, GroupNodeID: webImportGroupNodeID(canvas, operation), GroupTitle: "社媒参考", StepID: operation}
	seen := map[string]bool{}
	out.Items = make([]pickerItem, len(refs))
	for i, r := range refs {
		img, err := s.PickerImage(ctx, scope, canvas, r)
		if err != nil || seen[img.ID] || !validWebPageURL(img.Original) || !validWebPageURL(img.Page) {
			return PickerReceipt{}, creativeops.ErrValidation
		}
		seen[img.ID] = true
		hit, err := existingPick(ctx, scope, canvas, r.Platform+"/"+img.ID)
		if err != nil {
			return PickerReceipt{}, err
		}
		if hit.Revision != "" {
			out.Items[i] = hit
			continue
		}
		title := excerpt(img.Title, 68)
		if img.Author != "" {
			if img.Rank > 0 {
				title = "Pinterest · " + title
			} else {
				title = excerpt(img.Author, 18) + " · " + title
			}
		}
		if r.UsePreview {
			if img.Preview == "" || !validWebPageURL(img.Preview) {
				return PickerReceipt{}, creativeops.ErrValidation
			}
			img.Original = img.Preview
			title = "预览 · " + title
		}
		out.Items[i].Fallback = img.Preview != "" && !r.UsePreview
		payload.Items = append(payload.Items, creativecanvas.FrozenWebImageSpec{Index: i, ImageURL: img.Original, PageURL: img.Page, Title: title, NodeID: hit.Node})
	}
	if len(payload.Items) == 0 {
		return out, nil
	}
	if err := creativecanvas.CheckPlaceWebImagesReceiptBudget(payload); err != nil {
		return PickerReceipt{}, err
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return PickerReceipt{}, err
	}
	cmd := creativeops.Command{OperationID: webImportOperationID(canvas, operation), CreatedAt: time.Now().UTC(), Payload: raw}
	rec, err := s.placeChoices(ctx, scope, cmd, payload, true)
	if err != nil {
		return PickerReceipt{}, err
	}
	var result creativecanvas.PlaceWebImagesResult
	if json.Unmarshal(rec, &result) != nil || len(result.Items) != len(payload.Items) {
		return PickerReceipt{}, ErrRunState
	}
	out.Change = result.ChangeID
	for i, x := range result.Items {
		out.Items[payload.Items[i].Index] = pickerItem{Node: x.NodeID, Revision: x.ContentRevisionID, Status: x.Status, Reason: x.Reason, Fallback: x.Status == "failed" && out.Items[payload.Items[i].Index].Fallback}
	}
	return out, nil
}
