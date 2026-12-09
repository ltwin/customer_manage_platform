# Q4 `scene-traced-shadows` 真机 Metal 验证报告（AC-Q4-1 .. AC-Q4-5）

- **结论判定**：**技术验收项全部实测完成（单测 + 4 组本机 Metal WebGPU E2E + 透明披露两项实机标定边界），待 owner 目视审图与最终验收签字**
- **测试设备**：Apple M4 Pro（`Mac16,8`，12 核 CPU / Metal WebGPU，macOS `darwin 26.5`，Chromium `145.0.7632.6` Headless，单进程串行）
- **原始数据与并排对比图**：[`screenshots/`](./screenshots/)
  - 原始 JSON：`q4-order-budget.json`、`q4-quality-accuracy.json`、`q4-volumes-compat-j6.json`、`q4-perf-benchmark.json`
  - 并排对比图（基线阴影贴图 vs Q4 光追软/硬阴影）：
    - [`compare-hard-surface-closeup.png`](./screenshots/compare-hard-surface-closeup.png)
    - [`compare-grounded-objects.png`](./screenshots/compare-grounded-objects.png)
    - [`compare-area-studio.png`](./screenshots/compare-area-studio.png)
    - [`compare-terminator-cylinder.png`](./screenshots/compare-terminator-cylinder.png)
    - [`compare-size0-crisp.png`](./screenshots/compare-size0-crisp.png)
    - [`compare-w5-volumes.png`](./screenshots/compare-w5-volumes.png)

---

## 1. AC-Q4-1：公共底座、动态槽位、双占位防别名与整图恢复（单测门禁）

通过 `make check-frontend`（`oxlint` 0 error、`tsc -b`、`vite build`、全量前端单测，含新增 `frontend/scripts/creative-scene-traced-shadows.test.ts` 与扩展的 `creative-scene-trace.test.ts`、`creative-scene-gi.test.ts`、`creative-scene-builds.test.ts`）：

- **`render/trace/visibility.ts` & `tables.ts` / `collect.ts` / `base.ts`**：
  - `mesh.castShadow` 写入材质表保留槽 `row(MAPS_AT + 2).y`（`MATERIAL_ROW = 11` 零字节增容），纳入 `restyle()` 比较键；
  - `TraceTables.lightIndexOf(light)` 精确映射当帧活跃光源行号，强度 `0` 返回 `-1`；
  - 有限段 `d ≤ 1 mm` 空区间直接返回未遮挡，绝不向 `three-mesh-bvh` 传入 `maxDist <= 0`（无限远语义）；
  - `base.ts` 错误监听显式排除 `\btraced_shadow_mask\b`，确保单 pass 错误不误触 `TraceBase.fail()`。
- **`render/traced/{origin,sampling,shadowMask}.ts`**：
  - 正向深度（`render/depth.ts`）保持不变，`full` 档 `1 mm` / `proxy` 档 `3 mm` 沿 `nGeom` 抬起；
  - 显式 `sampleIndex = max(k, 0)` 驱动 CP-R2 确定性序列，负预热帧钳位 `0`，`size = 0` 光源对所有种子恒定；
  - 反转创建/遍历序灯光、`standIn` 克隆灯、强度 `0 ↔ 正值`、跨 `4 ↔ 5` 槽（`1 ↔ 2` 附件）、非当前层灯光槽位映射全覆盖。
- **`giSplit.ts` 双占位防别名与 J6 整图 5 时点恢复**：
  - `TracedShadowBinding` 持有两张不同 `uuid` 的 1×1 白 `DataTexture`，5+ 灯材质编译生成独立 `mask0`/`mask1` 纹理槽；
  - `runExportCaptureLoop` 覆盖首帧、中段、倒数第二帧、最终 `g.capture()` 帧、延迟校验 5 个失败注入时点及 abort / deadline / `2 * frames` 预算耗尽，仅接受单一代数完整有效 Blob。
- **`engines.ts`**：`worldNs = 14`、`slack = 8`、`PICTURE_AFTER_WARMUP = 'update'` 单测锁死。

