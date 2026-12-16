# Change 详细设计：Q2 `scene-probe-leak-hardening`

## 继承的设计

- 继承已批准 Epic **`scene-render-quality` 基线 v1**（`designBinding.version = 1`，绑定条目：`设计上下文`、`领域模型与业务规则`、`架构设计`、`技术选型`、`关键机制`、`验证与交付`；`delivers: []`）。
- 审计、历史实测与评审修订依据：
  - `../../discovery/research/gi-blur-leak-and-lumen-gap.md`（§2 薄墙漏光 6 层根因与历史反证）；
  - `.lti/features/2026-10-23-scene-world-space-gi/features/2026-10-26-scene-probe-gi/discovery/research/evidence/ac-s2-2.md`（S2 探针调参基线与短 AO 实测）；
  - Q1 沉淀教训：`ssr-trace-16-tex-cap-and-raw-cover-rnoise`、`three-rttnode-floor-vs-round-fractional-dpr`、`tsl-texturesize-ivec2-webgl2-glsl300`；
  - 本稿已吸收 2026-12-07 `codex gpt-6.2-astra`（`high`）需求+设计评审全部 P0/P1/P2 有效修订项（废除吞噬合法光的 `spatialCoverage`、拆分 `DoubleSide` 背面着色与实体内部语义、修正第 8 帧先关后移与新位历史错配、分层 FP32/FP16 数值门槛与零向量守卫、将 `DFGLUT` 提前至分支外并按 12/16 重计预算、经 `giEnvSpec.a` 对齐材质真实间接高光与 AO、统一 `normalFlat` 与双静态 MRT 零 WebGL2 写开销、`probeLight` 分数 DPR `Math.round` 对齐及参考尾差收敛检验）。
- **物理边界**：Q2 负责探针层协议、法线、深度矩、重定位与交互粗糙去蓝；0.25–1 m 探针网格对 2 cm 远距薄墙（`@level2`）与 `cornell` 0.6 m 凹角的逐像素可见性上限归属 Q5 Final Gather。Q2 严禁以压暗合法反弹换取漏光数字。

## 领域模型与业务规则

本子项不新增场景文档字段或后端领域实体，只明确探针层与屏幕高光回退的内部数值契约与不变量：

1. **线性历史与编码图集双轨不变量**：
   - `ProbeData.irradiance`（FP32 `instancedArray`）始终存储线性存储单位辐照度（乘以 `toStored = sEnv / preExposure`），保证 `ProbeVolume.inspect()` / `means()` 与 AC-S2-3 语义不变；
   - `ProbeData.atlases.irradiance`（RGBA16F，含 1 纹素八面体边界）在全部写入点（`updateKernel`、`rescaleKernel` 及 `storeTile` 折边/四角拷贝）统一经 `encodeIrradiance(E)` 写入；
   - `lookup.ts` `levelAt` 在单级 8 探针加权后、返回 `probeIrradiance` 执行跨级联混合与 `toExposed` 曝光换算前完成逆向解码，保证跨级联混合与曝光换算严格线性；**线性编码（`γ = 1`）保留为可胜出的生产候选**。
2. **归一化深度矩与零向量不变量**：
   - 共享最大深度系数 `PROBE_MAX_DISTANCE_FACTOR = 1.5 * Math.sqrt(3)`（`farthest = spacing * PROBE_MAX_DISTANCE_FACTOR`）；
   - `ProbeData.depth` 与 `depthAtlas` 存储归一化距与平方矩 `(E[u], E[u²]) ∈ [0, 1]²`（`u = min(dist, farthest) / farthest`）；
   - 查询端用未钳位 `dNorm = length(fromProbe) / farthest`、非负方差 `max(m.y - m.x², 0)` 与安全分母 `max(variance + diff², 1e-12)`；对 `probe == biased` 与 `probe == P` 零向量退化提供有效单位方向回退，绝不向 `octEncode` 或 `normalize` 传入零向量。
3. **几何面法线 vs 查询方向分离**：
   - `nGeom`（三角面几何法线，朝向观察者/射线）：专用于采样点空间偏移与探针正背面权重判定；
   - `queryDir`（漫反射传着色法线 `n`，粗糙光泽回退传弯曲反射方向 `r`）：专用于八面体辐照度图集采样。
