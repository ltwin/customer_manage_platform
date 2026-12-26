//go:build shootdemo

package main

import (
	"encoding/json"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
)

func TestShootDemoGenerationStudioShotProof(t *testing.T) {
	var p renderProof
	if err := json.Unmarshal([]byte(`{"output":"shot","scene":"set","marker":"cut","revision":"7","aspect":"2:3","clay":"a","lit":"b","reference":"c","lighting":{"backend":"webgpu","max_texture_size":16384,"world_trace":{"state":"ready_full"}}}`), &p); err != nil {
		t.Fatal(err)
	}
	var draft creativecanvas.NodePrompt
	if err := json.Unmarshal([]byte(`{"parameters":{"aspect_ratio":"2:3"},"references":[{"content_revision_id":"a"},{"content_revision_id":"b"},{"content_revision_id":"c"}]}`), &draft); err != nil {
		t.Fatal(err)
	}
	n := creativecanvas.Node{ID: "shot", TypeKey: "core.image", Prompt: &draft}
	if !p.ready(&draft) || !p.matches(n) {
		t.Fatal("valid pinned shot")
	}
	if !p.targets(json.RawMessage(`{"shoot_frame":{"document":"set","marker":"cut","revision":"7"}}`)) || !p.targets(json.RawMessage(`{}`)) {
		t.Fatal("valid agent or handwritten target")
	}
	for _, target := range []string{
		`{"shoot_frame":{"document":"other","marker":"cut","revision":"7"}}`,
		`{"shoot_frame":{"document":"set","marker":"other","revision":"7"}}`,
		`{"shoot_frame":{"document":"set","marker":"cut","revision":"8"}}`,
		`{"shoot_frame":{}`,
	} {
		if p.targets(json.RawMessage(target)) {
			t.Fatal("foreign or invalid target", target)
		}
	}
	if (renderProof{}).targets(json.RawMessage(`{"shoot_frame":{"document":"set","marker":"cut","revision":"7"}}`)) {
		t.Fatal("generation must wait for pinned images")
	}
	draft.References[0], draft.References[1] = draft.References[1], draft.References[0]
	if p.matches(n) {
		t.Fatal("reversed lighting and structure")
	}
	draft.References[0], draft.References[1] = draft.References[1], draft.References[0]
	draft.References = draft.References[:2]
	if p.matches(n) {
		t.Fatal("lost selected character view")
	}
	draft.Parameters = json.RawMessage(`{"aspect_ratio":"3:2"}`)
	if p.ready(&draft) {
		t.Fatal("wrong aspect")
	}
	draft.Parameters = json.RawMessage(`{"aspect_ratio":"2:3"}`)
	p.Lighting.WorldTrace = nil
	if p.ready(&draft) {
		t.Fatal("missing GI proof")
	}
}
