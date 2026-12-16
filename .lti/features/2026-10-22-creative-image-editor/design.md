# Epic 技术方案：创意空间的轻量级分层图像编辑器（8K + AI Native）

## 设计上下文

需求与分期边界见 [proposal.md](proposal.md)，探索共识与冲突预检见 [discovery/brainstorm.md](discovery/brainstorm.md)，开源与 AI 选型证据见 [discovery/research/editor-and-ai-options.md](discovery/research/editor-and-ai-options.md)，UI/UX 原型规格与冻结视觉证据见 [discovery/research/ui-ux-prototype.md](discovery/research/ui-ux-prototype.md)，异构设计红队评审见 [discovery/research/phase1-redteam-review.md](discovery/research/phase1-redteam-review.md)，`I0` 穿刺结论与原始实验证据见 `features/2026-12-08-image-editor-spike/discovery/research/summary.md`，Phase 1（`I0`–`I5`）与 Phase 2 交付路线见 [roadmap.md](roadmap.md)。

采用方案一句话概括：

> 图像文档是一份**与 PSD 概念对齐的图层树 JSON**，按单元做版本控制；图层与蒙版像素切成**默认 `512` 边长、按账号+内容哈希寻址的不可变分块（直通 `deflate` + 脏砖 OPFS）**，经 **A2 专用不可变分块清单表**外置存储，文档快照仅引用轻量清单根（20 层+20 蒙版仅约 `3.6 KB`，远低于 `512 KiB` 上限）。8K 级合成、编辑、预览和导出均在**浏览器**内经同一条**原生 WebGPU WGSL Compute 非阻塞分块 mip 合成管线**完成——视口交互以常驻合成金字塔 + 粗级 mip 零阻塞先行呈现，高清砖由多 Worker 池异步贴换，显存与 Worker 池按硬件画像动态分级（支持用户手动切换性能档位），`I3` 画笔/加深减淡由 GPU Compute 笔触盖章执行；服务端只校验结构、托管分块与配额，并经独立 `creative_image_jobs` 客户端任务与后台耗时工具机制把需要像素合成与沙箱作画的助手工作派给页面渲染端。

本方案沿用并同步至 **2026-12-08 `origin/develop`** 的已交付平台模式与契约：
- **通用文档底座**（`architecture: 通用文档底座`、`patterns: 文档类型端口`、`data: 通用文档`）：修订、单元并发、恢复、回收站、画布接入。图像文档注册为 `layered_image` ↔ `core.layered_image`。
- **3D 场景与全屏暗房工作台**（`architecture: 场景模块`、`scene-editor-ux-redesign`、`DESIGN.md` v6）：全屏嵌入编辑视图与共享右侧 `AgentPanel` 三档桌面宽度让位、outbox 静默保存、本人撤销栈、客户端任务与按需加载渲染端、导出落成画布图片节点并记录 `based_on`。
- **实时失效流**（`api: 画布实时失效通知流`，`canvas-collaboration-versioning` C1 已交付）：15 秒空闲心跳静默，仅真实提交推 `invalidate`；前端同修订无变化重读须保稳引用，杜绝无谓重绘（`2026-12-04-scene-session-rebase-heartbeat-identity`）。
- **客户端代码沙箱**（`patterns: 客户端代码沙箱`）：复用独立 opaque-origin iframe + classic Worker 沙箱，并于 I5 通过具名修订 `patterns: MODIFY 客户端代码沙箱` 扩展独立 `paint` 绘画指令回包协议（与原几何 GLB 协议严格分离，零放松既有几何校验）。
- **助手耗时工具与账号外发同意**（`data: 助手耗时工具任务与完成通知`、`api: 耗时工具的等待参数与结果`、`data: 账号外发同意`、`api: 建运行与重试的外发准入`）：I5 原生接入前后台等待、转后台/取消与账号级外发门禁。
- **大导出媒体上限**（`backend/internal/creativemedia/config.go:27-46`、`service.go:185-198`）：当前平台 `ImageMaxBytes = 50 MiB`、`SceneExportMaxBytes = 320 MiB`、`MaxImageEdge = 20000`、`MaxImagePixels = 10240 × 10240`（~104.86 MP），为 8K 级文档与无损导出提供直接承载基座。

本文为 **Epic v2 修订版**：`I0` 已实测定案的关键技术选择（A2 外置清单、原生 WGSL、WebGPU 门槛、320 MiB 导出边界、放弃 PhotoCraft WASM）与 Owner 2026-12-08 拍板的桌面级性能升级（非阻塞渲染、动态硬件分级、手动性能档位、GPU Compute 笔触）均已转为 **Phase 1 正式采用方案**；仍留待后续子项或远期演进的部分明确标注所属批次或「Phase 2 预留」。

## 领域模型与业务规则

### 术语

| 术语 | 定义 | 不是 | 代码 / API 写法 |
|---|---|---|---|
| 图像文档 | 一份分层图像工程：画布尺寸、分辨率元数据、PSD 对齐图层树。画布上以图像文档节点呈现 | 不是普通图片内容，也不是 PSD 文件 | 文档 `type_key = "layered_image"`；节点 `core.layered_image`；内容类型 `layered_image` |
| 图层 | 图层树中具稳定 ID 的一项：Phase 1 含像素图层、图层组、18 种调整图层（Phase 2 预留文字图层） | 不是 GPU 纹理 | `layer`，ID 形如 `lyr_<21位nanoid>` |
| 像素分块 | 图层或蒙版在固定网格（默认 `512` 边长，边缘按实长）上的一块无损像素（RGBA8 或 R8，直通 `deflate`），按「账号 + 直通像素哈希 + 像素格式 + 实际宽高」寻址，写入后不可变 | 不是整张图片，也不是图片内容修订 | `tile` |
| 分块清单 | 单个图层像素面或蒙版面由哪些分块构成：A2 专用不可变表中的行优先映射与逻辑边界；文档快照仅存其不可变根 ID | 不含像素字节本身，不走通用内容修订 display 查询 | `tile manifest` / `manifest_root_id` |
| 选区 | 编辑器会话内当前的 8 位灰度覆盖度选择掩码（矩形/椭圆/套索 + 运算与羽化） | 不写入文档快照（存储选区为后续） | — |
| 预览图 | 文档当前合成结果的缩小图（长边约 2048），供画布节点展示与助手读取 | 不是导出图，不推进单元修订号 | `preview` |
| 导出图 | 文档在指定修订与导出参数下经同一合成管线产出的整图，落成画布图片节点或写回原节点 | 导出后为独立 `image` 内容 | `export` |
| 内置画笔 | 平台前端自带、带版本号的计算笔尖预设（柔边圆/硬边圆 + 动态），由 GPU Compute 盖章执行；数据结构预留采样笔尖扩展位 | 手绘不存进文档，代码作画另存副本。Phase 2 再引入 `.abr` 画笔包资产 | `brush` |
| 绘画代码 | 助手编写的 JS 模块，在隔离沙箱执行并输出结构化绘制指令（大段源码单独存不可变根） | 不直接产出原始像素 | `paint program` |
| 绘制指令 | 笔触序列（点、压力、倾斜、画笔定义）、填充与渐变的结构化描述，由画笔引擎渲染 | 不是像素 | `draw ops` |
| 渲染端 | 认领 `creative_image_jobs` 客户端任务的创意空间桌面标签页（打开的编辑器优先，否则画布页经共享调度循环按需加载光栅引擎） | 与场景共用单调度循环，但使用独立任务表 | `render host` |
| 性能档位 | 本地浏览器的显存缓存池与 Worker 池运行预算档位（`auto` 自动硬件画像分级 / `low` 省内存 / `high` 高性能），不写入文档快照 | 不改变合成算法与导出像素结果 | `performance_profile` |

术语在 `I1` 归档时随 `architecture: 图像文档模块` 一起合入 `.lti/contracts/glossary.md`。

### 不变量

- **I1 只引用不可变像素与外置清单根**：
  - 分块按 `(account_id, content_hash, pixel_format, width, height)` 寻址，写入后不可变，不跨账号去重。
  - 文档快照仅通过 A2 专用不可变清单根引用分块；每个文档修订引用的清单与分块在提交同事务登记为每版 GC 持有方，历史修订完整可读、可恢复，末次 `purge` 后由 GC 复查全部存活边/暂存/读 pin 并仅释放一次账号配额。
