# 目标契约（scene-simulation-system）

<!-- 本文件定义 Epic `scene-simulation-system` 全部 25 项增量 `ADD` 目标契约（2026-12-04 架构评审修订版），不覆写活动 Epic 持有的任何 `MODIFY` 条目；各子项按 `roadmap.md` 经 `lti epic bind --deliver` 逐项完整交付。 -->

## glossary: ADD 场景模拟世界

- **定义**：3D 场景文档顶层的统一物理模拟配置（`scene.simulation`），归独立并发单元 `simulation` 管理；声明全局重力、默认模拟帧区间及各模拟域的物理求解参数。各域的已归档缓存指针分别存放于独立并发单元 `simulation_cache:<domain_key>`，避免物理配置与多域烘焙结果互踩并发和撤销。
- **不是**：不是独立于 `scene` 的新文档类型；不内联逐帧顶点、刚体位姿或粒子数组；不等同于场景树里的分组 `group`。
- **边界场景**：
  - 未启用任何物理组件、粒子或流体域的存量场景不产生计算开销，渲染指纹保持逐字节不变；
  - 同一场景可划分多个模拟域（`rigid_body`、`particles:<object_id>`、`continuum:default`、`continuum:<fluid_domain_object_id>`）；单向依赖域独立失效，S6 显式开启双向耦合的参与者归入同一联合烘焙组共同失效。
- **拼写**：配置路径 `scene.simulation`（单元 `simulation`），绑定单元 `simulation_cache:<domain_key>`。

## glossary: ADD 模拟缓存

- **定义**：针对某个模拟域（或双向联合烘焙组中的单条轨道）在帧区间 `[frame_start, frame_end]` 内烘焙产出的逐帧物理状态归档。二进制容器采用可扩展格式 `SIMC` v1，经 `creative_uploads` 与 worker 校验后归档为服务端不可变内容修订（`creative_contents.kind = 'simulation_cache'`），并由浏览器按账号维护的单持久化本地缓存与有界内存帧窗加速随机读帧。
- **不是**：不是场景快照 JSON 里的内联数组；不是可跨场景拖入复用的资产库素材（`creative_assets`）；不是视频文件。
- **边界场景**：
  - 缓存数据有效性（`valid` / `stale` / `missing`）与烘焙任务运行态（`idle` / `running`）正交：对已 `valid` 的域执行强制重烘期间，若任务取消或失败，原缓存仍可正常播放；
  - 撤销改动回到旧场景修订时，若该修订仍持有对应 `simulation_cache` 且服务端物理输入指纹重新匹配，缓存立即恢复 `valid` 无需重算；
  - WebGL2 兼容设备可直接冷启动读取服务端归档并回放全部域的几何与导出（光照沿用 WebGL2 既有 Workbench 管线）。
- **拼写**：内容种类 `simulation_cache`，容器格式 `SIMC`，数据态枚举 `valid` / `stale` / `missing`，任务态枚举 `idle` / `running`。

## glossary: ADD 力场

- **定义**：3D 场景树中 `kind = "force_field"` 的叶子物件（ID `sobj_…`），在文档空间中产生局部或全局外力加速度（风力、旋度湍流、漩涡、吸引/排斥），按衰减规则统一作用于场景内的刚体、VFX 粒子、布料、柔体与动态烟雾。
- **不是**：不是渲染可见网格或材质载体；其方向箭头与影响范围辅助线仅画在 `ASIDE_LAYER`，不进入阴影贴图、光追底座、`render_view` 与任何导出图。
- **边界场景**：
  - `force_field` 不可作为父对象，不能挂接 `primitive`、`model`、`material_slots` 或 `physics`；
  - 支持经现有 `animation` 补丁对 `transform` 与 `force_field.strength` 打关键帧，其自身及祖先 `group` 变换均计入受影响域的物理输入指纹。
- **拼写**：物件类型 `force_field`，类型枚举 `wind` / `turbulence` / `vortex` / `attract`。

## patterns: ADD 场景多物理模拟与缓存求值

- **约定**：
  - **浏览器端求解与显式轨道坐标空间**：
    - 全部物理求解、打包与诊断均在浏览器端无 UI 外壳模块（`frontend/src/creative-scene/simulation/` 与 `particles/`）执行，供交互视口与 `host/executor.ts` 共用；服务端严禁运行物理或 GPU 模拟。
    - 全部求解器一律在**文档空间（Y-up、米制、正面 +Z）**求解，每条缓存轨道显式声明坐标空间，**严禁把文档世界坐标塞进已自带父级与自身变换的 `SceneObjects` 几何子组**：
      - 刚体轨道存**文档世界位姿**（渲染时替换该物件世界矩阵，转关键帧时反算为相对直接父组的局部变换）；
      - VFX 粒子轨道存**文档世界坐标**（挂在场景根级 `docToView` 下，独立于发射器局部变换与缩放）；
      - 布料/柔体与流体等值面存**物件/域局部空间（文档轴向）**变形数据，复用标准 `transformToView + docToView`。
  - **服务端权威物理输入指纹（纯物理、含祖先链）**：
    - 权威 `sim_input_fingerprint`（`sim1:<64位小写hex SHA-256>`）由服务端（`backend/internal/creativescene/sim_fingerprint.go`）在已确认场景修订上计算；前端编辑期仅做轻量局部 dirty 标记即时提示「待确认」，提交命令后以服务端 `simulation_status` 为唯一真相源，不在前端维护第二套必须逐字节对拍的 SHA-256 规范化器。
    - 输入指纹**包含**：求解器版本、`fps`、帧区间、物理求解参数、全局重力、参与模拟/碰撞物件的几何身份、姿态、纯物理配置、以及上述物件与所有**祖先 `group`** 在 `[frame_start, frame_end]` 内影响求值的关键帧通道（含区间外左右最近边界键）、有效力场与上游依赖指纹（双向耦合组则合并组内全部成员）。
    - **严格排除纯外观字段**：`name`、`locked`、`order`、`material_slots`、灯光、相机、天空/环境、`render` 设置、粒子外观字段（颜色/混合/透明度/自发光/拉伸）、烟雾颜色/相位函数等，确保调光改色绝不触发重烘。
  - **统一物理时钟、单向依赖与双向联合烘焙**：
    - 整数帧驱动物理推进，关键帧通道（及蒙皮动画通过 `rig/skin.ts` CPU 蒙皮求值，不读播放期冻结的 `userData.posed`）在子步按固定规则采样。
    - 单向依赖按拓扑序读取固定上游缓存；S6 显式开启 `coupling = "two_way"` 时，双向参与者组成**联合烘焙组**，同钟同步步进、共享联合输入指纹与 `bake_group_id`、联同失效与原子提交，绝不混播新水与旧杯。
  - **单帧求值状态贯穿导出归组、渲染指纹、对焦与播放区间**：
    - `EvaluateAt(scene, frame)` 先在原始修订上判定各域有效性，夹紧目标帧得到 `effective_frame`（`frame < frame_start` 取初态，`frame > frame_end` 保持末帧），产出只读 `simulation_frame_state`（含 `{domain_key, cache_revision_id, effective_frame, fallback_mode}`）；
    - `simulation_frame_state` 统一进入前端批量导出归组键 `shotSceneKey` 与服务端 `Fingerprint`（无模拟存量场景不计入、指纹零漂移），确保同机位不同帧绝不复用旧挂载且移动分镜准确标 `stale`；
    - 缺省播放区间 `effectiveRange(scene)` 在未设显式 `timeline.range` 时纳入启用模拟域的 `frame_end`；相机对焦受模拟驱动物件时，渲染与导出一致采用目标帧模拟位姿并上报实际焦距事实。
  - **过期缓存（`stale`）透明可见，绝不静默伪装**：
    - `stale` 缓存只供显著标识的诊断预览。缺失或过期时默认先重烘，`render_view` 返回 `simulation_warnings`，不得当作目标验证通过。手动导出或助手按静态初态出图须有创作者对本次用途的明确授权，另记实际目标。
- **为什么**：服务端单一权威指纹消除双端规范化漂移；轨道空间显式声明与祖先链闭合杜绝坐标双重变换与父组漏失效；`simulation_frame_state` 贯穿 `shotSceneKey` 与 `Fingerprint` 杜绝同机位多帧出图错帧；单向与双向耦合分治避免递归指纹成环与轨迹混播。
- **不适用于**：不参与物理与碰撞的纯关键帧相机、灯光与静态外观动画。
- **例子**：S1a 交付后补充 `backend/internal/creativescene/sim_fingerprint.go`、`frontend/src/creative-scene/simulation/rigidWorld.ts` 与 `cacheStore.ts`。

## architecture: ADD 场景模拟与缓存底座

### 职责与边界
- **浏览器端模拟与缓存层（`frontend/src/creative-scene/simulation/`，无编辑器 `panels/` 依赖）**：
  - 维护渐进式 `SIMC` v1 编解码器（S1a 实现公共头与刚体定长轨道）、单持久化本地缓存（IndexedDB 或 OPFS 择一，按账号与已授权修订隔离）+ 有界内存帧窗 + 单段 HTTP `Range` 按帧拉取、Rapier3D WASM（确定性构建，按需懒加载）刚体求解器、统一物理时钟与紧凑诊断生成器。
  - 供交互视口与 `host/executor.ts` 共用；无模拟场景与无任务画布页不加载 Rapier3D WASM。
- **浏览器端宿主与导出适配（`frontend/src/creative-scene/host/`、`timeline/`）**：
  - `timeline/evaluate.ts` 与 `timeline/dopeSheet.ts` 扩展 `simulation_frame_state` 与 `effectiveRange`；
  - `host/exportShots.ts` 与 `host/render.ts` 将 `simulation_frame_state` 纳入 `shotSceneKey`，渲染前拉齐目标帧缓存并在相机对焦模拟物件时提交实际焦距事实。
- **服务端场景域（`backend/internal/creativescene`）**：
  - 维护权威物理预设目录 `simulation_presets.json`（`make generate` 同步前端）；负责 `scene.simulation`、`force_field`、`physics.rigid_body` 校验、权威 `sim_input_fingerprint`、按域拆分的 `simulation_cache:<domain_key>` 并发单元与 `binding_gen` 防迟到校验、经 `creativestaging.Lock/Consume` 接管暂存候选、每次快照编码/恢复全量收集 `creative_document_content_refs`，以及将 `simulation_frame_state` 纳入 `Fingerprint`。
- **服务端媒体、暂存与回收层（`backend/internal/creativemedia`、`creativestaging`、`creativecontent`、`cmd/creative-worker`）**：
  - 扩展 `'simulation_cache'` 种类至 `creative_contents`、`creative_uploads`、`creative_upload_candidates`；
  - `creative-worker` 对 `target.kind = "staged"` 上传的 `SIMC` 执行静态边界与校验和检验，并沿用既有 `creativecontent.WriteMediaAndRetain` 生成含可信 manifest 的暂存内容修订与 `creative_upload_candidates` 行（同时计入账号配额）；
  - 沿用 `creativemedia/read.go` 的 `private, no-store` 与单段 `Range` 授权流式读取；将 `'simulation_cache'` 加入 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单；通用画布/资产采纳入口明确拒绝 `'simulation_cache'`。
- **依赖方向**：保持既有单向依赖 `httpapi` / `creativemcp` → `creativeagent` → `creativescene` → `creativelibrary` / `creativestaging` / `creativecontent` / `creativemedia` → `platform/store`。

### 关键数据流
1. **编辑与手动模拟归档**：创作者配置刚体/力场（前端即时标记受影响域本地 dirty）→ 提交命令得到服务端权威 `simulation_status` → 点击「模拟并缓存」→ 前端步进并边算边写本地缓存 → 打包 `SIMC` v1 以 `target.kind = "staged"`、`declared_kind = "simulation_cache"` 上传 → worker 校验并经 `WriteMediaAndRetain` 发布暂存候选 → 提交 `commit_simulation_cache` → 服务端在文档锁内调 `creativestaging.Lock` 核对 manifest、当前 `sim_input_fingerprint` 与预期 `binding_gen` → `Consume` 消费候选并写入 `simulation_cache:<domain_key>`，同时按快照全量登记 `creative_document_content_refs`。
2. **跨设备冷启动与多帧导出**：另一标签页或 WebGL2 设备打开场景 → 读 `simulation_status` 与 `simulation_caches` → 本地未命中时凭媒体票据单段 Range 拉取目标帧（或整包入本地缓存）→ `EvaluateAt` 产出 `simulation_frame_state` 注入 `shotSceneKey` 与 `Fingerprint` → 精确渲染导出。

### 长期约束
- 场景快照（`≤ 512 KiB`）严禁内联逐帧模拟载荷；所有缓存绑定指针必须在每次场景编码与历史恢复时全量导出至 `creative_document_content_refs`；
- 暂存上传必须复用 `creative_upload_candidates` + `creativestaging` 所有权交接，严禁旁路造第二套无归属 blob 生命周期；
- 历史修订持有的旧缓存仍计入账号存储配额，场景彻底删除后由媒体 GC 自动回收；所有读写严格遵守 ADR-001 账号隔离。

## data: ADD 场景模拟世界与刚体配置

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的场景快照结构，承载全局物理模拟配置 `scene.simulation`、单域缓存绑定表 `scene.simulation_caches`、独立力场物件 `kind = "force_field"`、物件刚体组件 `objects[].physics.rigid_body`（为 S5 `cloth`/`softbody` 预留同一 `objects[].physics` 容器）及物理预设目录。
- **存储**：
  - 场景配置与缓存绑定存于 PostgreSQL `creative_content_revisions.payload`（`kind = 'scene'`），不新建主表；
  - 物理材质预设静态目录存于 `backend/internal/creativescene/simulation_presets.json`（Go `embed`，`make generate` 同步 `frontend/src/creative-scene/simulation_presets.gen.json`，`make generate-check` 零漂移守卫）。
- **角色**：场景模拟参数与缓存绑定为权威主数据；预设目录为平台静态权威目录。
- **所有权与并发单元**：`creativescene` 唯一写入：
  - `scene.simulation`（全局重力、默认区间、刚体世界与连续介质物理配置）：归单元 **`simulation`**；
  - `scene.simulation_caches[domain_key]`（单域已归档缓存绑定指针与代次）：每个域归独立单元 **`simulation_cache:<domain_key>`**（彻底隔离配置编辑、多域并发烘焙与摄影师/助手交错撤销恢复）；
  - `objects[].physics`、`objects[].force_field` 及其关键帧通道：归 `object:<id>:content`；`force_field` 摆放属性归 `object:<id>` 与 `objects`。

### 结构与身份
#### 1. `scene.simulation`（归 `simulation` 单元；存量场景缺省按默认值解码）

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `simulation.gravity` | `[number, number, number]` | 是 | `[0, -9.81, 0]` | 文档空间（Y-up）全局重力加速度（$\text{m/s}^2$），每轴 `-50…50`，有限浮点数 |
| `simulation.default_frame_start` | integer | 是 | `0` | 默认模拟起始帧，`0…100000` |
| `simulation.default_frame_end` | integer | 是 | `120` | 默认模拟结束帧，`default_frame_start < default_frame_end ≤ 100000`，跨度 `≤ 600`（初值，见 `design.md` U1） |
| `simulation.rigid_body.enabled` | boolean | 是 | `true` | 刚体世界总开关（场景无任意 `physics.rigid_body` 物件时不生效且不影响指纹） |
| `simulation.rigid_body.frame_start` | integer | 是 | 继承 `default_frame_start` | 刚体域起始帧，`0…100000` |
| `simulation.rigid_body.frame_end` | integer | 是 | 继承 `default_frame_end` | 刚体域结束帧，`frame_start < frame_end` 且跨度 `≤ 600` |
| `simulation.rigid_body.substeps` | integer | 是 | `4` | 每时间线帧物理子步数，`1…16` |
| `simulation.rigid_body.solver_iterations` | integer | 是 | `8` | 约束速度迭代次数，`2…32` |
| `simulation.rigid_body.seed` | integer | 是 | `1` | 确定性随机种子，`0…2147483647` |
| `simulation.rigid_body.ground_collider` | boolean | 是 | `true` | 是否自动启用文档空间水平地面（`y = ground_height_m`）静态碰撞面 |
| `simulation.rigid_body.ground_height_m` | number | 是 | `0` | 自动地面 Y 高度（米），`-1000…1000` |

#### 2. `scene.simulation_caches`（按域键存储，每键对应独立单元 `simulation_cache:<domain_key>`）
- 键须匹配 `^(rigid_body|particles:sobj_[A-Za-z0-9_-]{21}|continuum:(default|sobj_[A-Za-z0-9_-]{21}))$`，单场景最多 **32** 个域键。
- 每个域条目 `SimulationCacheBinding` 结构：

