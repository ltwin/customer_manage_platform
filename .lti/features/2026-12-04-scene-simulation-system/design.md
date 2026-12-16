# Epic 技术方案

> 2026-12-16 修订稿，遵循[3D 引擎全局规范 ADR-009](../../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md)。已批准版本与交付记录保留原状。

> 3D 编辑器统一模拟系统的五处核心架构决定（2026-12-04 架构评审修订版）：
> - **双求解内核协同（全部在文档空间 Y-up 运行，按轨道声明坐标空间）**：精确刚体使用确定性 WASM 引擎（Rapier3D，锁定确定性构建变体，双后端通用）；布料、柔体、液体与动态烟雾源码级移植 MIT 协议 `threejs-particle-fluids` 的 WebGPU TSL XPBD 求解核；通用 VFX 粒子沿用确定性 CPU SoA 步进与 `three-mesh-bvh` 双面 CCD 碰撞。单向依赖各自独立缓存，S6 双向流固耦合采用共享物理时钟与**联合烘焙组**同步求解、联同失效。
> - **Blender 式不可变归档缓存 + 服务端权威指纹 + 正交运行态**：复用现行 `creative_uploads` → worker 静态校验并建暂存候选（`creative_upload_candidates`）→ `creativestaging.Lock/Consume` 交接归档为不可变 `simulation_cache` 内容修订；前端维护单持久化本地缓存 + 有界内存帧窗，未命中时凭媒体票据单段 Range 按需拉取。缓存有效性（`valid` / `stale` / `missing`）与烘焙任务运行态正交；物理输入指纹由服务端权威计算（含祖先分组变换，排除纯外观字段），前端编辑期即时标记局部未确认，单域绑定拆为独立并发单元 `simulation_cache:<domain_key>` 防跨域撤销互踩与迟到覆盖。
> - **单帧求值全链路贯通与诚实渲染融合**：目标帧的 `{cache_revision_id, effective_frame, fallback_mode}` 作为只读帧状态进入离屏归组键 `shotSceneKey`、服务端渲染指纹 `Fingerprint` 及动态镜头对焦事实，杜绝同机位多帧复用旧挂载与漏报 `stale`。布料/柔体与液体优先采用视口/导出/WebGL2 **同源标准网格**（不透明网格入 `render/trace/` Realtime GI，透射液体遵循现有光栅透射与阴影贴图边界，不虚报进入不透明 BVH）；动态烟雾 3D 密度场接入 `render/volumes/` 并补齐非均匀沿光自阴影近似；蒙皮动画碰撞直接调 `rig/skin.ts` 按帧显式 CPU 蒙皮，不依赖播放期冻结的 `userData.posed`。
> - **分层网格碰撞**：封闭/厚壁体积用已有 `three-mesh-bvh@0.9.15` 在 Web Worker 烘焙 HalfFloat `Data3DTexture` 距离场；薄壳开放曲面（如薄伞、单层衣片）走双面三角形 CCD / 胶囊接触代理，不强求广义绕数判定内外。
> - **AI Native 闭环与安全配额边界**：内置助手与外部 MCP 助手共用领域层语义配置与 `bake_simulation`（外部 MCP 验收前置依赖 `creative-mcp-server` C2）；完成事务遇输入漂移落持久化 `failed(sim_input_changed)`（避免触发宿主 409 丢租重试）；摘要严格裁剪至总回执 `≤ 32 KiB`（远低于 `creativeops` 64 KiB 上限）并显式携带推荐检视帧与模式（粒子/烟雾/液体标 `lit`）。

## 设计上下文

- 需求、范围、验收标准见 `proposal.md`；7 期串行交付路线（S1a → S6）见 `roadmap.md`；开源引擎源码核查见 `discovery/research/threejs-particle-fluids-eval.md`；VFX 粒子前置探索沿用自 `.lti/features/2026-11-17-scene-particle-system/discovery/`。
- 本方案建立在已交付架构与契约之上（`.lti/contracts/architecture.md`、`data: 场景文档`、`data: 场景时间线`、`data: 模型内容`、`data: 场景客户端任务`、`data: 体积物件`、`patterns: 场景着色写法`、`patterns: 关键帧求值`、`patterns: 场景渲染批次`），下文只写本 Epic 增量。
- **采用的方案**：
  - 模拟计算与缓存烘焙全部在浏览器端执行，服务端负责配置校验、语义预设展开、服务端权威物理输入指纹、暂存候选校验与消费、`creative_scene_jobs`（`bake_simulation`）编排、`creative_document_content_refs` 随修订全量收集与渲染指纹计算；
  - 刚体（S1a–S1b）采用 Rapier3D WASM（双后端模拟与回放）；VFX 粒子（S2–S3）采用 CPU SoA + `InstancedMesh` TSL（双后端一致）；布料/柔体（S5）与流体/烟雾（S6）的**求解与烘焙**仅在通过所需能力及内核正确性试跑的 WebGPU 设备执行，**已归档缓存的几何回放与导出支持 WebGPU 与 WebGL2 双后端**（WebGL2 光照沿用该后端既有的 Workbench 光栅管线，不承诺 WebGPU 专属世界空间光追）；
  - 物理材质预设目录（`simulation_presets.json`）与 8 大内置粒子预设目录（`particles.json`）由后端作为单一权威源维护，`make generate` 同步前端、`make generate-check` 校验零漂移。
- **待验证的假设**（详见末节「未决事项」U1–U10）：
  - `SIMC` v1 单包预算（初拟 `128 MiB`）与账号配额在反复重烘/历史修订持有下的实际占用（U1）；
  - Rapier3D 确定性构建变体在跨架构浏览器间的重算误差，以及空心容器的碰撞代理取舍（U2）；
  - 4 个 S4 端到端穿刺实验：Rapier 浮体×液体双向交换、动画蒙皮角色驱动薄布、柔体扭转后清空本地缓存仅凭归档重建、同一水/烟帧 WebGPU 与 WebGL2 冷启动导出及 Metal ≤ 16 纹理绑定 / 10 storage buffers/stage 准入（U5–U9）。
- **后续增强（不在本 Epic）**：
  - 时间线 MP4/WebM 视频编码导出；
  - 刚体 Voronoi 实时破碎、动态空心网格自动凸分解（VHACD）与多关节机械约束（Hinge / Ball / Motor）；
  - VFX 粒子次级子发射器与角色毛发梳理；
  - 跨场景共享的连续介质二进制缓存资产。

## 领域模型与业务规则

### 共享概念

