# Change 详细设计：M2 组合资产全链路（`scene-assembly-library`）

## 继承的设计

- **父 Epic**：`scene-assembly-and-grouping`（基线 v2，详见父目录 `proposal.md`、`design.md`、`contracts.md`、`roadmap.md` 与 `discovery/brainstorm.md`）。
- **已绑定适用条目**：`design:领域模型与业务规则`、`design:架构设计`、`design:技术选型`、`design:关键机制`、`design:接口设计`、`design:数据与存储设计`、`design:验证与交付`，以及本子项完整交付的 5 条目标契约：`glossary:组合资产`、`architecture:组合资产与多引用持有`、`data:组合资产`、`api:组合存入资产库`、`api:助手组合资产读取与放置`。
- **前序基线**：M1（`scene-hierarchy-and-merge`）已结案并合回 `develop`（`7dc703cd` / `dd590d06`），场景任意无环 `parent_id`、`shownIn`/`lockedIn` 级联语义、`CreativeModelMerge` 与 `merged` 静态模型已就位。
- **承接边界**：本子项落地全部 **A1 / A2** 共享不变量、迁移 `0090` 与前后端+助手组合资产闭环；**不引入** Linked Prefab 热更新、2D 画布 `core.assembly` 节点、组合动画通道，也**不越界**向外部 MCP 暴露写入工具（外部 `edit_scene` 归属活动 Epic `creative-mcp-server` C2）。

## 局部决策（解决 Epic 未决项 #3、#4 与下载策略）

1. **未决项 #3 — 纯非几何组合的默认原点、包围盒与缩略图视觉**：
   - **默认原点**：选区展开后的子树含至少 1 个几何体（`primitive` 或 `model_instance`）时，前端默认计算其文档空间（Y 向上）合并包围盒底面中心 `[cx, minY, cz]`；若子树**完全不含几何体**（纯灯光 / 摄像机 / 体积 / 空组布光套件），默认原点取顶层物件世界位置水平均值且贴地 `[cx, 0, cz]`，从而保留灯架与机位距地面的真实工作高度，放入新场景贴地时自动恢复原始工作高度。
   - **文档空间包围盒（`bounds`）**：对非几何物件统一计入可视指示器/范围包络（`volume` 按其单位立方体/球经世界矩阵变换；`light` 计入灯泡球与区域光宽高/聚光锥；`camera` 计入视锥体；空 `group` 计入 ±0.25m 十字标记；全重合时退化为 `[0,0,0]` 周边 ±0.25m 的合法非退化包围盒 `min ≤ max`），同时供离屏缩略图构图、3D 预览相机居中与拖放包围盒虚影使用。
   - **共享 layer-0 视觉渲染器**：现有 `SceneObjects.tsx` 的灯光/相机/体积/空组指示器位于 `ASIDE_LAYER = 30` 且依赖 R3F `useFrame`/`useThree`。本子项抽出纯 Three.js 的 `frontend/src/creative-scene/assembly/render.ts`（全部位于 layer 0、文档空间 Y 向上），同时被离屏缩略图 `renderAssemblyThumbnail` 与查看浮窗 `AssemblyPreview` 复用，确保灯光（灯头球 + 方向杆/聚光锥/面光框）、摄像机（视锥线框 + 朝上三角）、体积（盒/球线框）与空组（三轴十字）在缩略图与 3D 预览中清晰可见且画面一致。
2. **未决项 #4 — `assembly_models` 单项不可用/已撤权模型的降级形态**：
   - **接口层**：`GET /creative/assets/{id}` 复用既有 OpenAPI `CreativeSceneModel` 形态（其 `manifest`/`generator`/`name_hint`/`faces` 已声明 `nullable: true`）返回 `assembly_models: Record<string, CreativeSceneModel>`，单项撤销权或已删除时仍返回 200 且该项 `usable: false`、指针字段为 `null`，不导致整接口报错。列表接口 `GET /creative/assets` 不返回 `assembly_models`（`omitempty`）。
   - **信息面板（`AssetInfoPanel` / `AssetInspector`）**：展示部件总数、按类型统计（模型/基础体/灯光/摄像机/体积/分组）、尺寸（米）、安放方式，以及内部模型清单；当存在 `usable: false` 项时展示醒目提示行「含 N 个不可用模型，无法完整放入场景」。
   - **3D 预览（`AssemblyPreview`）**：正常渲染可用模型/基础体/辅助物件，对不可用 `model_instance` 在其局部变换处绘制琥珀色半透明线框占位盒（0.6m 立方体）并在底部提示条（`.v-model-note`）显示「部分内部模型不可用，已用占位框显示」。
   - **放入场景拦截**：双击/拖放落景前前端校验详情中的 `assembly_models`，若存在任一 `!usable` 项则直接中止并提示「组合内含不可用模型，无法放入场景」（与服务端 `add_objects`/`place_assembly` 的 `creative_model_unavailable` 400 语义一致，避免乐观提交后再回滚）。
