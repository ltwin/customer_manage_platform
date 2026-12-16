package creativeimagedoc

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestAgentReadBoundedProjection(t *testing.T) {
	d := DocumentState{Version: 1}
	for i := 0; i < 512; i++ {
		l := agentTestLayer(fmt.Sprintf("lyr_%021d", i), i)
		l.Name = strings.Repeat("底", 200)
		d.Layers = append(d.Layers, l)
	}
	out := AgentRead{Revision: 1}
	if err := out.project(d, nil, 63<<10); err != nil || len(out.DetailIDs) != 0 || len(out.Layers) != 512 {
		t.Fatal(len(out.DetailIDs), len(out.Layers), err)
	}
	ids := []string{d.Layers[0].ID}
	out = AgentRead{Revision: 1}
	if err := out.project(d, ids, 63<<10); err != nil || !slices.Equal(out.DetailIDs, ids) || len(out.Layers) != 1 {
		t.Fatal(len(out.DetailIDs), len(out.Layers), err)
	}
	for _, bad := range [][]string{{}, {ids[0], ids[0]}, {testAgentA}} {
		out = AgentRead{Revision: 1}
		if err := out.project(d, bad, 63<<10); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestAgentReadHidesPixelAndLUTSources(t *testing.T) {
	l := agentTestLayer(testAgentA, 0)
	l.Root = "private"
	l.Source = &TransformSource{Root: "private"}
	l.Mask = &LayerMask{Root: "private"}
	l.Adjustment = &Adjustment{kind: "color_lookup", canonical: `{"settings":{"cube":[1,2,3],"strength":20}}`}
	raw, err := json.Marshal(agentLayer(l, true))
	if err != nil || strings.Contains(string(raw), "private") || strings.Contains(string(raw), "cube") || !strings.Contains(string(raw), "digest") {
		t.Fatal(string(raw), err)
	}
}
