# Design

## 设计上下文与关键决策

本设计承接已批准的 [proposal.md](proposal.md)（AC-1 ~ AC-7）与 owner 已拍板的 5 项产品结论，同步提交 [contracts.md](contracts.md)（10 项共享契约 delta）与 [specs.md](specs.md)（7 项 Living Spec delta）。

### 关键技术决策与取舍

1. **分镜与关键帧彻底正交，移除命令层 `AnimationPatch.marker_id` 与前端 `shotEdit` 整条耦合链**
   - **采用方案**：彻底删除 `AnimationPatch.marker_id`、`type.go` 的 `markerAnimations`/`checkMarkerAnimations` 只读 `timeline` 依赖、前端 `keys.ts` 的 `isolateShotKeys`/`onlyInShot`/`rebaseShotEdit`/`unitChangedOnlyByShotMove`、`intents.ts` 的 `shotEdit`/`expectedUnits` 分叉、`sync.ts` 的 `timeline`-only 409 重算分支、`sceneStore.ts` 的 `markerID`/`detachedShot`/`linkShotKeys`，以及 `pose/shelfGesture.ts`、`pose/PosePanel.tsx`、`SceneEditor.tsx` 中的 `shotID` 会话校验；**保留**已合入 `scene-pose-library` 的 `poseBaseWithoutChannel` 与 `coupledID` 混合通道耦合一步撤销/失败回滚机制。
   - **取舍理由**：原 `marker_id` 机制仅为「分镜帧隐式补锚点防止并发挪镜写错帧」而存在；解耦后分镜不再拥有关键帧，整条机制成为纯复杂度来源，删除后并发模型回归纯粹按单元控制，草稿池退化为纯按绝对帧号索引。对含完整 `markers[]` 的 `set_timeline` 409 冲突，在 `sync.ts` 中禁止直接覆盖式「重新应用」，改为刷新最新分镜后提示重新操作，避免静默覆盖别端新增分镜。
2. **写入分镜强制绑定有效摄像机，并在 `type.go` 批后阶段用 `checkMarkerCameras(beforeMarkers, after)` 防顺序依赖与死锁**
   - **采用方案**：保留 `type.go` 在**整批全部 op 应用完毕后**执行 `checkMarkerCameras`（批前冻结 `beforeMarkers: map[id]cameraID`）。凡**新增分镜**或**变更了 `camera_object_id`** 的分镜，强制 `camera_object_id` 非空且指向最终 `after.Objects` 中存在的 `kind = camera` 物件；对既有分镜中 `camera_object_id` 未变的条目，允许原样留存（含历史空串与已删机位），历史恢复（`restore.go`）不经此写入限制。
   - **取舍理由**：批后校验保证同批「新增摄像机 + 新建分镜」不受 op 顺序影响；且允许绑定未变的既有分镜留存，既严守无摄像机禁建规则，又避免「删机位后无法编辑其他分镜」或「同批删机位兼改他镜比拆批更严」的死锁，并 100% 兼容历史快照。
3. **助手 `edit_scene` 用纯时间线 `frame` + 可选 `preserve_frames` 替代 `shot`，而非只保留裸 `animation.set`**
   - **采用方案**：移除 `edit_scene` 的 `shot`、`only_in_shot`、`add_shot.copy_from` 与 `read_scene` 的 `shot`；`read_scene` 改用 `frame` 并返回物件/场景实际关键帧；`edit_scene` 新增 `frame` 与可选 `preserve_frames`。
   - **备选取舍**：若彻底移除高层按帧写入口、只留 `animation.set`，助手在改奔跑姿态（15~25 根骨骼）或调机位 `look_at` / `yaw_deg` 时必须自行计算四元数并在多帧手抄几十条原姿态锚点，极易漏骨或算错。`frame + preserve_frames` 让 `edit_scene` 零依赖 `timeline.markers`（概念 100% 解耦），同时继续复用服务端的 `look_at` / `yaw_deg` / `pose` 展开与精确按帧锚定。
4. **按任意帧摄像机导出复用既有 `based_on.frame`，指纹版本 `v1:` 零升级**
   - **采用方案**：手动导出 `shots[].frame` 与助手 `export_shots` 的 `frame` 均为可选整数（缺省 `0`）；落位时写入既有的 `SceneExportBasedOn.Frame`；过时校验 `creativecanvas.ExportSource` 补传 `Frame`，`creativescene.shotNow` 在 `MarkerID == ""` 时返回 `(src.CameraObjectID, src.Frame, true)` 并将 `Frame` 纳入去重缓存键。
   - **取舍理由**：既有 JSON 结构 `based_on` 已有 `frame,omitempty` 字段，历史未写 `frame` 的节点解码为 `0`，与旧行为逐字节等价，无需数据库迁移、无需升级 `v1:` 指纹。
5. **同帧多分镜采用「单帧聚合书签 + 原地浮层」交互，而非多行堆叠标尺**
   - **采用方案**：标尺分镜行维持固定单行高度（`26px`），同帧 ≥ 2 个分镜自动收束为单枚带数量角标（如 `全景 +1`）的聚合书签，点击原地展开轻量浮层管理该帧全部机位分镜；播放「随分镜切相机」优先保活当前同帧机位，否则切帧内首个有效机位。
   - **取舍理由**：避免同帧多机位造成标尺高度抖动或标签重叠遮挡，保持底部时间线紧凑且不侵占 3D 视口高度。

---

## 领域模型与业务规则

### 正交两层模型与所有权

```text
SceneDocument (revision, unit_revs)
├── 动画数据层（纯时间线，完全独立于分镜）
│   ├── timeline.fps / timeline.range        → unit: timeline
│   ├── scene.animation[environment.*]       → unit: environment
│   ├── scene.animation[render.*]            → unit: render
│   ├── objects[].animation[transform.*|vis] → unit: object:<id>
│   └── objects[].animation[camera|light|pose] → unit: object:<id>:content
└── 业务书签层（只读消费时间线帧号，绝不反向改写关键帧）
    └── timeline.markers[] = { id(smk_*), name, frame(0..100000), camera_object_id } → unit: timeline
```

### 业务不变量

