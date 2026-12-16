package creativecanvas_test

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/realtime"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
)

type eventFrameWriter struct {
	header http.Header
	frames chan string
	mu     sync.Mutex
	buf    strings.Builder
}

func newEventFrameWriter() *eventFrameWriter {
	return &eventFrameWriter{header: http.Header{}, frames: make(chan string, 1000)}
}

func (w *eventFrameWriter) Header() http.Header { return w.header }
func (w *eventFrameWriter) WriteHeader(int)     {}
func (w *eventFrameWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.Write(p)
}
func (w *eventFrameWriter) Flush() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.buf.Len() > 0 {
		w.frames <- w.buf.String()
		w.buf.Reset()
	}
}

func nextEventFrame(t *testing.T, w *eventFrameWriter) string {
	t.Helper()
	select {
	case f := <-w.frames:
		return f
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for SSE frame")
		return ""
	}
}

func drainEventFrames(w *eventFrameWriter) []string {
	var out []string
	for {
		select {
		case f := <-w.frames:
			out = append(out, f)
		default:
			return out
		}
	}
}

func setupEventStreamStore(t *testing.T) (*sql.DB, *store.Store, store.AccountScope, store.AccountScope) {
	t.Helper()
	url := storetest.NewURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Exec(`INSERT INTO accounts(id,password_hash,status) VALUES ('canvas-a','test','active'),('canvas-b','test','active'); INSERT INTO creative_account_capabilities(account_id,read_enabled,manual_write_enabled) VALUES ('canvas-a',true,true),('canvas-b',true,true)`); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	return db, st, st.ScopeFor(auth.AccountContext{AccountID: "canvas-a"}), st.ScopeFor(auth.AccountContext{AccountID: "canvas-b"})
}

func serveCanvasEvents(t *testing.T, notifier realtime.Notifier, scope store.AccountScope, canvasID string, heartbeat time.Duration, reauth func() error) (*eventFrameWriter, chan struct{}, context.CancelFunc) {
	t.Helper()
	server := realtime.NewServer(notifier, realtime.Options{Heartbeat: heartbeat})
	stream, err := server.Open(t.Context(), scope, creativecanvas.EventSource{}, canvasID, "")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	w := newEventFrameWriter()
	finished := make(chan struct{})
	go func() {
		stream.Serve(ctx, w, reauth)
		close(finished)
	}()
	return w, finished, cancel
}

// initialOnlyNotifier emits only the initial wake-up so heartbeat-only recheck
// paths can be tested without any database notification waking the stream.
type initialOnlyNotifier struct{}

func (initialOnlyNotifier) SubscribeRealtime(context.Context, store.AccountScope, string, string) (<-chan struct{}, func(), error) {
	ch := make(chan struct{}, 1)
	ch <- struct{}{}
	return ch, func() {}, nil
}

func TestEventSourceInvalidationOnlyContract(t *testing.T) {
	t.Parallel()
	var src realtime.Source = creativecanvas.EventSource{}
	if src.Kind() != "canvas" {
		t.Fatalf("Kind() = %q, want canvas", src.Kind())
	}
	inv, ok := src.(realtime.InvalidationSource)
	if !ok {
		t.Fatal("EventSource must implement realtime.InvalidationSource")
	}
	if !inv.InvalidationOnly() {
		t.Fatal("EventSource.InvalidationOnly() must return true")
	}
}

func TestEventSourceSilentHeartbeatsAndRealPGNotifyWakeup(t *testing.T) {
	_, st, a, b := setupEventStreamStore(t)
	p := project(t, a)

	// Another account cannot open this canvas's event stream.
	otherServer := realtime.NewServer(st, realtime.Options{Heartbeat: 40 * time.Millisecond})
	if _, err := otherServer.Open(t.Context(), b, creativecanvas.EventSource{}, p.CanvasID, ""); !errors.Is(err, realtime.ErrUnavailable) {
		t.Fatalf("cross-account Open err = %v, want ErrUnavailable", err)
	}

	w, finished, cancel := serveCanvasEvents(t, st, a, p.CanvasID, 40*time.Millisecond, func() error { return nil })
	defer func() {
		cancel()
		<-finished
	}()

	const wantInvalidate = "event: invalidate\ndata: {}\n\n"
	const wantHeartbeat = ": heartbeat\n\n"

	if got := nextEventFrame(t, w); got != wantInvalidate {
		t.Fatalf("initial frame = %q, want %q", got, wantInvalidate)
	}
	for i := range 4 {
		if got := nextEventFrame(t, w); got != wantHeartbeat {
			t.Fatalf("idle heartbeat #%d = %q, want %q", i+1, got, wantHeartbeat)
		}
	}

	// A real committed canvas write triggers pg_notify and delivers an immediate invalidation.
	if _, err := creativecanvas.AddNode(t.Context(), a, command(t, creativecanvas.AddNodeInput{
		CanvasID:                 p.CanvasID,
		NodeID:                   "cwnode_" + uuid.NewString(),
		TypeKey:                  "core.text",
		ExpectedTopologyRevision: 1,
		X:                        20,
		Y:                        30,
	})); err != nil {
		t.Fatal(err)
	}

	gotWake := false
	for range 20 {
		f := nextEventFrame(t, w)
		if f == wantInvalidate {
			gotWake = true
			break
		}
		if f != wantHeartbeat {
			t.Fatalf("unexpected frame after committed write: %q", f)
		}
	}
	if !gotWake {
		t.Fatal("committed canvas write did not emit invalidate frame")
	}
}

