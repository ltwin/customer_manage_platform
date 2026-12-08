# Epic 技术方案：创意空间的轻量级分层图像编辑器（8K + AI Native）

## 设计上下文

需求与分期边界见 [proposal.md](proposal.md)，探索共识与冲突预检见 [discovery/brainstorm.md](discovery/brainstorm.md)，开源与 AI 选型证据见 [discovery/research/editor-and-ai-options.md](discovery/research/editor-and-ai-options.md)，UI/UX 原型规格与冻结视觉证据见 [discovery/research/ui-ux-prototype.md](discovery/research/ui-ux-prototype.md)，异构设计红队评审见 [discovery/research/phase1-redteam-review.md](discovery/research/phase1-redteam-review.md)，Phase 1（`I0`–`I5`）与 Phase 2 交付路线见 [roadmap.md](roadmap.md)。

采用方案一句话概括：

> 图像文档是一份**与 PSD 概念对齐的图层树 JSON**，按单元做版本控制；图层与蒙版像素切成**按内容哈希寻址的不可变分块**，文档快照仅引用分块清单。8K 级合成、编辑、预览和导出均在**浏览器**内经同一条 WebGPU 分块 mip 合成管线完成；服务端只校验结构、托管分块与配额，并经**客户端任务 + 后台耗时工具机制**把需要像素合成与沙箱作画的助手工作派给页面渲染端。

本方案沿用并同步至 **2026-12-07 `origin/develop`** 的已交付平台模式与契约：
- **通用文档底座**（`architecture: 通用文档底座`、`patterns: 文档类型端口`、`data: 通用文档`）：修订、单元并发、恢复、回收站、画布接入。图像文档注册为 `layered_image` ↔ `core.layered_image`。
- **3D 场景与全屏暗房工作台**（`architecture: 场景模块`、`scene-editor-ux-redesign`、`DESIGN.md` v6）：全屏嵌入编辑视图与共享右侧 `AgentPanel` 三档桌面宽度让位、outbox 静默保存、本人撤销栈、客户端任务与按需加载渲染端、导出落成画布图片节点并记录 `based_on`。
- **实时失效流**（`api: 画布实时失效通知流`，`canvas-collaboration-versioning` C1 已交付）：15 秒空闲心跳静默，仅真实提交推 `invalidate`；前端同修订无变化重读须保稳引用，杜绝无谓重绘（`2026-12-04-scene-session-rebase-heartbeat-identity`）。
- **客户端代码沙箱**（`patterns: 客户端代码沙箱`）：复用独立 opaque-origin iframe + classic Worker 沙箱，并于 I5 通过具名修订 `patterns: MODIFY 客户端代码沙箱` 扩展独立 `paint` 绘画指令回包协议（与原几何 GLB 协议严格分离，零放松既有几何校验）。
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
  - 同一快照与参数下，两次导出**解码后的 RGBA 像素逐像素完全相同**（不以编码器封装字节如 PNG IDAT 切分差异作为发布门槛）。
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
  - `id`（`lyr_<21位nanoid>`）、名称、显示开关、受控 7 档颜色标记（`none | red | orange | yellow | green | blue | gray`，与 PSD 色彩标签兼容并保护暗房中性基准）。
  - `opacity`（不透明度）与 `fill_opacity`（填充不透明度——Phase 1 保留字段并与 PSD 对齐，当前无图层样式时与不透明度等效乘入像素透明，Phase 2 引入图层样式后无需迁移模型）。
  - **27 种 Photoshop 混合模式**（组额外支持 `pass_through` 穿透）：正常、溶解、变暗、正片叠底、颜色加深、线性加深、深色、变亮、滤色、颜色减淡、线性减淡（添加）、浅色、叠加、柔光、强光、亮光、线性光、点光、实色混合、差值、排除、减去、划分、色相、饱和度、颜色、明度。
  - 剪贴标记（I2）：剪贴至下方最近的非剪贴基底图层。
  - 四种锁定：位置锁定、全部锁定（I1）；透明度锁定、像素锁定（I2）。
  - 图层蒙版（I2）：像素蒙版（独立分块清单/根引用），含启用、浓度、羽化、默认色（白/黑）。
