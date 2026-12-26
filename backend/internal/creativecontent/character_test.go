package creativecontent_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/planningmedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestCharacterImagesAreScopedAndHeld(t *testing.T) {
	db, a, b := setup(t)
	ctx := t.Context()
	if _, err := db.Exec(`
INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,state,verified_at) VALUES
 ('character-png-a','content-a','local','character-a','v1','sha256-'||repeat('1',64),50,'image/png','ready',clock_timestamp()),
 ('character-png-b','content-b','local','character-b','v1','sha256-'||repeat('2',64),50,'image/png','ready',clock_timestamp())`); err != nil {
		t.Fatal(err)
	}
	image := func(scope store.AccountScope, blob string, rights creativecontent.RightsDeclarationInput) creativecontent.Revision {
		t.Helper()
		var revision creativecontent.Revision
		if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			var err error
			revision, err = creativecontent.WriteMediaAndRetain(ctx, tx, creativecontent.Draft{Kind: "image", Rights: rights},
				[]creativecontent.ObjectBinding{{Role: "original", BlobID: blob}}, func(r creativecontent.Revision) error { return asset(ctx, tx, r) })
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return revision
	}

	view := image(a, "character-png-a", creativecontent.RightsDeclarationInput{})
	foreign := image(b, "character-png-b", creativecontent.RightsDeclarationInput{})
	licensed := image(a, "character-png-a", creativecontent.RightsDeclarationInput{
		SourceClass: planningmedia.SourceLicensed, RightsBasis: planningmedia.RightsLicenseRecorded,
	})
	deleted := image(a, "character-png-a", creativecontent.RightsDeclarationInput{})
	if _, err := db.Exec("UPDATE creative_content_revisions SET state='deleted' WHERE id=$1", deleted.ID); err != nil {
		t.Fatal(err)
	}
	text, err := write(t, a, textDraft("不是图片"), "", nil, func(tx store.TxAccountScope, r creativecontent.Revision) error { return asset(ctx, tx, r) })
	if err != nil {
		t.Fatal(err)
	}

	card := creativecontent.CharacterPayload{
		Name: " 云 ", Appearance: "青绿色短发",
		Views:   []creativecontent.CharacterView{{ContentRevisionID: view.ID, View: "front"}},
		Sources: []creativecontent.CharacterSource{{ContentRevisionID: view.ID}, {ContentRevisionID: licensed.ID}},
	}
	save := func(card creativecontent.CharacterPayload) (creativecontent.Revision, error) {
		var revision creativecontent.Revision
		err := a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
				return err
			}
			var err error
			revision, err = creativecontent.WriteCharacterAndRetain(ctx, tx, card, "", func(r creativecontent.Revision) error {
				return asset(ctx, tx, r)
			})
			return err
		})
		return revision, err
	}

	for _, tc := range []struct{ name, id string }{
		{"other account", foreign.ID}, {"not an image", text.ID},
		{"not ready", deleted.ID}, {"display only", licensed.ID},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bad := card
			bad.Views = append(slices.Clone(card.Views), creativecontent.CharacterView{ContentRevisionID: tc.id, View: "other"})
			var unavailable *creativecontent.CharacterImageError
			if _, err := save(bad); !errors.As(err, &unavailable) || !slices.Equal(unavailable.RevisionIDs, []string{tc.id}) {
				t.Fatalf("expected rejected reference %q, got %v", tc.id, err)
			}
			alternate := card
			alternate.StyleGroups = []creativecontent.CharacterStyleGroup{{Style: "cg", Views: []creativecontent.CharacterView{{ContentRevisionID: tc.id, View: "front"}}}}
			if _, err := save(alternate); !errors.As(err, &unavailable) || !slices.Equal(unavailable.RevisionIDs, []string{tc.id}) {
				t.Fatalf("alternate reference %q bypassed usage checks: %v", tc.id, err)
			}
		})
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM creative_contents WHERE kind='character'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("rejected writes left %d character contents: %v", count, err)
	}
	created, err := save(card)
	if err != nil {
		t.Fatal(err)
	}
	got, err := creativecontent.Read(ctx, a, created.ID)
	if err != nil || got.Payload.Character == nil || got.Payload.Character.Name != "云" || len(got.Media) != 0 {
		t.Fatalf("read character: %+v, %v", got, err)
	}
	if err := db.QueryRow("SELECT count(*) FROM creative_content_revision_refs WHERE account_id='content-a' AND holder_revision_id=$1 AND role='character'", got.ID).Scan(&count); err != nil || count != 2 {
		t.Fatalf("wanted two distinct held revisions, got %d: %v", count, err)
	}
	draft := creativecontent.Draft{Kind: creativecontent.CharacterKind, Payload: got.Payload}
	if !errors.Is(creativecontent.Validate(draft), creativeops.ErrValidation) {
		t.Fatal("generic content validation accepted a character")
	}
	if err := a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := creativecontent.WriteDocumentAndRetain(ctx, tx, draft, func(r creativecontent.Revision) error { return asset(ctx, tx, r) })
		return err
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("document writer accepted a character: %v", err)
	}
}