- **I2 浏览器是唯一的合成执行者**：服务端不合成图层、不执行绘画代码；服务端仅校验结构（快照 schema、A2 分块清单、分块固定头/尺寸/解压限容与像素哈希校验、导出/预览图的普通媒体校验）。
- **I3 显示即导出（确定性合成）**：
  - 视口、画布预览图、助手回看和整图导出经同一条浏览器端原生 WebGPU WGSL Compute 合成管线；**任何性能优化（非阻塞粗 mip 先行显示、视口合成金字塔、`belowCache`、动态显存档位）均不得改变最终收敛后的像素结果**。
  - 同一快照与参数下，两次导出**解码后的 RGBA 像素逐像素完全相同**（不以编码器封装字节如 PNG IDAT 切分差异作为发布门槛）。
  - 随机量（如溶解混合模式）按文档绝对像素坐标确定性哈希，不依赖墙钟时间、帧号或视口分块切分。
- **I4 单元版本，只撤销自己的**：
  - 沿用通用文档底座的单元乐观并发；每个图层的属性、像素和蒙版各为独立单元（单元总数 `≤ 4096`，快照序列化 `≤ 512 KiB`），避免助手改属性/加调整图层与摄影师画画互撞。
  - `Cmd+Z` 严格只撤销摄影师本人操作（owner 2026-10-16 协同撤销原则）；被其他写入阻塞时保留该步并明示原因，I5 增加安全合并与按项处理。
- **I5 内容归属（只复制语义）**：资产库/画布与图像文档之间只复制（owner 2026-10-07）。
  - 置入资产库或画布图片：将像素解码并复制进分块，文档不依赖原资产后续生命周期。
  - 助手代码作画的图层另存种子、初始画幅、基底和所用画笔定义的副本，可独立调参数重画。
- **I6 导出图独立与过时可验证**：导出图是普通 `image` 内容，由画布节点持有；文档后续修改不改写导出图，仅通过 `based_on` 合成指纹判定 `current` / `stale` / `unavailable`。只有成功采用的导出才写来源指纹。
- **I7 账号隔离与外发合规**：
  - 新表均带 `account_id`，查询由 `store.AccountScope` 强制限定（ADR-001）；相同哈希分块跨账号隔离，绝不跨账号去重。
  - 沙箱拿不到任何凭据与网络访问；助手读图与运行严格遵守 `data: 账号外发同意`。
- **I8 8K 级尺寸与媒体上限对齐（`I0` 实测确认）**：
  - 遵循 `backend/internal/creativemedia/config.go:27-46` 平台实装上限：文档单边 `≤ 20000`（`MaxImageEdge`），总像素 `≤ 10240 × 10240`（`MaxImagePixels`，约 `104.86 MP`，覆盖 8K `7680×4320`、`8192×8192` 67MP 与 `9504×6336` 60MP 全画幅人像原片）；首期基线容量验证至 20 像素层 + 20 蒙版（超出给出容量诊断）。
  - 常规单图上传上限 `ImageMaxBytes = 50 MiB`；带已校验图像文档作用域的大导出上限沿用 `320 MiB`（`335,544,320 B`），后端独立校验 `320 MiB + 1 B` 触发 `ErrSizeLimit` 并彻底清理失败预留。

### 聚合与一致性边界

| 聚合 | 一致性边界 | 写入者 |
|---|---|---|
| 图像文档与 A2 清单持有 | 先取账号写屏障，再锁单行 `creative_documents` 与候选：版本检查 → `Apply` → 写 `layered_image` 内容修订、修订行及每版 `(account_id, document_id, revision, face -> manifest_root_id)` 持有边（同事务交接暂存） | 摄影师（编辑器命令）、助手（工具经同一命令层） |
| 像素分块与不可变清单根 | 不可变，只追加；分块按 `(account_id, content_hash, pixel_format, width, height)` 唯一（并发同哈希仅允许一个已计费实体）。命令引用前必须已存在且通过校验 | 编辑器/渲染端上传；服务端校验 |
| 图像客户端任务（`creative_image_jobs`） | 单行任务状态机（租约、重试、截止期、终态原子通知），I5 对齐 `creative_agent_tool_tasks` | 服务端创建；渲染端经共享调度循环认领、续租与完成 |

图像文档与画布是两个聚合：新建时通过 `api: 画布新建与放回文档节点` 在同一画布命令事务创建文档与节点，之后节点仅持有 `document_id`。导出落新节点或写回原图片节点均经 `creativecanvas` 命令层事务写入，文档只读不写。

### 图层模型（PSD 对齐，Phase 1 交付 + Phase 2 预留）

字段级约束定稿见 `contracts.md`（`data: 图像文档`、`data: 像素分块`）：

- **文档头**：宽、高（像素，受 I8 约束）；分辨率（ppi，元数据）；工作空间固定 8 位 sRGB。不设 PS 历史包袱式的特殊「背景图层」——从图片节点打开时底层为带「位置锁定」的普通像素图层（未来 PSD 导入直接映射）。
- **图层通用属性（Phase 1）**：
  - `id`（`lyr_<21位nanoid>`）、名称、显示开关、受控 7 档颜色标记（`none | red | orange | yellow | green | blue | gray`，与 PSD 色彩标签兼容并保护暗房中性基准）。
  - `opacity`（不透明度）与 `fill_opacity`（填充不透明度——Phase 1 保留字段并与 PSD 对齐，当前无图层样式时与不透明度等效乘入像素透明，Phase 2 引入图层样式后无需迁移模型）。
  - **27 种 Photoshop 混合模式**（组额外支持 `pass_through` 穿透）：正常、溶解、变暗、正片叠底、颜色加深、线性加深、深色、变亮、滤色、颜色减淡、线性减淡（添加）、浅色、叠加、柔光、强光、亮光、线性光、点光、实色混合、差值、排除、减去、划分、色相、饱和度、颜色、明度。
  - 剪贴标记（I2）：剪贴至下方最近的非剪贴基底图层。
  - 四种锁定：位置锁定、全部锁定（I1）；透明度锁定、像素锁定（I2）。
  - 图层蒙版（I2）：像素蒙版（A2 独立不可变清单根引用），含启用、浓度、羽化、默认色（白/黑）。
- **像素图层（I1）**：偏移 + A2 不可变分块清单根引用（`manifest_root_id`）+ 逻辑包围盒；**显式分离画布可见矩形（受 I8 约束）与图层像素逻辑边界及资源上限**——允许关闭「删除裁剪的像素」时保留负偏移与跨裁切边像素，但受每层最大像素包围盒与单文档分块总数上限保护。若由 I5 代码作画产生，额外携带只读 `paint_source`（大段源码存不可变根引用、`params_schema`、当前 `params`、只读 `initial_params`、所用内置画笔定义副本与版本）供调参数重画与「恢复助手初始参数」。
- **图层组（I1）**：子图层列表；默认穿透模式（`pass_through`），支持改为普通隔离模式；支持不透明度与图层蒙版（I2）。
- **常规调整图层（I4，Phase 1 共 18 种）**：`curves`（曲线）、`levels`（色阶）、`hue_saturation`（色相/饱和度）、`brightness_contrast`（亮度/对比度）、`color_balance`（色彩平衡）以及图像文档契约中的 13 种扩展调整，作为 `kind=adjustment` 的属性保存在图层单元，作用于下方合成结果，支持自带蒙版。剪贴时只调整基底所在剪贴链中本层以下的内容，保留基底覆盖度。调整层无图像面，不能充当剪贴基底。创建时可把当前选区转成独立蒙版。
- **Phase 2 扩展预留位（不在 I0–I5 实现）**：`layer_styles`（图层样式）、`blend_if`（混合颜色带）、`text` 图层类型、`paths` 文档级路径列表。
- **单元划分（已定案）**：`meta`（标题）、`canvas`（尺寸与分辨率）、`layers`（集合单元：图层树结构、层级与顺序）、`layer:<id>`（图层属性、锁定、蒙版元数据与调整参数）、`layer:<id>:pixels`（像素面 A2 清单根）、`layer:<id>:mask`（蒙版面 A2 清单根）。含 `meta` 单元总数至多 `4096`；当图层增删或层级变化时，`Touched` 必返回集合单元 `layers`（遵循 `patterns: 文档类型端口`）。

## 架构设计

### 模块依赖图

