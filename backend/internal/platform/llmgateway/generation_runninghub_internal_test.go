package llmgateway

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/image/webp"
)

func loadTestWebP(t *testing.T, rel string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(rel))
	if err != nil {
		t.Fatalf("read webp fixture %s: %v", rel, err)
	}
	return raw
}

func findTransparentPixel(img image.Image) (int, int, bool) {
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			_, _, _, a := img.At(x, y).RGBA()
			if a == 0 {
				return x, y, true
			}
		}
	}
	return 0, 0, false
}

func isImageOpaque(img image.Image) bool {
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			_, _, _, a := img.At(x, y).RGBA()
			if a != 0xffff {
				return false
			}
		}
	}
	return true
}

func makeSyntheticVP8LHeader(width, height int) []byte {
	var buf bytes.Buffer
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(18)) // 4 ("WEBP") + 8 (chunk hdr) + 6 (padded payload)
	buf.WriteString("WEBP")
	buf.WriteString("VP8L")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(5))
	buf.WriteByte(0x2f)
	bits := uint32(width-1) | (uint32(height-1) << 14)
	_ = binary.Write(&buf, binary.LittleEndian, bits)
	buf.WriteByte(0) // RIFF odd-size padding
	return buf.Bytes()
}

func makeSyntheticVP8XHeader(width, height int) []byte {
	var buf bytes.Buffer
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(22)) // 4 ("WEBP") + 8 (chunk hdr) + 10 (VP8X payload)
	buf.WriteString("WEBP")
	buf.WriteString("VP8X")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(10))
	buf.Write([]byte{0, 0, 0, 0}) // flags
	w := uint32(width - 1)
	h := uint32(height - 1)
	buf.Write([]byte{byte(w), byte(w >> 8), byte(w >> 16)})
	buf.Write([]byte{byte(h), byte(h >> 8), byte(h >> 16)})
	return buf.Bytes()
}

// opaqueVP8WebP is a valid 4x4 opaque lossy VP8 WebP image (no alpha chunk).
var opaqueVP8WebP = []byte{
	0x52, 0x49, 0x46, 0x46, 0x3e, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
	0x32, 0x00, 0x00, 0x00, 0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x04, 0x00, 0x04, 0x00, 0x00, 0xc0,
	0x12, 0x25, 0xa0, 0x02, 0x74, 0xba, 0x01, 0xf8, 0x01, 0xf8, 0x80, 0x03, 0xc8, 0x00, 0xfe, 0xee,
	0x76, 0x7f, 0xfe, 0xd6, 0x83, 0x93, 0x77, 0xaf, 0xd3, 0xb3, 0xff, 0xbf, 0x69, 0x7c, 0x09, 0xde,
	0x33, 0xff, 0x45, 0x80, 0x00, 0x00,
}

func TestTranscodeRunningHubWebPOpaqueAndAlpha(t *testing.T) {
	alphaBytes := loadTestWebP(t, "../../creativemedia/testdata/sample.webp")
	opaqueBytes := opaqueVP8WebP

	origAlpha, err := webp.Decode(bytes.NewReader(alphaBytes))
	if err != nil {
		t.Fatalf("decode alpha webp: %v", err)
	}
	tx, ty, ok := findTransparentPixel(origAlpha)
	if !ok {
		t.Fatal("sample.webp expected to contain at least one transparent pixel")
	}

	origOpaque, err := webp.Decode(bytes.NewReader(opaqueBytes))
	if err != nil {
		t.Fatalf("decode opaque webp: %v", err)
	}
	if !isImageOpaque(origOpaque) {
		t.Fatal("opaqueVP8WebP expected to be opaque")
	}
	if flattenOntoWhite(origOpaque) != origOpaque {
		t.Fatal("flattenOntoWhite should return opaque image directly without copying")
	}

	t.Run("alpha_webp_to_lossless_png", func(t *testing.T) {
		out, mime, err := transcodeRunningHubWebP(alphaBytes, 10<<20)
		if err != nil {
			t.Fatalf("transcode alpha webp: %v", err)
		}
		if mime != "image/png" {
			t.Fatalf("mime=%q want image/png", mime)
		}
		decoded, err := png.Decode(bytes.NewReader(out))
		if err != nil {
			t.Fatalf("decode png: %v", err)
		}
		if decoded.Bounds().Dx() != origAlpha.Bounds().Dx() || decoded.Bounds().Dy() != origAlpha.Bounds().Dy() {
			t.Fatalf("dims=%v want %v", decoded.Bounds(), origAlpha.Bounds())
		}
		if _, _, _, a := decoded.At(tx, ty).RGBA(); a != 0 {
			t.Fatalf("transparent pixel (%d,%d) alpha=%d want 0", tx, ty, a)
		}
	})

	t.Run("opaque_webp_to_lossless_png", func(t *testing.T) {
		out, mime, err := transcodeRunningHubWebP(opaqueBytes, 10<<20)
		if err != nil {
			t.Fatalf("transcode opaque webp: %v", err)
		}
		if mime != "image/png" {
			t.Fatalf("mime=%q want image/png", mime)
		}
		decoded, err := png.Decode(bytes.NewReader(out))
		if err != nil {
			t.Fatalf("decode png: %v", err)
		}
		if decoded.Bounds().Dx() != origOpaque.Bounds().Dx() || decoded.Bounds().Dy() != origOpaque.Bounds().Dy() {
			t.Fatalf("dims=%v want %v", decoded.Bounds(), origOpaque.Bounds())
		}
	})
}

