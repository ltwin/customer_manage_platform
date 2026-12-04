# Q1 视口方案 B+ 实机锁定、U2 导出反射锁定与透明 RCAS 验证报告

> 采集日期：2026-12-03（Apple M4 Pro `Mac16,8`，`darwin 26.5`，Chromium `145.0.7632.6`，WebGPU + Metal）。
> 对应 Q1 Tasks 4.2 & 5.2（`Q1-U1`、`Q1-U2`、`AC-Q1-2`、`AC-Q1-4`）。改前基线见 [`q1-baseline.md`](q1-baseline.md)；全部改后截图与原始 JSON 存于 [`after/`](after/)。

---

## 1. 视口清晰度与帧时门控（`Q1-U1`：方案 B → 方案 B+ 实机对比与最终锁定）

### 1.1 演进过程与逐 Pass 消融归因

1. **第一轮方案 B（`TemporalReprojectNode` & `RecurrentDenoiseNode` 仍跑原生 2× `2496×1288`）**：
   - 2× 视口清晰度与红线全部通过（`color-bleed-detail` `lap_rms +59.8%`，离散切镜零残影，奇数 resize 正常），但全封闭室内场景暖态帧时显著退化（`cornell` `8.4 → 33.3 ms`、`color-bleed-detail` `15.8 → 41.6 ms`、`area-studio` `15.9 → 33.5 ms`）。
   - 全封闭室内 Metal GPU 逐 Pass 消融实测（总耗时 `29.6 ms` vs `dpr=1` `8.5–10.6 ms`）：
     - **`RecurrentDenoiseNode` (`specDenoised`) @ `2496×1288` = `13.9 ms`**（占整帧 47%，在 3.21M 像素上对 `1248×644` 的 SSR 信号做 4× 冗余 8-tap à-trous 降噪）；
     - **`TemporalReprojectNode` (`specReprojected`) @ `2496×1288` = `2.1–3.7 ms`**（两者合并 **`17.6 ms` = 59.5%**）；
     - 其余全部原生 2× 方案 B 管线（`prepass 2×` + `lit 2×` `3.8 ms` + `SSGI/aoBaked 1×` `8.2 ms` + `SSR 1×` `2.7 ms` + `probeLight/SSS/seen/overlay` + `SharpTRAANode 2×` + `SafeSharpenNode 2×` `<0.5 ms`）合计仅 **`12.0 ms`**。
2. **方案 B+（已锁定）**：
   - 按严苛 `// fork:` 块分叉 `TemporalReprojectNode.js` 与 `RecurrentDenoiseNode.js`（`unfork` 单测逐字节还原上游 `three@0.186.1`），新增 `resolutionScale = effectPixelRatio / pixelRatio`（2× 屏为 `0.5` = 1× CSS `1248×644`），用独立原生 DPR `_prevDepthRenderTarget` 与中心对齐 `texelFromResolve` 保障 WebGPU/WebGL2 `copyTextureToTexture` 及奇数尺寸坐标一致，并以零新增纹理绑定的 2×2 深度加权双边上采样 `upsampleLowResBilateral` 回填原生 2× `composite`。
   - 保留全部原生 2× 几何/贴图清晰度与零 `mipBias` 跨通道污染，无需构建高侵入的方案 A (`TAAUNode`)。

### 1.2 方案 B+ vs 方案 B vs 改前 1× 基线：冷/暖 2× 运动帧时与清晰度总表

运行 `SCENE_E2E_ONLY="q1-viewport-sharpness"`（全 6 场景，完整数据见 [`after/q1-viewport-sharpness.json`](after/q1-viewport-sharpness.json)）：

