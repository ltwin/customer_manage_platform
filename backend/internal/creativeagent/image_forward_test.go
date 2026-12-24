package creativeagent

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Exercise the lease/verification/adoption path, with an independent
// photographer edit arriving after the renderer read the approved baseline.
func TestImagePageForward(t *testing.T) {
	for _, tc := range []struct{ overlap, sample bool }{{}, {true, false}, {false, true}, {true, true}} {
		overlap := tc.overlap
		x, c := newSyntheticImage(t, t.TempDir())
		x.service.EnableImagePages()
		ctx := t.Context()
		read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
		ops := []map[string]any{{"op": "fill", "id": imageHintLayer, "color": "#123456"}}
		if tc.sample {
			ops = append([]map[string]any{{"op": "sample", "id": imageHintLayer, "x": 511.5, "y": 511.5}}, ops...)
		}
		edit := imageCall("fill", x.doc, "4", ops...)
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(edit)}}
		run := imageRun(t, x.fixture, c, x.doc, s)
		if run.State != RunWaitingClient {
			t.Fatal(run.State, lastTool(s.request(len(s.seen))))
		}
		job := imageClaim(t, x.fixture, x.doc, "forward")
		if job == nil {
			t.Fatal("missing job")
		}
		box := img.Bounds{Width: 512, Height: 512}
		left, right := bytes.Clone(x.pixels), bytes.Clone(x.pixels)
		left[3] = 81
		right[len(right)-1] = 140
		if overlap {
			right[3] = 7
		}
		x.writePixels(t, right)
		candidate := x.root(t, "rgba8", box, left)
		result := map[string]any{"operations": []any{map[string]any{"op": "set_layer_pixels", "id": imageHintLayer, "manifest_root_id": candidate, "pixel_bounds": box}}}
		if tc.sample {
			result["sample"] = "#79b19b"
		}
		raw, err := json.Marshal(result)
		checkLive(t, err)
		answer := pageAnswer(job, "forward", string(raw))
		for range 2 {
			receipt, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, job.ID, answer)
			checkLive(t, err)
			if overlap {
				if receipt.State != "failed" || !bytes.Contains(receipt.Result, []byte("layer:"+imageHintLayer+":pixels")) || imageRevision(t, x.fixture, x.doc) != 5 {
					t.Fatal(string(receipt.Result))
				}
			} else if receipt.State != "succeeded" || imageRevision(t, x.fixture, x.doc) != 6 {
				t.Fatal(string(receipt.Result))
			} else if tc.sample && !bytes.Contains(receipt.Result, []byte("#79b19b")) {
				t.Fatal("merged paint dropped its fixed sample", string(receipt.Result))
			}
		}
		if !overlap {
			right[3] = 81
		}
		want := x.root(t, "rgba8", box, right)
		checkLive(t, x.alice.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
			head, err := creativedocument.ReadAtInSnapshot(ctx, tx, x.doc, img.TypeKey, 0)
			if err != nil {
				return err
			}
			var d img.DocumentState
			if err = json.Unmarshal(head.Content.Payload.LayeredImage, &d); err != nil {
				return err
			}
			if len(d.Layers) != 1 || d.Layers[0].Root != want {
				t.Fatal("wrong combined root")
			}
			return nil
		}))
	}
}

func TestImagePageForwardFields(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read),
		func(req llmgateway.ProviderRequest) llmgateway.Result {
			f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("已改名"))
			return scriptedResult(req, imageCall("opacity", doc, "2", map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": imageHintLayer, "opacity": 0.6}}}))
		},
	}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || imageRevision(t, f, doc) != 4 {
		t.Fatal(run.State, lastTool(s.request(len(s.seen))))
	}
	raw, err := creativedocument.Read(t.Context(), f.alice, doc)
	if err != nil {
		t.Fatal(err)
	}
	var current struct{ Image img.DocumentState }
	if err = json.Unmarshal(raw, &current); err != nil || len(current.Image.Layers) != 1 || current.Image.Layers[0].Name != "已改名" || current.Image.Layers[0].Opacity != .6 {
		t.Fatal(err, string(raw))
	}
}
