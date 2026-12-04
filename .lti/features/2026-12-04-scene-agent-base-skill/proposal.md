---
risk:
  factors:
    - trust-boundary
    - broad-impact
behavior: changed
reads:
  - creative/scene
  - creative/agent-run
decisionsPending: false
---

## Why

画布助手虽已掌握 3D 场景工具参数，但缺乏系统化的「需求 → 渲染/环境/布光/出图选型」决策体系，常驻工具说明体积膨胀且存在两处滞后描述，同时存在 `read_scene` 漏返回体积参数与助手看不到前端 WebGPU/实时 GI 降级状态两处盲区。本变更通过渐进式加载的通用基础 3D 场景 Skill、工具说明瘦身与纠偏、以及场景读回与渲染状态双通道透传，补齐助手的 3D 场景决策闭环且避免常驻上下文膨胀。

## What Changes

- 新增平台内置通用基础 3D 场景 Skill（`deploy/creative-skills/scene-fundamentals.v1/`，`manifest_schema_version: 2`）：`SKILL.md`（带标准 YAML frontmatter）承担场景级决策总路由、与摆姿/建模/拍摄策划等专项 Skill 叠加时的正交分工原则及设备降级总则；`references/` 提供 4 份按需读取专题（渲染引擎与出图策略、世界环境与天空体积、布光与曝光联动、镜头材质与工作流）。
- 激进瘦身 `scene_tools.go` 工具说明并修正滞后信息：将大段打光数值参考、EV100 对照表、大气预设、体积密度示例及渲染器取舍说明迁入基础 3D Skill，工具说明仅保留硬参数契约与目录、修正实时 GI 世界空间层与 AgX 太阳基准（`3.2`）两处过期描述（工具说明本身不引入 `load_skill` 指引，保持未来外部 MCP 复用洁净）；`instructions/base.md`「搭建场景」补充极简触发句。
- 增强瘦身后的触发保障与验证：当对话在 3D 编辑器内发起（带 `scene_context`）且会话尚未按 `SkillID` 激活或延续平台 `scene-fundamentals` 时，在运行目录前缀附一句极短按需加载提醒（首屏命中时给精确 `skill_version_id`，被挤出首屏时提示用 `search_skills` 查找，不注入全文、不出现在 2D 画布）；补充脚本化确定性运行测试、包内容守卫及 `skill_evaluation_test.go` 评测用例。
- 补齐 `read_scene` 的 `volume` 参数读回：在 `creativescene` 的 `ObjectView` 及其构造路径中透出 `kind: "volume"` 物件的介质参数（遵守既有字节裁剪顺序，同时自然涵盖 `edit_scene` 冲突回显的 `conflicts[].current`）。
- 双通道透传前端渲染能力与实时 GI 降级状态（全部为向后兼容的新增可选字段）：3D 编辑器发起运行时经 `scene_context` 事前上报当前视口渲染后端（WebGPU / 兼容模式）、最大纹理尺寸及有效世界空间层状态；渲染端完成 `render_view` / `export_shots` 时在回执中附带本次实际出图端的后端、最大纹理尺寸与世界空间层降级状态（保留既有贴图超限离屏失败策略），并经前后台收尾链路透传给助手工具结果。

## Scope & Non-Goals

- **本期覆盖**：通用基础 3D 场景 Skill（4 大场景级共性专题）、`scene_tools.go`/`base.md` 瘦身与纠偏、3D 编辑器上下文轻量提醒、确定性测试与评测用例、`read_scene` `volume` 读回、前后端双通道渲染状态透传与 OpenAPI 生成物同步。
- **明确非目标**：
  - 不覆盖人形角色精细摆姿（归 `scene-posing.v1`）、复杂代码建模与 `lib@2`（归 `scene-agent-modeling` 专项 Skill）、上层拍摄策划与角色卡流程（归各自专项 Skill）；
  - 不改造底层 Skill 运行时多加载/续用框架（现有每轮 20 个叠加与 `carrySkills` 已满足），不在 `checkpoint.go` 中为旧版工具说明维护长文本副本；
  - 不引入新渲染引擎（如 `path_tracing`）或修改渲染算法本身（含离屏贴图超限报错策略），也不涉及数据库表结构迁移。

## Acceptance Criteria

### 1. 通用基础 3D Skill 打包、可见性与多 Skill 共存

