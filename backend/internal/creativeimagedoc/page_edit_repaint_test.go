package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestPagePaintRepaintGuard(t *testing.T) {
	good := `{"op":"repaint","id":"` + testAgentA + `","mode":"single","face":"image","params":{"Strength":0.5}}`
	if _, err := parseRepaint([]byte(good)); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		strings.Replace(good, "single", "other", 1), strings.Replace(good, "0.5", "null", 1),
		strings.Replace(good, `"face"`, `"source_id":"forged","face"`, 1), strings.Replace(good, `"id"`, `"ID"`, 1),
		strings.Replace(good, `"face"`, `"output_group_id":"forged","face"`, 1),
	} {
		if _, err := parseRepaint([]byte(bad)); err == nil {
			t.Fatal(bad)
		}
	}
	p := pageFixture(t, pageLayer(testAgentA, 0))
	p.Raw = []byte(`{"document_id":"cwdoc_a","based_on_revision":"3","operations":[` + good + `]}`)
	p.Selection = &AgentSelection{Usage: "limited"}
	if _, err := preparePageEdit(t.Context(), store.TxAccountScope{}, p); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal(err)
	}
	p.Selection = nil
	if _, err := pagePlanFor(t, p, good+`,{"op":"select","shape":"none"}`); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal(err)
	}
	run := "run"
	if approvedRepaint(t.Context(), creativedocument.Actor{Kind: "agent", RunID: &run}, p.DocumentID, []json.RawMessage{[]byte(good)}) {
		t.Fatal("forged approval")
	}
}

func TestPagePaintRepaintReplies(t *testing.T) {
	face := repaintFace{repaint: repaint{Op: "repaint_layer", ID: testAgentA, Face: "mask", Params: paintParams{}}}
	valid := `{"faces":[{"id":"` + testAgentA + `","face":"mask","manifest_root_id":""}]}`
	if err := bindRepaintResults([]repaintFace{face}, []byte(valid)); err != nil {
		t.Fatal(err)
	}
	for _, patch := range []string{`"params":{},`, `"output_key":"forged",`, `"source_id":"forged",`, `"new_layer_id":"extra",`, `"pixel_bounds":{},`, `"op":"remove_layers",`} {
		if err := bindRepaintResults([]repaintFace{face}, []byte(strings.Replace(valid, `"id"`, patch+`"id"`, 1))); err == nil {
			t.Fatal(patch)
		}
	}
	for _, bad := range []string{strings.Replace(valid, testAgentA, testAgentB, 1), strings.Replace(valid, "mask", "image", 1), `{"faces":[]}`} {
		if err := bindRepaintResults([]repaintFace{face}, []byte(bad)); err == nil {
			t.Fatal(bad)
		}
	}
}
