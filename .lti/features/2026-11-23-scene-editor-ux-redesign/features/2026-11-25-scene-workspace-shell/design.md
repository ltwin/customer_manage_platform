# Change 详细设计：scene-workspace-shell

## 继承的设计

- 继承 [Epic: scene-editor-ux-redesign](../../design.md)（批准版本 v2，尤其是共享不变量 **U7（旧版交互零退化与 AI 专道）**、桌面宽度阶梯 §5、旧组件落位映射 §7）与 [UI/UX 设计方案](../../discovery/research/ui-ux-design.md)、[旧版交互保留清单](../../discovery/legacy-interactions.md)（29 项基线中的 `01–04`、`06`、`08–14`、`16–19`、`21–29`），交互原型 [docs/prototypes/scene-editor-ux/v1/](../../../../../../docs/prototypes/scene-editor-ux/v1/) 仅作视觉与交互参考（严禁照抄静态原型对撤销归属、历史抽屉与选区引用的简化逻辑）。
- 不修改任何后端代码、OpenAPI 契约或 `creativedocument` / `creativescene` 数据模型；复用子项 1（`scene-timeline-foundation`）交付的 `SCENE_TARGET`、`resolveKeyTargets`、`keyStateOf`、`insertKeys`、`deleteKeysAt`、`clearChannel` 与 `EvaluatedScene`。

## 领域模型与业务规则

本子项不新增文档持久化字段，全部新增状态均为前端纯 UI/工作区状态（归 `sceneStore.ts`、`viewState.ts` 与本机 `localStorage` 管辖，**绝不触发文档修订**）：

1. **7 页签属性分类模型（`state/sceneStore.ts`）**：
   - `export type SceneTab = 'render' | 'output' | 'environment'`（全局页签，始终可用）
   - `export type ObjectTab = 'object' | 'data' | 'pose' | 'material'`（对象页签，依当前活动物件 `active` 决定可用性与空态说明）
   - `export type PropertiesTab = SceneTab | ObjectTab`
   - **对象页签可用性规则（`tabAvailability(active, model)`）**：
     - `'object'`：选中任意物件可用；无选中时展示「选中物件后在这里调整」
     - `'data'`：选中任意非 `group` 物件（`camera` / `light` / `primitive` / `volume` / `model_instance`）可用，图标随 `active.kind` 动态变化（`Camera` / `Lightbulb` / `Box` / `Cloud` / `Shapes`）；选 `group` 或空选区时显示禁用/空态提示
     - `'pose'`：选中带骨骼的模型实例（`modesFor(active, model).includes('pose')`）可用；其余物件或空选区显示「选中带骨骼的角色可查看或编辑姿态」
     - `'material'`：选中 `primitive` 或 `model_instance`（或处于面编辑模式）可用；灯光/相机/体积/空组显示「此物件类型不包含材质槽」
   - **选区变化与模式切换自动切页签规则（`tabAfterSelection`）**：
     - 保持并扩展既有规则：
       - 从空选区变为有选区（`!had && has`）：切到 `'object'`（保留既有行为与测试期望）；
       - 从有选区变为空选区（`had && !has`）：若当前在任一 `ObjectTab`（`'object' | 'data' | 'pose' | 'material'`），切回 `ui.sceneTab`；若手动停在任一 `SceneTab`（`'render' | 'output' | 'environment'`），保持不动；
       - 始终有选区且切换活动物件时：若停在 `'pose'` / `'material'` / `'data'` 且新活动物件不支持该页签，平滑退回 `'object'`；若支持则停留原页签（如连续在多盏灯之间切换仍停留在 `物件数据` 页签，减少来回点击）；
       - 进入姿态模式（`poseMode` 由空变为非空）自动切到 `'pose'`；进入面编辑模式（`faceEdit` 由空变为非空）自动切到 `'material'`。
   - **快捷键 `I` / `Alt+I` 与滑条入口统一作用域解析（`timeline/keys.ts`、`SceneEditor.tsx`）**：
     - 抽象唯一作用域判定 `keyTabScope(tab: PropertiesTab): 'object' | 'environment' | 'render' | 'none'`：
       - `'environment'` → `'environment'`
       - `'render'` → `'render'`
       - `'output'` → `'none'`（**输出与导出页仅承载分辨率、透明背景与分镜绑定，无任何可动画属性，明确无打帧/删帧目标，严禁误改不可见的曝光通道**）
       - `'object' | 'data' | 'pose' | 'material'` → `'object'`
     - 在 `timeline/keys.ts` 中统一提供两套纯函数解析器并由 `SceneEditor.tsx` 的 `I`、`Alt+I`（替换旧独立 `deleteKeysHere` 的 `unit === 'object'` 分支）与范围滑条 `KeyI`（`SceneEditor.tsx:1511`，改为 `scope !== 'none'`）共同调用：
       - `resolveKeyTargets(scene, selected, propertiesTab, unkeyed, baseline)`：`scope === 'none'` 直接返回 `null`（提示「输出与导出页没有可动画属性」且不写任何通道）；`scope === 'object'` 沿用选中物件或待记录场景改动规则；`scope === 'environment' | 'render'` 仅匹配对应单元通道；
       - `resolveDeleteKeyTargets(scene, selected, propertiesTab)`：`scope === 'none'` 直接返回 `null`（不删任何通道）；`scope === 'object'` 返回 `{ ids: [...selected], paths: undefined }`；`scope === 'environment' | 'render'` 返回 `{ ids: [SCENE_TARGET], paths }`（仅该单元已有通道）。
     - **姿态模式最高优先级保持不变**：`SceneEditor.run('insert-keyframe')` 与 `run('delete-keyframe')` 仍先判断 `if (u.poseMode)`，优先走 `insertBoneKeys()` / `deleteBoneKeys()`，无论当前属性栏停在哪个页签都不破坏姿态模式骨骼打/删帧优先级。
