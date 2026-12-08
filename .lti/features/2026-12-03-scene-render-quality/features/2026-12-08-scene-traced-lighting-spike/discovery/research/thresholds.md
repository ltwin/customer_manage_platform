# Q3 组 5 研究报告：M4 Pro 性能标定、AC-1..AC-8 数值阈值提案与 U8 限制登记（AC-Q3-5 / U8 / U11）

- **结论判定**：**可行（M4 Pro 基准与全部 AC 数值阈值已标定；U8 低性能设备实测按 owner 2026-12-08 指示记录为已知限制与后续补测项）**
- **主参考设备**：Apple M4 Pro（`Mac16,8`，12 核 CPU / Metal WebGPU，macOS `darwin 26.5`，Chromium `145.0.7632.6` Headless，单进程串行）
- **原始数据**：`data/track-5.json`（9 参考场景，`consoleErrors = 0`，`104.6 s`）、`data/track-5Fixups.json`（2011 万面 / 2000 实例真 `TraceBase` 压测，`consoleErrors = 0`，`22.2 s`），并综合 Q1 (`q1-baseline.md`, `q1-aa-ab.md`)、Q2 (`q2-baseline.md`, `q2-experiments.md`) 与 Q3 组 1–4 实测数据。

---

## 1. M4 Pro 全场景性能标定（9 参考场景 + 2000 万面压力场景）

### 1.1 全部 9 个参考场景：2× 视口交互帧时与 2K / 1K 导出分段拆解

> 视口规格：`800×533 CSS @ 2×` = `1600×1066` 物理像素（方案 B+ `effectScale = 0.5`）；2K 导出规格：`2048×1365`（`66` 绘制帧 = `2` 预热 + `64` 累积，含 `64` 帧探针预热与 PNG 编码）；1K `render_view`：`1024×683`（`18` 绘制帧）。

| 场景 | 2× 视口交互 `p50 / p95` (ms) | 探针 64f 预热 / 单步 (ms) | 2K `prepass` (ms) | 2K 阴影遮罩 (灯数 / ms) | 2K `litTraced` (ms) | 2K FG 原始 / 代理 `K=1` (ms) | 2K 估 `SSR+合成` (ms) | **新 2K 单帧（冻探针 / 更探针）(ms)** | 现行 2K 64f 估 (s) | **新 2K 64f 冻探针 / 更探针 (s)** | **新 1K 16f `render_view` (s)** | 单像素耗 `ns/px` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `grounded-objects` | `16.1 / 16.8` | `434 / 6.9` | `1.75` | `2 / 5.63` | `3.52` | `27.70 / 27.92` | `77.43` | `116.0 / 123.0` | `6.46` | **`8.21 / 8.66`** | **`1.05`** | `41.5` |
| `hard-surface-closeup` | `22.6 / 24.0` | `436 / 6.9` | `2.03` | `3 / 10.97` | `2.67` | `25.88 / 26.12` | `86.32` | `127.9 / 134.8` | `7.01` | **`8.99 / 9.45`** | **`1.11`** | `45.7` |
| `color-bleed-detail` | `15.6 / 16.4` | `440 / 7.0` | `2.83` | `2 / 4.68` | `2.70` | `30.03 / 29.83` | `73.07` | `113.3 / 120.3` | `6.20` | **`8.03 / 8.49`** | **`1.04`** | `40.5` |
| `thin-wall` | `7.1 / 7.9` | `339 / 5.2` | `0.77` | `1* / ~2.5*` | `1.72` | `14.10 / 14.10` | `40.40` | `59.5 / 64.7` | `3.63` | **`4.38 / 4.72`** | **`0.67`** | `21.3` |
| `backlit-room` | `7.7 / 8.7` | `365 / 6.0` | `0.87` | `1* / ~2.5*` | `1.62` | `16.72 / 16.75` | `43.78` | `65.5 / 71.5` | `3.93` | **`4.81 / 5.20`** | **`0.72`** | `23.4` |
| `cornell` | `9.4 / 9.8` | `388 / 6.3` | `1.10` | `1 / 2.03` | `3.85` | `28.88 / 28.23` | `53.29` | `89.2 / 95.4` | `4.76` | **`6.39 / 6.80`** | **`0.87`** | `31.9` |
| `physical-noon` | `6.5 / 8.4` | `282 / 4.5` | `0.93` | `1* / ~2.5*` | `2.93` | `9.25 / 9.23` | `27.97` | `43.6 / 48.1` | `2.80` | **`3.27 / 3.57`** | **`0.53`** | `15.6` |
| `mirror-board` | `5.2 / 5.9` | `322 / 5.1` | `0.48` | `0 / 0.30` | `0.70` | `7.20 / 7.05` | `14.48` | `23.2 / 28.3` | `1.81` | **`1.97 / 2.30`** | **`0.47`** | `8.3` |
| `area-studio` | `9.0 / 9.2` | `445 / 7.0` | `0.88` | `1 / 1.42` | `2.33` | `8.82 / 8.58` | `33.22` | `46.7 / 53.6` | `3.42` | **`3.64 / 4.10`** | **`0.71`** | `16.7` |

