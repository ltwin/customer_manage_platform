package hdr

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"math"
)

const (
	previewW = 512
	previewH = 256
)

type preview struct {
	width, height int
	sums          [][3]float64
}

func newPreview(m metadata) preview {
	return preview{m.width, m.height, make([][3]float64, previewW*previewH)}
}

// Weight by exact area in integer coordinates shared by both grids. This
// also fills every output pixel when a small panorama is upscaled.
func (p preview) add(x, y int, px pixel) {
	left, top := x*previewW, y*previewH
	right, bottom := left+previewW, top+previewH
	for j := top / p.height; j*p.height < bottom; j++ {
		dy := min(bottom, (j+1)*p.height) - max(top, j*p.height)
		for i := left / p.width; i*p.width < right; i++ {
			dx := min(right, (i+1)*p.width) - max(left, i*p.width)
			weight := float64(dx * dy)
			sum := &p.sums[j*previewW+i]
			for c, v := range px {
				sum[c] += weight * float64(v)
			}
		}
	}
}

func tone(x float64) uint8 {
	v := min(1.0, x*(2.51*x+.03)/(x*(2.43*x+.59)+.14))
	if v <= .0031308 {
		v *= 12.92
	} else {
		v = 1.055*math.Pow(v, 1/2.4) - .055
	}
	return uint8(v*255 + .5)
}

func (p preview) png(exposure float64) ([]byte, error) {
	img := image.NewRGBA(image.Rect(0, 0, previewW, previewH))
	scale := exposure / float64(p.width*p.height)
	for i, s := range p.sums {
		img.SetRGBA(i%previewW, i/previewW, color.RGBA{tone(s[0] * scale), tone(s[1] * scale), tone(s[2] * scale), 255})
	}
	var b bytes.Buffer
	err := png.Encode(&b, img)
	return b.Bytes(), err
}
