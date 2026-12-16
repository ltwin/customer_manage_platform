# Epic 技术方案

> 2026-12-16 修订草案。v1 已批准，以下变动尚待审阅。L3 表示 L3a 与 L3b 两批。
> - **通用材质域**。源图表达配方，实例表达放置与覆写，编译计划负责适配设备。参数、图层、Agent 和未来画布都使用同一套查询、校验和操作，参见「关键机制 3」。
> - **单一表面求值 + 追踪零新增绑定 + 光栅按后端核算，严守 Metal ≤ 16 纹理与 WebGPU ≤ 8 存储缓冲红线**：分层做旧、贴花与 L5 通道统一收敛到 `evalSurface()` 表面闭包，光栅与 `render/trace/hit.ts` 调用同一模块（见「关键机制 5」）。现行 `SSRTraceNode.SSR` 已占满 `16/16` 纹理、`probe_rays` 已占 `7/8` 存储缓冲，追踪端严禁新增绑定——L2 `mesh_map`、L3 图输入及派生图与 L4 贴花**复用既有 3 张 `TraceMaps` `Texture2DArray`**，L3 层参数与 L4 贴花元数据写入**分段化的 `TraceTables.node`**（分段布局由本 Epic 统一维护）。光栅端按 WebGPU 与 WebGL2 分列核算绑定数，并同时核算字节：共享数组按分辨率分桶，计入现有图片预算。
> - **不可变网格烘焙归档（`MMAP` v1）与世界伸缩指纹**：浏览器端基于现有 BVH 烘焙几何特征（WebGPU 加速 + CPU Worker 确定性回退），经 `creative_uploads(target="staged")` → `creative-worker` 魔数/边界静态检验 → `creativestaging.Lock/Consume` 归档为不可变 `mesh_map` 修订。**烘焙 UV 布局与物件烘焙图分离**：布局按模型几何确定、可跨实例共享，运行时按 `(模型键, uv_layout_key)` 派生几何变体；物件烘焙图只存纹素。v1 只用 `atlas_2d` 载体。`mm1:<sha256>` 哈希几何身份与物件**世界线性变换的伸缩部分**（极分解，含全部祖先），质量参数作绑定元数据不进 `mm1`；`mesh_map:<object_id>` 单元在 `remove_objects` / `replace_objects` 联动清理，历史恢复强制 `binding_gen = max(cur, restored) + 1` 防倒退。
> - **分通道分析式前向 TSL 投影贴花（世界空间正交基底 + 梯度钳制 `.grad()`）**：首选在做旧前后两处通过有界贴花表按局部 OBB 解析评估分通道混合（BaseColor / Normal / Roughness / Metalness / Emissive），采用世界空间逆转置正交基底做 RNM 法线混合（光栅侧转换至视图空间 `normalNode`）防非均匀缩放畸变，对投影梯度 `(dUdx, dUdy)` 施加最大幅度钳制防折角糊边与 WGSL 分叉 NaN，复用同一 TSL 函数进入 `render/trace/hit.ts`（显式限定蒙皮角色仅随根变换、不随单根骨骼变形）。
> - **完整吸收 HDRI 并严格保持锚定指纹与资产引用闭环**：`sky.kind = "hdri"` 支持内置精选 CC0 HDRI 与账号通过 `target.kind = "asset"` 上传的 `.hdr`/`.exr`（worker 魔数检验 + 60,000 线性钳制 + `role = 'display'` 512×256 色调映射预览图 + 资产库），持久化编码与 `Fingerprint` 省略默认值以保持既有锚定指纹测试零漂移（仅读取视图层 `view.go` 补齐），4K/8K 背景直采原等距圆柱图、IBL 走 PMREM，且不占用 8 张人工灯阴影配额。

## 设计上下文

- 需求、范围、整体验收标准（AC-1 至 AC-6）见 `proposal.md`；6 期串行交付路线（L0 → L5）与验收责任见 `roadmap.md`；版本规划与全局波次依赖见 `.lti/releases/2026-12-14-scene-cinematic-cg/plan.md`。
- 本方案建立在仓库已交付契约与源码之上（`.lti/contracts/architecture.md`、`data: 场景文档`、`data: 模型内容`、`data: 材质资产`、`data: 内置贴图库`、`data: 场景客户端任务`、`data: 场景任意父子层级与合并模型`、`patterns: 场景着色写法`、`patterns: 关键帧求值`、`frontend/src/creative-scene/materials/` 与 `render/trace/`），下文仅写本 Epic 增量。
- 共享决定吸收：与 `.lti/features/2026-12-04-scene-procedural-world/discovery/brainstorm.md` 共用 TSL 节点函数库、`ShaderGraphIR` 内部类型与校验内核及纯 TSL 编译核（L3a 交付材质域，天空域自行定义创作格式和执行策略）；正式吸收并取代 `scene-editor-3d` 遗留的未开工草稿 `2026-11-02-scene-hdri`。
- **采用方案**：
  - 渲染、HDRI PMREM 烘焙、网格几何特征烘焙、贴花数组打包与高阶 PBR 通道打包全部在浏览器端完成；服务端负责 Schema 校验、目录管理、权威 `bake_input_fingerprint`、`creative_uploads` 暂存静态检验、`creativestaging` 交接、`bake_mesh_maps` 客户端任务编排与渲染指纹；
  - WebGPU 与 WebGL2 双后端均支持 HDRI、已归档网格烘焙图读取渲染、分层做旧材质、投影贴花与高阶 PBR 通道；网格烘焙在 WebGPU 走 GPU 加速、在 WebGL2 走确定性 CPU Worker 回退，双端使用相同种子与采样约定；`render/trace/hit.ts` 追踪层一致性沿用既有 WebGPU 专属规则。
- **待验证假设**（L0 先验证影响格式与创作的选择，其余按「未决事项」U1–U10 收口）：
  - Metal 单着色阶段满载路径（含光栅双阴影遮罩/LTC、Workbench 8 阴影以及 `SSRTraceNode.SSR` 16/16 纹理、`probe_rays` 7/8 存储缓冲、Q5 Final Gather）下的精确绑定数与等质合包与分批执行策略，WebGL2 兼容路径（macOS 上经 ANGLE 运行于 Metal，同为 16 个纹理单元）的绑定数，以及分桶纹理数组的字节预算（U1）；
  - 烘焙 UV 布局的来源优先级（现成不重叠 UV0 / `TEXCOORD_1` / `xatlas` 生成）、生成 UV2 的面数上限与 `xatlas` WASM 内存上限、按布局派生几何变体的内存开销，以及 `render/trace` 扩展 `EXTRA_WORDS` 的内存开销（U2）；
  - 分析式前向 TSL 贴花 vs 网格裁剪贴花在 16 叠层帧时、4K 细字清晰度、折角梯度钳制及 Three r186 WebGL2 `DataArrayTexture.grad()` 上的实测表现，以及贴花数组的分辨率分桶（U3）；
  - 单场景账号引用图片上限与 `import.go` 外部导入上限（当前均为 64）是否需放宽及与 `TraceMaps` 显存预算的联动（U4）；
  - 六层做旧、双材质和三表面图（含 3D 噪波）在光栅、SSR 追踪片元、`probe_rays` 计算与 Final Gather 中逐命中点求值的寄存器压力、冷编译耗时与帧时，以及跨批次保真验证（U5）；
  - `.hdr` / `.exr` 在 Go `creative-worker` 的零 CGO 纯 Go 解析库选型、魔数嗅探与压缩子集边界（U6）。
  - 艺术家能否在同槽定点返修，局部位置如何随成品保存，做旧前后的贴花是否可独立控制，以及组合放置的交接方式（U7–U8）。
- **后续增强（不在本 Epic）**：
  - 多散射闭包、任意用户着色器、跨资产实时链接，以及大地形分块与虚拟纹理。
  - `per_vertex` 烘焙载体：需要先设计按实例的顶点数据通道（不写入共享几何），用于超出 UV 布局预算的无 UV 高模；
  - 可视化节点连线画布 UI；
  - 3D 手工笔刷蒙版绘制；
  - 次表面散射（SSS）、真实几何微置换（Displacement / POM）与 Path Tracing（Wave 2 `scene-cinematic-rendering`）；
  - UDIM 多象限贴图与 MaterialX / OpenUSD 交换（Wave 4 `scene-assets-and-grooming`）。

### 器材箱样片与判定

L0 选择一只有实物参考的摄影器材箱，保留全景、锁扣和编号特写，量出箱宽、包边、倒角与字高。左右锁扣共享同一材质槽，箱盖可独立开合。保存标尺、模型版本、机位、画幅、焦距、曝光、灯位、环境修订、采样与种子。另备无 UV 代码模型、有 UV 导入件和带 1、3、10 毫米倒角的标定板。原型图与数据入 L0 的 `discovery/research/lookdev-spike.md`，产品样片在对应子项复拍。

| 样片 | 如何拍 | 美术通过条件 |
|---|---|---|
| 01 白模与新品 · L1 | 锁相机，先拍白模。换上材质，清空做旧。让一条大面积柔光的倒影掠过面板和转角 | 平面反射平顺，倒角亮带不断裂。侧光看得出制造方式，橡胶和黑塑料在相近明度下仍可分辨 |
| 02 换光 · L1 | 保持材质、模型和机位。用灰球和镜面球记录棚光、侧逆光和最终场景。每套灯预先标定曝光，同套对照保持不变 | 拉丝方向跟着零件走。高光随光位改变，纹理不随镜头游走。关闭辉光、局部曝光和景深仍成立，再开成片设置复查 |
| 03 使用两年 · L2–L4 | 右锁扣常开，左锁扣少用。锁扣下方避雨，凹槽留垢。让刮痕跨过出厂编号，最后加检修签 | 接触处先磨亮，局部才露底。大面留出安静区域。碰伤切断旧编号，检修签仍完整。铝和橡胶无钢锈。横放、竖放生成积尘，开盖后旧尘附着在原处 |
| 04 指定返修 · L3–L4 | 给创作者和助手同一句指令「只减淡右锁扣外沿的磨损，保留中心的磕伤，左边和编号不动」 | 同一材质槽内能完成，指定区域确有变化。前后遮罩差分只落在指定区域（含羽化带），可撤回，重开后结果还在。间接光变化单独判断 |
| 05 第二个镜头 · L4–L5 | 在新场景放两份组合，编辑其中一份，转向、靠近镜头，再看画外镜面中的箱子 | 另一份不受影响。编号仍在正确面板，旧伤随道具走。印刷品边缘、细小划痕和油渍没有明显串色、整块消失或错误投到邻件 |
| 06 摄影合成 · L1、L4 | 先把透明导出叠到黑、白、灰底及一张真实外景上。人片和阴影接收面就绪后，再做一次有遮挡的合成 | 不露黑边、亮边或底色。光向和高光形状与原片一致，接触阴影让物体落地。全图缩小时道具细节不抢人物视线 |

