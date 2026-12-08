---
risk:
  factors:
    - perf-sensitive
    - broad-impact
behavior: changed
reads:
  - creative/scene
decisionsPending: false
---
# 本次交付

## Why

Q4（`scene-traced-shadows`）是已批准 Epic `scene-render-quality`（基线 v2，`designBinding.version = 2`）在 Q1（清晰度与方案 B+ 锁定、`cubePCSS` 修复）、Q2（DDGI 探针抗漏光与粗糙反射加固）与 Q3（五组真机 Metal WebGPU 穿刺锁定 U4–U11 与 AC-1..AC-8 数值阈值）均已结案合入 `develop` 后的第四个串行子项。

当前实时 GI（`realtime_gi`）出图与 `render_view` 仍沿用阴影贴图（CSM / Spot PCF / Cube PCSS），存在四类物理与工程短板：
1. **近景锯齿、半影近似与远距裁切**：即使有 Q1 `cubePCSS` 坡度修复，大面积矩形/椭圆面光源仍以中心单点立方体贴图近似半影，零尺寸灯受阴影贴图分辨率与偏置限制易出现梳齿阶梯或悬浮，且太阳阴影受 CSM 视锥边界裁切。
2. **不透明材质纹理预算吃紧**：满预算 8 张阴影贴图占用 8 个纹理槽，使 3 贴图 + `clip` 材质直逼 Metal 单着色阶段 16 张纹理上限。
3. **缺少逐像素追踪公共底座**：Q4 阴影遮罩、Q5 逐像素 Final Gather 与 Q6 视口静止精化都需要共享预通道世界坐标/几何法线重建、确定性采样序列与 `render/trace` 最小可见性接口。
4. **缺少单 pass 级失败隔离**：当前 `SceneRenderer` 对追踪着色器失败统一调用 `trace().fail(true)`，会一并销毁可用的 Q2 探针与屏幕外反射，且现有导出恢复循环未校验最终捕获帧本身。

本子项落地后，实时 GI 出图与 `render_view`（`quality === 'final'` 多帧累积）在支持的 WebGPU 设备上对所有投射阴影灯光启用**逐像素光追软/硬阴影遮罩**，保持正向深度独立交付（Reversed-Z 经 Q3 U9 确认 `three@0.186.1` 存在阻断而暂缓），并建立单 pass 隔离降级与整图级无混帧重试机制，为 Q5 Final Gather 与 Q6 视口静止精化打通公共追踪底座。

> **与 Q5 / Q6 的边界声明**：Q4 仅治理**直接光阴影**（含 `size = 0` 硬边、有尺寸物理软阴影、85 m 远影、单 pass 降级与公共追踪底座）；漫反射间接光仍沿用 Q2 加固探针（一阶薄墙间接光止漏与接触遮挡由 Q5 交付）；编辑器运动/静止视口在 Q4 维持 Q1/Q2 既有交互路径（静止自动精化由 Q6 交付）。Q4 不交付 Epic 目标契约（`delivers: []`），不升级 `worldTraceVersion`，不新增场景字段或 OpenAPI 字段。

## What Changes

1. **保持正向深度独立交付（承接 Epic U9）**：
   - 不开启 WebGPU `reversedDepthBuffer`，完整保留 Q1 建立的 `render/depth.ts` 深度语义辅助函数（`isSurfaceDepth`、`isNearerOrEqual`、`rawDepthToViewZ`），确保全模式零回归。
