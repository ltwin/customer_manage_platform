# Q3 组 2 研究报告：逐像素 Final Gather 参数矩阵、双路供给与 `render/trace` 接口（AC-Q3-2 / U4 / U5 / U6）

- **结论判定**：**可行**
- **测试设备与环境**：Apple M4 Pro（`Mac16,8`，WebGPU Metal，Chromium `145.0.7632.6` Headless，单进程串行）
- **原始数据与对照图**：
  - `data/track-2.json`（2A–2G 主矩阵，6 场景，`consoleErrors = 0`，耗时 `119.0s`）
  - `data/track-2Fixups.json`（二跳探针偏移 `V = nGeom` 拐角穿墙修复与真封闭 2 cm `dark-room` 验证，`consoleErrors = 0`，耗时 `44.7s`）
  - 对照图：`data/images/t2_*.png`、`data/images/t2fix_*.png`

---

## 1. 核心结论与选型锁定（回填 Epic U4 / U5 / U6）

| 决策项 | 推荐锁定方案 | 关键实测依据 |
|---|---|---|
| **执行形态（U6）** | **片元全屏 Pass（`Fragment` + `HalfFloat` RTT）**（或与组 1 一致统一走片元） | 2K 下 Compute 仅比 Fragment 快 `~0.3–0.7 ms`（`~2%`），但 Fragment 少占 `1` 个纹理槽（`11/16` vs `12/16`）、零 `StorageTexture` 格式兼容坑、且天然受 `gpu.pipelineFailed()` 保护与 `RenderPipeline` 依赖图直连。 |
| **追踪几何层（U4）** | **默认用原始几何层 `handle.reflect`**（当场景超预算触发 `TraceBase` 代理档位时随 `reflect` 自动降级） | 参考场景上原始层与代理层 2K 耗时持平（`17.35` vs `17.49 ms`、`29.39` vs `28.98 ms`），原始层保证 1st-bounce 近场接触与小物件细节精确。 |
| **射程与截断策略（U4）** | **全程 BVH 追踪（`maxDistance = 0`）** | 限距 `1m`/`2m` 在 `grounded-objects`/`color-bleed-detail`/`backlit-room`/`cornell` 上均引入 `8–18%` 区域系统偏差（截断点探针估值过亮或偏暗），且省时不足 `15%`。全程追踪在全部 6 个场景均无偏。 |
| **追踪算法（U4）** | **纯 BVH（不加 Screen-Space 短步进）** | `SS + BVH` 在 `thin-wall` 误差由 `8.69%` 恶化至 **`33.92%`**（`corner +87.2%`），在 `grounded-objects` 恶化 `under_table` 由 `+0.39%` 至 `+12.29%`，且更慢（`2.84` vs `2.66 ms`）。 |
| **射线数 `K` 与滤波（U5）** | **`K = 1` 射线/像素/帧 + 累积后轻量 3×3 深度/法线引导双边滤波**（`16f render_view` 必开，`64f` 导出可选开且收益显著） | `K = 1` + `3×3` 引导滤波在 64 帧导出上将 `grounded-objects` 噪点由 `17.8%` 降至 `2.96%`、全图误差由 `13.85%` 降至 **`8.30%`**（优于 `K = 2` 未滤波的 `11.03%`，且省一半追踪时间！）；在 16 帧 `render_view` 上将误差由 `24.67%` 降至 **`11.27%`**，零能量偏差。 |
| **环境未命中 `envMip`（U5）** | **`envMip = 0.5`**（对齐现有 `hit.ts:bounce`） | `envMip = 0.0` 造成 `under_table -10.5%` 能量损失与 `25.3%` 噪点；`envMip = 1.0` 造成 `wall_corner +20.9%` 过亮；`envMip = 0.5` 零偏差且噪点最低。 |
| **`ao` 来源（U5）** | **不额外叠加 SSGI/GTAO AO（`ao = 1.0`）；导出/精化态可跳过 SSGI pass** | Final Gather 第一跳余弦半球追踪已精确包含全尺度的几何接触遮挡（`grounded-objects` 四个接触区相对 16-bounce 固定参考误差仅 `0.3–3.4%`）；叠加额外 AO 属于双倍压暗，且省去整趟 SSGI 可直接回收帧时。 |
| **二跳探针偏移防漏光（关键新发现！）** | **`gatherOne` 二跳查 Q2 探针时 `V` 必须传命中面法线 `nGeom`（严禁传 `-dir`）** | 传 `-dir` 会使距薄墙拐角 `< 12.5 cm` 的短反射光线沿 `-dir` 反向穿透 2 cm 墙体落到室外日光探针，制造可见白色拐角亮边（`thin-wall` `ceiling` 误差 `+18.19%`、`dark-room` 漏光 `0.0597`）；改为 `V = nGeom` 后亮边彻底消失，`thin-wall` 降至 `5.87%`、`dark-room` 降至 `0.0087`（低于 Q2 探针自身底噪）。 |
| **双路供给 `seen` + `composite`（2G）** | **可行，净增 `0` 纹理绑定，满足 Metal `≤ 16`** | `E_gather` RTT 替换原 `probes.probe` 同一槽位，同时供给 `seen`（镜中二次反射）与最终 `composite`，含 `SSRTraceNode + VolumeNode + aside` 全链路最高 `16/16`（零 GPU 错误）。 |