| 场景 | 改前 1× 暖 3s `p50 / p95 / mean` | 方案 B 2× 暖 3s `p50 / p95 / mean` | **方案 B+ 2× 暖 3s `p50 / p95 / mean`** | 方案 B+ 冷 1s `p50 / p95 / mean`（vs 改前冷 `p50 / mean`） | 2× 视口 `lap_rms` 改前 → 方案 B+ |
|---|---:|---:|---:|---:|---:|
| `color-bleed-detail` | `15.8 / 24.9 / 17.9 ms` | `41.6 / 75.1 / 51.4 ms` | **`17.9 / 34.6 / 26.1 ms`**（较 B 快 **2.3×**） | `18.3 / 640.4 / 57.8 ms`（快于改前 `25.1 / 90.6`） | `9.74 → 15.37` (**`+57.8%`**) |
| `cornell` | `8.4 / 17.3 / 13.7 ms` | `33.3 / 74.2 / 53.2 ms` | **`16.3 / 25.3 / 18.0 ms`**（较 B 快 **3.0×**） | `8.7 / 59.5 / 27.4 ms`（持平改前 `8.4 / 25.8`） | `9.79 → 10.39` (`+6.1%`) |
| `area-studio` | `15.9 / 25.9 / 25.5 ms` | `33.5 / 74.6 / 56.5 ms` | **`17.0 / 48.4 / 33.1 ms`**（较 B 快 **2.0×**） | `9.0 / 50.1 / 17.7 ms`（持平改前 `8.4 / 14.1`） | `11.04 → 15.10` (**`+36.8%`**) |
| `mirror-board` | `8.4 / 17.4 / 14.9 ms` | `8.8 / 25.9 / 20.8 ms` | **`9.5 / 17.9 / 15.2 ms`**（与 1× 基线持平） | `9.6 / 274.9 / 60.2 ms`（vs `8.5 / 47.5`） | `9.41 → 10.47` (`+11.3%`) |
| `grounded-objects` | `16.2 / 17.7 / 18.6 ms` | `8.7 / 34.0 / 21.9 ms` | **`17.9 / 49.2 / 28.5 ms`** | `8.6 / 76.7 / 37.2 ms`（快于改前 `25.0 / 60.8`） | `9.35 → 9.74` (`+4.2%`) |
| `hard-surface-closeup`（3 盏 `cubePCSS`） | `16.7 / 41.7 / 31.7 ms` | `41.8 / 67.1 / 52.1 ms` | **`34.7 / 58.3 / 54.0 ms`**（较 B 省 7–9 ms） | `16.7 / 50.0 / 24.4 ms`（vs `8.4 / 19.9`） | `9.70 → 10.93` (`+12.7%`) |

### 1.3 方案 B+ 全部视口红线验收（PASS）

- **原生 2× 物理缓冲**：6 场景均锁定 `2496 × 1288`（CSS `1248 × 644`, `dpr = 2`）。
- **奇数非方形 resize（`1117 × 743 @ 2x`）**：画布物理缓冲准确更新为 `1674 × 774`（CSS `837 × 387`），连续 orbit 稳定，零 WebGPU 校验错误。
- **离散同参数机位切换零残影**：`cam_red → cam_blue`（相同 35mm / 36×24 / 3:2 镜头）切镜后第 2 帧即得纯净蓝色（`immediateBlue`: `113.8 / 159.9 / 236.0` vs `settledBlue`: `113.9 / 160.0 / 236.3`，`ΔRGB < 0.3`）。
- **Metal 16 纹理红线**：`q1-viewport-sharpness` 与 `q1-transparent-rcas` 均实测 `max_fragment_textures = 16 <= 16`，0 错误。
- **决策锁定**：**正式锁定方案 B+ 作为 Q1-U1 最终视口清晰度与抗锯齿方案**（不建方案 A 原型）。

---

## 2. 导出反射历史协议与 RCAS 锁定（`Q1-U2`，Task 4.2）

### 2.1 三模式 + 轻度 RCAS 实机对比（`color-bleed-detail`，精确 `gi-regions.json` `[x0, y0, x1, y1]` ROI）

原始数据见 [`after/q1-u2-exact-roi.json`](after/q1-u2-exact-roi.json) 与 [`after/q1-u2-export-compare.json`](after/q1-u2-export-compare.json)。注：实测发现未烘焙的 inline `spatial-high-rough` `DenoiseNode` 会使 `aerial` 超过 Metal 16 纹理上限导致全黑；已将 `spatialSpec` 烘焙进 `own(textureOf(spatialSpec.node))` 修复至 `<= 16` 后完成三模式完整对比。

| 模式 | 64f `medium_rough_metal` (`mean / grad / hf`) | 64f `mirror_bounce` (`mean / grad / hf`) | 64f `checkerboard_edges` (`grad / lap`) | 64f `floor_red_bleed` (`hf`) | 16f `medium_rough_metal` (`hf`) | 16f `mirror_bounce` (`hf`) | 64f 耗时 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **改前基线（TRAA + `specDenoised`）** | `149.5 / 1.27 / 1.71` | `83.8 / 1.06 / 2.84` | `3.02 / 45.68` | `2.38` | — | — | `10.7 s` |
| **`raw-history`（`warmup=2`，RCAS 关，已锁定）** | **`150.0 / 2.45 / 2.85`** | **`85.2 / 1.80 / 2.96`** | **`3.30 / 30.35`** | **`1.48`** | `8.79` | `8.32` | `10.4–13.1 s` |
| `spatial-high-rough`（`warmup=2`，烘焙 RTT） | `150.0 / 1.80 / 2.26` | `85.2 / 1.29 / 2.42` | `2.99 / 31.03` | `1.46` | `6.07` | `5.40` | `8.1–11.5 s` |
| `raw-no-bounce`（`warmup=0`，无多反弹） | `141.7 (-8.3) / 3.12 / 3.98` | `82.6 (-2.6) / 2.17 / 3.90` | `3.29 / 30.35` | `1.48` | `12.81` | `11.81` | `8.4–10.7 s` |
| `raw-history` + 轻度 RCAS (`2.5` stops) | `149.9 / 2.69 / 3.23` | `85.1 / 1.96 / 3.30` | `3.43 / 31.32` | `1.59` | — | — | `12.5 s` |

