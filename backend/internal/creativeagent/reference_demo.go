//go:build shootdemo

package creativeagent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The HTTP endpoint accepts *indices*, never model-supplied URLs. Read the
// exact tool result in the authenticated account and its original canvas.
type ReferenceChoice struct {
	Canvas  string `json:"canvas"`
	Run     string `json:"run"`
	Block   string `json:"block"`
	Indices []int  `json:"indices"`
	Purpose string `json:"purpose,omitempty"`
}

func (s *Service) PickReferences(ctx context.Context, scope store.AccountScope, pick ReferenceChoice) (json.RawMessage, error) {
	if s.webImporter == nil || len(pick.Indices) == 0 || len(pick.Indices) > 4 || pick.Canvas == "" || pick.Run == "" || pick.Block == "" {
		return nil, creativeops.ErrValidation
	}
	d, results, err := s.imageCandidates(ctx, scope, pick.Run, pick.Block)
	if err != nil {
		return nil, ErrNotFound
	}
	var created time.Time
	err = scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		var conv, canvas string
		if e := tx.RequireCreativeRead(ctx); e != nil {
			return e
		}
		if e := tx.QueryRow(ctx, "creative_agent_runs", "conversation_id", "id=$2", pick.Run).Scan(&conv); e != nil {
			return e
		}
		if e := tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", conv).Scan(&canvas); e != nil {
			return e
		}
		if canvas != pick.Canvas {
			return ErrNotFound
		}
		return tx.QueryRow(ctx, "creative_agent_steps", "created_at", "id=$2 AND run_id=$3", d.StepID, pick.Run).Scan(&created)
	})
	if err != nil {
		return nil, err
	}
	// Selecting the same set twice (including after an ambiguous response)
	// replays its placement receipt, not the search, model or download.
	ids := slices.Sorted(slices.Values(pick.Indices))
	choice := fmt.Sprintf("reference/%s/%v", d.StepID, ids)
	group := referenceGroup()
	if pick.Purpose != "" {
		if extensionImageImport == nil || !validPurpose(pick.Purpose) {
			return nil, creativeops.ErrValidation
		}
		group = studyLabels[pick.Purpose] + "参考"
		choice += "/" + pick.Purpose
	}
	payload := creativecanvas.PlaceWebImagesCommandPayload{CanvasID: pick.Canvas, GroupNodeID: webImportGroupNodeID(pick.Run, choice), GroupTitle: group, StepID: d.StepID}
	seen := map[string]bool{}
	for _, i := range ids {
		if i < 0 || i >= len(results) {
			return nil, creativeops.ErrValidation
		}
		img := results[i]
		if !validWebPageURL(img.ImageURL) || seen[img.ImageURL] {
			return nil, creativeops.ErrValidation
		}
		if !validWebPageURL(img.PageURL) {
			img.PageURL = ""
		}
		seen[img.ImageURL] = true
		payload.Items = append(payload.Items, creativecanvas.FrozenWebImageSpec{
			Index: i, ImageURL: img.ImageURL, PageURL: img.PageURL, Title: excerpt(img.Title, 95), NodeID: webImportItemNodeID(pick.Run, choice, i),
		})
	}
	if err = creativecanvas.CheckPlaceWebImagesReceiptBudget(payload); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	cmd := creativeops.Command{OperationID: webImportOperationID(pick.Run, choice), CreatedAt: created.UTC(), Payload: raw}
	prev, err := (creativeops.Executor{}).LookupCommandLocked(ctx, scope, creativecanvas.PlaceWebImagesOperationKey, cmd)
	if err == nil {
		return prev.Outcome.Response, nil
	}
	if !errors.Is(err, creativeops.ErrNotFound) {
		return nil, err
	}
	return s.importChoices(ctx, scope, cmd, payload)
}

