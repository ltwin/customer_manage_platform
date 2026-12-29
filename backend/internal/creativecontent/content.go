// Package creativecontent owns immutable content and current usage guards.
package creativecontent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativereference"
	"github.com/samson/customer-manage-platform/backend/internal/planningmedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var (
	ErrNotFound    = errors.New("creative content not found")
	ErrUsageDenied = errors.New("creative content usage denied")
	ErrMissingRoot = errors.New("creative content has no owning reference")
)

type Payload struct {
	LayeredImage json.RawMessage `json:"layered_image,omitempty"`
	Body         *string         `json:"body,omitempty"`
	URL          *string         `json:"url,omitempty"`
	Title        *string         `json:"title,omitempty"`
	Description  *string         `json:"description,omitempty"`
	Caption      *string         `json:"caption,omitempty"`
	// Scene is a scene document snapshot. Only its outer shape is checked
	// here; creativescene validates the structure before every write.
	Scene json.RawMessage `json:"scene,omitempty"`
	// Model describes a baked GLB: the staged form written by the media
	// worker or the complete form written by a scene command. Only its outer
	// shape is checked here; its writers validate the structure.
	Model json.RawMessage `json:"model,omitempty"`
	// Material is one material slot's assignment saved into the library
	// (data: 材质资产); creativescene validates it before the one write.
	Material  json.RawMessage   `json:"material,omitempty"`
	Character *CharacterPayload `json:"character,omitempty"`
	Pose      *PosePayload      `json:"pose,omitempty"`
	// HDRI is an account HDRI's measured facts (HDRIKind).
	HDRI *HDRIPayload `json:"hdri,omitempty"`
	// Assembly is a normalized 3D scene subtree snapshot saved into the
	// library (data: 组合资产); creativescene validates it before the one write.
	Assembly json.RawMessage `json:"assembly,omitempty"`
}

// maxScenePayload matches the document snapshot limit; a model payload (code up
// to 64 KiB, escaped, plus its manifest) shares it.
const maxScenePayload = 512 << 10

// maxMaterialPayload bounds one slot: 32 short params, five textures and a
// mapping fit in a few KiB.
const maxMaterialPayload = 64 << 10

// MediaObject is an authorized description of one stored rendition. It never
// carries storage keys or versions; bytes are read through access tickets.
type MediaObject struct {
	Role       string `json:"role"`
	BlobID     string `json:"blob_id"`
	Mime       string `json:"mime"`
	ByteSize   int64  `json:"byte_size"`
	Width      *int   `json:"width"`
	Height     *int   `json:"height"`
	DurationMs *int64 `json:"duration_ms"`
}

// ObjectBinding is the trusted server-side input that attaches verified blobs
// to a new media revision. Clients never supply it.
type ObjectBinding struct {
	Role     string
	BlobID   string
	Position int
}

// IsMediaKind reports whether a content kind stores its payload as blobs.
func IsMediaKind(kind string) bool { return kind == "image" || kind == "video" || kind == "audio" }

// hasObjects reports which stored revisions load verified blob bindings.
func hasObjects(kind string) bool {
	return IsMediaKind(kind) || kind == "model" || kind == "material" || kind == PoseKind || kind == AssemblyKind || kind == HDRIKind
}

// mediaPublishable is the allowlist for the generic verified-media publisher.
func mediaPublishable(kind string) bool {
	return IsMediaKind(kind) || kind == "model" || kind == HDRIKind
}

// RightsDeclarationInput exposes only the current display declaration fields.
// Generation consent is intentionally absent from this namespace.
type RightsDeclarationInput struct {
	SourceClass     planningmedia.SourceClass `json:"source_class"`
	RightsBasis     planningmedia.RightsBasis `json:"rights_basis"`
	EvidenceSummary string                    `json:"evidence_summary,omitempty"`
}

// OrDefault fills an omitted declaration with the photographer's own work.
// Clients no longer ask for a source; the field stays reserved for licensed
// or cited material.
func (r RightsDeclarationInput) OrDefault() RightsDeclarationInput {
	if r.SourceClass == "" && r.RightsBasis == "" {
		r.SourceClass = planningmedia.SourcePhotographerOwned
		r.RightsBasis = planningmedia.RightsOwnershipAttested
	}
	return r
}