| 字段 | 类型与表示 | 必须存在 | 说明与约束 |
|---|---|---|---|
| `binding_gen` | integer（`≥ 1`） | 是 | 单调递增绑定代次；每次新烘焙绑定或 `clear_cache_domains` 清除后递增（清缓存时保留 `binding_gen` 并将 `cache_revision_id` 置为 `null`），用于拦截迟到烘焙写回与乱序覆盖 |
| `cache_revision_id` | string（`ccrv_<uuid>`）或 null | 是 | 已归档的不可变 `simulation_cache` 内容修订 ID；为 `null` 表示该域当前无缓存（`missing`）；非 `null` 时自动由快照编码收集入 `creative_document_content_refs` |
| `input_fingerprint` | string（`^sim1:[0-9a-f]{64}$`）或 null | 是 | 绑定时的服务端权威物理输入指纹（`cache_revision_id` 为 `null` 时同步为 `null`） |
| `bake_group_id` | string（UUID）或 null | 是 | 单向烘焙为 `null`；S6 双向联合烘焙组中所有关联轨道共享同一非空 `bake_group_id` |
| `solver_version` | string 或 null | 是 | 求解器版本（如 `"rigid-v1"`、`"particles-v2"`、`"cloth-v1"`、`"fluid-v1"`） |
| `frame_start` | integer 或 null | 是 | 缓存起始帧（含） |
| `frame_end` | integer 或 null | 是 | 缓存结束帧（含） |
| `byte_size` | integer | 是 | `SIMC` 原始字节数（无缓存为 `0`） |
| `baked_at` | string（RFC 3339）或 null | 是 | 归档绑定时间 |
| `compact_stats` | `{settled_frame: integer\|null, peak_action_frame: integer\|null, recommended_mode: "lit"\|"clay", warning_count: integer, warning_codes: string[]}` 或 null | 是 | 极简聚合标量（序列化 `≤ 512 B`），供时间线与列表快速展示，不撑爆 512 KiB 场景快照 |

#### 3. `objects[].physics.rigid_body`（挂载于 `primitive` 或 `model_instance`）
- 仅允许出现在 `primitive` 与 `model_instance`；同一物件 `physics` 内 `rigid_body`、`cloth`（S5）、`softbody`（S5）三者至多存在其一；256 个刚体是跨批次测试点。保存时沿用场景通用物件与快照约束。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `physics.rigid_body.preset` | string 或 null | 是 | `null` | 刚体物理材质预设 ID（位于 `simulation_presets.json`，如 `rigid_wood@1`、`rigid_glass@1`、`rigid_metal@1`、`rigid_rubber@1`、`rigid_ceramic@1`、`rigid_cardboard@1`）或 `null` |
| `physics.rigid_body.body_type` | `"active"` \| `"passive"` \| `"kinematic"` | 是 | `"active"` | 动态受物理驱动、静态固定碰撞体、或跟随关键帧动画推动其他物体 |
| `physics.rigid_body.collider_shape` | `"auto"` \| `"box"` \| `"sphere"` \| `"capsule"` \| `"convex_hull"` \| `"trimesh"` | 是 | `"auto"` | `"auto"` 对基础体映射解析形体，对模型 `active` 默认 `"convex_hull"`、`passive`/`kinematic` 默认 `"trimesh"`；`active` 指定 `"trimesh"` 返回 400（盛水空心容器请用 `passive` + `"trimesh"`；动态空心体凸分解属远期增强，见 `design.md` U2） |
| `physics.rigid_body.mass_kg` | number 或 null | 是 | `null` | 显式质量（千克），`0.001…100000`；`null` 时按 `density_kg_m3 × 体积` 自动计算 |
| `physics.rigid_body.density_kg_m3` | number | 是 | `1000` | 物理密度（$\text{kg/m}^3$），`10…25000`（同步用于 S6 流体浮力） |
| `physics.rigid_body.restitution` | number | 是 | `0.25` | 弹性恢复系数，`0…1` |
| `physics.rigid_body.friction` | number | 是 | `0.5` | 摩擦系数，`0…2` |
| `physics.rigid_body.linear_damping` | number | 是 | `0.05` | 线性阻尼，`0…10` |
| `physics.rigid_body.angular_damping` | number | 是 | `0.08` | 角阻尼，`0…10` |
| `physics.rigid_body.initial_linear_velocity` | `[number, number, number]` | 是 | `[0, 0, 0]` | 模拟起始帧文档空间初速度（$\text{m/s}$），每轴 `-100…100` |
| `physics.rigid_body.initial_angular_velocity` | `[number, number, number]` | 是 | `[0, 0, 0]` | 模拟起始帧文档空间初角速度（$\text{rad/s}$），每轴 `-50…50` |
| `physics.rigid_body.allow_sleep` | boolean | 是 | `true` | 静止后允许休眠防微抖 |
| `physics.rigid_body.collision_margin_m` | number | 是 | `0.002` | 碰撞外壳余量（米），`0…0.05` |
| `physics.rigid_body.fluid_domain_object_id` | string 或 null | 是 | `null` | S1a–S5 固定为 `null`；S6 起可软引用一个 `coupling = "two_way"` 的 `fluid_domain` ID 以加入双向浮力联合烘焙组 |

#### 4. 力场物件 `kind = "force_field"`
- 物件 ID `sobj_<21位 nanoid>`，不可作为父对象，不得携带其他物件专有载荷与 `physics`，16 个力场是测试点。局部主方向为局部 `+Z`。不得截断合力贡献。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `force_field.type` | `"wind"` \| `"turbulence"` \| `"vortex"` \| `"attract"` | 是 | `"wind"` | 力场类型 |
| `force_field.strength` | number | 是 | `5` | 场强基准值（$\text{m/s}^2$），`-200…200`；支持关键帧通道 |
| `force_field.noise` | number | 是 | `0.2` | 脉动阵风比例，`0…1` |
| `force_field.turbulence_scale_m` | number | 是 | `1.5` | 湍流空间尺度（米），`0.05…50` |
| `force_field.falloff` | `"none"` \| `"linear"` \| `"quadratic"` | 是 | `"none"` | 空间距离衰减 |
| `force_field.radius_m` | number | 是 | `5` | 衰减半径（米），`0.1…200` |
| `force_field.affect_domains` | `("rigid_body" \| "particles" \| "cloth" \| "softbody" \| "fluid" \| "smoke")[]` | 是 | `["rigid_body","particles","cloth","softbody","fluid","smoke"]` | 作用物理域类别非空去重数组 |
| `force_field.seed` | integer | 是 | `1` | 确定性噪声种子，`0…2147483647` |

- **关键帧通道扩展**：`backend/internal/creativescene/channels.json` 新增 `{ "path": "force_field.strength", "unit": "content", "camera_only": false, "sample": "number" }`（仅限 `kind = "force_field"` 物件）。

### 访问模式与保证
- **保证方区分**：
  - **应用保证（`creativescene`）**：数值范围、互斥物理组件、`active` 禁 `trimesh`、场景通用对象约束、预设展开、服务端权威物理输入指纹及 `binding_gen` 校验；
  - **数据库保证**：文档锁内修订提交原子性、独立并发单元检查、`creative_document_content_refs` 随每次修订全量写入原子性及 `account_id` 强隔离。
- **渲染指纹与播放区间联动**：
  - 每次 `EvaluateAt(scene, frame)` 计算 `simulation_frame_state`；无模拟存量场景不计入指纹、零漂移；含启用模拟域时，将影响当前 `pass` 的 `{domain_key, cache_revision_id, effective_frame, fallback_mode}` 计入服务端 `Fingerprint` 与前端 `shotSceneKey`，同机位不同帧或移动分镜书签均准确识别变化。

### 生命周期与演进
- 全在场景快照内演进，无需新建场景主表；前后端同版本上线。

### 表达与样例自查
带刚体配置、独立绑定单元与风场的场景片段：
```json
{
  "simulation": {
    "gravity": [0, -9.81, 0],
    "default_frame_start": 0,
    "default_frame_end": 120,
    "rigid_body": {
      "enabled": true,
      "frame_start": 0,
      "frame_end": 120,
      "substeps": 4,
      "solver_iterations": 8,
      "seed": 1,
      "ground_collider": true,
      "ground_height_m": 0
    }
  },
  "simulation_caches": {
    "rigid_body": {
      "binding_gen": 2,
      "cache_revision_id": "ccrv_8a9b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d",
      "input_fingerprint": "sim1:3f7c8a91e4b2d06f5a1234567890abcdef1234567890abcdef1234567890abcd",
      "bake_group_id": null,
      "solver_version": "rigid-v1",
      "frame_start": 0,
      "frame_end": 120,
      "byte_size": 184320,
      "baked_at": "2026-12-04T12:00:00Z",
      "compact_stats": {
        "settled_frame": 68,
        "peak_action_frame": 22,
        "recommended_mode": "clay",
        "warning_count": 0,
        "warning_codes": []
      }
    }
  },
  "objects": [
    {
      "id": "sobj_C4p8mN2xQ7vL1rK9wT3bA",
      "kind": "primitive",
      "name": "木块道具",
      "parent_id": null,
      "order": 2,
      "transform": {"position": [0, 1.4, 0], "rotation": [0, 0, 0, 1], "scale": [0.2, 0.2, 0.2]},
      "visible": true,
      "locked": false,
      "primitive": {"builtin": "box", "params": {}},
      "material_slots": {},
      "physics": {
        "rigid_body": {
          "preset": "rigid_wood@1",
          "body_type": "active",
          "collider_shape": "auto",
          "mass_kg": null,
          "density_kg_m3": 680,
          "restitution": 0.2,
          "friction": 0.55,
          "linear_damping": 0.05,
          "angular_damping": 0.08,
          "initial_linear_velocity": [0, 0, 0],
          "initial_angular_velocity": [0, 0, 0],
          "allow_sleep": true,
          "collision_margin_m": 0.002,
          "fluid_domain_object_id": null
        }
      }
    }
  ]
}
```

## data: ADD 模拟序列缓存

### 用途与存储角色
- **用途**：以不可变内容修订归档某个模拟域在 `[frame_start, frame_end]` 上烘焙出的二进制帧序列（`SIMC` v1），支撑跨标签页、跨设备、离线分镜导出、AI `render_view` 与 WebGL2 兼容设备按同一归档确定性回放几何与导出。
- **存储形态与所有权交接（复用现行 `creativemedia` / `creativestaging` 管线）**：
  - **PostgreSQL 增量迁移**：同步扩展三处 CHECK 约束新增 `'simulation_cache'`：
    1. `creative_contents.kind`
    2. `creative_uploads.declared_kind`
    3. `creative_upload_candidates.declared_kind`
  - **暂存校验与归档所有权**：
    1. 客户端以 `declared_kind = "simulation_cache"`、`target.kind = "staged"` 上传 `SIMC` 二进制；
    2. `creative-worker` 静态检验容器头、帧边界与字节预算并流式计算 `sha256`，调用 `creativecontent.WriteMediaAndRetain` 创建不可变 `simulation_cache` 内容修订（`creative_content_objects.role = 'original'`，`content_type = 'application/vnd.cmp.simcache+binary'`，修订 payload 存 worker 核验后的可信 manifest）与 `creative_upload_candidates` 行，计入账号存储配额后置上传 `ready`；
    3. 场景命令 `commit_simulation_cache` 或 `bake_simulation` 完成事务内调 `creativestaging.Lock` 锁候选、核对 manifest 与当前场景输入指纹/预期 `binding_gen` → 调 `creativestaging.Consume` 接管候选并将该 `content_revision_id` 写入 `scene.simulation_caches[domain_key]`；
    4. 画布通用 `fill_from_upload` 与资产库通用采纳接口明确拒绝 `declared_kind = "simulation_cache"`。
  - **本地浏览器缓存（纯可抛弃派生）**：
    - 浏览器端维护单一种持久化缓存（IndexedDB 或 OPFS 择一，按当前账号与已授权 `content_revision_id` 隔离）加有界内存帧窗；驱逐或清空后随时凭媒体票据经服务端单段 HTTP `Range` 或整包拉取恢复。
- **角色**：服务端归档为不可变派生内容，但在回放与导出路径中作为权威只读帧源。

### 结构与身份
#### 1. `creative_content_revisions.payload`（`kind = 'simulation_cache'`，由 `creative-worker` 从 `SIMC` 头静态核验写入，`schema_version = 1`）

| 路径 | 类型与表示 | 必须存在 | 约束与说明 |
|---|---|---|---|
| `sim_cache.format_version` | integer | 是 | 固定 `1`（`SIMC` v1） |
| `sim_cache.domain_kind` | `"rigid_body"` \| `"particles"` \| `"cloth_softbody"` \| `"fluid"` \| `"smoke"` | 是 | 载荷编码类别（S1a 启用 `"rigid_body"`，后续按批开放） |
| `sim_cache.coordinate_space` | `"doc_world"` \| `"object_local"` | 是 | 显式声明轨道坐标空间（刚体/粒子为 `"doc_world"`，布料/柔体/流体等值面为 `"object_local"`） |
| `sim_cache.fps` | integer | 是 | 烘焙帧率（`1…120`） |
| `sim_cache.frame_start` | integer | 是 | 起始帧（含） |
| `sim_cache.frame_end` | integer | 是 | 结束帧（含），满足 `frame_end - frame_start + 1 = frame_count` |
| `sim_cache.frame_count` | integer | 是 | 总帧数，`2…601`（初值上限，见 `design.md` U1） |
| `sim_cache.track_count` | integer | 是 | 轨道内对象/部件数，`≥ 0` |
| `sim_cache.byte_size` | integer | 是 | 原始字节数，单包上限初拟 **`128 MiB`**（`134217728` B，待 U1/S4 标定） |
| `sim_cache.sha256` | string（64位小写hex） | 是 | `creative-worker` 流式计算的完整文件 SHA-256 |

#### 2. `SIMC` v1 渐进式二进制容器布局（小端字节序）
- **S1a 冻结的公共头与刚体定长轨道**：
  - 固定头（48 字节）：Magic `"SIMC"`（4B）、`version = 1`（u16）、`flags`（u16，预留编码/压缩位，S1a 刚体为 `0`）、`domain_kind`（u8：`1=rigid_body`，后续按批扩展）、`coordinate_space`（u8：`1=doc_world`, `2=object_local`）、`fps`（u16）、`frame_start`（u32）、`frame_count`（u32）、`track_table_offset`（u32，固定 `48`）、`track_table_length`（u32，`≤ 262144` B）、`payload_offset`（u32）、`frame_stride_bytes`（u32：定长轨道每帧字节数；变长轨道为 `0` 并在 `payload_offset` 处前置帧索引表）、`header_crc32`（u32，校验头前 44B + 轨道表）、`reserved`（8B，置 `0`）。
  - **轨道表（UTF-8 JSON）**：声明有序 `tracks: [{object_id, shape_fingerprint}]`；解码时按 `object_id` 精确匹配场景物件。
  - **S1a 刚体载荷（定长，无变长索引表开销）**：`frame_stride_bytes = track_count × 28`，第 `k` 帧精确位于 `payload_offset + k × frame_stride_bytes`，每个刚体顺序存储文档世界 `pos(f32×3) + quat(f32×4)`（28 B），天然支持单段 HTTP `Range` 随机读取单帧或局部帧窗。
- **S2 / S5 / S6 变长载荷扩展**：粒子、布料/柔体与流体/烟雾的变长帧索引与压缩格式不提前在 S1a 写死，随 S2 与 S4 穿刺实测压缩率、柔体旋转重建与解码峰值内存后在 `SIMC` v1 的 `frame_stride_bytes = 0` 分支或 `version` 增量定案。

### 访问模式与保证
- **读取鉴权与 HTTP 缓存头**：沿用 `creativemedia/read.go` 既有规则——非小图的二进制原件返回 `Cache-Control: private, no-store`，支持单段 HTTP `Range` 授权流式读取，跨账号一律拒绝。
- **引用持有、配额与 GC 闭环**：
  - `creativescene/model.go` 在**每次**场景编码、命令写入与历史恢复时全量提取 `scene.simulation_caches[*].cache_revision_id` 写入 `creative_document_content_refs`；
  - 单场景当前最新修订绑定缓存合计上限初拟 **`256 MiB`**（超出返回 413 `creative_size_limit`）；反复重烘后保留在历史修订中的旧缓存继续由历史修订持有并计入账号媒体总配额（界面配额提示明确说明历史修订占用，允许历史恢复秒回）；
  - 将 `'simulation_cache'` 加入 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单：场景彻底删除或未消费暂存候选过期后，失去持有方的修订与对象存储 blob 自动被 GC 回收并释放账号配额。
- **保证方区分**：数据库保证三张表的 `kind` CHECK、内容不可变、候选锁互斥与引用事务原子性；`creative-worker` 保证 `SIMC` 容器二进制边界合法与流式 `sha256`；`creativescene` 保证单场景绑定总字节上限与指纹/代次匹配。

### 生命周期与演进
- S1a 上线顺序：**先跑 SQL 迁移并升级 `creative-worker` 与 GC 白名单，再升级后端 API 与前端**；已有 `'simulation_cache'` 行时拒绝 down 回滚，采用前向修复。

### 表达与样例自查
`creative_content_revisions.payload`（worker 校验生成的刚体归档样例）：
```json
{
  "sim_cache": {
    "format_version": 1,
    "domain_kind": "rigid_body",
    "coordinate_space": "doc_world",
    "fps": 24,
    "frame_start": 0,
    "frame_end": 120,
    "frame_count": 121,
    "track_count": 20,
    "byte_size": 68144,
    "sha256": "9c2e4f1a8b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e"
  }
}
```

