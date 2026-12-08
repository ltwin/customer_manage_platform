# 详细设计：Q4 `scene-traced-shadows`

> 本设计承接已批准 Epic `scene-render-quality` v2（`designBinding.version = 2`）及 Q3 穿刺结论（[`shadows.md`](../2026-12-08-scene-traced-lighting-spike/discovery/research/shadows.md)、[`summary.md`](../2026-12-08-scene-traced-lighting-spike/discovery/research/summary.md)、[`thresholds.md`](../2026-12-08-scene-traced-lighting-spike/discovery/research/thresholds.md)），并已结合本轮源码实勘与交叉架构审查修补全部已识别的 Three r186 与管线集成风险。共享目标、术语与不变量（J1–J8）直接引用 Epic `design.md`，本文仅记录 Q4 新增模块、接口契约、关键实现细节与偏差边界。

---

## 1. 生效条件与模块边界

### 1.1 启用条件
光追阴影遮罩仅在满足以下全部条件时启用（`Look.tracedShadows === true`）：
- `look.gi === true`（透视视角 + 非线框 + `realtime_gi`）；
- `look.quality === 'final'` 且 `look.accumulate === true`（Q4 对应离屏导出与 `render_view`；Q6 视口静止精化将直接复用同一 `tracedShadows` 管线入口）；
- `look.trace !== null`（`TraceHandle` 就绪，支持 `tier === 'full'` 原始层与 `tier === 'proxy'` 代理层；**不要求 `look.world !== null`**，即使探针关闭或未热也正常追踪阴影）；
- 当前 `SceneGPU` 设备上未锁存 `tracedShadowsFailed` 标志。

> **保持正向深度（Epic U9）**：Q4 不启用 `reversedDepthBuffer`，沿用 Q1 `render/depth.ts`（`isSurfaceDepth`、`rawDepthToViewZ`），全模式零深度语义变更。

### 1.2 新增与改动模块职责

```mermaid
flowchart LR
  subgraph Trace["render/trace/ (光追底座)"]
    COL["collect.ts / tables.ts<br/>写 castShadow 标志 & light→tableIndex"]
    VIS["visibility.ts (新增)<br/>occludedWithin · tableLight · areaLight"]
    HIT["hit.ts<br/>复用 visibility.ts，反射/探针行为不变"]
    BASE["base.ts<br/>onError 排除 traced_shadow_mask"]
  end
  subgraph Traced["render/traced/ (Q4 新建公共底座)"]
    ORG["origin.ts<br/>预通道世界重建 + 分档 nGeom 抬起"]
    SMP["sampling.ts<br/>显式 sampleIndex + CP-R2 确定性采样"]
    SHM["shadowMask.ts<br/>Fragment MRT RGBA8 遮罩 + 动态槽表"]
  end
  subgraph GI["render/ (实时 GI 与导出编排)"]
    SPLIT["giSplit.ts<br/>TracedShadowLightingPass + 渲染器级双占位绑定 + W5 体积阴影"]
    RGI["realtimeGI.ts<br/>prepass→shadowMask→lit 图序 + needsGeomNormal + SSS 精准抑制"]
    SR["sceneRenderer.ts / gpu.ts / host/render.ts<br/>缓存命中管线监控 + validation 栅栏 + 整图级无混帧重试"]
    UI["SceneEditor.tsx / sceneStore.ts / RenderPanel.tsx<br/>离屏单 pass 降级一般性提示"]
  end

  COL --> VIS
  VIS --> HIT
  VIS --> SHM
  ORG --> SHM
  SMP --> SHM
  SHM --> SPLIT
  SPLIT --> RGI
  RGI --> SR
  SR --> UI
```

**明确不做（防范围蔓延与过度设计）**：
- 不改造 Q2 `probeLightFragment` / `mergeReflectWithEnv` 去复用 `origin.ts`（避免无收益回归面）；
- 不剔除 `prepass` 光照（避免纯不透明 + 体积场景丢失 `VolumeNode` 所需的阴影贴图，详见 §4.2）；
- 不提前实现 Q5 `gatherOne` / 导出跳 SSGI / `worldNs = 22` / 冻探针，也不提前实现 Q6 S1 视口切换 / Bloom / `binaryRefine` / `worldTraceVersion → 2`。