3. **资产库下载按钮策略**：
   - 组合资产的内部模型与贴图以账号内 `ccrv_…` 引用存储，裸 JSON 无独立离线移植价值；与 `character`（角色卡）保持一致，在 `BatchBar`、`assetMenu` 与 `AssetInfoPanel` 中对 `assembly` 隐藏「下载」按钮。

## 数据库迁移与存储约束（`0090`）

- **迁移文件**：`backend/internal/platform/store/migrations/0090_creative_assembly_assets.{up,down}.sql`（紧接当前最新 `0089_creative_scene_jobs_tool_task_terminal_trigger`）。
  - `up.sql`：更新 `creative_contents_kind_check`、`creative_assets_kind_check` 追加 `'assembly'`，更新 `creative_content_revision_refs_role_check` 追加 `'assembly_model'`。
  - `down.sql`：遵循 `0087` / `0082` 守卫模式——先对三张表加 `LOCK TABLE ... IN ACCESS EXCLUSIVE MODE`，若任一表存在 `kind = 'assembly'` 或 `role = 'assembly_model'` 行则 `RAISE EXCEPTION '...; use a forward migration'` 拒绝回滚；空数据时恢复至 `0087` 与 `0082` 的窄约束。
- **主键与角色兼容核验**：`creative_content_revision_refs` 主键为 `(account_id, holder_revision_id, content_revision_id)`（不含 `role`）；因 `assembly_model` 仅指向 `kind = 'model'` 修订、`texture` 仅指向 `kind = 'image'` 修订，两集合天然严格不相交，永不发生主键碰撞。
- **迁移回滚链测试挂载（全部同步更新）**：
  - 回滚链锚点：`backend/internal/platform/store/creative_scene_tool_task_trigger_migration_test.go` 的 `rollbackSceneToolTaskTrigger` 先调新函数 `rollbackAssemblyAssets(t, url)`，保持 `0090 → 0089 → ... → 0079` 完整链条。
  - 11 处显式回滚标签清单（9 个文件，全部前置 `0090` 条目）：`auth_legacy_cutover_harness_test.go:139`、`auth_limiter_test.go:55,175`、`auth_migration_test.go:90,152`、`creative_graph_migration_test.go:26`、`creative_library_migration_test.go:63`、`planning_migration_test.go:51`、`settings_availability_migration_test.go:60`、`store_test.go:86`、`telegram_digest_migration_test.go:81`。
  - 新增 `backend/internal/platform/store/creative_assembly_assets_migration_test.go` 验证 `up`/`down` 约束、空数据可回滚、存量 `assembly` / `assembly_model` 拒绝回滚及跨账号隔离。

## 模块职责与关键机制

### 1. `backend/internal/creativecontent`（受限内容、裁剪预览、摘要与无代码模型读）

- **新增 `assembly.go`**：
  - 常量 `AssemblyKind = "assembly"`，`MaxAssemblyPayloadBytes = maxScenePayload`（512 KiB），缩略图复用 `pose.go:IsPoseThumbnail`（严格 256×256 PNG，`Role = "thumbnail"`, `Position = 0`）。
  - `content.go`：`Payload` 增加 `Assembly json.RawMessage \`json:"assembly,omitempty"\``；`hasObjects` 与 `restrictedKinds` 加入 `AssemblyKind`（`mediaPublishable` 不加入）；`validate` 增加字段互斥检查与 `AssemblyKind` 字节上限校验。
  - `WriteAssemblyAndRetain(ctx, tx, draft, objects, retain)`：复用 `WritePoseAndRetain` 模式校验唯一 `thumbnail` 对象与 256×256 PNG，调用内部 `write`。
  - `HoldAssemblyRefs(ctx, tx, holderRevID, modelRevIDs, textureRevIDs)`：分别调用通用 `holdRevisionRefs(ctx, tx, holderRevID, "assembly_model", modelRevIDs)` 与 `holdRevisionRefs(..., "texture", textureRevIDs)`（先排序去重再批量插入）。
  - `Preview(r)`：当 `r.Kind == AssemblyKind` 时解析 `Payload.Assembly`，将其替换为剥离 `objects` 后的紧凑预览 JSON（仅保留 `mount`、`bounds`、`content_hash`、`source?`、`object_count`、`kind_counts`、`model_count`、`has_lights`、`has_cameras`、`has_volumes`，不含 `objects`，与完整态在 OpenAPI `oneOf` + `additionalProperties: false` 下严格互斥），并置 `r.Truncated = true`（列表页 `projectAssets` 经此裁剪；单资产详情 `GetAsset` 走 `WithoutModelCode`，返回完整 `objects` 且 `Truncated = false`）。
  - `AssemblyFacts` / `AssemblyBrief` / `AssemblyFactsOf(payload)` / `AssemblyBriefOf(payload)`：供 `creativelibrary`（`Asset.Assembly` 与 `DiscoverAssets`）与 `creativeagent`（`read_asset`）共用；`AssemblyBriefOf` 同时兼容完整态与预览态 JSON，提取 `mount`、`bounds`、`size_m`、`object_count`、`kind_counts`、`model_count`、`has_lights`、`has_cameras`、`has_volumes`；`AssemblyFactsOf` 另含精简 `objects[]` 列表与 `source`。
