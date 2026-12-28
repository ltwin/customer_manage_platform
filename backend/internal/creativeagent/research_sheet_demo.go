//go:build shootdemo

package creativeagent

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"math"
	"strconv"
	"sync"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	scale "golang.org/x/image/draw"
	"golang.org/x/image/font"
	"golang.org/x/image/font/basicfont"
	"golang.org/x/image/math/fixed"
)

// Two decoders across all conversations, independently of parallel tool calls.
var researchDecoders = make(chan struct{}, 2)

func readStudyCell(ctx context.Context, opener creativemedia.WebImageOpener, address string, crop []int, side int) (image.Image, error) {
	select {
	case researchDecoders <- struct{}{}:
		defer func() { <-researchDecoders }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	r, err := opener.Open(ctx, address)
	if err != nil {
		return nil, err
	}

	const maxBytes = 8 << 20
	data, err := io.ReadAll(io.LimitReader(r, maxBytes+1))
	closeErr := r.Close()
	if err != nil || closeErr != nil || len(data) > maxBytes {
		return nil, errors.New("图片超过预览限制")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 8192 || cfg.Height > 8192 || cfg.Width*cfg.Height > 16000000 {
		return nil, errors.New("图片尺寸或格式不可用")
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	bounds := src.Bounds()
	if len(crop) == 4 {
		w, h := bounds.Dx(), bounds.Dy()
		bounds = image.Rect(crop[0]*w/100, crop[1]*h/100, ((crop[0]+crop[2])*w+99)/100, ((crop[1]+crop[3])*h+99)/100).Add(bounds.Min)
	}
	ratio := float64(side-4) / float64(max(bounds.Dx(), bounds.Dy()))
	w, h := max(1, int(math.Round(float64(bounds.Dx())*ratio))), max(1, int(math.Round(float64(bounds.Dy())*ratio)))
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	scale.ApproxBiLinear.Scale(dst, dst.Bounds(), src, bounds, draw.Over, nil)
	return dst, nil
}

type researchCell struct {
	Number    int  `json:"number"`
	Available bool `json:"available"`
}

func renderStudySheet(ctx context.Context, opener creativemedia.WebImageOpener, items []imageSearchHit, numbers, crop []int) ([]researchCell, []byte, error) {
	cols, side := min(3, len(numbers)), 300
	if len(numbers) > 6 {
		cols, side = 4, 180
	}
	if len(numbers) == 1 {
		side = 768
	}
	if len(numbers) == 2 {
		side = 440
	}
	cells := make([]researchCell, len(numbers))
	tiles := make([]image.Image, len(numbers))
	var wg sync.WaitGroup
	for i, n := range numbers {
		cells[i].Number = n
		item := items[n-1]
		addr := item.ImageURL
		if item.PreviewURL != "" {
			addr = item.PreviewURL
		}
		if !validWebPageURL(addr) {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			tile, err := readStudyCell(ctx, opener, addr, crop, side)
			if err != nil && addr != item.ImageURL && validWebPageURL(item.ImageURL) && item.Width > 0 && item.Height > 0 && item.Width <= 8192 && item.Height <= 8192 && item.Width*item.Height <= 16000000 && ctx.Err() == nil {
				tile, _ = readStudyCell(ctx, opener, item.ImageURL, crop, side)
			}
			tiles[i] = tile
		}()
	}
	wg.Wait()
	if errors.Is(ctx.Err(), context.Canceled) {
		return nil, nil, ctx.Err()
	}
	board := image.NewRGBA(image.Rect(0, 0, cols*side, ((len(cells)+cols-1)/cols)*side))
	draw.Draw(board, board.Bounds(), image.NewUniform(color.Gray{232}), image.Point{}, draw.Src)
	ready := false
	for i, img := range tiles {
		pos := image.Pt(i%cols*side, i/cols*side)
		label := strconv.Itoa(cells[i].Number)
		if img != nil {
			cells[i].Available = true
			ready = true
			start := pos.Add(image.Pt((side-img.Bounds().Dx())/2, (side-img.Bounds().Dy())/2))
			draw.Draw(board, img.Bounds().Add(start), img, image.Point{}, draw.Src)
		} else {
			label += "  X"
		}
		draw.Draw(board, image.Rect(0, 0, 44, 21).Add(pos), image.Black, image.Point{}, draw.Src)
		d := font.Drawer{Dst: board, Src: image.White, Face: basicfont.Face7x13, Dot: fixed.P(pos.X+6, pos.Y+15)}
		d.DrawString(label)
	}
	if !ready {
		return cells, nil, nil
	}
	var b bytes.Buffer
	if err := png.Encode(&b, board); err != nil {
		return nil, nil, err
	}
	return cells, b.Bytes(), nil
}