- **像素图层（I1）**：偏移 + 像素分块清单（优先验证外置不可变清单根引用，避免撞破通用文档 `512 KiB` 快照上限）；**显式分离画布可见矩形（受 I8 约束）与图层像素逻辑边界及资源上限**——允许关闭「删除裁剪的像素」时保留负偏移与跨裁切边像素，但受每层最大像素包围盒与单文档分块总数上限保护。若由 I5 代码作画产生，额外携带只读 `paint_source`（代码、`params_schema`、当前 `params`、只读 `initial_params`、所用内置画笔定义副本）供调参数重画与「恢复助手初始参数」。
- **图层组（I1）**：子图层列表；默认穿透模式（`pass_through`），支持改为普通隔离模式；支持不透明度与图层蒙版（I2）。
- **常规调整图层（I4，Phase 1 共 5 种）**：`curves`（曲线）、`levels`（色阶）、`hue_saturation`（色相/饱和度）、`brightness_contrast`（亮度/对比度）、`color_balance`（色彩平衡），作用于下方合成结果（剪贴时仅作用于基底），支持自带蒙版。
- **Phase 2 扩展预留位（不在 I0–I5 实现）**：`layer_styles`（图层样式）、`blend_if`（混合颜色带）、`text` 图层类型、`paths` 文档级路径列表、扩展调整类型（色调分离/可选颜色等）。
- **单元划分（假设，I0 后定稿）**：`meta`（标题）、`canvas`（尺寸与分辨率）、`layers`（集合单元：图层树结构、层级与顺序）、`layer:<id>`（图层属性、锁定、蒙版元数据与调整参数）、`layer:<id>:pixels`（像素分块清单）、`layer:<id>:mask`（蒙版分块清单）。当图层增删或层级变化时，`Touched` 必返回集合单元 `layers`（遵循 `patterns: 文档类型端口`）。

## 架构设计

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
| 媒体上限、分块与 GC | `backend/internal/creativemedia/config.go:27-46`<br>`backend/internal/creativemedia/model.go:32-38`<br>`backend/internal/creativemedia/service.go:136-198`<br>`backend/internal/creativemedia/worker.go:309,592`<br>`backend/internal/creativemedia/candidates.go:100-106`<br>`backend/internal/creativemedia/gc.go:62-72`<br>`backend/internal/creativereference/projection.go` | **贯通「创建 → worker 校验 → 暂存 → 新节点/写回采用」全链路**推广 `320 MiB` 大导出上限（保留旧场景无作用域上传兼容）；建立分块「上传暂存 TTL → 命令提交同事务交接每版持有 → purge 释放 → GC 回收与配额释放」完整持有闭环 | `I1` |
| 暂存上传目标 | `backend/internal/creativestaging/staging.go:34-48` | 将 `SceneExportTarget` / `LockSceneExport` 推广或并列支持图像文档大导出暂存作用域校验 | `I1` |
| 画布导出、过时与写回 | `backend/internal/creativecanvas/scene_exports.go:257-320`<br>`backend/internal/creativecanvas/image_edit.go:62-106`<br>`backend/internal/creativecanvas/events.go:36` | 将单例 `ExportFreshness` 推广为按 `type_key` 路由的注册表；复用 `image_edit.go` 的版本追加事务实现「写回原图片节点」并对齐 `canvas-collaboration-versioning` 的 `actor_kind` 与 `expandGroups`；沿用静默心跳 SSE | `I1` |
| HTTP 路由与 OpenAPI | `api/openapi.yaml`<br>`backend/internal/platform/httpapi/creative_documents.go:17-36`<br>`backend/internal/platform/httpapi/creative_agent.go:14` | OpenAPI 变更运行 `make generate` 提交 Go/TS 生成物；**在 `creative_documents.go` 与 `creative_agent.go` 显式手写注册新路由**（记忆教训 `2026-11-12`）；扩展 `GET /creative/documents/:id/run-changes` 按 `type_key` 分发 | `I1`, `I5` |
| 助手工具与后台任务 | `backend/internal/creativeagent/scene_tools.go`（参照模式）<br>`backend/internal/platform/store/migrations/`（当前最新 `0089`） | 新增图像读写/编辑/作画/回看/导出工具，对接 `creative_agent_tool_tasks`（`run_in_background` 与终态触发器模式同 `0085`/`0089`）及 `data: 账号外发同意` 门禁 | `I5` |
| 前端编辑器新目录 | `frontend/src/creative-image/`（新建） | 全屏编辑器外壳、状态层、解耦光栅引擎、Web Worker、渲染端与沙箱适配 | `I1`–`I5` |
| 画布集成与入口 | `frontend/src/creative-canvas/editor/WorkspacePage.tsx:260,1870-1873,2138-2160`<br>`CanvasView.tsx`、`ImageEditor.tsx`、`outbox.ts`、`KindIcon.tsx`、`NodeOutline.tsx`、`outline.ts`、`AgentPanel.tsx` | 将 `editingScene` / `core.scene` 判别推广为全屏文档编辑挂载点（覆盖快捷键屏蔽、共享右侧 `AgentPanel` 与 `parked` 让位及助手上下文）；图片节点「图片编辑」菜单新增「在编辑器中精修」；画布节点渲染预览图与过时角标 | `I1`, `I5` |
| 暗房视觉与布局复用 | `DESIGN.md`<br>`frontend/src/creative-canvas/editor/workspace.css:252-315`<br>`frontend/src/creative-scene/layout.ts`、`components/DarkroomSelect.tsx`、`SplitHandle.tsx` | 消费 `.cc-workspace` v6 token，零玻璃模糊、零原生 `<select>`；遵循 `1440px` / `1200–1439px` / `<1200px` 三档桌面宽度协议与 `MIN_VIEWPORT_WIDTH = 520px` 下限，**显式定制 `< 1200px` 保留 `36px` 左侧工具轨**（区别于 3D `TPANEL_WIDTH.narrow = 0`） | `I1` |
| 沙箱与按需任务认领 | `frontend/src/creative-scene/sandbox/`（含 `protocol.ts:108-116`）、`frontend/public/scene-sandbox/csp.txt`<br>`frontend/src/creative-scene/host/launcher.ts` | 经 `patterns: MODIFY 客户端代码沙箱` 按 `kind` 分离 `geometry`（原 GLB）与 `paint`（绘画指令）双协议；**与场景共用前端单调度循环**按任务类型动态加载光栅执行器，空闲画布零加载光栅引擎 | `I5` |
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