每次保存最终视口、同机位 4K 全图、原尺寸裁切和当期可用的遮罩。先按交付尺寸判断轮廓、光比和注意力，再放大找原因。盲评时隐藏预设名并打乱新旧图顺序。每次只改变一个因素，按材质辨识、使用逻辑、指定返修、复用四项分别判定。出现局部无法修改或复用丢失，不能用其他项的高分抵消。

L0 用标定板先定差分容差、最小可辨字高及成本预算，再用留出的器材箱区域复测。记录失败样片与原因。区分原型证据和正式验收，依赖尚未交付的部分标待联验。L4 复测 04 时加上编号。L5 在 05 加入缓慢运镜和一次材质参数变化，逐帧检查拉丝、法线细纹、印字与窄高光，核对播放、跳帧和离屏同帧。06 的人片和接触阴影由 `cg-composite` 就绪后联验。

**光照与颜色**。先用面光源和黑白平面调亮带位置、宽度与暗边，保持底色与相机曝光不变。反射卡穿帮时记录是否需要仅反射可见选项。临时检查灯光覆盖保存在视图中，退出、取消或切换文档均清理覆盖，恢复镜头环境、灯光、曝光与后处理，不改场景修订或正式导出。复拍使用记录的独立场景配置。参考图保留基础显示变换，另存带观感审片图。L1 按契约解释输入空间并在线性工作空间生成 IBL。8192 宽的全景在水平视场 60° 的赤道上约覆盖 1365 个源像素。以同机位、相同过滤和显示设置下的原图重投影作清晰度参考。实景底片由合成专项处理。HDRI 不自带太阳，户外全景因此没有硬阴影；L1 提供「按 HDRI 最亮方向放置平行光」的辅助操作，生成的是普通平行光物件，占用常规阴影配额、可编辑可删除，HDRI 本身仍不占配额。亮度超过 60,000 钳制的太阳区会损失能量，内置条目的 `ev_offset` 标定时一并记录。

## 领域模型与业务规则

### 共享概念

| 概念 | 含义与身份 | 不是什么 |
|---|---|---|
| HDRI 环境贴图（`hdri`） | 高动态全景等距圆柱环境图（内置目录 `hdris.json` 的 `builtin_id` 如 `studio_softbox@1`，或账号不可变 `creative_contents.kind = 'hdri'` 修订 `ccrv_…`），驱动场景 `sky.kind = "hdri"` 的背景画面、IBL 环境光照与镜面反射 | 不是普通 8-bit SDR `image`；不自动生成平行太阳光，不触发物理天空 EV100 测光体系 |
| 网格几何烘焙图（`mesh_map`） | 针对场景中单个 `primitive` 或 `model_instance` 烘焙的几何特征集（Curvature 凸凹曲率、短程 Cavity、中程 AO、Thickness 局部厚度，高度运行时另算），封装为 `MMAP` v1 二进制容器并归档为不可变内容修订（`creative_contents.kind = 'mesh_map'`），由 `scene.mesh_map_caches[object_id]` 按独立单元 `mesh_map:<object_id>` 绑定。纹素按所引用的烘焙 UV 布局排列 | 不是修改后的 GLB 模型文件（绝不覆盖 `model` 修订或打乱 `model.faces` 三角形索引）；不是可单独跨场景拖入画布的资产库素材；不写入按模型共享的几何 |
| 烘焙 UV 布局（`uv_layout_key`） | 为烘焙图提供不重叠展开的一套 UV，身份 `uvl1:<sha256>` 由几何身份、各子网格拓扑指纹、UV 来源（`uv0` / `texcoord1` / `generated`）与展开算法版本决定，与物件变换无关。生成的 UV2 内嵌在每个使用它的 `MMAP` 中（修订自足），运行时按布局键去重，同模型实例共享同一几何变体 | 不是物件级数据；不是定向拉丝所需的表面映射（那仍由材质 `mapping` 与模型 UV0 决定） |
| 权威烘焙输入指纹（`bake_input_fingerprint`） | 由服务端在已确认场景修订上计算的几何输入指纹 `mm1:<64位小写hex SHA-256>`，覆盖几何身份（模型修订 ID 或基础体类型+参数）、物件世界线性变换的伸缩部分 `S`（对含全部祖先的 3×3 线性部分 `M` 做极分解 `M = R·S`，`S` 为对称正定矩阵，按固定精度量化），以及当 `include_scene_occluders = true` 时的自身与静态场景遮挡体世界变换/几何身份（不哈希 `resolution`/`samples`/`radii_m` 等烘焙质量元数据） | 不是渲染指纹（不看 `material_slots`、灯光、相机、环境；在 `include_scene_occluders = false` 时不看物件及祖先的平移与旋转，但祖先缩放会改变 `S`） |
| 共享着色器编译核 | 跨域复用的算子、类型、验证、内部 IR 与代码生成，执行计划由各域选择 | 不依赖面板和资产库 |
| 材质配方、实例与层 | 场景以内容摘要去重存放不可变的材质图。槽按引用读取、按实例调整。层是有稳定 ID 的表面节点，几何遮罩按目标重新求值 | 不为图层、画布和助手维护平行存档 |
| 表面投影贴花（`decal` 物件） | 场景树中 `kind = "decal"` 的投影盒物件（ID `sobj_…`），以局部包围盒（默认 `[-0.5, 0.5]^3` 沿局部 `-Z` 投射）向目标表面分通道混合 BaseColor / Normal / Roughness / Metalness / Emissive；支持挂接为任意几何物件的子级随动 | 不是真实三角网格几何体（不入 `clay`/`line`、不产生实体碰撞、不产生几何 Z-fighting） |

### 网格烘焙缓存状态与并发语义

沿用仓库在 `scene-simulation-system` 中已验证的正交双态模式：
1. **烘焙数据态（服务端实时按权威 `bake_input_fingerprint` 计算）**：
   - `missing`：`scene.mesh_map_caches[object_id]` 无绑定或 `cache_revision_id == null`；
   - `valid`：已绑定 `cache_revision_id` 且 `binding.input_fingerprint === current_input_fingerprint`；
   - `stale`：已绑定旧缓存但几何、尺度或（当开启场景接触 AO 时）遮挡体发生变化（撤销回到旧修订时自动恢复 `valid`）。
2. **烘焙任务态（与数据态正交）**：`idle` / `running {source: "local" | "job", job_id?, progress_0_1}`。对已 `valid` 物件重烘若失败或取消，原 `valid` 绑定完好保留。
3. **请求匹配**。`valid` 只回答几何能否沿用。按契约另比较解析后的半径、种子、算法版本、采样、场景遮挡口径、实际分辨率与 UV 布局。只有两项均满足才允许 `skipped_valid`。调半径或从 512 升到 2048 触发新烘焙，未成功前保持旧图可预览。

### 核心业务不变量

- **LD-I1 严守 Metal 单着色阶段 ≤ 16 纹理与 WebGPU ≤ 8 存储缓冲红线**：
  - **追踪与计算阶段零新增绑定**：现行 `SSRTraceNode.SSR` 已占满 `16/16` 纹理、`probe_rays` 已占 `7/8` 存储缓冲；本 Epic 的 `mesh_map` 线性 RGBA、L3 图输入及派生图与 L4 贴花贴图在追踪端一律复用现有 3 张 `TraceMaps` `Texture2DArray`（贴花层做边界 clamp/padding 防 `RepeatWrapping` 渗色），L3 分层参数与 L4 贴花元数据全部合入既有单块 `TraceTables.node`（经 header 偏移读取）；
  - **光栅阶段满载守线**：完整计入双阴影遮罩（Realtime GI 5–8 灯）、面光源 `LTC_HALF_1/2`、透射背景、打包 Mesh Map 共享数组、共享贴花数组与 L5 扩展打包图，并在 L0a 实机 Metal 确认 Workbench 满 8 阴影极端组合下的等质合包与保留全部阴影的分批规则。
  - **按后端分列**：WebGL2 没有存储缓冲，每物件 LookDev 参数与贴花表改由 Uniform 或 `DataTexture` 承载，后者占纹理单元。WebGL2 在 macOS 上经 ANGLE 运行于 Metal，同样只有 16 个纹理单元，须单列核算（见「关键机制 1」表 B）。
  - **按设备规划驻留量**：`Texture2DArray` 各层必须同尺寸，共享数组按分辨率分桶（512 / 1024 / 2048），单个材质变体只绑定一个桶；全部数组字节计入 `materials/images.ts` 的现有图片预算。
- **LD-I2 创作源唯一**。写入版本化材质图，层视图从显式节点投影。内部 IR 可独立演进。编译产出的全部 TSL 图严格满足：① `toVar()` 全位于 `Fn(() => { ... })()` 内；② 无墙钟时间与非确定性随机；③ 禁止分叉控制流内隐式导数采样；④ 使用 `tex.size()` 须显式 `ivec2(tex.size()).toConst()` 兼容 WebGL2。
- **LD-I3 参数微调零着色器重编译且材质实例不按物件克隆**：已选计划的动态部分采用有界模板，参数走 Uniform 与 `TraceTables.node` 的材质参数段；每物件差异量（`meshMapLayerIndex`、`decalSlice(offset, count)`、`localBBoxMinY/MaxY`）经 `objectGroup` 每物件 Uniform / 共享 `ObjectLookDev` 缓冲（WebGL2 为 Uniform 或 `DataTexture`）与所属分辨率桶的 `MeshMapArray`（`Texture2DArray`）间接传递，不写入 `instances.ts` 的 `keyOf`。分辨率桶进入材质键，结构、桶或静态布局变化可重编，拖动滑块 0 次 WGSL/GLSL 重编译。
- **LD-I4 烘焙不改写原始 GLB、不破坏 `model.faces` 索引，也不把物件数据写进共享几何**：`mesh_map` 归档为独立不可变内容修订（`MMAP` v1），通过 `(mesh_path, primitive_index, topology_fingerprint)` 精确对齐原网格。模型几何按模型键全局共享（`models/cache.ts`：同一模型被多个实例使用时内存中只有一份），追踪 BVH 缓存也按几何键复用，因此只有与物件无关的**烘焙 UV 布局**可以进入几何：模型缓存在 **`applyFaces` 核对原始 `topologyOf` 之后、`splitBySlot`（`extract`）执行之前**，按原始三角形序 `0..T-1` 注入该布局的 `uv2`，得到以 `(模型键, uv_layout_key)` 为键的几何变体，同布局的实例共享同一变体；布局来源为现成 UV0 或 `TEXCOORD_1` 时无需注入，直接读对应属性。物件烘焙图只作为纹理层经每物件参数引用。`render/trace/cache.ts` 一次规划 `EXTRA_WORDS` 布局（同时预留 L2 的 `uv2` 与 L5 的 `TEXCOORD_1`），只递增一次 `BUILDER_VERSION`。
- **LD-I5 独立绑定单元、删并联动与单调 `binding_gen` 防倒退**：
  - `scene.mesh_map_caches[object_id]` 归独立并发单元 `mesh_map:<object_id>` 并携带单调递增 `binding_gen`；`remove_objects` 与 `replace_objects`（模型合并）均同步清除被删物件的绑定并将其列入 `removed_units`；
  - 历史恢复（`restore_units` 与整档恢复）仅在目标物件仍存在时恢复绑定，并强制写入 **`binding_gen = max(current_gen, restored_gen) + 1`** 保证代次严格单调，彻底杜绝历史回退令先前被拦下的迟到烘焙重新合法；`type.go` 恢复校验同步扩展覆盖 `hdri` 与 `mesh_map` 修订。
