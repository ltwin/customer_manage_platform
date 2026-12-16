---
risk:
  factors:
    - perf-sensitive
behavior: none
reads:
  - creative/scene
decisionsPending: false
---
# 本次交付

## Why

Q3（`scene-traced-lighting-spike`）是 Epic `scene-render-quality`（批准基线 v1，2026-12-03）在 Q1（清晰度与方案 B+ 锁定、`cubePCSS` 修复）与 Q2（DDGI 探针抗漏光与粗糙反射加固）均已结案合入 `develop` 后的第三个串行子项。

Q4（光追软阴影）、Q5（逐像素漫反射 Final Gather）与 Q6（视口静止原生 DPR 精化）的架构接入点、参数预算与量化验收阈值仍依赖实机数据拍板，具体要通过一次有界技术穿刺回答 Epic `design.md` 中的未决事项 **U4–U11**：

1. **光追阴影接入点与 Metal 三阶段 ≤ 16 纹理预算（U6、U7）**：验证在 `three@0.186.1` 下通过每灯最终可见性层替换阴影（覆盖 `size = 0` 与 CSM 边界，不透明 GI 材质仅绑遮罩、玻璃与体积保留阴影贴图）时，材质/追踪/合成三阶段在满预算场景下是否全部严格 `≤ 16` 纹理绑定；测量 64 帧 vs 1024-sample 可见性误差及第 2 档（仅代理）自阴影表现。
2. **逐像素 Final Gather 参数与 `render/trace` 最小接口（U4、U5、U6、U7）**：对比片元 vs compute、每帧射线数 `K ∈ {1, 2, 4}`、追原始 vs 追代理、全程 vs 限距（1~2 m + Q2 加固探针）、纯 BVH vs Screen-Space + BVH、是否空间滤波、未命中环境 mip 与 `ao` 来源在 64 帧导出 / 16 帧 `render_view` 下的残余噪点、区域误差与耗时。
3. **WebGPU `reversedDepthBuffer` 独立兼容性（U9）**：独立验证 Reversed-Z 对全模式（工作台/白模/线稿/正交/WebGL2）与实时 GI 各 pass 的兼容性与改造成本，明确 Q4 是同步启用还是保持正向深度独立交付（绝不阻断 Q4 光追阴影）。
4. **视口冷/暖零重编译动静切换与性能（U10）**：验证交互态（Q1 方案 B+ + 阴影贴图）切入静止精化态（原生 DPR + 阴影遮罩 + Final Gather + 独立 Halton 抖动 `AccumulateNode`）在首次冷停手与再次暖停手下能否零着色器重编译，并评估运动期半分辨率采集的性价比。
5. **M4 Pro 实测与全部 AC 数值阈值提案（U8、U11）**：结合 Q1/Q2 已归档基线与本次 Q3 在本机 M4 Pro 上的实测数据，提出 Epic `proposal.md` AC-1 至 AC-8 的全部量化阈值，经 Epic 修订回填。
   - **U8 设备范围说明（owner 2026-12-08 拍板）**：当前暂无配套低性能 WebGPU 测试设备，Q3 先在本机 Apple M4 Pro（主参考设备）完成全部技术验证与主参考阈值标定；低性能设备实测显式记录为已知限制与后续待办（慢设备导出时限暂按 M4 Pro 实测 + 保守 `slack` 倍数估算，待后续补测校准，绝不降低出图采样数）。

本子项为有界技术穿刺：不改产品行为（`behavior: none`），不合入产品代码，不交付 Epic 目标契约（三份契约统一由 Q6 交付），全部结论与原型留在 `discovery/research/` 并通过 Epic 修订回填设计。

## What Changes