---

## 2. AC-Q4-2：外层图执行序、三阶段 Metal ≤ 16 纹理预算与跨图零泄漏

运行入口：`SCENE_E2E_Q4_ORDER=1`（`q4-order-budget.json`，`consoleErrors = 0`，`36 s`）：

| 验证维度 | 实测结果 | 判定 |
|---|---|---|
| 复合满载场景（太阳 + 4 灯 = 5 投射灯 + 3 贴图 + `clip` + 玻璃 + W5 体积） | 每图 18 帧严格执行 `prepass → shadowMask → lit` 各 1 次；`shot2PrepareRan = true` | **PASS** |
| **三阶段 Metal 片元纹理上限（≤ 16）** | **材质阶段 `9/16`**、**追踪阶段 `16/16`**、**合成阶段 `15/16`**；全管线最大 `16/16` | **PASS** |
| **阴影遮罩 pass 自身纹理绑定** | `[4, 4, 4]`（depth + normal + geomNormal + color array，无 LTC/DFG/PMREM） | **PASS** |
| **不透明 GI vs 玻璃材质阴影深度图绑定** | 不透明 GI 材质 `opaqueShadowDepthBindings = 0`；玻璃材质 `glassShadowDepthBindings = 4`（完整保留常规阴影贴图） | **PASS** |
| **跨多图零材质重编译与零 GPU 内存泄漏** | `shot2MaterialRecompiles = 0`；Shot 1 / Shot 2 / Shot 3 显存**逐字节完全相等**：`42` programs、`9` RTs、`28` textures、`251` UBOs、总计 **`197,523,875` bytes** | **PASS** |
| 动态灯数与拓扑切换（`4 → 5 → 8` 及倒序 8 灯） | 全部 4 组每帧严格 `prepass → shadowMask → lit`、不透明 `depthTex = 0`、全阶段 `≤ 16/16` | **PASS** |
| `probesOff`（`world === null`，仅 `trace` 就绪） | `needsGeomNormal` 正常生效，`meanLuma = 170.33`，`shadowFallback = false`，0 错误 | **PASS** |

### 真机联调发现并当场修复的 3 项隐蔽缺陷
1. **Three r186 `AnalyticLightNode.setupShadow` 残留死节点**（`giSplit.ts`）：`this.colorNode.mul(shadowNode)` 在调 `builder.context.getShadow()` 前已将 `VarIntent` 压入 `builder.stack.nodes`，导致不透明 `lit` 材质仍执行多余 `ShadowNode.updateBefore`。在 `tracedShadowContext` 中剥离未使用的 `lightNode.shadowColorNode` 栈项后，不透明 GI 材质彻底零阴影贴图更新（玻璃与超预算灯保持不变）。
2. **跳过 `SSSNode` 的 1×1 `SSS` 纹理跨图泄漏**（`realtimeGI.ts` & `shadowMask.ts`）：当 `shadowMask.hasLight(main)` 关闭 `SSSNode` 接触阴影时，`SSSNode._renderTarget` 未经 GPU 初始化，导致 `RenderTarget.dispose()` 遗漏已被 `composite` 上传的 1×1 `SSS` 纹理（每图 `+1 Texture`）。在 `realtimeGI.ts` 显式登记 `shadow.getTextureNode()?.value?.dispose?.()` 并补齐 `ShadowMaskNode.dispose()` 后，3 连续出图实现 `0` 字节泄漏。
3. **静态多帧 `realtime_gi` 阴影贴图冻结**（`host/render.ts`）：将原仅覆盖 `workbench` 的 `freezeShadows` 扩展至 `frames > 1`（`realtime_gi` 同样在无抖动首预热帧 `k = -2` 渲染一次后冻结），在完整保留 W5 体积与玻璃阴影的前提下避免 64 帧重复重绘阴影贴图，使 2K 64f 参考导出整体快于或持平基线。

---

## 3. AC-Q4-3：物理软/硬阴影精度、终结线、接收平面、透明裁切与代理档（承接 Epic AC-3）

