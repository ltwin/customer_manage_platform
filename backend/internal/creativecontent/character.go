package creativecontent

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"golang.org/x/text/unicode/norm"
)

const (
	CharacterKind     = "character"
	MaxCharacterViews = 4
)

type CharacterView struct {
	ContentRevisionID string `json:"content_revision_id"`
	View              string `json:"view"`
	Note              string `json:"note,omitempty"`
	Provenance        string `json:"provenance,omitempty"`
}

type CharacterSource struct {
	ContentRevisionID string `json:"content_revision_id"`
}

type CharacterIP struct {
	Name string `json:"name"`
	Key  string `json:"key,omitempty"`
}

// The main Views slice is the only implicit reference set. Alternate styles
// are retained by the same immutable revision and must be chosen explicitly.
type CharacterStyleGroup struct {
	Style string          `json:"style"`
	Views []CharacterView `json:"views"`
}

type CharacterPayload struct {
	ViewStyle   string                `json:"view_style,omitempty"`
	StyleGroups []CharacterStyleGroup `json:"style_groups,omitempty"`
	Name        string                `json:"name"`
	Appearance  string                `json:"appearance"`
	Views       []CharacterView       `json:"views"`
	Sources     []CharacterSource     `json:"sources"`
	Aliases     []string              `json:"aliases,omitempty"`
	Variant     string                `json:"variant,omitempty"`
	Origin      string                `json:"origin,omitempty"`
	IP          *CharacterIP          `json:"ip,omitempty"`
	Work        string                `json:"work,omitempty"`
	Attribution string                `json:"attribution,omitempty"`
	SourceURLs  []string              `json:"source_urls,omitempty"`
}

type CharacterFieldError struct {
	Fields []string
}

func (e *CharacterFieldError) Error() string {
	return "invalid character fields: " + strings.Join(e.Fields, ", ")
}

func (e *CharacterFieldError) Unwrap() error { return creativeops.ErrValidation }

// CharacterImageError identifies rejected inputs without revealing which
// checks failed or whether an ID exists in another account.
type CharacterImageError struct {
	RevisionIDs []string
}

func (e *CharacterImageError) Error() string { return "character images unavailable" }

// CharacterIdentityKey compares names and aliases without changing the
// photographer's spelling in a custom IP or work name.
func CharacterIdentityKey(value string) string {
	return strings.Join(strings.Fields(strings.ToLower(norm.NFKC.String(value))), " ")
}

// NormalizeCharacter validates the payload and returns its canonical storage
// form. The asset library resolves catalog keys and work aliases separately.
func NormalizeCharacter(in CharacterPayload) (CharacterPayload, error) {
	out := in
	out.Name = strings.TrimSpace(in.Name)
	out.Appearance = strings.TrimSpace(in.Appearance)
	out.Variant = strings.TrimSpace(in.Variant)
	out.Attribution = strings.TrimSpace(in.Attribution)
	out.Work = strings.TrimSpace(in.Work)
	if in.IP != nil {
		ip := *in.IP
		ip.Name = strings.TrimSpace(ip.Name)
		out.IP = &ip
	}

	var fields []string
	for _, field := range []struct {
		path, value string
		min, max    int
	}{
		{"name", out.Name, 1, 60},
		{"appearance", out.Appearance, 1, 2000},
		{"variant", out.Variant, 0, 40},
		{"attribution", out.Attribution, 0, 2000},
		{"work", out.Work, 0, 100},
	} {
		if !characterLength(field.value, field.min, field.max) {
			fields = append(fields, field.path)
		}
	}
	switch {
	case out.IP == nil && out.Work != "":
		fields = append(fields, "work")
	case out.IP != nil && !characterLength(out.IP.Name, 1, 60):
		fields = append(fields, "ip.name")
	case out.IP != nil && CharacterIdentityKey(out.IP.Name) == CharacterIdentityKey(out.Work):
		out.Work = ""
	}
	if out.Origin != "" && out.Origin != "original" && out.Origin != "derivative" {
		fields = append(fields, "origin")
	}
	fields = append(fields, normalizeCharacterImages(&out)...)
	fields = append(fields, normalizeCharacterLabels(&out)...)
	if len(fields) > 0 {
		return CharacterPayload{}, &CharacterFieldError{Fields: fields}
	}
	return out, nil
}

func characterLength(value string, min, max int) bool {
	count := utf8.RuneCountInString(value)
	return count >= min && count <= max
}

func validCharacterStyle(style string) bool {
	switch style {
	case "cel", "cg", "realistic", "unclassified":
		return true
	default:
		return false
	}
}

func normalizeViews(path string, views []CharacterView, seen map[string]bool) ([]CharacterView, []string) {
	if len(views) == 0 || len(views) > MaxCharacterViews {
		return nil, []string{path}
	}
	out := slices.Clone(views)
	var fields []string
	for i, view := range views {
		field := fmt.Sprintf("%s[%d].", path, i)
		if !validCharacterImageID(view.ContentRevisionID) || seen[view.ContentRevisionID] {
			fields = append(fields, field+"content_revision_id")
		}
		seen[view.ContentRevisionID] = true
		if !validCharacterView(view.View) {
			fields = append(fields, field+"view")
		}
		switch view.Provenance {
		case "", "official", "practical", "interpretation", "generated", "unknown":
		default:
			fields = append(fields, field+"provenance")
		}
		out[i].Note = strings.TrimSpace(view.Note)
		if !characterLength(out[i].Note, 0, 200) {
			fields = append(fields, field+"note")
		}
	}
	return out, fields
}

