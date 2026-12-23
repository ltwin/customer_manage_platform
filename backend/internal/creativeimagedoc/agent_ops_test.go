package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const testAgentA = "lyr_aaaaaaaaaaaaaaaaaaaaa"
const testAgentB = "lyr_bbbbbbbbbbbbbbbbbbbbb"
const testAgentGroup = "lyr_ccccccccccccccccccccc"

func agentTestLayer(id string, order int) Layer {
	return Layer{ID: id, Order: order, Kind: "pixel", Name: "底图", Color: "none", Blend: "normal", Visible: true, Opacity: 1, Fill: 1}
}

func agentTestDoc(t *testing.T, layers ...Layer) creativedocument.Current {
	t.Helper()
	doc := DocumentState{Version: 1, Canvas: Canvas{Width: 300, Height: 200, PPI: 72, ColorSpace: "srgb8"}, Layers: append([]Layer{}, layers...)}
	snap, err := doc.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	var cur creativedocument.Current
	cur.Content.Payload = snap.Payload
	return cur
}

func agentTestInputs(t *testing.T, raw string) []json.RawMessage {
	t.Helper()
	var ops []json.RawMessage
	err := json.Unmarshal([]byte(strings.NewReplacer("@a", testAgentA, "@b", testAgentB, "@g", testAgentGroup).Replace("["+raw+"]")), &ops)
	if err != nil {
		t.Fatal(err)
	}
	return ops
}

func agentTestCompile(t *testing.T, cur creativedocument.Current, raw string) (agentBatch, DocumentState) {
	t.Helper()
	b, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, raw), map[string]bool{testAgentA: true, testAgentB: true, testAgentGroup: true})
	if err != nil {
		t.Fatalf("compile %s: %v", raw, err)
	}
	ops := slices.DeleteFunc(slices.Clone(b.Ops), func(op json.RawMessage) bool { return strings.Contains(string(op), `"op":"rename"`) })
	doc, touched, _, err := runOps(t.Context(), cur, ops)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range touched {
		if !slices.Contains(b.Touched, key) {
			t.Fatalf("missing %s in %v", key, b.Touched)
		}
	}
	return b, doc
}

func TestAgentOpsCompound(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	b, doc := agentTestCompile(t, cur, `
	{"op":"rename","title":"林中光"},
	{"op":"add_layers","layers":[{"kind":"group","key":"light","name":"光效"}]},
	{"op":"add_layers","layers":[{"kind":"adjustment","name":"提亮","key":"curves","parent_id":"$light","adjustment":{"version":1,"type":"brightness_contrast","settings":{"brightness":40,"contrast":20}}}]},
	{"op":"update_layers","layers":[{"id":"$curves","opacity":0.6},{"id":"@a","color_tag":"blue"}]},
	{"op":"translate","ids":["@a"],"dx":-12,"dy":3},
	{"op":"update_layers","layers":[{"id":"@a","name":"背景"}]}`)
	if len(b.Ops) != 3 || !slices.Contains(b.Touched, "meta") || len(b.LayerIDs) != 3 || b.Destructive {
		t.Fatal(b)
	}
	l := doc.Layers
	if len(l) != 3 || l[0].X != -12 || l[0].Y != 3 || l[0].Name != "背景" || l[0].Color != "blue" || *l[2].Parent != l[1].ID || l[2].Opacity != .6 || l[1].Blend != "pass_through" {
		t.Fatal(l)
	}
	if !slices.Contains(b.Touched, "layer:"+l[2].ID) || !layerID.MatchString(l[1].ID) {
		t.Fatal(b)
	}
}

