package creativeimagedoc

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"os/exec"
	"strings"
	"sync"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func sourceFixture(t *testing.T) ([]byte, string) {
	t.Helper()
	// Duplicate the first block, omit a transparent one and include a ragged
	// edge. Alpha-zero RGB in a visible block must survive the round trip.
	img := image.NewNRGBA(image.Rect(0, 0, 1537, 1))
	for _, x := range []int{0, 512} {
		img.SetNRGBA(x, 0, color.NRGBA{R: 9, G: 18, B: 27, A: 1})
		img.SetNRGBA(x+1, 0, color.NRGBA{R: 10, G: 20, B: 30})
	}
	img.SetNRGBA(1536, 0, color.NRGBA{R: 100, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	a := sha256.Sum256(img.Pix[:2048])
	b := sha256.Sum256(img.Pix[6144:])
	text := fmt.Sprintf("1537x1\n0,0:%x\n1,0:%x\n3,0:%x\n", a, a, b)
	return buf.Bytes(), fmt.Sprintf("%x", sha256.Sum256([]byte(text)))
}

func TestSourceDecode(t *testing.T) {
	data, want := sourceFixture(t)
	tiles, err := decodeSource(t.Context(), data, want)
	if err != nil || len(tiles) != 2 || tiles[0].Width != 512 || tiles[1].Width != 1 {
		t.Fatal(len(tiles), err)
	}
	for _, tile := range tiles {
		if err := verifyTile(bytes.NewReader(tile.wire), len(tile.wire), tile.TileDescriptor); err != nil {
			t.Fatal(err)
		}
	}
	for _, bad := range [][]byte{nil, []byte("unsupported"), data[:len(data)/2]} {
		if _, err := decodeSource(t.Context(), bad, want); !errors.Is(err, errSourceFallback) {
			t.Fatal(err)
		}
	}
	if _, err := decodeSource(t.Context(), data, strings.Repeat("0", 64)); !errors.Is(err, errSourceFallback) {
		t.Fatal(err)
	}
}

func TestSourceJPEG(t *testing.T) {
	if _, err := exec.LookPath("djpeg"); err != nil {
		t.Skip("optional JPEG decoder unavailable")
	}
	img := image.NewGray(image.Rect(0, 0, 1, 513))
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	raw := []byte{0, 0, 0, 255}
	text := fmt.Sprintf("1x513\n0,0:%x\n0,1:%x\n", sha256.Sum256(bytes.Repeat(raw, 512)), sha256.Sum256(raw))
	tiles, err := decodeSource(t.Context(), buf.Bytes(), fmt.Sprintf("%x", sha256.Sum256([]byte(text))))
	if err != nil || len(tiles) != 2 {
		t.Fatal(len(tiles), err)
	}
}

func TestSourceImportSettlement(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	data, digest := sourceFixture(t)
	ctx := t.Context()
	if ok, err := r.service.ImportSource(ctx, r.other, doc, digest, "", bytes.NewReader(data)); err == nil || ok {
		t.Fatal("wrong account accepted")
	}
	if _, err := r.service.ImportSource(ctx, r.scope, doc, digest, "rev", bytes.NewReader(data)); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("both source kinds accepted", err)
	}
	if ok, err := r.service.ImportSource(ctx, r.scope, doc, strings.Repeat("0", 64), "", bytes.NewReader(data)); err != nil || ok || r.mem.ObjectCount() != 0 {
		t.Fatal("mismatch published", err)
	}
	tiles, err := decodeSource(ctx, data, digest)
	if err != nil {
		t.Fatal(err)
	}
	// Two callers race on the same hash below the admission limit.
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if e := r.service.stageSourceTile(ctx, r.scope, doc, tiles[0]); e != nil {
				t.Error(e)
			}
		})
	}
	wg.Wait()
	r.checkBalance(t, int64(len(tiles[0].wire)))
	for range 2 {
		if ok, err := r.service.ImportSource(ctx, r.scope, doc, digest, "", bytes.NewReader(data)); err != nil || !ok {
			t.Fatal("retry", ok, err)
		}
		r.checkBalance(t, int64(len(tiles[0].wire)+len(tiles[1].wire)))
	}
	hits, err := LookupTiles(ctx, r.scope, doc, []TileDescriptor{tiles[0].TileDescriptor, tiles[1].TileDescriptor})
	if err != nil || hits[0].Status != "ready" || hits[1].Status != "ready" {
		t.Fatal(hits, err)
	}
	for i, v := range hits {
		r.checkTileBytes(t, v.TileID, tiles[i].wire)
	}
	r.sql(t, "UPDATE creative_image_tiles SET staged_expires_at=now()-interval '1 minute'")
	r.gc(t)
	r.checkBalance(t, int64(len(tiles[0].wire)+len(tiles[1].wire))) // readers still hold pins
	r.sql(t, "UPDATE creative_blob_read_pins SET expires_at=now()-interval '1 minute'")
	r.gc(t)
	r.sql(t, "UPDATE creative_blobs SET delete_after=now()-interval '1 minute'")
	r.gc(t)
	r.checkBalance(t, 0)
	if r.mem.ObjectCount() != 0 {
		t.Fatal("orphan source blobs survived collection")
	}
}

type interruptSource struct {
	versionedfs.Adapter
	cancel context.CancelFunc
}

func (f interruptSource) PublishVerified(ctx context.Context, key string, body io.Reader, n int64, mime string) (string, error) {
	f.cancel()
	return "", context.Canceled
}

func TestSourceCancelReleasesReservations(t *testing.T) {
	r := setupReplay(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	cfg := creativemedia.DefaultConfig()
	media, err := creativemedia.NewService(cfg, interruptSource{r.mem, cancel}, creativemedia.NewVerifier(cfg), bytes.Repeat([]byte{1}, 32), "/media")
	if err != nil {
		t.Fatal(err)
	}
	r.service.Media = media
	data, digest := sourceFixture(t)
	doc := r.doc(t)
	if ok, err := r.service.ImportSource(ctx, r.scope, doc, digest, "", bytes.NewReader(data)); ok || !errors.Is(err, context.Canceled) {
		t.Fatal(ok, err)
	}
	r.checkBalance(t, 0)
	r.sql(t, "UPDATE creative_media_quotas SET limit_bytes=1")
	if ok, err := r.service.ImportSource(t.Context(), r.scope, doc, digest, "", bytes.NewReader(data)); ok || !errors.Is(err, creativemedia.ErrQuota) {
		t.Fatal(ok, err)
	}
	r.checkBalance(t, 0)
}
