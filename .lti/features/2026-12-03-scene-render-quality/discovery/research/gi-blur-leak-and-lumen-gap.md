# 实时 GI 画面发糊、薄墙漏光与接近 Lumen 差距的代码级审计

审计日期：2026-12-03（同日经 `gpt-6.2-astra` 只读代码评审二次核验）。资料范围为当前 `develop` 分支（提交 `4167c4c8`）的 `frontend/src/creative-scene/` 渲染源码、`three@0.186.1` 内置 TSL 显示节点、`scene-world-space-gi` 与 `scene-traced-lighting` 设计/证据文档及项目记忆教训。

> **未实测声明**：本记录全部基于源码与已有 e2e 证据文档审计得出，具体帧时、噪点与漏光数值阈值由本 Epic 改前基线留存、Q1/Q2 对照实验及 Q3 穿刺实测补齐。

---

## 1. 实时 GI 画面变糊的 4 层叠加根因

| 层级 | 根因 | 精确代码证据 | 影响面 |
|---|---|---|---|
| **L1 分辨率腰斩** | 视口在 `realtime_gi` 下硬编码 `pixelRatio: 1`，2× Retina 屏像素量直接降为 1/4（对比 Workbench 为原生 `dpr` + 4× MSAA），再由浏览器 CSS 双线性拉伸 200% | `frontend/src/creative-scene/Viewport.tsx:1608-1609` | 视口（最显著） |
| **L2 TRAA 自身模糊** | ① `TRAANode` 用 1-tap Bilinear 采样历史帧（无 Catmull-Rom 锐化采样），在 95% 历史权重下反复低通滤波；② `varianceClipping` 在 RGB 空间（非 YCoCg）裁剪，向 3×3 均值收缩；③ `flickerReduction` 按逆亮度压暗高频高光边；④ 开启 Halton 抖动后无负贴图 `mipBias`，且 AgX 后未接 RCAS 锐化 | `render/realtimeGI.ts:427`、`three/.../TRAANode.js:485-598`、`three/.../TAAUtils.js:52-64`、`render/nodes/TransparentTRAANode.js:89-181` | 视口 + 导出 |
| **L3 导出双重滤波** | 导出模式（`final` + `AccumulateNode` 64 帧平均）仍先经过 TRAA（抹软边缘后再平均，损失 64× SSAA 锐度）；同时 `specDenoised`（`RecurrentDenoiseNode` 8-tap Vogel disk 空间模糊）在 `final` 模式下未被绕过（而漫反射分支在 `final` 时已绕过 `recurrentDenoise`）。注意：绕过 TRAA 时必须另行接管相机 Halton 抖动（`AccumulateNode` 本身不含抖动），绕过 `specDenoised` 时须同步处理 `reflect.setHistory(specDenoised, vel)` 多反弹历史来源 | `render/sceneRenderer.ts:459-506, 814`、`render/realtimeGI.ts:308-322, 376-399`、`three/.../TRAANode.js:446` | 导出 + `render_view` |
| **L4 间接光纯低频** | 世界空间探针就绪后 `giIntensity = 0` 且默认不乘短半径 AO（`probeAO` 仅为测试钩子），所有漫反射间接光 100% 来自 0.25~4 m 粗探针插值，缺少厘米级接触暗部与微对比度，视觉发飘、发肉 | `render/realtimeGI.ts:202-225, 289-294`、`render/probes/cascade.ts:26` | 视口 + 导出 |

---

## 2. 薄墙漏光严重的 6 层数学与架构因素（区分已证根因与待实验假设）

