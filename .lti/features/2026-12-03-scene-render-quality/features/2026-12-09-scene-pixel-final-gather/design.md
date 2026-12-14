# 详细设计：Q5 `scene-pixel-final-gather`

> 继承 [画质 Epic v3](../../design.md) 的 J1–J8，复用 Q4 的追踪底座和降级机制。Q3 的 [Final Gather 原型](../2026-12-08-scene-traced-lighting-spike/discovery/research/final-gather.md) 是累积后滤波的对照，性能阈值见 [Q3 标定](../2026-12-08-scene-traced-lighting-spike/discovery/research/thresholds.md)。本子项只交付离屏出图与回看。

---

## 1. 生效条件与模块协作

### 1.1 启用条件（`Look.finalGather`）
逐像素漫反射 Final Gather 仅在满足以下全部条件时启用（`Look.finalGather === true`）：
- `look.gi === true`（透视视角 + 非线框 + `realtime_gi`）；
- `look.quality === 'final'` 且 `look.accumulate === true`（Q5 对应离屏导出与 `render_view`；Q6 视口静止精化经 S1 双管线直接复用同一入口）；
- `look.trace !== null`（`TraceHandle` 就绪，追踪 `look.trace.reflect`：Tier-1 为原始几何，Tier-2 自动为代理几何）；
- **`look.world !== null`**（Q2 加固 DDGI 探针已预热就绪且未被 `gpuTestHooks.probesOff` 关闭，供二跳及以上多反弹查询；当 `world === null` 时自动沿用既有非探针/SSGI 路径，保证 Q4 `probesOff` 回归用例语义不变）；
- 当前 `SceneGPU` 设备上未锁存 `finalGatherDisabled` 标志（J6 单 pass 隔离）；
- 未置测试对照开关 `gpuTestHooks.finalGatherOff` 且未置历史 S2-U7 对照开关 `gpuTestHooks.probeAO !== null`。

> **与 Q4 `tracedShadows` 正交**：两者共享 `render/traced/{origin,sampling}.ts` 与 `SceneRenderer` 显式 `sampleIndex = max(k, 0)`，但各自拥有独立失败锁存（`tracedShadowsDisabled` / `finalGatherDisabled`），任一 pass 失败都不影响另一 pass 与 `TraceBase`（Q2 探针 + SSR/BVH 反射）。

### 1.2 架构数据流与模块边界

```mermaid
flowchart LR
  subgraph Trace["render/trace/ (光追底座)"]
    HIT["hit.ts<br/>新增 gatherOne() · 强制二跳 V=nGeom<br/>directAt 可选 respectCastShadow"]
    BASE["base.ts<br/>isIsolatedPassError 区分单 pass 与共享缓冲"]
  end
  subgraph Traced["render/traced/ (逐像素追踪层)"]
    ORG["origin.ts (Q4 复用)<br/>重建 P/n/nGeom/lifted (1mm/3mm)"]
    SMP["sampling.ts (扩展)<br/>CP-R2(slot 16) + 无偏 cosineHemisphere + raySeed"]
    FG["finalGather.ts (新增)<br/>FinalGatherNode (K=1, <=11 tex)<br/>FinalGatherFilterNode (3x3 高斯双边, 3 tex)"]
  end
  subgraph GI["render/ (实时 GI 与导出编排)"]
    RGI["realtimeGI.ts<br/>跳过 SSGI/aoBaked/probeLight (ao=1)<br/>同一 Filter 生产者直连 seen + composite"]
    SR["sceneRenderer.ts / gpu.ts / engines.ts<br/>Look.finalGather · 多故障重出预算 · warmedVolume 精确冻结<br/>worldNs=22 · PICTURE_AFTER_WARMUP='freeze'"]
    UI["host/render.ts / sceneStore.ts / RenderPanel.tsx<br/>finalGatherFallback 透传与一般性中文提示"]
  end

  HIT --> FG
  ORG --> FG
  SMP --> FG
  FG --> RGI
  BASE --> SR
  RGI --> SR
  SR --> UI
```

**明确不做（防范围蔓延与过度设计）**：
- 不修改 Q2 探针内核（`probes/kernels.ts`、`probes/lookup.ts`）或 `hit.ts` 既有 `bounce()`/`radiance()` 行为，确保 Q2 锁定基线与 `probeCheck` 16-bounce 固定参考零漂移；
- 不先引入生产期独立 `E_gather` 时域累积 ping-pong 缓冲（先按 §3.2 逐帧辐照度双边滤波方案实施并用同射线/抖动/曝光对照 `F(mean(E_k))` 实测把关）；
- 不提前实现 Q6 S1 视口静止精化、Bloom、`SSRTraceNode.binaryRefine`、`gpu.ts:495` `saltMaterials` 修复或 `worldTraceVersion → 2`。

