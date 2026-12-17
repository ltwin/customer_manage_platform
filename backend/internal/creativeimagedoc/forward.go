package creativeimagedoc

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A staged forward merge only offers a replacement for one face. It never
// grants permission to write or skips the ordinary command's lock checks.
type forwardInput struct {
	strokeTarget
	Kind   string `json:"kind"`
	Upload string `json:"upload_id"`
}

type forwardFace struct {
	reviewPlan
	canvas Canvas
	proofs [][]byte
}

func faceUnit(id, face string) string {
	if face == "mask" {
		return "layer:" + id + ":mask"
	}
	return "layer:" + id + ":pixels"
}

func (f *forwardFace) freeze(ctx context.Context, tx store.TxAccountScope, base, cur creativedocument.Current, seq int64, id, face, upload string) error {
	f.Doc, f.At, f.Unit, f.Face = cur.Document.ID, cur.Revision, faceUnit(id, face), face
	before, err := reviewImage(ctx, base)
	if err != nil {
		return err
	}
	now, err := reviewImage(ctx, cur)
	if err != nil {
		return err
	}
	l, err := before.find(id)
	if err != nil {
		return ErrResolutionStale
	}
	h, err := now.find(id)
	if err != nil || h.Locked || before.Canvas != now.Canvas || base.UnitRevs["layers"] != cur.UnitRevs["layers"] || base.UnitRevs["canvas"] != cur.UnitRevs["canvas"] {
		return ErrResolutionStale
	}
	proposed := *l
	if face == "mask" {
		if l.Mask == nil {
			return ErrResolutionStale
		}
		m := *l.Mask
		m.Root = upload
		proposed.Mask = &m
	} else {
		proposed.Root = upload
	}
	if err = f.prepare(*l, proposed, *h, store.ImageEventRow{}); err != nil {
		return err
	}
	f.canvas = now.Canvas
	if err = f.scan(ctx, tx, base.Revision, seq); err != nil {
		return err
	}
	if f.CopyOnly {
		return ErrResolutionStale
	}
	f.proofs, err = f.evidence(ctx, tx, f.canvas)
	return err
}

func (f *forwardFace) scan(ctx context.Context, tx store.TxAccountScope, rev, seq int64) error {
	events, err := tx.ImageEvents(ctx, f.Doc, rev, historyLimit+1)
	if err != nil {
		return err
	}
	if len(events) == 0 || len(events) > historyLimit {
		return ErrResolutionStale
	}
	slices.Reverse(events)
	// The outbox knows the original revision, not the highest protection
	// sequence observed there. Include every same-revision protection.
	if seq < 0 {
		if events[0].Revision != rev || events[0].ID == "" {
			return ErrResolutionStale
		}
		seq = events[0].Seq
	}
	for _, ev := range events {
		if ev.Seq <= seq {
			continue
		}
		seq++
		if ev.ID != "" {
			rev++
		}
		if ev.Seq != seq || ev.Revision != rev || ev.DecisionRun != "" || ev.ResolutionID != "" || ev.Kind == "restore" || ev.Kind == "unknown" || slices.Contains(ev.Changed, "*") {
			return ErrResolutionStale
		}
		if err = f.visit(ctx, tx, ev); err != nil {
			return err
		}
	}
	f.Seq = seq
	if f.At != rev || seq != events[len(events)-1].Seq {
		return ErrResolutionStale
	}
	return nil
}

func (f *forwardFace) current(ctx context.Context, tx store.TxAccountScope) error {
	head, err := tx.ImageEventHead(ctx, f.Doc)
	if err == nil && head != f.Seq {
		return ErrResolutionStale
	}
	return err
}

