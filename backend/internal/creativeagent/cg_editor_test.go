//go:build cgprototype

package creativeagent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"strings"
	"testing"
	"time"

	"github.com/cloudwego/eino/schema"
)

func testEditor(t *testing.T) (*Service, *editorHost, *EditorPort) {
	t.Helper()
	s := &Service{limits: DefaultLimits()}
	s.EnableEditors()
	p := s.OpenEditor("a")
	h, ok := s.editor.(*editorHost)
	if !ok || p == nil {
		t.Fatal("missing editor")
	}
	t.Cleanup(func() { s.CloseEditor("a") })
	return s, h, p
}

func TestCGPortOwnershipAndReplay(t *testing.T) {
	s, h, a := testEditor(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	b := s.OpenEditor("b")
	defer s.CloseEditor("b")
	if s.OpenEditor("a") != a {
		t.Fatal("reopened port replaced a live owner")
	}
	result := make(chan string, 1)
	go func() {
		out, err := h.invoke(ctx, "a", "run", "step", "batch", "read_workspace", json.RawMessage("{}"))
		if err != nil {
			out = err.Error()
		}
		result <- out
	}()
	call, ok := a.Take(ctx)
	if !ok || call.Step != "step" || call.Run != "run" || call.Batch != "batch" || !a.Pending(call.ID) || b.Pending(call.ID) {
		t.Fatal(call)
	}
	reply := EditorReply{ID: call.ID, Result: json.RawMessage(`{"version":"v2"}`)}
	if b.Deliver(reply) || !a.Deliver(reply) || a.Deliver(reply) || a.Pending(call.ID) {
		t.Fatal("wrong owner or repeated delivery")
	}
	if out := <-result; out != string(reply.Result) {
		t.Fatalf("receipt %q", out)
	}
}

func TestCGPortCloseAndCancellation(t *testing.T) {
	for _, closeOwner := range []bool{false, true} {
		s, h, p := testEditor(t)
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		done := make(chan error, 1)
		go func() {
			_, err := h.invoke(ctx, "a", "run", "step", "batch", "place_image", json.RawMessage("{}"))
			done <- err
		}()
		call, ok := p.Take(ctx)
		if !ok {
			cancel()
			t.Fatal("call was not offered")
		}
		if closeOwner {
			s.CloseEditor("a")
		} else {
			cancel()
		}
		if p.Pending(call.ID) || p.Deliver(EditorReply{ID: call.ID, Result: json.RawMessage("{}")}) {
			cancel()
			t.Fatal("accepted late edit")
		}
		if err := <-done; err == nil {
			cancel()
			t.Fatal("interrupted edit reported success")
		}
		cancel()
		if closeOwner {
			if _, ok := p.Take(t.Context()); ok {
				t.Fatal("an old port offered a call after closing")
			}
			if _, err := h.invoke(t.Context(), "a", "r", "s", "b", "read_workspace", nil); err == nil {
				t.Fatal("closed editor remained available")
			}
		}
	}
}

func jpegPreview(t *testing.T) string {
	t.Helper()
	var raw bytes.Buffer
	if err := jpeg.Encode(&raw, image.NewGray(image.Rect(0, 0, 18, 12)), nil); err != nil {
		t.Fatal(err)
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(raw.Bytes())
}

func TestCGPreviewRequiresApprovedSource(t *testing.T) {
	_, h, p := testEditor(t)
	call := EditorCall{ID: "image", Run: "r", Args: json.RawMessage(`{"source":"subject","target":"o1"}`)}
	valid := EditorReply{Preview: jpegPreview(t), Share: "once", Result: json.RawMessage(`{"source":"subject","target":"o1","version":"v2"}`)}
	if h.savePreview(p, call, "b", valid) == nil {
		t.Fatal("accepted another editor's preview")
	}
	for _, reply := range []EditorReply{
		{Preview: "data:image/jpeg;base64,AA==", Share: "once", Result: valid.Result},
		{Preview: valid.Preview, Share: "once", Result: json.RawMessage(`{"source":"subject","target":"o2","version":"v2"}`)},
		{Preview: valid.Preview, Share: "once", Result: json.RawMessage(`{"source":"canvas","version":"v2"}`)},
	} {
		if h.savePreview(p, call, "a", reply) == nil {
			t.Fatal("accepted invalid JPEG or mismatched preview scope")
		}
	}
	if err := h.savePreview(p, call, "a", valid); err != nil {
		t.Fatal(err)
	}
}

func TestCGPreviewLifetime(t *testing.T) {
	s, h, p := testEditor(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	uri := jpegPreview(t)
	h.limit = 1
	store := func(id, sharing string) error {
		return h.savePreview(p, EditorCall{ID: id, Run: "r", Args: json.RawMessage(`{"source":"canvas"}`)}, "a", EditorReply{Result: json.RawMessage(`{"source":"canvas","version":"v1"}`), Preview: uri, Share: sharing})
	}
	if store("bad", "") == nil || store("invalid", "task") == nil {
		t.Fatal("missing scope")
	}
	result := make(chan string, 1)
	go func() {
		out, err := h.invoke(ctx, "a", "r", "step", "batch", "view_artwork", json.RawMessage(`{"source":"canvas"}`))
		if err != nil {
			out = err.Error()
		}
		result <- out
	}()
	call, ok := p.Take(ctx)
	if !ok || !p.Deliver(EditorReply{ID: call.ID, Result: json.RawMessage(`{"source":"canvas","version":"v3"}`), Share: "once", Preview: uri}) {
		t.Fatal("could not deliver preview")
	}
	out := <-result
	if !strings.Contains(out, `"delivery"`) || strings.Contains(out, "preview_id") || strings.Contains(out, "data:image") || strings.Contains(out, call.ID) {
		t.Fatalf("preview in receipt %.120s", out)
	}
	if store("excess", "once") == nil {
		t.Fatal("image count limit")
	}
	bind := func(owner, run string, allowed bool, ids ...string) editorTurn {
		return h.bindTurn(owner, run, editorSnapshot{View: "2d", Sources: []string{"canvas"}, Grants: ids}, allowed, nil, nil)
	}
	if len(bind("a", "other", true, call.ID).images) > 0 || len(bind("b", "r", true, call.ID).images) > 0 {
		t.Fatal("wrong editor or run")
	}
	prior := bind("a", "r", true, call.ID, call.ID)
	if len(prior.images) != 1 || len(prior.images[0].Blocks) != 2 || prior.images[0].Blocks[1].Image.PixelWidth != 18 || !prior.check() {
		t.Fatal("expected one validated image")
	}
	s.ForgetEditorPreviews("b", []string{call.ID})
	if !prior.check() {
		t.Fatal("foreign revoke")
	}
	s.ForgetEditorPreviews("a", []string{call.ID})
	if prior.check() {
		t.Fatal("withdrawal not checked at dispatch")
	}
	if _, err := prior.images[0].Blocks[1].Image.Open(ctx); err == nil {
		t.Fatal("withdrawn bytes survived in handle")
	}
	if err := store("single", "once"); err != nil {
		t.Fatal(err)
	}
	if len(bind("a", "r", true, "single").images) != 1 || len(bind("a", "r", true, "single").images) > 0 {
		t.Fatal("single share leaked")
	}
	compare := EditorReply{Preview: uri, Share: "once", Result: json.RawMessage(`{"source":"canvas","version":"v2","previousVersion":"v1"}`)}
	pair := EditorCall{ID: "pair", Run: "r", Args: json.RawMessage(`{"source":"canvas"}`)}
	if h.savePreview(p, pair, "a", compare) == nil {
		t.Fatal("unexpected old pixels in current view")
	}
	pair.Args = json.RawMessage(`{"source":"canvas","compare_previous":true}`)
	if err := h.savePreview(p, pair, "a", compare); err != nil {
		t.Fatal(err)
	}
	turn := bind("a", "r", true, "pair")
	if len(turn.images) != 1 || !strings.Contains(turn.images[0].Blocks[0].Text, "左为上次") || len(bind("a", "r", true, "pair").images) != 0 {
		t.Fatal("comparison label or single use")
	}
	if err := store("stale", "once"); err != nil {
		t.Fatal(err)
	}
	if len(bind("a", "r", true).images) != 0 || len(bind("a", "r", true, "stale").images) != 0 {
		t.Fatal("stale grant returned")
	}
	if err := store("changed-view", "once"); err != nil {
		t.Fatal(err)
	}
	changed := editorSnapshot{View: "3d", Sources: []string{"canvas", "composite"}, Grants: []string{"changed-view"}}
	if len(h.bindTurn("a", "r", changed, true, nil, nil).images) != 0 || len(h.images) != 0 {
		t.Fatal("attached prior view")
	}
	if err := store("consent", "once"); err != nil {
		t.Fatal(err)
	}
	if len(bind("a", "r", false, "consent").images) > 0 || len(h.images) > 0 {
		t.Fatal("consent revoked")
	}
	if err := store("last", "once"); err != nil {
		t.Fatal(err)
	}
	h.release("a", "r")
	if len(h.images) > 0 {
		t.Fatal("completed run retained images")
	}
	if err := store("closing", "once"); err != nil {
		t.Fatal(err)
	}
	s.CloseEditor("a")
	if len(h.images) > 0 || store("late", "once") == nil {
		t.Fatal("closed port retained or accepted images")
	}
}

func TestCGToolMenuAndTextResult(t *testing.T) {
	s, _, _ := testEditor(t)
	handler := runtimeHandler{service: s}
	if _, err := handler.readRunResult(t.Context(), `{"item_id":"a5db02d8-4e9c-4f5f-8a51-2b17262b1bd7","offset":0,"limit":8192}`); err == nil || !strings.Contains(err.Error(), "长文本") {
		t.Fatal("unexpected preview lookup", err)
	}
	infos := []*schema.ToolInfo{{Name: readResultTool}, {Name: "view_artwork"}, {Name: "edit_layer"}, {Name: "prepare_layer"}, {Name: "render_layers"}}
	snap := editorSnapshot{View: "2d", Access: "auto", Sources: []string{"canvas", "composite", "update"}}
	if snap.supports("update") {
		t.Fatal("the image view cannot render a 3D update")
	}
	plain := editorTools(infos, nil, snap, true, 0)
	if len(plain) != 3 || plain[0].Name != "view_artwork" || plain[1].Name != "edit_layer" || plain[2].Name != "prepare_layer" || toolInView("prepare_layer", "3d") {
		t.Fatal("incompatible tools offered")
	}
	snap.View = "3d"
	snap.Access = "read"
	if !snap.supports("update") {
		t.Fatal("the scene view should support read-only comparisons")
	}
	text := &schema.Message{Role: schema.Tool, Content: `{"item_id":"ccci_123","read_tool":"read_run_result","byte_size":9200}`}
	menu := editorTools(infos, []*schema.Message{text}, snap, false, 0)
	if len(menu) != 1 || menu[0].Name != readResultTool {
		t.Fatal("missing long result tool or authorized read-only images incorrectly")
	}
	text.Extra = map[string]any{"creative_history_group": "prior"}
	if hasTextPointer([]*schema.Message{text}) {
		t.Fatal("pointer from another run")
	}
}
