# 项目全局架构

记录当前已交付系统。Epic 的目标架构保留在 Epic 设计中，随 Change 实际交付分批更新这里。
已有 canonical 架构文档可通过 schema reference 接入；不要同时维护两份相同正文。

<!-- 使用独立 ## 章节描述：系统边界、模块职责与依赖方向、关键数据流、部署、非功能约束和核心技术选择。
新项目可以先只有最小架构；未实现的远期方案不写成现状。通过 architecture delta 随交付演进。
-->

## 通用文档底座

- 「画布节点背后的独立文档」由 `backend/internal/creativedocument` 统一承载：文档行、修订、引用、工作会话指针、回收站、列表、命令外壳、类型注册表。
- 具体文档类型（`internal.document` 内置；`photo.shoot_plan`、`scene` 由各自功能实现）通过类型端口注册，只负责载荷、单元和操作语义。
- 依赖方向：`httpapi` / `creativecanvas` / 各类型包 → `creativedocument` → `creativecontent` / `platform/store`。`creativedocument` 不依赖 `creativecanvas`，也不依赖任何具体类型。
- 文档与画布节点是两个聚合：只有 `add_node` 新建时同事务创建，之后节点只持有 `document_id`。删除节点不删除文档；彻底删除文档后，节点读取为不可用。
- 实时：文档头的变化经已有的 `creative_documents_notify` 触发器走账号级失效通道，不新增 SSE。

## 场景模块

### 职责与边界
- 依赖通用文档底座（`creative-document-foundation`）：场景以文档类型端口注册为 `scene` 类型，读取、命令、回收站和历史都走通用入口。
- `backend/internal/creativescene`：
  - 场景快照的 schema 校验、单元版本与命令应用、恢复。
  - 模型提交（消费暂存上传，写 `model` 内容）。
  - 客户端任务生命周期、导出编排。
  - 场景助手工具的领域入口（`read_scene` 按帧读取与返回关键帧；`edit_scene` 纯书签分镜操作与按帧写关键帧）。
  - 场景引用图片的校验与持有登记（修订 v17）：快照里出现的图片修订校验账号、种类和可展示性，登记进引用表；收集入口集中在一个函数里，后续物件类型（`cg-composite` 的人片卡片、原片背景）在这里加入口。
  - 材质资产的存入（修订 v17）：写 `material` 修订、持有关系和资产，复制语义同模型资产。
  - 分镜标记（`timeline` 单元）与关键帧通道（归入各自属性单元）的独立校验和命令应用，二者在数据、并发与命令语义上完全解耦。
  - 按帧求值（`patterns: 关键帧求值`）：无 I/O 的纯函数，供渲染指纹、导出放置和助手读取使用。服务端只算属性值，不做蒙皮、不渲染。
- 不职责：执行几何代码、渲染、画布节点的布局规则（调用画布命令层完成）、读取或处理图片像素（修订 v17）。
- 依赖方向：`creativeagent` → `creativescene` → `creativecontent` / `creativestaging` / `creativecanvas`（命令层）/ 通用文档层 / `platform/store` / `platform/realtime`。`creativescene` 不 import gin（ADR-003），`gin.Context` 不下穿。客户端任务到达终态时，`creativescene` 经自己定义的端口通知 `creativeagent`（进程启动时注册实现），不反向 import。画布读取导出图节点时，`creativecanvas` 经自己定义的端口问 `creativescene` 这张图是否过时（进程启动时注册实现），`creativecanvas` 不 import `creativescene`。
- 前端 `frontend/src/creative-scene/`：
  - 编辑器外壳（R3F）、场景状态（快照 + outbox + 撤销栈）、沙箱宿主、渲染端（客户端任务执行器）、材质库。
  - 页面级图片缓存（按媒体票据读原图、各 GPU 设备共用纹理对象、离屏出图前等图片就绪，修订 v17）。
  - 导出器（支持按分镜批量导出与按指定帧摄像机导出）。
  - 时间线面板与按帧求值的 TS 实现：视口、渲染端和导出都只消费求值后的场景；「已改未记录」等本地草稿只按绝对帧号存在于编辑器，不绑定分镜、不写入快照；分镜行独立承载同帧聚合书签与机位切换，不干涉关键帧。
  - 编辑视图嵌入画布的同一个助手面板。
  - 渲染端不依赖编辑器外壳：画布页在认领到任务时按需加载它，摄影师不打开场景也能让助手搭建；没有任务的画布页不加载 3D 引擎。
