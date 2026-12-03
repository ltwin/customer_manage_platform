# Epic 技术方案

> 围绕 3D 编辑器实时 GI（`realtime_gi`）画质短板，分阶段重构「清晰度与抗锯齿 → 探针抗薄墙漏光与粗糙反射 → 光追软阴影 → 逐像素漫反射 Final Gather → 视口静止原生分辨率精化与光学后处理」全链路：
> - **去糊**：解除视口 `pixelRatio: 1` 硬锁（实测对比本地修复版 `TAAUNode` 时域超分 vs 原生 DPR 主渲染 + 0.5× 双边效果，避免 `SSGINode` 4× 像素膨胀）；升级 5-tap Catmull-Rom 历史采样 + YCoCg 裁剪 + 欠采样贴图负 `mipBias` + 带除零守卫的温和 RCAS；导出与 `render_view` 绕过 TRAA 递归混合与反射强空间模糊，由独立相机抖动所有者配合 `AccumulateNode` 做真 SSAA 累积；同步作为公共灯光模型缺陷修复 `cubePCSS` 坡度深度余量。
> - **止漏（探针层）**：统一线性 FP32 历史与编码图集写入协议（含 `rescaleKernel` 与边界），深度矩平方前归一化 `(E[u], E[u²])`，拆分几何法线与查询方向；基于固定参考基线做单变量对照实验完成感知编码、背面权重、偏移、`coverage` 回退与防穿墙重定位加固；视口 `roughness > 0.5` 经材质高光响应接入探针光泽回退。
> - **追平 Lumen（逐像素追踪层）**：在 `render/trace` 暴露最小有限距离可见性与可配置一阶采集接口，出图与静止视口在每灯最终可见性层接入光追软阴影遮罩、逐像素发射一阶半球漫反射光线（命中点读加固探针承接多反弹），消除几何已建模且射程内的一阶薄墙漏光并补齐厘米级接触遮挡与近场渗色；独立评估 WebGPU Reversed-Z（不阻断 Q4 阴影），Q6 补齐静止原生 DPR 精化、克制物理 Bloom（透明背景关闭）与 `SSRTraceNode.binaryRefine` 实测。
>
> 逐像素追踪层仅在光追底座可用的 WebGPU 设备运行，其余情况及单 pass 编译失败均按隔离降级规则回退。不新增场景字段与用户渲染调参项。

## 设计上下文

- 需求与验收见 `proposal.md`，6 阶段串行计划见 `roadmap.md`。审计与二次核验依据见 `discovery/research/gi-blur-leak-and-lumen-gap.md`、`docs/research/scene-render-and-modeling-diagnosis.md` 与 `2026-11-15-scene-traced-lighting/discovery/brainstorm.md`。
- 本方案建立在已验收 Epic `scene-world-space-gi`（批准基线 v7）之上，完整继承其术语（光追底座、探针体、追踪代理、精度档、兼容模式）与不变量 I1–I9，并完整吸收、取代尚未开工的 `scene-traced-lighting`（v1）。
- **采用方案**：
  - Q1：固化改前基线；导出绕过 TRAA 混合（由独立相机抖动所有者驱动）与反射强降噪（明确 SSR 多反弹历史）；视口解除 `pixelRatio: 1` 硬锁并明确各 pass 分辨率解耦；接入带除零与透明覆盖率守卫的 RCAS；统一深度辅助语义；公共修复 `cubePCSS` 坡度深度余量（`lightModelVersion → lights-v3`）。
  - Q2：统一探针编码读写与归一化深度矩 `(u, u²)`；拆分几何法线与辐照度查询方向；基于固定终态参考开展单变量抗漏光对照实验；视口粗糙反射经材质高光响应复用探针光泽回退。
  - Q4–Q6：`render/trace` 暴露最小可见性与采集接口；Q4 在每灯最终可见性层接入光追阴影遮罩（与 Reversed-Z 解耦，不透明 GI 材质仅绑遮罩）并做单 pass 失败隔离；Q5 交付逐像素 Final Gather（同步供 `seen` 与合成）；Q6 交付冷/暖零重编译视口静止原生 DPR 精化、非透明物理 Bloom、先验 `SSRTraceNode.binaryRefine` 并升 `worldTraceVersion → 2` 交付全部目标契约。
- **待验证假设**（由 Q1/Q2 实测对比与 Q3 穿刺验证，结论经 Epic 修订回填）：
  - 视口清晰度路径对比：本地修复版 `TAAUNode`（修双附件/移除 lock + `meanLuma` 除零 + 抖动单位核对）vs「原生 DPR 主渲染 + 0.5× 双边上采样效果」在 2× 屏下的帧时与清晰度（U1）；
  - 导出绕过 `specDenoised` 后 SSR 多反弹历史策略，以及 64/16 帧对 0.3~0.8 粗糙度的残余噪点（U2）；
  - 探针编码变体（NVIDIA RTXGI `γ/2`+平方 vs 跨探针 5 次幂）、背面权重、偏移、`coverage` 回退与运动视口短 AO/Bent Normal 的单变量实测结果（U3）；
  - 逐像素追踪层在 M4 Pro 与低端设备上的耗时、每灯可见性替换点与三阶段绑定数、每帧射线数 K、追原始/代理、全程/限距、纯 BVH/混合（U4–U7）；
  - WebGPU `reversedDepthBuffer` 对全模式与 GI 各 pass 的独立兼容性（U9，不阻断 Q4）；
  - 视口冷首次停手与暖再次停手是否零重编译，及运动期是否加半分辨率采集缩小动静跳变（U10）。