## api: ADD 场景模拟配置与缓存命令

### 用途与调用
- **用途**：扩展 `GET /api/v1/creative/documents/{id}` 与 `POST /api/v1/creative/documents/{id}/commands`，支持配置 `scene.simulation`、添加/修改 `force_field` 与 `objects[].physics.rigid_body`、清除缓存绑定、以及提交编辑器手动烘焙的 `simulation_cache` 暂存候选绑定；同时扩展导出提交的动态焦距事实字段。
- **消费者**：3D 场景编辑器 outbox、模拟属性栏、时间线缓存条与批量导出器。
- **调用与权限**：严格沿用 `api: 读取场景` 与 `api: 提交文档命令` 的路径、Bearer / OAuth 鉴权、ADR-001 账号隔离、`Idempotency-Key` 幂等、公共命令封套 `{operation_id, client_created_at, payload: {expected, operations}}` 及 HTTP 层十进制字符串 `CreativeRevision`。

### 请求与成功响应字段扩展

#### 1. 场景文档命令扩展（位于 `payload.operations[]`，并发令牌位于 `payload.expected`）
1. **`set_simulation` 操作**（涉及单元：`simulation`；若携带 `clear_cache_domains` 则同时涉及对应 `simulation_cache:<domain_key>` 单元）：

| 字段 | 类型 | 必传 | null / 缺省 | 说明与约束 |
|---|---|---|---|---|
| `op` | `"set_simulation"` | 是 | 不可为 null | 操作名 |
| `gravity` | `[number, number, number]` | 否 | 省略不改 | 全局重力加速度，每轴 `-50…50` |
| `default_frame_start` | integer | 否 | 省略不改 | `0…100000` |
| `default_frame_end` | integer | 否 | 省略不改 | 须 `> default_frame_start` 且跨度 `≤ 600` |
| `rigid_body` | `CreativeSceneRigidBodyWorldPatch` | 否 | 省略不改 | 按键合并 `enabled`、`frame_start`、`frame_end`、`substeps`、`solver_iterations`、`seed`、`ground_collider`、`ground_height_m` |
| `clear_cache_domains` | `string[]` | 否 | 省略不清空 | 清除指定 `domain_key` 的缓存绑定（置 `cache_revision_id = null` 并递增 `binding_gen` 拦截在途迟到提交）；允许传 `["*"]` 清空全部已存在域 |

2. **`commit_simulation_cache` 操作**（编辑器手动烘焙上传暂存 `SIMC` 后绑定；涉及单元：`simulation_cache:<domain_key>`）：

| 字段 | 类型 | 必传 | null / 缺省 | 说明与约束 |
|---|---|---|---|---|
| `op` | `"commit_simulation_cache"` | 是 | 不可为 null | 操作名 |
| `domain_key` | string | 是 | 不可为 null | 目标模拟域键，须对应场景中有效模拟域 |
| `upload_id` | string（`ccup_…`） | 是 | 不可为 null | 已由 `creative-worker` 校验置 `ready` 的 `declared_kind = "simulation_cache"` 暂存上传 ID |
| `expected_input_fingerprint` | string（`^sim1:[0-9a-f]{64}$`） | 是 | 不可为 null | 烘焙开始时取得的权威物理输入指纹；服务端核对与当前实时指纹相等，不等返回 409 `creative_state_conflict` |
| `expected_binding_gen` | integer（`≥ 0`） | 是 | 不可为 null | 烘焙开始时该域的 `binding_gen`（首次绑定传 `0`）；服务端核对当前值一致后递增写入，防止清缓存后迟到写回或双标签页覆盖 |
| `solver_version` | string | 是 | 不可为 null | 求解器版本标识 |
| `bake_group_id` | string（UUID）或 null | 否 | 缺省 `null` | S6 双向联合烘焙组同批提交时携带相同 ID |
| `compact_stats` | `{settled_frame: integer\|null, peak_action_frame: integer\|null, recommended_mode: "lit"\|"clay", warning_count: integer, warning_codes: string[]}` | 是 | 不可为 null | 极简聚合统计（≤ 512 B） |

3. **`add_objects` / `update_objects` 扩展**：
   - `objects[].kind` 新增 `"force_field"`（`add_objects` 必传 `force_field`，`update_objects` 支持按键合并）；
   - `primitive` 与 `model_instance` 支持 `physics.rigid_body`（按键合并；传 `physics: { rigid_body: null }` 移除刚体组件）；
   - 关键帧编辑沿用既有 `update_objects[].animation.{clear, delete, set}` 补丁，允许对 `force_field` 写入 `"force_field.strength"` 通道。

#### 2. 场景读取响应扩展（`GET /api/v1/creative/documents/{id}`）
在原有响应体上新增以下只读派生字段：

| 字段 | 类型 | 必返 | 说明 |
|---|---|---|---|
| `snapshot.scene.simulation` | `CreativeSceneSimulation` | 场景含模拟时展开 | 全局模拟物理配置 |
| `snapshot.scene.simulation_caches` | `Record<DomainKey, SimulationCacheBinding>` | 无绑定时 `{}` | 各域已归档缓存绑定字典 |
| `simulation_status` | `Record<DomainKey, {domain_kind, cache_state: "valid"\|"stale"\|"missing", binding_gen: integer, current_input_fingerprint, cached_input_fingerprint: string\|null, cache_revision_id: string\|null, bake_group_id: string\|null, frame_start: integer, frame_end: integer, requires_webgpu_compute: boolean}>` | 是（无模拟域时 `{}`） | 服务端基于最新快照实时计算的各域数据有效性 |
| `active_simulation_jobs` | `Record<DomainKey, {job_id, phase: "loading"\|"simulating"\|"packing"\|"uploading", current_frame: integer, total_frames: integer}>` | 是（无运行中任务时 `{}`） | 与 `cache_state` 正交的在途烘焙任务进度（S1b 起填充） |
| `simulation_caches` | `Record<CacheRevisionID, {content_revision_id, domain_kind, coordinate_space, fps, frame_start, frame_end, frame_count, track_count, byte_size, sha256}>` | 是（无绑定时 `{}`） | 当前场景绑定的所有 `simulation_cache` 修订 manifest 摘要，前端据此请求媒体票据与 Range 拉取 |

#### 3. 导出分镜动态对焦事实扩展
- `POST /api/v1/creative/scenes/{id}/exports`（以及 S1b `export_shots` 完成提交）的 `shots[]` 新增可选字段 `effective_focus_m`（正有限浮点数，当相机 `focus_object_id` 指向受当前帧模拟缓存驱动的物件时由渲染端填入该帧实际焦距，服务端核验合理性并写入 `based_on.lens.focus_m`，消除画面景深与镜头记录错位）。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 物理参数越界、`active` 刚体指定 `trimesh`、同一物件挂接互斥物理组件、未知预设 ID、非 `force_field` 写 `force_field.strength`、候选 manifest 的 `domain_kind`/`frame_start`/`frame_end` 与场景域不匹配 | 按 `details.field` 修正输入 |
| 404 | `not_found` | 场景文档、对象或模拟域不存在或跨账号 | 重读场景 |
| 409 | `creative_document_conflict` | `payload.expected` 中 `simulation`、`simulation_cache:<domain_key>` 或 `object:<id>:content` 修订号冲突 | 重读最新修订后按需重试 |
| 409 | `creative_state_conflict` | `commit_simulation_cache` 时当前域 `sim_input_fingerprint` 或 `binding_gen` 与预期不符（烘焙期间被修改或被清空） | 丢弃旧包，按最新场景重烘 |
| 409 | `creative_upload_unavailable` | `upload_id` 对应暂存候选不存在、跨账号、`declared_kind` 非 `simulation_cache`、未就绪、已过期或已被消费 | 重新上传 `SIMC` 并用新 `Idempotency-Key` 重试 |
| 413 | `creative_size_limit` | 场景通用物件或快照超限、单包超 `128 MiB`、单场景当前有效绑定合计超 `256 MiB` 或超账号媒体配额 | 列出命中的协议或配额项，保留原始参数和已有绑定 |
| 409 | `idempotency_conflict` | 同一 `Idempotency-Key` 载荷不一致 | 生成新幂等键 |

### 交互规则
- **原子性与幂等**：整批 `payload.operations[]` 单事务原子生效，沿用 `Idempotency-Key` 回执重放；每次写修订全量收集 `creative_document_content_refs`。
- **并发解耦**：`commit_simulation_cache` 只触碰目标域的 `simulation_cache:<domain_key>` 单元，与相机、灯光、材质及其他模拟域编辑零冲突。

### 调用示例
提交刚体缓存绑定（严格对齐现行 OpenAPI `payload.expected` 与 `payload.operations`）：
```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d
Content-Type: application/json
```
```json
{
  "operation_id": "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
  "client_created_at": "2026-12-04T12:01:00Z",
  "payload": {
    "expected": {"simulation_cache:rigid_body": "1"},
    "operations": [
      {
        "op": "commit_simulation_cache",
        "domain_key": "rigid_body",
        "upload_id": "ccup_1a2b3c4d-5e6f-4789-8a9b-0c1d2e3f4a5b",
        "expected_input_fingerprint": "sim1:3f7c8a91e4b2d06f5a1234567890abcdef1234567890abcdef1234567890abcd",
        "expected_binding_gen": 1,
        "solver_version": "rigid-v1",
        "bake_group_id": null,
        "compact_stats": {
          "settled_frame": 68,
          "peak_action_frame": 22,
          "recommended_mode": "clay",
          "warning_count": 0,
          "warning_codes": []
        }
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "revision": "15",
  "changed_units": ["simulation_cache:rigid_body"],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```
失败响应（409，烘焙期间输入或代次变动）：
```json
{
  "error": {
    "code": "creative_state_conflict",
    "message": "模拟输入或缓存代次已变化，请基于最新场景重新模拟缓存",
    "details": {
      "domain_key": "rigid_body",
      "expected_binding_gen": 1,
      "current_binding_gen": 2
    }
  }
}
```

### 兼容与变更
- 所有新增操作、字段与只读字典均属向后兼容扩展；OpenAPI 更新后执行 `make generate` 同步 Go 与前端 `schema.d.ts`。

## data: ADD 模拟烘焙客户端任务

### 用途与存储角色
- **用途**：扩展 `data: 场景客户端任务`（`creative_scene_jobs`）与内置助手耗时工具任务表（`creative_agent_tool_tasks`），新增 `bake_simulation`，使内置助手（以及 `creative-mcp-server` C2 合入后的外部 MCP 助手）能够派发浏览器端模拟烘焙任务、按渲染端计算能力精准认领、并在单事务内消费暂存候选与回写紧凑物理诊断摘要。
- **存储与迁移**：PostgreSQL，复用现行表，不新建任务表；S1b 增量迁移同步更新三处约束/触发器：
  1. 扩展 `creative_scene_jobs.kind` CHECK 约束新增 `'bake_simulation'`；
  2. 扩展 `creative_agent_tool_tasks.tool_key` CHECK 约束新增 `'bake_simulation'`；
  3. 重建触发器 `creative_scene_jobs_tool_task`（原见 `0085_creative_agent_tool_tasks.up.sql`）使其参数列表包含 `'bake_simulation'`，确保内置助手后台任务终态准时唤醒收尾。
- **角色**：运行态工作队列与执行结果记录（权威归档为绑定的 `simulation_cache` 修订与 `simulation_cache:<domain_key>` 单元）。
- **所有权**：`creativescene` 唯一读写任务行，`creativeagent` 读写关联工具任务行；沿用现行 30 秒服务端租约、前端 **10 秒续租节奏（`leaseEveryMs = 10_000`）**、30 分钟截止期限（见 `design.md` U10）与 `FOR UPDATE SKIP LOCKED` 认领。

### 结构与身份
#### 1. `request`（`kind = "bake_simulation"` 时写入 `creative_scene_jobs.request`）

| 字段 | 类型与表示 | 必须存在 | 缺省 / 约束 |
|---|---|---|---|
| `scene_revision` | integer | 是 | 派发任务时的场景修订号 |
| `requires_webgpu_compute` | boolean | 是 | 本任务任一域需 WebGPU Compute 时为 `true`（刚体/VFX 粒子为 `false`，S5/S6 连续介质为 `true`），直接进入 `claim` SQL 的 `SKIP LOCKED` 选行条件 |
| `force` | boolean | 是 | 默认 `false`；`false` 时已 `valid` 域跳过计算，`true` 时强制重算 |
| `domains` | `BakeDomainSpec[]` | 是 | 非空数组，最多 16 项；每项 `{domain_key, domain_kind, input_fingerprint, expected_binding_gen, frame_start, frame_end, bake_group_id: string\|null}` |

#### 2. 紧凑诊断摘要 `CompactSimulationSummary`（严格控制完成回执总量 `≤ 32 KiB`，远低于 `creativeops` 64 KiB 上限）

| 字段 | 类型与表示 | 必须存在 | 约束与说明 |
|---|---|---|---|
| `domain_key` | string | 是 | 模拟域键 |
| `domain_kind` | string | 是 | 域类别 |
| `frame_start` | integer | 是 | 起始帧 |
| `frame_end` | integer | 是 | 结束帧 |
| `sim_duration_ms` | integer | 是 | 总模拟与打包耗时（毫秒），`≥ 0` |
| `cache_bytes` | integer | 是 | `SIMC` 字节数 |
| `settled_frame` | integer 或 null | 是 | 系统收敛静止最早帧或 `null` |
| `recommended_frame` | integer | 是 | 推荐检视帧（如最大冲量帧、扩散或飞溅峰值帧、或稳定末帧） |
| `recommended_mode` | `"lit"` \| `"clay"` | 是 | 推荐 `render_view` 模式（薄片粒子、动态烟雾与透射液体固定 `"lit"`，防止 `render_view` 默认 `"clay"` 漏画） |
| `bounds_at_end` | `{min: [number,number,number], max: [number,number,number]}` 或 null | 是 | 末帧文档空间总包围盒 |
| `metrics` | `{total_objects?: integer, settled_objects?: integer, active_particles_end?: integer, collision_hits?: integer, max_stretch_ratio?: number, penetration_count?: integer, escaped_particles?: integer}` | 是 | 轻量聚合统计（按域填适用键） |
| `warnings` | `Array<{code, object_id?, frame?, message}>` | 是 | 最多 **8 条**高优先告警；`code` 枚举：`out_of_bounds` / `high_penetration` / `not_settled` / `neighbor_overflow` / `particle_clipped` / `collider_missing` |
| `highlights` | `Array<{object_id, settled?: boolean, final_position?: [3], final_bounds?: {min:[3],max:[3]}, note?: string}>` | 是 | 最多 **16 条**异常或代表物件明细；全量逐物件明细按需通过 `read_scene` 查询，绝不塞满单次完成回执 |

#### 3. `result`（`kind = "bake_simulation"` 且 `state = "succeeded"` 时写入 `creative_scene_jobs.result`）
- `{ scene_revision: CreativeRevision, domains: Array<{domain_key, reused: boolean, cache_revision_id, input_fingerprint, binding_gen: integer, bake_group_id: string|null, summary: CompactSimulationSummary}> }`，整份 JSON 序列化严格 **`≤ 32 KiB`**。

### 访问模式与保证
- **能力过滤认领**：`claim` 将 `requires_webgpu_compute` 直接作为 `FOR UPDATE SKIP LOCKED` 的 SQL 条件——未声明 `capabilities.webgpu_compute = true`（且未通过 S5 代表性内核准入探测）的标签页永远不会认领到连续介质任务；当账号下无任何满足条件的在线标签页时，派发端提前向创作者与助手返回明确等待原因与打开合规页面的入口。
- **输入或代次漂移落持久化终态（不返 409 丢租）**：有效持租者提交 `complete` 时，服务端在场景文档锁内逐域核对当前 `sim_input_fingerprint` 与 `binding_gen`（联合烘焙组须全部成员一致）：
  - 全部匹配：事务内 `creativestaging.Lock` + `Consume` 全部候选 → 原子更新对应 `simulation_cache:<domain_key>` 单元并全量写入 `creative_document_content_refs` → 落 `state = "succeeded"` 返回 200；
  - 任一域指纹或 `binding_gen` 已变（烘焙期间场景被修改或缓存被清除）：不消费候选、不覆盖绑定，**返回 200 并持久化任务终态 `state = "failed"`（`error.code = "sim_input_changed"`）**，避免 `host/executor.ts` 把 HTTP 409 误判为丢租而让过时任务重新入队。
- **保证方区分**：数据库保证三处 CHECK/触发器、`SKIP LOCKED` 认领互斥与完成事务原子性；应用层保证能力过滤、指纹/代次校验与 `≤ 32 KiB` 回执上限。

### 生命周期与演进
- 迁移扩展检查与触发器，无存量回填；已有 `'bake_simulation'` 行时拒绝 down 回滚，执行前向修复。

### 表达与样例自查
`bake_simulation` 任务 `request` 样例：
```json
{
  "scene_revision": 13,
  "requires_webgpu_compute": false,
  "force": false,
  "domains": [
    {
      "domain_key": "rigid_body",
      "domain_kind": "rigid_body",
      "input_fingerprint": "sim1:3f7c8a91e4b2d06f5a1234567890abcdef1234567890abcdef1234567890abcd",
      "expected_binding_gen": 1,
      "frame_start": 0,
      "frame_end": 120,
      "bake_group_id": null
    }
  ]
}
```

