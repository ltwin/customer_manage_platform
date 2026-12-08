# Q3 穿刺原型归档（`scene-traced-lighting-spike`）

本目录保存 Q3 有界技术穿刺（2026-12-08，Apple M4 Pro WebGPU Metal）的全部原始原型与驱动脚本。为严格守住 Q3「零产品代码改动（AC-Q3-6）」约束，原型在实测完成后已从前端临时开发目录整体 `git mv` 归档至此，`frontend/src/`、`frontend/package.json`、`backend/` 与 `.lti/contracts/` 对 `develop` 零 diff。

## 原始路径与文件说明

| 归档路径 | 实测期临时路径 | 职责 |
|---|---|---|
| `spike-traced-lighting.html` | `frontend/spike-traced-lighting.html` | 开发服务器专用入口页；在 WebGPU 初始化前拦截 `GPUDevice.prototype.createShaderModule` 审计 WGSL `@binding` 纹理与 storage buffer 数量，并支持 `?cold=1` 冷缓存盐 / `?forceWebGL=1` / `?reversedZ=1` |
| `traced-lighting/main.ts` | `frontend/spike/traced-lighting/main.ts` | 暴露 `window.__spike.{smoke, runTrack1, runTrack1Fixups, runTrack2, runTrack2Fixups, runTrack3, runTrack4, runTrack5}` |
| `traced-lighting/common.ts` | `frontend/spike/traced-lighting/common.ts` | 参考场景加载（含真封闭 2 cm `dark-room` 构造）、R3F `ShotScene` 装配、`TraceBase` 与 `ProbeVolume` 预热（`await probes.compiled()`）、WGSL 分阶段统计、GPU 计时与 Float/HalfFloat 读回 |
| `traced-lighting/traceProto.ts` | `frontend/spike/traced-lighting/traceProto.ts` | Q4/Q5 拟沉淀到 `render/trace/hit.ts` 的最小公共原语原型：`occludedWithin`、`traceLightVisibility`、`buildShadowLightMapping`、`gatherOne`（含 `bounce2ViewMode: 'hitNormal'` 拐角防穿墙修复） |
| `traced-lighting/tracks/shadows.ts` | `frontend/spike/traced-lighting/tracks/shadows.ts` | 组 1：`builder.context.getShadow` 接入点、满预算三阶段 `≤ 16` 纹理、片元 vs Compute 阴影遮罩、1024-sample 无偏参考与第 2 档 `blob-00`/`knot-15` 代理自阴影 |
| `traced-lighting/tracks/finalGather.ts` | `frontend/spike/traced-lighting/tracks/finalGather.ts` | 组 2：Final Gather 片元 vs Compute、六场景参数矩阵（K / 原始 vs 代理 / 限距 / SS+BVH / 双边滤波 / `envMip` / `ao` / 二跳偏移）、`seen`+`composite` 双路供给 |
| `traced-lighting/tracks/reversedZ.ts` | `frontend/spike/traced-lighting/tracks/reversedZ.ts` | 组 3：`reversedDepthBuffer: true` 全模式兼容性矩阵、`2–250 m` 深度重建精度、`render/depth.ts` 语义与 WebGL2 `EXT_clip_control` 检查 |
| `traced-lighting/tracks/viewportSwitch.ts` | `frontend/spike/traced-lighting/tracks/viewportSwitch.ts` | 组 4：候选 S1 预构建双管线冷/暖零重编译切换、编辑清零无残影、候选 S2 评估、原生 DPR 1..64f 收敛曲线与运动期半分辨率 FG 对照 |
| `traced-lighting/tracks/benchmarks.ts` | `frontend/spike/traced-lighting/tracks/benchmarks.ts` | 组 5：M4 Pro 全部 9 个参考场景与 20M 面 / 2000 实例 `scene-stress` 交互帧时、2K 分段拆解与 1K `render_view` 基准测试 |
| `traced-lighting/measure.mjs` | `frontend/spike/traced-lighting/measure.mjs` | Playwright Headless Metal 串行驱动，输出 JSON 与对照图至 `discovery/research/data/` |

## 如需重新复现

```bash
# 1. 将本目录原型临时还原回 frontend/（切勿提交到产品分支）
cp discovery/research/prototype/spike-traced-lighting.html frontend/
cp -R discovery/research/prototype/traced-lighting frontend/spike/

# 2. 启动前端 Vite 开发服务器（端口 5191）
cd frontend && ./node_modules/.bin/vite --port 5191 --strictPort

# 3. 严格单进程串行运行各组穿刺（勿并发 Chromium GPU 进程）
node spike/traced-lighting/measure.mjs --track 1 --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 1Fixups --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 2 --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 2Fixups --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 3 --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 4 --cold --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 4 --url http://localhost:5191
node spike/traced-lighting/measure.mjs --track 5 --url http://localhost:5191
```
