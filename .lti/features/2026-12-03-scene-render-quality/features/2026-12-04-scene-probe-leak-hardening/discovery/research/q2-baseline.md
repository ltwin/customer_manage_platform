# Q2 锁定生产基线归档（Task 3.4）

- **日期**：2026-12-07
- **机器与驱动**：Apple M4 Pro (`Mac16,8`), macOS `darwin 26.5`, Chromium `145.0.7632.6` (Metal WebGPU + WebGL2)
- **工作树**：`.worktrees/scene-probe-leak-hardening-07a9c070`
- **参考配置**：固定参考 `bounces = 16, terminal = 'zero', width = 384, passes = 32`（同种子尾差收敛见 [q2-experiments.md](q2-experiments.md) §2），同时保留 S2 3 跳 `terminal = 'probes'` 横向读数

---

## 1. 锁定生产静态常量

全部实验分支（`probeExperiment` / `currentProbeExperiment`）已清零，生产路径静态固化如下（`frontend/src/creative-scene/render/probes/encoding.ts`、`lookup.ts`、`kernels.ts`、`trace/hit.ts`、`realtimeGI.ts`、`giSplit.ts`）：

| 参数 / 机制 | 锁定值 | 所在文件 |
|---|---|---|
| 探针图集编码 `PROBE_ENCODING` | `'cross'`（FP32 历史严格线性；图集写入 `safePow3(E, 1/3)`；`levelAt` 8 探针加权后单次 `safePow3(avg, 3)` 还原） | `probes/encoding.ts`, `probes/kernels.ts`, `probes/lookup.ts` |
| 编码幂次 `PROBE_GAMMA` | `3` | `probes/encoding.ts` |
| 背面权重保底 `PROBE_BACK_FLOOR` | `0.02` | `probes/encoding.ts`, `probes/lookup.ts` |
| 查询偏移 `PROBE_BIAS_SCALE` / `PROBE_BIAS_NORMAL_WEIGHT` | `0.5` / `0.2`（`0.5s · (0.2 nGeom + 0.8 V)`） | `probes/encoding.ts`, `probes/lookup.ts` |
| 小权重地板 `PROBE_WEIGHT_FLOOR` | `1e-6` | `probes/encoding.ts`, `probes/lookup.ts` |
| 结构项 1：几何面法线 `nGeom` 解耦 | 永久启用（`hit.ts` 透出 `nGeom`；`prepass` 在 `world !== null` 静态附加 `UnsignedByteType` `normalFlat`；WebGL2 零新增附件） | `trace/hit.ts`, `probes/lookup.ts`, `realtimeGI.ts` |
| 结构项 2：归一化深度矩 + 非负方差 + 零向量守卫 | 永久启用（`PROBE_MAX_DISTANCE_FACTOR = 1.5 * √3`；`max(0, m2 - m1^2)`；`distLen < 1e-4` 退化防 NaN） | `probes/cascade.ts`, `probes/encoding.ts`, `probes/kernels.ts`, `probes/lookup.ts` |
| 结构项 3：双面薄片着色分离 | 永久启用（`DoubleSide` 背面 `front = 1` 正常着色且保留 `t = -dist`；`FrontSide` 背面 `L = 0, front = 0`） | `trace/hit.ts`, `probes/kernels.ts` |
| 结构项 4：障碍约束重定位 + 移动清年龄 + 第 8 帧判关 | 永久启用（对向半球 `enclosed` 预判 `manyBacks && (mostlyBacks || oppBackHeavy)`、64 射线净空启发式、统一缩放防扭向、移动清 `dataAge = 0`、第 8 帧新位采样后判关） | `probes/kernels.ts` |
| 粗糙光泽守恒探针回退 | 永久启用（`giEnvSpec.a` 按介电/金属分拆多散射打包缩放；`DFGLUT` 在 `If(needGlossy)` 前 `.toConst()`，`hit.ts` 改用显式 `.level(0)` DFG LUT 消除分支内隐式 `textureSample`；`r >= retraceMaxDefault (0.5)` 且 miss 时复用 `probes.probe / π * envSpec.a * screenAO`；导出 `retraceBelow.final = 1.01`） | `giSplit.ts`, `realtimeGI.ts`, `trace/hit.ts` |
| `render/nodes/SSRTraceNode.js` 改动 | **0 行**（受静态 `<= 16/16` 纹理计数守卫保护） | `render/nodes/SSRTraceNode.js` |

