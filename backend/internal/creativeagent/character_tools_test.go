package creativeagent

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestCharacterToolSchemaPure(t *testing.T) {
	infos := []*schema.ToolInfo{
		assetToolInfo(createCharacterTool),
		assetToolInfo(reviseCharacterTool),
	}
	defs, err := llmgateway.EinoToolDefinitions(infos)
	if err != nil {
		t.Fatalf("EinoToolDefinitions failed: %v", err)
	}
	if len(defs) != 2 {
		t.Fatalf("expected 2 definitions, got %d", len(defs))
	}
	// Run full llmgateway ChatRequest validation on both schemas to guarantee
	// strict compliance with the gateway's single-type JSON Schema subset.
	req := llmgateway.ChatRequest{
		ContractVersion: llmgateway.ContractVersion,
		ModelKey:        "test-model",
		Messages:        []llmgateway.Message{{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "hi"}}}},
		Tools:           defs,
		OutputLimit:     1024,
	}
	if err := req.Validate(); err != nil {
		t.Fatalf("llmgateway ChatRequest.Validate rejected character tool schemas: %v", err)
	}

	// Verify create_character schema has ip (object) and no clear_ip.
	var createSchema struct {
		Type       string                     `json:"type"`
		Properties map[string]json.RawMessage `json:"properties"`
	}
	if err := json.Unmarshal(defs[0].InputSchema, &createSchema); err != nil {
		t.Fatal(err)
	}
	if createSchema.Type != "object" {
		t.Fatalf("create_character schema root type=%q", createSchema.Type)
	}
	if _, hasClearIP := createSchema.Properties["clear_ip"]; hasClearIP {
		t.Fatalf("create_character schema must not expose clear_ip: %s", defs[0].InputSchema)
	}

	// Verify revise_character schema has clear_ip (boolean) and ip (object).
	var reviseSchema struct {
		Type       string `json:"type"`
		Properties map[string]struct {
			Type string `json:"type"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(defs[1].InputSchema, &reviseSchema); err != nil {
		t.Fatal(err)
	}
	if reviseSchema.Properties["clear_ip"].Type != "boolean" {
		t.Fatalf("revise_character clear_ip type=%q, want boolean (schema=%s)", reviseSchema.Properties["clear_ip"].Type, defs[1].InputSchema)
	}
	if reviseSchema.Properties["ip"].Type != "object" {
		t.Fatalf("revise_character ip type=%q, want object (schema=%s)", reviseSchema.Properties["ip"].Type, defs[1].InputSchema)
	}
}

func TestPrepareCharacterCreateValidationPure(t *testing.T) {
	valid := `{"name":"芙宁娜","appearance":"白发及肩","views":[{"content_revision_id":"ccrv_00000000-0000-4000-8000-000000000001","view":"turnaround"}],"ip":{"name":"Genshin"},"variant":"常服"}`
	plan, err := prepareCharacterCreate(valid)
	if err != nil {
		t.Fatalf("valid create_character rejected: %v", err)
	}
	if len(plan.Items) != 1 || len(plan.Items[0].Phases) != 1 || plan.Items[0].Phases[0].Name != createCharacterTool {
		t.Fatalf("unexpected plan: %+v", plan)
	}
	var payload creativelibrary.CreateCharacterInput
	if err := json.Unmarshal(plan.Items[0].Phases[0].Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Character.Sources == nil || len(payload.Character.Sources) != 0 {
		t.Fatalf("omitted sources must default to empty non-nil slice: %#v", payload.Character.Sources)
	}

	for _, tc := range []struct {
		name       string
		raw        string
		wantFields []string
	}{
		{name: "unknown_field", raw: `{"name":"芙宁娜","appearance":"白发","views":[],"extra":1}`, wantFields: []string{"extra"}},
		{name: "null_field", raw: `{"name":"芙宁娜","appearance":null,"views":[]}`, wantFields: []string{"appearance"}},
		{name: "description_too_long", raw: fmt.Sprintf(`{"name":"芙宁娜","appearance":"白发","views":[],"description":%q}`, strings.Repeat("字", creativelibrary.DescriptionLimit+1)), wantFields: []string{"description"}},
		{name: "views_wrong_type", raw: `{"name":"芙宁娜","appearance":"白发","views":"bad"}`, wantFields: []string{"views"}},
		{name: "views_elem_field_wrong_type", raw: `{"name":"芙宁娜","appearance":"白发","views":[{"content_revision_id":123,"view":"front"}]}`, wantFields: []string{"views[0].content_revision_id"}},
		{name: "views_nested_unknown_field", raw: `{"name":"芙宁娜","appearance":"白发","views":[{"content_revision_id":"ccrv_1","view":"front","extra":"x"}]}`, wantFields: []string{"views[0].extra"}},
		{name: "ip_nested_unknown_field", raw: `{"name":"芙宁娜","appearance":"白发","views":[],"ip":{"name":"原神","extra":true}}`, wantFields: []string{"ip.extra"}},
		{name: "ip_name_wrong_type", raw: `{"name":"芙宁娜","appearance":"白发","views":[],"ip":{"name":123}}`, wantFields: []string{"ip.name"}},
		{name: "not_object", raw: `[]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for attempt := 0; attempt < 2; attempt++ {
				_, err := prepareCharacterCreate(tc.raw)
				var refusal *structuredRefusal
				if !errors.As(err, &refusal) {
					t.Fatalf("attempt %d: expected structuredRefusal, got %v", attempt, err)
				}
				var body struct {
					Success bool     `json:"success"`
					Fields  []string `json:"fields"`
				}
				if err := json.Unmarshal([]byte(refusal.result), &body); err != nil || body.Success {
					t.Fatalf("attempt %d: bad refusal body: %s (%v)", attempt, refusal.result, err)
				}
				if len(tc.wantFields) > 0 && !slices.Equal(body.Fields, tc.wantFields) {
					t.Fatalf("attempt %d: fields=%v, want %v (body=%s)", attempt, body.Fields, tc.wantFields, refusal.result)
				}
			}
		})
	}
}

