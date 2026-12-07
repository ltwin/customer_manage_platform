# Epic 技术方案：创意空间的轻量级分层图像编辑器（8K + AI Native）

## 设计上下文

需求与分期边界见 [proposal.md](proposal.md)，探索共识与冲突预检见 [discovery/brainstorm.md](discovery/brainstorm.md)，开源与 AI 选型证据见 [discovery/research/editor-and-ai-options.md](discovery/research/editor-and-ai-options.md)，Phase 1（`I0`–`I5`）与 Phase 2 交付路线见 [roadmap.md](roadmap.md)。

采用方案一句话概括：

> 图像文档是一份**与 PSD 概念对齐的图层树 JSON**，按单元做版本控制；图层与蒙版像素切成**按内容哈希寻址的不可变分块**，文档快照仅引用分块清单。8K 级合成、编辑、预览和导出均在**浏览器**内经同一条 WebGPU 分块 mip 合成管线完成；服务端只校验结构、托管分块与配额，并经**客户端任务 + 后台耗时工具机制**把需要像素合成与沙箱作画的助手工作派给页面渲染端。

本方案沿用并同步至 **2026-12-07 `origin/develop`** 的已交付平台模式与契约：
- **通用文档底座**（`architecture: 通用文档底座`、`patterns: 文档类型端口`、`data: 通用文档`）：修订、单元并发、恢复、回收站、画布接入。图像文档注册为 `layered_image` ↔ `core.layered_image`。
- **3D 场景与全屏暗房工作台**（`architecture: 场景模块`、`scene-editor-ux-redesign`、`DESIGN.md` v6）：全屏嵌入编辑视图与共享右侧 `AgentPanel` 三档桌面宽度让位、outbox 静默保存、本人撤销栈、客户端任务与按需加载渲染端、导出落成画布图片节点并记录 `based_on`。
- **实时失效流**（`api: 画布实时失效通知流`，`canvas-collaboration-versioning` C1 已交付）：15 秒空闲心跳静默，仅真实提交推 `invalidate`；前端同修订无变化重读须保稳引用，杜绝无谓重绘（`2026-12-04-scene-session-rebase-heartbeat-identity`）。
- **客户端代码沙箱**（`patterns: 客户端代码沙箱`）：复用独立 opaque-origin iframe + classic Worker 沙箱，为 I5 新增绘画编译入口。
- **助手耗时工具与账号外发同意**（`data: 助手耗时工具任务与完成通知`、`api: 耗时工具的等待参数与结果`、`data: 账号外发同意`、`api: 建运行与重试的外发准入`）：I5 原生接入前后台等待、转后台/取消与账号级外发门禁。
- **大导出媒体上限**（`backend/internal/creativemedia/config.go:27-46`、`service.go:185-198`）：当前平台 `ImageMaxBytes = 50 MiB`、`SceneExportMaxBytes = 320 MiB`、`MaxImageEdge = 20000`、`MaxImagePixels = 10240 × 10240`（~104.86 MP），为 8K 级文档与无损导出提供直接承载基座。

本文区分三类内容：**Phase 1 采用方案**（正文）、**待验证假设**（标「假设」，由 `I0` 验证）与 **Phase 2 扩展预留**（标「Phase 2 预留」，不在 `I0`–`I5` 实现，但保持模型与接口兼容）。`I0` 结论经 `lti epic revise` 回填本文与 `contracts.md`，`I1` 开工前由 Owner 批准。

## 领域模型与业务规则

### 术语

| 术语 | 定义 | 不是 | 代码 / API 写法 |
|---|---|---|---|
| 图像文档 | 一份分层图像工程：画布尺寸、分辨率元数据、PSD 对齐图层树。画布上以图像文档节点呈现 | 不是普通图片内容，也不是 PSD 文件 | 文档 `type_key = "layered_image"`；节点 `core.layered_image`；内容类型 `layered_image` |
| 图层 | 图层树中具稳定 ID 的一项：Phase 1 含像素图层、图层组、5 种常规调整图层（Phase 2 预留文字图层） | 不是 GPU 纹理 | `layer`，ID 形如 `lyr_<21位nanoid>` |
| 像素分块 | 图层或蒙版在固定网格上的一块无损像素，按「账号 + 内容哈希」寻址，写入后不可变 | 不是整张图片，也不是图片内容修订 | `tile` |
| 分块清单 | 单个图层像素或蒙版由哪些分块构成：偏移、包围范围、分块坐标到哈希的映射 | 不含像素字节本身 | `tile manifest` |
| 选区 | 编辑器会话内当前的 8 位灰度覆盖度选择掩码（矩形/椭圆/套索 + 运算与羽化） | 不写入文档快照（存储选区为后续） | — |
| 预览图 | 文档当前合成结果的缩小图（长边约 2048），供画布节点展示与助手读取 | 不是导出图，不推进单元修订号 | `preview` |
| 导出图 | 文档在指定修订与导出参数下经同一合成管线产出的整图，落成画布图片节点或写回原节点 | 导出后为独立 `image` 内容 | `export` |
| 内置画笔 | 平台前端自带、带版本号的计算笔尖预设（柔边圆/硬边圆 + 动态）；数据结构预留采样笔尖扩展位 | 不存进文档；Phase 2 再引入 `.abr` 画笔包资产 | `brush` |
| 绘画代码 | 助手编写的 JS 模块，在隔离沙箱执行并输出结构化绘制指令 | 不直接产出原始像素 | `paint program` |
| 绘制指令 | 笔触序列（点、压力、倾斜、画笔定义）、填充与渐变的结构化描述，由画笔引擎渲染 | 不是像素 | `draw ops` |
| 渲染端 | 认领图像客户端任务的创意空间桌面标签页（打开的编辑器优先，否则按需加载光栅引擎的画布页） | 同场景的渲染端 | `render host` |

