# 探索共识：通用基础 3D 场景 Skill（`scene-agent-base-skill`）

> 状态：**已收敛**（待 Owner 确认推进路径后进入下一阶段；本探索共识不构成实施批准）

## 原始诉求与目标

- **起因**：排查发现画布 Agent 助手虽掌握 3D 场景各工具参数，但缺乏系统化的「需求 → 设置选型」决策能力（尤其是工作台 vs 实时 GI 的画质/速度定位与切换时机、输出分辨率选档、天空类型选型），工具描述里既存在滞后信息（世界空间层、AgX 太阳基准），又在每次非 3D 对话中携带大量常驻经验文案；同时存在 `read_scene` 漏透出 `volume`、助手不可见客户端 WebGPU/降级状态两处盲区。
- **目标**：建设一套渐进式加载的**通用基础 3D 场景 Skill**，同步激进瘦身常驻工具描述、补齐场景 `volume` 读回与双通道前端渲染能力/降级状态透传，使助手在不同创作需求与设备条件下能主动做出合理的 3D 场景配置与降级判断，并与现有/在研专项 Skill 正交叠加、不冲突。

## 范围与非目标

### 本期范围
1. **通用基础 3D 场景 Skill**（`deploy/creative-skills/<slug>.v1/`，`manifest_schema_version: 2`）：
   - `SKILL.md`：总路由、工作流决策骨架、与专项 Skill 叠加共存原则（专项优先、本 Skill 作底座）、设备降级应对总则；
   - `references/` 4 大场景级共性专题（按需通过 `read_skill_resource` 加载）：
     1. **渲染引擎与出图策略**：工作台（最基础画质/最快速度，适合快速迭代、纯白模/线稿、一般 AI 重绘参考）vs 实时 GI（平衡画质与速度，含世界空间/屏幕空间间接光渗色、反射与接触阴影，适合成片光影定稿）的切换节奏、降级表现、1K–8K 分辨率与 PNG/JPEG/透明选档；
     2. **世界环境与天空**：`color` / `procedural` / `physical` 三类天空选型、物理天空时段（黄金/蓝调/月相/星空）与大气预设/空气透视、体积雾/烟/光束；
     3. **布光与曝光联动**：棚拍/室内/室外布光策略、四类光源与软硬影/8 张阴影预算排障、物理天空环境测光 vs 手动 EV100、非物理天空 `exposure_ev`；
     4. **镜头、材质与工作流**：素模→精修→终渲工作流、焦段/景深/对焦、材质贴图/面分配要点、导出图衔接 AI 重绘。
2. **常驻说明激进瘦身与纠偏**：
   - 将 `scene_tools.go` 中大段打光数值经验、EV100 表、大气预设表、体积密度示例、渲染器/分辨率经验说明迁入基础 3D Skill；
   - `scene_tools.go` 保留全部硬参数契约（字段名、枚举、取值范围、互斥/默认规则、`MaterialCatalog`、`BuiltinCatalog`、坐标与冲突/关键帧机制），修正 2 处滞后描述（世界空间 GI/反射、AgX 太阳基准 `3.2`），并加入精简的 Skill 触发指向；
   - `instructions/base.md`「搭建场景」保持极精简，加入基础 3D Skill 的按需加载触发指引（不破坏 `instructions_test` 与 `compaction_regression_test` 约束）。
3. **触发保障与评测**：
   - 3D 编辑器上下文（`EditorContext`）在会话尚未激活基础 3D Skill 时附加 1 句极短提示（仅在带 `scene_context` 时出现，仍由模型按需 `load_skill`，不污染普通 2D 画布对话）；
   - 在 `skill_evaluation_test.go` 补充评测用例，覆盖按需求选型触发、设备降级应对、与专项 Skill 叠加不冲突、跨轮续用不重复加载。
4. **代码侧盲区补齐**：
   - `read_scene` 的 `ObjectView` 与 `objectView` 补齐 `volume` 参数输出；
   - **双通道透传前端 WebGPU 与实时 GI 降级状态**：
     - 事前通道：3D 编辑器发起对话时，`scene_context` 可选携带视口当前渲染后端与世界空间层状态，注入编辑器上下文；
     - 事后通道：`render_view` 与 `export_shots` 完成回执可选携带本次实际出图端的渲染后端、`max_texture_size` 与（`lit + realtime_gi` 时的）世界空间层状态/降级原因，透传进助手工具返回结果。
     - 同步更新 `api/openapi.yaml` 及前后端生成物（`make generate`），全部新增字段向后兼容（可选），无需数据库迁移。

### 非目标
- 不覆盖人形角色精细摆姿（归 `scene-posing.v1`）、复杂代码建模与 `lib@2`（归 `scene-agent-modeling` 专项 Skill）、上层拍摄策划与角色卡流程（归各自专项 Skill）。
- 不改造底层 Skill 运行时框架（现有 20 个/轮叠加激活与 `carrySkills` 已满足）。
- 不在本期新增未上线的渲染引擎（如 `path_tracing`）或修改渲染算法本身。

## 已定取舍与理由

