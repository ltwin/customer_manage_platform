package creativeimagedoc

import (
	"context"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// ImageConflict is returned only after an authorized read. Never include
// payloads, program text, source roots or field values in the tool result.
type ImageConflict struct{ AgentEditResult }

func (e *ImageConflict) Error() string { return e.Message }
func (e *ImageConflict) Unwrap() error { return ErrResolutionStale }

type conflictChange struct {
	Revision string              `json:"revision"`
	Kind     string              `json:"kind"`
	Actor    string              `json:"actor"`
	Units    []string            `json:"units,omitempty"`
	Fields   map[string][]string `json:"fields,omitempty"`
}

func conflictResult(doc string, base, revision int64, units []string, events []store.ImageEventRow) AgentEditResult {
	out := AgentEditResult{DocumentID: doc, BasedOn: decimal(base), Revision: decimal(revision), Status: "conflict", Units: units,
		Message: "图像已有新改动，本次操作未写入。",
		Hint:    "先用 read_image_doc 重读文档和相关图层，核对已完成的步骤及创作者的修改和决定。只重新规划未完成的部分，不得覆盖人工修改或重做已撤回的内容。"}
	if slices.Contains(units, "layers") {
		out.Message = "图层结构已变化，本次操作未写入。"
	}
	for _, event := range events[:min(len(events), 6)] {
		e := projectEvent(event)
		change := conflictChange{Revision: e.Revision, Kind: e.Kind, Actor: e.Actor, Units: e.Units[:min(len(e.Units), 8)], Fields: map[string][]string{}}
		for _, unit := range change.Units {
			if fields := event.FieldWrites[unit]; len(fields) > 0 {
				change.Fields[unit] = fields[:min(len(fields), 8)]
				out.MoreChanges = out.MoreChanges || len(fields) > 8
			}
		}
		out.Changes = append(out.Changes, change)
		out.MoreChanges = out.MoreChanges || len(e.Units) > 8 || e.Truncated
	}
	out.MoreChanges = out.MoreChanges || len(events) > len(out.Changes)
	return out
}

func (j *pageJob) conflicts(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current) (*ImageConflict, error) {
	units, events, err := (agentBatch{Touched: j.Touched}).conflicts(ctx, tx, j.Base, cur, j.Sequence)
	if err != nil || len(units) == 0 {
		return nil, err
	}
	if slices.Equal(units, []string{"layers"}) {
		ok, err := j.canAppendPaint(ctx, tx, cur, events)
		if err != nil || ok {
			return nil, err
		}
	}
	return &ImageConflict{conflictResult(j.DocumentID, j.Revision, cur.Revision, units, events)}, nil
}
