//go:build shootdemo

package creativeagent

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
)

func TestShootDemoTopicPlan(t *testing.T) {
	sites := []string{socialsearch.XHS, socialsearch.Pinterest}
	p := searchPlan{Groups: []topicGroup{{"g1", "服装轮廓"}, {"g2", "材质"}, {"g3", "配色"}}}
	for i := range 10 {
		p.Topics = append(p.Topics, searchTopic{ID: fmt.Sprint(i), Query: fmt.Sprintf("study %d", i), Platform: sites[i%2], Groups: []string{"g1", "g2"}, Purpose: "衣摆与下缘"})
	}
	if e := p.validate(sites); e != nil {
		t.Fatal(e)
	}
	if p.validate(sites[:1]) == nil {
		t.Fatal("platform")
	}
	p.Topics[0].Groups = []string{"x"}
	if p.validate(sites) == nil {
		t.Fatal("unknown group")
	}
	p.Topics[0].Groups = []string{"g3"}
	p.Topics[2].Query = " study   0"
	if p.validate(sites) == nil {
		t.Fatal("duplicate")
	}
}

func TestShootDemoIntentReceipt(t *testing.T) {
	old := intentStudio
	intentStudio = true
	defer func() { intentStudio = old }()
	q := choiceSheet{Kind: "production", Mode: "story", Title: "节拍", Options: productionOptions, Rows: []choiceRow{{ID: "s1", Label: "察觉", Action: "回头"}, {ID: "s2", Label: "释放", Story: "破阵"}}}
	msg := "开始规划 · 逐镜制作方式\n01 · CG 全合成 · 21:9 〔s2〕破阵；定格\n02 · 实拍 · 保持水平 〔s1〕不持剑\n03 · 实拍 〔u-extra〕自定义\n" + mixedChoice + "\n选择单 test"
	r := methodsFromText(msg, "test", q)
	if len(r) != 3 || r[0].ID != "s2" || r[0].Aspect != "21:9" || r[1].Intent != "不持剑" || r[1].Tilt != "保持水平" || r[2].ID != "u-extra" {
		t.Fatalf("invalid edit %+v", r)
	}
	for _, bad := range []string{"s1", "wrong"} {
		if methodsFromText(strings.Replace(msg, "s2", bad, 1), "test", q) != nil {
			t.Fatal("identity mismatch")
		}
	}
	if len(methodsFromText("开始规划 · 逐镜制作方式\n01 · 实拍 〔s1〕安静\n选择单 test", "test", q)) != 1 {
		t.Fatal("remove")
	}
}

type meteredStub struct {
	socialStub
	scope string
	calls int
}

func (*meteredStub) Paging() string { return "metered" }
func (s *meteredStub) Collect(_ context.Context, query, token string, op socialsearch.Operation) (socialsearch.Page, error) {
	if op.Scope != s.scope || query != "gesture drawing" || op.Budget < socialsearch.PageReserve || token != strings.Repeat("x", 2064*s.calls) {
		return socialsearch.Page{}, socialsearch.ErrPageExpired
	}
	s.calls++
	id := fmt.Sprint(s.calls)
	return socialsearch.Page{Provider: "imbuedata", Batch: &socialsearch.BatchInfo{ID: id, Page: s.calls}, Next: strings.Repeat("x", 2064*s.calls), Items: []socialsearch.Candidate{{Image: socialsearch.Image{ID: id, Post: id}, Original: "https://i.pinimg.com/originals/" + id + ".jpg"}}}, nil
}
