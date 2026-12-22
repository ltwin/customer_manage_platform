package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Order is a property of this message. Neither a sorted directory nor the
// gateway's deduplicated image attachments can recover it.
type MaterialChoice struct {
	Kind        string          `json:"kind"`
	EntryID     string          `json:"entry_id"`
	RevisionID  string          `json:"content_revision_id"`
	Source      *MaterialSource `json:"source,omitempty"`
	Name        string          `json:"name,omitempty"`
	Description string          `json:"description,omitempty"`
}

type materialInput struct {
	CanvasID  string               `json:"-"`
	Version   int                  `json:"materials_version"`
	Directory creativeops.Revision `json:"materials_revision,omitempty"`
	Choices   []MaterialChoice     `json:"material_selection,omitempty"`
}

func checkMaterialSelection(ctx context.Context, tx store.TxAccountScope, canvas string, in AgentContext, cur creativedocument.Current, d DocumentState) error {
	if !MaterialsEnabled() || cur.UnitRevs[MaterialUnit] != int64(in.MaterialsRevision) || len(in.MaterialSelection) > MaxMaterials {
		return ErrResolutionStale
	}
	if len(in.MaterialSelection) == 0 {
		return nil
	}
	ms, err := readMaterials(ctx, tx, cur, d)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	for j, item := range in.MaterialSelection {
		err := item.checkChoice(canvas, ms)
		if err != nil || seen[item.EntryID] {
			if err == nil {
				err = creativeops.ErrValidation
			}
			return &MaterialError{j, err}
		}
		seen[item.EntryID] = true
	}
	return nil
}

func (v MaterialChoice) checkChoice(canvas string, ms Materials) error {
	if !validEntryID(v.EntryID) || !strings.HasPrefix(v.RevisionID, "ccrv_") || len(v.RevisionID) > 128 {
		return creativeops.ErrValidation
	}
	switch v.Kind {
	case "entry":
		if v.Source != nil || v.Name != "" || v.Description != "" || ms[v.EntryID].RevisionID != v.RevisionID {
			return ErrResolutionStale
		}
	case "candidate":
		// A stale candidate is still part of the selection. Validate actual
		// ownership on use, never turn these unverified locators into read rights.
		if v.Source == nil || v.Source.CanvasID != "" && v.Source.CanvasID != canvas || ms[v.EntryID].RevisionID != "" ||
			!((Material{Name: v.Name, Description: v.Description, RevisionID: v.RevisionID}).valid()) {
			return creativeops.ErrValidation
		}
	default:
		return creativeops.ErrValidation
	}
	return nil
}

func materialContext(ctx context.Context, tx store.TxAccountScope, s RunStep) (materialInput, error) {
	var m materialInput
	if !MaterialsEnabled() {
		return m, creativeops.ErrToolUnavailable
	}
	var raw []byte
	err := tx.QueryRow(ctx, "creative_run_inputs", "source_revision_snapshot", `run_id=$2 AND batch_ordinal=0 AND input_role='selection' AND source_revision_snapshot->>'kind'='image_context' AND source_revision_snapshot->>'document_id'=$3 AND source_revision_snapshot->>'materials_version'='1'`, s.RunID, s.DocumentID).Scan(&raw)
	if errors.Is(err, store.ErrNoRows) {
		return m, store.ErrCreativeAccessDenied
	}
	if err != nil {
		return m, err
	}
	if err = json.Unmarshal(raw, &m); err != nil || m.Version != 1 {
		return m, store.ErrCreativeAccessDenied
	}
	err = tx.QueryRow(ctx, "creative_agent_runs", "canvas_id", "id=$2", s.RunID).Scan(&m.CanvasID)
	return m, err
}

type MaterialQuery struct {
	Query       string `json:"query,omitempty"`
	EntryID     string `json:"entry_id,omitempty"`
	Next        string `json:"cursor,omitempty"`
	Selection   int    `json:"selection_index,omitempty"`
	CheckSource bool   `json:"check_source,omitempty"`
	NodeID      string `json:"node_id,omitempty"`
	AssetID     string `json:"asset_id,omitempty"`
	ViewIndex   int    `json:"view_index,omitempty"`
}

