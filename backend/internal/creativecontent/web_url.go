package creativecontent

import (
	"net/url"
	"strings"
	"unicode/utf8"
)

// WebURLInvalidPlaceholder replaces malformed URLs so raw unparsed input
// (which may carry embedded userinfo or credentials alongside invalid escapes)
// is never echoed into receipts, logs, or evidence summaries.
const WebURLInvalidPlaceholder = "[invalid_url]"

// SanitizeWebURL strips userinfo, query strings, and fragments from a web URL.
// Empty/whitespace input returns ""; any unparseable URL or URL missing a
// scheme or host returns WebURLInvalidPlaceholder.
func SanitizeWebURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme == "" || u.Host == "" || u.Opaque != "" {
		return WebURLInvalidPlaceholder
	}
	u.User = nil
	u.RawQuery = ""
	u.ForceQuery = false
	u.Fragment = ""
	u.RawFragment = ""
	return u.String()
}

// SanitizeWebDisplayURL sanitizes raw via SanitizeWebURL and bounds the result
// to at most maxBytes UTF-8 bytes without splitting a multi-byte UTF-8 rune or
// a %XX percent-escape sequence. When maxBytes <= 0, no truncation is applied.
func SanitizeWebDisplayURL(raw string, maxBytes int) string {
	safe := SanitizeWebURL(raw)
	if safe == "" || maxBytes <= 0 || len(safe) <= maxBytes {
		return safe
	}
	return truncateWebDisplayURL(safe, maxBytes)
}

func truncateWebDisplayURL(s string, maxBytes int) string {
	end := 0
	for end < len(s) {
		_, size := utf8.DecodeRuneInString(s[end:])
		if end+size > maxBytes {
			break
		}
		end += size
	}
	if end >= 1 && s[end-1] == '%' {
		end--
	} else if end >= 2 && s[end-2] == '%' && isHexByte(s[end-1]) {
		end -= 2
	}
	return s[:end]
}

func isHexByte(b byte) bool {
	return (b >= '0' && b <= '9') || (b >= 'a' && b <= 'f') || (b >= 'A' && b <= 'F')
}
