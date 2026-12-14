---
risk:
  factors:
    - perf-sensitive
    - broad-impact
behavior: changed
reads:
  - creative/scene
decisionsPending: false
---
# 本次交付

> **2026-12-14 · 探针止漏修订已获 owner 批准。** 本次继承画质 Epic v4。Q6 暂停，生产保留 Q4，Q5 仍须通过全部验收。

### 本次审阅重点

[首轮验证](discovery/research/q5-verification.md)中，物理天空下薄墙误差 18.51%，封闭暗室均值 0.04555。关闭命中点的间接光后，暗室归零，带窗薄墙误差升至 79.64%。现有证据只定位到探针和未覆盖环境补光的合计贡献。Q3 原始夹具走普通光照，不能作为生产验收依据。

| 新增的硬指标 | 冻结基线 | Q5 初版复核 | 通过条件 |
|---|---:|---:|---|
| M1 封闭暗室峰值，384 × 256 线性辐照度 | 原 Q2 约 0.2240 | 16 帧 2.1967，64 帧 2.1643 | 两档均不超过原 Q2 峰值 |
| M2 薄墙墙顶角、墙脚相对邻墙的亮度差，灰阶 | Q4 +6.56、−5.55 | +36.59、+14.34 | 两处的正差分别不超过 Q4，墙脚不可发亮 |
| M3 相较 Q4 的成片退化 | Q4 竖缝最大亮度差 +0.43 灰阶 | +15.67 灰阶，墙边可见亮线 | 竖缝不超过 Q4，四组原尺寸对照均无新增或加重缺陷 |

以上读数仅供审阅。判定使用[详细设计 §6.3](design.md)规定的原始精度、坐标及[冻结数据](discovery/research/metrics/q5-quality.json)。初版三项均失败。原 4.2–4.4 仍未通过，详见[任务与复验顺序](tasks.md)。

## Why

Q5（`scene-pixel-final-gather`）是已批准 Epic `scene-render-quality`（修订基线 v4）在 Q1（清晰度与方案 B+ 锁定、`cubePCSS` 修复）、Q2（DDGI 探针抗漏光与粗糙反射加固）、Q3（五组真机 Metal WebGPU 穿刺锁定 U4–U11 与 AC-1..AC-8 数值阈值）与 Q4（`render/traced/` 公共底座、逐像素光追软阴影与 J6 单 pass 隔离降级）全部结案合入 `develop` 后的第五个串行子项。

当前实时 GI（`realtime_gi`）出图与 `render_view` 已具备逐像素光追软阴影与加固探针，但漫反射间接光照仍由像素直接查询 0.25~4 m 粗探针网格，存在三类制约写实观感的物理短板：
1. **一阶薄墙间接光漏光仍未彻底根除**：Q2 探针层虽已将 2 cm 暗室漏光压低约 17.7%，但粗网格探针在物理分辨率上无法精确贴合 2 cm 薄墙与墙角边界，室外强天光/亮墙的间接光仍有残留渗透。
2. **近场接触遮挡与色彩渗色缺失（画面发飘偏平）**：物件接地处、桌下与墙角缺少厘米级几何遮挡（`grounded-objects` Q2 探针基线 `under_table` 偏差 `-14.56%`、`wall_corner` 偏差 `+13.62%`），贴近高饱和彩色物体的白墙/白地近场渗色偏弱，且镜中屏内反射画面（`seen`）同步缺失近场接触暗部。
3. **导出链路仍背负整趟 SSGI AO 与每帧探针更新开销**：在有逐像素一阶漫反射追踪后，继续叠加 SSGI AO 属于双倍压暗并白白消耗每帧 `12–25 ms`（2K），且静态出图在 64 帧预热后继续每帧更新探针会带来额外耗时与帧间微漂移。

本子项落地后，实时 GI 出图与 `render_view`（`quality === 'final'` 多帧累积）在光追底座与探针均就绪的 WebGPU 设备上，以 **Fragment Pass 逐像素漫反射 Final Gather（`K = 1` + 辐照度空间 3×3 深度/法线引导双边滤波）** 替换屏幕探针查询与导出 SSGI pass，同步供给 `seen`（镜中屏内反射）与最终合成，消除几何已建模且 1 跳内的薄墙间接光漏光，补齐厘米级接触遮挡与近场渗色，并产出改前/改后 2K 导出对照包供下游重绘（`gpt-image-2.5`）评审。

