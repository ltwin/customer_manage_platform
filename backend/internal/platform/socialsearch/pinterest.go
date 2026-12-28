package socialsearch

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const Pinterest = "pinterest"

type SerpPins struct {
	key    string
	client *http.Client
}

func NewSerpPins(key string) *SerpPins {
	return &SerpPins{key: strings.TrimSpace(key), client: &http.Client{
		Timeout:       65 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// Each request fetches just one page. Keep all parameters except the opaque
// continuation constant. Do not follow links or log URLs containing the key.
func (s *SerpPins) Images(ctx context.Context, query, token string) (Page, error) {
	if s.key == "" {
		return Page{}, ErrAuth
	}
	values := url.Values{"api_key": {s.key}, "engine": {"pinterest"}, "type": {"pins"}, "less_ai": {"true"}, "q": {query}}
	if token != "" {
		values.Set("next_page_token", token)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://serpapi.com/search.json?"+values.Encode(), nil)
	if err != nil {
		return Page{}, ErrQuery
	}
	resp, err := s.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return Page{}, ctx.Err()
		}
		return Page{}, ErrRemote
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case 401, 403:
		return Page{}, ErrAuth
	case 429:
		return Page{}, ErrBusy
	case 502, 503, 504:
		return Page{}, ErrUnavailable
	case 200:
	default:
		return Page{}, ErrRemote
	}
	const limit = 4 << 20
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(raw) > limit {
		return Page{}, ErrRemote
	}
	return parsePins(raw)
}

type pin struct {
	ID        string `json:"pin_id"`
	Link      string `json:"pin_link"`
	Title     string `json:"title"`
	Alt       string `json:"alt_text"`
	Thumbnail string `json:"thumbnail"`
	Original  string `json:"original"`
	Width     int    `json:"original_width"`
	Height    int    `json:"original_height"`
	Pinner    struct {
		Name string `json:"name"`
	} `json:"pinner"`
	Board struct {
		Link string `json:"link"`
	} `json:"board"`
}

func pinURL(raw, host string) string {
	u, e := url.Parse(raw)
	if e != nil || u.Scheme != "https" || u.Host != host || u.User != nil || len(raw) > 2048 || len(u.Path) < 2 || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	return u.String()
}
func parsePins(raw []byte) (Page, error) {
	var resp struct {
		Meta struct {
			Status string `json:"status"`
		} `json:"search_metadata"`
		Error  string `json:"error"`
		Pins   []pin  `json:"pins"`
		Paging struct {
			Next string `json:"next_page_token"`
		} `json:"serpapi_pagination"`
	}
	if json.Unmarshal(raw, &resp) != nil {
		return Page{}, ErrRemote
	}
	if resp.Meta.Status != "Success" || resp.Error != "" {
		return Page{}, ErrBusiness
	}
	if resp.Pins == nil || len(resp.Pins) > MaxPage || len(resp.Paging.Next) > 32768 {
		return Page{}, ErrRemote
	}
	page := Page{Provider: "serpapi", Next: resp.Paging.Next}
	for _, p := range resp.Pins {
		original := pinURL(p.Original, "i.pinimg.com")
		source := pinURL(p.Link, "www.pinterest.com")
		// Encrypted pin IDs cannot be turned into permalinks. Preserve the
		// public board when supplied and identify its scope in the picker.
		if !strings.HasPrefix(source, "https://www.pinterest.com/pin/") {
			source = pinURL(p.Board.Link, "www.pinterest.com")
		}
		if original == "" || source == "" || p.ID == "" {
			continue
		}
		title := p.Title
		if title == "" {
			title = p.Alt
		}
		id := fmt.Sprintf("pin_%x", sha256.Sum256([]byte(original)))[:28]
		page.Items = append(page.Items, Candidate{
			Image:    Image{ID: id, Post: id, Title: short(title, 60), Author: short(p.Pinner.Name, 24), Width: p.Width, Height: p.Height, Board: !strings.HasPrefix(source, "https://www.pinterest.com/pin/")},
			Original: original, Preview: pinURL(p.Thumbnail, "i.pinimg.com"), Page: source,
		})
	}
	if len(resp.Pins) > 0 && len(page.Items) == 0 {
		return Page{}, ErrRemote
	}
	return page, nil
}
