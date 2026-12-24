package creativeagent

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs/versionedfstest"
)

type syntheticImage struct {
	*fixture
	doc, node, dir        string
	mem                   *versionedfstest.Memory
	uploads               img.TileUploads
	pixels, mask, preview []byte
	wires                 map[string][]byte
}

func (f *syntheticImage) AgentImage(_ context.Context, _ store.AccountScope, id string, _ int64) (*llmgateway.ImageInput, error) {
	return &llmgateway.ImageInput{RevisionID: id, Digest: fmt.Sprintf("sha256-%x", sha256.Sum256(f.preview)), MIME: "image/png", ByteSize: int64(len(f.preview)), Open: func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(f.preview)), nil }}, nil
}
func checkLive(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func newBrushFixture(t *testing.T, dir string) (*syntheticImage, Conversation) {
	f, c, doc, node := setupImageHint(t, true)
	mem := versionedfstest.NewMemory("local")
	cfg := creativemedia.DefaultConfig()
	media, err := creativemedia.NewService(cfg, mem, creativemedia.NewVerifier(cfg), bytes.Repeat([]byte{1}, 32), "/media")
	checkLive(t, err)
	x := &syntheticImage{fixture: f, doc: doc, node: node, dir: dir, mem: mem, uploads: img.TileUploads{Media: media}, pixels: make([]byte, 512*512*4), mask: make([]byte, 512*512)}
	return x, c
}

func newSyntheticImage(t *testing.T, dir string) (*syntheticImage, Conversation) {
	x, c := newBrushFixture(t, dir)
	f, doc := x.fixture, x.doc
	for y := range 512 {
		for u := range 512 {
			i := y*512 + u
			d := math.Hypot(float64(u-256), float64(y-260)*.8)
			rgb := []byte{byte(36 + u/6), byte(75 + y/5), 155, 255}
			if d < 136 {
				rgb = []byte{64, 40, 36, 255}
			}
			if d < 108 && y > 195 {
				rgb = []byte{223, 173, 141, 255}
			}
			if y > 245 && y < 257 && (u > 194 && u < 224 || u > 288 && u < 318) {
				rgb = []byte{44, 35, 35, 255}
			}
			copy(x.pixels[i*4:], rgb)
			x.mask[i] = byte(min(255, max(0, (d-136)*255/30)))
		}
	}
	x.writePixels(t, x.pixels)
	f.writeScene(creativedocument.Photographer, doc, []string{"canvas", "layers", "layer:" + imageHintLayer}, map[string]any{"op": "resize_canvas", "canvas": img.Canvas{Width: 512, Height: 512, PPI: 72, ColorSpace: "srgb8"}})
	return x, c
}

func (x *syntheticImage) writePixels(t *testing.T, data []byte) {
	box := img.Bounds{Width: 512, Height: 512}
	root := x.root(t, "rgba8", box, data)
	x.writeScene(creativedocument.Photographer, x.doc, []string{"layer:" + imageHintLayer + ":pixels"}, map[string]any{"op": "set_layer_pixels", "id": imageHintLayer, "manifest_root_id": root, "pixel_bounds": box})
	x.pixels = data
}

func (x *syntheticImage) savePNG(t *testing.T, name string, data []byte, box img.Bounds) []byte {
	var buf bytes.Buffer
	img := &image.NRGBA{Pix: data, Stride: box.Width * 4, Rect: image.Rect(0, 0, box.Width, box.Height)}
	checkLive(t, png.Encode(&buf, img))
	checkLive(t, os.WriteFile(filepath.Join(x.dir, name+".png"), buf.Bytes(), 0600))
	return buf.Bytes()
}

func (x *syntheticImage) root(t *testing.T, format string, box img.Bounds, raw []byte) string {
	t.Helper()
	tileID := x.uploadBrushTile(t, format, box, raw)
	root, err := img.CreateManifest(t.Context(), x.alice, img.ManifestInput{DocumentID: x.doc, Edge: 512, Format: format, Bounds: box, Put: []img.Slot{{TileID: tileID}}})
	checkLive(t, err)
	return root
}

func (x *syntheticImage) uploadBrushTile(t *testing.T, format string, box img.Bounds, raw []byte) string {
	t.Helper()
	d := img.TileUploadInput{TileDescriptor: img.TileDescriptor{Format: format, Width: box.Width, Height: box.Height, Hash: fmt.Sprintf("%x", sha256.Sum256(raw))}}
	var compressed bytes.Buffer
	z := zlib.NewWriter(&compressed)
	_, err := z.Write(raw)
	checkLive(t, err)
	checkLive(t, z.Close())
	h := make([]byte, 24)
	copy(h, "LTI1")
	h[4], h[5], h[6] = 1, 1, 1
	if format == "r8" {
		h[5] = 2
	}
	binary.LittleEndian.PutUint16(h[8:], uint16(box.Width))
	binary.LittleEndian.PutUint16(h[10:], uint16(box.Height))
	binary.LittleEndian.PutUint32(h[12:], uint32(len(raw)))
	binary.LittleEndian.PutUint32(h[16:], uint32(compressed.Len()))
	binary.LittleEndian.PutUint32(h[20:], crc32.ChecksumIEEE(h[:20]))
	wire := append(h, compressed.Bytes()...)
	d.Size = len(wire)
	ctx := t.Context()
	rec, err := x.uploads.Create(ctx, x.alice, command(t, map[string]any{"document_id": x.doc, "items": []img.TileUploadInput{d}}))
	checkLive(t, err)
	var reply struct{ Items []img.TileResult }
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &reply))
	item := reply.Items[0]
	if item.TileID == "" {
		var key, session string
		checkLive(t, x.db.QueryRow("SELECT staging_key,multipart_id FROM creative_image_tile_uploads WHERE id=$1", item.UploadID).Scan(&key, &session))
		_, err = x.mem.WritePart(ctx, key, session, 1, bytes.NewReader(wire), 2<<20)
		checkLive(t, err)
		rec, err = x.uploads.Complete(ctx, x.alice, command(t, img.CompleteRequest{IDs: []string{item.UploadID}}))
		checkLive(t, err)
		checkLive(t, json.Unmarshal(rec.Outcome.Response, &reply))
	}
	if x.wires != nil {
		x.wires[reply.Items[0].TileID] = wire
	}
	return reply.Items[0].TileID
}

