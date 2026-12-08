# Epic: scene-render-quality — 实时 GI 渲染质量专项优化

永久需求文档：本 Epic 的目标、边界和交付计划。整体方案见 `design.md`，目标契约见 `contracts.md`。项目 `.lti/contracts/` 记录当前已交付事实。

本 Epic 建立在前序已验收 Epic `scene-world-space-gi`（光追底座、屏幕外反射、DDGI 探针）之上，**完整整合并取代尚未开工的 `scene-traced-lighting`**，统筹解决当前实时 GI（`realtime_gi`）的清晰度发糊、薄墙漏光、阴影条纹锯齿、近场接触遮挡缺失与高光反射瑕疵，将出图与静止视口推至接近（局部超越软件版）UE5 Lumen 的写实水准，并显著提升交互视口的锐度与一致性。

审计与背景依据见 `discovery/research/gi-blur-leak-and-lumen-gap.md`、`docs/research/scene-render-and-modeling-diagnosis.md` 与 `2026-11-15-scene-traced-lighting/discovery/brainstorm.md`。

## 目标

当前 3D 编辑器在实时 GI 模式下存在四类制约写实观感的突出问题：

- **画面明显发糊**：视口在实时 GI 下锁死 `pixelRatio: 1`（Retina 2× 屏仅 1/4 像素量），叠加双线性 TRAA、无负贴图 mip 偏移、无对比度自适应锐化；导出图在 64 帧累积前仍经过 TRAA 与反射强空间降噪，损失高频锐度。
- **薄墙漏光严重**：像素直接查 0.25~4 m 粗探针网格；线性 HDR 插值缺少感知编码、着色法线误用于背面与偏移、低权重归一化与环境回退失衡、FP16 深度矩精度与方差公式瑕疵、单面薄墙重定位与多反弹雪球放大叠加导致墙角、窗框与薄墙内侧明显漏光。
- **阴影失真与条纹**：阴影贴图在近景硬表面出现锯齿和阶梯；面光源以中心单点立方体贴图加固定余量 PCSS 近似，在实时 GI 与工作台的近景硬表面均产生规律斜条纹，且大面积光源半影不准。
- **画面发飘、偏平、缺少微对比度与反射断层**：间接光完全依赖低频探针，缺乏厘米级接触遮挡与近场渗色；视口中粗糙度 > 0.5 的室内表面未复用探针光泽回退而泛天蓝。

本 Epic 全部完成后：

1. **视口与导出全面变清、变锐**：
   - 视口在交互运动中通过本地修复版时域超分（TAAU）或分辨率解耦输出设备原生分辨率锐利画面，升级历史帧 5-tap Catmull-Rom 采样、YCoCg 裁剪与带零分母保护的温和 RCAS 锐化；
   - 导出与 `render_view` 绕过 TRAA 历史涂抹和反射强空间模糊，由独立的相机 Halton 抖动所有者配合多帧等权累积实现真 SSAA 级别的锐利边缘与物理微表面高光。
2. **薄墙漏光得到双层治理（探针止漏 + 一阶光追阻断）**：
   - 探针层通过统一协议的感知编码、几何法线与查询方向解耦、归一化深度矩与非负方差、重定位与回退策略的单变量实测加固，在交互视口与多反弹链中显著压制薄墙漏光；
   - 出图与静止视口通过逐像素漫反射 Final Gather（一阶真实光线追踪 + 探针承接多次反弹）消除几何已建模且射程内的一阶薄墙漏光，并获得厘米级接触遮挡、桌下/墙角暗部与近场色彩渗色。
3. **阴影达到物理软阴影水准**：
   - 短期在 Q1 作为公共灯光模型缺陷修复立方体 PCSS 坡度余量（实时 GI 与工作台同步消除面光源斜条纹，并遵从现行契约递增 `lightModelVersion`）；
   - 正式通过光追软阴影按太阳、球形灯、聚光灯与矩形/椭圆面光源的真实发光面发阴影射线生成逐灯可见性遮罩：有尺寸光源半影宽度随遮挡物距离自然渐变，无尺寸光源边缘清晰无阶梯，接触处贴合无悬浮、无条纹。
