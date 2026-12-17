package creativeagent

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/png"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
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

func newSyntheticImage(t *testing.T, dir string) (*syntheticImage, Conversation) {
	f, c, doc, node := setupImageHint(t, true)
	mem := versionedfstest.NewMemory("local")
	cfg := creativemedia.DefaultConfig()
	media, err := creativemedia.NewService(cfg, mem, creativemedia.NewVerifier(cfg), bytes.Repeat([]byte{1}, 32), "/media")
	checkLive(t, err)
	x := &syntheticImage{fixture: f, doc: doc, node: node, dir: dir, mem: mem, uploads: img.TileUploads{Media: media}, pixels: make([]byte, 512*512*4), mask: make([]byte, 512*512)}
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
	root, err := img.CreateManifest(ctx, x.alice, img.ManifestInput{DocumentID: x.doc, Edge: 512, Format: format, Bounds: box, Put: []img.Slot{{TileID: reply.Items[0].TileID}}})
	checkLive(t, err)
	return root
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

func (x *syntheticImage) paint(t *testing.T) {
	job := claimPainting(t, x.fixture, x.doc, "qa")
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
		Layers []map[string]any `json:"layers"`
		Faces  map[string]struct {
			Format string
			Bounds img.Bounds
			Data   []byte
		} `json:"faces,omitempty"`
	}
	checkLive(t, json.Unmarshal(out, &result))
	if len(result.Layers) < 2 {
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
	if masks == 0 {
		t.Fatal("missing mask")
	}
	metadata, err := json.MarshalIndent(geometry, "", "  ")
	checkLive(t, err)
	checkLive(t, os.WriteFile(filepath.Join(x.dir, "faces.json"), metadata, 0600))
	result.Faces = nil
	data, err := json.Marshal(result)
	checkLive(t, err)
	rec, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, job.ID, pageAnswer(job, "qa", string(data)))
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
	paint := sceneCall("paint", paintImageTool, map[string]any{"document_id": x.doc, "based_on_revision": "4", "code": code, "params": map[string]any{"gain": 0.5}, "params_schema": map[string]any{"gain": map[string]any{"min": 0, "max": 1, "step": 0.1}}, "seed": 42})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(paint)}}
	run := imageRun(t, x.fixture, c, x.doc, s)
	if run.State != RunWaitingClient {
		t.Fatal(run.State, lastTool(s.request(len(s.seen))))
	}
	x.paint(t)
	if x.resume(run.ID).State != RunSucceeded {
		t.Fatal("did not resume")
	}
}
