# 版本规划：影视级 3D CG 创作体系

> 状态：版本规划 v1.2（2026-12-15 架构评审修订，R1、R3、R9 由 Owner 随 `scene-material-lookdev` 激活确认；v1.1 为同日美术评审修订）。本次修订改写 R1、R3，新增 R9；版本范围与 Wave 2 立项闸门以未决问题 Q7、Q8 待 Owner 拍板。统筹存量与新增 3D 专项 Epic，按成果里程碑分波次推进；各具体交付的实施方案与验收以所属 Epic / Feature 的批准基线为准。
>
> 标记：`〔事实〕` 经当前代码与契约核实；`〔决定〕` Owner 拍板（带日期）；`〔建议〕` 本规划建议方案；`〔假设〕` 待穿刺或上线验证。
>
> 与既有版本及文档的分工：`cosplay-pipeline` 负责摄影订单—策划—现场—合成交付业务闭环；本版本聚焦**画布 3D 场景创作引擎本身向影视级 CG 品质跃迁**，涵盖材质 LookDev、硬表面建模闭环、离线参考渲染与专业交付、多物理 VFX 与表演动画及大场景生态。

## 问题与目标

### 现状〔事实〕

- **已有扎实底座**：基于 Three.js r186 + WebGPU + 纯 TSL 渲染栈，已交付 DDGI 世界空间实时 GI、Q4 逐像素光追软阴影、Hillaire 物理大气与天文夜空、静态体积雾、全画幅物理相机与景深、21 参数原理化 BSDF + 6 通道 PBR 贴图与 24 套 Poly Haven 2K CC0 材质、骨骼蒙皮/姿态/IK、独立时间线与自由关键帧、任意父子层级与多模型原地合并（`scene-assembly-and-grouping` 子项 1 已结案）、透明背景无损导出，以及支持并发保护与局部撤回的 AI 助手协作链路。
- **在途存量基线**：
  - `scene-render-quality`：Q1–Q5 已结案（含逐像素 Final Gather），Q6（视口静止原生分辨率精化与温和 Bloom）已批准待实施，并持有 `architecture: 场景模块`、`patterns: 场景着色写法`、`data: 场景文档` 的 `MODIFY` 归属直至 Q6 结案；
  - `scene-exposure-dynamic-range`：已批准待实施（夜景人工灯测光、测光下限、AgX 观感与局部曝光）；
  - `scene-agent-modeling`：活动 Epic（M0 已批准，M1–M4 待推进）；
  - `scene-assembly-and-grouping`：活动 Epic（子项 1 任意父子层级与合并模型已结案，子项 2 组合资产库已批准）；
  - `scene-procedural-world`：探索阶段（提出无头声明式 Shader Graph IR → TSL 编译器）；
  - `scene-simulation-system`：活动 Epic（S1a 刚体与多帧缓存草稿，S1a–S6 待推进）；
  - `scene-editor-3d` 遗留草稿 `scene-hdri`（`draft`，无方案正文）。

### 创作中的四类问题

1. **材质辨识与局部修订**。相近明度的金属、涂层、塑料和橡胶需要靠倒角亮带、加工方向和高光形状区分。现有单层材质、有限的工业贴图库和反射环境限制了新品表现。做旧还需要区分常摸、易碰、避雨及积尘的区域，让摄影师可以只改一处伤痕，保留已经认可的细节。
2. **硬表面建模与助手自检闭环代差**：沙箱 `lib@1` 缺按角度倒角、加权法线、抽壳、扫掠、稳健流形布尔与自动 UV；`render_view` 缺局部 100% 特写与法线/糙度/AO/线框/UV 调试通道，助手难以自检硬表面细节。
3. **离线参考与专业后期交付代差**：实时 GI 在多层玻璃折射/色散/焦散、多散射非均匀体积与 8 张阴影贴图上限上存在架构天花板；成片输出仅 8-bit PNG/JPEG，缺 16/32-bit OpenEXR、AOV/Cryptomatte 多通道与镜头光学/自定义 3D LUT。
4. **动态物理 VFX、角色表演与大场景生态代差**：物理仿真尚未开工；角色缺少 Morph Targets 表情（当前 GLB 导入时直接丢弃）、动画曲线编辑器（Graph Editor）、动画约束、序列/视频输出、大场景 GPU Instancing 散布、毛发梳理与 UDIM/USD 交换。

### 战略目标

