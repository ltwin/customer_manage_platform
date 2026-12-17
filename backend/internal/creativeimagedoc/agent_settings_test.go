package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestAgentSparseAdjustmentSamples(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 1002))
	const one = `{"key":"hueless","kind":"adjustment","name":"01 去黄 · 恢复白色锚点","adjustment":{"type":"hue_saturation","version":1,"settings":{"reds":[0,-10,0],"master":[0,-6,0],"yellows":[0,-22,0]}}}`
	const three = `{"key":"desat","kind":"adjustment","name":"01 去黄 · 恢复白色锚点","order":1003,"adjustment":{"type":"hue_saturation","version":1,"settings":{"reds":[0,-10,0],"master":[0,-5,0],"yellows":[0,-22,0]}}},
 {"key":"split","kind":"adjustment","name":"02 冷暖分离 · 暗部青蓝 / 亮部暖金","order":1004,"adjustment":{"type":"color_balance","version":1,"settings":{"shadows":[-3,0,7],"midtones":[-1,0,2],"highlights":[0,0,3],"preserve_luminosity":true}}},
 {"key":"tone","kind":"adjustment","name":"03 压暗部 · 加对比","order":1005,"adjustment":{"type":"brightness_contrast","version":1,"settings":{"contrast":12,"brightness":-4}}}`
	for n, body := range map[int]string{1: one, 3: three} {
		_, doc := agentTestCompile(t, cur, `{"op":"add_layers","layers":[`+body+`]}`)
		if len(doc.Layers) != n+1 {
			t.Fatal(doc)
		}
		got := doc.Layers[1].Adjustment.canonical
		for _, s := range []string{`"greens":[0,0,0]`, `"cyans":[0,0,0]`, `"blues":[0,0,0]`, `"magentas":[0,0,0]`, `"reds":[0,-10,0]`, `"yellows":[0,-22,0]`} {
			if !strings.Contains(got, s) {
				t.Fatal(got)
			}
		}
	}
	var adj Adjustment
	if json.Unmarshal([]byte(`{"type":"hue_saturation","version":1,"settings":{"yellows":[0,-22,0]}}`), &adj) == nil {
		t.Fatal("sparse document accepted outside the agent")
	}
}

func TestAgentSparseUpdate(t *testing.T) {
	layer := agentTestLayer(testAgentA, 1)
	layer.Kind = "adjustment"
	if err := json.Unmarshal([]byte(`{"type":"hue_saturation","version":1,"settings":{"reds":[1,2,3],"master":[0,-6,0],"yellows":[0,-22,0],"greens":[0,0,0],"cyans":[0,0,0],"blues":[0,0,0],"magentas":[0,0,0],"colorize":[123,45,0]}}`), &layer.Adjustment); err != nil {
		t.Fatal(err)
	}
	cur := agentTestDoc(t, agentTestLayer(testAgentB, 0), layer)
	const first = `{"op":"update_layers","layers":[{"id":"@a","adjustment":{"type":"hue_saturation","version":1,"settings":{"yellows":[0,0,0]}}}]}`
	_, doc := agentTestCompile(t, cur, first+`,{"op":"update_layers","layers":[{"id":"@a","adjustment":{"settings_json":"{\"master\":[2,0,0]}"}}]}`)
	want := strings.NewReplacer("[0,-22,0]", "[0,0,0]", "[0,-6,0]", "[2,0,0]").Replace(layer.Adjustment.canonical)
	if got := doc.Layers[1].Adjustment.canonical; got != want {
		t.Fatalf("%s != %s", got, want)
	}
	full := `{"op":"update_layers","layers":[{"id":"@a","adjustment":` + doc.Layers[1].Adjustment.canonical + `}]}`
	canonical, _ := agentTestCompile(t, cur, full)
	sparse, _ := agentTestCompile(t, cur, `{"op":"update_layers","layers":[{"id":"@a","adjustment":{"settings":{"master":[2,0,0],"yellows":[0,0,0]}}}]}`)
	if len(canonical.Effects) == 0 || !slices.Equal(canonical.Effects, sparse.Effects) {
		t.Fatal("different update effects", canonical.Effects, sparse.Effects)
	}
	if _, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, first), nil); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("unread update", err)
	}
	layer.Locked = true
	if _, err := compileAgentOps(t.Context(), agentTestDoc(t, layer), agentTestInputs(t, first), map[string]bool{testAgentA: true}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("locked update", err)
	}
}

