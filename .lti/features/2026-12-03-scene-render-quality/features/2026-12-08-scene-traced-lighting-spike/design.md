# Change 详细设计

## 继承的设计

- **Epic**：`scene-render-quality` 批准版本 v1（2026-12-03），已绑定适用条目：`design:设计上下文`、`design:领域模型与业务规则`、`design:架构设计`、`design:技术选型`、`design:关键机制`、`design:验证与交付`、`design:未决事项`（无契约交付，三份目标契约统一留给 Q6）。
- **已验收前序子项的当前代码基线**（本穿刺直接基于 `develop` 上 Q1 + Q2 已合入状态开展，不复述上层设计）：
  - **Q1（`scene-gi-sharpness-aa`，closed）**：视口已锁定**方案 B+**（原生 DPR `prepass`/`lit`/`seen`/`aside`/`SharpTRAANode` + 1× CSS `SSGI`/`SSR`/`TemporalReproject`/`RecurrentDenoise`/`probeLight`），导出已锁定 `raw-history`（`exportWarmupFrames = 2`）且导出 RCAS 默认关闭；统一深度辅助已落于 `render/depth.ts`（`isSurfaceDepth`、`isNearerOrEqual`、`rawDepthToViewZ`）；独立相机抖动已落于 `render/jitter.ts`（`withExportJitter`）；3 个新参考场景（`grounded-objects`、`hard-surface-closeup`、`color-bleed-detail`）与 ROI 已固化于 `frontend/scripts/fixtures/scene-reference/gi-regions.json`。
  - **Q2（`scene-probe-leak-hardening`，closed）**：探针已静态锁定 `PROBE_ENCODING = 'cross'`、`PROBE_GAMMA = 3`、`PROBE_BACK_FLOOR = 0.02`、`PROBE_BIAS_SCALE = 0.5`；`realtimeGI.ts` 的 `prepass` 在 `world !== null` 时已静态附加 `UnsignedByteType` 几何面法线附件 `geomNormal`（`prepassOutputsWithGeom`），Q3/Q4/Q5 可直接复用；不可变固定参考口径已锁定为 `probeCheck(..., { bounces: 16, terminal: 'zero' })`（全场景尾差 ≤ 0.90%）；实测当前 2× 视口 `max_fragment_textures` 已达 **`16 / 16`** 上限。
- **关联研究与教训**：
  - Epic `discovery/research/gi-blur-leak-and-lumen-gap.md`、原 `2026-11-15-scene-traced-lighting/discovery/brainstorm.md`、前序穿刺范式 `2026-10-23-scene-trace-spike/design.md`；
  - `patterns: 场景着色写法`（全 TSL、`render/trace/` 唯一 WGSL 包装例外、分支外 `.toVar()`、分支内禁隐式导数、三阶段 ≤ 16 纹理）；
  - Lessons：`webgpu-16-textures-metal-only`、`webgpu-perf-warm-shader-cache`、`three-rebuild-materials-by-lights`、`tsl-gpu-readback-measure`、`webgpu-detect-shader-failure`、`tsl-loop-fn-hoisted-in-branch`、`tsl-lazy-tovar-hoisted-into-branch`、`tsl-select-bvec3-all-trap`、`epic-revise-sync-planning-root`。

本次为纯技术穿刺：不触及领域模型，不修改产品源码（`frontend/src/`、`backend/`）、契约、场景格式与依赖。

## 模块职责与协作