- **后续增强（不在本 Epic）**：
  - 物理真值路径追踪渲染器（Path Tracing + OIDN-WebGPU）与受遮挡面光源严格 LTC 高光积分；
  - 面向 60 fps 运动视口的 Screen Probes（8×8 表面探针）或 Screen-Space ReSTIR GI；
  - 放开 8 张表面阴影预算上限、半透明表面与体积的光追阴影；
  - 摄影棚/室内外内置 HDRI 资产（归属 `scene-editor-3d/scene-hdri`）。

## 领域模型与业务规则

本 Epic 不触及后端业务领域，仅扩展渲染端 GPU 派生状态与后端渲染指纹版本。新增术语：

| 术语 | 含义 | 不是什么 |
|---|---|---|
| 时域超分（TAAU） | 以低于设备物理像素的内部渲染输入，结合相机 Halton 抖动、运动矢量与 Catmull-Rom 历史重建输出原生设备像素分辨率的抗锯齿上采样 pass（基于本地修复的 r186 fork） | 不是浏览器 CSS 拉伸，也不是直接未修复使用的上游 `TAAUNode` |
| 编码辐照度探针 | FP32 历史保持线性，探针图集（`updateKernel`、`rescaleKernel` 与边界拷贝）按统一幂函数编码写入、查询端按对应逆函数还原并先于级联/曝光换算的存储与插值协议 | 不是 sRGB 色空间转换，也不是仅改单处写入的局部 hack |
| 逐像素追踪层 | 从不透明预通道深度与几何法线出发，调用 `render/trace` 最小可见性与采集接口生成阴影遮罩和一阶漫反射估计的两个 pass | 不是独立渲染器，也不是完整多弹射路径追踪 |
| 阴影遮罩 | 每盏投射阴影灯光占一个通道的屏幕空间标量平均可见性纹理（最多两张 4 通道纹理），在不透明表面替换该灯最终阴影可见性 | 不是持久化阴影贴图，也不是受遮挡面光源的逐样本 LTC 高光积分 |
| 逐像素 Final Gather | 每个有效像素（`covered`：预通道不透明且材质被 `giSplit` 拆分，排除 blend/transmission）向半球发射真实一阶漫反射光线、命中点着直接光并读取加固探针获取二阶及以上反弹的局部采集估计 | 不是 8×8 稀疏屏幕探针插值，也不是 SSILVB 屏幕空间 SSGI |
| 视口静止精化 | 视口停止交互操作后，在不重建着色器管线的前提下切入原生 DPR 渐进累积（光追阴影 + Final Gather + 去强降噪 GGX 反射），任意输入或编辑立即清空回归交互态 | 不是离线手动导出任务，不阻塞交互 |

**共享不变量**（J 编号，承接 `scene-world-space-gi` 的 I1–I9）：

- **J1 探针承接多反弹与交互态**：Final Gather 只计算一阶漫反射反弹；命中点的二次及以上反弹、运动视口漫反射及粗糙反射回退均依赖 Q2 加固后的 DDGI 探针。采集结果不写回探针。
- **J2 一份材质与光照定义**（承接 I2）：`render/trace/` 暴露最小有限距离可见性（复用 `clip` 重试与发光面取点）和可配置一阶采集入口，不复制材质预设、贴图解码或光源发光面几何定义，确保阴影半影、高光与命中点着色同源一致。
- **J3 导出真 SSAA、独立抖动与零跨帧污染**（承接 I3）：导出与 `render_view` 绕过 TRAA 递归历史混合，由**唯一相机抖动所有者**按每图有效样本序号（独立于探针预热帧与时域稳定帧）施加并成对恢复 Halton 偏移（同步向 `velocity` 提供未抖动投影），配合 `AccumulateNode` 实现等权平均、确定且锐利的真 SSAA；采样序列只取有效帧序号与像素坐标，不留跨图状态。
- **J4 场景与范围边界**（承接 I4、I5）：不新增场景字段或用户调参设置；除 **Q1 公共 `cubePCSS` 坡度深度余量缺陷修复**（同步消除工作台与实时 GI 的面光源斜条纹，遵从现行 `data: 光源尺寸` 规则递增 `lightModelVersion`）外，本 Epic 其余能力只作用于实时 GI 既定范围（最终渲染、`lit` 导出、`render_view` 的 `lit`）；白模、线框、材质预览、线稿、正交视图不受影响（Reversed-Z 若经 Q3 确认全局开启，须保证全模式深度顺序正确且允许像素差在阈值内）。
- **J5 阴影与遮挡不重复计入**：同一盏灯在同一像素要么读光追阴影遮罩、要么读阴影贴图，绝不相乘；标量阴影遮罩估计每灯平均可见性（`lightContrib × avgVis`）；主光被光追时屏幕接触阴影权重置 0；逐像素采集替代探针后不叠加全半径 SSGI AO。
- **J6 画质优先与分级隔离降级**（承接 I8）：出图采样数不随设备降档，慢设备放宽时限；底座不可用（兼容模式、设备不支持、场景超容量）时不构建逐像素追踪层与世界空间层；**仅单个新增追踪 pass 编译/运行失败时，只关闭该失败 pass 并保留可用探针与反射**（不调用全量释放的 `trace().fail(true)`）；导出在定档后开始有效采样，中途触发降级须样本清零重出该图，绝不混帧。
- **J7 严守 WebGPU 三阶段资源与 TSL 写法契约**：**材质阶段、追踪阶段与全屏合成/后处理阶段**（按视口含贴图、clip、体积、辅助对象与后处理的最重路径计）每着色阶段纹理绑定各自严格 $\le 16$ 张（遵循教训 `webgpu-16-textures-metal-only`）；不透明 GI 材质走光追阴影遮罩时**只绑定遮罩纹理，不得用运行期 uniform 分支同时绑定阴影贴图与遮罩**；按像素分叉内禁用隐式导数采样，分叉前共享表达式一律 `.toVar()`，含 `Loop` 的 `Fn` 按调用新建或带显式 layout。
- **J8 投阴影灯光集合不变**：仍沿用 `objects/shadowBudget.ts` 的表面阴影预算选择结果（最多 8 张贴图预算，平行光/太阳级联占 4 张），视口、导出与助手读取同一组投阴影灯光。

