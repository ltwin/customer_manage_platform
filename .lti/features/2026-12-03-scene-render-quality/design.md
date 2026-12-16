# Epic 技术方案

> 2026-12-16 修订稿，遵循[3D 引擎全局规范 ADR-009](../../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md)。已批准版本与交付记录保留原状。

> 围绕 3D 编辑器实时 GI（`realtime_gi`）画质短板，分阶段重构「清晰度与抗锯齿 → 探针抗薄墙漏光与粗糙反射 → 光追软阴影 → 逐像素漫反射 Final Gather → 视口静止原生分辨率精化与光学后处理」全链路：
> - **去糊（Q1 已落地）**：解除视口 `pixelRatio: 1` 硬锁，锁定**方案 B+（原生 DPR 主渲染 + 1× CSS 低分效果 + `upsampleLowResBilateral`）**；升级 5-tap Catmull-Rom 历史采样 + YCoCg 裁剪 + 欠采样贴图负 `mipBias` + 带除零守卫的温和 RCAS（导出关 RCAS）；导出与 `render_view` 绕过 TRAA 递归混合与反射强空间模糊（`raw-history`，`warmup = 2`），由独立相机抖动所有者配合 `AccumulateNode` 做真 SSAA 累积；同步作为公共灯光模型缺陷修复 `cubePCSS` 坡度深度余量（`lightModelVersion → lights-v3`）。
> - **止漏（Q2 已落地）**：统一线性 FP32 历史与编码图集写入协议（`PROBE_ENCODING = 'cross'`、`PROBE_GAMMA = 3`、`PROBE_BACK_FLOOR = 0.02`、`PROBE_BIAS_SCALE = 0.5`，含 `rescaleKernel` 与边界），深度矩平方前归一化 `(E[u], E[u²])`，拆分几何法线与查询方向；视口 `roughness > 0.5` 经材质高光响应接入探针光泽回退。
> - **追平 Lumen（逐像素追踪层，Q3 穿刺锁定）**：在 `render/trace` 暴露最小有限距离可见性与可配置一阶采集接口，出图与静止视口在 `builder.context.getShadow` 接入 Fragment MRT 光追阴影遮罩（保持正向深度、暂缓 Reversed-Z）、经 Fragment Pass 逐像素发射 `K = 1` 全程纯 BVH 一阶半球漫反射光线（命中点以 `V = nGeom` 读加固探针承接多反弹 + 辐照度空间 3×3 引导双边滤波、`envMip = 0.5`、跳过导出 SSGI），消除几何已建模且射程内的一阶薄墙漏光并补齐厘米级接触遮挡与近场渗色；Q6 采用 S1 预构建双管线零重编译切入静止原生 DPR 精化（运动期维持纯 Q2 探针），并补齐独立后处理的可选标准辉光（透明背景绕过）与 `SSRTraceNode.binaryRefine` 实测。
>
> 逐像素追踪层仅在光追底座可用的 WebGPU 设备运行，其余情况及单 pass 编译失败按 J6 隔离故障、同目标恢复或报告缺口。Q6 仅增加场景级辉光控制，渲染算法参数仍由引擎管理。详见[渲染管线架构](../../../docs/dev/scene-render-pipeline.md)。

## 设计上下文

- 需求与验收见 `proposal.md`，6 阶段串行计划见 `roadmap.md`。审计与二次核验依据见 `discovery/research/gi-blur-leak-and-lumen-gap.md`、`docs/research/scene-render-and-modeling-diagnosis.md` 与 `2026-11-15-scene-traced-lighting/discovery/brainstorm.md`。
- 本方案建立在已验收 Epic `scene-world-space-gi`（批准基线 v7）之上，完整继承其术语（光追底座、探针体、追踪代理、精度档、兼容模式）与不变量 I1–I9，并完整吸收、取代尚未开工的 `scene-traced-lighting`（v1）。
- **采用方案（Q1/Q2 已落地，Q3 穿刺锁定 Q4–Q6）**：
  - Q1（已结案）：固化改前基线；视口锁定方案 B+（原生 DPR 主通道 + 1× CSS 效果 + `upsampleLowResBilateral`）；导出绕过 TRAA 混合（唯一相机抖动所有者驱动真 SSAA）与反射强降噪（`raw-history`，`warmup = 2`，导出关 RCAS）；接入带除零与透明覆盖率守卫的视口 RCAS；建立 `render/depth.ts` 统一深度辅助语义；公共修复 `cubePCSS` 坡度深度余量（`lightModelVersion → lights-v3`）。
  - Q2（已结案）：统一探针编码读写（`PROBE_ENCODING = 'cross'`、`PROBE_GAMMA = 3`、`PROBE_BACK_FLOOR = 0.02`、`PROBE_BIAS_SCALE = 0.5`）与归一化深度矩 `(u, u²)`；拆分几何法线与辐照度查询方向；视口粗糙反射经材质高光响应复用探针光泽回退；三项历史草稿 issue 已归档关闭（`67eb79ca`）。
  - Q4–Q6（Q3 穿刺锁定）：`render/trace` 暴露最小可见性（`occludedWithin`）与一阶采集（`gatherOne`）接口；Q4 在 `GILightingPass` 派生 `PassContext` 的 `builder.context.getShadow` 接入 Fragment MRT 光追阴影遮罩（保持正向深度、暂缓 Reversed-Z；不透明 GI 材质仅绑遮罩不绑阴影图；原始档 `1 mm` / 代理档 `3 mm` 沿几何面法线抬起，背光早退用平滑着色法线 `n`；`GILightingPass` `base` 附件显式 `UnsignedByteType + SRGBColorSpace`；`worldNs = 14`）并做单 pass 失败隔离；Q5 交付 Fragment Pass 逐像素 Final Gather（默认追原始层 `handle.reflect`、全程纯 BVH `maxDistance = 0`、`K = 1` + 辐照度空间 3×3 深度/法线引导双边滤波、`envMip = 0.5`、跳过导出 SSGI、二跳 `probeIrradiance` 固定传 `V = nGeom`、同步供 `seen` 与合成、`worldNs = 22`、`PICTURE_AFTER_WARMUP = 'freeze'`）；Q6 交付候选 S1（预构建双管线 / 双 `PassContext` 指针切换）冷/暖零重编译视口静止原生 DPR 精化（运动期维持纯 Q2 探针）、可选标准辉光、先验 `SSRTraceNode.binaryRefine`、修复 `gpu.ts` `saltMaterials()` 兼容，并升 `worldTraceVersion → 2` 交付全部目标契约。
