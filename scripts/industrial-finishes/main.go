// Rebuild the L1 derived finishes from the four approved ambientCG archives.
// go run scripts/industrial-finishes/main.go ZIP_DIR OUTPUT_DIR
// Each tile is periodic. Pixel math is integer except for the normal length.
// The printed records are a build report, never a second runtime catalog.
package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"path/filepath"
)

const side = 2048

type finish struct {
	id, source   string
	tint         uint32 // sRGB
	rough, grain int
}

var finishes = []finish{
	{"anodized_black", "Metal050B", 0x373a3f, 104, 4},
	{"brushed_stainless", "Metal050B", 0xbec1c1, 76, 2},
	{"anodized_silver", "Metal050B", 0xd9dbde, 85, 3},
	{"anodized_blue", "Metal050B", 0x346797, 98, 5},
	{"blasted_gunmetal", "Metal050B", 0x656d77, 142, 13},
	{"cast_iron", "Metal028", 0x6d6966, 169, 24},
	{"galvanized_steel", "Metal050B", 0xb8bec3, 116, 5},
	{"checker_plate", "Metal028", 0xaaaeb1, 116, 8},
	{"satin_copper", "Metal050B", 0xf5b395, 83, 4},
	{"polished_brass", "Metal050B", 0xe9c67c, 53, 2},
	{"gloss_enamel", "Metal028", 0xb33224, 59, 2},
	{"matte_enamel", "Metal028", 0x436067, 150, 5},
	{"embossed_abs", "Plastic012A", 0x343538, 139, 9},
	{"molded_nylon", "Plastic012A", 0xb9b7a7, 114, 6},
	{"fine_rubber", "Rubber004", 0x323434, 206, 9},
	{"ribbed_rubber", "Rubber004", 0x252629, 178, 5},
	{"carbon_twill", "Plastic012A", 0x323538, 91, 2},
	{"kevlar_weave", "Plastic012A", 0xc7993e, 138, 4},
}

func microtexture(dir, asset string) ([]byte, error) {
	name := asset + "_2K-JPG"
	z, err := zip.OpenReader(filepath.Join(dir, name+".zip"))
	if err != nil {
		return nil, err
	}
	defer z.Close()
	file, err := z.Open(name + "_Roughness.jpg")
	if err != nil {
		return nil, err
	}
	defer file.Close()
	src, err := jpeg.Decode(file)
	if err != nil {
		return nil, err
	}
	if src.Bounds() != image.Rect(0, 0, side, side) {
		return nil, fmt.Errorf("expected 2K %s", name)
	}
	out := make([]byte, side*side)
	for y := 0; y < side; y++ {
		for x := 0; x < side; x++ {
			r, _, _, _ := src.At(x, y).RGBA()
			out[y*side+x] = byte(r >> 8)
		}
	}
	return out, nil
}

func hash(x, y int) int {
	h := uint32(x)*0x9e3779b1 + uint32(y)*0x85ebca77
	h = (h ^ (h >> 16)) * 0x7feb352d
	h = (h ^ (h >> 15)) * 0x846ca68b
	return int(h ^ (h >> 16))
}
func abs(i int) int    { return max(i, -i) }
func clamp(i int) byte { return byte(min(255, max(0, i))) }

// Periodic Voronoi cells approximate zinc spangles and the stippled ABS mould.
func cell(x, y, pitch int) (distance, seed int) {
	best := side * side
	for j := y/pitch - 1; j <= y/pitch+1; j++ {
		for i := x/pitch - 1; i <= x/pitch+1; i++ {
			h := hash(i&(side/pitch-1), j&(side/pitch-1))
			dx, dy := x-i*pitch-h%pitch, y-j*pitch-(h>>8)%pitch
			d := dx*dx + dy*dy
			if d < best {
				best, seed = d, h
			}
		}
	}
	return best, seed
}