术语在 `I1` 归档时随 `architecture: 图像文档模块` 一起合入 `.lti/contracts/glossary.md`。

### 不变量

- **I1 只引用不可变像素**：
  - 分块按「账号 + 内容哈希」寻址，写入后不可变。
  - 文档快照仅通过分块清单引用分块；每个文档修订引用的分块均登记为 GC 持有方（经 `creativereference`），历史修订可读、可恢复。
- **I2 浏览器是唯一的合成执行者**：服务端不合成图层、不执行绘画代码；服务端仅校验结构（快照 schema、分块清单、分块编码校验与导出/预览图的普通媒体校验）。
- **I3 显示即导出（确定性合成）**：
  - 视口、画布预览图、助手回看和整图导出经同一条浏览器端 GPU 合成管线。
  - 同一快照与参数下，两次导出逐像素完全相同。
  - 随机量（如溶解混合模式）按文档坐标确定性哈希，不依赖墙钟时间或帧号。
- **I4 单元版本，只撤销自己的**：
  - 沿用通用文档底座的单元乐观并发；每个图层的属性、像素和蒙版各为独立单元，避免助手改属性/加调整图层与摄影师画画互撞。
  - `Cmd+Z` 严格只撤销摄影师本人操作（owner 2026-10-16 协同撤销原则）；跳过已被助手推进的单元并明示写入者。
- **I5 内容归属（只复制语义）**：资产库/画布与图像文档之间只复制（owner 2026-10-07）。
  - 置入资产库或画布图片：将像素解码并复制进分块，文档不依赖原资产后续生命周期。
  - 助手代码作画的图层保存所用画笔定义的副本，可独立调参数重画。
- **I6 导出图独立与过时可验证**：导出图是普通 `image` 内容，由画布节点持有；文档后续修改不改写导出图，仅通过 `based_on` 合成指纹判定 `current` / `stale` / `unavailable`。
- **I7 账号隔离与外发合规**：
  - 新表均带 `account_id`，查询由 `store.AccountScope` 强制限定（ADR-001）；相同哈希分块跨账号隔离，绝不跨账号去重。
  - 沙箱拿不到任何凭据与网络访问；助手读图与运行严格遵守 `data: 账号外发同意`。
- **I8 8K 级尺寸与媒体上限对齐（2026-12-07 同步）**：
  - 遵循当前 `backend/internal/creativemedia/config.go:27-46` 平台实装上限：文档单边 `≤ 20000`（`MaxImageEdge`），总像素 `≤ 10240 × 10240`（`MaxImagePixels`，约 `104.86 MP`，完整覆盖 8K `7680×4320`、`8192×8192` 67MP 与 60MP 全画幅人像原片）。
  - 常规单图上传上限 `ImageMaxBytes = 50 MiB`；大导出上限沿用并推广 `SceneExportMaxBytes = 320 MiB` 机制（具体是否全量沿用及图层数上限由 `I0` 实测确定）。

### 聚合与一致性边界

| 聚合 | 一致性边界 | 写入者 |
|---|---|---|
| 图像文档 | 单行 `creative_documents` 行锁内完成：版本检查 → `Apply` → 写 `layered_image` 内容修订、修订行、引用行（通用文档底座） | 摄影师（编辑器命令）、助手（工具经同一命令层） |
| 像素分块 | 不可变，只追加；按 `(account_id, content_hash)` 唯一。命令引用前必须已存在且通过校验 | 编辑器/渲染端上传；服务端校验 |
| 客户端任务 | 单行任务状态机（租约、重试、截止期、终态原子通知），I5 对齐 `creative_agent_tool_tasks` | 服务端创建；渲染端认领、续租与完成 |

图像文档与画布是两个聚合：新建时通过 `api: 画布新建与放回文档节点` 在同一画布命令事务创建文档与节点，之后节点仅持有 `document_id`。导出落新节点或写回原图片节点均经 `creativecanvas` 命令层事务写入，文档只读不写。

### 图层模型（PSD 对齐，Phase 1 交付 + Phase 2 预留）

字段级 schema 在 `I0` 穿刺定案分块格式后写入 `data: 图像文档`：

- **文档头**：宽、高（像素，受 I8 约束）；分辨率（ppi，元数据）；工作空间固定 8 位 sRGB。不设 PS 历史包袱式的特殊「背景图层」——从图片节点打开时底层为带「位置锁定」的普通像素图层（未来 PSD 导入直接映射）。
- **图层通用属性（Phase 1）**：
  - `id`（`lyr_<21位nanoid>`）、名称、显示开关、颜色标记。
  - `opacity`（不透明度）与 `fill_opacity`（填充不透明度——Phase 1 保留字段并与 PSD 对齐，当前无图层样式时与不透明度等效乘入像素透明，Phase 2 引入图层样式后无需迁移模型）。
  - **27 种 Photoshop 混合模式**（组额外支持 `pass_through` 穿透）：正常、溶解、变暗、正片叠底、颜色加深、线性加深、深色、变亮、滤色、颜色减淡、线性减淡（添加）、浅色、叠加、柔光、强光、亮光、线性光、点光、实色混合、差值、排除、减去、划分、色相、饱和度、颜色、明度。
  - 剪贴标记（I2）：剪贴至下方最近的非剪贴基底图层。
  - 四种锁定：位置锁定、全部锁定（I1）；透明度锁定、像素锁定（I2）。
  - 图层蒙版（I2）：像素蒙版（独立分块清单），含启用、浓度、羽化、默认色（白/黑）。
