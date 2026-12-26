//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"image/png"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestShootDemoPoseReferences(t *testing.T) {
	ids, err := proofReferences(poseProofArgs{Query: "大剑、拖剑 起跳 抬膝"})
	if err != nil || len(ids) < 2 || ids[0] != "pose_cosplay_wake@1" {
		t.Fatal(ids, err)
	}
	for _, a := range []poseProofArgs{{}, {IDs: []string{"unknown"}}, {Query: "剑", IDs: ids}} {
		if _, err := proofReferences(a); err == nil {
			t.Fatal(a)
		}
	}
}

func TestShootDemoPreviewBoundToExecution(t *testing.T) {
	old := extensionProofTools
	extensionProofTools = map[string]string{trialTool: "试摆"}
	defer func() { extensionProofTools = old }()
	t.Chdir("../../..")
	raw, err := runSolver(t.Context(), "frontend/scripts/poses/contact.mjs", []byte(`{"ids":["pose_cosplay_wake@1"]}`))
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(raw.Image))
	if err != nil || cfg.Width != 768 || cfg.Height != 768 {
		t.Fatal(cfg, err)
	}
	one, two := &runtimeHandler{}, &runtimeHandler{}
	one.keepProof(raw.Report, raw.Image)
	id, _ := raw.Report["preview_content_revision_id"].(string)
	if id == "" || one.toolProof(id) == nil || two.toolProof(id) != nil {
		t.Fatal("unexpected visibility")
	}
	if _, err = one.promptImage(t.Context(), id, 16, false); err == nil {
		t.Fatal("oversized preview")
	}
	one.keepProof(raw.Report, raw.Image)
	if len(one.toolProofs) != 1 {
		t.Fatal("duplicate proof")
	}
	// Fill the remaining slots and check the oldest one is discarded.
	for i := 0; i < 8; i++ {
		one.keepProof(raw.Report, append(bytes.Clone(raw.Image), byte(i)))
	}
	latest := raw.Report["preview_content_revision_id"].(string)
	if len(one.toolProofs) != 8 || one.toolProof(id) != nil || one.toolProof(latest) == nil {
		t.Fatal("unexpected proof eviction")
	}
}

func TestShootDemoTrialPixelsBeforeSelection(t *testing.T) {
	f, c, doc := studioSet(t)
	ref := approveRole(t, f, "甲")
	consent := libraryConsent(t, f, c.ID)
	t.Chdir("../../..")
	old := extensionProofTools
	extensionProofTools = map[string]string{trialTool: "同机位试摆"}
	defer func() { extensionProofTools = old }()
	design := `{"place":"hall","cast":[{"id":"a","name":"甲","model":"female","character_revision_id":"` + ref.Revision + `"}],"limits":{"props":"none"},"shots":[{"name":"迎击","intent":"提膝","adaptation":"改肩","camera":{"at":[0,1,4],"to":[0,1,0],"mm":45,"aspect":"3:2"},"actors":[{"id":"a","at":[0,0,0],"pose_id":"pose_cosplay_wake@1","joints":{"chest":{"roll":5}}}],"alternatives":[{"name":"转身","actors":[{"id":"a","at":[0,0,0],"pose_id":"pose_cosplay_chase@1","joints":{"spine":{"roll":5}}}]}]}]}`
	raw, _ := json.Marshal(seriesArgs{ID: doc, Revision: 1, Design: design})
	checked := false
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		if n == 1 {
			return scriptedResult(r, call("study", 0, trialTool, string(raw))), nil
		}
		for _, m := range r.Chat.Messages {
			for _, b := range m.Blocks {
				if img := b.Image; img != nil && strings.HasPrefix(img.RevisionID, "proof:") {
					checked = true
				}
			}
		}
		if !checked {
			t.Errorf("no trial image, text=%v", lastTool(r))
		}
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "只在内存试摆，暂不选择"})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.work(f.alice, run.ID); err != nil || !checked {
		t.Fatal(err, checked)
	}
}
