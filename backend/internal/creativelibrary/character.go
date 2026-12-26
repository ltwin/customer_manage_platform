package creativelibrary

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary/textindex"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const characterUndoHoldRetention = 30 * 24 * time.Hour

// ErrNotCharacter reports that a character-only operation targeted an asset of
// another kind. It wraps creativeops.ErrValidation for HTTP compatibility while
// allowing callers such as creativeagent to map non-character targets cleanly.
var ErrNotCharacter = fmt.Errorf("asset is not a character: %w", creativeops.ErrValidation)

type CharacterTarget struct {
	GroupIDs    []string `json:"group_ids,omitempty"`
	TagIDs      []string `json:"tag_ids,omitempty"`
	NewTags     []NewTag `json:"new_tags,omitempty"`
	Description string   `json:"description,omitempty"`
	Favorite    bool     `json:"is_favorite,omitempty"`
}

type CreateCharacterInput struct {
	Character creativecontent.CharacterPayload `json:"character"`
	Target    CharacterTarget                  `json:"target,omitempty"`
}

type SaveCharacterRevisionInput struct {
	ID               string                           `json:"asset_id"`
	ExpectedRevision creativeops.Revision             `json:"expected_revision"`
	Character        creativecontent.CharacterPayload `json:"character"`
}

type CharacterPatchInput struct {
	ID               string                             `json:"asset_id"`
	ExpectedRevision creativeops.Revision               `json:"expected_revision"`
	Name             *string                            `json:"name,omitempty"`
	Appearance       *string                            `json:"appearance,omitempty"`
	Views            *[]creativecontent.CharacterView   `json:"views,omitempty"`
	Sources          *[]creativecontent.CharacterSource `json:"sources,omitempty"`
	Aliases          *[]string                          `json:"aliases,omitempty"`
	Variant          *string                            `json:"variant,omitempty"`
	Origin           *string                            `json:"origin,omitempty"`
	ClearIP          bool                               `json:"clear_ip,omitempty"`
	IP               *creativecontent.CharacterIP       `json:"ip,omitempty"`
	Work             *string                            `json:"work,omitempty"`
	Attribution      *string                            `json:"attribution,omitempty"`
	SourceURLs       *[]string                          `json:"source_urls,omitempty"`
	RetainUndoHold   bool                               `json:"retain_undo_hold,omitempty"`
}

func (in CharacterPatchInput) hasPatch() bool {
	return in.Name != nil || in.Appearance != nil || in.Views != nil ||
		in.Sources != nil || in.Aliases != nil || in.Variant != nil ||
		in.Origin != nil || in.ClearIP || in.IP != nil || in.Work != nil ||
		in.Attribution != nil || in.SourceURLs != nil
}

type CharacterBrief struct {
	Name      string                       `json:"name"`
	Aliases   []string                     `json:"aliases,omitempty"`
	Variant   string                       `json:"variant,omitempty"`
	IP        *creativecontent.CharacterIP `json:"ip,omitempty"`
	Work      string                       `json:"work,omitempty"`
	ViewCount int                          `json:"view_count"`
}

type CharacterReceiptView struct {
	ContentRevisionID string `json:"content_revision_id"`
	View              string `json:"view"`
}

type CharacterReceiptBrief struct {
	Name      string                       `json:"name"`
	Variant   string                       `json:"variant,omitempty"`
	IP        *creativecontent.CharacterIP `json:"ip,omitempty"`
	Work      string                       `json:"work,omitempty"`
	ViewCount int                          `json:"view_count"`
	Views     []CharacterReceiptView       `json:"views"`
}

// CharacterAssetResult is the immutable receipt JSON written by
// CreateCharacter, SaveCharacterRevision, and PatchCharacterRevision.
type CharacterAssetResult struct {
	AssetResult
	Reused                    bool                   `json:"reused"`
	Character                 *CharacterReceiptBrief `json:"character,omitempty"`
	PreviousContentRevisionID string                 `json:"previous_content_revision_id,omitempty"`
	UndoExpiresAt             string                 `json:"undo_expires_at,omitempty"`
}

func characterBrief(card *creativecontent.CharacterPayload) *CharacterBrief {
	if card == nil {
		return nil
	}
	return &CharacterBrief{
		Name:      card.Name,
		Aliases:   slices.Clone(card.Aliases),
		Variant:   card.Variant,
		IP:        card.IP,
		Work:      card.Work,
		ViewCount: len(card.Views),
	}
}

