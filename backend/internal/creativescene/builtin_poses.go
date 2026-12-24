package creativescene

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/image/webp"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
)

//go:embed poses.json
var posesJSON []byte

//go:embed builtin_thumbnails/poses/*.webp
var builtinPoseThumbnailFS embed.FS

const builtinPoseThumbnailDir = "builtin_thumbnails/poses/"

var builtinPoseCategories = []string{"stand", "sit", "action", "hand", "portrait", "cosplay"}

type builtinPoseSource struct {
	Author  string `json:"author"`
	License string `json:"license"`
	Note    string `json:"note,omitempty"`
}

type builtinPoseSpec struct {
	ID         string                              `json:"id"`
	Label      string                              `json:"label"`
	Category   string                              `json:"category"`
	Tags       []string                            `json:"tags"`
	RigKind    string                              `json:"rig_kind"`
	LegLengthM *float64                            `json:"leg_length_m"`
	Bones      map[string]creativecontent.PoseBone `json:"bones"`
	Source     builtinPoseSource                   `json:"source"`
}

// BuiltinPose is a catalog entry as search_assets lists it.
type BuiltinPose struct {
	ID              string   `json:"builtin_id"`
	Kind            string   `json:"kind"`
	Label           string   `json:"label"`
	Category        string   `json:"category"`
	CategoryLabel   string   `json:"category_label"`
	Tags            []string `json:"tags"`
	RigKind         string   `json:"rig_kind"`
	BoneCount       int      `json:"bone_count"`
	HasHipsPosition bool     `json:"has_hips_position"`
	HasFingers      bool     `json:"has_fingers"`
}

// BuiltinPoseFacts includes the full pose and its source as read_asset returns it.
type BuiltinPoseFacts struct {
	BuiltinPose
	Description  string                              `json:"description,omitempty"`
	LegLengthM   *float64                            `json:"leg_length_m,omitempty"`
	Bones        map[string]creativecontent.PoseBone `json:"bones"`
	Regions      []string                            `json:"regions"`
	BonesPreview []string                            `json:"bones_preview"`
	Source       builtinPoseSource                   `json:"source"`
}

type builtinPoseCatalog struct {
	list       []BuiltinPoseFacts
	byID       map[string]int
	thumbnails map[string][]byte
}

var builtinPoses = mustLoadBuiltinPoses(posesJSON, builtinPoseThumbnailFS, append(BuiltinMaterialIDs(), BuiltinModelIDs()...))

func mustLoadBuiltinPoses(raw []byte, thumbs fs.FS, existingIDs []string) builtinPoseCatalog {
	catalog, err := parseBuiltinPoses(raw, thumbs, existingIDs)
	if err != nil {
		panic(fmt.Sprintf("creativescene: poses.json: %v", err))
	}
	return catalog
}

