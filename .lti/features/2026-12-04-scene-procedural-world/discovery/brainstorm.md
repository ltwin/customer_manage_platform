# 程序化世界环境：探索共识

> 状态：探索中（2026-12-04）。本文记录当前已核实事实、方案取舍与未决问题，不构成 proposal 或 design 的批准。

## 原始诉求（owner 2026-12-04）

- 世界环境允许程序化，并支持连接纹理节点，类似 Blender World Shader（例如用噪波纹理加一系列运算/调色把世界环境做成星空）。
- **远期（大规划）**：完整的节点系统（可视化节点编辑器，后续再做）。
- **本期**：先不做节点画布 UI，先允许 Agent 以程序化方式定制世界环境，实现各种有意义的画面氛围。

## 已核实的事实

### 现有世界环境与渲染接入点
- 现有 `environment.sky.kind` 支持 `procedural`（Preetham 3 参数太阳天空，界面名「程序化天空」）、`physical`（Hillaire 2020 物理大气 + 天文太阳/月亮/星空/银河 + 空气透视）、`color`（纯色）；`hdri` 已在 schema 预留但暂未实现（`backend/internal/creativescene/model.go:105-131`、`frontend/src/creative-scene/panels/EnvironmentPanel.tsx:11,66-70`）。
- **渲染解耦非常干净**：
  - 天空背景统一走 `skyMesh(colorNode)`（位于 `SKY_LAYER = 29` 的内翻远平面盒，按文档空间 Y-up 单位方向向量着色，`frontend/src/creative-scene/render/sky.ts:73-90`、`render/sceneRenderer.ts:75`）。
  - 环境光照（IBL）统一通过 `PMREMGenerator.fromScene(...)` 从天空源场景烘焙到 `scene.environment`（`render/sky.ts:163-177`、`objects/Lighting.tsx:142-171`，拖动时 200ms 节流）。
  - **下游全自动联动**：一旦接入 `skyMesh` + `scene.environment`，以下能力全部自动生效且零额外适配：
    - 白模/线稿/线框/材质预览不受影响（`objects/Lighting.tsx:42-47`）；
    - 透明背景去底自动隐藏 `SKY_LAYER` 同时保留物体受光与反射（`render/sceneRenderer.ts:795,816`）；
    - 实时 GI 探针（`render/probes/volume.ts:212`）、世界空间光追屏幕外反射（`render/trace/hit.ts:200,813`、`render/trace/tables.ts:102`）与体积物件环境散射（`render/volumes/state.ts:276-278`）全部直接消费 `scene.environment`。
  - **双通道先例已存在**：`physicalSkyMesh(luts, lutScale, role: 'background' | 'source')` 已使用「同一 TSL 构建器分别产出背景与 IBL 源两份 mesh」的模式（`render/sky.ts:130-139`），可直接支持类似 Blender `Light Path → Is Camera Ray` 的背景/光照分离。
- **曝光与阴影预算**：
  - 物理单位与相机 ISO/快门曝光仅在 `sky.kind === 'physical'` 下启用；其余天空均走 `render.exposure_ev` 与 AgX 色调映射，且 `environment.ambient` 与 `environment.fog` 照常生效（`render/litLook.ts:107`、`EnvironmentPanel.tsx:50,93-122`）。
  - `procedural` 与 `physical` 天空的自带太阳占 4 张表面阴影（总预算 8 张）；不自带太阳的天空模式（如 `color`）可将全部 8 张阴影留给场景灯光（`backend/internal/creativescene/shadows.go:24`、`frontend/src/creative-scene/objects/shadowBudget.ts:37`）。
- **渲染指纹**：`lit` 导出指纹整体哈希 `scene.environment`（`backend/internal/creativescene/fingerprint.go:46-49`），新天空结构存入 `environment.sky` 后天然进入过时判断。

### 硬约束（`.lti/contracts/patterns.md`）
- **着色写法（`patterns: 场景着色写法`）**：只用 TSL（`three/tsl`）与 `NodeMaterial`，禁止 `ShaderMaterial` / `RawShaderMaterial` 及手写 GLSL / WGSL 字符串；默认同时运行于 WebGPU 和 WebGL2；禁止读墙钟时间（`Date.now()` / `new Date()`），保证导出逐像素确定；避免在按像素分叉里放隐式导数采样，避免对负数调用 `pow()`。
- **已有确定性 TSL 噪声底座**：`frontend/src/creative-scene/materials/patterns.ts:55-137` 与 `world/nightSky/milkyWay.ts:140-178` 已有无 `sin` 哈希、3D Value Noise、fBM、3D Voronoi 等双后端一致的 TSL 基础算子。
- **安全边界（`patterns: 客户端代码沙箱`）**：Agent 生成的任意 JS 代码严禁在主页面执行，只能在 opaque-origin `<iframe sandbox="allow-scripts">` Worker 中执行；而纯声明式 JSON 数据由服务端与前端严格白名单校验后编译为 TSL，无脚本执行风险。
- **Agent 写入路径**：`edit_scene` 的 `set_environment` 是同步事务写入，毫秒级生效；`write_model` 走 `waiting_client` 异步客户端沙箱编译任务（`backend/internal/creativeagent/scene_tools.go:84-199`）。

