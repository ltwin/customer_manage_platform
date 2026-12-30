//go:build shootdemo

package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/config"
	"github.com/samson/customer-manage-platform/backend/internal/platform/immutablefs"
)

// V34's offline mannequin pack covers skin, not the full material library.
// Only request published, content-addressed textures from the read-only
// catalogue. Verify before caching in this demo's own local store.
type studioTextures struct {
	*immutablefs.Local
	catalog *creativescene.BuiltinTextures
	files   map[string]creativescene.BuiltinTextureFile
}

func textureReader(local, assets config.Config) (*creativescene.BuiltinTextures, error) {
	disk, err := immutablefs.NewLocal(local.SceneTextureLocalRoot)
	if err != nil {
		return nil, err
	}
	catalog, err := creativescene.ComposeBuiltinTextures(assets)
	if err != nil {
		return nil, err
	}
	files := make(map[string]creativescene.BuiltinTextureFile)
	for _, f := range creativescene.BuiltinTextureFiles() {
		files["scene-textures/"+f.Name] = f
	}
	return creativescene.NewBuiltinTextures(&studioTextures{Local: disk, catalog: catalog, files: files}), nil
}

func (s *studioTextures) Stat(ctx context.Context, key string) (immutablefs.Metadata, error) {
	meta, err := s.Local.Stat(ctx, key)
	f, listed := s.files[key]
	if !errors.Is(err, immutablefs.ErrNotFound) || !listed {
		return meta, err
	}
	r, size, err := s.catalog.Open(ctx, f.Name)
	if err != nil {
		return meta, err
	}
	defer func() { _ = r.Close() }()
	if size != f.Bytes {
		return meta, fmt.Errorf("unexpected size for %s", f.Name)
	}
	body, err := io.ReadAll(io.LimitReader(r, size+1))
	if err != nil {
		return meta, err
	}
	expected := strings.TrimSuffix(f.Name, path.Ext(f.Name))
	sum := sha256.Sum256(body)
	if int64(len(body)) != size || hex.EncodeToString(sum[:]) != expected {
		return meta, fmt.Errorf("invalid published texture %s", f.Name)
	}
	stored, _, err := s.PutImmutable(ctx, key, body, immutablefs.Metadata{Size: size, MediaType: creativescene.BuiltinTextureMediaType(f.Name), Checksum: "sha256-" + expected})
	return stored, err
}
