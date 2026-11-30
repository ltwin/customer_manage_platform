package creativecontent

import (
	"net/url"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestSanitizeWebURL(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "empty",
			raw:  "",
			want: "",
		},
		{
			name: "whitespace only",
			raw:  "   \t\n ",
			want: "",
		},
		{
			name: "strips userinfo query forcequery and fragment",
			raw:  "  https://alice:secret@img.example.com:443/gallery/furina.png?token=xyz&sig=123#top  ",
			want: "https://img.example.com:443/gallery/furina.png",
		},
		{
			name: "strips trailing empty query",
			raw:  "https://img.example.com/a.png?",
			want: "https://img.example.com/a.png",
		},
		{
			name: "malformed escape with credentials never leaks",
			raw:  "https://alice:s3cr3t@img.example.com/%zz?token=abc",
			want: WebURLInvalidPlaceholder,
		},
		{
			name: "malformed port with credentials never leaks",
			raw:  "https://alice:s3cr3t@img.example.com:badport/a.png",
			want: WebURLInvalidPlaceholder,
		},
		{
			name: "missing scheme",
			raw:  "//alice:s3cr3t@img.example.com/a.png",
			want: WebURLInvalidPlaceholder,
		},
		{
			name: "missing host",
			raw:  "https:///just-a-path?k=v",
			want: WebURLInvalidPlaceholder,
		},
		{
			name: "opaque url without host",
			raw:  "mailto:alice:s3cr3t@example.com",
			want: WebURLInvalidPlaceholder,
		},
		{
			name: "relative path",
			raw:  "/assets/pic.png?secret=1",
			want: WebURLInvalidPlaceholder,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := SanitizeWebURL(tc.raw)
			if got != tc.want {
				t.Fatalf("SanitizeWebURL(%q) = %q, want %q", tc.raw, got, tc.want)
			}
			if strings.Contains(got, "alice") || strings.Contains(got, "s3cr3t") || strings.Contains(got, "secret") || strings.Contains(got, "token") {
				t.Fatalf("SanitizeWebURL(%q) leaked sensitive substring in %q", tc.raw, got)
			}
		})
	}
}

func TestSanitizeWebDisplayURL(t *testing.T) {
	if got := SanitizeWebDisplayURL("   ", 32); got != "" {
		t.Fatalf("empty input = %q, want empty", got)
	}
	if got := SanitizeWebDisplayURL("https://img.example.com/a.png?k=v", 0); got != "https://img.example.com/a.png" {
		t.Fatalf("maxBytes=0 = %q", got)
	}
	if got := SanitizeWebDisplayURL("https://img.example.com/a.png?k=v", -5); got != "https://img.example.com/a.png" {
		t.Fatalf("maxBytes<0 = %q", got)
	}

	// Malformed URL with credentials returns placeholder, and truncates safely if maxBytes < len(placeholder).
	malformed := "https://alice:secret@img.example.com/%zz"
	if got := SanitizeWebDisplayURL(malformed, 100); got != WebURLInvalidPlaceholder {
		t.Fatalf("malformed = %q, want %q", got, WebURLInvalidPlaceholder)
	}
	if got := SanitizeWebDisplayURL(malformed, 5); got != "[inva" || len(got) > 5 || !utf8.ValidString(got) {
		t.Fatalf("truncated placeholder = %q", got)
	}

	// Percent-encoded Chinese path: every possible maxBytes cut must stay <= maxBytes,
	// valid UTF-8, and never leave a dangling '%' or '%X' escape sequence.
	encodedChinese := "https://wiki.example.com/角色/" + strings.Repeat("芙宁娜", 30) + "?token=secret"
	sanitizedFull := SanitizeWebURL(encodedChinese)
	if !strings.Contains(sanitizedFull, "%E8%8A%99") {
		t.Fatalf("expected percent-encoded Chinese in %q", sanitizedFull)
	}
	for maxBytes := 1; maxBytes <= len(sanitizedFull)+2; maxBytes++ {
		got := SanitizeWebDisplayURL(encodedChinese, maxBytes)
		if len(got) > maxBytes {
			t.Fatalf("maxBytes=%d: len(%q)=%d exceeds limit", maxBytes, got, len(got))
		}
		if !utf8.ValidString(got) {
			t.Fatalf("maxBytes=%d: invalid UTF-8 %q", maxBytes, got)
		}
		if strings.HasSuffix(got, "%") {
			t.Fatalf("maxBytes=%d: dangling %% in %q", maxBytes, got)
		}
		if len(got) >= 2 && got[len(got)-2] == '%' {
			t.Fatalf("maxBytes=%d: incomplete %%X escape in %q", maxBytes, got)
		}
		if maxBytes >= len("https://wiki.example.com/") {
			if _, err := url.Parse(got); err != nil {
				t.Fatalf("maxBytes=%d: truncated URL %q failed url.Parse: %v", maxBytes, got, err)
			}
		}
	}

	// Direct multi-byte UTF-8 truncation helper check (e.g. non-percent-encoded UTF-8).
	utf8Sample := "https://example.com/角色设定图"
	for maxBytes := 1; maxBytes <= len(utf8Sample); maxBytes++ {
		got := truncateWebDisplayURL(utf8Sample, maxBytes)
		if len(got) > maxBytes || !utf8.ValidString(got) {
			t.Fatalf("truncateWebDisplayURL(maxBytes=%d) = %q (len=%d, valid=%v)", maxBytes, got, len(got), utf8.ValidString(got))
		}
	}
}