2. **底部工作区状态与本机尺寸记忆（`state/sceneStore.ts`、`viewState.ts`、`layout.ts`）**：
   - `export type BottomTab = 'timeline' | 'assets' | 'poses'`
   - `EditorUI` 增加：`bottomOpen: boolean`（默认 `true`）、`bottomTab: BottomTab`（默认 `'timeline'`）；旧 `sidebarTab` 保留解析迁移以向下兼容已有 `localStorage` 视图（旧视图若存 `sidebarTab: 'assets'`，升级读取为 `bottomOpen: true, bottomTab: 'assets'`）。
   - 本机跨场景面板尺寸记忆存储在 `localStorage['creative-scene-layout:v1']`（纯 JSON，损坏即回落默认值，含 `leftWidth: 312 [260..440]`、`outlinerRatio: 0.36 [0.18..0.68]`、`bottomHeight: 248 [150..440]`），不进入文档快照，也不破坏旧 `viewState` 单测格式。
3. **21 项 Principled BSDF 折叠分组映射（`panels/MaterialSlots.tsx`）**：
   - 以 `materials.gen.json` 中 `principled@1.params` 全部 21 个参数为唯一真源，划分为 7 个 Blender 4.x 语义分组：
     1. `基础表面`（默认展开）：`color`, `metalness`, `roughness`, `ior`, `opacity`
     2. `高光 Specular`：`specular_intensity`, `specular_color`
     3. `透射 Transmission`：`transmission`, `thickness`
     4. `涂层 Clearcoat`：`clearcoat`, `clearcoat_roughness`
     5. `光泽 Sheen（布料）`：`sheen`, `sheen_roughness`, `sheen_color`
     6. `自发光 Emission`：`emissive`, `emissive_intensity`
     7. `各向异性与薄膜`：`anisotropy`, `anisotropy_rotation`（度↔弧度换算沿用既有 `inDegrees`）, `iridescence`, `iridescence_thickness`, `vertex_color`
   - 运行期另含兜底：若未来目录新增未知参数 key，自动归入「其他参数」分组不遗漏；单测断言 7 组并集与 `principled@1.params` 键集合 **100% 严格相等**（21/21 无遗漏无重复）。
   - 分组头部非默认指示点：任一组内参数当前显示值与 `entry.params[k].default` 不等时，分组标题右侧亮琥珀圆点（`--run`），折叠时也能一眼看出哪组有自定义。

## 模块职责与协作

```text
WorkspacePage.tsx (.cc-workspace)
  ├── AgentPanel (open / onOpenChange 受控兼容; .cc-agent-panel 齐边停靠右缘 z:40)
  └── SceneEditor (.cc-scene-editor inset:0 z:32; right 自动等于有效 agentWidth)
        ├── Topbar (40px 文档级: 返回画布 / 标题 / 保存态 / hostHolding / 面板开关 / 个人撤销重做 / 历史 / 截图 / 导出 / 速查 / ✦ 助手)
        ├── Workspace Body (flex row, 由 resolveWorkspaceLayout 统一驱动各栏宽度与让位)
        │     ├── Toolbar / T-Panel (40px / 36px / 0px)
        │     ├── Left Dock (可调宽 260–440px / 可折叠)
        │     │     ├── Outliner (带搜索 + 快捷添加 + 原全部三区拖放/显隐/锁定/重命名/编组)
        │     │     ├── SplitHandle (水平拖拽调比例)
        │     │     └── Properties Shell (36px 竖排 7 图标轨 + 正文区)
        │     │           ├── 1. RenderPanel (渲染设置: DarkroomSelect 引擎 + GI 追踪 + 曝光 + 后端)
        │     │           ├── 2. OutputPanel (输出与导出: 1K–8K + 透明背景 + 分镜单/多选 + 直达 ExportDialog)
        │     │           ├── 3. EnvironmentPanel + PhysicalSkyFields (世界环境 + 8 通道 KeyDiamond)
        │     │           ├── 4. Properties (物件属性: 名称 / XYZ ScrubNumber + KeyDiamond / 显隐锁 / 父级)
        │     │           ├── 5. ObjectDataPanel (随 kind: CameraFields / LightFields / VolumeFields / Primitive / ModelParams / BuiltinModelInfo / ImportedModelInfo / 替换模型 / 存入资产库)
        │     │           ├── 6. PosePanel (骨骼姿态 + 进出姿态模式入口)
        │     │           └── 7. MaterialSlots + TextureFields (独立材质面板 + 21 参数 7 折叠分组 + 6 通道 PBR 贴图)
        │     ├── SplitHandle (竖直拖拽调左栏宽度)
        │     ├── Center Column (min-width: 0; flex: 1; 保证 viewport >= 520px)
        │     │     ├── Viewport Header (36px: 模式 DarkroomSelect + MenuBar + 相机视图 + 叠加层 + 4 档着色 + OverflowMenu)
        │     │     ├── Viewport Stage (Banner / ConflictPrompt / R3F Viewport / FirstRunHint)
        │     │     ├── SplitHandle (水平拖拽调底部高度)
        │     │     └── Bottom Dock (248px 可调 150–440px 或折叠 36px: 时间线 | 资产浏览器[保持挂载] | 姿态架[PoseShelfSlot])
        │     └── Inner Temporary Drawer (互斥: CodePanel 360px | HistoryPanel 280px)
        ├── StatusBar (26px: 模式徽章 + 提示/通知 + 活动状态 + 可点击三档导航切换器 + 后端标签)
        └── Portals & Dialogs (DarkroomSelect 浮层 z:110 / ContextMenu / ModeWheel / ExportDialog / ScreenshotDialog / ImportModelDialog / ModelPicker / ConfirmDialog / ShortcutSheet)
```

## 关键机制

### 1. 纯函数三档自适应、最后打开优先让位与助手会话保活（`layout.ts`、`AgentPanel.tsx`）

核心约束分两级明确：
- **全局硬保底**：在所有受支持桌面宽度（`≥ 1024px`）与**任意面板/抽屉组合**下，**3D 视口可用宽度严格 `≥ 520px`**、**最后请求打开的面板必须可见**，且 `.cc-scene-editor` 与 `.cc-agent-panel` 零重叠、零硬裁切；
- **1440px 默认工作区基线**：在默认组合（T-Panel `40px` + 左侧栏 `312px` + 右侧助手 `392px`，无临时抽屉）下，3D 视口宽度 **`≥ 688px`**（实测 `696px`）。

