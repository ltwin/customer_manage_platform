# Tasks

## 1. 改前基线与参考场景固化（开工前零渲染源码改动）

- [ ] 1.1 在 `frontend/scripts/fixtures/scene-reference/` 新增 `grounded-objects.json`、`hard-surface-closeup.json`（含曲面斜条纹与小间距掠射接触阴影对象）、`color-bleed-detail.json` 并在 `gi-regions.json` 登记测量 ROI（含斜条纹 ROI 与小间距接触 ROI）；夹具可被现有加载器正常解析加载
- [ ] 1.2 在 `frontend/scripts/creative-scene.e2e.mjs` 补齐冷启动首次运动窗口采集与显式 3 场景基线运行支持，在改动任何渲染源码前于本机 Metal GPU 采集改前 2× 视口冷/暖运动帧时、2× 视口截图与 2K 导出基线及 ROI，写入 `discovery/research/q1-baseline.md`

## 2. 独立基础原语与单测底座

- [ ] 2.1 新增 `frontend/src/creative-scene/render/jitter.ts`（64 点 `Halton(2, 3)` 与同步 `try/finally` `withExportJitter`）与 `frontend/src/creative-scene/render/depth.ts`（`isSurfaceDepth`、`isNearerOrEqual`、`rawDepthToViewZ`），并在 `frontend/scripts/creative-scene-gi.test.ts` 补齐抖动序列、未抖动 `velocity` 投影复位与深度语义单测且全绿
- [ ] 2.2 新增 `frontend/src/creative-scene/render/nodes/SafeSharpenNode.js` 及 `.d.ts`（修复 `SharpenNode.js:211-212` 纯黑/纯白除零，透明模式空像素精确零、空天空轮廓旁路、有效半透明安全反预乘直色 RCAS 并钳位重预乘，按 `con = exp2(-sharpness)` 校准），并在 `creative-scene-gi.test.ts` 通过纯黑/纯白零 NaN、恒色变覆盖率 `(0.5, 0.25)` 与 WGSL 结构守卫单测
- [ ] 2.3 新增 `frontend/src/creative-scene/render/nodes/SharpTRAANode.js`（继承 `TRAANode`，实现有符号归一化 5-tap Catmull-Rom + 3×3 邻域抗振铃裁剪 + 不透明 YCoCg / 透明 4D 预乘裁剪 + `resetHistory()`）并与 `TransparentTRAANode.js` 协同，在 `creative-scene-gi.test.ts` 通过上游结构与透明 4D 守卫单测

## 3. 公共 `cubePCSS` 坡度自适应余量与渲染指纹同步

- [ ] 3.1 在 `backend/internal/creativescene/fingerprint.go` 将 `lightModelVersion` 从 `"lights-v2"` 升至 `"lights-v3"`，更新 `fingerprint_internal_test.go` 的 `pinned[PassLit]`、保留 `beforeCubePcssSlope` 回归锚点并补充物理天空与无灯 HDRI 的 v2→v3 过时范围测试，`make check-go PKG=./internal/creativescene/...` 全绿
- [ ] 3.2 在 `frontend/src/creative-scene/render/lightModel/shadowFilter.ts` 为 `cubePCSS` 增加坡度近似自适应深度余量，在 `creative-scene-gi.test.ts` 补齐单测，并于工作台与实时 GI 实测 `hard-surface-closeup` / `area-studio`（球形灯、矩形/椭圆面灯、双面薄板、近/远两距）校准最小 `CUBE_SLOPE_WEIGHT` / `CUBE_MAX_SLOPE` 使斜条纹消失且小间距接触 ROI 无漏影悬浮

## 4. 导出真 SSAA 与反射历史协议接入

- [ ] 4.1 在 `frontend/src/creative-scene/render/engines.ts` 拆分独立导出稳定帧常量 `exportWarmupFrames`（保留视口 `convergeFrames('realtime_gi') = 12`），在 `render/sceneRenderer.ts` 为 `AccumulateNode` 增加 `reset()` 与共享 `k` 驱动、在 `SceneRenderer.draw` 同步锁存 `k` 并调用 `withExportJitter`，核对 `host/render.ts` 末次 `capture()` 时序对齐，在 `creative-scene-gi.test.ts` 验证 `warmup = 0/2`、冷首帧至末次 `capture` 的投影与 `1/(k+1)` 权重
- [ ] 4.2 在 `frontend/src/creative-scene/render/realtimeGI.ts` 接入 `render/depth.ts`，在 `final + accumulate` 路径绕过 TRAA（不访问 `color._previousDepthNode`）与 `specDenoised`，实现固定 `RGBA16F` 纹理 `rawReflectHistory` 协议（写入 `(reflect.rgb, 显式衰减 alpha)`、保留 `reflect.a` 供 `cover`，覆盖 `ssrTrace` 与上游 `ssr`），并在 Metal GPU 上完成 U2 实测（固定历史 vs 高粗糙度纯空间滤波 vs 关闭多反弹、1px 镜边二跳对齐、64f/16f 噪点与锐度）锁定最终分支

## 5. 视口清晰度方案 B 接入、RCAS 挂载与帧时门控

- [ ] 5.1 在 `frontend/src/creative-scene/render/nodes/SSGINode.js`（严格 `// fork:` 块，仅在 `setSize` 内单次缩放并同步更新 `_resolution`、RT、`_halfProjScale`）及 `SSGINode.d.ts` 增加 `resolutionScale` 支持，确保 `creative-scene-gi.test.ts` 的 `unfork` 单测全绿
- [ ] 5.2 按完整分辨率解耦表（保持 `VolumeNode` 半 CSS `0.5 / dpr` 基线、1× CSS 重效果、原生 DPR `prepass`/`lit`/`seen`/`aside`/`SharpTRAANode` 与轮廓感知 SSR 上采样）接入 `Viewport.tsx`（解除 `pixelRatio: 1` 硬锁，透传 `effectPixelRatio: 1` 与离散历史作废）、`realtimeGI.ts` 与 `sceneRenderer.ts`（双管线 `built`/`next` 同步 resize 与一次性历史失效、AgX 后接 `SafeSharpenNode` 并接管输入 RTT 释放），在 M4 Pro 2× 屏实测方案 B 冷/暖运动帧时与清晰度（写入 `discovery/research/q1-aa-ab.md`；仅当帧时超标时才启动方案 A 原型比选并清理落选代码）

## 6. 端到端实机验证与收口

- [ ] 6.1 在本机 Metal GPU 跑通全部 Q1 验收项：2× 视口清晰度与连续 orbit/离散切镜回归、开启 RCAS 的透明背景视口与 2K PNG 像素读回及黑白底复合、默认 WebGPU 隐藏标签页多机位严格逐像素确定性（`assert.deepEqual`）、强制 WebGL2 兼容用例与 Metal 16 纹理红线；跑绿 `make check-frontend` 与 `make check-go PKG=./internal/creativescene/...`，整理改前/改后并排对照图交 owner 验收
