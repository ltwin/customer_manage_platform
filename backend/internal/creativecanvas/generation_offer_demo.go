//go:build shootdemo

package creativecanvas

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// ShotTarget links a draft to a specific take on the canvas.
type ShotTarget struct {
	Document string `json:"document"`
	Marker   string `json:"marker"`
	Revision string `json:"revision"`
}

// GenerationOfferInput cannot request execution. Placement and source pins
// must succeed together, even after replay.
type GenerationOfferInput struct {
	Sheet      bool            `json:"sheet,omitempty"`
	Shot       *ShotTarget     `json:"shot,omitempty"`
	Canvas     string          `json:"canvas"`
	Kind       string          `json:"kind"`
	Title      string          `json:"title"`
	Model      string          `json:"model"`
	Prompt     string          `json:"prompt"`
	Parameters json.RawMessage `json:"parameters"`
	Sources    []string        `json:"sources"`
}

func validGenerationOfferInput(v GenerationOfferInput) error {
	if v.Canvas == "" || !validName(v.Title) || (v.Kind != "image" && v.Kind != "video") || !validName(v.Model) || strings.TrimSpace(v.Prompt) == "" || utf8.RuneCountInString(v.Prompt) > 32000 || len(v.Parameters) > 8192 || len(v.Sources) > 50 {
		return creativeops.ErrValidation
	}
	var params map[string]any
	if json.Unmarshal(v.Parameters, &params) != nil || params == nil {
		return creativeops.ErrValidation
	}
	return nil
}
func PlaceGenerationDraft(ctx context.Context, scope store.AccountScope, cmd creativeops.Command) (creativeops.Receipt, error) {
	return run(ctx, scope, "shootdemo.generation_draft", cmd, validGenerationOfferInput, func(ctx context.Context, tx store.TxAccountScope, v GenerationOfferInput) (creativeops.Outcome, error) {
		canvas, err := lockCanvas(ctx, tx, v.Canvas, true)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		graph, _, err := loadGraph(ctx, tx, canvas.ID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		x, y := 80.0, 80.0
		revisions := map[string]string{}
		for _, n := range graph.Nodes {
			if n.ParentID == nil {
				x = math.Max(x, n.X+n.Width+72)
				if v.Shot != nil && n.DocumentID != nil && *n.DocumentID == v.Shot.Document {
					y = n.Y
				}
			}
			if n.ContentRevisionID != nil {
				revisions[*n.ContentRevisionID] = n.TypeKey
			}
		}
		refs := make([]InputSource, 0, len(v.Sources))
		for index, id := range v.Sources {
			kind := revisions[id]
			if kind != "core.image" && (v.Kind != "video" || (kind != "core.video" && kind != "core.audio")) {
				return creativeops.Outcome{}, ErrVersionConflict
			}
			refs = append(refs, InputSource{Role: "reference", Slot: "reference", Ordinal: index, ContentRevisionID: &id})
		}
		node := "cwnode_" + uuid.NewSHA1(uuid.NameSpaceOID, []byte("draft/"+tx.AccountID()+"/"+cmd.OperationID)).String()
		var config map[string]any
		if v.Sheet {
			config = map[string]any{"shoot_sheet": true}
		}
		if v.Shot != nil {
			// Reserve space for the two camera plates. The browser rechecks
			// their space when the user chooses to pin the actual frames.
			width, _ := defaultNodeSize("core.image")
			x += 2 * (width + 72)
			config = map[string]any{"shoot_frame": v.Shot}
		}
		batch := BatchInput{CanvasID: canvas.ID, ExpectedTopologyRevision: canvas.TopologyRevision, Actions: []Action{{Type: "add_node", TypeKey: "core." + v.Kind, NodeID: node, Title: v.Title, Config: config, X: x, Y: y}}}
		if err := validateBatch(batch); err != nil {
			return creativeops.Outcome{}, err
		}
		change, err := applyBatch(ctx, tx, batch, cmd.OperationID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		var reads []ObjectRead
		for _, o := range change.ObjectResults {
			if o.ID == node {
				reads = append(reads, ObjectRead{Kind: "node", ID: node, PlacementRevision: o.PlacementRevision, DataRevision: o.DataRevision})
			}
		}
		prompt := SavePromptInput{CanvasID: canvas.ID, NodeID: node, ExpectedTopologyRevision: change.ResultTopologyRevision, ReadSet: reads, ActionKey: GenerationAction, Text: v.Prompt, ModelKey: v.Model, Parameters: v.Parameters, References: refs}
		op := uuid.NewSHA1(uuid.NameSpaceOID, []byte("save-draft/"+cmd.OperationID)).String()
		if _, err = savePromptInTx(ctx, tx, prompt, op); err != nil {
			return creativeops.Outcome{}, err
		}
		return outcome(200, "canvas_change", change.ChangeID, change.ResultRevision, map[string]string{"node_id": node})
	})
}

// GeneratedImage ties a visual review and a card to a single selected version.
type GeneratedImage struct {
	Output    string `json:"output"`
	Execution string `json:"execution"`
	Picture   string `json:"picture"`
}

func CurrentGeneratedImage(ctx context.Context, tx store.TxAccountScope, canvas string, src GeneratedImage) (bool, error) {
	if src.Output == "" || src.Execution == "" || src.Picture == "" {
		return false, nil
	}
	return tx.Exists(ctx, "creative_nodes", `canvas_id=$2 AND id=$3 AND type_key='core.image'
 AND latest_execution_id=$4 AND active_execution_id IS NULL AND content_revision_id=$5
 AND selected_version_id IN (SELECT id FROM creative_node_versions WHERE account_id=$1 AND canvas_id=$2
 AND node_id=$3 AND execution_id_snapshot=$4 AND content_revision_id=$5 AND deleted_at IS NULL)
 AND latest_execution_id IN (SELECT id FROM creative_node_executions WHERE account_id=$1 AND canvas_id=$2
 AND node_id=$3 AND state='succeeded' AND apply_state='applied')`, canvas, src.Output, src.Execution, src.Picture)
}

func StudioRenderDraftInTx(ctx context.Context, tx store.TxAccountScope, canvas, id string) (*NodePrompt, error) {
	return readPrompt(ctx, tx, canvas, id)
}