```ts
export type WidthTier = 'wide' | 'medium' | 'narrow'
export type DrawerKind = 'code' | 'history' | null
export type CompetingPanel = 'agent' | 'drawer' | 'left'

export const MIN_VIEWPORT_WIDTH = 520
export const AGENT_WIDTH: Record<WidthTier, number> = { wide: 392, medium: 368, narrow: 360 }
export const DRAWER_WIDTH = { code: 360, history: 280 } as const

// resolveWorkspaceLayout({
//   windowWidth, toolbarWant, sidebarWant, leftWidthWant, agentWant, drawerKind, lastOpened: CompetingPanel
// }):
// 1. 判定 tier: >=1440 -> 'wide'; >=1200 -> 'medium'; else -> 'narrow'
// 2. 初始意愿宽度（绝不修改用户意愿字段，只推导本帧有效宽度与临时让位标记）:
//    - agentWantW = windowWidth <= 760 ? 0 : agentWant ? AGENT_WIDTH[tier] : 0
//    - drawerW    = drawerKind ? DRAWER_WIDTH[drawerKind] : 0
//    - tpanelW    = toolbarWant ? (wide ? 40 : medium ? 36 : 0) : 0
//    - leftW      = !sidebarWant ? 0
//                   : (tier === 'medium' && agentWant) ? Math.min(clamp(leftWidthWant, 256, 440), 256)
//                   : clamp(leftWidthWant, 260, 440)
// 3. 窄屏 (<1200px) 左侧栏与助手互斥:
//    若 tier === 'narrow' && agentWantW > 0 && leftW > 0:
//      - lastOpened === 'left'  -> 临时隐藏助手 (agentParked = true, agentW = 0)，保留左栏 (clamp 280)
//      - 否则                   -> 临时收起左栏 (leftAutoCollapsed = true, leftW = 0)，保留助手
// 4. 视口保底收敛（保证 windowWidth - agentW - tpanelW - leftW - drawerW >= 520）:
//    a) 若超预算且 leftW > 256: 先将 leftW 缩至 max(256, windowWidth - agentW - tpanelW - drawerW - 520)
//    b) 若仍超预算且 leftW > 0: 临时自动收起左栏 (leftAutoCollapsed = true, leftW = 0)
//    c) 若仍超预算且 tpanelW > 0: 临时自动收起 T-Panel (tpanelAutoCollapsed = true, tpanelW = 0)
//    d) 若仍超预算（如 1200px 助手+代码抽屉 368+360=728 -> 剩 472<520，或 1024px 助手+任意抽屉）:
//       按「最后打开优先」临时隐藏另一竞争栏，且用户意愿不变:
//         - lastOpened === 'drawer' -> 临时隐藏助手 (agentParked = true, agentW = 0)，并重算 tpanel/left 可用空间（确保抽屉可见且视口 >= 520）
//         - lastOpened === 'agent'  -> 临时隐藏抽屉 (drawerAutoHidden = true, drawerW = 0)，并重算 tpanel/left（确保助手可见且视口 >= 520）
// 5. 恢复规则（纯函数天然保证）:
//    - 关闭临时抽屉 (drawerKind -> null) 时，被临时让位的助手/左栏/T-Panel 自动恢复可见；
//    - 关闭助手 (agentWant -> false) 时，被临时隐藏的抽屉/左栏自动恢复可见；
//    - 窗口从 1024px/1200px 拉宽回 1440px 时，所有临时让位标记自动归零，完整恢复用户原面板偏好。
// 6. compactHeader = (viewportWidth < 760) -> 视口 Header 次要菜单项进入 OverflowMenu
```

**各档实测验算（同时断言视口宽度与请求打开的面板均可见）**：
| 屏宽 | 场景状态（含最后打开项） | 右侧助手 | T-Panel | 左侧栏 | 内部抽屉 | 3D 视口宽 | 结论 |
|---|---|---:|---:|---:|---:|---:|---|
| `1440px` | 默认 + 助手展开（无抽屉） | `392px` | `40px` | `312px` | `0` | **`696px`** | ✅（`≥ 688px` 默认基线，三栏全可见） |
| `1440px` | 助手 + `HistoryPanel` | `392px` | `40px` | `0`（临时让位） | `280px` | **`728px`** | ✅（`≥ 520px`，助手与历史同见） |
| `1440px` | 助手 + `CodePanel` | `392px` | `40px` | `0`（临时让位） | `360px` | **`648px`** | ✅（`≥ 520px`，助手与代码同见） |
| `1440px` | 助手收起 + `CodePanel` | `0` | `40px` | `312px` | `360px` | **`728px`** | ✅（`≥ 520px`，左栏与代码同见） |
| `1280px` | 助手展开 | `368px` | `36px` | `256px` | `0` | **`620px`** | ✅（`≥ 520px`） |
| `1280px` | 助手 + `CodePanel` | `368px` | `0`（临时让位） | `0`（临时让位） | `360px` | **`552px`** | ✅（`≥ 520px`，助手与代码同见） |
| `1200px` | 助手展开（中宽边界） | `368px` | `36px` | `256px` | `0` | **`540px`** | ✅（`≥ 520px`） |
| `1200px` | 助手 + `HistoryPanel` | `368px` | `0`（临时让位） | `0`（临时让位） | `280px` | **`552px`** | ✅（`≥ 520px`，助手与历史同见） |
| `1200px` | 助手已开 → 再开 `CodePanel`（`lastOpened='drawer'`） | `0`（`parked` 驻留） | `36px` | `256px` | `360px` | **`548px`** | ✅（`≥ 520px`，代码可见；关代码恢复助手） |
| `1024px` | 助手展开（`lastOpened='agent'`） | `360px` | `0` | `0`（临时让位） | `0` | **`664px`** | ✅（`≥ 520px`，助手可见） |
| `1024px` | 助手已开 → 点开左栏（`lastOpened='left'`） | `0`（`parked` 驻留） | `0` | `280px` | `0` | **`744px`** | ✅（`≥ 520px`，左栏可见且助手草稿/引用不丢） |
| `1024px` | 助手已开 → 再开 `CodePanel`（`lastOpened='drawer'`） | `0`（`parked` 驻留） | `0` | `0`（临时让位） | `360px` | **`664px`** | ✅（`≥ 520px`，代码可见；关代码自动恢复助手） |
| `1024px` | 代码已开 → 点开助手（`lastOpened='agent'`） | `360px` | `0` | `0` | `0`（临时隐藏） | **`664px`** | ✅（`≥ 520px`，助手可见；关助手自动恢复代码） |

