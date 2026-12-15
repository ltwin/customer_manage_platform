# Epic 技术方案

> 影视级材质 LookDev、几何烘焙做旧与投影贴花体系（`scene-material-lookdev`）的五项核心架构决定（2026-12-15 美术评审修订稿，L0 实测前）：
> - **统一无头着色器图底座（`ShaderGraphIR v1` → 纯 TSL 编译器）**：与 `scene-procedural-world` 共用一套声明式 JSON DAG IR（含 `mapping`、`light_path` 等世界域所需节点）、服务端 Go 白名单校验与前端确定性 TSL 编译器（全部 `toVar()` 严格包裹在 `Fn(() => { ... })()` 内，兼容 WebGL2 `ivec2(tex.size())`）。材质拓扑编译缓存与运行期参数分离，每物件动态状态（`meshMapLayerIndex`、`decalSlice`、`localBBoxMinY/MaxY`）走每物件 Uniform / 缓冲间接传递，保持 `MeshPhysicalNodeMaterial` 跨物件共享且拖动滑块零着色器重编译。
> - **追踪零新增绑定 + 光栅通道打包，严守 Metal ≤ 16 纹理与 WebGPU ≤ 8 存储缓冲红线**：现行 `SSRTraceNode.SSR` 已占满 `16/16` 纹理、`probe_rays` 已占 `7/8` 存储缓冲；因此 `render/trace/hit.ts` 严禁新增纹理绑定与独立存储缓冲——L2 `mesh_map`、L3 灰度图与 L4 贴花全部**复用既有 3 张 `TraceMaps` `Texture2DArray`**，L3 分层参数与 L4 `DecalTable` 元数据全部**合并进既有单块 `TraceTables.node`**。光栅端完整核算双阴影遮罩（5–8 灯）、面光源 `LTC_HALF_1/2`、透射背景、打包 Mesh Map、共享贴花数组与 L5 扩展打包图，并在 L0 实机 Metal 锁死满载退档规则。
> - **不可变网格烘焙归档（`MMAP` v1）与纯几何权威指纹**：浏览器端基于现有 BVH 烘焙几何特征（WebGPU 加速 + CPU Worker 确定性回退），经 `creative_uploads(target="staged")` → `creative-worker` 魔数/边界静态检验 → `creativestaging.Lock/Consume` 归档为不可变 `mesh_map` 修订；在 `applyFaces` 核对原始 `topologyOf` 之后、`splitBySlot` 之前按原三角形序注入属性，不改写原 GLB、不破坏 `model.faces`；`mm1:<sha256>` 收敛为纯几何输入指纹（质量参数作绑定元数据不进 `mm1`），`mesh_map:<object_id>` 单元在 `remove_objects` / `replace_objects` 联动清理，历史恢复强制 `binding_gen = max(cur, restored) + 1` 防倒退。
> - **分通道分析式前向 TSL 投影贴花（世界空间正交基底 + 梯度钳制 `.grad()`）**：首选在做旧前后两处通过有界贴花表按局部 OBB 解析评估分通道混合（BaseColor / Normal / Roughness / Metalness / Emissive），采用世界空间逆转置正交基底做 RNM 法线混合（光栅侧转换至视图空间 `normalNode`）防非均匀缩放畸变，对投影梯度 `(dUdx, dUdy)` 施加最大幅度钳制防折角糊边与 WGSL 分叉 NaN，复用同一 TSL 函数进入 `render/trace/hit.ts`（显式限定蒙皮角色仅随根变换、不随单根骨骼变形）。
> - **完整吸收 HDRI 并严格保持锚定指纹与资产引用闭环**：`sky.kind = "hdri"` 支持内置精选 CC0 HDRI 与账号通过 `target.kind = "asset"` 上传的 `.hdr`/`.exr`（worker 魔数检验 + 60,000 线性钳制 + `role = 'display'` 512×256 色调映射预览图 + 资产库），持久化编码与 `Fingerprint` 省略默认值以保持既有锚定指纹测试零漂移（仅读取视图层 `view.go` 补齐），4K/8K 背景直采原等距圆柱图、IBL 走 PMREM，且不占用 8 张人工灯阴影配额。

## 设计上下文

- 需求、范围、整体验收标准（AC-1 至 AC-6）见 `proposal.md`；6 期串行交付路线（L0 → L5）与验收责任见 `roadmap.md`；版本规划与全局波次依赖见 `.lti/releases/2026-12-14-scene-cinematic-cg/plan.md`。
- 本方案建立在仓库已交付契约与源码之上（`.lti/contracts/architecture.md`、`data: 场景文档`、`data: 模型内容`、`data: 材质资产`、`data: 内置贴图库`、`data: 场景客户端任务`、`data: 场景任意父子层级与合并模型`、`patterns: 场景着色写法`、`patterns: 关键帧求值`、`frontend/src/creative-scene/materials/` 与 `render/trace/`），下文仅写本 Epic 增量。
- 共享决定吸收：与 `.lti/features/2026-12-04-scene-procedural-world/discovery/brainstorm.md` 共用 `ShaderGraphIR v1` 无头节点图 IR 与纯 TSL 编译核；正式吸收并取代 `scene-editor-3d` 遗留的未开工草稿 `2026-11-02-scene-hdri`。
- **采用方案**：
  - 渲染、HDRI PMREM 烘焙、网格几何特征烘焙、贴花数组打包与高阶 PBR 通道打包全部在浏览器端完成；服务端负责 Schema 校验、目录管理、权威 `bake_input_fingerprint`、`creative_uploads` 暂存静态检验、`creativestaging` 交接、`bake_mesh_maps` 客户端任务编排与渲染指纹；
  - WebGPU 与 WebGL2 双后端均支持 HDRI、已归档网格烘焙图读取渲染、分层做旧材质、投影贴花与高阶 PBR 通道；网格烘焙在 WebGPU 走 GPU 加速、在 WebGL2 走确定性 CPU Worker 回退，双端使用相同种子与采样约定；`render/trace/hit.ts` 追踪层一致性沿用既有 WebGPU 专属规则。
- **待验证假设**（L0 先验证影响格式与创作的选择，其余按「未决事项」U1–U8 收口）：
  - Metal 单着色阶段满载路径（含光栅双阴影遮罩/LTC、Workbench 8 阴影以及 `SSRTraceNode.SSR` 16/16 纹理、`probe_rays` 7/8 存储缓冲、Q5 Final Gather）下的精确绑定数与超限自动合包/阴影退档策略（U1）；
  - 网格烘焙 `atlas_2d`（含 `applyFaces` 拓扑核对后/拆分前注入的保三角形序 UV2）与 `per_vertex` 的面数/画质/耗时拐点、`xatlas` WASM 内存上限及 `render/trace` 扩展 `EXTRA_WORDS` 内存开销（U2）；
  - 分析式前向 TSL 贴花 vs 网格裁剪贴花在 16 叠层帧时、4K 细字清晰度、折角梯度钳制及 Three r186 WebGL2 `DataArrayTexture.grad()` 上的实测表现（U3）；
  - 单场景账号引用图片上限与 `import.go` 外部导入上限（当前均为 64）是否需放宽及与 `TraceMaps` 显存预算的联动（U4）；
  - `ShaderGraphIR v1` 分层栈冷编译耗时及 `render/trace/hit.ts` 对自定义 `slot.graph` 采用有限内联 `Switch` vs 代理回退的寄存器压力与帧率（U5）；
  - `.hdr` / `.exr` 在 Go `creative-worker` 的零 CGO 纯 Go 解析库选型、魔数嗅探与压缩子集边界（U6）。
  - 艺术家能否在同槽定点返修，局部位置如何随成品保存，做旧前后的贴花是否可独立控制，以及组合放置的交接方式（U7–U8）。
