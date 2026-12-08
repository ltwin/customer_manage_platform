# Tasks

## 1. 光追底座最小可见性与动态光源表

- [ ] 1.1 新增 `frontend/src/creative-scene/render/trace/visibility.ts` 并更新 `collect.ts`、`tables.ts`、`hit.ts`、`base.ts`：`collect.ts` 采集 `mesh.castShadow`；`tables.ts` 将其写入 `row(MAPS_AT + 2).y`（零字节增容并纳入 `restyle()` 比较键）并在 `setLights()` 维护 `lightIndexOf(light)`；`visibility.ts` 抽出无 LTC/PMREM/DFG/预设 `Switch` 绑定的 `visibilityOps(layer, tables)`（含有限段 `d ≤ 1 mm` 空区间与零向量守卫、`respectCastShadow` 透明穿透及同源 `tableLight`/`areaLight`），`hit.ts` 直接复用且既有反射/探针行为不变；`base.ts` `onError` 排除 `\btraced_shadow_mask\b`。完成判据：`tsc -b`、`creative-scene-trace.test.ts` 与新增单测全绿。

## 2. 逐像素追踪公共底座与 Fragment MRT 阴影遮罩

- [ ] 2.1 新建 `frontend/src/creative-scene/render/traced/{origin,sampling,shadowMask}.ts`：实现预通道像素中心重建与分档 `nGeom` 抬起（`full` 1 mm / `proxy` 3 mm，沿用 `render/depth.ts` 正向深度）、显式 `sampleIndex = max(k, 0)` 驱动的 Cranley-Patterson 位移 R2 确定性采样（`size = 0` 对所有种子恒定），以及 `ShadowMaskNode`（线性 `RGBA8Unorm` 1/2 附件按投射灯数构建、命名 `traced_shadow_mask`、`watchPipeline = true`、按遍历序动态 `ivec4[2]` 槽位表与平滑法线 `n` 地平线早退 + 无二次 `nGeom` 截断终结线）。完成判据：`tsc -b` 与 `frontend/scripts/creative-scene-traced-shadows.test.ts` 底座/采样/槽位/WGSL 单测全绿。

## 3. 实时 GI 阴影接入、J6 隔离降级与整图级恢复

- [ ] 3.1 更新 `frontend/src/creative-scene/render/giSplit.ts` 与 `realtimeGI.ts`：建立渲染器级 `TracedShadowBinding`（两张独立 `uuid` 1×1 白占位 `DataTexture` 包装为稳定 `TextureNode` 防别名）与 `TracedShadowLightingPass`（`contextFor` 基于 `super.contextFor` 按 `PassContext` 缓存、`getShadow` 按遍历序分配槽 `0..7` 且不透明 GI 材质零阴影深度图、保留玻璃/半透明阴影贴图与 W5 体积 RGB 表面透射率）；在外层节点图显式声明 `prepass → shadowMask → lit` 顺序、`needsGeomNormal = Boolean(options.world || options.tracedShadows)`、保留 `prepass` 光照以保 `VolumeNode`、`lit` `base` 显式 `UnsignedByteType + SRGBColorSpace`，并按 `shadowMask.hasLight(mainLight())` 精准关闭 `SSSNode` 接触阴影。完成判据：`tsc -b`、`creative-scene-gi.test.ts` 与 `creative-scene-traced-shadows.test.ts` 上下文/防别名/通道绑定单测全绿。
- [ ] 3.2 更新 `frontend/src/creative-scene/render/{gpu,sceneRenderer,engines}.ts`、`host/render.ts`、`SceneEditor.tsx`、`state/sceneStore.ts`、`panels/RenderPanel.tsx`：`gpu.ts` 同时在 `createRenderPipeline` 与 `_pipelines.getForRender` 缓存命中处登记受监视管线、追加轻量验证作用域栅栏暴露 `waitWatchedPipelines()` 并按 `traced_shadow_mask` 隔离未捕获错误；`SceneRenderer` 将 `tracedShadows` 纳入 `Look`/`keyOf`/`shapeOf`、在绘制前检测失败并锁存设备级禁用（绝不调 `trace().fail(true)`）、重建降级管线清零累积与反射历史并暴露 `exportGeneration`/`shadowFallbackActive`/`checkFallback()`；`host/render.ts` 将整图重试覆盖至 `g.capture()` 之后经 `waitWatchedPipelines()` 校验（共享总预算 `2 * frames`，耗尽报错）；`engines.ts` 更新 `worldNs = 14`（保持 `slack = 8` 与 `PICTURE_AFTER_WARMUP = 'update'`）；`Shooter.shadowFallback` 驱动 `RenderPanel` 显示一般性非技术提示。完成判据：`tsc -b`、`creative-scene-builds.test.ts`（含 5 时点失败注入/延迟校验/中止/耗尽单测）与 `make check-frontend` 全绿。

## 4. 本机 Metal GPU 全量验证与验收收口

- [ ] 4.1 扩展 `frontend/scripts/creative-scene.e2e.mjs` 新增 Q4 本机 Metal 验证套件，串行完成 AC-Q4-2（冷首图与异机位/重排灯/`4 → 5 → 8` 投射灯第二图、`probesOff` 仅 `trace` 就绪、`prepass → shadowMask → lit` 顺序、不透明 `depthTex = 0`、三阶段 `≤ 16` 纹理、0 GPU 校验错误、跨图零泄漏）与 AC-Q4-3（`hard-surface-closeup`/`grounded-objects`/`area-studio` 1024-sample 无偏参考对照、85 m 远影、第 2 档仅代理 `lift = 3 mm`、64 段光滑圆柱与凹倒角终结线、架空 `plane@1`、`d ≤ 1 mm` 极近点光、`clip` 镂空后带实心物），并产出并排对比图供 owner 目视确认。
- [ ] 4.2 在本机 Metal WebGPU 串行完成 AC-Q4-4（冷启动纯不透明 + W5 体积开/关 `cast_shadow` 双向阴影、透明背景 PNG 空天空精确零与双次导出 `maxChDiff = 0`、强制 WebGL2 零回归、注入真实 `traced_shadow_mask` 失败与共享缓冲失败验证单 pass 隔离/完整重出/渲染面板提示、64f/16f 噪点实测）与 AC-Q4-5（M4 Pro 2K 64f / 1K 16f / 2000 万面压力完整 `shoot()` 与 2× 视口暖交互帧时实测），汇总结果至 `discovery/research/q4-verification.md` 并保持 `make check-frontend` 全绿。
