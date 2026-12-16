package creativeimagedoc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

type storageFault struct {
	versionedfs.Adapter
	creates                            atomic.Int32
	failSecond, failExact, failCurrent bool
}

var errInterrupted = errors.New("storage interrupted")

func (f *storageFault) InitMultipart(ctx context.Context, k, m string) (string, error) {
	if n := f.creates.Add(1); f.failSecond && n == 2 {
		return "", errInterrupted
	}
	return f.Adapter.InitMultipart(ctx, k, m)
}
func (f *storageFault) DeleteExact(ctx context.Context, k, v string) error {
	if f.failExact {
		f.failExact = false
		return errInterrupted
	}
	return f.Adapter.DeleteExact(ctx, k, v)
}
func (f *storageFault) DeleteCurrent(ctx context.Context, k string) error {
	if f.failCurrent {
		f.failCurrent = false
		return errInterrupted
	}
	return f.Adapter.DeleteCurrent(ctx, k)
}
func TestUploadFailuresConserveQuota(t *testing.T) {
	r := setupReplay(t)
	f := &storageFault{Adapter: r.mem, failSecond: true}
	cfg := creativemedia.DefaultConfig()
	svc, err := creativemedia.NewService(cfg, f, creativemedia.NewVerifier(cfg), []byte(strings.Repeat("x", 32)), "/media")
	if err != nil {
		t.Fatal(err)
	}
	r.service.Media = svc
	doc := r.doc(t)
	d, wire := tileWire(t, "r8", 4, 17)
	_, err = r.service.Create(t.Context(), r.scope, makeCommand(t, uploadRequest{doc, []TileUploadInput{d, d}}))
	if !errors.Is(err, errInterrupted) {
		t.Fatal("batch init", err)
	}
	if reserved, stored := r.balance(t); reserved != 0 || stored != 0 {
		t.Fatal("failed batch balance", reserved, stored)
	}
	var session, key string
	if err := r.db.QueryRow("SELECT multipart_id,staging_key FROM creative_image_tile_uploads WHERE multipart_id IS NOT NULL").Scan(&session, &key); err != nil {
		t.Fatal(err)
	}
	if _, err := r.mem.AuthorizePart(t.Context(), key, session, 1, time.Now()); err == nil {
		t.Fatal("failed batch left usable remote session")
	}
	start := r.start(t, doc, d, wire)
	c := makeCommand(t, CompleteRequest{[]string{start.UploadID}})
	f.failExact = true
	if _, err := r.service.Complete(t.Context(), r.scope, c); !errors.Is(err, errInterrupted) {
		t.Fatal("cleanup failure", err)
	}
	if reserved, stored := r.balance(t); reserved != 0 || stored != int64(len(wire)) {
		t.Fatal("lost settlement", reserved, stored)
	}
	v, err := r.service.Complete(t.Context(), r.scope, c)
	if err != nil {
		t.Fatal(err)
	}
	id := first(t, v).TileID
	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()-interval '1 minute'")
	r.gc(t)
	r.sql(t, "UPDATE creative_blobs SET delete_after=now()-interval '1 minute'")
	f.failCurrent = true
	if _, err := svc.CollectGarbage(t.Context(), r.scope, creativemedia.GCDelete); !errors.Is(err, errInterrupted) {
		t.Fatal("fault not observed", err)
	}
	if _, stored := r.balance(t); stored != int64(len(wire)) {
		t.Fatal("quota released before deletion")
	}
	r.sql(t, "UPDATE creative_blobs SET delete_after=now()-interval '1 minute'")
	if got := r.gc(t); got.ReleasedBytes != int64(len(wire)) {
		t.Fatal(got)
	}
	if got := r.gc(t); got.ReleasedBytes != 0 {
		t.Fatal("double free", got)
	}
	var state string
	if err := r.db.QueryRow("SELECT state FROM creative_image_tiles WHERE id=$1", id).Scan(&state); err != nil || state != "deleted" {
		t.Fatal("tile remains readable", state, err)
	}
	if r.mem.ObjectCount() != 0 {
		t.Fatal("objects leaked")
	}
}