2. **在 `render/trace/` 暴露最小有限距离可见性与同源光源采样接口（承接 Epic J2）**：
   - 抽取轻量无冗余绑定的 `visibilityOps(layer, tables)`（仅依赖 BVH 存储缓冲、`TraceTables` 与 `clip` 基础色贴图数组，不拉入 `hitShading` 的 `ltcTables`/`DFG_LUT`/`pmremTexture`/程序化预设 `Switch`），供 `hit.ts` 与 `render/traced/` 共用同一份 `tableLight`、`areaLight` 与 `CUT_RETRIES` 透明裁切逻辑；
   - `occludedWithin` 补齐两项生产级语义修正：
     - **有限段空区间守卫**：非平行光在接收点距发光面 `≤ 1 mm` 时直接判亮不发射线，避免非正 `maxDist` 触发 BVH `ray.maxDist <= 0` 的无限远语义；并对重合方向加防除零守卫；
     - **尊重实例 `castShadow` 语义**：利用 `TraceTables` 材质行已预留的空闲通道 `row(MAPS_AT + 2).y` 写入 `mesh.castShadow`（0 额外缓冲字节），使 `ground@1`/`plane@1` 等 `castShadow = false` 仅接收平面在光追阴影中被透明跳过且允许后方真实遮挡物正常投影（保持既有 `hit.ts` 反射与探针射线行为不变）；
   - `TraceTables.setLights()` 保留当帧写入的光源对象到 `tableIndex` 的映射，使阴影遮罩按动态 uniform 读取行号，光源强度在 `0` 与正值间切换（如 `PhysicalLighting` 日夜切换）不重编译、不串槽。
3. **新建 `render/traced/` 逐像素追踪公共底座与 Fragment MRT 光追阴影遮罩**：
   - `render/traced/origin.ts`：预通道像素中心世界坐标、平滑着色法线 `n`、几何面法线 `nGeom`、视向与分档抬起起点 `lifted` 重建（Tier-1 原始层下限 `1 mm`、Tier-2 代理层下限 `3 mm`，沿 `nGeom` 抬起）；保持 Q2 `probeLightFragment`/`mergeReflectWithEnv` 原样不动以控制变更面；
   - `render/traced/sampling.ts`：由 `SceneRenderer` 显式同步锁存的有效样本序号 `sampleIndex = max(k, 0)`（与 `frameId`、探针预热帧完全解耦）驱动每像素/每灯槽的 Cranley-Patterson 位移 R2 低差异序列；`size = 0` 光源方向对所有种子严格不变；
   - `render/traced/shadowMask.ts`：全屏 Fragment MRT `ShadowMaskNode`（`TempNode`，`updateBeforeType = FRAME`，材质命名 `traced_shadow_mask` 并启用 `watchPipeline`），按投射阴影灯数（`1..4` 用 1 张、`5..8` 用 2 张，与强度是否为 `0` 无关）输出线性 `RGBA8Unorm`（`UnsignedByteType + RGBAFormat`、`NearestFilter`、`NoBlending`、4 B/px）可见性遮罩；
   - **终结线双法线分工（Q3 视觉排雷采纳）**：发光面地平线早退使用平滑着色法线 `n`（仅在同时对漫反射/高光/清漆安全时早退），起点沿几何面法线 `nGeom` 抬起，采样光线发射后不再追加 `dot(nGeom, ray.way) > 0` 平面截断，消除光滑曲面（64 段圆柱等）三角面片竖条并保留凹角真实自遮挡。
4. **`GILightingPass` 每灯最终可见性接入、跨图缓存与 W5 体积阴影保全（承接 Epic J5、J7）**：
   - 在 `giSplit.ts` 扩展 `TracedShadowLightingPass`（继承 `GILightingPass`，`contextFor` 基于 `super.contextFor(base)` 派生以保留 `transparentBackground` 标记），通过渲染器级稳定 `TracedShadowBinding`（持有两张各自独立 `uuid` 的 1×1 白色占位 `DataTexture` 包装而成的稳定 `TextureNode`，杜绝 Three r186 `TextureNode.getUniformHash()` 别名冲突）与按 `PassContext` 缓存的派生上下文，确保多机位连续导出零额外材质重编译、零 `RenderObject` 泄漏；
   - `builder.context.getShadow(lightNode, builder)` 按 `builder.lightsNode.getLights()` 遍历顺序（与 `RenderList`、`standIn` 及 `sunShadow.ts` `castingIndex` 一致）分配通道 `0..7`：不透明 GI 材质仅按槽懒绑定 `mask0`/`mask1`（`0` 张阴影深度图），玻璃/半透明及异常第 9 盏灯自动返回 `lightNode.shadowColorNode`；
   - 当 `volumesCast(builder)` 为真时，在不透明受光表面上将标量遮罩乘以现有 W5 RGB 体积透射率（`towardSun`/`fromPosition`，`0` 新增纹理绑定）；同时保留 `prepass` 光照启用状态，确保纯不透明 + 体积场景的体积丁达尔阴影不丢失；
   - 在外层节点图 `setup(builder)` 中显式声明 `prepass → shadowMask → lit` 依赖序（同 `VolumeNode.setup()` 模式），兼容 `prepare()`/`drawPassAlone()` 与 `asItsPass()`；`realtimeGI.ts` 中 `needsGeomNormal = Boolean(options.world || options.tracedShadows)`，避免探针关闭或未热时缺失 `geomNormal` 附件；
   - 当 `mainLight()` 实际落入激活的光追遮罩槽位时关闭 `SSSNode` 屏幕接触阴影（`contactOn = 0`），避免重复压暗（Epic J5）。