```mermaid
flowchart LR
  H["frontend/spike-traced-lighting.html<br/>(?track=1..5&scene=...&cold=1&reversedZ=1)"] --> M["frontend/spike/traced-lighting/main.ts<br/>场景装配 · TraceBase · ProbeVolume · 参数分发"]
  M --> T1["tracks/shadows.ts<br/>组 1: getShadow 接入 · 片元/Compute 遮罩 · 三阶段 16 纹理 · 1024-sample 参考"]
  M --> T2["tracks/finalGather.ts<br/>组 2: occludedWithin/gatherOne · 参数矩阵 · 16-bounce 固定参考 · seen+composite"]
  M --> T3["tracks/reversedZ.ts<br/>组 3: reversedDepthBuffer 全模式/WebGL2/GI 兼容性矩阵"]
  M --> T4["tracks/viewportSwitch.ts<br/>组 4: 冷/暖零重编译切换 · 原生 DPR 收敛 · 运动期半分辨率采集"]
  M --> T5["tracks/benchmarks.ts<br/>组 5: M4 Pro 参考+压力场景冷/暖帧时与 2K 导出耗时"]
  PW["frontend/spike/traced-lighting/measure.mjs<br/>串行 Playwright Metal 驱动 · 读回 JSON & 截对照图"] --> H
  PW --> OUT["discovery/research/<track>.md + summary.md + data/"]
```

- **复用但不修改 `frontend/src/`**：穿刺代码直接 `import` 现有 `render/gpu.ts`、`render/trace/*`、`render/probes/*`、`render/realtimeGI.ts`、`render/sceneRenderer.ts`、`render/giSplit.ts`、`render/depth.ts`、`render/jitter.ts`、`objects/shadowBudget.ts` 与场景夹具解析模块；凡需修改或新增的 TSL 节点（如扩展 `hit.ts` 原型、阴影遮罩 pass、Final Gather pass、Reversed-Z 补丁节点）均在 `frontend/spike/traced-lighting/` 内创建**本地原型副本或包装模块**，确保 `git diff develop -- frontend/src` 恒为空。
- **结案归档边界**：所有实验完成且结论归档后，将 `frontend/spike-traced-lighting.html` 与 `frontend/spike/traced-lighting/` 整体 `git mv` 至本子项 `discovery/research/prototype/`，附 `README.md` 说明原路径与复现方法（沿用 `scene-trace-spike` 约定）。

## 关键机制

### 1. 组 1：光追阴影接入点、三阶段 ≤ 16 纹理预算与参考误差（U6、U7）

**代码审计确定的接入机制（`three@0.186.1`）**：
- `AnalyticLightNode.js:204-246` 对全部 4 类投射阴影灯光（`DirectionalLight` / `SunDiscLightNode`、`PointLight` / `SphereLightNode`、`SpotLight` / `SizedSpotLightNode`、`RectAreaLight` / `AreaLightNode`）统一在 `setupShadow(builder)` 末尾调用 `builder.context.getShadow(this, builder)`，覆盖 `size = 0` 与有尺寸灯光。
- 在 `GILightingPass` 的派生 context 中注入 `getShadow(lightNode, builder)`：
  - 若 `builder.material.transparent || (builder.material.transmission ?? 0) > 0`（玻璃/半透明），直接返回 `lightNode.shadowColorNode`（完整保留阴影贴图与 `ShadowNode`）；
  - 若为不透明 GI 材质，通过 `lightSlotMap` 查出 `lightNode.light` 对应的 `(maskIndex ∈ {0, 1}, channel ∈ {r, g, b, a})`，返回 `lightNode.baseColorNode.mul(maskTex[maskIndex].sample(screenUV)[channel])`——**不引用 `lightNode.shadowNode`**，彻底绕过 `ShadowNode`/`PointShadowNode` 的视锥/范围裁切且让不透明材质着色器**0 阴影贴图绑定**（仅绑 1–2 张遮罩纹理）。
- **灯光通道一致性映射**：`selectShadowCasters`（`objects/shadowBudget.ts`）上限 8 张贴图预算，最多选出 **8 盏投射阴影灯**（太阳占 4 预算只占 1 通道；其余各占 1 预算 1 通道），严格装入最多 2 张 `RGBA8` / `RGBA16F` 遮罩纹理。原型中由 `collectLights(scene)`（`render/trace/collect.ts`）筛选 `castShadow === true` 的灯光按确定顺序建立 `Light -> (tableIndex, maskSlot)` 映射表，并与 `selectShadowCasters` 核对一致。

**本组验证项与判定标准**：

