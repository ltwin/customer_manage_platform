# Epic: scene-simulation-system — 3D 编辑器统一模拟系统（刚体、粒子、布料、柔体、流体与烟雾）

> 2026-12-16 修订稿，遵循[3D 引擎全局规范 ADR-009](../../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md)。已批准版本与交付记录保留原状。

永久需求文档：本 Epic 的目标、边界和交付计划。整体方案见 `design.md`，目标契约见 `contracts.md`。项目 `.lti/contracts/` 记录当前已交付事实。技术选型与开源引擎评估见 `discovery/research/threejs-particle-fluids-eval.md`；既有的粒子专项探索与时间线演进调研沿用自 `.lti/features/2026-11-17-scene-particle-system/discovery/`。

本 Epic **承接已被取代的 `scene-particle-system`**（`2026-11-17`，`superseded` 状态，0 个子项开工），依托已合入的 `scene-shot-keyframe-decoupling` 独立时间线与连续播放底座，为 3D 编辑器建立一套与 Blender 体验对齐、原生面向 AI 助手协作的统一多物理模拟与多帧序列缓存体系。

## 目标

摄影师与 AI 助手在 3D 场景编辑器中进行复杂布景、动态瞬间捕捉与连续动画预演时，仅靠手工关键帧摆位与静态几何存在四类硬瓶颈：大量道具难以自然落地堆叠不穿模；雨雪、浮尘、火星、玻璃碎片与飞剑难以在多机位间保持真实空间穿插与物理景深散景；桌布、窗帘、丝绸与软质道具缺乏自然垂坠和挤压形变；泼水、倒饮料、液态金属与升腾烟雾无法产生物理可信的形态与光影。

本 Epic 全部完成后，摄影师与 AI 助手（内置助手；外部 MCP 助手在 `creative-mcp-server` C2 合入后无缝启用）在 3D 编辑器中可以：

1. **像 Blender 一样管理多帧序列模拟缓存与连续播放**：
   - 在时间线上设定模拟起止帧区间，一键烘焙连续多帧物理动画，支持按空格流畅播放、任意帧拖拽回放、同机位多帧分镜准确导出；
   - 任何影响物理结果的上游改动（修改物理参数、移动/增删碰撞体或其祖先分组、改动关键帧动画或角色骨骼姿态、调整力场）通过服务端权威物理输入指纹自动令对应缓存进入「已失效（`stale`）」状态，并在时间线缓存条清晰提示；调整纯外观属性（灯光、相机、材质色、粒子颜色）不导致缓存失效；
   - 缓存体归档为服务端不可变对象存储修订（经浏览器有界本地缓存与单段 Range 加速随机读帧），跨标签页、跨设备、离屏导出、AI `render_view` 与 WebGL2 兼容设备均可按同一归档确定性回放几何与导出。
2. **具备精确刚体物理模拟能力**：
   - 为任意基础体或模型实例挂接刚体组件（主动动态 Active、被动静态 Passive、运动学 Kinematic），支持盒/球/胶囊/凸包/静态三角网格碰撞形体、质量/弹性/摩擦/阻尼与局部力场（风、湍流、漩涡、吸引）；
   - 实现道具自然重力落位、防穿模堆叠、倾倒碰撞与运动物体撞击，并支持将有效刚体缓存经误差约简后一键烘焙为普通关键帧通道。
3. **具备开箱即用的通用 VFX 粒子系统与粒子资产库**：
   - 一键放入 **灰尘悬浮、玻璃碎片、火焰火花、下雨、下雪、花瓣飘落、梦幻光斑、羽毛/落叶** 8 大内置预设，兼顾持续型自动预热、爆发型子弹时间定格、运动发射源拖尾与完整时间线连续播放；
   - 支持薄片/丝带（快门拉伸 + 前景解析式物理景深散景 Bokeh，避免与全屏 DOF 双重虚化 + 透明背景无黑边预乘）与 3D 实体几何/自定义多材质槽模型实例（漫天飞剑、金币）；支持从动画中蒙皮角色按帧求值后的表面发射及与场景网格/刚体做真实碰撞；调好的粒子配置可存入个人资产库跨场景复用。
4. **具备布料、柔体、液体与动态烟雾模拟及多场耦合**：
   - 基于源码级移植的 WebGPU XPBD 统一粒子物理核（借鉴 MIT 协议 `threejs-particle-fluids`），支持桌布/窗帘/丝绸等布料垂坠风吹、果冻/靠垫等柔体形变、水/蜂蜜/液态金属液体与热浮力动态烟雾，支持单向碰撞与 S6 显式联合烘焙的双向多场耦合；
   - 布料、柔体与液体等值面网格原生融入 `SceneRenderer`（Workbench、阴影、白模与线稿导出；不透明布料/柔体进入 `render/trace/` Realtime GI，透射液体与动态烟雾遵守并演进本地渲染边界），动态烟雾 3D 密度场接入本地 `render/volumes/` 并补齐非均匀密度自阴影近似。