---

## 2. `render/trace/` 最小可见性与同源光源接口

### 2.1 `render/trace/visibility.ts`（新增，承接 Epic J2）
从 `hit.ts` 抽离最小无冗余绑定的可见性与光源发光面采样工厂 `visibilityOps(layer: TraceLayer, tables: TraceTables)`：
- **仅绑定必要资源**：`layer.stores`（`transforms`、`attributes`）、`layer.extrasNode`、`tables.node` 及 `tables.maps?.nodes[arrayOf('color')]`（仅在 `clip > 0` 时做 `.grad(0, 0)` / 显式最细层采样）。**完全不实例化** `ltcTables()`、`dfgLutTexture()`、`pmremTexture()` 与程序化材质预设 `Switch`，确保 `ShadowMaskNode` 在 Metal 上保持 `≤ 4` 张采样纹理（depth + normal + geomNormal + color array）。
- **暴露核心接口**：
  1. `occludedWithin(origin, dir, reach, opts?: { respectCastShadow?: boolean; finite?: boolean })`:
     - **有限段空区间守卫**：当 `finite === true`（点光/聚光/面光），若 `reach <= 1e-4` 或光源方向向量长度 `< 1e-6`，直接返回 `false`（未遮挡），绝不将非正 `maxDist` 传给 `three-mesh-bvh` 的 `bvh_RaycastFirstHit`（其内部 `ray.maxDist <= 0.0` 语义为无限远，见 `getRaycastFirstHitFn.js:97`）；仅平行光/太阳传 `reach = 0`（无限远）。
     - **透明裁切与仅接收面穿透（`pastCuts`）**：沿用 `CUT_RETRIES = 4`；当 `respectCastShadow === true`（Q4 阴影遮罩开启，`hit.ts` 既有 `blockedAlong` 保持 `false` 不改变既有反射/探针基线）时，读取命中实例材质行 `row(MAPS_AT + 2).y`：若 `< 0.5`（如 `ground@1` / `plane@1` 的 `castShadow === false`），视同被裁切面继续沿射线前进，既不让架空仅接收平面投出假影，也让后方真实遮挡物正常阻挡光线。
  2. `tableLight(at, P)` 与 `areaLight(at, P)`：
     - 与 `hit.ts` 共用同一份实现（`hit.ts` 直接 import 调用，消除代码分叉）；
     - 统一返回 `inRange`（点光/聚光衰减 `> 1e-6`，平行光恒 `1`），对 `toLight` 长度做 `max(d, 1e-6)` 除零守卫；
     - 接受动态 TSL `uint` 行偏移 `at = first + uint(tableIndex) * LIGHT_ROW`（非编译期常量）。

### 2.2 `collect.ts` 与 `tables.ts` 最小增量
- `collect.ts`：`Slot` 增加 `castShadow: boolean`（取自 `mesh.castShadow`，`SceneObjects.tsx:205` 对 `ground@1` / `plane@1` 设 `false`）；
- `tables.ts`：
  - `setMaterial()` 将 `castShadow ? 1 : 0` 写入材质行末尾空闲槽 `row(MAPS_AT + 2).y`（`at + (MAPS_AT + 2) * 4 + 1`），`MATERIAL_ROW = 11` **零字节膨胀**，`restyle()` 比较键同步纳入 `castShadow`；
  - `setLights(lighting, scene)` 维护内部 `lightIndices: Map<Light, number>` 记录当帧写入 `TraceTables` 的每盏灯行号，提供只读查询 `lightIndexOf(light: Light): number`（未写入或 `intensity <= 0` 返回 `-1`）。

---

## 3. `render/traced/` 公共底座与 Fragment MRT 阴影遮罩