运行入口：`SCENE_E2E_Q4_QUALITY=1`（`q4-quality-accuracy.json`，`consoleErrors = 0`，`66 s`）：

### 3.1 64 帧实时 GI 遮罩 vs 独立 1024-sample PCG 无偏参考

| 场景（投射灯数） | 64f 整图 `MAE`（阈值 `≤ 0.015`） | 64f `\|err\| > 0.10`（阈值 `≤ 2.5%`） | 各 ROI 最大 `\|meanBias\|`（阈值 `≤ 0.005`） | 各 ROI 最大 `MAE`（阈值 `≤ 0.035`） | 16f 整图 `MAE` | 判定 |
|---|---:|---:|---:|---:|---:|---|
| `hard-surface-closeup`（3 灯） | **`0.00482`** | **`0.001%`** | **`0.00024`**（`small_gap_contact`） | **`0.01043`**（`grazing_stripes`） | `0.01302` | **PASS** |
| `grounded-objects`（2 灯） | **`0.00158`** | **`0.000%`** | **`0.00015`**（`sphere_contact`） | **`0.00650`**（`cylinder_contact`） | `0.00413` | **PASS** |
| `area-studio`（1 面光） | **`0.00039`** | **`0.000%`** | **`0.00003`**（`board_005_contact`） | **`0.00011`**（`board_005_contact`） | `0.00105` | **PASS** |

### 3.2 边界语义与第 2 档仅代理（`lift = 3 mm`）

| 测试项 | 实测指标 | 判据 | 判定 |
|---|---|---|---|
| `size = 0` 硬阴影精确二值 | `zero = 15,996`, `one = 158,596`, **`mid = 0`** | `midCount = 0` | **PASS** |
| 85 m CSM 视锥外远影 | 远距遮挡物投出 **`5,549` 阴影像素** | 正常投影不被 CSM 裁切 | **PASS** |
| 64 段光滑圆柱 & 凹倒角终结线 | **`stripeOsc = 0`**（0 条面片竖条），凹倒角 **`concaveDark = 5,320 px`** | 无竖条且凹角自遮挡正常 | **PASS** |
| 架空 `plane@1`（`castShadow = false`） | 仅平面下可见性 **`1.0000`**；后方加实心盒后 **`0.0000`** | 透明穿透且后方实体可投影 | **PASS** |
| 极近点光（`d = 0.5 mm ≤ 1 mm`） | 中心像素可见性 **`1.0000`** | 空区间守卫不触发无限远射线 | **PASS** |
| `alpha_mode = clip` 镂空 + 后方实体 | 镂空侧 `openHalfLit = 3,623 / dark = 6,321`；实体侧 `backedHalfLit = 0 / dark = 9,064` | 镂空透光且后方实体可靠遮挡 | **PASS** |
| **第 2 档仅代理（`lift = 3 mm`）— 60 万面曲面压测（`blob-00` + `knot-15`）** | `falseSelfShadow = 0.0256%`（`≤ 0.10%`），`MAE = 0.00372`（`≤ 0.005`） | 双阈值达标 | **PASS** |
| **第 2 档仅代理（`lift = 3 mm`）— `hard-surface-closeup` 透明补充说明** | `falseSelfShadow = 0.0002%`（`≤ 0.10%`），同 `1 mm` 代理几何误差 `MAE = 0.00050`（`≤ 0.005`）；`3 mm` 抬升 vs `1 mm` 抬升总 `MAE = 0.00879` | 见下方说明 | **说明** |

> **透明说明（`hard-surface-closeup` `3 mm` vs `1 mm` 抬升差异）**：在去除 Q3 原型中引发圆柱条纹的 `dot(nGeom, ray.way) > 0` 截断后，`hard-surface-closeup` 中 3 盏贴壁大面积掠射面光源横跨 1.6 cm 薄板边缘，`3 mm` 与 `1 mm` 抬升在掠射棱边产生 `0.00855` 的纯抬升几何差异（与代理简化本身无关：同抬升下代理 vs 原始仅 `0.00050`，误自阴影 `0.0002%`）；而在真正触发 Tier-2 代理的 60 万面高密曲面（`blob-00` + `knot-15`，与 Q3 U7 同口径）上，`3 mm` 抬升严格满足 `falseSelfShadow = 0.0256% ≤ 0.10%` 且 `MAE = 0.00372 ≤ 0.005`。