5. **AI Native 全链路可用**：
   - 内置助手与外部 MCP 助手共用领域层 `edit_scene` / `read_scene` 能力，通过摄影/物理直觉预设（如 `rigid_wood@1`、`cloth_silk@1`、`fluid_water@1`、`rain@1`）声明式配置全部模拟物件、组件与力场；
   - 新增统一客户端任务 `bake_simulation`（与 `bake_model` / `render_view` / `export_shots` 同构），助手一键触发浏览器端烘焙并回读**紧凑结构化物理诊断摘要**（聚合统计、稳定帧、最具张力帧、少量异常物件与推荐 `render_view` 模式 `lit`/`clay`），据此精准选帧视觉自检并自动迭代。

## 范围与非目标

- **范围**：
  - **统一模拟世界、Blender 式多帧缓存底座与刚体核心（S1a）**：
    - 场景全局模拟设置 `scene.simulation`、独立力场物件 `kind = "force_field"`、物件刚体组件 `physics.rigid_body`（Active / Passive / Kinematic）与 Rapier3D WASM 刚体求解；
    - 不可变 `simulation_cache` 内容修订、可扩展二进制容器 `SIMC` v1（S1a 仅冻结公共头与刚体定长轨道）、复用现行 `creative_uploads` + worker 静态校验 + `creative_upload_candidates` / `creativestaging` 交接与 `creativemedia/gc.go` 回收、浏览器单持久化本地缓存 + Range 按帧读取；
    - 服务端权威物理输入指纹（仅物理输入，含祖先分组变换；前端编辑期即时标记本地未确认）、独立单域缓存并发单元 `simulation_cache:<domain_key>`、缓存有效性（`valid` / `stale` / `missing`）与运行态正交、时间线默认播放区间纳入模拟范围、单帧求值状态统一贯通离屏归组键 `shotSceneKey` 与服务端渲染指纹。
  - **运动学推撞、刚体转关键帧与 AI `bake_simulation` 闭环（S1b）**：
    - 运动学（Kinematic）刚体动画碰撞推撞、误差约简式「烘焙为普通关键帧」（守住全场景 20,000 键与 512 KiB 快照上限）；
    - `bake_simulation` 客户端任务（含 WebGPU/WASM 能力过滤 `SKIP LOCKED` 认领、10 秒续租、进度回报、输入变化落持久化 `failed(sim_input_changed)`）、`creative_agent_tool_tasks` 登记与触发器更新、紧凑物理摘要（严格 ≤ 32 KiB 远低于 64 KiB 回执上限）及内置助手完整闭环（外部 MCP 在 `creative-mcp-server` C2 合入后无缝启用）。
  - **通用 VFX 粒子系统与粒子资产库（S2–S3）**：
    - 完整承接原 `scene-particle-system` 全部能力：`kind = "particles"` 物件、8 大内置预设、薄片/丝带（快门拉伸 + 前景解析式 Bokeh + 透明背景兼容）与 3D 实体/自定义多槽模型实例、动画期蒙皮角色按帧显式求值表面发射、`three-mesh-bvh` 连续双面网格碰撞、个人 `particle` 资产库（保留现有 `character` 引用角色并遵循 `creativescene → creativelibrary` 依赖方向）；
    - 升级接入 S1a/S1b 统一缓存、场景力场、刚体碰撞与运动发射源拖尾。
  - **WebGPU XPBD 连续介质穿刺、布料与柔体模拟（S4–S5）**：
    - S4 有界技术穿刺（在冻结 S5/S6 载荷与硬件阈值前，实测 4 个高判别力端到端实验：Rapier 浮体×液体双向交换、蒙皮角色驱动薄布、柔体扭转后清空本地缓存仅凭归档重建、同一水烟帧 WebGPU/WebGL2 冷启动导出，并核实 `maxComputeInvocationsPerWorkgroup`、`maxStorageBuffersPerShaderStage: 10` 及实际内核编译运行准入）；
    - S5 交付 WebGPU XPBD 公共核、物件级 `physics.cloth`（先矩形布料与可重复钉点 + 刚体单向碰撞，再扩展导入薄片）与 `physics.softbody`（体素化与 Shape Matching，按 S4 结论确定归档载荷与 WebGL2 离线回放重建方式）。
  - **流体（液体 + 动态烟雾）与多场耦合（S6）**：
    - `kind = "fluid_domain"` 与 `kind = "fluid_source"`，移植 PBF + 黏度 + 表面张力/附着力 + 热浮力动态烟雾（`GasSystem`）；
    - 液体首条路径采用视口、导出、白模、线稿与 WebGL2 **同源等值面网格**（仅当 S4 实测交互帧率不足时再评估补充 `SurfaceField` 视口预览）；
    - 动态烟雾 3D 密度场序列接入本地 `render/volumes/` 并引入非均匀密度沿光自阴影近似；
    - 支持显式开启的**联合烘焙双向耦合组**（刚体浮沉 × 液体 × 布料/柔体共同求解、共享烘焙身份、联同失效与原子提交）。