### 3.1 `render/traced/origin.ts` — 预通道表面重建
供 Q4 阴影遮罩及后续 Q5 Final Gather 复用：
- 输入：`depthTex`、`normalPackedTex`、`geomNormalPackedTex`、`camera`、`tier: 'full' | 'proxy'`；
- 像素中心坐标：使用 `ivec2(tex.size()).toConst()`（遵循 lesson `tsl-texturesize-ivec2-webgl2-glsl300`）与 `tex.load(coord)` 离散读取，当前帧的 `camera.projectionMatrixInverse` 与 `camera.matrixWorld` 通过 `uniform(...).onRenderUpdate(...)` 自动同步 `withExportJitter` 施加的当帧抖动投影矩阵；
- 表面判定：使用 `isSurfaceDepth(d)`（复用 `render/depth.ts`）；
- 法线安全解码：`n`（平滑着色世界法线）与 `nGeom`（几何面世界法线，长度退化回退至 `n`）均在进入任何 `If` 之前 `.toVar()` 落盘（遵守 `tsl-lazy-tovar-hoisted-into-branch`）；
- 分档抬起起点：`liftFloor = tier === 'proxy' ? 3e-3 : 1e-3`（Q3 U7 锁定：60 万面代理误自阴影 `0.020%`），`lift = max(liftFloor, (viewDist + length(P)) * 1e-5)`，`lifted = P + nGeom * lift`。

### 3.2 `render/traced/sampling.ts` — 确定性低差异采样
- 显式 uniform `sampleIndex`（`uint`），由 `SceneRenderer` 在每帧渲染前同步写入 `Math.max(k, 0)`（负值预热帧钳位至 `0` 且不进入累积权重，完全独立于 `frameId` 与 `PROBE_WARMUP`）；
- 每像素每灯槽计算固定 PCG 空间位移 `shift = [unit(h), unit(pcg(h))]`（复用 `hit.ts` `pcg`/`unit`），再加 R2 准随机步进：
  $$u_1 = \operatorname{fract}(\text{shift}_x + k \cdot 0.7548776662),\quad u_2 = \operatorname{fract}(\text{shift}_y + k \cdot 0.5698402910)$$
  在 `k ≤ 63` 时最大未取小数坐标 `< 49`，FP32 精度优于 `4e-6`；每图重启严格逐像素一致；`size = 0` 光源不消费 `(u1, u2)`，方向对所有种子恒定。

### 3.3 `render/traced/shadowMask.ts` — Fragment MRT 阴影遮罩与终结线修复
- **节点形态**：`ShadowMaskNode extends TempNode`（`updateBeforeType = NodeUpdateType.FRAME`），全屏 `QuadMesh` + `NodeMaterial`（`name = 'traced_shadow_mask'`、`fog = false`、`blending = NoBlending`、`userData.watchPipeline = true`）；
- **附件规格与按灯数建图**：
  - 每次 `realtimeGI` 构建时按场景可见投射阴影灯数 `casterCount` 决定 `maskCount = casterCount > 4 ? 2 : 1`（`casterCount === 0` 时无需渲染直接返回默认白占位），与灯光当前 `intensity` 是否为 `0` 无关；
  - `RenderTarget` 使用线性 **`RGBA8Unorm`（`UnsignedByteType + RGBAFormat`、`NearestFilter`、`depthBuffer: false`、`generateMipmaps: false`）**，单附件仅 4 B/px，精确编码单帧 `{0, 1}` 二值可见性（HDR 64 帧均值仍在 `AccumulateNode` 中以 `HalfFloatType` 完成）；
  - 双附件模式通过 `outputStruct(m0, m1)` 输出（与 Q3 穿刺实测一致），与 `gpu.ts` `clampMaterialOutput` 的 `isOutputStructNode` 守卫天然兼容。
- **动态槽位表（解耦槽位与 `TraceTables` 行号）**：
  - 阴影槽位 `0..7` 严格按场景遍历顺序（仅统计 `visible`、匹配 `pictureLayers` 且 `castShadow === true` 的分析光源：Directional / Point / Spot / `SceneAreaLight`，**包含 `intensity === 0` 的投射灯**，与 `LightsNode.getLights()`、`RenderList`、`standIn` 及 `sunShadow.ts` `castingIndex` 完全一致）；
  - 每帧 `ShadowMaskNode.updateBefore` 遍历同一组灯，查 `tables.lightIndexOf(light)` 写入两个 `ivec4` uniform（`slotTable0`、`slotTable1`，缺席或 `intensity <= 0` 写 `-1`）；
  - 着色器对每个静态槽 `s ∈ [0, 4*maskCount)` 先判断 `If(signedIdx.greaterThanEqual(0), ...)` **之后**再转 `uint(signedIdx)` 读取 `TraceTables`；未激活通道直接保持中性值 `1.0` 且不发 BVH 射线。
