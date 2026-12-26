//go:build shootdemo

package creativeagent

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestShootDemoBookPatch(t *testing.T) {
	const doc = `{"shots":[{"id":"a","name":"A","time":"第 0–6 分","annotations":[{"x":0.8,"y":0.3,"toX":0.5,"toY":0.4,"source":"photo","note":"收下巴"}]},{"id":"b","name":"B","performer":"护肩受限","protected":true}],"order":["a","b"],"orders":{"story":["a","b"],"field":["a","b"],"delivery":["b","a"]}}`
	p, err := parseShoot(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err = patchShoot(&p, `{"shots":[{"id":"a","priority":"must","duration":7,"outfit":"外套"}],"field_order":["b","a"]}`); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	next, err := parseShoot(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	s := next.Shots[0]
	if s.Duration != 7 || s.Time != "" || s.Priority != "must" || s.Outfit != "外套" || len(s.Annotations) != 1 || s.Annotations[0].Note != "收下巴" || next.Shots[1].Performer != "护肩受限" {
		t.Fatalf("单镜增量写入未保留上下文 %+v", next)
	}
	if !slices.Equal(next.Order, []string{"b", "a"}) || !slices.Equal(next.Order, next.Orders.Field) || !slices.Equal(next.Orders.Story, []string{"a", "b"}) {
		t.Fatal("顺序被串改")
	}
	for _, bad := range []string{`{"shots":[{"id":"b","cue":"test"}]}`, `{"shots":[{"id":"a","priority":"medium"}]}`, `{"shots":[{"id":"a","duration":0}]}`, `{"field_order":["a","a"]}`, `{"field_order":["a"]}`} {
		if err = patchShoot(&next, bad); err == nil {
			t.Errorf("接受了非法更新 %s", bad)
		}
	}
}