| # | 因素 | 精确代码证据 | 机理与历史实证约束 |
|---|---|---|---|
| **1** | **无一阶近场光追（Final Gather）隔断（架构根因）** | `render/realtimeGI.ts:236-248` | 屏幕像素 P 直接插值 8 个世界空间探针；一旦有墙外探针漏过检测，室外阳光直接作为一阶漫反射照亮薄墙内表面（对比 Lumen：Screen Trace + 贴表面 Screen Probes 先挡住薄墙，仅二阶及以后反弹查世界缓存） |
| **2** | **级联间距与偏移权衡（待单变量实验）** | `render/probes/cascade.ts:26, 35`、`render/probes/lookup.ts:156`、`ac-s2-2.md:34-44` | Level 0 前方完全覆盖 `coveredOf(0) = 2.625 m`，室内 3~10 m 墙面多落入 Level 1（0.5 m）或 Level 2（1.0 m），当前偏移为 `0.5 * s` 沿 `0.2n + 0.8V`。**历史实证反证**：S2 在线性辐照度下实测将偏移从 `0.5s` 缩到 `0.3s` 反而使 `thin-wall` 天花板误差从 `+1%` 恶化到 `+20%`，拉近 Level 0 近面到摄像机使窗下误差恶化到 `+30%`。因此偏移与级联调整不能硬性预设，须在引入感知编码与几何法线后单变量对照实测 |
| **3** | **背面权重、法线来源与 `coverage` 回退（须谨慎对照）** | `render/probes/lookup.ts:179-196`、`render/realtimeGI.ts:26, 224, 244` | 当前用着色法线（带凹凸）而非几何法线做偏移和背面判断，且给背面 `+0.2` 保底权重（NVIDIA RTXGI 亦保留 `wrap² + 0.2` 保护细小几何）。当总权重过小时，`sum / weights` 会放大残余墙外探针；但若激进压低 `coverage → 0`，`realtimeGI.ts:224` 的 `mix(A_env · ao, D_probe, coverage)` 会回退到无遮挡天空 `A_env`，反令封闭暗室变亮，须整体设计回退行为 |
| **4** | **线性 HDR 插值缺少感知编码** | `render/probes/kernels.ts:193-195, 283-295`、`render/probes/lookup.ts:190` | 室内外亮度差 100×~1000×，线性空间混入 1% 墙外探针即可让暗室出现明显亮斑。NVIDIA RTXGI-DDGI 标准做法是图集存 `E^(1/γ)`，每个探针双线性读取后先取 `γ/2` 次幂，跨探针加权后再平方；跨探针直接 `avg^γ` 作为候选算法一并对照。注意 `kernels.ts:283` 的 `rescaleKernel` 也会直接写 `irradianceAtlas`，编码协议必须覆盖全部图集写入点 |
| **5** | **Chebyshev 方差漏光 + FP16 深度矩精度与公式** | `render/probes/kernels.ts:199-217`、`render/probes/volume.ts:135`、`render/probes/lookup.ts:185` | 64 条稀疏射线配 `cos⁵⁰` 写入 16×16 深度矩，窗洞/薄墙边近墙与远天混入同纹素使方差爆炸；当前 FP16 直接存未归一化 `(d, d²)` 且方差用 `abs(m.x² - m.y)` 会将舍入负误差翻正。归一化须在平方前算 `u = min(d, F) / F`，累计 `(E[u], E[u²])`，查询用 `d / F` 并取 `max(m.y - m.x², 0)` |
| **6** | **薄墙/单面墙重定位与多反弹雪球放大** | `render/trace/hit.ts:770-773`、`render/probes/kernels.ts:111-116, 251-260`、`ac-s2-2.md:32` | 单面墙背面触发 `inside` 导致探针误停用或被推穿（`doubleSided` 只是材质绘制侧别而非网格闭合证明，应以反方向射线障碍距离约束重定位）；探针多反弹命中点再读探针会把漏光雪球放大（`ac-s2-2.md:32` 已实测 6-bounce 误差滚大至局部 +31%；另注意 `trace/checks.ts:770` 现行 6-bounce 参考末跳仍读探针，Q2 对比须固定参考终态） |

---

## 3. Three.js `0.186.1` 上游节点与管线既有约束核验（2026-12-03 补录）

1. **`TAAUNode.js` 上游缺陷**：`TAAUNode.js:161, 172, 455-464` 给 history 分配 2 个附件（color + lock）而 resolve 仅有 1 个附件且只拷贝 color，同时 `TAAUNode.js:648` 的 `div(meanLuma)` 在纯黑/全透明像素存在 `0/0` NaN，`337-355` 行抖动缩放注释与实传参数不符。若采用方案 A，必须本地 fork 修复双附件（或移除跨帧 lock）与除零保护。
2. **`SharpenNode.js` 与 `BloomNode.js` 透明通道隐患**：`SharpenNode.js:211-212` 在纯黑（`mx4 = 0`）或纯白（`mn4 = 1`）邻域存在零分母；`BloomNode.js:558` 硬编码 `alpha = 1.0`，直接叠加会污染透明背景导出（最简方案：透明导出关闭 Bloom）。
3. **分辨率与阴影钩子约束**：`SSGINode.js:407` 直接按 drawing buffer 尺寸分配（无独立缩放），若仅把视口 DPR 提到 2 会让 SSGI 像素量隐性翻 4 倍；`shadowFilter.ts:350` 跳过 `size = 0` 灯光且工作台共用 `cubePCSS`；`ShadowNode.js:261-269` 与 `PointShadowNode.js:111` 在 `filterFn` 外强制做了阴影视锥/范围裁切，故 Q4 光追阴影遮罩须在每灯最终可见性层接入，并避免材质着色器同时绑定阴影图与遮罩而触发 Metal 16 纹理上限。
4. **Reversed-Z 潜伏点**：`TRAANode`/`TAAUNode`/`TransparentTRAANode` 与 `ViewportDepthNode.js:227` 已适配反向深度，但 `realtimeGI.ts:423`（`overDepth <= depth`）、`SSRTraceNode.js:972`、`SSGINode.js:623`、`shadowFilter.ts:219` 均硬编码正向深度比较，需先统一深度辅助语义再由 Q3 独立验证，不阻断 Q4 阴影交付。
5. **其他画质短板与现成开关**：
   - 视口粗糙反射断层：`realtimeGI.ts:60` 中 `retraceBelow.interactive = 0.5`，`roughness > 0.5` 未命中 SSR 时直接回退无遮挡 `envSpec` 泛天蓝，须在分开传递几何法线与反射查询方向后经材质高光响应接入探针光泽回退（参照 `hit.ts:594-606`）；
   - 面光源立方体阴影条纹：`shadowFilter.ts:314` `cubePCSS` 使用固定深度余量 `dR * texel * 1.5 + 0.005`，缺少接收面坡度缩放（属工作台与实时 GI 共享缺陷）；
   - `SSRTraceNode.js:93, 1333` 已内置 `binaryRefine` 开关（默认关闭），Q6 应先对照该现成开关再决定是否建设 Hi-Z 深度金字塔。