- **LD-I6 智能材质与特定网格解耦（I7 复制语义与模型/材质双存库引用闭环）**：图中几何输入只引用语义通道名（`curvature` / `cavity` / `ao` / `thickness` / `height`），绝不硬编码特定 `mesh_map` 修订 ID。无论是「材质存入资产库（`SaveMaterialToLibrary`）」还是「模型存入资产库（`SaveModelToLibrary` + `creativecontent.TextureImageIDs`）」，均须完整收集槽位基础贴图、L3 全部表面与遮罩引用与 L5 扩展贴图写入 `creative_content_revision_refs(role='texture')`；`creativescene/agent.go` 的 `readableImages` / `textureReadableInTx` 同步覆盖上述图片与 HDRI。应用到其他物件时自动绑定目标物件自身的 `mesh_map`：`missing` 或子网格拓扑不符时回退中性常量（`curvature=0.5, cavity=1.0, ao=1.0, thickness=1.0, height=bbox_norm_y`）；`stale` 且子网格拓扑仍匹配时视口继续用旧烘焙图预览并显式提示过期（离屏 `render_view` 附 `mesh_map_warnings`）。
- **LD-I7 光栅与 `render/trace/hit.ts` 同源一致**：HDRI PMREM、网格烘焙图、分层做旧栈、投影贴花及 L5 清漆/吸收色在光栅主视图、`lit` 导出、屏幕外镜面反射、DDGI 探针与 Final Gather 命中点中共用参数与遮罩语义，按各路径采样能力分别验收，且严格在 `SSRTraceNode.SSR` 16/16 纹理与 `probe_rays` 7/8 存储缓冲约束内实现。同源由结构保证：表面属性只经 `evalSurface()` 一个模块求值（见「关键机制 5」），光照模型沿用 `patterns: 场景着色写法` 的「命中点另一份等价实现 + 光栅对照」规则。若某后端只能用代理近似，保留源图并标明该后端未实现等质求值。该路径不得冒充目标输出或限制其他后端。
- **LD-I8 重派生数据外置与 512 KiB 快照红线**：场景快照绝不内联烘焙像素、自动 UV 缓冲或 HDR 像素；所有 `hdri`、`mesh_map` 及贴花/分层/L5 引用的 `image` 修订均在每次场景快照编码、命令应用与历史恢复时全量收集入 `creative_document_content_refs`，并通过 `creativemedia/gc.go` 自动回收无持有方修订；通用候选采纳（`candidates.go`）拒绝 `mesh_map`，画布节点命令（`graph_commands.go`）拒绝 `hdri` 与 `mesh_map`。
- **LD-I9 贴花服从单树层级与通道纯净性**：`kind = "decal"` 遵循 `data: 场景任意父子层级与合并模型` 的 `shown(o)` 级联显隐与子树删除语义（显式约定：挂接蒙皮角色时仅随根变换联动，不随单根骨骼变形）；贴花仅作用于 `lit` / 材质预览 / `render_view(lit)`，绝不影响 `clay` / `line` / 线框，在 `transparent_background = true` 下绝不污染空背景 alpha（`alpha = 0`）。
- **LD-I10 存量场景与锚定测试渲染指纹零漂移**：未使用新特性的存量场景上线后 `lit` / `clay` / `line` 渲染指纹逐字节一致；`sky.kind = "hdri"` 的可选参数在持久化编码与 `Fingerprint` 阶段取默认值时一律省略（仅 `view.go` 读取响应层补齐），确保 `{"kind":"hdri","hdri":"studio@1"}` 锚定测试零破坏。
- **LD-I11 账号隔离（ADR-001）与配额安全**：所有上传、暂存候选、HDRI/贴花/烘焙图读取、资产库入库与客户端任务严格执行 `account_id` 隔离与账号存储配额；内置库（HDRI / 工业贴图 / 工业贴花）跨目录保持全局唯一 `builtin_id`，不计账号配额。
- **LD-I12 设备能力只决定执行计划**。目标画质、渲染特性与场景由创作者指定。兼容基线约束单次派发，不能据此裁掉图、贴花、灯光或输出细节。设备建议预算不能参与场景写入校验。仅在用户授权的用途和范围内改变质量或创作轻量版本。

### 数据所有权与一致性边界

- **`backend/internal/creativescene`**：维护权威内置目录（`hdris.json`、扩展 `materials.json`、`decals.json`、`smart_materials.json`）与共享节点表（`shader_nodes.json`，均经 `make generate` 同步前端并由 `make generate-check` 守卫）；负责 `sky.kind = "hdri"` 校验、图校验、命令应用、实例绑定与依赖检查、`decal` 物件校验、L5 扩展贴图与安全关键帧通道校验、权威 `bake_input_fingerprint`（含沿祖先链求得的世界伸缩 `S`）与烘焙 UV 布局键、`mesh_map:<object_id>` 并发绑定（含 `remove_objects`/`replace_objects` 联动与历史恢复单调 `binding_gen`）、`bake_mesh_maps` 客户端任务编排（扩展 `hostErrorCodes`）、`SaveMaterialToLibrary` / `SaveModelToLibrary` 全量引用收集、助手 `readableImages` 扩展、全量 `creative_document_content_refs` 收集与渲染指纹计算。
- **`backend/internal/creativemedia` & `creativestaging` & `creativecontent` & `cmd/creative-worker`**：扩展 `'hdri'`（L1）与 `'mesh_map'`（L2）内容与上传种类；`verify.go` 扩展自定义魔数嗅探（`#?RADIANCE`/`#?RGBE`、OpenEXR `0x762f3101`、`"MMAP"`）；worker 静态检验 `.hdr`/`.exr`（解码边界、有限值、尺寸上限、生成 512×256 色调映射 `role = 'display'` 预览图）与 `MMAP` v1 二进制容器边界；经 `creativestaging.Lock/Consume` 交接 `mesh_map` 暂存候选；`creativecontent.TextureImageIDs`（`model_facts.go`）扩展收集 L3/L5 贴图引用；更新 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单；`candidates.go` 拒绝采纳 `'mesh_map'`，`creativecanvas/graph_commands.go` 拒绝 `'hdri'` 与 `'mesh_map'`。
- **`backend/internal/creativelibrary`**：在 `assetKinds`（`list.go`）加入 `'hdri'` 以支持账号 HDRI 资产入库与检索（L1），扩展内置资产统一检索支持 `kind: "hdri"` 与 `kind: "decal"`。
- **`backend/internal/creativeagent` & `creativemcp`**：扩展 `creative_agent_tool_tasks` 并基于迁移 `0089`（保留终态过滤条件）重建 `creative_scene_jobs_tool_task` 触发器纳入 `bake_mesh_maps`；扩展 `read_scene` / `edit_scene` / `search_assets` / `read_asset` 与新增 `bake_mesh_maps` 领域工具（外部 MCP 按工具与客户端任务能力接入）。
- **`frontend/src/creative-scene/`**：纯渲染与烘焙模块（`shadergraph/`、`baking/`、`materials/`、`decals/`、`world/hdri.ts`）零 `panels/` 依赖，供交互视口与 `host/executor.ts` 共用。

## 架构设计

```mermaid
flowchart TB
  subgraph Browser["浏览器端 frontend/src/creative-scene"]
    UI["环境面板 / 参数与图层视图 / 烘焙按钮 / 贴花属性栏"]
    STORE["场景状态 + 正交烘焙状态 + 材质资产入库"]

    subgraph Core["纯逻辑与着色核心（无 panels/ 依赖，视口与 executor 共用）"]
      HDRI["world/hdri.ts (L1)<br/>Equirect 原图背景 + 60000 钳制 + PMREM IBL"]
      BAKE["baking/ (L2)<br/>烘焙 UV 布局 + BVH 曲率/缝隙/AO/厚度烘焙<br/>WebGPU 加速 + CPU Worker 回退 → MMAP v1"]
      SG["shadergraph/ (L3 · 与 procedural-world 共享的编译核)<br/>节点函数库 + IR 校验内核 + 纯 TSL 编译器"]
      GRAPH["materials/graph · 查询、校验、差量与依赖"]
      MAT["materials/ · 槽适配、执行计划、动态参数与子图烘焙"]
      DECAL["decals/ (L4)<br/>DecalTable + 分桶 Texture2DArray<br/>分析式 OBB 投影 + 显式 .grad()"]
      SURF["materials/surface.ts (L2 起)<br/>evalSurface 表面闭包<br/>光栅与 hit.ts 唯一表面求值入口"]
    end

    TRACE["render/trace/ (L2–L5 · 零新增纹理/存储缓冲)<br/>分段化 TraceTables.node + 3 张 TraceMaps 数组<br/>一次规划 EXTRA_WORDS & BUILDER_VERSION · hit.ts"]
    PIPE["SceneRenderer (Workbench / Realtime GI / WebGL2)"]
    EXEC["host/executor.ts<br/>认领 preview_material / bake_mesh_maps / render_view / export_shots"]
  end

  subgraph Backend["服务端 backend/internal"]
    AGENT["creativeagent (内置) + creativemcp (按能力接入)<br/>inspect_material · preview_material · edit_scene · bake_mesh_maps · search_assets · render_view"]
    SCENE["creativescene<br/>hdris/materials/decals 权威目录 · 材质命令、图校验与去重<br/>权威 mm1 指纹 · mesh_map:<id> 单元 · jobs · 渲染指纹"]
    STAGE["creativemedia + creative-worker + creativestaging<br/>HDR/EXR & MMAP v1 校验 → WriteMediaAndRetain → Lock/Consume → GC"]
    LIB["creativelibrary<br/>hdri / material 资产与内置检索"]
    OBJ["immutablefs.ObjectStore<br/>scene-hdris/ · scene-textures/ · scene-decals/"]
  end

  UI --> STORE
  STORE --> HDRI & GRAPH & DECAL
  EXEC --> GRAPH
  GRAPH --> MAT
  UI -- "一键烘焙" --> BAKE
  EXEC -- "认领 bake_mesh_maps" --> BAKE
  BAKE -- "target=staged 上传 MMAP v1" --> STAGE
  BAKE --> SURF
  SG --> MAT
  MAT --> SURF
  DECAL --> SURF
  SURF --> PIPE & TRACE
  HDRI --> PIPE & TRACE
  TRACE --> PIPE
  UI & EXEC -- "commands / complete" --> SCENE
  AGENT --> SCENE
  SCENE --> STAGE & LIB & OBJ
```

