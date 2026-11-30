package creativemedia

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
)

const (
	WebImageReasonUnsupportedURL = "unsupported_url"
	WebImageReasonRefusedAddress = "refused_address"
	WebImageReasonRedirectLimit  = "redirect_limit"
	WebImageReasonTimeout        = "timeout"
	WebImageReasonTooLarge       = "too_large"
	WebImageReasonNotImage       = "not_image"
	WebImageReasonHTTPStatus     = "http_status"
	WebImageReasonUnreachable    = "unreachable"
)

const (
	WebImageMaxBytes            int64 = 20 << 20 // 20 MiB
	WebImageMaxRedirects              = 3
	WebImageFetchTimeout              = 15 * time.Second
	webImageMaxHeaderBytes      int64 = 64 << 10
	webImageMaxIdleConns              = 64
	webImageMaxIdleConnsPerHost       = 2
	webImageIdleConnTimeout           = 30 * time.Second
	webImageUserAgent                 = "EurikaCreativeStudio/1.0 (WebImageImporter)"
)

// WebImageError classifies a remote web image fetch, policy, or verification
// failure into one of the contract reason codes.
type WebImageError struct {
	Reason     string
	StatusCode int
	Err        error
}

func (e *WebImageError) Error() string {
	if e.StatusCode > 0 {
		return fmt.Sprintf("web image %s (status %d)", e.Reason, e.StatusCode)
	}
	if e.Err != nil {
		return fmt.Sprintf("web image %s: %v", e.Reason, e.Err)
	}
	return "web image " + e.Reason
}

func (e *WebImageError) Unwrap() error { return e.Err }

// WebImageReason returns the contract failure reason when err is a
// WebImageError. Local/run failures (e.g. context.Canceled, ErrQuota) return
// false so callers can abort immediately.
func WebImageReason(err error) (string, bool) {
	var we *WebImageError
	if errors.As(err, &we) {
		return we.Reason, true
	}
	return "", false
}

// WebImageOpener fetches one public web image under SSRF, redirect, header,
// timeout, and byte-size limits.
type WebImageOpener interface {
	Open(ctx context.Context, rawURL string) (io.ReadCloser, error)
}

// WebImageFetcher downloads public web images with strict SSRF protection:
// only http/https on ports 80/443, no userinfo, no proxy, no cookies,
// per-connect Control verification of unmapped public unicast IPs on every hop,
// at most 3 redirects with Referer/Cookie/Authorization stripped, capped
// response headers, Accept-Encoding: identity (rejecting unexpected
// compression), bounded 15s timeout, and 20 MiB body limit.
type WebImageFetcher struct {
	client   *http.Client
	timeout  time.Duration
	maxBytes int64
}

type webImageFetcherConfig struct {
	timeout             time.Duration
	maxBytes            int64
	allowLocalDevFakeIP bool
	resolveIPs          func(ctx context.Context, host string) ([]netip.Addr, error)
	dial                func(ctx context.Context, network, address string) (net.Conn, error)
}

// WebImageFetcherOption configures optional behavior on WebImageFetcher.
type WebImageFetcherOption func(*webImageFetcherConfig)

// WithAllowLocalDevFakeIP permits non-IP domain names whose DNS resolves into
// the RFC 2544 benchmarking range (198.18.0.0/15), used by local-dev Fake-IP
// TUN proxies. Literal IP URLs, redirects to literal IPs, localhost hostnames,
// and all other non-public IP ranges remain strictly refused.
func WithAllowLocalDevFakeIP(allow bool) WebImageFetcherOption {
	return func(cfg *webImageFetcherConfig) {
		cfg.allowLocalDevFakeIP = allow
	}
}

// NewWebImageFetcher returns the production restricted web image downloader.
func NewWebImageFetcher() *WebImageFetcher {
	return NewWebImageFetcherWithOptions()
}

