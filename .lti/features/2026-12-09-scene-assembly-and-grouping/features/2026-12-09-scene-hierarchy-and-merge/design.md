# Change 详细设计：M1 场景任意父子层级与多模型原地合并

## 继承的设计

- **父 Epic**：`scene-assembly-and-grouping`（基线 v1 及待随本批确认的 3 处精度修补草稿 v2，详见父目录 `proposal.md`、`design.md`、`contracts.md`、`roadmap.md` 与 `discovery/brainstorm.md`）。
- **已绑定适用条目**：`design:领域模型与业务规则`、`design:架构设计`、`design:技术选型`、`design:关键机制`、`design:验证与交付`，以及本子项完整交付的 3 条目标契约：`glossary:编组与父子层级`、`data:场景任意父子层级与合并模型`、`api:场景原子替换与合并模型命令`。
- **承接边界**：本子项落地全部 **H1 / H2 / H3 / M1** 共享不变量与前后端实现，**不触及**数据库迁移、资产库新类型 `assembly`、GC 引用表扩展与助手 `place_assembly`（均留给 M2 `scene-assembly-library`）。
- **项目约定**：沿用 `.lti/contracts/architecture.md`「场景模块」单向依赖（`creativescene` 不 import `gin`）、`AGENTS.md` 分层验证门禁与 `creative-scene` 前端无 React 依赖的纯状态/几何分层。

## 领域模型与业务规则

本子项完全落在既有 `creativescene`、`creativecontent`、`creativeagent` 与前端 `creative-scene` 领域内，不引入新聚合或数据库表，仅明确以下局部行为与类型扩展：

1. **有效可见性与有效锁定（前端统一派生函数）**：
   - 沿用并导出 `shownIn(objects)`（`objects/shadowBudget.ts`），新增对称纯函数 `lockedIn(objects): (id: string) => boolean`（定义为 `o.locked || (o.parent_id != null && locked(o.parent_id))`，带深度护栏防畸形环）。
   - `input/selection.ts:pickable` 扩展为同时检查 `shown(o.id) && !locked(o.id)`；`selectAll`、`invertSelection` 均基于已求值场景（`shown.objects`）经由有效状态过滤。
   - **摄像机视角例外**：透过某摄像机观看或导出时仅读该摄像机世界矩阵与光学参数，不受其自身或祖先 `visible` 阻断；但摄像机视锥图标（`CameraFrustum`）受 `visible` 级联隐藏。
2. **合并模型后端内部类型（`creativescene/models.go`、`agent.go`、`creativecontent/model_facts.go`）**：
   - `creativescene/models.go` 新增常量 `languageMerged = "merged"` 与方法 `(g Generator) Merged() bool`、`(g Generator) Static() bool`（`g.Imported() || g.Merged()`）。
   - 新增结构体 `ModelMerge{ SourceCount int \`json:"source_count"\` }`，挂在 `ModelPayload.Merge *ModelMerge \`json:"merge,omitempty"\``、`modelView.Merge *ModelMerge \`json:"merge,omitempty"\``（供 `GET /creative/documents/{id}` 返回，刷新场景不丢件数）与 `commitModelOp.Merge *ModelMerge \`json:"merge,omitempty"\``。
   - `creativescene/agent.go` 的 `ModelView` 新增 `Merged bool \`json:"merged,omitempty"\`` 与 `SourceCount int \`json:"source_count,omitempty"\``。
   - `creativecontent/model_facts.go` 的 `ModelFacts` 与 `ModelBrief` 均新增 `Merged bool \`json:"merged,omitempty"\`` 与 `SourceCount int \`json:"source_count,omitempty"\``（`omitempty` 保证非合并模型序列化零变化），且 `ModelFactsOf` 对 `imported` 与 `merged` 均初始化空 `ParamsSchema`/`Params` map（不输出 `null`），`Brief()` 透传 `Merged` 与 `SourceCount`。
3. **前端 `ReplaceObjectsOp` 与撤销步骤类型**：
   - `api.ts` 保持 `ModelGenerator = components['schemas']['CreativeModelGeneratorInput']`（代码模型输入对象）不变，新增 `MergedModelGenerator = components['schemas']['CreativeModelMergedGenerator']` 与 `ModelMerge = components['schemas']['CreativeModelMerge']`，将 `CreativeSceneReplaceObjects` 接入 `WireOp`。
   - `state/intents.ts` 的 `Intent.inverse` 扩展为 `ReparentOp | ReplaceObjectsOp`；`state/undo.ts` 的 `Step.ops` 扩展为 `{ undo: ReparentOp; redo: ReparentOp } | { undo: ReplaceObjectsOp; redo: ReplaceObjectsOp }`。

## 模块职责与协作

### 后端流程（`creativescene` / `creativecontent` / `creativeagent`）

