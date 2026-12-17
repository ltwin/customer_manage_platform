package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func TestPagePaintParameterForms(t *testing.T) {
	const call = `{"document_id":"cwdoc_a","based_on_revision":"3","code":"export default () => []","seed":0,`
	const entry = `{"name":"gain","value":0.5,"min":0,"max":1,"step":0.1}`
	const args = `"parameters":[` + entry + `]`
	const legacy = `"params":{"gain":0.5},"params_schema":{"gain":{"min":0,"max":1,"step":0.1}}`
	render := func(fields string) (json.RawMessage, error) {
		p := pageFixture(t, pageLayer(testAgentA, 0))
		raw := json.RawMessage(call + fields + "}")
		var err error
		p.Raw, err = renderingArgs("paint_image", raw)
		if err != nil {
			return nil, err
		}
		plan, err := preparePaint(p)
		return plan.Input, err
	}
	old, err := render(legacy)
	if err != nil {
		t.Fatal(err)
	}
	next, err := render(args + `,"run_in_background":true`)
	if err != nil || string(old) != string(next) {
		t.Fatal(err, string(old), string(next))
	}
	if _, err = render(`"parameters":[]`); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		args + "," + legacy, args + `,"params":null`, `"parameters":null`,
		`"parameters":[` + entry + "," + entry + `]`, strings.Replace(args, "gain", "__proto__", 1),
		strings.Replace(args, "0.5", "0.55", 1), strings.Replace(args, "0.5", "null", 1),
		strings.Replace(args, "0.1", "0", 1), strings.Replace(args, "step", "typo", 1),
	} {
		if _, err := render(bad); !errors.Is(err, creativeops.ErrValidation) {
			t.Errorf("accepted %s: %v", bad, err)
		}
	}
}

func TestAgentAdjustmentSettingsJSON(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	const op = `{"op":"add_layers","layers":[{"kind":"adjustment","name":"提亮","adjustment":{"version":1,"type":"brightness_contrast","settings_json":"{\"brightness\":40,\"contrast\":20}"}}]}`
	b, _ := agentTestCompile(t, cur, op)
	if len(b.Ops) != 1 || strings.Contains(string(b.Ops[0]), "settings_json") || !strings.Contains(string(b.Ops[0]), `"brightness":40`) {
		t.Fatal(b.Ops)
	}
	for _, bad := range []string{
		strings.Replace(op, "40", "400", 1),
		strings.Replace(op, `"settings_json"`, `"settings":{},"settings_json"`, 1),
		strings.Replace(op, `40,`, `40,\"brightness\":1,`, 1),
		strings.Replace(op, "contrast", "manifest_root_id", 1),
	} {
		if _, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, bad), map[string]bool{testAgentA: true}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("accepted", bad, err)
		}
	}
}
