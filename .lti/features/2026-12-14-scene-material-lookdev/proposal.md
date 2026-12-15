# Epic: scene-material-lookdev — 影视级材质 LookDev、几何烘焙做旧与投影贴花体系

永久需求文档：本 Epic 的目标、边界和交付计划。整体方案见 `design.md`，目标契约见 `contracts.md`，串行交付批次见 `roadmap.md`。项目 `.lti/contracts/` 记录当前已交付事实。上游版本规划见 `.lti/releases/2026-12-14-scene-cinematic-cg/plan.md`（里程碑 `m1-lookdev-and-modeling`，需求编号 `CG-03`）。

本 Epic **正式吸收并取代 `scene-editor-3d` 遗留的未开工草稿 `scene-hdri`**（`2026-11-02`，`draft`，无方案正文），并与探索中的 `scene-procedural-world` 统一底层「无头声明式着色器图（`ShaderGraphIR v1` → TSL 编译器）」，补齐当前 3D 场景在硬表面金属反射、几何驱动做旧、表面投影贴花与高阶 PBR 贴图通道上的结构性短板。

## 目标

用一只实测摄影器材箱贯穿选材、控光、返修与复用。先让新品靠造型、加工纹理和高光形状体现材质，再表现两年使用历史，最后只修指定位置。已有 21 参数原理化 BSDF、6 通道贴图和米制映射，仍缺反射环境标定、几何遮罩、局部修正、分阶段标识和高阶贴图导入。

