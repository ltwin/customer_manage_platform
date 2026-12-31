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

func TestShootDemoV38Workspace(t *testing.T) {
	t.Setenv("EXPO_DEMO", "v38")
	var d demo
	if err := d.selectVersion(); err != nil {
		t.Fatal(err)
	}
	if d.version != "v38" || d.origin != "http://127.0.0.1:8818" || d.api != "127.0.0.1:18818" || !d.director || !usesIntent(d.version) {
		t.Fatalf("unexpected workspace %q %q %q", d.version, d.origin, d.api)
	}
}

func TestShootDemoV39Workspace(t *testing.T) {
	t.Setenv("EXPO_DEMO", "v39")
	var d demo
	if err := d.selectVersion(); err != nil {
		t.Fatal(err)
	}
	if d.version != "v39" || d.origin != "http://127.0.0.1:8819" || d.api != "127.0.0.1:18819" || !d.director || !usesIntent(d.version) {
		t.Fatalf("unexpected workspace %q %q %q", d.version, d.origin, d.api)
	}
}

func TestShootDemoV40Workspace(t *testing.T) {
	t.Setenv("EXPO_DEMO", "v40")
	var d demo
	if err := d.selectVersion(); err != nil {
		t.Fatal(err)
	}
	if d.version != "v40" || d.origin != "http://127.0.0.1:8820" || d.api != "127.0.0.1:18820" || !d.director || !usesIntent(d.version) {
		t.Fatalf("unexpected workspace %q %q %q", d.version, d.origin, d.api)
	}
}

func TestShootDemoV41Workspace(t *testing.T) {
	t.Setenv("EXPO_DEMO", "v41")
	var d demo
	if err := d.selectVersion(); err != nil {
		t.Fatal(err)
	}
	if d.version != "v41" || d.origin != "http://127.0.0.1:8821" || d.api != "127.0.0.1:18821" || !d.director || !usesIntent(d.version) {
		t.Fatalf("unexpected workspace %q %q %q", d.version, d.origin, d.api)
	}
}

func TestShootDemoV42Workspace(t *testing.T) {
	t.Setenv("EXPO_DEMO", "v42")
	var d demo
	if err := d.selectVersion(); err != nil {
		t.Fatal(err)
	}
	if d.version != "v42" || d.origin != "http://127.0.0.1:8822" || d.api != "127.0.0.1:18822" || !d.director || !usesIntent(d.version) {
		t.Fatalf("unexpected workspace %q %q %q", d.version, d.origin, d.api)
	}
}