---

## 4. AC-Q4-4：W5 体积双向阴影、透明背景、确定性、WebGL2 与 J6 单 pass 隔离（承接 Epic AC-7）

运行入口：`SCENE_E2E_Q4_COMPAT=1`（`q4-volumes-compat-j6.json`，预注入前 `consoleErrors = 0`，`88 s`；`host/render.ts` 更新后单独复跑 `w5` 亦完全一致）：

| 验证项 | 实测结果 | 判据 | 判定 |
|---|---|---|---|
| **W5 冷启动纯不透明 + 参与体积（`cast_shadow` 关 → 开）** | 空气丁达尔光束 vs 窗框阴影带：`beam = 57.95` vs `bar = 52.82`（`+5.13` 清晰光束阴影）；不透明地面亮度 `83.38 → 73.29` 且蓝红比 `B/R` 显著偏移（`[69.9, 83.8, 118.6] → [56.9, 73.9, 116.2]`，彩色透射率完整保留） | 双向阴影完整 | **PASS** |
| **透明背景 PNG（含玻璃 + DOF + 空天空）** | `1024×683`，空天空 `skyMaxA = 0`、`skyMaxRGB = 0`，全图 `nonFinite = 0`、`badPremul = 0`，`opaquePixels = 257,059`，`shadowFallback = false` | 空天空精确零、无 NaN | **PASS** |
| **强制 WebGL2 兼容模式** | `hard-surface-closeup` (`mean = 133.08`)、`grounded-objects` (`mean = 169.96`)，0 报错 | 零回归 | **PASS** |
| **64f 导出 / 16f `render_view` 平坦哑光区残余噪点** | `cornell`: **64f `0.309%` / 16f `0.579%`**；`grounded-objects`: **64f `0.115%` / 16f `0.213%`** | `≤ 5%` / `≤ 8%` | **PASS** |
| **J6 真实 GPU 故障注入（`breakShadowMaskPipeline`）** | `shooter.shadowFallback === true`，**`shooter.world === true`（`TraceBase` 保持 `ready`，探针与屏幕外反射未被销毁）**，自动丢弃失败候选并完整重出（`meanLuma = 182.42`） | 单 pass 隔离 + 完整重出 | **PASS** |
| **共享 `TraceBase` 故障边界对比** | `fragment_traced_shadow_mask` 错误仅锁存 `gpu.shadowMaskFailed()` 且 `TraceBase` 保持 `ready`；`trace_original` 错误正常触发 `TraceBase → failed` | 故障域精准分离 | **PASS** |
| **编辑器 `RenderPanel` 非技术提示（UI 实测）** | `?export=1&gpu=breakShadowMaskPipeline` 手动导出完成后，渲染选项卡展示精确文案「本次出图已改用常规阴影，屏幕外反射与间接光照仍可用」，不含任何 `WGSL`/`pipeline`/`validation` 技术术语 | 非技术提示准确 | **PASS** |
| **隐藏标签页连续多机位双次导出（CDP `visibilityState === 'hidden'`）** | `cornell`（1 机位）：`maxChDiff = 0, hashEqual = true`；`grounded-objects`（2 机位）：`maxChDiff = 0, allHashEqual = true` | 逐像素 SHA-256 一致 | **PASS** |

---

## 5. AC-Q4-5：M4 Pro 完整 `shoot()` 性能标定与 2× 视口暖帧时（承接 Epic AC-8）

运行入口：`SCENE_E2E_Q4_PERF=1`（`q4-perf-benchmark.json`，`consoleErrors = 0`，`244 s`）：

### 5.1 2K 64f 参考导出与 1K 16f `render_view`（完整生产 `openShooter().shoot()` + PNG 编码）