**分离「临时让出宽度」与「会话挂载生命周期」（`AgentPanel.tsx` / `WorkspacePage.tsx` / `CanvasView.tsx`）**：
- `AgentPanel` 新增可选 props：`open?: boolean`、`onOpenChange?: (open: boolean) => void`、`parked?: boolean`（默认 `false`）与运行态同步回调；
- 当 `open === true && parked === true`（窄屏切去大纲或抽屉竞争让位时）：**绝不卸载 `<AgentConversation>`**，而是为 `<aside className="cc-agent-panel">` 添加 `hidden` 与 `aria-hidden="true"`（CSS 强制 `.cc-agent-panel[hidden] { display: none !important; }`），若焦点正位于助手内则同步交还编辑器根节点；
- 结果：① 已输入正文（`draft`）、已插入的多批场景引用（`sceneRefs`）、当前会话与待上传附件 100% 驻留不丢；② 摄影师在助手 `parked` 期间切回大纲选中第二组物件时，`AgentConversation` 仍在线监听 `sceneContext` 并将第二组物件写入光标处待选引用（不覆盖已转正的第一组引用）；③ 再次点开 `✦ 助手`（`parked -> false`）时，第一段正文与第二组待选引用按出现顺序完整呈现；④ 普通画布态（`parked === false`）点击关闭仍按原有 `open = false` 卸载，100% 兼容 `creative-agent.e2e.mjs` 的收起再打开重放测试；⑤ `CanvasView.tsx:800` `coveredInsets` 补齐 `agent && !agent.hidden` 防御判断，避免隐藏助手影响画布边距计算；⑥ `CodePanel` 在 `drawerAutoHidden === true` 时同样用 `hidden` 保持挂载，防止临时切去助手时丢失未提交代码草稿。

### 2. 自定义暗房下拉控件（`components/DarkroomSelect.tsx`）与完整键盘接管

- **API 设计**：
  ```ts
  export type SelectOption<T extends string = string> = {
    value: T
    label: string
    subtitle?: string
    disabled?: boolean
    indent?: number
  }
  export function DarkroomSelect<T extends string = string>(props: {
    value: T
    options: readonly SelectOption<T>[]
    onChange: (value: T) => void
    ariaLabel?: string
    title?: string
    disabled?: boolean
    placeholder?: string
    searchable?: boolean // options.length > 15 时可开启内置搜索（时区、RigMapping 骨骼）
    className?: string
    size?: 'sm' | 'md'
  })
  ```
- **交互与完整键盘隔离契约**：
  1. 触发器为 `<button type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}>`，永不渲染原生 `<select>`；
  2. 弹层通过 `createPortal` 挂载至 `document.querySelector('.cc-workspace') ?? document.body`（保证继承 v6 CSS 变量），使用 `position: fixed; z-index: 110`，打开时按触发器 `getBoundingClientRect()` 与视口边界计算上翻/下展与左右防溢出，最大高度 `min(280px, availableSpace)` 内部滚动；
  3. 监听 `window` 捕获阶段 `pointerdown` 点击外部立即关闭（同 `ContextMenu.tsx`），不误触发下方视口或面板交互；同时监听窗口 `resize` / 父容器 `scroll`（排除自身列表滚动）自动关闭或重定位防悬浮错位；
  4. **展开期间完整键盘所有权（杜绝 `Delete`/`G`/`⌘Z` 误伤场景）**：
     - 弹层打开时将焦点移入弹层（`searchable` 模式聚焦内置搜索 `<input>`，非搜索模式聚焦 `role="listbox"` 容器 `tabIndex={-1}` 并维护 `aria-activedescendant`），并递增模块级活跃计数 `hasOpenDarkroomSelect()`；
     - 弹层容器 `onKeyDown` 处理 `ArrowDown` / `ArrowUp` / `Home` / `End` / `Enter` / `Space`（非输入态）/ `Escape` / `Tab` 与可选首字母定位，且对**所有其他按键**（包括 `Delete`、`Backspace`、`G`、`R`、`S`、`X`、`I`、`⌘Z`、`⇧⌘Z`）一律调用 `e.stopPropagation()`（非搜索态同时 `e.preventDefault()`，搜索框内仅阻断冒泡以保留搜索文本编辑），防止任何按键经 React Portal 树冒泡至 `SceneEditor.onKeyDown` 或父级弹窗；
     - `SceneEditor.onKeyDown` 入口同步增加 `if (hasOpenDarkroomSelect()) return` 双重防线；
     - 选中选项或按 `Escape` 关闭后，活跃计数归零、焦点回到触发 `<button>`，此后 `G`/`R`/`S`/`⌘Z` 等编辑器快捷键立即恢复生效（`typing()` 对 `<button>` 为 `false`）。

### 3. `NumberField` 升级水平拖拽微调（本地预览 + 松手单次提交 + 取消复原）

- 保留 `Properties.tsx` 中 `NumberField` 键盘输入的全部既有语义（300ms 防抖、仅 `dirty.current` 才提交、组件卸载自动冲刷待提交文本、`Esc` 复原、`Enter` 失焦提交并回流焦点至编辑器根节点）；
- 新增水平拖拽微调（`scrub` 默认开启，`disabled` 时关闭），**彻底杜绝慢拖因前一条命令进入 `sent` 状态而拆成多步撤销**：
  - **开始手势**：在外框（非文本编辑态）按下鼠标左键记录 `startX` 与 `startValue`；移动超过 `3px` 进入拖拽态（`setPointerCapture`、`ew-resize` 光标）；
  - **手势期间仅本地预览，绝不调用 `onCommit`**：每 `4px` 增量步进 `step`（按住 `Shift` 为 `0.1×` 精细步进），钳位 `[min, max]` 后仅更新本地显示文本（并可选通知 `onPreview?.(next)` 作纯内存视觉预览），**期间提交命令数为 0**；
  - **松手单次提交**：`pointerup` 时退出拖拽态、清空 `onPreview?.(null)`，仅当最终值 `!== startValue` 时调用 **`onCommit(finalValue)` 恰好一次**，确保无论拖动持续多久（即使慢拖数秒），队列只入队 1 条命令、`UndoStack` 只记 1 步、一次 `⌘Z` 精确回到 `startValue`；
  - **手势取消复原**：拖拽中按下 `Escape`、点击鼠标右键（`button === 2`）或触发 `pointercancel` 时，立即中止拖拽、清空 `onPreview?.(null)`、将显示值恢复为 `startValue`，调用 `onCommit` **0 次**；
  - **轻点键入**：按下到松手位移 `<= 3px` 时聚焦内部 `<input>` 并全选文本；CSS 隐藏浏览器原生 spin-button；支持可选 `axis?: 'x' | 'y' | 'z'` 着色角标与 `unit` 后缀。