- **非目标**（显式排除，防止范围蔓延）：
  - **视频编码导出（MP4 / WebM / FFmpeg）**：本 Epic 交付编辑器时间线连续动画播放与任意帧/分镜静态高清导出；视频封装导出由后续独立动画导出 Epic 承接。
  - **角色毛发梳理与地表草地散布系统（Blender Hair / Grooming）**：不在本 Epic 范围。
  - **刚体断裂破碎（Voronoi Fracture / 实时网格切割）**：破碎视觉由 S2 玻璃碎片粒子与预先拆分的刚体模型承担，不做运行期自动网格碎裂算法。
  - **工程级 CFD / 有限元力学仿真**：求解器定位创意视觉与摄影级写实观感，不承诺工业流体/结构力学精度。
  - **VFX 粒子间自碰撞与次级子发射器（Sub-emitter）**：通用 VFX 粒子保持单向消费者，不做粒子间互撞与次级派生。
  - **点/边/面手工绘制布料/粒子权重图（Weight Paint）**：与 `scene-pose-system` 一致，布料钉点通过预设锚点、局部盒区或绑定物件表达。
  - **服务端运行物理/GPU 模拟**：恪守项目架构边界（`.lti/contracts/architecture.md`），全部模拟、缓存烘焙与渲染只在浏览器端执行，服务端只做校验、任务派发、权威指纹与归档绑定。

## 接口约定

本 Epic 全部目标契约在 `contracts.md` 中以独立 `ADD` 条目定义（不覆写 `scene-render-quality`、`creative-mcp-server`、`scene-agent-modeling`、`scene-pose-system` 等活动 Epic 正在持有的 `MODIFY` 条目；共享代码落盘时按 `develop` 最新基线与对应 Epic 契约边界协调合入），由各串行子项通过 `epic bind --deliver` 逐项完整交付：

| 契约条目 | 交付子项 |
|---|---|
| `glossary: ADD 场景模拟世界`、`glossary: ADD 模拟缓存`、`glossary: ADD 力场` | S1a |
| `patterns: ADD 场景多物理模拟与缓存求值`、`architecture: ADD 场景模拟与缓存底座` | S1a |
| `data: ADD 场景模拟世界与刚体配置`、`data: ADD 模拟序列缓存`、`api: ADD 场景模拟配置与缓存命令` | S1a |
| `data: ADD 模拟烘焙客户端任务`、`api: ADD 模拟烘焙任务与转关键帧接口` | S1b |
| `glossary: ADD 粒子发射器`、`patterns: ADD 场景粒子确定性模拟` | S2 |
| `data: ADD 粒子物件`、`data: ADD 内置粒子预设目录`、`data: ADD 粒子实体模型实例`、`api: ADD 场景粒子命令与读写` | S2 |
| `data: ADD 粒子表面发射与网格碰撞`、`architecture: ADD 粒子资产与表面耦合`、`data: ADD 粒子资产`、`api: ADD 粒子存入资产库` | S3 |
| `patterns: ADD WebGPU连续介质求解与缓存回放`、`data: ADD 布料与柔体模拟配置`、`architecture: ADD 连续介质布料与柔体子系统` | S5 |
| `data: ADD 流体与动态烟雾模拟配置`、`architecture: ADD 流体与动态烟雾子系统` | S6 |

既有公共约定沿用：
- 通用文档命令封套（`payload.operations`、`payload.expected`、`CreativeRevision` 十进制字符串）、`Idempotency-Key` 幂等与 `ErrorEnvelope`（`api: 提交文档命令`）；
- `creative_uploads` + worker 校验 + `creative_upload_candidates` / `creativestaging` 暂存交接、媒体票据与单段 Range 读取、`creative_document_content_refs` 按修订全量收集与 GC 回收、以及 ADR-001 账号隔离；
- `patterns: 场景着色写法`（`WebGPURenderer` + `TSL`，禁手写 GLSL/WGSL）、`patterns: 关键帧求值`、`patterns: 场景渲染批次`。