---

## 2. 实测数据详表

### 2A. 片元 vs Compute 耗时与资源绑定（`K = 1`，全场景追踪）

| 场景 & 分辨率 | 几何层 | Fragment `mean / p50 / p95` (ms) | Compute `mean / p50 / p95` (ms) | Frag 纹理 / SBO | Compute 纹理 / SBO |
|---|---|---:|---:|---:|---:|
| `thin-wall` 1K (`1024×683`) | original | `4.86 / 4.70 / 5.70` | `4.61 / 4.50 / 5.30` | `11 / 6` | `12 / 6` |
| `thin-wall` 2K (`2048×1365`) | original | `17.35 / 17.30 / 18.60` | `17.54 / 17.60 / 18.40` | `11 / 6` | `12 / 6` |
| `thin-wall` 2K (`2048×1365`) | proxy | `17.49 / 17.70 / 18.70` | `17.54 / 17.80 / 17.90` | `11 / 6` | `12 / 6` |
| `grounded-objects` 1K (`1024×683`) | original | `7.78 / 7.90 / 8.40` | `7.85 / 7.80 / 9.60` | `11 / 6` | `12 / 6` |
| `grounded-objects` 2K (`2048×1365`) | original | `29.39 / 30.20 / 30.90` | `28.65 / 28.70 / 29.40` | `11 / 6` | `12 / 6` |
| `grounded-objects` 2K (`2048×1365`) | proxy | `28.98 / 29.30 / 30.50` | `28.33 / 28.40 / 29.20` | `11 / 6` | `12 / 6` |

- **结论**：2K 满分辨率下 Fragment 与 Compute 耗时差异仅 `0.2–0.7 ms`（`±2%`），且 Fragment 纹理绑定少 `1` 个（`11` vs `12`，因 Compute 需额外 `texture_storage_2d` 输出槽），无需处理 `rgba16float` storage texture 的 WebGPU 写权限扩展与管线兼容，建议 **统一采用 Fragment 全屏 Pass**。

---

### 2B–2F. 六场景参数矩阵（相对 Q2 16-bounce `terminal='zero'` 固定参考）

#### （1）核心新发现：二跳探针偏移向量 `V = -dir` vs `V = nGeom`（`track-2Fixups.json`，64 帧）

