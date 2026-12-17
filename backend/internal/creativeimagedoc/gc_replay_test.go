package creativeimagedoc

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs/versionedfstest"
)

func TestMain(m *testing.M) { storetest.Main(m, store.MigrateUp) }

type replay struct {
	scope   store.AccountScope
	other   store.AccountScope
	db      *sql.DB
	service TileUploads
	mem     *versionedfstest.Memory
}

func setupReplay(t *testing.T) replay {
	t.Helper()
	url := storetest.NewURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	_, err = db.Exec("INSERT INTO accounts(id,password_hash,status) VALUES('tile-a','test','active'),('tile-b','test','active')")
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	cfg := creativemedia.DefaultConfig()
	mem := versionedfstest.NewMemory("local")
	media, err := creativemedia.NewService(cfg, mem, creativemedia.NewVerifier(cfg), bytes.Repeat([]byte{1}, 32), "/media")
	if err != nil {
		t.Fatal(err)
	}
	return replay{scope: st.ScopeFor(auth.AccountContext{AccountID: "tile-a"}), other: st.ScopeFor(auth.AccountContext{AccountID: "tile-b"}), db: db, service: TileUploads{media}, mem: mem}
}
func (r replay) doc(t *testing.T) string {
	t.Helper()
	var doc creativedocument.Document
	err := r.scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		doc, err = creativedocument.CreateInTx(t.Context(), tx, imageType{}, "8K", json.RawMessage(`{"canvas":{"width":8192,"height":8192}}`), creativedocument.Photographer)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return doc.ID
}
func makeCommand(t *testing.T, payload any) creativeops.Command {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return creativeops.Command{OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}
}
func tileWire(t *testing.T, format string, edge int, fill byte) (TileUploadInput, []byte) {
	t.Helper()
	d := TileDescriptor{Format: format, Width: edge, Height: edge}
	_, ch := d.channels()
	return pixelWire(t, d, bytes.Repeat([]byte{fill}, ch*edge*edge))
}
func pixelWire(t *testing.T, d TileDescriptor, raw []byte) (TileUploadInput, []byte) {
	t.Helper()
	code, _ := d.channels()
	d.Hash = fmt.Sprintf("%x", sha256.Sum256(raw))
	var b bytes.Buffer
	w := zlib.NewWriter(&b)
	if _, err := w.Write(raw); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	header := make([]byte, 24)
	copy(header, "LTI1")
	header[4], header[5], header[6] = 1, code, 1
	le := binary.LittleEndian
	le.PutUint16(header[8:], uint16(d.Width))
	le.PutUint16(header[10:], uint16(d.Height))
	le.PutUint32(header[12:], uint32(len(raw)))
	le.PutUint32(header[16:], uint32(b.Len()))
	le.PutUint32(header[20:], crc32.ChecksumIEEE(header[:20]))
	wire := append(header, b.Bytes()...)
	return TileUploadInput{d, len(wire)}, wire
}
func first(t *testing.T, r creativeops.Receipt) TileResult {
	t.Helper()
	var b tileBatch
	if err := json.Unmarshal(r.Outcome.Response, &b); err != nil || len(b.Items) != 1 {
		t.Fatalf("response %s: %v", r.Outcome.Response, err)
	}
	return b.Items[0]
}
func (r replay) start(t *testing.T, doc string, d TileUploadInput, wire []byte) TileResult {
	t.Helper()
	receipt, err := r.service.Create(t.Context(), r.scope, makeCommand(t, uploadRequest{doc, []TileUploadInput{d}}))
	if err != nil {
		t.Fatal(err)
	}
	res := first(t, receipt)
	if res.TileID != "" {
		return res
	}
	var key, session string
	if err = r.db.QueryRow("SELECT staging_key,multipart_id FROM creative_image_tile_uploads WHERE id=$1", res.UploadID).Scan(&key, &session); err != nil {
		t.Fatal(err)
	}
	if _, err = r.mem.WritePart(t.Context(), key, session, 1, bytes.NewReader(wire), maxTileBytes); err != nil {
		t.Fatal(err)
	}
	return res
}
func (r replay) upload(t *testing.T, doc, format string, edge int, fill byte) string {
	t.Helper()
	d, wire := tileWire(t, format, edge, fill)
	start := r.start(t, doc, d, wire)
	if start.TileID != "" {
		return start.TileID
	}
	res, err := r.service.Complete(t.Context(), r.scope, makeCommand(t, CompleteRequest{[]string{start.UploadID}}))
	if err != nil {
		t.Fatal(err)
	}
	return first(t, res).TileID
}
func (r replay) root(t *testing.T, doc, format string, edge int, fill byte) string {
	t.Helper()
	id := r.upload(t, doc, format, edge, fill)
	in := ManifestInput{DocumentID: doc, Edge: edge, Bounds: Bounds{Width: 8192, Height: 8192}, Format: format}
	for y := 0; y < 8192/edge; y++ {
		for x := 0; x < 8192/edge; x++ {
			in.Put = append(in.Put, Slot{Coordinate{x, y}, id})
		}
	}
	root, err := CreateManifest(t.Context(), r.scope, in)
	if err != nil {
		t.Fatal(err)
	}
	return root
}
func (r replay) command(t *testing.T, doc string, expected map[string]string, rev string, op any) error {
	t.Helper()
	p := map[string]any{"document_id": doc, "operations": []any{op}}
	if expected != nil {
		p["expected"] = expected
	}
	if rev != "" {
		p["expected_revision"] = rev
	}
	_, err := creativedocument.CommandAs(t.Context(), r.scope, creativedocument.Photographer, makeCommand(t, p))
	return err
}
func (r replay) add(t *testing.T, doc string, layers []Layer) {
	t.Helper()
	if err := r.command(t, doc, map[string]string{"layers": "1"}, "", map[string]any{"op": "add_layers", "layers": layers}); err != nil {
		t.Fatal(err)
	}
}
func TestDenseRestoreAndSharedPurge(t *testing.T) {
	for _, edge := range []int{512, 256} {
		t.Run(fmt.Sprint(edge), func(t *testing.T) {
			r := setupReplay(t)
			a, b := r.doc(t), r.doc(t)
			root, mask := r.root(t, a, "rgba8", edge, 127), r.root(t, a, "r8", edge, 127)
			layers := make([]Layer, 20)
			for i := range layers {
				layers[i] = Layer{ID: fmt.Sprintf("lyr_%021d", i), Kind: "pixel", Name: "layer", Order: i, Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Bounds: Bounds{Width: 8192, Height: 8192}, Root: root, Mask: &LayerMask{Root: mask, Default: "white", Enabled: true, Density: 1}}
			}
			layers[1].Root = r.root(t, a, "rgba8", edge, 23)
			r.add(t, a, layers)
			if edge == 256 {
				extra := layers[0]
				extra.ID = fmt.Sprintf("lyr_%021d", 20)
				extra.Order = 20
				err := r.command(t, a, map[string]string{"layers": "2"}, "", map[string]any{"op": "add_layers", "layers": []Layer{extra}})
				if !errors.Is(err, creativedocument.ErrSizeLimit) {
					t.Fatalf("slot ceiling: %v", err)
				}
			}
			r.add(t, b, layers[:1])
			k := "layer:" + layers[0].ID + ":pixels"
			wrong := map[string]any{"op": "set_layer_pixels", "id": layers[0].ID, "manifest_root_id": mask, "pixel_bounds": layers[0].Bounds}
			if err := r.command(t, a, map[string]string{k: "2"}, "", wrong); !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("wrong format accepted: %v", err)
			}
			clear := map[string]any{"op": "set_layer_pixels", "id": layers[0].ID, "pixel_bounds": Bounds{}}
			if err := r.command(t, a, map[string]string{k: "1"}, "", clear); !errors.Is(err, creativedocument.ErrConflict) {
				t.Fatalf("stale write: %v", err)
			}
			if err := r.command(t, a, map[string]string{k: "2"}, "", clear); err != nil {
				t.Fatal(err)
			}
			if err := r.command(t, a, nil, "3", map[string]any{"op": "restore", "revision": "2"}); err != nil {
				t.Fatal(err)
			}
			const slots = `SELECT dm.face,dm.manifest_id,mt.tx,mt.ty,mt.tile_id FROM creative_image_document_manifests dm JOIN creative_image_manifest_tiles mt USING (account_id,manifest_id) WHERE dm.account_id='tile-a' AND dm.document_id=$1 AND dm.revision=`
			var count int
			if err := r.db.QueryRow("SELECT count(*) FROM ("+slots+"4) q", a).Scan(&count); err != nil || count != 40*(8192/edge)*(8192/edge) {
				t.Fatalf("restored slots %d: %v", count, err)
			}
			for _, pair := range [][2]string{{"2", "4"}, {"4", "2"}} {
				if err := r.db.QueryRow("SELECT count(*) FROM ("+slots+pair[0]+" EXCEPT ALL "+slots+pair[1]+") q", a).Scan(&count); err != nil || count != 0 {
					t.Fatalf("slot mismatch %d %v", count, err)
				}
			}
			r.checkSharedPurge(t, a, b, edge)
		})
	}
}
func (r replay) checkSharedPurge(t *testing.T, a, b string, edge int) {
	t.Helper()
	_, private := tileWire(t, "rgba8", edge, 23)
	_, pixels := tileWire(t, "rgba8", edge, 127)
	_, mask := tileWire(t, "r8", edge, 127)
	sharedBytes := int64(len(pixels) + len(mask))
	privateBytes := int64(len(private))

	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()-interval '1 day'")
	r.checkBalance(t, sharedBytes+privateBytes)
	r.trashAndPurge(t, a, 3)
	r.collectBlobs(t, 1, privateBytes)
	r.checkBalance(t, sharedBytes)
	r.checkSharedDocument(t, b, edge, pixels, mask)

	// Simulate expiry of the read pins acquired while opening B's objects.
	r.sql(t, "UPDATE creative_blob_read_pins SET expires_at=now()-interval '1 minute'")
	r.trashAndPurge(t, b, 2)
	r.collectBlobs(t, 2, sharedBytes)
	r.checkBalance(t, 0)
	if report := r.gc(t); report.ReclaimableBlobs != 0 || report.DeletedBlobs != 0 || report.ReleasedBytes != 0 {
		t.Fatalf("GC after final release: %+v", report)
	}
	r.checkBalance(t, 0)
}

