package creativemedia_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type stubWebOpener struct {
	open  func(ctx context.Context, rawURL string) (io.ReadCloser, error)
	calls int
}

func (s *stubWebOpener) Open(ctx context.Context, rawURL string) (io.ReadCloser, error) {
	s.calls++
	return s.open(ctx, rawURL)
}

func makeJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: 80, G: 140, B: 220, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makePNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: 200, G: 90, B: 120, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// makePixelBombPNG crafts a tiny valid PNG header declaring dimensions beyond
// MaxImageEdge/MaxImagePixels so verify.go rejects it at image.DecodeConfig
// before full pixel allocation.
func makePixelBombPNG(width, height uint32) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'})
	var ihdr [13]byte
	binary.BigEndian.PutUint32(ihdr[0:4], width)
	binary.BigEndian.PutUint32(ihdr[4:8], height)
	ihdr[8] = 8 // bit depth
	ihdr[9] = 2 // RGB
	writeChunk := func(typ string, data []byte) {
		var lenBuf [4]byte
		binary.BigEndian.PutUint32(lenBuf[:], uint32(len(data)))
		buf.Write(lenBuf[:])
		buf.WriteString(typ)
		buf.Write(data)
		crc := crc32.NewIEEE()
		_, _ = crc.Write([]byte(typ))
		_, _ = crc.Write(data)
		var crcBuf [4]byte
		binary.BigEndian.PutUint32(crcBuf[:], crc.Sum32())
		buf.Write(crcBuf[:])
	}
	writeChunk("IHDR", ihdr[:])
	writeChunk("IEND", nil)
	return buf.Bytes()
}

func retainInChange(t *testing.T, ctx context.Context, tx store.TxAccountScope, changeID string) func(creativecontent.Revision) error {
	t.Helper()
	return func(r creativecontent.Revision) error {
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		return tx.Insert(ctx, "creative_change_content_refs", []string{"change_id", "content_revision_id", "expires_at"}, changeID, r.ID, now.AddDate(0, 0, 30))
	}
}

func TestPrepareAndCommitWebImageSniffingRightsAndRenditions(t *testing.T) {
	f := setup(t)
	cases := []struct {
		name     string
		body     []byte
		wantMime string
		wantW    int
		wantH    int
		imageURL string
		pageURL  string
		wantEv   string
	}{
		{
			name:     "png with page_url and query strings",
			body:     sample(t, "sample.png"),
			wantMime: "image/png",
			wantW:    64,
			wantH:    48,
			imageURL: "https://cdn.example.com/furina?token=secret#frag",
			pageURL:  "https://wiki.example.com/furina?utm=1#top",
			wantEv:   "网页导入 来源页：https://wiki.example.com/furina 图片：https://cdn.example.com/furina",
		},
		{
			name:     "jpeg without page_url",
			body:     makeJPEG(t, 120, 90),
			wantMime: "image/jpeg",
			wantW:    120,
			wantH:    90,
			imageURL: "https://cdn.example.com/no-ext?sig=abc",
			pageURL:  "",
			wantEv:   "网页导入 图片：https://cdn.example.com/no-ext",
		},
		{
			name:     "webp sniffed by bytes",
			body:     sample(t, "sample.webp"),
			wantMime: "image/webp",
			wantW:    386,
			wantH:    395,
			imageURL: "https://cdn.example.com/asset/123",
			pageURL:  "https://gallery.example.com/item/123",
			wantEv:   "网页导入 来源页：https://gallery.example.com/item/123 图片：https://cdn.example.com/asset/123",
		},
		{
			name:     "oversized edge creates display rendition",
			body:     makePNG(t, 1800, 1200),
			wantMime: "image/png",
			wantW:    1800,
			wantH:    1200,
			imageURL: "https://cdn.example.com/" + strings.Repeat("x", 600) + ".png?sig=secret",
			pageURL:  "https://wiki.example.com/tall-page",
		},
	}

	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			opener := &stubWebOpener{
				open: func(context.Context, string) (io.ReadCloser, error) {
					return io.NopCloser(bytes.NewReader(tc.body)), nil
				},
			}
			importer, err := creativemedia.NewWebImageImporter(f.svc, opener)
			if err != nil {
				t.Fatal(err)
			}
			prep, err := importer.PrepareWebImage(t.Context(), f.a, "run-1/step-1/"+string(rune('0'+i)), tc.imageURL, tc.pageURL, nil)
			if err != nil {
				t.Fatalf("PrepareWebImage: %v", err)
			}
			if prep.Mime() != tc.wantMime || prep.Width() != tc.wantW || prep.Height() != tc.wantH || prep.ByteSize() != int64(len(tc.body)) {
				t.Fatalf("prepared metadata mismatch: mime=%s %dx%d size=%d", prep.Mime(), prep.Width(), prep.Height(), prep.ByteSize())
			}

			changeID := "cwch_" + uuid.NewString()
			var rev creativecontent.Revision
			err = f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
				var e error
				rev, e = importer.CommitWebImageInTx(t.Context(), tx, prep, creativecontent.RightsDeclarationInput{}, retainInChange(t, t.Context(), tx, changeID))
				return e
			})
			if err != nil {
				t.Fatalf("CommitWebImageInTx: %v", err)
			}
			if rev.Kind != "image" || rev.ID == "" {
				t.Fatalf("unexpected revision: %+v", rev)
			}

			// Verify default rights and page_url-first sanitized evidence_summary.
			var sourceClass, rightsBasis, evidence string
			if err := f.db.QueryRow(`SELECT d.source_class, d.rights_basis, d.evidence_summary
				FROM creative_content_revisions r
				JOIN creative_rights_declarations d ON d.account_id=r.account_id AND d.id=r.rights_declaration_id
				WHERE r.account_id='media-a' AND r.id=$1`, rev.ID).Scan(&sourceClass, &rightsBasis, &evidence); err != nil {
				t.Fatal(err)
			}
			if sourceClass != "photographer_owned" || rightsBasis != "ownership_attested" {
				t.Fatalf("rights = %s/%s", sourceClass, rightsBasis)
			}
			if utf8.RuneCountInString(evidence) > 500 {
				t.Fatalf("evidence exceeds 500 runes: %d", utf8.RuneCountInString(evidence))
			}
			if tc.wantEv != "" && evidence != tc.wantEv {
				t.Fatalf("evidence = %q, want %q", evidence, tc.wantEv)
			}
			if tc.wantEv == "" && !strings.HasPrefix(evidence, "网页导入 来源页：https://wiki.example.com/tall-page 图片：") {
				t.Fatalf("long evidence lost page_url: %q", evidence)
			}
			if strings.Contains(evidence, "sig=") || strings.Contains(evidence, "token=") {
				t.Fatalf("evidence leaked query secret: %q", evidence)
			}

			// Must pass generation reference check (same as uploaded images).
			if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
				_, e := creativecontent.RequireGenerationReference(t.Context(), tx, rev.ID)
				return e
			}); err != nil {
				t.Fatalf("imported web image rejected as generation reference: %v", err)
			}
		})
	}
}

