# Epic 技术方案

## 设计上下文

- 依据文档：[proposal.md](proposal.md)、[discovery/brainstorm.md](discovery/brainstorm.md)、[discovery/legacy-interactions.md](discovery/legacy-interactions.md)（29 项旧版交互保留基线）、[discovery/research/ui-ux-design.md](discovery/research/ui-ux-design.md)、交互原型 [docs/prototypes/scene-editor-ux/v1/](../../../docs/prototypes/scene-editor-ux/v1/)。
- 复用既有全局架构（`.lti/contracts/architecture.md`「场景模块」）：不新增后端包，不改变 `creativeagent → creativescene → creativedocument` 依赖方向，不改动底层 WebGPU/WebGL2 渲染管线与蒙皮求解器。
- **采用方案 vs 允许调整的参考细节 vs 后续增强**：
  - **已采用的共享方案（本基线锁定的不变量与契约）**：自由关键帧模型（解除 P8）与「只改分镜 / 自由过渡」双作用域、5 档三次缓动插值与 `color` / `time_hhmm` 采样规则、`scene.animation` 与 `light.*` 通道白名单及单元归属、`set_environment`/`set_render` 同单元 `animation` patch、播放零丢稿草稿暂存规则、AI 改动分级定位与同机位对比/局部恢复闭环、AI-Native × Blender 空间骨架与三档桌面宽度自适应规则、旧版交互零退化基线、姿态架显性目标套用契约。
  - **允许子项开发期按需微调的参考细节（无需修订 Epic 基线）**：原型中的默认面板像素宽/高、局部控件排布与文案、材质分组默认展开项、Dope Sheet 关键帧字形/行高/缩略交互细节、快捷键速查布局等。
  - **后续增强（非本 Epic）**：手调贝塞尔句柄与 Graph Editor、视频编码导出、材质参数动画、任意着色器节点图编辑器（Shader Node Graph）、姿态资产持久化与跨角色套用（由 `scene-pose-system` 子项 5 承接）。

## 领域模型与业务规则

沿用 `data: 场景文档` 与 `data: 场景时间线` 的文档聚合、按单元乐观并发模型与 `schema_version = 1` 快照结构，本 Epic 确立以下共享不变量：

1. **U1 · 自由关键帧与双作用域不变量（取代原 P8）**：
   - **存储层自由（无 P8）**：通道存在当且仅当其 `keys` 包含 `1…1000` 个帧号严格递增（`0…100000`）且值合法的关键帧；服务端不再强制要求每个分镜帧都有直接关键帧。分镜标记纯粹是「命名帧采样点 + 绑定摄像机」，任意分镜画面、渲染指纹与导出均以 `EvaluateAt(scene, marker.frame)` 为准。
   - **编辑/助手层双作用域（消除「改一镜波及全片」陷阱）**：因求值器遵循「首前取首、尾后取尾、中间插值」，明确区分两种意图：
     - **「只改当前分镜」作用域（Shot Isolation Invariant）**：用于助手 `edit_scene(shot=S)`，以及编辑器在命中分镜帧首次为无通道属性打帧（或显式勾选「保护其他分镜」）时。规则：**写入目标分镜帧 $f_S$ 后，对所有其他已命名分镜 $m \ne S$ 检查 $\text{EvaluateAt}(s_{\text{after}}, m.\text{frame})$；凡会相对写入前改变者，同批在其帧号 $m.\text{frame}$ 锚定写入前的求值结果（基础值保留写入前状态）**，严格保证其他所有已命名分镜的求值结果与渲染指纹 100% 不变。同时：① 分镜隔离写入携带 `animation.marker_id` 并在 `expected` 声明 `timeline` 只读依赖，服务端在行锁内校验 `timeline` 未被并发修改（但不推进 `timeline` 修订号、不进入 `changed_units`/`RunChanges`），过期返回 409 后由客户端重读按新分镜位置重算；② 助手带 `shot` 提交时不得修改任何不可动画的全局字段（如 `light.cast_shadow`、`sky.kind`、`render.engine`），整块输入里原样回传的字段忽略，真正改变全局字段时整批拒绝。
     - **「自由关键帧 / 修改过渡」作用域**：用于 Dope Sheet 自由插/删/挪/复制关键帧、非分镜帧打帧、以及助手按自由 `frame` 写过渡动画。规则：不自动补锚点、不携带 `marker_id`、仅校验被写属性自身单元，直接按请求落帧，并在时间线上对落入插值区间的分镜展示温和的插值提示标记。
2. **U2 · 通道单元归属不变量（零新增并发单元）**：
   - 物件通道仍归属其基础属性所在单元：`transform.*`、`visible` → `object:<id>`；`camera.*`、`pose.*`、新增 `light.*` → `object:<id>:content`。
   - 新增场景级通道 `scene.animation` 按路径前缀归属现有顶层单元：`environment.*` → `environment`；`render.*` → `render`。
   - 同一批命令里每个单元最多出现一次的底座规则不变；因此「修改基础值 + 修改/清除同单元通道」必须在同一个操作（`update_objects` 同一项、`set_environment`、`set_render`）内原子表达。
   - 按单元恢复（`restore_units`）恢复 `environment` / `render` 单元时，仅恢复该单元对应的 `scene.animation` 子集，保留另一个场景单元的通道不动（与物件 `restoreChannels` 对称）。
