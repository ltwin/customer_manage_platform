package creativelibrary

import (
	"context"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type LayeredSummary struct {
	Width   int     `json:"width"`
	Height  int     `json:"height"`
	Count   int     `json:"layer_count"`
	Preview *string `json:"preview_content_revision_id,omitempty"`
}

// Never send a stack (or its private paint descriptors) as card content.
func attachLayered(ctx context.Context, tx store.ReadTxAccountScope, items []Asset) error {
	indices := map[string]int{}
	var ids []string
	for j, a := range items {
		if a.Kind == "layered_image" && !a.Unavailable {
			items[j].Content = nil
			indices[a.ID] = j
			ids = append(ids, a.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, "creative_layered_assets", "asset_id,width,height,layer_count,preview_id", "asset_id=ANY($2)", ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var s LayeredSummary
		if err = rows.Scan(&id, &s.Width, &s.Height, &s.Count, &s.Preview); err != nil {
			return err
		}
		items[indices[id]].LayeredImage = &s
		delete(indices, id)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if len(indices) > 0 {
		return creativecontent.ErrMissingRoot
	}
	return nil
}
