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

Q1（`scene-gi-sharpness-aa`）是已批准 Epic `scene-render-quality`（基线 v1，`designBinding.version = 1`）的第一个 P0 串行子项，优先攻克当前实时 GI（`realtime_gi`）最直观的两类显性画质痛点，并为全 Epic 固化改前基线与深度语义基础：

1. **画面明显发糊**：视口在 `realtime_gi` 下硬编码 `pixelRatio: 1`（[Viewport.tsx](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/Viewport.tsx#L1609)，Retina 2× 屏像素量仅 1/4），叠加 `TRAANode` 单点双线性历史涂抹、RGB 空间方差裁剪与缺少 RCAS 锐化；导出图在 64 帧累积前仍先走 TRAA 与反射 8-tap Vogel 强空间降噪（`RecurrentDenoiseNode`），白白损失真 SSAA 锐度与微表面反射细节。
2. **面光源自阴影斜条纹**：[shadowFilter.ts](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/lightModel/shadowFilter.ts#L314) 中工作台与实时 GI 共享的 `cubePCSS` 使用固定深度余量、缺少接收面坡度缩放，近景硬表面掠射角出现规律斜条纹。

本子项先清糊、消条纹并固化 3 个新参考场景的改前基线，确保后续 Q2（探针止漏）与 Q3–Q6（逐像素追踪）有可对照基线且不被模糊掩盖细节。

## What Changes

1. **改前基线与 3 个新参考场景固化（开工第一步，改动任何渲染代码前完成）**：
   - 在 `frontend/scripts/fixtures/scene-reference/` 新增 `grounded-objects.json`（「落地物件」）、`hard-surface-closeup.json`（「硬表面近景」，含斜条纹 ROI 与小间距掠射接触阴影 ROI）、`color-bleed-detail.json`（「渗色与细纹理」），并在 `gi-regions.json` 登记测量 ROI；
   - 补齐 `creative-scene.e2e.mjs` 的首次冷启动运动窗口采集，在 `discovery/research/q1-baseline.md` 留存改前同机位、同曝光、同分辨率与 ROI 的 2× 视口冷/暖运动帧时、2× 视口截图与 2K 导出基线（覆盖 3 个新场景与既有关键场景）。
2. **导出与 `render_view` 真 SSAA（绕过 TRAA 混合与反射强空间模糊）**：
   - 新增确定性 64 点 `Halton(2, 3)` 序列与同步抖动辅助（`render/jitter.ts`），在 `SceneRenderer.draw` 执行 `final && accumulate && gi` 实际绘制前锁存一份共享的零基有效样本序号 `k = drawnExportFrames - settleWarmup`（`k < 0` 仅稳定，`k = 0` 覆写累积目标，`k > 0` 权重 `1 / (k + 1)`），`k >= 0` 时写入未抖动 `velocity` 投影并施加 `camera.setViewOffset`，在 `try/finally` 内成对复原，避开 `EventNode` 冷首帧漏注册缺陷；
   - `AccumulateNode`（`render/sceneRenderer.ts`）增加 `reset()` 与外部共享 `k` 驱动；将导出稳定帧常量从视口 `convergeFrames`（12 帧）独立出来；导出与 `render_view` 绕过 TRAA 递归历史混合（且不访问 `color._previousDepthNode`），直入等权平均累积；
   - 导出与 `render_view` 绕过反射 `RecurrentDenoiseNode` 强空间模糊，为多反弹历史定义独立固定 `RGBA16F` RT 协议（写入 `(reflect.rgb, 显式衰减 alpha ∈ (0,1])`，保留原始 `reflect.a` 射线长度供 `cover` 判定，同时覆盖有追踪 `ssrTrace` 与无追踪上游 `ssr`），并在 U2 实测对比「固定原始历史 / 高粗糙度纯空间固定噪声滤波 / 关闭出图多反弹」。
3. **视口清晰度升级与跨 pass 分辨率解耦（先测方案 B，未达帧时门槛再起方案 A 原型）**：
   - 解除 `Viewport.tsx:1609` 的 `pixelRatio: 1` 硬锁，按完整节点图解耦各 pass 分辨率：`SSGINode.js`（严格 `// fork:` 块，仅在 `setSize` 内缩放一次）与 `probeLight`、`SSRTraceNode`、`SSSNode` 保持 1× CSS（`1 / dpr`），`VolumeNode` **保持既有半 CSS（`0.5 / dpr`）基线不膨胀**；
   - **分阶段门控（Epic U1）**：优先实现并实测低侵入的**方案 B（原生 DPR `prepass`/`lit`/`seen`/`aside`/`SharpTRAANode` + 1× CSS 重效果 + 半 CSS 体积）**——升级有符号归一化 5-tap Catmull-Rom（对重建结果做 3×3 邻域抗振铃裁剪）+ YCoCg / 透明 4D 裁剪，并对低分 SSR 上采样做轮廓防串扰处理；若方案 B 在 M4 Pro 2× 屏满足清晰度且冷/暖运动帧时不退化，则直接锁定方案 B（免维护 3 个重型上游节点 fork 与材质 `mipBias` 隔离）；**仅当方案 B 帧时超标时**再启动**方案 A 原型**（移除跨帧 lock 的本地修复版 `TAAUNode` + CSS 格网同步的 `TemporalReprojectNode`/`RecurrentDenoiseNode` + 严格隔离的颜色贴图 `mipBias`）做 A/B 对照并清理落选代码；
   - 明确视口重绘计数（`drawn.count = 0`）与**离散历史作废**（切换 `cameraId`、时间线 seek、播放态切换、场景编辑、输出/输入尺寸变化）解耦，同步覆盖存活的 `built`/`next` 双管线 AA 与重投影/降噪历史。
4. **预乘安全、防除零的温和 RCAS 与透明全链路保护**：
   - 在 AgX `renderOutput`（输出预乘 sRGB）之后、视口 Gizmo 叠加之前接入本地封装的 `SafeSharpenNode`（基于 `three 0.186.1` `SharpenNode.js`，按 `con = exp2(-sharpness)` 将温和锐化校准在 `sharpness ≈ 1.5 ~ 2.0`），补齐纯黑/纯白零分母守卫；
   - 透明模式（`transparent_background = true`）严格保证空像素精确 `vec4(0)`、接触空天空的轮廓旁路锐化、有效半透明邻域在安全反预乘后的直色空间执行 RCAS 并钳位 `[0,1]` 重预乘，确保恒色变覆盖率边缘不溢出亮边且 `0 ≤ rgb ≤ alpha` 恒成立；`render_view` 照旧忽略透明开关。
5. **统一深度语义辅助函数**：
   - 新增 `render/depth.ts` 约定原始设备深度、近远比较深度与 view-Z 三种用途，并接入 `realtimeGI.ts` 的背景判定、雾 view-Z 与 `aside` 叠加比较（正向深度下行为等价，为 Q3 Reversed-Z 验证铺路）。
6. **公共 `cubePCSS` 坡度深度余量修复与 `lightModelVersion` 递增**：
   - 在 `render/lightModel/shadowFilter.ts` 为 `cubePCSS` 增加沿接收面几何法线与光线夹角近似缩放的自适应深度余量（工作台与实时 GI 共享生效，以斜条纹 ROI 与小间距掠射接触 ROI 双通过的最小上限系数校准，不照搬 `mapPCSS` 的 `MAX_SLOPE = 20`）；
   - 遵循现行 `data: 光源尺寸`「渲染指纹」契约，在同次提交将 `backend/internal/creativescene/fingerprint.go` 的 `lightModelVersion` 从 `lights-v2` 升至 `lights-v3` 并补全指纹单测。

> **契约交付映射**：`delivers: []`（不交付 Epic 目标契约；`data`/`architecture`/`patterns` 目标增量统一在 Q6 交付。Q1 新增的 fork 与结构守卫先以单测固化，最终随 Q6 写入 `patterns`）。

## Acceptance Criteria

**AC-Q1-1 改前基线固化**
- **WHEN** Q1 进入实现修改任何渲染源码前，**THEN** 3 个新参考场景（`grounded-objects`、`hard-surface-closeup` 含斜条纹与小间距接触 ROI、`color-bleed-detail`）及 `gi-regions.json` 已提交为 e2e 固定夹具，并在 `discovery/research/q1-baseline.md` 记录同机位/曝光/分辨率/ROI 的改前 2× 视口冷/暖运动帧时、2× 视口截图与 2K 导出基线。

**AC-Q1-2 视口清晰度与运动帧时不退化**
- **WHEN** 在 2× HiDPI 屏幕上切到实时 GI 最终渲染模式浏览 `color-bleed-detail` 与 `hard-surface-closeup`，并验证连续 orbit/播放与离散切镜/编辑，**THEN** 视口不再因 `pixelRatio: 1` 产生 CSS 200% 拉伸模糊，高频纹理与斜边显著变锐且无过度锐化振铃，连续旋转保留正常时域稳定、离散切镜无残影，冷/暖运动帧时相对改前基线不变差（在测量误差内）。

**AC-Q1-3 导出与 `render_view` 真 SSAA 与反射锐度**
- **WHEN** 导出 2K 实时 GI `lit` 图（64 帧）与 `render_view`（16 帧）并对照改前基线，**THEN** 经单测与实际管线验证 `warmup = 0/2`、冷首帧至末次 `capture` 的全部 64/16 个不同 Halton 亚像素投影与 `1/(k+1)` 累积权重真实生效并成对复原，斜边呈现真实亚像素平滑过渡，0.12~0.6 粗糙度金属与镜中镜反射清晰无负值/斑点闪烁，平坦区无新增成块噪点，owner 并排对照确认「发糊问题已解决」。

**AC-Q1-4 透明背景与零 NaN 完整保护（含 RCAS 开启实测）**
- **WHEN** 在**开启 `SafeSharpenNode` 锐化**的视口与 2K `transparent_background = true` 导出中渲染含玻璃、DOF、恒色变覆盖率边缘、纯黑/纯白高对比边缘与空天空的场景，并读回像素及黑白底复合检查，**THEN** 空天空保持精确 `rgba(0, 0, 0, 0)`、恒色变覆盖率边缘保持恒色且所有像素满足 `0 ≤ rgb ≤ alpha` 无黑白镶边、纯黑/纯白邻域零 NaN；`render_view` 仍忽略透明开关。

**AC-Q1-5 公共 `cubePCSS` 消除面光源斜条纹、守住接触阴影与指纹过时范围**
- **WHEN** 在实时 GI 与工作台渲染 `hard-surface-closeup` 与 `area-studio`（覆盖球形灯、矩形/椭圆面光源、双面薄板与两种接收距离），**THEN** 曲面与掠射角侧面不再出现规律性自阴影斜条纹且小间距接触阴影 ROI 无明显漏影悬浮，owner 对照确认通过。
- **WHEN** `lightModelVersion` 升至 `lights-v3` 后检查画布导出图过时状态，**THEN** 含灯光或程序化/物理天空场景的已有 `lit` 导出（工作台与实时 GI）变为 `stale`、重导后恢复 `current`；`clay`、`line` 与无灯光纯色/HDRI 场景保持 `current`。

**AC-Q1-6 确定性、WebGL2 兼容、Metal 资源红线与守卫单测**
- **WHEN** 在默认 WebGPU 隐藏标签页连续两次导出同一场景多台摄像机，**THEN** 两次结果严格逐像素相同；强制 WebGL2 兼容用例通过胜出 AA 与无追踪层导出历史验证；本机 Metal GPU 实跑视口（含辅助对象、体积、透明背景）与导出，各阶段纹理绑定严格 ≤ 16 且无分叉 NaN；`make check-frontend`（已包含 `test-frontend`、`unfork` 与上游结构守卫）及 `make check-go PKG=./internal/creativescene/...` 全绿，合回前主检出 `make check-merge` 通过。

## Impact

- **前端渲染与视口**：`frontend/src/creative-scene/Viewport.tsx`、`host/render.ts`、`render/{realtimeGI,sceneRenderer,engines,jitter,depth}.ts`、`render/nodes/{SSGINode.js,SSGINode.d.ts,TransparentTRAANode.js,SafeSharpenNode.js,SafeSharpenNode.d.ts,SharpTRAANode.js}`（仅当方案 B 未过帧时门槛时才引入方案 A 节点与 `materials/instances.ts` 局部隔离）、`render/lightModel/shadowFilter.ts`。
- **后端渲染指纹**：`backend/internal/creativescene/{fingerprint,fingerprint_internal_test}.go`（遵循现行 `data: 光源尺寸` 契约递增 `lightModelVersion`，不改快照 schema 与 HTTP API）。
- **测试与夹具**：`frontend/scripts/fixtures/scene-reference/`、`frontend/scripts/creative-scene-gi.test.ts`、`frontend/scripts/creative-scene.e2e.mjs`。
- **继承 Epic 契约**：绑定 `scene-render-quality` v1 设计条目，本子项不交付 Epic 目标契约（`delivers: []`）。

## Risk Notes

- **性能敏感（`perf-sensitive`）**：视口从 `pixelRatio: 1` 提升到原生 DPR 若漏掉任一全屏效果缩放（尤其是 `SSGINode` 或误将半 CSS 的 `VolumeNode` 抬到 1× CSS），帧时可能退化 3~4 倍；通过在 Q1 明确完整节点尺寸表、先实测低侵入方案 B 再决定是否需要方案 A 来控制风险。
- **影响面广（`broad-impact`）**：公共 `cubePCSS` 改动同时影响工作台与实时 GI 的面光源/球形灯阴影，并触发含灯或程序化/物理天空场景旧 `lit` 导出过时；透明背景预乘 RCAS、WebGL2 兼容路径与导出确定性触及既有契约，须在 Metal GPU 实机读回像素验证。
- **未决事项（实施期实测拍板，不阻塞当前批准）**：Q1-U1（方案 B 是否直接满足帧时门槛，否则启动方案 A 对比）、Q1-U2（导出固定原始反射历史 vs 高粗糙度纯空间滤波 vs 关闭多反弹，及导出端是否叠极轻 RCAS）、Q1-U3（`cubePCSS` 双 ROI 校准后的最小 `CUBE_MAX_SLOPE` 上限）均已在 `design.md` 定义清晰判据与回退边界。
