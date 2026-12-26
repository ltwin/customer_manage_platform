package creativelibrary_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func seedImageRevision(t *testing.T, db *sql.DB, scope store.AccountScope, blobID, digestHex string) (creativecontent.Revision, creativelibrary.AssetResult) {
	t.Helper()
	ctx := t.Context()
	if _, err := db.Exec(`
INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,state,verified_at)
VALUES($1,$2,'local',$3,'v1','sha256-'||repeat($4,64),50,'image/png','ready',clock_timestamp())`,
		blobID, scope.AccountID(), "character/"+blobID, digestHex); err != nil {
		t.Fatal(err)
	}
	var image creativecontent.Revision
	var asset creativelibrary.AssetResult
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
			return err
		}
		var err error
		image, err = creativecontent.WriteMediaAndRetain(ctx, tx, creativecontent.Draft{Kind: "image"},
			[]creativecontent.ObjectBinding{{Role: "original", BlobID: blobID}}, func(r creativecontent.Revision) error {
				asset, err = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "立绘-" + blobID})
				return err
			})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return image, asset
}

func purgeLibraryAsset(t *testing.T, scope store.AccountScope, id string, rev creativeops.Revision) {
	t.Helper()
	ctx := t.Context()
	r, err := creativelibrary.Trash(ctx, scope, cmd(t, creativelibrary.AssetVersion{ID: id, Revision: rev}))
	trashed := decode[creativelibrary.LibraryResult](t, r, err)
	if _, err := creativelibrary.Purge(ctx, scope, cmd(t, creativelibrary.AssetVersion{ID: id, Revision: trashed.Revision})); err != nil {
		t.Fatal(err)
	}
}