- **像素图层（I1）**：偏移 + 分块清单；允许超出画布边界，裁切画布时由「删除裁剪的像素」决定是否丢弃超出部分。若由 I5 代码作画产生，额外携带只读 `paint_source`（代码、参数 schema/值、所用内置画笔定义副本）供调参数重画。
- **图层组（I1）**：子图层列表；默认穿透模式（`pass_through`），支持改为普通隔离模式；支持不透明度与图层蒙版（I2）。
- **常规调整图层（I4，Phase 1 共 5 种）**：`curves`（曲线）、`levels`（色阶）、`hue_saturation`（色相/饱和度）、`brightness_contrast`（亮度/对比度）、`color_balance`（色彩平衡），作用于下方合成结果（剪贴时仅作用于基底），支持自带蒙版。
- **Phase 2 扩展预留位（不在 I0–I5 实现）**：`layer_styles`（图层样式）、`blend_if`（混合颜色带）、`text` 图层类型、`paths` 文档级路径列表、扩展调整类型（色调分离/可选颜色等）。
- **单元划分（假设，I0 后定稿）**：`meta`（标题）、`canvas`（尺寸与分辨率）、`layers`（集合单元：图层树结构、层级与顺序）、`layer:<id>`（图层属性、锁定、蒙版元数据与调整参数）、`layer:<id>:pixels`（像素分块清单）、`layer:<id>:mask`（蒙版分块清单）。当图层增删或层级变化时，`Touched` 必返回集合单元 `layers`（遵循 `patterns: 文档类型端口`）。

## 架构设计与真实挂载点

### 模块依赖图

```mermaid
flowchart LR
  subgraph FE[前端 frontend/src/creative-image]
    UI[全屏暗房编辑器外壳<br/>v6 Token · 工具 · 面板 · 对话框]
    ST[文档状态<br/>快照+outbox+本人撤销+引用保稳]
    ENG[光栅引擎<br/>分块缓存 · WebGPU mip 合成 · 工具]
    WK[Web Worker<br/>无损分块编解码 · 8K 导出编码]
    RH[按需渲染端 I5<br/>认领任务 · 代码作画 · 回看 · 导出]
    SB[共享沙箱宿主 I5<br/>复用 scene-sandbox + paint 入口]
  end
  subgraph BE[后端 backend/internal]
    API[platform/httpapi<br/>手写路由注册 + OpenAPI 生成物]
    AG[creativeagent<br/>图像工具 · 耗时任务 · 外发同意]
    ID[creativeimagedoc 新包<br/>文档端口 · 清单校验 · 导出 · 任务]
    CV[creativecanvas<br/>core.layered_image · 多类型过时端口 · 写回]
    DOC[creativedocument<br/>通用文档底座]
    CT[creativecontent<br/>layered_image restrictedKinds]
    MD[creativemedia<br/>分块字节 · 配额 · GC · 320MiB 导出]
    STG[creativestaging<br/>通用大导出暂存目标]
  end
  UI --> ST --> ENG --> WK
  RH --> ENG
  RH --> SB
  ST -->|命令 · 分块上传 · 导出| API
  API --> ID
  API --> AG
  AG --> ID
  ID --> DOC --> CT
  ID --> MD
  ID --> STG
  ID --> CV
```

### 真实代码挂载点清单（2026-12-07 `origin/develop` 核实）

以下挂载点均已在当前 `origin/develop` 源码确认，供各子项精确落地：