func parseBuiltinPoses(catalogJSON []byte, thumbs fs.FS, existingIDs []string) (builtinPoseCatalog, error) {
	var file struct {
		Categories []materialCategory `json:"categories"`
		Poses      []builtinPoseSpec  `json:"poses"`
	}
	var catalog builtinPoseCatalog
	dec := json.NewDecoder(bytes.NewReader(catalogJSON))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&file); err != nil {
		return catalog, err
	}
	if err := dec.Decode(new(json.RawMessage)); err != io.EOF {
		return catalog, errors.New("清单有尾随内容")
	}
	if file.Categories == nil || file.Poses == nil {
		return catalog, errors.New("清单须包含 categories 和 poses 数组")
	}

	// The typed decoder treats explicit nulls as omissions or zeroes.
	var structure any
	if err := json.Unmarshal(catalogJSON, &structure); err != nil {
		return catalog, err
	}
	if field := poseNullField("清单", structure); field != "" {
		return catalog, fmt.Errorf("%s 不能为 null", field)
	}

	labels := make(map[string]string, len(file.Categories))
	for _, category := range file.Categories {
		if !slices.Contains(builtinPoseCategories, category.ID) || strings.TrimSpace(category.Label) == "" {
			return catalog, fmt.Errorf("非法姿态品类 %q", category.ID)
		}
		if _, duplicate := labels[category.ID]; duplicate {
			return catalog, fmt.Errorf("姿态品类 %q 重复", category.ID)
		}
		labels[category.ID] = category.Label
	}
	otherIDs := make(map[string]bool, len(existingIDs))
	for _, id := range existingIDs {
		if otherIDs[id] {
			return catalog, fmt.Errorf("内置材质与模型 %q 重名", id)
		}
		otherIDs[id] = true
	}
	catalog.byID = make(map[string]int, len(file.Poses))
	for _, spec := range file.Poses {
		if _, duplicate := catalog.byID[spec.ID]; duplicate {
			return catalog, fmt.Errorf("姿态 %q 重复", spec.ID)
		}
		if otherIDs[spec.ID] {
			return catalog, fmt.Errorf("姿态 %q 与内置材质或模型重名", spec.ID)
		}
		facts, err := checkBuiltinPose(spec, labels[spec.Category])
		if err != nil {
			return catalog, fmt.Errorf("姿态 %q：%w", spec.ID, err)
		}
		catalog.byID[spec.ID] = len(catalog.list)
		catalog.list = append(catalog.list, facts)
	}
	var err error
	catalog.thumbnails, err = loadBuiltinPoseThumbnails(thumbs, catalog.list)
	return catalog, err
}

func checkBuiltinPose(spec builtinPoseSpec, categoryLabel string) (BuiltinPoseFacts, error) {
	switch {
	case !versionedID.MatchString(spec.ID):
		return BuiltinPoseFacts{}, errors.New("id 须为 名称@版本")
	case strings.TrimSpace(spec.Label) == "" || utf8.RuneCountInString(spec.Label) > 80:
		return BuiltinPoseFacts{}, errors.New("label 须为 1 到 80 个字符")
	case categoryLabel == "":
		return BuiltinPoseFacts{}, fmt.Errorf("未知姿态品类 %q", spec.Category)
	case len(spec.Tags) > 16 || slices.ContainsFunc(spec.Tags, func(tag string) bool { return utf8.RuneCountInString(tag) > 32 }):
		return BuiltinPoseFacts{}, errors.New("最多 16 项标签，每项不超过 32 个字符")
	case spec.RigKind != "humanoid":
		return BuiltinPoseFacts{}, errors.New("rig_kind 须为 humanoid")
	case strings.TrimSpace(spec.Source.Author) == "" || strings.TrimSpace(spec.Source.License) == "":
		return BuiltinPoseFacts{}, errors.New("source 须写明 author 和 license")
	}

	payload := creativecontent.PosePayload{RigKind: spec.RigKind, LegLengthM: spec.LegLengthM, Bones: spec.Bones}
	normalized, err := ValidateNormalizePoseAsset(payload)
	if err != nil {
		return BuiltinPoseFacts{}, err
	}
	negativeZero := func(v float64) bool { return v == 0 && math.Signbit(v) }
	for key, bone := range normalized.Bones {
		original := payload.Bones[key]
		if !slices.Equal(bone.Rotation, original.Rotation) || !slices.Equal(bone.Position, original.Position) ||
			slices.ContainsFunc(original.Rotation, negativeZero) || slices.ContainsFunc(original.Position, negativeZero) {
			return BuiltinPoseFacts{}, fmt.Errorf("骨骼 %q 的旋转和位移须规范化", key)
		}
	}
	if spec.LegLengthM != nil && *spec.LegLengthM != *normalized.LegLengthM {
		return BuiltinPoseFacts{}, errors.New("leg_length_m 须规范化")
	}
	brief, _ := creativecontent.PoseFactsOf(creativecontent.Payload{Pose: &normalized})
	return BuiltinPoseFacts{
		BuiltinPose: BuiltinPose{ID: spec.ID, Kind: creativecontent.PoseKind, Label: spec.Label, Category: spec.Category,
			CategoryLabel: categoryLabel, Tags: append([]string{}, spec.Tags...), RigKind: brief.RigKind, BoneCount: brief.BoneCount,
			HasHipsPosition: brief.HasHipsPosition, HasFingers: brief.HasFingers},
		Description: spec.Source.Note, LegLengthM: normalized.LegLengthM, Bones: normalized.Bones,
		Regions: brief.Regions, BonesPreview: brief.BonesPreview, Source: spec.Source,
	}, nil
}

