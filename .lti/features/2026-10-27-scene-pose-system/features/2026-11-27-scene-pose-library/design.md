# Change 详细设计：姿态资产库与视口姿态架（scene-pose-library）

## 继承的设计

- **Epic `scene-pose-system` 修订基线 v14**（待 Owner 批准 `lti epic revise` 后经 `lti epic bind` 绑定）：
  - 消费 Epic `design.md` 的「领域模型与业务规则」「架构设计」「姿态的存储与换算」「接口设计（子项 5）」「数据与存储设计（子项 5）」；
  - 本子项完整交付 **6 项** Epic 目标契约：`data: ADD 姿态资产`、`data: ADD 内置姿态库`、`data: MODIFY 内置贴图库`、`api: ADD 姿态存入资产库`、`api: ADD 姿态存新版本`、`patterns: MODIFY 标准人形骨骼`。
- **沿用的项目已交付能力（不重复设计）**：
  - `creativeops.Executor`（账号写屏障、权限与幂等回执优先重放）、`creativecontent` 不可变内容修订、`creativelibrary` 资产目录/检索/回收站/乐观并发、`creativestaging` 暂存图片上传、`creativemedia` GC 与 `AgentImage`、`creativeagent` 内置目录检索与外发同意门禁；
  - `scene-editor-ux-redesign` 交付的自由关键帧与分镜隔离语义（U1）、多帧草稿池与单调撤销栈（U6）、底部工作区「姿态架」页签（`PoseShelfSlot.tsx`）、Darkroom Pro 控件规范与 29 项旧版交互零退化基线；
  - `scene-pose-mode` 交付的 `rig/retarget.ts`、`rig/pose.ts`、`pose/live.ts`、`pose/stored.ts`、6 万三角形实时追踪层 refit/剔除管线（`SkinnedModel.tsx:83`）。

---

## 模块职责与边界

### 1. 后端模块