func TestAgentOpsStack(t *testing.T) {
	a, b := agentTestLayer(testAgentA, 0), agentTestLayer(testAgentB, 1)
	a.Mask = &LayerMask{Default: "white", Density: 1, Enabled: true}
	cur := agentTestDoc(t, a, b)
	_, doc := agentTestCompile(t, cur, `{"op":"group","name":"组","ids":["@a","@b"]}`)
	if len(doc.Layers) != 3 || *doc.Layers[1].Parent != doc.Layers[2].ID || doc.Layers[2].Order != 1 {
		t.Fatal(doc)
	}
	_, doc = agentTestCompile(t, cur, `{"op":"reparent_layers","ids":["@b"],"destination":{"id":"@a","position":"below"}}`)
	if doc.Layers[1].Order >= doc.Layers[0].Order {
		t.Fatal(doc)
	}
	_, doc = agentTestCompile(t, cur, `{"op":"update_layers","layers":[{"id":"@b","clipped":true}]}`)
	if !doc.Layers[1].Clipped {
		t.Fatal(doc)
	}
	grp := agentTestLayer(testAgentGroup, 0)
	grp.Kind = "group"
	a.Parent = &grp.ID
	cur = agentTestDoc(t, grp, a, b)
	batch, doc := agentTestCompile(t, cur, `{"op":"duplicate_layers","id":"@g","key":"copy"}`)
	if len(doc.Layers) != 5 || *doc.Layers[4].Parent != doc.Layers[3].ID || !slices.Contains(batch.Touched, "layer:"+a.ID+":pixels") || !slices.Contains(batch.Touched, "layer:"+a.ID+":mask") {
		t.Fatal(doc, batch.Touched)
	}
	batch, doc = agentTestCompile(t, cur, `{"op":"ungroup","id":"@g"}`)
	if !batch.Destructive || doc.Layers[0].Parent != nil {
		t.Fatal(doc)
	}
	batch, doc = agentTestCompile(t, cur, `{"op":"remove_layers","ids":["@g"]}`)
	if !batch.Destructive || len(doc.Layers) != 1 || doc.Layers[0].ID != b.ID {
		t.Fatal(doc)
	}
	batch, doc = agentTestCompile(t, cur, `{"op":"translate","ids":["@g","@a"],"dx":10,"dy":-2}`)
	if doc.Layers[1].X != 10 || !slices.Contains(batch.Touched, "layer:"+grp.ID) {
		t.Fatal(doc, batch.Touched)
	}
	_, doc = agentTestCompile(t, cur, `{"op":"resize_canvas","canvas":{"width":600,"height":200,"ppi":72,"color_space":"srgb8"},"shift_x":300}`)
	if doc.Canvas.Width != 600 || doc.Layers[1].X != 300 {
		t.Fatal(doc)
	}
}

func TestAgentOpsMasks(t *testing.T) {
	a := agentTestLayer(testAgentA, 0)
	b, doc := agentTestCompile(t, agentTestDoc(t, a), `{"op":"mask","id":"@a","mask":{"enabled":true,"density":1,"feather":0,"default_fill":"white"}}`)
	if doc.Layers[0].Mask == nil || b.Destructive || !slices.Contains(b.Touched, "layer:"+a.ID+":mask") {
		t.Fatal(doc, b)
	}
	cur := agentTestDoc(t, doc.Layers...)
	_, doc = agentTestCompile(t, cur, `{"op":"update_layers","layers":[{"id":"@a","mask_properties":{"density":0.3}}]},{"op":"update_layers","layers":[{"id":"@a","mask_properties":{"feather":2}}]}`)
	if doc.Layers[0].Mask.Density != .3 || doc.Layers[0].Mask.Feather != 2 {
		t.Fatal(doc)
	}
	b, doc = agentTestCompile(t, cur, `{"op":"mask","id":"@a","mask":null}`)
	if doc.Layers[0].Mask != nil || !b.Destructive {
		t.Fatal(doc, b)
	}
}

func TestAgentOpsFailClosed(t *testing.T) {
	a, b := agentTestLayer(testAgentA, 0), agentTestLayer(testAgentB, 1)
	cur := agentTestDoc(t, a, b)
	read := map[string]bool{testAgentA: true}
	for _, raw := range []string{
		`{"op":"rename","title":"改名"},{"op":"remove_layers","ids":["@b"]}`,
		`{"op":"rename","title":"改名","actor":"photographer"}`,
		`{"op":"duplicate_layers","id":"@a"}`, // shifts @b
		`{"op":"add_layers","layers":[{"kind":"pixel","name":"1","id":"@g"}]}`,
		`{"op":"add_layers","layers":[{"kind":"pixel","name":"1","manifest_root_id":""}]}`,
		`{"op":"add_layers","layers":[{"kind":"pixel","name":"1","key":"k"},{"kind":"pixel","name":"2","key":"k"}]}`,
		`{"op":"add_layers","layers":[{"kind":"adjustment","name":"1","adjustment":{"type":"color_lookup","version":1,"settings":{"cube":[16777216],"strength":10}}}]}`,
		`{"op":"translate","ids":["@a"],"dx":1,"dy":null}`,
		`{"op":"update_layers","layers":[{"id":"@a","opacity":null}]}`,
		`{"op":"update_layers","layers":[{"id":"@a","manifest_root_id":"m2_x"}]}`,
		`{"op":"mask","id":"@a","mask":{"enabled":true,"density":1,"feather":0,"default_fill":"white","manifest_root_id":"m2_123"}}`,
		`{"op":"set_layer_pixels","id":"@a"}`,
		`{"op":"apply_run_decision"}`,
		`{"op":"remove_layers","ids":["@a"],"destructive":false}`,
		`{"op":"remove_layers","ids":["@a"]},{"op":"add_layers","layers":[{"kind":"pixel","name":"替代"}]}`,
	} {
		res, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, raw), read)
		if !errors.Is(err, creativeops.ErrValidation) || !reflect.DeepEqual(res, agentBatch{}) {
			t.Errorf("%s: %#v %v", raw, res, err)
		}
	}
	if _, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, `{"op":"rename","title":"改名"},{"op":"brush"}`), read); !errors.Is(err, errImagePageRequired) {
		t.Fatal(err)
	}
}