```
POST /creative/documents/{id}/commands
  ├─ decodeOp (ops.go)
  │    ├─ commit_model: 先按 raw JSON language 分派校验（three-module 走原 decodeInput 必填检查；merged 仅允 {language,mount} 两键）
  │    └─ replace_objects: 与 add_objects 共用 decodeAddedObjects（validateObject / writeSlots / pose / lookupChannel）；moves 允许 0..maxObjects
  ├─ opEnv.verifyExisting(ops)   ← 纳入 replaceObjectsOp.AddObjects 模型排序加锁
  ├─ verifyImages(opImageUses)   ← 纳入 replaceObjectsOp.AddObjects 贴图鉴权与 64 图上限
  ├─ op.touched → 单次触达 objects；强制 AddObjects / RemoveObjectIDs / Moves 与批前 byID 合规不相交
  ├─ op.apply:
  │    commit_model(merged) → 拒 base_content_id/skeleton → 校验 merge.source_count∈[2,2000] → WriteModelAndRetain
  │    replace_objects      → 复用 addOneObject(含 focus 记录与 {ref} 解析) → moves → 删旧并核验无孤儿
  └─ validateScene → validateTree(任意 parent_id 无环) + checkFocusTargets + pose.conflictField(含 replace_objects)
```

- **渲染指纹（`creativescene/fingerprint.go`）**：两遍扫描保留 `p.Objects` 全部对象的非几何祖先结构字段，并对**非当前摄像机**对象写入有效可见性。
- **助手工具与校验（`creativescene/agent.go`、`agent_objects.go`、`jobs.go`、`creativeagent/scene_tools.go`）**：
  - `opsNotForTheAssistant` 新增 `"replace_objects": "合并模型请由用户在编辑器中执行"`；
  - `jobs.go` 去掉 `addTarget` 的 `KindGroup` 限制；`811` 行区分 `base.Imported()`（保留原提示）与 `base.Merged()`（提示「合并的模型没有代码，只能换材质、做面分配或重新生成」）；**同步在 `replaceTarget`（`898-909`）校验被替换对象的模型非 `Merged()`**，防止助手通过新代码 `target.replace` 绕过拦截污染合并模型历史链；
  - `agent.go:read_scene` 输出 `Merged`/`SourceCount` 且 `include_code` 判定改为 `!m.payload.Generator.Static()`；
  - `scene_tools.go` 更新 `reparent_objects` 与 `add_objects` 的 `parent_id` 描述为「任意场景物件 ID 或 null」，并补充合并模型 `merged: true` 说明（保持既有 `imported 为 true` 措辞不变，确保现有工具描述断言通过）。

### 前端层级与交互（`creative-scene/`）

- **渲染与拾取统一**：
  - `SceneObjects.tsx` 将 `visible={o.visible}` 上移至 `ObjectNode` 最外层 `<group name={o.id} visible={o.visible} ...>`，Three.js 渲染、`render/trace/collect.ts` 与 `render/volumes/state.ts:prepareVolumes` 自动遵守祖先级联可见性；
  - `render/pieces.ts:expandByPieces` 入口增加 `if (!object.visible) return bounds`，防止取景可见父物件时把其下隐藏子物件算入包围盒；
  - `Viewport.tsx`（`canPick`、`pickObjectForPoseDrop`、`snapAt`、`centrePoint`、`finishBox`、tweak 拖动与变换 `movable`）、`input/selection.ts`、`host/framing.ts`、`render/engines.ts:softShadowsIn`、`editing.ts:visibilityOp`（`hide-unselected` 排除所选物件的全部祖先与有效锁定物件）、`modes/modes.ts`、`faceEdit/state.ts`、`panels/Properties.tsx`（含 `CameraFields` 高度输入）与 `SceneEditor.tsx`（基于已求值 `shown.objects` 的 `livePoseTarget`、`poseSaveReason`、`isPoseEditCurrent`、`movable`、`cameraToView`、`frame-all`、`selectAll`/`invertSelection`、`duplicateAndMove`）全部统一按 `shownIn` 与 `lockedIn` 求值。
- **大纲、菜单与快捷键**：`Outliner.tsx` 所有行开放 `before`/`inside`/`after` 三段式拖放，渲染继承隐藏（`is-hidden-inherited`）与继承锁定（`is-locked-inherited`）视觉态；`SceneEditor.tsx:2944` 右键「设置父级」放开非 `group` 活动物件，右键「编辑代码」（`2915/2949`）与 `<ModelParams>`（`3316`）切至 `isStaticModel`；`grouping.ts` 放开 `parentToActive`、`canDrop`、`rebaseReparent` 的 `kind === 'group'` 限制并在 `rebaseReparent` 补防环检测；`keymap.ts` 新增 `select-parent`（`[`）与 `merge-models`（`⌘J` / `Ctrl+J`）。

### 前端多模型原地合并管线（新建 `frontend/src/creative-scene/merge/`）