type Draft struct {
	Rights  RightsDeclarationInput `json:"rights"`
	Kind    string                 `json:"kind"`
	Payload Payload                `json:"payload"`
	// DeclarationID reuses a declaration persisted earlier by a trusted flow
	// (media upload sessions). It is never accepted from clients.
	DeclarationID string `json:"-"`
}
type Revision struct {
	Truncated     bool                 `json:"truncated"`
	ID            string               `json:"id"`
	ContentID     string               `json:"content_id"`
	Kind          string               `json:"kind"`
	Sequence      creativeops.Revision `json:"sequence"`
	Payload       Payload              `json:"payload"`
	Media         []MediaObject        `json:"media,omitempty"`
	DeclarationID string               `json:"-"`
	OriginNodeID  *string              `json:"-"`
}

// restrictedKinds have a single trusted writer and can never be content that
// clients and the assistant submit directly (assets, canvas node content,
// generation output): scene snapshots are written by the document layer
// (WriteDocumentAndRetain) after checking the type's schema; models by the
// media worker (WriteMediaAndRetain, staged form) and by scene commands
// (WriteModelAndRetain, complete form); materials by saving a slot into the
// library (WriteMaterialAndRetain); character cards and poses by their dedicated writers;
// HDRIs by the media worker (WriteMediaAndRetain).
var restrictedKinds = map[string]bool{"layered_image": true, "scene": true, "model": true, "material": true, "character": true, PoseKind: true, AssemblyKind: true, HDRIKind: true}

// Validate checks content submitted directly; restricted kinds are refused.
func Validate(d Draft) error {
	if restrictedKinds[d.Kind] {
		return creativeops.ErrValidation
	}
	return validate(d)
}

func validate(d Draft) error {
	if d.Kind != "layered_image" && len(d.Payload.LayeredImage) != 0 || d.Kind != "scene" && len(d.Payload.Scene) != 0 || d.Kind != "model" && len(d.Payload.Model) != 0 ||
		d.Kind != "material" && len(d.Payload.Material) != 0 || d.Kind != "character" && d.Payload.Character != nil ||
		d.Kind != PoseKind && d.Payload.Pose != nil || d.Kind != AssemblyKind && len(d.Payload.Assembly) != 0 || d.Kind != HDRIKind && d.Payload.HDRI != nil {
		return creativeops.ErrValidation
	}
	switch d.Kind {
	case "text":
		if d.Payload.Body == nil || strings.TrimSpace(*d.Payload.Body) == "" || utf8.RuneCountInString(*d.Payload.Body) > 100000 || d.Payload.URL != nil || d.Payload.Title != nil || d.Payload.Description != nil || d.Payload.Caption != nil {
			return creativeops.ErrValidation
		}
	case "image", "video", "audio":
		if d.Payload.Body != nil || d.Payload.URL != nil || d.Payload.Title != nil || d.Payload.Description != nil || d.Payload.Caption != nil && utf8.RuneCountInString(*d.Payload.Caption) > 2000 {
			return creativeops.ErrValidation
		}
	case "link":
		if d.Payload.URL == nil || utf8.RuneCountInString(*d.Payload.URL) > 4096 || d.Payload.Body != nil || d.Payload.Caption != nil {
			return creativeops.ErrValidation
		}
		u, err := url.Parse(*d.Payload.URL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
			return creativeops.ErrValidation
		}
		if d.Payload.Title != nil && utf8.RuneCountInString(*d.Payload.Title) > 200 || d.Payload.Description != nil && utf8.RuneCountInString(*d.Payload.Description) > 2000 {
			return creativeops.ErrValidation
		}
	case "scene", "layered_image":
		p := d.Payload
		raw := p.Scene
		if d.Kind == "layered_image" {
			raw = p.LayeredImage
		}
		if p.Body != nil || p.URL != nil || p.Title != nil || p.Description != nil || p.Caption != nil || (d.Kind == "scene" && len(raw) > maxScenePayload) || (d.Kind == "layered_image" && !p.imagePayloadFits()) || !isJSONObject(raw) {
			return creativeops.ErrValidation
		}
	case "model":
		p := d.Payload
		if p.Body != nil || p.URL != nil || p.Title != nil || p.Description != nil || p.Caption != nil || len(p.Model) > maxScenePayload || !isJSONObject(p.Model) {
			return creativeops.ErrValidation
		}
	case "material":
		p := d.Payload
		if p.Body != nil || p.URL != nil || p.Title != nil || p.Description != nil || p.Caption != nil || len(p.Material) > maxMaterialPayload || !isJSONObject(p.Material) {
			return creativeops.ErrValidation
		}
	case "character":
		p := d.Payload
		if p.Body != nil || p.URL != nil || p.Title != nil || p.Description != nil || p.Caption != nil || p.Character == nil {
			return creativeops.ErrValidation
		}
	case PoseKind:
		if !validPoseDraft(d.Payload) {
			return creativeops.ErrValidation
		}
	case HDRIKind:
		p := d.Payload
		if p.Body != nil || p.URL != nil || p.Title != nil || p.Description != nil || p.Caption != nil || p.HDRI == nil || !p.HDRI.valid() {
			return creativeops.ErrValidation
		}
	case AssemblyKind:
		p := d.Payload
		if p.Body != nil || p.URL != nil || p.Title != nil || p.Description != nil || p.Caption != nil || len(p.Assembly) > MaxAssemblyPayloadBytes || !isJSONObject(p.Assembly) {
			return creativeops.ErrValidation
		}
	default:
		return creativeops.ErrValidation
	}
	return nil
}