- 渲染、烘焙、截图、导出只在浏览器完成；服务端不渲染。服务端经客户端任务派发工作，经暂存上传接收产物。

### 关键数据流
- 手动编辑：编辑器 outbox → `POST /creative/documents/{id}/commands` → 新文档修订 → 账号失效通知 → 其他标签页重读。
- 助手写模型 / 截图 / 导出：工具创建客户端任务 → 运行进入 `waiting_client` 并释放槽位 → 渲染端（场景编辑视图，或按需加载渲染模块的画布页）认领、执行、暂存上传 → 完成任务 → 同事务落结果并让运行继续。
- 导出：
  - 渲染端按分镜（取分镜帧号与绑定摄像机）或按摄像机与指定帧号对快照求值、出图并暂存上传。
  - 摄影师手动导出时调 `POST /creative/documents/{id}/scene-exports`；助手导出（`export_shots`）把图片清单随完成任务提交，在完成事务里放置。
  - 两条路径走同一个放置流程：服务端对该修订按同一帧求值、算渲染指纹，画布命令层建图片节点，写入 `based_on`（含 `marker_id` 与 `frame`）。
  - 读画布时经上述端口，对当前快照按该分镜当前帧或 `based_on.frame` 求值，计算导出图节点的过时状态。

## 外部助手接入

### 职责与边界
- 外部助手（首批宿主为 ChatGPT、Codex CLI、Claude Code、Claude 桌面端（含网页））经远程 MCP 端点 `<PUBLIC_BASE_URL>/mcp` 使用创意空间工具，经本系统自带的 OAuth 授权服务器取得令牌。
- `backend/internal/platform/oauth`：授权服务器。负责元数据、客户端注册（CIMD、DCR，含网页端连接器的机密客户端）、授权码与 PKCE、访问令牌签发与校验、refresh 轮换、外部助手连接的增删查、活动状态。不依赖任何 `creative*` 包。
- `backend/internal/creativemcp`：MCP 协议适配，基于官方 Go SDK。把 `creativeagent` 的外部工具目录注册为 MCP 工具，下发服务端 `instructions`（正文由 `creativeagent` 维护），转换错误和图片结果。客户端声明 MCP Apps 扩展（`io.modelcontextprotocol/ui`）时，另外提供两个界面资源（生成与任务卡、镜头卡），并给挂卡片的工具附上卡片元数据；没声明时不出现任何卡片相关内容。是一个 `http.Handler`，不 import gin，不含业务规则。
- `backend/internal/creativeagent`：外部工具门面 `ExternalTools`（`List` / `Call`）。工具实现依赖「助手主体」调用者接口，运行和外部连接各自实现它；同名工具在两条路径上执行同一个领域入口，说明出自同一个 `Info()`。
- `platform/httpapi`：挂载 `/.well-known/oauth-protected-resource/mcp`、`/.well-known/oauth-authorization-server`、`/oauth/*`、`/mcp`，以及网页端的 `/api/v1/creative/agent-connections`。`/mcp` 的 Bearer 校验器由 `platform/oauth` 提供，通过后把外部连接主体交给 `creativemcp`。
- 前端：「外部助手」接入页（按宿主给出接入文字与回退方法，连接列表与断开）、`/oauth/authorize` 授权确认页、创意空间的「外部助手已连接」指示、场景历史的外部助手署名。
- 接入物料：
  - Codex 插件 `integrations/codex-plugin/`：manifest、MCP 配置（调大 `tool_timeout_sec`）、marketplace；只发生产包，不含平台 Skill 正文。
  - Claude 系列只用连接器（桌面端、网页与登录 claude.ai 账号的 Claude Code 共用），ChatGPT 用 Developer Mode 应用，两者都没有插件。
  - 所有宿主共用的使用说明是服务端 `instructions`。