| 编号 | 不变量 | 保证层级 |
|---|---|---|
| **I1** | 关键帧读写与本地草稿**零依赖** `timeline.markers`：无论 0 分镜还是 N 分镜，编辑语义、自动关键帧、草稿保存与 Dope Sheet 行为一致 | 前端 `keys.ts`/`sceneStore.ts` + 后端 `ops.go`/`type.go` |
| **I2** | 任意分镜操作（新建、重命名、换绑、挪帧、删除）**只写 `timeline` 单元**，绝不改动任何 `scene.animation` / `objects[].animation` | 前端 `keys.ts` + 后端 `agent_shots.go` |
| **I3** | 同一帧允许存在多个分镜；`timeline.markers` 按 `frame` 非降序稳定存储（同帧保序），`id` 场景内唯一且不复用，总数 ≤ 200 | 后端 `channels.go` / `ops.go` |
| **I4** | 新增分镜或改绑分镜 `camera_object_id` 时必须非空且指向修改后场景中有效 `kind = camera` 物件；无摄像机禁止建分镜。事后删机位或历史空机位允许留存不阻塞其他分镜编辑，但换绑前禁止导出与按分镜回看 | 前端 `SceneEditor.tsx`/`TimelinePanel.tsx` + 后端 `channels.go`/`exports.go`/`jobs.go` |
| **I5** | 导出节点过时判定：有 `marker_id` 按分镜当前帧与当前绑定机位求值；无 `marker_id` 按 `based_on.frame`（旧节点缺省 `0`）与 `camera_object_id` 求值；指纹 `v1:` 与存量导出图逐字节兼容 | 后端 `creativecanvas/scene_exports.go` + `creativescene/fingerprint.go` |
| **I6** | 助手 `edit_scene(frame, preserve_frames?)` 仅操作纯帧号与属性单元，不读 `timeline.markers`、不触及 `timeline` 单元；带 `frame` 禁止全局结构操作与不可动画全局字段变更 | 后端 `creativescene/agent.go` / `agent_shots.go` |

### 关键内部结构变更（不含已写入 `contracts.md` 的公开 DTO）

- **后端 Go**：
  - `creativescene.ReadInput`：`Shot string` → `Frame *int`；`SceneRead`：`AtShot string` → `AtFrame *int`，增 `Animation map[string]Channel`；`ObjectView` 增 `Animation map[string]Channel`。
  - `creativescene.EditInput`：`Shot string` → `Frame *int` + `PreserveFrames []int`。
  - `creativescene.ExportShot`：增 `Frame *int \`json:"frame,omitempty"\``；`ExportRequest` & `ExportJobInput` 增 `Frame *int \`json:"frame,omitempty"\``。
  - `creativecanvas.ExportSource`：增 `Frame int`（由 `exportSource(n)` 从 `SceneExportBasedOn.Frame` 填充）。
  - `creativescene.animationPatch`：删除 `MarkerID *string`。
- **前端 TS**：
  - `keys.ts`：删除 `ShotEdit`、`isolateShotKeys`、`onlyInShot`、`onlyInShotEdit`、`rebaseShotEdit`、`unitChangedOnlyByShotMove`、`duplicateShot`；保留极简纯书签函数 `addShot(scene, shot)`、`moveShot(scene, id, frame)`、`removeShot(scene, id)`（均只产出单条 `set_timeline`），保留 `poseBaseWithoutChannel`。
  - `sceneStore.ts`：`ActiveDraftMeta` 删除 `markerID`、`freeFrame`、`detachedShot`（仅保留 `lightOrigins`、`reviewItems`）；草稿桶键统一为 `frame:${frame}`；删除 `linkShotKeys`；新增编辑器本地 `activeMarkerID: string | null` 供同帧多分镜统一选中态。
  - `pose/shelfGesture.ts` & `pose/PosePanel.tsx`：`BlendContext` 与 `PoseEditContext` 删除 `shotID` 字段（保留 `documentID` / `objectID` / `modelKey` / `frame` 与骨骼漂移校验）。
  - `dopeSheet.ts`：新增 `MarkerGroup = { frame: number; markers: Marker[] }` 与 `groupMarkersByFrame(markers)`；更新 `playbackCameraAt(markers, objects, prevFrame, nextFrame, activeCamera)` 支持同帧多分镜不抖动。
  - `ExportDialog.tsx` & `host/exportShots.ts`：`ExportPlan`、`Target`、`ShotImage` 新增可选 `frame?: number`（仅按摄像机导出时携带并贯通至 `shotsOf`）；`ExportDialog` 维护分模式独立勾选集合（有分镜时 `byShot` / `currentFrame`，无分镜时默认 `currentFrame`），按目标帧求值展示镜头焦距摘要。
  - `creative-canvas/editor/agentScene.ts`：`extractRunEvidence` 支持解析新 `edit_scene` 的顶层数值 `frame` 生成 L1/L3 定位证据（保留历史 `args.shot` 兼容读取），新版纯书签 `add/update/remove_shot` 仅归入 `timeline` 单元。

---

## 模块职责与协作

### 端到端主流程

1. **手动时间线编辑**：视口/属性栏修改 → `SceneEditor.edit` → `routeEdit(scene, ops, t)`（纯按 `keyed` 与 `autoKey` 分流，零分镜判断）→ 若有本地草稿按 `frame:${frame}` 入 `sceneStore` 草稿池；若需保存则经 `intents.ts` → `sync.ts` → `POST /creative/documents/{id}/commands` → `sceneType.Touched`/`Apply`（纯单元并发）。
2. **分镜书签管理**：点击「新建分镜」（当前帧）→ 检查 `cameras.length > 0`（无摄像机 `notify` 拒绝）→ `addShot` 仅发 `set_timeline` → `checkMarkerCameras(before, after)` 校验 → 标尺按 `groupMarkersByFrame` 渲染单书签或聚合书签 + 原地浮层。
3. **按分镜 / 当前帧导出与过时计算**：`ExportDialog`（或 `host/executor.ts` 认领 `export_shots`）→ `exportShots.ts` 按分镜帧或 `plan.frame` 调 `evaluateAt` 渲染上传 → `POST /scene-exports` 或 `completeExport` → `placeExportsInTx` 算 `v1:` 指纹并写 `based_on.{marker_id, frame, camera_object_id}` → 读画布时 `creativecanvas.exportSource` 透传 `Frame` → `creativescene.Check` / `shotNow` 计算过时。
4. **AI 助手按分镜坐标改镜**：`read_scene` 读 `timeline.shots` 与物件 `animation` → 定位目标分镜 `(frame, camera_object_id)` → `edit_scene(frame=10, preserve_frames=[30], operations=[...])` → `expandAtFrame` 校验无全局变更并调用 `isolateFrameKeys` 展开为纯 `animation.set` → `CommandInTx` 仅写受影响属性单元 → `render_view(shot=marker_id)` 或 `render_view(camera_object_id, frame)` 验看 → 前端 `agentScene.ts` 凭顶层 `frame` 为改动清单生成 L1/L3 精准跳帧选骨定位。