func TestNormalizeCharacterViews(t *testing.T) {
	base := creativecontent.CharacterPayload{
		Name:       "芙宁娜",
		Appearance: "白发蓝眼",
		Views:      []creativecontent.CharacterView{{ContentRevisionID: "ccrv_view_1", View: "turnaround"}},
		Sources:    []creativecontent.CharacterSource{},
	}
	for _, view := range []string{"front", "three_quarter", "side", "back", "face", "full_body", "detail", "turnaround", "other"} {
		card := base
		card.Views = []creativecontent.CharacterView{{ContentRevisionID: "ccrv_view_1", View: view}}
		got, err := creativecontent.NormalizeCharacter(card)
		if err != nil {
			t.Fatalf("view %q rejected: %v", view, err)
		}
		if got.Views[0].View != view {
			t.Fatalf("view %q changed to %q", view, got.Views[0].View)
		}
	}

	bad := base
	bad.Views = []creativecontent.CharacterView{{ContentRevisionID: "ccrv_view_1", View: "invalid_view"}}
	var fieldErr *creativecontent.CharacterFieldError
	_, err := creativecontent.NormalizeCharacter(bad)
	if !errors.As(err, &fieldErr) || !errors.Is(err, creativeops.ErrValidation) || !slices.Equal(fieldErr.Fields, []string{"views[0].view"}) {
		t.Fatalf("expected CharacterFieldError for views[0].view, got %v", err)
	}
}

func TestCharacterStyleGroups(t *testing.T) {
	view := func(id string) creativecontent.CharacterView {
		return creativecontent.CharacterView{ContentRevisionID: "ccrv_" + id, View: "front", Note: " 盔甲 ", Provenance: "interpretation"}
	}
	base := creativecontent.CharacterPayload{Name: "画风", Appearance: "短发", Views: []creativecontent.CharacterView{view("a")}, ViewStyle: "cel", Sources: []creativecontent.CharacterSource{},
		StyleGroups: []creativecontent.CharacterStyleGroup{{Style: "cg", Views: []creativecontent.CharacterView{view("b")}}, {Style: "realistic", Views: []creativecontent.CharacterView{view("c")}}}}
	got, err := creativecontent.NormalizeCharacter(base)
	if err != nil || got.StyleGroups[0].Views[0].Note != "盔甲" || base.StyleGroups[0].Views[0].Note != " 盔甲 " {
		t.Fatalf("normalize groups %+v %v", got, err)
	}
	for _, change := range []func(*creativecontent.CharacterPayload){
		func(c *creativecontent.CharacterPayload) { c.ViewStyle = "cg" },
		func(c *creativecontent.CharacterPayload) { c.StyleGroups[0].Style = "realistic" },
		func(c *creativecontent.CharacterPayload) { c.StyleGroups[1].Views = nil },
		func(c *creativecontent.CharacterPayload) {
			c.StyleGroups[0].Views = []creativecontent.CharacterView{view("a")}
		},
		func(c *creativecontent.CharacterPayload) {
			c.StyleGroups[0].Views = []creativecontent.CharacterView{view("1"), view("2"), view("3"), view("4"), view("5")}
		},
		func(c *creativecontent.CharacterPayload) { c.StyleGroups[0].Views[0].Provenance = "made_up" },
	} {
		bad, _ := creativecontent.NormalizeCharacter(base)
		change(&bad)
		if _, err := creativecontent.NormalizeCharacter(bad); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("invalid group accepted")
		}
	}
}