| 模块 | 文件（新增 / 修改） | 职责 | 不负责 |
|---|---|---|---|
| `platform/store/migrations` | 新增 `0086_creative_pose_assets.{up,down}.sql`；改 `creative_agent_tool_tasks_migration_test.go` | 在 0082 的类型清单之上放宽 `creative_contents.kind`（保留 `scene`）与 `creative_assets.kind` CHECK 加入 `'pose'`；down 迁移检查两表任一含 `pose` 即拒绝，空表回滚保留 `material`/`character`；同步适配 0085 回滚测试 helper | 不新增表，不动 `projection_roles_test.go` 列清单（未新增引用列） |
| `creativecontent` | 新增 `pose.go`；改 `content.go`、`model_facts.go` | 定义 `PoseKind = "pose"` 与 `PosePayload` / `PoseBone` / `PoseSource`；加入 `restrictedKinds["pose"] = true`；**拆分 `hasObjects(kind)`（读取时加载 blob：含 `pose`）与 `mediaPublishable(kind)`（`WriteMediaAndRetain` 仅允许 `image|video|audio|model`）**；内部 `validate` 拒绝非 `pose` 类型夹带 `Payload.Pose`；提供专用 `WritePoseAndRetain`（强制 `kind=pose`、恰 1 个同账号 `ready` 的 `thumbnail` blob，支持 `baseContentID` 追加修订）；提供 `PoseBriefOf` / `PoseFactsOf` | 不做 3D 骨架换算；不直接处理 HTTP |
| `creativescene` | 新增 `pose_asset.go`、`builtin_poses.go`、`poses.json`、`builtin_thumbnails/poses/*.webp` | 复用 `humanoidBoneSet` / `poseNode` / `canonicalQuaternion` / `roundAll` 实现 `ValidateNormalizePoseAsset`（**保留单位四元数与零位移**，非人形指纹校验 `^s1-[0-9a-f]{16}$`）与 `samePosePayload`（不含 `source`）；实现 `SavePoseToLibrary`（`201`，强制校验 256 × 256 PNG，显式返回 `"reused": false`）与 `SavePoseRevision`（`200`，显式返回 `"reused"`）；嵌入并启动强校验 `poses.json` + 6 组固定入门姿态 WebP 缩略图及跨材质/模型/姿态三目录 `builtin_id` 全局唯一检查 | 不修改场景快照；不放进对象存储 |
| `creativelibrary` | 新增 `pose.go`；改 `list.go`、`discovery.go`、`service.go`、`assets.go` | `assetKinds` 加 `"pose"`；`DiscoverAssets` 为 `pose` 写入 `pose` 摘要；收紧通用 `CreateFromRevisionInTx` 与 `SaveRevisionInTx` 拒绝 `character` 与 `pose`；提供专用 `CreateFromPoseRevisionInTx` 与 `UpdatePoseRevisionInTx` 统一建改姿态资产、刷新 `creative_asset_search` 与 `library_revision`；`Metadata` 照常允许改标题/描述/收藏（个人库检索范围沿用标题、描述、标签） | 不重复校验姿态骨骼数学 |
| `creativemedia` | 改 `gc.go`、`agent.go` | `unheldMediaRevision` 加 `'pose'`；`AgentImage` 增加 `case "pose"` 读取 `thumbnail` 角色 blob | 不改 `LiveOwnerCondition` 与 `gcBookedGrace` 规则 |
| `creativecanvas` | 改 `graph_commands.go` | `kindMismatch` 增加 `case "pose"` 返回明确拒绝文案「姿态只能用到 3D 场景里的带骨骼角色上」，兜底绕过前端菜单的直接画布命令请求 | 不支持 `core.pose` 节点 |
| `creativeagent` | 改 `library_tools.go`、`builtin_assets.go`、`asset_tool_info.go`、`context.go`、`external_read.go` | `search_assets(source="builtin")` 支持 `kind="pose"`（省略 `kind` 按材质 → 模型 → 姿态顺序合并）；`read_asset(builtin_id)` 新增 `builtin-pose:` 缩略图前缀；`read_asset(content_revision_id)` 支持账号 `pose` 资产；`withoutThumbnail`（`context.go:185`）增加 `"pose"` 以在发送前失权时保留姿态正文；同步工具描述与 MCP 外部只读格式 | 不实现子项 6 的语义摆姿工具 |
| `platform/httpapi` | 新增 `creative_poses.go`；改 `creative_media.go` 与 `api/openapi.yaml` | 手写注册 `POST /creative/assets/poses` 与 `POST /creative/assets/{id}/pose-revisions`（`creative_poses.go` 经 `h.creativeWrite(c, "asset_id", id, ...)` 将路径资产 ID 注入载荷，确保纳入 `creativeops.Executor` 请求哈希）；映射 `201` / `200` 与错误码 | 不含业务逻辑 |

> **依赖方向核对**：`creativescene` 依赖 `creativecontent` 与 `creativelibrary`（单向），因此纯 DTO 与轻量摘要位于 `creativecontent/pose.go`，骨骼校验/规范化/命令编排位于 `creativescene/pose_asset.go`，资产行建改位于 `creativelibrary/pose.go`（与 `creativescene/library.go` 同构）。

### 2. 前端模块