### 模块职责表

| 模块 / 层 | 职责与边界 | 关键符号 | 状态归属 | 依赖方向 | 代码位置 |
|---|---|---|---|---|---|
| 场景领域校验与命令 | 分镜同帧排序、新增/改绑机位必填、删机位防死锁、移除 `marker_id` | `validateTimeline`、`checkMarkerCameras`、`sceneType.Touched`/`Apply` | 快照 `scene.timeline` / `animation` | 被 `creativedocument` 与 `agent` 调用 | `backend/internal/creativescene/{channels,ops,type}.go` |
| 场景导出与过时 | 支持 `camera_object_id + frame` 落位与过时校验、客户端任务 `frame` 透传 | `ExportShot`、`placeExportsInTx`、`shotNow`、`CreateExportJobInTx`、`completeExport` | `creative_scene_jobs` / 派生过时 | `creativescene` → `creativecanvas`（写）；`creativecanvas` 端口回调 `creativescene`（读） | `backend/internal/creativescene/{exports,fingerprint,jobs,jobs_complete}.go`、`backend/internal/creativecanvas/scene_exports.go` |
| 场景助手领域与工具 | `read_scene(frame)` + 返回关键帧、`edit_scene(frame, preserve_frames)`、纯书签 `add/update/remove_shot`、`export_shots(frame)` | `AgentReadInTx`、`AgentEditInTx`、`expandAtFrame`、`isolateFrameKeys`、`sceneTool` | 无状态，走文档行锁 | `creativeagent` → `creativescene` | `backend/internal/creativescene/{agent,agent_shots}.go`、`backend/internal/creativeagent/{scene_tool_schema,scene_tools}.go`、`instructions/base.md` |
| 前端时间线、姿态上下文与状态 | 纯时间线 `routeEdit`/`insertKeys`、纯帧号草稿池、`activeMarkerID`、同帧分镜聚合与切机位、清理 `shotEdit`/`shotID` 耦合及 409 防覆写 | `routeEdit`、`insertKeys`、`groupMarkersByFrame`、`playbackCameraAt`、`reconcileDrafts`、`blendSessionFailure` | 编辑器本地 UI 状态（Zustand） | `SceneEditor` → `timeline/*`、`pose/*` & `state/*` | `frontend/src/creative-scene/timeline/{keys,dopeSheet}.ts`、`state/{sceneStore,intents,sync}.ts`、`pose/{shelfGesture.ts,PosePanel.tsx}` |
| 前端编辑器、导出与改动定位 UI | 当前帧建分镜、无相机拒建、删相机提醒、聚合书签浮层、工具栏插帧统一分派、输出/导出双模式、`agentScene` 按帧定位 | `TimelinePanel`、`OutputPanel`、`ExportDialog`、`StatusBar`、`SceneEditor`、`exportShots`、`extractRunEvidence` | 本地浮层/表单状态 | UI → `timeline/*` & `host/exportShots.ts`；画布助手 → `agentScene.ts` | `frontend/src/creative-scene/{SceneEditor.tsx,scene.css}`、`timeline/TimelinePanel.tsx`、`panels/{OutputPanel,ExportDialog,StatusBar}.tsx`、`host/{exportShots,executor}.ts`、`frontend/src/creative-canvas/editor/agentScene.ts` |

---

## 关键机制

### 1. 分镜写入校验与删机位防死锁（AC-3、AC-4、AC-7）

`validateTimeline(t)` 移除 `m.Frame == t.Markers[i-1].Frame` 报错，仅保留 `m.Frame < t.Markers[i-1].Frame`（写前在 `setTimelineOp.apply` 以 `slices.SortStableFunc` 按 `Frame` 升序稳定排序，同帧保持写入顺序）与 ID 唯一、名称长度、数量 ≤ 200、帧域 `0…100000` 校验。

`checkMarkerCameras(beforeMarkers, after)` 保留在 `type.go` 全部操作应用完成后执行（仅当 `c.markers == true`，批前冻结 `beforeMarkers: map[markerID]cameraID`），逐条判定 `after.Timeline.Markers`：

| `m.ID` 在 `beforeMarkers` 是否存在 | `m.CameraObjectID` 相对 `beforeMarkers` 是否变化 | `m.CameraObjectID` 值 | 判定结果 |
|---|---|---|---|
| 不存在（新增） | — | `""` 或在 `after.Objects` 中不存在 / 非 `camera` | **400 `validation_failed`**（字段指向 `camera_object_id`） |
| 存在 | 变化（改绑） | `""` 或在 `after.Objects` 中不存在 / 非 `camera` | **400 `validation_failed`** |
| 不存在或变化 | — | 在 `after.Objects` 中存在且为 `camera` | **通过** |
| 存在 | 未变化 | 在 `after.Objects` 中存在但非 `camera` | **400 `validation_failed`** |
| 存在 | 未变化 | `""`（历史空机位）、在 `after.Objects` 中存在且为 `camera`，或在 `after.Objects` 中不存在（早先或同批被删机位） | **通过（留存不阻塞）** |