- **1px 镜边亮线与正反馈符号验证**（双角度镜面 + `worldDistance > 2.2 m` + 开放天空 `1e4` miss）：`raw-history` 下 `right_mirror` 亮线反射锐度 `lap_rms = 16.19`（vs `raw-no-bounce` `13.55`），亮像素占比 `1.05%` 严格一致，零负值黑块、零 NaN 炸点。
- **U2 锁定结论**：
  1. **锁定默认反射策略为 `raw-history`（`exportWarmupFrames = 2`，`RAW_HISTORY_DECAY_ALPHA = 0.1`）**：64 帧 2K 导出 `medium_rough_metal` 梯度 `+93%`、`mirror_bounce` `+70%`、`checkerboard_edges` `+9.3%` 且平坦区噪点降 `-38%`，显著优于 `raw-no-bounce`（金属暗 `-8.3`、噪点增 `+40–46%`）并保持 64 帧最高反射锐度。
  2. **锁定导出端 RCAS 默认关闭（`exportSharpen = null`）**：64 帧真 SSAA 已极度锐利，额外叠 `2.5` stops RCAS 会抬高底噪 `+7–13%`。

### 2.2 全部 6 场景改后 2K WebGPU GI `lit` 导出与改前基线对照

| 场景 | 整图亮度 改前 → 改后 (`Δ`) | 关键变化摘要 | 改后 2K 导出图 |
|---|---:|---|---|
| `grounded-objects` | `166.8 → 166.7` (`-0.1`) | 全部 4 ROI 均值 `Δ <= 0.2`，`cylinder/sphere_contact` 平坦噪声降 `-37%` | [`after/grounded-objects-shot-webgpu-lit.png`](after/grounded-objects-shot-webgpu-lit.png) |
| `hard-surface-closeup` | `141.0 → 141.0` (`0.0`) | `#27` `cubePCSS` 校准：掠射条纹消除，`small_gap_contact` `72.3 → 72.7` 保暗无悬浮 | [`after/hard-surface-closeup-shot-webgpu-lit.png`](after/hard-surface-closeup-shot-webgpu-lit.png) |
| `color-bleed-detail` | `168.5 → 168.6` (`+0.1`) | `medium_rough_metal` 梯度 `+93%`，`mirror_bounce` `+70%`，红墙渗色 `R-B 35.1 → 35.0` 保真 | [`after/color-bleed-detail-shot-webgpu-lit.png`](after/color-bleed-detail-shot-webgpu-lit.png) |
| `area-studio` | `114.7 → 114.6` (`-0.1`) | `#27` `sphere_grazing` 条纹降噪，`board_005_contact` `179.8 → 179.5` 保暗 | [`after/area-studio-shot-webgpu-lit.png`](after/area-studio-shot-webgpu-lit.png) |
| `mirror-board` | `139.4 → 139.9` (`+0.5`) | `mirror` `142.5 → 142.8`（`R-B +6.8`），`ball` `84.1 → 85.7`，`floor_near` `167.2 → 168.2` | [`after/mirror-board-shot-webgpu-lit.png`](after/mirror-board-shot-webgpu-lit.png) |
| `cornell` | `182.6 → 182.6` (`0.0`) | `cube_face_to_red_wall` `169.0 → 169.0`（`R-B +68.7`），`ball` 反射梯度 **`+109%`**（`0.96 → 2.01`） | [`after/cornell-shot-webgpu-lit.png`](after/cornell-shot-webgpu-lit.png) |

---

## 3. 开启 RCAS 的透明背景官方 E2E 实机验收（`AC-Q1-4` — 100% PASS）

运行 `SCENE_E2E_ONLY="q1-transparent-rcas"`（`18.5 s`，exit 0，完整数据见 [`after/q1-transparent-rcas.json`](after/q1-transparent-rcas.json)）：