> **与 Q6 的边界声明**：Q5 交付出图与 `render_view` 侧的逐像素 Final Gather、导出跳 SSGI、`worldNs = 22`、`PICTURE_AFTER_WARMUP = 'freeze'` 与 J6 单 pass 隔离；编辑器视口静止自动精化（S1 零重编译动静切换）、物理 Bloom、`SSRTraceNode.binaryRefine` 实测、`worldTraceVersion → 2` 以及三份 Epic 目标契约均归属 Q6 统一收口（本次 `delivers: []`，不新增场景字段、后端代码或 OpenAPI 变更）。

## What Changes

1. **在 `render/trace/hit.ts` 暴露可配置一阶采集接口 `gatherOne`（承接 Epic J2、Q3 U4/U5）**：
   - 在 `HitShading` 新增 `gatherOne(origin, dir, seed, opts)` 与必需清理入口 `dispose(): void`，直接复用 `hit.ts` 内部单源的 `surfaceHit`、`directAt`、`environmentAt`、`pastCuts`、`backFace` 与 `dfgLutAt`（仅计算纯漫反射直光 + 探针二跳多反弹，不引入 GGX/LTC 高光绑定，严守 J2 不复制材质/贴图/光源定义）；
   - 默认参数锁定 Q3 实测结论：默认追踪 `handle.reflect`（Tier-1 原始几何层；超容量随 `reflect` 自动降级至 Tier-2 代理层）、全程纯 BVH（`maxDistance = 0`，类型层用可辨识联合保证 `maxDistance > 0` 时必传返回入射辐射亮度的 `cutoffFallback`）、真天空未命中在 miss 分支按 `envMip = 0.5`（`PMREMUtils` 显式梯度）采样、严格保留 `FrontSide` 背面置 0（`hitKind = -1`）与 `CUT_RETRIES = 4` 透明裁切穿透；
   - **二次命中直光遵循 `castShadow` 语义**：`directAt` 增加可选 `respectCastShadow` 开关并在 `gatherOne` 中开启（同时保持 Q2 既有 `bounce()`/`radiance()` 为 `false` 不漂移基线），确保架空 `plane@1` 等 `castShadow = false` 仅接收平面在主光照与一阶反弹直光中表现一致（一阶反弹可命中并反射，但其自身不遮挡二次命中点的直光阴影射线）；
   - **二跳探针偏移硬性不变量（遵循 lesson `ddgi-bounce2-probe-bias-hit-normal`）**：`gatherOne` 在命中点回调 `indirect(P, nGeom, n, V)` 时，**`V` 固定传入 `surfaceHit` 已朝入射光翻转后的命中面几何法线 `nGeom`（严禁传 `-dir`）**，降低短射线反向偏移穿墙的风险（含 `DoubleSide` 背面仍正确着色）。这一约束无法单独保证物理天空下止漏。

