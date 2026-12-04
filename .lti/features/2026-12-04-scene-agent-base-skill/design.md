# Design

## 设计上下文与关键决策

本设计承接 [proposal.md](proposal.md) 与已收敛的探索共识 [discovery/brainstorm.md](discovery/brainstorm.md)，遵循 `.lti/contracts/`（`api`、`data`、`glossary`、`patterns`）与既有内置 Skill、场景工具及客户端任务架构。

### 已采用的关键决策

1. **内置基础 3D Skill 采用三级渐进式加载且零框架改动**
   - 沿用现有 `deploy/creative-skills/<slug>.v1/` 目录规范与 `creativeskill.SyncPlatform` 启动发布机制（`backend/internal/creativeskill/sync.go:53-104`），复用现有 `ActivatedSkillsPerRun = 20` 同轮多 Skill 叠加与 `carrySkills` 跨轮延续能力（`backend/internal/creativeagent/skill_runtime.go:336-352,447-454`）。
   - 严格遵守 `creativeskill/package_standard.go:17-58` 的 v2 包解析约定：`SKILL.md` 顶部的 YAML frontmatter 声明 `name: scene-fundamentals` 与 `description`（控制在 192 UTF-8 字节以内，避免被 `skill_runtime.go:217` 截断）；`manifest.json` 声明 `manifest_schema_version: 2`、`display_name: "3D 场景基础指南"`、`required_tools: ["read_scene@1", "edit_scene@1", "read_skill_resource@2"]`、`required_model_capabilities: ["tool_calling"]` 与中立轻量的 `output_guidance`。不绑定条件开放工具 `render_view@1` / `read_library@2`，确保纯文本模型和未开素材库权限的账号均可见可加载。
   - **正交共存边界**：`SKILL.md` 明确声明与 `scene-posing`（精细摆姿）、`scene-agent-modeling`（复杂代码建模）、`cosplay-shoot-planning` / `character-card`（上层策划与角色资产）的边界与优先级（专项流程与输出契约优先，本 Skill 仅作为场景级设置与出图决策底座）；且明确「本轮开放 `render_view` 时先回看确认，纯文本模型未开放时基于 `read_scene` 核对参数」。
2. **常驻说明激进瘦身：硬契约留工具、选型与经验迁 Skill、内置触发不污染工具描述**
   - 备选对比：仅纠偏不瘦身（保守但继续承担全对话常驻体积）vs 激进瘦身（显著缩减非 3D 对话上下文，靠触发指引+编辑器轻量提醒+确定性测试/评测兜底）。Owner 已拍板激进瘦身。
   - 保留边界：`scene_tools.go` 保留全部字段名、枚举、取值范围、互斥/缺省规则、`MaterialCatalog()`、`BuiltinCatalog()`、`asset_lookup_test.go:822-826` 断言写法及所有冲突/关键帧/分镜约束；迁出打光数值配方、EV100 表、大气 4 档预设、空气透视小场景倍率、体积密度示例、渲染器与分辨率详细权衡；同步修正 `realtime_gi` 世界空间层与 AgX 程序太阳基准 `3.2`（`litLook.ts:18-19`）两处滞后表述。
   - **外部 MCP 洁净边界**：不在 `edit_scene.Desc` 等公共工具说明里写「调用 `load_skill`」，把加载触发指引完全放在内置专用上下文（`instructions/base.md` 与 3D 编辑器 `skillDiscoveryText`），避免未来外部 MCP C2 复用 `scene_tools.go` 时向外部模型推荐不可调用的工具。
   - **测试守卫迁移**：`scene_tools_test.go` 保留硬契约、枚举、范围、分辨率归属与资产放置断言，把原有的打光/大气/EV100/体积经验值断言迁去校验解析后的 `scene-fundamentals.v1` 包内容，确保知识零丢失。
3. **3D 编辑器上下文轻量提醒放在 `newRunExecution` 确定性拼装阶段**
   - 不在 `CreateRun` 写死到 `creative_run_inputs`（避免与后续 `carrySkills` 状态脱节），也不把 Skill 正文自动注入系统提示词；而是在 `execution.go` 冻结完 `skill_discovery` 与执行完 `carrySkills` 后，基于冻结态按 `SkillID` 判重：仅当存在 `scene_context` 且平台 `scene-fundamentals` 未被 `held.Skill` 选定也未被 `carrySkills` 延续时，在 `skillDiscoveryText` 前缀附 1 句短提醒（首屏命中 `origin == "platform" && slug == "scene-fundamentals"` 时附精确 `skill_version_id`；若首屏 20 项被更新条目挤出且 `NextCursor != ""`，则提示用 `search_skills` 查找）。
   - 不在 `context.go` 窗口裁剪层另建一套动态正文重检测（保持与既有 `carrySkills` 的「未压缩前延续」抽象一致）。
4. **双通道渲染能力透传共享同一封闭白名单结构 `RenderCapability`**
   - 备选对比：仅任务回执（无法事前提醒）vs 双通道（`scene_context` 事前 + `render_view`/`export_shots` 回执事后）。Owner 已拍板双通道。
   - 两侧复用同一 `creativescene.RenderCapability` 结构、`DecodeRenderCapabilityStrict` 严格解码器与 `CreativeSceneRenderCapability` OpenAPI schema，全部字段为封闭枚举或有界正整数、无任何自由字符串，防提示词注入且消除前后端定义漂移。
