//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestChoiceBoundToOffer(t *testing.T) {
	for n := 1; n <= 8; n++ {
		q := choiceSheet{Kind: "production", Title: "每镜怎么拍？", Options: productionOptions}
		msg := "开始规划 · 逐镜制作方式\n"
		for i := 1; i <= n; i++ {
			q.Rows = append(q.Rows, choiceRow{ID: fmt.Sprint(i), Label: fmt.Sprint(i), Suggest: "实拍"})
			msg += fmt.Sprintf("%02d · 实拍\n", i)
		}
		msg += "选择单 this"
		if !q.valid() || len(methodsFromText(msg, "this", q)) != n {
			t.Fatal(n)
		}
		for _, bad := range []string{"确定", strings.Replace(msg, "实拍", "", 1), strings.Replace(msg, "01", "02", 1), msg + "\n额外", strings.Replace(msg, "this", "old", 1)} {
			if methodsFromText(bad, "this", q) != nil {
				t.Fatal(bad)
			}
		}
		q.Kind = "choice"
		q.Options = []string{"实拍", "自绘"}
		if !q.valid() || methodsFromText(msg, "this", q) != nil {
			t.Fatal("普通卡越权")
		}
		q.Rows = append(q.Rows, q.Rows[0])
		if q.valid() {
			t.Fatal("重复行")
		}
	}
}

func TestShootDemoLensChoices(t *testing.T) {
	raw := `{"kind":"production","title":"制作方式","options":["实拍","CG 半合成","CG 全合成"],"rows":[{"id":"a","label":"01","focal_mm":35,"aspect":"2:3","viewpoint":"中机位","framing":"半身","tilt":"保持水平"},{"id":"b","label":"02","aspect":"3:2"},{"id":"c","label":"03","suggest":"实拍"}]}`
	out, err := (&choiceTool{}).InvokableRun(context.Background(), raw)
	var q choiceSheet
	if err != nil || json.Unmarshal([]byte(out), &q) != nil || len(q.Rows) != 3 || q.Rows[0].label() != "35mm · 2:3 · 中机位 · 半身 · 保持水平" {
		t.Fatal(out, err)
	}
	for _, edit := range [][2]string{{"production", "choice"}, {"35", "0"}, {"35", "801"}, {"35", "23.5"}, {"2:3", "2:2"}, {"中机位", "左"}, {"半身", "旋转"}, {"保持水平", "是"}} {
		if _, err := (&choiceTool{}).InvokableRun(context.Background(), strings.Replace(raw, edit[0], edit[1], 1)); err == nil {
			t.Fatal("invalid prefill", edit)
		}
	}
	msg := "开始规划 · 逐镜制作方式\n01 · CG 全合成 · 24mm · 21:9 · 低机位 · 大景全身 · 荷兰角\n02 · CG 半合成 · 保持水平\n03 · 实拍\n选择单 this"
	rows := methodsFromText(msg, "this", q)
	if len(rows) != 3 || rows[0].ID != "a" || rows[0].Value != "CG 全合成" || rows[0].label() != "24mm · 21:9 · 低机位 · 大景全身 · 荷兰角" || rows[1].label() != "保持水平" || rows[2].label() != "" {
		t.Fatal(rows)
	}
	for _, bad := range []string{"", "7mm", "-24mm", "801mm", "24mm · 50mm", "2:3", "24mm · 近景", "24mm · "} {
		if methodsFromText(strings.Replace(msg, "24mm", bad, 1), "this", q) != nil {
			t.Fatal(bad)
		}
	}
	n := 24
	shot := directionShot{shotLens: shotLens{Focal: &n, Viewpoint: "低机位", Tilt: "荷兰角"}, Aspect: "21:9", Framing: "大景全身"}
	if rows[0].check(0, shot) != nil || rows[1].check(1, shot) == nil || rows[2].check(2, shot) != nil {
		t.Fatal("optional vs explicit tilt")
	}
	for _, k := range []string{"mm", "aspect", "size", "height", "tilt"} {
		p := shot
		switch k {
		case "mm":
			p.Focal = nil
		case "aspect":
			p.Aspect = "2:3"
		case "size":
			p.Framing = "近景"
		case "height":
			p.Viewpoint = "高机位"
		case "tilt":
			p.Tilt = "保持水平"
		}
		if rows[0].check(0, p) == nil {
			t.Fatal(k)
		}
	}
}

func TestShootDemoLensInAudition(t *testing.T) {
	d, ok := parseDirection(testDirection + "｜35mm · 低机位 · 荷兰角")
	good := `{"shots":[{"camera":{"mm":35,"aspect":"3:2","roll":-8,"at":[0,0.3,3],"to":[0,1,0]}}]}`
	if !ok || d.matches(good) != nil {
		t.Fatal(d)
	}
	for _, edit := range [][2]string{{"35", "50"}, {"-8", "0"}, {"0.3", "1.5"}, {"3:2", "2:3"}} {
		if d.matches(strings.Replace(good, edit[0], edit[1], 1)) == nil {
			t.Fatal(edit)
		}
	}
	d, ok = parseDirection(testDirection + "｜保持水平")
	if !ok || d.matches(good) == nil || d.matches(strings.Replace(good, "-8", "0", 1)) != nil {
		t.Fatal("level horizon")
	}
}