| 概念 | 含义与身份 | 不是什么 |
|---|---|---|
| 场景模拟世界（`scene.simulation`） | 场景文档顶层的全局模拟物理配置（重力、默认帧区间、刚体世界与连续介质域配置），归独立并发单元 `simulation` 管理 | 不是新文档类型；不内联逐帧二进制数据；不存放易冲突的各域缓存绑定 |
| 模拟域与耦合组（Simulation Domain / Coupled Bake Group） | 独立计算物理输入指纹并绑定缓存的单元，分为 `rigid_body`、`particles:<object_id>`、`continuum:default` 与 `continuum:<fluid_domain_object_id>`。发生 S6 双向耦合（`coupling = "two_way"`）的多个参与者组成一个共享物理时钟、共同输入指纹与共同 `bake_group_id` 的**联合烘焙组** | 不是场景树里的分组 `group`；单向消费关系不构成联合烘焙组 |
| 模拟缓存绑定（`simulation_cache:<domain_key>` 单元） | 场景快照中按域键拆分的独立缓存指针单元，记录 `{cache_revision_id, input_fingerprint, solver_version, frame_start, frame_end, byte_size, bake_group_id?, binding_gen, baked_at, compact_stats}` | 不是物理配置本身；每个域独立拥有并发修订号，避免多域并发烘焙或撤销互踩 |
| 模拟序列缓存（`simulation_cache` 内容修订） | 经 `creative_uploads` + worker 静态检验生成的不可变二进制内容修订（`creative_contents.kind = 'simulation_cache'`，容器 `SIMC` v1），经 `creativestaging` 交接归属场景修订持有 | 不是场景 JSON 快照的内联数组；不是跨场景可导入的资产库素材 |
| 服务端权威物理输入指纹（`sim_input_fingerprint`） | 由服务端对已确认场景修订的纯物理输入计算的 `sim1:<sha256>`（含域参数、帧率与区间、`[frame_start, frame_end]` 内全帧边界关键帧、参与物件与所有祖先分组变换、几何修订与姿态、有效力场、以及单向上游指纹或双向联合组全部成员输入） | 不是导出渲染指纹（不看灯光/相机/外观材质/粒子颜色）；前端无需维护第二套同构 SHA-256 实现 |
| 力场（`force_field` 物件） | 场景树叶子物件（`kind = "force_field"`，ID `sobj_…`），提供风力、旋度湍流、漩涡或吸引/排斥外力，辅助图标仅画在 `ASIDE_LAYER` | 不是渲染可见网格，不入成片 |
| 粒子发射器（`particles` 物件） | 场景树叶子物件（`kind = "particles"`），承载离散 VFX 粒子，支持实时检查点求值与 `SIMC` 归档回放，配置可另存为个人 `particle` 资产 | 不是连续介质流体或静态体积雾 `volume` |
| 流体域与流体源（`fluid_domain` / `fluid_source`，S6） | `fluid_domain` 定义液体或动态烟雾的边界盒与介质属性；`fluid_source` 定义初始填充体或持续发射喷口/热源 | `fluid_domain` 不是静态均匀 `volume` 物件 |

### 正交的缓存有效性 vs 任务运行态

将「数据是否有效」与「后台是否正在计算」拆分为两个**正交**维度，彻底消除强制重烘、手动清除与多标签页进度间的状态歧义：

1. **缓存有效性（数据态，按域由服务端实时算出，前端编辑期可叠加本地未提交 dirty 提示）**：
   - `missing`：当前场景修订无该域绑定；
   - `valid`：已绑定 `cache_revision_id` 且 `binding.input_fingerprint === current_input_fingerprint`（若属联合烘焙组，组内全部关联轨道共享同一 `bake_group_id` 且均匹配）；
   - `stale`：已绑定旧缓存但 `binding.input_fingerprint !== current_input_fingerprint`（历史撤销回到旧修订时自动重新匹配恢复 `valid`）。
2. **烘焙任务态（运行态，按域独立跟踪，可与任意数据态并行）**：
   - `idle`：无在途烘焙；
   - `running`：`{source: "local" | "job", job_id?, phase, current_frame, total_frames}`。
   - **关键推论**：即使某域当前为 `valid`，仍可对其触发 `force = true` 强制重烘；若重烘取消或失败，原 `valid`/`stale` 缓存完好保留、继续可播放。

### 核心业务不变量

- **SIM-I1 权威配置与派生缓存彻底分离**：场景快照（`≤ 512 KiB`）只存声明式配置、单域绑定指针与极简聚合标量，绝不内联逐帧顶点、粒子数组或体素数据。
- **SIM-I2 纯物理输入指纹与祖先链闭合**：`sim_input_fingerprint` 由服务端权威计算，覆盖参与模拟/碰撞物件的几何身份、骨骼姿态、自身及**全部祖先 `group` 的变换与关键帧通道**（含区间外左右相邻端点键）、全局重力、有效力场与上游依赖；明确排除 `name`、`locked`、`order`、`material_slots`、相机、灯光、天空、粒子外观色/混合、烟雾颜色与渲染设置。前端在创作者未提交本地编辑期间用轻量局部 dirty 标记即时提示「待确认」，提交后以服务端返回的 `simulation_status` 为唯一真相。
- **SIM-I3 独立缓存绑定单元与代次防迟到覆盖**：
  - 全局模拟参数归 `simulation` 单元；物件物理配置归 `object:<id>:content`；每个域的缓存绑定归独立单元 **`simulation_cache:<domain_key>`**（附单调递增 `binding_gen`）。
  - 清缓存（`clear_cache_domains`）或重烘均递增该域的 `binding_gen`；任何迟到的旧烘焙提交除核对 `input_fingerprint` 外必须核对预期 `binding_gen`，不匹配则拒绝覆盖，且摄影师编辑域 A 与助手烘焙域 B 互不阻塞并发与撤销恢复。
- **SIM-I4 统一文档坐标系求解与轨道空间显式声明**：
  - 全部物理求解器在**文档空间（Y-up、米制）**运行；
  - 每条缓存轨道显式声明坐标空间，绝不把文档世界坐标直接塞进已自带父级与自身变换的 `SceneObjects` 几何子组：
    - 刚体轨道存**文档世界位姿**（驱动渲染时替换该物件世界矩阵，转关键帧时反算为相对直接父组的局部变换）；
    - VFX 粒子轨道存**文档世界坐标**（挂载在场景根级 `docToView` 下，独立于发射器自身变换与缩放）；
    - 布料/柔体与流体等值面轨道存**物件/域局部空间（文档轴向）**变形数据，渲染时复用物件标准 `transformToView + docToView` 挂载。
