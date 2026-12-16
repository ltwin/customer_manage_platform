package creativescene

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/config"
	"github.com/samson/customer-manage-platform/backend/internal/platform/immutablefs"
	"golang.org/x/image/webp"
)

//go:embed hdris.json
var hdrisJSON []byte

//go:embed builtin_hdri_thumbnails
var hdriThumbnails embed.FS

var hdriName = regexp.MustCompile(`^[0-9a-f]{64}\.(hdr|exr)$`)

type hdriFile struct {
	BuiltinTextureFile
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Format string `json:"format"`
}

type hdriSpec struct {
	ID         string        `json:"id"`
	Label      string        `json:"label"`
	Category   string        `json:"category"`
	File       hdriFile      `json:"file"`
	Offset     *float64      `json:"ev_offset"`
	InputSpace string        `json:"input_space"`
	Tags       []string      `json:"tags"`
	Source     builtinSource `json:"source"`
}

type hdriCatalog struct {
	list   []hdriSpec
	files  []BuiltinTextureFile
	labels map[string]string
	thumbs map[string][]byte
}

var builtinHDRIs = loadHDRIs(hdrisJSON, hdriThumbnails)

func loadHDRIs(data []byte, thumbs fs.FS) hdriCatalog {
	catalog, err := parseHDRIs(data, thumbs)
	if err != nil {
		panic(fmt.Sprintf("creativescene: hdris.json: %v", err))
	}
	return catalog
}

func parseHDRIs(data []byte, thumbs fs.FS) (hdriCatalog, error) {
	var file struct {
		Categories []materialCategory `json:"categories"`
		HDRIs      []hdriSpec         `json:"hdris"`
	}
	c := hdriCatalog{labels: map[string]string{}, thumbs: map[string][]byte{}}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&file); err != nil {
		return c, err
	}
	if dec.Decode(new(json.RawMessage)) != io.EOF || len(file.HDRIs) == 0 {
		return c, errors.New("HDRI 清单为空或有尾随内容")
	}
	for _, cat := range file.Categories {
		if !slices.Contains([]string{"studio", "indoor", "outdoor", "night", "industrial"}, cat.ID) || cat.Label == "" || c.labels[cat.ID] != "" {
			return c, fmt.Errorf("无效或重复品类 %q", cat.ID)
		}
		c.labels[cat.ID] = cat.Label
	}
	seen := map[string]bool{}
	for _, id := range append(BuiltinPoseIDs(), BuiltinModelIDs()...) {
		seen[id] = true
	}
	for id := range materials.byID {
		seen[id] = true
	}
	for _, e := range file.HDRIs {
		if seen[e.ID] || seen[e.File.Name] || c.labels[e.Category] == "" || !e.valid() {
			return c, fmt.Errorf("HDRI 条目无效或重复 %q", e.ID)
		}
		seen[e.ID], seen[e.File.Name] = true, true
		name := "builtin_hdri_thumbnails/" + strings.ReplaceAll(e.ID, "@", "_") + ".webp"
		data, err := fs.ReadFile(thumbs, name)
		if err != nil {
			return c, err
		}
		cfg, err := webp.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width != 512 || cfg.Height != 256 {
			return c, fmt.Errorf("缩略图须为 512×256 WebP：%s", name)
		}
		c.thumbs[e.ID] = data
		f := e.File.BuiltinTextureFile
		f.Material = e.ID
		c.files = append(c.files, f)
	}
	names, err := fs.Glob(thumbs, "builtin_hdri_thumbnails/*.webp")
	if err != nil || len(names) != len(c.files) {
		return c, errors.New("HDRI 缩略图与清单不一致")
	}
	c.list = file.HDRIs
	return c, nil
}