### 模块职责与非职责

| 模块位置 | 职责 | 显式非职责 |
|---|---|---|
| `frontend/src/creative-scene/world/hdri.ts`（L1） | 解析 `.hdr`/`.exr`、有限值检查与 60,000 线性钳制、生成 IBL PMREM 与旋转等距圆柱 `skyMesh` 背景（支持模糊、隐藏与透明背景去底） | 不干涉物理天空大气与曝光测光逻辑 |
| `frontend/src/creative-scene/baking/`（L2） | 烘焙 UV 布局的选择与生成（现成不重叠 UV0 / `TEXCOORD_1` / `xatlas` 保三角形序 UV2），按服务端冻结的世界伸缩 `S` 在米制空间基于 `three-mesh-bvh` 烘焙 Curvature / Cavity / AO / Thickness，WebGPU Compute 加速与确定性 CPU Worker 回退，`MMAP` v1 编解码与按修订有界本地缓存 | 不修改源 GLB 几何、不把物件烘焙数据写进共享几何、不直接操作 React UI 或写数据库 |
| `frontend/src/creative-scene/shadergraph/`（L3a） | 跨域节点注册、纯算子、IR 与 TSL 生成 | 不定义材质存储、天空或编辑器状态 |
| `frontend/src/creative-scene/materials/`（L1/L3/L5） | 扩展工业 PBR 与智能做旧目录消费、图求值计划和实例参数、网格烘焙图绑定与未烘焙中性回退、L5 扩展贴图自动通道打包与 `TEXCOORD_1` 映射；`surface.ts` 的 `evalSurface()` 是基础 PBR、贴花两档、分层做旧与 L5 通道的唯一组合点，光栅与 `hit.ts` 共用 | 不破坏既有 `principled@1` / `pattern` / `textured` 外观；不在 `evalSurface()` 之外另写一份表面组合逻辑 |
| `frontend/src/creative-scene/decals/`（L4） | 维护 `DecalTable` 元数据缓冲、共享贴花 `Texture2DArray`（按分辨率分层与引用计数回收）、按对象/空间剔除贴花切片，提供供光栅与 `hit.ts` 共用的分析式 TSL `evalDecals` | 不把贴花渲染进 `clay`/`line`/阴影投影体或透明空背景 |
| `frontend/src/creative-scene/render/trace/`（L2–L5） | 零新增纹理绑定与零新增独立 StorageBuffer：维护 `TraceTables.node` 的分段布局（材质行、材质参数段、贴花段、灯光行，见「关键机制 5」），复用既有 3 张 `TraceMaps` 数组承载 `mesh_map`/灰度图/贴花；在 L2 一次规划 `cache.ts` `EXTRA_WORDS`（预留 `uv2` 与 L5 的 `TEXCOORD_1`）并只递增一次 `BUILDER_VERSION` | 不破坏 `SSRTraceNode.SSR` 16/16 纹理与 `probe_rays` 7/8 存储缓冲红线；未启用新特性时不增存量开销；不在 `hit.ts` 内另写表面组合 |
| `backend/internal/creativescene` | 权威内置目录（HDRI/材质/贴花/智能做旧）、源图与实例服务端校验、权威 `mm1` 指纹（含世界伸缩 `S`）与 `uv_layout_key`、`mesh_map:<object_id>` 单元与代次核对、`bake_mesh_maps` 编排、快照全量 `refs` 收集与渲染指纹 | 不在服务端渲染、解码纹理做烘焙或执行外部脚本 |
| `backend/internal/creativemedia`、`creativestaging`、`cmd/creative-worker` | `'hdri'` 与 `'mesh_map'` 校验、HDR 色调映射缩略图生成、暂存候选交接与 `gc.go` 回收白名单 | 不允许画布通用节点直接采纳 `mesh_map` 或 `hdri` |

### 依赖方向与失败恢复

- **后端单向依赖**：严格保持 `httpapi` / `creativemcp` → `creativeagent` → `creativescene` → `creativelibrary` / `creativestaging` / `creativecontent` / `creativemedia` → `platform/store`，零循环依赖。
- **执行失败与恢复**。
  - **HDRI 加载/解码失败**：视口显示中性暗灰占位并提示错误，不崩溃；离屏 `lit` 导出与 `render_view(lit)` 遇到不可用 HDRI 明确报错拒绝出图（同既有不可用图片规则）。
  - **网格烘焙中途场景变动**：`bake_mesh_maps` 客户端任务持有效租约提交 `complete` 时若目标物件 `bake_input_fingerprint` 或 `binding_gen` 已变，服务端返回 200 并在完成事务持久化终态 `state = "failed"`（`code = "bake_input_changed"`）、不消费暂存上传且不覆盖旧绑定，杜绝 409 误判丢租重试；编辑器手动提交 `commit_mesh_map` 失配则返回标准 `409 creative_state_conflict`。
  - **设备丢失或内存不足**：烘焙中止后释放临时 GPU/WASM 内存、保留既有 `valid`/`stale` 绑定。
  - **没有可用的烘焙 UV 布局**：无 UV 高模经 U2 验证的等质布局路径均无法完成，且没有可用的现成 UV0 / `TEXCOORD_1` 时，任务按项失败 `uv_layout_unavailable`，保留既有绑定，材质按中性常量回退并提示「可换用支持该规模的执行器或提供不重叠 UV」。v1 不悄悄换成顶点载体。
  - **纹理或内存不足**。保留全部贴花和扩展通道，缩小驻留集、分批或换用已验证的等质路径。若最小工作集仍无法分配，保留上一份完整结果并明确标为过时，报告缺口。不得跳过贴花或自动减小贴图。
  - **出图前检查**。只检查可见、实际依赖烘焙的通道。缺失、过期、拓扑不符或质量不匹配时，按契约返回物件清单，保留预览。正式出图要求修复，或明确接受当前几何有效的实际质量。

## 技术选型

| 议题 | 采用方案 | 备选方案 | 取舍理由与 L0 验证条件 |
|---|---|---|---|
| **HDRI 背景与反射分离**（L1） | `skyMesh` 直采旋转后等距圆柱原图（模糊时切 PMREM mip）；`scene.environment` 与 `hit.ts` 消费 60,000 钳制后的 PMREM | 背景与 IBL 全用 PMREM | PMREM 仅 256px/面，4K/8K 导出背景明显发糊；直采避免额外模糊，实际细节受原图与视场角限制 |
| **网格几何特征存储载体**（L2） | v1 仅 `atlas_2d`：单张线性 RGBA 打包图，纹素按烘焙 UV 布局排列。布局与物件烘焙图分离，布局来源依次为现成不重叠 UV0、`TEXCOORD_1`、`xatlas` 生成的保三角形序 UV2；运行时按 `(模型键, uv_layout_key)` 派生共享几何变体 | ① 仅复用 `TEXCOORD_0`；② 顶点属性载体 `per_vertex`；③ 每物件各自克隆几何并注入 UV2 | 代码模型常无 UV 或有阵列重叠 UV，直烘 `TEXCOORD_0` 必花图。`per_vertex` 的值随物件尺度和遮挡变化，属于实例数据，而模型几何与追踪 BVH 缓存都按模型共享，写进去要么污染其他实例、要么按物件克隆几何，故推迟到有按实例顶点通道的设计再做。UV 布局只取决于几何，放进共享几何不破坏共享。L0a（U2）标定生成 UV2 的面数与内存上限 |
| **创作模型**（L3a） | 小型强类型材质图，表面混合与层均为一等节点，边仅随目标输入存一次 | 仅层栈加遮罩图、无语义自由图、持久化编译 IR | 雨后石桥中，石和土混合出的中间高度同时驱动苔藓与积水，湿度独立动画。线性栈难以复用中间表面，只有低层算子的图又难以可靠回到图层操作。显式语义节点允许复用与局部编辑 |
| **命中着色**（L3a） | 静态分区与有界动态模板，按 U5 比较预烘焙、实时与组合成本 | 按图生成整套追踪管线、所有输入离线固化 | 任意命中来自同一场景的不同材质，不能按物件静态决定着色器。整图固化会丢失实时参数、世界依赖与关键帧 |
| **共享纹理数组的层尺寸**（L2–L4） | 按分辨率分桶（512 / 1024 / 2048）各建数组，单个材质变体只绑定所需桶，桶进入材质键；数组字节计入 `materials/images.ts` 现有图片预算 | ① 单一数组，各层统一放大到最大分辨率；② 单一数组，统一缩到固定分辨率 | `Texture2DArray` 各层必须同尺寸。① 中一个 2048 物件就让全场景 128 层都按 2048 分配（约 2 GiB）；② 交付的分辨率低于绑定所声明的质量。分桶只在烘焙分辨率改变时重编材质，滑块不受影响 |
| **表面投影贴花渲染架构**（L4） | 首选**前向分析式 TSL 投影贴花**：分做旧前后两档按每物件有界贴花切片读取贴花表 + 共享 `Texture2DArray`，世界空间逆转置正交基底 RNM 法线混合（光栅转视图空间 `normalNode`）+ 梯度钳制显式 `.grad(dUdx, dUdy)`；追踪端复用 `TraceMaps` + `TraceTables.node`（WebGL2 用 `RGBA32F` DataTexture + `DataArrayTexture`） | ① Deferred G-Buffer / D-Buffer Decal；② 独立网格裁剪 `DecalGeometry` | `SceneRenderer` 是 Forward+，引入 D-Buffer 需额外 3 张全屏纹理必破 Metal 16 纹理红线且难与光追一致；网格裁剪难以无损实现「仅法线/仅糙度叠加在分层做旧之上」且易有透明排序/深度偏移瑕疵。L0b（U3）实测对拍两者并验证 WebGL2 `DataArrayTexture.grad()` 与 4K 细字清晰度 |
| **高阶 PBR 贴图通道扩展**（L5） | 保持数据契约语义清晰（各通道独立声明），浏览器渲染前自动按需把标量扩展图打包为至多 2 张 GPU 线性 RGBA 纹理 | 每个扩展通道单独绑一张 2D Texture | 直接单绑会瞬爆 Metal 16 纹理上限；客户端按需合包兼顾 glTF 导出还原度与硬件预算安全 |

