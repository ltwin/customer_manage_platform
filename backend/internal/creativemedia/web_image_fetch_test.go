package creativemedia

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
)

func TestWebImageFetcherRejectsUnsafeURLsAndLiteralIPs(t *testing.T) {
	f := NewWebImageFetcher()
	cases := []struct {
		name   string
		rawURL string
		want   string
	}{
		{"empty", "", WebImageReasonUnsupportedURL},
		{"whitespace", " https://example.com/a.png", WebImageReasonUnsupportedURL},
		{"ftp scheme", "ftp://example.com/a.png", WebImageReasonUnsupportedURL},
		{"file scheme", "file:///etc/passwd", WebImageReasonUnsupportedURL},
		{"data scheme", "data:image/png;base64,AAAA", WebImageReasonUnsupportedURL},
		{"opaque url", "http:example.com/a.png", WebImageReasonUnsupportedURL},
		{"missing host", "https:///a.png", WebImageReasonUnsupportedURL},
		{"userinfo password", "https://user:pass@example.com/a.png", WebImageReasonUnsupportedURL},
		{"userinfo user only", "http://secret@example.com/a.png", WebImageReasonUnsupportedURL},
		{"non-standard port 8080", "http://example.com:8080/a.png", WebImageReasonUnsupportedURL},
		{"non-standard port 8443", "https://example.com:8443/a.png", WebImageReasonUnsupportedURL},
		{"empty trailing port colon", "http://example.com:/a.png", WebImageReasonUnsupportedURL},
		{"localhost", "http://localhost/a.png", WebImageReasonRefusedAddress},
		{"sub.localhost", "https://img.localhost/a.png", WebImageReasonRefusedAddress},
		{"ipv4 loopback", "http://127.0.0.1/a.png", WebImageReasonRefusedAddress},
		{"ipv4 loopback range", "http://127.255.0.1/a.png", WebImageReasonRefusedAddress},
		{"ipv4 rfc1918 10", "http://10.0.0.1/a.png", WebImageReasonRefusedAddress},
		{"ipv4 rfc1918 172.16", "http://172.16.0.1/a.png", WebImageReasonRefusedAddress},
		{"ipv4 rfc1918 192.168", "http://192.168.1.10/a.png", WebImageReasonRefusedAddress},
		{"ipv4 link-local metadata", "http://169.254.169.254/latest/meta-data", WebImageReasonRefusedAddress},
		{"ipv4 cgnat start", "http://100.64.0.1/a.png", WebImageReasonRefusedAddress},
		{"ipv4 cgnat end", "http://100.127.255.254/a.png", WebImageReasonRefusedAddress},
		{"ipv4 unspecified", "http://0.0.0.0/a.png", WebImageReasonRefusedAddress},
		{"ipv4 this network", "http://0.1.2.3/a.png", WebImageReasonRefusedAddress},
		{"ipv4 multicast", "http://224.0.0.1/a.png", WebImageReasonRefusedAddress},
		{"ipv4 reserved 240", "http://240.0.0.1/a.png", WebImageReasonRefusedAddress},
		{"ipv4 broadcast", "http://255.255.255.255/a.png", WebImageReasonRefusedAddress},
		{"ipv4 test-net", "http://192.0.2.1/a.png", WebImageReasonRefusedAddress},
		{"ipv6 loopback", "http://[::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 unspecified", "http://[::]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 ula fc00", "http://[fc00::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 ula fd00", "http://[fd12:3456::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 link-local", "http://[fe80::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 link-local with zone", "http://[fe80::1%25en0]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 multicast", "http://[ff02::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 documentation", "http://[2001:db8::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 documentation rfc9637", "http://[3fff::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 srv6 rfc9602", "http://[5f00::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 ietf drone rid", "http://[2001:30::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 nat64", "http://[64:ff9b::127.0.0.1]/a.png", WebImageReasonRefusedAddress},
		{"ipv6 6to4", "http://[2002:7f00:1::1]/a.png", WebImageReasonRefusedAddress},
		{"ipv4-mapped ipv6 loopback", "http://[::ffff:127.0.0.1]/a.png", WebImageReasonRefusedAddress},
		{"ipv4-mapped ipv6 hex loopback", "http://[::ffff:7f00:1]/a.png", WebImageReasonRefusedAddress},
		{"ipv4-mapped ipv6 private", "http://[::ffff:10.0.0.1]/a.png", WebImageReasonRefusedAddress},
		{"ipv4-mapped ipv6 cgnat", "http://[::ffff:100.64.0.1]/a.png", WebImageReasonRefusedAddress},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rc, err := f.Open(t.Context(), tc.rawURL)
			if rc != nil {
				_ = rc.Close()
			}
			got, ok := WebImageReason(err)
			if !ok || got != tc.want {
				t.Fatalf("Open(%q) err=%v reason=%q ok=%v, want %q", tc.rawURL, err, got, ok, tc.want)
			}
		})
	}
}