- **SIM-I5 现行暂存交接、按修订全量收集引用与 GC 闭环**：
  - 上传 `SIMC` 复用既有 `creative_uploads`（`target.kind = "staged"`）→ `creative-worker` 静态检验容器头与边界后调用 `WriteMediaAndRetain` 发布含可信 manifest 的暂存 `simulation_cache` 修订并写入 `creative_upload_candidates`（计入账号存储配额）；
  - 场景命令或 `bake_simulation` 完成事务通过 `creativestaging.Lock` + `Consume` 原子接管该候选修订，将其 `content_revision_id` 写入 `simulation_cache:<domain_key>`；
  - 每次场景编码、命令提交与历史恢复都由 `creativescene/model.go` 从整个快照重算并登记全部 `cache_revision_id` 至 `creative_document_content_refs`；`'simulation_cache'` 纳入 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单；历史修订持有的旧缓存仍计入账号存储配额（配额提示明确说明历史占用），场景彻底删除后由 GC 回收字节。
- **SIM-I6 统一物理时钟与双向耦合联合烘焙**：
  - 整数帧驱动物理推进，关键帧通道在非整数子步上按固定采样规则插值；
  - 单向依赖（S1–S5 全部 & S6 默认单向碰撞）按拓扑序读取固定上游缓存；S6 显式开启 `coupling = "two_way"` 时，耦合参与者归入同一**联合烘焙组**，同钟步进、共同失效、一次提交绑定全部关联轨道（共享 `bake_group_id`），杜绝「新水 + 旧杯」混播。
- **SIM-I7 单帧求值态贯通离屏归组、渲染指纹、对焦与默认播放区间**：
  - `EvaluateAt(scene, f)`（Go 与 TS）在原始修订上判定各域有效性，生成只读 `simulation_frame_state`（列出当前帧每个影响可见结果的启用域之 `{domain_key, cache_revision_id, effective_frame, fallback_mode}`），将其同时纳入前端 `shotSceneKey` 与服务端 `Fingerprint`；
  - 缺省播放区间 `effectiveRange(scene)` 在未设显式 `timeline.range` 时纳入所有启用模拟域的 `frame_end`；
  - 相机对焦到受模拟驱动的物件时，渲染与导出提交目标帧实际焦距事实，确保景深、`framing` 与 `based_on.lens.focus_m` 三处一致。
- **SIM-I8 动画期蒙皮显式 CPU 求值**：烘焙与离屏采样严禁直接读取交互视口在播放期冻结的 `SkinnedModel userData.posed`；一律调用共享纯函数 `rig/skin.ts` 按当前子步骨骼姿态显式求值变形几何（或骨骼胶囊代理）。
- **SIM-I9 软引用韧性**：`source_object_id`、`collision.object_ids`、`extra_collider_object_ids`、`pins[].follow_object_id`、`domain_object_id` 只在写入新 ID 时校验存在；后续删目标不拒绝删除、不级联破坏，模拟端平滑跳过/回退并因输入指纹变动自动标 `stale`。
- **SIM-I10 诚实 WebGL2 回放与 WebGPU 准入**：刚体与 VFX 粒子双后端模拟与回放；布料/柔体/流体/烟雾求解烘焙仅在通过实际 WebGPU 设备限制（workgroup、10 storage buffers/stage）及代表性计算内核编译试跑的设备上执行；已归档缓存均可在 WebGL2 离线冷启动按帧回放几何与导出（光照沿用 WebGL2 既有 Workbench 管线）。

- **SIM-I11 规模与调度**。粒子数、体素分辨率、子步、约束迭代、碰撞对象与耦合域是物理输入。性能估计仅用于分批和预告。计数要求正整数且在持久化字段、索引和安全整数可表示范围内。所有乘积先验溢出，禁止按未核验的声明值预分配。先核算工作集、归档尺寸与真实协议约束，超过单批只切调度。无法执行时保留场景与旧绑定，报告缺口。不得用参考设备表现制定写入上限。
- **跨批与续作**。同一时间步按稳定 ID 处理全部约束，分块交换边界状态后再推进。固定邻域、随机序列与迭代顺序。只在完整同步点保存进度，恢复核对物理指纹、求解器版本与绑定代次。长任务保留进度与取消。SIMC v1 的封包与存储防线独立有效，超格式能力时报告实际字节并在 S4 验证连续分包方案，不靠抽帧或降低密度适配。
- **SIM-I11 辅助线框不入成片**：力场、发射域、流体域、碰撞体线框全部画在 `ASIDE_LAYER`，不入阴影、预通道、光追底座、`render_view` 与导出图。
- **SIM-I12 账号隔离（ADR-001）与配额/回执边界**：全链路强制 `account_id` 隔离；遵循媒体读取既有的 `private, no-store` 与单段 Range 授权策略；`bake_simulation` 完成回执严格 `≤ 32 KiB`（远低于 `creativeops` 64 KiB 上限）。

### 数据所有权与一致性边界

- **`backend/internal/creativescene`**：负责场景模拟配置校验、预设展开、权威 `sim_input_fingerprint` 与渲染指纹、`simulation_cache:<domain_key>` 绑定并发校验、误差约简后的刚体转关键帧校验、`bake_simulation` 客户端任务编排、粒子存入资产库（遵循现行 `creativescene → creativelibrary` 单向依赖，无导入环），以及每次快照编码时全量收集 `creative_document_content_refs`。
- **`backend/internal/creativemedia` & `creativestaging` & `creativecontent` & `cmd/creative-worker`**：负责 `simulation_cache`（S1a）与 `particle`（S3）的内容种类、worker 静态检验 `SIMC` 并借 `WriteMediaAndRetain` 建暂存候选、`creativestaging` 候选锁与消费、媒体票据与 Range 授权流式读取、`gc.go` 回收白名单，以及拒绝经画布通用入口采纳 `simulation_cache` / `particle`。
- **`backend/internal/creativelibrary`**（S3）：提供 `particle` 个人资产入库与查重存储接口（被 `creativescene` 调用）及资产库检索索引。
- **`backend/internal/creativeagent` & `creativemcp`**：维护内置助手 `creative_agent_tool_tasks`（扩展 `tool_key` CHECK 与 `creative_scene_jobs_tool_task` 触发器）与统一领域工具；外部 MCP 工具挂载并随 `creative-mcp-server` C2 开放写入与 `wait_tasks` 后端到端放行。
- **`frontend/src/creative-scene/simulation/` & `particles/`**：纯逻辑模块，无编辑器 `panels/` 依赖，供交互视口与 `host/executor.ts` 共用，无模拟场景不加载 Rapier3D WASM。

## 架构设计

