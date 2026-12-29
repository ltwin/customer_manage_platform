package creativeagent

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	readAssetTool   = "read_asset"
	readCanvasTool  = "read_canvas"
	readHistoryTool = "read_history"
	imageRefsKey    = "creative_image_refs"
)

//go:embed instructions/base.md
var assistantInstruction string

func referenceLabel(id string) string { return "<<<" + id + ">>>" }

func consentHas(c Consent, class string) bool { return slices.Contains(c.Scope.DataClasses, class) }

// readableInTx is readableRevisionInTx with the library branch on.
func readableInTx(ctx context.Context, tx store.TxAccountScope, runID string, consent Consent, id string) (bool, error) {
	return readableRevisionInTx(ctx, tx, runID, consent, id, true)
}

func readableRevisionInTx(ctx context.Context, tx store.TxAccountScope, runID string, consent Consent, id string, library bool) (bool, error) {
	return directlyReadableInTx(ctx, tx, runID, consent, id, library)
}

// textureReadableInTx is whether the run may put an image in a scene slot
// (C5c1 data: 材质资产「助手可读」). Beyond what it may read, an image only a
// material asset or a model's library copy still holds counts when the
// holder is readable itself. One level: a holder's holders do not count.
// Only edit_scene asks this: the holder lends its textures to slots, never
// their pixels, so read_asset, canvas placement and the conversation's
// references keep asking readableRevisionInTx.
func textureReadableInTx(ctx context.Context, tx store.TxAccountScope, runID string, consent Consent, id string) (bool, error) {
	const library = true
	readable, err := directlyReadableInTx(ctx, tx, runID, consent, id, library)
	if err != nil || readable {
		return readable, err
	}
	var canvasID, conversationID string
	if err := tx.QueryRow(ctx, "creative_agent_runs", "canvas_id,conversation_id", "id=$2", runID).Scan(&canvasID, &conversationID); err != nil {
		return false, err
	}
	// directlyReadableInTx's branches over every holder at once: an image
	// can be held by many revisions, and edit_scene asks for up to 64 images.
	return tx.Exists(ctx, "creative_content_revision_refs", heldReadable, id, conversationID, canvasID, runID, libraryOpen(consent, library))
}

// heldReadable is directlyReadableInTx for the holders of $2: on canvas $4,
// referenced in conversation $3 before run $5 or by it, or in the library
// when $6 says the library is open.
const heldReadable = `content_revision_id=$2 AND role='texture'
AND (EXISTS (SELECT 1 FROM creative_nodes n WHERE n.account_id=$1 AND n.canvas_id=$4 AND n.content_revision_id=creative_content_revision_refs.holder_revision_id)
	OR EXISTS (SELECT 1 FROM creative_message_content_refs m WHERE m.account_id=$1 AND m.content_revision_id=creative_content_revision_refs.holder_revision_id
		AND m.message_id IN (SELECT id FROM creative_agent_messages WHERE account_id=$1 AND conversation_id=$3 AND status='complete'
			AND (ordinal < (SELECT ordinal FROM creative_agent_messages WHERE account_id=$1 AND id=(SELECT trigger_message_id FROM creative_agent_runs WHERE account_id=$1 AND id=$5)) OR run_id=$5)))
	OR ($6::boolean AND EXISTS (SELECT 1 FROM creative_assets a WHERE a.account_id=$1 AND a.content_revision_id=creative_content_revision_refs.holder_revision_id AND a.deleted_at IS NULL)))`

// libraryOpen is whether a read may reach the personal library: the caller
// asks for it and the account's consent in force allows library search.
func libraryOpen(consent Consent, library bool) bool {
	return library && consent.Scope.Mode == ScopeAccountLibrary
}

// directlyReadableInTx is the run's own access to a revision: on the current
// canvas, referenced by a complete message of the conversation before this
// run's trigger or by this run itself, or in the library when the consent in
// force allows it. Ownership, display rights and data classes are checked
// separately by whoever sends the content.
//
// There is no per-revision approval list any more. The list the client used
// to send was exactly the trigger message's references, and those carry this
// run's id, so the conversation branch already covers them.
func directlyReadableInTx(ctx context.Context, tx store.TxAccountScope, runID string, consent Consent, id string, library bool) (bool, error) {
	var canvasID, conversationID string
	if err := tx.QueryRow(ctx, "creative_agent_runs", "canvas_id,conversation_id", "id=$2", runID).Scan(&canvasID, &conversationID); err != nil {
		return false, err
	}
	if present, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND content_revision_id=$3", canvasID, id); present || err != nil {
		return present, err
	}
	if present, err := imagePreviewReadableInTx(ctx, tx, runID, canvasID, id); present || err != nil {
		return present, err
	}
	// Reading a private document preview does not grant later runs general
	// access to the image via the tool's retained message.
	present, err := tx.Exists(ctx, "creative_message_content_refs", `content_revision_id=$2 AND message_id IN (
        SELECT id FROM creative_agent_messages WHERE account_id=$1 AND conversation_id=$3 AND status='complete'
        AND COALESCE(body->>'tool_name','') <> 'read_image_doc'
        AND (COALESCE(body->>'tool_name','') <> 'inspect_image' OR run_id=$4)
        AND (ordinal < (SELECT ordinal FROM creative_agent_messages WHERE account_id=$1 AND id=(
            SELECT trigger_message_id FROM creative_agent_runs WHERE account_id=$1 AND id=$4)) OR run_id=$4
        OR (role='system' AND id IN (SELECT notification_message_id FROM creative_agent_tool_tasks
            WHERE account_id=$1 AND conversation_id=$3 AND notification_message_id IS NOT NULL))))`, id, conversationID, runID)
	if err != nil || present || !libraryOpen(consent, library) {
		return present, err
	}
	return tx.Exists(ctx, "creative_assets", "content_revision_id=$2 AND deleted_at IS NULL", id)
}

// resolveReference builds serializable framework input. Executable image
// handles are bound later, outside checkpoint state, at the gateway boundary.
// The flag reports whether the revision's content is attached, which is what
// the dispatch check has to keep re-examining; a bare label carries nothing.
func (s *Service) resolveReference(ctx context.Context, tx store.TxAccountScope, runID, id string, consent Consent, imageCapable bool) (*schema.Message, bool, error) {
	approved, err := readableInTx(ctx, tx, runID, consent, id)
	if err != nil {
		return nil, false, err
	}
	if !approved {
		return schema.UserMessage(referenceLabel(id) + "（本轮未授权读取，只有引用标识）"), false, nil
	}
	ref, err := s.readReference(ctx, tx, id, consent, imageCapable)
	if err != nil {
		return nil, false, err
	}
	message, err := referenceMessage(id, ref)
	return message, err == nil, err
}

// referenceMessage writes what a reference gives into a user message: a text
// body quoted, a model's facts as JSON, an image to bind later.
func referenceMessage(id string, ref reference) (*schema.Message, error) {
	message := schema.UserMessage(referenceLabel(id))
	switch {
	case ref.character != nil:
		facts := map[string]any{"content_revision_id": id}
		ref.character.addFacts(facts)
		raw, err := json.Marshal(facts)
		if err != nil {
			return nil, err
		}
		message.Content += "\n" + string(raw)
		message.Extra = map[string]any{characterRefKey: id}
	case ref.model != nil:
		facts, err := json.Marshal(modelReference{Model: ref.model, ThumbnailOmitted: ref.thumbnailOmitted})
		if err != nil {
			return nil, err
		}
		message.Content += "\n" + string(facts)
	case ref.material != nil:
		facts, err := json.Marshal(materialReference{Material: ref.material, ThumbnailOmitted: ref.thumbnailOmitted})
		if err != nil {
			return nil, err
		}
		message.Content += "\n" + string(facts)
	case ref.hdri != nil:
		facts, err := json.Marshal(map[string]any{"hdri": ref.hdri, "thumbnail_omitted": ref.thumbnailOmitted})
		if err != nil {
			return nil, err
		}
		message.Content += "\n" + string(facts)
	case ref.pose != nil:
		facts, err := json.Marshal(poseReference{Pose: ref.pose, ThumbnailOmitted: ref.thumbnailOmitted})
		if err != nil {
			return nil, err
		}
		message.Content += "\n" + string(facts)
	case ref.assembly != nil:
		facts, err := json.Marshal(assemblyReference{Assembly: ref.assembly, ThumbnailOmitted: ref.thumbnailOmitted})
		if err != nil {
			return nil, err
		}
		message.Content += "\n" + string(facts)
	case ref.body != nil:
		message.Content += "\n" + quotedContentOpen + "\n" + *ref.body + "\n" + quotedContentClose
	}
	if ref.image != "" {
		message.Extra = map[string]any{imageRefsKey: ref.image}
	}
	return message, nil
}

