package creativeagent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"strconv"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// defaultCatalogSkills bounds the summary the catalog carries. The catalog
// answers "what can this deployment do"; browsing the whole directory is what
// the skills endpoint is for, and inlining an unbounded list here would make
// one request grow with the account.
const defaultCatalogSkills = 20

// SkillEntry is the discovery projection: enough to choose a skill and to name
// it in a later request, never the instructions. Those are loaded only for a
// run that fixed this version.
type SkillEntry struct {
	SkillID   string `json:"skill_id"`
	VersionID string `json:"skill_version_id"`
	// Origin tells a platform skill from one the account published itself. Two
	// skills may share a slug across those two catalogs.
	Origin        string `json:"origin"`
	Slug          string `json:"slug"`
	DisplayName   string `json:"display_name"`
	Description   string `json:"description"`
	VersionNumber int    `json:"version_number"`
	Digest        string `json:"digest"`
	MaxInputs     int    `json:"max_inputs,omitempty"`
	Available     bool   `json:"available"`
	// UnavailableWhy keeps a skill this deployment cannot yet run visible with
	// its reason rather than letting it silently disappear from the picker.
	UnavailableWhy string `json:"unavailable_reason,omitempty"`
}

type SkillPage struct {
	Items      []SkillEntry `json:"items"`
	NextCursor string       `json:"next_cursor"`
}

// SkillVersionView is one fixed version's summary and declaration. It is what a
// client gets when it asks about a version a message already references; the
// instructions and the storage addresses stay on the server.
type SkillVersionView struct {
	SkillID        string                   `json:"skill_id"`
	VersionID      string                   `json:"skill_version_id"`
	Origin         string                   `json:"origin"`
	DisplayName    string                   `json:"display_name"`
	Description    string                   `json:"description"`
	VersionNumber  int                      `json:"version_number"`
	SchemaVersion  int                      `json:"schema_version"`
	Digest         string                   `json:"digest"`
	Available      bool                     `json:"available"`
	UnavailableWhy string                   `json:"unavailable_reason,omitempty"`
	Manifest       creativeskill.Manifest   `json:"manifest"`
	Resources      []creativeskill.Resource `json:"resources"`
	CreatedAt      time.Time                `json:"created_at"`
}

// ToolEntry describes one registered tool. Effect class and impact are what a
// photographer needs to judge a skill's reach before starting it.
type ToolEntry struct {
	Key         string `json:"key"`
	Version     int    `json:"version"`
	DisplayName string `json:"display_name"`
	EffectClass string `json:"effect_class"`
	MaxImpact   int    `json:"max_impact"`
}

type CatalogView struct {
	CatalogVersion string `json:"catalog_version"`
	// SkillCatalogRevision changes whenever the skill summary below changes. It
	// is deliberately not the gateway's catalog_version: models come from a
	// configuration file the deployment ships, skills from a database any
	// import can move, and one string cannot answer both questions.
	SkillCatalogRevision string                    `json:"skill_catalog_revision"`
	LimitsVersion        string                    `json:"limits_version"`
	PolicyVersion        string                    `json:"policy_version"`
	Models               []llmgateway.CatalogEntry `json:"models"`
	Skills               []SkillEntry              `json:"skills"`
	Tools                []ToolEntry               `json:"tools"`
	Limits               Limits                    `json:"limits"`
}

// Catalog answers what this account may actually start right now. Capabilities
// come from the gateway and the skill directory; the browser never guesses them.
func (s *Service) Catalog(ctx context.Context, scope store.AccountScope) (CatalogView, error) {
	// Capability and catalog listing share one REPEATABLE READ snapshot so a
	// disabled account cannot observe platform skills published after check.
	var skills SkillPage
	if err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var err error
		skills, err = s.listSkillsInSnapshot(ctx, tx, "", "", defaultCatalogSkills)
		return err
	}); err != nil {
		return CatalogView{}, err
	}
	revision, err := skillCatalogRevision(skills.Items)
	if err != nil {
		return CatalogView{}, err
	}
	return CatalogView{
		CatalogVersion:       s.models.Version(),
		SkillCatalogRevision: revision,
		LimitsVersion:        s.limits.Version,
		PolicyVersion:        policyVersion,
		Models:               s.models.List(),
		Skills:               skills.Items,
		Tools:                s.registeredTools(),
		Limits:               s.limits,
	}, nil
}