func (x *syntheticImage) saveMask(t *testing.T, name string, pixels []byte, box img.Bounds) {
	var buf bytes.Buffer
	checkLive(t, png.Encode(&buf, &image.Gray{Pix: pixels, Stride: box.Width, Rect: image.Rect(0, 0, box.Width, box.Height)}))
	checkLive(t, os.WriteFile(filepath.Join(x.dir, name+".png"), buf.Bytes(), 0600))
}

func (x *syntheticImage) region(t *testing.T, session, revision string) string {
	x.saveMask(t, "selection", x.mask, img.Bounds{Width: 512, Height: 512})
	root := x.root(t, "r8", img.Bounds{Width: 512, Height: 512}, x.mask)
	rec, err := img.CreateEditInput(t.Context(), x.alice, command(t, map[string]any{"kind": "selection", "canvas_id": x.canvasID, "document_node_id": x.node, "document_id": x.doc, "revision": revision, "session_id": session, "layer_id": imageHintLayer, "face": "image", "width": 512, "height": 512, "usage": "limited", "upload_id": root}))
	checkLive(t, err)
	var out struct {
		ID string `json:"input_id"`
	}
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &out))
	return out.ID
}

type browserFace struct {
	Format string
	Bounds img.Bounds
	Data   []byte
}

func (x *syntheticImage) paint(t *testing.T) {
	x.paintSample(t, nil)
}