- **后续增强（不在本 Epic）**：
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

**光照与颜色**。先用面光源和黑白平面调亮带位置、宽度与暗边，保持底色与相机曝光不变。反射卡穿帮时记录是否需要仅反射可见选项。临时检查灯光覆盖保存在视图中，退出、取消或切换文档均清理覆盖，恢复镜头环境、灯光、曝光与后处理，不改场景修订或正式导出。复拍使用记录的独立场景配置。参考图保留基础显示变换，另存带观感审片图。L1 按契约解释输入空间并在线性工作空间生成 IBL。8192 宽的全景在水平视场 60° 的赤道上约覆盖 1365 个源像素。以同机位、相同过滤和显示设置下的原图重投影作清晰度参考。实景底片由合成专项处理。

## 领域模型与业务规则

### 共享概念

| 概念 | 含义与身份 | 不是什么 |
|---|---|---|
| HDRI 环境贴图（`hdri`） | 高动态全景等距圆柱环境图（内置目录 `hdris.json` 的 `builtin_id` 如 `studio_softbox@1`，或账号不可变 `creative_contents.kind = 'hdri'` 修订 `ccrv_…`），驱动场景 `sky.kind = "hdri"` 的背景画面、IBL 环境光照与镜面反射 | 不是普通 8-bit SDR `image`；不自动生成平行太阳光，不触发物理天空 EV100 测光体系 |
| 网格几何烘焙图（`mesh_map`） | 针对场景中单个 `primitive` 或 `model_instance` 烘焙的几何特征集（Curvature 凸凹曲率、短程 Cavity、中程 AO、Thickness 局部厚度，高度运行时另算），封装为 `MMAP` v1 二进制容器并归档为不可变内容修订（`creative_contents.kind = 'mesh_map'`），由 `scene.mesh_map_caches[object_id]` 按独立单元 `mesh_map:<object_id>` 绑定 | 不是修改后的 GLB 模型文件（绝不覆盖 `model` 修订或打乱 `model.faces` 三角形索引）；不是可单独跨场景拖入画布的资产库素材 |
| 权威烘焙输入指纹（`bake_input_fingerprint`） | 由服务端在已确认场景修订上计算的纯几何指纹 `mm1:<64位小写hex SHA-256>`，仅覆盖几何身份（模型修订 ID 或基础体类型+参数）、物件三轴绝对尺度 `abs(scale)`，以及当 `include_scene_occluders = true` 时的自身与静态场景遮挡体世界变换/几何身份（不哈希 `resolution`/`samples`/`carrier_mode` 等烘焙质量元数据，避免 `auto` 回退 `per_vertex` 或 `missing` 时指纹自相矛盾） | 不是渲染指纹（不看 `material_slots`、灯光、相机、环境；在 `include_scene_occluders = false` 时不看物件平移与旋转） |
| 统一着色器图（`ShaderGraphIR v1`） | 纯声明式无环 JSON DAG（`version = 1`），显式声明适用域 `domain: "material_surface" \| "world_sky"`、白名单纯函数节点、强类型端口连线与暴露参数表；由服务端 Go 校验结构安全，由前端确定性编译为纯 TSL 节点 | 不是任意 JS/GLSL/WGSL 脚本；不是独立于场景快照的云端代码包 |
| 分层做旧材质栈（`material_slots.<slot>.layers[]`） | 挂接在 `principled@1` 或 `textured` 槽位上的有序非破坏性覆盖层列表（至多 6 层：边缘磨损、缝隙积垢、顶面落灰、底面泥溅、糙度破面、清漆覆盖等），每层按几何遮罩（`mesh_map` 语义通道）与 3D 程序化噪波混合覆写物理 PBR 通道；存入 `material` 资产库后成为跨模型自适应的「智能材质」 | 不是仅绑定特定模型 ID 的死贴图；不会破坏原有单层槽位数据模型 |
| 表面投影贴花（`decal` 物件） | 场景树中 `kind = "decal"` 的投影盒物件（ID `sobj_…`），以局部包围盒（默认 `[-0.5, 0.5]^3` 沿局部 `-Z` 投射）向目标表面分通道混合 BaseColor / Normal / Roughness / Metalness / Emissive；支持挂接为任意几何物件的子级随动 | 不是真实三角网格几何体（不入 `clay`/`line`、不产生实体碰撞、不产生几何 Z-fighting） |

### 网格烘焙缓存状态与并发语义

沿用仓库在 `scene-simulation-system` 中已验证的正交双态模式：
1. **烘焙数据态（服务端实时按权威 `bake_input_fingerprint` 计算）**：
   - `missing`：`scene.mesh_map_caches[object_id]` 无绑定或 `cache_revision_id == null`；
   - `valid`：已绑定 `cache_revision_id` 且 `binding.input_fingerprint === current_input_fingerprint`；
   - `stale`：已绑定旧缓存但几何、尺度或（当开启场景接触 AO 时）遮挡体发生变化（撤销回到旧修订时自动恢复 `valid`）。
2. **烘焙任务态（与数据态正交）**：`idle` / `running {source: "local" | "job", job_id?, progress_0_1}`。对已 `valid` 物件重烘若失败或取消，原 `valid` 绑定完好保留。
3. **请求匹配**。`valid` 只回答几何能否沿用。按契约另比较解析后的半径、种子、算法版本、采样、场景遮挡口径、请求和实际载体及分辨率。只有两项均满足才允许 `skipped_valid`。调半径或从 512 升到 2048 触发新烘焙，未成功前保持旧图可预览。

### 核心业务不变量

- **LD-I1 严守 Metal 单着色阶段 ≤ 16 纹理与 WebGPU ≤ 8 存储缓冲红线**：
  - **追踪与计算阶段零新增绑定**：现行 `SSRTraceNode.SSR` 已占满 `16/16` 纹理、`probe_rays` 已占 `7/8` 存储缓冲；本 Epic 的 `mesh_map` 线性 RGBA、L3 灰度图与 L4 贴花贴图在追踪端一律复用现有 3 张 `TraceMaps` `Texture2DArray`（贴花层做边界 clamp/padding 防 `RepeatWrapping` 渗色），L3 分层参数与 L4 贴花元数据全部合入既有单块 `TraceTables.node`（经 header 偏移读取）；
  - **光栅阶段满载守线**：完整计入双阴影遮罩（Realtime GI 5–8 灯）、面光源 `LTC_HALF_1/2`、透射背景、打包 Mesh Map 共享数组、共享贴花数组与 L5 扩展打包图，并在 L0 实机 Metal 确认 Workbench 满 8 阴影极端组合下的自动合包/阴影退档规则。
