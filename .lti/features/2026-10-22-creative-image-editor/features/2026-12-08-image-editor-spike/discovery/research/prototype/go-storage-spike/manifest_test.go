package creativemedia_test

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The overlay adds one blobHolders clause. Existing upload, guard, store,
// object deletion, grace period and quota code all run unchanged.
func TestI0ManifestHistory(t *testing.T) {
	f := setup(t)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	run := func(q string, args ...any) {
		t.Helper()
		if _, err := f.db.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	run(`CREATE TABLE i0_manifests(account_id text,root text,PRIMARY KEY(account_id,root));
 CREATE TABLE i0_tiles(account_id text,root text,slot int,blob_id text,
 PRIMARY KEY(account_id,root,slot), FOREIGN KEY(account_id,root) REFERENCES i0_manifests,
 FOREIGN KEY(account_id,blob_id) REFERENCES creative_blobs(account_id,id));
 CREATE TABLE i0_documents(account_id text,id text,trashed boolean default false,PRIMARY KEY(account_id,id));
 CREATE TABLE i0_history(account_id text,doc text,rev int,plane text,root text,
 PRIMARY KEY(account_id,doc,rev,plane), FOREIGN KEY(account_id,root) REFERENCES i0_manifests,
 FOREIGN KEY(account_id,doc) REFERENCES i0_documents ON DELETE CASCADE);`)
	// Three independently uploaded booked objects; A and B share one object.
	createBlob := func() blobRow { return f.blobsOf(t, f.uploadAndPurge(t).ContentRevisionID)[0] }
	shared, old, newer := createBlob(), createBlob(), createBlob()
	if old.id == shared.id || newer.id == old.id {
		t.Fatal("fixture requires three object identities")
	}
	total := f.storedBytes(t, "media-a")
	run(`INSERT INTO i0_documents(account_id,id) VALUES('media-a','A'),('media-a','B');
 INSERT INTO i0_manifests VALUES ('media-a','p1'),('media-a','p2'),('media-a','mask')`)
	run(`INSERT INTO i0_tiles VALUES ('media-a','p1',0,$1),('media-a','p1',1,$2),
 ('media-a','p2',0,$1),('media-a','p2',1,$3),('media-a','mask',0,$1)`, shared.id, old.id, newer.id)
	run(`INSERT INTO i0_history VALUES ('media-a','A',1,'pixels','p1'),('media-a','A',1,'mask','mask'),
 ('media-a','A',2,'pixels','p2'),('media-a','A',2,'mask','mask'),('media-a','B',1,'pixels','mask')`)
	run(`INSERT INTO i0_tiles SELECT 'media-a',root,slot,$1 FROM i0_manifests
 CROSS JOIN generate_series(0,1023) AS slot ON CONFLICT DO NOTHING`, shared.id)
	run(`INSERT INTO i0_history SELECT 'media-a','A',rev,plane || n,root FROM i0_history
 CROSS JOIN generate_series(2,20) AS n WHERE doc='A' AND plane IN ('pixels','mask')`)
	// Restore from revision 1 in a writer transaction. GC must wait for its commit.
	locked, release := make(chan struct{}), make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(ctx); err != nil {
				return err
			}
			for _, plane := range []string{"pixels", "mask"} {
				for n := 1; n <= 20; n++ {
					name := plane
					if n > 1 {
						name += strconv.Itoa(n)
					}
					var root string
					if err := tx.QueryRow(ctx, "i0_history", "root", "doc=$2 AND rev=$3 AND plane=$4", "A", 1, name).Scan(&root); err != nil {
						return err
					}
					if err := tx.Insert(ctx, "i0_history", []string{"doc", "rev", "plane", "root"}, "A", 3, name, root); err != nil {
						return err
					}
				}
			}
			close(locked)
			select {
			case <-release:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		})
	}()
	select {
	case <-locked:
	case err := <-done:
		t.Fatal(err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	collected := make(chan error, 1)
	go func() { _, err := f.svc.CollectGarbage(ctx, f.a, creativemedia.GCDelete); collected <- err }()
	select {
	case err := <-collected:
		t.Fatalf("GC passed active writer: %v", err)
	case <-time.After(250 * time.Millisecond):
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := <-collected; err != nil {
		t.Fatal(err)
	}
	if f.scalar(t, `SELECT count(*) FROM i0_history h JOIN i0_tiles t USING(account_id,root)
 JOIN creative_blobs b ON b.id=t.blob_id AND b.account_id=t.account_id
 WHERE h.doc='A' AND h.rev=3 AND b.state='ready' AND (b.id=$1 OR b.id=$2)`, shared.id, old.id) != "40960" {
		t.Fatal("restored mask or original pixels unavailable")
	}
	run(`UPDATE i0_documents SET trashed=true WHERE id='A'`)
	f.collect(t, creativemedia.GCDelete)
	run(`UPDATE i0_documents SET trashed=false WHERE id='A'`)
	if f.storedBytes(t, "media-a") != total {
		t.Fatal("trash released quota")
	}
	run(`DELETE FROM i0_documents WHERE id='A'`)
	f.collect(t, creativemedia.GCDelete)
	if f.scalar(t, `SELECT state FROM creative_blobs WHERE id=$1`, shared.id) != "ready" {
		t.Fatal("lost shared block")
	}
	if f.scalar(t, `SELECT state FROM creative_blobs WHERE id=$1`, old.id) != "deleting" {
		t.Fatal("history-only block survived purge")
	}
	run(`UPDATE creative_blobs SET delete_after=now()-interval '1 minute' WHERE state='deleting'`)
	f.collect(t, creativemedia.GCDelete)
	if f.storedBytes(t, "media-a") != shared.size {
		t.Fatal("incorrect residual quota")
	}
	run(`DELETE FROM i0_documents WHERE id='B'`)
	f.collect(t, creativemedia.GCDelete)
	run(`UPDATE creative_blobs SET delete_after=now()-interval '1 minute' WHERE state='deleting'`)
	if r := f.collect(t, creativemedia.GCDelete); r.ReleasedBytes != shared.size {
		t.Fatalf("final GC %+v", r)
	}
	if r := f.collect(t, creativemedia.GCDelete); r.ReleasedBytes != 0 || f.storedBytes(t, "media-a") != 0 {
		t.Fatal("double release")
	}
	t.Logf("restored rev=1→3 mask+pixels; shared=%d booked=%d final=0", shared.size, total)
}