func TestWebImageDialControlVerifiesUnmappedPublicIPAndPort(t *testing.T) {
	cases := []struct {
		name    string
		address string
		want    string
	}{
		{"public ipv4 443", "93.184.216.34:443", ""},
		{"public ipv4 80", "1.1.1.1:80", ""},
		{"public ipv6 443", "[2606:2800:220:1:248:1893:25c8:1946]:443", ""},
		{"ipv4-mapped public ipv4", "[::ffff:93.184.216.34]:443", ""},
		{"non-standard port", "93.184.216.34:8080", WebImageReasonUnsupportedURL},
		{"ipv4 loopback", "127.0.0.1:80", WebImageReasonRefusedAddress},
		{"ipv6 loopback", "[::1]:443", WebImageReasonRefusedAddress},
		{"ipv4-mapped loopback", "[::ffff:127.0.0.1]:443", WebImageReasonRefusedAddress},
		{"ipv4-mapped private", "[::ffff:192.168.1.5]:80", WebImageReasonRefusedAddress},
		{"cgnat", "100.64.1.2:443", WebImageReasonRefusedAddress},
		{"link-local", "169.254.169.254:80", WebImageReasonRefusedAddress},
		{"ipv6 ula", "[fd00::1]:443", WebImageReasonRefusedAddress},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := webImageDialControl("tcp", tc.address, nil)
			if tc.want == "" {
				if err != nil {
					t.Fatalf("unexpected error for %s: %v", tc.address, err)
				}
				return
			}
			got, ok := WebImageReason(err)
			if !ok || got != tc.want {
				t.Fatalf("address %s: err=%v reason=%q, want %q", tc.address, err, got, tc.want)
			}
		})
	}
}

func testFetcherForServer(t *testing.T, srv *httptest.Server, resolve func(context.Context, string) ([]netip.Addr, error), timeout time.Duration, maxBytes int64) *WebImageFetcher {
	t.Helper()
	srvAddr := srv.Listener.Addr().String()
	if resolve == nil {
		resolve = func(_ context.Context, _ string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		}
	}
	return newWebImageFetcher(webImageFetcherConfig{
		timeout:    timeout,
		maxBytes:   maxBytes,
		resolveIPs: resolve,
		dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, network, srvAddr)
		},
	})
}