5. **不维护旧工具说明的 `checkpoint` 副本（按发布排空边界处理）**
   - 修改 `scene_tools.go` 描述会改变 `checkpoint.go:79` 的 `registryDigest`（与仓库近期 5 次修改 `scene_tools.go` 的做法一致）。不在 `checkpoint.go` 中为旧版长文本说明复制维护第二套副本，而是明确单实例部署上线前排空在途停靠运行（或接受升级瞬间停靠运行按既有 `errCheckpointVersion` 失败重试）。

## 领域模型与业务规则

本次不引入新的持久化聚合或数据库表，复用既有 `creativescene.Scene`、`creativescene.Job`、`creativeagent.SceneContext` 与 `creativeskill.Package`，新增一个值对象并修正一处读模型映射：

### 1. 值对象 `creativescene.RenderCapability`（新增）

表示某客户端渲染上下文（当前视口或离屏任务执行端）的能力与实时 GI 世界空间层运行态快照，纯只读诊断值对象，不影响场景渲染指纹与文档修订：

```go
// backend/internal/creativescene/render_capability.go
type RenderCapability struct {
	Backend        string           `json:"backend"`                    // "webgpu" | "compatibility"
	MaxTextureSize *int             `json:"max_texture_size,omitempty"` // 1..65536 (px)
	WorldTrace     *WorldTraceState `json:"world_trace,omitempty"`
}

type WorldTraceState struct {
	State    string `json:"state"`               // 见下方 8 态枚举
	MapsOver *int   `json:"maps_over,omitempty"` // 1..10000，仅 ready_full / ready_proxy 允许
}
```

- **合法状态与业务不变量**：
  - `Backend` 必填，仅接受 `"webgpu"`、`"compatibility"`（前端 `Backend.kind === 'webgpu' && !Backend.compatibility` 映射为 `"webgpu"`，其余包括 WebGL2 与 WebGPU 兼容模式均映射为 `"compatibility"`，与 `RenderPanel.tsx:122` 口径一致）。
  - `MaxTextureSize` 可选；存在时必须为 JSON 整数且满足 `1 <= v <= 65536`；显式 `null` 拒绝。
  - `WorldTrace` 可选；存在时 `State` 必为以下 8 个枚举之一（统一视口与离屏状态表）：
    - `"ready_full"`（屏幕外反射使用原始几何就绪；探针在两档均使用代理几何，见 `RenderPanel.tsx:14-16`、`base.ts:847`）
    - `"ready_proxy"`（场景较大，屏幕外反射也退为简化几何代理）
    - `"preparing"`（底座构建或探针预热中 — **仅 `scene_context` 视口快照允许；已完成渲染任务 `render_view`/`export_shots` 禁止，传入返回 `400 validation_failed`**）
    - `"off_compatibility"`（兼容模式未绘制屏幕外光照与反射）
    - `"off_device"`（设备上限不足，未绘制屏幕外光照与反射）
    - `"off_disabled"`（手动关闭世界空间层）
    - `"too_large"`（场景过大，回落屏幕空间）
    - `"failed"`（世界空间层暂时不可用，回落屏幕空间）
  - `MapsOver` 可选；仅在 `State` 为 `"ready_full"` 或 `"ready_proxy"` 时允许且为 JSON 整数 `1 <= v <= 10000`，其他状态传入或显式 `null` 均返回校验错误。（注：离屏渲染在 `host/render.ts:205` 遇 `mapsOver > 0` 会按既有策略直接失败并回报 `host_error`，故 `maps_over` 实际仅由视口诊断上报，离屏成功回执不携带。）
- **服务端固定文案映射（信任边界保证）**：`RenderCapability.EditorSummary() string` 仅查枚举表和格式化有界整数，生成给助手阅读的中文视口摘要（例如：`当前视口渲染环境：兼容模式（最大纹理 4096 px）；实时 GI 屏幕外光照与反射：未启用（兼容模式）。（实际导出能力取决于最终执行任务的页面设备）`），绝不透传任意客户端字符串。

### 2. 派生读模型修正 `creativescene.ObjectView.Volume`

- `data: 体积物件`（`.lti/contracts/data.md:846`）已规定助手为 `volume` 的读取方，但 `ObjectView`（`backend/internal/creativescene/agent.go:451-474`）漏定义了 `Volume *Volume` 字段。
- 规则：所有走 `objectView()` 的非 `brief` 读回路径（`read_scene` 基础读取、按 `object_ids` 读取、按 `frame` 求值读取，以及 `edit_scene` 冲突回显的 `conflicts[].current`）均透出 `o.Volume`；`read_scene` 仍遵循既有字节预算裁剪顺序，进入 `brief` 列表摘要或非 `volume` 物件时保持 `Volume == nil`（`omitempty` 省略）。

## 模块职责与协作

### 端到端主流程