2. **在 `render/traced/` 扩展无偏可见半球采样与逐像素 Final Gather 双 pass**：
   - `render/traced/sampling.ts`：新增确定性余弦权重半球方向构造 `cosineHemisphereTSL` / `cosineHemisphereCPU`（Duff et al. 2017 无分支正交基 + Malley 映射，`u1` 钳位至 `[0, 1 - 1e-6]` 保证平面上无边界弃射），复用 Q4 显式 `sampleIndex = max(k, 0)` 的 Cranley-Patterson 位移 R2 低差异序列（`FINAL_GATHER_SAMPLE_SLOT = 16`，与 Q4 阴影槽 `0..7` 严格隔离），并补充无 `frameId` 依赖的 `directAt` 随机种子 `gatherRaySeedTSL`；
   - **强法线贴图无偏截断（替代 Q3 有偏重采近似）**：当凹凸法线 `n` 采出的方向 `dir` 落于几何面下方（`dot(dir, nGeom) <= 0`）时，直接视该样本可见性为 `0`（跳过 BVH 追踪，贡献 `L = 0`），精确无偏估计物理可见半球余弦积分 $\int_{\Omega^+(n) \cap \Omega^+(n_{\text{geom}})} L(\omega)(n \cdot \omega)\,d\omega$，既消除斜向强光下重采导致的过亮能量偏差又省去无效射线；
   - `render/traced/finalGather.ts`（新增）：
     - **`FinalGatherNode`（`TempNode`，`updateBeforeType = FRAME`）**：全屏 Fragment Pass（材质命名 `traced_final_gather`，`userData.watchPipeline = true`），复用 Q4 `createOriginReconstructor`（Tier-1 `1 mm` / Tier-2 `3 mm` 沿 `nGeom` 抬起；`isSurfaceDepth` 跳过天空像素）；对每个不透明预通道表面像素每帧发 **`K = 1`** 条余弦半球光线，调用 `shading.gatherOne`（命中点经 `probeIrradiance(probes, P, nGeom, n, nGeom)` 叠加未覆盖天空回退 `environmentIrradiance(n) * (1 - coverage)` 承接多反弹），输出 `E_gather = π · L`（含 NaN/Inf 守卫并钳位至 `[0, MAX_OUTPUT]`）写入全分辨率 `RGBA16F`（`HalfFloatType`，`NearestFilter`，`NoBlending`），alpha 记表面覆盖标志（`1` / `0`）；Metal 绑定目标 `≤ 11/16` 纹理、`6/8` 存储缓冲；
     - **`FinalGatherFilterNode`（`TempNode`，`updateBeforeType = FRAME`）**：以 `FinalGatherNode` 节点实例为显式上游生产者的轻量全屏 3×3 深度/法线引导双边滤波（材质命名 `traced_final_gather_filter`，`userData.watchPipeline = true`，仅绑定 `rawGather`、`depth`、`normalPacked` 共 `3/16` 纹理），使用 `render/depth.ts` `isSurfaceDepth` 与 `rawDepthToViewZ` 连续高斯深度权 `exp(-(relZ / σ_z)² / 2)`（`σ_z = 0.02`）、着色法线权 `pow(max(0, dot(cn, nn)), 16)`、空域高斯权 `exp(-(dx² + dy²) / 2)` 与边界/天空掩码；置于**辐照度空间**（`seen` 与 `composite` 之前）逐帧运行，避免后置滤波模糊高频纹理/阴影/高光及 Halton 跨帧轮廓重影，并同步降噪 `seen` 镜面；**实施期实测对比该逐帧顺序与 Q3 累积后 `F(mean(E_k))` 对照基线，确认 16f/64f 接触 ROI、高亮离群点、镜中镜与透明细边全部达标**。

3. **`realtimeGI.ts` 接入双路 `E_gather` 与跳过导出 SSGI pass（承接 Epic J5、J7）**：
   - `RealtimeGIOptions` 新增可选 `finalGather` 配置（当 `quality === 'final' && accumulate && trace && world && !finalGatherDisabled` 且未置测试开关 `finalGatherOff`/`probeAO` 时启用）；
   - Final Gather 启用时：
     - **跳过构建与执行 `SSGINode`、`aoFiltered`（`DenoiseNode`）与 `aoBaked`（`RTTNode`）**，置 `ao = float(1)`（零跳过 RT 1×1 占位纹理泄漏风险；`Frame.ao` 在 FG 启用时保持兼容无操作、降级回退后自动恢复 SSGI AO）；
     - **跳过构建与执行屏幕 `probeLight` pass**，将**同一个 `FinalGatherFilterNode` 生产者实例**直接传入 `seen`（内层 RTT `NodeBuilder`）与外层 `composite`（外层 `RenderPipeline` `NodeBuilder`），借由 Three r186 `NodeUpdateType.FRAME` 按节点引用与 `frameId` 去重，确保每帧 `prepass → finalGather → finalGatherFilter → {seen, composite}` 与 `seen → ssrTrace → composite` 精确各执行一次；
     - `composite()` 针对不透明预通道层按 `covered = probe.a * split` 门控（`isSurfaceDepth(depth) && ambient.a > 0`），不污染玻璃（`transmission > 0` 覆写 `ambient = 0`）与空天空（`transparent_background = true` 精确零）；`seen` 覆盖屏内 SSR 命中一致，屏外 BVH 补追保持 Epic J1 探针承接并在跨屏边缘实测连续性。

