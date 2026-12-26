//go:build shootdemo

package creativeagent

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
)

func TestShootDemoPlanPatches(t *testing.T) {
	const base = `{"story":"潮声","shots":[{"id":"s","name":"回头","scene":"room","marker":"cam","adopted":"3","done":true},{"id":"t","name":"远景","protected":true}],"order":["t","s"]}`
	p, err := parseShoot(base)
	if err != nil {
		t.Fatal(err)
	}
	err = patchShoot(&p, `{"shots":[{"id":"s","cue":"停步回头"},{"name":"空镜","method":"纯实拍"}]}`)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Shots) != 3 || p.Shots[0].Cue != "停步回头" || !p.Shots[0].Done || p.Shots[0].Adopted != "3" || p.Order[0] != "t" || p.Order[2] != p.Shots[2].ID || p.Story != "潮声" {
		t.Fatalf("unrelated content changed: %+v", p)
	}
	for _, patch := range []string{
		`{"shots":[{"id":"t","cue":"改写锁定"}]}`,
		`{"shots":[{"id":"s","adopted":"4"}]}`,
		`{"shots":[{"id":"s","scene":"a","marker":"b"}]}`,
		`{"shots":[{"id":"s","scene":"a"}]}`,
		`{"shots":[{"id":"unknown","name":"new"}]}`,
		`{"shots":[{"name":""}]}`,
		`{"shots":[{"id":"s","done":false}]}`,
	} {
		before, _ := parseShoot(base)
		if err := patchShoot(&before, patch); err == nil {
			b, _ := json.Marshal(before)
			if _, err := parseShoot(string(b)); err == nil {
				t.Errorf("accepted invalid patch %s", patch)
			}
		}
	}
	for _, bad := range []string{
		`{"shots":[{"name":"x","id":"a"}],"order":["b"]}`,
		`{"shots":[{"name":"x","id":"a"},{"name":"y","id":"a"}],"order":["a","a"]}`,
		`{"shots":[{"name":"x","id":"a","adopted":"2"}],"order":["a"]}`,
	} {
		if _, err := parseShoot(bad); err == nil {
			t.Errorf("accepted invalid plan %s", bad)
		}
	}
}

func TestShootDemoBoardSurvivesAgent(t *testing.T) {
	base := `{"board":{"refs":[{"id":"a","source":"tide:0","note":"发丝逆光"}],"checked":["灰卡"],"minutes":"20"},"prep":"灰卡","shots":[{"name":"回头","id":"b","reference":"a"}],"order":["b"]}`
	plan, err := parseShoot(base)
	if err != nil {
		t.Fatal(err)
	}
	if err = patchShoot(&plan, `{"shots":[{"id":"b","cue":"侧身"}]}`); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(plan)
	result, err := parseShoot(string(b))
	if err != nil || result.Board.Minutes != "20" || len(result.Board.Checked) != 1 || result.Board.Refs[0].Note != "发丝逆光" || result.Shots[0].Reference != "a" {
		t.Fatalf("lost visual brief %s", b)
	}
	result.Board.Refs = []shootReference{}
	b, _ = json.Marshal(result)
	if _, err = parseShoot(string(b)); err == nil {
		t.Fatal("orphan reference accepted")
	}
}

func TestShootDemoCanvasDiscovery(t *testing.T) {
	doc := "cwdoc_test"
	no, yes := false, true
	for _, key := range []string{shootKey, "core.scene"} {
		for _, trashed := range []*bool{nil, &yes, &no} {
			node := creativecanvas.Node{ID: "test", TypeKey: key, DocumentID: &doc, DocumentTrashed: trashed, CreatedAt: time.Now()}
			page := canvasView(creativecanvas.Canvas{Nodes: []creativecanvas.Node{node}}, 0, 10)
			if (page.Nodes[0].DocumentID != nil) != (trashed == &no) {
				t.Fatal(key, "wrong document discovered")
			}
		}
	}
}

