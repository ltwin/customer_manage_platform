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
	ErrQuery    = errors.New("invalid search")
	ErrAuth     = errors.New("provider access denied")
	ErrBusy     = errors.New("provider busy")
	ErrRemote   = errors.New("provider response unavailable")
	ErrBusiness = errors.New("provider refused search")
)

type Request struct {
	Platform string `json:"platform"`
	Query    string `json:"query"`
	Type     string `json:"type,omitempty"`
	Cursor   string `json:"cursor,omitempty"`
}

func (r Request) Normalize() (Request, error) {
	r.Query = strings.Join(strings.Fields(r.Query), " ")
	if r.Type == "" {
		r.Type = "image"
	}
	if r.Type != "image" || r.Query == "" || utf8.RuneCountInString(r.Query) > 100 || len(r.Cursor) > 80 || strings.ContainsAny(r.Query, "@/\\?#") || strings.Contains(strings.ToLower(r.Query), "site:") || strings.IndexFunc(r.Query, unicode.IsControl) >= 0 {
		return Request{}, ErrQuery
	}
	return r, nil
}

type Image struct {
	ID        string `json:"image_id"`
	Post      string `json:"post_id"`
	Title     string `json:"title"`
	Author    string `json:"author,omitempty"`
	Width     int    `json:"width,omitempty"`
	Height    int    `json:"height,omitempty"`
	Likes     int    `json:"likes,omitempty"`
	Favorites int    `json:"favorites,omitempty"`
}

type Candidate struct {
	Image
	Original string `json:"original"`
	Preview  string `json:"preview,omitempty"`
	Page     string `json:"page"`
}

type Page struct {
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
	q, err := in.Normalize()
	if err != nil || r[q.Platform] == nil || (q.Cursor == "") != (token == "") {
		return Page{}, ErrQuery
	}
	p, err := r[q.Platform].Images(ctx, q.Query, token)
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