| 文件 | 职责 | 依赖边界 |
|---|---|---|
| `merge/plan.ts` | 选区展开（`collectMergePlan`）、前置拦截、正交无剪切检查（`localUnderNoShear`）、原点/共同父级/幸存子物件 `moves` 与对称 `replace_objects`（正向 + `undo`）构造 | 纯函数（仅依赖 `three` 矩阵、`state/world.ts`、`models/cache.ts` 类型，无 DOM/GPU） |
| `merge/bake.ts` | 源基础体与模型拆面提取（含基础体 `origin`/`hint` 与模型 `manifestHints` 继承）、相对矩阵变换与负行列式 `flipWinding`、顶点属性解归一化（复用 `getComponent`）、分档外观判等槽位合并与 ≤ 64 字符防撞消歧、构造临时 `THREE.Group`（仅非空字符串写 `userData.hint`、无自发光保持 `emissiveIntensity = 1`）经 `GLTFExporter` 导出 + `sandbox/inspect` 全预算预检 + `library/thumbnail.ts:renderMaterialThumbnail` 出缩略图 | 复用 `builtins/geometry.ts`、`models/faces.ts`、`materials/resolve.ts`、`sandbox/inspect.ts`、`library/thumbnail.ts` |
| `merge/MergeDialog.tsx` | 轻量确认弹框（源件数/槽位数/幸存改挂数摘要、原点单选、名称输入、提交态/错误态） | 薄 React 组件，由 `SceneEditor.tsx` 挂载 |

## 关键机制

### 1. 选区展开、正交无剪切校验与 `session.baseline` 异步冻结（`merge/plan.ts` + `SceneEditor.tsx`）

1. **展开 `included` 集合**：遍历 `selected`——若 `o.kind === 'group'`，递归将其自身及全部后代加入 `included`；否则仅将 `o.id` 加入 `included`（不先做 `topmost`，避免父子网格同选时误将子网格当未选幸存子物件）。
2. **前置拦截（烘焙前快速失败，列出具体物件名）**：
   - `included` 含非几何对象（`light`/`camera`/`volume`）、隐藏对象（`!shown(o.id)`）、有效锁定对象（`locked(o.id)`）、内置模型（`o.model?.builtin`）、骨骼蒙皮模型（`summary?.manifest?.skeleton` 或 `parts?.skeleton`）、尚未加载完成/不可用的模型、或 `animation` 非空的物件 → 立即拒绝；
   - `sources = included.filter(o => o.kind !== 'group')` 须满足 `2 ≤ sources.length ≤ 2000`；
   - 幸存子物件 `survivors = objects.filter(o => !included.has(o.id) && o.parent_id != null && included.has(o.parent_id))` 中任一项 `animation` 非空 → 立即拒绝。
3. **原点、正交无剪切校验与目标父级**：
   - 复用 `sandbox/inspect.ts:512-518` 同款列向量正交性判定实现 `localUnderNoShear(parentWorld, world)`：在 `localUnder` 的位置/缩放区间 `[0.001, 1000]` 校验之外，额外检查 `local = inv(parentWorld) * world` 左上 3×3 三列两两满足 `|dot(c_i, c_j)| ≤ 1e-4 * |c_i| * |c_j|`，否则返回 `null`（真正识别剪切）。
   - **默认原点（`bottom-center`）**：由实际源几何世界顶点求整体包围盒，`pivotWorld = Matrix4.makeTranslation((minX+maxX)/2, minY, (minZ+maxZ)/2)`，`mount = "floor"`。
   - **可选原点（`active`）**：当 `active ∈ sources` 时可选；取活动物件世界矩阵的位置与旋转（单位缩放）；烘焙后局部包围盒 `|minY| ≤ 1e-3` 用 `mount = "floor"`，否则用 `"free"`。
   - **目标父级**：取 `topIncluded`（父级不在 `included` 中）的唯一共同存活父级 `common`；若 `common != null` 且 `localUnderNoShear(world(common), pivotWorld)` 成功则挂在 `common` 下，否则（含剪切）回落场景根 `parent_id = null`。
   - **幸存子物件预检**：对每个 `survivor` 校验 `localUnderNoShear(finalMergedWorld, world(survivor.id))`；任一失败在烘焙前拒绝并指名该子物件。
4. **异步冻结与失败清理（杜绝并发静默覆盖）**：
   - 确认合并后、启动烘焙前，调用 `const baseline = session.baseline(frozenUnits, frozenModels)`，冻结全部 `included` 对象的 `placement`/`content` 单元、全部 `survivors` 的 `placement` 单元以及源模型修订 ID；烘焙与上传期间禁用弹框重复提交并记录原始快照引用。
   - 上传完成后校验 `!frozen || frozen.broken` 且 `stillValid(session.state.view.scene.objects)`（所有源物件与幸存子物件仍在且未本地变动），再经 `session.edit([commitOp, replaceOp], label, { baseline: baseline.id, id: intentID, inverse })` 提交；`finally` 调用 `session.dropBaseline(baseline.id)`。
   - 任一步骤失败、用户取消或 `session.edit` 返回 `null` 时，立即调用 `discardCandidate` 清理已暂存的 GLB/PNG 上传并调用 `modelCache.unregister(placeholder)`。

### 2. 几何合烘、外观分档槽位合并与 GLB 合规导出（`merge/bake.ts`）