func (x *syntheticImage) paintSample(t *testing.T, faces map[string]browserFace) {
	job := claimPainting(t, x.fixture, x.doc, "qa")
	if job.ToolStepID == "" || x.count("creative_agent_tool_tasks", "tool_step_id=$1 AND source_id=$2", job.ToolStepID, job.ID) != 1 {
		t.Fatal("paint progress must point at its own task")
	}
	if faces != nil {
		var probe struct {
			Code     string   `json:"code"`
			Features []string `json:"brush_features"`
		}
		checkLive(t, json.Unmarshal(job.Input, &probe))
		// Presence in a program is a hint, not a stroke count or a quality score.
		var words []string
		for _, word := range []string{"path.cubic", "path.chain", "path.at", "path.section", "dynamics", "width_px", "hardness", "aspect", "angle_deg", "colors", "smooth", "erase", "soften"} {
			if strings.Contains(probe.Code, word) {
				words = append(words, word)
			}
		}
		t.Logf("program features=%v bytes=%d mentions=%v", probe.Features, len(probe.Code), words)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "scripts/creative-image-live-paint.mjs")
	cmd.Dir = "../../../frontend"
	cmd.Stdin = bytes.NewReader(job.Input)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "TMPDIR=" + os.TempDir()}
	cmd.Stderr = os.Stderr
	out, err := cmd.Output()
	if err != nil {
		completion := pageAnswer(job, "qa", "")
		completion.Result = nil
		completion.Error = &img.PageFailure{Code: "render_failed", Message: "绘画未通过本地渲染校验"}
		_, e := x.service.CompleteImagePage(t.Context(), x.alice, x.uploads, job.ID, completion)
		checkLive(t, e)
		t.Log("sandbox rejected the generated drawing")
		return
	}
	var result struct {
		Failure *img.PageFailure       `json:"failure,omitempty"`
		Layers  []map[string]any       `json:"layers"`
		Hints   []img.BrushHint        `json:"brush_hints,omitempty"`
		Partial bool                   `json:"brush_partial,omitempty"`
		Faces   map[string]browserFace `json:"faces,omitempty"`
	}
	checkLive(t, json.Unmarshal(out, &result))
	if result.Failure != nil {
		completion := pageAnswer(job, "qa", "")
		completion.Result = nil
		completion.Error = result.Failure
		_, err = x.service.CompleteImagePage(t.Context(), x.alice, x.uploads, job.ID, completion)
		checkLive(t, err)
		t.Log("drawing diagnostic", result.Failure.Code, result.Failure.Field)
		return
	}
	if faces == nil && len(result.Layers) < 2 {
		t.Fatal("missing editable layers")
	}
	// A brush mask can have a different origin from the image. Preserve
	// both grids with the evidence so later compositing uses document coordinates.
	geometry := map[string]any{}
	masks := 0
	for i, l := range result.Layers {
		stage := func(v map[string]any) {
			if v["manifest_root_id"] == "" {
				return
			}
			face := result.Faces[v["manifest_root_id"].(string)]
			v["manifest_root_id"] = x.root(t, face.Format, face.Bounds, face.Data)
			if faces != nil {
				faces[v["manifest_root_id"].(string)] = face
			}
			kind := "layer"
			if face.Format == "r8" {
				kind = "mask"
			}
			geometry[fmt.Sprintf("%s-%d", kind, i)] = map[string]any{"bounds": face.Bounds, "sha256": fmt.Sprintf("%x", sha256.Sum256(face.Data))}
			if face.Format == "rgba8" {
				x.savePNG(t, fmt.Sprintf("layer-%d", i), face.Data, face.Bounds)
			} else {
				x.saveMask(t, fmt.Sprintf("mask-%d", i), face.Data, face.Bounds)
			}
		}
		stage(l)
		if m, ok := l["mask"].(map[string]any); ok {
			stage(m)
			masks++
		}
	}
	if faces == nil && masks == 0 {
		t.Fatal("missing mask")
	}
	metadata, err := json.MarshalIndent(geometry, "", "  ")
	checkLive(t, err)
	checkLive(t, os.WriteFile(filepath.Join(x.dir, "faces.json"), metadata, 0600))
	data, err := json.Marshal(map[string]any{"layers": result.Layers})
	checkLive(t, err)
	answer := pageAnswer(job, "qa", string(data))
	answer.BrushHints, answer.BrushPartial = result.Hints, result.Partial
	rec, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, job.ID, answer)
	checkLive(t, err)
	if rec.State != "succeeded" {
		t.Fatal(rec.State, string(rec.Result))
	}
}

