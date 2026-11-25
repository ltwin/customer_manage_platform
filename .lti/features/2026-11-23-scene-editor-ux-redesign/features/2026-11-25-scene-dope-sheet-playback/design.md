# Change 详细设计：摄影表（Dope Sheet）与零丢稿实时播放（scene-dope-sheet-playback）

## 继承的设计

- **Epic 批准基线**：继承 [Epic: scene-editor-ux-redesign](../../proposal.md) 批准基线 **v2**（`designBinding.version = 2`，`delivers: []`），消费以下已批准条目：
  - `design:领域模型与业务规则`（重点承接 **U1** 双作用域自由关键帧、**U2** 单元归属与每批每单元一次、**U3** 兼容清理、**U6** 多帧草稿池零丢稿不变量、**U7** 29 项旧版交互零退化）；
  - `design:架构设计`、`design:技术选型`、`design:关键机制`（§1 5 档插值、§3 实时播放与多帧草稿池状态机、§5 桌面宽度收纳策略、§7 旧版 `TimelinePanel`/`ExportDialog`/`StatusBar` 落位）；
  - `design:未决事项` 第 1 条（`realtime_gi` + 多蒙皮角色 24fps 播放流畅度与停帧收敛衔接——**已完成实施前真实 Chromium Metal WebGPU 1/3/5 角色基准实测并定案收口，见关键机制 §3**）；
  - 已由子项 1 交付的共享契约：`patterns: 关键帧求值`、`data: 场景时间线`、`api: 场景时间线命令`。
- **参考与零退化基线**：
  - [旧版交互保留清单](../../discovery/legacy-interactions.md) 子项 3 承接项：**`11`**（触控板时间轴）、**`12`**（摄影表焦点隔离与 `modal Space` 优先）、**`20`**（分镜增删复挪、只在当前分镜显示、导出前未记录草稿选择对接多帧草稿池）、**`29`**（`Esc` 分层退栈含播放停帧与焦点回流）；
  - [UI/UX 设计方案 §5.1 / §5.5 / §7](../../discovery/research/ui-ux-design.md) 与静态原型 [docs/prototypes/scene-editor-ux/v1/app.mjs](../../../../../../docs/prototypes/scene-editor-ux/v1/app.mjs)（仅作交互视觉参考，所有持久化、命令与撤销严格沿用生产 `session.edit` + `UndoStack` 真实链路）。

## 领域模型与业务规则

完全沿用 `data: 场景时间线`（`Scene.timeline`、`Scene.animation`、`SceneObject.animation`），**不新增或修改后端/持久化字段**；仅在前端编辑器 UI 状态与纯函数层定义以下模型与不变量：

### 1. 关键帧标识与通道树模型（`timeline/dopeSheet.ts`）

- **唯一通道键**：`ChannelKey = `${targetId}|${path}``，其中 `targetId` 为 `SCENE_TARGET`（`'__scene__'`）或 `SceneObject['id']`。
- **唯一关键帧键**：`KeyID = `${targetId}|${path}@${frame}``（同一通道帧号严格递增不重复，因此三元组全局唯一）。
- **合法帧域常量**：`MAX_TIMELINE_FRAME = 100000`（与服务端 `backend/internal/creativescene/ops.go:137` 与 `data: 场景时间线` `0 <= start < end <= 100000` 严格共用）。
- **通道树分组规则（纯函数 `buildDopeTree(scene, unkeyed, stashedDrafts, options)`）**：
  - 数据源为**存储快照 `stored: Scene`**（绝不使用剥离了 `animation` 的 `evaluated`）；
  - 顶层分组顺序：① 若 `scene.animation` 非空或存在 `SCENE_TARGET` 的当前/暂存草稿，生成 `场景` 分组（按 `environment.*` 世界环境 → `render.*` 渲染曝光排序）；② 按 `scene.objects` 大纲顺序，凡 `o.animation` 非空或存在该物件当前/暂存草稿者，生成物件分组；若物件包含 `pose.*` 通道且总通道数 > 1，在物件下折叠子组 `骨骼姿态（N）`（其余固定通道按 `channelPaths` 顺序排列）；
  - 筛选规则：
    - `selectedOnly === true`：若当前有选中物件（`selected.length > 0`），仅保留被选中物件的分组（若当前停在 `environment`/`render` 场景页签或无选中物件时保留 `场景` 分组，避免空选区下摄影表突然空白）；
    - `query` 非空：按小写子串匹配分组名、物件名或 `channelLabel(path)`，命中分组名时保留其全部通道，命中通道名时保留其祖先分组路径。
- **通道静音规则（编辑器本地预览态）**：
  - `mutedChannels: ReadonlySet<ChannelKey>` 仅存在于 `EditorUI`（不进快照、不进 `viewState` 持久化，刷新清空）；
  - 视口求值走 `evaluatePreviewAt(stored, frame, mutedChannels)`：仅当 `mutedChannels.size > 0` 时浅拷贝剔除被静音通道再调用原始 `evaluateAt(scene, frame)`（**不修改 `evaluateAt` 纯契约函数**）；
  - 若摄影师编辑了处于静音态的通道（经 `edit()` 或 `insertKeysOn()`），自动从 `mutedChannels` 中移除该通道并弹出轻量提示「已自动取消该通道静音」，防止静音视图与真实写入脱节；
  - 导出（`ExportDialog`）与助手读取均使用服务端快照，完全不受 `mutedChannels` 影响。

### 2. 带分镜归属锚点的多帧草稿池不变量（`state/sceneStore.ts`，承接 Epic U6）

```ts
export type DraftReviewReason =
  | { kind: 'light-type-changed'; fromType: Light['type']; toType: Light['type'] }

export type DraftBucket = {
  /** 桶唯一键：分镜草稿为 `shot:${markerID}`，自由帧草稿为 `frame:${frame}`。 */
  key: string
  /** 当前对应的绝对帧号（0..100000）；绑定分镜时随最新 timeline.markers 实时同步。 */
  frame: number
  /** 在命名分镜帧上产生的草稿绑定其 markerID（跟随分镜）；自由帧草稿为 null（固定帧）。 */
  markerID: string | null
  /** 若原绑定分镜在远端/本地被删除，保留原帧号并记录提示信息，禁止静默按自由帧写入。 */
  detachedShot?: { name: string; originalFrame: number }
  /** 待确认的异常条目（如远端跨物理量纲更换灯型导致原强度无法可靠换算），键为 `${id}|${path}`。 */
  reviewItems?: Readonly<Record<string, DraftReviewReason>>
  unkeyed: PathValues
  baseline: PathValues
}

export type StashedDrafts = Readonly<Record<string, DraftBucket>>
```