func characterReceiptBrief(card *creativecontent.CharacterPayload) *CharacterReceiptBrief {
	if card == nil {
		return nil
	}
	views := make([]CharacterReceiptView, len(card.Views))
	for i, view := range card.Views {
		views[i] = CharacterReceiptView{
			ContentRevisionID: view.ContentRevisionID,
			View:              view.View,
		}
	}
	var ip *creativecontent.CharacterIP
	if card.IP != nil {
		copied := *card.IP
		ip = &copied
	}
	return &CharacterReceiptBrief{
		Name:      card.Name,
		Variant:   card.Variant,
		IP:        ip,
		Work:      card.Work,
		ViewCount: len(card.Views),
		Views:     views,
	}
}

func characterTitle(card creativecontent.CharacterPayload) string {
	if card.Variant == "" {
		return card.Name
	}
	return card.Name + " · " + card.Variant
}

func characterUndoHoldID(accountID, operationID, previousRevisionID string) string {
	return "cchd_" + uuid.NewSHA1(uuid.NameSpaceOID, []byte("creative-character-undo/"+accountID+"/"+operationID+"/"+previousRevisionID)).String()
}

func readCharacterCreate(raw json.RawMessage) (creativecontent.CharacterPayload, ImportTarget, error) {
	var in CreateCharacterInput
	if err := creativeops.Decode(raw, &in); err != nil {
		return creativecontent.CharacterPayload{}, ImportTarget{}, err
	}
	card, err := normalizeLibraryCharacter(in.Character)
	if err != nil {
		return creativecontent.CharacterPayload{}, ImportTarget{}, err
	}
	target := ImportTarget{
		Title: characterTitle(card), Description: in.Target.Description, Favorite: in.Target.Favorite,
		GroupIDs: in.Target.GroupIDs, TagIDs: in.Target.TagIDs, NewTags: in.Target.NewTags,
	}
	return card, target, ValidateImportTarget(target)
}

func CreateCharacter(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: "library.create_character", Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			_, _, err := readCharacterCreate(raw)
			return err
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, raw json.RawMessage) (creativeops.Outcome, error) {
			card, target, err := readCharacterCreate(raw)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			libraryRevision, err := lockLibrary(ctx, tx)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			var result AssetResult
			created, err := creativecontent.WriteCharacterAndRetain(ctx, tx, card, "", func(r creativecontent.Revision) error {
				result, err = createAssetFromRevision(ctx, tx, r, target, libraryRevision)
				return err
			})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			return characterOutcome(201, CharacterAssetResult{
				AssetResult: result,
				Reused:      result.Reused,
				Character:   characterReceiptBrief(created.Payload.Character),
			})
		},
	}, command)
}

func readCharacterSave(raw json.RawMessage) (SaveCharacterRevisionInput, error) {
	var in SaveCharacterRevisionInput
	if err := creativeops.Decode(raw, &in); err != nil {
		return in, err
	}
	if in.ID == "" || in.ExpectedRevision < 1 {
		return in, creativeops.ErrValidation
	}
	var err error
	in.Character, err = normalizeLibraryCharacter(in.Character)
	return in, err
}

func SaveCharacterRevision(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: "library.save_character_revision", Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			_, err := readCharacterSave(raw)
			return err
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, raw json.RawMessage) (creativeops.Outcome, error) {
			in, err := readCharacterSave(raw)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			result, err := saveCharacterRevisionInTx(ctx, tx, characterRevisionSave{
				ID:               in.ID,
				ExpectedRevision: in.ExpectedRevision,
				Full:             &in.Character,
				OperationID:      command.OperationID,
			})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			return characterOutcome(200, result)
		},
	}, command)
}

func readCharacterPatch(raw json.RawMessage) (CharacterPatchInput, error) {
	var fields map[string]json.RawMessage
	if err := creativeops.Decode(raw, &fields); err != nil {
		return CharacterPatchInput{}, err
	}
	var in CharacterPatchInput
	if err := creativeops.Decode(raw, &in); err != nil {
		return CharacterPatchInput{}, err
	}
	if in.ID == "" || in.ExpectedRevision < 1 {
		return CharacterPatchInput{}, creativeops.ErrValidation
	}
	var nullFields []string
	for _, key := range []string{"name", "appearance", "views", "sources", "aliases", "variant", "origin", "ip", "clear_ip", "work", "attribution", "source_urls"} {
		if value, ok := fields[key]; ok && bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			nullFields = append(nullFields, key)
		}
	}
	if len(nullFields) > 0 {
		return CharacterPatchInput{}, &creativecontent.CharacterFieldError{Fields: nullFields}
	}
	if in.ClearIP && in.IP != nil {
		return CharacterPatchInput{}, &creativecontent.CharacterFieldError{Fields: []string{"clear_ip", "ip"}}
	}
	if !in.hasPatch() {
		return CharacterPatchInput{}, &creativecontent.CharacterFieldError{Fields: []string{"patch"}}
	}
	return in, nil
}