| 测试项 | 尺寸 | 空天空 `maxA / maxRGB` | 全图 `a=0` `maxRGB` | 非有限像素 | 纯黑块 `maxRGB` | 纯白块 `minRGB` | 半透明边缘数 | 黑/白底复合异常镶边 | 结果 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| 实时编辑器 2× 透明视口（`q1-transparent-viewport-2x.png`） | `2560 × 1640` | `is-transparent` | — | `0` | — | — | — | Metal 纹理 `16 <= 16`，0 报错 | **PASS** |
| 交互态 2× 透明 `SceneRenderer`（RCAS `1.8` + 方案 B+ + `SharpTRAANode` 4D） | `1024 × 684` | **`0 / 0`** | **`0`** | **`0`** | `17` | `195` | `808` | **`0 / 0`** | **PASS** |
| 2K 透明 `lit` PNG 导出（RCAS `1.8`，玻璃 + 半透卡 + 纯黑/纯白 + 恒色斜柱） | `2048 × 1365` | **`0 / 0`** | **`0`** | **`0`** | `8` | `135` | `1056` | **`0 / 0`** | **PASS** |
| 1K 透明 DOF (`f/1.4`) PNG 导出（RCAS `1.8`） | `1024 × 683` | **`0 / 0`** | **`0`** | **`0`** | `8` | `135` | `12739` | **`0 / 0`** | **PASS** |
| 助手回看 `render_view`（同场景 `transparent_background: true`） | `1024 × 683` JPEG | 不透明天空 `skyMaxRGB = 169` | `minAlpha = 255` | `0` | — | — | — | 正确忽略透明开关 | **PASS** |

- 产物已存：[`after/q1-transparent-viewport-2x.png`](after/q1-transparent-viewport-2x.png)、[`after/q1-transparent-2k-lit.png`](after/q1-transparent-2k-lit.png)、[`after/q1-transparent-2k-on-black.png`](after/q1-transparent-2k-on-black.png)、[`after/q1-transparent-2k-on-white.png`](after/q1-transparent-2k-on-white.png)。

---

## 4. 最终候选复测补充（含 `B3_unified_env` + Issue 1/2 + Codex `high` 9 项修复）

> 复测日期：2026-12-04（同机 Apple M4 Pro `Mac16,8`，`darwin 26.5`，Chromium `145.0.7632.6`，单进程串行 Metal GPU 回归，产物已更新至 [`after/`](after/)）。

### 4.1 Run 1：`q1-transparent-rcas`（`AC-Q1-4` + `P1-6` 原始 HalfFloat GPU 读回 — PASS，`19.5 s`）

- 在既有 2× 透明编辑器视口（`vpMaxTex = 16 <= 16`）、2K 透明导出、1K DOF 透明导出、黑白底零异常镶边（`0 / 0`）与不透明 `render_view`（`minAlpha = 255`）全部复测通过的基础上，新增对 `SafeSharpenNode._renderTarget` 的原始 HalfFloat GPU 纹理读回（`renderer.readRenderTargetPixelsAsync`，`1024 × 684`，`Uint16Array` + `DataUtils.fromHalfFloat`）：
  - `nonFinite = 0`（零 NaN / ±Inf）
  - `zeroAlphaPixels = 574,111`，`badZeroAlpha = 0`；空天空角 `skyPixels = 23,452`，`skyNonZero = 0`（全部精确 `vec4(0)`）
  - `badAlphaRange = 0`，`badPremul = 0`，`minChannel = 0`，`maxAlpha = 1`，`maxPremulExcess = 0`（逐像素严格满足 `0 <= rgb <= alpha <= 1`）
  - 有效覆盖率：`opaquePixels = 124,058`，`semiTransPixels = 2,207`

### 4.2 Run 2：`q1-cube-pcss-calibration`（`AC-Q1-5` + `P2-3` 掠射条纹防回退断言 — PASS，`34.2 s`）

- 全部新增基线对照条纹抑制与接触阴影保暗断言在 `realtime_gi` 与 `workbench` 双管线通过（完整数据见 [`after/q1-cube-pcss-calibration.json`](after/q1-cube-pcss-calibration.json)）：
  - `hard-surface-closeup` [`realtime_gi`]：`drum_grazing` `fft_ratio 862.6 → 673.5`（`-21.9%`）、`bp_std 4.09 → 3.99`；`grazing_interior` `fft_ratio 35.3 → 21.6`（`-38.8%`）、`bp_std 0.27 → 0.23`；`small_gap_contact` `mean = 72.88`（`Δ+0.42 <= 10`）
  - `hard-surface-closeup` [`workbench`]：`drum_grazing` `fft_ratio 936.1 → 851.7`（`-9.0%`）、`bp_std 5.89 → 5.81`；`grazing_interior` `lap_rms 1.98 → 0.64`（`-67.7%`）、`bp_std 0.89 → 0.71`（`-20.2%`）；`small_gap_contact` `mean = 34.26`（`Δ-0.02 <= 10`）
  - `area-studio`：`board_005_contact` `mean = 179.52`（GI，`Δ-0.23 <= 10`）/ `168.39`（WB，`Δ0.00 <= 10`）

