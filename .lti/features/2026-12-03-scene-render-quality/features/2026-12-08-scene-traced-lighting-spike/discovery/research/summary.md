# Q3 技术穿刺总结报告（`scene-traced-lighting-spike`）

> **日期**：2026-12-08  
> **硬件与环境**：Apple M4 Pro（`Mac16,8`，WebGPU Metal + WebGL2，macOS `darwin 26.5`，Chromium `145.0.7632.6` Headless，严格单进程串行）  
> **范围红线**：零产品代码改动（`git diff develop -- frontend/src frontend/package.json frontend/package-lock.json backend/ .lti/contracts/` 为空）；全部原型代码已归档至 [`prototype/`](prototype/)。

---

## 1. 五组穿刺总览

| 穿刺组 | 核心问题 | 结论 | 分项报告 |
|---|---|---|---|
| **组 1：光追软阴影** | `getShadow` 接入点、三阶段 Metal `≤ 16` 纹理、片元 vs Compute、1024-ref 误差、Tier-2 代理自阴影 | **可行**（满预算三阶段 `9 / 4 / 15 ≤ 16`，0 报错） | [`shadows.md`](shadows.md) |
| **组 2：逐像素 Final Gather** | 片元 vs Compute、6 场景参数矩阵（K / 原代 / 限距 / SS+BVH / 滤波 / `envMip` / `ao`）、双路 `seen+composite`、接口原型 | **可行**（全场景 0 报错；捕获并修复二跳拐角穿墙白边） | [`final-gather.md`](final-gather.md) |
| **组 3：Reversed-Z 兼容性** | `reversedDepthBuffer: true` 全模式兼容性与 `2–250 m` 深度精度 | **有条件可行 → 建议 Q4 暂缓（Defer）**（r186 `Depth32Float→Depth24Plus` 校验阻断） | [`reversed-z.md`](reversed-z.md) |
| **组 4：视口冷/暖切换与收敛** | S1 预构建双管线冷/暖零重编译、编辑清零、S2 评估、原生 DPR 收敛、运动期半分辨率 FG | **可行**（冷/暖停手均 `Δprograms = 0`，编辑残影 `0.000000`） | [`viewport-switch.md`](viewport-switch.md) |
| **组 5：性能标定与阈值提案** | M4 Pro 9 参考场景 + 20M 面压测、`engines.ts` 标定、AC-1..AC-8 数值阈值、U8 限制登记 | **可行**（最重 2K 64f `~8.0–9.5 s`，20M 面 `~25.9 s`） | [`thresholds.md`](thresholds.md) |

---

## 2. Epic 未决事项 U4–U11 逐项建议拍板表

| 未决项 | 建议锁定结论 | 关键量化证据 | 落地子项 |
|---|---|---|---|
| **U4（FG 几何/射程/算法/抬起）** | 追踪原始层 `handle.reflect`（超容量随 `reflect` 降代理）；**全程 BVH（`maxDistance = 0`）**；**纯 BVH（否决 SS+BVH）**；起点沿 `nGeom` 抬起 `max(1e-3, ...)`（代理档阴影用 `max(3e-3, ...)`）；**二跳查探针 `V` 固定传 `nGeom`** | 限距 `1–2m` 引发 `8–18%` 偏差；`SS+BVH` 恶化 `thin-wall` 至 `33.9%` 且更慢；二跳传 `V=nGeom` 消除 12.5 cm 薄墙拐角白边，`thin-wall` 误差由 `8.69% → 5.87%`、`dark-room` 顶角漏光降 `5.9×` | Q4、Q5 |
| **U5（K / 滤波 / `envMip` / `ao`）** | **`K = 1` 射线/像素/帧 + 累积后 3×3 深度/法线引导双边滤波**；未命中 **`envMip = 0.5`**；导出/精化态 **不叠额外 AO（`ao = 1.0`）并跳过 SSGI pass** | `K=1 + 3×3 滤波` 64f 在 `grounded-objects` 误差 `8.30%`（优于 `K=2` 未滤波 `11.03%` 且省一半时间），16f `render_view` 误差由 `24.7% → 11.3%`；`envMip=0` 能量偏低 `-10.5%`、`envMip=1` 过亮 `+20.9%`；接触区四 ROI 误差已 `0.34%–3.41%` 无需额外 AO | Q5 |
| **U6（片元 vs Compute / 接入点 / 16 纹理）** | **阴影遮罩与 Final Gather 均采用全屏 Fragment Pass**（遮罩用 `outputStruct` 写 1–2 张 MRT）；接入 **`AnalyticLightNode` 原生 `builder.context.getShadow`**（挂 `GILightingPass` 派生 context） | 2K 阴影遮罩 Fragment 比 Compute 快 `3–5%` 且少 1 纹理槽（`4` vs `5`），FG 持平且少 1 纹理槽（`11` vs `12`），天然适配 `pipelineFailed` 失败隔离；8 灯满预算三阶段 `9 / 4 / 15 ≤ 16`，覆盖 `size=0` 硬边与 85 m CSM 远边界外，玻璃自动保留 8 阴影图（`13/16`） | Q4、Q5 |
| **U7（第 2 档代理自阴影）** | **Tier-2 代理档保持光追软阴影（不回退阴影贴图）**，法线抬起下限提至 **`3 mm`**（匹配 `ε_probe = 3 mm`） | 60 万面高曲率 `blob-00 + knot-15` 误自阴影压低 `8.5×`（`0.171% → 0.020%`），`MAE = 0.00138`、`falseLightLeak = 0.017%`，`small_gap_contact` 偏移仅 `-0.0017` | Q4、Q5 |
| **U8（低性能设备标定）** | **记录为已知验证限制与后续独立补测项**（按 owner 2026-12-08 决定不阻塞 Q3–Q5）；当前维持保守 `slack = 8` 且坚持 J6 不降采样数 | 已在 `thresholds.md` §3 登记完整四步低端设备补测与 `slack` 校准核对清单 | Q4–Q6 / Follow-up |
| **U9（WebGPU Reversed-Z）** | **Defer（Q4 保持正向深度独立交付）**；保留 Q1 `render/depth.ts` 语义资产待 Three.js 后续版本升级再议 | `three@0.186.1` 开启 `reversedDepthBuffer: true` 触发每帧 `Depth32Float → Depth24Plus` `CopyTextureToTexture` GPU 校验失败（32 报错/8 帧），`gi_lit_cornell` 阴影/反射损毁（`45.4%` 像素超差），且需改 9 处本地 + 新 fork 3 个上游节点；正向深度 `≤ 80 m` 误差 `≤ 1.05 mm < 3 mm` 抬起 | Q4 |
| **U10（视口冷/暖切换 & 运动半分辨率 FG）** | **采用候选 S1（预构建双管线 / 双 Context 指针切换）**；**运动期不开启半分辨率 FG**（保持干净 Q2 探针）；精化态目标 `64` 帧原生 DPR 渐进收敛 | 冷 (`?cold=1`) 首次停手与暖再次停手均严格 `Δprograms = 0, ΔWGSL = 0`，首帧 `27–33 ms`，1K `64` 帧 `0.36–0.89 s`（2× 屏 `~1.6–1.8 s`），编辑清零残影 `0.000000`；运动半分辨率 FG 无独立时域降噪器时颗粒噪点重，加降噪器将突破 Metal `16/16` | Q6 |
| **U11（全部 AC 数值阈值）** | 按 [`thresholds.md`](thresholds.md) §4 回填 AC-1 至 AC-8 数值阈值至 Epic `proposal.md` | 整合 Q1/Q2/Q3 全部真机实测与合理安全余量 | Epic 修订 |

