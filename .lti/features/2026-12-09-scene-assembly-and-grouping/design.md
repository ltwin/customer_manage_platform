# Epic 技术方案：3D 场景任意父子层级、模型合并与组合资产

## 设计上下文

需求、范围与验收标准见 `proposal.md`，前期探索与 Owner 拍板记录见 `discovery/brainstorm.md`，分批路线见 `roadmap.md`。项目已有场景与资产库架构见 `.lti/contracts/architecture.md`「场景模块」，本文仅描述本 Epic 的共享增量设计。

采用方案一句话概括：

> 在既有单树场景编排模型上**放开任意对象作为父级**并统一**级联显隐与子树删除**语义；在场景内通过**浏览器端合烘 GLB + 原子 `replace_objects` 命令**提供原地多模型合并（产出标准 `model_instance`，零侵入复用单模型库）；在资产库新增独立类型 **`assembly`（组合资产）**，以不可变子树快照 + **`creative_content_revision_refs` 多引用持有**严守 I1/I4/I7 与 GC 安全，放入场景时**即刻解包**为根 `group` 与完整子树，并为助手提供服务端展开的 `place_assembly` 一键放置。

本文区分**采用方案**（正文）、**待验证假设**（标「假设」与「未决事项」）和**远期增强**（见 `roadmap.md`「远期」）。

## 领域模型与业务规则

### 共享概念与稳定身份

沿用既有场景对象（`sobj_…`）、内容（`ccnt_…`）、内容修订（`ccrv_…`）与资产（`ccas_…`）身份体系，新增两类核心语义与一类资产类型（术语定义见 `contracts.md`）：

| 概念 | 定义与身份 | 不是 | 归属与生命周期 |
|---|---|---|---|
| **任意父子层级** | 场景内任意 `Object`（`primitive`、`model_instance`、`light`、`camera`、`volume`、`group`）均可通过 `parent_id` 构成无环树；变换（TRS）沿父链累乘 | 不是独立于场景树的显示层 / Collection | 归属场景文档 `objects` 单元；`parent_id` 变更加锁文档行并校验无环 |
| **编组（`group`）** | `kind = "group"` 的场景对象，是带统一变换枢轴的轻量容器；`Ctrl+G` 快捷创建并包住选中项；没有子物件时在视口显示为空物体十字标记 | 不是无变换的纯逻辑文件夹 | 与普通场景对象共用 `sobj_…` 身份与 `object:<id>` 单元 |
| **合并模型（`merged`）** | 在场景中将多个静态几何对象按相对变换合烘成的单份 GLB 模型修订（`generator.language = "merged"`） | 不是代码模型（无 JS 代码与参数），也不是外部导入模型 | 归属 `model` 内容类型；场景生成，可经现有「模型存入资产库」成为普通 `model` 资产 |
| **组合资产（`assembly`）** | 资产库中的独立资产类型（`kind = "assembly"`），存一份归一化原点后的场景子树快照（可含全部物件类型）与 256×256 PNG 缩略图 | 不是单份 GLB，也不是场景内保持外链热更新的黑盒实例节点 | 仅属于资产库（不可变单修订内容）；放入场景时复制并解包，与资产库彻底脱钩 |

### 共享不变量

1. **H1 无环单树与通用父级**：场景快照中任意非空 `parent_id` 必须指向同快照内存在的另一对象，且沿 `parent_id` 链无环；不再限制父节点必须为 `group`。
2. **H2 有效可见性统一口径（级联显隐）**：任一对象的有效可见性定义为 `shown(o) = o.visible && (o.parent_id == null || shown(parent(o)))`。视口渲染、视口拾取、框选/全选/反选、表面吸附、自动取景、阴影预算、软阴影判定（`softShadowsIn`）、摆姿/面编辑守卫、离屏导出、渲染指纹与助手阴影状态**全部遵守同一 `shown(o)` 定义**。例外：通过某台摄像机视角观看或导出时，仅读该摄像机的世界变换与光学参数，不受其自身或祖先 `visible` 阻断（隐藏只影响视口中摄像机视锥图标的显示）。
3. **H3 删除与幸存保护**：
   - `remove_objects` 对任意父节点统一连同其全部后代一并删除（与既有规则一致）。
   - `replace_objects`（用于模型合并与撤回）绝不静默级联删除未列出的后代：执行完可选的幸存子物件重挂（`moves`）后，若仍有未删除对象指向被删父节点，整批拒绝。