对每个 `o ∈ sources`，记相对矩阵 `M_rel = inv(pivotWorld) * world(o.id)`：
1. **源几何与面分配提取**：
   - `primitive`：用 `primitiveGeometry(o.primitive.builtin, o.primitive.params)` 生成基础几何，再调 `applyBuiltinFaces(geo, o.primitive.faces)` 拆片；按 `SceneObjects.tsx:212` 约定为每片显式补齐 `hint: p.assigned ? (faces?.hints?.[p.slot] ?? null) : null` 与 `origin: p.assigned ? { slot: 'main', hint: null } : undefined`。
   - `model_instance`：取 `modelCache` 已应用 `model.faces` 的 `ModelParts.meshes` 及 `summary.manifest.slots` 构造 `manifestHints` 映射；按 `materials/resolve.ts:110` 优先级 `manifestHints.get(slot) ?? part.hint` 解析分片及其 `origin` 的 `hint`。
   - 克隆分片 `BufferGeometry` 并 `applyMatrix4(M_rel)`（`applyMatrix4` 自动按逆转置法线矩阵变换法线）；若 `M_rel.determinant() < 0`，调用 `models/faces.ts:flipWinding(geo)` 修正三角形绕序；缺法线时 `computeVertexNormals()`；仅保留允许属性（`position`/`normal`/`uv`/`color`），用 `attribute.getComponent(i, c)` 转为非交错 `Float32BufferAttribute`（正确解归一化 `Uint8`/`Uint16` 顶点色，避免 255 倍过曝）。
   - *已知行为注明*：`ModelMesh.tsx:86` 渲染模型实例时统一 `doubleSided={true}` 与 `castShadow={true}`，因此合并 `plane@1`/`ground@1` 后这些平面在新静态模型中会参与投射阴影（与原平面基础体不同，属静态单模型统一行为）。
2. **外观分档判等与防撞消歧**：
   - 先按 `origin` 继承有效显式材质与 `hint`：`effectiveSlot = assigned[slot] ?? (origin?.slot ? assigned[origin.slot] : undefined)`，`effectiveHint = hintOf(slot) ?? (origin ? hintOf(origin.slot) : null)`。
   - **判等键**：
     - 当 `effectiveSlot` 存在时：`key = canonicalJSON(['assigned', effectiveSlot])`（相同显式材质的基础体与模型直接合并为同一槽位，不因底层默认常量不同拆成 `wood` 与 `wood_2`；优先选用非通用源槽位名如 `wood` 而非 `main`）；
     - 当 `effectiveSlot` 缺失时：`key = canonicalJSON(['unassigned', effectiveHint ?? null, canonicalConstants])`（无显式材质的基础体用 `primitiveDefault` 等价常量；不同 `hint` 或不同导入颜色/糙度/金属度/自发光/`vertexColors` 保留独立槽位）。
   - 名称规范与消歧：匹配 `[a-zA-Z0-9_-]`、单名 ≤ 64 字符；不同 `key` 发生同名冲突时截断基名并追加 `_2`、`_3`… 确保唯一且 ≤ 64 字符；槽位总数 > 32 在导出前直接报错提示。
   - 混合 UV 提示：若部分源分片含 `uv`、另一部分无 `uv`，正常合并（`inspect` 标 `manifest.uv = false`，UV 贴图自动回落三平面映射），成功后给出轻提示。
3. **GLB 导出合规细节与预算预检**：
   - 每个分片构造 `MeshStandardMaterial({ name: "slot:" + mergedSlotID, color, roughness, metalness, emissive, emissiveIntensity: emissive === '#000000' ? 1 : emissiveIntensity, vertexColors })`（无自发光保持 `emissiveIntensity = 1` 避免 `GLTFExporter` 输出无意义的 `KHR_materials_emissive_strength`）；
   - **严格仅在 `typeof effectiveHint === 'string' && effectiveHint.length > 0` 时设置 `material.userData.hint = Array.from(effectiveHint).slice(0, 64).join('')`**（绝不写 `null` 或空串，防止 `inspect.ts:380` 报错）；
   - 经 `GLTFExporter.parseAsync(group, { binary: true })` 导出并跑 `sandbox/inspect.ts:inspect(glb)` 全量预检（超限抛出合并语境中文提示，不含 Blender 字样）；
   - `parseModelGLB(glb)` → `renderMaterialThumbnail(parts, manifest, mergedMaterialSlots)` 出 256×256 PNG → 并发上传 GLB 与 PNG。

### 3. `replace_objects` 原子命令、前端全状态机与对称撤销重做

- **后端安全与校验（`ops.go` / `ops_model.go` / `images.go` / `pose.go`）**：
  - `decodeOp` 抽出共用函数 `decodeAddedObjects`，对 `add_objects` 与 `replace_objects.AddObjects` 统一执行 `validateObject`、`writeSlots`（贴图补全与校验）、pose 与 `lookupChannel` 校验；`replace_objects.Moves` 允许 `0..maxObjects`。
  - `replaceObjectsOp.touched` 用单一 `seen` 集强制 `AddObjects`、`RemoveObjectIDs`、`Moves` 两两不相交，且拒绝 `AddObjects` 中任何 ID 已存在于 `byID`（包含 `RemoveObjectIDs`，杜绝 `creativedocument/command.go:445` 触发 500 `ErrTypeContract`）。
  - `commitModelOp` 先以 `json.RawMessage` 接收 `Generator`：在 `decodeOp` 中读出 `language`——`"three-module"` 走原有 `decodeInput` 严格结构体必填校验；`"merged"` 解析原始 JSON map，**严格校验键集合恰好为 `{"language", "mount"}`**（含零值代码字段一律 400 拒绝）且 `mount ∈ mounts`、`BaseContentID == ""`、可选 `Merge.SourceCount ∈ [2, 2000]`；非 `merged` 携带 `Merge` 返回 400。
  - `ops_model.go:verifyExisting`、`images.go:opImageUses`、`pose.go:conflictField`、`agent.go:opsNotForTheAssistant` 全部补齐 `replaceObjectsOp`。