- **G1 在不同镜头里保持硬表面道具可信且可修改**。以同一只实测摄影器材箱验证新品、使用两年和指定返修。先验造型、光位与材料，再验使用历史、局部改动和跨场景复用。HDRI、工业 PBR、几何烘焙、分层材质、投影贴花与建模共同支撑该目标。
- **G2 建立离线参考与专业后期交付能力**。以高采样未降噪的路径追踪结果为参考，另验降噪成片。覆盖 SSS、微置换、非均匀体积、IES/Gobo/光链接、镜头光学和 LUT，交付可重组的场景线性 EXR、AOV/Cryptomatte 与带观感的审片图。
- **G3 补齐动态物理特效与电影级表演动画**：落地统一多物理模拟缓存体系与面部表情、曲线编辑器、动画约束、序列/视频成片输出。
- **G4 面向复杂大场景与工业资产管线**：远期打通合规 AI 3D 生成、GPU Instancing 地表散布、角色毛发梳理与 UDIM/OpenUSD 工业格式互通。

### 为什么现在做

- **统一底层资产，避免重复建设**：`scene-procedural-world` 与材质分层做旧都需要声明式节点 → TSL 的编译底座。LookDev L3 先交付共享编译核，程序化世界晋升时复用并定稿 Shader Graph IR 的持久化 schema，避免日后裂变成两套互斥节点体系。
- **排布契约归属与实施顺序**：以已交付的 Q5 为基线，先收口 `scene-render-quality` Q6 与 `scene-exposure-dynamic-range`，既立刻释放画质与大光比收益，又平稳交接共享契约写入权；同时完善首个新增 P0 专项 `scene-material-lookdev` 并吸收 `scene-hdri` 遗留草稿。

## 角色与核心场景

### 角色

- **摄影师 / 创作者（账号）**：核心创作者。熟悉 Blender 交互心智，在画布 3D 场景中构建硬表面道具/布景/角色画面，用于静帧出图、合成片背景板、动态预演或交付给后期软件（PS / Nuke / DaVinci Resolve）。
- **AI 助手（内置助手；外部 MCP 助手按已交付的工具与客户端任务能力接入）**：全链路协作者，通过声明式配置、客户端烘焙/建模任务与多通道回看截图与创作者协同迭代，先写入、后由创作者审核与局部撤回。

### 端到端影视级创作场景

| 阶段 | 创作者与助手的端到端行为 | 支撑里程碑 |
|---|---|---|
| 1. 稳定光影与大光比底盘 | 在夜景和强窗光室内锁定机位、曝光和灯位，保存基础观感与最终观感对照，分辨照明、材质与后处理的影响 | `m0-lighting-baseline` |
| 2. 同一道具的三个版本 | 创作者或助手用带倒角的器材箱验证新品，转动光位检查材质，再叠加出厂喷号、接触磨损、积垢和后贴的检修签。按指定区域返修一处，存入组合库，在另一镜头中复用并核对透明合成 | `m1-lookdev-and-modeling` |
| 3. 电影静帧与后期分层 | 为同一镜头渲染高采样参考和降噪版本，检查玻璃折射/焦散、皮肤 SSS 与 IES/Gobo 控光。向后期交付线性母版与独立审片图，在合成软件里重组光照层并单独为锁扣调色 | `m2-cinematic-rendering` |
| 4. 物理特效与角色表演成片 | 烘焙刚体/粒子/布料/流体多帧缓存，配合角色 Blendshapes 表情、Graph Editor 运镜曲线与轨迹约束，输出连贯视频/序列帧 | `m3-dynamic-performance` |
| 5. 大场景生态与外部管线 | 接入 AI 3D 英雄资产、万级地表散布与写实毛发，并经 UDIM/OpenUSD 与外部 DCC 互通 | `m4-large-scale-ecosystem` |

### 关键业务与架构规则