---

## 2. `render/trace/hit.ts` 一阶采集接口 `gatherOne`（Epic J2）

### 2.1 接口签名与可辨识联合约束
在 `HitShading` 新增 `gatherOne` 与**必需**清理方法 `dispose(): void`（避免可选接口遗漏释放）：

```ts
export type GatherDistanceOptions =
  | {
      /** 全程纯 BVH（Q3 U4 锁定默认值）。 */
      maxDistance?: 0
      cutoffFallback?: undefined
    }
  | {
      /** 有限最大追踪距离（米，> 0）；未命中时强制调用 cutoffFallback，绝不误判为开放天空。 */
      maxDistance: number
      /**
       * 限距截断未命中时的回退入射辐射亮度 L（已按 preExposure 缩放的线性 HDR；
       * 若由探针辐照度 E 换算，调用方须自行除以 π）。
       */
      cutoffFallback: (P: TSLNode, dir: TSLNode) => TSLNode
    }

export type GatherOneOptions = GatherDistanceOptions & {
  /** 真天空未命中 PMREM mip/roughness 级别；默认 0.5（Q3 U5 锁定）。 */
  envMip?: number
  /** 一阶半球射线锥扩散角（rad/m），用于命中点程序化纹理与贴图抗锯齿；默认 sqrt(2π / 16)。 */
  coneSpread?: number
  /**
   * 命中点二阶及以上间接辐照度回调。
   * 硬性不变量（lesson ddgi-bounce2-probe-bias-hit-normal）：gatherOne 内部永远把
   * surfaceHit 朝入射光翻转后的命中面几何法线 `nGeom` 作为第 4 参数 `V` 传入，严禁传入 `-dir`。
   */
  indirect: (P: TSLNode, nGeom: TSLNode, n: TSLNode, V: TSLNode) => TSLNode
  /** 场景环境光填充系数（AMBIENT_FILL）。 */
  fill: TSLNode
}

export type GatherHit = {
  /** 入射辐射亮度 L（已按 preExposure 缩放的线性 HDR）。 */
  L: TSLNode
  /** 命中距离（米）；FrontSide 背面取负值，天空未命中为 MISS，截断为 maxDistance。 */
  t: TSLNode
  /** 0 = 真天空未命中，1 = 有效表面着色命中，2 = 限距截断，-1 = FrontSide 背面（L = 0）。 */
  hitKind: TSLNode
}
```

### 2.2 内部实现与关键不变量
`gatherOne` 定义于 `hitShading(layer, tables, scene, world)` 内部，零代码复制直接复用 `surfaceHit`、`directAt`、`environmentAt`、`pastCuts`、`backFace`、`dfgLutAt`：
1. **零 LTC / GGX 膨胀**：`gatherOne` 仅调用 `surfaceHit` + `directAt` + `indirect` 探针查询，**不触碰 `lightAt()` 与 `ltcTables()`**，保证 `FinalGatherNode` 仅绑定必要资源（目标 `≤ 11/16` 纹理、`6/8` 存储缓冲，须以完整生产图 WGSL 实测核验）。
2. **全程纯 BVH 与透明裁切**：
   - `maxDistance` 为 `0` 或缺省（生产锁定值）：调用 `traceFirst(layer, origin, dir)` 与 `pastCuts(hit, travelled, origin, dir, null)`（沿用 `CUT_RETRIES = 4`，`backFaces: false`、`respectCastShadow: false`——接收面在第一跳漫反射反弹中正常被击中并反光）；
   - `maxDistance > 0`：调用 `traceWithin(layer, origin, dir, float(maxDistance))` 与 `pastCuts(..., float(maxDistance))`，未命中时调用必传的 `cutoffFallback(origin + dir * maxDistance * 0.5, dir)` 返回辐射亮度 `L` 与 `hitKind = 2`。
3. **二次命中直光遵循 `castShadow`（修补与 Q4 的可见性不一致）**：
   - 扩展内部 `directAt(P, n, lifted, seed, respectCastShadow = false)`：
     - `bounce()` / `radiance()` 保持 `respectCastShadow = false`（零改动 Q2 探针与 `probeCheck` 固定参考）；
     - **`gatherOne()` 传入 `respectCastShadow = true`**，使 `directAt` 内部阴影射线 `occludedWithin(lifted, towards, reach, { finite: pickedFinite, respectCastShadow: true })` 跳过 `castShadow = false` 的架空接收板（如 `plane@1`），与 Q4 主表面光追阴影完全一致（0 额外缓冲与纹理，复用 Q4 已写入的 `row(MAPS_AT + 2).y`）。