---

## 3. 穿刺额外捕获的 5 项高价值工程防坑清单（直接指导 Q4–Q6 实现）

1. **阴影终结线竖条坑（Q4 必采纳）**：对光滑曲面网格（如 64 段圆柱），阴影射线起点沿**几何面法线 `nGeom`** 抬起防自阴影，但背光提前跳过必须使用**平滑着色法线 `n`**（不能用平面 `nGeom`），否则在明暗交界线产生三角面片竖条。
2. **薄墙拐角 12.5 cm 白边坑（Q5 必采纳）**：`gatherOne` 在二跳命中点调用 `probeIrradiance` 时，偏移视角向量 `V` **严禁传光线反方向 `-dir`**（短距离拐角光线会反向刺穿 2 cm 薄墙读到室外日光探针），必须固定传命中面几何法线 **`nGeom`**。
3. **`GILightingPass` `base` 附件格式一致性（Q4/Q6 必采纳）**：所有 `GILightingPass`（含精化态派生子类）必须显式将 `base` 附件设为 `UnsignedByteType + SRGBColorSpace`，防止共享材质缓存键引发 `RGBA8UnormSrgb` vs `RGBA16Float` WebGPU 管线校验失败。
4. **`prepass` 冗余灯光编译机会（Q4 可选优化）**：当前 `prepass` 保留场景灯光，使 3 贴图+`clip` 材质在 `prepass` 编译出 `15/16` 纹理（含 8 张未消费阴影图）；Q4 在 `prepass` 剔除灯光可进一步加快首帧编译并留出纹理余量。
5. **`gpuTestHooks.cold` 与 Q2 `probeLightFragment` 冲突（Q6 冷测试必采纳）**：`gpu.ts:495` `saltMaterials()` 调 `output.getNodeType(builder)` 会在 `probeLightFragment` 的 `Fn` 节点建栈前抛错；Q6 写冷停手 e2e 前需先改用 `!output.isOutputStructNode` 判定或 WGSL 层加盐。

---

## 4. 关键视觉对照图索引（供 owner 主观评审）

- **组 1 光追软阴影（64f vs 1024-sample 参考 vs 8× 差值）**：
  - `data/images/t1_hsc_mask_64f.png` / `data/images/t1_hsc_mask_1024ref.png` / `data/images/t1_hsc_mask_diff8x.png`
  - `data/images/t1_csm_far_85m_mask.png`（85 m CSM 视锥外光追阴影）
- **组 2 Final Gather 拐角漏光修复（修复前 `V=-dir` vs 修复后 `V=nGeom`）**：
  - `data/images/t2fix_thin-wall_b2_rayBack_withSky_64f.png` vs `data/images/t2fix_thin-wall_b2_hitNormal_withSky_64f.png`
  - `data/images/t2fix_dark-room_b2_rayBack_withSky_64f.png` vs `data/images/t2fix_dark-room_b2_hitNormal_withSky_64f.png`（4× 曝光放大）
- **组 3 Reversed-Z 损毁对照**：
  - `data/images/t3_gi_lit_cornell_SSGI_SSR_TRAA_fwd.png` vs `data/images/t3_gi_lit_cornell_SSGI_SSR_TRAA_rev.png`
- **组 4 原生 DPR 静止渐进收敛 & 运动期半分辨率 FG 对照**：
  - `data/images/t4_conv_grounded-objects_f1.png` → `f8.png` → `f16.png` → `f64.png`
  - `data/images/t4_motion_grounded-objects_probes.png` vs `fg05x_ema.png` vs `idle64f.png`