// Reuse the normal verified, quota-accounted tile staging path. No object
// reads or writes occur inside the document/adoption transaction.
func (f *forwardFace) stage(ctx context.Context, scope store.AccountScope, u TileUploads) (string, error) {
	select {
	case candidateSlot <- struct{}{}:
		defer func() { <-candidateSlot }()
	case <-ctx.Done():
		return "", ctx.Err()
	}
	r := candidateReader{service: u, scope: scope, format: f.Pixel.Format}
	access := PixelAccess{ReadTile: func(ctx context.Context, id string, box Bounds, dst []byte) (int, error) {
		if u.Media == nil || u.Media.TileStorage() == nil {
			return 0, ErrResolutionStale
		}
		return r.read(ctx, id, box, dst)
	}, Manifest: r.manifest, Protect: f.protect(f.canvas, f.proofs)}
	var enc sourceEncoder
	access.Compare = func(ctx context.Context, box Bounds, raw, conflicts []byte) (string, error) {
		if slices.Contains(conflicts, 255) {
			return "", ErrResolutionStale
		}
		if !slices.ContainsFunc(raw, func(b byte) bool { return b != f.Pixel.Default }) {
			return "", nil
		}
		t := sourceTile{TileDescriptor: TileDescriptor{fmt.Sprintf("%x", sha256.Sum256(raw)), r.format, box.Width, box.Height}}
		var err error
		code, _ := t.channels()
		t.wire, err = enc.encode(raw, box.Width, box.Height, code)
		if err != nil {
			return "", err
		}
		if err = u.stageSourceTile(ctx, scope, f.Doc, t); err != nil {
			return "", err
		}
		items, err := LookupTiles(ctx, scope, f.Doc, []TileDescriptor{t.TileDescriptor})
		if err != nil {
			return "", err
		}
		if items[0].TileID == "" {
			return "", ErrResolutionStale
		}
		return items[0].TileID, nil
	}
	m, n, err := ResolvePixelFace(ctx, *f.Pixel, access)
	if err != nil {
		return "", err
	}
	if m.Edge == 0 && n == 0 && f.Pixel.Proposed == "" {
		return "", nil
	}
	if n != 0 || m.Edge == 0 {
		return "", ErrResolutionStale
	}
	return CreateManifest(ctx, scope, ManifestInput{DocumentID: f.Doc, Edge: m.Edge, Format: m.Format, Bounds: m.Bounds, Put: m.Tiles})
}

func (u TileUploads) CreateEditInput(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	var in forwardInput
	if json.Unmarshal(c.Payload, &in) != nil || in.Kind != "forward" {
		return CreateEditInput(ctx, scope, c)
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(c.Payload, &fields) != nil || fields["upload_id"] == nil || decodeFields(c.Payload, &in) != nil || in.DocumentID == "" || in.Revision < 1 || !layerID.MatchString(in.LayerID) || (in.Face != "image" && in.Face != "mask") || in.Upload != "" && !rootID.MatchString(in.Upload) {
		return creativeops.Receipt{}, creativeops.ErrValidation
	}
	const key = "image_document.input"
	exec := creativeops.Executor{}
	if receipt, err := exec.LookupCommandLocked(ctx, scope, key, c); !errors.Is(err, creativeops.ErrNotFound) {
		return receipt, err
	}
	var f forwardFace
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if e := tx.RequireCreativeCapability(ctx, "manual_write"); e != nil {
			return e
		}
		cur, e := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
		if e != nil {
			return e
		}
		if cur.Document.TrashedAt != nil || int64(in.Revision) >= cur.Revision {
			return ErrResolutionStale
		}
		base, e := creativedocument.ReadAtInTx(ctx, tx, in.DocumentID, TypeKey, int64(in.Revision))
		if e != nil {
			return e
		}
		return f.freeze(ctx, tx, base, cur, -1, in.LayerID, in.Face, in.Upload)
	})
	if err != nil {
		return creativeops.Receipt{}, err
	}
	root, err := f.stage(ctx, scope, u)
	if err != nil {
		return creativeops.Receipt{}, err
	}
	return prepareCommand(ctx, scope, c, key, "manual_write", func(tx store.TxAccountScope, _ forwardInput) (creativeops.Outcome, error) {
		if err := f.current(ctx, tx); err != nil {
			return creativeops.Outcome{}, err
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		return cmdOutcome(map[string]any{"input_id": "input_" + c.OperationID, "expires_at": now.Add(30 * time.Minute), "forward": map[string]string{"event_seq": decimal(f.Seq), "revision": decimal(f.At), "manifest_root_id": root}})
	})
}