---

## 2. 锁定生产真实 WebGPU RGBA16F 数值校验（AC-Q2-1）

运行入口：`SCENE_E2E_Q2_AO_BASELINE=1` 内置 `probeFP16Check(renderer)`（非单位 `preExposure = 3.7`, `sEnv = 1.4`）：

| 校验项 | 实测值 | 阈值 / 契约 | 结果 |
|---|---:|---:|---|
| 编码 / 幂次 | `cross (γ = 3)` | 锁定生产常量 | **PASS** |
| 常量光场（内部 + 1px 八面体边界与四角）最大相对误差 | `1.16e-3` | `≤ 3 × 2^-10 = 2.93e-3` | **PASS** |
| 精确零点 `0 → 0` 与非有限值计数 | `zeroExact = true`, `nonFinite = 0` | 精确 `0`, `0` NaN/Inf | **PASS** |
| `rescaleKernel` `×100 / ×0.01` FP32 历史最大相对误差 | `6.86e-8` | `≤ 1e-4` | **PASS** |
| `rescaleKernel` 往返后图集查询最大相对误差 | `1.16e-3` | `≤ 2.93e-3` | **PASS** |
| 零向量退化（`probe == P` / `probe == biased`） | `finite = true`, 最大误差 `1.16e-3` | 全有限且回退正常 | **PASS** |
| 单距归一化深度矩方差（96 采样点） | `[0, 3.32e-4]` | `[0, 5e-4]` | **PASS** |
| 遮挡越界（`dNorm = u0 + 0.2`）Chebyshev 上界与查找有限性 | `chebOut = 0.0082`, `finite = true` | `< 0.02`, 有限 | **PASS** |
| **生产 `updateKernel` 真实写入路径**（常量光场 + 混合正负非封闭单距，含 1px 边界/四角） | `constErr = 1.16e-3`, `zero = true`, 深度方差 `[0, 3.32e-4]`, `chebOut = 0.0082`, `occFinite = true` | `≤ 2.93e-3`, `[0, 5e-4]`, `< 0.02` | **PASS** |

---

## 3. 锁定固定参考基线（`bounces = 16, terminal = 'zero'`）

### 3.1 暗室绝对漏光基线（`dark-room`，2 cm 全封闭房间，`refLuma = 0`）

| 区域 | `step0` 绝对亮度 | **Q2 锁定绝对亮度** | 变化 | 覆盖率 |
|---|---:|---:|---:|---:|
| `window_wall_below` | `0.0886` | **`0.0705`** | **-20.4%** | `1.00` |
| `corner` | `0.0890` | **`0.0773`** | **-13.1%** | `1.00` |
| `floor_in_shade` | `0.0844` | **`0.0767`** | **-9.1%** | `1.00` |
| `ceiling` | `0.1065` | **`0.0785`** | **-26.3%** | `1.00` |
| **四区均值** | `0.0921` | **`0.0758`** | **-17.7%** | `1.00` |

### 3.2 全基准视角与未参与调参视角（`bounces = 16, terminal = 'zero'`）

