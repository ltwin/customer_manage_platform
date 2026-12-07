package creativemedia

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"strings"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativegraph"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const webImageEvidenceMaxRunes = 500

// WebImageAdmitFunc checks run lease, epoch, and consent inside a short DB
// transaction BEFORE media write locks are acquired, preserving canonical lock
// order (run/consent -> creative write/library -> import).
type WebImageAdmitFunc func(ctx context.Context, tx store.TxAccountScope) error

// PreparedWebImage is an opaque account-bound handle for one verified web image
// stored in creative_generation_imports and ready to commit inside a canvas
// transaction. Private fields prevent callers from forging blobs or crossing
// account boundaries.
type PreparedWebImage struct {
	media    PreparedMediaImport
	imageURL string
	pageURL  string
}

func (p PreparedWebImage) Width() int {
	if p.media.verified.Width == nil {
		return 0
	}
	return *p.media.verified.Width
}

func (p PreparedWebImage) Height() int {
	if p.media.verified.Height == nil {
		return 0
	}
	return *p.media.verified.Height
}

func (p PreparedWebImage) ByteSize() int64  { return p.media.verified.Size }
func (p PreparedWebImage) Mime() string     { return p.media.verified.Mime }
func (p PreparedWebImage) ImageURL() string { return p.imageURL }
func (p PreparedWebImage) PageURL() string  { return p.pageURL }

// WebImageImporter binds a media Service and a restricted WebImageOpener so
// composition roots (cmd/server, cmd/creative-worker) can inject web image
// importing into creativeagent without exposing downloaders to account input.
type WebImageImporter struct {
	media  *Service
	opener WebImageOpener
}

// NewWebImageImporter creates a WebImageImporter. Passing nil opener uses the
// production restricted WebImageFetcher.
func NewWebImageImporter(media *Service, opener WebImageOpener) (*WebImageImporter, error) {
	if media == nil {
		return nil, errors.New("creative media web image importer requires media service")
	}
	if opener == nil {
		opener = NewWebImageFetcher()
	}
	return &WebImageImporter{media: media, opener: opener}, nil
}

func (w *WebImageImporter) PrepareWebImage(ctx context.Context, scope store.AccountScope, identity, imageURL, pageURL string, admitInTx WebImageAdmitFunc) (PreparedWebImage, error) {
	return w.media.PrepareWebImage(ctx, scope, identity, imageURL, pageURL, w.opener, admitInTx)
}

func (w *WebImageImporter) CommitWebImageInTx(ctx context.Context, tx store.TxAccountScope, p PreparedWebImage, rights creativecontent.RightsDeclarationInput, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
	return w.media.CommitWebImageInTx(ctx, tx, p, rights, retain)
}

func (w *WebImageImporter) AbortPreparedWebImage(ctx context.Context, scope store.AccountScope, p PreparedWebImage) error {
	return w.media.AbortPreparedWebImage(ctx, scope, p)
}

// SanitizeWebURL strips credentials, query strings, and fragments from a URL
// for safe logging, tool output, and rights evidence summaries. Malformed URLs
// collapse to creativecontent.WebURLInvalidPlaceholder without echoing input.
func SanitizeWebURL(raw string) string {
	return creativecontent.SanitizeWebURL(raw)
}

// WebImageEvidenceSummary builds a sanitized provenance note (<= 500 runes)
// that keeps page_url first so long image URLs cannot crowd out the source page.
func WebImageEvidenceSummary(pageURL, imageURL string) string {
	safePage := creativecontent.SanitizeWebURL(pageURL)
	safeImage := creativecontent.SanitizeWebURL(imageURL)
	var summary string
	switch {
	case safePage != "" && safeImage != "":
		summary = "网页导入 来源页：" + safePage + " 图片：" + safeImage
	case safePage != "":
		summary = "网页导入 来源页：" + safePage
	case safeImage != "":
		summary = "网页导入 图片：" + safeImage
	default:
		summary = "网页导入"
	}
	return truncateRunes(summary, webImageEvidenceMaxRunes)
}

func truncateRunes(s string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= limit {
		return s
	}
	return string(runes[:limit])
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// takeOverStoredImportInTx atomically advances epoch when reusing an existing
// stored import, fencing any evicted worker's late AbortPreparedWebImage or
// CommitWebImageInTx carrying the previous epoch.
func takeOverStoredImportInTx(ctx context.Context, tx store.TxAccountScope, p *PreparedMediaImport) error {
	n, err := tx.Update(ctx, "creative_generation_imports", "epoch=epoch+1,updated_at=clock_timestamp()", "id=$2 AND epoch=$3 AND state='stored'", p.id, p.epoch)
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrEpoch
	}
	p.epoch++
	return nil
}