- **光滑曲面终结线双法线分工（Q3 视觉实测修正）**：
  - 起点抬起沿 `nGeom`（防平面与代理自交）；
  - 发光面级地平线早退使用**平滑着色法线 `n`**：
    - 面光源：`clippedFormFactor(a.F, n) > 0`（对漫反射与高光/清漆半空间均覆盖，因为面光源仅单面发光且 `clippedFormFactor` 按整面截断）；
    - 有/无尺寸太阳、点光、聚光：`tl.inRange > 0.5 && dot(n, tl.diffuseWay(n)) > 0`（`diffuseWay` 为 Snyder 地平线方向，当整个光源球/盘完全落于平滑切平面下方时才为 `0`，确保漫反射、GGX 与清漆均无贡献）；
  - **采样光线发出后不再加 `dot(nGeom, ray.way) > 0` 二次截断**：直接调用 `occludedWithin(lifted, ray.way, ray.reach, { respectCastShadow: true, finite })`，让 BVH 真实判定凸圆柱切过面片边缘（亮）与凹倒角击中邻面（暗），根除 64 段圆柱面片竖条。
- **尺寸同步与渲染器状态**：`updateBefore` 按 `renderer.getDrawingBufferSize` 同步 RT 物理像素尺寸（与 `prepass` 1:1 对齐），用 `RendererUtils.resetRendererState` / `restoreRendererState` 包裹 `try/finally` 恢复 `target`/`MRT`。
- **帧级 draw 开销登记（遵循 `patterns: 场景渲染批次`）**：每帧仅新增 **1 次全屏 quad draw**（与场景物件数量无关，不随物件数增加 per-object draw）。

---

## 4. `GILightingPass` 接入、外层图序与 W5 体积保全

### 4.1 渲染器级稳定绑定与防占位别名（`giSplit.ts`）
针对跨多图导出零泄漏及 Three r186 `TextureNode.getUniformHash()` 别名风险，采用渲染器级稳定绑定：
- `WeakMap<WebGPURenderer, TracedShadowBinding>` 为每台渲染器创建且复用一份绑定对象：
  - 两个**各自独立的 1×1 白色 `DataTexture` 对象**（共用 4 字节 `Uint8Array([255, 255, 255, 255])` 但拥有不同 `uuid`），分别包装为稳定 `TextureNode`：`mask0`、`mask1`；
  - 这样在 5+ 灯材质首次编译时，`TextureNode.getUniformHash()`（返回 `this.value.uuid`）保证 `mask0` 与 `mask1` 分配到两个独立 uniform 槽，后续切换 `.value` 互不串扰；
  - 导出 `dispose()` 时将 `mask0.value`/`mask1.value` 复归各自占位纹理，避免悬空引用已销毁的 `RenderTarget` 纹理；渲染器销毁时随 `gpu.cache` 一并释放占位纹理。
- `TracedShadowLightingPass extends GILightingPass`：
  - `contextFor(base: PassContext)` 先调 `super.contextFor(base)`（自动继承 `giSplit` 与 `transparentBackground` 标记），再通过 `WeakMap<PassContext, { version, context }>` 缓存派生上下文，写入 `getShadow` 钩子与 `tracedShadowMask: true` 标记（同 `splitContext` 策略，跨图零材质重编译、零 `RenderObject` 泄漏，且 `SceneRenderer.compile()` 的 `asItsPass` 通过 `instanceof GILightingPass` 自动识别）；
  - **`getShadow(lightNode, builder)` 逻辑**：
    1. 若 `material.transparent || (material.transmission ?? 0) > 0` → 返回 `lightNode.shadowColorNode`（玻璃与半透明保留阴影贴图与原有体积阴影）；
    2. 从 `builder.lightsNode.getLights()` 过滤全部 `castShadow === true` 的分析光源（保持原始遍历序），找到 `lightNode.light` 的槽号 `slot`；若 `slot < 0 || slot >= 8` → 返回 `lightNode.shadowColorNode`；
    3. 仅引用 `slot < 4 ? binding.mask0 : binding.mask1`（1–4 灯材质不绑定 `mask1`），离散读取 `tex.load(clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), maxC))` 对应通道 `r/g/b/a` 得标量可见性 `vis`；
    4. **W5 体积表面阴影保全**：若 `volumesCast(builder)` 为真，乘以现有 `volumes/shadow.ts` 的 RGB 透射率（平行光沿归一化 `lightPos - targetPos` 调 `towardSun(vis, towardUniform)`，点/聚/面光调 `fromPosition(vis, posUniform)`；复用 `V` 全局 uniform，**0 新增纹理**）；
    5. 返回 `lightNode.baseColorNode.mul(visRGB)`（完全不引用 `lightNode.shadowNode`，不透明 GI 材质 WGSL 中 `depthTex === 0`）。