### 4. 字段级关键帧菱形（`components/KeyDiamond.tsx`）、全通道 `KeyContext` 与大纲关键帧状态推导

- 统一 `FieldKeys` 契约扩展为：
  ```ts
  export type FieldKeys = {
    state: (path: string) => KeyState | undefined
    toggle: (path: string) => void
    menu: (path: string, x: number, y: number) => void
  }
  ```
- **左键点击 `KeyDiamond`**：
  - 当前状态为 `'key'`（本帧已有直接关键帧）→ 调用 `deleteKeysAt(sc, [targetID], frame, [path])` 删除本帧关键帧（沿用子项 1 自由删帧，不再被 P8 阻拦）；
  - 当前状态为 `undefined` / `'animated'` / `'changed'` → 调用 `insertKeysOn([targetID], [path])`（分镜帧自动走子项 1 `isolateShotKeys` 保护其他分镜，非分镜帧自由单帧落键）；
- **右键点击字段或 `KeyDiamond`**：打开统一 key `ContextMenu`（`插入关键帧 (I)`、`删除本帧关键帧 (Alt+I)` [仅当本帧有直接关键帧可用]、`清除动画` [仅当该通道存在可用]）；修正旧版仅查 `byID.get(p.id)?.animation` 的局限，支持 `p.id === SCENE_TARGET` 查询 `stored.animation?.[p.path]`！
- `SceneEditor.tsx` 分别为 `Properties` / `ObjectDataPanel`（`active.id`）和 `RenderPanel` / `EnvironmentPanel`（`SCENE_TARGET`）提供 `FieldKeys` 上下文，覆盖全部对象级与场景级可动画通道。
- **大纲关键帧标记的数据来源（避免被求值剥离 `animation`）**：
  - 由于 `evaluateAt` 遵循父契约剥离 `objects[].animation`，`<Outliner>` 不能从 `shown.objects` 读关键帧；
  - 在 `timeline/keys.ts` 新增纯函数 `objectKeyStatusAt(stored: Scene, frame: number, unkeyed?: PathValues): ReadonlyMap<string, KeyState>`，由 `SceneEditor.tsx` 基于 **`stored`（即 `u.preview?.scene ?? s.view?.scene`，历史预览自动读取对应历史快照）** 与 `u.frame`（非预览态叠加 `u.unkeyed`）派生并作为独立 prop `keyStatus` 传入 `<Outliner>`：
    - 物件任意通道存在未打帧改动（非预览态）→ `'changed'`；
    - 否则物件任意通道在 `frame` 有直接关键帧 → `'key'`（实心金菱形）；
    - 否则物件任意通道在其它帧有关键帧（当前为中间插值帧）→ `'animated'`（低饱和空心/淡色标记，与直接关键帧清晰区分）；
    - 无动画通道则无标记。

### 5. 宽幅资产浏览器、`Shift+F1` 往返与关叠加层仍可见的零遮挡 3D 虚影拖拽

- `dragImage.ts` 在浏览器环境预创建并缓存 1×1 透明 PNG `Image`（同步就绪，兼容 Chrome/Safari/Firefox 首次拖拽）；
- `AssetPanel.tsx` 的 `card`（我的模型/材质）、`builtinModelCard`（内置素体）、`builtinCard`（内置贴图材质）三处 `onDragStart` 统一调用 `e.dataTransfer.setDragImage(blankDragImage(), 0, 0)`，屏蔽浏览器整张卡片拖影；
- **拖放临时虚影独立于常驻叠加层（`Viewport.tsx:339`）**：将 `<GhostModel>` 拖放预览（`drag && dragAt`）与正在落位的模型生成预览（`props.ghost`）移出 `showOverlays &&` 门控，使常驻网格/辅助线开关 `showOverlays` 仅控制常驻叠加层；摄影师关闭构图叠加层后拖入资产，依然能清楚看见光标下的 3D 半透明虚影与精确吸附落点；
- **`Shift+F1` 搜索框内直接往返（`AssetPanel.tsx`、`SceneEditor.tsx`）**：在 `AssetPanel` 搜索 `<input>` 的 `onKeyDown` 中显式捕获 `Shift+F1`（`e.code === 'F1' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing`），阻止默认行为并调用 `onToggleAssets?.()` 切回 `timeline` 且由 `SceneEditor` 调用 `root.current?.focus({ preventScroll: true })` 恢复编辑器焦点；无需先点视口即可连按两次 `Shift+F1` 完成展开→收起往返；
- 底部工作区切换到 `assets` 后将 `assetsSeen` 置 `true`，之后切回 `timeline` 或 `poses` 或折叠底部栏时仅以 `hidden` 隐藏，**组件持续保持挂载**，筛选词、分组/标签、滚动位置与多选框选状态 100% 不丢失。

### 6. 输出页签与导出弹窗共用可导出分镜口径（`panels/OutputPanel.tsx`、`ExportDialog.tsx`）

- 在 `ExportDialog.tsx` 中导出共享纯函数 `exportableTargetIDs(shots, cameras)` 与 `intersectExportSelection(selected, shots, cameras)`，两处共用同一判定口径：
  - 当场景存在分镜（`shots.length > 0`）时，仅 **`s.bound === true`（绑定了场景中现存摄像机）** 的分镜属于可勾选/可导出目标；无分镜时全部摄像机可选；