```
[3D 编辑器视口 Viewport.tsx / SceneEditor.tsx]
  ├─ g.backend, g.compatibility, g.maxTextureSize → sceneStore.ui.backend（g.lost 时立即清空 backend/trace）
  ├─ LookView shown() 同步比较 state/reason/tier/mapsOver → sceneStore.ui.trace
  ├─ SceneEditor 用 shown?.render + effectiveEngine(display, !ortho) 映射 → context.ts (SceneContext.renderCapability)
  └─ AgentPanel → freezeComposerSubmission → agentQueue → agentState.ts (messageSteps) → POST /conversations/{id}/runs
        ↓
[creativeagent: CreateRun / inputs.go / execution.go / compaction.go / skill_runtime.go]
  ├─ CreateRun.Validate: 精确键名 + 非 null + DecodeRenderCapabilityStrict(allowPreparing=true)
  ├─ sceneInputsInTx 冻结 EditorContext.Prompt（含 RenderCapability.EditorSummary()）
  ├─ newRunExecution: initializeSkillPage（写入 CatalogEntry.Slug）→ carrySkills（返回 carriedSkillIDs）→ skillDiscoveryText
  │    └─ 若存在 scene_context 且平台 scene-fundamentals 未按 SkillID 激活/延续 → 附 1 行短提醒（精确 version_id 或 search_skills 退路）
  └─ 模型按需 load_skill(skill_version_id=...) → read_skill_resource(path="references/*.md")
        ↓
[creativescene & 离屏渲染端]
  ├─ read_scene / edit_scene 冲突 → creativescene.objectView → ObjectView 含 Volume
  └─ render_view / export_shots → 前端 host/render.ts & host/exportShots.ts
        ├─ traceReady 遇 mapsOver > 0 沿用既有 host_error 失败；成功时在每次 shoot 后、下次 setScene 前采集 world_trace
        ├─ exportShots 整批 confirm() 成功后汇总已绘制 lit+realtime_gi 目标的最严重降级态
        ├─ host/executor.ts 上报 POST /scene-jobs/{id}/complete (render/export.render_capability)
        └─ creativescene.Complete 校验 (allowPreparing=false) → 落库 JSONB → 前台等待与后台 sceneTaskSource.settle() 统一经 scene_tools.go 透传给助手
```

### 模块分工与边界

| 模块 / 目录 | 职责 | 非职责 | 依赖方向 |
|---|---|---|---|
| `deploy/creative-skills/scene-fundamentals.v1/` | 沉淀 3D 场景级选型决策总路由（合规 v2 frontmatter）与 4 份专题参考、多 Skill 正交原则、设备降级决策表 | 不覆盖摆姿关节细节、复杂建模代码规范、上层拍摄策划模板；不含可执行脚本 | 纯文本包，由 `creativeskill.SyncPlatform` 读取发布 |
| `backend/internal/creativescene` | 拥有 `RenderCapability` 值对象、`DecodeRenderCapabilityStrict` 严格解码器与 `EditorSummary()`；修复 `ObjectView.Volume`；校验并持久化任务回执中的 `render_capability` | 不感知助手对话、Skill 激活状态或提示词拼装 | 被 `creativeagent` 和 `httpapi` 消费，不反向依赖 `creativeagent` |
| `backend/internal/creativeagent` | 校验 `scene_context.render_capability` 并冻结进运行输入；精简并纠偏 `scene_tools.go` 与 `base.md`；在 3D 编辑器上下文未加载基础 Skill 时注入确定性短提醒；经前后台链路透传任务回执 `render_capability`；承载测试与评测用例 | 不直接操作 GPU 或场景文档持久化细节；不改动 `checkpoint.go` 哈希契约 | 依赖 `creativescene`、`creativeskill` |
| `api/openapi.yaml` & 生成物 | 定义共享 `CreativeSceneRenderCapability` schema 并扩展 `scene_context` 与 `CreativeSceneJobCompletePayload` | 路由注册不变（`creative_agent.go` / `creative_scene_jobs.go` 直接透传原始载荷给领域命令） | 单一契约真源 → `make generate` 生成 `api.gen.go` 与 `schema.d.ts` |
| `frontend/src/creative-scene` & `creative-canvas/editor` | 采集视口 `Backend`（含 `maxTextureSize`）+ `TraceStatus`（含 `mapsOver`、设备丢失清空、按 `effectiveEngine` 过滤）同步到 `sceneContext`；在离屏 `openShooter` / `renderView` / `renderShots` 采集实际执行端 `renderCapability` 随任务完成上报 | 不做服务端策略裁剪或提示词拼接；不把 GPU 状态复制进可编辑草稿或在重试时重采样 | 依赖 `schema.d.ts` 类型 |

## 关键机制

### 1. 基础 3D Skill 包结构与渐进式路由（`scene-fundamentals.v1`）

```
deploy/creative-skills/scene-fundamentals.v1/
├── manifest.json                         # manifest_schema_version: 2, display_name, required_tools, required_model_capabilities, output_guidance
├── SKILL.md                              # YAML frontmatter (name: scene-fundamentals, description: ≤192B UTF-8) + 总路由 + 正交原则 + 降级总则（≤ 3.5 KB）
└── references/
    ├── render-and-output.md              # 工作台 vs 实时 GI 质量/速度矩阵、切换时机、ready_full/ready_proxy 与降级表、1K-8K 与格式/透明选档
    ├── environment-and-volumes.md        # color/procedural/physical 三类天空选型、物理天空时段与 sun/moon 报告、4 档大气与空气透视、体积雾/烟/光束
    ├── lighting-and-exposure.md          # 棚拍/室内/室外布光、四类光源强度与软硬影、8 张阴影上限排障、物理环境测光 vs 手动 EV100 表、非物理 exposure_ev & AgX 太阳 3.2
    └── camera-materials-workflow.md      # 素模→精修→终渲节奏（区分开放/未开放 render_view）、焦段/传感器/景深对焦、材质贴图/面分配/无 UV 回退、导出图衔接 AI 重绘
```

