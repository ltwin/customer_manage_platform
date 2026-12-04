# Roadmap

## 子项

串行推进（policy: serial）：前一项结案并合回 develop 之后，下一项才进入实施；可以提前准备设计。顺序原则：先交付不依赖骨骼的时间线，让分镜模型最先定型；再依次打通导入、蒙皮、姿态编辑和复用，最后交给助手。

| # | 子项 ID（暂定） | 本批成立的场景 | 消除的不确定性 | 依赖 | 交付契约 |
|---|---|---|---|---|---|
| 1 | `scene-timeline-shots` | 一个场景可以建多个分镜标记（帧号 + 绑定的摄像机 + 名称）；物件的位置、旋转、缩放、可见性，以及摄像机的焦距、画幅、景深、光圈、对焦和曝光都能打关键帧；底部时间线面板，切分镜就是跳到那一帧并切到它的摄像机；新建或复制分镜时，为已有动画的属性在新的一帧补关键帧；按分镜导出、按分镜判断过时；助手可以按分镜读、写、回看和导出 | 关键帧求值在 Go 与 TS 两端完全一致（共用测试向量）；「分镜帧必有关键帧」在首次创建通道、新建、挪动、删除分镜和添加只属于当前分镜的物件时都写得全（验收覆盖「先建镜头、后加动画」和「后加入人片」）；按分镜判断过时不误报；快照大小在 512 KiB 以内能容下分镜数据；编辑语义（改基础值还是这一帧的关键帧）是否顺手 | 无 | `glossary: ADD 分镜`、`glossary: ADD 关键帧通道`、`patterns: ADD 关键帧求值`、`data: ADD 场景时间线`、`api: ADD 场景时间线命令`、`api: MODIFY 导出分镜`、`data: MODIFY 导出图来源`、`architecture: MODIFY 场景模块` |
| 2 | `scene-glb-import` | 账号导入带贴图的静态 GLB：浏览器解析 GLB（含 Draco、meshopt 压缩），把图片拆成账号的图片内容，把 glTF 材质换算成槽位分配（`principled@1` + 贴图，补自发光贴图和顶点色）；服务端分别校验 GLB 和图片；导入结果进资产库，可以放进场景 | 现有贴图字段覆盖不到的 glTF 用法（自发光贴图、第二套 UV、单张贴图的变换、顶点色）逐项定为补字段、换算或忽略；单场景 64 张图片的上限是否够用；导入后的画面与 Blender 是否一致 | 1（只是串行顺序，技术上不依赖） | `data: MODIFY 场景文档`（`maps.emissive`、`vertex_color`）、`data: MODIFY 模型内容`、`data: MODIFY 模型资产`、`api: ADD 导入模型到资产库`（修订 v3） |
| 3 | `scene-skinned-humanoid` | **起草前先做两项穿刺**（已完成，结论见子项 3 的 `discovery/research/`，修订 v6 采纳）：① 跨角色换算：用 A/T 姿势不同、含辅助骨、比例和局部轴约定不同的资产，做抬臂、屈肘、回头、镜像，定下标准坐标系、旋转组合规则和不支持的骨架边界；② 拖动时追踪层的更新方式：refit 跟随还是暂时剔除，在贴墙、镜面、自遮挡场景下比较。之后：蒙皮 GLB（静态子集 + 蒙皮子集）通过校验并按姿态渲染：视口、材质预览、最终渲染、实时 GI、包围盒和导出；导入时自动识别 VRM 和 Mixamo 的骨骼命名，映射到标准人形骨骼，识别不了时手动指定；平台内置资产目录上线，内置男、女两个素体，所有账号可见、只读 | 跨角色换算的方向与关节运动是否正确（穿刺①，接触点偏差另算）；拖动时几何正确、松手后光照收敛（穿刺②）；蒙皮网格与「合并 part」、GI 加速结构缓存的配合；姿态变化后 GI 重新收敛的耗时；标准骨骼是否带手指；骨骼数和每顶点影响数的预算 | 2 | 修订 v6：`patterns: ADD 标准人形骨骼`、`glossary: ADD 素体`、`glossary: ADD 标准人形骨骼`、`data: ADD 内置模型库`、`api: ADD 读取内置模型文件`、`data: MODIFY 模型内容`、`data: MODIFY 场景文档`、`data: MODIFY 模型资产`、`api: MODIFY 导入模型到资产库`、`api: MODIFY 场景模型命令`、`data: MODIFY 内置贴图库`、`api: MODIFY 读取内置贴图` |
| 4 | `scene-pose-mode` | 姿态模式（Tab 打开模式轮盘进入，修订 v9；Blender 的 Ctrl+Tab 会被浏览器拦截）：选中骨骼后 R 旋转（可锁轴）、四肢 IK 拖动、复制姿态与镜像粘贴、Alt+R / Alt+G 清除；骨骼通道打关键帧，切分镜时姿态跟着变；拖动时直接画蒙皮网格，松手后更新加速结构 | 拖动时与松手后的画面等价；一个场景里几个角色、十几个分镜时快照的大小 | 3 | 修订 v9：`glossary: ADD 姿态`、`data: MODIFY 场景时间线`（骨骼通道）、`api: MODIFY 场景时间线命令`（`pose` 字段与兼容检查）、`data: MODIFY 场景文档`（基础姿态）；修订 v11：`api: MODIFY 场景模型命令`（换模型的 `drop_incompatible_pose`）；修订 v12：`patterns: MODIFY 标准人形骨骼`（场景姿态相对静止姿势、r_b） |
| 5 | `scene-pose-library` | 姿态资产存进资产库（缩略图用当前视口/摄像机白模渲染，支持多版本替换/增删骨骼/重绘缩略图）；挂载于底部工作区「姿态架」页签：姿态模式下单击/方向键套用（仅改选中骨骼或全收录骨骼）、左右拖动按比例混合、Tab 对比、Ctrl/Alt 镜像混合、E 外推、Esc/右键取消；非姿态模式下拖到视口/大纲物件应用（即时提示兼容性）或搜索目标物件选框显性指定；跨角色按标准空间 `q_b` 与腿长比例换算；内置姿态随 `poses.json` 清单内嵌发布（提供入门样例并支持 owner 自制扩充） | 跨体型套用（含手指与骨盆位移缩放）后的观感；姿态资产的分组、标签与内置品类筛选够不够用 | 4 | 修订 v14：`data: ADD 姿态资产`、`data: ADD 内置姿态库`、`data: MODIFY 内置贴图库`、`api: ADD 姿态存入资产库`、`api: ADD 姿态存新版本`、`patterns: MODIFY 标准人形骨骼` |
| 6 | `scene-agent-posing` | 助手按角色描述选素体（判断不出性别时先在对话里问创作者）；优先查内置与个人姿态库参考；基于最新解耦基线（`frame` + `preserve_frames`）经独立高层工具 `pose_character@1`（前端 `solve_pose` 客户端任务）按自然垂臂 0° 关节语义角度（带生理活动范围与手腕防捏起保护）、高层手指手势、头部 `look_at` 与四肢 IK（对准世界坐标/物件/`anchor:<id>` 挂点）摆出姿态，同时完整保留 `edit_scene` 底层 `pose` 编辑能力；`read_scene` 暴露 `model.rig` 与 `model.anchors`；配内置 `scene-posing` Skill，按分镜/帧搭镜头并用 `render_view` 回看自检 | **助手摆姿态的质量**：真实模型（含内置女/男素体与 A 姿势导入角色）上的样例，每例至少跑两次，由 owner 判断 | 5 | 修订 v15–v16：`patterns: ADD 人形关节语义与手势映射`、`api: ADD 助手角色摆姿工具` |