- **OpenAPI 关键对齐（`api/openapi.yaml`）**：
  - 新增 `CreativeAssemblyCamera`（与 `CreativeSceneCamera` 同步，但将 `focus_object_id` 替换为 `focus_local_id`，满足 `additionalProperties: false`）；
  - `CreativeAssemblyPayload`（完整态，必填 `objects` 且禁 `object_count`）与 `CreativeAssemblyPreviewPayload`（预览态，必填 `object_count` 等统计且禁 `objects`）均声明 `additionalProperties: false`，确保 `CreativeContentRevisionPayload` 的 `oneOf` 严格互斥无歧义。
- **新增 `model_summary.go`**：
  - 定义 `ModelSummary`（与 OpenAPI `CreativeSceneModel` 9 字段线格式 100% 一致：`content_id`、`usable`、`manifest`、`generator`、`name_hint`、`faces`、`import?`、`merge?`、`rig?`，载荷字段用 `json.RawMessage` 并强制剥离 `generator.code`，不引入对 `creativescene` 或 `creativeglb` 的包依赖）。
  - 提供 `ReadModelSummaries(ctx, tx, revIDs)`：经 `ReadDisplayBatch` 定数查询读取全部引用模型，缺失/不可展示/非完整形态时返回 `{ContentID, Usable: false}`（指针/RawMessage 序列化为 `null`），供 `creativelibrary.GetAsset` 填充 `assembly_models`。

### 2. `backend/internal/creativemedia`（多轮墓碑 GC 与助手读图）

- `gc.go:62`：`unheldMediaRevision` 的 `kind IN (...)` 追加 `'assembly'`。
- `gc.go:216`：`deleteUnheldRevisions` 墓碑化修订时将 `holder_revision_id=$2 AND role='character'` 改为 `holder_revision_id=$2`，确保组合修订被逻辑墓碑化后同步清掉其全部 `assembly_model` 与 `texture` 引用行；最多经 3 轮 GC 完成全链路回收（第 1 轮墓碑 `asmRev` + 清引用 → 第 2 轮回收失去持有的内部模型与直接贴图 → 第 3 轮回收内部模型下级贴图）。
- `agent.go:55`：`AgentImage` 的 `case "model", "material", creativecontent.PoseKind:` 追加 `creativecontent.AssemblyKind` 返回 `thumbnail` PNG。

### 3. `backend/internal/creativelibrary`（类型白名单、按持有方查重、发现与详情）

- `list.go:71`：`assetKinds` 追加 `creativecontent.AssemblyKind`（自动贯通 `AssetKinds()`、`Search.normalized()`、`readFacets()` 与 `search_assets` 枚举）。
- `service.go`：
  - `Asset` 增加 `Assembly *creativecontent.AssemblyBrief \`json:"assembly,omitempty"\`` 与 `AssemblyModels map[string]creativecontent.ModelSummary \`json:"assembly_models,omitempty"\``。
  - `projectAssets`（列表）：在 `list.go:356` 先从未裁剪的 `r.Payload` 计算 `a.Assembly`（`AssemblyModels` 恒为 `nil`），再对 `a.Content` 执行 `Preview(r)` 剥离 `objects`。
  - `GetAsset`（单详情）：保留完整 `r.Payload.Assembly`（不经 `Preview`），提取 `Assembly` 简要统计，并从 `objects` 收集去重 `model.content_revision_id` 调 `creativecontent.ReadModelSummaries` 填充 `AssemblyModels`。
  - 新增 `FindAssemblyAssetsInTx(ctx, tx, contentHash string) ([]string, error)`：严格遵守「从持有方出发」查询原则（lesson `query-content-revisions-from-holders`）——先查 `creative_assets WHERE kind='assembly' AND deleted_at IS NULL` 取 `content_revision_id` 列表，再按主键 `id = ANY($2) AND payload->'assembly'->>'content_hash' = $3` 查修订 ID 并排序返回，绝不全表扫 `creative_content_revisions`；且绝不在打开的 `rows` 循环内发起二次查询（规避 pgx `conn busy`）。
- `discovery.go:120-158`：`DiscoverAssets` 增加 `case creativecontent.AssemblyKind:`，直接复用 `a.Assembly`（不重解已被 `Preview` 剥离的 `a.Content.Payload`）写入 `item["assembly"]`（`object_count`、`kind_counts`、`size_m`、`mount`、`model_count`、`has_lights`、`has_cameras`、`has_volumes`），彻底阻断 fallback 分支泄露 256×256 缩略图 `width`/`height`。

### 4. `backend/internal/creativescene`（统一两阶段锁序、持锁分叉、组合入库与 `place_assembly`）