4. **背面置 0 与 `DoubleSide` 背面正确着色**：命中单面材质背面（`backFace(hit)`）置 `L = vec3(0)`、`t = -t`、`hitKind = -1`；命中 `DoubleSide` 背面时 `backFace(hit)` 为假，`surfaceHit` 自动将 `n` 与 `nGeom` 翻转朝向入射光（`dot(nGeom, dir) <= 0`）并正常着色。
5. **二跳 `V = nGeom` 硬不变量与能量守恒**：
   - 漫反射有效反照率沿用 `hit.ts:563-574` 同源公式 `albedo = kd * c + s.albedo * s.metal`，ORM `s.ao` 仅作用于间接光；
   - 调用 `opts.indirect(P, nGeom, n, nGeom)`，强制 `V = nGeom` 使 `probeIrradiance` 的 `0.8 * V * 0.5 * s` 偏移严格沿命中面推向室内，彻底根治 2 cm 薄墙拐角 12.5 cm 白边；
   - 二次命中点起点抬起沿用 `surfaceHit` 的 `max(1e-3, (t + |P|) * 1e-5)`（命中点位于 BVH 精确三角形上，无光栅与代理间 1–3 mm 偏差）。
6. **真天空未命中与 `PMREMNode` 所有权**：
   - 未命中分支调用 `environmentAt(dir, float(envMip))`（`envMip = 0.5`）；`PMREMUtils.js:195` 使用显式 `.grad(vec2(), vec2())`，分叉内安全无需为 miss 路径增加无条件采样；
   - `FinalGatherNode` 独立持有自己的 `hitShading(layer, tables, scene)` 实例；`HitShading.dispose()` 显式调用自身创建的 `environment?.dispose?.()` 释放该节点持有的 `PMREMGenerator`（缓存的 PMREM 纹理按 Three r186 `PMREMNode.js:84-105` 机制由源 `scene.environment` 的 `dispose` 释放，不会误伤 `SSRTraceNode`）。

---

## 3. `render/traced/` 采样扩展与 Final Gather 双 Pass

### 3.1 `render/traced/sampling.ts` 扩展
- **互不重叠槽号**：Q4 阴影遮罩占用 `0..7`；新增 **`FINAL_GATHER_SAMPLE_SLOT = 16`**（单一主半球槽号，无备选重采槽）。
- **确定性余弦权重半球映射（`cosineHemisphereTSL` / `cosineHemisphereCPU`）**：
  - 使用 Duff et al. 2017 无分支正交基 `(t, b, n)` 与 Malley 投影，先将 `u1` 钳位至 `[0, 1 - 1e-6]` 保证平面（`n === nGeom`）恒满足 `dot(dir, nGeom) >= 1e-3` 永不误弃：`r = sqrt(u1c)`、`phi = 2π · u2`、`z = sqrt(1 - u1c)`，返回单位向量 `normalize(t * r * cos(phi) + b * r * sin(phi) + n * z)`；
  - 由 `r2PairTSL(px, py, uint(FINAL_GATHER_SAMPLE_SLOT), sampleIndex)` 驱动，实现时间维低差异分层 + 3×3 邻域 Cranley-Patterson 去相关。
- **强法线贴图无偏截断（替代有偏重采）**：
  - 在 `FinalGatherNode` 发射射线前检查 `dot(dir, surf.nGeom).greaterThan(0)`：仅当采样方向位于几何面可见半球内时才调用 `gatherOne`；落入几何面下方的样本直接记 `L = vec3(0)`（跳过 BVH 遍历）。
  - 数学期望精确等于物理可见半球余弦积分 $\int_{\Omega^+(n) \cap \Omega^+(n_{\text{geom}})} L(\omega)(n \cdot \omega)\,d\omega$，既无斜向强光下的过亮重采偏差，又节省无效追踪。
- **无 `frameId` 依赖的 `directAt` 种子（`gatherRaySeedTSL`）**：
  - `pcg(px * 0x9e3779b1 ^ py * 0x85ebca77 ^ sampleIndex * 0xc2b2ae3d ^ 0x27d4eb2f)`，完全由 `(px, py, sampleIndex)` 决定（Epic J3）。

### 3.2 `render/traced/finalGather.ts` — `FinalGatherNode` 与 `FinalGatherFilterNode`

