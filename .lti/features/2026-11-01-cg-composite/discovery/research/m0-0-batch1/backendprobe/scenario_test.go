package batchprobe

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"time"

	doc "github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const (
	base  = "lyr_000000000000000000001"
	a     = "lyr_000000000000000000002"
	z     = "lyr_000000000000000000003"
	fix   = "lyr_000000000000000000004"
	patch = "lyr_000000000000000000005"
)

func pix(id string) string  { return "layer:" + id + ":pixels" }
func mask(id string) string { return "layer:" + id + ":mask" }
func layer(id, name string, order int, root, m string) img.Layer {
	l := img.Layer{ID: id, Name: name, Kind: "pixel", Order: order, Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Visible: true, Root: root, Bounds: img.Bounds{Width: width, Height: width}}
	if m != "" {
		l.Mask = &img.LayerMask{Root: m, Enabled: true, Density: 1, Default: "black"}
	}
	return l
}

func add(layers ...img.Layer) obj { return obj{"op": "add_layers", "layers": layers} }
func pixels(id, root string) obj {
	return obj{"op": "set_layer_pixels", "id": id, "manifest_root_id": root, "pixel_bounds": img.Bounds{Width: width, Height: width}}
}

func setMask(id, root string) obj {
	return obj{"op": "set_mask_pixels", "id": id, "manifest_root_id": root}
}

func restore(rev string, keys ...string) obj {
	return obj{"op": "restore_units", "from_revision": rev, "units": keys}
}

func visible(id string, v bool) obj {
	return obj{"op": "update_layers", "layers": []obj{{"id": id, "visible": v}}}
}

func (b *bench) find(s state, id string) img.Layer {
	b.t.Helper()
	for _, l := range s.Image.Layers {
		if l.ID == id {
			return l
		}
	}
	b.t.Fatalf("找不到 %s", id)
	return img.Layer{}
}

func (b *bench) legacy() {
	b.Old = b.create("旧工程", width)
	s := b.apply(b.get(b.Old), add(layer(base, "原片", 0, b.root(b.Old, "fixture/base", "rgba8"), "")))
	b.capture("original", s)
	writeJSON(b.t, filepath.Join(b.Reports, "ids.json"), ids{Old: b.Old})
}

func (b *bench) adopt() {
	s := b.get(b.Old)
	r, err := doc.Read(img.WithReader(b.ctx, ""), b.scope, s.ID)
	must(b.t, err)
	require(b.t, bytes.Contains(r, []byte(s.Content)), "旧端读不到原件")
	require(b.t, reflect.DeepEqual(s, b.get(s.ID)), "只读重开产生新版本")
	// 从完整读取结果复制，原件始终保持独立。用真实命令，不直接拷数据库。
	b.Copy = b.create("可返工副本", s.Image.Canvas.Width)
	clone := b.apply(b.get(b.Copy), add(s.Image.Layers...))
	require(b.t, reflect.DeepEqual(clone.Image, s.Image) && s.ID != clone.ID, "副本结构不一致")
	b.capture("copy", clone)
	m := b.root(b.Copy, "fixture/M", "r8")
	a1, z1 := b.root(b.Copy, "fixture/A1", "rgba8"), b.root(b.Copy, "fixture/B1", "rgba8")
	pair := b.apply(clone, add(layer(a, "甲", 1, a1, m), layer(z, "乙", 2, z1, m)))
	b.capture("V1", pair)
	dup := obj{"op": "duplicate_layers", "layers": []obj{{"source_id": z, "id": fix, "parent_id": nil, "order": 3}}}
	fork := b.apply(pair, dup, visible(z, false))
	require(b.t, b.find(fork, fix).Visible && !b.find(fork, z).Visible, "显隐没有随复制一起落盘")
	b.capture("fork", fork)
	hand := b.apply(fork, pixels(fix, b.root(b.Copy, "fixture/retouch", "rgba8")))
	b.capture("hand", hand)
	a2 := b.root(b.Copy, "fixture/A2", "rgba8")
	onlyA := b.apply(hand, pixels(a, a2))
	b.capture("V2", onlyA)
	require(b.t, b.find(onlyA, z).Root == z1 && b.find(onlyA, a).Root == a2 && b.find(onlyA, fix).Root == b.find(hand, fix).Root, "不是只更新甲")
	b.checkPartial(onlyA, a)
	_, err = b.change(hand, pixels(a, a1))
	require(b.t, errors.Is(err, doc.ErrConflict), "没有拦下同一层的迟到写 %v", err)
	_, err = b.change(onlyA, pixels(a, m))
	require(b.t, errors.Is(err, creativeops.ErrValidation), "错误通道通过校验 %v", err)
	_, err = b.change(onlyA, pixels(a, "m2_ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"))
	require(b.t, err != nil, "允许缺失的源")
	unknown := pixels(a, a1)
	unknown["ref_id"] = "probe-only"
	_, err = b.change(onlyA, unknown)
	require(b.t, errors.Is(err, creativeops.ErrValidation), "新引用字段被旧像素命令吞掉 %v", err)
	require(b.t, reflect.DeepEqual(onlyA, b.get(b.Copy)), "失败改变了工程")
	require(b.t, reflect.DeepEqual(s, b.get(b.Old)), "原件被改动")
	writeJSON(b.t, filepath.Join(b.Reports, "ids.json"), ids{Old: b.Old, Copy: b.Copy})
}