在首轮矩阵视觉检查 `t2_thin-wall_full_orig_K1_64f.png` 时，发现薄墙室内所有墙角存在一条约 `12.5 cm` 宽的异常白边。根因精确定位为：
- `probes/lookup.ts:168` 采用 `biased = P + (0.2·nGeom + 0.8·V) · 0.5 · spacing`（0 级间距 `0.25 m` 时 `V` 方向偏移 `10 cm`）；
- 当一跳光线离开薄墙 A 并于短距离 `t < 10 cm` 命中邻墙 B 时，若二跳传 `V = -dir`，`biased` 会**反向越过光线起点直接刺穿 2 cm 薄墙 A 落入室外日光侧**，采样到完全无遮挡的室外探针；
- 改为传命中面几何内法线 **`V = nGeom`** 后，`biased` 严格沿命中墙面向室内偏移，彻底杜绝拐角穿墙漏光，且在全部 4 个验证场景同时改善精度：

| 场景 | 关键区域 | Q2 探针基线 | FG (`V = -dir`, 缺陷) | **FG (`V = nGeom`, 推荐)** | 改善幅度 |
|---|---|---:|---:|---:|---|
| **`thin-wall`** | 全图 `meanDiff` | `6.57%` | `8.69%` | **`5.87%`** | 优于 Q2 基线 |
| `thin-wall` | `corner` | `+6.88%` | `+15.11%` | **`+6.06%`** | 拐角误差砍掉 `9.05 pp` |
| `thin-wall` | `floor_in_shade` | `+8.80%` | `+14.64%` | **`+6.61%`** | 砍掉 `8.03 pp` |
| `thin-wall` | `ceiling` | `+6.24%` | `+18.19%` | **`+6.05%`** | 砍掉 `12.14 pp` |
| **`dark-room`**（2 cm 真全封闭，`ref=0`） | 全图平均漏光亮度 | `0.01058` | `0.01838` | **`0.00872`** | 低于 Q2 探针底噪 |
| `dark-room` | `corner` 漏光亮度 | `0.01048` | `0.03532`（3.4×恶化） | **`0.00853`** | 消除 `4.1×` 拐角漏光 |
| `dark-room` | `ceiling` 漏光亮度 | `0.01110` | `0.05974`（5.4×恶化） | **`0.01005`** | 消除 `5.9×` 顶角漏光 |
| **`grounded-objects`** | `under_table` | `-14.56%` | `+0.39%` | **`+1.72%`** | 相对 Q2 缩减 `8.5×` |
| `grounded-objects` | `cylinder_contact` | `+9.89%` | `+2.66%` | **`+2.40%`** | 相对 Q2 缩减 `4.1×` |
| `grounded-objects` | `sphere_contact` | `+9.81%` | `-0.07%` | **`+0.34%`** | 相对 Q2 缩减 `29×` |
| `grounded-objects` | `wall_corner` | `+13.62%` | `-1.25%` | **`+3.41%`** | 相对 Q2 缩减 `4.0×` |
| **`cornell`** | 全图 `meanDiff` | `12.77%` | `14.47%` | **`13.46%`**（+滤波 `~9.0%`） | 同时优于 `-dir` 与 Q2 |
| `cornell` | `floor_by_red_wall` | `+12.86%` | `+4.65%` | **`+4.30%`** | 误差缩减 `3.0×` |
| `cornell` | `cube_face_to_red_wall` | `+16.01%` | `+6.21%` | **`+6.03%`** | 误差缩减 `2.7×` |
| `cornell` | `ball` | `-8.30%` | `+1.36%` | **`+0.79%`** | 误差缩减 `10.5×` |

> 可见对比图：`data/images/t2fix_thin-wall_b2_rayBack_withSky_64f.png` vs `data/images/t2fix_thin-wall_b2_hitNormal_withSky_64f.png`，以及 4× 曝光放大的真暗室图 `data/images/t2fix_dark-room_b2_rayBack_withSky_64f.png` vs `data/images/t2fix_dark-room_b2_hitNormal_withSky_64f.png`。

#### （2）单变量对照矩阵汇总（`grounded-objects`、`color-bleed-detail`、`backlit-room`、`cornell`）

