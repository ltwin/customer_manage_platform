package hdr

import (
	"errors"
	"io"
	"math"
	"strconv"
	"strings"
)

func rgbeHeader(s stream) (metadata, error) {
	m := metadata{format: "hdr"}
	format := false
	for i := 0; ; i++ {
		b, err := s.ReadSlice('\n')
		if err != nil || s.offset() > 65536 {
			return m, errFormat
		}
		line := strings.TrimSpace(string(b))
		if i == 0 {
			if line != "#?RADIANCE" && line != "#?RGBE" {
				return m, errFormat
			}
			continue
		}
		if line == "" {
			break
		}
		k, v, _ := strings.Cut(line, "=")
		switch k {
		case "FORMAT":
			if format || v != "32-bit_rle_rgbe" {
				return m, errors.New("仅支持 Radiance RGBE，请将 XYZE 转为线性 sRGB 的 RGBE")
			}
			format = true
		case "PRIMARIES":
			if err := m.parsePrimaries(v); err != nil {
				return m, err
			}
		}
	}
	b, err := s.ReadSlice('\n')
	parts := strings.Fields(string(b))
	if !format || err != nil || len(parts) != 4 || parts[0] != "-Y" || parts[2] != "+X" {
		return m, errFormat
	}
	m.height, _ = strconv.Atoi(parts[1])
	m.width, _ = strconv.Atoi(parts[3])
	if !m.validSize() {
		return m, ErrDimensions
	}
	return m, nil
}

func (m *metadata) parsePrimaries(v string) error {
	fields := strings.Fields(v)
	if m.primaries != nil || len(fields) != 8 {
		return errFormat
	}
	m.primaries = new([8]float64)
	for i, f := range fields {
		value, err := strconv.ParseFloat(f, 64)
		if err != nil || math.IsInf(value, 0) || math.IsNaN(value) {
			return errFormat
		}
		m.primaries[i] = value
	}
	return nil
}

func decodeRGBE(s stream, emit scanline) error {
	m, err := rgbeHeader(s)
	if err != nil {
		return err
	}
	w := m.width
	head, err := s.Peek(4)
	if err != nil {
		return errFormat
	}
	rle := w >= 8 && head[0] == 2 && head[1] == 2 && head[2] < 128
	raw := make([]byte, w*4)
	row := make([]pixel, w)
	for y := 0; y < m.height; y++ {
		if rle {
			var marker [4]byte
			if _, err := io.ReadFull(s, marker[:]); err != nil || marker != [4]byte{2, 2, byte(w >> 8), byte(w)} {
				return errFormat
			}
			for i := 0; i < 4; i++ {
				if err := readPlane(s, raw[i*w:(i+1)*w]); err != nil {
					return err
				}
			}
		} else if _, err := io.ReadFull(s, raw); err != nil {
			return errFormat
		}
		for x := range row {
			start, stride := 4*x, 1
			if rle {
				start, stride = x, w
			}
			// Match the HDRLoader normalization used by the viewport.
			scale := math.Ldexp(1, int(raw[start+3*stride])-128) / 255
			for c := range row[x] {
				row[x][c] = float32(float64(raw[start+c*stride]) * scale)
			}
		}
		if err := emit(m, y, row); err != nil {
			return err
		}
	}
	return nil
}

func readPlane(s stream, dst []byte) error {
	for len(dst) > 0 {
		code, err := s.ReadByte()
		if err != nil || code == 0 {
			return errFormat
		}
		n := int(code)
		if code > 128 {
			n -= 128
			value, err := s.ReadByte()
			if err != nil || n > len(dst) {
				return errFormat
			}
			for i := range n {
				dst[i] = value
			}
		} else {
			if n > len(dst) {
				return errFormat
			}
			if _, err := io.ReadFull(s, dst[:n]); err != nil {
				return errFormat
			}
		}
		dst = dst[n:]
	}
	return nil
}