4. **M1 静态合并边界（遵守 I2）**：几何合并只在浏览器端完成，服务端不解析或拼装几何，只校验 GLB 子集与 manifest。合并仅接受 `primitive` 与非蒙皮的 `model_instance`（选中 `group` 时递归展开其子树）；凡选区子树混入骨骼蒙皮模型、灯光、摄像机、体积物件、**隐藏物件**或含关键帧动画通道的对象，或任一幸存子物件重挂到合并模型下会触发尺度越界/剪切畸变，前端在烘焙前直接阻止并提示具体原因。
5. **A1 组合复制与分叉隔离（严守 I1 / I4 / I7）**：
   - 组合资产存入时直接通过 `creative_content_revision_refs` 持有其引用的不可变模型修订（`role = 'assembly_model'`）和贴图修订（`role = 'texture'`），不复制 GLB 或图片字节，也不生成无资产归属的影子模型内容；内置模型（`model.builtin`）按清单校验、不进引用表。
   - `isLibraryOwned` 判定扩展为：内容下存在携带 `materials` 的修订，**或**存在被任一 `state <> 'deleted'` 修订以 `role = 'assembly_model'` 持有的修订。为消除 PostgreSQL `READ COMMITTED` 下的 TOCTOU 竞态，`writeModel` 在 `base != ""` 时**必须先对 `creative_contents(id = base)` 加 `FOR UPDATE` 行锁，持锁后再判 `isLibraryOwned`**；命中则清空 `base` 新建内容分叉，确保资产库与场景永不共享内容演进历史。
6. **A2 账号隔离与画布隔离（严守 I8）**：组合资产与合并模型全程受 `account_id` 隔离；组合资产不能放入 2D 画布（无 `core.assembly` 节点），不能被画布填充或选作图片参考。

## 架构设计

以下仅描述相对 `.lti/contracts/architecture.md`「场景模块」的跨模块增量职责与依赖方向（不改变既有单向依赖，严守 `creativescene` 不 import `gin`、`creativelibrary` 不 import `creativescene`、`creativecanvas` 不 import `creativescene`）：

```mermaid
flowchart LR
  subgraph FE[前端]
    SE["creative-scene<br/>大纲/级联显隐 · 模型合并合烘<br/>组合入库/拖放解包 · AssemblyPreview(懒加载)"]
    CC["creative-canvas<br/>SaveModelDialog(支持assembly)<br/>资产库「组合」分支 · 画布拦截"]
  end
  subgraph BE[后端]
    HTTP["platform/httpapi<br/>POST /creative/assets/from-scene-assembly"]
    AG["creativeagent<br/>search_assets / read_asset(assembly)<br/>edit_scene(任意parent_id + place_assembly)"]
    SC["creativescene<br/>任意父子校验 · replace_objects · commit_model(merged)<br/>SaveAssemblyToLibrary · ResolveAssemblyModels"]
    LIB["creativelibrary<br/>kind=assembly 白名单/查重/摘要"]
    CT["creativecontent<br/>Payload.Assembly · WriteAssemblyAndRetain<br/>HoldAssemblyRefs(assembly_model+texture)"]
    MD["creativemedia<br/>unheldMediaRevision(+assembly)<br/>AgentImage(+assembly thumbnail)"]
    CV["creativecanvas<br/>kindMismatch(+assembly 拒绝提示)"]
  end
  SE --> CC
  SE -->|commands: replace_objects / add_objects| HTTP --> SC
  CC -->|from-scene-assembly| HTTP --> SC
  AG --> SC & LIB & MD
  SC --> CT & LIB
  LIB --> CT
```

### 各模块增量职责

- **`backend/internal/creativescene`**：
  - M1：放开 `validateTree`、`reparent_objects`、`restore.go`（直接去掉 `KindGroup` 限制）、`jobs.go`、`agent_objects.go` 的 `parent_id` 限制；为 `Generator` 新增 `Merged()` / `Static()`（`Imported() || Merged()`），统一替换 `models.go:MarshalJSON`、`jobs.go`、`agent.go:read_scene` 的 `.Imported()` 硬编码分支；更新 `Fingerprint` 保留 `p.Objects` 中所有对象的非几何祖先并写入有效可见性；在 `ops.go` / `ops_model.go` / `images.go` / `agent.go` / `pose.go` 新增 `replace_objects`（复用 `add_objects` 完整校验，纳入 `opImageUses`、`verifyExisting`、`opsNotForTheAssistant`、`conflictField`）与 `commit_model` 的 `language = "merged"` 分支。
  - M2：新增 `SaveAssemblyToLibrary`（`POST /creative/assets/from-scene-assembly` 用例编排，先查 `expected_units["objects"]` 避免 409 误报 400）；`ops_model.go:writeModel` 持 `creative_contents` 行锁后判定扩展版 `isLibraryOwned`；在 `EditInput` 新增 `ReadableAssembly` 回调（保持不读 run/consent 表的模块边界），将 `place_assembly` 列入 `opsOnTheObjectList` 并在 `fillBuiltinMaterials`/`resolveSlots` 之后展开为标准 `add_objects`。