- **统一两阶段锁序与持锁 `isLibraryOwned`（彻底消除 AB-BA 死锁与 TOCTOU，`ops_model.go` + `assembly_library.go`）**：
  - **两阶段全局锁序**：因 `creativecontent.RequireUsable` 内部会先锁 `creative_contents(id=contentID)` 再锁 `creative_content_revisions(id=revID)`，而 `creativemedia/gc.go:190` 按 `revision_id` 升序批量锁 `creative_content_revisions`，任何单事务触达多模型/贴图的操作必须遵守同一两阶段锁序：
    - **阶段 1（`creative_contents` 按 `content_id` 升序批量 `FOR UPDATE`）**：先非加锁查出本事务涉及的全部 `content_id` 并排序去重，再批量 `FOR UPDATE` 锁定 `creative_contents`（`ops_model.go:verifyExisting` 覆盖全部 `fresh` 模型 + `commitModelOp.BaseContentID` + `deriveModelOp.BaseContentID` + `deriveModelOp.FromRevisionID`；`SaveAssemblyToLibrary` 覆盖全部去重模型与贴图修订对应的 `content_id`）。
    - **阶段 2（`creative_content_revisions` 按 `revision_id` 升序 `RequireUsable`）**：调用 `usableModel` 与 `verifyImages(..., func(string) bool { return false })`（**禁止**对未锁场景的 `SaveAssemblyToLibrary` 传 `held=true` 跳过贴图行锁，防止并发删场景 + GC 墓碑化贴图），锁向与 `gc.go:190` 严格同向，彻底消除 `Command` / `SaveAssemblyToLibrary` / `GC` 三方间的 AB-BA 死锁。
  - **`writeModel` 持锁 `isLibraryOwned` 与 `ErrNoRows` 处理**：`writeModel` 在 `base != ""` 时对 `creative_contents(id = base)` 执行 `FOR UPDATE` 行锁（已由阶段 1 锁定或单写时兜底加锁），捕获 `errors.Is(err, store.ErrNoRows)` 并返回 400 `invalid("base_content_id %s 不是本账号的模型", given)`（绝不退化为 500）；持锁后再查询扩展版 `isLibraryOwned(ctx, tx, base)`：
    ```sql
    EXISTS (SELECT 1 FROM creative_content_revisions
            WHERE account_id=$1 AND content_id=$2 AND payload->'model' ? 'materials')
    OR EXISTS (SELECT 1 FROM creative_content_revision_refs r
               JOIN creative_content_revisions m ON m.account_id=r.account_id AND m.id=r.content_revision_id
               JOIN creative_content_revisions h ON h.account_id=r.account_id AND h.id=r.holder_revision_id
               WHERE r.account_id=$1 AND m.content_id=$2 AND r.role='assembly_model' AND h.state<>'deleted')
    ```
    命中则置 `base = ""` 分叉新 `content_id`。
- **组合入库 `SaveAssemblyToLibrary`（新增 `assembly_library.go`）与错误详情对齐（`httpapi/creative_documents.go`）**：
  - **严格执行顺序**：库根锁（`ValidateImportTargetInTx`）→ 场景只读快照 → **先检 `expected_units["objects"]` 返回 409** → `topmost` + `subtree` 展开（1..500）与剩余 `expected_units` 全量核对 → **两阶段加锁并校验非内置模型（≤300）与 `builtin` 清单**（模型不可用时包装 `&creativeops.FieldError{Err: ErrModelUnavailable, ContentRevisionID: id, ...}`，同时将 `httpapi/creative_documents.go:252` 升级为 `abortFieldError` 以输出 `details.content_revision_id` 对齐 Epic `contracts.md:365`）→ **先裁剪三类物件的有效 `material_slots`**（自定义模型：`manifest + faces`；内置模型：`b.Manifest`；基础体：`builtinSlots + faces`）→ 从裁剪后槽位提取去重贴图（≤64）并经两阶段加锁走 `verifyImages(..., func(string) bool { return false })`（避免历史无效残留槽位触发假报错或写入孤儿引用）→ 归一化与算 `content_hash` → `FindAssemblyAssetsInTx` + `firstUsableAssembly` 查重 → 锁 256×256 PNG 暂存缩略图 → `WriteAssemblyAndRetain` + `HoldAssemblyRefs` + `CreateFromRevisionInTx` + `ConsumeForAsset`。
  - **默认原点、单选 `group` 条件拆壳与 Go 侧无剪切矩阵分解**：
    - 省略 `origin` 时，统一取**拆壳前 `topmost` 选区**的世界位置均值作为 `origin`。
    - 单选 1 个 `group` 仅在同时满足以下 5 项条件时才拆壳让其直接子项升为顶层：① 有 ≥ 1 子项；② `visible == true`；③ `locked == false`；④ **子树内无任何 `camera.focus_object_id` 指向该 `group` 本身**；⑤ 其全部直接子项均可经 `inverse(Translation(origin)) × world` 无剪切合法分解为 TRS。否则保留该 `group` 为唯一顶层。
    - 对**最终所有顶层物件（`parent_local_id == null`，含保壳时的 `group` 本身，从而完整保留其在原场景选区外祖先的旋转与缩放）**统一做 `inverse(Translation(origin)) × world` 的无剪切 TRS 分解，同时校验 `det > 0`、列向量两两正交（`|dot(c_i, c_j)| / (|c_i||c_j|) <= 1e-4`）、`scale ∈ [0.001, 1000]` 与 `position ∈ [-100000, 100000]`（不合法返回 400 明确提示）；非顶层子项一律保留原有相对局部 TRS。
  - **规范化与 `content_hash`**：按确定性 DFS 序（层序、兄弟 `order` 升序、原 `id` 升序）依次分配 `o_0, o_1, ...`；`camera.focus_object_id` 若落在子树内改存为对应 `focus_local_id`，落在子树外清空为 `""`；去掉 `animation`；数值量化（`bounds`/`position`/`scale` 至 `1e-5` 且 `-0 → 0`，`rotation` 归一化取 `w >= 0` 且 `w == 0` 取首个非零分量为正量化至 `1e-6`）；按固定键序 JSON 序列化 `{mount, bounds, objects}`（不含 `source`）计算 `sha256-<hex>`。
  - **`firstUsableAssembly`**：对 `FindAssemblyAssetsInTx` 命中的候选修订，依次核验组合修订自身、其 `assembly_model` 引用与 `texture` 引用均仍可展示（跳过已撤权不可用副本），命中首条则调用 `SaveRevisionInTx`（`reused = true`，不消费缩略图上传）。
