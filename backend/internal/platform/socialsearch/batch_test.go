package socialsearch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func serverPins(t *testing.T, h http.HandlerFunc) *Silentflow {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	s := NewSilentflow("local", t.TempDir())
	s.base = srv.URL + "/"
	return s
}

var manualOp = Operation{ID: "op", Scope: "demo/board", Limit: 40, Budget: 82000}

func TestBatchPages(t *testing.T) {
	var posts, polls, reads atomic.Int32
	s := serverPins(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer local" || r.URL.Query().Has("token") {
			t.Error("authentication")
		}
		switch r.URL.Path {
		case "/" + actorPath:
			posts.Add(1)
			var in struct {
				MaxItems                                                           int
				SearchQueries                                                      []string
				IncludeDetails, IncludeComments, IncludeRelatedPins, ExcludeAiPins bool
			}
			if r.Method != "POST" || r.URL.Query().Get("maxTotalChargeUsd") != "0.082000" || json.NewDecoder(r.Body).Decode(&in) != nil || in.MaxItems != 40 || !in.IncludeDetails || in.IncludeComments || in.IncludeRelatedPins || in.ExcludeAiPins || len(in.SearchQueries) != 1 || in.SearchQueries[0] != "pose" {
				t.Error("wrong input")
			}
			_, _ = fmt.Fprint(w, `{"data":{"id":"run","status":"READY"}}`)
		case "/actor-runs/run":
			usage := 0
			if polls.Add(1) > 1 {
				usage = 80050
			}
			_, _ = fmt.Fprintf(w, `{"data":{"id":"run","status":"SUCCEEDED","defaultDatasetId":"data","usageTotalUsd":%f,"chargedEventCounts":{"apify-default-dataset-item":40}}}`, float64(usage)/1e6)
		case "/datasets/data/items":
			reads.Add(1)
			offset := 0
			if r.URL.Query().Get("offset") == "20" {
				offset = 20
			}
			if r.URL.Query().Get("limit") != "20" {
				t.Error("page size")
			}
			var rows []actorPin
			for i := 1; i <= 20; i++ {
				rows = append(rows, actorPin{ImageURL: fmt.Sprintf("https://i.pinimg.com/originals/%d.jpg", offset+i)})
			}
			_ = json.NewEncoder(w).Encode(rows)
		default:
			t.Error("unexpected path")
		}
	})
	result := make(chan Page, 2)
	for range 2 {
		go func() {
			p, e := s.Collect(t.Context(), "pose", "", manualOp)
			if e != nil {
				t.Error(e)
			}
			result <- p
		}()
	}
	first, again := <-result, <-result
	if first.Batch == nil || first.Batch.Settled != 80050 || first.Batch.Reserved != 82000 || first.Batch.Estimate != 80050 || len(first.Items) != 20 || again.Next != first.Next || posts.Load() != 1 || polls.Load() != 2 {
		t.Fatal("duplicate, incomplete or premature settlement")
	}
	fresh := NewSilentflow("local", s.dir)
	fresh.base = s.base
	last, e := fresh.Collect(t.Context(), "pose", first.Next, manualOp)
	if e != nil || last.Next != "" || len(last.Items) != 20 || last.Items[0].Rank != 21 || last.Batch.Seen != 40 || last.Batch.Total != 40 || reads.Load() != 2 {
		t.Fatal("dataset continuation", e)
	}
	end, e := fresh.next("pose", last.Batch.ID+":40", manualOp.Scope)
	if e != nil || len(end.Items) > 0 || end.Next != "" {
		t.Fatal("terminal page")
	}
	if _, e := fresh.next("pose", first.Next, "other"); !errors.Is(e, ErrPageExpired) {
		t.Fatal("scope")
	}
	if _, e := fresh.Collect(t.Context(), "changed", "", manualOp); !errors.Is(e, ErrQuery) {
		t.Fatal("request replay mismatch")
	}
	path := filepath.Join(s.dir, first.Batch.ID)
	raw, _ := os.ReadFile(path)
	var rec receipt
	if json.Unmarshal(raw, &rec) != nil {
		t.Fatal("receipt")
	}
	rec.Created = time.Now().Add(-9 * time.Hour)
	if writePrivate(path, rec) != nil {
		t.Fatal("expire")
	}
	if _, e := fresh.Collect(t.Context(), "pose", "", manualOp); !errors.Is(e, ErrPageExpired) || posts.Load() != 1 {
		t.Fatal("expired operation restarted")
	}
}
func TestBatchFailures(t *testing.T) {
	for _, tc := range []struct {
		status int
		want   error
	}{{429, ErrBusy}, {402, ErrCredits}, {500, ErrUnknownCharge}, {200, ErrUnknownCharge}} {
		var n atomic.Int32
		s := serverPins(t, func(w http.ResponseWriter, r *http.Request) { n.Add(1); w.WriteHeader(tc.status) })
		low := manualOp
		low.Budget--
		if _, err := s.Collect(t.Context(), "pose", "", low); !errors.Is(err, ErrCredits) || n.Load() != 0 {
			t.Fatal("charged before approval")
		}
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if _, err := s.Collect(ctx, "pose", "", manualOp); !errors.Is(err, context.Canceled) || n.Load() != 0 {
			t.Fatal("sent after cancel")
		}
		if _, err := s.Collect(t.Context(), "pose", "", manualOp); !errors.Is(err, tc.want) {
			t.Fatal(err)
		}
		if _, err := s.Collect(t.Context(), "pose", "", manualOp); err == nil || n.Load() != 1 {
			t.Fatal("reposted")
		}
	}
}
func TestBatchRecover(t *testing.T) {
	for _, state := range []string{"TIMED-OUT", "ABORTED", "FAILED"} {
		var posts, polls atomic.Int32
		s := serverPins(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/" + actorPath:
				posts.Add(1)
				_, _ = fmt.Fprint(w, `{"data":{"id":"id","status":"RUNNING"}}`)
			case "/actor-runs/id":
				if polls.Add(1) == 1 {
					w.WriteHeader(503)
					return
				}
				_, _ = fmt.Fprintf(w, `{"data":{"id":"id","status":"%s","defaultDatasetId":"data","usageTotalUsd":0.00205,"chargedEventCounts":{"apify-default-dataset-item":1}}}`, state)
			default:
				_, _ = fmt.Fprint(w, `[{"imageUrl":"https://i.pinimg.com/a.jpg"}]`)
			}
		})
		_, e := s.Collect(t.Context(), "pose", "", manualOp)
		if !errors.Is(e, ErrCollecting) {
			t.Fatal(e)
		}
		page, e := s.Collect(t.Context(), "pose", "", manualOp)
		if e != nil || !page.Batch.Partial || page.Batch.Settled != 2050 || len(page.Items) != 1 || posts.Load() != 1 {
			t.Fatal("lost partial", e)
		}
	}
}
func TestBatchPhoto(t *testing.T) {
	p := actorPin{ImageURL: "https://i.pinimg.com/ok.jpg", URL: "https://www.pinterest.com/pin/e1_fake/"}
	x, ok := p.photo(3)
	if !ok || !x.MissingSource || x.AI != nil {
		t.Fatal("opaque pin")
	}
	p.Board.URL = "https://www.pinterest.com/example/collection/"
	x, _ = p.photo(3)
	if !x.Board {
		t.Fatal("board")
	}
	p.URL = "https://www.pinterest.com/pin/1234/"
	p.AI = new(bool)
	y, _ := p.photo(4)
	if y.Board || y.Page != p.URL || x.ID != y.ID || y.AI == nil || *y.AI {
		t.Fatal("direct pin")
	}
	p.Video = true
	if _, ok := p.photo(1); ok {
		t.Fatal("video")
	}
	p.Video = false
	for _, bad := range []string{"http://i.pinimg.com/a.jpg", "https://i.pinimg.com/a.jpg?token=x", "https://x.example/a.jpg", "https://i.pinimg.com/file.svg"} {
		p.ImageURL = bad
		if _, ok := p.photo(1); ok {
			t.Fatal("media policy")
		}
	}
}
func TestBatchRoutes(t *testing.T) {
	for mask := 0; mask < 4; mask++ {
		routes := Routes{}
		if mask&1 != 0 {
			routes[XHS] = NewDataX("x")
		}
		if mask&2 != 0 {
			routes[Pinterest] = NewSilentflow("x", t.TempDir())
		}
		modes := routes.Paging()
		if (modes[XHS] == "native") != (mask&1 != 0) || (modes[Pinterest] == "batch") != (mask&2 != 0) {
			t.Fatal("configuration", mask)
		}
	}
}

