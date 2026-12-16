package creativemedia_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/planningmedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func TestMain(m *testing.M) { storetest.Main(m, store.MigrateUp) }

type fixture struct {
	url     string
	store   *store.Store
	db      *sql.DB
	a, b    store.AccountScope
	svc     *creativemedia.Service
	runtime jobs.Runtime
	parts   *httptest.Server
	cfg     creativemedia.Config
	local   versionedfs.Adapter
	key     []byte
}

func setup(t *testing.T) *fixture {
	t.Helper()
	return setupWithConfig(t, nil)
}

func setupWithConfig(t *testing.T, configure func(*creativemedia.Config)) *fixture {
	t.Helper()
	url := storetest.NewURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err = db.Exec(`INSERT INTO accounts(id,password_hash,status) VALUES ('media-a','test','active'),('media-b','test','active')`); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	if err = st.MigrateCreativeJobs(t.Context()); err != nil {
		t.Fatal(err)
	}
	cfg := creativemedia.DefaultConfig()
	cfg.PartSize = 4096
	cfg.ImageMaxBytes = 4 << 20
	cfg.MaxParts = 2000
	cfg.QuotaLimitBytes = 2 << 20
	if configure != nil {
		configure(&cfg)
	}
	key := bytes.Repeat([]byte{7}, 32)
	f := &fixture{url: url, db: db, cfg: cfg, store: st}
	var svc *creativemedia.Service
	f.parts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := svc.WriteLocalPart(r.Context(), r.URL.Query().Get("token"), r.Body); err != nil {
			http.Error(w, err.Error(), http.StatusForbidden)
			return
		}
		w.WriteHeader(200)
	}))
	t.Cleanup(f.parts.Close)
	root := filepath.Join(t.TempDir(), "media")
	signer, err := creativemedia.NewPartSigner(key, f.parts.URL+"/part")
	if err != nil {
		t.Fatal(err)
	}
	local, err := versionedfs.NewLocal(root, signer)
	if err != nil {
		t.Fatal(err)
	}
	svc, err = creativemedia.NewService(cfg, local, creativemedia.NewVerifier(cfg), key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	runtime, err := st.NewJobRuntime(svc.Handlers(), slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	svc.SetRuntime(runtime)
	f.svc, f.runtime, f.local, f.key = svc, runtime, local, key
	f.a = st.ScopeFor(auth.AccountContext{AccountID: "media-a"})
	f.b = st.ScopeFor(auth.AccountContext{AccountID: "media-b"})
	return f
}

func command(t *testing.T, in any) creativeops.Command {
	t.Helper()
	raw, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	return creativeops.Command{OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}
}
func decode[T any](t *testing.T, r creativeops.Receipt, err error) T {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	var v T
	if err = json.Unmarshal(r.Outcome.Response, &v); err != nil {
		t.Fatal(err)
	}
	return v
}
func must[T any](t *testing.T) func(creativeops.Receipt, error) T {
	return func(r creativeops.Receipt, err error) T { return decode[T](t, r, err) }
}
func sample(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}
func rights() creativecontent.RightsDeclarationInput {
	return creativecontent.RightsDeclarationInput{SourceClass: planningmedia.SourcePhotographerOwned, RightsBasis: planningmedia.RightsOwnershipAttested}
}

// drain runs every queued creative job exactly like the worker process would.
func (f *fixture) drain(t *testing.T, scope store.AccountScope) {
	t.Helper()
	for range 20 {
		rows, err := f.db.Query(`SELECT id,args FROM creative_jobs.river_job WHERE state='available' ORDER BY id`)
		if err != nil {
			t.Fatal(err)
		}
		type queued struct {
			id   int64
			args []byte
		}
		var pending []queued
		for rows.Next() {
			var q queued
			if err := rows.Scan(&q.id, &q.args); err != nil {
				t.Fatal(err)
			}
			pending = append(pending, q)
		}
		_ = rows.Close()
		if len(pending) == 0 {
			return
		}
		for _, q := range pending {
			var envelope struct {
				Request jobs.Request `json:"request"`
			}
			if err := json.Unmarshal(q.args, &envelope); err != nil {
				t.Fatal(err)
			}
			var handler func(context.Context, store.AccountScope, jobs.Request) error
			for _, h := range f.svc.Handlers() {
				if h.Kind == envelope.Request.Kind {
					handler = h.Work
				}
			}
			if handler == nil {
				t.Fatalf("no handler for %s", envelope.Request.Kind)
			}
			if err := handler(t.Context(), scope, envelope.Request); err != nil {
				t.Fatalf("%s: %v", envelope.Request.Kind, err)
			}
			if _, err := f.db.Exec(`UPDATE creative_jobs.river_job SET state='completed',finalized_at=now() WHERE id=$1`, q.id); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Fatal("queue did not drain")
}

// uploadFile drives the client protocol: create → poll → sign parts → PUT → complete.
func (f *fixture) uploadFile(t *testing.T, scope store.AccountScope, name, mime, kind string, body []byte, target creativemedia.Target) creativemedia.UploadView {
	t.Helper()
	return f.uploadInput(t, scope, creativemedia.CreateUploadInput{FileName: name, Kind: kind, Mime: mime, Size: int64(len(body)), Rights: rights(), Target: target}, body)
}
func (f *fixture) uploadInput(t *testing.T, scope store.AccountScope, input creativemedia.CreateUploadInput, body []byte) creativemedia.UploadView {
	t.Helper()
	accepted := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), scope, command(t, input)))
	if accepted.State != "created" {
		t.Fatalf("accepted %+v", accepted)
	}
	f.drain(t, scope)
	view, err := f.svc.GetUpload(t.Context(), scope, accepted.ID)
	if err != nil || view.State != "uploading" {
		t.Fatalf("after init %+v %v", view, err)
	}
	numbers := []int{}
	for i := 1; i <= view.PartCount; i++ {
		numbers = append(numbers, i)
	}
	authorized, err := f.svc.AuthorizeParts(t.Context(), scope, view.ID, numbers)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range authorized.Parts {
		start := int64(p.Number-1) * view.PartSize
		end := min(start+view.PartSize, int64(len(body)))
		req, _ := http.NewRequest(p.Method, p.URL, bytes.NewReader(body[start:end]))
		for k, v := range p.Headers {
			req.Header.Set(k, v)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, res.Body)
		_ = res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("part %d: %d", p.Number, res.StatusCode)
		}
	}
	completed := must[creativemedia.UploadView](t)(f.svc.CompleteUpload(t.Context(), scope, command(t, creativemedia.CompleteUploadInput{UploadID: view.ID, ExpectedRevision: view.Revision})))
	if completed.IOPhase != "completing" {
		t.Fatalf("complete %+v", completed)
	}
	f.drain(t, scope)
	view, err = f.svc.GetUpload(t.Context(), scope, accepted.ID)
	if err != nil {
		t.Fatal(err)
	}
	return view
}
func project(t *testing.T, scope store.AccountScope) creativecanvas.ProjectResult {
	t.Helper()
	r, err := creativecanvas.CreateProject(t.Context(), scope, command(t, creativecanvas.CreateProjectInput{Name: "媒体项目"}))
	if err != nil {
		t.Fatal(err)
	}
	var p creativecanvas.ProjectResult
	if err := json.Unmarshal(r.Outcome.Response, &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestImageUploadPublishesAssetAndCanvasNodeRoundTrip(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	view := f.uploadFile(t, f.a, "窗边.png", "image/png", "image", png, creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "窗边自然光", NewTags: []creativelibrary.NewTag{{ClientKey: "k", Name: "自然光", Color: "#ABCDEF"}}}})
	if view.State != "ready" || view.Publication == nil || view.Publication.Kind != "asset" || view.Binding == nil || view.Binding.Status != "applied" {
		t.Fatalf("publication %+v", view)
	}
	var blobID, handoff, reserved string
	if err := f.db.QueryRow(`SELECT COALESCE(blob_id,''),COALESCE(handed_off_at::text,''),reserved_bytes::text FROM creative_uploads WHERE id=$1`, view.ID).Scan(&blobID, &handoff, &reserved); err != nil || blobID != "" || handoff == "" || reserved != "0" {
		t.Fatalf("handoff blob=%q handoff=%q reserved=%s %v", blobID, handoff, reserved, err)
	}
	var stored, reservedTotal int64
	if err := f.db.QueryRow(`SELECT stored_bytes,reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&stored, &reservedTotal); err != nil || stored != int64(len(png)) || reservedTotal != 0 {
		t.Fatalf("quota stored=%d reserved=%d %v", stored, reservedTotal, err)
	}
	asset, err := creativelibrary.GetAsset(t.Context(), f.a, view.Publication.ID)
	if err != nil || asset.Kind != "image" || asset.Content == nil || len(asset.Content.Media) != 1 || asset.Content.Media[0].Mime != "image/png" || *asset.Content.Media[0].Width != 64 || len(asset.TagIDs) != 1 {
		t.Fatalf("asset %+v %v", asset, err)
	}
	if _, err := creativelibrary.GetAsset(t.Context(), f.b, view.Publication.ID); !errors.Is(err, creativelibrary.ErrNotFound) {
		t.Fatal("cross-account asset visible", err)
	}
	page, err := creativelibrary.SearchAssets(t.Context(), f.a, creativelibrary.Search{Kind: "image", Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("kind filter %+v %v", page, err)
	}
	// Drag the asset into a canvas: the node references the same revision.
	p := project(t, f.a)
	nodeID := "cwnode_" + uuid.NewString()
	if _, err := creativecanvas.AddNode(t.Context(), f.a, command(t, creativecanvas.AddNodeInput{CanvasID: p.CanvasID, NodeID: nodeID, TypeKey: "core.image", ExpectedTopologyRevision: 1, X: 10, Y: 20, Asset: &creativelibrary.AssetReference{ID: asset.ID, Revision: asset.Revision, ContentRevisionID: asset.ContentRevisionID}})); err != nil {
		t.Fatal(err)
	}
	canvas, err := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if err != nil || len(canvas.Nodes) != 1 || canvas.Nodes[0].Content == nil || len(canvas.Nodes[0].Content.Media) != 1 || *canvas.Nodes[0].ContentRevisionID != asset.ContentRevisionID {
		t.Fatalf("canvas %+v %v", canvas, err)
	}
	// Replace the node's media by uploading directly to the node.
	jpg := sample(t, "sample.jpg")
	replaced := f.uploadFile(t, f.a, "替换.jpg", "image/jpeg", "image", jpg, creativemedia.Target{Kind: "node", Node: &creativemedia.NodeTarget{CanvasID: p.CanvasID, NodeID: nodeID, ExpectedDataRevision: canvas.Nodes[0].DataRevision}})
	if replaced.State != "ready" || replaced.Publication == nil || replaced.Publication.Kind != "node" {
		t.Fatalf("node publication %+v", replaced)
	}
	after, err := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if err != nil || *after.Nodes[0].ContentRevisionID == asset.ContentRevisionID || after.Nodes[0].Content.Media[0].Mime != "image/jpeg" || after.Nodes[0].DataRevision != canvas.Nodes[0].DataRevision+1 {
		t.Fatalf("replaced canvas %+v %v", after, err)
	}
	// Both pieces of media a person put into the node stay in its versions, so a
	// later generation on the node cannot make either disappear.
	versions, err := creativecanvas.ListNodeVersions(t.Context(), f.a, p.CanvasID, nodeID)
	// Newest first.
	if err != nil || len(versions.Items) != 2 || versions.Items[1].Origin != "asset" || versions.Items[1].ContentRevisionID != asset.ContentRevisionID ||
		versions.Items[0].Origin != "upload" || versions.SelectedVersionID == nil || *versions.SelectedVersionID != versions.Items[0].ID {
		t.Fatalf("versions %+v %v", versions, err)
	}
	original, err := creativelibrary.GetAsset(t.Context(), f.a, asset.ID)
	if err != nil || original.ContentRevisionID != asset.ContentRevisionID {
		t.Fatal("asset changed by node replacement", err)
	}
	// Undo of the binding change restores the previous revision.
	latest := after.Changes[0] // Snapshots list the newest change first.
	if _, err := creativecanvas.Undo(t.Context(), f.a, command(t, creativecanvas.UndoInput{CanvasID: p.CanvasID, ChangeID: latest.ID, ReadSet: latest.ReadSet})); err != nil {
		t.Fatal("undo binding", err)
	}
	restored, err := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if err != nil || *restored.Nodes[0].ContentRevisionID != asset.ContentRevisionID {
		t.Fatalf("undo restored %+v %v", restored.Nodes[0], err)
	}
	// Saving the node back while its revision is already in the library only
	// adds classification: no duplicate asset, the new group is appended.
	settings, err := creativelibrary.GetSettings(t.Context(), f.a)
	if err != nil {
		t.Fatal(err)
	}
	group := must[creativelibrary.LibraryResult](t)(creativelibrary.CreateGroup(t.Context(), f.a, command(t, creativelibrary.GroupInput{Name: "存回", HierarchyRevision: settings.HierarchyRevision})))
	saved := must[creativelibrary.AssetResult](t)(creativecanvas.SaveNodeToLibrary(t.Context(), f.a, command(t, creativecanvas.SaveNodeInput{CanvasID: p.CanvasID, NodeID: nodeID, ExpectedDataRevision: restored.Nodes[0].DataRevision, Target: creativelibrary.ImportTarget{Title: "存回库", GroupIDs: []string{group.ID}}})))
	refiled, err := creativelibrary.GetAsset(t.Context(), f.a, asset.ID)
	if saved.ID != asset.ID || !saved.Reused || saved.ContentRevisionID != asset.ContentRevisionID || err != nil || refiled.Title != asset.Title || !slices.Contains(refiled.GroupIDs, group.ID) || refiled.Revision != asset.Revision+1 {
		t.Fatalf("saved %+v refiled %+v %v", saved, refiled, err)
	}
	again := must[creativelibrary.AssetResult](t)(creativecanvas.SaveNodeToLibrary(t.Context(), f.a, command(t, creativecanvas.SaveNodeInput{CanvasID: p.CanvasID, NodeID: nodeID, ExpectedDataRevision: restored.Nodes[0].DataRevision, Target: creativelibrary.ImportTarget{Title: "存回库", GroupIDs: []string{group.ID}}})))
	if again.ID != asset.ID || again.Revision != refiled.Revision {
		t.Fatalf("second save must not bump the asset %+v", again)
	}
	all, err := creativelibrary.SearchAssets(t.Context(), f.a, creativelibrary.Search{Kind: "image", Limit: 10})
	if err != nil || len(all.Items) != 1 {
		t.Fatalf("save back duplicated the asset %+v %v", all, err)
	}
	// An empty media node is filled from the asset in place and takes its title.
	emptyID := "cwnode_" + uuid.NewString()
	state, err := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := creativecanvas.ApplyCommands(t.Context(), f.a, command(t, creativecanvas.BatchInput{CanvasID: p.CanvasID, ExpectedTopologyRevision: state.TopologyRevision, Actions: []creativecanvas.Action{{Type: "add_node", NodeID: emptyID, TypeKey: "core.image", X: 400, Y: 20}}})); err != nil {
		t.Fatal(err)
	}
	ref := &creativelibrary.AssetReference{ID: refiled.ID, Revision: refiled.Revision, ContentRevisionID: refiled.ContentRevisionID}
	// Filling also fits the node to the picture, so placement is read too.
	read := func(rev creativeops.Revision) []creativecanvas.ObjectRead {
		return []creativecanvas.ObjectRead{{Kind: "node", ID: emptyID, DataRevision: rev, PlacementRevision: rev}}
	}
	if _, err := creativecanvas.ApplyCommands(t.Context(), f.a, command(t, creativecanvas.BatchInput{CanvasID: p.CanvasID, ReadSet: read(1), Actions: []creativecanvas.Action{{Type: "fill_from_asset", NodeID: emptyID, Asset: ref}}})); err != nil {
		t.Fatal("fill", err)
	}
	filled, err := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	var target *creativecanvas.Node
	for i := range filled.Nodes {
		if filled.Nodes[i].ID == emptyID {
			target = &filled.Nodes[i]
		}
	}
	if target == nil || target.ContentRevisionID == nil || *target.ContentRevisionID != refiled.ContentRevisionID || target.Title != refiled.Title || len(filled.Nodes) != 2 {
		t.Fatalf("filled %+v", target)
	}
	// A node that already has content is not refilled; a group never is.
	if _, err := creativecanvas.ApplyCommands(t.Context(), f.a, command(t, creativecanvas.BatchInput{CanvasID: p.CanvasID, ReadSet: read(target.DataRevision), Actions: []creativecanvas.Action{{Type: "fill_from_asset", NodeID: emptyID, Asset: ref}}})); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("refill must be rejected", err)
	}
	// Tickets authorize reads; a revoked usage grant denies both ticket and stream.
	ticket, err := f.svc.IssueTicket(t.Context(), f.a, creativemedia.TicketInput{ContentRevisionID: asset.ContentRevisionID, Role: "original", Purpose: "download", FileName: "窗边.png"})
	if err != nil || ticket.ByteSize != int64(len(png)) {
		t.Fatal("ticket", ticket, err)
	}
	token := ticket.URL[strings.Index(ticket.URL, "ticket=")+7:]
	scopeFor := func(id string) store.AccountScope { return f.a }
	rangeOf := func(r *versionedfs.ByteRange) func(int64) (*versionedfs.ByteRange, error) {
		return func(int64) (*versionedfs.ByteRange, error) { return r, nil }
	}
	if _, err := f.svc.Open(t.Context(), scopeFor, token, asset.ContentRevisionID, "display", nil); !errors.Is(err, creativemedia.ErrTicket) {
		t.Fatal("ticket must bind role", err)
	}
	stream, err := f.svc.Open(t.Context(), scopeFor, token, asset.ContentRevisionID, "original", rangeOf(&versionedfs.ByteRange{Start: 4, End: 7}))
	if err != nil || stream.Size != int64(len(png)) || !stream.Download {
		t.Fatal("open", err)
	}
	partial, _ := io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if !bytes.Equal(partial, png[4:8]) {
		t.Fatal("range bytes", partial)
	}
	var pins int
	if err := f.db.QueryRow(`SELECT count(*) FROM creative_blob_read_pins WHERE account_id='media-a' AND expires_at>now()`).Scan(&pins); err != nil || pins != 1 {
		t.Fatal("read pin", pins, err)
	}
	if _, err := f.svc.Open(t.Context(), scopeFor, token, asset.ContentRevisionID, "original", rangeOf(&versionedfs.ByteRange{Start: 0, End: int64(len(png))})); !errors.Is(err, creativemedia.ErrRange) {
		t.Fatal("range beyond size", err)
	}
	if _, err := f.db.Exec(`UPDATE creative_usage_grants SET revoked_at=now() WHERE account_id='media-a' AND declaration_id=(SELECT rights_declaration_id FROM creative_content_revisions WHERE id=$1)`, asset.ContentRevisionID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.Open(t.Context(), scopeFor, token, asset.ContentRevisionID, "original", nil); !errors.Is(err, creativecontent.ErrUsageDenied) {
		t.Fatal("revoked grant still streams", err)
	}
	if _, err := f.svc.IssueTicket(t.Context(), f.a, creativemedia.TicketInput{ContentRevisionID: asset.ContentRevisionID, Role: "original", Purpose: "display"}); !errors.Is(err, creativecontent.ErrUsageDenied) {
		t.Fatal("revoked grant still issues tickets", err)
	}
}

// A displayed image may stay in the browser until its ticket expires; the
// original behind a display rendition and downloads never do. Tickets issued
// in one window share a URL, so a reload finds the cached copy.
func TestDisplayImagesAreCachedUntilTheTicketExpires(t *testing.T) {
	f := setup(t)
	wide := image.NewRGBA(image.Rect(0, 0, 2000, 20))
	var raw bytes.Buffer
	if err := png.Encode(&raw, wide); err != nil {
		t.Fatal(err)
	}
	revision := func(name string, body []byte) string {
		view := f.uploadFile(t, f.a, name, "image/png", "image", body, creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: name}})
		asset, err := creativelibrary.GetAsset(t.Context(), f.a, view.Publication.ID)
		if err != nil {
			t.Fatal(err)
		}
		return asset.ContentRevisionID
	}
	small, large := revision("small.png", sample(t, "sample.png")), revision("wide.png", raw.Bytes())
	scopeFor := func(string) store.AccountScope { return f.a }
	open := func(rev, role, purpose string) (creativemedia.Ticket, *creativemedia.Stream) {
		ticket, err := f.svc.IssueTicket(t.Context(), f.a, creativemedia.TicketInput{ContentRevisionID: rev, Role: role, Purpose: purpose})
		if err != nil {
			t.Fatal(role, purpose, err)
		}
		stream, err := f.svc.Open(t.Context(), scopeFor, ticket.URL[strings.Index(ticket.URL, "ticket=")+7:], rev, role, nil)
		if err != nil {
			t.Fatal(role, purpose, err)
		}
		_ = stream.Body.Close()
		return ticket, stream
	}

	ticket, stream := open(small, "original", "display")
	// Two issues straddling a window boundary may differ; within one they cannot.
	if again, _ := open(small, "original", "display"); again.ExpiresAt.Equal(ticket.ExpiresAt) && again.URL != ticket.URL {
		t.Fatal("tickets in one window must share a URL")
	}
	if life := time.Until(ticket.ExpiresAt); life < f.cfg.TicketTTL-time.Second || life > f.cfg.TicketTTL*3/2 {
		t.Fatal("ticket life", life)
	}
	now := time.Now()
	if !stream.CacheUntil.Equal(ticket.ExpiresAt) || !strings.HasPrefix(stream.CacheControl(now), "private, max-age=") || !strings.HasSuffix(stream.CacheControl(now), ", immutable") {
		t.Fatal("small original is what the canvas shows", stream.CacheUntil, stream.CacheControl(now))
	}
	if got := stream.CacheControl(ticket.ExpiresAt); got != "private, no-store" {
		t.Fatal("cache outlives the ticket", got)
	}
	if _, display := open(large, "display", "display"); display.CacheUntil.IsZero() {
		t.Fatal("display rendition must be cacheable")
	}
	for _, c := range []struct{ rev, role, purpose string }{{large, "original", "display"}, {small, "original", "download"}} {
		if _, s := open(c.rev, c.role, c.purpose); s.CacheControl(now) != "private, no-store" {
			t.Fatal(c, "must never be stored", s.CacheControl(now))
		}
	}
}

// Media reads hold the account barrier shared: concurrent reads pass each
// other, while a writer or GC step holding it exclusively still blocks Open.
func TestMediaReadsShareTheAccountBarrier(t *testing.T) {
	f := setup(t)
	view := f.uploadFile(t, f.a, "窗边.png", "image/png", "image", sample(t, "sample.png"), creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "窗边"}})
	asset, err := creativelibrary.GetAsset(t.Context(), f.a, view.Publication.ID)
	if err != nil {
		t.Fatal(err)
	}
	revision := asset.ContentRevisionID
	scopeFor := func(string) store.AccountScope { return f.a }
	read := func(timeout time.Duration) error {
		ctx, cancel := context.WithTimeout(t.Context(), timeout)
		defer cancel()
		ticket, err := f.svc.IssueTicket(ctx, f.a, creativemedia.TicketInput{ContentRevisionID: revision, Role: "original", Purpose: "display"})
		if err != nil {
			t.Fatal("ticket must not wait on the barrier", err)
		}
		token := ticket.URL[strings.Index(ticket.URL, "ticket=")+7:]
		stream, err := f.svc.Open(ctx, scopeFor, token, revision, "original", nil)
		if err == nil {
			_ = stream.Body.Close()
		}
		return err
	}
	const barrier = `hashtextextended('creative-write:media-a', 0)`

	// An in-flight read holds what Open holds: the barrier shared, rows FOR SHARE.
	reader, err := f.db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`SELECT pg_advisory_xact_lock_shared(` + barrier + `)`,
		`SELECT 1 FROM creative_content_revisions WHERE id=$1 FOR SHARE`,
		`SELECT 1 FROM creative_contents WHERE id=(SELECT content_id FROM creative_content_revisions WHERE id=$1) FOR SHARE`,
		`SELECT 1 FROM creative_blobs WHERE id IN (SELECT blob_id FROM creative_content_objects WHERE content_revision_id=$1) FOR SHARE`,
	} {
		args := []any{revision}
		if !strings.Contains(q, "$1") {
			args = nil
		}
		if _, err := reader.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	if err := read(5 * time.Second); err != nil {
		t.Fatal("concurrent read queued behind another read", err)
	}
	_ = reader.Rollback()

	// A writer holding the barrier: the ticket is still issued, the read waits.
	writer, err := f.db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := writer.Exec(`SELECT pg_advisory_xact_lock(` + barrier + `)`); err != nil {
		t.Fatal(err)
	}
	if err := read(300 * time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("read must wait for the exclusive barrier", err)
	}
	_ = writer.Rollback()
	if err := read(5 * time.Second); err != nil {
		t.Fatal("read after writer", err)
	}
}

func TestEveryEnabledFormatVerifiesAndFakeMimeFails(t *testing.T) {
	f := setup(t)
	for _, c := range []struct{ name, mime, kind string }{{"sample.jpg", "image/jpeg", "image"}, {"sample.png", "image/png", "image"}, {"sample.webp", "image/webp", "image"}, {"sample.mp4", "video/mp4", "video"}, {"sample.webm", "video/webm", "video"}, {"sample.mp3", "audio/mpeg", "audio"}, {"sample.wav", "audio/wav", "audio"}} {
		view := f.uploadFile(t, f.a, c.name, c.mime, c.kind, sample(t, c.name), creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: c.name}})
		if view.State != "ready" || view.Publication == nil || view.Publication.Kind != "asset" {
			t.Fatalf("%s: %+v", c.name, view)
		}
		asset, err := creativelibrary.GetAsset(t.Context(), f.a, view.Publication.ID)
		if err != nil || asset.Kind != c.kind || asset.Content.Media[0].Mime != c.mime {
			t.Fatalf("%s asset %+v %v", c.name, asset, err)
		}
		if c.kind != "image" && (asset.Content.Media[0].DurationMs == nil) {
			t.Fatalf("%s missing duration", c.name)
		}
		if c.kind == "video" && (asset.Content.Media[0].Width == nil || *asset.Content.Media[0].Width != 64) {
			t.Fatalf("%s missing dimensions", c.name)
		}
	}
	// Declared image, actually audio bytes: verification fails without leaking the file.
	fake := f.uploadFile(t, f.a, "fake.png", "image/png", "image", sample(t, "sample.mp3"), creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "假图"}})
	if fake.State != "failed" || fake.ErrorCode != "media_unsupported" {
		t.Fatalf("fake %+v", fake)
	}
	var reserved int64
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reserved); err != nil || reserved != 0 {
		t.Fatal("failed upload retained reservation", reserved, err)
	}
	page, _ := creativelibrary.SearchAssets(t.Context(), f.a, creativelibrary.Search{Limit: 20})
	if page.TotalCount != 7 {
		t.Fatalf("failed upload created asset: %d", page.TotalCount)
	}
	// Unsupported declared MIME and oversize declarations are rejected on create.
	// Omitted rights default to the photographer's own work.
	if _, err := f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "own.png", Kind: "image", Mime: "image/png", Size: 10, Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "own"}}})); err != nil {
		t.Fatalf("upload without rights: %v", err)
	}
	if _, err := f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "x.gif", Kind: "image", Mime: "image/gif", Size: 10, Rights: rights(), Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "x"}}})); !errors.Is(err, creativemedia.ErrUnsupported) {
		t.Fatal("gif accepted", err)
	}
	if _, err := f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "x.png", Kind: "image", Mime: "image/png", Size: 5 << 20, Rights: rights(), Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "x"}}})); !errors.Is(err, creativemedia.ErrSizeLimit) {
		t.Fatal("oversize accepted", err)
	}
	if _, err := f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "x.png", Kind: "image", Mime: "image/png", Size: 3 << 20, Rights: rights(), Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "x"}}})); !errors.Is(err, creativemedia.ErrQuota) {
		t.Fatal("quota not enforced", err)
	}
}

func TestChangedNodeTargetBecomesCandidateAdoptOrDiscardOnce(t *testing.T) {
	f := setup(t)
	p := project(t, f.a)
	nodeID := "cwnode_" + uuid.NewString()
	if _, err := creativecanvas.AddNode(t.Context(), f.a, command(t, creativecanvas.AddNodeInput{CanvasID: p.CanvasID, NodeID: nodeID, TypeKey: "core.image", ExpectedTopologyRevision: 1, X: 0, Y: 0})); err != nil {
		t.Fatal(err)
	}
	canvas, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	png := sample(t, "sample.png")
	target := creativemedia.Target{Kind: "node", Node: &creativemedia.NodeTarget{CanvasID: p.CanvasID, NodeID: nodeID, ExpectedDataRevision: canvas.Nodes[0].DataRevision}}
	accepted := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "a.png", Kind: "image", Mime: "image/png", Size: int64(len(png)), Rights: rights(), Target: target})))
	f.drain(t, f.a)
	view, _ := f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	authorized, err := f.svc.AuthorizeParts(t.Context(), f.a, view.ID, []int{1})
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("PUT", authorized.Parts[0].URL, bytes.NewReader(png))
	res, err := http.DefaultClient.Do(req)
	if err != nil || res.StatusCode != 200 {
		t.Fatal("part", err)
	}
	_ = res.Body.Close()
	// The node changes while the upload is in flight (title edit advances data revision).
	if _, err := creativecanvas.ApplyCommands(t.Context(), f.a, command(t, creativecanvas.BatchInput{CanvasID: p.CanvasID, ReadSet: creativecanvas.ReadSetFor(canvas), Actions: []creativecanvas.Action{{Type: "update_metadata", NodeID: nodeID, Title: "改名"}}})); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.CompleteUpload(t.Context(), f.a, command(t, creativemedia.CompleteUploadInput{UploadID: view.ID, ExpectedRevision: view.Revision})); err != nil {
		t.Fatal(err)
	}
	f.drain(t, f.a)
	view, _ = f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if view.State != "ready" || view.Publication == nil || view.Publication.Kind != "candidate" || view.Binding == nil || view.Binding.Status != "needs_review" {
		t.Fatalf("expected candidate %+v", view)
	}
	candidates, err := f.svc.ListCandidates(t.Context(), f.a)
	if err != nil || len(candidates.Items) != 1 || candidates.Items[0].ID != view.Publication.ID {
		t.Fatalf("candidates %+v %v", candidates, err)
	}
	if other, _ := f.svc.ListCandidates(t.Context(), f.b); len(other.Items) != 0 {
		t.Fatal("cross-account candidate")
	}
	c := candidates.Items[0]
	// Adopt onto the node at its current revision; a stale discard then loses.
	current, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	adopted := must[creativemedia.Candidate](t)(f.svc.AdoptCandidate(t.Context(), f.a, command(t, creativemedia.CandidateInput{CandidateID: c.ID, CandidateRevision: c.Revision, Target: &creativemedia.Target{Kind: "node", Node: &creativemedia.NodeTarget{CanvasID: p.CanvasID, NodeID: nodeID, ExpectedDataRevision: current.Nodes[0].DataRevision}}})))
	if adopted.State != "applied" || adopted.Adopted == nil || adopted.Adopted.Kind != "node" {
		t.Fatalf("adopted %+v", adopted)
	}
	if _, err := f.svc.DiscardCandidate(t.Context(), f.a, command(t, creativemedia.CandidateInput{CandidateID: c.ID, CandidateRevision: c.Revision})); !errors.Is(err, creativecanvas.ErrVersionConflict) {
		t.Fatal("stale discard accepted", err)
	}
	if _, err := f.svc.AdoptCandidate(t.Context(), f.a, command(t, creativemedia.CandidateInput{CandidateID: c.ID, CandidateRevision: adopted.Revision})); !errors.Is(err, creativemedia.ErrState) {
		t.Fatal("second adoption accepted", err)
	}
	after, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if after.Nodes[0].ContentRevisionID == nil || after.Nodes[0].Content == nil || after.Nodes[0].Content.Media[0].Mime != "image/png" {
		t.Fatalf("node not bound %+v", after.Nodes[0])
	}
	view, _ = f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if view.Binding == nil || view.Binding.Status != "applied" || view.Binding.TargetID == nil || *view.Binding.TargetID != nodeID {
		t.Fatalf("binding view %+v", view.Binding)
	}
}

// A staged candidate has no node or asset to bind; adoption is rejected, not
// dereferenced.
func TestStagedCandidateCannotBeAdopted(t *testing.T) {
	f := setup(t)
	up := f.uploadFile(t, f.a, "暂存.png", "image/png", "image", sample(t, "sample.png"), creativemedia.Target{Kind: "staged"})
	var candidateID string
	var revision int64
	if err := f.db.QueryRow(`SELECT id,revision FROM creative_upload_candidates WHERE upload_id=$1`, up.ID).Scan(&candidateID, &revision); err != nil {
		t.Fatal(err)
	}
	for _, target := range []*creativemedia.Target{nil, {Kind: "staged"}} {
		if _, err := f.svc.AdoptCandidate(t.Context(), f.a, command(t, creativemedia.CandidateInput{CandidateID: candidateID, CandidateRevision: creativeops.Revision(revision), Target: target})); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("adopt staged candidate with target %+v: %v", target, err)
		}
	}
}

func TestStaleEpochCannotWriteAndReplayIsIdempotent(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	create := command(t, creativemedia.CreateUploadInput{FileName: "a.png", Kind: "image", Mime: "image/png", Size: int64(len(png)), Rights: rights(), Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "幂等"}}})
	first := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, create))
	replay := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, create))
	if first.ID != replay.ID {
		t.Fatal("replay created a second session")
	}
	var queued int
	if err := f.db.QueryRow(`SELECT count(*) FROM creative_jobs.river_job`).Scan(&queued); err != nil || queued != 1 {
		t.Fatal("replay enqueued again", queued, err)
	}
	// Simulate a worker that lost its lease: bump the epoch, then run init.
	if _, err := f.db.Exec(`UPDATE creative_uploads SET execution_epoch=execution_epoch+5 WHERE id=$1`, first.ID); err != nil {
		t.Fatal(err)
	}
	f.drain(t, f.a) // The fresh claim uses the current epoch; it still succeeds.
	view, _ := f.svc.GetUpload(t.Context(), f.a, first.ID)
	if view.State != "uploading" {
		t.Fatalf("init %+v", view)
	}
	// Cancel invalidates the epoch; a late complete job must not verify.
	cancelled := must[creativemedia.UploadView](t)(f.svc.CancelUpload(t.Context(), f.a, command(t, creativemedia.CancelUploadInput{UploadID: view.ID, ExpectedRevision: view.Revision})))
	if cancelled.State != "cancelled" {
		t.Fatalf("cancel %+v", cancelled)
	}
	if _, err := f.svc.AuthorizeParts(t.Context(), f.a, view.ID, []int{1}); !errors.Is(err, creativemedia.ErrState) {
		t.Fatal("cancelled session still signs parts", err)
	}
	if _, err := f.svc.CompleteUpload(t.Context(), f.a, command(t, creativemedia.CompleteUploadInput{UploadID: view.ID, ExpectedRevision: cancelled.Revision})); !errors.Is(err, creativemedia.ErrState) {
		t.Fatal("cancelled session completes", err)
	}
	f.drain(t, f.a)
	var reserved int64
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reserved); err != nil || reserved != 0 {
		t.Fatal("cancel kept reservation", reserved, err)
	}
	// Expired sessions are swept without touching ready ones.
	if _, err := f.db.Exec(`UPDATE creative_uploads SET expires_at=now()-interval '1 minute' WHERE id=$1`, first.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := f.svc.SweepExpired(t.Context(), f.a, 10); err != nil || n != 0 {
		t.Fatal("sweep touched terminal session", n, err)
	}
	if _, err := f.svc.GetUpload(t.Context(), f.b, first.ID); !errors.Is(err, creativemedia.ErrNotFound) {
		t.Fatal("cross-account upload visible", err)
	}
}

func TestInterruptedPromotionFailsExplicitlyAndReleasesQuota(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	accepted := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "a.png", Kind: "image", Mime: "image/png", Size: int64(len(png)), Rights: rights(), Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "中断"}}})))
	f.drain(t, f.a)
	// Simulate a worker that died after preallocating the blob during promotion.
	for _, q := range []string{
		`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,sha256,byte_size,mime,state) VALUES('ccbl_dead','media-a','local','creative-v2/media-a/blobs/ccbl_dead/original','sha256-'||repeat('0',64),1,'image/png','verifying')`,
		`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,sha256,byte_size,mime,state,codec_metadata) VALUES('ccbl_dead_d','media-a','local','creative-v2/media-a/blobs/ccbl_dead_d/display','sha256-'||repeat('1',64),1,'image/jpeg','verifying','{"derived_from":"ccbl_dead"}')`,
		`UPDATE creative_uploads SET state='verifying',io_phase='promoting',blob_id='ccbl_dead',staging_version='v',lease_until=now()-interval '1 minute' WHERE id='` + accepted.ID + `'`,
	} {
		if _, err := f.db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	raw, _ := json.Marshal(map[string]string{"upload_id": accepted.ID})
	job := jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}
	var handler func(context.Context, store.AccountScope, jobs.Request) error
	for _, h := range f.svc.Handlers() {
		if h.Kind == job.Kind {
			handler = h.Work
		}
	}
	if err := handler(t.Context(), f.a, job); err != nil {
		t.Fatal(err)
	}
	// A large file may verify for many minutes: every stage lease must cover
	// its job attempt timeout, or a concurrent claim could kill a live worker.
	for _, h := range f.svc.Handlers() {
		timeout := h.Timeout
		if timeout == 0 {
			timeout = 2 * time.Minute
		}
		if creativemedia.LeaseBudget(h.Kind) < timeout {
			t.Fatalf("%s lease %v shorter than attempt timeout %v", h.Kind, creativemedia.LeaseBudget(h.Kind), timeout)
		}
	}
	view, err := f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil || view.State != "failed" || view.ErrorCode != "promote_interrupted" {
		t.Fatalf("rescue %+v %v", view, err)
	}
	var reserved int64
	var states []string
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reserved); err != nil || reserved != 0 {
		t.Fatal("reservation kept", reserved, err)
	}
	rows, err := f.db.Query(`SELECT state FROM creative_blobs WHERE account_id='media-a' ORDER BY id`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var s string
		_ = rows.Scan(&s)
		states = append(states, s)
	}
	_ = rows.Close()
	if len(states) != 2 || states[0] != "deleting" || states[1] != "deleting" {
		t.Fatal("original and derived blobs must be marked deleting", states)
	}
	// A live lease means another worker owns it: the rescue must not fire.
	second := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "b.png", Kind: "image", Mime: "image/png", Size: int64(len(png)), Rights: rights(), Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "活跃"}}})))
	f.drain(t, f.a)
	if _, err := f.db.Exec(`UPDATE creative_uploads SET state='verifying',io_phase='promoting',lease_until=now()+interval '1 minute' WHERE id=$1`, second.ID); err != nil {
		t.Fatal(err)
	}
	raw, _ = json.Marshal(map[string]string{"upload_id": second.ID})
	var deferred *jobs.DeferredError
	if err := handler(t.Context(), f.a, jobs.Request{Kind: job.Kind, OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); !errors.As(err, &deferred) {
		t.Fatalf("live promotion must snooze with DeferredError, got %v", err)
	}
	if view, _ := f.svc.GetUpload(t.Context(), f.a, second.ID); view.State != "verifying" || view.IOPhase != "promoting" {
		t.Fatal("live promotion was disturbed", view)
	}
}

// V6-008：拖入的一批节点与它们的上传绑定同属一个撤销组，一次撤销整批，
// 一次重做整批恢复；空标题用文件名补上，已有标题不改。
func TestBatchImportUndoesAsOneGroup(t *testing.T) {
	f := setup(t)
	p := project(t, f.a)
	group := "import_" + uuid.NewString()
	a, b := "cwnode_"+uuid.NewString(), "cwnode_"+uuid.NewString()
	canvas, err := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := creativecanvas.ApplyCommands(t.Context(), f.a, command(t, creativecanvas.BatchInput{CanvasID: p.CanvasID, ExpectedTopologyRevision: canvas.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(canvas), ChangeGroupID: group, Actions: []creativecanvas.Action{
		{Type: "add_node", NodeID: a, TypeKey: "core.image", X: 0, Y: 0},
		{Type: "add_node", NodeID: b, TypeKey: "core.image", Title: "保留", X: 330, Y: 0},
	}})); err != nil {
		t.Fatal(err)
	}
	png := sample(t, "sample.png")
	for _, id := range []string{a, b} {
		done := f.uploadFile(t, f.a, "窗边.晨光.png", "image/png", "image", png, creativemedia.Target{Kind: "node", Node: &creativemedia.NodeTarget{CanvasID: p.CanvasID, NodeID: id, ExpectedDataRevision: 1, ChangeGroupID: group}})
		// 已经绑定的上传不能再取消；前端撤销时吃掉这个错误，内容随组撤销。
		if _, err := f.svc.CancelUpload(t.Context(), f.a, command(t, creativemedia.CancelUploadInput{UploadID: done.ID, ExpectedRevision: done.Revision})); !errors.Is(err, creativemedia.ErrState) {
			t.Fatal("cancel after ready", err)
		}
	}
	filled, err := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	titles := map[string]string{}
	for _, n := range filled.Nodes {
		if n.ContentRevisionID == nil {
			t.Fatalf("node %s not bound", n.ID)
		}
		titles[n.ID] = n.Title
	}
	if titles[a] != "窗边.晨光" || titles[b] != "保留" {
		t.Fatalf("titles %+v", titles)
	}
	grouped := 0
	for _, c := range filled.Changes {
		if c.GroupID != nil && *c.GroupID == group {
			grouped++
		}
	}
	if grouped != 3 {
		t.Fatalf("grouped changes %d, want add + 2 binds", grouped)
	}
	undone := must[creativecanvas.ChangeResult](t)(creativecanvas.Undo(t.Context(), f.a, command(t, creativecanvas.UndoInput{CanvasID: p.CanvasID, ChangeGroupID: group, ReadSet: creativecanvas.ReadSetFor(filled)})))
	empty, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if len(empty.Nodes) != 0 {
		t.Fatalf("one undo should remove the whole batch, left %d", len(empty.Nodes))
	}
	if _, err := creativecanvas.Redo(t.Context(), f.a, command(t, creativecanvas.UndoInput{CanvasID: p.CanvasID, ChangeID: undone.ChangeID, ReadSet: creativecanvas.ReadSetFor(empty)})); err != nil {
		t.Fatal("redo group", err)
	}
	back, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if len(back.Nodes) != 2 || back.Nodes[0].ContentRevisionID == nil || back.Nodes[1].ContentRevisionID == nil {
		t.Fatalf("redo restores nodes with bound content %+v", back.Nodes)
	}
}

// V6-008 v2：暂存上传不改画布；放进节点是用户的一次编辑（fill_from_upload），
// 与建节点同组，一次撤销整批、一次重做恢复；一个暂存只能用一次。
func TestStagedUploadFillsNodeOnlyByUserEdit(t *testing.T) {
	f := setup(t)
	p := project(t, f.a)
	png := sample(t, "sample.png")
	staged := creativemedia.Target{Kind: "staged"}
	a := f.uploadFile(t, f.a, "窗边.晨光.png", "image/png", "image", png, staged)
	b := f.uploadFile(t, f.a, "b.png", "image/png", "image", png, staged)
	if a.State != "ready" || a.Binding == nil || a.Binding.Status != "staged" {
		t.Fatalf("staged view %+v", a)
	}
	if list, _ := f.svc.ListCandidates(t.Context(), f.a); len(list.Items) != 0 {
		t.Fatalf("staged uploads are not review candidates: %+v", list.Items)
	}
	canvas, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if len(canvas.Changes) != 0 {
		t.Fatal("a staged upload must not change the canvas")
	}
	group := "import_" + uuid.NewString()
	n1, n2 := "cwnode_"+uuid.NewString(), "cwnode_"+uuid.NewString()
	add := func(input creativecanvas.BatchInput) (creativeops.Receipt, error) {
		input.CanvasID, input.ChangeGroupID = p.CanvasID, group
		return creativecanvas.ApplyCommands(t.Context(), f.a, command(t, input))
	}
	if _, err := add(creativecanvas.BatchInput{ExpectedTopologyRevision: canvas.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(canvas), Actions: []creativecanvas.Action{
		{Type: "add_node", NodeID: n1, TypeKey: "core.image", X: 0, Y: 0},
		{Type: "add_node", NodeID: n2, TypeKey: "core.image", Title: "保留", X: 330, Y: 0},
	}}); err != nil {
		t.Fatal(err)
	}
	for _, fill := range []struct{ node, upload string }{{n1, a.ID}, {n2, b.ID}} {
		now, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
		if _, err := add(creativecanvas.BatchInput{ReadSet: creativecanvas.ReadSetFor(now), Actions: []creativecanvas.Action{{Type: "fill_from_upload", NodeID: fill.node, UploadID: fill.upload}}}); err != nil {
			t.Fatal("fill", err)
		}
	}
	filled, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	titles := map[string]string{}
	for _, n := range filled.Nodes {
		if n.ContentRevisionID == nil || n.Content == nil || n.Height == n.Width && n.Content.Media[0].Width != n.Content.Media[0].Height {
			t.Fatalf("node %s not filled to ratio %+v", n.ID, n)
		}
		titles[n.ID] = n.Title
	}
	if titles[n1] != "窗边.晨光" || titles[n2] != "保留" {
		t.Fatalf("titles %+v", titles)
	}
	if view, _ := f.svc.GetUpload(t.Context(), f.a, a.ID); view.Binding == nil || view.Binding.Status != "applied" || view.Binding.TargetID == nil || *view.Binding.TargetID != n1 {
		t.Fatalf("placed binding %+v", view.Binding)
	}
	// 同一个暂存不能再放一次。
	extra := "cwnode_" + uuid.NewString()
	if _, err := creativecanvas.ApplyCommands(t.Context(), f.a, command(t, creativecanvas.BatchInput{CanvasID: p.CanvasID, ExpectedTopologyRevision: filled.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(filled), Actions: []creativecanvas.Action{
		{Type: "add_node", NodeID: extra, TypeKey: "core.image", X: 0, Y: 400},
		{Type: "fill_from_upload", NodeID: extra, UploadID: a.ID},
	}})); !errors.Is(err, creativecanvas.ErrVersionConflict) {
		t.Fatal("staged upload reused", err)
	}
	undone := must[creativecanvas.ChangeResult](t)(creativecanvas.Undo(t.Context(), f.a, command(t, creativecanvas.UndoInput{CanvasID: p.CanvasID, ChangeGroupID: group, ReadSet: creativecanvas.ReadSetFor(filled)})))
	if empty, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID); len(empty.Nodes) != 0 {
		t.Fatalf("one undo removes the batch, left %d", len(empty.Nodes))
	}
	empty, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID)
	if _, err := creativecanvas.Redo(t.Context(), f.a, command(t, creativecanvas.UndoInput{CanvasID: p.CanvasID, ChangeID: undone.ChangeID, ReadSet: creativecanvas.ReadSetFor(empty)})); err != nil {
		t.Fatal("redo", err)
	}
	if back, _ := creativecanvas.GetCanvas(t.Context(), f.a, p.CanvasID); len(back.Nodes) != 2 || back.Nodes[0].Content == nil || back.Nodes[1].Content == nil {
		t.Fatalf("redo restores filled nodes %+v", back.Nodes)
	}
	// 撤销后没放进去的暂存可以放弃。
	c := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{FileName: "c.png", Kind: "image", Mime: "image/png", Size: int64(len(png)), Rights: rights(), Target: staged})))
	if _, err := f.svc.CancelUpload(t.Context(), f.a, command(t, creativemedia.CancelUploadInput{UploadID: c.ID, ExpectedRevision: c.Revision})); err != nil {
		t.Fatal("cancel staged before upload", err)
	}
}

func TestScopedSceneExportLargePNG(t *testing.T) {
	f := setupWithConfig(t, func(cfg *creativemedia.Config) {
		*cfg = creativemedia.DefaultConfig()
	})
	ctx := t.Context()
	p := project(t, f.a)
	canvas, err := creativecanvas.GetCanvas(ctx, f.a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	sceneID, otherSceneID := "cwnode_"+uuid.NewString(), "cwnode_"+uuid.NewString()
	imageID := "cwnode_" + uuid.NewString()
	if _, err := creativecanvas.ApplyCommands(ctx, f.a, command(t, creativecanvas.BatchInput{
		CanvasID: p.CanvasID, ExpectedTopologyRevision: canvas.TopologyRevision,
		Actions: []creativecanvas.Action{
			{Type: "add_node", NodeID: sceneID, TypeKey: creativescene.NodeTypeKey},
			{Type: "add_node", NodeID: otherSceneID, TypeKey: creativescene.NodeTypeKey, Y: 900},
			{Type: "add_node", NodeID: imageID, TypeKey: "core.image", Y: 1600},
		},
	})); err != nil {
		t.Fatal(err)
	}
	canvas, err = creativecanvas.GetCanvas(ctx, f.a, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	documents := make(map[string]string, len(canvas.Nodes))
	for _, n := range canvas.Nodes {
		if n.DocumentID != nil {
			documents[n.ID] = *n.DocumentID
		}
	}

	img := image.NewNRGBA(image.Rect(0, 0, 5600, 2800))
	img.SetNRGBA(2800, 1400, color.NRGBA{R: 200, A: 255})
	var body bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.NoCompression}
	if err := encoder.Encode(&body, img); err != nil {
		t.Fatal(err)
	}
	if int64(body.Len()) <= f.cfg.ImageMaxBytes {
		t.Fatalf("fixture must exceed the ordinary limit, got %d bytes", body.Len())
	}
	target := creativemedia.Target{Kind: "staged", SceneExport: &creativestaging.SceneExportTarget{CanvasID: p.CanvasID, SceneNodeID: sceneID}}
	create := func(scope store.AccountScope, size int64, target creativemedia.Target) error {
		_, err := f.svc.CreateUpload(ctx, scope, command(t, creativemedia.CreateUploadInput{FileName: "shot.png", Kind: "image", Mime: "image/png", Size: size, Target: target}))
		return err
	}
	if err := create(f.a, int64(body.Len()), creativemedia.Target{Kind: "staged"}); !errors.Is(err, creativemedia.ErrSizeLimit) {
		t.Fatalf("unscoped upload: %v", err)
	}
	if err := create(f.a, f.cfg.SceneExportMaxBytes+1, target); !errors.Is(err, creativemedia.ErrSizeLimit) {
		t.Fatalf("over export limit: %v", err)
	}
	if err := create(f.b, int64(body.Len()), target); !errors.Is(err, creativecanvas.ErrVersionConflict) {
		t.Fatalf("other account's scene: %v", err)
	}
	upload := f.uploadFile(t, f.a, "shot.png", "image/png", "image", body.Bytes(), target)
	if upload.State != "ready" || upload.ContentRevisionID == nil {
		t.Fatalf("large export upload: %+v", upload)
	}
	for _, adoptTarget := range []creativemedia.Target{
		{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "shot"}},
		{Kind: "node", Node: &creativemedia.NodeTarget{CanvasID: p.CanvasID, NodeID: imageID, ExpectedDataRevision: 1}},
	} {
		_, err := f.svc.AdoptCandidate(ctx, f.a, command(t, creativemedia.CandidateInput{
			CandidateID: upload.Publication.ID, CandidateRevision: upload.Publication.Revision, Target: &adoptTarget,
		}))
		if !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("scene export adopted by %s: %v", adoptTarget.Kind, err)
		}
	}
	place := func(scene string) error {
		return f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			_, err := creativecanvas.PlaceSceneExportsInTx(ctx, tx, creativecanvas.SceneExportPlacement{
				CanvasID: p.CanvasID, SceneNodeID: scene, DocumentID: documents[scene], Operation: uuid.NewString(),
				Rows: []creativecanvas.SceneExportRow{{Aspect: 2, Images: []creativecanvas.SceneExportImage{{
					UploadID: upload.ID, Title: "shot", BasedOn: creativecanvas.SceneExportBasedOn{SceneDocumentID: documents[scene], SceneRevision: 1, Pass: "lit"},
				}}}},
			})
			return err
		})
	}
	if err := f.a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		_, err := creativestaging.Lock(ctx, tx, upload.ID)
		return err
	}); !errors.Is(err, creativestaging.ErrUnavailable) {
		t.Fatalf("ordinary placement can see export uploads: %v", err)
	}
	if err := place(otherSceneID); !errors.Is(err, creativecanvas.ErrExportUploadUnavailable) {
		t.Fatalf("another scene can use the upload: %v", err)
	}
	if err := place(sceneID); err != nil {
		t.Fatal(err)
	}
	original, err := f.svc.IssueTicket(ctx, f.a, creativemedia.TicketInput{ContentRevisionID: *upload.ContentRevisionID, Role: "original", Purpose: "download"})
	if err != nil || original.Mime != "image/png" || original.ByteSize != int64(body.Len()) {
		t.Fatalf("original ticket: %+v %v", original, err)
	}
	display, err := f.svc.IssueTicket(ctx, f.a, creativemedia.TicketInput{ContentRevisionID: *upload.ContentRevisionID, Role: "display", Purpose: "display"})
	if err != nil || display.Mime != "image/png" || display.ByteSize >= original.ByteSize {
		t.Fatalf("display ticket: %+v %v", display, err)
	}
	if status, err := f.svc.ScheduleFactsProbe(ctx, f.a, *upload.ContentRevisionID); err != nil || status.State != "pending" {
		t.Fatalf("schedule large png facts probe: %+v %v", status, err)
	}
	f.drain(t, f.a)
	reader := f.svc.GenerationReaderFor(f.a)
	meta, err := reader.ResolveGenerationMedia(ctx, originalReference(t, f.db, "media-a", *upload.ContentRevisionID))
	if err != nil || meta.Width == nil || *meta.Width != 5600 || meta.Height == nil || *meta.Height != 2800 {
		t.Fatalf("large png facts after probe: %+v %v", meta, err)
	}
}

func TestTransparentDisplayRendition(t *testing.T) {
	f := setup(t)
	scopeFor := func(string) store.AccountScope { return f.a }
	encodePNG := func(img image.Image) []byte {
		var b bytes.Buffer
		if err := png.Encode(&b, img); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	encodeJPEG := func(img image.Image) []byte {
		var b bytes.Buffer
		if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 90}); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	// 1800x20 transparent PNG: left half transparent, right half opaque teal.
	trPNGImg := image.NewNRGBA(image.Rect(0, 0, 1800, 20))
	for y := range 20 {
		for x := 900; x < 1800; x++ {
			trPNGImg.SetNRGBA(x, y, color.NRGBA{R: 20, G: 180, B: 140, A: 255})
		}
	}
	// 1800x20 fully opaque 4-channel NRGBA PNG: display must stay JPEG.
	opaqueNRGBAImg := image.NewNRGBA(image.Rect(0, 0, 1800, 20))
	for y := range 20 {
		for x := range 1800 {
			opaqueNRGBAImg.SetNRGBA(x, y, color.NRGBA{R: 200, G: 120, B: 60, A: 255})
		}
	}
	// 1800x20 transparent WebP (left half alpha=0, right half opaque teal).
	trWebP, err := base64.StdEncoding.DecodeString("UklGRv4AAABXRUJQVlA4WAoAAAAQAAAABwcAEwAAQUxQSBoAAAABDzD/ERGCTMBi/dNqIMG8Ivo/AeimuvffZlZQOCC+AAAAMBAAnQEqCAcUAD4xGItEoiGhED1UACADBLS3cLsAjlj/3QAAG/LXoy8Ry16MvEctejLxHLXoy8Ry16MvD0h7Pfflr0ZeI5a9GXiOWvRl4jlr0ZeI5a9GXiOWvRl4jlr0ZeI5a9GXiOWvRl4jlr0VDLN4jlr0ZeI5a9GXiOWvRl4jlr0ZeI5a9FQAAP7/6dZAPXh39hWPPTFX4Z///pz/+nwtYg//8wA//pz/+nwtYg/+UCAAACA8Cv4JAAAAAA==")
	if err != nil {
		t.Fatal(err)
	}

	uploadDisplay := func(name, mime string, body []byte) (string, []byte) {
		t.Helper()
		view := f.uploadFile(t, f.a, name, mime, "image", body, creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: name}})
		asset, err := creativelibrary.GetAsset(t.Context(), f.a, view.Publication.ID)
		if err != nil {
			t.Fatal(err)
		}
		ticket, err := f.svc.IssueTicket(t.Context(), f.a, creativemedia.TicketInput{ContentRevisionID: asset.ContentRevisionID, Role: "display", Purpose: "display"})
		if err != nil {
			t.Fatal(err)
		}
		stream, err := f.svc.Open(t.Context(), scopeFor, ticket.URL[strings.Index(ticket.URL, "ticket=")+7:], asset.ContentRevisionID, "display", nil)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = stream.Body.Close() }()
		out, err := io.ReadAll(stream.Body)
		if err != nil {
			t.Fatal(err)
		}
		return stream.Mime, out
	}

	for _, tc := range []struct {
		name     string
		mime     string
		body     []byte
		wantMIME string
		wantTr   bool
	}{
		{"transparent png", "image/png", encodePNG(trPNGImg), "image/png", true},
		{"transparent webp", "image/webp", trWebP, "image/png", true},
		{"opaque 4ch png", "image/png", encodePNG(opaqueNRGBAImg), "image/jpeg", false},
		{"jpeg", "image/jpeg", encodeJPEG(opaqueNRGBAImg), "image/jpeg", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gotMIME, gotBytes := uploadDisplay(tc.name, tc.mime, tc.body)
			if gotMIME != tc.wantMIME {
				t.Fatalf("display mime = %s, want %s", gotMIME, tc.wantMIME)
			}
			decoded, _, err := image.Decode(bytes.NewReader(gotBytes))
			if err != nil {
				t.Fatal(err)
			}
			if decoded.Bounds().Dx() != f.cfg.DisplayMaxEdge {
				t.Fatalf("display width = %d, want %d", decoded.Bounds().Dx(), f.cfg.DisplayMaxEdge)
			}
			_, _, _, leftA := decoded.At(10, 8).RGBA()
			_, _, _, rightA := decoded.At(f.cfg.DisplayMaxEdge-10, 8).RGBA()
			if tc.wantTr {
				if leftA != 0 || rightA != 0xffff {
					t.Fatalf("alpha not preserved in PNG display: left=%d right=%d", leftA, rightA)
				}
			} else if leftA != 0xffff || rightA != 0xffff {
				t.Fatalf("opaque image display unexpectedly translucent: left=%d right=%d", leftA, rightA)
			}
		})
	}
}