### 跨 Epic 的依赖与协调

- **`cg-composite`（proposed）**：走 A 路线（owner 2026-11-05）。它的 CG-23 改为用可见性关键帧控制人片在哪些分镜出现，CG-30 改为按分镜导出合成图层，两者都在本 Epic 子项 1 结案之后实施。它的 proposal 需要同步修订，由 owner 批准。
- **半合成的原片背景（`cg-composite` CG-24）**：现在的写法是一台摄像机挂一张原片。本 Epic 允许多个分镜共用一台摄像机，同一机位拍的两张原片因此会串用。需要在 `cg-composite` K2 起草前定下规则（Epic design 未决事项）。保证的目标是：一个分镜里的人片、原片背景和导出尺寸来自同一镜的素材。
- **`scene-editor-3d` 的子项 `scene-hdri`（draft）**：它引用 `data: 场景文档`，本 Epic 子项 2 修改这一节（材质贴图加 `emissive`）。两边按串行合入，后开工的一方在先合入的契约正文上修订，不整节覆盖对方的改动。
- **`creative-mcp-server` 的子项 `mcp-write-generate`（draft）**：它负责修改 `data: 场景客户端任务`。本 Epic 不改那一节，子项 1 的分镜字段写在 `data: 场景时间线` 里，子项 6 新增客户端任务 `kind = "solve_pose"` 的 `request` / `complete` / `result` 协议写在 `api: 助手角色摆姿工具` 里。两边都会动 `creative_scene_jobs`（含 `kind` CHECK、`creative_agent_tool_tasks.tool_key` 迁移与完成接口）实现，按串行顺序合入，后开工的一方在先合入的代码与契约上增量合并。
- **`scene-agent-modeling`（active）**：它负责修改 `api: 助手场景工具的输入与写入结果`。本 Epic 不覆盖那一节，子项 6 对 `read_scene` 的增量暴露（`model.rig` 与 `model.anchors`）与新工具 `pose_character@1` 定义在 `api: 助手角色摆姿工具` 里；两边修改 `creativescene/agent.go` 与 `creativeagent/scene_tools.go` 时按串行顺序合入。
- **已合入的独立演进（`scene-editor-ux-redesign`、`scene-shot-keyframe-decoupling`）**：分镜已解耦为纯书签（允许同帧多机位、不改写关键帧），助手读写已升级为 `read_scene(frame)` 与 `edit_scene(frame, preserve_frames)`。子项 6 直接承接现行契约，不回退到旧版 `shot` 参数或 P8。
- **发布规划 `cosplay-pipeline`**：CP-12 依赖子项 1，CP-17 依赖子项 2–3，CP-18 依赖子项 4–6。Q12（策划镜头与分镜标记怎么对应）由策划侧决定；子项 1 只需提供有固定 ID 的标记，一个策划镜头可以引用一个主标记和几个备选标记。

### 验收责任

- 每个子项按自己的 proposal 验收，由 owner 接受后结案。
- 子项 1 的编辑语义、子项 5 的跨体型观感、子项 6 的助手摆姿态质量，**只能由 owner 判断**。
- Epic 整体验收按 proposal 的 A1–A8，在子项 6 结案后进行。

### 远期（不在本 Epic）

- 编辑器内的自动绑定与权重绘制（下一期）。
- 动画播放、贝塞尔插值、曲线编辑器、视频导出；灯光、天空、雾等场景属性的关键帧。
- 形态键（表情、修正形态键）。
- 从参考照片估计姿态（发布规划 CP-19）。