## 关键机制

### 1. Metal ≤ 16 纹理与 WebGPU ≤ 8 存储缓冲全景预算表（U1 实测基准）

必须**同时核算追踪/计算阶段与光栅片元阶段**，杜绝只算光栅而打爆追踪层的隐蔽崩溃：

#### A. 追踪与计算阶段（零新增资源绑定红线）
| 阶段 | 当前已占资源（源码实测） | 本 Epic 增量 | 复用与控线手段 |
|---|---|---|---|
| `SSRTraceNode.SSR`（片元追踪） | **16 / 16 纹理**（`seen`/`depth`/`normalPacked`/`base`/`velocity`/`history` 6 + `DFG_LUT`/`LTC_HALF_1/2`/`environment` 4 + `trace_maps_{color,normal,orm}` 3 + `probes.{irradiance,depth,state}` 3） | **+0 纹理** | L2 `mesh_map` 线性 RGBA、L3 图输入及派生图与 L4 贴花全部合入既有 `trace_maps_{color,normal,orm}` 3 张 `Texture2DArray`（贴花层做边界 clamp/padding 防 `RepeatWrapping` 渗色） |
| `probe_rays`（计算追踪） | **7 / 8 StorageBuffer**（`layer.{nodes,index,vertices,transforms,extras}` 5 + `tables.node` 1 + `d.rays` 1） | **+0 存储缓冲** | L3 材质参数表与 L4 `DecalTable` 元数据统一合并写入单块 `TraceTables.node`（经 header 偏移段索引），不新建独立缓冲 |
| Q5 Final Gather（追踪） | 复用 `trace_maps` 与 `tables.node` | **+0 纹理 / +0 缓冲** | L0 同步在 Q5 启用态核查总绑定数 |

#### B. 光栅材质片元阶段（含双阴影遮罩、面光源 LTC 与每物件共享数组）
| 槽位来源 | Workbench 满载路径（WebGPU） | Realtime GI 不透明路径（5–8 灯） | WebGL2 兼容路径 | 控制手段 |
|---|---|---|---|---|
| 基础 PBR（BaseColor / Normal / ORM / Emissive） | 3–4 | 3–4 | 3–4 | 同对象复用、空通道共用 1×1 占位纹理 |
| 阴影（阴影贴图 vs Q4 双阴影遮罩） | ≤ 8 | **2**（`tracedShadowMask0/1`） | ≤ 8 | 遵守 `patterns: 场景着色写法` 互斥规则 |
| 环境 PMREM + 面光源 `LTC_HALF_1/2` + 透射背景 | 3（透射材质 4） | 3（不透明 3，透射走单独路径） | 3（透射材质 4） | 无面光源场景省去 2 张 LTC |
| **L2 网格烘焙分桶数组 + L3 线性控制图** | **0–1**（所属分辨率桶的线性 `LookDevArray`） | **0–1** | **0–1** | L2 `mesh_map` 与 L3 线性控制图共用同一分辨率桶的线性 RGBA `Texture2DArray`；单个材质变体只绑一个桶 |
| **L4 贴花数组（Decal Arrays）** | **0–2**（仅该物件贴花切片非空时绑定） | **0–2** | **0–2** | Color+覆盖遮罩 1 张 + Normal/Rough/Metal 1 张（或 L0 验证合入共享数组）；分辨率分桶由 U3 定，单物件实际绑定的桶数计入本表 |
| **每物件 LookDev 参数与贴花表载体** | 0 纹理（存储缓冲，计入光栅片元存储缓冲上限） | 0 纹理（同左） | **1–2**（`DataTexture`：贴花表 `RGBA32F` 1 张；层参数超出 Uniform 预算时再 1 张） | WebGL2 无存储缓冲；层参数优先走对象级 Uniform |
| **L5 高阶 PBR 扩展打包图** | **0–1** | **0–2** | **0–1** | 仅配置扩展贴图时按需合包绑定 |
| **最重理论峰值** | **17–21（需 L0 控线！）** | **12–14（≤ 16 安全）** | **18–22（需 L0 控线！）** | 见下方 U1 验证要求 |

> 以下估计适用于基础槽和一张线性控制图。多表面采样、静态烘焙中间结果、L5 扩展及候选双缓冲需按 U1/U5 另列实测表，禁止按表面数独立绑定整套纹理。
> **U1 验证要求**。表中 16 个纹理和 8 个缓冲对应兼容路径的单阶段限制，不能据此计算全场景允许多少张贴图。Realtime GI 验证线性控制图合包，Workbench 在满 8 阴影、面光源与贴花同场时先复用数组，再验证全量阴影与光照的分批累积。WebGL2 另计贴花表。合包必须兼容通道精度、采样空间、边界和滤波。不能截断灯光或用更低精度图填满槽位。

#### C. 字节预算
- `Texture2DArray` 的各层必须同尺寸。烘焙图与贴花数组按分辨率分桶建数组，只为实际出现的桶分配；单场景 128 个绑定若全部挤进 2048 单数组约需 2 GiB，分桶后只有选了 2048 的物件按 2048 计。
- 数组与 `TraceMaps` 统一计入 `reserveBudget`。超出当前驻留预算先回收闲置资源、减少并行与分批加载。保留全部本次求值所需的分辨率、通道和采样。分批并不天然解决单次绑定超限，分别核查。
- U1 记录每批数组层数、峰值、缓存、临时缓冲和 `TraceMaps` 的开销。分开核算场景逻辑总量、账号存储额度与设备同时驻留量。现有视口 512、导出 1024 仅是追踪贴图测量基线。

### 2. 网格几何烘焙与跨设备确定性复用（L2）

```mermaid
sequenceDiagram
  participant User as 创作者 / AI 助手
  participant API as creativescene
  participant Exec as 浏览器端 baking/ (视口或 executor)
  participant Worker as creativemedia + worker

  User->>API: 提交烘焙设置 (UI 按钮或 bake_mesh_maps 任务)
  API-->>Exec: 核对目标、设置和实际质量，冻结 mm1、世界伸缩 S、binding_gen 与同模型已有的 uv_layout_key，命中项跳过计算
  Exec->>Exec: 未命中项 1. 校验几何与拓扑指纹<br/>2. 确定 UV 布局：沿用冻结的布局键，否则依次取现成不重叠 UV0 / TEXCOORD_1 / 生成保三角形序 UV2（无可行等质布局才返回 uv_layout_unavailable）<br/>3. 按冻结的 S 把几何变到米制空间，固定种子 BVH 烘焙 Curvature/Cavity/AO/Thickness<br/>4. 打包 MMAP v1 二进制
  Exec->>Worker: 仅新烘焙项上传 target=staged, declared_kind=mesh_map
  Worker->>Worker: 静态校验 MMAP 头/字节边界/拓扑表 + 计算 sha256
  Worker-->>Exec: upload_id (ready + 暂存候选)
  Exec->>API: commit_mesh_map 或 complete(bake_mesh_maps)
  API->>API: 文档锁内 复核全部项 mm1、代次与跳过条件，锁定新候选<br/>一致 → Consume 候选并写入 mesh_map:<object_id> 单元 + 全量 refs
  API-->>User: 绑定生效 (valid) / 指纹漂移则 409 或任务持久化 failed(bake_input_changed)
```

- **U2 先对拍再定存储**。固定模型、射线序列、光位、图集边长与预算。对照组沿用 G 合并短中程、B 厚度、A 高度的原方案。候选组把 G、B 分给短程和中程，A 存厚度。用 1、3、10 毫米倒角、小五金、大箱体及可移走的邻件比较遮罩分离、边界渗色、耗时、内存与追踪开销。另测生成 UV2 在 2k / 80k / 500k–2M 三档的耗时与峰值内存，记录每种实现的单次容量与分批条件。下列为候选布局，语义须独立，最终布局在 L0a 后回填 L2。
  - **R 有符号曲率**。由邻接二面角与加权法线差得到。平面为 0.5，凸边更高、凹边更低。采样半径控制识别的几何尺度，露底宽度另由层内色阶控制。
  - **G 短程 Cavity、B 中程 AO**。用固定种子和低差异半球射线分别统计两个距离的未遮蔽率，深缝为 0、敞开为 1。缝隙仅取自身，场景遮挡仅可选地参与中程 AO。烘焙 AO 作为显式遮罩输入，默认不再乘入材质 AO 或 GI。
  - **A 厚度**。沿反法线半球余弦加权估算归一化厚度，极薄为 0、厚实为 1。开放或无有效命中处取中性值并提示。
  - **运行时高度**。统一按物件局部包围盒归一化 Y，零高时取 0.5，按物件传递，同一物件跨子网格连续。独显高度不依赖烘焙 UV。