```mermaid
flowchart LR
  subgraph FE[前端 frontend/src/creative-image]
    UI[全屏暗房编辑器外壳 布局01<br/>v6 Token · 工具 · 面板 · 性能档位设置]
    ST[文档状态<br/>快照+outbox+本人撤销+引用保稳+OPFS脏砖]
    ENG[原生WGSL光栅内核<br/>动态硬件预算器 · 视口合成金字塔 · belowCache<br/>非阻塞mip调度 · GPU Compute笔触]
    WKP[多Worker池 1~8<br/>直通deflate分块编解码 · 8K分条导出编码]
    RH[按需渲染端 I5<br/>共享单循环调度 · 代码作画 · 回看 · 导出]
    SB[共享沙箱宿主 I5<br/>复用 scene-sandbox + paint 入口]
  end
  subgraph BE[后端 backend/internal]
    API[platform/httpapi<br/>手写路由注册 + OpenAPI 生成物]
    AG[creativeagent<br/>图像工具 · 耗时任务 · 外发同意]
    ID[creativeimagedoc 新包<br/>文档端口 · A2清单与持有 · 导出 · 独立任务]
    CV[creativecanvas<br/>core.layered_image · 多类型过时端口 · 写回]
    DOC[creativedocument<br/>通用文档底座]
    CT[creativecontent<br/>layered_image restrictedKinds]
    MD[creativemedia<br/>分块字节 · 配额 · GC · 320MiB作用域导出]
    STG[creativestaging<br/>通用大导出暂存目标]
  end
  UI --> ST --> ENG --> WKP
  RH --> ENG
  RH --> SB
  ST -->|命令 · 分块查缺/上传 · 导出| API
  API --> ID
  API --> AG
  AG --> ID
  ID --> DOC --> CT
  ID --> MD
  ID --> STG
  ID --> CV
```

### 真实代码挂载点清单（2026-12-08 `origin/develop` 核实）

以下挂载点均已在当前 `origin/develop` 源码确认，供各子项精确落地：

| 层次 | 真实代码路径 | 挂载与改动方式 | 所属批次 |
|---|---|---|---|
| 后端新包 | `backend/internal/creativeimagedoc/`（新建） | 实现 `creativedocument.Type`（`layered_image` ↔ `core.layered_image`）、A2 专表分块清单与每版持有校验、导出与指纹、run-changes 与独立 `creative_image_jobs` 客户端任务 | `I1`–`I5` |
| 文档注册与启动装配 | `backend/internal/creativedocument/registry.go`<br>`backend/cmd/server/main.go`<br>`backend/cmd/creative-worker/main.go` | 两进程导入 `creativeimagedoc` 完成注册；`cmd/server/main.go:330` 注册多类型 `ExportFreshness`；worker 挂载分块 GC 持有查询与客户端任务清扫 | `I1`, `I5` |
| 共享内容安全门禁 | `backend/internal/creativecontent/content.go:133` | `layered_image` 加入 `restrictedKinds` 并补 `Payload.LayeredImage` 校验分支，仅 `WriteDocumentAndRetain` 可写（防绕过校验直接挂节点/资产） | `I1` |
| 媒体上限、分块与 GC | `backend/internal/creativemedia/config.go:27-46`<br>`backend/internal/creativemedia/model.go:32-38`<br>`backend/internal/creativemedia/service.go:136-198`<br>`backend/internal/creativemedia/worker.go:309,592`<br>`backend/internal/creativemedia/candidates.go:100-106`<br>`backend/internal/creativemedia/gc.go:62-72`<br>`backend/internal/creativereference/projection.go` | **贯通「capabilities → 创建/分片预留 → worker 校验 → 带文档作用域候选 → 采用事务 → 失败清理」全链路**推广 `320 MiB` 大导出上限（独立校验 `320 MiB + 1 B` 触发 `ErrSizeLimit`；保留旧场景无作用域上传仅对场景兼容）；建立 A2 分块「暂存 TTL → 文档事务每版持有 → 回收站保留 → `purge` 删边 → GC 复查存活边/暂存/读 pin 后删除对象并释放一次配额」完整闭环 | `I1` |
| 暂存上传目标 | `backend/internal/creativestaging/staging.go:34-48` | 扩展或并列支持图像文档大导出作用域与分块直传暂存校验 | `I1` |
| 画布导出、过时与写回 | `backend/internal/creativecanvas/scene_exports.go:257-320`<br>`backend/internal/creativecanvas/image_edit.go:62-106`<br>`backend/internal/creativecanvas/events.go:36` | 将单例 `ExportFreshness` 推广为按 `type_key` 路由的注册表；复用 `image_edit.go` 的版本追加事务实现「写回原图片节点」并对齐 `canvas-collaboration-versioning` 的 `actor_kind` 与 `expandGroups`；沿用静默心跳 SSE | `I1` |
| HTTP 路由与 OpenAPI | `api/openapi.yaml`<br>`backend/internal/platform/httpapi/creative_documents.go:17-36`<br>`backend/internal/platform/httpapi/creative_agent.go:14` | OpenAPI 变更运行 `make generate` 提交 Go/TS 生成物；**在 `creative_documents.go` 与 `creative_agent.go` 显式手写注册新路由**（记忆教训 `2026-11-12`）；扩展 `GET /creative/documents/:id/run-changes` 按 `type_key` 分发 | `I1`, `I5` |
| 助手工具与后台任务 | `backend/internal/creativeagent/scene_tools.go`（参照模式）<br>`backend/internal/platform/store/migrations/`（按实施时最新编号顺延） | 新增图像读写/编辑/作画/回看/导出工具与独立 `creative_image_jobs` 表，对接 `creative_agent_tool_tasks`（`run_in_background` 与终态触发器模式同 `0085`/`0089`）及 `data: 账号外发同意` 门禁 | `I5` |
| 前端编辑器新目录 | `frontend/src/creative-image/`（新建） | 全屏编辑器外壳（布局 `01` + 性能档位设置）、状态层（+ OPFS 脏砖）、解耦的原生 WGSL 2D 光栅内核（动态硬件预算器 + 非阻塞合成金字塔 + GPU 笔触）、多 Worker 池、渲染端与沙箱适配 | `I1`–`I5` |
| 画布集成与入口 | `frontend/src/creative-canvas/editor/WorkspacePage.tsx:260,1870-1873,2138-2160`<br>`CanvasView.tsx`、`ImageEditor.tsx`、`outbox.ts`、`KindIcon.tsx`、`NodeOutline.tsx`、`outline.ts`、`AgentPanel.tsx` | 将 `editingScene` / `core.scene` 判别推广为全屏文档编辑挂载点（覆盖快捷键屏蔽、共享右侧 `AgentPanel` 与 `parked` 让位及助手上下文）；图片节点「图片编辑」菜单新增「在编辑器中精修」；画布节点渲染预览图与过时角标 | `I1`, `I5` |
| 暗房视觉与布局复用 | `DESIGN.md`<br>`frontend/src/creative-canvas/editor/workspace.css:252-315`<br>`frontend/src/creative-scene/layout.ts`、`components/DarkroomSelect.tsx`、`SplitHandle.tsx` | 消费 `.cc-workspace` v6 token，零玻璃模糊、零原生 `<select>`；锁定主定稿布局 `01`；遵循 `1440px` / `1200–1439px` / `<1200px` 三档桌面宽度协议与 `MIN_VIEWPORT_WIDTH = 520px` 下限，**显式定制 `< 1200px` 保留 `36px` 左侧工具轨**（区别于 3D `TPANEL_WIDTH.narrow = 0`） | `I1` |
| 沙箱与按需任务认领 | `frontend/src/creative-scene/sandbox/`（含 `protocol.ts:108-116`）、`frontend/public/scene-sandbox/csp.txt`<br>`frontend/src/creative-scene/host/launcher.ts` | 经 `patterns: MODIFY 客户端代码沙箱` 按 `kind` 分离 `geometry`（原 GLB）与 `paint`（绘画指令）双协议；**与场景共用前端单调度循环**按任务类型动态加载光栅执行器，空闲画布零加载光栅引擎 | `I5` |
| 着色器静态检查守卫 | `frontend/scripts/creative-scene-shading.test.ts`<br>新增 2D 光栅专属静态守卫测试 | 保留 `creative-scene-shading.test.ts` 对场景路径的既有约束与 trace 例外不变；`I1` 为 `frontend/src/creative-image/` 新增专属静态守卫，限定原生 WGSL 仅允许出现在新的 2D 图像内核挂载点 | `I1` |

## 技术选型