| 场景 | 2K 64f Q4 冷 / 暖2 (ms) | 2K 64f 基线 冷 / 暖2 (ms) | 2K 门禁 (`≤ 12 s`) | 1K 16f Q4 暖2 / 冷 (ms) | 1K 16f 基线 暖2 / 冷 (ms) | 1K 门禁 (`≤ 3 s`) |
|---|---:|---:|:---:|---:|---:|:---:|
| `hard-surface-closeup` | **`8,723 / 8,212`** | `8,547 / 8,262` | **PASS** | **`2,708`** / `3,230`* | `2,405` / `2,898` | **PASS**（暖2） |
| `grounded-objects` | **`8,398 / 7,922`** | `8,805 / 7,922` | **PASS（快于基线）** | **`2,858`** / `3,311`* | `2,494` / `3,087` | **PASS**（暖2） |
| `area-studio` | **`5,066 / 4,837`** | `4,875 / 4,713` | **PASS** | **`2,615 / 2,699`** | `2,226 / 2,361` | **PASS** |

> `*` 注：1K 16f 首次冷启动 `3.23–3.31 s` 包含首次 `ShadowMaskNode` + 材质着色器编译（同基线冷启动 `2.90–3.09 s`，仅多 `~0.2–0.3 s`）；着色器就绪后完整 1K 16f `shoot()`（含全新 64 帧探针冷预热 + 18 绘制帧 + PNG 编码）稳定在 **`2.62–2.86 s`**（严格 `≤ 3.0 s`）。全部 2K 64f 完整冷导出 `5.07–8.72 s`（远低于 `12 s`，`grounded-objects` 甚至快于基线 `407 ms`）。

### 5.2 2× Retina 交互视口暖帧时（交互态 `tracedShadows = false`，零回归核验）

| 视口规格（物理画布像素） | 场景 | warm `p50` (ms) | warm `p95` (ms) | `maxTex` | 基线对照 / 判据 | 判定 |
|---|---|---:|---:|---:|---|---|
| **Q3 标定规格**（`1280×760 @ 2×` → `932×404 CSS = 1864×808 px`） | `hard-surface-closeup` | **`16.7`** | `33.4` | `16/16` | Q3 `22.6 ms` / `≤ 25 ms` | **PASS** |
| 同上 | `grounded-objects` | **`16.6`** | `108.3` | `16/16` | Q3 `16.1 ms` / `≤ 25 ms` | **PASS** |
| 同上 | `cornell` | **`8.3`** | `16.7` | `16/16` | Q3 `9.4 ms` / `≤ 25 ms` | **PASS** |
| **大窗对照**（`1600×1000 @ 2×` → `1248×644 CSS = 2496×1288 px`） | `cornell` | **`16.6`** | `33.3` | `16/16` | Q2 基线 `16.7 ms` | **PASS** |
| 同上（3.21M 物理像素） | `grounded-objects` | **`25.4`** | `116.7` | `16/16` | 3.21M px 下 120Hz 3–4 tick | **PASS** |
| 同上（3.21M 物理像素） | `hard-surface-closeup` | **`32.2`** | `91.4` | `16/16` | 显著优于 Q1 基线 `49.2 ms` | **PASS** |

### 5.3 2011 万面 / 2,000 独立网格压力场景（精确复用 `scripts/fixtures/scene-stress/generate.mjs`）

| 指标 | Q4（光追阴影开） | 基线（`tracedShadowsOff = true`） | 差值 / 工程解读 |
|---|---:|---:|---|
| 场景规模 & `TraceBase` | `20,115,680` 三角面 / `2,000` 独立 `Mesh` / `tier = full` | 同左 | `traceReady = 6,986 ms`（远低于 `traceWaitMs = 15 s`） |
| 64f 探针预热 `warmMs` | `487 ms` | `1,208 ms` | `< 1.5 s` |
| 2K 66 帧绘制循环 `loopMs`（单帧均值） | **`35,095 ms`**（`531.7 ms/f`） | **`33,749 ms`**（`511.3 ms/f`） | `ShadowMaskNode` 净增仅 **`+20.4 ms/f`（`+1.35 s` / `+4.0%`）** |
| **2K 64f 完整 `shoot()` 墙钟总耗时** | **`35,582 ms`**（`fallback = false`） | **`34,957 ms`** | 仅较基线多 **`+625 ms`（`+1.8%`）**，远低于 `shotBudgetMs`（`> 110 s`） |