// reference is what an approved revision gives the model, including an image
// locator when it may see the image.
type reference struct {
	body             *string
	image            string
	model            *creativecontent.ModelFacts
	material         *creativecontent.MaterialFacts
	hdri             *creativecontent.HDRIPayload
	pose             *poseReferenceFacts
	assembly         *creativecontent.AssemblyFacts
	thumbnailOmitted string
	character        *characterReference
}

// modelReference is a model's facts as written into the conversation.
type modelReference struct {
	Model            *creativecontent.ModelFacts `json:"model"`
	ThumbnailOmitted string                      `json:"thumbnail_omitted,omitempty"`
}

// materialReference is a material's facts as written into the conversation.
type materialReference struct {
	Material         *creativecontent.MaterialFacts `json:"material"`
	ThumbnailOmitted string                         `json:"thumbnail_omitted,omitempty"`
}

type poseReferenceFacts struct {
	creativecontent.PoseFacts
	LegLengthM *float64                            `json:"leg_length_m,omitempty"`
	Bones      map[string]creativecontent.PoseBone `json:"bones"`
}

type poseReference struct {
	Pose             *poseReferenceFacts `json:"pose"`
	ThumbnailOmitted string              `json:"thumbnail_omitted,omitempty"`
}

type assemblyReference struct {
	Assembly         *creativecontent.AssemblyFacts `json:"assembly"`
	ThumbnailOmitted string                         `json:"thumbnail_omitted,omitempty"`
}

// withoutThumbnail keeps the facts and replaces the image locator with
// thumbnail_omitted. A read_asset result is
// the facts as JSON; a reference is its label, a newline, then the JSON. ok
// is false for anything else, whose message carries the image alone.
func withoutThumbnail(content, reason string) (string, bool) {
	label, body, found := strings.Cut(content, "\n")
	if found {
		label += "\n"
	} else {
		label, body = "", content
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(body), &fields) != nil || fields["preview_content_revision_id"] == nil && fields["model"] == nil && fields["material"] == nil && fields["pose"] == nil && fields["assembly"] == nil && fields["hdri"] == nil {
		return content, false
	}
	why, err := json.Marshal(reason)
	if err != nil {
		return content, false
	}
	delete(fields, "image_revision_id")
	delete(fields, "preview_content_revision_id")
	fields["thumbnail_omitted"] = why
	raw, err := json.Marshal(fields)
	if err != nil {
		return content, false
	}
	return label + string(raw), true
}

// readReference reads an approved revision under the consent's data classes.
func (s *Service) readReference(ctx context.Context, tx store.TxAccountScope, id string, consent Consent, imageCapable bool) (reference, error) {
	rev, err := creativecontent.RequireUsable(ctx, tx, id, "display")
	if err != nil {
		return reference{}, translateContent(err)
	}
	switch rev.Kind {
	case "text":
		if !consentHas(consent, "text") {
			return reference{}, ErrEgressRequired
		}
		return reference{body: rev.Payload.Body}, nil
	case "image":
		// Capability first: a model that cannot see images never asks for
		// image egress, and saying "not authorised" would send the
		// photographer looking for a permission that does not exist.
		if !imageCapable || s.images == nil {
			return reference{}, ErrModelCapability
		}
		if !consentHas(consent, "image_preview") {
			return reference{}, ErrEgressRequired
		}
		return reference{image: id}, nil
	case creativecontent.CharacterKind:
		if !consentHas(consent, "media_metadata") {
			return reference{}, ErrEgressRequired
		}
		// A version is read by its ID: a canvas node keeps its card when the
		// asset is trashed or purged (data: 角色卡节点), for every caller.
		facts, err := s.readCharacterReference(ctx, tx, rev, consent, imageCapable)
		return reference{character: facts}, err
	case "model":
		if !consentHas(consent, "media_metadata") {
			return reference{}, ErrEgressRequired
		}
		facts, ok := creativecontent.ModelFactsOf(rev.Payload)
		if !ok {
			return reference{}, ErrUnsupportedSegment
		}
		var slots []json.RawMessage
		for _, slot := range facts.Materials {
			slots = append(slots, slot)
		}
		if ids := creativecontent.TextureImageIDs(slots...); len(ids) > 0 {
			if facts.Images, err = creativecontent.TextureImagesInTx(ctx, tx, ids); err != nil {
				return reference{}, err
			}
		}
		return s.withThumbnail(reference{model: &facts}, id, consent, imageCapable), nil
	case "material":
		if !consentHas(consent, "media_metadata") {
			return reference{}, ErrEgressRequired
		}
		facts, ok := creativecontent.MaterialFactsOf(rev.Payload)
		if !ok {
			return reference{}, ErrUnsupportedSegment
		}
		if facts.Images, err = creativecontent.TextureImagesInTx(ctx, tx, creativecontent.TextureImageIDs(facts.Slot)); err != nil {
			return reference{}, err
		}
		return s.withThumbnail(reference{material: &facts}, id, consent, imageCapable), nil
	case creativecontent.HDRIKind:
		if !consentHas(consent, "media_metadata") {
			return reference{}, ErrEgressRequired
		}
		if rev.Payload.HDRI == nil {
			return reference{}, ErrUnsupportedSegment
		}
		return s.withThumbnail(reference{hdri: rev.Payload.HDRI}, id, consent, imageCapable), nil
	case creativecontent.PoseKind:
		if !consentHas(consent, "media_metadata") {
			return reference{}, ErrEgressRequired
		}
		facts, ok := creativecontent.PoseFactsOf(rev.Payload)
		if !ok {
			return reference{}, ErrUnsupportedSegment
		}
		pose := rev.Payload.Pose
		return s.withThumbnail(reference{pose: &poseReferenceFacts{PoseFacts: facts, LegLengthM: pose.LegLengthM, Bones: pose.Bones}},
			id, consent, imageCapable), nil
	case creativecontent.AssemblyKind:
		if !consentHas(consent, "media_metadata") {
			return reference{}, ErrEgressRequired
		}
		facts, ok := creativecontent.AssemblyFactsOf(rev.Payload)
		if !ok {
			return reference{}, ErrUnsupportedSegment
		}
		if modelIDs := creativecontent.AssemblyModelRevisionIDs(rev.Payload); len(modelIDs) > 0 {
			summaries, err := creativecontent.ReadModelSummariesInTx(ctx, tx, modelIDs)
			if err != nil {
				return reference{}, err
			}
			for i := range facts.Objects {
				if revID := facts.Objects[i].ModelRevisionID; revID != "" {
					if m, ok := summaries[revID]; ok && m.Usable && m.NameHint != nil {
						facts.Objects[i].ModelName = *m.NameHint
					}
				}
			}
		}
		return s.withThumbnail(reference{assembly: &facts}, id, consent, imageCapable), nil
	default:
		return reference{}, ErrUnsupportedSegment
	}
}

// withThumbnail records either an attachment or its omission reason.
func (s *Service) withThumbnail(ref reference, id string, consent Consent, imageCapable bool) reference {
	switch {
	case !imageCapable || s.images == nil:
		ref.thumbnailOmitted = "model_cannot_see_images"
	case !consentHas(consent, "image_preview"):
		ref.thumbnailOmitted = "image_preview_not_allowed"
	default:
		ref.image = id
	}
	return ref
}

func toolNameMap(messages []*schema.Message) map[string]string {
	names := map[string]string{}
	for _, m := range messages {
		for _, call := range m.ToolCalls {
			names[call.ID] = call.Function.Name
		}
	}
	return names
}

func messageToolName(m *schema.Message, names map[string]string) string {
	if n := names[m.ToolCallID]; n != "" {
		return n
	}
	return m.ToolName
}

