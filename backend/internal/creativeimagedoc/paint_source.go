package creativeimagedoc

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const paintSources = "creative_image_paint_sources"
const paintHolders = "creative_image_document_paint"

// PaintSource lives on a single face. Never mutate a shared reference: a
// duplicated layer and the previous revision can still be clean.
type PaintSource struct {
	ID     string      `json:"source_id"`
	Params paintParams `json:"params"`
	Clean  bool        `json:"clean"`
}

func (s *PaintSource) dirty() *PaintSource {
	if s == nil {
		return nil
	}
	copy := *s
	copy.Clean = false
	return &copy
}

type paintRange struct {
	Min  *float64 `json:"min"`
	Max  *float64 `json:"max"`
	Step *float64 `json:"step"`
}
type paintSchema map[string]paintRange
type paintParams map[string]float64

// map[string]float64 silently decodes null as zero. Require real numbers.
func (p *paintParams) UnmarshalJSON(b []byte) error {
	var v map[string]*float64
	if json.Unmarshal(b, &v) != nil || v == nil {
		return creativeops.ErrValidation
	}
	out := paintParams{}
	for k, n := range v {
		if n == nil {
			return creativeops.ErrValidation
		}
		out[k] = *n
	}
	*p = out
	return nil
}

var paintIdentifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z_0-9]{0,31}$`)

func paintKey(s string) bool {
	return paintIdentifier.MatchString(s) && s != "__proto__" && s != "prototype" && s != "constructor"
}
func (r paintRange) valid(value float64) bool {
	if r.Min == nil || r.Max == nil || r.Step == nil || *r.Step <= 0 || !between(value, *r.Min, *r.Max) {
		return false
	}
	n := (value - *r.Min) / *r.Step
	return math.Abs(n-math.Round(n)) <= 1e-7
}
func (s paintSchema) valid(p paintParams) bool {
	if s == nil || p == nil || len(s) > 32 || len(s) != len(p) {
		return false
	}
	for k, r := range s {
		v, ok := p[k]
		if !ok || !paintKey(k) || !r.valid(v) {
			return false
		}
	}
	return true
}

type paintBrush struct {
	ID       string `json:"id"`
	Version  int    `json:"version"`
	Hardness int    `json:"hardness"`
	Spacing  int    `json:"spacing"`
}
type paintModule struct {
	Code   string      `json:"code"`
	Seed   *uint32     `json:"seed"`
	Schema paintSchema `json:"params_schema"`
}
type paintProgram struct {
	BrushFeatures []string     `json:"brush_features,omitempty"`
	Layout        *paintLayout `json:"layout,omitempty"`
	paintModule
	Version int          `json:"version"`
	RNG     int          `json:"rng_version"`
	Brushes []paintBrush `json:"brushes"`
}
type paintBase struct {
	PreserveAlpha bool    `json:"preserve_alpha,omitempty"`
	X             int     `json:"x"`
	Y             int     `json:"y"`
	Root          string  `json:"manifest_root_id,omitempty"`
	Bounds        *Bounds `json:"pixel_bounds,omitempty"`
	Default       *int    `json:"default,omitempty"`
}
type paintOutput struct {
	Key  string `json:"key"`
	ID   string `json:"layer_id"`
	Mask bool   `json:"mask"`
}
type paintDefinition struct {
	paintProgram
	Initial  paintParams   `json:"initial_params"`
	Canvas   Canvas        `json:"canvas"`
	Base     paintBase     `json:"base"`
	Coverage string        `json:"coverage_root_id,omitempty"`
	Group    string        `json:"output_group_id"`
	Key      string        `json:"output_key"`
	Face     string        `json:"face"`
	Outputs  []paintOutput `json:"outputs"`
}
type PaintDetail struct {
	paintDefinition
	Clean  bool        `json:"clean"`
	Params paintParams `json:"params"`
}

func (l Layer) paint(face string) *PaintSource {
	if face == "image" {
		return l.Paint
	}
	if face == "mask" && l.Mask != nil {
		return l.Mask.Paint
	}
	return nil
}

func (d paintDefinition) save(ctx context.Context, tx store.TxAccountScope, doc string, params paintParams, write bool) (*PaintSource, error) {
	ref := &PaintSource{ID: "pnt_" + uuid.NewString(), Params: params, Clean: true}
	if !write {
		return ref, nil
	}
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(d.Code)))
	return ref, tx.Insert(ctx, paintSources, []string{"id", "document_id", "face", "code_sha256", "definition"}, ref.ID, doc, d.Face, hash, d)
}

// Read only the retained base descriptors during normal editing. Even for a
// full stack we never materialize all source code to advance the revision.
type paintRetention struct {
	base           paintBase
	coverage, face string
}

func retainedPaint(ctx context.Context, tx store.TxAccountScope, doc string, ids []string) (map[string]paintRetention, error) {
	rows, err := tx.Query(ctx, paintSources, "id,face,base,coverage", "document_id=$2 AND id=ANY($3)", doc, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]paintRetention{}
	for rows.Next() {
		var key string
		var r paintRetention
		if err = rows.Scan(&key, &r.face, &r.base, &r.coverage); err != nil {
			return nil, err
		}
		out[key] = r
	}
	return out, rows.Err()
}

type manifestHold func(string, string, string, *Bounds) error

func (r paintRetention) hold(prefix string, hold manifestHold) error {
	if r.base.Root != "" {
		format := "rgba8"
		if r.face == "mask" {
			format = "r8"
		}
		if err := hold(prefix, r.base.Root, format, r.base.Bounds); err != nil {
			return err
		}
	}
	if r.coverage != "" {
		return hold(prefix+":coverage", r.coverage, "r8", nil)
	}
	return nil
}

func holdPaint(ctx context.Context, tx store.TxAccountScope, doc string, revision int64, d DocumentState, hold manifestHold) error {
	var ids []string
	var keys []paintAddress
	for _, l := range d.Layers {
		for _, face := range []string{"image", "mask"} {
			if s := l.paint(face); s != nil {
				ids = append(ids, s.ID)
				keys = append(keys, paintAddress{l.ID, face})
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	roots, err := retainedPaint(ctx, tx, doc, ids)
	if err != nil {
		return err
	}
	rows := make([][]any, len(ids))
	for i, key := range keys {
		r, ok := roots[ids[i]]
		if !ok || r.face != key.face {
			return creativeops.ErrValidation
		}
		rows[i] = []any{doc, revision, key.layer, key.face, ids[i]}
		prefix := "layer:" + key.layer + ":paint:" + r.face
		if err = r.hold(prefix, hold); err != nil {
			return err
		}
	}
	return tx.InsertRows(ctx, paintHolders, []string{"document_id", "revision", "layer_id", "face", "source_id"}, rows)
}

type paintAddress struct{ layer, face string }

func paintDetails(ctx context.Context, tx creativedocument.PageReader, cur creativedocument.Current, d DocumentState, layerIDs []string) (map[paintAddress]PaintDetail, error) {
	return projectPaintDetails(ctx, tx, cur, d, layerIDs, false)
}

func projectPaintDetails(ctx context.Context, tx creativedocument.PageReader, cur creativedocument.Current, d DocumentState, layerIDs []string, metadataOnly bool) (map[paintAddress]PaintDetail, error) {
	columns := "layer_id,face,source_id,definition,protected_at"
	if metadataOnly {
		columns = "layer_id,face,source_id,parameter_metadata,protected_at"
	}
	rows, err := tx.QueryPage(ctx, "creative_image_paint_details", columns, "document_id=$2 AND revision=$3 AND layer_id=ANY($4)", []store.OrderBy{{Column: "layer_id"}, {Column: "face"}}, len(layerIDs)*2, 0, cur.Document.ID, cur.Revision, layerIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[paintAddress]PaintDetail{}
	for rows.Next() {
		var a paintAddress
		var source string
		var result PaintDetail
		var protected int64
		if err = rows.Scan(&a.layer, &a.face, &source, &result.paintDefinition, &protected); err != nil {
			return nil, err
		}
		l, err := d.find(a.layer)
		if err != nil {
			return nil, err
		}
		ref := l.paint(a.face)
		if ref == nil || ref.ID != source || a.face != result.Face {
			return nil, creativedocument.ErrNotFound
		}
		unit := "layer:" + a.layer + ":pixels"
		if a.face == "mask" {
			unit = "layer:" + a.layer + ":mask"
		}
		result.Clean = ref.Clean && protected < cur.UnitRevs[unit] && result.Canvas == d.Canvas && result.Base.X == l.X && result.Base.Y == l.Y && l.Source == nil
		result.Params = ref.Params
		out[a] = result
	}
	return out, rows.Err()
}

func validBrushFeatures(features []string) bool {
	_, ok := brushEnvironment(features)
	return ok
}

func (p paintProgram) canRender(features []string) bool {
	if !p.supported() {
		return false
	}
	for _, required := range p.BrushFeatures {
		if !slices.Contains(features, required) {
			return false
		}
	}
	return true
}

func ReadPaintSource(ctx context.Context, scope store.AccountScope, id string, rev int64, layer, face string, features ...string) (PaintDetail, error) {
	if !validBrushFeatures(features) {
		return PaintDetail{}, creativeops.ErrValidation
	}
	var out PaintDetail
	if limitedReader(ctx) {
		return out, ErrReaderUpgrade
	}
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(ctx, tx, id, TypeKey, rev)
		if err != nil {
			return err
		}
		if cur.Document.TrashedAt != nil {
			return creativedocument.ErrNotFound
		}
		d, err := decodeState(cur.Content.Payload)
		if err != nil {
			return err
		}
		if err = d.checkReader(ctx); err != nil {
			return err
		}
		l, err := d.find(layer)
		if err != nil {
			return creativedocument.ErrNotFound
		}
		ref := l.paint(face)
		if ref == nil {
			return creativedocument.ErrNotFound
		}
		details, err := paintDetails(ctx, tx, cur, d, []string{layer})
		if err != nil {
			return err
		}
		var ok bool
		out, ok = details[paintAddress{layer, face}]
		if !ok {
			return creativedocument.ErrNotFound
		}
		// Only disclose an upgrade requirement for an authorized, held face.
		if !out.canRender(features) {
			out = PaintDetail{}
			return ErrReaderUpgrade
		}
		return nil
	})
	if errors.Is(err, store.ErrCreativeAccessDenied) || errors.Is(err, creativecontent.ErrUsageDenied) || errors.Is(err, creativecontent.ErrNotFound) {
		err = creativedocument.ErrNotFound
	}
	return out, err
}