| 模块 | 文件（新增 / 修改） | 职责 |
|---|---|---|
| `creative-canvas/assets` & `viewer` | 改 `query.ts`、`builtin.ts`、`AssetBrowser.tsx`、`AssetInspector.tsx`、`assetMenu.tsx`、`placement.ts`、`BatchBar.tsx`、`editor/assetPlacement.ts`、`WorkspacePage.tsx`、`viewer/AssetInfoPanel.tsx`、`viewer/MediaViewer.tsx` | 资产库新增 `pose` 筛选与 `我的 / 内置` 切换（品类筛选仅开放给 `内置`，个人库按标题/描述/标签搜索）；内置姿态读 `builtinPoses.gen.json` 与固定前缀 `./builtin/poses/${name}.webp`；查看浮窗经 `POST /creative/media-access-tickets`（`role: "thumbnail", purpose: "display"`）展示图片与骨骼覆盖摘要（零 `three.js` import）；画布抽屉/拖放/「放入项目…」排除 `pose` 并给出中文提示 |
| `creative-scene/rig` | 改 `rig/retarget.ts` | 在 `Prepared` 上算出模型根空间静止腿长 `legLengthM: number \| null` |
| `creative-scene/pose` | 新增 `pose/library.ts`、`pose/builtin.ts`；改 `pose/PosePanel.tsx` | **纯函数核心**：`extractPoseAsset`、`checkPoseCompatibility`、`computePosePatch`、`mergePoseAssetBones`、`removePoseAssetBones`、`formatBuiltinPoseJSON` |
| `creative-scene/library` | 新增 `library/poseThumbnail.ts` | 独立 `posableOf` 实例 + 256 × 256 白模 PNG 离屏渲染器（支持透视与正交视口、统一参考包围盒构图回退、`try/finally` 释放 `held`、不改共享 renderer 透明设置） |
| `creative-scene/panels` | 重构 `panels/PoseShelfSlot.tsx`；新增 `panels/PoseTargetPicker.tsx`、`panels/SavePoseDialog.tsx`；改 `panels/Outliner.tsx`、`panels/MenuBar.tsx` | 底部「姿态架」双态 UI、我的/内置切换、姿态模式 Blend 会话与 HUD、非姿态模式指针拖放与目标选框、存为姿态对话框与严格区分幂等重放/过期重传的重试逻辑 |
| `creative-scene` 状态与编排 | 改 `state/undo.ts`、`SceneEditor.tsx`、`Viewport.tsx`、`scene.css`、`input/keymap.ts` | 混合有/无通道骨骼的**耦合撤销/重做步**；空选区姿态模式 `I` 记录待存 `pose.*` 路径；新增**不跳过锁定物件**的最近可见蒙皮射线拾取 `pickObjectForPoseDrop`；接入单层 `Esc`、成对 `Tab` 拦截、`ShortcutSheet` 与暗房 CSS |

---

## 关键机制与边界规则

### 1. 姿态数据校验、判等与回执规范（Go 与 TS 严格同构）

- **四元数与位移**：长度误差 `|len(q) - 1| > 1e-3` 拒绝；归一化取 `w > 0`（`w == 0` 取首个非零分量为正），保留 6 位小数，`−0` 归一为 `0`。**姿态资产保留 `[0, 0, 0, 1]` 与 `[0, 0, 0]`**，用键的存在性显式区分「收录为 T 姿势/原位」与「未收录此骨骼」。
- **非人形骨架指纹**：统一采用现行契约与前后端真实格式 **`^s1-[0-9a-f]{16}$`**（16 位十六进制，与 `creativeglb/skin.go:361`、`sandbox/inspect.ts:810`、`openapi.yaml:8186` 完全一致）。
- **缩略图校验**：服务端在 `lockStaged` 后除校验 `Mime == "image/png"` 外，同时检查 `creative_blobs` 已验证的 `Width != nil && Height != nil && *Width == 256 && *Height == 256`（缺失或非 256² 返回 `400 validation_failed`）。
- **判等与 HTTP 状态码**：`samePosePayload` 按规范化后的核心字段（`rig_kind`、`skeleton_fingerprint`、`leg_length_m`、`bones`）比较，**显式排除 `source`**。响应序列化采用与 `characterOutcome` 同形的包装结构（非 `omitempty` 的 `Reused bool`），保证 JSON 中始终显式输出 `"reused": false|true`；新建固定 `201`，续版写入新版本或命中 `reused: true` 均固定 `200`。
- **客户端幂等重试规则（严禁重复建资产）**：
  - 断网、超时或结果未知时：保留并重放**原 `operation_id`、原 `client_created_at` 与原 `thumbnail_upload_id`**（`creativeops.Executor` 先查幂等回执再跑业务校验，即便原暂存上传已被上次成功提交消费，仍稳定重放原 `201`/`200` 回执，绝不产生重复资产）；
  - 仅在明确收到服务端 `409 creative_upload_unavailable` 时：判定原上传未入库且已失效，重新渲染并暂存上传缩略图，并生成新 `operation_id` 提交；
  - 收到 `409 creative_revision_conflict`（续版）时：重新读取资产最新版并请摄影师确认后再覆写。