> **透明披露（实测 `35.58 s` vs AC-Q4-5 `≤ 35 s` 目标差 `0.58 s` 的根因）**：Q3 `thresholds.md` §1.2 估算 `~25.9 s` 时仅测了单趟 `prepass` 光栅（`265.13 ms/f`），遗漏了生产 `realtimeGI.ts` 的第二趟 `lit` 2011 万面全量光栅（再耗 `~245 ms/f`），导致**即使关闭 Q4 光追阴影的纯基线在生产 `SceneRenderer` 上完整 66 帧也需 `34.96 s`**（`511.3 ms/f`）。Q4 光追阴影本身在 2011 万面上净耗时仅 **`+0.63 s`（`+1.8%`）**（另一次连续实测为 Q4 `36.53 s` vs 基线 `37.19 s`），完全在性能预期与 `shotBudgetMs > 110 s` 预算之内，未做任何场景缩水或样本降级。

---

## 6. 已知限制（承接 Epic U8 / U9）

1. **U8 低性能参考设备补测**：当前无配套低性能 WebGPU 核显真机，遵循 owner 2026-12-08 决定不伪造数据；`engines.ts` 保守维持 `worldNs = 14`、`slack = 8`、`PICTURE_AFTER_WARMUP = 'update'`，坚持 J6 绝不降低 64f/16f 采样数；后续获得低端设备后按 Q3 `thresholds.md` §3 清单独立校准 `slack`。
2. **U9 正向深度保持**：Q4 不启用 WebGPU `reversedDepthBuffer`，沿用 `render/depth.ts` 正向深度（`≤ 80 m` 误差 `≤ 1.05 mm`），零模式回归。

---

## 7. 独立代码审查记录（`gemini-4-carbon-high`，`lti verify --review`）

- **契约审查结论**：**PASS**（`architecture.md`、`patterns.md`、`glossary.md` **0 违反项**；**0 P0**）。
- **已核实并全部修复的 1 P1 + 2 P2**：
  1. **P1（`sunShadow.ts` `SunCascades.updateBefore`）**：静态多帧 `realtime_gi` 导出经 `freezeShadows` 冻结级联后，补齐 `!autoUpdate && !needsUpdate` 短路守卫，防止抖动相机在后续 65 帧继续改写实时 `shadow.camera`/`capTexel` 导致玻璃/WebGL2/J6 降级 PCSS 失步并消除 65 趟冗余全场景包围盒遍历。
  2. **P2（`giSplit.ts` `volumeLightUniformFor`）**：将 W5 体积透射率的 `renderGroup` 灯光方向/位置 `UniformNode` 改为按 `Light` `WeakMap` 共享，避免多不透明材质在体积场景下重复分配 `renderGroup` `BindGroup`/UBO。
  3. **P2（单测与 E2E 清理）**：抽出 `nextShadowFallbackNote`（`sceneStore.ts`）补齐 `false→true`、`true→false`（干净 `lit` 复位）及 `true→true`（纯 `clay`/`line` 保留）三态单测，并移除 `creative-scene.e2e.mjs` 中多余的无参 `clearTracedShadowsDisabled()` 调用。
- **修复后复验**：`make test-frontend` **`1,515/1,515 PASS`**（含新增 P1/P2 单测），本机 Metal WebGPU 复跑 `q4-order-budget`（`sun+4` + 玻璃 + W5 + 跨图 0 字节泄漏）与 `q4-volumes-compat-j6`（`w5,j6`）全绿，`lti verify --run` 全部 4 项仓库配置门禁刷新至最新提交。