- **`backend/internal/creativecontent`**：
  - M1：`model_facts.go` 增加 `Static()` / `Merged` / `Merge` 识别，对合并模型输出 `merged: true` 及可选 `source_count`。
  - M2：新增 `AssemblyKind = "assembly"`（列入 `restrictedKinds` 与 `hasObjects`，**不列入** `mediaPublishable`）；新增 `Payload.Assembly`（`json.RawMessage`，上限 512 KiB）、`WriteAssemblyAndRetain`（复用 `pose.go:IsPoseThumbnail` 同款 256×256 PNG 校验）与 `HoldAssemblyRefs`（写 `creative_content_revision_refs` 的 `assembly_model` 与 `texture` 角色）；`Preview` 在列表页裁剪 `Payload.Assembly.Objects`（防 100 条×512 KiB 响应膨胀）；新增 `AssemblyFactsOf` 供 `creativelibrary` 与 `creativeagent` 共用。
- **`backend/internal/creativelibrary`**：
  - M2：`assetKinds` 与类型白名单加 `assembly`；新增 `FindAssemblyAssetsInTx(contentHash)` 配合 `firstUsable`（逐项复核组合及内部模型/贴图仍可展示后跳过不可用副本）；`discovery.go` 对 `assembly` 输出 `assembly` 要点（不输出缩略图宽高）；**仅**在单资产详情读取（`GET /creative/assets/{id}`）经 `creativecontent` 批量补齐无代码的 `assembly_models` 摘要映射（单项不可用时标 `usable: false`，不整接口报错），列表接口不返回 `assembly_models` 与 `objects`。
- **`backend/internal/creativemedia`**：
  - M2：`unheldMediaRevision` 加入 `'assembly'`；`gc.go:216` 墓碑化修订时删除 `holder_revision_id=$2` 的**全部**引用行（去掉 `AND role='character'` 硬编码）；`AgentImage` 增加 `assembly` 分支取 `thumbnail` 角色 PNG。
- **`backend/internal/creativecanvas`**：
  - M2：`graph_commands.go:kindMismatch` 增加 `assembly` 提示「组合资产只能放进 3D 场景，请用 edit_scene 的 place_assembly 放入」。
- **`backend/internal/creativeagent`**：
  - M1：更新内置助手 `edit_scene` / `write_model` 关于 `parent_id` 支持任意场景对象的工具说明与校验。
  - M2：`read_asset`、`resolveReference`、`context.go:withoutThumbnail` 与 `external_read.go` 增加 `assembly` 分支（内置与外部只读 MCP 均返回概要清单 + 缩略图，不满足看图/同意或预算裁剪时保留正文仅标 `thumbnail_omitted`）；内置助手 `edit_scene` 新增 `place_assembly` 并注入 `ReadableAssembly` 回调（外部 MCP 的 `edit_scene` 写入由并行活动 Epic `creative-mcp-server` C2 接入后自动继承）。
- **前端 `frontend/src/creative-scene/` 与 `frontend/src/creative-canvas/`**：
  - M1：将 `shownIn` 级联可见性统一落地到 `SceneObjects`、`Viewport`（`canPick`/`objectAt`/`snapAt`/`centrePoint`/`finishBox`）、`input/selection.ts`（`pickable`/`selectAll`/`invertSelection`）、`host/framing.ts`（`sceneBounds`）、`render/engines.ts`（`softShadowsIn`）、`SceneEditor`（摆姿可见性守卫）与 `Outliner` 继承隐藏态；放开 `grouping.ts`、`Outliner.tsx`、`state/sync.ts:rebaseAdds` 与 `state/apply.ts:applyPatch` 的任意父级支持并在 `rebaseReparent`/`refitReparent` 补无环校验；新增 `merge/` 纯模块执行多几何合烘、全量预算与幸存子物件预检，并在 `state/apply.ts`、`intents.ts`、`sync.ts`、`undo.ts` 完整接入 `replace_objects` 及其对称撤销/重做与 `rebaseReplace`。
  - M2：新增组合入库目标校验与缩略图渲染；扩展 `SaveModelDialog` 支持 `assembly`；资产库全站及 `AssetPanel` 新增「组合」分类；在 `creative-scene/preview/` 懒加载 `AssemblyPreview`（严守不把 three.js 拉进画布/资产库主包边界）；场景视口支持拖入组合包围盒虚影、表面吸附并经 `add_objects` 解包落景。

