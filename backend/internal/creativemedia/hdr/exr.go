package hdr

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"io"
	"math"
	"strings"
)

type channel struct {
	index, size int
}

type header struct {
	metadata
	channels    []channel
	compression byte
	minY        int
	stride      int
}

var le = binary.LittleEndian

func (h *header) parseChannels(b []byte) error {
	seen := map[string]bool{}
	for len(b) > 1 {
		i := bytes.IndexByte(b, 0)
		if i < 1 || i > 255 || len(b) < i+17 || len(seen) >= 16 {
			return errFormat
		}
		name := string(b[:i])
		b = b[i+1:]
		kind := le.Uint32(b)
		if seen[name] || (kind != 1 && kind != 2) || le.Uint32(b[8:]) != 1 || le.Uint32(b[12:]) != 1 {
			return errFormat
		}
		// The browser decoder selects a single sample type for the scanline.
		if len(h.channels) > 0 && h.channels[0].size != int(kind)*2 {
			return errors.New("请将 EXR 的所有通道统一为 HALF 或统一为 FLOAT 后重新导出")
		}
		seen[name] = true
		size := int(kind) * 2
		c := -1
		if len(name) == 1 {
			c = strings.IndexByte("RGB", name[0])
		}
		h.channels = append(h.channels, channel{c, size})
		h.stride += size
		b = b[16:]
	}
	if len(b) != 1 || b[0] != 0 || !seen["R"] || !seen["G"] || !seen["B"] {
		return errFormat
	}
	return nil
}

func (h *header) attribute(name, kind string, b []byte) error {
	switch name {
	case "channels":
		if kind != "chlist" {
			return errFormat
		}
		return h.parseChannels(b)
	case "compression":
		if kind != "compression" || len(b) != 1 || b[0] > 3 {
			return ErrCompression
		}
		h.compression = b[0]
	case "dataWindow":
		if kind != "box2i" || len(b) != 16 {
			return errFormat
		}
		h.minY = int(int32(le.Uint32(b[4:])))
		h.width = int(int32(le.Uint32(b[8:]))) - int(int32(le.Uint32(b))) + 1
		h.height = int(int32(le.Uint32(b[12:]))) - h.minY + 1
		if !h.validSize() {
			return ErrDimensions
		}
	case "lineOrder":
		if kind != "lineOrder" || len(b) != 1 || b[0] != 0 {
			return errFormat
		}
	case "chromaticities":
		if kind != "chromaticities" || len(b) != 32 {
			return errFormat
		}
		h.primaries = new([8]float64)
		for i := range h.primaries {
			v := float64(math.Float32frombits(le.Uint32(b[4*i:])))
			if math.IsInf(v, 0) || math.IsNaN(v) {
				return errFormat
			}
			h.primaries[i] = v
		}
	case "tiles":
		return errFormat
	}
	return nil
}

func exrHeader(s stream) (header, error) {
	h := header{metadata: metadata{format: "exr"}}
	var magic [8]byte
	if _, err := io.ReadFull(s, magic[:]); err != nil {
		return h, errFormat
	}
	// Version 2 with optional long names. No tiled, deep or multipart data.
	if le.Uint32(magic[4:])&^0x400 != 2 {
		return h, errors.New("只支持单部件扫描线 EXR，请关闭 tiled、deep 和 multipart")
	}
	seen := map[string]bool{}
	for {
		key, err := s.ReadSlice(0)
		if err != nil || len(key) > 256 {
			return h, errFormat
		}
		if len(key) == 1 {
			break
		}
		name := string(key[:len(key)-1])
		if seen[name] || len(seen) >= 1024 {
			return h, errFormat
		}
		seen[name] = true
		typ, err := s.ReadSlice(0)
		if err != nil || len(typ) < 2 || len(typ) > 256 {
			return h, errFormat
		}
		kind := string(typ[:len(typ)-1])
		var size [4]byte
		if _, err := io.ReadFull(s, size[:]); err != nil {
			return h, errFormat
		}
		n := int64(le.Uint32(size[:]))
		if s.offset()+n > 1<<20 {
			return h, errFormat
		}
		b := make([]byte, n)
		if _, err := io.ReadFull(s, b); err != nil {
			return h, errFormat
		}
		if err := h.attribute(name, kind, b); err != nil {
			return h, err
		}
	}
	if !seen["compression"] || !seen["channels"] || !seen["dataWindow"] || !seen["lineOrder"] {
		return h, errFormat
	}
	return h, nil
}