4. **视口停手后自动精化，所见即所得**：
   - 交互操作流畅清晰（帧时不退化）；停止操作后在不重建着色器管线的前提下自动切换到设备原生像素比渐进累积（光追阴影 + 逐像素采集 + 去强降噪 GGX 反射），短时间内收敛到与导出一致的画质并停止重绘不空转；任意操作或场景编辑立即清空累积回归交互态，重新停手后按新状态收敛无旧位置残影。
5. **反射与光学基础补齐**：
   - 视口粗糙表面（`roughness > 0.5`）在屏幕外经材质高光响应接入探针光泽回退，消除室内粗糙面泛天蓝断层；
   - 在 AgX 前接入克制的物理 Bloom（透明背景导出关闭 Bloom，保持完整 alpha 契约）；WebGPU Reversed-Z 经 Q3 实测确认 `three@0.186.1` 存在 `Depth32Float → Depth24Plus` 复制校验阻断且正向深度在 `≤ 80 m` 内误差 `≤ 1.05 mm`，**Q4 暂缓启用，保持正向深度独立交付**，保留 Q1 已建立的 `render/depth.ts` 以便 Three.js 升级后再议。
6. **不新增场景字段与渲染设置，坚持画质优先与优雅降级**：
   - 除 Q1 公共 `cubePCSS` 缺陷修复外，其余均只作用于实时 GI 既定范围（最终渲染、`lit` 导出、`render_view` 的 `lit`）；WebGL2 兼容模式、设备不支持、单 pass 编译失败或场景超容量时按质量层规则优雅降级并提示，不改写场景。

## 范围与非目标

- **范围**：
  - **改前基线固化（Q1 开工前）**：固化 3 个新参考场景（落地物件、硬表面近景、渗色与细纹理）为 e2e 夹具，留存改造前同机位、同曝光、同分辨率与 ROI 的基准图与指标。
  - **清晰度与抗锯齿重做 + 面光源条纹速修（Q1）**：导出绕过 TRAA 混合（由独立相机抖动所有者驱动真 SSAA）与反射强空间降噪（明确 SSR 多反弹历史）；解除视口 `pixelRatio: 1` 硬锁（实测对比本地修复版 TAAU vs 原生 DPR 主渲染 + 0.5× 双边效果，防止 SSGI 随 DPR 4× 膨胀）；升级 Catmull-Rom + YCoCg + 按欠采样贴图施加负 `mipBias` + 带除零守卫的温和 RCAS；建立统一深度语义辅助函数；作为公共灯光模型缺陷修复 `cubePCSS` 坡度深度余量并递增 `lightModelVersion` 至 `lights-v3`。
  - **DDGI 抗薄墙漏光与粗糙反射加固（Q2）**：统一线性 FP32 历史与编码图集写入协议（含 `rescaleKernel` 与八面体边界）；深度矩归一化 `(E[u], E[u²])` 与非负方差；拆分几何法线与辐照度查询方向；基于固定参考基线单变量实测感知编码、背面权重、偏移、`coverage` 回退与防穿墙重定位；视口 `roughness > 0.5` 接入探针光泽回退（经材质高光响应）；评估运动视口短半径 AO / Bent Normal。
  - **逐像素追踪层与 Reversed-Z 有界穿刺（Q3，已结案）**：已在 Metal WebGPU 真机完成五组穿刺并归档原型（`2026-12-08-scene-traced-lighting-spike/discovery/research/`），锁定每灯最终可见性入口（`builder.context.getShadow`，覆盖 `size = 0` 与 85 m CSM）、三阶段 ≤ 16 纹理预算、Final Gather 参数、视口 S1 冷/暖零重编译切换与 Reversed-Z 暂缓结论，并回填 AC-1..AC-8 数值阈值（U8 低端设备补测记为后续独立校准项）。
  - **光追软阴影与逐像素追踪公共底座（Q4）**：保持正向深度独立交付（Reversed-Z 暂缓）；在 `render/trace` 暴露最小有限距离可见性与发光面取点；出图时所有投射阴影灯光在每灯最终可见性层（`builder.context.getShadow`）改用 Fragment MRT 光追阴影遮罩（不透明 GI 材质仅绑遮罩不绑阴影图；原始档 1 mm / 代理档 3 mm 沿几何法线抬起，背光早退用着色法线），隔离单 pass 失败恢复。
  - **逐像素漫反射 Final Gather（Q5）**：在 `render/trace` 暴露可配置一阶采集接口（`gatherOne`），出图时每像素经 Fragment Pass 发一阶漫反射光线（默认追原始层 `handle.reflect`、全程纯 BVH `maxDistance = 0`、`K = 1` + 累积后 3×3 深度/法线引导双边滤波、`envMip = 0.5`、跳过导出 SSGI），命中点以命中面几何法线 `V = nGeom` 读 Q2 加固探针承接多反弹；同一份 `E_gather` 同时供给 `seen`（镜中反射）与最终合成；重标定常数与出图时限（`worldNs = 22`，64f 预热后冻结探针）。
  - **视口静止自动精化、光学收口与指纹升版（Q6）**：视口停手采用预构建双管线 / 双 `PassContext` 指针切换（候选 S1）零重编译切至原生 DPR 渐进收敛（运动期保持纯 Q2 探针，不加半分辨率运动 FG；含编辑清零无残影与降级停止重绘条件）；AgX 前接入克制物理 Bloom（透明背景关闭）；先实测开启现有 `SSRTraceNode` 的 `binaryRefine` 开关再按需决定是否建 Hi-Z；顺手修复 `gpu.ts:495` `saltMaterials()` 对 `probeLightFragment` 的兼容；将 `worldTraceVersion` 升至 `2` 并完整交付三份目标契约。