| 验证项 | 实验做法 | 量化指标与可行标准 |
|---|---|---|
| **1A. 接入点与 WGSL 零阴影图隔离** | 构建含 `size = 0` 点/聚光、有尺寸太阳（含超出 CSM 远距的接收面）与矩形/椭圆面光源、且同场景包含不透明 PBR + 玻璃 + 体积的场景；打印/解析不透明与玻璃材质生成的 WGSL，并检查 `ShadowNode.updateBefore` 是否在不透明-only 场景被跳过 | 不透明 GI 材质 WGSL 含 `0` 张阴影贴图、`≤ 2` 张遮罩；`size = 0` 硬边与 CSM 边界外均有正确光追阴影；玻璃与体积阴影正常 |
| **1B. 片元 vs Compute 遮罩 pass（U6）** | 同一批阴影射线（每像素每投射灯 1 条，经 `occludedWithin` 复用 `pastCuts` `clip` 重试与 `tableLight`/`areaLight` 发光面取点，起点沿 `prepass` `geomNormal` 抬起）分别用全屏片元 pass（写 MRT 1–2 张 RGBA8）与 compute pass（写 `StorageTexture`）实现 | 对比 2K 分辨率单帧 GPU 耗时、纹理/存储缓冲绑定数、奇数/分数 DPR 对齐复杂度与 `pipelineFailed`/`computeFailed` 隔离便利性 |
| **1C. Metal 三阶段 ≤ 16 纹理压测（J7）** | 构造满预算压测场景：3 张材质贴图（baseColor + normal + ORM）+ `alpha_mode: 'clip'` + 8 预算满载投射灯（测试「1 太阳 + 4 面/球/聚光」与「8 盏单图灯」两种最重组合）+ 体积 + 视口 `aside` 辅助对象；在真机 Metal WebGPU 捕获 WGSL `@binding` 计数并确认 0 校验错误、画面非黑 | **材质阶段**、**追踪阶段（阴影遮罩 + 反射 + Final Gather）**、**全屏合成阶段（含体积与 `aside`）** 各自 `max_textures ≤ 16` |
| **1D. 64 帧 vs 1024-sample 参考误差** | 在 `hard-surface-closeup`、`area-studio`、`grounded-objects` 与新增 `size = 0` 硬边夹具上，用独立 1024-sample 无偏阴影可见性参考对比 64 帧（及 16 帧 `render_view`）累积遮罩 | 输出各 ROI 平均可见性误差、整图平均差、`> 0.05` 超差像素比例、以及接触条纹消除对比图，提出 AC-3 阈值 |
| **1E. 第 2 档（仅代理层）自阴影（U7）** | 在 `hard-surface-closeup` 曲面与 `scene-stress` 高曲率几何上，将遮罩追踪层切换为 `handle.probes`（`ε = 3 mm` 代理），测试几何法线偏移 `{1e-3, 3e-3, 6e-3, adaptive(t, ε)}` 对比原始几何参考 | 给出第 2 档自阴影黑斑/漏影误差表，明确拍板建议：第 2 档光追阴影「追代理 + 偏移」还是「回退阴影贴图」 |

### 2. 组 2：逐像素漫反射 Final Gather 与 `render/trace` 接口（U4、U5、U6、U7）

**拟暴露的 `render/trace` 最小接口原型（回答 J2）**：
1. `occludedWithin(origin, dir, reach): TSLNode`（布尔）：封装 `traceWithin` + `pastCuts`（复用 `CUT_RETRIES = 4` `clip` 重试），另复用 `tableLight` / `areaLight` 的发光面取点辅助（不复制光源几何定义）。
2. `gatherOne(origin, dir, seed, opts): { L, t, hit }`：可配置一阶漫反射采集入口——
   - `layer`：调用方按配置传入 `handle.reflect`（原始）或 `handle.probes`（代理），**单着色器仅绑一层几何**（守住 J7 存储缓冲/绑定预算）；
   - `maxDistance`：`0` 表示全程追踪，`> 0` 表示限距（`traceWithin` 截断）；**严格区分真天空 miss（采样环境 `environmentAt(dir, envMip)`）与限距截断（在截断末端或起点采样 Q2 加固探针，绝不误作天空）**；
   - `backface`：沿用 Q2 `DoubleSide` 正常着色 + `FrontSide` 背面归零语义，不把单面背墙误作天空；
   - 仅计算命中点漫反射直光（复用 `directAt` 蓄水池采样）+ `indirect(P, nGeom, n)`（查 Q2 锁定 `cross γ=3, backFloor=0.02` 探针）+ `emission`，不内联完整 GGX/LTC 镜面以控制编译时间与寄存器压力。