- `EditorUI` 持有当前活跃草稿 `(frame, unkeyed, baseline, activeDraftMeta)`（其中 `activeDraftMeta` 记录当前帧草稿的 `markerID` / `detachedShot` / `reviewItems`）以及暂存池 `stashedDrafts: StashedDrafts`：
  1. **归属语义与并发时序一致性不变量**：
     - 在命名分镜帧上产生草稿（编辑已有通道写 `unkeyed` 或编辑无通道写 `baseline`）时，记录当前分镜的 `markerID`（**跟随分镜**）；在非分镜帧产生草稿时 `markerID = null`（**固定于绝对帧**）。
     - 每当 `s.view` 更新，统一执行纯函数 `reconcileDrafts(prevScene, nextScene, ui)`：
       - **分镜挪动**：若任意活跃或暂存桶的 `markerID` 在 `nextScene.timeline.markers` 中移至新帧号（如 `30f → 40f`），自动将该桶的 `frame` 更新为 `40`（若该桶原本是当前帧 `30f` 的活跃草稿，则自动暂存至 `shot:${markerID}` 并弹出提示「分镜已移至第 40 帧，未记录修改已跟随」）。因此无论远端挪镜更新在「点击记录前到达」还是「点击记录后经 409 `rebaseShot` 到达」，**两种到达时序 100% 产生完全一致的结果：均以 `marker_id` 隔离写入新帧 `40f`**；
       - **分镜删除**：若 `markerID` 在 `nextScene.timeline.markers` 中消失，清除 `markerID = null`、保留草稿于原 `frame` 并打上 `detachedShot: { name, originalFrame }`；状态栏与导出弹窗明确标示「原分镜已删除（第 N 帧）」，**禁止静默按自由帧写入**，必须由摄影师看见变化后显式确认「按自由帧记录」或「放弃」（与请求发出后 409 `rebaseShot` 返回 `null` 拒绝回滚后的结果完全一致）；
       - 若跟随分镜移动至新帧 `40f` 时，`40f` 恰好已存在独立的自由帧桶 `frame:40`，两桶以不同 `key`（`shot:${markerID}` vs `frame:40`）共存不互相覆盖，切至 `40f` 时提示并按先分镜桶、后自由桶顺序展示/记录。
  2. **帧间隔离与零空桶不变量**：
     - 非播放态切帧或播放态启动时，将当前帧非空 `(unkeyed, baseline, activeDraftMeta)` 归档入 `stashedDrafts`；
     - 播放期间活跃 `unkeyed` 恒为 `{}`（视口严格按已保存关键帧求值）；
     - 任一桶的 `unkeyed` 与 `baseline` 均变空时立即从 `stashedDrafts` 删除该键（零空桶）。
  3. **多帧独立不变量**：在 `f1` 编辑属性 A → 播放或切至 `f2` → 在 `f2` 编辑属性 B → 切回 `f1` 再切回 `f2`，两帧草稿 100% 独立无损还原、互不覆盖。
  4. **历史预览冻结不变量（继承子项 2 P1-1）**：`preview !== null` 时，禁止任何帧/分镜切换与播放启动，实时草稿状态一律冻结不变；进入历史预览自动先停播。
  5. **统一快照对账与远端灯光换型不变量（覆盖本地、多标签页、助手与撤销）**：
     - `reconcileDrafts(prevScene, nextScene, ui)` 在每次 `s.view` 变化时，对活跃草稿与 `stashedDrafts` 全部桶统一执行：
       1. **灯光换型对比与换算**：对比每个灯光对象 `prevObj.light` vs `nextObj.light`（含 `worldAreaScale(prevScene.objects, id)` vs `worldAreaScale(nextScene.objects, id)`）。若 `prevLight.type !== nextLight.type` 且桶内含 `(id, 'light.intensity')`：
          - 可可靠等价换算（同单位 `point ↔ spot`、`directional ↔ ambient`，或 `area ↔ point/spot` 且有效发光面积 `> 0`）：直接调用 `convertedIntensity(prevLight, nextLight, beforeScale, afterScale)` 同步换算 `unkeyed` 与 `baseline` 中的 `light.intensity`，并清除可能存在的旧 `reviewItems`；
          - 跨物理量纲无法可靠换算（`point/spot/area` [`cd`/`cd·m⁻²`] ↔ `directional/ambient` [`lux`]，或面积异常 `<= 0`）：**保留原始数值但打上 `reviewItems['${id}|light.intensity'] = { kind: 'light-type-changed', fromType, toType }`**（并清过期 `baseline`），状态栏与导出弹窗显式标出待确认，**阻止静默记录或导出写入**，直到摄影师回帧重新调整数值或显式放弃该草稿；
       2. **兼容性裁剪**：对活跃态与全池桶统一运行 `pruneEdits(nextScene, bucket.unkeyed, bucket.baseline)`（剔除已删物件、不兼容旧通道如 `light.angle` 或已撤回基线）；
       3. **远端基线失效**：`session.observe({ moved })` 收到远端单元变更时，对活跃 `baseline` 与全池 `bucket.baseline` 统一运行 `forgetUnits`；本地直接改写某无通道属性基础值时，同步清理池内其他帧对该 `(id, path)` 的过期 `baseline`。

### 3. 播放状态与合法区间模型