### 1. 8K 像素分块、快照 `512 KiB` 防超限与 GC 持有闭环

**采用**：
- 每个像素图层与图层蒙版按固定网格切块；全透明分块（或与蒙版默认色一致的分块）不存储，清单省略对应坐标。
- 分块按 `(account_id, content_hash)` 寻址，写入后不可变。历史修订之间、复制图层之间、以及 50% 灰中性色图层的全部同质分块自动内容去重（新建 8K 中性灰柔光图层仅存 1 块）。
- **守住通用文档 `512 KiB` 快照上限（红队 B1 修补）**：`backend/internal/creativedocument/document.go:36,308-315` 对整份文档快照强制执行 `maxSnapshotBytes = 512 << 10`（524,288 B）且 `maxUnits = 4096`。10 层 8192² 密集原片在 256 边长下仅坐标+SHA-256 即占 `761,621 B`（20 层含蒙版 @ 512 边长占 `755,281 B`）。因此 **`I0` 优先验证「不可变分块清单外置根引用」方案**——每层像素与每层蒙版各自引用一个不可变 tile-manifest 根对象（或受控内容修订），文档快照仅存轻量根引用 ID/哈希，未变层跨修订零重复序列化，确保 20+ 层含蒙版 8K 文档快照始终远低于 `512 KiB`，不随意突破通用文档 API 的 413 契约；同时在 `I0` 对照内联紧凑清单并给出硬边界证明。
- **裁外像素与逻辑边界分离校验（红队 B2 修补）**：画布可见矩形（`canvas_width × canvas_height`）受 I8 约束；图层像素清单独立按每层最大包围盒与单文档分块总数上限校验，允许关闭「删除裁剪的像素」时保留负偏移与跨裁切边像素。
- **三时点 GC 持有闭环（红队 R1 修补）**：明确「上传暂存 TTL（防上传中断孤块）→ 文档命令提交同事务交接每版持有（如清单根走内容修订则复用 `creative_document_content_refs`，如走专表则定义明确 `blobHolders` 查询与锁序）→ 回收站保留 → `purge` 释放最后持有方 → GC 物理删除并释放配额」；`I1` 须覆盖跨文档共享块、旧版独占块、上传中断、提交与 GC 交错、进出回收站、两文档依次 `purge` 六类竞态集成测试。
- 编码必须精确无损且严禁经过 Canvas2D（Canvas2D 预乘 alpha 会导致低透明度 RGB 精度永久丢失）。
- 提交流程：本地先落盘到内存/可选 OPFS 脏分块 → 一笔或一次操作结束（连续快速笔触按时间窗口合并）→ Worker 编码并算哈希 → 批量查询并上传服务端缺失分块 → outbox 提交文档命令产生新修订。服务端在提交事务内校验清单/根引用中所有分块均存在、归属当前账号、已通过结构校验。

**假设（由 `I0` 实测定案）**：
- 分块边长：`256` vs `512`；清单外置根存储形态（复用受控内容修订 vs 独立清单根表）；无损编码格式（原始 RGBA + deflate/zstd vs 自编码无损 PNG/WebP）。
- 分块上传路径（经服务端代理 vs 对象存储直传签名）与批量缺失查询接口形态。
- OPFS 本地未提交工作副本的取舍、分块校验同步/异步策略、分块计入账号 `20 GiB` 配额与 GC 持有方式。

### 2. WebGPU 8K 分块 mip 合成管线（≤16 绑定与跨块边界守卫）