**数据所有权**：
- TAAU/TRAA 历史、相机抖动状态、阴影遮罩、Final Gather 缓冲、Bloom 中间目标与视口静止累积缓冲均为渲染端 GPU 派生状态，属于 `SceneRenderer` 或单条 `RenderPipeline`，不读场景文档、不持久化。
- 光追底座（每 `SceneGPU` 一份）与探针体（视口跨管线保留、导出每图新建）所有权沿用 `scene-world-space-gi`。

## 架构设计

```mermaid
flowchart LR
  PRE[不透明预通道<br/>统一深度语义 · 法线 · 几何法线 · 粗糙度 · 速度] --> SM[Q4 光追阴影遮罩 pass<br/>仅出图/静止精化]
  PRE --> FG[Q5 逐像素 Final Gather pass<br/>仅出图/静止精化]
  PRE --> PL[Q2 加固 DDGI 探针采样 pass<br/>独立 nGeom / queryDir · 统一编码]
  TS[光追底座 render/trace<br/>暴露最小可见性与采集接口] --> SM
  TS --> FG
  PV[Q2 加固探针体<br/>线性历史 · 编码图集 · 归一化深度矩] --> PL
  PV --> FG
  SM --> LIT[光照通道 giSplit<br/>不透明 GI: 每灯可见性读遮罩<br/>半透明/体积/交互: 坡度修复 PCSS 贴图]
  LIT --> SEEN[镜面可见画面 seen<br/>同步消费 E_gather 或探针]
  PL --> SEEN
  FG --> SEEN
  SEEN --> SSR[Q6 SSR + BVH 补追<br/>先验 binaryRefine · r>0.5 走探针光泽回退]
  SSR --> SDN[反射降噪与多反弹历史<br/>交互: RecurrentDenoise<br/>导出/静止: Q1 实测定档]
  LIT --> COMP[合成 composite<br/>交互: 加固探针<br/>导出/静止: Final Gather]
  PL --> COMP
  FG --> COMP
  SDN --> COMP
  COMP --> ATM[雾 · 空气透视 · 体积 · Q6 物理 Bloom 非透明]
  ATM --> AA[Q1 清晰度与累积分支<br/>交互: 修复版 TAAU 或 DPR 解耦 + TRAA<br/>导出/静止: 独立 Halton 抖动 + AccumulateNode]
  AA --> TM[AgX 色调映射 + Q1 防除零 RCAS]
  TM --> OVER[视口 Gizmo 叠加]
```

**跨模块职责与增量边界**：