### 4.2 外层节点图执行序与 `prepass` / `VolumeNode` 联动（`realtimeGI.ts`）
- **图内显式依赖序（`prepass → shadowMask → lit`）**：
  - `ShadowMaskNode.setup(builder)` 显式调用 `depth.build(builder)`、`normalPacked.build(builder)`、`geomNormalPacked.build(builder)`（强制 `prepass` 先于 `shadowMask` 进入 `RenderPipeline` 更新序列）；
  - `TracedShadowLightingPass.setup(builder)` 显式调用 `this.shadowMask.build(builder)` 后再调 `super.setup(builder)`（同 `VolumeNode.setup()` 模式，确保 `RenderPipeline.render()` 严格按 `prepass → shadowMask → lit` 各执行一次，且 `prepare()` 的 `drawPassAlone()` 传合成 `{ renderer }` 时不崩、直接对独立白占位预编译材质）；
  - `TracedShadowLightingPass.updateBefore(frame)` 在调用 `super.updateBefore(frame)` 前将 `binding.mask0.value` / `binding.mask1.value` 绑定为 `shadowMask.textures[0/1]`（若 `shadowMask` 尚未绘制，保持独立白占位），在 `finally` 保持原有 `renderer.contextNode` / `fog` / `background` 恢复逻辑。
- **`needsGeomNormal` 修正**：`prepass.setMRT`、`prepass.getTexture('geomNormal').type = UnsignedByteType` 与 `geomNormalPacked` 均改由 `const needsGeomNormal = Boolean(options.world || options.tracedShadows)` 门控。
- **保留 `prepass` 光照启用以保 `VolumeNode`**：不剥离 `prepass` 灯光，因此纯不透明 + 参与体积场景在导出前 2 帧预热（`k = -2, -1`）时即可完成 `light.shadow.map` 分配与 `prepareVolumes` 选灯，到首有效帧 `k = 0`（`AccumulateNode` 硬覆盖）时体积内部几何阴影完整就绪；且 Q3 已实测此形态下 `prepass` 最重 3 贴图+`clip` 材质为 `15/16 ≤ 16`。
- **`lit` `base` 附件显式格式**：维持 `lit.getTexture('base').type = UnsignedByteType` 与 `SRGBColorSpace`（与 Q3 `summary.md` #3 一致）。
- **精准关闭 `SSSNode` 屏幕接触阴影（Epic J5）**：`shadow.updateBefore` 检查当前 `mainLight()` 是否已落入 `shadowMask.hasLight(main)`（活跃追踪槽位）；若是则 `contactOn.value = 0` 跳过 `SSSNode`（同时影响 `seen` 与 `composite`），未覆盖或降级回退后自动恢复既有逻辑。

---

## 5. J6 单 pass 失败隔离、整图级捕获校验与 UI 提示

