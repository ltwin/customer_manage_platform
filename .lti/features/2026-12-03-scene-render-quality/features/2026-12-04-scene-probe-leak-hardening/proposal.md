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

## Why

Q2（`scene-probe-leak-hardening`）是已批准 Epic `scene-render-quality`（基线 v1，`designBinding.version = 1`）的第二个 P0 串行子项，承接已完成集成的 Q1（`scene-gi-sharpness-aa`），在不牺牲合法反弹光照与能量守恒的前提下，修正世界空间 DDGI 探针层的协议缺陷、几何语义错配与粗糙反射断层，并为后续 Q5 逐像素 Final Gather 提供干净的二阶及以上多反弹底座：

1. **探针层错侧取光、协议漂移与薄墙/薄片漏光**：
   - 查询端混用带法线贴图的着色法线做偏移与背面判别，且 [hit.ts:599](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/trace/hit.ts#L599) 把反射方向 `r` 错作偏移/背面法线；
   - `updateKernel` 与 `rescaleKernel` 缺少统一编码协议；FP16 深度矩存未归一化 `(d, d²)` 且方差用 `abs(m.x² - m.y)` 翻正负舍入误差；
   - `hit.ts:770` 将所有 `side < 0`（含合法 `DoubleSide` 双面薄片背侧）判黑并缩距至 `0.2×`，重定位未约束候选位移方向障碍距离且在第 8 帧按移动前状态关停探针、发布新位置时未失效旧历史，导致薄墙、单面隔断与双面薄片漏光或背侧算黑。
2. **交互视口粗糙表面屏幕外反射泛天蓝**：视口中 `retraceBelow.interactive = 0.5` 对 `roughness >= 0.5` 不走 BVH 补追，SSR 未命中时在 Q1 `mergeReflectWithEnv` 中退回无遮挡天光 `envSpec * ao`，使封闭室内粗糙地板、墙面与阴影金属架呈现冷蓝断层（另导出端 `retraceBelow.final = 1` 因 `SSRTraceNode.js:1082` 严格 `<` 漏掉了 `roughness === 1.0`）。

> **与 Q5 的物理边界声明**：Q2 解决的是错侧法线/反射向量、深度矩与方差数学缺陷、重标定协议、单/双面薄片与重定位缺陷及室内粗糙去蓝；0.25–1 m 粗探针网格无法保证 2 cm 薄墙远距（`@level2` 1 m 格）与 `cornell` 0.6 m 凹角的逐像素可见性，后者由 Q5 逐像素 Final Gather 彻底解决。**Q2 严禁以压暗合法反弹或吞噬环境光来硬凑漏光数字，默认启用须同时满足「暗侧漏光改善 + 合法亮侧/彩色渗色能量保真 + 帧时不退化」。**

## What Changes

1. **统一线性 FP32 历史与编码图集读写协议（`probes/encoding.ts`、`kernels.ts`、`lookup.ts`）**：
   - 保持 FP32 历史缓冲 `d.irradiance` 严格为线性单位（兼容 `volume.inspect()`/`means()` 与 AC-S2-3）；
   - `updateKernel`、`rescaleKernel` 与 `storeTile` 八面体边界共用带非负与 `0 → 0` 守卫的编码函数；查询端在 `levelAt` 内先解码还原至线性存储值，再做级联覆盖混合与 `toExposed` 曝光换算；
   - **保留线性编码（`γ = 1`）作为可胜出的正式候选**，与 NVIDIA RTXGI `γ/2`+平方及跨探针 `avg^γ` 候选同台单变量实测。
2. **FP16 深度矩平方前归一化、非负方差与零向量守卫（`cascade.ts`、`kernels.ts`、`lookup.ts`）**：
   - 共享 `PROBE_MAX_DISTANCE_FACTOR = 1.5 * Math.sqrt(3)`，写入 `(E[u], E[u²]) ∈ [0, 1]²`（`u = min(dist, farthest) / farthest`）；
   - 查询用未钳位 `dNorm = length(fromProbe) / farthest`、非负方差 `max(m.y - m.x², 0)`、安全分母及重合点单位方向回退（杜绝 `octEncode(0)` 与 `normalize(probe - P)` `0/0` NaN）；
   - 分层数值单测（FP32 算法层 + 真实 binary16 FP16 舍入往返层 + 带外遮挡与零向量退化层），覆盖常量光场、非单位曝光下 `rescale` 往返与单一距离方差。
3. **几何面法线与查询方向解耦（`lookup.ts`、`hit.ts`、`kernels.ts`、`checks.ts`、`realtimeGI.ts`）**：
   - 升级 `probeIrradiance(probes, P, nGeom, queryDir, V)` 并同步更新全部 **6 处**现有调用点与每 builder `setLayout`；
   - 预通道采用两套模块级静态 MRT 缓存：`world !== null` 时新增 `UnsignedByteType`（4 B/px、0 新增 draw call）`geomNormal` 附件，写出朝向观察者定向的真实三角面几何法线 `normalFlat`（退化面回退 `negateOnBackSide(normalViewGeometry)`），与 BVH `hit.ts:633` `face` 语义完全一致；`world === null`（含 WebGL2）沿用原 2 附件 MRT 零额外写带宽；
   - BVH `surfaceHit` 与 `Bounce` 透出 `nGeom`，修正 `hit.ts:598-599`（不再把 `r` 当偏移/背面法线）与 `indirect(P, nGeom, n)` 多反弹链路。
4. **双面薄片着色分离、历史失效与障碍距离启发式重定位（`hit.ts`、`kernels.ts`）**：
   - 明确区分三类语义：`hit.ts:bounce` 对 `FrontSide` 背面返回黑与 `front = 0`（阻挡光穿透），对 `DoubleSide` 背面按朝向光线的法线正常着色与 `front = 1`（恢复双面薄片合法反弹与 `probeCheck` 统计），同时保留负距符号供闭合判定；
   - `updateKernel` 在深度矩循环前先用对向半球背面占比阈值判定 `enclosed`（不把 `doubleSided` 当闭合证明，也不被单条杂散背面误判）：仅真正封闭在实体内时对背面缩距 `0.2×`，开放空间内的薄片背侧保持真实距离 `abs(r)` 且不推穿、不误关；
   - 64 射线前向锥障碍距离启发式约束近面推离，位移先统一缩放再受 `[-0.45s, 0.45s]` 限制不扭转方向；探针移动后立即清零旧历史年龄，延后至新位置完成一次实际采样（第 9 帧 / `relocationAge === RELOCATION_UPDATES`）后再判定 `on = 0`，消除「旧位样本 + 新位偏移」错配与第 8 帧刚脱困即误关的 off-by-one 缺陷。
5. **交互视口 `roughness >= 0.5` 探针光泽回退与材质高光守恒（`giSplit.ts`、`realtimeGI.ts`、`engines.ts`）**：
   - **`SSRTraceNode.js` 保持 0 改动**，且对含修改后 `hit.ts` 与探针查询的完整编译着色器实测验证严格 `≤ 16/16` 纹理绑定；修正导出端 `retraceBelow.final = 1.01` 覆盖 `roughness === 1.0`；
   - 利用 `giSplit.ts:175` 当前闲置的 `giEnvSpec.a` 通道写出材质真实间接高光缩放系数（纳入 `ior`、`specularIntensity`、`sheenEnergyComp` 与材质 `matSpecAO`；未拆分像素如玻璃/透明与 `specular_intensity = 0` 均为 `0`，0 新增 MRT）；
   - 扩展 Q1 `1× CSS` `mergeReflectWithEnv`（`probeLight` 同步改用 `Math.round` 对齐的 RTT，各纹理按自身 `ivec2(tex.size()).toConst()` 映射，修复分数 DPR 1px 错位）：在像素分支 `If(needGlossy)` **之前无条件求值 `DFGLUT`**（消除分支内隐式导数采样，总纹理绑定 `≤ 12/16`），仅对 `envSpec.a > 0 && !hit && roughness >= retraceMaxDefault (0.5)` 像素查一次 `E(r)/π` 并复用 `probes.probe.rgb / π`，统一乘 `envSpec.a * aoBaked.r` 实现均匀白环境下与光栅 `envSpec * ao` 能量守恒（光滑镜面真天空不覆盖、播放态不让 `0.12–0.5` 跳变、玻璃不污染降噪历史）。
6. **能量守恒的 `coverage` 契约、收敛固定参考与真正单变量实验（`lookup.ts`、`checks.ts`、`discovery/research/q2-experiments.md`）**：
   - 保持 `probeIrradiance` 能量守恒语义（置信度最多计一次，不将关闭槽 `a.w < 0` 误判为遮天、不强制吞噬室外墙脚或半热态的环境剩余份额），并以 5 组手算边界用例锁定光照契约；
   - `probeCheck` 固定终态参考先做同种子 `6` vs `12` 跳尾差收敛校验与 ORM `s.ao` 口径对齐，以收敛跳数生成固定参考；暗室记绝对亮度，彩色反弹记 RGB 偏差，同时保留 S2 3 跳读数；
   - 彻底拆分单变量实验（逐一验证法线修正 → 深度矩 → 重定位 → 编码[含线性] → 背面保底 → 偏移 → 权重地板），对胜出项复测一次「编码 × 背面权重」交互并预留 1 个未参与调参的验证视角防过拟合。
7. **运动视口短半径 AO 独立对照（不作漏光达标手段）与三项存量草稿复核（Epic U3、U12）**：
   - 先证明无 AO 的 Q2 满足漏光与合法能量双门槛，再提供一次干净的运动视口短半径 AO 关/开对照交 owner 拍板（不做 `SSGINode.js` Bent Normal fork 膨胀）；
   - 复测 `scene-probe-thin-wall-bias`、`scene-probe-mirror-grazing-dots`（含命中来源分解）与 `scene-gi-box-room-mirror`，附实证供 owner 决策处置。

> **契约交付映射**：`delivers: []`（不交付 Epic 目标契约；无后端、快照 schema、HTTP API 或 `worldTraceVersion` 变更）。

## Acceptance Criteria

**AC-Q2-1 分层数值正确性与退化守卫（FP32 + 真实 FP16 + 零向量）**
- **WHEN** 运行探针纯函数单测与 WebGPU 实际纹理往返校验，**THEN**：
  - **FP32 算法层**：常量光场编码/解码相对误差 `< 1e-5`；单一距离深度矩严格 `variance === 0` 且 `dNorm > u0` 时 `cheb === 0` 有限；
  - **真实 FP16 图集往返层**：常量光场（含八面体边界）相对误差落在 binary16 理论界（`≤ γ · 2⁻¹⁰`，`0 → 0` 精确无 NaN）；非单位曝光下 `rescaleKernel` 连续缩放往返后线性历史与解码查询一致无漂移；单一距离 FP16 方差落在量化带 `[0, 5e-4]` 且带外遮挡有效有限；
  - **零向量与重合守卫**：`probe == P` 与 `probe == biased` 时零 `0/0` NaN，输出确定有限权重。

**AC-Q2-2 能量守恒光照契约与无损画质抗漏光（暗侧止漏 + 合法亮侧保真）**
- **WHEN** 经 5 组边界用例（成熟暗室、室外墙脚、半热细级+成熟粗级、全关、盒外）核验 `pre` 与环境回退，并基于收敛固定终态参考（含 `6` vs `12` 跳尾差核验）与预留验证视角完成全部单变量对照实验并锁定胜出配置（线性 `γ=1` 为可胜出候选），**THEN** 薄墙暗侧（含 `thin-wall`、`@level1`、`@level2` 与强天光封闭暗室绝对亮度）较改前基线明显改善，同时 `cornell`、`backlit-room`、`physical-noon`、`color-bleed-detail` 的合法亮侧与彩色渗色 RGB 能量无系统性压暗或色偏，室外墙脚与半热态不丢光，`AC-S2-1` 转视角与 `AC-S2-3` 编辑收敛不退化；owner 并排看图确认通过。

**AC-Q2-3 四类几何重定位与双面薄片合法着色验收**
- **WHEN** 在 2 cm 薄墙（墙内脱困 vs 室内留原侧）、零厚 `FrontSide` 单面隔断、零厚 `DoubleSide` 亮色/自发光薄片、闭合实体盒（`FrontSide` 与 `DoubleSide` 两种侧别）及狭缝/夹角场景中运行探针收敛与几何编辑重开，读回第 8 帧前后 `offset`/`on` 与两侧辐照度，**THEN** 实体盒内探针脱困或在新位置采样后正确关闭（`on = 0`），不出现刚移出即按旧状态误关或旧位样本挂新偏移；单面隔断背侧与双面薄片背侧开放空间探针不穿墙、不误关；双面薄片两侧均保留合法着色与反弹光（不再背侧算黑或深度缩 1/5）。

**AC-Q2-4 交互视口粗糙反射去蓝、材质高光守恒与端点连续性**
- **WHEN** 在均匀白环境材质对照场景（默认介电、`specular_intensity = 0`、非默认 `ior`、金属及独立材质 ORM AO / 屏幕 AO）、封闭室内粗糙面（`roughness >= 0.5` 及 `0.3–0.8` 连续渐变带）、窗外光滑镜面（`roughness < 0.5`）、播放切换及 `SCENE_E2E_PROBE_MIRROR` 中实测，**THEN** 均匀白环境下粗糙探针回退与光栅 `envSpec * ao` 能量一致且零高光材质不凭空生高光、玻璃不污染降噪历史；室内粗糙面不再泛冷蓝断层且无编织纹复发；窗外镜面保持真实天空不被覆盖；粗糙度 `0.5` 与播放切换无异常跳变，导出 `roughness === 1.0` 正常走 BVH 补追。

**AC-Q2-5 无 AO 独立达标、短 AO 关/开对照与存量草稿复核**
- **WHEN** 在无短 AO 状态下验证 AC-Q2-2 达标后，补跑一次运动视口短半径 AO 关/开对照并复测三项存量草稿 issue（`scene-probe-thin-wall-bias`、`scene-probe-mirror-grazing-dots`、`scene-gi-box-room-mirror`），**THEN** 在 `discovery/research/q2-experiments.md` 与 `q2-baseline.md` 产出完整量化与看图报告供 owner 决策短 AO 开关与三项草稿处置。

**AC-Q2-6 Metal 纹理与采样红线、双后端/分数 DPR 对齐、确定性与门禁**
- **WHEN** 对完整编译的着色器核计纹理绑定并在本机 Metal GPU 实跑 2× 视口（含全屏粗糙 miss、冷编译、运动帧时 P95、玻璃与透明背景）、强制 WebGL2、奇数尺寸 `1.25×`/`1.5×` DPR 及隐藏标签页双次导出，**THEN** `SSRTraceNode.js` 0 改动且其含修改后 `hit.ts` 的完整着色器严格 `≤ 16/16`、`probeLight ≤ 6/16`、`mergeReflectWithEnv ≤ 12/16` 且像素分支内零隐式导数采样；2× 运动帧时与冷编译不退化；`probeLight` 与 `specInput` 分数 DPR 零 1px 错位；隐藏标签页双次导出严格逐像素一致；`make check-frontend` 与合回前主检出 `make check-merge` 全绿。

## Impact

- **前端探针模块**：`frontend/src/creative-scene/render/probes/{cascade.ts,encoding.ts(新增),kernels.ts,lookup.ts}`。
- **前端实时 GI 与追踪命中**：`frontend/src/creative-scene/render/{giSplit.ts,realtimeGI.ts,engines.ts,trace/hit.ts,trace/checks.ts,gpu.ts}`（严格不改动 `render/nodes/SSRTraceNode.js`）。
- **测试与研究证据**：`frontend/scripts/creative-scene-probes.test.ts`、`frontend/scripts/creative-scene-gi.test.ts`、`frontend/scripts/creative-scene.e2e.mjs`、`discovery/research/{q2-experiments.md,q2-baseline.md}`。
- **后端与契约**：无后端代码、快照 schema、HTTP API 或渲染指纹变更；`delivers: []`。

## Risk Notes

- **性能敏感（`perf-sensitive`）**：`probeIrradiance` 每个访问级联含 8 角探针查找（各读 2 次 state + 2 次 atlas），在 `mergeReflectWithEnv` 的全屏粗糙 miss 场景下须以真实 Metal 2× 运动帧时 P95 与冷编译时间为准（不只看绑定数）；`prepassOutputs` 按 `world !== null` 分两套静态 MRT，确保 WebGL2 / 无探针路径零新增写带宽。
- **影响面广（`broad-impact`）**：修改 `probeIrradiance` 签名（全仓 6 处现有 + 1 处新增调用点）、`hit.ts:bounce` 双面着色、`giSplit.ts` `giEnvSpec.a` 与 `retraceBelow.final` 涉及视口、导出、多反弹、玻璃与透明背景全链路，须逐项核验能量守恒、分支前 `.toVar()` 与无分支内隐式导数。
- **未决事项（实施期受控单变量实测拍板，默认启用以三项同时达标为门控）**：Q2-U1（线性 `γ=1` vs RTXGI `γ/2`+平方 vs 跨探针 `avg^γ`）、Q2-U2（背面保底、偏移与权重地板单变量定档）、Q2-U3（运动视口短半径 AO 关/开，不作漏光达标前提）、Q2-U4（三项存量草稿处置）。