func TestWebImageFetcherRedirectsAndHeaderStripping(t *testing.T) {
	type seenReq struct {
		path           string
		referer        string
		cookie         string
		auth           string
		acceptEncoding string
		userAgent      string
	}
	var seen []seenReq
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, seenReq{
			path:           r.URL.Path,
			referer:        r.Header.Get("Referer"),
			cookie:         r.Header.Get("Cookie"),
			auth:           r.Header.Get("Authorization"),
			acceptEncoding: r.Header.Get("Accept-Encoding"),
			userAgent:      r.Header.Get("User-Agent"),
		})
		switch r.URL.Path {
		case "/hop0":
			http.SetCookie(w, &http.Cookie{Name: "track", Value: "secret"})
			http.Redirect(w, r, "http://cdn1.example/hop1", http.StatusFound)
		case "/hop1":
			http.Redirect(w, r, "http://cdn2.example/hop2", http.StatusFound)
		case "/hop2":
			http.Redirect(w, r, "http://cdn3.example/final.png", http.StatusFound)
		case "/final.png":
			_, _ = w.Write([]byte("OK-IMAGE"))
		case "/too-many-0":
			http.Redirect(w, r, "http://cdn.example/too-many-1", http.StatusFound)
		case "/too-many-1":
			http.Redirect(w, r, "http://cdn.example/too-many-2", http.StatusFound)
		case "/too-many-2":
			http.Redirect(w, r, "http://cdn.example/too-many-3", http.StatusFound)
		case "/too-many-3":
			http.Redirect(w, r, "http://cdn.example/too-many-4", http.StatusFound)
		case "/to-loopback":
			http.Redirect(w, r, "http://127.0.0.1/secret.png", http.StatusFound)
		case "/to-rebind":
			http.Redirect(w, r, "http://internal.example/secret.png", http.StatusFound)
		case "/to-bad-port":
			http.Redirect(w, r, "http://cdn.example:8080/a.png", http.StatusFound)
		case "/to-userinfo":
			http.Redirect(w, r, "http://u:p@cdn.example/a.png", http.StatusFound)
		case "/to-ftp":
			http.Redirect(w, r, "ftp://cdn.example/a.png", http.StatusFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	resolve := func(_ context.Context, host string) ([]netip.Addr, error) {
		if host == "internal.example" {
			return []netip.Addr{netip.MustParseAddr("::ffff:127.0.0.1")}, nil
		}
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}
	f := testFetcherForServer(t, srv, resolve, 5*time.Second, WebImageMaxBytes)

	// 3 redirects succeed; no Referer/Cookie/Authorization sent; Accept-Encoding: identity and clean User-Agent on every hop.
	rc, err := f.Open(t.Context(), "http://origin.example/hop0")
	if err != nil {
		t.Fatalf("3-hop redirect failed: %v", err)
	}
	body, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil || string(body) != "OK-IMAGE" {
		t.Fatalf("body=%q err=%v", string(body), err)
	}
	if len(seen) != 4 {
		t.Fatalf("expected 4 requests (initial + 3 hops), got %d", len(seen))
	}
	for i, req := range seen {
		if req.referer != "" || req.cookie != "" || req.auth != "" || req.acceptEncoding != "identity" || req.userAgent != webImageUserAgent {
			t.Fatalf("hop %d leaked/wrong headers: %+v", i, req)
		}
	}

	// 4th redirect and unsafe redirect targets are refused with exact reasons.
	for _, tc := range []struct {
		path string
		want string
	}{
		{"/too-many-0", WebImageReasonRedirectLimit},
		{"/to-loopback", WebImageReasonRefusedAddress},
		{"/to-rebind", WebImageReasonRefusedAddress},
		{"/to-bad-port", WebImageReasonUnsupportedURL},
		{"/to-userinfo", WebImageReasonUnsupportedURL},
		{"/to-ftp", WebImageReasonUnsupportedURL},
	} {
		t.Run(tc.path, func(t *testing.T) {
			rc, err := f.Open(t.Context(), "http://origin.example"+tc.path)
			if rc != nil {
				_ = rc.Close()
			}
			got, ok := WebImageReason(err)
			if !ok || got != tc.want {
				t.Fatalf("%s: err=%v reason=%q, want %q", tc.path, err, got, tc.want)
			}
		})
	}
}

func TestWebImageFetcherCompressionStatusSizeHeadersAndTimeout(t *testing.T) {
	release := make(chan struct{})
	defer close(release)
	const testMaxBytes = 1024

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/gzip":
			w.Header().Set("Content-Encoding", "gzip")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("fake-gzip"))
		case "/multi-encoding":
			w.Header().Add("Content-Encoding", "identity")
			w.Header().Add("Content-Encoding", "gzip")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("fake-multi-gzip"))
		case "/comma-encoding":
			w.Header().Set("Content-Encoding", "identity, br")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("fake-br"))
		case "/identity":
			w.Header().Set("Content-Encoding", "identity")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("plain"))
		case "/404":
			w.WriteHeader(http.StatusNotFound)
		case "/500":
			w.WriteHeader(http.StatusInternalServerError)
		case "/declared-big":
			w.Header().Set("Content-Length", strconv.Itoa(testMaxBytes+1))
			w.WriteHeader(http.StatusOK)
		case "/exact-limit":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(bytes.Repeat([]byte{'a'}, testMaxBytes))
		case "/stream-big":
			flusher, _ := w.(http.Flusher)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(bytes.Repeat([]byte{'b'}, testMaxBytes))
			if flusher != nil {
				flusher.Flush()
			}
			_, _ = w.Write([]byte{'c'})
		case "/huge-headers":
			for i := range 200 {
				w.Header().Set("X-Pad-"+strconv.Itoa(i), strings.Repeat("x", 512))
			}
			w.WriteHeader(http.StatusOK)
		case "/slow-headers":
			select {
			case <-release:
			case <-r.Context().Done():
			}
		case "/slow-body":
			flusher, _ := w.(http.Flusher)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("hi"))
			if flusher != nil {
				flusher.Flush()
			}
			select {
			case <-release:
			case <-r.Context().Done():
			}
		}
	}))
	defer srv.Close()

	f := testFetcherForServer(t, srv, nil, 80*time.Millisecond, testMaxBytes)

	// Identity encoding succeeds.
	rc, err := f.Open(t.Context(), "http://cdn.example/identity")
	if err != nil {
		t.Fatalf("identity failed: %v", err)
	}
	gotBody, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil || string(gotBody) != "plain" {
		t.Fatalf("identity body=%q err=%v", string(gotBody), err)
	}

	// Exact maxBytes succeeds.
	rc, err = f.Open(t.Context(), "http://cdn.example/exact-limit")
	if err != nil {
		t.Fatalf("exact-limit open failed: %v", err)
	}
	gotBody, err = io.ReadAll(rc)
	_ = rc.Close()
	if err != nil || len(gotBody) != testMaxBytes {
		t.Fatalf("exact-limit len=%d err=%v", len(gotBody), err)
	}

	// Compressed encoding (single, multi-header, or comma-separated) -> unreachable.
	for _, path := range []string{"/gzip", "/multi-encoding", "/comma-encoding"} {
		if rc, err := f.Open(t.Context(), "http://cdn.example"+path); err == nil {
			_ = rc.Close()
			t.Fatalf("%s accepted", path)
		} else if r, _ := WebImageReason(err); r != WebImageReasonUnreachable {
			t.Fatalf("%s reason=%q err=%v", path, r, err)
		}
	}

	// Non-2xx -> http_status.
	for _, tc := range []struct {
		path string
		code int
	}{{"/404", 404}, {"/500", 500}} {
		rc, err := f.Open(t.Context(), "http://cdn.example"+tc.path)
		if rc != nil {
			_ = rc.Close()
		}
		var we *WebImageError
		if !errors.As(err, &we) || we.Reason != WebImageReasonHTTPStatus || we.StatusCode != tc.code {
			t.Fatalf("%s: err=%v, want http_status %d", tc.path, err, tc.code)
		}
	}

	// Oversized Content-Length -> too_large.
	if rc, err := f.Open(t.Context(), "http://cdn.example/declared-big"); err == nil {
		_ = rc.Close()
		t.Fatal("declared-big accepted")
	} else if r, _ := WebImageReason(err); r != WebImageReasonTooLarge {
		t.Fatalf("declared-big reason=%q err=%v", r, err)
	}

	// Chunked streaming > maxBytes -> too_large.
	rc, err = f.Open(t.Context(), "http://cdn.example/stream-big")
	if err != nil {
		t.Fatalf("stream-big open failed: %v", err)
	}
	_, err = io.ReadAll(rc)
	_ = rc.Close()
	if r, _ := WebImageReason(err); r != WebImageReasonTooLarge {
		t.Fatalf("stream-big reason=%q err=%v", r, err)
	}

	// Oversized response headers -> unreachable.
	if rc, err := f.Open(t.Context(), "http://cdn.example/huge-headers"); err == nil {
		_ = rc.Close()
		t.Fatal("huge-headers accepted")
	} else if r, _ := WebImageReason(err); r != WebImageReasonUnreachable {
		t.Fatalf("huge-headers reason=%q err=%v", r, err)
	}

	// Transport dial failure -> unreachable (never misclassified as timeout).
	unreachFetcher := newWebImageFetcher(webImageFetcherConfig{
		timeout:  time.Second,
		maxBytes: testMaxBytes,
		resolveIPs: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
		dial: func(context.Context, string, string) (net.Conn, error) {
			return nil, errors.New("connection refused")
		},
	})
	if rc, err := unreachFetcher.Open(t.Context(), "http://cdn.example/down.png"); err == nil {
		_ = rc.Close()
		t.Fatal("dial failure accepted")
	} else if r, _ := WebImageReason(err); r != WebImageReasonUnreachable {
		t.Fatalf("dial failure reason=%q err=%v", r, err)
	}

	// Slow headers -> timeout (and NOT context.DeadlineExceeded).
	if rc, err := f.Open(t.Context(), "http://cdn.example/slow-headers"); err == nil {
		_ = rc.Close()
		t.Fatal("slow-headers accepted")
	} else if r, _ := WebImageReason(err); r != WebImageReasonTimeout || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("slow-headers reason=%q err=%v", r, err)
	}

	// Slow body -> timeout.
	rc, err = f.Open(t.Context(), "http://cdn.example/slow-body")
	if err != nil {
		t.Fatalf("slow-body open failed: %v", err)
	}
	_, err = io.ReadAll(rc)
	_ = rc.Close()
	if r, _ := WebImageReason(err); r != WebImageReasonTimeout || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("slow-body reason=%q err=%v", r, err)
	}

	// Parent context cancel -> context.Canceled (NOT a WebImageError).
	slowFetcher := testFetcherForServer(t, srv, nil, 5*time.Second, testMaxBytes)
	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(20*time.Millisecond, cancel)
	if rc, err := slowFetcher.Open(ctx, "http://cdn.example/slow-headers"); err == nil {
		_ = rc.Close()
		t.Fatal("canceled open succeeded")
	} else if !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled err=%v, want context.Canceled", err)
	} else if _, ok := WebImageReason(err); ok {
		t.Fatalf("canceled must not be classified as WebImageError: %v", err)
	}
}

