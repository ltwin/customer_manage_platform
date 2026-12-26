//go:build shootdemo

package main

import "testing"

func TestShootDemoV15ImageCredentials(t *testing.T) {
	const krill = "KRILL_AI_API_KEY"
	const ai = "AICODEWITH_API_KEY"
	t.Setenv(krill, "local-stub")
	t.Setenv(ai, "image-stub")
	if value, ok := v15ImageCredential(krill); ok || value != "" {
		t.Fatal("chat credential was forwarded to image generation")
	}
	if value, ok := v15ImageCredential(ai); !ok || value != "image-stub" {
		t.Fatal("existing image route changed")
	}
}
