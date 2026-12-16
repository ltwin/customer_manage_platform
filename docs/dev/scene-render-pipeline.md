# 3D 场景渲染管线

这份文档供改动取景、光照、镜头、后处理和出图的开发者使用。先确定改动会影响哪一层，再决定要失效哪些缓存、哪些历史导出需要更新。

**全局规范**见 [ADR-009](../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md)。下文 Q5 描述当前实现，Q6 依修订稿验收。已有差距见[专项核对记录](scene-quality-audit.md)。

**基线**　2026-12-15，`develop` 的 `d8e99490` 已含 Q5。下文明确标出 **Q6 设计** 和 **后续规划**。当前行为以[场景规格](../../.lti/specs/creative/scene/spec.md)和[已交付架构](../../.lti/contracts/architecture.md)为准。计划的字段和验收标准分别见[目标契约](../../.lti/features/2026-12-03-scene-render-quality/contracts.md)与 [Q6 方案](../../.lti/features/2026-12-03-scene-render-quality/features/2026-12-15-scene-viewport-refine-and-optics/proposal.md)。合入新能力时同步更新本页的基线、入口、图和失效表。

## 从入口找到责任模块

| 需求 | 先看这里 | 边界 |
|---|---|---|
| 视口为什么又画了一帧 | [Viewport.tsx](../../frontend/src/creative-scene/Viewport.tsx) 的 `LookView` | 读取当前帧、相机、交互与画布，按需请求绘制，向截图交付展示结果 |
| 为什么这个视图不走实时 GI | [engines.ts](../../frontend/src/creative-scene/render/engines.ts) 的 `effectiveEngine`、`drawnFrames` | 按用途、透视与引擎分流，区分预热与有效样本。正交走工作台 |
| 改变曝光或昼夜外观 | [litLook.ts](../../frontend/src/creative-scene/render/litLook.ts) 的 `frameExposure`、[exposure.ts](../../frontend/src/creative-scene/world/exposure.ts)、[nightLook.ts](../../frontend/src/creative-scene/world/nightLook.ts) | 相机或默认摄像机提供曝光，预曝光与输出曝光分开传递 |
| 阴影、漏光、物体接地、镜中画面 | [realtimeGI.ts](../../frontend/src/creative-scene/render/realtimeGI.ts) 的 `realtimeGI` | 组织直接光、探针、逐像素采集和反射等场景计算，产出线性颜色和深度 |
| 景深、采样、最终显示 | [sceneRenderer.ts](../../frontend/src/creative-scene/render/sceneRenderer.ts) 的 `SceneRenderer.build/render`、`AccumulateNode` | 管理渲染图、采样历史和输出，负责资源寿命与故障隔离 |
| 材质光照导出、助手回看 | [host/render.ts](../../frontend/src/creative-scene/host/render.ts) 的 `openShooter`、`renderView` | 独立离屏拍摄。按指定修订、帧、镜头、尺寸和有效背景执行，回看固定使用不透明背景 |
| 设置怎样保存 | [RenderPanel.tsx](../../frontend/src/creative-scene/panels/RenderPanel.tsx)、[SceneEditor.tsx](../../frontend/src/creative-scene/SceneEditor.tsx)、[ops.go](../../backend/internal/creativescene/ops.go)、[model.go](../../backend/internal/creativescene/model.go) | `set_render` 按键合并，服务端校验并保存场景修订。采样计数、设备能力和纹理归渲染端 |
| 哪张图需要重出 | [exports.go](../../backend/internal/creativescene/exports.go) 的 `placeExportsInTx`、[fingerprint.go](../../backend/internal/creativescene/fingerprint.go) 的 `Fingerprint`、`Freshness.Check` | 放置和读回都先应用本次透明覆盖，再按实际通道计算指纹。和内存缓存分开判定 |

## 已交付的 Q5

交互时，探针估计间接光，保留近缝保护。具备追踪条件的最终质量图使用逐像素光追软阴影和一阶间接光采集。每个样本先对间接光做深度与法线引导的滤波，结果供反射和最终合成共用。这里的滤波依赖场景几何，移动到成片上会模糊纹理、阴影和轮廓。

