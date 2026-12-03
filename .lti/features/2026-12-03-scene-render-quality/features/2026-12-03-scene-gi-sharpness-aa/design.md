# Change 详细设计：Q1 `scene-gi-sharpness-aa`

## 继承的设计

- 继承已批准 Epic **`scene-render-quality` 基线 v1**（`designBinding.version = 1`，绑定条目：`设计上下文`、`领域模型与业务规则`、`架构设计`、`技术选型`、`关键机制`、`验证与交付`；`delivers: []`）。
- 审计与源码依据：`../../discovery/research/gi-blur-leak-and-lumen-gap.md`。
- 本子项只负责 **Q1 局部代码详细设计与实测决策门控**（改前基线固化、导出同步抖动与固定纹理反射历史协议、视口清晰度「方案 B 优先、方案 A 兜底」与全链路分辨率解耦、预乘安全防除零 RCAS、统一深度辅助语义、公共 `cubePCSS` 双 ROI 校准坡度余量与 `lightModelVersion` 升至 `lights-v3`）；不重复抄写 Epic 共享架构与选型。

## 领域模型与业务规则

本子项不新增场景文档字段或后端领域实体，只在渲染端引入两个轻量运行时值对象/状态：

1. **每图采样阶段划分与共享零基序号（承接 Epic J3）**：
   - `probeWarmup`：探针体冷启动预热帧（`PROBE_WARMUP = 64`，在 `creative-scene/host/render.ts` 中独立推进 GPU 帧号，不绘制也不推进 `AccumulateNode`）；
   - `settleWarmup`（`exportWarmupFrames`，与视口 `convergeFrames('realtime_gi') = 12` 严格解耦）：单图绘制开始前跳过累积的时域稳定帧数（启用固定原始反射多反弹历史时为 `2`，关闭多反弹时为 `0`）；
   - `k = drawnExportFrames - settleWarmup`（在 `SceneRenderer.draw` 入口同步锁存一次并由抖动与 `AccumulateNode` 共同消费）：
     - `k < 0`：不施加相机抖动，仅推进历史稳定，`AccumulateNode` 不累积；
     - `k = 0`：施加 `HALTON_64[0]`，`AccumulateNode` 直接覆写累积目标（`weight = 1`）；
     - `1 <= k <= N - 1`（导出 `N = 64`，`render_view` `N = 16`；最后一次 `capture()` 绘制 `k = N - 1`）：施加 `HALTON_64[k % 64]`，`AccumulateNode` 等权平均（`weight = 1 / (k + 1)`）。
2. **深度语义三角色（承接 Epic 关键机制 6）**：
   - `rawDepth`：深度纹理原始采样值（`[0, 1]`）；
   - `nearer-compare`：前景/背景判定与遮挡先后比较（通过 `isSurfaceDepth` / `isNearerOrEqual` 显式路由，禁止硬编码 `depth < 1` 或 `a <= b`）；
   - `viewZ`：视图空间深度，统一委派 Three r186 已自动适配反向深度的 `perspectiveDepthToViewZ`（严禁调用前预反转深度；注意 `TAAUtils.sampleCurrentDepth` 为排序在局部做了规范化，其输出不可再作为原始深度传给 `rawDepthToViewZ`）。
3. **公共灯光模型指纹规则**：沿用现行 `.lti/contracts/data.md`「光源尺寸·渲染指纹」与 `backend/internal/creativescene/fingerprint.go:30-34,113-175`，修改共享 `cubePCSS` 阴影画面时同次提交将 `lightModelVersion` 从 `"lights-v2"` 升至 `"lights-v3"`。

## 模块职责与协作

```mermaid
flowchart LR
  subgraph Viewport["视口 (interactive · 方案 B 主路径)"]
    VP[Viewport.tsx<br/>pixelRatio = dpr · effectPixelRatio = 1<br/>离散历史作废] --> SR1[SceneRenderer<br/>built/next 同步尺寸与复位]
    SR1 --> GI1[realtimeGI<br/>原生 DPR prepass/lit/seen/aside<br/>1× CSS SSGI/SSR/probeLight/SSS<br/>0.5× CSS VolumeNode]
    GI1 --> AA1[SharpTRAANode<br/>5-tap Catmull-Rom + YCoCg / 透明 4D]
    AA1 --> TM1[AgX 预乘 sRGB → SafeSharpenNode RCAS]
    TM1 --> OV1[OVERLAY_LAYER Gizmo 原生 DPR]
  end

  subgraph Export["导出 / render_view (final + accumulate)"]
    HR[host/render.ts<br/>每图独立 SceneRenderer<br/>warm → prepare → N-1 次 draw → capture] --> SR2[SceneRenderer.draw<br/>同步锁存 k · try/finally 施加/复位 Halton64]
    SR2 --> GI2[realtimeGI<br/>跳过 TRAA · 绕过 specDenoised<br/>固定 RGBA16F rawReflectHistory 协议]
    GI2 --> ACC[AccumulateNode<br/>共享 k · k=0 覆写 · k>0 等权 1/(k+1)]
    ACC --> TM2[AgX → 可选轻度 SafeSharpenNode]
  end
```

