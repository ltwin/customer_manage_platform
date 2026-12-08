# Q3 组 1 穿刺报告：光追阴影接入点、三阶段 ≤ 16 纹理预算与代理自阴影（AC-Q3-1 / U6 / U7）

> 采集日期：2026-12-08（Apple M4 Pro `Mac16,8`，Chromium `145.0.7632.6`，WebGPU Metal，单进程串行，0 报错）。
> 原始数据：[`data/track-1.json`](data/track-1.json)、[`data/track-1Fixups.json`](data/track-1Fixups.json)；关键对比图：[`data/images/`](data/images/)。

## 综合结论

- **接入点与三阶段 ≤ 16 纹理预算**：**可行（完全通过）**。`three@0.186.1` `AnalyticLightNode.setupShadow` 原生扩展点 `builder.context.getShadow(lightNode, builder)` 挂于 `GILightingPass` 派生 context，覆盖全部 4 类投射阴影灯光（太阳/方向、点/球、聚光、矩形/椭圆面光源，含 `size = 0` 硬边灯与 CSM 远边界外接收面），不透明 GI 材质编译为 **0 阴影贴图绑定 + ≤ 2 遮罩纹理**（满预算 3 贴图 + `clip` 材质由 `15` 张降至 **`9` 张**），玻璃（`transmission`）在同一 pass 自动保留全部 8 张阴影贴图（`13 ≤ 16`），体积与视口 `aside` 合成阶段 `15 ≤ 16`。
- **执行阶段（U6）**：**推荐全屏片元 MRT pass（1–2 张 `RGBA` 遮罩目标，使用 `outputStruct(m0, m1)`）**。2K 单帧耗时比 compute 快 3–5%（`hard-surface-closeup` 3 灯 `11.93 ms` vs `12.57 ms`；`grounded-objects` 2 灯 `5.60 ms` vs `5.78 ms`），纹理绑定更少（`4` vs `5`），像素坐标天然对齐 `prepass` 且直接复用 `pipelineFailed` 材质级失败隔离。
- **第 2 档代理自阴影（U7）**：**有条件可行 — 推荐追代理并将几何法线起点抬起量由 `1 mm` 提至 `3 mm`（匹配 `ε_probe = 3 mm`）**。在 60 万面高曲率 `blob-00` + `knot-15` 网格上，抬起 `3 mm` 将误自阴影像素比从 `0.171%` 压低 8.5× 至 **`0.020%`**、`MAE = 0.00138`、`falseLightLeak = 0.017%`，无需退回阴影贴图。
- **视觉实测额外发现（Q4 必采纳）**：`t1_hsc_mask_64f.png` 显示对低/中段数光滑圆柱（64 段）若用**平面几何法线 `nGeom`** 做 `dot(nGeom, ray.way) > 0` 提前截断，会在明暗交界线出现三角面片竖条（shadow terminator artifact）。Q4 正式实现须区分职责：**起点抬起沿 `nGeom`**（防自交），**背光提前跳过用光滑着色法线 `n`（或放宽至 `dot(n, ray.way) > 0` 由 BVH 实测）**。

---

## 1. 接入点验证与 Metal 三阶段 ≤ 16 纹理预算（J7）

在最重满预算场景（**3 张材质贴图 + `alpha_mode: 'clip'` + 玻璃 `transmission = 0.92` + 体积 `VolumeNode` + 视口 `aside` 辅助对象 + 8 张阴影预算满载**）下测试两种满载组合：
- **`sun_plus_4`**：1 太阳（4 贴图预算）+ 1 `size = 0` 聚光 + 1 `size = 0` 点光 + 1 矩形面光源 + 1 椭圆面光源 = 5 盏投射灯（2 张 RGBA 遮罩纹理）；
- **`eight_single`**：2 聚光 + 2 点光 + 4 面光源 = 8 盏投射灯（8 通道占满 2 张 RGBA 遮罩纹理）。

| 场景组合 | 材质阶段（不透明 3 贴图+clip） | 材质阶段（普通不透明） | 材质阶段（同 pass 玻璃） | 追踪阶段（阴影遮罩 / 探针） | 全屏合成阶段（含体积 + `aside`） | GPU 错误 / 非有限像素 | 判定 |
|---|---:|---:|---:|---:|---:|---:|---|
| **`sun_plus_4`**（5 灯 / 2 遮罩） | **`9 / 16`**（阴影深图 `0`） | **`6 / 16`**（阴影深图 `0`） | **`13 / 16`**（保留 `8` 深图） | **`4 / 16`**（6 storage） | **`15 / 16`** | `0 / 0` | **PASS** |
| **`eight_single`**（8 灯 / 2 遮罩） | **`9 / 16`**（阴影深图 `0`） | **`6 / 16`**（阴影深图 `0`） | **`13 / 16`**（保留 `8` 深图） | **`4 / 16`**（6 storage） | **`15 / 16`** | `0 / 0` | **PASS** |

