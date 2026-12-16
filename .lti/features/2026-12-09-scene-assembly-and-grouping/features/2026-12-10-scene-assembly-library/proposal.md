---
risk:
  factors:
    - data-migration
    - trust-boundary
    - concurrency
    - broad-impact
behavior: changed
reads:
  - creative/library
  - creative/scene
  - creative/canvas
  - creative/agent-run
  - creative/external-agents
decisionsPending: false
---
# 本次交付

## Why

M2（`scene-assembly-library`）是已批准 Epic `scene-assembly-and-grouping`（基线 v2）的第二批也是最后一批串行子项。在 M1 已合回 `develop` 并理顺任意父子层级与多模型原地合并的基础上，本批引入 1 个数据库迁移，完整交付**组合资产（`assembly`）**从 3D 场景收藏入库、多引用 GC 保护与 I7 分叉隔离、资产库/场景底部面板浏览与懒加载 3D 预览、拖放吸附自动解包放置，到内置助手检索/读取/一键放置与外部 MCP 只读检索/读取的全链路闭环。

## What Changes

按 Epic `roadmap.md` 与已绑定的交付映射，本子项交付以下内容（共享领域、架构、数据与 API 契约正文见父 Epic `design.md` 与 `contracts.md`，本子项不复制）：

1. **数据库迁移与多引用 GC / I7 分叉基座（`store` + `creativecontent` + `creativemedia` + `creativescene`）**：
   - 新增迁移 `0090_creative_assembly_assets.{up,down}.sql`：`creative_contents_kind_check` 与 `creative_assets_kind_check` 追加 `'assembly'`，`creative_content_revision_refs_role_check` 追加 `'assembly_model'`；`down` 迁移带 `ACCESS EXCLUSIVE` 锁与存量数据拒绝回滚守卫，并接入 `backend/internal/platform/store/` 的回滚链锚点（`creative_scene_tool_task_trigger_migration_test.go`）与全部 11 处显式回滚标签清单。
   - `creativecontent` 新增受限内容类型 `AssemblyKind = "assembly"`（列入 `restrictedKinds` 与 `hasObjects`，不列入 `mediaPublishable`）、`Payload.Assembly`（上限 512 KiB）、`WriteAssemblyAndRetain`（复用 256×256 PNG 校验）、`HoldAssemblyRefs`（写 `assembly_model` 与 `texture` 角色）、`Preview` 列表裁剪（剥离 `assembly.objects` 并保留轻量摘要）、`AssemblyFactsOf` 摘要解码及无代码 `ReadModelSummaries`（供 `creativelibrary` 详情组装，不引入跨包循环依赖）。
   - `creativemedia` 将 `'assembly'` 加入 `unheldMediaRevision`、`gc.go:216` 墓碑化修订时删除 `holder_revision_id = $2` 的全部引用行（去掉 `AND role='character'` 硬编码）、`AgentImage` 增加 `assembly` 分支读取 `thumbnail`。
   - `creativescene/ops_model.go:writeModel` 在 `base != ""` 时先对 `creative_contents(id = base)` 加 `FOR UPDATE` 行锁，持锁后再执行扩展版 `isLibraryOwned`（含活跃 `role = 'assembly_model'` 持有判断），彻底消除 `READ COMMITTED` 下并发分叉 TOCTOU 竞态。
2. **组合存入、查重、详情读取与画布隔离（`creativescene` + `creativelibrary` + `creativecanvas` + OpenAPI / `httpapi`）**：
   - OpenAPI 新增 `POST /api/v1/creative/assets/from-scene-assembly`、`CreativeAssetFromSceneAssemblyPayload` / `Request`、`CreativeAssemblyPayload`、`CreativeAssemblyPreviewPayload`、`CreativeAssemblyBrief`，并在 `CreativeLibraryAsset`（含 `assembly_models`）、`CreativeContentRevision`、`CreativeAssetFacets.kinds`、`GET /creative/assets` 的 `kind` 枚举追加 `assembly`；运行 `make generate` 提交 Go/TS 生成物。
   - `creativescene` 实现 `SaveAssemblyToLibrary`（锁序：库根 → 只读场景 → 先检 `expected_units["objects"]` 防 409 误报 400 → 展开 `topmost` 子树 1..500 与全单元版本核对 → 排序校验模型 ≤ 300 / 内置清单 / 贴图 ≤ 64 → 单选 `group` 条件拆壳、外部 `focus_object_id` 清理、去 `animation`、规范化 DFS 序/数值量化/计算 `content_hash` → 经 `FindAssemblyAssetsInTx` + `firstUsable` 查重复用或消费 256×256 PNG 缩略图新建）。
   - `creativelibrary` 将 `assembly` 加入 `assetKinds`、实现按持有方出发的 `FindAssemblyAssetsInTx(contentHash)`、`discovery.go` 输出 `assembly` 要点且抑制缩略图宽高泄露、`GetAsset` 仅在单资产详情补齐 `assembly_models`（单项撤权标 `usable: false` 不整接口报错）。
   - `creativecanvas` 在 `graph_commands.go:kindMismatch`、`setInputs` 与 `prompt.go:savePromptInTx` 全部拦截 `assembly` 并返回明确提示。
