# Roadmap

## 子项

串行推进（`policy: serial`）：前一项结案并合回 `develop` 之后，下一项才进入实施；可提前准备下一项的设计规格。本 Epic 整体排在 `scene-pose-system` 子项 5（`scene-pose-library`）之前交付，使姿态架直接长在新底部工作区底座上。

顺序原则：**先定底层时间线数据与求值契约 → 再换工作区外壳与属性分类体系 → 再交付摄影表与实时播放闭环 → 最后补齐三模式上下文联动与 AI 改动感知**。每个子项交付后，编辑器都处于完整可用、可独立验收的状态，不留半成品断层。

| # | 子项 ID（暂定） | 本批成立的场景 | 消除的不确定性 | 依赖 | 交付契约 |
|---|---|---|---|---|---|
| 1 | `scene-timeline-foundation` | 解除服务端 P8 强校验，允许在任意帧自由插入/移动/删除关键帧；定案并落地「只改当前分镜（分镜隔离不变量）」与「自由过渡」双作用域；支持 5 档三次缓动插值（`constant`/`linear`/`ease_in`/`ease_out`/`ease_in_out`）；灯光 5 通道（强度/颜色/距离/光锥角/柔化）与场景级世界环境/曝光 11 通道（太阳高度与方位/物理天空 `local_time`/环境光/雾/曝光）均可打帧、求值、参与渲染指纹与 `restore_units` 按单元隔离恢复；`timeline.range` 持久化播放区间；助手 `read_scene` / `edit_scene` 移除 P8 阻塞、支持分镜隔离写入灯光与环境/曝光通道及自由帧过渡；`run_changes` 补齐 `timeline` 单元名 | Go 与 TS 两端在 5 档缓动、sRGB 颜色插值、物理天空 `local_time` 分钟插值与 `fog` 交叉兜底上的严格一致性（共用 `keyframe_eval.json`）；「只改镜头 2」后镜头 1 与 3 的求值与渲染指纹严格不变；灯光/天空/雾切换类型与同批 `animation.clear` 的并发及撤销体验；全场景 20000 关键帧与 512 KiB 快照边界 | 无 | `patterns: MODIFY 关键帧求值`、`data: MODIFY 场景时间线`、`api: MODIFY 场景时间线命令` |
| 2 | `scene-workspace-shell` | 编辑器整体升级为 AI-Native × Blender 工作区外壳与画布 v6 暗房视觉（坚持优化继承而非推翻重写）：分离应用顶栏与 3D 视口 Header；左侧可调宽/折叠大纲（三区拖放/编组拆组/锁定/重命名）+ `36px` 竖排图标 7 页签属性栏，按 [design.md](design.md) §7 完整承接全部旧版专业面板（渲染设置[自定义引擎下拉/物理曝光与 EV 参考/GI 追踪状态]、输出与导出[三阶段 `ExportDialog` 与单镜勾选]、世界环境[GeoNames 城市搜索/日出月相历法/夜空/空气透视]、物件属性、物件数据[相机光学与对焦/面光源等效 `cd` 与 8 阴影上限/体积对数密度/代码模型 `ModelParams` 与默认分叉/内置素体互换与「替换模型…」/导入模型信息/「存入资产库…」]、骨骼姿态、独立材质面板[21 参数 Principled BSDF + 程序化转原理化 + 内置贴图材质 + 6 通道 PBR 与三源 `ImagePicker`/画布选图 + 跨物件/跨场景复制与存为资产 + 面编辑指定]）；全站零原生 `<select>` 且继承 `NumberField` 卸载冲刷/`merge` 键与焦点回流；`CodePanel` 与 `HistoryPanel` 落位编辑器内互斥临时抽屉与右侧 `.cc-agent-panel` 共存；保留顶栏独立 `ScreenshotDialog`、`ConflictPrompt`、`FirstRunHint`、`ShortcutSheet`、`CameraFrame` 景深/辅助线、`AxisGizmo`、`LeaveGuard`、选区进入助手正文待选引用（`01–04`）与个人撤销作者归属（`06`）；底部可调高/折叠工作区承接时间线挂点 + 宽幅资产浏览器（`setDragImage` 1×1 透明图消除遮挡，模型虚影四向吸附 + 材质拖放至视口物件/槽位 + `ImportModelDialog`/`RigMapping` + 保持挂载不丢筛选选区）+「姿态架」预留页签；实现 `1440 / 1200–1439 / <1200` 三档自适应（视口 `≥ 520px`）与状态栏可点击三档导航切换器 | 新外壳在 `1440×900`、`1280×800`、`1024×768` 及右侧 AI 助手 / 内部临时抽屉（`CodePanel`/`HistoryPanel`）展开时的构图视野与让位手感；首次使用者对 7 个竖排图标的辨识度（AC-8 首用任务）；21 参数 Principled BSDF + 6 通道贴图 + 物理天空历法在真实数据下的流畅度；`setDragImage` 透明图替换在 Chrome/Safari 下与 R3F `<GhostModel>` 及材质拖放的兼容性；[legacy-interactions.md](discovery/legacy-interactions.md) 项 `01–04`、`06`、`08–14`、`16–19`、`21–29` 零退化（走查场景 1、2 前半、3 前半、4） | 1 | 无（仅更新 `creative/scene` Living Spec） |
| 3 | `scene-dope-sheet-playback` | 底部时间线升级为完整「汇总 / 摄影表（Dope Sheet）」编辑器与**零丢稿实时播放**预览：左侧可折叠通道树（场景级世界环境/曝光 + 各物件变换/可见性/相机/灯光/骨骼姿态，支持仅看选中、搜索筛选、通道静音/清除）；右侧自适应标尺 + 独立分镜标记行 + 关键帧菱形轨道；支持点选/Shift 加选/框选/拖动改帧/`G` 挪帧/`Shift+D` 复制/`X` 删除/`T` 切 5 档插值；保留既有「新建分镜继承机位 / 复制分镜 / 只在当前分镜显示 / 导出前未记草稿选择（对接多帧草稿池）」；支持 `Space` 按 `timeline.fps`（默认 24fps）在 `Start..End` 区间实时循环播放与「随分镜切相机」（同时严格保证 `modal` 模态变换中 `Space` 确认优先于播放、输入框获焦不触发）；**按播放或切帧时自动暂存未记录手工草稿至多帧草稿池，回帧或点状态栏还原 100% 无损恢复**；支持触控板双指自然滚动与双指捏合缩放时间轴；分镜联动关键帧开关 + 温和的插值分镜提示点；中窄屏传输栏次要控件自动收纳进溢出菜单 | 24fps 实时播放驱动场景求值、蒙皮骨骼更新与 `realtime_gi` 交互期降级/停帧收敛的真实帧率与稳定性；未记录草稿暂存/还原在跨帧双属性交替编辑下的清晰度；多通道大量关键帧渲染与框选拖动性能；触控板双指捏合在 Chrome/Safari 下与视口缩放互不干扰；[legacy-interactions.md](discovery/legacy-interactions.md) 项 `11`、`12`（含 `modal Space` 优先级）、`20`、`29`（`Esc` 退栈）零退化 | 2 | 无（仅更新 `creative/scene` Living Spec） |
| 4 | `scene-mode-context-ux` | 物体 / 面编辑 / 姿态三模式全链路上下文联动：最左可折叠 T-Panel 随模式切换工具集与高频快捷操作；视口 Header 菜单、视口右键菜单与状态栏 100% 同步；按需呼出的浮层 N-Panel（`N` 键）；骨骼姿态属性页签升级为完整可编辑数值面板（选中骨骼欧拉角 XYZ 拖拽微调 + 骨盆位移 + 内联打帧菱形 + IK/FK 与复制/镜像/清除），完整保留视口 Auto-IK 直接拖手、`I` 自动带 IK 链与非人形基础编辑；`ShortcutSheet` 补齐「姿态模式」组；接入既有 `AgentActivity`（保留 60s 提示淡出与烘焙占位/描边，新增全局单元高亮）与画布 `SceneRunChanges`（`GET /run-changes`），落地**分级定位降级**（精确通道+唯一帧跳帧、多帧仅定位物件不盲猜帧、全局设置保留当前选区不变）、**同机位「切换对比改前」**（复用历史修订预览 `revisions[0]-1`）以及保留既有「恢复这一处 / 撤销本轮 / 后续手改与多轮冲突保护」与助手续接后续决定闭环 | 三模式切换与既有快捷键上下文栈（`keymap.ts`）零冲突；骨骼面板欧拉角 XYZ 编辑与标准人形四元数 / 局部约束的换算手感；[legacy-interactions.md](discovery/legacy-interactions.md) 项 `03–05`、`07`、`14–15`、`24`、`28` 零退化（走查场景 2、3）；AC-8 贯穿式主创作任务（只改第二镜 → 对比改前改后 → 保留灯光撤回抬臂 → 手工微调播放不丢稿 → 仅导第二镜核对一三镜不变）端到端验收通过 | 3 | 无（仅更新 `creative/scene` Living Spec） |