- **LD-I2 统一 `ShaderGraphIR v1` 单一事实源**：`scene-material-lookdev` 与 `scene-procedural-world` 共享同一份节点白名单（包含 `mapping` 与 `world_sky` 域所需的 `light_path`）、类型校验器（Go + TS 共享测试向量）与纯 TSL 编译器；编译产出的全部 TSL 图严格满足：① `toVar()` 全位于 `Fn(() => { ... })()` 内；② 无墙钟时间与非确定性随机；③ 禁止分叉控制流内隐式导数采样；④ 使用 `tex.size()` 须显式 `ivec2(tex.size()).toConst()` 兼容 WebGL2。
- **LD-I3 参数微调零着色器重编译且材质实例不按物件克隆**：分层做旧栈采用固定拓扑参数化 TSL 函数，参数走 Uniform 与合并入 `TraceTables.node` 的层参数段；每物件差异量（`meshMapLayerIndex`、`decalSlice(offset, count)`、`localBBoxMinY/MaxY`）经 `objectGroup` 每物件 Uniform / 共享 `ObjectLookDev` 缓冲与单一共享 `MeshMapArray`（`Texture2DArray`）间接传递，绝不写入 `instances.ts` 的 `keyOf`，保持 `MeshPhysicalNodeMaterial` 跨物件共享且拖动滑块 0 次 WGSL/GLSL 重编译。
- **LD-I4 烘焙不改写原始 GLB、不破坏 `model.faces` 索引与 BVH 扩展同步**：`mesh_map` 归档为独立不可变内容修订（`MMAP` v1），通过 `(mesh_path, primitive_index, topology_fingerprint)` 精确对齐原网格；模型组装时须在 **`applyFaces` 核对原始 `topologyOf` 之后、`splitBySlot`（`extract`）执行之前**按原始三角形序 `0..T-1` 注入 `uv2` / `per_vertex` 属性（由 `extract` 自动 `gather` 全部属性），既不破坏 `topologyOf` 也不改写源 GLB；`render/trace/cache.ts` 同步扩展 `EXTRA_WORDS` 并递增 `BUILDER_VERSION` 承载 `uv2` / `per_vertex` / `TEXCOORD_1`。
- **LD-I5 独立绑定单元、删并联动与单调 `binding_gen` 防倒退**：
  - `scene.mesh_map_caches[object_id]` 归独立并发单元 `mesh_map:<object_id>` 并携带单调递增 `binding_gen`；`remove_objects` 与 `replace_objects`（模型合并）均同步清除被删物件的绑定并将其列入 `removed_units`；
  - 历史恢复（`restore_units` 与整档恢复）仅在目标物件仍存在时恢复绑定，并强制写入 **`binding_gen = max(current_gen, restored_gen) + 1`** 保证代次严格单调，彻底杜绝历史回退令先前被拦下的迟到烘焙重新合法；`type.go` 恢复校验同步扩展覆盖 `hdri` 与 `mesh_map` 修订。
- **LD-I6 智能材质与特定网格解耦（I7 复制语义与模型/材质双存库引用闭环）**：`material_slots.<slot>.layers[]` 与 `graph` 只引用语义通道名（`curvature` / `cavity` / `ao` / `thickness` / `height`），绝不硬编码特定 `mesh_map` 修订 ID。无论是「材质存入资产库（`SaveMaterialToLibrary`）」还是「模型存入资产库（`SaveModelToLibrary` + `creativecontent.TextureImageIDs`）」，均须完整收集槽位基础贴图、L3 自定义灰度图与 L5 扩展贴图写入 `creative_content_revision_refs(role='texture')`；`creativescene/agent.go` 的 `readableImages` / `textureReadableInTx` 同步覆盖上述图片与 HDRI。应用到其他物件时自动绑定目标物件自身的 `mesh_map`：`missing` 或子网格拓扑不符时回退中性常量（`curvature=0.5, cavity=1.0, ao=1.0, thickness=1.0, height=bbox_norm_y`）；`stale` 且子网格拓扑仍匹配时视口继续用旧烘焙图预览并显式提示过期（离屏 `render_view` 附 `mesh_map_warnings`）。
- **LD-I7 光栅与 `render/trace/hit.ts` 同源一致**：HDRI PMREM、网格烘焙图、分层做旧栈、投影贴花及 L5 清漆/吸收色在光栅主视图、`lit` 导出、屏幕外镜面反射、DDGI 探针与 Final Gather 命中点中共用参数与遮罩语义，按各路径采样能力分别验收，且严格在 `SSRTraceNode.SSR` 16/16 纹理与 `probe_rays` 7/8 存储缓冲约束内实现。
- **LD-I8 重派生数据外置与 512 KiB 快照红线**：场景快照绝不内联烘焙像素、自动 UV 缓冲或 HDR 像素；所有 `hdri`、`mesh_map` 及贴花/分层/L5 引用的 `image` 修订均在每次场景快照编码、命令应用与历史恢复时全量收集入 `creative_document_content_refs`，并通过 `creativemedia/gc.go` 自动回收无持有方修订；通用候选采纳（`candidates.go`）拒绝 `mesh_map`，画布节点命令（`graph_commands.go`）拒绝 `hdri` 与 `mesh_map`。
- **LD-I9 贴花服从单树层级与通道纯净性**：`kind = "decal"` 遵循 `data: 场景任意父子层级与合并模型` 的 `shown(o)` 级联显隐与子树删除语义（显式约定：挂接蒙皮角色时仅随根变换联动，不随单根骨骼变形）；贴花仅作用于 `lit` / 材质预览 / `render_view(lit)`，绝不影响 `clay` / `line` / 线框，在 `transparent_background = true` 下绝不污染空背景 alpha（`alpha = 0`）。
- **LD-I10 存量场景与锚定测试渲染指纹零漂移**：未使用新特性的存量场景上线后 `lit` / `clay` / `line` 渲染指纹逐字节一致；`sky.kind = "hdri"` 的可选参数在持久化编码与 `Fingerprint` 阶段取默认值时一律省略（仅 `view.go` 读取响应层补齐），确保 `{"kind":"hdri","hdri":"studio@1"}` 锚定测试零破坏。
- **LD-I11 账号隔离（ADR-001）与配额安全**：所有上传、暂存候选、HDRI/贴花/烘焙图读取、资产库入库与客户端任务严格执行 `account_id` 隔离与账号存储配额；内置库（HDRI / 工业贴图 / 工业贴花）跨目录保持全局唯一 `builtin_id`，不计账号配额。

### 数据所有权与一致性边界