4. **J6 单 pass 失败隔离、多故障重出预算、精确探针冻结与渲染选项卡提示**：
   - `gpu.ts` 新增 `finalGatherFailed()` 与 `gpuTestHooks.breakFinalGatherPipeline`（支持 `false | true | 'gather' | 'filter'` 分别对主 FG 与 3×3 滤波器注入真实 WGSL 校验失败），结合 `watched` + `getForRender` 缓存命中监视与 `waitWatchedPipelines()` 栅栏精准归属编译故障；
   - `trace/base.ts` 抽出 `isIsolatedPassError(message)` 仅隔离明确归属 `traced_shadow_mask`/`traced_final_gather` 的着色器/管线校验错误，若同一报文指示共享 `trace_*` 缓冲销毁/无效/OOM 仍照常触发 `TraceBase.fail()`；
   - `SceneRenderer` 新增设备级 `finalGatherDisabled`、`Look.finalGather`（纳入 `keyOf`/`shapeOf`）、`setFinalGatherSampleIndex(k)` 与 `finalGatherFallbackActive`；**升级 `runExportCaptureLoop` 绘制预算**：初始为 `2 × frames`，当同一张图跨代先后锁存第二个独立故障域（如首代阴影失败、次代 FG 失败）时按每个新锁存独立故障域追加一次完整重出额度（上限 `3 × frames`，同帧双故障合并为一次重建，始终服从原始 `deadline`/`signal`/`isLost`），保证单故障与先后双故障均能交付完整无混帧降级图；
   - **精确按体积与曝光身份冻结探针**：将 `SceneRenderer` 的 `this.warmed: boolean` 升级为 `this.warmedVolume: { volume: ProbeVolume; preExposure: number } | null`，仅当当前活跃 `probes` 与已预热体积为同一对象、`probes.warm === true` 且 `preExposure` 一致时才按 `PICTURE_AFTER_WARMUP = 'freeze'` 冻结（防止 `probesFor()` 替换冷体积或曝光变化导致永不更新/过期 `toExposed`）；
   - `host/render.ts`（`Shooter.finalGatherFallback`）、`state/sceneStore.ts`（`nextFinalGatherFallbackNote`、`tracedFallbackNotice`）、`SceneEditor.tsx` 与 `panels/RenderPanel.tsx` 补齐单 pass 及双 pass 降级时的非技术中文提示（不暴露内部术语，不改动 OpenAPI 或 `capability.ts`）。

5. **导出耗时常数标定与改前/改后 2K 导出对照包**：
   - `engines.ts` 将 `worldNs` 从 `14` 升至 `22`、`PICTURE_AFTER_WARMUP` 从 `'update'` 改为 `'freeze'`，保守维持 `slack = 8`（延续 Epic U8 延期补测限制，严守 J6 不降采样）；
   - 在 M4 Pro 产出改前（Q4）vs 改后（Q5）典型参考场景 2K 导出对照包存档于 `discovery/research/`，交 owner 完成目视验收与下游重绘（`gpt-image-2.5`）评审。

6. **在 Q5 内修复物理天空下的多次反弹漏光**
   - 对同一冻结体积拆分探针项、覆盖率和未覆盖天空项。仅在有对应证据时，对探针更新的命中偏移、跨墙插值可见性或覆盖回退逐一验证。控制组复用原 Q2，单独冻结原 Q4 的成片。
   - 保留每像素每帧一条一阶采集射线、逐帧 3×3 滤波、探针编码与深度矩协议。若现有路径无法兼顾止漏与真实反弹，另提关键区域额外一次真实反弹的实验预算与评审，本次不实施该实验。
   - 保持主视图的视向语义。禁止全局压暗、追加 AO 或扩大滤波半径来遮盖白边。未达标就撤销候选并保留失败记录。Q5 通过技术与 owner 验收、结案并合回 `develop` 后才恢复 Q6。

> **契约交付映射**：`delivers: []`（不交付 Epic 目标契约；无后端代码、快照 schema、HTTP API 或 `worldTraceVersion` 变更，均由 Q6 统一收口）。

## Acceptance Criteria

