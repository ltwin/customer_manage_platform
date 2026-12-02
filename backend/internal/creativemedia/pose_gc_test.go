package creativemedia_test

import (
	"bytes"
	"errors"
	"image"
	"image/png"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func TestGCKeepsSharedPoseThumbnailsUntilTheLastHoldIsGone(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	var body bytes.Buffer
	if err := png.Encode(&body, image.NewRGBA(image.Rect(0, 0, 256, 256))); err != nil {
		t.Fatal(err)
	}
	staged := f.uploadFile(t, f.a, "姿态.png", "image/png", "image", body.Bytes(), creativemedia.Target{Kind: "staged"})
	pose := creativecontent.PosePayload{RigKind: "humanoid", Bones: map[string]creativecontent.PoseBone{
		"hips": {Position: []float64{0, 0, 0}},
	}}
	created := must[creativelibrary.AssetResult](t)(creativescene.SavePoseToLibrary(ctx, f.a, command(t, creativescene.SavePoseInput{
		Pose: pose, ThumbnailUploadID: staged.ID, Target: creativelibrary.ImportTarget{Title: "骨盆位置"},
	})))
	blob := f.blobsOf(t, created.ContentRevisionID)[0]
	img, err := f.svc.AgentImage(ctx, f.a, created.ContentRevisionID, 1<<20)
	if err != nil || img == nil || img.MIME != "image/png" || img.ByteSize != blob.size {
		t.Fatalf("pose thumbnail read: %+v, %v", img, err)
	}
	revise := func(a creativelibrary.AssetResult, y float64) creativelibrary.AssetResult {
		t.Helper()
		pose.Bones["hips"] = creativecontent.PoseBone{Position: []float64{0, y, 0}}
		return must[creativelibrary.AssetResult](t)(creativescene.SavePoseRevision(ctx, f.a, command(t, creativescene.SavePoseRevisionInput{
			AssetID: a.ID, ExpectedRevision: a.Revision, Pose: pose,
		})))
	}
	revisionState := func(revision string) string {
		return f.scalar(t, "SELECT state FROM creative_content_revisions WHERE id=$1", revision)
	}
	blobState := func() string { return f.scalar(t, "SELECT state FROM creative_blobs WHERE id=$1", blob.id) }

	second := revise(created, 1)
	if got := f.blobsOf(t, second.ContentRevisionID); len(got) != 1 || got[0].id != blob.id {
		t.Fatalf("new revision did not reuse the thumbnail: %+v", got)
	}
	f.collect(t, creativemedia.GCDelete)
	if revisionState(created.ContentRevisionID) != "deleted" || revisionState(second.ContentRevisionID) != "ready" || blobState() != "ready" {
		t.Fatal("the original revision should be collected while its thumbnail remains available")
	}

	if _, err := f.db.Exec(`INSERT INTO creative_revision_holds(id,account_id,content_revision_id,reason)
VALUES('pose-keep',$1,$2,'recovery')`, f.a.AccountID(), second.ContentRevisionID); err != nil {
		t.Fatal(err)
	}
	third := revise(second, 2)
	f.collect(t, creativemedia.GCDelete)
	if revisionState(second.ContentRevisionID) != "ready" || revisionState(third.ContentRevisionID) != "ready" || blobState() != "ready" {
		t.Fatal("GC collected a held pose revision or its shared thumbnail")
	}
	_ = must[creativelibrary.LibraryResult](t)(creativelibrary.Trash(ctx, f.a, command(t, creativelibrary.AssetVersion{ID: third.ID, Revision: third.Revision})))
	_ = must[creativelibrary.LibraryResult](t)(creativelibrary.Purge(ctx, f.a, command(t, creativelibrary.AssetVersion{ID: third.ID, Revision: third.Revision + 1})))
	f.collect(t, creativemedia.GCDelete)
	if revisionState(third.ContentRevisionID) != "deleted" || revisionState(second.ContentRevisionID) != "ready" || blobState() != "ready" {
		t.Fatal("purging the asset should leave the independent hold and thumbnail intact")
	}
	if _, err := f.db.Exec(`DELETE FROM creative_revision_holds WHERE id='pose-keep'`); err != nil {
		t.Fatal(err)
	}
	f.collect(t, creativemedia.GCDelete)
	if revisionState(second.ContentRevisionID) != "deleted" || blobState() != "deleting" {
		t.Fatal("the last hold should release the old pose and mark the blob for deletion")
	}
	var graceSeconds float64
	if err := f.db.QueryRow(`SELECT extract(epoch FROM delete_after-clock_timestamp()) FROM creative_blobs WHERE id=$1`, blob.id).Scan(&graceSeconds); err != nil ||
		graceSeconds < (23*time.Hour).Seconds() || graceSeconds > (24*time.Hour).Seconds() {
		t.Fatalf("booked blob grace seconds: %f, %v", graceSeconds, err)
	}
	f.collect(t, creativemedia.GCDelete)
	if _, err := f.local.StatVersion(ctx, blob.key, blob.version); err != nil {
		t.Fatalf("thumbnail disappeared during grace period: %v", err)
	}
	booked := f.storedBytes(t, f.a.AccountID())
	if booked < blob.size {
		t.Fatalf("thumbnail quota was released during grace: %d", booked)
	}
	if _, err := f.db.Exec(`UPDATE creative_blobs SET delete_after=clock_timestamp()-interval '1 second' WHERE id=$1`, blob.id); err != nil {
		t.Fatal(err)
	}
	f.collect(t, creativemedia.GCDelete)
	if _, err := f.local.StatVersion(ctx, blob.key, blob.version); !errors.Is(err, versionedfs.ErrNotFound) ||
		blobState() != "deleted" || f.storedBytes(t, f.a.AccountID()) != booked-blob.size {
		t.Fatalf("due thumbnail was not physically deleted and released: %v", err)
	}
}