5. **J6 单 pass 失败隔离、整图级无混帧重试与渲染选项卡提示**：
   - `gpu.ts` 同时在 `createRenderPipeline` 与 `renderer._pipelines.getForRender` 缓存命中处登记受监视材质管线，并在受监视管线创建后追加轻量验证作用域栅栏，提供 `waitWatchedPipelines()` 确定性等待 `pipelineData.error` 落定，同时按 `traced_shadow_mask` 标识隔离未捕获着色器错误；
   - `trace/base.ts` 的 `/\btrace_/` 错误监听排除 `traced_shadow_mask`，确保阴影遮罩 WGSL/管线失败绝不误触发 `TraceBase.fail()` 销毁探针与反射；
   - `SceneRenderer` 在 `Look`/`keyOf`/`shapeOf` 纳入 `tracedShadows`，在绘制前检测失败并锁存设备级禁用标志，自动重建降级管线（回退 Q1 坡度修复 PCSS 阴影贴图，保留 `trace` 反射与 `world` 探针）、清零 `drawnExportFrames` 与 `AccumulateNode`/反射历史；
   - `host/render.ts` 将重试边界扩展至包含最终 `g.capture()` 在内的整图提交：经 `waitWatchedPipelines()` 与候选代数/计数确认后才接受输出 Blob，迟到失败丢弃当前 Blob 并在共享总预算 `2 * frames`（`render_view` 36 次、导出 132 次）内干净重出，耗尽则显式报错；
   - `Shooter` 暴露 `shadowFallback` 状态，编辑器手动导出降级后在 `RenderPanel` 显示一般性非技术提示（「本次出图已改用常规阴影，屏幕外反射与间接光照仍可用」），`capability.ts` 保持如实上报 `TraceBase` 状态。
6. **更新导出耗时预估常数（承接 Q3 `thresholds.md` §2）**：
   - `engines.ts` 将 `worldNs` 从 `10` 调至 `14`（对应 2K 阴影遮罩实测 `~4 ns/px`），保守维持 `slack = 8`（记录 U8 低性能设备补测限制，绝不降采样数）与 `PICTURE_AFTER_WARMUP = 'update'`（冻结探针留归 Q5）。

> **契约交付映射**：`delivers: []`（不交付 Epic 目标契约；无后端、快照 schema、HTTP API 或 `worldTraceVersion` 变更）。

## Acceptance Criteria

**AC-Q4-1 公共底座、槽位映射、双占位防别名与确定性采样（单测门禁）**
- **WHEN** 运行纯函数与节点级单元测试覆盖 `render/trace/visibility.ts`、`render/traced/{origin,sampling,shadowMask}.ts`、`TraceTables` 灯光行映射与 `giSplit.ts` 遮罩上下文，**THEN**：
  - 创建顺序与场景遍历顺序反转的灯光集、`standIn` 克隆灯、强度在 `0 ↔ 正值` 间切换的投射灯、跨第 4/5 槽（1 遮罩 ↔ 2 遮罩）及非当前图层灯均映射至正确的遮罩通道与有符号表行号，且强度切 `0` 不改变着色器结构；
  - 两个默认白色占位纹理具有不同 `uuid`，5+ 灯材质首次编译生成的 `mask0`/`mask1` 绑定互不别名且在 `.value` 切换后各自生效；
  - 负值预热帧与 `sampleIndex = 0..63` 下 R2 采样严格确定可复现，无跨图状态，`size = 0` 光源方向对所有种子恒定不变；非平行光 `d ≤ 1 mm` 空区间不向 BVH 传非正 `maxDist`。