// NewWebImageFetcherWithOptions returns a restricted web image downloader with
// optional configuration overrides applied.
func NewWebImageFetcherWithOptions(opts ...WebImageFetcherOption) *WebImageFetcher {
	cfg := webImageFetcherConfig{
		timeout:  WebImageFetchTimeout,
		maxBytes: WebImageMaxBytes,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	return newWebImageFetcher(cfg)
}

func newWebImageFetcher(cfg webImageFetcherConfig) *WebImageFetcher {
	if cfg.timeout <= 0 {
		cfg.timeout = WebImageFetchTimeout
	}
	if cfg.maxBytes <= 0 {
		cfg.maxBytes = WebImageMaxBytes
	}
	allowFakeIP := cfg.allowLocalDevFakeIP
	transport := &http.Transport{
		Proxy:                  nil,
		TLSHandshakeTimeout:    10 * time.Second,
		ResponseHeaderTimeout:  cfg.timeout,
		MaxResponseHeaderBytes: webImageMaxHeaderBytes,
		DisableCompression:     true,
		MaxIdleConns:           webImageMaxIdleConns,
		MaxIdleConnsPerHost:    webImageMaxIdleConnsPerHost,
		IdleConnTimeout:        webImageIdleConnTimeout,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, &WebImageError{Reason: WebImageReasonUnsupportedURL, Err: err}
			}
			if port != "80" && port != "443" {
				return nil, &WebImageError{Reason: WebImageReasonUnsupportedURL}
			}
			if ip, err := netip.ParseAddr(host); err == nil {
				if !isPublicUnicastIP(ip) {
					return nil, &WebImageError{Reason: WebImageReasonRefusedAddress}
				}
			} else if isRefusedHostname(host) {
				return nil, &WebImageError{Reason: WebImageReasonRefusedAddress}
			}
			if cfg.resolveIPs != nil || cfg.dial != nil {
				if cfg.resolveIPs != nil {
					addrs, err := cfg.resolveIPs(ctx, host)
					if err != nil {
						return nil, err
					}
					if len(addrs) == 0 {
						return nil, &WebImageError{Reason: WebImageReasonUnreachable}
					}
					for _, addr := range addrs {
						if !isAllowedDialIP(addr, allowFakeIP) {
							return nil, &WebImageError{Reason: WebImageReasonRefusedAddress}
						}
					}
				}
				if cfg.dial != nil {
					return cfg.dial(ctx, network, address)
				}
			}
			dialer := net.Dialer{
				Timeout: 10 * time.Second,
				Control: func(_, addr string, _ syscall.RawConn) error {
					return checkWebImageDialControl(addr, allowFakeIP)
				},
			}
			return dialer.DialContext(ctx, network, address)
		},
	}
	client := &http.Client{
		Transport: transport,
		Jar:       nil,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > WebImageMaxRedirects {
				return &WebImageError{Reason: WebImageReasonRedirectLimit}
			}
			if err := validateWebImageParsedURL(req.URL); err != nil {
				return err
			}
			req.Header.Del("Referer")
			req.Header.Del("Cookie")
			req.Header.Del("Authorization")
			req.Header.Set("User-Agent", webImageUserAgent)
			req.Header.Set("Accept-Encoding", "identity")
			return nil
		},
	}
	return &WebImageFetcher{
		client:   client,
		timeout:  cfg.timeout,
		maxBytes: cfg.maxBytes,
	}
}