## 技术选型

| 选择 | 采用 | 理由与适用边界 |
|---|---|---|
| 多模型几何合并引擎 | 复用前端已有 `three`（`BufferGeometry` 变换烘焙）+ `GLTFExporter` + `parseModelGLB` | 零新增依赖；产物天然符合现有 GLB 静态子集与 worker 校验（I2）；不处理拓扑布尔，聚焦 Mesh Join |
| 级联显隐求值 | 复用两端已有的 `shownIn(objects)` 纯函数（`creativescene/shadows.go` 与 `creative-scene/objects/shadowBudget.ts`） | 两端算法已完全一致且已有测试，提升为统一单一事实源，消除此前阴影与渲染口径分裂 |
| 多引用 GC 保护 | 复用 `creative_content_revision_refs` 表，放宽 `role` CHECK 增加 `'assembly_model'` | `creativereference.LiveOwnerCondition` 已按该表全量判定存活，不改 GC SQL 主逻辑即可同时保护模型与贴图 |
| 组合资产查重键 | 组合规范化载荷的 SHA-256（`assembly.content_hash`） | 组合载荷最大 512 KiB，逐条 jsonb 深度比对成本过高；写入时算规范化哈希，查重退化为常量级字符串比对 |
| 组合 3D 预览 | `MediaViewer` 懒加载 `creative-scene/preview/AssemblyPreview.tsx`，复用独立 LRU `ModelCache` | 复用既有按需加载边界，确保画布页与资产库页首屏零 three.js 负担 |

## 关键机制

### 1. 任意父子层级、级联显隐与渲染指纹兼容（M1）

- **任意父级、前端 rebase 破环与 `restore_units` 简化**：
  - `validateTree` 仅校验 `parent_id` 存在且整棵树无环，去掉 `Kind == KindGroup` 限制。
  - `restore.go:resolveTree` 只需移除 `&& final[i].Kind == KindGroup`：由于 `added`（`!inCur && inOld`）与 `kept`（`inCur`）两集合严格不交且各自沿来源快照向上查找，放开 `KindGroup` 后数学上仍保证无环，无需额外破环逻辑。
  - 前端 `state/sync.ts:rebaseAdds`、`state/apply.ts:applyPatch` 与 `grouping.ts:rebaseReparent`/`refitReparent` 均去掉 `kind === 'group'` 硬编码；其中 `rebaseReparent`/`refitReparent` 必须增加并发成环检测（防止两协作者并发 `A→B` 与 `B→A` 自动 rebase 成环），成环时返回 `null` 回退冲突确认。
- **级联显隐与渲染指纹零误报策略**：
  - `SceneObjects.tsx` 将 `visible={o.visible}` 移至包含子树的外层 `<group name={o.id}>`；并将 `shownIn(objects)` 统一覆盖到全部视口与导出入口：`Viewport.tsx`（`canPick`/`objectAt`/`snapAt`/`centrePoint`/`finishBox`）、`input/selection.ts`（`pickable`/`selectAll`/`invertSelection`）、`host/framing.ts`（`sceneBounds`）、`render/engines.ts`（`softShadowsIn`）、`SceneEditor.tsx`（摆姿可见性守卫）与 `Outliner.tsx` 继承隐藏态。
  - `Fingerprint(s, cameraID, pass)` 两项精确增强：
    1. **非几何父节点祖先保留**：当某对象（如另一台 `camera != cameraID`，或非 `lit` 通道下的 `light`/`volume`）是**当前 pass 保留在 `p.Objects` 中的任一对象**（包括 `cameraID`、全部 `primitive`/`model_instance`/`group`，即使空组或隐藏物件正被景深 `focus_object_id` 引用；以及 `lit` 下的 `light`/`volume`）的祖先时，不将其 `continue` 跳过，而是剥离其自身在该 pass 不绘制的内容字段（`Camera`/`Light`/`Volume`/`MaterialSlots`），仅保留 `{ID, Kind, ParentID, Transform, Visible}` 参与哈希；无此类后代时照旧跳过。**不含非 `group` 父节点的存量场景指纹字节级不变**。
    2. **有效可见性写入**：对参与哈希的**非当前摄像机**对象（`!(o.Kind == KindCamera && o.ID == cameraID)`），若其自身 `Visible == true` 但 `shownIn(s.Objects)(o.ID) == false`，将其哈希副本的 `Visible` 置为 `false`（隐藏祖先不阻断通过当前 `cameraID` 渲染，避免误标过时）。存量正常场景零误报，原本存在「隐藏组内藏可见物件」的场景准确触发一次「场景已更新」。