**AC-Q4-2 外层图执行顺序、三阶段 Metal ≤ 16 纹理预算与跨图零泄漏（本机 Metal 集成验证）**
- **WHEN** 在本机 Metal WebGPU 上通过生产 `openShooter` / `SceneRenderer` 入口连续执行冷启动首图与不同机位、重排灯光、`4 → 5 → 8` 投射灯及不同遮挡物的第二图导出（含 `world === null` 但 `trace` 就绪、`3 贴图 + clip`、玻璃、体积、满载 8 阴影预算场景），并审计完整集成 WGSL 与 pass 执行序列，**THEN**：
  - 每帧严格按 `prepass → shadowMask → lit` 顺序各执行一次，无首帧旧深度或前图残留遮罩，`needsGeomNormal` 在探针关闭时依然有效；
  - 不透明 GI 材质 WGSL 中阴影深度贴图绑定数严格为 `0`（仅绑 `1` 或 `2` 张线性 RGBA8 遮罩纹理），玻璃/半透明保留常规阴影贴图，**材质 / 追踪 / 合成**三阶段各自采样纹理数均严格 `≤ 16`、`0` GPU 校验错误；
  - 连续导出相同灯光拓扑的第二图不因 `TracedShadowLightingPass` 上下文产生额外材质重编译或 `RenderObject` 泄漏。

**AC-Q4-3 物理软阴影、硬阴影、终结线、接收平面、透明裁切与代理档（承接 Epic AC-3）**
- **WHEN** 在本机 Metal WebGPU 上运行实时 GI 导出与独立 1024-sample 无偏参考对照，覆盖 `hard-surface-closeup`、`grounded-objects`、`area-studio`、85 m CSM 边界外接收面、第 2 档仅代理（`lift = 3 mm`）、光滑 64 段圆柱与凹倒角终结线、架空仅接收 `plane@1`（`castShadow = false`）、极近点光（`d ≤ 1 mm`）、玻璃/半透明与 `clip` 镂空后带实心遮挡物场景，**THEN**：
  - 有尺寸光源 64 帧相对 1024-sample 无偏参考满足：整图 `MAE ≤ 0.015`、`|err| > 0.10` 像素比 `≤ 2.5%`、各 ROI `|meanBias| ≤ 0.005` 且 `MAE ≤ 0.035`；
  - `size = 0` 光源在固定接收面上遮罩呈精确二值（`midCount = 0`），85 m CSM 视锥外正常投影；
  - 64 段光滑圆柱明暗交界线无三角面片竖条，凹倒角自遮挡正确；架空 `plane@1` 不阻挡光追阴影且不遮蔽其后方真实遮挡物；`clip` 镂空允许光线穿透并被后方实心物正确遮挡；
  - 第 2 档仅代理（`lift = 3 mm`）满足 `falseSelfShadow ≤ 0.10%`、`MAE ≤ 0.005`；
  - owner 并排看图确认有尺寸灯软阴影自然度、光滑曲面终结线与无尺寸灯清晰贴合边均达标。

**AC-Q4-4 W5 体积双向阴影、透明背景、确定性与 J6 单 pass 隔离降级（承接 Epic AC-7）**
- **WHEN** 测试纯不透明 + 参与体积（开/关 `volume.cast_shadow`）、透明背景导出（含玻璃、DOF、空天空）、隐藏标签页多机位双次导出、WebGL2 兼容模式，以及在单测与真机分别注入 `traced_shadow_mask` 管线/WGSL 失败（覆盖首帧、中段、倒数第二帧、最终捕获帧与延迟校验、中止/超时/耗尽）与共享 `TraceBase` 缓冲失败，**THEN**：
  - W5 体积对不透明表面的彩色阴影衰减与体积内部几何阴影（丁达尔效应）在冷启动出图均完整保留；
  - 透明背景空天空保持精确零、`nonFinite = 0`、`badPremul = 0`；隐藏标签页连续双次导出 `maxChDiff = 0`；WebGL2 与视口交互模式零报错零回归；
  - 仅阴影遮罩失败时：**不调用 `TraceBase.fail()`**，探针与屏幕外反射继续生效，当图自动舍弃未完/降级候选并在共享预算 `2 * frames` 内输出完整无混帧降级图（耗尽则报错，绝不返回半成品或首帧），渲染选项卡展示一般性非技术提示；共享缓冲失败则正常触发 `TraceBase.fail()`；
  - 64 帧导出与 16 帧 `render_view` 平坦哑光区残余噪点分别实测记录并满足 `≤ 5%` / `≤ 8%`。

