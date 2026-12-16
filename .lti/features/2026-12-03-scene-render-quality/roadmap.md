# Roadmap

> 2026-12-16 修订稿，遵循[3D 引擎全局规范 ADR-009](../../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md)。已批准版本与交付记录保留原状。Q1–Q5 保留历史实测。Q6 联验单项和连续故障、同目标重试、未授权拒绝替代、明确选用兼容目标及其有效性隔离。

## 子项

串行推进（`policy: serial`）：前一项结案并合回 `develop` 之后，下一项才进入实施；后续子项可在前一项实施期间提前准备设计。

**当前进度**　Q1–Q5 已结案并合入 `develop`。保留 [Q4 生产基线与计时](features/2026-12-08-scene-traced-shadows/discovery/research/q4-verification.md#L130)和 [Q5 分支验收记录](features/2026-12-09-scene-pixel-final-gather/discovery/research/physical-sky/production/README.md)。Q5 包含 Neon 审查修复 `fef720ed`，主检出 `make check-merge` 通过，合并提交为 `bbf6233b`。[集成检查](features/2026-12-09-scene-pixel-final-gather/meta.json)单独记录合入版本。四组原图与下游重绘的人工意见沿用原送审版本，保留镜面旧样限制，修复后未追加重绘。

**Q5 审查后复验**　[10 组场景及性能对照](discovery/research/q5-neon-recheck.json)中，固定参考夜景误差从 33.29% 降至 3.31%，白天薄墙从 6.31% 升至 6.50%，仍低于 8% 上限。留出走廊按局部测区验收，顶缝偏差为 +9.23%，整图误差为 14.36%。两轮压力出图最慢 23.637 秒，含追踪准备的首图最慢 39.126 秒，35 秒门槛只适用于出图阶段。

**Q6 规格已批准，进入实施。** Q5 已于 `bbf6233b` 合入，本轮按[交付范围与验收](features/2026-12-15-scene-viewport-refine-and-optics/proposal.md)、[详细设计](features/2026-12-15-scene-viewport-refine-and-optics/design.md)、[行为规格差异](features/2026-12-15-scene-viewport-refine-and-optics/specs.md)和[任务](features/2026-12-15-scene-viewport-refine-and-optics/tasks.md)实施。现行批准基线为 v5。本轮增加[独立后处理和辉光设置](../../../docs/dev/scene-render-pipeline.md)，目标契约保留 M1 已交付的任意父子层级规则。本次批准覆盖规划，实际交付仍须验证和验收。

**排序原则**：
- **先留存基线、止痛并打好清晰度与探针底座（Q1–Q2，P0）**：Q1 开工前即固化 3 个新参考场景并留存同条件改前基线；优先解决“实时 GI 画面发糊”“面光源斜条纹”“薄墙漏光”“室内粗糙面泛蓝”四大显性短板，同时为后续逐像素追踪打好清晰度、统一深度语义与干净二次反弹探针源。
- **再做有界技术穿刺（Q3，P1）**：一次实测回答每灯最终可见性遮罩替换点、三阶段 16 纹理预算、逐像素 Final Gather 参数、视口冷/暖零重编译切换与 Reversed-Z 独立兼容性，并标定 M4 Pro 耗时和 AC 阈值，低性能设备留待 U8 补测。
- **再分步交付核心追踪能力（Q4–Q5，P1）**：先交付与 Reversed-Z 解耦的最小贯通场景（Q4 光追阴影 + 单 pass 失败隔离），再交付改写漫反射合成的 Q5（Final Gather，同步供给 `seen` 与合成），确保每一步独立可验。
- **最后统一视口体验、光学收口与指纹升版（Q6，P1/P2）**：将出图画质经静止渐进精化带入视口，补齐独立后处理和场景级辉光（透明旁路）与现成 `SSRTraceNode.binaryRefine` 对照（必要时另审 Hi-Z），在全部导出画质改动落地后统一将 `worldTraceVersion` 升至 `2` 并完整交付四项目标契约。

| # | 子项 ID（暂定） | 优先级 | 本批成立的场景 | 消除的不确定性 | 依赖 | 交付契约 |
|---|---|---|---|---|---|---|
| Q1 | `scene-gi-sharpness-aa` | **P0** | **改前基线固化 + 彻底去糊 + 公共 `cubePCSS` 条纹修复**：<br>1. 固化 3 个新参考场景（「落地物件」「硬表面近景」「渗色与细纹理」）与同条件改前基线图/指标；<br>2. 导出与 `render_view` 绕过 TRAA 混合，建立**唯一相机 Halton 抖动所有者**（分离预热/稳定帧/有效样本序号），并明确绕过反射 `RecurrentDenoiseNode` 后的 SSR 多反弹历史来源（AC-1、AC-5、AC-7）；<br>3. 视口解除 `pixelRatio: 1` 硬锁：明确各 pass 分辨率解耦约束（防止 `SSGINode` 随 DPR 4× 膨胀）与历史作废触发点；实测对比**本地修复版 TAAU**（修复双附件/移除 lock + `meanLuma` 除零 + 核对抖动单位）与**原生 DPR 主渲染 + 0.5× 双边效果**，升级 5-tap Catmull-Rom + YCoCg + 仅对欠采样材质贴图试验负 `mipBias`；<br>4. AgX 后接入带纯黑/纯白除零守卫与透明轮廓覆盖率约束的温和 RCAS（`SharpenNode`），透明模式保住 4D 裁剪与空天空精确零（AC-7）；<br>5. 约定原始深度/比较深度/view-Z 三种深度辅助语义；<br>6. 作为公共灯光模型缺陷修复 `cubePCSS` 坡度自适应深度余量（工作台与实时 GI 同步消条纹），遵从现行 `data: 光源尺寸` 规则在同次提交将 `lightModelVersion` 升至 `lights-v3`（AC-3、AC-9）。 | 本地修复版 TAAU vs「原生 DPR + 0.5× 双边效果」在 2× Retina 屏的帧时、细线锁与清晰度对照；导出绕过 `specDenoised` 后 SSR 多反弹历史策略及 64/16 帧对 0.3~0.8 粗糙度的残余噪点；`cubePCSS` 坡度余量在掠射角无条纹且无漏影。 | 无 | 无（遵循现行 `data: 光源尺寸` 递增 `lightModelVersion`；TRAA/TAAU fork 守卫在 Q1 建单测，最终随 Q6 合入 `patterns`） |
| Q2 | `scene-probe-leak-hardening` | **P0** | **DDGI 探针抗漏光单变量加固 + 视口粗糙反射回退**：<br>1. 固定 FP32 历史为线性，统一 `updateKernel`、`rescaleKernel` 与八面体边界写入的编码/解码协议，解码先于级联覆盖与曝光换算；<br>2. 深度矩改为平方前归一化 `u = min(d, F) / F` 累计 `(E[u], E[u²])`，查询用 `d / F` 与 `max(m.y - m.x², 0)`，补齐常量光场/天空尺度往返/单距离零方差三项数值单测；<br>3. 拆分几何法线与辐照度查询方向（`probeIrradiance(probes, P, nGeom, queryDir, V)`），视口 `roughness > 0.5` 屏幕外反射沿 `r` 读 `E/π` 后经材质高光响应混合（AC-5）；<br>4. 基于固定终态参考与 S2 基线做**单变量对照实验**（感知编码变体、背面权重、偏移、`coverage → 0` 回退保护，避免封闭暗室退回无遮挡 `A_env` 变亮），并保存 Q2 修订基线（AC-2）；<br>5. 重定位用候选位移方向障碍距离约束，按单面隔断、双面薄片、封闭盒三类几何分别验收；评估运动视口短半径 AO / Bent Normal。 | NVIDIA RTXGI `γ/2`+平方 vs 跨探针 5 次幂编码、背面保底、偏移及 `coverage` 回退在 `cornell`/`thin-wall`/`backlit-room`/`physical-noon` 的真实漏光与能量平衡；单面/双面/封闭几何重定位表现；运动视口短 AO / Bent Normal 性价比。 | Q1 | 无 |
| Q3 | `scene-traced-lighting-spike`（已结案） | **P1** | **有界技术穿刺（原型已归档至 `discovery/research/prototype/`，产品代码 0 diff）**：<br>1. 验证 `builder.context.getShadow` 阴影可见性替换点（覆盖 `size = 0` 与 85 m CSM），实测不透明 GI 材质仅绑遮罩在 Metal 上三阶段均 ≤ 16 纹理（`9/16`、`4/16`、`15/16`），锁定 Fragment MRT 与代理档 `3 mm` 抬起 + 平滑法线早退；<br>2. 验证 `render/trace` `occludedWithin`/`gatherOne` 接口，锁定 Fragment 全程纯 BVH（`maxDistance = 0`）、`K = 1` + 3×3 引导双边滤波、`envMip = 0.5`、跳过导出 SSGI、二跳 `V = nGeom` 与双路 `E_gather`；<br>3. 独立验证 `reversedDepthBuffer`，确认 `three@0.186.1` 存在 `Depth32Float → Depth24Plus` 复制校验阻断，决定 Q4 暂缓；<br>4. 验证候选 S1 预构建双管线冷/暖零重编译切换（`Δprograms = 0`、`ΔWGSL = 0`）与运动期保持纯 Q2 探针；<br>5. 在 M4 Pro 实测 9 参考场景 + 2000 万面压测并回填全部 AC-1..AC-8 数值阈值（U8 低性能设备补测记为后续校准项）。 | 已消除 U4–U7、U9–U11；U8 记为已知后续补测项（保守沿用 `slack = 8`）。 | Q2 | 无（已通过 Epic v2 修订回填 `proposal.md`、`design.md` 与 `roadmap.md`） |
| Q4 | `scene-traced-shadows` | **P1** | **逐像素追踪公共底座 + 每灯最终可见性光追软阴影**：<br>1. **保持正向深度独立交付**（Q3 确认 `three@0.186.1` Reversed-Z 存在 `Depth32Float → Depth24Plus` 复制校验阻断，暂缓）；<br>2. 在 `render/trace` 暴露最小有限距离可见性（`occludedWithin`，复用 `clip` 重试）与光源发光面取点，建成 `render/traced/` 公共起点与确定性采样底座；<br>3. 实时 GI 出图以 **Fragment MRT Pass** 对全部投射阴影灯（含 `size = 0` 与有尺寸灯）生成每灯单通道可见性遮罩（沿 `nGeom` 抬起：原始 `1 mm` / 代理 `3 mm`；背光早退用平滑着色法线 `n`），不透明 GI 材质经 **`builder.context.getShadow`** 仅绑遮罩不绑阴影图（`GILightingPass` `base` 显式设为 `UnsignedByteType + SRGBColorSpace`），主光追踪时关闭屏幕接触阴影，玻璃与体积保留阴影贴图（AC-3、AC-7）；<br>4. 拆分单 pass 失败隔离（失败仅关闭该 pass、保留 Q2 探针与反射；原交付含自动回退，后续按修订后 J6 保持目标重出或报错）并将 `engines.ts` `worldNs` 增至 `14`（AC-7、AC-8）。 | 零尺寸灯、85 m CSM 边界、透明裁切 `clip`、满预算材质在 Metal 三阶段 ≤ 16 纹理的实机回归验收；单 pass 失败降级无混帧；代理档 `3 mm` 偏移实机验证。 | Q3 | 无 |
| Q5 | `scene-pixel-final-gather` | **P1** | **逐像素漫反射 Final Gather（消除一阶薄墙漏光与补齐接触遮挡）**：<br>1. 在 `render/trace` 暴露可配置一阶采集接口 `gatherOne`（默认追原始层 `handle.reflect`、全程纯 BVH `maxDistance = 0`、真天空 miss 用 `envMip = 0.5`、保留背面置 0 与 `clip` 重试，以及 `covered` 语义）；<br>2. 实时 GI 出图以 **Fragment Pass** 每像素发 **`K = 1`** 一阶漫反射光线 + **3×3 深度/法线引导双边滤波**（逐帧辐照度与 Q3 累积后方案对照），命中点固定以 **`V = nGeom`** 读 Q2 加固探针承接多反弹；同一份 `E_gather` 同时供给 `seen`（镜中反射）与最终合成；导出/精化态**跳过 SSGI pass（`ao = 1.0`）**（AC-2、AC-4、AC-5）；<br>3. 更新 `engines.ts` `worldNs = 22` 且 64f 预热后冻结探针（`PICTURE_AFTER_WARMUP = 'freeze'`），验证 64 帧导出（噪点 `≤ 5%`）与 16 帧 `render_view`（噪点 `≤ 8%`）（AC-7、AC-8）；<br>4. 在生产物理天空下分离多次反弹与天空补偿，按单变量验证共享探针止漏，保持 Q2 交互和反射回归（AC-2）。<br>5. 以原 Q4 成片复核接缝及其余三组样张，交 owner 评审和下游重绘（AC-8）。 | 实机多场景 64f/16f 平坦区噪点与 16-bounce 参考区域误差达标；`seen + composite` 双路绑定在 Metal `≤ 16/16`；下游重绘观感改善。 | Q4 | 无（`data` 契约与 `worldTraceVersion → 2` 随 Q6 全部导出改动一并交付） |
| Q6 | `scene-viewport-refine-and-optics`（规格已批准） | **P1/P2** | **视口静止精化 + 光学/反射收口 + 指纹升版与契约交付**：<br>1. 采用 **S1 预构建双管线 / 双 `PassContext` 指针切换**（复用 `deferredBuild.ts` / `SceneRenderer.next`），视口停止操作后冷/暖均零重编译（`Δprograms = 0`、`ΔWGSL = 0`）切至原生 DPR 64f 渐进收敛并停止重绘（未就绪时标注状态并停绘，同目标恢复后才交付）；**运动期保持纯 Q2 探针**（不加半分辨率运动 FG）；编辑物件/灯光/材质后立即清空累积且残影 `≤ 1e-4`（AC-6）；<br>2. 建立独立后处理，场景保存开关和三个参数，调整辉光时只刷新后处理，关闭、运动和透明背景绕过；<br>3. 先实测打开 `SSRTraceNode` 现成的 `binaryRefine` 开关，粗步进漏交占主导时先提交结果再审 Hi-Z；顺手修复 `gpu.ts` `saltMaterials()` 对 `probeLightFragment` 的兼容；<br>4. 在 `fingerprint.go` 将 `worldTraceVersion` 从 `1` 升至 `2`（AC-9）；M4 Pro 整体验收复测，统一交付全部四项目标契约（U8 低性能设备补测留作独立后续校准，不阻塞主线）。 | 冷/暖停手零重编译与编辑清零无残影；`binaryRefine` 对屏幕边缘接缝与穿透的改善是否已足够；全屏合成含 Bloom/体积/辅助对象在 Metal ≤ 16 纹理上限。 | Q5 | `data: 场景文档`、`architecture: 场景模块`、`patterns: 场景着色写法`、`api: 场景辉光读写` |

### Q3 穿刺清单（`scene-traced-lighting-spike`）

继承原 `scene-traced-lighting` S0 穿刺并补齐评审识别的关键风险验证：
1. **光追阴影接入点与三阶段绑定预算**：用一盏 `size = 0` 灯、CSM 边界和满预算贴图/clip/体积/辅助对象场景，验证“每灯最终可见性”替换点（绕过 `ShadowNode`/`PointShadowNode` 视锥与范围裁切），实测不透明 GI 材质仅绑遮罩时材质/追踪/合成三阶段各自纹理绑定数（Metal ≤ 16）；测 64 帧与 1024-sample 可见性参考的误差与超差像素比；测第 2 档代理自阴影。
2. **逐像素 Final Gather 与 `render/trace` 接口**：比较每帧 K = 1/2/4、追原始 vs 追代理、全程 vs 限距（1~2 m + 探针，明确截距处理）、纯 BVH vs Screen-Space + BVH、加/不加空间滤波在 64 帧与 16 帧后的残余噪点与区域偏差；评估 `ao` 来源（保留短半径 SSGI 或复用采集命中距离）。
3. **Reversed-Z 独立兼容性**：验证 `WebGPURenderer({ reversedDepthBuffer: true })` 下预通道世界坐标/几何法线重建、CSM、体积、雾/空气透视、SSR、SSGI、TAAU、辅助对象深度比较与玻璃，以及工作台/白模/线稿/正交/WebGL2 像素对照；确认无阻断才纳入 Q4，否则允许 Q4 正向深度独立交付。
4. **视口冷/暖零重编译切换与性能**：验证首次冷停手与再次停手是否零重编译；测原生 DPR 渐进收敛帧数与墙钟时间；评估运动中半分辨率采集的性价比。
5. **设备实测与阈值**。M4 Pro 已完成，低性能设备按 U8 后续补测，Q5 不据此调整样本数。

### 验收责任

- 每个子项按各自 `proposal.md` 验收，owner 明确接受后结案。
- 以下画质主观项**必须由 owner 并排看图/实机操作判断**，自动化检查通过不代表画质通过：
  - Q1：2× 屏视口清晰度改善、导出真 SSAA 锐度与无振铃、工作台与实时 GI 面光源斜条纹消失（AC-1、AC-3）；
  - Q2：薄墙房间、单面隔断与双面薄片漏光压制且暗室不偏亮、室内粗糙表面无泛蓝（AC-2、AC-5）；
  - Q4：有尺寸灯软阴影自然度与无尺寸灯清晰贴合边（AC-3）；
  - Q5 同时审阅暗室峰值、墙角相对亮度、Q4 成片回归、接地感、渗色、镜面及下游重绘对比（AC-2、AC-4、AC-5、AC-8）。
  - Q6：视口冷/暖停手渐进精化体验、编辑无残影、辉光开关与调节、只刷新后处理、场景保存和有效输出指纹（AC-6 至 AC-9）。
- Q6 结案后，按本 Epic `proposal.md` AC-1 至 AC-9 进行整体验收。
- **U8 低性能设备补测限制**：因当前暂缺低性能参考设备，owner 于 2026-12-08 决策将低性能设备实测记为后续独立校准项（不阻塞 Q4–Q6 主线交付；当前保守沿用 `engines.ts` `slack = 8` 且坚持 J6 不降采样数，补测核对清单见 Q3 `thresholds.md` §3）。

## 与其他 Epic 及存量议题的关系

- **`scene-traced-lighting`（已取代）**。光追阴影、逐像素采集与视口静止收敛均由本 Epic 交付。

- **`scene-world-space-gi`（`accepted`）**：本 Epic 直接复用其光追底座（`render/trace/`）、探针体框架（`render/probes/`）和精度分档机制，在其基础上加固探针算法、暴露最小可见性与采集接口、新增逐像素追踪层并升级抗锯齿与合成链路。
- **`scene-editor-3d`（`active`，剩余草稿子项 `scene-hdri`）**：摄影棚与室内外内置 HDRI 资产由 `scene-hdri` 交付；两者解耦，HDRI 上线后自动经由 `scene.environment` 同步增强光栅、探针、反射补追与 Final Gather。
- **`scene-pose-system`（`active`）**：其 `data: 场景文档` 与 `architecture: 场景模块` 均已交付，与本 Epic 无契约冲突；蒙皮角色的实时 refit 追踪层直接被光追阴影和 Final Gather 复用。
- **[scene-performance](../2026-10-24-scene-performance/roadmap.md)**。Q5 开工前先复核 Q4 计时与固定机位几何量。P1a 独立研究双趟光栅、按可见实例分组、保守剔除与 Rust/WASM 建树。Q5 对比完整管线，分别记录预热、绘制和追踪准备，守住 35 秒绝对目标。P4、P6 产品化和 Rust 准入不阻塞 Q5。
- **存量草稿 issue 清理状态**：
  - `scene-probe-thin-wall-bias`、`scene-probe-mirror-grazing-dots`、`scene-gi-box-room-mirror`：均已由 Q2 覆盖并于 Q2 结案后归档关闭（`67eb79ca`）；
  - `scene-gi-stalls`：已部分落入 `develop`（`deferredBuild.ts` / `setupOnce`），Q6 实施 S1 预构建双管线时严守不引入新的首帧同步编译卡顿。

## 远期演进（不在本 Epic）

- **实时 60 fps 运动期近场 GI 升级**：若 Q6 后仍有对旋转/动画播放中 60 fps Lumen 级近场 GI 的更高诉求，后续可单独立项引入 8×8 贴表面 Screen Probes 或 Screen-Space ReSTIR GI。
- **物理真值路径追踪渲染器（Path Tracing + OIDN-WebGPU）与受遮挡面光源严格高光积分**：复用光追底座与 Q4 发光面取点，新增 `render.engine = "path_tracing"` 档位供极高画质静帧出图。
- **放开 8 张阴影预算上限与半透明/体积光追阴影**：后续按复杂打光场景需求单独扩展。
