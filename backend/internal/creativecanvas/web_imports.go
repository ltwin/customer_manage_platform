package creativecanvas

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	// PlaceWebImagesOperationKey is the creativeops operation key for atomic
	// placement of imported web images on a canvas.
	PlaceWebImagesOperationKey = "canvas.place_web_images"

	// WebImportDisplayURLMaxBytes bounds each sanitized display URL in a
	// PlaceWebImages receipt so even 8 items with heavily percent-encoded CJK
	// paths stay comfortably below creativeops's 64 KiB receipt limit.
	WebImportDisplayURLMaxBytes = 1536

	webImportMaxReceiptBytes   = 60 * 1024 // safely below creativeops's 64 KiB receipt limit
	webImportMaxCommandBytes   = 1 << 20   // matches creativeops.Decode payload bound
	webImportDefaultGroupTitle = "网页参考图"
	webImportDefaultImageTitle = "网页图片"
	webImportGroupPadLeft      = 24.0
	webImportGroupPadTop       = 52.0
	webImportNodeGap           = 40.0
	webImportVerticalOffset    = 60.0
	webImportMaxItems          = 8
)

// WebImageCommitFunc commits one prepared web image inside the canvas
// transaction and invokes retain before returning so the revision satisfies
// creativecontent's live-root check without creating a package cycle between
// creativecanvas and creativemedia.
type WebImageCommitFunc func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error)

// FrozenWebImageSpec is one immutable item frozen from the persisted tool step.
type FrozenWebImageSpec struct {
	Index    int    `json:"index"`
	ImageURL string `json:"image_url"`
	PageURL  string `json:"page_url,omitempty"`
	Title    string `json:"title,omitempty"`
	NodeID   string `json:"node_id"`
}

// PlaceWebImagesCommandPayload holds ONLY frozen immutable inputs derived from
// the persisted step so fault-recovery replays always hash identically.
type PlaceWebImagesCommandPayload struct {
	CanvasID    string               `json:"canvas_id"`
	GroupNodeID string               `json:"group_node_id"`
	GroupTitle  string               `json:"group_title"`
	StepID      string               `json:"step_id"`
	Items       []FrozenWebImageSpec `json:"items"`
}

// PlaceWebImagesRunOutcome carries Stage 1 in-memory results that do not affect
// the command hash; if a receipt already exists, Executor returns it before
// Apply ever inspects this struct.
type PlaceWebImagesRunOutcome struct {
	Commits  map[int]WebImageCommitFunc
	Failures map[int]string
}

// PlacedWebImageItem is one item in the authoritative receipt returned to
// import_web_images, preserving request order with sanitized bounded URLs.
type PlacedWebImageItem struct {
	ImageURL          string `json:"image_url"`
	PageURL           string `json:"page_url,omitempty"`
	Status            string `json:"status"`
	Reason            string `json:"reason,omitempty"`
	NodeID            string `json:"node_id,omitempty"`
	ContentRevisionID string `json:"content_revision_id,omitempty"`
	Width             int    `json:"width,omitempty"`
	Height            int    `json:"height,omitempty"`
}

// PlaceWebImagesResult is the authoritative receipt body of PlaceWebImages.
type PlaceWebImagesResult struct {
	ImportedCount int                  `json:"imported_count"`
	GroupNodeID   string               `json:"group_node_id"`
	ChangeID      string               `json:"change_id"`
	Items         []PlacedWebImageItem `json:"items"`
}

