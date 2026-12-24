//go:build shootdemo

package llmgateway

import (
	"context"
	"encoding/base64"
	"fmt"
)

// EnableShootDemoImages is called once before the local demo starts.
// https://docs.aicodewith.ai/zh/docs/models/gpt-image-2
func EnableShootDemoImages() {
	shootDemoReference = inlineShootImage
}

func inlineShootImage(ctx context.Context, opener GenerationReferenceOpener, ref GenerationReference) (string, error) {
	if ref.Kind != GenerationImage || ref.ByteSize < 1 || ref.ByteSize > 10_000_000 ||
		(ref.MIME != "image/jpeg" && ref.MIME != "image/png" && ref.MIME != "image/webp") {
		return "", fmt.Errorf("%w: local image must be JPEG, PNG or WebP up to 10 MB", ErrValidation)
	}
	data, err := readGenerationReference(ctx, opener, ref)
	if err != nil {
		return "", err
	}
	return "data:" + ref.MIME + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}