| 视图 | 全图 `meanDiff` | 区域 | 亮度误差 | `probeLuma` | `refLuma` | RGB 通道偏差 `[R / G / B]` | 覆盖率 |
|---|---:|---|---:|---:|---:|---|---:|
| `thin-wall` | **21.9%** | `window_wall_below` | `+22.1%` | `1.3122` | `1.0746` | `[+21.6% / +22.3% / +22.1%]` | `1.00` |
| | | `corner` | `+25.1%` | `1.2835` | `1.0260` | `[+24.2% / +25.3% / +26.6%]` | `1.00` |
| | | `floor_in_shade` | `+27.1%` | `1.1674` | `0.9184` | `[+26.1% / +27.3% / +28.8%]` | `1.00` |
| | | `ceiling` | `+17.6%` | `1.5816` | `1.3450` | `[+17.0% / +17.8% / +17.8%]` | `1.00` |
| `thin-wall@level1` | **21.0%** | `window_wall_below` | `+24.4%` | `1.4146` | `1.1369` | `[+23.9% / +24.6% / +24.6%]` | `1.00` |
| | | `corner` | `+26.3%` | `1.3020` | `1.0306` | `[+25.3% / +26.5% / +28.2%]` | `1.00` |
| | | `floor_in_shade` | `+28.6%` | `1.1839` | `0.9205` | `[+28.6% / +28.8% / +27.0%]` | `1.00` |
| | | `ceiling` | `+10.8%` | `1.9144` | `1.7277` | `[+10.4% / +11.0% / +10.6%]` | `1.00` |
| `thin-wall@level2` | **8.1%** | `inside_through_window` | `+50.5%` | `1.9999` | `1.3287` | `[+48.2% / +51.0% / +53.6%]` | `1.00` |
| | | `outside_wall` | `-1.4%` | `7.4222` | `7.5280` | `[-1.6% / -1.4% / -1.1%]` | `1.00` |
| `cornell` | **12.7%** | `floor_by_red_wall` | `+12.5%` | `1.4829` | `1.3178` | `[+2.3% / +22.1% / +22.1%]` | `1.00` |
| | | `cube_face_to_red_wall` | `+16.6%` | `1.7858` | `1.5314` | `[+11.7% / +22.8% / +23.2%]` | `1.00` |
| | | `ball` | `-8.1%` | `2.1824` | `2.3747` | `[-6.8% / -8.5% / -8.1%]` | `1.00` |
| `backlit-room` | **8.5%** | `floor_in_shade` | `-0.3%` | `1.4983` | `1.5032` | `[-0.9% / -0.3% / +0.5%]` | `1.00` |
| | | `far_wall` | `+1.7%` | `1.7341` | `1.7044` | `[+2.0% / +1.7% / +1.5%]` | `1.00` |
| | | `sofa_face_to_lit_wall` | `+4.3%` | `1.9080` | `1.8295` | `[+4.2% / +4.3% / +4.5%]` | `1.00` |
| | | `table_face_to_lit_wall` | `+5.3%` | `2.3488` | `2.2310` | `[+5.1% / +5.3% / +5.4%]` | `1.00` |
| `physical-noon` | **5.7%** | `wall` | `-0.6%` | `0.9519` | `0.9573` | `[-0.6% / -0.6% / -0.4%]` | `1.00` |
| | | `white_box_front` | `-2.3%` | `1.1076` | `1.1334` | `[-3.2% / -2.2% / -0.6%]` | `1.00` |
| | | `crate_front` | `+2.9%` | `1.0890` | `1.0581` | `[+1.7% / +3.2% / +4.0%]` | `1.00` |
| | | `ground_in_front` | `+3.6%` | `0.3802` | `0.3670` | `[+4.8% / +3.6% / +2.0%]` | `1.00` |
| `color-bleed-detail` | **10.1%** | `floor_red_bleed` | `+1.6%` | `1.3922` | `1.3702` | `[+1.9% / +1.3% / +2.1%]` | `1.00` |
| | | `white_cube_red_face` | `-1.8%` | `1.6225` | `1.6522` | `[-1.4% / -2.0% / -1.8%]` | `1.00` |
| | | `checkerboard_edges` | `-2.9%` | `1.2023` | `1.2379` | `[-3.1% / -2.7% / -3.4%]` | `1.00` |
| | | `medium_rough_metal` | `-4.2%` | `1.1874` | `1.2391` | `[-4.9% / -3.8% / -5.3%]` | `1.00` |
| | | `mirror_bounce` | `+3.0%` | `1.2602` | `1.2239` | `[+3.2% / +2.9% / +3.0%]` | `1.00` |
| `heldout-corridor`（未参与调参） | **29.1%** | `shaded_near_wall` | `-5.5%` | `0.2432` | `0.2573` | `[-1.4% / -10.5% / -7.9%]` | `1.00` |
| | | `shaded_floor` | `+4.1%` | `1.2070` | `1.1596` | `[+3.1% / +4.4% / +19.2%]` | `1.00` |
| | | `lit_bounce_wall` | `-6.1%` | `0.3413` | `0.3637` | `[+1.6% / -11.2% / -22.0%]` | `1.00` |
| | | `ceiling_seam` | `+36.4%` | `1.3832` | `1.0141` | `[+32.6% / +38.3% / +43.6%]` | `1.00` |