func loadBuiltinPoseThumbnails(thumbs fs.FS, poses []BuiltinPoseFacts) (map[string][]byte, error) {
	byID := make(map[string][]byte, len(poses))
	referenced := make(map[string]bool, len(poses))
	for _, pose := range poses {
		name := builtinPoseThumbnailDir + strings.ReplaceAll(pose.ID, "@", "_") + ".webp"
		data, err := fs.ReadFile(thumbs, name)
		if err != nil {
			return nil, fmt.Errorf("姿态 %q 没有缩略图：%w", pose.ID, err)
		}
		cfg, err := webp.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return nil, fmt.Errorf("姿态 %q 缩略图不是有效 WebP：%w", pose.ID, err)
		}
		if cfg.Width != 256 || cfg.Height != 256 {
			return nil, fmt.Errorf("姿态 %q 缩略图须为 256 × 256，实际为 %d × %d", pose.ID, cfg.Width, cfg.Height)
		}
		byID[pose.ID], referenced[name] = data, true
	}
	names, err := fs.Glob(thumbs, builtinPoseThumbnailDir+"*.webp")
	if err != nil {
		return nil, err
	}
	for _, name := range names {
		if !referenced[name] {
			return nil, fmt.Errorf("缩略图 %s 不属于任何姿态", name)
		}
	}
	return byID, nil
}

// FindBuiltinPoses lists matching poses in catalog order. Each query word
// must occur in the label, category, tags or description. Category IDs can
// narrow the result.
func FindBuiltinPoses(query string, categories ...string) []BuiltinPose {
	words := strings.Fields(strings.ToLower(query))
	filterCategory := len(categories) != 0 && !slices.Contains(categories, "")
	out := []BuiltinPose{}
	for _, facts := range builtinPoses.list {
		pose := facts.BuiltinPose
		if filterCategory && !slices.Contains(categories, pose.Category) {
			continue
		}
		searchable := strings.Join([]string{pose.Label, pose.Category, pose.CategoryLabel, strings.Join(pose.Tags, "\n"), facts.Description}, "\n")
		searchable = strings.ToLower(searchable)
		if !slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(searchable, w) }) {
			pose.Tags = slices.Clone(pose.Tags)
			out = append(out, pose)
		}
	}
	return out
}

// BuiltinPoseByID returns an independent snapshot of the specified pose.
func BuiltinPoseByID(id string) (BuiltinPoseFacts, bool) {
	i, ok := builtinPoses.byID[id]
	if !ok {
		return BuiltinPoseFacts{}, false
	}
	facts := builtinPoses.list[i]
	facts.Tags = slices.Clone(facts.Tags)
	facts.Regions = slices.Clone(facts.Regions)
	facts.BonesPreview = slices.Clone(facts.BonesPreview)
	if facts.LegLengthM != nil {
		leg := *facts.LegLengthM
		facts.LegLengthM = &leg
	}
	bones := make(map[string]creativecontent.PoseBone, len(facts.Bones))
	for name, b := range facts.Bones {
		bones[name] = creativecontent.PoseBone{Rotation: slices.Clone(b.Rotation), Position: slices.Clone(b.Position)}
	}
	facts.Bones = bones
	return facts, true
}

// BuiltinPoseIDs lists the entries' IDs in catalog order.
func BuiltinPoseIDs() []string {
	ids := make([]string, len(builtinPoses.list))
	for i, pose := range builtinPoses.list {
		ids[i] = pose.ID
	}
	return ids
}

// BuiltinPoseThumbnail returns the entry's 256 × 256 WebP thumbnail.
func BuiltinPoseThumbnail(id string) ([]byte, bool) {
	thumb, ok := builtinPoses.thumbnails[id]
	return bytes.Clone(thumb), ok
}