// Optional demo inspection, after consent and revision authorization,
// before historical previews compete for the current image allowance.
var extensionRestrictedTool func([]llmgateway.Message) string
var extensionDelegate func(context.Context, *runtimeHandler, *schema.Message, string) ([]llmgateway.Message, []string, error)
var extensionInspectionItems func(*schema.Message, string) []webImportImageItem
var extensionInspection func(context.Context, *runtimeHandler, *schema.Message, []webImportImageItem, map[string]bool) ([]llmgateway.Message, []string, error)

// A window handoff adds a runtime-authored reminder behind the receipt.
// Never skip an actual user message, even if it quotes the same reminder.
func delegateSource(messages []*schema.Message) *schema.Message {
	n := len(messages)
	if n > 1 && messages[n-1].Extra[handoffKey] == "1" && messages[n-1].Role == schema.User && messages[n-1].Content == handoffHint {
		n--
	}
	return messages[n-1]
}

func (h *runtimeHandler) bindMessages(ctx context.Context, source []*schema.Message, messages []llmgateway.Message) ([]llmgateway.Message, error) {
	if h.replay != nil {
		return h.replay.Messages, nil
	}
	source = copyForPrompt(source)
	messages = slices.Clone(messages)
	for i := range messages {
		messages[i].ToolCalls = slices.Clone(messages[i].ToolCalls)
		messages[i].Blocks = slices.Clone(messages[i].Blocks)
	}
	// Capability information belongs to this request only. It must not
	// accumulate in framework state, change the tool JSON or outlive consent.
	if h.toolHint != "" && len(messages) > 0 && messages[0].Role == llmgateway.RoleSystem && len(messages[0].Blocks) > 0 {
		messages[0].Blocks[0].Text += "\n" + h.toolHint
	}
	toolNames := map[string]string{}
	toolArgs := map[string]string{}
	for _, message := range source {
		for _, call := range message.ToolCalls {
			toolNames[call.ID] = call.Function.Name
			toolArgs[call.ID] = call.Function.Arguments
		}
	}
	var joint []viewReceipt
	var previews []batchReview
	characters := map[int]characterAttachments{}
	webImports := map[int][]webImportImageItem{}
	compactionActive := map[string]bool{}
	imageAuthorized := false
	library := false
	readable := map[string]bool{}
	if err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		c, err := effectiveConsentInTx(ctx, tx, h.held.ConsentID)
		if err != nil {
			return err
		}
		imageAuthorized = consentHas(c, "image_preview")
		library = libraryOpen(c, true)
		if !h.preViews && imageAuthorized {
			if err := h.recoverToolImages(ctx, tx); err != nil {
				return err
			}
			joint, err = deliveredViews(ctx, tx, h.held.RunID, requestedViews(source))
			if err != nil {
				return err
			}
		}
		for i, message := range source {
			if cid, _ := message.Extra[inputCompactionIDKey].(string); cid != "" {
				if _, checked := compactionActive[cid]; !checked {
					active, err := tx.Exists(ctx, "creative_agent_compactions", "id=$2 AND invalidated_at IS NULL", cid)
					if err != nil {
						return err
					}
					compactionActive[cid] = active
				}
			}
			tname := messageToolName(message, toolNames)
			if id := characterAttachmentID(message); id != "" &&
				(message.Role != schema.Tool || tname == readAssetTool) {
				attachments, err := h.characterAttachmentsInTx(ctx, tx, id, c)
				if err != nil {
					return err
				}
				characters[i] = attachments
			}
			items := webImportImageItems(message, tname)
			if extensionInspectionItems != nil && i == len(source)-1 && len(items) == 0 {
				items = extensionInspectionItems(message, tname)
			}
			if len(items) > 0 {
				enrichWebImportTitles(items, toolArgs[message.ToolCallID])
				webImports[i] = items
				for _, item := range items {
					id := item.ContentRevisionID
					if readable[id] {
						continue
					}
					if readable[id], err = readableInTx(ctx, tx, h.held.RunID, c, id); err != nil {
						return err
					}
				}
			}
			id := messageImageID(message)
			if id == "" || readable[id] {
				continue
			}
			if review, ok := reviewOf(message); ok {
				if readable[id], err = h.validReview(ctx, tx, c, review); err != nil {
					return err
				}
				if readable[id] {
					previews = append(previews, review)
				}
				continue
			}
			if extensionProofTools[tname] != "" && message.Role == schema.Tool {
				readable[id] = consentHas(c, "canvas_metadata") && h.toolProof(id) != nil
				continue
			}
			if builtinImage(id) {
				readable[id] = true // the platform's own, no grant involved
				continue
			}
			if readable[id], err = readableInTx(ctx, tx, h.held.RunID, c, id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	// What library tools received or returned leaves with every later request
	// only while library search stays open, in this run and from history alike.
	// Protected call arguments and reasoning are redacted without mutating
	// persisted messages, and invalidated compaction summaries are dropped.
	carried := false
	invalidatedCompactions := map[int]bool{}
	var boundCompactions []string
	for i, message := range source {
		if cid, _ := message.Extra[inputCompactionIDKey].(string); cid != "" {
			if !compactionActive[cid] {
				invalidatedCompactions[i] = true
				continue
			}
			if !slices.Contains(boundCompactions, cid) {
				boundCompactions = append(boundCompactions, cid)
			}
		}
		if message.Role == schema.Assistant {
			hasProtected := false
			if len(messages[i].ToolCalls) > 0 {
				for j := range messages[i].ToolCalls {
					tc := &messages[i].ToolCalls[j]
					if libraryProtectedTool(tc.Name) {
						hasProtected = true
						if library {
							carried = true
							continue
						}
						tc.Arguments = json.RawMessage(libraryArgsWithheld)
						continue
					}
					if libraryResultTool(tc.Name, string(tc.Arguments)) {
						hasProtected = true
						if library {
							carried = true
						}
					}
				}
			} else {
				for _, call := range message.ToolCalls {
					if libraryProtectedTool(call.Function.Name) || libraryResultTool(call.Function.Name, call.Function.Arguments) {
						hasProtected = true
						if library {
							carried = true
						}
					}
				}
			}
			if hasProtected && !library {
				messages[i].Reasoning = ""
			}
			continue
		}
		name := messageToolName(message, toolNames)
		if message.Role != schema.Tool || message.Content == unavailableReply || !payloadContainsLibrary(name, toolArgs[message.ToolCallID], message.Content) {
			continue
		}
		if library {
			carried = true
			continue
		}
		message.Content = libraryWithheld
		messages[i].Blocks = []llmgateway.Block{{Kind: llmgateway.BlockText, Text: libraryWithheld}}
	}
	h.setLibraryBound(carried)
	h.setBoundCompactions(boundCompactions)
	if extensionDelegate != nil && imageAuthorized && len(source) > 0 && h.held.Model.Capability.ImageInput {
		last := delegateSource(source)
		focused, ids, err := extensionDelegate(ctx, h, last, messageToolName(last, toolNames))
		if err != nil {
			return nil, err
		}
		if len(focused) > 0 {
			h.setBoundRevisions(ids)
			h.setComposition(composeMessages(nil, focused, 0, nil))
			return focused, nil
		}
	}
	if extensionInspection != nil && imageAuthorized && len(source) > 0 {
		last := len(source) - 1
		if items := webImports[last]; len(items) > 0 {
			focused, ids, err := extensionInspection(ctx, h, source[last], items, readable)
			if err != nil {
				return nil, err
			}
			if len(focused) > 0 {
				h.setBoundRevisions(ids)
				h.setComposition(composeMessages(nil, focused, 0, nil))
				return focused, nil
			}
		}
	}
	seen := map[string]bool{}
	var total int64
	placement := h.visualPlacement(source)
	var boundImages []string
	order := imageMessageOrder(source)
	imageLimit := promptImageLimit(h.service.limits, source, order, characters, webImports)
	views := &promptViews{}
	var ready map[int]preparedView
	if !h.preViews {
		views = collectViews(h.held.RunID, source, toolNames, toolArgs, joint, h.toolImages)
		order = views.order
		if len(characters) == 0 && len(webImports) == 0 {
			imageLimit = min(promptImageBytes, h.service.limits.ImagePreviewBytes)
		}
		if imageAuthorized && h.held.Model.Capability.ImageInput {
			h.mu.Lock()
			cached := h.overview
			h.mu.Unlock()
			ready = h.prepareViews(ctx, source, toolNames, views, readable, imageLimit)
			if cached != nil && readable[cached.RevisionID] && len(characters) == 0 && len(webImports) == 0 {
				views.reuseOverview(source, ready, cached, h.service.limits)
				order = views.order
			}
		}
	}
	for _, i := range order {
		message := source[i]
		if items, ok := webImports[i]; ok {
			blocks, caption, boundIDs, err := h.bindWebImportImages(ctx, items, readable, imageAuthorized, webImportImagesOmitted(message), imageLimit, seen, &total, &messages[i])
			if err != nil {
				return nil, err
			}
			boundImages = append(boundImages, boundIDs...)
			if caption != "" && !h.preViews {
				placement.addSet(i, "", nil, items, blocks, seen)
			} else if caption != "" {
				label := llmgateway.Block{Kind: llmgateway.BlockText, Text: "import_web_images 导入的网页参考图（" + caption + "；每张图上方标明对应 node_id 与修订，请逐张核对后再选用）"}
				placement.put(&messages[i], append([]llmgateway.Block{label}, blocks...), views.requested[i])
			}
			continue
		}
		if character, ok := characters[i]; ok {
			blocks, caption, err := h.bindCharacterImages(ctx, character, imageLimit, seen, &total, &messages[i])
			if err != nil {
				return nil, err
			}
			if caption != "" && !h.preViews {
				placement.addSet(i, character.id, character.views, nil, blocks, seen)
			} else if caption != "" {
				label := llmgateway.Block{Kind: llmgateway.BlockText, Text: referenceLabel(character.id) + " 的角色卡参考图（" + caption + "）"}
				if message.Role == schema.Tool {
					placement.put(&messages[i], append([]llmgateway.Block{label}, blocks...), views.requested[i])
				} else {
					messages[i].Blocks = append(append(messages[i].Blocks, label), blocks...)
				}
			}
			continue
		}
		id, _ := message.Extra[imageRefsKey].(string)
		toolName := messageToolName(message, toolNames)
		if message.Role == schema.Tool && (toolName == readAssetTool || toolName == renderViewTool || imageReadResult(toolName) || extensionProofTools[toolName] != "") {
			id = messageImageID(message)
		}
		if id == "" || seen[id] {
			continue
		}
		var omitted string
		switch {
		case !readable[id]:
			omitted = "thumbnail_unreadable"
		case !h.held.Model.Capability.ImageInput || h.service.images == nil && !builtinImage(id) && h.toolProof(id) == nil:
			omitted = "model_cannot_see_images"
		case !imageAuthorized:
			omitted = "image_preview_not_allowed"
		}
		if omitted != "" {
			facts, hasFacts := withoutThumbnail(message.Content, omitted)
			if hasFacts {
				delete(message.Extra, imageRefsKey)
				message.Content = facts
				messages[i].Blocks = []llmgateway.Block{{Kind: llmgateway.BlockText, Text: facts}}
			}
			// Metadata-only results already say why there is no thumbnail. Do
			// not register a new visual reference after access was withdrawn.
			switch {
			case hasFacts && !views.requested[i] && !imageReadResult(toolName):
				delete(views.byIndex, i)
			case omitted == "model_cannot_see_images":
				views.omit(i, "model_unsupported")
			default:
				views.omit(i, "unreadable")
			}
			continue
		}
		optional := message.Role == schema.Tool || message.Extra[batchReviewKey] != nil
		if group, _ := message.Extra["creative_history_group"].(string); group != "" {
			optional = true
		}
		if !h.preViews && len(seen) >= h.service.limits.ImagePreviewCount {
			reason := "capacity"
			if len(views.requested) > 0 && !views.requested[i] {
				reason = "superseded"
			}
			views.omit(i, reason)
			if imageReadResult(toolName) || toolName == renderViewTool || reason == "superseded" {
				continue
			}
			if optional {
				omitImage(message)
				messages[i].Blocks = []llmgateway.Block{{Kind: llmgateway.BlockText, Text: message.Content}}
				continue
			}
			if err := h.omitCountLimit(ctx, message, &messages[i], id, len(seen)); err != nil {
				return nil, err
			}
			continue
		}
		prep, ok := ready[i]
		if !ok {
			prep.image, prep.err = h.promptImage(ctx, id, imageLimit, message.Role == schema.Tool && toolName == readImageDocTool)
		}
		handle, err := prep.image, prep.err
		if r := views.exact[i]; err == nil && r.Grid != "" && views.byIndex[i].attached(handle).Grid != r.Grid {
			views.omit(i, "expired")
			continue
		}
		if err != nil && message.Extra[batchReviewKey] != nil && ctx.Err() == nil {
			views.omit(i, "unreadable")
			continue
		}
		var sizeLimit *creativemedia.ImagePreviewLimitError
		if errors.As(err, &sizeLimit) {
			views.omit(i, "capacity")
			if !h.preViews && (imageReadResult(toolName) || toolName == renderViewTool) {
				continue
			}
			reason := fmt.Sprintf("图片大小为 %s，单图上限 %s，本次压缩后的预览仍超过 %s。", imageBytesLabel(sizeLimit.SizeBytes), imageBytesLabel(h.service.limits.ImagePreviewBytes), imageBytesLabel(sizeLimit.LimitBytes))
			if err := h.omitLimitedImage(ctx, message, &messages[i], id, "creative_image_size_limit", reason); err != nil {
				return nil, err
			}
			continue
		}
		if err != nil && unreadableImage(err) {
			views.omit(i, "unreadable")
			// Image-document projections have a delivery digest. A retired
			// render_view from a prior run retains its existing plain notice.
			if !h.preViews && imageReadResult(toolName) {
				continue
			}
			// Retain structured facts when a thumbnail is unavailable.
			if facts, ok := withoutThumbnail(message.Content, "thumbnail_unreadable"); ok {
				delete(message.Extra, imageRefsKey)
				message.Content = facts
				messages[i].Blocks = []llmgateway.Block{{Kind: llmgateway.BlockText, Text: message.Content}}
				continue
			}
			// An earlier image that can no longer be prepared must not take the
			// whole conversation down with it; the model is told it is missing.
			if optional {
				delete(message.Extra, imageRefsKey)
				message.Content = referenceLabel(id) + "（这张图片已无法读取，没有发送给你）"
				messages[i].Blocks = []llmgateway.Block{{Kind: llmgateway.BlockText, Text: message.Content}}
				continue
			}
			return nil, fmt.Errorf("%w: image %s: %v", ErrNotFound, id, err)
		}
		if err != nil {
			return nil, err
		}
		if len(seen) >= h.service.limits.ImagePreviewCount {
			if err := h.omitCountLimit(ctx, message, &messages[i], id, len(seen)); err != nil {
				return nil, err
			}
			continue
		}
		totalLimit := min(h.service.limits.ImagePreviewTotalBytes, promptImageBytes)
		if total+handle.ByteSize > totalLimit {
			views.omit(i, "capacity")
			if !h.preViews && (imageReadResult(toolName) || toolName == renderViewTool) {
				continue
			}
			reason := fmt.Sprintf("图片总大小超过上下文容量：已加载 %s，本图 %s，合计 %s，每轮上限 %s。", imageBytesLabel(total), imageBytesLabel(handle.ByteSize), imageBytesLabel(total+handle.ByteSize), imageBytesLabel(totalLimit))
			if err := h.omitLimitedImage(ctx, message, &messages[i], id, "creative_image_total_limit", reason); err != nil {
				return nil, err
			}
			continue
		}
		seen[id] = true
		total += handle.ByteSize
		block := llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: handle}
		if message.Role == schema.Tool || views.requested[i] {
			label := h.viewLabel(message, toolName, handle)
			if imageReadResult(toolName) {
				boundImages = append(boundImages, id)
			}
			placement.put(&messages[i], []llmgateway.Block{{Kind: llmgateway.BlockText, Text: referenceLabel(id) + label}, block}, views.requested[i])
		} else {
			messages[i].Blocks = append(messages[i].Blocks, block)
		}
	}
	keptSource := source
	if len(invalidatedCompactions) > 0 {
		for i, set := range placement.sets {
			for retired := range invalidatedCompactions {
				if retired < set.source {
					placement.sets[i].wire--
				}
			}
		}
		keptSource = make([]*schema.Message, 0, len(source)-len(invalidatedCompactions))
		keptMessages := make([]llmgateway.Message, 0, len(messages)-len(invalidatedCompactions)+len(placement.extra))
		for i := range messages {
			if invalidatedCompactions[i] {
				continue
			}
			if i < len(source) {
				keptSource = append(keptSource, source[i])
			}
			keptMessages = append(keptMessages, messages[i])
		}
		messages = keptMessages
	}
	firstExtra := len(messages)
	messages = append(messages, placement.extra...)
	var cue string
	if !h.preViews {
		var err error
		messages, boundImages, cue, err = h.fitViews(ctx, source, messages, views, boundImages, placement)
		if err != nil {
			return nil, err
		}
	}
	if len(messages) > 400 {
		return nil, errTurnMessages
	}
	h.boundReviews = nil
	for _, r := range previews {
		if reviewAttached(messages, r.Image) {
			h.boundReviews = append(h.boundReviews, r)
		}
	}
	if h.preViews && len(h.reviews) > 0 {
		checked, err := h.checkReviews(ctx, messages)
		if err != nil {
			return nil, err
		}
		messages = checked
	}
	h.setBoundRevisions(boundImages)
	skillBytes := 0
	if h.held.Skill != nil {
		skillBytes = len(h.held.Skill.Instructions)
	}
	composition := composeMessages(keptSource, messages, skillBytes, toolNames)
	composition.ReviewCue = cue
	h.setComposition(composition)
	ordered := placement.ordered(messages, firstExtra)
	if !h.preViews && len(views.missing) > 0 {
		h.window.pinOmission(ordered, firstExtra)
	}
	return ordered, nil
}

type promptContext struct {
	DraftRevision int64           `json:"draft_revision"`
	Text          string          `json:"text"`
	Model         string          `json:"model"`
	Parameters    json.RawMessage `json:"parameters"`
}

type canvasNodeContext struct {
	ID         string  `json:"id"`
	Title      string  `json:"title"`
	Type       string  `json:"type"`
	Parent     *string `json:"parent_id,omitempty"`
	X          float64 `json:"x"`
	Y          float64 `json:"y"`
	Width      float64 `json:"width"`
	Height     float64 `json:"height"`
	Revision   *string `json:"content_revision_id,omitempty"`
	DocumentID *string `json:"document_id,omitempty"`
	// CreatedAt is when the node first appeared; undoing its removal keeps it.
	CreatedAt time.Time `json:"created_at"`
	// Text is the start of a text node's body; read_asset reads all of it.
	Text   string         `json:"text,omitempty"`
	Prompt *promptContext `json:"prompt,omitempty"`
	// ExportSource is set on an image exported from a scene that still shows
	// the exported picture: which camera, which pass, and its lens.
	ExportSource *exportSourceContext `json:"export_source,omitempty"`
	Versions     int                  `json:"versions,omitempty"`
	Generation   string               `json:"generation_state,omitempty"`
	Error        *string              `json:"generation_error,omitempty"`
}

// exportSourceContext is an export image's based_on as the model reads it
// (contracts「导出图来源」): lens is null for images exported before it was
// recorded; state is current, stale (the scene changed what the image shows)
// or unavailable.
type exportSourceContext struct {
	SceneDocumentID string               `json:"scene_document_id"`
	SceneRevision   creativeops.Revision `json:"scene_revision"`
	// MarkerID is null for an export by camera, whose frame is 0.
	MarkerID       *string                         `json:"marker_id"`
	Frame          int                             `json:"frame"`
	CameraObjectID string                          `json:"camera_object_id"`
	Pass           string                          `json:"pass"`
	Lens           *creativecanvas.SceneExportLens `json:"lens"`
	State          string                          `json:"state"`
}

type canvasContext struct {
	ContentRevisionIDs []string            `json:"content_revision_ids,omitempty"`
	ID                 string              `json:"canvas_id"`
	Name               string              `json:"name"`
	NodeCount          int                 `json:"node_count"`
	Nodes              []canvasNodeContext `json:"nodes"`
	Edges              []map[string]string `json:"edges"`
	NextOffset         *int                `json:"next_offset,omitempty"`
}

// canvasSummary is the canvas line frozen into a run's input: its name and
// size. The nodes themselves are read live with read_canvas.
func canvasSummary(ctx context.Context, tx store.TxAccountScope, canvasID string) (canvasContext, error) {
	out := canvasContext{ID: canvasID, Nodes: []canvasNodeContext{}, Edges: []map[string]string{}}
	if err := tx.QueryRow(ctx, "creative_canvases", "name", "id=$2", canvasID).Scan(&out.Name); err != nil {
		return out, err
	}
	count, err := tx.Count(ctx, "creative_nodes", "canvas_id=$2", canvasID)
	out.NodeCount = int(count)
	return out, err
}

// textPreviewBytes bounds the body read_canvas inlines per text node.
const textPreviewBytes = 600

// canvasView pages the live canvas for the model: what each node is, where it
// sits, what it would generate with, and the edges touching the page.
func canvasView(c creativecanvas.Canvas, offset, limit int) canvasContext {
	out := canvasContext{ID: c.ID, Name: c.ProjectName, NodeCount: len(c.Nodes), Nodes: []canvasNodeContext{}, Edges: []map[string]string{}}
	nodes := slices.Clone(c.Nodes)
	slices.SortFunc(nodes, func(a, b creativecanvas.Node) int { return strings.Compare(a.ID, b.ID) })
	if offset > len(nodes) {
		offset = len(nodes)
	}
	page := nodes[offset:]
	if len(page) > limit {
		page = page[:limit]
		next := offset + limit
		out.NextOffset = &next
	}
	on := map[string]bool{}
	for _, n := range page {
		on[n.ID] = true
		node := canvasNodeContext{ID: n.ID, Title: n.Title, Type: strings.TrimPrefix(n.TypeKey, "core."), Parent: n.ParentID, X: n.X, Y: n.Y, Width: n.Width, Height: n.Height,
			Revision: n.ContentRevisionID, CreatedAt: n.CreatedAt.UTC(), Generation: n.Status.GenerationState, Error: n.Status.Error}
		if (n.TypeKey == "core.layered_image" || extensionDocumentKeys[n.TypeKey]) && !n.Unavailable && n.DocumentTrashed != nil && !*n.DocumentTrashed {
			node.DocumentID = n.DocumentID
		}
		if n.Content != nil && n.Content.Payload.Body != nil && n.TypeKey == "core.text" {
			node.Text = utf8Prefix(*n.Content.Payload.Body, textPreviewBytes)
		}
		if p := n.Prompt; p != nil && p.ActionKey == creativecanvas.GenerationAction {
			node.Prompt = &promptContext{DraftRevision: int64(p.Revision), Text: p.Text, Model: p.ModelKey, Parameters: p.Parameters}
		}
		if n.Versions != nil {
			node.Versions = n.Versions.Count
		}
		if b, ok := creativecanvas.SceneExportOf(n); ok {
			var marker *string
			if b.MarkerID != "" {
				marker = &b.MarkerID
			}
			node.ExportSource = &exportSourceContext{SceneDocumentID: b.SceneDocumentID, SceneRevision: b.SceneRevision, MarkerID: marker, Frame: b.Frame, CameraObjectID: b.CameraObjectID, Pass: b.Pass, Lens: b.Lens, State: n.BasedOnState}
		}
		out.Nodes = append(out.Nodes, node)
	}
	for _, e := range c.Edges {
		if on[e.SourceNodeID] || on[e.TargetNodeID] {
			out.Edges = append(out.Edges, map[string]string{"source": e.SourceNodeID, "target": e.TargetNodeID})
		}
	}
	return out
}

func (h *runtimeHandler) readCanvas(ctx context.Context, raw string) (string, error) {
	var args struct {
		Offset int `json:"offset"`
		Limit  int `json:"limit"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return "", err
	}
	if args.Offset < 0 || args.Limit < 1 || args.Limit > 50 {
		return "", creativeops.ErrValidation
	}
	var canvasID string
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := effectiveConsentInTx(ctx, tx, h.held.ConsentID)
		if err != nil {
			return err
		}
		if !consentHas(consent, "canvas_metadata") {
			return ErrNotFound
		}
		return tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", h.held.ConversationID).Scan(&canvasID)
	})
	if err != nil {
		return "", err
	}
	view, err := readCanvasView(ctx, h.scope, runReadAccess{h}, canvasID, args.Offset, args.Limit)
	if err != nil {
		return "", err
	}
	out, err := json.Marshal(view)
	return string(out), err
}

// readCanvasView pages a canvas for a caller. A text node's opening lines are
// shown only when the caller may read that revision.
func readCanvasView(ctx context.Context, scope store.AccountScope, access readAccess, canvasID string, offset, limit int) (canvasContext, error) {
	canvas, err := creativecanvas.GetCanvas(ctx, scope, canvasID)
	if err != nil {
		return canvasContext{}, err
	}
	view := canvasView(canvas, offset, limit)
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		for i := range view.Nodes {
			node := &view.Nodes[i]
			if _, internal := access.(runReadAccess); !internal {
				node.DocumentID = nil
			}
			if node.Text == "" || node.Revision == nil {
				continue
			}
			readable, err := access.readable(ctx, tx, *node.Revision, true)
			if err != nil {
				return err
			}
			if !readable {
				node.Text = ""
				continue
			}
			if _, err := creativecontent.RequireUsable(ctx, tx, *node.Revision, "display"); err != nil {
				return err
			}
			if !slices.Contains(view.ContentRevisionIDs, *node.Revision) {
				view.ContentRevisionIDs = append(view.ContentRevisionIDs, *node.Revision)
			}
		}
		return nil
	})
	return view, err
}

func (h *runtimeHandler) readAsset(ctx context.Context, raw string) (string, error) {
	var args readAssetArgs
	if err := strictArguments(raw, &args); err != nil {
		return "", err
	}
	result, err := h.service.readAsset(ctx, h.scope, runReadAccess{h}, args)
	if err != nil {
		return "", err
	}
	out, err := json.Marshal(result)
	return string(out), err
}

type readAssetArgs struct {
	RevisionID string `json:"content_revision_id"`
	BuiltinID  string `json:"builtin_id"`
	Offset     int    `json:"offset"`
	Limit      int    `json:"limit"`
}

// readAsset reads one account revision or built-in catalog entry.
func (s *Service) readAsset(ctx context.Context, scope store.AccountScope, access readAccess, a readAssetArgs) (map[string]any, error) {
	if a.BuiltinID != "" && a.RevisionID != "" {
		return nil, refuseTool("content_revision_id 与 builtin_id 只写一个")
	}
	var result map[string]any
	var err error
	if a.BuiltinID != "" {
		result, err = s.readBuiltinAsset(ctx, scope, access, a.BuiltinID)
	} else {
		result, err = s.readAssetResult(ctx, scope, access, a.RevisionID, a.Offset, a.Limit)
	}
	if err != nil {
		return nil, err
	}
	if result["pose"] != nil {
		// A partial set of bones would describe a different pose. Charge the
		// complete JSON result before either caller loads the thumbnail.
		raw, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		if len(raw) > s.limits.ToolResultBytes {
			return nil, refuseTool("完整姿态超出单次读取上限")
		}
	}
	return result, nil
}

// readAssetResult reads one revision for a caller: a text page, a model's
// facts, or an image locator the caller binds or fetches itself.
func (s *Service) readAssetResult(ctx context.Context, scope store.AccountScope, access readAccess, revisionID string, offset, limit int) (map[string]any, error) {
	if revisionID == "" || offset < 0 || limit < 1 || limit > 8192 {
		return nil, creativeops.ErrValidation
	}
	var result map[string]any
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		c, err := access.consent(ctx, tx)
		if err != nil {
			return err
		}
		// Checked against the database, never against what the model claims.
		readable, err := access.readable(ctx, tx, revisionID, true)
		if err != nil {
			return err
		}
		if !readable {
			return errReadRefused
		}
		ref, err := s.readReference(ctx, tx, revisionID, c, access.imageCapable())
		if err != nil {
			return err
		}
		result = map[string]any{"reference": referenceLabel(revisionID), "content_revision_id": revisionID}
		if ref.image != "" {
			result["image_revision_id"] = ref.image
		}
		// Structured facts come in one result, with an optional thumbnail.
		if ref.thumbnailOmitted != "" {
			result["thumbnail_omitted"] = ref.thumbnailOmitted
		}
		if ref.character != nil {
			return fitCharacterFacts(result, ref.character, s.limits.ToolResultBytes)
		}
		if ref.model != nil {
			return fitModelFacts(result, *ref.model, s.limits.ToolResultBytes)
		}
		if ref.material != nil {
			result["material"] = ref.material
			return nil
		}
		if ref.hdri != nil {
			result["hdri"] = ref.hdri
			result["sky"] = map[string]string{"kind": "hdri", "content_revision_id": revisionID}
			return nil
		}
		if ref.pose != nil {
			result["pose"] = ref.pose
			return nil
		}
		if ref.assembly != nil {
			return fitAssemblyFacts(result, *ref.assembly, s.limits.ToolResultBytes)
		}
		if ref.image != "" {
			return nil
		}
		message, err := referenceMessage(revisionID, ref)
		if err != nil {
			return err
		}
		if offset > len(message.Content) {
			return creativeops.ErrValidation
		}
		text := message.Content[offset:]
		if !validTextBoundary(message.Content, offset) {
			return creativeops.ErrValidation
		}
		text = utf8Prefix(text, limit)
		result["text"] = text
		result["offset"] = offset
		result["next_offset"] = offset + len(text)
		result["has_more"] = offset+len(text) < len(message.Content)
		return nil
	})
	return result, err
}

// fitModelFacts puts a model's facts into a read_asset result of at most
// limit bytes. Past it, parts and anchors go first, then the parameter
// definitions; omitted names them, so partial facts never pass as whole.
func fitModelFacts(result map[string]any, f creativecontent.ModelFacts, limit int) error {
	fits := func() (bool, error) {
		result["model"] = f
		raw, err := json.Marshal(result)
		return len(raw) <= limit, err
	}
	if ok, err := fits(); ok || err != nil {
		return err
	}
	f.Parts, f.Anchors, f.Omitted = nil, nil, []string{"parts", "anchors"}
	if ok, err := fits(); ok || err != nil {
		return err
	}
	f.ParamsSchema, f.Omitted = nil, append(f.Omitted, "params_schema")
	if ok, err := fits(); ok || err != nil {
		return err
	}
	return refuseTool("这个模型的信息超出单次读取上限")
}

// fitAssemblyFacts puts an assembly's facts into a read_asset result of at
// most limit bytes, trimming trailing object entries and recording omitted.
func fitAssemblyFacts(result map[string]any, f creativecontent.AssemblyFacts, limit int) error {
	fits := func(cand creativecontent.AssemblyFacts) (bool, error) {
		result["assembly"] = cand
		raw, err := json.Marshal(result)
		return len(raw) <= limit, err
	}
	if ok, err := fits(f); ok || err != nil {
		return err
	}
	total := len(f.Objects)
	lo, hi := 0, total
	best := -1
	for lo <= hi {
		mid := (lo + hi) / 2
		cand := f
		cand.Objects = f.Objects[:mid]
		cand.Omitted = total - mid
		ok, err := fits(cand)
		if err != nil {
			return err
		}
		if ok {
			best = mid
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	if best < 0 {
		return refuseTool("这个组合的信息超出单次读取上限")
	}
	f.Objects = f.Objects[:best]
	f.Omitted = total - best
	result["assembly"] = f
	return nil
}

func validTextBoundary(text string, offset int) bool {
	return offset == len(text) || text[offset]&0xc0 != 0x80
}

func (h *runtimeHandler) readHistory(ctx context.Context, raw string) (string, error) {
	var args struct {
		Before int64 `json:"before_ordinal"`
		Limit  int   `json:"limit"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return "", err
	}
	if args.Before < 0 || args.Limit < 1 || args.Limit > 20 {
		return "", creativeops.ErrValidation
	}
	// The trigger fences history even when another window later appends messages.
	var trigger int64
	var triggerID string
	if err := h.scope.QueryRow(ctx, "creative_agent_runs", "trigger_message_id", "id=$2", h.held.RunID).Scan(&triggerID); err != nil {
		return "", err
	}
	if err := h.scope.QueryRow(ctx, "creative_agent_messages", "ordinal", "id=$2", triggerID).Scan(&trigger); err != nil {
		return "", err
	}
	if args.Before == 0 || args.Before > trigger {
		args.Before = trigger
	}
	var consent Consent
	if err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		consent, err = readScopeInTx(ctx, tx)
		return err
	}); err != nil {
		return "", err
	}
	rows, err := h.scope.QueryPage(ctx, "creative_agent_messages", "ordinal,role,body", "conversation_id=$2 AND ordinal<$3 AND status='complete'", []store.OrderBy{{Column: "ordinal", Desc: true}}, args.Limit, 0, h.held.ConversationID, args.Before)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	items := []map[string]any{}
	var next int64
	containsLibrary := false
	libraryAllowed := libraryOpen(consent, true)
	for rows.Next() {
		var role string
		var body []byte
		var ordinal int64
		if err = rows.Scan(&ordinal, &role, &body); err != nil {
			return "", err
		}
		var b Body
		if err = json.Unmarshal(body, &b); err != nil {
			return "", err
		}
		// References are locators only. read_asset separately authorizes bytes.
		refs := []string{}
		var parts []string
		for _, block := range b.Blocks {
			switch block.Type {
			case "content_ref":
				refs = append(refs, block.RefID)
			case "text":
				if block.Text != "" {
					parts = append(parts, block.Text)
				}
			case "scene_ref", "image_ref":
				if line := historySceneLine(block, consentHas(consent, "canvas_metadata")); line != "" {
					parts = append(parts, line)
				}
			}
		}
		text := utf8Prefix(strings.Join(parts, "\n"), 1024)
		if skillHistoryTool(b.ToolName) {
			text = skillHistoryUnloaded
		}
		switch {
		case imageReadResult(b.ToolName):
			text = imageReadHistory
			refs = nil
		case contentReadTool(b.ToolName):
			text = "曾读取内容；正文请用 read_asset 重新读取"
		case role == "tool" && payloadContainsLibrary(b.ToolName, "", text):
			if !libraryAllowed {
				text = libraryWithheld
			} else {
				containsLibrary = true
			}
		}
		if role == "assistant" && libraryAllowed {
			for _, tc := range b.ToolCalls {
				if libraryProtectedTool(tc.Name) {
					containsLibrary = true
					break
				}
			}
		}
		items = append(items, map[string]any{"ordinal": fmt.Sprint(ordinal), "role": role, "text": text, "references": refs, "tool_call_id": b.ToolCallID})
		next = ordinal
	}
	if err = rows.Err(); err != nil {
		return "", err
	}
	out, err := json.Marshal(map[string]any{"messages": items, "next_before_ordinal": fmt.Sprint(next), "order": "newest_first", "contains_library": containsLibrary})
	return string(out), err
}