- `EditorUI` 新增字段（均不入文档快照）：
  - `playing: boolean`（默认 `false`）
  - `loop: boolean`（默认 `true`）
  - `followShotCamera: boolean`（默认 `true`）
  - `linkShotKeys: boolean`（默认 `true`）
  - `dopeMode: 'summary' | 'dopesheet'`（默认 `'dopesheet'`，随 `viewState.ts` 兼容记忆）
  - `mutedChannels: ReadonlySet<string>`（默认空集）
  - `activeDraftMeta: Pick<DraftBucket, 'markerID' | 'detachedShot' | 'reviewItems'>`（默认 `{ markerID: null }`）
  - `stashedDrafts: StashedDrafts`（默认 `{}`）
- **有效播放区间 `effectiveRange(scene)`（共用 `[0, MAX_TIMELINE_FRAME]` 合法帧域）**：
  - 若 `scene.timeline.range` 存在且合法：`start = clamp(Math.round(r.start), 0, MAX_TIMELINE_FRAME - 1)`，`end = clamp(Math.round(r.end), start + 1, MAX_TIMELINE_FRAME)`；
  - 否则按存量场景自动推导并严格钳位：`start = 0`，`end = Math.min(MAX_TIMELINE_FRAME, Math.max(80, ...markers.map(m => m.frame + 20), ...allKeyFrames.map(f => f + 10)))`（因此即使存量场景的最后分镜或最后自由键位于 `100000f`，推导终点仍为合法帧 `100000`，绝不越界）；仅当摄影师显式编辑 `Start`/`End` 时发送 `set_timeline: { range }` 持久化。

## 模块职责与协作

```text
TimelinePanel.tsx (Dope Sheet UI + Transport + Ruler + Markers + Tracks + Key/Shot Popups)
  ├── 纯逻辑计算 ──▶ timeline/dopeSheet.ts
  │                    · buildDopeTree / visibleRows / hitTestMarquee
  │                    · moveKeys / duplicatePreview / duplicateKeys / deleteSelectedKeys / setKeyInterp
  │                    · effectiveRange / stepPlaybackClock / advancePlaybackFrame / playbackCameraAt
  │                    · adaptiveTicks / zoomAroundFrame / evaluatePreviewAt
  ├── 精准打帧 ────▶ timeline/keys.ts
  │                    · insertKeys / insertKeyTargets (按对象精确 pathsByID，绝不隐式并入无关 baseline)
  ├── 状态与草稿池 ─▶ state/sceneStore.ts
  │                    · navigateFrame / startPlaybackState / stopPlaybackState
  │                    · reconcileDrafts / collectPendingDrafts / discardDrafts / restoreDraftEntries
  ├── 编排宿主 ────▶ SceneEditor.tsx
  │                    · 非追帧 rAF 播放循环 (stepPlaybackClock / visibilitychange)
  │                    · writeKeys (单步撤销提交，自由过渡作用域)
  │                    · commitDraftFrames (逐帧 intentID 成败事务与失败回滚，服务状态栏与 ExportDialog)
  │                    · keymap.ts (Space 播放 vs modal Space 确认 vs 按钮原生 Space, 唯一 Esc 退栈)
  └── 渲染协同 ────▶ Viewport.tsx (LookView) ─▶ SceneRenderer.ts / realtimeGI.ts / SkinnedModel.tsx
                       · playing=true: 抑收敛 / 跳 trace.sync & probes.step / retraceMax=0 (SSR) / GPU 直驱蒙皮
                       · playing=false: 恢复 retraceMax / 重建 posedGeometries / trace.sync & probes / settleFrames
```

## 关键机制

### 1. 实时播放（非追帧时钟）与多帧草稿池状态机

```ts
export type PlaybackClock = { lastNow: number; carryMs: number }

/** 每次回调都将采样时刻对齐至 now；超限卡顿丢弃欠时余数，杜绝长卡顿后连续追帧。 */
export function stepPlaybackClock(
  clock: PlaybackClock,
  now: number,
  fps: number,
  maxDtMs = 250,
): { steps: number; next: PlaybackClock } {
  const frameMs = 1000 / Math.max(1, fps)
  const rawDt = Math.max(0, now - clock.lastNow)
  const clampedDt = Math.min(rawDt, maxDtMs)
  const total = (rawDt > maxDtMs ? 0 : clock.carryMs) + clampedDt
  const steps = Math.floor(total / frameMs)
  const carryMs = total - steps * frameMs
  return { steps, next: { lastNow: now, carryMs } }
}
```

```text
[编辑态 Editing @ f1]
  ├── 动作: 切帧 f1 → f2 (playing=false, preview=null)
  │     1. stashCurrent(f1): 若 unkeyed/baseline 非空 → 按 markerID 归档入 stashedDrafts
  │     2. restoreTarget(f2): 从 stashedDrafts 取出 frame === f2 的草稿桶还原至活跃态
  │     3. frame = clamp(f2, 0, MAX_TIMELINE_FRAME)
  │
  ├── 动作: 启动播放 startPlayback (preview=null)
  │     1. 若 u.modal / u.pickFocus / u.exporting 激活 → 先退出或忽略
  │     2. stashCurrent(frame): 活跃草稿入池，置 unkeyed={}, baseline={}
  │     3. 若 frame < range.start || (!loop && frame >= range.end) || frame > range.end:
  │          frame = range.start
  │     4. 若 followShotCamera: 查 latestBoundShot(markers, objects, frame)，有效则切 cameraView
  │     5. playing = true，初始化 clock = { lastNow: performance.now(), carryMs: 0 }，启动 rAF
  │
  ├── 动作: rAF 步进 tick(now)
  │     1. { steps, next } = stepPlaybackClock(clock, now, fps, 250); clock = next
  │     2. 若 steps < 1 等待下一 rAF（切后台恢复 via visibilitychange 直接重置 clock={lastNow:now, carryMs:0}）
  │     3. { nextFrame, stopped } = advancePlaybackFrame(frame, steps, range, loop)
  │     4. 若 followShotCamera 且跨越分镜边界 (shotAtOrBefore(next) !== shotAtOrBefore(prev)):
  │          若目标分镜绑定了有效摄像机 → 同步更新 cameraView / lastCamera
  │     5. 若 stopped (!loop 到达 end): 走 stopPlayback(nextFrame)
  │        否则仅更新 frame = nextFrame (绝不弹出 stashedDrafts!)
  │
  └── 动作: 停播 stopPlayback(atFrame = currentFrame)
        1. cancelAnimationFrame
        2. playing = false
        3. restoreTarget(atFrame): 若 stashedDrafts 存在 frame === atFrame 的草稿桶则弹出还原并提示
        4. Viewport LookView 监测 playing true→false，恢复 retraceMax + SkinnedModel 重建 + trace.sync + GI 收敛
```

