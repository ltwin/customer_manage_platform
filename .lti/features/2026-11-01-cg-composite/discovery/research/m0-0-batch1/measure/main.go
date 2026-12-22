// 离线复算。只接受固定输入和两张已下载的无损原件，不发网络请求。
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strings"
)

const size = 1024

type pixel = color.NRGBA

type zone struct {
	Pixels  int     `json:"pixels"`
	Changed int     `json:"changed_rgba"`
	Peak    int     `json:"max_abs"`
	Large   int     `json:"max_delta_over_16"`
	MAE     float64 `json:"rgb_mae"`
	Red     int     `json:"red"`
	RedPct  float64 `json:"red_pct"`
	sum     int
}

func (s *zone) add(x, y pixel) {
	s.Pixels++
	m := 0
	for i, d := range [4]int{int(x.R) - int(y.R), int(x.G) - int(y.G), int(x.B) - int(y.B), int(x.A) - int(y.A)} {
		d = max(d, -d)
		m = max(d, m)
		if i < 3 {
			s.sum += d
		}
	}
	s.Peak = max(m, s.Peak)
	if m > 0 {
		s.Changed++
	}
	if m > 16 {
		s.Large++
	}
	if int(y.R)-int(y.B) >= 48 && int(y.R)-int(y.G) >= 16 {
		s.Red++
	}
}

func (s *zone) finish() {
	s.MAE = math.Round(float64(s.sum)*1e5/(3*float64(s.Pixels))) / 1e5
	s.RedPct = math.Round(float64(s.Red)*1e5/float64(s.Pixels)) / 1000
}

func load(path, want string) (*image.NRGBA, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if fmt.Sprintf("%x", sha256.Sum256(data)) != want {
		return nil, fmt.Errorf("输入已改变 %s", path)
	}
	im, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	if im.Bounds() != image.Rect(0, 0, size, size) {
		return nil, fmt.Errorf("尺寸不匹配 %s", path)
	}
	out := image.NewNRGBA(im.Bounds())
	draw.Draw(out, out.Bounds(), im, image.Point{}, draw.Src)
	if !out.Opaque() {
		return nil, fmt.Errorf("预期不透明 RGB %s", path)
	}
	return out, nil
}

func save(path string, im image.Image) error {
	var buf bytes.Buffer
	if err := png.Encode(&buf, im); err != nil {
		return err
	}
	return os.WriteFile(path, buf.Bytes(), 0600)
}

func intensity(a, b uint8) uint8 {
	d := int(a) - int(b)
	return uint8(min(255, 12*max(d, -d)))
}

func diff(a, b pixel) pixel {
	return pixel{R: intensity(a.R, b.R), G: intensity(a.G, b.G), B: intensity(a.B, b.B), A: 255}
}

func run(dir string) error {
	f, p := filepath.Join(dir, "fixture"), filepath.Join(dir, "p1")
	frames := make(map[string]*image.NRGBA)
	for name, digest := range map[string]string{
		"plate": "d814463e74d6e4369c51cb4ce6ef75298c1714a43338d1983f03ce5d3d2f2be3", "a": "d4d06255753555db3fed51bda411455cc172282c8ca6e4ca9202535e708d0042", "b": "5d5b17f5e7c0aa47b0dad890d749fec37bd8488b303b443e83307211be048d4b", "holdout": "4c4a878155caffcbf9f933d8af066e7ce8547ac91fd1f1cf515e5070ca2067fe", "M": "ae2bd31111ae0d8f734eedbd077a39fc4d1906d701af34a5bb163d86781e9998",
		"a-original": "791d60e1012fdf351b650cd9f00cfb1cc9c07e04e63b67d2e35ea69ae26606bd", "b-original": "061b7b9a4e1bb16eaaa24d301da57fb051546c161a59e5eaa315b4a6ec196f2b",
	} {
		folder := f
		if strings.HasSuffix(name, "-original") {
			folder = p
		}
		im, err := load(filepath.Join(folder, name+".png"), digest)
		if err != nil {
			return err
		}
		frames[name] = im
	}
	report := map[string]map[string]*zone{}
	for _, name := range []string{"a", "b"} {
		r := map[string]*zone{}
		for _, key := range []string{"in", "opposite", "holdout", "outside", "outside_after", "holdout_after", "inside_after_vs_raw", "rim", "core"} {
			r[key] = new(zone)
		}
		report[name] = r
		raw := frames[name+"-original"]
		final, delta := image.NewNRGBA(raw.Bounds()), image.NewNRGBA(raw.Bounds())
		for y := range size {
			for x := range size {
				a, b, m, h := frames["a"].NRGBAAt(x, y), frames["b"].NRGBAAt(x, y), frames["M"].NRGBAAt(x, y).R, frames["holdout"].NRGBAAt(x, y).R
				for _, mask := range []pixel{a, b} {
					if mask.G != mask.R || mask.B != mask.R || mask.R != 0 && mask.R != 255 {
						return fmt.Errorf("非二值蒙版")
					}
				}
				if a.R&b.R != 0 || (a.R|b.R)&h != 0 || (m > 0) != (a.R|b.R != 0) {
					return fmt.Errorf("蒙版越界 %d,%d", x, y)
				}
				src, q := frames["plate"].NRGBAAt(x, y), raw.NRGBAAt(x, y)
				delta.SetNRGBA(x, y, diff(src, q))
				if frames[name].NRGBAAt(x, y).R == 255 {
					final.SetNRGBA(x, y, q)
				} else {
					final.SetNRGBA(x, y, src)
				}
			}
		}
		if err := save(filepath.Join(p, name+"-adopted.png"), final); err != nil {
			return err
		}
		if err := save(filepath.Join(p, name+"-diff12.png"), delta); err != nil {
			return err
		}
		// 另从落盘文件复读。用局部坐标和轮廓判范围，不复用选择分支。
		data, err := os.ReadFile(filepath.Join(p, name+"-adopted.png"))
		if err != nil {
			return err
		}
		im, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			return err
		}
		for y := range size {
			for x := range size {
				src, q := frames["plate"].NRGBAAt(x, y), raw.NRGBAAt(x, y)
				got := color.NRGBAModel.Convert(im.At(x, y)).(color.NRGBA)
				m := frames["M"].NRGBAAt(x, y).R
				if m > 0 && (x < 512) == (name == "a") {
					r["in"].add(src, q)
					r["inside_after_vs_raw"].add(q, got)
					if m == 255 {
						r["core"].add(src, q)
					} else {
						r["rim"].add(src, q)
					}
				} else {
					r["outside"].add(src, q)
					r["outside_after"].add(src, got)
					if m > 0 {
						r["opposite"].add(src, q)
					}
				}
				if frames["holdout"].NRGBAAt(x, y).R != 0 {
					r["holdout"].add(src, q)
					r["holdout_after"].add(src, got)
				}
			}
		}
		for key, zone := range r {
			if zone.Pixels == 0 {
				return fmt.Errorf("未测区域 %s", key)
			}
			zone.finish()
		}
		if r["in"].Pixels != r["opposite"].Pixels || r["in"].Red*2 < r["in"].Pixels || (r["in"].Red-r["opposite"].Red)*2 < r["in"].Pixels {
			return fmt.Errorf("未证实白区响应 %s", name)
		}
		if r["outside_after"].Changed+r["holdout_after"].Changed+r["inside_after_vs_raw"].Changed != 0 {
			return fmt.Errorf("回贴污染 %s", name)
		}
	}
	b, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(p, "metrics.json"), append(b, '\n'), 0600)
}

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "measure <本地记录目录>")
		os.Exit(2)
	}
	if err := run(os.Args[1]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