func TestAgentOpsLocksAndReadScope(t *testing.T) {
	grp, a := agentTestLayer(testAgentGroup, 0), agentTestLayer(testAgentA, 0)
	grp.Kind, grp.Locked = "group", true
	a.Parent = &grp.ID
	cur := agentTestDoc(t, grp, a)
	for _, raw := range []string{
		`{"op":"update_layers","layers":[{"id":"@g","locked_all":false}]},{"op":"translate","ids":["@a"],"dx":1,"dy":1}`,
		`{"op":"remove_layers","ids":["@a"]}`,
		`{"op":"add_layers","layers":[{"kind":"pixel","name":"1","parent_id":"@g"}]}`,
	} {
		if _, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, raw), map[string]bool{a.ID: true, grp.ID: true}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal(raw, err)
		}
	}
	grp.Locked = false
	cur = agentTestDoc(t, grp, a)
	for _, id := range []string{a.ID, grp.ID} {
		if _, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, `{"op":"translate","ids":["@g"],"dx":1,"dy":1}`), map[string]bool{id: true}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal(id, err)
		}
	}
}

func TestAgentOpsBlendAndAdjustmentParity(t *testing.T) {
	if len(blends) != 27 {
		t.Fatalf("check new blend coverage: %d", len(blends))
	}
	for _, blend := range blends {
		t.Run(blend, func(t *testing.T) {
			l := agentTestLayer(testAgentA, 0)
			if blend == "normal" {
				l.Blend = "multiply"
			}
			_, doc := agentTestCompile(t, agentTestDoc(t, l), `{"op":"update_layers","layers":[{"id":"@a","blend_mode":"`+blend+`"}]}`)
			l.Blend = blend
			if !reflect.DeepEqual(doc.Layers[0], l) {
				t.Fatal(doc.Layers)
			}
		})
	}
	// Inline LUTs contain only validated numeric samples. All 18 modes carry
	// canonical settings directly, including extended reader parameters.
	adjustments := []string{curvesJSON, levelsJSON, hueJSON, balanceJSON}
	for typ, settings := range map[string]string{
		"brightness_contrast": `{"brightness":0,"contrast":0,"temperature":-20,"tint":4,"saturation":40}`,
		"exposure":            `{"exposure":100,"offset":-25,"gamma":100}`,
		"vibrance":            `{"temperature":-40,"tint":4,"vibrance":30,"saturation":0}`,
		"clarity_dehaze":      `{"clarity":10,"dehaze":-3,"sharpness":97,"masking":88}`,
		"grain":               `{"amount":50,"size":15,"roughness":20}`,
		"channel_mixer":       `{"red":[100,0,0,0],"green":[0,100,0,0],"blue":[0,0,100,0],"monochrome":false}`,
		"photo_filter":        `{"color":16777215,"density":20,"preserve_luminosity":true}`,
		"black_white":         `{"weights":[20,30,-200,50,60,300],"tint":false,"color":0}`,
		"selective_color":     `{"reds":[10,20,0,0],"yellows":[0,0,0,0],"greens":[0,0,0,0],"cyans":[0,0,0,0],"blues":[0,0,0,0],"magentas":[0,0,0,0],"whites":[0,0,0,0],"neutrals":[0,0,0,0],"blacks":[0,0,0,0],"absolute":true}`,
		"color_lookup":        `{"cube":[` + strings.Repeat("16777215,", 4912) + `0],"strength":85}`,
		"threshold":           `{"level":1}`, "posterize": `{"levels":255}`, "invert": `{}`,
		"gradient_map": `{"stops":[[12,0],[50,255],[85,16777215]],"reverse":true,"dither":false}`,
	} {
		adjustments = append(adjustments, `{"type":"`+typ+`","version":1,"settings":`+settings+`}`)
	}
	if len(adjustments) != 18 {
		t.Fatal(len(adjustments))
	}
	for _, raw := range adjustments {
		var expected Adjustment
		if err := json.Unmarshal([]byte(raw), &expected); err != nil {
			t.Fatal(err)
		}
		t.Run(expected.kind, func(t *testing.T) {
			_, doc := agentTestCompile(t, agentTestDoc(t), `{"op":"add_layers","layers":[{"kind":"adjustment","name":"调整","adjustment":`+raw+`}]}`)
			if *doc.Layers[0].Adjustment != expected {
				t.Fatal(doc.Layers[0])
			}
			l := doc.Layers[0]
			l.ID = testAgentA
			_, doc = agentTestCompile(t, agentTestDoc(t, l), `{"op":"update_layers","layers":[{"id":"@a","opacity":0.5,"adjustment":`+raw+`}]}`)
			if doc.Layers[0].Opacity != 0.5 || *doc.Layers[0].Adjustment != expected {
				t.Fatal(doc.Layers[0])
			}
		})
	}
}