- **已验证假设与剩余验证限制**：
  - U1–U3 已由 Q1/Q2 实测并合入 `develop`；U4–U7、U9–U11 已由 Q3 五组真机 Metal WebGPU 穿刺全部锁定（详见 `2026-12-08-scene-traced-lighting-spike/discovery/research/summary.md`）；U12 已在 Q2 结案后归档关闭（`67eb79ca`）。
  - 原基线的待补测项为 **U8（低性能参考设备耗时标定）**：因当前暂缺配套低性能设备，按 owner 2026-12-08 决策暂记为后续独立补测校准项，当前保守沿用 `engines.ts` `slack = 8` 且坚持 J6 不降采样数（4 步补测核对清单见 Q3 `thresholds.md` §3）。
- **后续增强（不在本 Epic）**：
  - 物理真值路径追踪渲染器（Path Tracing + OIDN-WebGPU）与受遮挡面光源严格 LTC 高光积分；
  - 面向 60 fps 运动视口的 Screen Probes（8×8 表面探针）或 Screen-Space ReSTIR GI；
  - 放开 8 张表面阴影预算上限、半透明表面与体积的光追阴影；
  - 摄影棚/室内外内置 HDRI 资产（归属 `scene-editor-3d/scene-hdri`）。

## 领域模型与业务规则

Q6 沿用场景聚合的 `render` 单元，增加辉光配置与对应的输出指纹。光照和后处理的运行状态只属于本地渲染器。

| 术语 | 含义 | 不是什么 |
|---|---|---|
| 时域超分（TAAU） | 以低于设备物理像素的内部渲染输入，结合相机 Halton 抖动、运动矢量与 Catmull-Rom 历史重建输出原生设备像素分辨率的抗锯齿上采样 pass（基于本地修复的 r186 fork） | 不是浏览器 CSS 拉伸，也不是直接未修复使用的上游 `TAAUNode` |
| 编码辐照度探针 | FP32 历史保持线性，探针图集（`updateKernel`、`rescaleKernel` 与边界拷贝）按统一幂函数编码写入、查询端按对应逆函数还原并先于级联/曝光换算的存储与插值协议 | 不是 sRGB 色空间转换，也不是仅改单处写入的局部 hack |
| 逐像素追踪层 | 从不透明预通道深度与几何法线出发，调用 `render/trace` 最小可见性与采集接口生成阴影遮罩和一阶漫反射估计的两个 pass | 不是独立渲染器，也不是完整多弹射路径追踪 |
| 阴影遮罩 | 每盏投射阴影灯光占一个通道的屏幕空间标量平均可见性纹理（最多两张 4 通道纹理），在不透明表面替换该灯最终阴影可见性 | 不是持久化阴影贴图，也不是受遮挡面光源的逐样本 LTC 高光积分 |
| 逐像素 Final Gather | 每个有效像素（`covered`：预通道不透明且材质被 `giSplit` 拆分，排除 blend/transmission）向半球发射真实一阶漫反射光线、命中点着直接光并读取加固探针获取二阶及以上反弹的局部采集估计 | 不是 8×8 稀疏屏幕探针插值，也不是 SSILVB 屏幕空间 SSGI |
| 视口静止精化 | 视口停止交互操作后，在不重建着色器管线的前提下切入原生 DPR 渐进累积（光追阴影 + Final Gather + 去强降噪 GGX 反射），改变光照输入时清空回归交互态，只改辉光时保留采样 | 不是离线手动导出任务，不阻塞交互 |

**共享不变量**（J 编号，承接 `scene-world-space-gi` 的 I1–I9）：

- **J1 探针承接多反弹与交互态**：Final Gather 只计算一阶漫反射反弹；命中点的二次及以上反弹、运动视口漫反射及粗糙反射回退均依赖 Q2 加固后的 DDGI 探针。采集结果不写回探针。
- **J2 一份材质与光照定义**（承接 I2）：`render/trace/` 暴露最小有限距离可见性（复用 `clip` 重试与发光面取点）和可配置一阶采集入口，不复制材质预设、贴图解码或光源发光面几何定义，确保阴影半影、高光与命中点着色同源一致。
- **J3 导出真 SSAA、独立抖动与零跨帧污染**（承接 I3）：导出与 `render_view` 绕过 TRAA 递归历史混合，由**唯一相机抖动所有者**按每图有效样本序号（独立于探针预热帧与时域稳定帧）施加并成对恢复 Halton 偏移（同步向 `velocity` 提供未抖动投影），配合 `AccumulateNode` 实现等权平均、确定且锐利的真 SSAA；采样序列只取有效帧序号与像素坐标，不留跨图状态。
- **J4 场景与范围边界**（承接 I4、I5）：仅在 `scene.render` 增加辉光开关及三个数值，沿用 `set_render` 按键合并。除 **Q1 公共 `cubePCSS` 坡度深度余量缺陷修复**（同步消除工作台与实时 GI 的面光源斜条纹，遵从现行 `data: 光源尺寸` 规则递增 `lightModelVersion`）外，本 Epic 其余能力只作用于实时 GI 既定范围（最终渲染、`lit` 导出、`render_view` 的 `lit`）；白模、线框、材质预览、线稿、正交视图不受影响（Reversed-Z 若经 Q3 确认全局开启，须保证全模式深度顺序正确且允许像素差在阈值内）。
- **J5 阴影与遮挡不重复计入**：同一盏灯在同一像素要么读光追阴影遮罩、要么读阴影贴图，绝不相乘；标量阴影遮罩估计每灯平均可见性（`lightContrib × avgVis`）；主光被光追时屏幕接触阴影权重置 0；逐像素采集替代探针后不叠加全半径 SSGI AO。
- **J6 保真与故障隔离**。保留所选追踪、几何、效果与采样。慢设备允许延长时间。容量不足先等质分段，底座或单 pass 不可用时保留可用资源、隔离失败并说明影响。诊断画面与有效交付分开。只有创作者明确选择兼容方案，才能按新目标重新计样，授权不得跨用途。
- **J7 严守 WebGPU 三阶段资源与 TSL 写法契约**：**材质阶段、追踪阶段与全屏合成/后处理阶段**（按视口含贴图、clip、体积、辅助对象与后处理的最重路径计）每着色阶段纹理绑定各自严格 $\le 16$ 张（遵循教训 `webgpu-16-textures-metal-only`）；不透明 GI 材质走光追阴影遮罩时**只绑定遮罩纹理，不得用运行期 uniform 分支同时绑定阴影贴图与遮罩**；按像素分叉内禁用隐式导数采样，分叉前共享表达式一律 `.toVar()`，含 `Loop` 的 `Fn` 按调用新建或带显式 layout。
- **J8 投阴影灯光集合不变**：仍沿用 `objects/shadowBudget.ts` 的表面阴影预算选择结果（最多 8 张贴图预算，平行光/太阳级联占 4 张），视口、导出与助手读取同一组投阴影灯光。