**AC-Q5-1 无偏采样、高斯双边核、合成覆盖语义、精确冻结与隔离单测（纯单元测试门禁）**
- **WHEN** 运行纯函数与节点级单元测试覆盖 `render/traced/{sampling,finalGather}.ts`、`render/trace/{hit,base}.ts`、`render/realtimeGI.ts`、`render/sceneRenderer.ts`、`render/engines.ts` 与 `state/sceneStore.ts`，**THEN**：
  - `cosineHemisphereCPU` / `cosineHemisphereTSL` 输出单位向量、`dot(dir, n) >= 0`、`u1` 钳位避免平面误弃，强法线贴图下低于几何面样本（`dot(dir, nGeom) <= 0`）计 `0` 与可见半球数值积分无偏一致；CP-R2 槽 `16` 与阴影槽 `0..7` 互不重叠、负预热帧钳位 `0`、无 `frameId` 依赖；
  - 3×3 双边核精确满足连续高斯衰减语义：连续平面（`relZ ≤ 0.01`）`wd ≥ 0.88`，`relZ = σ_z = 0.02` 处 `wd = exp(-0.5) ≈ 0.607`，深度不连续（`relZ ≥ 4σ_z = 0.08`）`wd < 0.001`，90° 法线折角 `wn = 0`，天空/越界邻居 `w = 0`，分母 `≥ 1` 永无 `NaN`/除零；
  - `composite()` 在 `useSplit = true` 时对 `split = 0` 取 `covered = 0`，对 `split = 1 && probe.a = 1` 按 `kd * c * E_gather / π + A_light * fill` 合成且不叠额外 AO；`gatherOne` 强制传 `V = nGeom` 且有限距无 `cutoffFallback` 在类型层不可构造；
  - `engines.ts` `worldNs = 22`、`PICTURE_AFTER_WARMUP = 'freeze'`、`slack = 8` 核算单测通过；`SceneRenderer` 探针冻结覆盖不同 EV 双机位、同体积单 pass 重建与冷体积替换三例；`trace/base.ts` `isIsolatedPassError` 覆盖单 pass 着色器失败、滤波器失败与同报文含共享 `trace_` 缓冲失效三例；`runExportCaptureLoop` 覆盖阴影→FG、FG→阴影先后双降级、同帧双降级合并重建与 deadline 先到弃图；`tracedFallbackNotice` 全状态迁移正确。

**AC-Q5-2 生产图 DAG 执行序、三阶段 Metal ≤ 16 纹理、跳过 SSGI 与跨图零泄漏（本机 Metal 集成验证）**
- **WHEN** 在本机 Metal WebGPU 通过生产 `openShooter` 执行完整集成导出（覆盖阴影开启、阴影关闭/零投影灯、阴影降级重建、同 shooter 切换 HDRI/天空与 FG 降级后复拍、满预算 8 阴影灯 + 3 贴图 + `clip` + 玻璃 + W5 体积、`mirror-board` 及连续 3 轮多机位导出），审计真实生产图完整 WGSL、pass 执行序与 `renderer.info.memory`，**THEN**：
  - 每帧每个有效生产者严格按同一 `frameId` 仅执行一次且严格满足数据依赖 DAG（`prepass → finalGather → finalGatherFilter → {seen, composite}`、`seen → ssrTrace → composite`；阴影开时 `prepass → shadowMask → lit → seen`），`seen` 与外层 `composite` 读到当帧最新 `finalGatherFilter` 结果；Final Gather 启用时无 `SSGINode` / 屏幕 `probeLight` 执行；
  - 真实生产图完整 WGSL 中 `traced_final_gather ≤ 11/16` 纹理且 `≤ 6/8` SBO、`traced_final_gather_filter ≤ 3/16` 纹理、全链路**材质 / 追踪 / 合成**三阶段全部着色器严格 `≤ 16/16`、`0` GPU 校验错误；
  - 同 shooter 切换 HDRI 及 FG 降级后 `SSRTraceNode` 仍正常采样环境；第 2、3 轮导出 `renderTargets`、`textures` 与 `programs` 保持稳态（跨图 `0` 泄漏）；复跑 Q4 `q4-order-budget` 保持全绿。