func TestAgentAdjustmentCatalog(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	cases := map[string]string{
		"curves": `{"red":[[0,1],[255,210]]}`, "levels": `{"rgb":[1,105,253,0,255]}`,
		"hue_saturation": `{"yellows":[0,-22,0]}`, "brightness_contrast": `{"temperature":15}`,
		"color_balance": `{"shadows":[-3,0,7],"preserve_luminosity":false}`,
		"exposure":      `{"exposure":30}`, "vibrance": `{"vibrance":10}`, "clarity_dehaze": `{"masking":40}`,
		"grain": `{"amount":20}`, "black_white": `{"tint":true}`, "photo_filter": `{"color":0}`,
		"channel_mixer": `{"gray":[40,40,20,0],"monochrome":true}`, "color_lookup": `{"strength":25}`,
		"selective_color": `{"greens":[0,0,-4,1]}`, "invert": `{}`, "posterize": `{"levels":6}`,
		"threshold": `{"level":5}`, "gradient_map": `{"stops":[[1,50],[90,220]]}`,
	}
	if len(cases) != len(agentPresets) {
		t.Fatal("missing presets")
	}
	for kind, patch := range cases {
		t.Run(kind, func(t *testing.T) {
			preset := agentPresets[kind]
			initial, err := preset.initial()
			if err != nil || preset.help == "" || !validSettings(kind, initial) {
				t.Fatal(kind)
			}
			const prefix = `{"op":"add_layers","layers":[{"kind":"adjustment","name":"颜色","adjustment":{"type":"`
			raw := prefix + kind + `","settings":` + patch + `}}]}`
			_, doc := agentTestCompile(t, cur, raw)
			// Compare both input formats and the legacy full request after the
			// same expansion used for the veto fingerprint and page dispatch.
			encoded, _ := json.Marshal(patch)
			alias := prefix + kind + `","settings_json":` + string(encoded) + `}}]}`
			full := `{"op":"add_layers","layers":[{"kind":"adjustment","name":"颜色","adjustment":` + doc.Layers[1].Adjustment.canonical + `}]}`
			var fp string
			for _, op := range []string{full, raw, alias} {
				var args map[string]any
				if err := json.Unmarshal([]byte(`{"operations":[`+op+`]}`), &args); err != nil {
					t.Fatal(err)
				}
				if err := expandImageFields("edit_image_doc", args); err != nil {
					t.Fatal(err)
				}
				if fp != "" && digest(args) != fp {
					t.Fatal("different intent", op)
				}
				fp = digest(args)
			}
			var value struct{ Settings map[string]json.RawMessage }
			var changes map[string]json.RawMessage
			if json.Unmarshal([]byte(doc.Layers[1].Adjustment.canonical), &value) != nil || json.Unmarshal([]byte(patch), &changes) != nil {
				t.Fatal(raw)
			}
			for key, v := range changes {
				if string(value.Settings[key]) != string(v) {
					t.Fatalf("%s dropped", key)
				}
			}
		})
	}
}

func TestAgentAdjustmentErrors(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	for input, path := range map[string]string{
		`"type":"hue_saturation","settings":{"yellows":[0,1]}`:       "settings.yellows",
		`"type":"hue_saturation","settings":{"yellows":null}`:        "settings.yellows",
		`"type":"hue_saturation","settings":{"yellows":[0,1.2,0]}`:   "settings.yellows",
		`"type":"brightness_contrast","settings":{"temperatur":100}`: "settings.temperatur",
		`"type":"levels","settings_json":"{\"blue\":[1,2,3]}"`:       "settings.blue",
		`"type":"invert","settings":{},"settings_json":"{}"`:         "settings_json",
		`"type":"unknown"`:            "type",
		`"type":"curves","version":2`: "version",
	} {
		raw := `{"op":"rename","title":"测试"},{"op":"add_layers","layers":[{"kind":"pixel","name":"底图"},{"kind":"adjustment","name":"调整","adjustment":{` + input + `}}]}`
		b, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, raw), nil)
		var field *creativeops.FieldError
		if !errors.As(err, &field) || field.Field() != "operations[1].layers[1].adjustment."+path || len(b.Ops) != 0 {
			t.Fatal(input, err)
		}
	}
}