// Open validates rawURL and opens a bounded, uncompressed image response body.
func (f *WebImageFetcher) Open(ctx context.Context, rawURL string) (io.ReadCloser, error) {
	if errors.Is(ctx.Err(), context.Canceled) {
		return nil, ctx.Err()
	}
	u, err := validateWebImageURL(rawURL)
	if err != nil {
		return nil, err
	}
	sub, cancel := context.WithTimeout(ctx, f.timeout)
	req, err := http.NewRequestWithContext(sub, http.MethodGet, u.String(), nil)
	if err != nil {
		cancel()
		return nil, &WebImageError{Reason: WebImageReasonUnsupportedURL, Err: err}
	}
	req.Header.Set("User-Agent", webImageUserAgent)
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Set("Accept", "image/webp,image/png,image/jpeg,*/*;q=0.1")
	resp, err := f.client.Do(req)
	if err != nil {
		classified := classifyWebFetchError(ctx, sub, err)
		cancel()
		return nil, classified
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_ = resp.Body.Close()
		cancel()
		return nil, &WebImageError{Reason: WebImageReasonHTTPStatus, StatusCode: resp.StatusCode}
	}
	if enc, bad := hasUnexpectedContentEncoding(resp.Header); bad {
		_ = resp.Body.Close()
		cancel()
		return nil, &WebImageError{Reason: WebImageReasonUnreachable, Err: fmt.Errorf("unexpected content-encoding %q", enc)}
	}
	if resp.ContentLength > f.maxBytes {
		_ = resp.Body.Close()
		cancel()
		return nil, &WebImageError{Reason: WebImageReasonTooLarge}
	}
	return &webImageBody{
		rc:       resp.Body,
		ctx:      ctx,
		sub:      sub,
		cancel:   cancel,
		maxBytes: f.maxBytes,
	}, nil
}

type webImageBody struct {
	rc       io.ReadCloser
	ctx      context.Context
	sub      context.Context
	cancel   context.CancelFunc
	maxBytes int64
	read     int64
	closed   bool
}

func (b *webImageBody) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if b.read > b.maxBytes {
		return 0, &WebImageError{Reason: WebImageReasonTooLarge}
	}
	remaining := b.maxBytes - b.read
	if int64(len(p)) > remaining+1 {
		p = p[:remaining+1]
	}
	n, err := b.rc.Read(p)
	b.read += int64(n)
	if b.read > b.maxBytes {
		return 0, &WebImageError{Reason: WebImageReasonTooLarge}
	}
	if err != nil && !errors.Is(err, io.EOF) {
		return n, classifyWebFetchError(b.ctx, b.sub, err)
	}
	return n, err
}

func (b *webImageBody) Close() error {
	if b.closed {
		return nil
	}
	b.closed = true
	err := b.rc.Close()
	b.cancel()
	return err
}

func validateWebImageURL(raw string) (*url.URL, error) {
	if raw == "" || strings.TrimSpace(raw) != raw || strings.ContainsAny(raw, " \t\r\n") {
		return nil, &WebImageError{Reason: WebImageReasonUnsupportedURL}
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, &WebImageError{Reason: WebImageReasonUnsupportedURL, Err: err}
	}
	if err := validateWebImageParsedURL(u); err != nil {
		return nil, err
	}
	return u, nil
}

