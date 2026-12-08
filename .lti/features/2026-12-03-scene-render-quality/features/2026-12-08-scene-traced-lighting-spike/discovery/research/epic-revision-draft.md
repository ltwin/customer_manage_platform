# Epic `scene-render-quality` 修订草稿（v1 → v2，待 owner 审阅批准后于主检出执行 `lti epic revise`）

> 本草稿汇总 Q1、Q2 已锁定结果与 Q3 穿刺全部结论（U4–U11），**尚未写入主检出 `develop`**。待 owner 确认各选型与数值阈值后，再按教训 `epic-revise-sync-planning-root` 在主检出执行：
> `lti epic revise scene-render-quality --by samson --reason "回填 Q1/Q2 已锁定参数与 Q3 穿刺 U4–U11 结论、AC-1..AC-8 数值阈值、Reversed-Z 暂缓及 U8 低端设备补测限制"`

---

## 1. `proposal.md` 拟修订项

1. **参考设备与 U8 限制说明**：
   - 将「参考设备：M4 Pro + 1 台低端设备（待定，U8）」修订为：
     「主参考设备为 Apple M4 Pro（`Mac16,8`，WebGPU Metal）；低性能参考设备因当前暂缺，按 owner 2026-12-08 决策记为已知验证限制与后续独立补测项（当前保守沿用 `engines.ts` `slack = 8` 且坚持 J6 不降采样数，补测核对清单见 Q3 `thresholds.md` §3）。」
2. **Reversed-Z 边界明确**：
   - 目标 §5 与范围中将 Reversed-Z 明确标为「经 Q3 实测确认 `three@0.186.1` 存在 `Depth32Float → Depth24Plus` 复制校验阻断且正向深度在 `≤ 80 m` 内误差 `≤ 1.05 mm`，**Q4 暂缓启用，保持正向深度独立交付**，保留 `render/depth.ts` 以便 Three.js 后续版本升级再议」。
3. **AC-1 至 AC-8 数值阈值回填（U11）**：
   - **AC-1**：2× 视口原生 DPR（方案 B+）高频场景 `lap_rms ≥ +30%`（近景 `≥ +10%`），离散切镜 `ΔRGB ≤ 1.0/255`；2K 64f 导出 `64` 独立 Halton 偏移，反射梯度较改前 `≥ +50%`，`nonFinite = 0`。
   - **AC-2**：运动视口 Q2 探针 `dark-room` 漏光较改前降 `≥ 15%`（`≤ 0.015 @ EV15`）；出图/静止 Final Gather 在 `thin-wall` 相对 16-bounce 固定参考 `meanDiff ≤ 8%`、四区 `|err| ≤ 10%`，真 2 cm `dark-room` 均值 `≤ 0.012` 且严格 `≤` Q2 探针基线（零拐角白边）。
   - **AC-3**：64f 光追软阴影相对 1024-sample 无偏参考：整图 `MAE ≤ 0.015`、`|err| > 0.10` 像素比 `≤ 2.5%`、各 ROI `|meanBias| ≤ 0.005` 且 `MAE ≤ 0.035`；`size = 0` 精确二值（`midCount = 0`）；Tier-2 代理（`lift = 3 mm`）`falseSelfShadow ≤ 0.10%`、`MAE ≤ 0.005`。
   - **AC-4**：64f Final Gather（+ 3×3 引导双边滤波）相对 16-bounce 固定参考：`grounded-objects` 四接触 ROI `|err| ≤ 6%`（`meanDiff ≤ 10%`）；`color-bleed-detail`/`cornell` 各 ROI `|err| ≤ 10%`（`meanDiff ≤ 12%`）；`backlit-room` 各 ROI `|err| ≤ 5%`。
   - **AC-5**：粗糙光泽回退室内无天蓝偏色；`E_gather` 双路供 `seen` + `composite` 全链路 Metal `≤ 16` 纹理、`0` GPU 错误、`mirror_bounce |err| ≤ 6%`。
   - **AC-6**：S1 预构建双管线在 `?cold=1` 冷首次停手与暖再次停手均 `Δprograms = 0`、`ΔWGSL = 0`，首帧 `≤ 50 ms`；原生 DPR 64 帧收敛后 `0` 空转；编辑清零残影 `≤ 1e-4`；同分辨率视口收敛图 vs 导出图 `relMAE ≤ 1.5%`。
   - **AC-7**：平坦哑光区相对高通噪点：64f 导出 `≤ 5%`，16f `render_view` `≤ 8%`；隐藏标签页双次导出 `maxChDiff = 0`；透明背景空天空精确 `0`、`nonFinite = 0`、`badPremul = 0`、关 Bloom。
   - **AC-8**：M4 Pro 2× 交互暖 `p50 ≤ 25 ms`（与 Q1/Q2 持平不退化）；参考场景 2K 64f `≤ 12 s`、1K 16f `≤ 3 s`；2000 万面压测 `≤ 35 s`；慢设备保守沿用 `slack = 8`（待 U8 补测校准）。