- **前端状态机完整闭环（`state/apply.ts`、`intents.ts`、`sync.ts`、`undo.ts`、`grouping.ts`）**：
  - `apply.ts`：`applyOp`、`withModelRevisions` 支持 `replace_objects`；`applyPatch` 去掉 `kind === 'group'` 限制。
  - `intents.ts`：`touchedUnits`、`changedUnits`、`removedUnits`、`mapModelIDs`（**同步映射 `intent.inverse` 中 `replace_objects.add_objects[].model.content_revision_id`**，防止前序未确认模型占位符残留进撤销栈）全部支持 `replace_objects`。
  - `sync.ts`：`namesUnknownModel`、`namesUnknownImage`、`withUsedRefs`、`keepPresent` 补齐 `replace_objects`；`602` 行 `rebaseAdds` 传全部存活对象 ID；`conflict` 对 `[commit_model, replace_objects]` 与纯 `[replace_objects]`（撤销/重做）统一处理——**仅 `objects` 单元 409** 时读最新快照走 `rebaseReplace` 自动重试，**涉及任意非 `objects` 单元 409** 时直接走 `reject(intent, 'invalid', ...)` 并反注册 placeholder；`reapply` 仿照 `overwritesTimeline` 将含 `replace_objects` 的冲突意图拆为 `kind: 'invalid'` 明确提示并清理 placeholder，绝不静默丢弃或重放过期 GLB。
  - `undo.ts`：`record` 在确认含 `intent.inverse?.op === 'replace_objects'` 的合并意图时，提取已被 `asConfirmed` 解析真实 `content_revision_id` 的单条 `replace_objects`（剥离 `commit_model`）作为 `redo`，存入 `Step.ops = { undo: intent.inverse, redo }`；`submitOps` 按类型分派 `rebaseReparent` / `rebaseReplace`。

### 4. 渲染指纹向后兼容算法（`creativescene/fingerprint.go`）

1. 按 `shownIn(s.Objects)` 预计算有效可见性映射 `shown`。
2. 确定 `keepFull`（`cameraID`、全部 `KindPrimitive`/`KindModelInstance`/`KindGroup`、及 `pass == PassLit` 时的 `KindLight`/`KindVolume`），沿 `parent_id` 向上标记不在 `keepFull` 中的祖先入 `keepAncestor`。
3. 构造 `p.Objects`：
   - `keepFull`：沿用既有逻辑复制并剥离 `Locked`/`Order`/非本通道字段；**仅当 `!(o.Kind == KindCamera && o.ID == cameraID)` 且 `o.Visible && !shown[o.ID]` 时**将副本 `Visible` 置 `false`（隐藏祖先不阻断通过 `cameraID` 渲染，存量隐藏组下摄像机零误报）；
   - `keepAncestor`：仅写出结构副本 `Object{ID, Kind, ParentID, Transform, Visible: shown[o.ID]}`；
   - 其余照旧跳过。

## 局部设计与偏差

本子项遵守父 Epic 基线（含随批确认的 3 处契约精度修补 v2），新增以下局部交互与行为决定：

1. **采用方案 — `locked` 与 `visible` 对称级联（解决 Epic 未决 #1）**：
   - `lockedIn(objects)` 与 `shownIn(objects)` 对称覆盖视口拾取、框选、全选/反选、tweak 拖动、移动/旋转/缩放、归零变换、属性栏变换与摄像机高度输入、面编辑、姿态模式、`Shift+H`（隐藏未选）与 `Shift+D`（复制：选中物件有效锁定时提示「锁定的物件不能复制，请先解锁」）。
   - **大纲层级组织不拦截**：`Ctrl+G`、`Ctrl+Alt+G`、`Ctrl+P`、`Alt+P` 与大纲拖放保持世界位置不变，允许对锁定物件做大纲整理（与既有行为一致）；大纲区分自身锁定与继承锁定（提示「父级「xxx」已锁定」），点锁图标仅切换自身 `o.locked`。
   - **取舍**：避免 `group` 无实体网格导致锁分组无效；代价是锁父网格（如桌子）时子网格（如杯子）一并锁定，调整杯子需先解锁桌子。