批后校验保证同批「新增相机 + 新建分镜」无论 op 顺序如何均能通过，且历史恢复（`restore.go`）不经 `setTimelineOp` 写入守卫，继续允许恢复旧快照时间线。前端侧补充：① 点击「新建分镜」若 `cameras.length === 0`，直接 `notify('场景里还没有摄像机，请先添加摄像机再创建分镜')` 并返回；② 删除物件（`remove_objects`）时，用 `subtree` 计算被删集合内被分镜引用的摄像机对应的分镜数 `n > 0`，提交后 `notify('已删除摄像机，有 n 个分镜需重新绑定机位')`；③ `TimelinePanel.tsx` 与 `OutputPanel.tsx` 的换绑摄像机下拉移除可选的空串项（仅对历史空串或已删机位展示禁用的占位项）。

### 2. 前端纯时间线编辑分流与纯帧号多帧草稿池（AC-1、AC-2、AC-7）

#### `routeEdit` 纯化规则

```text
对每一项可动画属性修改 (id, path, newValue)：
  keyed = (该路径已有关键帧数量 > 0)
  if autoKey:
      // 彻底移除 markers.length 判断！无论 0 分镜还是 N 分镜、无论有无通道：
      before = keyed ? base : (baseline[id][path] ?? base)
      restoreBase(before)
      clearDraftAndBaseline(id, path)
      emit animation.set += { path, frame: t.frame, value: newValue, interp }  // 仅写当前帧，无 marker_id
  else if keyed:
      restoreBase(base)
      unkeyed[id][path] = newValue                                             // 进入当前帧本地草稿
  else:
      // 无通道 + 关自动关键帧：直接改基础值，并始终记录修改前 baseline（不再看 markers.length）
      if baseline[id][path] === undefined:
          baseline[id][path] = base
      keepBaseWrite(newValue)
```

- **与 `scene-pose-library` 基线协同**：`scene-pose-library` 现已合入 `develop`，保留 `TimelineEdit.poseBaseWithoutChannel` 与 `state/undo.ts` / `SceneEditor.tsx` 中的 `coupledID` 混合通道耦合一步撤销/失败回滚语义；同时移除 `pose/shelfGesture.ts`（`BlendContext.shotID`）、`pose/PosePanel.tsx`（`PoseEditContext.shotID` 与 `contextKey`）和 `SceneEditor.tsx` 中的 `shotID` 校验，仅冻结 `documentID` / `objectID` / `modelKey` / `frame` 与骨骼起值漂移检查（同帧删改书签不取消姿态预览或数值编辑）。
- **`insertKeys` / `insertKeyTargets`**：永远只在 `t.frame` 写入单帧关键帧，不再接收 `shot` / `freeFrame` / `markerID`；首次打帧若存在 `baseline[id][path]`，同批将基础值还原为 `baseline`（无 `adopted` 误导提示）。
- **`sceneStore` 草稿池与 409 防覆写**：每个草稿桶键唯一为 `frame:${frame}`（`activeBucketKey(frame)`）；`reconcileDrafts` 彻底删除分镜迁移与 `detachedShot` 分支，仅保留灯光换型强度换算 / 跨量纲 `needsReview` 与 `pruneEdits` / `forgetUnits`；`TimelinePanel` 底部草稿条与 `StatusBar` 胶囊移除 `detachedShot` 禁用逻辑。对含完整 `markers[]` 的 `set_timeline` 409 冲突，`sync.ts` 禁止覆写式「重新应用我的修改」，刷新最新分镜列表并提示重新操作，避免覆盖其他标签页新建的分镜。

### 3. 当前帧建分镜、同帧多分镜聚合书签与播放切机位（AC-4）

- **建分镜与统一当前分镜焦点（`activeMarkerID`）**：`newShot()` 直接取 `frame = ui.getState().frame`，若 `cameras.length === 0` 则提示拒绝；否则用 `shotCamera()`（优先级：`cameraView` → 活动选中相机 → `lastCamera` → 首台相机）构造 `{ id: newMarkerID(), name: '', frame, camera_object_id }`，仅提交 `set_timeline` 并将编辑器本地 `activeMarkerID` 指向新分镜 ID。`activeMarkerID` 统一驱动标尺浮层、工具栏分镜编辑区与 `OutputPanel.tsx` 的当前选中态（`aria-current` 仅落到唯一活动分镜；删除后按同帧稳定顺序回退，无同帧分镜则置空）。
- **同帧聚合与浮层状态机**：
  - `groupMarkersByFrame(markers)` 按 `frame` 聚合为 `MarkerGroup[]`（保留帧内稳定顺序）。
  - `group.markers.length === 1`：渲染单枚紧凑截短书签按钮（悬停显示全名），左键单击跳帧切机位并设为 `activeMarkerID`（机位已删时允许选中换绑但禁止回看并提示，不静默停留在上一台相机视角），拖动水平挪帧（允许落在任何 `0..100000` 帧，**不再报同帧碰撞 `aria-invalid`**，松手后若目标帧已有其他分镜则自然并入同帧），右键打开分镜菜单（跳转 / 重命名 / 换绑摄像机 / 删除；移除「复制分镜」入口）。
  - `group.markers.length > 1`：标尺该帧位渲染单枚聚合书签（文案 `${firstTitle} +${count - 1}`，带角标计数与「含已删机位」警示态）；点击原地弹出该帧分镜浮层（`menu.kind === 'shotGroup'`），列出该帧全部 `markers`（每条显示名称、机位名或「机位已删」徽标、激活态）：
    - 单击某条 → 设为 `activeMarkerID` 并跳到该帧、切换 `cameraView` 到该条绑定的有效机位（机位已删时提示先换绑，不静默切镜）；
    - 行内操作 → 重命名、换绑摄像机（无可选空串项）、内联帧号输入挪帧（允许挪去任意帧）、删除（删除该帧最后一条后焦点优雅回落标尺/时间线，`Esc` 走单层退栈）；
    - 浮层底部按钮「在此帧新建分镜」→ 直接在本帧再挂一台机位。
  - 工具栏当前帧分镜控件区：若当前帧有 1 个分镜直接展示名称 + 机位选择器 + 删除；若有多个分镜则先展示一个紧凑 `DarkroomSelect`（绑定 `activeMarkerID`，选项带机位名防重名混淆）+ 对应名称/机位/删除。
  - 工具栏「插入关键帧」与折叠播放条：工具栏「插入关键帧」按钮与 `I` 快捷键共用同一上下文分派函数（姿态模式走 `insertBoneKeys`，含空选区待存姿态路径；非姿态模式走 `insertCurrentKeys` 并按属性页签禁用与提示，如「输出与导出」页禁用）；底部折叠态紧凑播放条（`!u.bottomOpen`）复用既有 `adjacentKeyFrame` 改为「上一关键帧 / 下一关键帧」，按各方向有无关键帧独立禁用。