- 统一管线服务视口、预览图、助手回看与 8K 整图导出（不变量 I3）。
- 仅将当前视口可见范围及对应缩放级别（mip）的分块驻留显存，绕开 WebGPU 默认 `maxTextureDimension2D = 8192` 限制并控制显存峰值（`8192²` 单平面 RGBA8 已达 256 MiB）。
- **严格守住单着色阶段 ≤ 16 采样纹理绑定上限（红队 R3 修补）**：绝不将所有图层的像素与蒙版一次性绑定到单个 pass；采用逐层/分批乒乓（ping-pong）合成并复用固定池化临时纹理，确保任何图层数下每 pass sampled texture 均严格 ≤ 16。
- 按 PSD 语义自底向上求值：穿透组与隔离组、剪贴组、图层蒙版（含浓度与羽化）、27 种混合模式（sRGB 编码值计算、浮点中间态、写回 8 位统一取整）、5 种常规调整图层（含蒙版与剪贴）。
- **缓存与依赖失效（红队 R3 修补）**：编辑单图层时可缓存该层下方的合成结果以加速脏块重算；**但该层之上若存在调整图层或依赖下方像素的混合模式，底图变更时必须重算相交范围内的上层依赖，严禁直接复用旧的上层绝对合成颜色**。`I0` 用小尺寸整图参照验证跨块旋转插值、羽化蒙版与非线性调整的边界像素一致性。
- 严格遵循 `patterns: 场景着色写法` 已沉淀的 WebGPU 防踩坑经验（避免按像素分叉内做隐式导数采样导致 NaN 块、注意 DPR 整数取整一致性）。
- **整图分条/分块回读导出（红队 R3 修补）**：按分块/分条离线渲染回读，在 Worker 中无损拼接并编码为 PNG / JPEG / WebP，**严禁在导出末端申请等于整图宽度的 GPU 纹理**（保障 `9504` / `10240` 宽合法文档不因 8192 纹理边长限制失败）。

### 3. 撤销、多标签同步与并发冲突

- **本人撤销栈**：记录每步的「单元 → 前后值」。像素撤销仅切回旧分块清单/根引用（分块不可变，零重算上传）。若待撤销单元已被助手或其他写入者推进，跳过该步并提示真实写入者，绝不覆盖。
- **静默心跳与基于修订差集的增量同步（红队 R6 修补）**：`api: 画布实时失效通知流`（`creativecanvas/events.go:23-36`）为**空载荷** `invalidate` 流（15 秒空闲仅 `: heartbeat`，重连发首帧）。前端收到 `invalidate` 后，不得假设帧内带单元名，也避免盲目整图重建——而是基于本机已知修订号，通过分页 `GET /revisions?since_revision=<rev>` 与 `GET /revisions/{rev}?units=...` 及分块根哈希差集完成增量收敛（正确处理 `removed`、`annotated`、整份恢复 `*`）；若修订号与内容未变化，保持 Zustand store 中快照/图层对象引用不变，杜绝触发 GPU 缓存重建或闪屏。
- **并发冲突处置**：
  - 参数单元（`layer:<id>` 等）遇 409 冲突时，重读该单元并提示或按安全规则重放未冲突操作。
  - 像素单元不做像素级合并：遇冲突以服务端权威版本为准，本地未提交笔触另存为独立新图层「未合并的改动」，绝不静默丢弃摄影师笔触（假设，`I1` 定稿）。
  - 助手正在操作的图层在图层面板中以 `--run` 琥珀柔光高亮提示，降低人机互撞概率。
- **历史与回退**：分组历史版本列表（只读预览 + 恢复为新版本）+ 助手面板「本轮改动清单」（逐项「恢复这一处」+ 同视口「对比改前」+ 整轮撤回，I5 落地）。

### 4. 全屏暗房编辑器外壳与 `AgentPanel` 共存（对齐 `DESIGN.md` 与冻结原型）