```mermaid
flowchart TB
  subgraph Browser["浏览器端 frontend/src/creative-scene"]
    UI["属性栏 / 时间线缓存条 / 资产面板"]
    STORE["场景状态 + 本地 dirty + 正交缓存/任务态"]
    EVAL["按帧求值 EvaluateAt(scene, frame)<br/>产出 simulation_frame_state"]
    CACHE["本地有界帧窗 + 单持久化缓存<br/>SIMC 编解码 + 媒体 Range 拉取"]

    subgraph Solvers["文档空间 Y-up 求解器（无 UI 外壳依赖）"]
      CLOCK["统一物理时钟 + rig/skin.ts 按帧 CPU 蒙皮"]
      RAPIER["刚体核 S1a–S1b<br/>Rapier3D WASM (确定性构建)"]
      PART["VFX 粒子核 S2–S3<br/>CPU SoA + three-mesh-bvh 双面 CCD"]
      XPBD["连续介质核 S5–S6 (WebGPU TSL)<br/>移植 threejs-particle-fluids<br/>(布料/柔体/流体/烟雾 + 联合烘焙组)"]
      SDFW["Worker BVH-SDF (封闭体) / 薄壳代理 S5–S6"]
    end

    RENDER["渲染融合层（按轨道显式空间挂载）<br/>刚体世界覆写 / InstancedMesh / 同源 PBR 网格<br/>render/volumes/ 动态 3D 密度+自阴影"]
    PIPE["SceneRenderer (Workbench / Realtime GI / WebGL2)"]
    EXEC["SceneExecutor (host/executor.ts)<br/>10s 续租 · 认领 bake_simulation / render_view / export_shots"]
  end

  subgraph Backend["服务端 backend/internal"]
    AGENT["creativeagent (内置) + creativemcp (C2 后接入)<br/>edit_scene · bake_simulation · render_view"]
    SCENE["creativescene<br/>权威 sim_input_fingerprint · 预设展开<br/>simulation_cache:<domain> 绑定 · jobs · 渲染指纹 · 存粒子资产"]
    STAGE["creativemedia + creative-worker + creativestaging<br/>SIMC 静态校验 → WriteMediaAndRetain 候选 → Lock/Consume → Range/GC"]
    LIB["creativelibrary (S3)<br/>particle 个人/内置资产库存储"]
  end

  UI --> STORE --> EVAL --> CACHE
  CACHE --> RENDER --> PIPE
  UI -- "模拟并缓存" --> CLOCK --> RAPIER & PART & XPBD
  EXEC -- "认领 bake_simulation" --> CLOCK
  SDFW --> XPBD
  RAPIER & PART & XPBD -- "产出 SIMC + 紧凑诊断" --> CACHE

  CACHE -- "target=staged 上传 SIMC" --> STAGE
  UI & EXEC -- "commit_simulation_cache / complete" --> SCENE
  AGENT --> SCENE
  SCENE --> STAGE & LIB
```

### 模块职责与非职责

| 模块位置 | 职责 | 显式非职责 |
|---|---|---|
| `frontend/src/creative-scene/simulation/` | `SIMC` 编解码、单持久化本地缓存 + 有界内存帧窗 + Range 按帧拉取、统一物理时钟、Rapier3D WASM 封装（S1a–S1b）、移植 WebGPU XPBD 核（S5–S6）、Worker BVH-SDF 烘焙器（S5–S6）、紧凑物理诊断生成器 | 不直接操作 React 状态或发业务 HTTP 请求；不引入 `panels/`；不依赖视口 `userData.posed` |
| `frontend/src/creative-scene/particles/` | VFX 粒子确定性步进与缓存适配、基于 `rig/skin.ts` 的动画期蒙皮表面采样、`three-mesh-bvh` 双面 CCD 碰撞、TSL 前景解析式 Bokeh 与多槽 `InstancedMesh`（S2–S3） | 不做连续介质流体/布料求解，不反向施力给刚体/流体 |
| `frontend/src/creative-scene/render/` | `gpu.ts` 补齐 workgroup、`maxStorageBuffersPerShaderStage: 10` 及代表性内核试跑探测（S5）；`volumes/` 扩展动态 3D 密度采样与非均匀沿光自阴影近似（S6） | 不持有模拟逻辑与缓存策略 |
| `frontend/src/creative-scene/host/` | `executor.ts` 扩展 `bake_simulation`（沿用 10s 续租、进度上报、区分持久化 `failed(sim_input_changed)` 与 409 丢租）；`render.ts` / `exportShots.ts` 消费 `simulation_frame_state` 纳入 `shotSceneKey` 并上报动态对焦事实 | 不绕过服务端校验直接改写文档 |
| `backend/internal/creativescene` | `simulation_presets.json`、`particles.json` 权威目录；配置校验、权威 `sim_input_fingerprint`、`simulation_cache:<domain_key>` 绑定与代次核对、`bake_rigid_to_keyframes` 键数/快照限额保护、`bake_simulation` 编排、快照全量收集 `refs`、渲染指纹含采样帧状态、S3 粒子存入资产库用例 | 不运行物理或 GPU 模拟 |
| `backend/internal/creativemedia`、`creativestaging`、`creativecontent`、`cmd/creative-worker` | 扩展 `simulation_cache` 与 `particle` 种类及 `creative_upload_candidates`；worker 静态检验 `SIMC` 并走 `WriteMediaAndRetain` 生成暂存候选；`creativestaging.Lock/Consume` 交接；`gc.go` 白名单回收；`read.go` 按既有 `private, no-store` + 单段 Range 服务 | 不允许经画布通用采纳接口写入 `simulation_cache` 或 `particle` |

### 依赖方向与失败恢复

- **后端单向依赖**：`httpapi` / `creativemcp` → `creativeagent` → `creativescene` → `creativelibrary` / `creativestaging` / `creativecontent` / `creativemedia` → `platform/store`（与现行 `creativescene/library.go` 一致，零循环依赖）。
- **失败与降级边界**：
  - **设备能力不足**：`claim` 将 `requires_webgpu_compute` 能力过滤直接下推到 `FOR UPDATE SKIP LOCKED` SQL 选行条件；若账号无任何合格在线页面，提前告知助手/创作者等待原因与打开合规浏览器页面的入口，不让 WebGL2 标签页反复认领失败。能正确试跑但较慢仍可认领。若现有内核不适配，先检查等质实现，无法运行只影响该执行器求解，不影响编辑或读取归档。
  - **设备丢失（`DeviceLostError`）或烘焙中止**：释放临时 GPU 缓冲，丢弃未消费暂存上传；原有 `valid` / `stale` 缓存完好保留；后台任务沿用租约回收重试或由调用方重发。
  - **并发修改 / 清缓存 / 迟到完成**：
    - `bake_simulation` 持有效租约提交 `complete` 时，若目标域 `sim_input_fingerprint` 或 `binding_gen` 已变化，服务端在 200 完成回执中持久化终态 `state = "failed"`（`error.code = "sim_input_changed"`）且不消费候选、不覆盖绑定——避免返回 409 被 `executor.ts` 误当丢租导致任务被重新入队；
    - 编辑器手动提交文档命令 `commit_simulation_cache` 遇到指纹或 `binding_gen` 失配，继续返回标准 HTTP `409 creative_state_conflict` 提示前端重烘。
  - **本机缓存驱逐或损坏**：校验失败即清理坏条目，凭有效媒体票据从服务端按 Range 或整包恢复，不阻塞场景编辑。