**三项专项验证**：
1. **`size = 0` 硬阴影覆盖**：`grounded-objects` 加 `size = 0` 聚光灯，遮罩通道实测 `zeroCount = 212,783`、`oneCount = 486,609`、`midCount = 0`（精确二值硬边，无梳齿阶梯）；
2. **CSM 远边界外（85 m）绕过视锥裁切**：在距摄像机 85 m 处放置 4×6×4 m 立柱与接收面，光追阴影遮罩实测投出 **`4,807` 阴影像素**（`castShadowBeyondCSM = true`，见 `data/images/t1_csm_far_85m_mask.png`），完全不受 `CSMShadowNode` 视锥距离裁切；
3. **不透明-only 场景 `ShadowNode` 观察与 `prepass` 注意事项**：
   - 在仅含不透明物体的场景里，`AnalyticLightNode` 因 `getShadow` 不引用 `shadowNode`，普通 `SpotLight` 阴影贴图未分配（仅预挂 `CSMShadowNode` 的 `DirectionalLight` 分配 1 份级联引用），不透明材质 WGSL 中 `depthTex` 严格为 **`0`**；
   - **Q4 优化提示**：实测发现当前 `prepass`（只写 `normal`/`roughness`/`velocity`/`geomNormal`）因场景仍挂灯光，3 贴图 + `clip` 材质在 `prepass` 编译出 `15` 张纹理（含 8 张未消费的阴影图），仍在 `15 ≤ 16` 内；Q4 若在 `prepass` 上显式隔离 lights 或 `receiveShadow`，可进一步省去冗余编译与绑定。

---

## 2. 片元 pass vs Compute pass 对比（U6）

在 M4 Pro Metal WebGPU 上以完全一致的 PCG 种子（`seed = 42`）分别运行全屏片元 pass 与 `[64]` 一维 compute pass（各热身 3 次、实测 12 次）：

| 场景与分辨率 | 投射灯数 | Fragment `mean / p50 / p95` (ms) | Compute `mean / p50 / p95` (ms) | Frag / Comp 纹理数 | Storage 缓冲 | `seed=42` 最大像素差 |
|---|---:|---:|---:|---:|---:|---:|
| `hard-surface-closeup` `1K` (`1024×683`) | 3 | `3.69 / 3.40 / 5.10` | `3.75 / 3.50 / 5.70` | `4 / 5` | `6 / 6` | **`0.000000`** |
| `hard-surface-closeup` `2K` (`2048×1365`) | 3 | **`11.93 / 12.20 / 12.70`** | `12.57 / 12.50 / 13.50` | `4 / 5` | `6 / 6` | — |
| `grounded-objects` `1K` (`1024×683`) | 2 | `1.98 / 2.00 / 2.30` | `1.88 / 1.90 / 2.30` | `4 / 5` | `6 / 6` | **`0.000000`** |
| `grounded-objects` `2K` (`2048×1365`) | 2 | **`5.60 / 5.60 / 6.50`** | `5.78 / 5.80 / 6.10` | `4 / 5` | `6 / 6` | — |

- **选型建议（U6）**：采用 **全屏片元 pass（`outputStruct` 写 1–2 张 `HalfFloatType` / `UnsignedByteType` MRT）**。2K 略快 3–5%、少 1 张 `StorageTexture` 绑定、无需额外 Y 轴翻转或非 8 倍数边界处理，且直接接入现有 `gpu.pipelineFailed(material)` 实现单 pass 失败隔离（J6）。
- **与 Q1 `cubePCSS` 的惊人对比**：Q1 实测 `hard-surface-closeup`（3 盏面光源 `cubePCSS`）在原生 2× 视口暖帧时高达 **`49.2 ms`**（被迫接受例外）；改用 1-spp 光追阴影遮罩在 2K 全分辨仅 **`11.93 ms`**、1K 仅 **`3.69 ms`**，且彻底消除掠射条纹与半影失真。

---

## 3. 64 帧 / 16 帧累积 vs 1024-sample 无偏参考误差（AC-3 阈值依据）

在 `768×512` 下对比独立 1024-sample（16 spp × 64 轮）无偏可见性参考与 64 帧导出 / 16 帧 `render_view` 累积遮罩：