| 模块 | 新增/变更职责 | 非职责 |
|---|---|---|
| `render/jitter.ts`（新建） | 导出确定性 64 点 `HALTON_64` 表与同步包装辅助 `withExportJitter(camera, width, height, sampleIndex, fn)`（负责保存未抖动投影、写 `velocity.setProjectionMatrix`、调 `camera.setViewOffset` 并在 `finally` 复位） | 不注册 `EventNode` 钩子，不做图像混合或历史存储 |
| `render/depth.ts`（新建） | 导出 `isSurfaceDepth`、`isNearerOrEqual`、`rawDepthToViewZ` 三个 TSL 辅助函数 | 不启用 `reversedDepthBuffer`（留待 Q3/Q4） |
| `render/nodes/SafeSharpenNode.js` 及 `.d.ts`（新建） | 基于 `three 0.186.1` `SharpenNode.js`（标注上游版本与行号），修复 `hitMin`/`hitMax` 纯黑纯白除零，透明模式在 `e.a <= 0` 返回精确零、空天空轮廓旁路、有效半透明邻域安全反预乘直色 RCAS 并钳位重预乘 | 不负责色调映射或透明去底 |
| `render/nodes/SSGINode.js` 及 `.d.ts`（修改） | 以严格 `// fork: ... // fork: was ... // fork: end` 块增加 `resolutionScale`（默认 `1`，仅在 `setSize` 内缩放一次并同步更新 `_resolution`、RT 与 `_halfProjScale`），保持 `unfork` 单测全绿 | 不改变 SSGI 算法本身 |
| `render/nodes/SharpTRAANode.js`（新建；若方案 B 帧时超标再临时建方案 A 原型） | 继承 `TRAANode`（同 `TransparentTRAANode` 局部移植 `setup`、继承上游历史资源），升级有符号归一化 5-tap Catmull-Rom + 3×3 邻域抗振铃裁剪 + 不透明 YCoCg / 透明 4D 预乘裁剪，暴露显式 `resetHistory()` | 不承接导出累积路径的抖动 |
| `render/realtimeGI.ts`（修改） | 接入 `render/depth.ts`、`effectPixelRatio` 缩放（`SSGINode`/`SSRTraceNode`/`probeLight`/`SSSNode`，保留 `VolumeNode` 半 CSS）、导出绕过 TRAA（且不访问 `color._previousDepthNode`）与 `specDenoised`、固定纹理 `rawReflectHistory` 写入与销毁、视口接入 `SharpTRAANode` 与离散历史作废入口 | 不修改 `giSplit.ts` 材质拆分逻辑 |
| `render/sceneRenderer.ts`（修改） | `final && accumulate && gi` 绘制入口同步锁存 `k` 并调用 `withExportJitter`；`AccumulateNode` 增加 `reset()` 与共享 `k` 权重控制；`Frame` 增加 `effectPixelRatio` 与离散 `invalidateHistory` 标记，同步作用于存活的 `built`/`next` 双管线；AgX 后、Gizmo 前接入 `SafeSharpenNode` 并接管输入 RTT 释放 | 不改动工作台与白模/线稿着色 |
| `render/engines.ts`（修改） | 新增独立导出稳定帧常量 `exportWarmupFrames`（供 `drawnFrames` 与 `AccumulateNode` 共同引用），保留视口 `convergeFrames('realtime_gi') = 12` 不变 | 不修改收敛模型接口 |
| `host/render.ts`（复用既有边界，按需微调） | 复用每图独立 `SceneRenderer`（`resetFrames` → `warm` → `prepare` → `frames - 1` 次 `draw` → 末次 `capture` → `dispose`）及 `use === 'view'` 强制不透明边界，不新建跨机位广播 | 不改变导出任务队列协议 |
| `Viewport.tsx`（修改） | 将 `pixelRatio: engine === 'realtime_gi' ? 1 : ratio` 改为 `pixelRatio: ratio`，透传 `effectPixelRatio: 1`；仅在离散事件（切 `cameraId`、seek、播放态切换、场景编辑）递送一次性历史失效信号，与 `drawn.count = 0` 解耦 | 不实现着色算法 |
| `render/lightModel/shadowFilter.ts`（修改） | 为 `cubePCSS` 的 `eps` 增加待双 ROI 校准上限的坡度近似缩放因子 | 不改 `mapPCSS` 与光追阴影 |
| `backend/internal/creativescene/fingerprint.go`（修改） | `lightModelVersion` 从 `"lights-v2"` 升至 `"lights-v3"` | 不改 `worldTraceVersion`、快照 schema 或接口 |

## 关键机制

### 1. 导出与 `render_view` 逐帧同步抖动与累积时序（修 P0-2）