func TestPrepareCharacterReviseValidationPure(t *testing.T) {
	// Patch with appearance + clear_ip:true explicit IP clearing (pure Option A).
	raw := `{"asset_id":"ccas_1","expected_revision":"2","appearance":"深蓝礼帽内侧浅蓝","clear_ip":true,"work":"","sources":[]}`
	plan, err := prepareCharacterRevise(raw)
	if err != nil {
		t.Fatalf("valid patch rejected: %v", err)
	}
	var patch creativelibrary.CharacterPatchInput
	if err := json.Unmarshal(plan.Items[0].Phases[0].Payload, &patch); err != nil {
		t.Fatal(err)
	}
	if patch.ID != "ccas_1" || patch.ExpectedRevision != 2 || !patch.RetainUndoHold {
		t.Fatalf("patch header wrong: %+v", patch)
	}
	if !patch.ClearIP || patch.IP != nil {
		t.Fatalf("clear_ip:true must set ClearIP=true, IP=nil: %+v", patch)
	}
	if patch.Work == nil || *patch.Work != "" || patch.Sources == nil || len(*patch.Sources) != 0 {
		t.Fatalf("explicit empty clearings lost: %+v", patch)
	}
	if patch.Name != nil || patch.Views != nil || patch.Attribution != nil || patch.SourceURLs != nil {
		t.Fatalf("omitted fields must stay nil pointers: %+v", patch)
	}

	for _, tc := range []struct {
		name       string
		raw        string
		wantFields []string
	}{
		{name: "empty_patch", raw: `{"asset_id":"ccas_1","expected_revision":"1"}`, wantFields: []string{"patch"}},
		{name: "clear_ip_false_alone_not_patch", raw: `{"asset_id":"ccas_1","expected_revision":"1","clear_ip":false}`, wantFields: []string{"patch"}},
		{name: "clear_ip_and_ip_mutually_exclusive", raw: `{"asset_id":"ccas_1","expected_revision":"1","clear_ip":true,"ip":{"name":"原神"}}`, wantFields: []string{"clear_ip", "ip"}},
		{name: "ip_null_rejected", raw: `{"asset_id":"ccas_1","expected_revision":"1","ip":null}`, wantFields: []string{"ip"}},
		{name: "clear_ip_null_rejected", raw: `{"asset_id":"ccas_1","expected_revision":"1","clear_ip":null}`, wantFields: []string{"clear_ip"}},
		{name: "unknown_internal_field", raw: `{"asset_id":"ccas_1","expected_revision":"1","retain_undo_hold":false,"name":"a"}`, wantFields: []string{"retain_undo_hold"}},
		{name: "null_non_ip", raw: `{"asset_id":"ccas_1","expected_revision":"1","attribution":null}`, wantFields: []string{"attribution"}},
		{name: "bad_revision", raw: `{"asset_id":"ccas_1","expected_revision":"0","name":"a"}`, wantFields: []string{"expected_revision"}},
		{name: "missing_asset_id", raw: `{"expected_revision":"1","name":"a"}`, wantFields: []string{"asset_id"}},
		{name: "views_wrong_type", raw: `{"asset_id":"ccas_1","expected_revision":"1","views":"bad"}`, wantFields: []string{"views"}},
		{name: "views_nested_unknown", raw: `{"asset_id":"ccas_1","expected_revision":"1","views":[{"content_revision_id":"ccrv_1","view":"front","unknown":1}]}`, wantFields: []string{"views[0].unknown"}},
		{name: "ip_nested_unknown", raw: `{"asset_id":"ccas_1","expected_revision":"1","ip":{"name":"原神","extra":1}}`, wantFields: []string{"ip.extra"}},
		{name: "clear_ip_wrong_type", raw: `{"asset_id":"ccas_1","expected_revision":"1","clear_ip":"yes"}`, wantFields: []string{"clear_ip"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for attempt := 0; attempt < 2; attempt++ {
				_, err := prepareCharacterRevise(tc.raw)
				var refusal *structuredRefusal
				if !errors.As(err, &refusal) {
					t.Fatalf("attempt %d: expected structuredRefusal, got %v", attempt, err)
				}
				var body struct {
					Fields []string `json:"fields"`
				}
				if err := json.Unmarshal([]byte(refusal.result), &body); err != nil {
					t.Fatal(err)
				}
				if !slices.Equal(body.Fields, tc.wantFields) {
					t.Fatalf("attempt %d: fields=%v, want %v (body=%s)", attempt, body.Fields, tc.wantFields, refusal.result)
				}
			}
		})
	}
}

