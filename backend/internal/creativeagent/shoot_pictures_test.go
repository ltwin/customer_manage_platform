//go:build shootdemo

package creativeagent

import (
	"encoding/json"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestShootDemoPlanHoldsImages(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	candidate := f.mediaRevision(f.alice, "image", "image/png")
	clay := f.mediaRevision(f.alice, "image", "image/png")
	lit := f.mediaRevision(f.alice, "image", "image/png")
	ref := f.mediaRevision(f.alice, "image", "image/png")
	tpe, ok := creativedocument.Lookup(shootKey)
	if !ok {
		t.Fatal("missing type")
	}
	body, err := json.Marshal(shootPlan{Board: &shootBoard{Refs: []shootReference{{ID: "a", Source: ref}, {ID: "b", Source: "tide:5"}, {ID: "c", Source: candidate}}, Checked: []string{}}, Shots: []shootShot{{ID: "first", Name: "试用", Still: candidate, Clay: clay, Lit: lit}}, Order: []string{"first"}})
	if err != nil {
		t.Fatal(err)
	}
	var plan string
	err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
			return err
		}
		d, err := creativedocument.CreateInTx(ctx, tx, tpe, "临时测试", nil, creativedocument.Photographer)
		if err != nil {
			return err
		}
		plan = d.ID
		b, err := json.Marshal(map[string]any{"document_id": plan, "expected": map[string]any{"body": "1"}, "operations": []any{map[string]any{"op": "set_body", "text": string(body)}}})
		if err != nil {
			return err
		}
		_, err = creativedocument.CommandInTx(ctx, tx, creativedocument.Photographer, b)
		if err != nil {
			return err
		}
		cur, err := creativedocument.ReadCurrentInTx(ctx, tx, plan, shootKey)
		if err != nil {
			return err
		}
		p, err := parseShoot(*cur.Content.Payload.Body)
		if err != nil {
			return err
		}
		if p.Shots[0].Still != candidate {
			t.Fatal("not saved")
		}
		summary, err := tpe.Summary(ctx, store.ReadTxAccountScope{}, cur)
		if err != nil {
			return err
		}
		if len(cur.Refs) != 4 {
			t.Fatalf("unexpected refs %v", cur.Refs)
		}
		var count struct{ Accepted int }
		if json.Unmarshal(summary, &count) != nil || count.Accepted != 1 {
			t.Fatal("summary", string(summary))
		}
		snap, _, err := tpe.RestoreUnits(ctx, tx, cur, cur, nil, []string{"body"})
		if err != nil || len(snap.Refs) != 4 {
			t.Fatal("restore", err, snap.Refs)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := creativecontent.Read(ctx, f.alice, candidate); err != nil {
		t.Fatal("before", err)
	}
	var refs int
	if err := f.db.QueryRow("SELECT count(*) FROM creative_document_content_refs WHERE account_id=$1 AND document_id=$2 AND content_revision_id=$3", f.alice.AccountID(), plan, candidate).Scan(&refs); err != nil {
		t.Fatal(err)
	}
	if refs != 1 {
		t.Fatal("missing holder", refs)
	}
	// Disposable test fixture only. Drop exactly the freshly generated image holder.
	result, err := f.db.Exec("DELETE FROM creative_assets WHERE account_id=$1 AND content_revision_id=$2", f.alice.AccountID(), candidate)
	if err != nil {
		t.Fatal(err)
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		t.Fatal("expected one fixture row", n, err)
	}
	_, err = creativecontent.Read(ctx, f.alice, candidate)
	if err != nil {
		t.Fatalf("lost image after source removal: %v", err)
	}
	if _, err = creativecontent.Read(ctx, f.bob, candidate); err == nil {
		t.Fatal("foreign account read image")
	}
}