- `OutputPanel` 展示：输出分辨率（1K/2K/4K/8K + 长边像素 + 8K 实时 GI 提示）、透明背景开关与棋盘格说明、以及当前场景的分镜列表（无分镜时展示摄像机列表）：
  - 已绑定有效摄像机的分镜行支持勾选/取消勾选、点击跳转该分镜视角与帧号、行内 `DarkroomSelect` 换绑摄像机；
  - 未绑定摄像机（或所绑摄像机刚被删除）的分镜行复选框为禁用未勾选态（提示「先绑定摄像机」），同时**保留行内 `DarkroomSelect` 换绑入口**，绑上后立即可勾；
  - `OutputPanel` 每次渲染将勾选集与 `exportableTargetIDs` 取实时交集作为有效选中集：若勾选后摄影师或助手删除了对应摄像机，按钮上的镜数即时缩减，有效选中数为 `0` 时主导出按钮自动禁用；
  - 主操作按钮随有效勾选集动态显示明确文案（如仅勾第 2 镜显示「导出「镜头 2」…」，多选显示「导出已选 N 个分镜…」，全选显示「导出全部 N 个分镜…」），点击打开 `ExportDialog` 并传入 `initialSelectedIDs`，`ExportDialog` 初始化时同样与最新 `exportableTargetIDs` 取交集，确保按钮镜数与实际导出镜数严格一致；从顶栏点「导出分镜」时 `initialSelectedIDs` 为 `undefined`，保持原有全选默认。

### 7. 姿态架预留契约（`panels/PoseShelfSlot.tsx`）

- 底部工作区第 3 页签挂载 `<PoseShelfSlot>`，导出清晰的类型契约供 `scene-pose-system` 子项 5（`scene-pose-library`）直接替换实现：
  ```ts
  export type PoseShelfSlotProps = {
    objects: readonly SceneObject[]
    selection: Selection
    models: Readonly<Record<string, SceneModel>>
    readOnly: boolean
    /** 子项 5 接入：显性指定目标物件（拖拽命中或目标选框确认）后套用姿态 */
    onSelectObject?: (objectID: string) => void
  }
  ```
- 当前呈现简洁暗房占位视图，列出当前场景中已识别的带骨骼角色数（可直接点击选中进入姿态模式），并明确说明即将接入的显性目标套用方式（拖拽到具体物件校验骨骼兼容性 / 带搜索目标物件选框），杜绝无目标静默套用。

## 局部设计与偏差

- **全视口 `.cc-scene-editor` 替代 `.cc-maximized-document` 的 `64px` 留白**：
  - 理由：按实测算术，若保留 `left: 64px`（旧画布工具条留白），在 `1200px` 展开右侧 `368px` 助手后编辑器仅剩 `768px`，扣除 `36px` T-Panel 与 `256px` 左栏后视口仅 `476px`，无法达到 Epic AC-3 规定的 `≥ 520px` 视口下限；且打开 3D 编辑器时画布顶栏与画布工具条均不可用。将 `.cc-scene-editor` 设为 `inset: 0; border-radius: 0; z-index: 32` 并将 `sceneHost.state.holding` 与 `AgentPanel` 开关桥接到编辑器顶栏后，`1200px` 视口达 `540px`、`1280px` 达 `620px`、`1440px` 达 `696px`、`1024px` 达 `664px`，且所有画布弹窗（`z-index: 60–100+`）与 `.cc-agent-panel`（`z-index: 40`）层级关系完全正确。
- **`N` 键暂维持切换左侧栏**：
  - 浮层 N-Panel 归属子项 4（`scene-mode-context-ux`），子项 2 保持 `keymap.ts` 中 `KeyN → toggle-sidebar`（切换左侧主控栏），不破坏既有按键习惯与单测。
- **主机 `AgentPanel` 受控开关与临时让位驻留兼容**：
  - `AgentPanel` 仅新增可选 `open?: boolean`、`onOpenChange?: (open: boolean) => void`、`parked?: boolean` 与运行态同步回调；仅当 `parked === true` 时保持 `AgentConversation` 挂载并以 `hidden` 视觉隐藏，所有既有非受控调用方（含 `agent-scene-mention.e2e.mjs`、`creative-agent.e2e.mjs` 的收起再打开重放测试）零改动且行为 100% 不变。

## 接口与数据契约