| 层次 | 真实代码路径 | 挂载与改动方式 | 所属批次 |
|---|---|---|---|
| 后端新包 | `backend/internal/creativeimagedoc/`（新建） | 实现 `creativedocument.Type`（`layered_image` ↔ `core.layered_image`）、分块清单校验、导出与指纹、run-changes 与客户端任务 | `I1`–`I5` |
| 文档注册与启动装配 | `backend/internal/creativedocument/registry.go`<br>`backend/cmd/server/main.go`<br>`backend/cmd/creative-worker/main.go` | 两进程导入 `creativeimagedoc` 完成注册；`cmd/server/main.go:330` 注册多类型 `ExportFreshness`；worker 挂载客户端任务清扫 | `I1`, `I5` |
| 共享内容安全门禁 | `backend/internal/creativecontent/content.go:133` | `layered_image` 加入 `restrictedKinds` 并补 `Payload.LayeredImage` 校验分支，仅 `WriteDocumentAndRetain` 可写（防绕过校验直接挂节点/资产） | `I1` |
| 媒体上限、分块与 GC | `backend/internal/creativemedia/config.go:27-46`<br>`backend/internal/creativemedia/service.go:185-198`<br>`backend/internal/creativemedia/gc.go:62-72`<br>`backend/internal/creativereference/projection.go` | 复用/推广 `SceneExportMaxBytes`（320 MiB）支持图像大导出；新增分块对象存储与 GC 持有判定（文档修订 → 分块引用） | `I1` |
| 暂存上传目标 | `backend/internal/creativestaging/staging.go:34-48` | 将 `SceneExportTarget` / `LockSceneExport` 推广或并列支持图像文档大导出暂存作用域校验 | `I1` |
| 画布导出、过时与写回 | `backend/internal/creativecanvas/scene_exports.go:257-320`<br>`backend/internal/creativecanvas/image_edit.go:62-106`<br>`backend/internal/creativecanvas/events.go:36` | 将单例 `ExportFreshness` 推广为按 `type_key` 路由的注册表；复用 `image_edit.go` 的版本追加事务实现「写回原图片节点」并对齐 `canvas-collaboration-versioning` 的 `actor_kind` 与 `expandGroups`；沿用静默心跳 SSE | `I1` |
| HTTP 路由与 OpenAPI | `api/openapi.yaml`<br>`backend/internal/platform/httpapi/creative_documents.go:17-36`<br>`backend/internal/platform/httpapi/creative_agent.go:14` | OpenAPI 变更运行 `make generate` 提交 Go/TS 生成物；**在 `creative_documents.go` 与 `creative_agent.go` 显式手写注册新路由**（记忆教训 `2026-11-12`）；扩展 `GET /creative/documents/:id/run-changes` 按 `type_key` 分发 | `I1`, `I5` |
| 助手工具与后台任务 | `backend/internal/creativeagent/scene_tools.go`（参照模式）<br>`backend/internal/platform/store/migrations/`（当前最新 `0089`） | 新增图像读写/编辑/作画/回看/导出工具，对接 `creative_agent_tool_tasks`（`run_in_background` 与终态触发器模式同 `0085`/`0089`）及 `data: 账号外发同意` 门禁 | `I5` |
| 前端编辑器新目录 | `frontend/src/creative-image/`（新建） | 全屏编辑器外壳、状态层、解耦光栅引擎、Web Worker、渲染端与沙箱适配 | `I1`–`I5` |
| 画布集成与入口 | `frontend/src/creative-canvas/editor/WorkspacePage.tsx:260,2138-2160`<br>`CanvasView.tsx`、`ImageEditor.tsx`、`outbox.ts`、`KindIcon.tsx`、`NodeOutline.tsx`、`outline.ts`、`AgentPanel.tsx` | 将 `editingScene` 推广为全屏文档编辑挂载点（共享右侧 `AgentPanel` 与 `parked` 让位）；图片节点「图片编辑」菜单新增「在编辑器中精修」；画布节点渲染预览图与过时角标 | `I1`, `I5` |
| 暗房视觉与布局复用 | `DESIGN.md`<br>`frontend/src/creative-canvas/editor/workspace.css:252-315`<br>`frontend/src/creative-scene/layout.ts`、`components/DarkroomSelect.tsx`、`SplitHandle.tsx` | 消费 `.cc-workspace` v6 token，零玻璃模糊、零原生 `<select>`；遵循 `1440px` / `1200–1439px` / `<1200px` 三档桌面宽度协议与 `MIN_VIEWPORT_WIDTH = 520px` 下限 | `I1` |
| 沙箱与按需任务认领 | `frontend/src/creative-scene/sandbox/`、`frontend/public/scene-sandbox/csp.txt`<br>`frontend/src/creative-scene/host/launcher.ts` | 复用隔离沙箱新增 `paint` 编译入口；画布页任务认领器扩展图像任务类型，空闲画布零加载光栅引擎 | `I5` |
| 着色器静态检查守卫 | `frontend/scripts/creative-scene-shading.test.ts:21-22,49` | 当前在全 `frontend/src/` 禁用 `wgslFn`/`wgslTagFn`；I0 定案后若用 `wgslFn` 须显式评审豁免边界，若用原生 WebGPU `createShaderModule` 则新增独立静态守卫 | `I0`→`I1` |

## 技术选型

| 方面 | 采用 | 理由 | 边界与备选 |
|---|---|---|---|
| 编辑器整体 | 自研外壳 + 自研分块 WebGPU 合成核心 + 构件库 | Photopea 闭源；PhotoCraft 仍处 alpha、UI 为 egui 且自带文档模型；photobaer 为 AGPL（research §2、§5） | `I0` 对照组（PhotoCraft 引擎 WASM + 自研 React UI）显著更优时向 Owner 提出重议 |
| 界面与视觉 | React 19 + TS `strict: true` + `DESIGN.md` v6 近黑暗房 token（`.cc-workspace`） | 与创意空间 2D 画布及 `scene-editor-ux-redesign` 统一暗房视觉语言（`#0b0b0c`、`--primary` 白色主操作、`--run` 琥珀仅用于运行中、零玻璃模糊） | 复用或抽取 `DarkroomSelect` / `SplitHandle` 等无原生 `<select>` 控件 |
| GPU 合成 | WebGPU 分块 mip 合成；着色写法二选一由 `I0` 定：TSL（含 compute）或原生 WGSL compute | 8K 级单层 RGBA8 达 241–419 MB 且超 WebGPU 8192 默认纹理边长，必须分块 mip 合成 | 选 TSL 共用 `patterns: 场景着色写法`；选原生 WGSL 新增 2D 光栅着色契约并审定 `creative-scene-shading.test.ts` 范围。WebGL2 兜底见未决事项 3 |
| Worker 重计算 | Web Worker（分块无损编解码、8K 导出编码、选区羽化与填充计算） | 避免阻塞主线程与画笔输入事件 | 引入 Rust/WASM 工具链须先经 Owner 同意 |
| 算法参考 | PhotoCraft（Apache-2.0）clean-room 实现与公开标准（W3C Compositing / Photoshop 混合与调整数学） | 许可商用安全；移植文件头标注上游版本与许可并在 NOTICE 汇总 | Phase 1 仅需 27 混合模式、自由变换重采样、5 种调整、加深减淡与基础笔刷引擎 |
| 绘画代码沙箱 | 复用既有 `patterns: 客户端代码沙箱` | 已有 opaque-origin iframe + classic Worker + CSP + Chromium/WebKit 安全样例集 | 新增 `paint` 编译入口与绘制指令上限/越界校验 |
| 存储 | PostgreSQL + 现有对象存储驱动（OSS） | 沿用平台底座与 ADR-001 账号隔离 | — |
| 明确排除 | Photopea、photobaer（AGPL）、Canvas2D 合成 | 许可冲突或预乘 alpha / 性能无法支撑 8K 专业修图 | Phase 2 引入 `.abr`（`ag-psd` MIT）与 AI 分割（Apache-2.0 / MIT）仍严守许可红线 |