- **J9 光照与后处理分离**。稳定的线性 HDR 画面是只读输入。辉光不能反馈到测光、反射、探针、景深或累积。修改效果只影响后处理与呈现，显示辅助层不参与任一成像阶段。

**数据所有权**
- 文档只保存辉光偏好，所有机位共享。有效参数由渲染用途与背景决定，服务端采用相同规则判定导出指纹。
- TAAU/TRAA 历史、相机抖动状态、阴影遮罩、Final Gather 缓冲、Bloom 中间目标与视口静止累积缓冲均为渲染端 GPU 派生状态，属于 `SceneRenderer` 或单条 `RenderPipeline`，不写入场景、不持久化。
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
  COMP --> ATM[雾 · 空气透视 · 体积]
  ATM --> AA[Q1 清晰度与累积分支<br/>交互: 修复版 TAAU 或 DPR 解耦 + TRAA<br/>导出/静止: 景深、独立抖动及线性累积]
  AA -->|精化与离屏| HDR[已确认的 HDR 纹理]
  HDR --> POST[独立后处理 · 按需辉光或旁路]
  POST --> TM[夜景外观、AgX 与输出编码]
  AA -->|交互| TM
  TM -->|交互锐化或直接显示| OVER[视口辅助层]
  TM -->|离屏| OUT[导出或助手回看]
