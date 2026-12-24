package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// AgentContext is a hint from a synchronized editor, never proof of a tool read.
type AgentContext struct {
	BrushHint         *BrushHint           `json:"brush_hint,omitempty"`
	MaterialsVersion  int                  `json:"materials_version,omitempty"`
	MaterialsRevision creativeops.Revision `json:"materials_revision,omitempty"`
	MaterialSelection []MaterialChoice     `json:"material_selection,omitempty"`
	ResolutionID      string               `json:"resolution_id,omitempty"`
	DocumentID        string               `json:"document_id"`
	Revision          creativeops.Revision `json:"revision"`
	LayerIDs          []string             `json:"layer_ids"`
	Target            string               `json:"target"`
	SelectionSnapshot string               `json:"selection_snapshot,omitempty"`
	SelectionBounds   *Bounds              `json:"selection_bounds,omitempty"`
	SelectionInputID  string               `json:"selection_input_id,omitempty"`
}

func (in *AgentContext) UnmarshalJSON(raw []byte) error {
	type fields AgentContext
	if err := decodeFields(raw, (*fields)(in)); err != nil {
		return err
	}
	var members map[string]json.RawMessage
	if err := json.Unmarshal(raw, &members); err != nil {
		return err
	}
	for key, value := range members {
		if !in.validMember(key, value) {
			return creativeops.ErrValidation
		}
	}
	if in.DocumentID == "" || in.Revision < 1 || in.LayerIDs == nil || len(in.LayerIDs) > 512 ||
		(in.Target != "image" && in.Target != "mask") || ((in.Target == "mask" || in.SelectionInputID != "") && len(in.LayerIDs) != 1) {
		return creativeops.ErrValidation
	}
	seen := map[string]bool{}
	for _, id := range in.LayerIDs {
		if !layerID.MatchString(id) || seen[id] {
			return creativeops.ErrValidation
		}
		seen[id] = true
	}
	return nil
}

// Check field presence separately so that missing, zero and null are not
// silently interchanged between an old run, a snapshot and an edit grant.
func (in AgentContext) validMember(key string, value json.RawMessage) bool {
	switch key {
	case "document_id", "revision", "layer_ids", "target":
		return true
	case "materials_version", "materials_revision", "material_selection":
		if in.MaterialsVersion != 1 || in.ResolutionID != "" {
			return false
		}
		if key == "materials_revision" {
			return in.MaterialsRevision > 0
		}
		return key != "material_selection" || len(in.MaterialSelection) > 0 && len(in.MaterialSelection) <= MaxMaterials
	case "brush_hint":
		return in.BrushHint != nil && in.ResolutionID == ""
	case "selection_snapshot":
		return in.SelectionBounds != nil && validSnapshot(in.SelectionSnapshot)
	case "selection_bounds":
		return in.SelectionInputID == "" && in.ResolutionID == "" && validSelectionHint(value)
	case "resolution_id":
		return in.ResolutionID != "" && in.SelectionInputID == "" && len(in.LayerIDs) == 1
	case "selection_input_id":
		return in.SelectionInputID != ""
	default:
		return false
	}
}

// Zero is a valid origin, so distinguish an explicit zero from a missing or null coordinate.
func validSelectionHint(raw json.RawMessage) bool {
	var fields map[string]*int
	return json.Unmarshal(raw, &fields) == nil && len(fields) == 4 &&
		fields["x"] != nil && fields["y"] != nil && fields["width"] != nil && fields["height"] != nil
}

// AgentSelection is server-only. In particular, never serialize the manifest into a model message.
type AgentSelection struct {
	// Derived from the immutable run, deliberately outside legacy lease digests.
	passive                                          bool
	DocumentID, Usage, LayerID, Face, ID, ManifestID string
	Revision                                         int64
}

// AgentReference is the current document's metadata only. It never records a tool read.
type AgentReference struct {
	Title    string
	Revision creativeops.Revision
	Layers   map[string]AgentReferenceLayer
}

type AgentReferenceLayer struct {
	Name    string
	HasMask bool
}