func TestAgentAdjustmentPageAndAlias(t *testing.T) {
	const add = `{"op":"add_layers","layers":[{"key":"tone","kind":"adjustment","name":"调整","adjustment":{"type":"color_balance","settings":{"shadows":[-3,0,7]}}}]}`
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	_, doc := agentTestCompile(t, cur, add+`,{"op":"update_layers","layers":[{"id":"$tone","adjustment":{"settings":{"preserve_luminosity":false}}}]}`)
	if s := doc.Layers[1].Adjustment.canonical; !strings.Contains(s, `"shadows":[-3,0,7]`) || !strings.Contains(s, `"preserve_luminosity":false`) {
		t.Fatal(s)
	}
	p := pageFixture(t, pageLayer(testAgentA, 0))
	plan, err := pagePlanFor(t, p, add+`,{"op":"sample","x":0,"y":0}`)
	if err != nil || !strings.Contains(string(plan.Input), `"midtones":[0,0,0]`) {
		t.Fatal(string(plan.Input), err)
	}

	var input pageEditInput
	var added pageAdd
	if json.Unmarshal(plan.Input, &input) != nil || len(input.Operations) != 2 || json.Unmarshal(input.Operations[0], &added) != nil {
		t.Fatal(string(plan.Input))
	}
	op, err := json.Marshal(agentCommand{"op": "add_layers", "layers": added.Layers})
	if err != nil {
		t.Fatal(err)
	}
	result := pageEditResult{Ops: []json.RawMessage{op}, Sample: "#cc7744"}
	batch, err := result.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
	if err != nil || len(batch.Ops) != 1 {
		t.Fatal(err)
	}
	delete(p.Scope.layers, testAgentA)
	if _, err = pagePlanFor(t, p, add+`,{"op":"sample","x":0,"y":0}`); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("sampled unread base", err)
	}
}

func TestAdjustmentZeroIntent(t *testing.T) {
	const prefix = `{"operations":[{"op":"add_layers","layers":[{"kind":"adjustment","name":"色彩","adjustment":{"type":"hue_saturation",`
	var want string
	for _, fields := range []string{
		`"settings":{"master":[0,0,15]}`,
		`"settings_json":"{\"master\":[-0,-0,15]}"`,
		`"settings_json":"{\"master\":[0,0,15]}"`,
	} {
		var args map[string]any
		if err := json.Unmarshal([]byte(prefix+fields+`}}]}]}`), &args); err != nil {
			t.Fatal(err)
		}
		if err := expandImageFields("edit_image_doc", args); err != nil {
			t.Fatal(err)
		}
		fp := digest("edit_image_doc", args)
		if want != "" && fp != want {
			t.Fatal("equivalent adjustments changed the veto fingerprint")
		}
		want = fp
	}
}

func TestAgentAdjustmentExplicitReset(t *testing.T) {
	for kind, key := range map[string]string{"hue_saturation": "colorize", "channel_mixer": "gray"} {
		settings, err := agentPresets[kind].initial()
		if err != nil {
			t.Fatal(err)
		}
		if kind == "hue_saturation" {
			settings[key] = []int{30, 10, 0}
		} else {
			settings[key] = []int{40, 30, 30, 0}
			settings["monochrome"] = true
		}
		raw, err := json.Marshal(map[string]any{"type": kind, "version": 1, "settings": settings})
		if err != nil {
			t.Fatal(err)
		}
		layer := agentTestLayer(testAgentA, 1)
		layer.Kind = "adjustment"
		if err := json.Unmarshal(raw, &layer.Adjustment); err != nil {
			t.Fatal(err)
		}
		cur := agentTestDoc(t, agentTestLayer(testAgentB, 0), layer)
		for _, patch := range []string{`"settings":{"` + key + `":null}`, `"settings_json":"{\"` + key + `\":null}"`} {
			_, doc := agentTestCompile(t, cur, `{"op":"update_layers","layers":[{"id":"@a","adjustment":{`+patch+`}}]}`)
			got := doc.Layers[1].Adjustment.canonical
			if strings.Contains(got, key) || (kind == "channel_mixer" && !strings.Contains(got, `"monochrome":true`)) {
				t.Fatal(got)
			}
		}
	}
}