### 2. Dope Sheet 关键帧批量编辑算法与复制碰撞规则

- **移动选中关键帧 `moveKeys(scene, selectedKeys, rawDelta)`**：
  1. 收集所有有效命中关键帧 `hits: { targetId, path, frame, value, interp }[]`；无命中或 `rawDelta === 0` 返回 `{ ops: [], nextSelected }`；
  2. **整体防挤压钳位**：计算 `minF = min(hits.frame)`、`maxF = max(hits.frame)`，`delta = clamp(rawDelta, -minF, MAX_TIMELINE_FRAME - maxF)`；若 `delta === 0` 提前返回。此约束保证同一通道内多个被选关键帧相对距离严格不变，永不发生内部自碰撞；
  3. 按 `targetId`（物件）及 `sceneUnit`（`environment` / `render`）聚合为单条 `ObjectUpdate` / `set_environment` / `set_render`（确保每批每个并发单元最多出现一次）；
  4. 对每条通道：`delete` 放入每个被选源帧 `{ path, frame: h.frame }`，`set` 放入每个目标帧 `{ path, frame: h.frame + delta, value: h.value, interp: h.interp }`；依据已验证的 `ops.go:163-175` 与 `apply.ts:171-180` 严格执行顺序 `clear → delete → set`，即使链式相邻移动（`[10, 20]` 移 `+10` 到 `[20, 30]`）或覆写目标帧未选关键帧，单批均原子合法且无重复 `(path, frame)`；
  5. 不写入 `marker_id`（自由过渡作用域），不携带 `expected.timeline`，单次调用 `writeKeys` 形成一步个人撤销。
- **复制选中关键帧 `duplicatePreview` & `duplicateKeys(scene, selectedKeys, rawDelta)`（显式碰撞规则）**：
  - **碰撞覆盖语义**：与 Blender Dope Sheet 一致，复制在目标帧写入副本（只生成 `set`，不生成 `delete`）；当目标帧命中同通道已有关键帧（包括源选区自身其他关键帧，例如选 `[10f=A, 20f=B]` 复制 `+10` 时目标 `20f=A` 覆写原 `20f=B`，或命中同通道未选关键帧）时，**目标帧按副本覆盖写入，源选区中未被目标覆盖的原关键帧保留**（`10f=A, 20f=A, 30f=B`）；
  - **拖动预览碰撞标注**：拖动/挪帧期间调用纯函数 `duplicatePreview(scene, selectedKeys, rawDelta)` 计算整体钳位后的目标帧及碰撞集合 `overwrites`（区分源选区覆盖与未选键覆盖）：轨道上对将被覆盖的目标键渲染醒目琥珀/警示覆写环，并在操作提示栏实时显示如「`复制 +10f（将覆盖 1 枚已有关键帧）— Enter 确认，Esc 取消`」；
  - `delta === 0` 或按 `Esc`/右键取消时发 0 条命令；确认提交将选区切至新生成的目标键集合，按 `⌘Z` 一步完整撤销并还原所有被覆盖的原值。
- **设置 5 档插值 `setKeyInterp(scene, selectedKeys, interp)`**：
  - 逐项查询 `channelOf` / `sceneChannelOf` 的 `sample`；若 `interp !== 'constant' && spec.sample === 'discrete'`，跳过该项并累加 `skippedDiscrete`；
  - 其余连续通道按物件/场景单元聚合为 `set: [{ path, frame, value, interp }]`；若全部被跳过则发 0 条命令并返回提示文案。

### 3. `realtime_gi` + 多蒙皮角色 24fps 播放性能方案与实施前基准实测（收口 Epic 未决项）

#### 3.1 实施前真实 Chromium 多角色基准实测（满足 Epic `design.md:261` 「子项 3 `apply` 前」门槛）

- **测试环境**：Apple M4 Pro（12 核 CPU / 24 GiB 内存 / Metal 4）· Headless Chromium `145.0.7632.6`（`--use-angle=metal --enable-gpu`，真实 **WebGPU** 后端）· 浏览器窗口 `1440×900` · 3D 视口 Canvas `1092×588`（对应默认桌面工作区 3D 视口实际尺寸）。
- **测试场景**：`realtime_gi` + 材质光照（`lit`）+ 地面 + 背后大镜墙（`metalness=1, roughness=0.02`）+ 1 / 3 / 5 个真实人形骨骼模型 `Xbot.glb`（每角色 `49,112` 三角面、`67` 骨骼，独立相位多骨骼旋转动画，目标 3.0 秒 @ 24fps = `72` 个不同时间线帧），全部在预热收敛完成（`trace.ready` + `probes.drawn` + `settleFrames = 52`）后开播。
- **实测对比结果**：

| 角色数 / 总三角面 | 方案 | 绘出不同时间线帧 | 时间线帧间隔 P50 / P95 | `render()` CPU P50 / P95 | `trace.sync` / `probes.step` | CPU 蒙皮新缓存次数 · 耗时 · 内存增量 | BVH Worker 新增构建 | **停播 → GI 完整收敛** |
|---|---|---|---|---|---|---|---|---|
| **1 角色** (`49,112`) | 现状基线 | 71 / 72 | 41.7 / 43.1 ms | 1.5 / 1.9 ms | 460 / 346 | 72 次 · 88.1 ms · **+43.61 MiB** | +144 | 435 ms |
| **1 角色** (`49,112`) | **轻量播放方案** | **71 / 72** | **41.7 / 50.6 ms** | **1.6 / 2.2 ms** | **0 / 0** | **0 次 · 0 ms · 0.00 MiB** | **0** | **435 ms** |
| **3 角色** (`147,336`) | 现状基线 | 70 / 72 | 41.6 / 43.7 ms | 2.6 / 3.3 ms | 377 / 327 | 216 次 · 427.9 ms · **+130.84 MiB** | +99（积压） | **12,134 ms（12.1 s）** |
| **3 角色** (`147,336`) | **轻量播放方案** | **71 / 72** | **41.5 / 43.9 ms** | **2.2 / 2.9 ms** | **0 / 0** | **0 次 · 0 ms · 0.00 MiB** | **0** | **462 ms（快 26×）** |
| **5 角色** (`245,560`) | 现状基线 | 69 / 72 | 41.4 / **64.9 ms** | 3.2 / 4.2 ms | 307 / 264 | 360 次 · **767.6 ms** · **+218.06 MiB** | +99（积压） | **24,521 ms（24.5 s）** |
| **5 角色** (`245,560`) | **轻量播放方案** | **71 / 72** | **41.7 / 50.0 ms** | **2.6 / 3.1 ms** | **0 / 0** | **0 次 · 0 ms · 0.00 MiB** | **0** | **452 ms（快 54×）** |