> **与既有草稿 Epic `scene-particle-system` 的关系**：`2026-11-17-scene-particle-system` 处于 `proposed`（未激活、0 子项），其全部目标能力已完整升级并吸收进本 Epic 的 S2–S3。待 owner 审阅并接受本 Epic 规格包后，由 owner 记录取代与激活：
> ```bash
> lti epic supersede scene-particle-system --by <owner> --reason "升级整合为覆盖刚体、粒子、布料、柔体、流体与统一多帧序列缓存的 scene-simulation-system" --successor scene-simulation-system
> lti epic activate scene-simulation-system --by <owner>
> ```

## 验收标准

全部子项完成后由 owner 按自动检查、真实浏览器 E2E 与主观视觉/物理观感组合验收（技术检查通过不等于验收通过）。S5/S6 硬件耗时、缓存编码与分批与续作策略在 S4 穿刺后经 Epic 修订回填。

- **AC-1 Blender 式多帧序列缓存、精准失效、跨设备冷启动回放与多帧导出一致**
  - **WHEN** 创作者在包含模拟域（无关键帧动画）的场景中设置模拟区间 `[0, 120]` 并执行「模拟并缓存」，**THEN** 默认播放区间自动覆盖到 120 帧，时间线缓存条显示 `[0, 120]` 为 `valid`，按空格流畅播放且任意来回拖帧无跳变；清空本地缓存换另一标签页或 WebGL2 设备冷启动打开同一场景，均能从服务端归档直接按帧准确回放几何与导出。
  - **WHEN** 在同一场景使用**同一机位**分别建立第 20 帧与第 80 帧两个分镜、且相机对焦目标为下落中的刚体，执行批量导出并在之后将第 80 帧分镜书签移至第 90 帧，**THEN** 第 20 与第 80 帧导出两张各对应其真实物理状态的画面、画面景深与 `based_on.lens.focus_m` 一致，且移动分镜书签后对应画布导出图准确标为 `stale`。
  - **WHEN** 修改物理参数、移动参与碰撞的物体或其旋转/非均匀缩放父组、或改动关键帧/角色姿态，**THEN** 受影响域缓存立即进入 `stale` 提示重烘；修改无关灯光、相机、外观材质色或粒子外观色，缓存保持 `valid`。连续重烘、清当前绑定、恢复历史修订、彻底删除场景后，历史缓存恢复与 GC 回收均准确无误。

- **AC-2 精确刚体堆叠、运动学推撞与关键帧约简转存**
  - **WHEN** 在场景桌面上方放置 20 个不同形状与尺寸的刚体道具（方块、圆柱、导入道具 GLB，桌面设为 Passive），执行 `0…120` 帧模拟缓存，**THEN** 所有道具受重力下落、碰撞弹跳并自然稳定堆叠在桌面之上，无明显穿模或异常炸飞。
  - **WHEN** 将带关键帧平移的 Kinematic 推板推向刚体堆，**THEN** 刚体堆按真实冲量被推倒散落；执行「烘焙为关键帧」后，经误差约简写入相对父组的局部关键帧通道并守住全场景 20,000 键与 512 KiB 快照上限（超限时原刚体驱动保持不变并给出可操作提示）。

- **AC-3 八大 VFX 粒子预设、光学散景、动画期蒙皮表面发射与粒子资产库**
  - **WHEN** 创作者或助手放入 8 大内置预设，**THEN** 支持第 0 帧即见、时间线连续播放、多机位子弹时间一致、前景解析式散景 Bokeh（在开关全屏 DOF、透明背景与遮挡物边缘下无双重虚化与黑边）及自定义多材质槽 3D 模型实例化。
  - **WHEN** 将火焰火花绑定到**关键帧动画播放中的蒙皮角色**手中长剑（或隐藏发射面），并将单层薄伞或刚体物件加入下雨粒子碰撞列表，**THEN** 火花贴合每一帧真实求值后的剑身表面发射并拉出运动拖尾，薄伞下方无穿模雨丝。
  - **WHEN** 将调好的粒子系统存入个人资产库并放入新场景，随后彻底删除原场景再彻底删除该粒子资产，**THEN** 删除原场景后粒子资产引用的模型与贴图仍可正常加载，且既有角色卡引用不受影响；彻底删除粒子资产后对应孤儿模型与贴图可被媒体 GC 回收。