// The browser is opt-in even for the offline rehearsal.
func TestSyntheticImagePage(t *testing.T) {
	if os.Getenv("I5_IMAGE_REHEARSAL") != "1" {
		t.Skip("local Chrome fixture")
	}
	x, c := newSyntheticImage(t, t.TempDir())
	x.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
	code := `export default ({params})=>({layers:[{key:'glow',name:'光',blend:'screen',opacity:0.5,ops:[{op:'fill',color:1,opacity:params.gain}],mask:{default:255,ops:[{op:'linear',from:[0,0],to:[512,0],colors:[0,16777215],opacity:1}]}},{key:'sky',name:'天空',blend:'normal',opacity:1,ops:[{op:'fill',color:33,opacity:1}]}]})`
	paint := sceneCall("paint", paintImageTool, map[string]any{"document_id": x.doc, "based_on_revision": "4", "code": code, "parameters": []any{map[string]any{"name": "gain", "value": 0.5, "min": 0, "max": 1, "step": 0.1}}, "seed": 42})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(paint)}}
	run := imageRun(t, x.fixture, c, x.doc, s)
	if run.State != RunWaitingClient {
		t.Fatal(run.State, lastTool(s.request(len(s.seen))))
	}
	x.paint(t)
	if imageRevision(t, x.fixture, x.doc) != 5 {
		t.Fatal("synthetic paint did not adopt its layers")
	}
	if x.resume(run.ID).State != RunSucceeded {
		t.Fatal("did not resume")
	}
}

// Isolated script, Chrome and PostgreSQL. The over-budget program must
// return usable feedback without writing a partial layer. Its replacement
// exceeds the old path ceiling and is reversible as a single edit.
func TestStudioLargeCorrectionAndUndo(t *testing.T) {
	if os.Getenv("BRUSH_BROWSER_REHEARSAL") != "1" {
		t.Skip("local Chrome fixture")
	}
	x, c := newSyntheticImage(t, t.TempDir())
	x.service.EnableImagePages()
	ctx := t.Context()
	before := x.brushImageAt(t, 4)
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
	draw := func(id string, n int) llmgateway.ToolCall {
		points := "[[16,5+(i%450)],[496,5+(i%450)]]"
		if id == "dense" || id == "broken" {
			// The old full-window estimate exceeded 2^31 for these 600
			// diagonals even though their actual paths fit all drawing limits.
			points = "Array.from({length:31},(_,j)=>[16+16*j,5+(i%90)+13*j])"
		}
		if id == "broken" {
			points = "k && i===299 ? [[0/0,4],[12,4]] : " + points
		}
		code := fmt.Sprintf(`export default ()=>({layers:[0,1].map(k=>({
			key:"ink"+k,name:"ink"+k,blend:"normal",opacity:1,
			ops:Array.from({length:%d},(_,i)=>({op:"stroke",brush:"hard",width_px:1,opacity:.75,color: k?0xee8822:0x33ccff,
				points:%s,dynamics:{end_px:75}})),
			...(k?{}:{mask:{default:255,ops:[{op:"linear",from:[0,0],to:[512,0],colors:[0,16777215],opacity:1}]}})
		}))})`, n, points)
		return sceneCall(id, paintImageTool, map[string]any{"document_id": x.doc, "based_on_revision": "4", "seed": 41, "parameters": []any{}, "code": code})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(draw("overflow", 1200)), imageTurn(draw("broken", 300)), imageTurn(draw("dense", 300))}}
	run := imageRun(t, x.fixture, c, x.doc, s)
	if run.State != RunWaitingClient {
		t.Fatal(run.State)
	}
	x.paint(t)
	if imageRevision(t, x.fixture, x.doc) != 4 || x.count("creative_image_actions", "run_id=$1", run.ID) != 0 || x.resume(run.ID).State != RunWaitingClient {
		t.Fatal("partial write or failed to resume")
	}
	data := lastTool(s.request(3))
	usage, ok := data["usage"].(map[string]any)
	if !ok || data["code"] != "paint_length" || data["field"] != "layers[1].ops[984]" || usage["over"] != float64(224) {
		t.Fatal(data)
	}
	x.paint(t)
	if imageRevision(t, x.fixture, x.doc) != 4 || x.count("creative_image_actions", "run_id=$1", run.ID) != 0 || x.resume(run.ID).State != RunWaitingClient {
		t.Fatal("invalid endpoint changed the document or ended the run")
	}
	data = lastTool(s.request(4))
	hint, _ := data["hint"].(string)
	if data["code"] != "paint_nonfinite" || data["field"] != "layers[1].ops[299].points[0]" || !strings.Contains(hint, "除零") || data["usage"] != nil {
		t.Fatal(data)
	}
	x.paint(t)
	if imageRevision(t, x.fixture, x.doc) != 5 || x.count("creative_image_actions", "run_id=$1", run.ID) != 1 || x.resume(run.ID).State != RunSucceeded {
		t.Fatal("expected a single atomic publication")
	}
	plan, err := img.RunChanges(ctx, x.alice, x.doc, run.ID, "", "", "")
	checkLive(t, err)
	if plan.Pending != 0 || len(plan.Entries) != 1 {
		t.Fatal("unexpected history", plan)
	}
	_, err = img.DecideRun(ctx, x.alice, command(t, map[string]any{"document_id": x.doc, "run_id": run.ID, "action": "revert", "scope": "entries", "at_revision": plan.Current, "event_seq": plan.Seq, "plan_id": plan.PlanID, "keys": []string{plan.Entries[0].Key}}))
	checkLive(t, err)
	if !bytes.Equal(before, x.brushImageAt(t, 6)) {
		t.Fatal("revert changed original document")
	}
}

