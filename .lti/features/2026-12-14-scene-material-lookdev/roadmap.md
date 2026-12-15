# Roadmap

## 子项

串行推进（`policy: serial`）：前一项结案并合回 `develop` 后，下一项才进入实施；后续子项可在前项实施期间提前准备提案与详细设计。

**排序原则**：
- **L0 用实物与原型验证创作和成本**。先建立 [器材箱样片协议](design.md#器材箱样片与判定)，在同一预算下验证独立缝隙和 AO、同槽返修、标识的覆盖与先后。并行核对四类技术风险，凭实测证据定稿。
- **L1 先验新品再扩库**。吸收 `scene-hdri`，用四种基准材料验证灯光、尺度和反射，之后验 20+ 套素材。
- **L2 先立不可变几何烘焙底座，再由 L3 消费**：L2 贯通「浏览器 BVH 烘焙 → `MMAP` v1 不可变归档 + `creativestaging` 交接 + GC → 独立 `mesh_map:<object_id>` 单元 → `bake_mesh_maps` 客户端任务」，并用调试预览通道验证曲率、短程缝隙、中程 AO、厚度和运行时高度；L3 在此基础上交付统一 `ShaderGraphIR v1`、分层做旧栈与智能材质资产复用。
- **L4 贴花建立在 L3 统一表面组装与既有任意父子层级之上**：在做旧前和做旧后分别插入贴花求值，确保法线/糙度贴花能精准叠加在已有做旧表面上而不误覆底色，同时复用 `scene-assembly-and-grouping` 已交付的任意 `parent_id` 实现贴花随主体联动。
- **L5 收口物理 PBR 完整度与动画表达**：补齐外部高阶 PBR 贴图通道、`attenuation`、`TEXCOORD_1`、材质关键帧与光追清漆保真，为 Wave 2 `scene-cinematic-rendering`（Path Tracing / SSS）交出完备的材质数据模型。

| # | 子项 ID（暂定） | 优先级 | 本批成立的场景 | 消除的关键不确定性 | 依赖 | 交付契约 |
|---|---|---|---|---|---|---|
| L0 | `scene-lookdev-spike` | **P0** | **器材箱美术对拍与四类技术穿刺（原型与报告留在 `discovery/research/lookdev-spike.md`，0 产品代码合入）**：<br>**美术对拍**。保留有尺度的实物参考及基准机位，比较合并与分离遮蔽、羽化盒局部返修、前后两档贴花和无底色覆盖。用标定板定容差并用留出样区复核。<br>1. **Metal 16 纹理与 8 存储缓冲满载压力测试**：覆盖**光栅阶段**（Realtime GI 5–8 灯双阴影遮罩 + 面光源 LTC + 贴图 + 烘焙图 + 贴花 + L5 扩展图，及 Workbench 8 阴影满载退档策略）与**追踪阶段**（`SSRTraceNode.SSR` 已 16/16 满载、`probe_rays` 已 7/8 存储缓冲及 Q5 Final Gather），实测零新增绑定复用 `TraceMaps` 3 张数组与 `TraceTables.node` 的真实绑定数与帧时；<br>2. **网格几何烘焙双载体与挂载时序基准**：在 2k 硬表面、80k 倒角件、500k–2M 高模（含无 UV 与重叠 UV）实测 BVH 烘焙 WebGPU vs CPU Worker 耗时、`atlas_2d`（含 `applyFaces` 拓扑校验后/拆分前注入保三角形序 UV2）与 `per_vertex` 拐点，以及 `render/trace` 扩展 `EXTRA_WORDS` 的内存开销；<br>3. **分析式 TSL 投影贴花 vs 网格裁剪贴花对照**：实测世界空间逆转置正交基底 RNM 法线混合、梯度钳制 `.grad()` 防折角糊边、纯法线铆钉/纯糙度油渍/4K 细字在光栅、透明背景、`render/trace/hit.ts` 及 WebGL2 `DataArrayTexture.grad()` 下的兼容性与帧时；<br>4. **统一 `ShaderGraphIR v1` 编译与 `hit.ts` 求值基准**：实测固定拓扑分层做旧栈冷/暖编译耗时、`ShaderGraphIR v1`（含 `scene-procedural-world` 所需 `mapping`/`light_path`）拓扑缓存命中率，以及 `hit.ts` 对自定义 `slot.graph` 采用有限内联 `Switch` vs 静态代理回退的寄存器压力。 | `design.md` 未决事项 U1–U7；在冻结 `MMAP` v1 二进制布局、`ShaderGraphIR v1` 节点集与贴花架构前拿到真机 Metal + WebGL2 实测基线。 | 无（以已交付 Q5 为基线，可与 Q6 并行准备） | 无（结论写入 `discovery/research/lookdev-spike.md`，经 Epic 修订回填 L1–L5 参数与定案） |
| L1 | `scene-hdri-and-industrial-pbr` | **P0** | **HDRI 高动态环境（吸收原 `scene-hdri`）+ 20+ 套工业硬表面 PBR 材质库**：<br>1. `sky.kind = "hdri"` 完整落地：内置精选棚拍柔光箱 + 室内外 CC0 HDRI 清单（`hdris.json` + `creativectl hdris import/check` + `GET /api/v1/creative/scene-hdris/{file}`）；账号上传 `.hdr`/`.exr` 统一走 `target.kind = "asset"` 经 `creative_uploads` + worker 魔数/边界静态检验/60,000 亮度钳制/生成 512×256 色调映射 `role = 'display'` 预览图归档为 `hdri` 资产；<br>2. 支持 `rotation_deg`、`intensity`、`background_visible`、`background_blur`、`background_color`（持久化与 `Fingerprint` 省略默认值，确保既有锚定指纹测试零漂移；仅 `view.go` 读取层补齐），输入空间与无标记解释可查、临时检查灯光可恢复、4K/8K 背景直采相对同机位原图重投影无额外模糊、透明背景精确 `alpha = 0` 且保留 IBL 反射、不占 8 张人工灯阴影配额；<br>3. 先验四种新品的尺寸与方向，再扩充 ≥ 20 套工业硬表面 2K CC0 PBR 材质（拉丝铝/不锈钢、阳极氧化、喷砂枪铁、铸铁、汽车烤漆、军用哑光漆、碳纤维、工程塑料、橡胶、工业防滑钢板等），扩展 `paint`/`plastic`/`rubber`/`composite` 品类与助手 `search_assets`/`read_asset` 内置检索（AC-1）。 | HDRI `.hdr`/`.exr` 在 Go worker 的纯 Go 解析边界与缩略图色调映射观感；HDRI 亮度标定与 AgX 曝光默认值对齐；单场景图片与导入上限（`import.go` 64 张）是否调整（U4）。 | L0（如仅先定 L1 所需 U4/U6 亦可按修订解耦） | `glossary: ADD HDRI 环境贴图`<br>`data: ADD HDRI 环境配置与内置库`<br>`data: ADD 工业硬表面内置材质扩展`<br>`api: ADD 读取内置 HDRI 与环境上传` |
| L2 | `scene-mesh-map-baking` | **P0** | **浏览器端网格几何特征烘焙底座与 `bake_mesh_maps` 闭环**：<br>1. 基于现有 BVH 实现 Curvature / Cavity / AO / Thickness 烘焙（WebGPU 加速 + CPU Worker 确定性回退），运行时另算高度，提供通道独显，按 L0 结论产出 `MMAP` v1（`atlas_2d` 打包单张 RGBA + `applyFaces` 拓扑核对后/拆分前注入的保三角形序 UV2 / 高密 `per_vertex`），同步升级 `render/trace` `EXTRA_WORDS` 与 `BUILDER_VERSION`；<br>2. 复用 `creative_uploads(target="staged", declared_kind="mesh_map")` + worker 魔数/边界静态检验 + `creativestaging.Lock/Consume` + `creative_document_content_refs` + `creativemedia/gc.go` 闭环（拒绝经通用候选/画布入口采纳）；<br>3. 服务端纯几何权威指纹 `mm1:<sha256>`、独立质量判定、退档提示与出图前检查、独立并发单元 `mesh_map:<object_id>`（含 `remove_objects`/`replace_objects` 联动清理与历史恢复 `binding_gen = max(cur, restored) + 1` 防倒退），基于迁移 `0089` 重建触发器并扩展 `complete(outcome)` 与 `bake_mesh_maps` 内置助手闭环（AC-2）。 | `MMAP` v1 校验边界与跨设备本地缓存/拉取耗时；无 UV 代码模型自动烘焙 UV2 接缝膨胀防渗色效果；`model.faces` 零破坏验证。 | L1 | `glossary: ADD 网格几何烘焙图`<br>`patterns: ADD 网格几何特征烘焙与复用`<br>`architecture: ADD 网格烘焙与材质 LookDev 底座`<br>`data: ADD 网格几何烘焙缓存与绑定`<br>`data: ADD 网格烘焙客户端任务`<br>`api: ADD 网格烘焙提交与任务接口` |
| L3 | `scene-layered-weathering-materials` | **P0** | **统一无头着色器图（`ShaderGraphIR v1`）+ 非破坏性分层做旧材质栈**：<br>1. 落地前后端共享的 `ShaderGraphIR v1` JSON DAG 白名单校验器（含 `scene-procedural-world` 所需 `mapping`/`light_path` 节点定义）与纯 TSL 编译器（所有 `toVar()` 严格位于 `Fn` 内、兼容 WebGL2 `ivec2(tex.size())`）；<br>2. 交付 `principled@1` / `textured` 槽位上的非破坏性分层做旧栈（最多 6 层：Edge Wear / Cavity Dirt / Top Dust / Bottom Grime / Roughness Breakup / Coat Override），统一参数 Uniform/每物件缓冲驱动实现滑块拖动零重编译与材质实例共享不克隆，支持局部增强/排除、积尘固定、最终遮罩与表面通道查看、前后对照与撤销，内置 ≥ 12 套智能做旧材质配方并同步完善 `SaveMaterialToLibrary` 与 `SaveModelToLibrary` 引用收集；<br>3. 同步贯通 `render/trace/hit.ts`（零新增纹理与存储缓冲：合并层参数入 `TraceTables.node`、复用 `TraceMaps` 3 数组），确保视口、`lit` 导出、屏幕外反射、探针 GI 与 Final Gather 按各自采样尺度验证（AC-3、AC-4）。 | 大量分层做旧槽位同时在场时的冷启动编译耗时与 `TraceTables.node` 容量扩展；智能材质与带做旧模型入库时的引用收集与查重语义；与 `scene-procedural-world` 的 IR 公共包接口冻结。 | L2（建议在 `scene-render-quality` Q6 合入后合流以简化 `hit.ts` 合并冲突） | `glossary: ADD 统一着色器图与分层做旧`<br>`patterns: ADD 统一无头着色器图编译与分层着色`<br>`data: ADD 统一着色器图与材质分层栈`<br>`api: ADD 分层做旧材质命令与资产兼容` |
| L4 | `scene-projected-decals` | **P0** | **分通道表面投影贴花系统 + 内置工业贴花包 + 助手精准贴附**：<br>1. 新增场景物件 `kind = "decal"`（支持利用既有任意 `parent_id` 挂接目标物件根变换随动、明确不随骨骼蒙皮变形；支持 `target_mode`/`target_object_ids`/`target_slots` 过滤、深度与法线角度淡出、排序优先级 `sort_order`）；<br>2. 按 L0 对拍定稿的贴花方案（首选前向分析式 TSL，世界空间逆转置正交基底 RNM 混合 + 梯度钳制显式 `.grad()` 防折角糊边与 WGSL 分叉 NaN + 复用 `TraceMaps` 与 `TraceTables.node` 零新增追踪绑定 + WebGL2 兼容）实现做旧前后两档、独立覆盖遮罩与分通道混合权重（BaseColor / Normal / Roughness / Metalness / Emissive），同步贯通 `render/trace/hit.ts` 反射/GI 与 `transparent_background = true`；<br>3. 交付内置工业贴花包（`decals.json` + `creativectl decals`：警告标识、编号数字、铆钉、螺栓、散热孔、面板缝、焊道、弹痕、油污刮痕），支持从资产库与画布生图选图，开放 AI 助手声明式贴花创建与微调。与 CG-06 联验组合双副本、内部目标重映射和烘焙复用（AC-5）。 | 曲面/倒角边缘投影防拉伸与 4K 细字清晰度；多贴花叠放排序确定性；WebGL2 兼容层下 `DataArrayTexture.grad()` 与帧率。 | L3，组合重放需 CG-06 组合库 | `glossary: ADD 表面投影贴花`<br>`patterns: ADD 表面投影贴花渲染与追踪一致`<br>`data: ADD 表面投影贴花物件与内置贴花库`<br>`api: ADD 贴花命令与内置贴花读取` |
| L5 | `scene-pbr-channel-completeness` | **P1** | **高阶 PBR 贴图通道、体积吸收色、`TEXCOORD_1` 与材质关键帧**：<br>1. 新增 `principled@1` 体积吸收色（`attenuation_color`、`attenuation_distance`）与高阶扩展贴图通道（Clearcoat / ClearcoatRoughness / ClearcoatNormal / SheenColor / SheenRoughness / Anisotropy / SpecularIntensity / SpecularColor / Transmission / Thickness），浏览器端自动按需通道打包守住 Metal 16 纹理红线；<br>2. 解除 `import/convert.ts` 对扩展贴图与 `TEXCOORD_1`（含 `uv1` 的 `KHR_texture_transform`）的丢弃，支持每张贴图声明 `uv_channel: 0 \| 1`，并同步评估 `import.go` 贴图上限（联动 U4）；<br>3. 在 `channels.json` 开放安全不切换透明队列的核心材质与做旧层关键帧通道（`emissive_intensity`、`roughness`、`color`、`layer.<id>.opacity`，采用无歧义后缀解析 + `EvaluateAt` 深拷贝），并在 `render/trace/hit.ts` 补齐清漆高光与吸收色调近似，复测慢运镜、材质变化与跳帧一致（AC-6）。 | 高阶扩展贴图与分层做旧+贴花同时开启时的极端 Metal 16 纹理边界；动态材质关键帧对 `TraceTables` 按帧刷新的性能与渲染指纹一致性。 | L4 | `data: ADD 高阶 PBR 贴图与体积吸收通道`<br>`api: ADD 高阶 PBR 通道命令与关键帧扩展` |

### 验收责任

- 每个子项完成时按各自 `proposal.md` 与 `AGENTS.md` 分层门禁执行定向单测、集成测试与真实浏览器 E2E（含本机 Metal GPU 16 纹理检查与 WebGL2 兼容对照），由 Owner 明确接受后结案。
- 以下主观影视质感与硬表面 LookDev 关键项**必须由 Owner 实机交互或并排看图盲评把关**，自动化测试通过不等于验收通过：
  - **L0**。先定实物、样片、对照变量、留出样区与证据格式。U1/U2/U3/U5/U7 给出实测取舍，U4/U6 给出后续标定安排。原型结果不得代替产品验收。
  - **L1**。01、02 与 06 透明叠底。新品不加做旧也能辨材，换光不改底色。HDRI 的色彩解释、照明、反射和背景分开验。
  - **L2**。03 的几何信号。含无 UV 模型、不同尺度倒角和可移走邻件。检查窄槽与大面遮挡分离、UV 接缝、三角斑点、设置变化、质量升级与退档提示。
  - **L3**。03、04 的涂层损伤、遮罩对照和同槽返修。开盖后积尘固定，通用配方不复制旧位置。验证滑块与受支持的反射路径。
  - **L4**。复拍 03、04，补 05 和 06。喷号与检修签分阶段，无底色油印和纯法线铆钉通道独立，贴合准确。双副本互不污染，黑白灰底和外景无色边。
  - **L5**：05 慢运镜与同帧复现，外部高精 GLB（带 Clearcoat / Sheen / Anisotropy / 厚玻璃吸收色）的导入还原度与材质关键帧过渡观感。
- L5 归档后，按本 Epic `proposal.md` AC-1 至 AC-6 执行整体验收，逐项记录样片差异与未通过原因。人片遮挡和阴影接收面由 `cg-composite` 就绪后联验，不提前认领。

## 与其他 Epic 及活动变更的关系

- **`scene-editor-3d` 遗留草稿 `scene-hdri`（`draft`，无方案文件）**：已由 Owner 2026-12-14 决定吸收进本 Epic 的 L1；激活本 Epic 时同步由 Owner 清理/放弃原 `scene-hdri` 草稿，不再在 `scene-editor-3d` 下维护。
- **`scene-procedural-world`（`explore`）**：双方依据 L0 对拍结果修订后定稿共享的 `ShaderGraphIR v1` JSON Schema、Go 校验器与前端纯 TSL 编译器，L3 交付公共编译核与材质域节点，程序化世界晋升后直接复用该编译核并注册 `world_sky` 域节点，不另造第二套节点系统。
- **`scene-render-quality`（`active`，Q1–Q5 已结案，Q6 已批准）**：
  - 本 Epic 全部契约采用独立 `ADD` 条目，不覆写其持有的 `architecture: MODIFY 场景模块`、`patterns: MODIFY 场景着色写法`、`data: MODIFY 场景文档`；
  - L0 穿刺与 L1 HDRI 可与 Q6 并行准备，L3/L4 对 `render/trace/hit.ts` 的扩展建议在 Q6 合入并核对最新追踪基线 后合流，减少 `hit.ts` 合并冲突。
- **`scene-exposure-dynamic-range`（`approved`）**：其交付的 `tone_mapping_look` 与 `local_exposure` 在 `sky.kind = "hdri"` 下天然生效，增强大光比棚拍 HDRI 的高光过渡，无契约冲突。
- **`scene-assembly-and-grouping`（`active`，子项 1 任意父子层级与合并模型已结案，子项 2 组合资产已批准）**：
  - L4 `decal` 物件直接受益于子项 1 已交付的任意 `parent_id` 与 `shown(o)` 级联显隐/子树删除，支持直接挂在任意硬表面模型或零件下随动；
  - 子项 2 负责组合存放主流程。LookDev L4 负责贴花、局部修正与烘焙绑定增量，在其详细设计前对齐组合库届时基线。按 [契约](contracts.md#data-add-表面投影贴花物件与内置贴花库) 增补类型、内部 ID、引用与重烘。若组合库尚未就绪可先验证单场景投影，双副本联验保持待完成，不能据此通过 AC-5 或 A2。
- **`scene-agent-modeling`**。M1 提供数值诊断与原机位局部回看。M2 首批覆盖圆角基础体、轮廓倒角和受限扫掠，定稿时列出方向性材质的 UV、法线与退路，通用自动 UV、加权法线须另经验证。L2 独显烘焙信号，L3 独显遮罩与表面通道。UV2 仅用于烘焙。定向材质用可控映射的标准件或导入模型验证，不假设建模专项已有这些调试通道。
- **`scene-simulation-system`（`active`）**：双方共享同一套 `creative_uploads` + worker 校验 + `creativestaging` + `creativemedia/gc.go` + 独立绑定单元（`simulation_cache:*` / `mesh_map:*`）工程范式，互不覆盖契约；在共享文件（如 `creative_scene_jobs` CHECK 迁移、`creativemedia/gc.go` 白名单、`creative_agent_tool_tasks` 触发器）按合入 `develop` 时的最新基线顺次叠加。
- **`creative-mcp-server`**。内置助手在 L1–L5 分批验证。外部 MCP 助手按实际可用的工具、能力协商、客户端任务认领与等待能力联验 `edit_scene`、`bake_mesh_maps` 和结果回看，不能只凭某个子项合入认定可用。

## 远期演进（不在本 Epic）

- **可视化材质/世界节点连线画布 UI**：直接消费 L3 冻结的 `ShaderGraphIR v1`（仅补充编辑器节点坐标元数据与连线画布，无需重写编译器与后端 Schema）。
- **Path Tracing、次表面散射（SSS）与微置换（Displacement / POM）**：由 Wave 2 `scene-cinematic-rendering` 直接消费本 Epic 统一后的材质分层、贴花与高阶 PBR 定义。
- **UDIM 多象限贴图与 MaterialX / OpenUSD 材质导入导出**：由 Wave 4 `scene-assets-and-grooming` 承接。