- **最小合规 v2 Frontmatter 与 Manifest**：
  - `SKILL.md` 以 `---\nname: scene-fundamentals\ndescription: <≤192 UTF-8 字节>\n---\n` 开头（满足 `package_standard.go:17-41` 强校验）。
  - `manifest.json` 仅声明 `manifest_schema_version: 2`、`display_name: "3D 场景基础指南"`、`required_tools: ["read_scene@1", "edit_scene@1", "read_skill_resource@2"]`、`required_model_capabilities: ["tool_calling"]`、`output_guidance`（中立轻量，不规定固定排版模板）。
- **内容防冲突与称谓约束**：
  - `SKILL.md` 首节明确路由规则：涉及精细人形摆姿 → 叠加 `scene-posing`；涉及复杂代码建模 → 叠加建模专项 Skill；涉及拍摄策划/角色卡 → 遵从对应专项 Skill 流程，本 Skill 只回答场景级设置与出图决策。
  - 流程中明确：「若本轮开放 `render_view`，改完关键布光/渲染后先回看确认；纯文本模型未开放 `render_view` 时，结合 `read_scene` 核对参数后再引导创作者回看或导出」。
  - 全包禁用「摄影师」，统一使用「创作者」，并由 `builtin_skills_test.go` 扫描 `deploy/creative-skills/scene-fundamentals.v1/` 全部文件机械守卫；面向创作者回复时用通俗中文（如「工作台」「实时 GI」「环境测光」），不泄露内部枚举名。

### 2. `scene_tools.go` 瘦身边界与守卫矩阵

| 类别 | 留在 `scene_tools.go` | 迁入 `scene-fundamentals.v1` |
|---|---|---|
| 硬契约（字段名、枚举、取值范围、互斥、缺省、分辨率归属） | 全部保留（保障无 Skill 及外部 MCP C2 校验通过） | 不重复罗列全量字段语法，只讲选型与组合 |
| 目录与资产放置断言（`MaterialCatalog()`、`BuiltinCatalog()`、`kind:model`、`emissive`、`vertex_color` 等） | 全部保留（保持 `asset_lookup_test.go:822-826` 绿灯） | 仅写材质/贴图常见选型与避坑 |
| 经验数值与选型策略（`点光 20–80 cd`、EV100 表、大气 4 预设、空气透视 `50–200`、体积密度示例、`例（窗前的雾）`、工作台 vs 实时 GI 权衡） | 删除；并修正 2 处滞后（世界空间层、AgX 太阳 `3.2`）；**不**在工具描述中嵌入 `load_skill`（避免污染外部 MCP） | 完整沉淀到对应 `references/*.md`，并将 `scene_tools_test.go` 中对应的经验值断言迁去校验解析后的 Skill 包 |
| 新增返回字段说明 | `read_scene` 补 `volume` 说明；`render_view`/`export_shots` 补 `render_capability` 返回说明 | 写明如何根据 `render_capability` 调整策略或提醒创作者（含当前视口 vs 实际执行页区分） |

- 字节预算目标：实测普通非 3D 对话请求（工具定义 + `base.md`）总字节净减 **≥ 2.5 KB**，并确保 `compaction_regression_test.go` 全部通过（不放宽窗口基线）。

### 3. 3D 编辑器上下文轻量提醒的确定性判定

1. `backend/internal/creativeagent/compaction.go:148`：`skillIndexEntry` 新增可选 `Slug string \`json:"slug,omitempty"\``（兼容旧运行冻结的 `skill_discovery` JSON，不回查实时目录）。
2. `backend/internal/creativeagent/skill_runtime.go:214`：`initializeSkills` 遍历 `found.Items`（`creativeskill.CatalogEntry`）时，在 `e := skillEntry(s)` 后同步赋值 `e.Slug = entry.Slug`（`Snapshot` 不含 `Slug`，直接取自 `CatalogEntry`）。
3. `backend/internal/creativeagent/skill_runtime.go:336`：`carrySkills(ctx, history)` 改为返回 `(map[string]bool, error)`，键为成功延续激活的 **`entry.SkillID`**（而非 `VersionID`，避免平台从 v1 升级到 v2 后对已延续 v1 的对话误发提醒）。
4. `backend/internal/creativeagent/execute.go`：`assemble()` 在遍历冻结的 `creative_run_inputs` 时，遇到 `item.role == "selection"` 且 `item.snapshot` 中 `kind == "scene_context"` 时返回 `hasSceneContext = true`。
5. `backend/internal/creativeagent/execution.go`：`newRunExecution()` 依次完成 `initializeSkillPage()` → `carrySkills()` → `sceneFundamentalsHint(hasSceneContext, page, held.Skill, carriedSkillIDs)`：

| 条件 | 结果 |
|---|---|
| `hasSceneContext == false`（2D 画布或外部入口） | 不注入（返回 `""`） |
| 在 `page.Items` 找到 `Origin == "platform" && Slug == "scene-fundamentals"`：若 `held.Skill.SkillID == item.SkillID` 或 `carriedSkillIDs[item.SkillID]` 为真 | 不注入（返回 `""`） |
| 在 `page.Items` 找到 `Origin == "platform" && Slug == "scene-fundamentals"` 且未激活/未延续 | 在 `skillDiscoveryText` 前缀附 1 句短提醒，含精确 `item.VersionID` |
| `page.Items` 未命中平台 `scene-fundamentals` 且 `page.NextCursor == ""`（未同步或对本轮不可用，或旧冻结页无 `slug`） | 不注入（返回 `""`） |
| `page.Items` 未命中平台 `scene-fundamentals` 但 `page.NextCursor != ""`（被超过 20 个更新条目挤到下一页）：若 `held.Skill` 已是平台「3D 场景基础指南」或历史已延续则不注入；否则 | 附 1 句短提醒，建议用 `search_skills` 按名称「3D 场景基础指南」查找加载 |