func TestEventSourceHeartbeatReauthExpiredClosesWithoutUnavailable(t *testing.T) {
	_, st, a, _ := setupEventStreamStore(t)
	p := project(t, a)

	var expired atomic.Bool
	w, finished, cancel := serveCanvasEvents(t, st, a, p.CanvasID, 40*time.Millisecond, func() error {
		if expired.Load() {
			return errors.New("token expired")
		}
		return nil
	})
	defer func() {
		cancel()
		<-finished
	}()

	if got := nextEventFrame(t, w); got != "event: invalidate\ndata: {}\n\n" {
		t.Fatalf("initial frame = %q", got)
	}
	if got := nextEventFrame(t, w); got != ": heartbeat\n\n" {
		t.Fatalf("first idle heartbeat = %q", got)
	}

	expired.Store(true)
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("expired credential must close canvas event stream on heartbeat")
	}

	for _, f := range drainEventFrames(w) {
		if strings.Contains(f, "unavailable") {
			t.Fatalf("reauth failure must close directly without unavailable frame, got %q", f)
		}
		if f != ": heartbeat\n\n" {
			t.Fatalf("unexpected trailing frame after reauth failure: %q", f)
		}
	}
}

func TestEventSourceHeartbeatLostAccessSendsUnavailableAndCloses(t *testing.T) {
	t.Run("capability_revoked_on_heartbeat", func(t *testing.T) {
		db, _, a, _ := setupEventStreamStore(t)
		p := project(t, a)
		// Use initialOnlyNotifier so the stream has no wake-up after the first frame
		// and must detect revoked account access strictly via heartbeat recheck.
		w, finished, cancel := serveCanvasEvents(t, initialOnlyNotifier{}, a, p.CanvasID, 40*time.Millisecond, func() error { return nil })
		defer func() {
			cancel()
			<-finished
		}()

		if got := nextEventFrame(t, w); got != "event: invalidate\ndata: {}\n\n" {
			t.Fatalf("initial frame = %q", got)
		}
		if got := nextEventFrame(t, w); got != ": heartbeat\n\n" {
			t.Fatalf("first idle heartbeat = %q", got)
		}

		// Moving the account out of active revokes creative_read capability and
		// causes EventSource.Authorize to return realtime.ErrUnavailable.
		if _, err := db.Exec(`UPDATE accounts SET status = 'pending_verification' WHERE id = 'canvas-a'`); err != nil {
			t.Fatal(err)
		}

		select {
		case <-finished:
		case <-time.After(5 * time.Second):
			t.Fatal("revoked creative_read capability must close canvas event stream")
		}

		remaining := drainEventFrames(w)
		if len(remaining) == 0 {
			t.Fatal("expected unavailable frame before stream close")
		}
		const wantUnavailable = "event: unavailable\ndata: {}\n\n"
		if last := remaining[len(remaining)-1]; last != wantUnavailable {
			t.Fatalf("last frame = %q, want %q (all remaining: %q)", last, wantUnavailable, remaining)
		}
		for _, f := range remaining[:len(remaining)-1] {
			if f != ": heartbeat\n\n" {
				t.Fatalf("unexpected frame before unavailable: %q", f)
			}
		}
	})

	t.Run("canvas_deleted", func(t *testing.T) {
		db, st, a, _ := setupEventStreamStore(t)
		p := project(t, a)
		w, finished, cancel := serveCanvasEvents(t, st, a, p.CanvasID, 40*time.Millisecond, func() error { return nil })
		defer func() {
			cancel()
			<-finished
		}()

		if got := nextEventFrame(t, w); got != "event: invalidate\ndata: {}\n\n" {
			t.Fatalf("initial frame = %q", got)
		}
		if got := nextEventFrame(t, w); got != ": heartbeat\n\n" {
			t.Fatalf("first idle heartbeat = %q", got)
		}

		if _, err := db.Exec(`DELETE FROM creative_canvases WHERE id = $1`, p.CanvasID); err != nil {
			t.Fatal(err)
		}

		select {
		case <-finished:
		case <-time.After(5 * time.Second):
			t.Fatal("deleted canvas must close canvas event stream")
		}

		remaining := drainEventFrames(w)
		if len(remaining) == 0 {
			t.Fatal("expected unavailable frame after canvas deletion")
		}
		const wantUnavailable = "event: unavailable\ndata: {}\n\n"
		if last := remaining[len(remaining)-1]; last != wantUnavailable {
			t.Fatalf("last frame = %q, want %q (all remaining: %q)", last, wantUnavailable, remaining)
		}
		for _, f := range remaining[:len(remaining)-1] {
			if f != ": heartbeat\n\n" {
				t.Fatalf("unexpected frame before unavailable: %q", f)
			}
		}
	})
}
