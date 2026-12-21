// 纯本地固定样本。左右两个青瓷徽章共用一片带前景遮挡的轮廓。
// 不依赖字体、外部素材或模型。不同灯位的结果预先算好，不模拟真实 3D 渲染器。
package main

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
)

const size = 1024

func channel(x float64) uint8 { return uint8(math.Round(max(0, min(255, x)))) }
func rgb(a, b, c float64) color.NRGBA {
	return color.NRGBA{R: channel(a), G: channel(b), B: channel(c), A: 255}
}

func mono(x float64) color.NRGBA { return rgb(x, x, x) }

func layer(x, y int, light float64) (color.NRGBA, color.NRGBA, float64) {
	u, v := float64(x%512)-255.5, float64(y)-510
	r := math.Hypot(u, v)
	// 交错磨砂底纹，斜构图的平行压槽，关节处露出前景。
	line := float64(y) + float64(x)*0.127
	noise := float64((x*173+y*211+x*y*13)%29)/4 - 3.5
	g := 23 + (1-float64(y)/size)*10 + 6*math.Sin(line/170) + noise
	if math.Mod(line, 89) < 1 {
		g += 10
	}
	if math.Mod(line, 89) >= 1 && math.Mod(line, 89) < 4 {
		g -= 6
	}
	if r > 174 && r < 201 {
		g = 33 + 13*math.Cos(r*0.54) + noise + v*.09
	}
	if (r > 204 && r < 206) || (r > 216 && r < 217) {
		g += 42
	}
	if r < 200 && r > 154 && math.Cos(8*math.Atan2(u, v)) > 0.997 && r > 185 && r < 196 {
		g = 114
	}
	base := rgb(g*.66, g*.94, g*1.28)
	// 左右相同的压爪跨过边界。白区避开压爪，另留一圈可量化的羽化带。
	j := v + u*.15
	edge := math.Max(math.Abs(u)-148, math.Abs(j-68)-29)
	if edge < 0 {
		lum := 150 + (j-68)*1.45 + noise
		if edge > -4 {
			lum = 62
		}
		if edge < -4 && edge > -7 {
			lum = 247
		}
		if math.Abs(u) > 105 && math.Abs(u) < 128 && math.Abs(j-68) < 10 {
			lum = 48
		}
		base = rgb(lum*1.09, lum*.80, lum*.44)
	}
	// 受光反向，但外轮廓、遮挡和坐标相同。
	z := math.Sqrt(math.Max(0, 1-r*r/(160*160)))
	w := math.Max(0, (u*light*.69-v*.51)/160+z*.515)
	gloss := math.Pow(math.Max(0, (u*light*.34-v*.24)/160+z*.908), 34)
	val := .39 + .61*w
	if r > 139 {
		val *= .77
	}
	disk := rgb(14*val+gloss*129, 193*val+gloss*56, 222*val+gloss*32)
	if r > 155 {
		disk = color.NRGBA{}
	}
	return base, disk, math.Max(0, math.Min(1, math.Min(154-r, edge-2)/3))
}

func run(folder string) error {
	if err := os.MkdirAll(folder, 0700); err != nil {
		return err
	}
	pics := map[string]*image.NRGBA{}
	for _, key := range []string{"base", "plate", "a", "b", "holdout", "M", "cut", "A1", "A2", "B1", "B2", "retouch", "tone-a", "tone-b"} {
		pics[key] = image.NewNRGBA(image.Rect(0, 0, size, size))
	}
	for y := range size {
		for x := range size {
			base, disk, coverage := layer(x, y, -1)
			weight := channel(coverage * 255)
			alpha := float64(weight) / 255
			_, other, _ := layer(x, y, 1)
			pics["base"].SetNRGBA(x, y, base)
			pics["M"].SetNRGBA(x, y, mono(alpha*255))
			m := alpha
			if y >= 446 && y < 464 {
				m = 0
			}
			pics["cut"].SetNRGBA(x, y, mono(m*255))
			left := x < 512
			for _, key := range []string{"a", "b"} {
				v := 0.
				if (key == "a") == left && alpha > 0 {
					v = 255
				}
				pics[key].SetNRGBA(x, y, mono(v))
				// 二次缩小取用范围。仅用于本机回放，不上传给模型。
				if v > 0 {
					v = [...]float64{0, 64, 128, 192, 255}[min(4, max(0, (y-345)/63))]
				}
				pics["tone-"+key].SetNRGBA(x, y, mono(v))
			}
			v := 0.
			if disk.A != 0 && alpha == 0 {
				v = 255
			}
			pics["holdout"].SetNRGBA(x, y, mono(v))
			branch := "A"
			if !left {
				branch = "B"
			}
			pics[branch+"1"].SetNRGBA(x, y, disk)
			pics[branch+"2"].SetNRGBA(x, y, other)
			pixel := disk
			// 栅格副本里的白色手修，刻意与共享源后加的缺口相交。
			if !left && math.Abs(float64(x-773)-float64(y-453)*.42) < 4 && y > 407 && y < 503 {
				pixel = rgb(242, 245, 248)
			}
			if !left {
				pics["retouch"].SetNRGBA(x, y, pixel)
			}
			mix := func(a, b uint8) float64 { return float64((int(a)*(255-int(weight)) + int(b)*int(weight) + 127) / 255) }
			pics["plate"].SetNRGBA(x, y, rgb(mix(base.R, disk.R), mix(base.G, disk.G), mix(base.B, disk.B)))
		}
	}
	for name, pic := range pics {
		f, err := os.Create(filepath.Join(folder, name+".png"))
		if err != nil {
			return err
		}
		if err := png.Encode(f, pic); err != nil {
			_ = f.Close()
			return err
		}
		if err := f.Close(); err != nil {
			return err
		}
	}
	return nil
}

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "plate <本地输出目录>")
		os.Exit(2)
	}
	if err := run(os.Args[1]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