func normalizeCharacterImages(card *CharacterPayload) []string {
	seen := make(map[string]bool)
	views, fields := normalizeViews("views", card.Views, seen)
	card.Views = views
	style := card.ViewStyle
	if style == "" {
		style = "unclassified"
	} else if !validCharacterStyle(style) {
		fields = append(fields, "view_style")
	}
	styles := map[string]bool{style: true}
	if len(card.StyleGroups) > 3 {
		return append(fields, "style_groups")
	}
	card.StyleGroups = slices.Clone(card.StyleGroups)
	for i, group := range card.StyleGroups {
		prefix := fmt.Sprintf("style_groups[%d].", i)
		if !validCharacterStyle(group.Style) || styles[group.Style] {
			fields = append(fields, prefix+"style")
		}
		styles[group.Style] = true
		v, bad := normalizeViews(prefix+"views", group.Views, seen)
		fields = append(fields, bad...)
		card.StyleGroups[i].Views = v
	}
	if card.Sources == nil || len(card.Sources) > 12 {
		return append(fields, "sources")
	}
	card.Sources = slices.Clone(card.Sources)
	for i, source := range card.Sources {
		if !validCharacterImageID(source.ContentRevisionID) {
			fields = append(fields, fmt.Sprintf("sources[%d].content_revision_id", i))
		}
	}
	return fields
}

func normalizeCharacterLabels(card *CharacterPayload) []string {
	var fields []string
	if len(card.Aliases) > 10 {
		fields = append(fields, "aliases")
	} else {
		card.Aliases = slices.Clone(card.Aliases)
		seen := map[string]bool{CharacterIdentityKey(card.Name): true}
		for i, alias := range card.Aliases {
			alias = strings.TrimSpace(alias)
			key := CharacterIdentityKey(alias)
			if !characterLength(alias, 1, 60) || seen[key] {
				fields = append(fields, fmt.Sprintf("aliases[%d]", i))
			}
			card.Aliases[i] = alias
			seen[key] = true
		}
	}
	if len(card.SourceURLs) > 10 {
		return append(fields, "source_urls")
	}
	card.SourceURLs = slices.Clone(card.SourceURLs)
	for i, raw := range card.SourceURLs {
		raw = strings.TrimSpace(raw)
		card.SourceURLs[i] = raw
		u, err := url.Parse(raw)
		if !characterLength(raw, 1, 2048) || err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
			fields = append(fields, fmt.Sprintf("source_urls[%d]", i))
		}
	}
	return fields
}

func validCharacterImageID(id string) bool {
	return len(id) > len("ccrv_") && len(id) <= 128 && strings.HasPrefix(id, "ccrv_") && strings.TrimSpace(id) == id
}

func validCharacterView(view string) bool {
	switch view {
	case "front", "three_quarter", "side", "back", "face", "full_body", "detail", "turnaround", "other":
		return true
	default:
		return false
	}
}

// WriteCharacterAndRetain creates or appends a card. Its caller retains the
// new revision from the asset row in the same account write transaction.
func WriteCharacterAndRetain(ctx context.Context, tx store.TxAccountScope, card CharacterPayload, baseContentID string, retain func(Revision) error) (Revision, error) {
	if retain == nil {
		return Revision{}, ErrMissingRoot
	}
	card, err := NormalizeCharacter(card)
	if err != nil {
		return Revision{}, err
	}
	imageIDs, err := requireCharacterImages(ctx, tx, card)
	if err != nil {
		return Revision{}, err
	}
	draft := Draft{Kind: CharacterKind, Payload: Payload{Character: &card}}
	return write(ctx, tx, draft, writeOptions{baseContentID: baseContentID}, func(r Revision) error {
		if err := holdRevisionImages(ctx, tx, r.ID, CharacterKind, imageIDs); err != nil {
			return err
		}
		return retain(r)
	}, validate)
}

func requireCharacterImages(ctx context.Context, tx store.TxAccountScope, card CharacterPayload) ([]string, error) {
	references := make(map[string]bool, len(card.Views)+len(card.Sources))
	for _, source := range card.Sources {
		references[source.ContentRevisionID] = false
	}
	for _, view := range card.Views {
		references[view.ContentRevisionID] = true
	}
	for _, group := range card.StyleGroups {
		for _, view := range group.Views {
			references[view.ContentRevisionID] = true
		}
	}
	ids := slices.Sorted(maps.Keys(references))
	var unavailable []string
	for _, id := range ids {
		purpose := "display"
		if references[id] {
			purpose = "generation_reference"
		}
		r, err := RequireUsable(ctx, tx, id, purpose)
		switch {
		case err == nil && r.Kind == "image":
		case err == nil || errors.Is(err, ErrNotFound) || errors.Is(err, ErrUsageDenied) ||
			errors.Is(err, ErrMissingRoot) || errors.Is(err, store.ErrNoRows):
			unavailable = append(unavailable, id)
		default:
			return nil, err
		}
	}
	if len(unavailable) > 0 {
		return nil, &CharacterImageError{RevisionIDs: unavailable}
	}
	return ids, nil
}
