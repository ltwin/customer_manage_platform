package creativemedia

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

// ticketSigner issues short-lived, opaque, stateless capabilities bound to
// account, revision, role and purpose. Tickets never carry storage keys and
// every GET still re-checks the current usage grant.
type ticketSigner struct {
	key  []byte
	base string
}
type ticketClaims struct {
	Account   string `json:"a"`
	Revision  string `json:"r"`
	Role      string `json:"o"`
	Purpose   string `json:"p"`
	FileName  string `json:"n,omitempty"`
	ExpiresAt int64  `json:"e"`
}

func (t ticketSigner) sign(c ticketClaims) string {
	raw, _ := json.Marshal(c)
	payload := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, t.key)
	_, _ = mac.Write([]byte(payload))
	return payload + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
func (t ticketSigner) verify(token string, now time.Time) (ticketClaims, error) {
	payload, signature, ok := strings.Cut(token, ".")
	if !ok || len(token) > 2048 {
		return ticketClaims{}, ErrTicket
	}
	mac := hmac.New(sha256.New, t.key)
	_, _ = mac.Write([]byte(payload))
	want, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil || !hmac.Equal(want, mac.Sum(nil)) {
		return ticketClaims{}, ErrTicket
	}
	raw, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return ticketClaims{}, ErrTicket
	}
	var c ticketClaims
	if err := json.Unmarshal(raw, &c); err != nil || c.Account == "" || c.Revision == "" || now.Unix() >= c.ExpiresAt {
		return ticketClaims{}, ErrTicket
	}
	return c, nil
}

// NewPartSigner creates local upload authorization without constructing a media
// service or storage adapter. The key is copied so callers cannot mutate it.
func NewPartSigner(key []byte, base string) (func(string, string, int, time.Time) versionedfs.PartAuthorization, error) {
	if len(key) < 32 || base == "" {
		return nil, fmt.Errorf("invalid creative media part signer configuration")
	}
	return (ticketSigner{key: append([]byte(nil), key...)}).partSigner(base), nil
}

func (t ticketSigner) partSigner(base string) func(key, session string, part int, expires time.Time) versionedfs.PartAuthorization {
	return func(key, session string, part int, expires time.Time) versionedfs.PartAuthorization {
		token := t.sign(ticketClaims{Account: "part", Revision: key, Role: session, Purpose: strconv.Itoa(part), ExpiresAt: expires.Unix()})
		return versionedfs.PartAuthorization{Number: part, Method: "PUT", URL: base + "?token=" + url.QueryEscape(token), Headers: map[string]string{"Content-Type": "application/octet-stream"}, ExpiresAt: expires}
	}
}

// WriteLocalPart validates a signed local part upload and forwards the bytes.
func (s *Service) WriteLocalPart(ctx context.Context, token string, body io.Reader) error {
	c, err := s.tickets.verify(token, time.Now())
	if err != nil || c.Account != "part" {
		return ErrTicket
	}
	writer, ok := s.adapter.(versionedfs.LocalPartWriter)
	if !ok {
		return ErrTicket
	}
	part, err := strconv.Atoi(c.Purpose)
	if err != nil {
		return ErrTicket
	}
	_, err = writer.WritePart(ctx, c.Revision, c.Role, part, body, s.cfg.PartSize)
	return err
}