## api: ADD 模拟烘焙任务与转关键帧接口

### 用途与调用
- **用途**：
  1. 在 `POST /api/v1/creative/documents/{id}/commands` 新增 `bake_rigid_to_keyframes` 操作，将有效刚体缓存经误差约简转为普通局部变换关键帧；
  2. 扩展 `creative_scene_jobs` 的 `claim` / `lease` / `complete` 接口支持 `kind = "bake_simulation"`；
  3. 暴露领域共享助手工具 `bake_simulation` 并扩展 `edit_scene` / `read_scene` / `render_view` / `export_shots` 缓存协同（S1b 交付内置助手完整闭环；外部 MCP 复用同一领域实现，其双助手端到端放行前置依赖 `creative-mcp-server` C2 合入）。
- **消费者**：3D 场景编辑器、后台渲染端 `SceneExecutor`、内置助手 `creativeagent`、外部 MCP 助手 `creativemcp`（C2 合入后）。
- **调用与权限**：沿用 `api: 提交文档命令`、`api: 认领场景客户端任务`、`api: 续租场景客户端任务`、`api: 完成场景客户端任务` 的路径、Bearer / OAuth 鉴权、ADR-001 账号隔离、`Idempotency-Key` 幂等与十进制字符串 `CreativeRevision`。

### 请求与成功响应字段扩展

#### 1. `bake_rigid_to_keyframes` 文档操作（位于 `payload.operations[]`）
- 涉及单元：`object:<id>`、`object:<id>:content`（所选对象）及只读校验 `simulation_cache:rigid_body`。

| 字段 | 类型 | 必传 | null / 缺省 | 说明与约束 |
|---|---|---|---|---|
| `op` | `"bake_rigid_to_keyframes"` | 是 | 不可为 null | 操作名 |
| `source_cache_revision_id` | string（`ccrv_…`） | 是 | 不可为 null | 来源刚体缓存修订 ID，须与当前 `valid` 的 `rigid_body` 绑定一致 |
| `frame_start` | integer | 是 | 不可为 null | 转存起始帧（须落在有效缓存区间内） |
| `frame_end` | integer | 是 | 不可为 null | 转存结束帧（须 `> frame_start` 且落在有效缓存区间内） |
| `replace_existing_in_range` | boolean | 否 | 缺省 `true` | 是否清除目标物件 `transform.position` / `transform.rotation` 通道在 `[frame_start, frame_end]` 内原有关键帧后再写入（区间外保留）；`false` 时仅覆盖同帧号键 |
| `after_mode` | `"remove"` \| `"kinematic"` | 否 | 缺省 `"remove"` | 转存成功后对所选对象刚体组件的处理：移除 `physics.rigid_body` 或转为 `"kinematic"` 以继续碰撞其他刚体 |
| `tracks` | `Array<{object_id, keys: Array<{frame: integer, position: [3], rotation: [4], interp?: "linear"|"constant"}>}>` | 是 | 不可为 null | 非空数组（最多 64 个 `body_type = "active"` 物件）。每条 `keys` 为前端按位置/旋转误差容差约简并**反算为相对直接父组局部空间**的关键帧序列（必含 `frame_start` 与 `frame_end`，按 `frame` 严格升序）。服务端校验写入后单通道 `≤ 1000` 键、全场景总键数 `≤ 20000` 且新快照 `≤ 512 KiB`；任一超限则整批原子拒绝返回 413（不解除原刚体驱动） |

#### 2. `creative_scene_jobs` 端点扩展
- **`POST /api/v1/creative/scene-jobs/claim`**：
  - `kinds[]` 新增 `"bake_simulation"`；
  - 新增可选字段 `capabilities`: `{ webgpu_compute?: boolean, max_compute_workgroup_size_x?: integer, max_storage_buffers_per_shader_stage?: integer }`（缺省视为 `{webgpu_compute: false}`）。
- **`POST /api/v1/creative/scene-jobs/{job_id}/lease`**：
  - 维持前端 **10 秒续租节奏**（30 秒租约）；新增可选字段 `progress`: `{ current_domain_key, completed_domains, total_domains, current_frame, total_frames, phase }`，服务端同步更新供前端 `active_simulation_jobs` 展示。
- **`POST /api/v1/creative/scene-jobs/{job_id}/complete`**：
  - `payload.error.code` 新增 `"sim_error"`、`"sim_input_changed"`、`"sim_capability_unsupported"`；
  - `kind = "bake_simulation"` 且 `outcome = "succeeded"` 时，`payload.simulation` 必填：
    - `scene_revision`: `CreativeRevision`（十进制字符串，不得大于当前场景修订）
    - `domains`: 非空数组，每项 `{domain_key, upload_id, input_fingerprint, expected_binding_gen, solver_version, bake_group_id: string|null, summary: CompactSimulationSummary}`。

#### 3. 助手工具契约（`creativeagent` 共享实现；内置助手 S1b 放行，外部 `/mcp` 随 C2 放行）
- **新增工具 `bake_simulation`**：
  - **输入**：`{ scene_id, domains?: string[] (省略表示当前场景全部 missing/stale 域；传 ["*"] 表示全部域), frame_start?: integer, frame_end?: integer, force?: boolean (缺省 false) }`；
  - **执行**：若目标域均已 `valid` 且 `force = false`，直接返回缓存摘要；否则创建 `bake_simulation` 任务并登记 `creative_agent_tool_tasks`（无合格在线渲染端时提前返回明确等待原因与页面入口）；
  - **输出**（总字节 `≤ 32 KiB`）：`{ scene_revision, domains: [{domain_key, cache_state: "valid", reused, cache_revision_id, binding_gen, bake_group_id, summary: CompactSimulationSummary}] }`。
- **扩展 `edit_scene` / `read_scene` / `render_view` / `export_shots`**：
  - `edit_scene` 响应附带 `affected_simulation_domains: [{domain_key, cache_state}]`；
  - `read_scene` 支持读取 `simulation_status`、各域 `compact_stats` 及按指定 `object_ids` 查阅具体物件的模拟落点/包围盒；
  - `render_view` 遇受影响域为 `missing` 或 `stale` 时在响应附带 `simulation_warnings: [{domain_key, cache_state, message}]`；`export_shots` 遇 `missing` 或 `stale` 模拟域默认拒绝并提示先调 `bake_simulation`（仅当已获得创作者对本次静态输出的授权并显式传 `allow_unbaked_fallback: true` 时按静态初态导出）。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `bake_rigid_to_keyframes` 含非 `active` 物件或帧号越界；`complete` 缺少 `simulation` 或总回执超 `32 KiB` | 按 `details.field` 修正输入 |
| 404 | `not_found` | 文档、物件或任务不存在或跨账号 | 重读状态或放弃 |
| 409 | `creative_document_conflict` | `payload.expected` 单元修订冲突 | 重读最新修订后重试 |
| 409 | `creative_state_conflict` | `bake_rigid_to_keyframes` 时刚体缓存非 `valid` 或 `source_cache_revision_id` 不匹配；或 `complete` 时任务已非 `claimed` / 令牌失效 / 租约过期（注意：有效持租者提交的输入/代次漂移不返 409，而是 200 持久化 `failed(sim_input_changed)`） | `bake_rigid_to_keyframes` 需重烘后转存；任务 409 按丢租丢弃产物 |
| 409 | `creative_upload_unavailable` | `complete` 引用的 `upload_id` 暂存候选不可用、未就绪、已过期或已消费 | 租约有效时重传并以新 `operation_id` 重试 |
| 413 | `creative_size_limit` | `bake_rigid_to_keyframes` 写入后超过单通道 1,000 键、全场景 20,000 键或 512 KiB 快照上限；`details` 返回 `{needed_keys, remaining_keys}`，原刚体驱动不变 | 缩小对象选择或调大前端约简容差后重试 |
| 409 | `idempotency_conflict` | 同一 `Idempotency-Key` 载荷不一致 | 生成新幂等键 |

### 交互规则
- **原子性与幂等**：所有写命令与 `complete` 在单事务内原子生效，沿用 `Idempotency-Key` 幂等重放。
- **异步生命周期**：沿用 `creative_scene_jobs` 30 秒租约 / 10 秒续租、30 分钟截止与 `creative_agent_tool_tasks` 收尾触发器；外部 MCP 复用 C2 异步句柄与 `wait_tasks`。

### 调用示例
渲染端完成 `bake_simulation` 任务（HTTP 层 `scene_revision` 为 `CreativeRevision` 十进制字符串）：
```http
POST /api/v1/creative/scene-jobs/csjob_9f8e7d6c-5b4a-4321-8765-43210fedcba9/complete
Authorization: Bearer <token>
Idempotency-Key: 7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f
Content-Type: application/json
```
```json
{
  "operation_id": "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
  "client_created_at": "2026-12-04T12:03:00Z",
  "payload": {
    "claim_token": "clm_A1b2C3d4E5f6G7h8",
    "outcome": "succeeded",
    "simulation": {
      "scene_revision": "13",
      "domains": [
        {
          "domain_key": "rigid_body",
          "upload_id": "ccup_1a2b3c4d-5e6f-4789-8a9b-0c1d2e3f4a5b",
          "input_fingerprint": "sim1:3f7c8a91e4b2d06f5a1234567890abcdef1234567890abcdef1234567890abcd",
          "expected_binding_gen": 1,
          "solver_version": "rigid-v1",
          "bake_group_id": null,
          "summary": {
            "domain_key": "rigid_body",
            "domain_kind": "rigid_body",
            "frame_start": 0,
            "frame_end": 120,
            "sim_duration_ms": 420,
            "cache_bytes": 68144,
            "settled_frame": 68,
            "recommended_frame": 68,
            "recommended_mode": "clay",
            "bounds_at_end": {"min": [-0.85, 0.75, -0.42], "max": [0.91, 1.18, 0.48]},
            "metrics": {"total_objects": 20, "settled_objects": 20},
            "warnings": [],
            "highlights": [
              {"object_id": "sobj_C4p8mN2xQ7vL1rK9wT3bA", "settled": true, "final_position": [0.12, 0.85, -0.04]}
            ]
          }
        }
      ]
    }
  }
}
```
成功响应（200）：
```json
{
  "job_id": "csjob_9f8e7d6c-5b4a-4321-8765-43210fedcba9",
  "state": "succeeded",
  "result": {
    "scene_revision": "14",
    "domains": [
      {
        "domain_key": "rigid_body",
        "reused": false,
        "cache_revision_id": "ccrv_8a9b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d",
        "input_fingerprint": "sim1:3f7c8a91e4b2d06f5a1234567890abcdef1234567890abcdef1234567890abcd",
        "binding_gen": 2,
        "bake_group_id": null,
        "summary": {
          "domain_key": "rigid_body",
          "domain_kind": "rigid_body",
          "frame_start": 0,
          "frame_end": 120,
          "sim_duration_ms": 420,
          "cache_bytes": 68144,
          "settled_frame": 68,
          "recommended_frame": 68,
          "recommended_mode": "clay",
          "bounds_at_end": {"min": [-0.85, 0.75, -0.42], "max": [0.91, 1.18, 0.48]},
          "metrics": {"total_objects": 20, "settled_objects": 20},
          "warnings": [],
          "highlights": [
            {"object_id": "sobj_C4p8mN2xQ7vL1rK9wT3bA", "settled": true, "final_position": [0.12, 0.85, -0.04]}
          ]
        }
      }
    ]
  }
}
```
输入已变动的完成响应（200，持久化终态 `failed`，不返 409）：
```json
{
  "job_id": "csjob_9f8e7d6c-5b4a-4321-8765-43210fedcba9",
  "state": "failed",
  "result": {
    "error": {
      "code": "sim_input_changed",
      "message": "烘焙期间 rigid_body 的输入指纹或缓存代次已变化，请基于最新场景重新调用 bake_simulation"
    }
  }
}
```

### 兼容与变更
- OpenAPI 更新后运行 `make generate` 同步两端类型；共享 `creative_scene_jobs` 变更在落盘时与 `creative-mcp-server` 按 `develop` 最新基线协调合入。

## glossary: ADD 粒子发射器

- **定义**：3D 场景树中 `kind = "particles"` 的叶子物件（ID `sobj_…`），以参数化发射域或指定场景物件/蒙皮角色表面为起点，在文档世界空间按确定性物理步进生成离散粒子，以薄片/丝带或 3D 实体几何实例绘制；保持严格单向消费者角色，支持实时零烘焙即见与 S1a 统一 `SIMC` 归档回放。
- **不是**：不是挂在网格内部的修改器（辅助框仅画在 `ASIDE_LAYER`）；不是角色毛发梳理（Hair）；不是连续体积雾（`volume`）或连续介质流体（`fluid_domain`）；不反向施力给刚体或流体。
- **边界场景**：
  - 单个 `particles` 物件对应独立模拟域 `particles:<object_id>`；调粒子外观色/混合/散景不影响物理输入指纹，不触发重烘；
  - 另存为个人资产库「粒子资产」（`kind = "particle"`）时按值复制并自动剥离场景局部发射源/碰撞物件 ID。
- **拼写**：物件类型 `particles`，资产种类 `particle`，模拟域键 `particles:<object_id>`。

## patterns: ADD 场景粒子确定性模拟

- **约定**：
  - **文档世界空间求解与挂载隔离**：粒子步进在浏览器 CPU 以 `Float32Array` SoA 在文档世界空间（Y-up）执行（`frontend/src/creative-scene/particles/sim.ts`），无 DOM/UI 依赖；粒子渲染 `InstancedMesh` 挂在场景根级 `docToView` 节点下，绝不套在发射器物件自身缩放变换之内。
  - **纯确定性步进与移动发射器采样时刻**：
    - 固定子步长 $\Delta t = \frac{1}{48}\text{ s}$；全部伪随机数由 `(seed, particleIndex, stepIndex)` 经 `uint32` 位运算哈希确定性派生，严禁 `Math.random()` / `Date.now()` / rAF 计数。
    - 明确时间与移动发射源/碰撞体采样时刻映射：
      - `time.mode = "freeze"`：发射源与碰撞体固定采样在当前场景目标帧 `frame` 的位姿，按静止位姿从 $t=0$ 推进至 $T = \text{freeze\_time\_s}$（子弹时间定格）；
      - `time.mode = "timeline"`：预热阶段（`warmup_s`）按 `start_frame` 帧的发射源/碰撞体位姿稳定预热；进入时间线后每子步按 `sim_frame = start_frame + (t - warmup_s) * fps / time_scale` 采样发射源与碰撞体运动轨迹（含 S1a 刚体归档与 S3 `rig/skin.ts` 蒙皮求值），确保运动发射源自然拉出拖尾。
  - **双求值通道（归档优先 + 实时检查点）**：
    - 当 `particles:<object_id>` 存在 `valid` 归档时直接解码回放；当 `time.cache_mode = "auto"` 且未归档时，实时步进器按每 24 步（`0.5s`）存内存检查点，从检查点补算须与从第 0 步完整步进逐位一致。
  - **前景解析式光学散景（Bokeh）与全屏 DOF 协调**：
    - 薄片粒子（`render.kind = "billboard"`）不写不透明深度、不进 `render/trace/` BVH。
    - 开启相机景深时，薄片 TSL 节点复用 `render/dof.ts` 相同弥散圆（CoC）公式在顶点阶段扩半径、片元阶段按面积衰减，并在合成顺序中避免叠加全屏 DOF 造成二次双重虚化；同时遵守 `patterns: 场景着色写法` 与透明背景预乘覆盖率规则，保证透明底无黑边且自发光粒子不丢失。
- **为什么**：确保多机位子弹时间与重复导出逐帧确定；明确移动发射源采样语义避免预热/定格错位；协调解析式散景与全屏 DOF 消除前景发糊重影。
- **不适用于**：需要不可压缩压力与连续表面重建的液体与热浮力烟雾（见 S6 `fluid_domain`）。
- **例子**：S2 交付后补充 `frontend/src/creative-scene/particles/sim.ts` 与 `billboardMaterial.ts`。

## data: ADD 粒子物件

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的 `scene.objects[]`，新增 `kind = "particles"`，承载离散 VFX 粒子发射器配置。
- **存储**：PostgreSQL，位于场景快照 `scene.objects[]` 内，不新建表。摆放归 `object:<id>`，内容 `particles` 及关键帧归 `object:<id>:content`，归档缓存指针归独立单元 `simulation_cache:particles:<id>`。
- **角色与所有权**：权威主数据，由 `creativescene` 唯一写入。

