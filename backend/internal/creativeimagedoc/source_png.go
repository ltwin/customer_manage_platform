package creativeimagedoc

import (
	"bufio"
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"hash/crc32"
	"image"
	"io"
)

// Only direct 8-bit samples with no interlacing or palette. A transparency
// key (tRNS) would change the expansion rules and is rejected by pngData.
func pngBytesPerPixel(data []byte, w, h int) int {
	if len(data) < 33 || string(data[:8]) != "\x89PNG\r\n\x1a\n" || binary.BigEndian.Uint32(data[8:]) != 13 ||
		string(data[12:16]) != "IHDR" || binary.BigEndian.Uint32(data[16:]) != uint32(w) ||
		binary.BigEndian.Uint32(data[20:]) != uint32(h) || data[24] != 8 || data[26] != 0 || data[27] != 0 || data[28] != 0 ||
		crc32.ChecksumIEEE(data[12:29]) != binary.BigEndian.Uint32(data[29:]) {
		return 0
	}
	switch data[25] {
	case 0:
		return 1 // grayscale
	case 2:
		return 3 // RGB
	case 4:
		return 2 // grayscale and alpha
	case 6:
		return 4 // RGBA
	default:
		return 0
	}
}

// Keep the compressed IDAT spans in place and inflate one row at a time.
func pngData(data []byte) (*bufio.Reader, error) {
	var spans []io.Reader
	data = data[33:]
	ended := false
	// Bound per-chunk work and bookkeeping for inputs with tiny or empty chunks.
	for i := 0; i < 8192 && len(data) >= 12; i++ {
		n := binary.BigEndian.Uint32(data)
		if uint64(n) > uint64(len(data)-12) {
			return nil, errSourceFallback
		}
		body := data[8 : 8+n]
		kind := string(data[4:8])
		if crc32.ChecksumIEEE(data[4:8+n]) != binary.BigEndian.Uint32(data[8+n:]) {
			return nil, errSourceFallback
		}
		data = data[12+n:]
		switch kind {
		case "IDAT":
			if ended {
				return nil, errSourceFallback
			}
			spans = append(spans, bytes.NewReader(body))
		case "IEND":
			if n != 0 || len(data) != 0 || len(spans) == 0 {
				return nil, errSourceFallback
			}
			return bufio.NewReader(io.MultiReader(spans...)), nil
		default:
			if !plainPNGMetadata(kind, body) {
				return nil, errSourceFallback
			}
			ended = len(spans) != 0
		}
	}
	return nil, errSourceFallback
}

func plainPNGMetadata(kind string, body []byte) bool {
	switch kind {
	case "sRGB":
		return len(body) == 1 && body[0] <= 3
	case "gAMA":
		return len(body) == 4 && binary.BigEndian.Uint32(body) == 45455
	case "cHRM":
		srgb := [...]uint32{31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000}
		if len(body) != 4*len(srgb) {
			return false
		}
		for i, coordinate := range srgb {
			if binary.BigEndian.Uint32(body[4*i:]) != coordinate {
				return false
			}
		}
		return true
	case "pHYs", "tEXt", "iTXt", "zTXt", "tIME":
		return true
	default:
		return false
	}
}

func pngStrips(ctx context.Context, data []byte, w, h int, consume func(*image.NRGBA) error) error {
	bpp := pngBytesPerPixel(data, w, h)
	if bpp == 0 {
		return errSourceFallback
	}
	input, err := pngData(data)
	if err != nil {
		return err
	}
	zr, err := zlib.NewReader(input)
	if err != nil {
		return err
	}
	defer func() { _ = zr.Close() }()
	strip := image.NewNRGBA(image.Rect(0, 0, w, min(sourceEdge, h)))
	// Filters reference the preceding *encoded-layout* row, even across bands.
	// Keep both rows separate from the expanded, straight-alpha output.
	row, prev := make([]byte, w*bpp+1), make([]byte, w*bpp+1)
	for top := 0; top < h; top += sourceEdge {
		if err := ctx.Err(); err != nil {
			return err
		}
		strip.Rect.Max.Y = min(sourceEdge, h-top)
		for y := 0; y < strip.Rect.Dy(); y++ {
			if _, err := io.ReadFull(zr, row); err != nil {
				return err
			}
			if err := unfilterPNG(row[0], row[1:], prev[1:], bpp); err != nil {
				return err
			}
			expandPNGRow(strip.Pix[y*strip.Stride:(y+1)*strip.Stride], row[1:], bpp)
			row, prev = prev, row
		}
		if err := consume(strip); err != nil {
			return err
		}
	}
	// Force the Adler checksum and reject extra raster bytes or compressed streams.
	if n, err := io.ReadFull(zr, row[:1]); n != 0 || err != io.EOF {
		return errSourceFallback
	}
	if _, err := input.ReadByte(); err != io.EOF {
		return errSourceFallback
	}
	return nil
}

func expandPNGRow(dst, src []byte, bpp int) {
	if bpp == 4 {
		copy(dst, src)
		return
	}
	for i, j := 0, 0; i < len(src); i, j = i+bpp, j+4 {
		switch bpp {
		case 1:
			dst[j], dst[j+1], dst[j+2], dst[j+3] = src[i], src[i], src[i], 255
		case 2:
			dst[j], dst[j+1], dst[j+2], dst[j+3] = src[i], src[i], src[i], src[i+1]
		case 3:
			dst[j], dst[j+1], dst[j+2], dst[j+3] = src[i], src[i+1], src[i+2], 255
		}
	}
}

func unfilterPNG(filter byte, row, prev []byte, bpp int) error {
	switch filter {
	case 0:
	case 1:
		for i := bpp; i < len(row); i++ {
			row[i] += row[i-bpp]
		}
	case 2:
		for i := range row {
			row[i] += prev[i]
		}
	case 3:
		for i := range bpp {
			row[i] += prev[i] / 2
		}
		for i := bpp; i < len(row); i++ {
			row[i] += byte((int(row[i-bpp]) + int(prev[i])) / 2)
		}
	case 4:
		for i := range bpp {
			row[i] += prev[i]
		}
		for i := bpp; i < len(row); i++ {
			row[i] += paethChannel(row[i-bpp], prev[i], prev[i-bpp])
		}
	default:
		return errSourceFallback
	}
	return nil
}

func paethChannel(left, above, corner byte) byte {
	a, b, c := int(left), int(above), int(corner)
	p := a + b - c
	da, db, dc := absPNG(p-a), absPNG(p-b), absPNG(p-c)
	if da <= db && da <= dc {
		return left
	}
	if db <= dc {
		return above
	}
	return corner
}

func absPNG(v int) int {
	return max(v, -v)
}