| 方面 | 采用（`I0` 已实测定案） | 理由与实测依据 | 边界与备选 |
|---|---|---|---|
| 编辑器整体 | 自研 React 暗房外壳（布局 `01`）+ 自研分块原生 WGSL 合成核心 + 构件库 | `I0` 实测 PhotoCraft 仅引擎 WASM gzip 即 `16.89 MB`、10/20 层 flatten `3.38 / 6.41 s`，已正式排除；Photopea 闭源；photobaer 为 AGPL | 不得引入第二套文档历史与服务端修订双写 |
| 界面与视觉 | React 19 + TS `strict: true` + `DESIGN.md` v6 近黑暗房 token（`.cc-workspace`） | 锁定默认布局 `01`；统一暗房视觉语言（`#0b0b0c`、`--primary` 白色主操作、`--run` 琥珀仅用于运行中、零玻璃模糊） | 复用或抽取 `DarkroomSelect` / `SplitHandle` 等无原生 `<select>` 控件 |
| GPU 合成与笔触内核 | **原生 WebGPU WGSL Compute** 独立 2D 图像内核 + 非阻塞视口合成金字塔 + `belowCache` + GPU Compute 笔触盖章（`I3`） | `I0` 实测单 pass 仅 4 采样纹理（`≤ 16`）、27+5 全矩阵与 256/512 跨块及跨 mip 零差、WGSL 核心着色仅 `3.6 KB`（vs three.webgpu `3.7 MB` 未压缩）且可独立懒加载；热重绘 `1.0–1.7 ms` | 保留 TSL 8 项回归样本；编辑强依赖 WebGPU（附诊断页与 `device.lost` 恢复横幅），WebGL2 承担只读预览 |
| 显存与并发调度 | **硬件自适应三档动态预算器**（`adapter.limits` + `adapter.info` + `hardwareConcurrency` + `deviceMemory`）+ **用户手动性能档位**（自动/省内存/高性能） | `I0` 穿刺写死 `192 MiB / 1 Worker` 限制了高配机发挥；M4 Pro 实测申请 `requiredLimits` 可达 `16384` 纹理边长 / `48` 采样纹理（Safari `16384 / 44`），按硬件释放 `768 MiB–1.5 GiB` + 4–8 Worker 池可大幅提升 8K 缓存命中率 | 严格保留 `Low (192 MiB / ≤16 绑定 / 8192 边长)` 兜底档与连续掉帧/`device.lost` 自动安全降档 |
| 多 Worker 池与编解码 | **1–8 并行 Web Worker 池** + 像素分块直通 `deflate` + 脏砖 OPFS；导出 PNG（fflate）/ JPEG（MozJPEG WASM，显式铺底）/ WebP（libwebp WASM，校验魔数） | 严禁经 Canvas2D 预乘 alpha；并行 Worker 池让高清换砖解码与 5 脏块 outbox 提交完全不阻塞主线程交互 | 104MP 高熵超 `320 MiB` 或整图 WASM 编码器 OOM 时走降分辨率/JPEG/受支持 WebP 恢复 |
| 分块存储与清单 | **A2 专用不可变分块清单表** + 默认 `512` 边长（边缘按实长）+ PostgreSQL + 现有 OSS 驱动 | `I0` 实测 8192² 20 层+20 蒙版根快照仅 `3,599 B`（远低于 `512 KiB`）；PG17 验证 40,960 槽位恢复与末次 `purge` 单次释放额度 | 严守 ADR-001 账号隔离；不调用通用内容修订的 display 查询 |
| 算法参考 | PhotoCraft（Apache-2.0）clean-room 实现与公开标准（W3C Compositing / Photoshop 2026 混合与调整数学） | 许可商用安全；移植文件头标注上游版本与许可并在 NOTICE 汇总 | 精确 PS 误差容限由 Owner 运行 `I0` 归档的 PS 2026 哨兵套件标定 |
| 绘画代码沙箱 | 复用既有 `patterns: 客户端代码沙箱`（`I5` 扩展独立 `paint` 协议） | 已有 opaque-origin iframe + classic Worker + CSP + Chromium/WebKit 安全样例集 | `paint` 与原 `geometry` GLB 协议按 `kind` 严格隔离 |
| 明确排除 | Photopea、PhotoCraft WASM 引擎、photobaer（AGPL）、Canvas2D 合成、主线程 JS 逐像素画笔循环 | 性能/体积/许可不满足或破坏 8K 无损与 60 FPS 桌面级体验 | Phase 2 引入 `.abr`（`ag-psd` MIT）与 AI 分割仍严守许可红线 |

## 关键机制

### 1. 8K 像素分块、A2 外置不可变清单根与三时点 GC 持有闭环（`I0` 定案）

- **A2 专表不可变分块清单**：每个像素图层与图层蒙版按固定网格切块（**默认 `512` 边长**，右下边缘瓦片按实长；全透明或与蒙版默认色一致的分块省略存储）；清单以行优先不可变映射存于专用表并记录逻辑边界，文档快照仅保存轻量不可变清单根 ID（`I0` 实测 8192² 20 层 + 20 蒙版根快照仅 **`3,599 B`**，彻底守住通用文档 `512 KiB` 快照上限与 `4096` 单元上限），不调用通用内容修订的 display 查询。
- **内容寻址与账号隔离**：分块按 `(account_id, content_hash, pixel_format, width, height)` 识别，写入后不可变（同账号内历史修订、复制图层与 50% 灰中性色图层自动内容去重，跨账号严格隔离）。直通 `deflate` 无损压缩，严禁经过 Canvas2D 预乘 alpha；导入普通 PNG 或 exact 无损 WebP 时复核解码像素。
- **裁外像素与逻辑边界分离校验**：画布可见矩形（`canvas_width × canvas_height`）受 I8 约束；图层像素清单独立按每层最大包围盒与单文档分块总数上限校验，允许关闭「删除裁剪的像素」时保留负偏移与跨裁切边像素。
- **三时点 GC 持有闭环与锁序**：
  1. **可选原图导入**。编辑器先对本地可编辑像素查缺，服务端声明支持且预计节省流量时，可异步提交一次压缩原图或指定同账号已冻结的内容修订。服务端仅解码和切块，按边界、坐标和 RGBA8 哈希重新计算全图摘要。完全一致才发布独立的 A2 分块，不持久化本机原件。未支持、解码或色彩与方向有差异、资源不足时回退原管线。请求内有界执行，取消停止后续工作，重试查缺，已发布孤块依已有 TTL 清理。原图导入不承担合成或修订写入职责。
  2. **上传暂存与查缺**：批量查缺从 256 个哈希一批起步，返回可用/需补传/仍在验证状态；客户端并行直传暂存；服务端校验固定头、声明实长、解压限容、解码后像素哈希、透明 RGB、边长与单块上限；并发同哈希仅允许一个已计费实体，失败或重复会话立即释放预留；
  3. **文档提交交接每版持有**：提交前先取账号写屏障再锁文档及候选；成功时创建修订，同事务建立每版 `(account_id, document_id, revision, face -> manifest_root_id)` 持有边并交接暂存；`409` 或限额失败整体回滚；旧版恢复与正常写入走同一持有流程；
  4. **回收站与 `purge` 释放**：回收站保留全部历史持有边；`purge` 删除该文档的持有边；GC 从全部存活边、未过期暂存与读 pin 复查实际持有，确认对象物理删除后**仅释放一次账号配额**。`I1` 须先落盘 PG 集成回放（覆盖跨文档共享块、带蒙版旧版 40,960 槽位级恢复、上传中断、提交与 GC 交错、进出回收站、两文档依次 `purge`）后再启用物理删除。
- **本地工作副本与非阻塞提交**：编辑脏分块先落盘内存并持久化至 **OPFS**（`device.lost` 或页面异常不丢未提交笔触）；一笔或一次操作结束（连续快速笔触按时间窗口合并）后，由多 Worker 池后台异步编码算哈希、查缺并上传缺失分块，outbox 提交带新清单根的文档命令产生新修订——**全程不阻塞主线程渲染与下一笔输入**。


### I1 置入与可逆自由变换（第 6 批）

确认缩放、旋转或变换置入时保存原始 A2 根与绝对采样参数。原图已持有时只提交文档命令。显示、预览、导出与破坏性操作按相同采样规则读取实际需要的区域。源只计一次槽位和持有，旧的双清单版本继续可读，撤销及版本恢复保留原表示。普通移动复用原采样网格。采用能力协商保护旧标签页，先升级服务端再发布前端。换设备后优先显示预览，精确操作需要对应源分块。

### I2 选区、蒙版与填色