- **`backend/internal/creativescene`**：维护权威内置目录（`hdris.json`、扩展 `materials.json`、`decals.json`、`smart_materials.json`）与共享节点表（`shader_nodes.json`，均经 `make generate` 同步前端并由 `make generate-check` 守卫）；负责 `sky.kind = "hdri"` 校验、`ShaderGraphIR v1` 与 `layers[]` 校验、`decal` 物件校验、L5 扩展贴图与安全关键帧通道校验、权威纯几何 `bake_input_fingerprint`、`mesh_map:<object_id>` 并发绑定（含 `remove_objects`/`replace_objects` 联动与历史恢复单调 `binding_gen`）、`bake_mesh_maps` 客户端任务编排（扩展 `hostErrorCodes`）、`SaveMaterialToLibrary` / `SaveModelToLibrary` 全量引用收集、助手 `readableImages` 扩展、全量 `creative_document_content_refs` 收集与渲染指纹计算。
- **`backend/internal/creativemedia` & `creativestaging` & `creativecontent` & `cmd/creative-worker`**：扩展 `'hdri'`（L1）与 `'mesh_map'`（L2）内容与上传种类；`verify.go` 扩展自定义魔数嗅探（`#?RADIANCE`/`#?RGBE`、OpenEXR `0x762f3101`、`"MMAP"`）；worker 静态检验 `.hdr`/`.exr`（解码边界、有限值、尺寸上限、生成 512×256 色调映射 `role = 'display'` 预览图）与 `MMAP` v1 二进制容器边界；经 `creativestaging.Lock/Consume` 交接 `mesh_map` 暂存候选；`creativecontent.TextureImageIDs`（`model_facts.go`）扩展收集 L3/L5 贴图引用；更新 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单；`candidates.go` 拒绝采纳 `'mesh_map'`，`creativecanvas/graph_commands.go` 拒绝 `'hdri'` 与 `'mesh_map'`。
- **`backend/internal/creativelibrary`**：在 `assetKinds`（`list.go`）加入 `'hdri'` 以支持账号 HDRI 资产入库与检索（L1），扩展内置资产统一检索支持 `kind: "hdri"` 与 `kind: "decal"`。
- **`backend/internal/creativeagent` & `creativemcp`**：扩展 `creative_agent_tool_tasks` 并基于迁移 `0089`（保留终态过滤条件）重建 `creative_scene_jobs_tool_task` 触发器纳入 `bake_mesh_maps`；扩展 `read_scene` / `edit_scene` / `search_assets` / `read_asset` 与新增 `bake_mesh_maps` 领域工具（外部 MCP 按工具与客户端任务能力接入）。
- **`frontend/src/creative-scene/`**：纯渲染与烘焙模块（`shadergraph/`、`baking/`、`materials/`、`decals/`、`world/hdri.ts`）零 `panels/` 依赖，供交互视口与 `host/executor.ts` 共用。

## 架构设计