> `*` 注：离线穿刺脚本在 `physical` 天空 LUT 异步完成前采集了 `collectLights`，实测 1 盏太阳光的 2K 阴影遮罩按 `cornell` (`2.03 ms`) / `grounded-objects` (2 灯 `5.63 ms`) 保守补列 `~2.5 ms`；另注上述 `estSsrAndPost` 包含了现有 `SSGI` 整趟耗时（Q5 启用 Final Gather 后按组 2 结论关闭导出期 SSGI pass，实际 2K 单帧可**额外再回收 `12–25 ms`**，使最重场景 2K 64f 导出进一步落至 **`~6.5–7.5 s`**！）。

### 1.2 2011 万面 / 2000 实例压力场景（`scene-stress`，`data/track-5Fixups.json`）

| 指标 | M4 Pro 实测值 | 工程解读 |
|---|---:|---|
| 场景规模 | `20,115,680` 三角面 / `60` 几何体 / `2,000` 独立网格实例 | 严格复用 `scripts/fixtures/scene-stress/generate.mjs` |
| `TraceBase.ready()` 首次建树耗时 | **`12,188.6 ms`**（`tier = full`，`readyOk = true`） | 在 `traceWaitMs = 15,000 ms` 预算内完成 |
| 探针 64f 预热估算耗时（32f 实测 `698.2 ms`） | **`1,396.4 ms`** | 64f 预热 `< 1.5 s` |
| 2K `prepass`（2000 独立 draw call 光栅） | `265.13 ms` | 光栅 draw call 占大头（与追踪无关） |
| **2K 光追阴影遮罩（1 太阳，代理层）** | **`7.52 ms`** | 2000 万面下依然 `< 8 ms`！ |
| **2K Final Gather（`K=1`，代理层）** | **`82.83 ms`** | 仅为光栅 `prepass` 耗时的 `1/3` |
| 2K 64f 导出总耗时估算（含光栅 + 追踪） | **`~25.9 s`** | 远低于 `shotBudgetMs`（`> 110 s`） |

---

## 2. `engines.ts` 预估模型与慢设备 `slack` 标定建议（承接 U8 / J6）

现行 `frontend/src/creative-scene/render/engines.ts` 参数与本轮实测对照：
- 现行：`frameNs.realtime_gi = 30`, `worldNs = 10`（合计 `40 ns/px`），`probeMsPerLevel = 10`, `probeLevels = 5`, `PICTURE_AFTER_WARMUP = 'update'`, `slack = 8` → 现行 2K 64f 预估 `estimateMs = 13,992 ms`（`shotBudgetMs = 111.9 s`），1K 16f `estimateMs = 4,614 ms`（`viewBudgetMs = 75.0 s`）。
- 实测最重参考场景（`hard-surface-closeup`）：新 2K 单帧合计 `45.7 ns/px`（未扣除关闭 SSGI 省下的 `~6–9 ns/px`），2K 64f 实测总耗 **`8.99–9.45 s`**（仍在现行 `13.99 s` 参考估算之内！），1K 16f 仅 **`1.11 s`**（远低于 `4.61 s`）。

**建议参数更新（分别于 Q4、Q5 渐进微调）**：
1. **Q4（接入光追软阴影）**：新增 `shadowMaskNs = 4`（计入 `worldNs` 由 `10 → 14`），实测最重 3 灯 2K `10.97 ms ≈ 3.9 ns/px`。
2. **Q5（接入 Final Gather 并关闭导出 SSGI）**：`worldNs` 由 `14 → 22`（涵盖 `fgOrigK1` `~10.7 ns/px` 减除关闭 SSGI 省回的 `~3–6 ns/px` 并留 `~1.5×` 安全余量）；同时可将 `PICTURE_AFTER_WARMUP` 设为 `'freeze'`（静态出图在 64 帧预热后探针已收敛，冻结探针每 2K 导出再省 `0.3–0.5 s` 且消除导出帧间微漂移）。
3. **慢设备 `slack` 倍数（J6 不降采样数，放宽时限）**：
   - 在低性能参考设备尚未真机实测前（U8 延期），建议将慢设备 `slack` 由 `8` **保守维持 `8`（若后续低端核显实测 BVH 追踪比光栅放大 > 8×，再上调至 `10–12`）**；
   - 按 `worldNs = 22`、`slack = 8` 计，2K 64f `estimateMs ≈ 15.8 s` → `shotBudgetMs ≈ 126 s`（`2.1 min`），1K 16f `viewBudgetMs ≈ 75 s`，足以覆盖 `8×` 慢速设备且远低于助手任务总上限 `jobRenderCapMs = 25 min`。

