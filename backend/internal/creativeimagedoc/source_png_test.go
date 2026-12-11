package creativeimagedoc

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/png"
	"testing"
)

func pngChunk(kind string, body []byte) []byte {
	chunk := make([]byte, len(body)+12)
	binary.BigEndian.PutUint32(chunk, uint32(len(body)))
	copy(chunk[4:], kind)
	copy(chunk[8:], body)
	binary.BigEndian.PutUint32(chunk[len(chunk)-4:], crc32.ChecksumIEEE(chunk[4:len(chunk)-4]))
	return chunk
}

func pngZlib(t *testing.T, data []byte) []byte {
	t.Helper()
	var out bytes.Buffer
	zw := zlib.NewWriter(&out)
	if _, err := zw.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func pngHeader(w, h int) []byte {
	hdr := []byte{0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0}
	binary.BigEndian.PutUint32(hdr, uint32(w))
	binary.BigEndian.PutUint32(hdr[4:], uint32(h))
	return append([]byte("\x89PNG\r\n\x1a\n"), pngChunk("IHDR", hdr)...)
}

func TestPNGStripsMatchStandardDecoder(t *testing.T) {
	const w, h = 17, 1027
	rows := make([]byte, (1+w*4)*h)
	for y := range h {
		row := rows[y*(1+w*4):][:1+w*4]
		row[0] = byte(y % 5)
		for i := 1; i < len(row); i++ {
			row[i] = byte((i+y)*(i+19) ^ y)
		}
	}
	wire := pngZlib(t, rows)
	data := bytes.Join([][]byte{pngHeader(w, h), pngChunk("sRGB", []byte{0}), pngChunk("IDAT", wire[:1]),
		pngChunk("IDAT", nil), pngChunk("IDAT", wire[1:]), pngChunk("IEND", nil)}, nil)
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	want, ok := img.(*image.NRGBA)
	if !ok {
		t.Fatalf("unexpected reference type %T", img)
	}
	y := 0
	if err := pngStrips(t.Context(), data, w, h, func(strip *image.NRGBA) error {
		n := strip.Rect.Dy()
		if n != min(sourceEdge, h-y) || !bytes.Equal(strip.Pix[:n*w*4], want.Pix[y*w*4:(y+n)*w*4]) {
			t.Fatalf("incorrect band at row %d", y)
		}
		y += n
		return nil
	}); err != nil || y != h {
		t.Fatal(y, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	if err := pngStrips(ctx, data, w, h, func(*image.NRGBA) error { cancel(); return nil }); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestPNGStripsRejectInvalidOrUnsupported(t *testing.T) {
	header, end := pngHeader(1, 1), pngChunk("IEND", nil)
	row := []byte{0, 1, 2, 3, 4}
	wire := pngZlib(t, row)
	idat := pngChunk("IDAT", wire)
	crc := bytes.Clone(idat)
	crc[len(crc)-1] ^= 1
	badAdler := bytes.Clone(wire)
	badAdler[len(badAdler)-1] ^= 1
	cases := map[string][][]byte{
		"bad chunk CRC":        {crc, end},
		"missing IEND":         {idat},
		"missing IDAT":         {end},
		"trailing chunk bytes": {idat, end, {1}},
		"bad Adler checksum":   {pngChunk("IDAT", badAdler), end},
		"second zlib stream":   {idat, idat, end},
		"extra raster row":     {pngChunk("IDAT", pngZlib(t, append(row, row...))), end},
		"incomplete row":       {pngChunk("IDAT", pngZlib(t, row[:4])), end},
		"unknown filter":       {pngChunk("IDAT", pngZlib(t, []byte{5, 0, 0, 0, 0})), end},
		"nonconsecutive IDAT":  {idat, pngChunk("tEXt", nil), idat, end},
		"animation":            {pngChunk("acTL", nil), idat, end},
		"color profile":        {pngChunk("iCCP", nil), idat, end},
		"orientation":          {pngChunk("eXIf", nil), idat, end},
	}
	for name, chunks := range cases {
		t.Run(name, func(t *testing.T) {
			data := append(bytes.Clone(header), bytes.Join(chunks, nil)...)
			if err := pngStrips(t.Context(), data, 1, 1, func(*image.NRGBA) error { return nil }); err == nil {
				t.Fatal("unexpectedly accepted")
			}
		})
	}
}