func decodeEXR(s stream, emit scanline) error {
	h, err := exrHeader(s)
	if err != nil {
		return err
	}
	lines := 1
	if h.compression == 3 {
		lines = 16
	}
	table := make([]byte, 8*((h.height+lines-1)/lines))
	if _, err := io.ReadFull(s, table); err != nil {
		return errFormat
	}
	row := make([]pixel, h.width)
	lineBytes := h.width * h.stride
	buf := make([]byte, min(lines, h.height)*lineBytes)
	var tmp []byte
	if h.compression != 0 {
		tmp = make([]byte, len(buf)+1)
	}
	for y := 0; y < h.height; y += lines {
		// Blocks are contiguous, in increasing Y order. A bogus offset can
		// never seek backwards, skip bytes or determine allocation size.
		if le.Uint64(table) != uint64(s.offset()) {
			return errFormat
		}
		table = table[8:]
		var chunk [8]byte
		if _, err := io.ReadFull(s, chunk[:]); err != nil || int(int32(le.Uint32(chunk[:]))) != h.minY+y {
			return errFormat
		}
		n := int(le.Uint32(chunk[4:]))
		count := min(lines, h.height-y)
		raw := buf[:lineBytes*count]
		if n <= 0 || n > len(raw) {
			return errFormat
		}
		if _, err := io.ReadFull(s, raw[:n]); err != nil {
			return errFormat
		}
		// OpenEXR writes the raw block whenever compression would not shrink it.
		if n < len(raw) {
			if err := unpack(raw, n, tmp, h.compression); err != nil {
				return err
			}
		}
		for j := range count {
			if err := h.readRow(raw[:lineBytes], row); err != nil {
				return err
			}
			raw = raw[lineBytes:]
			if err := emit(h.metadata, y+j, row); err != nil {
				return err
			}
		}
	}
	return nil
}

func (h *header) readRow(raw []byte, row []pixel) error {
	for _, ch := range h.channels {
		for x := range row {
			var v float32
			if ch.size == 2 {
				v = half(le.Uint16(raw))
			} else {
				v = math.Float32frombits(le.Uint32(raw))
			}
			if math.IsInf(float64(v), 0) || math.IsNaN(float64(v)) {
				return ErrNonfinite
			}
			if ch.index >= 0 {
				row[x][ch.index] = v
			}
			raw = raw[ch.size:]
		}
	}
	return nil
}

func unpack(raw []byte, n int, tmp []byte, compression byte) error {
	switch compression {
	case 1:
		if err := exrRLE(raw[:n], tmp[:len(raw)]); err != nil {
			return err
		}
	case 2, 3:
		src := bytes.NewReader(raw[:n])
		z, err := zlib.NewReader(src)
		if err != nil {
			return errFormat
		}
		// Request one extra byte so even an exact-size block must reach EOF
		// and pass the zlib checksum before it is accepted.
		got, err := io.ReadFull(io.LimitReader(z, int64(len(raw)+1)), tmp[:len(raw)+1])
		closeErr := z.Close()
		if got != len(raw) || err != io.ErrUnexpectedEOF || closeErr != nil || src.Len() != 0 {
			return errFormat
		}
	default:
		return errFormat
	}
	for i := 1; i < len(raw); i++ {
		tmp[i] += tmp[i-1] - 128
	}
	for i := 0; i < len(raw)/2; i++ {
		raw[2*i], raw[2*i+1] = tmp[i], tmp[i+len(raw)/2]
	}
	return nil
}

func exrRLE(src, dst []byte) error {
	for len(src) > 0 {
		code := int(int8(src[0]))
		src = src[1:]
		if code < 0 {
			n := -code
			if len(src) < n || len(dst) < n {
				return errFormat
			}
			copy(dst, src[:n])
			src, dst = src[n:], dst[n:]
		} else {
			n := code + 1
			if len(src) == 0 || len(dst) < n {
				return errFormat
			}
			for i := range n {
				dst[i] = src[0]
			}
			src, dst = src[1:], dst[n:]
		}
	}
	if len(dst) != 0 {
		return errFormat
	}
	return nil
}

func half(v uint16) float32 {
	exp := v >> 10 & 31
	sign := uint32(v&0x8000) << 16
	mant := uint32(v & 1023)
	if exp == 0 {
		return math.Float32frombits(sign | math.Float32bits(float32(mant)*(1.0/(1<<24))))
	}
	if exp == 31 {
		return math.Float32frombits(sign | 0x7f800000 | mant<<13)
	}
	return math.Float32frombits(sign | (uint32(exp)+112)<<23 | mant<<13)
}