- 共享后端接口、OpenAPI 与数据库存储契约：**不变**（`delivers: []`）。
- 本机持久化兼容：
  - `creative-scene-view:<account>:<docID>`（`viewState.ts`）：新增可选 `bottomOpen?: boolean` 与 `bottomTab?: BottomTab`，旧 JSON 缺省解析为 `bottomOpen: true, bottomTab: sidebarTab === 'assets' ? 'assets' : 'timeline'`，确保平滑升级与既有旧版本视图解析测试全绿；
  - `creative-scene-layout:v1`（`layout.ts`）：独立存储本机面板拖拽尺寸（`leftWidth`、`outlinerRatio`、`bottomHeight`），损坏或缺失时自动回落默认尺寸。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/src/creative-scene/layout.ts` | 新增 | 纯函数三档响应式布局求解器 `resolveWorkspaceLayout` 与 `localStorage` 尺寸读写 |
| `frontend/src/creative-scene/components/DarkroomSelect.tsx` | 新增 | 统一暗房自定义下拉组件（Portal 至 `.cc-workspace`、键盘导航、搜索、外部关闭、零泄漏） |
| `frontend/src/creative-scene/components/KeyDiamond.tsx` | 新增 | Blender 风格 `14×14` 内联关键帧菱形按钮与右键触发器 |
| `frontend/src/creative-scene/components/AccordionSection.tsx` | 新增 | 暗房折叠分组卡片（支持非默认修改琥珀指示点） |
| `frontend/src/creative-scene/components/SplitHandle.tsx` | 新增 | 竖直/水平拖拽分割线原语（PointerCapture + 键盘微调支持） |
| `frontend/src/creative-scene/components/OverflowMenu.tsx` | 新增 | 中窄屏工具栏溢出菜单浮层 |
| `frontend/src/creative-scene/components/dragImage.ts` | 新增 | 缓存 1×1 透明图工具，消除 HTML5 拖拽整卡遮挡 |
| `frontend/src/creative-scene/panels/OutputPanel.tsx` | 新增 | 竖排属性页签 2「输出与导出」（分辨率、透明背景、分镜单/多镜勾选与换绑相机、直达 `ExportDialog`） |
| `frontend/src/creative-scene/panels/PoseShelfSlot.tsx` | 新增 | 底部工作区「姿态架」预留页签与子项 5 挂载接口契约 |
| `frontend/src/creative-scene/state/sceneStore.ts` | 修改 | 扩展 `PropertiesTab` 7 页签、`BottomTab`、`bottomOpen`、`tabAfterSelection`、对象页签可用性判定 |
| `frontend/src/creative-scene/viewState.ts` | 修改 | 向下兼容扩展 `bottomOpen`/`bottomTab` 与旧 `sidebarTab: 'assets'` 迁移 |
| `frontend/src/creative-scene/timeline/keys.ts` | 修改 | 统一 `keyTabScope`（`output -> 'none'`）、`resolveKeyTargets`、`resolveDeleteKeyTargets` 与 `objectKeyStatusAt`（从存储/预览快照推导大纲关键帧状态） |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 装配全幅外壳（顶栏/视口 Header/T-Panel/左栏大纲+7 页签属性/底部工作区/互斥临时抽屉/状态栏）、接入布局求解器（含 `lastOpened` 与助手 `parked` 回调）、`hostHolding` 透传、大纲 `keyStatus` 派生、统一 `I`/`Alt+I`/滑条作用域与 `hasOpenDarkroomSelect()` 快捷键防护、全通道 `FieldKeys` 与 `KeyDiamond`、导出预选分镜 |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | 将活跃资产拖放 `<GhostModel>` 与生成落位虚影独立于常驻 `showOverlays` 开关，关闭叠加层时拖放仍有精确落点预览 |
| `frontend/src/creative-scene/scene.css` | 修改 | 全面升级画布 v6 暗房工作区样式（零毛玻璃、无原生 select 残留、分割线、竖排 36px 图标轨、折叠分组、底部工作区、齐边让位与溢出收敛） |
| `frontend/src/creative-scene/panels/Outliner.tsx` | 修改 | 增加大纲搜索框（保留祖先路径、清空恢复原选区）、快捷添加、双击就地重命名、行右键菜单、基于 `keyStatus` prop 渲染直接关键帧/插值/未打帧标记与暗房行样式（保留三区拖放/显隐/锁定/高亮） |
| `frontend/src/creative-scene/panels/Properties.tsx` | 修改 | 拆分物件通用属性与 `CameraFields` 供「物件属性」「物件数据」复用；升级 `NumberField` 支持水平拖拽微调（手势期本地预览、松手单次提交、`Esc`/右键取消复原，并保留键盘防丢值/卸载冲刷）；扩展 `FieldKeys`（`toggle`）与 `KeyDiamond`；替换全部 7 处原生 `<select>` 为 `DarkroomSelect` |
| `frontend/src/creative-scene/panels/RenderPanel.tsx` | 修改 | 专注「渲染设置」页签（移除输出分辨率/透明背景至 `OutputPanel`），渲染器换 `DarkroomSelect`、曝光接入 `KeyDiamond` |
| `frontend/src/creative-scene/panels/EnvironmentPanel.tsx` | 修改 | 天空类型换 `DarkroomSelect`，8 条 `environment.*` 通道接入 `KeyDiamond` 与右键菜单 |
| `frontend/src/creative-scene/panels/PhysicalSkyFields.tsx` | 修改 | 时区（可搜索）与大气预设换 `DarkroomSelect`，`sun_elevation_deg`/`sun_azimuth_deg`/`local_time` 接入 `KeyDiamond`，完整保留城市搜索与天文历法 |
| `frontend/src/creative-scene/panels/LightFields.tsx` | 修改 | 灯光类型与面光源形状换 `DarkroomSelect`，5 条 `light.*` 通道接入 `KeyDiamond`，保留等效 `cd` 与 8 阴影上限提示 |
| `frontend/src/creative-scene/panels/VolumeFields.tsx` | 修改 | 体积形状换 `DarkroomSelect`，保留对数密度滑条与提示 |
| `frontend/src/creative-scene/panels/MaterialSlots.tsx` | 修改 | 升级为独立材质面板，21 项 Principled BSDF 按 7 个 `AccordionSection` 分组（带非默认修改指示点），材质下拉换 `DarkroomSelect`，保留全部多选/复制粘贴/贴图/入库/面编辑交互 |
| `frontend/src/creative-scene/panels/TextureFields.tsx` | 修改 | 通道/映射/透明方式 3 处下拉换 `DarkroomSelect`，保留三源 `ImagePicker` 与无 UV/不可用提示 |
| `frontend/src/creative-scene/panels/ModelParams.tsx` | 修改 | 枚举参数换 `DarkroomSelect`，保留 300ms 防抖与「应用到全部」 |
| `frontend/src/creative-scene/panels/AssetPanel.tsx` | 修改 | 适配底部宽幅布局、分组/标签换 `DarkroomSelect`、搜索框显式处理 `Shift+F1` 往返切回时间线并恢复焦点、三处 `onDragStart` 注入 1×1 透明图 `setDragImage`、保留全部框选/多选/双击/右键/内置与我的来源交互 |
| `frontend/src/creative-scene/panels/StatusBar.tsx` | 修改 | 右侧导航设备升级为可点击 `DarkroomSelect`/弹出三档切换器，新增模式徽章与后端指示 |
| `frontend/src/creative-scene/panels/ExportDialog.tsx` | 修改 | 导出共享 `exportableTargetIDs`/`intersectExportSelection` 口径，新增可选 `initialSelectedIDs?: readonly string[]` 与最新有效目标取交集预选 |
| `frontend/src/creative-scene/panels/MenuBar.tsx` | 修改 | 适配视口 Header 紧凑暗房样式与窄屏收纳支持 |
| `frontend/src/creative-scene/panels/Toolbar.tsx` | 修改 | 适配 v6 暗房 T-Panel 40px/36px 样式 |
| `frontend/src/creative-scene/panels/CodePanel.tsx` | 修改 | 适配编辑器内互斥临时抽屉暗房样式，支持 `hidden` 临时隐藏保留未提交代码 |
| `frontend/src/creative-scene/panels/HistoryPanel.tsx` | 修改 | 适配编辑器内互斥临时抽屉暗房样式 |
| `frontend/src/creative-scene/timeline/TimelinePanel.tsx` | 修改 | 适配底部工作区暗房容器与分镜绑定相机 `DarkroomSelect` |
| `frontend/src/creative-scene/pose/PosePanel.tsx` | 修改 | 适配「骨骼姿态」页签，补充姿态模式入口提示与关键帧菱形展示 |
| `frontend/src/creative-scene/import/ImportModelDialog.tsx` | 修改 | 贴附方式 `<select>` 换 `DarkroomSelect` |
| `frontend/src/creative-scene/import/RigMapping.tsx` | 修改 | 人形骨骼映射 `<select>` 换可搜索 `DarkroomSelect` |
| `frontend/src/creative-canvas/editor/AgentPanel.tsx` | 修改 | 新增可选受控 `open`/`onOpenChange`/`parked` 与运行态回调（`parked` 保持 `AgentConversation` 挂载并视觉隐藏；非受控与普通画布关闭 100% 兼容） |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx` | 修改 | 管理 `agentOpen` 与 3D 编辑器 `agentParked` 状态并透传 `agentOpen`/`onToggleAgent`/`onAgentParkedChange`/`agentState`/`hostHolding` 给 `SceneEditor` |
| `frontend/src/creative-canvas/editor/CanvasView.tsx` | 修改 | `coveredInsets` 增加 `!agent.hidden` 判断，避免临时隐藏的助手影响画布边距计算 |
| `frontend/src/creative-canvas/editor/agent.css` | 修改 | 仅在 `.cc-workspace:has(.cc-scene-editor)` 下让 `.cc-agent-panel` 齐边停靠右缘（`392/368/360px`），隐藏冗余 `.cc-agent-launch` 悬浮按钮，补齐 `.cc-agent-panel[hidden] { display: none !important; }` |
| `frontend/scripts/creative-scene-interaction.test.ts` | 修改 | 适配 7 页签 `tabAfterSelection` 与 `viewState` 向后兼容迁移断言 |
| `frontend/scripts/creative-scene-workspace-shell.test.ts` | 新增 | 覆盖布局求解器（`1440/1280/1200/1024` + 助手 + `CodePanel`/`HistoryPanel` + `lastOpened` 让位与恢复、同时断言视口宽与目标面板可见）、统一 7 页签插/删帧解析（`output` 零写入 + 姿态模式优先级）、大纲 `objectKeyStatusAt`（直接关键帧/中间插值帧/历史预览）、共享可导出分镜交集（含删摄像机收敛）、21 参数 BSDF 分组全覆盖、大纲搜索保祖先路径、源码零 `<select>` 守卫测试 |
| `frontend/scripts/creative-scene.e2e.mjs` | 修改 | 将受 7 页签与 `DarkroomSelect` 影响的 25 处 `selectOption`/页签选择器升级为「打开组合框 → 选择选项」与新页签名称，保留全部原有业务断言（撤销、跨标签同步、换绑、光照、材质等）并定向运行回归 |