- **播放态切机位 `playbackCameraAt(markers, objects, prevFrame, nextFrame, activeCamera)`**：
  1. 在开播（`sceneStore.ts:437`）与跨帧（`SceneEditor.tsx:403`）两处均传入当前 `cameraView` 作为 `activeCamera`。
  2. 找到 `frame <= nextFrame` 的最大分镜帧 `nextGroupFrame`（及该帧下所有有效绑定摄像机的分镜列表 `group`）；若该帧所有分镜机位均已删除或无有效机位则安全跳过返回 `null`。
  3. 若 `prevFrame !== null` 且 `latestShotFrameAtOrBefore(markers, prevFrame) === nextGroupFrame`，说明仍在同一分镜帧区间内，返回 `null`（不抢夺摄影师手动环绕或已选同帧机位）。
  4. 刚进入或跨越到新的 `nextGroupFrame` 时：若 `activeCamera` 恰好在 `group` 的有效绑定机位集合中，返回 `activeCamera`（不抖动）；否则返回 `group[0].camera_object_id`。

### 4. 按分镜 / 按任意帧摄像机导出与 `v1:` 过时追踪（AC-5）

- **前端 `ExportDialog` 模式切换与勾选规则**：
  - 有分镜时顶部提供分段切换：`按分镜（N）`（默认） / `当前帧（第 F 帧）`；无分镜时直接进入 `当前帧（第 F 帧）` 列出全部摄像机；打开时冻结当前展示帧号 `F`。
  - **独立选择状态**：分别维护 `byShot` 与 `currentFrame` 两套勾选集合（切换模式再切回不丢失勾选）；来自 `OutputPanel` 的 `initialSelectedIDs` 仅初始化对应模式。
  - **坏机位统一规则与按帧镜头摘要**：机位已删的分镜项在列表中保留显示「机位已删，需换绑」且禁用勾选（不妨碍导出其他有效分镜，也不妨碍切至「当前帧」导出有效摄像机）；仅当当前模式下有效目标数为 `0` 时禁用「导出」按钮并提示换绑或添加摄像机。每行分镜与当前帧摄像机的镜头参数摘要（焦距、光圈、画幅）按各自目标帧求值展示。
  - 选 `当前帧` 导出时，构造 `ExportPlan = { cameraObjectIDs: ids, frame: frozenFrame, passes: kinds }`。
- **渲染端 `host/exportShots.ts` 与 `host/executor.ts`**：
  - `targetsOf` 按摄像机导出时取 `frame = plan.frame ?? 0`（不再写死 `0`），按该帧调用 `evaluateAt(doc.scene, frame)` 计算画幅与画面；并将 `frame` 贯穿 `Target` → `ShotImage` → `shotsOf`，确保手动导出与任务完成回报两条路径均提交 `shots: [{ camera_object_id, ...(frame ? { frame } : {}), images }]`。
  - `executor.ts` 认领 `export_shots` 任务时，把 `request.frame` 透传进 `ExportPlan.frame`，经同一 `shotsOf` 在完成回报中回传 `shots[].frame`。
- **后端校验、落位与过时追踪**：
  - `jobs.go`（`CreateExportJobInTx`）：先展开默认目标（省略 `shots` 与 `camera_object_ids` 时有分镜展开为分镜、无分镜展开为摄像机），**再校验**若展开结果为分镜模式且传入了 `frame`（含显式 `0`）则返回 `400 validation_failed` 拒绝。
  - `validateShots`：若项含 `MarkerID != ""` 且 `Frame != nil` 返回 400；若 `Frame != nil` 且 `*Frame < 0 || *Frame > maxFrame` 返回 400。
  - `resolveShot`：按摄像机导出时返回 `exportShot{frame: deref(s.Frame), camera: s.CameraObjectID}`；节点标题非 0 帧时在相机名后附 ` · 第 N 帧`（避免同一相机不同帧导出同名混淆）。
  - `placeExportsInTx`：始终把 `shot.frame` 写入 `SceneExportBasedOn.Frame`（第 0 帧因 `omitempty` 省略，与旧节点一致）。
  - `completeExport`：摄像机模式一律双向核对 `deref(req.Frame) == deref(s.Frame)`（既防旧渲染端漏报非零帧，也防未指定帧的 0 帧任务误报非零帧），不一致直接返回 `400 validation_failed` 不消费上传。
  - `creativecanvas/scene_exports.go`：`exportSource` 透传 `Frame: b.Frame` 至 `ExportSource.Frame`；`creativescene/fingerprint.go` 将 `Frame` 加入 `shot` 去重键（`MarkerID == ""` 时生效），`shotNow` 对 `MarkerID == ""` 返回 `(src.CameraObjectID, src.Frame, true)`。

### 5. AI 助手「读分镜坐标 + 纯按帧写关键帧」与改动面板定位（AC-6）

- **`read_scene`（`AgentReadInTx`）**：
  - 入参将 `shot` 替换为 `frame`（可选整数 `0…100000`）；复用 `rejectNullKey` 拒绝显式 `"frame": null`；若入参携带未知/旧键 `shot` 则在参数解析层直接拒接并返回明确提示（「`shot` 参数已移除，请先从 `timeline.shots` 读取分镜的 `frame`，再传 `frame` 读取该帧」）。
  - `SceneRead` 返回 `AtFrame *int`（传 `frame` 时有值）、`Timeline`（`shots[]` 含 `id/name/frame/camera_object_id/camera_name` 与更新后的 `Note`）以及场景级 `Animation map[string]Channel`（有场景通道时返回）。
  - `ObjectView` 新增 `Animation map[string]Channel`（在详情模式下按 ID 从存储快照填充原始 `Animation`，即使传了 `frame` 读求值状态也同步附原始 `Animation`）。`fit()` 体积裁剪顺序明确为：`code` → `objects[].animation` → 顶层 `animation` → 物件细节 → 尾部物件；凡裁剪完整关键帧数组时始终保留目标帧求值结果与 `animated` 通道路径清单，并在 `note` 明确提示关键帧已省略，建议缩小 `object_ids` 或用 `read_scene(frame=...)` 按需读取特定帧求值（不新造二级动画分页协议）。