- **镜面旧 BVH 残影实测（同一设备 + 预热 GI + 大镜墙 + 红色 50k 角色从左平移至右 `+2.2m`）**：
  - 仅跳过 `trace.sync()` 而**未置 `retraceMax = 0`**：播放到第 36 帧时，镜面左侧原站位 ROI 残留 **`108` 像素**红色旧 BVH 鬼影；
  - 跳过 `trace.sync()` **且动态置 `retraceMax.value = 0`**：播放到第 36 帧时，镜面左侧原站位 ROI 残影严格为 **`0` 像素**（彻底消除，且 0 管线重建、0 着色器重编）；停播收敛后恢复 `retraceMax = 0.5`，右侧新位置反射完整恢复（`2408 px`）。

#### 3.2 四环节精准协同策略

| 瓶颈环节 | 静态编辑行为（播放期间的问题） | 播放期间（`interactive && playing`）精准策略 | 停播瞬间（`playing: true → false`）收敛行为 |
|---|---|---|---|
| **多帧 GI 收敛循环**<br>（`Viewport.tsx:1455` `LookView`） | 每次 `scene` 变更重置 `d.count = 0`，以显示器 60/120Hz 反复 `state.invalidate()` 直至 `r.settleFrames(engine)` | 抑制帧间收敛循环：`!playing && d.count < r.settleFrames(engine)`，每个 24fps 时间线帧仅光栅 1 次 | `useEffect` 感知 `playing` 变 `false`，设 `drawn.current.changed = true; invalidate()` 立即完整收敛 |
| **世界空间追踪与探针计算**<br>（`sceneRenderer.ts:1164-1175`） | 每帧执行 `this.trace().sync()`（触发 BVH worker 积压）+ `probes.step()` / `growing.step()` | `Frame.playing === true` 时跳过 `trace().sync()` 与 `probes.step()` / `growing.step()`，沿用当前已预热 `ProbeVolume` | 停播首帧恢复 `trace().sync()` 与 `probes.step()`，更新世界空间 BVH 与级联探针至最新停帧状态 |
| **世界空间反射补追**<br>（`realtimeGI.ts:352` · `SSRTraceNode.js:169`） | `lookOf` 保持既有 `TraceHandle`，若仅跳过 `trace.sync()`，镜面会继续用旧 BVH 追踪产生旧位置残影 | `realtimeGI` 暴露现有动态 uniform `retraceMax`（指向 `reflect.rMax`，**零改动 `SSRTraceNode.js` fork、零管线重建**）；`SceneRenderer.render` 在 `frame.playing === true` 时设 `retraceMax.value = 0`，无缝回落纯屏幕空间 SSR | 停播首帧立即恢复 `retraceMax.value = retraceBelow[b.look.quality]`（`0.5`），无缝恢复世界空间镜面反射 |
| **骨骼角色 CPU 蒙皮缓存**<br>（`SkinnedModel.tsx:100-111`） | 每次 `baseQ` 变化调用 `posedGeometries()` 执行 CPU `skinInto` 并写入 256 MiB `staticGeometries` LRU 缓存 + 产生新 `traceKey` | 保持开播前 `baseHeldRef` 不释放、**不调 `posedGeometries()` 也不调用 `setGeometries`**，仅执行 `applyPose(p, baseQ)` 由 Three.js GPU `<SkinnedMesh>` 直接着色；隐藏静态 `<Outline>` 与 `<Gizmo>` 防残影；`wire` 模式下若 `skinnedTriangles <= REFIT_TRIANGLES` 复用单一预分配 `liveGeometry` + `liveEdgesOf` 缓冲 | 停播首帧 `useLayoutEffect` 针对最终 `baseQ` 执行 **1 次** `posedGeometries()`，立即恢复精确射线拾取、选区轮廓与世界空间追踪几何 |

> **离屏安全边界**：导出与助手 `render_view` 均在 `interactive = false` 的独立离屏场景运行，不读取 `EditorUI.playing`，100% 保持原高质量导出链路不变。

### 4. 快捷键焦点域、`modal Space` 优先级、按钮无障碍与 `Esc` 唯一退栈顺序