- 不职责：服务端渲染（场景客户端任务仍由打开的创意空间页面执行）；外部助手的对话、计划和模型计费。
- 依赖方向：`httpapi` → `platform/oauth`；`httpapi` → `creativemcp` → `creativeagent` → 各创意领域包。`creativeagent` 不知道 MCP 与 OAuth，只认助手主体。业务表只保存外部连接 ID 作为署名与归属，不读授权服务器的表。

### 关键数据流
- 授权：宿主读受保护资源元数据 → 授权服务器元数据 → CIMD 或 DCR → 浏览器授权确认页（复用网页登录态）→ 授权码 + PKCE 换令牌。
- 工具调用：`/mcp` Bearer 校验（签名、受众、过期、连接有效）→ `creativemcp` → `ExternalTools.Call`（外部准入、限流）→ 与内置助手相同的领域入口，写入者为外部连接 → 结果、图片或任务句柄。
- 异步：生成与场景任务超过 40 秒未完成时返回任务句柄，外部助手用 `wait_tasks` 长轮询（单次 ≤ 45 秒）。场景任务由打开的页面认领执行，完成时只落结果，不唤醒运行。
- 断开：同事务标记连接、作废 refresh 链、取消非终态场景任务 → 账号失效通道通知页面。
- 卡片：图形界面宿主（ChatGPT、Claude 桌面端和网页）读取界面资源，把工具结果渲染成沙箱里的卡片；卡片里的动作由宿主代为调用本服务的工具（同一个连接、同一个令牌），再把创作者的决定作为上下文交给外部助手。服务端分辨不出一次调用来自卡片还是模型，两者的准入和语义完全相同。

### 长期约束
- 网页端令牌与 MCP 令牌受众不同、签名密钥按用途派生，互不通用。
- `MCP_ENABLED` 关闭时 `/mcp`、`/oauth/*` 与两个元数据端点都不挂载。

## 角色卡

### 职责与边界
- 角色卡是资产库的一种资产（`kind = character`），做法同模型资产、材质资产：资产行 + 一份只属于资产库的 `character` 内容 + `creative_content_revision_refs` 持有其中的图片。与材质资产不同，角色卡可以追加修订，资产行指向当前版本。
- `backend/internal/creativecontent`：`character` 内容种类、写入口 `WriteCharacterAndRetain`（校验载荷、复核图片、写修订和持有关系，同一事务）。
- `backend/internal/creativelibrary`：新建角色卡（`CreateCharacter`）、全量存新版本（`SaveCharacterRevision`）、字段级补丁存新版本（`PatchCharacterRevision`，在资产行锁内基于完整当前载荷合并后复用同一写入路径，并在同事务为被替换的旧修订写入 30 天 `'undo'` 持有根）、资产彻底删除时清理对应 `'undo'` 持有根、标题跟随角色名与版本说明、搜索索引；内置角色 IP 目录（随代码发布的静态数据）、IP 匹配与联想。按修订存入的通用入口（`SaveRevisionInTx`、`CreateFromRevisionInTx`）不接受 `character`。
- `backend/internal/creativecanvas`：节点类型 `core.character`、新版本提示、生成受理时展开（`patterns: 角色卡展开为生成参考`）；提供网页导入图片的回调式原子落画布入口 `PlaceWebImages`（不导入 `creativemedia`，由调用方传入仅依赖 `store.TxAccountScope` 与 `creativecontent.Revision` 的提交回调，在单次画布事务内走 `planChanges` / `persistGraph` / `creative_changes` 写入分组、图片节点、普通节点版本与历史修订根）。
- `backend/internal/creativeagent`：角色卡的读取、新建、补丁改版和放置只经上述领域入口，不直接写表。内置助手的 `create_character`、`revise_character` 经资产库写入日志调用 `creativelibrary.CreateCharacter`、`PatchCharacterRevision`，写入 guard 在同一事务内复核有效同意的素材库开关；账号关闭素材库检索后，两个工具在普通历史和上下文压缩输入中同时屏蔽**返回值与调用参数**（且已有摘要失效）。`search_images`、`import_web_images` 为建卡找参考图（`api: 助手联网找参考图`），导图实际绑定的修订集合直接交由 dispatch 事务复查，不借用 `creative_message_content_refs` 长期持有候选图。外部助手（MCP）本次只读，不建卡。
- `backend/internal/creativemedia`：网页图片导入（受限下载 + 按字节嗅探校验与对象准备 + 带默认权利声明与去查询串来源说明的事务提交），产出普通 `image` 内容。
- 不职责：不做版权或授权限制，来源字段只是备注，服务端不核实，不得在未来导出中将来源备注解释为已核实的版权证明；网页导入的图与上传的图同等对待；不判断图片里是不是真人；不提供导出、导入、发布、跨账号读取。
- 依赖方向（无循环依赖）：`httpapi` → `creativelibrary` / `creativecanvas` / `creativeagent` → `creativecontent` → `platform/store`；`creativemedia` → `creativecanvas`（既有单向依赖，`creativecanvas` **禁止**导入 `creativemedia`）；`creativeagent` → `creativelibrary`、`creativecanvas`、`creativemedia`、`platform/webfetch`。