**AC-Q5-3 一阶薄墙止漏、接触遮挡、逐帧滤波对照、边缘语义与镜面一致性（承接 Epic AC-2、AC-4、AC-5）**
- **WHEN** 在本机 Metal WebGPU 上以测试钩子 `gpuTestHooks.finalGatherCapture` 直接采集生产 `FinalGatherFilterNode` 全部有效样本（`k >= 0`）的线性 RGB 均值，与同分辨率、曝光、表面掩码和 ROI 的 `probeCheck(..., { bounces: 16, terminal: 'zero' }).reference` 对照（并含负控验证 FG 关闭/置零必判不通过），同时以同射线/抖动/曝光对照逐帧滤波 vs Q3 累积后滤波 `F(mean(E_k))`，覆盖 `thin-wall`、真 2 cm `dark-room`、`grounded-objects`、`color-bleed-detail`、`cornell`、`backlit-room`、`mirror-board`（含跨屏边缘、镜中镜与中粗糙金属）、同法线高反差前后景深度边、强法线贴图斜光、架空 `plane@1` 夹于灯与二次命中面之间、`DoubleSide` 背面、`clip` 镂空与 Tier-2 仅代理（`3 mm`），**THEN**：
  - **参考精度（2026-12-14 owner 批准）**。仅带窗 `thin-wall` 改用固定 2,048 路径并列报原 256 路径结果。机位、物理天空、曝光、分辨率、掩码、16 跳与末跳置零不变。全图和四区上限不变，暗室和其余场景沿用原 256 路径。
  - **薄墙止漏（AC-2，须同时满足 AC-Q5-6）**：`thin-wall` 全图 `meanDiff ≤ 8%`、四测量区 `|err| ≤ 10%`；真 2 cm `dark-room` 均值 `≤ 0.012` 且严格 `≤` 同场景 Q2 探针基线（零 12.5 cm 拐角白边、无多反弹雪球）；
  - **接触遮挡、渗色与滤波验证（AC-4）**：`grounded-objects` 全部 4 接触 ROI `|err| ≤ 6%`（`meanDiff ≤ 10%`），`color-bleed-detail` 与 `cornell` 各 ROI `|err| ≤ 10%`（`meanDiff ≤ 12%`），`backlit-room` 各 ROI `|err| ≤ 5%`；逐帧滤波与 `F(mean(E_k))` 在 16f/64f 接触 ROI、高亮离群点、镜中镜与透明细边均达标且 `color-bleed-detail` 棋盘高频锐度无退化、同法线前后景无跨边串色；
  - **镜面与屏缘连续性（AC-5）**：`mirror-board` `mirror_bounce |err| ≤ 6%`，镜中屏内 `seen` 命中与直接视野一致、无斑点闪烁，跨屏边缘（屏内 `seen` → 屏外探针）实测并记录无突兀接缝；
  - **边缘语义**：架空 `plane@1` 不遮挡二次命中点直光、`DoubleSide` 背面正确着色、`FrontSide` 背面置 0、`clip` 镂空透光、Tier-2 代理（`3 mm`）无自交发黑、强法线贴图斜光无能量过亮；
  - owner 并排看图确认落地感、桌下/墙角暗部、近场渗色与镜面观感接近 Lumen 且无拐角白边。

**AC-Q5-4 64f/16f 残余噪点、确定性、透明/半透明与 J6 单/双 Pass 隔离降级（承接 Epic AC-7）**
- **WHEN** 在本机 Metal WebGPU 上测试 2K 64 帧导出与 1K 16 帧 `render_view` 最终成片平坦哑光区噪点、隐藏标签页多机位双次导出（使用生产默认 `PICTURE_AFTER_WARMUP = 'freeze'`）、透明背景 PNG（含玻璃、`blend` 半透明板叠天空与叠受光墙、发光细边、DOF、黑白底复合）、强制 WebGL2 兼容模式，并在单测与真机分别注入 `traced_final_gather` 故障、`traced_final_gather_filter` 故障、缓存命中复用失败管线与共享 `TraceBase` 缓冲故障，**THEN**：
  - 平坦哑光区相对高通噪点满足：64 帧导出 `≤ 5%`，16 帧 `render_view` `≤ 8%`，无成块亮斑；
  - 隐藏标签页连续两次多机位导出逐像素完全一致（`maxChDiff = 0`）；
  - 透明背景空天空保持精确零（`skyMaxA = 0`、`skyMaxRGB = 0`）、`nonFinite = 0`、`badPremul = 0`，`blend` 叠天空/受光墙及发光细边+DOF 在黑白底均无黑边或异常权重，WebGL2 与视口交互态零回归；FG 启用时 `Frame.ao` 无副作用、降级回退后恢复 SSGI AO；
  - 仅 `traced_final_gather` 或仅 `traced_final_gather_filter` 失败时：**不调用 `TraceBase.fail()`**，Q4 光追阴影、Q2 探针与屏幕外反射全部保留，自动丢弃失败候选干净重出完整降级图（`finalGatherFallback = true`），渲染选项卡展示非技术中文提示；先后双故障（阴影 + FG）同样干净重出；共享缓冲失败正常触发 `TraceBase.fail()`。