### 5.1 管线监视、缓存命中追踪与确定性校验栅栏（`gpu.ts` + `trace/base.ts`）
- **覆盖管线缓存命中**：`gpu.ts` 除包裹 `backend.createRenderPipeline` 外，同步包裹 `renderer._pipelines.getForRender`（当 `renderObject.material.userData.watchPipeline === true` 时刷新 `watched.set(material, pipeline)`），确保第 2 张图命中管线缓存时仍能读到已标记失败的 `pipelineData.error`。
- **确定性等待管线校验落定**：`WebGPUPipelineUtils.createRenderPipeline` 通过 `device.popErrorScope().then(...)` 异步置 `pipelineData.error = true`，与 `queue.onSubmittedWorkDone()` 并非同一队列栅栏。在 `gpu.ts` 包裹 `createRenderPipeline` 时，仅对 `watchPipeline === true` 的材质（全系统仅 SSR 补追与阴影遮罩 2 个材质）紧接追加一次空验证作用域栅栏（`device.pushErrorScope('validation'); const p = device.popErrorScope()`），记入 `pendingValidations`；`SceneGPU.waitWatchedPipelines()` 等待全部挂起栅栏落定（WebGL2 直接返回已 resolve 的 Promise），**不调用 `getCompilationInfo()`**（严守 lesson `webgpu-detect-shader-failure`）。
- **按来源隔离未捕获 WGSL 错误**：`gpu.ts` 在 `onError` 中若检测到 `\btraced_shadow_mask\b`（匹配 `WebGPUBackend.js:2635` 的 `fragment_traced_shadow_mask` 标签），置设备级 `shadowMaskError = true` 而不触发 `TraceBase.fail()`；`trace/base.ts:248` 改为 `if (/\btrace_/.test(message) && !/\btraced_shadow_mask\b/.test(message)) this.fail()`，明确分离共享缓冲失败与阴影遮罩单 pass 失败。

### 5.2 `SceneRenderer` 局部降级与 `host/render.ts` 整图重试
- **`SceneRenderer`**：
  - `Look` 新增 `tracedShadows: boolean`（同步纳入 `keyOf(look)` 与 `shapeOf(look)`，保证 `pictureDepths` 缓存键区分有无阴影遮罩的管线结构）；
  - 每次 `render()` **开始建/选管线前**先检查 `this.checkShadowMaskFailure()`（读取 `gpu.pipelineFailed(tracedShadow)` 与 `gpu.shadowMaskFailed()`）：一旦失败，仅锁存设备级 `tracedShadowsDisabled`（经 `WeakSet<SceneGPU>` 持久化至同设备后续所有出图，绝不反复重试），**绝不调用 `this.trace().fail(true)`**；
  - `lookOf()` 据此令 `tracedShadows = false` → `keyOf` 变化 → 自动销毁旧 `built`、以保留 `look.trace` 与 `look.world` 探针的新管线重建，并清零 `drawnExportFrames = 0`（同时重建新 `AccumulateNode` 与 `rawReflectHistory`）；
  - 暴露只读 `exportGeneration`（每次 `built` 重建自增）、`shadowFallbackActive`（当前设备是否已由阴影遮罩降级）与 `checkFallback()`（在 `waitWatchedPipelines()` 后主动触发检测，捕获最终帧迟到失败）。
- **`host/render.ts` 整图级捕获验证（修补尾帧竞态）**：
  - 将 `runExportPreCaptureFrames` 升级为涵盖**预捕获帧 + 最终 `g.capture()` + `waitWatchedPipelines()` + `picture.checkFallback()`** 的整图级闭环（抽取纯函数以便单测全路径注入）：
    - 共享总绘制预算 `maxTotalDraws = 2 * frames`（`render_view` 36 次、导出 132 次，严格覆盖「完整一次失败尝试 + 完整一次降级重出」）；
    - 仅当 `g.capture()` 完成、等待 `g.waitWatchedPipelines()` 后 `picture.checkFallback() === false` 且 `picture.exportGeneration` 未变化、已达完整 `frames` 计数时，才接受并返回该 Blob；
    - 若在任意帧（含最后一帧或 `capture()` 自身）检测到失败，立即丢弃当次候选 Blob，从新代数 `k = -settleWarmup` 干净重出；若预算耗尽仍未产出完整有效图，显式抛出错误，绝不静默返回半成品或退化首帧。
- **渲染选项卡一般性提示（`SceneEditor.tsx` / `sceneStore.ts` / `RenderPanel.tsx`）**：
  - `Shooter` 暴露 `readonly shadowFallback: boolean`；
  - 编辑器手动导出流程读到 `shooter.shadowFallback === true` 时，将文档级状态 `ui.shadowFallbackNote` 置为 `true`（下次干净导出或关闭/切换场景清空），`RenderPanel` 在实时 GI 下显示一般性非技术提示：**「本次出图已改用常规阴影，屏幕外反射与间接光照仍可用」**；`capability.ts` 继续如实上报 `TraceBase` 的 `ready_full`/`ready_proxy`，不改动 OpenAPI 契约。