### 关键数据流
- 建卡：资产库或画布 → `POST /creative/assets/characters` → `creativelibrary.CreateCharacter` → `WriteCharacterAndRetain`（retain = 新资产行）→ 资产行、归类、搜索索引 → `library_revision` +1，经现有账号失效通道通知其他页面。
- 助手建卡：`create_character` → 资产库写入日志（单阶段计划 + 事务内同意复查）→ `creativelibrary.CreateCharacter` → 同上，回执附归一角色摘要。
- 存新版本 / 助手改卡：网页 `POST /creative/assets/{id}/character-revisions` 走 `SaveCharacterRevision`；助手 `revise_character` 走资产库写入日志 → `PatchCharacterRevision` → 锁资产行 → 读完整当前载荷合并补丁 → 追加修订 → 资产改指 → 同事务写入旧修订 30 天 `'undo'` 持有根 → 同上通知。
- 助手找图：`search_images`（Firecrawl 图片搜索，只返回链接）→ `import_web_images`（先核对冻结步骤回执 → 校验配额 → 事务外受限下载与准备 → `creativecanvas.PlaceWebImages` 单次画布事务内经回调提交图片内容并走 `planChanges`/`persistGraph` 写入分组、节点、版本与 `creative_changes`）→ 助手挑图建卡。

### 长期约束
- 角色卡版本的载荷只含文字、本账号的图片修订 ID 和全局的内置目录 `key`（可导出不变量）。IP 目录 `key` 是随代码发布的全局稳定标识，不含跨账号目录外键；以后的分享、导入、市场以「复制进本账号并重映射图片修订 ID」实现，不跨账号共享修订或资产。
- 服务端下载网页图片只能连公网单播地址（80/443 端口、禁用代理与 URL 用户信息），每次连接（含重定向每跳）检查实际地址；不接受账号自选的下载器或代理。

## 图像文档模块

### 职责与边界
- **依赖通用文档底座**：图像文档以 `patterns: 文档类型端口`（`backend/internal/creativedocument/registry.go`）注册为 `type_key = "layered_image"`、画布节点类型 `core.layered_image`、内容类型 `layered_image`。服务端主进程（`backend/cmd/server`）与后台 worker（`backend/cmd/creative-worker`）均导入注册该包；读取、命令、修订历史、回收站与彻底删除一律走通用文档入口。
- **内容写入口隔离**：`layered_image` 在 `backend/internal/creativecontent/content.go` 列入 `restrictedKinds`，仅允许通用文档层经 `WriteDocumentAndRetain` 写入，拒绝经资产创建或画布 `replace_content` 直接提交未校验快照。
- **后端 `backend/internal/creativeimagedoc`（新包）**：
  - 图像文档快照的 schema 校验（PSD 对齐图层树、单元边界、27 种混合模式、图层/剪贴蒙版、18 种 Phase 1 调整图层参数）、单元版本与命令应用、整份与按单元恢复。
  - A2 像素分块清单校验与每版持有管理：确认 A2 专用不可变清单根引用的每个分块均存在、属于当前账号（ADR-001）、已通过结构校验；**显式分离画布可见矩形（受 I8 约束）与图层像素逻辑边界及资源上限（允许关闭「删除裁剪的像素」时保留负偏移与跨裁切边像素，但受每层最大像素包围盒与单文档分块总数上限保护）**。
  - 可选原图解码切块。编辑器负责像素基线，服务端只能发布与之完全一致的独立分块，之后仍由编辑器创建清单并提交文档命令。
  - 导出编排：支持落成画布新 `core.image` 节点，或写回来源图片节点作为可撤销新版本；计算合成指纹用于过时判断；处理文档预览图写入（不推进单元修订号）。
  - 图像助手工具的领域入口、`run-changes` 净改动与逐项恢复计算、独立 `creative_image_jobs` 客户端任务生命周期编排（I5）。