func marshalContext(v any) (string, error) { b, err := json.Marshal(v); return string(b), err }

// Compact old tool payloads and whole history turns, preserving call/result
// pairs and the current instruction. This is explicit lossy reduction, not an
// invented semantic summary; read_history/read_asset can recover source data.
func compactMessages(messages []*schema.Message, budget int) []*schema.Message {
	over := func(size int) bool { return size > budget || len(messages) > requestMessageCap }
	size := func() int {
		names := toolNameMap(messages)
		n := 0
		for _, m := range messages {
			n += len(m.Content) + len(m.ReasoningContent) + 16
			for _, c := range m.ToolCalls {
				n += len(c.Function.Arguments) + len(c.Function.Name)
			}
			if id := messageImageID(m); id != "" {
				n += 4096
				if m.Role == schema.Tool {
					n += 16 + len(referenceLabel(id)) + 64
				}
				continue
			}
			if !webImportImagesOmitted(m) {
				if ids := webImportImageIDs(m, messageToolName(m, names)); len(ids) > 0 {
					n += len(ids)*4096 + 16 + 128
				}
			}
		}
		return n
	}
	if !over(size()) {
		return messages
	}
	names := toolNameMap(messages)
	for _, m := range messages {
		group, _ := m.Extra["creative_history_group"].(string)
		if group == "" {
			continue
		}
		if messageImageID(m) != "" {
			omitImage(m)
			if !over(size()) {
				return messages
			}
			continue
		}
		if !webImportImagesOmitted(m) && len(webImportImageIDs(m, messageToolName(m, names))) > 0 {
			if m.Extra == nil {
				m.Extra = map[string]any{}
			}
			m.Extra[webImportOmittedKey] = true
			if !over(size()) {
				return messages
			}
		}
	}
	for _, m := range messages {
		if group, _ := m.Extra["creative_history_group"].(string); group != "" && m.Role == schema.Tool && len(m.Content) > 1024 {
			if messageToolName(m, names) == importWebImagesTool {
				if compact, ok := compactWebImportContent(m.Content); ok {
					m.Content = compact
				}
			} else {
				m.Content = utf8Prefix(m.Content, 768) + "\n[omitted: 旧工具结果正文已缩减；按来源重新读取]"
			}
		}
		if !over(size()) {
			return messages
		}
	}
	// Only messages from earlier turns carry this tag. Remove complete turns.
	for over(size()) {
		group := ""
		for _, m := range messages {
			if kind, _ := m.Extra[inputKindKey].(string); kind == inputSkillIndex {
				continue
			}
			if g, _ := m.Extra["creative_history_group"].(string); g != "" {
				group = g
				break
			}
		}
		if group == "" {
			break
		}
		kept := messages[:0]
		for _, m := range messages {
			g, _ := m.Extra["creative_history_group"].(string)
			if g != group {
				kept = append(kept, m)
			}
		}
		messages = kept
	}
	return messages
}

