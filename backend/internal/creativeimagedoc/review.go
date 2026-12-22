package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type reviewStart struct {
	Doc       string               `json:"document_id"`
	At        creativeops.Revision `json:"at_revision"`
	Direction string               `json:"direction"`
	Run       string               `json:"run_id,omitempty"`
	Plan      string               `json:"plan_id,omitempty"`
	Key       string               `json:"key,omitempty"`
	Source    creativeops.Revision `json:"source_revision,omitempty"`
}

// Only the layer under review is frozen. Its roots are held by the three
// referenced revisions. Never persist (or accept from the browser) a full
// replacement image, a dependency list, or a caller-selected inverse.
type reviewPlan struct {
	Grant                                    *resolutionGrant `json:",omitempty"`
	Doc, ID, Key, Run, Direction, Unit, Face string
	At, Seq                                  int64
	Base, Proposal                           Layer
	Expected                                 map[string]int64
	Pixel                                    *PixelMerge
	Evidence                                 []int64
	Alignment, CopyOnly                      bool
}
type reviewRecord struct {
	reviewPlan
	State, Grantee, Region, Strategy, Operation string
}

func (in reviewStart) lock(ctx context.Context, tx store.TxAccountScope) (creativedocument.Current, error) {
	if in.Doc == "" || in.At < 1 || (in.Direction != "undo" && in.Direction != "redo") {
		return creativedocument.Current{}, creativeops.ErrValidation
	}
	if in.Run != "" && in.Key != "" && in.Plan != "" && in.Source == 0 {
		return lockRun(ctx, tx, in.Doc, in.Run)
	}
	if in.Run != "" || in.Key != "" || in.Plan != "" || in.Source < 2 || in.Source > in.At {
		return creativedocument.Current{}, creativeops.ErrValidation
	}
	return creativedocument.LockCurrentInTx(ctx, tx, in.Doc, TypeKey)
}

func (in reviewStart) timeline(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current) ([]store.ImageEventRow, error) {
	if in.Run != "" {
		p, err := projectRun(ctx, tx, cur, in.Run)
		if err != nil {
			return nil, err
		}
		if p.Truncated || p.PlanID != in.Plan {
			return nil, ErrResolutionStale
		}
		for _, e := range p.Entries {
			if e.Key == in.Key && e.Status != "pending" && e.reverted == (in.Direction == "redo") {
				i := slices.IndexFunc(p.events, func(ev store.ImageEventRow) bool { return ev.ID == e.event.ID })
				if i >= 0 {
					timeline := slices.Clone(p.events[i:])
					timeline[0] = e.event
					return timeline, nil
				}
			}
		}
		return nil, ErrResolutionStale
	}
	evs, err := tx.ImageEvents(ctx, in.Doc, int64(in.Source), historyLimit+1)
	if err != nil {
		return nil, err
	}
	if len(evs) == 0 || len(evs) > historyLimit {
		return nil, ErrResolutionStale
	}
	slices.Reverse(evs)
	if evs[0].Actor != "photographer" || evs[0].ID == "" || evs[0].Revision != int64(in.Source) {
		return nil, ErrResolutionStale
	}
	return evs, nil
}