func TestTranscodeRunningHubWebPJPEGFallbackAndLimits(t *testing.T) {
	alphaBytes := loadTestWebP(t, "../../creativemedia/testdata/sample.webp")
	origAlpha, err := webp.Decode(bytes.NewReader(alphaBytes))
	if err != nil {
		t.Fatalf("decode alpha webp: %v", err)
	}
	tx, ty, ok := findTransparentPixel(origAlpha)
	if !ok {
		t.Fatal("sample.webp missing transparent pixel")
	}

	pngBytes, pngMIME, err := transcodeRunningHubWebP(alphaBytes, 10<<20)
	if err != nil || pngMIME != "image/png" {
		t.Fatalf("baseline png transcode: mime=%q err=%v", pngMIME, err)
	}

	t.Run("png_over_budget_falls_back_to_white_flattened_jpeg", func(t *testing.T) {
		budget := len(pngBytes) - 1
		out, mime, err := transcodeRunningHubWebP(alphaBytes, budget)
		if err != nil {
			t.Fatalf("expected jpeg fallback, got err: %v", err)
		}
		if mime != "image/jpeg" {
			t.Fatalf("mime=%q want image/jpeg", mime)
		}
		if len(out) > budget {
			t.Fatalf("jpeg len=%d exceeds budget=%d", len(out), budget)
		}
		decoded, err := jpeg.Decode(bytes.NewReader(out))
		if err != nil {
			t.Fatalf("decode jpeg: %v", err)
		}
		if decoded.Bounds().Dx() != origAlpha.Bounds().Dx() || decoded.Bounds().Dy() != origAlpha.Bounds().Dy() {
			t.Fatalf("dims=%v want %v", decoded.Bounds(), origAlpha.Bounds())
		}
		r, g, b, _ := decoded.At(tx, ty).RGBA()
		if r>>8 < 245 || g>>8 < 245 || b>>8 < 245 {
			t.Fatalf("transparent pixel (%d,%d) not flattened onto white: rgb=(%d,%d,%d)", tx, ty, r>>8, g>>8, b>>8)
		}
	})

	t.Run("jpeg_92_to_85_and_best_within_max_bytes", func(t *testing.T) {
		var q92, q85 bytes.Buffer
		flat := flattenOntoWhite(origAlpha)
		if err := jpeg.Encode(&q92, flat, &jpeg.Options{Quality: 92}); err != nil {
			t.Fatal(err)
		}
		if err := jpeg.Encode(&q85, flat, &jpeg.Options{Quality: 85}); err != nil {
			t.Fatal(err)
		}
		if q85.Len() >= q92.Len() {
			t.Fatalf("expected q85 (%d) < q92 (%d)", q85.Len(), q92.Len())
		}
		// preferredBytes allows q85 but excludes png and q92
		out, mime, err := encodeRunningHubTranscodedImageWithBudget(origAlpha, len(pngBytes)*2, q85.Len())
		if err != nil || mime != "image/jpeg" || !bytes.Equal(out, q85.Bytes()) {
			t.Fatalf("q85 fallback: mime=%q len=%d want %d err=%v", mime, len(out), q85.Len(), err)
		}
		// preferredBytes excludes all three, maxBytes allows both png and q85 -> picks smaller (q85)
		out, mime, err = encodeRunningHubTranscodedImageWithBudget(origAlpha, len(pngBytes)*2, q85.Len()-1)
		if err != nil || mime != "image/jpeg" || !bytes.Equal(out, q85.Bytes()) {
			t.Fatalf("smallest under maxBytes: mime=%q len=%d want %d err=%v", mime, len(out), q85.Len(), err)
		}
		// Even tiny synthetic image where PNG < JPEG85: when both exceed preferredBytes but <= maxBytes, picks smaller PNG.
		tiny := image.NewRGBA(image.Rect(0, 0, 16, 16))
		for y := range 16 {
			for x := range 16 {
				tiny.SetRGBA(x, y, color.RGBA{R: 12, G: 34, B: 56, A: 255})
			}
		}
		var tinyPNG, tinyJPG bytes.Buffer
		_ = png.Encode(&tinyPNG, tiny)
		_ = jpeg.Encode(&tinyJPG, tiny, &jpeg.Options{Quality: 85})
		if tinyPNG.Len() < tinyJPG.Len() {
			out, mime, err = encodeRunningHubTranscodedImageWithBudget(tiny, tinyJPG.Len()+100, tinyPNG.Len()-1)
			if err != nil || mime != "image/png" || !bytes.Equal(out, tinyPNG.Bytes()) {
				t.Fatalf("expected smaller png (%d < %d), got mime=%q len=%d err=%v", tinyPNG.Len(), tinyJPG.Len(), mime, len(out), err)
			}
		}
	})

	t.Run("exceeds_max_bytes_even_after_jpeg_85", func(t *testing.T) {
		_, _, err := transcodeRunningHubWebP(alphaBytes, 100)
		if !errors.Is(err, ErrCapability) {
			t.Fatalf("want ErrCapability, got %v", err)
		}
		if !strings.Contains(err.Error(), "exceeds 100-byte limit") {
			t.Fatalf("unexpected error message: %v", err)
		}
	})

	t.Run("corrupted_webp_rejected", func(t *testing.T) {
		_, _, err := transcodeRunningHubWebP([]byte("not-a-webp-file"), 10<<20)
		if !errors.Is(err, ErrCapability) {
			t.Fatalf("want ErrCapability, got %v", err)
		}
	})

	t.Run("oversized_pixels_rejected_before_decode", func(t *testing.T) {
		header := makeSyntheticVP8LHeader(10000, 7000) // 70,000,000 > 64,000,000
		_, _, err := transcodeRunningHubWebP(header, 10<<20)
		if !errors.Is(err, ErrCapability) || !strings.Contains(err.Error(), "exceed limit") {
			t.Fatalf("want dimension/pixel limit ErrCapability, got %v", err)
		}
	})

	t.Run("oversized_dimension_vp8x_rejected_before_decode", func(t *testing.T) {
		header := makeSyntheticVP8XHeader(16385, 10) // width > 16384
		_, _, err := transcodeRunningHubWebP(header, 10<<20)
		if !errors.Is(err, ErrCapability) || !strings.Contains(err.Error(), "exceed limit") {
			t.Fatalf("want dimension limit ErrCapability, got %v", err)
		}
	})
}

