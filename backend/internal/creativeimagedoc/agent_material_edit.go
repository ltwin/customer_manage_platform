package creativeimagedoc

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type materialAccess struct {
	entries    map[string]bool
	details    map[string]string
	candidates map[string]materialCandidate
	frozen     materialInput
}

type materialRequest struct {
	Op       string            `json:"op"`
	Selected bool              `json:"use_selected,omitempty"`
	EntryID  string            `json:"entry_id,omitempty"`
	Entries  []json.RawMessage `json:"entries,omitempty"`
}

type agentItem struct {
	Intent      string  `json:"intent"`
	EntryID     string  `json:"entry_id,omitempty"`
	Name        *string `json:"name,omitempty"`
	Description *string `json:"description,omitempty"`
	Selected    int     `json:"selection_index,omitempty"`
	Candidate   string  `json:"candidate_read_id,omitempty"`
	Derivative  *bool   `json:"as_derivative,omitempty"`
}

// Only records actually delivered to an earlier model step at this revision
// can identify targets. Directory summaries grant no layer read history.
func materialAccessInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit) (materialAccess, error) {
	var a materialAccess
	frozen, err := materialContext(ctx, tx, s)
	if err != nil {
		return a, err
	}
	a = materialAccess{entries: map[string]bool{}, details: map[string]string{}, candidates: map[string]materialCandidate{}, frozen: frozen}
	rows, err := tx.Query(ctx, "creative_image_agent_reads", "step_id,material_read", `
 run_id=$2 AND document_id=$3 AND revision=$4 AND material_read IS NOT NULL AND next_event=event_seq AND `+successfulDelivery+` AND EXISTS (
 SELECT 1 FROM creative_agent_steps a JOIN creative_agent_steps b ON (a.account_id,a.run_id)=(b.account_id,b.run_id)
 WHERE a.account_id=$1 AND a.id=creative_image_agent_reads.step_id AND a.run_id=$2
 AND a.tool_key='read_image_doc' AND a.state='succeeded' AND b.id=$5 AND b.state='prepared'
 AND a.ordinal<b.ordinal AND a.parent_model_step_id IS DISTINCT FROM b.parent_model_step_id)`, s.RunID, s.DocumentID, int64(in.Revision), s.StepID)
	if err != nil {
		return a, err
	}
	defer rows.Close()
	read := false
	for rows.Next() {
		var id string
		var proof materialEvidence
		if err = rows.Scan(&id, &proof); err != nil {
			return a, err
		}
		read = true
		if proof.DetailImage != "" && len(proof.Entries) == 1 {
			a.details[proof.DetailImage] = proof.Entries[0]
		}
		for _, k := range proof.Entries {
			a.entries[k] = true
		}
		if proof.Candidate != nil && (!proof.Library || in.Library) {
			a.candidates[digest(s.RunID, id)] = *proof.Candidate
		}
	}
	if err = rows.Err(); err != nil {
		return a, err
	}
	if !read {
		return a, creativeops.Explain(creativeops.ErrValidation, "先用 read_image_doc 的 materials 读取本工程素材")
	}
	return a, nil
}

func (a materialAccess) patch(item agentItem) (MaterialPatch, error) {
	p := MaterialPatch{Intent: item.Intent, EntryID: item.EntryID, Name: item.Name, Description: item.Description, AsDerivative: item.Derivative}
	if item.Selected < 0 || item.Selected > len(a.frozen.Choices) || item.Candidate != "" && item.Selected != 0 {
		return p, creativeops.ErrValidation
	}
	if p.Intent == "replace" {
		if !a.entries[p.EntryID] {
			return p, store.ErrCreativeAccessDenied
		}
	} else if p.Intent != "add" || p.EntryID != "" {
		return p, creativeops.ErrValidation
	}
	var name string
	switch {
	case item.Selected != 0:
		v := a.frozen.Choices[item.Selected-1]
		if v.Kind != "candidate" {
			return p, creativeops.ErrValidation
		}
		p.RevisionID, p.Source, name = &v.RevisionID, v.Source, v.Name
		if item.Intent == "add" {
			p.EntryID = v.EntryID
			if p.Description == nil {
				p.Description = &v.Description
			}
		}
	case item.Candidate != "":
		v, ok := a.candidates[item.Candidate]
		if !ok {
			return p, store.ErrCreativeAccessDenied
		}
		p.RevisionID, p.Source, name = &v.RevisionID, v.Source, v.Name
		if item.Intent == "add" {
			p.EntryID = uuid.NewString()
		}
	}
	if p.Intent == "add" && p.Name == nil {
		p.Name = &name
	}

	return p, nil
}