| 场景 / 焦点位置 | `Space` | `G` / `Shift+D` / `X` / `Delete` / `T` | `Escape` |
|---|---|---|---|
| **3D 模态变换中（`context === 'modal'`）** | **确认变换（最高优先，绝不触发播放）** | 按既有 `modal` 逻辑切换 `G/R/S` 或忽略 | 取消模态变换 |
| **文本输入框 / 搜索框 / 帧号输入 / 打开的 `DarkroomSelect`** | 原生输入/选择，不触发播放 | 原生输入，不触发编辑器动作 | 按各自控件关闭/复原 |
| **关闭的 `DarkroomSelect` 触发按钮获焦** | 由组件 `onKeyDown` 捕获打开下拉（`stopPropagation`），不触发播放 | 正常 | — |
| **「播放 / 暂停」按钮获焦**（标记 `data-playback-toggle`） | 按钮 `onKeyDown` 捕获 `Space`（`preventDefault` + `stopPropagation`）单次切换播放，**绝不触发原生二次 click** | 按上下文执行 | 走统一 `Esc` 退栈 |
| **其余普通操作按钮获焦**（如 `Tab` 聚焦「新建分镜」「导出」等 `<button>` / `[role="button"]` / `[role="checkbox"]` / `[role="tab"]` / `[role="menuitem"]` / `<a>`） | **放行原生键盘激活（绝不劫持为播放）** | 按上下文执行 | 走统一 `Esc` 退栈 |
| **Dope Sheet 容器获焦（非输入框、非普通操作按钮内）** | 关键帧拖动中 = 确认挪帧；空闲 = `toggle-playback` | **作用于选中关键帧**（`stopPropagation`，绝不删/移 3D 物件）；`⌘Z`/`⇧⌘Z`/`I`/`Alt+I` 照常冒泡 | **唯一顺序**：① 取消关键帧拖动 / 关展开的插值·分镜菜单 → ② **若正在播放则停播并还原草稿（保留关键帧选区）** → ③ 若非播放态且有关键帧选区则清选区 → ④ 走全局退栈 |
| **3D 视口 / 大纲 / 根节点获焦（`idle`/`faceedit`/`pose`）** | `toggle-playback`（播放 / 暂停） | 作用于 3D 物件 / 骨骼 / 面 | 依次退栈：**`playing`（停播还原草稿）** → `pickFocus` → `exporting` → `popup`/`sheet` → `preview` → 面/骨选区 → 物件选区（注：`pickFocus` / `exporting` 开启时自动先停播，不存在冲突） |
| **历史预览 / 弹窗（`preview`/`menu`/`boxselect`）** | 忽略（不触发播放） | 忽略或弹窗自处理 | 退出预览 / 关弹窗 |

### 5. 多帧草稿池精确清单与逐帧事务入键（`ExportDialog` / `StatusBar` 共用）

- **共用精确冻结清单 `collectPendingDrafts(state, stored)`**：
  - 仅采集活跃 `unkeyed` 与 `stashedDrafts` 中所有非空 `unkeyed` 路径（绝不并入无通道修改产生的 `baseline`），按 `(frame, bucketKey)` 升序输出：
    ```ts
    export type PendingDraftEntry = {
      id: string
      path: string
      label: string
      value: unknown
      review?: DraftReviewReason
    }
    export type PendingDraftGroup = {
      bucketKey: string
      frame: number
      markerID: string | null
      detachedShot?: { name: string; originalFrame: number }
      entries: PendingDraftEntry[]
    }
    ```
  - **展示与写入 100% 一致**：
    - `ExportDialog` 确认列表与状态栏胶囊直接由 `PendingDraftGroup[]` 渲染；仅当前帧有正常草稿时，行文案保持 `「主体」的位置` / `场景的曝光补偿`（100% 兼容既有导出 E2E 断言）；多帧或跨帧草稿显式标明帧号/分镜名；含 `detachedShot` 或 `review`（如远端跨量纲换灯型）的条目醒目标示待确认原因并阻止静默一键写入（需摄影师回帧确认或放弃，或显式勾选按自由帧写入）。
- **精准路径写入 `insertKeyTargets(scene, targets, t)`（`timeline/keys.ts`）**：
  - 支持按对象分别指定精确 `paths`（`pathsByID: Readonly<Record<string, readonly string[]>>`），**绝不调用 `editPaths(id, unkeyed, baseline)` 把未确认的 `baseline` 路径混入命令**；
  - 仅从返回的 `unkeyed`（及仅针对该路径的 `baseline`）中移除本次实际确认写入的路径，**同帧同对象的其他无关 `baseline` 100% 原样保留**供之后按 `I` 使用。
- **逐帧成败跟踪事务 `commitDraftFrames(groups, options)`（`SceneEditor.tsx`）**：
  1. 按帧升序逐桶读取最新乐观快照 `session.state.view.scene` 并调用 `insertKeyTargets`；对绑定 `markerID` 且分镜仍存在的桶按最新分镜帧写入并携带 `shotEdit`；
  2. 每产生一条非空 `ops`，调用 `session.edit(ops, label, { shotEdit })`：
     - 若返回 `null`（`withoutNoops` 判定已与当前场景相等），视为已完成，立即从对应草稿桶移除这些路径；
     - 若返回 `intent`，**在事务表 `pendingCommits.set(intent.id, { group, paths })` 登记该帧原始草稿快照**，同时先从可见草稿池暂移该批路径（避免与乐观视图重复叠加）；
  3. **成败精确追踪（同时监听 `session.observe({ confirmed, rejected })` 与 `session.store.subscribe`）**：
     - 任一 `intent.id` 收到 `confirmed`：从 `pendingCommits` 移除（该帧永久落盘，绝不重复提交）；
     - 任一 `intent.id` 收到 `rejected`、或出现在 `session.state.conflicts` 任一 `ConflictGroup.intents`（含被前序失败连带 `blocked` 的后续帧！）、或在未确认状态下离开 `session.state.queue`：立即判定该帧失败，**从 `pendingCommits` 将该帧尚未被后续新编辑覆盖的草稿条目无损还原回当前 `unkeyed` 或 `stashedDrafts[bucketKey]`**，并记录服务端错误文案；
     - `waitForTrackedIntents(session, trackedIDs, ms, signal)` 只有当 **全部 `trackedIDs` 均收到 `confirmed`** 且 `!session.hasUnsaved()` 时才返回 `{ ok: true }`；只要任一帧失败、超时或被中止，立即返回 `{ ok: false, failedFrames, message }`。
  4. **`ExportDialog` 联动**：
     - 选「插入关键帧后导出」：先执行 `const res = await commitDraftFrames(confirmedGroups, { signal })`；仅当 `res.ok === true` 才进入 `runManualExport`；若 `res.ok === false`，立即中止导出并在弹窗内显示具体失败帧与原因（已成功帧不重复提交，失败帧保留在草稿池供修正后重试）；
     - 选「放弃这些改动后导出」：调用 `discardDrafts()` 一次性清空全部帧草稿，再等待既有未保存队列后导出。

## 局部设计与偏差

