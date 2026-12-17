package creativeimagedoc

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/draw"
	_ "image/jpeg" // register JPEG headers for image.DecodeConfig
	"image/png"
	"io"
	"os/exec"
	"slices"
	"time"

	"golang.org/x/image/webp"
)

const (
	sourceEdge      = 512
	maxSourceWire   = 128 << 20
	maxRasterPixels = 16 << 20
)

var errSourceFallback = errors.New("use client pixel tiles")

// An absent accelerator must never disable editing or change the pixel model.
func SourceFormats() []string {
	if len(sourceSlot) != 0 {
		return []string{}
	}
	formats := []string{"image/png", "image/webp"}
	if _, err := exec.LookPath("djpeg"); err == nil {
		formats = append(formats, "image/jpeg")
	}
	return formats
}

type sourceTile struct {
	TileDescriptor
	wire []byte
}

// Reuse each worker's scratch across the entire import. Only the finished
// immutable compressed bytes survive the band, until the pixel digest matches.
type sourceEncoder struct {
	raw    []byte
	out    bytes.Buffer
	writer *zlib.Writer
}

func (e *sourceEncoder) wire(raw []byte, w, h int) ([]byte, error) {
	return e.encode(raw, w, h, 1)
}

func (e *sourceEncoder) encode(raw []byte, w, h int, code byte) ([]byte, error) {
	e.out.Reset()
	var header [tileHeaderSize]byte
	e.out.Write(header[:])
	if e.writer == nil {
		e.writer = zlib.NewWriter(&e.out)
	} else {
		e.writer.Reset(&e.out)
	}
	if _, err := e.writer.Write(raw); err != nil {
		return nil, err
	}
	if err := e.writer.Close(); err != nil {
		return nil, err
	}
	wire := bytes.Clone(e.out.Bytes())
	copy(wire, "LTI1")
	wire[4], wire[5], wire[6] = 1, code, 1
	le := binary.LittleEndian
	le.PutUint16(wire[8:], uint16(w))
	le.PutUint16(wire[10:], uint16(h))
	le.PutUint32(wire[12:], uint32(len(raw)))
	le.PutUint32(wire[16:], uint32(len(wire)-tileHeaderSize))
	le.PutUint32(wire[20:], crc32.ChecksumIEEE(wire[:20]))
	return wire, nil
}

// Go's JPEG chroma reconstruction can differ from the browser's. Decode
// libjpeg-turbo's exact P6 stream one strip at a time. Never trust output
// dimensions or a successful exit alone to establish pixel equivalence.
func jpegStrips(ctx context.Context, data []byte, w, h int, consume func(*image.NRGBA) error) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "djpeg", "-strict", "-maxscans", "100", "-maxmemory", "131072", "-rgb", "-dct", "int", "-pnm")
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	err = readPPM(out, w, h, consume)
	if err != nil {
		cancel()
	}
	return errors.Join(err, cmd.Wait())
}

func readPPM(r io.Reader, w, h int, consume func(*image.NRGBA) error) error {
	magic := fmt.Sprintf("P6\n%d %d\n255\n", w, h)
	header := make([]byte, len(magic))
	if _, err := io.ReadFull(r, header); err != nil || string(header) != magic {
		return errSourceFallback
	}
	row := make([]byte, w*3)
	strip := image.NewNRGBA(image.Rect(0, 0, w, min(h, sourceEdge)))
	for y := 0; y < h; y += sourceEdge {
		strip.Rect.Max.Y = min(h-y, sourceEdge)
		for j := 0; j < strip.Rect.Dy(); j++ {
			if _, err := io.ReadFull(r, row); err != nil {
				return err
			}
			dst := strip.Pix[j*strip.Stride : (j+1)*strip.Stride]
			for x := 0; x < w; x++ {
				dst[4*x], dst[4*x+1], dst[4*x+2], dst[4*x+3] = row[3*x], row[3*x+1], row[3*x+2], 255
			}
		}
		if err := consume(strip); err != nil {
			return err
		}
	}
	if n, err := io.ReadFull(r, row[:1]); n != 0 || err != io.EOF {
		return errSourceFallback
	}
	return nil
}