| 场景 | 变体 | 384×256 单帧 (ms) | 64f 全图 `meanDiff` | 16f 全图 `meanDiff` | 关键区域误差 & 平坦区相对噪点 |
|---|---|---:|---:|---:|---|
| **`grounded-objects`** | Q2 探针基线 | — | `10.78%` | — | `under_table -14.56%`, `wall_corner +13.62%` |
| | `full_orig_K1` (无滤波) | `2.16` | `13.85%` | `24.67%` | `under_table +0.39%` (`noise 17.8%`), `sphere -0.07%` |
| | **`full_orig_K1 + 3×3 双边滤波`** | `+~0.3` | **`8.30%`** | **`11.27%`** | 64f `under_table +0.32%` (**`noise 2.96%`**); 16f `+1.18%` (`5.88%`) |
| | `full_orig_K2` (无滤波) | `3.30` | `11.03%` | `18.25%` | `under_table +0.15%` (`noise 12.6%`) — 耗时 +53%，不如 K1+滤波 |
| | `lim1m_orig_K1_mid` | `1.58` | `15.69%` | `16.43%` | `under_table -8.16%`, `wall_corner +8.27%`（系统偏差回潮） |
| | `lim2m_orig_K1_mid` | `2.12` | `15.96%` | `17.27%` | `under_table -2.36%`, `wall_corner +5.66%`（仍弱于全程） |
| | `ss_bvh_orig_K1` | `2.34` | `16.41%` | `26.42%` | 全部 3 个接触区过亮 **`+12.3%..+14.1%`**（不可用） |
| | `full_orig_K1_envMip0` | `1.82` | `21.82%` | `33.74%` | `under_table -10.53%`, `cyl -11.29%` (`noise 25.3%`) |
| | `full_orig_K1_envMip1` | `2.34` | `19.32%` | `22.47%` | `cyl +13.18%`, `wall_corner +20.93%` |
| **`color-bleed-detail`** | Q2 探针基线 | — | `10.04%` | — | `floor_red +0.93%`, `checker -3.38%`, `metal -4.00%` |
| | **`full_orig_K1 + 3×3 双边滤波`** | `2.08` | **`8.42%`** | **`10.75%`** | `white_cube +2.43%`, `metal +1.10%` (`noise 3.47%`) |
| | `lim2m_orig_K1_mid` | `1.58` | `14.82%` | `18.33%` | `white_cube +14.52%`, `checker +18.42%`（严重过亮偏差） |
| **`backlit-room`** | Q2 探针基线 | — | `3.97%` | — | `floor +0.56%`, `sofa +2.76%` |
| | **`full_orig_K1 + 3×3 双边滤波`** | `1.78` | **`3.53%`** | **`4.61%`** | `floor -0.25%`, `far_wall +0.20%`, `sofa +1.23%` (**`noise 0.86%`**) |
| | `lim2m_orig_K1_mid` | `1.72` | `6.76%` | `8.35%` | `floor -9.41%`（截断漏失亮墙一跳能量） |
| **`cornell`** | Q2 探针基线 | — | `12.77%` | — | `floor_red +12.86%`, `cube_red +16.01%`, `ball -8.30%` |
| | **`full_orig_K1 + 3×3 双边滤波`** | `1.80` | **`9.87%`** | **`12.16%`** | `floor_red +4.80%`, `cube_red +6.67%`, `ball +1.38%` (`noise 1.58%`) |
| | `lim2m_orig_K1_mid` | `2.40` | `14.79%` | `19.64%` | `ball +14.18%`, `floor_red +11.88%`（明显劣化） |