#### （A）`FinalGatherNode`（全屏 Fragment Pass，`K = 1`）
- **节点规格**：`extends TempNode`（`updateBeforeType = NodeUpdateType.FRAME`），全屏 `QuadMesh` + `NodeMaterial`（`name = 'traced_final_gather'`、`fog = false`、`blending = NoBlending`、`toneMapped = false`、`userData.watchPipeline = true`）；
- **输出缓冲**：全分辨率 `RGBA16F`（`HalfFloatType`、`RGBAFormat`、`NearestFilter`、`depthBuffer: false`、`generateMipmaps: false`），与 `renderer.getDrawingBufferSize()` 1:1 对齐；
- **逐像素计算**：
  1. 构造阶段一次性构建 `fragmentNode`；`setup(builder)` 显式调用 `depthTex.build(builder)`、`normalPackedTex.build(builder)`、`geomNormalPackedTex.build(builder)` 并返回 `outputTextureNode`；
  2. 复用 Q4 `createOriginReconstructor({ depthTex, normalPackedTex, geomNormalPackedTex, camera, tier })`（Tier-1 `1 mm` / Tier-2 `3 mm` 沿 `nGeom` 抬起）；
  3. 仅在 `If(surf.surface, ...)` 内且 `If(dot(dir, surf.nGeom).greaterThan(0), ...)` 时调用 `shading.gatherOne(surf.lifted, dir, raySeed, { maxDistance: 0, envMip: 0.5, indirect: fromProbes, fill: float(AMBIENT_FILL) })`，其中 `fromProbes` 叠加未覆盖天空回退 `shading.environmentIrradiance(qDir) * (1 - coverage)`；
  4. 估算 `E_gather = g.L * Math.PI`，逐通道防 `NaN`/`Inf` 并钳位至 `[0, MAX_OUTPUT]`（`60000`，低于 `HalfFloat` 上限 `65504`），输出 `vec4(E_gather, 1.0)`；天空像素输出 `vec4(0, 0, 0, 0)`；
  5. `updateBefore(frame)` 首行调用 `this.shading.update()` 同步最新 `scene.environment`；`dispose()` 显式释放 `quad`、`renderTarget`、`renderTarget.texture`、`material` 与 `this.shading.dispose()`。

#### （B）`FinalGatherFilterNode`（辐照度空间 3×3 深度/法线引导双边滤波）
- **放置位置与对照验证约束**：
  - 生产链路将 3×3 双边滤波放在**辐照度空间逐帧执行**（`FinalGatherNode` 之后、`seen` 与 `composite` 之前），而非 `AccumulateNode` 之后（后者位于 `composite`/反照率乘法与 `SSR` 之后，会直接模糊高频纹理、直接光阴影与高光）；
  - **准确界定差异（不做过强等价声称）**：在连续光滑内部表面且辐射亮度低于 `MAX_OUTPUT` 时，逐帧双边滤波与累积后滤波 `F(mean(E_k))` 高度近似；但在 Halton 亚像素抖动轮廓、强高亮单样本离群点（`HalfFloat` / `60000` 钳位）以及 `SSRTraceNode` 历史读回与亮度钳制路径上，两者并非严格代数可交换。因此 Q5 实施期**必须保留 `F(mean(E_k))` 作为验证对照**，用相同射线、抖动与曝光在真机实测 16f/64f 接触 ROI、高亮离群点、镜中镜与透明细边，保留原始数据及并排图。
- **核定义与精确衰减语义**：
  - 构造参数直接接收 **`rawGather: FinalGatherNode`** 生产者引用（绝不脱钩传裸 `texture(rt.texture)`）；`setup(builder)` 显式调用 `this.rawGather.build(builder)`、`this.depthTex.build(builder)`、`this.normalPackedTex.build(builder)` 后返回 `this.outputTextureNode`；
  - 材质命名 `traced_final_gather_filter`，`userData.watchPipeline = true`，仅绑定 `rawGather`、`depth`、`normalPacked` 共 **`3 / 16` 纹理**；
  - 展开 9 个常量偏移 `(dx, dy) ∈ {-1, 0, 1}²`（零 `Loop`、零隐式导数、全部 `tex.load(tapCoord)` + `ivec2(tex.size()).toConst()`）；
  - 中心为天空（`!isSurfaceDepth(cd)`）返回 `vec4(0, 0, 0, 0)`；
  - 表面像素对 9 个邻域聚合：
    - 越界与表面掩码：`inBounds && isSurfaceDepth(nd) && nRaw.a > 0.5`（不合入天空与越界像素）；
    - **连续高斯相对深度权**（用 `render/depth.ts` `rawDepthToViewZ(d, near, far)`）：`relZ = abs(nz - cz) / max(abs(cz), 1e-4)`，`wd = exp(-(relZ * relZ) / (2 * 0.02 * 0.02))`（`relZ ≤ 0.01 → wd ≥ 0.88`、`relZ = 0.02 → wd ≈ 0.607`、`relZ ≥ 0.08 (4σ_z) → wd < 0.001`）；
    - **着色法线权**：`wn = pow(max(dot(cn, nn), 0), 16)`（90° 折角 `wn = 0`）；
    - **空域高斯权**：`ws = exp(-(dx² + dy²) / 2)`；
  - 中心像素恒贡献 `w = 1.0`（分母 `sumW >= 1.0` 永无除零），输出经 `[0, MAX_OUTPUT]` + `NaN` 守卫写入全分辨率 `RGBA16F`（`alpha = 1.0`）。