### 跨 Epic 的依赖与协调

- **`scene-pose-system`（active，已完成子项 1–4）**：本 Epic 排在其子项 5（`scene-pose-library`）之前实施。子项 2 在底部工作区预留「姿态架」页签与挂载契约，子项 4 完成三模式与可编辑姿态面板后，`scene-pose-library` 直接以「拖拽到具体物件（校验骨骼兼容性）+ 带搜索的目标物件选框」双入口方式接入，不再修改旧侧栏或旧时间线。
- **`scene-traced-lighting`（active）**：持有未交付的 `architecture: 场景模块`。本 Epic 不修改该契约，避免跨 Epic 契约冲突。
- **`scene-agent-modeling`（active）**：持有未交付的 `data: 模型检查报告` 与 `api: 助手场景工具的输入与写入结果`。本 Epic 不修改这两个契约；时间线命令与助手时间线语义的演进留在 `api: 场景时间线命令` 与 `data: 场景时间线` 中，如两端触及 `creativeagent/scene_tools.go` 描述文本则按串行合入顺序解决合并。
- **交互原型参考边界与旧交互零退化边界**：[docs/prototypes/scene-editor-ux/v1/](../../../docs/prototypes/scene-editor-ux/v1/) 为视觉与交互参考，子项 2 / 3 / 4 开发与验收期间允许按真实 3D 体验与 Owner 反馈微调局部布局、文案与控件细节，无需反向同步原型或修订 Epic 基线（除非触及共享契约或核心不变量）；同时**静态原型对撤销归属、历史抽屉与助手选区引用的简化不得照搬到生产实现**，所有子项必须对照 [discovery/legacy-interactions.md](discovery/legacy-interactions.md)（29 项 + 4 条迁移走查场景）确保既有高价值交互零退化。

### 验收责任

- 每个子项按自己的 `proposal.md` 独立技术校验并由 Owner 人工验收后结案、合回 `develop`。
- 子项 2 的暗房视觉质感/面板密度/触控板与资产拖拽手感及旧版交互迁移走查（场景 1、2 前半、3 前半、4）、子项 3 的 Dope Sheet 操控与实时播放流畅度、子项 4 的模式联动与 AI 改动定位体验（场景 2、3 完整闭环），**均由 Owner 在真实浏览器中实操确认**。
- 全部 4 个子项结案并集成后，按本 Epic [proposal.md](proposal.md) 的 AC-1 至 AC-8（含主创作闭环任务、首用任务及 [discovery/legacy-interactions.md](discovery/legacy-interactions.md) 29 项旧交互基线）执行整体验收并由 Owner 最终接受。

### 远期（不在本 Epic）

- 手调贝塞尔控制柄与独立曲线编辑器（Graph Editor，`interp = "bezier"`）。
- 视频编码导出。
- 材质参数动画通道。
- Blender 式任意着色器节点图编辑器（Shader Node Graph：后端图存储 + 节点画布 + TSL/WGSL 动态着色器编译，另立独立 Epic）。
