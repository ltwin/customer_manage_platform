//go:build shootdemo

package llmgateway

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"strings"
	"testing"
)

type frozenDemoFile string

func (f frozenDemoFile) OpenGenerationReference(context.Context, GenerationReference) (io.ReadCloser, error) {
	return io.NopCloser(strings.NewReader(string(f))), nil
}
func TestShootDemoLocalReferences(t *testing.T) {
	source := frozenDemoFile("abc")
	ref := GenerationReference{Kind: GenerationImage, MIME: "image/png", ByteSize: 3, Digest: fmt.Sprintf("%x", sha256.Sum256([]byte(source)))}
	if got, err := inlineShootImage(t.Context(), source, ref); err != nil || got != "data:image/png;base64,YWJj" {
		t.Fatal(got, err)
	}
	if _, err := inlineShootImage(t.Context(), frozenDemoFile("bad"), ref); err == nil {
		t.Fatal("accepted edited input")
	}
	ref.ByteSize = 10_000_001
	if _, err := inlineShootImage(t.Context(), nil, ref); err == nil {
		t.Fatal("accepted oversized input")
	}
}