func isJSONObject(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) > 0 && trimmed[0] == '{' && json.Valid(trimmed)
}

func newID(prefix string) string { return prefix + "_" + uuid.NewString() }

// WriteAndRetain creates/forks/appends and requires a real owning root before
// returning. Its caller owns the surrounding creativeops transaction. Media
// kinds must derive from a source revision so the verified objects carry over;
// first media revisions come from WriteMediaAndRetain.
func WriteAndRetain(ctx context.Context, tx store.TxAccountScope, draft Draft, sourceID string, originNodeID *string, retain func(Revision) error) (Revision, error) {
	if IsMediaKind(draft.Kind) && sourceID == "" {
		return Revision{}, creativeops.ErrValidation
	}
	return write(ctx, tx, draft, writeOptions{sourceID: sourceID, originNodeID: originNodeID}, retain, Validate)
}

// WriteDocumentAndRetain creates a document snapshot revision, the one way to
// write a document kind. Its caller (creativedocument) has checked the
// snapshot against the document type.
func WriteDocumentAndRetain(ctx context.Context, tx store.TxAccountScope, draft Draft, retain func(Revision) error) (Revision, error) {
	if hasObjects(draft.Kind) || draft.Kind == "character" {
		return Revision{}, creativeops.ErrValidation
	}
	return write(ctx, tx, draft, writeOptions{}, retain, validate)
}

// WriteMediaAndRetain creates the first revision of verified media, or the
// staged form of a model. Objects are trusted bindings established by the
// media publisher inside the same transaction.
func WriteMediaAndRetain(ctx context.Context, tx store.TxAccountScope, draft Draft, objects []ObjectBinding, retain func(Revision) error) (Revision, error) {
	if !mediaPublishable(draft.Kind) || len(objects) == 0 {
		return Revision{}, creativeops.ErrValidation
	}
	return write(ctx, tx, draft, writeOptions{objects: objects}, retain, validate)
}

// WriteModelAndRetain writes the complete form of a model, the only way to
// create a model that scenes can reference. Objects reuse the blobs of verified
// staged uploads. With baseContentID it appends a revision to that model;
// otherwise it creates a new model. The caller (a scene command) has validated
// the payload and compared its manifest with the server's.
func WriteModelAndRetain(ctx context.Context, tx store.TxAccountScope, draft Draft, baseContentID string, objects []ObjectBinding, retain func(Revision) error) (Revision, error) {
	if draft.Kind != "model" || len(objects) == 0 {
		return Revision{}, creativeops.ErrValidation
	}
	return write(ctx, tx, draft, writeOptions{objects: objects, baseContentID: baseContentID}, retain, validate)
}