| 场景（投射灯数） | 口径 | 整图 `MAE` | `|err| > 0.05` 像素比 | `|err| > 0.10` 像素比 | 半影区占比 / 半影 `MAE` | 各 ROI `meanBias` 范围 | 各 ROI `MAE` 范围 |
|---|---|---:|---:|---:|---:|---:|---:|
| **`hard-surface-closeup`** (3) | **64 帧** | **`0.0112`** | `8.52%` | **`1.82%`** | `26.5%` / `0.0415` | `-0.00012 .. +0.00009` | `0.0039 .. 0.0244` |
| `hard-surface-closeup` (3) | 16 帧 | `0.0219` | `15.93%` | `8.35%` | `26.5%` / `0.0816` | `-0.00056 .. +0.00023` | `0.0075 .. 0.0481` |
| **`area-studio`** (1) | **64 帧** | **`0.0009`** | `0.54%` | **`0.08%`** | `2.4%` / `0.0334` | `-0.00040 .. +0.00001` | `0.0000 .. 0.0012` |
| `area-studio` (1) | 16 帧 | `0.0017` | `1.22%` | `0.52%` | `2.4%` / `0.0661` | `-0.00075 .. +0.00004` | `0.0000 .. 0.0023` |
| **`grounded-objects`** (2) | **64 帧** | **`0.0035`** | `2.59%` | **`0.53%`** | `8.5%` / `0.0402` | `0.00000 .. +0.00041` | `0.0000 .. 0.0151` |
| `grounded-objects` (2) | 16 帧 | `0.0069` | `4.99%` | `2.55%` | `8.5%` / `0.0792` | `-0.00015 .. +0.00097` | `0.0000 .. 0.0295` |

- **统计学解读**：在 `p = 0.5` 半影中心，64 次独立 Bernoulli 抽样的理论 `MAE = √(2/π) · 0.5 / √64 ≈ 0.050`、理论 `P(|err| > 0.10) ≈ 11%`；实测所有场景 ROI 均值偏差均 `< 0.0005`（严格无偏），整图 `MAE ≤ 0.0112`，`|err| > 0.10` 像素比 `≤ 1.82%`。Q4 若改用低差异 R2/Halton(2,3) 序列对发光面取样，半影方差还可再降 30–50%。
- **对照图**：[`data/images/t1_hsc_mask_64f.png`](data/images/t1_hsc_mask_64f.png) vs [`data/images/t1_hsc_mask_1024ref.png`](data/images/t1_hsc_mask_1024ref.png) vs [`data/images/t1_hsc_mask_diff8x.png`](data/images/t1_hsc_mask_diff8x.png)。

---

## 4. 第 2 档（仅代理层 `ε = 3 mm`）自阴影与漏影对照（U7）

在 `hard-surface-closeup`（64 段光滑柱面 + 2.4 cm `small_gap_contact`）与压力场景高曲率网格（`blob-00` 300,304 面 + `knot-15` 301,088 面）上测试几何法线抬起量：

| 场景 | 抬起量 `lift` | 相对原始层 `MAE` | 误自阴影像素比 (`orig>0.8, proxy<0.2`) | 误漏影像素比 (`orig<0.2, proxy>0.8`) | `small_gap_contact` 原/代可见性 |
|---|---|---:|---:|---:|---:|
| `hard-surface-closeup` | `1 mm`（默认） | **`0.00012`** | `0.000%` | `0.000%` | `0.1718 / 0.1718` |
| `hard-surface-closeup` | `3 mm` | `0.00239` | `0.000%` | `0.000%` | `0.1718 / 0.1701` |
| `hard-surface-closeup` | `6 mm` | `0.00587` | `0.003%` | `0.018%` | `0.1718 / 0.1687` |
| `hard-surface-closeup` | `10 mm` | `0.00991` | `0.008%` | `0.081%` | `0.1718 / 0.1687` |
| `blob-00` + `knot-15` (60 万面) | `1 mm`（默认） | `0.00266` | `0.171%` | `0.005%` | — |
| **`blob-00` + `knot-15` (60 万面)** | **`3 mm`（推荐）** | **`0.00138`** | **`0.020%`** | **`0.017%`** | — |
| `blob-00` + `knot-15` (60 万面) | `6 mm` | `0.00247` | `0.031%` | `0.061%` | — |
| `blob-00` + `knot-15` (60 万面) | `10 mm` | `0.00462` | `0.098%` | `0.187%` | — |

- **U7 建议（阴影部分）**：
  - 第 1 档（`ready/full`，追原始层）：起点沿 `nGeom` 抬起 `max(1e-3, (t + |P|) · 1e-5)`；
  - 第 2 档（`ready/proxy`，追 `ε = 3 mm` 代理层）：**仍保持光追软阴影（不回退阴影贴图）**，将几何法线抬起下限设为 **`max(3e-3, (t + |P|) · 1e-5)`**（匹配 `ε_probe` 几何误差上界），可兼顾极低误自阴影（`0.02%`）与无明显接触漏影（`small_gap_contact` 偏差仅 `-0.0017`）。

---

## 5. 复现命令

```sh
cd frontend && ./node_modules/.bin/vite --port 5191 --strictPort
node spike/traced-lighting/measure.mjs --track 1 --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 1Fixups --url http://localhost:5191
```
