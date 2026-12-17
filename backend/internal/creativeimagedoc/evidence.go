package creativeimagedoc

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var ErrEvidenceExpired = errors.New("image stroke staging expired")

var ErrResolutionStale = errors.New("image resolution stale")

type strokeTarget struct {
	DocumentID string               `json:"document_id"`
	Revision   creativeops.Revision `json:"revision"`
	LayerID    string               `json:"layer_id"`
	Face       string               `json:"face"`
}
type evidenceInput struct {
	strokeTarget
	Kind           string                `json:"kind"`
	SampleRevision *creativeops.Revision `json:"sample_revision,omitempty"`
	ReadRevision   creativeops.Revision  `json:"read_revision"`
	SessionID      string                `json:"session_id"`
	OperationID    string                `json:"target_operation_id"`
	UploadID       string                `json:"upload_id"`
	Coverage       []byte                `json:"coverage"`
}
type protectionInput struct {
	strokeTarget
	EvidenceID string `json:"evidence_id"`
}

type lockedStroke struct {
	canvas   Canvas
	revision int64
	deps     strokeDependencies
}

func (s strokeTarget) lock(ctx context.Context, tx store.TxAccountScope) (lockedStroke, error) {
	var locked lockedStroke
	if s.DocumentID == "" || s.Revision < 1 || !layerID.MatchString(s.LayerID) || (s.Face != "mask" && s.Face != "image") {
		return locked, creativeops.ErrValidation
	}
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, s.DocumentID, TypeKey)
	if err != nil {
		return locked, err
	}
	if cur.Revision < int64(s.Revision) {
		return locked, ErrResolutionStale
	}
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return locked, err
	}
	if err = d.checkReader(ctx); err != nil {
		return locked, err
	}
	deps, err := s.dependencies(d)
	if err != nil {
		return locked, err
	}
	for unit := range deps.units {
		if cur.UnitRevs[unit] == 0 || cur.UnitRevs[unit] > int64(s.Revision) {
			return locked, ErrResolutionStale
		}
	}
	return lockedStroke{d.Canvas, cur.Revision, deps}, nil
}

// Coverage is additive. It can protect unchanged pixels but cannot narrow the
// authoritative changes inferred from the revision and its before/after roots.
func validCoverage(raw []byte, canvas Canvas) bool {
	if len(raw) == 1 && raw[0] == 0xff {
		return true
	}
	if len(raw) == 0 || len(raw)%6 != 0 || len(raw) > 32768*6 {
		return false
	}
	end := 0
	for len(raw) > 0 {
		start := int(binary.LittleEndian.Uint32(raw))
		size := int(binary.LittleEndian.Uint16(raw[4:]))
		if start < end || size == 0 || start >= canvas.Width*canvas.Height || start%canvas.Width+size > canvas.Width {
			return false
		}
		end = start + size
		raw = raw[6:]
	}
	return true
}

// The retained staging receipt binds a collected input to its original
// target and high-water mark. A missing row alone never authorizes a retry.
func (s strokeTarget) inputID(stage, key string, seq int64) string {
	return "input_" + stage + "_" + digest(s, key, seq)
}

func (in evidenceInput) stage(ctx context.Context, tx store.TxAccountScope, stageID string) (creativeops.Outcome, error) {
	digest := sha256.Sum256(in.Coverage)
	if in.Kind != "evidence" || !creativeops.ValidOperationID(in.OperationID) || in.ReadRevision < 1 || in.ReadRevision > in.Revision ||
		(in.SampleRevision != nil && *in.SampleRevision > in.ReadRevision) ||
		strings.TrimSpace(in.SessionID) == "" || utf8.RuneCountInString(in.SessionID) > 128 || strings.ContainsRune(in.SessionID, 0) ||
		in.UploadID != "cov_"+hex.EncodeToString(digest[:]) {
		return creativeops.Outcome{}, creativeops.ErrValidation
	}
	locked, err := in.lock(ctx, tx)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if !validCoverage(in.Coverage, locked.canvas) {
		return creativeops.Outcome{}, creativeops.ErrValidation
	}
	seq, err := tx.ImageEventHead(ctx, in.DocumentID)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if locked.revision != int64(in.Revision) {
		if in.SampleRevision != nil {
			return creativeops.Outcome{}, ErrResolutionStale
		}
		if err = locked.deps.verify(ctx, tx, in.DocumentID, int64(in.Revision), locked.revision, -1, seq); err != nil {
			return creativeops.Outcome{}, err
		}
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	expires := now.Add(30 * time.Minute)
	id := in.inputID(stageID, in.OperationID, seq)
	err = tx.Insert(ctx, "creative_image_evidence", []string{"id", "document_id", "revision", "read_revision", "sample_revision", "session_id", "operation_id", "layer_id", "face", "coverage", "base_seq", "expires_at"},
		id, in.DocumentID, int64(in.Revision), int64(in.ReadRevision), in.SampleRevision, in.SessionID, in.OperationID, in.LayerID, in.Face, in.Coverage, seq, expires)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	return cmdOutcome(map[string]any{"input_id": id, "expires_at": expires})
}

// Both callers have just appended an event while holding the head lock. A
// stale, foreign or consumed input aborts that event and any revision too.
func (in protectionInput) hold(ctx context.Context, tx store.TxAccountScope, key string, seq int64, head int64, deps strokeDependencies, write bool) error {
	n, err := tx.Update(ctx, "creative_image_evidence", "event_seq=$2,expires_at=NULL",
		"id=$3 AND document_id=$4 AND revision=$5 AND operation_id=$6 AND layer_id=$7 AND face=$8 AND base_seq=$9 AND expires_at>clock_timestamp()",
		seq, in.EvidenceID, in.DocumentID, int64(in.Revision), key, in.LayerID, in.Face, seq-1)
	if err != nil {
		return err
	}
	if n == 1 {
		return nil
	}
	// The usual path above is a single conditional update. For a jumped
	// revision or an unrelated event verify every intervening dependency.
	return in.recheck(ctx, tx, key, seq, head, deps, write)
}

func (in protectionInput) recheck(ctx context.Context, tx store.TxAccountScope, key string, seq, head int64, deps strokeDependencies, write bool) error {
	var rev, base int64
	var sampled *int64
	err := tx.QueryRow(ctx, "creative_image_evidence", "revision,base_seq,sample_revision",
		"id=$2 AND document_id=$3 AND operation_id=$4 AND layer_id=$5 AND face=$6 AND expires_at>clock_timestamp()", in.EvidenceID, in.DocumentID, key, in.LayerID, in.Face).Scan(&rev, &base, &sampled)
	if errors.Is(err, store.ErrNoRows) {
		return in.expired(ctx, tx, key, seq)
	}
	if err != nil {
		return err
	}
	if (!write && rev != int64(in.Revision)) || rev > head || base >= seq || sampled != nil {
		return ErrResolutionStale
	}
	if err = deps.verify(ctx, tx, in.DocumentID, rev, head, base, seq-1); err != nil {
		return err
	}
	n, err := tx.Update(ctx, "creative_image_evidence", "event_seq=$2,expires_at=NULL",
		"id=$3 AND base_seq=$4 AND expires_at>clock_timestamp()", seq, in.EvidenceID, base)
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrResolutionStale
	}
	return nil
}

