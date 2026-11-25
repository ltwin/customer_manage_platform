package creativemedia

import "testing"

// DefaultConfig accepts up to 10240² total pixels and 20000px per side.
func TestDefaultConfigImageLimits(t *testing.T) {
	cfg := DefaultConfig()
	if cfg.ImageMaxBytes != 50<<20 {
		t.Fatalf("ImageMaxBytes = %d, want %d", cfg.ImageMaxBytes, 50<<20)
	}
	if cfg.MaxImageEdge != 20000 {
		t.Fatalf("MaxImageEdge = %d, want 20000", cfg.MaxImageEdge)
	}
	if cfg.MaxImagePixels != 10240*10240 {
		t.Fatalf("MaxImagePixels = %d, want %d", cfg.MaxImagePixels, 10240*10240)
	}
	v := NewVerifier(cfg)
	if !v.validDimensions(10240, 10240) {
		t.Fatal("10240 × 10240 refused")
	}
	if v.validDimensions(10240, 10241) {
		t.Fatal("10240 × 10241 accepted")
	}
	if !v.validDimensions(20000, 5242) {
		t.Fatal("20000 × 5242 refused")
	}
	if v.validDimensions(20001, 1) {
		t.Fatal("20001 × 1 accepted")
	}
}