- **`edit_scene`（`AgentEditInTx` + `agent_shots.go` + `scene_tools.go`）**：
  - **回执重放优先于新参数解析**：在 `scene_tools.go`（`editScene` / `exportShots`）中，先按既有 `toolOperation` 执行 `executor.Lookup` 重放升级前已提交步骤的回执；仅无回执的新执行进入 `strictArguments` 参数解析。
  - 参数解析层显式拦截已移除键（`shot`、`objects[].only_in_shot`、`add_shot.copy_from`）及显式 JSON `null`（`"frame": null`、`"preserve_frames": null`），返回明确中文提示，防 `frame: null` 误落全局基础值写入。
  - `add_shot` / `update_shot` / `remove_shot` 纯化为 `expandShotList`：仅构造 `set_timeline`（不读不写任何 `animation` 通道）；`add_shot` 强制校验 `frame`（必传且 `0…100000`）与 `camera_object_id`（必传且指向有效摄像机），允许与已有分镜同帧；`update_shot` / `remove_shot` 均不触碰关键帧。
  - 纯按帧写入参数：`frame *int`（`0…100000`）与 `preserve_frames []int`（仅当 `frame != nil` 时允许，去重后最多 200 项，每项 `0…100000`，自动忽略等于 `*frame` 的项）：
    - 校验顺序：带 `frame` 时拒绝 `add_objects` / `remove_objects` / `reparent_objects` / `set_instance_model` / `derive_model` / `add_shot` / `update_shot` / `remove_shot` / `revert_run`，也拒绝操作内自带显式 `animation` 字段；仅允许 `update_objects`、`set_environment`、`set_render`。
    - 先在 `shown = EvaluateAt(scene, *frame)` 上执行 `resolveLookAt`（仅 `look_at` 依赖该帧世界位置；`yaw_deg` 仍在 `prepareAgentObjects` 按绝对局部 Y 角展开）。
    - `expandAtFrame` 对每个修改的可动画字段调用 `isolateFrameKeys(beforeKeys, base, spec, *frame, preserveFrames, value)`：
      - `len(preserveFrames) == 0`：仅产出 `{frame: *frame, value, interp}`；
      - `len(preserveFrames) > 0`：先计算修改前每个 `pf` 的采样值 `want[pf]`，插入目标帧后再迭代检查每个 `pf` 的修改后采样值，凡变化者自动锚定 `want[pf]`（逻辑复用并泛化原 `isolateShotKeys`，完全去掉 `markers` 参数与 `MarkerID` 赋值）。
    - 若某项改动了不可动画的全局字段（如 `light.cast_shadow`、`sky.kind`、`render.engine`），整批返回 400 并指出字段与「请不带 `frame` 单独提交」；原样回传的未变全局字段自动忽略。
    - `baselineUnits` 与 `expected` 仅包含实际触及的属性单元，**绝不附加 `timeline`**（不引入额外 `timeline` 并发锁，避免改分镜列表阻塞关键帧写入）。
- **工具说明、指令与改动面板定位更新**：
  - 更新 `scene_tools.go` 工具描述与 `instructions/base.md`：① 分镜只是 `(名称, 帧号, 摄像机)` 书签，多轮操作用稳定 `smk_` ID 核对坐标（显示序号会随插镜变化）；② 改指定分镜时先 `read_scene` 查帧与机位，再用 `edit_scene(frame=..., preserve_frames=[...])` 按帧写入（`preserve_frames` 保护其他帧；同帧双机位各自相机独立、人物与环境共享，仅当创作者明确要求只改同帧其中一镜且不动另一镜的共享属性时提醒并询问同改或先挪帧）；③ 创作者仅说「在当前帧…」而未给帧号时先询问帧号、勿默取第 0 帧；④ 改完按分镜回看可用 `render_view(shot=marker_id)` 或 `render_view(camera_object_id, frame)`。
  - 更新 `frontend/src/creative-canvas/editor/agentScene.ts`：`extractRunEvidence` 新增识别 `edit_scene` 顶层数值 `args.frame` 提取目标帧、属性路径与骨骼以维持 L1/L3 精准跳帧选骨定位（保留历史运行 `args.shot` 兼容解析）；纯书签 `add/update/remove_shot` 仅归入 `timeline`（不再误标 `environment` / `render` 为 `unknown`）。

---

## 接口与数据契约

- **契约状态**：**破坏（BREAKING）+ 扩展**
- **契约引用与变更**：所有正式定义与示例已写入 [contracts.md](contracts.md)（共 10 项 `MODIFY` delta）：
  1. `glossary: MODIFY 分镜`（重定义为高层业务书签、允许同帧、强制绑定机位、与关键帧零耦合）
  2. `glossary: MODIFY 关键帧通道`（清理「分镜 2 即第 2 帧」旧例为纯帧号表述）
  3. `architecture: MODIFY 场景模块`（更新模块边界与导出/草稿数据流）
  4. `data: MODIFY 场景时间线`（允许同帧多分镜、收紧新增/改绑机位校验、确立零副作用规则）
  5. `data: MODIFY 导出图来源`（按摄像机导出支持非 0 `based_on.frame` 及过时求值）
  6. `data: MODIFY 场景客户端任务`（`export_shots` 增可选 `frame`）
  7. `api: MODIFY 场景时间线命令`（**BREAKING** 移除 `AnimationPatch.marker_id`、收紧分镜写入机位必填、放开同帧）
  8. `api: MODIFY 导出分镜`（`shots[]` 增可选 `frame`）
  9. `api: MODIFY 完成场景客户端任务`（`export.shots` 同步校验按摄像机导出时的 `frame` 与请求帧一致）
  10. `api: MODIFY 助手场景工具的输入与写入结果`（**BREAKING** `read_scene(frame)`、`edit_scene(frame, preserve_frames)`、移除 `shot`/`only_in_shot`/`copy_from`、`export_shots(frame)`）
