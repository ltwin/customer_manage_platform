package batchprobe

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

type frame struct {
	Canvas      img.Canvas              `json:"canvas"`
	Manifests   map[string]img.Manifest `json:"manifests"`
	PID         int                     `json:"pid"`
	Revision    string                  `json:"revision"`
	Layers      []img.Layer             `json:"layers"`
	Head        string                  `json:"immutable_content"`
	Roots       map[string]string       `json:"face_roots"`
	Digests     map[string]string       `json:"root_pixel_sha256"`
	Digest      string                  `json:"composite_pixel_sha256"`
	Units       int                     `json:"unit_count"`
	ImageBytes  int                     `json:"image_bytes"`
	UniqueTiles int                     `json:"unique_tiles"`
}

func (b *bench) capture(name string, s state) {
	b.t.Helper()
	roots := map[string]string{}
	order := []string{}
	for i, l := range s.Image.Layers {
		require(b.t, l.Order == i && l.Opacity == 1 && l.Fill == 1 && l.Kind == "pixel" && l.Blend == "normal" && l.X == 0 && l.Y == 0 && !l.Clipped && l.Parent == nil && l.Source == nil, "本次只比较不透明底、原位普通图层")
		roots[pix(l.ID)] = l.Root
		if l.Mask != nil {
			require(b.t, l.Mask.Density == 1 && l.Mask.Enabled && l.Mask.Feather == 0, "蒙版不满足对照条件")
			roots[mask(l.ID)] = l.Mask.Root
		}
	}
	for _, id := range roots {
		if !slices.Contains(order, id) {
			order = append(order, id)
		}
	}
	// 逐面核对历史持有关系。查询仅用于证据，不通过 SQL 取画面或写图。
	rows, err := b.db.QueryContext(b.ctx, "SELECT face,manifest_id FROM creative_image_document_manifests WHERE account_id=$1 AND document_id=$2 AND revision=$3", account, s.ID, s.Revision)
	must(b.t, err)
	held := map[string]string{}
	for rows.Next() {
		var key, value string
		must(b.t, rows.Scan(&key, &value))
		held[key] = value
	}
	must(b.t, rows.Err())
	must(b.t, rows.Close())
	require(b.t, reflect.DeepEqual(held, roots), "读取到未被持有的资源")
	list, err := img.ReadManifests(b.ctx, b.scope, order)
	must(b.t, err)
	decoded := map[string][]byte{}
	digests := map[string]string{}
	tiles := map[string]bool{}
	for id, m := range list {
		raw := b.fetch(m)
		decoded[id] = raw
		digests[id] = sum(raw)
		for _, slot := range m.Tiles {
			tiles[slot.TileID] = true
		}
	}
	// 仅作独立 RGBA8 算术对照。投影、GI、抗锯齿及浏览器的色彩输出不在该判定内。
	view := s.Image.Layers
	result := bytes.Clone(decoded[view[0].Root])
	require(b.t, view[0].Visible && view[0].Mask == nil && len(result) == width*width*4, "缺少底图")
	for i := 3; i < len(result); i += 4 {
		if result[i] != 255 {
			b.t.Fatal("对照底图不是不透明")
		}
	}
	for _, l := range view[1:] {
		if !l.Visible {
			continue
		}
		src := decoded[l.Root]
		require(b.t, l.Mask != nil && len(src) == len(result), "缺少图层")
		m := decoded[l.Mask.Root]
		require(b.t, len(m) == width*width, "缺少遮罩")
		for j, v := range m {
			alpha := (int(src[4*j+3])*int(v) + 127) / 255
			for k := range 3 {
				i := 4*j + k
				result[i] = byte((int(result[i])*(255-alpha) + int(src[i])*alpha + 127) / 255)
			}
		}
	}
	f := frame{Canvas: s.Image.Canvas, Manifests: list, PID: os.Getpid(), Revision: s.Revision, Layers: view, Head: s.Content, Roots: roots, Digests: digests, Digest: sum(result), Units: len(s.Units), ImageBytes: len(encode(b.t, s.Image)), UniqueTiles: len(tiles)}
	writeJSON(b.t, filepath.Join(b.Reports, name+".json"), f)
	writePNG(b.t, filepath.Join(b.Reports, name+".png"), result)
}