**正交/单变量对照矩阵**（测试场景：`thin-wall`、`dark-room`、`grounded-objects`、`color-bleed-detail`、`backlit-room`、`cornell`；固定参考：Q2 已验证的 `probeCheck` `bounces = 16, terminal = 'zero'` 逐像素参考）：

| 维度（对应未决） | 候选档位 | 测量与决策判据 |
|---|---|---|
| **2A. 执行阶段（U6）** | 片元 pass vs compute pass | 2K 单帧 GPU 耗时、绑定数、对 `covered`（`isSurfaceDepth(d) && ambient.a > 0`）跳过天空/玻璃的效率 |
| **2B. 几何层与起点抬起（U4、U7）** | 追原始（`handle.reflect`）vs 追代理（`handle.probes`）；几何法线偏移 `{1e-3, 3e-3, max(1e-3, (t + |P|)·1e-5)}` | `thin-wall` 2 cm 薄墙漏光、`grounded-objects` 接触缝自遮挡、`scene-stress` 曲面误差与耗时比 |
| **2C. 射程与截断策略（U4）** | 全程追踪 vs 限距 `1.0 m` + 探针 vs 限距 `2.0 m` + 探针 | 暗室/`thin-wall`/`backlit-room` 与 16-bounce 固定参考的区域误差，对比省下的求交耗时 |
| **2D. 追踪算法（U4）** | 纯 BVH vs Screen-Space 短步进（16/24 步）+ BVH 补追 | 命中率提升、屏幕外薄壳误命中/漏交瑕疵、着色器代码复杂度与 2K 净耗时收益 |
| **2E. 射线数、滤波与环境 mip（U5）** | `K ∈ {1, 2, 4}`；无空间滤波 vs 轻量深度/法线引导滤波（仅对 `16f` 或双端）；未命中 `envMip ∈ {0, 0.5, 1.0}` | 64 帧导出与 16 帧 `render_view` 在平坦暗区（`thin-wall`、`backlit-room`、`grounded-objects`）的残余噪点标准差、无能量偏差、2K 64 帧总耗时 |
| **2F. `ao` 来源（U5）** | 不叠加额外 AO vs 保留 0.25 m 短半径 SSGI AO vs 复用 FG 命中距离近似短距 AO | 对比 `grounded-objects`（`under_table` / `cylinder_contact` / `sphere_contact`）与 `thin-wall` 相对 16-bounce 固定参考误差（防止双重压暗）及省去 SSGI pass 的帧时收益 |
| **2G. 双路供给 `seen` + `composite`** | 同一份 `E_gather` RTT 同时输入 `seen`（镜中反射）与最终 `composite` | 在 `mirror-board`、`color-bleed-detail` 与 `thin-wall` 镜面检查镜中与直视一致、且确认 `seen` 与 `composite` 均保持 `≤ 16` 纹理绑定 |

### 3. 组 3：WebGPU `reversedDepthBuffer` 独立兼容性验证（U9）

前序代码审计已定位 11 处硬编码正向深度逻辑：
- **本地渲染节点与着色**：`SSRTraceNode.js:972`、`SSGINode.js:636`、`GTAONode.js:454`、`TemporalReprojectNode.js:930`、`RecurrentDenoiseNode.js:907`（均含 `depth >= 1.0` 丢弃）；`realtimeGI.ts:225`（`upsampleLowResBilateral` `1 - centerDepth`）；`world/atmosphere/aerial.ts:117`（`d < 1`）；`volumes/lights.ts:43`（`s.z <= 1`）及 `volumes/march.ts`；`lightModel/shadowFilter.ts:202,229,241`（`sunGeometry.linear` 与 `mapPCSS` 阻塞比较）；
- **上游 `three@0.186.1` 未适配节点**：`DenoiseNode.js:200`（`depth >= 1.0`）、`SSSNode.js:379`（`depth >= 1.0`）、以及未追踪回退的 `SSRNode.js`；
- **WebGL2 回退差异**：`WebGLBackend.js:276-286` 在缺少 `EXT_clip_control` 时静默回退 `reversedDepthBuffer = false`。