- **非目标**（显式排除，防范围蔓延）：
  - **路径追踪渲染器（Path Tracing + OIDN-WebGPU）与受遮挡面光源 LTC 严格高光积分**：作为后续独立 Epic，直接复用光追底座与发光面取点。
  - **运动中 60 fps 达到离线/Lumen 级全动态 GI（如 8×8 Screen Probes 或 ReSTIR GI）**：运动视口目标是清晰锐利、压制漏光、帧时不退化，静止后渐进收敛到出图画质；交互期是否附带半分辨率采集由 Q3 穿刺决定。
  - **透明背景导出辉光合成**：透明导出直接关闭 Bloom，不引入额外透明辉光合成协议。
  - **摄影棚内置 HDRI 资产与面板接入**：已归属 `scene-editor-3d` 下的草稿子项 `scene-hdri`，本 Epic 协同但不重复建设。
  - **放开 8 张表面阴影贴图预算上限、半透明与体积的光追阴影、光线里的透明与透射**：沿用现有规则，后续单独增强。
  - **新增面向用户的渲染调参面板（采样数、阴影偏移、锐化滑杆等）**：全部由渲染器内部按档位自动管理，不新增场景文档字段。
  - **兼容模式（WebGL2）下的光追阴影与逐像素采集**：光追底座仅运行在 WebGPU；Q1 的清晰度/抗锯齿与公共 `cubePCSS` 修复按后端能力独立生效。
  - **助手建模链路、几何库、贴花与材质烘焙**：归属 `scene-agent-modeling` 及相关建模 Epic。

## 接口约定

目标契约定义在本 Epic 的 `contracts.md`，不新增外部 HTTP API 或场景文档字段；全部三份目标契约在 **Q6** 全部导出画质改动与视口静止精化落地后统一完整交付（避免 Q5 提前宣告 Q6 行为或在 Q5→Q6 间遗漏导出过时判定）：

- `architecture: MODIFY 场景模块`（由 Q6 完整交付）：在前端渲染端补充实时 GI 的清晰度超分/抗锯齿、探针抗漏光加固、逐像素追踪层（光追阴影 + 逐像素采集）、视口静止精化及隔离降级边界。
- `patterns: MODIFY 场景着色写法`（由 Q6 完整交付）：补充本地 AA/超分 fork 守卫、导出独立抖动与绕过时域混合规则、探针图集统一编码与归一化深度矩约定、深度辅助语义守卫、逐像素追踪层接口与三阶段 ≤ 16 纹理绑定红线（完整保留既有原始几何精度与透明 TRAA 资源所有权守卫）。
- `data: MODIFY 场景文档`（由 Q6 完整交付）：仅更新 `scene.render.engine` 字段说明与演进记录，并将实时 GI `lit` 渲染指纹中的 `worldTraceVersion` 从 `1` 升至 `2`。
- Q1 公共 `cubePCSS` 坡度余量修复遵循现行 `data: 光源尺寸`「渲染指纹」规则，在同次提交将 `lightModelVersion` 从 `lights-v2` 升至 `lights-v3`（不改写契约正文）。