func TestWebImageFetcherTransportIdleLimits(t *testing.T) {
	f := NewWebImageFetcher()
	if f.client.Jar != nil {
		t.Fatal("cookie jar must be nil")
	}
	tr, ok := f.client.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("unexpected transport type %T", f.client.Transport)
	}
	if tr.Proxy != nil {
		t.Fatal("proxy must be nil")
	}
	if tr.MaxIdleConns != webImageMaxIdleConns {
		t.Fatalf("MaxIdleConns = %d, want %d", tr.MaxIdleConns, webImageMaxIdleConns)
	}
	if tr.MaxIdleConnsPerHost != webImageMaxIdleConnsPerHost {
		t.Fatalf("MaxIdleConnsPerHost = %d, want %d", tr.MaxIdleConnsPerHost, webImageMaxIdleConnsPerHost)
	}
	if tr.IdleConnTimeout != webImageIdleConnTimeout {
		t.Fatalf("IdleConnTimeout = %v, want %v", tr.IdleConnTimeout, webImageIdleConnTimeout)
	}
	if tr.MaxResponseHeaderBytes != webImageMaxHeaderBytes || !tr.DisableCompression {
		t.Fatalf("header/compression settings unexpected: maxHeader=%d disableComp=%v", tr.MaxResponseHeaderBytes, tr.DisableCompression)
	}
	if ianaSpecialPurposeVersion == "" {
		t.Fatal("IANA special-purpose table version must be set")
	}
}