// PatchCharacterRevision merges explicitly provided fields onto the locked
// asset's complete current character payload and persists a new revision using
// the same path as SaveCharacterRevision. When RetainUndoHold is true and a new
// revision is written, it also records a 30-day 'undo' hold on the replaced
// revision in the same transaction.
func PatchCharacterRevision(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: "library.patch_character_revision", Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			_, err := readCharacterPatch(raw)
			return err
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, raw json.RawMessage) (creativeops.Outcome, error) {
			in, err := readCharacterPatch(raw)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			result, err := saveCharacterRevisionInTx(ctx, tx, characterRevisionSave{
				ID:               in.ID,
				ExpectedRevision: in.ExpectedRevision,
				Patch:            &in,
				OperationID:      command.OperationID,
				RetainUndoHold:   in.RetainUndoHold,
			})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			return characterOutcome(200, result)
		},
	}, command)
}

type characterRevisionSave struct {
	ID               string
	ExpectedRevision creativeops.Revision
	Full             *creativecontent.CharacterPayload
	Patch            *CharacterPatchInput
	OperationID      string
	RetainUndoHold   bool
}

func mergeCharacterPatch(base creativecontent.CharacterPayload, patch CharacterPatchInput) creativecontent.CharacterPayload {
	out := base
	out.Views = slices.Clone(base.Views)
	out.StyleGroups = slices.Clone(base.StyleGroups)
	for i, group := range base.StyleGroups {
		out.StyleGroups[i].Views = slices.Clone(group.Views)
	}
	if base.Sources == nil {
		out.Sources = []creativecontent.CharacterSource{}
	} else {
		out.Sources = slices.Clone(base.Sources)
	}
	out.Aliases = slices.Clone(base.Aliases)
	out.SourceURLs = slices.Clone(base.SourceURLs)
	if base.IP != nil {
		ip := *base.IP
		out.IP = &ip
	}

	if patch.Name != nil {
		out.Name = *patch.Name
	}
	if patch.Appearance != nil {
		out.Appearance = *patch.Appearance
	}
	if patch.Views != nil {
		out.Views = slices.Clone(*patch.Views)
	}
	if patch.Sources != nil {
		if *patch.Sources == nil {
			out.Sources = []creativecontent.CharacterSource{}
		} else {
			out.Sources = slices.Clone(*patch.Sources)
		}
	}
	if patch.Aliases != nil {
		out.Aliases = slices.Clone(*patch.Aliases)
	}
	if patch.Variant != nil {
		out.Variant = *patch.Variant
	}
	if patch.Origin != nil {
		out.Origin = *patch.Origin
	}
	if patch.ClearIP {
		out.IP = nil
	} else if patch.IP != nil {
		ip := *patch.IP
		out.IP = &ip
	}
	if patch.Work != nil {
		out.Work = *patch.Work
	}
	if patch.Attribution != nil {
		out.Attribution = *patch.Attribution
	}
	if patch.SourceURLs != nil {
		out.SourceURLs = slices.Clone(*patch.SourceURLs)
	}
	return out
}