3. **内置助手与外部只读 MCP 全链路（`creativeagent` + `creativescene`）**：
   - 内置助手与外部只读 MCP（`external_read.go`）支持 `search_assets(kind="assembly")` 与 `read_asset(assembly)`（按预算裁剪尾部物件并附 256×256 缩略图，无看图/无同意/降级时保留组合正文仅标 `thumbnail_omitted`，同步修复 `context.go:withoutThumbnail`）。
   - `creativescene/agent.go` 在 `EditInput` 新增 `ReadableAssembly` 回调、将 `place_assembly` 列入 `opsOnTheObjectList` 并插在 `fillBuiltinMaterials`/`resolveSlots` 之后展开为标准 `add_objects`（返回 `root_object_id` 与截断计数的 `added_object_ids`）；内置 `edit_scene` 工具与 schema 接入 `place_assembly`（严控 `instructions_test.go` 35,940 字节预算、禁用「摄影师」并保 `compaction_regression_test.go` 全绿）。外部 MCP 本期不越界引入写入工具。
4. **前端组合收藏、资产库分类、懒加载 3D 预览与解包放置（`creative-scene` + `creative-canvas`）**：
   - 新增 `creative-scene/assembly/` 纯模块（子树收集与校验、纯非几何默认原点 `[cx, 0, cz]` 与文档空间包围盒、解包 ID/`focus_local_id` 重映射）与共享 layer-0 离屏渲染管线（支持基础体/模型/面分配/素体静态姿态及灯光/相机/体积/空组视觉指示器），扩展 `saveModel.ts`（零 `three` 依赖）、`SaveModelDialog.tsx` 与 `SceneEditor.tsx`（物件菜单/右键/属性栏「存为组合资产…」、多单元 409 刷新与复用提示）。
   - 资产库全站（`AssetBrowser`、`query.ts`、`LibraryTiles`、`MediaView`、`AssetInspector`、`AssetInfoPanel`、`assemblyInfo.ts`）与画布拦截（`assetPlacement.ts`、`placement.ts`、`WorkspacePage.tsx`、`LibraryDrawer.tsx`）接入独立「组合」分类与明确拦截文案「组合资产只能放进 3D 场景」；`MediaViewer` 懒加载 `creative-scene/preview/AssemblyPreview.tsx`（独立非逐出 `ModelCache` + 不可用模型占位降级，严守首屏零 `three` AST 与运行时守卫）。
   - 场景底部 `AssetPanel` 新增「组合」页签（仅「我的」来源），支持双击/按钮/拖放（包围盒虚影 + `mount` 表面吸附）拉取详情、预检 `assembly_models` 可用性、`modelCache.remember` 并经单条 `add_objects` 解包为根 `group` + 完整子树（`Cmd+Z` 一步撤回）。

> **契约交付映射**：`delivers: ["glossary:组合资产", "architecture:组合资产与多引用持有", "data:组合资产", "api:组合存入资产库", "api:助手组合资产读取与放置"]`。结案合入项目真值时，同步检查并更新 `.lti/contracts/data.md` 中 `creative_content_revision_refs` 角色列举说明（补充 `assembly_model`）。

## Acceptance Criteria

对应 Epic `proposal.md` 的 AC-5、AC-6、AC-7、AC-8：