- **回放与恢复边界说明**：新运行从冻结的 `creative_run_inputs`、`creative_agent_runs.skill_discovery` 与 `held.Skill` 确定性生成初始提醒；若运行已存在有效 checkpoint，恢复直接走 `runner.Resume` 重放已保存状态，不重拼初始 `prompt`。`carriedSkillIDs` 沿用既有 `carrySkills` 语义（历史未被压缩清除时视为延续）。

### 4. 双通道渲染能力采集、聚合与严格校验

1. **前端视口通道（事前）**：
   - `frontend/src/creative-scene/state/sceneStore.ts`：`Backend` 新增可选 `maxTextureSize?: number`。
   - `frontend/src/creative-scene/Viewport.tsx`：
     - `L324` 创建渲染器后写入 `backend: { kind: g.backend, compatibility: g.compatibility, maxTextureSize: g.maxTextureSize }`；
     - `L325-329` `g.lost` 触发（无论进入重建还是 `deviceGone`）时立即执行 `props.ui.setState({ backend: null, trace: null })`，杜绝设备丢失后把过期后端发给下一条消息；
     - `L1567` `LookView` 的 `shown(t)` 纳入 `mapsOver`：`t && \`${t.state}/${t.state === 'off' ? t.reason : t.state === 'ready' ? \`${t.tier}:${t.mapsOver ?? 0}\` : ''}\``，确保贴图超限数变化能到达 store（仍忽略 `preparing` 进度计数以免高频重渲）。
   - `frontend/src/creative-scene/render/capability.ts`（新增）：提供统一纯函数：
     - `viewportRenderCapability(backend, trace, warming, sceneEngine, viewEngine)`:
       - `backend == null` → `undefined`；
       - `backend` 固定映射为 `backend.kind === 'webgpu' && !backend.compatibility ? 'webgpu' : 'compatibility'`，`max_texture_size` 仅在为正整数时附带；
       - `world_trace` 仅在两种情况下附带：① `viewEngine === 'realtime_gi'` 且 `trace != null`（反映当前有效实时 GI 视口的实时状态，含 `warming && trace.state === 'ready'` 归为 `"preparing"`、`mapsOver` 映射）；② `sceneEngine === 'realtime_gi'` 且 `trace?.state === 'off'`（设备/兼容模式限制与当前显示模式无关，白模或正交下仍可事前提示）；其余情况（工作台、或切到白模/线框/正交时的历史几何 `ready`/`too_large`）一律省略 `world_trace`，避免发出过期几何状态。
     - `offscreenRenderCapability(gpu, worldTrace)` 与 `mergeWorldTrace(a, b)`：统一离屏映射与多镜降级合并。
   - `frontend/src/creative-scene/context.ts`：`SceneContext` 新增可选 `renderCapability?: CreativeSceneRenderCapability`，`same(a, b)` 对 `renderCapability` 做字段级深比较。
   - `frontend/src/creative-scene/SceneEditor.tsx`：`setSceneContext` 效果读取 `shown?.render`（`shown = u.preview?.scene ?? s.view?.scene`）并按与 `Viewport.tsx:1536` 一致的 `effectiveEngine(engineOf(shown.render), u.display, !(u.preview?.compare?.viewLock.ortho ?? u.ortho))` 计算 `viewEngine`，依赖 `u.backend, u.trace, u.probesWarming, u.display, u.ortho, u.preview?.compare?.viewLock.ortho, shown?.render`，调用 `viewportRenderCapability(...)` 写入 `setSceneContext`。
   - `frontend/src/creative-canvas/editor/agentState.ts`：`messageSteps` 在 `message.scene.renderCapability` 存在时附入 `scene_context.render_capability`；提交冻结点沿用既有 `freezeComposerSubmission` / `agentQueue`，不向可编辑草稿拷贝 GPU 状态，也不在重试时重采样。
2. **前端离屏任务通道（事后）**：
   - 保留 `host/render.ts:204-205` 既有行为：离屏 `traceReady` 发现 `s.state === 'ready' && s.mapsOver > 0` 时继续抛错，以 `host_error` 失败，不产出缺失贴图的成功图。
   - `host/render.ts`：`Shooter` 增加只读快照方法 `capability(look: Look): CreativeSceneRenderCapability`（读取 `g.backend` / `g.compatibility` / `g.maxTextureSize`，仅当 `look === 'lit' && effectiveEngine(engineOf(scene.render), 'lit', true) === 'realtime_gi'` 时映射 `traceBase(g, three, { incremental: false }).state` 为 `world_trace`——此时已完成 `traceReady`，绝不会为 `preparing` 且不会带 `maps_over`）；`renderView` 在 `shooter.shoot` 与 `shooter.confirm()` 成功后将 `renderCapability` 挂到 `Shot` 返回。
   - `host/exportShots.ts`：`renderShots` 在每次 `draw()` 成功完成 `shooter.shoot(...)` 后、下一次 `shooter.setScene(...)` 前采集该目标的 `world_trace`（仅对 `pass === 'lit'` 且该目标 `effectiveEngine === 'realtime_gi'` 的目标采集），并经 `mergeWorldTrace` 按最严重降级优先级 `failed > too_large > off_compatibility > off_device > off_disabled > ready_proxy > ready_full` 合并（仅在整批 `await shooter.confirm()` 成功后才将 `renderCapability` 附入 `RenderedShots`）。
   - `host/executor.ts`：`Shot` 类型扩可选 `renderCapability`，`renderView` 与 `exportShots` 提交成功 `CompletePayload` 时分别附带 `render.render_capability` 与 `export.render_capability`。