func (r replay) trashAndPurge(t *testing.T, id string, held int) {
	t.Helper()
	call := func(f func(context.Context, store.AccountScope, creativeops.Command) (creativeops.Receipt, error)) {
		_, err := f(t.Context(), r.scope, makeCommand(t, map[string]string{"document_id": id}))
		if err != nil {
			t.Fatal(err)
		}
	}
	checkHolds := func() {
		var n int
		if err := r.db.QueryRow("SELECT count(*) FROM creative_image_tiles WHERE "+historicalTile, "tile-a").Scan(&n); err != nil || n != held {
			t.Fatalf("history holds %d, want %d: %v", n, held, err)
		}
	}
	call(creativedocument.Trash)
	checkHolds()
	call(creativedocument.Untrash)
	checkHolds()
	call(creativedocument.Trash)
	call(creativedocument.Purge)
}

func (r replay) collectBlobs(t *testing.T, count, size int64) {
	t.Helper()
	if report := r.gc(t); report.ReclaimableBlobs != count || report.DeletedBlobs != 0 || report.ReleasedBytes != 0 {
		t.Fatalf("GC mark: %+v, want %d reclaimable blobs", report, count)
	}
	r.sql(t, "UPDATE creative_blobs SET delete_after=now()-interval '1 second' WHERE state='deleting'")
	if report := r.gc(t); report.DeletedBlobs != count || report.ReleasedBytes != size {
		t.Fatalf("GC sweep: %+v, want %d blobs and %d bytes", report, count, size)
	}
}