| 模块 | 新增/变更职责 | 非职责 |
|---|---|---|
| `render/nodes/`（本地 AA/TAAU fork、`SharpenNode` 封装、更新 `SSRTraceNode.js`） | 修复 `TAAUNode` 双附件与除零、实现 Catmull-Rom 历史与 YCoCg 裁剪、保留透明 4D 裁剪与空天空精确零；为 RCAS 补纯黑/纯白零分母与覆盖率约束；Q6 先对照开启 `SSRTraceNode` 已有 `binaryRefine`（按需再考虑 Hi-Z）与粗糙探针光泽回退 | 不负责场景同步与管线模式调度 |
| `render/probes/`（`cascade.ts`、`kernels.ts`、`lookup.ts`、`volume.ts`） | 统一线性 FP32 历史与编码图集写入（`updateKernel` + `rescaleKernel` + 边界）；深度矩归一化 `(E[u], E[u²])` 与非负方差；`probeIrradiance` 拆分 `nGeom` 与 `queryDir`；单变量实测抗漏光与障碍距离约束重定位 | 不负责逐像素采集与屏幕合成 |
| `render/lightModel/shadowFilter.ts` 与光照阴影可见性入口 | Q1 公共修复 `cubePCSS` 坡度自适应深度余量（工作台与实时 GI 共享）；Q4 在**每灯最终可见性层**（而非仅 `shadowFilter.ts`）为不透明 GI 材质读取光追阴影遮罩（覆盖 `size = 0` 且绕过 `ShadowNode`/`PointShadowNode` 视锥裁切），半透明与体积保持阴影贴图 | 不负责阴影射线追踪 |
| `render/trace/`（`hit.ts`） | 向 `render/traced/` 暴露最小有限距离可见性（复用 `clip` 重试与发光面取点）及可配置一阶采集接口，不破坏现有反射与探针路径 | 不负责屏幕预通道与合成编排 |
| `render/traced/`（Q4 新建目录） | 承接逐像素追踪层：预通道世界位置/几何法线重建与偏移、确定性采样序列、光追阴影遮罩 pass、逐像素漫反射 Final Gather pass | 不负责 BVH 构建与材质表（复用 `render/trace/`） |
| `render/realtimeGI.ts` & `render/sceneRenderer.ts` | 编排 Q1–Q6 管线：导出独立相机抖动所有者与 `AccumulateNode` 重置；明确各 pass 分辨率解耦与历史作废；管理统一深度辅助、隔离单 pass 失败、视口冷/暖零重编译动静切换、非透明物理 Bloom 与三阶段 ≤ 16 纹理预算 | 不修改场景文档与编辑器状态机 |
| `Viewport.tsx` & `host/render.ts` | 解除视口实时 GI 的 `pixelRatio: 1` 硬锁（支持交互超分/解耦 + 静止原生 DPR 渐进收敛，交互或编辑立即清空复位，降级设备不空转）；更新导出预估时限与状态提示 | 不实现着色算法 |
| `backend/internal/creativescene/fingerprint.go` | Q1 随公共 `cubePCSS` 修复递增 `lightModelVersion`（`lights-v2 → lights-v3`）；Q6 完成全部导出画质改动后递增 `worldTraceVersion`（`1 → 2`） | 不改动快照 schema 或命令接口 |

**依赖方向**：`Viewport` / `host/render` → `sceneRenderer` → `realtimeGI` → `{ render/traced, render/probes, render/nodes, render/lightModel }` → `render/trace`。`render/trace` 底座不反向依赖 `traced/` 或 `probes/`。

**失败与恢复**：
- **底座状态与单 pass 失败分离**：区分 `ready/full`、`ready/proxy`、底座不可用（`tooLarge`/`off`/`failed`，退回屏幕空间）与**仅单个新增追踪 pass 编译/运行失败**（按 pass 粒度监听，只关闭该失败 pass，保留可用 Q2 探针与反射，**不调用会释放全部精度层的 `trace().fail(true)`**）。
- **导出中途降级不混帧**：导出在定档后开始有效样本计数；若某张导出图运行中触发 pass 失败降级，清零有效样本序号并以新档位重新渲染该图。
- **AA/后处理回退**：Q1 本地 TAAU/RCAS 在极端驱动异常时可回退至标准 TRAA 路径；设备丢失沿用现有 `SceneGPU` 恢复与重建流程。

## 技术选型

| 议题 | 选择 | 理由与适用边界 | 备选与不采用原因 |
|---|---|---|---|
| **视口清晰度与抗锯齿** | 交互期：在 Q1 实测比选 **方案 A（本地修复版 `TAAUNode`：修复双附件/移除 lock + `meanLuma` 除零 + Catmull-Rom + YCoCg）** 与 **方案 B（原生 DPR 主渲染 + 0.5× 双边效果 + Catmull-Rom TRAA）**，配仅限欠采样材质贴图的负 `mipBias` 与带除零守卫的 `SharpenNode`；导出/静止：跳过 TRAA 混合，由独立相机抖动所有者 + `AccumulateNode` 做真 SSAA | 上游 r186 `TAAUNode` 存在双附件缺口与除零隐患，必须本地修复并通过准入门槛才能选用；明确各 pass 分辨率解耦避免 `SSGINode` 在 DPR=2 下隐性 4× 膨胀；导出真 SSAA 兼顾锐度与确定性 | 直接把全管线升至 DPR=2 会让 SSGI/SSR 耗时暴涨；不修复直接使用上游 `TAAUNode` 存在 Metal 管线校验风险与黑场 NaN |
| **探针抗薄墙漏光** | 先修协议缺陷（线性 FP32 历史 + 全写入点统一编码图集；归一化深度矩 `(E[u], E[u²])`；独立 `nGeom` 与 `queryDir`），再基于固定参考开展编码变体、背面权重、偏移、`coverage` 回退与障碍距离重定位的单变量 A/B 实验 | S2 历史实证表明单纯缩偏移或拉近 Level 0 可能适得其反，激进扣低权重会触发无遮挡 `A_env` 回退使暗室变亮；先修数学/协议硬伤再单变量实测最稳妥 | 无限加密 DDGI 网格（如 32³）显存与射线开销暴涨 8 倍不可承受；照搬未经验证的参数组合易引入回归 |
| **一阶漫反射与接触遮挡** | 逐像素 Final Gather（经 `render/trace` 暴露的可配置一阶采集接口，每帧 K 条光线，命中点读加固探针，同一 `E_gather` 供 `seen` 与合成）；Q3 实测比较纯 BVH 与 Screen-Space + BVH、全程与限距 | 浏览器下出图与静止视口有多帧累积，逐像素发光线比 Lumen 8×8 Screen Probe 简单且精度更高，消除几何已建模且射程内的一阶薄墙漏光 | 不在当前 Epic 做 8×8 Screen Probes 或 ReSTIR GI（复杂度高，留作运动期 60 fps 远期演进）；不用 SSGI 乘全半径 AO 凑数 |
| **物理软阴影** | 短期（Q1）：公共修复 `cubePCSS` 坡度深度余量（`lightModelVersion → lights-v3`）；正式（Q4）：按光源发光面取点发阴影射线写每灯单通道平均可见性遮罩，在不透明 GI 材质的每灯最终可见性层读取（不绑阴影贴图） | 阴影射线快（S0 实测 120~220 万条/ms），覆盖 `size = 0` 与有尺寸灯且不受旧阴影贴图视锥裁切，单绑遮罩守住材质阶段 16 纹理红线 | 仅改 `shadowFilter.ts` 会漏掉 `size = 0` 灯且仍受 `ShadowNode`/`PointShadowNode` 视锥裁切；受遮挡 LTC 高光严格积分成本过高留待路径追踪 |
| **深度精度与光学后处理** | Q1 先建统一深度语义辅助函数；Q3 独立验证 WebGPU `reversedDepthBuffer` 兼容性，无阻断则在 Q4 启用（**不阻断 Q4 阴影交付**）；Q6 接入 Three 内置 `BloomNode`（透明导出关闭）并先测现有 `SSRTraceNode.binaryRefine` 开关 | 隔离 Reversed-Z 跨模式风险（避免工作台/SSR/SSGI/辅助对象双重反转或阻断核心阴影）；透明导出关闭 Bloom 零副作用；先用现成 `binaryRefine` 避免过早建 Hi-Z | 不引入外部后处理库（遵守全 TSL 约束）；不为透明 PNG 发明复杂的辉光 alpha 合成协议 |