**本组验证步骤与 Go/Defer 判据**：
1. 在原型中以 `?reversedZ=1` 创建 `WebGPURenderer({ reversedDepthBuffer: true })`，对照原生正向深度渲染：
   - **全模式矩阵**：工作台（`lit`、`clay`、`wireframe`、`line`、正交摄像机）、WebGL2 后端（含模拟无 `EXT_clip_control`）、实时 GI（预通道世界位置重建、CSM、体积、雾、空气透视、SSR、SSGI、SharpTRAA、DOF、玻璃、透明背景、`aside` 深度比较）。
2. 记录两项结果：
   - 仅用本地适配（不动上游 `DenoiseNode`/`SSSNode`）时有哪些模式/pass 直接损坏；
   - 修复全部损坏点所需改动范围（包括是否被迫新增 fork `DenoiseNode` / `SSSNode` / `SSRNode`）以及中远景薄片精度实际收益（z-fighting 与世界坐标重建误差对比）。
3. 给出二选一建议：若需大规模 fork 多个上游节点或 WebGL2/正交/CSM 存在 r186 阻断项，明确建议 **Q4 保持正向深度独立交付**（完全遵循 Epic 决策「不阻断 Q4 阴影」）。

### 4. 组 4：视口冷/暖零重编译动静切换与运动期半分辨率采集（U10）

**核心架构约束分析**：
- 依据 Epic 不变量 **J7**，不透明 GI 材质走光追阴影遮罩时**禁止**用运行期 uniform 分支同时绑定阴影贴图与阴影遮罩（否则满预算材质将超过 Metal 16 纹理上限）。
- 因此，交互态（方案 B+ + 阴影贴图）切入静止精化态（原生 DPR + 阴影遮罩 + Final Gather + 独立 Halton 抖动 `AccumulateNode`）不能靠同一材质内 uniform 开关硬塞两种阴影纹理，必须验证**预构建切换**架构：
  - **候选 S1（预构建精化管线 / 双 Context 预热）**：视口进入 `realtime_gi` 且光追底座与探针就绪后，复用现有 `deferredBuild.ts` / `SceneRenderer.next` 分帧机制，在后台预编译精化态 `GILightingPass`（挂 `getShadow` 遮罩 context）与追踪 pass 管线；交互态与精化态共享同一 `SceneGPU`、`TraceBase` 与 `ProbeVolume`，停手瞬间仅做指针切换 + `AccumulateNode.reset()`，**零着色器编译**；
  - **候选 S2（对照基线：按需切换 / 交互态同步试跑 1-spp 阴影遮罩）**：仅当组 1 测得 1-spp 阴影遮罩在 2× 视口下的运动帧时反而低于 3 盏 `cubePCSS`（回顾 Q1 `hard-surface-closeup` 暖态 `49.2 ms`）时，同步评估交互态也走阴影遮罩能否彻底消除两套材质变体。

**实测矩阵与判定标准**：
1. **冷/暖零重编译验证**（严格遵守 lesson `webgpu-perf-warm-shader-cache`）：
   - 开启 `?cold=1` 测「首次进入最终渲染 → 后台预编译完成 → 首次冷停手」的 `gpuTestHooks.live.programs` 增量（要求 **0**）与切换首帧墙钟时间；
   - 交互旋转后「再次暖停手」的 `programs` 增量（要求 **0**）与切换首帧墙钟时间；
   - 单独记录后台预编译本身消耗的冷/暖编译时长（确认不阻塞交互帧）。
