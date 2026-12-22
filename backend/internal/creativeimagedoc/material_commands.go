package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	putMaterial    = "put_image_material"
	removeMaterial = "remove_image_material"
)

type MaterialPatch struct {
	Intent       string          `json:"intent"`
	EntryID      string          `json:"entry_id"`
	Name         *string         `json:"name,omitempty"`
	Description  *string         `json:"description,omitempty"`
	RevisionID   *string         `json:"content_revision_id,omitempty"`
	Source       *MaterialSource `json:"source,omitempty"`
	AsDerivative *bool           `json:"as_derivative,omitempty"`
}

type materialCommand struct {
	Op      string                `json:"op"`
	Base    *creativeops.Revision `json:"base_document_revision,omitempty"`
	Entries []json.RawMessage     `json:"entries,omitempty"`
	EntryID string                `json:"entry_id,omitempty"`
}

// Source locators describe a verified origin, never ownership.
func (s *MaterialSource) UnmarshalJSON(raw []byte) error {
	type plain MaterialSource
	if err := decodeFields(raw, (*plain)(s)); err != nil {
		return err
	}
	switch s.Kind {
	case "asset_image":
		if s.AssetID != "" && s.RevisionID != "" && *s == (MaterialSource{Kind: s.Kind, AssetID: s.AssetID, RevisionID: s.RevisionID}) {
			return nil
		}
	case "canvas_image":
		if s.CanvasID != "" && s.NodeID != "" && s.RevisionID != "" && *s == (MaterialSource{Kind: s.Kind, CanvasID: s.CanvasID, NodeID: s.NodeID, RevisionID: s.RevisionID}) {
			return nil
		}
	case "character_view":
		if s.CardRevisionID != "" && s.ViewIndex >= 1 && s.ViewIndex <= creativecontent.MaxCharacterViews && s.View != "" &&
			s.RevisionID == "" && (s.AssetID != "" && s.CanvasID == "" && s.NodeID == "" || s.AssetID == "" && s.CanvasID != "" && s.NodeID != "") {
			return nil
		}
	}
	return creativeops.ErrValidation
}

func materialOp(ops []json.RawMessage) bool {
	if len(ops) != 1 {
		return false
	}
	var k struct {
		Op string `json:"op"`
	}
	return json.Unmarshal(ops[0], &k) == nil && (k.Op == putMaterial || k.Op == removeMaterial)
}

func (op materialCommand) validate(cur creativedocument.Current) error {
	r := cur.UnitRevs[MaterialUnit]
	if op.Op == removeMaterial {
		if !validEntryID(op.EntryID) || op.Base != nil || op.Entries != nil || r == 0 {
			return creativeops.ErrValidation
		}
		return nil
	}
	if op.Op != putMaterial || op.EntryID != "" || len(op.Entries) == 0 || (r == 0) != (op.Base != nil) {
		return creativeops.ErrValidation
	}
	if len(op.Entries) > MaxMaterials {
		return materialCountLimit()
	}
	if op.Base != nil && int64(*op.Base) != cur.Revision {
		now := creativeops.Revision(cur.Revision)
		return &creativedocument.ConflictError{Conflicts: []creativedocument.Conflict{{Unit: "*", ExpectedRev: op.Base, CurrentRev: &now}}}
	}
	return nil
}

func (p MaterialPatch) merge(ms Materials, batch bool) (Material, error) {
	m, exists := ms[p.EntryID]
	if !validEntryID(p.EntryID) {
		return m, creativeops.ErrValidation
	}
	switch p.Intent {
	case "add":
		if exists || p.Name == nil || p.RevisionID == nil || p.AsDerivative != nil {
			return m, creativeops.ErrValidation
		}
	case "replace":
		if !exists || batch || p.Name == nil && p.Description == nil && p.RevisionID == nil {
			return m, creativeops.ErrValidation
		}
	default:
		return m, creativeops.ErrValidation
	}
	if p.Name != nil {
		m.Name = strings.TrimSpace(*p.Name)
	}
	setField(&m.Description, p.Description)
	switch {
	case p.RevisionID == nil:
		if p.Source != nil || p.AsDerivative != nil {
			return m, creativeops.ErrValidation
		}
	case p.AsDerivative != nil:
		if !*p.AsDerivative || *p.RevisionID == m.RevisionID {
			return m, creativeops.ErrValidation
		}
		// The incoming source proves this particular image (including one
		// card view). Keep the entry's original source for future comparisons.
		if m.DerivedFrom == "" {
			m.DerivedFrom = m.RevisionID
		}
		m.RevisionID = *p.RevisionID
	default:
		m.Source = p.Source
		m.DerivedFrom = ""
		m.RevisionID = *p.RevisionID
	}
	if !m.valid() {
		return m, creativeops.ErrValidation
	}
	return m, nil
}

func (op materialCommand) update(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, ms Materials) error {
	if op.Op == removeMaterial {
		if _, ok := ms[op.EntryID]; !ok {
			return creativeops.ErrValidation
		}
		delete(ms, op.EntryID)
		return nil
	}
	// Lock immutable content in the same order in competing documents. Keep the
	// caller's order for reporting errors and the identity of repeated images.
	pending := map[string][]int{}
	input := make([]MaterialPatch, len(op.Entries))
	for idx, raw := range op.Entries {
		p := &input[idx]
		if err := decodeFields(raw, p); err != nil {
			return &MaterialError{idx, creativeops.ErrValidation}
		}
		next, err := p.merge(ms, len(input) > 1)
		if err != nil {
			return &MaterialError{idx, err}
		}
		ms[p.EntryID] = next
		if p.RevisionID != nil {
			pending[*p.RevisionID] = append(pending[*p.RevisionID], idx)
		}
	}
	if len(ms) > MaxMaterials {
		return materialCountLimit()
	}
	for _, revision := range slices.Sorted(maps.Keys(pending)) {
		img, err := requireMaterialImage(ctx, tx, revision)
		if err != nil {
			return &MaterialError{pending[revision][0], err}
		}
		for _, index := range pending[revision] {
			if err = checkMaterialOrigin(ctx, tx, img, input[index]); err != nil {
				return &MaterialError{index, err}
			}
		}
	}
	return rejectReusedIDs(ctx, tx, cur, input)
}