func TestBatchStopAndSettle(t *testing.T) {
	started, stop := make(chan struct{}), make(chan struct{})
	s := serverPins(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/" + actorPath:
			_, _ = fmt.Fprint(w, `{"data":{"id":"run","status":"RUNNING"}}`)
		case "/actor-runs/run/abort":
			if r.Method != "POST" {
				t.Error("abort method")
			}
			close(stop)
			_, _ = fmt.Fprint(w, `{"data":{"id":"run","status":"ABORTING"}}`)
		case "/actor-runs/run":
			close(started)
			select {
			case <-stop:
			case <-time.After(time.Second * 3):
				t.Error("abort blocked")
			}
			_, _ = fmt.Fprint(w, `{"data":{"id":"run","status":"ABORTED","defaultDatasetId":"pins","usageTotalUsd":0.00205,"chargedEventCounts":{"apify-default-dataset-item":1}}}`)
		default:
			_, _ = fmt.Fprint(w, `[{"imageUrl":"https://i.pinimg.com/example.jpg"}]`)
		}
	})
	end := make(chan Page, 1)
	go func() {
		page, e := s.Collect(t.Context(), "pose", "", manualOp)
		if e != nil {
			t.Error(e)
		}
		end <- page
	}()
	select {
	case <-started:
	case <-time.After(time.Second * 4):
		t.Fatal("no poll")
	}
	if e := s.Stop(t.Context(), "elsewhere", manualOp.ID); !errors.Is(e, ErrPageExpired) {
		t.Fatal("scope")
	}
	if e := s.Stop(t.Context(), manualOp.Scope, manualOp.ID); e != nil {
		t.Fatal(e)
	}
	r := <-end
	if r.Batch == nil || !r.Batch.Partial || r.Batch.Settled != 2050 {
		t.Fatal("partial bill")
	}
	if amount, err := s.Bill(t.Context(), r.Batch.ID); err != nil || amount != 2050 {
		t.Fatal("cached bill")
	}
}

func TestBatchShortAndDuplicate(t *testing.T) {
	for _, count := range []int{0, 7, 20, 40} {
		s := serverPins(t, func(w http.ResponseWriter, r *http.Request) {
			rows := []actorPin{}
			end := min(count, 20)
			if r.URL.Query().Get("offset") == "20" && count == 20 {
				end = 0
			}
			for i := 0; i < end; i++ {
				rows = append(rows, actorPin{ImageURL: fmt.Sprintf("https://i.pinimg.com/%d.png", i)})
			}
			_ = json.NewEncoder(w).Encode(rows)
		})
		rows, raw, err := s.readBatch(t.Context(), "data", 40)
		if err != nil || raw != count || len(rows) != min(count, 20) {
			t.Fatal(count, raw, len(rows), err)
		}
	}
}