2. **采用方案 — `[` 向上选父级与 `⌘J`/`Ctrl+J` 合并模型（解决 Epic 未决 #2）**：
   - `select-parent`（`[`）：多选时将每个有父级的选中项映射到其直接父级并去重（若全部选中项均已在根级则保持不变；`active` 优先取原 `active` 的父级，否则取最后一个映射后的父级）；**明确允许选中隐藏或锁定父级**，方便摄影师一键定位并解锁/显示父级。
   - `merge-models`（`⌘J` / `Ctrl+J` + 物件右键「合并模型…」）：前置校验失败直接 toast 提示不弹窗；通过则打开轻量 `MergeDialog`（默认聚焦确认、回车即合，支持切换默认「包围盒底面中心」或「沿用活动物件原点」及修改名称）。
3. **采用方案 — 合并模型展示与文案收口**：
   - `models/generator.ts` 新增 `isMerged` / `isStaticModel`；`Properties.tsx`、`SceneEditor.tsx`（右键「编辑代码」与 `<ModelParams>`）切至 `isStaticModel`；`creative-canvas/viewer/modelInfo.ts:modelInfo`/`modelRows` 补充 `merged` 行（自动覆盖 `AssetInfoPanel` 查看浮窗与 `AssetInspector` 资产检查器）；`saveModel.ts` 兜底文案由「代码模型」泛化为「模型」。

## 接口与数据契约

- **契约状态**：扩展（向后兼容，无破坏性变更）。
- **已绑定并由本子项完整交付的 Epic 目标契约**：
  - `glossary: ADD 编组与父子层级`
  - `data: ADD 场景任意父子层级与合并模型`
  - `api: ADD 场景原子替换与合并模型命令`
- **OpenAPI 与代码生成**：保持 `CreativeModelGeneratorInput` 不变；在 `api/openapi.yaml` 新增 `CreativeModelMergedGenerator`（接入 `CreativeModelGenerator`、`CreativeModelPayload.generator`、`CreativeSceneCommitModel.generator` 的 `oneOf`）、`CreativeModelMerge`（挂在 `CreativeModelPayload`、`CreativeModelPreviewPayload`、`CreativeSceneCommitModel`、`CreativeSceneModel`）及 `CreativeSceneReplaceObjects`（接入 `CreativeSceneOperation`）；运行 `make generate` 提交 `backend/internal/platform/httpapi/api.gen.go` 与 `frontend/src/api/schema.d.ts`。
- **存量契约真值同步（结案时）**：同步修订 `.lti/contracts/data.md`（`objects[].parent_id` 与体积物件父级限制旧句）与 `.lti/contracts/api.md`（`reparent_objects` 父级限制旧句）。

## 挂载点

### 契约与生成物
| 位置 | 动作 | 说明 |
|---|---|---|
| `api/openapi.yaml` | 修改 | 新增 `CreativeModelMergedGenerator`、`CreativeModelMerge`、`CreativeSceneReplaceObjects`（保持 `CreativeModelGeneratorInput` 不变，接入 `CreativeSceneOperation` 等） |
| `backend/internal/platform/httpapi/api.gen.go` | 修改 | `make generate` 自动生成 |
| `frontend/src/api/schema.d.ts` | 修改 | `make generate` 自动生成 |