func StartResolution(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return prepareCommand(ctx, scope, c, "image_document.review", "manual_write", func(tx store.TxAccountScope, in reviewStart) (creativeops.Outcome, error) {
		cur, err := in.lock(ctx, tx)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if cur.Revision != int64(in.At) || cur.Document.TrashedAt != nil {
			return creativeops.Outcome{}, ErrResolutionStale
		}
		events, err := in.timeline(ctx, tx, cur)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		plan, err := in.build(ctx, tx, cur, events)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		err = tx.Insert(ctx, "creative_image_resolutions", []string{"id", "document_id", "revision", "source_action_id", "plan", "expires_at", "state", "operation_id"}, plan.ID, in.Doc, cur.Revision, plan.Key, plan, now.Add(10*time.Minute), "open", c.OperationID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if err = plan.notice(ctx, tx, c.OperationID, "conflict", cur.Revision, plan.Seq); err != nil {
			return creativeops.Outcome{}, err
		}
		return cmdOutcome(map[string]string{"resolution_id": plan.ID, "at_revision": decimal(cur.Revision), "state": "open"})
	})
}

func (p *reviewPlan) notice(ctx context.Context, tx store.TxAccountScope, op, kind string, rev, seq int64) error {
	err := tx.Insert(ctx, "creative_image_collaboration_events", []string{"document_id", "revision", "seq", "kind", "operation_id", "resolution_id", "target_action_ids"}, p.Doc, rev, seq, kind, op, p.ID, []string{p.Key})
	if err != nil {
		return err
	}
	return tx.NotifyImageChange(ctx, p.Doc)
}

func reviewImage(ctx context.Context, cur creativedocument.Current) (DocumentState, error) {
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return d, err
	}
	return d, d.checkReader(ctx)
}
func reviewLayer(ctx context.Context, tx store.TxAccountScope, doc, id string, rev int64) (Layer, error) {
	cur, err := creativedocument.ReadAtInTx(ctx, tx, doc, TypeKey, rev)
	if err != nil {
		return Layer{}, err
	}
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return Layer{}, err
	}
	l, err := d.find(id)
	if err != nil {
		return Layer{}, ErrResolutionStale
	}
	return *l, nil
}

func (in reviewStart) build(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, events []store.ImageEventRow) (reviewPlan, error) {
	e := events[0]
	p := reviewPlan{Doc: in.Doc, ID: "res_" + uuid.NewString(), At: cur.Revision, Run: in.Run, Direction: in.Direction, Key: e.ID}
	if in.Run != "" {
		p.Key = in.Key
	}
	if e.Revision <= 1 || len(e.Changed) != 1 || len(e.Removed) != 0 || e.Kind == "restore" || e.Kind == "unknown" {
		return p, ErrResolutionStale
	}
	p.Unit = e.Changed[0]
	key, ok := strings.CutPrefix(p.Unit, "layer:")
	id, suffix, _ := strings.Cut(key, ":")
	p.Face = map[string]string{"": "attributes", "mask": "mask", "pixels": "image"}[suffix]
	if !ok || p.Face == "" || !layerID.MatchString(id) {
		return p, ErrResolutionStale
	}
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return p, err
	}
	h, err := d.find(id)
	if err != nil {
		return p, ErrResolutionStale
	}
	b, v := e.Revision, e.Revision-1
	if (in.Direction == "redo") != (in.Run != "" && e.Kind == "revert" && e.DecisionRun == in.Run) {
		b, v = v, b
	}
	before, err := reviewLayer(ctx, tx, in.Doc, id, b)
	if err != nil {
		return p, err
	}
	after, err := reviewLayer(ctx, tx, in.Doc, id, v)
	if err != nil {
		return p, err
	}
	if err = p.prepare(before, after, *h, e); err != nil {
		return p, err
	}
	p.guard(d, cur, e)
	if err = p.inspect(ctx, tx, events); err != nil {
		return p, err
	}
	return p, nil
}

func (p *reviewPlan) guard(d DocumentState, cur creativedocument.Current, e store.ImageEventRow) {
	p.Expected = map[string]int64{}
	key := "layer:" + p.Base.ID
	for _, k := range slices.Concat([]string{"canvas", "layers", key, key + ":pixels", key + ":mask"}, hardReads(e), e.Checked) {
		p.Expected[k] = cur.UnitRevs[k]
		if k == "*" {
			p.CopyOnly = true
		}
	}
	l, _ := d.find(p.Base.ID)
	for l != nil {
		if l.Locked {
			p.CopyOnly = true
		}
		p.Expected["layer:"+l.ID] = cur.UnitRevs["layer:"+l.ID]
		if l.Parent == nil {
			break
		}
		l, _ = d.find(*l.Parent)
	}
}