- WHEN 服务启动同步 `deploy/creative-skills/` 目录 THEN 通用基础 3D 场景 Skill（含合规 YAML frontmatter 与 v2 `manifest.json`）自动发布并激活，满足纯文本资源与已注册工具守卫，且包内全部文件不含「摄影师」违禁称谓；`load_skill` 返回总路由与 4 份专题资源清单，`read_skill_resource` 可按需读取各专题参考。
- WHEN 创作者在对话中显式选定任一专项 Skill（如拍摄策划或角色卡）且任务同时涉及 3D 场景渲染/布光/出图配置 THEN 助手可在同一轮通过 `load_skill` 叠加加载基础 3D Skill，不触发权限变更，且不覆盖专项 Skill 的流程控制或输出契约；后续轮次在未压缩清除历史时按 `SkillID` 自动沿用、不重复调用 `load_skill`。
- WHEN 当前选用不支持图片输入的纯文本模型，或账号关闭了素材库检索同意 THEN 该基础 3D Skill 仍出现在可用 Skill 目录中并可被正常加载与读取资源（不因绑定条件开放工具而被隐藏），且在纯文本模型下不无条件要求调用不可用的 `render_view`。

### 2. 常驻工具说明瘦身与滞后信息纠偏

- WHEN 发起一轮不涉及 3D 场景的普通对话请求 THEN 系统指令与工具定义的总字节数较改动前净减少 ≥ 2.5 KB；`edit_scene` 工具说明保留全部硬参数契约、枚举、范围、内置目录与资产放置断言，不包含指向 `load_skill` 的内置指令，且不再包含过期的「仅屏幕空间」与「程序天空的太阳约 2.2」描述；迁出的打光/EV100/大气/体积经验值在基础 3D Skill 包解析测试中被完整断言。
- WHEN 运行指令与压缩回归检查 THEN 无职业称谓检查（含 `base.md`、Go 字符串及 `scene-fundamentals.v1` 全部包文本）、导出重绘字段守卫、资产放置工具说明断言及小窗口压缩/同意升级预算测试全部通过。

### 3. 触发保障与需求选型

- WHEN 创作者在 3D 场景编辑器内发起对话且当前会话尚未激活或延续平台 `scene-fundamentals` THEN 注入给助手的目录前缀包含 1 句简短按需加载提醒（首屏命中平台包时给出精确 `skill_version_id`，因超 20 项未在首屏且有下一页时提示 `search_skills`，且不会被账号同名自建 Skill 误匹配）；在普通 2D 画布发起对话，或会话已选定/延续该 `SkillID`（含跨版本升级 v1→v2）时，不出现该提醒。
- WHEN 运行脚本化确定性运行测试与技能评测用例（覆盖工作台 vs 实时 GI、分辨率选档、天空/布光/曝光、设备降级提醒、多 Skill 叠加与跨轮续用） THEN 确定性行为断言全部通过，且评测用例可稳定产出评审轨迹。

### 4. `read_scene` 体积物件读回

- WHEN 场景包含 `kind: "volume"` 物件并调用 `read_scene`（基础读取、按 `object_ids` 读取或带 `frame` 求值读取） THEN 实际返回的非 `brief` 体积物件详情包含完整的 `volume` 参数（`shape`、`scatter_color`、`scatter_density`、`anisotropy`、`absorption_color`、`absorption_density`、`edge_falloff`、`cast_shadow`）；`edit_scene` 发生冲突回显体积物件时，`conflicts[].current` 同样包含完整 `volume`。
- WHEN 场景物件数或字节预算触发 `brief` 裁剪或读取非体积物件 THEN `brief` 列表仍仅返回精简摘要，按 `object_ids` 拉取未裁掉详情时返回完整 `volume`；非体积物件不包含 `volume` 字段。

### 5. 双通道前端渲染能力与降级状态透传