4. **能量守恒的 `coverage` 与环境回退契约（修订 P0-1）**：
   - `probeIrradiance` 严格只返回由有效探针实际累加得到的 `(pre, coverage)`，其中 `coverage = 1 - rest`，置信度至多在 `c_level` 计入一次（绝不在 `stored` 与 `c_level` 重复衰减，亦不引入覆盖真实 `coverage` 的 `spatialCoverage` 伪遮天项）；
   - 所有消费端统一遵守线性守恒合成 `pre + (1 - coverage) * fallback`（`probeLight` 输出 `vec4(pre / max(coverage, 1e-6), coverage)`，在 `composite` 中乘回 `coverage` 代数精确还原 `pre + (1 - coverage) * A_env * ao`；`rayKernel` 与 `hit.ts` 直接计算 `pre + (1 - coverage) * E_env`）；
   - **五组冻结边界用例**（实施与验收逐项手算核对）：
     1. 成熟封闭暗室（室外强物理天空）：各级室内有效探针正常覆盖 `coverage ≈ 1`、`pre ≈ 0`，`1 - coverage ≈ 0` 不漏入 `A_env`；
     2. 室外墙脚（部分覆盖，例 `c = 0.25, E = 1, E_env = 1`）：`pre = 0.25`，合成输出 `0.25 + 0.75 * 1 = 1.0`（绝不丢 75% 光）；
     3. 半热细级（`c_0 = 0.5`）+ 成熟粗级（`c_1 = 1.0`）：`rest` 从 `0.5` 传给粗级后清零，输出 `0.5 * E_0 + 0.5 * E_1`、`coverage = 1.0`；
     4. 全关闭/无数据（全部覆盖级联的局部探针均 `a.w < 0` 或未初始化）：诚实视作「无有效探针数据」（`coverage = 0`）回退至环境，不把 `a.w < 0` 误作遮天证据；
     5. 盒外（超出最大级联盒，`fade = 0`）：`coverage = 0`，平滑回退至环境天光 `A_env`。
5. **三类几何背面语义分离（修订 P0-2）**：
   - `FrontSide` 背面：不透明遮挡光路、`L = 0`、`front = 0`、`t = -dist`；
   - `DoubleSide` 背面：按朝向光线的法线正常着色（发射/反弹合法光照）、`front = 1`（`probeCheck` 正常计入），仍以 `t = -dist` 保留原始几何绕序供闭合判定；
   - 实体内部 `enclosed`：仅当射线多方向（含对向半球足够占比）被背面围合时成立（不以 `doubleSided` 作为非闭合证明）；仅在 `enclosed === true` 时才压缩背面深度距 `0.2×` 并在新位置采样后关闭探针，开放空间内的单/双面薄片背侧取真实距 `abs(r)` 且保持启用。

## 模块职责与协作

```mermaid
flowchart LR
  subgraph Probes["DDGI 探针层 (render/probes/)"]
    ENC[encoding.ts<br/>JS + TSL 统一编码/解码<br/>归一化深度矩与安全 Chebyshev]
    CAS[cascade.ts<br/>PROBE_MAX_DISTANCE_FACTOR]
    KRN[kernels.ts<br/>update / rescale 统一编码<br/>先判 enclosed 再写深度矩<br/>移动清年龄 + 新位采样后再关]
    LKP[lookup.ts<br/>probeIrradiance P, nGeom, queryDir, V<br/>能量守恒 pre/coverage · 零向量守卫]
    ENC --> KRN
    ENC --> LKP
    CAS --> KRN
    CAS --> LKP
  end

  subgraph Screen["屏幕与追踪消费端 (render/)"]
    PRE[realtimeGI.ts prepass<br/>双静态 MRT: world 时增 RGBA8 normalFlat geomNormal<br/>无 world / WebGL2 零新增带宽]
    SPLIT[giSplit.ts<br/>giEnvSpec.a 写材质真实高光响应缩放<br/>0 = 未拆分/玻璃/零高光]
    PL[probeLight pass<br/>Math.round RTT · 6/16 纹理 · 传 nGeom, n]
    MRG[mergeReflectWithEnv 1× CSS<br/>分支外 DFGLUT · 12/16 纹理<br/>envSpec.a > 0 & r >= 0.5 查 E r / π + 复用 probes.probe / π]
    HIT[trace/hit.ts<br/>surfaceHit 透出 nGeom<br/>DoubleSide 背面正常着色 · 修正 r 误用]
    PRE --> PL
    PRE --> MRG
    SPLIT --> MRG
    LKP --> PL
    LKP --> MRG
    LKP --> HIT
    PL --> MRG
    MRG --> DN[TemporalReproject + RecurrentDenoise<br/>SSRTraceNode.js 0 改动 · 重计完整编译 <= 16/16]
  end
```