- **帧级 draw 开销登记（`patterns: 场景渲染批次`）**：每帧新增 **2 次全屏 quad draw**（与场景物件数无关），同时导出态省去 `SSGINode`、`aoFiltered`、`aoBaked`、`probeLight` 共 **4 次全屏 draw**，净减少 **2 次全屏 draw**。

---

## 4. `realtimeGI.ts` 生产者依赖 DAG、双路供给与覆盖语义

### 4.1 跨 `NodeBuilder` 生产者依赖 DAG 与去重
当 `options.finalGather` 非空时：
1. **跳过 SSGI 与屏幕探针 pass**：不实例化 `SSGINode`、`aoFiltered`、`aoBaked`、`indirectInput` 与 `probeLight`（彻底杜绝跳过 RT 的 1×1 纹理泄漏，遵循 lesson `three-r186-shadow-hook-and-skipped-rt-dispose`）；置 `ao = float(1)`、`indirect = vec3(0)`、`aoOn = uniform(1)`（`Frame.ao = false` 在 FG 启用时无操作，降级回退后自动恢复 SSGI AO），`setEffectScale()` 对可选节点做空值守卫。
2. **单一 `FinalGatherFilterNode` 生产者直连 `seen` 与外层 `composite`**：
   - 将**同一个 `finalGatherFilter`（`TempNode`）实例**直接放入 `diffuseWorld = { probe: finalGatherFilter, ambientLight, fill: uniform(world.fill), useSplit: true }`，同时传入 `seen = own(textureOf(composite(...)))` 与外层 `shaded = composite(...)`（绝不传递脱离生产者的 `texture(rt.texture)`）；
   - 依赖图严格满足真实数据依赖 DAG：
     - `prepass → finalGather → finalGatherFilter → seen`
     - `prepass → finalGather → finalGatherFilter → composite`（复用同一 `frameId` 下已执行的 `finalGatherFilter`，由 `NodeFrame.updateBeforeMap` 按节点引用去重，每帧仅跑一次）
     - `seen → ssrTrace → composite`
     - 当 `tracedShadows` 开启时叠加 `prepass → shadowMask → lit → seen`；当 `tracedShadows` 关闭/零投影灯/降级时，`lit` 与 `prepass` 无多余耦合边，`prepass → finalGather → finalGatherFilter → seen` 依然严格成立。
3. **覆盖层语义明确化（`opaque prepass` vs `transmission` / `blend`）**：
   - `FinalGatherNode` 与 `FinalGatherFilterNode` 作用于 **`prepass` 不透明表面层**（`prepass.transparent = false` 仅包含不透明实体，不含透明/透射队列）；
   - `composite()` 内部：
     ```ts
     const covered = i.world.useSplit ? probe.a.mul(i.split) : probe.a
     ```
     仅用 `.mul` 兼容纯数值单测。`transmission > 0` 玻璃在 `lit` 中覆写 `ambient = 0`（`split = 0 → covered = 0`），直接保留玻璃自身着色的同时不把玻璃背后连续不透明墙面抠成双边黑洞；`blend` 叠空天空时 `prepass` 深度为天空（`opaque = 0, split = 0, covered = 0`），叠不透明受光墙时沿用既定 `giSplit` 透明 MRT 约定（在 E2E 中对比叠天空与叠受光墙 + 发光细边 + DOF 的黑白底表现）。
   - `seen` 同步供给**屏内 SSR 命中**；屏外 BVH 补追沿用 `hitShading.shade()` 读取 Q2 加固探针（符合 Epic J1，不递归 FG），并在 `mirror-board` 跨屏边缘实测连续性。

### 4.2 三阶段 Metal ≤ 16 纹理目标预算（须以完整生产图 WGSL 实测核验）

| 着色阶段 | 关键着色器 | 目标纹理绑定 | Metal 上限 | 备注 |
|---|---|---:|---:|---|
| **材质阶段** | `TracedShadowLightingPass` 不透明 GI / 玻璃 | `≤ 9` / `≤ 13` | `≤ 16` | 与 Q4 持平（不透明 `0` 阴影图） |
| **追踪阶段** | `ShadowMaskNode` (`traced_shadow_mask`) | `≤ 4` | `≤ 16` | 与 Q4 持平 |
| **追踪阶段** | `FinalGatherNode` (`traced_final_gather`) | **`≤ 11`**（`6` SBO） | `≤ 16`（`≤ 8` SBO） | 无 LTC/GGX |
| **追踪阶段** | `FinalGatherFilterNode` (`traced_final_gather_filter`) | **`3`**（`0` SBO） | `≤ 16` | `rawGather` + `depth` + `normalPacked` |
| **追踪阶段** | `SSRTraceNode`（导出反射补追） | `16` | `≤ 16` | 与 Q2/Q4 持平 |
| **合成阶段** | `seen` / `composite + fog + aerial + VolumeNode` | **`7`** / **`12`** | `≤ 16` | 跳过 `aoBaked` 比 Q4 **净减 1 张** |