- **烘焙 UV 布局与共享几何**。模型几何与追踪 BVH 都按模型共享，物件烘焙图不能写进几何。布局键 `uvl1:<sha256>` 只由几何身份、各子网格拓扑指纹、UV 来源和展开算法版本决定，同模型的实例天然得到同一个键。来源为 `generated` 时，后续同布局的烘焙复用已有 UV2、不重新展开，但每个 `MMAP` 各自内嵌一份，使修订自足，删除任一绑定都不影响其他实例；运行时按布局键去重。服务端派发任务时冻结场景中同模型已在用的布局键，同一场景内同一模型通常只有一个几何变体。展开算法升级产生新键时，新旧变体可以并存，直到旧绑定被重烘或移除。
- **世界伸缩指纹**。物件变换相对父级，任意父子层级已交付，所以只看物件自身的 `scale` 会漏掉祖先缩放。服务端沿祖先链求出世界矩阵的线性部分 `M`，做极分解 `M = R·S`（`R` 为正交阵、可含镜像，`S` 为对称正定），按固定精度量化 `S` 后计入 `mm1`，并把量化后的 `S` 冻结在任务请求里。浏览器端按冻结的 `S` 把顶点变换到米制空间后烘焙，不自行求解，避免两端数值差异。这样平移和旋转物件或祖先不触发重烘，缩放任一祖先、非均匀缩放加旋转产生的剪切都能被识别。
- **渲染指纹只计实际依赖**。`mesh_map` 绑定只在该物件至少一个启用层或调试视图实际读取烘焙通道时计入 `lit` 渲染指纹，口径与出图前检查一致；只为查看而烘焙不会让已有导出过时。

### 3. 通用材质模块与人机共同编辑（L3a / L3b）

方案比较和反例见[材质架构评审](discovery/research/material-architecture-review.md)。

#### 3.1 先区分三类数据

1. **制作配方**。材质域的 `MaterialGraph` 是带类型、无环的源图，保存意图、稳定节点 ID、输入连线、显式空间与单位、种子和公开参数定义。层、表面混合与局部通道处理都有明确语义。图可脱离画面和面板解析、验证、遍历和修改。
2. **场景实例**。原槽继续提供底材和透明队列。可选 `slot.graph_id` 给出如何从底材得到表面，`slot.instance` 只保存公开参数覆写、局部修正和放置时的参考方向。图按值拥有，相同定义在场景的 `material_graphs` 表内按内容摘要共享，编辑结构时产生新摘要并只改目标槽的指向，引用固定版本的内置资源或不可变图片修订。入库、套用和局部副本遵守 I7。以复制展开的方式复用其他配方，分配新 ID 并重接参数，禁止追随“最新版”。同一图内可共享节点。首期不引入跨文档实时联动。
3. **执行数据**。校验后下沉到内部 `ShaderGraphIR`，按目标生成执行计划、参数段、TSL 或派生图。可丢弃、可重建。GPU 句柄、节点布局、预览图、Agent 对话与编译器临时编号均不进入源图。编译器升级不能悄悄改变已保存节点的语义。

| 模块（拟建） | 输入与输出 | 依赖边界 |
|---|---|---|
| `creativescene/materialgraph` 与 `creative-scene/materials/graph` | 节点规格、图与有类型的编辑操作 → 验证、归一化、依赖切片、差异、资源清单、保守成本 | 纯 Go 与 TS 共享生成表和测试向量，不读数据库、React、Three 或助手上下文。宿主解析账号与资源 |
| `creativescene` 命令适配器 | 读基线、展开配方、权限和并发检查 → 原子变更、引用与回执 | 服务端是写入裁决方。面板和 Agent 走同一种领域命令，不允许从工具旁路写槽 |
| `shadergraph` 与材质执行器 | 公共算子与校验 → 材质域分区、纹理计划、参数布局 → `evalSurface(ctx)` | 天空可复用纯算子、类型和编译前端。不得让材质域读取天空光路，或让世界域承担物件烘焙 |
| 编辑器、内置助手、外部 MCP | 同一图的摘要、选区、参数与上下游 → 命令与证据 | 按能力声明读、改、预览。无执行器仍可解释源图。未来画布只新增视图与操作入口 |

#### 3.2 图层是可编辑子集

面板从公开参数生成控件，显示名称、物理单位、取值、建议范围以及修改会重算哪些部分。图层面板沿最终表面的主输入逆向识别连续的 `layer` 节点。每层的 ID 就是节点 ID。遇到分叉、共享消费者或自定义子图，显示带输入、输出、来源和可调参数的自定义块。单个控件可以禁用并说明原因，仍可检查上下游。重排只改链上的主输入边，先检查跨层引用再验证整图。拒绝不能无损表达的操作。禁止通过识别生成的着色器或另存一份图层数组来还原图。

例如，`m = convex × noise(seed=7)` 同时驱动露铝和污渍。调小露铝强度只改该实例的公开参数。若要改露铝的斑驳尺度，先查询 `noise` 到所有输出的路径，复制从噪声到此消费者之间的共享节点，仅重接露铝一端，仍复用曲率。用户明确要联动时才改共享来源。未使用路径、指定保护节点的有效输入及保护通道须按修改前后依赖闭包比较，不能只看被直接写入的节点。

#### 3.3 表面、空间与计算顺序

- 基础槽是唯一底材，包含导入值、映射和 L5 扩展。L4 先作用于这份底材。图中 `base` 读取该结果，额外 `surface` 节点读各自的原理化参数、贴图与映射，不复制贴花。最终输出后叠加 L4 后置贴花。底材输入必须有通向输出的表面路径。L5 扩展在各来源采样时进入表面，不在最后覆盖已做旧的结果。
- `Surface` 是一组带空间和取值域的 PBR 属性。首期做同一不透明表面上的覆盖或插值。透明队列、透射界面、体积和散射模型仍由底材决定。条件不满足时禁用相应混合并给出原因。基础色和自发光先转线性，粗糙度按约定的感知值插值，法线先转同一正交世界基底。替换式混合用归一化插值并处理向量抵消，细节叠加用 RNM。未选通道直通，包括未来扩展字段。权重 0 与 1 直接取对应端点。
- 地貌样例依次混合石与土，再覆盖苔藓。坡度来自未扰动世界法线与向上的点积，海拔用世界位置沿上轴投影（米），微观高度为单独线性纹理或程序值。给定遮罩 `m` 与校准到相同尺度的高度 `hA/hB`，取 `w = clamp(m + k·m·(1−m)·(hB−hA), 0, 1)`，`k=0` 即普通遮罩。显式规定混合次序与第二次使用的高度来源。高度未提供时须显式改用普通混合。不得用网格厚度、AO 或归一化包围盒高度冒充材料高度。
- 区分 UV、物件局部、放置时参考系、当前世界。程序图声明尺度与单位，映射各自独立。积灰采用冻结的参考方向，地貌坡度采用当前世界。位置、法线与方向的变换分别处理。无有效 UV 时提示并选择可行的三平面映射或拒绝依赖唯一展开的操作。

#### 3.4 编译与成本

1. 注册表给出节点版本、域、端口、默认值、合法范围、依赖、可烘焙性与成本。先检查输入尺寸和引用，再查类型、环与展开上限。稳定拓扑序下从输出反推实际使用的通道，合并同值纯计算。区分**源图摘要**（编辑与并发）、**程序键**（拓扑、静态开关、资源布局、后端与编译版本）及 **`lit` 指纹**（有效求值输入）。参数微调更新 Uniform 和追踪表。重新接线、改变静态特性或分桶才允许重新规划程序。
2. 光栅可按图编译，追踪的同一条射线可碰到任意材质。按场景联查每一可达图，给每个材质行分配模板 ID、参数索引和纹理层，命中点只分派到实测允许的有界函数。不能为每个物件往追踪代码里插入一份图。静态重分支先生成线性遮罩或表面通道，再交共享取样函数。优先验证静态分区收敛到标准 PBR 加一张控制图的方案，具体通道数由 U5 回填。图只有存在覆盖目标路径的执行计划才能进入正式输出。
3. 烘焙边界按传递依赖确定。纯 UV 图可跨实例复用。物件位置、曲率和三平面需唯一图集、几何指纹、局部基底与有效的尺度。首期世界坐标留在运行时。动画、可实时调参数、视线、屏幕导数和后续贴花不可冻结进静态上游。可缓存与实时分支交界要声明分辨率、色彩空间、法线基底、边界扩张、滤波与 mip 规则。跨接缝或近景无法满足误差时不得使用该切分。
4. 几何烘焙 `MMAP` 是跨设备的权威输入。材质子图烘焙是可重建的派生缓存，以账号、子图有效值及算法版本、源媒体版本、相关几何/布局/变换、质量和编码寻址。子图变化只使其下游失效。候选在独立代次生成，通过当前键核对后原子切换，取消、设备丢失、驱逐或迟到均不得覆盖当前结果。正式导出等待匹配质量，缺源或超预算明确失败。缓存命中状态不改变场景修订。
5. U1/U5 按整个场景计入图展开后的采样次数、指令、数组层、追踪表、旧新双缓冲、暂存、mip、峰值字节与管线数。六层是做旧回归负载，不能据此推断任意六个节点均便宜。超出快速模板时转等质执行路径。若缺实现，按后端缺口跟踪，不判源图非法。

#### 3.4.1 同一质量目标下的执行策略

- **先固定目标**。冻结场景修订、相机和帧、输出尺寸、色彩空间、精度、采样与随机序列、特性开关、纹理细节和用户选择的渲染模式。不同设备可用不同计划。计划、耗时与设备信息只进入执行记录和本机缓存，不改变源图或出图指纹。影响输出的目标变化必须独立标识。
- **优先用足本机能力**。按实际可用能力选择批次、并行度和驻留量。资源充裕时可直接求值、扩大常驻集与并行调度。资源紧张时分离编译与加载，回收空闲缓存，分批上传和顺序执行，允许完整一帧花更长时间。保持界面可取消、可看进度，区分首帧、上次完整帧和进行中的计算。
- **按瓶颈选策略**。对纹理绑定、单次程序规模和数组层数，验证分段求值、跨段保留完整中间表面及追踪命中分组。贴花必须保持全局顺序与两个阶段。对内存峰值，验证流式驻留、按块处理或降低并发。追踪须覆盖画外贡献，不能按主相机裁掉反射资源。分块须保留邻域、全局曝光、历史和随机序列。无法证明等质的屏幕空间或时序效果不能直接切块。对时间压力可分批累计到原定样本数，不能提前收敛交付。动态输入不得烘成静态近似。
- **区分慢与不可执行**。预计慢、超过建议预算、硬件缺特性、单次硬限制和实际分配失败分开报告。慢任务续租、汇报进度并按协议设置可恢复的分段检查点；受现行任务截止时间限制的路径须在子项设计中给出续作方案，禁止为赶截止而减样本。确认后端无等质路径时列出缺少的能力、已试策略与可选择的执行器，不自动传输场景或切换渲染模式。

#### 3.4.2 用户与 Agent 共用的压力报告

