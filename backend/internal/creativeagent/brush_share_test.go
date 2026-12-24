package creativeagent

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

const twoBrushes = `{"brushes":[{"name":"转折亮边","settings":{"size":3,"hardness":85,"pressureSize":true,"aspect":0.4,"angle_deg":-22,"follow":true},"dynamics":{"end_px":18,"min_width_px":0.2},"color":"#aBcDEF","approximate":true},{"name":"柔擦","tool":"erase","settings":{"size":24,"hardness":0,"flow":58}}]}`

func TestBrushShareOnDemand(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	seq := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(call("find", 0, searchToolsTool, `{"query":"借笔","domain":"image"}`)),
		imageTurn(call("bad", 0, "share_brush", strings.Replace(twoBrushes, `"size":24`, `"size":0`, 1))),
		imageTurn(call("share", 0, "share_brush", twoBrushes)),
	}}
	run := imageRun(t, f, c, doc, seq)
	if run.State != RunSucceeded || len(seq.seen) != 4 {
		t.Fatal(run.State, run.ErrorCode, len(seq.seen))
	}
	if offered(seq.request(1), "share_brush") || !offered(seq.request(2), "share_brush") ||
		!strings.Contains(toolResult(seq.request(3), 0), "brushes[1].settings.size") ||
		!strings.Contains(toolResult(seq.request(4), 0), `"shared":2`) {
		t.Fatal(toolNames(seq.request(1)), toolNames(seq.request(2)), toolResult(seq.request(3), 0), toolResult(seq.request(4), 0))
	}
	if imageRevision(t, f, doc) != 2 || f.count("creative_agent_tool_tasks", "source_run_id=$1", run.ID) != 0 {
		t.Fatal("sharing created a revision or page task")
	}
	for range 2 {
		snapshot, err := f.service.ReadRunSnapshot(t.Context(), f.alice, run.ID)
		if err != nil {
			t.Fatal(err)
		}
		cards := 0
		for _, b := range snapshot.Blocks {
			if b.Type != BlockTool {
				continue
			}
			var p struct {
				Tool    string `json:"tool_key"`
				Doc     string `json:"document_id"`
				Brushes []struct {
					Name        string
					Approximate bool
					Brush       struct {
						Tool, Color string
						Settings    struct {
							Size, Opacity, Hardness, Flow, Spacing int
							PressureSize, Follow                   bool
						}
						Dynamics map[string]float64
					}
				} `json:"shared_brushes"`
			}
			if err := json.Unmarshal(b.Payload, &p); err != nil {
				t.Fatal(err)
			}
			if len(p.Brushes) == 0 {
				continue
			}
			cards++
			if b.Hidden || b.State != "succeeded" || p.Tool != "share_brush" || p.Doc != doc || len(p.Brushes) != 2 {
				t.Fatal(string(b.Payload))
			}
			a, z := p.Brushes[0], p.Brushes[1]
			if a.Name != "转折亮边" || !a.Approximate || a.Brush.Tool != "brush" ||
				a.Brush.Settings.Size != 3 || a.Brush.Settings.Opacity != 100 || !a.Brush.Settings.PressureSize ||
				!a.Brush.Settings.Follow || a.Brush.Dynamics["end_px"] != 18 || !strings.EqualFold(a.Brush.Color, "#abcdef") ||
				z.Brush.Tool != "erase" || z.Brush.Settings.Flow != 58 || z.Brush.Settings.Hardness != 0 ||
				z.Brush.Color != "" || z.Brush.Settings.Spacing != 25 {
				t.Fatal(string(b.Payload))
			}
		}
		if cards != 1 {
			t.Fatal("unexpected number of cards", cards)
		}
	}
}

const brushSharePurpose = "分享手绘笔刷"

func TestBrushSharePriorRegistry(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: model}, brush: f.service.brushEnvironment()}
	checkDiscovery := func(label string, want bool) {
		t.Helper()
		hint := h.capabilityHint()
		allowed := h.allowed(shareBrushTool)
		if allowed != want || strings.Contains(hint, brushSharePurpose) != want || strings.Contains(hint, shareBrushTool) {
			t.Fatalf("%s: want sharing and hint=%t, got sharing=%t hint=%q", label, want, allowed, hint)
		}
	}
	checkDiscovery("canvas", false)
	h.focus = initialFocus(nil, []sceneInput{{Snapshot: map[string]any{"kind": "image_ref", "document_id": "d"}}})
	checkDiscovery("image reference", false)
	h.focus = initialFocus(nil, []sceneInput{{Snapshot: map[string]any{"kind": "image_context", "document_id": "d"}}})
	checkDiscovery("image editor", true)
	current, err := newRunCheckpoint(h)
	if err != nil {
		t.Fatal(err)
	}
	saved := f.service.definitions
	f.service.definitions = slices.DeleteFunc(slices.Clone(saved), func(d agentToolDefinition) bool { return d.entry.Key == "share_brush" })
	old, err := registryDigest(h)
	f.service.definitions = saved
	if err != nil || old == current.registryDigest {
		t.Fatal(old, err)
	}
	if err = current.matchOlderRegistry(old); err != nil || current.registryDigest != old {
		t.Fatal("could not resume without sharing", err)
	}
	checkDiscovery("restored registry without sharing", false)
}