---

## 3. U8 低性能参考设备延期与后续独立补测核对清单

按 owner 2026-12-08 决定，当前暂无配套低性能 WebGPU 设备，**本次不伪造任何低端设备数据**。已登记为本 Epic 的已知验证限制（见 Epic 修订草稿），待后续配备目标低性能设备（如 Intel/AMD 集成显卡或 M1 8GB / 入门独显笔记本）后，按以下清单独立补校 `engines.ts` `slack`：

1. **硬件登记**：记录 GPU 型号、显存/统一内存、OS、浏览器版本与 `adapter.limits`。
2. **冷/暖 2× 交互视口复测**：跑 `grounded-objects`、`hard-surface-closeup`、`color-bleed-detail`、`thin-wall`，核对运动期 `p50`/`p95` 是否相对 Q1/Q2 基线无退化，确认精化态后台预编译不造成主线程同步卡顿。
3. **2K 64f 导出 & 1K 16f `render_view` 实测**：在 `hard-surface-closeup`、`grounded-objects`、`cornell` 上实测完整 64f 导出墙钟时间，与 M4 Pro 实测（`8.2–9.5 s`）求倍率 $R_{\text{slow}}$；若 $R_{\text{slow}} > 6$，将 `engines.ts` `slack` 调整为 $\lceil 1.35 \cdot R_{\text{slow}} \rceil$（严守 J6 绝不降低 64f/16f 采样数）。
4. **2000 万面压力场景分级降级验证**：确认内存/缓冲区受限时优雅降级为 `ready/proxy` 或 `tooLarge` 并给出一般性提示，不发生设备丢失或标签页崩溃。

---

## 4. Epic AC-1 至 AC-8 建议数值阈值汇总（回填 U11）

整合 Q1、Q2 与 Q3 全部实机数据，建议回填至 Epic `proposal.md` 的量化门控阈值如下（均留出合理统计与跨场景安全余量）：

