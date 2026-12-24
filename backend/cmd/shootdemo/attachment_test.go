//go:build shootdemo

package main

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestShootDemoAttachmentImmutable(t *testing.T) {
	p := filepath.Join(t.TempDir(), "account", "rev.json")
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() {
			if err := attachOnce(p, []byte("a")); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if err := attachOnce(p, []byte("b")); !errors.Is(err, os.ErrExist) {
		t.Fatalf("replacement: %v", err)
	}
	b, err := os.ReadFile(p)
	if err != nil || string(b) != "a" {
		t.Fatalf("read: %q, %v", b, err)
	}
}
