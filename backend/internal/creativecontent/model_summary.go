package creativecontent

import (
	"bytes"
	"context"
	"encoding/json"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// ModelSummary matches the wire shape of OpenAPI CreativeSceneModel without
// exposing generator.code or depending on creativescene. When a referenced
// model is missing, revoked, or incomplete, Usable is false and nullable fields
// serialize as null.
type ModelSummary struct {
	ContentID string          `json:"content_id"`
	Usable    bool            `json:"usable"`
	Manifest  json.RawMessage `json:"manifest"`
	Generator json.RawMessage `json:"generator"`
	NameHint  *string         `json:"name_hint"`
	Faces     json.RawMessage `json:"faces"`
	Import    json.RawMessage `json:"import,omitempty"`
	Merge     json.RawMessage `json:"merge,omitempty"`
	Rig       json.RawMessage `json:"rig,omitempty"`
}

// ReadModelSummaries reads code-free summaries for model revision IDs in a
// fixed number of snapshot queries (for single-asset assembly details).
func ReadModelSummaries(ctx context.Context, tx store.ReadTxAccountScope, ids []string) (map[string]ModelSummary, error) {
	if len(ids) == 0 {
		return map[string]ModelSummary{}, nil
	}
	batch, err := ReadDisplayBatch(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	return buildModelSummaries(ids, batch), nil
}

// ReadModelSummariesInTx is ReadModelSummaries inside a write transaction.
func ReadModelSummariesInTx(ctx context.Context, tx store.TxAccountScope, ids []string) (map[string]ModelSummary, error) {
	if len(ids) == 0 {
		return map[string]ModelSummary{}, nil
	}
	batch, err := ReadDisplayBatchInTx(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	return buildModelSummaries(ids, batch), nil
}

func buildModelSummaries(ids []string, batch map[string]DisplayResult) map[string]ModelSummary {
	out := make(map[string]ModelSummary, len(ids))
	for _, id := range ids {
		res := batch[id]
		summary := ModelSummary{ContentID: res.Revision.ContentID}
		if res.Err == nil && res.Revision.Kind == "model" && len(res.Revision.Payload.Model) > 0 {
			if populated, ok := modelSummaryFromRevision(res.Revision); ok {
				summary = populated
			}
		}
		out[id] = summary
	}
	return out
}

func modelSummaryFromRevision(r Revision) (ModelSummary, bool) {
	r = WithoutModelCode(r)
	var m struct {
		Format    string          `json:"format"`
		Manifest  json.RawMessage `json:"manifest"`
		Generator json.RawMessage `json:"generator"`
		NameHint  string          `json:"name_hint"`
		Faces     json.RawMessage `json:"faces"`
		Import    json.RawMessage `json:"import"`
		Merge     json.RawMessage `json:"merge"`
		Rig       json.RawMessage `json:"rig"`
	}
	if json.Unmarshal(r.Payload.Model, &m) != nil || m.Format != "glb" || !isJSONObject(m.Manifest) || !isJSONObject(m.Generator) {
		return ModelSummary{}, false
	}
	summary := ModelSummary{
		ContentID: r.ContentID,
		Usable:    true,
		Manifest:  m.Manifest,
		Generator: m.Generator,
		Faces:     nonNullRaw(m.Faces),
		Import:    nonNullRaw(m.Import),
		Merge:     nonNullRaw(m.Merge),
		Rig:       nonNullRaw(m.Rig),
	}
	if m.NameHint != "" {
		hint := m.NameHint
		summary.NameHint = &hint
	}
	return summary, true
}

func nonNullRaw(raw json.RawMessage) json.RawMessage {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	return raw
}