## 技术选型

| 决策点 | 采用选型 | 备选方案与取舍依据 |
|---|---|---|
| 精确刚体物理引擎（S1a） | **Rapier3D WASM（Apache-2.0，S1a 实测锁定确定性构建包与版本）** | 拒绝用粒子近似硬物堆叠（易发软且算力高）；拒绝 `cannon-es`/`ammo.js`。注意 `-compat` 仅是打包形式，上游另提供 `-deterministic` 构建，S1a 明确区分「重算数值一致」与「同归档回放一致」并验证空心容器碰撞代理（U2） |
| 布料、柔体、流体与烟雾求解核（S5–S6） | **源码级移植 `dgreenheck/threejs-particle-fluids`（MIT）核心求解器** | 拒绝 `npm install` 黑盒引入（锁死 `three 0.184`、无 WebGL 回退、硬编码单灯/无预曝光、Y-up 原点假设、且除 1024 workgroup 外还需每阶段 10 个 storage buffers）。源码移植可按需裁减并在 S4 实测硬件准入与渲染融合 |
| 缓存归档与本地读写（S1a） | **复用 `creative_uploads` + worker 暂存候选（`creativestaging`）归档为不可变 `simulation_cache` 修订 + 浏览器单持久化本地缓存与有界内存帧窗 + 服务端单段 Range 读取** | 拒绝自造与现行 `worker.go` 冲突的二次写修订路径；拒绝在契约层同时硬写死 IndexedDB+OPFS 双实现与与 `read.go` 冲突的 `immutable` 头；利用现有单段 Range 保证冷启动可快速出第一帧 |
| 缓存容器格式演进（S1a→S6） | **渐进式 `SIMC` v1：S1a 只冻结公共头与刚体定长轨道（直接算偏移）；变长帧索引与 S2/S5/S6 载荷编码随 S2 与 S4 实测增量定案** | 拒绝在 S1a 过早锁死 5 类载荷细节与未实测的压缩/检查点格式（例如 S5 柔体是否需存旋转四元数或最终渲染顶点由 S4 实测决定） |
| 物理输入指纹策略（S1a） | **服务端权威计算 `sim_input_fingerprint` + 前端编辑期轻量本地 dirty 提示** | 拒绝维护 Go 与 TS 两套必须逐字节对拍的复杂 SHA-256 规范化器；省去双端长期漂移风险，且保留 Blender 式的即时失效反馈 |
| 液体渲染管线（S6） | **首条路径采用视口、导出、白模、线稿与 WebGL2 同源等值面网格；仅当 S4 实测交互帧率不足时再评估叠加 `SurfaceField` 视口预览** | 拒绝未测先维护两套平行液体渲染与曝光/遮挡管线；诚实遵守现行 `SceneRenderer` 透射光栅与阴影贴图边界，不虚报透射进入不透明 BVH | 近似预览须主动选用。
| 动态烟雾渲染（S6） | **稀疏 3D 密度场接入本地 `render/volumes/`，并补齐非均匀密度沿光源方向自阴影近似** | 现行 `render/volumes/march.ts` 使用均匀体解析弦长 `chordThrough`，直接换视线密度会产生空洞发暗的光学错误；S4 穿刺验证短光步进/预计算衰减近似并严格守住 8 体积/6 灯/12 阴影图与 Metal ≤ 16 纹理预算 |
| 网格碰撞策略（S3/S5/S6） | **封闭/厚壁体积走 `three-mesh-bvh@0.9.15` Web Worker SDF；单层开放薄壳（如雨伞、薄布）走双面三角形 CCD 或胶囊代理；动画蒙皮调 `rig/skin.ts` 按子步 CPU 蒙皮求值** | 开放曲面无唯一内外，不能指望广义绕数 SDF；`SkinnedModel` 播放期冻结 `userData.posed`，必须绕过组件态直接按帧求值蒙皮 |

## 关键机制

### 1. 服务端权威物理输入指纹、单域并发单元与失效判定

1. **物理输入指纹（`sim_input_fingerprint`，仅服务端权威计算，前缀 `sim1:`）**：
   - 对单向域或联合烘焙组，按确定性键序规范化以下物理输入并取 SHA-256：
     - `solver_version`、`fps`、`frame_start`、`frame_end`、域物理求解参数与 `scene.simulation.gravity`；
     - 域内所有参与模拟物件（按 `id` 排序）：基础 `transform`、`visible`、几何身份（`primitive` builtin+params 或 `model` `content_revision_id`/`builtin`）、`pose`、纯物理组件配置（**严格剔除**粒子颜色/混合/自发光/拉伸、液体 `material_slots`、烟雾颜色/相位函数等纯外观字段）；
     - 上述物件自身及**全部祖先 `group`** 在 `[frame_start, frame_end]` 区间内可能影响求值的全部关键帧通道（含区间外左右最近相邻边界键，确保移动父组或修改区间外插值端点不会漏报失效）；
     - 影响该域的全部有效 `force_field` 物件（含其祖先变换与 `strength` 关键帧）；
     - 单向外部碰撞体/上游域：计入其几何、祖先链与关键帧，依赖上游域时计入上游域的 `sim_input_fingerprint`；
     - 双向联合烘焙组（S6）：将组内全部参与者（流体域、流体源、绑定布料/柔体、勾选双向浮力的刚体与容器碰撞体）合并计算一个**联合输入指纹**，无递归成环风险。
2. **独立绑定单元与迟到保护**：
   - 全局配置存 `simulation` 单元；单域缓存绑定存独立单元 `simulation_cache:<domain_key>`，带单调递增 `binding_gen`（新建/首次绑定为 `1`，每次重烘或 `clear_cache_domains` 递增）；
   - `commit_simulation_cache` 与 `complete(bake_simulation)` 必须同时校验 `input_fingerprint` 匹配**且**当前 `binding_gen` 等于预期代次，防止「清除缓存后迟到任务写回」与「双标签页并发重烘后发先至覆盖」。