// Height is in 1/64 pixel units. Shade and gloss are offsets from the
// reference finish, never baked-in illumination.
func profile(id string, x, y int) (height, shade, rough int) {
	switch id {
	case "cast_iron":
		grit := int(hash(x/4, y/4)%41) - 20
		return grit, grit / 3, grit / 2
	case "galvanized_steel":
		_, s := cell(x, y, 64)
		v := (s>>16)%49 - 24
		return v / 2, v, -v
	case "checker_plate":
		u, v := x%128-64, y%128-64
		if (x/128+y/128)%2 == 1 {
			v = -v
		}
		d := abs(u+v) + 4*abs(u-v)
		ridge := min(14, max(0, 92-d))
		return 22 * ridge, ridge / 2, -2 * ridge
	case "embossed_abs":
		d, _ := cell(x, y, 16)
		h := max(0, 45-d/2)
		return h, h / 12, -h / 3
	case "ribbed_rubber":
		d := abs(y%64 - 32)
		h := min(12, max(0, 23-d))
		return 30 * h, h / 3, -h
	case "carbon_twill", "kevlar_weave":
		// 2/2 twill or 1/1 plain weave. Alternate the bundle orientation
		// at crossings, with four filaments per 32-pixel bundle.
		u, v := x%32, y%32
		warp := (x/32-y/32)&3 < 2
		if id == "kevlar_weave" {
			warp = (x/32+y/32)%2 == 0
		}
		if warp {
			u, v = v, u
			shade = 10
			rough = -12
		}
		edge := abs(2*u - 31)
		strand := abs(u%8 - 4)
		arch := (961 - edge*edge) / 24
		bend := (961 - (2*v-31)*(2*v-31)) / 64
		return arch + bend - strand, shade + arch/3 - strand*2 - 12, rough + strand*3 - arch/4
	case "brushed_stainless":
		// Straight U-direction grooves with a finer continuous grain.
		line := hash(0, y)%21 - 10 + hash(x/256, y)%7 - 3
		return line, line / 3, 2 * line
	case "satin_copper", "anodized_blue":
		line := hash(x/128, y)%13 - 6
		return line, line / 2, line
	}
	return 0, 0, 0
}

func writeMap(dir, id, kind string, m image.Image) error {
	var buf bytes.Buffer
	if err := png.Encode(&buf, m); err != nil {
		return err
	}
	name := fmt.Sprintf("%x.png", sha256.Sum256(buf.Bytes()))
	if err := os.WriteFile(filepath.Join(dir, name), buf.Bytes(), 0644); err != nil {
		return err
	}
	fmt.Println(id, kind, name, buf.Len())
	return nil
}

func bake(dir string, f finish, src []byte) error {
	rect := image.Rect(0, 0, side, side)
	albedo, normal, rough := image.NewRGBA(rect), image.NewRGBA(rect), image.NewGray(rect)
	heights := make([]int, side*side)
	mean := 0
	for _, r := range src {
		mean += int(r)
	}
	mean /= len(src)
	for i, r := range src {
		x, y := i%side, i/side
		h, s, g := profile(f.id, x, y)
		noise := hash(x+f.rough, y)%129 - 64
		grain := (int(r)-mean)*2 + noise
		heights[i] = h + grain*f.grain/96
		delta := s + grain*f.grain/250
		for k := 0; k < 3; k++ {
			albedo.Pix[i*4+k] = clamp(int(byte(f.tint>>(16-8*k))) + delta)
		}
		albedo.Pix[i*4+3] = 255
		rough.Pix[i] = clamp(f.rough + g + grain/6)
	}
	at := func(x, y int) int { return heights[(y&(side-1))*side+(x&(side-1))] }
	for i := range heights {
		x, y := i%side, i/side
		// OpenGL normal, image rows run downwards.
		dx, dy := at(x-1, y)-at(x+1, y), at(x, y+1)-at(x, y-1)
		length := math.Sqrt(float64(dx*dx + dy*dy + 128*128))
		for k, n := range [3]int{dx, dy, 128} {
			normal.Pix[i*4+k] = clamp(int(128 + 127*float64(n)/length))
		}
		normal.Pix[i*4+3] = 255
	}
	if err := writeMap(dir, f.id, "base_color", albedo); err != nil {
		return err
	}
	if err := writeMap(dir, f.id, "normal", normal); err != nil {
		return err
	}
	return writeMap(dir, f.id, "roughness", rough)
}

func main() {
	if len(os.Args) != 3 {
		panic("usage: industrial-finishes ZIP_DIR OUTPUT_DIR")
	}
	if err := os.MkdirAll(os.Args[2], 0755); err != nil {
		panic(err)
	}
	inputs := map[string][]byte{}
	for _, f := range finishes {
		if inputs[f.source] == nil {
			pixels, err := microtexture(os.Args[1], f.source)
			if err != nil {
				panic(err)
			}
			inputs[f.source] = pixels
		}
		if err := bake(os.Args[2], f, inputs[f.source]); err != nil {
			panic(err)
		}
	}
}