// CheckPlaceWebImagesReceiptBudget validates v and verifies BEFORE Stage 1
// downloads begin that both the frozen command payload and a worst-case
// all-imported authoritative receipt fit inside creativeops's size limits.
func CheckPlaceWebImagesReceiptBudget(v PlaceWebImagesCommandPayload) error {
	if err := validatePlaceWebImages(v); err != nil {
		return err
	}
	payloadRaw, err := json.Marshal(v)
	if err != nil {
		return creativeops.ErrValidation
	}
	if len(payloadRaw) > webImportMaxCommandBytes {
		return creativeops.Explain(creativeops.ErrValidation, "导入请求超出大小上限")
	}
	const (
		syntheticChangeID   = "cwch_00000000-0000-0000-0000-000000000000"
		syntheticRevisionID = "ccrv_00000000-0000-0000-0000-000000000000"
		syntheticMaxDim     = 20000
	)
	items := make([]PlacedWebImageItem, 0, len(v.Items))
	for _, spec := range v.Items {
		items = append(items, PlacedWebImageItem{
			ImageURL:          creativecontent.SanitizeWebDisplayURL(spec.ImageURL, WebImportDisplayURLMaxBytes),
			PageURL:           creativecontent.SanitizeWebDisplayURL(spec.PageURL, WebImportDisplayURLMaxBytes),
			Status:            "imported",
			NodeID:            spec.NodeID,
			ContentRevisionID: syntheticRevisionID,
			Width:             syntheticMaxDim,
			Height:            syntheticMaxDim,
		})
	}
	synthetic := PlaceWebImagesResult{
		ImportedCount: len(items),
		GroupNodeID:   v.GroupNodeID,
		ChangeID:      syntheticChangeID,
		Items:         items,
	}
	fitted, err := fitPlaceWebImagesReceipt(synthetic)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(fitted)
	if err != nil {
		return err
	}
	if len(raw) > webImportMaxReceiptBytes {
		return creativeops.Explain(creativeops.ErrValidation, "导入回执超出大小上限")
	}
	return nil
}