- **助手 `place_assembly` 展开（`agent.go` + 新增 `agent_assembly.go`）**：
  - `EditInput` 新增 `ReadableAssembly func(ctx context.Context, tx store.TxAccountScope, revisionID string) (AssemblyRead, error)`（在写事务内调 `creativecontent.RequireUsable(ctx, tx, revisionID, "display")` 锁修订防并发 GC 并核验 `kind == AssemblyKind`，结合 `readableInTx` 与库访问时的 `media_metadata` 同意鉴权；查 `creative_assets.title` 时容忍 `store.ErrNoRows` 回退 `"组合"`）。
  - `EditResult` 新增 `RootObjectID string \`json:"root_object_id,omitempty"\`` 与 `AddedObjectsOmitted int \`json:"added_objects_omitted,omitempty"\``；`expandPlaceAssembly` 额外返回 `placedRootID string`，仅当本次调用包含 `place_assembly`（`placedRootID != ""`）时写 `EditResult.RootObjectID`，不影响普通 `add_objects`。
  - `opsOnTheObjectList` 追加 `"place_assembly"`（与 `add_objects`/`remove_objects`/`reparent_objects` 同批互斥，且禁止与 `in.Frame != nil` 同传）。
  - **精确管线位置**：在 `AgentEditInTx` 中，`expandPlaceAssembly` 插在 `resolveSlots`（L1257）**之后**、`prepareAgentObjects`（L1267）**之前**：
    1. 校验参数（`assembly_revision_id` 必填、`name` ≤ 80、`parent_id` 可选、`order` 可选、`transform`/`yaw_deg`/`look_at` 互斥）。
    2. 调 `in.ReadableAssembly` 鉴权并解码 `payload.assembly`，快速核验展开后物件总数不超 `maxObjects`（模型与贴图的行锁与可展示校验统一交由下游 `CommandInTx` 的两阶段 `verifyExisting` + `verifyImages`，避免重复锁与额外锁序面）。
    3. 构造单条标准 `add_objects`：首项为根 `group`（带 `name` 默认资产标题或「组合」、`parent_id`、`order`、`transform`/`yaw_deg`/`look_at` 交给后续 `prepareAgentObjects` + `resolveLookAt` + `completeAgentTransforms` 统一求值）；其余项为映射后的全部子物件（全新 `sobj_…` ID、内部 `parent_local_id` 与 `focus_local_id` 重映射、保留 `material_slots`/`pose`/`light`/`camera`/`volume`）。
    4. 交由既有 `readableImages`（组合持有的 `role='texture'` 引用已被 `textureReadableInTx` 的 `heldReadable` 覆盖）、`Touched`、`checkBaseline` 与 `CommandInTx`（统一强制 2000 物件 / 300 模型 / 32 相机 / 8 体积 / 64 图 / 512 KiB 快照上限）原子落盘。
    5. 当 `len(added) > maxListedEntries (200)` 时截断 `AddedObjectIDs` 至 200 并写 `AddedObjectsOmitted = len(added) - 200`。

### 5. `backend/internal/creativecanvas` 与 `backend/internal/creativeagent`

