# Change 详细设计：三模式上下文联动与可信 AI-Native 协作闭环（scene-mode-context-ux）

## 继承的设计

- **Epic 批准基线**：继承 [Epic: scene-editor-ux-redesign](../../proposal.md) 批准基线 **v2**（`designBinding.version = 2`，`delivers: []`），消费以下已批准条目：
  - `design:领域模型与业务规则`（重点承接 **U6** 跨帧/对比零丢稿保护与 **U7** 29 项旧版交互零退化与单一画布助手通道）；
  - `design:架构设计`、`design:技术选型`（AI 改前对比复用历史修订只读快照、AI 定位基于真实 `GET /run-changes` + `finishedDetail` 组合证据）、`design:关键机制`（§4 AI 助手分级定位、同机位改前对比与局部恢复；§5 桌面宽度自适应收纳；§7 旧版面板落位）；
  - `design:未决事项` 第 3 条（画布右侧 `SceneRunChanges` 与 `SceneEditor` 之间传递「分级定位 + 对比改前修订」回调的最简桥接形态——**本设计明确收口为无 three.js 依赖、带实例隔离的 vanilla Zustand 桥接存储 `agentBridge.ts`，见 §2**）。
- **参考与零退化基线**：
  - [旧版交互保留清单](../../discovery/legacy-interactions.md) 子项 4 承接项：**`03`**（运行中描边/占位、60s 提示与不阻断编辑）、**`04`**（画布与 3D 视图同一对话）、**`05`**（恢复与手调后助手读到 `changes_since_last_write`）、**`07`**（按轮次恢复与恢复范围明示）、**`14`**（Tab 双态轮盘与表单焦点保护）、**`15`**（视口 Auto-IK、`I` 自动带链、跨角色镜像、非人形支持）、**`24`**（素体互换与「替换模型…」保留兼容姿态）、**`28`**（显示模式/叠加层/快捷键速查补齐姿态模式）；
  - [UI/UX 设计方案 §2.2 / §3 / §4 / §6](../../discovery/research/ui-ux-design.md) 与静态原型 [docs/prototypes/scene-editor-ux/v1/app.mjs](../../../../../../docs/prototypes/scene-editor-ux/v1/app.mjs)（视觉与交互参考；所有命令、持久化、撤销与恢复严格沿用生产 `session.edit`、`UndoStack` 与 `GET /run-changes` / `restore_units` 真实链路）。

## 领域模型与业务规则

**不新增或修改任何后端接口、OpenAPI schema 或场景持久化字段**；仅在前端编辑器状态与画布助手协作层定义以下纯状态与桥接模型：

### 1. 三模式工具与编辑器 UI 状态扩展（`state/sceneStore.ts`）

```ts
export type PoseTool = 'select' | 'fk' | 'ik' | 'hips'
export type FaceTool = 'pick' | 'box' | 'linked'
export type MenuKind = 'add' | 'select' | 'object' | 'pose' | 'face' | 'view' | 'display'

/** 进入同机位改前对比那一刻冻结的视点与投影参数，保证前后画面像素级同构图。 */
export type CompareViewLock = {
  position: [number, number, number]
  target: [number, number, number]
  ortho: boolean
  fov: number
  zoom: number
  /** 进入对比时原本绑定的 cameraView ID（如有），对比期间绝不因改前快照缺相机而被清空。 */
  cameraView: string | null
  /** 改前快照里是否缺少该绑定相机（为 true 时横幅给出温和说明，但仍保持冻结视角对比）。 */
  cameraMissingInBefore: boolean
}

export type Preview = {
  revision: string
  scene: Scene
  models: Record<string, SceneModel>
  /** 由助手卡片「对比改前画面」进入时携带；普通历史版本抽屉预览时省略。 */
  compare?: {
    runID: string
    viewLock: CompareViewLock
  }
}

export type DopeFocusTarget = {
  seq: number
  targetId: string        // SCENE_TARGET 或 SceneObject['id']
  path?: string           // 仅当具备精确路径证据时设置；无行时优雅降级
  frame?: number          // 可选高亮帧号
}
```

- `EditorUI` 新增纯 UI 字段（均不进入文档快照，亦不写入 `viewState.ts`）：
  - `poseTool: PoseTool`（默认 `'select'`；退出姿态模式重置为 `'select'`；当当前角色不再具备对应骨架能力时自动回退 `'select'`）；
  - `faceTool: FaceTool`（默认 `'pick'`；退出面编辑重置为 `'pick'`）；
  - `npanelOpen: boolean`（默认 `false`，按 `N` 或顶栏按钮切换；不进 `viewState.ts`，避免重开默认遮挡视口；**绝不注册为 `popup.kind === 'menu'`**，防止吞掉视口快捷键）；
  - `dopeFocus: DopeFocusTarget | null`（默认 `null`，驱动 Dope Sheet 非破坏性聚焦标记，**与可按 `X` 删除的 `selectedKeys` 严格隔离**）；
  - `outlinerFocus: { seq: number; objectID: string } | null`（默认 `null`，驱动大纲滚动到受改物件并短暂脉冲高亮）。

### 2. 无 three.js 实例隔离桥接模型（`frontend/src/creative-scene/agentBridge.ts`，收口 Epic 未决项 #3）

**设计取舍理由**：
- `SceneEditor` 在 `WorkspacePage.tsx:79-81, 1971-1978` 中经 `React.lazy` 懒加载，而 `SceneRunChanges` 位于多层嵌套的 `WorkspacePage → AgentPanel → AgentTurnContext → RunTurn → AgentBlocks → SceneRunChanges → SceneChangeList` 内部；
- 采用与既有 `frontend/src/creative-scene/context.ts` 完全一致的**无 three.js 依赖 vanilla Zustand 存储 `sceneAgentBridge`**，并补齐**编辑器实例隔离（`instanceID`）**与**精确字段订阅**，避免同文档卸载重开时的迟到回调污染及多余重渲染。

```ts
export type BridgeMarker = { id: string; name: string; frame: number; cameraID: string }

export type LocateChangeRequest = {
  documentID: string
  target: { kind: 'object'; objectID: string } | { kind: 'unit'; unit: string }
  level: 'L1' | 'L2' | 'L3'
  /** 仅当 L1/L3 满足全操作单一有效帧规则，或摄影师显式点击多帧 chip 时非空；否则为 null（严格保留当前帧）。 */
  frame: number | null
  /** 若源证据指向某现存分镜 ID，供编辑器解析最新分镜帧与绑定摄像机。 */
  shotID?: string | null
  /** 经过精确路径取证得到的通道路径；单元级证据不填充此数组。 */
  paths: readonly string[]
  /** 经过精确骨骼取证得到的骨骼键。 */
  bones: readonly string[]
  touchedMaterial?: boolean
  touchedData?: boolean
}

export type CompareRunRequest = {
  documentID: string
  runID: string
  beforeRevision: string
}

export type AfterRestoreRequest = {
  documentID: string
  runID: string
  writtenRevisions: readonly string[]
}

export type OpenSceneBridge = {
  /** 每次 SceneEditor 挂载生成的唯一实例标识，防止同文档重开时旧实例误清或旧回调串台。 */
  instanceID: string
  documentID: string
  /** 最近已确认落库的服务端修订号（来自 s.base.revision），供卡片去重刷新。 */
  revision: string
  markers: readonly BridgeMarker[]
  compare: { runID: string; revision: string } | null
  compareLoading: string | null
  locate(req: LocateChangeRequest): void
  toggleCompare(req: CompareRunRequest): Promise<void> | void
  afterRestore(req: AfterRestoreRequest): void
}

export function setSceneAgentBridge(bridge: OpenSceneBridge): void
export function clearSceneAgentBridge(documentID: string, instanceID: string): void
```