// WriteMaterialAndRetain writes a material saved into the library: always new
// content with one revision, its thumbnail bound as the only object. The
// caller (creativescene) has validated the slot and the images it uses.
func WriteMaterialAndRetain(ctx context.Context, tx store.TxAccountScope, draft Draft, objects []ObjectBinding, retain func(Revision) error) (Revision, error) {
	if draft.Kind != "material" || len(objects) == 0 {
		return Revision{}, creativeops.ErrValidation
	}
	return write(ctx, tx, draft, writeOptions{objects: objects}, retain, validate)
}

// HoldTextures records that holder, a revision written in this transaction,
// holds images as textures (creative_content_revision_refs): each lives while
// the holder is not deleted. The rows derive from the holder's payload and
// never change.
func HoldTextures(ctx context.Context, tx store.TxAccountScope, holder string, images []string) error {
	return holdRevisionImages(ctx, tx, holder, "texture", slices.Compact(slices.Sorted(slices.Values(images))))
}

func holdRevisionImages(ctx context.Context, tx store.TxAccountScope, holder, role string, images []string) error {
	for _, id := range images {
		if err := tx.Insert(ctx, "creative_content_revision_refs", []string{"holder_revision_id", "content_revision_id", "role"}, holder, id, role); err != nil {
			return err
		}
	}
	return nil
}

type writeOptions struct {
	objects       []ObjectBinding
	sourceID      string
	originNodeID  *string
	baseContentID string
}