func agentDocumentInTx(ctx context.Context, tx store.TxAccountScope, canvas, id string) (creativedocument.Current, error) {
	present, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND document_id=$3 AND type_key=$4", canvas, id, NodeTypeKey)
	if err != nil {
		return creativedocument.Current{}, err
	}
	if !present {
		return creativedocument.Current{}, creativedocument.ErrNotFound
	}
	cur, err := creativedocument.ReadCurrentInTx(ctx, tx, id, TypeKey)
	if err == nil && cur.Document.TrashedAt != nil {
		return creativedocument.Current{}, creativedocument.ErrNotFound
	}
	return cur, err
}

func AgentReferenceInTx(ctx context.Context, tx store.TxAccountScope, canvas, id string) (AgentReference, error) {
	cur, err := agentDocumentInTx(ctx, tx, canvas, id)
	if err != nil {
		return AgentReference{}, err
	}
	state, err := decodeState(cur.Content.Payload)
	if err != nil {
		return AgentReference{}, err
	}
	ref := AgentReference{Title: cur.Title, Revision: creativeops.Revision(cur.Revision), Layers: make(map[string]AgentReferenceLayer, len(state.Layers))}
	for _, l := range state.Layers {
		ref.Layers[l.ID] = AgentReferenceLayer{Name: l.Name, HasMask: l.Mask != nil}
	}
	return ref, nil
}

