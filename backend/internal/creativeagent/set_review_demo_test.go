//go:build shootdemo

package creativeagent

import "testing"

func TestSetReviewRequest(t *testing.T) {
	const title = "请独立审阅当前组图\n室内人像\n"
	ids, note := readSetRequest(title + "01 · 全身｜ccrv_a\n02 · 近景｜ccrv_b")
	if len(ids) != 2 || ids[0] != "ccrv_a" || note != "室内人像\n01 · 全身\n02 · 近景" {
		t.Fatal(ids, note)
	}
	for _, bad := range []string{"请帮忙", title, title + "01｜http://image", title + "01｜ccrv_1｜ccrv_2"} {
		if ids, _ := readSetRequest(bad); ids != nil {
			t.Fatal(bad)
		}
	}
}