// Check the actual provider schema, frozen job and pixels together. The
// browser rehearsal uses no model or external storage.
func TestFineBrushDefaultPixels(t *testing.T) { checkBrushPixels(t, false) }

// Freeze the studio registry only in this rehearsal until trials are ready.
func TestStudioBrushPixels(t *testing.T) { checkBrushPixels(t, true) }

func checkBrushPixels(t *testing.T, studio bool) {
	t.Helper()
	if os.Getenv("BRUSH_BROWSER_REHEARSAL") != "1" {
		t.Skip("local WebGPU rehearsal")
	}
	var first string
	for _, kind := range []string{editImageDocTool, paintImageTool} {
		x, c := newBrushFixture(t, t.TempDir())
		x.service.EnableImagePages()
		if !studio {
			t.Cleanup(testImageRegistry(x.service, img.FineBrush))
		}
		read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
		settings := map[string]any{"size": 40, "hardness": 100, "opacity": 100, "flow": 100, "pressureSize": true, "pressureOpacity": false}
		if studio {
			settings["aspect"] = 0.25
			settings["follow"] = true
		}
		draw := imageCall("draw", x.doc, "2", map[string]any{
			"op": "brush", "id": imageHintLayer, "color": "#FFFFFF",
			"settings": settings,
			"samples":  []map[string]any{{"x": 32.5, "y": 128.5, "pressure": 1}, {"x": 480.5, "y": 128.5, "pressure": 0}},
		})
		field := "min_width_px"
		if studio {
			field = "aspect"
		}
		if kind == paintImageTool {
			field = "width_px"
			code := `export default ()=>[{op:'stroke',brush:'hard',width_px:40,color:16777215,opacity:1,points:[[32.5,128.5,1],[480.5,128.5,0]],dynamics:{pressure_size:true}}]`
			if studio {
				field = "path.section"
				code = `export default ({path})=>[{op:'stroke',brush:'hard',width_px:40,aspect:.25,follow:true,color:16777215,opacity:1,points:path.section([[32.5,128.5],[480.5,128.5]],0,1,1),dynamics:{width:[[0,40],[1,0]]}}]`
			}
			draw = sceneCall("draw", kind, map[string]any{"document_id": x.doc, "based_on_revision": "2", "layer_id": imageHintLayer,
				"parameters": []any{}, "seed": 1, "code": code})
		}
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(draw)}}
		run := imageRun(t, x.fixture, c, x.doc, s)
		if run.State != RunWaitingClient {
			t.Fatal(kind, run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
		}
		var found bool
		for _, def := range s.request(2).Chat.Tools {
			if def.Name == kind && bytes.Contains(def.InputSchema, []byte(field)) {
				found = true
			}
		}
		if !found {
			t.Fatal("missing brush description", kind, field)
		}
		claim := img.PageClaim{Scope: "account", SessionID: "brush", DocumentID: x.doc, Kinds: []string{kind}, Render: "composite-v1", BrushFeatures: []string{"fine-v1"}}
		if studio {
			old, err := img.ClaimPage(t.Context(), x.alice, claim)
			if err != nil || old != nil {
				t.Fatal("old page claimed a studio job", err)
			}
			claim.BrushFeatures = append(claim.BrushFeatures, "studio-v1")
			if kind == paintImageTool {
				if old, err := img.ClaimPage(t.Context(), x.alice, claim); err != nil || old != nil {
					t.Fatal("studio-v1 page claimed contour program", err)
				}
				claim.BrushFeatures = append(claim.BrushFeatures, "contour-v1")
			}
		}
		job, err := img.ClaimPage(t.Context(), x.alice, claim)
		checkLive(t, err)
		if job == nil || studio != bytes.Contains(job.Input, []byte("studio-v1")) || !bytes.Contains(job.Input, []byte("fine-v1")) {
			t.Fatal("missing fine job", kind)
		}
		if (kind == paintImageTool) != (job.ToolStepID != "") {
			t.Fatal("unexpected step projection", kind, job.ToolStepID)
		}
		request, err := json.Marshal(map[string]any{"kind": kind, "input": job.Input, "revision": job.Revision, "image": x.brushImageAt(t, int64(job.Revision))})
		checkLive(t, err)
		var result brushBrowserResult
		brushNode(t, "--adopt", request, &result)
		t.Log(kind, result.Widths, result.Hash)
		if result.Hash == "" || first != "" && first != result.Hash {
			t.Fatal("pressure ramp mismatch")
		}
		first = result.Hash
		if studio {
			checkStudioAdoption(t, x, claim, job, result, run.ID)
		}
	}
}

