//go:build shootdemo

package creativeagent

import (
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
)

func TestShootDemoShotProjection(t *testing.T) {
	fields := map[string]*schema.ParameterInfo{"camera": {}, "prompt": {}, "inspiration": {}}
	shotPromptFields(fields)
	if fields["projection"] == nil || !fields["projection"].Required {
		t.Fatal("missing projection")
	}
	mm := 28
	base := directionShot{
		shotLens: shotLens{Focal: &mm, Viewpoint: "低机位", Tilt: "荷兰角"},
		Framing:  "大景全身", Aspect: "21:9",
		Projection: "A full silhouette between two beams, their undersides against the sky. Clear space above her ears and below both boots.",
		Prompt:     "A swordswoman leaps across a gap. Her gaze is down, lit from above by an overhead light.",
	}
	if err := checkShotPrompt(0, base); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		change func(*directionShot)
		want   string
	}{
		{func(s *directionShot) { s.Projection = "" }, "projection"},
		{func(s *directionShot) { s.Projection = "仅描述了剧情" }, "projection"},
		{func(s *directionShot) { s.Projection = "Bird's-eye view of a distant harbor." }, "观察方向"},
		{func(s *directionShot) { s.Prompt += " Camera looking down at the rooftops." }, "观察方向"},
		{func(s *directionShot) { s.Viewpoint = "高机位"; s.Prompt += " Shot from below." }, "观察方向"},
		{func(s *directionShot) { s.Prompt += " Level horizon." }, "地平线"},
		{func(s *directionShot) { s.Tilt = "保持水平"; s.Prompt += " Dutch angle." }, "地平线"},
		{func(s *directionShot) { s.Prompt += " A tight close-up." }, "裁切"},
		{func(s *directionShot) { s.Framing = "半身，腰以上"; s.Prompt += " Both feet visible." }, "裁切"},
		{func(s *directionShot) { s.Prompt += " --ar 16:9" }, "参数"},
		{func(s *directionShot) { s.Focal = nil }, "补全"},
		{func(s *directionShot) { s.Prompt += strings.Repeat("x", 620) }, "620"},
	} {
		s := base
		c.change(&s)
		if err := checkShotPrompt(2, s); err == nil || !strings.Contains(err.Error(), c.want) || !strings.Contains(err.Error(), "第 3 镜") {
			t.Fatalf("want %s, got %v", c.want, err)
		}
	}
}