- **视觉规范（最高优先）**：严格消费 `frontend/src/creative-canvas/editor/workspace.css` 的 `.cc-workspace` v6 近黑中性 token（`--bg: #0b0b0c`、`--s1: #151516`、`--s2: #1b1b1d`、`--s3: #252527`、`--fg: #ededee`、`--primary: #f4f4f5`、`--run: #e2a453` 仅表示运行中），零玻璃模糊、零彩色装饰噪音，保证摄影图像成为唯一高饱和主体。定稿视觉与交互参考见 [discovery/research/ui-ux-prototype.md](discovery/research/ui-ux-prototype.md)（推荐主定稿 `01`，附备选变体 `01A`/`01B` 供 Gate #1 Owner 拍板）。
- **工作台分区与三档桌面宽度定制**：
  - **顶栏（40px）**：返回画布、文档名内联编辑、保存态、文档尺寸/缩放读数、历史版本/代码作画抽屉开关、对比改前、导出主操作（`--primary`，0 图层空文档禁用）、助手开关。
  - **工具选项栏（36px）**：随当前工具动态展示核心参数（画笔大小/硬度/不透明度/流量/平滑、加深减淡范围/曝光/保护色调、选区运算与羽化、渐变类型、自由变换数值/确认取消、裁切比例/删除像素开关）。
  - **左侧紧凑工具轨（`wide: 40px` / `medium & narrow: 36px`）**：仅包含 11 项 Phase 1 真实工具（移动 `V`、矩形/椭圆选框 `M`、套索 `L`、裁切 `C`、吸管 `I`、画笔 `B`、橡皮擦 `E`、油漆桶/渐变 `G`、加深/减淡 `O`、抓手 `H`、缩放 `Z`）+ 前/背景色块 `D`/`X`，**绝不展示任何 Phase 2 禁用占位图标**。
  - **中央 8K 视口**：棋盘格透明底（中性低对比暗灰）+ 硬件加速画布 + 选区蚂蚁线/自由变换控点/画笔笔尖光标 + 底部精简状态条；空白 0 图层文档展示直接引导入口（`I1`：置入图片 / 新建空白图层；`I5` 追加：让助手起草底图）；区分「浏览器无 WebGPU 的明确环境诊断页」与「编辑中 `device.lost` 保留脏分块的顶部恢复横幅」。
  - **右侧属性与图层坞（可调宽/折叠）**：上方按上下文展示「调整图层属性 / 画笔与工具参数 / 信息直方图」，下方为「图层面板」（混合模式 `DarkroomSelect`、不透明度/填充、四种锁定图标、图层列表含缩略图/蒙版缩略图/剪贴指示/助手编辑中 `--run` 标记，底栏含新建图层[Alt 弹出含 7 档颜色标记与中性色对话框]/新建组/添加蒙版/新建 5 种调整图层/删除）。
  - **最右侧共享画布 `AgentPanel` 与窄屏定制协议**：沿用 `WorkspacePage.tsx` 与 `frontend/src/creative-scene/layout.ts` 的三档桌面宽度与 `MIN_VIEWPORT_WIDTH = 520px` 下限，**显式定制 `< 1200px` 保留 `36px` 左侧工具轨**（区别于 3D `TPANEL_WIDTH.narrow = 0`），将右侧属性/图层坞（`280px`）与共享 `AgentPanel`（`360px`）设为互斥自动收纳（顶栏中性非琥珀胶囊「图层与属性 · 已收纳 ▾」），确保 `1024px` 下 `viewportWidth = 628px ≥ 520px`。
- **Photoshop 2026 交互约定与可达替代键位**：
  - `I1` 建立「快捷键与交互对照表」沉淀到文档；新建图层对话框（`Ctrl/Cmd+Shift+N` 或 Alt 点新建图层按钮）含 7 档受控颜色标记并按混合模式动态显示「填充 `<模式>` 中性色」复选框（柔光/叠加/强光/亮光/线性光/点光 → 50% 灰；正片叠底类 → 白；滤色类 → 黑）。
  - 浏览器保留组合键（`Ctrl/Cmd+Shift+N`、`Ctrl/Cmd+T`、`Ctrl/Cmd+W`、`Ctrl/Cmd+N`）：优先确保 Chrome / Edge / Safari 普通标签页均有顺手可达的替代快捷键与 PS 原生替代交互（如 Alt 点新建），在菜单与提示中并列展示；可截获环境（全屏 Keyboard Lock）作为体验增强，**PWA 安装决策不阻塞 `I1` 开工**。

### 5. 预览图、导出回画布、写回原节点与过时检测

- **预览图（红队 R6 防乱序修补）**：保存后空闲时渲染长边约 `2048` 的缩小图，**附带实际渲染修订号与指纹**经暂存上传写入文档，不推进单元修订号；服务端拒绝落后修订晚到覆盖（如 N+1 发布后 N 晚到直接丢弃），且预览写回不循环触发新的预览生成。编辑器关闭且文档被助手改动时，由 I5 渲染端刷新预览（刷新前画布节点标明「预览更新中」）。
- **导出（I1，红队 R2 / R4 + 原型增量修补）**：
  - 支持格式：PNG（无损，不展示质量滑块）/ JPEG / WebP（1–100% 质量），尺寸固定等于文档尺寸（缩放导出为后续）。
  - **大导出上限全链路推广**：不再受旧 `25 MB` 限制；当前 `creativemedia/config.go` 已具备 `ImageMaxBytes = 50 MiB` 与 `SceneExportMaxBytes = 320 MiB`。`I1` 须贯通 `creativemedia/model.go`、`service.go`、`worker.go`、`candidates.go` 与 `creativestaging/staging.go` **全链路**推广图像大导出作用域（保留旧场景无作用域上传兼容），复用 `320 MiB` 上限；`I0` 实测 8K 与 `10240²` 真实照片体积。超限时明确失败、回收预留配额并在弹窗提供「切换为 WebP（高质量）/ JPEG 重试」入口，绝不静默降质或缩图。
  - **落新图片节点**：复用 `creativecanvas/scene_exports.go` 的避让落位逻辑在文档节点旁建 `core.image` 节点。
  - **写回来源图片节点（防并发覆盖与支持连续写回）**：非图片节点打开或原节点已删时弹窗中该选项置灰并明示原因。每次发起写回均冻结「本次渲染修订、来源节点当前选中内容修订、预期数据版本」，采用事务内复用并升级 `creativecanvas/image_edit.go` 校验锁（来源无变更、无在途执行、预期版本匹配，补齐 `expandGroups` 与 `canvas-collaboration-versioning` C2 真实写入者署名）；写回成功后更新本页来源基线，支持连续多次写回；若期间来源被替换、忙碌或已删，明确拒绝覆盖并允许将已渲染结果改存为新图片节点。