func TestAgentOpsLimits(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	op := `{"op":"translate","ids":["@a"],"dx":1,"dy":-1}`
	batch, doc := agentTestCompile(t, cur, strings.Repeat(op+",", 63)+op)
	if len(batch.Ops) != 1 || doc.Layers[0].X != 64 || doc.Layers[0].Y != -64 {
		t.Fatal(doc)
	}
	for _, raw := range []string{"", strings.Repeat(op+",", 64) + op,
		`{"op":"update_layers","layers":[{"id":"@a","Opacity":1}]}`,
		`{"op":"update_layers","layers":[{"id":"@a","opacity":1,"opacity":0}]}`,
		`{"op":"add_layers","layers":[{"kind":"pixel","name":"a","mask":{"default_fill":"white","density":1,"enabled":true,"feather":0,"manifest_root_id":""}}]}`,
	} {
		if _, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, raw), map[string]bool{testAgentA: true}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal(raw, err)
		}
	}
}

func TestAgentOpsSplitPosition(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	ops := agentTestInputs(t, `{"op":"rename","title":"改名"},{"op":"duplicate_layers","id":"@a","key":"copy"},{"op":"update_layers","layers":[{"id":"$copy","opacity":0.5}]}`)
	b, err := compileAgentOps(t.Context(), cur, ops, map[string]bool{testAgentA: true})
	var reason creativeops.Public
	if !errors.As(err, &reason) || !strings.Contains(reason.PublicMessage(), "第 3 项") || len(b.Ops) != 0 {
		t.Fatalf("partial batch or missing split: %+v %v", b, err)
	}
}

func TestAgentAddLayerFeedback(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0))
	const prefix = `{"op":"rename","title":"新标题"},{"op":"add_layers","layers":[{"kind":"pixel","name":"光效","order":2},{"kind":"adjustment","name":"背景","adjustment":{"type":"brightness_contrast"},`
	for bad, path := range map[string]string{
		`"id":"@a"`:        "id",
		`"order":0`:        "order",
		`"order":2`:        "order",
		`"order":-1`:       "order",
		`"opacity":100`:    "opacity",
		`"key":"不应出现在回执中"`: "key",
	} {
		b, err := compileAgentOps(t.Context(), cur, agentTestInputs(t, prefix+bad+`}]}`), nil)
		var f *creativeops.FieldError
		if !errors.As(err, &f) || f.Field() != "operations[1].layers[1]."+path || f.Reason != "invalid_layer_input" || strings.Contains(f.Message, "不应出现在") || len(b.Ops) != 0 {
			t.Errorf("%s: %v", path, err)
		}
	}
	// Shared order values under different parents and deliberate insertions
	// into free slots must remain legal.
	_, d := agentTestCompile(t, cur, `{"op":"add_layers","layers":[{"kind":"group","key":"g","name":"组","order":3},{"kind":"pixel","parent_id":"$g","name":"子层","order":0},{"kind":"pixel","name":"插入","order":1}]}`)
	if d.Layers[2].Order != 0 || d.Layers[3].Order != 1 {
		t.Fatal("lost explicit positions")
	}
}