2. **静止渐进收敛与编辑复位**：
   - 测量原生 DPR 下从停手第 0 帧开始收敛到与 64 帧 2K 导出差异低于阈值所需的帧数与墙钟时间（测试 `grounded-objects`、`thin-wall`、`hard-surface-closeup`、`color-bleed-detail`）；
   - 验证编辑物件位置/灯光/材质后立即清空 `AccumulateNode` 并在新状态干净收敛（0 旧位置残影）。
3. **运动期半分辨率 Final Gather 性价比评估**：
   - 在 2× 视口运动态下，对比「纯 Q2 探针」vs「附加 0.5× CSS（或 1× CSS）`K = 1` 限距 Final Gather + 时域降噪」的暖运动帧时（`p50`/`p95`）与停手瞬间动静亮度/阴影跳变幅度，附前后对比截图供 owner 拍板。

### 5. 组 5：M4 Pro 性能标定、U8 限制登记与全部 AC 数值阈值提案（U8、U11）

1. **M4 Pro 实测矩阵**（串行执行，避免并行 GPU/CPU 抢占）：
   - **参考场景集**：`grounded-objects`、`hard-surface-closeup`、`color-bleed-detail`、`thin-wall`、`backlit-room`、`cornell`、`physical-noon`、`mirror-board`、`area-studio`；
   - **压力场景**：复用 `frontend/scripts/fixtures/scene-stress/generate.mjs`（2011 万面 / 2000 实例）；
   - **测量口径**：冷/暖 2× 视口交互帧时（`p50`/`p95`/`mean`）、原生 DPR 静止收敛耗时、2K 64 帧导出耗时（拆解预通道 / 阴影遮罩 / 光照 / Final Gather / SSR / 探针 / 合成各段占比）与 1K 16 帧 `render_view` 耗时。
2. **U8 低性能参考设备延期记录**：
   - 按 owner 2026-12-08 指示，低端设备暂缺，本次**不伪造低端设备实测数据**；
   - 在 `thresholds.md` 与 Epic 修订草稿中明确列出：① M4 Pro 主参考实测值与新 `estimateMs` 参数建议；② 慢设备 `slack` 倍数建议（基于 M4 Pro 新增追踪占比评估维持 `8×` 或调整保守倍数，坚持 J6 不降采样数）；③ 后续低性能真机补测的独立核对清单（供有设备后以 follow-up 验证补校）。
3. **全部 AC 数值阈值提案（U11）与 Epic 修订草稿**：
   - 整合 Q1（`q1-baseline.md` / `q1-aa-ab.md`）、Q2（`q2-baseline.md` / `q2-experiments.md`）与 Q3 实测，为 Epic `proposal.md` AC-1 至 AC-8 全部待定阈值给出具体建议值与误差依据；
   - 在 `summary.md` 汇总 U4–U11 逐项建议，并准备 Epic 修订草稿交 owner 审批；批准后按 lesson `epic-revise-sync-planning-root` 在主检出 `develop` 上执行 `lti epic revise`。

## 局部设计与偏差

- **U8 单设备先行（owner 2026-12-08 明确同意）**：原 Epic `roadmap.md` 与 `design.md` U8 约定 Q3 在 M4 Pro + 1 台低端参考设备上做双设备实测；因当前暂无配套低端设备，Q3 改为在 M4 Pro 完成全部技术验证与主参考阈值标定，并将低端设备实测记为已知限制与后续补测项，写入本次研究报告及 Epic 修订稿。
- **复用 Q1/Q2 已锁定基线，不重复采集**：Q1 已完成 3 个新参考场景固化与改前基线，Q2 已锁定探针参数、`geomNormal` 预通道附件与 16-bounce 固定参考；Q3 直接消费这些基线，不再重复跑 Q1/Q2 实验。
- **穿刺页面直接用 `WebGPURenderer` + 现有渲染模块**：原型不走完整编辑器 UI 外壳，聚焦渲染管线、WGSL 绑定审计与 GPU 计时；仅组 4 视口切换验证按需装配与 `SceneRenderer` 等价的管道切换状态机。
- **严格零产品代码改动**：原型运行期临时放于 `frontend/spike-traced-lighting.html` 与 `frontend/spike/traced-lighting/`（Vite dev server 可直接访问，不在 `vite build` 入口内），结案前整体 `git mv` 进 `discovery/research/prototype/`，保证合回 `develop` 时 `frontend/src/` 与 `package.json` 零 diff。

