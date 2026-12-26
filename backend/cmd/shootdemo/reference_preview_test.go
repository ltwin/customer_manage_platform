//go:build shootdemo

package main

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type pictureStub []byte

func (s pictureStub) Open(context.Context, string) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(s)), nil
}
func TestShootDemoPreview(t *testing.T) {
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 980, 490))); err != nil {
		t.Fatal(err)
	}
	got, err := readThumbnail(t.Context(), pictureStub(buf.Bytes()), "")
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(got))
	if err != nil || cfg.Width != 720 || cfg.Height != 360 {
		t.Fatal(cfg, err)
	}
	if _, err = readThumbnail(t.Context(), pictureStub("<html>not an image"), ""); err == nil {
		t.Fatal("expected rejection")
	}
}

func TestShootDemoWardrobe(t *testing.T) {
	id := "card-1"
	group := creativecontent.CharacterStyleGroup{Style: "cg", Views: []creativecontent.CharacterView{{View: "detail", ContentRevisionID: "b"}}}
	payload := creativecontent.CharacterPayload{Views: []creativecontent.CharacterView{{View: "front", ContentRevisionID: "a"}}, StyleGroups: []creativecontent.CharacterStyleGroup{group}}
	n := creativecanvas.Node{ID: "node", TypeKey: "core.character", ContentRevisionID: &id, Content: &creativecontent.Revision{ID: id, Kind: "character", Payload: creativecontent.Payload{Character: &payload}}}
	c := creativecanvas.Canvas{Nodes: []creativecanvas.Node{n}}
	pin := pinnedStyle{Node: n.ID, Character: id, Style: "cg", Angle: "detail"}
	proof := renderProof{Wardrobe: &pin, Reference: "b"}
	if !proof.validWardrobe(c) {
		t.Fatal("known group")
	}
	cast := []creativescene.CastReference{{NodeID: n.ID, RevisionID: id, ActorID: "actor"}}
	var tx store.TxAccountScope
	if proof.checkWardrobe(t.Context(), tx, c, cast) || (renderProof{}).checkWardrobe(t.Context(), tx, c, cast) {
		t.Fatal("a tagged shot requires a primary reference")
	}
	for _, item := range []pinnedStyle{
		{Node: "node", Character: "other", Style: "cg", Angle: "detail"},
		{Node: "other", Character: id, Style: "cg", Angle: "detail"},
		{Node: "node", Character: id, Style: "cel", Angle: "detail"},
		{Node: "node", Character: id, Style: "cg", Angle: "front"},
	} {
		test := renderProof{Wardrobe: &item, Reference: "b"}
		if test.validWardrobe(c) {
			t.Fatal(item)
		}
	}
	proof.Reference = "a"
	if proof.validWardrobe(c) {
		t.Fatal("mixed images")
	}
	pin.Style = "unclassified"
	pin.Angle = "front"
	if !proof.validWardrobe(c) {
		t.Fatal("legacy")
	}
	if !proof.checkWardrobe(t.Context(), tx, c, cast) {
		t.Fatal("expected current matched card")
	}
	cast[0].NodeID = "another"
	if proof.checkWardrobe(t.Context(), tx, c, cast) {
		t.Fatal("unrelated role")
	}
}