## 关键机制

### 1. 8K 像素分块与不可变保存

**采用**：
- 每个像素图层与图层蒙版按固定网格切块；全透明分块（或与蒙版默认色一致的分块）不存储，清单省略对应坐标。
- 分块按 `(account_id, content_hash)` 寻址，写入后不可变。历史修订之间、复制图层之间、以及 50% 灰中性色图层的全部同质分块自动内容去重（新建 8K 中性灰柔光图层仅存 1 块）。
- 像素单元（`layer:<id>:pixels` / `layer:<id>:mask`）的值为分块清单。画一笔只替换受影响的脏分块哈希，增量保存体积仅与改动面积成正比。
- 编码必须精确无损且严禁经过 Canvas2D（Canvas2D 预乘 alpha 会导致低透明度 RGB 精度永久丢失）。
- 提交流程：本地先落盘到内存/可选 OPFS 脏分块 → 一笔或一次操作结束（连续快速笔触按时间窗口合并）→ Worker 编码并算哈希 → 批量查询并上传服务端缺失分块 → outbox 提交文档命令产生新修订。服务端在提交事务内校验清单中所有分块均存在、归属当前账号、已通过结构校验。

**假设（由 `I0` 实测定案）**：
- 分块边长：`256` vs `512`；无损编码格式：原始 RGBA + deflate/zstd vs 自编码无损 PNG/WebP。
- 分块上传路径（经服务端代理 vs 对象存储直传签名）与批量缺失查询接口形态。
- OPFS 本地未提交工作副本的取舍、分块校验同步/异步策略、分块计入账号 `20 GiB` 配额与 GC 持有方式。

### 2. WebGPU 8K 分块 mip 合成管线

- 统一管线服务视口、预览图、助手回看与 8K 整图导出（不变量 I3）。
- 仅将当前视口可见范围及对应缩放级别（mip）的分块驻留显存，绕开 WebGPU 默认 `maxTextureDimension2D = 8192` 限制并控制显存峰值。
- 按 PSD 语义自底向上求值：穿透组与隔离组、剪贴组、图层蒙版（含浓度与羽化）、27 种混合模式（sRGB 编码值计算、浮点中间态、写回 8 位统一取整）、5 种常规调整图层（含蒙版与剪贴）。
- 编辑单图层时缓存其下方与上方合成结果，画笔/加深减淡涂抹仅重算脏分块区域（假设，`I0` 验证加速比）。
- 严格遵循 `patterns: 场景着色写法` 已沉淀的 WebGPU 防踩坑经验（避免按像素分叉内做隐式导数采样导致 NaN 块、注意 Metal 单阶段 16 纹理绑定上限与 DPR 整数取整一致性）。
- 整图导出按分块离线渲染后在 Worker 中无损拼接并编码为 PNG / JPEG / WebP。

### 3. 撤销、多标签同步与并发冲突

- **本人撤销栈**：记录每步的「单元 → 前后值」。像素撤销仅切回旧分块清单（分块不可变，零重算上传）。若待撤销单元已被助手或其他写入者推进，跳过该步并提示真实写入者，绝不覆盖。
- **静默心跳与引用保稳**：消费 `api: 画布实时失效通知流`（15 秒空闲仅 `: heartbeat`，零误刷新）。收到真实 `invalidate` 重读快照时，若修订号与内容未变化，保持 Zustand store 中快照/图层对象引用不变，杜绝触发 GPU 缓存重建或闪屏。
- **并发冲突处置**：
  - 参数单元（`layer:<id>` 等）遇 409 冲突时，重读该单元并提示或按安全规则重放未冲突操作。
  - 像素单元不做像素级合并：遇冲突以服务端权威版本为准，本地未提交笔触另存为独立新图层「未合并的改动」，绝不静默丢弃摄影师笔触（假设，`I1` 定稿）。
  - 助手正在操作的图层在图层面板中以 `--run` 琥珀柔光高亮提示，降低人机互撞概率。
- **历史与回退**：分组历史版本列表（只读预览 + 恢复为新版本）+ 助手面板「本轮改动清单」（逐项「恢复这一处」+ 同视口「对比改前」+ 整轮撤回，I5 落地）。

### 4. 全屏暗房编辑器外壳与 `AgentPanel` 共存（对齐 `DESIGN.md`）