- **锁定（`locked`）的层级传播（待 M1 局部细化）**：
  - 推荐与 `visible` 保持一致：父节点锁定时，子物件在视口不可拾取/不可变换，大纲呈现继承锁定态；可在 M1 设计中核对对多选解锁与助手修改的影响（助手始终不受前端 `locked` 拦截，沿用既有约定）。

### 2. 场景多模型原地合并（M1）

```mermaid
sequenceDiagram
  participant U as 摄影师
  participant E as SceneEditor
  participant B as merge/ 合烘管线
  participant W as Media Worker(暂存)
  participant S as creativescene(commands)
  U->>E: 选中多几何/编组 → 执行「合并模型」
  E->>E: 前置校验（无蒙皮/灯光/相机/体积/隐藏/动画关键帧 + 幸存子物件重挂可行性）
  E->>B: 展开源几何 + 原点/变换/flipWinding + 拆面槽与槽位消歧 → GLB + inspect 预检 + 缩略图
  B->>W: 暂存上传 GLB (kind=model) & PNG (kind=image)
  W-->>E: 校验就绪（glb_upload_id, thumbnail_upload_id）
  E->>S: 单批 commands: commit_model(merged) + replace_objects(add, moves?, remove)
  S-->>E: 单修订 N+1 + models{ref}
  Note over E: 写入撤销栈 Step.ops：undo = 对称 replace_objects；redo = 去 commit_model 且已解 ref 的单条 replace_objects
```

- **几何与材质槽合并规则**：
  - 源几何收集与前置拦截：展开选区（选中 `group` 递归展开其子树，选中非 `group` 仅含自身，避免同选父子网格时误将子网格当未选幸存子物件）；凡子树中任一对象是蒙皮模型（`manifest.skeleton` 或内置素体）、`light`、`camera`、`volume`、**隐藏或有效锁定对象**，或任一参与对象及幸存子物件带有关键帧通道（`animation` 非空），立即拒绝并列出具体原因；同时在烘焙前对全部需要重挂的幸存子物件执行正交无剪切校验与缩放区间 `[0.001, 1000]` 检查，并经 `session.baseline` 冻结参与对象与幸存子物件的单元版本，防止异步烘焙期间并发修改被静默覆盖。
  - 原点（Pivot）、变换烘焙与预算检查：默认取合并包围盒**底面中心** `[cx, minY, cz]`（`mount = "floor"`，可选切换「沿用活动物件原点」）。源网格烘焙相对变换时，对负行列式（镜像缩放）子网格执行 `flipWinding` 修正三角形绕序（法线由 `applyMatrix4` 经逆转置矩阵变换）；面分配（`primitive.faces`/`model.faces`）按既有拆槽逻辑拆分为对应子网格并继承 `origin` 外观；仅在 `hint` 为非空字符串时写入 `material.userData.hint`（避免导出 `null` 触发 `inspect` 拒绝）；混合有/无 UV 网格时明确提示（合并 GLB `manifest.uv` 依 GLB 规则判为 `false` 时 UV 贴图槽回落三平面映射）；上传前先调用 `sandbox/inspect.ts` 完整预检（三角形 ≤ 200 万、字节 ≤ 200 MiB、节点 ≤ 10000、槽位 ≤ 32）。
  - 材质槽合并与消歧：每个源物件每个有效分片按实际渲染外观判等——**有显式 `material_slots` 分配时**按规范化显式材质判等（消除同材质基础体与模型被拆成两槽），**无显式分配时**按 `(effectiveHint, 规范化默认常量)` 判等，同外观复用同一槽位；不同外观但源槽位名冲突时截断并附加序号消歧，严格保证结果 ≤ 64 字符且不与全量已占用槽位名冲突。
  - 幸存子物件保护：被合并对象下挂有未选中的幸存子物件（如挂在桌子下的台灯灯光）时，经 `replace_objects.moves` 重挂到新合并物件下并保持世界位置。