1. **开发服务器专用穿刺原型（仅在 Q3 实施分支临时挂载，结案前移入 `discovery/research/prototype/` 并从 `frontend/` 清理）**：
   - 新增独立开发穿刺页（`frontend/spike-traced-lighting.html` + `frontend/spike/traced-lighting/`）与 Playwright 实机测量脚本，复用现有 `frontend/src/creative-scene/` 场景载入、几何/材质、`TraceBase`、`ProbeVolume`、`probeCheck` 与 Q1/Q2 已固化的参考场景（`grounded-objects`、`hard-surface-closeup`、`color-bleed-detail`、`thin-wall`、`backlit-room`、`cornell`、`physical-noon`、`mirror-board`、`area-studio` 及 `scene-stress` 压力场景），**不修改 `frontend/src/` 与 `package.json`**。
2. **五组有界穿刺实验（对应 Epic `roadmap.md` Q3 穿刺清单 1–5）**：
   - **组 1（光追阴影接入与三阶段纹理预算）**：实测 `AnalyticLightNode` `builder.context.getShadow` 每灯最终可见性接入、`TraceTables`↔`shadowBudget` 通道映射、片元 vs compute 遮罩 pass、满预算场景三阶段 Metal ≤ 16 纹理计数、64 帧 vs 1024-sample 参考误差与第 2 档代理自阴影。
   - **组 2（逐像素 Final Gather 与 `render/trace` 接口）**：实测 `occludedWithin` / `gatherOne` 原型接口，完成片元 vs compute、`K ∈ {1, 2, 4}`、原始 vs 代理、全程 vs 限距（1 m / 2 m + 探针）、纯 BVH vs Screen-Space + BVH、空间滤波、环境 mip、`ao` 来源及 `seen`+`composite` 双路供给的正交/单变量实机对照（以 Q2 16-bounce `terminal = 'zero'` 为固定参考）。
   - **组 3（Reversed-Z 独立兼容性）**：在独立开关下实测 `WebGPURenderer({ reversedDepthBuffer: true })` 覆盖工作台/白模/线稿/正交/WebGL2 与实时 GI 全链路（含前序代码审计发现的本地 fork 节点与 `DenoiseNode`/`SSSNode`/`aerial`/`shadowFilter`/`volumes` 深度假设），输出明确 Go / Defer 结论与改造清单。
   - **组 4（视口冷/暖零重编译切换与运动期半分辨率采集）**：实测预构建双管线/双 Context 切换在冷首次停手（`?cold=1` 随机盐隔离缓存，遵守 lesson `webgpu-perf-warm-shader-cache`）与暖再次停手的编译程序增量与首帧耗时、原生 DPR 渐进收敛帧数/墙钟时间、编辑清零复位耗时，以及运动期半分辨率采集的帧时/跳变对照。
   - **组 5（M4 Pro 性能标定、阈值提案与 U8 后续跟进登记）**：在 M4 Pro 上汇总参考场景与压力场景的冷/暖交互帧时与 2K 导出耗时，整合 Q1/Q2/Q3 数据提出全部 AC-1..AC-8 数值阈值与 `engines.ts` 保守 `slack` 建议，并明确登记低性能设备补测方案。
3. **结构化研究结论与 Epic 修订草稿**：
   - 在本子项 `discovery/research/` 下产出分项报告（`shadows.md`、`final-gather.md`、`reversed-z.md`、`viewport-switch.md`、`thresholds.md`）与总汇 `summary.md`（含对照图、原始 JSON 数据与原型快照）；
   - 起草 Epic `scene-render-quality` 修订稿（回填 `design.md` 关键机制与 U4–U11 状态、`proposal.md` AC 数值阈值及受影响的 `roadmap.md` 边界），呈交 owner 审阅并在批准后于主检出执行 `lti epic revise`。

## Acceptance Criteria