3. **后端集中严格解码与校验（信任边界）**：
   - 在 `backend/internal/creativescene/render_capability.go` 集中实现 `DecodeRenderCapabilityStrict(raw json.RawMessage, allowPreparing bool) (*RenderCapability, error)`：
     - 将对象解码为 `map[string]json.RawMessage`，**精确区分大小写**校验键名白名单（顶层仅允许 `backend`、`max_texture_size`、`world_trace`；`world_trace` 仅允许 `state`、`maps_over`），拒绝任何未知键、大小写变体（如 `Backend` / `Max_Texture_Size`）、显式 `null`、非整数数值（如小数/字符串/布尔）、越界整数、非法枚举、非 `ready_*` 态携带 `maps_over`，以及 `!allowPreparing` 时传入 `"preparing"`。
   - 在 `runs.go`（`CreateRun.Validate`）与 `jobs_complete.go`（`Complete.Validate`）中，对父对象（`scene_context`、`render`、`export`）用 `strings.EqualFold(k, "render_capability")` 扫描原始键：若存在非精确小写键或值为 `null` 直接返回 `400 validation_failed`；若存在合法 `"render_capability"` 键则交给 `DecodeRenderCapabilityStrict` 校验（`CreateRun` 传 `allowPreparing=true`，`Complete` 传 `allowPreparing=false`）。
   - **事务与幂等顺序**：按 `creativeops.Executor` 既有契约，重复 `operation_id` 先锁操作行并判重（同载权重放、异载荷返回 `409 idempotency_conflict`）；新操作则在任何领域副作用（占用运行槽、消费暂存上传、创建导出节点、修改任务终态）之前完成校验，非法输入直接返回 `400 validation_failed` 且无副作用。
   - `sceneInputsInTx` 冻结 `scene_context` 时，把 `rc.EditorSummary()` 拼入 `editor.Prompt` 并把校验过的 `rc` 写入 `Snapshot["render_capability"]` 留证。

## 接口与数据契约

