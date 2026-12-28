package socialsearch

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestNotes(t *testing.T) {
	const body = `{"items":[{"note_type":"image","note_id":"valid999","note_url":"https://www.xiaohongshu.com/explore/valid999?token=private","title":"test","like_count":6,"author":{"name":"abc"},"image_items":[{"image_url":"https://one.xhscdn.com/a.jpg?v=1","width":20,"height":40},{"image_url":"https://two.xhscdn.com/new/a.jpg?v=2"},{"image_url":"https://one.xhscdn.com/b.jpg"},{"image_url":"http://fake.invalid"}]},{"note_id":"valid998","is_ad":true,"cover_image_url":"https://one.xhscdn.com/c.jpg"}],"next_page_token":"next"}`
	c := NewDataX("dummy")
	c.client.Transport = transport(func(r *http.Request) (*http.Response, error) {
		var q map[string]string
		if json.NewDecoder(r.Body).Decode(&q) != nil || q["sort_type"] != "collect_count_descending" || q["note_type"] != "image" || q["page_token"] != "start" || r.URL.String() != notesEndpoint {
			t.Fatal("sort")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	p, err := (Routes{XHS: c}).Search(context.Background(), Request{Platform: XHS, Query: "场照", Type: "note", Sort: "collect_count_descending", Cursor: "handle"}, "start")
	if err != nil || len(p.Items) != 2 || p.Next != "next" || p.Items[0].Author != "abc" || p.Items[0].Likes != 6 || p.Items[0].Width != 20 || p.Items[0].Source == "" {
		t.Fatal("group", err)
	}
	if _, err = (Request{Query: "t", Type: "note", Sort: "bogus"}).Normalize(); err == nil {
		t.Fatal("bad sort")
	}
	empty, err := parseNotes([]byte(`{"items":[],"next_page_token":"next"}`))
	if err != nil || empty.Next != "next" {
		t.Fatal("empty cursor")
	}
}

func TestPublicPreview(t *testing.T) {
	const root = "https://sns-img-qc.xhscdn.com/test?imageView2/2/format/"
	for _, typ := range []string{"png", "webp"} {
		if PublicPreview(root+typ, 480) != "https://sns-img-qc.xhscdn.com/test?imageView2/2/w/480/h/480/format/jpg" || PublicPreview(root+typ+"&signature=private", 480) != "" {
			t.Fatal("invalid transform")
		}
	}
}

func TestAlbum(t *testing.T) {
	c := NewDataX("dummy")
	body := `{"note_type":"image","note_id":"note999","title":"动作","content":"三张","image_items":[{"image_url":"https://one.xhscdn.com/a!preview"},{"image_url":"https://two.xhscdn.com/abc/a"},{"image_url":"https://one.xhscdn.com/b"},{"image_url":"https://bad.test/abc"}],"points":{"cost":10}}`
	c.client.Transport = transport(func(r *http.Request) (*http.Response, error) {
		var arg map[string]string
		if json.NewDecoder(r.Body).Decode(&arg) != nil || len(arg) != 1 || arg["note_id"] != "note999" || r.URL.String() != albumEndpoint {
			t.Fatal("wrong request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	p, err := c.Album(t.Context(), "note999")
	if err != nil || p.Kind != "album" || p.Cost != 10 || len(p.Items) != 2 || p.Items[0].Summary != "三张" {
		t.Fatal(err, p)
	}
	body = strings.Replace(body, "note999", "other999", 1)
	if _, err = c.Album(t.Context(), "note999"); err != ErrRemote {
		t.Fatal("accepted different note")
	}
	body = `{"code":1005}`
	if _, err = c.Album(t.Context(), "note999"); err != ErrUnavailable {
		t.Fatal(err)
	}
}