// PlaceWebImages commits all Stage 1 succeeded web images and places them in a
// new group node on the canvas in a single reversible creativeops transaction.
// Lock order: operation -> command.Guard (run/consent) -> project -> canvas ->
// import/content.
func PlaceWebImages(ctx context.Context, scope store.AccountScope, command creativeops.Command, runOutcome PlaceWebImagesRunOutcome) (creativeops.Receipt, error) {
	return run(ctx, scope, PlaceWebImagesOperationKey, command, validatePlaceWebImages, func(ctx context.Context, tx store.TxAccountScope, v PlaceWebImagesCommandPayload) (creativeops.Outcome, error) {
		if err := validatePlaceWebImagesOutcome(v.Items, runOutcome); err != nil {
			return creativeops.Outcome{}, err
		}
		c, err := lockCanvas(ctx, tx, v.CanvasID, true)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		before, ids, err := loadGraph(ctx, tx, c.ID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if err := checkWebImportNodeIDs(ctx, tx, before, v, runOutcome); err != nil {
			return creativeops.Outcome{}, err
		}
		if len(before.Nodes)+1+len(runOutcome.Commits) > maxNodes {
			return creativeops.Outcome{}, creativeops.Explain(ErrLimit, "画布最多 %d 个节点、2000 条连线和 2000 个输入引用", maxNodes)
		}

		changeID := newChangeID()
		after := cloneGraph(before)
		groupX, groupY := webImportOrigin(before)
		groupTitle := strings.TrimSpace(v.GroupTitle)
		if groupTitle == "" {
			groupTitle = webImportDefaultGroupTitle
		}
		after.Nodes[v.GroupNodeID] = Node{
			ID:                v.GroupNodeID,
			TypeKey:           "core.group",
			TypeVersion:       1,
			Title:             groupTitle,
			X:                 groupX,
			Y:                 groupY,
			Width:             1,
			Height:            1,
			Config:            json.RawMessage("{}"),
			PlacementRevision: 1,
			DataRevision:      1,
			StatusRevision:    1,
		}

		items := make([]PlacedWebImageItem, 0, len(v.Items))
		importedCount := 0
		childX := webImportGroupPadLeft
		for _, spec := range v.Items {
			safeImageURL := creativecontent.SanitizeWebDisplayURL(spec.ImageURL, WebImportDisplayURLMaxBytes)
			if reason, failed := runOutcome.Failures[spec.Index]; failed {
				items = append(items, PlacedWebImageItem{
					ImageURL: safeImageURL,
					Status:   "failed",
					Reason:   reason,
				})
				continue
			}
			commit := runOutcome.Commits[spec.Index]
			rev, err := commit(ctx, tx, func(r creativecontent.Revision) error {
				return retainChange(ctx, tx, changeID, r.ID)
			})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if rev.Kind != "image" {
				return creativeops.Outcome{}, creativeops.ErrValidation
			}
			title := strings.TrimSpace(spec.Title)
			if title == "" {
				title = webImportDefaultImageTitle
			}
			w, h := defaultNodeSize("core.image")
			groupID := v.GroupNodeID
			contentID, revID := rev.ContentID, rev.ID
			n := Node{
				ID:                spec.NodeID,
				TypeKey:           "core.image",
				TypeVersion:       1,
				Title:             title,
				X:                 childX,
				Y:                 webImportGroupPadTop,
				Width:             w,
				Height:            h,
				ParentID:          &groupID,
				Config:            json.RawMessage("{}"),
				ContentID:         &contentID,
				ContentRevisionID: &revID,
				PlacementRevision: 1,
				DataRevision:      1,
				StatusRevision:    1,
			}
			fitMediaSize(&n, rev)
			if err := manualVersion(ctx, tx, &after, &n, rev, "web_import"); err != nil {
				return creativeops.Outcome{}, err
			}
			after.Nodes[n.ID] = n
			childX += n.Width + webImportNodeGap

			imgW, imgH := revisionImageDimensions(rev)
			items = append(items, PlacedWebImageItem{
				ImageURL:          safeImageURL,
				PageURL:           creativecontent.SanitizeWebDisplayURL(spec.PageURL, WebImportDisplayURLMaxBytes),
				Status:            "imported",
				NodeID:            n.ID,
				ContentRevisionID: rev.ID,
				Width:             imgW,
				Height:            imgH,
			})
			importedCount++
		}

		e := editGraph{
			ctx:      ctx,
			tx:       tx,
			c:        c,
			before:   before,
			g:        after,
			ids:      ids,
			required: map[string]map[string]bool{},
			changeID: changeID,
		}
		if err := e.expandGroups(); err != nil {
			return creativeops.Outcome{}, err
		}
		if err := validateGraph(e.g); err != nil {
			return creativeops.Outcome{}, err
		}
		changes, err := planChanges(before, e.g, ids)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		changeRes, err := persistGraph(ctx, tx, c, before, e.g, ids, changes, command.OperationID, changeID, "", "", nil, nil)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		res, err := fitPlaceWebImagesReceipt(PlaceWebImagesResult{
			ImportedCount: importedCount,
			GroupNodeID:   v.GroupNodeID,
			ChangeID:      changeRes.ChangeID,
			Items:         items,
		})
		if err != nil {
			return creativeops.Outcome{}, err
		}
		return outcome(200, "canvas_change", changeRes.ChangeID, changeRes.ResultRevision, res)
	})
}

// fitPlaceWebImagesReceipt ensures the marshaled receipt stays within
// webImportMaxReceiptBytes (< 64 KiB) by progressively trimming display URLs
// (PageURL first, then ImageURL) while always preserving Status, Reason,
// NodeID, ContentRevisionID, Width, and Height.
func fitPlaceWebImagesReceipt(res PlaceWebImagesResult) (PlaceWebImagesResult, error) {
	fitted := res
	fitted.Items = append([]PlacedWebImageItem(nil), res.Items...)
	raw, err := json.Marshal(fitted)
	if err != nil {
		return PlaceWebImagesResult{}, err
	}
	if len(raw) <= webImportMaxReceiptBytes {
		return fitted, nil
	}
	for _, limit := range []int{768, 384, 192, 96, 0} {
		for i := range fitted.Items {
			if fitted.Items[i].PageURL == "" {
				continue
			}
			if limit == 0 {
				fitted.Items[i].PageURL = ""
			} else {
				fitted.Items[i].PageURL = creativecontent.SanitizeWebDisplayURL(fitted.Items[i].PageURL, limit)
			}
		}
		raw, err = json.Marshal(fitted)
		if err != nil {
			return PlaceWebImagesResult{}, err
		}
		if len(raw) <= webImportMaxReceiptBytes {
			return fitted, nil
		}
	}
	for _, limit := range []int{768, 384, 192, 96, 48} {
		for i := range fitted.Items {
			if fitted.Items[i].ImageURL == "" {
				continue
			}
			fitted.Items[i].ImageURL = creativecontent.SanitizeWebDisplayURL(fitted.Items[i].ImageURL, limit)
		}
		raw, err = json.Marshal(fitted)
		if err != nil {
			return PlaceWebImagesResult{}, err
		}
		if len(raw) <= webImportMaxReceiptBytes {
			return fitted, nil
		}
	}
	return PlaceWebImagesResult{}, creativeops.Explain(creativeops.ErrValidation, "导入回执超出大小上限")
}

func validatePlaceWebImages(v PlaceWebImagesCommandPayload) error {
	switch {
	case v.CanvasID == "":
		return creativeops.Explain(creativeops.ErrValidation, "缺少画布")
	case !validNodeID(v.GroupNodeID):
		return creativeops.Explain(creativeops.ErrValidation, "分组节点 ID 格式不对")
	case utf8.RuneCountInString(v.GroupTitle) > 60:
		return creativeops.Explain(creativeops.ErrValidation, "分组标题不能超过 60 字")
	case utf8.RuneCountInString(v.StepID) > 128:
		return creativeops.Explain(creativeops.ErrValidation, "步骤标识过长")
	case len(v.Items) < 1 || len(v.Items) > webImportMaxItems:
		return creativeops.Explain(creativeops.ErrValidation, "一次导入 1 到 %d 张图片", webImportMaxItems)
	}
	seenIndex := make(map[int]bool, len(v.Items))
	seenNode := map[string]bool{v.GroupNodeID: true}
	for _, spec := range v.Items {
		switch {
		case spec.Index < 0 || seenIndex[spec.Index]:
			return creativeops.ErrValidation
		case !validNodeID(spec.NodeID) || seenNode[spec.NodeID]:
			return creativeops.ErrValidation
		case strings.TrimSpace(spec.ImageURL) == "" || utf8.RuneCountInString(spec.ImageURL) > 2048:
			return creativeops.ErrValidation
		case utf8.RuneCountInString(spec.PageURL) > 2048:
			return creativeops.ErrValidation
		case utf8.RuneCountInString(spec.Title) > 100:
			return creativeops.ErrValidation
		}
		seenIndex[spec.Index] = true
		seenNode[spec.NodeID] = true
	}
	return nil
}

func validatePlaceWebImagesOutcome(items []FrozenWebImageSpec, runOutcome PlaceWebImagesRunOutcome) error {
	if len(runOutcome.Commits) == 0 {
		return creativeops.ErrValidation
	}
	if len(runOutcome.Commits)+len(runOutcome.Failures) != len(items) {
		return creativeops.ErrValidation
	}
	for _, spec := range items {
		commit, hasCommit := runOutcome.Commits[spec.Index]
		reason, hasFailure := runOutcome.Failures[spec.Index]
		if hasCommit == hasFailure {
			return creativeops.ErrValidation
		}
		if hasCommit && commit == nil {
			return creativeops.ErrValidation
		}
		if hasFailure && strings.TrimSpace(reason) == "" {
			return creativeops.ErrValidation
		}
	}
	return nil
}

func checkWebImportNodeIDs(ctx context.Context, tx store.TxAccountScope, before graphState, v PlaceWebImagesCommandPayload, runOutcome PlaceWebImagesRunOutcome) error {
	ids := make([]string, 0, 1+len(runOutcome.Commits))
	ids = append(ids, v.GroupNodeID)
	for _, spec := range v.Items {
		if _, ok := runOutcome.Commits[spec.Index]; ok {
			ids = append(ids, spec.NodeID)
		}
	}
	for _, id := range ids {
		if _, ok := before.Nodes[id]; ok {
			return ErrVersionConflict
		}
		exists, err := tx.Exists(ctx, "creative_graph_identities", "id=$2", id)
		if err != nil {
			return err
		}
		if exists {
			return ErrVersionConflict
		}
	}
	return nil
}

func webImportOrigin(before graphState) (float64, float64) {
	if len(before.Nodes) == 0 {
		return 0, 0
	}
	positions := WorldPositions(nodeSlice(before.Nodes))
	minX := math.Inf(1)
	maxY := math.Inf(-1)
	for id, n := range before.Nodes {
		p := positions[id]
		minX = math.Min(minX, p.X)
		maxY = math.Max(maxY, p.Y+n.Height)
	}
	return minX, maxY + webImportVerticalOffset
}

func revisionImageDimensions(r creativecontent.Revision) (int, int) {
	for _, m := range r.Media {
		if m.Role == "original" && m.Width != nil && m.Height != nil {
			return *m.Width, *m.Height
		}
	}
	for _, m := range r.Media {
		if m.Width != nil && m.Height != nil {
			return *m.Width, *m.Height
		}
	}
	return 0, 0
}