### 后端
| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/creativescene/model.go:validateTree` | 修改 | 去掉 `p.Kind != KindGroup` 限制，保留存在性、兄弟顺序唯一与无环校验 |
| `backend/internal/creativescene/models.go` | 修改 | 新增 `languageMerged`、`Generator.Merged()`/`Static()`、`ModelMerge`；`ModelPayload`、`modelView` 与 `modelViews()` 透传 `Merge`；`MarshalJSON` 覆盖 `Static()` |
| `backend/internal/creativescene/ops.go` | 修改 | `decodeOp` 抽出共用 `decodeAddedObjects` 并按 `language` 严格解码 `commit_model`；新增 `replaceObjectsOp`（严格 ID 不相交、`moves` 允许 0 项、无孤儿校验） |
| `backend/internal/creativescene/ops_model.go` | 修改 | `verifyExisting` 纳入 `replaceObjectsOp`；`commitModelOp` 支持 `merged`/`Merge` 并拒 `base_content_id`/骨骼；`deriveModelOp` 复制 `Merge` |
| `backend/internal/creativescene/images.go:opImageUses` | 修改 | 纳入 `replaceObjectsOp.AddObjects` 贴图校验与 64 图上限 |
| `backend/internal/creativescene/pose.go:conflictField` | 修改 | 纳入 `replaceObjectsOp.AddObjects` 姿态冲突字段定位 |
| `backend/internal/creativescene/restore.go:resolveTree` | 修改 | 去掉 `&& final[i].Kind == KindGroup` 限制，支持任意存活祖先重挂 |
| `backend/internal/creativescene/fingerprint.go:Fingerprint` | 修改 | 保留 `p.Objects` 祖先结构字段，对非当前 `cameraID` 对象写入有效可见性 |
| `backend/internal/creativescene/jobs.go` | 修改 | `addTarget` 去 `KindGroup` 限制；`811` 区分 `Imported()`/`Merged()` 提示；`replaceTarget` 拒绝替换合并模型 |
| `backend/internal/creativescene/agent.go` | 修改 | `opsNotForTheAssistant` 加 `replace_objects`；`ModelView` 与 `read_scene` 输出 `merged`/`source_count` 且 `include_code` 改为 `!Static()` |
| `backend/internal/creativescene/agent_objects.go:completeAgentAdds` | 修改 | 更新 `parent_id` 报错文案为「任意场景物件 ID 或 null」 |
| `backend/internal/creativecontent/model_facts.go` | 修改 | `ModelFacts`/`ModelBrief`/`ModelFactsOf`/`Brief()` 支持 `merged` 初始化空参数 map 并输出 `merged`/`source_count` |
| `backend/internal/creativeagent/scene_tools.go` | 修改 | 更新 `parent_id`（任意物件）与合并模型 `merged: true` 工具描述（保留 `imported 为 true` 措辞） |

### 前端
| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/src/creative-scene/api.ts` | 修改 | 接入 `CreativeSceneReplaceObjects` 到 `WireOp`，补充 `MergedModelGenerator`/`ModelMerge`（保持 `ModelGenerator` 不变） |
| `frontend/src/creative-scene/objects/shadowBudget.ts` | 修改 | 新增并导出对称的 `lockedIn(objects)` 级联锁定辅助函数 |
| `frontend/src/creative-scene/objects/SceneObjects.tsx` | 修改 | 将 `visible={o.visible}` 上移至 `ObjectNode` 外层 `<group name={o.id}>` |
| `frontend/src/creative-scene/render/pieces.ts:expandByPieces` | 修改 | 入口增加 `if (!object.visible) return bounds`，防止取景把隐藏子物件算入包围盒 |
| `frontend/src/creative-scene/input/selection.ts` | 修改 | `pickable`/`selectAll`/`invertSelection` 改用 `shownIn`/`lockedIn`；新增 `selectParent(objects, sel)` |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | `canPick`、`pickObjectForPoseDrop`、`snapAt`、`centrePoint`、`finishBox`、tweak 拖动（`1104`）、变换 `movable` 统一改用 `shownIn`/`lockedIn` |
| `frontend/src/creative-scene/host/framing.ts:sceneBounds` | 修改 | 改用 `shownIn(scene.objects)` 过滤隐藏父级下的几何体 |
| `frontend/src/creative-scene/render/engines.ts:softShadowsIn` | 修改 | 改用 `shownIn(scene.objects)` 判定有效软阴影光源 |
| `frontend/src/creative-scene/modes/modes.ts:modesFor` | 修改 | 接受有效锁定状态，父级锁定时限制为仅物体模式 |
| `frontend/src/creative-scene/faceEdit/state.ts` | 修改 | 面编辑入口守卫改用有效 `shownIn`/`lockedIn` |
| `frontend/src/creative-scene/editing.ts:visibilityOp` | 修改 | `hide-unselected` 排除所选物件的全部祖先及有效锁定物件 |
| `frontend/src/creative-scene/grouping.ts` | 修改 | 放开 `parentToActive`、`canDrop`、`rebaseReparent` 的 `kind === 'group'` 限制；`rebaseReparent` 补并发防环校验；新增 `rebaseReplace` |
| `frontend/src/creative-scene/panels/Outliner.tsx` | 修改 | 所有行支持 `before`/`inside`/`after` 三段拖放；呈现继承隐藏与继承锁定态及提示 |
| `frontend/src/creative-scene/input/keymap.ts` | 修改 | 新增 `select-parent`（`[`）与 `merge-models`（`⌘J`/`Ctrl+J`）绑定及 `BracketLeft` 键名 |
| `frontend/src/creative-scene/models/generator.ts` | 修改 | 新增 `isMerged`、`isStaticModel`、`ModelMerge` |
| `frontend/src/creative-scene/panels/Properties.tsx` | 修改 | 显示「合并的模型（N 件）」；有效锁定覆盖变换组与 `CameraFields` 高度输入（`684`），并显示「受父级锁定」提示 |
| `frontend/src/creative-scene/saveModel.ts` | 修改 | 泛化兜底文案「代码模型」为「模型」 |
| `frontend/src/creative-canvas/viewer/modelInfo.ts` | 修改 | `modelInfo`/`modelRows` 识别合并模型并输出「来源：合并的模型（N 件）」（自动生效于 `AssetInfoPanel` 与 `AssetInspector`） |
| `frontend/src/creative-scene/state/apply.ts` | 修改 | `applyOp`/`withModelRevisions` 支持 `replace_objects`；`applyPatch` 放开任意存活父级 |
| `frontend/src/creative-scene/state/intents.ts` | 修改 | `Intent.inverse` 扩展 `ReplaceObjectsOp`；`touchedUnits`/`changedUnits`/`removedUnits`/`mapModelIDs`（含映射 `intent.inverse`）补齐 `replace_objects` |
| `frontend/src/creative-scene/state/sync.ts` | 修改 | `namesUnknownModel`/`namesUnknownImage`/`withUsedRefs`/`keepPresent` 补齐 `replace_objects`；`602` 行 `rebaseAdds` 放开任意存活父级；`conflict`/`reapply` 区分仅 `objects` 自动 `rebaseReplace` 与非 `objects` 转 `invalid` 并清理 placeholder |
| `frontend/src/creative-scene/state/undo.ts` | 修改 | `Step.ops` 支持 `ReplaceObjectsOp`；`record` 剥离 `commit_model` 保存已解引用 `redo`；`submitOps` 分派 `rebaseReparent`/`rebaseReplace` |
| `frontend/src/creative-scene/merge/plan.ts` | 新建 | 选区展开、前置拦截、`localUnderNoShear` 正交无剪切校验、双原点/共同父级/幸存子物件 `moves` 与对称 `replace_objects` 构造 |
| `frontend/src/creative-scene/merge/bake.ts` | 新建 | 多几何拆片（含基础体 `origin`/`hint` 与模型 `manifestHints`）、变换烘焙与 `flipWinding`、解归一化拷贝、分档槽位合并与防撞消歧、GLB 合规导出 + `inspect` 预检 + 缩略图渲染 |
| `frontend/src/creative-scene/merge/MergeDialog.tsx` | 新建 | 轻量合并确认弹窗（原点切换、名称输入、摘要与状态提示） |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 接入基于求值场景的 `shownIn`/`lockedIn` 守卫（`livePoseTarget`、`poseSaveReason`、`isPoseEditCurrent`、`movable`、`cameraToView`、`frame-all`、`selectAll`/`invertSelection`、`duplicateAndMove`）、右键菜单放开「设置父级」与 `isStaticModel`「编辑代码」/`<ModelParams>`、`select-parent`/`merge-models` 动作、`session.baseline` 异步合并编排与失败清理 |