### 3.3 S2 3 跳横向口径基线（`bounces = 3, terminal = 'probes'`）

| 视图 | 全图 `meanDiff` | 区域误差 |
|---|---:|---|
| `thin-wall` | `9.1%` | `window_wall_below +6.0%`, `corner +1.6%`, `floor_in_shade +3.7%`, `ceiling +0.3%` |
| `thin-wall@level1` | `9.3%` | `window_wall_below +9.0%`, `corner +1.7%`, `floor_in_shade +8.9%`, `ceiling +1.7%` |
| `thin-wall@level2` | `4.6%` | `inside_through_window +13.6%`, `outside_wall -1.4%` |
| `cornell` | `13.0%` | `floor_by_red_wall +13.2%`, `cube_face_to_red_wall +16.8%`, `ball -7.9%` |
| `physical-noon` | `5.7%` | `wall -0.6%`, `white_box_front -2.1%`, `crate_front +2.9%`, `ground_in_front +3.6%` |

---

## 4. Metal 2× 交互视口帧时、纹理与 S2 回归基线

| 场景（`1600×1000 @ 2×`） | 冷编译 (ms) | Cold `p50 / p95` (ms) | Warm `p50 / p95` (ms) | `max_fragment_textures` |
|---|---:|---:|---:|---:|
| `thin-wall` | `695` | `16.4 / 73.1` | **`16.4 / 33.6`** | `16 / 16` |
| `cornell` | `117` | `8.4 / 58.1` | **`16.6 / 67.9`** | `16 / 16` |
| `color-bleed-detail` | `140` | `8.4 / 58.4` | **`18.0 / 117.1`** | `16 / 16` |
| 全屏粗糙 miss（`r=0.75, m=0.4`，`probeDrawn = true`）`on` vs `off` | `4403` vs `4296`（含首帧探针编译预热） | `17.0 / 25.8` vs `16.7 / 25.9` | **`16.7 / 25.2`** vs `16.7 / 25.3` | `16 / 16` |

- **AC-S2-1 转视角一致性（`backlit-room`）**：`100° / 45° = 1.001`，`30°–120°` 单点比值区间 **`0.980 – 1.028`**。
- **AC-S2-3 编辑收敛（单调帧计数，含 Q2 移动清年龄断言更新）**：`cube dragged` `0` 帧（`finalData = 24 >= 12`，`52/52` 停稳，最大抖动 `0.40%`）、`spot off` `38` 帧 / 变化量 `4` 帧（优于 S2 基线 `42` 帧，`leastData = 19 >= 12`，最大抖动 `0.15%`）、`sun lowered` `2` 帧（`leastData = 24 >= 12`，最大抖动 `0.16%`），全项 **PASS**。
- **`__probeSmoke` 体积冒烟**：`stationaryMinAge = 64`、`ages = [61, 64]`（`relocationUpdates = 8`）、`block = 64/64 off`，**PASS**。
- **隐藏标签页双次导出**：`thin-wall` 与 `cornell` 在 `visibilityState === 'hidden'` 下双次导出 SHA-256 完全一致，`maxChDiff = 0`。

---

## 5. 归档对比截图索引

截图统一存放在 `discovery/research/screenshots/`：

- 止漏前后对比：`thin-wall-step0-lit.png` vs `thin-wall-locked-lit.png`；`dark-room-step0-lit.png` vs `dark-room-locked-lit.png`；`cornell-locked-lit.png`；`heldout-corridor-locked-lit.png`
- Step 9 短半径 AO 对照：`step9-thin-wall-ao-off.png` vs `step9-thin-wall-ao-on.png`；`step9-cornell-ao-off.png` vs `step9-cornell-ao-on.png`
- AC-Q2-4 粗糙反射守恒与去蓝：`glossy-white-off.png` vs `glossy-white-on.png`；`glossy-indoor-off.png` vs `glossy-indoor-on.png`（含 `0.3–0.8` 粗糙度渐变带与右侧窗外真实天空镜面）；`glossy-glass-transparent.png`
- 草稿 Issue 复测与 WebGL2：`draft-mirror-grazing-lit.png`、`draft-mirror-grazing-object.png`、`draft-box-room-mirror.png`、`webgl2-viewport-thin-wall.png`、`webgl2-export-cornell.png`