### 2. 后端锁序、写入隔离与 GC 精确语义

- **外层公共执行器**：`SavePoseToLibrary` 与 `SavePoseRevision` 均经 `creativeops.Executor.Run` 执行（外层负责账号写屏障、能力检查、操作锁与幂等回执事务）；`SavePoseRevision` 路由经 `h.creativeWrite(c, "asset_id", id, ...)` 将路径 `id` 写入载荷以纳入请求哈希，杜绝同一 `operation_id` 跨资产重放。
- **领域事务锁序**：
  - `SavePoseToLibrary`：库根 → 暂存缩略图 → `WritePoseAndRetain`（写内容、修订与 1 个 `thumbnail` 对象绑定）→ `CreateFromPoseRevisionInTx`（写资产行、归类、索引、递增 `library_revision`）→ `ConsumeForAsset`；
  - `SavePoseRevision`：库根 → `QueryRowForUpdate` 锁资产行核对 `kind == "pose"` / `DeletedAt == nil` / `Revision == expected_revision` → 读当前修订 `RequireUsable(..., "display")` → 判等（核心姿态相同且未传缩略图则返回 `200 reused: true`）→（有新缩略图则 `lockStaged` 校验 256² PNG，否则复用当前修订 `thumbnail` `BlobID`）→ `WritePoseAndRetain`（锁内容行 `sequence + 1`）→ `UpdatePoseRevisionInTx`（改指资产行、递增 `revision` 与 `library_revision`、重算索引）→（如用新上传）`ConsumeForAsset`。
- **GC 精确语义（对齐 `creativemedia/gc.go`）**：
  - `unheldMediaRevision` 增加 `'pose'`，仍受 `NOT (LiveOwnerCondition)` 约束：资产改指新版本后，旧修订仅在无其他存活持有者（例如消息/读 pin）时标为 `deleted`；
  - 被新修订复用的 `thumbnail` blob 因仍被存活修订的 `creative_content_objects` 引用而保持 `ready`；
  - 资产彻底删除且全部持有者消失后，已计额度的缩略图 blob 进入 `state = 'deleting'` 并设置 `delete_after = now + gcBookedGrace`（24 小时宽限），宽限到期后由 `deleteDueBlobs` 物理删除并释放额度。

### 3. 模型根空间静止腿长、跨角色换算、局部维护与安全混合数学（`pose/library.ts`）

- **静止腿长 `legLengthM`（`rig/retarget.ts`）**：在 `prepare()` 的静止模型根空间计算（T 姿势校正前或恢复静止后；计入根以下骨架节点变换，排除场景实例与父组外部变换）：
  - 令 `up = new Vector3(0, 1, 0).applyQuaternion(facing)`，要求 `m.hips`、`m.leftFoot`、`m.rightFoot` 均存在；
  - `leg = Math.max(posHips.clone().sub(posLeftFoot).dot(up), posHips.clone().sub(posRightFoot).dot(up))`；
  - 当 `leg >= 0.05 && leg <= 5.0` 时记录为 `legLengthM`（舍入 5 位小数），否则为 `null`（保存时省略，套用时缩放因子为 `1`）。