func (r replay) checkBalance(t *testing.T, want int64) {
	t.Helper()
	if reserved, stored := r.balance(t); reserved != 0 || stored != want {
		t.Fatalf("quota reserved=%d stored=%d, want 0/%d", reserved, stored, want)
	}
}

func (r replay) checkSharedDocument(t *testing.T, id string, edge int, pixels, mask []byte) {
	t.Helper()
	raw, err := creativedocument.Read(t.Context(), r.scope, id)
	if err != nil {
		t.Fatal(err)
	}
	var view struct {
		Image DocumentState `json:"image"`
	}
	if err := json.Unmarshal(raw, &view); err != nil || len(view.Image.Layers) != 1 || view.Image.Layers[0].Mask == nil {
		t.Fatalf("surviving document missing pixel layer or mask: %v", err)
	}
	layer := view.Image.Layers[0]
	roots := []string{layer.Root, layer.Mask.Root}
	manifests, err := ReadManifests(t.Context(), r.scope, roots)
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range [][]byte{pixels, mask} {
		slots := manifests[roots[i]].Tiles
		if len(slots) != (8192/edge)*(8192/edge) {
			t.Fatalf("surviving manifest %s has %d slots", roots[i], len(slots))
		}
		tile := slots[0].TileID
		for _, slot := range slots {
			if slot.TileID != tile {
				t.Fatalf("surviving manifest %s has unexpected tile %s", roots[i], slot.TileID)
			}
		}
		r.checkTileBytes(t, tile, want)
	}
}