3. **前端实时交互反馈**：
   - 前端读取服务端 `simulation_status` 作为基线；当创作者在前端尚未提交前拖动涉及物理的控件或碰撞体，前端立即对受影响域标示「本地已变动（待确认）」，命令提交成功后刷新为服务端权威 `valid` / `stale` 状态。

### 2. 单帧求值状态、离屏导出归组与动态对焦一致性

1. **`EvaluateAt(scene, frame)` 产出 `simulation_frame_state`**：
   - 在原始修订上先判定各启用域缓存状态（`valid` / `stale` / `missing`），再将目标帧 `frame` 夹紧到 `[frame_start, frame_end]` 得到 `effective_frame`（`frame < frame_start` 取初态，`frame > frame_end` 保持末帧）；
   - 生成只读 `simulation_frame_state[]`，每项含 `{domain_key, cache_revision_id, effective_frame, fallback_mode}`（`fallback_mode`: `"cached"` | `"live_particles"` | `"static_rest"`）。
2. **贯穿四条既有链路**：
   - **离屏批量导出（`host/exportShots.ts`）**：`shotSceneKey(scene)` 必含 `simulation_frame_state`，确保同机位第 20 帧与第 80 帧绝不复用同一挂载场景；
   - **服务端渲染指纹（`creativescene/fingerprint.go`）**：当存在影响当前 `pass` 的启用模拟域时，将 `simulation_frame_state` 计入指纹（不含模拟的存量场景指纹零漂移），移动分镜帧号或更换缓存立即让画布导出图变 `stale`；
   - **默认播放区间（`timeline/dopeSheet.ts`）**：无显式 `timeline.range` 时，`effectiveRange(scene)` 除扫描 `markers` 和关键帧外，同步纳入所有启用模拟域的 `frame_end`；
   - **动态对焦距离（`creativescene/lens.go` 与导出提交）**：相机 `focus_object_id` 指向受刚体/模拟驱动的物件时，渲染端在应用该帧模拟位姿后再计算景深与取景，并在 `export_shots` / `导出分镜` 提交中附带该帧实际对焦距离事实（或由服务端核验刚体轨道帧位姿），保证成片、取景框与 `based_on.lens.focus_m` 一致。

### 3. 统一物理时钟、坐标空间与 S6 联合烘焙

- **固定物理时钟**：时间线整数帧 `f → f+1` 共享主时钟步长 `1 / fps`，内部按确定性子步数 `substeps` 推进；对关键帧驱动的 Kinematic 刚体、运动发射源与蒙皮骨骼，在子步时刻按与 `EvaluateAt` 一致的插值规则显式采样（含 `rig/skin.ts` CPU 蒙皮）。
- **单向 vs 双向耦合边界**：
  - **单向（S1–S5 & S6 默认）**：`rigid_body` 独立烘焙产出归档；`continuum:default`（布料/柔体）与 `particles:<id>` 单向读取刚体归档位姿与动画蒙皮几何，各自独立缓存与失效；VFX 粒子永远保持单向消费者。
  - **双向（S6 显式 `fluid_domain.coupling = "two_way"`）**：液体域、绑定入该域的布料/柔体、以及勾选与该域耦合的刚体共同组成一个**联合烘焙组**，在单次烘焙任务中按共享子步推进（Rapier 刚体 ↔ XPBD 液体/布料按子步交换冲量与力矩），产出共享同一 `bake_group_id` 与联合输入指纹的多轨道归档，并在单事务内原子提交到各自 `simulation_cache:<domain_key>` 单元。改液体密度或移容器时，组内全部轨道同时 `stale`。

### 4. `SIMC` v1 渐进式容器与暂存上传交接

- **S1a 冻结的最小公共骨架（小端字节序）**：
  - 固定文件头：魔数 `"SIMC"`（4B）、`version = 1`（u16）、`domain_kind`（u8：`1=rigid_body`，后续按批增补）、`flags`（u16）、`fps`（u16）、`frame_start`（u32）、`frame_count`（u32）、轨道表偏移与长度、载荷起始偏移与头部校验摘要；
  - 轨道表（UTF-8 JSON，≤ 256 KiB）：声明 `coordinate_space`、各物件 `object_id` 顺序与绑定拓扑/形状校验信息；
  - **S1a 刚体载荷**：每帧固定 `body_count × 28 B`（文档世界 `pos(f32×3) + quat(f32×4)`），任意帧 $O(1)$ 直接算字节偏移，天然适配单段 HTTP `Range` 随机读帧；
  - **S2 / S5 / S6 变长载荷与压缩格式**：在 S2 与 S4 穿刺实测压缩率、柔体旋转重建（控制点+四元数 vs 渲染顶点位移）与解码峰值内存后按 `SIMC` 扩展轨道类型冻结，不在 S1a 提前写死。
- **暂存上传交接（100% 复用现行 `creativemedia` / `creativestaging`）**：
  1. 浏览器打包 `SIMC` 并以 `declared_kind = "simulation_cache"`、`target.kind = "staged"` 上传；
  2. `creative-worker` 静态校验容器头、帧边界、预算上限并流式计算文件 SHA-256，调用 `creativecontent.WriteMediaAndRetain` 创建暂存 `simulation_cache` 内容修订（payload 含可信 manifest）与 `creative_upload_candidates` 行，计入账号配额并置上传 `ready`；
  3. 场景命令 `commit_simulation_cache` 或 `complete(bake_simulation)` 事务内调 `creativestaging.Lock` 锁候选、核对 manifest 与输入指纹/预期 `binding_gen` → `Consume` 消费候选并绑定 `content_revision_id` 到 `simulation_cache:<domain_key>` → 重算并登记本修订全部 `creative_document_content_refs`。

### 5. 诚实渲染融合与导出通道矩阵

