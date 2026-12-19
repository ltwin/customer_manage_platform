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

func TestCGPreviewSingleUse(t *testing.T) {
	s, h, p := testEditor(t)
	h.limit = 1
	var raw bytes.Buffer
	if err := jpeg.Encode(&raw, image.NewGray(image.Rect(0, 0, 18, 12)), nil); err != nil {
		t.Fatal(err)
	}
	uri := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(raw.Bytes())
	if _, err := h.savePreview("b", "other", uri); err == nil {
		t.Fatal("no editor")
	}
	if _, err := h.savePreview("a", "r", "data:image/jpeg;base64,AA=="); err == nil {
		t.Fatal("bad preview")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	result := make(chan string, 1)
	go func() {
		out, err := h.invoke(ctx, "a", "r", "step", "batch", "view_artwork", json.RawMessage("{}"))
		if err != nil {
			out = err.Error()
		}
		result <- out
	}()
	call, ok := p.Take(ctx)
	if !ok || !p.Deliver(EditorReply{ID: call.ID, Result: json.RawMessage("{}"), Preview: uri}) {
		t.Fatal("could not answer request")
	}
	out := <-result
	if !strings.Contains(out, "preview_id") || strings.Contains(out, "data:image") {
		t.Fatalf("unexpected receipt %.80q", out)
	}
	if _, err := h.savePreview("a", "r", uri); err == nil {
		t.Fatal("ignored preview limit")
	}
	receipt := &schema.Message{Role: schema.Tool, Content: out}
	if len(h.previews("another", []*schema.Message{receipt})) != 0 || len(h.previews("r", []*schema.Message{receipt, schema.UserMessage("new message")})) != 0 {
		t.Fatal("preview escaped its turn")
	}
	got := h.previews("r", []*schema.Message{receipt, receipt})
	if len(got) != 1 || len(got[0].Blocks) != 2 || got[0].Blocks[1].Image.PixelWidth != 18 || len(h.previews("r", []*schema.Message{receipt})) != 0 {
		t.Fatal("preview should be shared once")
	}
	if _, err := h.savePreview("a", "r", uri); err != nil {
		t.Fatal(err)
	}
	s.CloseEditor("a")
	if len(h.images) > 0 {
		t.Fatal("closed document retained images")
	}
}