// PrepareWebImage fetches a public web image outside any DB transaction,
// sniffs and verifies JPEG/PNG/WebP bytes with pre-decode pixel limits and a
// 20 MiB cap, and publishes the verified blobs into creative_generation_imports
// (state = 'stored'). Re-running with the same identity reuses an already
// stored/ready import without re-fetching from the web and atomically bumps
// epoch on stored takeover to fence any evicted worker's late abort.
func (s *Service) PrepareWebImage(ctx context.Context, scope store.AccountScope, identity, imageURL, pageURL string, opener WebImageOpener, admitInTx WebImageAdmitFunc) (PreparedWebImage, error) {
	if identity == "" || len(identity) > 1024 {
		return PreparedWebImage{}, creativeops.ErrValidation
	}
	limit := min(WebImageMaxBytes, s.verifier.MaxBytes("image"))
	if limit < 1 {
		return PreparedWebImage{}, ErrSizeLimit
	}
	if opener == nil {
		opener = NewWebImageFetcher()
	}
	rawURL := strings.TrimSpace(imageURL)
	if rawURL == "" {
		return PreparedWebImage{}, &WebImageError{Reason: WebImageReasonUnsupportedURL}
	}
	safeImage := SanitizeWebURL(rawURL)
	safePage := SanitizeWebURL(pageURL)

	sum := sha256.Sum256([]byte("web_image:" + identity))
	id := "ccgi_" + hex.EncodeToString(sum[:])
	hash := creativegraph.Hash(creativegraph.Canonical([]any{"web_image", identity, rawURL, limit}))

	// Fast-path: check run admission, serialize against AbortPreparedWebImage
	// under LockCreativeWrite + FOR UPDATE, and reuse an already stored/ready
	// import on fault recovery without hitting the remote origin again.
	var existing PreparedMediaImport
	var found bool
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		// Take the bare account write barrier before caller admission callback
		// so a callback taking inner row locks can never invert L1 -> inner.
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		if admitInTx != nil {
			if err := admitInTx(ctx, tx); err != nil {
				return err
			}
		}
		p, err := readGeneratedImport(ctx, tx, id)
		if errors.Is(err, store.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if p.identity != hash {
			return ErrState
		}
		if p.state == "ready" {
			existing, found = p, true
			return nil
		}
		if p.state == "stored" {
			if err := takeOverStoredImportInTx(ctx, tx, &p); err != nil {
				return err
			}
			existing, found = p, true
			return nil
		}
		var lease *time.Time
		if err = tx.QueryRow(ctx, "creative_generation_imports", "lease_until", "id=$2", id).Scan(&lease); err != nil {
			return err
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		if lease != nil && now.Before(*lease) {
			return ErrEpoch
		}
		return nil
	})
	if err != nil {
		return PreparedWebImage{}, err
	}
	if found {
		if existing.state == "stored" {
			if err := s.verifyStoredImport(ctx, existing); err != nil {
				return PreparedWebImage{}, err
			}
		}
		return PreparedWebImage{media: existing, imageURL: safeImage, pageURL: safePage}, nil
	}

	// Stage 1a: fetch and verify outside any DB transaction. Remote/policy/media
	// rejections return a classified *WebImageError without touching the DB.
	body, err := opener.Open(ctx, rawURL)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) {
			return PreparedWebImage{}, context.Canceled
		}
		if _, ok := WebImageReason(err); ok {
			return PreparedWebImage{}, err
		}
		return PreparedWebImage{}, &WebImageError{Reason: WebImageReasonUnreachable, Err: err}
	}
	cr := &countingReader{r: body}
	verified, tmp, err := s.verifier.Verify(ctx, cr, "image", "", limit)
	_ = body.Close()
	if err != nil {
		return PreparedWebImage{}, classifyVerifyError(ctx, cr.n, err)
	}
	displayPath := ""
	if verified.Display != nil {
		displayPath = verified.Display.Path
	}
	defer func() {
		_ = os.Remove(tmp)
		if displayPath != "" {
			_ = os.Remove(displayPath)
		}
	}()

	// Stage 1b: verify run admission, claim the import row, reserve quota, and
	// stage verifying blobs.
	var p PreparedMediaImport
	alreadyDone := false
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		if admitInTx != nil {
			if err := admitInTx(ctx, tx); err != nil {
				return err
			}
		}
		if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
			return err
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		nextLease := now.Add(generationImportLease)
		p, err = readGeneratedImport(ctx, tx, id)
		switch {
		case errors.Is(err, store.ErrNoRows):
			if err = tx.Insert(ctx, "creative_generation_imports", []string{"id", "identity_hash", "state", "lease_until"}, id, hash, "writing", nextLease); err != nil {
				return err
			}
			p = PreparedMediaImport{account: scope.AccountID(), id: id, identity: hash, state: "writing", epoch: 1}
		case err != nil:
			return err
		default:
			if p.identity != hash {
				return ErrState
			}
			if p.state == "ready" {
				alreadyDone = true
				return nil
			}
			if p.state == "stored" {
				if err := takeOverStoredImportInTx(ctx, tx, &p); err != nil {
					return err
				}
				alreadyDone = true
				return nil
			}
			var lease *time.Time
			if err = tx.QueryRow(ctx, "creative_generation_imports", "lease_until", "id=$2", id).Scan(&lease); err != nil {
				return err
			}
			if lease != nil && now.Before(*lease) {
				return ErrEpoch
			}
			if err = resetImportInTx(ctx, tx, &p, now, &nextLease); err != nil {
				return err
			}
		}
		return s.reserveAndStageImportInTx(ctx, tx, &p, verified)
	})
	if err != nil {
		return PreparedWebImage{}, err
	}
	if alreadyDone {
		if p.state == "stored" {
			if err := s.verifyStoredImport(ctx, p); err != nil {
				return PreparedWebImage{}, err
			}
		}
		return PreparedWebImage{media: p, imageURL: safeImage, pageURL: safePage}, nil
	}

	// Stage 1c: publish verified blobs to versioned storage and transition to stored.
	if err := s.publishImportBlobs(ctx, scope, &p, tmp, verified); err != nil {
		finishCtx, finishCancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer finishCancel()
		cleanupErr := scope.WithTxScope(finishCtx, func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(finishCtx); err != nil {
				return err
			}
			current, err := readGeneratedImport(finishCtx, tx, p.id)
			if errors.Is(err, store.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			if current.epoch != p.epoch || current.state != "writing" {
				return nil
			}
			now, err := tx.CreativeNow(finishCtx)
			if err != nil {
				return err
			}
			return resetImportInTx(finishCtx, tx, &current, now, nil)
		})
		return PreparedWebImage{}, errors.Join(err, cleanupErr)
	}
	return PreparedWebImage{media: p, imageURL: safeImage, pageURL: safePage}, nil
}