- **保存范围的旋转与骨盆位移收录规则**：
  - `仅选中骨骼`：对每根选中骨骼收录其 `rotation`（保留单位四元数）；当且仅当选中包含 `hips` 且（当前 `hips.position` 非零 **或** 摄影师在对话框显式勾选「同时收录骨盆位移」，默认在非零时勾选、为零时不勾选）时才收录 `hips.position`，防止仅选 `hips` 存旋转时把缺省位移意外烤成显式 `[0, 0, 0]`；
  - `已调整骨骼`：仅收录当前偏离静止姿势的旋转或非零骨盆位移字段；若全部处于静止则提示改用「全部可编辑骨骼」；
  - `全部可编辑骨骼`：收录全部可编辑骨骼的 `rotation`（含单位四元数）与人形角色的 `hips.position`。
- **局部资产维护规则**：
  - `加入选中骨骼`：校验同 `rig_kind`（非人形另校验 `skeleton_fingerprint` 相同）；**保留既有资产的 `leg_length_m`**，若本次写入了 `hips.position` 且既有资产已有 `leg_length_m` 而当前角色 `sourceLeg` 不同，则先将新 `hips.position` 按 `existingLeg / sourceLeg`（钳位 `[0.2, 5.0]`）换算至既有资产基准；仅当既有资产无 `hips.position` 且无 `leg_length_m` 时采纳 `sourceLeg`；
  - `用当前姿态替换`：整体替换 `bones`、`leg_length_m` 与 `source`；
  - `移除选中骨骼`：若移除后剩余骨骼为 0，则禁用操作并提示「至少保留一根骨骼」。
- **兼容性与镜像求交规则**：
  - 兼容性检查分两层：① 骨架层（对象未锁定、非隐藏/或大纲行提示已隐藏、模型已加载、`rig_kind` 匹配；非人形另要求 `skeleton.fingerprint === asset.skeleton_fingerprint` 且至少存在 1 个在 `manifest.skeleton.joints` 中且未被 `constrained` 屏蔽的键）；② 骨骼覆盖层：先按当前是否镜像把资产键映射到目标键（镜像时 `mirrorBone(k)`），再与当前选中骨骼求交（空选区不裁剪），最后剔除 `constrained` 节点及非人形非关节节点；
  - 姿态架卡片灰显与禁用理由随当前镜像开关动态计算（例如仅选中 `rightUpperArm`、资产仅含 `leftUpperArm` 时，普通套用灰显提示「选中骨骼无匹配」，开启镜像后即刻可套用/可混合）；
  - 人形角色中若某资产只含目标模型未映射的叶子骨骼（如缺手指骨）导致实际可见关节受影响数为 0，仍给温和提示「该姿态包含的骨骼在当前模型上未映射，画面无变化」。
- **无原地篡改、含 180° 确定轴符号的混合算法**：
  ```ts
  // factor === 0 直接返回空变更（零写入）
  // 所有 Quaternion 操作均基于 .clone().normalize()，绝不原地修改 qStart
  const qStart = rTarget.clone().multiply(pStart).normalize()
  const qGoal = (mirror ? mirrorQuat(assetRot) : assetRot.clone()).normalize()
  const delta = qStart.clone().invert().multiply(qGoal).normalize()
  if (delta.w < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w)
  let qBlend: Quaternion
  const wClamped = Math.min(1, Math.max(-1, delta.w))
  const angle = 2 * Math.acos(wClamped)
  if (angle < 1e-7) {
    qBlend = qStart.clone()
  } else {
    const axis = new Vector3(delta.x, delta.y, delta.z)
    if (Math.abs(delta.w) < 1e-7) {
      // 恰好 180°：按 (x, y, z) 首个非零分量为正固定轴向，确保确定性
      const first = [axis.x, axis.y, axis.z].find((c) => Math.abs(c) > 1e-9) ?? 1
      if (first < 0) axis.negate()
    }
    axis.normalize()
    const step = new Quaternion().setFromAxisAngle(axis, angle * factor)
    qBlend = qStart.clone().multiply(step).normalize()
  }
  const pBlend = canonicalQuaternion(rTarget.clone().invert().multiply(qBlend).toArray())
  ```
  - **字段级写入意图保真**：`computePosePatch` 输出精确字段级 `PosePatch`（如 `{ leftUpperArm: { rotation: [0,0,0,1] } }`，绝不省略 `[0,0,0,1]`，绝不把 `hips` 写成 `null` 误清未涉及的 `position`/`rotation`），原样交给 `routeEdit` 按字段与当前显示值比对，仅在最终落入场景快照时才由既有 `mergePose` 裁剪静止项。