- WHEN 创作者在 3D 场景编辑器内发起对话且请求在 `scene_context` 附带当前视口渲染能力（如 `backend: "compatibility"` 或 `world_trace.state: "too_large"` / `"ready_proxy"`） THEN 服务端校验后将其固定中文摘要注入编辑器上下文，助手在首次 `render_view` 之前即可获知当前视口状态并据此给出配置或降级建议（同时区分当前视口与实际执行页设备）。
- WHEN 渲染端执行完成 `render_view` 或 `export_shots` 并在完成接口载荷中附带本次实际出图端的渲染能力快照（`backend`、`max_texture_size` 及实际绘制了 `lit + realtime_gi` 时的 `world_trace` 降级状态；保留既有 `mapsOver > 0` 离屏报错策略） THEN 服务端持久化该状态并经前台等待与后台收尾器透传到助手对应的工具返回结果中（即使对话发起自 2D 画布页无 `scene_context`）。
- WHEN 旧版本前端省略新增可选字段调用创建运行或完成场景任务接口 THEN 接口按既有行为成功处理，无破坏性影响；WHEN 客户端传入未知字段、大小写变体键、非法枚举值、越界纹理尺寸（≤ 0 或 > 65536）、完成态误传 `preparing` 或显式 `null` THEN 服务端在任何领域副作用前返回 `400 validation_failed` 拒绝请求，且不将任意自由文本注入模型上下文。

## Impact

- **代码**：
  - `deploy/creative-skills/scene-fundamentals.v1/`（新增平台内置 Skill：`manifest.json`、`SKILL.md`、`references/*.md`）
  - `backend/internal/creativeagent/`（`instructions/base.md`、`scene_tools.go`、`inputs.go`、`runs.go`、`compaction.go`、`execute.go`、`execution.go`、`skill_runtime.go`、`scene_tools_test.go`、`builtin_skills_test.go`、`instructions_test.go`、`scene_context_test.go`、`scene_export_tools_test.go`、`skill_evaluation_test.go`）
  - `backend/internal/creativescene/`（`render_capability.go`、`agent.go`、`jobs.go`、`exports.go`、`jobs_complete.go` 及对应单测）
  - `backend/internal/platform/httpapi/`（`api.gen.go`）
  - `frontend/src/api/schema.d.ts`、`frontend/src/creative-scene/`（`render/capability.ts`、`state/sceneStore.ts`、`Viewport.tsx`、`context.ts`、`SceneEditor.tsx`、`host/render.ts`、`host/exportShots.ts`、`host/executor.ts`）、`frontend/src/creative-canvas/editor/agentState.ts`、`frontend/scripts/creative-scene-render-capability.test.ts`
- **契约**：
  - `api/openapi.yaml`（向后兼容扩展 `CreativeAgentRunPayload.scene_context` 与 `CreativeSceneJobCompletePayload.render` / `export` 可选渲染能力字段）
  - `.lti/contracts/api.md`（完整修订「助手指令中的场景引用」「完成场景客户端任务」「助手场景工具的输入与写入结果」）
  - `.lti/contracts/data.md`（完整修订「场景客户端任务」）
  - `.lti/specs/creative/scene/spec.md`（新增基础 3D Skill 与渲染能力感知规格，修订体积物件规格）
- **外部**：无新增外部服务或供应商依赖；在研 `creative-mcp-server`（C2/C3）复用 `scene_tools.go` 硬契约且不含内置 `load_skill` 引导，保持洁净兼容。

## Risk Notes

- **`trust-boundary`**：扩展了两个客户端入口载荷（`CreativeAgentRunPayload.scene_context` 与 `CreativeSceneJobCompletePayload`）并将部分状态投射进模型可见上下文（`EditorContext` 与工具结果）。所有新增字段由服务端统一做精确键名白名单、显式 `null` 拒绝与范围校验，并映射为服务端固定中文摘要或白名单结构，严禁拼接任意客户端自由字符串。
- **`broad-impact`**：瘦身 `scene_tools.go` 与更新 `base.md` 会影响所有画布助手对话，且会改变 `checkpoint.go` 中的 `registryDigest`；部署时须遵循「先排空在途停靠运行（或接受升级瞬间停靠运行按既有 `errCheckpointVersion` 失败重试）、先上线后端再上线前端；回滚时先回滚前端并待新页任务退出再回滚后端（防止旧后端 `DisallowUnknownFields` 400 触发 `host_error`），撤回已同步内置 Skill 须走平台 Skill 回收 CLI」。
- **并行合入协调（无新增契约风险）**：已批准待实施的 `scene-agent-posing` 同样触及 `api/openapi.yaml`、`creativescene/agent.go`、`creativeagent/scene_tools.go` 与 `instructions/base.md`，合并至 `develop` 时需与该变更串行合入并重新生成 OpenAPI 产物。