- 人工当前选区由全屏编辑会话持有，按画布坐标表示。撤销选区操作不提交命令。创建蒙版时复制当前覆盖度，后续操作彼此独立。填色和后续画笔复用同一目标判定、坐标转换与覆盖度，选区本身不随文档共享，I5 显式分享产生单独的冻结副本。
- 蒙版与图层默认联动。移动复用根，画布原点变化同时处理组蒙版。整层变换对齐图像与蒙版，蒙版单独取样，保留密度和羽化参数。剪贴以同父级最近的非剪贴层为基底，按基底的有效覆盖度约束上层，半透明只计一次。颜色合成、移动点选、预览和导出共享遮挡计算。只改蒙版不烘焙参数化图像。
- 写入按当前面执行，文档保存最终像素和必要参数。前后端分别检查锁定状态、目标面归属、单元版本以及编辑能力。参数补丁与蒙版根写入分离。冲突保留未提交结果，处置复用「未合并的改动」。存储、传输、读取兼容及恢复细节见 `data:图像文档`、`api:图像文档命令`。

### 2. 桌面级非阻塞原生 WebGPU WGSL 合成管线、动态硬件预算与 GPU 笔触（`I0` + 2026-12-08 升级定案）

- **统一确定性内核（原生 WGSL Compute）**：视口、预览图、助手回看与 8K 整图导出共用同一条 `frontend/src/creative-image/` 原生 WebGPU WGSL Compute 2D 内核；使用文档绝对像素中心计算变换、羽化、溶解哈希与调整；单着色阶段采样纹理严格控制在 `≤ 16`（基线 4 纹理乒乓合成），复用池化临时纹理，256/512 两种块边长与整图参照误差均为 0。
- **零阻塞 PS 级视口调度（根治 `I0` 同步卡顿）**：
  - **严禁同步停顿**：交互渲染循环内**严禁**每帧调用 `await device.queue.onSubmittedWorkDone()`，**严禁**在渲染帧中 `await fetch` 等待未命中分块。
  - **视口合成金字塔 + 粗级 mip 兜底**：维护文档级粗 mip 与视口合成结果金字塔缓存；25%–200% 连续平移/缩放时，当前 rAF 帧始终以已驻留的高清合成块或粗级 mip **0 阻塞即时绘制（≥ 60 FPS / 120 FPS 自然跟手）**，同时将缺失的高清块按视口中心优先顺序投递至多 Worker 池异步拉取/解压/上传，完成后无缝渐进贴换。
  - **静态层缓存（`belowCache`）与跨 mip 精准失效（继承 `I0` B2 实证）**：编辑单图层（涂抹/调整滑块）时缓存该层下方静态合成结果 `belowCache`，仅对脏区叠加活动层与上方受影响层；**底层改动必须按相同降采样与滤波邻域规则，使相交的高级 mip、视口合成金字塔及相交上层非线性混合/调整缓存精准失效**，并用 scissor 仅重绘受影响像素（严禁漏失效导致半分辨率视图或上层柔光/曲线残影）。
- **硬件自适应三档动态预算器 + 用户手动性能档位**：
  - **启动硬件画像探测**：初始化 WebGPU 时读取 `adapter.limits`、`adapter.info`（识别 Apple Silicon Pro·Max·Ultra / 独立显卡 / 核显 / SwiftShader）、`navigator.hardwareConcurrency` 与 `navigator.deviceMemory`（Safari 未暴露时由 `adapter.limits` + 厂商信息兜底）。
  - **自适应 `requiredLimits` 申请**：当适配器支持高于默认限额时（如 M4 Pro Chrome `16384 / 48`、Safari `16384 / 44`），按需申请更高纹理边长与绑定上限以降低大画布分条与合批开销；**着色算法与管线结构仍须在 `8192` 边长、`≤ 16` 采样纹理与 `256 MiB` 单缓冲默认档完全可运行**。
  - **三档动态预算（显存瓦片/金字塔池 + Worker 池并发 + 预取环）**：
    - **`High / Workstation`**：交互显存缓存池 **`768 MiB – 1.5 GiB`**，**4–8 个并行 Web Worker**，宽预取环（让 8K 多级 mip、合成金字塔与常用图层热驻留显存，平移缩放接近 100% 命中）；
    - **`Standard`**：交互显存缓存池 **`256–384 MiB`**，**2–4 个并行 Web Worker**，标准 1 圈预取；
    - **`Low / Conservative`**：`I0` 已验证稳定底线 **`192 MiB`**，**1–2 个 Worker**，最小预取与严格 `≤ 16` 绑定（面向低配核显、软件渲染或运行时安全降档）。
  - **用户可控手动性能档位（Photoshop 首选项 → 性能范式）**：编辑器设置提供本地持久化选项 **「性能与显存档位：自动（推荐）/ 省内存 / 高性能」**（按设备存本地，不入文档快照）；运行时监测连续掉帧或发生 `device.lost` 时自动向低一档安全降档并保留内存/OPFS 脏块，绝不崩溃或丢编辑。
- **GPU Compute 笔触盖章（`I3` 强制约束）**：内置画笔、橡皮擦与加深/减淡工具**全面在 GPU Compute Shader 执行笔触插值与盖章（dab stamping）**，直接写入活动层脏块纹理并仅触发局部 `belowCache` 叠加，严禁主线程 JS 双重循环逐像素涂抹；指针事件高密采样合并后按帧提交，确保 512px 大笔刷仍达 `≥ 60 FPS` 跟手表现。
- **分条回读导出与设备恢复**：导出 9504 / 10240 等宽文档按最大 `4096×64` 条带离线合成并 256 B 对齐读回（单读回缓冲 `≤ 1 MiB` 流水线转移），严禁申请整图宽 GPU 纹理。发生 `device.lost` 时保留内存/OPFS 脏块，重新申请适配器/管线/纹理并从清单根 + OPFS 脏块精确重建；浏览器不支持 WebGPU 时展示明确环境诊断页（WebGL2 承担只读预览，不承诺完整写回等价）。
- **静态检查边界**：保留 `frontend/scripts/creative-scene-shading.test.ts` 对场景路径的既有约束不变；`I1` 为 `frontend/src/creative-image/` 新增独立静态守卫，确保原生 WGSL 仅存在于批准的 2D 光栅内核路径。

### 3. 撤销、多标签同步与并发冲突

- **本人历史**。Ctrl/Cmd+Z 与重做只针对当前会话的本人步骤。临时选区仍属本地。无争用时像素撤销只切不可变根。若目标已推进，先检查能否保留新改动。遇阻保留原步骤、草稿和来源，明确展示冲突处理入口，不悄悄弹栈。摄影师在产物清单发起的反向操作也在清单重新应用，避免进入个人快捷键历史。
- **多页收敛**。沿用失效通知、分页增量、清单差集和 OPFS 恢复。同版本复用引用。未确认的本机操作不作为已提交事实发给助手。遇外部更新时保留在途笔迹和后续队列，无法合并仍可另存「未合并的改动」。跨标签不共享个人工具状态。
- **冲突**。既有单元作最终版本检查。I5 在其上按目标、独立属性、分块和实际像素判断是否能组合。严格校验读依赖，单独提示可能的视觉关联。撤回按照运行的真实写入反向计算，穿插的人工修改不能混入差异。具体规则见第 7 节。
- **产物清单**。按原运行展示分组、活动目标、同视口对比、逐项恢复、批量撤回、冲突解决与重新应用。整份历史恢复是单独的明确操作。

### 4. 全屏暗房编辑器外壳与 `AgentPanel` 共存（锁定主定稿布局 `01`）

