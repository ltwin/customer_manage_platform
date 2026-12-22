package batchprobe

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"image"
	"image/draw"
	"image/png"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const width = 1024

func pngPixels(t *testing.T, file string) []byte {
	t.Helper()
	pic, err := png.Decode(bytes.NewReader(read(t, file)))
	must(t, err)
	require(t, pic.Bounds() == image.Rect(0, 0, width, width), "输入尺寸不符")
	dst := image.NewNRGBA(pic.Bounds())
	draw.Draw(dst, dst.Bounds(), pic, image.Point{}, draw.Src)
	return dst.Pix
}

func writePNG(t *testing.T, file string, pixels []byte) {
	var buf bytes.Buffer
	must(t, png.Encode(&buf, &image.NRGBA{Pix: pixels, Stride: 4 * width, Rect: image.Rect(0, 0, width, width)}))
	must(t, os.WriteFile(file, buf.Bytes(), 0600))
}

func (b *bench) tile(id, format string, edge int, data []byte) string {
	b.t.Helper()
	var buf bytes.Buffer
	w := zlib.NewWriter(&buf)
	_, err := w.Write(data)
	must(b.t, err)
	must(b.t, w.Close())
	head := make([]byte, 24)
	copy(head, "LTI1")
	head[4], head[5], head[6] = 1, 1, 1
	if format == "r8" {
		head[5] = 2
	}
	le := binary.LittleEndian
	le.PutUint16(head[8:], uint16(edge))
	le.PutUint16(head[10:], uint16(edge))
	le.PutUint32(head[12:], uint32(len(data)))
	le.PutUint32(head[16:], uint32(buf.Len()))
	le.PutUint32(head[20:], crc32.ChecksumIEEE(head[:20]))
	wire := append(head, buf.Bytes()...)
	item := img.TileUploadInput{TileDescriptor: img.TileDescriptor{Format: format, Hash: sum(data), Width: edge, Height: edge}, Size: len(wire)}
	take := func(r creativeops.Receipt, e error) img.TileResult {
		b.t.Helper()
		must(b.t, e)
		var result struct {
			Items []img.TileResult `json:"items"`
		}
		must(b.t, json.Unmarshal(r.Outcome.Response, &result))
		require(b.t, len(result.Items) == 1, "缺上传回执")
		return result.Items[0]
	}
	a := take(b.upload.Create(b.ctx, b.scope, cmd(b.t, obj{"document_id": id, "items": []img.TileUploadInput{item}})))
	if a.TileID != "" {
		return a.TileID
	}
	require(b.t, a.Part != nil && a.UploadID != "", "缺分片授权")
	part, err := url.Parse(a.Part.URL)
	must(b.t, err)
	must(b.t, b.upload.Media.WriteLocalPart(b.ctx, part.Query().Get("token"), bytes.NewReader(wire)))
	done := take(b.upload.Complete(b.ctx, b.scope, cmd(b.t, img.CompleteRequest{IDs: []string{a.UploadID}})))
	require(b.t, done.TileID != "", "缺完成凭据")
	return done.TileID
}

func (b *bench) root(id, name, format string) string {
	b.t.Helper()
	require(b.t, b.Samples != "", "冷读阶段不能使用本地输入")
	pix := pngPixels(b.t, filepath.Join(b.Samples, name+".png"))
	channels := 4
	if format == "r8" {
		channels = 1
	}
	const edge = 512
	m := img.ManifestInput{DocumentID: id, Edge: edge, Bounds: img.Bounds{Width: width, Height: width}, Format: format}
	for ty := range 2 {
		for tx := range 2 {
			raw := make([]byte, edge*edge*channels)
			for y := range edge {
				for x := range edge {
					src := ((ty*edge+y)*width + tx*edge + x) * 4
					dst := (y*edge + x) * channels
					copy(raw[dst:dst+channels], pix[src:src+channels])
				}
			}
			tileID := b.tile(id, format, edge, raw)
			m.Put = append(m.Put, img.Slot{Coordinate: img.Coordinate{X: tx, Y: ty}, TileID: tileID})
		}
	}
	root, err := img.CreateManifest(b.ctx, b.scope, m)
	must(b.t, err)
	return root
}

func (b *bench) openTile(id, format string, edge int) []byte {
	tickets, err := b.upload.Media.TileTickets(b.ctx, b.scope, []string{id})
	must(b.t, err)
	require(b.t, len(tickets) == 1, "缺少取件凭据")
	u, err := url.Parse(tickets[0].URL)
	must(b.t, err)
	factory := func(a string) store.AccountScope {
		require(b.t, a == account, "取件账号错误")
		return b.scope
	}
	stream, _, err := b.upload.Media.OpenTile(b.ctx, factory, id, u.Query().Get("ticket"))
	must(b.t, err)
	wire, err := io.ReadAll(io.LimitReader(stream.Body, 2<<20))
	must(b.t, err)
	must(b.t, stream.Body.Close())
	le := binary.LittleEndian
	channels, code := 4, byte(1)
	if format == "r8" {
		channels, code = 1, 2
	}
	n := edge * edge * channels
	require(b.t, len(wire) > 24 && string(wire[:4]) == "LTI1" && wire[4] == 1 && wire[5] == code && wire[6] == 1 && wire[7] == 0, "非法 LTI1 编码")
	require(b.t, int(le.Uint16(wire[8:])) == edge && int(le.Uint16(wire[10:])) == edge && int(le.Uint32(wire[12:])) == n && int(le.Uint32(wire[16:])) == len(wire)-24 && le.Uint32(wire[20:]) == crc32.ChecksumIEEE(wire[:20]), "瓦片尺寸或 CRC 错误")
	zr, err := zlib.NewReader(bytes.NewReader(wire[24:]))
	must(b.t, err)
	raw, err := io.ReadAll(io.LimitReader(zr, int64(n+1)))
	must(b.t, err)
	must(b.t, zr.Close())
	var hash string
	must(b.t, b.db.QueryRowContext(b.ctx, "SELECT tile_hash FROM creative_image_tiles WHERE account_id=$1 AND id=$2", account, id).Scan(&hash))
	require(b.t, len(raw) == n && sum(raw) == hash, "瓦片原始像素摘要不一致")
	// 冷读取得的不可变原始 LTI1 仅作浏览器回放，不参与下一阶段的文档读取。
	root := filepath.Join(b.Reports, "tiles")
	must(b.t, os.MkdirAll(root, 0700))
	must(b.t, os.WriteFile(filepath.Join(root, id+".lti1"), wire, 0600))
	return raw
}

func (b *bench) fetch(man img.Manifest) []byte {
	require(b.t, man.Edge == 512 && man.Bounds == (img.Bounds{Width: width, Height: width}) && len(man.Tiles) == 4, "本次构造样片有面缺失")
	channels := 4
	if man.Format == "r8" {
		channels = 1
	}
	frame := make([]byte, width*width*channels)
	seen := map[img.Coordinate]bool{}
	for _, slot := range man.Tiles {
		require(b.t, !seen[slot.Coordinate] && slot.X >= 0 && slot.Y >= 0 && slot.X < 2 && slot.Y < 2, "重复或越界")
		seen[slot.Coordinate] = true
		data := b.openTile(slot.TileID, man.Format, man.Edge)
		stride := man.Edge * channels
		for y := range man.Edge {
			off := ((slot.Y*man.Edge+y)*width + slot.X*man.Edge) * channels
			copy(frame[off:off+stride], data[y*stride:(y+1)*stride])
		}
	}
	return frame
}