当前视口按交互质量显示，停止后完成交互历史收敛。离屏实时 GI 导出累积 64 个有效样本，助手回看累积 16 个。准备帧不计入样本。当前景深在累积之前，夜景外观在 AgX 之前，视口控件在显示转换后叠加。工作台、白模、线稿、线框和材质预览各走原路径。

## Q6 设计中的数据流

实线表示画面或数据流，虚线表示配置。图中只展开实时 GI 透视材质光照路径。视口精化和离屏复用算法与参数，各自持有相机、样本序列、纹理和故障状态。

```mermaid
flowchart TD
  INPUT["求值场景、相机、曝光、用途、有效背景"] --> MODE{"本次绘制用途"}
  MODE -->|拖动或播放| FAST["Q5 交互光照与时域抗锯齿"]
  MODE -->|停手精化或离屏| LIGHT["阴影、逐像素间接光、反射"]
  LIGHT --> VOLUME["大气、体积与场景合成"]
  VOLUME --> LENS["镜头景深"]
  LENS --> ACC["逐样本线性累积与校验"]
  ACC --> BASE["当前已确认的线性 HDR 画面"]
  BASE --> GATE{"本次应使用辉光吗"}
  CFG["场景设置或本地试调"] -.-> GATE
  GATE -->|是| GLOW["高亮提取、多尺度模糊、RGB 回加"]
  GATE -->|否| VIEW["夜景外观、AgX、输出编码"]
  GLOW --> VIEW
  FAST --> VIEW
  VIEW --> SCREEN["视口锐化按用途启用，最后叠加编辑辅助层"]
  VIEW --> FILE["离屏导出或助手回看，按请求编码"]
```

| 阶段 | 输入与输出 | 修改时要守住的边界 |
|---|---|---|
| 场景与镜头 | 场景、深度、光照 → 含景深的线性颜色 | 镜头景深由相机控制。光照、探针、反射、阴影和测光均不能读取辉光生成的像素 |
| 采样与确认 | 线性样本 → 当前代次最近一次通过校验的 HDR 纹理 | 只有光照管线推进采样。预热、校验失败、后处理和控件重绘都不推进样本序号 |
| 独立后处理 | 借用只读 HDR、有效曝光和输出区域 → 同尺度 RGB，保留 alpha | 拟由 `render/postProcessing.ts` 负责。只访问已生成的纹理，不反向触发场景图。关掉效果完全绕过该步骤 |
| 显示和编码 | 线性颜色 → 夜景外观 → AgX → 输出色彩编码 | 只做一次显示变换。交互锐化和辅助层不写回 HDR。导出不含网格、坐标轴、选中框或棋盘格 |

### 亮度、画幅与透明