## 关键机制

### 1. 清晰度、分辨率解耦、独立抖动与透明完整性（Q1）

```text
视口运动中（interactive）:
  方案 A（本地修复版 TAAU，须过准入门槛）:
    预通道/光照/效果按低分输入渲染 → 修复版 TAAU(Catmull-Rom + YCoCg) 重建至原生 DPR
  方案 B（同等候选 A/B 对照）:
    预通道/光照按原生 DPR 渲染，SSGI/SSR/Probe 显式解耦为 0.5× 双边上采样 → Catmull-Rom + YCoCg TRAA
  末端: AgX 色调映射 → 防除零温和 RCAS (SharpenNode, denoise=true) → Overlay

导出 / 视口静止精化（final + accumulate）:
  唯一相机抖动所有者: 预通道前按有效样本序号施加 Halton(2,3) 偏移并向 velocity 写入未抖动投影，帧后成对清除
  帧序号分离: 探针预热帧 / 时域稳定帧 / 每图有效样本序号 (0..N-1) 严格独立
  反射: Q1 明确绕过 specDenoised 后 reflect.setHistory 多反弹历史来源（逐图原历史 / 导出关多反弹 / 轻滤波）
  抗锯齿: 跳过 TRAA 递归历史混合，直入带 reset 能力的 AccumulateNode 等权平均
  末端: AgX 色调映射 → 可选轻度 RCAS（确保无振铃、无除零且逐像素确定）
```

- **方案 A 准入门槛**：本地 fork 修复 `TAAUNode` 双附件 resolve/回写（或明确移除跨帧 lock）、修补 `meanLuma` 除零保护、实测验证 `setViewOffset` 抖动位移比例，并通过黑场有限值与移动细线解除历史锁检查；未通过则直接落地方案 B。
- **跨 pass 分辨率与历史作废规则**：Q1 设计阶段必须明确预通道、光照、SSGI（禁止 `SSGINode` 随 drawing buffer 隐性 4× 膨胀）、SSR、beauty、velocity、DOF 与辅助对象的分辨率解耦关系，以及 resize、输入尺度切换、播放、镜头切换与场景编辑时的历史作废触发点；Q6 复用同一重置契约。
- **透明背景全链路守卫**：`transparent_background = true` 时，本地透明 AA 保住 4D 裁剪与空天空精确零（继承 `TransparentTRAANode` 资源管理约定）；RCAS 须加纯黑/纯白零分母守卫并按 alpha 覆盖率约束透明边缘；Q6 透明导出关闭 Bloom；`render_view` 保持忽略透明开关。
- **贴图负 `mipBias`**：仅对实际欠采样的材质贴图按比例试验轻度负偏移，绝不作用于原生输入、深度、历史或探针图集。

### 2. DDGI 探针抗薄墙漏光协议修复与单变量加固（Q2）

1. **统一辐照度编码读写协议**：
   - FP32 辐照度历史保持线性单位；**普通更新（`updateKernel`）、物理天空尺度重标定（`rescaleKernel`）与八面体边界拷贝**统一按选定幂函数编码写入 RGBA16F 图集；
   - 查询端在级联覆盖混合与 `toExposed` 曝光换算之前完成逆向解码；
   - Q2 单变量对照 NVIDIA RTXGI 标准（单探针双线性读取后取 $\gamma/2$ 次幂、跨探针加权后再平方）与跨探针直接 `avg^γ` 候选。