> **与活动 Epic `scene-traced-lighting` 的关系**：`scene-traced-lighting` 处于 `active` 但 0 个子项已开工，当前持有 `architecture: 场景模块`。待 owner 审查并接受本 Epic 修订稿后，再由 owner 依次记录取代旧 Epic 与激活新基线：
> ```bash
> lti epic supersede scene-traced-lighting --by <owner> --reason "完整整合并扩展至统一实时 GI 渲染质量专项 Epic scene-render-quality" --successor scene-render-quality
> lti epic activate scene-render-quality --by <owner>
> ```

## 验收标准

全部子项完成后按以下标准整体验收（改前基线、Q1/Q2 对照基线与 Q3 穿刺数值阈值均已落库；U8 低性能设备补测为已知后续校准项）：

- **参考场景集**：沿用 `scene-world-space-gi` 参考场景（`cornell`、`thin-wall`、`backlit-room`、`physical-noon`、`mirror-board`），并新增 3 个场景已在 Q1 固化为 e2e 夹具：
  - **落地物件**：地面放圆柱、方块与架空桌，面光源加天空光；
  - **硬表面近景**：带倒角与曲面的硬表面机械结构，近处大面光源；
  - **渗色与细纹理**：白墙/白地旁放置高饱和彩色物体与高频棋盘/拉丝纹理。
- **压力场景**：沿用 `scene-world-space-gi` 2000 万面 / 2000 实例压力场景。
- **参考设备与 U8 验证限制**：主参考设备为 Apple M4 Pro（`Mac16,8`，WebGPU Metal）；低性能参考设备因当前暂缺，按 owner 2026-12-08 决策记为已知验证限制与后续独立补测项（当前保守沿用 `engines.ts` `slack = 8` 且坚持 J6 不降采样数，4 步补测核对清单见 Q3 `thresholds.md` §3）。

**AC-1 视口与导出清晰度（去糊与真 SSAA）**
- **WHEN** 在 2× HiDPI 屏幕上将编辑器切到实时 GI 最终渲染模式并查看高频纹理与斜边，**THEN** 视口（方案 B+ 原生 DPR）高频场景 `lap_rms ≥ +30%`（近景 `≥ +10%`），离散切镜 `ΔRGB ≤ 1.0/255`，运动中无严重双线性涂抹，停手后锐度接近工作台 4× MSAA 且无过度锐化振铃。
- **WHEN** 导出 2K 实时 GI `lit` 图并与改前基线对照，**THEN** 64 帧导出具备 `64` 个独立 Halton 亚像素偏移（验证样本位置数与斜边抗锯齿，而非仅逐像素重复），高光倒角与 0.12~0.6 粗糙度反射梯度较改前 `≥ +50%`，`nonFinite = 0`，owner 并排对照确认「发糊问题已解决」。

**AC-2 薄墙漏光压制（探针层 + Final Gather 双层验收）**
- **WHEN** 在运动视口渲染 `thin-wall`（2 cm 薄墙室外阳光）、单面隔断与双面薄片场景，**THEN** 墙角、天花板接缝与窗框周围无成片亮斑或高亮度耀斑，Q2 探针 `dark-room` 漏光较改前基线降 `≥ 15%`（`≤ 0.015 @ EV15`），不因低权重回退导致封闭暗室偏亮。
- **WHEN** 在出图或静止视口收敛后渲染 `thin-wall` 与真 2 cm `dark-room` 场景，**THEN** 几何已建模且在追踪射程内的一阶薄墙漏光基本消除：`thin-wall` 相对 16-bounce 固定参考 `meanDiff ≤ 8%`、四测量区 `|err| ≤ 10%`，真 2 cm `dark-room` 均值 `≤ 0.012` 且严格 `≤` Q2 探针基线（零拐角白边、无多反弹雪球偏亮）。