// IssueTicket authorizes browser media tags for one revision/role/purpose.
// It checks usage in a read-only snapshot without any lock: a ticket holds
// nothing, and Open re-checks usage under the barrier before every read.
func (s *Service) IssueTicket(ctx context.Context, scope store.AccountScope, in TicketInput) (Ticket, error) {
	if in.ContentRevisionID == "" || in.Role != "original" && in.Role != "display" && in.Role != "thumbnail" || in.Purpose != "display" && in.Purpose != "download" || len(in.FileName) > 255 {
		return Ticket{}, creativeops.ErrValidation
	}
	var media creativecontent.MediaObject
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		r, err := creativecontent.ReadInSnapshot(ctx, tx, in.ContentRevisionID, "display")
		if err != nil {
			return err
		}
		media, err = mediaForRole(r.Media, in.Role)
		return err
	})
	if errors.Is(err, creativecontent.ErrMissingRoot) {
		err = creativecontent.ErrNotFound
	}
	if err != nil {
		return Ticket{}, err
	}
	expires := ticketExpiry(time.Now(), s.cfg.TicketTTL)
	token := s.tickets.sign(ticketClaims{Account: scope.AccountID(), Revision: in.ContentRevisionID, Role: in.Role, Purpose: in.Purpose, FileName: in.FileName, ExpiresAt: expires.Unix()})
	return Ticket{URL: s.tickets.base + "/" + url.PathEscape(in.ContentRevisionID) + "/" + in.Role + "?ticket=" + url.QueryEscape(token), ExpiresAt: expires, Mime: media.Mime, ByteSize: media.ByteSize}, nil
}

func mediaForRole(objects []creativecontent.MediaObject, role string) (creativecontent.MediaObject, error) {
	for _, m := range objects {
		if m.Role == role {
			return m, nil
		}
	}
	return creativecontent.MediaObject{}, creativecontent.ErrNotFound
}

// ticketExpiry rounds the expiry up to a boundary of half the TTL, so a ticket
// lives between ttl and 1.5*ttl. Every request for the same media within one
// window signs identical claims: the URL, and the browser's cached copy of it,
// survive page reloads instead of changing with each issue.
func ticketExpiry(now time.Time, ttl time.Duration) time.Time {
	window := ttl / 2
	if window < time.Second {
		return now.Add(ttl)
	}
	return now.Add(ttl).Truncate(window).Add(window)
}

// browserCacheMaxBytes bounds what a browser may keep: display renditions and
// thumbnails fit, so the private cache never fills with originals.
const browserCacheMaxBytes = 4 << 20

// Stream is an authorized, version-fixed reader plus the headers a handler
// needs. Close releases the storage reader; the read pin expires on its own.
type Stream struct {
	Body        io.ReadCloser
	Mime        string
	Size        int64
	ETag        string
	Range       *versionedfs.ByteRange
	FileName    string
	Download    bool
	PinID       string
	Unavailable bool
	// CacheUntil is the ticket's expiry when the browser may keep the bytes;
	// zero means never store them.
	CacheUntil time.Time
}

// CacheControl lets the browser keep a displayed image until its ticket
// expires. The ticket is part of the URL and a revision's bytes never change,
// so a cached copy is immutable and never outlives its authorization: a
// revoked grant stops showing once the ticket lapses. Originals that have a
// display rendition, downloads, video and large files are never stored.
func (s *Stream) CacheControl(now time.Time) string {
	if s.CacheUntil.IsZero() {
		return "private, no-store"
	}
	age := int64(s.CacheUntil.Sub(now) / time.Second)
	if age <= 0 {
		return "private, no-store"
	}
	return "private, max-age=" + strconv.FormatInt(age, 10) + ", immutable"
}

// browserCacheable reports whether the role is what the canvas shows: a display
// rendition or thumbnail, or an original small enough to have none.
func browserCacheable(purpose string, media creativecontent.MediaObject, all []creativecontent.MediaObject) bool {
	if purpose != "display" || !strings.HasPrefix(media.Mime, "image/") || media.ByteSize > browserCacheMaxBytes {
		return false
	}
	if media.Role != "original" {
		return true
	}
	for _, m := range all {
		if m.Role == "display" {
			return false
		}
	}
	return true
}