func (s *Service) importChoices(ctx context.Context, scope store.AccountScope, cmd creativeops.Command, payload creativecanvas.PlaceWebImagesCommandPayload) (json.RawMessage, error) {
	return s.placeChoices(ctx, scope, cmd, payload, false)
}
func (s *Service) placeChoices(ctx context.Context, scope store.AccountScope, cmd creativeops.Command, payload creativecanvas.PlaceWebImagesCommandPayload, reportFailures bool) (json.RawMessage, error) {
	admit := func(ctx context.Context, tx store.TxAccountScope) error {
		return tx.RequireCreativeCapability(ctx, "manual_write")
	}
	cmd.Guard = func(ctx context.Context, tx store.TxAccountScope, _ string, _ creativeops.Command) error {
		return admit(ctx, tx)
	}
	outcome := creativecanvas.PlaceWebImagesRunOutcome{Commits: map[int]creativecanvas.WebImageCommitFunc{}, Failures: map[int]string{}}
	pending := map[int]creativemedia.PreparedWebImage{}
	committed := map[int]bool{}
	var success bool
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		for i, p := range pending {
			if !success || !committed[i] {
				_ = s.webImporter.AbortPreparedWebImage(cleanup, scope, p)
			}
		}
	}()
	for _, spec := range payload.Items {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		one, cancel := context.WithTimeout(ctx, creativemedia.WebImageFetchTimeout)
		identity := fmt.Sprintf("choice/%s/%d", cmd.OperationID, spec.Index)
		p, err := s.webImporter.PrepareWebImage(one, scope, identity, spec.ImageURL, spec.PageURL, admit)
		cancel()
		if err != nil {
			if reason, ok := creativemedia.WebImageReason(err); ok {
				outcome.Failures[spec.Index] = reason
				continue
			}
			return nil, err
		}
		pending[spec.Index] = p
		outcome.Commits[spec.Index] = func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
			rev, e := s.webImporter.CommitWebImageInTx(ctx, tx, p, creativecontent.RightsDeclarationInput{}, retain)
			if e == nil {
				committed[spec.Index] = true
			}
			return rev, e
		}
	}
	if len(pending) == 0 && reportFailures {
		var res creativecanvas.PlaceWebImagesResult
		for _, item := range payload.Items {
			res.Items = append(res.Items, creativecanvas.PlacedWebImageItem{Status: "failed", Reason: outcome.Failures[item.Index]})
		}
		return json.Marshal(res)
	}
	if len(pending) == 0 {
		return nil, errors.New("no usable image")
	}
	receipt, err := creativecanvas.PlaceWebImages(ctx, scope, cmd, outcome)
	if err != nil {
		return nil, err
	}
	success = true
	return receipt.Outcome.Response, nil
}

// ShootResult expands only our displayable result types. Large tool replies
// that the model reads in chunks need an independent read path for the human.
// Never take an item ID from the caller or return article bodies to the UI.
func (s *Service) ShootResult(ctx context.Context, scope store.AccountScope, runID, blockID string) (BlockDetail, error) {
	detail, err := s.ReadBlockDetail(ctx, scope, runID, blockID)
	if err != nil || detail.ErrorCode != "" {
		return BlockDetail{}, ErrNotFound
	}
	switch detail.ToolKey {
	case previewWebTool:
		return s.studyForDisplay(ctx, scope, detail)
	case questionTool, presentResultsTool, choicesTool, directionTool, trialTool, delegateTool, observeTool, critiqueTool, selectRefsTool, searchSocialTool, "read_webpage", "search_images", "search_web", "compose_shots", "propose_character", "propose_generation", "review_generation", "edit_canvas", presentVisual:
	default:
		return BlockDetail{}, ErrNotFound
	}
	var hint struct {
		Ref    string `json:"item_id"`
		Reader string `json:"read_tool"`
		Size   int    `json:"byte_size"`
	}
	raw := []byte(detail.Result)
	if json.Unmarshal(raw, &hint) != nil {
		return BlockDetail{}, ErrNotFound
	}
	if hint.Reader == readResultTool && hint.Ref != "" {
		if hint.Size < 1 || hint.Size > 256<<10 {
			return BlockDetail{}, ErrNotFound
		}
		var digest string
		err = scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
			if e := tx.RequireCreativeRead(ctx); e != nil {
				return e
			}
			return tx.QueryRow(ctx, "creative_agent_context_items", "payload,digest", "id=$2 AND run_id=$3 AND source_step_id_snapshot=$4 AND retained_until>clock_timestamp()", hint.Ref, runID, detail.StepID).Scan(&raw, &digest)
		})
		sum := sha256.Sum256(raw)
		if err != nil || len(raw) != hint.Size || !json.Valid(raw) || hex.EncodeToString(sum[:]) != digest {
			return BlockDetail{}, ErrNotFound
		}
	}
	if detail.ToolKey == "read_webpage" {
		var answer webpageAnswer
		if json.Unmarshal(raw, &answer) != nil {
			return BlockDetail{}, ErrNotFound
		}
		raw, err = json.Marshal(map[string]any{"success": answer.Success, "url": answer.URL, "title": answer.Title, "has_body": answer.Markdown != "", "truncated": answer.Truncated})
		if err != nil {
			return BlockDetail{}, err
		}
	}
	detail.Result = string(raw)
	return detail, nil
}