- **过时检测**：
  - 推广 `data: 导出图来源` 的 `based_on`（兼容既有 `scene_document_id` 与 `v1:` 指纹，新增图像文档来源分支：文档 ID、实际渲染修订、导出参数、内容修订 ID、合成指纹）。
  - 推广 `creativecanvas.ExportFreshness` 为按文档 `type_key` 注册的多类型端口（`cmd/server/main.go` 分别注册 `scene` 与 `layered_image`），画布读取时零反向依赖计算 `current` / `stale` / `unavailable`。文档改回原样（合成指纹一致）自动恢复 `current`；原节点切回旧版本时 `based_on` 不生效。

### 6. AI Native 助手、代码作画与平台契约对齐（I5，红队 B3 / B4 / R5 修补）

- **工具集与执行端分工（I5 定最终精确命名）**：
  - `read_image_doc`（服务端只读）：读取画布尺寸、图层树、蒙版/调整参数、`revision`、`changes_since_last_write` 及可选预览图（派发事务内复核 `data: 账号外发同意`、可展示权、可读范围与模型视觉能力；若外发前撤回同意则阻止出站）。
  - `edit_image_doc`（服务端参数命令）：基于 `based_on_revision` 提交原子轻量命令——图层增删/显隐/排序/混合模式/不透明度/锁定/颜色标记、蒙版启用/浓度/羽化、5 种调整图层增改、**图层纯平移（`translate`，仅改偏移）**、`revert_run` 撤回本轮；遇他人并发改同单元返回结构化冲突，礼让摄影师不盲目覆盖。
  - `transform_image_layer`（渲染端客户端任务，红队 B3 修补）：像素图层**缩放与旋转**，与手工自由变换严格共用同一重采样引擎（同参数逐像素一致），由按需渲染端基于读取修订生成新分块，完成事务严格校验 `layer:<id>:pixels` 单元版本——若期间摄影师又画了新笔触则按冲突拒绝，绝不覆盖新笔触。
  - `paint_image`（沙箱 + 渲染端客户端任务）：向隔离沙箱经独立 `paint` 协议提交绘画代码（JS 模块 + `params_schema` + `params`），输出受专用 schema 与上限校验的 `draw ops`（内置画笔笔触、填充、线性/径向渐变），经画笔引擎渲染至指定或新建图层，并持久化 `paint_source`（含只读 `initial_params`）支持摄影师「调参数重画」与「恢复助手初始参数」。
  - `inspect_image`（渲染端客户端任务，**仅前台**，同 `render_view`）：按指定区域/缩放渲染合成图供助手当场审视效果，显式拒绝 `run_in_background`。
  - `export_image`（渲染端客户端任务）：按导出参数触发渲染端渲染并导出回画布（或写回原节点）。
- **独立 `creative_image_jobs` 与完整调度/通知闭环（红队 R5 修补）**：
  - 推荐采用独立表 `creative_image_jobs`（避免与活跃 Epic `creative-mcp-server` C3 争抢 `data: 场景客户端任务` 所有权），并完整贯通五条链路：① 入队/状态变更触发画布级 `pg_notify` 唤醒空闲页面；② 前端**与场景共用同一个单页面调度循环**（扩展 `launcher.ts` 按任务类型动态加载执行器，杜绝双循环竞态与空闲画布加载光栅引擎）；③ 租约续期与 `creative-worker` 过期清扫；④ 扩展 `creative_agent_tool_tasks`（`tool_key` CHECK 与终态触发器模式同 `0085`/`0089`），实现前台同事务续跑与后台完成通知/自动开轮（`paint_image`、`transform_image_layer`、`export_image` 支持 `run_in_background`，`inspect_image` 仅前台；受 5 轮连环上限、外发同意与积分门禁约束）；⑤ 幂等重放、失租迟到完成防重、显式取消与完成互斥结算。