3. **U3 · 模式与类型兼容不变量（无僵尸通道）**：
   - 通道路径必须与当前物件 `kind` / `light.type` 以及当前 `environment.sky.kind` / `environment.fog != null` 兼容，且每个关键帧的值必须满足当前类型的取值范围（如 `light.intensity` 在 `area` 下为 `0…100000`，其余灯光为 `0…1000`）。
   - 切换 `light.type`、`sky.kind` 或将 `environment.fog` 设为 `null` 时，若旧快照中存在新状态不再支持的通道，服务端在 `Validate` 拒绝并返回 400；调用方在同一条 `update_objects` / `set_environment` 中通过 `animation.clear` 同批清除（单次原子修订，可一键撤销）。
   - 例外：在结构体中始终存在的字段（如 `environment.ambient.*`、`render.exposure_ev`、`render.exposure_ev100`、`render.exposure_compensation`、`camera.iso`）在全部天空类型下均允许保存通道，是否生效与计入指纹沿用 `data: 物理天空` 与 `data: 摄像机曝光` 的既有规则。
4. **U4 · 物理天空时刻与颜色零别名不变量**：
   - 沿用 `data: 场景文档`「命名原则」：不另造 `time_of_day` 等别名字段，物理天空时刻通道路径直接使用真实字段名 `environment.sky.local_time`，关键帧值沿用 `"HH:MM"`（`00:00`…`23:59`）；颜色通道沿用既有 `^#[0-9a-fA-F]{6}$` 原样存储（与基础颜色字段一致，避免隔离锚定改写既有大写十六进制场景的渲染指纹），仅在两键之间插值求值时输出小写 `#rrggbb`。
5. **U5 · 求值结果合法性不变量**：
   - Go `EvaluateAt(scene, frame)` 与 TS `evaluateAt(scene, frame)` 均不改写输入快照，统一产出去掉 `timeline`、`scene.animation` 和 `objects[].animation` 的纯静态求值快照，供渲染器、导出、渲染指纹与助手读取统一消费（编辑器面板从存储快照读取时间线元数据）。
   - 若 `environment.fog` 非空且 `environment.fog.near` 与 `environment.fog.far` 两条独立通道在某帧插值后出现 `far <= near`，求值器确定性钳位 `far = near + 0.001`（Go/TS 双端一致），确保下游渲染器与指纹输入始终合法。
6. **U6 · 播放与跨帧零丢稿不变量**：
   - 任何播放操作（按 `Space` 或点播放按钮）或切帧操作**不得静默丢弃**编辑器中的「已改未记录（`unkeyed`）」手工草稿。启动播放或离开当前帧时，将当前帧草稿按帧号存入**按帧索引的多帧草稿池 `stashedUnkeyed[frame]`**（不同帧、不同属性的草稿彼此独立，**绝不互相覆盖**）。
   - 停止播放或切回任意含暂存草稿的帧（或点击状态栏对应帧的还原按钮）时无损还原该帧草稿；状态栏始终清晰列出全部待处理暂存帧，支持逐帧回到原帧还原、直接记录到各自源帧、或显式放弃。仅在用户显式记录关键帧、显式放弃、或于同一帧覆写同一通道时更新/清除。
7. **U7 · 旧版交互零退化与 AI 专道不变量（优化继承，非推翻重写）**：
   - **单一助手通道与选区引用链**：编辑器始终作为画布覆盖层 `.cc-scene-editor` 运行，复用画布最右侧既有 AI 助手停靠栏 `.cc-agent-panel`（通过现有 `.cc-workspace:has(.cc-agent-panel)` 自动让位机制），不另造第二套助手对话系统；完整保留 `setSceneContext` / `clearSceneContext` 选区待选引用与按语序分批引用链（且 `viewState.ts` 恢复出的历史选区绝不自动注入新对话待选引用）。
   - **29 项旧版交互零退化基线**：[discovery/legacy-interactions.md](discovery/legacy-interactions.md) 全部 **29 项**（及 [discovery/research/ui-ux-design.md](discovery/research/ui-ux-design.md) §5.5）为硬性零退化底线（唯一有意取消并由 U1 替代的旧规则为 P8「分镜帧必有关键帧」）。特别约束以下高危回归点：
     - **个人撤销作者归属（不效仿静态原型简化）**：顶栏 `⌘Z` / `⇧⌘Z` 严格沿用 `UndoStack` 只撤销本次打开期间摄影师自己的操作（被助手或他人覆盖的单元跳过并提示），保留字段 `merge` 键折叠连续输入/拖动为单步撤销；
     - **临时抽屉与右侧助手共存**：旧版 `CodePanel`（代码模型编辑器）与 `HistoryPanel`（分组历史版本）在 `.cc-scene-editor` 内部视口右侧共享一个**互斥临时抽屉位**（开其一自动关另一），宽屏位于视口与画布 `.cc-agent-panel` 之间；中窄屏（`< 1400px`）展开时与左栏/助手协同让位，保障视口宽 `≥ 520px` 且绝不被 `.cc-agent-panel` 遮挡；
     - **快捷键上下文优先级与焦点回流**：`keymap.ts` 的 `contextOf` 优先级栈不变——**`modal` 模态变换中 `Space` 确认变换必须优先于子项 3 新增的 `Space` 实时播放**；`Esc` 按既有分层退栈（拾取对焦→导出框→播放停帧→模态变换→菜单/速查→历史预览→清面/骨选区→清物件选区）且永不关闭编辑器；弹窗关闭、资产放入、字段回车失焦后自动将焦点回流编辑器根节点；新暗房数值控件完整继承 `NumberField` 的 300ms 防抖、仅改过才提交、组件卸载自动冲刷未提交值与 `Esc` 复原；保留 `LeaveGuard` 单标签页任务关闭守卫；
     - **姿态架显性目标套用**：姿态架（子项 5 接入点）强制采用显性目标指定（拖拽至具体物件校验骨骼兼容性 / 带搜索目标选框），禁止无目标静默套用。

## 架构设计