- **草稿池沿用 `PathValues` 并附加轻元数据 `DraftBucket`**：以 `SCENE_TARGET = '__scene__'` 统一承载物件与场景级路径，同时附带 `markerID` / `detachedShot` / `reviewItems` 解决远端挪镜/删镜并发时序与跨量纲换灯型保护，与 Epic U6 100% 兼容且更严谨。
- **同步暂存 `baseline` 但与 `unkeyed` 严格隔离消费**：暂存 `baseline` 保证离开分镜帧播放后再回来按 `I` 仍能正确分镜隔离，而导出与「记录全部」严格只按精确 `(frame, id, path)` 清单消费 `unkeyed`，绝不波及同对象无关 `baseline`。
- **既有测试与 Living Spec 行为演进说明**：旧版 `creative-scene.e2e.mjs` 中的 `timeline AC-7`（L14803）与 `pose-shots`（L16641）以及 `creative-scene-workspace-shell.test.ts`（L359）验收的是重构前「切分镜即丢弃 `unkeyed`」的旧行为；该行为已被 Epic 批准基线 v2 的 U6 与 AC-5 明确替代为「切帧/播放自动暂存至多帧草稿池、回帧无损还原、显式放弃才清除」，本次在 `specs.md` 中对 `分镜与关键帧` 做 `MODIFY` 并同步更新上述 3 处测试断言。
- **底部 `TimelinePanel` 兼容性保留**：保留 `.cc-scene-timeline-track`、`.cc-scene-timeline-frame`、`自动关键帧` 样式化 `<input type="checkbox">`、`新建分镜` / `复制分镜` / `删除分镜` 按钮及 `分镜名称` / `分镜摄像机` 控件，确保既有 9 组 `timeline AC-*` 浏览器测试的定位器与业务断言持续绿灯。

## 接口与数据契约