摄影师可以直接操作，内置助手可按相同规则写入、检查和撤回。外部 MCP 助手按实际支持的工具与任务接入。各阶段以 [器材箱样片与判定](design.md#器材箱样片与判定) 为共同依据。

1. **新品与换光（L1）**。选用内置 CC0 全景或上传 `.hdr` / `.exr`，明确色彩解释与曝光。控制旋转、强度、背景显隐、纯色与模糊，临时切换检查灯光后可恢复原镜头。分开检查环境照明、镜面反射及可见背景。先用拉丝铝、喷漆钢、黑色工程塑料、橡胶验证真实尺寸和加工方向，再扩充阳极氧化、铸铁、碳纤维、防滑板等工业材料。
2. **几何依据（L2）**。编辑器与助手可对 `primitive` 或 `model_instance`（含无 UV 的代码模型）烘焙并独显有符号曲率、短程缝隙、中程 AO、厚度。高度由局部位置求值。跨标签页、跨设备和离屏导出按修订复用，清楚显示几何有效性、实际载体和本次质量匹配情况。
3. **使用与返修（L3）**。非破坏性叠加掉漆、积垢、灰尘、泥溅、糙度破面和清漆。按层独显遮罩，可用羽化投影盒增强或排除局部，前后对照并撤销。积尘记录放置姿态，开盖后随表面运动。通用配方带生成规则，成品保留位置修正。存量材质外观保持兼容。
4. **标识与复用（L4）**。在做旧前喷出厂编号，做旧后加检修签。贴花依附目标、限定物件与槽位、按角度和深度淡出。法线铆钉与油渍可独立控制覆盖形状，不依赖底色图。支持内置工业包、资产库及画布选图，助手可按表面法线对齐。与组合库联验新场景双副本。
5. **跨镜头还原（L5）**。保留外部 GLB 的清漆及清漆法线、光泽、各向异性、高光、透射、厚度贴图、吸收色与第二套 UV。为自发光、糙度、颜色和图层强度打关键帧，验证运镜与逐帧导出。

## 范围与非目标

- **范围**：
  - **L0 有界技术穿刺（`scene-lookdev-spike`）**：0 产品代码改动，在真机 Metal 与 WebGL2 对拍三项美术决策并实测四类技术风险（Metal ≤ 16 纹理绑定余量、网格烘焙 2D 图集+自动 UV vs 顶点属性策略、贴花分析式 TSL 投影 vs 网格裁剪方案及光追一致、统一 `ShaderGraphIR v1` 节点子集与冷编译和追踪求值耗时）。
  - **L1 HDRI 环境与工业硬表面 PBR 材质库（`scene-hdri-and-industrial-pbr`）**：完整承接原 `scene-hdri` 诉求（内置精选 CC0 HDRI 目录 + `creativectl hdris` 导入 + 账号上传 `.hdr`/`.exr` 静态校验/缩略图/资产库/GC + `sky.kind = "hdri"` 完整参数与 检查灯光与 4K/8K 原图背景采样）+ 20+ 套工业硬表面 CC0 PBR 贴图扩展（新增 `paint`/`plastic`/`rubber`/`composite` 品类）。
  - **L2 网格几何特征烘焙管线（`scene-mesh-map-baking`）**：浏览器端 BVH 烘焙 Curvature / Cavity / AO / Thickness，提供分通道调试与独立质量匹配，产出不可变 `mesh_map` 内容修订（`MMAP` v1 容器，复用 `creative_uploads` + worker 校验 + `creativestaging` + `creativemedia/gc.go`），服务端权威烘焙输入指纹 `mm1:<sha256>` 与独立并发单元 `mesh_map:<object_id>`，以及 `bake_mesh_maps` 客户端任务与 AI 助手工具闭环。
  - **L3 统一着色器图与分层做旧材质栈（`scene-layered-weathering-materials`）**：按 L0 对拍结果定稿与 `scene-procedural-world` 共用的 `ShaderGraphIR v1` 校验与 TSL 编译器；交付非破坏性材质图层栈（最多 6 层，内置 12+ 智能做旧预设）、遮罩和材质通道查看、按层局部修正、积尘方向固定、滑块零重编译更新、智能材质存入 `material` 资产库跨模型复用，以及光栅与 `render/trace/hit.ts` 一致着色。
  - **L4 表面投影贴花系统（`scene-projected-decals`）**：`kind = "decal"` 场景物件、分通道（BaseColor/Normal/Roughness/Metalness/Emissive）投影混合、做旧前后两档和覆盖遮罩、组合存放与目标重映射、目标过滤与角度/深度淡出、内置工业贴花包（`decals.json` + `creativectl decals`）、画布/资产库选图、任意父子层级随动、透明背景与 `render/trace/hit.ts` 一致、以及 AI 助手声明式贴附。
  - **L5 高阶 PBR 通道、吸收色与材质关键帧（`scene-pbr-channel-completeness`）**：`attenuation_color` / `attenuation_distance`、高阶扩展贴图通道打包（严守 16 纹理红线）、`TEXCOORD_1` 支持、解除 GLB 导入丢弃（含 `uv1` 的 `KHR_texture_transform`）、安全不切换透明队列的材质关键帧通道扩展与光追命中点清漆保真。
- **非目标**（显式排除，防止范围蔓延）：
  - **不做可视化节点连线画布 UI**：本 Epic 冻结无头 `ShaderGraphIR v1` 与面板化图层栈/参数滑块；可视化节点连线编辑器留待后续独立 UI 迭代复用同一 IR。
  - **不做 3D 实时手工笔刷绘制（Substance Painter 式手绘蒙版）**：做旧遮罩由几何烘焙 + 3D 程序化噪波 + 局部羽化盒、投影贴花与参数滑块驱动，不引入交互式 3D UV 画笔系统。
  - **不做次表面散射（SSS）与真实几何微置换（Displacement / POM）**：划归 Wave 2 `scene-cinematic-rendering`（与 Path Tracing 统一实施）。
  - **不做 UDIM 多象限贴图集与 OpenUSD 材质（MaterialX）交换**：划归 Wave 4 `scene-assets-and-grooming`。
  - **不做物理天空与 HDRI 的混合叠加，也不将 HDRI 纳入物理天空的自动 EV100/太阳光体系**：HDRI 作为独立天空模式运行，沿用 `render.exposure_ev` 与 AgX 色彩管理，8 张阴影配额全部留给场景人工灯。
  - **不做服务端渲染、服务端烘焙或修改 GLB 原始几何文件**：网格烘焙图与可选自动烘焙 UV 均存放在独立的 `mesh_map` 不可变内容修订中，不改写原始 `model` 修订或破坏 `model.faces` 三角形索引。

## 接口约定

本 Epic 全部目标契约在 `contracts.md` 中以独立 `ADD` 条目定义（严格不覆写 `scene-render-quality`、`creative-mcp-server`、`scene-agent-modeling`、`scene-assembly-and-grouping`、`scene-simulation-system` 等活动 Epic 持有的任何 `MODIFY` 条目；共享文件落盘按 `develop` 最新基线协调合入），由各串行子项通过 `lti epic bind --deliver` 逐项完整交付：

| 契约条目 | 交付子项 |
|---|---|
| `glossary: ADD HDRI 环境贴图`、`data: ADD HDRI 环境配置与内置库`、`data: ADD 工业硬表面内置材质扩展`、`api: ADD 读取内置 HDRI 与环境上传` | L1 |
| `glossary: ADD 网格几何烘焙图`、`patterns: ADD 网格几何特征烘焙与复用`、`architecture: ADD 网格烘焙与材质 LookDev 底座`、`data: ADD 网格几何烘焙缓存与绑定`、`data: ADD 网格烘焙客户端任务`、`api: ADD 网格烘焙提交与任务接口` | L2 |
| `glossary: ADD 统一着色器图与分层做旧`、`patterns: ADD 统一无头着色器图编译与分层着色`、`data: ADD 统一着色器图与材质分层栈`、`api: ADD 分层做旧材质命令与资产兼容` | L3 |
| `glossary: ADD 表面投影贴花`、`patterns: ADD 表面投影贴花渲染与追踪一致`、`data: ADD 表面投影贴花物件与内置贴花库`、`api: ADD 贴花命令与内置贴花读取` | L4 |
| `data: ADD 高阶 PBR 贴图与体积吸收通道`、`api: ADD 高阶 PBR 通道命令与关键帧扩展` | L5 |

既有公共约定沿用：
- 通用文档命令封套（`payload.operations`、`payload.expected`、`CreativeRevision` 十进制字符串）、`Idempotency-Key` 幂等与 `ErrorEnvelope`（`api: 提交文档命令`）；
- `creative_uploads` + `creative-worker` 静态校验 + `creative_upload_candidates` / `creativestaging` 交接、媒体票据读取、`creative_document_content_refs` / `creative_content_revision_refs` 全量持有与 `creativemedia/gc.go` 回收、以及 ADR-001 账号隔离；
- `patterns: 场景着色写法`（`WebGPURenderer` + 纯 `TSL`，禁手写 GLSL/WGSL，禁分叉隐式导数采样，严守 Metal ≤ 16 纹理绑定上限）、`data: 场景任意父子层级与合并模型`（`shown(o)` 级联显隐与子树删除）、`data: 材质资产`（I7 复制语义与 `textureReadableInTx`）。

> **与遗留草稿 `scene-hdri` 的关系**：`scene-editor-3d` 下的草稿子项 `2026-11-02-scene-hdri`（`draft`、无方案文件）已由 Owner 2026-12-14 决定吸收进本 Epic 的 L1。待 Owner 审阅并接受本 Epic 规格包时，由 Owner 同步激活本 Epic 并对 `scene-hdri` 执行放弃/结案清理。

## 验收标准

各项分批检查，全部子项完成后由 Owner 按自动检查、真实 Metal GPU / WebGL2 浏览器 E2E 与主观影视质感并排看图组合验收（技术检查全绿不等于视觉验收通过）。L0 穿刺标定的具体硬件预算、烘焙载体阈值与贴花渲染定案经 Epic 修订回填至对应子项。

- **AC-1 HDRI 高动态反射与工业硬表面基线**
  - **WHEN** 用同一白模切至四种新品材料，固定机位和材料，在棚拍柔光、侧逆硬光和目标灯光下扫光，**THEN** 无做旧时材料仍可辨，平面反射平顺、倒角亮带连续，拉丝方向随零件，检查灯光退出后镜头设置还原。内置和上传 HDRI 各走一轮，输入空间或假设可见。
  - **WHEN** 背景模糊为零并导出 4K/8K，**THEN** 相对同机位原图重投影无额外降质，透明背景空天空 `alpha = 0` 且保留反射。8 张人工灯阴影配额不被天空占用。非法或超限输入、跨账号访问被拒绝。
- **AC-2 网格几何特征烘焙、精准复用与跨设备确定性**
  - **WHEN** 对有 UV 的导入硬表面模型与**无 UV 的代码生成硬表面模型**分别通过编辑器或助手 `bake_mesh_maps` 触发几何烘焙，**THEN** 成功生成并归档不可变 `mesh_map` 修订（含曲率、短程缝隙、中程 AO、厚度），不改写原始模型修订且既有 `model.faces` 面级材质分配保持完好；仅烘焙自身时调整灯光、相机、材质或平移/旋转物件后烘焙缓存保持 `valid` 无需重烘；修改模型代码/几何修订或非均匀缩放后缓存自动标 `stale`；清空浏览器本地缓存换另一标签页或 WebGL2 设备冷启动打开，均能从服务端归档准确复现相同修订上的遮罩，按 L0 容差对照；彻底删除场景后孤儿 `mesh_map` 修订可被媒体 GC 回收。
  - **WHEN** 分别检查 1、3、10 毫米倒角、窄槽与邻件压暗区，**THEN** 可独显各信号，移走遮挡件只使包含它的场景烘焙过期。已有 512 图集后请求 2048 或改半径，不能把旧产物作为本次命中。失败保留原绑定，降级和过期结果在正式出图前明确处理。
- **AC-3 非破坏性分层做旧、智能材质复用与光栅/GI 一致**
  - **WHEN** 为已烘焙的硬表面物体配置分层做旧栈（底材烤漆 + 凸棱角掉漆露金属 + 凹缝隙积垢生锈 + 顶面落灰 + 糙度微破面）并连续拖动磨损/污渍滑块，**THEN** 凸棱边精准出现掉漆金属高光、螺栓凹槽呈现暗哑积垢、顶面呈现自然落灰，拖动参数时视口零着色器重编译卡顿；在满足追踪条件的 WebGPU `realtime_gi` 模式下，画面主视图、屏幕外镜面反射、探针 GI 与 Final Gather 共用表面数据，按实际采样尺度验收；将该槽位存为 `material` 资产应用到另一已烘焙模型时自动贴合新模型棱角与缝隙，应用到未烘焙模型时安全回退并给出提示。
  - **WHEN** 打开箱盖并返修同槽右锁扣外沿，**THEN** 灰尘留在原来积尘的位置，磨亮、露底与锈蚀的通道响应不同。可独显当前层和最终表面通道。羽化边界外、中心磕伤、左锁扣及编号的遮罩差分为零（数值容差按 L0）。创作者和助手分别完成，撤回能还原，重开能保留。复用材质配方不带走旧物件的局部修正。
- **AC-4 统一无头着色器图底座与零回归兼容**
  - **WHEN** 创作者或助手写入合法 `ShaderGraphIR v1` 材质图（或 `scene-procedural-world` 写入世界图）与非法图（含环、未知节点、类型失配、超 48 节点），**THEN** 合法图通过同一套前后端校验与 TSL 编译器稳定渲染且确定性导出；非法图被服务端返回 400 拒绝；不含分层/贴花/新通道的存量场景在上线后 `lit`/`clay`/`line` 渲染指纹保持逐字节不变、无批量过时。
- **AC-5 分通道表面投影贴花与父子随动**
  - **WHEN** 在硬表面曲面或倒角面板上放置 3 类贴花——① 仅法线铆钉/面板缝贴花、② 仅糙度油渍贴花、③ 带透明通道的警示标识/编号彩色贴花（可来自内置贴花库、资产库或画布生图），并将贴花挂为静态目标物件子级后移动/旋转主体，**THEN** 三类贴花各自精准影响目标通道而不误覆底层做旧底色或法线，贴花随父物件根变换同步联动（蒙皮角色明确仅随根变换、不随单根骨骼变形），无 Z-fighting、无侧面拉丝（受法线角度与深度淡出控制）、在 `transparent_background = true` 下无透明黑边、在支持追踪的 WebGPU 镜面反射与 GI 中按相应采样尺度可见；白模（`clay`）与线稿（`line`）不受贴花影响。
  - **WHEN** 让同一擦伤穿过出厂喷号并加检修签，**THEN** 喷号随漆剥落，检修签覆盖旧痕。无底色的不规则油印只改变轮廓内糙度，纯法线铆钉只改法线。新场景放入两份组合后，各自保留局部修正、重映射内部目标，自身烘焙按条件复用，含外部遮挡的烘焙重算，编辑第一份不改变第二份。
- **AC-6 高阶 PBR 通道、材质关键帧与 Metal 16 纹理 / 8 存储缓冲硬红线**
  - **WHEN** 导入携带 Clearcoat / Sheen / Anisotropy / Transmission / Thickness 贴图与 `TEXCOORD_1` 的外部 GLB，配置体积吸收色与材质关键帧动画（如自发光或磨损层透明度随帧变化），并在**最重并发路径**（Realtime GI 视口含 5–8 投射灯双阴影遮罩与面光源 LTC + `SSRTraceNode.SSR` 16/16 追踪阶段 + `probe_rays` 7/8 存储缓冲 + 分层做旧 + 烘焙图 + 多个多通道贴花 + 扩展 PBR 贴图 + 透明/体积 + Bloom + 辅助对象）下于本机 Metal GPU 渲染导出，另在 WebGL2 按支持的光栅与屏幕空间路径复拍，**THEN** 外部高阶贴图与 `TEXCOORD_1` 完整还原不丢弃，不同帧导出准确反映材质关键帧且指纹不漏报，本机 Metal GPU 全部光栅与追踪阶段严格 `≤ 16` 纹理绑定且计算阶段严格 `≤ 8` 存储缓冲（无黑屏、无 NaN 块，设备支持且在预算内时不降级追踪），场景快照严格 `≤ 512 KiB`，全链路遵守 ADR-001 账号隔离。
  - **WHEN** 缓慢运镜并改变一项材质参数，**THEN** 连续播放、跳帧和离屏导出在同帧恢复相同材质状态，拉丝、法线细纹和喷号无滑动或异常闪烁。4K 原尺寸局部、透明叠底及各路径差异留证。

## 交付路线

见 `roadmap.md`，按可验证成果拆分为 **6 个串行子项（L0 → L1 → L2 → L3 → L4 → L5）**。

## 决策记录

| 日期 | 决定 | 为什么 |
|---|---|---|
| 2026-12-14 | 将 `scene-editor-3d` 遗留草稿 `scene-hdri` 吸收进本 Epic 的 L1（与工业硬表面 PBR 库合并） | Owner 拍板：避免在旧主干 Epic 零散开工，一次性闭环金属反射环境 + 工业硬表面材质基线 |
| 2026-12-14 | 将本 Epic 的材质节点/做旧图与 `scene-procedural-world` 的程序化世界统一为同一套无头声明式 `ShaderGraphIR v1` → TSL 编译器 | Owner 拍板：避免维护两套平行节点 IR 与编译器，一次沉淀底层算子并为远期可视化节点画布留好标准接口 |
| 2026-12-14 | 全部目标契约以独立 `ADD` 条目定义，不覆盖 `scene-render-quality` 等活动 Epic 持有的 `MODIFY` 契约 | 遵守 LTI 跨 Epic 契约隔离规则，确保 L0–L1 可在 Q5/Q6 收口期间并行筹备且零冲突 |
| 2026-12-14 | 确立「L0 有界技术穿刺先行」锁定 Metal 16 纹理 / 8 存储缓冲预算、无 UV 模型烘焙载体、分析式 TSL 贴花与 `hit.ts` 图求值策略 | 上述 4 项均涉及 Metal 硬件限额与 `render/trace` 架构上限，必须在写产品代码与冻结二进制格式前拿真机实测数据拍板 |
| 2026-12-14 | （红队评审修订）确认 `render/trace` 零新增纹理/存储缓冲复用策略（复用 3 张 `TraceMaps` 数组与单块 `TraceTables.node`）、收敛 `mm1` 为纯几何指纹、收口 HDRI 为 `asset` 上传与 `display` 缩略图、剔除 L5 会翻转透明队列的 `opacity` 动画通道、补齐 `replace_objects`/`restore` 单调 `binding_gen` 与 `SaveModelToLibrary` 引用收集 | 经独立 `critic` 对照源码红队评审，提前消除了 `SSRTraceNode.SSR` 16/16 纹理溢出、`probe_rays` 9/8 存储缓冲超限、`mm1` 自相矛盾、`complete`/`animation.set` 协议错配与历史恢复 `binding_gen` 倒退等 6 项 Blocker 与 5 项 Major 隐患 |
| 2026-12-15 | 按美术评审修订，采用器材箱六组样片。L0 增加分尺度遮罩、局部修正和分阶段贴花对拍，L1–L5 分批验收 | 把新品辨材、使用历史、指定返修和跨镜头复用分别验证，保留实测后再定格式的边界 |