func TestPrepareWebImageRejectsNonImageEmptyOversizeAndPixelBomb(t *testing.T) {
	f := setupWithConfig(t, func(cfg *creativemedia.Config) {
		cfg.ImageMaxBytes = 4096
		cfg.QuotaLimitBytes = 2 << 20
	})
	cases := []struct {
		name string
		body []byte
		want string
	}{
		{"html page", []byte("<!doctype html><html><body>not an image</body></html>"), creativemedia.WebImageReasonNotImage},
		{"empty body", []byte{}, creativemedia.WebImageReasonNotImage},
		{"corrupt png", []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x01, 0x02}, creativemedia.WebImageReasonNotImage},
		{"exceeds byte limit", bytes.Repeat([]byte{0xff}, 4097), creativemedia.WebImageReasonTooLarge},
		{"pixel bomb exceeds max edge", makePixelBombPNG(25000, 25000), creativemedia.WebImageReasonTooLarge},
		{"pixel bomb exceeds max pixels", makePixelBombPNG(15000, 15000), creativemedia.WebImageReasonTooLarge},
	}

	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			opener := &stubWebOpener{
				open: func(context.Context, string) (io.ReadCloser, error) {
					return io.NopCloser(bytes.NewReader(tc.body)), nil
				},
			}
			_, err := f.svc.PrepareWebImage(t.Context(), f.a, "bad-run/step/"+string(rune('a'+i)), "https://cdn.example.com/bad.png", "", opener, nil)
			got, ok := creativemedia.WebImageReason(err)
			if !ok || got != tc.want {
				t.Fatalf("%s: err=%v reason=%q ok=%v, want %q", tc.name, err, got, ok, tc.want)
			}
		})
	}

	// Failed remote validations must not leave orphan rows in creative_generation_imports.
	var count int
	if err := f.db.QueryRow(`SELECT count(*) FROM creative_generation_imports WHERE account_id='media-a'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("expected 0 import rows after remote rejections, got %d", count)
	}
}

func TestPrepareWebImageRecoveryAbortQuotaAndCrossAccount(t *testing.T) {
	f := setupWithConfig(t, func(cfg *creativemedia.Config) {
		cfg.QuotaLimitBytes = 64 << 10
	})
	pngBytes := sample(t, "sample.png")
	opener := &stubWebOpener{
		open: func(context.Context, string) (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(pngBytes)), nil
		},
	}

	// 1. First prepare stores blobs and reserves quota; second prepare with same
	// identity reuses stored blobs without re-fetching or double-reserving, and
	// bumps epoch to fence the previous handle.
	p1, err := f.svc.PrepareWebImage(t.Context(), f.a, "run-r/step-1/0", "https://cdn.example.com/a.png", "https://wiki.example.com/a", opener, nil)
	if err != nil {
		t.Fatal(err)
	}
	if opener.calls != 1 {
		t.Fatalf("expected 1 fetch call, got %d", opener.calls)
	}
	var reservedAfter1 int64
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reservedAfter1); err != nil {
		t.Fatal(err)
	}
	if reservedAfter1 != int64(len(pngBytes)) {
		t.Fatalf("reserved_bytes=%d want %d", reservedAfter1, len(pngBytes))
	}

	p2, err := f.svc.PrepareWebImage(t.Context(), f.a, "run-r/step-1/0", "https://cdn.example.com/a.png", "https://wiki.example.com/a", opener, nil)
	if err != nil {
		t.Fatal(err)
	}
	if opener.calls != 1 {
		t.Fatalf("fault recovery re-fetched stored import: calls=%d", opener.calls)
	}
	var reservedAfter2 int64
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reservedAfter2); err != nil {
		t.Fatal(err)
	}
	if reservedAfter2 != reservedAfter1 {
		t.Fatalf("fault recovery double-reserved quota: %d -> %d", reservedAfter1, reservedAfter2)
	}

	// 2. Cross-account isolation: account B cannot commit or abort account A's handle.
	err = f.b.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, e := f.svc.CommitWebImageInTx(t.Context(), tx, p2, creativecontent.RightsDeclarationInput{}, retainInChange(t, t.Context(), tx, "cwch_"+uuid.NewString()))
		return e
	})
	if !errors.Is(err, creativemedia.ErrState) {
		t.Fatalf("cross-account commit err=%v, want ErrState", err)
	}
	if err := f.svc.AbortPreparedWebImage(t.Context(), f.b, p2); err != nil {
		t.Fatalf("cross-account abort err=%v", err)
	}
	// Account A's reservation must still be intact after B's no-op abort.
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reservedAfter2); err != nil {
		t.Fatal(err)
	}
	if reservedAfter2 != reservedAfter1 {
		t.Fatalf("account B disturbed account A reservation: %d", reservedAfter2)
	}

	// 3. Stale handle p1 (epoch=1) cannot abort p2 (epoch=2); aborting p2 releases reservation and fences p2.
	if err := f.svc.AbortPreparedWebImage(t.Context(), f.a, p1); err != nil {
		t.Fatalf("stale AbortPreparedWebImage(p1): %v", err)
	}
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reservedAfter2); err != nil {
		t.Fatal(err)
	}
	if reservedAfter2 != reservedAfter1 {
		t.Fatalf("stale abort p1 released active p2 reservation: %d", reservedAfter2)
	}
	if err := f.svc.AbortPreparedWebImage(t.Context(), f.a, p2); err != nil {
		t.Fatalf("AbortPreparedWebImage(p2): %v", err)
	}
	var reservedAfterAbort int64
	if err := f.db.QueryRow(`SELECT reserved_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reservedAfterAbort); err != nil {
		t.Fatal(err)
	}
	if reservedAfterAbort != 0 {
		t.Fatalf("reserved_bytes after abort = %d, want 0", reservedAfterAbort)
	}
	err = f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, e := f.svc.CommitWebImageInTx(t.Context(), tx, p2, creativecontent.RightsDeclarationInput{}, retainInChange(t, t.Context(), tx, "cwch_"+uuid.NewString()))
		return e
	})
	if !errors.Is(err, creativemedia.ErrEpoch) {
		t.Fatalf("commit after abort err=%v, want ErrEpoch", err)
	}

	// 4. Account quota exhaustion returns ErrQuota (NOT a WebImageError) with no leaked reservation.
	bigPNG := makePNG(t, 600, 600)
	if _, err := f.db.Exec(`UPDATE creative_media_quotas SET limit_bytes=100 WHERE account_id='media-a'`); err != nil {
		t.Fatal(err)
	}
	bigOpener := &stubWebOpener{
		open: func(context.Context, string) (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(bigPNG)), nil
		},
	}
	_, err = f.svc.PrepareWebImage(t.Context(), f.a, "run-r/step-2/0", "https://cdn.example.com/big.png", "", bigOpener, nil)
	if !errors.Is(err, creativemedia.ErrQuota) {
		t.Fatalf("quota exceeded err=%v, want ErrQuota", err)
	}
	if _, ok := creativemedia.WebImageReason(err); ok {
		t.Fatalf("ErrQuota must not be classified as WebImageError: %v", err)
	}
}