func checkEvidence(t *testing.T, path string) {
	frameAt := func(s string) frame {
		t.Helper()
		var f frame
		must(t, json.Unmarshal(read(t, filepath.Join(path, s+".json")), &f))
		require(t, f.Digest == sum(pngPixels(t, filepath.Join(path, s+".png"))), "落盘不一致 %s", s)
		return f
	}
	equal := func(src, dst string, exact bool) {
		t.Helper()
		a, z := frameAt(src), frameAt(dst)
		require(t, a.Digest == z.Digest && reflect.DeepEqual(a.Layers, z.Layers) && reflect.DeepEqual(a.Digests, z.Digests), "原生图层/隐藏面/像素不一致 %s %s", src, dst)
		if exact {
			require(t, a.PID != z.PID && a.Head == z.Head && a.Revision == z.Revision, "没有跨进程读取同一版 %s %s", src, dst)
		}
	}
	for _, s := range []string{"cold/original", "reopen/original", "rollback/original"} {
		equal("legacy/original", s, true)
	}
	equal("legacy/original", "adopt/copy", false)
	equal("adopt/copy", "rollback/old", false)
	equal("adopt/V2", "cold/cold", true)
	equal("rework/last", "reopen/cold", true)
	for _, s := range []string{"rework/undoNotch", "rework/undoNamed", "rollback/restored"} {
		equal("adopt/V2", s, false)
	}
	compare := func(before, after string) (int, int) {
		t.Helper()
		p, q := pngPixels(t, filepath.Join(path, before+".png")), pngPixels(t, filepath.Join(path, after+".png"))
		var changed [2]int
		for i := 0; i < len(p); i += 4 {
			if !bytes.Equal(p[i:i+4], q[i:i+4]) {
				changed[(i/4%width)/(width/2)]++
			}
		}
		return changed[0], changed[1]
	}
	va, vz := compare("rework/showV1", "rework/showV2")
	xa, xz := compare("rework/showV1", "rework/showNotch")
	require(t, va == 0 && vz > 0 && xa > 0 && xz > 0, "显式显示原乙的结果与变更范围不一致")
	aa, zz := compare("adopt/V1", "adopt/fork")
	require(t, aa+zz == 0, "复制且隐藏后外观变了")
	ha, hz := compare("adopt/fork", "adopt/hand")
	la, lz := compare("adopt/hand", "adopt/V2")
	na, nz := compare("cold/cold", "rework/notch")
	ea, ez := compare("rework/undoNotch", "rework/named")
	require(t, ha == 0 && hz > 0 && la > 0 && lz == 0 && na > 0 && nz == 0 && ea+ez == 0, "预期范围与实际差分不一致")
	require(t, frameAt("adopt/V1").Digest == sum(pngPixels(t, filepath.Join(path, "../fixture/plate.png"))), "基准并非同图")
	require(t, frameAt("adopt/hand").Digests[frameAt("adopt/hand").Roots[pix(fix)]] == sum(pngPixels(t, filepath.Join(path, "../fixture/retouch.png"))), "手修层与输入不符")
	var ids ids
	must(t, json.Unmarshal(read(t, filepath.Join(path, "rework/ids.json")), &ids))
	for i := range ids.Patches {
		n := []string{"a", "b"}[i]
		equal("rework/patch-"+n, "reopen/patch-"+n, true)
		expected := sum(pngPixels(t, filepath.Join(path, "../p1/"+n+"-adopted.png")))
		require(t, frameAt("reopen/patch-"+n).Digest == expected, "已采结果与单独复算有差 %s", n)
	}
	result := obj{"both_visible_notch": []int{xa, xz}, "revealed_relight": []int{va, vz}, "hand": []int{ha, hz}, "relight": []int{la, lz}, "notch": []int{na, nz}, "hidden": []int{ea, ez}, "live_cases": len(ids.Patches)}
	writeJSON(t, filepath.Join(path, "summary.json"), result)
	t.Logf("半幅差分 %s", encode(t, result))
}