func (b *bench) checkPartial(s state, id string) {
	n, err := strconv.ParseInt(s.Revision, 10, 64)
	must(b.t, err)
	r, err := doc.ReadRevision(b.ctx, b.scope, s.ID, n, []string{pix(id)})
	must(b.t, err)
	var rev struct {
		View struct {
			Units map[string]struct {
				Root string `json:"manifest_root_id"`
			} `json:"image_units"`
		} `json:"view"`
	}
	must(b.t, json.Unmarshal(r, &rev))
	require(b.t, len(rev.View.Units) == 1 && rev.View.Units[pix(id)].Root == b.find(s, id).Root, "局部读取和全量读取不一致")
}

func (b *bench) reopen(phase string) {
	require(b.t, b.Samples == "", "重开不应有输入路径")
	start := time.Now()
	s := b.get(b.Copy)
	require(b.t, reflect.DeepEqual(s, b.get(b.Copy)), "重复打开产生新修订")
	b.capture("cold", s)
	b.t.Logf("冷读（含逐瓦片验证与存对照） %s", time.Since(start))
	b.capture("original", b.get(b.Old))
	_, err := doc.Read(img.WithReader(b.ctx, ""), b.scope, s.ID)
	require(b.t, errors.Is(err, img.ErrReaderUpgrade), "旧端接受了带蒙版工程 %v", err)
	_, err = doc.Read(b.ctx, b.other, s.ID)
	require(b.t, errors.Is(err, doc.ErrNotFound), "其他账号读到工程 %v", err)
	_, err = img.ReadManifests(b.ctx, b.other, []string{b.find(s, fix).Root})
	require(b.t, err != nil, "其他账号读到像素")
	b.checkPartial(s, z)
	require(b.t, !b.find(s, z).Visible && b.find(s, fix).Visible, "重开显隐错误")
	require(b.t, b.find(s, z).Mask.Root == b.find(s, a).Mask.Root, "轮廓不符")
	if phase == "reopen" {
		for i, id := range b.Patches {
			v := b.get(id)
			b.checkPartial(v, patch)
			n := []string{"a", "b"}[i]
			b.capture("patch-"+n, v)
			manual := b.apply(v, restore("4", mask(patch)))
			require(b.t, b.find(v, patch).Root == b.find(manual, patch).Root && b.find(v, patch).Mask.Root != b.find(manual, patch).Mask.Root, "手修不应换生成像素")
			b.capture("manual-"+n, manual)
			restored := b.apply(manual, restore(v.Revision, mask(patch)))
			require(b.t, reflect.DeepEqual(v.Image, restored.Image), "二次改稿回退未恢复")
		}
	}
}

// 实际切换回隐藏的乙，独立检查它读到的轮廓与采用版本。只撤显隐。
func (b *bench) reveal(s state, label string) state {
	review := b.apply(s, visible(z, true), visible(fix, false))
	b.capture(label, review)
	returned := b.apply(review, restore(s.Revision, "layer:"+z, "layer:"+fix))
	require(b.t, reflect.DeepEqual(s.Image, returned.Image), "显隐还原导致对象发生变化")
	return returned
}