- **后端明确不职责**：
  - 图层合成、画笔/渐变/调整渲染与缩略图绘制（全部在浏览器完成，服务端不渲染）；
  - 执行助手绘画代码（在前端隔离沙箱完成）；
  - 画布节点布局与版本写入规则（统一调用 `creativecanvas` 命令层完成，对齐 `canvas-collaboration-versioning` 的写入者归属与父组扩展规则）；
  - 分块字节的对象存储、配额计费与媒体 GC 回收（归 `creativemedia` 托管，持有关系由 A2 存活边/暂存/读 pin 联合判定）。
- **依赖方向与防循环约束**：
  - `httpapi` → `creativeagent` / `creativeimagedoc`；`creativeagent` → `creativeimagedoc` → `creativedocument` / `creativecontent` / `creativemedia` / `creativestaging` / `creativecanvas`（命令层）/ `platform/store` / `platform/realtime`。
  - `creativeimagedoc` 严禁 import `gin`，`gin.Context` 不得下穿 service/repository（ADR-003）。
  - 画布读取导出图节点的过时状态时，`creativecanvas` 通过按文档 `type_key` 注册的多类型 `ExportFreshness` 端口（由 `cmd/server` 启动时分别注册 `scene` 与 `layered_image` 实现）询问来源文档，**`creativecanvas` 严禁 import `creativeimagedoc`**。
  - 客户端任务到达终态通知助手运行时，沿用单向回调端口与 `creative_agent_tool_tasks` 终态触发器，不形成 `creativeimagedoc` ↔ `creativeagent` 循环依赖。
  - `creativeimagedoc` 与既有 `creativeimageedit`（单图节点裁切/压缩，服务端 libvips）互不依赖；前端仅在图片节点「图片编辑」菜单下并列挂接入口。
- **前端 `frontend/src/creative-image/`（新目录）**：
  - 组成：全屏暗房编辑器外壳（React，锁定主定稿布局 `01`，遵循 `DESIGN.md` v6 `.cc-workspace` token、与 `WorkspacePage.tsx` 共享右侧 `AgentPanel` 三档宽度让位机制，内置本地「性能与显存档位：自动/省内存/高性能」设置）、文档状态层（快照 + outbox + 本人撤销栈 + 同修订引用保稳 + OPFS 脏砖保护）、与 UI 解耦的原生 WebGPU WGSL 光栅引擎（硬件自适应动态显存/Worker 预算器、非阻塞视口合成金字塔与 `belowCache`、跨 mip 精准失效、选区/蒙版/GPU Compute 笔触与加深减淡/18 种调整图层）、1–8 并行 Web Worker 池（无损直通 `deflate` 分块编解码与 8K 分条导出编码）、按需加载渲染端与沙箱绘画宿主（I5）。
  - 光栅引擎不依赖 React 编辑器外壳，界面仅通过命令与只读视图状态驱动引擎，确保画布页无 UI 渲染端可独立复用。
  - 画布页默认不加载光栅引擎；仅在打开全屏图像编辑器或认领到图像客户端任务（I5）时动态加载。
- **确定性合成不变量**：视口显示、画布预览图、助手回看与最终导出走同一条浏览器端原生 WebGPU WGSL Compute 合成管线；非阻塞粗 mip 兜底、合成金字塔、`belowCache` 与动态性能档位仅加速收敛，绝不改变最终合成像素；同一快照与参数下两次导出**解码后的像素逐像素一致**，随机量（如溶解混合模式）按文档像素坐标确定性哈希，不依赖时间或帧号。