- **契约状态**：**扩展**（全部为向后兼容的新增可选字段与读模型补齐，无破坏性变更，无数据库表结构迁移）。
- **正式定义**：见本变更 [contracts.md](contracts.md)（四个 `MODIFY` 章节均给出与当前项目契约对齐的完整替换文本）：
  - `api: MODIFY 助手指令中的场景引用`（定义共享 `CreativeSceneRenderCapability` 并扩展 `scene_context.render_capability`）
  - `api: MODIFY 完成场景客户端任务`（扩展 `render.render_capability` 与 `export.render_capability`，修正平铺 `result` 响应示例）
  - `api: MODIFY 助手场景工具的输入与写入结果`（补齐 `read_scene` 非 `brief` `volume` 读回与 `edit_scene` 冲突回显、补充 `render_view`/`export_shots` 透传 `render_capability`、同步 `edit_scene` 说明边界）
  - `data: MODIFY 场景客户端任务`（扩展 `result` JSONB 可选 `render_capability`）

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `deploy/creative-skills/scene-fundamentals.v1/manifest.json` | 新增 | 通用基础 3D Skill v2 清单（`display_name`、`required_tools` 仅绑 `read_scene@1`/`edit_scene@1`/`read_skill_resource@2`、`output_guidance`） |
| `deploy/creative-skills/scene-fundamentals.v1/SKILL.md` | 新增 | 合规 YAML frontmatter（`name`、`description ≤192B`）+ 总路由、多 Skill 正交共存原则、工作流（区分是否开放 `render_view`）与降级总则 |
| `deploy/creative-skills/scene-fundamentals.v1/references/render-and-output.md` | 新增 | 渲染引擎（工作台 vs 实时 GI）、`ready_full`/`ready_proxy` 与降级应对、1K–8K 分辨率与格式/透明选档 |
| `deploy/creative-skills/scene-fundamentals.v1/references/environment-and-volumes.md` | 新增 | 三类天空选型、物理天空时段与 `sun`/`moon` 报告、4 档大气/空气透视、体积雾/烟/光束 |
| `deploy/creative-skills/scene-fundamentals.v1/references/lighting-and-exposure.md` | 新增 | 棚拍/室内/室外布光、四类光源与软硬影/8 阴影上限、环境测光 vs EV100 表、AgX 太阳基准 `3.2` |
| `deploy/creative-skills/scene-fundamentals.v1/references/camera-materials-workflow.md` | 新增 | 素模→精修→终渲工作流、镜头景深对焦、材质贴图/面分配、导出图衔接 AI 重绘 |
| `api/openapi.yaml` | 修改 | 新增 `CreativeSceneRenderCapability` schema，向后兼容扩展 `scene_context` 与 `CreativeSceneJobCompletePayload.render`/`export` |
| `backend/internal/platform/httpapi/api.gen.go` | 修改 | `make generate` 重新生成 |
| `frontend/src/api/schema.d.ts` | 修改 | `make generate` 重新生成 |
| `backend/internal/creativescene/render_capability.go` | 新增 | `RenderCapability`、`WorldTraceState`、`DecodeRenderCapabilityStrict`（精确键名+非 null+白名单校验）与 `EditorSummary()` |
| `backend/internal/creativescene/render_capability_test.go` | 新增 | 覆盖合法枚举、非法值、大小写变体、未知键、错类型、显式 `null`、`preparing` 边界与摘要单测 |
| `backend/internal/creativescene/agent.go` | 修改 | `ObjectView` 新增 `Volume *Volume`，`objectView()` 填充 `o.Volume` |
| `backend/internal/creativescene/agent_tools_test.go` | 修改 | 补充 `read_scene` 基础/指定 ID/按帧读回 `volume`、小字节预算裁剪、`brief`/非体积边界及 `edit_scene` 冲突回显 `conflicts[].current` 含 `volume` 测试 |
| `backend/internal/creativescene/jobs.go` | 修改 | `RenderResult` 新增可选 `RenderCapability` |
| `backend/internal/creativescene/exports.go` | 修改 | `ExportResult` 新增可选 `RenderCapability` |
| `backend/internal/creativescene/jobs_complete.go` | 修改 | `RenderOutput`/`ExportOutput` 新增可选 `RenderCapability`、父键精确检查 + `DecodeRenderCapabilityStrict(allowPreparing=false)` 及结果透传 |
| `backend/internal/creativescene/jobs_complete_test.go` | 修改 | 补充 `render`/`export` `render_capability` 透传、平铺 JSON 序列化、旧前端省略兼容、非法值/大小写变体/null/`preparing` 拒绝及幂等（同载权重放/异载荷 409）测试 |
| `backend/internal/creativeagent/instructions/base.md` | 修改 | 「搭建场景」加入基础 3D Skill 精简按需触发指引 |
| `backend/internal/creativeagent/scene_tools.go` | 修改 | 瘦身 `edit_scene`/`render_view`/`export_shots` 经验长段并修正滞后描述（不嵌入内置 `load_skill` 指引）；`renderSucceeded`/`exportSucceeded` 透传 `render_capability` |
| `backend/internal/creativeagent/scene_tools_test.go` | 修改 | 保留硬契约/枚举/范围/分辨率归属断言；将迁出的打光/大气/EV100/体积经验断言迁移去验证解析后的 `scene-fundamentals.v1` 包内容 |
| `backend/internal/creativeagent/builtin_skills_test.go` | 修改 | 增加 `scene-fundamentals.v1` v2 frontmatter 解析、无条件工具可见性及包内全文件禁含「摄影师」守卫 |
| `backend/internal/creativeagent/compaction.go` | 修改 | `skillIndexEntry` 新增可选 `Slug string \`json:"slug,omitempty"\`` |
| `backend/internal/creativeagent/inputs.go` | 修改 | `SceneContext` 新增可选 `RenderCapability`；`sceneInputsInTx` 冻结视口渲染环境摘要与快照 |
| `backend/internal/creativeagent/runs.go` | 修改 | `CreateRun.Validate` 补充 `scene_context.render_capability` 父键精确检查 + `DecodeRenderCapabilityStrict(allowPreparing=true)` |
| `backend/internal/creativeagent/execute.go` | 修改 | `assemble()` 返回是否含 `scene_context` 标记 |
| `backend/internal/creativeagent/execution.go` | 修改 | `newRunExecution()` 结合 `initializeSkillPage` + `carrySkills` 返回的 `carriedSkillIDs` 拼装 3D 编辑器轻量提醒 |
| `backend/internal/creativeagent/skill_runtime.go` | 修改 | `initializeSkills` 写入 `CatalogEntry.Slug`；拆分 `initializeSkillPage`；`carrySkills` 返回已延续 `SkillID` 集合；新增 `sceneFundamentalsHint`（`origin=platform` + `slug` + `NextCursor` 退路） |
| `backend/internal/creativeagent/scene_context_test.go` | 修改 | 补充 `scene_context.render_capability` 校验/null/大小写变体/摘要冻结、3D 编辑器提醒（首次/2D 画布/账号同名不误触/超 20 项 `search_skills` 退路/已选定或跨版本 v1→v2 延续不重复）、纯文本+无素材库可见性及脚本化多 Skill 共存运行测试 |
| `backend/internal/creativeagent/scene_export_tools_test.go` | 修改 | 补充 `render_view` 与 `export_shots` 经前台等待与后台 `sceneTaskSource.settle()` 两条路径透传 `render_capability` 的断言 |
| `backend/internal/creativeagent/instructions_test.go` | 修改 | 补充瘦身后常驻字节净减（≥ 2.5 KB）与两处过期描述清除断言 |
| `backend/internal/creativeagent/skill_evaluation_test.go` | 修改 | 补充基础 3D Skill 选型、降级应对、多 Skill 叠加与跨轮续用评测用例 |
| `frontend/src/creative-scene/render/capability.ts` | 新增 | 前端统一映射函数（`viewportRenderCapability`、`offscreenRenderCapability`、`mergeWorldTrace`） |
| `frontend/src/creative-scene/state/sceneStore.ts` | 修改 | `Backend` 新增可选 `maxTextureSize` |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | 写入 `maxTextureSize`；`g.lost` 时清空 `backend`/`trace`；`LookView` `shown()` 纳入 `mapsOver` |
| `frontend/src/creative-scene/context.ts` | 修改 | `SceneContext` 新增可选 `renderCapability` 及 `same()` 深比较 |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | `setSceneContext` 基于 `shown?.render` 与 `effectiveEngine` 同步写入 `renderCapability` |
| `frontend/src/creative-canvas/editor/agentState.ts` | 修改 | `messageSteps` 在 `scene.renderCapability` 存在时附带 `scene_context.render_capability` |
| `frontend/src/creative-scene/host/render.ts` | 修改 | `Shooter` 暴露实际执行端 `capability(look)`；保留 `mapsOver > 0` 报错；`renderView` 在 `confirm()` 后返回 `Shot.renderCapability` |
| `frontend/src/creative-scene/host/exportShots.ts` | 修改 | `renderShots` 每镜 `shoot` 后/`setScene` 前采集 `lit + realtime_gi` 的 `world_trace`，`confirm()` 后合并返回 `RenderedShots.renderCapability` |
| `frontend/src/creative-scene/host/executor.ts` | 修改 | `Shot` 类型扩 `renderCapability`；`renderView`/`exportShots` 上报 `CompletePayload` 时附带 `render_capability` |
| `frontend/scripts/creative-scene-render-capability.test.ts` | 新增 | 覆盖视口映射（含 `mapsOver` 变化、白模/正交过滤、`g.lost` 清空）、离屏映射、多镜最严重降级合并、`sceneContext.same` 与 `messageSteps`/`freezeComposerSubmission` 序列化单测 |