// Opt in to a local browser only. The scripted provider, test database and
// in-memory media store never receive a real account or any model credentials.
func TestFineBrushBrowserAdoption(t *testing.T) {
	if os.Getenv("BRUSH_BROWSER_REHEARSAL") != "1" {
		t.Skip("local WebGPU rehearsal")
	}
	x, c := newBrushFixture(t, t.TempDir())
	x.service.EnableImagePages()
	key := "layer:" + imageHintLayer
	x.writeScene(creativedocument.Photographer, x.doc, []string{"canvas", "layers", key}, map[string]any{
		"op": "resize_canvas", "canvas": img.Canvas{Width: 8192, Height: 8192, PPI: 300, ColorSpace: "srgb8"}})
	x.writeScene(creativedocument.Photographer, x.doc, []string{"canvas", "layers", key}, map[string]any{
		"op": "set_layer_mask", "id": imageHintLayer, "mask": map[string]any{"enabled": true, "default_fill": "white", "density": 1, "feather": 0}})
	var ops []map[string]any
	brushNode(t, "--ops", nil, &ops)
	for _, op := range ops {
		op["id"] = imageHintLayer
	}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
	edit := imageCall("draw", x.doc, "4", ops...)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(edit)}}
	start := time.Now()
	run := imageRun(t, x.fixture, c, x.doc, s)
	if run.State != RunWaitingClient {
		t.Fatalf("not queued: %s %s %v", run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
	}
	queued := time.Now()
	claim := img.PageClaim{Scope: "account", SessionID: "brush", Kinds: []string{editImageDocTool}, Render: "composite-v1", BrushFeatures: []string{"fine-v1"}}
	job, err := img.ClaimPage(t.Context(), x.alice, claim)
	checkLive(t, err)
	if job == nil {
		t.Fatal("missing image task")
	}
	claimed := time.Now()
	var response brushBrowserResult
	request, err := json.Marshal(map[string]any{
		"input": job.Input, "revision": job.Revision, "image": x.brushImageAt(t, int64(job.Revision)),
	})
	checkLive(t, err)
	brushNode(t, "--adopt", request, &response)
	rendered := time.Now()
	x.wires = map[string][]byte{}
	answer := response.upload(t, x, job)
	posted := time.Now()
	for range 2 {
		receipt, err := x.service.CompleteImagePage(t.Context(), x.alice, x.uploads, job.ID, answer)
		checkLive(t, err)
		if receipt.State != taskSucceeded {
			t.Fatal(receipt.State, string(receipt.Result))
		}
	}
	if imageRevision(t, x.fixture, x.doc) != 5 || x.count("creative_image_actions", "run_id=$1", run.ID) != 1 {
		t.Fatal("image and mask were not adopted exactly once")
	}
	adopted := time.Now()
	var saved img.DocumentState
	checkLive(t, json.Unmarshal(x.brushImageAt(t, 5), &saved))
	if len(saved.Layers) != 1 || saved.Layers[0].Mask == nil ||
		saved.Layers[0].Root != response.Reply.Operations[0]["manifest_root_id"] ||
		saved.Layers[0].Mask.Root != response.Reply.Operations[1]["manifest_root_id"] {
		t.Fatal("saved revision lost a painted face")
	}
	x.checkBrushReopen(t, saved)
	t.Logf("ops=%d queue=%v claim=%v browser=%v publish=%v adopt+retry=%v total=%v metrics=%s",
		len(ops), queued.Sub(start), claimed.Sub(queued), rendered.Sub(claimed), posted.Sub(rendered), adopted.Sub(posted), adopted.Sub(start), response.Report)
}