## 接口与数据契约

不变。本次不交付 Epic 目标契约，不新增局部契约。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/spike-traced-lighting.html` | 临时新增（结案前移入本子项原型目录） | Vite dev server 专用穿刺页入口，不进产品构建 |
| `frontend/spike/traced-lighting/` | 临时新增（结案前移入本子项原型目录） | 5 组穿刺原型源码与测量脚本（main、tracks、measure） |
| `.lti/features/2026-12-03-scene-render-quality/features/2026-12-08-scene-traced-lighting-spike/discovery/research/` | 新增 | 5 篇分项报告、总汇报告、精简对照图与 JSON、原型快照 |
| `.lti/features/2026-12-03-scene-render-quality/proposal.md` | 修订（结案前经 owner 批准后在主检出修订） | 回填 AC-1 至 AC-8 数值阈值与 U8 限制说明 |
| `.lti/features/2026-12-03-scene-render-quality/design.md` | 修订（结案前经 owner 批准后在主检出修订） | 回填 U4–U11 穿刺结论与选型锁定 |
| `.lti/features/2026-12-03-scene-render-quality/roadmap.md` | 按需修订（结案前经 owner 批准后在主检出修订） | 若穿刺结论调整 Q4–Q6 边界（如 Reversed-Z 暂缓），同步更新 |

注：本次不修改前端源码目录、后端源码目录、依赖清单或项目契约目录。

## 验证与交付

- **硬件与执行纪律**：全部 GPU 穿刺脚本在本机 Apple M4 Pro（Chromium Headless + `--use-angle=metal --ignore-gpu-blocklist --enable-gpu`）**严格单进程串行运行**（遵守 `.lti/memory/attention.md` 测试资源约束），不在后台并发多个浏览器或构建任务。
- **冷/暖缓存隔离**：所有编译耗时与冷停手测量使用 `?cold=1` 注入独立随机盐（`1 + k·2^-23`），报告中冷、暖分列；原型移入 `discovery/` 后通过 `git diff develop -- frontend/src` 确认零残留。
- **每组结论格式**：每篇分项报告（`shadows.md`、`final-gather.md`、`reversed-z.md`、`viewport-switch.md`、`thresholds.md`）均明确给出「可行 / 有条件可行 / 不可行」、实测原始数据表、关键并排对照图（总计严守 ≤ 30 MB 规则）与复现命令。
- **验收与结案顺序**：
  1. 完成 5 组穿刺并产出 `summary.md` 与对比图，呈交 owner 审阅（含主观画质对照与 U4–U11 建议拍板）；
  2. 将临时穿刺页与原型代码 `git mv` 进 `discovery/research/prototype/`，验证 `git diff develop -- frontend/src frontend/package.json frontend/package-lock.json backend/` 为空，并确认 `make check-frontend`（如涉及脚本）不受影响；
  3. 按 owner 拍板起草 Epic 修订并在主检出 `develop` 执行 `lti epic revise`，再完成 Q3 验收与结案。

## 未决事项

| # | 问题或假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| Q3-U1 | 组 1 实测中，交互态 2× 视口走 1-spp 阴影遮罩 vs 保持阴影贴图（`cubePCSS`），在 `hard-surface-closeup` 与通用场景下的帧时与噪点权衡 | 组 4 切换架构选型（是否可统一材质着色器避免双套材质变体） | 组 1 测出阴影遮罩单帧耗时后顺带评估，决定组 4 是否需增测候选 S2 | 组 4 开始前 |
| Q3-U2 | 低性能参考设备真机耗时与 `engines.ts` 慢设备 `slack` 实测校准（承接 Epic U8） | AC-8 慢设备导出超时校准（不阻塞 Q3–Q5 主线，影响上线前慢设备稳健性） | 本次记录为已知验证限制并用保守 `slack` 估算；待后续具备低性能 WebGPU 设备时独立补测校准 | Epic 最终验收前 / 后续 follow-up |