func saveCharacterRevisionInTx(ctx context.Context, tx store.TxAccountScope, in characterRevisionSave) (CharacterAssetResult, error) {
	libraryRevision, err := lockLibrary(ctx, tx)
	if err != nil {
		return CharacterAssetResult{}, err
	}
	a, err := scanAsset(tx.QueryRowForUpdate(ctx, "creative_assets", assetColumns, "id=$2", in.ID))
	if err != nil {
		return CharacterAssetResult{}, err
	}
	switch {
	case a.Kind != creativecontent.CharacterKind:
		return CharacterAssetResult{}, ErrNotCharacter
	case a.DeletedAt != nil:
		return CharacterAssetResult{}, ErrTrashed
	case a.Revision != in.ExpectedRevision:
		return CharacterAssetResult{}, ErrVersionConflict
	}
	current, err := creativecontent.RequireUsable(ctx, tx, a.ContentRevisionID, "display")
	if err != nil {
		return CharacterAssetResult{}, err
	}
	if current.Kind != a.Kind || current.ContentID != a.ContentID || current.Payload.Character == nil {
		return CharacterAssetResult{}, creativecontent.ErrMissingRoot
	}

	var card creativecontent.CharacterPayload
	if in.Patch != nil {
		card, err = normalizeLibraryCharacter(mergeCharacterPatch(*current.Payload.Character, *in.Patch))
		if err != nil {
			return CharacterAssetResult{}, err
		}
	} else {
		card = *in.Full
	}

	previousRevisionID := a.ContentRevisionID
	result := CharacterAssetResult{
		AssetResult: AssetResult{
			ID: a.ID, Title: a.Title, Description: a.Description, TagMapping: map[string]string{},
			Revision: a.Revision, ContentRevisionID: a.ContentRevisionID, LibraryRevision: libraryRevision,
		},
		PreviousContentRevisionID: previousRevisionID,
	}
	if sameCharacter(*current.Payload.Character, card) {
		result.AssetResult.Reused = true
		result.Reused = true
		result.Character = characterReceiptBrief(current.Payload.Character)
		return result, nil
	}
	a.Title = characterTitle(card)
	a.Revision++
	newRevision, err := creativecontent.WriteCharacterAndRetain(ctx, tx, card, a.ContentID, func(r creativecontent.Revision) error {
		_, err := tx.Update(ctx, "creative_assets", "content_revision_id=$2,title=$3,normalized_title=$4,revision=revision+1,updated_at=clock_timestamp()",
			"id=$5", r.ID, a.Title, textindex.Normalize(a.Title), a.ID)
		if err != nil {
			return err
		}
		return indexAsset(ctx, tx, a, r.Payload)
	})
	if err != nil {
		return CharacterAssetResult{}, err
	}
	if in.RetainUndoHold {
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return CharacterAssetResult{}, err
		}
		expiresAt := now.UTC().Add(characterUndoHoldRetention)
		holdID := characterUndoHoldID(tx.AccountID(), in.OperationID, previousRevisionID)
		if err := tx.Insert(ctx, "creative_revision_holds", []string{"id", "content_revision_id", "reason", "expires_at"},
			holdID, previousRevisionID, "undo", expiresAt); err != nil {
			return CharacterAssetResult{}, err
		}
		result.UndoExpiresAt = expiresAt.Format(time.RFC3339)
	}
	if _, err := tx.Update(ctx, "creative_library_settings", "library_revision=library_revision+1", ""); err != nil {
		return CharacterAssetResult{}, err
	}
	result.Title = a.Title
	result.ContentRevisionID = newRevision.ID
	result.Revision = a.Revision
	result.LibraryRevision++
	result.Character = characterReceiptBrief(newRevision.Payload.Character)
	return result, nil
}

func sameCharacter(a, b creativecontent.CharacterPayload) bool {
	return a.Name == b.Name && a.Appearance == b.Appearance && a.Variant == b.Variant &&
		a.Origin == b.Origin && a.Work == b.Work && a.Attribution == b.Attribution &&
		sameCharacterIP(a.IP, b.IP) && slices.Equal(a.Views, b.Views) && slices.Equal(a.Sources, b.Sources) &&
		a.ViewStyle == b.ViewStyle && slices.EqualFunc(a.StyleGroups, b.StyleGroups, func(x, y creativecontent.CharacterStyleGroup) bool {
		return x.Style == y.Style && slices.Equal(x.Views, y.Views)
	}) &&
		slices.Equal(a.Aliases, b.Aliases) && slices.Equal(a.SourceURLs, b.SourceURLs)
}

func sameCharacterIP(a, b *creativecontent.CharacterIP) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func characterOutcome(status int, result CharacterAssetResult) (creativeops.Outcome, error) {
	// The shared result historically omits false; character APIs always
	// return the reuse flag plus the immutable normalized character brief.
	result.AssetResult.Reused = result.Reused
	body, err := json.Marshal(result)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	return creativeops.Outcome{
		HTTPStatus: status, Response: body, ResultKind: "asset", ResultID: &result.ID, ResultRevision: &result.Revision,
	}, nil
}

// indexCharacter adds the card's filter columns; its text, catalog aliases
// excepted, comes from textindex.Document like every other asset.
func indexCharacter(ctx context.Context, tx store.TxAccountScope, asset Asset, text string, card *creativecontent.CharacterPayload) error {
	var ipKey, ipName, work *string
	if card.IP != nil {
		ipName = normalizedCharacterProjection(card.IP.Name)
		work = normalizedCharacterProjection(card.Work)
		if card.IP.Key != "" {
			ipKey = &card.IP.Key
		}
	}
	columns := []string{"asset_id", "normalized_text", "asset_revision", "normalization_version", "character_ip_key", "character_ip_name", "character_work"}
	return tx.Upsert(ctx, "creative_asset_search", columns, []string{"account_id", "asset_id"}, columns[1:],
		asset.ID, text, asset.Revision, textindex.Version, ipKey, ipName, work)
}

func normalizedCharacterProjection(value string) *string {
	key := creativecontent.CharacterIdentityKey(value)
	if key == "" {
		return nil
	}
	return &key
}