### 关键数据流
- **从画布新建或从图片节点打开**：
  1. 画布 `add_node` 在同一事务内创建 `layered_image` 文档（修订 1）与 `core.layered_image` 节点；若从 `core.image` 节点发起，同时记录来源节点与源内容修订。
  2. 编辑器解码原图（方向校正、转 8 位 sRGB），在多 Worker 池内按固定 `512` 网格切块并直通 `deflate` 无损编码、计算内容哈希，上传缺失分块后经 `POST /api/v1/creative/documents/{id}/commands` 建立带 A2 清单根、位置锁定的底层像素图层。
- **像素编辑与多标签同步**：
  1. 工具（自由变换重采样、填充/渐变、GPU Compute 内置画笔/橡皮擦/加深减淡、蒙版涂抹）仅更新脏分块并本地落盘 OPFS，同步触发脏区与受影响上级 mip/上层依赖缓存失效。
  2. 多 Worker 池后台异步无损编码脏分块并计算哈希，先上传服务端缺失的分块，再由 outbox 提交带新 A2 不可变清单根引用的文档命令产生新修订（保证文档快照远低于 `512 KiB` 上限），同事务完成每版 GC 持有交接，全程不阻塞下一笔输入。
  3. 数据库 `creative_documents` 触发器经 `api: 画布实时失效通知流`（空闲心跳静默，空载荷 `invalidate`）唤醒其他标签页；接收端依据本机已知修订，通过分页 `since_revision`、`GET /revisions/{rev}?units=...` 及清单根哈希差集增量收敛（正确处理 `removed`、`annotated`、整份恢复 `*` 与同修订引用保稳）。
- **参数编辑（图层属性、混合模式、锁定、18 种调整图层参数、蒙版参数、图层纯平移）**：outbox 直接提交轻量 JSON 命令，不上传像素分块；GPU 合成器基于 `belowCache` 无阻塞实时刷新视口。
- **预览图**：保存后空闲时渲染缩小图（长边约 2048），附带实际渲染修订/指纹经暂存上传写入文档，不推进单元修订号；服务端拒绝落后修订晚到覆盖，预览写回不循环触发新的预览生成；画布 `core.layered_image` 节点展示该预览图。
- **导出与过时检测**：
  1. 编辑器按最大 `4096×64` 条带通过同一合成管线离线渲染 8K 整图并 256 B 对齐回读，Worker 拼接编码（PNG / 显式铺底 JPEG / 魔数核验 WebP），经全链路推广后的图像大导出暂存通道上传（覆盖 capabilities、创建、worker 校验、带作用域暂存锁与采用，`320 MiB` 上限；超限或编码器 OOM 时销毁临时资源、保留修订与脏块并提供降分辨率/JPEG/WebP 重试）。
  2. 导出接口经 `creativecanvas` 命令层在文档节点旁新建 `core.image` 节点，或基于冻结来源版本向来源 `core.image` 节点追加可撤销新版本（写回成功后更新本页基线以支持连续写回），并写入推广后的 `based_on`（指纹按实际渲染修订计算）。
  3. 读取画布时，`creativecanvas` 经多类型 `ExportFreshness` 端口比对当前文档合成指纹计算 `current` / `stale` / `unavailable`。
- **AI Native 助手协同（I5）**：
  1. 读取与轻量参数编辑（图层属性/结构、蒙版参数、18 种调整图层、图层纯平移）在派发事务内复核 `data: 账号外发同意` 与读取基线，直接走 `creativeimagedoc` 领域入口。
  2. 需要像素合成、重采样或执行绘画代码的操作（`edit_image_doc` 的像素分支、`paint_image`、`transform_image_layer`[缩放/旋转]、`inspect_image`、`export_image`）经独立 `creative_image_jobs` 与 `creative_agent_tool_tasks` 派发至渲染端（与场景共用前端单调度循环按类型动态加载光栅引擎；打开的编辑器优先，否则画布页按需加载）；绘画代码在隔离沙箱经独立 `paint` 协议产出结构化绘制指令，经宿主专用 schema 校验后由画笔引擎渲染并保留代码/参数/`initial_params` 供重画；缩放旋转沿用 I1 原始清单及可逆采样，完成事务校验画布、属性、蒙版依赖与 `layer:<id>:pixels` 单元版本防止覆盖并发手绘笔触。
  3. 终态结果原子回写并驱动前台同事务续跑或后台完成通知；摄影师通过扩展后的 `GET /api/v1/creative/documents/{id}/run-changes` 查看本轮改动清单并执行逐项恢复、同视口「对比改前」或整轮撤回。