- **`creativecanvas`**：`graph_commands.go:kindMismatch` 增加 `case creativecontent.AssemblyKind:` 返回 `"组合资产只能放进 3D 场景，请用 edit_scene 的 place_assembly 放入"`；`graph_commands.go:833`（`setInputs`）与 `prompt.go:165`（`savePromptInTx`）同步把 `creativecontent.AssemblyKind` 加入显式拦截分支。
- **`creativeagent`**：
  - `asset_tool_info.go`：`search_assets` 枚举自动由 `creativelibrary.AssetKinds()` 注入 `assembly`；文案精简补注组合资产（用词「创作者」，禁用「摄影师」）。
  - `context.go`：`reference` 结构体与 `referenceMessage` 新增 `assembly` 分支；`withoutThumbnail`（L215）把 `&& fields["assembly"] == nil` 加入保留条件；`readReference` 新增 `case creativecontent.AssemblyKind:`（校验 `media_metadata`、解 `AssemblyFactsOf` 并经 `withThumbnail` 附 256×256 缩略图）；`readAssetResult` 与 `fitAssemblyFacts` 按 `ToolResultBytes` 裁剪尾部 `objects` 明细并写 `omitted` 计数；更新 `contextToolInfo(readAssetTool)`。
  - `external_read.go`：`ExternalTools.readAsset`（L363）增加 `result["assembly"]` 摘要首行格式（如 `组合「标题」：N 个物件，尺寸 W×H×D m`），保持零新增外部写入工具。
  - `scene_tools.go` & `scene_tool_schema.go`：`sceneEditOperation()` 顶层 `op` 枚举与字段追加 `place_assembly`、`assembly_revision_id`、`parent_id`、`order`、`transform`、`yaw_deg`、`look_at`（直接复用文件内既有 `transform`/`lookAt`/`yaw` schema 变量，严控 `compaction_regression_test.go:73` 的 22,100 token 窗口预算）；`edit_scene` 工具描述精炼增加 1 句 `place_assembly` 用法，严守 `instructions_test.go:154` 的 35,940 字节永久提示上限与禁用「摄影师」守卫；`scene_tools.go` 注入 `EditInput.ReadableAssembly` 回调（写事务内调 `creativecontent.RequireUsable` 校验 `kind == AssemblyKind` 并附带资产标题）。

### 6. 前端 `creative-scene` 与 `creative-canvas`

- **纯模块 `frontend/src/creative-scene/assembly/`**：
  - `plan.ts`（**严格零 `three` 与零 React 依赖**，仅用纯数组/矩阵/四元数运算，杜绝误引污染 2D 画布主包）：
    - `collectAssemblyPlan(objects, selectedIDs, models, modelSummaries)`：按 `topmost` + `subtree` 收集选区子树，前置校验（非空、≤ 500 物件、无未保存改动/生成中占位、无不可用模型占位），计算文档空间包围盒与默认原点（有几何取 `[cx, minY, cz]`，纯非几何取 `[cx, 0, cz]`），冻结 `expected_units`（`objects` + 全部展开对象的 placement/content 单元），并给出默认标题（单选物件名或活动物件名 + 「组合」）。
    - `unpackAssembly(assembly, assemblyModels, { name, transform, parentID, order })`：预检 `assemblyModels` 全部可用（任一 `!usable` 返回错误文案），为根 `group` 与全部子项分配全新 `newObjectID()`（`sobj_…`），重映射内部 `parent_local_id` 与 `camera.focus_local_id`，返回 `{ rootID, objects, modelsToRemember }`，供单条 `add_objects` 提交（`Cmd+Z` 自动一步撤回）。
  - `render.ts`（共享 layer-0 纯 Three.js 场景构建器）：把 `assembly.objects`（或场景子树）构建为文档空间 Y 向上的 `THREE.Group`，完整渲染基础体（含面分配）、模型（含面分配、槽位材质、内置素体静态姿态）、不可用模型琥珀色占位盒，以及 layer-0 灯光/相机/体积/空组指示器；导出给 `library/thumbnail.ts:renderAssemblyThumbnail` 与 `preview/AssemblyPreview.tsx` 共用。
- **收藏入库链路（`saveModel.ts` + `SaveModelDialog.tsx` + `SceneEditor.tsx` + `WorkspacePage.tsx`）**：
  - `saveModel.ts`（严守零 `three` 导入）：新增 `AssemblyTarget`（含 `objectIDs`、`expectedUnits`、`origin`、`bounds`、`mount`、`name`）、`SaveAssemblyRequest`（`kind: 'assembly'`）、`assemblyTarget(...)` 与 `whenAssemblyShown(store, conflicts, signal)`（针对服务端返回的每条 `{unit, current_rev}` 等待 `base.unit_revs[c.unit] >= Number(c.current_rev)`，`current_rev == null` 时等待该单元从 `base.unit_revs` 消失或 `objects` 修订递增）。
  - `SaveModelDialog.tsx`：将泛型 `SaveDialog<T extends { name: string }>` 放宽并把请求体构造下沉给各分支 `payload(target, base)`；将 `refresh` 签名扩展为接收完整 `conflicts: readonly CreativeDocumentConflict[]`；新增 `kind === 'assembly'` 分支调用 `POST /creative/assets/from-scene-assembly`，显示说明「位置属于当前场景，组合内部相对层级与材质会完整保留（不含动画关键帧）」；`saveError` 补齐 `413 creative_size_limit`（提示拆分组合）并按 `noun` 区分 `creative_model_unavailable` 文案；支持 `creative_upload_unavailable` 自动重传一次缩略图与 `reused` 提示；`WorkspacePage.tsx:3086` 为 `kind === 'assembly'` 生成稳定 key。
  - `SceneEditor.tsx`：在物件菜单、视口/大纲右键菜单（及单选 `group` 或多选时的属性栏操作区）提供「存为组合资产…」入口（多选 ≥ 2 或选中 `group` 时优先可见；单选非 `group` 物件也可在右键菜单按需收藏其含子物件的子树），无不可用占位/未保存改动时开放并附禁用原因提示。