- **根因教训**：Three r186 `RenderPipeline.render()` 先遍历 `onBeforePipelineCallbacks` 再执行 `_quadMesh.render()`，而 `EventNode.setup()` 直到首次构建 shader 才向回调数组推入回调；同时 `AccumulateNode.setup()` 未向下传递 `sharedContext` 并在 `updateBefore` 内推进 `frames++`。把抖动挂在 GI 子图的 `EventNode` 钩子上会导致冷首帧漏抖动、且 `RenderPipeline.render()` 的 after 回调无 `finally` 保护。
- **确定性同步时序（`SceneRenderer.draw` + `render/jitter.ts`）**：
  1. `HALTON_64` 预生成 64 组确定性 `Halton(2, 3)` 偏移，范围 `[-0.5, +0.5)` 像素。
  2. 每张图在 `host/render.ts` 中独占一个 `SceneRenderer` 实例，该实例维护单调计数 `drawnExportFrames`（初始 `0`，`reset()` 清零）与固定 `settleWarmup = exportWarmupFrames(engine)`。
  3. 每次 `SceneRenderer.draw` 执行 `final && accumulate && gi` 绘制（含循环中前 `frames - 1` 次 `draw` 与最后一次 `capture()` 内的第 `frames` 次 `draw`）时：
     - **入口锁存一次**：`const k = this.drawnExportFrames - settleWarmup`；将同一 `k` 写入 `AccumulateNode`（`k < 0` 跳过累积、`k === 0` 以 `weight = 1` 覆写累积缓冲、`k > 0` 以 `weight = 1 / (k + 1)` 线性混合）；
     - **同步施加抖动**：仅当 `k >= 0` 时，执行 `camera.updateProjectionMatrix()` → 保存 `_unjitteredProj` → `velocity.setProjectionMatrix(_unjitteredProj)`（复用 `realtimeGI.ts:67-70` 既有未抖动投影覆写）→ `camera.setViewOffset(w, h, jx, jy, w, h)`（`w, h` 为当前输出物理像素尺寸）；
     - **受保护绘制与复位**：在 `try { pipeline.render() } finally { if (k >= 0) { camera.clearViewOffset(); velocity.setProjectionMatrix(null) } }` 中执行，绘制完成后 `this.drawnExportFrames++`。
  4. **帧数对齐**：`engines.ts` 的 `drawnFrames` 与 `AccumulateNode` 共同引用 `exportWarmupFrames`（与视口 `convergeFrames('realtime_gi') = 12` 解耦）。当 `settleWarmup = 0`（无多反弹）时，第 0 次绘制即 `k = 0`（覆写）、第 `N-1` 次 `capture()` 为 `k = N - 1`（权重 `1 / N`）；当 `settleWarmup = 2`（启用原始反射历史）时，前 2 帧无抖动稳定历史、第 2 帧起 `k = 0 .. N-1` 完整覆盖全部 64/16 个 Halton 样本。
  5. **资源所有权边界**：导出绕过 TRAA 时，不构建 `traa`/`transparentTRAA`，因此 `realtimeGI.ts` 绝不访问 `color._previousDepthNode`。

### 2. 导出绕过反射强空间模糊与固定纹理历史协议（修 P0-1，Epic U2）