- 物理天空路径已在光照中应用预曝光。`frameExposure` 此时给出的输出曝光倍数为 1。其他天空路径在输出时应用曝光补偿。设累积颜色为 C、尚未应用的输出曝光倍数为 E。辉光从 C × E 提取，结果除以 E 后加回 C，后续显示沿用原曝光。不得再次乘预曝光，也不得对 sRGB 图片提取高亮。
- 按实际输出的长边和取景区域确定扩散尺度。独立出图只看画框内的像素，视口相机框内的辉光也要从相同范围提取，防止框外亮灯污染取景。反射是否应该看见框外物体仍由场景计算决定。跨尺寸用[亮圆标定协议](../../.lti/features/2026-12-03-scene-render-quality/features/2026-12-15-scene-viewport-refine-and-optics/design.md#光学处理)测圆外九成能量半径。
- 辉光只用于开启且强度大于零的实时 GI 不透明最终质量材质光照图。关闭、拖动、播放、透明画面和其他通道绕过。显式导出背景优先于场景值。`render_view` 的材质光照回看按不透明规则处理。透明天空保持零，玻璃材质与透明背景是两个不同条件。

### 失效和资源所有权

| 发生的变化 | 原始 HDR 与采样 | 后处理与展示 |
|---|---|---|
| 切镜、移动物品、灯光、材质、曝光、景深、尺寸、有效背景或设备改变 | 使旧代次失效，解除冻结，重新准备并累积 | 作废旧结果，先恢复交互。迟到回调不能展示 |
| 只改辉光或撤销该操作 | 保留同一代次的已确认样本和在途光照任务 | 合并到下一次展示，只调后处理。无有效 HDR 时等待正常精化提供首份画面 |
| 视口已收敛，改辉光后保存回执到达 | 保留 64 个样本。不能仅凭文档修订号判定光照失效 | 相同值回执不再次触发绘制。明确的远端新值按新配置展示 |
| 只改选择、网格或坐标轴 | 保留 | 只更新叠层，复用现有深度遮挡 |
| 关闭视口或设备丢失 | 取消候选、解除引用并释放本端资源 | 取消旧回调和截图。下次从有效设备重建 |
| 另一次导出或助手回看 | 使用独立的拍摄输入和累积历史 | 锁定本次请求配置，不借用视口缓存或拖动中的值 |

**两类序号。** 由场景输入决定光照代次，后处理参数另计版本。每次展示同时核对设备、光照代次、有效样本序号与后处理版本。后处理改动不能让仍有效的光照计算作废，也不能让旧辉光覆盖新设置。收敛后停止提交，检查第一帧与最后一帧的异步错误。不要把仍会执行 `updateBefore` 的累积节点当作静态纹理输入。

**首次开启。** 场景已启用时提前准备好带辉光的展示路径。中途第一次启用或把强度从零调高时，异步准备后处理，允许先显示原图。不能延迟光照首帧或把编译挤进停手切换，已关闭的效果不得在回调中重新出现。

**资源释放。** 由精化图持有当前确认的线性纹理和待验证目标，写入期间禁止覆盖仍在展示或被借用的输入。后处理只释放自有中间目标、占位纹理、材质和绑定。以 2560 × 1520 的 RGBA16F 计算，一张同尺寸纹理约 29.7 MiB，不含深度、缩小层或对齐开销。优先复用现有累积目标，按视口与设备释放，禁止按参数值或修订号无界缓存。

**失败恢复目标。** 隔离失败阶段，作废污染样本。保留已确认帧并标记未完成。同目标恢复从干净状态重出。不能满足追踪或辉光时，不把屏幕空间、无辉光等诊断结果当成已完成截图、回看或成片。创作者明确关闭效果或选择透明输出时按新目标执行。

## 新效果接入检查

1. 先标明效果需要的输入、颜色空间、曝光单位、透明规则和顺序。需要深度、速度或更多附件时，把提供者和保留成本写清楚。
2. 确认哪些修改会使原始 HDR 作废。仅依赖成片的修改应能用同一张 HDR 完成前后对照。对每个入口分别测试，尤其检查相机框外亮灯与透明边缘。
3. 检查关闭路径实际提交数、分阶段纹理绑定、编译、峰值显存、切换释放、截图和迟报错误。Metal 每着色阶段最多 16 张纹理。用真实设备和未降级画面验收。
4. 改变持久化设置时，同步读写、撤销、历史修订、助手工具、OpenAPI 生成物、输出指纹和兼容策略。渲染器内部的临时状态不进入文档。
5. 留存相同机位和曝光下的原始 HDR 指标、无效果成片和有效果成片。先检查接缝漏光，再检查镜头光晕。两者分开判定。

**后续规划**　曝光专项 `scene-exposure-dynamic-range`拟在夜景外观之后、AgX 之前增加局部曝光。色彩管理保留独立设置。镜头光学、LUT、分层输出等由后续影视级规划评估。Q6 只交付标准辉光，不引入通用节点编辑器、任意排序或可编程效果。

## 设计参照

[Arnold 的镜头效果](https://help.autodesk.com/cloudhelp/ENU/AR-Core/files/ac-post-processing/arnold_user_guide_ac_lens_effects_ac_lens_bloom_html.html)提供独立启停和参数控制。[Blender 的 Glare 节点](https://docs.blender.org/manual/en/4.5/compositing/types/filter/glare.html)将原图、高亮和辉光分开，适合作差异诊断。[Unreal Engine 的 Bloom](https://dev.epicgames.com/documentation/unreal-engine/bloom-in-unreal-engine)说明标准多尺度模糊与卷积的成本取舍。项目优先评估 [Three.js BloomNode](https://threejs.org/docs/pages/BloomNode.html)，实际行为以仓库锁定版本与真机测试为准。