- **AC-Q3-1 光追阴影接入点、三阶段 ≤ 16 纹理预算与参考误差（回答 U6、U7）**
  - **WHEN** 在本机 Metal WebGPU 上以 `builder.context.getShadow` 接入每灯最终可见性遮罩并运行含 `size = 0` 灯、有尺寸太阳/球形/聚光/面光源、CSM 边界与满预算材质（3 贴图 + `clip` + 8 阴影预算满载 + 体积 + 视口 `aside`）的场景，**THEN**：
    - 不透明 GI 材质编译出的 WGSL 中阴影贴图绑定数为 `0`、遮罩纹理绑定数 `≤ 2`，且玻璃与体积仍正常保留阴影贴图；
    - 材质阶段、追踪阶段、全屏合成阶段各自的纹理绑定数均实测严格 `≤ 16`；
    - 产出片元 vs compute 遮罩 pass 对比数据、64 帧 vs 1024-sample 可见性参考误差（各 ROI 误差、整图平均差、超差像素比），以及第 2 档（仅代理）自阴影对比结论与建议。
- **AC-Q3-2 逐像素 Final Gather 参数矩阵与 `render/trace` 最小接口结论（回答 U4、U5、U6、U7）**
  - **WHEN** 在 `thin-wall`、`dark-room`、`grounded-objects`、`color-bleed-detail`、`backlit-room`、`cornell`（及压力场景几何）上完成 Final Gather 原型实测，**THEN**：
    - 给出 `render/trace` 拟暴露的最小有限距离可见性与可配置一阶采集接口签名草案；
    - 对片元 vs compute、`K = 1/2/4`、原始 vs 代理、全程 vs 限距（1 m / 2 m + Q2 探针）、纯 BVH vs Screen-Space + BVH、是否空间滤波、环境 mip 与 `ao` 来源均有实机数据（固定 16-bounce 参考区域误差、64 帧导出与 16 帧 `render_view` 平坦区噪点、单帧 GPU 耗时）与并排对照图，并给出推荐锁定组合及理由；
    - 验证同一份 `E_gather` 同时供给 `seen` 与 `composite` 的可行性与 Metal ≤ 16 纹理余量。
- **AC-Q3-3 Reversed-Z 独立兼容性结论（回答 U9）**
  - **WHEN** 在 `WebGPURenderer({ reversedDepthBuffer: true })` 下完成全模式（工作台 `lit`/`clay`/`wireframe`/`line`/正交、WebGL2 后端、实时 GI 全 pass 含预通道/CSM/体积/雾/空气透视/SSR/SSGI/TAA/DOF/玻璃/透明/`aside`）兼容性实测，**THEN**：
    - 列出全部受影响的本地文件与 `three@0.186.1` 上游节点（含是否需额外 fork 及 WebGL2 `EXT_clip_control` 回退表现）；
    - 给出明确的「Q4 纳入」或「Q4 保持正向深度独立交付」建议与实测依据，确保不阻断 Q4 阴影。
- **AC-Q3-4 视口冷/暖零重编译切换与运动期采集评估（回答 U10）**
  - **WHEN** 在本机 Metal WebGPU 上测试视口从交互态切入原生 DPR 静止精化态（包含 `?cold=1` 冷缓存首次停手与再次操作后的暖停手）以及编辑后立即清零复位，**THEN**：
    - 冷、暖两组编译与切换帧时严格分开记录（遵守 lesson `webgpu-perf-warm-shader-cache`），验证推荐切换方案在停手瞬间新增着色器程序数为 `0`；
    - 记录原生 DPR 渐进收敛到目标画质的帧数与墙钟时间，并给出运动期半分辨率采集（开 vs 关）的帧时与动静跳变对照图及建议。
- **AC-Q3-5 M4 Pro 阈值提案、U8 限制登记与 Epic 修订草稿（回答 U8、U11）**
  - **WHEN** 全部五组穿刺完成并汇总至 `discovery/research/summary.md`，**THEN**：
    - 提出 Epic AC-1 至 AC-8 的完整数值阈值表（每项标明来自 Q1/Q2/Q3 的实测依据与余量）及 Q4/Q5 `engines.ts` 时限更新提案；
    - 明确记录 U8（低性能参考设备暂缺）的验证限制与后续补测计划（保留慢设备保守 `slack` 放宽策略，不降采样数）；
    - 产出一份可直接审阅的 Epic 修订草稿（覆盖 `design.md`、`proposal.md`、必要时 `roadmap.md`），经 owner 批准后在主检出执行 `lti epic revise`。
