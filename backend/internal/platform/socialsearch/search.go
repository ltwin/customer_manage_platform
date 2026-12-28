// Package socialsearch adapts platform-native search to one page of image candidates.
package socialsearch

import (
	"context"
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const XHS = "xiaohongshu"
const MaxPage = 40

var (
	ErrQuery       = errors.New("invalid search")
	ErrAuth        = errors.New("provider access denied")
	ErrBusy        = errors.New("provider busy")
	ErrRemote      = errors.New("provider response unavailable")
	ErrBusiness    = errors.New("provider refused search")
	ErrUnavailable = errors.New("provider temporarily unavailable")
	ErrCredits     = errors.New("provider credits exhausted")
	ErrPageExpired = errors.New("invalid provider cursor")
	ErrSort        = errors.New("unsupported provider order")
	ErrPageBlocked = errors.New("provider pagination interrupted")
)

type Request struct {
	Platform string `json:"platform"`
	Query    string `json:"query"`
	Type     string `json:"type,omitempty"`
	Sort     string `json:"sort,omitempty"`
	Cursor   string `json:"cursor,omitempty"`
}

func (r Request) Normalize() (Request, error) {
	r.Query = strings.Join(strings.Fields(r.Query), " ")
	if r.Type == "" {
		r.Type = "image"
	}
	switch r.Type {
	case "image":
		if r.Sort != "" {
			return Request{}, ErrQuery
		}
	case "note":
		if r.Platform == Pinterest {
			return Request{}, ErrQuery
		}
		switch r.Sort {
		case "":
			r.Sort = "general"
		case "general", "time_descending", "like_count_descending", "collect_count_descending":
		default:
			return Request{}, ErrQuery
		}
	default:
		return Request{}, ErrQuery
	}
	if r.Query == "" || utf8.RuneCountInString(r.Query) > 100 || len(r.Cursor) > 80 || strings.ContainsAny(r.Query, "@/\\?#") || strings.Contains(strings.ToLower(r.Query), "site:") || strings.IndexFunc(r.Query, unicode.IsControl) >= 0 {
		return Request{}, ErrQuery
	}
	return r, nil
}

type Image struct {
	AI            *bool  `json:"ai,omitempty"`
	MissingSource bool   `json:"missing_source,omitempty"`
	Rank          int    `json:"rank,omitempty"`
	Board         bool   `json:"board_only,omitempty"`
	ID            string `json:"image_id"`
	Post          string `json:"post_id"`
	Title         string `json:"title"`
	Author        string `json:"author,omitempty"`
	Width         int    `json:"width,omitempty"`
	Height        int    `json:"height,omitempty"`
	Likes         int    `json:"likes,omitempty"`
	Summary       string `json:"summary,omitempty"`
	Published     int64  `json:"published,omitempty"`
	Favorites     int    `json:"favorites,omitempty"`
}

type Candidate struct {
	Image
	Original string `json:"original"`
	Preview  string `json:"preview,omitempty"`
	Page     string `json:"page"`
	Source   string `json:"source,omitempty"`
	Profile  string `json:"profile,omitempty"`
}

type Page struct {
	Batch    *BatchInfo  `json:"batch,omitempty"`
	Kind     string      `json:"kind,omitempty"`
	Sort     string      `json:"sort,omitempty"`
	Items    []Candidate `json:"items"`
	Next     string      `json:"next"`
	Cost     int         `json:"cost"`
	Provider string      `json:"provider"`
}
type Provider interface {
	Images(ctx context.Context, query, token string) (Page, error)
}
type Routes map[string]Provider

func (r Routes) Platforms() []string {
	var keys []string
	for k, v := range r {
		if v != nil {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	return keys
}

func (r Routes) Search(ctx context.Context, in Request, token string) (Page, error) {
	return r.SearchWith(ctx, in, token, Operation{})
}
func (r Routes) SearchWith(ctx context.Context, in Request, token string, op Operation) (Page, error) {
	q, err := in.Normalize()
	if err != nil || r[q.Platform] == nil || (q.Cursor == "") != (token == "") {
		return Page{}, ErrQuery
	}
	var p Page
	if q.Type == "note" {
		provider, ok := r[q.Platform].(NoteProvider)
		if !ok {
			return Page{}, ErrQuery
		}
		p, err = provider.Notes(ctx, q.Query, q.Sort, token)
	} else {
		if batch, ok := r[q.Platform].(interface {
			Collect(context.Context, string, string, Operation) (Page, error)
		}); ok {
			p, err = batch.Collect(ctx, q.Query, token, op)
		} else {
			p, err = r[q.Platform].Images(ctx, q.Query, token)
		}
	}
	p.Kind = q.Type
	p.Sort = q.Sort
	if err != nil {
		return Page{}, err
	}
	p.Items = Unique(p.Items)
	return p, nil
}

// Unique preserves ranking and siblings from a post. A post ID alone cannot identify a picture.
func Unique(items []Candidate) []Candidate {
	seen := map[string]bool{}
	urls := map[string]bool{}
	out := make([]Candidate, 0, len(items))
	for _, item := range items {
		if item.Original == "" || urls[item.Original] || (item.ID != "" && seen[item.ID]) {
			continue
		}
		urls[item.Original] = true
		seen[item.ID] = true
		out = append(out, item)
	}
	return out
}

// A batch cursor reads data already collected. Only a native cursor may
// initiate another provider search. Unknown providers default to one page.
func (r Routes) Paging() map[string]string {
	modes := map[string]string{}
	for _, key := range r.Platforms() {
		modes[key] = "single"
		if p, ok := r[key].(interface{ Paging() string }); ok {
			modes[key] = p.Paging()
		}
	}
	return modes
}
func (*SerpPins) Paging() string { return "native" }

func (*DataX) Paging() string { return "native" }