- **原子提交、安全校验与对称撤销重做**：
  - 后端：`replace_objects` 单批仅触达 `objects` 一次，按「加新对象 → 重挂幸存子物件 → 删旧对象并核验无孤儿引用」原子落盘；同时纳入 `opImageUses`（贴图权检与 64 图上限）、`verifyExisting`（排序模型锁序）、`opsNotForTheAssistant`（禁止助手调用）与 `pose.go:conflictField`。
  - 前端：`apply.ts:withModelRevisions`、`intents.ts:mapModelIDs`、`sync.ts:withUsedRefs` 均支持 `replace_objects`；`undo.ts` 将 `Step.ops` 扩展为 `ReparentOp | ReplaceObjectsOp`——确认合并批后提取已把 `{ref}` 解析为真实 `content_revision_id`、且去掉 `commit_model` 的单条 `replace_objects` 作为 `redo`，对称 `replace_objects` 作为 `undo`，并补 `rebaseReplace` 处理 `objects` 修订前移后的顺序冲突与存在性检查，确保 `Cmd+Z` / `Cmd+Shift+Z` 一步无损还原且无需重新烘焙。

### 3. 组合资产入库、多引用 GC 与 I7 分叉隔离（M2）

```
SaveAssemblyToLibrary(cmd)       // operation key "library.create_asset_from_scene_assembly"
  Validate（锁外）:
    document_id、object_ids(1..500)、expected_units["objects"] 非空、bounds 有限、thumbnail_upload_id 非空、target 合法
  Apply(tx):
    1. creativelibrary.ValidateImportTargetInTx(tx, target)      // 锁资产库根
    2. head := ReadHeadInTx(tx, document_id, "scene")            // 只读场景快照，不锁场景行
       不存在→404；在回收站→409 creative_state_conflict
    3. 先核对 expected_units["objects"] == cur.UnitRevs["objects"]，不符立即返回 409 conflict
    4. 展开 topmost(object_ids) 及其全部后代，校验总数 1..500 且无缺失对象
    5. 核对 expected_units 覆盖每个展开对象的 placement 与 content 单元，缺漏→400，版本不符→409 conflict
    6. 按 ID 升序校验去重模型修订（≤300，builtin 走内置清单校验不进引用表；其余 usableModel 锁并核验）与贴图修订（≤64，verifyImages）
    7. 归一化子树快照：单选 group 仅在「有≥1子项、visible=true、locked=false 且子项相对 origin 可无剪切合法分解为 TRS」时拆壳，否则保留为唯一顶层；清理外部 focus_object_id、去 animation、规范化 DFS 序/浮点量化/w≥0 四元数并算 content_hash
    8. hits := creativelibrary.FindAssemblyAssetsInTx(tx, content_hash) → firstUsable（复核组合及内部模型/贴图仍可展示）
       命中 → SaveRevisionInTx(tx, reused, target) → 200 (reused=true，不消费缩略图上传)
    9. thumb := lockStaged(tx, thumbnail_upload_id, "image")，复用 IsPoseThumbnail 规则强校 256×256 PNG
   10. WriteAssemblyAndRetain(tx, draft, [thumbnail], retain:
         a) HoldAssemblyRefs(tx, asmRev.ID, modelRevIDs, textureRevIDs)  // role='assembly_model' & 'texture'
         b) CreateFromRevisionInTx(tx, asmRev, target))
       ConsumeForAsset(tx, thumb, asset.ID) → 201 (reused=false)
```

- **锁序与无死锁**：资产库根 → 场景（只读）→ 来源模型修订（按 ID 升序）→ 贴图校验 → 暂存上传行 → 新内容/引用/资产行，与既有 `SaveModelToLibrary` / `writeModel` 锁序兼容无死锁。
- **墓碑 GC 与多轮回收**：
  - 现有媒体 GC 对内容修订采用逻辑墓碑（`UPDATE creative_content_revisions SET state='deleted'`，不物理删除行，外键 `ON DELETE CASCADE` 不会触发）。因此 M2 同步放宽 `creativemedia/gc.go:216`：墓碑化任意修订时删除其 `holder_revision_id = $2` 的**全部**引用行（去掉 `AND role='character'` 限定），同时 `LiveOwnerCondition` 与 `isLibraryOwned` 均带 `h.state <> 'deleted'` 作为双重防线。
  - 组合资产存活时，`asmRev` 经 `creative_content_revision_refs` 持有所有内部 `model`（`assembly_model`）与 `image`（`texture`），来源场景彻底删除后仍受保护。组合资产彻底删除后，第 1 轮 GC 墓碑化 `asmRev` 并清理其引用行；第 2 轮回收失去持有方的模型与贴图；若内部模型本身是带贴图的库副本/导入模型，第 3 轮再回收其下级贴图（最多 3 轮）。