- **AC-Q3-6 产品代码零合入守卫**
  - **WHEN** Q3 准备验收与合回 `develop`，**THEN**：
    - `git diff develop -- frontend/src frontend/package.json frontend/package-lock.json backend/` 为空；
    - 原型代码已移入 Q3 `discovery/research/prototype/` 并附运行说明，`frontend/` 下不遗留临时穿刺入口或未撤除的冷启动随机盐。

## Impact

- **不修改产品代码与契约**：`frontend/src/`、`backend/`、`api/`、`package.json`、`.lti/contracts/` 与 `.lti/specs/` 均无变更。
- **本子项目录**：`.lti/features/2026-12-03-scene-render-quality/features/2026-12-08-scene-traced-lighting-spike/discovery/research/`（5 篇分项研究报告、`summary.md`、精简对照图与 JSON 数据、以及结案前移入的 `prototype/` 快照）。
- **临时开发入口（仅实施期存在，结案前移走）**：`frontend/spike-traced-lighting.html`、`frontend/spike/traced-lighting/`（仅在 Vite dev server 下访问，不进 `vite build` 产物）。
- **父 Epic 文档（结案前呈交 owner 批准后在主检出修订）**：`.lti/features/2026-12-03-scene-render-quality/{proposal.md,design.md,roadmap.md}`。

## Risk Notes

- **单设备测量限制（U8，已获 owner 2026-12-08 确认延后）**：本机仅有 Apple M4 Pro（`Mac16,8`, Metal WebGPU），暂缺低性能 WebGPU 参考设备。本次实测耗时与帧时仅代表 M4 Pro；慢设备导出预算先沿用并评估 `engines.ts` 的 `slack = 8`（必要时上调保守倍数），低端真机实测显式登记为后续补测项，待拿到配套设备后校准。
- **Chromium Metal 着色器缓存污染**（lesson `webgpu-perf-warm-shader-cache`）：跨进程缓存会导致冷启动数据失真；所有冷编译与冷停手测量一律通过独立 `?cold=1` 随机输出盐（`1 + k·2^-23`）隔离并在报告中冷/暖分列，原型移除前用 grep 复核无残留。
- **Metal 16 纹理上限仅在真机暴露**（lesson `webgpu-16-textures-metal-only`）：SwiftShader/WebGL2 上限更高，无法代替本机 Metal 校验；所有三阶段纹理绑定验证必须在真实 Metal WebGPU 上串行执行（遵守 `.lti/memory/attention.md` 串行重型测试约束），并配合生成 WGSL 的 `@binding` 静态审计双重确认。
- **GPU 读回与 TSL 陷阱**（lessons `tsl-gpu-readback-measure`、`tsl-lazy-tovar-hoisted-into-branch`、`tsl-select-bvec3-all-trap`、`tsl-loop-fn-hoisted-in-branch`）：穿刺原型数值测量读回需对不透明输出设 `blending: NoBlending`、先替换 NaN 再 `mix`、分支外提前 `.toVar()` 共享表达式、避免对 `bvec3` 调用 `select()`。
- **证据体积控制**：沿用 `scene-trace-spike` 30 MB 规则，git 仅保留结论必需的压缩/关键对照图与 JSON 指标，原始大图保留可复现命令。
- **阻断性结论处理**：若穿刺发现某方向不可行或代价过高（如 Reversed-Z 在 r186 需大规模 fork 上游节点、或全分辨率 K=2 在 M4 Pro 2K 导出耗时失控），Q3 如实归档结论并给出替代建议，由 owner 在 Epic 修订时拍板，不私自改写 Epic 目标。