## 验证与交付

1. **后端单测与集成测试（`make check-go PKG=./internal/creativescene/...`、`/internal/creativecontent/...`、`/internal/creativeagent/...`）**：
   - `creativescene`：任意 `parent_id`（杯子挂桌子、道具挂相机、成环拒绝）、任意父级子树删除、`restore_units` 任意存活祖先；`Fingerprint` 存量零误报（含隐藏组下摄像机）+ 非几何父节点（相机/灯光）作为可见物体或空对焦目标祖先移动/隐藏精准失效；`commit_model(merged)` 严格键解码（拒零值代码键/`base_content_id`/`skeleton`）、`modelViews()` 刷新透传 `Merge`、`derive_model` 与 `SaveModelToLibrary` 保留 `Merge`；`replace_objects` 原子替换、ID 重名 400（不触 500）、0 `moves`、幸存子物件缺 `moves` 报 400、撤销带贴图物件走 `writeSlots`、贴图权检与 64 图上限、助手调用拒绝、`jobs.go:replaceTarget` 拒绝替换合并模型。
   - `creativecontent`：`ModelFactsOf` 与 `Brief()` 解析 `merged`、空参数 map 与 `source_count`。
   - `creativeagent`：`asset_lookup_test.go`、`compaction_regression_test.go` 与助手任意 `parent_id` 回归。
2. **契约生成漂移与类型校验**：`make generate-check` 及前端 `tsc` 全量类型检查通过（验证保持 `CreativeModelGeneratorInput` 不破坏既有代码）。
3. **前端纯函数单测（`frontend/scripts/*.test.ts` 自动入闸）**：
   - `shownIn` / `lockedIn`、`expandByPieces` 跳过隐藏子节点、`Shift+H` 保护选中物件祖先、`selectParent` 多选与允许选隐藏/锁定父级、`softShadowsIn`、`sceneBounds`、`grouping.ts`（任意父级、`canDrop`、`rebaseReparent` 并发防环、`rebaseReplace`）；
   - `merge/plan.ts` 与 `merge/bake.ts`（父子同选保护、`localUnderNoShear` 剪切拦截、基础体/模型面分配 `origin` 与 `manifestHints` 继承、负行列式 `flipWinding`、归一化 `Uint8` 顶点色不溢出、显式材质同槽合并 vs 未赋材质按 `(hint, constants)` 合并与 ≤ 64 字符防撞、`userData.hint` 省略 `null` 通过 `inspect(glb)`、双原点策略、全量前置拦截）；
   - `state/apply.ts`、`intents.ts`、`sync.ts`、`undo.ts`（`session.baseline` 异步冻结防覆盖、失败清理暂存与 placeholder、`mapModelIDs` 同步解 `intent.inverse` 占位符、`Cmd+Z`/`Cmd+Shift+Z` 对称还原、仅 `objects` 409 自动 rebase、源物件 409 与 `reapply` 转 `invalid` 不静默丢弃）。
4. **浏览器 e2e 回归**：验证大纲拖入非 `group` 物件、级联隐藏/锁定与 `Shift+H`、视口单击零件 + `[` 选父级、多模型合并 → 刷新页面仍显示「合并的模型（N 件）」→ 换材质 → 存模型库（查看浮窗显示来源件数）→ `Cmd+Z` 撤回 → `Cmd+Shift+Z` 重做全链路。
5. **交付与上线**：无 DB 迁移、无 worker 改动；合回 `develop` 前主检出执行 `make check-merge`；前后端同版本上线。