- **R1 统一无头 Shader Graph IR 底座**〔决定 2026-12-14；落地方式 2026-12-15 修订，Owner 确认〕：材质分层做旧（`scene-material-lookdev`）与程序化世界环境（`scene-procedural-world`）共用同一套编译核——TSL 节点函数库、声明式 JSON DAG IR 的类型与白名单校验内核（Go + TS 共享测试向量）、前端确定性 TSL 编译器（纯函数、零墙钟时间、禁屏幕导数耦合），不各造一套。IR 的持久化 schema 由第一个能满足 R3 的消费方定稿：世界图烘进天空背景与 PBR 环境，不经命中点逐点求值，因此由程序化世界晋升时以 `world_sky` 域首先定稿；LookDev 本期只持久化面板化图层栈，材质槽上的自由图随可视化节点编辑器再引入。
- **R2 严守 Metal 单着色阶段 ≤ 16 纹理绑定红线**〔事实〕：新增材质分层、烘焙遮罩、贴花、非均匀体积与后处理严禁按层堆叠独立 2D Texture 槽位，须通过通道打包、Texture2DArray / Atlas 与独立 Pass 拆分在真机 Metal 上实测守线。
- **R3 一份材质与贴花定义贯通多渲染后端**〔事实〕：严格遵守 `patterns: 场景着色写法`（WebGPU + 纯 TSL，双后端策略与显式 WebGPU-only 降级声明），确保材质分层与贴花在光栅视口、`lit` 导出、屏幕外反射、探针 GI、Final Gather 与未来 Path Tracing 中同源求值。同源由结构保证：表面属性只经一个表面闭包模块（`evalSurface()`）组合，光栅与追踪共用；只能在光栅求值、追踪端只能代理近似的表面特性不进入持久化契约。分别验表面通道、镜中可辨细节和间接光贡献。WebGL2 在兼容路径验材质和投影，画外追踪仅在支持的 WebGPU 路径验证。
- **R4 重派生资产外置不可变内容修订，守住 512 KiB 快照红线**〔事实〕：网格烘焙图、HDRI 原件、模拟缓存与多通道产物一律走既有 `creative_uploads` → `creative-worker` 静态校验 → `creativestaging` 交接 → `creative_document_content_refs` 全量持有与媒体 GC 体系；场景快照仅保存声明式配置、变换与不可变修订指针。
- **R5 跨 Epic 契约写入隔离**〔事实〕：不覆盖其他活动 Epic 正在持有的 `MODIFY` 契约条目；新立项 Epic 以独立 `ADD` 条目增量演进，或在原持有人结案释放后再合流修订。
- **R6 严格账号隔离与确定性导出**〔事实〕：全链路遵守 ADR-001 账号隔离，禁止在渲染与烘焙中读取墙钟时间，确保同修订、同帧、同机位导出逐像素可复现；禁止在产品文案与规格中使用“用户”，统一称“创作者”/“摄影师”/“账号”。
- **R7 灯光与色彩交接**〔决定 2026-12-15〕。Wave 0 记录基础与成片设置。Wave 1 从 HDRI 入库开始说明源色彩空间、无标记文件的解释、到工作空间的转换和曝光标定，检查灯光可切回镜头灯光。Wave 2 标明线性工作色域和颜色标识、透明度预乘约定、可相加分层与数据通道。可重建母版保留高光，显示用 AgX、局部曝光、LUT 只进审片图。
- **R8 副本和配方分开验收**〔决定 2026-12-15〕。材质配方传递生成规则，成品组合保留对象位置修正、积尘方向和内部贴花关系。外部遮挡按目的场景重新计算。跨 Epic 分工见 [LookDev 路线](../../features/2026-12-14-scene-material-lookdev/roadmap.md#与其他-epic-及活动变更的关系)。
- **R9 追踪层热点单一归属**〔决定 2026-12-15〕。Wave 1 有多个 Epic 同时扩展命中点着色与追踪材质表。「只 ADD 不 MODIFY」（R5）能避免契约文档冲突，避免不了代码布局冲突。`scene-material-lookdev` L2 交付后，追踪材质表（`TraceTables.node`）的段目录与表面闭包字段由该 Epic 维护；`scene-procedural-world`、`scene-simulation-system` 等需要新段或新字段时按目录追加，不改写他人段。与 `scene-render-quality` 持有的场景模块契约的交接按 R5 进行。

## 范围、非目标与优先级

优先级口径：`P0` 建立光照、材质辨识与局部返修能力；`P1` 紧随其后完成硬表面协同与离线成片交付；`P2` 动态物理与表演动画；`P3` 远期大场景生态。

| 编号 | 波次 | 专项 / 能力 | 性质 | 优先级 | 承接方式 |
|---|---|---|---|---|---|
| CG-01 | Wave 0 | 实时 GI Q5 已交付，Q6 静止精化与温和 Bloom | 存量收口 | **P0** | 已有 Epic `scene-render-quality` |
| CG-02 | Wave 0 | 物理天空人工灯测光、测光下限、AgX 观感与局部曝光 | 存量收口 | **P0** | 已有 Feature `scene-exposure-dynamic-range` |
| CG-03 | Wave 1 | **新品辨材、HDRI、分尺度烘焙、局部返修、分阶段贴花与组合复用**（吸收遗留草稿 `scene-hdri`） | **新建核心 Epic** | **P0** | 已起草 `scene-material-lookdev`（L0a/L0b 调查 + L1–L5） |
| CG-04 | Wave 1 | 助手建模、数值诊断、原机位局部回看、圆角基础体、轮廓倒角、受限扫掠、挂点与源码修改。M2 核定方向性材质的 UV 与法线支持范围，通用自动 UV、加权法线待论证。烘焙图和材质调试归 CG-03 | 存量推进 | **P0** | 已有 Epic `scene-agent-modeling`（M0–M4） |
| CG-05 | Wave 1 | 程序化世界环境（复用共享着色器编译核，晋升时定稿 Shader Graph IR 持久化 schema） | 探索晋升 | **P1** | 已有探索 `scene-procedural-world` |
| CG-06 | Wave 1 | 任意父子层级、模型原地合并与组合资产库，和 CG-03 联验贴花重映射、遮罩及烘焙复用（子项 1 已交付，子项 2 待实施） | 存量推进 | **P1** | 已有 Epic `scene-assembly-and-grouping` |
| CG-07 | Wave 2 | 高采样 Path Tracing 参考与降噪成片、SSS/置换/多散射非均匀体积、IES/Gobo/光链接、镜头光学/LUT、OpenEXR + AOV/Cryptomatte | 远期新建 Epic | **P1** | 临近实施新建 `scene-cinematic-rendering` |
| CG-08 | Wave 3 | 统一多物理模拟与多帧缓存（刚体、粒子、布料、柔体、液体、动态烟雾） | 存量推进 | **P2** | 已有 Epic `scene-simulation-system`（S1a–S6） |
| CG-09 | Wave 3 | Morph Targets 表情、Graph Editor 曲线编辑器、动画约束、序列/视频成片导出 | 远期新建 Epic | **P2** | 临近实施新建 `scene-cinematic-animation` |
| CG-10 | Wave 4 | AI 3D 高精生成直连、GPU Instancing 地表散布、毛发梳理、UDIM/OpenUSD/Alembic | 远期新建 Epic | **P3** | 临近实施新建 `scene-assets-and-grooming` |

### 非目标

- **不做完整 DCC 手工多边形点线面拓扑建模器与手工笔刷纹理绘制（Substance Painter 式 3D 实时笔刷）**：保持「代码/参数化建模 + 几何烘焙遮罩 + 声明式分层做旧 + 投影贴花 + AI 助手协同」的轻量高效范式。
- **不做服务端无头 GPU 渲染农场**：维持「渲染、烘焙与模拟只在浏览器执行，服务端负责校验、任务编排、权威指纹与不可变内容托管」的现行架构边界。
- **不在 Wave 1 内做完整可视化节点连线画布 UI**：材质侧先交付共享编译核与面板化图层栈/参数滑块，世界侧由程序化世界定稿 Shader Graph IR；材质槽上的自由节点图与可视化节点画布留作后续独立 UI 迭代。
- **不替其他业务线重造策划/订单管理或通用图像编辑器**：本版本仅负责 3D 场景创作能力及其与画布/资产库的标准衔接。

## 成功标准

### 交付验收（场景级可验证行为）

验收以真实浏览器实机操作、自动检查与 Owner 并排看图盲评组合为准，开发项完成不自动等同版本验收：

- **A1 基线画质与大光比收口（Wave 0）**：以 Q5 为基线，Q6 合入后薄墙无一阶漏光、静止视口自动精化至原生分辨率；夜景放人工灯不爆曝，高光比室内可通过 AgX 观感与局部曝光压回高光并抬起暗部。相同相机、灯位和曝光下保留关闭局部曝光与辉光的参考，并记录成片设置，供 Wave 1 复拍。
- **A2 硬表面 LookDev（Wave 1）**。围绕同一只有实物参考和尺寸记录的摄影器材箱，按 [六组样片协议](../../features/2026-12-14-scene-material-lookdev/design.md#器材箱样片与判定) 分项盲评。三版各自通过，库条目数只衡量素材覆盖。
  1. **新品**。关闭做旧，在棚拍柔光、侧逆硬光和目标场景中，靠轮廓、倒角、高光和加工纹理区分拉丝铝、喷漆钢、黑色工程塑料和橡胶。锁机位换光，拉丝方向和尺寸稳定。
  2. **使用两年**。常摸处磨亮，局部露底，受保护位置保留涂层，凹槽积垢与大面积遮挡可分开控制。旧喷号随涂层磨损，后贴检修签完整。开盖后旧灰尘仍贴在原表面。
  3. **指定返修**。创作者与助手能分别在同一材质槽内只减淡右锁扣外沿磨损，中心磕伤、左锁扣和编号不变。以遮罩和通道差分验证范围，撤销和重开可复现。
  4. **复用与出图**。同一组合放入新场景两次，内部贴花目标各自正确，局部修订互不影响。对照最终视口、4K 全图、原尺寸局部、透明叠底与兼容模式。法线铆钉和油渍无串色、穿帮或深度闪烁，支持追踪时核对镜中细节和 GI，守住 R2–R4。人片及阴影接收面就绪后由 `cg-composite` 联验遮挡与落地。
- **A3 参考图、成片与合成（Wave 2）**。同镜头保留未降噪高采样参考，另交降噪成片并对照细字、细纹和窄高光。检查多灯阴影、玻璃折射/焦散和皮肤 SSS。按 R7 在目标合成软件重组 16/32-bit OpenEXR 的可加光照层，对照同口径未降噪主图。用 Cryptomatte 单选锁扣调色，检查明暗底边缘与独立审片图。数据通道不参与相加或显示变换。
- **A4 动态物理与电影表演（Wave 3）**：物理缓存与角色 Blendshapes 表情、Graph Editor 运镜曲线及轨迹约束协同回放，输出短镜头，逐帧对照连续渲染和分段续渲的接缝，检查姿态、模拟、材质纹理与高光无跳变或闪烁。
- **A5 大场景生态互通（Wave 4）**：大场景散布、毛发与工业资产交换稳定落地且不破坏现有性能与存储配额边界。将同一件带材质和贴花的道具送入外部 DCC 再导回，复核比例、法线、加工方向和外观。无法直接交换的效果提供烘焙替代或明确损失清单。

### 上线后观察指标

目前无历史基线，不虚构目标值；由 Owner 在各里程碑上线后持续观察：
- 3D 场景中采用 HDRI、分层做旧材质与投影贴花的占比及指定局部返修成功率、组合重放丢失项与二次返工次数变化；
- 助手硬表面建模任务的一次可接受率与平均视觉自检轮次；
- 离线 Path Tracing / EXR-AOV 导出使用频次与单次出图耗时分布；
- 账号媒体存储配额在烘焙贴图、HDRI 与模拟缓存引入后的增长曲线。

## 交付策略与里程碑

本版本按 **Wave 0 → Wave 1 → Wave 2 → Wave 3 → Wave 4** 组织 5 个成果里程碑（里程碑目标、验收标准、依赖与交付项关联由 CLI 维护在 `meta.json`，实时进度通过 `lti release status scene-cinematic-cg` 查看，此处仅解释顺序取舍）：

1. **为什么先收口 Wave 0（`m0-lighting-baseline`）**：Q5 已结案，Q6 与 `scene-exposure-dynamic-range` 已批准，投入产出比最高，且 Q6 结案后可释放共享场景契约写入权，为后续材质与渲染扩展提供干净底盘。
2. **为什么将材质 LookDev（`scene-material-lookdev`）与硬表面建模并列排在 Wave 1（`m1-lookdev-and-modeling`）**：把造型、控光与材料放在同一件实物上检验，避免做旧掩盖基础造型问题；将 `scene-hdri` 吸收进 L1 可一次性闭环「金属反射环境 + 工业 PBR + 几何烘焙 + 分层做旧 + 投影贴花」，L3 交付的共享着色器编译核供 `scene-procedural-world` 晋升后直接复用；`scene-assembly-and-grouping` 子项 1 已交付任意父子层级，贴花与零件天然可随主体联动。
3. **为什么 Wave 2（`m2-cinematic-rendering`）排在 Wave 1 之后**：Path Tracing 必须消费统一后的材质分层、贴花与高阶 PBR 定义，避免先写一套旧光追再为做旧和贴花重写一遍。
4. **为什么 Wave 3（`m3-dynamic-performance`）可与 Wave 2 解耦并在 Wave 1 后并行准备**：`scene-simulation-system` 已激活并设计完备，不强依赖 Path Tracing；待材质与装配稳固后即可推进物理与表演动画。
5. **远期策略**：Wave 2/3/4 的新建 Epic（`scene-cinematic-rendering`、`scene-cinematic-animation`、`scene-assets-and-grooming`）遵循临近实施再建 Epic 的原则，当前仅在版本规划与里程碑保留目标。

## 约束、假设与未决问题

### 约束

- 全部渲染、几何烘焙、贴图打包与物理模拟在浏览器端完成；服务端负责 Schema 校验、权威指纹、任务编排、暂存检验与对象存储托管。
- `WebGPURenderer` + `TSL` 为唯一着色路径，默认兼顾 WebGPU 与 WebGL2，WebGPU 专属能力必须经对应 Epic 明确降级与认领规则。
- 严守 Metal 单着色阶段 ≤ 16 纹理绑定（含光栅阶段与 `SSRTraceNode.SSR` 16/16 满载追踪阶段）及 WebGPU 单阶段 ≤ 8 存储缓冲上限（`probe_rays` 已占 7/8）、场景快照 ≤ 512 KiB、平台客户端任务封套 ≤ 64 KiB（重型烘焙/模拟任务结果严守 ≤ 32 KiB）、单账号媒体配额与 ADR-001 账号隔离。

### 假设

- **H1** 通过通道打包（RGBA 单张 Mesh Map）、按分辨率分桶的 Texture2DArray 与 Pass 拆分，可在 WebGPU（Metal 后端）与 WebGL2（ANGLE-Metal 同为 16 个纹理单元）两条路径上都不突破单阶段 16 纹理红线，且共享纹理数组的显存字节守住预算，支持分层做旧与投影贴花（将在 `scene-material-lookdev` L0a 实测验证）。
- **H2** 浏览器端基于现有 `three-mesh-bvh` 烘焙 50–200 万面模型的曲率/缝隙/AO 耗时与峰值内存处于交互可接受区间，无 UV 模型自动生成烘焙 UV2 的面数与内存上限可标定（将在 L0a 实测标定）。
- **H3** 外部 MCP 助手须在 `creative-mcp-server` 实际具备对应工具和客户端任务能力后，联验写入、认领、等待和回看。内置助手可独立验证。

### 未决问题

| 编号 | 问题 | 影响范围 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| Q1 | `scene-editor-3d` 下遗留草稿 `scene-hdri` 的正式退役记录 | `m1-lookdev-and-modeling` / `scene-material-lookdev` | 已解决：Owner 2026-12-15 激活 `scene-material-lookdev` 时同步放弃 `scene-hdri` 草稿 | `scene-material-lookdev` 激活时 |
| Q2 | `scene-procedural-world` 探索晋升后的独立 Epic 边界，以及共享编译核的交付方与 IR 持久化 schema 定稿 | `m1-lookdev-and-modeling` | 按 R1：编译核（节点函数库、校验内核与共享测试向量、TSL 编译器）由先开工者交付——LookDev L3 先开工则由其交付，程序化世界先晋升则由其交付、L3 复用；IR 持久化 schema 由程序化世界以 `world_sky` 域定稿 | `scene-material-lookdev` L3 与 `scene-procedural-world` 晋升二者先开工者的详细设计前 |
| Q3 | 单场景引用图片上限（当前 64 张）在引入工业 PBR、贴花与多通道贴图后的新阈值 | `scene-material-lookdev` L1 / L4 / L5 | 以 L0a 标定的显存字节预算（U1，含分桶 `TraceMaps`）与账号配额为输入，在 L1 详细设计中重新标定 | `scene-material-lookdev` L1 验收前 |
| Q4 | Path Tracing 降噪采用 `oidn-webgpu` 还是浏览器自研 SVGF/双边滤波，以及 EXR 编码在浏览器的内存上限 | `m2-cinematic-rendering` | 留待 Wave 2 立项 `scene-cinematic-rendering` 时在 R0 穿刺中实测锁定 | Wave 2 R0 穿刺结案前 |
| Q5 | 方向性材质依赖的 UV、法线与诊断由谁交付 | CG-03 / CG-04 | 建模 M2 给出支持清单与不支持时的导入/映射方案，L2/L3 提供遮罩和材质检查。烘焙 UV 依次取现成不重叠 UV0、导入的 `TEXCOORD_1`、自动生成 UV2，仅供几何遮罩，不替代方向性材质所需的 UV0 | M2 定稿与 L3 联验前 |
| Q6 | 组合存放时的局部修正、贴花目标和烘焙绑定 | CG-03 / CG-06 | L4 定义增量并与组合库维护方按届时基线合入，双副本复测，不提前变更已批准范围 | L4 详细设计前定归属，A2 前联验 |
| Q7 | 〔建议·待 Owner 拍板〕本版本范围是否收窄为 Wave 0–1 加 Wave 2 的 R0 穿刺 | 全部里程碑，`m2`–`m4` | 架构评审发现 `m2-cinematic-rendering` 与 `m4` 尚无交付项，Wave 2–4 的新建 Epic 按「临近实施再建」原则目前只有目标。建议本版本以 `m0`、`m1` 为交付范围，`m2` 只保留 Path Tracing R0 穿刺（同时回答 Q4），Wave 2 其余与 Wave 3–4 移入能力愿景或下一版本；`scene-simulation-system` 已激活，按其自身节奏推进，不受本版本范围约束。Owner 决定后经 `lti release milestone` 调整里程碑，不手改 `meta.json` | `scene-material-lookdev` 激活前 |
| Q8 | 〔建议·待 Owner 拍板〕Wave 2 立项闸门 | `m2-cinematic-rendering` | 以 Wave 1 上线后观察指标为依据：HDRI、分层做旧与贴花的采用占比，指定局部返修成功率，助手建模一次可接受率。达到 Owner 认可的水平再新建 `scene-cinematic-rendering`；未达到则先补 Wave 1 体验 | `m1-lookdev-and-modeling` 验收时 |

## 决策与范围调整

- **2026-12-14**〔Owner 决定〕新建顶层版本 `scene-cinematic-cg`（「影视级 3D CG 创作体系」），以成果里程碑统筹全部存量与新增 3D 专项 Epic。
- **2026-12-14**〔Owner 决定〕将 `scene-editor-3d` 遗留草稿 `scene-hdri` 吸收整合进首个新建 P0 Epic `scene-material-lookdev` 的 L1（与工业硬表面 PBR 材质库合并交付），不再单独先行。
- **2026-12-14**〔Owner 决定〕将 `scene-procedural-world` 探索中的「无头声明式 Shader Graph IR → TSL 编译器」与 `scene-material-lookdev` 的材质分层/做旧图统一为同一套底层 IR。
- **2026-12-14**〔Owner 决定〕确认 Wave 0 → Wave 4 的整体推进顺序与优先级安排（Wave 0 存量画质/测光收口 → Wave 1 材质 LookDev/烘焙做旧/贴花 + 硬表面建模/装配/程序化世界 → Wave 2 Path Tracing/SSS/控光/EXR-AOV → Wave 3 物理仿真与表演动画 → Wave 4 大场景生态与工业交换）。
- **2026-12-15**〔Owner 同意修订〕保留五波次和既定依赖。新增同一道具的新品、使用、局部返修及跨镜头证据，按 A1–A5 区分中性参考、显示观感、线性母版和交付验证。首个 Epic 仍在提案阶段，硬件阈值与格式以 L0 证据定稿。
- **2026-12-15**〔架构评审修订，Owner 随 `scene-material-lookdev` 激活确认 ①–⑤；⑥ 仍待拍板〕不改波次与依赖，修订落地方式：① R1 统一意图不变，改为共享着色器编译核，IR 持久化 schema 交给第一个满足 R3 的消费方（程序化世界 `world_sky` 域）定稿，LookDev 本期只持久化图层栈——材质槽上的自由图在命中点无法同源求值，本期也没有消费方；② R3 由单一表面闭包 `evalSurface()` 在结构上保证同源；③ 新增 R9，追踪材质表段目录与表面闭包归 `scene-material-lookdev` 维护，其他 Epic 追加；④ `scene-material-lookdev` 的 L0 拆为 L0a（纹理/字节预算与烘焙）和 L0b（表面闭包与贴花），L1 与之并行；⑤ H1 补 WebGL2 纹理单元与显存字节两条红线，Q2/Q3/Q5 按上述口径改写；⑥ 以 Q7、Q8 提出范围收窄与 Wave 2 立项闸门，由 Owner 拍板。细节见该 Epic 决策记录。