- 仅当当前活动桥的 `documentID` 与 `instanceID` 同时匹配时，`clearSceneAgentBridge` 才会清空；`SceneChangeList` 按需分字段订阅（如 `revision`、`markers`、`compare`、`compareLoading`）而非整对象无差别触发全树重渲染。

### 3. 逐操作绑定的真实工具证据模型（`frontend/src/creative-canvas/editor/agentScene.ts`）

将「发现运行涉及哪些文档」「服务端权威改动条目（`GET /run-changes`）」「单条目的定位精细度」彻底解耦为三层：

```ts
export type EvidenceFrameRef =
  | { kind: 'frame'; frame: number }
  | { kind: 'shot'; shotID: string }

/** 单次工具操作（或单物件更新项）的不可拆分证据原子，保留目标、作用域与帧归属的对应关系。 */
export type OperationEvidence = {
  targetKey: string        // 'object:<id>' 或 'unit:environment' | 'unit:render' | 'unit:timeline'
  scope:
    | 'shot'               // 顶层 shot 隔离写入或分镜专属操作
    | 'frame'              // 显式 animation.set/delete 指向单帧
    | 'global'             // 不带 shot 的基础字段写入、write_model、set_instance_model 等
    | 'clear_channel'      // animation.clear（整通道作用，非单帧）
    | 'delete_object'      // remove_objects
    | 'revert'             // edit_scene.operations[].op === 'revert_run'
    | 'unknown'            // 未识别操作或超长结果截断导致无法确认写入子集
  frameRef?: EvidenceFrameRef
  paths: string[]
  bones: string[]
  touchedMaterial: boolean
  touchedData: boolean
}

export type TargetEvidence = {
  ops: OperationEvidence[]
  /** 是否存在超长截断结果或详情读取不完整（为 true 时禁止自动升 L1 跳帧）。 */
  incomplete: boolean
}

export type ResolvedLocation = {
  level: 'L1' | 'L2' | 'L3' | 'none'
  /** 已结合活体 bridge.markers 解析并升序去重的「当前有效」帧号集合（已删分镜自动剔除）。 */
  frames: number[]
  /** 仅当满足严格单帧一致性条件时非空；否则严格为 null（绝不盲猜跳帧）。 */
  autoFrame: number | null
  autoShotID: string | null
  /** 仅含来自确凿参数/路径证据的具体通道，用于精确渠道高亮与聚焦。 */
  paths: string[]
  bones: string[]
  touchedMaterial: boolean
  touchedData: boolean
  badge: string
}
```

### 4. 预览所有者令牌与骨骼编辑会话上下文（`pose/live.ts` + `pose/euler.ts` + `panels/Properties.tsx`）

```ts
// pose/live.ts
export type LivePose = {
  owner: string            // 如 'viewport:modal' | 'pose-panel:<bone>' | 'npanel:<bone>'
  objectID: string
  pose: NonNullable<SceneObject['pose']>
}
export function setLivePose(owner: string, objectID: string, pose: LivePose['pose']): void
export function clearLivePose(owner: string): void

// 骨骼单次数值编辑会话锁定上下文
export type PoseEditContext = {
  documentID: string
  objectID: string
  modelKey: string
  boneKey: string
  frame: number
  shotID: string | null
  startQuat: readonly number[] | null
  startHips: readonly number[] | null
}
```

## 模块职责与协作

