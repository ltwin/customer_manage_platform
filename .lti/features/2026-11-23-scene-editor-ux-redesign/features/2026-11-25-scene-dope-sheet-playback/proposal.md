---
risk:
  factors: [perf-sensitive, broad-impact]
behavior: changed
reads: [creative/scene]
decisionsPending: false
---
# 子项 3：摄影表（Dope Sheet）与零丢稿实时播放（scene-dope-sheet-playback）

## Why

承接已激活并进入串行实施的 [Epic: scene-editor-ux-redesign](../../proposal.md)（批准基线 v2，[路线图](../../roadmap.md#子项) 子项 3）。子项 1（`scene-timeline-foundation`）已落地自由关键帧、5 档三次缓动插值、灯光 5 通道、场景级世界环境/曝光 11 通道与 `timeline.range` 持久化底座，子项 2（`scene-workspace-shell`）已落地 AI-Native × Blender 全幅工作区外壳与底部可调高/折叠工作区容器；但当前底部「时间线」页签仍停留在单行标尺雏形（[TimelinePanel.tsx](../../../../../frontend/src/creative-scene/timeline/TimelinePanel.tsx)），存在五类核心创作断层：

1. **底层能力无直观编排界面**：子项 1 交付的 5 档插值（`constant`/`linear`/`ease_in`/`ease_out`/`ease_in_out`）、灯光与场景级环境/曝光通道、自由关键帧与 `timeline.range` 播放区间，目前只能看到活动物件的扁平黄点，既无法按通道树检视与筛选（场景级环境/曝光 + 各物件变换/可见性/相机/灯光/骨骼），也无法框选、拖动挪帧、复制、批量删帧或按 `T` 切换插值；
2. **无法实时预览分镜与动画衔接**：现有时间线只支持手动点击分镜或拖动单行标尺，没有按 `timeline.fps`（默认 24fps）在 `Start..End` 区间循环播放与「随分镜切相机」能力，摄影师无法直接审看镜头节奏与动态布光/姿态过渡；
3. **切帧静默丢稿违背安全创作承诺**：当前 [sceneStore.ts](../../../../../frontend/src/creative-scene/state/sceneStore.ts#L187) 的 `atFrame()` 在离开帧时直接清空 `unkeyed: {}` 与 `baseline: {}`。摄影师关闭自动关键帧手工摆好姿势或灯光后，一旦按 `Space` 预览或切去别的帧查看构图，未记录的手工草稿立即静默消失，直接违背 Epic 不变量 U6 与 AC-5；
4. **实时 GI 与多蒙皮角色播放性能隐患（Epic 未决项实施前实测收口）**：经实施前真实 Chromium（Metal WebGPU、`1440×900` 窗口、`1092×588` 3D 视口、1/3/5 个 49,112 三角面人形蒙皮角色 + 镜墙）基准实测，现状链路在 3~5 角色 24fps 播放 3 秒内触发 216~360 次 CPU 蒙皮（耗时 `428~768 ms`、静态几何缓存激增 `+131~218 MiB`）、数百次 `trace.sync`/`probes.step` 与 BVH worker 队列严重积压，停播收敛耗时飙升至 **`12.1~24.5 秒`**；同时若仅跳过 `trace.sync` 而不关闭世界空间反射补追，已预热的旧 BVH 会在镜面留下可复现的旧位置残影。子项 3 必须落地完整的轻量播放管线与停帧无缝收敛策略；
5. **旧版时间线与快捷键防线零退化**：升级时间线时必须完整保留 [旧版交互保留清单](../../discovery/legacy-interactions.md) 分配给子项 3 的全部能力（项 `11` 触控板时间轴、项 `12` 摄影表焦点隔离且 `modal` 模态变换中 `Space` 确认严格优先于播放、项 `20` 新建分镜继承机位/复制分镜/只在当前分镜显示/导出前未记录草稿处理对接多帧草稿池、项 `29` `Esc` 分层退栈纳入播放停帧）。

## What Changes

- **无共享契约与后端接口改动**（`epic bind --deliver ""`，子项 1 已完整交付全部 3 项 Epic 共享契约），纯前端时间线/摄影表重构、播放引擎、多帧草稿池与渲染播放态协同 + 更新 `.lti/specs/creative/scene/spec.md` 的 `分镜与关键帧` 章节：
  1. **完整 Dope Sheet 摄影表与汇总双视图（`frontend/src/creative-scene/timeline/`）**：
     - **传输与控制条（`34px` + 中窄屏溢出收纳）**：
       - 核心区始终单行可见、零溢出：`汇总 / 摄影表` 视图切换、红点 `自动关键帧` 开关（保留既有可访问勾选语义与持久化）、`跳首帧` / `上一分镜` / `上一关键帧` / `播放·暂停 (Space)` / `下一关键帧` / `下一分镜`、`第 N 帧` 可编辑帧号框、`随分镜切相机` 开关、`新建分镜` 按钮；
       - 次要控件（`仅看选中`、通道搜索框、`起始帧 Start` / `结束帧 End` 持久化至 `timeline.range` 且与播放头共用 `[0, 100000]` 合法帧域、`循环播放`、`分镜联动关键帧` 开关、时间轴缩放滑条、当前分镜的复制/重命名/换绑摄像机/删除）在宽屏完整展开，中窄屏底部容器不足时按阈值自动收拢进 `OverflowMenu`（`更多操作`），确保核心播放与分镜按钮永不溢出；
       - 底部工作区折叠（`bottomOpen = false`）时，在 `34px` 底部顶栏内嵌紧凑播放条（`播放/暂停`、`上一/下一分镜`、`第 N 帧`），实现一键最小化紧凑播放预览。
     - **左侧可折叠通道树（`228px`，汇总模式自动收起）**：
       - 从存储快照（非求值快照）派生层级树：`场景` 分组（`environment.*` 世界环境通道 + `render.*` 渲染曝光通道）+ 各带动画（或含当前/暂存草稿）的物件分组（变换/可见性/相机/灯光，多根骨骼时归拢 `骨骼姿态` 子组），每行带类型图标、`仅视口静音` 切换（编辑器本地预览态，不改文档、不影响导出，编辑该通道时自动取消静音防误覆盖）与一键 `清除动画` 按钮；
       - 同步左侧通道树与右侧轨道区的纵向滚动，以及标尺、分镜标记行与轨道区的横向滚动。
     - **右侧自适应标尺、独立分镜标记行与关键帧菱形轨道**：
       - **标尺行（`22px`）**：随缩放密度自适应主/次刻度、高亮 `Start..End` 播放区间（自动推导终点严格钳位 `≤ 100000`）、顶部帧号胶囊播放头，点击/拖拽实时 scrubbing（自动停播）；
       - **独立分镜标记行（`26px`）**：显示各分镜名称与绑定机位（未绑定标示提示），单击跳镜切机位，拖动挪帧（受 `分镜联动关键帧` 开关控制是否搬移该帧直接关键帧，碰撞高亮 `aria-invalid`），右键打开暗房上下文菜单（跳转/复制/内联重命名/换绑摄像机/删除，绝不使用 `window.prompt`）；
       - **关键帧菱形轨道区**：
         - 汇总行与物件分组行显示聚合菱形（点选/拖动整组该帧所有关键帧）；
         - 叶子通道行按 5 档插值区分字形（`constant` 方形、`linear` 菱形、`ease_in` / `ease_out` / `ease_in_out` 三类缓动字形）与连接线（阶跃虚线 / 连续实线）；对无直接关键帧但落入通道影响范围的已命名分镜绘制极淡的虚线圆点提示（`插值/保持`），绝不阻拦编辑；
         - 完整编辑闭环（均属**自由过渡作用域**，不携带 `marker_id`，单次操作一步撤销、遵循每批每单元一次及 `clear → delete → set` 规则）：单击选、`Shift` 加选、空白拖框选（`Shift` 加/`⌘` 减）、拖菱形或按 `G` 水平挪帧（含同通道链式相邻位移不冲突、`0..100000` 整体防挤压钳位）、`Shift+D` 复制并挪帧（目标命中源选区或未选键时覆盖目标帧、未被覆盖的源键保留，拖动预览显式标注将被覆盖的目标键与数量，`delta === 0` 或取消发 0 命令，支持一步撤销）、`X`/`Delete` 删除选中关键帧（无 P8 拦截）、`T` 键或右键切 5 档插值（自动跳过离散通道并提示，绝不发送非法 400 请求）。
     - **触控板与鼠标时间轴手势（Legacy #11）**：双指横纵自然滚动轨道与通道树（事件不穿透至 3D 视口）；双指捏合（Chrome/Firefox `wheel + ctrlKey/metaKey` 与 Safari `gesturestart`/`gesturechange`）以指针所在帧为锚点平滑缩放时间轴密度；中键拖拽二维平移。
  2. **实时播放循环与 `realtime_gi` / 多蒙皮角色轻量播放协同（收口 Epic 未决项）**：
     - 基于 `performance.now()` + `requestAnimationFrame` 按 `timeline.fps` 在有效 `Start..End` 区间（`0 <= start < end <= 100000`）步进帧号：每次回调更新采样时刻 `lastNow = now` 并对单次 `dt` 限幅 `250ms`（超限卡顿丢弃欠时余数，杜绝卡顿后连续追帧），支持循环/单次停止与 `visibilitychange` 切后台恢复重置；开启 `随分镜切相机` 时仅在开播瞬间与跨越分镜边界瞬间切换至对应有效绑定摄像机（未绑定/已删相机安全跳过；播放中摄影师手动环绕进入自由视角后不强行抢回，直到下一个分镜切换点）；
     - **播放态渲染降级与停帧无缝收敛（经实施前 1/3/5 角色 Metal WebGPU 实测验证）**：
       - `LookView`（`Viewport.tsx`）：播放期间（`playing = true`）抑制帧间多帧 GI 收敛循环（每个 24fps 时间线帧仅光栅 1 次），停播瞬间重置收敛计数立即收敛至 `r.settleFrames(engine)`；
       - `SceneRenderer.render` & `realtimeGI.ts`：`Frame` 新增可选 `playing?: boolean`；`realtimeGI` 暴露动态 uniform `retraceMax`（不改 `SSRTraceNode.js` fork、不重建管线、零着色器重编）；`realtime_gi` 播放期间跳过每帧 `this.trace().sync()` 与 `probes.step()` / `growing.step()`，同时置 `retraceMax.value = 0` 将反射无缝回落为纯屏幕空间 SSR（彻底消除跳过追踪同步导致的旧 BVH 镜面残影，并继续沿用已预热的 `ProbeVolume`）；停播首帧立即恢复 `retraceMax.value = retraceBelow[quality]`、`trace().sync()` 与 `probes.step()`；
       - `SkinnedModel.tsx`：交互视口播放期间（`interactive && playing`）直接经 `applyPose(p, baseQ)` 驱动 GPU 蒙皮骨架，**不每帧执行 CPU `posedGeometries()`，不向 `staticGeometries` 缓存写入一次性播放帧，不触发 BVH worker 洪峰**；线框模式下若三角面在 `REFIT_TRIANGLES` 内复用单一预分配缓冲实时更新边线；播放期间隐藏带骨骼物件的静态选区轮廓与 `<Gizmo>` 防残影，停播瞬间按最终停帧执行 1 次 `posedGeometries` 恢复精确拾取、轮廓与世界空间反射。
  3. **跨帧与播放零丢稿保护（带分镜归属锚点的多帧草稿池 + 精确事务入键 + 远端灯型换算，U6 / AC-5 / Legacy #20）**：
     - 将 `sceneStore.ts` 的草稿状态升级为带归属锚点的多帧草稿池（分镜帧上产生的草稿绑定 `markerID` **跟随分镜**，非分镜帧上产生的草稿 `markerID: null` **固定于绝对帧**）：
       - 离开当前帧或启动播放时，将当前帧非空 `unkeyed`/`baseline` 暂存入池（**不同帧/分镜、不同属性彼此独立，绝不互相覆盖**）；
       - 播放期间视口严格按已保存关键帧求值（不弹出暂存草稿）；停播或非播放态切回任意含暂存草稿的帧时，无损取出并还原该帧草稿；
       - 历史预览（`u.preview`）下仍严格阻断帧/分镜切换与播放（且进入历史预览自动先停播），绝不破坏实时多帧草稿；
       - **统一快照对账 `reconcileDrafts(prevScene, nextScene, state)`**：无论本地还是远端标签页/助手更新到达：① 绑定 `markerID` 的草稿自动随分镜新帧号迁移（挪镜更新在点击记录前到达与在 409 `rebaseShot` 后到达 **100% 收敛至同一新帧隔离结果**）；绑定分镜被删除时保留原帧草稿但标为 `detachedShot` 待确认（绝不静默按自由帧写入）；② 对比前后灯光类型与世界面积缩放，可可靠换算时（同单位或 `area ↔ point/spot`）自动换算活跃与暂存桶中的 `light.intensity`，跨物理量纲（如 `cd`/`cd·m⁻² ↔ lux`）无法可靠换算时保留原值并标为 `needsReview` 待确认、阻止静默入键；③ 统一对全桶运行 `pruneEdits` 与远端 `forgetUnits` 清理过期基线；
     - **精确路径清单与逐帧成败事务（状态栏胶囊 + `ExportDialog` 共用）**：
       - 确认展示清单与命令生成共用同一份精确到 `(frame, id, path)` 的冻结 `unkeyed` 清单，**绝不隐式并入同对象无关的 `baseline` 路径**，仅消费成功记录的路径并保留同帧其他 `baseline` 供之后按 `I` 使用；
       - 逐帧入键按 `intentID` 精确跟踪每一帧的 `confirmed` 与 `rejected`/连带 `blocked`：仅确认成功后永久清理对应路径（已成功帧不重复提交）；任一帧被服务端拒绝（如 413 超限、400、409 冲突）时自动恢复失败帧草稿至草稿池并中止导出报错，绝不把被放弃/拒绝的失败误判为「已保存」。
  4. **快捷键焦点隔离、`modal Space` 优先级、按钮无障碍与 `Esc` 唯一退栈顺序（Legacy #12 / #29）**：
     - `keymap.ts` 新增 `toggle-playback`（`Space`，仅 `['idle', 'faceedit', 'pose']`，**不进入 `modal`/`menu`/`preview`/`boxselect`**）及 `prev-frame`/`next-frame`，严格保证 `G`/`R`/`S` 模态变换中 `Space` 仍执行确认变换；仅播放/暂停按钮自身对 `Space` 做防双触发处理，**其余普通操作按钮（如「新建分镜」）通过 `Tab` 获焦按 `Space` 时严格保留原生按钮激活，不被劫持为播放**；同步修复旧 `keymap.ts:164` 残留的 P8 文案并更新 `ShortcutSheet`；
     - Dope Sheet 容器采用焦点作用域拦截：焦点在摄影表内时 `G`/`Shift+D`/`X`/`Delete`/`T`/`A`/`Alt+A`/`←`/`→`/`Esc` 作用于选中关键帧（绝不误删或误移 3D 视口物件），其中关键帧 `G`/`Shift+D` 拖动中按 `Space`/`Enter` 确认挪帧；`⌘Z`/`⇧⌘Z`/`I`/`Alt+I` 照常冒泡；点击视口画布立即回流 3D 快捷键；
     - 统一全局与摄影表 `Esc` 唯一退栈顺序：`取消进行中的关键帧拖动 / 关闭展开的插值·分镜菜单 → 若正在播放则停播并还原停帧草稿（同时保留关键帧选区）→ 若焦点在摄影表且有关键帧选区则清选区 → 既有全局退栈（拾取对焦 → 导出框 → 菜单/速查 → 历史预览 → 面/骨选区 → 物件选区，永不误关编辑器）`。
- **明确不在本子项范围内**：
  - 不做三模式 T-Panel 动态工具集、浮层 N-Panel、可编辑骨骼欧拉角数值面板、`ShortcutSheet` 姿态模式补齐与画布 `SceneRunChanges` 分级定位/改前对比（归子项 4 `scene-mode-context-ux`）；
  - 不做手调贝塞尔句柄、独立曲线编辑器（Graph Editor）或视频编码导出（Epic 明确非目标）；
  - 不做姿态库存储与跨角色套用（归 `scene-pose-system` 子项 5）。

## Acceptance Criteria

- **AC-1（Dope Sheet 通道树、关键帧编排闭环与自由过渡作用域）**：WHEN 摄影师在底部工作区展开「摄影表」视图，对包含场景级（世界环境/曝光）与物件级（变换/可见性/相机/灯光/骨骼）通道的场景执行「汇总/摄影表切换、仅看选中、搜索筛选、通道静音（仅视口预览不改文档与导出）、清除通道、关键帧单击/Shift 加选/框选、拖动与 `G` 水平挪帧（含同通道相邻键链式位移与 `0..100000` 防挤压钳位）、`Shift+D` 复制挪帧（含碰撞预览标示、命中源选区/未选键覆写、`Esc` 取消与一步撤销）、`X`/`Delete` 自由删帧（含分镜帧）、`T` 键或右键切 5 档插值（离散通道受保护不发 400）」THEN 通道树与轨道区横纵滚动严格同步，5 档插值字形与分镜虚线插值提示清晰呈现，每次确认产生一步可撤销的合法场景命令（自由过渡不携带 `marker_id`），在摄影表获焦时按 `X`/`Delete`/`G`/`Shift+D` 仅操作选中关键帧绝不误改 3D 物件，且 `Start`/`End` 修改（以及存量 `100000f` 边界场景的自动区间推导）严格落在 `[0, 100000]` 合法帧域并持久化到 `timeline.range`。
- **AC-2（零丢稿实时播放、多帧草稿池、精确导出事务与并发/灯型一致性）**：WHEN 摄影师在关闭自动关键帧状态下，先在分镜 2（第 30 帧）修改已有动画通道的属性 A（并可同时修改同物件无通道的属性 C 产生 `baseline`），再按 `Space`（或点播放按钮）按 `timeline.fps` 在 `Start..End` 区间实时播放预览（无长卡顿连续追帧；开启「随分镜切相机」时跨越分镜自动切至有效绑定摄像机，播放中手动环绕不被抢回，未绑定/已删相机安全跳过），随后暂停在第 38 帧并修改另一已有动画通道的属性 B THEN ① 播放期间视口按已保存关键帧流畅推进、不弹出草稿，且不会向服务端发送任何保存命令；② 切回第 30 帧（或点击状态栏胶囊）时属性 A 的橙色草稿 100% 无损还原，切回第 38 帧时属性 B 的橙色草稿亦 100% 无损还原，两帧草稿彼此独立互不覆盖；③ 导出弹窗与状态栏「记录全部」只写入摄影师确认清单中的 `(frame, id, path)`（绝不顺带把同物件属性 C 的 `baseline` 写成关键帧或改回其基础值，且属性 C 的 `baseline` 保持不变）；④ 多帧入键逐帧跟踪成败（30f 成功、38f 收到 413 拒绝时中止导出并报错，30f 已落盘不重复提交，38f 草稿完整还原保留在池中，修正后可重试成功）；⑤ 另一标签页/助手把分镜 2 从 `30f` 挪至 `40f` 时无论先到达还是 409 后到达均一致隔离写入 `40f`（分镜被删则标待确认绝不静默写自由帧）；远端灯光换型时可换算灯型自动转换暂存强度、跨量纲换型标待确认阻止静默误写；进入历史预览（`u.preview`）自动停播并冻结实时草稿。
- **AC-3（`realtime_gi` 与多蒙皮角色 24fps 播放性能、零镜面旧 BVH 残影与停帧收敛）**：WHEN 在开启 `realtime_gi` 且包含 1~5 个带骨骼动画角色（单角色 ~49k 三角面、总计高达 ~245k 三角面）与镜墙的场景中启动 24fps 实时播放并随后暂停 THEN ① 播放期间 3 秒内实际绘出近满额不同时间线帧（`≥ 68 / 72`），时间线帧间隔 P95 保持平滑（同档设备 `≤ 55 ms`）、`staticGeometries` 缓存增量严格为 `0 MiB`、BVH worker 构建增量严格为 `0`、`trace.sync` 与 `probes.step` 调用均为 `0`；② 播放期间动态将世界空间反射阈值 `retraceMax` 置 `0` 回落纯屏幕空间 SSR（零管线重建、零着色器重编），已预热 GI 的镜面区域对移动/摆姿角色零旧 BVH 位置残影；③ 暂停瞬间自动恢复 `retraceMax`、按最终停帧执行 1 次 `posedGeometries`、恢复 `trace.sync` / `probes.step` 与多帧 GI 收敛至 `settleFrames`（同档设备 5 角色停播收敛 `< 1.5 s`），停帧后的镜面世界空间反射、间接光、选区轮廓与骨骼拾取 100% 准确无残影。
- **AC-4（旧版交互零退化基线、快捷键优先级、按钮无障碍、触控板手势与中窄屏无溢出）**：WHEN 对照 [旧版交互保留清单](../../discovery/legacy-interactions.md) 项 `11`、`12`、`20`、`29` 执行自动化单测与真实 Chromium 验证 THEN ① `G`/`R`/`S` 模态变换中按 `Space` 严格确认变换而不触发播放，输入框/搜索框/打开的 `DarkroomSelect` 中按 `Space` 不误触发播放，点击「播放」按钮后立即按 `Space` 仅单次暂停不双触发，用 `Tab` 聚焦至「新建分镜」等其他按钮后按 `Space` 触发该按钮原生点击而不劫持为播放；② 选中关键帧并处于播放态时，首次按 `Esc` 优先停播并还原草稿且保留关键帧选区，再次按 `Esc` 才依次清空关键帧选区/菜单/预览/物件选区，永不误关编辑器；③ 触控板双指滚动与双指捏合（含 `ctrlKey` 滚轮与 Safari `gesturechange`）以指针帧为锚点缩放时间轴且不穿透 3D 视口导航；④ 保留新建分镜继承机位、复制分镜、拖动分镜（受 `分镜联动` 开关控制）、右键重命名/换绑/删除与「只在当前分镜显示」；⑤ 在 `1440×900`、`1280×800`、`1200×800`、`1024×768` 下底部传输栏次要控件自动收拢进溢出菜单、核心播放与分镜操作零溢出，折叠底部工作区呈 `34–36px` 紧凑播放条，且全模块维持 **0 原生 `<select>`** 与 **0 `backdrop-filter`**。

## Impact

- **前端时间线与摄影表（新增与改造）**：
  - 新增纯逻辑模块：`frontend/src/creative-scene/timeline/dopeSheet.ts`（通道树构建、搜索/选中筛选、关键帧选择与框选命中、挪帧/复制（含碰撞预览）/删除/5 档插值批量命令生成、非追帧播放时钟 `stepPlaybackClock` 与分镜切相机决策、`[0, 100000]` 区间推导、标尺自适应刻度与指针锚定缩放、通道静音预览求值包装）
  - 扩展 `frontend/src/creative-scene/timeline/keys.ts`（支持按对象精确路径映射 `pathsByID` 的 `insertKeys` / `insertKeyTargets`，保证导出与记录全部严格只写已确认的 `(id, path)` 且保留同帧其他 `baseline`）
  - 重构 `frontend/src/creative-scene/timeline/TimelinePanel.tsx`（传输条含中窄屏 `OverflowMenu` 收纳 + 汇总/摄影表双视图主体 + 通道树 + 标尺 + 分镜行 + 关键帧轨道 + 复制碰撞高亮 + 插值/分镜上下文菜单）
- **前端状态、快捷键、外壳与导出**：
  - `frontend/src/creative-scene/state/sceneStore.ts`（新增播放与摄影表状态、带 `markerID`/`detachedShot`/`needsReview` 元信息的草稿池与 `reconcileDrafts` / `navigateFrame` / `startPlaybackState` / `stopPlaybackState` / `discardDrafts` 纯状态转换；扩展 `contextOf` 纳入 `sheet`/`confirmClose` 弹窗防穿透）
  - `frontend/src/creative-scene/input/keymap.ts`（新增 `toggle-playback`、`prev-frame`、`next-frame`；放行普通操作按钮的原生 `Space` 激活；更新 `escapeTarget` 纳入 `playing`；修正 `delete-keyframe` 残留 P8 文案；补齐时间线手势说明供 `ShortcutSheet` 自动展示）
  - `frontend/src/creative-scene/SceneEditor.tsx`（接入非追帧 rAF 播放引擎与 `visibilitychange` 重置、`reconcileDrafts` 全量对账、带逐帧 `intentID` 成败追踪与失败回滚的 `commitDraftFrames` 事务、状态栏草稿胶囊与 `ExportDialog` 对接、折叠态底部紧凑播放条、摄影表回调与唯一 `Esc` 退栈）
  - `frontend/src/creative-scene/panels/StatusBar.tsx`（新增多帧未记录草稿保护胶囊、分镜搬移/删除/灯型变更待确认徽标与一键回帧/记录/放弃入口）
  - `frontend/src/creative-scene/viewState.ts`（向下兼容持久化 `dopeMode`）
  - `frontend/src/creative-scene/scene.css`（新增摄影表暗房布局、5 档关键帧字形、复制覆写提示环、区间阴影、插值提示点、状态栏草稿胶囊与响应式收纳样式，严格零 `backdrop-filter`）
- **前端渲染播放态协同（精准最小改动）**：
  - `frontend/src/creative-scene/Viewport.tsx`（`LookView` 读取 `playing` 抑制帧间收敛并透传至 `Frame`；播放态隐藏 `<Gizmo>`；向 `SceneObjects` 透传 `playing`）
  - `frontend/src/creative-scene/render/realtimeGI.ts`（在 `RealtimeGI` 返回值暴露现有 `reflect.rMax` 均匀量句柄 `retraceMax`，**零改动 `SSRTraceNode.js` fork**）
  - `frontend/src/creative-scene/render/sceneRenderer.ts`（`Frame` 增可选 `playing?: boolean`；`realtime_gi` 播放态跳过 `trace().sync()` 与 `probes.step()` / `growing.step()` 并将 `retraceMax.value` 置 `0` 回落纯屏幕空间 SSR，停播首帧恢复）
  - `frontend/src/creative-scene/objects/SceneObjects.tsx` & `frontend/src/creative-scene/objects/SkinnedModel.tsx`（交互播放态直驱 GPU 骨骼跳过 `posedGeometries` 缓存分配与静态轮廓，线框态低预算复用实时边线，停播瞬间精确恢复）
- **后端 / OpenAPI / 共享契约**：零改动。
- **Living Spec**：更新 `.lti/specs/creative/scene/spec.md` 的 `分镜与关键帧` 章节。
- **测试与 E2E 回归适配**：
  - 新增纯逻辑单测 `frontend/scripts/creative-scene-dope-sheet-playback.test.ts`；
  - 同步更新既有测试中依赖旧版「切帧即丢弃 `unkeyed`」语义的 3 处断言：`frontend/scripts/creative-scene-workspace-shell.test.ts`（`frameNavigation` 用例）、`frontend/scripts/creative-scene.e2e.mjs`（`timeline AC-7` 与 `pose-shots`）；
  - 新增仓库内可独立复跑的真实 Chromium 验收脚本 `frontend/scripts/creative-scene-dope-sheet-playback.e2e.mjs`（含 1/3/5 角色多蒙皮 `realtime_gi` 基准与镜面零残影像素断言）。

## Risk Notes

- **渲染播放态与停帧收敛风险（`perf-sensitive`）**：播放态跳过 `trace().sync()`、`probes.step()`、置 `retraceMax = 0` 与跳过 `SkinnedModel` 的 `posedGeometries` 已在实施前经 Apple M4 Pro Metal WebGPU 1/3/5 角色基准验证将停播收敛从 `24.5 s` 压降至 `0.45 s` 并彻底消除旧 BVH 镜面残影（`108 px → 0 px`）。必须确保停播瞬间（`playing: true → false`）① `SkinnedModel` 立即重建当前停帧 `posedGeometries`；② `SceneRenderer` 立即恢复 `retraceMax = retraceBelow[quality]` 并驱动 `trace().sync()` + `probes.step()`；③ `LookView` 立刻重置收敛计数直至 `settleFrames`；④ 离屏导出与 `render_view`（`interactive = false`）绝不受 `playing` 影响。缓解措施：严格按 `interactive && playing` 门控，并在真实 Chromium E2E 对 1/3/5 角色及镜面场景做像素级和帧间隔实测断言。
- **多帧草稿池并发一致性与事务失败风险（`broad-impact`）**：草稿跨帧滞留期间，可能同时发生多属性 `baseline` 共存、413/400 部分帧失败、远端挪镜/删镜或远端灯光换型。缓解措施：冻结精确 `(frame, id, path)` 清单与 `intentID` 事务映射表（同时监听 `confirmed`、`rejected` 与 `conflicts` 连带 `blocked`）、草稿桶显式绑定 `markerID`、统一在快照替换入口执行 `reconcileDrafts` 做分镜迁移/删除标注与灯光换型换算/跨量纲拦截。
- **既有时间线 E2E 选择器与旧语义兼容性（`broad-impact`）**：既有 `creative-scene.e2e.mjs` 中有 9 组 `timeline AC-*` 与 `pose-shots` 用例直接定位 `.cc-scene-timeline-track`、`.cc-scene-timeline-frame`、`自动关键帧` 勾选框、`新建分镜`/`复制分镜`/`删除分镜`、`分镜摄像机` 等元素，且 `timeline AC-7` 断言旧版切镜丢草稿行为。缓解措施：保留关键稳定类名与可访问名称，仅按新规格更新明确变更行为的 `timeline AC-7` / `pose-shots` 断言，并在验收时全量定向回归全部时间线与姿态分镜 E2E。
