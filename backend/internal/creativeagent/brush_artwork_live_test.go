package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestBrushSampleCap(t *testing.T) {
	guard := &disclosureTrialTransport{limit: 8, base: trialDryRun{t: t}, preview: []byte("fixture:image")}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "https://api.kbsfdxc.net/backend-api/codex/responses", strings.NewReader(`{"model":"`+liveImageModel+`"}`))
	checkLive(t, err)
	for range 8 {
		if _, err = guard.RoundTrip(req); err == nil || err.Error() != "offline trial" {
			t.Fatal(err)
		}
	}
	if _, err = guard.RoundTrip(req); err == nil || err.Error() != "disclosure trial request cap" || guard.sent.Load() != 8 {
		t.Fatal(err)
	}
}

// A fresh private directory per authorization. No customer documents,
// uploads, alternate providers, generation or automatic network retries.
var artworkOutput = flag.String("brush-krill-sample", "", "approved one-run synthetic output directory")

const sampleBrief = "请看我当前文档的预览，保留底图、脸和眼睛，给这个简笔头像补画有体积和毛流的银蓝色短发，刘海有前后穿插，两侧有自然收尖的飞丝。只用画笔，不生图。请自主选造型、笔路和配色，用一次前台 paint_image 在原图上方新建至少两个可分别调节的图层。这里可以用 read_image_doc 带 include_preview 看原图和保存后的合成。画后看成图，再简短说明效果和局限。"

