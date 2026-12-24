package creativeimagedoc

import (
	"strings"
	"testing"
)

func TestPageFineFailurePaths(t *testing.T) {
	for _, tc := range []struct {
		kind, reason, field string
		ok                  bool
	}{
		{"paint_image", "dynamics", "layers[1].mask.ops[23].dynamics.width", true},
		{"paint_image", "pressure", "layers[1].mask.ops[23].points[2]", true},
		{"paint_image", "nonfinite", "layers[0].ops[1398].points[0]", true},
		{"edit_image_doc", "nonfinite", "layers[1].mask.ops[6].points[4]", true},
		{"paint_image", "nonfinite", "layers[0].ops[1398].points[0] untrusted", false},
		{"paint_image", "points", "ops[2].dynamics.opacity", true},
		{"paint_image", "width_px", "ops[2].width_px", true},
		{"paint_image", "flow", "ops[2].flow", true},
		{"paint_image", "shape", "ops[2].angle_deg", true},
		{"paint_image", "color", "layers[0].mask.ops[2].dynamics.colors[14]", true},
		{"paint_image", "color", "ops[2].dynamics.colors[400000]", false},
		{"paint_image", "segments", "ops[23]", true},
		{"paint_image", "tiles", "layers[1].ops[23]", true},
		{"paint_image", "length", "layers[1].ops[23]", true},
		{"paint_image", "memory", "layers[1].ops[23]", true},
		{"edit_image_doc", "invalid", "operations[1].points", true},
		{"edit_image_doc", "shape", "operations[0].settings.aspect", true},
		{"edit_image_doc", "dynamics", "operations[63].dynamics.end_px", true},
		{"edit_image_doc", "pressure", "operations[1].samples[3]", true},
		{"edit_image_doc", "length", "operations[1]", true},
		// A repaint job carries the program's original path.
		{"edit_image_doc", "length", "layers[1].ops[2]", true},
		{"edit_image_doc", "dynamics", "operations[64].dynamics.width", false},
		{"edit_image_doc", "dynamics", "operations[1].dynamics.pressure_size", false},
		{"paint_image", "dynamics", "operations[1].dynamics.width", false},
		{"paint_image", "dynamics", "ops[1].dynamics.width\n", false},
		{"paint_image", "dynamics", "layers[1].mask.ops[0].dynamics.untrusted", false},
		{"edit_image_doc", "invalid", "operations[1].settings.untrusted", false},
		{"paint_image", "invalid", "layers[300].mask.ops[99999]", false},
		{"paint_image", "untrusted", "ops[0]", false},
		{"inspect_image", "dynamics", "ops[0]", false},
	} {
		t.Run(tc.kind+"/"+tc.field, func(t *testing.T) {
			r := renderFailure(tc.kind, &PageFailure{Code: "paint_" + tc.reason, Field: tc.field, Message: "untrusted"})
			if got, has := r["field"]; has != tc.ok || has && got != tc.field {
				t.Fatalf("unexpected path %+v", r)
			}
			for _, data := range r {
				if text, ok := data.(string); ok && strings.Contains(text, "untrusted") {
					t.Fatalf("received untrusted data %+v", r)
				}
			}
		})
	}
}

func TestPageCurveDiagnostics(t *testing.T) {
	for code, term := range map[string]string{
		"paint_path_points":   "二元点",
		"paint_path_segments": "65535",
		"paint_path_range":    "偏移",
	} {
		for _, kind := range []string{"paint_image", "edit_image_doc"} {
			reply := renderFailure(kind, &PageFailure{Code: code, Message: "untrusted", Field: "ops[1]"})
			hint, _ := reply["hint"].(string)
			if reply["code"] != code || !strings.Contains(hint, term) || reply["field"] != nil || strings.Contains(hint, "untrusted") {
				t.Fatalf("unexpected %s / %s hint: %+v", kind, code, reply)
			}
		}
	}
}

func TestPagePaintDiagnosticProjection(t *testing.T) {
	old := renderFailure("paint_image", &PageFailure{Code: "paint_work", Field: "layers[0].ops[795]", Usage: &PaintUsage{2150359722, 2147483648}})
	counts, ok := old["usage"].(map[string]any)
	if !ok || !strings.Contains(old["hint"].(string), "新版页面") || counts["over"] != int64(2876074) {
		t.Fatal(old)
	}
	bad := renderFailure("paint_image", &PageFailure{Code: "paint_nonfinite", Field: "ops[1].points[3]", Message: "untrusted", Usage: &PaintUsage{3, 2}})
	if bad["usage"] != nil || !strings.Contains(bad["message"].(string), "NaN") || !strings.Contains(bad["hint"].(string), "除零") {
		t.Fatal(bad)
	}
	syntax := renderFailure("paint_image", &PageFailure{Code: "paint_parse", Field: "code:21:41"})
	if syntax["field"] != "code:21:41" || !strings.Contains(syntax["hint"].(string), "-(x**2)") {
		t.Fatal(syntax)
	}
	for _, path := range []string{"ops[0].hardness", "layers[1].ops[3].dynamics.angle_deg", "ops[1].blur_px"} {
		if out := renderFailure("paint_image", &PageFailure{Code: "paint_dynamics", Field: path}); out["field"] != path {
			t.Fatal(out)
		}
	}
	for key := range paintHints {
		r := renderFailure("paint_image", &PageFailure{Code: key, Message: "untrusted", Field: "code:1:2"})
		if r["success"] != false || r["code"] != key || r["message"] == "这次绘画未完成，原图未改动。" ||
			strings.Contains(r["message"].(string), "untrusted") || (r["field"] == "code:1:2") != (key == "paint_parse" || key == "paint_restricted") {
			t.Fatal(r)
		}
	}
	for _, u := range []*PaintUsage{{1, 0}, {4, 5}, {1049000, 1048575}, {1 << 54, 1048576}} {
		r := renderFailure("paint_image", &PageFailure{Code: "paint_length", Usage: u})
		if r["usage"] != nil {
			t.Fatal(r)
		}
	}
	for _, field := range []string{"code:1:23 untrusted", "code:0:0", "code:1:2\n", "ops[1]"} {
		if r := renderFailure("paint_image", &PageFailure{Code: "paint_parse", Field: field}); r["field"] != nil {
			t.Fatal(r)
		}
	}
}