func TestWebImageFetchIANASpecialPurposeBoundaries(t *testing.T) {
	cases := []struct {
		name string
		ip   string
		want bool
	}{
		// Public global unicast IPv4 & IPv6 addresses (allowed).
		{"public ipv4 cloudflare", "1.1.1.1", true},
		{"public ipv4 google", "8.8.8.8", true},
		{"public ipv4 example", "93.184.216.34", true},
		{"public ipv4 just below cgnat", "100.63.255.254", true},
		{"public ipv4 just above cgnat", "100.128.0.1", true},
		{"public ipv4 just below benchmarking", "198.17.255.254", true},
		{"public ipv4 just above benchmarking", "198.20.0.1", true},
		{"public ipv6 just above 2001::/23", "2001:200::1", true},
		{"public ipv6 google", "2001:4860:4860::8888", true},
		{"public ipv6 example", "2606:2800:220:1:248:1893:25c8:1946", true},
		{"public ipv6 just above 3fff::/20", "3fff:1000::1", true},
		{"ipv4-mapped public ipv4", "::ffff:93.184.216.34", true},

		// RFC 9637 documentation & 2000::/3 global unicast boundaries (refused).
		{"ipv6 rfc9637 start", "3fff::1", false},
		{"ipv6 rfc9637 end", "3fff:0fff:ffff:ffff:ffff:ffff:ffff:ffff", false},
		{"ipv6 above 2000::/3", "4000::1", false},
		{"ipv6 below 2000::/3", "1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", false},

		// IANA IPv6 special-purpose non-global prefixes (refused).
		{"ipv6 teredo", "2001::1", false},
		{"ipv6 benchmarking", "2001:2::1", false},
		{"ipv6 amt", "2001:3::1", false},
		{"ipv6 as112", "2001:4:112::1", false},
		{"ipv6 orchid", "2001:10::1", false},
		{"ipv6 orchidv2", "2001:20::1", false},
		{"ipv6 drone rid", "2001:30::1", false},
		{"ipv6 2001::/23 end", "2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff", false},
		{"ipv6 rfc3849 doc", "2001:db8::1", false},
		{"ipv6 6to4", "2002::1", false},
		{"ipv6 srv6 rfc9602", "5f00::1", false},
		{"ipv6 nat64 well-known", "64:ff9b::1", false},
		{"ipv6 nat64 local-use", "64:ff9b:1::1", false},
		{"ipv6 discard-only", "100::1", false},
		{"ipv6 dummy rfc9780", "100:0:0:1::1", false},
		{"ipv6 unspecified", "::", false},
		{"ipv6 loopback", "::1", false},
		{"ipv6 ula fc00", "fc00::1", false},
		{"ipv6 ula fd00", "fd00::1", false},
		{"ipv6 link-local", "fe80::1", false},
		{"ipv6 link-local with zone", "fe80::1%eth0", false},
		{"ipv6 site-local", "fec0::1", false},
		{"ipv6 multicast", "ff02::1", false},

		// IPv4-mapped IPv6 non-public addresses (refused after Unmap).
		{"ipv4-mapped benchmarking", "::ffff:198.18.0.1", false},
		{"ipv4-mapped loopback", "::ffff:127.0.0.1", false},
		{"ipv4-mapped cgnat", "::ffff:100.64.0.1", false},
		{"ipv4-mapped broadcast", "::ffff:255.255.255.255", false},

		// IANA IPv4 special-purpose non-public prefixes (refused).
		{"ipv4 unspecified", "0.0.0.0", false},
		{"ipv4 private 10", "10.0.0.1", false},
		{"ipv4 cgnat start", "100.64.0.1", false},
		{"ipv4 cgnat end", "100.127.255.254", false},
		{"ipv4 loopback", "127.0.0.1", false},
		{"ipv4 link-local", "169.254.169.254", false},
		{"ipv4 private 172.16", "172.16.0.1", false},
		{"ipv4 ietf protocol", "192.0.0.1", false},
		{"ipv4 test-net-1", "192.0.2.1", false},
		{"ipv4 6to4 relay", "192.88.99.1", false},
		{"ipv4 private 192.168", "192.168.0.1", false},
		{"ipv4 benchmarking start", "198.18.0.1", false},
		{"ipv4 benchmarking end", "198.19.255.254", false},
		{"ipv4 test-net-2", "198.51.100.1", false},
		{"ipv4 test-net-3", "203.0.113.1", false},
		{"ipv4 multicast", "224.0.0.1", false},
		{"ipv4 reserved 240", "240.0.0.1", false},
		{"ipv4 broadcast", "255.255.255.255", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			addr := netip.MustParseAddr(tc.ip)
			if got := isPublicUnicastIP(addr); got != tc.want {
				t.Fatalf("isPublicUnicastIP(%s) = %v, want %v", tc.ip, got, tc.want)
			}
		})
	}
}