- **资产库、查看浮窗与 2D 画布拦截（`creative-canvas`）**：
  - `viewer/assemblyInfo.ts`（**严守零 `three` 导入**）：解析 `CreativeLibraryAsset` 的 `assembly` 摘要与完整 `payload.assembly` / `assembly_models`，输出 `assemblyRows`（物件数、组成明细、尺寸、安放方式、内部模型数、不可用模型告警），供 `AssetInfoPanel` 与 `AssetInspector` 共用。
  - 分类与卡片：`query.ts`（`KINDS` 在 `model` 旁加入 `{ key: 'assembly', label: '组合' }`，同 `pose` 剥离 `shape`/`color`）、`libraryState.ts`（`kindLabel.assembly = '组合'`、`tileRatio` 返回 `1`）、`LibraryTiles.tsx`（`isVisual` 加入 `'assembly'`，角标显示 `组合`）、`MediaView.tsx`、`workspace.css`（`.cc-media[data-kind='assembly']`）、`AssetBrowser.tsx`（资产库页常驻显示「组合」筛选标签、清理颜色/比例筛选、搜索占位符、卡片 `visual` 判定）、`ReferencePreview.tsx`。
  - 懒加载 3D 预览与防抖传递：`MediaViewer.tsx` 的 `ViewerItem` 增加 `assembly_models?: api.Asset['assembly_models']`，新增 `const AssemblyPreview = lazy(() => import('../../creative-scene/preview/AssemblyPreview.tsx'))` 与 `AssemblyStage`（仅当 `'objects' in assembly && item.assembly_models` 就绪时挂载 `AssemblyPreview`，加载期间展示 256×256 缩略图兜底）；`AssetViewer.tsx` 合并列表来源 `override` 时若其缺少 `assembly_models` 或 `content.truncated` 则保留详情的 `full.content` 与 `full.assembly_models`；`stageView.ts:useSlotImages` 扩展支持 `Materials | readonly Materials[]`（直接基于已支持数组的 `slotTextureKeys` + `holdImages`，避免多物件同名槽位如 `main` 互相覆盖）；`AssemblyPreview.tsx` 创建**独立于 8 槽 LRU `PreviewModels` 的挂载期 `ModelCache`**（仅在组件卸载时释放，避免含 > 8 个不同模型的组合误逐出几何），支持「材质 / 白模」切换、双击复位视角与不可用模型占位提示。
  - 2D 画布全点隔离：`assetPlacement.ts` 将 `'assembly'` 移出 `CanvasAsset`/`isCanvasAsset`，新增 `assemblyPlacementNotice = '组合资产只能放进 3D 场景'` 与 `hasAssemblyAsset`；`placement.ts`、`WorkspacePage.tsx`（`addAssets`/`fillNode`/`pickReferences`）、`LibraryDrawer.tsx`、`BatchBar.tsx`、`assetMenu.tsx`、`useOrganization.tsx`、`AssetInfoPanel.tsx` 同步接入（同时隐藏 `assembly` 下载按钮，且不改动 `model`/`pose` 既有提示文案）。
- **场景底部资产面板与拖放解包（`AssetPanel.tsx` + `Viewport.tsx` + `SceneEditor.tsx`）**：
  - `AssetPanel.tsx`：`Kind` 扩展为 `'model' | 'material' | 'assembly'`；同步放行 `'assembly'` 的 `canPlace`、筛选与批量放入文案（多选组合按 `rowOffsets` 水平排布并在单条 `add_objects` 写入，一步 `Cmd+Z` 撤回）；切到「组合」时仅展示个人资产库（隐藏「我的 / 内置」切换与「导入模型」按钮），详情区显示物件总数、组成统计、尺寸与「放入场景」按钮，支持单击选中、双击/Enter/按钮放入与拖动到视口。
  - `Viewport.tsx`：`libraryDrag` 扩展为判别联合（`model` vs `assembly`），拖入组合时按列表返回的 `bounds`/`mount` 渲染 `BoundsBox` 半透明线框虚影并沿用 `placement/snap.ts` 四向表面吸附（不触发单模型 `modelCache.load`）。
  - `SceneEditor.tsx`：双击或松手落景时拉取 `GET /creative/assets/{id}`（含短暂取消/防竞态保护），调用 `unpackAssembly` 校验全部 `assembly_models` 可用，逐个 `modelCache.remember(rev, summary)` 后以单条 `add_objects` 写入场景，选中解包出的根 `group` 并恢复编辑器焦点（`Cmd+Z` 一步撤回整个组合）。

## 变更边界与挂载点

