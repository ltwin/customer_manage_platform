package creativeagent

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Default to an entirely local Responses transport. A live trial requires
// separate approval, the original route, and a fresh, private output path.
var brushDialogueDir = flag.String("brush-krill-share", "", "fresh output directory for one approved text-only brush handoff")

const shareBrief = "我想自己接着画。请直接给我两支能在这里取用的笔，一支 3 像素、笔压控制大小、末尾 18 像素收锋的勾线笔，另一支 24 像素的柔边橡皮。保留我自己的颜色。不要动图，不用看图，也不用生图。"

type brushTextTransport struct {
	next http.RoundTripper
	step int
}

func (d *brushTextTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	b, err := r.GetBody()
	if err != nil {
		return nil, err
	}
	raw, err := io.ReadAll(b)
	_ = b.Close()
	if err != nil {
		return nil, err
	}
	var envelope struct {
		Input json.RawMessage `json:"input"`
	}
	if json.Unmarshal(raw, &envelope) != nil || len(envelope.Input) == 0 {
		return nil, errors.New("missing text request")
	}
	for _, media := range []string{"data:image/", "input_image", "image_url", "file_data", "input_file", "input_audio", "input_video"} {
		if bytes.Contains(envelope.Input, []byte(media)) {
			return nil, errors.New("non-text content in brush trial")
		}
	}
	d.step++
	if d.step == 1 {
		if !bytes.Contains(raw, []byte(brushSharePurpose)) {
			return nil, errors.New("missing brush handoff hint in the first editor request")
		}
		if bytes.Contains(raw, []byte(shareBrushTool)) {
			return nil, errors.New("not a blind discovery trial")
		}
	}
	if d.next != nil {
		return d.next.RoundTrip(r)
	}
	out := []any{}
	switch d.step {
	case 1, 2:
		name, args := searchToolsTool, `{"query":"借笔"}`
		if d.step == 2 {
			name, args = shareBrushTool, `{"brushes":[{"name":"勾线笔","settings":{"size":3,"pressureSize":true},"dynamics":{"end_px":18}},{"name":"柔边橡皮","tool":"erase","settings":{"size":24,"hardness":0}}]}`
		}
		out = append(out, map[string]any{"type": "function_call", "name": name, "arguments": args, "call_id": fmt.Sprint("offer", d.step)})
	default:
		out = append(out, json.RawMessage(`{"type":"message","role":"assistant","content":[{"type":"output_text","text":"已分享两支笔。"}]}`))
	}
	return rehearsalResponse(r, d.step, out)
}

func TestBrushShareDialogue(t *testing.T) {
	dir := t.TempDir()
	live := *brushDialogueDir != ""
	if live {
		if os.Getenv("KRILL_AI_API_KEY") == "" {
			t.Fatal("missing approved route")
		}
		dir = *brushDialogueDir
		checkLive(t, os.Mkdir(dir, 0700))
	}
	x, c := newBrushFixture(t, dir)
	trace := openDisclosureTrace(t, dir)
	trace.started = time.Now()
	guard := newDisclosureTrial(t, x, false, live, 4, trace)
	wire := &brushTextTransport{}
	if live {
		wire.next = guard.base
		if wire.next == nil {
			t.Fatal("missing approved transport")
		}
	}
	guard.base = wire
	x.service.EnableImagePages()
	x.service.SetImageReader(nil)
	payload := imageHintPayload(c, x.doc)
	payload["model_key"] = liveImageModel
	payload["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: shareBrief}}}
	ctx := t.Context()
	rec, err := x.service.CreateRun(ctx, x.alice, command(t, payload))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	defer func() { t.Logf("live=%v text turns=%d/4", live, wire.step) }()
	defer trace.journal(x, run.ID)
	checkLive(t, x.work(x.alice, run.ID))
	run, err = x.service.ReadRun(ctx, x.alice, run.ID)
	checkLive(t, err)
	snapshot, err := x.service.ReadRunSnapshot(ctx, x.alice, run.ID)
	checkLive(t, err)
	var tips []sharedBrush
	for _, block := range snapshot.Blocks {
		if block.Type != BlockTool || block.Hidden {
			continue
		}
		var p toolPayload
		checkLive(t, json.Unmarshal(block.Payload, &p))
		t.Log(p.ToolKey, block.State, p.ErrorCode)
		if p.ToolKey != shareBrushTool || block.State != "succeeded" {
			continue
		}
		if p.DocumentID != x.doc {
			t.Fatal("other document")
		}
		tips = append(tips, p.SharedBrushes...)
	}
	if run.State != RunSucceeded || len(tips) != 2 || imageRevision(t, x.fixture, x.doc) != 2 || x.count("creative_image_jobs", "run_id=$1", run.ID) != 0 {
		t.Fatalf("state=%s code=%s brushes=%d", run.State, run.ErrorCode, len(tips))
	}
	if tips[0].Brush.Tool == "erase" {
		tips[0], tips[1] = tips[1], tips[0]
	}
	raw, err := json.Marshal(tips)
	checkLive(t, err)
	checkLive(t, os.WriteFile(filepath.Join(dir, "tips.json"), raw, 0600))
	var pen, eraser struct {
		Size, Hardness int
		PressureSize   bool
	}
	var shape struct {
		End float64 `json:"end_px"`
	}
	checkLive(t, json.Unmarshal(tips[0].Brush.Settings, &pen))
	checkLive(t, json.Unmarshal(tips[1].Brush.Settings, &eraser))
	checkLive(t, json.Unmarshal(tips[0].Brush.Dynamics, &shape))
	if tips[0].Brush.Tool != "brush" || pen.Size != 3 || !pen.PressureSize || shape.End != 18 || tips[0].Brush.Color != "" ||
		tips[1].Brush.Tool != "erase" || eraser.Size != 24 || eraser.Hardness >= 100 {
		t.Fatal("settings differ from the brief", string(raw))
	}
}