func TestBrushShareDiagnosticFields(t *testing.T) {
	for _, data := range []struct{ from, to, path string }{
		{`"brushes":`, `"Brushes":`, "brushes"},
		{`"name":"柔擦"`, `"name":"细笔","name":"柔擦"`, "brushes"},
		{`"min_width_px":0.2`, `"min_width_px":4`, "brushes[0].dynamics.min_width_px"},
		{`"size":3`, `"size":3,"preset":{"id":"round-hard","version":9}`, "brushes[0].settings.preset"},
		{`"hardness":85`, `"hardness":null`, "brushes[0].settings.hardness"},
		{`"size":3`, `"size":3,"exposure":4`, "brushes[0].settings"},
		{`"end_px":18`, `"end_px":10001`, "brushes[0].dynamics.end_px"},
	} {
		_, err := parseBrushShare(strings.Replace(twoBrushes, data.from, data.to, 1))
		var field *toolInputError
		if !errors.As(err, &field) || field.field != data.path {
			t.Errorf("%s got %v, want %s", data.to, err, data.path)
		}
	}
}

func TestBrushShareInput(t *testing.T) {
	for _, pair := range [][2]string{
		{`"size":24`, `"size":5001`}, {`"hardness":85`, `"hardness":null`}, {`"size":24`, `"size":3.5`},
		{`"name":"转折亮边"`, `"name":" "`}, {`"min_width_px":0.2`, `"min_width_px":4`},
		{`"end_px":18`, `"width":[[1,3]]`}, {`"tool":"erase"`, `"tool":"erase","color":"#ffffff"`},
		{`"aspect":0.4`, `"aspect":0`}, {`"size":3`, `"size":3,"samples":[]`}, {`"brushes":`, `"document_id":"x","brushes":`},
		{`"approximate":true`, `"path":"secret"`}, {`"color":"#aBcDEF"`, `"color":"red"`},
		{`"size":3`, `"size":3,"preset":{"id":"round-hard","version":3}`},
	} {
		_, err := parseBrushShare(strings.Replace(twoBrushes, pair[0], pair[1], 1))
		var input *toolInputError
		if !errors.As(err, &input) || input.field == "" {
			t.Errorf("%s: %v", pair[1], err)
		}
	}
}

// Interrupt just after the durable receipt. The original tool set and the
// number of cards survive a worker change, even across the introduction of
// share_brush. This exercises journal replay, not just registry hashing.
func TestBrushShareRestart(t *testing.T) {
	for _, legacy := range []bool{true, false} {
		key, args := shareBrushTool, twoBrushes
		if legacy {
			key, args = searchToolsTool, `{"names":["share_brush"]}`
		}
		t.Run(key, func(t *testing.T) {
			f, c, doc, _ := setupImageHint(t, false)
			f.service.EnableImagePages()
			defs := f.service.definitions
			if legacy {
				f.service.definitions = slices.DeleteFunc(slices.Clone(defs), func(d agentToolDefinition) bool { return d.entry.Key == shareBrushTool })
			}
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
				imageTurn(call("offer", 0, key, args)),
			}}
			f.vendor.script = (*localScript)(s).answer
			ack, err := f.service.CreateRun(t.Context(), f.alice, command(t, imageHintPayload(c, doc)))
			checkLive(t, err)
			var run Run
			checkLive(t, json.Unmarshal(ack.Outcome.Response, &run))
			held := cutBatch(t, f, run.ID, key)
			f.service.definitions = defs
			for range 2 {
				result, err := f.service.executeTurn(t.Context(), f.alice, held)
				if err != nil || !result.Delivered || len(s.seen) != 2 {
					t.Fatal("repeated model call or failed recovery", err, len(s.seen))
				}
			}
			expected := 1
			if legacy {
				expected = 0
			}
			if f.count("creative_agent_blocks", "run_id=$1 AND payload ? 'shared_brushes'", run.ID) != expected ||
				offered(s.request(2), shareBrushTool) == legacy || imageRevision(t, f, doc) != 2 {
				t.Fatal("inconsistent tools, extra card or edit after restart", toolNames(s.request(2)))
			}
		})
	}
}