```text
┌─────────────────────────────────────────────────────────────────────────────────┐
│ 3D 场景编辑器 (frontend/src/creative-scene/)                                     │
│                                                                                 │
│  SceneEditor.tsx (三模式编排 + 统一预览仲裁 + AI 桥接宿主)                         │
│   ├── 统一 PreviewController ──▶ 仲裁 HistoryPanel 与 AI Compare readRevision     │
│   │     └─ panels/HistoryPanel   (上移 readRevision；confirmRestore 绑定版本号)   │
│   ├── panels/Toolbar.tsx ──────▶ 三模式工具/动作 + 真实能力护栏 + ToolbarOverflow  │
│   ├── panels/MenuBar.tsx ──────▶ 物体/姿态/面编辑 Header 菜单 (<760px 紧凑折叠)    │
│   ├── Viewport.tsx ────────────▶ 显式指针分派表 (poseTool/faceTool/右键菜单)       │
│   │                              + CompareViewLock 冻结同机位视点与投影参数       │
│   ├── pose/PosePanel.tsx ──────▶ 相对静止姿态 XYZ & 骨盆位移 + 上下文安全编辑会话  │
│   │     ├─ pose/euler.ts         (完整浮点精度 + 1 位小数展示 + [-100, 100] 钳位) │
│   │     ├─ pose/live.ts          (owner 令牌隔离预览)                             │
│   │     └─ panels/Properties.tsx (NumberField 上下文绑定，防 300ms 延迟错写)       │
│   ├── panels/NPanel.tsx ───────▶ 224px 按需浮层 (AxisGizmo 下方、非吞键 menu)      │
│   │     └─ panels/MaterialSlots  (复用共用模型「只改这个 / 所有实例」分叉确认)      │
│   ├── panels/StatusBar.tsx ────▶ .cc-scene-mode-object + .cc-scene-mode[data-mode]│
│   ├── panels/ShortcutSheet.tsx ▶ 补齐「姿态模式」组 (keymap.ts 唯一真源)           │
│   ├── agentActivity.ts ────────▶ 60s 物件 + 全局单元(env/render/timeline) 感知     │
│   │     ├─ panels/Outliner.tsx   (琥珀左竖条 + focusObject 滚动聚焦)               │
│   │     ├─ 属性竖排图标轨        (环境/渲染琥珀点)                                 │
│   │     └─ timeline/TimelinePanel(分组 vs 精确通道高亮 + 降级聚焦与选区隔离)       │
│   └── agentBridge.ts ◀═══════════╤═══════════════════════════════════════════════│
└──────────────────────────────────┼──────────────────────────────────────────────┘
                                   │ sceneAgentBridge (vanilla Zustand, instanceID 隔离)
┌──────────────────────────────────┼──────────────────────────────────────────────┐
│ 画布 AI 助手 (frontend/src/creative-canvas/editor/)                              │
│                                  ▼                                              │
│  AgentScene.tsx (SceneRunChanges -> SceneChangeList)                            │
│   ├── 跟踪 block.state / task.state / task.revision (支持后台 write_model 晚完成) │
│   ├── agentScene.ts: 逐操作 OperationEvidence -> resolveEntryLocation()          │
│   │                  + restoreScopeText(change + target + units + from_revision) │
│   ├── 头部: 「对比改前画面 / 切回改后画面」 + 可见范围提示 + 多帧有效 chips        │
│   └── 刷新控制: (documentID, runID) 单飞 + pendingReload + 代次校验 + 已恢复持久化 │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## 关键机制

### 1. 三模式工具/菜单/指针分派、`N-Panel` 几何约束与单层 `Esc`

#### 1.1 真实骨架能力检测（替代单一 `humanoid` 布尔值）

- 在 `pose/state.ts` 或 `pose/ik.ts` 派生细粒度 `PoseCapabilities`：
  - `hasEditableBones: boolean`（存在至少一根可编辑骨骼；为 `false` 时 AI 定位自动回落物件级而非强行进空姿态模式）；
  - `canIK: boolean`（`!!posable?.prepared && Object.entries(ikChains).some(([end, chain]) => Boolean(posable.mapping[end] && chain.every((k) => posable.mapping[k])))`，并在拖具体肢体末端时校验该末端自身链条完整）；
  - `canHips: boolean`（`!!posable?.prepared && Boolean(posable.mapping.hips)`）；
  - `canMirror: boolean`（`!!posable?.prepared && hasCompatibleClipboard`）。
- T-Panel、Header 菜单、右键菜单与 `PosePanel` 全部以 `PoseCapabilities` 判定禁用态，并在 `title` / `hint` 明确告知缺失原因（如「当前骨架缺少完整肢体 IK 链」「非人形骨架不支持骨盆位移」「剪贴板暂无可镜像姿态」）。

#### 1.2 `Viewport.tsx` 显式指针分派优先级表（覆盖 P2-1）

指针按下/移动/释放严格按以下优先级分派（`12px` 选骨半径来自 `pose/pick.ts:97`，拖动门槛沿用 `dragThreshold = 4` 即 `hypot > 4`）：

| 优先级 | 条件 / 手势 | 行为与边界 |
|---|---|---|
| 1 | `modal.current !== null` | 左键确认、右键取消并设置 `modalJustCancelled = true`；消费 `stopImmediatePropagation()`，**同一释放/随后 `pointerup` 绝不再触发右键菜单或选骨/选面**。 |
| 2 | 左键命中 `AxisGizmo`（且 `showOverlays`） | 切换预设正交视角，不进入选区/拖动。 |
| 3 | `Alt + 左键` / 中键 | 交给 `CameraControls` 环绕/平移导航（不拦截为工具操作）。 |
| 4 | `pointercancel` / 失去指针捕获 / 切模式 / 进只读或对比 | 立即清空 `down`、`boxing`、清理属于视口 `owner` 的 `livePose`，取消未提交手势。 |
| 5 | **姿态模式** 左键（`!readOnly && !u.preview`） | • `poseTool === 'select'`：未越 `4px` 释放 → `onBonePick(boneAt, shift)`；越 `4px` 且按下命中「已选中的有效 IK 末端」→ 启动 `beginBones(id, [bone], 'grab', true)`（Auto-IK）；其他拖空不进框选。<br>• `poseTool === 'fk'`：未越 `4px` 释放 → 常规选骨；越 `4px` 且按下命中骨骼 → **若该骨已在 `pm.selected` 中则保留当前多选集体旋转**，否则单选该骨，立即 `beginBones(id, targets, 'rotate', true)`。<br>• `poseTool === 'ik'`：未越 `4px` 释放 → 常规选骨；越 `4px` 且按下命中有效 IK 末端（`canIKFor(bone)`）→ 选中该末端并启动 `beginBones(id, [bone], 'grab', true)`（未命中有效末端则温和提示并忽略）。<br>• `poseTool === 'hips'`：未越 `4px` 释放 → 常规选骨；越 `4px` 且 `canHips` 且命中骨盆或已选骨盆（空白处不抢占未选时点击）→ 选中 `hips` 并启动 `beginBones(id, ['hips'], 'grab', true)`。<br>• 双击在姿态模式下仅走正常两次释放，不触发物体模式双击行为。 |
| 6 | **面编辑模式** 左键（`!readOnly && !u.preview`） | • `faceTool === 'pick'`：未越 `4px` → `onFacePick(faceAt, shift)`；越 `4px` → 框选面（`Shift` 加选、`Mod` 减选、无修饰替换）。<br>• `faceTool === 'box'`：未越 `4px` 原地点击 → **无操作（不误清选区）**；越 `4px` → 框选面。<br>• `faceTool === 'linked'`：未越 `4px` 点击命中面片 → **无修饰键时替换选区为该连通块，`Shift+点击` 时加选该连通块**（点空白无修饰键清空选区）；越 `4px` 拖动 → 取消本次连选不误触发（键盘 `L` 保持悬停加选、`Ctrl+L` 保持扩展选区）。 |
| 7 | **右键释放**（`d.button === 2 && !d.dragging && !modalJustCancelled`） | • 物体模式：保持既有逻辑，并按活动物件能力补充「进入姿态模式 / 进入面编辑」。<br>• 姿态模式：检测 `boneAt(x, y)`，若命中未选中骨骼则先选中该骨（空白处右键保留当前选区）；弹出 `menu: readOnly || u.preview ? 'view' : 'pose'`。<br>• 面编辑模式：弹出 `menu: readOnly || u.preview ? 'view' : 'face'`。 |

#### 1.3 Header 菜单、共享模型 32 槽护栏与 `ToolbarOverflow`

- `MenuBar.tsx` 接收 `mode: Mode`：
  - `'object'` → `['add', 'select', 'object', 'view']`；`'pose'` → `['select', 'pose', 'view']`；`'edit'` → `['select', 'face', 'view']`；
  - 紧凑折叠实际阈值对齐现网 `layout.ts:92-99`（视口宽 `< 760px` 触发 `compactHeader`）；
  - `ToolbarOverflow` 与 `Toolbar` 共享同一份 `modeToolItems(props)` 构造器，沿用 `MenuBar.tsx:19-45` 的 `preceding` 机制合并次级菜单，且清晰区分「摄影师手动隐藏工具栏（`u.toolbar === false`）」与「窄屏自动收纳（`tpanelWidth === 0`）」。
- **共享模型最多 32 槽的面分配确认（覆盖 P2-4）**：
  - 绝不在右键/Header `面` 菜单里按 32 槽 × 2 选项展开 64 个扁平项；
  - 从 `MaterialSlots.tsx:196-227` 抽离/共享统一的共用模型面分配请求处理：右键 `面` 菜单、Header `面` 菜单与 `N-Panel` 均展示可滚动的槽位列表（每槽 1 项，菜单设置 `max-height: min(360px, calc(100vh - 96px)); overflow-y: auto` 并在 `ContextMenu.tsx` 校正底边溢出）；
  - 当 `sharingInstances(objects, o.id).length > 0` 且摄影师选定目标槽位时，统一在视口/面板内弹出轻量暗房内联确认卡（非 `window.confirm`）：「与 N 个实例共用 · 只改这个 / 所有实例 / 取消」，彻底避免 64 项炸屏且 100% 保持显性区分。

#### 1.4 状态栏徽章、浮层 `N-Panel` 几何与单层 `Esc` 优先级（覆盖 P2-3 / P2-4 / P2-7）

- **状态栏徽章**：
  - `modeKind === 'object'` → `<span className="cc-scene-mode-object" data-mode="object">物体模式</span>`；
  - `modeKind === 'pose'` / `'edit'` → 保留精确类名 `.cc-scene-mode[data-mode="pose"|"edit"]` 与原有精确文本（`姿态模式：<角色名>` / `面编辑：<物件名>`），`.cc-scene-mode` 与 `.cc-scene-mode-object` 共用基础胶囊、单行截断与 `max-width` 规则；
  - 同步删除 `SceneEditor.tsx:2341`（`视图 > 显示侧栏`）与 `SceneEditor.tsx:2419`（顶栏「切换侧栏」按钮）上过时的 `N` 快捷键文案。
- **浮层 `N-Panel`（`panels/NPanel.tsx`）**：
  - 挂载于 `.cc-scene-view-stage` 内：`position: absolute; right: 12px; top: 124px; width: 224px; max-height: calc(100% - 136px); overflow-y: auto`（`showOverlays === false` 时 `top: 12px; max-height: calc(100% - 24px)`）；
  - 当视口上方出现改前对比横幅（`.cc-scene-banner`，位于 `.cc-scene-view-stage` 之前）且底部工作区打开时，`.cc-scene-view-stage` 高度自然压缩，`N-Panel` 的 `max-height: calc(100% - 136px)` 自动触发内部滚动，绝不遮挡顶部横幅、右上角 `AxisGizmo` 或底部相机取景框按钮；严格 `0 backdrop-filter`；
  - `keymap.ts` 将 `KeyN` 绑定为 `toggle-npanel`（在 `input`/`textarea`/`select`/`contenteditable`、IME `isComposing`、以及助手输入框聚焦时不触发；按住仅触发一次）。
- **跨视口/浮层/对比/助手的单层 `Esc` 消费顺序**：
  - 每次按下 `Esc` **仅消费最顶层一层**：
    1. 正在进行的文本输入（含助手输入框，完全由输入框自身消费，3D 编辑器绝不劫持）、`NumberField` 数值滑拖、模态变换（`G`/`R`/`S`）或对焦拾取（`pickFocus`）；
    2. 弹出层（`ContextMenu` / `RenamePopup` / `ShortcutSheet` / `ConfirmDialog` / 模式轮盘）；
    3. 退出同机位改前对比（`u.preview?.compare`）或普通历史预览（`u.preview`）；
    4. 收起按需浮层 `N-Panel`（`u.npanelOpen`）；
    5. 既有姿态模式/面编辑清空选区（离开模式仍由 `Tab` 轮盘负责）。
  - **助手卡片进入对比后的键盘回退**：当 `u.preview?.compare` 激活时，`SceneEditor` 注册一个受控的 `window` 级 `keydown` 监听——**仅当 `event.key === 'Escape'` 且 `event.target` 不是文本输入元素（`input`/`textarea`/`select`/`isContentEditable`）且编辑器内无更高优先级层（1/2）**时退出改前对比；同时右侧助手卡片头部的「切回改后画面」按钮始终保持可键盘聚焦触发，确保无论焦点在卡片还是视口都能一键回到改后画面且绝不破坏助手输入框文本与焦点。

### 2. 可编辑骨骼姿态面板与上下文安全的编辑会话（覆盖 P1-4 / P2-2）

- **纯数学模块 `pose/euler.ts`**：
  - 沿用现有 `PosePanel.tsx:14-16` 的 `Euler('XYZ')` 顺序；内部计算**保留完整双精度浮点**，仅在格式化给 UI 展示时保留一位小数并规整 `-0 → 0`（`formatDeg`）；
  - 面板与 `N-Panel` 字段分组明确标示为「**相对静止姿态 XYZ（°）**」与「**骨盆位移 XYZ（m）**」（人形写入标准空间相对静止旋转与米制偏移，非人形写入节点相对静止局部旋转，与 `rig/poseEdit.ts:71-87` 及 `backend/internal/creativescene/pose.go:23-24, 38, 89-104` 完全一致）；
  - `clampHipsPosition` 严格钳位每轴至 `[-100, 100]`。
- **`livePose` 所有者令牌（`pose/live.ts`）**：
  - `Viewport` 模态 `R`/`G` 使用 `owner: 'viewport:modal'`，`PosePanel` 使用 `owner: 'pose-panel:${boneKey}'`，`NPanel` 使用 `owner: 'npanel:${boneKey}'`；
  - `clearLivePose(owner)` 仅在 `livePose.getState()?.owner === owner` 时清空；新交互启动可直接覆盖为新 `owner`，避免某面板卸载或释放时误清另一入口正在进行的实时预览。
- **上下文安全的 `NumberField` 编辑会话（`panels/Properties.tsx` + `pose/PosePanel.tsx` + `panels/NPanel.tsx`）**：
  - `NumberField` 支持可选 `contextKey?: string`（传入 `${documentID}:${objectID}:${modelKey}:${boneKey}:${frame}:${shotID ?? ''}`）与 `onContextChange?: 'commit-captured' | 'cancel'`：
    - 文本框进入编辑（`dirty.current === true`）那一刻捕获当时的提交回调快照 `capturedCommitRef`（绑定进入编辑时的目标对象、模型指纹、骨骼、帧/分镜与起始姿态）；
    - 当 `contextKey` 变化（如 300ms 延迟窗口内切帧、换活动骨、从助手卡片定位、远端换模型）或组件卸载时：取消未到期的 300ms 定时器，对**被捕获的旧上下文**校验对象/模型/骨骼仍有效且未与当前帧冲突——有效则按**旧上下文目标帧与旧骨骼**安全提交一次（绝不调用指向新帧的 `latest.current.onCommit`！），失效则取消并给出温和提示「目标已切换，未提交的骨骼输入已取消」；
    - 滑拖（`onPreview`）期间维护局部 `[x, y, z]` 欧拉三元组防止 `±90°/±180°` 万向锁翻跳；外部校验不再仅比量化四元数字符串，而是同时比对 `contextKey`（帧/模型/骨骼）与完整四元数，若远端在拖拽中修改了同骨其他轴则取消并刷新基准态；
    - 滑拖松手沿用 `NumberField` 既有 `onPreview(null)` + `runScrubCommit(() => onCommit(val))`，`SceneEditor.applyPoseEdit(objectID, patch, text, options?: { merge?: string; targetFrame?: number })` 向后兼容现有 3 参调用，并显式支持锁定 `targetFrame`。
- **三路提交与撤销语义（清晰对齐生产链路）**：
  1. **已有动画通道 + 关闭自动关键帧**：修改骨骼欧拉角或骨盆位移走 `routeEdit()` 本地草稿分支 → **0 次服务端网络写入**、写入橙色 `unkeyed`（受 U6 多帧草稿池保护）并经 `undo.allocateOrder()` 记录 **1 步本地草稿撤销**；
  2. **无动画通道 + 关闭自动关键帧**：单次编辑写入基础姿态（松手/确认单步提交），自动采集首次打帧所需 `baseline`（后续同帧按 `I` 可保持其余分镜不变），**1 步服务端撤销**；
  3. **开启自动关键帧**：单次编辑直接向目标帧写入关键帧（分镜帧走分镜隔离），**1 步服务端撤销**。
- **多选骨骼交互**：`PosePanel` 将活动骨骼（`selected.at(-1)`）置顶并高亮，其余已选骨骼以独立行展示——明确「拖拽/输入哪一行即编辑哪一根骨骼」，点击行标题可切换为活动骨骼；视口多选 `R` 旋转与 `I` 自动带入本次 IK 链（`withIK`）100% 沿用原路径。

### 3. `AgentActivity` 单元/通道粒度高亮与 Dope Sheet 优雅降级聚焦（覆盖 P2-5 / P2-6）

- **`agentActivity.ts` 扩展**：
  - `Recent` 扩展为 `{ revision: string; at: number; objects: string[]; units: string[] }`；
  - 新增 `revisionUnits(item)` 从后端真实下发的 `changed_units` 与 `annotated_units` 提取 `'environment' | 'render' | 'timeline'`；
  - 新增 `highlightedUnits(state)` 汇总 60 秒内助手修改的全局单元；
  - 新增 `editedGlobalUnits(ops)` 与 `editedTargetsFromKeys(ids, paths)`：**同时接入 `SceneEditor.edit()` 与绕过 `edit()` 的 `writeKeys()` 摄影表操作**，并对本地暂存草稿与已落修订分别输出准确轻提示（「助手刚刚修改了这项设置，你的改动已暂存为本地草稿」 vs 「助手刚刚修改了这项设置，你的改动已正常生效」），绝不阻断操作。
- **单元级 vs 精确通道级视觉区分**：
  - 明确区分三态：烘焙进行中（脉动描边/占位）、60 秒内助手受改（柔和琥珀左竖条/图标轨圆点）、摄影师当前活动选区（高亮边框与背景）；
  - `AgentActivity` 的单元级信息仅点亮大纲行、属性竖排图标轨（世界环境 / 渲染设置圆点）与 Dope Sheet **物件/场景分组头**；**仅当助手卡片定位传入经核实的精确路径（`dopeFocus.path`）或该行处于对应精确证据路径集合内时**，才对具体通道行施加通道级「被修改」聚焦标记。
- **Dope Sheet 优雅降级聚焦与选区安全隔离**：
  - 定位触发 `dopeFocus` 时按实时渲染树逐级降级：
    1. 若树中存在匹配的精确通道行（`targetId` + `path`）→ 切 `dopesheet`、展开对应分组（含 `${targetId}:pose`）、仅当该目标行被当前搜索/「仅看选中」隐藏时放宽筛选，将 `treeScroll` 与 `lanes` 同步滚至该行并施加非破坏性聚焦高亮（`data-focus-target="true"` + `1.8s` 琥珀脉冲）；
    2. 若精确通道无行（如该通道键已被删、或 L2 仅改材质未开动画），但存在该物件/场景分组行 → 降级滚至分组头；
    3. 若 Dope Sheet 中根本无该目标行 → **绝不清空摄影师已有 `query` / `selectedOnly` 筛选，也不滚向无关行**，保留大纲聚焦与属性页签定位；
    4. 若该物件已不存在于当前场景 → 温和提示「『物件名』当前不在场景中」。
  - `dopeFocus` 的高亮标记**绝不自动写入可按 `X` 删除的 `selectedKeys`**，防止摄影师定位查看后按 `X` 意外删除关键帧。

### 4. 三层解耦的真实工具证据定位（覆盖 P1-1）

#### 4.1 块状态监听与后台 `write_model` 晚完成重取证（`AgentScene.tsx`）

- `SceneRunChanges` 筛选工具块的依赖签名不再仅用 `writes.map(b => b.id).join(',')`，而改为包含块终态与后台任务态及修订号：
  ```ts
  const key = writes
    .map((b) => {
      const task = blockTask(b)
      return `${b.id}:${b.state}:${task?.state ?? ''}:${task?.revision ?? ''}`
    })
    .join(',')
  ```
- 复用既有 `agentBlocks.ts` / `agentRuns.ts` 的任务合并能力：当一轮已结束但后台 `write_model` 任务仍在运行（`task.state === 'running'`）时，保留已发现的文档卡片；当后台任务随后完成（`task.state` 变为 `'succeeded'`/`'failed'`/`'cancelled'`/`'expired'` 且 `task.revision` 递增）时，自动失效该块的 `finishedDetail` 缓存并重新拉取详情与触发对应 `SceneChangeList` 刷新，**确保仅含后台烘焙的运行绝不漏卡，且 SSE 实时结束与整页重载得到完全一致的条目与定位等级**。
- 清单渲染以 `GET /run-changes` 为唯一条目权威：即使某个工具块的 `finishedDetail` 请求失败，仍正常展示 `GET /run-changes` 全部条目（回落 L2/L3），并在条目加载失败时允许后续重试取证。

#### 4.2 四类工具路径的严谨解析规则（`agentScene.ts`）

| 工具路径 | 真实成功判据（核对后端源码） | `OperationEvidence` 提取规则 |
|---|---|---|
| **普通 `edit_scene`** | `block.state === 'succeeded'`、`detail.result` 可解析、非 `status === 'conflict'` 且 `typeof result.written_revision === 'number'`；若输出被超长截断为 `{success: true, item_id, byte_size, read_tool, preview}`，以 `changes.revisions` 校验存在实际写入并标记 `incomplete = true` | 读取原始 `detail.arguments`：按操作逐条生成 `OperationEvidence`：`update_objects`（区分带 `shot` → `scope: 'shot'`；带 `animation.set/delete` → 逐帧 `scope: 'frame'` + `path`/`bone`；带 `animation.clear` → `scope: 'clear_channel'`；无 `shot` 且写基础字段 → `scope: 'global'`）、`add_objects`（仅 `shot && only_in_shot` 为 `shot`，否则 `global`）、`remove_objects`（`delete_object`）、`set_environment` / `set_render`（同上按 `shot`/`animation`/`global` 拆分）、`add_shot` / `update_shot` / `remove_shot`（目标 `unit:timeline`）、`set_instance_model`（`global`, `touchedData`）、未知操作（`unknown`）。 |
| **`edit_scene` 内 `revert_run`** | 同上，`op.op === 'revert_run'`；检查 `result.written_revision`、`result.restored`、`result.skipped` | 独立分支：零写入（`written_revision == null`）不产生证据；实际撤回的目标生成 `scope: 'revert'`（不产生单帧自动跳帧，保留当前帧定位到对应物件/单元）。 |
| **前台 `write_model`** | `block.state === 'succeeded'`、`result.status === 'succeeded'` 且 `typeof result.written_revision === 'number'`（来自 `BA/scene_tools.go:607-616`，**绝不使用内部 `BakeResult.revision`**） | 按 `result.object_ids`（回退 `arguments.target.replace.object_id`）生成 `scope: 'global'`, `touchedData: true`。 |
| **后台 `write_model`** | 初始块返回 `{task_handle, state: "running"}` 不算终态写成功；以 `blockTask(block)` 终态（`task.state === 'succeeded'`）及更新后详情的 `written_revision` / `object_ids` 为准（失败/取消/过期忽略） | 成功落库后按 `object_ids` 生成 `scope: 'global'`, `touchedData: true`；同时触发 `SceneChangeList` 刷新获取最新 `GET /run-changes`。 |

#### 4.3 严格的 L1 / L2 / L3 / `none` 判定与定位执行（`resolveEntryLocation` + `SceneEditor.locate`）

- 将每条 `OperationEvidence` 的 `frameRef` 结合活体 `bridge.markers` 解析：
  - 若 `frameRef.kind === 'shot'` 且在活体 `markers` 中找不到该 `shotID`（已删分镜）→ 记 `hasUnresolvedRef = true`，绝不将剩余帧误升为唯一帧；
  - 收集所有有效解析出的升序去重帧号 `frames`。
- **判定规则**：
  - 若 `entry.target.kind === 'unit'`：
    - 若 `unit === 'objects'` 或不属于 `'environment' | 'render' | 'timeline'` → **`level = 'none'`**（保留服务端条目展示，禁用精确定位）；
    - 否则 → **`level = 'L3'`**；仅当 `!evidence.incomplete && !hasUnresolvedRef && ops.length > 0 && ops.every(o => o.scope === 'shot' || o.scope === 'frame') && frames.length === 1` 时 `autoFrame = frames[0]`（若来自分镜附带 `autoShotID`），否则 `autoFrame = null`（严格保当前帧；`frames.length >= 2` 时展示可选帧 chips）。
  - 若 `entry.target.kind === 'object'`：
    - 仅当 `entry.change !== 'removed'`、object 存在于当前场景、`!evidence.incomplete && !hasUnresolvedRef && ops.length > 0 && ops.every(o => o.scope === 'shot' || o.scope === 'frame') && frames.length === 1 && (paths.length > 0 || bones.length > 0)` 时 → **`level = 'L1'`**，`autoFrame = frames[0]`（附 `autoShotID`）；
    - 否则 → **`level = 'L2'`**，`autoFrame = null`（**严格保留当前帧不盲猜**；若 `frames.length >= 1` 且未自动跳帧，在条目下展示这些有效帧号作为可选跳转 chips，摄影师点击某帧才跳转）。
- **`SceneEditor.locate(req)` 确定性执行顺序**：
  1. **先废止一切在途预览请求**（递增 `previewReqRef.seq` + `abort()`）并退出改前对比/历史预览（`preview: null`）；
  2. 若 `u.playing` → `stopPlayback()`；
  3. 若 `req.frame !== null`：若 `req.shotID` 匹配现存 marker 且 `marker.frame === req.frame` 调 `goToShot(marker)`（走 U6 多帧草稿池保护并切绑定相机），否则 `goToFrame(req.frame)`；
  4. **L3（`environment` / `render` / `timeline`）**：严格不改 `u.selection` / `u.faceEdit` / `u.poseMode`，仅切对应全局属性页签（非窄屏展开左栏，窄屏 `< 1200px` 不弹走右侧助手）或展开底部时间线，并按降级规则触发 `dopeFocus`；
  5. **L1 / L2（物件）**：若物件不存在则温和提示并返回；若涉及骨骼且该角色具备 `modesFor.includes('pose')` 与有效可编辑目标骨骼（`prunePoseMode` 非空），进入/保持姿态模式并选中有效骨骼、切 `pose` 页签（否则回落物件级）；同步更新 `previousSelection.current = { hasObject: true, activeID: object.id }` 防 `selection` effect 覆盖目标页签；非窄屏展开左栏、窄屏 `< 1200px` 不弹走助手；触发 `outlinerFocus` 与优雅降级 `dopeFocus`。

### 5. 统一预览仲裁器、真同机位对比与整场恢复安全绑定（覆盖 P1-2 / P1-3）

- **统一预览请求控制器（`SceneEditor.tsx` 唯一仲裁，上移 `HistoryPanel.tsx` 读取）**：
  - `HistoryPanel` 不再自行调用 `readRevision`，改为接收 `onSelectRevision(revision: string)`、`loadingRevision: string | null`、`previewError: string`；
  - `SceneEditor` 持有 `previewReqRef = { seq: 0, source: 'history' | 'compare' | null, runID: string | null, revision: string | null, controller: AbortController | null }`：
    - `cancelPendingPreview()`：递增 `seq`、调用 `controller?.abort()`、清空 `compareLoading` / `historyLoading`；
    - 凡触发 `locate`、`goToFrame`/`goToShot`、`afterRestore`、关闭预览、切换文档、卸载，均先调用 `cancelPendingPreview()`；
    - **点击同一轮正在加载的对比按钮**（`previewReqRef.source === 'compare' && previewReqRef.runID === req.runID`）：确定性取消在途请求、清空 `compareLoading`，保持原实时画面不变；
    - **已处于该轮对比时再次点击**：`cancelPendingPreview()` 并置 `preview: null`，立即回到改后实时画面；
    - 发起新请求（历史 `source: 'history'` 或对比 `source: 'compare'`）前先 `cancelPendingPreview()`，响应到达后校验 `seq === previewReqRef.seq && !signal.aborted && mountedInstanceID === instanceID`，彻底杜绝「慢历史 H 覆盖对比 A 并清选区」；
    - `confirmRestore` 从布尔值改为 `confirmRestoreRevision: string | null`，点击普通历史横幅「恢复到此版本」时锁定当时的 `u.preview.revision`；执行确认前再次校验 `const p = ui.getState().preview; if (!p || p.compare || p.revision !== confirmRestoreRevision) return`，彻底杜绝恢复错版本。
- **对比态与实时编辑态分离（保留模式/选区/草稿 + 冻结同机位 + 静音口径一致）**：
  - 进入对比若处于播放态：调用 `stopPlayback()` 停于当前播放帧（`stopPlaybackState` 语义），保留全部 `unkeyed` 与 `stashedDrafts`；
  - 在 `Viewport` 暴露 `captureViewLock()`：抓取当前 `CameraControls` 实际 `position` / `target` 与相机 `ortho` / `fov` / `zoom` 及 `ui.getState().cameraView`，结合改前快照是否包含该 `cameraView` 构造 `CompareViewLock`；
  - **对比态绘制规则**：
    - `SceneEditor.tsx` 中 `faceEdit` 与 `poseMode` 的维护 effect 仅在**普通历史预览**（`u.preview && !u.preview.compare`）时退出模式；当 `u.preview?.compare` 激活时，**保持 `poseMode`、`faceEdit`、骨骼/面选区、物件选区与全部草稿池原封不动**，仅令视口与编辑控件进入只读暂停态；退出对比后，既有 effect 自动按最新活体场景重校验对象、模型指纹、骨骼与面拓扑；
    - `Viewport.tsx` 的 `CameraViewRig` 在 `u.preview?.compare` 激活时直接使用 `u.preview.compare.viewLock` 锁死相机位置、目标点与投影参数（绝不因改前版缺相机或相机移动而重置 `cameraView: null` 或偏移视角，也不触发 `viewBack` 回跳）；
    - 求值口径统一：`u.preview?.compare` 与实时画面统一使用 `evaluatePreviewAt(stored, u.frame, u.mutedChannels)`，确保静音通道在改前/改后两侧一致（普通历史抽屉预览仍沿用 `evaluateAt`）；
    - 视口横幅：`.cc-scene-banner.is-compare` 展示 `正在同机位对比改前画面（第 {rev} 版 · 第 {frame} 帧 · 只读）`（若 `cameraMissingInBefore` 附温和标注「改前版本尚未创建此机位，已锁定当前视角」）+ 主按钮 `切回改后画面`（不含整场恢复按钮）。

### 6. 单飞代次刷新、真实单元范围明示与 `session.invalidate()` 同步（覆盖 P1-5 / P1-6）

- **每轮每文档单飞刷新与跨重挂载 `restored` 持久化（`agentScene.ts` + `AgentScene.tsx`）**：
  - 在 `agentScene.ts` 维护模块级 `restoredByRunDoc: Map<string, Set<string>>`（键为 `${documentID}::${runID}`，在 `resetAgentRuns()` 切换工作区时同步清空），确保关闭场景重开或 `SceneChangeList` 重挂载后不丢失「已恢复」识别；
  - `SceneChangeList` 维护单飞状态 ref：`{ inFlight: boolean; pendingReload: boolean; generation: number; lastLoadedRev: string | null; selfInvalidating: boolean }`：
    - 任何刷新请求（首次挂载、恢复完成、`bridge.revision` 变化、`onCanvasInvalidate`、标签页 `visibilitychange` 恢复可见、桥重建）进入统一调度器：
      - 若当前打开场景且 `bridge.revision === lastLoadedRev` 且非显式恢复/重连强制刷新，直接跳过避免重复请求；
      - 若 `inFlight || busy`，置 `pendingReload = true`（绝不丢掉忙时最后一次变动！）；
      - 空闲时经本地 `500ms` 节流窗口（恢复完成与首次挂载立即执行）递增 `generation` 发起单次 `readRunChanges(documentID, runID, signal)`；仅当 `gen === state.generation` 时回写 `setChanges` 并记录 `lastLoadedRev`，彻底消灭旧 GET 晚返回覆盖恢复态；完成后若 `pendingReload` 为真再清标记补发一次；
    - 未落服务端修订的本地暂存草稿（`unkeyed`）不改变 `bridge.revision` 也不发服务端通知，因此卡片不会误报「之后你又改过」。
  - **恢复后单链同步**：`SceneChangeList.restore()` 在 `outcome.written.length > 0` 后：
    1. 将 `outcome.written` 写入 `restoredByRunDoc` 与组件状态；
    2. 置 `selfInvalidating = true` 后调用 `bridge?.afterRestore({ documentID, runID, writtenRevisions: outcome.written })`（编辑器内校验实例 ID、若正对比该轮则退出 `preview: null` 并调用真实接口 `session.invalidate()`）与 `notifyCanvasInvalidate()`（通知画布/其他视图），随后立刻执行一次自身 `load(force: true)`，并在微任务后复位 `selfInvalidating`，避免三重重复请求。
- **真实服务端单元拼写与可见恢复范围说明（覆盖 P1-6）**：
  - 新增纯函数 `restoreScopeInfo(entry: RunChange): { shortLabel: string; detail: string; destructive: boolean }`，严格基于后端真实结构（`BS/run_changes.go:413-457`、`BS/model.go:451-455`、`BS/restore.go:56-151`）：
    - `entry.target.kind === 'unit' && entry.target.unit === 'objects'`：明确标注「层级调整暂不支持逐项恢复，请在历史版本中整场恢复」；
    - 无 `entry.restore` 时：直接展示 `已恢复` 或 `blockedText(entry.blocked)`；
    - 有 `entry.restore`（目标版本取 `entry.restore.from_revision`）：
      - `entry.change === 'added'`：`shortLabel = '移除新增物件'`，`detail = 将移除本轮新增的「${name}」（含摆放与内容，回退至第 ${from} 版，并校验物件列表）`，`destructive = true`；
      - `entry.change === 'removed'`：`shortLabel = '加回被删物件'`，`detail = 将加回本轮删除的「${name}」（含摆放与内容，恢复至第 ${from} 版）`；
      - `entry.change === 'modified'`：按真实单元集合 `entry.restore.units` 精确拼接：
        - `object:<id>` → `摆放、显隐/锁定与变换动画`；
        - `object:<id>:content` → `完整内容单元（含该物件材质、参数、灯光/相机与全部骨骼姿态/动画）`；
        - `environment` → `世界环境设置与环境动画`；
        - `render` → `渲染设置与曝光动画`；
        - `timeline` → `整个时间线（分镜与播放区间）`；
        - 生成完整 `detail`（如 `将恢复「女素体」的完整内容单元（含其他骨骼姿态与动画）至第 4 版`），不仅写入按钮 `title` 与 `aria-description`，且对 `added` / `removed` / 已定位到骨骼或单帧的条目在按钮旁/行副文直接可见呈现 `shortLabel`，确保摄影师点击前完全清楚后果。
  - 保留既有 `undo_all` 多批提交中途遇 409 时如实报告已成功批次并立即重读阻塞状态的语义。

## 精确挂载点清单（预期改动文件）

| 文件 | 变更性质 | 职责 |
|---|---|---|
| `frontend/src/creative-scene/agentBridge.ts` | 新增 | 无 three.js 依赖、带 `instanceID` 隔离的 vanilla Zustand 桥接存储（收口 Epic 未决项 #3） |
| `frontend/src/creative-scene/pose/euler.ts` | 新增 | 四元数 ↔ 相对静止姿态 XYZ 欧拉角纯换算（完整内部精度 + 1 位小数展示）、骨盆位移 `[-100, 100]` 钳位 |
| `frontend/src/creative-scene/panels/NPanel.tsx` | 新增 | `224px` 按需浮层 `N-Panel`（`AxisGizmo` 下方零遮挡、可内部滚动、非吞键 `menu`，适配三模式与空选区） |
| `frontend/src/creative-scene/pose/live.ts` | 改造 | 新增 `owner` 令牌与 `setLivePose` / `clearLivePose`，隔离多入口实时预览所有权 |
| `frontend/src/creative-scene/panels/Properties.tsx` | 改造 | 为 `NumberField` 增加编辑会话 `contextKey` 绑定，防止 300ms 延迟/卸载冲刷错写到新帧或新骨骼 |
| `frontend/src/creative-scene/panels/MaterialSlots.tsx` | 改造 | 抽取/复用共用模型面分配「只改这个 / 所有实例」分叉确认流程，供右键菜单与 `N-Panel` 共享 |
| `frontend/src/creative-scene/panels/HistoryPanel.tsx` | 改造 | 上移 `readRevision` 至 `SceneEditor` 统一预览仲裁器，消除历史预览与对比竞态 |
| `frontend/src/creative-scene/pose/PosePanel.tsx` | 改造 | 可编辑相对静止姿态 XYZ 欧拉角 & 骨盆位移 + `owner` 隔离 `livePose` + 上下文安全编辑会话 + 内联 `KeyDiamond` + 高频动作 + 真实骨架能力护栏 + 替换模型入口 |
| `frontend/src/creative-scene/pose/state.ts` | 改造 | 新增 `invertBones` 与细粒度 `PoseCapabilities` 计算 |
| `frontend/src/creative-scene/panels/Toolbar.tsx` | 改造 | 三模式动态 T-Panel 工具与快捷动作 + `ToolbarOverflow` 复用 `preceding` 同步当前模式与手动/自动收起区分 |
| `frontend/src/creative-scene/panels/MenuBar.tsx` | 改造 | 三模式动态视口 Header 菜单与 `< 760px` 紧凑折叠 |
| `frontend/src/creative-scene/panels/StatusBar.tsx` | 改造 | 三模式语义徽章（`.cc-scene-mode-object` 与 `.cc-scene-mode[data-mode]` 共用胶囊基础样式） |
| `frontend/src/creative-scene/panels/ShortcutSheet.tsx` | 改造 | `order` 补齐 `姿态模式` 分组 |
| `frontend/src/creative-scene/panels/Outliner.tsx` | 改造 | 琥珀变动左竖条 + `focusObject` 滚动聚焦脉冲 |
| `frontend/src/creative-scene/timeline/TimelinePanel.tsx` | 改造 | 物件/场景分组 vs 精确通道高亮区分 + 优雅降级聚焦 + 非破坏性聚焦标记（与 `selectedKeys` 隔离） |
| `frontend/src/creative-scene/input/keymap.ts` | 改造 | `KeyN` → `toggle-npanel`、`select-invert` 扩展至 `pose`、补充姿态 IK 手势说明与单层 `Esc` 规则 |
| `frontend/src/creative-scene/state/sceneStore.ts` | 改造 | `PoseTool`/`FaceTool`/`MenuKind`/`CompareViewLock`/`Preview.compare`/`npanelOpen`/`dopeFocus`/`outlinerFocus` |
| `frontend/src/creative-scene/Viewport.tsx` | 改造 | 按显式优先级表支持 `poseTool`/`faceTool` 与姿态/面编辑右键菜单、右键取消防误弹菜单、`CompareViewLock` 冻结视点与投影参数 |
| `frontend/src/creative-scene/agentActivity.ts` | 改造 | 新增 `revisionUnits`、`highlightedUnits`、`editedGlobalUnits` 追踪全局单元 60s 变动，覆盖 `edit()` 与 `writeKeys()` |
| `frontend/src/creative-scene/SceneEditor.tsx` | 改造 | 三模式编排、统一历史/对比预览仲裁与 `confirmRestoreRevision` 绑定、对比态保模式与静音一致性、单层 `Esc`（含非输入区退对比）、`sceneAgentBridge` 注册与 `session.invalidate()` 同步、同步 `previousSelection`、移除侧栏旧 `N` 提示 |
| `frontend/src/creative-scene/scene.css` | 改造 | 三模式共用胶囊样式、T-Panel 分隔、可编辑骨骼面板、可滚动 `N-Panel` 浮层、大纲/图标轨/摄影表三态高亮、改前对比横幅、可滚动长菜单（严格 0 `backdrop-filter`） |
| `frontend/src/creative-canvas/editor/agentScene.ts` | 改造 | 逐操作 `OperationEvidence` 解析（前台/后台 `write_model`、`revert_run`、截断结果）、严谨 L1/L2/L3/`none` 判定、真实单元拼写 `restoreScopeInfo`、跨重挂载 `restoredByRunDoc` 存储 |
| `frontend/src/creative-canvas/editor/AgentScene.tsx` | 改造 | 追踪 `block.state`/`task.state`/`task.revision` 重取证、单飞 + `pendingReload` + 代次刷新、可点击分级定位、有效帧 chips、可见恢复范围与 tooltip、改前对比按钮、恢复后经 `session.invalidate()` 同步不三重拉取 |
| `frontend/src/creative-canvas/editor/agent.css` | 改造 | 定位条目交互态、有效帧 chips、可见范围徽标（含破坏性新增移除警示）、改前对比按钮激活态 |
| `frontend/scripts/creative-scene-mode-context-ux.test.ts` | 新增 | 全量纯逻辑与可控异步单元测试 |
| `frontend/scripts/creative-scene-mode-context-ux.e2e.mjs` | 新增 | 真实 Chromium 全链路 E2E 验收脚本（覆盖 AC-1 至 AC-4 及自动化主创作闭环） |
| `frontend/scripts/creative-scene.e2e.mjs` | 适配 | 全量复核并适配第 `1553`、`1560`、`2218` 行 `KeyN` 用例并补充验证「切换侧栏」按钮 |

> 边界说明：`agentBlocks.ts` 与 `agentRuns.ts` 已有后台任务合并与 `background_tool.completed` 广播能力，本子项直接复用；`AgentPanel.tsx`、`WorkspacePage.tsx` 属于回归验证边界，无需为桥接新增深层 props。

## 测试与验证策略

1. **纯逻辑与可控异步单测（`frontend/scripts/creative-scene-mode-context-ux.test.ts`，自动入闸 `make test-frontend`）**：
   - `pose/euler.ts` 与 `pose/live.ts`：完整精度四元数 ↔ 相对静止姿态 XYZ 欧拉角往返、近奇点 `±90°` 单轴连续性与未动轴四元数等价、`-0` 规整、`hips.position` `[-100, 100]` 钳位、`livePose` 多 `owner` 互不误清；
   - `pose/state.ts` & `keymap.ts`：`invertBones`、细粒度 `PoseCapabilities`（缺单肢 IK 链 / 缺 `hips` / 非人形）、`KeyN` → `toggle-npanel`（长按不重发）、`pose` `select-invert`、单层 `Esc` 消费顺序、`ShortcutSheet` 含 `姿态模式`；
   - `agentActivity.ts`：`revisionUnits` / `highlightedUnits` 60s 淡出、`editedGlobalUnits` 同时覆盖 `edit()` 与 `writeKeys()`；
   - `agentScene.ts`（**SSE 实时结束与整页重载同形取证矩阵**）：普通 `edit_scene` 成功、冲突后重试、超长输出截断 `{preview}`、前台 `write_model`（`written_revision`）、后台 `write_model`（先 `running` 后 `succeeded`/`failed` 晚完成）、`revert_run` 部分成功/零写入、同轮双文档；覆盖 L1 严格单一有效帧 / 混杂全局写降 L2 / `animation.clear` 降 L2 / 已删分镜不误升 L1 / L3 全局保选区 / `unit: "objects"` 与未知单元 `none`；`restoreScopeInfo` 覆盖 `added`（移除新增）/ `removed`（加回删除）/ `object:<id>` / `object:<id>:content` / `environment` / `render` / `timeline` / `objects` / `from_revision`；
   - `agentBridge.ts` & 异步乱序单测：同文档重开 `instanceID` 隔离、单飞 + `pendingReload` + 代次丢弃旧 GET 响应、重挂载保持 `restoredByRunDoc`、`undo_all` 两批提交第二批 409 照实报告。
2. **真实 Chromium E2E（`frontend/scripts/creative-scene-mode-context-ux.e2e.mjs`，串行执行）**：
   - **AC-1 真实交互与四档几何 DOM 命中**：三模式切换、`<=4px` vs `>4px` 拖动阈值两侧、`Shift`/`Mod` 修饰键、双击、右键取消模态不弹菜单、`Alt+左键`/中键导航、叠加层总开关、32 槽共享模型分叉确认、纯键盘操作与助手输入焦点下 `Esc`/`N`、`1440 / 1280 / 1200 / 1024` 四档宽度下视口宽 `≥ 520px` + 横幅与底部区叠加后的真实剩余高度 + 取景框按钮与浮层滚动控件真实可点；
   - **AC-2 骨骼编辑三路网络写入与撤销矩阵**：覆盖 `30f`/`38f` 数值相同切帧、300ms 输入防抖内换骨/切帧、父子多选、拖动中远端改另一轴、视口 `R`/`G` 接管、面板卸载、自动关键帧开/关、随后按 `I` 带 IK 链；分别精确计数服务端写入与撤销步数（已有通道关自动键 **0 写 + 1 本地撤销**；无通道关自动键改基础值保 `baseline`；开自动键单步写目标分镜），并验证未动轴四元数等价、另两分镜求值不变与换模型零退化；
   - **AC-3 乱序异步控制与同机位对比**：同一真实运行分别走 SSE 结束与整页重载验收同形定位；人工延迟控制乱序响应（历史 H → 对比 A → 定位；对比 A → B → 恢复 A；同场景关闭重开；旧 GET 晚于恢复返回；两批恢复第二批 409）断言最终画面、按钮、机位、模式/选区保持、实际恢复版本及卡片请求数；验证 60s 三态高亮、Dope Sheet 优雅降级聚焦且 `X` 不误删键、对比态冻结同机位与首版禁用；
   - **AC-4 拆分的冲突保护与真实 `changes_since_last_write` 续问**：
     - 场景 A（主创作与续问链，**不混入第二轮助手写入以免前移基线**）：3 分镜 AI 只改第 2 镜（暖色逆光 + 抬左臂）→ 同机位对比 → 恢复主角抬臂（验证可见范围文案与单次刷新）→ 关自动键微调逆光并验证本地草稿未落修订时不提前误报冲突 → 播放预览回帧按 `I` 落修订 → 验证旧卡片自动标不可恢复 → 发送续问分别验证出站 `scene_context.document_id`、正文显式 `scene_ref` 与后端真实 `changes_since_last_write` 基线与摘要文本（Legacy #05）→ 仅导出第二镜并核对第一、三镜求值不变；
     - 场景 B（独立场景/运行）：验证 Dope Sheet 移/删/改关键帧冲突、另一轮助手写入冲突、跨标签页未提交草稿 vs 已落修订差异，以及跨画布/场景同一对话与截图回看（Legacy #04）。
3. **子项自动化 E2E vs Epic AC-8 终验边界**：
   - 本子项 E2E 使用真实 Chromium 与本地前后端服务（严格标注并隔离任何受控网络延迟夹具，避免拦截掩盖真实后端摘要与导出结果）；
   - Epic AC-8 的**真实端到端无模拟导出闭环与 Owner 不看快捷说明的首用可发现性走查**（含 Legacy #04 跨视图等待/截图回看与 #28 叠加层/GPU 容错恢复），单列为子项 4 集成合入 `develop` 后的 **Epic 终验阶段（`lti epic verify` / Owner 亲自走查）**，不在子项自动化脚本中伪装替代。
4. **既有回归套件与红线门禁（串行执行）**：
   - 静态扫描：`0` 原生 `<select>`、`0` `backdrop-filter`、`0` `window.prompt/confirm`、`0` 禁用词「用户」；
   - `npx tsc --noEmit`（双配置）、`npm run lint`、`npm run build`、`make test-frontend`；
   - 真实 Chromium 串行回归：`creative-scene-mode-context-ux.e2e.mjs`、`creative-scene-dope-sheet-playback.e2e.mjs`、`creative-scene-workspace-shell.e2e.mjs`、`agent-scene-mention.e2e.mjs` 与 `creative-scene.e2e.mjs`（姿态/面编辑/键位及全部 `KeyN` 用例）。
