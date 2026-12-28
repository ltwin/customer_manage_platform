package socialsearch

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
)

const notesEndpoint = "https://mcp.socialdatax.com/socialdatax/api/v1/xhs/note/search"

const albumEndpoint = "https://mcp.socialdatax.com/socialdatax/api/v1/xhs/note/detail"

func (s *DataX) Album(ctx context.Context, post string) (Page, error) {
	if !postPattern.MatchString(post) {
		return Page{}, ErrQuery
	}
	return s.fetch(ctx, albumEndpoint, map[string]string{"note_id": post}, func(data []byte) (Page, error) {
		var detail struct {
			noteResult
			Code    json.RawMessage `json:"code"`
			Content string          `json:"content"`
			Points  struct {
				Cost int `json:"cost"`
			} `json:"points"`
		}
		if json.Unmarshal(data, &detail) != nil {
			return Page{}, ErrRemote
		}
		if len(detail.Code) > 0 {
			return Page{}, dataXFailure(detail.Code)
		}
		if detail.Note != post || detail.Category != "image" || len(detail.Group) == 0 || len(detail.Group) > MaxPage {
			return Page{}, ErrRemote
		}
		detail.Summary = detail.Content
		page := Page{Kind: "album", Provider: "socialdatax", Cost: detail.Points.Cost}
		page.addNote(detail.noteResult)
		page.Items = Unique(page.Items)
		if len(page.Items) == 0 {
			return Page{}, ErrRemote
		}
		return page, nil
	})
}

type NoteProvider interface {
	Notes(ctx context.Context, query, sort, token string) (Page, error)
}

func (s *DataX) Notes(ctx context.Context, query, sort, token string) (Page, error) {
	return s.fetch(ctx, notesEndpoint, map[string]string{"keyword": query, "note_type": "image", "sort_type": sort, "page_token": token}, parseNotes)
}

type noteImage struct {
	URL    string `json:"image_url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}
type noteResult struct {
	result
	Source    string      `json:"note_url"`
	Category  string      `json:"note_type"`
	Cover     string      `json:"cover_image_url"`
	Group     []noteImage `json:"image_items"`
	Summary   string      `json:"summary"`
	Published int64       `json:"publish_time"`
	Ad        bool        `json:"is_ad"`
	Writer    struct {
		Name    string `json:"name"`
		Profile string `json:"profile_url"`
	} `json:"author"`
}

func publicLink(raw, prefix string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "www.xiaohongshu.com" || u.User != nil || !strings.HasPrefix(u.Path, prefix) || len(raw) > 4096 {
		return ""
	}
	return raw
}

func parseNotes(data []byte) (Page, error) {
	var response struct {
		Code   json.RawMessage `json:"code"`
		Items  []noteResult    `json:"items"`
		Next   string          `json:"next_page_token"`
		Points struct {
			Cost int `json:"cost"`
		} `json:"points"`
	}
	if err := json.Unmarshal(data, &response); err != nil {
		return Page{}, ErrRemote
	}
	if len(response.Code) > 0 {
		return Page{}, dataXFailure(response.Code)
	}
	if response.Items == nil || len(response.Items) > MaxPage || len(response.Next) > 32768 {
		return Page{}, ErrRemote
	}
	page := Page{Provider: "socialdatax", Cost: response.Points.Cost, Next: response.Next}
	for _, note := range response.Items {
		page.addNote(note)
	}
	return page, nil
}

func (page *Page) addNote(note noteResult) {
	if note.Ad || !postPattern.MatchString(note.Note) || (note.Category != "" && note.Category != "image") {
		return
	}
	if len(note.Group) == 0 && note.Cover != "" {
		note.Group = []noteImage{{URL: note.Cover}}
	}
	first := true
	for _, pic := range note.Group {
		u, err := url.Parse(pic.URL)
		if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || !strings.HasSuffix(u.Hostname(), ".xhscdn.com") || len(pic.URL) > 2048 {
			continue
		}
		// CDN variants have expiring paths, transform suffixes and signed queries.
		key, _, _ := strings.Cut(u.Path, "!")
		if i := strings.LastIndex(key, "/"); i >= 0 {
			key = key[i+1:]
		}
		if key == "" {
			continue
		}
		img := Image{ID: fmt.Sprintf("%x", sha256.Sum256([]byte(key)))[:24], Post: note.Note, Title: short(note.Title, 60), Author: short(note.Writer.Name, 24), Likes: note.Likes, Favorites: note.Collects, Width: pic.Width, Height: pic.Height, Published: note.Published}
		if first {
			img.Summary = short(note.Summary, 240)
			first = false
		}
		// Private source links never enter a tool result or a canvas revision.
		preview := PublicPreview(pic.URL, 960)
		page.Items = append(page.Items, Candidate{Image: img, Preview: preview, Original: pic.URL, Page: "https://www.xiaohongshu.com/explore/" + note.Note, Source: publicLink(note.Source, "/explore/"+note.Note), Profile: publicLink(note.Writer.Profile, "/user/profile/")})
	}
}

func PublicPreview(raw string, side int) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "sns-img-qc.xhscdn.com" || u.User != nil || (u.RawQuery != "imageView2/2/format/png" && u.RawQuery != "imageView2/2/format/webp") {
		return ""
	}
	u.RawQuery = fmt.Sprintf("imageView2/2/w/%d/h/%d/format/jpg", side, side)
	return u.String()
}
