package creativemedia_test

import (
	"errors"
	"io"
	"os"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
)

type zeros struct{}

func (zeros) Read(p []byte) (int, error) { clear(p); return len(p), nil }

func TestI0VerifierBoundaries(t *testing.T) {
	root := t.TempDir()
	t.Setenv("TMPDIR", root)
	file, err := os.Open(os.Getenv("I0_JPEG"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		t.Fatal(err)
	}
	cfg := creativemedia.DefaultConfig()
	v := creativemedia.NewVerifier(cfg)
	// Pad after the JPEG EOI to isolate transport bytes from pixel complexity.
	for _, tc := range []struct {
		bytes, limit int64
		tooLarge     bool
	}{
		{50 << 20, cfg.ImageMaxBytes, false}, {320 << 20, cfg.SceneExportMaxBytes, false},
		{320<<20 + 1, cfg.SceneExportMaxBytes, true}, {info.Size(), cfg.ImageMaxBytes, false},
	} {
		if tc.bytes < info.Size() {
			t.Fatal("fixture too large for boundary probe")
		}
		if _, err := file.Seek(0, 0); err != nil {
			t.Fatal(err)
		}
		body := io.MultiReader(file, io.LimitReader(zeros{}, tc.bytes-info.Size()))
		start := time.Now()
		result, path, err := v.Verify(t.Context(), body, "image", "image/jpeg", tc.limit)
		if tc.tooLarge {
			if !errors.Is(err, creativemedia.ErrSizeLimit) || path != "" {
				t.Fatalf("expected size error, got %v", err)
			}
		} else {
			if err != nil {
				t.Fatal(err)
			}
			if result.Size != tc.bytes || result.Width == nil || *result.Width != 10240 || result.Height == nil || *result.Height != 10240 || result.Display == nil {
				t.Fatalf("incomplete verification: size=%d", result.Size)
			}
			t.Logf("display=%dx%d %s bytes=%d", result.Display.Width, result.Display.Height, result.Display.Mime, result.Display.Size)
			for _, p := range []string{path, result.Display.Path} {
				if err := os.Remove(p); err != nil {
					t.Fatal(err)
				}
			}
		}
		entries, err := os.ReadDir(root)
		if err != nil || len(entries) != 0 {
			t.Fatalf("temporary files left: %d, %v", len(entries), err)
		}
		t.Logf("input=%d limit=%d rejected=%t elapsed=%v tempFiles=0", tc.bytes, tc.limit, tc.tooLarge, time.Since(start))
	}
}
