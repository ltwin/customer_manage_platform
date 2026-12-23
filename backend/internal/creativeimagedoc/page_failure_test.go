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
		{"paint_image", "points", "ops[2].dynamics.opacity", true},
		{"paint_image", "width_px", "ops[2].width_px", true},
		{"paint_image", "flow", "ops[2].flow", true},
		{"paint_image", "segments", "ops[23]", true},
		{"paint_image", "tiles", "layers[1].ops[23]", true},
		{"paint_image", "length", "layers[1].ops[23]", true},
		{"paint_image", "memory", "layers[1].ops[23]", true},
		{"edit_image_doc", "invalid", "operations[1].points", true},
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
				if strings.Contains(data.(string), "untrusted") {
					t.Fatalf("received untrusted data %+v", r)
				}
			}
		})
	}
}
