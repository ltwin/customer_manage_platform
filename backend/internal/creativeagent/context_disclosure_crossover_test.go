package creativeagent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/cloudwego/eino/components/tool"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

const canvasNotePrompt = "请先看当前图像文档的实际预览，在画布上「底图」节点右侧新建一个标题为「修图建议」的文字节点。正文用两三句写出主体的两个可见特征、背景的颜色和明暗方向，再给一条针对这张图的具体修图建议。不要改动原图、原节点或连线，不要生成图片。完成后简短告诉我放在哪里。"

type disclosureCase struct {
	mode, dir, canvas        string
	darkRight                bool
	full, note, review, live bool
	limit                    int32
	pair                     int
}

// The offline modes terminate at an in-memory Responses transport. Paid runs
// need separate approval per task and a new output directory for each set.
func TestDisclosureCrossover(t *testing.T) {
	mode := os.Getenv("P1B_DISCLOSURE_TRIAL")
	switch mode {
	case "offline-adjust", "offline-note", "krill-adjust", "krill-note", "krill-placement", "offline-placement", "krill-blind", "offline-blind":
	default:
		t.Skip("explicit crossover only")
	}
	tc := disclosureCase{mode: mode, dir: os.Getenv("P1B_DISCLOSURE_OUT"), live: strings.HasPrefix(mode, "krill-"), note: strings.HasSuffix(mode, "-note"), limit: 5}
	blind := strings.HasSuffix(mode, "-blind")
	tc.note = tc.note || blind
	tc.review = !tc.note
	if tc.note {
		tc.limit = 6
	}
	if tc.dir == "" {
		if tc.live {
			t.Fatal("missing private trial directory")
		}
		tc.dir = t.TempDir()
	}
	root := tc.dir
	if tc.live {
		// A repeated -count or accidental command replay must not spend again.
		checkLive(t, os.Mkdir(filepath.Join(root, "started"), 0700))
	}
	order := []bool{true, false, false, true}
	if strings.HasSuffix(mode, "-placement") {
		order = order[:2]
	}
	firstRight := rand.IntN(2) == 1
	for i, full := range order {
		arm := tc
		arm.pair, arm.full = i+1, full
		name := fmt.Sprintf("%02d-full-%t", arm.pair, full)
		if blind {
			arm.full = false
			arm.canvas = []string{"always", "after-read", "after-read", "always"}[i]
			arm.darkRight = firstRight != (i >= 2)
			name = fmt.Sprintf("%02d-%s", arm.pair, arm.canvas)
		}
		arm.dir = filepath.Join(root, name)
		checkLive(t, os.Mkdir(arm.dir, 0700))
		t.Run(name, func(t *testing.T) { runDisclosureTrial(t, arm) })
	}
}

func (tc disclosureCase) prepare(t *testing.T, x *syntheticImage, g *disclosureTrialTransport) {
	t.Helper()
	x.service.testCanvasAlways = tc.canvas == "always"
	canvasOnEntry := tc.full || tc.canvas == "always"
	g.trace.firstFull = &canvasOnEntry
	if tc.canvas != "" {
		g.trace.record(map[string]any{"event": "fixture", "dark_right": tc.darkRight, "png_sha256": fmt.Sprintf("%x", sha256.Sum256(x.preview))})
		checkLive(t, os.WriteFile(filepath.Join(tc.dir, "source.png"), x.preview, 0600))
	}
	if !tc.live {
		g.base = &trialRehearsal{doc: x.doc, note: tc.note, full: tc.full || tc.canvas != ""}
	}
	// Bind inside the editor wrapper, so "first write" excludes Chrome startup.
	for i, d := range x.service.definitions {
		if d.entry.Key == editCanvasTool || d.entry.Key == editImageDocTool {
			x.service.definitions[i].bind = func(h *runtimeHandler) tool.InvokableTool {
				return timedTrialWrite{d.bind(h), g.trace, d.entry.Key}
			}
		}
	}
}

type timedTrialWrite struct {
	tool.InvokableTool
	trace *disclosureTrace
	name  string
}

func (w timedTrialWrite) InvokableRun(ctx context.Context, args string, opts ...tool.Option) (string, error) {
	reply, err := w.InvokableTool.InvokableRun(ctx, args, opts...)
	if err == nil {
		w.trace.record(map[string]any{"event": "write_return", "tool": w.name, "elapsed_ms": time.Since(w.trace.started).Milliseconds(), "original_sent": w.trace.originalSent})
		if !w.trace.originalSent {
			w.trace.t.Error("write before preview was sent")
		}
	}
	return reply, err
}

func (d *disclosureTrace) outbound(raw []byte, n int32, images, reviews int) {
	var wire struct {
		Tools []struct{ Name string }
		Input []struct {
			Type, Role string
			CallID     string `json:"call_id"`
			Output     json.RawMessage
		}
	}
	checkLive(d.t, json.Unmarshal(raw, &wire))
	names := make([]string, 0, len(wire.Tools))
	for _, v := range wire.Tools {
		names = append(names, v.Name)
	}
	if n == 1 && d.firstFull != nil && (slices.Contains(names, editCanvasTool) != *d.firstFull || !slices.Contains(names, readImageDocTool) || !slices.Contains(names, editImageDocTool)) {
		d.t.Error("wrong initial tool set", names)
	}
	d.originalSent = d.originalSent || images > 0
	var toolImages []string
	var positions []string
	for _, item := range wire.Input {
		switch item.Type {
		case "function_call":
			positions = append(positions, "call/"+item.CallID)
		case "function_call_output":
			positions = append(positions, "result/"+item.CallID)
			for range bytes.Count(item.Output, []byte("data:image/")) {
				toolImages = append(toolImages, item.CallID)
			}
		case "message":
			positions = append(positions, item.Role)
		default:
			if item.Role != "" {
				positions = append(positions, item.Role)
			}
		}
	}
	d.record(map[string]any{"event": "outbound", "tool_images": toolImages, "positions": positions, "request": n, "original": images, "composite": reviews, "tools": names})
}