func TestWebImageFetchAllowLocalDevFakeIP(t *testing.T) {
	var seenUA []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenUA = append(seenUA, r.Header.Get("User-Agent"))
		switch r.URL.Path {
		case "/ok.png":
			_, _ = w.Write([]byte("FAKEIP-OK"))
		case "/redir-ok":
			http.Redirect(w, r, "http://mapped.example/ok.png", http.StatusFound)
		case "/redir-literal-fakeip":
			http.Redirect(w, r, "http://198.18.8.26/a.png", http.StatusFound)
		case "/redir-https-literal-fakeip":
			http.Redirect(w, r, "https://198.18.8.26/a.png", http.StatusFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	srvAddr := srv.Listener.Addr().String()
	resolve := func(_ context.Context, host string) ([]netip.Addr, error) {
		switch host {
		case "fakeip.example":
			return []netip.Addr{netip.MustParseAddr("198.18.8.26")}, nil
		case "mapped.example":
			return []netip.Addr{netip.MustParseAddr("::ffff:198.18.8.27")}, nil
		case "loopback.example":
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		case "rfc1918.example":
			return []netip.Addr{netip.MustParseAddr("10.0.0.1")}, nil
		case "metadata.example":
			return []netip.Addr{netip.MustParseAddr("169.254.169.254")}, nil
		case "ula.example":
			return []netip.Addr{netip.MustParseAddr("fc00::1")}, nil
		case "docv6.example":
			return []netip.Addr{netip.MustParseAddr("3fff::1")}, nil
		case "mixed.example":
			return []netip.Addr{netip.MustParseAddr("198.18.8.26"), netip.MustParseAddr("127.0.0.1")}, nil
		default:
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		}
	}
	dialSrv := func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, network, srvAddr)
	}

	// Default NewWebImageFetcher (allowLocalDevFakeIP == false) still refuses domain resolving to 198.18.8.26.
	defaultFetcher := newWebImageFetcher(webImageFetcherConfig{
		timeout:    5 * time.Second,
		maxBytes:   WebImageMaxBytes,
		resolveIPs: resolve,
		dial:       dialSrv,
	})
	if rc, err := defaultFetcher.Open(t.Context(), "http://fakeip.example/ok.png"); err == nil {
		_ = rc.Close()
		t.Fatal("default fetcher unexpectedly allowed 198.18.8.26")
	} else if r, _ := WebImageReason(err); r != WebImageReasonRefusedAddress {
		t.Fatalf("default fetcher fakeip reason=%q err=%v, want %q", r, err, WebImageReasonRefusedAddress)
	}
	if err := checkWebImageDialControl("198.18.8.26:443", false); err == nil {
		t.Fatal("default dial control unexpectedly allowed 198.18.8.26:443")
	} else if r, _ := WebImageReason(err); r != WebImageReasonRefusedAddress {
		t.Fatalf("default dial control reason=%q err=%v", r, err)
	}

	// Verify exported constructors and option application (including nil option & override).
	optCfg := webImageFetcherConfig{}
	WithAllowLocalDevFakeIP(true)(&optCfg)
	if !optCfg.allowLocalDevFakeIP {
		t.Fatal("WithAllowLocalDevFakeIP(true) did not set allowLocalDevFakeIP")
	}
	WithAllowLocalDevFakeIP(false)(&optCfg)
	if optCfg.allowLocalDevFakeIP {
		t.Fatal("WithAllowLocalDevFakeIP(false) did not clear allowLocalDevFakeIP")
	}
	prodOptFetcher := NewWebImageFetcherWithOptions(nil, WithAllowLocalDevFakeIP(true))
	for _, literalOrLocal := range []string{
		"http://198.18.8.26/a.png",
		"https://198.18.8.26/a.png",
		"http://[::ffff:198.18.8.26]/a.png",
		"http://localhost/a.png",
		"https://sub.localhost/a.png",
	} {
		if rc, err := prodOptFetcher.Open(t.Context(), literalOrLocal); err == nil {
			_ = rc.Close()
			t.Fatalf("opt-in fetcher allowed %q", literalOrLocal)
		} else if r, _ := WebImageReason(err); r != WebImageReasonRefusedAddress {
			t.Fatalf("opt-in fetcher %q reason=%q err=%v, want %q", literalOrLocal, r, err, WebImageReasonRefusedAddress)
		}
	}
	// DialContext's own literal IP guard must independently refuse 198.18.8.26 even when allowLocalDevFakeIP == true.
	tr, ok := prodOptFetcher.client.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("unexpected transport %T", prodOptFetcher.client.Transport)
	}
	if conn, err := tr.DialContext(t.Context(), "tcp", "198.18.8.26:443"); err == nil {
		_ = conn.Close()
		t.Fatal("DialContext allowed literal 198.18.8.26:443")
	} else if r, _ := WebImageReason(err); r != WebImageReasonRefusedAddress {
		t.Fatalf("DialContext literal fakeip reason=%q err=%v", r, err)
	}

	// WithAllowLocalDevFakeIP(true) permits non-IP domain resolving to 198.18.8.26 and ::ffff:198.18.8.27
	// and sends clean application User-Agent on initial request and redirects.
	fakeIPCfg := webImageFetcherConfig{
		timeout:    5 * time.Second,
		maxBytes:   WebImageMaxBytes,
		resolveIPs: resolve,
		dial:       dialSrv,
	}
	WithAllowLocalDevFakeIP(true)(&fakeIPCfg)
	allowFetcher := newWebImageFetcher(fakeIPCfg)

	rc, err := allowFetcher.Open(t.Context(), "http://fakeip.example/redir-ok")
	if err != nil {
		t.Fatalf("allowFetcher failed for fakeip domain -> mapped fakeip redirect: %v", err)
	}
	body, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil || string(body) != "FAKEIP-OK" {
		t.Fatalf("body=%q err=%v", string(body), err)
	}
	if len(seenUA) != 2 || seenUA[0] != webImageUserAgent || seenUA[1] != webImageUserAgent {
		t.Fatalf("User-Agent headers = %v, want [%q %q]", seenUA, webImageUserAgent, webImageUserAgent)
	}

	// Redirects to literal Fake-IP URLs and domains resolving to any other non-public IP remain refused.
	for _, tc := range []struct {
		name   string
		rawURL string
	}{
		{"redirect to http literal fakeip", "http://fakeip.example/redir-literal-fakeip"},
		{"redirect to https literal fakeip", "http://fakeip.example/redir-https-literal-fakeip"},
		{"domain resolving to loopback", "http://loopback.example/ok.png"},
		{"domain resolving to rfc1918", "http://rfc1918.example/ok.png"},
		{"domain resolving to link-local metadata", "http://metadata.example/ok.png"},
		{"domain resolving to ipv6 ula", "http://ula.example/ok.png"},
		{"domain resolving to ipv6 rfc9637 doc", "http://docv6.example/ok.png"},
		{"domain resolving to mixed fakeip+loopback", "http://mixed.example/ok.png"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rc, err := allowFetcher.Open(t.Context(), tc.rawURL)
			if rc != nil {
				_ = rc.Close()
			}
			if r, ok := WebImageReason(err); !ok || r != WebImageReasonRefusedAddress {
				t.Fatalf("%s: err=%v reason=%q, want %q", tc.name, err, r, WebImageReasonRefusedAddress)
			}
		})
	}

	// Direct dial-control checks when allowFakeIP == true.
	for _, tc := range []struct {
		addr string
		want string
	}{
		{"198.18.8.26:443", ""},
		{"198.19.255.254:80", ""},
		{"[::ffff:198.18.8.27]:443", ""},
		{"93.184.216.34:443", ""},
		{"198.18.8.26:8080", WebImageReasonUnsupportedURL},
		{"127.0.0.1:443", WebImageReasonRefusedAddress},
		{"10.0.0.1:443", WebImageReasonRefusedAddress},
		{"169.254.169.254:80", WebImageReasonRefusedAddress},
		{"[fc00::1]:443", WebImageReasonRefusedAddress},
		{"[3fff::1]:443", WebImageReasonRefusedAddress},
		{"[::ffff:127.0.0.1]:443", WebImageReasonRefusedAddress},
	} {
		err := checkWebImageDialControl(tc.addr, true)
		if tc.want == "" {
			if err != nil {
				t.Fatalf("checkWebImageDialControl(%s, true) unexpected error: %v", tc.addr, err)
			}
			continue
		}
		if r, ok := WebImageReason(err); !ok || r != tc.want {
			t.Fatalf("checkWebImageDialControl(%s, true) err=%v reason=%q, want %q", tc.addr, err, r, tc.want)
		}
	}
}