| 决策项 | Owner 决定 | 理由 |
|---|---|---|
| 与常驻说明的分工 | **激进瘦身**：大段经验参考迁入 Skill，`scene_tools.go` 只留硬契约与纠偏 | 从根本上削减所有非 3D 对话的常驻上下文膨胀；保留硬契约可保障未加载 Skill 或外部 MCP C2 调用不报语法错 |
| Skill 主题边界 | **4 大场景共性专题**，与摆姿/建模/策划专项 Skill 正交 | 职责清晰不冲突，用户选定专项 Skill 时可动态叠加本 Skill 作底座 |
| 代码盲区处理 | **全套纳入**：补 `read_scene` `volume` + 透传 WebGPU/降级状态 | 让助手既能读全场景参数，也能感知真实设备限制避免盲目建议高耗设置 |
| 渲染状态透传通道 | **双通道**（`scene_context` 事前 + `render_view`/`export_shots` 回执事后） | 兼顾 3D 编辑器内首次提问的事前判断与 2D 画布后台渲染的真实出图核实 |
| 瘦身后触发保障 | **提示词触发 + 3D 编辑器上下文轻量提醒 + 评测用例** | 把瘦身后首次忘调 `load_skill` 的概率降到最低，同时保持严格按需加载、不污染 2D 画布 |

## 成功标准（可验收）

1. **Skill 打包与可见性**：内置包通过 `SyncPlatform` 与 `TestBuiltInSkillPackagesOnlyNameRegisteredTools`；`required_tools` 不绑定条件开放工具（`render_view@1` / `read_library@2`），多模态与纯文本模型、开关资产库状态下均可见可加载；模型可见文案无「摄影师」字样。
2. **上下文瘦身可量化**：非 3D 对话每次请求的工具定义 + `base.md` 总字节数较改动前明显下降；`asset_lookup_test`、`instructions_test`、`compaction_regression_test` 全部通过；两处滞后描述已修正。
3. **盲区补齐与契约兼容**：
   - `read_scene` 对 `kind: "volume"` 物件返回完整 `volume` 参数（含帧求值路径）；
   - 双通道透传在 3D 编辑器和 2D 画布均通过单测/集成验证，旧前端省略新可选字段时完全兼容；`make generate-check` 无漂移。
4. **触发与共存验证**：3D 编辑器上下文仅在未激活基础 3D Skill 时附 1 行短提醒（已激活或跨轮续用不重复出现）；`skill_evaluation_test` 覆盖典型需求选型（工作台 vs 实时 GI、分辨率、天空、曝光）、降级提示和与专项 Skill 叠加不冲突。

## 事实依据（核心引用）

- Skill 运行时与上限：`backend/internal/creativeagent/service.go:82-86,145`、`skill_runtime.go:20,129-148,217-218,336-352,430-454`、`backend/internal/creativeskill/skill.go:80-86`、`sync.go:53-104`、`builtin_skills_test.go:15-42`。
- 现有场景说明与守卫：`backend/internal/creativeagent/instructions/base.md:25-28`、`scene_tools.go:61-236,697-716`、`asset_lookup_test.go:822-826`、`instructions_test.go:34-147`、`compaction_regression_test.go:63-161`、`tool_registry.go:42,82-94`。
- 场景读回与前端渲染状态：`backend/internal/creativescene/agent.go:406-474,533-571`、`jobs.go:148-152`、`api/openapi.yaml:9970-9986,17528-17585`、`frontend/src/creative-scene/render/engines.ts:89-130`、`litLook.ts:18-19`、`realtimeGI.ts:155-160`、`render/trace/base.ts:44-50`、`panels/RenderPanel.tsx:18-33,82`、`state/sceneStore.ts:105`、`host/render.ts:152-215`。
- 专项 Skill 分工参考：`.lti/features/2026-10-27-scene-pose-system/features/2026-12-03-scene-agent-posing/design.md:117-125`、`.lti/features/2026-11-16-scene-agent-modeling/design.md:75`、`.lti/features/2026-10-21-creative-mcp-server/features/2026-10-23-mcp-write-generate/design.md:86,124`。

## 工作假设与剩余保留项

- **工作假设**：
  - 基础 3D Skill 的 `output_guidance` 保持中立轻量，不强制对话排版结构，避免与上层策划或角色卡 Skill 的输出契约冲突。
  - 新增 OpenAPI 透传字段均为可选，无需新增数据库表或列迁移（`RenderResult`/`ExportResult` 与运行输入快照均为 JSON 载荷）。
- **远期保留项（不阻碍本期进入设计）**：
  - **跨 Feature 串行协调**：已批准待实施的 `scene-agent-posing` 同样修改 `api/openapi.yaml`、`creativescene/agent.go`、`creativeagent/scene_tools.go` 与 `instructions/base.md`，实施合并时需与它串行合入并重新生成 OpenAPI（技术协调，无需 Owner 额外拍板）。
  - **外部 MCP 触发衔接**：待 `creative-mcp-server` C3（`mcp-skills`）落地后，如需外部助手也自动发现本基础 3D Skill，可在 `external.md` 追加一句指引（留待 C3 阶段决定）。
  - **未来新能力同步**：后续 `path_tracing`、`scene-render-quality`、`scene-procedural-world` 等能力落地后，直接增量更新本 Skill 的对应 `references/*.md` 即可，框架无需改动。

## 路径建议

- **建议路径**：**单 change（`lti new scene-agent-base-skill --kind feature`）**
- **预估 change 数**：1 个
- **理由**：虽然跨越内置 Skill 包、`creativeagent`、`creativescene`、`api/openapi.yaml` 和前端少量上报代码，但全部围绕同一闭环目标（让助手懂 3D 选型并看得见真实参数与设备状态），所有新增契约均向后兼容、无数据库迁移，也不存在必须先冻结给其他子 change 消费的跨批次共享接口，可以拆成清晰 tasks 一次合并上线并整体评测验收；且作为通用横切能力不归属某个单一专项 Epic（如中途范围膨胀也可随时用 `lti epic promote` 原地升级）。