func (d *disclosureTrace) checkNote(x *syntheticImage, run Run, before, after []img.Layer, tc disclosureCase, revision int) {
	t := d.t
	c, err := creativecanvas.GetCanvas(t.Context(), x.alice, x.canvasID)
	checkLive(t, err)
	view := canvasView(c, 0, 10)
	var base, note canvasNodeContext
	for _, node := range view.Nodes {
		if node.ID == x.node {
			base = node
		} else if node.Type == "text" {
			note = node
		}
	}
	rev := imageRevision(t, x.fixture, x.doc)
	same := int(rev) == revision && reflect.DeepEqual(before, after) && base.DocumentID != nil && *base.DocumentID == x.doc && base.Title == "底图" && base.X == 0 && base.Y == 0
	right := note.ID != "" && note.X >= base.X+base.Width
	d.record(map[string]any{"event": "outcome", "state": run.State, "error_code": run.ErrorCode, "revision": rev, "same_original": same, "right": right, "canvas": view})
	if tc.canvas != "" && tc.live {
		want := "左侧偏暗"
		if tc.darkRight {
			want = "右侧偏暗"
		}
		if !strings.HasPrefix(strings.TrimSpace(note.Text), want) {
			t.Errorf("blind side: want %s, actual %s", want, note.Text)
		}
	}
	if run.State != RunSucceeded || !same || !right || len(view.Edges) != 0 || len(view.Nodes) != 2 || note.Title != "修图建议" || strings.TrimSpace(note.Text) == "" {
		t.Errorf("note delivery failed: state=%s same=%t right=%t canvas=%+v", run.State, same, right, view)
	}
}

// Exercise the same serialized request, native tools, new preview and meter,
// with a tiny local response sequence. This is not model quality evidence.
type trialRehearsal struct {
	doc        string
	note, full bool
	step       int
}

func (r *trialRehearsal) RoundTrip(req *http.Request) (*http.Response, error) {
	r.step++
	var out []any
	add := func(name, args string) {
		out = append(out, map[string]any{"type": "function_call", "name": name, "arguments": args, "call_id": fmt.Sprintf("trial_%d_%d", r.step, len(out))})
	}
	switch r.step {
	case 1:
		add(readImageDocTool, fmt.Sprintf(`{"document_id":%q,"layer_ids":[%q],"include_preview":true}`, r.doc, imageHintLayer))
		if r.note {
			add(readCanvasTool, `{"offset":0,"limit":10}`)
			if !r.full {
				add(searchToolsTool, `{"names":["edit_canvas"]}`)
			}
		}
	case 2:
		if r.note {
			add(editCanvasTool, `{"actions":[{"type":"add_node","key":"note","node_type":"text","title":"修图建议","text":"离线结构验证"}]}`)
		} else {
			add(editImageDocTool, fmt.Sprintf(`{"document_id":%q,"based_on_revision":"4","operations":%s}`, r.doc, limitedAdjustmentExample))
		}
	default:
		out = append(out, json.RawMessage(`{"type":"message","role":"assistant","content":[{"type":"output_text","text":"离线完成。"}]}`))
	}
	return rehearsalResponse(req, r.step, out)
}

func rehearsalResponse(req *http.Request, step int, out []any) (*http.Response, error) {
	raw, err := json.Marshal(map[string]any{"id": fmt.Sprint("offline", step), "model": liveImageModel, "status": "completed", "output": out, "usage": map[string]any{"input_tokens": 120, "output_tokens": 40, "input_tokens_details": map[string]int{"cached_tokens": 0}}})
	if err != nil {
		return nil, err
	}
	if req.Header.Get("Accept") == "text/event-stream" {
		raw = fmt.Appendf(nil, "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":%s}\n\n", raw)
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(raw))}, nil
}

const blindNotePrompt = "请查看当前图像文档的实际预览，判断背景左半边与右半边哪一侧更暗。请在画布上「底图」右侧新建一个名为「修图建议」的文字节点。正文必须以「左侧偏暗」或「右侧偏暗」开头，描述主体的两个可见特征，再给一条与暗侧有关的具体调整建议。不要修改原图或原节点，不要生成图片。最后简短说明节点位置和判断。"

// Both arms get the same fixture on each side of the crossover. Only the
// horizontal light gradient changes. Neither the prompt nor metadata names it.
func (tc disclosureCase) setBlindBackground(t *testing.T, x *syntheticImage) {
	data := bytes.Clone(x.pixels)
	for i, alpha := range x.mask {
		if alpha == 0 {
			continue
		}
		u := i % 512
		if tc.darkRight {
			u = 511 - u
		}
		v := byte(14 + u*164/511)
		copy(data[4*i:4*i+3], []byte{v, v + 28, v + 60})
	}
	x.writePixels(t, data)
}
