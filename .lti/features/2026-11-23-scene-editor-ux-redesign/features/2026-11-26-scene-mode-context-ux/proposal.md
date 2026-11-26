---
risk:
  factors: [broad-impact]
behavior: changed
reads: [creative/scene]
decisionsPending: false
---
# 子项 4：三模式上下文联动与可信 AI-Native 协作闭环（scene-mode-context-ux）

## Why

承接已激活并串行推进的 [Epic: scene-editor-ux-redesign](../../proposal.md)（批准基线 v2，[路线图](../../roadmap.md#子项) 最终子项 4）。前三个子项（`scene-timeline-foundation`、`scene-workspace-shell`、`scene-dope-sheet-playback`）均已结案并集成至 `develop`，建成了自由关键帧与分镜隔离底座、AI-Native × Blender 全幅工作区外壳与完整摄影表/零丢稿实时播放；但要彻底打通摄影师「三模式流畅切换 + 可信 AI 协作闭环（定位 → 同机位对比 → 局部留取 → 继续追问）」并满足 Epic AC-4 / AC-6 / AC-8，当前代码仍有四处核心断层：

1. **三模式上下文脱节、浮层精调缺失**：当前 [Toolbar.tsx](../../../../../frontend/src/creative-scene/panels/Toolbar.tsx) 与 [MenuBar.tsx](../../../../../frontend/src/creative-scene/panels/MenuBar.tsx) 无论处于物体、面编辑还是姿态模式都静态展示物体模式工具与 `添加 / 选择 / 物件 / 视图`；[Viewport.tsx](../../../../../frontend/src/creative-scene/Viewport.tsx#L1022) 在面编辑与姿态模式下完全屏蔽了右键上下文菜单；[StatusBar.tsx](../../../../../frontend/src/creative-scene/panels/StatusBar.tsx) 在物体模式无语义模式徽章、姿态/面编辑未按语义着色区分；[ShortcutSheet.tsx](../../../../../frontend/src/creative-scene/panels/ShortcutSheet.tsx#L4) 漏列了 `keymap.ts` 已定义的 `姿态模式` 分组；且 Blender 式按需浮层 `N-Panel`（`N` 键）尚未落地，折叠左侧主控栏后缺乏视口内高频精调入口。
2. **骨骼姿态面板仍为只读展示**：当前 [PosePanel.tsx](../../../../../frontend/src/creative-scene/pose/PosePanel.tsx) 仅以纯文本展示选中骨骼的欧拉角与骨盆位移，无法在属性栏或浮层中直接拖拽/输入数值精确微调、实时预览或一键执行复制/镜像粘贴/清除旋转/清除骨盆位移，也缺少基于实际骨架能力的显性工具禁用与说明。
3. **AI 改动感知、分级定位与同机位对比尚未闭环**：
   - [agentActivity.ts](../../../../../frontend/src/creative-scene/agentActivity.ts) 仅提取物件级单元（`object:<id>`），忽略 `environment` / `render` / `timeline` 全局单元，且底部 Dope Sheet 尚无 AI 变动高亮与通道聚焦滚动；
   - 画布右侧 [AgentScene.tsx](../../../../../frontend/src/creative-canvas/editor/AgentScene.tsx) 的 `SceneRunChanges` 仅支持静态列出变动与「恢复这一处 / 撤销本轮」：既不能点击条目按真实工具证据分级定位到 3D 视口/骨骼/属性页签/Dope Sheet，也不能在保持当前模式与有效机位的前提下同机位一键「对比改前画面」，且卡片挂载后不会随摄影师后续已落修订的编辑或另一轮助手写入自动刷新阻塞状态；此外，「恢复这一处」未按真实服务端单元粒度显性说明其实际影响（特别是移除本轮新增物件、加回被删除物件、恢复完整内容单元或 `objects` 层级不可恢复）。
4. **旧版高价值交互零退化与 Epic 终验就绪**：本子项必须完整承接 [旧版交互保留清单](../../discovery/legacy-interactions.md) 分配的项 `03–05`、`07`、`14–15`、`24`、`28`（工作中的助手 60s 提示与烘焙占位、跨视图同一会话、助手接续人的后续决定、按轮恢复与手改冲突保护、Tab 双态轮盘与表单焦点保护、视口 Auto-IK 直接拖手与 `I` 自动带链、内置素体换模型保留姿态、显示模式/叠加层/快捷键速查），为全部 4 子项集成后的 Epic AC-8 端到端贯穿终验扫清最后缺口。

## What Changes

- **无后端 / OpenAPI / 共享契约改动**（`epic bind --deliver ""`，全部 3 项 Epic 共享契约已由子项 1 交付），纯前端三模式联动、可编辑骨骼面板、按需 `N-Panel` 与 AI 协作闭环实现 + 更新 `.lti/specs/creative/scene/spec.md` 的 `本轮改动清单与撤回`、`姿态模式` 与 `面编辑与面级材质分配` 章节：
  1. **三模式全链路上下文联动（物体 / 姿态 / 面编辑）**：
     - **T-Panel 动态工具与高频动作条（`Toolbar.tsx` + `Viewport.tsx` + `MenuBar.tsx`）**：
       - 物体模式保留 `框选 / 调整 / 移动 / 旋转 / 缩放`；
       - 姿态模式切换为模式工具（`选骨骼`[默认，保留 12px 选骨与选中手脚 Auto-IK 拖动] / `FK 旋转`[拖选骨保持多选或直接拖未选骨旋转] / `IK 拖动`[按实际可用 IK 肢体链启用，缺失时禁用并提示原因] / `骨盆位移`[按 `prepared && mapping.hips` 启用，缺失时禁用并提示原因]）+ 分隔线 + 快捷动作（`复制姿态` / `镜像粘贴`[按骨架与剪贴板兼容性启用] / `清除旋转` / `清除骨盆位移`）；
       - 面编辑模式切换为模式工具（`单击选面`[默认，保持单击选面片 + 越 `4px` 拖动框选] / `框选面` / `选相连面`[单击替换连通块、`Shift+单击` 加选连通块，键盘 `L` / `Ctrl+L` 保持既有 Blender 语义]）+ 分隔线 + 快捷动作（`扩展选区` / `缩减选区` / `反选`）；
       - 窄屏隐藏左侧 T-Panel（区分主动关闭与布局自动收纳）时，`MenuBar` 内复用既有 `preceding` 规则合并的 `ToolbarOverflow` 同步展示**当前模式**的工具与动作项，绝不回退展示物体模式按钮；
       - 明确指针分派优先级与取消清理（`modal` > `AxisGizmo` > `Alt+左键`/中键导航 > 工具动作），右键取消模态绝不在同一释放上弹出右键菜单。
     - **视口 Header 动态菜单与右键上下文菜单（`MenuBar.tsx` + `Viewport.tsx` + `MaterialSlots.tsx` + `SceneEditor.tsx`）**：
       - 视口 Header 菜单随模式切换：物体模式 `添加 · 选择 · 物件 · 视图`；姿态模式 `选择 · 姿态 · 视图`；面编辑模式 `选择 · 面 · 视图`（视口 `< 760px` 紧凑 Header 对应折叠次要菜单）；
       - 解锁 `Viewport.tsx` 在姿态模式与面编辑模式下的右键上下文菜单（非模态取消释放时弹出）：姿态模式右键骨骼（若未选则自动选中该骨）弹出 `姿态` 菜单（保留带 `hint` 禁用项）；面编辑模式右键弹出 `面` 菜单（选择目标槽位或 `+ 新建材质槽`、选相连 / 扩缩选 / 反选、打开材质面板、退出面编辑）；共享模型（最多 32 槽）避免展开 64 个扁平项，统一**先选槽位再复用既有「只改这个 / 所有实例」分叉确认流程**；
       - 姿态模式同步支持 `⌘I / Ctrl+I` 反选骨骼（`select-invert` 扩展至三模式）。
     - **状态栏三模式语义徽章与快捷键速查补齐（`StatusBar.tsx` + `ShortcutSheet.tsx` + `keymap.ts`）**：
       - 状态栏完整呈现三模式语义标识：物体模式展示中性灰 `物体模式` 徽章（`.cc-scene-mode-object[data-mode="object"]`，与 `.cc-scene-mode` 共用胶囊/截断基础样式，确保既有 E2E 三处 `.cc-scene-mode.count() === 0` 断言零退化），姿态模式（琥珀边 `.cc-scene-mode[data-mode="pose"]`）与面编辑（蓝灰边 `.cc-scene-mode[data-mode="edit"]`）保持既有精确文本格式与语义着色；
       - `ShortcutSheet.tsx` 补齐 `姿态模式` 分组，并在 `keymap.ts` 补充姿态模式拖动 IK 手势说明与 `N-Panel` 快捷键；移除「切换侧栏」按钮与菜单项上过时的 `N` 快捷键文案。
     - **按需浮层 `N-Panel` 精调条与单层 `Esc` 优先级（新增 `panels/NPanel.tsx` + `keymap.ts` + `SceneEditor.tsx`）**：
       - 默认收起，通过 `N` 键（`toggle-npanel`，输入/IME/助手文本框聚焦时不劫持、按住仅触发一次）、顶栏精调开关按钮与 `视图 > 显示精调浮条` 开关，悬浮于 `.cc-scene-view-stage` 右上角（`224px` 宽，位于 `AxisGizmo` 下方 `top: 124px`，`showOverlays === false` 时可紧凑上移至 `top: 12px`；内部可滚动、不挤压 3D 视口宽、严格 `0 backdrop-filter`；**不注册为会吞掉正常模式键的 `menu` 弹窗**）；
       - 随模式动态展示高频精调控件：物体模式（位置/旋转/缩放 XYZ `NumberField` + 内联 `KeyDiamond` + 显示/锁定）、姿态模式（活动骨骼相对静止姿态欧拉角 XYZ + 骨盆位移 + 内联 `KeyDiamond` + 快捷插帧/清旋转）、面编辑模式（已选三角面数 + 快速指定材质槽复用共享模型分叉确认 + 选相连/扩缩选）、无选中物件时展示当前帧与机位/提示；
       - 明确跨视口/浮层/对比/助手的**单层 `Esc` 消费顺序**：① 当前文本输入 / 数值滑拖 / 模态变换 → ② 右键或下拉菜单 / 弹窗 / 快捷键表 → ③ 退出改前对比 → ④ 收起 `N-Panel` → ⑤ 既有姿态/面编辑清选区（助手输入框聚焦时由输入框自行处理）；
       - 左侧大纲/属性主控栏继续保留顶栏「切换侧栏」按钮与 `视图 > 显示侧栏` 菜单入口；同步复核并适配 `creative-scene.e2e.mjs` 全部 `KeyN` 使用点（第 1553、1560 与 2218 行）。
  2. **完整可编辑骨骼姿态面板与上下文安全的编辑会话（`pose/PosePanel.tsx` + 新增 `pose/euler.ts` + `pose/live.ts` + `panels/Properties.tsx`）**：
     - 升级左侧「骨骼姿态」页签为可编辑数值面板：列出已选骨骼（活动骨骼置顶，多选时明确「拖/改哪一行即编辑哪一根骨骼」），提供明确标示为「相对静止姿态 XYZ（°）」的欧拉角与骨盆（`hips`）标准空间位移 XYZ（`m`，钳位 `[-100, 100]` 对齐后端 `maxPoseOffsetM = 100`）可编辑 `NumberField` 与内联 `KeyDiamond`（内部保留完整浮点精度，仅格式化显示一位小数）；
     - 为 `pose/live.ts` 引入预览所有者令牌（`owner`），使 `PosePanel`、`NPanel` 与视口 `R`/`G` 互不误清预览；为 `NumberField` 300ms 延迟提交/卸载冲刷绑定编辑会话上下文键（`documentID / objectID / modelKey / bone / frame / shot`），切换帧/骨骼/模型或从卡片定位前按旧目标安全提交或取消并提示，绝不把延迟输入错写到新帧或新骨骼；
     - 清晰对接三路提交与撤销路径：已有关键帧且关自动关键帧 → **0 次服务端写入 + 1 步本地草稿撤销**（经 `undo.allocateOrder()` 受 U6 多帧草稿池保护）；无关键帧且关自动关键帧 → 改基础姿态并记录首次打帧 `baseline`；开自动关键帧 → 单步写入当前帧关键帧（分镜帧走分镜隔离）；
     - 面板顶部集成高频姿态工具条（`插帧 (I)`、`复制`、`粘贴`、`镜像粘贴`、`清旋转`、`清位移`、`退出姿态模式`），按具体骨架能力精确禁用并说明原因；未进姿态模式但选中带骨骼角色时保留一键「进入姿态模式」与「替换模型…」快捷入口（Legacy #24）；100% 保留视口 Auto-IK、按 `I` 自动带入本次 IK 链骨骼（`withIK`）与跨角色镜像（Legacy #15）。
  3. **可信 AI-Native 协作闭环（高亮感知 + 分级证据定位 + 同机位改前对比 + 实时刷新局部恢复）**：
     - **全界面琥珀变动高亮与单元/通道粒度区分（`agentActivity.ts` + `Outliner.tsx` + `TimelinePanel.tsx` + `SceneEditor.tsx`）**：
       - 扩展 `AgentActivity` 提取 `changed_units` / `annotated_units` 中的全局单元（`environment` / `render` / `timeline`），在 3D 视口、大纲、属性竖排图标轨与 Dope Sheet 呈现柔和琥珀高亮（清晰区分「烘焙中」「60 秒内受改」「当前活动选区」）；单元级证据只点亮物件/全局分组与图标轨圆点，具备精确路径证据时才对具体通道行给「被修改」标记；
       - 编辑 60 秒内受改的物件或全局单元（含 `edit()`、`writeKeys()` 摄影表操作与本地草稿）给出准确温和轻提示（区分本地暂存与已保存）且不阻断操作（Legacy #03）。
     - **无 three.js 实例隔离桥接（收口 Epic 未决项 #3，新增 `frontend/src/creative-scene/agentBridge.ts`）**：
       - 沿用 `creative-scene/context.ts` 的 vanilla Zustand 存储模式建立 `sceneAgentBridge`，携带 `instanceID` 防止同文档卸载重开竞态，按字段精准订阅并暴露 live `markers`、`revision`、`compare`、`compareLoading`、`locate`、`toggleCompare`、`afterRestore({ documentID, runID, writtenRevisions })`。
     - **严谨分层的真实工具证据定位（`agentScene.ts` + `AgentScene.tsx` + `SceneEditor.tsx` + `TimelinePanel.tsx`）**：
       - 严格分离「涉及文档发现」「服务端 `GET /run-changes` 权威条目」「逐操作定位证据」三层：支持前台 `write_model`（`status === 'succeeded'` 且数值 `written_revision`）、后台 `write_model`（跟踪 `block.payload.task` 终态与 `task.revision` 重取证，运行结束但后台任务晚完成绝不漏卡）、`edit_scene` 常规操作与 `revert_run` 独立分支、以及超长输出截断 `{preview}` 容错（详情读取失败仍展示已知清单并允许重试）；
       - 保留每条操作的 `(scope, frameRef, paths, bones)` 对应关系：**仅当该目标关联的所有操作均归属同一当前有效帧且目标路径/骨骼仍有效**，无混杂全局写、`animation.clear`、删除物件、已删分镜、截断模糊结果或 `revert_run` 时，才判为 **L1** 自动跳帧；否则判为 **L2** 严格保留当前帧（多有效帧展示可选帧号 chips）；全局单元 `environment`/`render`/`timeline` 判为 **L3** 严格保留当前物件选区与模式不变（`unit: "objects"` 与未知单元不误归可定位 L3）；
       - 定位执行按真实快照逐级降级（有效通道行 → 物件/场景分组 → 大纲/属性 → 对象已删除提示），无有效行时绝不清空摄影师已有摄影表筛选或滚到无关行；采用独立的定位聚焦标记与可按 `X` 删除的 `selectedKeys` 隔离防误删键；窄屏（`< 1200px`）定位不强行弹出左栏挤走右侧助手。
     - **统一预览仲裁与真同机位「对比改前画面」（`HistoryPanel.tsx` + `Viewport.tsx` + `SceneEditor.tsx` + `AgentScene.tsx`）**：
       - `SceneEditor` 统一管理普通历史预览与助手改前对比两类 `readRevision` 请求（携带实例、请求序号、来源、`AbortController`），上移 `HistoryPanel` 的版本拉取并让 `confirmRestore` 绑定打开弹窗时的普通历史版本号；定位、切帧、恢复、再次点击加载中同轮卡片、切文档或卸载均立即废止在途请求；
       - 对比态与实时编辑态分离：进入对比时**冻结当前有效视点与投影参数**（`CompareViewLock`，即使改前版尚无该相机或相机被移动/改焦距，前后画面仍严格同机位对齐且不弹出 `cameraView`）、停播并锁定点击当下的当前帧、**保留当前姿态/面编辑模式、选区与 U6 多帧草稿池**（仅暂停写操作，退出对比按最新场景重新校验），统一 `mutedChannels` 求值口径；顶部呈现专属琥珀对比横幅（无整场恢复按钮），支持卡片按钮及非输入区 `Esc` 一键切回。
     - **单飞代次刷新、真实单元范围明示与恢复联动（`agentScene.ts` + `AgentScene.tsx`）**：
       - 对每个 `(documentID, runID)` 维护单飞加载 + `pendingReload` 尾合并 + 请求代次校验（不丢忙时最后一次改动、旧 GET 绝不盖回恢复后态），并在模块级持久化每轮已恢复修订集（随 `resetAgentRuns` 清理，关场景重开或重挂载不丢 `已恢复` 态）；打开场景优先按已确认 `bridge.revision` 合并，关闭时保留节流重读；明确本地草稿未落修订时不提前误报冲突；
       - 按真实后端字段 `entry.change` + `entry.target` + `entry.restore.units`（真实拼写 `object:<id>` / `object:<id>:content` / `environment` / `render` / `timeline`）+ `entry.restore.from_revision` 生成直观可见的恢复范围说明（明确标注「移除本轮新增物件」「加回被删除物件」「恢复完整内容单元，含其他姿态/动画至第 N 版」），`unit: "objects"` 明确呈现层级不可恢复说明，无 `restore` 直接展示 `blocked`；恢复后复用既有 `session.invalidate()` 链路并避免三重重复拉取。
- **明确不在本子项范围内**：
  - 不做姿态资产库持久化存储与跨角色套用（由 `scene-pose-system` 子项 5 `scene-pose-library` 接入底部预留槽位）；
  - 不改后端接口或 `GET /run-changes` / `edit_scene` / `read_scene` 契约；
  - 不做手调贝塞尔曲线编辑器、材质参数动画或视频导出（Epic 非目标）。

## Acceptance Criteria

- **AC-1（三模式全链路上下文联动、浮层 N-Panel 与单层 Esc / 快捷键速查）**：WHEN 摄影师通过 `Tab` 模式轮盘（轻按/长按）或视口 Header 模式下拉在物体模式、姿态模式（标准人形、缺失部分 IK 链与非人形角色）与面编辑模式（含共用模型多槽）间切换，在各模式下操作 T-Panel、视口 Header 菜单、视口右键菜单、按 `N` 开关 `N-Panel` 及打开 `?` 快捷键速查 THEN ① T-Panel（及窄屏合并 `ToolbarOverflow`）、视口 Header 菜单（`添加/选择/物件/视图` ↔ `选择/姿态/视图` ↔ `选择/面/视图`，`< 760px` 紧凑折叠）、视口右键菜单与状态栏三模式徽章/提示 100% 同步切换，指针分派遵守明确优先级且右键取消模态不误弹菜单，姿态工具按真实骨架能力禁用并说明，共享模型面分配先选槽再走既有「只改这个 / 所有实例」分叉确认（32 槽不炸屏）；② 按 `N` 在 `AxisGizmo` 下方浮出/收起 `224px` 暗房 `N-Panel`（不挤压视口、零遮挡 `AxisGizmo`、零 `backdrop-filter`、不吞正常模式键、在输入框/IME/助手文本框聚焦时不劫持、按住仅触发一次），左侧主控栏保持顶栏按钮（无过时 `N` 提示）与 `视图 > 显示侧栏` 控制，`Esc` 严格逐层消费；③ `ShortcutSheet` 完整列出「姿态模式」分组；④ 在 `1440×900`、`1280×800`、`1200×800`、`1024×768` 四档桌面宽度下验证 3D 视口宽 `≥ 520px`、叠加横幅与底部区后的可用高度、相机取景框按钮与浮层控件真实可点，且全模块维持 `0` 原生 `<select>`、`0` `backdrop-filter` 与 `0` `window.prompt/confirm`。
- **AC-2（可编辑骨骼姿态面板、上下文安全提交与旧版姿态/换模型零退化）**：WHEN 摄影师在姿态模式下选中标准人形或非人形角色的单根或多根骨骼，在左侧「骨骼姿态」面板或 `N-Panel` 拖拽/键入相对静止姿态 XYZ（`°`）与骨盆位移 XYZ（`m`，受 `[-100, 100]` 钳位），并在 300ms 延迟窗口内切帧/换骨、在自动关键帧开/关及有无动画通道三种路径下提交与撤销，同时验证视口 Auto-IK、按 `I` 带链与「替换模型…」 THEN ① 拖拽期间经带 `owner` 令牌的 `livePose` 实时平滑更新且不翻跳、不互清其他入口预览；延迟输入绝不错写到新帧/新骨骼；② 三路提交与撤销严格成立：已有通道且关自动关键帧为 **0 次网络写入 + 1 步本地草稿撤销**，无通道关自动关键帧改基础值并保住首次打帧 `baseline`，开自动关键帧单步写入对应分镜且不污他镜；③ 视口 12px 选骨、直接拖手 Auto-IK、按 `I` 带入本次 IK 链骨骼（`withIK`）、跨角色镜像粘贴、非人形基础 FK 旋转及「替换模型…」保留兼容姿态/撤销恢复 100% 零退化（Legacy #14、#15、#24）。
- **AC-3（全界面琥珀高亮、严谨分层证据定位与竞态安全真同机位对比）**：WHEN 右侧画布 AI 助手完成一轮修改（涵盖 SSE 实时结束与整页重载两条入口，含常规 `edit_scene`、冲突后重试、超长截断结果、前台/后台 `write_model` 晚完成、`revert_run` 与跨多文档场景） THEN ① 60 秒内视口、大纲、属性图标轨与 Dope Sheet 清晰呈现琥珀变动高亮（区分烘焙中/受改/当前选中，单元级仅亮分组、有路径证据才标具体通道行），编辑受改对象或全局单元（含 Dope Sheet `writeKeys` 与本地草稿）弹准确轻提示且 60 秒后淡出（Legacy #03）；② 点击条目按逐操作绑定证据严格分级：仅当目标所有操作归属同一有效帧且路径有效才 L1 自动跳帧选骨并滚至对应行（无有效行按「通道→分组→大纲/属性→已删除」优雅降级且不清摄影师筛选，聚焦标记与可删除 `selectedKeys` 分离防 `X` 误删）；混杂全局写/`animation.clear`/已删镜/截断/多帧严格 L2 保帧并提供可选有效帧 chips；`environment`/`render`/`timeline` 严格 L3 保留当前物件选区与模式（`objects` 层级条目与未知单元不误定位）；③ 点击「对比改前画面」经统一预览仲裁器安全加载 `revisions[0] - 1`（乱序历史预览 H / 并发对比 / 定位 / 恢复互不覆盖，整场恢复确认严格绑定打开时普通历史版），在**冻结的有效同机位、同一帧（播放态自动停于点击当帧）、同一 `mutedChannels` 口径下只读对比并保留当前姿态/面编辑模式、选区与 U6 多帧草稿池**，顶部展示无整场恢复按钮的改前横幅，按钮或非输入区 `Esc` 一键切回，初始第 1 版禁用并说明原因。
- **AC-4（单飞实时刷新局部恢复、真实单元范围明示与 AC-8 主创作闭环验证）**：WHEN 摄影师在「只改第二镜（暖色逆光 + 抬左臂）」及独立冲突测试场景下执行局部恢复、手工改值/改关键帧/草稿暂存、多批 409 局部撤销、关场景重开、续问及单镜导出 THEN ① 「恢复这一处」按真实 `change + target + restore.units + from_revision` 直观说明影响（移除新增物 / 加回删除物 / 恢复完整内容单元含其他姿态动画 / `objects` 层级不可恢复），撤回抬臂后经单次 `session.invalidate()` 即时刷新视口并退出该轮对比、逆光与第一/三镜不变；② 单飞 + `pendingReload` + 代次守卫保证已落修订的手改、Dope Sheet 增删移改关键帧或另一轮助手写入自动将冲突项标为不可恢复（绝不覆盖后续工作，本地未落修订草稿不误报冲突，旧 GET 晚返回不盖回已恢复态，重挂载/重开场景保留 `已恢复` 识别）；③ 独立续问场景实证跨画布/场景同一对话（Legacy #04）、出站 `scene_context.document_id`、正文 `scene_ref` 与后端真实 `changes_since_last_write` 基线摘要（Legacy #05）；④ 自动化 E2E 完整跑通 AC-8 主创作闭环，同时单列 Epic 级终验清点（真实后端导出与 Owner 无提示首用走查留待子项 4 集成后执行 `lti epic verify`）。

## Impact

- **前端模式联动与面板（新增与改造）**：
  - 新增 `frontend/src/creative-scene/pose/euler.ts`（四元数 ↔ 相对静止姿态 XYZ 欧拉角纯换算、完整内部精度与 1 位小数格式化、骨盆位移 `[-100, 100]` 钳位）
  - 新增 `frontend/src/creative-scene/panels/NPanel.tsx`（按需浮层精调条，不占布局宽、不注册吞键 `menu`，适配三模式与空选区，共享模型复用分叉确认）
  - 改造 `frontend/src/creative-scene/pose/live.ts`（引入预览所有者 `owner` 令牌，防止多入口互清 `livePose`）
  - 改造 `frontend/src/creative-scene/panels/Properties.tsx`（`NumberField` 支持编辑会话上下文绑定，防 300ms 延迟/卸载冲刷错写到新帧或新骨骼）
  - 改造 `frontend/src/creative-scene/panels/MaterialSlots.tsx`（抽取/共享共用模型面分配「只改这个 / 所有实例」分叉确认流程，供右键菜单与 `N-Panel` 复用）
  - 改造 `frontend/src/creative-scene/panels/HistoryPanel.tsx`（上移 `readRevision` 至 `SceneEditor` 统一预览仲裁器，消除历史与对比竞态）
  - 改造 `frontend/src/creative-scene/panels/Toolbar.tsx`（三模式动态 T-Panel 工具与高频动作、`ToolbarOverflow` 复用 `preceding` 同步当前模式、按实际骨架能力精确禁用）
  - 改造 `frontend/src/creative-scene/panels/MenuBar.tsx`（三模式动态视口 Header 菜单与 `< 760px` 紧凑折叠）
  - 改造 `frontend/src/creative-scene/panels/StatusBar.tsx`（三模式语义徽章：物体 `.cc-scene-mode-object` 共用胶囊基础样式 + 姿态/面编辑着色 `.cc-scene-mode[data-mode]`）
  - 改造 `frontend/src/creative-scene/panels/ShortcutSheet.tsx`（补齐 `姿态模式` 分组）
  - 改造 `frontend/src/creative-scene/pose/PosePanel.tsx`（可编辑相对静止姿态 XYZ 欧拉角 & 骨盆位移 + `owner` 隔离 `livePose` + 上下文安全编辑会话 + 内联 `KeyDiamond` + 高频姿态动作条 + 真实骨架能力护栏 + 「替换模型…」入口）
  - 改造 `frontend/src/creative-scene/input/keymap.ts`（`KeyN` → `toggle-npanel`、`select-invert` 扩展至 `pose`、补充姿态 IK 手势说明与 `N-Panel` 单层 `Esc` 分支）
  - 改造 `frontend/src/creative-scene/Viewport.tsx`（按显式优先级表支持 `poseTool` / `faceTool`、解锁姿态与面编辑右键菜单、支持改前对比 `CompareViewLock` 冻结视点与投影参数）
- **前端 AI 协作桥接与高亮（新增与改造）**：
  - 新增 `frontend/src/creative-scene/agentBridge.ts`（无 three.js 依赖、带 `instanceID` 隔离的 vanilla Zustand 桥接存储，收口 Epic 未决项 #3）
  - 扩展 `frontend/src/creative-scene/agentActivity.ts`（新增 `revisionUnits` / `highlightedUnits` / `editedGlobalUnits` 追踪全局单元 60s 变动，覆盖 `edit()` 与 `writeKeys()`）
  - 扩展 `frontend/src/creative-canvas/editor/agentScene.ts`（分离文档发现 / 权威条目 / 逐操作证据聚合，支持前台与后台 `write_model`、`revert_run`、截断结果容错、严谨 L1/L2/L3 判定、真实单元拼写 `restoreScopeText` 与跨重挂载已恢复修订记录）
  - 改造 `frontend/src/creative-canvas/editor/AgentScene.tsx` & `agent.css`（跟踪任务终态与 `task.revision` 重取证、单飞 + `pendingReload` + 代次刷新、可点击分级定位、可选有效帧 chips、可见恢复范围说明与 tooltip、改前对比切换、恢复后经 `session.invalidate()` 同步不三重拉取）
  - 扩展 `frontend/src/creative-scene/state/sceneStore.ts`（`MenuKind` 增 `'pose' | 'face'`、`Preview` 增 `compare: { runID, viewLock }`、新增 `poseTool` / `faceTool` / `npanelOpen` / `dopeFocus` / `outlinerFocus`）
  - 扩展 `frontend/src/creative-scene/panels/Outliner.tsx` & `timeline/TimelinePanel.tsx`（Outliner 琥珀高亮与滚动聚焦、Dope Sheet 区分单元分组 vs 精确通道高亮、优雅降级聚焦且与 `selectedKeys` 隔离）
  - 改造 `frontend/src/creative-scene/SceneEditor.tsx` & `scene.css`（编排三模式与 `N-Panel`、统一历史/对比预览仲裁与 `confirmRestoreRevision` 绑定、对比态保留姿态/面编辑与草稿池、单层 `Esc` 含非输入区退出对比、属性图标轨琥珀点、同步 `previousSelection` 防自动切页签覆盖、移除「切换侧栏」旧 `N` 提示、零 `backdrop-filter` 暗房样式）
- **后端 / OpenAPI / 共享契约**：零改动。
- **Living Spec**：更新 `.lti/specs/creative/scene/spec.md` 的 `本轮改动清单与撤回`、`姿态模式` 与 `面编辑与面级材质分配` 章节。
- **测试与 E2E 回归适配**：
  - 新增纯逻辑单测 `frontend/scripts/creative-scene-mode-context-ux.test.ts`；
  - 复核并适配 `frontend/scripts/creative-scene.e2e.mjs` 全部 `KeyN` 使用点（第 1553、1560 与 2218 行）对齐浮层 `N-Panel` 并补充验证「切换侧栏」按钮；
  - 新增仓库内可独立复跑的真实 Chromium E2E `frontend/scripts/creative-scene-mode-context-ux.e2e.mjs`（覆盖 AC-1 至 AC-4、SSE vs 重载同形取证、乱序异步控制、三路骨骼提交/撤销矩阵、独立冲突与真实 `changes_since_last_write` 续问、四档几何与真实 DOM 命中及 AC-8 主创作闭环）。

## Risk Notes

- **证据过度升级与后台烘焙晚完成风险（`broad-impact`）**：前台 `write_model` 返回 `written_revision`、后台 `write_model` 先返 `{task_handle, state:"running"}` 后随任务更新、`revert_run` 藏在 `edit_scene` 内、超长输出会被截断为 `{preview}`，且扁平合并帧引用会把全局写/清通道/已删镜误升 L1。缓解措施：严格以 `GET /run-changes` 为条目真相；逐操作保留 `(scope, frameRef, path/bone)` 绑定，仅当全部相关操作落于同一有效帧且路径有效时才自动跳帧；`SceneRunChanges` 监听 `block.state` 与 `task.revision` 变动并重取证。
- **历史预览、对比加载与整场恢复竞态及模式踢出风险（`broad-impact`）**：`HistoryPanel` 独立 `readRevision` 无取消控制会覆盖对比并清选区，原有 `u.preview` 会强退 `poseMode`/`faceEdit` 且 `CameraViewRig` 读改前快照会弹出机位。缓解措施：编辑器统一预览请求仲裁器（实例 + 序号 + `AbortController`）与 `confirmRestoreRevision` 绑定；对比态保留 `poseMode`/`faceEdit`/选区/草稿并冻结进入时视点与投影参数（`CompareViewLock`）。
- **骨骼数值 300ms 延迟冲刷错帧与多入口 `livePose` 踩踏风险（`broad-impact`）**：`NumberField` 卸载/延迟冲刷若读取当前 `ui.frame` 会错写到切换后的帧或骨骼，且无 `owner` 的 `livePose` 会被另一面板误清。缓解措施：为编辑会话绑定不可变目标上下文，切上下文前安全结算或取消；为 `livePose` 增加 `owner` 令牌；按草稿/基础值/自动键三路分别验收网络写入与撤销步数。
- **`N` 键迁移、32 槽共享菜单与 `Esc` 焦点跨区风险（`broad-impact`）**：`creative-scene.e2e.mjs` 存在多处 `KeyN` 用例（1553/1560/2218），共享模型 32 槽展开两项会溢出视口，右侧助手卡片进入对比后焦点不在编辑器根。缓解措施：全量适配 `KeyN` 用例并移除「切换侧栏」旧 `N` 提示；共享槽先选槽再走既有分叉确认；`N-Panel` 不注册为吞键 `menu`，定义跨区单层 `Esc` 消费顺序并保护助手输入框。