// ListSkills is the picker's own query: the same directory the catalog summarises,
// searchable and paged. The account's own skills and the trusted platform
// catalog arrive as one list, because a photographer choosing one does not care
// which side of that line it came from.
func (s *Service) ListSkills(ctx context.Context, scope store.AccountScope, query, cursor string, limit int) (SkillPage, error) {
	var page SkillPage
	if err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var err error
		page, err = s.listSkillsInSnapshot(ctx, tx, query, cursor, limit)
		return err
	}); err != nil {
		return SkillPage{}, err
	}
	return page, nil
}

func (s *Service) listSkillsInSnapshot(ctx context.Context, tx store.ReadTxAccountScope, query, cursor string, limit int) (SkillPage, error) {
	page, err := s.skills.ListAccessibleSkillsInSnapshot(ctx, tx, query, cursor, limit)
	if err != nil {
		return SkillPage{}, err
	}
	registered := s.registeredToolRefs()
	items := make([]SkillEntry, 0, len(page.Items))
	for _, entry := range page.Items {
		available, why := runnableHere(registered, entry.ToolAllowlist)
		if available {
			available, why = s.modelsSupportSkill(entry.RequiredModelCapabilities)
		}
		if !available {
			s.logUnavailableSkill(entry.Slug, entry.SkillID, entry.VersionID, entry.Origin, why)
		}
		items = append(items, SkillEntry{
			SkillID: entry.SkillID, VersionID: entry.VersionID, Origin: entry.Origin,
			Slug: entry.Slug, DisplayName: entry.DisplayName, Description: entry.Description,
			VersionNumber: entry.VersionNumber, Digest: entry.Digest, MaxInputs: entry.MaxInputs,
			Available: available, UnavailableWhy: why,
		})
	}
	return SkillPage{Items: items, NextCursor: page.NextCursor}, nil
}

// SkillVersion answers about one fixed version, including one a message froze
// before it was withdrawn. Discovery hides a withdrawn version; a message that
// already references it still has to render.
func (s *Service) SkillVersion(ctx context.Context, scope store.AccountScope, skillID, versionID string) (SkillVersionView, error) {
	var snapshot creativeskill.Snapshot
	if err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var err error
		snapshot, err = s.skills.ResolveVersionInSnapshot(ctx, tx, skillID, versionID)
		return err
	}); err != nil {
		return SkillVersionView{}, err
	}
	available, why := runnableHere(s.registeredToolRefs(), snapshot.Manifest.Dependencies())
	if available {
		available, why = s.modelsSupportSkill(snapshot.Manifest.RequiredModelCapabilities)
	}
	if !snapshot.Usable() {
		// The author's own switch comes first: a version nobody may start is not
		// made available by the fact that its tools happen to be registered.
		available = false
		why = withdrawnReason(snapshot)
	}
	return SkillVersionView{
		SkillID: snapshot.SkillID, VersionID: snapshot.ID, Origin: snapshot.Origin,
		DisplayName: snapshot.DisplayName, Description: snapshot.Description,
		VersionNumber: snapshot.VersionNumber, SchemaVersion: snapshot.SchemaVersion,
		Digest: snapshot.Digest, Available: available, UnavailableWhy: why,
		Manifest: snapshot.Manifest, Resources: snapshot.Resources, CreatedAt: snapshot.CreatedAt,
	}, nil
}

func withdrawnReason(snapshot creativeskill.Snapshot) string {
	if snapshot.DisabledReason != "" {
		return snapshot.DisabledReason
	}
	return "该 Skill 版本已停用"
}

// logUnavailableSkill tells the operator why a skill is unavailable. The
// browser leaves such a skill out of the picker without a word, because the
// cause is this deployment's, not something a creator can act on; the log is
// where it has to be explained.
func (s *Service) logUnavailableSkill(slug, skillID, versionID, origin, why string) {
	if _, seen := s.unavailableLogged.LoadOrStore(versionID, struct{}{}); seen {
		return
	}
	s.logger.Warn("creative skill unavailable",
		slog.String("slug", slug), slog.String("skill_id", skillID),
		slog.String("version_id", versionID), slog.String("origin", origin),
		slog.String("reason", why))
}

// runnableHere reports whether this deployment can actually dispatch what a
// skill declares. A skill whose tools are not registered cannot reach its own
// completion standard, and saying so in the picker is better than letting a run
// discover it halfway through and stop as partial.
func runnableHere(registered map[string]bool, allowlist []string) (bool, string) {
	for _, tool := range allowlist {
		tool = dependencyRef(tool)
		if !registered[tool] {
			return false, "所需工具尚未在本部署注册：" + tool
		}
	}
	return true, ""
}