| 模块 | 新增/变更职责 | 非职责 |
|---|---|---|
| `render/probes/encoding.ts`（新建） | 导出 JS 与 TSL 同源的编码/解码纯函数（`linear`、RTXGI `γ/2`+平方、跨探针 `avg^γ`，带 `0 → 0` 守卫）与归一化深度矩/安全 Chebyshev 纯函数 | 不持有 GPU 状态或管线资源 |
| `render/probes/cascade.ts`（修改） | 导出共享常数 `PROBE_MAX_DISTANCE_FACTOR = 1.5 * Math.sqrt(3)` | 不修改级联间距或轮转周期 |
| `render/probes/kernels.ts`（修改） | `rayKernel` `indirect` 透传 `(P, nGeom, n)`；`updateKernel` 与 `rescaleKernel` 保持 FP32 历史线性、图集写入统一经 `encodeIrradiance`（覆盖 `storeTile` 边界）；`updateKernel` 先以对向半球背面占比判定 `enclosed`（经 1 元素 `workgroupArray` + `workgroupBarrier` 共享），仅 `enclosed` 时缩距 `0.2×`，非封闭薄片取 `abs(r)`；深度矩平方前归一化；64 射线启发式障碍约束重定位（位移统一缩放不扭向、移动即清零历史年龄、第 `RELOCATION_UPDATES` 帧于新位采样后再判 `on = 0`） | 不绑定 BVH 进 `updateKernel`（严守 WebGPU 8 storage buffer 上限） |
| `render/probes/lookup.ts`（修改） | 升级 `probeIrradiance(v, at, geomNormal, queryDir, toward)` 签名与每 builder `setLayout`；`levelAt` 用 `nGeom` 偏移/判面、`queryDir` 采样、归一化深度非负方差 Chebyshev、零向量回退、先解码再跨级联混合与 `toExposed`；严守能量守恒 `(pre, coverage)` | 不负责屏幕合成或高光 BRDF |
| `render/trace/hit.ts`（修改） | `surfaceHit` 与 `Bounce` 透出朝向射线的几何面法线 `nGeom`；修正 `lightAt` 漫反射与光泽回退调用（传 `nGeom` 而非 `r`）；`indirect` 回调升级为 `(P, nGeom, n) => TSLNode`；`bounce` 对 `DoubleSide` 背面正常着色并置 `front = 1`（保留 `t = -dist`） | 不改动光栅光照或材质预设 |
| `render/giSplit.ts`（修改） | 在 `giEnvSpec.a` 写入材质真实间接高光响应相对默认 `DFGLUT` 的标量缩放因子（纳入 `ior`、`specularIntensity`、`sheenEnergyComp` 与材质 `matSpecAO`；玻璃/透明/未拆分及零高光材质为 `0`），0 新增 MRT | 不改变非 `giSplit` 通道（工作台/白模/预览）的材质着色器 |
| `render/realtimeGI.ts`（修改） | 缓存两套模块级静态预通道 MRT（`world !== null` 含 `UnsignedByteType` `normalFlat` `geomNormal`，`world === null` / WebGL2 零新增附件）；`probeLight` 改用 `Math.round` 对齐的 RTT 并传入 `nGeom`；`mergeReflectWithEnv` 将 `DFGLUT` 提至分支外无条件求值（`≤ 12/16` 纹理），按各纹理自身 `ivec2(tex.size()).toConst()` 映射坐标，对 `envSpec.a > 0 && !hit && roughness >= retraceMaxDefault` 接入探针光泽回退并统一乘 `envSpec.a * aoBaked.r`；修正 `retraceBelow.final = 1.01` | 不改动 `SSRTraceNode.js`；不改动导出 `exportAccumulate` 反射链路 |
| `render/trace/checks.ts`（修改） | 同步更新 `probeView`（`:687`）与 `probeCheck`（`:723`）等全部调用点；`probeCheck` 支持 `terminal: 'probes' | 'zero'` 与多跳深度收敛检验、统一 ORM `s.ao` 传输口径、输出暗室绝对亮度与彩色 RGB 偏差；补充真实 FP16 图集编码/`rescale`/深度矩 GPU 校验 | 不修改参考场景业务数据 |
| `render/gpu.ts`（修改） | 为 `probeRegions` 透传 `terminal` / `bounces`；在单变量实验期间提供受控钩子（定档验收前清理废弃实验分支） | 不引入用户可见配置 |

## 关键机制

### 1. 统一辐照度感知编码协议与线性候选保留

- **双轨存储**：
  - `d.irradiance`（FP32）：始终保持线性（`mix(E_new, E_hist, alpha)` 与 `E * rescale` 均在线性空间进行）；
  - `irradianceAtlas`（RGBA16F + 1 纹素八面体边界）：`updateKernel` 与 `rescaleKernel` 统一经 `storeTile(..., vec4(encodeIrradiance(E), 1))` 写出，确保折边、四角与重标定 100% 一致。
- **非负与 `0 → 0` 安全幂守卫**：
  ```ts
  const safePow3 = (x: TSLNode, p: number) =>
    select(x.greaterThan(0), pow(max(x, vec3(1e-30)), vec3(p)), vec3(0))
  ```
- **三种同台候选（Q2-U1 单变量对照，线性可胜出）**：
  - **候选 0（线性基线，`γ = 1`）**：`encode(E) = max(E, 0)`，`decode(avg) = avg`（零非线性能量偏压）；
  - **候选 A（NVIDIA RTXGI 标准，`γ ∈ {3, 5}`）**：写 `safePow3(E, 1 / γ)`，单探针双线性读取后先升幂 `safePow3(tex, γ * 0.5)`，跨 8 探针加权平均 `avg` 后平方 `stored = avg * avg`；
  - **候选 B（跨探针完整 γ 幂，`γ ∈ {3, 5}`）**：写 `safePow3(E, 1 / γ)`，跨 8 探针平均 `avg` 后还原 `stored = safePow3(avg, γ)`；
  - 所有候选均在 `levelAt` 返回前还原至线性 `stored`，随后才进入 `probeIrradiance` 的跨级联混合与 `toExposed` 换算。

### 2. 平方前归一化深度矩、非负方差与零向量守卫（修订 P0-3）