func (p *reviewPlan) prepare(b, v, h Layer, e store.ImageEventRow) error {
	p.Base, p.Proposal = h, h
	if p.Face == "attributes" {
		return p.attributes(b, v, h, e.FieldWrites[p.Unit])
	}
	if !sameAttributeFrame(b, v) || !sameAttributeFrame(b, h) {
		return ErrResolutionStale
	}
	m := &PixelMerge{Base: b.Root, Proposed: v.Root, Head: h.Root, Format: "rgba8", HistoryComplete: true, OffsetX: h.X, OffsetY: h.Y}
	if p.Face == "image" {
		if h.Kind != "pixel" || h.Source != nil || b.Source != nil || v.Source != nil {
			return ErrResolutionStale
		}
		p.Base.Root, p.Base.Bounds, p.Base.Paint = b.Root, b.Bounds, b.Paint
		p.Proposal.Root, p.Proposal.Bounds, p.Proposal.Paint = v.Root, v.Bounds, v.Paint
		p.CopyOnly = h.PixelsLocked || h.TransparencyLocked
	} else {
		if b.Mask == nil || v.Mask == nil || h.Mask == nil {
			return ErrResolutionStale
		}
		m.Format, m.Base, m.Proposed, m.Head = "r8", b.Mask.Root, v.Mask.Root, h.Mask.Root
		if h.Mask.Default == "white" {
			m.Default = 255
		}
		p.Base.Mask, p.Proposal.Mask = b.Mask, v.Mask
		p.CopyOnly = !h.Mask.Enabled
	}
	p.Pixel = m
	return nil
}

// Project only recorded fields onto H. The ordinary inverse still rejects
// contested fields. This pathway requires a separate, explicit decision.
func (p *reviewPlan) attributes(b, v, h Layer, fields []string) error {
	if len(fields) > 0 {
		if !sameAttributeFrame(b, v) || !sameAttributeFrame(b, h) || !slices.Equal(fields, differingFields(attributeValues(b), attributeValues(v))) {
			return ErrResolutionStale
		}
		var err error
		p.Base, err = projectAttributes(h, b, fields)
		if err != nil {
			return err
		}
		p.Proposal, err = projectAttributes(h, v, fields)
		return err
	}
	// A pure translation is kept separate from all other transform edits.
	x, y := v.X, v.Y
	v.X, v.Y = b.X, b.Y
	if !reflect.DeepEqual(b, v) || x == b.X && y == b.Y {
		return ErrResolutionStale
	}
	h.X, h.Y = b.X, b.Y
	if !sameAttributeFrame(b, h) {
		return ErrResolutionStale
	}
	p.Base.X, p.Base.Y = b.X, b.Y
	p.Proposal.X, p.Proposal.Y = x, y
	p.CopyOnly = h.PositionLocked
	return nil
}

func projectAttributes(h, v Layer, fields []string) (Layer, error) {
	values, source := attributeValues(h), attributeValues(v)
	for _, key := range fields {
		if a, ok := source[key]; ok {
			values[key] = a
		} else {
			delete(values, key)
		}
	}
	return materializeAttributes(h, values)
}

func loadReview(ctx context.Context, tx runReader, doc, id string) (reviewRecord, error) {
	var r reviewRecord
	var raw []byte
	var grantee, region, strategy *string
	err := tx.QueryRow(ctx, "creative_image_resolutions", "plan,state,grantee,region_id,strategy,operation_id", "document_id=$2 AND id=$3 AND expires_at>clock_timestamp()", doc, id).Scan(&raw, &r.State, &grantee, &region, &strategy, &r.Operation)
	if errors.Is(err, store.ErrNoRows) {
		exists, e := tx.Exists(ctx, "creative_image_resolutions", "document_id=$2 AND id=$3", doc, id)
		if e != nil {
			return r, e
		}
		if !exists {
			exists, e = tx.Exists(ctx, "creative_image_collaboration_events", "document_id=$2 AND resolution_id=$3", doc, id)
			if e != nil {
				return r, e
			}
		}
		if exists {
			return r, ErrResolutionStale
		}
		return r, creativedocument.ErrNotFound
	}
	if err != nil {
		return r, err
	}
	if !slices.Contains([]string{"open", "proposed", "delegated"}, r.State) {
		return r, ErrResolutionStale
	}
	if grantee != nil && region != nil && strategy != nil {
		r.Grantee, r.Region, r.Strategy = *grantee, *region, *strategy
	}
	if err = json.Unmarshal(raw, &r.reviewPlan); err != nil {
		return r, err
	}
	if r.Doc != doc || r.ID != id {
		return r, ErrResolutionStale
	}
	if r.Run != "" {
		_, _, err = runNode(ctx, tx, doc, r.Run)
	}
	return r, err
}