```mermaid
flowchart TB
  subgraph Browser["浏览器端 frontend/src/creative-scene"]
    UI["环境面板 / 材质图层栈 / 烘焙按钮 / 贴花属性栏"]
    STORE["场景状态 + 正交烘焙状态 + 材质资产入库"]

    subgraph Core["纯逻辑与着色核心（无 panels/ 依赖，视口与 executor 共用）"]
      HDRI["world/hdri.ts (L1)<br/>Equirect 原图背景 + 60000 钳制 + PMREM IBL"]
      BAKE["baking/ (L2)<br/>BVH 曲率/缝隙/AO/厚度烘焙<br/>WebGPU 加速 + CPU Worker 回退 → MMAP v1"]
      SG["shadergraph/ (L3 · 与 procedural-world 共享)<br/>ShaderGraphIR v1 校验 + 拓扑缓存 + 纯 TSL 编译器"]
      MAT["materials/ (L1/L3/L5)<br/>基础 PBR + 分层做旧栈 + L5 扩展自动打包"]
      DECAL["decals/ (L4)<br/>DecalTable + 共享 Texture2DArray<br/>分析式 OBB 投影 + 显式 .grad()"]
    end

    TRACE["render/trace/ (L2–L5 · 零新增纹理/存储缓冲)<br/>复用单块 TraceTables.node + 3 张 TraceMaps 数组<br/>扩展 EXTRA_WORDS & BUILDER_VERSION · hit.ts"]
    PIPE["SceneRenderer (Workbench / Realtime GI / WebGL2)"]
    EXEC["host/executor.ts<br/>认领 bake_mesh_maps / render_view / export_shots"]
  end

  subgraph Backend["服务端 backend/internal"]
    AGENT["creativeagent (内置) + creativemcp (按能力接入)<br/>edit_scene · bake_mesh_maps · search_assets · render_view"]
    SCENE["creativescene<br/>hdris/materials/decals 权威目录 · ShaderGraphIR 校验<br/>权威 mm1 指纹 · mesh_map:<id> 单元 · jobs · 渲染指纹"]
    STAGE["creativemedia + creative-worker + creativestaging<br/>HDR/EXR & MMAP v1 校验 → WriteMediaAndRetain → Lock/Consume → GC"]
    LIB["creativelibrary<br/>hdri / material 资产与内置检索"]
    OBJ["immutablefs.ObjectStore<br/>scene-hdris/ · scene-textures/ · scene-decals/"]
  end

  UI --> STORE
  STORE --> HDRI & MAT & DECAL
  UI -- "一键烘焙" --> BAKE
  EXEC -- "认领 bake_mesh_maps" --> BAKE
  BAKE -- "target=staged 上传 MMAP v1" --> STAGE
  BAKE --> MAT & TRACE
  SG --> MAT & TRACE
  MAT --> PIPE
  DECAL --> MAT & TRACE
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
| `frontend/src/creative-scene/baking/`（L2） | 基于 `three-mesh-bvh` 烘焙 Curvature / Cavity / AO / Thickness，WebGPU Compute 加速与确定性 CPU Worker 回退，无 UV 模型保持三角形序的自动烘焙 UV2 生成，`MMAP` v1 编解码与按修订有界本地缓存 | 不修改源 GLB 几何、不直接操作 React UI 或写数据库 |
| `frontend/src/creative-scene/shadergraph/`（L3，共享核） | `ShaderGraphIR v1` 前端校验、规范化拓扑哈希、节点编译缓存、纯 TSL 节点库（噪声/Voronoi/波纹/渐变/Grunge/ColorRamp/Math/Mix），为 `material_surface` 与 `scene-procedural-world` 的 `world_sky` 提供统一编译入口 | 不执行任意 JS 字符串，不持有编辑器面板状态 |
| `frontend/src/creative-scene/materials/`（L1/L3/L5） | 扩展工业 PBR 与智能做旧目录消费、分层做旧栈 Uniform 驱动组装、网格烘焙图绑定与未烘焙中性回退、L5 扩展贴图自动通道打包与 `TEXCOORD_1` 映射 | 不破坏既有 `principled@1` / `pattern` / `textured` 外观 |
| `frontend/src/creative-scene/decals/`（L4） | 维护 `DecalTable` 元数据缓冲、共享贴花 `Texture2DArray`（按分辨率分层与引用计数回收）、按对象/空间剔除贴花切片，提供供光栅与 `hit.ts` 共用的分析式 TSL `evalDecals` | 不把贴花渲染进 `clay`/`line`/阴影投影体或透明空背景 |
| `frontend/src/creative-scene/render/trace/`（L2–L5） | 零新增纹理绑定与零新增独立 StorageBuffer：将 L3 分层参数与 L4 贴花元数据合并进单块 `TraceTables.node`（经 header 偏移读取），复用既有 3 张 `TraceMaps` 数组承载 `mesh_map`/灰度图/贴花；扩展 `cache.ts` `EXTRA_WORDS` 并递增 `BUILDER_VERSION` 承载 `uv2`/`per_vertex`/`TEXCOORD_1` | 不破坏 `SSRTraceNode.SSR` 16/16 纹理与 `probe_rays` 7/8 存储缓冲红线；未启用新特性时不增存量开销 |
| `backend/internal/creativescene` | 权威内置目录（HDRI/材质/贴花/智能做旧）、`ShaderGraphIR v1` 服务端安全校验、权威 `mm1` 指纹、`mesh_map:<object_id>` 单元与代次核对、`bake_mesh_maps` 编排、快照全量 `refs` 收集与渲染指纹 | 不在服务端渲染、解码纹理做烘焙或执行外部脚本 |
| `backend/internal/creativemedia`、`creativestaging`、`cmd/creative-worker` | `'hdri'` 与 `'mesh_map'` 校验、HDR 色调映射缩略图生成、暂存候选交接与 `gc.go` 回收白名单 | 不允许画布通用节点直接采纳 `mesh_map` 或 `hdri` |

### 依赖方向与失败恢复

- **后端单向依赖**：严格保持 `httpapi` / `creativemcp` → `creativeagent` → `creativescene` → `creativelibrary` / `creativestaging` / `creativecontent` / `creativemedia` → `platform/store`，零循环依赖。
- **失败与降级边界**：
  - **HDRI 加载/解码失败**：视口显示中性暗灰占位并提示错误，不崩溃；离屏 `lit` 导出与 `render_view(lit)` 遇到不可用 HDRI 明确报错拒绝出图（同既有不可用图片规则）。
  - **网格烘焙中途场景变动**：`bake_mesh_maps` 客户端任务持有效租约提交 `complete` 时若目标物件 `bake_input_fingerprint` 或 `binding_gen` 已变，服务端返回 200 并在完成事务持久化终态 `state = "failed"`（`code = "bake_input_changed"`）、不消费暂存上传且不覆盖旧绑定，杜绝 409 误判丢租重试；编辑器手动提交 `commit_mesh_map` 失配则返回标准 `409 creative_state_conflict`。
  - **设备丢失或内存不足**：烘焙中止后释放临时 GPU/WASM 内存、保留既有 `valid`/`stale` 绑定；无 UV 高模若自动 UV2 超过内存/时间预算，仅在 `auto` 请求时按策略回退 `per_vertex` 载体并向创作者与助手如实回报 `carrier = "per_vertex"`。
  - **贴花/扩展贴图超纹理数组上限**：超出单设备 `Texture2DArray` 层数或显存预算的贴花在视口降级跳过并在渲染面板提示；离屏导出遇到预算不足明确失败，绝不静默产出残缺画面。
  - **出图前检查**。只检查可见、实际依赖烘焙的通道。缺失、过期、拓扑不符、质量不匹配或自动退档尚未确认时，按契约返回物件清单，保留预览。正式出图要求修复，或明确接受当前几何有效的实际质量。

## 技术选型

| 议题 | 采用方案 | 备选方案 | 取舍理由与 L0 验证条件 |
|---|---|---|---|
| **HDRI 背景与反射分离**（L1） | `skyMesh` 直采旋转后等距圆柱原图（模糊时切 PMREM mip）；`scene.environment` 与 `hit.ts` 消费 60,000 钳制后的 PMREM | 背景与 IBL 全用 PMREM | PMREM 仅 256px/面，4K/8K 导出背景明显发糊；直采避免额外模糊，实际细节受原图与视场角限制 |
| **网格几何特征存储载体**（L2） | `MMAP` v1 支持双模式：`atlas_2d`（单张线性 RGBA 打包图 + 保持三角形序的自动烘焙 UV2）为主，仅在 `auto` 下高密网格或超时场景可切换 `per_vertex`（每顶点 4×uint8，0 纹理槽） | ① 仅复用 `TEXCOORD_0`；② 仅用顶点属性 | 代码模型常无 UV 或有阵列重叠 UV，直烘 `TEXCOORD_0` 必花图；低面数平板单靠顶点属性无法表达邻近零件投射的细微缝隙 AO。L0（U2）实测标定双模式自动切换阈值 |
| **无头着色器图底座**（L3） | 统一 `ShaderGraphIR v1` JSON DAG（共享 `material_surface` 与 `world_sky`）+ 面板化 `layers[]` 语法糖编译/下沉至固定参数化分层栈 | ① 做两套独立 IR；② 直接允许沙箱 JS 写着色器 | 统一 IR 消除与 `scene-procedural-world` 重复建设；纯声明式白名单零 XSS 风险且天然兼容 `render/trace` 与未来 Path Tracing |
| **`render/trace/hit.ts` 消费材质分层与自定义图**（L3） | 分层做旧栈走零重编译静态 TSL 函数 + 合并入 `TraceTables.node` 的层参数段（0 新增纹理/存储缓冲）；自定义 `slot.graph` 在 `hit.ts` 首选有限槽位内联 `Switch` 或参数代理（不在 L3 提前引入重型 GPU SSA 字节码 VM） | ① 每个自定义图重编整条光追管线；② 在 `hit.ts` 内写通用 48 节点字节码 VM | L3 无可视化节点画布，绝大多数硬表面需求由固定拓扑 `layers[]` 满足；避免在 `SSRTraceNode.SSR`/`probe_rays` 硬件紧绷前提下引入高寄存器压力的字节码 VM（L0 U5 实测有限内联 `Switch` 成本后定档） |
| **表面投影贴花渲染架构**（L4） | 首选**前向分析式 TSL 投影贴花**：分做旧前后两档按每物件有界贴花切片读取贴花表 + 共享 `Texture2DArray`，世界空间逆转置正交基底 RNM 法线混合（光栅转视图空间 `normalNode`）+ 梯度钳制显式 `.grad(dUdx, dUdy)`；追踪端复用 `TraceMaps` + `TraceTables.node`（WebGL2 用 `RGBA32F` DataTexture + `DataArrayTexture`） | ① Deferred G-Buffer / D-Buffer Decal；② 独立网格裁剪 `DecalGeometry` | `SceneRenderer` 是 Forward+，引入 D-Buffer 需额外 3 张全屏纹理必破 Metal 16 纹理红线且难与光追一致；网格裁剪难以无损实现「仅法线/仅糙度叠加在分层做旧之上」且易有透明排序/深度偏移瑕疵。L0（U3）实测对拍两者并验证 WebGL2 `DataArrayTexture.grad()` 与 4K 细字清晰度 |
| **高阶 PBR 贴图通道扩展**（L5） | 保持数据契约语义清晰（各通道独立声明），浏览器渲染前自动按需把标量扩展图打包为至多 2 张 GPU 线性 RGBA 纹理 | 每个扩展通道单独绑一张 2D Texture | 直接单绑会瞬爆 Metal 16 纹理上限；客户端按需合包兼顾 glTF 导出还原度与硬件预算安全 |

## 关键机制

### 1. Metal ≤ 16 纹理与 WebGPU ≤ 8 存储缓冲全景预算表（U1 实测基准）

必须**同时核算追踪/计算阶段与光栅片元阶段**，杜绝只算光栅而打爆追踪层的隐蔽崩溃：

#### A. 追踪与计算阶段（零新增资源绑定红线）
| 阶段 | 当前已占资源（源码实测） | 本 Epic 增量 | 复用与控线手段 |
|---|---|---|---|
| `SSRTraceNode.SSR`（片元追踪） | **16 / 16 纹理**（`seen`/`depth`/`normalPacked`/`base`/`velocity`/`history` 6 + `DFG_LUT`/`LTC_HALF_1/2`/`environment` 4 + `trace_maps_{color,normal,orm}` 3 + `probes.{irradiance,depth,state}` 3） | **+0 纹理** | L2 `mesh_map` 线性 RGBA、L3 灰度图与 L4 贴花全部合入既有 `trace_maps_{color,normal,orm}` 3 张 `Texture2DArray`（贴花层做边界 clamp/padding 防 `RepeatWrapping` 渗色） |
| `probe_rays`（计算追踪） | **7 / 8 StorageBuffer**（`layer.{nodes,index,vertices,transforms,extras}` 5 + `tables.node` 1 + `d.rays` 1） | **+0 存储缓冲** | L3 分层做旧参数表与 L4 `DecalTable` 元数据统一合并写入单块 `TraceTables.node`（经 header 偏移段索引），不新建独立缓冲 |
| Q5 Final Gather（追踪） | 复用 `trace_maps` 与 `tables.node` | **+0 纹理 / +0 缓冲** | L0 同步在 Q5 启用态核查总绑定数 |

#### B. 光栅材质片元阶段（含双阴影遮罩、面光源 LTC 与每物件共享数组）
| 槽位来源 | Workbench 满载路径 | Realtime GI 不透明路径（5–8 灯） | 控制手段 |
|---|---|---|---|
| 基础 PBR（BaseColor / Normal / ORM / Emissive） | 3–4 | 3–4 | 同对象复用、空通道共用 1×1 占位纹理 |
| 阴影（阴影贴图 vs Q4 双阴影遮罩） | ≤ 8 | **2**（`tracedShadowMask0/1`） | 遵守 `patterns: 场景着色写法` 互斥规则 |
| 环境 PMREM + 面光源 `LTC_HALF_1/2` + 透射背景 | 3（透射材质 4） | 3（不透明 3，透射走单独路径） | 无面光源场景省去 2 张 LTC |
| **L2 网格烘焙共享数组 + L3 可选灰度图** | **0–1**（打包进单一共享线性 `LookDevArray`） | **0–1** | L2 `mesh_map` 与 L3 可选灰度图共用同一张线性 RGBA `Texture2DArray`（`per_vertex` 模式无灰度图时为 0） |
| **L4 共享贴花数组（Decal Arrays）** | **0–2**（仅该物件贴花切片非空时绑定） | **0–2** | Color+覆盖遮罩 1 张 + Normal/Rough/Metal 1 张（或 L0 验证合入共享数组） |
| **L5 高阶 PBR 扩展打包图** | **0–1** | **0–2** | 仅配置扩展贴图时按需合包绑定 |
| **最重理论峰值** | **17–21（需 L0 控线！）** | **12–14（≤ 16 安全）** | 见下方 L0 U1 强制控线策略 |

> **关键控线策略（L0 U1 实测拍板）**：① **Realtime GI 不透明路径**把 L2 烘焙图与 L3 灰度图合入同一张线性 `Texture2DArray` 后，最重峰值落在 12–14 ≤ 16；② **Workbench 满 8 阴影 + 面光源 LTC + 全通道贴图 + 贴花**的理论峰值会超过 16，L0 必须在本机 Metal 实测并锁死确定性控线方案（例如：光栅下将 L2 烘焙图 + L3 灰度图 + L4 贴花法线/ORM 复用同一组线性 `Texture2DArray` 压至总计 ≤ 2 张数组，并在 Workbench 极端满载槽位按确定规则把该材质接收的阴影贴图上限收敛至可用槽位或独立贴花/扩展策略），绝不允许 Metal 管线静默编译失败黑屏。

### 2. 网格几何烘焙与跨设备确定性复用（L2）

```mermaid
sequenceDiagram
  participant User as 创作者 / AI 助手
  participant API as creativescene
  participant Exec as 浏览器端 baking/ (视口或 executor)
  participant Worker as creativemedia + worker

  User->>API: 提交烘焙设置 (UI 按钮或 bake_mesh_maps 任务)
  API-->>Exec: 核对目标、设置和实际质量，冻结 mm1 与 binding_gen，命中项跳过计算
  Exec->>Exec: 未命中项 1. 校验几何与拓扑指纹<br/>2. 若无有效非重叠 UV 且 ≤ 阈值 → 确定性生成保三角形序 UV2<br/>3. 固定种子 BVH 烘焙 Curvature/Cavity/AO/Thickness<br/>4. 打包 MMAP v1 二进制
  Exec->>Worker: 仅新烘焙项上传 target=staged, declared_kind=mesh_map
  Worker->>Worker: 静态校验 MMAP 头/字节边界/拓扑表 + 计算 sha256
  Worker-->>Exec: upload_id (ready + 暂存候选)
  Exec->>API: commit_mesh_map 或 complete(bake_mesh_maps)
  API->>API: 文档锁内 复核全部项 mm1、代次与跳过条件，锁定新候选<br/>一致 → Consume 候选并写入 mesh_map:<object_id> 单元 + 全量 refs
  API-->>User: 绑定生效 (valid) / 指纹漂移则 409 或任务持久化 failed(bake_input_changed)