## 视频生成与多供应商路由

### 职责与边界
- 视频生成沿用既有图像生成底座（`llmgateway` 策略引擎 + `llm_generation_routes` 故障切换路由 + `creativegeneration` 共享编排 + `creativemedia` 校验入库 + `creativecanvas` 版本发布），不新增独立任务表、数据库迁移或公开 OpenAPI 破坏性字段。
- `backend/internal/platform/llmgateway`：
  - 统一生成部署策略绑定 `GenerationPolicy`（保留 `ImagePolicy` 兼容别名），支持单一逻辑模型 `minimax-h3` 下三模式互斥（以参数 `generation_mode = "reference" | "frames"` 区分全能参考与首尾帧，全能参考内部再按媒体参考数自动路由文生 vs 多模态）。
  - `RunningHubVideos`（`runninghub-videos-1`）负责 RunningHub 视频标准模型 API 翻译（`minimax/hailuo-h3/text-to-video`、`multimodal-to-video`、`image-to-video`）、不扩长的线协议参考编号对齐与 `/openapi/v2/query` 观察；声明 `ProvidesUsageEvidence() = false`（不接入供应商计费，实际预留语义由冻结策略的 `Billing` 决定）。
  - 参考外发守住可验收不变量：上传前全量核对参考元数据/格式/大小，逐文件流式核对冻结 SHA-256 与字节数后再以精确 `Content-Length` 有界并发（≤3 路）保序上传并及时关闭源流与临时资源，提交前保留 ≥15 秒余量；区分永久本地拒绝（含 `creativemedia/generation_reference.go` 边界翻译的撤权/缺失/大小不符）与瞬时未派发，HTTP 5xx 与矛盾携带 `taskId` 等不确定提交错误一律判 `ErrProtocol` 绝不重试。
  - `GenerationRuntime.advanceGeneration` 对 `submit` 阶段以业务截止时间钳位调用上下文，并为视频提交提供独立的调用时限（3 分钟）与租约（4 分钟），仍严格短于 Worker 步长租约（5 分钟）。
  - `RunningHubResultHosts()` 作为 RunningHub 结果取件精确 HTTPS 主机白名单的单一真源（`RunningHubImageHosts()` 委托复用），与上传回传域名隔离，禁止通配符与重定向。
- `backend/internal/creativegeneration`：
  - 图像与视频共用同一套策略注册、跨候选跨模式参数聚合（含按策略自动推导参数 `Modes`）与路由准备内核；注册期按部署 ID 去重，候选循环外仅读取一次画布草稿、参考与事实；仅在首个通过可用性检查的候选上冻结统一参数，并对后续备选过滤不满足路由一致性与预留上界的候选（不毒化主候选）。
  - `Compose` 以 `mergePoliciesByPriority` 按配置的供应商优先级顺序合并同名逻辑模型候选（接入新视频供应商时须配齐策略、适配器、取件 fetcher、凭证与计费声明）；配齐凭证时始终装配恢复用视频适配器与 fetcher，仅在核验 `creativemedia` 具备 `video/mp4` 校验能力（`ffprobe` 可用）后才向目录暴露视频模型；API（`cmd/server`）与 Worker（`cmd/creative-worker`）共用同一装配入口。
  - `Product.request` 先查幂等回执再按目标节点草稿的 `model_key` 精确 `Ensure` 对应模型部署，避免无关模型登记影响既有生图与幂等重放。