func newTestMediaService(t *testing.T) *creativemedia.Service {
	t.Helper()
	cfg := creativemedia.DefaultConfig()
	key := bytes.Repeat([]byte{7}, 32)
	signer, err := creativemedia.NewPartSigner(key, "http://127.0.0.1/part")
	if err != nil {
		t.Fatal(err)
	}
	local, err := versionedfs.NewLocal(filepath.Join(t.TempDir(), "media"), signer)
	if err != nil {
		t.Fatal(err)
	}
	svc, err := creativemedia.NewService(cfg, local, creativemedia.NewVerifier(cfg), key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	return svc
}

func TestCharacterCreateSearchAndSave(t *testing.T) {
	db, a, b := setup(t)
	ctx := t.Context()
	image, _ := seedImageRevision(t, db, a, "card-test-png", "1")
	card := creativecontent.CharacterPayload{
		Name: "阿尔托莉雅", Variant: "第三灵基", Appearance: "银甲",
		IP: &creativecontent.CharacterIP{Name: "ＦＡＴＥ"}, Work: "FGO",
		Aliases: []string{"Saber"}, Views: []creativecontent.CharacterView{{ContentRevisionID: image.ID, View: "front"}},
		Sources: []creativecontent.CharacterSource{},
	}
	create := cmd(t, creativelibrary.CreateCharacterInput{Character: card})
	receipt, err := creativelibrary.CreateCharacter(ctx, a, create)
	initial := decode[creativelibrary.CharacterAssetResult](t, receipt, err)
	if receipt.Outcome.HTTPStatus != 201 || initial.Title != "阿尔托莉雅 · 第三灵基" || initial.Revision != 1 {
		t.Fatalf("initial asset: %+v", initial)
	}
	if initial.Character == nil || initial.Character.Name != "阿尔托莉雅" || initial.Character.Variant != "第三灵基" ||
		initial.Character.IP == nil || initial.Character.IP.Key != "fate" || initial.Character.IP.Name != "Fate" ||
		initial.Character.Work != "Fate/Grand Order" || initial.Character.ViewCount != 1 ||
		len(initial.Character.Views) != 1 || initial.Character.Views[0].ContentRevisionID != image.ID || initial.Character.Views[0].View != "front" ||
		initial.PreviousContentRevisionID != "" || initial.UndoExpiresAt != "" {
		t.Fatalf("initial receipt brief mismatch: %+v", initial)
	}
	replay, err := creativelibrary.CreateCharacter(ctx, a, create)
	if err != nil || !sameJSON(t, replay.Outcome.Response, receipt.Outcome.Response) {
		t.Fatalf("idempotent replay: %v", err)
	}
	for _, query := range []creativelibrary.Search{
		{CharacterIP: "命运系列", CharacterWork: "FGO"},
		{CharacterWork: "Fate/Grand Order"},
		{Q: "saber", Kind: "character"},
		// Catalog aliases match at query time, not from the stored text.
		{Q: "FGO", Kind: "character"},
		{Q: "命运系列"},
	} {
		page := search(t, a, query)
		if len(page.Items) != 1 || page.Items[0].ID != initial.ID ||
			page.Items[0].Character == nil || page.Items[0].Character.Work != "Fate/Grand Order" ||
			!slices.Equal(page.Items[0].Character.Aliases, []string{"Saber"}) {
			t.Fatalf("query %+v did not find the card with aliases: %+v", query, page)
		}
	}
	initialAsset := current(t, a, initial.ID)
	if initialAsset.Character == nil || !slices.Equal(initialAsset.Character.Aliases, []string{"Saber"}) {
		t.Fatalf("GetAsset character brief missing aliases: %+v", initialAsset.Character)
	}
	hints, err := creativelibrary.SuggestCharacterIPs(ctx, a, "fate", 5)
	if err != nil || len(hints.Items) != 1 || hints.Items[0].CharacterCount != 1 {
		t.Fatalf("IP suggestions: %+v, %v", hints, err)
	}
	foreign, err := creativelibrary.SuggestCharacterIPs(ctx, b, "fate", 5)
	if err != nil || len(foreign.Items) != 1 || foreign.Items[0].CharacterCount != 0 {
		t.Fatalf("other account IP suggestions: %+v, %v", foreign, err)
	}

	customCard := card
	customCard.IP = &creativecontent.CharacterIP{Name: "星环档案"}
	customCard.Work = "第一卷"
	customReceipt, err := creativelibrary.CreateCharacter(ctx, a, cmd(t, creativelibrary.CreateCharacterInput{Character: customCard}))
	custom := decode[creativelibrary.AssetResult](t, customReceipt, err)
	customIPs, err := creativelibrary.SuggestCharacterIPs(ctx, a, "星环", 5)
	if err != nil || len(customIPs.Items) != 1 || customIPs.Items[0].Builtin || customIPs.Items[0].CharacterCount != 1 {
		t.Fatalf("custom IP suggestions: %+v, %v", customIPs, err)
	}
	// Simulate a card filed under a custom spelling before the catalog added it.
	if _, err := db.Exec(`UPDATE creative_asset_search SET character_ip_name='genshin' WHERE asset_id=$1`, custom.ID); err != nil {
		t.Fatal(err)
	}
	page := search(t, a, creativelibrary.Search{CharacterIP: "genshin-impact"})
	if len(page.Items) != 1 || page.Items[0].ID != custom.ID {
		t.Fatalf("catalog expansion hid old custom IP: %+v", page)
	}

	input := creativelibrary.SaveCharacterRevisionInput{ID: initial.ID, ExpectedRevision: 1, Character: card}
	receipt, err = creativelibrary.SaveCharacterRevision(ctx, a, cmd(t, input))
	unchanged := decode[creativelibrary.CharacterAssetResult](t, receipt, err)
	if !unchanged.Reused || unchanged.ContentRevisionID != initial.ContentRevisionID ||
		unchanged.PreviousContentRevisionID != initial.ContentRevisionID ||
		unchanged.LibraryRevision != custom.LibraryRevision || unchanged.UndoExpiresAt != "" ||
		unchanged.Character == nil || len(unchanged.Character.Views) != 1 {
		t.Fatalf("no-op produced a write: %+v", unchanged)
	}
	input.Character.Appearance = "银甲和蓝色斗篷"
	commands := []creativeops.Command{cmd(t, input), cmd(t, input)}
	var wg sync.WaitGroup
	results := make([]error, len(commands))
	receipts := make([]creativeops.Receipt, len(commands))
	for i, c := range commands {
		wg.Go(func() {
			receipts[i], results[i] = creativelibrary.SaveCharacterRevision(ctx, a, c)
		})
	}
	wg.Wait()
	if results[0] == nil {
		results[0], results[1] = results[1], results[0]
		receipts[0], receipts[1] = receipts[1], receipts[0]
	}
	if !errors.Is(results[0], creativelibrary.ErrVersionConflict) || results[1] != nil {
		t.Fatalf("concurrent saves: %v", results)
	}
	saved := decode[creativelibrary.CharacterAssetResult](t, receipts[1], nil)
	if saved.PreviousContentRevisionID != initial.ContentRevisionID || saved.UndoExpiresAt != "" || saved.Reused {
		t.Fatalf("manual save receipt unexpected: %+v", saved)
	}
	var undoHolds int
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE reason='undo'`).Scan(&undoHolds); err != nil || undoHolds != 0 {
		t.Fatalf("manual save wrote undo hold: count=%d err=%v", undoHolds, err)
	}
	latest := current(t, a, initial.ID)
	if latest.Revision != 2 || latest.ContentRevisionID == initial.ContentRevisionID ||
		latest.Content == nil || latest.Content.Sequence != 2 {
		t.Fatalf("wrong current version: %+v", latest)
	}
	_, err = creativelibrary.Trash(ctx, a, cmd(t, creativelibrary.AssetVersion{ID: initial.ID, Revision: 2}))
	if err != nil {
		t.Fatal(err)
	}
	input.ExpectedRevision = 3
	if _, err := creativelibrary.SaveCharacterRevision(ctx, a, cmd(t, input)); !errors.Is(err, creativelibrary.ErrTrashed) {
		t.Fatalf("trashed card write: %v", err)
	}
}

func TestPatchCharacterRevisionSemanticsAndValidation(t *testing.T) {
	db, a, b := setup(t)
	ctx := t.Context()
	img1, _ := seedImageRevision(t, db, a, "patch-img-1", "1")
	img2, _ := seedImageRevision(t, db, a, "patch-img-2", "2")
	imgB, _ := seedImageRevision(t, db, b, "patch-img-b", "3")
	nonChar := createAsset(t, a, "普通文字", nil)

	longAttribution := "官方立绘与设定集参考：" + strings.Repeat("画师署名与授权备注", 40)
	longURLs := []string{
		"https://example.com/characters/furina/official-sheet",
		"https://wiki.example.com/furina/gallery",
	}
	initialCard := creativecontent.CharacterPayload{
		Name:        "芙宁娜",
		Variant:     "常服",
		Origin:      "derivative",
		IP:          &creativecontent.CharacterIP{Name: "Fate"},
		Work:        "FGO",
		Appearance:  "白发蓝眼，蓝白礼服",
		Aliases:     []string{"Furina", "水神"},
		Views:       []creativecontent.CharacterView{{ContentRevisionID: img1.ID, View: "front", Note: "主视图"}},
		Sources:     []creativecontent.CharacterSource{{ContentRevisionID: img2.ID}},
		Attribution: longAttribution,
		SourceURLs:  longURLs,
	}
	createReceipt, err := creativelibrary.CreateCharacter(ctx, a, cmd(t, creativelibrary.CreateCharacterInput{Character: initialCard}))
	created := decode[creativelibrary.CharacterAssetResult](t, createReceipt, err)

	// 1. Patch only appearance: untouched fields (incl. long attribution, source_urls, sources, ip, work) preserved verbatim.
	patchCmd := cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: created.Revision,
		Appearance:       ptr("白发蓝眼，深蓝礼帽带白羽饰，蓝白礼服"),
		RetainUndoHold:   true,
	})
	patchReceipt, err := creativelibrary.PatchCharacterRevision(ctx, a, patchCmd)
	patched := decode[creativelibrary.CharacterAssetResult](t, patchReceipt, err)
	if patched.Reused || patched.Revision != 2 || patched.PreviousContentRevisionID != created.ContentRevisionID {
		t.Fatalf("unexpected patch result: %+v", patched)
	}
	if patched.UndoExpiresAt == "" {
		t.Fatal("expected undo_expires_at when RetainUndoHold is true")
	}
	expiresAt, err := time.Parse(time.RFC3339, patched.UndoExpiresAt)
	if err != nil {
		t.Fatalf("undo_expires_at not RFC3339 (%q): %v", patched.UndoExpiresAt, err)
	}
	if delta := time.Until(expiresAt); delta < 29*24*time.Hour || delta > 31*24*time.Hour {
		t.Fatalf("undo_expires_at delta out of 30d window: %v", delta)
	}
	if patched.Character == nil || patched.Character.Name != "芙宁娜" || patched.Character.Variant != "常服" ||
		patched.Character.IP == nil || patched.Character.IP.Key != "fate" || patched.Character.Work != "Fate/Grand Order" ||
		patched.Character.ViewCount != 1 || len(patched.Character.Views) != 1 || patched.Character.Views[0].View != "front" {
		t.Fatalf("patch receipt character brief mismatch: %+v", patched.Character)
	}
	// Idempotent replay returns identical receipt JSON and keeps one hold row.
	replayReceipt, err := creativelibrary.PatchCharacterRevision(ctx, a, patchCmd)
	if err != nil || !sameJSON(t, replayReceipt.Outcome.Response, patchReceipt.Outcome.Response) {
		t.Fatalf("idempotent patch replay mismatch: %v", err)
	}
	var holdID string
	var holdCount int
	if err := db.QueryRow(`SELECT count(*), min(id) FROM creative_revision_holds WHERE account_id='library-a' AND content_revision_id=$1 AND reason='undo'`, created.ContentRevisionID).Scan(&holdCount, &holdID); err != nil || holdCount != 1 || !strings.HasPrefix(holdID, "cchd_") {
		t.Fatalf("expected one cchd_ undo hold, got count=%d id=%q err=%v", holdCount, holdID, err)
	}

	got := current(t, a, created.ID)
	gotCard := got.Content.Payload.Character
	if gotCard.Appearance != "白发蓝眼，深蓝礼帽带白羽饰，蓝白礼服" ||
		gotCard.Attribution != longAttribution ||
		!slices.Equal(gotCard.SourceURLs, longURLs) ||
		!slices.Equal(gotCard.Sources, initialCard.Sources) ||
		!slices.Equal(gotCard.Aliases, initialCard.Aliases) ||
		gotCard.Variant != "常服" || gotCard.Origin != "derivative" ||
		gotCard.IP == nil || gotCard.IP.Key != "fate" || gotCard.Work != "Fate/Grand Order" {
		t.Fatalf("patch dropped untouched fields: %+v", gotCard)
	}

	// 2. Normalized no-op patch -> reused=true, no revision bump, no undo hold.
	noopReceipt, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: patched.Revision,
		IP:               &creativecontent.CharacterIP{Name: "FATE"},
		Work:             ptr("fgo"),
		RetainUndoHold:   true,
	}))
	noop := decode[creativelibrary.CharacterAssetResult](t, noopReceipt, err)
	if !noop.Reused || noop.Revision != patched.Revision || noop.ContentRevisionID != patched.ContentRevisionID ||
		noop.PreviousContentRevisionID != patched.ContentRevisionID || noop.UndoExpiresAt != "" {
		t.Fatalf("no-op patch should reuse without hold: %+v", noop)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-a' AND reason='undo'`).Scan(&holdCount); err != nil || holdCount != 1 {
		t.Fatalf("no-op patch wrote unexpected undo hold: count=%d err=%v", holdCount, err)
	}

	// 3. Clearing IP via clear_ip=true while work remains non-empty fails validation with CharacterFieldError{Fields:["work"]}.
	var fieldErr *creativecontent.CharacterFieldError
	_, err = creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: patched.Revision,
		ClearIP:          true,
	}))
	if !errors.As(err, &fieldErr) || !slices.Equal(fieldErr.Fields, []string{"work"}) {
		t.Fatalf("expected work field error when clearing IP without clearing work, got %v", err)
	}
	// 3b. Combining clear_ip=true and ip is mutually exclusive -> CharacterFieldError{Fields:["clear_ip","ip"]}.
	_, err = creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: patched.Revision,
		ClearIP:          true,
		IP:               &creativecontent.CharacterIP{Name: "Genshin"},
	}))
	if !errors.As(err, &fieldErr) || !slices.Equal(fieldErr.Fields, []string{"clear_ip", "ip"}) {
		t.Fatalf("expected clear_ip+ip mutual exclusion error, got %v", err)
	}
	// 3c. Explicit ip: null and clear_ip: null are rejected (pure clear_ip: true Option A).
	_, err = creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, map[string]any{
		"asset_id":          created.ID,
		"expected_revision": "2",
		"ip":                nil,
		"work":              "",
	}))
	if !errors.As(err, &fieldErr) || !slices.Equal(fieldErr.Fields, []string{"ip"}) {
		t.Fatalf("expected ip null rejection, got %v", err)
	}
	_, err = creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, map[string]any{
		"asset_id":          created.ID,
		"expected_revision": "2",
		"clear_ip":          nil,
	}))
	if !errors.As(err, &fieldErr) || !slices.Equal(fieldErr.Fields, []string{"clear_ip"}) {
		t.Fatalf("expected clear_ip null rejection, got %v", err)
	}

	// 4. Explicit clearing via raw JSON (`clear_ip: true`, `work: ""`, `variant: ""`, `origin: ""`, `attribution: ""`, `sources: []`, `aliases: []`, `source_urls: []`) + turnaround view.
	rawClear := map[string]any{
		"asset_id":          created.ID,
		"expected_revision": "2",
		"clear_ip":          true,
		"work":              "",
		"variant":           "",
		"origin":            "",
		"attribution":       "",
		"sources":           []any{},
		"aliases":           []any{},
		"source_urls":       []any{},
		"views":             []map[string]any{{"content_revision_id": img2.ID, "view": "turnaround"}},
		"retain_undo_hold":  false,
	}
	clearReceipt, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, rawClear))
	cleared := decode[creativelibrary.CharacterAssetResult](t, clearReceipt, err)
	if cleared.Reused || cleared.Revision != 3 || cleared.Title != "芙宁娜" || cleared.UndoExpiresAt != "" ||
		cleared.Character == nil || cleared.Character.Variant != "" || cleared.Character.IP != nil ||
		cleared.Character.Work != "" || len(cleared.Character.Views) != 1 || cleared.Character.Views[0].View != "turnaround" {
		t.Fatalf("clear patch result unexpected: %+v", cleared)
	}
	// RetainUndoHold: false must not add another hold row.
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-a' AND reason='undo'`).Scan(&holdCount); err != nil || holdCount != 1 {
		t.Fatalf("RetainUndoHold=false wrote undo hold: count=%d err=%v", holdCount, err)
	}
	clearedAsset := current(t, a, created.ID)
	clearedCard := clearedAsset.Content.Payload.Character
	if clearedCard.IP != nil || clearedCard.Work != "" || clearedCard.Variant != "" || clearedCard.Origin != "" ||
		clearedCard.Attribution != "" || len(clearedCard.Sources) != 0 || len(clearedCard.Aliases) != 0 ||
		len(clearedCard.SourceURLs) != 0 || len(clearedCard.Views) != 1 || clearedCard.Views[0].View != "turnaround" {
		t.Fatalf("clear patch did not clear optional fields: %+v", clearedCard)
	}
	if clearedAsset.Character == nil || len(clearedAsset.Character.Aliases) != 0 {
		t.Fatalf("cleared asset brief should omit aliases: %+v", clearedAsset.Character)
	}
	if rawBrief, err := json.Marshal(clearedAsset.Character); err != nil || bytes.Contains(rawBrief, []byte(`"aliases"`)) {
		t.Fatalf("empty aliases should be omitted from CharacterBrief JSON: %s (%v)", rawBrief, err)
	}
	clearedSearch := search(t, a, creativelibrary.Search{Q: "芙宁娜", Kind: "character"})
	if len(clearedSearch.Items) != 1 || clearedSearch.Items[0].Character == nil || len(clearedSearch.Items[0].Character.Aliases) != 0 {
		t.Fatalf("SearchAssets brief should omit cleared aliases: %+v", clearedSearch.Items)
	}

	// 5. Validation & error mapping checks.
	// 5a. Empty patch (no fields provided, or clear_ip=false alone) rejected.
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: cleared.Revision,
		RetainUndoHold:   true,
	})); !errors.As(err, &fieldErr) || !slices.Equal(fieldErr.Fields, []string{"patch"}) {
		t.Fatalf("empty patch accepted: %v", err)
	}
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, map[string]any{
		"asset_id":          created.ID,
		"expected_revision": "3",
		"clear_ip":          false,
	})); !errors.As(err, &fieldErr) || !slices.Equal(fieldErr.Fields, []string{"patch"}) {
		t.Fatalf("clear_ip=false alone accepted: %v", err)
	}
	// 5b. Null for non-nullable field rejected.
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, map[string]any{
		"asset_id":          created.ID,
		"expected_revision": "3",
		"name":              nil,
	})); !errors.As(err, &fieldErr) || !slices.Equal(fieldErr.Fields, []string{"name"}) {
		t.Fatalf("null name should return CharacterFieldError, got %v", err)
	}
	// 5c. Unknown field rejected.
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, map[string]any{
		"asset_id":          created.ID,
		"expected_revision": "3",
		"appearance":        "ok",
		"unknown_field":     true,
	})); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("unknown field accepted: %v", err)
	}
	// 5d. Non-character asset -> ErrNotCharacter (wraps ErrValidation).
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               nonChar.ID,
		ExpectedRevision: nonChar.Revision,
		Appearance:       ptr("abc"),
	})); !errors.Is(err, creativelibrary.ErrNotCharacter) || !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("non-character asset want ErrNotCharacter, got %v", err)
	}
	// 5e. Cross-account asset -> ErrNotFound.
	if _, err := creativelibrary.PatchCharacterRevision(ctx, b, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: cleared.Revision,
		Appearance:       ptr("abc"),
	})); !errors.Is(err, creativelibrary.ErrNotFound) {
		t.Fatalf("cross-account patch want ErrNotFound, got %v", err)
	}
	// 5f. Cross-account image -> CharacterImageError with no write.
	var imgErr *creativecontent.CharacterImageError
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: cleared.Revision,
		Views:            &[]creativecontent.CharacterView{{ContentRevisionID: imgB.ID, View: "front"}},
	})); !errors.As(err, &imgErr) || !slices.Equal(imgErr.RevisionIDs, []string{imgB.ID}) {
		t.Fatalf("foreign image patch want CharacterImageError, got %v", err)
	}
	// 5g. Stale revision -> ErrVersionConflict.
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: 1,
		Appearance:       ptr("stale"),
	})); !errors.Is(err, creativelibrary.ErrVersionConflict) {
		t.Fatalf("stale revision want ErrVersionConflict, got %v", err)
	}
	// 5h. Trashed character -> ErrTrashed.
	if _, err := creativelibrary.Trash(ctx, a, cmd(t, creativelibrary.AssetVersion{ID: created.ID, Revision: cleared.Revision})); err != nil {
		t.Fatal(err)
	}
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               created.ID,
		ExpectedRevision: cleared.Revision + 1,
		Appearance:       ptr("trashed"),
	})); !errors.Is(err, creativelibrary.ErrTrashed) {
		t.Fatalf("trashed patch want ErrTrashed, got %v", err)
	}
}