func TestClassifyLibraryFailureAndProjectCharacterToolResultPure(t *testing.T) {
	// CharacterImageError does NOT wrap ErrValidation; it must still classify cleanly.
	imgErr := &creativecontent.CharacterImageError{RevisionIDs: []string{"ccrv_bad_1"}}
	if errors.Is(imgErr, creativeops.ErrValidation) {
		t.Fatal("precondition: CharacterImageError does not wrap ErrValidation")
	}
	imgOutcome := classifyLibraryFailure(imgErr)
	if imgOutcome.Status != "refused" || imgOutcome.FailureCode != "image_unavailable" || !slices.Equal(imgOutcome.RevisionIDs, []string{"ccrv_bad_1"}) {
		t.Fatalf("image error misclassified: %+v", imgOutcome)
	}

	fieldOutcome := classifyLibraryFailure(&creativecontent.CharacterFieldError{Fields: []string{"views", "work"}})
	if fieldOutcome.Status != "refused" || fieldOutcome.FailureCode != "invalid_fields" || !slices.Equal(fieldOutcome.Fields, []string{"views", "work"}) {
		t.Fatalf("field error misclassified: %+v", fieldOutcome)
	}

	notCharOutcome := classifyLibraryFailure(creativelibrary.ErrNotCharacter)
	if notCharOutcome.Status != "not_found" || notCharOutcome.FailureCode != "not_character" || !strings.Contains(notCharOutcome.Message, "不存在或不是角色卡") {
		t.Fatalf("ErrNotCharacter misclassified: %+v", notCharOutcome)
	}

	closedOutcome := classifyLibraryFailure(libraryClosedGuardError{})
	if closedOutcome.Status != "refused" || closedOutcome.FailureCode != "library_closed" {
		t.Fatalf("libraryClosedGuardError misclassified: %+v", closedOutcome)
	}

	// Verify flat outbound projection for create_character and revise_character.
	receiptJSON, err := json.Marshal(creativelibrary.CharacterAssetResult{
		AssetResult: creativelibrary.AssetResult{
			ID:                "ccas_card",
			Title:             "芙宁娜 · 常服",
			Revision:          2,
			ContentRevisionID: "ccrv_v2",
			LibraryRevision:   1,
		},
		Reused: false,
		Character: &creativelibrary.CharacterReceiptBrief{
			Name:      "芙宁娜",
			Variant:   "常服",
			IP:        &creativecontent.CharacterIP{Name: "原神", Key: "genshin-impact"},
			ViewCount: 1,
			Views:     []creativelibrary.CharacterReceiptView{{ContentRevisionID: "ccrv_img", View: "turnaround"}},
		},
		PreviousContentRevisionID: "ccrv_v1",
		UndoExpiresAt:             "2026-12-26T12:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}

	reviseOut, err := projectCharacterToolResult(libraryCall{
		Tool:     reviseCharacterTool,
		State:    "complete",
		Progress: [][]libraryPhaseState{{{Status: "applied", Result: receiptJSON}}},
	})
	if err != nil {
		t.Fatalf("project revise applied: %v", err)
	}
	var revMap map[string]any
	if err := json.Unmarshal([]byte(reviseOut), &revMap); err != nil {
		t.Fatal(err)
	}
	if revMap["asset_id"] != "ccas_card" || revMap["revision"] != "2" || revMap["previous_content_revision_id"] != "ccrv_v1" || revMap["undo_expires_at"] != "2026-12-26T12:00:00Z" || revMap["reused"] != false {
		t.Fatalf("revise projection wrong: %s", reviseOut)
	}
	if _, hasItems := revMap["items"]; hasItems {
		t.Fatalf("character projection leaked batch items: %s", reviseOut)
	}

	createOut, err := projectCharacterToolResult(libraryCall{
		Tool:     createCharacterTool,
		State:    "complete",
		Progress: [][]libraryPhaseState{{{Status: "applied", Result: receiptJSON}}},
	})
	if err != nil {
		t.Fatalf("project create applied: %v", err)
	}
	if strings.Contains(createOut, "previous_content_revision_id") || strings.Contains(createOut, "reused") {
		t.Fatalf("create projection should omit revise-only fields: %s", createOut)
	}

	// Verify typed failure projection returns structuredRefusal with preserved fields/IDs.
	_, err = projectCharacterToolResult(libraryCall{
		Tool:  createCharacterTool,
		State: "complete",
		Progress: [][]libraryPhaseState{{{
			Status:      "refused",
			FailureCode: "image_unavailable",
			RevisionIDs: []string{"ccrv_bad_1"},
		}}},
	})
	var refusal *structuredRefusal
	if !errors.As(err, &refusal) || !strings.Contains(refusal.result, "ccrv_bad_1") || !strings.Contains(refusal.result, "角色卡中有图片不可用") {
		t.Fatalf("projected image refusal wrong: %v", err)
	}

	// Settled not_run must also refuse, never pretend to be a card.
	_, err = projectCharacterToolResult(libraryCall{
		Tool:     createCharacterTool,
		State:    "complete",
		Progress: [][]libraryPhaseState{{{Status: "not_run"}}},
	})
	if !errors.As(err, &refusal) {
		t.Fatalf("not_run must refuse, got %v", err)
	}
}

func TestCharacterToolsCreateRevisePatchReplayErrorsAndGuard(t *testing.T) {
	f, h, textAsset := organizeFixture(t)
	ctx := t.Context()

	frontImg := f.unlistedImage()
	sideImg := f.unlistedImage()
	srcImg := f.unlistedImage()
	otherAccountImg := f.mediaRevision(f.bob, "image", "image/png")

	longAttribution := "超长画师署名说明：" + strings.Repeat("原出处", 500)
	longURLs := []string{
		"https://wiki.example.com/furina/" + strings.Repeat("a", 300),
		"https://official.example.com/furina/" + strings.Repeat("b", 300),
	}
	createRaw, err := json.Marshal(map[string]any{
		"name":       "芙宁娜",
		"appearance": "白发及肩，异色瞳，深蓝礼帽。",
		"views": []map[string]any{
			{"content_revision_id": frontImg, "view": "turnaround"},
			{"content_revision_id": sideImg, "view": "side"},
		},
		"sources":     []map[string]any{{"content_revision_id": srcImg}},
		"aliases":     []string{"Furina"},
		"variant":     "常服",
		"origin":      "derivative",
		"ip":          map[string]any{"name": "Genshin"},
		"attribution": longAttribution,
		"source_urls": longURLs,
	})
	if err != nil {
		t.Fatal(err)
	}

	out1, err := h.runLibraryWrite(withToolStep(ctx, "char-create-step"), createCharacterTool, string(createRaw))
	if err != nil {
		t.Fatalf("create_character failed: %v", err)
	}
	var created createCharacterToolResult
	if err := json.Unmarshal([]byte(out1), &created); err != nil {
		t.Fatalf("decode create result %s: %v", out1, err)
	}
	if created.AssetID == "" || created.Revision != 1 || created.ContentRevisionID == "" || created.Title != "芙宁娜 · 常服" {
		t.Fatalf("unexpected create result: %+v", created)
	}
	if created.Character == nil || created.Character.IP == nil || created.Character.IP.Key != "genshin-impact" || created.Character.IP.Name != "原神" || created.Character.ViewCount != 2 {
		t.Fatalf("IP normalization or brief wrong: %+v", created.Character)
	}

	// Idempotent replay of the exact same step returns identical flat card without creating a second asset.
	out2, err := h.runLibraryWrite(withToolStep(ctx, "char-create-step"), createCharacterTool, string(createRaw))
	if err != nil {
		t.Fatalf("create_character replay failed: %v", err)
	}
	if out2 != out1 {
		t.Fatalf("replay diverged:\nfirst=%s\nsecond=%s", out1, out2)
	}
	if n := f.count("creative_assets", "account_id='agent-a' AND kind='character'"); n != 1 {
		t.Fatalf("replay created duplicate character cards: %d", n)
	}

	// Confirm read_asset would drop source_urls under tight budget, yet patch revise preserves them verbatim.
	var storedRev creativecontent.Revision
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		storedRev, err = creativecontent.RequireUsable(ctx, tx, created.ContentRevisionID, "display")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	fitResult := map[string]any{"content_revision_id": created.ContentRevisionID}
	if err := fitCharacterFacts(fitResult, &characterReference{card: storedRev.Payload.Character}, 2500); err != nil {
		t.Fatal(err)
	}
	if omitted, _ := fitResult["character_omitted"].([]string); !slices.Contains(omitted, "source_urls") {
		t.Fatalf("expected tight read_asset budget to omit source_urls: %+v", fitResult)
	}

	// Patch ONLY appearance; source_urls, sources, and attribution must be preserved verbatim.
	reviseRaw := fmt.Sprintf(`{"asset_id":%q,"expected_revision":"1","appearance":"白发及肩，异色瞳，深蓝礼帽（帽檐内侧浅蓝）。"}`, created.AssetID)
	revOut, err := h.runLibraryWrite(withToolStep(ctx, "char-revise-step"), reviseCharacterTool, reviseRaw)
	if err != nil {
		t.Fatalf("revise_character failed: %v", err)
	}
	var revised reviseCharacterToolResult
	if err := json.Unmarshal([]byte(revOut), &revised); err != nil {
		t.Fatalf("decode revise result %s: %v", revOut, err)
	}
	if revised.Revision != 2 || revised.PreviousContentRevisionID != created.ContentRevisionID || revised.Reused || revised.UndoExpiresAt == "" {
		t.Fatalf("unexpected revise result: %+v", revised)
	}
	assetAfter, err := creativelibrary.GetAsset(ctx, f.alice, created.AssetID)
	if err != nil {
		t.Fatal(err)
	}
	if assetAfter.Content == nil || assetAfter.Content.Payload.Character == nil {
		t.Fatalf("missing character payload: %+v", assetAfter)
	}
	cardAfter := assetAfter.Content.Payload.Character
	if cardAfter.Attribution != longAttribution || !slices.Equal(cardAfter.SourceURLs, longURLs) || len(cardAfter.Sources) != 1 || cardAfter.Sources[0].ContentRevisionID != srcImg {
		t.Fatalf("patch revise silently dropped omitted fields: %+v", cardAfter)
	}

	// Same-content patch returns reused=true and omits undo_expires_at.
	sameRaw := fmt.Sprintf(`{"asset_id":%q,"expected_revision":"2","appearance":"白发及肩，异色瞳，深蓝礼帽（帽檐内侧浅蓝）。"}`, created.AssetID)
	sameOut, err := h.runLibraryWrite(withToolStep(ctx, "char-revise-same"), reviseCharacterTool, sameRaw)
	if err != nil {
		t.Fatalf("reused revise failed: %v", err)
	}
	var reused reviseCharacterToolResult
	if err := json.Unmarshal([]byte(sameOut), &reused); err != nil {
		t.Fatal(err)
	}
	if !reused.Reused || reused.Revision != 2 || reused.UndoExpiresAt != "" {
		t.Fatalf("expected reused=true without undo_expires_at: %+v", reused)
	}

	// Conflict on stale expected_revision -> structuredRefusal, never overwrites.
	staleRaw := fmt.Sprintf(`{"asset_id":%q,"expected_revision":"1","name":"被覆盖"}`, created.AssetID)
	_, err = h.runLibraryWrite(withToolStep(ctx, "char-revise-conflict"), reviseCharacterTool, staleRaw)
	var refusal *structuredRefusal
	if !errors.As(err, &refusal) || !strings.Contains(refusal.result, "角色卡已更新") {
		t.Fatalf("expected conflict structuredRefusal, got %v", err)
	}

	// Non-character asset -> mapped to 不存在或不是角色卡.
	nonCharRaw := fmt.Sprintf(`{"asset_id":%q,"expected_revision":"1","name":"错类型"}`, textAsset.ID)
	_, err = h.runLibraryWrite(withToolStep(ctx, "char-revise-nonchar"), reviseCharacterTool, nonCharRaw)
	if !errors.As(err, &refusal) || !strings.Contains(refusal.result, "不存在或不是角色卡") {
		t.Fatalf("expected non-character refusal, got %v", err)
	}

	// Cross-account / unavailable image -> typed CharacterImageError with content_revision_ids and zero leaked rows.
	badImgRaw := fmt.Sprintf(`{"name":"越界","appearance":"测试","views":[{"content_revision_id":%q,"view":"front"}]}`, otherAccountImg)
	_, err = h.runLibraryWrite(withToolStep(ctx, "char-create-badimg"), createCharacterTool, badImgRaw)
	if !errors.As(err, &refusal) || !strings.Contains(refusal.result, otherAccountImg) {
		t.Fatalf("expected CharacterImageError refusal with revision id, got %v", err)
	}
	// Replay of the failed step must return the exact same typed refusal.
	_, err2 := h.runLibraryWrite(withToolStep(ctx, "char-create-badimg"), createCharacterTool, badImgRaw)
	var refusal2 *structuredRefusal
	if !errors.As(err2, &refusal2) || refusal2.result != refusal.result {
		t.Fatalf("failed replay diverged: %v vs %v", err2, err)
	}
	if n := f.count("creative_assets", "account_id='agent-a' AND kind='character'"); n != 1 {
		t.Fatalf("refused create left residual asset: %d", n)
	}

	// Trashed character -> refusal telling creator to restore first.
	if _, err := creativelibrary.Trash(ctx, f.alice, command(t, creativelibrary.AssetVersion{ID: created.AssetID, Revision: 2})); err != nil {
		t.Fatal(err)
	}
	trashedRaw := fmt.Sprintf(`{"asset_id":%q,"expected_revision":"3","name":"回收站中"}`, created.AssetID)
	_, err = h.runLibraryWrite(withToolStep(ctx, "char-revise-trashed"), reviseCharacterTool, trashedRaw)
	if !errors.As(err, &refusal) || !strings.Contains(refusal.result, "回收站") {
		t.Fatalf("expected trashed refusal, got %v", err)
	}

	// Mid-flight libraryGuard check: freeze create_character while library is ON,
	// then turn library OFF before write tx commits -> guard must refuse and commit nothing.
	guardRaw := fmt.Sprintf(`{"name":"关库拦下","appearance":"银发","views":[{"content_revision_id":%q,"view":"front"}]}`, frontImg)
	c, err := h.startLibraryCall(withToolStep(ctx, "char-guard-closed"), createCharacterTool, guardRaw)
	if err != nil {
		t.Fatal(err)
	}
	c, err = h.freezeLibraryCommand(ctx, c, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.agree(f.alice, false)
	if _, _, err := h.runLibraryPhase(ctx, c, 0, 0); !errors.Is(err, ErrLibraryClosed) {
		t.Fatalf("libraryGuard did not block write after library search closed: %v", err)
	}
	if n := f.count("creative_assets", "account_id='agent-a' AND title='关库拦下'"); n != 0 {
		t.Fatalf("closed library guard still wrote character card")
	}

	// Unknown call returns non-card settling payload (success:false, effect:unknown).
	f.agree(f.alice, true)
	unknownOut, err := h.unknownLibraryCall(ctx, c, errors.New("simulated disconnect"))
	if err != nil || !strings.Contains(unknownOut, `"effect":"unknown"`) || strings.Contains(unknownOut, `"character":`) {
		t.Fatalf("unknown output wrong: %s %v", unknownOut, err)
	}

	// External MCP Call negative assertion for all 4 new tools (with valid principal).
	ext := f.external(false)
	for _, forbidden := range []string{createCharacterTool, reviseCharacterTool, searchImagesTool, importWebImagesTool} {
		if _, err := ext.Call(ctx, f.principal("alice"), forbidden, json.RawMessage(`{}`)); externalCode(err) != "not_found" {
			t.Errorf("external MCP Call(%s) = %s, want not_found", forbidden, externalCode(err))
		}
	}
}