func (in protectionInput) expired(ctx context.Context, tx store.TxAccountScope, key string, seq int64) error {
	// This code runs under the original command key lock only when that
	// command has no receipt. A fresh key for staging must not bypass an
	// intervening write, a pure protection, or an already adopted input.
	stage, _, ok := strings.Cut(strings.TrimPrefix(in.EvidenceID, "input_"), "_")
	if !ok || !creativeops.ValidOperationID(stage) || in.inputID(stage, key, seq-1) != in.EvidenceID {
		return ErrResolutionStale
	}
	expired, err := tx.Exists(ctx, "creative_operation_receipts", `operation_id=$2 AND operation_type='image_document.input' AND response->>'input_id'=$3
 AND NOT EXISTS (SELECT 1 FROM creative_image_evidence WHERE account_id=$1 AND id=$3 AND (event_seq IS NOT NULL OR expires_at>clock_timestamp()))`, stage, in.EvidenceID)
	if err != nil {
		return err
	}
	if expired {
		return ErrEvidenceExpired
	}
	return ErrResolutionStale
}

func ProtectStroke(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return prepareCommand(ctx, scope, c, "image_document.protect", "manual_write", func(tx store.TxAccountScope, in protectionInput) (creativeops.Outcome, error) {
		if in.EvidenceID == "" {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		locked, err := in.lock(ctx, tx)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		seq, err := tx.ImageEventHead(ctx, in.DocumentID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		seq++
		if err = tx.Insert(ctx, "creative_image_collaboration_events", []string{"document_id", "revision", "seq", "kind", "operation_id"}, in.DocumentID, locked.revision, seq, "protection", c.OperationID); err != nil {
			return creativeops.Outcome{}, err
		}
		if err = in.hold(ctx, tx, c.OperationID, seq, locked.revision, locked.deps, false); err != nil {
			return creativeops.Outcome{}, err
		}
		if err = tx.NotifyImageChange(ctx, in.DocumentID); err != nil {
			return creativeops.Outcome{}, err
		}
		return cmdOutcome(map[string]creativeops.Revision{"revision": creativeops.Revision(locked.revision), "seq": creativeops.Revision(seq)})
	})
}

func attachWriteEvidence(ctx context.Context, tx store.TxAccountScope, doc string, rev int64, cmd *creativedocument.AppliedCommand) error {
	if cmd == nil {
		return nil
	}
	for i, op := range cmd.Operations {
		kind := cmd.Kinds[i]
		if kind != "set_layer_pixels" && kind != "set_mask_pixels" {
			continue
		}
		var v struct {
			ID       string          `json:"id"`
			Evidence json.RawMessage `json:"evidence_id"`
		}
		if err := json.Unmarshal(op, &v); err != nil {
			return err
		}
		if v.Evidence == nil {
			continue
		}
		in := protectionInput{strokeTarget: strokeTarget{DocumentID: doc, Revision: creativeops.Revision(rev - 1), LayerID: v.ID, Face: "image"}}
		if len(cmd.Operations) != 1 || !cmd.Photographer || cmd.OperationID == "" || json.Unmarshal(v.Evidence, &in.EvidenceID) != nil || in.EvidenceID == "" {
			return creativeops.ErrValidation
		}
		if kind == "set_mask_pixels" {
			in.Face = "mask"
		}
		seq, err := tx.ImageEventHead(ctx, doc)
		if err != nil {
			return err
		}
		before, err := decodeState(cmd.Before)
		if err != nil {
			return err
		}
		deps, err := in.dependencies(before)
		if err != nil {
			return err
		}
		return in.hold(ctx, tx, cmd.OperationID, seq, rev-1, deps, true)
	}
	return nil
}