func TestPrepareWebImageTakeoverFencesStaleAbortAndAdmitInTx(t *testing.T) {
	f := setup(t)
	pngBytes := sample(t, "sample.png")
	opener := &stubWebOpener{
		open: func(context.Context, string) (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(pngBytes)), nil
		},
	}
	importer, err := creativemedia.NewWebImageImporter(f.svc, opener)
	if err != nil {
		t.Fatal(err)
	}

	// Worker A prepares stored import (epoch=1).
	identity := "run-takeover/step-1/0"
	pA, err := importer.PrepareWebImage(t.Context(), f.a, identity, "https://cdn.example.com/takeover.png?sig=secret", "https://alice:secret@wiki.example.com/%zz?k=v", nil)
	if err != nil {
		t.Fatal(err)
	}
	if pA.PageURL() != creativecontent.WebURLInvalidPlaceholder || strings.Contains(pA.PageURL(), "alice") || strings.Contains(pA.PageURL(), "secret") {
		t.Fatalf("malformed page URL was not collapsed safely: %q", pA.PageURL())
	}
	var epoch int64
	if err := f.db.QueryRow(`SELECT epoch FROM creative_generation_imports WHERE account_id='media-a'`).Scan(&epoch); err != nil {
		t.Fatal(err)
	}
	if epoch != 1 {
		t.Fatalf("initial epoch = %d, want 1", epoch)
	}

	// A rejected admitInTx aborts takeover BEFORE bumping epoch or fetching.
	errLeaseLost := errors.New("run lease lost")
	_, err = importer.PrepareWebImage(t.Context(), f.a, identity, "https://cdn.example.com/takeover.png?sig=secret", "https://alice:secret@wiki.example.com/%zz?k=v", func(context.Context, store.TxAccountScope) error {
		return errLeaseLost
	})
	if !errors.Is(err, errLeaseLost) {
		t.Fatalf("rejected admitInTx err = %v, want errLeaseLost", err)
	}
	if err := f.db.QueryRow(`SELECT epoch FROM creative_generation_imports WHERE account_id='media-a'`).Scan(&epoch); err != nil {
		t.Fatal(err)
	}
	if epoch != 1 || opener.calls != 1 {
		t.Fatalf("rejected admitInTx disturbed epoch=%d calls=%d", epoch, opener.calls)
	}

	// Worker B takes over same identity with passing admitInTx -> epoch=2, no re-fetch.
	admitCalls := 0
	pB, err := importer.PrepareWebImage(t.Context(), f.a, identity, "https://cdn.example.com/takeover.png?sig=secret", "https://alice:secret@wiki.example.com/%zz?k=v", func(context.Context, store.TxAccountScope) error {
		admitCalls++
		return nil
	})
	if err != nil {
		t.Fatalf("Worker B takeover: %v", err)
	}
	if admitCalls != 1 || opener.calls != 1 {
		t.Fatalf("takeover admitCalls=%d opener.calls=%d", admitCalls, opener.calls)
	}
	if err := f.db.QueryRow(`SELECT epoch FROM creative_generation_imports WHERE account_id='media-a'`).Scan(&epoch); err != nil {
		t.Fatal(err)
	}
	if epoch != 2 {
		t.Fatalf("epoch after Worker B takeover = %d, want 2", epoch)
	}

	// Evicted Worker A's late AbortPreparedWebImage(pA) must be a no-op.
	if err := importer.AbortPreparedWebImage(t.Context(), f.a, pA); err != nil {
		t.Fatalf("Worker A abort: %v", err)
	}
	var state string
	if err := f.db.QueryRow(`SELECT state, epoch FROM creative_generation_imports WHERE account_id='media-a'`).Scan(&state, &epoch); err != nil {
		t.Fatal(err)
	}
	if state != "stored" || epoch != 2 {
		t.Fatalf("Worker A late abort disturbed successor: state=%q epoch=%d", state, epoch)
	}

	// Worker B commits cleanly without ErrEpoch.
	var rev creativecontent.Revision
	err = f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var e error
		rev, e = importer.CommitWebImageInTx(t.Context(), tx, pB, creativecontent.RightsDeclarationInput{}, retainInChange(t, t.Context(), tx, "cwch_"+uuid.NewString()))
		return e
	})
	if err != nil || rev.ID == "" {
		t.Fatalf("Worker B commit failed: rev=%+v err=%v", rev, err)
	}
}