func write(ctx context.Context, tx store.TxAccountScope, draft Draft, opts writeOptions, retain func(Revision) error, check func(Draft) error) (Revision, error) {
	if err := check(draft); err != nil {
		return Revision{}, err
	}
	if retain == nil {
		return Revision{}, ErrMissingRoot
	}
	objects, sourceID, originNodeID := opts.objects, opts.sourceID, opts.originNodeID
	result := Revision{ID: newID("ccrv"), ContentID: newID("ccnt"), Kind: draft.Kind, Sequence: 1, Payload: draft.Payload, OriginNodeID: originNodeID}
	if opts.baseContentID != "" {
		if err := appendTo(ctx, tx, &result, opts.baseContentID); err != nil {
			return Revision{}, err
		}
	}
	var source Revision
	if sourceID != "" {
		var err error
		source, err = RequireUsable(ctx, tx, sourceID, "display")
		if err != nil {
			return Revision{}, err
		}
		if source.Kind != draft.Kind {
			return Revision{}, creativeops.ErrValidation
		}
		result.DeclarationID = source.DeclarationID
		if originNodeID != nil && source.OriginNodeID != nil && *originNodeID == *source.OriginNodeID {
			result.ContentID = source.ContentID
			var sequence int64
			if err := tx.QueryRowForUpdate(ctx, "creative_contents", "last_sequence", "id=$2", source.ContentID).Scan(&sequence); err != nil {
				return Revision{}, err
			}
			if sequence == int64(^uint64(0)>>1) {
				return Revision{}, creativeops.ErrValidation
			}
			result.Sequence = creativeops.Revision(sequence + 1)
			if _, err := tx.Update(ctx, "creative_contents", "last_sequence=$2", "id=$3", int64(result.Sequence), result.ContentID); err != nil {
				return Revision{}, err
			}
		}
	}
	if result.Sequence == 1 {
		if err := tx.Insert(ctx, "creative_contents", []string{"id", "kind", "created_by_kind", "origin_node_id_snapshot", "last_sequence"}, result.ContentID, result.Kind, "photographer", originNodeID, int64(result.Sequence)); err != nil {
			return Revision{}, err
		}
	}
	if result.DeclarationID == "" && draft.DeclarationID != "" {
		var source planningmedia.SourceClass
		var basis planningmedia.RightsBasis
		if err := tx.QueryRowForUpdate(ctx, "creative_rights_declarations", "source_class, rights_basis", "id=$2", draft.DeclarationID).Scan(&source, &basis); err != nil {
			if errors.Is(err, store.ErrNoRows) {
				return Revision{}, ErrUsageDenied
			}
			return Revision{}, err
		}
		granted, err := tx.Exists(ctx, "creative_usage_grants", "declaration_id=$2 AND purpose='display' AND revoked_at IS NULL", draft.DeclarationID)
		if err != nil {
			return Revision{}, err
		}
		if !granted || planningmedia.ValidatePurpose(planningmedia.RightsDeclarationInput{SourceClass: source, RightsBasis: basis}, planningmedia.PurposeMoodboardDisplay) != nil {
			return Revision{}, ErrUsageDenied
		}
		result.DeclarationID = draft.DeclarationID
	}
	if result.DeclarationID == "" {
		draft.Rights = draft.Rights.OrDefault()
		if utf8.RuneCountInString(draft.Rights.EvidenceSummary) > 500 {
			return Revision{}, creativeops.ErrValidation
		}
		declaration := planningmedia.RightsDeclarationInput{SourceClass: draft.Rights.SourceClass, RightsBasis: draft.Rights.RightsBasis, EvidenceSummary: draft.Rights.EvidenceSummary}
		if err := planningmedia.ValidatePurpose(declaration, planningmedia.PurposeMoodboardDisplay); err != nil {
			return Revision{}, ErrUsageDenied
		}
		result.DeclarationID = newID("ccrd")
		if err := tx.Insert(ctx, "creative_rights_declarations", []string{"id", "source_class", "rights_basis", "source_url", "evidence_summary"}, result.DeclarationID, draft.Rights.SourceClass, draft.Rights.RightsBasis, draft.Payload.URL, draft.Rights.EvidenceSummary); err != nil {
			return Revision{}, err
		}
		if err := tx.Insert(ctx, "creative_usage_grants", []string{"id", "declaration_id", "purpose", "evidence"}, newID("ccug"), result.DeclarationID, "display", json.RawMessage(`{"source":"manual_input"}`)); err != nil {
			return Revision{}, err
		}
	}
	payload, err := json.Marshal(draft.Payload)
	if err != nil {
		return Revision{}, err
	}
	provenanceFields := map[string]string{}
	if sourceID != "" {
		provenanceFields["source_revision_id_snapshot"] = source.ID
		provenanceFields["source_content_id_snapshot"] = source.ContentID
	}
	if draft.Kind == PoseKind && opts.baseContentID != "" {
		// Keep lineage as provenance. A previous revision can still be reclaimed.
		var parent string
		if err := tx.QueryRow(ctx, "creative_content_revisions", "id", "content_id=$2 AND sequence=$3",
			result.ContentID, int64(result.Sequence)-1).Scan(&parent); err == nil {
			provenanceFields["parent_revision_id"] = parent
		} else if !errors.Is(err, store.ErrNoRows) {
			return Revision{}, err
		}
	}
	provenance, err := json.Marshal(provenanceFields)
	if err != nil {
		return Revision{}, err
	}
	if err := tx.Insert(ctx, "creative_content_revisions", []string{"id", "content_id", "sequence", "schema_version", "payload", "rights_declaration_id", "provenance_snapshot"}, result.ID, result.ContentID, int64(result.Sequence), 1, payload, result.DeclarationID, provenance); err != nil {
		return Revision{}, err
	}
	if hasObjects(result.Kind) {
		if sourceID != "" {
			// Derived media keeps the exact verified objects of its source.
			objects = nil
			for _, m := range source.Media {
				objects = append(objects, ObjectBinding{Role: m.Role, BlobID: m.BlobID, Position: 0})
			}
		}
		for _, o := range objects {
			if err := requireReadyBlob(ctx, tx, o.BlobID); err != nil {
				return Revision{}, err
			}
			if err := tx.Insert(ctx, "creative_content_objects", []string{"content_revision_id", "blob_id", "role", "position"}, result.ID, o.BlobID, o.Role, o.Position); err != nil {
				return Revision{}, err
			}
		}
		media, err := loadMedia(ctx, tx, result.ID)
		if err != nil {
			return Revision{}, err
		}
		result.Media = media
	}
	if sourceID != "" {
		if err := RetainDerivativeRights(ctx, tx, result.ID, []Revision{source}); err != nil {
			return Revision{}, err
		}
	}
	if err := retain(result); err != nil {
		return Revision{}, err
	}
	if err := requireRoot(ctx, tx, result); err != nil {
		return Revision{}, err
	}
	return result, nil
}

