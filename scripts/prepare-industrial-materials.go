// Prepare the four L1 samples from the original ambientCG 2K JPG archives.
// Usage: go run scripts/prepare-industrial-materials.go ZIP_DIR OUTPUT_DIR
package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
)

// Add short, overlapping machining strokes in the local U direction to the
// aluminium roughness. A wrapping moving average keeps the seam tileable.
// Fixed integer arithmetic keeps the content-addressed file reproducible.
func brush(raw []byte) ([]byte, error) {
	src, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	if src.Bounds() != image.Rect(0, 0, 2048, 2048) {
		return nil, fmt.Errorf("expected 2K texture")
	}
	out := image.NewGray(src.Bounds())
	seed := uint32(71)
	var noise [2048]int
	for y := 0; y < 2048; y++ {
		for i := range noise {
			seed = 1664525*seed + 1013904223
			noise[i] = int(seed>>24) - 128
		}
		sum := 0
		for _, v := range noise[2048-64:] {
			sum += v
		}
		for x := range noise {
			sum += noise[x] - noise[(x+2048-64)%2048]
			r, _, _, _ := src.At(x, y).RGBA()
			out.Pix[y*2048+x] = byte(min(255, max(15, 40+int(r>>8)+sum/48)))
		}
	}
	var buf bytes.Buffer
	err = png.Encode(&buf, out)
	return buf.Bytes(), err
}

func prepare(dir, out, asset string) error {
	base := asset + "_2K-JPG"
	z, err := zip.OpenReader(filepath.Join(dir, base+".zip"))
	if err != nil {
		return err
	}
	defer func() { _ = z.Close() }()
	for _, kind := range []string{"Color", "NormalGL", "Roughness"} {
		file, err := z.Open(base + "_" + kind + ".jpg")
		if err != nil {
			return err
		}
		raw, err := io.ReadAll(io.LimitReader(file, 32<<20+1))
		_ = file.Close()
		if err != nil {
			return err
		}
		if len(raw) > 32<<20 {
			return fmt.Errorf("oversized map")
		}
		ext := ".jpg"
		if asset == "Metal050B" && kind == "Roughness" {
			raw, err = brush(raw)
			if err != nil {
				return err
			}
			ext = ".png"
		}
		name := fmt.Sprintf("%x%s", sha256.Sum256(raw), ext)
		if err := os.WriteFile(filepath.Join(out, name), raw, 0644); err != nil {
			return err
		}
		fmt.Println(asset, kind, name, len(raw))
	}
	return nil
}
func main() {
	if len(os.Args) != 3 {
		panic("usage: prepare-industrial-materials ZIP_DIR OUTPUT_DIR")
	}
	if err := os.MkdirAll(os.Args[2], 0755); err != nil {
		panic(err)
	}
	for _, asset := range []string{"Metal050B", "Metal028", "Plastic012A", "Rubber004"} {
		if err := prepare(os.Args[1], os.Args[2], asset); err != nil {
			panic(err)
		}
	}
}
