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

func sourceWire(raw []byte, w, h int) ([]byte, error) {
	var b bytes.Buffer
	b.Write(make([]byte, tileHeaderSize))
	zw := zlib.NewWriter(&b)
	if _, err := zw.Write(raw); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	wire := b.Bytes()
	copy(wire, "LTI1")
	wire[4], wire[5], wire[6] = 1, 1, 1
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
	// The PNG and WebP decoders allocate a whole raster, unlike the JPEG pipe.
	if c.Width*c.Height > maxRasterPixels {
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

func encodeStrip(ctx context.Context, strip *image.NRGBA) ([]sourceTile, error) {
	tiles := make([]sourceTile, (strip.Rect.Dx()+sourceEdge-1)/sourceEdge)
	err := runTileBatch(ctx, len(tiles), func(i int) error {
		x := i * sourceEdge
		w, h := min(sourceEdge, strip.Rect.Dx()-x), strip.Rect.Dy()
		raw := make([]byte, w*h*4)
		for y := 0; y < h; y++ {
			start := y*strip.Stride + x*4
			copy(raw[y*w*4:], strip.Pix[start:start+w*4])
		}
		for a := 3; a < len(raw); a += 4 {
			if raw[a] == 0 {
				continue
			}
			wire, err := sourceWire(raw, w, h)
			tiles[i] = sourceTile{TileDescriptor{fmt.Sprintf("%x", sha256.Sum256(raw)), "rgba8", w, h}, wire}
			return err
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
	err = decodeStrips(ctx, data, cfg, format, func(strip *image.NRGBA) error {
		batch, err := encodeStrip(ctx, strip)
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
