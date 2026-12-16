package storetest

import (
	"database/sql"
	"encoding/binary"
	"io"
	"net"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// NewCommitDropProxy starts a real PostgreSQL wire-protocol proxy that passes
// all traffic through until arm() is called, then drops the very next server
// CommandComplete for COMMIT after PostgreSQL has already committed on disk.
// Subsequent connections pass through so callers can verify read-back recovery.
func NewCommitDropProxy(t *testing.T, databaseURL string) (proxyURL string, arm func(), dropped *atomic.Bool) {
	t.Helper()
	u, err := url.Parse(databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	target := u.Host
	ctx := t.Context()
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var armed atomic.Bool
	dropped = &atomic.Bool{}
	var wg sync.WaitGroup
	var mu sync.Mutex
	connections := make(map[net.Conn]bool)
	wg.Go(func() {
		dialer := &net.Dialer{}
		for {
			client, err := listener.Accept()
			if err != nil {
				return
			}
			upstream, err := dialer.DialContext(ctx, "tcp", target)
			if err != nil {
				_ = client.Close()
				continue
			}
			mu.Lock()
			connections[client] = true
			connections[upstream] = true
			mu.Unlock()
			wg.Go(func() {
				defer func() {
					_ = client.Close()
					_ = upstream.Close()
					mu.Lock()
					delete(connections, client)
					delete(connections, upstream)
					mu.Unlock()
				}()
				copied := make(chan struct{})
				go func() {
					defer close(copied)
					_, _ = io.Copy(upstream, client)
					_ = upstream.Close()
				}()
				defer func() {
					_ = client.Close()
					_ = upstream.Close()
					<-copied
				}()
				for {
					var header [5]byte
					if _, err := io.ReadFull(upstream, header[:]); err != nil {
						return
					}
					length := int(binary.BigEndian.Uint32(header[1:])) - 4
					if length < 0 || length > 16<<20 {
						return
					}
					body := make([]byte, length)
					if _, err := io.ReadFull(upstream, body); err != nil {
						return
					}
					if header[0] == 'C' && string(body) == "COMMIT\x00" && armed.Load() && dropped.CompareAndSwap(false, true) {
						return
					}
					if _, err := client.Write(header[:]); err != nil {
						return
					}
					if _, err := client.Write(body); err != nil {
						return
					}
				}
			})
		}
	})
	t.Cleanup(func() {
		_ = listener.Close()
		mu.Lock()
		for c := range connections {
			_ = c.Close()
		}
		mu.Unlock()
		wg.Wait()
	})
	u.Host = listener.Addr().String()
	q := u.Query()
	q.Set("sslmode", "disable")
	u.RawQuery = q.Encode()
	return u.String(), func() { armed.Store(true) }, dropped
}

// WaitForLockWaiter polls pg_locks until an actual ungranted waiter exists in
// the current database matching lockType (and optional table name when relation
// is non-empty). This proves real wait direction instead of relying on sleeps.
func WaitForLockWaiter(t *testing.T, db *sql.DB, lockType, relation string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		var waiting int
		var err error
		if relation == "" {
			err = db.QueryRowContext(t.Context(), `
				SELECT count(*)
				FROM pg_locks l
				JOIN pg_stat_activity a ON a.pid = l.pid
				WHERE a.datname = current_database()
				  AND NOT l.granted
				  AND l.locktype = $1`, lockType).Scan(&waiting)
		} else {
			err = db.QueryRowContext(t.Context(), `
				SELECT count(*)
				FROM pg_locks l
				JOIN pg_stat_activity a ON a.pid = l.pid
				JOIN pg_class c ON c.oid = l.relation
				WHERE a.datname = current_database()
				  AND NOT l.granted
				  AND l.locktype = $1
				  AND c.relname = $2`, lockType, relation).Scan(&waiting)
		}
		if err != nil {
			t.Fatalf("query pg_locks: %v", err)
		}
		if waiting > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for pg_locks waiter (locktype=%q relation=%q)", lockType, relation)
}

// WaitForAdvisoryWaiter waits until a backend is blocked on a PostgreSQL
// advisory lock in the current database.
func WaitForAdvisoryWaiter(t *testing.T, db *sql.DB) {
	t.Helper()
	WaitForLockWaiter(t, db, "advisory", "")
}