**AC-Q5-5 M4 Pro 性能标定、Epic AC-8 压力场景守线、下游重绘对照包与仓库门禁（承接 Epic AC-8）**
- **WHEN** 在 M4 Pro 串行实测完整 `shoot()` 耗时（2K 64f 参考场景、1K 16f `render_view`、2011 万面压力场景与 2× 视口暖交互帧时），生成改前/改后 2K 导出对照包，并运行前端与合并门禁，**THEN**：
  - M4 Pro 2× 视口交互暖 `p50 ≤ 25 ms`（与 Q1/Q2/Q4 持平不退化）；参考场景 2K 64f 完整导出 `≤ 12 s`、1K 16f `render_view` `≤ 3 s`（着色器热态）；
  - **压力出图硬指标**。使用 Q4 的固定 20,115,680 面、2,000 实例、2048 × 1365、64 有效样本。记录 Q5、Q4 和关闭光追阴影对照。先落盘原始结果，再断言 Q5 `shootMs <= 35000`，同时确认原始追踪层与阴影、FG 均实际生效，无降级。报告单帧 FG 耗时、相对增量与独立的追踪准备时间。超标即 AC-8 未通过，不以 `shotBudgetMs` 或相对增量放行。
  - 产出改前（Q4）vs 改后（Q5）2K 导出对照样例存档于 `discovery/research/` 供 owner 完成视觉验收与下游 `gpt-image-2.5` 重绘评审并记录结论；
  - `make check-frontend` 与合回 `develop` 前主检出 `make check-merge` 全绿。

**AC-Q5-6 物理天空下的局部止漏与 Q4 成片回归（补充 AC-Q5-3，承接 Epic AC-2）**

- **WHEN** 正式夹具完成天空字段补全并确认生产物理光照已挂载，**THEN** 按设计 §6.2–6.3 固定机位、光照、曝光、采样序列、几何、对照文件与测区。缺失基线、误用普通天空、降级、样本不足、非有限值或参考漂移均不得放行。
- **WHEN** 测量全封闭 2 cm 暗室，**THEN** M1 在 384 × 256 同一采集序列的前 16、全部 64 帧上分别取逐像素时间均值的峰值，两档均不超过冻结的原 Q2 同场峰值。保留暗室均值 ≤ 0.012 且不高于原 Q2、带窗薄墙全图误差 ≤ 8% 和四区绝对相对误差各 ≤ 10%。
- **WHEN** 测量固定薄墙 2K 导出的两处墙角，**THEN** M2 每处相对邻近墙面的正亮度差不高于原 Q4。分别记录有符号差值，禁止两处互相抵消。
- **WHEN** 对照四组成片，**THEN** M3 的薄墙竖缝最差段不超过原 Q4，owner 按场景逐项确认无新增或加重的亮边、异常压暗、色偏、噪斑、细节损失或镜边接缝。以原始成片判断，重绘另评。任一失败或待审都阻断验收。
- **WHEN** 候选影响共享探针，**THEN** 原交互、反射、曝光变化、编辑收敛、降级、资源和几何边界回归通过，保留合法天光和反弹。重跑 AC-Q5-1 至 AC-Q5-5，重复出图最大通道差仍须为 0，64/16 帧与 12/3/35 秒上限不变。

## Impact

- **本次扩大范围**。允许在 `frontend/src/creative-scene/render/probes/kernels.ts` 和 `frontend/src/creative-scene/render/probes/lookup.ts` 做有证据支持的单变量实验。诊断、基线校验和指标测试复用以下逐像素追踪层与前端测试入口。保留 Q2 归档与固定参考，禁止将实验策略写入场景或用户设置。

- **前端光追底座（可配置一阶采集接口）**：
  - `frontend/src/creative-scene/render/trace/hit.ts`（新增 `gatherOne` 与必需 `dispose()`；`directAt` 增加可选 `respectCastShadow` 并在 `gatherOne` 中开启）
  - `frontend/src/creative-scene/render/trace/base.ts`（抽出 `isIsolatedPassError` 精准区分单 pass 着色器失败与共享 `trace_*` 缓冲失败）