## 验证与交付

按 `AGENTS.md`「验证范式」串行执行（纯前端改动不跑无关后端容器测试，合并前在主工作区跑 `make check-merge`）：
1. **静态零 `<select>` 与代码质量门禁**：
   - `rg -n "<select" frontend/src/creative-scene/` 必须返回 **0 命中**（同时在 `creative-scene-workspace-shell.test.ts` 中加入自动回归守卫）；
   - `cd frontend && npm run lint && npm run build`（`oxlint` 0 errors，`tsc -b && vite build` 零错误）；
2. **前端单测全量门禁**：
   - `node --test --experimental-transform-types "scripts/creative-scene*.test.ts"`（含新增 `creative-scene-workspace-shell.test.ts`、`creative-scene-interaction.test.ts`、`creative-scene-timeline*.test.ts`、`creative-scene.test.ts`、`creative-scene-agent.test.ts` 全部通过）；
3. **受影响既有 E2E 与真实浏览器多宽度/交互实测（`AGENTS.md`「测试不是唯一的验证手段」）**：
   - 串行运行 `creative-scene.e2e.mjs` 中受本次 7 页签与 `DarkroomSelect` 改造影响的既有浏览器回归（渲染器与输出分辨率/8K 提示/撤销、分镜换绑摄像机、灯光类型与面光源形状、物理天空/时区/曝光、材质与贴图预设），保留原有业务断言全部通过；
   - 运行 `agent-scene-mention.e2e.mjs` 与 `creative-agent.e2e.mjs` 确认 `AgentPanel` 受控/`parked`/非受控关闭与选区引用链路零退化；
   - 在 Chromium 实测 **`1440×900`、`1280×800`、`1200×800`、`1024×768`** 下默认组合（`1440px >= 688px`）与所有抽屉/助手组合（均 `>= 520px` 且最后打开面板可见、关闭自动恢复）、`document.querySelectorAll('.cc-scene-editor select').length === 0`、零重叠、无横向溢出；
   - 专项浏览器验证全部 P1/P2 行为：① `1024px` 窄屏与助手两次往返后校验实际发出正文、两组物件 ID 及顺序；② `NumberField` 慢拖（`> 600ms` 多步移动）松手仅发 1 命令且 1 次 `⌘Z` 精确回起点、`Esc`/右键取消发 0 命令；③ 选中物件打开非搜索 `DarkroomSelect` 按 `Delete`/`G`/`⌘Z` 零改动，关闭后恢复快捷键；④ `输出与导出` 页按 `I`/`Alt+I` 零通道改动、`世界环境`/`渲染设置`/4 对象页签及姿态模式骨骼优先级正确；⑤ 同一物件在直接关键帧、中间插值帧与历史预览快照下大纲标记正确；⑥ 关叠加层后拖入模型到方块顶面 `<GhostModel>` 可见且落点一致；⑦ 连按两次 `Shift+F1` 无额外点击完成资产栏往返与焦点恢复；⑧ `输出与导出` 勾选分镜后删除其摄像机即时收敛计数并拦截无效导出；
   - 由 Owner 在真实浏览器走查视觉质感、面板密度与 [旧版交互保留清单](../../discovery/legacy-interactions.md) 场景 1、2 前半、3 前半、4 并确认验收。

## 未决事项

| 问题 / 待验证假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|
| 7 个竖排属性图标在首次使用者视角下的辨识度（纯图标 + `title` 提示 vs 悬停气泡/短文案） | 子项 2 属性栏首用体验（Epic AC-8 首用任务） | 子项 2 `verify` 阶段由 Owner 在真实浏览器中直接走查 7 图标切页签体验，按反馈微调图标或提示文案 | 子项 2 `verify` 人工验收时 |
| `ScrubNumber` 拖拽手势在触控板轻点输入与横向拖拽之间的判定阈值（`3px`）手感 | 子项 2 属性数值输入流畅度 | 子项 2 浏览器实操验收时用鼠标与触控板各测试一次，必要时微调阈值或步进倍率 | 子项 2 `verify` 人工验收时 |
