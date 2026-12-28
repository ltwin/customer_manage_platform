package socialsearch

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestSearch(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"ok", 200, `{"items":[{"note_id":"note123","image_url":"https://sns-img-qc.xhscdn.com/test","title":"t"}],"next_page_token":"raw","points":{"cost":10}}`, nil},
		{"empty", 200, `{"items":[]}`, nil},
		{"business", 200, `{"code":0,"message":"secret"}`, ErrBusiness},
		{"null code", 200, `{"code":null}`, ErrBusiness},
		{"malformed", 200, `{}`, ErrRemote},
		{"badhost", 200, `{"items":[{"note_id":"test123","image_url":"https://example.com/"}]}`, ErrRemote},
		{"auth", 401, "", ErrAuth}, {"limit", 429, "", ErrBusy}, {"redirect", 302, "", ErrRemote},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := NewDataX("dummy")
			c.client.Transport = transport(func(r *http.Request) (*http.Response, error) {
				var q map[string]string
				if json.NewDecoder(r.Body).Decode(&q) != nil || q["keyword"] != "持剑 cos" || q["page_token"] != "token" || r.Header.Get("Authorization") != "Bearer dummy" || r.Method != "POST" || r.URL.String() != endpoint {
					t.Fatal("wire contract")
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			routes := Routes{XHS: c}
			p, err := routes.Search(context.Background(), Request{Platform: XHS, Query: " 持剑   cos ", Cursor: "ref"}, "token")
			if err != tc.want {
				t.Fatal(err)
			}
			if tc.name == "ok" && (len(p.Items) != 1 || p.Next != "raw" || p.Cost != 10) {
				t.Fatal("bad page")
			}
		})
	}
}
func TestInvalidRequest(t *testing.T) {
	for _, q := range []Request{{Platform: XHS, Query: "https://example.com"}, {Platform: "other", Query: "a"}, {Platform: XHS, Query: "a", Type: "video"}, {Platform: XHS, Query: "a", Cursor: "untrusted"}, {Platform: XHS, Query: "site:xiaohongshu.com 123"}} {
		if _, err := (Routes{XHS: NewDataX("")}).Search(context.Background(), q, ""); err != ErrQuery {
			t.Fatal(q)
		}
	}
}

func TestSearchDataXFailure(t *testing.T) {
	for raw, want := range map[string]error{
		`{"code":1005,"message":"private"}`: ErrUnavailable,
		`{"code":1002}`:                     ErrPageExpired,
		`{"code":1004}`:                     ErrCredits,
		`{"code":2001}`:                     ErrSort,
		`{"code":2002}`:                     ErrPageBlocked,
		`{"code":98765}`:                    ErrBusiness,
	} {
		for _, parser := range []func([]byte) (Page, error){parseNotes, parseDataX} {
			if _, err := parser([]byte(raw)); err != want {
				t.Errorf("got %v want %v", err, want)
			}
		}
	}
}