- **持锁 `isLibraryOwned` 消除 TOCTOU（I4 / I7）**：
  - `creativescene/ops_model.go:writeModel` 在 `base != ""` 时先对 `creative_contents(id = base)` 执行 `FOR UPDATE` 行锁，持锁后再查 `isLibraryOwned`（检查 `payload->'model' ? 'materials'` **或** `EXISTS (SELECT 1 FROM creative_content_revision_refs r JOIN creative_content_revisions m ... JOIN creative_content_revisions h ... WHERE m.content_id=$2 AND r.role='assembly_model' AND h.state<>'deleted')`）；为真则置空 `base` 走新建分叉。序列化了并发 `SaveAssemblyToLibrary` 与 `commit_model`/`derive_model`，杜绝共享 `content_id`。

### 4. 组合资产 3D 预览、解包放置与 AI 助手 `place_assembly`（M2）

- **前端解包放置（保持乐观 outbox）**：
  - 列表接口 `GET /creative/assets` 经 `creativecontent.Preview` 裁剪 `assembly.objects`（只带轻量要点），避免列表载荷膨胀；打开查看浮窗或拖入放置时调 `GET /creative/assets/{id}` 拿到完整 `assembly` 与无代码的 `assembly_models` 摘要映射（单项撤销权时标 `usable: false`）。
  - 编辑器按拖放命中点与 `assembly.mount`/`bounds` 算吸附变换，生成全新 `sobj_…` ID 并重映射内部 `parent_local_id`/`focus_local_id`，登记 `modelCache.remember`，提交单条标准 **`add_objects`**（根 `group` + 完整子树，单修订、`Cmd+Z` 即 `remove_objects([rootID])`）。
- **AI 助手一键放置（内置 `edit_scene` 的 `place_assembly`）**：
  - 内置助手在 `edit_scene` 中传 `{op: "place_assembly", assembly_revision_id, name?, parent_id?, order?, transform? / yaw_deg? / look_at?}`；`place_assembly` 列入 `opsOnTheObjectList`（同批互斥）。
  - `EditInput` 新增 `ReadableAssembly` 回调由 `creativeagent` 注入，单次校验组合资产可读性与可用性；展开顺序严格位于 `fillBuiltinMaterials`/`resolveSlots` **之后**（保留组合内内置素体的原始材质槽配置），先按目标位置/朝向求值根变换，再展开为单条标准 `add_objects` 进入 `Touched`/`checkBaseline` 与上限检查（物件 ≤ 2000、模型修订 ≤ 300、摄像机 ≤ 32、体积 ≤ 8、去重贴图 ≤ 64）。
  - 外部 MCP 本期同步暴露只读 `search_assets(kind="assembly")` 与 `read_asset(assembly)`（补齐 `external_read.go` 与 `context.go:withoutThumbnail`），待并行 Epic `creative-mcp-server` C2 开放外部 `edit_scene` 后自动继承 `place_assembly`。

## 接口设计

全部新增与扩展契约定义在 `contracts.md`，本 Epic 不破坏任何存量请求：

- **M1**：`api: ADD 场景原子替换与合并模型命令`（扩展 `POST /creative/documents/{id}/commands` 的 `reparent_objects`、`commit_model` 与新增 `replace_objects`，同步更新 `api/openapi.yaml` 并提交 `make generate` 生成物）。
- **M2**：`api: ADD 组合存入资产库`（新增 `POST /api/v1/creative/assets/from-scene-assembly` 及资产详情 `assembly_models` 字段）与 `api: ADD 助手组合资产读取与放置`（`search_assets` / `read_asset` / `edit_scene(place_assembly)`；因工具说明与 schema 变化改变检查点指纹，按 `docs/dev/agent-skills-tools.md` 排空后升级）。

## 数据与存储设计