### 结构与身份
- 物件 ID `sobj_<21位 nanoid>`，不可作为父对象，不得携带其他物件专有字段与 `physics`；以 16 个发射器为压力点，覆盖超过该数量的场景。
- `objects[].particles` 完整字段（指定 `preset` 时以目录底板展开）：

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束（注：标 `[外观]` 者不计入物理输入指纹） |
|---|---|---|---|---|
| `particles.preset` | string 或 null | 是 | `null` | 预设 ID（`data: 内置粒子预设目录`）或 `null` |
| `particles.seed` | integer | 是 | `1` | 随机种子，`0…2147483647` |
| `particles.count` | integer | 是 | `500` | 正整数。薄片 20000、实体 2000 用作 U3 性能样例。分批保持全局序号、随机种子、发射时刻与排序 |
| `particles.lifetime_s` | number | 是 | `4` | 基准寿命（秒），`0.05…60` |
| `particles.lifetime_randomness` | number | 是 | `0.25` | 寿命随机缩短比例，`0…0.95` |
| `particles.time.mode` | `"timeline"` \| `"freeze"` | 是 | `"timeline"` | 时间线连续或子弹时间定格 |
| `particles.time.cache_mode` | `"auto"` \| `"baked"` | 是 | `"auto"` | `"auto"` 允许未归档实时步进（有 `valid` 归档时优先回放）；`"baked"` 要求先烘焙归档 |
| `particles.time.emission` | `"stream"` \| `"burst"` | 是 | `"stream"` | 持续发射或瞬态爆发 |
| `particles.time.burst_duration_s` | number | 是 | `0.05` | 爆发窗口时长（秒），`0…10` |
| `particles.time.start_frame` | integer | 是 | `0` | 起始帧，`0…100000` |
| `particles.time.end_frame` | integer 或 null | 是 | `null` | 缓存结束帧；`null` 继承 `default_frame_end`，非 null 时跨度 `≤ 600` |
| `particles.time.warmup_s` | number | 是 | `4` | `timeline` + `stream` 预热秒数，`0…60` |
| `particles.time.time_scale` | number | 是 | `1` | 模拟速率倍率，`0.05…10` |
| `particles.time.freeze_time_s` | number | 是 | `0.35` | `freeze` 定格秒数，`0…60`；支持关键帧通道 |
| `particles.emitter.mode` | `"shape"`（S3 扩 `"surface"`） | 是 | `"shape"` | 发射域模式 |
| `particles.emitter.shape` | `"point"` \| `"plane"` \| `"box"` \| `"sphere"` \| `"cone"` | 是 | `"box"` | 局部单位几何（1 m），随 `transform`（及祖先变换）变化 |
| `particles.emitter.volume_fill` | number | 是 | `1` | `box`/`sphere` 体积填充度，`0…1` |
| `particles.emitter.cone_angle_deg` | number | 是 | `25` | `cone` 半顶角（度），`0…90` |
| `particles.emitter.direction` | `[number, number, number]` | 是 | `[0, 1, 0]` | 局部主发射方向，非零向量（存储归一化，模长 `< 1e-6` 返回 400） |
| `particles.emitter.spread_deg` | number | 是 | `15` | 扩散半角（度），`0…180` |
| `particles.emitter.speed` | number | 是 | `1` | 主方向初速度（$\text{m/s}$），`0…100` |
| `particles.emitter.normal_speed` | number | 是 | `0` | 法向附加初速度（$\text{m/s}$），`-100…100` |
| `particles.emitter.speed_randomness` | number | 是 | `0.3` | 初速度波动比例，`0…1` |
| `particles.emitter.inherit_velocity` | number | 是 | `0.5` | 运动发射器继承速度倍率，`0…2` |
| `particles.physics.gravity_scale` | number | 是 | `1` | 全局重力倍率，`-5…5` |
| `particles.physics.drag` | number | 是 | `0.5` | 线性空气阻力（$\text{s}^{-1}$），`0…20` |
| `particles.physics.wind` | `[number, number, number]` | 是 | `[0, 0, 0]` | 发射器私有风速（$\text{m/s}$），每轴 `-50…50` |
| `particles.physics.turbulence` | number | 是 | `0.5` | 局部三维旋度湍流加速度（$\text{m/s}^2$），`0…20` |
| `particles.physics.turbulence_scale_m` | number | 是 | `1.2` | 湍流空间尺度（米），`0.05…50` |
| `particles.physics.vortex` | number | 是 | `0` | 旋涡切向加速度（$\text{m/s}^2$），`-20…20` |
| `particles.physics.use_scene_force_fields` | boolean | 是 | `true` | 是否叠加匹配 `"particles"` 的场景 `force_field` |
| `particles.physics.collision.ground` | boolean | 是 | `false` | 水平地面碰撞开关 |
| `particles.physics.collision.ground_height_m` | number | 是 | `0` | 地面文档 Y 高度（米），`-1000…1000` |
| `particles.physics.collision.collide_rigid_bodies` | boolean | 是 | `true` | 单向碰撞场景可见刚体（优先读取 `rigid_body` 归档位姿） |
| `particles.physics.collision.response` | `"bounce"` \| `"stick"` \| `"die"` | 是 | `"bounce"` | 碰撞响应 |
| `particles.physics.collision.bounce` | number | 是 | `0.35` | 法向恢复系数，`0…1` |
| `particles.physics.collision.friction` | number | 是 | `0.4` | 切向摩擦衰减，`0…1` |
| `particles.render.kind` | `"billboard"` \| `"mesh"` | 是 | `"billboard"` | 渲染载体（`"mesh"` 详见 `data: 粒子实体模型实例`） |
| `particles.render.size_m` | number | 是 | `0.03` | 基准粒径（米），`0.001…10` |
| `particles.render.size_randomness` | number | 是 | `0.4` | 粒径随机比例，`0…0.95` |
| `particles.render.scale_start` | number | 是 | `1` | 出生尺寸倍率，`0…4` |
| `particles.render.scale_end` | number | 是 | `1` | 寿终尺寸倍率，`0…4` |
| `particles.render.spin_deg_per_s` | number | 是 | `0` | 自转角速度（度/秒），`0…1440` |
| `particles.render.random_rotation` | boolean | 是 | `true` | 随机初始旋转 |
| `particles.render.shape` | `"disc"` \| `"soft_glow"` \| `"flake"` \| `"streak"` | `kind="billboard"` 时 | `"disc"` | `[外观]` 程序化 SDF 形状；`mesh` 不得出现 |
| `particles.render.blend` | `"alpha"` \| `"additive"` | `kind="billboard"` 时 | `"alpha"` | `[外观]` 混合方式 |
| `particles.render.color` | `#rrggbb` | `kind="billboard"` 时 | `"#ffffff"` | `[外观]` 出生颜色 |
| `particles.render.color_end` | `#rrggbb` | `kind="billboard"` 时 | `"#ffffff"` | `[外观]` 寿终颜色 |
| `particles.render.opacity` | number | `kind="billboard"` 时 | `0.8` | `[外观]` 峰值不透明度，`0…1` |
| `particles.render.fade_in` | number | `kind="billboard"` 时 | `0.1` | `[外观]` 淡入比例，`0…0.5` |
| `particles.render.fade_out` | number | `kind="billboard"` 时 | `0.3` | `[外观]` 淡出比例，`0…1` |
| `particles.render.emissive_intensity` | number | `kind="billboard"` 时 | `0` | `[外观]` 自发光强度，`0…50` |
| `particles.render.velocity_stretch` | number | `kind="billboard"` 时 | `0` | `[外观]` 快门拉伸秒数，`0…0.5` |

- **关键帧通道扩展**：`channels.json` 新增 `{ "path": "particles.time.freeze_time_s", "unit": "content", "camera_only": false, "sample": "number" }`（仅限 `kind = "particles"` 物件）。

### 访问模式与保证
- **物理指纹与渲染指纹分离**：`particles:<id>` 的服务端权威 `sim_input_fingerprint` **仅计入**发射、时间、物理、碰撞、粒子尺寸/自转及发射器与祖先分组变换/动画（以及单向上游刚体指纹），**明确排除所有 `[外观]` 字段**，改粒子颜色/混合/发光绝不令缓存变 `stale`；渲染指纹则计入全部可见外观字段与 `simulation_frame_state`（`billboard` 仅在 `pass = "lit"` 计入，`clay` / `line` 剔除）。
- **保证方区分**：参数范围、场景通用对象约束与预设展开由应用层保证；事务原子性与账号隔离由数据库保证。

### 生命周期与演进
- 随场景修订演进，无需新建表；前后端同版本发布。

### 表达与样例自查
代表性场景粒子物件（`dust@1` 展开后）：
```json
{
  "id": "sobj_P9tK2mX7vQ4nL8wR1zY5c",
  "kind": "particles",
  "name": "窗前悬浮灰尘",
  "parent_id": null,
  "order": 5,
  "transform": {"position": [0, 1.6, -1.2], "rotation": [0, 0, 0, 1], "scale": [3, 2.5, 3]},
  "visible": true,
  "locked": false,
  "particles": {
    "preset": "dust@1",
    "seed": 42,
    "count": 1200,
    "lifetime_s": 8,
    "lifetime_randomness": 0.3,
    "time": {"mode": "timeline", "cache_mode": "auto", "emission": "stream", "burst_duration_s": 0, "start_frame": 0, "end_frame": null, "warmup_s": 8, "time_scale": 1, "freeze_time_s": 0},
    "emitter": {"mode": "shape", "shape": "box", "volume_fill": 1, "cone_angle_deg": 25, "direction": [0, 1, 0], "spread_deg": 180, "speed": 0.04, "normal_speed": 0, "speed_randomness": 0.6, "inherit_velocity": 0.5},
    "physics": {"gravity_scale": 0, "drag": 1.2, "wind": [0.03, 0.01, 0], "turbulence": 0.18, "turbulence_scale_m": 0.9, "vortex": 0, "use_scene_force_fields": true, "collision": {"ground": false, "ground_height_m": 0, "collide_rigid_bodies": true, "response": "bounce", "bounce": 0.3, "friction": 0.4}},
    "render": {"kind": "billboard", "size_m": 0.008, "size_randomness": 0.55, "scale_start": 0.8, "scale_end": 0.8, "spin_deg_per_s": 0, "random_rotation": true, "shape": "disc", "blend": "alpha", "color": "#f6efe2", "color_end": "#e8dfd0", "opacity": 0.55, "fade_in": 0.2, "fade_out": 0.25, "emissive_intensity": 0, "velocity_stretch": 0}
  }
}
```

## data: ADD 内置粒子预设目录

### 用途与存储角色
- **用途**：定义平台 8 大内置粒子预设的唯一参数源、中文标题、分类、默认尺度与缩略图，供服务端展开、编辑器菜单、资产库「内置」视图及助手工具共用。
- **存储**：静态文件 `backend/internal/creativescene/particles.json`（Go `embed`）及 `builtin_thumbnails/`；`make generate` 同步 `frontend/src/creative-scene/particles.gen.json`，`make generate-check` 校验零漂移。不写数据库。
- **角色与所有权**：平台静态权威目录，由 `creativescene` 维护。

### 结构与身份
- 主键 `<name>@<version>`，已发布版本冻结，破坏性调整升 `@2`。
- **8 大内置预设清单（S2 全部交付，分薄片与实体两检查点验收）**：

| 预设 ID | 中文名 | 类别 | 默认时间与发射 | 渲染载体与核心特征 |
|---|---|---|---|---|
| `dust@1` | 灰尘悬浮 | `atmosphere` | `timeline` + `stream`（`warmup_s=8`），`box` 满体积 | `billboard/disc`，零重力微湍流，受光 + 前景柔和 Bokeh |
| `fire_sparks@1` | 火焰火花 | `atmosphere` | `timeline` + `stream`（`warmup_s=2.5`），底部 `cone` | `billboard/streak` + `additive`，负重力上浮 + 旋度湍流 + 发光衰减 + 快门拉伸 |
| `rain@1` | 下雨 | `atmosphere` | `timeline` + `stream`（`warmup_s=1.2`），高空 `plane` | `billboard/streak`，标准重力 + 雨丝拉伸 + 触地/碰刚体消亡 |
| `snow@1` | 下雪 | `atmosphere` | `timeline` + `stream`（`warmup_s=6`），高空 `box` | `billboard/flake`，低重力高阻力 + 湍流摇摆 + 近景大雪团 Bokeh |
| `light_motes@1` | 梦幻光斑 | `atmosphere` | `timeline` + `stream`（`warmup_s=6`），`sphere` | `billboard/soft_glow` + `additive`，自发光呼吸进出 + 光学散景 |
| `glass_shards@1` | 玻璃碎片 | `burst` | `freeze`（`freeze_time_s=0.35`）+ `burst`，`sphere` 外向爆裂 | `mesh`（`builtin_shape="shard"` 4 变体）+ `principled@1` 物理折射玻璃 |
| `petals@1` | 花瓣飘落 | `organic` | `timeline` + `stream`（`warmup_s=5`），`box` | `mesh`（`builtin_shape="petal"` 4 变体）+ 柔粉哑光材质 + 侧风翻滚自转 |
| `feathers@1` | 羽毛/落叶 | `organic` | `timeline` + `stream`（`warmup_s=6`），`box` | `mesh`（`builtin_shape="leaf"` 4 变体）+ 高阻力缓慢飘荡摆动 |

### 访问模式与保证
- 服务端单测与 `init()` 守卫保证每项通过 `validateParticles`；未知 `preset` 返回 400 `validation_failed`。

### 生命周期与演进
- 新增预设仅追加 JSON 与缩略图并运行 `make generate`，无需数据库迁移。

### 表达与样例自查
目录项节选（`rain@1`）：
```json
{
  "id": "rain@1",
  "label": "下雨",
  "category": "atmosphere",
  "summary": "高空落下的连续快门雨丝，默认触地或碰刚体消亡，可配合雨伞或屋檐网格遮雨",
  "default_scale": [6, 1, 6],
  "default_y_m": 4.5,
  "particles": {
    "preset": "rain@1",
    "seed": 1,
    "count": 3500,
    "lifetime_s": 1.2,
    "lifetime_randomness": 0.15,
    "time": {"mode": "timeline", "cache_mode": "auto", "emission": "stream", "burst_duration_s": 0, "start_frame": 0, "end_frame": null, "warmup_s": 1.2, "time_scale": 1, "freeze_time_s": 0},
    "emitter": {"mode": "shape", "shape": "plane", "volume_fill": 1, "cone_angle_deg": 0, "direction": [0, -1, 0], "spread_deg": 2, "speed": 8.5, "normal_speed": 0, "speed_randomness": 0.15, "inherit_velocity": 0},
    "physics": {"gravity_scale": 1, "drag": 0.2, "wind": [0.4, 0, 0], "turbulence": 0.1, "turbulence_scale_m": 2, "vortex": 0, "use_scene_force_fields": true, "collision": {"ground": true, "ground_height_m": 0, "collide_rigid_bodies": true, "response": "die", "bounce": 0.1, "friction": 0.5}},
    "render": {"kind": "billboard", "size_m": 0.004, "size_randomness": 0.3, "scale_start": 1, "scale_end": 1, "spin_deg_per_s": 0, "random_rotation": false, "shape": "streak", "blend": "alpha", "color": "#d8e4f0", "color_end": "#d8e4f0", "opacity": 0.42, "fade_in": 0.05, "fade_out": 0.1, "emissive_intensity": 0, "velocity_stretch": 0.025}
  }
}
```

## data: ADD 粒子实体模型实例

### 用途与存储角色
- **用途**：定义 `particles.render.kind = "mesh"` 的 3D 实体粒子渲染配置，支持内置三维几何族及引用个人资产库或内置模型库的任意 3D 模型（含多材质槽）批量实例化。
- **存储与所有权**：位于场景快照 `objects[].particles.render`，归 `creativescene` 管理；引用模型与贴图修订随快照全量收集入 `creative_document_content_refs`。

### 结构与身份
当 `particles.render.kind = "mesh"` 时：
- 自定义模型的 `count × manifest.triangles` 用无溢出算术计入压力报告。200 万面用于比较实例化与分批，不得因此返回 413 或替换低模。禁止传入 `billboard` 专属字段。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束（标 `[外观]` 者不入物理指纹） |
|---|---|---|---|---|
| `render.mesh_source` | `CreativeSceneParticleMeshSource` | 是 | `{"builtin_shape": "shard"}` | 二选一：恰好含 `builtin_shape` 或 `model` 之一 |
| `render.mesh_source.builtin_shape` | `"shard"` \| `"petal"` \| `"leaf"` | 二选一 | — | 内置三维几何族，渲染端生成 4 变体，有效槽 `"main"` |
| `render.mesh_source.model` | `{content_revision_id}` 或 `{builtin}` | 二选一 | — | 引用本账号 `ready` 且可展示的 `model` 修订或内置模型 ID（蒙皮模型按静止姿势几何实例化） |
| `render.material_slots` | `CreativeSceneMaterialSlots` | 是 | `{}` | `[外观]` 多材质槽分配与贴图校验同 `objects[].material_slots` |
| `render.cast_shadow` | boolean | 是 | `true` | `[外观]` 投射阴影开关 |
| `render.show_in_clay` | boolean | 是 | `true` | `[外观]` 是否在 `clay` 中绘制 |
| `render.show_in_line` | boolean | 是 | `false` | `[外观]` 是否参与 `line` 边缘检测 |