---

## 6. 性能常数与验证策略

### 6.1 `engines.ts`
- `worldNs` 由 `10` 调至 `14`（Q3 `thresholds.md` §2 实测 2K 最重 3 灯遮罩 `10.97 ms ≈ 3.9 ns/px`）；
- `slack` 保守维持 `8`（承接 Epic U8 低性能设备补测限制，坚持 J6 不降采样数），`PICTURE_AFTER_WARMUP` 维持 `'update'`（Q5 再改为 `'freeze'`）。

### 6.2 分层测试与验收矩阵

| 层级 | 测试文件 / 入口 | 核心覆盖与通过判据 |
|---|---|---|
| **纯单元测试** | `frontend/scripts/creative-scene-traced-shadows.test.ts`、`creative-scene-gi.test.ts`、`creative-scene-trace.test.ts` | 灯光遍历序 vs 创建序、`standIn` 克隆、强度 `0 ↔ 正值`、跨 4/5 槽、非当前层灯光；双白占位独立 `uuid` 防别名；`sampleIndex` 负预热/R2 确定性/`size=0` 种子不变；`d ≤ 1 mm` 空区间守卫；`castShadow` 写入 `row(10).y` 零增容；`worldNs = 14` 时限单测。 |
| **整图恢复单测** | `frontend/scripts/creative-scene-builds.test.ts` | 扩展至覆盖 `g.capture()` 终态校验：在首帧、中段、倒数第二帧、最终捕获帧、延迟校验 5 个时点注入失败，以及 abort / deadline / 预算耗尽；验证仅输出一个完整有效代数（`k = 15` 或 `63`），舍弃一切未完候选，且阴影失败不触发 `TraceBase.fail()`。 |
| **本机 Metal — 图序与三阶段绑定** | `frontend/scripts/creative-scene.e2e.mjs`（Q4 套件） | 通过生产 `openShooter` 连续冷首图 + 异机位/重排灯/`4 → 5 → 8` 投射灯第二图（含 `probesOff` 仅 `trace` 就绪、3 贴图+`clip`、玻璃、体积、满载 8 预算），审计完整集成 WGSL 与 pass 序：`prepass → shadowMask → lit` 精确各 1 次、不透明 `depthTex = 0`、玻璃保留阴影图、材质/追踪/合成三阶段全部 `≤ 16`、`0` GPU 校验错误、跨图零泄漏。 |
| **本机 Metal — AC-3 画质与边缘语义** | 同上（复用参考夹具 + 1024-sample 无偏参考） | `hard-surface-closeup`、`grounded-objects`、`area-studio`、85 m 远影、第 2 档仅代理（`lift = 3 mm`）、64 段圆柱与凹倒角终结线对照（独立修正参考）、架空 `plane@1`（`castShadow = false`）、极近点光、`clip` 镂空后带实心物；全项达 AC-Q4-3 数值阈值并产出并排图交 owner 目视确认。 |
| **本机 Metal — W5、AC-7 与降级** | 同上 | 冷启动纯不透明 + 参与体积（开/关 `cast_shadow`）双向阴影验证；透明背景 PNG（空天空精确 `0`、`nonFinite = 0`、`badPremul = 0`）；隐藏标签页多机位双次导出 `maxChDiff = 0`；注入真实 `traced_shadow_mask` 校验失败（验证探针+反射保留、完整重出、渲染面板提示）与共享缓冲失败（验证 `TraceBase.fail()`）；强制 WebGL2 零回归；64f/16f 噪点 `≤ 5%`/`≤ 8%`。 |
| **本机 Metal — AC-8 性能** | 同上（串行单进程，遵守 `.lti/memory/attention.md`） | 完整 `shoot()` 实测 M4 Pro 2K 参考 `≤ 12 s`、1K `render_view` `≤ 3 s`、2000 万面压力场景 `≤ 35 s`、2× 视口暖交互 `p50 ≤ 25 ms`。 |
| **仓库门禁** | `make check-frontend` → 合回前主检出 `make check-merge` | 全绿 0 error。 |