### 4.3 Run 3：`q1-viewport-sharpness` 全 6 场景最终配对复测（`AC-Q1-2` + `P1-5` — PASS，`82.5 s`）

完整数据见 [`after/q1-viewport-sharpness.json`](after/q1-viewport-sharpness.json)。全部 6 场景维持原生 2× `2496 × 1288`、Metal 片段纹理 `16 <= 16`、奇数非方形 resize `1674 × 774`（CSS `837 × 387`）稳定、同镜头参数离散切镜零残影（`immediateBlue 113.9/160.0/236.0` vs `settledBlue 114.0/160.0/236.2`）及 0 报错：

| 场景 | 改前 1× 暖 3s `p50 / p95 / mean` | 最终候选 2× 暖 3s `p50 / p95 / mean` | 最终候选 2× 冷 1s `p50 / p95 / mean` | 备注 |
|---|---:|---:|---:|---|
| `color-bleed-detail` | `15.8 / 24.9 / 17.9 ms` | `17.0 / 42.0 / 26.5 ms` | `16.4 / 670.8 / 92.3 ms` | 含 `B3_unified_env` 1× CSS 反射环境合流 |
| `cornell` | `8.4 / 17.3 / 13.7 ms` | `16.6 / 67.5 / 32.0 ms` | `8.8 / 109.2 / 36.6 ms` | — |
| `area-studio` | `15.9 / 25.9 / 25.5 ms` | `24.9 / 75.7 / 47.8 ms` | `8.9 / 83.5 / 21.7 ms` | — |
| `mirror-board` | `8.4 / 17.4 / 14.9 ms` | `24.1 / 33.8 / 28.3 ms` | `17.0 / 83.3 / 41.7 ms` | — |
| `grounded-objects` | `16.2 / 17.7 / 18.6 ms` | `25.4 / 42.6 / 37.0 ms` | `32.5 / 690.8 / 93.0 ms` | — |
| `hard-surface-closeup`（3 盏 `cubePCSS`） | `16.7 / 41.7 / 31.7 ms` | `49.2 / 82.4 / 59.8 ms` | `16.7 / 90.9 / 34.5 ms` | **Owner 已接受例外**：3 盏 `cubePCSS` 在原生 2× 下的开销留待 **Q4 光追阴影** 根本解决 |

### 4.4 Run 4：强制 WebGL2 兼容、`P2-2` 异步卸载与 `P1-1` 分数 DPR 实机验证（PASS）

- **SwiftShader WebGL2 官方 e2e**（`real-time GI on WebGL2: SwiftShader draws the box room’s lit without an error`）：**PASS**（`8.3 s`，`0` 报错）。
- **强制 WebGL2 与 WebGPU 实机交互 + 导出 + 卸载探针**：
  - `1.5×` 分数 DPR（`837 × 387 @ 1.5x → 1255 × 580`）下，`specInput`（HalfFloat RTT）、`SSRNode.SSR`、`TemporalReprojectNode.resolve` 与 `RecurrentDenoiseNode.output` 在 WebGL2 与 WebGPU 上均精确对齐 **`837 × 387`**（零 `Math.floor = 836` 1px 偏移），`TRAANode.resolve` 与 `SafeSharpenNode.output` 维持原生 `1255 × 580`。
  - `1.25×` 分数 DPR（`559 × 371 @ 1.25x → 698 × 463`）下，上述 4 个 1× CSS 效果 RT 在双后端均精确对齐 **`558 × 370`**，后处理维持原生 `698 × 463`；双后端交互帧 `meanLuma = 49.31` 一致，强制 WebGL2 `cornell` `render_view` 导出正常（`311,215 B`）。
  - 裸调 `await renderer.dispose()`（R3F 卸载路径）+ 重复调用 `gpu.dispose()` 在 WebGL2（async `WebGLBackend.dispose()`）与 WebGPU 双后端均干净释放 `gpuTestHooks.live`（`1 → 0 → 0`），无提前重复 `loseContext()` 与 WebGL/WebGPU 报错。