### 访问模式与保证
- **引用与指纹**：自定义模型与贴图修订全量收集进 `creative_document_content_refs`（图片计入单场景 64 张去重上限），并在 `GET /documents/{id}` 的 `models`/`images` 字典返回摘要；`material_slots`、`cast_shadow`、`show_in_clay`、`show_in_line` 不入物理指纹、仅入对应通道渲染指纹。
- **保证方区分**：面数乘积的安全计算与互斥字段由应用层保证；引用持有与账号隔离由数据库保证。

### 生命周期与演进
- S2 同批上线，无需迁移。

### 表达与样例自查
引用个人飞剑模型的渲染配置：
```json
{
  "kind": "mesh",
  "size_m": 1.1,
  "size_randomness": 0.1,
  "scale_start": 1,
  "scale_end": 1,
  "spin_deg_per_s": 0,
  "random_rotation": false,
  "mesh_source": {"model": {"content_revision_id": "ccrv_4d5e6f70-8192-4a3b-9c0d-1e2f3a4b5c6d"}},
  "material_slots": {},
  "cast_shadow": true,
  "show_in_clay": true,
  "show_in_line": true
}
```

## api: ADD 场景粒子命令与读写

### 用途与调用
- **用途**：扩展场景读写与文档命令接口（`GET /api/v1/creative/documents/{id}`、`POST /api/v1/creative/documents/{id}/commands`）、`bake_simulation` 及助手 `edit_scene` / `read_scene`，支持增改读 `kind = "particles"` 物件及经 `animation` 补丁编辑 `particles.time.freeze_time_s` 关键帧。
- **消费者**：3D 编辑器、后台渲染端 `SceneExecutor`、内置助手 `creativeagent`、外部 MCP 助手 `creativemcp`（C2 后）。
- **调用与权限**：沿用公共命令封套 `{operation_id, client_created_at, payload: {expected, operations}}`、鉴权、账号隔离与幂等规则。

### 请求与成功响应字段扩展
1. **`add_objects` 操作**：`objects[].kind` 新增 `"particles"`，必传 `particles`（类型 `CreativeSceneParticlesPatch`，允许 `{preset: "rain@1"}` 或 `{}`）；禁传其他物件专有字段与 `physics`。涉及单元：`objects`、`object:<id>`、`object:<id>:content`。
2. **`update_objects` 操作**：`updates[].particles` 可选（嵌套深度按键合并，切非 null `preset` 先重置底板再合并显式叶子键；`preset: null` 仅清预设标记）；关键帧沿用既有 `updates[].animation.{clear, delete, set}` 补丁支持 `"particles.time.freeze_time_s"` 通道（`value` 为 `0…60` 有限浮点数，`interp` 允许 `"linear"` | `"constant"`）。涉及单元：`object:<id>:content`。
3. **模拟缓存联动**：`commit_simulation_cache` 与 `bake_simulation` 支持 `domain_key = "particles:<object_id>"`（`requires_webgpu_compute = false`；薄片预设在 `CompactSimulationSummary` 中固定返回 `recommended_mode = "lit"`）。
4. **读取与助手扩展**：`GET /documents/{id}` 返回展开后的 `particles`、关联 `models`/`images` 摘要与 `simulation_status["particles:<id>"]`；`edit_scene` 暴露 8 大内置预设 ID 与适用场景。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 非 `particles` 传 `particles` 或缺失；未知 `preset`；数值越界或零向量；混写 `billboard`/`mesh` 字段；非粒子写 `particles.time.freeze_time_s` 通道 | 按 `details.field` 修正 |
| 400 | `creative_model_unavailable` | `mesh_source.model` 自定义模型不可用或跨账号 | 重选模型 |
| 400 | `creative_image_unavailable` | `render.material_slots` 贴图不可展示 | 更换贴图 |
| 413 | `creative_size_limit` | 通用物件、快照或去重图片引用数超过协议限制 | 列出具体约束，不得因设备较慢而拒绝 |
| 404 / 409 | `not_found` / `creative_document_conflict` 等 | 沿用公共规则 | 重读最新修订后重试 |

### 交互规则
- **原子性与幂等**：整批 `payload.operations[]` 单事务原子生效，沿用 `Idempotency-Key` 重放。

### 调用示例
新建下雨粒子（严格对齐现行 OpenAPI `payload.expected` 与 `payload.operations`）：
```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 2f4a6c8e-1b3d-4e5f-9a7c-0d2e4f6a8b1c
Content-Type: application/json
```
```json
{
  "operation_id": "2f4a6c8e-1b3d-4e5f-9a7c-0d2e4f6a8b1c",
  "client_created_at": "2026-12-04T12:10:00Z",
  "payload": {
    "expected": {"objects": "3"},
    "operations": [
      {
        "op": "add_objects",
        "objects": [
          {
            "id": "sobj_R8nK3pL9mQ2xV6wT4zB1y",
            "kind": "particles",
            "name": "夜雨",
            "parent_id": null,
            "order": 3,
            "transform": {"position": [0, 4.5, 0], "rotation": [0, 0, 0, 1], "scale": [8, 1, 8]},
            "visible": true,
            "locked": false,
            "particles": {
              "preset": "rain@1",
              "count": 5000,
              "physics": {"wind": [1.2, 0, 0.4]}
            }
          }
        ]
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "revision": "4",
  "changed_units": ["objects", "object:sobj_R8nK3pL9mQ2xV6wT4zB1y", "object:sobj_R8nK3pL9mQ2xV6wT4zB1y:content"],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```
失败响应（400，未知预设）：
```json
{
  "error": {
    "code": "validation_failed",
    "message": "未知的粒子预设 rain@99",
    "details": {"field": "operations[0].objects[0].particles.preset"}
  }
}
```

### 兼容与变更
- 向后兼容扩展 OpenAPI schema；运行 `make generate` 同步两端类型。

## data: ADD 粒子表面发射与网格碰撞

### 用途与存储角色
- **用途**：扩展 `data: 粒子物件` 的 `particles.emitter` 与 `particles.physics.collision`，支持从场景内指定几何物件（含关键帧动画中的蒙皮角色与隐藏发射面）的表面按三角形面积均匀发射粒子，以及对场景网格（含单层薄伞等开放曲面）通过 `three-mesh-bvh` 做双面三角形连续线段（CCD）碰撞。
- **存储与所有权**：位于场景快照 `objects[].particles`，由 `creativescene` 校验并计入物理输入指纹与渲染指纹。

### 结构与身份

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `emitter.mode` | 枚举增加 `"surface"` | 是 | `"shape"` | `"surface"` 从 `source_object_id` 指向物件在当前子步求值后的表面三角形按文档空间面积均匀采样出生位置与外法线；粒子物件自身 `transform` 仅保留大纲入口 |
| `emitter.source_object_id` | string | 是 | `""` | 目标场景物件 ID 或空串；`mode = "surface"` 新写入时必非空且指向存在的 `primitive` 或 `model_instance` |
| `emitter.surface_offset_m` | number | 是 | `0.005` | 沿采样点外法线初始偏移（米），`-1…1` |
| `physics.collision.object_ids` | `string[]` | 是 | `[]` | 参与 `three-mesh-bvh` 双面三角形 CCD 碰撞的场景物件 ID 数组，去重，8 项为测试规模，跨批取全局最早命中并同时命中时按稳定 ID 排序（见 `design.md` U4）；新写入项须指向存在的 `primitive` 或 `model_instance`，重复返回 400 |

### 访问模式与保证
- **软引用韧性**：仅在写入新 ID 时要求目标存在；目标被 `remove_objects` 删除时不拒绝删除、不改写粒子内容单元；模拟端检测到目标缺失时表面发射回退至 `emitter.shape` 并在属性栏提示、碰撞体列表忽略失效 ID；后续编辑其他参数不因历史悬空引用受阻；同时目标删除或改动立即改变服务端 `sim_input_fingerprint` 令已有缓存进入 `stale`。
- **可见性与动画期蒙皮显式求值**：
  - 表面发射源即使 `visible = false` 仍照常读取其求值几何（支持隐藏辅助发射面）；网格碰撞体仅在其当前帧 `visible = true` 时生效（隐藏雨伞不挡雨）；
  - 当目标为蒙皮 `model_instance` 时，**严禁直接读取交互视口播放期冻结的 `SkinnedModel userData.posed`**，必须调用共享纯函数 `rig/skin.ts` 按当前子步的骨骼姿态与祖先变换显式 CPU 蒙皮求值。
- **指纹完备性**：服务端权威 `sim_input_fingerprint` 与渲染指纹均计入有效 `source_object_id`（含隐藏发射源）与 `collision.object_ids` 目标物件及其**全部祖先 `group`** 的变换、几何修订与骨骼关键帧通道。
- **保证方区分**：软引用存在性、上限与指纹由应用层保证；文档修订原子性由数据库保证。

### 生命周期与演进
- 旧快照缺失字段自动补 `""`、`0.005`、`[]`，无需迁移、存量指纹不变。

### 表达与样例自查
长剑表面冒火花并在桌面反弹片段：
```json
{
  "emitter": {
    "mode": "surface",
    "shape": "box",
    "source_object_id": "sobj_S2w9dK4mP7qL1xR6vN3tF",
    "surface_offset_m": 0.005,
    "volume_fill": 1,
    "cone_angle_deg": 25,
    "direction": [0, 1, 0],
    "spread_deg": 35,
    "speed": 0.4,
    "normal_speed": 0.8,
    "speed_randomness": 0.5,
    "inherit_velocity": 0.7
  },
  "physics": {
    "gravity_scale": -0.2,
    "drag": 0.9,
    "wind": [0, 0, 0],
    "turbulence": 2.8,
    "turbulence_scale_m": 0.6,
    "vortex": 0,
    "use_scene_force_fields": true,
    "collision": {
      "ground": true,
      "ground_height_m": 0,
      "collide_rigid_bodies": true,
      "object_ids": ["sobj_T8b3mW6nQ9pX2vK5rL4jC"],
      "response": "bounce",
      "bounce": 0.45,
      "friction": 0.3
    }
  }
}
```

## architecture: ADD 粒子资产与表面耦合

### 职责与边界
- **前端粒子表面与碰撞子系统（`frontend/src/creative-scene/particles/`）**：
  - 复用 `rig/skin.ts` 纯函数对静态与动画蒙皮网格按子步显式 CPU 蒙皮求值并构建文档空间面积 CDF 采样器；
  - 复用 `three-mesh-bvh@0.9.15` 实现双面三角形连续线段（CCD）碰撞器，直接支持单层薄伞等开放薄壳网格，并接入 S1a 统一 `SIMC` 缓存构建器。
- **服务端粒子资产与引用保护（严格遵守既有单向包依赖）**：
  - `backend/internal/creativescene`：承接「场景粒子存入资产库」用例（对齐现行 `creativescene/library.go` 的 `SaveMaterialToLibrary` 模式：由 `creativescene` 读场景、验权限、剥离场景局部软引用，再调用 `creativelibrary` 查重与入库，**绝不引入 `creativelibrary → creativescene` 导入环**）；
  - `backend/internal/creativecontent`：新增 `kind = 'particle'` 不可变内容修订，提供专用事务写入口 `WriteParticleAndRetain`，同事务写入 `creative_content_revision_refs`（持有自定义模型 `role = 'model'` 与贴图 `role = 'texture'`）；
  - `backend/internal/creativelibrary`：提供 `particle` 查重/建资产存储能力、资产库「粒子」分类下的「我的 / 内置」双来源视图与检索索引；
  - `backend/internal/creativemedia/gc.go`：将 `'particle'` 加入 `unheldMediaRevision` 白名单，确保彻底删除粒子资产后可回收失去持有方的孤儿模型与贴图。
- **依赖方向**：`httpapi` / `creativemcp` → `creativeagent` → `creativescene` → `creativelibrary` / `creativestaging` / `creativecontent` / `creativemedia` → `platform/store`。

### 关键数据流
- **存入资产库与跨场景复用**：编辑器用共享离屏设备按标准预览盒取景渲染 `256 × 256` PNG 缩略图并暂存上传 → `POST /api/v1/creative/assets/from-scene-particle` → `creativescene` 校验 `expected_object_rev`、剥离场景局部发射源/碰撞物件 ID、调用 `creativelibrary` 查重或 `WriteParticleAndRetain` 建资产并登记 `role = 'model' | 'texture'` 引用 → 放入其他场景时按配置复制写入 `add_objects`，与来源资产解耦。

### 长期约束
- 粒子资产载荷严禁依赖特定场景文档 ID 或场景物件 ID；
- 迁移扩展 `creative_content_revision_refs.role` 时**必须在现行枚举上追加**（保留 `'character'`），并通过「删除来源场景后粒子资产模型/贴图仍可读、角色卡写入正常、彻底删除粒子资产后孤儿资源被 GC 回收」守卫测试。

## data: ADD 粒子资产

### 用途与存储角色
- **用途**：将调好的粒子配置（含引用自定义 3D 模型与材质槽贴图）保存为个人资产库资产（`kind = "particle"`），支持分组、标签、收藏、搜索与跨场景复制复用，与 8 大内置预设并列展示。
- **存储与迁移**：PostgreSQL。
  - 扩展 `creative_contents.kind` 与 `creative_assets.kind` CHECK 约束新增 `'particle'`；
  - **在现行 `0082` 约束基础上追加** `creative_content_revision_refs.role` CHECK 为 **`IN ('texture', 'character', 'model')`**（严禁丢弃既有的 `'character'` 角色）；
  - 将 `'particle'` 加入 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单；
  - 每份个人粒子资产指向一条不可变 `particle` 内容修订。内置预设不写数据库表。
- **角色与所有权**：`particle` 修订为权威主数据，`creative_assets` 为资产库入口，`creative_content_revision_refs` 为同事务持有索引；仅由 `creativescene` 的存入用例调用 `creativecontent.WriteParticleAndRetain` 写入，通用画布/上传采纳入口拒绝 `particle`。

### 结构与身份
- 内容 ID `ccnt_…`、修订 ID `ccrv_…`、资产 ID `ccas_…` 沿用全局规则；`creative_content_objects` 绑定必填 `role = 'thumbnail'` 的 `256 × 256` PNG 缩略图。
- 修订载荷（`creative_content_revisions.payload`，`schema_version = 1`）：

| 路径 | 类型与表示 | 必须存在 | 约束与归一化规则 |
|---|---|---|---|
| `particle.config` | `CreativeSceneParticles` | 是 | 完整展开的粒子配置，但强制剥离场景局部软引用：原 `emitter.mode = "surface"` 重置为 `"shape"`，且 `emitter.source_object_id = ""`、`physics.collision.object_ids = []` |
| `particle.source` | `{document_id, object_id, revision}` | 是 | 溯源元数据，不作外键或持有引用；原场景删除后照常保留 |

- **`creative_content_revision_refs` 登记规则**：自定义模型修订写 `role = 'model'`；去重贴图图片修订写 `role = 'texture'`。

### 访问模式与保证
- **原子写入、查重与 GC**：单事务校验自定义模型与贴图可用性 → 按规范化 `particle.config` 在本账号未删 `particle` 资产中查重（`source` 不参与比较）：命中则复用资产并追加分组/标签，未命中则新建修订、持有行与资产行。删除来源场景不影响粒子资产对其模型/贴图的持有；彻底删除粒子资产后，`particle` 修订失去持有方并级联清 `creative_content_revision_refs`，随后由媒体 GC 回收孤儿模型与贴图。
- **助手可读性**：`search_assets` 与 `read_asset` 支持 `kind:particle` 与内置 `builtin_id`；`edit_scene` 沿用单层持有放宽规则（已撤销外发/展示授权的内容优先拒绝）。
- **放置边界**：粒子资产只能放入 3D 场景，不能作为独立 2D 画布节点放置。
- **保证方区分**：数据库保证三处 CHECK、唯一约束与引用级联；应用层保证规范化查重、局部引用剥离与权限/可展示性校验。

### 生命周期与演进
- 迁移仅追加枚举值，无存量回填；已有 `'particle'` 或 `'model'` 行时拒绝 down 回滚，执行前向修复。

### 表达与样例自查
`particle` 内容修订载荷示例：
```json
{
  "particle": {
    "config": {
      "preset": "glass_shards@1",
      "seed": 7,
      "count": 280,
      "lifetime_s": 2,
      "lifetime_randomness": 0.1,
      "time": {"mode": "freeze", "cache_mode": "auto", "emission": "burst", "burst_duration_s": 0.02, "start_frame": 0, "end_frame": null, "warmup_s": 0, "time_scale": 1, "freeze_time_s": 0.38},
      "emitter": {"mode": "shape", "shape": "sphere", "source_object_id": "", "surface_offset_m": 0.005, "volume_fill": 0.3, "cone_angle_deg": 25, "direction": [0, 1, 0], "spread_deg": 180, "speed": 1.2, "normal_speed": 5.5, "speed_randomness": 0.45, "inherit_velocity": 0.5},
      "physics": {"gravity_scale": 1, "drag": 0.3, "wind": [0, 0, 0], "turbulence": 0.4, "turbulence_scale_m": 1, "vortex": 0, "use_scene_force_fields": true, "collision": {"ground": true, "ground_height_m": 0, "collide_rigid_bodies": true, "object_ids": [], "response": "bounce", "bounce": 0.5, "friction": 0.25}},
      "render": {
        "kind": "mesh",
        "size_m": 0.09,
        "size_randomness": 0.6,
        "scale_start": 1,
        "scale_end": 1,
        "spin_deg_per_s": 540,
        "random_rotation": true,
        "mesh_source": {"builtin_shape": "shard"},
        "material_slots": {"main": {"preset": "principled@1", "params": {"color": "#eef6ff", "roughness": 0.04, "metalness": 0, "transmission": 0.96, "ior": 1.52}}},
        "cast_shadow": false,
        "show_in_clay": true,
        "show_in_line": false
      }
    },
    "source": {
      "document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10",
      "object_id": "sobj_G5s8hR2dK9mP4xL1vQ7nW",
      "revision": 12
    }
  }
}
```