### 4. 混合有/无通道的耦合一步撤销与空选区 `I`（P1-4 闭环）

- **耦合撤销/重做步（`coupledID`）**：
  - 当单次 `SceneEditor.edit()` 经 `routeEdit` 同时产生本地草稿变化（`routed.unkeyed !== t.unkeyed`）**与**服务端命令（`routed.ops.length > 0`）时，为本次摄影师动作分配同一个共享 `coupledID`（本地 `DraftHistoryEntry.coupledID` 与 `UndoStack` 条目的 `coupledID` 绑定同一 `order`）；
  - `performHistory('undo')` 命中带 `coupledID` 的顶部步骤时，**同一步**同时撤销服务端步与配对本地草稿步；`redo` 同理同步重做两侧；
  - 若 `session.edit` 在入队或服务端返回时被拒绝/丢弃，立即按 `coupledID` 回滚对应的本地草稿步，避免出现「一半留草稿、一半被拒」的半成品状态。
- **空选区 `I` 键行为（`insertBoneKeys`）**：
  - 在姿态模式下当 `pm.selected.length > 0`：保持既有行为（选中骨骼 + `withIK` 链待存路径）；
  - 当 `pm.selected.length === 0`：检查当前角色是否存在未记录的 `pose.*` 路径（`unkeyed[id]` 或 `baseline[id]` 中前缀为 `pose.` 的键）。若存在，则只为这些精确待存路径插帧（绝不顺带为未收录的 `hips.position` 打帧）；仅当既无选中骨骼又无任何待存姿态路径时，才提示「先选中骨骼」。

### 5. 双态手势状态机、焦点隔离、会话仲裁与不穿透射线拾取

- **Blend 冻结会话与竞态仲裁**：
  - 每次开始混合生成唯一递增令牌 `sessionOwner = "pose-shelf-blend:" + (++seq)`，冻结 `{ token, documentID, objectID, modelKey, fingerprint, frame, shotID, selectedBones, startPose, autoKey }`；
  - 每帧混合严格基于冻结 `startPose` 计算并写入 `setLivePose(token, objectID, patch)` + `session.setDragging(true)`；
  - 任一打断条件触发（进入历史/改前对比 `u.preview`、开始播放、目标锁定/隐藏/删除、模型切换、切帧、窗口 `blur`、`pointercancel`、`lostpointercapture`）立即幂等取消（清 `livePose(token)`、`setDragging(false)`、零写入）；
  - 松手或按 `Enter` 时通过幂等守卫防止 `Enter` 后紧跟 `pointerup` 二次提交，提交前复核冻结上下文（同文档、同物件、同模型/指纹、同帧/分镜且未进预览/未锁定），过期则温和提示并取消；
  - **`Tab` 原姿态对比的所见即所得规则**：混合中通过 `window` 捕获阶段成对消费 `Tab` 的 `keydown` 与 `keyup`（彻底阻止 `ModeWheel` 弹起）；当对比态开启时视口显示原姿态（`0%`）且 HUD 明确提示「原姿态对比中 · 再按 Tab 回到混合 X%（此时确认不改动）」，在对比态确认则安全执行 `0%`（零写入），切回混合态确认则提交 `X%`。