| 领域 | 新增文件 | 修改文件 |
|---|---|---|
| 迁移与 OpenAPI | `backend/internal/platform/store/migrations/0090_creative_assembly_assets.{up,down}.sql`、`backend/internal/platform/store/creative_assembly_assets_migration_test.go` | `api/openapi.yaml`、`backend/internal/platform/httpapi/api.gen.go`、`backend/internal/creativecanvas/tool_schemas.gen.go`、`frontend/src/api/schema.d.ts`、`backend/internal/platform/store/` 10 个迁移回滚测试文件 |
| 后端核心与库 | `backend/internal/creativecontent/assembly.go`、`backend/internal/creativecontent/model_summary.go`、`backend/internal/creativescene/assembly_library.go`、`backend/internal/creativescene/agent_assembly.go`、`backend/internal/creativescene/assembly_library_test.go` | `backend/internal/creativecontent/content.go`、`backend/internal/creativemedia/{gc.go,agent.go,gc_test.go}`、`backend/internal/creativelibrary/{list.go,service.go,discovery.go}`、`backend/internal/creativescene/{ops_model.go,agent.go}`、`backend/internal/creativecanvas/{graph_commands.go,prompt.go}`、`backend/internal/platform/httpapi/{creative_media.go,creative_documents.go}` |
| 后端助手与 MCP | — | `backend/internal/creativeagent/{asset_tool_info.go,context.go,external_read.go,scene_tools.go,scene_tool_schema.go}` 及配套测试 |
| 前端场景与预览 | `frontend/src/creative-scene/assembly/{plan.ts,render.ts}`、`frontend/src/creative-scene/preview/AssemblyPreview.tsx`、`frontend/src/creative-canvas/viewer/assemblyInfo.ts`、`frontend/scripts/creative-scene-assembly.test.ts` | `frontend/src/creative-scene/{saveModel.ts,SceneEditor.tsx,Viewport.tsx,library/thumbnail.ts,panels/AssetPanel.tsx,panels/Properties.tsx,preview/stageView.ts}`、`frontend/src/creative-canvas/editor/{SaveModelDialog.tsx,WorkspacePage.tsx,LibraryDrawer.tsx,LibraryTiles.tsx,MediaView.tsx,ReferencePreview.tsx,assetPlacement.ts,libraryState.ts,workspace.css}`、`frontend/src/creative-canvas/assets/{query.ts,AssetBrowser.tsx,AssetInspector.tsx,BatchBar.tsx,assetMenu.tsx,placement.ts,useOrganization.tsx}`、`frontend/src/creative-canvas/viewer/{AssetViewer.tsx,MediaViewer.tsx,AssetInfoPanel.tsx}`、`frontend/scripts/{creative-asset-pose.test.ts,creative-model-asset.test.ts,creative-assets.test.ts,creative-assets.e2e.mjs,creative-scene.e2e.mjs}` |

## 验证策略

1. **数据库与后端容器集成测试**：
   - `make check-go PKG=./internal/platform/store/...`：覆盖 `0090` 升级/空库回滚/存量数据拒回滚与全部 11 处回滚链测试。
   - `make check-go PKG=./internal/creativecontent/... ./internal/creativemedia/... ./internal/creativelibrary/... ./internal/creativecanvas/...`：覆盖受限写入、列表 `Preview` 裁剪、按持有方查重、3 轮墓碑 GC 回收（删场景后组合存活 + 删组合后引用清零与模型/贴图逐轮回收）与画布三处拦截。
   - `make check-go PKG=./internal/creativescene/...`：覆盖 `SaveAssemblyToLibrary` 全链路（含 `expected_units["objects"]` 先判 409、单选 `group` 拆壳/保壳与非均匀缩放剪切保护、外部 `focus_object_id` 清理、`content_hash` 查重复用跳过不可用副本、200+ 物件入库与解包性能基准 [解决未决项 #5]）、并发 `writeModel` 持锁 `isLibraryOwned` I7 分叉竞态、`place_assembly` 展开顺序与上限、跨账号隔离。
   - `make check-go PKG=./internal/creativeagent/...`：覆盖内置 `search_assets` / `read_asset`（含 `withoutThumbnail` 降级与超预算裁剪）/ `edit_scene(place_assembly)`、外部 MCP 只读、35,940 字节提示上限、禁用「摄影师」守卫与 `compaction_regression_test.go` 7 项窗口预算。
2. **契约与前端单测**：
   - `make generate-check` 零漂移。
   - `make check-frontend`：覆盖 `creative-scene-assembly.test.ts`（选区收集、非几何原点 `[cx, 0, cz]`、解包 ID/`focus_local_id` 重映射、不可用模型拦放、`assemblyInfo`）、`creative-asset-pose.test.ts` 静态 AST 零 `three` 守卫（覆盖 `AssetsPage.tsx`、`AssetInfoPanel.tsx`、`MediaViewer.tsx`、`SaveModelDialog.tsx` 与 `assemblyInfo.ts`）、`creative-model-asset.test.ts` 与 `creative-assets.test.ts` 画布隔离与 URL 筛选守卫。
3. **Playwright 浏览器端 E2E 回归**：
   - 资产库页浏览「组合」卡片确认列表响应无 `objects`/`assembly_models` 且**未打开查看浮窗前零 `three` 脚本加载**；打开浮窗验证懒加载 3D 预览、白模/材质切换、不可用模型占位与画布拖放拦截。
   - 场景编辑器端到端回归：框选/选中编组（含模型 + 灯光 + 相机对焦）→「存为组合资产…」→ 重复入库验证复用提示 → 底部「组合」页签拖入另一场景吸附解包 → `Cmd+Z` 一步撤回 → 重放后改解包出的代码模型参数验证 I7 隔离。