- **AC-4 布料垂坠风吹与柔体形变**
  - **WHEN** 在桌面上方放置矩形丝绸/棉麻布料并施加侧风，或在地面上方落下弹性柔体模型，执行模拟缓存并在关闭求解器的设备（含 WebGL2）上回放，**THEN** 布料自然垂坠包裹桌面棱角、褶皱平滑且随风飘动，柔体扭转挤压后仅凭归档重建几何准确一致；同一目标帧的 `lit`（含不透明 Realtime GI）、阴影、`clay` 与 `line` 几何严格重合。

- **AC-5 流体（液体与动态烟雾）及双向耦合联同失效**
  - **WHEN** 创建水体/蜂蜜液体域向带碰撞的盛水容器倾倒液体并放入浮体或承水布料，执行联合烘焙，**THEN** 液体连续平滑、浮体呈现自然上浮与转动、布料承接液体且同一目标帧在 WebGPU 与 WebGL2 均能导出准确几何与物理透射材质；随后修改液体密度或移动容器时，**液体、浮体刚体与承水布料轨道同时失效**，无关域保持 `valid`。
  - **WHEN** 创建热浮力动态烟雾域并烘焙多帧缓存，**THEN** 动态 3D 密度场通过本地 `render/volumes/` 受场景选定光源、非均匀自阴影近似与物理天空照亮并随时间线翻涌上升。

- **AC-6 AI Native 声明式搭设、触发烘焙与视觉自检闭环**
  - **WHEN** 创作者向内置助手（以及在 `creative-mcp-server` C2 合入后向外部 MCP 助手）发出复合自然语言指令，**THEN** 助手正确调用 `edit_scene` 配置预设与模拟组件、调用 `bake_simulation` 触发浏览器端烘焙（无合格设备时清晰提示原因与打开入口，烘焙中改场景由完成事务落持久化 `failed(sim_input_changed)` 不丢租重试）并读回紧凑诊断摘要（总回执 ≤ 32 KiB），按推荐帧与推荐模式（粒子/烟雾/液体用 `lit`）调用 `render_view` 自检并迭代微调；创作者与助手交错修改/撤销互不阻塞。
  - **WHEN** 执行器较慢或输入超过测试规模，**THEN** 允许按原目标继续，比较等质宽窄批次的完整轨道、碰撞、边界、抽帧检查与导出。只问耗时不修改场景。只有创作者授意后才能制作降密度候选，并按新物理输入独立重烘。
  - **WHEN** 发生任意模拟命令、缓存上传、Range 读取与粒子资产操作，**THEN** 严格执行账号隔离（ADR-001）与存储配额约束，跨账号访问一律拒绝。

## 交付路线

见 `roadmap.md`，按可验证成果拆分为 **7 个串行子项（S1a → S1b → S2 → S3 → S4 → S5 → S6）**。

## 决策记录

| 日期 | 决定 | 为什么 |
|---|---|---|
| 2026-11-17 | 粒子系统采用独立 `particles` 物件（8 大预设 + 表面发射 + 任意 3D 模型实例 + 粒子资产库 + 解析前景散景 Bokeh） | 消除 Blender 粒子繁琐链路，覆盖摄影氛围、破碎子弹时间与自定义模型实例化（继承原 `scene-particle-system`） |
| 2026-12-04 | 引入独立刚体引擎（Rapier3D WASM）、Blender 式多帧序列缓存与 AI Native `bake_simulation` 闭环 | owner 拍板：精确刚体堆叠需专用刚体核；多帧归档缓存与自动 `stale` 支撑连续播放、跨设备回放和可重复导出；AI 须可声明式配置、触发烘焙并读摘要自检 |
| 2026-12-04 | 对 `dgreenheck/threejs-particle-fluids`（MIT）采取「源码级移植 XPBD 求解核 + 接入本地渲染与缓存管线」策略，不黑盒 `npm install` | 目标库锁死 `three 0.184`、无 WebGL 回退、硬编码单灯/无预曝光、Y-up 世界原点假设，源码移植可裁减适配并与本地 `SceneRenderer` 融合 |
| 2026-12-04 | （架构评审修订）拆细 S1 为 S1a/S1b、对齐 `creativestaging` 暂存交接、区分单向依赖与双向联合烘焙组、贯通单帧求值状态到 `shotSceneKey`/渲染指纹/对焦记录、取消双端手写指纹同步改为服务端权威指纹、去过度设计 | 经对照仓库源码深度评审发现并消除了外部 MCP 依赖错配、暂存修订与 GC 断层、双向耦合漏失效、同机位多帧导出复用旧挂载、透射不进 BVH、64 KiB 回执超限、`SkinnedModel` 播放期冻结 `userData.posed` 及 `character` 引用约束破坏等真实工程缺陷 |