// Open the saved revision and actual manifest grid in a fresh browser.
// Serve the validated media bytes in memory, without a network media service.
func (x *syntheticImage) checkBrushReopen(t *testing.T, saved img.DocumentState) {
	t.Helper()
	layer := saved.Layers[0]
	roots, err := img.ReadManifests(t.Context(), x.alice, []string{layer.Root, layer.Mask.Root})
	checkLive(t, err)
	request, err := json.Marshal(map[string]any{"image": saved, "manifests": roots, "wires": x.wires})
	checkLive(t, err)
	var report json.RawMessage
	brushNode(t, "--display", request, &report)
	t.Logf("saved view=%s", report)
}

func (x *syntheticImage) brushImageAt(t *testing.T, revision int64) json.RawMessage {
	t.Helper()
	var image json.RawMessage
	checkLive(t, x.alice.WithReadSnapshot(t.Context(), func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(t.Context(), tx, x.doc, img.TypeKey, revision)
		if err != nil {
			return err
		}
		image = cur.Content.Payload.LayeredImage
		return nil
	}))
	return image
}

func brushNode(t *testing.T, mode string, input json.RawMessage, dest any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "scripts/creative-image-brush-workload.e2e.mjs", mode)
	cmd.Dir = "../../../frontend"
	cmd.Stdin = bytes.NewReader(input)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + os.Getenv("HOME"), "TMPDIR=" + os.TempDir()}
	cmd.Stderr = os.Stderr
	b, err := cmd.Output()
	checkLive(t, err)
	checkLive(t, json.Unmarshal(b, dest))
}

type brushBrowserResult struct {
	Widths []float64
	Hash   string
	Report json.RawMessage
	Reply  struct {
		Operations, Layers []map[string]any
		Hints              []img.BrushHint `json:"brush_hints"`
		Partial            bool            `json:"brush_partial"`
	}
	Manifests []img.ManifestInput
	Blocks    map[string]struct {
		Width, Height int
		Data          []byte
	}
}

func (r brushBrowserResult) upload(t *testing.T, x *syntheticImage, job *img.ClaimedPage) img.PageCompletion {
	t.Helper()
	if len(r.Reply.Operations) != 2 || len(r.Manifests) != 2 {
		t.Fatal("expected image and mask")
	}
	return r.publish(t, x, job, "operations", r.Reply.Operations, 2)
}

func (r brushBrowserResult) publish(t *testing.T, x *syntheticImage, job *img.ClaimedPage, key string, targets []map[string]any, minTiles int) img.PageCompletion {
	t.Helper()
	if len(targets) == 0 || len(targets) != len(r.Manifests) {
		t.Fatal("missing browser output")
	}
	for i, m := range r.Manifests {
		op := targets[i]
		if op["manifest_root_id"] != fmt.Sprintf("m%d", i+1) || len(m.Put) < minTiles || m.Edge != 512 {
			t.Fatal("bad staged face", i)
		}
		m.DocumentID = x.doc
		for j, slot := range m.Put {
			b, ok := r.Blocks[slot.TileID]
			if !ok || fmt.Sprintf("%x", sha256.Sum256(b.Data)) != slot.TileID {
				t.Fatal("wrong browser tile", i, j)
			}
			m.Put[j].TileID = x.uploadBrushTile(t, m.Format, img.Bounds{Width: b.Width, Height: b.Height}, b.Data)
		}
		id, err := img.CreateManifest(t.Context(), x.alice, m)
		checkLive(t, err)
		op["manifest_root_id"] = id
	}
	reply, err := json.Marshal(map[string]any{key: targets})
	checkLive(t, err)
	answer := pageAnswer(job, "brush", string(reply))
	answer.BrushHints, answer.BrushPartial = r.Reply.Hints, r.Reply.Partial
	return answer
}