- **M2-AC1（组合存入、预览、不可用降级与多轮 GC 持久性）**：**WHEN** 摄影师选中包含基础体、代码/导入/合并模型、内置素体、灯光、体积或摄像机的编组或多选物件执行「存为组合资产…」（含纯灯光/相机无几何组合），**THEN** 资产库和场景底部资产面板「组合」页签展示该资产与 256×256 PNG 缩略图，列表接口响应不携带 `assembly.objects` 与 `assembly_models`，未打开 3D 预览前资产库页与画布页不加载 `three`；打开查看浮窗时懒加载可交互 3D 预览（且内部超过 8 个模型时不逐出仍在展示的几何、单项不可用模型优雅降级为占位框与提示）；**WHEN** 来源场景彻底清空并执行多轮媒体 GC，**THEN** 组合资产及内部模型/贴图仍完好；**WHEN** 该组合资产本身彻底删除并执行最多 3 轮 GC，**THEN** 墓碑化同步清掉其全部引用行，失去持有的内部模型与贴图（含下级贴图）按轮回收干净。
- **M2-AC2（解包放置、单步撤回与持锁 I7 分叉隔离）**：**WHEN** 摄影师从场景底部「组合」页签双击、点击或拖放组合资产到另一场景（含含内部 `camera.focus_object_id` 对焦引用的组合），**THEN** 拖放呈现无卡片遮挡的包围盒虚影并按 `mount`/`bounds` 吸附目标表面，松手后经单条 `add_objects` 自动解包为根 `group` + 完整子树（内部父子与相机对焦 ID 全部重映射），`Cmd+Z` 一步完整撤回；**WHEN** 随后修改解包出的代码模型参数/面分配/材质，或并发执行 `SaveAssemblyToLibrary` 与 `commit_model`/`derive_model`，**THEN** `writeModel` 持 `creative_contents` 行锁判 `isLibraryOwned` 自动分叉新内容，原场景、资产库组合与其他实例均不受影响。
- **M2-AC3（画布隔离、并发冲突、条件拆壳与查重复用）**：**WHEN** 摄影师或客户端试图将组合资产拖入 2D 画布、填充图片节点、选作参考图或写入画布命令/节点输入，**THEN** 前后端一律拒绝并提示「组合资产只能放进 3D 场景」（且既有 `model`/`pose` 提示文案零回归）；**WHEN** 对未改动的同一组物件再次存为组合资产归入另一分组，**THEN** 按规范化 `content_hash` 查重复用已有可用组合（`reused = true`，不消费缩略图上传，跳过已撤权不可用副本）；**WHEN** 存库弹窗打开期间场景 `objects` 或子树成员发生并发改动，**THEN** 服务端先检 `expected_units["objects"]` 准确返回 409 供弹窗刷新确认；单选 `group` 严格按「非空、可见、未锁定且子项相对原点无剪切合法分解」条件决定拆壳或保壳。
- **M2-AC4（AI 助手全链路、外部只读 MCP 与账号隔离）**：**WHEN** 内置助手在授权会话调用 `search_assets(kind="assembly")`、`read_asset(assembly)` 与 `edit_scene(place_assembly)`，**THEN** 检索返回无缩略图宽高的组合要点，读取返回按预算裁剪的物件概要与缩略图（无视觉能力/无外发同意/降级时保留正文仅标 `thumbnail_omitted`），`place_assembly` 在 `fillBuiltinMaterials`/`resolveSlots` 之后单次鉴权展开为 `add_objects` 并返回 `root_object_id` 与截断计数的 `added_object_ids`（遵循对象/模型/相机/体积/贴图与快照上限）；**WHEN** 外部 MCP 调用只读 `search_assets(kind="assembly")` 与 `read_asset(assembly)`，**THEN** 返回对应摘要与缩略图且不暴露外部写入工具；**WHEN** 跨账号访问组合资产、详情或调用 `place_assembly`，**THEN** 一律拒绝（ADR-001 / I8）。

## Impact

- **数据库**：新增迁移 `0090_creative_assembly_assets.{up,down}.sql` 及 `backend/internal/platform/store/` 回滚链与测试更新。
- **后端**：`api/openapi.yaml`、`backend/internal/platform/httpapi/`、`creativecontent/`、`creativemedia/`、`creativelibrary/`、`creativescene/`、`creativecanvas/`、`creativeagent/`。
- **前端**：`frontend/src/api/schema.d.ts`、`frontend/src/creative-scene/`（含新建 `assembly/` 纯模块与 `preview/AssemblyPreview.tsx`）、`frontend/src/creative-canvas/`（资产库页、查看浮窗、保存弹框与画布拦截）。
- **契约与规格**：交付 Epic 剩余 5 条 `ADD` 契约，更新 `.lti/specs/creative/library/spec.md`、`creative/scene/spec.md`、`creative/external-agents/spec.md` 的 Living Spec；结案时同步修订 `.lti/contracts/data.md` 中 `creative_content_revision_refs` 角色列举说明。

## Risk Notes

- **数据库迁移与回滚链风险**：`0090` 变更三处 CHECK 约束且 `down` 带存量数据阻断；须确保全部 11 处迁移回滚测试清单与 `0089` 锚点同步更新，且上线先升级 `creative-worker` + 执行迁移再发服务端/前端。
- **GC 与并发分叉正确性风险**：墓碑删除若漏清 `assembly_model`/`texture` 引用行会造成孤儿模型/贴图永久泄漏；`writeModel` 若未先锁 `creative_contents` 行再判 `isLibraryOwned` 会触发 `READ COMMITTED` 下 I7 分叉竞态。通过容器集成并发与 3 轮 GC 测试锁死。
- **前端 3D 包体积与预览内存边界**：资产库与画布页有静态 AST 守卫与运行时网络守卫禁止首屏引入 `three`；`AssemblyPreview` 若复用 8 槽 LRU `PreviewModels` 会在多模型组合中误逐出正在渲染的几何。通过纯 TS 信息模块分离与 `AssemblyPreview` 独立挂载期缓存彻底规避。
- **助手提示词与上下文预算风险**：`creativeagent` 存在 35,940 字节永久提示预算、`compaction_regression_test.go` 7 项窗口上限与禁用「摄影师」AST 守卫；所有工具文案须精炼受控并全包实测。