func TestRunningHubMaxUploadBytesAndUploadBudget(t *testing.T) {
	if got := runningHubMaxUploadBytes("nano-banana-2.1"); got != 10<<20 {
		t.Fatalf("nano-banana-2.1 max upload=%d want %d", got, 10<<20)
	}
	for _, model := range []string{"gpt-image-2", "nano-banana-pro", "nano-banana-2"} {
		if got := runningHubMaxUploadBytes(model); got != 25<<20 {
			t.Fatalf("%s max upload=%d want %d", model, got, 25<<20)
		}
	}
	if runningHubRequiresWebPTranscode("gpt-image-2") {
		t.Fatal("gpt-image-2 must not transcode webp")
	}
	for _, model := range []string{"nano-banana-pro", "nano-banana-2", "nano-banana-2.1"} {
		if !runningHubRequiresWebPTranscode(model) {
			t.Fatalf("%s must transcode webp", model)
		}
	}

	calls := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	a, err := NewRunningHubImages(server.Client(), server.URL, func() (string, bool) { return "key", true })
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.upload(t.Context(), make([]byte, 101), "image/png", 100)
	if !errors.Is(err, ErrCapability) {
		t.Fatalf("want ErrCapability for oversized upload, got %v", err)
	}
	if calls != 0 {
		t.Fatalf("oversized upload must not make HTTP calls, got %d", calls)
	}
}
