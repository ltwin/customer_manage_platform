package creativeimagedoc

import (
	"slices"
	"testing"
)

func TestAgentIntentTracksSemanticFieldChanges(t *testing.T) {
	cur := agentTestDoc(t, agentTestLayer(testAgentA, 0), agentTestLayer(testAgentB, 1))
	effects := func(raw string) []string {
		t.Helper()
		b, _ := agentTestCompile(t, cur, raw)
		if len(b.Effects) == 0 {
			t.Fatalf("missing effect for %s", raw)
		}
		return b.Effects
	}
	name := effects(`{"op":"update_layers","layers":[{"id":"@a","name":"暖色"}]}`)
	redundant := effects(`{"op":"update_layers","layers":[{"id":"@a","name":"暖色","visible":true}]}`)
	other := effects(`{"op":"update_layers","layers":[{"id":"@b","name":"暖色"}]}`)
	move := effects(`{"op":"translate","ids":["@a"],"dx":1,"dy":-4}`)
	both := effects(`{"op":"update_layers","layers":[{"id":"@a","name":"暖色","offset_x":1,"offset_y":-4}]}`)
	if !slices.Equal(name, redundant) || slices.Equal(name, other) || len(both) != 2 || !slices.Contains(both, name[0]) || !slices.Contains(both, move[0]) {
		t.Fatal(name, redundant, other, move, both)
	}
}

func TestAgentIntentUsesFrozenRange(t *testing.T) {
	s := AgentSelection{LayerID: testAgentA, Face: "image", ManifestID: "left", Usage: "limited", Revision: 2, ID: "one"}
	left := intentRange(&s)
	s.Revision, s.ID = 4, "two"
	if intentRange(&s) != left {
		t.Fatal("submission identity used instead of coverage")
	}
	s.ManifestID = "right"
	if intentRange(&s) == left || left == intentRange(nil) {
		t.Fatal("unrelated coverage blocked")
	}
}