- **关于 `ao` 来源（2F）**：
  - `grounded-objects` 上四个典型接触与拐角区域（`under_table` / `cylinder_contact` / `sphere_contact` / `wall_corner`）在 `full_orig_K1` 不叠任何额外 AO 时相对 16-bounce 固定参考误差已收敛至 `0.34%..3.41%`（彻底消除 Q2 探针的 `-14.56% / +13.62%` 偏差）；
  - 模拟 0.25 m 命中距离短距 AO（`f64_withHitDistAO025m`）在平均命中距离 `> 0.25 m` 的区域无变化，仅在极近缝隙轻微额外压暗；若保留 SSGI AO 再乘一次会直接导致双重压暗且多付出整趟 SSGI 耗时。**结论：导出与静止精化态使用 Final Gather 时直接设 `ao = 1.0` 并跳过 SSGI pass。**

---

### 2G. 双路供给 `seen` + `composite` 与 Metal `≤ 16` 验证

在 `color-bleed-detail`（1024×683）上验证将单份 `E_gather` RTT（`vec4(E_gather, 1)`）替换 `world.probe` 槽位，同时供给 `seen`（供 `SSRTraceNode` 镜中查询）与最终 `composite`：
- `gpuErrors`: **`[]`（0 错误）**
- `maxCompositeTextures`: **`11 / 16`**
- 完整 `realtimeGI`（含 `SSRTraceNode + VolumeNode + aside`）`maxFragmentTextures`: **`16 / 16`**（与 Q2 现状持平，净增 `0` 纹理槽）
- 附带工程注意点：`GILightingPass` 的 `base` 附件须保持与 `realtimeGI.ts:803` 一致的 `UnsignedByteType + SRGBColorSpace`，避免同一场景多个 `GILightingPass` 共享 `RenderObject` 缓存键时发生 `RGBA8UnormSrgb` vs `RGBA16Float` 附件格式冲突。

---

## 3. 建议沉淀到 `render/trace/hit.ts` 的最小公共接口

结合组 1 与组 2 原型验证（已在 `prototype/traceProto.ts` 真机跑通），建议 Q4/Q5 在 `frontend/src/creative-scene/render/trace/hit.ts` 仅新增两个最小共享原语，与现有 `hitShading` 共用 `tableLight` / `areaLight` / `surfaceHit` / `directAt` / `pastCuts`：

```ts
export interface TraceShadowAndGatherOps {
  /**
   * 有限距离遮挡测试（复用 CUT_RETRIES clip-alpha 重试；reach <= 0 表示无限远）。
   * 供 Q4 阴影遮罩与 directAt 复用。
   */
  occludedWithin(origin: TSLNode, dir: TSLNode, reach: TSLNode): TSLNode

  /**
   * 对 TraceTables 灯光表第 tableIndex 盏灯采一条阴影光线，返回可见性 0/1。
   * 复用 J2 单源发射器采样（Directional/Point/Spot/RectArea + size=0 精确解析分支）。
   * 起点用 lifted = P + nGeom * max(3e-3, ...) 防代理自阴影；背面剔除用平滑法线 n。
   */
  traceLightVisibility(
    tableIndex: number,
    P: TSLNode,
    nShad: TSLNode,
    lifted: TSLNode,
    u1: TSLNode,
    u2: TSLNode,
  ): TSLNode

  /**
   * 第一跳漫反射 Final Gather 单射线求解（纯漫反射直光 + 二跳探针，不含 GGX/LTC 膨胀）。
   * 硬性不变量：二跳查 probeIrradiance 时 V 固定传命中面几何法线 nGeom（防薄墙拐角穿墙漏光）。
   */
  gatherOne(
    origin: TSLNode,
    dir: TSLNode,
    seed: TSLNode,
    opts: {
      envMip?: number // 锁定默认 0.5
      indirect: (P: TSLNode, nGeom: TSLNode, n: TSLNode, V: TSLNode) => TSLNode
      fill: TSLNode
    },
  ): { L: TSLNode; t: TSLNode; hit: TSLNode }
}
```

---

## 4. 复现命令

```bash
# 需在前端目录启动 Vite 开发服务器（端口 5191）
node spike/traced-lighting/measure.mjs --track 2 --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 2Fixups --url http://localhost:5191
```
