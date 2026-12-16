// Package hdr reads the scanline subset of Radiance and OpenEXR used for
// environment maps. Decoded rows never outlive the callback.
package hdr

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"math"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
)

type pixel [3]float32
type metadata struct {
	width, height int
	format        string
	primaries     *[8]float64
}

type scanline func(metadata, int, []pixel) error

var (
	ErrCompression = errors.New("请将 EXR 另存为 NONE、RLE、ZIPS 或 ZIP 压缩")
	errFormat      = errors.New("文件损坏或格式不支持，请重新导出 RGBE 或扫描线 EXR")
	ErrDimensions  = errors.New("全景尺寸须在 8192×4096 以内，宽高比须为 1.5 至 2.5")
	ErrNonfinite   = errors.New("含 NaN 或无穷值，请清理非有限像素后重新导出")
	ErrSpace       = errors.New("请先转换为线性 sRGB 再上传")
)

func (m *metadata) validSize() bool {
	return m.width > 0 && m.width <= creativecontent.MaxHDRIWidth && m.height > 0 && m.height <= creativecontent.MaxHDRIHeight && 2*m.width >= 3*m.height && 2*m.width <= 5*m.height
}

func (m *metadata) space(declared string) (string, error) {
	if declared == "linear_srgb" {
		return "declared", nil
	}
	if declared != "" {
		return "", ErrSpace
	}
	if m.primaries == nil {
		return "assumed", nil
	}
	for i, v := range [8]float64{.64, .33, .30, .60, .15, .06, .3127, .329} {
		if !(math.Abs(m.primaries[i]-v) <= .001) {
			return "", ErrSpace
		}
	}
	return "metadata", nil
}

// Mime returns the container suggested by the magic bytes, or "".
func Mime(b []byte) string {
	switch {
	case bytes.HasPrefix(b, []byte("#?RADIANCE")), bytes.HasPrefix(b, []byte("#?RGBE")):
		return "image/vnd.radiance"
	case bytes.HasPrefix(b, []byte{0x76, 0x2f, 0x31, 1}):
		return "image/x-exr"
	}
	return ""
}

type stream struct {
	*bufio.Reader
	limit *io.LimitedReader
}

func (s stream) offset() int64 {
	return creativecontent.MaxHDRIBytes + 1 - s.limit.N - int64(s.Buffered())
}

func decode(r io.Reader, emit scanline) error {
	limit := &io.LimitedReader{R: r, N: creativecontent.MaxHDRIBytes + 1}
	s := stream{bufio.NewReader(limit), limit}
	b, _ := s.Peek(10)
	var err error
	switch Mime(b) {
	case "image/vnd.radiance":
		err = decodeRGBE(s, emit)
	case "image/x-exr":
		err = decodeEXR(s, emit)
	default:
		return errFormat
	}
	if err != nil {
		return err
	}
	if _, err = s.ReadByte(); err != io.EOF || limit.N == 0 {
		return errFormat
	}
	return nil
}

// Result describes the original, with a separate tone-mapped PNG preview.
type Result struct {
	Width, Height       int
	Format, SpaceSource string
	MaxLuminance        float64
	Clamped             bool
	Preview             []byte
}

func luminance(r, g, b float64) float64 { return .2126*r + .7152*g + .0722*b }

// Inspect measures unclipped linear luminance and builds the preview in one pass.
func Inspect(ctx context.Context, r io.Reader, declared string) (Result, error) {
	var out Result
	var p preview
	var logSum float64
	err := decode(r, func(m metadata, y int, row []pixel) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if y == 0 {
			source, err := m.space(declared)
			if err != nil {
				return err
			}
			out = Result{Width: m.width, Height: m.height, Format: m.format, SpaceSource: source}
			p = newPreview(m)
		}
		for x, px := range row {
			raw := luminance(float64(px[0]), float64(px[1]), float64(px[2]))
			out.MaxLuminance = max(out.MaxLuminance, raw)
			for i, v := range px {
				if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
					return ErrNonfinite
				}
				if v < 0 || v > creativecontent.HDRIClamp {
					out.Clamped = true
					px[i] = min(max(v, 0), creativecontent.HDRIClamp)
				}
			}
			logSum += math.Log(1e-6 + luminance(float64(px[0]), float64(px[1]), float64(px[2])))
			p.add(x, y, px)
		}
		return nil
	})
	if err != nil {
		return Result{}, err
	}
	out.Preview, err = p.png(.18 / math.Exp(logSum/float64(out.Width*out.Height)))
	return out, err
}