const historyRefKey = "creative_history_reference"

// A current image may be the same asset as an older input. Never evict an
// observation from framework state to make space for a particular dispatch.
// First shrink old reads and then, if text alone cannot fit, remove whole
// earlier groups. The creative brief and the latest user decision take priority.
func (h *runtimeHandler) trimHistory(ctx context.Context, messages []*schema.Message, size, room, textLimit int) ([]*schema.Message, error) {
	names := toolNameMap(messages)
	done, err := h.historicalReads(ctx, messages, names)
	if err != nil {
		return nil, err
	}
	protect := map[string]bool{}
	latest := ""
	for _, m := range messages {
		g, _ := m.Extra["creative_history_group"].(string)
		if g == "" {
			continue
		}
		if id, _ := m.Extra[historyRefKey].(string); id != "" && size > room && len(m.Content) > 1024 && messageImageID(m) == "" && characterAttachmentID(m) == "" {
			old := len(m.Content)
			m.Content = referenceLabel(id) + "（历史引用，请按需用 read_asset 读取原文。）"
			size -= old - len(m.Content)
		}
		if m.Extra[inputKindKey] == inputSkillIndex || m.Extra[inputKindKey] == inputCompaction || messageImageID(m) != "" || characterAttachmentID(m) != "" || len(webImportImageIDs(m, messageToolName(m, names))) > 0 {
			protect[g] = true
		} else if m.Role == schema.User {
			latest = g
		}
		if size > room && m.Role == schema.Tool && !protect[g] && done[m.ToolCallID] {
			old := len(m.Content)
			m.Content = utf8Prefix(m.Content, 512) + "\n[历史读取已缩短，细节可用 read_history 查摘录或重新读取来源]"
			size -= old - len(m.Content)
		}
	}
	protect[latest] = true
	if size > room {
		if err := h.foldReads(ctx, messages, size-room); err != nil {
			return nil, err
		}
		size, _ = h.draftSize(messages, false)
	}
	for size > textLimit || len(messages) > requestMessageCap {
		group := ""
		for _, m := range messages {
			if g, _ := m.Extra["creative_history_group"].(string); g != "" && !protect[g] {
				group = g
				break
			}
		}
		if group == "" {
			break
		}
		messages = slices.DeleteFunc(messages, func(m *schema.Message) bool { return m.Extra["creative_history_group"] == group })
		size, _ = h.draftSize(messages, false)
	}
	return messages, nil
}