2. **FP16 深度矩归一化与非负方差**：
   - `kernels.ts` 先对每条射线计算归一化距离 `u = min(d, F) / F`（`F` 为该级 `farthest`），再累计 `(E[u], E[u²])` 写入 `[0, 1]` 范围的 FP16 深度图集；
   - `lookup.ts` 查询用 `d / F`，方差由 `abs(m.x² - m.y)` 修正为 `max(m.y - m.x * m.x, 0)`；
   - 配套三项轻量数值单测：常量光场恒等、天空尺度 `rescale` 往返无失真、单一距离零方差。
3. **几何法线、着色法线与查询方向解耦**：
   - `probeIrradiance(probes, P, nGeom, queryDir, V)` 明确分离**几何法线 `nGeom`**（决定采样点偏移与背面判别）与**辐照度查询方向 `queryDir`**（漫反射传着色法线 `n`，粗糙光泽回退传弯曲反射方向 `r`）；
   - 屏幕端给出轮廓处可靠的几何法线来源，BVH 命中端透传 `surfaceHit` 已有的面法线 `face`；
   - 视口 `roughness > retraceBelow.interactive (0.5)` 且 SSR 未命中时，沿 `r` 查探针 `E(r)/π` 后经材质高光响应（参照 `hit.ts:594-606`）替代无遮挡 `envSpec`，不拿裸辐照度直接替换已着色结果。
4. **单变量对照实验（偏移、背面权重与 `coverage` 回退）**：
   - 基于 S2 既有基线（`ac-s2-2.md`）与固定终态光照参考（避免改探针时参考答案随之漂移），**每次只改一项**实测编码、背面权重、偏移参数及 `coverage` 低权重回退；
   - 重点防范激进扣低权重导致 `coverage → 0` 时退回 `realtimeGI.ts:224` 无遮挡天空 `A_env` 反令封闭暗室变亮的问题。
5. **重定位障碍约束与多反弹防雪球**：
   - `kernels.ts` 重定位改用候选位移方向的射线障碍距离约束（不把材质绘制侧别 `doubleSided` 当作网格闭合证明），至少在**单面隔断、双面薄片、封闭盒**三类场景分别验收；
   - 探针多反弹命中点调用 `probeIrradiance` 时传入几何面法线，抑制漏光经多反弹滚雪球。

### 3. 公共面光源条纹修复（Q1）与每灯最终可见性光追软阴影（Q4）

- **Q1 公共修复（阴影贴图路径，工作台与实时 GI 共享）**：
  - `render/lightModel/shadowFilter.ts` 中 `cubePCSS` 的固定余量 `dR * texel * 1.5 + 0.005` 改为随接收面与光线夹角 $\cos\theta = |\text{dot}(n_g, d)|$ 缩放（加斜率上限钳制，与 `mapPCSS` 一致），并按现行 `data: 光源尺寸` 规则同次提交递增 `lightModelVersion`（`lights-v2 → lights-v3`）。
- **Q4 正式光追软阴影（出图、静止视口精化与 `render_view`）**：
  - **阴影遮罩 pass**：预通道之后、光照通道之前运行；最多两张 RGBA 纹理覆盖 `shadowBudget.ts` 选出的投射阴影灯（含 `size = 0` 与有尺寸太阳/球形/聚光/矩形/椭圆面光源）。每像素每灯每帧在物理发光面确定性取样 1 点，经 `render/trace` 暴露的最小有限距离可见性接口（复用 `clip` 重试）发射阴影射线写入标量平均可见性；背对灯光或超出光锥/距离直接记 0。
  - **光照通道接入点（重要）**：在**每灯最终可见性层**替换（不局限于 `shadowFilter.ts`），确保 `size = 0` 灯生效且绕过 `ShadowNode`/`PointShadowNode` 的旧阴影视锥与 near/far 裁切；不透明 GI 材质走遮罩时**仅绑定遮罩纹理、不绑定阴影贴图**以守住材质阶段 Metal 16 纹理上限；主光追踪时关闭 `SSSNode` 屏幕接触阴影；半透明表面与体积保留阴影贴图路径。

### 4. 逐像素漫反射 Final Gather 与合成接入（Q5）

- **`render/trace` 接口扩展**：暴露可配置一阶采集入口（不再直接照搬写死探针射线锥和环境 mip 0.5 的 `hitShading.radiance`），明确原始几何 vs 代理、真天空 miss vs 限距截断（截距时查探针而非误作天空）、背面置 0 与 `clip` 重试的统一行为，每个追踪 shader 只绑定一层几何。
- **有效像素定义（`covered`）**：沿用原 `scene-traced-lighting` 语义——预通道存在不透明表面且光照通道对该材质执行了 `giSplit` 拆分（排除 `blend` 与 `transmission` 材质）。
- **估计公式与双路供给**：
  ```text
  E_gather(p) = (π / K) · Σ_{k=1..K} L(p', ω_k)      // ω_k 为绕着色法线余弦分布方向，K 由 Q3 实测定
  // 同一份 E_gather 同时供给 seen（镜面反射读取）与最终 composite:
  diffuse = mix(A_env · ao, kd · c_E · E_gather / π, covered) + A_light · fill · ao
  ```
  - 消除几何已建模且追踪射程内的一阶薄墙漏光，自然产出物件接地暗部、桌下/墙角缝隙遮挡与近场渗色；
  - `ao` 来源（保留短半径 SSGI 或复用采集命中距离）由 Q3 实测拍板（U5）。