func (p *reviewPlan) strategies() []string {
	out := []string{"keep_current"}
	if p.Proposal.Kind != "group" {
		out = append(out, "save_copy")
	}
	if p.CopyOnly {
		return out
	}
	if p.Pixel != nil {
		return append(out, "manual")
	}
	return append(out, "apply_proposal")
}

type ResolutionView struct {
	ID           string         `json:"resolution_id"`
	State        string         `json:"state"`
	At           string         `json:"at_revision"`
	Seq          string         `json:"event_seq"`
	Layer        string         `json:"layer_id"`
	Face         string         `json:"face"`
	Reason       string         `json:"reason"`
	Alignment    bool           `json:"alignment_risk"`
	Strategies   []string       `json:"strategies"`
	Dependencies []string       `json:"dependencies"`
	Base         DocumentState  `json:"base"`
	Current      DocumentState  `json:"current"`
	Proposal     DocumentState  `json:"proposal"`
	Pixel        map[string]any `json:"pixel,omitempty"`
}

func (r reviewRecord) view(ctx context.Context, tx runReader, d DocumentState) (ResolutionView, error) {
	reason := "这一步之后还有其他修改，请对比后决定保留哪一版。"
	if r.CopyOnly {
		reason = "图层锁定或依赖关系已变，无法直接合并。"
	}
	// Conflict previews project only renderable layer data.
	d.Composition = nil
	out := ResolutionView{ID: r.ID, State: r.State, At: decimal(r.At), Seq: decimal(r.Seq), Layer: r.Base.ID, Face: r.Face, Reason: reason, Alignment: r.Alignment, Strategies: r.strategies(), Dependencies: slices.Sorted(maps.Keys(r.Expected)), Current: d, Base: d, Proposal: d}
	out.Base.Layers = slices.Clone(d.Layers)
	out.Proposal.Layers = slices.Clone(d.Layers)
	base, err := out.Base.find(r.Base.ID)
	if err != nil {
		return out, ErrResolutionStale
	}
	proposal, _ := out.Proposal.find(r.Base.ID)
	*base, *proposal = r.Base, r.Proposal
	if r.Pixel != nil && !r.CopyOnly {
		out.Pixel, err = r.pixelView(ctx, tx, d.Canvas)
		if errors.Is(err, creativedocument.ErrSizeLimit) {
			r.CopyOnly = true
			out.Strategies = r.strategies()
			out.Reason = "相关笔迹过多，请另存候选后再比较。"
			return out, nil
		}
	}
	return out, err
}

func ReadResolution(ctx context.Context, scope store.AccountScope, doc, id string) (ResolutionView, error) {
	var out ResolutionView
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(ctx, tx, doc, TypeKey, 0)
		if err != nil {
			return err
		}
		r, err := loadReview(ctx, tx, doc, id)
		if err != nil {
			return err
		}
		if err = r.check(ctx, tx, cur); err != nil {
			return err
		}
		frozen := cur
		if cur.Revision != r.At {
			frozen, err = creativedocument.ReadAtInSnapshot(ctx, tx, doc, TypeKey, r.At)
			if err != nil {
				return err
			}
		}
		d, err := reviewImage(ctx, frozen)
		if err != nil {
			return err
		}
		out, err = r.view(ctx, tx, d)
		return err
	})
	return out, err
}
