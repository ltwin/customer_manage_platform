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