```

- **U2 先对拍再定存储**。固定模型、射线序列、光位、图集边长与预算。对照组沿用 G 合并短中程、B 厚度、A 高度的原方案。候选组把 G、B 分给短程和中程，A 存厚度。用 1、3、10 毫米倒角、小五金、大箱体及可移走的邻件比较遮罩分离、边界渗色、耗时、内存与追踪开销。两种载体都验，不能把低面平板上顶点插值丢失的槽内细节视为通过。下列为候选布局，语义须独立，最终布局在 L0 后回填 L2。
  - **R 有符号曲率**。由邻接二面角与加权法线差得到。平面为 0.5，凸边更高、凹边更低。采样半径控制识别的几何尺度，露底宽度另由层内色阶控制。
  - **G 短程 Cavity、B 中程 AO**。用固定种子和低差异半球射线分别统计两个距离的未遮蔽率，深缝为 0、敞开为 1。缝隙仅取自身，场景遮挡仅可选地参与中程 AO。烘焙 AO 作为显式遮罩输入，默认不再乘入材质 AO 或 GI。
  - **A 厚度**。沿反法线半球余弦加权估算归一化厚度，极薄为 0、厚实为 1。开放或无有效命中处取中性值并提示。
  - **运行时高度**。统一按物件局部包围盒归一化 Y，零高时取 0.5，按物件传递，同一物件跨子网格连续。独显高度不依赖烘焙 UV。

### 3. 统一无头着色器图（`ShaderGraphIR v1`）与分层做旧下沉（L3）

- **结构与安全边界**：
  - JSON DAG 含 `{version: 1, domain, nodes[], edges[], outputs, exposed_params?}`（采用顶层 `outputs` 端口映射，不设冗余输出节点）；
  - 服务端 Go 与前端 TS 共用一份节点规格表（`shader_nodes.json` 经 `make generate` 同步）：白名单涵盖共享纯函数算子（`constant`、`param`、`mapping`、`noise_fbm`、`voronoi`、`wave`、`gradient`、`checker_grid`、`grunge_triplanar`、`math`、`vector_math`、`map_range`、`color_ramp`、`mix`、`clamp_saturate`）及域专属输入节点（`material_surface` 域为 `surface_geometry`；`world_sky` 域为 `world_ray` 与 `light_path`（`is_camera_ray`））；
  - 硬上限：`nodes ≤ 48`、`edges ≤ 96`、最大图深度 `≤ 16`、单槽位图 JSON `≤ 16 KiB`、`exposed_params ≤ 24`；Kahn 算法强校验无环与端口类型兼容（允许 `float → vec3`、`float → color` 及 `color ↔ vec3` 隐式兼容，其余跨类型拒绝）。
- **分层做旧栈（`layers[]`）语义**：
  - 按数组顺序自底向上（最多 6 层）非破坏性混合到已应用做旧前贴花的 PBR 表面 `{albedo, roughness, metalness, normal, ao, emissive, clearcoat, clearcoat_roughness}`；
  - 每层定义 `{id, type, enabled, opacity, mask, override}`：
    - `mask` 由「几何通道（`curvature_convex` / `curvature_concave` / `cavity` / `ao` / `thickness` / `top_facing` / `bottom_height` / `uniform`）× 3D 噪波/Grunge 破面（尺度、对比度、种子、三平面或可选自定义灰度图）× 色阶阈值（`level_min`, `level_max`, `contrast`）」计算 `[0, 1]` 遮罩权重；
    - `override` 仅改写该层显式配置的通道键（例如「边缘磨损层」配置 `albedo` 露金属银灰 + `metalness` 0.92 + `roughness` 0.28，省略 `normal` 即透传原法线；「糙度破面层」仅配置 `roughness` 做乘加扰动，彻底打破均匀高光塑料感）。
  - **定点返修**。生成遮罩后按顺序应用物件局部羽化盒。增强向 1 混合，排除向 0 混合，再乘层不透明度和通道权重。参数与所在层一并提交，助手可读写并按原单元撤销。两条渲染路径共用盒变换和公式，固定上限在 U7 验证，参数并入既有层表。预览支持当前层独显、与修改前叠看及隔离各表面通道，调试模式不写正式输出。
  - **积尘**。生成时把世界坐标的向上方向通过物件线性变换的逆矩阵转入局部，归一化后记录为 `rest_up`。固定姿态的几何法线与该方向决定朝上权重，可叠加自身遮蔽。随后只读局部值，避免开盖时旧灰尘改向。显式重新生成才按新姿态重取。配方应用时重建定位参数，成品组合保留它们。
  - **材料交界**。同一带清漆的喷漆钢板保留四个对照区。浅划痕只改变清漆响应，磨至色漆处移除清漆，露钢处同时恢复金属反射与底材糙度，完全锈蚀处清漆和金属度归零。未指定通道仍透传，工业配方须显式声明跨材料的变化。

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
- **排序确定性**：顺序为基础 PBR → `before_weathering` → 分层栈或自定义图显式输出 → `after_weathering` → 光照。每档内部按贴花 `sort_order` 升序，同 `sort_order` 按物件 `id` 字典序稳定排序，组合重放按 `tie_rank` 分配新 ID 保留原有相对次序，杜绝多贴花重叠闪烁。
- **投影控制与复用**。只使用投影前的几何法线判断角度，避免铆钉反向改变自身覆盖。覆盖率按契约打入已有颜色层 alpha，法线、糙度、金属度仍独立。以两个不同底材验非矩形油印和铆钉，另查两个阶段合计的贴花上限。L4 与组合库协同处理内部 ID、修订持有、外部目标和场景遮挡，按 `contracts.md` 的组合存放规则验双副本。

## 接口设计

全部共享 HTTP/场景命令/内置目录/客户端任务接口在 `contracts.md` 中定义一次（共 5 组独立 `api: ADD` 契约，各由对应 L1–L5 子项完整交付）：
- `api: ADD 读取内置 HDRI 与环境上传`（L1）
- `api: ADD 网格烘焙提交与任务接口`（L2）
- `api: ADD 分层做旧材质命令与资产兼容`（L3）
- `api: ADD 贴花命令与内置贴花读取`（L4）
- `api: ADD 高阶 PBR 通道命令与关键帧扩展`（L5）

兼容安排：所有扩展均为向后兼容增量，OpenAPI 随各子项更新并执行 `make generate` + `make generate-check`；涉及新内容种类（`'hdri'`、`'mesh_map'`）与新客户端任务种类（`'bake_mesh_maps'`）的数据库迁移严格遵循「先迁移 DB 与升级 `creative-worker` / GC 白名单 → 再升级后端 API 与前端」顺序，前向修复。

## 数据与存储设计

全部共享数据结构、存储形态、主数据/派生角色、并发单元、GC 闭环与渲染指纹规则在 `contracts.md` 中定义一次（共 7 组独立 `data: ADD` 契约）：
- L1：`data: ADD HDRI 环境配置与内置库`、`data: ADD 工业硬表面内置材质扩展`
- L2：`data: ADD 网格几何烘焙缓存与绑定`、`data: ADD 网格烘焙客户端任务`
- L3：`data: ADD 统一着色器图与材质分层栈`
- L4：`data: ADD 表面投影贴花物件与内置贴花库`
- L5：`data: ADD 高阶 PBR 贴图与体积吸收通道`

跨存储一致性摘要：
- 场景快照（PostgreSQL `creative_content_revisions.payload`）仅存声明式配置、贴花变换与不可变内容修订 ID，严守 `≤ 512 KiB`；
- 二进制原件（`.hdr`/`.exr`、`MMAP` v1、贴花/扩展贴图图片）存放在对象存储并受 `creative_contents` / `creative_content_revisions` / `creative_document_content_refs` / `creative_content_revision_refs` 原子保护；
- 浏览器端本地持久化缓存（IndexedDB/OPFS 择一，按账号与 `content_revision_id` 隔离）纯属可抛弃派生，损坏或驱逐时随时凭媒体票据从服务端拉取重建；
- 平台内置 HDRI（`scene-hdris/`）、内置工业贴图（`scene-textures/`）与内置贴花（`scene-decals/`）采用内容寻址 `<sha256>.<ext>` 存入 `immutablefs.ObjectStore`，经 `creativectl` 幂等导入，不进账号表、不计账号配额。

## 验证与交付

- **共享不变量组合验证**：
  - **Metal 16 纹理与零 NaN 守卫**：L0 建立满载最重路径自动化 e2e（本机 Metal GPU 真机 + WebGL2 兼容对照），L1–L5 每次合入均补跑对应场景，杜绝 SwiftShader 绿而 Metal 黑屏（参见 lesson `webgpu-16-textures-metal-only`）；
  - **冷/暖着色器编译基准**：按 lesson `webgpu-perf-warm-shader-cache` 分开记录冷编译与热缓存耗时，验收拖动分层做旧参数 0 次着色器重编译；
  - **光栅 vs 光追一致对照**：复用既有 `hitCheck` 对照框架，逐像素检验分层做旧与投影贴花在光栅与 `render/trace/hit.ts` 下 `albedo` / `roughness` / `metalness` / `normal` 误差在阈值内；
  - **分路径看图**。现有追踪贴图层为视口 512、导出 1024（`render/trace/maps.ts` 的 `LAYER_SIZE`）。U3 记录镜中投影字高、可辨细纹及主视图与镜像差异，单验探针和 Final Gather 的能量与色彩贡献。WebGL2 验光栅、屏幕空间与 CPU 回退，不要求 WebGPU 画外追踪。
  - **存量指纹零漂移与 GC 闭环**：后端单测验证存量快照指纹逐字节不变；集成测试（`storetest.NewURL(t)`）验证暂存校验、候选消费、并发冲突、`bake_input_changed` 持久化失败、历史恢复复用、跨账号 404/403 拒绝与彻底删场后 GC 回收。
- **迁移与上线顺序**：
  - L1 含 SQL 迁移（`creative_contents.kind`、`creative_uploads.declared_kind`、`creative_upload_candidates.declared_kind`、`creative_assets.kind` 新增 `'hdri'`）：先跑迁移并升级 `creative-worker`、导入内置 HDRI 与工业贴图对象存储文件，再升级 API 与前端；
  - L2 含 SQL 迁移（三张媒体表新增 `'mesh_map'`，`creative_scene_jobs.kind` 与 `creative_agent_tool_tasks.tool_key` 及触发器 `creative_scene_jobs_tool_task` 新增 `'bake_mesh_maps'`）：同样先迁移与升级 worker，再开放写入；
  - L3/L4/L5 无破坏性表结构变更（L4 需先导入内置贴花对象存储文件），均为前向修复。

## 未决事项

| 编号 | 问题 / 待验证假设 | 影响的设计或子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| U1 | 光栅阶段（Realtime GI 双阴影遮罩 + 面光源 LTC + 全通道贴图，及 Workbench 8 阴影）与追踪阶段（`SSRTraceNode.SSR` 16/16 纹理、`probe_rays` 7/8 存储缓冲、Q5 Final Gather）在本机 Metal 下的精确资源计数及 Workbench 超限自动合包/退档策略 | 架构设计、L2、L4、L5 | L0 穿刺在本机 Metal 真机实测全组合管线编译与绑定表，锁定追踪零新增复用布局与 Workbench 安全退档规则 | L0 穿刺结案（L2 开工前） |
| U2 | `atlas_2d`（含 `applyFaces` 校验后/拆分前注入的 `xatlas` WASM 保三角形序 UV2）与 `per_vertex` 在 2k / 80k / 500k–2M 三档网格下的耗时、峰值内存与画质拐点、`MMAP` v1 单包上限（初拟 `64 MiB`）及 `render/trace` 扩展 `EXTRA_WORDS` 内存开销 | L2 `MMAP` v1 格式、自动切换策略与 `render/trace` 缓存 | L0 穿刺在真实无 UV 硬表面代码模型与高模 GLB 上实测，用分尺度对拍核定通道布局、半径范围及缺省值，确定自动切换阈值、分辨率档位（512/1024/2048）与 `EXTRA_WORDS` 布局 | L0 穿刺结案（L2 开工前） |
| U3 | 前向分析式 TSL 投影贴花 vs 网格裁剪贴花在 16 叠层帧时、4K 细字清晰度、折角梯度钳制及 Three r186 WebGL2 `DataArrayTexture.grad()` 兼容性上的实测表现 | L4 贴花渲染架构与每物件贴花上限（初拟单物件 `≤ 16`、单场景 `≤ 128`） | L0 穿刺构建双原型在 Metal + WebGL2 同机对比并拍板，确认最终方案与分辨率分档 | L0 穿刺结案（L4 开工前） |
| U4 | 单场景账号引用图片上限与 `creativescene/import.go` 外部 GLB 导入图片上限（当前均为 `64`）在叠加贴花、做旧灰度图与 L5 扩展贴图后是否需要提升（如升至 `128`），以及与 `TraceMaps` 显存预算的联动 | L1 / L4 / L5 校验上限与导入器 | L0/L1 结合 `TraceMaps` 显存占用与真实硬表面整景贴图数评估，若调整则经 Epic 修订定档 | L1 验收前（最晚 L4 开工前） |
| U5 | 自定义 `ShaderGraphIR v1`（`slot.graph`）在 `render/trace/hit.ts` 中采用有限槽位内联 `Switch` vs 静态代理回退的 Metal 寄存器压力、冷编译耗时与运行帧率 | L3 `ShaderGraphIR v1` 与 `hit.ts` 集成方案 | L0 穿刺在 Metal 上实测固定拓扑 `layers[]` + 有限内联自定义图并回填 L3 | L0 穿刺结案（L3 开工前） |
| U6 | 服务端 Go `creative-worker` 解析 `.hdr`（Radiance RGBE）与 `.exr`（OpenEXR）的纯 Go 依赖选型、自定义魔数嗅探及支持的 EXR 压缩子集（无压缩 / RLE / ZIP / PIZ）与体积上限（初拟 `64 MiB`、`≤ 8192×4096`） | L1 HDRI 上传校验与 `role = 'display'` 预览图生成 | L0/L1 技术预研核实纯 Go 零 CGO 解析器安全性与 fuzz 边界后锁定 | L1 详细设计批准前 |
| U7 | 同槽局部盒数量、差分容差、积尘固定、前后贴花与无底色覆盖的成本及可编辑性 | L3/L4 层参数、覆盖与排序 | L0 对拍 03、04、05 原型，连同 U1/U3 核对绑定和 512 KiB 快照，验证相同指令的局部性 | L0 结案前 |
| U8 | 组合资产实际落地时间及与既有类型、引用和 ID 分配的衔接 | L4、CG-06、A2 | L4 对齐组合库届时的批准或交付基线，明确契约承接方；以两份组合和移除邻件的场景联验 | L4 设计前确认，A2 前完成 |