- **兼容矩阵**：
  - **数据持久化**：无 DB 迁移；存量快照（含空机位分镜）与存量画布导出节点（无 `based_on.frame`）100% 兼容，指纹版本保持 `v1:`。
  - **前后端上线**：因移除 `AnimationPatch.marker_id` 与收紧新分镜机位必填，前后端同版本部署；`api/openapi.yaml` 同步更新并运行 `make generate`。

---

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `api/openapi.yaml` | 修改 | 更新 `CreativeSceneTimeline`、`CreativeSceneMarker`、`CreativeSceneAnimationPatch`（删 `marker_id`）、`CreativeSceneExportShots`（加 `frame`）并同步 `make generate` 生成物 |
| `backend/internal/platform/httpapi/api.gen.go` | 修改 | `make generate` 生成物同步 |
| `backend/internal/shootplanning/httpcontract/api.gen.go` | 修改 | `make generate` 生成物同步 |
| `frontend/src/api/schema.d.ts` | 修改 | `make generate` 生成物同步 |
| `backend/internal/creativescene/channels.go` | 修改 | `validateTimeline` 允许同帧多分镜、`checkMarkerCameras(beforeMarkers, after)` 实现新增/改绑机位必填与既有未变项防死锁 |
| `backend/internal/creativescene/ops.go` | 修改 | `animationPatch` 删除 `MarkerID` 及其校验，`setTimelineOp.apply` 仅稳定排序并标记 `c.markers = true` |
| `backend/internal/creativescene/type.go` | 修改 | `sceneType.Touched`/`Apply` 删除 `markerAnimations`/`checkMarkerAnimations` 与 `timeline` 只读依赖；批前冻结 `beforeMarkers`，批后调用 `checkMarkerCameras(beforeMarkers, &s)` |
| `backend/internal/creativescene/exports.go` | 修改 | `ExportShot` 增 `Frame *int`，`validateShots`/`resolveShot`/`placeExportsInTx` 支持按任意帧摄像机导出并写入 `based_on.frame` |
| `backend/internal/creativescene/fingerprint.go` | 修改 | `Check`/`shotNow` 在无 `marker_id` 时使用 `src.Frame` 求值并纳入缓存键 |
| `backend/internal/creativescene/jobs.go` | 修改 | `ExportRequest`/`ExportJobInput`/`CreateExportJobInTx` 新增可选 `Frame *int`，先展开目标再校验与分镜模式互斥 |
| `backend/internal/creativescene/jobs_complete.go` | 修改 | `completeExport` 双向核对并透传按摄像机导出的 `frame`（含缺省 0） |
| `backend/internal/creativecanvas/scene_exports.go` | 修改 | `ExportSource` 增 `Frame int`，`exportSource` 透传 `b.Frame` |
| `backend/internal/creativescene/agent.go` | 修改 | `ReadInput`/`SceneRead`/`ObjectView`/`AgentReadInTx`/`fit` 切换 `frame` 并返回/按预算优雅裁剪关键帧；`EditInput`/`AgentEditInTx` 切换 `frame`/`preserve_frames` 并移除 `timeline` 额外依赖 |
| `backend/internal/creativescene/agent_shots.go` | 修改 | 纯化 `expandShotList`（零关键帧副作用、`add_shot` 必填 `frame` 与有效机位、删 `copy_from`），将 `expandAtShot`/`isolateShotKeys` 重构为 `expandAtFrame`/`isolateFrameKeys` 并移除 `onlyInShot` |
| `backend/internal/creativeagent/scene_tool_schema.go` | 修改 | 移除 `only_in_shot`/`copy_from`，更新 `add_shot`/`update_shot`/`remove_shot` 字段描述 |
| `backend/internal/creativeagent/scene_tools.go` | 修改 | 更新 `read_scene`/`edit_scene`/`export_shots` 入参 schema、拒绝旧参数与显式 `null`，并将 `strictArguments` 移至已有回执 `Lookup` 之后 |
| `backend/internal/creativeagent/instructions/base.md` | 修改 | 补充「分镜是只读坐标书签、稳定 ID 核对、同帧共享属性澄清、未指定帧号先询问、`edit_scene(frame, preserve_frames)` 写入与回看」指引 |
| `frontend/src/creative-scene/timeline/keys.ts` | 修改 | 纯化 `routeEdit`（移除 `markers.length` 耦合，保留 `poseBaseWithoutChannel`）、`insertKeys`/`insertKeyTargets`（移除分镜锚点）、`addShot`/`moveShot`/`removeShot`（仅写 `set_timeline`）；删除 `isolateShotKeys`/`onlyInShot`/`rebaseShotEdit`/`unitChangedOnlyByShotMove`/`duplicateShot` |
| `frontend/src/creative-scene/timeline/dopeSheet.ts` | 修改 | 新增 `groupMarkersByFrame`、更新 `playbackCameraAt` 支持同帧多分镜无抖动切机位并跳过全坏机位组、移除 `interpHintFrames` 对分镜的隐式耦合展示 |
| `frontend/src/creative-scene/timeline/TimelinePanel.tsx` | 修改 | 重构分镜行为单书签 + 同帧聚合书签原地浮层（内联改帧号、删复制分镜、移除空机位可选项），接入 `activeMarkerID`，工具栏新增统一分派的「插入关键帧」并移除 `linkShotKeys` / `detachedShot` |
| `frontend/src/creative-scene/state/sceneStore.ts` | 修改 | 草稿桶纯化为按 `frame` 索引，新增 `activeMarkerID`，开播 `playbackCameraAt` 传 `cameraView`，移除 `markerID`/`freeFrame`/`detachedShot`/`linkShotKeys` |
| `frontend/src/creative-scene/state/intents.ts` | 修改 | 删除 `Intent.shotEdit`、`expectedUnits` 的 `marker_id` 分支与 `mergeShotEdits` |
| `frontend/src/creative-scene/state/sync.ts` | 修改 | 删除 `timeline`-only 409 `rebaseShotEdit` 自动重算分支；对含完整 `markers` 的 409 冲突禁用覆写式 `reapply` 并提示重新操作 |
| `frontend/src/creative-scene/pose/shelfGesture.ts` | 修改 | `BlendContext` 移除 `shotID` 字段与会话比对，保留 `frame` 与骨骼漂移校验 |
| `frontend/src/creative-scene/pose/PosePanel.tsx` | 修改 | `PoseEditContext` 与 `contextKey` 移除 `shotID` 依赖 |
| `frontend/src/creative-scene/panels/OutputPanel.tsx` | 修改 | 接入 `activeMarkerID` 替代 `m.frame === frame` 唯一高亮，移除可主动选中的空机位下拉项 |
| `frontend/src/creative-scene/panels/StatusBar.tsx` | 修改 | 移除 `detachedShot` 警告与阻止逻辑，草稿分组改按帧号清晰展示 |
| `frontend/src/creative-scene/panels/ExportDialog.tsx` | 修改 | 支持无分镜默认「当前帧」与有分镜在「按分镜 / 当前帧」间切换、分模式独立勾选集合、统一坏机位禁用规则、按目标帧求值展示焦距摘要并移除 `unkeyedDetachedCount` |
| `frontend/src/creative-scene/host/exportShots.ts` | 修改 | `ExportPlan` / `Target` / `ShotImage` / `shotsOf` 全链路透传按摄像机导出 `frame`，按 `plan.frame ?? 0` 求值并提交 `shots[].frame` |
| `frontend/src/creative-scene/host/executor.ts` | 修改 | `exportShots` 任务执行器透传 `request.frame` 并经 `shotsOf` 回传 |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 当前帧建分镜 + 无相机拒建 + 删相机提醒；`activeMarkerID` 联动与坏机位禁回看；共享「插入关键帧」分派；移除 `onlyInCurrentShot`/`copyShot`/`linkShotKeys`/`shotEdit`/`detachedShot` 与姿态 `shotID` 校验（保留 `coupledID`）；折叠播放条改 `adjacentKeyFrame`；接入导出当前帧模式与按帧镜头摘要 |
| `frontend/src/creative-scene/scene.css` | 修改 | 新增同帧聚合书签角标、分镜浮层与导出模式切换暗房样式（遵循 0 原生 `<select>`、0 `backdrop-filter`） |
| `frontend/src/creative-canvas/editor/agentScene.ts` | 修改 | `extractRunEvidence` 支持解析新 `edit_scene` 顶层数值 `frame` 生成 L1/L3 定位证据（保留旧 `args.shot` 兼容），纯书签操作仅归 `timeline` |