func TestShootDemoCollectAndKeepStill(t *testing.T) {
	p, err := parseShoot(`{"shots":[{"id":"old","name":"入场","scene":"set","marker":"m1","adopted":"2","still":"ccrv_fixed","done":true}],"order":["old"]}`)
	if err != nil {
		t.Fatal(err)
	}
	if err = patchShoot(&p, `{"shots":[{"id":"old","cue":"停下"},{"name":"回头","scene":"set","marker":"m2","adopted":"3"}]}`); err != nil {
		t.Fatal(err)
	}
	if p.Shots[0].Still != "ccrv_fixed" || !p.Shots[0].Done || p.Shots[1].Adopted != "3" || p.Order[0] != "old" || p.Order[1] != p.Shots[1].ID {
		t.Fatalf("lost source or execution state: %+v", p)
	}
	for _, s := range []string{`{"shots":[{"name":"无来源","adopted":"3"}]}`, `{"shots":[{"id":"old","scene":"set","marker":"m1","adopted":"4"}]}`, `{"shots":[{"id":"old","still":"x"}]}`} {
		if err = patchShoot(&p, s); err == nil {
			t.Errorf("accepted %s", s)
		}
	}
}

func TestShootDemoPresetIDs(t *testing.T) {
	original := expoSets
	t.Cleanup(func() { expoSets = original })
	expoSets = map[string]json.RawMessage{"glass-meet": json.RawMessage(`["%object1%","%object1%","%object2%","%marker1%"]`)}
	var a, b []string
	if json.Unmarshal(ExpoSet("glass-meet"), &a) != nil || json.Unmarshal(ExpoSet("glass-meet"), &b) != nil || a[0] != a[1] || a[0] == a[2] || a[0] == b[0] || len(a[0]) != 26 || len(a[3]) != 25 || len(ExpoSet("other")) != 0 {
		t.Fatalf("preset instance IDs not fresh and consistent: %v %v", a, b)
	}
}

func TestShootDemoRenderWithPinnedFrame(t *testing.T) {
	p, err := parseShoot(`{"shots":[],"order":[]}`)
	if err != nil {
		t.Fatal(err)
	}
	if err = patchShoot(&p, `{"shots":[{"name":"封面","scene":"s","marker":"f","adopted":"3","still":"ccrv_test"}]}`); err != nil {
		t.Fatal(err)
	}
	if len(p.Shots) != 1 || p.Shots[0].Still != "ccrv_test" || p.Shots[0].Adopted != "3" {
		t.Fatal("lost adopted render")
	}
	if err = patchShoot(&p, `{"shots":[{"name":"错版","still":"ccrv_other"}]}`); err == nil {
		t.Fatal("unbound still")
	}
}
func TestShootDemoEmptyTarget(t *testing.T) {
	if !clearedFrame(json.RawMessage(`{"objects":[],"timeline":{"markers":[]}}`)) {
		t.Fatal("expected empty scene")
	}
	for _, raw := range []string{`{}`, `{"objects":[{}]}`, `{"objects":[],"timeline":{"markers":[{}]}}`} {
		if clearedFrame(json.RawMessage(raw)) {
			t.Fatal("unsafe target")
		}
	}
}

func TestShootDemoKeepsPhotographerSettings(t *testing.T) {
	p, err := parseShoot(`{"shots":[{"id":"one","name":"回望","settings":"50 mm · ISO 400（试拍）"}],"order":["one"]}`)
	if err != nil {
		t.Fatal(err)
	}
	if err = patchShoot(&p, `{"shots":[{"id":"one","cue":"回头"}]}`); err != nil || p.Shots[0].Settings != "50 mm · ISO 400（试拍）" {
		t.Fatal(err, p.Shots)
	}
	if err = patchShoot(&p, `{"shots":[{"id":"one","settings":"1/200 s"}]}`); err != nil || p.Shots[0].Settings != "1/200 s" {
		t.Fatal(err, p.Shots)
	}
}