沿用项目全局架构（`.lti/contracts/architecture.md`「场景模块」），本 Epic 仅在 `backend/internal/creativescene`、`backend/internal/creativeagent`、`backend/internal/platform/httpapi`、`frontend/src/creative-scene` 以及画布既有助手卡片桥接处（`frontend/src/creative-canvas/editor/AgentScene.tsx`、`WorkspacePage.tsx`）演进：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Creative Canvas Host (WorkspacePage.tsx)                                   │
│  ┌──────────────────────────────────────────────────────┐ ┌──────────────┐ │
│  │ SceneEditor (.cc-scene-editor, 自动随右侧助手让位)     │ │ 既有画布     │ │
│  │  · Topbar (文档级: 标题/保存/撤销重做/历史/截图/导出/助手)│ │ AI 助手面板  │ │
│  │  · T-Panel (40px, 随 Object/Face/Pose 切换)           │ │ (.cc-agent-  │ │
│  │  · Left Dock (可调宽/折叠: Outliner + 7页签竖排属性)   │ │  panel)      │ │
│  │  · Center Stage (36px VP Header + R3F Viewport + N)  │ │   ↕          │ │
│  │    + 编辑器内互斥临时抽屉 (CodePanel / HistoryPanel)  │ │ SceneRunChgs │ │
│  │  · Bottom Dock (可调高/折叠: DopeSheet/资产/姿态架槽位) │ │ + 对比/定位  │ │
│  │  · StatusBar (模式徽章/草稿保护条/可点击三档导航切换)   │ │ + 选区引用   │ │
│  └──────────────────────────┬───────────────────────────┘ └──────┬───────┘ │
└─────────────────────────────┼────────────────────────────────────┼─────────┘
                              │ Scene Commands (outbox / unit rev) │ Domain Entry
                              ▼                                    ▼
              backend/internal/creativescene (channels.json / evaluate.go / ops.go / agent_shots.go / run_changes.go)
                 └── 唯一真源: channels.json + testdata/keyframe_eval.json ──(make generate)──▶ frontend/src/creative-scene/timeline/*.gen.json
```

### 跨模块增量职责与边界

1. **后端 `backend/internal/creativescene`（子项 1）**：
   - `channels.json` + `channels.go`：扩展为同时声明 `scope: "object" | "scene"`、适用 `kind` / `light_types` / `sky_kinds` / `requires_fog` 及采样类型（`number` / `vector` / `quaternion` / `color` / `time_hhmm` / `discrete`）；移除 `checkShotKeys`（P8 硬校验）与 `ShotKeysError`。
   - `evaluate.go`：实现 5 档缓动、`color` / `time_hhmm` 采样、`scene.animation` 求值与 `fog` 交叉兜底；`EvaluateAt` 保持无 I/O 纯函数，供 `fingerprint.go`、`exports.go`、`agent.go` 直接消费。
   - `ops.go` & `restore.go`：扩展 `setTimelineOp`（`range`）、`setEnvironmentOp`（可选 `environment` + 可选 `animation`）、`setRenderOp`（可选 `render` + 可选 `animation`）；扩展 `restoreUnits` 同步恢复 `environment` / `render` 对应的 `scene.animation` 通道。
   - `agent.go` & `agent_shots.go` & `run_changes.go` & `creativeagent/scene_tools.go`：
     - `read_scene` 移除 `shot_key_gaps`、新增场景级 `animated_scene` 路径列表；
     - `edit_scene(shot=S)` 实现 **分镜隔离不变量（U1）**：写入目标分镜帧（含灯光与场景级环境/曝光通道）时自动检测并锚定会被波及的其他已命名分镜帧，保证其他分镜求值结果严格不变；同时支持按自由帧（`frame`）写入过渡关键帧；
     - `run_changes.go` 的 `unitLabels` 补齐 `unitTimeline: "时间线"`（修复当前时间线单元显示「未命名」的问题）。
   - `platform/httpapi/creative_documents.go` & `api/openapi.yaml`：移除 `ShotKeysError` 400 映射；更新 OpenAPI schema 并通过 `make generate` 同步 `api.gen.go`、`schema.d.ts`、`channels.gen.json`、`keyframe_eval.gen.json`。
2. **前端工作区外壳与状态层 `frontend/src/creative-scene/`（子项 2 / 3 / 4）**：
   - `state/sceneStore.ts` + `viewState.ts`：扩展 UI 状态（不进文档快照）管理面板宽度/高度/折叠态、7 页签 `PropertiesTab`（`render | output | environment | object | data | pose | material`）、底部工作区页签（`timeline | assets | pose_shelf`）、N-Panel 开关、播放状态（`playing`、`loop`、`followShotCamera`、`linkShotKeys`）、按帧索引的未记录草稿暂存池 `stashedUnkeyed: Record<number, { objects: PathValues; scene: Record<string, unknown> }>`、Dope Sheet 选区、AI 助手聚焦高亮目标与「改前对比」基线修订（复用既有 `preview` 机制）；`unkeyed` 与 `baseline`（含无通道首次编辑前原值基线）同步支持场景级路径。
   - `timeline/evaluate.ts` + `timeline/channels.ts` + `timeline/keys.ts`：与后端 100% 同步 5 档插值、灯光与场景级通道、自由关键帧编辑（解除 `deleteKeysAt` 在分镜帧返回 `null` 的限制）以及编辑器侧的「分镜帧首次打帧分镜隔离保护」。
   - `panels/` 新壳层与统一暗房基础控件：抽象轻量暗房基础控件（`DarkroomSelect` 替代全部原生 `<select>`、`ScrubNumber` 数值拖拽条、`KeyDiamond` 内联打帧菱形与右键菜单、`AccordionSection` 折叠分组、`OverflowMenu` 中窄屏工具收纳），并实现 `1440 / 1200–1439 / <1200` 三档响应式让位规则。
   - `AssetPanel` 与 `Viewport` 拖放桥接：在 `AssetPanel` 的 `onDragStart` 注入 1×1 透明图 `setDragImage` 隐藏浏览器默认卡片拖影，使既有 `Viewport.tsx` 中的 `<GhostModel>` 3D 半透明虚影无遮挡呈现；底部工作区为子项 5 暴露清晰的 `PoseShelfSlot` 挂载接口。
   - `AgentActivity` 与 `AgentScene.tsx` 联动增强（子项 4）：扩展 `AgentActivity` 解析 `environment` / `render` / `timeline` / `object:<id>` 单元用于大纲与 Dope Sheet 琥珀色高亮；在画布既有 `SceneRunChanges`（`AgentScene.tsx`）为每条改动接上**分级定位回调**（保留已有的「恢复这一处 / 撤销本轮 / 不可恢复原因」）并在卡片头部增加「切换对比改前」按钮（复用编辑器既有 `preview` 机制加载 `revisions[0] - 1` 的同机位同帧画面）。

## 技术选型

| 决策域 | 采用方案 | 备选与取舍理由 |
|---|---|---|
| 跨端求值一致性 | 沿用 Go + TS 双实现 + Python 生成 `keyframe_eval.json` 共享测试向量（`make generate-check` 防漂移） | 不引入服务端 JS 运行时；三次缓动、sRGB 颜色插值与分钟插值算法极简，双端测试向量锁定容差 `1e-9`（字符串逐字节相等）成本最低、确定性最高。 |
| 颜色关键帧插值空间 | sRGB 8-bit 逐通道插值 + `floor(x + 0.5)` 回小写 `#rrggbb` | 避免线性 RGB/OKLab `pow` 跨平台浮点尾数在 `.5` 临界翻 1 位导致渲染指纹不等；与 CSS/Blender UI 直观一致。 |
| 物理天空时间通道表示 | 沿用真实字段名 `environment.sky.local_time` 与 `"HH:MM"` 字符串存储，求值器新增 `time_hhmm` 按 `0…1439` 分钟插值 | 避免新增别名 `time_of_day` 造成双源冲突；零迁移、零渲染端侵入、助手语义直白。 |
| 场景级通道并发归属与命令 | 归入现有 `environment` / `render` 单元；扩展 `set_environment` 与 `set_render` 支持可选 `animation` patch | 避免独立 op 在「清通道并回写基础值」或「切换天空并清不兼容通道」时两次触及同单元被底座拒绝；与 `update_objects` 完全对称。 |
| AI 改前/改后同机位对比 | 复用编辑器既有历史修订预览通道（`preview: Preview` + `readRevision(docId, revisions[0] - 1)`），同帧同绑定机位切换 | 零新后端接口、零额外渲染管线，直接提供真实 3D 视口同机位对比（且与历史版本预览共用只读保护，不会误改文档）。 |
| AI 改动定位数据依据 | 组合既有 `GET /run-changes`（权威对象/单元与恢复载荷）+ 同轮已读 `finishedDetail(block)`（提取 `shot` / `frame` / 通道 / 骨骼提示），缺证据时按规则优雅降级 | 避免为定位硬改 `run-changes` 稳定契约；同时彻底杜绝无证据猜测跳帧或全局设置误改选区。 |
| 实时播放引擎与 GI 协同 | `requestAnimationFrame` 按 `timeline.fps` 驱动 `frame` 步进；播放态向渲染层传 `playing` 信号暂停耗时实时 GI 多帧累积，停帧后立即收敛；未记录草稿自动暂存 | 避免播放期 GI 累积卡顿跌帧，同时通过草稿暂存彻底杜绝按 `Space` 静默丢稿。 |
| 自定义暗房控件与布局 | `creative-scene/components/` 自建轻量暗房原语 + CSS Flex/Grid 拖拽分割线 + 本机 `localStorage` 尺寸记忆 | 零重型 UI 依赖，直接对齐画布 v6 Darkroom tokens、捕获阶段 `pointerdown` 浮层机制与 `keymap` 栈。 |

## 关键机制

### 1. 5 档插值与跨类型求值公式

两相邻关键帧 $a=(f_a, v_a, \text{interp}_a)$、$b=(f_b, v_b, \text{interp}_b)$ 之间任意帧 $f \in (f_a, f_b)$：

- 若 `sample == discrete` 或 `interp_a == "constant"`：直接返回 $v_a$。
- 否则算归一化进度 $t = \frac{f - f_a}{f_b - f_a} \in (0, 1)$，按 `interp_a` 映射缓动因子 $u$：
  - `linear`: $u = t$
  - `ease_in`: $u = t^3$
  - `ease_out`: $u = 1 - (1 - t)^3$
  - `ease_in_out`: $t < 0.5 \Rightarrow 4t^3$；$t \ge 0.5 \Rightarrow 1 - \frac{(-2t + 2)^3}{2}$
- 按 `sample` 使用 $u$ 采样：
  - `number` / `vector`：$v_a + (v_b - v_a) \cdot u$
  - `quaternion`：$\text{slerp}(v_a, v_b, u)$（最短弧，夹角 $< 10^{-6}$ rad 退化为归一化 lerp）
  - `color`：解析 `#rrggbb` 为 $R, G, B \in [0, 255]$，各通道 $c = \text{clamp}(\lfloor c_a + (c_b - c_a)\cdot u + 0.5 \rfloor, 0, 255)$，输出小写 `#rrggbb`
  - `time_hhmm`：解析 `"HH:MM"` 为分钟 $m = 60H + M \in [0, 1439]$，$m' = \text{clamp}(\lfloor m_a + (m_b - m_a)\cdot u + 0.5 \rfloor, 0, 1439)$，输出 `fmt("%02d:%02d", m'/60, m'%60)`
- 场景级后置兜底：全部 `scene.animation` 通道写回后，若 `environment.fog != null && fog.far <= fog.near`，置 `fog.far = fog.near + 0.001`。

### 2. 双作用域编辑与「只改当前分镜」分镜隔离算法

以单通道 `path` 在目标分镜 $S$（帧号 $f_S$）写入新值 $v_{\text{new}}$ 为例（记当前通道写入前为 $K_{\text{before}}$，无通道时为空；其他已命名分镜按帧升序为 $M_{\text{other}}$）：

```text
1. 对每个 m ∈ M_other，记录写入前该通道在该分镜帧的真实显示值：
     prev[m.frame] = (K_before 非空 ? sampleKeys(K_before, m.frame) : baseValue)
2. 构造候选关键帧序列 K_cand = setKey(K_before, {frame: f_S, value: v_new, interp})
3. 迭代检查每个 m ∈ M_other（按与 f_S 距离由近到远，最多两轮即收敛）：
     cur = sampleKeys(K_cand, m.frame)
     若 !equal(cur, prev[m.frame]):
       // 说明写入 f_S 因首尾外推或区间插值波及了分镜 m
       K_cand = setKey(K_cand, {frame: m.frame, value: prev[m.frame], interp: inheritInterp})
4. 最终把 K_cand 相对 K_before 的增量作为同一批 animation.set 提交（无通道首次打帧时基础值保留修改前状态）。
```

**性质保证与编辑器基准值（`baseline`）规则**：
- **无通道属性手工编辑前保留基准值（防止“先改了基础值再点菱形导致三镜同值”）**：
  - 编辑器开启 `autoKey` 且场景存在分镜时，在分镜帧修改无通道属性（如将聚光灯光锥角从 `42°` 改为 `60°`），**必须直接建通道并走分镜隔离**：保持基础值为修改前原值 `42°`（或该帧已录 `baseline`），自动锚定其余分镜为 `42°`，当前帧写入 `60°`，最终三镜求值严格为 `42° / 60° / 42°`。
  - 编辑器关闭 `autoKey` 且场景存在分镜时，修改无通道属性写基础值前，若当前帧尚无该路径 `baseline`，**必须先记录修改前原值 `baseline[path] = 42°`**；当摄影师在同一帧随后点菱形 / 按 `I` / 字段右键插帧（或开启 `autoKey` 再编辑）首次建通道时，以 `baseline[path]` 作为其余分镜锚定值并回写基础值，同样严格得到 `42° / 60° / 42°`，同时清空该 `baseline`（对象级沿用既有 `keys.ts` 的 `baseline` 机制，场景级通道对称扩展 `sceneBaseline`）。
- **已有通道且中段无帧（如原本仅有 `[0:300]`，镜头 2=30f 与镜头 3=60f 均无直接帧）时只改镜头 2（30f）**：0f 已有 300 不变，60f 会被外推成新值 → 仅自动补锚 60f=300，绝不写多余帧。
- **已有通道且其他分镜均有帧保护时**：检查全部 `equal`，零额外锚点。
- **与「自由过渡」作用域边界清晰**：

| 触发入口 | 采用作用域 | 是否自动锚定受波及分镜 | 视觉/提示反馈 |
|---|---|---|---|
| 助手 `edit_scene(shot=S)` | **只改当前分镜** | 是（严格隔离其他已命名分镜；拒绝真实改动全局字段/全局操作；校验 `timeline` 只读依赖） | 改动回执说明已保持其他分镜不变 |
| 编辑器在分镜帧首次为无通道属性打帧（自动关键帧 / 先改值保留 `baseline` 再点菱形或 `I`） | **只改当前分镜**（默认） | 是（以修改前原值 / `baseline` 锚定其他分镜，携带 `marker_id` 校验 `timeline` 只读依赖，绝不被新值覆盖） | 轻量提示「已为本分镜打帧，其余 N 个分镜保持原值」 |
| 编辑器在 Dope Sheet 增/删/挪/复制关键帧、在非分镜帧打帧、或助手按 `frame` 写过渡 | **自由过渡** | 否（完全自由，无 P8 阻拦，仅校验属性自身单元） | 时间线上对落入插值区间且无直接帧的分镜绘制淡色插值点提示 |
| 拖动分镜标记 / 助手 `update_shot` | 取决于「分镜联动关键帧」开关 | 开=仅搬移源分镜帧已有直接关键帧（覆盖目标帧该通道原有自由键），无直接帧的纯插值通道不补键、在新帧重新采样（保留目标帧自由键）；关=仅挪标记 | 工具栏开关态一目了然 |
| 切换灯光/天空类型或关雾 | 兼容清理 | 否（同批 `animation.clear` 不兼容通道） | 弹窗/提示并单修订原子提交，可 `⌘Z` 一键撤销 |

### 3. 实时播放与跨帧零丢稿状态机（多帧草稿池）与 GI 协同

```text
[编辑态 Editing @ frame f1] (unkeyed 非空，如 30f 轮廓灯 = 620 cd)
   │  按 Space / 点播放 / 切至另一帧 f2
   ▼
[暂存合并] stashedUnkeyed[f1] = merge(stashedUnkeyed[f1], unkeyed); unkeyed = {}
   │
   ├── 播放态 Playing：
   │     · 视口按已保存关键帧轨以 timeline.fps 实时求值播放（向渲染层发 playing=true 暂停 GI 多帧累积）
   │     · 状态栏橙色胶囊显示全部暂存帧：「预览中 · 暂存草稿 [30f·1项]」
   │
   ├── 暂停/切至 f2 ≠ f1 并在 f2 编辑另一属性（如 38f 曝光 = 0.5 EV）：
   │     · f2 的编辑进入当前帧 unkeyed，**绝不覆盖 stashedUnkeyed[f1]**
   │     · 状态栏同时提示 f1 暂存草稿可一键切回；再次离开 f2 时 stashedUnkeyed[f2] 独立入池
   │
   ├── 回到任意含暂存草稿的帧 f_k（或点状态栏 [f_k 还原]）：
   │     · 将 stashedUnkeyed[f_k] 取出无损还原为当前帧 unkeyed（30f 仍为 620 cd，38f 仍为 0.5 EV）
   │
   └── 用户点击 [记录该帧 / 全部记录] 或 [放弃]：
         · 仅对对应帧/全部暂存帧执行写关键帧或显式清理
```

- 播放循环基于 `performance.now()` 按 `timeline.fps` 推进帧号，允许跳渲染帧以维持真实节奏；开启「随分镜切相机」时跨分镜自动切绑定机位；按 `Escape` 或手动拖标尺自动暂停并按上述状态机保护全部未记录草稿。

### 4. AI 助手分级定位、同机位改前对比与局部恢复

不虚构后端未提供的帧级字段，定位行为严格分级：

| 改动证据层级 | 数据来源 | 点击改动条目的确定行为 |
|---|---|---|
| **L1 · 精确通道 + 唯一帧** | 同轮 `finishedDetail(block)` 解析出该条目仅改了唯一 `shot`/`frame` 及具体路径/骨骼 | 跳到该帧 +（若为物件）选中该物件与骨骼 + 切至对应属性页签 + 展开并滚动 Dope Sheet 到对应通道 |
| **L2 · 多帧或仅物件级证据** | 同一物件本轮改了多个帧，或仅拿到 `GET /run-changes` 的 `target.kind == "object"` | 选中该物件 + 大纲与 Dope Sheet 高亮/展开该物件分组 + 切对应主属性页签；**严格保留当前帧不盲猜跳帧**，在条目上列出涉及的帧号作为可选跳转目的地（若有） |
| **L3 · 全局设置单元** | `target.kind == "unit"`（`environment` / `render` / `timeline`） | **严格保留当前选中的物件不变**；属性栏切至世界环境 / 渲染设置或打开底部时间线，高亮/展开对应场景级通道；**仅当有唯一帧证据时才跳帧**，多帧修改（如 `0f` 与 `60f` 渐落太阳）同样保留当前帧并提供 `0f` / `60f` 可选跳转按钮 |

- **同机位改前/改后对比**：在既有 `SceneRunChanges` 头部提供「按住/切换对比改前」按钮——切到 `revisions[0] - 1` 的历史只读快照（复用 `SceneEditor` 现有 `preview` 机制，保持当前帧与当前绑定机位不变），再点即切回当前修订，让摄影师用眼睛直接判断“轮廓是否分离、前后景光比是否理想”。
- **局部恢复与后续修改冲突保护**：直接复用 `SceneRunChanges`（`backend/internal/creativescene/run_changes.go`）已交付的单元修订链判定与「恢复这一处」「撤销本轮」能力——**任何在该轮之后落在同一并发单元的写入（包括手工改值、增/删/移/复制关键帧、改插值、清除通道，以及后续另一轮 AI 助手的写入）**均会被判定为 `blocked`（`changed_by_others`，区分 `actor_kind: user | agent` / `restored_whole` / `hierarchy_not_restorable`），在旧卡片明确标示不可恢复原因且绝不覆盖后续工作；同轮中未发生冲突的其他条目仍可独立恢复。

### 5. 桌面宽度阶梯与自适应收纳策略

保证任意支持的桌面视口下 3D 构图区始终清晰可用（统一验收下限：视口宽 **`≥ 520px`**）：

| 桌面宽度档位 | 典型设备 | 右侧助手（`344–392px`）展开时的布局行为 | 工具栏收纳策略 |
|---|---|---|---|
| **宽屏推荐（`≥ 1440px`）** | 1440×900 / 外接显示器 | T-Panel `40px` + 左栏 `300–320px` + 右侧助手 `392px`；视口 `≥ 688px`（全区域同时常驻） | 视口 Header 与底部传输栏单行完整展开，零换行零滚动 |
| **中宽屏兼容（`1200–1439px`）** | 1280×800（13" 笔电）/ `1200px` 边界 | 展开助手时，左栏自动收紧至 `256–260px`（允许手动再拉或折叠），T-Panel `36px`，助手 `356–368px`；视口保持 **`≥ 520px`**（`1200px` 边界实测约 `552px`，`1280px` 典型值约 `632px`） | 视口 Header 次要菜单标签压缩为短词；底部传输栏次要开关（仅看选中/筛选框/分镜联动/起止帧/缩放滑条）自动收拢进「更多 (`…`)」浮层，**核心按钮（汇总/摄影表、红点、首帧/上下镜/播放、当前帧、新建分镜）永不溢出** |
| **窄桌面保护（`< 1200px`）** | 1024×768 / 分屏窗口 | **左右侧栏互斥让位**：展开右侧助手时自动临时收起左侧主控栏（并保留一键切回按钮）；手动展开左栏时自动收起右侧助手，视口保持 **`≥ 520px`**（`1024px` 典型值约 `644px`） | 同中宽屏溢出收纳，底部工作区支持一键最小化为 `36px` 紧凑播放条 |

### 6. 失败与恢复责任

- **单元乐观并发冲突（409 `creative_document_conflict`）**：沿用既有 `ConflictPrompt` 冲突重读与提示流程（保留「重新应用我的修改 / 仍然删除 / 放弃」及关闭编辑器前待处理冲突 `ConfirmDialog`）；场景级通道纳入 `environment` / `render` 单元版本校验。
- **按单元恢复（`restore_units`）**：恢复 `environment` 同步恢复 `scene.animation` 中的 `environment.*` 通道；恢复 `render` 同步恢复 `render.*` 通道；恢复后执行完整 `Validate`（已不检查 P8，仅检查值域与类型兼容）。
- **大快照与关键帧上限（413 `creative_size_limit`）**：`scene.animation` 与 `objects[].animation` 共用全场景 20000 关键帧上限与 512 KiB 快照上限。
- **渲染器与标签页容错**：沿用浏览器不支持 WebGPU/WebGL2 提示、GPU 上下文丢失自动重建 `<Canvas>`（保住编辑队列/选区/视角）、回收站/已删场景横幅，以及 `LeaveGuard` 单标签页运行中任务关闭提醒。

### 7. 旧版面板与高价值交互在新外壳中的落位映射（防遗漏）

对照 [discovery/legacy-interactions.md](discovery/legacy-interactions.md) 全部 29 项，子项 2 / 3 / 4 重构壳层时按以下明确落位承接所有既有模块，**禁止在视觉改版中隐性删减字段或入口**：

| 旧版模块 / 交互能力（清单编号） | 新外壳明确落位 | 必须保留的关键行为 |
|---|---|---|
| `RenderPanel`（27） | 竖排属性 **页签 1 · 渲染设置** | 渲染器自定义下拉（工作台/实时 GI/路径追踪·规划中）+ 曝光（非物理 EV / 物理天空测光与手动 EV100 + 摄影 EV 参考）+ WebGPU/兼容模式与实时 GI 追踪/降级提示 |
| `RenderPanel` 输出部分 + `ExportDialog`（20、21、27） | 竖排属性 **页签 2 · 输出与导出** + 顶栏「导出分镜」 | 1K/2K/4K/8K（含 8K GI 警告）、透明背景（视口棋盘格）、分镜列表单/多镜勾选与换绑相机、三阶段 `ExportDialog`（未记草稿选择 → 可取消进度 → 联系表与「在画布中查看」聚焦节点） |
| `EnvironmentPanel` + `PhysicalSkyFields`（27） | 竖排属性 **页签 3 · 世界环境** | 天空类型（程序化/物理/纯色）+ GeoNames 城市搜索、`地点和时间`↔`手动角度`、日出日落/黄金与蓝调时刻、月相与**上下满月/新月快捷跳转**、大气预设、空气透视对数倍率、夜空、环境光与雾 |
| `Properties` 通用段 + `Outliner`（13、29） | 左侧 **大纲** + 竖排属性 **页签 4 · 物件属性** | 大纲多选/显隐/锁定/三区拖放/编组拆组与含动画改挂提示；物件名/XYZ 变换/可见/锁定、`NumberField` 300ms 防抖与卸载冲刷与 `merge` 键、自动切页签规则（`tabAfterSelection` 适配 7 页签） |
| `CameraFields` / `LightFields` / `VolumeFields` / 基础体参数 / `ModelParams` / `BuiltinModelInfo` / `ImportedModelInfo` / `替换模型` / `存入资产库`（18、19、22、23、24、25、27） | 竖排属性 **页签 5 · 物件数据**（随 `kind` 动态切换） | 相机等效 35mm/竖幅/1/3 档光圈快捷/拾取对焦与清晰范围/物理曝光；灯光面光源等效 `cd`/角径半径软阴影/8 阴影贴图超限说明；体积对数密度滑条；代码模型参数与「应用到全部」；内置素体互换与「替换模型…」保留兼容姿态；导入模型来源；「存入资产库…」含缩略图与冲突刷新 |
| `PosePanel` + 视口 Auto-IK / `withIK`（15、24） | 竖排属性 **页签 6 · 骨骼姿态** + 视口 | 保留视口 12px 选骨、直接拖手脚 Auto-IK、`I` 自动带上 IK 链骨骼、跨角色镜像粘贴与非人形支持；升级为可编辑欧拉角 XYZ / 骨盆位移面板 |
| `MaterialSlots` + `TextureFields` + `ImagePicker` / `MaterialPicker` + 跨物件复制材质（16、17、25） | 竖排属性 **页签 7 · 独立材质面板** + 视口/物件菜单 | 21 项 Principled BSDF 折叠分组 + 程序化预设/转原理化 + 内置真实照片贴图材质 + 6 通道 PBR 贴图与**三源 `ImagePicker`（资产库/当前画布/现场上传）** + 槽位与视口表面双向拖放材质 + 多选同槽位批量改 + 跨场景复制/粘贴 + 「复制材质到选中物件」 + 「存为材质资产…」 + 面编辑指定/选回/失效提示 |
| `AssetPanel` + `ImportModelDialog` / `RigMapping`（17、23） | 底部工作区 **资产浏览器** + `添加 > 导入模型…` | 保持挂载不丢筛选/选区/滚动、2×2（模型/材质 × 我的/内置）+ `最近使用` + 空白框选 + 小/大卡片 + 多选成排放入 + 1×1 透明图 `<GhostModel>` 四向表面吸附 + GLB/VRM 换算报告与交互式 `RigMapping` |
| `TimelinePanel` + `onlyInCurrentShot`（20） | 底部工作区 **时间线 / 摄影表** + 物件/右键菜单 | 保留新建分镜继承机位、复制分镜、拖动/重命名/换绑分镜、「只在当前分镜显示」、自动关键帧持久化；新增自由关键帧、5 档插值、Dope Sheet 与多帧草稿池播放 |
| `CodePanel` + `HistoryPanel`（08、22） | `.cc-scene-editor` 内部视口右侧 **互斥临时抽屉** | 与画布右侧 `.cc-agent-panel` 分层共存（中窄屏自动让位保视口 `≥ 520px`）；保留 CodeMirror 错误行高亮、烘焙虚影预览、2 分钟/运行归组历史预览与整场恢复 |
| `ScreenshotDialog` / `CameraFrame` / `AxisGizmo` / `ConflictPrompt` / `FirstRunHint` / `ShortcutSheet` / `ModeWheel` / `ContextMenu`（09、11–14、19、26、28、29） | 顶栏 / 视口内叠加层 / 浮层 | 视口截图双出路（PNG + 画布）；`CameraFrame` 景深预览与构图辅助线浮层；`AxisGizmo` 轴头切视角；`W` 框选/调整与 3D Gizmo；`Shift+Z` 记忆切回线框；`ShortcutSheet` 补齐「姿态模式」组；捕获阶段 `pointerdown` 关浮层 |

## 接口设计

本 Epic 共享接口与求值契约统一定义在 [contracts.md](contracts.md)：

- `patterns: MODIFY 关键帧求值`：5 档缓动、`color` 与 `time_hhmm` 采样、场景级求值与 `fog` 兜底、共用测试向量。
- `api: MODIFY 场景时间线命令`：`set_timeline` 新增 `range`、`set_environment` / `set_render` 支持可选 `animation` patch、灯光通道支持、移除 P8 400 (`details.missing`)。

**兼容与发布安排**：
- 前后端同版本上线（沿用既有 `creativescene` 发布约定）。
- 存量场景 100% 兼容读取：无 `scene.animation`、无 `timeline.range`、仅有 `linear`/`constant` 的旧快照无需数据库迁移，解码行为与渲染指纹完全不变。
- `set_environment`（只传 `environment`）与 `set_render`（只传 `render`）旧请求 100% 兼容；写入新字段后的修订仅做前向修复。

## 数据与存储设计

完整数据契约见 [contracts.md](contracts.md) `data: MODIFY 场景时间线`。

- **存储位置**：仍在 PostgreSQL `creative_content_revisions.payload`（`schema_version = 1`，≤ 512 KiB）内，不新增表、列或并发单元。
- **领域模型 vs 持久化形态 vs 派生读模型**：
  - 权威主数据：`Scene.Timeline`（含可选 `Range`）、`Scene.Animation`（无通道时省略序列化）、`Object.Animation`（含新增灯光通道）。
  - 派生量（不落库）：`EvaluateAt(scene, frame)` 求值后的静态场景、渲染指纹、前端编辑器 `unkeyed` / `stashedUnkeyed` / `baseline` / 播放状态 / 改前对比预览态。
- **引用与删除传播**：新增灯光与环境/曝光通道均为标量/颜色/时刻值，不引入新的外部内容引用；删除灯光物件时其 `light.*` 通道随物件自动删除。

## 验证与交付

- **共享不变量验证（子项 1 必过）**：
  - Go 与 TS 双端通过扩充后的 `keyframe_eval.json` 及 `make generate-check` 零漂移校验。
  - 后端集成测试覆盖：P8 解绑、**「只改镜头 2」分镜隔离断言（镜头 1 与 3 求值结果和渲染指纹逐字节相等）**、灯光/环境/曝光通道增删改与合法值域（含聚光 `≤ 1000 cd` 越界拒绝）及类型切换同批 clear、`restore_units` 场景级通道按单元隔离恢复、`run_changes` 含 `timeline` 单元名。
- **前端交互、旧行为零退化与多分辨率视觉验证（子项 2 / 3 / 4）**：
  - 前端单元测试与既有回归套件必须持续全绿（含 `creative-scene.test.ts` 个人撤销与历史分组、`creative-scene-agent.test.ts` 助手活动与恢复、`agent-scene-mention.e2e.mjs` 选区待选/分批按语序引用），并新增覆盖 `channels.ts` / `evaluate.ts` / `keys.ts`（含分镜隔离算法、无通道属性开启/关闭 `autoKey` 首次编辑的 `baseline` 保留与 `42°/60°/42°` 隔离断言）/ `sceneStore.ts`（含多帧 `stashedUnkeyed` 草稿池在双帧双属性交替编辑下互不覆盖）/ `navigation.ts` / Dope Sheet 关键帧框选拖动与播放时钟 / `modal Space` 优先于播放。
  - 真实浏览器视觉与交互核验覆盖 **`1440×900`、`1280×800`、`1200px` 边界与 `1024×768`**，核验视口最小构图宽 `≥ 520px`、底部工具栏零溢出、零原生 `<select>`、3D 虚影拖放无卡片遮挡、触控板三档双入口、双帧双属性播放零丢稿、分级定位（全局改动不改选区、多帧改动不盲猜跳帧并提供可选帧跳转）、同机位改前对比、单镜精准导出与局部恢复冲突保护（含后续删/移关键帧及后续助手轮次写入冲突），并按 [discovery/legacy-interactions.md](discovery/legacy-interactions.md) 走完 **4 条优先迁移走查场景**（分批选区交助手、边工作边交接与个人撤销、版本找回/截图/三阶段导出、专业建模/导入映射/双向资产与物理天空布光）。
- **组合验收**：全部 4 个子项结案并合入 `develop` 后，按 [proposal.md](proposal.md) AC-1 至 AC-8（含主创作闭环任务、首用任务及 29 项旧交互基线）执行整体验收。

## 未决事项

| 问题 / 待验证假设 | 影响的子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|
| 实时播放（24fps）在 `realtime_gi` 开启 + 多蒙皮角色场景下的帧率与停帧收敛衔接是否足够平滑 | 子项 3（`scene-dope-sheet-playback`） | 子项 3 设计阶段对既有渲染器 `interacting` 降级路径做一次实测，确定播放期间是否需跳过探针更新并限定最大蒙皮每帧开销 | 子项 3 `apply` 前 |
| 7 个竖排图标在首次使用者视角下的辨识度（纯图标 vs 短文字提示 / 首用引导） | 子项 2（`scene-workspace-shell`） | 子项 2 集成后由 Owner 执行 AC-8 首用任务实测，若存在找错面板现象立即微调图标语义或加悬停/短标签 | 子项 2 `verify` 时 |
| 画布右侧 `SceneRunChanges`（`AgentScene.tsx`）与 `SceneEditor` 之间传递「分级定位 + 对比改前修订」回调的最简桥接形态（props vs context） | 子项 4（`scene-mode-context-ux`） | 子项 4 设计阶段结合 `WorkspacePage.tsx` 实际组件树定最小耦合桥接 | 子项 4 `design` 审批时 |