- **视觉规范（最高优先）**：严格消费 `frontend/src/creative-canvas/editor/workspace.css` 的 `.cc-workspace` v6 近黑中性 token（`--bg: #0b0b0c`、`--s1: #151516`、`--s2: #1b1b1d`、`--s3: #252527`、`--fg: #ededee`、`--primary: #f4f4f5`、`--run: #e2a453` 仅表示运行中），零玻璃模糊、零原生 `<select>`、零彩色装饰噪音，保证摄影图像成为唯一高饱和主体。**已锁定默认布局 `01`**（[discovery/research/ui-ux-prototype.md](discovery/research/ui-ux-prototype.md)）。
- **工作台分区与三档桌面宽度定制**：
  - **顶栏（40px）**：返回画布、文档名内联编辑、保存态、文档尺寸/缩放读数、性能与显存档位入口（或编辑器设置菜单项）、历史版本/代码作画抽屉开关、对比改前、导出主操作（`--primary`，0 图层空文档禁用）、助手开关。
  - **工具选项栏（36px）**：随当前工具动态展示核心参数（画笔大小/硬度/不透明度/流量/平滑、加深减淡范围/曝光/保护色调、选区运算与羽化、渐变类型、自由变换数值/确认取消、裁切比例/删除像素开关）。
  - **左侧紧凑工具轨（`wide: 40px` / `medium & narrow: 36px`）**：仅包含 11 项 Phase 1 真实工具（移动 `V`、矩形/椭圆选框 `M`、套索 `L`、裁切 `C`、吸管 `I`、画笔 `B`、橡皮擦 `E`、油漆桶/渐变 `G`、加深/减淡 `O`、抓手 `H`、缩放 `Z`）+ 前/背景色块 `D`/`X`，**绝不展示任何 Phase 2 禁用占位图标**。
  - **中央 8K 视口**：棋盘格透明底（中性低对比暗灰）+ 非阻塞 WebGPU 硬件加速画布 + 选区蚂蚁线/自由变换控点/画笔笔尖光标 + 底部精简状态条（含当前硬件/手动性能档位指示）；空白 0 图层文档展示直接引导入口（`I1`：置入图片 / 新建空白图层；`I5` 追加：让助手起草底图）；区分「浏览器无 WebGPU 的明确环境诊断页」与「编辑中 `device.lost` 保留脏分块的顶部恢复横幅」。
  - **右侧属性与图层坞（布局 `01`，可调宽/折叠）**：上方按上下文展示「调整图层属性 / 画笔与工具参数 / 信息直方图」，下方为「图层面板」（混合模式 `DarkroomSelect`、不透明度/填充、四种锁定图标、图层列表含缩略图/蒙版缩略图/剪贴指示/助手编辑中 `--run` 标记，底栏含新建图层[Alt 弹出含 7 档颜色标记与中性色对话框]/新建组/添加蒙版/新建 18 种调整图层/删除）。
  - **最右侧共享画布 `AgentPanel` 与窄屏定制协议**：沿用 `WorkspacePage.tsx` 与 `frontend/src/creative-scene/layout.ts` 的三档桌面宽度与 `MIN_VIEWPORT_WIDTH = 520px` 下限，**显式定制 `< 1200px` 保留 `36px` 左侧工具轨**（区别于 3D `TPANEL_WIDTH.narrow = 0`），将右侧属性/图层坞（`280px`）与共享 `AgentPanel`（`360px`）设为互斥自动收纳（顶栏中性非琥珀胶囊「图层与属性 · 已收纳 ▾」），确保 `1024px` 下 `viewportWidth = 628px ≥ 520px`。
- **Photoshop 2026 交互约定与可达替代键位**：
  - `I1` 沿用 `I0` 初始候选键表并沉淀「快捷键与交互对照表」；新建图层对话框（`Ctrl/Cmd+Shift+N` 或 Alt 点新建图层按钮）含 7 档受控颜色标记并按混合模式动态显示「填充 `<模式>` 中性色」复选框（柔光/叠加/强光/亮光/线性光/点光 → 50% 灰；正片叠底类 → 白；滤色类 → 黑）。
  - 所有工具与保留组合键（`Ctrl/Cmd+Shift+N`、`Ctrl/Cmd+T`、`Ctrl/Cmd+W`、`Ctrl/Cmd+N`）在普通标签页均提供可点击 UI 入口与可达替代组合，正式功能体验时按浏览器和窗口模式复现微调；**PWA 安装不作为 `I1` 准入条件**。

### 5. 预览图、导出回画布、写回原节点与过时检测（`I0` 实测补强）

- **预览图**：保存后空闲时渲染长边约 `2048` 的缩小图，**附带实际渲染修订号与指纹**经暂存上传写入文档，不推进单元修订号；服务端拒绝落后修订晚到覆盖，预览写回不循环触发新的预览生成。编辑器关闭且文档被助手改动时，由 I5 在写入事务合并该文档的目标预览版本，渲染端共用调度循环按需认领刷新（刷新前画布节点标明「预览更新中」）。
- **导出（`I1`，吸收 `I0` `104MP` 实测恢复策略）**：
  - 支持格式：PNG（无损，不展示质量滑块）/ JPEG（1–100% 质量，**透明背景须显式确认铺底颜色**）/ WebP（1–100% 质量，**校验编码输出魔数与 MIME 一致；若如 Safari 原生回落为 PNG 须明确告知实际格式**）。
  - **大导出 `320 MiB` 上限全链路推广**：普通图片 `50 MiB`，带已校验图像文档作用域的导出上限 **`320 MiB`（`335,544,320 B`）**；`I1` 同步更新 capabilities、创建/分片预留、worker 验证上限、带文档作用域候选、采用事务与失败清理（后端独立验证 `320 MiB + 1 B` 触发 `ErrSizeLimit` 且清空暂存；旧无作用域上传仅对场景兼容）。
  - **`104MP` 超限与编码器 OOM 恢复（`I0` 实证新增）**：`I0` 实测 `10240²` 高熵 PNG 达 `419.5 MiB`，且部分有损/无损整图 WASM 编码器在 `104MP`（单 Worker 直通 RGBA 即 `400 MiB`）可能先耗尽编码器线性内存。导出超 `320 MiB` 或编码器内存不足时，立即销毁临时 Worker、纹理与暂存并释放预留配额，**保留当前修订与脏分块**，在弹窗明确提供 **降低输出分辨率、显式铺底 JPEG 或受支持 WebP 重试** 入口，绝不静默降质或缩图。
  - **落新图片节点与写回来源图片节点**：复用 `creativecanvas/scene_exports.go` 避让落位；写回前同事务冻结并重验「渲染修订、来源节点当前选中内容修订、预期数据版本」（对齐 `canvas-collaboration-versioning` C2 `actor_kind` 与 `expandGroups`），写回成功更新本页基线支持连续写回；冲突时可保留已校验候选改落新节点；仅成功采用的导出写入 `based_on` 指纹。
- **过时检测**：
  - 落地 `data: MODIFY 导出图来源`（保留既有场景语义不变，追加 `### 图像文档分支`：显式来源类型 `layered_image`、图像文档 ID、渲染修订、内容修订、导出参数与带版本合成指纹）。
  - 推广 `creativecanvas.ExportFreshness` 为按文档 `type_key` 注册的多类型端口（`cmd/server/main.go` 分别注册 `scene` 与 `layered_image`），画布读取时零反向依赖计算 `current` / `stale` / `unavailable`。组、蒙版、可见像素或调整参数变化进入指纹；恢复至同指纹状态自动回归 `current`。

### 6. AI Native 助手、代码作画与平台契约对齐（I5，锁定独立表 `creative_image_jobs`）

- **工具集与执行端分工（I5，工具版本 1）**：
  - `read_image_doc`（服务端只读）：读取画布尺寸、图层树、蒙版/调整参数、`revision`、`changes_since_last_write` 及可选预览图（派发事务内复核 `data: 账号外发同意`、可展示权、可读范围与模型视觉能力；若外发前撤回同意则阻止出站）。
  - `edit_image_doc` 通过统一操作目录覆盖 I1–I4 所有在用能力及 18 种调整。无需渲染的写入走参数命令，选区、取样与需要像素的操作经页面任务执行。支持按键撤回、重新应用、查询与处理冲突。
  - `transform_image_layer`（渲染端客户端任务）：像素图层**缩放与旋转**，与手工自由变换严格共用同一重采样引擎（同参数逐像素一致），由按需渲染端基于读取修订计算 I1 的可逆变换和同参数采样结果，复用原始清单，避免反复缩放损失细节。完成事务严格校验定位、锁和 `layer:<id>:pixels` 单元版本——若期间摄影师在目标上又画了新笔触则按冲突拒绝，绝不覆盖新笔触。
  - `paint_image`（沙箱 + 渲染端客户端任务）：向隔离沙箱经独立 `paint` 协议提交绘画代码（JS 模块 + `params_schema` + `params`），输出受专用 schema 与上限校验的 `draw ops`（内置画笔笔触、填充、线性/径向渐变），经画笔引擎渲染至指定或新建图层，并持久化 `paint_source`（大段源码存不可变根、含只读 `initial_params`）支持摄影师「调参数重画」与「恢复助手初始参数」。
  - `inspect_image`（渲染端客户端任务，**仅前台**，同 `render_view`）：按指定区域和缩放渲染合成图、单层或蒙版供助手当场审视效果，显式拒绝 `run_in_background`。
  - `export_image`（渲染端客户端任务）：按导出参数返回真实格式，透明图转 JPEG 要确认铺底，写回来源先核对授权与目标修订。