func TestExpiryRecoversUnregisteredMultipart(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	d, _ := tileWire(t, "r8", 4, 17)
	var start TileResult
	err := r.scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(t.Context()); err != nil {
			return err
		}
		var err error
		start, err = r.service.prepareUpload(t.Context(), tx, doc, uuid.NewString(), 0, d)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var key string
	if err := r.db.QueryRow("SELECT staging_key FROM creative_image_tile_uploads WHERE id=$1", start.UploadID).Scan(&key); err != nil {
		t.Fatal(err)
	}
	session, err := r.mem.InitMultipart(t.Context(), key, "application/octet-stream")
	if err != nil {
		t.Fatal(err)
	}
	r.sql(t, "UPDATE creative_image_tile_uploads SET expires_at=now()-interval '1 minute'")
	r.gc(t)
	if _, err := r.mem.ListParts(t.Context(), key, session); err == nil {
		t.Fatal("unregistered session survived expiry")
	}
	if reserved, _ := r.balance(t); reserved != 0 {
		t.Fatalf("reserved %d", reserved)
	}
}

func TestHeldAndExpiredManifestOperations(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	id := r.upload(t, doc, "r8", 4, 11)
	in := ManifestInput{DocumentID: doc, Edge: 256, Format: "r8", Bounds: Bounds{Width: 4, Height: 4}, Put: []Slot{{Coordinate{0, 0}, id}}}
	root, err := CreateManifest(t.Context(), r.scope, in)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ReadManifests(t.Context(), r.other, []string{root}); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal("manifest outside account", err)
	}
	if _, err := r.service.Media.TileTickets(t.Context(), r.other, []string{id}); !errors.Is(err, creativecontent.ErrNotFound) {
		t.Fatal("tile outside account", err)
	}
	for _, edge := range []int{256, 512} {
		bad := in
		bad.Edge = edge
		bad.Bounds.Width = 5
		if _, err := CreateManifest(t.Context(), r.scope, bad); err == nil {
			t.Fatal("invalid edge accepted", edge)
		}
	}
	same, err := CreateManifest(t.Context(), r.scope, in)
	if err != nil || same != root {
		t.Fatal("root changed", same, err)
	}
	patch := in
	patch.Base = root
	patch.Put = nil
	patch.Remove = []Coordinate{{0, 0}}
	cleared, err := CreateManifest(t.Context(), r.scope, patch)
	if err != nil || cleared == root {
		t.Fatal("patch", err)
	}
	patch.Base = cleared
	patch.Remove = nil
	patch.Put = in.Put
	if restored, err := CreateManifest(t.Context(), r.scope, patch); err != nil || restored != root {
		t.Fatal("patch round trip", restored, err)
	}
	layer := exampleLayer(0)
	layer.Mask = &LayerMask{Root: root, Default: "white", Density: 1}
	// Release a waiting writer and a TTL sweep together. The unexpired tile can
	// be pinned by the writer while the collector is evaluating the account.
	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()+interval '5 minutes'")
	var wg sync.WaitGroup
	wg.Add(1)
	start := make(chan struct{})
	var gcErr error
	go func() {
		defer wg.Done()
		<-start
		_, gcErr = r.service.Media.CollectGarbage(t.Context(), r.scope, creativemedia.GCDelete)
	}()
	close(start)
	r.add(t, doc, []Layer{layer})
	wg.Wait()
	if gcErr != nil {
		t.Fatal(gcErr)
	}
	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()-interval '1 minute'")
	if r.gc(t).ReclaimableBlobs != 0 {
		t.Fatal("revision lost hold")
	}
	var state string
	if err := r.db.QueryRow("SELECT state FROM creative_image_tiles WHERE id=$1", id).Scan(&state); err != nil || state != "ready" {
		t.Fatal(state, err)
	}
	// An orphan manifest cannot revive an expired tile on commit.
	orphan := r.upload(t, doc, "rgba8", 4, 33)
	orphanIn := in
	orphanIn.Format = "rgba8"
	orphanIn.Put = []Slot{{Coordinate{0, 0}, orphan}}
	orphanRoot, err := CreateManifest(t.Context(), r.scope, orphanIn)
	if err != nil {
		t.Fatal(err)
	}
	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()-interval '1 minute' WHERE id=$1", orphan)
	err = r.command(t, doc, map[string]string{"layer:" + layer.ID + ":pixels": "2"}, "", map[string]any{"op": "set_layer_pixels", "id": layer.ID, "pixel_bounds": orphanIn.Bounds, "manifest_root_id": orphanRoot})
	if !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal("expired orphan was accepted", err)
	}
}