---

## 5. J6 单/双 Pass 隔离降级、精确探针冻结与常量标定

### 5.1 故障路由、多故障重出预算与 UI 提示
- **`gpu.ts`**：
  - `FinalGatherNode.material`（`traced_final_gather`）与 `FinalGatherFilterNode.material`（`traced_final_gather_filter`）均设 `userData.watchPipeline = true`，编译故障首要通过 `watched`（含 `getForRender` 缓存命中）与 `waitWatchedPipelines()` 按实际 `RenderPipeline` 对象身份精准归属；
  - `gpuTestHooks.breakFinalGatherPipeline` 支持 `false | true | 'gather' | 'filter'`，可分别对主 FG 与 3×3 滤波器注入真实 WGSL 校验失败；
  - `internals.onError` 匹配 `/traced_final_gather/` 独立置位 `finalGatherError = true`，暴露 `SceneGPU.finalGatherFailed(): boolean`。
- **`trace/base.ts`**：
  - 抽出纯函数 `isIsolatedPassError(message: string): boolean`：仅当错误明确属于 `traced_shadow_mask`/`traced_final_gather` **且不包含共享缓冲失效特征**（如 `destroyed buffer`、`invalid buffer`、`copyBuffer`/`writeBuffer` 越界/失效等针对 `trace_` 缓冲的报错）时才从 `TraceBase.fail()` 豁免；同一报文同时提及单 pass 标签与已销毁共享 `trace_*` 缓冲时，仍正确触发 `TraceBase.fail()`。
- **`sceneRenderer.ts`（含 `runExportCaptureLoop` 多故障重出预算）**：
  - 新增设备级 `finalGatherDisabled = new WeakSet<SceneGPU>()` 与 `clearFinalGatherDisabled(gpu)`；`Look.finalGather` 纳入 `keyOf`（`+fg`）与 `shapeOf`；
  - `checkFallback()` 同时独立检测 `tracedShadow`、`tracedFinalGather` 与 `tracedFinalGatherFilter`，**单次观测到的全部失败合并锁存并在下一次重建中一次生效**；
  - **整图重试上限**。以进入本次出图时的故障状态为起点，记录每一代导致候选作废的新故障域。阴影、FG（含滤波）与共享底座分别计域，同一代同时失败只重建一次。初始上限为 `2 × frames`，仅当下一代又首次出现另一故障域，才扩至 `3 × frames`。重入同一错误、设备已有的禁用状态都不增加额度。显式设置的 `maxTotalDraws` 始终是硬上限，遵守 `deadline`、`signal` 与 `isLost`。
    - 单域失败 → 至多 `2 * frames`（与 Q4 完全一致）；
    - 先后两域独立失败（如阴影在首代捕获帧失败、FG 在次代捕获帧失败）→ 动态扩至 `3 * frames` 完整交付第三代无混帧降级图；
    - 同帧双失败 → 合并一次重建仅耗 `≤ 2 * frames`；
    - 无新降级域仍反复失败或 `deadline` 先到 → 立即丢弃候选并报错，绝不死循环或返回半成品。
  - 导出帧同步锁存 `built.gi?.setFinalGatherSampleIndex?.(k)`；新增 `gpuTestHooks.fgPassOrderLog`（记录 `prepass`/`shadowMask`/`lit`/`finalGather`/`finalGatherFilter`/`seen`/`ssrTrace`/`composite` 与 `frameId`，保持 Q4 `passOrderLog` 三元组不变）。
- **UI 非技术提示（`host/render.ts` / `state/sceneStore.ts` / `SceneEditor.tsx` / `panels/RenderPanel.tsx`）**：
  - `Shooter` 新增只读 `finalGatherFallback?: boolean`；
  - `sceneStore.ts` 保留 `SHADOW_FALLBACK_NOTICE` / `nextShadowFallbackNote`，新增 `FINAL_GATHER_FALLBACK_NOTICE`（「本次出图已改用探针近似间接光照，屏幕外反射与光追阴影仍可用」）、`TRACED_BOTH_FALLBACK_NOTICE`（「本次出图已改用常规阴影与探针近似间接光照，屏幕外反射仍可用」）、`nextFinalGatherFallbackNote` 与聚合函数 `tracedFallbackNotice(shadow, fg)`；`RenderPanel.tsx` 单行呈现，下次干净 `lit` 导出自动清除。