func (a materialAccess) compile(in materialRequest, cur creativedocument.Current) (materialCommand, []string, error) {
	op := materialCommand{Op: in.Op}
	if in.Op == removeMaterial {
		if in.Selected || in.Entries != nil || !a.entries[in.EntryID] {
			return op, nil, creativeops.ErrValidation
		}
		op.EntryID = in.EntryID
		return op, []string{in.EntryID}, nil
	}
	if in.EntryID != "" || in.Selected == (in.Entries != nil) {
		return op, nil, creativeops.ErrValidation
	}
	n := len(in.Entries)
	if in.Selected {
		n = len(a.frozen.Choices)
	}
	if n > MaxMaterials {
		return op, nil, materialCountLimit()
	}
	if n < 1 {
		return op, nil, creativeops.ErrValidation
	}
	ids := make([]string, 0, n)
	for j := range n {
		item := agentItem{}
		if in.Selected {
			item.Intent = "add"
			item.Selected = j + 1
		} else if err := decodeFields(in.Entries[j], &item); err != nil {
			return op, nil, &MaterialError{j, err}
		}
		p, err := a.patch(item)
		if err != nil {
			return op, nil, &MaterialError{j, err}
		}
		entry, err := json.Marshal(p)
		if err != nil {
			return op, nil, err
		}
		op.Entries = append(op.Entries, entry)
		ids = append(ids, p.EntryID)
	}
	if cur.UnitRevs[MaterialUnit] == 0 {
		rev := creativeops.Revision(cur.Revision)
		op.Base = &rev
	}
	return op, ids, nil
}

func agentMaterialEdit(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit, cur creativedocument.Current) (AgentEditResult, error) {
	var out AgentEditResult
	// A previous read from this document is checked below. Only the
	// directory must still match, except when creating it for the first time.
	if rev := int64(in.Revision); rev > cur.Revision || rev < cur.UnitRevs[MaterialUnit] || cur.UnitRevs[MaterialUnit] == 0 && rev != cur.Revision {
		return out, ErrResolutionStale
	}
	var request materialRequest
	if err := decodeFields(in.Operations[0], &request); err != nil {
		return out, err
	}
	access, err := materialAccessInTx(ctx, tx, s, in)
	if err != nil {
		return out, err
	}
	op, ids, err := access.compile(request, cur)
	if err != nil {
		return out, err
	}
	raw, err := json.Marshal(op)
	if err != nil {
		return out, err
	}
	b := agentBatch{Touched: []string{MaterialUnit}, Ops: []json.RawMessage{raw}}
	out, err = b.commit(ctx, tx, s, cur)
	if err != nil {
		return out, err
	}
	out.EntryCount = len(ids)
	if len(ids) <= 48 {
		out.EntryIDs = ids
	}
	return out, nil
}

// Compare resolved operations, not run-local handles, generated add IDs or
// the text "use_selected". Replacement and removal retain the target ID.
func materialIntent(ctx context.Context, tx store.TxAccountScope, s RunStep, raw json.RawMessage) (string, error) {
	var op struct {
		Op      string          `json:"op"`
		Target  string          `json:"entry_id"`
		Entries []MaterialPatch `json:"entries"`
	}
	if err := json.Unmarshal(raw, &op); err != nil {
		return "", err
	}
	for n := range op.Entries {
		if name := op.Entries[n].Name; name != nil {
			*name = strings.TrimSpace(*name)
		}
		if op.Entries[n].Intent == "add" {
			op.Entries[n].EntryID = ""
			if op.Entries[n].Description != nil && *op.Entries[n].Description == "" {
				op.Entries[n].Description = nil
			}
		}
	}
	return checkActionIntent(ctx, tx, s, digest("image_material", s.DocumentID, op), nil)
}

func (p *runPlan) onlyMaterialKeys(keys []string) bool {
	if len(keys) == 0 {
		return false
	}
	checked := 0
	for _, entry := range p.Entries {
		if !slices.Contains(keys, entry.Key) {
			continue
		}
		if !slices.Equal(entry.Units, []string{MaterialUnit}) || entry.Status == "pending" {
			return false
		}
		checked++
	}
	return checked == len(keys)
}