---

## 验证与交付

### 验收映射与完成判据

| 验收项 | 覆盖机制与失败路径 | 验证手段与目标测试集 |
|---|---|---|
| **AC-1** | 0 分镜自动关键帧、关自动关键帧切帧/播放草稿留存与记录 | `frontend/scripts/creative-scene-dope-sheet-playback.test.ts` + 新增/更新纯逻辑单测 + Chromium 时间线 E2E |
| **AC-2** | 建/挪/删分镜对关键帧零修改、分镜帧按 `I` 不补锚点、删分镜不阻断草稿 | 前端 `keys.ts`/`sceneStore.ts` 单测 + 后端 `agent_shots_test.go` + Chromium E2E |
| **AC-3** | 无相机前端拒建、后端 400、事后删机位提醒+不死锁+禁导出、历史空机位兼容 | 后端 `channels_test.go`、`timeline_test.go`、`exports_shots_test.go`、`jobs_shots_test.go` + 前端单测/E2E |
| **AC-4** | 同帧多分镜持久化、聚合书签无重叠与浮层交互、拖帧合并、播放切机位不抖动 | 后端 `timeline_test.go` + 前端 `dopeSheet` 单测 + Chromium 真实浏览器 E2E 布局/交互断言 |
| **AC-5** | 按当前帧摄像机导出（手动与助手）、`based_on.frame` 过时精准追踪、旧无 `frame` 节点 `v1:` 兼容、48 张超限拒检 | 后端 `exports_shots_test.go`、`fingerprint_internal_test.go`、`jobs_export_test.go`、`platform/httpapi/creative_scene_exports_test.go` + 前端 `ExportDialog`/`exportShots` 单测 |
| **AC-6** | `read_scene(frame)` 返回关键帧、`edit_scene(frame, preserve_frames)` 改分镜 1 保分镜 2、`timeline` 零变更、旧参数与混写全局字段拒接 | 后端 `creativescene/agent_shots_test.go`、`creativeagent/scene_tools_test.go`、`scene_export_tools_test.go`、`instructions_test.go` |
| **AC-7** | 拒绝 `animation.marker_id`、跨标签页并发改分镜与关键帧互不冲突、`make generate-check` 零漂移 | 后端 `timeline_test.go`、`concurrency_test.go`、`platform/httpapi` + `make generate-check` + 前端全套单测与 `creative-scene.e2e.mjs`/`creative-scene-dope-sheet-playback.e2e.mjs` 回归 |

### 交付顺序与并发协调

1. **阶段 1（契约与后端核心）**：先改 `api/openapi.yaml` + `make generate`，落地 `creativescene/{channels,ops,type,exports,fingerprint,jobs,jobs_complete}` 与 `creativecanvas/scene_exports.go`，跑通 `creativescene` / `creativecanvas` / `httpapi` 串行测试。
2. **阶段 2（AI 助手工具与指令）**：落地 `creativescene/{agent,agent_shots}.go` 与 `creativeagent/{scene_tool_schema,scene_tools}.go`、`instructions/base.md`，跑通 `creativescene` + `creativeagent` 场景工具与指令守卫测试。
3. **阶段 3（前端时间线、姿态协同、导出与改动定位 UI）**：落地 `timeline/*`、`state/*`、`pose/*`、`panels/*`、`host/*`、`SceneEditor.tsx`、`scene.css` 与 `creative-canvas/editor/agentScene.ts`，更新前端单测并跑真浏览器时间线、姿态架与导出回归 E2E（覆盖同帧书签零重叠、姿态耦合一步撤销、同帧删首镜不打断姿态预览及完整闭环）。
4. **基线与串行集成注意**：`scene-pose-library` 现已并入 `develop` 作为本变更开发基线；实施若在独立 worktree 中进行，须先经 owner 授权在主工作区提交本次 LTI 规格文档再切 worktree，收尾回主检出执行 `make check-merge` 门禁。
