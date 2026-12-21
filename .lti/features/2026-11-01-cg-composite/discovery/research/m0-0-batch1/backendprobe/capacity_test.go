package batchprobe

import (
	"bytes"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	doc "github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

func (b *bench) capacity() {
	var report []obj
	for _, c := range []struct {
		edge, slots, ceiling int
		long                 bool
	}{{512, 256, 80, false}, {256, 1024, 20, false}, {512, 1, 512, false}, {512, 1, 512, true}} {
		id := b.create("8K", 8192)
		start := b.get(id)
		m := img.ManifestInput{DocumentID: id, Edge: c.edge, Bounds: img.Bounds{Width: 8192, Height: 8192}}
		root := func(format string, n int) string {
			in := m
			in.Format = format
			tile := b.tile(id, format, c.edge, bytes.Repeat([]byte{137}, c.edge*c.edge*n))
			for i := range c.slots {
				xy := img.Coordinate{X: i % (8192 / c.edge), Y: i / (8192 / c.edge)}
				in.Put = append(in.Put, img.Slot{Coordinate: xy, TileID: tile})
			}
			key, err := img.CreateManifest(b.ctx, b.scope, in)
			must(b.t, err)
			return key
		}
		rgba, mask := root("rgba8", 4), root("r8", 1)
		build := func(from, to int) obj {
			var layers []img.Layer
			for i := from; i < to; i++ {
				l := layer(fmt.Sprintf("lyr_%021d", i), "层", i, rgba, mask)
				l.Bounds = m.Bounds
				if c.long {
					l.Name = strings.Repeat("图", 200)
				}
				layers = append(layers, l)
			}
			return add(layers...)
		}
		s := start
		snapshotBytes := func(s state) int {
			return len(encode(b.t, creativecontent.Payload{LayeredImage: encode(b.t, s.Image)}))
		}
		begin := time.Now()
		for len(s.Image.Layers) < c.ceiling {
			from := len(s.Image.Layers)
			to := min(from+48, c.ceiling)
			_, err := b.change(s, build(from, to))
			if errors.Is(err, doc.ErrSizeLimit) && c.long {
				// 失败只缩小试验批量，不移除已保存的内容。
				for n := from; n < to; n++ {
					_, err = b.change(s, build(n, n+1))
					if errors.Is(err, doc.ErrSizeLimit) {
						break
					}
					must(b.t, err)
					s = b.get(id)
				}
				break
			}
			must(b.t, err)
			s = b.get(id)
		}
		elapsed := time.Since(begin)
		n := len(s.Image.Layers)
		_, err := b.change(s, build(n, n+1))
		require(b.t, errors.Is(err, doc.ErrSizeLimit), "应触及容量边界 %d: %v", n+1, err)
		before := time.Now()
		reopened := b.get(id)
		dt := time.Since(before)
		require(b.t, reopened.Content == s.Content && reopened.Revision == s.Revision && n > 0, "超限时没有保留完整的上一版")
		require(b.t, c.long || n == c.ceiling, "边界漂移 %d", n)
		var rss syscall.Rusage
		must(b.t, syscall.Getrusage(syscall.RUSAGE_SELF, &rss))
		bytesRSS := rss.Maxrss
		if runtime.GOOS == "linux" {
			bytesRSS *= 1024
		}
		row := obj{"edge": c.edge, "slots_per_face": c.slots, "total_slots": n * 2 * c.slots, "long_name": c.long, "layers": n, "first_rejected": n + 1, "snapshot_bytes": snapshotBytes(s), "unit_count": len(s.Units), "distinct_roots": 2, "batch_write_read_ms": elapsed.Milliseconds(), "head_read_us": dt.Microseconds(), "process_peak_rss_bytes": bytesRSS}
		report = append(report, row)
		b.t.Logf("capacity %s", encode(b.t, row))
	}
	writeJSON(b.t, filepath.Join(b.Reports, "bounds.json"), report)
}