- **视觉规范（最高优先）**：严格消费 `frontend/src/creative-canvas/editor/workspace.css` 的 `.cc-workspace` v6 近黑中性 token（`--bg: #0b0b0c`、`--s1: #151516`、`--s2: #1b1b1d`、`--s3: #252527`、`--fg: #ededee`、`--primary: #f4f4f5`、`--run: #e2a453` 仅表示运行中），零玻璃模糊、零彩色装饰噪音，保证摄影图像成为唯一高饱和主体。
- **工作台分区**（由 `type:prototype` 子卡基于本方案与 `DESIGN.md` 深化出定稿视觉与状态稿）：
  - **顶栏（40px）**：返回画布、文档名内联编辑、保存态、文档尺寸/缩放读数、历史版本/代码作画抽屉开关、对比改前、导出主操作（`--primary`）、助手开关。
  - **工具选项栏（36px）**：随当前工具动态展示核心参数（画笔大小/硬度/不透明度/流量/平滑、加深减淡范围/曝光/保护色调、选区运算与羽化、渐变类型、自由变换数值/确认取消、裁切比例/删除像素开关）。
  - **左侧紧凑工具轨（36–40px）**：仅包含 Phase 1 真实工具（移动 `V`、矩形/椭圆选框 `M`、套索 `L`、裁切 `C`、吸管 `I`、画笔 `B`、橡皮擦 `E`、油漆桶/渐变 `G`、加深/减淡 `O`、抓手 `H`、缩放 `Z`、前/背景色块 `D`/`X`），**绝不展示任何 Phase 2 禁用占位图标**。
  - **中央 8K 视口**：棋盘格透明底（中性低对比暗灰）+ 硬件加速画布 + 选区蚂蚁线/自由变换控点/画笔笔尖光标 + 底部精简状态条（缩放、坐标/尺寸、快捷键提示、WebGPU 状态）。
  - **右侧属性与图层坞（可调宽/折叠）**：上方按上下文展示「调整图层属性 / 画笔与工具参数 / 信息直方图」，下方为「图层面板」（混合模式 `DarkroomSelect`、不透明度/填充、四种锁定图标、图层列表含缩略图/蒙版缩略图/剪贴指示/助手编辑中 `--run` 标记，底栏含新建图层[Alt 弹出含中性色对话框]/新建组/添加蒙版/新建 5 种调整图层/删除）。
  - **最右侧共享画布 `AgentPanel`**：沿用 `WorkspacePage.tsx` 与 `frontend/src/creative-scene/layout.ts` 的三档桌面宽度协议（`≥ 1440px` 宽松共存、`1200–1439px` 紧凑收缩、`< 1200px` 互斥自动收纳保证 `viewportWidth ≥ 520px`），以及临时抽屉（历史版本 / 绘画代码参数）互斥让位策略。
- **Photoshop 2026 交互约定与浏览器保留键**：
  - `I1` 建立「快捷键与交互对照表」沉淀到文档；新建图层对话框（`Ctrl/Cmd+Shift+N` 或 Alt 点新建图层按钮）按混合模式动态显示「填充 `<模式>` 中性色」复选框（柔光/叠加/强光/亮光/线性光/点光 → 50% 灰；正片叠底类 → 白；滤色类 → 黑）。
  - 浏览器保留组合键（`Ctrl/Cmd+Shift+N`、`Ctrl/Cmd+T`、`Ctrl/Cmd+W`、`Ctrl/Cmd+N`）：优先在可截获环境（PWA / 全屏 Keyboard Lock）直通原键位；普通标签页提供 PS 自身替代交互（如 Alt 点击新建）与统一加 Alt 替代组合，并在菜单与提示中并列显示（最终兼容矩阵由 `I0` 实测定案）。

### 5. 预览图、导出回画布、写回原节点与过时检测

- **预览图**：保存后空闲时渲染长边约 `2048` 的缩小图，经暂存上传写入文档，不推进单元修订号；编辑器关闭且文档被助手改动时，由 I5 渲染端刷新预览（刷新前画布节点标明「预览更新中」）。
- **导出（I1）**：
  - 支持格式：PNG / JPEG / WebP 与质量设置，尺寸固定等于文档尺寸（缩放导出为后续）。
  - **大导出上限同步**：不再受旧 `25 MB` 限制；当前 `creativemedia/config.go` 已具备 `ImageMaxBytes = 50 MiB` 与 `SceneExportMaxBytes = 320 MiB`。拟将 `creativestaging.SceneExportTarget` 推广为支持 `layered_image` 的大导出暂存作用域，直接复用 `320 MiB` 导出上限（由 `I0` 实测 8K PNG 体积验证）。超限时明确失败报错，绝不静默降质或缩图。
  - **落新图片节点**：复用 `creativecanvas/scene_exports.go` 的避让落位逻辑在文档节点旁建 `core.image` 节点。
  - **写回来源图片节点**：仅当文档由某 `core.image` 节点打开且该节点仍存在时可选；复用 `creativecanvas/image_edit.go` 的版本追加事务（生成可撤销的新 `edit` 版本并同步 `fitMediaSize` + `expandGroups`，对齐 `canvas-collaboration-versioning` 的 `actor_kind` 与 `change_reason` 归属）。
- **过时检测**：
  - 推广 `data: 导出图来源` 的 `based_on`（兼容既有 `scene_document_id` 字段，新增图像文档来源分支：文档 ID、修订、导出参数、内容修订 ID、合成指纹）。
  - 推广 `creativecanvas.ExportFreshness` 为按文档 `type_key` 注册的多类型端口（`cmd/server/main.go` 分别注册 `scene` 与 `layered_image`），画布读取时零反向依赖计算 `current` / `stale` / `unavailable`。文档改回原样（合成指纹一致）自动恢复 `current`；原节点切回旧版本时 `based_on` 不生效。

### 6. AI Native 助手、代码作画与平台契约对齐（I5）