type materialSummary struct {
	EntryID     string `json:"entry_id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Truncated   bool   `json:"truncated,omitempty"`
	RevisionID  string `json:"content_revision_id,omitempty"`
	Derived     string `json:"derived_from,omitempty"`
	View        string `json:"view,omitempty"`
}

type materialCandidate struct {
	RevisionID string          `json:"content_revision_id"`
	Name       string          `json:"name"`
	Source     *MaterialSource `json:"source"`
}

type AgentMaterialPage struct {
	Revision    string             `json:"directory_revision"`
	Entries     []materialSummary  `json:"entries"`
	Total       int                `json:"total"`
	Next        string             `json:"next_cursor,omitempty"`
	More        bool               `json:"has_more"`
	Status      string             `json:"status,omitempty"`
	Candidate   *materialCandidate `json:"candidate,omitempty"`
	Views       []string           `json:"available_views,omitempty"`
	FromLibrary bool               `json:"from_library,omitempty"`
}

type materialEvidence struct {
	DetailImage  string             `json:"detail_image,omitempty"`
	Entries      []string           `json:"entries"`
	Candidate    *materialCandidate `json:"candidate,omitempty"`
	PreviewEntry string             `json:"preview_entry,omitempty"`
	Library      bool               `json:"library,omitempty"`
}

func (p *AgentMaterialPage) evidence(preview *string) materialEvidence {
	e := materialEvidence{Candidate: p.Candidate, Library: p.FromLibrary, Entries: []string{}}
	for _, item := range p.Entries {
		e.Entries = append(e.Entries, item.EntryID)
		if item.RevisionID != "" && p.Status != "restricted" {
			e.DetailImage = item.RevisionID
		}
		if preview != nil && *preview == item.RevisionID && p.Candidate == nil {
			e.PreviewEntry = item.EntryID
		}
	}
	return e
}

func summary(id string, v Material, full bool) materialSummary {
	item := materialSummary{EntryID: id, Name: v.Name, Description: v.Description}
	if v.Source != nil {
		item.View = v.Source.View
	}
	if full {
		item.RevisionID = v.RevisionID
		item.Derived = v.DerivedFrom
		return item
	}
	if utf8.RuneCountInString(item.Name) > 60 {
		item.Name = string([]rune(item.Name)[:60])
		item.Truncated = true
	}
	if utf8.RuneCountInString(item.Description) > 72 {
		item.Description = string([]rune(item.Description)[:72])
		item.Truncated = true
	}
	return item
}

func (q MaterialQuery) offset(doc, rev string) (int, string, error) {
	prefix := digest(doc, rev, q.Query) + ":"
	if q.Next == "" {
		return 0, prefix, nil
	}
	offset, err := strconv.Atoi(strings.TrimPrefix(q.Next, prefix))
	if !strings.HasPrefix(q.Next, prefix) || err != nil || offset < 1 {
		return 0, "", ErrResolutionStale
	}
	return offset, prefix, nil
}

func (out *AgentRead) size() int {
	b, _ := json.Marshal(out)
	return len(b)
}

func (out *AgentRead) searchMaterials(ms Materials, q MaterialQuery, limit int) error {
	page := out.Materials
	at, prefix, err := q.offset(out.DocumentID, page.Revision)
	if err != nil {
		return err
	}
	keys := slices.Sorted(maps.Keys(ms))
	filter := strings.ToLower(strings.TrimSpace(q.Query))
	keys = slices.DeleteFunc(keys, func(k string) bool {
		v := ms[k]
		return !strings.Contains(strings.ToLower(v.Name+"\n"+v.Description), filter)
	})
	page.Total = len(keys)
	if at != 0 && at >= len(keys) {
		return ErrResolutionStale
	}
	// Count the actual encoded envelope. Reserve enough for a continuation and
	// stop before adding a row instead of truncating JSON or silently dropping it.
	left := limit - out.size() - len(prefix) - 42
	for pos, id := range keys[at:] {
		m := summary(id, ms[id], false)
		b, _ := json.Marshal(m)
		if len(b)+1 > left || len(page.Entries) >= 48 {
			if pos == 0 {
				return creativeops.Explain(creativeops.ErrValidation, "请缩小素材检索范围")
			}
			page.Next = prefix + strconv.Itoa(at+pos)
			page.More = true
			break
		}
		left -= len(b) + 1
		page.Entries = append(page.Entries, m)
	}
	return nil
}

func (out *AgentRead) projectMaterials(ctx context.Context, tx store.TxAccountScope, s RunStep, cur creativedocument.Current, d DocumentState, in AgentReadRequest, preview bool, limit int) (AgentRead, error) {
	q := *in.Materials
	if in.Run != "" || in.ResolutionID != "" || len(in.IDs) != 0 || q.Selection < 0 || q.ViewIndex < 0 {
		return *out, creativeops.ErrValidation
	}
	frozen, err := materialContext(ctx, tx, s)
	if err != nil {
		return *out, err
	}
	ms, err := readMaterials(ctx, tx, cur, d)
	if err != nil {
		return *out, err
	}
	out.SourceNodeID = ""
	out.Materials = &AgentMaterialPage{Revision: decimal(cur.UnitRevs[MaterialUnit]), Entries: []materialSummary{}}
	if q.Selection > 0 {
		if q.Selection > len(frozen.Choices) || q.EntryID != "" || q.NodeID != "" || q.AssetID != "" {
			return *out, creativeops.ErrValidation
		}
		chosen := frozen.Choices[q.Selection-1]
		if chosen.Kind == "entry" {
			if ms[chosen.EntryID].RevisionID != chosen.RevisionID {
				return *out, ErrResolutionStale
			}
			q.EntryID = chosen.EntryID
		}
	}
	if q.EntryID == "" && q.NodeID == "" && q.AssetID == "" && q.Selection == 0 {
		if q.CheckSource || q.ViewIndex > 0 {
			return *out, creativeops.ErrValidation
		}
		err = out.searchMaterials(ms, q, limit)
	} else {
		if q.Query != "" || q.Next != "" {
			return *out, creativeops.ErrValidation
		}
		err = out.materialDetails(ctx, tx, ms, q, frozen, in.Library, preview)
	}
	if err != nil {
		return *out, err
	}
	if out.size() > limit {
		return *out, creativeops.Explain(creativeops.ErrValidation, "素材详情过长，请缩小读取范围")
	}
	return *out, nil
}

func (out *AgentRead) materialDetails(ctx context.Context, tx store.TxAccountScope, ms Materials, q MaterialQuery, m materialInput, library, preview bool) error {
	p := out.Materials
	var show string
	var err error
	switch {
	case q.EntryID != "":
		if q.NodeID != "" || q.AssetID != "" || q.ViewIndex != 0 && !q.CheckSource {
			return creativeops.ErrValidation
		}
		entry, ok := ms[q.EntryID]
		if !ok {
			return creativedocument.ErrNotFound
		}
		p.Entries = []materialSummary{summary(q.EntryID, entry, true)}
		p.Total = 1
		show = entry.RevisionID
		if q.CheckSource {
			show, err = p.checkSource(ctx, tx, m.CanvasID, q, library, entry)
		}
	case q.Selection > 0:
		if q.ViewIndex != 0 || q.CheckSource {
			return creativeops.ErrValidation
		}
		show, err = p.selectedCandidate(ctx, tx, m.Choices[q.Selection-1], library)
	default:
		if q.CheckSource {
			return creativeops.ErrValidation
		}
		show, err = p.inspectCandidate(ctx, tx, m.CanvasID, q, library, Material{})
	}
	if err != nil {
		if errors.Is(err, store.ErrNoRows) || errors.Is(err, creativecontent.ErrNotFound) || errors.Is(err, creativecontent.ErrMissingRoot) || errors.Is(err, creativecontent.ErrUsageDenied) || errors.Is(err, creativeops.ErrValidation) {
			p.Status = "unavailable"
			p.Candidate = nil
			return nil
		}
		return err
	}
	if show == "" {
		return nil
	}
	_, err = creativecontent.RequireUsableShared(ctx, tx, show, "display")
	if errors.Is(err, creativecontent.ErrNotFound) || errors.Is(err, creativecontent.ErrMissingRoot) || errors.Is(err, creativecontent.ErrUsageDenied) {
		p.Status = "restricted"
		p.Candidate = nil
		return nil
	}
	if err != nil {
		return err
	}
	if preview {
		out.PreviewID = show
	} else if p.Status == "" {
		p.Status = "metadata_only"
	}
	return nil
}

func (p *AgentMaterialPage) checkSource(ctx context.Context, tx store.TxAccountScope, canvas string, q MaterialQuery, library bool, entry Material) (string, error) {
	if entry.Source == nil {
		p.Status = "no_source"
		return "", nil
	}
	if entry.Source.CanvasID != "" && entry.Source.CanvasID != canvas {
		p.Status = "unavailable"
		return "", nil
	}
	q.AssetID, q.NodeID = entry.Source.AssetID, entry.Source.NodeID
	return p.inspectCandidate(ctx, tx, canvas, q, library, entry)
}

// An uncollected library image is still a library source. An explicitly
// chosen position can be filed locally without disclosing its bytes.
func (p *AgentMaterialPage) selectedCandidate(ctx context.Context, tx store.TxAccountScope, v MaterialChoice, library bool) (string, error) {
	if v.Source == nil || v.Kind != "candidate" {
		return "", creativeops.ErrValidation
	}
	if v.Source.AssetID != "" {
		if !library {
			p.Status = "unavailable"
			return "", nil
		}
		p.FromLibrary = true
	}
	if err := checkMaterialImage(ctx, tx, v.RevisionID, v.Source); err != nil {
		return "", err
	}
	p.Candidate = &materialCandidate{v.RevisionID, v.Name, v.Source}
	return v.RevisionID, nil
}

func checkMaterialImage(ctx context.Context, tx store.TxAccountScope, id string, s *MaterialSource) error {
	img, err := requireMaterialImage(ctx, tx, id)
	if err != nil {
		return err
	}
	return checkMaterialOrigin(ctx, tx, img, MaterialPatch{Source: s})
}

func (p *AgentMaterialPage) inspectCandidate(ctx context.Context, tx store.TxAccountScope, canvas string, q MaterialQuery, library bool, entry Material) (string, error) {
	var rev, title string
	var err error
	var source MaterialSource
	if q.AssetID != "" {
		if !library || q.NodeID != "" {
			p.Status = "unavailable"
			return "", nil
		}
		source.AssetID = q.AssetID
		p.FromLibrary = true
		err = tx.QueryRow(ctx, "creative_assets", "content_revision_id,title", "id=$2 AND deleted_at IS NULL AND kind IN ('image','character')", q.AssetID).Scan(&rev, &title)
	} else {
		source.NodeID = q.NodeID
		source.CanvasID = canvas
		err = tx.QueryRow(ctx, "creative_nodes", "content_revision_id,title", "id=$2 AND canvas_id=$3 AND type_key IN ('core.image','core.character') AND content_revision_id IS NOT NULL", q.NodeID, canvas).Scan(&rev, &title)
	}
	if err != nil {
		return "", err
	}
	v, err := creativecontent.RequireUsableShared(ctx, tx, rev, "display")
	if err != nil {
		return "", err
	}
	id := v.ID
	switch {
	case v.Kind == creativecontent.CharacterKind && v.Payload.Character != nil:
		source.Kind = "character_view"
		source.CardRevisionID = rev
		views := v.Payload.Character.Views
		index := q.ViewIndex
		if index == 0 && entry.Source != nil && entry.Source.CardRevisionID == rev {
			index = entry.Source.ViewIndex
		}
		if index < 1 || index > len(views) {
			p.Status = "choose_view"
			for j, view := range views {
				p.Views = append(p.Views, fmt.Sprintf("%d %s", j+1, view.View))
			}
			return "", nil
		}
		source.ViewIndex = index
		source.View = views[index-1].View
		id = views[index-1].ContentRevisionID
	case v.Kind == "image" && q.ViewIndex == 0:
		source.Kind = "canvas_image"
		if q.AssetID != "" {
			source.Kind = "asset_image"
		}
		source.RevisionID = id
	default:
		return "", creativeops.ErrValidation
	}
	if err = checkMaterialImage(ctx, tx, id, &source); err != nil {
		return "", err
	}
	p.Candidate = &materialCandidate{id, title, &source}
	p.Status = "candidate"
	if entry.Source != nil {
		p.Status = "updated"
		if source == *entry.Source {
			p.Status = "current"
		}
	}
	return id, nil
}
