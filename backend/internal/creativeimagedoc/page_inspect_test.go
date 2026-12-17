package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestInspectCoordinateSpaces(t *testing.T) {
	d := DocumentState{Version: 1, Canvas: Canvas{Width: 1344, Height: 2016, PPI: 72, ColorSpace: "srgb8"}, Layers: []Layer{agentTestLayer(testAgentA, 0)}}
	snap, err := d.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	p := PageRequest{Kind: "inspect_image", RunStep: RunStep{DocumentID: "doc"}}
	p.Base.Revision = 6
	p.Base.Content.Payload = snap.Payload
	plan := func(extra string) (deliveryInput, error) {
		p.Raw = json.RawMessage(`{"document_id":"doc","based_on_revision":"6","view":"composite","zoom":2` + extra + `}`)
		result, err := preparePageDelivery(t.Context(), store.TxAccountScope{}, p)
		var in deliveryInput
		if err == nil {
			err = json.Unmarshal(result.Input, &in)
		}
		return in, err
	}
	const reported = `,"rect":{"x":0.55,"y":0.12,"width":0.4,"height":0.25}`
	const normalized = `,"coordinate_space":"normalized"`
	const pixel = `,"coordinate_space":"pixel"`
	for _, tc := range []struct {
		args string
		rect Bounds
		w, h int
	}{
		{reported, Bounds{739, 241, 538, 505}, 1076, 1010},
		{normalized + reported, Bounds{739, 241, 538, 505}, 1076, 1010},
		{pixel + `,"rect":{"x":739,"y":241,"width":538,"height":505}`, Bounds{739, 241, 538, 505}, 1076, 1010},
		{`,"rect":{"x":0,"y":0,"width":1,"height":1}`, Bounds{0, 0, 1, 1}, 2, 2},
		{normalized + `,"rect":{"x":0,"y":0,"width":1,"height":1}`, Bounds{0, 0, 1344, 2016}, 1365, 2048},
		{`,"rect":{"x":0.7,"y":0.875,"width":0.3,"height":0.125}`, Bounds{940, 1764, 404, 252}, 808, 504},
		{`,"rect":{"x":0.99999,"y":0.99999,"width":1e-5,"height":1e-5}`, Bounds{1343, 2015, 1, 1}, 2, 2},
		{"", Bounds{0, 0, 1344, 2016}, 1365, 2048},
	} {
		in, err := plan(tc.args)
		if err != nil || in.Rect == nil || *in.Rect != tc.rect || in.Width != tc.w || in.Height != tc.h {
			t.Errorf("%s: %+v %v %v", tc.args, in, in.Rect, err)
		}
	}
	for _, bad := range []string{
		pixel + reported, `,"coordinate_space":"ratio"` + reported, `,"coordinate_space":""` + reported,
		normalized + `,"rect":{"x":0,"y":0,"width":2,"height":1}`,
		`,"rect":{"x":1,"y":0,"width":0.1,"height":1}`,
		`,"rect":{"x":-0.1,"y":0,"width":0.1,"height":1}`,
		`,"rect":{"x":0,"y":0,"width":0,"height":1}`,
		`,"rect":{"x":0,"y":0,"width":0.5,"height":10}`,
		`,"rect":{"x":0,"y":0,"width":"0.5","height":1}`,
		`,"rect":{"x":0,"y":0,"width":1,"h":1}`,
		`,"rect":{"x":0,"y":0,"width":1e999999,"height":1}`,
	} {
		if _, err := plan(bad); !errors.Is(err, creativeops.ErrValidation) {
			t.Errorf("accepted %s: %v", bad, err)
		}
	}
}