- **根因教训**：[SSRTraceNode.js:1394,1406,1489](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/nodes/SSRTraceNode.js#L1394) 输出的 `reflect.a` 是**射线长度**（环境 miss 哨兵值 `1e4`），而 [SSRTraceNode.js:1107-1110](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/nodes/SSRTraceNode.js#L1107-L1110) 的 `reprojectHitPointHistory` 计算 `color + history.rgb * (1 - history.a)`（原实现靠 `RecurrentDenoiseNode` 输出时域混合权重 `a ∈ (0,1]` 才成立）；直接拷贝 `reflect.rgba` 会把距离 `3` 或 `1e4` 当成衰减权重导致巨幅负贡献！同时 [realtimeGI.ts:401](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/realtimeGI.ts#L401) 仍依赖本帧原始 `reflect.a < 1e3` 判 `cover`。此外 `setHistory` 在建图时捕获具体的 `.texture` 引用，普通 JS 双缓冲换指针不会自动刷新已编译采样节点。
- **明确 RGBA 协议与固定纹理读写顺序**：
  - 在 `final + accumulate` 模式下**不构建** `specReprojected` 与 `specDenoised`；
  - 若保留导出多反弹：每图持有一张与 SSR 输出同尺寸的**固定** `RGBA16F` RT `rawReflectHistory`（由当前 `realtimeGI` 实例负责 `dispose`），帧 0 读取前显式清黑为 `(0, 0, 0, 1)`，建图时一次性绑定 `reflect.setHistory(rawReflectHistory.texture, vel)`（同时覆盖有追踪层 `ssrTrace` 与无追踪层/WebGL2 上游 `ssr(...)`）；
  - 本帧 SSR 及其消费者（`shaded` / `cover`）均读取原始 `reflect`（保持 `reflect.a` 为射线长度不变）；在本帧渲染末尾的独立写入阶段，将 `vec4(reflect.rgb, RAW_HISTORY_DECAY_ALPHA)`（如 `0.1`，对应 `1 - a = 0.9` 的有界多反弹能量保留，且非有限值钳位至 `0`）拷贝写入 `rawReflectHistory`，供下一帧读取，配合 `settleWarmup = 2` 让镜中镜二跳收敛。
- **U2 实测比选（`mirror-board`、镜中镜、1px 镜边亮线、0.12~0.8 粗糙度金属，检 64 帧与 16 帧）**：
  1. **首选**：固定纹理 `rawReflectHistory`（`settleWarmup = 2`）+ 直接取 `reflect.rgb`；用 1px 镜边亮线实测静态零速度下相邻帧抖动相位的二跳对齐，用 `worldDistance > 1` 与环境 miss (`1e4`) 验证反馈符号恒正；
  2. **粗糙度噪点回退**：若 0.3~0.8 粗糙度在 16 帧 `render_view` 或 64 帧导出残余噪点不可接受，仅对 `roughness > R_raw`（`0.25~0.35`）混入**纯空间固定噪声 `DenoiseNode`**（零跨帧历史模糊），`rawReflectHistory` 仍只写原始 `reflect.rgb`；
  3. **多反弹极简回退（Epic U2 允许）**：若实测关闭导出多反弹（`settleWarmup = 0`，不建 `rawReflectHistory`）在镜中镜观感与稳定度上优于抖动重投影或差异可忽略，可直接采用关闭导出多反弹并省去 2 帧稳定开销。

### 3. 视口清晰度：全链路分辨率解耦表与「方案 B 优先、方案 A 兜底」门控（修 P0-3 + P1-1 + P1-3 + P1-4 + P1-6，Epic U1）

- **完整节点与 RTT 分辨率解耦表（严禁 4× 隐性膨胀，保护既有半 CSS 体积基线）**：

| Pass / 中间 RTT | 方案 B（主路径：原生 DPR 主渲染 + 1× CSS 重效果） | 方案 A（兜底原型：仅当方案 B 帧时超标才建） | 缩放与坐标约定 |
|---|---|---|---|
| `renderer` drawing buffer / Canvas | 原生 DPR（2×） | 原生 DPR（2×） | `Viewport` 透传 `pixelRatio = dpr`，`effectPixelRatio = 1` |
| `prepass`（depth/normal/rough/vel） | **原生 DPR（2×）** | `1 / dpr`（1× CSS） | `PassNode.setResolutionScale()` |
| `lit`（`GILightingPass` 直接光 + 贴图） | **原生 DPR（2×）** | `1 / dpr`（1× CSS） | `PassNode.setResolutionScale()` |
| `SSGINode`（加 `resolutionScale` fork） | `1 / dpr`（1× CSS） | `1 / dpr`（1× CSS） | **仅在 `setSize` 内缩放一次**，同步更新 `_resolution`、RT、`_halfProjScale` |
| `SSRTraceNode` / 上游 `ssr` | `1 / dpr`（1× CSS） | `1 / dpr`（1× CSS） | 复用现有 `resolutionScale` |
| `probeLight` RTT | `1 / dpr`（1× CSS） | `1 / dpr`（1× CSS） | `RTTNode.setResolutionScale()` |
| `SSSNode`（接触阴影） | `1 / dpr`（1× CSS） | `1 / dpr`（1× CSS） | 复用现有 `resolutionScale` |
| `VolumeNode`（`volumes/march.ts:312`） | **`0.5 / dpr`（保持半 CSS！）** | **`0.5 / dpr`（保持半 CSS！）** | 严禁改为 `1 / dpr`（否则 3 张体积 RT 像素量 4× 退化） |
| `TemporalReprojectNode` & `RecurrentDenoiseNode` | **原生 DPR（2×）**（探针开启时仅构建反射链，不建漫反射链） | **必须同步改至 `1 / dpr` CSS 格网**（RT 尺寸、`screenTexel` 整数读取、depth/normal 拷贝范围一致） | 上游硬编码 `drawingBufferSize` 与整数 `textureLoad`；若方案 A 无法低成本对齐则直接终止 A |
| `seen` RTT / `textureOf(aerial)` / `aside`（网格·灯标·机位线）/ `textureOf(picture)`（AA 输入） | **原生 DPR（2×）** | `1 / dpr`（1× CSS，与 `prepass` 同格网供 TAAU 读取） | `RTTNode.setResolutionScale()` / `PassNode.setResolutionScale()` |
| AA / 超分 Resolve | **原生 DPR（2×→2× `SharpTRAANode`）** | **原生 DPR（1×→2× 本地 `TAAUNode`）** | `SharpTRAANode` 继承 `TRAANode`；`TAAUNode` 须过 5 项门槛 |
| `DOF` / `AgX` / `SafeSharpenNode` / `OVERLAY_LAYER` Gizmo | **原生 DPR（2×）** | **原生 DPR（2×）** | `DOF` 输出物理尺寸、blur 保持半尺寸并用归一化 UV 读深度 |

- **为什么优先实测方案 B（低侵入、零上游降噪器 fork、零 `mipBias` 污染）**：
  - 方案 B 无需 fork `TemporalReprojectNode` 与 `RecurrentDenoiseNode`，无共享材质 `mipBias` 跨通道污染（不会影响 `maskShadowNode`、工作台或导出），`prepass`/`lit`/`aside` 全部原生对齐。
  - **方案 B 实施要点**：
    1. `SharpTRAANode` 继承 `TRAANode`（沿用 `TransparentTRAANode` 仅覆写 `setup`、保留 `fragmentNode` 保 alpha 与上游历史资源的模式；同时兼容现有 `realtimeGI.ts:429` 对 `_previousDepthNode` 的释放登记）；
    2. 历史采样升级为**有符号归一化 5-tap Catmull-Rom**（不把负权重逐项截零破坏锐化核），并对重建结果施加 3×3 邻域抗振铃裁剪（不透明路径用 YCoCg 方差裁剪，透明路径沿用 `clipAABB4D` 保证空邻域精确 `vec4(0)`）；
    3. 低分 `SSR` 回填原生 DPR 合成时，对颜色与命中分类做轮廓感知/最近深度双边上采样，避免跨越深度断边线性插值 `reflect.a`（射线长度与 `1e4` miss 哨兵）导致错误 `cover` 镶边；
    4. 若方案 B 在 M4 Pro 2× 屏达到清晰度要求且冷/暖运动帧时不退化，则**直接锁定方案 B**并记录实测数据至 `discovery/research/q1-aa-ab.md`。
- **方案 A 兜底原型准入门槛（仅当方案 B 未过 M4 Pro 帧时门槛时启动）**：
  1. **移除跨帧 lock 附件**（同步改 seed/resolve 输出与附件配置，一次解决双附件 Metal 风险与 `mix(clippedHistoryColor, historyColor, lock)` 绕过透明 4D 裁剪的问题；`TAAUNode` 自管 previous-depth RT，不额外调用 `own(color._previousDepthNode.value)` 防二次释放）；
  2. **黑场/透明除零修复**：`meanLuma` 分母加 `max(meanLuma, float(1e-5))`；
  3. **全 CSS 格网重投影与降噪**：确保 `TemporalReprojectNode` / `RecurrentDenoiseNode` / `prepass` / `seen` / `aside` / `textureOf(picture)` 在非方形、奇数尺寸与 resize 后完全对齐同一 CSS 格网；
  4. **输入像素抖动相位与重启**：验证 `setViewOffset(inputWidth, inputHeight, ...)` 与重建偏移在同一输入像素相位（用 2:1 已知点位移核对），`needsRestart` 同时检查输入与输出尺寸变化，透明路径用「亮细线移走、下一帧为空」验证解锁与精确零；
  5. **受控 `mipBias`**：仅对已证明欠采样的颜色贴图通道试验，严禁泄漏到 `maskShadowNode`、工作台或导出（通过渲染阶段 uniform 隔离，非方案 A 视口恒为 `0`）。
- **视口重绘计数、离散历史作废与 `built`/`next` 双管线同步（修 P1-4）**：
  - `Viewport.tsx:1578` 的 `drawn.count = 0` 继续只管理重绘收敛预算；
  - 仅在**离散事件**（切换 `cameraId`、时间线 seek、播放态切换、影响画面的场景编辑、物理输出或内部输入尺寸变化）递送一次性 `invalidateHistory` 信号——**连续 orbit 与连续播放绝不清历史**；
  - `SceneRenderer` 收到 resize 或 `invalidateHistory` 时，对存活的 `built` 与 `next` 两条管线同步更新尺寸并一次性失效各自的 AA、`TemporalReprojectNode` 与 `RecurrentDenoiseNode` 历史（仅结构变化进入管线缓存键，视口继续保留 `settleFrames()` 对探针级数的判定）。
- **WebGL2 兼容验证（修 P1-6）**：WebGL2 兼容路径下 `look.gi` 仍走屏幕空间 GI + 上游 `ssr(...)`，复用现有强制 WebGL2 e2e（`creative-scene.e2e.mjs:13161`）验证胜出 AA 与无追踪导出历史，不新建兼容渲染器。

### 4. 预乘安全、防除零的温和 RCAS（`SafeSharpenNode.js`，修 P1-2）

- **前置事实**：[RenderOutputNode.js:112-138](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/node_modules/three/src/nodes/display/RenderOutputNode.js#L112-L138) 在 `sceneRenderer.ts:874` 输出**预乘 sRGB**（合法值满足 `0 ≤ rgb ≤ alpha`）；[SharpenNode.js:199](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/node_modules/three/examples/jsm/tsl/display/SharpenNode.js#L199) 按 `con = exp2(-sharpness)` 计算锐化系数（`sharpness = 0` 最强 `1.0`，`sharpness = 1.5 ~ 2.0` 对应温和的 `0.35 ~ 0.25`）。
- **实现规则（基于 `three 0.186.1` `SharpenNode.js`，标注上游版本与行号）**：
  1. **分支前无隐式导数采样**：沿用上游 5 个 `textureLoad`（`e, b, d, f, h`）全部在任何条件前完成，严格符合既有 TSL 分叉教训。
  2. **纯黑/纯白零分母守卫（修上游第 211–212 行）**：
     ```ts
     const hitMin = min(mn4, cE).div(max(mx4.mul(4.0), vec3(1e-5))).toConst()
     const hitMax = vec3(1.0).sub(max(mx4, cE)).div(min(mn4.mul(4.0).sub(4.0), vec3(-1e-5))).toConst()
     ```
  3. **透明模式预乘安全守卫（消除恒色变覆盖率亮边）**：
     - 透明模式开启时计算 `minAlpha = min(e.a, min(min(b.a, d.a), min(f.a, h.a)))`：
       - 若 `e.a <= 1e-5`：返回精确 `vec4(0)`（严格保证空天空精确零）；
       - 若 `minAlpha <= 1e-4`（接触空天空的物体外轮廓）：**旁路锐化**，直接返回精确中心像素 `e`（零边缘光晕）；
       - 其余全部 5 点覆盖率均 `> 1e-4`（含恒色变覆盖率边缘与半透明玻璃内部）：对 5 点安全反预乘 `cS = s.rgb.div(max(s.a, float(1e-5))).clamp(0.0, 1.0)`，在直色空间执行上述防除零 RCAS 得 `straightOut.clamp(0.0, 1.0)`，最后按中心 `e.a` 重预乘返回 `vec4(straightOut.mul(e.a), e.a)`。
     - **数学验证**：对恒色变覆盖率反例（中心 `(0.5, 0.5, 0.5, 0.5)`，四邻 `(0.25, 0.25, 0.25, 0.25)`），5 点直色均为 `(1, 1, 1)`，RCAS 输出 `(1, 1, 1)`，重预乘后精确保持 `(0.5, 0.5, 0.5, 0.5)`，且任意像素严格满足 `0 ≤ rgb ≤ alpha`。
  4. **挂载位置、强度与释放**：放在 `sceneRenderer.ts:874` AgX `renderOutput` 之后、`OVERLAY_LAYER` Gizmo 叠加之前，仅在 `look.gi` 路径挂载（工作台/白模/线框/线稿完全不经过），由 `SceneRenderer` 显式登记其输入 RTT 与节点本身的 `dispose`；视口默认从 `sharpness = 1.6 ~ 2.0`（`con ≈ 0.33 ~ 0.25`）、`denoise = true` 起校准；导出路径默认关闭或极轻度（Q1 对照 2K 64 帧真 SSAA 图确认无振铃后定值，测试透明 RCAS 时必在锐化开启状态下读回像素验证）。

### 5. 公共 `cubePCSS` 双 ROI 校准坡度余量（修 P1-5）

- **位置**：[shadowFilter.ts:313-314](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/lightModel/shadowFilter.ts#L313-L314)。
- **几何依据与审慎校准**：
  - `cubePCSS` 已有朝向光源的接收面几何法线 `n`（[第 278 行](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/lightModel/shadowFilter.ts#L278)）与光源指向接收点的单位方向 `bd3D`（[第 259 行](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-scene/render/lightModel/shadowFilter.ts#L259)）。
  - 但与 `mapPCSS` 不同，`receiverAt(d)`（第 313 行）已将每个采样方向投影到接收平面，余量用于吸收立方体纹素量化与插值顶点法线误差；若照搬 `mapPCSS` 的 `MAX_SLOPE = 20`，在 `dR = 10 m`、1024 面宽下 `eps` 会膨胀到 `0.62 m` 导致严重接触漏影！
  - 因此采用待校准近似：
    ```ts
    const cosTheta = abs(dot(n, bd3D)).toVar()
    const tanTheta = min(sqrt(max(float(1).sub(cosTheta.mul(cosTheta)), float(0))).div(max(cosTheta, float(1e-4))), float(CUBE_MAX_SLOPE))
    const eps = dR.mul(texel).mul(CUBE_EPS_TEXELS).mul(float(1).add(tanTheta.mul(CUBE_SLOPE_WEIGHT))).add(CUBE_EPS_FLOOR).toVar()
    ```
  - 实施期在 `hard-surface-closeup` 与 `area-studio` 同时观测**斜条纹 ROI** 与**小间距掠射接触遮挡 ROI**（覆盖球形灯、矩形/椭圆面光源、双面薄板与近/远两种距离），选取两项均通过的**最小** `CUBE_SLOPE_WEIGHT` / `CUBE_MAX_SLOPE`。`size = 0` 点光原本跳过 `attachSoftShadow`，太阳与聚光走 `mapPCSS`，均不受影响。
- **指纹同步**：`backend/internal/creativescene/fingerprint.go:34` 将 `lightModelVersion = "lights-v2"` 改为 `"lights-v3"`；同步更新 `fingerprint_internal_test.go` 的 `pinned[PassLit]`，保留 `beforeCubePcssSlope` 回归锚点并补充**物理天空**与**无灯 HDRI** 的 `lights-v2 → lights-v3` 范围校验。

## 局部设计与偏差

- **相对 Epic 基线 v1 的细化（无偏差）**：
  - 将导出 Halton 序列选为 **64 点 Halton(2, 3)**，并采用 `SceneRenderer.draw` 同步包裹方案替代节点事件钩子，保证冷首帧生效与异常安全；
  - 对 Epic U1 视口方案比选采用**先测低侵入方案 B、未达帧时门槛再建方案 A 原型**的分阶段门控，避免无收益地维护三个重型上游节点 fork；
  - 将 Q1 中 `cubePCSS` 双 ROI 校准系数、导出 U2 多反弹/粗糙反射策略与导出端轻度 RCAS 开关作为实施期实测参数，不触发 Epic 修订。

## 接口与数据契约

- **契约状态**：**不变**（不新增 HTTP API，不新增场景文档字段；`delivers: []`）。
- **现行契约合规**：`lightModelVersion` 从 `"lights-v2"` 升至 `"lights-v3"` 履行现行 `.lti/contracts/data.md`「光源尺寸·渲染指纹」条款（`PassLit && lightsDrawn(s)` 时写入：含灯或程序化/物理天空 `lit` 标 `stale`，无灯纯色/HDRI、`clay`、`line` 保持 `current`），无需修改 `data.md` 正文。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `frontend/scripts/fixtures/scene-reference/grounded-objects.json` | 新增 | 「落地物件」参考场景固定夹具 |
| `frontend/scripts/fixtures/scene-reference/hard-surface-closeup.json` | 新增 | 「硬表面近景」面光源参考场景（含曲面斜条纹与小间距接触阴影对象） |
| `frontend/scripts/fixtures/scene-reference/color-bleed-detail.json` | 新增 | 「渗色与细纹理」参考场景固定夹具 |
| `frontend/scripts/fixtures/scene-reference/gi-regions.json` | 修改 | 登记 3 个新参考场景的测量 ROI（含斜条纹 ROI 与小间距接触 ROI） |
| `frontend/scripts/creative-scene.e2e.mjs` | 修改 | 补齐改前冷启动运动窗口采集、3 个新场景基线入口、开启 RCAS 的透明像素读回断言与离散切镜/连续 orbit 回归 |
| `frontend/src/creative-scene/render/jitter.ts` | 新增 | 64 点 Halton 抖动表与同步 `withExportJitter` 辅助 |
| `frontend/src/creative-scene/render/depth.ts` | 新增 | 原始深度 / 近远比较 / view-Z 统一辅助函数 |
| `frontend/src/creative-scene/render/nodes/SafeSharpenNode.js` 及 `.d.ts` | 新增 | 预乘安全、防除零 RCAS 节点与 TypeScript 声明 |
| `frontend/src/creative-scene/render/nodes/SSGINode.js` 及 `.d.ts` | 修改 | 按 `// fork:` 约定在 `setSize` 单次缩放 `resolutionScale` 并补齐 `.d.ts` 声明 |
| `frontend/src/creative-scene/render/nodes/SharpTRAANode.js`（及 `TransparentTRAANode.js` 协同） | 新增 / 修改 | 方案 B 主路径：继承 `TRAANode`，5-tap 有符号 Catmull-Rom + 邻域抗振铃裁剪 + YCoCg / 透明 4D 预乘裁剪与 `resetHistory()`（若方案 B 未过帧时门槛，则另建方案 A 节点与受控 `materials/instances.ts` 隔离） |
| `frontend/src/creative-scene/render/realtimeGI.ts` | 修改 | 接入 `depth.ts`、全链路分辨率解耦（保持 `VolumeNode` 半 CSS）、导出绕过 TRAA/降噪与固定纹理 `rawReflectHistory` 协议、方案 B 轮廓感知 SSR 上采样与离散历史失效 |
| `frontend/src/creative-scene/render/sceneRenderer.ts` | 修改 | 同步锁存 `k` 与 `withExportJitter`、`AccumulateNode.reset()` 与共享 `k`、`Frame.effectPixelRatio`、双管线（`built`/`next`）同步 resize 与历史失效、AgX 后接 `SafeSharpenNode` 及输入 RTT 释放 |
| `frontend/src/creative-scene/render/engines.ts` | 修改 | 拆分独立导出稳定帧常量 `exportWarmupFrames`，保留视口 `convergeFrames('realtime_gi') = 12` |
| `frontend/src/creative-scene/host/render.ts` | 核对 / 微调 | 复用每图独立 `SceneRenderer` 边界与末次 `capture()` 时序对齐 |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | 解除 `realtime_gi` 的 `pixelRatio: 1` 硬锁，透传 `effectPixelRatio: 1` 与离散历史作废触发（与 `drawn.count = 0` 解耦） |
| `frontend/src/creative-scene/render/lightModel/shadowFilter.ts` | 修改 | `cubePCSS` 增加双 ROI 校准的坡度近似余量 |
| `backend/internal/creativescene/fingerprint.go` | 修改 | `lightModelVersion` 从 `"lights-v2"` 升至 `"lights-v3"` |
| `backend/internal/creativescene/fingerprint_internal_test.go` | 修改 | 更新 `pinned[PassLit]`，保留 `beforeCubePcssSlope`，补齐物理天空与无灯 HDRI 的 v2→v3 过时范围验证 |
| `frontend/scripts/creative-scene-gi.test.ts` | 修改 | 补齐 `unfork`/上游守卫、同步抖动与 `AccumulateNode` `warmup=0/2` 首末帧权重、`rawReflectHistory` 衰减符号、`SafeSharpenNode` 恒色变覆盖率与黑白除零、`depth.ts` 与 `cubePCSS` 单测 |

## 验证与交付

1. **前置基线留存**：在修改任何渲染代码前，以显式场景清单运行 3 个新参考场景与既有参考场景，记录首次进入后的**冷运动窗口**、同轨迹**暖运动窗口**、2× 视口截图、2K 导出图与 ROI（含小间距接触阴影 ROI），保存至 `discovery/research/q1-baseline.md`。
2. **自动化单测与静态门禁**：
   - 前端：`make check-frontend`（已包含 `test-frontend`、`unfork`、上游结构守卫、lint、typecheck 与静态着色检查）；重点覆盖冷首帧与末次 `capture` 的抖动投影与 `1/(k+1)` 权重、`rawReflectHistory` 在 `worldDistance > 1` 与 `1e4` miss 下的符号安全、`SafeSharpenNode` 在恒色变覆盖率 `(0.5, 0.25)` 与纯黑/纯白像素上的数值与 WGSL 检查；
   - 后端：`make check-go PKG=./internal/creativescene/...`（验证 `lights-v3` 使含灯及程序化/物理天空 `lit` 标 `stale`、重导恢复 `current`，且 `clay`、`line` 与**无灯纯色/HDRI 场景**保持 `current`）。
3. **本机 Metal GPU 定向 e2e 与 owner 看图验收**：
   - **视口清晰度与帧时门控**：在 M4 Pro 2× Retina 屏实测方案 B 的冷/暖运动帧时（对比改前基线）、非方形/奇数尺寸 resize 后的实际 RT 尺寸、连续 orbit 稳态与离散同参数机位切换无残影（写入 `discovery/research/q1-aa-ab.md`；若帧时超标再启方案 A 对照）；
   - **导出真 SSAA 与反射**：对照 64 帧导出与 16 帧 `render_view` 的斜边亚像素覆盖、1px 镜边二跳对齐、0.12~0.6 粗糙金属与平坦区残余噪点，以及默认 WebGPU 隐藏标签页连续两次多机位导出严格逐像素一致（`assert.deepEqual`）；
   - **透明背景（开启 RCAS 实际像素读回）**：玻璃 + DOF + 恒色半透明边缘 + 纯黑/纯白边缘 + 空天空的视口与 2K 透明 PNG 像素读回及黑白底复合检查（空天空精确 `rgba(0,0,0,0)`、全部像素 `0 ≤ rgb ≤ alpha`、无 NaN、无黑白镶边），确认 `render_view` 忽略透明开关；
   - **面光源条纹与接触阴影**：工作台与实时 GI 渲染 `hard-surface-closeup` 与 `area-studio`（球形灯、矩形/椭圆面灯、双面薄板、近/远两距），确认条纹消失且小间距接触 ROI 无漏影悬浮；
   - **WebGL2 兼容与 Metal 16 纹理红线**：运行既有强制 WebGL2 用例（`creative-scene.e2e.mjs:13161`）验证胜出 AA 与无追踪导出历史；Metal 实机跑含辅助对象、体积与透明背景视口确认无超限报错或黑/白块；
   - **合并门禁**：合回 `develop` 前在主检出执行 `make check-merge`。
4. **回滚策略**：前端清晰度/RCAS/导出旁路均局限于 `realtimeGI` 管线可快速回退；`lightModelVersion` 若回滚仅导致新导出图再次标 `stale`，不破坏数据读写。

## 未决事项

| # | 问题或假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| Q1-U1 | 方案 B（原生 DPR `prepass`/`lit` + 1× CSS 重效果 + 半 CSS 体积 + `SharpTRAANode`）在 M4 Pro 2× 屏冷/暖运动帧时是否直接达标；仅当超标时启动方案 A 原型比选 | 最终视口 AA 方案，以及是否引入方案 A 的 CSS 格网重投影/降噪与隔离 `mipBias` | Q1 实施先建方案 B 并在 M4 Pro 2× 屏同条件对比改前基线；达标即锁定并免建方案 A，超标则建 A 做 A/B 对照后删落选代码 | Q1 实施阶段前半程 |
| Q1-U2 | 导出绕过 `specDenoised` 后，64 帧导出与 16 帧 `render_view` 选「固定 `rawReflectHistory`（`settleWarmup=2`）」「高粗糙度叠纯空间 `DenoiseNode`」还是「关闭导出多反弹（`settleWarmup=0`）」；2K 导出是否叠加极轻 RCAS | `realtimeGI.ts` 导出反射分支、`engines.ts` `exportWarmupFrames` 与 `sceneRenderer.ts` 导出端 RCAS 开关 | Q1 实测 `mirror-board`、镜中镜 1px 亮线与 0.12~0.8 粗糙金属 64f/16f 噪点与锐度后定档 | Q1 验收前 |
| Q1-U3 | `cubePCSS` 坡度近似缩放参数（`CUBE_SLOPE_WEIGHT` / `CUBE_MAX_SLOPE`）在消除掠射斜条纹与守住小间距接触阴影之间的最小可行值 | `shadowFilter.ts` 常量取值 | Q1 在 `hard-surface-closeup` 与 `area-studio`（球形/矩形/椭圆灯、双面薄板、近/远两距）双 ROI 实机对照调定 | Q1 验收前 |
