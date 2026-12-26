//go:build shootdemo

package creativecanvas

import (
	"context"
	"encoding/json"
	"math"
	"slices"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// ProjectCardInput is a photographer command. A fresh card and a new canvas
// revision are distinct from filing an existing revision in the library.
type ProjectCardInput struct {
	ProposalRun  string                            `json:"proposal_run_id,omitempty"`
	Source       *GeneratedImage                   `json:"source,omitempty"`
	Canvas       string                            `json:"canvas"`
	Node         string                            `json:"node,omitempty"`
	Base         string                            `json:"base,omitempty"`
	DataRevision creativeops.Revision              `json:"data_revision,omitempty"`
	Card         *creativecontent.CharacterPayload `json:"card,omitempty"`
	File         bool                              `json:"file,omitempty"`
}
type ProjectCardResult struct {
	ProposalRun string `json:"proposal_run_id,omitempty"`
	Node        string `json:"node"`
	Revision    string `json:"revision"`
	Change      string `json:"change,omitempty"`
	Asset       string `json:"asset,omitempty"`
}

func validProjectCard(v ProjectCardInput) error {
	if len(v.ProposalRun) > 96 || v.Canvas == "" || (v.Node == "") != (v.Base == "") || (v.Node == "") != (v.DataRevision == 0) {
		return creativeops.ErrValidation
	}
	if v.File {
		if v.Card != nil || v.Node == "" || v.Source != nil || v.ProposalRun != "" {
			return creativeops.ErrValidation
		}
		return nil
	}
	if v.Card == nil {
		return creativeops.ErrValidation
	}
	c, err := creativelibrary.NormalizeProjectCharacter(*v.Card)
	if err != nil {
		return err
	}
	if !HasCharacterView(&c) {
		return creativeops.Explain(creativeops.ErrValidation, "需要一张能辨认造型的主参考图")
	}
	return nil
}
func HasCharacterView(c *creativecontent.CharacterPayload) bool {
	if c == nil {
		return false
	}
	main := func(v creativecontent.CharacterView) bool { return v.View != "detail" && v.ContentRevisionID != "" }
	if slices.ContainsFunc(c.Views, main) {
		return true
	}
	for _, g := range c.StyleGroups {
		if slices.ContainsFunc(g.Views, main) {
			return true
		}
	}
	return false
}
func SaveProjectCard(ctx context.Context, scope store.AccountScope, cmd creativeops.Command) (creativeops.Receipt, error) {
	return run(ctx, scope, "shootdemo.project_card", cmd, validProjectCard, func(ctx context.Context, tx store.TxAccountScope, v ProjectCardInput) (creativeops.Outcome, error) {
		var lr creativeops.Revision
		if v.File {
			var err error
			if lr, err = creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
				return creativeops.Outcome{}, err
			}
		}
		cv, err := lockCanvas(ctx, tx, v.Canvas, true)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		g, ids, err := loadGraph(ctx, tx, cv.ID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		n := g.Nodes[v.Node]
		if v.Node != "" && (n.TypeKey != characterNodeType || n.DataRevision != v.DataRevision || n.ContentRevisionID == nil || *n.ContentRevisionID != v.Base) {
			return creativeops.Outcome{}, ErrVersionConflict
		}
		if v.File {
			rev, err := creativecontent.RequireUsable(ctx, tx, v.Base, "display")
			if err != nil {
				return creativeops.Outcome{}, err
			}
			a, err := creativelibrary.FileProjectCharacterInTx(ctx, tx, rev, lr)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			return outcome(200, "asset", a.ID, a.LibraryRevision, ProjectCardResult{Node: v.Node, Revision: v.Base, Asset: a.ID})
		}
		card, err := creativelibrary.NormalizeProjectCharacter(*v.Card)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if v.Source != nil {
			matches := func(view creativecontent.CharacterView) bool {
				return view.View == "turnaround" && view.ContentRevisionID == v.Source.Picture
			}
			found := slices.ContainsFunc(card.Views, matches)
			for _, group := range card.StyleGroups {
				found = found || slices.ContainsFunc(group.Views, matches)
			}
			ok, err := CurrentGeneratedImage(ctx, tx, v.Canvas, *v.Source)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if !found || !ok {
				return creativeops.Outcome{}, ErrVersionConflict
			}
		}
		if v.Node == "" {
			x := 80.0
			for _, node := range g.Nodes {
				if node.ParentID == nil {
					x = math.Max(x, node.X+node.Width+72)
				}
			}
			if !validPoint(x, 80) {
				return creativeops.Outcome{}, ErrLimit
			}
			w, h := defaultNodeSize(characterNodeType)
			n = Node{ID: "cwnode_" + uuid.NewString(), TypeKey: characterNodeType, TypeVersion: 1, X: x, Y: 80, Width: w, Height: h, Config: json.RawMessage("{}"), PlacementRevision: 1, DataRevision: 1, StatusRevision: 1}
		}
		changeID := newChangeID()
		// Branch at the node, including when the user began with an asset.
		// The old node version remains a root. No edit can move an asset's head.
		r, err := creativecontent.WriteCharacterAndRetain(ctx, tx, card, "", func(r creativecontent.Revision) error { return retainChange(ctx, tx, changeID, r.ID) })
		if err != nil {
			return creativeops.Outcome{}, err
		}
		after := cloneGraph(g)
		n.Title = card.Name
		if card.Variant != "" {
			n.Title += " · " + card.Variant
		}
		n.ContentID, n.ContentRevisionID = &r.ContentID, &r.ID
		if err = manualVersion(ctx, tx, &after, &n, r, "conversation"); err != nil {
			return creativeops.Outcome{}, err
		}
		after.Nodes[n.ID] = n
		if err = validateGraph(after); err != nil {
			return creativeops.Outcome{}, err
		}
		changes, err := planChanges(g, after, ids)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		result, err := persistGraph(ctx, tx, cv, g, after, ids, changes, cmd.OperationID, changeID, "", "", nil, nil)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		return outcome(200, "canvas_change", changeID, result.ResultRevision, ProjectCardResult{Node: n.ID, Revision: r.ID, Change: changeID, ProposalRun: v.ProposalRun})
	})
}