- **M1（无 DB 迁移）**：场景快照 `schema_version` 保持为 1，仅放宽 `parent_id` 校验并新增 `model.generator.language = "merged"` 与可选 `model.merge`。回滚到旧后端时，若快照已含非 `group` 父级或 `merged` 模型则旧后端读取/校验失败，适用既定的前向修复策略，前后端同版本上线。
- **M2（1 个 DB 迁移，接当前最新迁移号如 `0090_creative_assembly_assets.{up,down}.sql`）**：
  - `creative_contents_kind_check` 与 `creative_assets_kind_check` 追加 `'assembly'`；
  - `creative_content_revision_refs_role_check` 追加 `'assembly_model'`；
  - `down` 迁移遵循既有守卫：若任一表已存在 `kind = 'assembly'` 或 `role = 'assembly_model'` 记录则 `RAISE EXCEPTION` 拒绝回滚（前向修复），空数据时完整回滚至 0087/0082 约束，并登记进回滚链与所有迁移测试标签列表。
  - 约束分工：账号隔离、`kind` CHECK、`role` CHECK、外键与级联删除由数据库强制；无环父子、物件上限（500）、模型/贴图可用性、256×256 PNG 缩略图与 `content_hash` 由应用层强制。

## 验证与交付

- **共享不变量组合验证**：
  - H1 / H2：后端 `validateTree`、`restore_units`、非几何父节点渲染指纹回归测试（覆盖存量场景零误报 + 异常隐藏组精准失效 + 道具/空对焦目标挂相机或灯光失效）；前端 `shownIn` 在渲染、拾取、框选、软阴影判定、阴影预算、导出的一致性单测与 e2e，以及 `rebaseReparent` 并发防环单测。
  - M1 合并：前端合并纯函数测试（基础体 + 代码模型 + 导入模型 + 面分配拆槽 + 三元组槽位判等与 64 字符防撞消歧 + `flipWinding` + `inspect` 全预算 + 隐藏/蒙皮/非几何/动画/幸存子物件剪切越界前置拒绝）；后端 `commit_model(merged)` + `replace_objects` 原子性、贴图权限校验（`opImageUses`）、幸存子物件保护与助手拦截测试；端到端「合并 → 存模型库 → `Cmd+Z` 撤回 → `Cmd+Shift+Z` 重做」e2e。
  - A1 / A2 组合资产：store 迁移升级/回滚与跨账号隔离测试；GC 守卫测试（`projection_roles_test.go`）与最多 3 轮墓碑 GC 集成测试（删场景后组合仍活、删组合后引用行被清且内部模型/下级贴图逐轮回收）；持锁 `isLibraryOwned` 并发竞态与分叉测试；单选 `group` 拆壳/保壳（空组、非均匀缩放剪切、隐藏组）与 `expected_units["objects"]` 先判 409 测试；画布拒绝组合资产测试；列表响应不膨胀与资产库/画布页未打开组合浮窗前不加载 three.js 的 e2e 断言；内置助手 `search_assets` / `read_asset` / `place_assembly`（含 `withoutThumbnail` 降级）与外部 MCP 只读及上下文预算回归测试。
- **上线顺序**：
  - M1：前后端同版本上线（worker 无需改动，GLB 静态子集未变）。
  - M2：先升级 `creative-worker`（纳入 `assembly` 到 `unheldMediaRevision` 且墓碑回收清理全部角色引用行）与执行数据库迁移，再发布后端与前端；工具说明变更按排空后升级执行。

## 未决事项

| # | 问题 / 假设 | 影响子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| 1 | `locked` 是否与 `visible` 同样级联到子树（及大纲多选解锁交互） | M1 | M1 design 核对 `Viewport` / `SceneEditor` 变换锁定链路并定稿 | M1 design |
| 2 | 「向上选父级」快捷键与现有 Blender 键位表是否冲突（如 `[` / `Shift+Up`） | M1 | M1 design 对照 `frontend/src/creative-scene/input/keymap.ts` 确认无冲突键位 | M1 design |
| 3 | 纯灯光/相机等无几何组合资产的默认原点高度规则（保持距地面高度 `y=0` vs 质心 `minY`）与缩略图视觉表现 | M2 | M2 design 与前端预览原型确认（推荐无几何组合取 `[cx, 0, cz]` 以保留灯架高度，缩略图绘制灯光/相机标志） | M2 design |
| 4 | 资产详情读取 `assembly_models` 中单个不可用/已撤权模型的卡片降级文案与 3D 预览占位形态 | M2 | M2 design 与前端预览原型确认（已锁定仅由 `GET /creative/assets/{id}` 返回，单项标 `usable: false` 不整接口报错） | M2 design |
| 5 | 组合资产单份快照的物件数上限（初定 500）与单批贴图校验性能 | M2 | M2 集成测试实测 200+ 物件组合入库与解包时延后确认 | M2 apply / verify |