// Open validates the ticket, re-checks usage inside a transaction, records a
// read pin and opens the exact blob version. The transaction holds the account
// barrier shared and its rows FOR SHARE: reads run concurrently, while GC and
// writers, which take the barrier exclusively, cannot interleave with the
// check and the pin. The account comes from the ticket
// (it was issued to an authenticated session), never from the request. The
// range is chosen after the size is known so authorization happens once and
// the storage object is opened once.
func (s *Service) Open(ctx context.Context, scopeFor func(account string) store.AccountScope, token, revisionID, role string, chooseRange func(size int64) (*versionedfs.ByteRange, error)) (*Stream, error) {
	c, err := s.tickets.verify(token, time.Now())
	if err != nil || c.Account == "part" || c.Revision != revisionID || c.Role != role {
		return nil, ErrTicket
	}
	return s.openAuthorized(ctx, scopeFor(c.Account), c, chooseRange)
}

// OpenImageOriginal uses the authenticated account and the same live usage
// check, read pin and immutable object version as a browser display ticket.
func (s *Service) OpenImageOriginal(ctx context.Context, scope store.AccountScope, revision string) (*Stream, error) {
	return s.openAuthorized(ctx, scope, ticketClaims{Revision: revision, Role: "original", Purpose: "display"}, nil)
}

func (s *Service) openAuthorized(ctx context.Context, scope store.AccountScope, c ticketClaims, chooseRange func(int64) (*versionedfs.ByteRange, error)) (*Stream, error) {
	revisionID, role := c.Revision, c.Role
	var media creativecontent.MediaObject
	var key, version string
	var cacheable bool
	pin := "ccpn_" + uuid.NewString()
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		r, err := creativecontent.RequireUsableShared(ctx, tx, revisionID, "display")
		if err != nil {
			return err
		}
		media, err = mediaForRole(r.Media, role)
		if err != nil {
			return err
		}
		cacheable = browserCacheable(c.Purpose, media, r.Media)
		var state string
		var objectVersion *string
		if err := tx.QueryRowForShare(ctx, "creative_blobs", "state,object_key,object_version", "id=$2", media.BlobID).Scan(&state, &key, &objectVersion); err != nil {
			return err
		}
		if state != "ready" || objectVersion == nil {
			return creativecontent.ErrNotFound
		}
		version = *objectVersion
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		owner := "display"
		if c.Purpose == "download" {
			owner = "download"
		}
		return tx.Insert(ctx, "creative_blob_read_pins", []string{"id", "blob_id", "owner_kind", "expires_at"}, pin, media.BlobID, owner, now.Add(s.cfg.ReadPinTTL))
	})
	if errors.Is(err, creativecontent.ErrMissingRoot) || errors.Is(err, store.ErrNoRows) {
		err = creativecontent.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var rng *versionedfs.ByteRange
	if chooseRange != nil {
		rng, err = chooseRange(media.ByteSize)
		if err != nil {
			return &Stream{Mime: media.Mime, Size: media.ByteSize, PinID: pin}, err
		}
	}
	if rng != nil && (rng.Start < 0 || rng.End < rng.Start || rng.End >= media.ByteSize) {
		return &Stream{Mime: media.Mime, Size: media.ByteSize, PinID: pin}, ErrRange
	}
	body, stat, err := s.adapter.OpenVersion(ctx, key, version, rng)
	if err != nil {
		return nil, err
	}
	if rng == nil && stat.Size != media.ByteSize {
		_ = body.Close()
		return nil, creativecontent.ErrNotFound
	}
	name := c.FileName
	if name == "" {
		name = revisionID
	}
	stream := &Stream{Body: body, Mime: media.Mime, Size: media.ByteSize, ETag: media.BlobID + ":" + version, Range: rng, FileName: name, Download: c.Purpose == "download", PinID: pin}
	if cacheable {
		stream.CacheUntil = time.Unix(c.ExpiresAt, 0)
	}
	return stream, nil
}

// RenewPin extends an active read; failures let the pin lapse naturally.
func (s *Service) RenewPin(ctx context.Context, scope store.AccountScope, pin string) error {
	return scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		n, err := tx.Update(ctx, "creative_blob_read_pins", "expires_at=$2", "id=$3 AND expires_at>clock_timestamp()", now.Add(s.cfg.ReadPinTTL), pin)
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrTicket
		}
		return nil
	})
}