func TestBrushArtworkSample(t *testing.T) {
	live := *artworkOutput != ""
	if !live && os.Getenv("BRUSH_BROWSER_REHEARSAL") != "1" {
		t.Skip("explicit browser rehearsal only")
	}
	dir := t.TempDir()
	if live {
		if os.Getenv("KRILL_AI_API_KEY") == "" {
			t.Fatal("missing approved route")
		}
		dir = *artworkOutput
		checkLive(t, os.Mkdir(dir, 0700))
	}
	ctx := t.Context()
	x, c := newSyntheticImage(t, dir)
	before := trialLayers(t, x)[0]
	x.preview = x.savePNG(t, "original", x.pixels, img.Bounds{Width: 512, Height: 512})
	id := x.sizedMediaRevision(x.alice, "image", "image/png", 512, 512)
	checkLive(t, x.alice.Insert(ctx, "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, x.doc, 4, id))
	trace := openDisclosureTrace(t, t.TempDir())
	trace.started = time.Now()
	payload := imageHintPayload(c, x.doc)
	payload["image_context"].(map[string]any)["revision"] = "4"
	payload["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: sampleBrief}}}
	var guard *disclosureTrialTransport
	if live {
		guard = newDisclosureTrial(t, x, false, true, 8, trace)
		payload["model_key"] = liveImageModel
		defer func() { t.Logf("network attempts %d/8", guard.sent.Load()) }()
	}
	x.service.EnableImagePages()
	version := syncBrush(t, x.fixture)
	editor := &trialEditor{x: x, before: id, original: before, browser: true, trace: trace, after: x.sizedMediaRevision(x.alice, "image", "image/png", 512, 512)}
	x.service.SetImageReader(editor)
	if live {
		guard.editor = editor
	} else {
		// A frozen, explicit pen must survive the real checkpoint and the
		// completed artwork must not add an automatic palette to the reply.
		payload["image_context"].(map[string]any)["brush_hint"] = json.RawMessage(`{"tool":"brush","settings":{"preset":{"id":"round-hard","version":2},"size":39,"hardness":100,"spacing":25,"flow":100,"opacity":100,"smoothing":0,"pressureSize":false,"pressureOpacity":false},"dynamics":{"end_px":80},"color":"#356588"}`)
		rehearseBrushArtwork(t, x, version, editor)
	}
	rec, err := x.service.CreateRun(ctx, x.alice, command(t, payload))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	defer func() {
		rows, err := x.db.Query("SELECT tool_key,state,COALESCE(error_code,''),coalesce(output->>'result','') FROM creative_agent_steps WHERE run_id=$1 AND kind='tool' ORDER BY ordinal", run.ID)
		checkLive(t, err)
		defer func() { checkLive(t, rows.Close()) }()
		for rows.Next() {
			var tool, state, code, reason string
			checkLive(t, rows.Scan(&tool, &state, &code, &reason))
			t.Log(tool, state, code, stringArgument(reason, "message"))
		}
		checkLive(t, rows.Err())
	}()
	for range 9 {
		checkLive(t, x.work(x.alice, run.ID))
		run, err = x.service.ReadRun(ctx, x.alice, run.ID)
		checkLive(t, err)
		if run.State != RunWaitingClient {
			break
		}
		if imageRevision(t, x.fixture, x.doc) != 4 || x.count("creative_image_jobs", "run_id=$1 AND kind='paint_image' AND state='queued'", run.ID) != 1 {
			t.Fatal("unexpected job or extra write", run.State)
		}
		if live && !trace.originalSent {
			t.Fatal("preview never delivered before paint")
		}
		faces := map[string]browserFace{}
		x.paintSample(t, faces)
		if imageRevision(t, x.fixture, x.doc) == 4 {
			continue
		}
		publishArtwork(t, editor, faces, dir)
	}
	layers := trialLayers(t, x)
	t.Logf("state=%s code=%s layers=%d reviewed=%t skill=%d", run.State, run.ErrorCode, len(layers), editor.sent, x.count("creative_run_skills", "run_id=$1 AND skill_version_id=$2 AND activated_at IS NOT NULL", run.ID, version))
	if !live {
		checkSampleWithoutPalette(t, x, run.ID)
	}
	if run.State != RunSucceeded || len(layers) < 3 || !editor.sent || imageRevision(t, x.fixture, x.doc) != 5 {
		t.Fatal("missing completion, independent layers or delivered composite")
	}
}

func checkSampleWithoutPalette(t *testing.T, x *syntheticImage, run string) {
	t.Helper()
	snapshot, err := x.service.ReadRunSnapshot(t.Context(), x.alice, run)
	checkLive(t, err)
	for _, block := range snapshot.Blocks {
		if block.Type != "tool" || block.Hidden {
			continue
		}
		var payload toolPayload
		checkLive(t, json.Unmarshal(block.Payload, &payload))
		if payload.ToolKey != paintImageTool || payload.Task == nil {
			continue
		}
		var r struct {
			Hints    json.RawMessage `json:"brush_hints"`
			Partial  json.RawMessage `json:"brush_partial"`
			Document string          `json:"document_id"`
		}
		checkLive(t, json.Unmarshal(payload.Task.Result, &r))
		if r.Hints != nil || r.Partial != nil || len(payload.SharedBrushes) != 0 || r.Document != x.doc || payload.DocumentID != x.doc || payload.Task.ToolStepID != payload.StepID {
			t.Fatal("unexpected paint receipt or automatic palette")
		}
		return
	}
	t.Fatal("missing paint receipt")
}

func publishArtwork(t *testing.T, e *trialEditor, faces map[string]browserFace, dir string) {
	t.Helper()
	x := e.x
	layers := trialLayers(t, x)
	if len(layers) < 2 || !reflect.DeepEqual(layers[0], e.original) {
		t.Fatal("original layer changed")
	}
	for _, l := range layers[1:] {
		if l.Paint == nil || !l.Paint.Clean || faces[l.Root].Format != "rgba8" {
			t.Fatal("missing painted source")
		}
		t.Logf("layer bounds %+v", l.Bounds)
	}
	data, err := json.Marshal(map[string]any{"rgba": x.pixels, "layers": layers, "faces": faces})
	checkLive(t, err)
	stem := strings.TrimSuffix(e.trace.file.Name(), ".jsonl")
	checkLive(t, os.WriteFile(stem+".tiles.json", data, 0600))
	revision := int64(imageRevision(t, x.fixture, x.doc))
	checkLive(t, e.renderSaved(t.Context(), revision))
	checkLive(t, os.WriteFile(filepath.Join(dir, "composite.png"), e.rendered, 0600))
	checkLive(t, x.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, ok, err := tx.AdvanceImagePreview(t.Context(), x.doc, revision, e.after)
		if !ok && err == nil {
			return fmt.Errorf("preview did not advance")
		}
		return err
	}))
}

// Only the offline model is given a known path. The live arm gets the brief
// and its own document preview, with no coordinates or supplied code.
func rehearseBrushArtwork(t *testing.T, x *syntheticImage, version string, e *trialEditor) {
	read := func(id string) llmgateway.ToolCall {
		return sceneCall(id, readImageDocTool, map[string]any{"document_id": x.doc, "include_preview": true})
	}
	code := `export default ({path})=>{
 const p=path.cubic([[154,170],[200,57],[300,97],[334,209]],40)
 const line=(key,w,color)=>({key,name:key,opacity:1,blend:'normal',ops:[{op:'stroke',brush:'hard',color,width_px:w,opacity:1,points:p,dynamics:{end_px:80}}]})
 return {layers:[line('mass',39,0x356588),line('shine',2,0xf2eeff)]}
 }`
	x.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		var content strings.Builder
		for _, m := range r.Chat.Messages {
			for _, b := range m.Blocks {
				content.WriteString(b.Text)
			}
		}
		if !strings.Contains(content.String(), "#356588") || strings.Contains(content.String(), "brush_hints") {
			t.Errorf("borrowed tip or local receipt lost its scope on turn %d", n)
		}
		switch n {
		case 1:
			return scriptedResult(r, sceneCall("activate", loadSkillTool, map[string]any{"skill_version_id": version}), read("original")), nil
		case 2:
			return scriptedResult(r, sceneCall("study", readSkillTool, map[string]any{"skill_version_id": version, "path": "references/hair.md"})), nil
		case 3:
			return scriptedResult(r, sceneCall("paint", paintImageTool, map[string]any{"document_id": x.doc, "based_on_revision": "4", "parameters": []any{}, "seed": 19, "code": code})), nil
		case 4:
			return scriptedResult(r, read("review")), nil
		}
		for _, m := range r.Chat.Messages {
			for _, b := range m.Blocks {
				if b.Image != nil && b.Image.RevisionID == e.after && len(e.rendered) > 0 && !bytes.Equal(e.rendered, x.preview) {
					e.sent = true
				}
			}
		}
		return scriptedResult(r), nil
	}
}