- **工具集（I5 定最终精确命名）**：
  - `read_image_doc`：读取画布尺寸、图层树、蒙版/调整参数、`revision`、`changes_since_last_write` 及可选预览图（仅在模型支持视觉且满足 `data: 账号外发同意` 时返回图片）。
  - `edit_image_doc`：基于 `based_on_revision` 提交原子参数化命令（图层增删/显隐/排序/混合模式/不透明度/锁定、蒙版启用/浓度/羽化、5 种调整图层增改、仿射变换平移/缩放/旋转、`revert_run` 撤回本轮）；遇他人并发改同单元返回结构化冲突，礼让摄影师不盲目覆盖。
  - `paint_image`：向隔离沙箱提交绘画代码（JS 模块 + `params` schema/值），输出受校验的 `draw ops`（内置画笔笔触、填充、线性/径向渐变），经画笔引擎渲染至指定或新建图层，并持久化 `paint_source` 支持摄影师「调参数重画」。
  - `inspect_image`（仅前台，同 `render_view`）：按指定区域/缩放渲染合成图供助手当场审视效果。
  - `export_image`：按导出参数触发渲染端渲染并导出回画布（或写回原节点）。
- **耗时工具前后台机制对齐**：
  - `paint_image`、`export_image` 接入 `data: 助手耗时工具任务与完成通知` 与 `api: 耗时工具的等待参数与结果`，支持可选 `run_in_background: boolean`、前端卡片「转后台 / 取消」、完成系统消息通知与对话空闲自动开轮（受 5 轮连环上限、外发同意与积分门禁约束），并在工具说明注明「放到后台后仍由创作者页面渲染，页面关闭时任务过期」。
  - `inspect_image` 严格仅支持前台等待（不设后台模式，停靠等待期间释放会话槽位）。
- **客户端任务与按需渲染端**：
  - I5 开工前与 `scene-editor-3d`、`creative-mcp-server` 拍板：是将 `creative_scene_jobs` 推广为多文档通用的 `creative_document_jobs`，还是采用独立表 `creative_image_jobs` + 共享前端 `PageLauncher` 分发框架与 `creative_agent_tool_tasks` 终态触发器（推荐方案见未决事项 7）。
  - 画布页认领器（参照 `frontend/src/creative-scene/host/launcher.ts`）监听 `onCanvasInvalidate`，空闲画布绝不加载光栅引擎；仅在有待办图像任务且设备满足桌面 WebGPU 能力时动态加载渲染端执行。
- **账号级外发同意对齐**：
  - 运行建单、重试与图预览返回严格复用 `data: 账号外发同意`（`creative_egress_consent_states`）与 `api: 建运行与重试的外发准入`；撤回同意后在下次模型调用前停止，不产生未授权外发。
- **沙箱安全**：
  - 复用 `frontend/public/scene-sandbox/csp.txt` 严格 CSP 与 opaque-origin iframe + 每次新建 classic Worker + 5 秒硬超时。
  - 在 `make check-frontend` 沙箱安全样例集上扩展绘画专用攻击样例：绘制指令超量、坐标/半径越界、非有限数（`NaN`/`Infinity`）、畸形 JSON 结构、企图访问网络/cookie/父页 DOM。

## 接口与数据演进总览

- **沿用通用文档底座端点**：`GET/POST /api/v1/creative/documents/{id}[/commands|/revisions|/trash|/untrash|/purge|/conversation]` 及画布 `add_node` 新建/放回文档节点。
- **`I0` 之后、`I1` 开工前经 `lti epic revise` 补齐**：分块缺失查询与上传、图像文档命令、导出图像文档、预览图写入、`data: 导出图来源` 推广；OpenAPI 变更后执行 `make generate` 提交 Go/TS 两份生成物并手写补齐 `httpapi` 路由注册。
- **数据存储与迁移**：
  - 当前 `origin/develop` 最新迁移为 `0089_creative_scene_jobs_tool_task_terminal_trigger`，后续迁移号在 `I1`/`I5` 开工时按当时最新编号顺延分配。
  - `creative_contents` 的 `kind` CHECK 扩展 `layered_image`（并列入 `restrictedKinds`）。
  - 新增像素分块登记表（含 `account_id`、内容哈希、尺寸、编码、校验状态），经 `creativereference` 接入 `creativemedia` GC 持有判定，归属配额与回收由 `creativemedia` 统一托管。
  - 回滚策略：库内出现 `layered_image` 文档或像素分块后拒绝破坏性回滚，统一采用前向修复（沿用场景策略）。

## 验证与交付

- **`I0` 建立 8K 基准**（存入 evidence）：
  - 参考设备规格；
  - 8K 级基准文档（如 60MP 9504×6336 人像原片 + 8K 8192×8192 / 7680×4320 场景导出图，10–20 层）；
  - Photoshop 参考图集（27 混合模式、5 种调整图层、加深/减淡三档范围及保护色调，由 Owner 协助用 PS 出图）。
  - 实测确定的性能数值目标、图层数上限与像素误差阈值经 `lti epic revise` 写入本节。
- **一致性与确定性**：在 Photoshop 参考图集上逐像素比对误差阈值；同一快照两次导出 SHA-256 逐字节/逐像素相同。
- **视觉与布局验证**：遵循 `DESIGN.md` 与 `AGENTS.md`「测试不是唯一的验证手段」，在浏览器实测计算值（`getComputedStyle` 核验 v6 token、`1440 / 1280 / 1024` 宽度下 `viewportWidth ≥ 520px` 与 `AgentPanel` 共存、零玻璃模糊、零原生 `<select>`），并与冻结的原型定稿截图对照。
- **沙箱安全**：绘画代码沿用并扩展 Chromium / WebKit 沙箱安全样例集。
- **许可合规**：移植代码文件头标明上游来源、版本与许可并汇总至 NOTICE；严禁 GPL / AGPL / 非商用依赖。
- **分层门禁**：按 `AGENTS.md`「验证范式」选取影响面定向测试，合回 `develop` 前在主检出跑绿 `make check-merge`（含 `make generate-check`）。