**AC-3 物理软阴影、硬阴影与消除条纹**
- **WHEN** 在运动视口（实时 GI 及工作台）渲染「硬表面近景」面光源场景，**THEN** Q1 修复后曲面和掠射角侧面不再出现规律性自阴影斜条纹。
- **WHEN** 实时 GI 出图或静止视口收敛渲染**有尺寸光源**（太阳、球形、聚光、矩形/椭圆面光源），**THEN** 半影宽度随遮挡物高度自然渐变，接触处贴合无悬浮、无条纹阶梯；64 帧光追软阴影相对 1024-sample 无偏可见性参考满足：整图 `MAE ≤ 0.015`、`|err| > 0.10` 超差像素比 `≤ 2.5%`、各测量 ROI `|meanBias| ≤ 0.005` 且 `MAE ≤ 0.035`；第 2 档仅代理（`lift = 3 mm`）满足 `falseSelfShadow ≤ 0.10%`、`MAE ≤ 0.005`。
- **WHEN** 实时 GI 出图或静止视口收敛渲染**无尺寸光源**（`size = 0`），**THEN** 阴影遮罩呈精确二值（`midCount = 0`），阴影边缘清晰无梳齿阶梯，物体与阴影接触贴合无悬浮。

**AC-4 近场接触遮挡、缝隙暗部与渗色**
- **WHEN** 实时 GI 出图或静止视口收敛渲染「落地物件」「渗色与细纹理」「`cornell`」「`backlit-room`」场景，**THEN** 物件接地处、桌下与墙角呈现随距离渐变的暗部，贴近彩色物体的白色表面呈现随距离衰减的渗色；64 帧 Final Gather（+ 3×3 深度/法线引导双边滤波）相对 16-bounce 固定参考满足：`grounded-objects` 四接触 ROI `|err| ≤ 6%`（`meanDiff ≤ 10%`），`color-bleed-detail`/`cornell` 各 ROI `|err| ≤ 10%`（`meanDiff ≤ 12%`），`backlit-room` 各 ROI `|err| ≤ 5%`，owner 对照确认「落地感与写实感接近 Lumen」。

**AC-5 反射与粗糙高光一致性**
- **WHEN** 在封闭室内场景中观察 `roughness > 0.5` 的地板/墙面（运动视口），**THEN** 经材质高光响应接入探针光泽回退后不再泛天蓝，与光滑区域和导出图色温连贯。
- **WHEN** 在导出与静止视口观察镜面、镜中镜与中等粗糙金属的屏幕外反射，**THEN** `E_gather` 双路供给 `seen` + `composite` 全链路在 Metal 严格 `≤ 16` 纹理、`0` GPU 校验错误，`mirror_bounce |err| ≤ 6%`，反射细节锐利、无斑点闪烁、无屏幕边缘接缝。

**AC-6 视口静止自动精化、编辑跟上与所见即所得**
- **WHEN** 摄影师在视口操作后停止（包含 `?cold=1` 首次冷停手与再次操作后的暖停手），**THEN** S1 预构建双管线切换满足 `Δprograms = 0`、`ΔWGSL = 0`，首帧 `≤ 50 ms`，自动切至原生 DPR 64 帧渐进收敛至出图画质并在目标帧数内停止重绘（`0` 空转）；若处于底座不可用或探针永远无法就绪的降级设备，则在交互收敛后即停止重绘，不无限请求帧。
- **WHEN** 拖动物件、修改灯光或材质后重新停止操作，**THEN** 累积立即清空，阴影、间接光与反射按新状态干净收敛，旧位置残影 `≤ 1e-4`。
- **WHEN** 视口收敛完成后在同一机位导出，**THEN** 同分辨率下视口收敛图与导出图的阴影、间接光、反射与清晰度差异满足 `relMAE ≤ 1.5%`。

**AC-7 噪点、确定性、透明背景、降级与不退步**
- **WHEN** 用实时 GI 导出 2K 参考场景（64 帧）与 `render_view`（16 帧），**THEN** 平坦哑光区相对高通残余噪点满足：64 帧导出 `≤ 5%`，16 帧 `render_view` `≤ 8%`，无成块亮斑。
- **WHEN** 在 WebGPU 隐藏标签页连续两次导出同一场景多台摄像机，**THEN** 两次结果逐像素相同（`maxChDiff = 0`）。
- **WHEN** 导出 `transparent_background = true` 场景（含玻璃、DOF、发光细边与空天空，在黑白底复合检查），**THEN** 空天空保持精确零、边缘覆盖率自然、`nonFinite = 0`、`badPremul = 0`、无 RCAS 除零 NaN、关闭 Bloom 零透明通道污染；`render_view` 照旧忽略透明背景开关。
- **WHEN** WebGL2 兼容模式、设备不支持光追、场景超容量，或仅单个新增追踪 pass 编译/运行失败时，**THEN** 底座不可用按质量层退回屏幕空间，单 pass 失败仅关闭该 pass 并保留可用探针与反射（导出中途降级则样本清零重出，绝不混帧），渲染选项卡给出一般性提示且不暴露原始错误。
- **WHEN** 渲染既有参考场景及工作台/白模/线稿/正交模式，**THEN** `scene-world-space-gi` AC-1（屏幕外反射）、AC-2（屏幕外漫反射）与 AC-3（不漏光、不系统性偏亮）仍然成立；正向深度保持全模式零回归、无 NaN 白块/黑块。

