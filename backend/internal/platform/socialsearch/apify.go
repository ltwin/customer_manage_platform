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
	"path"
	"regexp"
	"strings"
	"time"
)

const actorPath = "acts/silentflow~pinterest-scraper-ppr/runs"
const actorBuild = "1.0.37"

var apifyID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,100}$")
var directPin = regexp.MustCompile("^https://www[.]pinterest[.]com/pin/[0-9]+/?$")

type Silentflow struct {
	key, dir, base string
	client         *http.Client
}

func NewSilentflow(key, dir string) *Silentflow {
	return &Silentflow{key: strings.TrimSpace(key), dir: dir, base: "https://api.apify.com/v2/", client: &http.Client{
		Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}
func (*Silentflow) Paging() string { return "batch" }

// Paid collections require a scoped operation and a reservation.
func (*Silentflow) Images(context.Context, string, string) (Page, error) { return Page{}, ErrCredits }

type actorRun struct {
	Store   string         `json:"defaultKeyValueStoreId"`
	ID      string         `json:"id"`
	Status  string         `json:"status"`
	Dataset string         `json:"defaultDatasetId"`
	Usage   float64        `json:"usageTotalUsd"`
	Charges map[string]int `json:"chargedEventCounts"`
	Stats   struct {
		Duration int `json:"durationMillis"`
	} `json:"stats"`
}

func (s *Silentflow) call(ctx context.Context, path string, input, out any) error {
	method := http.MethodGet
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return ErrQuery
		}
		method = http.MethodPost
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, s.base+path, body)
	if err != nil {
		return ErrQuery
	}
	req.Header.Set("Authorization", "Bearer "+s.key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return ErrRemote
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case 200, 201:
	case 401, 403:
		return ErrAuth
	case 400, 422:
		return ErrQuery
	case 402:
		return ErrCredits
	case 429:
		return ErrBusy
	default:
		return ErrRemote
	}
	const maxBytes = 8 << 20
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil || len(raw) > maxBytes || json.Unmarshal(raw, out) != nil {
		return ErrRemote
	}
	return nil
}
func (s *Silentflow) run(ctx context.Context, path string, input any) (actorRun, error) {
	var reply struct {
		Data actorRun `json:"data"`
	}
	if err := s.call(ctx, path, input, &reply); err != nil {
		return actorRun{}, err
	}
	if !apifyID.MatchString(reply.Data.ID) || reply.Data.Status == "" {
		return actorRun{}, ErrRemote
	}
	return reply.Data, nil
}
func (s *Silentflow) start(ctx context.Context, query string, limit, reserved int) (actorRun, error) {
	opts := url.Values{"build": {actorBuild}, "timeout": {"160"}, "waitForFinish": {"0"}, "restartOnError": {"false"}, "maxTotalChargeUsd": {fmt.Sprintf("%.6f", float64(reserved)/1e6)}}
	return s.run(ctx, actorPath+"?"+opts.Encode(), map[string]any{
		"searchQueries": []string{query}, "searchType": "pins", "maxItems": limit, "includeDetails": true,
		"excludeAiPins": false, "includeComments": false, "includeRelatedPins": false,
	})
}

type actorPin struct {
	URL      string            `json:"url"`
	Video    bool              `json:"isVideo"`
	ImageURL string            `json:"imageUrl"`
	Sizes    map[string]string `json:"imageUrls"`
	Title    string            `json:"title"`
	Alt      string            `json:"altText"`
	Width    int               `json:"width"`
	Height   int               `json:"height"`
	Saves    int               `json:"saves"`
	AI       *bool             `json:"isAiModified"`
	Pinner   struct {
		Name string `json:"fullName"`
	} `json:"pinner"`
	Board struct {
		URL string `json:"url"`
	} `json:"board"`
}

func pinPhoto(raw ...string) string {
	for _, x := range raw {
		if u := pinURL(x, "i.pinimg.com"); u != "" {
			switch strings.ToLower(path.Ext(u)) {
			case ".jpeg", ".jpg", ".webp", ".png":
				return u
			}
		}
	}
	return ""
}
func (p actorPin) photo(rank int) (Candidate, bool) {
	original := pinPhoto(p.Sizes["original"], p.ImageURL)
	if original == "" || p.Video {
		return Candidate{}, false
	}
	src := pinURL(p.URL, "www.pinterest.com")
	board := false
	if !directPin.MatchString(src) {
		src = pinURL(p.Board.URL, "www.pinterest.com")
		path := strings.Trim(strings.TrimPrefix(src, "https://www.pinterest.com/"), "/")
		if strings.Count(path, "/") != 1 || strings.HasPrefix(path, "pin/") || strings.Contains(path, "..") {
			src = ""
		}
		board = src != ""
	}
	missing := src == ""
	if missing {
		src = original
	} // The import still records its CDN origin, never a fabricated Pin.
	id := fmt.Sprintf("pin_%x", sha256.Sum256([]byte(original)))[:28]
	title := p.Title
	if title == "" {
		title = p.Alt
	}
	return Candidate{Image: Image{ID: id, Post: id, Rank: rank, Title: short(title, 60), Author: short(p.Pinner.Name, 24),
		Width: p.Width, Height: p.Height, Favorites: p.Saves, AI: p.AI, Board: board, MissingSource: missing},
		Original: original, Preview: pinPhoto(p.Sizes["474x"], p.Sizes["736x"], p.Sizes["236x"]), Page: src}, true
}

func (s *Silentflow) readBatch(ctx context.Context, dataset string, limit int) ([]Candidate, int, error) {
	if !apifyID.MatchString(dataset) {
		return nil, 0, ErrRemote
	}
	var all []Candidate
	count := 0
	for offset := 0; offset < limit; offset += 20 {
		var rows []actorPin
		path := fmt.Sprintf("datasets/%s/items?format=json&clean=true&offset=%d&limit=20", dataset, offset)
		if err := s.call(ctx, path, nil, &rows); err != nil {
			return nil, count, err
		}
		if rows == nil || len(rows) > 20 {
			return nil, count, ErrRemote
		}
		for _, p := range rows {
			count++
			if img, ok := p.photo(count); ok {
				all = append(all, img)
			}
		}
		if len(rows) < 20 {
			break
		}
	}
	return Unique(all), count, nil
}