### 5. 视口静止自动精化与编辑无残影（Q6）

```mermaid
stateDiagram-v2
  [*] --> Interactive: 进入最终渲染 / 任意相机、物件、灯光、材质变化
  Interactive --> Interactive: 运动中: Q1 清晰度路径 + Q2 加固 DDGI + 坡度修复 PCSS + 粗糙探针回退
  Interactive --> Refining: 停止操作达到静默帧阈值且光追底座/探针就绪
  Interactive --> IdleDegraded: 底座不可用或降级设备在交互收敛后停止重绘（不空转）
  Refining --> Refining: 原生 DPR + uniform/预建管线切入光追阴影 + Final Gather + 独立抖动 AccumulateNode
  Refining --> Settled: 达到目标收敛帧数（停止请求帧，不空转）
  Refining --> Interactive: 任意视角/播放/场景编辑输入（立即清空累积，探针按编辑版本更新）
  Settled --> Interactive: 任意视角/播放/场景编辑输入（立即清空累积）
  IdleDegraded --> Interactive: 任意视角/播放/场景编辑输入
```

- **冷/暖零重编译**：Q3 须在**首次冷停手**与**再次操作后的暖停手**同时验证零着色器重编译（通过 uniform 分支或预构建切换实现）；停手后若单帧追踪超预算允许限速步进，保持交互一触即断。
- **编辑无残影**：拖动物件、改灯光或材质时立即清空累积缓冲与 AA 历史并复位有效样本序号，按新状态收敛无旧位置残影。

### 6. 深度语义、Reversed-Z、光学后处理与三阶段绑定预算

- **统一深度语义与 Reversed-Z 解耦**：
  - Q1 起约定三种深度用途：**原始设备深度**、**用于近远比较的深度**（辅助对象 `overDepth`、背景判定）、**view-Z**（避免与 r186 已自动适配反向深度的 `perspectiveDepthToViewZ` 发生双重反转）；
  - Q3 独立全量验证 `reversedDepthBuffer` 对预通道、重投影、辅助对象叠加、SSR、SSGI、PCSS、CSM、体积、空气透视、DOF、玻璃及工作台/白模/线稿/正交/WebGL2 的兼容性；**Q4 光追阴影保持正向深度独立可交付路径，不被 Reversed-Z 阻断**。
- **温和物理 Bloom（Q6）与 SSR 细化（Q6）**：
  - 在 AgX 前、体积后接入克制物理 `BloomNode`；**`transparent_background = true` 时关闭 Bloom**，彻底避免 `BloomNode` 硬编码 `alpha = 1.0` 污染透明天空；
  - `SSRTraceNode` 先对照打开仓库已内置的 `binaryRefine` 开关（`SSRTraceNode.js:93, 1333`），仅当粗步进漏交仍占主导时才在 Q6 建设 Hi-Z 深度金字塔。
- **Metal 三阶段 ≤ 16 纹理红线（J7）**：在 Q3/Q4/Q6 于本机 Metal GPU 分别核验**材质阶段、追踪阶段、全屏合成阶段**（覆盖贴图材质、clip、体积、Bloom、辅助对象）的纹理绑定数，超限必拆独立 RTT pass。

### 7. 能力、容量、降级与渲染指纹

- 沿用 `scene-world-space-gi` 两档容量判定（`ready/full` 原始+代理；`ready/proxy` 仅代理；`tooLarge`/`off` 退回屏幕空间），并叠加前述单 pass 失败隔离。
- **指纹版本策略**：
  - **Q1**：公共 `cubePCSS` 修复在同次提交将 `lightModelVersion` 从 `lights-v2` 升至 `lights-v3`（遵从现行 `data: 光源尺寸` 契约）；
  - **Q6**：全部导出画质改动（含 Q1–Q6 实时 GI 链路、Final Gather、Bloom、SSR 细化）完成后，将 `worldTraceVersion` 从 `1` 升至 `2` 并完整交付 `data: MODIFY 场景文档`（若需在 Q5 后先独立发生产版，可经 Epic 修订提前升版）。
- 导出时限（`engines.ts` `estimateMs`、`shotBudgetMs`、`viewBudgetMs`）在 Q4 与 Q5 按双设备实测更新，慢设备沿用放宽倍数而不降低出图采样数。

## 接口设计

