# Roadmap

## 子项

串行推进（`policy: serial`）：前一项结案并合回 `develop` 后，下一项才进入实施；后续子项可在前项实施期间提前准备提案与详细设计。L0a / L0b 是 Epic 级有界调查，不建子 Change、不合入产品代码，结论写入 `discovery/research/lookdev-spike.md` 后经 `lti epic revise` 回填，因此不占用串行实施名额。

**排序原则**：
- **L0 用实物与原型验证创作和成本，按阻塞关系拆两段并设时限**。先建立 [器材箱样片协议](design.md#器材箱样片与判定)。L0a 只回答 L2 开工所需的问题（U1 绑定与字节预算、U2 UV 布局与通道布局），L0b 回答 L3/L4 所需的问题（U3 贴花、U5 图求值与烘焙成本、U9 人机编辑与预览一致性、U10 跨设备压力预估与等质执行、U7 同槽返修与分阶段贴花），可与 L2 实施并行。每段开工时写明时限与退出条件，超时先回 Owner 收窄问题，不无限延长原型。
- **L1 先验新品再扩库，与 L0 并行**。吸收 `scene-hdri`，用四种基准材料验证灯光、尺度和反射，之后验 20+ 套素材。L1 只依赖 U4、U6，二者在 L1 详细设计内解决，不等 L0。
- **L2 先立不可变几何烘焙底座与表面求值骨架，再由 L3 消费**：L2 贯通「烘焙 UV 布局 → 按世界伸缩的浏览器 BVH 烘焙 → `MMAP` v1 不可变归档 + `creativestaging` 交接 + GC → 独立 `mesh_map:<object_id>` 单元 → `bake_mesh_maps` 客户端任务」，并用调试预览通道验证曲率、短程缝隙、中程 AO、厚度和运行时高度；同时建立 `evalSurface()` 与 `TraceTables.node` 段目录，后续子项只往里追加。
- **L3a 先验证通用材质创作，L3b 再交付做旧工作流**。两批都须有能操作的编辑入口和内置助手用例。前者验证完整表面混合，后者验证层和局部返修。L3 作为两批合称。
- **L4 贴花建立在 L3 统一表面组装与既有任意父子层级之上**：在做旧前和做旧后分别插入贴花求值，确保法线/糙度贴花能精准叠加在已有做旧表面上而不误覆底色，同时复用 `scene-assembly-and-grouping` 已交付的任意 `parent_id` 实现贴花随主体联动。
- **L5 收口物理 PBR 完整度与动画表达**：补齐外部高阶 PBR 贴图通道、`attenuation`、`TEXCOORD_1`、材质关键帧与光追清漆保真，为 Wave 2 `scene-cinematic-rendering`（Path Tracing / SSS）交出完备的材质数据模型。

| # | 子项 ID（暂定） | 优先级 | 本批成立的场景 | 消除的关键不确定性 | 依赖 | 交付契约 |
|---|---|---|---|---|---|---|
| L0a | `lookdev-spike-budget-and-baking`（Epic 级调查，非子 Change） | **P0** | **预算与烘焙载体穿刺（原型与报告留在 `discovery/research/lookdev-spike.md`，0 产品代码合入）**：<br>**美术对拍**。保留有尺度的实物参考及基准机位，比较合并与分离遮蔽，用标定板定容差并用留出样区复核。<br>1. **Metal 16 纹理与 8 存储缓冲满载压力测试**：覆盖**光栅阶段**（Realtime GI 5–8 灯双阴影遮罩 + 面光源 LTC + 贴图 + 烘焙图 + 贴花 + L5 扩展图，Workbench 8 阴影满载，以及 WebGL2 兼容路径含贴花表 `DataTexture`）与**追踪阶段**（`SSRTraceNode.SSR` 已 16/16 满载、`probe_rays` 已 7/8 存储缓冲及 Q5 Final Gather），实测零新增绑定复用 `TraceMaps` 3 张数组与 `TraceTables.node` 的真实绑定数与帧时，测定各后端单批容量与驻留峰值，为双材质、三表面与派生图的采样、暂存和双缓冲预留并记录余量；<br>2. **烘焙 UV 布局与通道布局基准**：在 2k 硬表面、80k 倒角件、500k–2M 高模（含无 UV、重叠 UV 与自带 `TEXCOORD_1`）实测 BVH 烘焙 WebGPU vs CPU Worker 耗时、UV 布局来源选择与 `xatlas` 生成上限、几何变体内存，以及 `render/trace` 扩展 `EXTRA_WORDS`（预留 L5 的 `TEXCOORD_1`）的内存开销；核定世界伸缩 `S` 的量化精度。 | U1、U2；在冻结 `MMAP` v1 字节布局、`EXTRA_WORDS` 布局与预算表前拿到真机 Metal + WebGL2 实测基线 | 无（以已交付 Q5 为基线，可与 Q6、L1 并行） | 无（经 Epic 修订回填 L2 参数与定案） |
| L0b | `lookdev-spike-surface-and-decals`（Epic 级调查，非子 Change） | **P0** | **表面求值与贴花穿刺（同上，0 产品代码合入）**：<br>**美术对拍**。比较羽化盒局部返修、前后两档贴花和无底色覆盖（样片 03、04、05 原型）。<br>1. **分析式 TSL 投影贴花 vs 网格裁剪贴花对照**：实测世界空间逆转置正交基底 RNM 法线混合、梯度钳制 `.grad()` 防折角糊边、纯法线铆钉/纯糙度油渍/4K 细字在光栅、透明背景、`render/trace/hit.ts` 及 WebGL2 `DataArrayTexture.grad()` 下的兼容性与帧时，定出贴花数组分桶档位；<br>2. **图求值**。对拍六层做旧、两种工业材质和三表面地貌。对比有界实时模板、静态分支预烘焙及混合方案，测同场多种图的冷暖编译、帧时、采样、显存峰值、修改至预览延迟、光栅与任意命中差异。<br>3. **协同返修**。验证共享分支分离、图层可逆操作、局部盒数量、保护区差分、由预览到写入的并发冲突和多份配方复制后 512 KiB 余量。 | U3、U5、U7、U9、U10。对拍强弱设备与跨单批容量的场景，验证等质慢速路径和预估误差。无法保真时登记执行缺口，不能删减需求通过验收 | 可与 L2 实施并行 | 无（经 Epic 修订回填 L3a/L3b/L4） |
| L1 | `scene-hdri-and-industrial-pbr` | **P0** | **HDRI 高动态环境（吸收原 `scene-hdri`）+ 20+ 套工业硬表面 PBR 材质库**：<br>1. `sky.kind = "hdri"` 完整落地：内置精选棚拍柔光箱 + 室内外 CC0 HDRI 清单（`hdris.json` + `creativectl hdris import/check` + `GET /api/v1/creative/scene-hdris/{file}`）；账号上传 `.hdr`/`.exr` 统一走 `target.kind = "asset"` 经 `creative_uploads` + worker 魔数/边界静态检验/60,000 亮度钳制/生成 512×256 色调映射 `role = 'display'` 预览图归档为 `hdri` 资产；<br>2. 支持 `rotation_deg`、`intensity`、`background_visible`、`background_blur`、`background_color`（持久化与 `Fingerprint` 省略默认值，确保既有锚定指纹测试零漂移；仅 `view.go` 读取层补齐），输入空间与无标记解释可查、临时检查灯光可恢复、4K/8K 背景直采相对同机位原图重投影无额外模糊、透明背景精确 `alpha = 0` 且保留 IBL 反射、不占 8 张人工灯阴影配额；提供「按 HDRI 最亮方向放置平行光」的辅助操作（生成普通平行光，占常规阴影配额）；`.exr` 首批只收无压缩 / RLE / ZIPS / ZIP；<br>3. 先验四种新品的尺寸与方向，再扩充 ≥ 20 套工业硬表面 2K CC0 PBR 材质（拉丝铝/不锈钢、阳极氧化、喷砂枪铁、铸铁、汽车烤漆、军用哑光漆、碳纤维、工程塑料、橡胶、工业防滑钢板等），扩展 `paint`/`plastic`/`rubber`/`composite` 品类与助手 `search_assets`/`read_asset` 内置检索（AC-1）。 | HDRI `.hdr`/`.exr` 在 Go worker 的纯 Go 解析边界与缩略图色调映射观感；HDRI 亮度标定与 AgX 曝光默认值对齐；单场景图片与导入上限（`import.go` 64 张）是否调整（U4）。 | 无（与 L0a/L0b 并行；U4、U6 在 L1 详细设计内解决） | `glossary: ADD HDRI 环境贴图`<br>`data: ADD HDRI 环境配置与内置库`<br>`data: ADD 工业硬表面内置材质扩展`<br>`api: ADD 读取内置 HDRI 与环境上传` |
| L2 | `scene-mesh-map-baking` | **P0** | **浏览器端网格几何特征烘焙底座、表面求值骨架与 `bake_mesh_maps` 闭环**：<br>1. 烘焙 UV 布局（现成不重叠 UV0 / `TEXCOORD_1` / `xatlas` 保三角形序 UV2，按 `(模型键, uv_layout_key)` 派生共享几何变体，物件数据不写进共享几何）；按服务端冻结的世界伸缩 `S` 在米制空间实现 Curvature / Cavity / AO / Thickness 烘焙（WebGPU 加速 + CPU Worker 确定性回退），运行时另算高度，提供通道独显，按 L0a 结论产出 `MMAP` v1（仅 `atlas_2d`），一次规划 `render/trace` `EXTRA_WORDS`（预留 L5 的 `TEXCOORD_1`）并只递增一次 `BUILDER_VERSION`；<br>2. 建立 `materials/surface.ts` 的 `evalSurface()` 与 `TraceTables.node` 段目录，现有材质行迁入其中且存量画面逐像素不变；烘焙图分辨率分桶数组计入图片预算，提供能力探测与峰值计量，验证分批烘焙；<br>3. 复用 `creative_uploads(target="staged", declared_kind="mesh_map")` + worker 魔数/边界静态检验 + `creativestaging.Lock/Consume` + `creative_document_content_refs` + `creativemedia/gc.go` 闭环（拒绝经通用候选/画布入口采纳）；<br>4. 服务端几何权威指纹 `mm1:<sha256>`（含沿祖先链求得的世界伸缩 `S`）、布局键核对、独立质量判定与出图前检查、独立并发单元 `mesh_map:<object_id>`（含 `remove_objects`/`replace_objects` 联动清理与历史恢复 `binding_gen = max(cur, restored) + 1` 防倒退），基于迁移 `0089` 重建触发器并扩展 `complete(outcome)` 与 `bake_mesh_maps` 内置助手闭环（AC-2）。 | `MMAP` v1 校验边界与跨设备本地缓存/拉取耗时；无 UV 代码模型生成 UV2 的接缝膨胀防渗色效果；多实例共享几何变体与缩放父组失效；`model.faces` 零破坏验证。 | L0a；L1 结案（串行） | `glossary: ADD 网格几何烘焙图`<br>`patterns: ADD 网格几何特征烘焙与复用`<br>`architecture: ADD 网格烘焙与材质 LookDev 底座`<br>`data: ADD 网格几何烘焙缓存与绑定`<br>`data: ADD 网格烘焙客户端任务`<br>`api: ADD 网格烘焙提交与任务接口` |
| L3a | `scene-material-graph` | **P0** | 参数面板与内置助手都能从两套材料创建、解释、调整、撤销和存库。交付纯材质模块、注册表、差量命令、完整表面混合、通道选择、输入空间、可重建派生缓存、跨设备等质执行、视口和导出的场景压力报告和资产引用。用三表面地貌检验通用性。 | 同一图在光栅、追踪及离屏可执行，冷启动可重建。验证 AC-4、AC-7 和 AC-8 的静态检查与写入冲突 | L2、L0b，按 Q6 最新基线接入 | `glossary: ADD 材质图与实例`<br>`patterns: ADD 共享着色器编译核与表面求值`<br>`data: ADD 材质图与实例绑定`<br>`api: ADD 材质图查询与差量编辑`<br>`api: ADD 场景渲染压力预估` |
| L3b | `scene-layered-weathering-materials` | **P0** | 图层视图、六层实时基准、12+ 智能配方、同槽局部增强与排除、积尘固定、通道独显。内置助手在临时候选上比较、看图、修改、应用和回看，按授权制作轻量版。 | 非线性图保真，保护区差分、异步迟到、手工修改、配方与成品保存语义。验证 AC-3、AC-8，复跑 AC-4、AC-7 | L3a | `data: ADD 做旧节点与局部修正`<br>`api: ADD 材质候选预览与回看` |
| L4 | `scene-projected-decals` | **P0** | **分通道表面投影贴花系统 + 内置工业贴花包 + 助手精准贴附**：<br>1. 新增场景物件 `kind = "decal"`（支持利用既有任意 `parent_id` 挂接目标物件根变换随动、明确不随骨骼蒙皮变形；支持 `target_mode`/`target_object_ids`/`target_slots` 过滤、深度与法线角度淡出、排序优先级 `sort_order`）；<br>2. 按 L0b 对拍定稿的贴花方案（首选前向分析式 TSL，世界空间逆转置正交基底 RNM 混合 + 梯度钳制显式 `.grad()` 防折角糊边与 WGSL 分叉 NaN + 复用 `TraceMaps` 与 `TraceTables.node` 零新增追踪绑定 + WebGL2 兼容）实现做旧前后两档、独立覆盖遮罩与分通道混合权重（BaseColor / Normal / Roughness / Metalness / Emissive），同步贯通 `render/trace/hit.ts` 反射/GI 与 `transparent_background = true`；<br>3. 交付内置工业贴花包（`decals.json` + `creativectl decals`：警告标识、编号数字、铆钉、螺栓、散热孔、面板缝、焊道、弹痕、油污刮痕），支持从资产库与画布生图选图，开放 AI 助手声明式贴花创建与微调。与 CG-06 联验组合双副本、内部目标重映射和烘焙复用（AC-5）。 | 曲面/倒角边缘投影防拉伸与 4K 细字清晰度；多贴花叠放排序确定性；WebGL2 兼容层下 `DataArrayTexture.grad()` 与帧率。 | L3b，组合重放需 CG-06 组合库 | `glossary: ADD 表面投影贴花`<br>`patterns: ADD 表面投影贴花渲染与追踪一致`<br>`data: ADD 表面投影贴花物件与内置贴花库`<br>`api: ADD 贴花命令与内置贴花读取` |
| L5 | `scene-pbr-channel-completeness` | **P1** | **高阶 PBR 贴图通道、体积吸收色、`TEXCOORD_1` 与材质关键帧**：<br>1. 新增 `principled@1` 体积吸收色（`attenuation_color`、`attenuation_distance`）与高阶扩展贴图通道（Clearcoat / ClearcoatRoughness / ClearcoatNormal / SheenColor / SheenRoughness / Anisotropy / SpecularIntensity / SpecularColor / Transmission / Thickness），浏览器端自动按需通道打包守住 Metal 16 纹理红线；<br>2. 解除 `import/convert.ts` 对扩展贴图与 `TEXCOORD_1`（含 `uv1` 的 `KHR_texture_transform`）的丢弃，支持每张贴图声明 `uv_channel: 0 \| 1`，并同步评估 `import.go` 贴图上限（联动 U4）；<br>3. 在 `channels.json` 开放安全不切换透明队列的核心材质与做旧层关键帧通道（`emissive_intensity`、`roughness`、`color`、`layer.<id>.opacity`，采用无歧义后缀解析 + `EvaluateAt` 深拷贝），并在 `render/trace/hit.ts` 补齐清漆高光与吸收色调近似，复测慢运镜、材质变化与跳帧一致（AC-6）。 | 高阶扩展贴图与分层做旧+贴花同时开启时的极端 Metal 16 纹理边界；动态材质关键帧对 `TraceTables` 按帧刷新的性能与渲染指纹一致性。 | L4 | `data: ADD 高阶 PBR 贴图与体积吸收通道`<br>`api: ADD 高阶 PBR 通道命令与关键帧扩展` |

### 验收责任

- 每个子项完成时按各自 `proposal.md` 与 `AGENTS.md` 分层门禁执行定向单测、集成测试与真实浏览器 E2E（含本机 Metal GPU 16 纹理检查与 WebGL2 兼容对照），由 Owner 明确接受后结案。
- 以下主观影视质感与硬表面 LookDev 关键项**必须由 Owner 实机交互或并排看图盲评把关**，自动化测试通过不等于验收通过：
  - **L0a / L0b**。先定实物、样片、对照变量、留出样区与证据格式。L0a 给出 U1/U2 的实测取舍，L0b 给出 U3/U5/U7/U9/U10 的实测取舍；各自按开工时写明的时限与退出条件结束，经 Epic 修订回填。原型结果不得代替产品验收。
  - **L1**。01、02 与 06 透明叠底。新品不加做旧也能辨材，换光不改底色。HDRI 的色彩解释、照明、反射和背景分开验。
  - **L2**。03 的几何信号。含无 UV 模型、自带 `TEXCOORD_1` 的导入件、不同尺度倒角和可移走邻件。检查窄槽与大面遮挡分离、UV 接缝、三角斑点、设置变化、质量升级、无可用 UV 布局时的提示；同一模型多实例只多一份几何变体，缩放父组使绑定过期，平移旋转不过期；接入 `evalSurface()` 后存量场景画面逐像素不变。
  - **L3a**。双材质端点、三表面接缝、分支复用、冷热缓存及授权负例。按 AC-9 验证宽窄批次、预估区间与无执行器行为。
  - **L3b**。03、04 的涂层损伤、遮罩对照和同槽返修。开盖后积尘固定，通用配方不复制旧位置。验证滑块与受支持的反射路径。对照助手两版预览、手工接手和冲突后的结果，检查受保护区域。验证 AC-9 的授权范围、轻量候选与恢复。
  - **L4**。复拍 03、04，补 05 和 06。用实际贴花复验 AC-8 的保护区与依赖过期。喷号与检修签分阶段，无底色油印和纯法线铆钉通道独立，贴合准确。双副本互不污染，黑白灰底和外景无色边。验证贴花超单批后无遗漏且顺序不变。
  - **L5**：05 慢运镜与同帧复现，外部高精 GLB（带 Clearcoat / Sheen / Anisotropy / 厚玻璃吸收色）的导入还原度与材质关键帧过渡观感。复验 AC-9 的动画成本估算、慢速导出和同帧保真。
- L5 归档后，按本 Epic `proposal.md` AC-1 至 AC-9 执行整体验收，逐项记录样片差异与未通过原因。人片遮挡和阴影接收面由 `cg-composite` 就绪后联验，不提前认领。

## 与其他 Epic 及活动变更的关系

- **`scene-editor-3d` 遗留草稿 `scene-hdri`（`draft`，无方案文件）**：已由 Owner 2026-12-14 决定吸收进本 Epic 的 L1；Owner 2026-12-15 激活本 Epic 时已同步放弃原 `scene-hdri` 草稿，不再在 `scene-editor-3d` 下维护。
- **`scene-procedural-world`（探索）**。L3a 提供公共节点描述、纯算子、拓扑与类型校验、内部 IR 和 TSL 生成。材质声明 `material_surface`，未来天空自行声明 `world_sky`、光路输入与 PMREM 输出。共享前端不强制相同存档或执行计划。若天空先开工，通过依赖或 Epic 修订对齐模块归属。
- **`scene-render-quality`（`active`，Q1–Q5 已结案，Q6 已批准）**：
  - 本 Epic 全部契约采用独立 `ADD` 条目，不覆写其持有的 `architecture: MODIFY 场景模块`、`patterns: MODIFY 场景着色写法`、`data: MODIFY 场景文档`；Q6 结案释放后，对尚未交付的子项经 Epic 修订把 `sky.kind = "hdri"`、`scene.material_graphs 与 slot.graph_id`、`kind = "decal"` 等场景文档增量改写为对 `data: 场景文档` 的 `MODIFY`；已按 `ADD` 交付的小节在后续修订中归并，避免场景文档结构长期分散在多个 ADD 小节；
  - L0a / L0b 调查与 L1 HDRI 可与 Q6 并行准备；L2 建立 `evalSurface()` 与 `TraceTables.node` 段目录、L3/L4 扩展 `hit.ts`，均建议在 Q6 合入并核对最新追踪基线后合流，减少 `hit.ts` 合并冲突。
- **追踪层的其他扩展方（`scene-procedural-world`、`scene-simulation-system` 等）**：L2 交付后，`TraceTables.node` 段目录与 `evalSurface()` 闭包字段由本 Epic 维护；其他 Epic 需要追踪表新段或闭包新字段时按目录追加，在各自设计中登记段 ID，不改写他人段。
- **`scene-exposure-dynamic-range`（`approved`）**：其交付的 `tone_mapping_look` 与 `local_exposure` 在 `sky.kind = "hdri"` 下天然生效，增强大光比棚拍 HDRI 的高光过渡，无契约冲突。
- **`scene-assembly-and-grouping`（`active`，子项 1 任意父子层级与合并模型已结案，子项 2 组合资产已批准）**：
  - L4 `decal` 物件直接受益于子项 1 已交付的任意 `parent_id` 与 `shown(o)` 级联显隐/子树删除，支持直接挂在任意硬表面模型或零件下随动；
  - 子项 2 负责组合存放主流程。LookDev L4 负责贴花、局部修正与烘焙绑定增量，在其详细设计前对齐组合库届时基线。按 [契约](contracts.md#data-add-表面投影贴花物件与内置贴花库) 增补类型、内部 ID、引用与重烘。若组合库尚未就绪可先验证单场景投影，双副本联验保持待完成，不能据此通过 AC-5 或 A2。
- **`scene-agent-modeling`**。M1 提供数值诊断与原机位局部回看。M2 首批覆盖圆角基础体、轮廓倒角和受限扫掠，定稿时列出方向性材质的 UV、法线与退路，通用自动 UV、加权法线须另经验证。L2 独显烘焙信号，L3 独显遮罩与表面通道。UV2 仅用于烘焙。定向材质用可控映射的标准件或导入模型验证，不假设建模专项已有这些调试通道。
- **`scene-simulation-system`（`active`）**：双方共享同一套 `creative_uploads` + worker 校验 + `creativestaging` + `creativemedia/gc.go` + 独立绑定单元（`simulation_cache:*` / `mesh_map:*`）工程范式，互不覆盖契约；在共享文件（如 `creative_scene_jobs` CHECK 迁移、`creativemedia/gc.go` 白名单、`creative_agent_tool_tasks` 触发器）按合入 `develop` 时的最新基线顺次叠加。
- **`creative-mcp-server`**。内置助手在 L1–L5 分批验证。外部 MCP 助手按实际可用的工具、能力协商、客户端任务认领与等待能力联验 `edit_scene`、`bake_mesh_maps` 和结果回看，不能只凭某个子项合入认定可用。

## 远期演进（不在本 Epic）

- **节点画布、三维绘制、地形创作**。画布读取同一张图，位置、缩放与选区独立保存。笔刷可产出带空间和修订的遮罩输入，后续再设计笔触、撤销与分块。地形可接入权重图和分块坐标，另验跨块连续性、虚拟纹理及不同细节层次。三者均不在本期承诺内。
- **`per_vertex` 烘焙载体**：为超出 UV 布局生成上限的无 UV 高模设计按实例的顶点数据通道（不写入共享几何与追踪 BVH 缓存）后再引入。
- **Path Tracing、次表面散射（SSS）与微置换（Displacement / POM）**：由 Wave 2 `scene-cinematic-rendering` 经 `evalSurface()` 表面闭包消费本 Epic 统一后的材质分层、贴花与高阶 PBR 定义。
- **UDIM 多象限贴图与 MaterialX / OpenUSD 材质导入导出**：由 Wave 4 `scene-assets-and-grooming` 承接。