- **沙箱安全与具名契约修订（红队 B4 修补）**：
  - 在 `I5` 经 `lti epic revise` 具名修订 `patterns: MODIFY 客户端代码沙箱`（协调 `scene-editor-3d`）：复用既有 opaque-origin iframe + `frontend/public/scene-sandbox/csp.txt` + 每次新建 classic Worker + 5 秒硬超时隔离层，**按 `kind` 严格区分 `geometry`（仅接受原 GLB 协议，零放松）与 `paint`（仅接受专用绘制指令协议）**。
  - 在 Chromium（`make check-frontend` 门禁）与 WebKit 安全样例集上扩展绘画专用攻击样例：绘制指令超量、坐标/半径越界、非有限数（`NaN`/`Infinity`）、畸形 JSON 结构、企图访问网络/cookie/父页 DOM，且回归原几何 GLB 安全样例全部通过。

## 接口设计

- **沿用通用文档底座端点**：`GET/POST /api/v1/creative/documents/{id}[/commands|/revisions|/trash|/untrash|/purge|/conversation]` 及画布 `add_node` 新建/放回文档节点。
- **`I0` 之后、`I1` 开工前经 `lti epic revise` 补齐**：分块缺失查询与上传、图像文档命令、导出图像文档、预览图写入、`data: 导出图来源` 推广；OpenAPI 变更后执行 `make generate` 提交 Go/TS 两份生成物并手写补齐 `httpapi` 路由注册。

## 数据与存储设计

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
- **一致性与确定性（红队 N2 收敛）**：在 Photoshop 参考图集上按**解码后的 RGBA 像素**逐像素比对误差阈值；同一快照与参数的两次导出解码像素逐像素完全一致（JPEG/WebP 另记录质量与编码参数，仅在固定同一编码器实现的专项回归中比对文件字节哈希）。
- **视觉与布局验证**：遵循 `DESIGN.md` 与 `AGENTS.md`「测试不是唯一的验证手段」，在浏览器实测计算值（`getComputedStyle` 核验 v6 token、`1440 / 1280 / 1024` 宽度下 `viewportWidth ≥ 520px` 与 `AgentPanel` 共存、零玻璃模糊、零原生 `<select>`），并与冻结的原型定稿截图对照。
- **沙箱安全**：绘画代码沿用并扩展 Chromium / WebKit 沙箱安全样例集。
- **许可合规**：移植代码文件头标明上游来源、版本与许可并汇总至 NOTICE；严禁 GPL / AGPL / 非商用依赖。
- **分层门禁**：按 `AGENTS.md`「验证范式」选取影响面定向测试，合回 `develop` 前在主检出跑绿 `make check-merge`（含 `make generate-check`）。

### I0 实测后的 I1 建议（待 Owner 采用）

1. **存储。** 采用 A2 专用不可变清单、512 边长与直通 deflate。用普通 PNG 或 exact 无损 WebP 导入时复核解码像素。清单与每版持有随文档事务交接；选用专表 ID 时不调用通用内容修订的 display 查询。基线测得 20 层 20 蒙版约 3.6 KB 的根载荷。建立配额与对象 GC 的集成回放后再启用删除。
2. **着色。** 建议采用 2D 原生 WGSL，在采样绑定不超过 16 的前提下分批处理；底层改动须使对应的各级 mip 与上方柔光、曲线结果失效；缓存逐出后从已编辑的块重建。TSL 子集具有同口径实测记录，可用于回归。WebGPU 为首期编辑能力门槛，WebGL2 可承担预览；其可交互性能不足以单独证明完整像素写回等价。
3. **基准。** Mac16,8 M4 Pro；使用冻结哈希的 60MP、67MP 照片与 10/20 层蒙版夹具。建议首版发布门槛见本子项 perf-export.md，图层数超过实测上限时先作容量诊断。PS 逐像素阈值由 Gate #2 同版本样张校准。
4. **导出。** 320 MiB 为单次上传硬上限；10240² 高熵确有 PNG 越界。逐条回读与 Worker 背压后可切 JPEG 或降分辨率，高级编码器失败保留本地编辑和重试入口。只有成功采用的导出才写来源指纹。
5. **引擎。** PhotoCraft 引擎的包体、线性内存与整图 flatten 延迟支持维持独立分块引擎。不得将其文档历史与服务端修订双写。
6. **快捷键。** 普通标签提供各工具的按钮入口。Owner 已抽测部分按键。正式功能体验时如遇系统组合冲突，按浏览器和窗口模式复现并调整。PWA 安装不作为 I1 准入条件。

## 未决事项

### Phase 1 待决事项（`I0`–`I5`）