```text
写入 (updateKernel):
  farthest = spacing * PROBE_MAX_DISTANCE_FACTOR   // 1.5 * sqrt(3)
  dist     = min(r < 0 ? (isEnclosed ? -r * 0.2 : -r) : r, farthest)
  u        = dist / farthest                       // 严格 ∈ [0, 1]
  moments += vec2(u, u * u) * pow(max(dot(along, rayDir), 0), 50)

查询 (lookup.ts levelAt):
  toProbeVec = probe - P
  toProbeLen = length(toProbeVec)
  dirToProbe = select(toProbeLen > 1e-6, toProbeVec / max(toProbeLen, 1e-6), nGeom)
  side       = select(toProbeLen > 1e-6, dot(dirToProbe, nGeom) * 0.5 + 0.5, 1.0)

  fromProbe  = biased - probe
  distLen    = length(fromProbe)
  dirFrom    = select(distLen > 1e-6, fromProbe / max(distLen, 1e-6), nGeom)
  dNorm      = distLen / (spacing * PROBE_MAX_DISTANCE_FACTOR)   // 不钳位到 1
  m          = texture(depth, atlasUV(dirFrom, ...)).level(0)
  variance   = max(m.y - m.x * m.x, 0)
  diff       = dNorm - m.x
  cheb       = select(distLen <= 1e-6 || dNorm <= m.x, 1.0, variance / max(variance + diff * diff, 1e-12))
```

- **三层数值校验口径（AC-Q2-1）**：
  1. **FP32 算法层**：常量光场 `< 1e-5`；单一距离 `variance === 0`，`dNorm > u0 ⇒ cheb === 0` 有限；
  2. **真实 binary16 FP16 图集往返层**：常量光场（含边界）相对误差 `≤ γ · 2⁻¹⁰`（`0 → 0` 精确无 NaN）；非单位曝光（如 `preExposure ≠ 1`）下 `rescaleKernel` 连续 `×100 / ×0.01` 往返后线性历史与解码查询一致；单一距离 FP16 方差落在 `[0, 5e-4]` 且带外遮挡（如 `dNorm = u0 + 0.2`）有限低权重；
  3. **零向量退化层**：`probe == P` 与 `probe == biased` 无 NaN，给出确定有限权重。

### 3. 几何面法线解耦与双静态 MRT（修订 P1-3）

- **屏幕预通道（`realtimeGI.ts`）**：
  - 构造与 BVH `hit.ts:633` `face` 语义一致的三角面几何法线（含退化面与负缩放定向保护）：
    ```ts
    const rawFlat = positionView.dFdx().cross(positionView.dFdy()).toVar()
    const viewDir = positionView.negate()
    const flatOriented = select(dot(rawFlat, viewDir).lessThan(0), rawFlat.negate(), rawFlat)
    const fallbackGeom = Fn((builder: { isFlatShading(): boolean }) =>
      builder.isFlatShading() ? normalViewGeometry : negateOnBackSide(normalViewGeometry)
    )()
    const geomNormalView = select(length(rawFlat).greaterThan(1e-6), normalize(flatOriented), fallbackGeom)
    ```
  - 缓存两套模块级静态 MRT：
    - `prepassOutputsBase = mrt({ output: vec4(packNormalToRGB(normalView), roughness), velocity })`（`world === null` 与 WebGL2 沿用，零新增带宽）；
    - `prepassOutputsWithGeom = mrt({ output: ..., velocity, geomNormal: vec4(packNormalToRGB(geomNormalView), 1) })`（`world !== null` 使用，设 `prepass.getTexture('geomNormal').type = UnsignedByteType`，0 新增 draw call，经核查 Three r186 `PassNode.js:802` 仅覆写默认 `output` 类型）。
  - `probeLight` 同步改用与 `createRoundedSpecInput` 同源的 `Math.round` 对齐 RTT，读同像素离散深度与 `geomNormal` 转世界空间后归一化（极端退化回退至 `n`），传入 `probeIrradiance(world.probes, P, nGeom, n, V)`。
- **BVH 命中端与全部 6 处现有调用点**：
  - `surfaceHit` 与 `Bounce` 透出 `nGeom = select(dot(face, dir).greaterThan(0), face.negate(), face).toVar()`；
  - 同步更新全部 6 处现有调用点：`kernels.ts:112`、`realtimeGI.ts:560`、`hit.ts:598`、`hit.ts:599`（修掉把 `r` 当偏移/背面法线的缺陷）、`checks.ts:687`、`checks.ts:723`，加新增的 `mergeReflectWithEnv` 共 7 处，并更新每 builder `setLayout` 为 4 个 `vec3` 输入 `(P, nGeom, queryDir, V)`。

### 4. 交互视口粗糙反射探针光泽回退与材质高光守恒（修订 P0-4、P0-5、P1-4、P1-5）