1. 遵循 ADR-009，以目标执行客户端为准。浏览器执行器提供后端、可用特性、资源限制、本机近期同类任务的冷暖耗时与已知资源峰值。服务端和 Agent 不用自身硬件代替用户设备。估算器只读，报告标明采集时间、版本和来源。缺少可用显存或计时数据时返回未知，不能把纹理字节直接当作整机显存占用。
2. 合并场景与材质成本。P2 交付后复用 `render_load` 结构统计，避免重复计算几何与灯光。几何和实例、BVH、反射可达物、灯光阴影、透明叠加、贴花、图分支与纹理采样、GI、后处理、分辨率和并行视口均入账。按资源身份去重，按生命周期估计峰值。分别列出编译和上传、首帧、稳定帧时间、单帧导出与动画总时长。按镜头切换、动画关键点与负载峰值选代表帧分段加权，避免用单帧直接外推整段。
3. 报告区分静态分析、已有本机实测和可选试渲染。给出耗时区间、瓶颈、可信度与假设。机位、场景、质量、后端或执行器变化后重估。U10 用未参与校准的场景记录区间覆盖率、误差与漏报。为用户显示摘要和贡献最大的对象或材质分支，Agent 读同一结构。没有充分校准时只给资源量和相对压力。
4. **授权与比较**。用户可在创作前直接指定目标设备、帧时或轻量要求和必须保留的效果。默认只执行等质优化。降预览质量、改正式出图设置、简化场景是三种独立范围，授权不可互推。用户已明确授意时按范围执行，先在候选中比较压力、可见差异与保护项，默认保留原版。只要求建议时不落盘。禁止把性能告警、建议预算或助手自拟目标视为授权。

#### 3.5 Agent 的创作循环

1. **了解现场**。按对象和槽读取公开参数、命名分支、几何信号状态、受影响消费者、可用素材及版本。按需展开选中节点前后若干跳和指定通道，返回截断标志与续读位置。按名称或空间无法唯一定位时，先用机位和表面拾取消歧，不能把“右侧”猜成固定世界坐标。
2. **提出修改**。创建配方时优先复用查到的材料与子图，给意图对应的参数命名并暴露单位和可调范围，例如“露铝比例”“划痕间距（毫米）”。目标、允许修改的对象/分支/通道、要保护的区域和选用的资产各自有 ID。优先调公开参数、应用配方、混合表面或局部修正，再按需编辑连线。面板可预览同一批操作的可读差异、重算范围和预算。工具参数由注册表生成，不把自然语言送进着色器。
3. **验证候选**。从同一基线分出两个临时候选，固定相机、灯光、帧、种子和采样质量。返回原图、候选图、遮罩或通道裁切及差分。结构保护按依赖和值校验，区域保护按约定机位、可见样本与容差验证。标明不可见部分，不能用一张 RGB 小图证明整个模型没变。无执行器仅报告静态可验证结果。
4. **应用与接手**。用用户已授权的范围及原操作提交，重验版本、读取依赖、证据匹配和权限，写入一次。冲突返回发生变化的对象与节点，重新读图并重算候选。写后用回执对应的修订回看，后续人工改动不得被旧结果或撤销覆盖。仅记录可复核的操作、输入版本和证据，区分建议、已验证与已提交。

### 4. 分通道投影贴花：世界空间正交基底与梯度钳制防 NaN 机制（L4）

- 贴花物件 `kind = "decal"` 定义局部投影盒 `[-0.5, 0.5]^3`（由标准 `transform` 控制位置、旋转与非均匀尺寸 `scale = [宽m, 高m, 投影深m]`，局部 `-Z` 为投影方向，局部 `+Z` 朝向表面外法线）。
- **非均匀缩放正交基底与法线空间统一**：因贴花 `scale` 几乎必为非均匀缩放，贴花外法线 `decalForward` 必须由贴花世界矩阵的**逆转置（normalMatrix）**变换 `(0, 0, 1)` 后归一化得到，切线与副切线由正交化后的世界空间贴花 X/Y 轴构成；全部贴花法线混合（RNM）统一在**世界空间**完成，光栅路径在贴花评估结束后再转回 Three.js 视图空间供 `material.normalNode` 消费，`render/trace/hit.ts` 直接保持世界空间。
- **解析投影梯度与锐边钳制**：循环外 `.toVar()` 全部共用输入；光栅路径从 `dFdx(wp)` / `dFdy(wp)` 投影并施加最大梯度幅度钳制（防止 2×2 quad 跨过硬表面锐边/剪影时梯度暴涨导致贴花边缘糊成高 mip），再传入 `.grad(dUdx, dUdy)`；光追 `hit.ts` 传入光线锥微分。
  ```text
  // 1. 分叉前存成变量 (.toVar())
  wp = worldPos.toVar()
  wn = normalize(geometricNormalWorld).toVar()
  // 光栅：dPosDx = dFdx(wp), dPosDy = dFdy(wp)；光追 hit.ts：来自光线锥微分
  // 以同一几何法线计算角度。先执行 before_weathering，再做旧，再执行 after_weathering
  Loop(i = phaseStart .. phaseEnd):
    invM = loadDecalInvMatrix(i)
    localP = (invM * vec4(wp, 1)).xyz
    inBox = step(abs(localP), vec3(0.5)) // 分量全 1 才在盒内
    decalForward = normalize(loadDecalNormalWorld(i)) // CPU 预计算逆转置正交基底
    angleWeight = smoothstep(angleFadeMin, angleFadeMax, dot(wn, decalForward))
    depthWeight = depthFade == 0 ? 1.0 : 1.0 - smoothstep(0.5 - depthFade, 0.5, abs(localP.z))
    uv = clamp(localP.xy + 0.5, 0.0, 1.0)
    // 解析投影梯度 + 锐边最大梯度钳制，严禁在 Loop/If 内调用隐式导数 texture()
    dUdx = clampGrad((invM * vec4(dPosDx, 0)).xy, MAX_DECAL_GRAD)
    dUdy = clampGrad((invM * vec4(dPosDy, 0)).xy, MAX_DECAL_GRAD)
    albedoA = texture(decalColorArr, uv, layerC).grad(dUdx, dUdy)
    coverage = albedoA.a  // CPU/打包阶段已按来源解析轮廓，无底色也提供白色 RGB 与独立覆盖率
    mask = inBox.x * inBox.y * inBox.z * angleWeight * depthWeight * coverage * opacity
    // 世界空间分通道权重独立混合（支持仅法线、仅糙度或全通道）
    surface.albedo      = mix(surface.albedo,      albedoA.rgb * tint, mask * wAlbedo)
    surface.normalWorld = blendRNMWorld(surface.normalWorld, decodeDecalNormalWorld(...), mask * wNormal)
    surface.roughness   = mix(surface.roughness,   decalRough,         mask * wRough)
    surface.metalness   = mix(surface.metalness,   decalMetal,         mask * wMetal)
    surface.emissive    = surface.emissive + decalEmissive * mask * wEmissive
  ```
- **排序确定性**：顺序为基础 PBR → `before_weathering` → 材质图输出 → `after_weathering` → 光照。每档内部按贴花 `sort_order` 升序，同 `sort_order` 按物件 `id` 字典序稳定排序，组合重放按 `tie_rank` 分配新 ID 保留原有相对次序，杜绝多贴花重叠闪烁。
- **投影控制与复用**。只使用投影前的几何法线判断角度，避免铆钉反向改变自身覆盖。覆盖率按契约打入已有颜色层 alpha，法线、糙度、金属度仍独立。以两个不同底材验非矩形油印和铆钉，另查两个阶段跨批次顺序与完整性。L4 与组合库协同处理内部 ID、修订持有、外部目标和场景遮挡，按 `contracts.md` 的组合存放规则验双副本。

### 5. 表面闭包与追踪表分段（L2 建立，L3–L5 扩展）

本 Epic 的四类表面特性都要在光栅与 `hit.ts` 两处求值，Wave 1 另有程序化世界、模拟等 Epic 同时扩展追踪层。同源和不互踩需要靠结构保证，不能只靠约定。

- **`evalSurface()` 是唯一的表面组合点**。`materials/surface.ts` 定义表面闭包 `SurfaceClosure {albedo, roughness, metalness, normalWorld, ao, emissive, clearcoat, clearcoat_roughness, …}` 与 `evalSurface(ctx)`。组合顺序固定为：基础 PBR（含 L5 通道） → `before_weathering` 贴花 → 材质图 → `after_weathering` 贴花。`ctx` 抽象两端差异：位置与几何法线、烘焙 UV、导数来源（光栅为 `dFdx`/`dFdy`，追踪为光线锥微分）、每物件参数读取方式（光栅为 Uniform/缓冲，追踪为 `TraceTables.node` 分段）。光栅的 `MeshPhysicalNodeMaterial` 输入与 `hit.ts` 命中点着色都只调用它；光照模型仍按 `patterns: 场景着色写法` 在两端各有一份等价实现，由光栅对照测试把关。这一结构也是 Wave 2 路径追踪消费本 Epic 材质的接口。
- **`TraceTables.node` 分段**。现行布局是 8 个 vec4 的头、每实例 11 个 vec4 的材质行和灯光行（`render/trace/tables.ts`）。L2 起改为带段目录的头：各段登记 `(段 ID, 起始 vec4, 行宽, 行数)`，材质行只追加一个指向材质参数段和贴花段的索引。L3 的材质参数段、L4 的贴花段、L5 的清漆与吸收色扩展都作为新段登记，不改已有段的行宽。
- **布局归属**。段目录与 `evalSurface()` 的闭包字段由本 Epic 维护，作为 `architecture: ADD 网格烘焙与材质 LookDev 底座` 的长期约束随 L2 交付。其他 Epic 需要新段时按段目录追加，不改写他人段；与 `scene-render-quality` 持有的场景模块契约的交接按版本规则 R5 进行。
- **验证**。复用 `hitCheck` 对照框架，对同一表面分别检查 `evalSurface()` 在光栅与追踪两端输出的闭包字段，数值容差与跨批次保真检验一起写入各子项设计。

## 接口设计

全部共享 HTTP/场景命令/内置目录/客户端任务接口在 `contracts.md` 中定义一次（共 7 组独立 `api: ADD` 契约，各由对应子项完整交付）：
- `api: ADD 读取内置 HDRI 与环境上传`（L1）
- `api: ADD 网格烘焙提交与任务接口`（L2）
- `api: ADD 材质图查询与差量编辑`（L3a）
- `api: ADD 场景渲染压力预估`（L3a）
- `api: ADD 材质候选预览与回看`（L3b）
- `api: ADD 贴花命令与内置贴花读取`（L4）
- `api: ADD 高阶 PBR 通道命令与关键帧扩展`（L5）