// skillCatalogRevision is a digest of the summary, not a counter. What a client
// needs is "has this changed since I cached it", and the honest answer for a
// per-account view assembled from several rows is a hash of the answer itself.
//
// It hashes the serialised entries rather than a hand-picked set of fields.
// Picking fields means every field added to SkillEntry later has to be
// remembered here, and forgetting one is silent: the client keeps rendering a
// stale name because the revision it cached still matches. Renaming a skill
// without activating a new version changes the entry but not its version id,
// which is exactly the case a field list gets wrong.
func skillCatalogRevision(entries []SkillEntry) (string, error) {
	// Field order in the encoding is the struct's declaration order, so this is
	// stable for a given build; reordering the struct only costs clients one
	// refetch.
	body, err := json.Marshal(entries)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:])[:32], nil
}

func toolRef(key string, version int) string {
	return key + "@" + strconv.Itoa(version)
}

func (s *Service) registeredToolRefs() map[string]bool {
	tools := s.registeredTools()
	refs := make(map[string]bool, len(tools))
	for _, tool := range tools {
		refs[toolRef(tool.Key, tool.Version)] = true
	}
	return refs
}

// registeredTools projects readiness when read, matching runtime admission.
// Generator.Models is empty until its queue is bound after SetGenerator.
// Caching this projection during composition would freeze that empty state.
func (s *Service) registeredTools() []ToolEntry {
	return deployedToolEntries(s)
}

func (s *Service) modelsSupportSkill(required []string) (bool, string) {
	if len(required) == 0 {
		return true, ""
	}
	reason := "没有可用模型满足 Skill 依赖"
	for _, m := range s.models.List() {
		if m.Available {
			reason = modelSupportsSkill(creativeskill.Manifest{RequiredModelCapabilities: required}, m.Capability)
			if reason == "" {
				return true, ""
			}
		}
	}
	return false, reason
}

// Search vocabulary is private to the embedded agent. The HTTP projection,
// Skill dependencies and external tool descriptions keep their original shape.
func toolDomain(name string) string {
	switch name {
	case shareBrushTool:
		return "image"
	case searchSkillsTool, loadSkillTool, readSkillTool:
		return "skill"
	case readHistoryTool, readResultTool, updatePlanTool:
		return "run"
	case searchWebTool, readWebpageTool, searchImagesTool, searchSocialTool, importWebImagesTool:
		return "web"
	case readSceneTool, editSceneTool, renderViewTool, poseCharacterTool, writeModelTool, exportShotsTool:
		return "scene"
	case searchAssetsTool, readAssetTool, readLibraryTool, readLibraryResultTool, saveLibraryTool, organizeAssetsTool, manageLibraryTool, trashAssetsTool, restoreAssetsTool, conversationAssetsTool, createCharacterTool, reviseCharacterTool:
		return "asset"
	}
	if imageDocumentKey(name) {
		return "image"
	}
	return "canvas"
}

var discoveryAliases = map[string]string{
	exportShotsTool:        "相机 摄像机 机位 分镜 线稿 白模图 白模 材质光照图 放到画布 导出 出图 lineart clay export",
	renderViewTool:         "检查穿模 检查接触 握柄 右手 取景 预览 回看 打光 景深 镜头 preview render",
	poseCharacterTool:      "关节 握柄 姿势 手指 动作 摆姿 右手 骨骼 pose",
	readSceneTool:          "场景 层级 机位 时间线 scene",
	editSceneTool:          "搭建 摄影机 相机 灯光 布光 修改场景 动画 关键帧",
	writeModelTool:         "生成模型 建模 几何 mesh",
	searchAssetsTool:       "找素材 查角色 角色 三视图 设定图 角色卡 参考图 姿态库 贴图 素材库 资产检索 reference assets",
	readAssetTool:          "查看素材 查看参考图 读取三视图 读取设定图",
	conversationAssetsTool: "会话素材 对话图片",
	readCanvasTool:         "查看节点 画布结构 连接",
	editCanvasTool:         "放到画布 修改节点 连线 置入",
	shareBrushTool:         "借笔 接笔 分享画笔 笔刷 预设 取用 给我一支 橡皮 brush preset",
	paintImageTool:         "修发丝 头发 绘画 手绘 擦除 橡皮 笔刷 蒙版 retouch brush",
	editImageDocTool:       "图层 调色 蒙版 混合模式 调整层",
	inspectImageTool:       "局部 放大 回看 取色 吸管 细节 zoom",
	getImageSelectionTool:  "选区 轮廓",
	transformImageTool:     "图层变换 缩放 旋转",
	generateNodeTool:       "生图 视频 generation",
	searchSocialTool:       "社媒 小红书 图片", searchImagesTool: "搜图 网图", searchWebTool: "联网 搜索网页",
}