- **`giSplit.ts` 零新增 MRT 传递材质真实间接高光缩放（P0-5）**：
  - 利用 [giSplit.ts:175](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/giSplit.ts#L175) 当前闲置写死为 `1` 的 `giEnvSpec.a`（`HalfFloatType`）：
    - 在 `installGISplit` 中复用 `model.computeMultiscattering` 计算材质真实间接高光（含 `ior`、`specularIntensity`、`specularColor`、`iridescence`、`metalness`、`sheenEnergyComp` 与 [PhysicalLightingModel.js:875-895](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/node_modules/three/src/nodes/functions/PhysicalLightingModel.js#L875-L895) 同源的材质 `matSpecAO`）；
    - 将其亮度除以默认 `f0 = mix(0.04, diffuseColor.rgb, metalness)` 多重散射响应亮度，写入 `giEnvSpec.a`（未拆分材质如玻璃/半透明与 `specular_intensity = 0` 材质自然为 `0`）。
- **`mergeReflectWithEnv`（`1× CSS` `HalfFloatType` `createRoundedSpecInput`）**：
  - `world === null`（兼容模式 / 未就绪）：保持 Q1 原 3 纹理路径；
  - `world !== null`（探针就绪的交互视口）：
    1. 每个纹理均按各自 `ivec2(tex.size()).toConst()` 与同一 `centerUV = (vec2(ssrCoord) + 0.5) / ssrSizeF` 离散 `textureLoad`（兼容 `1.25×`/`1.5×` 分数 DPR 零 1px 错位）；
    2. **在 `If(needGlossy)` 之前无条件求值并 `.toConst()`**：读取 `reflectTex`（得 `r`，`hit = r.a < MISSED`）、`envSpec`（得 `envSpecRgb` 与 `specScale = envSpec.a`）、`aoBaked`（得 `screenAO`）、`depth`（`d`）、`normalPacked`（`nView`、`rough`）、`geomNormal`、`base`（`albedo`、`metal`）、`probes.probe`（`probeDiffE`），计算 `P`、`V`、`n`、`nGeom`、`dotNV`、`rDir = normalize(mix(reflect(V.negate(), n), n, pow(rough, 4)))` 及 **`dfg = DFGLUT({ roughness: rough, dotNV }).toConst()`**（彻底杜绝像素分支内隐式导数采样！）；
    3. 判定条件：`const needGlossy = hit.not().and(isSurfaceDepth(d)).and(specScale.greaterThan(0)).and(rough.greaterThanEqual(float(retraceMaxDefault)))`：
       - `specScale > 0` 自动挡住背景、未拆分玻璃/透明像素与 `specular_intensity = 0` 材质；
       - 阈值锚定 `retraceMaxDefault (0.5)`：光滑表面（`< 0.5`）的真天空未命中保留清晰 `envSpec * screenAO`，动画播放切 `retraceMax = 0` 时不让 `0.12–0.5` 表面突变为宽瓣模糊；
       - 导出端同步修正 `retraceBelow.final = 1.01`，使 `roughness === 1.0` 不再被 `SSRTraceNode.js:1082` 严格 `<` 漏掉。
    4. 分支内仅执行 **1 次** `probeIrradiance(world.probes, P, nGeom, rDir, V)`（其内部全为 `.level(0)` / `textureLoad`）：
       - 单散射入射 `radSpec = pre / max(covSpec, 1e-6) / Math.PI`；
       - 多散射入射 `radDiff = probeDiffE / Math.PI`（仅除一次 `π`）；
       - `probeSpec = (radSpec * single + radDiff * multi) * specScale * screenAO`（均匀白环境下与 `envSpecRgb * screenAO` 严格守恒，零双 AO 叠加！）；
       - 输出 `vec4(mix(envSpecRgb * screenAO, probeSpec, covSpec), r.a)`，保留 `r.a = 1e4` 供下游降噪，完整延续 Q1 `B3_unified_env` 无编织纹特性。
  - **材质边界声明**：支持所有默认介电、零高光、自定义 IOR、金属及带独立 ORM AO 的材质；仅对强彩色 `specular_color` 的非常规介电材质采用标量亮度缩放近似。
- **纹理绑定与采样成本核对（修订 P0-4、P1-5）**：
  - `SSRTraceNode.js`：0 行修改，且对内联修改后 `hit.ts` + `probeIrradiance` 的完整编译着色器实测验证严格 `≤ 16/16`；
  - `probeLight`：`6 / 16`；
  - `mergeReflectWithEnv`（`world !== null`）：`12 / 16`（11 张显式纹理 + `DFGLUT` 内建 `DFG_LUT`），`world === null`：`3 / 16`；
  - 除绑定数外，在 Metal 2× 实测全屏粗糙 miss、冷编译与运动帧时 P95（因为每个访问级联 8 角含 2 state + 2 atlas 读）。

### 5. 双面着色、障碍距离启发式重定位与历史失效（修订 P0-2、P1-2）

- **`hit.ts:bounce` 背面规则**：
  ```text
  If (hit.didHit):
    t = travelled + hit.dist
    doubleSided = row(0).y >= 0.5
    If (hit.side < 0 && !doubleSided):
      // FrontSide 单面背面：不着色、阻挡光路、返回负距与 front = 0
      out.L = vec3(0); out.t = -t; out.front = 0
    Else:
      // 正面，或 DoubleSide 背面：按朝向光线的法线正常着色与 front = 1；
      // DoubleSide 背面保留 t = -t 供 updateKernel 闭合判定（非闭合时取 abs(t)）
      shade normally with oriented (n, nGeom, lifted);
      out.t = select(hit.side < 0, -t, t)
      out.front = 1
  ```
- **`kernels.ts:updateKernel` 执行时序**：
  1. 全工作组载入 64 条射线与方向进 `workgroupArray` 并 `workgroupBarrier()`；
  2. **线程 0 预判 `enclosed`**（写入 `workgroupArray('float', 1)` `isEnclosedBuf` 并第二次 `workgroupBarrier()`）：
     - 统计 `backs`（`r < 0`）、最近背面 `(back, backDir)`、最近正面 `(front, frontDir)`；
     - 扫描反向半球 `dot(rayDir, -backDir) > 0.3` 统计 `oppTotal`、`oppBacks`（`r < 0`）、`oppOpen`（`r > 0.25 * s` 或 `MISS`）；
     - `enclosed = (backs > RAYS * 0.25) && (backs > RAYS * 0.6 || (oppTotal > 0 && oppBacks / oppTotal > 0.25) || oppOpen == 0)`（消除单条杂散背面误判，也不以 `doubleSided` 作闭合证明）；
     - `singleSidedBack = (backs > RAYS * 0.25) && !enclosed`。
  3. **64 线程写辐照度与深度矩**：仅当 `isEnclosedBuf[0] > 0.5` 时对负距缩 `0.2×`，否则取真实距离 `abs(r)`（保护开放空间双面薄片深度矩不被扭曲 5 倍）。
  4. **线程 0 执行重定位与历史失效**：
     - 64 射线启发式障碍净空 `clearanceAlong(moveDir)`：前向锥 `dot(rayDir, moveDir) > 0.5` 取最小 `abs(r) * dot(rayDir, moveDir)`（不引入额外 BVH 绑定；含糊狭缝处 `minClear <= near` 时保持原地不动）；
     - `relocationAge < RELOCATION_UPDATES`（第 `0..7` 次）计算候选位移 `delta`：
       - `enclosed`：`delta = backDir * (back + 0.1 * s)`；
       - `singleSidedBack && back < 0.2 * s`：沿 `-backDir` 退让 `max(0, min(0.2 * s - back, (clearanceAlong(-backDir) - back) * 0.5))`；
       - `!enclosed && !singleSidedBack && front < 0.2 * s`：沿 `-frontDir` 退让 `max(0, min(0.2 * s - front, (clearanceAlong(-frontDir) - front) * 0.5))`；
       - **统一缩放至 `[-0.45 * s, 0.45 * s]` 盒内**（沿位移射线求最大可行系数 `tScale ∈ [0, 1]`，`applied = delta * tScale`，绝不逐轴 clamp 扭转方向）；
     - **移动即清旧历史**：若 `length(applied) > 1e-4`，更新 `offset += applied` 并将本帧写出的 `dataAge`、`editAge`、`geometryAge` 重置为 `0`（`stateAtlas` `a.w = 0`，下帧从新位置完整覆写历史，彻底消除「旧位样本挂新偏移」错配）；
     - **新位置采样后再判定关闭（修 off-by-one）**：仅当 `relocationAge === RELOCATION_UPDATES`（第 8 帧——此时已按最终 `offset` 追踪并采样过一轮！）才执行 `on = select(enclosed, 0, 1)`，避免第 7 帧刚脱困就被按移动前的 `enclosed` 误关。

### 6. 收敛固定参考与真正单变量实验顺序（修订 P1-6、P2）

- **固定参考收敛前置核验（`checks.ts`）**：
  - 统一 `bounce()` 的 `DoubleSide` 语义与 ORM `s.ao` 续跳口径（确保参考与被测传输模型一致）；
  - 同一种子在 `cornell`、`thin-wall`、`backlit-room`、`physical-noon` 上对比 `bounces = 6` vs `12`（`terminal = 'zero'`）的尾差与采样噪声；选取尾差 `≤ 2%` 的跳数（必要时取 `10` 或 `12`）作为不可变固定参考；
  - 暗室报告绝对亮度，彩色反弹（`cornell`、`color-bleed-detail`）额外报告 RGB 通道偏差，同时保留 S2 3 跳口径横向对照。
- **逐项单变量实验顺序（每步仅改 1 项，另留 1 个未参与定参的窗洞/窄廊验证视角）**：
  1. **Step 0**：当前基线（含收敛固定参考与 S2 3 跳读数）；
  2. **Step 1**：仅修正 `nGeom` 解耦（含 `hit.ts:599` 反射法线 bug 与 `prepass` `normalFlat`）；
  3. **Step 2**：仅合入归一化深度矩 + `max(m.y - m.x², 0)` + 零向量守卫；
  4. **Step 3**：仅合入双面着色 + 障碍启发式重定位 + 移动清年龄/新位判关；
  5. **Step 4**：感知编码单变量（**线性 `γ=1`** vs RTXGI `γ=3/5` vs 跨探针 `γ=3/5`），必须同时满足暗侧漏光改善与合法亮侧/RGB 不压黑；
  6. **Step 5**：背面保底权重单变量（`0.2` vs `0.05` vs `0.02` vs `0.001`）；
  7. **Step 6**：采样点偏移单变量（`0.5s (0.2n+0.8V)` vs `0.35s` vs `0.4s (0.25n+0.75V)`）；
  8. **Step 7**：小权重地板单变量（保留 `.max(1e-6)` vs 移除/温和 `wConf`，不破能量守恒五用例）；
  9. **Step 8**：对胜出项做 1 次「编码 × 背面权重」交互复核 + 未参与调参的预留视角检验；
  10. **Step 9（独立对照，不作漏光达标手段）**：在无 AO 达标后的锁定版本上，补跑 1 次运动视口短半径世界空间 AO 关/开对照交 owner 决策。

## 局部设计与偏差

- **废除原草稿 `spatialCoverage` 伪遮天**：评审证实强取 `max(irradianceCoverage, spatialCoverage)` 会在室外墙脚与半热态吞噬合法光照；改以严格能量守恒的 `(pre, coverage)` + 五组边界算例约束，若无数据则诚实回退环境。
- **屏幕几何法线改用 `normalFlat` + 双静态 MRT**：对齐 BVH `face` 语义（覆盖平滑倒角/曲面/蒙皮/负缩放），同时在 `world === null`（WebGL2）零新增 MRT 带宽。
- **粗糙反射经 `giEnvSpec.a` 复用光栅真实高光响应**：零新增 MRT 解决 `ior`、`specular_intensity = 0`、材质 `matSpecAO` 与玻璃排除问题；`DFGLUT` 提前至分支外并按 `12/16` 核计预算。
- **短半径 AO / Bent Normal 边界**：明确短 AO 不作为漏光达标手段；不对 `SSGINode.js` 做 Bent Normal fork 膨胀（评估成本/收益写入调研记录即可）。
- **实验参数收口**：定档验收前将胜出配置收敛为静态生产常量，不留死分支。

## 接口与数据契约

- **契约状态：不变**（`delivers: []`）。
- 无任何后端代码、HTTP API、场景文档字段或渲染指纹版本变更（`lightModelVersion` 保持 `lights-v3`，`worldTraceVersion` 保持 `1` 至 Q6 升版）。
- 仅变更前端内部渲染签名：`probeIrradiance(v, at, geomNormal, queryDir, toward)`、`HitShading` `indirect(P, nGeom, n)` 与 `Bounce.nGeom`，以及内部 MRT 通道 `giEnvSpec.a`（高光响应缩放）。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/src/creative-scene/render/probes/encoding.ts` | 新建 | JS+TSL 统一辐照度编码/解码（含线性候选与 `0 → 0` 守卫）与归一化深度矩/安全 Chebyshev |
| `frontend/src/creative-scene/render/probes/cascade.ts` | 修改 | 导出共享常数 `PROBE_MAX_DISTANCE_FACTOR` |
| `frontend/src/creative-scene/render/probes/kernels.ts` | 修改 | `rayKernel` `indirect` 透传 `nGeom`；`updateKernel` 与 `rescaleKernel` 统一编码；先判 `enclosed` 再写归一化深度矩；64 射线启发式重定位、统一缩放防扭向、移动清年龄与新位采样后再判关 |
| `frontend/src/creative-scene/render/probes/lookup.ts` | 修改 | `probeIrradiance(v, at, geomNormal, queryDir, toward)` 签名与 `setLayout`；`levelAt` 解码、非负方差、零向量守卫与能量守恒 `(pre, coverage)` |
| `frontend/src/creative-scene/render/trace/hit.ts` | 修改 | `surfaceHit`/`Bounce` 透出 `nGeom`；修正 `lightAt` 漫反射与光泽调用；`indirect` 升级为 `(P, nGeom, n)`；`bounce` 对 `DoubleSide` 背面正常着色并置 `front = 1` |
| `frontend/src/creative-scene/render/giSplit.ts` | 修改 | `giEnvSpec.a` 写出材质真实间接高光响应缩放（含 `ior`/`specularIntensity`/`sheenEnergyComp`/`matSpecAO`，未拆分与零高光为 `0`） |
| `frontend/src/creative-scene/render/realtimeGI.ts` | 修改 | 双静态预通道 MRT（`world` 含 `UnsignedByteType` `normalFlat` `geomNormal`）；`probeLight` 改用 `Math.round` 对齐 RTT；`mergeReflectWithEnv` 分支外 `DFGLUT`（`≤ 12/16`）+ 纹理独立尺寸映射 + `envSpec.a > 0 && roughness >= 0.5` 守恒光泽回退；`retraceBelow.final = 1.01`（0 改动 `SSRTraceNode.js`） |
| `frontend/src/creative-scene/render/trace/checks.ts` | 修改 | 更新 `probeView`/`probeCheck` 签名；固定参考 `terminal: 'zero'` 深度收敛核验与 ORM `s.ao` 统一、暗室绝对亮度与 RGB 偏差；新增真实 FP16 往返/重标定/深度矩 GPU 校验 |
| `frontend/src/creative-scene/render/gpu.ts` | 修改 | `probeRegions` 透传参数与实验期钩子（定档后精简） |
| `frontend/scripts/creative-scene-probes.test.ts` | 修改 | FP32 算法层 + FP16 舍入模型层 + 零向量退化 + 5 组光照契约数值用例 + 重定位/双面逻辑单测 |
| `frontend/scripts/creative-scene-gi.test.ts` | 修改 | `giEnvSpec.a` 高光缩放、`prepass` 双静态 MRT、`probeLight` 分数 DPR `Math.round`、`mergeReflectWithEnv`（含 `DFGLUT` 分支外）WGSL/GLSL 编译与完整 `SSRTraceNode` 纹理绑定上限守卫 |
| `frontend/scripts/creative-scene.e2e.mjs` | 修改 | 收敛固定参考单变量实验入口、四类几何重定位+双面着色验证、均匀白环境高光守恒与室内粗糙去蓝/窗外镜面/粗糙度渐变带/播放切换验收、三项存量草稿复测 |

## 验证与交付

1. **自动化单测与静态守卫（AC-Q2-1、AC-Q2-6）**：
   - `creative-scene-probes.test.ts`：FP32 恒等/零方差、binary16 量化带、零向量退化、5 组 `coverage` 光照边界数值算例、重定位启发式与新位判关单测；
   - `creative-scene-gi.test.ts`：`giSplit` `giEnvSpec.a` 缩放、双静态 MRT（WebGL2 零新增附件）、`probeLight`/`specInput` 分数 DPR `1.25×`/`1.5×` 尺寸一致、`mergeReflectWithEnv` 分支外 `DFGLUT` 与 WGSL/GLSL 编译、**含修改后 `hit.ts` 的 `SSRTraceNode` 完整着色器实际纹理计数 `≤ 16/16`**、`probeLight ≤ 6/16`、`mergeReflectWithEnv ≤ 12/16`；
   - `make check-frontend`（`oxlint`、`tsc -b`、`vite build`、全量前端单测）。
2. **本机 Metal GPU 串行实测与单变量实验（AC-Q2-2 ~ AC-Q2-6）**：
   - **参考收敛核验与单变量实验**：先验 `6` vs `12` 跳尾差锁定固定参考，按 §6 Step 0–Step 9 串行跑测并在 `discovery/research/q2-experiments.md` 记录暗侧漏光、合法亮侧、RGB 偏差与预留视角结果；锁定配置并保存 `discovery/research/q2-baseline.md`；
   - **四类几何重定位 + 辐照度验收**：2 cm 墙（墙内脱困 + 室内留原侧）、零厚 `FrontSide` 隔断、零厚 `DoubleSide` 亮色/自发光薄片、闭合实体盒（`FrontSide` + `DoubleSide`）及窄廊/夹角，分别在第 8 帧前后与几何编辑重开后同时读回 `offset`/`on` 与两侧辐照度；
   - **反射守恒与视觉验收**：均匀白环境材质对照（默认介电、`specular_intensity = 0`、非默认 `ior`、金属、独立材质/屏幕 AO）、封闭室内粗糙去蓝、窗外镜面、`0.3–0.8` 粗糙度连续带、播放切换、玻璃与透明背景及 `SCENE_E2E_PROBE_MIRROR` 命中来源对照；
   - **设备与回归验收**：Metal 2× 全屏粗糙 miss / 冷编译 / 运动帧时 P95、强制 WebGL2、奇数尺寸 `1.25×`/`1.5×` DPR、`AC-S2-1` 转视角、`AC-S2-3` 编辑收敛、隐藏标签页双次导出逐像素一致；合回前主检出 `make check-merge` 全绿。
3. **默认启用门控与回滚策略**：只有薄墙暗侧改善、合法亮侧/RGB 保真与 2× 帧时三项同时达标才锁定默认启用；全部改动局限于前端渲染模块，无后端或指纹变化，可按单笔分支干净回退。

## 未决事项

| # | 问题或假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| Q2-U1 | 辐照度图集编码选线性（`γ = 1`）、RTXGI（`γ/2`+平方，`γ = 3/5`）还是跨探针 `avg^γ` | `probes/encoding.ts`、`kernels.ts`、`lookup.ts` 最终编码常数 | Q2 单变量实验同时考核暗侧止漏与合法亮侧/RGB 保真后锁定（线性保留为可胜出候选） | Q2 实施前半程 |
| Q2-U2 | 背面保底权重、采样点偏移与小权重地板的最优值及「编码 × 背面权重」交互 | `probes/lookup.ts` 权重与偏移常量 | Q2 单变量矩阵 + 交互复核 + 预留视角检验后锁定 | Q2 实施前半程 |
| Q2-U3 | 在无 AO 达标的前提下，运动交互视口是否开启轻量短半径世界空间 AO（0 新增 pass，不改导出，不做 Bent Normal fork） | `realtimeGI.ts` 交互视口探针漫反射合成 | Q2 产出独立关/开对照数据与截图交 owner 拍板 | Q2 验收前 |
| Q2-U4 | 存量草稿 issue（`scene-probe-thin-wall-bias`、`scene-probe-mirror-grazing-dots`、`scene-gi-box-room-mirror`）的归并/取消结论 | Epic U12 存量清理 | Q2 验收时附三项复测实证由 owner 决策 | Q2 验收后 |
