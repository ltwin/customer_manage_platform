package creativeagent

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
	"time"

	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

// A single opt-in invocation covers two independent documents, three capped
// commissions. No external sources, uploads, generation, retries or fallbacks.
// The default browser rehearsal uses the real wire format with NO network.
var openArtworkDir = flag.String("brush-open-krill", "", "fresh private output directory for an approved drawing comparison")

const (
	lightningBrief = "在画面右侧的蓝色背景上手绘一道从右上劈向右下的蓝白色闪电。要有锐利折角、不规则分叉和发光感，不要碰到人物。"
	studyBrief     = "请查阅画笔技法里的实拍假发参考，为这个头像补画银蓝色短发，有自然的体积、穿插和收尖的飞丝，保留脸和眼睛。"
	deliveryBrief  = "保留已有图层，自主设计造型、算法、配色和分层。只用画笔，不生图。用一次前台 paint_image 在上方新建图层交付。画前和画后用 read_image_doc(include_preview=true) 看实际合成，最后简短说明。"
)

func TestBrushOpenArtwork(t *testing.T) {
	live := *openArtworkDir != ""
	if !live && os.Getenv("BRUSH_BROWSER_REHEARSAL") != "1" {
		t.Skip("explicit local browser rehearsal only")
	}
	root := t.TempDir()
	if live {
		if os.Getenv("KRILL_AI_API_KEY") == "" {
			t.Fatal("missing approved route")
		}
		root = *openArtworkDir
		checkLive(t, os.Mkdir(root, 0700))
	}
	arms := []string{"direct", "switch"}
	if !live {
		// Scripted proof that prior soft strokes place no constraints on the
		// next style. This case is never part of an external request.
		arms = append(arms, "linework")
	}
	for _, name := range arms {
		t.Run(name, func(t *testing.T) {
			dir := filepath.Join(root, name)
			checkLive(t, os.Mkdir(dir, 0700))
			x, c := newSyntheticImage(t, dir)
			x.preview = x.savePNG(t, "original", x.pixels, img.Bounds{Width: 512, Height: 512})
			id := x.sizedMediaRevision(x.alice, "image", "image/png", 512, 512)
			checkLive(t, x.alice.Insert(t.Context(), "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, x.doc, 4, id))
			trace := openDisclosureTrace(t, dir)
			trace.started = time.Now()
			guard := newDisclosureTrial(t, x, false, live, 0, trace)
			x.service.EnableImagePages()
			study := &openStudy{x: x, c: c, dir: dir, before: id, guard: guard, live: live, faces: map[string]browserFace{}}
			if name != "direct" {
				study.version = syncBrush(t, x.fixture)
				study.draw(t, "hair", studyBrief, 9)
			} else {
				page, err := x.service.ListSkills(t.Context(), x.alice, "brush-painting", "", 20)
				checkLive(t, err)
				if len(page.Items) != 0 {
					t.Fatal("unexpected drawing skill in control")
				}
			}
			if name == "linework" {
				study.draw(t, "linework", "换一种画风。在人物左侧加一颗纯黑四角星，只画等宽硬边轮廓，中心留空。", 7)
				study.checkOutline(t)
				return
			}
			study.draw(t, "lightning", lightningBrief, 7)
		})
	}
}

type openStudy struct {
	x                    *syntheticImage
	c                    Conversation
	dir, before, version string
	live                 bool
	guard                *disclosureTrialTransport
	faces                map[string]browserFace
}

func (s *openStudy) draw(t *testing.T, subject, brief string, cap int32) {
	t.Helper()
	x, g := s.x, s.guard
	x.dir = filepath.Join(s.dir, subject)
	checkLive(t, os.Mkdir(x.dir, 0700))
	before := trialLayers(t, x)
	rev := imageRevision(t, x.fixture, x.doc)
	prev := g.editor
	e := &trialEditor{x: x, previous: prev, before: s.before, original: before[0], trace: g.trace, browser: true, after: x.sizedMediaRevision(x.alice, "image", "image/png", 512, 512)}
	e.crops = map[string][]byte{}
	if prev != nil {
		e.crops = prev.crops
	}
	x.service.SetImageReader(e)
	start := g.sent.Load()
	// Unused requests never carry over to a later commission.
	g.limit, g.editor = start+cap, e
	g.limited.Store(false)
	notes, err := os.ReadFile(brushPackages + "/brush-painting.v1/references/hair.md")
	checkLive(t, err)
	encoded, err := json.Marshal(string(bytes.TrimSpace(notes)))
	checkLive(t, err)
	g.observe = func(raw []byte, n int32) {
		// The visible payload must carry the resource, not just a heading
		// or a filename that might also occur in a user message.
		visible := bytes.Contains(raw, encoded[1:len(encoded)-1])
		g.trace.record(map[string]any{"event": "reference", "request": n, "subject": subject, "hair_reference_visible": visible})
		if n == start+1 && prev == nil && visible {
			t.Error("technique present before activation")
		}
		if !s.live && prev != nil && n == start+1 && !visible {
			t.Error("the crossover lost its history")
		}
	}
	defer func() { t.Logf("%s attempts=%d/%d cumulative=%d", subject, g.sent.Load()-start, cap, g.sent.Load()) }()
	if !s.live {
		g.base = &openRehearsal{doc: x.doc, version: s.version, rev: rev, subject: subject}
	}
	payload := imageHintPayload(s.c, x.doc)
	payload["model_key"] = liveImageModel
	payload["image_context"].(map[string]any)["revision"] = strconv.Itoa(rev)
	payload["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: brief + deliveryBrief}}}
	rec, err := x.service.CreateRun(t.Context(), x.alice, command(t, payload))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	defer g.trace.journal(x, run.ID)
	for i := int32(0); i <= cap; i++ {
		checkLive(t, x.work(x.alice, run.ID))
		run, err = x.service.ReadRun(t.Context(), x.alice, run.ID)
		checkLive(t, err)
		if run.State != RunWaitingClient {
			break
		}
		if x.count("creative_image_jobs", "run_id=$1 AND state='queued' AND kind IN ('edit_image_doc','inspect_image')", run.ID) == 1 {
			s.observe(t, e)
			continue
		}
		if imageRevision(t, x.fixture, x.doc) != rev || x.count("creative_image_jobs", "run_id=$1 AND state='queued' AND kind='paint_image'", run.ID) != 1 {
			t.Fatal("unexpected page job or extra write")
		}
		if !g.trace.originalSent || (prev != nil && !e.previousSent) {
			t.Fatal("current preview not delivered before drawing")
		}
		x.paintSample(t, s.faces)
		if imageRevision(t, x.fixture, x.doc) == rev {
			continue
		}
		publishArtwork(t, e, s.faces, x.dir)
	}
	after := trialLayers(t, x)
	hair := x.count("creative_agent_steps", "run_id=$1 AND kind='tool' AND tool_key=$2 AND state='succeeded' AND input->'Arguments'->>'path'='references/hair.md'", run.ID, readSkillTool)
	t.Logf("%s state=%s error=%s layers=%d reviewed=%t newHairReads=%d", subject, run.State, run.ErrorCode, len(after), e.sent, hair)
	if !s.live && subject == "lightning" && x.count("creative_agent_tool_tasks", `source_run_id=$1 AND tool_key='paint_image' AND result->'brush_hints' @> '[{"tool":"erase"}]'::jsonb`, run.ID) != 1 {
		t.Error("program erase missing from accepted brush receipt")
	}
	if subject == "hair" && hair == 0 {
		t.Error("study did not load the requested resource")
	}
	if len(after) <= len(before) || !reflect.DeepEqual(before, after[:len(before)]) || !e.sent || imageRevision(t, x.fixture, x.doc) != rev+1 {
		t.Fatal("expected one reviewed addition preserving earlier layers")
	}
	if prev != nil && bytes.Equal(prev.rendered, e.rendered) {
		t.Fatal("effect did not change any pixels")
	}
	if run.State != RunSucceeded {
		// A completed painting with a missing final sentence remains useful
		// for the following commission. Only a known local stop may proceed.
		if run.State != RunReconciling || !g.limited.Load() {
			t.Fatal("missing completion", run.State)
		}
		_, err = x.service.CancelRun(t.Context(), x.alice, command(t, map[string]any{"run_id": run.ID}))
		checkLive(t, err)
		t.Error("local request cap after delivery, no final answer")
	}
}

func (s *openStudy) checkOutline(t *testing.T) {
	t.Helper()
	layers := trialLayers(t, s.x)
	face := s.faces[layers[len(layers)-1].Root]
	var solid int
	for j := 0; j < len(face.Data); j += 4 {
		if face.Data[j+3] > 0 && (face.Data[j] != 0 || face.Data[j+1] != 0 || face.Data[j+2] != 0) {
			t.Fatal("linework inherited color")
		}
		if face.Data[j+3] == 255 {
			solid++
		}
	}
	b := face.Bounds
	i := 4 * ((128-b.Y)*b.Width + 62 - b.X)
	if solid < 200 || b.X+b.Width > 116 || i < 0 || i+3 >= len(face.Data) || face.Data[i+3] != 0 {
		t.Fatal("expected a hollow hard outline", b, solid)
	}
}

// Sample and zoom at the frozen revision using the real compositor.
func (s *openStudy) observe(t *testing.T, e *trialEditor) {
	t.Helper()
	x := s.x
	job := imageClaim(t, x.fixture, x.doc, "palette")
	if job == nil || (job.Kind != editImageDocTool && job.Kind != inspectImageTool) || int(job.Revision) != imageRevision(t, x.fixture, x.doc) {
		t.Fatal("unexpected editor job")
	}
	data, err := json.Marshal(map[string]any{"readJob": map[string]any{"kind": job.Kind, "input": job.Input, "id": job.ID, "canvas_id": job.CanvasID, "document_id": job.DocumentID}, "rgba": x.pixels, "layers": trialLayers(t, x), "faces": s.faces})
	checkLive(t, err)
	stem := filepath.Join(t.TempDir(), "samples")
	checkLive(t, os.WriteFile(stem+".tiles.json", data, 0600))
	raw, err := renderTrialTiles(t.Context(), stem)
	checkLive(t, err)
	if job.Kind == inspectImageTool {
		var reply struct {
			Data        []byte
			Measurement json.RawMessage
		}
		checkLive(t, json.Unmarshal(raw, &reply))
		cfg, err := png.DecodeConfig(bytes.NewReader(reply.Data))
		checkLive(t, err)
		id, upload := stagePageMedia(t, x.fixture, x.doc, x.node, job, cfg.Width, cfg.Height, "image/png")
		e.crops[id] = reply.Data
		result := map[string]any{"upload_id": upload}
		if reply.Measurement != nil {
			result["measurement"] = reply.Measurement
		}
		raw, err = json.Marshal(result)
		checkLive(t, err)
		t.Logf("composite detail %dx%d", cfg.Width, cfg.Height)
	} else {
		t.Logf("preview colors %s", raw)
	}
	answer, err := x.service.CompleteImagePage(t.Context(), x.alice, x.uploads, job.ID, pageAnswer(job, "palette", string(raw)))
	checkLive(t, err)
	if answer.State != taskSucceeded || int(job.Revision) != imageRevision(t, x.fixture, x.doc) {
		t.Fatal("observation failed or changed the document", answer.State)
	}
}

// This transport is only substituted for the offline arm. The provider sees
// neither sample program nor any prescribed paths when live.
type openRehearsal struct {
	doc, version, subject string
	rev, step             int
}

func (r *openRehearsal) RoundTrip(req *http.Request) (*http.Response, error) {
	r.step++
	var out []any
	add := func(name string, args any) {
		raw, _ := json.Marshal(args)
		out = append(out, map[string]any{"type": "function_call", "name": name, "arguments": string(raw), "call_id": fmt.Sprintf("paint_%d_%d_%d", r.rev, r.step, len(out))})
	}
	n := r.step
	if r.subject == "hair" {
		if n == 1 {
			add(loadSkillTool, map[string]string{"skill_version_id": r.version})
		}
		if n == 2 {
			add(readSkillTool, map[string]string{"skill_version_id": r.version, "path": "references/hair.md"})
			return rehearsalResponse(req, r.rev*10+r.step, out)
		}
		if n == 3 {
			add(editImageDocTool, map[string]any{"document_id": r.doc, "based_on_revision": strconv.Itoa(r.rev), "operations": []any{
				map[string]any{"op": "sample", "x": 0, "y": 0}, map[string]any{"op": "sample", "x": 256, "y": 150}, map[string]any{"op": "sample", "x": 256, "y": 300}}})
			return rehearsalResponse(req, r.rev*10+r.step, out)
		}
		if n == 4 {
			body, err := req.GetBody()
			if err != nil {
				return nil, err
			}
			b, err := io.ReadAll(body)
			_ = body.Close()
			if err != nil || !bytes.Contains(b, []byte("sample_colors")) || !bytes.Contains(b, []byte("#244b9b")) || !bytes.Contains(b, []byte("#402824")) || !bytes.Contains(b, []byte("#dfad8d")) {
				return nil, errors.New("missing sample colors")
			}
			add(inspectImageTool, map[string]any{"document_id": r.doc, "based_on_revision": strconv.Itoa(r.rev), "rect": map[string]int{"x": 115, "y": 180, "width": 282, "height": 255}, "zoom": 2})
			return rehearsalResponse(req, r.rev*10+r.step, out)
		}
		if n > 4 {
			n -= 3
		}
	}
	switch n {
	case 1, 3:
		add(readImageDocTool, map[string]any{"document_id": r.doc, "include_preview": true})
	case 2:
		code := `export default ()=>[{op:'stroke',brush:'hard',color:0xeeffff,width_px:2,opacity:1,points:[[470,40],[401,121],[441,105],[402,358]]},{op:'erase',brush:'hard',width_px:3,opacity:.6,points:[[439,106],[442,103]]}]`
		if r.subject == "hair" {
			code = `export default ({path})=>[{op:'stroke',brush:'soft',color:0x7aaacc,width_px:42,opacity:1,points:path.cubic([[132,180],[156,85],[302,60],[355,168]])}]`
		}
		if r.subject == "linework" {
			code = `export default ()=>[{op:'stroke',brush:'hard',color:0,width_px:3,opacity:1,points:[[62,72],[72,118],[106,128],[72,138],[62,184],[52,138],[18,128],[52,118],[62,72]]}]`
		}
		add(paintImageTool, map[string]any{"document_id": r.doc, "based_on_revision": strconv.Itoa(r.rev), "parameters": []any{}, "seed": 77, "code": code})
	default:
		out = append(out, json.RawMessage(`{"type":"message","role":"assistant","content":[{"type":"output_text","text":"本地试验结束。"}]}`))
	}
	return rehearsalResponse(req, r.rev*10+r.step, out)
}