func checkStudioAdoption(t *testing.T, x *syntheticImage, claim img.PageClaim, first *img.ClaimedPage, result brushBrowserResult, run string) {
	t.Helper()
	ctx := t.Context()
	_, err := x.db.Exec("UPDATE creative_image_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", first.ID)
	checkLive(t, err)
	claim.BrushFeatures = []string{"fine-v1"}
	if job, err := img.ClaimPage(ctx, x.alice, claim); err != nil || job != nil {
		t.Fatal("old page reclaimed studio job", err)
	}
	claim.BrushFeatures = []string{"studio-v1", "fine-v1", "contour-v1"}
	next, err := img.ClaimPage(ctx, x.alice, claim)
	checkLive(t, err)
	if next == nil || next.ID != first.ID || next.Generation != first.Generation+1 || !bytes.Equal(next.Input, first.Input) {
		t.Fatal("reclaim changed inputs or lost generation")
	}
	old := pageAnswer(first, "brush", "{}")
	if _, err = x.service.CompleteImagePage(ctx, x.alice, x.uploads, first.ID, old); !errors.Is(err, img.ErrPageLease) {
		t.Fatal("stale page", err)
	}
	key, targets := "operations", result.Reply.Operations
	if next.Kind == paintImageTool {
		key, targets = "layers", result.Reply.Layers
	}
	x.wires = map[string][]byte{}
	answer := result.publish(t, x, next, key, targets, 1)
	if len(answer.BrushHints) != 1 || !bytes.Contains(answer.BrushHints[0].Settings, []byte(`"size":40`)) {
		t.Fatal("missing rendered brush", answer.BrushHints)
	}
	for range 2 {
		receipt, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, next.ID, answer)
		checkLive(t, err)
		if receipt.State != taskSucceeded {
			t.Fatal(receipt.State, string(receipt.Result))
		}
	}
	var taskResult, modelOutput []byte
	checkLive(t, x.alice.QueryRow(ctx, "creative_agent_tool_tasks", "result", "source_id=$2", next.ID).Scan(&taskResult))
	checkLive(t, x.alice.QueryRow(ctx, "creative_agent_steps", "output", "run_id=$2 AND tool_key=$3 AND state='succeeded'", run, next.Kind).Scan(&modelOutput))
	if !bytes.Contains(taskResult, []byte("brush_hints")) || bytes.Contains(modelOutput, []byte("brush_hints")) {
		t.Fatal("palette must be confined to the panel")
	}
	if imageRevision(t, x.fixture, x.doc) != 3 || x.count("creative_image_actions", "run_id=$1", run) != 1 {
		t.Fatal("studio adopted more or less than once")
	}
	var saved img.DocumentState
	checkLive(t, json.Unmarshal(x.brushImageAt(t, 3), &saved))
	if len(saved.Layers) != 1 || saved.Layers[0].Root != targets[0]["manifest_root_id"] {
		t.Fatal("wrong saved layer")
	}
	if next.Kind != paintImageTool {
		return
	}
	if _, err = img.ReadPaintSource(ctx, x.alice, x.doc, 3, imageHintLayer, "image", "fine-v1"); !errors.Is(err, img.ErrReaderUpgrade) {
		t.Fatal("P0 source read", err)
	}
	if _, err = img.ReadPaintSource(ctx, x.alice, x.doc, 3, imageHintLayer, "image", "fine-v1", "studio-v1"); !errors.Is(err, img.ErrReaderUpgrade) {
		t.Fatal("pre-contour source read", err)
	}
	source, err := img.ReadPaintSource(ctx, x.alice, x.doc, 3, imageHintLayer, "image", "fine-v1", "studio-v1", "contour-v1")
	checkLive(t, err)
	if source.Version != 3 || !source.Clean || !bytes.Contains([]byte(source.Code), []byte("path.section")) {
		t.Fatal("lost studio definition")
	}
}