func validateWebImageParsedURL(u *url.URL) error {
	if u == nil {
		return &WebImageError{Reason: WebImageReasonUnsupportedURL}
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Opaque != "" || u.User != nil || u.Host == "" || strings.HasSuffix(u.Host, ":") {
		return &WebImageError{Reason: WebImageReasonUnsupportedURL}
	}
	host := u.Hostname()
	if host == "" || strings.ContainsAny(host, " \t\r\n") {
		return &WebImageError{Reason: WebImageReasonUnsupportedURL}
	}
	port := u.Port()
	if port != "" && port != "80" && port != "443" {
		return &WebImageError{Reason: WebImageReasonUnsupportedURL}
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		if !isPublicUnicastIP(ip) {
			return &WebImageError{Reason: WebImageReasonRefusedAddress}
		}
		return nil
	}
	if isRefusedHostname(host) {
		return &WebImageError{Reason: WebImageReasonRefusedAddress}
	}
	return nil
}

func isRefusedHostname(host string) bool {
	h := strings.TrimSuffix(strings.ToLower(host), ".")
	return h == "localhost" || strings.HasSuffix(h, ".localhost")
}

func webImageDialControl(_, address string, _ syscall.RawConn) error {
	return checkWebImageDialControl(address, false)
}

func checkWebImageDialControl(address string, allowFakeIP bool) error {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return &WebImageError{Reason: WebImageReasonRefusedAddress, Err: err}
	}
	if port != "80" && port != "443" {
		return &WebImageError{Reason: WebImageReasonUnsupportedURL}
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || !isAllowedDialIP(ip, allowFakeIP) {
		return &WebImageError{Reason: WebImageReasonRefusedAddress}
	}
	return nil
}

type ianaSpecialPrefix struct {
	prefix netip.Prefix
	name   string
	rfc    string
}

// ianaSpecialPurposeVersion records the IANA IPv4 and IPv6 Special-Purpose
// Address Registry snapshot used by isPublicUnicastIP.
const ianaSpecialPurposeVersion = "IANA-Special-Purpose-2025-05"

var (
	// globalIPv6Prefix is the IANA IPv6 Global Unicast allocation space (RFC 4291).
	globalIPv6Prefix = netip.MustParsePrefix("2000::/3")

	// fakeIPBenchmarkPrefix is the RFC 2544 benchmarking block commonly reused
	// by local-dev Fake-IP TUN proxies (e.g. Clash/Surge) for synthetic DNS answers.
	fakeIPBenchmarkPrefix = netip.MustParsePrefix("198.18.0.0/15")

	// ianaNonPublicPrefixes lists all non-globally-reachable and special-purpose
	// IPv4/IPv6 ranges from the IANA Special-Purpose Address Registries
	// (RFC 6890 / RFC 8190 / RFC 9602 / RFC 9637 / RFC 9780).
	ianaNonPublicPrefixes = []ianaSpecialPrefix{
		// IPv4 Special-Purpose Address Registry.
		{netip.MustParsePrefix("0.0.0.0/8"), "This host on this network", "RFC 791/1122"},
		{netip.MustParsePrefix("10.0.0.0/8"), "Private-Use", "RFC 1918"},
		{netip.MustParsePrefix("100.64.0.0/10"), "Shared Address Space (CGNAT)", "RFC 6598"},
		{netip.MustParsePrefix("127.0.0.0/8"), "Loopback", "RFC 1122"},
		{netip.MustParsePrefix("169.254.0.0/16"), "Link Local", "RFC 3927"},
		{netip.MustParsePrefix("172.16.0.0/12"), "Private-Use", "RFC 1918"},
		{netip.MustParsePrefix("192.0.0.0/24"), "IETF Protocol Assignments", "RFC 6890"},
		{netip.MustParsePrefix("192.0.2.0/24"), "Documentation (TEST-NET-1)", "RFC 5737"},
		{netip.MustParsePrefix("192.88.99.0/24"), "Deprecated 6to4 Relay Anycast", "RFC 7526"},
		{netip.MustParsePrefix("192.168.0.0/16"), "Private-Use", "RFC 1918"},
		{netip.MustParsePrefix("198.18.0.0/15"), "Benchmarking", "RFC 2544"},
		{netip.MustParsePrefix("198.51.100.0/24"), "Documentation (TEST-NET-2)", "RFC 5737"},
		{netip.MustParsePrefix("203.0.113.0/24"), "Documentation (TEST-NET-3)", "RFC 5737"},
		{netip.MustParsePrefix("224.0.0.0/4"), "Multicast", "RFC 5771"},
		{netip.MustParsePrefix("240.0.0.0/4"), "Reserved for Future Use", "RFC 1112"},
		{netip.MustParsePrefix("255.255.255.255/32"), "Limited Broadcast", "RFC 8190"},

		// IPv6 Special-Purpose Address Registry (all Globally Reachable = False
		// and non-origin protocol-assignment prefixes).
		{netip.MustParsePrefix("::/128"), "Unspecified Address", "RFC 4291"},
		{netip.MustParsePrefix("::1/128"), "Loopback Address", "RFC 4291"},
		{netip.MustParsePrefix("::ffff:0:0/96"), "IPv4-mapped Address", "RFC 4291"},
		{netip.MustParsePrefix("::ffff:0:0:0/96"), "IPv4-translated Address", "RFC 2765"},
		{netip.MustParsePrefix("64:ff9b::/96"), "IPv4-IPv6 Translation", "RFC 6052"},
		{netip.MustParsePrefix("64:ff9b:1::/48"), "IPv4-IPv6 Translation Local-Use", "RFC 8215"},
		{netip.MustParsePrefix("100::/64"), "Discard-Only Address Block", "RFC 6666"},
		{netip.MustParsePrefix("100:0:0:1::/64"), "Dummy IPv6 Prefix", "RFC 9780"},
		// Covers 2001::/32 (Teredo), 2001:2::/48 (Benchmarking), 2001:3::/32 (AMT),
		// 2001:4:112::/48 (AS112-v6), 2001:10::/28 (ORCHID), 2001:20::/28 (ORCHIDv2),
		// and 2001:30::/28 (Drone Remote ID).
		{netip.MustParsePrefix("2001::/23"), "IETF Protocol Assignments", "RFC 2928"},
		{netip.MustParsePrefix("2001:db8::/32"), "Documentation", "RFC 3849"},
		{netip.MustParsePrefix("2002::/16"), "6to4", "RFC 3056"},
		{netip.MustParsePrefix("3fff::/20"), "Documentation", "RFC 9637"},
		{netip.MustParsePrefix("5f00::/16"), "Segment Routing (SRv6) SIDs", "RFC 9602"},
		{netip.MustParsePrefix("fc00::/7"), "Unique-Local", "RFC 4193"},
		{netip.MustParsePrefix("fe80::/10"), "Link-Local Unicast", "RFC 4291"},
		{netip.MustParsePrefix("fec0::/10"), "Deprecated Site-Local", "RFC 3879"},
		{netip.MustParsePrefix("ff00::/8"), "Multicast", "RFC 4291"},
	}
)

func isAllowedDialIP(addr netip.Addr, allowFakeIP bool) bool {
	if isPublicUnicastIP(addr) {
		return true
	}
	return allowFakeIP && addr.IsValid() && addr.Zone() == "" && fakeIPBenchmarkPrefix.Contains(addr.Unmap())
}

func isPublicUnicastIP(addr netip.Addr) bool {
	if !addr.IsValid() || addr.Zone() != "" {
		return false
	}
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.IsLoopback() || addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() ||
		addr.IsInterfaceLocalMulticast() || addr.IsMulticast() || addr.IsUnspecified() {
		return false
	}
	if addr.Is6() && !globalIPv6Prefix.Contains(addr) {
		return false
	}
	for _, entry := range ianaNonPublicPrefixes {
		if entry.prefix.Contains(addr) {
			return false
		}
	}
	return true
}

func classifyWebFetchError(ctx, sub context.Context, err error) error {
	if errors.Is(ctx.Err(), context.Canceled) {
		return ctx.Err()
	}
	var we *WebImageError
	if errors.As(err, &we) {
		return we
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return &WebImageError{Reason: WebImageReasonTimeout, Err: ctx.Err()}
	}
	if errors.Is(sub.Err(), context.DeadlineExceeded) || isTimeoutErr(err) {
		return &WebImageError{Reason: WebImageReasonTimeout}
	}
	return &WebImageError{Reason: WebImageReasonUnreachable, Err: err}
}

func isTimeoutErr(err error) bool {
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func hasUnexpectedContentEncoding(headers http.Header) (string, bool) {
	for _, raw := range headers.Values("Content-Encoding") {
		for _, token := range strings.Split(raw, ",") {
			enc := strings.TrimSpace(token)
			if enc != "" && !strings.EqualFold(enc, "identity") {
				return enc, true
			}
		}
	}
	return "", false
}

var _ WebImageOpener = (*WebImageFetcher)(nil)