// appendTo makes result the next revision of an existing content of the same
// kind, locking the content row first as the shared lock order requires.
func appendTo(ctx context.Context, tx store.TxAccountScope, result *Revision, contentID string) error {
	var kind string
	var sequence int64
	err := tx.QueryRowForUpdate(ctx, "creative_contents", "kind,last_sequence", "id=$2", contentID).Scan(&kind, &sequence)
	if errors.Is(err, store.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if kind != result.Kind || sequence == int64(^uint64(0)>>1) {
		return creativeops.ErrValidation
	}
	result.ContentID = contentID
	result.Sequence = creativeops.Revision(sequence + 1)
	_, err = tx.Update(ctx, "creative_contents", "last_sequence=$2", "id=$3", int64(result.Sequence), contentID)
	return err
}

// RequireUsable protects the selected revision. Future GC must take the same
// revision lock and explicitly check every registered root, never a source ID.
type contentReader interface {
	QueryRow(context.Context, string, string, string, ...any) store.Row
	QueryPage(context.Context, string, string, string, []store.OrderBy, int, int, ...any) (store.Rows, error)
	Exists(context.Context, string, string, ...any) (bool, error)
}

// requireReadyBlob locks a blob after the revision, matching the shared order.
func requireReadyBlob(ctx context.Context, tx store.TxAccountScope, blobID string) error {
	var state string
	err := tx.QueryRowForUpdate(ctx, "creative_blobs", "state", "id=$2", blobID).Scan(&state)
	if errors.Is(err, store.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if state != "ready" {
		return ErrNotFound
	}
	return nil
}

// loadMedia projects the verified objects of one revision without storage keys.
func loadMedia(ctx context.Context, tx contentReader, revisionID string) ([]MediaObject, error) {
	rows, err := tx.QueryPage(ctx, "creative_content_objects", "role,blob_id,position", "content_revision_id=$2", []store.OrderBy{{Column: "role"}, {Column: "position"}}, 20, 0, revisionID)
	if err != nil {
		return nil, err
	}
	var bindings []ObjectBinding
	for rows.Next() {
		var b ObjectBinding
		if err = rows.Scan(&b.Role, &b.BlobID, &b.Position); err != nil {
			rows.Close()
			return nil, err
		}
		bindings = append(bindings, b)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	media := []MediaObject{}
	for _, b := range bindings {
		m := MediaObject{Role: b.Role, BlobID: b.BlobID}
		var state string
		err := tx.QueryRow(ctx, "creative_blobs", "state,mime,byte_size,width,height,duration_ms", "id=$2", b.BlobID).Scan(&state, &m.Mime, &m.ByteSize, &m.Width, &m.Height, &m.DurationMs)
		if errors.Is(err, store.ErrNoRows) || err == nil && state != "ready" {
			return nil, ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		media = append(media, m)
	}
	if len(media) == 0 {
		return nil, ErrNotFound
	}
	return media, nil
}

func ReadInSnapshot(ctx context.Context, tx store.ReadTxAccountScope, id, purpose string) (Revision, error) {
	return requireUsable(ctx, tx, tx.QueryRow, id, purpose)
}
func RequireUsable(ctx context.Context, tx store.TxAccountScope, id, purpose string) (Revision, error) {
	return requireUsable(ctx, tx, tx.QueryRowForUpdate, id, purpose)
}

// RequireUsableShared is RequireUsable with FOR SHARE row locks, for readers
// that only need the revision to stay unchanged until they commit (media GET).
// Concurrent readers of one revision then no longer queue behind each other.
func RequireUsableShared(ctx context.Context, tx store.TxAccountScope, id, purpose string) (Revision, error) {
	return requireUsable(ctx, tx, tx.QueryRowForShare, id, purpose)
}
func requireUsable(ctx context.Context, tx contentReader, protectedRow func(context.Context, string, string, string, ...any) store.Row, id, purpose string) (Revision, error) {
	switch purpose {
	case "display":
		return requireRevision(ctx, tx, protectedRow, id, purpose, func(in planningmedia.RightsDeclarationInput) error {
			return planningmedia.ValidatePurpose(in, planningmedia.PurposeMoodboardDisplay)
		})
	case "generation_reference":
		return RequireGenerationReferenceRow(ctx, tx, protectedRow, id)
	case "ai_analysis":
		// FND-02 不授予 AI 使用。
		return Revision{}, ErrUsageDenied
	default:
		return Revision{}, creativeops.ErrValidation
	}
}

// RequireGenerationReference 为生成用途保护修订：素材可展示，且权利矩阵允许
// 所声明的素材来源用于生成。不设按素材的单独生成授权（2026-10-09 拍板）：
// 摄影师放上画布并连作参考即是意图，授权素材仍由权利矩阵拒绝。
func RequireGenerationReference(ctx context.Context, tx store.TxAccountScope, id string) (Revision, error) {
	return RequireGenerationReferenceRow(ctx, tx, tx.QueryRowForUpdate, id)
}

// ReadGenerationReferenceSnapshot 是给可信读取方的只读变体。
func ReadGenerationReferenceSnapshot(ctx context.Context, tx store.ReadTxAccountScope, id string) (Revision, error) {
	return RequireGenerationReferenceRow(ctx, tx, tx.QueryRow, id)
}

func RequireGenerationReferenceRow(ctx context.Context, tx contentReader, protectedRow func(context.Context, string, string, string, ...any) store.Row, id string) (Revision, error) {
	return requireRevision(ctx, tx, protectedRow, id, "display", generationGate)
}

// requireRevision 是共享的用途守卫。declarationGate 为该用途校验已锁定的
// 声明；gate 为 nil 时该用途直接拒绝。锁序固定：先内容/声明，后修订，
// 再授权。
func requireRevision(ctx context.Context, tx contentReader, protectedRow func(context.Context, string, string, string, ...any) store.Row, id, purpose string, declarationGate func(planningmedia.RightsDeclarationInput) error) (Revision, error) {
	r, payload, err := requireRevisionState(ctx, tx, protectedRow, id, declarationGate)
	if err != nil {
		return Revision{}, err
	}
	granted, err := tx.Exists(ctx, "creative_usage_grants", "declaration_id=$2 AND purpose=$3 AND revoked_at IS NULL", r.DeclarationID, purpose)
	if err != nil {
		return Revision{}, err
	}
	denied, err := tx.Exists(ctx, "creative_content_required_grants", "content_revision_id=$2 AND declaration_id NOT IN (SELECT declaration_id FROM creative_usage_grants WHERE account_id=$1 AND purpose=$3 AND revoked_at IS NULL)", id, purpose)
	if err != nil {
		return Revision{}, err
	}
	if !granted || denied {
		return Revision{}, ErrUsageDenied
	}
	if err := requireRoot(ctx, tx, r); err != nil {
		return Revision{}, err
	}
	if err := creativeops.Decode(payload, &r.Payload); err != nil {
		return Revision{}, err
	}
	if err := r.Payload.restoreImageBytes(); err != nil {
		return Revision{}, err
	}
	if hasObjects(r.Kind) {
		media, err := loadMedia(ctx, tx, id)
		if err != nil {
			return Revision{}, err
		}
		r.Media = media
	}
	return r, nil
}

// requireRevisionState 校验修订身份、该用途的权利矩阵与 ready 状态；
// 它刻意不查用途授权，授权流程可以在授权行还不存在时复用它。
func requireRevisionState(ctx context.Context, tx contentReader, protectedRow func(context.Context, string, string, string, ...any) store.Row, id string, declarationGate func(planningmedia.RightsDeclarationInput) error) (Revision, json.RawMessage, error) {
	// 按共享锁序，先锁内容/声明再锁修订。
	var contentID, declarationID string
	err := tx.QueryRow(ctx, "creative_content_revisions", "content_id, rights_declaration_id", "id=$2", id).Scan(&contentID, &declarationID)
	if errors.Is(err, store.ErrNoRows) {
		return Revision{}, nil, ErrNotFound
	}
	if err != nil {
		return Revision{}, nil, err
	}
	var r Revision
	if err := protectedRow(ctx, "creative_contents", "kind, origin_node_id_snapshot", "id=$2", contentID).Scan(&r.Kind, &r.OriginNodeID); err != nil {
		return Revision{}, nil, fmt.Errorf("content identity: %w", err)
	}
	var source planningmedia.SourceClass
	var basis planningmedia.RightsBasis
	if err := protectedRow(ctx, "creative_rights_declarations", "source_class, rights_basis", "id=$2", declarationID).Scan(&source, &basis); err != nil {
		if errors.Is(err, store.ErrNoRows) {
			return Revision{}, nil, ErrUsageDenied
		}
		return Revision{}, nil, fmt.Errorf("read content declaration: %w", err)
	}
	if declarationGate == nil {
		return Revision{}, nil, ErrUsageDenied
	}
	if err := declarationGate(planningmedia.RightsDeclarationInput{SourceClass: source, RightsBasis: basis}); err != nil {
		return Revision{}, nil, ErrUsageDenied
	}
	var payload json.RawMessage
	var state string
	var sequence int64
	err = protectedRow(ctx, "creative_content_revisions", "id, content_id, sequence, payload, rights_declaration_id, state", "id=$2", id).Scan(&r.ID, &r.ContentID, &sequence, &payload, &r.DeclarationID, &state)
	if err != nil {
		return Revision{}, nil, err
	}
	if state != "ready" || r.ContentID != contentID || r.DeclarationID != declarationID {
		return Revision{}, nil, ErrNotFound
	}
	r.Sequence = creativeops.Revision(sequence)
	return r, payload, nil
}

func requireRoot(ctx context.Context, tx contentReader, revision Revision) error {
	live, err := creativereference.Live(ctx, tx, []string{revision.ID})
	if err != nil {
		return err
	}
	if !live[revision.ID] {
		return ErrMissingRoot
	}
	return nil
}

func Read(ctx context.Context, scope store.AccountScope, id string) (Revision, error) {
	var result Revision
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var err error
		result, err = ReadInSnapshot(ctx, tx, id, "display")
		// A snapshot can outlive its final reference after another editor saves.
		// This public read is unavailable; creation-time missing roots remain errors.
		if errors.Is(err, ErrMissingRoot) {
			return ErrNotFound
		}
		return err
	})
	if err != nil {
		return Revision{}, err
	}
	return result, nil
}

// Preview limits inline text while retaining the exact revision identity.
// Editors must read that revision before replacing a truncated body. Model code
// is left out entirely; the content revision read is the only way to get it.
func Preview(r Revision) Revision {
	r = WithoutModelCode(r)
	if r.Kind == AssemblyKind && len(r.Payload.Assembly) > 0 {
		if stripped, ok := previewAssemblyPayload(r.Payload.Assembly); ok {
			r.Payload.Assembly = stripped
			r.Truncated = true
		}
	}
	if r.Payload.Body != nil {
		runes := []rune(*r.Payload.Body)
		if len(runes) > 2000 {
			body := string(runes[:2000])
			r.Payload.Body = &body
			r.Truncated = true
		}
	}
	return r
}

// WithoutModelCode drops generator.code from a complete model payload; every
// other field and every other kind is returned unchanged. Truncated stays as it
// was: the code is not cut short, these reads just do not offer it.
func WithoutModelCode(r Revision) Revision {
	if r.Kind != "model" || len(r.Payload.Model) == 0 {
		return r
	}
	var model map[string]json.RawMessage
	if json.Unmarshal(r.Payload.Model, &model) != nil || len(model["generator"]) == 0 {
		return r
	}
	var generator map[string]json.RawMessage
	if json.Unmarshal(model["generator"], &generator) != nil {
		return r
	}
	if _, ok := generator["code"]; !ok {
		return r
	}
	delete(generator, "code")
	raw, err := json.Marshal(generator)
	if err != nil {
		return r
	}
	model["generator"] = raw
	if raw, err = json.Marshal(model); err != nil {
		return r
	}
	r.Payload.Model = raw
	return r
}
