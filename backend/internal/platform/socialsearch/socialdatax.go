package socialsearch

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type DataX struct {
	key    string
	client *http.Client
}

var _ Provider = (*DataX)(nil)

func NewDataX(key string) *DataX {
	return &DataX{key: strings.TrimSpace(key), client: &http.Client{
		Timeout:       65 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

const endpoint = "https://mcp.socialdatax.com/socialdatax/api/v1/xhs/image/search"

func (s *DataX) Images(ctx context.Context, query, token string) (Page, error) {
	return s.fetch(ctx, endpoint, map[string]string{"keyword": query, "page_token": token}, parseDataX)
}

func (s *DataX) fetch(ctx context.Context, path string, params map[string]string, parse func([]byte) (Page, error)) (Page, error) {
	if s.key == "" {
		return Page{}, ErrAuth
	}
	body, err := json.Marshal(params)
	if err != nil {
		return Page{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(body))
	if err != nil {
		return Page{}, err
	}
	req.Header.Set("Authorization", "Bearer "+s.key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return Page{}, ctx.Err()
		}
		return Page{}, ErrRemote
	}
	defer func() { _ = resp.Body.Close() }() // The bounded read below reports transfer errors.
	switch resp.StatusCode {
	case 401, 403:
		return Page{}, ErrAuth
	case 502, 503, 504:
		return Page{}, ErrUnavailable
	case 429:
		return Page{}, ErrBusy
	case 200:
	default:
		return Page{}, ErrRemote
	}
	const maxBody = 2 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil || len(data) > maxBody {
		return Page{}, ErrRemote
	}
	return parse(data)
}

// DataX can signal failure in a 200 response. Never pass upstream text,
// signed links or pagination tokens through to logs, tools or the UI.
func dataXFailure(code json.RawMessage) error {
	switch string(code) {
	case "1002":
		return ErrPageExpired
	case "1004":
		return ErrCredits
	case "1005":
		return ErrUnavailable
	case "2001":
		return ErrSort
	case "2002":
		return ErrPageBlocked
	default:
		return ErrBusiness
	}
}

type result struct {
	ImageID string `json:"image_id"`
	URL     string `json:"image_url"`
	Note    string `json:"note_id"`
	Title   string `json:"title"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
	Author  struct {
		Name string `json:"name"`
	} `json:"author"`
	Likes    int `json:"like_count"`
	Collects int `json:"collect_count"`
}

var postPattern = regexp.MustCompile("^[a-zA-Z0-9_-]{6,64}$")

func parseDataX(raw []byte) (Page, error) {
	var r struct {
		Code   json.RawMessage `json:"code"`
		Items  []result        `json:"items"`
		Next   string          `json:"next_page_token"`
		Points struct {
			Cost int `json:"cost"`
		} `json:"points"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return Page{}, ErrRemote
	}
	if len(r.Code) > 0 {
		return Page{}, dataXFailure(r.Code)
	}
	if r.Items == nil || len(r.Items) > MaxPage || len(r.Next) > 32768 {
		return Page{}, ErrRemote
	}
	page := Page{Next: r.Next, Cost: r.Points.Cost, Provider: "socialdatax"}
	for _, it := range r.Items {
		u, err := url.Parse(it.URL)
		if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || !strings.HasSuffix(u.Hostname(), ".xhscdn.com") || !postPattern.MatchString(it.Note) || len(it.URL) > 4096 {
			continue
		}
		id := it.ImageID
		if id == "" {
			id = u.Host + u.Path
		}
		preview := PublicPreview(it.URL, 960)
		page.Items = append(page.Items, Candidate{Preview: preview,
			Image: Image{ID: fmt.Sprintf("%x", sha256.Sum256([]byte(id)))[:24], Post: it.Note, Title: short(it.Title, 60), Author: short(it.Author.Name, 24), Width: it.Width, Height: it.Height, Likes: it.Likes, Favorites: it.Collects},
			Page:  "https://www.xiaohongshu.com/explore/" + it.Note, Original: it.URL,
		})
	}
	if len(r.Items) > 0 && len(page.Items) == 0 {
		return Page{}, ErrRemote
	}
	return page, nil
}
func short(s string, limit int) string {
	v := []rune(strings.Join(strings.Fields(s), " "))
	return string(v[:min(len(v), limit)])
}