func decodeStrips(ctx context.Context, data []byte, c image.Config, format string, consume func(*image.NRGBA) error) error {
	if format == "jpeg" {
		return jpegStrips(ctx, data, c.Width, c.Height, consume)
	}
	// Only the narrow RGBA8 PNG path can decode large non-JPEGs in bounded bands.
	if c.Width*c.Height > maxRasterPixels {
		if format == "png" {
			return pngStrips(ctx, data, c.Width, c.Height, consume)
		}
		return errSourceFallback
	}
	var img image.Image
	var err error
	switch format {
	case "png":
		img, err = png.Decode(bytes.NewReader(data))
	case "webp":
		img, err = webp.Decode(bytes.NewReader(data))
	default:
		return errSourceFallback
	}
	if err != nil || img.Bounds() != image.Rect(0, 0, c.Width, c.Height) {
		return errSourceFallback
	}
	for y := 0; y < c.Height; y += sourceEdge {
		strip := image.NewNRGBA(image.Rect(0, 0, c.Width, min(c.Height-y, sourceEdge)))
		draw.Draw(strip, strip.Bounds(), img, image.Pt(0, y), draw.Src)
		if err := consume(strip); err != nil {
			return err
		}
	}
	return nil
}

func (e *sourceEncoder) tile(strip *image.NRGBA, x int) (sourceTile, error) {
	w, h := min(sourceEdge, strip.Rect.Dx()-x), strip.Rect.Dy()
	e.raw = slices.Grow(e.raw[:0], w*h*4)[:w*h*4]
	for y := 0; y < h; y++ {
		start := y*strip.Stride + x*4
		copy(e.raw[y*w*4:], strip.Pix[start:start+w*4])
	}
	for a := 3; a < len(e.raw); a += 4 {
		if e.raw[a] == 0 {
			continue
		}
		wire, err := e.wire(e.raw, w, h)
		return sourceTile{TileDescriptor{fmt.Sprintf("%x", sha256.Sum256(e.raw)), "rgba8", w, h}, wire}, err
	}
	return sourceTile{}, nil
}

func encodeStrip(ctx context.Context, strip *image.NRGBA, workers []sourceEncoder) ([]sourceTile, error) {
	tiles := make([]sourceTile, (strip.Rect.Dx()+sourceEdge-1)/sourceEdge)
	count := min(len(tiles), len(workers))
	err := runTileBatch(ctx, count, func(worker int) error {
		for i := worker; i < len(tiles); i += count {
			if err := ctx.Err(); err != nil {
				return err
			}
			tile, err := workers[worker].tile(strip, i*sourceEdge)
			if err != nil {
				return err
			}
			tiles[i] = tile
		}
		return nil
	})
	return tiles, err
}

// Verify the entire ordered sparse raster before reserving any quota.
// A rotated EXIF source, a color conversion, or one changed hidden RGB
// channel must take the normal upload path without staging a single tile.
func decodeSource(ctx context.Context, data []byte, want string) ([]sourceTile, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || !validDimensions(cfg.Width, cfg.Height) {
		return nil, errSourceFallback
	}
	digest := sha256.New()
	_, _ = fmt.Fprintf(digest, "%dx%d\n", cfg.Width, cfg.Height)
	ty, total := 0, 0
	seen := map[TileDescriptor]bool{}
	var tiles []sourceTile
	var workers [tileBatchConcurrency]sourceEncoder
	err = decodeStrips(ctx, data, cfg, format, func(strip *image.NRGBA) error {
		batch, err := encodeStrip(ctx, strip, workers[:])
		if err != nil {
			return err
		}
		for tx, t := range batch {
			if t.wire == nil {
				continue
			}
			_, _ = fmt.Fprintf(digest, "%d,%d:%s\n", tx, ty, t.Hash)
			if seen[t.TileDescriptor] {
				continue
			}
			seen[t.TileDescriptor] = true
			total += len(t.wire)
			if total > maxSourceWire {
				return errSourceFallback
			}
			tiles = append(tiles, t)
		}
		ty++
		return nil
	})
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil || fmt.Sprintf("%x", digest.Sum(nil)) != want {
		return nil, errSourceFallback
	}
	return tiles, nil
}