## 核心方案取舍（待拍板）

### 方案 A（推荐）：无头声明式节点图（Headless Shader Graph IR → TSL 编译器）
- **做法**：在 `environment.sky` 中新增一种天空类型（例如 `kind: "shader"` 或 `"custom"`），保存一份类 Blender World Shader 的声明式 JSON 节点图（DAG）+ 可选暴露参数表；后端 Go 校验图结构（节点白名单、端口类型、无环、协议安全与引用合法性），前端确定性编译为纯函数 TSL `evalWorld(dir, isCameraRay) → vec3`，同时驱动 `skyMesh`（背景）和 `PMREMGenerator`（IBL）。
- **优势**：
  1. **原生对齐远期节点系统**：本期即冻结节点图数据模型与 TSL 编译器，远期做可视化节点编辑器只需补画布 UI 与节点坐标，且同一套算子可直接复用给材质节点；
  2. **实时全分辨率 + 高清晰度**：GPU 按视线方向实时着色，长焦拍星空也是锐利像素级星点，无贴图分辨率上限；
  3. **Agent 迭代极快**：经 `edit_scene` 同步写入即生效，无需 `waiting_client` 沙箱任务与大文件上传；
  4. **天然兼容未来路径追踪**：纯方向函数、无屏幕导数依赖，未来 compute path tracer 漏射光线可直接复用同一份 TSL；
  5. **零 XSS 风险**：纯 JSON 白名单，不执行任意 JS。
- **代价/局限**：表达力受首批内置节点种类约束（不支持任意循环/光线步进），但约 15–20 个核心节点（Coord / Mapping / Noise / Voronoi / Wave / Gradient / ColorRamp / MapRange / Math / VectorMath / Mix / LightPath / WorldOutput）已足以覆盖星空、星云、极光、日落渐变、影棚柔光穹顶、赛博霓虹、水下/科幻天幕等绝大多数氛围。

### 方案 B：沙箱 JS 代码生成全景图（类似 `write_model`）
- **做法**：Agent 写 JS 代码在 `<iframe sandbox>` 中计算全景 HDR 像素，产出图片内容作为环境贴图。
- **代价**：长焦下易糊（要锐利需 8K HDR，CPU JS 5 秒沙箱超时内难以算完）、每次微调都要走异步客户端任务并上传大文件、且与远期节点系统完全割裂（无法转为可视化节点编辑）。不推荐作为主方案。

## 工作假设（待确认）

- 本期不做可视化节点连线画布 UI（owner 已明确留作远期大规划）。
- 本期不修改现有 `procedural`（Preetham）、`physical`（物理天空）、`color` 的行为与渲染指纹。

## 未决问题（本轮待 Owner 拍板）

1. **核心范式**：是否确认采用「方案 A：无头声明式节点图（JSON DAG → TSL 编译器）」作为本期及远期节点系统的统一底座？
2. **定位与本期摄影师操作体验**：
   - 作为独立新增天空模式（保留现有 Preetham / 物理天空 / 纯色不变）是否符合预期？
   - 本期无节点画布时，环境面板采用「内置氛围配方 + 自动展示节点图暴露的可调滑块/颜色参数」（推荐），还是极简只读、全由对话让 Agent 改？
3. **光照/范围边界**：
   - 是否默认支持「背景画面与环境光照独立强度/分支」（类似 Blender `Light Path → Is Camera Ray`），且不自动生成平行太阳光（8 张阴影留给场景灯光）？
   - 本期是否保持**纯程序化、随场景保存**（不含外部图片/HDRI 纹理节点、不含独立的世界资产库与时间线关键帧），把贴图节点和资产库留到后续迭代？

## 2026-12-16 设计约束

遵循 [ADR-009](../../../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md)。图的表达能力与单次执行成本分开。高复杂度天空可分段求值，缓存静态部分。保留动态输入、背景与环境光各自的目标精度，不能因参考机编译慢而限节点数、降低全景尺寸或移除分支。报告背景、环境预计算与切换峰值，明确选用的轻量预览单独验收。