func classifyVerifyError(ctx context.Context, bytesRead int64, err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) {
		return context.Canceled
	}
	var we *WebImageError
	if errors.As(err, &we) {
		return we
	}
	if errors.Is(err, ErrUnsupported) {
		return &WebImageError{Reason: WebImageReasonNotImage, Err: err}
	}
	if errors.Is(err, ErrSizeLimit) {
		if bytesRead == 0 {
			return &WebImageError{Reason: WebImageReasonNotImage, Err: err}
		}
		return &WebImageError{Reason: WebImageReasonTooLarge, Err: err}
	}
	return err
}

// CommitWebImageInTx commits a prepared web image into creative_content_revisions
// inside the caller's transaction (after project/canvas locks). Rights default
// via OrDefault() and evidence_summary prioritizes the sanitized page_url.
func (s *Service) CommitWebImageInTx(ctx context.Context, tx store.TxAccountScope, p PreparedWebImage, rights creativecontent.RightsDeclarationInput, retain func(creativecontent.Revision) error) (creativecontent.Revision, error) {
	rights = rights.OrDefault()
	if strings.TrimSpace(rights.EvidenceSummary) == "" {
		rights.EvidenceSummary = WebImageEvidenceSummary(p.pageURL, p.imageURL)
	} else {
		rights.EvidenceSummary = truncateRunes(strings.TrimSpace(rights.EvidenceSummary), webImageEvidenceMaxRunes)
	}
	return s.commitMediaImportInTx(ctx, tx, p.media, rights, retain)
}

// AbortPreparedWebImage releases an uncommitted stored import so its reserved
// quota is returned immediately and its verifying blobs move to GC deletion.
// Already committed or superseded (epoch-bumped) imports are left untouched.
func (s *Service) AbortPreparedWebImage(ctx context.Context, scope store.AccountScope, p PreparedWebImage) error {
	if p.media.id == "" || p.media.account != scope.AccountID() {
		return nil
	}
	return scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		current, err := readGeneratedImport(ctx, tx, p.media.id)
		if errors.Is(err, store.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if current.identity != p.media.identity || current.epoch != p.media.epoch || current.state != "stored" {
			return nil
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		return resetImportInTx(ctx, tx, &current, now, nil)
	})
}