// Invert completion order and repeat a hash within one request. Each returned
// id must still match its input slot, including after idempotent replay.
func TestBatchedTileSettlementKeepsOrderAndQuota(t *testing.T) {
	r := setupReplay(t)
	ctx := t.Context()
	doc := r.doc(t)
	firstInput, firstWire := tileWire(t, "rgba8", 16, 53)
	secondInput, secondWire := tileWire(t, "rgba8", 16, 97)
	v, err := r.service.Create(ctx, r.scope, makeCommand(t, uploadRequest{
		doc, []TileUploadInput{firstInput, secondInput, firstInput},
	}))
	if err != nil {
		t.Fatal(err)
	}
	var batch tileBatch
	if err := json.Unmarshal(v.Outcome.Response, &batch); err != nil || len(batch.Items) != 3 {
		t.Fatalf("create: %s: %v", v.Outcome.Response, err)
	}
	var ids []string
	for i, wire := range [][]byte{firstWire, secondWire, firstWire} {
		id := batch.Items[i].UploadID
		var key, session string
		if err := r.db.QueryRow("SELECT staging_key,multipart_id FROM creative_image_tile_uploads WHERE id=$1", id).Scan(&key, &session); err != nil {
			t.Fatal(err)
		}
		if _, err := r.mem.WritePart(ctx, key, session, 1, bytes.NewReader(wire), maxTileBytes); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	order := []string{ids[1], ids[2], ids[0]}
	cmd := makeCommand(t, CompleteRequest{order})
	var previous []byte
	for range 2 {
		v, err := r.service.Complete(ctx, r.scope, cmd)
		if err != nil {
			t.Fatal(err)
		}
		var result tileBatch
		if err := json.Unmarshal(v.Outcome.Response, &result); err != nil || len(result.Items) != len(order) {
			t.Fatalf("complete: %s: %v", v.Outcome.Response, err)
		}
		for i, item := range result.Items {
			if item.UploadID != order[i] || item.TileID == "" {
				t.Fatalf("slot %d: %+v", i, item)
			}
		}
		if result.Items[0].TileID == result.Items[1].TileID || result.Items[1].TileID != result.Items[2].TileID {
			t.Fatal("incorrect duplicate settlement", result.Items)
		}
		if previous != nil && !bytes.Equal(previous, v.Outcome.Response) {
			t.Fatal("replayed batch differs")
		}
		previous = v.Outcome.Response
		if held, stored := r.balance(t); held != 0 || stored != int64(len(firstWire)+len(secondWire)) {
			t.Fatal("batch quota", held, stored)
		}
	}
}

func TestTileBatchOverlapsWorkAndDrainsOnError(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var started, finished atomic.Int32
	ready := make(chan struct{})
	err := runTileBatch(ctx, tileBatchConcurrency, func(i int) error {
		defer finished.Add(1)
		if started.Add(1) == tileBatchConcurrency {
			close(ready)
		}
		select {
		case <-ready:
			if i == 0 {
				return errInterrupted
			}
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	})
	if !errors.Is(err, errInterrupted) || finished.Load() != tileBatchConcurrency {
		t.Fatalf("finished %d, error %v", finished.Load(), err)
	}
}