## api: ADD 粒子存入资产库

### 用途与调用
- **用途**：将 3D 场景中指定 `kind = "particles"` 物件复制保存为个人资产库粒子资产（自动剥离场景局部软引用，见 `data: 粒子资产`）。
- **消费者**：3D 编辑器粒子面板「存为粒子资产」动作；助手库整理工具。
- **调用**：`POST /api/v1/creative/assets/from-scene-particle`，必填请求头 `Idempotency-Key`（UUID，与 `operation_id` 相同），外层沿用 `{operation_id, client_created_at, payload}`。
- **权限**：Bearer / OAuth 鉴权；场景归属当前账号且具创意空间写权限（同 `/api/v1/creative/assets/from-scene-material`）。
- **副作用边界**：只读场景文档（不修改场景、不递增场景修订号）；原子写入 `particle` 修订、引用关系与资产库并递增 `library_revision`。

### 请求
`payload` 字段定义：

| 字段 | 类型 | 必传 | null / 缺省 | 说明与约束 |
|---|---|---|---|---|
| `document_id` | string | 是 | 不可为 null | 来源场景文档 ID（`cwdoc_…`） |
| `object_id` | string | 是 | 不可为 null | 场景中 `kind = "particles"` 的对象 ID（`sobj_…`） |
| `expected_object_rev` | `CreativeRevision`（十进制字符串） | 是 | 不可为 null | 对象内容单元 `object:<id>:content` 的当前修订号 |
| `thumbnail_upload_id` | string | 是 | 不可为 null | 暂存上传的 `256 × 256` PNG 缩略图上传 ID（`ccup_…`，`declared_kind = "image"`）；新建修订时消费，命中查重复用时不消费 |
| `target` | `CreativeUploadAssetTarget` | 是 | 不可为 null | `title` 必填（1–200 码点），`description`（≤ 1000 码点）、`group_ids`、`tag_ids`、`new_tags`、`is_favorite` 可选 |

### 成功响应
复用 `CreativeAssetCreateResult`：
- **201 Created**：新建 `particle` 内容修订和资产，`reused = false`；
- **200 OK**：命中本账号未删个人资产，`reused = true`，仅追加分组/标签。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 目标物件非 `"particles"`；`target` 参数非法；缩略图非合规 `256 × 256` PNG | 修正请求参数 |
| 400 | `creative_model_unavailable` | 引用自定义模型修订不可用；`details.content_revision_id` 指出修订 | 更换模型后再存 |
| 400 | `creative_image_unavailable` | 材质槽贴图不可展示；`details.field` 与 `details.content_revision_id` 指出贴图 | 更换贴图后再存 |
| 404 | `not_found` | 场景、物件、分组或标签不存在或跨账号 | 重读场景或分组 |
| 409 | `creative_document_conflict` | `expected_object_rev` 与当前 `object:<id>:content` 修订不一致 | 重读最新场景确认后重试 |
| 409 | `creative_state_conflict` | 来源场景在回收站中 | 先恢复场景 |
| 409 | `creative_upload_unavailable` | 新建修订时 `thumbnail_upload_id` 不可用/未就绪/已过期/已消费 | 重传缩略图并用新 `operation_id` 重试 |
| 409 | `idempotency_conflict` | 同一 `Idempotency-Key` 载荷不一致 | 生成新幂等键 |

### 交互规则
- **原子性与幂等**：校验、写修订、写持有关系、建资产与消费缩略图单事务原子完成；同 `Idempotency-Key` 与载荷重放首次 201/200。
- **资产库列表与详情扩展**：`kind` 筛选枚举、`CreativeLibraryAsset.kind`、`CreativeAssetFacets.kinds` 新增 `"particle"`；`GET /api/v1/creative/assets/{id}` 在 `kind = "particle"` 时于 `particle` 字段返回完整 `particle.config`。

### 调用示例
请求：
```http
POST /api/v1/creative/assets/from-scene-particle
Authorization: Bearer <token>
Idempotency-Key: 9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d
Content-Type: application/json
```
```json
{
  "operation_id": "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "client_created_at": "2026-12-04T12:15:00Z",
  "payload": {
    "document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10",
    "object_id": "sobj_G5s8hR2dK9mP4xL1vQ7nW",
    "expected_object_rev": "5",
    "thumbnail_upload_id": "ccup_3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b",
    "target": {
      "title": "定格爆裂冰晶玻璃",
      "description": "0.38s 子弹时间爆裂玻璃碎片，高透折射",
      "new_tags": ["破碎", "玻璃"]
    }
  }
}
```
201 响应：
```json
{
  "asset_id": "ccas_5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c",
  "revision": "1",
  "content_revision_id": "ccrv_6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d",
  "library_revision": "312",
  "tag_mapping": {"破碎": "cctg_1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", "玻璃": "cctg_2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e"},
  "reused": false,
  "title": "定格爆裂冰晶玻璃",
  "description": "0.38s 子弹时间爆裂玻璃碎片，高透折射"
}
```
409 冲突响应：
```json
{
  "error": {
    "code": "creative_document_conflict",
    "message": "文档已被修改",
    "details": {
      "conflicts": [
        {"unit": "object:sobj_G5s8hR2dK9mP4xL1vQ7nW:content", "expected_rev": "5", "current_rev": "7"}
      ]
    }
  }
}
```

### 兼容与变更
- 新增独立端点，不影响既有模型与材质资产存入接口；资产 `kind` 新增 `"particle"`，前后端同版本上线。

## patterns: ADD WebGPU连续介质求解与缓存回放

- **约定**：
  - **求解端实际试跑准入（WebGPU 专属）、回放端双后端离线独立**：
    - 移植自 MIT 协议 `threejs-particle-fluids` 的 XPBD 连续介质求解器全部使用 `three/tsl` 与 `ComputeNode` 编写，严格遵守 `patterns: 场景着色写法`（禁手写 WGSL/GLSL，显存释放走统一 `release()`）。
    - `render/gpu.ts` 设备申请须探测并按 adapter 上限申请 `maxComputeInvocationsPerWorkgroup`、`maxComputeWorkgroupSizeX` 以及 **`maxStorageBuffersPerShaderStage`（上游内核需 ≥ 10）**，且连续介质求解准入不能仅凭 limits 字段判断，必须在所获设备上通过**代表性计算内核编译与单次 dispatch 试跑探针**（仅验证正确运行和硬能力，帧时只作压力提示，S4 验证不同批次，见 `design.md` U5）。
    - **归档回放与求解器彻底解耦**：任意已归档的布料、柔体、液体与烟雾缓存，在**完全关闭求解器**与清空本地缓存的条件下，必须在 WebGPU 与 WebGL2 上均能冷启动随机解帧、重构准确几何并导出（WebGL2 光照沿用其既有 Workbench 光栅管线，不承诺 WebGPU 专属世界空间追踪）。 仅创作者选定兼容光栅目标时可按此路径交付，不自动替代请求的追踪效果。
  - **文档空间求解与碰撞代理分级**：
    - 全部 XPBD 粒子与约束在文档空间（Y-up）运行，顺序无关并行修正经定点数 `atomicAdd` 累加器执行并向 `CompactSimulationSummary.warnings` 报告溢出；
    - 网格碰撞按几何拓扑分级：封闭/厚壁体积使用 `three-mesh-bvh@0.9.15` 在 Web Worker 生成 HalfFloat `Data3DTexture` 距离场（按几何指纹缓存复用）；开放单层薄壳（如雨伞、衣片）使用双面三角形接触或骨骼胶囊代理；动画蒙皮角色统一调用 `rig/skin.ts` 按子步显式 CPU 蒙皮求值。
  - **诚实渲染融合与纹理预算守卫**：
    - 不透明布料与柔体在导出及静止帧提供真实变形网格，与显示、阴影、`clay`、`line` 及 `render/trace/` BVH 几何严格重合；
    - 液体首条路径采用视口、导出、白模、线稿与 WebGL2 **同源等值面网格**，透射材质遵守现行 `SceneRenderer` 光栅透射与阴影贴图边界（不虚承诺进入不透明 BVH）；
    - 动态烟雾 3D 密度场接入本地 `render/volumes/` 并补齐**非均匀密度沿光自阴影近似**，以既有 8 体积 / 6 灯 / 12 阴影图为测试基线，验证超单批时体积排序、跨域消光与全部受选灯光贡献，Metal 每阶段仍 ≤ 16 纹理绑定（S4 穿刺核定，见 `design.md` U8）。
- **为什么**：确保硬件准入真实可靠而非纸面猜 limits；确保 WebGL2 归档回放与导出零依赖求解器；确保液体与烟雾的渲染承诺与现有 `SceneRenderer` 能力边界完全诚实一致。
- **不适用于**：硬质道具精确堆叠（用 S1a Rapier3D WASM）与离散氛围 VFX 粒子（用 S2–S3 CPU SoA）。
- **例子**：S4 穿刺与 S5 交付后补充 `frontend/src/creative-scene/simulation/xpbd/` 与 `sdfWorker.ts`。

## data: ADD 布料与柔体模拟配置

### 用途与存储角色
- **用途**：扩展 `data: 场景模拟世界与刚体配置`，在 `objects[].physics` 下新增 `cloth`（布料）与 `softbody`（柔体）摄影/物理语义配置，在 `scene.simulation` 下新增 `continuum` 共享域设置，并新增矩形布料基础体 `cloth_plane`。
- **存储与所有权**：位于场景快照 JSON，不新建表；布料/柔体预设追加在 `simulation_presets.json`（`make generate` 同步前端）。`scene.simulation.continuum` 归 `simulation` 单元，`objects[].physics.cloth`/`softbody` 归 `object:<id>:content`，归档缓存绑定归 `simulation_cache:continuum:default`（或所绑 `fluid_domain` 对应单元）。

### 结构与身份
#### 1. `scene.simulation.continuum`（默认布料/柔体共享域 `domain_key = "continuum:default"`）

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `simulation.continuum.enabled` | boolean | 是 | `true` | 布料/柔体连续介质总开关 |
| `simulation.continuum.frame_start` | integer | 是 | 继承 `default_frame_start` | 起始帧，`0…100000` |
| `simulation.continuum.frame_end` | integer | 是 | 继承 `default_frame_end` | 结束帧，`frame_start < frame_end` 且跨度 `≤ 600`（初值，待 S4 U1 标定） |
| `simulation.continuum.substeps` | integer | 是 | `4` | 每帧 XPBD 子步数，`1…12` |
| `simulation.continuum.iterations` | integer | 是 | `4` | 每子步约束迭代次数，`1…16` |
| `simulation.continuum.seed` | integer | 是 | `1` | 确定性种子，`0…2147483647` |
| `simulation.continuum.ground_collider` | boolean | 是 | `true` | 水平地面碰撞开关 |
| `simulation.continuum.ground_height_m` | number | 是 | `0` | 地面文档 Y 高度（米），`-1000…1000` |
| `simulation.continuum.collide_rigid_bodies` | boolean | 是 | `true` | 单向碰撞场景中可见的 `physics.rigid_body`（含 Kinematic） |
| `simulation.continuum.extra_collider_object_ids` | `string[]` | 是 | `[]` | 额外参与碰撞的静态或蒙皮物件 ID，去重，16 项为单批测试点，保留全量接触，软引用规则同 S3 |

#### 2. `objects[].physics.cloth`（挂载于 `primitive(cloth_plane / plane)` 或 `model_instance` 薄片）
- 同一物件 `physics` 内与 `rigid_body`、`softbody` 互斥；S4 用 16 件布料、32000 控制顶点及更大规模验证跨批约束与碰撞。
- `primitive` 新增内置矩形可细分布料 `builtin = "cloth_plane"`（`params`: `{ width_m: 0.1…20, height_m: 0.1…20, segs_x: 4…80, segs_y: 4…80 }`，默认 `2, 2, 32, 32`）。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `physics.cloth.preset` | string 或 null | 是 | `null` | 内置预设（`cloth_silk@1`、`cloth_cotton@1`、`cloth_linen@1`、`cloth_denim@1`、`cloth_leather@1`）或 `null` |
| `physics.cloth.stretch_compliance` | number | 是 | `0.0001` | 拉伸柔度，`0…1` |
| `physics.cloth.bend_compliance` | number | 是 | `0.05` | 弯曲柔度，`0…10` |
| `physics.cloth.lra_max_stretch` | number | 是 | `1.05` | 防下垂最大伸长倍率，`1.0…1.5` |
| `physics.cloth.mass_per_m2_kg` | number | 是 | `0.25` | 面密度（$\text{kg/m}^2$），`0.02…5` |
| `physics.cloth.damping` | number | 是 | `0.03` | 内部阻尼，`0…1` |
| `physics.cloth.air_drag` | number | 是 | `0.4` | 风阻系数，`0…5` |
| `physics.cloth.air_lift` | number | 是 | `0.2` | 风场升力系数，`0…5` |
| `physics.cloth.self_collision` | boolean | 是 | `true` | 自碰撞开关 |
| `physics.cloth.thickness_m` | number | 是 | `0.006` | 碰撞厚度（米），`0.001…0.05` |
| `physics.cloth.smooth_level` | integer | 是 | `1` | 表面平滑细分档位，`0…2`（具体网格重构算法按 S4 结论在实现层匹配规则网格或任意薄片拓扑） |
| `physics.cloth.pins` | `ClothPin[]` | 是 | `[]` | 钉点规则，最多 16 项：`{mode: "top_edge"\|"bottom_edge"\|"left_edge"\|"right_edge"\|"corners"\|"box_region", region_min?: [3], region_max?: [3], follow_object_id?: string\|null}` |
| `physics.cloth.use_scene_force_fields` | boolean | 是 | `true` | 是否受场景 `force_field` 驱动 |
| `physics.cloth.domain_object_id` | string 或 null | 是 | `null` | `null` 归入 `continuum:default`；S6 起可软引用一个 `fluid_domain` ID 以加入该域联合烘焙 |

#### 3. `objects[].physics.softbody`（挂载于 `primitive` 或封闭/近封闭 `model_instance`）
- 同一物件 `physics` 内与 `rigid_body`、`cloth` 互斥；S4 用 16 个柔体、24000 体素粒子及更大规模验证扭转、接触与归档。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `physics.softbody.preset` | string 或 null | 是 | `null` | 内置预设（`soft_jelly@1`、`soft_rubber@1`、`soft_pillow@1`、`soft_foam@1`）或 `null` |
| `physics.softbody.stiffness` | number | 是 | `0.65` | 软硬刚度，`0.02…1` |
| `physics.softbody.plasticity` | number | 是 | `0` | 塑性形变保留率，`0…0.5` |
| `physics.softbody.density_kg_m3` | number | 是 | `900` | 体积密度（$\text{kg/m}^3$），`50…10000` |
| `physics.softbody.damping` | number | 是 | `0.08` | 速度阻尼，`0…1` |
| `physics.softbody.friction` | number | 是 | `0.5` | 表面摩擦，`0…2` |
| `physics.softbody.detail_resolution` | integer | 是 | `10` | 沿最长包围盒轴的体素求解分辨率，`4…24`（初值，待 S4 U5 标定） |
| `physics.softbody.local_neighborhood_radius` | number | 是 | `1.5` | 局部形变邻域倍率（`0` 全局匹配），`0…4` |
| `physics.softbody.use_scene_force_fields` | boolean | 是 | `true` | 是否受场景力场驱动 |
| `physics.softbody.domain_object_id` | string 或 null | 是 | `null` | `null` 归入 `continuum:default`；S6 起可软引用 `fluid_domain` ID 参与液体浮沉耦合 |

### 访问模式与保证
- **缓存、命令与指纹**：复用 S1a/S1b 的 `set_simulation`、`update_objects`、`commit_simulation_cache`、`bake_simulation`（`requires_webgpu_compute = true`），不新增 HTTP 端点；服务端权威物理指纹覆盖上述物理字段、参与物件与祖先分组变换/动画、钉点跟随物件曲线、以及单向上游刚体/碰撞体输入，排除 `material_slots` 等外观字段。
- **保证方区分**：互斥物理组件、拓扑和索引安全与软引用由应用层保证；缓存归档与独立并发单元由数据库保证。

### 生命周期与演进
- 无新增数据库表或迁移；S4 穿刺后经 Epic 修订回填单批工作集与分段策略与柔体/薄片归档载荷编码。