- `backend/internal/creativecanvas` 与前端 `frontend/src/creative-canvas/editor`：
  - `core.video` 节点继续复用既有草稿提示词、连线端口（`output` / `reference`）、版本管理、发布规则（`applied` / 固定主版本 / `conflicted` / `discarded` / `expired`）与视频播放器；`creativecanvas` 保持供应商无关，不修改扁平附件提示词契约。
  - `core.character` 节点开放连接到 `core.video` 的 `reference` 端口，沿用 `patterns: 角色卡展开为生成参考` 的统一展开、提示词追加、超限诊断与版本溯源/GC 持有规则。
  - 前端生成面板采用 TapNow 范式：`GenerationParameters` 顶部提供 `generation_mode` 分段 Tab（由目录 `modes` 自动显隐参数，切换保留公共参数），连续 `duration` 以滑块呈现，仅图片 `auto` 比例禁用 `resolution`，视频 `adaptive` 保持 `resolution` 可选；参考区在首尾帧模式下提供首帧/尾帧视觉槽位（传完首帧出可选尾帧），在全能参考模式下提供 `+`/`×` 三选一浮层（从画布添加、从本机上传自动建节点连线、从资产库选择）。
- 不职责：不新增画布 `first_frame` / `last_frame` 连线端口角色；不接入 RunningHub 供应商费用核算；不在服务端为助手 `read_asset` 做视频抽帧；不改变外部 MCP `get_capabilities` 只读投影结构。
- 依赖方向（无循环依赖）：`httpapi` / `creativeagent` → `creativegeneration` → `creativecanvas` / `creativemedia` / `platform/llmgateway`；`creativecanvas` 仍禁止导入 `creativemedia` 或 `llmgateway`；`creativemcp` 经 `creativeagent.ExternalTools` 自动暴露模型摘要，不硬编码模型清单。

### 关键数据流
- 目录发现：前端经 `GET /api/v1/creative/generation/catalog`（按账号能力过滤）、内置助手经 `set_node_prompt`（含完整选项、默认值与模式描述）、外部助手经 `get_capabilities`（部署级模型键、显示名、节点类型与参数键摘要）发现视频模型。
- 受理与路由冻结：提交 `POST /api/v1/creative/canvases/{id}/executions` → `Product.request` 按目标草稿 `model_key` 精确登记部署 → 共享路由准备核读取一次 `creativecanvas.GenerationDraftInTx`（含角色卡展开与提示词编译）、媒体参考与事实 → 按供应商优先级筛选兼容且可用候选，冻结统一参数与有序 `GenerationRouteCandidate` → `AdmitGenerationInTx` 与 `PrepareRouteInTx` 同事务落库并入队。
- 执行、故障切换与入库：`creative-worker` 推进 `AdvanceGeneration` → `RunningHubVideos.Submit` 预检并逐文件流式验真并发上传参考素材、对齐提示词编号后提交对应 H3 端点 → 轮询 `/openapi/v2/query`（明确未受理拒收或已知任务终态可恢复失败由 `llm_generation_routes` 自动重试或切往下一优先级供应商，共享约 25 分钟截止；无 `taskId` 的不确定错误停在待核实不重发）→ `SUCCESS` 后由受控 `GenerationHTTPFetcher(RunningHubResultHosts())` 流式下载并经 `creativemedia.Verifier`（`mimetype` + `ffprobe` 校验标准 MP4、`h264/hevc/av1 + aac/mp3` 及 10 分钟平台上限）入库 → `PublishGenerationExecution` 按发布资格登记节点新版本，符合条件时切换主版本并按视频真实宽高 `fitMediaSize`。

### 长期约束
- 无论当前接入 1 家还是多家视频供应商，视频模型生成一律走 `llm_generation_routes` 冻结路由，保持同候选可恢复重试、多供应商按优先级故障切换与单次发布的语义不变。
- 参考字节在外发前必须逐文件完成冻结 SHA-256 与字节数核对；被篡改或未授权文件绝不外发，严禁把签名 URL、提示词或凭证写入日志。

## 精细笔触的执行边界

沿用「图像文档模块」的依赖方向和通用文档事务。设备事件、助手编辑和隔离程序各自解析输入，共用浏览器上的笔触求值与基础图像处理。手绘工具和助手运行的选层、笔刷、选区、颜色与视口独立。程序只能产生有界绘制指令，不能读图、发网络请求、取凭据、指定资源根或绕过宿主写入。

文档服务决定可读内容、写入计划、历史和最终采用。助手编排只使用实际取得的上下文和已确认回执。题材、笔路、是否分层、遮挡处理和审美判断由创作者与助手决定。仅凭视觉关联不建立文档依赖。手绘或静态加工交付像素。只有满足「版本化的绘画来源」的程序输出才承诺参数重画。