不新增 HTTP API，不新增场景文档字段。全部三份目标契约增量定义在 `contracts.md`，均在 **Q6** 完整交付：
- `data: MODIFY 场景文档`：更新 `scene.render.engine` 描述与演进条目，记录逐像素追踪层、视口静止精化与 `worldTraceVersion` 升至 `2`。
- `architecture: MODIFY 场景模块`：更新前端实时 GI 渲染职责，涵盖清晰度超分/抗锯齿、探针抗漏光、逐像素追踪层、视口静止精化与隔离降级。
- `patterns: MODIFY 场景着色写法`：登记本地 AA/超分 fork、导出独立抖动与绕过时域混合规则、探针统一编码与归一化深度矩、深度辅助语义、逐像素追踪层接口与三阶段 ≤ 16 纹理绑定红线（完整保留既有原始几何精度与透明 TRAA 资源所有权守卫）。

## 验证与交付

- **改前基线与阶段对照**：
  - **Q1 开工前**：固化 3 个新参考场景并留存同机位/曝光/分辨率/ROI 的改前基准图与交互帧时；
  - **Q1**：2× 屏视口锐度、2K 导出斜边亚像素样本覆盖与反射噪点、透明背景黑白底复合（无除零 NaN / 空天空精确零）、工作台与实时 GI `cubePCSS` 无条纹；
  - **Q2**：3 项编码/重标定/深度矩数值单测 + 单变量对照表（固定终态参考）+ 单面/双面/封闭几何重定位 + 室内粗糙面无泛蓝；
  - **Q4/Q5**：阴影对照 1024-sample 可见性参考（含 `size = 0` 硬边与超差像素比），采集对照逐像素参考，64 帧导出与 16 帧 `render_view` 平坦区噪点；
  - **Q6**：冷/暖停手零重编译、编辑清零无残影、降级设备停止重绘、透明导出关闭 Bloom、三阶段 Metal ≤ 16 纹理与双设备整体验收。
- **验证门禁**：遵循 `AGENTS.md` 验证范式——日常仅跑受影响前端单测与定向 e2e，合并 `develop` 前在主检出跑 `make check-merge`。

## 未决事项

| # | 问题或假设 | 影响子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| U1 | 视口清晰度：本地修复版 `TAAUNode`（过双附件/除零/细线锁门槛）vs「原生 DPR 主渲染 + 0.5× 双边效果」及各 pass 分辨率解耦方案 | Q1、Q6 | Q1 实测 M4 Pro 帧时与 2× 屏锐度对照图后拍板 | Q1 设计批准前 |
| U2 | 导出图绕过反射 `RecurrentDenoiseNode` 后的 SSR 多反弹历史策略，以及 64/16 帧对 0.3~0.8 粗糙度的残余噪点 | Q1、Q6 | Q1 在镜中镜、长射线与中粗糙金属上实测对照 | Q1 验收前 |
| U3 | 探针编码变体（RTXGI `γ/2`+平方 vs 跨探针 5 次幂）、背面权重、偏移、`coverage` 回退与运动视口短 AO / Bent Normal | Q2 | Q2 基于固定终态参考做单变量对照表交 owner | Q2 验收前 |
| U4 | 逐像素 Final Gather 追原始几何还是代理、全程追还是限距（含截距回退）、纯 BVH 还是 Screen-Space + BVH；几何法线起点抬起量 | Q4、Q5 | Q3 穿刺对照图与耗时测量 | Q3 结束 |
| U5 | Final Gather 每帧射线数 K、是否叠加空间滤波、未命中环境 mip 级数；64 帧/16 帧残余噪点与 `ao` 来源 | Q5 | Q3 穿刺噪点与区域误差测量 | Q3 结束 |
| U6 | 阴影遮罩与 Final Gather 用片元 pass 还是 compute pass；每灯最终可见性替换点（覆盖 `size=0` 绕过视锥裁切）与材质/追踪/合成三阶段 Metal ≤ 16 纹理验证 | Q4、Q5 | Q3 穿刺原型在 Metal GPU 实测 | Q3 结束 |
| U7 | 第 2 档（仅代理层）下光追阴影与 Final Gather 的自阴影与漏光表现（追代理 vs 降级回退） | Q4、Q5 | Q3 穿刺实测 | Q3 结束 |
| U8 | 低端参考设备选哪台（用于 AC-8 双设备耗时标定） | Q3、Q4、Q5、Q6 | owner 在 Q3 开工前指定手边一台低端设备 | Q3 开工前 |
| U9 | WebGPU `reversedDepthBuffer` 对全模式（含工作台/白模/线稿/正交/WebGL2）与 GI 各 pass 的独立兼容性 | Q4 | Q3 穿刺全场景实测；有阻断则 Q4 正向深度独立交付 | Q3 结束 |
| U10 | 视口冷首次停手与暖再次停手能否零重编译切换；运动中是否加半分辨率采集缩小动静跳变 | Q6 | Q3 穿刺实测冷/暖帧时与跳变录屏交 owner | Q3 结束 |
| U11 | 全部 AC 的具体数值阈值（清晰度、薄墙误差、阴影可见性与超差比、64/16 帧噪点、运动与导出双设备耗时） | Q2–Q6 | 改前基线 + Q1/Q2 实测 + Q3 穿刺提案，经 Epic 修订回填 | Q3 结束 |
| U12 | 存量草稿 issue（`scene-probe-thin-wall-bias`、`scene-probe-mirror-grazing-dots`、`scene-gi-box-room-mirror`）的清理与归并 | Q1、Q2 | Q1/Q2 落地验证后由 owner 决定归并或取消 | Q2 验收后 |