4. **决策记录增补 2026-12-08 条目**：记录 Q3 全部选型锁定（Fragment pass、全程纯 BVH、`K=1 + 3×3` 引导滤波、`envMip=0.5`、跳过导出 SSGI、二跳 `V=nGeom`、Tier-2 代理 `3 mm` 抬起、Reversed-Z 暂缓、S1 预构建双管线零重编译、运动期不加半分辨率 FG、U8 低端设备延期补测）。

---

## 2. `design.md` 拟修订项

1. **「技术选型」与「关键机制」锁定以下已验证结论**：
   - **Q1（U1/U2 已落地）**：视口锁定方案 B+（原生 DPR 主通道 + 1× CSS 效果 + `upsampleLowResBilateral`），导出反射锁定 `raw-history`（`warmup=2`）且导出 RCAS 关闭；
   - **Q2（U3 已落地）**：探针锁定 `PROBE_ENCODING='cross'`、`PROBE_GAMMA=3`、`PROBE_BACK_FLOOR=0.02`、`PROBE_BIAS_SCALE=0.5`；
   - **Q4（U6/U7/U9 锁定）**：
     - 阴影遮罩采用 **Fragment MRT Pass**（`outputStruct` 写 1–2 张 RGBA 遮罩），挂于 `GILightingPass` 派生 `PassContext` 的 `builder.context.getShadow`；
     - 起点抬起沿几何面法线 `nGeom`（原始档 `1 mm`、代理档 `3 mm`），背光提前跳过用平滑着色法线 `n`（防 64 段曲面终结线竖条）；
     - 保持正向深度（Defer Reversed-Z）；`GILightingPass` `base` 附件统一显式设为 `UnsignedByteType + SRGBColorSpace`；
     - `engines.ts` `worldNs` 增至 `14`。
   - **Q5（U4/U5 锁定）**：
     - Final Gather 采用 **Fragment Pass**、默认追原始几何层 `handle.reflect`（超容量随 `reflect` 降代理）、**全程纯 BVH（`maxDistance = 0`）**、**`K = 1` + 累积后 3×3 深度/法线引导双边滤波**、**`envMip = 0.5`**、**不叠额外 AO（导出/精化态跳过 SSGI pass）**；
     - 硬性不变量：**`gatherOne` 二跳查 `probeIrradiance` 时 `V` 固定传命中面几何法线 `nGeom`**（杜绝薄墙拐角 12.5 cm 穿墙亮边）；
     - `engines.ts` `worldNs` 增至 `22`，导出 64f 预热后冻结探针（`PICTURE_AFTER_WARMUP = 'freeze'`）。
   - **Q6（U10 锁定）**：
     - 视口动静切换采用 **候选 S1（预构建双管线 / 双 `PassContext` 指针切换）**，复用 `deferredBuild.ts` / `SceneRenderer.next` 异步预热精化管线，停手瞬间零重编译切入原生 DPR 64 帧渐进累积；
     - **运动期维持纯 Q2 探针**，不加半分辨率运动 FG；
     - 顺手修复 `gpu.ts:495` `saltMaterials()` 对 `probeLightFragment` 的 `getNodeType` 兼容，以便 Q6 冷停手 e2e 使用 `gpuTestHooks.cold`。
2. **「未决事项」表**：将 U1–U7、U9–U11 标记为已由 Q1/Q2/Q3 实测锁定，保留 U8（低性能参考设备后续独立补测校准）与 U12（存量草稿 issue 清理状态确认）。

---

## 3. `roadmap.md` 拟修订项

- **Q4 行**：明确「保持正向深度独立交付（Q3 确认 `three@0.186.1` Reversed-Z 存在 `Depth32Float → Depth24Plus` 复制校验阻断，暂缓）」。
- **Q5 行**：明确「`K = 1` 全程纯 BVH + 3×3 引导双边滤波 + `envMip = 0.5` + 二跳 `V = nGeom` + 跳过导出 SSGI」。
- **Q6 行**：明确「S1 预构建双管线冷/暖零重编译切换 + 运动期保持纯 Q2 探针」。
- **验收与设备说明**：补充 U8 低端设备补测记为后续 follow-up，不阻塞 Q4–Q6 主线交付。