- **快捷键与指针隔离**：
  - 方向键切卡并套用**仅在焦点位于姿态架卡片网格内**生效（搜索框、IME 组合态及 3D 视口内保留既有左右键切帧）；目标选框打开时独占 `ArrowUp` / `ArrowDown` / `Enter` / `Escape`；
  - 混合中按住 `Ctrl` 或 `Alt` 切换镜像；区分 macOS `Ctrl+主键`（`button === 0`）与真正右键（`button === 2`），混合期间捕获 `contextmenu` 一律作为取消而非弹菜单；
  - 非姿态模式拖拽使用独立指针状态机（`pointerdown/move/up`），与 `AssetPanel` 原生 HTML5 drag 和 `Outliner` 行重排 drag 互不触发；
  - 视口命中新增 `pickObjectForPoseDrop(clientX, clientY)`：沿用当前求值蒙皮几何做射线拾取且**不过滤锁定物件**，取光标下最近可见实体再做 `checkPoseCompatibility`，前景有锁定物体时绝不穿透到后方未锁定角色；
  - 姿态模式下右键「套用到其他角色…」经目标选框确认后，精确套用到所选目标角色并提示「已将姿态套用到『XXX』」，不静默切换当前 `poseMode.objectID`。

### 6. 白模缩略图与内置姿态离线渲染（`library/poseThumbnail.ts`）

- **统一构图规则（单一判据，支持透视与正交）**：
  - 打开「存为姿态…」或点击「重新生成缩略图」时，冻结同一时刻的 `{ evaluatedPose, objectWorldMatrix, viewportCameraSnapshot (position, quaternion, ortho, fov, zoom, aspect) }`；
  - 构造**独立的 `posableOf` 临时实例**，在 `try { ... } finally { held.release() }` 中通过 `posedGeometries` 取得静态化蒙皮几何并赋予统一暗房白模材质 `MeshStandardMaterial({ color: 0xd8dce2, roughness: 0.78, metalness: 0.05 })`（绝不调用主视口共享 `shownPosables[id]` 的 `pose()`）；
  - 参考包围盒：若为全收录或涉及多肢体（> 50% 身体链），取目标角色完整摆姿世界包围盒；若为局部姿态（如仅右手手指），取所收录骨骼关联关节位置（外扩 `0.18 m` 边距并钳位在角色包围盒内）的局部参考包围盒；
  - 将参考包围盒 8 顶点投影到冻结摄像机的 1:1 中心裁剪方形视口：当 8 个顶点均位于近裁面之前且落在中心方框内，且投影竖直跨度落于 `[15%, 100%]` 时，直接使用冻结摄像机位姿与投影（透视沿用 `fov`，正交沿用 `zoom`）；否则保持冻结摄像机的观察方向，沿视线重新居中并拉近/拉远使参考包围盒占 256 × 256 方图约 `78%` 高度；
  - 暗房背景 `#17181c` 仅设在本次临时 `THREE.Scene.background`，**绝不修改**共享 `onThumbnailGPU` 渲染器的透明清屏设置（保障既有模型/材质透明 PNG 缩略图不变）。
- **离线内置姿态缩略图（`render-pose-thumbnails.mjs`）**：
  - 在无头 Chromium 中复用同一套白模渲染函数，读取渲染出的 256 × 256 `<canvas>` 并显式按 WebP 编码（`canvas.toDataURL('image/webp', 0.9)` 解码写出 `.webp`，不依赖固定输出 PNG 的 `drawThumbnail`），输出到 `backend/internal/creativescene/builtin_thumbnails/poses/<id>.webp`。

---

## 验证计划

