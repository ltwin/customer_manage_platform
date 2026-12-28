package socialsearch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	nativePath  = "acts/imbuedata~pinterest-search-scraper/runs"
	nativeBuild = "1.0.7"
	PageReserve = 60000
)

type ImbueData struct{ *Silentflow }

func NewImbueData(key, dir string) *ImbueData { return &ImbueData{NewSilentflow(key, dir)} }
func (*ImbueData) Paging() string             { return "metered" }

// Only a local receipt ID crosses the boundary into the private page cache.
// The actual position is never part of the browser or tool response.
type position struct {
	Bookmark string `json:"bookmark,omitempty"`
	Offset   int    `json:"resumeOffset,omitempty"`
}

func (p position) key() string { return digest(p.Bookmark, strconv.Itoa(p.Offset)) }

type nativeCursor struct {
	From    position
	To      position
	History []string
	Images  []string
}
type resumeRecord struct {
	position
	Done  *bool `json:"done"`
	Total *int  `json:"totalCollected"`
}
type pinRow struct {
	Type   string          `json:"type"`
	Title  string          `json:"title"`
	Alt    string          `json:"auto_alt_text"`
	SEO    string          `json:"seo_alt_text"`
	Error  json.RawMessage `json:"error"`
	Code   string          `json:"code"`
	Images map[string]struct {
		URL           string
		Width, Height int
	}
	Board  struct{ URL string }
	Pinner struct {
		Name string `json:"full_name"`
	}
}

var boardPath = regexp.MustCompile(`^/[a-zA-Z0-9_-]+/[^/?#%\\]+/?$`)

func nativePhotos(rows []pinRow) ([]Candidate, string) {
	var photos []Candidate
	reason := ""
	for i, r := range rows {
		if r.Code == "FREE_PLAN_CAP" {
			reason = "plan"
			break
		}
		if r.Type != "pin" || len(r.Error) > 0 && string(r.Error) != "null" {
			reason = "refused"
			break
		}
		src := r.Images["orig"]
		p := actorPin{ImageURL: src.URL, Width: src.Width, Height: src.Height, Title: r.Title, Alt: r.Alt, Sizes: map[string]string{}}
		if p.Alt == "" {
			p.Alt = r.SEO
		}
		if boardPath.MatchString(r.Board.URL) && !strings.Contains(r.Board.URL, "..") {
			p.Board.URL = "https://www.pinterest.com" + r.Board.URL
		}
		p.Pinner.Name = r.Pinner.Name
		for _, key := range []string{"474x", "736x", "236x"} {
			p.Sizes[key] = r.Images[key].URL
		}
		if photo, ok := p.photo(i + 1); ok {
			photos = append(photos, photo)
		}
	}
	return Unique(photos), reason
}

func advance(cur *nativeCursor, pos resumeRecord, n int, images []Candidate) string {
	if pos.Done == nil || pos.Total == nil || *pos.Total != n || pos.Offset < 0 || len(pos.Bookmark) > 32768 {
		return "missing"
	}
	cur.To = pos.position

	cur.History = append(cur.History, cur.From.key())
	seen := make(map[string]bool, len(cur.Images))
	for _, id := range cur.Images {
		seen[id] = true
	}
	added := 0
	for _, im := range images {
		if !seen[im.ID] {
			cur.Images = append(cur.Images, im.ID)
			added++
		}
	}
	if *pos.Done {
		return "done"
	}
	if pos.position == (position{}) {
		return "missing"
	}
	if slices.Contains(cur.History, pos.key()) || pos.Bookmark == cur.From.Bookmark && pos.Offset <= cur.From.Offset {
		return "stalled"
	}
	if added == 0 {
		return "duplicate"
	}
	return ""
}

func (s *ImbueData) Collect(ctx context.Context, query, token string, op Operation) (Page, error) {
	if op.Scope == "" || op.ID == "" || s.key == "" || s.dir == "" {
		return Page{}, ErrCredits
	}
	signature := digest(nativePath, nativeBuild, op.Scope, query, "pins")
	cur := &nativeCursor{}
	if token != "" {
		if len(token) != 64 || !apifyID.MatchString(token) {
			return Page{}, ErrPageExpired
		}
		var prev receipt
		b, e := os.ReadFile(filepath.Join(s.dir, token))
		if e != nil || json.Unmarshal(b, &prev) != nil || prev.Fingerprint != signature || prev.Native == nil || prev.ID != token || prev.Status != "ready" || prev.Reason != "" || time.Since(prev.Created) >= 8*time.Hour {
			return Page{}, ErrPageExpired
		}
		cur.From = prev.Native.To
		cur.History = prev.Native.History
		cur.Images = prev.Native.Images
	}
	id := digest(signature, token, cur.From.key())
	if token == "" {
		// Follow one immutable generation per expired first page. Never rotate
		// on the wall-clock boundary while a submission or a fresh page exists.
		for {
			var prev receipt
			b, e := os.ReadFile(filepath.Join(s.dir, id))
			if e != nil || json.Unmarshal(b, &prev) != nil || prev.Status != "ready" || time.Since(prev.Created) < 8*time.Hour {
				break
			}
			id = digest(id, prev.Created.UTC().Format(time.RFC3339Nano))
		}
	}
	return s.collect(ctx, query, op, id, signature, min(PageReserve, op.Budget), cur)
}
func (s *Silentflow) startNative(ctx context.Context, query string, from position, cap int) (actorRun, error) {
	opts := url.Values{"build": {nativeBuild}, "timeout": {"90"}, "waitForFinish": {"0"}, "restartOnError": {"false"}, "memory": {"256"}, "maxTotalChargeUsd": {fmt.Sprintf("%.6f", float64(cap)/1e6)}}
	return s.run(ctx, nativePath+"?"+opts.Encode(), struct {
		Query string `json:"query"`
		position
	}{query, from})
}

func (s *Silentflow) readNative(ctx context.Context, run actorRun, r *receipt) ([]Candidate, error) {
	if !apifyID.MatchString(run.Dataset) {
		return nil, ErrRemote
	}
	var rows []pinRow
	if err := s.call(ctx, "datasets/"+run.Dataset+"/items?format=json&clean=true&limit=100", nil, &rows); err != nil || rows == nil || len(rows) > MaxPage {
		return nil, ErrRemote
	}
	items, reason := nativePhotos(rows)
	r.RawCount, r.Delivered = len(rows), len(rows)
	if reason != "" {
		r.Reason = reason
		r.Partial = true
		return items, nil
	}
	if r.Partial {
		r.Reason = "stopped"
		return items, nil
	}
	var pos resumeRecord
	if !apifyID.MatchString(run.Store) || s.call(ctx, "key-value-stores/"+run.Store+"/records/RESUME", nil, &pos) != nil {
		r.Reason = "missing"
	} else {
		r.Reason = advance(r.Native, pos, len(rows), items)
	}
	return items, nil
}
func (s *ImbueData) Stop(ctx context.Context, scope, operation string) error {
	raw, e := os.ReadFile(filepath.Join(s.dir, digest("stop", scope, operation)+".ref"))
	if e != nil || len(raw) != 64 || !apifyID.Match(raw) {
		return ErrPageExpired
	}
	return s.stop(ctx, string(raw))
}
