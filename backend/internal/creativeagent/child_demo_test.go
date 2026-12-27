//go:build shootdemo

package creativeagent

import (
	"context"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent/subagent"
)

func TestShootDemoDelegationContract(t *testing.T) {
	var called int
	reg := childRegistry{Skills: map[string]string{"read": "trusted"}, Roles: map[string]subagent.Role[childHandler]{"reader": {
		DefaultSkills: []string{"read"},
		Execute: func(_ context.Context, w *childWork) (string, error) {
			called++
			if w.ID != "step" || w.Parent != "root" || w.instructions != "trusted" {
				t.Fatal(w)
			}
			w.stages++
			return `{"ok":true}`, nil
		},
	}}}
	d := delegationTool{registry: reg, h: &runtimeHandler{held: claim{RunID: "root"}}}
	if info, e := d.Info(t.Context()); e != nil || info.Name != delegateTool || called != 0 {
		t.Fatal("implicit delegation")
	}
	ctx := withToolStep(t.Context(), "step")
	const base = `{"agent":"reader","task":"check","references":["item"]`
	for _, extra := range []string{`,"skills":["admin"]}`, `,"tools":["edit_canvas"]}`, `,"task_id":"fake"}`} {
		if _, e := d.InvokableRun(ctx, base+extra); e == nil {
			t.Error(extra)
		}
	}
	out, e := d.InvokableRun(ctx, base+"}")
	if e != nil || called != 1 || !strings.Contains(out, `"task_id":"step"`) {
		t.Fatal(out, called, e)
	}
}