- **独立 `creative_image_jobs` 与完整调度/通知闭环（已拍板锁定）**：
  - 采用独立表 `creative_image_jobs`（彻底隔离活跃 Epic `creative-mcp-server` C3），完整贯通五条链路：① 入队/状态变更触发画布级 `pg_notify` 唤醒空闲页面；② 前端**与场景共用同一个单页面调度循环**（扩展 `launcher.ts` 按任务类型动态加载执行器，杜绝双循环竞态与空闲画布加载光栅引擎）；③ 租约续期与 `creative-worker` 过期清扫；④ 扩展 `creative_agent_tool_tasks`（`tool_key` CHECK 与终态触发器模式同 `0085`/`0089`），实现前台同事务续跑与后台完成通知/自动开轮（`paint_image`、`transform_image_layer`、`export_image` 支持 `run_in_background`，`inspect_image` 仅前台；受 5 轮连环上限、外发同意与积分门禁约束）；⑤ 幂等重放、失租迟到完成防重、显式取消与完成互斥结算。
- **沙箱安全与具名契约修订**：
  - I5 修订 `patterns: MODIFY 客户端代码沙箱`（协调 `scene-editor-3d`）：复用既有 opaque-origin iframe + `frontend/public/scene-sandbox/csp.txt` + 每次新建 classic Worker + 5 秒硬超时隔离层，**按 `kind` 严格区分 `geometry`（仅接受原 GLB 协议，零放松）与 `paint`（仅接受专用绘制指令协议）**。
  - 在 Chromium（`make check-frontend` 门禁）与 WebKit 安全样例集上扩展绘画专用攻击样例：绘制指令超量、坐标/半径越界、非有限数（`NaN`/`Infinity`）、畸形 JSON 结构、企图访问网络/cookie/父页 DOM，且回归原几何 GLB 安全样例全部通过。

### 7. I5 的并发边界和上线顺序

I5.1–I5.6 按 roadmap 的六阶段验收，详细用例见 I5 方案。人和助手使用相同的规范化编辑操作、像素引擎和文档约束。编辑器和页面渲染端分别持有工具、选层、颜色、选区及视口。共享选区只传冻结覆盖度，默认作为不可扩大的授权范围。会话选区不写入文档，须复现的代码层独立保存其生效范围。优先交付可调的独立图层，要求直接操作时按目标面执行。后续工具也必须同步申明可操作目标、锁、读写依赖和对应的助手样例。

**识别数据冲突**。服务端依据实际操作及前后版本导出写入差异，记录读依赖和作者。先核对目标身份、网格、画布、蒙版、祖先锁和拓扑，再比独立属性，最后仅对两边都改过的同坐标分块做逐点三方比较。RGBA 四通道作为一值，蒙版按 R8。全局取样、羽化、连通填充、合并和重采样必须校验作用范围外的读取，不可凭写区分离判安全。图层位置改变导致轮廓光可能错位时可给视觉风险预览。系统无法推断所有主观意图。默认不覆盖人工成果。

**保留可追溯性**。图像领域在通用单元版本之外维护操作证据。对不同来源的每项改动追溯真实作者和先后次序。撤回及重新应用追加有因果引用的新操作。同一运行被撤回后，旧的在途步骤不得重新引入已否决改动。助手按游标重读事实，只基于明确要求重新应用。冲突界面复用同视口回看，助手建议和执行授权分离。浏览器负责合成，服务端可在事务外流式核验有限冲突区域的原始字节与候选差异，不执行模型代码或图层渲染。

以已确认的文档版本为读取基线，按单元校验写入。图像任务冻结输入修订、目标和依赖。任务只可提交候选，采用事务重验租约、项目权限、目标、封闭标志及计划形成后新增的相关事件，文档修订或画布落点与任务结算一起提交。当前标签的草稿在本地保护，其他标签看不到尚未同步的内容，发生重叠时保留人工作品供恢复，不盲目重放。重画从原始底图开始，图层后续手绘改动不被再次生成覆盖。整轮撤回按净变化规划，保留不同作者在同一运行期间的写入。

先部署增量表、检查约束、HTTP 与 worker，再发布能协商 paint-v1 的页面，最后启用工具。停用时关闭新入口，保留旧文档读取、完成在途任务及按版持有。出现新数据后只前向修复。场景任务、场景返回值与原几何协议独立保留。测量认领等待、冷启动、失租、版本冲突和后台送达，按原因计数，不记录图像、凭据或代码正文。

## 接口设计

I4 的 18 种调整共用已有图层命令。基础五种的原参数保留 `adjustments-v1` 兼容性，新页面以 `adjustments-v2` 声明完整能力，新增与调参分别通过 `add_layers` 和 `update_layers`。I4 以单元做版本检查，I5 对独立参数增加细粒度冲突规划。拖动只在本地预览，确认后只形成一个历史步骤，无需重写原图。调整对象、能力检查、幂等与回滚详见本 Epic 的「图像文档」和「图像文档命令」。

- **I2 增量**见 `api: MODIFY 图像文档命令`。沿用既有路由，在图像读取能力协商中保护新旧页面。

- **沿用通用文档底座端点**：`GET/POST /api/v1/creative/documents/{id}[/commands|/revisions|/trash|/untrash|/purge|/conversation]` 及画布 `add_node` 新建/放回文档节点。
- **Epic v2 已冻结、供 `I1` 落地的 API 契约（详见 [contracts.md](contracts.md)）**：
  - `api: ADD 图像文档命令`（沿用通用文档 `commands` 幂等信封与预期单元版本，`1 MiB` 请求限制，单脏块提交新 A2 清单根，409 返回可重试冲突单元）；
  - `api: ADD 上传像素分块`（256 哈希批量查缺、可选原图校验切块、作用域直传暂存、固定头/限容解压/像素哈希校验、并发同哈希单一计费实体）；
  - `api: ADD 导出图像文档`（冻结修订与来源版本、普通 `50 MiB` / 带作用域图像导出 `320 MiB`、独立校验 `320 MiB + 1 B` 清理、JPEG 显式铺底、魔数核验、连续写回与冲突改存新节点）；
  - 预览图单调修订写入与 `data: MODIFY 导出图来源` 过时查询。OpenAPI 变更后执行 `make generate` 提交 Go/TS 两份生成物并手写补齐 `httpapi` 路由注册。

## 数据与存储设计

I4 将可复算的调整参数与解释版本放入现有图层属性。直方图与查找表按需重建。该层仅可持有独立蒙版根，沿用既有生命周期。视口、取色、预览和导出采用相同顺序及算法，已保存文档的参数解释不随实现升级静默改变。

- **数据存储与迁移**：
  - I5 迁移编号按实施时 develop 的最新编号顺延，合并前复查并行迁移。
  - `creative_contents` 的 `kind` CHECK 扩展 `layered_image`（并列入 `restrictedKinds`）。
  - 新增 **A2 像素分块登记表**（按 `(account_id, content_hash, pixel_format, width, height)` 唯一，记录尺寸、编码、校验状态与媒体对象引用）、**不可变分块清单表**（行优先瓦片映射 + 逻辑边界）与 **每版持有边表**（`(account_id, document_id, revision, face -> manifest_root_id)`）；GC 从存活边、暂存与读 pin 复查实际持有并在对象确认删除后释放一次配额。
  - `I5` 新增独立客户端任务表 `creative_image_jobs` 与 `creative_agent_tool_tasks` 终态触发器扩展；大段助手绘画源码单独存不可变根。
  - 回滚策略：库内出现 `layered_image` 文档或像素分块后拒绝破坏性回滚，统一采用前向修复（沿用场景策略）。

## 验证与交付