**AC-8 性能与重绘价值**
- **WHEN** 摄影师在 M4 Pro 视口中交互操作（2× 屏运动中），**THEN** 暖帧时间 `p50 ≤ 25 ms`（与 Q1/Q2 基线持平不退化，记录冷/暖状态）。
- **WHEN** 在 M4 Pro 导出参考场景与 2000 万面压力场景，**THEN** 参考场景 2K 64 帧导出 `≤ 12 s`、1K 16 帧 `render_view` `≤ 3 s`；2000 万面 / 2000 实例压力场景 `≤ 35 s`（超容量按分档降级并提示）；慢设备当前保守沿用 `engines.ts` `slack = 8` 且不降低出图采样数（待后续 U8 低端设备补测校准）。
- **WHEN** 将改前/改后的实时 GI 导出图送交下游重绘（gpt-image-2.5），**THEN** owner 观感对照确认清晰度、阴影与接地感改善了重绘质量，保留样例记录。

**AC-9 导出过时判定与范围隔离**
- **WHEN** Q1 公共 `cubePCSS` 修复上线（`lightModelVersion` 升至 `lights-v3`）后读取画布，**THEN** 含灯光或程序化/物理天空场景的已有 `lit` 导出（工作台与实时 GI）状态为 `stale`，重导后恢复 `current`；`clay`、`line` 与无灯光 HDRI/纯色场景保持 `current`。
- **WHEN** Q6 完成全部导出画质改动并将 `worldTraceVersion` 升至 `2` 后读取画布，**THEN** 已有实时 GI `lit` 导出状态为 `stale`，重导后恢复 `current`；工作台 `lit`、`clay`、`line` 保持 `current`。

## 交付路线

见 `roadmap.md`。共拆为 **6 个串行子项（Q1–Q6）**：

1. **Q1 `scene-gi-sharpness-aa`（P0）**：改前基线固化 + 清晰度与抗锯齿重做 + 导出独立抖动/绕过 TRAA 与反射强降噪 + 公共 `cubePCSS` 条纹修复（`lightModelVersion → lights-v3`）。
2. **Q2 `scene-probe-leak-hardening`（P0）**：DDGI 探针统一编码/归一化深度矩/几何法线解耦 + 单变量对照抗漏光加固 + 视口粗糙反射探针光泽回退 + 运动视口微尺度 AO/Bent Normal 评估。
3. **Q3 `scene-traced-lighting-spike`（P1，已结案）**：逐像素追踪层（阴影可见性入口 + Final Gather）、三阶段 16 纹理预算、视口冷/暖零重编译切换与 Reversed-Z 独立兼容性穿刺及阈值标定。
4. **Q4 `scene-traced-shadows`（P1）**：逐像素追踪层公共底座 + 每灯最终可见性光追软阴影（Fragment MRT、`builder.context.getShadow`、保持正向深度独立交付）+ 单 pass 隔离降级。
5. **Q5 `scene-pixel-final-gather`（P1）**：逐像素漫反射 Final Gather（Fragment Pass、全程纯 BVH、`K = 1` + 3×3 引导双边滤波、`envMip = 0.5`、二跳 `V = nGeom`、跳过导出 SSGI，消除一阶薄墙漏光与补齐接触遮挡/渗色，同步供给 `seen` 与合成）。
6. **Q6 `scene-viewport-refine-and-optics`（P1/P2）**：视口静止原生 DPR 自动精化（S1 预构建双管线零重编译切换、运动期保持纯 Q2 探针）+ 克制物理 Bloom（透明背景关闭）+ `SSRTraceNode` 现成 `binaryRefine` 对照（按需再建 Hi-Z）+ `gpu.ts:495` 兼容修复 + `worldTraceVersion → 2` 与三份目标契约收口。