| 模拟载体 | `lit`（Workbench / Realtime GI） | `clay`（白模） | `line`（线稿） | `render/trace/` 世界空间 BVH | WebGL2 兼容回放与导出 |
|---|---|---|---|---|---|
| **刚体物件（S1a）** | 原生按缓存世界位姿渲染原网格与材质 | 原生参与 | 原生参与 | 不透明刚体原生参与 | 完整支持（模拟 + 回放 + 导出） |
| **VFX 薄片粒子（S2）** | TSL 节点材质 + 解析前景 Bokeh（与全屏 DOF 协调无双重虚化）+ 透明背景预乘 | 不绘制、不计指纹 | 不绘制、不计指纹 | 不进入（`InstancedMesh` 且半透明） | 完整支持（模拟 + 回放 + 导出） |
| **VFX 3D 实体粒子（S2）** | 多槽 `InstancedMesh` + 阴影/透射 | `show_in_clay`（默认开） | `show_in_line`（默认关） | 不进入（`collectMeshes` 排除 `InstancedMesh`） | 完整支持（模拟 + 回放 + 导出） |
| **布料 & 柔体（S5）** | 同源变形标准 PBR 网格 + 阴影 | 原生参与（同帧几何重合） | 原生参与（同帧几何重合） | 不透明变形网格在静止/导出帧进入 BVH（播放期节流/refit） | 离线归档回放与导出（Workbench 光照） |
| **液体（S6）** | 首选视口/导出**同源等值面 Mesh** + `principled@1` 物理透射（光栅透射、环境/探针反射、多灯高光、阴影贴图；若 S4 测得交互过慢可提供明确选用的 `SurfaceField` 预览） | 等值面 Mesh 参与 | 等值面 Mesh 参与 | **不进入不透明 BVH**（遵守 `principled` `seeThrough` 与 `scene-render-quality` Q4/Q5 边界；透射深度/阴影代理在 S4 定责） | 离线归档回放同源 Mesh 与导出（Workbench 光照） |
| **动态烟雾（S6）** | 3D 密度场接入 `render/volumes/`（8 体积 / 6 灯 / 12 阴影图单批基线）+ 非均匀密度沿光自阴影近似 | 不绘制、不计指纹 | 不绘制、不计指纹 | 不进入三角面 BVH（遵循既有体积规则） | 离线归档回放 3D 密度场与导出（Workbench 光照） |

### 6. AI Native 闭环与任务生命周期（S1b，内置先行 + 外部 MCP 随 C2 放行）

```mermaid
sequenceDiagram
  participant A as 内置助手 (S1b) / 外部 MCP (C2 后)
  participant S as creativescene + creative_agent_tool_tasks
  participant E as 浏览器渲染端 (SceneExecutor)
  participant M as creativemedia worker + creativestaging

  A->>S: edit_scene（语义预设配置物理/力场/粒子/布料/流体）
  S-->>A: 新修订 + affected_simulation_domains (stale/missing)
  A->>S: bake_simulation(domains, frame_start, frame_end, force)
  S->>S: 计算权威指纹与预期 binding_gen；创 creative_scene_jobs + 登记 tool_task
  Note over S: 无满足能力标签页时提前返回等待原因与打开入口
  E->>S: POST /scene-jobs/claim (含 capabilities，SKIP LOCKED 过滤)
  loop 逐帧步进与 10 秒续租 (leaseEveryMs=10_000)
    E->>E: 统一时钟求解 + 累计紧凑诊断
    E->>S: POST /scene-jobs/{id}/lease (附可选 progress)
  end
  E->>M: target=staged 上传 SIMC → worker 校验并建候选修订
  E->>S: POST /scene-jobs/{id}/complete (提交 upload_id + 紧凑诊断 ≤32KiB)
  alt 指纹与 binding_gen 匹配
    S->>S: 事务 Lock/Consume 候选 → 绑定 simulation_cache:<domain> → 记 refs → state=succeeded
    S-->>A: 返回紧凑摘要（聚合指标、Top异常、recommended_frame + recommended_mode）
  else 烘焙期间场景变动或已清缓存
    S->>S: 200 完成回执，持久化 state=failed (sim_input_changed)，不消费候选
    S-->>A: 返回失败原因，由助手决定是否重烘（不触发宿主 409 丢租）
  end
  A->>S: render_view(frame=recommended_frame, mode=recommended_mode)
  S-->>A: 返回截图 → 助手视觉自检
```

- **紧凑摘要与回执硬红线**：`creativeops` 公共回执硬上限为 `64 KiB`（`executor.go:202`）。因此 `bake_simulation` 的 `complete` 回执严格限制总大小 **`≤ 32 KiB`**（只含每域聚合统计、最多 16 条异常/关键物件摘要、推荐帧 `recommended_frame` 与推荐模式 `recommended_mode`——对薄片粒子/烟雾/液体固定推荐 `"lit"` 避免 `render_view` 默认 `"clay"` 漏画）；需查单个物件完整落点与包围盒时由 `read_scene` 按物件读取。

## 接口设计

全部共享接口契约在 `contracts.md` 定义，严格对齐现行 OpenAPI（`payload.operations`、`payload.expected`、`update_objects[].animation.{set,delete,clear}`、HTTP 层十进制字符串 `CreativeRevision`）：

- **`api: ADD 场景模拟配置与缓存命令`（S1a）**：扩展 `POST /api/v1/creative/documents/{id}/commands`（`set_simulation`、`commit_simulation_cache`、`add_objects`/`update_objects` 支持 `force_field` 与 `physics.rigid_body` 及 `animation` 补丁）和 `GET /api/v1/creative/documents/{id}`（返回 `simulation_status`、`simulation_caches` 与正交 `active_simulation_jobs`）。
- **`api: ADD 模拟烘焙任务与转关键帧接口`（S1b）**：扩展文档命令 `bake_rigid_to_keyframes`（带误差约简、父级局部换算与 20,000 键/512 KiB 原子保护）、`creative_scene_jobs` 的 `claim`（能力过滤）/ `lease`（10s 续租 + 可选进度）/ `complete`（持久化 `sim_input_changed` 终态），以及内置助手与 `/mcp` 共用的 `bake_simulation` / `edit_scene` / `read_scene` / `render_view` 联动（外部 MCP 端到端放行前置依赖 C2）。
- **`api: ADD 场景粒子命令与读写`（S2）**与 **`api: ADD 粒子存入资产库`（S3）**：与 S1a/S1b 共享命令封套与暂存上传，S3 严格保持 `creativescene → creativelibrary` 依赖方向。

## 数据与存储设计