func (r replay) checkTileBytes(t *testing.T, id string, want []byte) {
	t.Helper()
	tickets, err := r.service.Media.TileTickets(t.Context(), r.scope, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(tickets[0].URL)
	if err != nil {
		t.Fatal(err)
	}
	stream, _, err := r.service.Media.OpenTile(t.Context(), func(string) store.AccountScope { return r.scope }, id, u.Query().Get("ticket"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stream.Body.Close() }()
	got, err := io.ReadAll(stream.Body)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("surviving tile %s bytes differ: %v", id, err)
	}
}

func (r replay) sql(t *testing.T, query string, args ...any) {
	t.Helper()
	if _, err := r.db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}
func (r replay) balance(t *testing.T) (int64, int64) {
	t.Helper()
	var reserved, stored int64
	if err := r.db.QueryRow("SELECT reserved_bytes,stored_bytes FROM creative_media_quotas WHERE account_id='tile-a'").Scan(&reserved, &stored); err != nil {
		t.Fatal(err)
	}
	return reserved, stored
}
func (r replay) gc(t *testing.T) creativemedia.GCReport {
	t.Helper()
	report, err := r.service.Media.CollectGarbage(t.Context(), r.scope, creativemedia.GCDelete)
	if err != nil {
		t.Fatal(err)
	}
	return report
}

func TestConcurrentSettlementAndReplay(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	d, wire := tileWire(t, "rgba8", 8, 75)
	a, b := r.start(t, doc, d, wire), r.start(t, doc, d, wire)
	type outcome struct {
		receipt creativeops.Receipt
		err     error
	}
	cmd := []creativeops.Command{makeCommand(t, CompleteRequest{[]string{a.UploadID}}), makeCommand(t, CompleteRequest{[]string{b.UploadID}})}
	results := make(chan outcome, 2)
	for _, c := range cmd {
		go func() { receipt, err := r.service.Complete(t.Context(), r.scope, c); results <- outcome{receipt, err} }()
	}
	winner := ""
	for range 2 {
		v := <-results
		if v.err != nil {
			t.Fatal(v.err)
		}
		id := first(t, v.receipt).TileID
		if winner != "" && winner != id {
			t.Fatal("two winners")
		}
		winner = id
	}
	for _, c := range cmd {
		v, err := r.service.Complete(t.Context(), r.scope, c)
		if err != nil || first(t, v).TileID != winner {
			t.Fatal("replay differs", err)
		}
	}
	if reserved, stored := r.balance(t); reserved != 0 || stored != int64(len(wire)) {
		t.Fatalf("balance %d/%d", reserved, stored)
	}
}
func TestTileLeaseLookupAndReadPin(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	d, wire := tileWire(t, "r8", 4, 4)
	id := r.upload(t, doc, "r8", 4, 4)
	status := func(want string) {
		items, err := LookupTiles(t.Context(), r.scope, doc, []TileDescriptor{d.TileDescriptor})
		if err != nil || len(items) != 1 || items[0].Status != want {
			t.Fatalf("lookup %v: %v", items, err)
		}
	}
	status("ready")
	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()+interval '1 minute'")
	status("missing")
	if r.start(t, doc, d, wire).TileID != id {
		t.Fatal("near-expiry tile was duplicated")
	}
	status("ready")
	tickets, err := r.service.Media.TileTickets(t.Context(), r.scope, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(tickets[0].URL)
	if err != nil {
		t.Fatal(err)
	}
	factory := func(a string) store.AccountScope {
		if a != "tile-a" {
			t.Fatalf("wrong account %q", a)
		}
		return r.scope
	}
	stream, _, err := r.service.Media.OpenTile(t.Context(), factory, id, u.Query().Get("ticket"))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if err != nil || !bytes.Equal(raw, wire) {
		t.Fatal("fixed version read failed", err)
	}
	if stream.CacheControl(tickets[0].Expires.Add(-5*time.Second)) != "private, max-age=5, immutable" || stream.CacheControl(tickets[0].Expires) != "private, no-store" {
		t.Fatal("cache crossed ticket expiry")
	}
	if _, _, err := r.service.Media.OpenTile(t.Context(), factory, id+"x", u.Query().Get("ticket")); !errors.Is(err, creativemedia.ErrTicket) {
		t.Fatal(err)
	}
	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()-interval '1 minute'")
	status("missing")
	fresh := r.start(t, doc, d, wire)
	if fresh.UploadID == "" || fresh.TileID != "" {
		t.Fatal("expired tile reused")
	}
	r.gc(t)
	var state string
	if err := r.db.QueryRow("SELECT b.state FROM creative_blobs b JOIN creative_image_tiles t ON t.blob_id=b.id WHERE t.id=$1", id).Scan(&state); err != nil || state != "ready" {
		t.Fatalf("active read pin: %s %v", state, err)
	}
	r.sql(t, "UPDATE creative_blob_read_pins SET expires_at=now()-interval '1 minute'")
	r.gc(t)
	if res, err := r.service.Complete(t.Context(), r.scope, makeCommand(t, CompleteRequest{[]string{fresh.UploadID}})); err != nil || first(t, res).TileID == id {
		t.Fatal("retired key won settlement", err)
	}
}
func TestInterruptedCompletionAndExpiredUploads(t *testing.T) {
	for _, point := range []string{"created", "uploading", "verifying", "finalized", "published"} {
		t.Run(point, func(t *testing.T) {
			r := setupReplay(t)
			doc := r.doc(t)
			d, wire := tileWire(t, "r8", 4, 5)
			if point == "created" {
				err := r.scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
					if err := tx.LockCreativeWrite(t.Context()); err != nil {
						return err
					}
					_, err := r.service.prepareUpload(t.Context(), tx, doc, uuid.NewString(), 0, d)
					return err
				})
				if err != nil {
					t.Fatal(err)
				}
			} else {
				start := r.start(t, doc, d, wire)
				if point != "uploading" {
					u, err := r.service.claim(t.Context(), r.scope, start.UploadID)
					if err != nil {
						t.Fatal(err)
					}
					if point == "finalized" || point == "published" {
						_, err = r.service.recoverStaging(t.Context(), u)
						if err != nil {
							t.Fatal(err)
						}
						if point == "published" {
							if _, err := r.service.publish(t.Context(), r.scope.AccountID(), u, wire); err != nil {
								t.Fatal(err)
							}
						}
						c := makeCommand(t, CompleteRequest{[]string{start.UploadID}})
						v, err := r.service.Complete(t.Context(), r.scope, c)
						if err != nil || first(t, v).TileID == "" {
							t.Fatal("recovery", err)
						}
						if reserved, stored := r.balance(t); reserved != 0 || stored != int64(len(wire)) {
							t.Fatal("recovery balance", reserved, stored)
						}
						return
					}
				}
			}
			r.sql(t, "UPDATE creative_image_tile_uploads SET expires_at=now()-interval '1 minute'")
			r.gc(t)
			r.gc(t)
			if reserved, stored := r.balance(t); reserved != 0 || stored != 0 {
				t.Fatal("expired balance", reserved, stored)
			}
		})
	}
}

func TestSampledRevisionHoldsOnlyItsImmutableSource(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	root := r.root(t, doc, "rgba8", 512, 127)
	layer := exampleLayer(0)
	layer.Root, layer.Bounds = root, Bounds{Width: 4096, Height: 4096}
	layer.Source = &TransformSource{Root: root, Bounds: Bounds{Width: 8192, Height: 8192}, ScaleX: .5, ScaleY: .5, Sampling: &Sampling{Left: 2048, Top: 2048}}
	r.add(t, doc, []Layer{layer})
	var n int
	var face, held string
	err := r.db.QueryRow("SELECT count(*),min(face),min(manifest_id) FROM creative_image_document_manifests WHERE account_id='tile-a' AND document_id=$1 AND revision=2", doc).Scan(&n, &face, &held)
	if err != nil || n != 1 || face != "layer:"+layer.ID+":source" || held != root {
		t.Fatalf("source holds: %d %s %s %v", n, face, held, err)
	}
}