### 表达与样例自查
丝绸窗帘配置片段：
```json
{
  "id": "sobj_L6c9mR2pK4vX8nQ1wT5bF",
  "kind": "primitive",
  "name": "丝绸窗帘",
  "parent_id": null,
  "order": 6,
  "transform": {"position": [-1.8, 2.4, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
  "visible": true,
  "locked": false,
  "primitive": {"builtin": "cloth_plane", "params": {"width_m": 1.6, "height_m": 2.4, "segs_x": 32, "segs_y": 48}},
  "material_slots": {"main": {"preset": "principled@1", "params": {"color": "#f4ece2", "roughness": 0.35}}},
  "physics": {
    "cloth": {
      "preset": "cloth_silk@1",
      "stretch_compliance": 0.0001,
      "bend_compliance": 0.12,
      "lra_max_stretch": 1.03,
      "mass_per_m2_kg": 0.09,
      "damping": 0.02,
      "air_drag": 0.65,
      "air_lift": 0.35,
      "self_collision": true,
      "thickness_m": 0.004,
      "smooth_level": 1,
      "pins": [{"mode": "top_edge", "follow_object_id": null}],
      "use_scene_force_fields": true,
      "domain_object_id": null
    }
  }
}
```

## architecture: ADD 连续介质布料与柔体子系统

### 职责与边界
- **WebGPU 实际准入探测（`frontend/src/creative-scene/render/gpu.ts`）**：申请 adapter 支持的 workgroup 上限与 `maxStorageBuffersPerShaderStage`（≥ 10），在初始化时通过代表性计算内核编译与 dispatch 试跑给出真实 `webgpu_compute` 能力结论，供编辑器提示与 `claim` 能力过滤使用。
- **共享 WebGPU XPBD 核（`frontend/src/creative-scene/simulation/xpbd/`）**：源码级移植 MIT `threejs-particle-fluids` 的 `ParticleSystem`、`HashGrid`、`NeighborList`、`Accumulator`、`ContactBuffer`、`PrimitiveSet`、`SDFCollider` 与 `SimLoop`，文档空间 Y-up 封装，无 React/UI 依赖。
- **分层网格碰撞器（`frontend/src/creative-scene/simulation/sdfWorker.ts`）**：封闭/厚壁网格通过 `three-mesh-bvh@0.9.15` 在 Web Worker 生成 HalfFloat 距离场；薄壳与动画蒙皮角色结合 `rig/skin.ts` CPU 蒙皮或骨骼胶囊代理处理。
- **布料与柔体求解器及离线回放器（`simulation/cloth/`、`softbody/`）**：
  - 求解端（WebGPU）按 S4 定案编码写出 `SIMC` 归档（满足关闭求解器冷启动重建扭转柔体与任意薄片）；
  - 回放端（WebGPU + WebGL2 双端独立运行，无求解器依赖）重构同帧重合的标准 PBR 网格，直入 `SceneRenderer`（Workbench、阴影、不透明 Realtime GI、`clay`、`line`）。
- **服务端扩展（`backend/internal/creativescene`）**：追加布料/柔体预设、物理指纹、渲染指纹、校验与 `edit_scene` 工具。

### 关键数据流
- **烘焙**：点击「模拟并缓存」或助手调 `bake_simulation` → 异步构建碰撞代理并加载上游刚体帧轨迹 → WebGPU XPBD 逐帧推进 → 打包 `SIMC` 走 `creative_uploads` / `creativestaging` 归档并绑定 `simulation_cache:continuum:default` → 返回紧凑诊断。
- **冷启动回放与导出**：任意设备（含关闭求解器的 WebGL2）凭媒体票据与 Range 拉取目标帧 → 重建物件局部空间变形网格与法线 → 送入 `SceneRenderer`，同一帧 `lit`/`clay`/`line`/阴影几何严格重合。

### 长期约束
- XPBD 核与具体渲染器和 UI 完全解耦，供 S6 流体/烟雾在同一粒子池中复用；
- 归档回放路径严禁隐式依赖 WebGPU Compute 管线。

## data: ADD 流体与动态烟雾模拟配置

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的 `scene.objects[]`，新增 `kind = "fluid_domain"`（液体或动态烟雾求解域）与 `kind = "fluid_source"`（初始填充体或持续喷口/热源），支持单向碰撞与显式开启的**双向联合烘焙耦合组**。
- **存储与所有权**：存于场景快照 JSON，不新建表；预设追加在 `simulation_presets.json`。物件配置归 `object:<id>:content`，缓存绑定归 `simulation_cache:continuum:<fluid_domain_object_id>`（双向联合烘焙时同步原子更新关联刚体/布料轨道的 `simulation_cache:<domain_key>` 并共享 `bake_group_id`）。

### 结构与身份
#### 1. 流体域物件 `kind = "fluid_domain"`
- 物件 ID `sobj_<21位 nanoid>`，不可作为父对象，不得携带其他物件专有载荷；`transform.scale`（局部单位 1 m 盒）定义文档空间模拟边界盒。S4 以 4 域、单域 60000 粒子、96³ 网格及更大规模验证耦合、分块与重建。
- `medium = "liquid"` 时允许携带 `material_slots`（单槽 `"main"`，默认由预设展开 `principled@1` 物理透射材质，属 `[外观]` 不入物理指纹）；`medium = "smoke"` 时不得携带 `material_slots`。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束（标 `[外观]` 者不入物理指纹） |
|---|---|---|---|---|
| `fluid_domain.medium` | `"liquid"` \| `"smoke"` | 是 | `"liquid"` | 液体或热浮力动态烟雾 |
| `fluid_domain.preset` | string 或 null | 是 | `null` | 内置预设（`fluid_water@1`、`fluid_honey@1`、`fluid_milk@1`、`fluid_coffee@1`、`fluid_liquid_metal@1`、`smoke_plume@1`、`smoke_incense@1`、`smoke_steam@1`）或 `null` |
| `fluid_domain.coupling` | `"one_way"` \| `"two_way"` | 是 | `"one_way"` | `"one_way"` 仅单向读取上游刚体/碰撞体；`"two_way"` 将本域、绑定入本域的布料/柔体与引用本域的刚体组成**联合烘焙组**，同钟双向交换冲量与力矩、共享联合指纹与 `bake_group_id` 并共同失效 |
| `fluid_domain.frame_start` | integer | 是 | 继承 `default_frame_start` | 起始帧，`0…100000` |
| `fluid_domain.frame_end` | integer | 是 | 继承 `default_frame_end` | 结束帧，`frame_start < frame_end` 且跨度 `≤ 600`（初值，待 S4 U1 标定） |
| `fluid_domain.substeps` | integer | 是 | `3` | 每帧子步数，`1…10` |
| `fluid_domain.seed` | integer | 是 | `1` | 确定性种子，`0…2147483647` |
| `fluid_domain.particle_budget` | integer | 是 | `12000` | 创作者指定的粒子预算，至少 500。不可随执行设备缩减 |
| `fluid_domain.boundary_walls` | `{neg_x, pos_x, neg_y, pos_y, neg_z, pos_z}` | 是 | 除 `pos_y: false` 外全 `true` | 六面挡板开关（出界粒子丢弃并计入诊断） |
| `fluid_domain.collide_rigid_bodies` | boolean | 是 | `true` | 是否与场景可见刚体碰撞 |
| `fluid_domain.extra_collider_object_ids` | `string[]` | 是 | `[]` | 额外碰撞体（如盛水容器/雕塑），去重，16 项为单批测试点，保留全部碰撞与边界交换，软引用规则同 S3 |
| `fluid_domain.use_scene_force_fields` | boolean | 是 | `true` | 是否叠加匹配 `medium` 的场景力场 |
| `fluid_domain.liquid` | `CreativeSceneLiquidParams` | `medium="liquid"` 时 | 按预设展开 | `medium="smoke"` 不得出现：`density_kg_m3`（`200…20000`，默认 `1000`）、`viscosity`（`0…5`，默认 `0.01`，内部黏度算法切换不暴露为业务字段）、`surface_tension`（`0…2`，默认 `0.2`）、`adhesion`（`0…2`，默认 `0.1`）、`vorticity`（`0…5`，默认 `0.5`）、`surface_resolution`（`整数 ≥ 24`，默认 `64`，96 为 S4 U7 测试点） |
| `fluid_domain.smoke` | `CreativeSceneSmokeParams` | `medium="smoke"` 时 | 按预设展开 | `medium="liquid"` 不得出现：`buoyancy`（`-10…20`，默认 `4.5`）、`cooling_rate`（`0…10`，默认 `0.8`）、`dissipation_rate`（`0…5`，默认 `0.35`）、`turbulence`（`0…10`，默认 `1.5`）、`voxel_resolution`（`整数 ≥ 16`，默认 `48`，64 为 S4 U8 测试点）、`color`（`[外观]` `#rrggbb`，默认 `"#d8dce2"`）、`density_scale`（`[外观]` `0.05…20`，默认 `2.0`）、`anisotropy`（`[外观]` `-0.9…0.9`，默认 `0.35`） |

#### 2. 流体源物件 `kind = "fluid_source"`
- 物件 ID `sobj_<21位 nanoid>`，不可作为父对象，单场景最多 **32 个**；支持经 `animation` 补丁对 `transform` 与 `fluid_source.flow_rate` 打关键帧。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 业务含义与约束 |
|---|---|---|---|---|
| `fluid_source.domain_object_id` | string | 是 | 不可为空 | 关联的 `fluid_domain` ID（写入新值校验存在，删域按软引用处理） |
| `fluid_source.mode` | `"volume_fill"` \| `"inflow"` | 是 | `"volume_fill"` | 初帧填充体积或时间线持续喷射/释烟 |
| `fluid_source.shape` | `"box"` \| `"sphere"` \| `"cylinder"` \| `"mesh_object"` | 是 | `"box"` | 源形状；`"mesh_object"` 时按 `source_object_id` 体素化填充 |
| `fluid_source.source_object_id` | string | 是 | `""` | `shape = "mesh_object"` 写入时必填且指向存在几何物件 |
| `fluid_source.initial_velocity` | `[number, number, number]` | 是 | `[0, 0, 0]` | 文档空间初速度（$\text{m/s}$），每轴 `-50…50` |
| `fluid_source.flow_rate` | number | 是 | `1` | `inflow` 流量倍率，`0…10`；支持关键帧通道 |
| `fluid_source.temperature` | number | 是 | `1` | 烟雾热源相对温度，`-5…20` |
| `fluid_source.active_start_frame` | integer 或 null | 是 | `null` | `inflow` 起始帧（`null` 跟随域 `frame_start`） |
| `fluid_source.active_end_frame` | integer 或 null | 是 | `null` | `inflow` 结束帧（`null` 跟随域 `frame_end`） |

- **关键帧通道扩展**：`channels.json` 新增 `{ "path": "fluid_source.flow_rate", "unit": "content", "camera_only": false, "sample": "number" }`（仅限 `kind = "fluid_source"`）。

### 访问模式与保证
- **单向 vs 联合烘焙失效**：`coupling = "one_way"` 时 `continuum:<fluid_domain_id>` 独立算物理指纹（排除液体 `material_slots` 与烟雾 `[外观]` 字段）；`coupling = "two_way"` 时将流体域、绑定布料/柔体与引用本域的刚体合算为一个联合指纹，修改水密度或移容器时组内全部轨道同步进入 `stale`，并在同一次 `bake_simulation` 中以相同 `bake_group_id` 原子提交。
- **渲染指纹与命令复用**：液体在 `lit`/`clay`/`line` 计入 `simulation_frame_state`（`lit` 另含 `material_slots`）；烟雾仅在 `lit` 计入；全部命令、上传与烘焙复用 S1a/S1b 既有接口（`CompactSimulationSummary` 固定返回 `recommended_mode = "lit"`）。
- **保证方区分**：介质互斥、数值安全与软引用由应用层保证；联合轨道的原子绑定与 GC 持有由数据库保证。

### 生命周期与演进
- 无新增表与迁移；S4 穿刺后经 Epic 修订回填粒子与体素分批方案与载荷编码。

### 表达与样例自查
倒水液体域与持续注水喷口片段：
```json
[
  {
    "id": "sobj_F3q7nK1mP8xV4wR9tL2cD",
    "kind": "fluid_domain",
    "name": "杯口泼水液体域",
    "parent_id": null,
    "order": 8,
    "transform": {"position": [0, 1.0, 0], "rotation": [0, 0, 0, 1], "scale": [1.2, 1.2, 1.2]},
    "visible": true,
    "locked": false,
    "material_slots": {
      "main": {"preset": "principled@1", "params": {"color": "#e8f6ff", "roughness": 0.02, "metalness": 0, "transmission": 0.98, "ior": 1.333}}
    },
    "fluid_domain": {
      "medium": "liquid",
      "preset": "fluid_water@1",
      "coupling": "two_way",
      "frame_start": 0,
      "frame_end": 120,
      "substeps": 3,
      "seed": 1,
      "particle_budget": 16000,
      "boundary_walls": {"neg_x": true, "pos_x": true, "neg_y": true, "pos_y": false, "neg_z": true, "pos_z": true},
      "collide_rigid_bodies": true,
      "extra_collider_object_ids": ["sobj_G8m2wT5nQ1pK6vL3rX9jB"],
      "use_scene_force_fields": true,
      "liquid": {
        "density_kg_m3": 1000,
        "viscosity": 0.01,
        "surface_tension": 0.25,
        "adhesion": 0.12,
        "vorticity": 0.6,
        "surface_resolution": 64
      }
    }
  },
  {
    "id": "sobj_S9k4vN2mR7qL1xW6pT3bE",
    "kind": "fluid_source",
    "name": "注水口",
    "parent_id": null,
    "order": 9,
    "transform": {"position": [-0.25, 1.45, 0], "rotation": [0, 0, 0, 1], "scale": [0.06, 0.06, 0.06]},
    "visible": true,
    "locked": false,
    "fluid_source": {
      "domain_object_id": "sobj_F3q7nK1mP8xV4wR9tL2cD",
      "mode": "inflow",
      "shape": "sphere",
      "source_object_id": "",
      "initial_velocity": [1.4, -0.8, 0],
      "flow_rate": 1.0,
      "temperature": 1.0,
      "active_start_frame": 0,
      "active_end_frame": 45
    }
  }
]
```

## architecture: ADD 流体与动态烟雾子系统

### 职责与边界
- **液体与烟雾求解模块（`frontend/src/creative-scene/simulation/fluid/`、`smoke/`）**：
  - 复用 S5 WebGPU XPBD 公共核，移植 PBF 液体求解器（含表面张力/附着力、动态边界体积与高低黏度求解）及热浮力烟雾求解器（`GasSystem` + `AirHeat` + `SmokeTracers`）；
  - 实现联合烘焙协调器：在 `coupling = "two_way"` 时按统一物理时钟同步推进 Rapier3D 浮体与 XPBD 液体/布料，交换子步冲量与力矩并产出共享 `bake_group_id` 的关联轨道归档。
- **液体同源等值面渲染管线（`frontend/src/creative-scene/simulation/fluid/isosurface.ts`）**：
  - 首条路径使用视口、导出、`clay`、`line` 与 WebGL2 **同源的封闭等值面 Mesh**（赋 `fluid_domain.material_slots.main` 物理透射 PBR 材质），遵守现行 `SceneRenderer` 透射光栅、探针反射与阴影贴图边界（透射深度与阴影代理按 S4 与 `scene-render-quality` 分工执行；仅当 S4 实测交互帧率确不足时再评估增建 `SurfaceField` 视口预览）。 非等质预览仅可在创作者选用时启用，禁止用于正式交付。
- **动态烟雾体积渲染对接（`frontend/src/creative-scene/render/volumes/`）**：
  - 在 `medium.ts` / `march.ts` 中扩展动态 3D 密度纹理采样分支并**替换均匀解析弦长 `chordThrough` 为非均匀密度沿光自阴影近似**，以既有 8 体积 / 6 直射灯 / 12 阴影图为单批基线，保留跨批消光和物理天空预曝光，并严格守住三阶段 Metal ≤ 16 纹理绑定预算。
- **服务端与助手协同（`backend/internal/creativescene`、`creativeagent`、`creativemcp`）**：
  - 扩展 `simulation_presets.json` 液体/烟雾预设、联合烘焙组指纹与原子提交逻辑，以及 `edit_scene` / `bake_simulation` 的重算范围解释与 `recommended_mode = "lit"` 视觉自检闭环。

### 关键数据流
1. **烘焙**：单向域独立烘焙；双向耦合组联合步进液体/布料/刚体 → 分别产出各轨道 `SIMC` 并经 `creative_uploads` / `creativestaging` 校验 → 在单事务内以共享 `bake_group_id` 原子写入全部关联 `simulation_cache:<domain_key>` 单元并登记引用。
2. **冷启动回放与导出**：WebGPU 与 WebGL2 在关闭求解器下均从归档解码目标帧等值面 Mesh 或稀疏 3D 烟雾密度场，经 `simulation_frame_state` 进入 `SceneRenderer` 完成确定性回放与导出。

### 长期约束
- 绝不绕过 `SceneRenderer` 维护隔离的平行灯光或曝光管线；透射液体与动态烟雾的能力边界始终与 `scene-render-quality` 保持诚实对齐；
- 动态烟雾接入 `render/volumes/` 必须带全管线纹理绑定数守卫测试，防止突破 Metal 16 纹理上限。