func (e hdriSpec) valid() bool {
	f := e.File
	return versionedID.MatchString(e.ID) && strings.TrimSpace(e.Label) != "" && utf8.RuneCountInString(e.Label) <= 60 &&
		hdriName.MatchString(f.Name) && path.Ext(f.Name) == "."+f.Format && (f.URL == "" || strings.HasPrefix(f.URL, "https://")) &&
		f.Bytes > 0 && f.Bytes <= creativecontent.MaxHDRIBytes && f.Width > 0 && f.Width <= creativecontent.MaxHDRIWidth && f.Height > 0 && f.Height <= creativecontent.MaxHDRIHeight &&
		2*f.Width >= 3*f.Height && 2*f.Width <= 5*f.Height && e.Offset != nil && in(*e.Offset, -10, 10) && e.InputSpace == "linear_srgb" && len(e.Tags) <= 16 &&
		e.Source.Site != "" && e.Source.Asset != "" && e.Source.Author != "" && e.Source.License == "CC0"
}

// BuiltinHDRI includes a ready-to-use set_environment sky.
type BuiltinHDRI struct {
	ID            string        `json:"builtin_id"`
	Title         string        `json:"title"`
	Category      string        `json:"category"`
	CategoryLabel string        `json:"category_label"`
	Tags          []string      `json:"tags"`
	InputSpace    string        `json:"input_space"`
	Offset        float64       `json:"ev_offset"`
	Sky           Sky           `json:"sky"`
	Source        builtinSource `json:"source"`
}

func BuiltinHDRIs(query string) []BuiltinHDRI {
	words := strings.Fields(strings.ToLower(query))
	result := []BuiltinHDRI{}
	for _, e := range builtinHDRIs.list {
		label := builtinHDRIs.labels[e.Category]
		text := strings.ToLower(strings.Join([]string{e.ID, e.Label, e.Category, label, e.Source.Asset, strings.Join(e.Tags, " ")}, "\n"))
		if slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(text, w) }) {
			continue
		}
		result = append(result, BuiltinHDRI{ID: e.ID, Title: e.Label, Category: e.Category, CategoryLabel: label, Tags: slices.Clone(e.Tags), InputSpace: e.InputSpace, Offset: *e.Offset, Sky: Sky{Kind: "hdri", HDRI: &e.ID}, Source: e.Source})
	}
	return result
}

func BuiltinHDRIByID(id string) (BuiltinHDRI, bool) {
	for _, e := range BuiltinHDRIs("") {
		if e.ID == id {
			return e, true
		}
	}
	return BuiltinHDRI{}, false
}

func BuiltinHDRIThumbnail(id string) ([]byte, bool) {
	b, ok := builtinHDRIs.thumbs[id]
	return bytes.Clone(b), ok
}

func BuiltinHDRIFiles() []BuiltinTextureFile { return slices.Clone(builtinHDRIs.files) }

func KnownHDRIFile(file string) bool {
	return slices.ContainsFunc(builtinHDRIs.files, func(f BuiltinTextureFile) bool { return f.Name == file })
}

func checkHDRISelection(s Sky) error {
	if s.Kind != "hdri" || s.HDRI == nil {
		return nil
	}
	if _, ok := builtinHDRIs.thumbs[*s.HDRI]; ok {
		return nil
	}
	var ids []string
	for _, e := range builtinHDRIs.list {
		ids = append(ids, e.ID)
	}
	return invalidAt("environment.sky.hdri", "未知内置 HDRI %q，可选 %s", *s.HDRI, strings.Join(ids, "、"))
}

// The content-addressed store and integrity checks are shared with the
// material library. The prefix and catalog are separate, including on OSS.
func NewBuiltinHDRIs(store immutablefs.ObjectStore) *BuiltinTextures {
	return &BuiltinTextures{store: store, prefix: "scene-hdris/", files: builtinHDRIs.files}
}

func ComposeBuiltinHDRIs(cfg config.Config) (*BuiltinTextures, error) {
	store, err := composeBuiltinStore(cfg, cfg.SceneHDRILocalRoot)
	if err != nil {
		return nil, err
	}
	return NewBuiltinHDRIs(store), nil
}