func TestSanitizeAndEvidenceSummary(t *testing.T) {
	if got := SanitizeWebURL("https://user:pass@img.example.com/a/b.png?token=secret&x=1#frag"); got != "https://img.example.com/a/b.png" {
		t.Fatalf("SanitizeWebURL = %q", got)
	}
	if got := SanitizeWebURL("https://wiki.example.com/furina?"); got != "https://wiki.example.com/furina" {
		t.Fatalf("trailing question mark = %q", got)
	}
	for _, malformed := range []string{
		":::bad?token=secret#frag",
		"https://alice:secret@img.example.com/%zz?k=v",
	} {
		got := SanitizeWebURL(malformed)
		if got != creativecontent.WebURLInvalidPlaceholder {
			t.Fatalf("SanitizeWebURL(%q) = %q, want %q", malformed, got, creativecontent.WebURLInvalidPlaceholder)
		}
		if strings.Contains(got, "alice") || strings.Contains(got, "secret") || strings.Contains(got, "token") {
			t.Fatalf("malformed url leaked credentials: %q", got)
		}
	}

	// page_url prioritized before long image_url, stripped of query/fragment, <= 500 runes.
	page := "https://wiki.example.com/furina?utm=1#sec"
	longImg := "https://cdn.example.com/" + strings.Repeat("a", 600) + ".png?sig=secret"
	summary := WebImageEvidenceSummary(page, longImg)
	if utf8.RuneCountInString(summary) != 500 {
		t.Fatalf("summary runes = %d, want 500", utf8.RuneCountInString(summary))
	}
	if !strings.HasPrefix(summary, "网页导入 来源页：https://wiki.example.com/furina 图片：https://cdn.example.com/") {
		t.Fatalf("summary did not preserve page_url first: %q", summary)
	}
	if strings.Contains(summary, "utm=") || strings.Contains(summary, "sig=") || strings.Contains(summary, "#sec") {
		t.Fatalf("summary leaked query/fragment: %q", summary)
	}

	noPage := WebImageEvidenceSummary("", "https://cdn.example.com/pic.png?token=123")
	if noPage != "网页导入 图片：https://cdn.example.com/pic.png" {
		t.Fatalf("noPage = %q", noPage)
	}

	malformedEv := WebImageEvidenceSummary("https://alice:secret@wiki.example.com/%zz", "https://bob:pass@cdn.example.com/%zz")
	if strings.Contains(malformedEv, "alice") || strings.Contains(malformedEv, "secret") || strings.Contains(malformedEv, "bob") || strings.Contains(malformedEv, "pass") {
		t.Fatalf("evidence leaked credentials on malformed URLs: %q", malformedEv)
	}
}