- **`data: ADD 场景模拟世界与刚体配置`（S1a）**：场景快照内新增 `scene.simulation`（`simulation` 单元）、各域独立绑定记录（`simulation_cache:<domain_key>` 单元）、`objects[].physics.rigid_body` 与 `kind = "force_field"`；新增静态预设文件 `simulation_presets.json`。不新建主表。
- **`data: ADD 模拟序列缓存`（S1a）**：PostgreSQL 增量迁移扩展三处 CHECK——`creative_contents.kind`、`creative_uploads.declared_kind`、`creative_upload_candidates.declared_kind`（均新增 `'simulation_cache'`）；同步更新 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单、通用采纳拒绝校验与 `creativescene/model.go` 快照全量引用收集。
- **`data: ADD 模拟烘焙客户端任务`（S1b）**：PostgreSQL 增量迁移扩展 `creative_scene_jobs.kind` CHECK、扩展 `creative_agent_tool_tasks.tool_key` CHECK 与 `creative_scene_jobs_tool_task` 触发器（新增 `'bake_simulation'`）。
- **`data: ADD 粒子物件` / `内置粒子预设目录` / `粒子实体模型实例`（S2）**与 **`粒子表面发射与网格碰撞` / `粒子资产`（S3）**：S3 迁移扩展 `creative_contents.kind`、`creative_assets.kind`（新增 `'particle'`）并**在现行枚举上追加** `creative_content_revision_refs.role` 为 `IN ('texture', 'character', 'model')`（绝不破坏既有 `'character'` 引用），同步将 `'particle'` 加入 `gc.go` 白名单。
- **`data: ADD 布料与柔体模拟配置`（S5）**与 **`data: ADD 流体与动态烟雾模拟配置`（S6）**：复用 S1a/S1b 缓存与任务基础设施，不新增表与迁移；业务字段聚焦摄影与物理语义，不把内部 GPU 算法常数锁死进 Schema。

## 验证与交付

- **门禁纪律**：遵循 `AGENTS.md` 分层验证与 `.lti/memory/attention.md` 串行原则；合回 `develop` 在主检出跑 `make check-merge`。
- **关键回归守卫**：
  - S1a 必跑端到端链路：**纯模拟无关键帧默认播到 120 帧**、**同机位第 20/80 帧批量导出 + 移动书签过时 + 对焦下落物体**、**旋转非均匀缩放父组碰撞**、**清空本地缓存跨设备/WebGL2 冷启动随机读帧**、以及**连续重烘 → 清绑定 → 历史恢复 → 彻底删除场景 GC 回收**四步验证；
  - S1b 必跑并发与边界链路：**清除后迟到完成被拒绝**、**两标签页并发重烘不乱序覆盖**、**摄影师与助手交错修改/撤销**、**超 20,000 键转关键帧原子拒绝且不删刚体**、**回执严格 ≤ 32 KiB**；
  - 预设目录（`simulation_presets.json`、`particles.json`）与 `channels.json` 纳入 `make generate-check`。
- **迁移与上线顺序**：
  - S1a 与 S1b 的 SQL 迁移与 `creative-worker` 静态 `SIMC` 校验先行发布，再升级后端 API 与前端；已有新枚举数据行时拒绝 down 回滚，采用前向修复；
  - 存量无模拟场景读取、渲染与渲染指纹逐字节零变化。

## 未决事项

| 编号 | 问题 / 待验证假设 | 影响的子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| U1 | **`SIMC` 单包/单场景预算与历史修订配额提示**：初拟单包 `≤ 128 MiB`、单场景当前绑定 `≤ 256 MiB`、单次烘焙 `≤ 600` 帧；反复重烘时历史修订仍持有旧字节计入账号总配额 | S1a、S5、S6 | S1a 开工前确认初值与配额提示文案，S4 穿刺用 240 帧布料/柔体/水/烟实测压缩体积与峰值解码内存回填 | S1a 开工前 / S4 结案前 |
| U2 | **Rapier3D 确定性构建选型与空心容器碰撞代理**：确认采用 `-deterministic` 构建包、区分跨架构重算误差与同归档回放一致性；验证空心杯子在 `passive(trimesh)` 与 `active` 下的盛水与堆叠表现 | S1a、S6 | S1a 启动时在 Chromium / WebKit 跑 20 刚体堆叠与空心杯基准，锁定包名、版本与文档限制 | S1a 设计冻结前 |
| U3 | **VFX 粒子缓存编码、吞吐与 Bokeh × 全屏 DOF 协调**：20k 薄片 / 2k 实体缓存体积与峰值内存；薄片前景散景与全屏 DOF 开关对比确认无双重虚化 | S2 | S2 设计与实测在 M4 Pro 与参考机对比截屏、验证批次两侧的结果与压力报告 | S2 验收前 |
| U4 | **运动蒙皮角色逐帧 CPU 蒙皮开销与粒子资产缩略图标准取景**：验证 `rig/skin.ts` 子步求值与薄伞双面 CCD 耗时，确定标准预览盒缩略图规则 | S3 | S3 实施前实测运动素体+薄伞场景 | S3 实施前 |
| U5 | **WebGPU 实际设备准入（10 storage buffers/stage + workgroup + 内核试跑）**：`threejs-particle-fluids` 要求每阶段 10 个 storage buffers 与 256/1024 扫描；需实测低端 GPU 与 M4 Pro 帧时，分开检验硬能力与正确性准入 | S4、S5、S6 | S4 穿刺实测设备能力并建立代表性内核编译/dispatch 探针 | S4 结案前 |
| U6 | **蒙皮角色动作驱动薄布 & 柔体/任意薄片离线归档载荷**：实测动画角色带动薄布防穿透，并验证柔体扭转后清空本地缓存仅凭归档重建（对比存渲染顶点位移 vs 控制点+四元数） | S4、S5 | S4 穿刺跑完两项端到端实验，锁定 S5 `SIMC` 载荷与跨批顶点同步 | S4 结案前 |
| U7 | **液体同源等值面 Mesh 提取质量与是否需要 `SurfaceField` 预览**：实测等值面网格在视口、冷启动导出、WebGL2、`clay`/`line` 下的速度与画质；与 `scene-render-quality` 定责透射深度与阴影代理 | S4、S6 | S4 穿刺端到端导出对比，评估需主动选用的轻量预览管线 | S4 结案前 |
| U8 | **动态烟雾接入 `render/volumes/` 的非均匀沿光自阴影与 Metal ≤ 16 纹理预算**：替换均匀解析弦长 `chordThrough` 的自阴影近似方案，并在满材质 + 光追阴影 + 烟雾下统计三阶段纹理绑定 | S4、S6 | S4 穿刺实测渲染画质、帧时与纹理绑定数 | S4 结案前 |
| U9 | **Rapier 浮体 × 液体双向耦合同步成本 & 封闭/薄壳碰撞划分**：实测偏心浮体上浮转动、子步双向冲量/力矩同步开销、以及 `three-mesh-bvh` Worker SDF 对非水密容器的容错边界 | S4、S6 | S4 穿刺跑完浮体双向交换实验并确定 S6 同步方案与预算 | S4 结案前 |
| U10 | **`bake_simulation` 复杂流体耗时进度粒度与外部 MCP C2 协同**：S1b 内置助手先行，跟踪 `creative-mcp-server` C2 合入后放行外部 MCP 双助手端到端验收 | S1b、S6 | S1b 落地 10s 续租进度上报与无合格页面诊断，C2 合入后执行双助手联合验收 | S1b / C2 集成点 |