## 决策记录

| 日期 | 决定 | 为什么 |
|---|---|---|
| 2026-11-15 | 3D 出图仍以精细为目标，先做好实时 GI 接近 Lumen，路径追踪后置 | owner 决定：3D 出图越精细下游重绘 AI 味越少；路径追踪对大部分创作者设备门槛过高 |
| 2026-12-03 | 新建统一渲染专项 Epic `scene-render-quality`，整合全部画质优化并规划取代尚未开工的 `scene-traced-lighting` | 代码审计发现“画面发糊”与“DDGI 薄墙漏光”未被 `scene-traced-lighting` 覆盖；两者共享 `realtimeGI` 管线与 `architecture: 场景模块` 契约，合并为按优先级排序的串行路线可避免互踩契约并先解最痛问题 |
| 2026-12-03 | Q1（去糊 + 条纹修复）和 Q2（探针止漏 + 粗糙回退）排在 Q3–Q5（逐像素追踪）之前 | 最快解决显性痛点；且 Q5 二次反弹读探针，先做 Q2 止漏避免污染二次反弹，先做 Q1 清糊确保精细阴影与接触细节不被模糊掩盖 |
| 2026-12-03 | Q1 `cubePCSS` 坡度余量修复作为公共灯光模型缺陷修复同步生效于工作台与实时 GI，并遵从现行契约递增 `lightModelVersion`（`lights-v3`） | 经评审核查 `attachSoftShadow` 为两引擎共享，面光源条纹在工作台同样存在；按现行 `data: 光源尺寸` 规则同步升版比维护两套分叉 `cubePCSS` 更干净 |
| 2026-12-03 | `worldTraceVersion` 升至 `2` 与 `data: MODIFY 场景文档` 统一放在 Q6（与 `architecture`/`patterns` 一并交付），不建跨子项大发布开关 | Q6 的 Bloom 与 SSR 细化仍会影响导出画质，统一在 Q6 升版既避免 Q5 提前宣告 Q6 能力、也避免 Q5→Q6 漏标过时，同时保持 Q1–Q6 串行渐进交付（若在 Q5 后单独发版可经 Epic 修订提前升版） |
| 2026-12-03 | Q4 光追阴影与 Reversed-Z 解耦；透明背景导出关闭 Bloom；Q6 先验现有 `SSRTraceNode.binaryRefine` 再决定是否建 Hi-Z | 避免 Reversed-Z 全模式兼容性阻断核心软阴影交付，去掉透明辉光与提前建 Hi-Z 的过度设计 |
| 2026-12-03 | 摄影棚 HDRI 仍归 `scene-editor-3d/scene-hdri`，不纳入本 Epic | 已有独立草稿子项且不阻塞本 Epic 核心 GI/AA/阴影管线，保持职责单一 |
| 2026-12-08 | 按 Q3 五组真机 Metal WebGPU 穿刺结果锁定 U4–U11 全部技术选型与 AC-1..AC-8 数值阈值：Fragment MRT 阴影遮罩（`builder.context.getShadow`、Tier-2 代理 `3 mm` 抬起、平滑法线背光早退）、Fragment 全程纯 BVH Final Gather（`K=1` + 3×3 引导双边滤波、`envMip=0.5`、跳过导出 SSGI、二跳探针 `V=nGeom`）、暂缓 Reversed-Z（`three@0.186.1` `Depth32Float → Depth24Plus` 复制校验阻断）、S1 预构建双管线零重编译动静切换、运动期不加半分辨率 FG；U8 低性能设备补测因暂缺设备记为后续独立校准项（保守沿用 `slack=8`） | 全部选型均有 M4 Pro 真机量化指标与可视化对照图支撑；暂缓 Reversed-Z 与不加运动期半分辨率 FG 避免引入 `three@0.186.1` 上游分叉与额外时域降噪超 Metal 16 纹理上限；二跳 `V=nGeom` 根治 2 cm 薄墙拐角 12.5 cm 穿墙亮边；owner 批准先行推进主线并记录 U8 补测核对清单 |
