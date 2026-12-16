package hdr

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func fixture(t testing.TB, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// OpenEXR 3.5.2 OutputFile, 36x18 (including a partial ZIP block), RGB channels,
// value at x,y = (floor(x/12)+4*y)/8 + {0,2,4}. The suffix is the compression
// number. Both RGBE files encode (32+x,64+y,128,129). Reference RGBA is
// three r186 EXRLoader/HDRLoader.parse with FloatType, little endian.
func TestThreeReference(t *testing.T) {
	for _, name := range []string{"half0.exr", "half1.exr", "half2.exr", "half3.exr", "float0.exr", "float1.exr", "float2.exr", "float3.exr", "flat.hdr", "rle.hdr"} {
		t.Run(name, func(t *testing.T) {
			raw := fixture(t, name)
			ext := filepath.Ext(name)[1:]
			ref := fixture(t, ext+".rgba32f")
			w, h := 8, 4
			if ext == "exr" {
				w, h = 36, 18
			}
			rows := 0
			err := decode(bytes.NewReader(raw), func(m metadata, y int, row []pixel) error {
				if m.width != w || m.height != h || len(row) != w || y != rows {
					t.Fatal(m, y)
				}
				rows++
				if ext == "exr" {
					y = h - 1 - y
				}
				for x, p := range row {
					for c, v := range p {
						want := math.Float32frombits(binary.LittleEndian.Uint32(ref[((y*w+x)*4+c)*4:]))
						if want != v {
							t.Fatalf("(%d,%d) channel %d = %v, want %v", x, y, c, v, want)
						}
					}
				}
				return nil
			})
			if err != nil || rows != h {
				t.Fatal(rows, err)
			}
			result, err := Inspect(t.Context(), bytes.NewReader(raw), "")
			if err != nil {
				t.Fatal(err)
			}
			if result.Width != w || result.Height != h || result.Format != ext || result.Clamped || result.MaxLuminance <= 0 || (ext == "exr") != (result.SpaceSource == "metadata") {
				t.Fatal(result)
			}
			img, err := png.Decode(bytes.NewReader(result.Preview))
			if err != nil || img.Bounds().Dx() != 512 || img.Bounds().Dy() != 256 || img.At(0, 0) == img.At(511, 255) {
				t.Fatal("bad preview", err)
			}
		})
	}
}

func TestReject(t *testing.T) {
	exr := fixture(t, "float0.exr")
	hdr := fixture(t, "rle.hdr")
	replace := func(b []byte, old, new string) []byte { return bytes.Replace(b, []byte(old), []byte(new), 1) }
	alter := func(i int, val uint32) []byte {
		b := bytes.Clone(exr)
		binary.LittleEndian.PutUint32(b[i:], val)
		return b
	}
	attribute := func(key string) int { return bytes.Index(exr, []byte(key)) + len(key) + 4 }
	table := len(exr) - 18*(8+8+36*12)
	for name, b := range map[string][]byte{
		"piz":   alter(attribute("compression\x00compression\x00"), 4),
		"tiled": alter(4, 0x202), "multipart": alter(4, 0x1002), "deep": alter(4, 0x802),
		"oversize": alter(attribute("dataWindow\x00box2i\x00")+8, 8192),
		"offset":   alter(table, 0), "overlap": alter(table+8, uint32(table+18*8)),
		"nonfinite": alter(table+18*8+8, 0x7fc00000),
		"truncated": exr[:len(exr)-1], "garbage": append(bytes.Clone(exr), 42),
		"xyze": replace(hdr, "rgbe", "xyze"), "ratio": replace(hdr, "-Y 4", "-Y 2"),
		"dimensions": replace(hdr, "-Y 4 +X 8", "-Y 4097 +X 8194"),
		"axis":       replace(hdr, "-Y", "+Y"), "short": hdr[:len(hdr)-1],
		"run":       replace(hdr, "\x88\x81", "\x89\x81"),
		"primaries": replace(hdr, "FORMAT", "PRIMARIES=0 0 0 0 0 0 0 0\nFORMAT"),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := Inspect(t.Context(), bytes.NewReader(b), ""); err == nil {
				t.Fatal("accepted")
			}
		})
	}
}

func FuzzDecodeEXR(f *testing.F) {
	for _, name := range []string{"half0.exr", "half1.exr", "float2.exr", "float3.exr"} {
		f.Add(fixture(f, name))
	}
	f.Fuzz(fuzzDecode)
}

func FuzzDecodeRGBE(f *testing.F) {
	f.Add(fixture(f, "flat.hdr"))
	f.Add(fixture(f, "rle.hdr"))
	f.Fuzz(fuzzDecode)
}

func fuzzDecode(t *testing.T, b []byte) {
	_ = decode(bytes.NewReader(b), func(m metadata, y int, row []pixel) error {
		if y < 0 || y >= m.height || len(row) != m.width || m.width > 8192 || m.height > 4096 {
			t.Fatal(m)
		}
		return context.Cause(t.Context())
	})
}

func TestPrimariesOverrideAndClamp(t *testing.T) {
	raw := fixture(t, "flat.hdr")
	for _, tc := range []struct{ primaries, declared, want string }{
		{"0.64 0.33 0.30 0.60 0.15 0.06 0.3127 0.329", "", "metadata"},
		{"0.68 0.32 0.265 0.69 0.15 0.06 0.3127 0.329", "linear_srgb", "declared"},
	} {
		b := bytes.Replace(raw, []byte("FORMAT"), []byte("PRIMARIES="+tc.primaries+"\nFORMAT"), 1)
		b[len(b)-1] = 150
		result, err := Inspect(t.Context(), bytes.NewReader(b), tc.declared)
		if err != nil || result.SpaceSource != tc.want || !result.Clamped || result.MaxLuminance <= 60000 {
			t.Fatal(result.SpaceSource, result.Clamped, result.MaxLuminance, err)
		}
	}
}

func TestBoundedDeflate(t *testing.T) {
	for _, n := range []int{512, 514, 1 << 16} {
		var b bytes.Buffer
		z := zlib.NewWriter(&b)
		if _, err := z.Write(make([]byte, n)); err != nil {
			t.Fatal(err)
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		raw := make([]byte, 512)
		if b.Len() >= len(raw) {
			t.Fatal("fixture must fit in the raw block")
		}
		copy(raw, b.Bytes())
		err := unpack(raw, b.Len(), make([]byte, 513), 3)
		if (err == nil) != (n == 512) {
			t.Fatalf("size=%d, err=%v", n, err)
		}
	}
}

func TestRejectMixedEXRChannels(t *testing.T) {
	// A valid chlist with FLOAT blue and HALF green/red. The browser
	// decoder uses one sample type for all three.
	data := fixture(t, "half0.exr")
	at := bytes.Index(data, []byte("channels\x00chlist\x00")) + len("channels\x00chlist\x00")
	list := bytes.Clone(data[at+4 : at+4+int(le.Uint32(data[at:]))])
	le.PutUint32(list[2:], 2)
	var h header
	if err := h.parseChannels(list); err == nil {
		t.Fatal("accepted mixed channel precision")
	}
}