```

**跨模块职责与增量边界**：

| 模块 | 新增/变更职责 | 非职责 |
|---|---|---|
| `render/nodes/`（本地 AA/TAAU fork、`SharpenNode` 封装、更新 `SSRTraceNode.js`） | 修复 `TAAUNode` 双附件与除零、实现 Catmull-Rom 历史与 YCoCg 裁剪、保留透明 4D 裁剪与空天空精确零；为 RCAS 补纯黑/纯白零分母与覆盖率约束；Q6 先对照开启 `SSRTraceNode` 已有 `binaryRefine`（按需再考虑 Hi-Z）与粗糙探针光泽回退 | 不负责场景同步与管线模式调度 |
| `render/probes/`（`cascade.ts`、`kernels.ts`、`lookup.ts`、`volume.ts`） | 统一线性 FP32 历史与编码图集写入（`updateKernel` + `rescaleKernel` + 边界）；深度矩归一化 `(E[u], E[u²])` 与非负方差；`probeIrradiance` 拆分 `nGeom` 与 `queryDir`；单变量实测抗漏光与障碍距离约束重定位 | 不负责逐像素采集与屏幕合成 |
| `render/lightModel/shadowFilter.ts` 与光照阴影可见性入口 | Q1 公共修复 `cubePCSS` 坡度自适应深度余量（工作台与实时 GI 共享）；Q4 在**每灯最终可见性层**（而非仅 `shadowFilter.ts`）为不透明 GI 材质读取光追阴影遮罩（覆盖 `size = 0` 且绕过 `ShadowNode`/`PointShadowNode` 视锥裁切），半透明与体积保持阴影贴图 | 不负责阴影射线追踪 |
| `render/trace/`（`hit.ts`） | 向 `render/traced/` 暴露最小有限距离可见性（复用 `clip` 重试与发光面取点）及可配置一阶采集接口，不破坏现有反射与探针路径 | 不负责屏幕预通道与合成编排 |
| `render/traced/`（Q4 新建目录） | 承接逐像素追踪层：预通道世界位置/几何法线重建与偏移、确定性采样序列、光追阴影遮罩 pass、逐像素漫反射 Final Gather pass | 不负责 BVH 构建与材质表（复用 `render/trace/`） |
| `render/realtimeGI.ts` & `render/sceneRenderer.ts` | 编排 Q1–Q6 管线：导出独立相机抖动所有者与 `AccumulateNode` 重置；明确各 pass 分辨率解耦与历史作废；管理统一深度辅助、隔离单 pass 失败、视口冷/暖零重编译动静切换、只读 HDR 交接与三阶段 ≤ 16 纹理预算 | 不修改场景文档与编辑器状态机 |
| `Viewport.tsx` & `host/render.ts` | 解除视口实时 GI 的 `pixelRatio: 1` 硬锁（支持交互超分/解耦 + 静止原生 DPR 渐进收敛，交互或编辑立即清空复位，降级设备不空转）；更新导出预估时限与状态提示 | 不实现着色算法 |
| `render/postProcessing.ts` 与 `panels/RenderPanel.tsx` | 后处理读纹理与参数快照，管理效果资源和合成。面板负责试调、提交与显示是否生效 | 不持有采样序列，不反向改变光照 |
| `backend/internal/creativescene`、`creativeagent` 与 OpenAPI | 场景设置读写、校验、助手说明与指纹。Q1 递增 `lightModelVersion`，Q6 递增 `worldTraceVersion` 并计入有效辉光 | 不保存纹理、预览态或本机故障 |

**依赖方向**：`Viewport` / `host/render` → `sceneRenderer` → `realtimeGI` → `{ render/traced, render/probes, render/nodes, render/lightModel }` → `render/trace`。`render/trace` 底座不反向依赖 `traced/` 或 `probes/`。

**失败与恢复**：
- **底座状态与单 pass 失败分离**：区分 `ready/full`、`ready/proxy`、底座不可用（`tooLarge`/`off`/`failed`，可显示标明缺项的诊断画面）与**仅单个新增追踪 pass 编译/运行失败**（按 pass 粒度监听，只关闭该失败 pass，保留可用 Q2 探针与反射，**不调用会释放全部精度层的 `trace().fail(true)`**）。
- **离屏恢复**。任一目标 pass 失败即作废受污染结果，同目标修复后从零计样。无法满足则停止该图并报告，不能以关闭光追阴影或 Final Gather 的结果替代。授权替代方案按新目标重拍，记录实际路径并与原目标的有效性隔离。
- **AA/后处理回退**：Q1 本地 TAAU/RCAS 在极端驱动异常时可提示切换 TRAA，须经选择后应用；设备丢失沿用现有 `SceneGPU` 恢复与重建流程。

## 技术选型

| 议题 | 选择 | 理由与适用边界 | 备选与不采用原因 |
|---|---|---|---|
| **视口清晰度与抗锯齿** | **已锁定（Q1）**：交互期采用**方案 B+（原生 DPR 主渲染 + 1× CSS 效果 + `upsampleLowResBilateral` + Catmull-Rom + YCoCg TRAA）**，配仅限欠采样材质贴图的负 `mipBias` 与带除零守卫的 `SharpenNode`；导出/静止跳过 TRAA 混合与导出 RCAS，由独立相机抖动所有者 + `AccumulateNode` + `raw-history`（`warmup = 2`）做真 SSAA | Q1 实测方案 B+ 在 2× 屏 `lap_rms ≥ +30%` 且无上游 `TAAUNode` 双附件/细线锁风险，显式解耦防止 `SSGINode` 4× 膨胀；导出真 SSAA + `raw-history` 兼顾锐度、反射细节与确定性 | 直接把全管线升至 DPR=2 会让 SSGI/SSR 耗时暴涨；上游 `TAAUNode` 存在 Metal 校验与细线锁风险 |
| **探针抗薄墙漏光** | **已锁定（Q2）**：线性 FP32 历史 + 全写入点统一编码图集（`PROBE_ENCODING = 'cross'`、`PROBE_GAMMA = 3`、`PROBE_BACK_FLOOR = 0.02`、`PROBE_BIAS_SCALE = 0.5`）+ 归一化深度矩 `(E[u], E[u²])` + 独立 `nGeom` 与 `queryDir` + 障碍距离重定位 | Q2 单变量实测在压制薄墙漏光与封闭暗室能量守恒间达到最优平衡，并根除深度矩 FP16 精度与方差缺陷 | 无限加密 DDGI 网格（如 32³）显存与射线开销暴涨 8 倍不可承受；`γ = 5` 或过激背面裁切导致暗室退回天空偏亮 |
| **一阶漫反射与接触遮挡** | **已锁定（Q3 → Q5）**：**Fragment Pass** 逐像素 Final Gather（`render/trace` 暴露 `gatherOne`），默认追原始几何层 `handle.reflect`（只有明确选择代理目标时才使用代理，容量压力先走等质计划）、**全程纯 BVH（`maxDistance = 0`）**、**`K = 1` + 辐照度空间 3×3 深度/法线引导双边滤波**、**`envMip = 0.5`**、**不叠额外 AO（导出/精化态跳过 SSGI pass）**；硬性不变量：**二跳查 `probeIrradiance` 时 `V` 固定传命中面几何法线 `nGeom`** | Q3 实测 Fragment 比 Compute 少 1 纹理槽（`11/16` vs `12/16`）且性能持平；全程纯 BVH 远优于 1m/2m 限距及 SS+BVH（SS+BVH 在 `thin-wall` 误差炸至 `33.92%`）；`K=1 + 3×3` 引导滤波在 64f/16f 均达标；跳过 SSGI 省整 pass 且接触 ROI 已在 `0.34%–3.41%`；Q3 旧光照下 `V=nGeom` 降低了暗室天花板读数（`0.0597 → 0.0101`）。生产物理天空仍有局部亮边，按 U13 复核 | 不做 8×8 Screen Probes 或 ReSTIR GI；不做限距回退或 SS+BVH 混合；二跳禁用 `V = -dir`；不叠导出 SSGI |
| **物理软阴影** | 短期（Q1 已落地）：公共修复 `cubePCSS` 坡度深度余量（`lightModelVersion → lights-v3`）；正式（**Q3 锁定 → Q4**）：**Fragment MRT Pass**（`outputStruct` 写 1–2 张 RGBA 遮罩），挂于 `GILightingPass` 派生 `PassContext` 的 **`builder.context.getShadow`**；起点沿 `nGeom` 抬起（原始档 `1 mm`、代理档 `3 mm`），背光早退用平滑着色法线 `n`；`GILightingPass` `base` 附件显式设为 `UnsignedByteType + SRGBColorSpace` | Q3 实测 Fragment MRT 在 2K 比 Compute 快 3–5% 且少 1 纹理槽；`builder.context.getShadow` 覆盖 `size = 0`（精确二值）与 85 m CSM 远影，满预算 8 灯不透明材质仅 `9/16` 纹理（`0` 阴影深度图）；`lift = 3 mm` 将 600k-tri 代理误自影降 8.5×（`0.171% → 0.020%`）；平滑法线早退避免曲面终结线竖条；显式 `base` 格式防止与 `realtimeGI` 材质缓存键冲突 | 仅改 `shadowFilter.ts` 会漏 `size = 0` 且受旧阴影视锥裁切；Compute 需多占 1 个槽且 2K 略慢；受遮挡 LTC 高光严格积分留待路径追踪 |
| **深度精度与光学后处理** | **深度已锁定，辉光须标定**：保留 Q1 建立的 `render/depth.ts` 统一深度辅助，**Q4 暂缓启用 WebGPU `reversedDepthBuffer`（保持正向深度独立交付）**；Q6 首选 Three 内置 `BloomNode`，须通过跨尺寸扩散、旁路和预算对照并先测现有 `SSRTraceNode.binaryRefine` 开关 | Q3 实测 `three@0.186.1` 开启 Reversed-Z 触发 32 条 `GPUValidationError`（`CopyTextureToTexture` `Depth32Float → Depth24Plus` 校验失败、破坏 `gi_lit_cornell` 45.4% 像素），且需改 9 处本地文件 + 分叉 3 个上游节点（`DenoiseNode`/`SSSNode`/`SSRNode`）；而正向深度在 `≤ 80 m` 误差仅 `0.002–1.05 mm`（`< 3 mm` 代理抬起），收益与风险严重倒挂 | 不在 `three@0.186.1` 强推 Reversed-Z；不引入外部后处理库；不为透明 PNG 发明辉光 alpha 合成协议 |
| **视口动静切换与运动期 GI** | **已锁定（Q3 → Q6）**：采用**候选 S1（预构建双管线 / 双 `PassContext` 指针切换）**，复用 `deferredBuild.ts` / `SceneRenderer.next` 异步预热精化管线；**运动期维持纯 Q2 探针**（不加半分辨率运动 FG）；顺手修复 `gpu.ts` `saltMaterials()` 对 `probeLightFragment` 的兼容 | Q3 实测 S1 在 `?cold=1` 冷首次停手与暖再次停手均 `Δprograms = 0`、`ΔWGSL = 0`、首帧 `27–33 ms`、编辑清零残影 `0.000000`；运动期 0.5× CSS FG 在无额外时域降噪时噪点过高，加降噪会突破 Metal 16 纹理上限 | 放弃 S2 单管线 uniform 开关（增加常驻纹理与分支复杂度）；运动期不加半分辨率 FG |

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
- **跨 pass 分辨率与历史作废规则**：Q1 设计阶段必须明确预通道、光照、SSGI（禁止 `SSGINode` 随 drawing buffer 隐性 4× 膨胀）、SSR、beauty、velocity、DOF 与辅助对象的分辨率解耦关系，以及 resize、输入尺度切换、播放、镜头切换与场景编辑时的历史作废触发点；Q6 只将影响原始 HDR 的变化纳入该重置契约。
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
- **Q4 正式光追软阴影（出图、静止视口精化与 `render_view`，Q3 锁定）**：
  - **阴影遮罩 pass**：预通道之后、光照通道之前以 **Fragment MRT Pass**（`outputStruct` 写 1–2 张 RGBA 遮罩）运行，覆盖 `shadowBudget.ts` 选出的投射阴影灯（含 `size = 0` 与有尺寸太阳/球形/聚光/矩形/椭圆面光源）。每像素每灯每帧在物理发光面确定性取样 1 点，起点沿几何面法线 `nGeom` 抬起（原始档 `1 mm`、第 2 档代理 `3 mm`），背光早退判别使用平滑着色法线 `n`（防止 64 段曲面终结线竖条），经 `render/trace` 暴露的 `occludedWithin`（复用 `clip` 重试）发射阴影射线写入标量平均可见性；背对灯光或超出光锥/距离直接记 0。
  - **光照通道接入点与附件契约（重要）**：挂于 `GILightingPass` 派生 `PassContext` 的 **`builder.context.getShadow`**（覆盖 `size = 0` 灯且完全绕过 `ShadowNode`/`PointShadowNode` 视锥与近远裁切）；不透明 GI 材质走遮罩时**仅绑定遮罩纹理（`depthTex = 0`，满预算 8 灯材质阶段 `9/16` 纹理）**；`GILightingPass` 的 `base` 附件必须显式设为 `UnsignedByteType + SRGBColorSpace`（与 `realtimeGI` 共用材质缓存键一致）；主光追踪时关闭 `SSSNode` 屏幕接触阴影；半透明表面与体积保留阴影贴图路径（玻璃 `13/16` 纹理）。

### 4. 逐像素漫反射 Final Gather 与合成接入（Q5）

- **`render/trace` 接口扩展**：暴露可配置一阶采集入口 `gatherOne`，**Fragment Pass** 执行，默认追原始几何层 `handle.reflect`（只有明确选择代理目标时才使用代理，容量压力先走等质计划）、**全程纯 BVH（`maxDistance = 0`）**、**`K = 1` + 辐照度空间 3×3 深度/法线引导双边滤波**、未命中天空采用 **`envMip = 0.5`**，严格保留背面置 0 与 `clip` 重试，每个追踪 shader 只绑定一层几何（`11/16` 纹理）。
- **滤波位置**。Q3 在累积的辐照度上执行 `F(mean(E_k))`。Q5 逐帧对辐照度执行 `F(E_k)`，同一结果供镜面与最终合成使用，再按原有方式累积成片。直接滤成片会连同材质和高光一起模糊。两种顺序会受到亚像素抖动、半精度钳位及反射历史的不同影响。固定射线、曝光、抖动与机位，按 AC-Q5-3、AC-Q5-4 核验 16/64 帧噪点、接触区域、薄墙、透明细边和高光。未达标时保留 Q3 参考，重新评估独立辐照度累积，禁止通过加大模糊半径掩盖偏差。
- **二跳探针查询硬性不变量**：`gatherOne` 在一阶命中点调用 `probeIrradiance` 承接二阶及以上反弹时，**`V` 参数必须固定传入命中面几何法线 `nGeom`（严禁传 `-dir`）**，防止 `0.8 * V * 0.5 * s` 偏移把贴近薄墙拐角的短射线反推穿出 2 cm 墙外误采室外阳光探针。
- **有效像素定义（`covered`）**：沿用原 `scene-traced-lighting` 语义——预通道存在不透明表面且光照通道对该材质执行了 `giSplit` 拆分（排除 `blend` 与 `transmission` 材质）。
- **估计公式、跳过导出 SSGI 与双路供给**：
  ```text
  E_raw(p, k) = π · L(p', ω_1)        // 每帧按着色法线余弦分布取一条射线
  E_gather(p, k) = F_3x3(E_raw, depth, normal)  // 按帧滤波，再供给反射与最终合成
  // 同一份 E_gather 同时供给 seen（镜面反射读取）与最终 composite；导出/静止精化态跳过 SSGI pass（ao = 1.0）:
  diffuse = mix(A_env, kd · c_E · E_gather / π, covered) + A_light · fill
  ```
  - 消除几何已建模且追踪射程内的一阶薄墙漏光，自然产出物件接地暗部、桌下/墙角缝隙遮挡与近场渗色；
  - 导出/静止精化态 `ao = 1.0`（跳过 SSGI pass，省去整 pass 开销且接触 ROI 已在 `0.34%–3.41%` 误差内）；双路供给 `seen + composite` 在 Metal 实测全链路 `≤ 16/16` 纹理、`0` GPU 校验错误。

#### 4.1 物理天空下的共享探针止漏（Q5）

Q3 旧场景缺少夜空和大气字段，走普通光照。Q5 补齐后，封闭暗室均值虽然低于原探针，局部峰值却显著上升。关闭命中点间接光能让暗室归零，也会让带窗房间损失大量反弹光。J1 保留一阶真实采集，二跳及以上由探针承接。需验证以下假设。

1. **定位能量来源。** 对同一冻结体积、相同射线分开记录预乘探针项、覆盖率和未覆盖环境项。真实天空未命中、表面覆盖不足和探针历史中的光照分开分析。只允许测试读回，正式计时不带诊断。
2. **单变量验证。** 探针项主导时先单独验证探针更新射线命中后的偏移，再查跨墙插值、重定位及历史。环境项主导时区分遮挡、级联边界、未成熟与无效探针。保留开放面和范围外的环境光。各候选各自重新预热，禁止沿用另一候选的历史。
3. **选择与回退。** 原 Q2 实现和 Q4 成片独立冻结。实验默认关闭，只有满足 AC-2、其余 Q5 验收与共享调用方回归的最小修正才可进入生产。保持几何与着色法线分工、线性历史、深度矩、曝光和覆盖率协议。若现有方案不足，保留失败并另提增加一次真实反弹的成本对照，未经审阅不加射线或通道。

### 5. 视口静止自动精化与编辑无残影（Q6）

```mermaid
stateDiagram-v2
  [*] --> Interactive: 进入最终渲染 / 任意相机、物件、灯光、材质变化
  Interactive --> Interactive: 运动中: Q1 方案 B+ 清晰度 + Q2 加固纯探针 + 坡度修复 PCSS + 粗糙探针回退（不加半分辨率 FG）
  Interactive --> Refining: 停止操作达到静默时限且光追底座/探针就绪
  Interactive --> IdleDegraded: 底座不可用或降级设备在交互收敛后停止重绘（不空转）
  Refining --> Refining: S1 预构建双管线指针切换 → 原生 DPR + 光追阴影 + Final Gather + 独立抖动 AccumulateNode
  Refining --> Settled: 达到目标收敛帧数（64f，停止请求帧，不空转）
  Refining --> Interactive: 取景、播放或光照输入变化（立即清空累积，探针按编辑版本更新）
  Refining --> Refining: 只改辉光，保留已确认样本
  Settled --> Settled: 只改辉光，重做后处理并停绘
  Settled --> Interactive: 取景、播放或光照输入变化（立即清空累积）
  IdleDegraded --> Interactive: 取景、播放或光照输入变化
```

- **冷/暖零重编译（候选 S1 锁定）**：复用 `deferredBuild.ts` / `SceneRenderer.next` 异步预构建精化管线，停手瞬间通过**双管线 / 双 `PassContext` 指针切换**切入精化态（Q3 实测 `?cold=1` 冷首次停手与暖再次停手均 `Δprograms = 0`、`ΔWGSL = 0`，首帧 `27–33 ms`）；停手后若单帧追踪超预算允许限速步进，保持交互一触即断；Q6 顺手修复 `gpu.ts` `saltMaterials()` 对 `probeLightFragment` 的 `getNodeType` 兼容以便 e2e 使用 `gpuTestHooks.cold`。
- **运动期维持纯 Q2 探针**：运动期不叠加半分辨率运动 FG（避免无时域降噪噪点过高或引入额外降噪突破 Metal 16 纹理上限）。
- **编辑无残影**：拖动物件、改灯光或材质时立即清空累积缓冲与 AA 历史并复位有效样本序号，按新状态收敛无旧位置残影（Q3 实测 `0.000000` 残影）。

### 6. 深度语义、Reversed-Z 暂缓、光学后处理与三阶段绑定预算

- **统一深度语义与 Reversed-Z 暂缓**：
  - 保持 Q1 建立的 `render/depth.ts` 三种深度辅助语义（原始设备深度、近远比较深度、view-Z）；
  - Q3 实测确认 `three@0.186.1` 开启 `reversedDepthBuffer: true` 会触发 32 条 `GPUValidationError`（`CopyTextureToTexture` `Depth32Float → Depth24Plus` 格式校验失败、每帧无效 CommandBuffer）并破坏 `gi_lit_cornell`（45.4% 像素超差），且需改 9 处本地文件与分叉 3 个上游节点（`DenoiseNode`/`SSSNode`/`SSRNode`）；而正向深度在 `≤ 80 m` 误差仅 `0.002–1.05 mm`（远小于 `3 mm` 代理抬起），**Q4 明确暂缓 Reversed-Z，保持正向深度独立交付**，待未来升级 Three.js 修复上游节点后再议。
- **独立后处理与反射细化（Q6）**
  - 光照图在景深、线性累积和验证后发布只读 HDR。后处理图按需执行标准辉光，再走夜景外观、AgX 和输出编码。交互、透明、关闭和零强度绕过辉光。曝光只应用一次，保留原 alpha。
  - 内容代次决定原图能否复用，效果版本只约束呈现。仅修改辉光时不重新编译光照图、不推进采样、不更改预热状态。每个视口只保存当前代次的确认图与候选，离屏拍摄独立。控件与输出采用相同参数语义，旁路不修改场景。
  - 原图有效而效果失败时，视口展示原图并提示。普通截图须满足当前目标，明确要求记录故障时才可取标注缺项的同版展示。离屏若无法满足明确请求的效果，不把缺效果的结果当作真实成片保存。场景采样故障沿用 J6。
  - `SSRTraceNode` 先对照打开仓库已内置的 `binaryRefine` 开关（`SSRTraceNode.js:93, 1333`），粗步进漏交占主导时先提交对照再评估 Hi-Z。
- **Metal 三阶段 ≤ 16 纹理红线（J7）**：Q3 已在 Metal 真机实测确认满预算 8 灯不透明材质 `9/16`（玻璃 `13/16`）、阴影追踪 `4/16`、FG 追踪 `11/16`、含 Volume + aside 全屏合成 `15/16`（双路 `E_gather` `≤ 16/16`）；Q4/Q5/Q6 落地时继续按三阶段实机守线，超限必拆独立 RTT pass。

### 7. 能力、容量、故障隔离与渲染指纹

- full、proxy、tooLarge、off 描述已有底座状态。先核对目标。需要完整几何时不能自动选 proxy，要求世界空间贡献时不能用屏幕空间交付。对压力场景同时验证等质分批与硬能力缺失的不同回执。
- **指纹版本策略**：
  - **Q1（已落地）**：公共 `cubePCSS` 修复在同次提交将 `lightModelVersion` 从 `lights-v2` 升至 `lights-v3`（遵从现行 `data: 光源尺寸` 契约）；
  - **Q6** 完成全部成像改动后一次性将 `worldTraceVersion` 从 `1` 升至 `2`。另按通道和有效背景计入启用中的辉光数值，避免未生效的设置污染指纹。
- **导出时限与探针冻结（Q3 标定）**：`engines.ts` `worldNs` 在 Q4 增至 `14`、Q5 增至 `22`；64 帧导出在探针预热后冻结探针（`PICTURE_AFTER_WARMUP = 'freeze'`）；慢设备当前保守沿用 `slack = 8` 且坚持 J6 不降低出图采样数（待后续 U8 低性能设备补测校准）。

## 接口设计

沿用已有读取和命令接口。四项增量由 [Epic 目标契约](contracts.md) 定义，Q6 一次交付。
- `data: MODIFY 场景文档` 规定辉光设置、历史读取和存储、实际成像指纹与 `worldTraceVersion` 升版。
- `api: ADD 场景辉光读写` 扩展原有命令和读取投影，包含 OpenAPI、助手与兼容策略。
- `architecture: MODIFY 场景模块`：更新前端实时 GI 渲染职责，涵盖清晰度超分/抗锯齿、探针抗漏光、逐像素追踪层、视口静止精化、独立后处理与隔离降级。
- `patterns: MODIFY 场景着色写法`：登记本地 AA/超分 fork、导出独立抖动与绕过时域混合规则、探针统一编码与归一化深度矩、深度辅助语义、逐像素追踪层接口与三阶段 ≤ 16 纹理绑定红线（完整保留既有原始几何精度与透明 TRAA 资源所有权守卫）。

## 验证与交付

- **改前基线与阶段对照**：
  - **Q1 开工前**：固化 3 个新参考场景并留存同机位/曝光/分辨率/ROI 的改前基准图与交互帧时；
  - **Q1**：2× 屏视口锐度、2K 导出斜边亚像素样本覆盖与反射噪点、透明背景黑白底复合（无除零 NaN / 空天空精确零）、工作台与实时 GI `cubePCSS` 无条纹；
  - **Q2**：3 项编码/重标定/深度矩数值单测 + 单变量对照表（固定终态参考）+ 单面/双面/封闭几何重定位 + 室内粗糙面无泛蓝；
  - **Q4/Q5**：阴影对照 1024-sample 可见性参考（含 `size = 0` 硬边与超差像素比），采集对照逐像素参考，64 帧导出与 16 帧 `render_view` 平坦区噪点；
  - **Q6**：冷/暖停手零重编译、编辑清零无残影、降级设备停止重绘、辉光读写与调参不重采样、关闭和透明完整旁路、三阶段 Metal ≤ 16 纹理与 M4 Pro 整体验收，低性能设备按 U8 后续补测。
- **验证门禁**。按 `AGENTS.md` 区分阶段。Q6 涉及 OpenAPI 生成与跨包读写，运行 `make generate`、`make generate-check`、`make check-go`、前端构建与受影响测试、真机画质及性能对照。合回时在主检出执行 `make check-merge`。

### Q5 物理天空复验

按 AC-2 验证原有均值及分区误差，再分别核对暗室峰值、墙角相对邻墙亮度、Q4 全尺寸成片回归。Q2 线性探针读数与 Q4 经色调映射的成片分开比较。记录最差位置、局部放大图、原图哈希与逐场景结论。保留 Q5 初版作失败对照。共享查询变化须复验主视图、屏幕外反射、运动期粗糙反射、降级和资源释放。Q5 结果见[集成记录](roadmap.md)。Q6 在合入版本上复验，静止精化和辉光不能遮掩运动时的漏光或性能回退。

### Q5 性能归因与验收

- 固定 [Q4 机位和计时边界](../2026-10-24-scene-performance/discovery/research/scene-stress-geometry-and-timing.md)，比较 Q4、Q5 和关闭光追阴影的诊断组。对照时恢复各自的探针策略。记录几何档位、降级标志、有效样本数和图像，分开测冷启动和热态。
- 按 `prepass → shadowMask → lit` 和 `prepass → finalGather → finalGatherFilter` 分别登记实际工作量。记录 CPU 提交与可获得的 GPU 时间，计时诊断和正式出图分开运行，避免读回同步影响结论。
- 2011 万面描述去重几何。每通道的可见实例数、提交面数和 draw 数一起记录。超出 35 秒先定位成本，交由性能 Epic 对照验证，保持原阈值、64/16 帧和完整光栅几何。

## 未决事项

| # | 问题或假设 | 影响子项 | 状态与已锁定结论 | 解决/复核时点 |
|---|---|---|---|---|
| U1 | 视口清晰度方案比选与各 pass 分辨率解耦 | Q1、Q6 | **已锁定（Q1 落地）**：方案 B+（原生 DPR 主渲染 + 1× CSS 效果 + `upsampleLowResBilateral`），导出关 RCAS | Q1 已完成 |
| U2 | 导出绕过 `RecurrentDenoiseNode` 后的 SSR 多反弹历史与残余噪点 | Q1、Q6 | **已锁定（Q1 落地）**：`raw-history`（`warmup = 2`），64/16 帧噪点达标 | Q1 已完成 |
| U3 | 探针编码变体、背面权重、偏移、`coverage` 回退与运动视口短 AO | Q2 | **已锁定（Q2 落地）**：`PROBE_ENCODING = 'cross'`、`PROBE_GAMMA = 3`、`PROBE_BACK_FLOOR = 0.02`、`PROBE_BIAS_SCALE = 0.5` | Q2 已完成 |
| U4 | Final Gather 追原始/代理、全程/限距、纯 BVH/混合及起点抬起量 | Q4、Q5 | **已锁定（Q3 穿刺）**：默认追原始层 `handle.reflect`、全程纯 BVH（`maxDistance = 0`）、沿 `nGeom` 抬起（原始 `1 mm` / 代理 `3 mm`）、二跳探针 `V = nGeom` | Q3 已完成 |
| U5 | Final Gather 采样与滤波位置 | Q5 | Q3 已锁定 `K = 1`、`envMip = 0.5`、3×3 引导双边核及跳过导出 SSGI。Q5 采用逐帧辐照度滤波，与累积后参考对照 | Q5 验收前 |
| U6 | 阴影遮罩与 FG 用 Fragment/Compute、每灯最终可见性入口与三阶段 ≤ 16 纹理 | Q4、Q5 | **已锁定（Q3 穿刺）**：双 pass 均用 Fragment（阴影 MRT），挂 `builder.context.getShadow`，三阶段实测 `9/16`（玻璃 `13/16`）、`4/16`（FG `11/16`）、`15/16`（双路 `≤ 16/16`）；`GILightingPass` `base` 显式 `UnsignedByteType + SRGBColorSpace` | Q3 已完成 |
| U7 | 第 2 档（仅代理层）下光追阴影与 FG 的自阴影表现 | Q4、Q5 | **已锁定（Q3 穿刺）**：代理档沿 `nGeom` 抬起 `3 mm` + 平滑法线 `n` 背光早退（600k-tri `falseSelfShadow 0.020%`、`MAE 0.00138`） | Q3 已完成 |
| U8 | 低性能参考设备耗时标定（AC-8 双设备校准） | Q4、Q5、Q6 | **已知验证限制（延期后续补测）**：owner 2026-12-08 确认当前暂缺配套低性能设备，先行推进 Q4–Q6；当前保守沿用 `engines.ts` `slack = 8` 且坚持 J6 不降采样数，待设备到位按 Q3 `thresholds.md` §3 四步清单补测校准 | 后续独立补测 |
| U9 | WebGPU `reversedDepthBuffer` 全模式与 GI 各 pass 兼容性 | Q4 | **已锁定（Q3 穿刺：暂缓）**：`three@0.186.1` 存在 `Depth32Float → Depth24Plus` 复制校验阻断（32 条 GPU 错误）且正向深度 `≤ 80 m` 误差 `≤ 1.05 mm`，Q4 保持正向深度独立交付，保留 `render/depth.ts` 待 Three.js 升级后再议 | Q3 已完成 |
| U10 | 视口冷/暖停手零重编译切换与运动期半分辨率 FG 性价比 | Q6 | **已锁定（Q3 穿刺）**：候选 S1（预构建双管线 / 双 `PassContext` 指针切换）冷/暖均 `Δprograms = 0`、`ΔWGSL = 0`；运动期保持纯 Q2 探针，不加半分辨率 FG；顺修 `gpu.ts` 兼容 | Q3 已完成 |
| U11 | 全部 AC 的具体数值阈值与导出时限常数 | Q2–Q6 | **已锁定（Q3 穿刺）**：AC-1..AC-8 数值阈值已回填 `proposal.md`；`engines.ts` `worldNs`（Q4 `14` / Q5 `22`）与 `PICTURE_AFTER_WARMUP = 'freeze'` 已标定 | Q3 已完成 |
| U12 | 存量草稿 issue（`scene-probe-thin-wall-bias`、`scene-probe-mirror-grazing-dots`、`scene-gi-box-room-mirror`）清理与归并 | Q1、Q2 | **已归档关闭（Q2 后，`67eb79ca`）**：三项草稿均已由 Q2 覆盖并归档关闭 | Q2 后已完成 |
| U13 | 物理天空下暗室峰值与成片亮边的来源 | Q5 | 已完成。Q5 在生产物理天空下逐项复验，保留普通光照历史对照。共享探针按几何决定覆盖，遮挡证据约束亮度插值，运动时保留近缝保护。见[审查后复验](discovery/research/q5-neon-recheck.json) | Q5 已集成，Q6 复验 |