- **契约状态：不变**（零新增/修改后端路由、数据库结构、OpenAPI schema 或 `.lti/contracts/*`；完整消费子项 1 交付的 `patterns: 关键帧求值`、`data: 场景时间线`、`api: 场景时间线命令`）。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/src/creative-scene/timeline/dopeSheet.ts` | 新增 | 摄影表纯逻辑：通道树构建/筛选、框选命中、关键帧移动/复制预览与覆写检测/复制/删除/5 档插值命令生成、非追帧播放时钟 `stepPlaybackClock` 与分镜切相机决策、`[0, 100000]` 区间推导、标尺自适应刻度与锚点缩放、静音预览求值 |
| `frontend/src/creative-scene/timeline/keys.ts` | 修改 | 扩展 `insertKeys` / 新增 `insertKeyTargets` 支持按对象精确路径集合写入，只消费已确认路径、绝不隐式并入同对象无关 `baseline` |
| `frontend/src/creative-scene/timeline/TimelinePanel.tsx` | 重构 | 传输控制条（含中窄屏 `OverflowMenu` 收纳、播放钮 `data-playback-toggle`）、汇总/摄影表双视图、可折叠通道树（静音/清通道）、自适应标尺、独立分镜标记行（拖动联动/右键菜单）与关键帧菱形轨道（点选/加选/框选/拖动/`G`/`Shift+D` 含覆写环预览/`X`/`T`、触控板滚动与捏合缩放） |
| `frontend/src/creative-scene/state/sceneStore.ts` | 修改 | 新增播放与摄影表状态、带 `markerID`/`detachedShot`/`reviewItems` 的 `DraftBucket` 多帧草稿池、`reconcileDrafts`（分镜同步/删除标注/远端灯型换算与跨量纲拦截/全桶 `pruneEdits`）/ `navigateFrame` / `startPlaybackState` / `stopPlaybackState` / `collectPendingDrafts` / `discardDrafts` / `restoreDraftEntries`；`contextOf` 纳入 `sheet`/`confirmClose` |
| `frontend/src/creative-scene/input/keymap.ts` | 修改 | 新增 `toggle-playback`（`Space`，仅非 `modal` 态且放行普通操作按钮原生激活）、`prev-frame`/`next-frame`；`escapeTarget` 纳入 `playing`；更新 `delete-keyframe` 去除旧 P8 文案并补充时间线手势 |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 接入非追帧 rAF 播放引擎与 `visibilitychange` 重置、`reconcileDrafts` 全量对账、逐帧 `intentID` 成败跟踪与失败回滚的 `commitDraftFrames` 事务、状态栏草稿胶囊与 `ExportDialog` 对接、底部折叠紧凑播放条、摄影表回调与唯一 `Esc` 退栈 |
| `frontend/src/creative-scene/panels/StatusBar.tsx` | 修改 | 新增多帧未记录草稿保护胶囊（含分镜挪移/删除/跨量纲灯型待确认标注、逐帧一键还原、全部记录、放弃）与播放状态指示 |
| `frontend/src/creative-scene/viewState.ts` | 修改 | 向下兼容持久化 `dopeMode`（`summary` / `dopesheet`） |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | `LookView` 读取 `playing` 抑制帧间收敛并在停播后立即收敛；向 `SceneRenderer` 与 `SceneObjects` 透传 `playing`；播放态隐藏 `<Gizmo>` |
| `frontend/src/creative-scene/render/realtimeGI.ts` | 修改 | 在 `RealtimeGI` 返回对象暴露 `retraceMax: UniformNode<'float', number> | null`（指向现有 `reflect.rMax`，零修改 `SSRTraceNode.js` fork） |
| `frontend/src/creative-scene/render/sceneRenderer.ts` | 修改 | `Frame` 增可选 `playing?: boolean`；`realtime_gi` 播放态跳过 `trace().sync()` 与 `probes.step()`/`growing.step()` 并将 `retraceMax.value` 置 `0` 回落纯屏幕空间 SSR，停播首帧立即恢复 |
| `frontend/src/creative-scene/objects/SceneObjects.tsx` | 修改 | 将可选 `playing` 透传给交互态 `<SkinnedModel>` |
| `frontend/src/creative-scene/objects/SkinnedModel.tsx` | 修改 | 交互播放态走 GPU 骨架直驱，跳过 `posedGeometries` 缓存分配、`setGeometries` 与静态选区轮廓；线框低预算复用实时边线；停播瞬间重建当前帧 `posedGeometries` |
| `frontend/src/creative-scene/scene.css` | 修改 | 摄影表双栏暗房样式、5 档关键帧字形与连接线、复制覆写提示环、区间阴影、插值提示点、状态栏草稿胶囊、底部紧凑播放条及中窄屏自适应规则（零 `backdrop-filter`） |
| `frontend/scripts/creative-scene-dope-sheet-playback.test.ts` | 新增 | 纯逻辑单元测试（多帧草稿池、精确路径入键不碰无关 `baseline`、逐帧成败回滚、分镜挪移双时序一致与删镜待确认、远端灯光换型自动换算与跨量纲拦截、通道树、框选、链式挪帧、复制覆写预览、`100000f` 边界区间、非追帧卡顿模拟时钟、播放步进与切机位、指针锚定缩放、`modal Space`/普通按钮原生 `Space` 与唯一 `Esc` 退栈） |
| `frontend/scripts/creative-scene-dope-sheet-playback.e2e.mjs` | 新增 | 仓库内可复跑的真实 Chromium E2E（覆盖 AC-1 至 AC-4 全场景、同对象 `unkeyed+baseline` 精准导出、首帧成功次帧 413 失败回滚重试、双标签页挪镜/换灯型回帧记录、`Shift+D` 覆写预览与撤销、`Tab` 聚焦按钮按 `Space`、四档宽度无溢出、以及 1/3/5 角色多蒙皮 `realtime_gi` 基准与镜面零残影像素实测） |
| `frontend/scripts/creative-scene-workspace-shell.test.ts` | 修改 | 更新 `frameNavigation` 断言以匹配多帧草稿暂存与还原（历史预览仍严格阻断） |
| `frontend/scripts/creative-scene.e2e.mjs` | 修改 | 更新 `timeline AC-7` 与 `pose-shots` 的旧「切镜即丢弃」断言为「切镜暂存、回镜无损还原、显式放弃清除」 |

## 验证与交付

1. **静态与单元门禁**：
   - `rg -n "<select(?:\s|>|/)" frontend/src/creative-scene/` → **0 命中**；
   - `rg -n "backdrop-filter" frontend/src/creative-scene/` → **0 命中**；
   - `cd frontend && npm run lint && npm run build` → **0 错误**；
   - 全量前端单元测试 `make test-frontend`（含新增 `creative-scene-dope-sheet-playback.test.ts` 及更新后的 `creative-scene-workspace-shell.test.ts`、全部既有 `creative-scene-timeline-*.test.ts` / `creative-scene-interaction.test.ts` / `creative-scene-pose-*.test.ts`）→ **100% 全绿**。
2. **真实 Chromium 浏览器验收（串行执行）**：
   - 新增仓库 E2E `frontend/scripts/creative-scene-dope-sheet-playback.e2e.mjs`：
     - AC-1：汇总/摄影表切换、搜索/仅选中、通道静音不改文档、清除通道、点选/Shift/框选、拖动 & `G` 挪帧（含链式相邻位移）、`Shift+D` 复制（覆盖源选区与未选键的预览标注、覆写结果、`Esc` 取消与 `⌘Z` 一步撤销）、`X`/`Delete` 删分镜帧不删 3D 物件、`T`/右键切 5 档插值（含离散保护）、`Start`/`End` 持久化 `timeline.range` 与 `100000f` 帧域钳位、分镜标记拖动联动开关与右键菜单重命名/换绑/复制/删除；
     - AC-2：双帧双属性交替编辑 + `Space` 实时循环播放 + 随分镜切相机（播放中手动环绕不抢回、未绑定相机跳过）+ 停播与双帧往返 100% 无损还原 + 状态栏胶囊操作 + 同物件 `unkeyed+baseline` 导出仅写确认路径不改缩放基础值 + 多帧入键首帧成功次帧 413 拒绝中止导出并保留次帧草稿修正后重试成功 + 远端挪镜双时序一致写入新帧 / 远端删镜待确认 + 远端灯光换型（自动换算 & 跨量纲标待确认）+ 历史预览自动停播并保草稿；
     - AC-3：真实 Metal WebGPU `realtime_gi` + 1/3/5 个 50k 蒙皮角色 + 大镜墙场景，实测 3 秒 24fps 播放实际绘出不同时间线帧数（`≥ 68 / 72`）、时间线帧间隔 P95、`staticGeometries` 缓存 `0 MiB` 增量、`trace.sync` / `probes.step` / worker 构建 `0` 增量、播放期间镜面旧位置零 BVH 残影像素，以及暂停后完整收敛耗时与停帧镜面反射/骨骼拾取精确恢复；
     - AC-4：`modal` 变换中按 `Space` 确认变换不触发播放、输入框与 `DarkroomSelect` 按 `Space` 不误触发、点播放钮后按 `Space` 单次暂停、`Tab` 聚焦「新建分镜」按钮按 `Space` 触发新建分镜不播放、选中关键帧播放中按 `Esc` 优先停播且保留关键帧选区、触控板双指滚动与 `ctrlKey` 捏合/Safari `gesturechange` 缩放不穿透 3D 视口、`1440 / 1280 / 1200 / 1024` 四档宽度底部传输栏零溢出且折叠呈紧凑播放条；
   - 既有回归 E2E 定向复跑：`creative-scene.e2e.mjs` 全部 9 组 `timeline AC-*`、`pose-shots`、`pose-audit-fixes` 以及 `creative-scene-workspace-shell.e2e.mjs` 全套 19 项回归。
3. **Owner 人工验收**：在真实浏览器中实操体验 Dope Sheet 操控手感、触控板双指滚动/捏合缩放与 24fps 实时播放流畅度后确认收尾合入 `develop`。

## 未决事项

- 无阻塞实施的未决设计项（Epic `design.md:261` 要求的 `apply` 前 `realtime_gi` + 多蒙皮角色实测已完成并记录于上述 §3.1，其数据直接支撑了 §3.2 渲染降级与 `retraceMax = 0` 反射回落定案）。