// PrepareAgentContextInTx checks the document in the conversation's canvas and
// locks any draft until the run exists. Failure to bind rolls the run back.
func PrepareAgentContextInTx(ctx context.Context, tx store.TxAccountScope, canvas string, in AgentContext) (*AgentSelection, error) {
	cur, err := agentDocumentInTx(ctx, tx, canvas, in.DocumentID)
	if err != nil {
		return nil, err
	}
	if cur.Revision != int64(in.Revision) {
		return nil, creativecanvas.ErrVersionConflict
	}
	state, err := decodeState(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	if in.MaterialsVersion == 1 {
		if err = checkMaterialSelection(ctx, tx, canvas, in, cur, state); err != nil {
			return nil, err
		}
	}
	if b := in.SelectionBounds; b != nil {
		if !validateBounds(*b) || b.X < 0 || b.Y < 0 || b.X+b.Width > state.Canvas.Width || b.Y+b.Height > state.Canvas.Height {
			return nil, creativeops.ErrValidation
		}
	}
	for _, id := range in.LayerIDs {
		layer, err := state.find(id)
		if err != nil || (in.Target == "mask" && layer.Mask == nil) {
			return nil, creativeops.ErrValidation
		}
	}
	if in.ResolutionID != "" {
		return nil, in.validateReview(ctx, tx, cur)
	}
	if in.SelectionInputID == "" {
		return nil, nil
	}
	return in.lockSelection(ctx, tx, canvas, state)
}

func (in AgentContext) lockSelection(ctx context.Context, tx store.TxAccountScope, canvas string, state DocumentState) (*AgentSelection, error) {
	if len(in.LayerIDs) != 1 {
		return nil, creativeops.ErrValidation
	}
	sel := AgentSelection{DocumentID: in.DocumentID, LayerID: in.LayerIDs[0], Face: in.Target, ID: in.SelectionInputID, Revision: int64(in.Revision)}
	err := tx.QueryRowForUpdate(ctx, "creative_image_edit_inputs", "manifest_id,usage", `
 id=$2 AND document_id=$3 AND canvas_id=$4 AND revision=$5 AND layer_id=$6 AND face=$7
 AND width=$8 AND height=$9 AND run_id IS NULL AND expires_at>clock_timestamp() AND kind='selection'
 AND EXISTS (SELECT 1 FROM creative_nodes n JOIN creative_canvases v ON (v.account_id,v.id)=(n.account_id,n.canvas_id)
 WHERE n.account_id=$1 AND n.id=creative_image_edit_inputs.node_id AND n.document_id=$3 AND n.type_key='core.layered_image'
 AND n.canvas_id=$4 AND v.project_id=creative_image_edit_inputs.project_id)`,
		sel.ID, sel.DocumentID, canvas, sel.Revision, sel.LayerID, sel.Face, state.Canvas.Width, state.Canvas.Height).Scan(&sel.ManifestID, &sel.Usage)
	if errors.Is(err, store.ErrNoRows) {
		return nil, creativedocument.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &sel, nil
}

// BindAgentSelectionInTx consumes a single-use draft after the run row exists.
// Tile GC observes the same deadline as the input, including any final job lease.
func BindAgentSelectionInTx(ctx context.Context, tx store.TxAccountScope, runID string, deadline time.Time, s *AgentSelection) error {
	until := deadline.Add(15 * time.Minute)
	n, err := tx.Update(ctx, "creative_image_edit_inputs", "run_id=$3,expires_at=GREATEST(expires_at,$4)", "id=$2 AND run_id IS NULL AND expires_at>clock_timestamp() AND manifest_id=$5", s.ID, runID, until, s.ManifestID)
	if err != nil {
		return err
	}
	if n != 1 {
		return creativedocument.ErrNotFound
	}
	_, err = tx.Update(ctx, "creative_image_tiles", "staged_expires_at=$3", `staged_expires_at<$3 AND id IN
 (SELECT tile_id FROM creative_image_manifest_tiles WHERE account_id=$1 AND manifest_id=$2)`, s.ManifestID, until)
	return err
}

// AgentSelectionInTx consults the immutable submission first. A missing,
// expired or detached draft cannot turn a limited request into a full edit.
func AgentSelectionInTx(ctx context.Context, tx store.TxAccountScope, runID string) (*AgentSelection, error) {
	var raw []byte
	err := tx.QueryRow(ctx, "creative_run_inputs", "source_revision_snapshot",
		`run_id=$2 AND input_role='selection' AND batch_ordinal=0 AND source_revision_snapshot->>'kind'='image_context'`, runID).Scan(&raw)
	if errors.Is(err, store.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var snapshot struct {
		MaterialsVersion int                  `json:"materials_version"`
		Snapshot         string               `json:"selection_snapshot"`
		DocumentID       string               `json:"document_id"`
		Usage            string               `json:"selection_usage"`
		ID               string               `json:"selection_input_id"`
		Revision         creativeops.Revision `json:"revision"`
		Target           string               `json:"target"`
		Layers           []string             `json:"layer_ids"`
	}
	if err = json.Unmarshal(raw, &snapshot); err != nil {
		return nil, err
	}
	if snapshot.Snapshot != "" {
		sel, err := fetchedSelection(ctx, tx, runID, snapshot.DocumentID, snapshot.Snapshot, int64(snapshot.Revision))
		if sel != nil {
			sel.passive = snapshot.MaterialsVersion == 1 && sel.Usage == "reference"
		}
		return sel, err
	}
	if snapshot.ID == "" && snapshot.Usage == "" {
		return nil, nil
	}
	if len(snapshot.Layers) != 1 {
		return nil, store.ErrCreativeAccessDenied
	}
	s := AgentSelection{DocumentID: snapshot.DocumentID, Usage: snapshot.Usage, ID: snapshot.ID, Face: snapshot.Target, LayerID: snapshot.Layers[0], Revision: int64(snapshot.Revision)}
	err = tx.QueryRow(ctx, "creative_image_edit_inputs", "manifest_id", `
 id=$2 AND run_id=$3 AND document_id=$4 AND revision=$5 AND layer_id=$6 AND face=$7 AND usage=$8
 AND expires_at>clock_timestamp() AND kind='selection'`, s.ID, runID, s.DocumentID, s.Revision, s.LayerID, s.Face, s.Usage).Scan(&s.ManifestID)
	if errors.Is(err, store.ErrNoRows) {
		return nil, store.ErrCreativeAccessDenied
	}
	if err != nil {
		return nil, err
	}
	return &s, nil
}

func (in AgentContext) validateReview(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current) error {
	r, err := loadReview(ctx, tx, in.DocumentID, in.ResolutionID)
	if err != nil {
		return err
	}
	if len(in.LayerIDs) != 1 || in.LayerIDs[0] != r.Base.ID || in.SelectionInputID != "" || (r.Face == "mask") != (in.Target == "mask") || r.At != cur.Revision || r.State == "delegated" {
		return creativeops.ErrValidation
	}
	return r.check(ctx, tx, cur)
}
