package socialsearch

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestPinterestSearch(t *testing.T) {
	s := NewSerpPins("demo")
	calls := 0
	s.client.Transport = transport(func(r *http.Request) (*http.Response, error) {
		calls++
		v := r.URL.Query()
		if v.Get("engine") != "pinterest" || v.Get("less_ai") != "true" || v.Get("q") != "sword lunge" || v.Get("api_key") != "demo" || v.Get("type") != "pins" || v.Get("next_page_token") != "continue" {
			t.Fatal("bad wire request")
		}
		const body = `{"search_metadata":{"status":"Success"},"pins":[
   {"pin_id":"e1_abc","board":{"link":"https://www.pinterest.com/art/poses/"},"original":"https://i.pinimg.com/originals/a.jpg","thumbnail":"https://i.pinimg.com/236x/a.jpg","original_width":800,"original_height":1200,"pinner":{"name":"illustrator"}},
   {"pin_id":"7738034","pin_link":"https://www.pinterest.com/pin/7738034/","original":"https://i.pinimg.com/originals/b.jpg","thumbnail":"https://untrusted.example/a.jpg"},
   {"pin_id":"same","pin_link":"https://www.pinterest.com/pin/7738034/","original":"https://i.pinimg.com/originals/b.jpg"},
   {"pin_id":"bad","pin_link":"https://www.pinterest.com/pin/18/","original":"https://i.pinimg.com.evil.test/f.jpg"},
   {"pin_id":"bad","link":"https://untrusted.example/go","original":"https://i.pinimg.com/originals/unsafe.jpg"}
  ],"serpapi_pagination":{"next_page_token":"next"}}`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	routes := Routes{Pinterest: s}
	q := Request{Query: "sword lunge", Platform: Pinterest, Cursor: "local"}
	p, e := routes.Search(t.Context(), q, "continue")
	if e != nil || p.Next != "next" || len(p.Items) != 2 || p.Items[0].Author != "illustrator" || !p.Items[0].Board || p.Items[0].Height != 1200 || p.Items[1].Board || p.Items[1].Preview != "" || p.Items[0].ID == p.Items[1].ID {
		t.Fatal("pin mapping", e)
	}
	q.Type = "note"
	if _, e = routes.Search(t.Context(), q, "continue"); e != ErrQuery || calls != 1 {
		t.Fatal("crossed platforms")
	}
	if _, e = parsePins([]byte(`{"search_metadata":{"status":"Error"},"error":"private"}`)); e != ErrBusiness {
		t.Fatal(e)
	}
}