// Priority Experiment 1:
// A character card with NO canvas node and NO message ref is patched with
// RetainUndoHold=true. Its replaced revision must stay readable immediately,
// after GC, and after reload so undo succeeds; concurrent edits return 409;
// and once the 30-day hold expires or the asset is permanently deleted (Purge /
// EmptyTrash), GC reclaims the old revision and its unreferenced images.
func TestPatchCharacterUndoHoldPriorityExperiment1(t *testing.T) {
	db, a, b := setup(t)
	ctx := t.Context()
	mediaSvc := newTestMediaService(t)

	// Seed images and immediately purge their standalone library assets after
	// attaching them to cards so ONLY the character card revisions hold them.
	img1, img1Asset := seedImageRevision(t, db, a, "pe1-img-1", "1")
	img2, img2Asset := seedImageRevision(t, db, a, "pe1-img-2", "2")
	img3, img3Asset := seedImageRevision(t, db, a, "pe1-img-3", "3")
	img4, img4Asset := seedImageRevision(t, db, a, "pe1-img-4", "4")
	imgB, imgBAsset := seedImageRevision(t, db, b, "pe1-img-b", "5")
	imgB2, _ := seedImageRevision(t, db, b, "pe1-img-b2", "6")

	cardA1Payload := creativecontent.CharacterPayload{
		Name:        "芙宁娜",
		Variant:     "常服",
		Appearance:  "第一版外貌",
		IP:          &creativecontent.CharacterIP{Name: "Genshin"},
		Views:       []creativecontent.CharacterView{{ContentRevisionID: img1.ID, View: "front"}},
		Sources:     []creativecontent.CharacterSource{},
		Attribution: "初版备注",
	}
	rCreateA, err := creativelibrary.CreateCharacter(ctx, a, cmd(t, creativelibrary.CreateCharacterInput{Character: cardA1Payload}))
	cardA := decode[creativelibrary.CharacterAssetResult](t, rCreateA, err)
	// Remove standalone library asset for img1: now ONLY cardA v1 holds img1,
	// and cardA has NO canvas node and NO message reference.
	purgeLibraryAsset(t, a, img1Asset.ID, img1Asset.Revision)

	// Patch cardA from img1 -> img2 with RetainUndoHold=true.
	rPatchA, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               cardA.ID,
		ExpectedRevision: cardA.Revision,
		Appearance:       ptr("第二版外貌"),
		Views:            &[]creativecontent.CharacterView{{ContentRevisionID: img2.ID, View: "turnaround"}},
		RetainUndoHold:   true,
	}))
	patchedA := decode[creativelibrary.CharacterAssetResult](t, rPatchA, err)
	if patchedA.Reused || patchedA.PreviousContentRevisionID != cardA.ContentRevisionID || patchedA.UndoExpiresAt == "" {
		t.Fatalf("unexpected patchA: %+v", patchedA)
	}
	purgeLibraryAsset(t, a, img2Asset.ID, img2Asset.Revision)

	// 1. Old revision readable immediately.
	prevImmediate, err := creativecontent.Read(ctx, a, patchedA.PreviousContentRevisionID)
	if err != nil || prevImmediate.Payload.Character == nil || prevImmediate.Payload.Character.Appearance != "第一版外貌" {
		t.Fatalf("immediate read of previous revision failed: %+v, %v", prevImmediate, err)
	}

	// 2. Run GC twice: undo hold keeps both v1 and img1 alive!
	for round := 1; round <= 2; round++ {
		report, err := mediaSvc.CollectGarbage(ctx, a, creativemedia.GCDelete)
		if err != nil {
			t.Fatalf("GC round %d failed: %v", round, err)
		}
		if report.UnheldRevisions != 0 || report.ReclaimableBlobs != 0 {
			t.Fatalf("GC round %d prematurely reclaimed held revision/image: %+v", round, report)
		}
	}

	// 3. Reload (fresh read after GC) and undo via SaveCharacterRevision.
	prevReloaded, err := creativecontent.Read(ctx, a, patchedA.PreviousContentRevisionID)
	if err != nil || prevReloaded.Payload.Character == nil {
		t.Fatalf("post-GC reload of previous revision failed: %v", err)
	}
	rUndo, err := creativelibrary.SaveCharacterRevision(ctx, a, cmd(t, creativelibrary.SaveCharacterRevisionInput{
		ID:               cardA.ID,
		ExpectedRevision: patchedA.Revision,
		Character:        *prevReloaded.Payload.Character,
	}))
	undone := decode[creativelibrary.CharacterAssetResult](t, rUndo, err)
	if undone.Reused || undone.Revision != 3 || undone.ContentRevisionID == patchedA.ContentRevisionID {
		t.Fatalf("undo save failed: %+v", undone)
	}
	if got := current(t, a, cardA.ID).Content.Payload.Character; got.Appearance != "第一版外貌" || got.Views[0].ContentRevisionID != img1.ID {
		t.Fatalf("undone character mismatch: %+v", got)
	}

	// 4. Stale / concurrent revision returns ErrVersionConflict (409).
	if _, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               cardA.ID,
		ExpectedRevision: patchedA.Revision,
		Appearance:       ptr("并发修改"),
		RetainUndoHold:   true,
	})); !errors.Is(err, creativelibrary.ErrVersionConflict) {
		t.Fatalf("concurrent/stale patch want ErrVersionConflict, got %v", err)
	}

	// 5. After 30-day expiry, GC reclaims old revisions and unreferenced img1.
	// Move cardA back to img2 so img1 is ONLY held by v1/v3 undo holds.
	rPatchA4, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID:               cardA.ID,
		ExpectedRevision: undone.Revision,
		Appearance:       ptr("第四版外貌"),
		Views:            &[]creativecontent.CharacterView{{ContentRevisionID: img2.ID, View: "turnaround"}},
		RetainUndoHold:   true,
	}))
	patchedA4 := decode[creativelibrary.CharacterAssetResult](t, rPatchA4, err)
	if _, err := db.Exec(`UPDATE creative_revision_holds SET expires_at=clock_timestamp()-interval '1 second' WHERE account_id='library-a' AND reason='undo'`); err != nil {
		t.Fatal(err)
	}
	if _, err := creativecontent.Read(ctx, a, patchedA4.PreviousContentRevisionID); !errors.Is(err, creativecontent.ErrNotFound) {
		t.Fatalf("expired undo revision still readable: %v", err)
	}
	// Round 1 reclaims unheld character revisions (v1, v2, v3), drops their character
	// refs, and in the same pass marks img1's now-unheld blob as deleting.
	r1, err := mediaSvc.CollectGarbage(ctx, a, creativemedia.GCDelete)
	if err != nil || r1.UnheldRevisions != 3 || r1.ReclaimableBlobs != 1 {
		t.Fatalf("GC round 1 after expiry: report=%+v err=%v", r1, err)
	}
	// Round 2 reclaims img1's revision (its blob was already marked deleting in round 1).
	r2, err := mediaSvc.CollectGarbage(ctx, a, creativemedia.GCDelete)
	if err != nil || r2.UnheldRevisions != 1 || r2.ReclaimableBlobs != 0 {
		t.Fatalf("GC round 2 after expiry: report=%+v err=%v", r2, err)
	}
	var img1State, img2State, v4State, img1BlobState, img2BlobState string
	if err := db.QueryRow(`SELECT state FROM creative_content_revisions WHERE id=$1`, img1.ID).Scan(&img1State); err != nil || img1State != "deleted" {
		t.Fatalf("img1 want deleted, got %q (%v)", img1State, err)
	}
	if err := db.QueryRow(`SELECT state FROM creative_blobs WHERE id='pe1-img-1'`).Scan(&img1BlobState); err != nil || img1BlobState != "deleting" {
		t.Fatalf("pe1-img-1 blob want deleting, got %q (%v)", img1BlobState, err)
	}
	if err := db.QueryRow(`SELECT state FROM creative_content_revisions WHERE id=$1`, img2.ID).Scan(&img2State); err != nil || img2State != "ready" {
		t.Fatalf("img2 want ready, got %q (%v)", img2State, err)
	}
	if err := db.QueryRow(`SELECT state FROM creative_blobs WHERE id='pe1-img-2'`).Scan(&img2BlobState); err != nil || img2BlobState != "ready" {
		t.Fatalf("pe1-img-2 blob want ready, got %q (%v)", img2BlobState, err)
	}
	if err := db.QueryRow(`SELECT state FROM creative_content_revisions WHERE id=$1`, patchedA4.ContentRevisionID).Scan(&v4State); err != nil || v4State != "ready" {
		t.Fatalf("v4 want ready, got %q (%v)", v4State, err)
	}

	// 6. Permanent asset delete (Purge AND EmptyTrash) immediately deletes 'undo' holds
	// for that asset's content_id only, without touching recovery holds, other cards,
	// or other accounts.
	cardBCreate, err := creativelibrary.CreateCharacter(ctx, a, cmd(t, creativelibrary.CreateCharacterInput{
		Character: creativecontent.CharacterPayload{
			Name: "卡B", Appearance: "初始", Views: []creativecontent.CharacterView{{ContentRevisionID: img3.ID, View: "front"}}, Sources: []creativecontent.CharacterSource{},
		},
	}))
	cardB := decode[creativelibrary.CharacterAssetResult](t, cardBCreate, err)
	purgeLibraryAsset(t, a, img3Asset.ID, img3Asset.Revision)
	cardBPatchRes, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID: cardB.ID, ExpectedRevision: cardB.Revision, Appearance: ptr("改版"),
		Views: &[]creativecontent.CharacterView{{ContentRevisionID: img2.ID, View: "side"}}, RetainUndoHold: true,
	}))
	cardBPatch := decode[creativelibrary.CharacterAssetResult](t, cardBPatchRes, err)

	// Non-undo hold ('recovery') on cardB's v1 should survive purge; undo hold must be deleted.
	if _, err := db.Exec(`INSERT INTO creative_revision_holds(id,account_id,content_revision_id,reason,expires_at) VALUES('hold-keep-recovery','library-a',$1,'recovery',clock_timestamp()+interval '1 day')`, cardB.ContentRevisionID); err != nil {
		t.Fatal(err)
	}

	// Card C (will be purged via EmptyTrash).
	cardCCreate, err := creativelibrary.CreateCharacter(ctx, a, cmd(t, creativelibrary.CreateCharacterInput{
		Character: creativecontent.CharacterPayload{
			Name: "卡C", Appearance: "初始C", Views: []creativecontent.CharacterView{{ContentRevisionID: img4.ID, View: "front"}}, Sources: []creativecontent.CharacterSource{},
		},
	}))
	cardC := decode[creativelibrary.CharacterAssetResult](t, cardCCreate, err)
	purgeLibraryAsset(t, a, img4Asset.ID, img4Asset.Revision)
	cardCPatchRes, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID: cardC.ID, ExpectedRevision: cardC.Revision, Appearance: ptr("改版C"),
		Views: &[]creativecontent.CharacterView{{ContentRevisionID: img2.ID, View: "back"}}, RetainUndoHold: true,
	}))
	cardCPatch := decode[creativelibrary.CharacterAssetResult](t, cardCPatchRes, err)

	// Account B card with its own undo hold (must remain untouched by account A purge).
	acctBCreate, err := creativelibrary.CreateCharacter(ctx, b, cmd(t, creativelibrary.CreateCharacterInput{
		Character: creativecontent.CharacterPayload{
			Name: "他账号卡", Appearance: "初始B", Views: []creativecontent.CharacterView{{ContentRevisionID: imgB.ID, View: "front"}}, Sources: []creativecontent.CharacterSource{},
		},
	}))
	acctBCard := decode[creativelibrary.CharacterAssetResult](t, acctBCreate, err)
	purgeLibraryAsset(t, b, imgBAsset.ID, imgBAsset.Revision)
	if _, err := creativelibrary.PatchCharacterRevision(ctx, b, cmd(t, creativelibrary.CharacterPatchInput{
		ID: acctBCard.ID, ExpectedRevision: acctBCard.Revision, Appearance: ptr("改版B"),
		Views: &[]creativecontent.CharacterView{{ContentRevisionID: imgB2.ID, View: "front"}}, RetainUndoHold: true,
	})); err != nil {
		t.Fatal(err)
	}

	// Trash cardB -> undo hold must STILL exist while in recycle bin.
	rTrashB, err := creativelibrary.Trash(ctx, a, cmd(t, creativelibrary.AssetVersion{ID: cardB.ID, Revision: cardBPatch.Revision}))
	trashedB := decode[creativelibrary.LibraryResult](t, rTrashB, err)
	var count int
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-a' AND content_revision_id=$1 AND reason='undo'`, cardB.ContentRevisionID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("trashing cardB should keep undo hold, got count=%d err=%v", count, err)
	}

	// Purge cardB -> its undo hold is immediately deleted, recovery hold & cardC undo hold & acctB undo hold remain.
	if _, err := creativelibrary.Purge(ctx, a, cmd(t, creativelibrary.AssetVersion{ID: cardB.ID, Revision: trashedB.Revision})); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-a' AND content_revision_id=$1 AND reason='undo'`, cardB.ContentRevisionID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("purging cardB left undo hold: count=%d err=%v", count, err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE id='hold-keep-recovery'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("purging cardB deleted non-undo recovery hold: count=%d err=%v", count, err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-a' AND content_revision_id=$1 AND reason='undo'`, cardC.ContentRevisionID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("purging cardB affected cardC undo hold: count=%d err=%v", count, err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-b' AND reason='undo'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("purging cardB affected account B undo hold: count=%d err=%v", count, err)
	}

	// Remove the test recovery hold so we can confirm GC reclaims cardB's v1/v2 and img3.
	if _, err := db.Exec(`DELETE FROM creative_revision_holds WHERE id='hold-keep-recovery'`); err != nil {
		t.Fatal(err)
	}
	// Trash cardC and clear via EmptyTrash -> cardC's undo hold is also deleted in the same tx.
	rTrashC, err := creativelibrary.Trash(ctx, a, cmd(t, creativelibrary.AssetVersion{ID: cardC.ID, Revision: cardCPatch.Revision}))
	trashedC := decode[creativelibrary.LibraryResult](t, rTrashC, err)
	if _, err := creativelibrary.EmptyTrash(ctx, a, cmd(t, creativelibrary.EmptyTrashInput{ExpectedLibraryRevision: trashedC.LibraryRevision})); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-a' AND content_revision_id=$1 AND reason='undo'`, cardC.ContentRevisionID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("EmptyTrash left cardC undo hold: count=%d err=%v", count, err)
	}

	// GC round 1 reclaims cardB (v1, v2) and cardC (v1, v2) revisions, drops their
	// character refs, and marks img3/img4 blobs deleting in the same pass.
	rPurge1, err := mediaSvc.CollectGarbage(ctx, a, creativemedia.GCDelete)
	if err != nil || rPurge1.UnheldRevisions != 4 || rPurge1.ReclaimableBlobs != 2 {
		t.Fatalf("GC round 1 after purge/emptyTrash: report=%+v err=%v", rPurge1, err)
	}
	// GC round 2 reclaims img3 and img4 revisions (their blobs are already deleting).
	rPurge2, err := mediaSvc.CollectGarbage(ctx, a, creativemedia.GCDelete)
	if err != nil || rPurge2.UnheldRevisions != 2 || rPurge2.ReclaimableBlobs != 0 {
		t.Fatalf("GC round 2 after purge/emptyTrash: report=%+v err=%v", rPurge2, err)
	}
	for _, revID := range []string{img3.ID, img4.ID} {
		var state string
		if err := db.QueryRow(`SELECT state FROM creative_content_revisions WHERE id=$1`, revID).Scan(&state); err != nil || state != "deleted" {
			t.Fatalf("expected %s deleted after purge+GC, got %q (%v)", revID, state, err)
		}
	}
	for _, blobID := range []string{"pe1-img-3", "pe1-img-4"} {
		var state string
		if err := db.QueryRow(`SELECT state FROM creative_blobs WHERE id=$1`, blobID).Scan(&state); err != nil || state != "deleting" {
			t.Fatalf("expected blob %s deleting after purge+GC, got %q (%v)", blobID, state, err)
		}
	}
	// Account B's old revision is still readable via its active undo hold!
	if _, err := creativecontent.Read(ctx, b, acctBCard.ContentRevisionID); err != nil {
		t.Fatalf("account B undo hold broken: %v", err)
	}
}