- **前端逐像素追踪层**：
  - `frontend/src/creative-scene/render/traced/sampling.ts`（新增 `cosineHemisphereTSL` / `cosineHemisphereCPU`、`FINAL_GATHER_SAMPLE_SLOT` 与 `gatherRaySeedTSL`）
  - `frontend/src/creative-scene/render/traced/finalGather.ts`（新增 `FinalGatherNode` 与 `FinalGatherFilterNode`）
- **前端实时 GI、渲染编排与 UI 提示**：
  - `frontend/src/creative-scene/render/realtimeGI.ts`（接入 `FinalGatherNode` + `FinalGatherFilterNode` 同一生产者实例双路供 `seen` & `composite`，启用时跳过 `SSGINode` / `aoBaked` / `probeLight`，`composite` 补齐 `useSplit`）
  - `frontend/src/creative-scene/render/sceneRenderer.ts`（`Look.finalGather`、`finalGatherDisabled` 隔离、`setFinalGatherSampleIndex`、`warmedVolume` 精确体积/曝光冻结、`runExportCaptureLoop` 按新故障域授予重出预算、`fgPassOrderLog`）
  - `frontend/src/creative-scene/render/gpu.ts`（`finalGatherFailed`、`breakFinalGatherPipeline: false | true | 'gather' | 'filter'`、`finalGatherCapture`、错误隔离）
  - `frontend/src/creative-scene/render/engines.ts`（`worldNs = 22`、`PICTURE_AFTER_WARMUP = 'freeze'`）
  - `frontend/src/creative-scene/host/render.ts`、`SceneEditor.tsx`、`state/sceneStore.ts`、`panels/RenderPanel.tsx`（`finalGatherFallback` 透传与统一非技术提示）
- **测试**：
  - `frontend/scripts/creative-scene-final-gather.test.ts`（新增纯单测）
  - `frontend/scripts/creative-scene-builds.test.ts`、`creative-scene-gi.test.ts`、`creative-scene-trace.test.ts`（更新 `worldNs = 22`、单/双 pass FG 隔离、探针精确冻结与整图恢复用例）
  - `frontend/scripts/creative-scene.e2e.mjs`（新增 Q5 本机 Metal GPU 套件覆盖 AC-Q5-2..AC-Q5-5）
- **后端与契约**：无后端代码、快照 schema、HTTP API、渲染指纹或 `.lti/contracts/` 变更（`delivers: []`）；更新 `.lti/specs/creative/scene/spec.md`（通过本子项 `specs.md` delta）。

## Risk Notes

- **性能敏感（`perf-sensitive`）**：
  - 首版参考 2K 复测最慢 12.163 s，修正预热后的压力出图为 28.851 / 38.669 s。早期脚本缺失预热常量，以下历史计时仅作背景。独立跟踪耗时与重复导出偶发 1 级差异，修复漏光后仍须复测。
  - [Q4 固定压力机位](../2026-12-08-scene-traced-shadows/discovery/research/q4-verification.md#L130) 出图为 35.582 秒，关闭光追阴影后仍为 34.957 秒，含其余 GI 工作。历史 37–39 秒推算采用 Q3 的代理层 FG 耗时，不能替代 Q5 原始层实测。独立的 [P1a 实验](../../../2026-10-24-scene-performance/design.md) 负责研究性能优化。Q5 不引入 Rust 依赖、简化光栅几何或修改采样数。
  - 延续 Epic U8 已知验证限制：当前无低性能参考设备真机，保守维持 `engines.ts` `slack = 8`（绝不降低 64f/16f 采样数）。
- **滤波顺序差异与影响面广（`broad-impact`）**：
  - Q3 对累积后的辐照度滤波。Q5 在 `seen` 与 `composite` 之前逐帧滤波，使直接光、反照率纹理和高光保持清晰。相机抖动、半精度和反射历史钳制可能改变结果，AC-Q5-3 对照两种顺序。
  - 严守 TSL 与 Metal 红线：跨 `NodeBuilder` 共享同一 `FinalGatherFilterNode` 生产者实例、所有分支前 `.toVar()`/`toConst()`、按像素分叉内禁用隐式导数采样、`ivec2(tex.size()).toConst()`、`FinalGather` 输出 `NaN`/`Inf` 钳位及 `V = nGeom` 二跳硬不变量。
