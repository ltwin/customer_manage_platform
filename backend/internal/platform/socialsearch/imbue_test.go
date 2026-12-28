package socialsearch

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func syntheticPin(n int) pinRow {
	var p pinRow
	raw := fmt.Sprintf(`{"type":"pin","images":{"orig":{"url":"https://i.pinimg.com/originals/%d.jpg","width":900,"height":1200}},"board":{"url":"/artist/poses/"}}`, n)
	if json.Unmarshal([]byte(raw), &p) != nil {
		panic("fixture")
	}
	return p
}

func TestNativeResume(t *testing.T) {
	pageSize := []int{18, 25, 20, 5, 9, 13, 14, 22, 17, 18}
	var posts atomic.Int32
	bookmark := func(i int) string {
		if i == 0 {
			return ""
		}
		return strings.Repeat(fmt.Sprint(i), 2064)
	}
	var charge atomic.Int32
	s := &ImbueData{serverPins(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer local" {
			t.Error("missing auth")
		}
		i := int(posts.Load())
		switch r.URL.Path {
		case "/" + nativePath:
			var body map[string]any
			if i >= 10 || json.NewDecoder(r.Body).Decode(&body) != nil || body["query"] != "test" || i == 0 && len(body) != 1 || i > 0 && (len(body) != 2 || body["bookmark"] != bookmark(i)) || r.URL.Query().Get("maxTotalChargeUsd") != "0.060000" {
				t.Error("unexpected post")
				return
			}
			posts.Add(1)
			_, _ = fmt.Fprint(w, `{"data":{"id":"task","status":"READY"}}`)
		case "/actor-runs/task":
			n := pageSize[i-1]
			if charge.Add(1) == 1 {
				n = 0
			}
			_, _ = fmt.Fprintf(w, `{"data":{"id":"task","status":"SUCCEEDED","defaultDatasetId":"d","defaultKeyValueStoreId":"k","usageTotalUsd":%.6f,"chargedEventCounts":{"apify-default-dataset-item":%d}}}`, float64(n*2000+50)/1e6, n)
		case "/datasets/d/items":
			var rows []pinRow
			k := 0
			for _, n := range pageSize[:i-1] {
				k += n
			}
			for j := range pageSize[i-1] {
				rows = append(rows, syntheticPin(k+j))
			}
			_ = json.NewEncoder(w).Encode(rows)
		case "/key-value-stores/k/records/RESUME":
			_ = json.NewEncoder(w).Encode(map[string]any{"bookmark": bookmark(i), "resumeOffset": 0, "done": i == 10, "totalCollected": pageSize[i-1]})
		default:
			t.Error("bad route")
		}
	})}
	op := manualOp
	op.Budget = 100
	if _, e := s.Collect(t.Context(), "test", "", op); !errors.Is(e, ErrCredits) || posts.Load() != 0 {
		t.Fatal("budget")
	}
	op.Budget = PageReserve
	token := ""
	var all []Candidate
	for i, n := range pageSize {
		var wg sync.WaitGroup
		out := make(chan Page, 3)
		for j := range 3 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				x := op
				x.ID = fmt.Sprint(i, "/", j)
				p, e := s.Collect(t.Context(), "test", token, x)
				if e != nil {
					t.Error(e)
					return
				}
				out <- p
			}()
		}
		wg.Wait()
		close(out)
		for p := range out {
			if len(p.Items) != n || p.Batch.Page != i+1 || p.Batch.Settled != n*2000+50 || p.Batch.Delivered != n || p.Items[0].AI != nil || !p.Items[0].Board || p.Items[0].Title != "" {
				t.Fatalf("page %d %#v", i, p.Batch)
			}
			token = p.Next
			all = Unique(append(all, p.Items...))
		}
		if int(posts.Load()) != i+1 || (i == 9) != (token == "") {
			t.Fatal("duplicated or stalled", i)
		}
		if i == 1 {
			if len(all) != 43 {
				t.Fatal("missing")
			}
			for j := range 20 {
				if all[j].Original != fmt.Sprintf("https://i.pinimg.com/originals/%d.jpg", j) {
					t.Fatal("order")
				}
			}
			other := op
			other.Scope = "other"
			if _, e := s.Collect(t.Context(), "test", token, other); !errors.Is(e, ErrPageExpired) {
				t.Fatal("cross scope")
			}
			if _, e := s.Collect(t.Context(), "changed", token, op); !errors.Is(e, ErrPageExpired) {
				t.Fatal("query")
			}
		}
		restarted := NewImbueData("local", s.dir)
		restarted.base = s.base
		s = restarted
	}
}

func TestNativeFailures(t *testing.T) {
	a := syntheticPin(1)
	b := a
	b.Board.URL = "//other/board/"
	c := a
	c.Images = nil
	invalid := pinRow{Error: json.RawMessage("422")}
	for _, tt := range []struct {
		rows   []pinRow
		n      int
		reason string
	}{
		{[]pinRow{invalid}, 0, "refused"}, {[]pinRow{a, invalid}, 1, "refused"}, {[]pinRow{a, {Code: "FREE_PLAN_CAP"}}, 1, "plan"}, {[]pinRow{a, b, c}, 1, ""},
	} {
		v, reason := nativePhotos(tt.rows)
		if len(v) != tt.n || reason != tt.reason {
			t.Error("business error", reason)
		}
	}
	if v, _ := nativePhotos([]pinRow{b}); !v[0].MissingSource {
		t.Fatal("board")
	}
	cur := &nativeCursor{}
	step := func(key string, offset, n int, done bool, want string) {
		pos := resumeRecord{position{key, offset}, &done, &n}
		var images []Candidate
		if n > 0 {
			images, _ = nativePhotos([]pinRow{syntheticPin(n)})
		}
		if reason := advance(cur, pos, n, images); reason != want {
			t.Errorf("%s != %s", reason, want)
		}
		cur.From = cur.To
	}
	step("", 3, 3, false, "")
	step("", 6, 4, false, "")
	step("a", 0, 20, false, "")
	step("a", 2, 2, false, "")
	step("b", 0, 6, false, "")
	step("a", 0, 20, false, "stalled")
	step("a", 0, 20, false, "stalled")
	step("c", 0, 0, false, "duplicate")
	step("", 0, 0, true, "done")
	step("", 0, 0, false, "missing")
	var posted int
	s := &ImbueData{serverPins(t, func(w http.ResponseWriter, r *http.Request) { posted++; w.WriteHeader(503) })}
	for i := range 2 {
		op := manualOp
		op.ID = fmt.Sprint(i)
		if _, err := s.Collect(t.Context(), "lost", "", op); !errors.Is(err, ErrUnknownCharge) {
			t.Fatal("lost", err)
		}
	}
	if posted != 1 {
		t.Fatal("resubmitted")
	}
	expired := receipt{Created: time.Now().Add(-9 * time.Hour), Status: "ready", Native: &nativeCursor{}}
	id := digest("expired")
	expired.ID = id
	expired.Fingerprint = digest(nativePath, nativeBuild, manualOp.Scope, "expired", "pins")
	if e := writePrivate(filepath.Join(s.dir, id), expired); e != nil {
		t.Fatal(e)
	}
	if _, err := s.Collect(t.Context(), "expired", id, manualOp); !errors.Is(err, ErrPageExpired) {
		t.Fatal("expired")
	}
	files, _ := os.ReadDir(s.dir)
	for _, f := range files {
		if info, _ := f.Info(); info.Mode().Perm()&0077 != 0 {
			t.Fatal("public")
		}
	}
}