func TestCharacterTrashExpiryDeletesUndoHolds(t *testing.T) {
	db, a, _ := setup(t)
	ctx := t.Context()
	img1, img1Asset := seedImageRevision(t, db, a, "te-img-1", "a")
	img2, _ := seedImageRevision(t, db, a, "te-img-2", "b")

	rCreate, err := creativelibrary.CreateCharacter(ctx, a, cmd(t, creativelibrary.CreateCharacterInput{
		Character: creativecontent.CharacterPayload{
			Name: "过期卡", Appearance: "初始", Views: []creativecontent.CharacterView{{ContentRevisionID: img1.ID, View: "front"}}, Sources: []creativecontent.CharacterSource{},
		},
	}))
	card := decode[creativelibrary.CharacterAssetResult](t, rCreate, err)
	purgeLibraryAsset(t, a, img1Asset.ID, img1Asset.Revision)

	rPatch, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{
		ID: card.ID, ExpectedRevision: card.Revision, Appearance: ptr("改版"),
		Views: &[]creativecontent.CharacterView{{ContentRevisionID: img2.ID, View: "turnaround"}}, RetainUndoHold: true,
	}))
	patched := decode[creativelibrary.CharacterAssetResult](t, rPatch, err)
	if _, err := creativelibrary.Trash(ctx, a, cmd(t, creativelibrary.AssetVersion{ID: card.ID, Revision: patched.Revision})); err != nil {
		t.Fatal(err)
	}
	// Make the trashed card immediately due for TrashExpiry (backdate deleted_at to satisfy creative_asset_purge_window).
	if _, err := db.Exec(`UPDATE creative_assets SET deleted_at=clock_timestamp()-interval '31 days', purge_after=clock_timestamp()-interval '1 minute' WHERE id=$1`, card.ID); err != nil {
		t.Fatal(err)
	}
	expiry := creativelibrary.NewTrashExpiry(nil)
	job := jobs.Request{Kind: "library.trash_expiry", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: json.RawMessage(`{}`)}
	if err := expiry.Handler().Work(ctx, a, job); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow(`SELECT count(*) FROM creative_revision_holds WHERE account_id='library-a' AND content_revision_id=$1 AND reason='undo'`, card.ContentRevisionID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("TrashExpiry left undo hold: count=%d err=%v", count, err)
	}
}