### 5.2 精确按体积与曝光身份冻结探针 + `engines.ts` 标定
- **`SceneRenderer` 探针冻结修复**：
  - 将 `private warmed = false` 改为 `private warmedVolume: { volume: ProbeVolume; preExposure: number } | null = null`；
  - `warm()` 结束后仅在 `probes.warm` 为真时记 `this.warmedVolume = { volume: probes, preExposure: frame.preExposure ?? 1 }`；
  - `render()` 仅当 `this.warmedVolume !== null && this.warmedVolume.volume === probes && probes.warm && this.warmedVolume.preExposure === (frame.preExposure ?? 1) && (gpuTestHooks.probeAfterWarm ?? PICTURE_AFTER_WARMUP) === 'freeze'` 时跳过 `probes.step()`；若 `probesFor()` 替换冷体积或 `preExposure` 变化，立即解除冻结正常更新。
- **`engines.ts`**：
  - `worldNs`: `14 → 22`；`PICTURE_AFTER_WARMUP`: `'update' → 'freeze'`；`slack`: 维持 `8`（Epic U8 延期限制，不降采样）。

---

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/src/creative-scene/render/trace/hit.ts` | 修改 | 一阶采集、二跳与二次命中阴影 |
| `frontend/src/creative-scene/render/trace/base.ts` | 修改 | 区分共享资源与独立 pass 故障 |
| `frontend/src/creative-scene/render/traced/sampling.ts` | 修改 | 确定性余弦半球采样与独立样本槽 |
| `frontend/src/creative-scene/render/traced/finalGather.ts` | 新增 | 辐照度采集、双边滤波及资源所有权 |
| `frontend/src/creative-scene/render/realtimeGI.ts` | 修改 | 双路供给、覆盖语义和旧路径回退 |
| `frontend/src/creative-scene/render/sceneRenderer.ts` | 修改 | 管线身份、采样、冻结及整图重试 |
| `frontend/src/creative-scene/render/gpu.ts` | 修改 | 故障归属、验证栅栏与测试钩子 |
| `frontend/src/creative-scene/render/engines.ts` | 修改 | 探针策略与时限估算 |
| `frontend/src/creative-scene/host/render.ts` | 修改 | 导出预算和降级状态 |
| `frontend/src/creative-scene/state/sceneStore.ts` | 修改 | 降级提示的状态转换 |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 透传最近一次出图状态 |
| `frontend/src/creative-scene/panels/RenderPanel.tsx` | 修改 | 展示与清除提示 |
| `frontend/scripts/creative-scene-final-gather.test.ts` | 新增 | 采样、滤波与组合验证 |
| `frontend/scripts/creative-scene-builds.test.ts` | 修改 | 独立故障、预算与冻结 |
| `frontend/scripts/creative-scene-gi.test.ts` | 修改 | 合成、出图估算与回退 |
| `frontend/scripts/creative-scene-trace.test.ts` | 修改 | 几何命中及底座故障语义 |
| `frontend/scripts/creative-scene.e2e.mjs` | 修改 | 真实 GPU、画质、性能对照与回归 |

## 6. 分层验证与验收矩阵

| 层级 | 测试文件 / 入口 | 核心覆盖与通过判据 |
|---|---|---|
| **纯单元测试** | `frontend/scripts/creative-scene-final-gather.test.ts`、`creative-scene-gi.test.ts`、`creative-scene-trace.test.ts` | `cosineHemisphereCPU/TSL` 单位长度、正半球、强法线贴图下低于几何面计 `0` 的无偏数值积分验证；CP-R2 槽 `16` 隔离；3×3 高斯双边核精确衰减（`relZ ≤ 0.01 → ≥ 0.88`、`0.02 → ≈ 0.607`、`≥ 0.08 → < 0.001`、90° 法线 `0`、天空/越界 `0`）；`composite` `useSplit = true`；`gatherOne` 强制 `V = nGeom` 与类型联合约束；`worldNs = 22` + `freeze` 核算；`isIsolatedPassError` 三类报文路由；`tracedFallbackNotice` 全状态迁移。 |
| **整图恢复与冻结单测** | `frontend/scripts/creative-scene-builds.test.ts` | 单 pass `traced_final_gather` 与 `traced_final_gather_filter` 失败（含缓存命中）、阴影→FG 与 FG→阴影先后双降级、同帧双降级合并重建、deadline 先到弃图；`warmedVolume` 在不同 EV 双机位、同体积单 pass 重建、冷体积替换下的精确行为。 |
| **本机 Metal — DAG 图序、绑定与零泄漏** | `frontend/scripts/creative-scene.e2e.mjs`（`SCENE_E2E_Q5_ORDER=1`） | 生产 `openShooter` 覆盖阴影开/关/零灯/阴影降级重建/同 shooter 切 HDRI + FG 降级后复拍/满预算 8 灯+3 贴图+`clip`+玻璃+W5/连续 3 轮多机位：按 `frameId` 核验 DAG 序且每生产者每帧仅执行 1 次、`seen` 与外层 `composite` 读当帧结果；无 `SSGINode`/`probeLight`；真实生产图 WGSL `traced_final_gather ≤ 11/16` (`≤ 6/8` SBO)、`filter ≤ 3/16`、三阶段全着色器 `≤ 16/16`、`0` GPU 错误；第 2/3 轮 `renderTargets`/`textures`/`programs` 零泄漏；同步复跑 Q4 `q4-order-budget`。 |
| **本机 Metal — AC-2 / AC-4 / AC-5 与滤波对照** | `frontend/scripts/creative-scene.e2e.mjs`（`SCENE_E2E_Q5_QUALITY=1`） | 用 `gpuTestHooks.finalGatherCapture` 采集生产 `FinalGatherFilterNode` 有效帧（`k >= 0`）线性 RGB 均值，与同分辨率/曝光/掩码/ROI 的 `probeCheck(..., { bounces: 16, terminal: 'zero' }).reference` 对照（附负控确认 FG 关闭/置零必判不通过）；同射线/抖动/曝光对照逐帧滤波 vs 累积后 `F(mean(E_k))`（16f/64f 接触 ROI、高亮离群点、镜中镜、透明细边）；覆盖 `thin-wall`、`dark-room`、`grounded-objects`、`color-bleed-detail`（含棋盘锐度）、`cornell`、`backlit-room`、`mirror-board`（含跨屏边缘与中粗糙金属）、同法线高反差深度边、强法线贴图斜光、架空 `plane@1` 夹灯与二次命中面、`DoubleSide` 背面、`clip` 镂空与 Tier-2 代理（`3 mm`）；产出 Q4 vs Q5 并排图与 2K 重绘对照包。 |
| **本机 Metal — AC-7 噪点、透明与 J6 故障** | `frontend/scripts/creative-scene.e2e.mjs`（`SCENE_E2E_Q5_COMPAT=1`） | 最终成片平坦哑光区 64f `≤ 5%` / 16f `≤ 8%`；隐藏标签页默认 `freeze` 连续双次多机位 `maxChDiff = 0`；透明背景（玻璃 + `blend` 叠天空/叠受光墙 + 发光细边 + DOF，黑白底复合）零黑边、空天空精确零、`nonFinite = 0`、`badPremul = 0`；`Frame.ao` 在 FG 下无操作、降级后恢复；WebGL2 零回归；真机分别注错 `breakFinalGatherPipeline = 'gather'` 与 `'filter'` 及缓存命中复用，核验 `finalGatherFallback = true`、`shadowFallback = false`、`world = true`、RenderPanel 非技术提示与无混帧重出。 |
| **本机 Metal — AC-8 M4 Pro 性能** | `frontend/scripts/creative-scene.e2e.mjs`（`SCENE_E2E_Q5_PERF=1`，串行单进程） | 完整 `shoot()` 实测 M4 Pro 2K 64f 参考 `≤ 12 s`、1K 16f `render_view ≤ 3 s`、2× 视口暖 `p50 ≤ 25 ms`；压力出图按下方口径保存数据，执行绝对时限与无降级断言。 |
| **仓库门禁** | `make check-frontend` → 合回前主检出 `make check-merge` | 全绿 0 error。 |

### 6.1 压力场景的计时与对照

按[夹具和计时复核](../../../2026-10-24-scene-performance/discovery/research/scene-stress-geometry-and-timing.md) 保留 Q4 机位、几何和编码方式。使用相同预曝光、固定光源与相机抖动。对照组分别为 Q4（FG 关、阴影开、持续更新探针）与 Q4 关闭光追阴影。Q5 开启 FG 与阴影、预热后冻结探针。每组恢复测试开关，避免设备锁存跨组污染。

- `traceReadyMs` 单列。以预热开始至最终捕获完成的墙钟为 `shootMs`，包含 64 帧探针预热、管线准备、2 帧稳定、64 帧有效累积、重出与编码。另报打开到首图总时间、首绘 CPU、逐通道 draw 和面数、可用的 GPU 时间与视口 p95。诊断读回单独运行。
- 先保存逐轮结果，再断言 `shootMs <= 35000`、`tier === 'full'`、两项追踪均启用且未回退、有效样本恰为 64。Q4 数据仅作对照。超标时保留失败证据并定位，禁止用超时预算、减样、缩图或改几何避免红灯。