**AC-Q4-5 性能、预算与验证门禁（承接 Epic AC-8）**
- **WHEN** 在 M4 Pro 实测完整 `shoot()` 耗时（含真实 `prepass` 与保留的贴图工作），覆盖 2K 参考场景、1K `render_view`、2000 万面压力场景与 2× 视口暖交互帧时，并运行前端与合并门禁，**THEN**：
  - M4 Pro 2K 64 帧参考场景导出 `≤ 12 s`、1K 16 帧 `render_view` `≤ 3 s`、2000 万面压力场景 `≤ 35 s`、2× 视口交互暖 `p50 ≤ 25 ms`（与 Q1/Q2 基线持平不退化）；`engines.ts` `worldNs = 14`、`slack = 8`（保留 U8 低性能设备补测限制，不降采样数）；
  - `make check-frontend` 与合回 `develop` 前主检出 `make check-merge` 全绿，且不引入新的正向深度或全模式回归。

## Impact

- **前端光追底座（最小可见性扩展）**：
  - `frontend/src/creative-scene/render/trace/visibility.ts`（新增，抽出无冗余绑定的可见性与同源发光面采样）
  - `frontend/src/creative-scene/render/trace/{hit.ts,collect.ts,tables.ts,base.ts}`
- **前端逐像素追踪层（新建公共底座）**：
  - `frontend/src/creative-scene/render/traced/{origin.ts,sampling.ts,shadowMask.ts}`
- **前端实时 GI、渲染编排与导出恢复**：
  - `frontend/src/creative-scene/render/{giSplit.ts,realtimeGI.ts,sceneRenderer.ts,gpu.ts,engines.ts}`
  - `frontend/src/creative-scene/host/render.ts`
  - `frontend/src/creative-scene/SceneEditor.tsx`、`state/sceneStore.ts`、`panels/RenderPanel.tsx`
- **测试**：
  - `frontend/scripts/creative-scene-traced-shadows.test.ts`（新增纯单测）
  - `frontend/scripts/creative-scene-builds.test.ts`、`creative-scene-gi.test.ts`、`creative-scene-trace.test.ts`（扩展整图恢复与上下文/映射用例）
  - `frontend/scripts/creative-scene.e2e.mjs`（新增 Q4 本机 Metal GPU 回归与 AC-3/AC-7/AC-8 套件）
- **后端与契约**：无后端代码、快照 schema、HTTP API、渲染指纹或 `.lti/contracts/` 变更（`delivers: []`）；更新 `.lti/specs/creative/scene/spec.md`（通过本子项 `specs.md` delta）。

## Risk Notes

- **性能敏感（`perf-sensitive`）**：
  - 阴影遮罩在 2K 下为全分辨率每像素多灯 BVH 遍历；实测采用线性 `RGBA8Unorm`（4 B/px）并保持 `prepass` 现有行为，须以 M4 Pro 完整 `shoot()` 端到端墙钟时间（而非 Q3 离线分项估值）复核 AC-8；
  - 沿用 Epic U8 已知验证限制：当前无低性能参考设备真机，保守维持 `engines.ts` `slack = 8`（绝不降采样数），后续拿到设备按 Q3 `thresholds.md` §3 清单校准。
- **影响面广（`broad-impact`）**：
  - 触及 `GILightingPass` 上下文缓存、`RenderPipeline` 节点图执行序（`prepass → shadowMask → lit`）、`gpu.ts` 管线失败观测与 `host/render.ts` 整图捕获恢复；
  - 严守 TSL 与 Metal 红线：双占位纹理独立 `uuid` 防 `TextureNode.getUniformHash()` 别名、所有分支前 `.toVar()`、按像素分叉内零隐式导数、三阶段 Metal 纹理各自 `≤ 16`、单 pass 错误不误伤 `TraceBase`。