| # | 问题 / 假设 | 影响 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| 1 | 8K 像素分块、**外置不可变清单根引用（防撞 `512 KiB` 快照上限）**与三时点 GC 持有闭环；分块边长（256/512）、无损编码、上传途径、批量查缺协议、提交合并窗口、是否启用 OPFS、校验同步/异步、配额计费；及据此定稿的 `data: 图像文档`、`data: 像素分块`、`api: 图像文档命令`、`api: 上传像素分块`、`api: 导出图像文档` | `I1` 及后续全部子项 | `I0` 密集原片实测后经 `lti epic revise` 补齐并批准 | `I1` 开工前 |
| 2 | WebGPU 着色写法（TSL vs 原生 WGSL compute）、≤16 纹理绑定分批乒乓合成、跨块边界正确性与 `frontend/scripts/creative-scene-shading.test.ts` 静态检查边界 | `I1` 合成器与前端门禁 | `I0` 实测对比可行性与 8K 性能 | `I1` 开工前 |
| 3 | 编辑器是否强依赖 WebGPU，WebGL2 兜底能否撑住 8K 分块合成 | 可打开编辑器的设备范围 | `I0` 实测；若必须 WebGPU，呈报 Owner 拍板后写入设计（预览/导出查看不受影响） | `I1` 开工前 |
| 4 | 参考设备、8K 基准文档、打开/画笔/拖动/保存/导出性能目标、单文档图层数上限与按解码像素判定的 PS 误差阈值 | `AC-3`、`AC-7` | `I0` 实测 + Owner 协助提供 PS 参考图 | `I1` 开工前 |
| 5 | 限时对照组：PhotoCraft 引擎编译为 WASM（不含 egui）+ 自研 React 外壳 | 核心引擎选型 | `I0` 限时同基准实测；仅在显著更优且集成风险可控时提请 Owner 重议，不演变为第二套编辑器 | `I1` 开工前 |
| 6 | 8K / `10240²` 导出体积与 `320 MiB` 大导出上限全链路推广（`creativemedia` 创建/校验/暂存/采用），以及高熵 `10240²` PNG 超 `320 MiB` 时的报错恢复策略与 `20 GiB` 配额影响 | `I1` 导出与存储成本 | `I0` 实测 8K 与 `10240²` 真实照片 PNG / JPEG / WebP 实际体积，Owner 确认上限策略 | `I1` 开工前 |
| 7 | 跨 Epic 共享契约协调：① `I1` 推广 `data: 导出图来源`、`ExportFreshness` 及写回原节点衔接 `canvas-collaboration-versioning` C2–C4；② `I5` 具名修订 `patterns: MODIFY 客户端代码沙箱`（独立 `paint` 协议）与 `api: 读取运行的场景改动`（通用 `run-changes`），并确认客户端任务采用独立 `creative_image_jobs`（推荐，贯通入队通知、单循环调度、清扫与 `creative_agent_tool_tasks`）还是推广 `creative_scene_jobs` | `I1` 导出过时、`I5` 渲染端与跨 Epic 零冲突 | `I1` 前同步 `canvas-collaboration-versioning` 合并态；Gate #1 先请 Owner 确认 `creative_image_jobs` 独立表倾向，`I5` 前定稿 | 已决（2026-12-08 锁定 `creative_image_jobs`）；其余跨 Epic 协调于 `I1`/`I5` 开工前定稿 |
| 8 | 桌面浏览器（Chrome / Edge / Safari）普通标签页可达替代快捷键与 Alt 入口实测（**不再以「是否做成可安装 PWA」阻塞 `I1`**，PWA 留作独立产品议题） | `I1` 快捷键对照表 | 采用 I0 候选键位和可点击入口 | I0 抽测通过，正式功能体验时跟进冲突 |
| 9 | 全屏图像编辑器工作台布局定稿选择：主定稿 `01`（推荐，右上下分栏属性+图层）vs 变体 `01A`（左检视器）vs 变体 `01B`（右窄分页签坞）（原型已完成，详见 `discovery/research/ui-ux-prototype.md` 与 EURI-2 冻结附件） | `I1`–`I5` 前端外壳 | **已决（owner 2026-12-08 锁定主定稿 `01`）** | 已解决 |

### Phase 2 远期未决事项（不阻塞 Phase 1 激活与 `I0`–`I5`）

| # | 问题 | 所属 Phase 2 方向 | 解决方式 |
|---|---|---|---|
| P2-A | `.abr` 动态属性（抖动/散布/纹理/双重画笔）支持边界 | `P2-1` 画笔资产库 | 按样本 ABR 实测，不支持属性导入时明确列出 |
| P2-B | 服务端选择主体供应商与浏览器端分割模型（SAM 2.1 / SlimSAM）自托管 | `P2-7` 智能选区 | 复用 `cg-composite` CG-11 选型结果，并评估模型自托管 |
| P2-C | `gpt-image-2.5` 带蒙版编辑支持度与接缝质量 | `P2-7` 生成式填充 | 复用 `cg-composite` CG-41 供应商验证结论 |
| P2-D | 中文字体方案（内置可商用开源字体 vs 上传字体资产） | `P2-8` 文字图层 | Phase 2 文字子项开工前由 Owner 拍板 |
| P2-E | 是否采用 SAM 3（Meta 自定义许可） | 远期增强 | 若需采用，上线前须法务确认 SaaS 适用性 |