## 未决事项

### Phase 1 待决事项（`I0`–`I5`）

| # | 问题 / 假设 | 影响 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| 1 | 8K 像素分块与保存参数：分块边长（256/512）、无损编码、上传路径（代理/直传）、批量查缺协议、提交合并窗口、是否启用 OPFS、校验同步/异步、配额计费；及据此定稿的 `data: 图像文档`、`data: 像素分块`、`api: 图像文档命令`、`api: 上传像素分块`、`api: 导出图像文档` | `I1` 及后续全部子项 | `I0` 实测后经 `lti epic revise` 补齐并批准 | `I1` 开工前 |
| 2 | WebGPU 着色写法：three.js TSL（含 compute）还是原生 WebGPU WGSL compute；与 `frontend/scripts/creative-scene-shading.test.ts` 静态检查边界如何划分 | `I1` 合成器与前端门禁 | `I0` 实测对比可行性与 8K 性能 | `I1` 开工前 |
| 3 | 编辑器是否强依赖 WebGPU，WebGL2 兜底能否撑住 8K 分块合成 | 可打开编辑器的设备范围 | `I0` 实测；若必须 WebGPU，呈报 Owner 拍板后写入设计（预览/导出查看不受影响） | `I1` 开工前 |
| 4 | 参考设备、8K 基准文档、打开/画笔/拖动/保存/导出性能目标、单文档图层数上限与 PS 像素误差阈值 | `AC-3`、`AC-7` | `I0` 实测 + Owner 协助提供 PS 参考图 | `I1` 开工前 |
| 5 | 对照组：PhotoCraft 引擎编译为 WASM（不含 egui）+ 自研 React 外壳 | 核心引擎选型 | `I0` 同基准实测；仅在显著更优且集成风险可控时提请 Owner 重议 | `I1` 开工前 |
| 6 | 8K 无损 PNG 导出体积与大导出上限：当前 `origin/develop` 已将 `ImageMaxBytes` 提至 `50 MiB`、`SceneExportMaxBytes` 提至 `320 MiB`。需确认图像大导出是否直接推广复用 `320 MiB` 上限机制，以及对账号 `20 GiB` 配额的影响 | `I1` 导出与存储成本 | `I0` 实测 8K PNG / JPEG / WebP 实际体积，Owner 确认上限策略 | `I1` 开工前 |
| 7 | 跨 Epic 共享接口归属协调：① `I1` 推广 `data: 导出图来源`、`ExportFreshness` 及写回原节点衔接 `canvas-collaboration-versioning` C2–C4；② `I5` 客户端任务是推广 `creative_scene_jobs`（须与 `scene-editor-3d`、`creative-mcp-server` 协调）还是采用独立 `creative_image_jobs` + 共享前端 `PageLauncher` 分发与 `creative_agent_tool_tasks` 触发器 | `I1` 导出过时、`I5` 渲染端与跨 Epic 零冲突 | `I1` 前同步 `canvas-collaboration-versioning` 最新合并态；`I5` 前定案客户端任务表归属（**Architect 倾向采用独立 `creative_image_jobs` + 共享前端认领器与 `creative_agent_tool_tasks` 触发器**，彻底避免与 `creative-mcp-server` C3 争抢 `data: 场景客户端任务` 所有权） | `I1` / `I5` 开工前 |
| 8 | 浏览器保留快捷键（`Cmd/Ctrl+Shift+N`、`Cmd/Ctrl+T`、`Cmd/Ctrl+W`、`Cmd/Ctrl+N`）在普通标签页、全屏 Keyboard Lock、PWA 窗口下的实测表现；以及是否将创意空间配置为可安装 PWA | `I1` 快捷键对照表与创意空间全局能力 | `I0` 跨浏览器实测；是否启用 PWA 交由 Owner 拍板 | `I1` 开工前 |
| 9 | 全屏图像编辑器工作台交互原型（`type:prototype`）：工具栏、选项栏、图层/蒙版/调整坞与右侧共享 `AgentPanel` 的最终视觉与多宽度状态 | `I1`–`I5` 前端外壳 | 本次规划期由 `LTI UI/UX Designer` 产出定稿视觉证据，随 Gate #1 一并批准 | 本 Epic 激活前 |

### Phase 2 远期未决事项（不阻塞 Phase 1 激活与 `I0`–`I5`）

| # | 问题 | 所属 Phase 2 方向 | 解决方式 |
|---|---|---|---|
| P2-A | `.abr` 动态属性（抖动/散布/纹理/双重画笔）支持边界 | `P2-1` 画笔资产库 | 按样本 ABR 实测，不支持属性导入时明确列出 |
| P2-B | 服务端选择主体供应商与浏览器端分割模型（SAM 2.1 / SlimSAM）自托管 | `P2-7` 智能选区 | 复用 `cg-composite` CG-11 选型结果，并评估模型自托管 |
| P2-C | `gpt-image-2.5` 带蒙版编辑支持度与接缝质量 | `P2-7` 生成式填充 | 复用 `cg-composite` CG-41 供应商验证结论 |
| P2-D | 中文字体方案（内置可商用开源字体 vs 上传字体资产） | `P2-8` 文字图层 | Phase 2 文字子项开工前由 Owner 拍板 |
| P2-E | 是否采用 SAM 3（Meta 自定义许可） | 远期增强 | 若需采用，上线前须法务确认 SaaS 适用性 |