// requestMessageCap keeps a request under the gateway's 400 messages with
// room for the turn's own answer.
const requestMessageCap = 380

func joinInstruction(skill string) string {
	return strings.TrimSpace(assistantInstruction + "\n\n" + skill)
}

func contextToolInfo(name string) *schema.ToolInfo {
	integer := func(desc string) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Integer, Required: true, Desc: desc}
	}
	params := map[string]*schema.ParameterInfo{}
	desc := ""
	switch name {
	case readAssetTool:
		desc = "读取当前画布、本次引用、本对话出现过的内容或资产库素材。内容修订 ID 取自 read_canvas、list_conversation_assets、search_assets 或 <<<...>>> 引用。图片作为真实模型附件返回；文字按 UTF-8 字节分页。模型返回尺寸（米）、挂载方式、面数、材质槽与资产带的材质、部件、挂点、参数定义与当前值，并附缩略图；不能附图时 thumbnail_omitted 说明原因；超出单次结果上限时依次省略部件与挂点、参数定义，omitted 列出省略项。不返回生成代码。材质返回完整槽位 slot（原样写进 edit_scene 的 material_slots 即可使用）和贴图图片的宽高 images，并附缩略图；模型资产带的材质用到贴图时同样给 images。贴图只给图片 ID 和宽高，不附原图。" +
			"角色卡返回完整 character 载荷与来源图片尺寸，按视角顺序附参考图；无法附上的图片列在 images_omitted。姿态返回完整 pose 载荷和骨骼覆盖摘要，可附缩略图。组合资产返回物件清单与尺寸，可附缩略图，经 edit_scene 的 place_assembly 放入场景。HDRI 返回输入空间及来源，assumed 为无标记时的默认解释，declared 优先于文件标记。内置贴图材质、模型、姿态和 HDRI 用 builtin_id（search_assets source:builtin 所得）读取，与 content_revision_id 二选一。内置材质返回 slot、品类、真实尺寸、参数缺省值 defaults 和来源；内置模型返回名称、品类、挂载方式、尺寸、面数、材质槽 slots、自带材质 materials 和来源；内置姿态包含名称、品类、描述和完整骨骼变换。所有内置项可附缩略图。"
		params["content_revision_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "内容修订 ID；与 builtin_id 二选一"}
		params["builtin_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "内置贴图材质、模型或姿态的 ID，如 wood_floor@1、body_female@1、natural_stand@1；与 content_revision_id 二选一"}
		params["offset"] = integer("文字起始字节，初次读取填 0")
		params["limit"] = integer("文字最多字节数，1 到 8192；图片也填写此参数")
	case readCanvasTool:
		desc = "按页读取本会话画布：每个节点的类型、标题、位置尺寸、内容修订 ID、文字节点正文开头、生成设置（提示词、模型、参数、draft_revision）、版本数和生成状态，以及相关连线（source 是 target 的参考）。场景导出的图另带 export_source：来自哪个分镜（marker_id、frame；按摄像机导出时 marker_id 为 null）、哪台摄像机、哪种导出方式、导出时的镜头 lens，以及与场景是否还一致（state）。图片和完整正文用 read_asset 读取。"
		params["offset"] = integer("分页起点，首次填 0")
		params["limit"] = integer("节点数量，1 到 50")
	case readHistoryTool:
		desc = "按最新到最早顺序读取本次提交之前的会话消息摘录、引用标识和工具身份；不展开历史媒体。"
		params["before_ordinal"] = integer("读取此序号之前的消息，首次填 0")
		params["limit"] = integer("消息数量，1 到 20")
	}
	return &schema.ToolInfo{Name: name, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(params)}
}

func (h *runtimeHandler) persistToolMessage(ctx context.Context, tx store.TxAccountScope, stepID, callID, name, result, original string) (Message, error) {
	var scope *Consent
	message := newMessage{Role: "tool", Status: "complete", RunID: h.held.RunID, SourceStepID: stepID, Body: Body{Blocks: []Block{{Type: "text", Text: result}}, ToolCallID: callID, ToolName: name}}
	for _, id := range toolContentRevisions(name, original) {
		if contentReadTool(name) {
			if scope == nil {
				c, err := readScopeInTx(ctx, tx)
				if err != nil {
					return Message{}, err
				}
				scope = &c
			}
			readable, err := readableInTx(ctx, tx, h.held.RunID, *scope, id)
			if err != nil {
				return Message{}, err
			}
			if !readable {
				return Message{}, errReadRefused
			}
			if _, err := creativecontent.RequireUsable(ctx, tx, id, "display"); err != nil {
				return Message{}, err
			}
		}
		message.ContentRefs = append(message.ContentRefs, ContentRef{RevisionID: id, Role: "result"})
		message.Body.Blocks = append(message.Body.Blocks, Block{Type: "content_ref", RefID: id})
	}

	// Provenance is retained even when the displayed text is shortened. Charge
	// every source ID and tool identity before choosing the text budget.
	available := h.service.limits.MessageBodyBytes - (bodyBytes(message.Body) - len(result))
	if len(result) > available {
		if name == importWebImagesTool {
			if compacted, ok := compactWebImportContent(result); ok && len(compacted) <= available {
				message.Body.Blocks[0].Text = compacted
				return h.service.appendMessageInTx(ctx, tx, h.held.ConversationID, message)
			}
		}
		const omitted = "\n[omitted: 完整结果保存在原运行步骤中]"
		if available < len(omitted) {
			return Message{}, ErrLimit
		}
		message.Body.Blocks[0].Text = utf8Prefix(result, available-len(omitted)) + omitted
	}
	return h.service.appendMessageInTx(ctx, tx, h.held.ConversationID, message)
}

// unreadableImage is a failure of this one image — gone, not allowed, not a
// picture we can decode — as opposed to the store being unavailable.
func unreadableImage(err error) bool {
	return errors.Is(err, creativecontent.ErrNotFound) || errors.Is(err, creativecontent.ErrUsageDenied) || errors.Is(err, creativemedia.ErrUnsupported) ||
		errors.Is(err, llmgateway.ErrValidation) || errors.Is(err, llmgateway.ErrCapability)
}

// Keep newer visual inputs within the bounded attachment window. Removing an
// image never removes its locator; the model can explicitly request it again.
func messageImageID(m *schema.Message) string {
	if id, _ := m.Extra[imageRefsKey].(string); id != "" {
		return id
	}
	if m.Role == schema.Tool {
		var result struct {
			ID      string `json:"image_revision_id"`
			Preview string `json:"preview_content_revision_id"`
		}
		if json.Unmarshal([]byte(m.Content), &result) == nil {
			if result.Preview != "" {
				return result.Preview
			}
			return result.ID
		}
	}
	return ""
}
func omitImage(m *schema.Message) {
	id := messageImageID(m)
	delete(m.Extra, imageRefsKey)
	if facts, ok := withoutThumbnail(m.Content, "context_limit"); ok {
		m.Content = facts
		return
	}
	m.Content = referenceLabel(id) + "（仅本轮因上下文容量限制未附加图片；这不表示此前读取失败。若已观察并记录过该图，沿用已有观察；只有尚未观察或需要新的视觉判断时才用 read_asset 重读，不要为核验历史加载状态重复读图。）"
}

// Reserve explicit current inputs before optional history/tool images. Both
// count pruning and byte binding use this order, newest first within each set.
// Indices preserve the conversation's original message order.
func imageMessageOrder(messages []*schema.Message) []int {
	names := toolNameMap(messages)
	var current, optional []int
	for i := len(messages) - 1; i >= 0; i-- {
		m := messages[i]
		tname := messageToolName(m, names)
		hasChar := characterAttachmentID(m) != "" && (m.Role != schema.Tool || tname == readAssetTool)
		hasWebImport := len(webImportImageIDs(m, tname)) > 0
		if messageImageID(m) == "" && !hasChar && !hasWebImport {
			continue
		}
		if group, _ := m.Extra["creative_history_group"].(string); group == "" && m.Role != schema.Tool {
			current = append(current, i)
		} else {
			optional = append(optional, i)
		}
	}
	return append(current, optional...)
}

func limitHistoryImages(messages []*schema.Message, limit int) {
	names := toolNameMap(messages)
	retainDocumentPreviews(messages, names)
	seen := map[string]bool{}
	for _, i := range imageMessageOrder(messages) {
		m := messages[i]
		if ids := webImportImageIDs(m, messageToolName(m, names)); len(ids) > 0 && !webImportImagesOmitted(m) {
			for _, id := range ids {
				if !seen[id] && len(seen) < limit {
					seen[id] = true
				}
			}
			continue
		}
		id := messageImageID(m)
		if id == "" || seen[id] {
			continue
		}
		if group, _ := m.Extra["creative_history_group"].(string); (group != "" || m.Role == schema.Tool) && len(seen) >= limit {
			omitImage(m)
			continue
		}
		seen[id] = true
	}
}