func (b *bench) rework() {
	start := b.get(b.Copy)
	old := b.find(start, z)
	m0 := old.Mask.Root
	m1 := b.root(b.Copy, "fixture/cut", "r8")
	// 一次只写甲，证明“同根”自身不会广播。按旧版撤回。
	solo := b.apply(start, setMask(a, m1))
	require(b.t, b.find(solo, z).Mask.Root == m0 && b.find(solo, fix).Mask.Root == m0, "同根意外联动")
	before := b.apply(solo, restore(start.Revision, mask(a)))
	require(b.t, reflect.DeepEqual(start.Image, before.Image), "测试回退改变了非目标")
	// 这份明确的读者清单是试验输入。即使副本与另两层持有完全相同的根，也不在清单内。
	both := b.apply(before, setMask(a, m1), setMask(z, m1))
	require(b.t, b.find(both, fix).Mask.Root == m0 && b.find(both, z).Mask.Root == m1 && b.find(both, a).Mask.Root == m1, "共享范围错误")
	b.capture("notch", both)
	both = b.reveal(both, "showNotch")
	undo := b.apply(both, restore(before.Revision, mask(a), mask(z)))
	require(b.t, reflect.DeepEqual(start.Image, undo.Image), "单撤缺口失败")
	b.capture("undoNotch", undo)
	z2 := b.root(b.Copy, "fixture/B2", "rgba8")
	next := b.apply(undo, pixels(z, z2))
	require(b.t, !b.find(next, z).Visible && b.find(next, z).Root == z2, "点名更新意外打开隐藏层")
	b.capture("named", next)
	next = b.reveal(next, "showV2")
	last := b.apply(next, restore(undo.Revision, pix(z)))
	require(b.t, reflect.DeepEqual(last.Image, start.Image), "只撤乙未回到原状态")
	b.capture("undoNamed", last)
	last = b.reveal(last, "showV1")
	b.capture("last", last)
	_, err := b.change(undo, pixels(z, z2))
	require(b.t, errors.Is(err, doc.ErrConflict), "旧写在撤回后穿透 %v", err)
	// 证明主线只检查被声明的涉及单元。把过期蒙版修订一并提交不能充当读屏障。
	isolated := b.create("读前提反例", width)
	baseline := b.apply(b.get(isolated), add(start.Image.Layers...))
	_ = b.apply(baseline, setMask(z, m1))
	got, err := b.change(baseline, pixels(z, z2))
	must(b.t, err)
	require(b.t, reflect.DeepEqual(got.ChangedUnits, []string{pix(z)}) && b.find(b.get(isolated), z).Mask.Root == m1, "未复现额外 expected 无效")
	// 模型回图属于原始构图。只回到对应同基准的独立文档，决不盖上新灯光。
	refs := ids{Old: b.Old, Copy: b.Copy}
	if _, err := os.Stat(filepath.Join(b.Samples, "p1/a-original.png")); err == nil {
		for _, n := range []string{"a", "b"} {
			id := b.create("局部编辑 "+n, width)
			v := b.apply(b.get(id), add(layer(base, "生成基准", 0, b.root(id, "fixture/plate", "rgba8"), "")))
			top := layer(patch, "已采用 "+n, 1, b.root(id, "p1/"+n+"-original", "rgba8"), b.root(id, "fixture/"+n, "r8"))
			v = b.apply(v, add(top))
			// 手工缩小已采用层的蒙版再撤回，冷读后仍可只恢复这一面。
			narrow := b.apply(v, setMask(patch, b.root(id, "fixture/tone-"+n, "r8")))
			reset := b.apply(narrow, restore(v.Revision, mask(patch)))
			require(b.t, reflect.DeepEqual(reset.Image, v.Image), "改稿撤回不一致")
			b.capture("patch-"+n, reset)
			refs.Patches = append(refs.Patches, id)
		}
	} else if !os.IsNotExist(err) {
		b.t.Fatal(err)
	}
	writeJSON(b.t, filepath.Join(b.Reports, "ids.json"), refs)
	b.t.Logf("读前提反例：过期蒙版与新像素写并存，主线回执仅包含 %v", got.ChangedUnits)
}

func (b *bench) rollback() {
	live := b.get(b.Copy)
	back := b.apply(live, obj{"op": "restore", "revision": "2"})
	require(b.t, reflect.DeepEqual(back.Image, b.get(b.Old).Image), "整版回退后与原件不同")
	b.capture("old", back)
	_, err := doc.Read(img.WithReader(b.ctx, ""), b.scope, b.Copy)
	must(b.t, err)
	_, err = b.change(live, obj{"op": "restore", "revision": "3"})
	require(b.t, errors.Is(err, doc.ErrConflict), "过期整版恢复穿透 %v", err)
	restored := b.apply(back, obj{"op": "restore", "revision": live.Revision})
	require(b.t, reflect.DeepEqual(live.Image, restored.Image), "从历史重开不一致")
	b.capture("restored", restored)
	b.capture("original", b.get(b.Old))
	b.t.Logf("原生恢复 %s → %s → %s", live.Revision, back.Revision, restored.Revision)
}