1. **后端定向测试（`make check-go PKG=./internal/platform/store/... ./internal/creativecontent/... ./internal/creativelibrary/... ./internal/creativemedia/... ./internal/creativecanvas/... ./internal/creativescene/... ./internal/creativeagent/... ./internal/platform/httpapi/...`）**：
   - 迁移 `0086` 升降级（空库 up/down、任一表含 `pose` 拒绝 down、保留 `material`/`character`）+ 适配后的 `0085` 回滚链回归；
   - 受限写入防绕过：`Validate`、`WriteAndRetain`、`WriteMediaAndRetain`、`WriteDocumentAndRetain`、其他 kind 夹带 `payload.pose`、`CreateFromRevisionInTx` / `SaveRevisionInTx` 均拒绝 `pose`；
   - `ValidateNormalizePoseAsset` 与命令集成测试：`s1-<16 hex>`、保留单位四元数/零位移、256 × 256 PNG 尺寸校验、`201` 必返 `"reused": false`、`200` 续版与仅改 `source` 返回 `reused: true`、换缩略图即便姿态相同写新版本、已提交丢包重放原封套/原上传仅建 1 资产、同 `operation_id` 改路径 `id` 返回 `409 idempotency_conflict`、并发 409、回收站 409、跨账号 404 及手写路由 HTTP 冒烟测试；
   - GC 容器集成测试：旧修订无持有者回收且共享缩略图 blob 存活 → 旧修订被其他持有者持有时存活 → 彻底删除资产后缩略图进入 `deleting` 并于宽限到期后物理删除；
   - 画布命令直连拒绝测试：`creativecanvas` 对 `pose` 资产返回「姿态只能用到 3D 场景里的带骨骼角色上」；
   - 内置姿态测试：6 组固定 ID 覆盖、`fist_right@1` 仅含右手手指、可解码 256² WebP、跨材质/模型/姿态三类目录 `builtin_id` 全局唯一；
   - 助手与外部 MCP 三路径测试：站内账号（含 `withoutThumbnail` 失权保正文）、站内内置（免库授权仍守附图条件）、外部 MCP OAuth（含结果预算边界）。
2. **契约与生成物检查**：`make generate && make generate-check` 零漂移（覆盖 OpenAPI、`poses.json → builtinPoses.gen.json` 与 `builtin_thumbnails/poses/*.webp`）。
3. **前端单测（`make test-frontend`，新增 `frontend/scripts/creative-scene-pose-library.test.ts`）**：
   - 模型根空间 `legLengthM`（旋转根、不同朝向、实例缩放、越界省略）；
   - `extractPoseAsset` 与 `computePosePatch`：跨角色往返角误差 `2·acos(min(1, |dot(q1, q2)|)) < 1e-3°`、`q / −q`、±180° 确定轴、`t = 0` 零写入、外推端点、骨盆位移 `[0.2, 5.0]` 缩放与镜像、局部选中骨骼与镜像求交、约束与未映射中间/叶子骨处理、非人形 `s1-<16 hex>` 与 `skeleton.joints` 校验、`mergePoseAssetBones` 基准换算与 `removePoseAssetBones` 禁空；
   - 混合有/无通道耦合一步撤销/重做与服务端拒绝联动回滚、空选区 `I` 仅打待存姿态路径。
4. **真实 Chromium E2E（串行执行）**：
   - 新增 `frontend/scripts/creative-scene-pose-library.e2e.mjs` 覆盖 AC-1 至 AC-11：生产构建实载 6 张内置 WebP 图、保存局部/全身姿态（透视+正交+出框自动居中）、丢包重放零重复、多版本更新/409、跨角色套用、姿态模式单击/方向键焦点边界/拖动混合/`Tab` 对比/`Ctrl`&`Alt` 镜像/`E` 外推/`Esc`&右键取消、60,000 与 60,001 三角形追踪层边界与取消/提交恢复、非姿态模式前景锁定不穿透拾取/大纲拖放/目标选框、纯已有/纯无通道/混合通道三路撤销与空选区 `I`、真实导入非人形指纹、资产库页/查看浮窗不加载 3D 模块/画布拒绝；
   - 更新 `creative-scene-workspace-shell.e2e.mjs` 占位文案断言（保留可编辑与历史预览回归断言）并串行复跑 `workspace-shell`、`mode-context-ux`、`dope-sheet-playback` 及 `creative-scene.e2e.mjs` 姿态套件；
   - 截取女素体 → 男素体与导入角色实拍对比图呈交 Owner 做 AC-12 观感裁定。