- **参考设备、冻结夹具与拆分版桌面级性能基线（`I0` 实证 + Epic v2 升级）**：
  - **参考设备**：`Mac16,8 M4 Pro / 24 GiB`，`1024×768` 及标准桌面视口（Chrome 最新版 Metal + Safari 最新版）；
  - **冻结基准夹具**：`I0` 已冻结哈希的 `60MP (9504×6336) / 10 层` 与 `67MP (8192×8192) / 20 层`（均含配对蒙版）真实 Orion 原片夹具；首期基线容量验证至 20 像素层 + 20 蒙版（超出提供清晰容量诊断）；
  - **桌面级稳态交互门槛（非阻塞渲染路径，剥离后台换砖与网络延迟）**：
    - 25%–200% 平移/缩放、5 种调整图层参数拖动、GPU Compute 软/硬圆画笔（含 512px 大笔刷）：稳态 **`≥ 60 FPS`**（60Hz 显示器帧耗时 / 下一可见帧延迟 **`p95 ≤ 16.7 ms`**；120Hz 屏无同步停顿自然扩展至 `≤ 8.3 ms`）；
    - 冷首次可见 **`≤ 1 s`**，热重开 **`≤ 50 ms`**；
  - **后台异步收敛与 outbox 保存门槛（独立统计）**：
    - 高速平移/缩放后的多 Worker 池高清分块后台收敛（本机/热缓存）：**`p95 ≤ 150 ms`**（真实远端网络耗时另行单列）；
    - 跨 5 脏块整笔后台 outbox 编码 + SHA-256 + 本机模拟回执：**`p95 ≤ 100 ms`**（不阻塞下一笔绘制）；
  - **动态硬件分级与手动档位验收**：在 `auto / low / high` 三档及模拟 `device.lost` 下分别验证显存缓存水位、Worker 池规模、无阻塞帧率与 OPFS 脏块零丢失恢复。
- **一致性与确定性**：
  - `I0` 已归档 PS 2026 27+5+加深减淡确定性输入套件、3 项哨兵与非 Canvas2D RGBA 比对器；精确 PS 误差容限在 Owner 运行 PS 2026 哨兵出图后校准冻结；
  - 同一快照与参数的两次导出解码 RGBA 像素逐像素完全一致；跨块（256/512）旋转/羽化及跨 mip 底层改动失效与全量参照最大通道差均为 `0`。
- **导出与后端 PG17 集成验收**：
  - `I1` 必跑 PG 集成回放：上传暂存 TTL、带蒙版 40,960 槽位级旧版恢复、两份共享分块文档逐一 `purge` 后仅释放一次配额；
  - `I1` 导出必测 `50 MiB`、`320 MiB`、`320 MiB + 1 B`（`ErrSizeLimit` + 暂存清空）、`104MP` 高熵 PNG 超限恢复及整图编码器内存不足恢复用例。
- **视觉与布局验证**：遵循 `DESIGN.md` 与 `AGENTS.md`「测试不是唯一的验证手段」，在浏览器实测计算值（`getComputedStyle` 核验 v6 token、`1440 / 1280 / 1024` 宽度下 `viewportWidth ≥ 520px` 与 `AgentPanel` 共存、零玻璃模糊、零原生 `<select>`），并与冻结的主定稿 `01` 截图对照。
- **沙箱安全**：绘画代码沿用并扩展 Chromium / WebKit 沙箱安全样例集。
- **许可合规**：移植代码文件头标明上游来源、版本与许可并汇总至 NOTICE；严禁 GPL / AGPL / 非商用依赖。
- **分层门禁**：按 `AGENTS.md`「验证范式」选取影响面定向测试，合回 `develop` 前在主检出跑绿 `make check-merge`（含 `make generate-check` 与新增 Go 增量复杂度门禁）。

## 未决事项

### Phase 1 剩余待决 / 跟踪事项（`I0` 绝大部分已定案）

| # | 问题 / 假设 | 影响 | 解决方式 | 当前状态 / 最晚时点 |
|---|---|---|---|---|
| 1 | 8K 像素分块、外置不可变清单根引用与三时点 GC 持有闭环；分块边长、无损编码、OPFS 与 `data/api` 契约 | `I1`–`I5` | **已决（`I0` 实证 + Epic v2）**：采用 A2 专表不可变清单 + `512` 边长 + 直通 `deflate` + 脏砖 OPFS；6 项 `data/api` 契约已写入 `contracts.md` | **已解决** |
| 2 | WebGPU 着色写法（TSL vs 原生 WGSL compute）、≤16 绑定乒乓合成、跨块/跨 mip 正确性与静态检查边界 | `I1` 合成器与前端门禁 | **已决（`I0` 实证 + Epic v2）**：采用原生 WGSL 2D 独立内核（单 pass 4 采样纹理 `≤ 16`、跨块/跨 mip 零差），`I1` 增 2D 专属静态守卫并保留 TSL 回归样本 | **已解决** |
| 3 | 编辑器是否强依赖 WebGPU 及 WebGL2 兜底范围 | 可打开编辑器的设备范围 | **已决（`I0` 实证 + Epic v2）**：首期编辑强依赖 WebGPU（附诊断页与 `device.lost` 恢复横幅）；WebGL2 仅承担只读预览，不承诺完整写入等价 | **已解决** |
| 4 | 参考设备、8K 基准文档、桌面级性能目标、动态硬件分级、图层数上限与 PS 2026 误差容限 | `AC-3`、`AC-7` | **主体已决（`I0` + 2026-12-08 Owner 拍板）**：冻结 M4 Pro + 60MP/67MP 夹具 + 20 层基线 + 拆分版 `≥ 60 FPS` 桌面级 `AC-7` 与三档动态硬件预算/手动档位；**仅余 PS 2026 最终逐像素误差容限**待 Owner 运行 `I0` PS 哨兵套件出图校准 | `I1`/`I3` 渲染验收前校准 PS 容限（不阻塞 `I1` 开工） |
| 5 | 限时对照组：PhotoCraft 引擎 WASM | 核心引擎选型 | **已决（`I0` 实证排除）**：引擎 WASM gzip `16.89 MB`、10/20 层 flatten `3.38 / 6.41 s`，正式维持浏览器原生分块内核 | **已解决** |
| 6 | 8K / `10240²` 导出体积、`320 MiB` 作用域上限与超限/编码器 OOM 恢复策略 | `I1` 导出与存储成本 | **已决（`I0` 实证 + Epic v2）**：保留 `320 MiB` 作用域上限与 `320 MiB + 1 B` 清理；`104MP` 超限或编码器 OOM 保留修订与脏砖，引导降分辨率/显式铺底 JPEG/受支持 WebP 重试 | **已解决** |
| 7 | 跨 Epic 共享契约协调：① `I1` 落地 `data: MODIFY 导出图来源`、`ExportFreshness` 及写回原节点衔接 `canvas-collaboration-versioning` C2–C4；② `I5` 具名修订 `patterns: MODIFY 客户端代码沙箱`（独立 `paint` 协议）与 `api: 读取运行的场景改动`（通用 `run-changes`），锁定独立 `creative_image_jobs` | `I1` 导出过时、`I5` 渲染端与跨 Epic 零冲突 | `creative_image_jobs` 已锁定、`data: MODIFY 导出图来源` 已写入 v2；`I1` 开工前核对 `canvas-collaboration-versioning` C2 签名，I5 增量及场景兼容约束见 contracts.md | `I1` / `I5` 开工前定稿 |
| 8 | 桌面浏览器普通标签页可达替代快捷键实测与 PWA 策略 | `I1` 快捷键对照表 | **已决（`I0` 实证）**：普通标签保留全部工具可点击入口与初始候选键表，正式体验时按浏览器/窗口模式微调冲突；PWA 不阻塞 `I1` | **已解决** |
| 9 | 全屏图像编辑器工作台布局定稿选择 | `I1`–`I5` 前端外壳 | **已决（owner 2026-12-08）**：锁定主定稿布局 `01` | **已解决** |

### Phase 2 远期未决事项（不阻塞 Phase 1 激活与 `I0`–`I5`）

| # | 问题 | 所属 Phase 2 方向 | 解决方式 |
|---|---|---|---|
| P2-A | `.abr` 动态属性（抖动/散布/纹理/双重画笔）支持边界 | `P2-1` 画笔资产库 | 按样本 ABR 实测，不支持属性导入时明确列出 |
| P2-B | 服务端选择主体供应商与浏览器端分割模型（SAM 2.1 / SlimSAM）自托管 | `P2-7` 智能选区 | 复用 `cg-composite` CG-11 选型结果，并评估模型自托管 |
| P2-C | `gpt-image-2.5` 带蒙版编辑支持度与接缝质量 | `P2-7` 生成式填充 | 复用 `cg-composite` CG-41 供应商验证结论 |
| P2-D | 中文字体方案（内置可商用开源字体 vs 上传字体资产） | `P2-8` 文字图层 | Phase 2 文字子项开工前由 Owner 拍板 |
| P2-E | 是否采用 SAM 3（Meta 自定义许可） | 远期增强 | 若需采用，上线前须法务确认 SaaS 适用性 |