func TestCharacterStyleRevision(t *testing.T) {
	db, a, _ := setup(t)
	ctx := t.Context()
	image, _ := seedImageRevision(t, db, a, "card-base", "1")
	second, _ := seedImageRevision(t, db, a, "card-alt", "2")
	card := creativecontent.CharacterPayload{Name: "测试", Appearance: "短发", ViewStyle: "cel", Views: []creativecontent.CharacterView{{View: "front", ContentRevisionID: image.ID}}, Sources: []creativecontent.CharacterSource{}}
	receipt, err := creativelibrary.CreateCharacter(ctx, a, cmd(t, creativelibrary.CreateCharacterInput{Character: card}))
	initial := decode[creativelibrary.CharacterAssetResult](t, receipt, err)
	card.StyleGroups = []creativecontent.CharacterStyleGroup{{Style: "cg", Views: []creativecontent.CharacterView{{View: "side", ContentRevisionID: second.ID}}}}
	changed, err := creativelibrary.SaveCharacterRevision(ctx, a, cmd(t, creativelibrary.SaveCharacterRevisionInput{ID: initial.ID, ExpectedRevision: initial.Revision, Character: card}))
	latest := decode[creativelibrary.CharacterAssetResult](t, changed, err)
	if initial.ContentRevisionID == latest.ContentRevisionID || latest.Character.ViewCount != 1 || latest.Character.Views[0].ContentRevisionID != image.ID {
		t.Fatal("alternate did not produce a new revision or changed default references")
	}
	var refs int
	if err := db.QueryRow("SELECT count(*) FROM creative_content_revision_refs WHERE holder_revision_id=$1 AND role='character'", latest.ContentRevisionID).Scan(&refs); err != nil || refs != 2 {
		t.Fatalf("wanted both held references %d %v", refs, err)
	}
	// Manual library saves do not hold the previous revision for undo.
	// Check the immutable reference graph, not its current access grant.
	if err := db.QueryRow("SELECT count(*) FROM creative_content_revision_refs WHERE holder_revision_id=$1 AND role='character'", initial.ContentRevisionID).Scan(&refs); err != nil || refs != 1 {
		t.Fatalf("previous references changed %d %v", refs, err)
	}
	name := "短发形态"
	patched, err := creativelibrary.PatchCharacterRevision(ctx, a, cmd(t, creativelibrary.CharacterPatchInput{ID: latest.ID, ExpectedRevision: latest.Revision, Variant: &name}))
	result := decode[creativelibrary.CharacterAssetResult](t, patched, err)
	saved, err := creativecontent.Read(ctx, a, result.ContentRevisionID)
	if err != nil || len(saved.Payload.Character.StyleGroups) != 1 || saved.Payload.Character.StyleGroups[0].Views[0].ContentRevisionID != second.ID {
		t.Fatalf("patch dropped alternate %v", err)
	}
}
