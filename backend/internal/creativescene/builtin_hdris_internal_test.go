package creativescene

import (
	"bytes"
	"testing"
	"testing/fstest"
)

func TestBuiltinHDRICatalog(t *testing.T) {
	entries := BuiltinHDRIs("")
	groups := map[string]bool{}
	for _, e := range entries {
		groups[e.Category] = true
		if e.Sky.HDRI == nil || *e.Sky.HDRI != e.ID || e.Sky.Kind != "hdri" || e.InputSpace != "linear_srgb" || e.Source.License != "CC0" {
			t.Fatalf("bad entry %+v", e)
		}
	}
	if len(entries) < 6 || len(groups) != 5 {
		t.Fatal(len(entries), groups)
	}
	for _, id := range []string{"wood_floor@1", "body_male@1", "fist_right@1", entries[1].ID} {
		raw := bytes.Replace(hdrisJSON, []byte(entries[0].ID), []byte(id), 1)
		if _, err := parseHDRIs(raw, hdriThumbnails); err == nil {
			t.Fatalf("duplicate id %s", id)
		}
	}
	if _, err := parseHDRIs(hdrisJSON, fstest.MapFS{}); err == nil {
		t.Fatal("accepted missing thumbnails")
	}
}