兼容安排：所有扩展均为向后兼容增量，OpenAPI 随各子项更新并执行 `make generate` + `make generate-check`；涉及新内容种类（`'hdri'`、`'mesh_map'`）与新客户端任务种类（`'bake_mesh_maps'`、`'preview_material'`）的数据库迁移严格遵循「先迁移 DB 与升级 `creative-worker` / GC 白名单 → 再升级后端 API 与前端」顺序，前向修复。

## 数据与存储设计

全部共享数据结构、存储形态、主数据/派生角色、并发单元、GC 闭环与渲染指纹规则在 `contracts.md` 中定义一次（共 8 组独立 `data: ADD` 契约）：
- L1：`data: ADD HDRI 环境配置与内置库`、`data: ADD 工业硬表面内置材质扩展`
- L2：`data: ADD 网格几何烘焙缓存与绑定`、`data: ADD 网格烘焙客户端任务`
- L3a：`data: ADD 材质图与实例绑定`
- L3b：`data: ADD 做旧节点与局部修正`
- L4：`data: ADD 表面投影贴花物件与内置贴花库`
- L5：`data: ADD 高阶 PBR 贴图与体积吸收通道`

跨存储一致性摘要：
- 场景快照（PostgreSQL `creative_content_revisions.payload`）仅存声明式配置、贴花变换与不可变内容修订 ID，严守 `≤ 512 KiB`；
- 二进制原件（`.hdr`/`.exr`、`MMAP` v1、贴花/扩展贴图图片）存放在对象存储并受 `creative_contents` / `creative_content_revisions` / `creative_document_content_refs` / `creative_content_revision_refs` 原子保护；
- 浏览器端本地持久化缓存（IndexedDB/OPFS 择一，按账号与 `content_revision_id` 隔离）纯属可抛弃派生，损坏或驱逐时随时凭媒体票据从服务端拉取重建；
- 平台内置 HDRI（`scene-hdris/`）、内置工业贴图（`scene-textures/`）与内置贴花（`scene-decals/`）采用内容寻址 `<sha256>.<ext>` 存入 `immutablefs.ObjectStore`，经 `creativectl` 幂等导入，不进账号表、不计账号配额。

## 验证与交付

- **共享不变量组合验证**：
  - **Metal 16 纹理与零 NaN 守卫**：L0a 建立满载最重路径自动化 e2e（本机 Metal GPU 真机，WebGPU 与 WebGL2 各一组，WebGL2 计入贴花表 `DataTexture`），L1–L5 每次合入均补跑对应场景，杜绝 SwiftShader 绿而 Metal 黑屏（参见 lesson `webgpu-16-textures-metal-only`）；
  - **跨设备压力与保真**。按 AC-9 对拍宽批、窄批和跨批次样例。比较表面通道、遮罩、画外反射、贴花顺序、透明边缘、跨块接缝、同帧输出与受保护区。强机和弱机各留实测证据，模拟低预算仅用于验证调度。
  - **冷/暖着色器编译基准**：按 lesson `webgpu-perf-warm-shader-cache` 分开记录冷编译与热缓存耗时，验收拖动分层做旧参数 0 次着色器重编译；
  - **光栅 vs 光追一致对照**：复用既有 `hitCheck` 对照框架，对同一表面检查 `evalSurface()` 在光栅与 `render/trace/hit.ts` 两端输出的 `albedo` / `roughness` / `metalness` / `normal` 误差在阈值内；
  - **烘焙复用与失效**：同一模型多实例共享同一几何变体（内存只增加一份 UV2）；平移、旋转物件或祖先不触发重烘；缩放父组、对旋转子级做非均匀父级缩放均使绑定变为 `stale`；
  - **分路径看图**。现有追踪贴图层为视口 512、导出 1024（`render/trace/maps.ts` 的 `LAYER_SIZE`）。U3 记录镜中投影字高、可辨细纹及主视图与镜像差异，单验探针和 Final Gather 的能量与色彩贡献。WebGL2 验光栅、屏幕空间与 CPU 回退，不要求 WebGPU 画外追踪。
  - **存量指纹零漂移与 GC 闭环**：后端单测验证存量快照指纹逐字节不变；集成测试（`storetest.NewURL(t)`）验证暂存校验、候选消费、并发冲突、`bake_input_changed` 持久化失败、历史恢复复用、跨账号 404/403 拒绝与彻底删场后 GC 回收。
- **协同与复用**。按 AC-7、AC-8、AC-9 验证图层视图保真、跨域样例、读写权限、复制与撤回、可见区域覆盖、受保护分支和过期候选。对已知错误注入法线空间错配、缺图、遮挡与局部越界，要求诊断指出具体来源。
- **迁移与上线顺序**：
  - L1 含 SQL 迁移（`creative_contents.kind`、`creative_uploads.declared_kind`、`creative_upload_candidates.declared_kind`、`creative_assets.kind` 新增 `'hdri'`）：先跑迁移并升级 `creative-worker`、导入内置 HDRI 与工业贴图对象存储文件，再升级 API 与前端；
  - L2 含 SQL 迁移（三张媒体表新增 `'mesh_map'`，`creative_scene_jobs.kind` 与 `creative_agent_tool_tasks.tool_key` 及触发器 `creative_scene_jobs_tool_task` 新增 `'bake_mesh_maps'`）：同样先迁移与升级 worker，再开放写入；
  - L3a 先升级读端及版本保护再开放写入。L3b 预览任务按 L2 的任务种类、迁移与回收规则接入后才开放调用。L4 先导入内置贴花，L5 补通道与动画。

## 未决事项

| 编号 | 问题 / 待验证假设 | 影响的设计或子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| U1 | 光栅阶段（Realtime GI 双阴影遮罩 + 面光源 LTC + 全通道贴图，及 Workbench 8 阴影，WebGL2 兼容路径）与追踪阶段（`SSRTraceNode.SSR` 16/16 纹理、`probe_rays` 7/8 存储缓冲、Q5 Final Gather）在本机 Metal 下的精确资源计数、等质合包与分批策略，以及分桶数组的层数与字节上限 | 架构设计、L2、L4、L5 | L0a 穿刺在本机 Metal 真机实测全组合管线编译与绑定表（WebGPU 与 WebGL2 分列），锁定追踪零新增复用布局、两条路径的等质调度与驻留预算 | L0a 结案（L2 开工前） |
| U2 | 烘焙 UV 布局来源（现成 UV0 / `TEXCOORD_1` / `xatlas` 保三角形序 UV2）在 2k / 80k / 500k–2M 三档网格下的耗时、峰值内存与画质拐点，生成上限，几何变体的内存开销，`MMAP` v1 单包上限（初拟 `64 MiB`）及 `render/trace` 扩展 `EXTRA_WORDS` 内存开销 | L2 `MMAP` v1 格式、UV 布局规则与 `render/trace` 缓存 | L0a 穿刺在真实无 UV 硬表面代码模型与高模 GLB 上实测，用分尺度对拍核定通道布局、半径范围及缺省值，确定生成上限、分辨率档位（512/1024/2048）与 `EXTRA_WORDS` 布局（同时预留 L5 的 `TEXCOORD_1`） | L0a 结案（L2 开工前） |
| U3 | 前向分析式 TSL 投影贴花 vs 网格裁剪贴花在 16 叠层帧时、4K 细字清晰度、折角梯度钳制及 Three r186 WebGL2 `DataArrayTexture.grad()` 兼容性上的实测表现，以及贴花数组的分辨率分桶 | L4 贴花渲染架构与跨批次贴花处理（以单物件 16、单场景 128 及超过这两个规模为测试点） | L0b 构建双原型在 Metal + WebGL2 同机对比并拍板，确认最终方案与分桶档位 | L0b 结案（L4 开工前） |
| U4 | 单场景账号引用图片上限与 `creativescene/import.go` 外部 GLB 导入图片上限（当前均为 `64`）在叠加贴花、做旧灰度图与 L5 扩展贴图后是否需要提升（如升至 `128`），以及与 `TraceMaps` 显存预算的联动 | L1 / L4 / L5 校验上限与导入器 | L1 详细设计结合 U1 的字节预算与真实硬表面整景贴图数评估，若调整则经 Epic 修订定档 | L1 验收前（最晚 L4 开工前） |
| U5 | 六层、两表面与三表面混合的单次派发容量、模板数、静态分区格式、跨段求值、精度误差 | L3a 求值、缓存和等质慢速路径 | L0b 逐后端记录冷热延迟、峰值、不同视角通道误差和可支持组合，核验快速路径与慢速路径等质 | L3a 设计前 |
| U6 | 服务端 Go `creative-worker` 解析 `.hdr`（Radiance RGBE）与 `.exr`（OpenEXR）的纯 Go 依赖选型与自定义魔数嗅探。v1 建议只收无压缩 / RLE / ZIPS / ZIP，PIZ、DWAA/DWAB 等明确拒绝并提示转换；解压前先按头部声明的尺寸核对上限（初拟 `64 MiB`、`≤ 8192×4096`）防解压炸弹 | L1 HDRI 上传校验与 `role = 'display'` 预览图生成 | L1 技术预研核实纯 Go 零 CGO 解析器安全性与 fuzz 边界后锁定 | L1 详细设计批准前 |
| U7 | 同槽局部盒数量、差分容差、积尘固定、前后贴花与无底色覆盖的成本及可编辑性 | L3/L4 层参数、覆盖与排序 | L0b 对拍 03、04、05 原型，连同 U1/U3 核对绑定和 512 KiB 快照，验证相同指令的局部性 | L0b 结案（L3a 开工前） |
| U8 | 组合资产实际落地时间及与既有类型、引用和 ID 分配的衔接 | L4、CG-06、A2 | L4 对齐组合库届时的批准或交付基线，明确契约承接方；以两份组合和移除邻件的场景联验 | L4 设计前确认，A2 前完成 |
| U9 | 多实例去重、候选证据与人工修改间的竞态 | L3a 图身份和操作、L3b 回看 | 100 个零件共用一张 5 KiB 图仅改变参数，再拆一份分支。测序列化大小、旧端写入、历史恢复、丢租重试、遮挡及保护区误差 | L0b，L3a 设计前 |
| U10 | 如何在不同硬件、后端和冷暖缓存下预估压力，重任务如何续作 | L3a 压力报告与等质调度，L3b 授权比较 | 记录真实强弱设备、代表帧、独立验证集、误差和区间覆盖率。验证超单批、无设备及超任务时限的恢复策略 | L0b 验证方案，L3a 设计前定指标 |