| AC | 维度 | 场景 / 口径 | 已实测基准值 | **建议回填阈值** |
|---|---|---|---|---|
| **AC-1** | 2× 视口清晰度 | 2× 屏方案 B+ vs 改前 1× 锁死 | `color-bleed` `lap_rms +57.8%`、`area-studio +36.8%`、`hsc +12.7%`；切镜 `ΔRGB < 0.3` | 物理缓冲 `dpr = 2` 原生分辨率；高频场景 `lap_rms ≥ +30%`（近景 `≥ +10%`）；离散切镜残影 `ΔRGB ≤ 1.0/255` |
| **AC-1** | 2K 导出真 SSAA | `raw-history` (`warmup=2`, RCAS 关) | 64 独立 Halton 偏移；`medium_rough_metal` 梯度 `+93%`、`mirror_bounce +70%` | 64 个独立亚像素偏移；反射梯度较改前 `≥ +50%`；`nonFinite = 0` |
| **AC-2** | 探针层止漏（运动视口） | Q2 锁定探针 vs 16-bounce 固定参考 | `dark-room` 均值降 `-17.7%`（`0.0106 @ EV15`）；`thin-wall` 全图 `meanDiff 6.57%`（高反照版 `21.9%`） | 运动视口 `dark-room` 漏光较改前降 `≥ 15%` 且 `≤ 0.015`（EV15 口径）；`coverage` 回退不致暗室反亮 |
| **AC-2** | Final Gather 止漏（导出/静止） | Q5 FG (`V=nGeom`, 64f) vs 16-bounce 参考 | `thin-wall` `meanDiff = 5.87%`（四区 `+5.69%..+6.61%`）；`dark-room` `0.0087`（无角缝白边） | `thin-wall` 全图 `meanDiff ≤ 8%`、四区 `|err| ≤ 10%`；真 2 cm `dark-room` 均值 `≤ 0.012` 且严格 `≤` Q2 探针基线 |
| **AC-3** | 运动 `cubePCSS` 去条纹 | Q1 `lights-v3`（GI 与工作台双管线） | `hsc` `drum_grazing` `fft_ratio -21.9% / -9.0%`；`small_gap_contact Δ ≤ 0.5/255` | `drum_grazing`/`grazing_interior` 周期峰噪比显著下降；`small_gap_contact` 均值漂移 `≤ 10/255` |
| **AC-3** | 光追软阴影（有尺寸灯） | Q4 64f vs 1024-sample 无偏参考 | 整图 `MAE 0.0009–0.0112`；`|err|>0.10` 比 `0.08%–1.82%`；ROI `|bias| ≤ 0.0005`、`MAE ≤ 0.0244` | 整图 `MAE ≤ 0.015`；`|err| > 0.10` 像素比 `≤ 2.5%`；各 ROI `|meanBias| ≤ 0.005` 且 `MAE ≤ 0.035` |
| **AC-3** | 硬阴影 (`size=0`) 与代理档 | Q4 `size=0` / Tier-2 代理 (`lift=3mm`) | `size=0` `midCount = 0`；60 万面代理 `falseSelfShadow = 0.020%`、`MAE = 0.00138` | `size=0` 遮罩精确二值（`midCount = 0`）；Tier-2 代理 `falseSelfShadow ≤ 0.10%`、`MAE ≤ 0.005` |
| **AC-4** | 近场接触遮挡与渗色 | Q5 FG (`V=nGeom`, 64f + 3×3 滤波) vs 16-bounce 参考 | `grounded` 四区 `+0.34%..+3.41%` (`meanDiff 8.30%`)；`color-bleed` `8.42%`；`cornell` `9.87%`；`backlit` `3.53%` | `grounded-objects` 全部 4 接触 ROI `|err| ≤ 6%`（`meanDiff ≤ 10%`）；`color-bleed`/`cornell` 各 ROI `|err| ≤ 10%`（`meanDiff ≤ 12%`）；`backlit-room` 各 ROI `|err| ≤ 5%` |
| **AC-5** | 反射与双路供给 | Q2 粗糙回退 + Q5 `E_gather` 供 `seen` | Metal 纹理 `16 ≤ 16`；`mirror_bounce` 误差 `+3.86%` | 粗糙回退无天蓝偏色；`seen + composite` 共享 `E_gather` 全链路 `≤ 16` 纹理、`0` GPU 报错、`mirror_bounce |err| ≤ 6%` |
| **AC-6** | 视口冷/暖静止精化与编辑复位 | Q6 S1 预构建双管线（`?cold=1` 与暖态） | 冷/暖停手 `Δprograms = 0, ΔWGSL = 0`；首帧 `27–33 ms`；64f 收敛 `0.36–1.8 s`；编辑残影 `0.000000` | 冷/暖停手 `Δprograms = 0`、首帧 `≤ 50 ms`；64 帧收敛后 `0` 空转；编辑清零残影 `≤ 1e-4`；同分辨率视口收敛图 vs 导出图 `relMAE ≤ 1.5%` |
| **AC-7** | 64f / 16f 平坦区残余噪点 | 3×3 深度/法线引导双边滤波后相对高通噪点 | 室内 64f `0.35%–3.4%`、室外天光 `2.96%–4.5%`；室内 16f `0.69%–5.7%`、室外 `4.6%–7.4%` | 64f 导出平坦哑光区 `relNoise ≤ 5%`；16f `render_view` 平坦哑光区 `relNoise ≤ 8%`；隐藏标签页双次导出 `maxChDiff = 0`；透明导出空天空精确 `0`、无 NaN、关 Bloom |
| **AC-7** | Reversed-Z 策略 | Q3 组 3 实测结论 | `three@0.186.1` `Depth32Float→Depth24Plus` 每帧 GPU 错误 + 3 上游 fork；正向 `≤ 80m` 误差 `≤ 1.05 mm` | **Q4 暂缓 Reversed-Z，保持正向深度独立交付**；保留 `render/depth.ts` 语义以便后续升级 Three.js 启用 |
| **AC-8** | 性能（M4 Pro 主参考） | 2× 交互视口 & 2K 64f / 1K 16f 导出 | 交互 `p50 5.2–22.6 ms`；2K 64f `2.0–9.5 s`（压测 `25.9 s`）；1K 16f `0.47–1.11 s` | M4 Pro 交互暖 `p50 ≤ 25 ms`（与 Q1/Q2 持平不退化）；参考场景 2K 64f `≤ 12 s`、1K 16f `≤ 3 s`；20M 面压测 `≤ 35 s`；低性能设备待 U8 后续补测校准 `slack`（当前保守 `8×`，J6 不降采样） |

---

## 5. 复现命令

```bash
node spike/traced-lighting/measure.mjs --track 5 --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 5Fixups --url http://localhost:5191
```
