//go:build shootdemo

package creativecanvas_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestShootDemoStudioCard(t *testing.T) {
	db, a, b := setup(t)
	ctx := t.Context()
	if _, err := db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,state,verified_at)
 VALUES('project-card-img','canvas-a','local','test-card','v1','sha256-'||repeat('1',64),50,'image/png','ready',clock_timestamp())`); err != nil {
		t.Fatal(err)
	}
	var image creativecontent.Revision
	if err := a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		image, err = creativecontent.WriteMediaAndRetain(ctx, tx, creativecontent.Draft{Kind: "image"}, []creativecontent.ObjectBinding{{Role: "original", BlobID: "project-card-img"}}, func(r creativecontent.Revision) error {
			_, err := creativelibrary.SaveRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "source"})
			return err
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	id := project(t, a).CanvasID
	input := creativecanvas.ProjectCardInput{Canvas: id, Card: &creativecontent.CharacterPayload{Name: "访客", Variant: "深蓝大衣", Appearance: "长风衣", Sources: []creativecontent.CharacterSource{}, Views: []creativecontent.CharacterView{{View: "detail", ContentRevisionID: image.ID}}}}
	if _, err := creativecanvas.SaveProjectCard(ctx, a, command(t, input)); err == nil {
		t.Fatal("detail alone")
	}
	input.Card.Views[0].View = "full_body"
	if _, err := creativecanvas.SaveProjectCard(ctx, b, command(t, input)); err == nil {
		t.Fatal("other account")
	}
	save := func(v creativecanvas.ProjectCardInput) creativecanvas.ProjectCardResult {
		t.Helper()
		cmd := command(t, v)
		var got creativecanvas.ProjectCardResult
		for i := 0; i < 2; i++ {
			r, err := creativecanvas.SaveProjectCard(ctx, a, cmd)
			if err != nil {
				t.Fatal(err)
			}
			var next creativecanvas.ProjectCardResult
			if err = json.Unmarshal(r.Outcome.Response, &next); err != nil || next.Node == "" || next.Revision == "" || i > 0 && got != next {
				t.Fatal(err, next)
			}
			got = next
		}
		return got
	}
	one := save(input)
	count := func(want int) {
		var n int
		if err := db.QueryRow("select count(*) from creative_assets where kind='character'").Scan(&n); err != nil || n != want {
			t.Fatal("unexpected library write", n, err)
		}
	}
	read := func() creativecanvas.Canvas {
		v, err := creativecanvas.GetCanvas(ctx, a, id)
		if err != nil || len(v.Nodes) != 1 {
			t.Fatal(err, len(v.Nodes))
		}
		return v
	}
	count(0)
	v := read()
	if v.Nodes[0].Character == nil || v.Nodes[0].Content.ID != one.Revision || v.Nodes[0].Character.AssetID != "" {
		t.Fatal("missing project-only card")
	}
	file := creativecanvas.ProjectCardInput{File: true, Canvas: id, Node: one.Node, Base: one.Revision, DataRevision: v.Nodes[0].DataRevision}
	archived := save(file)
	if archived.Asset == "" || archived.Asset != save(file).Asset {
		t.Fatal("duplicated library card")
	}
	count(1)
	input.Node, input.Base, input.DataRevision = one.Node, one.Revision, file.DataRevision
	input.Card.Appearance = "蓝外套，黑色肩带"
	two := save(input)
	if _, err := creativecanvas.SaveProjectCard(ctx, a, command(t, input)); !errors.Is(err, creativecanvas.ErrVersionConflict) {
		t.Fatal("stale write", err)
	}
	v = read()
	if v.Nodes[0].Character.AssetID != "" || v.Nodes[0].Content.ID != two.Revision || v.Nodes[0].Versions.Count != 2 {
		t.Fatal("retention", v.Nodes[0])
	}
	var cached string
	if err := db.QueryRow("select content_revision_id from creative_assets where id=$1", archived.Asset).Scan(&cached); err != nil || cached != one.Revision {
		t.Fatal("library mutated", cached, err)
	}
	_, err := creativecanvas.Undo(ctx, a, command(t, creativecanvas.UndoInput{CanvasID: id, ChangeID: two.Change, ReadSet: creativecanvas.ReadSetFor(v)}))
	if err != nil || read().Nodes[0].Content.ID != one.Revision {
		t.Fatal("undo", err)
	}
}