// A previously removed entry can only return through a verified undo.
func rejectReusedIDs(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, items []MaterialPatch) error {
	if cur.UnitRevs[MaterialUnit] == 0 && cur.Revision == 1 || items[0].Intent != "add" {
		return nil
	}
	ids := make([]string, len(items))
	for j, p := range items {
		ids[j] = p.EntryID
	}
	var fields []byte
	err := tx.QueryRow(ctx, "creative_image_actions", "field_writes", `document_id=$2 AND (field_writes->'cg:materials') ?| $3::text[]`, cur.Document.ID, ids).Scan(&fields)
	if errors.Is(err, store.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var keys map[string][]string
	if err = json.Unmarshal(fields, &keys); err != nil {
		return err
	}
	for j, id := range ids {
		if slices.Contains(keys[MaterialUnit], id) {
			return &MaterialError{j, creativeops.ErrValidation}
		}
	}
	return nil
}

// A source may lose its last owner between selection and adoption. Only
// normalize this on lookup. Missing roots while saving are integrity errors.
func requireMaterialImage(ctx context.Context, tx store.TxAccountScope, id string) (creativecontent.Revision, error) {
	v, err := creativecontent.RequireUsable(ctx, tx, id, "display")
	if errors.Is(err, creativecontent.ErrMissingRoot) {
		return v, creativecontent.ErrNotFound
	}
	return v, err
}

func checkMaterialOrigin(ctx context.Context, tx store.TxAccountScope, img creativecontent.Revision, p MaterialPatch) error {
	if img.Kind != "image" {
		return creativeops.ErrValidation
	}
	s := p.Source
	if s == nil {
		return checkIndependentImage(ctx, tx, img.ID, p.AsDerivative != nil)
	}
	r := img
	if s.Kind == "character_view" {
		card, err := requireMaterialImage(ctx, tx, s.CardRevisionID)
		if err != nil {
			return err
		}
		if !s.matchesView(card, img.ID) {
			return creativeops.ErrValidation
		}
		r = card
	} else if s.RevisionID != img.ID {
		return creativeops.ErrValidation
	}
	var held string
	var err error
	if s.AssetID != "" {
		err = tx.QueryRowForShare(ctx, "creative_assets", "content_revision_id", "id=$2 AND deleted_at IS NULL AND kind=$3 AND content_id=$4", s.AssetID, r.Kind, r.ContentID).Scan(&held)
	} else {
		err = tx.QueryRowForShare(ctx, "creative_nodes", "content_revision_id", "id=$2 AND canvas_id=$3 AND type_key=$4 AND content_id=$5 AND content_revision_id IS NOT NULL", s.NodeID, s.CanvasID, "core."+r.Kind, r.ContentID).Scan(&held)
	}
	if errors.Is(err, store.ErrNoRows) || err == nil && held != r.ID {
		return creativeops.ErrValidation
	}
	return err
}

func (s MaterialSource) matchesView(card creativecontent.Revision, id string) bool {
	c := card.Payload.Character
	if card.Kind != creativecontent.CharacterKind || c == nil || s.ViewIndex < 1 || s.ViewIndex > len(c.Views) {
		return false
	}
	view := c.Views[s.ViewIndex-1]
	return view.ContentRevisionID == id && view.View == s.View
}

func applyMaterials(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, raw json.RawMessage) (creativedocument.Snapshot, creativedocument.Changes, error) {
	var op materialCommand
	var s creativedocument.Snapshot
	var c creativedocument.Changes
	if err := decodeFields(raw, &op); err != nil {
		return s, c, err
	}
	if err := op.validate(cur); err != nil {
		return s, c, err
	}
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return s, c, err
	}
	before, err := readMaterials(ctx, tx, cur, d)
	if err != nil {
		return s, c, err
	}
	ms := maps.Clone(before)
	if err = op.update(ctx, tx, cur, ms); err != nil {
		return s, c, err
	}
	if len(compareEntries(before, ms)) == 0 {
		return s, c, creativeops.Explain(creativeops.ErrValidation, "素材没有变化")
	}
	s, err = saveMaterials(ctx, tx, cur.Document.ID, d, ms)
	c.Changed = []string{MaterialUnit}
	return s, c, err
}

// The content row is already locked. An independent image must have been
// saved, never merely staged by an import, a preview or an unfinished job.
func checkIndependentImage(ctx context.Context, tx store.TxAccountScope, id string, derivative bool) error {
	ok, err := tx.Exists(ctx, "creative_node_versions", "content_revision_id=$2 AND deleted_at IS NULL", id)
	if err != nil || ok {
		return err
	}
	if !derivative {
		return creativeops.ErrValidation
	}
	ok, err = tx.Exists(ctx, "creative_assets", "kind='image' AND deleted_at IS NULL AND content_revision_id=$2", id)
	if err != nil || ok {
		return err
	}
	ok, err = tx.Exists(ctx, "creative_nodes", "type_key='core.image' AND content_revision_id=$2", id)
	if err == nil && !ok {
		return creativeops.ErrValidation
	}
	return err
}