## 验证与交付

### 定向验证
1. **契约与生成物检查**：`make generate` 后跑 `make generate-check`，确认 `api.gen.go` 与 `schema.d.ts` 无漂移。
2. **后端定向测试**（按 `AGENTS.md` 影响面门禁，重型/容器包串行跑）：
   - `make check-go PKG=./internal/creativescene/...`（覆盖 `render_capability_test`、`agent_tools_test` `volume` 读回/裁剪/冲突回显、`jobs_complete_test` 严格校验/平铺 JSON/幂等及现有场景测试）；
   - `make check-go PKG=./internal/creativeagent/...`（覆盖 `builtin_skills_test`、`scene_tools_test`、`instructions_test` 字节净减与过期描述清除、`asset_lookup_test`、`compaction_regression_test`、`scene_context_test` 脚本化运行与触发矩阵、`scene_export_tools_test` 前后台双路径、`skill_runtime_test` 与 `skill_evaluation_test`）；
   - `make check-go PKG=./internal/creativeskill/...`（回归内置 Skill 包解析与同步）。
3. **前端定向测试与构建**：
   - 运行 `frontend/scripts/creative-scene-render-capability.test.ts` 及受影响的场景/助手前端单测，执行前端类型检查与构建（`npm --prefix frontend run build` / lint）。
4. **常驻字节净减实测记录**：在 `instructions_test.go` 与验证记录中对照改动前后非 3D 对话的 `base.md + tools` 总字节数，验证净减 ≥ 2.5 KB。

### 发布、排空与回滚边界
- **在途运行排空**：本变更修改 `scene_tools.go` 工具描述，会改变 `checkpoint.go` 的 `registryDigest`；上线部署前须排空在途停靠运行（含等待客户端渲染、等待用户输入及后台唤醒前停靠的运行），或接受升级瞬间停靠中的运行按既有 `errCheckpointVersion` 失败由创作者重试。
- **发布顺序**：后端须先于前端上线（新后端完全兼容不传 `render_capability` 的旧前端；旧后端因 `DisallowUnknownFields` 会拒绝新前端发来的 `render_capability`）。
- **回滚约束**：前端可随时先于后端回滚；若需回滚后端，须先回滚前端并待已打开的新前端页面及在途场景任务退出后再回滚后端，防止新前端向旧后端提交带 `render_capability` 的成功回执收到 400 后被 `executor.ts:297` 转为永久 `failed/host_error`。
- **内置 Skill 撤回**：`SyncPlatform` 会把 `scene-fundamentals` 写入并激活到数据库；若整项撤回需停用该 Skill，须按平台 Skill 回收 CLI（`docs/dev/creative-skill-import.md`）停用版本，不能仅靠删文件回滚镜像。
- **合并门禁与串行协调**：回主检出合入 `develop` 前执行 `make check-merge`；若 `scene-agent-posing` 先于本变更合入，重新基于最新 `develop` 合并 `api/openapi.yaml`、`agent.go`、`scene_tools.go`、`base.md` 并重跑 `make generate`。

## 未决事项

- **与 `scene-agent-posing` 的合并顺序**（无设计阻塞）：两者共享 `api/openapi.yaml`、`creativescene/agent.go`、`creativeagent/scene_tools.go` 与 `instructions/base.md`；合入 `develop` 时按先后顺序正常 rebase 并重跑 `make generate` 即可。
- **远期外部 MCP 自动发现**（不阻碍本期）：待 `creative-mcp-server` C3（`mcp-skills`）落地后再决定是否在 `external.md` 追加一句 `scene-fundamentals` 指向。
