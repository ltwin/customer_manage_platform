<!-- 已批准的目标契约，不代表项目当前已实现。子项通过 epic bind --deliver 引用，不复制正文。 -->

## architecture: ADD 外部助手接入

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

## glossary: ADD 外部助手

- 定义：在创意空间以外运行、经 MCP 调用创意空间工具的 AI 助手；首批宿主为 ChatGPT、Codex CLI、Claude Code、Claude 桌面端（含网页）。
- 不是：内置创意助手（界面上的「助手」）；不是摄影师本人。
- 边界场景：创作者在 Claude Code 里让它给画布加节点，是外部助手的写入；在创意空间助手面板里提同样的要求，是助手的写入。
- 拼写：代码 `external_agent`；界面显示宿主名「Claude」「Claude Code」「Codex」「ChatGPT」，泛称「外部助手」。

## glossary: ADD 外部助手连接

- 定义：账号对某个外部助手客户端的一次 OAuth 授权，是外部助手在平台上的身份；署名、任务归属、断开都以它为单位。
- 不是：一次对话或一次工具调用；不是 OAuth 客户端（同一个客户端被两个账号授权，是两个连接）。
- 边界场景：同一账号在两台电脑上各授权一次 Claude Code，是两个连接，可以分别断开。
- 拼写：代码 `external_connection_id`，ID 前缀 `cxcon_`；界面「外部助手连接」。

## data: ADD 外部助手连接与 OAuth

### 用途与存储角色
- **用途**：外部助手的授权与身份：连接、OAuth 客户端、授权码、refresh token。
- **存储**：PostgreSQL，新表 `external_agent_connections`、`oauth_clients`、`oauth_authorization_codes`、`oauth_refresh_tokens`。
- **角色**：连接是权威主数据；客户端、授权码、refresh token 是授权服务器内部数据。
- **所有权**：只有 `platform/oauth` 读写。业务模块只拿到连接 ID 和展示名（经助手主体传入），不读这些表。

### 结构与身份

`external_agent_connections`：

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `id` | text | 是 | `cxcon_<uuid>`，主键 |
| `account_id` | text | 是 | 账号隔离；外键到账号 |
| `client_id` | text | 是 | OAuth 客户端标识：CIMD 时是元数据 URL，DCR 时是 `oclient_<uuid>` |
| `client_name` | text ≤ 100 | 是 | 授权时客户端声明的名称，原样保存，用于确认页和审计 |
| `host_kind` | text | 是 | `claude`（claude.ai 连接器，含共用它的 Claude Code）/ `claude_code`（本机添加的 Claude Code）/ `codex` / `chatgpt` / `other`（CHECK）；授权时按客户端元数据（客户端名、回调地址主机、CIMD 地址）识别，识别规则在 C1 实测后固定 |
| `display_name` | text ≤ 100 | 是 | 界面署名：「Claude」「Claude Code」「Codex」「ChatGPT」，`other` 取 `client_name` |
| `scopes` | text[] | 是 | 当前只有 `{creative}` |
| `created_at` | timestamptz | 是 | 授权时间 |
| `last_used_at` | timestamptz | 否 | 最近一次工具调用；每分钟最多更新一次 |
| `revoked_at` | timestamptz | 否 | null 表示有效 |
| `revoked_reason` | text | 否 | `user`（摄影师在接入页断开）/ `refresh_replay`（检测到已轮换的 refresh token 被重放）/ `account_disabled`（CHECK）；`revoked_at` 非空时必填 |

索引：`(account_id, revoked_at, last_used_at DESC)`。

`oauth_clients`：

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `client_id` | text | 是 | 主键 |
| `registration` | text | 是 | `cimd` / `dcr`（CHECK） |
| `client_name` | text ≤ 100 | 是 | — |
| `redirect_uris` | text[] | 是 | 1–5 个；每个都是回环地址（`http://127.0.0.1:*`、`http://localhost:*`，命令行宿主）或 https（网页端宿主的服务端回调，例如 claude.ai、ChatGPT） |
| `token_endpoint_auth_method` | text | 是 | `none`（公共客户端）/ `client_secret_post` / `client_secret_basic`（机密客户端，网页端宿主）（CHECK）；CIMD 客户端只能是 `none` |
| `client_secret_hash` | text | 机密客户端时 | 注册时签发的密钥的 SHA-256；明文只在注册响应里返回一次 |
| `metadata` | jsonb | 是 | 注册时或 CIMD 拉取到的原始元数据（≤ 5 KB） |
| `fetched_at` | timestamptz | CIMD 时 | 上次拉取时间；超过缓存期（≤ 24 小时）再用时重新拉取 |
| `created_at` | timestamptz | 是 | — |

客户端不属于任何账号：同一个客户端（例如 claude.ai 的连接器）可被多个账号授权。DCR 客户端 90 天没有被任何连接使用时由维护任务删除。

`oauth_authorization_codes`：主键 `code_hash`（SHA-256），列 `client_id`、`account_id`、`connection_id`、`redirect_uri`、`code_challenge`（S256）、`resource`、`expires_at`（签发后 60 秒）、`used_at`。只能用一次；第二次使用时断开对应连接。过期一天后删除。

`oauth_refresh_tokens`：主键 `token_hash`（SHA-256），列 `connection_id`、`account_id`、`state`（`current` / `rotated` / `revoked`，CHECK）、`created_at`、`last_used_at`、`absolute_expires_at`（连接内第一张 refresh token 签发后 90 天）。每个连接同时最多一行 `current`（部分唯一索引）。空闲超过 30 天视为失效。

### 访问模式与保证
- **授权确认**：同一事务建连接、写授权码。同一账号对同一 `client_id` 再次授权时新建一个连接，不复用旧连接（旧连接保持原状，摄影师可以在接入页断开）。
- **换令牌**：锁授权码行 → 校验未用、未过期、`redirect_uri`、PKCE、`resource` → 标记已用 → 写第一张 refresh token。
- **refresh**：锁 refresh 行 → `current` 则改为 `rotated` 并写新的 `current`；`rotated` 则断开连接（`refresh_replay`）、把该连接所有行改为 `revoked`。
- **每次 MCP 请求**：按 `id` 读连接，`revoked_at` 为 null 才放行。
- **断开**：同一事务写 `revoked_at`、作废 refresh 链，并通过 `creativescene` 的端口取消该连接非终态的场景客户端任务（C3 起）；提交后发账号失效通知。
- **保证方**：
  - 由数据库保证：主键唯一、CHECK、每连接一行 `current`。
  - 由应用保证：授权码一次性、PKCE 与 `resource` 校验、断开的级联。

### 生命周期与演进
- 连接永不物理删除。业务表用它的 ID 做署名，已断开的连接仍是署名来源。
- 账号停用时，维护任务断开它的全部连接（`account_disabled`）。
- 以后做细粒度授权时扩展 `scopes`，存量连接保持 `{creative}`。

## data: MODIFY 通用文档

### 用途与存储角色
- **用途**：画布文档的头、修订历史、引用登记和工作会话指针。类型载荷存放在内容修订里（`creative_content_revisions`），不在这些表中。
- **存储**：PostgreSQL。扩展 `creative_documents`，新增 `creative_document_revisions`、`creative_document_content_refs`、`creative_document_conversations`，迁移 `0072_creative_document_foundation`（合入 develop 时与 `0069`–`0071` 的生成路由迁移撞号，改号为 0072）。
- **角色**：
  - 文档行：权威主数据（当前修订、标题、单元修订号、回收站状态）。
  - 修订表：历史的唯一顺序来源。
  - 引用表：GC 持有登记。
  - 会话表：指针，不参与版本。
- **所有权**：只有 `creativedocument` 写入；`creativereference` 只读修订表和引用表来判定持有。

### 结构与身份

`creative_documents`（扩展，原有列不变）：

| 列 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `created_at` / `updated_at` | timestamptz | 是 | `clock_timestamp()`；每次写命令、进出回收站都更新 `updated_at` |
| `trashed_at` | timestamptz | 否 | null 表示不在回收站 |
| `unit_revs` | jsonb | 是 | 对象，键为单元名，值为正整数修订号；必须含 `meta`；键 ≤ 4096；CHECK `jsonb_typeof='object'` |

索引：`(account_id, type_key, updated_at DESC, id DESC)`、`(account_id, updated_at DESC, id DESC)`。

`creative_document_revisions`：

| 列 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `account_id`, `document_id`, `revision` | text, text, bigint > 0 | 是 | 主键 `(account_id, document_id, revision)` |
| `content_revision_id` | text | 是 | 该修订的快照；GC 持有方 |
| `title` | text ≤ 200 | 是 | 该修订时的标题，供整份恢复 |
| `actor_kind` | text | 是 | `photographer` / `agent` / `external_agent` / `system`（CHECK）；`external_agent` 为外部助手（epic `creative-mcp-server`） |
| `run_id` | text | 否 | `actor_kind = 'agent'` 时必填，其他写入者为 null（CHECK） |
| `external_connection_id` | text | 否 | `actor_kind = 'external_agent'` 时必填，其他写入者为 null（CHECK）；外部助手连接 ID（`data: 外部助手连接与 OAuth`），不建外键 |
| `restored_from` | bigint | 否 | 由恢复产生时为来源修订号 |
| `changed_units` | text[] | 是 | 本修订推进了修订号的单元；整份恢复记为 `{'*'}`；新建记为 `{'*'}` |
| `annotated_units` | text[] | 是 | 本修订只做标注、未推进修订号的单元（如确认），缺省 `{}` |
| `removed_units` | text[] | 是 | 本修订删除的单元，缺省 `{}`；整份恢复记为空，由 `changed_units = {'*'}` 表示全部重置（实施审计补充） |
| `unit_revs` | jsonb | 是 | 本修订写入**之后**的完整单元修订号映射（与当时的文档头一致）；供旧版本读取、恢复钩子判断「当时是否已确认」等使用 |
| `created_at` | timestamptz | 是 | — |

索引：`(account_id, document_id, run_id, revision DESC)`；`(account_id, document_id, external_connection_id, revision DESC)`（外部助手「自上次写入后的变化」与按连接过滤历史）；`(account_id, content_revision_id)`（GC 按快照判定持有时用）。

`creative_document_content_refs`：主键 `(account_id, document_id, revision, content_revision_id)`，索引 `(account_id, content_revision_id)`。每个修订登记一次它快照引用的全部内容修订。

`creative_document_conversations`：主键 `(account_id, document_id, canvas_id)`，列 `conversation_id text not null`、`updated_at`。

### 访问模式与保证
- **写命令**：锁文档行 → 版本检查 → 写内容修订、修订行、引用行 → 更新文档头，在一个事务里完成（design「一次命令的处理顺序」）。
- **读当前**：按 ID 读文档行和当前快照。
- **列表**：按 `(updated_at, id)` 倒序加过滤。
- **历史**：按 `revision` 倒序，可按 `run_id` 或 `external_connection_id` 过滤。
- **保证方**：
  - 由数据库保证：修订号主键唯一、写入者 CHECK、`agent` 必带 `run_id`、`external_agent` 必带 `external_connection_id`、`unit_revs` 为对象。
  - 由应用保证：每个修订行的 `unit_revs` 等于该修订提交时文档头的 `unit_revs`。
  - 由应用保证：修订号连续递增、单元修订号规则（D-I2）、回收站只读、文档行和最新修订行一致（D-I1）。

### 生命周期与演进
- **回填**：迁移为每份存量文档补一行修订（`actor_kind='system'`，`changed_units='{*}'`，标题和快照取当前值），并把文档头与这一行的 `unit_revs` 设为 `{"meta": revision}`。`internal.document` 再补 `body`，与 `meta` 相同。
- **彻底删除**：删除会话指针、引用行、修订行和文档行。快照内容修订（`text`、`plan`、`scene` 等非媒体类型）不在现有媒体 GC 的回收范围内（`backend/internal/creativemedia/gc.go` 的 `unheldMediaRevision` 只处理 `image` / `video` / `audio`），首版保留为无入口数据，**不承诺物理回收**。被快照引用的媒体在失去全部持有方后，照常由媒体 GC 回收。
- **回滚**：存在 `system` 以外写入者的修订行，或存在 `trashed_at` 时拒绝回滚，前向修复。
- **外部助手扩展**（epic `creative-mcp-server` C2）：迁移只放宽 `actor_kind` 的 CHECK、新增可空列和索引，存量行不变；回滚时存在 `external_agent` 修订行则拒绝回滚，前向修复。
- **GC**：`LiveOwnerCondition` 增加修订表的 `content_revision_id` 和引用表两行，只扩大持有范围。


## data: MODIFY 场景客户端任务

### 用途与存储角色
- **用途**：服务端派给创意空间页面（渲染端）执行的工作（烘焙模型、摆姿求解、回看截图、导出），以及它的认领、租约、结果和来源助手运行或外部助手连接。
- **存储**　沿用 PostgreSQL 表 `creative_scene_jobs`，C2 增加外部连接归属，保留任务与运行的既有约束语义。
- **角色**：权威主数据（任务状态）。产物本身在暂存上传或内容里，不在本表。
- **所有权**：`creativescene` 创建、过期、取消；渲染端经认领、续租、完成接口推进；`creativeagent` 经 `creativescene` 的终态端口读取任务结果，并前台在终态时继续运行，后台按「助手耗时工具任务与完成通知」发布结果；外部助手连接的任务不挂运行，完成后只落结果并由 `wait_tasks` 读取。

### 结构与身份

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `id` | text | 是 | `csjob_<uuid>`，主键 |
| `account_id` | text | 是 | 账号隔离 |
| `document_id` | text | 是 | 目标场景 |
| `kind` | text | 是 | `bake_model` / `render_view` / `export_shots` / `solve_pose`（CHECK） |
| `request` | jsonb | 是 | 按 kind 定义，见下 |
| `state` | text | 是 | `queued`/`claimed`/`succeeded`/`failed`/`expired`/`cancelled`（CHECK） |
| `attempt` | integer | 是 | 从 0 开始，每次租约过期回到 queued 时加 1；达到 3 时不再回队，直接转 `failed`（`host_error`） |
| `claim_token` | text | 认领时 | 随机令牌，过期或终态时清空 |
| `editor_session_id` | text | 认领时 | 认领者标签页 |
| `lease_until` | timestamptz | 认领时 | 租约到期时间 |
| `deadline` | timestamptz | 是 | 创建时间 + 30 分钟 |
| `run_id` / `tool_call_id` | text | 助手或外部助手创建时 | 内置助手创建时为关联运行与工具调用；外部助手创建时 `run_id` 为 null、`tool_call_id` 为 MCP 调用 ID；摄影师发起的导出三者（含 `external_connection_id`）全为 null |
| `external_connection_id` | text | 外部助手创建时 | 外部助手连接 ID（`data: 外部助手连接与 OAuth`）；与 `run_id` 最多一个非空，且 `(run_id IS NOT NULL OR external_connection_id IS NOT NULL) = (tool_call_id IS NOT NULL)`（CHECK）；不建外键 |
| `result` | jsonb | 终态时 | 见下 |
| `created_at` / `updated_at` | timestamptz | 是 | — |

`request`：
- `bake_model`：`{code, params, lib_version, name_hint, target, expected}`。
  - `target` 为 `{op:"add", object:{…}}`（新物件的名称、变换、父级等，字段同 `add_objects` 的条目，不含 `model`），或 `{op:"replace", object_id, scope:"this"|"all_instances", object_ids}`；`all_instances` 时 `object_ids` 是建任务时共用同一模型修订的全部实例，此后不再展开。
  - `expected`：建任务时冻结的替换目标内容单元版本（`{"object:<id>:content": rev}`）；`add` 为空对象，完成时按当时的 `objects` 版本写入。
- `solve_pose` 冻结目标场景、角色、版本、求解输入与已解析的个人姿态，沿用 `api: 助手角色摆姿工具` 的客户端任务约定。只有主动声明支持该种类的页面能认领。页面收到的是已核准的求解输入，不能替代服务端决定写入者。
- `render_view`：四选一（`marker_id`、`camera_object_id`、`viewpoint`、`preset`），加上 `frame`（可选整数 `0…100000`，默认 `0`；与 `marker_id` 互斥时以分镜帧为准）与 `mode`（`clay` 或 `lit`，缺省 `clay`）：
  - `{marker_id}`：按分镜当前帧与绑定摄像机渲染；
  - `{camera_object_id, frame?}`：按场景里的摄像机在 `frame` 帧渲染，画幅取摄像机的比例；
  - `{viewpoint:{position, target, focal_mm}, frame?}`：临时视点，4:3；
  - `{preset:"overview"|"top"|"front"|"side", frame?}`：按全部可见物件的包围盒自动取景，4:3（总览为斜上方 3/4 视角）。
  - `depth_of_field`（可选，默认 `false`）：`true` 时按这台摄像机的光圈和对焦渲染虚化，画面与白模导出同一套渲染（含 AO），长边仍为 1024。只能与 `camera_object_id` 或 `marker_id` 一起用，并且建任务时这台摄像机在目标帧求值后的 `depth_of_field` 必须为 `true`，否则工具直接返回错误、不建任务；渲染时按当时快照里的光圈和对焦，不再检查开关。缺省时全清晰。
- `export_shots`：`{marker_ids?, camera_object_ids?, frame?, passes, canvas_id, scene_node_id, transparent_background?}`。
  - `marker_ids` 与 `camera_object_ids` 二选一：传 `marker_ids` 时按各分镜帧号与绑定机位导出（不可带 `frame`）；传 `camera_object_ids` 时按 `frame`（可选整数 `0…100000`，省略缺省 `0`）求值导出（即使场景存在分镜亦可按摄像机 + 帧号导出）；两者皆省略时，场景有分镜则导出全部分镜，无分镜则导出全部摄像机（第 `frame` 帧）。`passes`：`clay` / `line` / `lit` 的子集，不重复。图片总数 ≤ 48（`api: 导出分镜` 的上限）。
  - `canvas_id`、`scene_node_id`：内置运行取运行所在画布，外部助手取工具参数 `canvas_id`，以及该画布上这个场景的节点（有多个时取最早创建的）；建任务时确定，场景不在该画布上时不建任务。
  - `transparent_background`（可选布尔值）：助手或外部助手调用 `export_shots` 显式指定本次导出的 `clay`、`lit` 是否使用透明背景（`line` 恒为白底），直接覆盖执行时场景快照的 `render.transparent_background` 而不改写场景文档，也不受其他标签页切换场景开关的影响；省略时渲染端按执行时刻场景快照的 `render.transparent_background` 出图。服务端在完成事务里以实际渲染修订和任务覆盖值核对渲染端回报的 `effective_transparent_background`。校验通过后，显式覆盖值原样写入导出节点的 `based_on.transparent_background`（见 `api: 完成场景客户端任务`、`data: 导出图来源`）。
  - 渲染端出图上传后，把图片清单随完成任务提交（`api: 完成场景客户端任务` 的 `export`），节点在完成事务里创建。任务没有成功，画布上就没有节点；同一任务最多一组节点。

`result`：
- 成功：`bake_model` 为 `{content_id, content_revision_id, object_ids, revision}`；`render_view` 为 `{image_upload_id, content_revision_id, scene_revision, render_capability?}`（暂存截图、实际渲染场景修订及可选的本次执行端渲染能力 `CreativeSceneRenderCapability`）；`export_shots` 为 `{change_id, scene_revision, nodes:[{marker_id, camera_object_id, pass, node_id, content_revision_id, lens}], render_capability?}`（`lens` 见 `data: 导出图来源`，修订 v9；`render_capability` 为可选的本次导出执行端渲染能力）。`solve_pose` 依 `api: 助手角色摆姿工具` 返回应用骨骼、锚点、残差与改动结果，空补丁为 `unchanged:true`。
- 失败：`{code, message}`。`code` 取完成接口的错误码，或服务端写入的 `conflict`（场景单元冲突）、`invalid_result`（结果不合规，例如 manifest 与 GLB 不符、物件超出上限、父级不存在；导出无法放置，例如画布已归档、场景节点已不在画布）、`host_error`（第 3 次租约过期）、`expired`、`cancelled`。`conflict` 时另带 `conflicts`（单元、预期与当前版本、改动者）和 `bake`（`{glb_upload_id, thumbnail_upload_id, module, manifest}`），助手或外部助手重试时复用这份烘焙产物，不重新编译。 姿态求解的 `solve_error` 与结构化冲突保留原义。

索引：`(account_id, external_connection_id, state)`（部分索引，`external_connection_id IS NOT NULL`），用于断开连接时取消它的任务和 `wait_tasks` 校验归属；`(account_id, external_connection_id, tool_call_id)`（部分唯一索引，`external_connection_id IS NOT NULL`）；`(account_id, state, created_at)`，用于账号级认领；`(account_id, document_id, state, created_at)`，用于按场景认领；`(state, deadline)`，用于过期扫描；`(run_id)`，用于取消运行时找到它的任务。

### 访问模式与保证
- **认领**：取最早的 `queued` 任务（指定场景时只在该场景内），用 `FOR UPDATE SKIP LOCKED` 改为 `claimed`，写入令牌、会话和租约。由数据库行锁保证同一任务只被一个会话认领（I5）。没有任务时只走索引、不加锁，渲染端在每次失效通知时都会调用。 认领前按 `kinds` 过滤。旧页面省略或传空只认领原三类。CPU 求解可独立认领。
- **租约回收**：worker 周期扫描（复用 creative-worker 的维护循环），把 `claimed` 且租约已过期的任务改回 `queued`，`attempt` 加 1，清空令牌；`attempt` 达到 3 时改为 `failed`（`host_error`）。把超过 `deadline` 的非终态任务改为 `expired`。运行任务终态进入关联任务收尾，前台继续运行，后台生成完成通知；外部助手任务没有关联运行，直接写终态供 `wait_tasks` 读取。
- **完成**：
  - 内置运行的前台任务：按既有能力、运行期限、Skill 与外发同意复查，验证令牌和租约，落产物并写终态；运行侧在同一事务里写耗时工具任务终态并续跑，不经收尾器。前台复查不通过时按原规则结束运行并取消任务。
  - 内置运行的后台任务：按受理时的账号、对话、目标和任务自身期限复查，仍检查创意能力、租约、令牌和领域写入条件，来源运行作为溯源；写回场景不是外发，不复核外发同意。后台准入拒绝时记录可解释的任务终态。后台任务的终态由源表触发器标记收尾，收尾器写完成通知。无耗时工具任务关联的存量场景任务沿用原终态端口。
  - 外部助手任务（`external_connection_id` 非空）：经外部任务准入端口复查连接仍有效（`FOR SHARE` 锁连接行）、账号有 `agent_start`（`render_view` 为 `creative_read`；`export_shots` 另复核目标画布未归档）→ 校验令牌与租约 → 落产物（写入者为 `external_agent` 与该连接 ID）→ 改终态，同一事务提交；不唤醒任何运行、不写 `creative_agent_tool_tasks`，结果由外部助手经 `wait_tasks` 读取。连接已断开或失去能力时任务不落产物，记为取消/拒绝。
- **取消**：运行停止或终止时，同事务把属于前台的非终态场景任务改为 `cancelled` 并清空令牌；后台场景任务由对应后台句柄控制取消，和渲染端完成争同一源任务锁。外部助手连接被断开时，在断开的同一事务里经 `creativescene` 的端口把该连接的非终态任务改为 `cancelled`。
- **等待页面**：任务处于 `queued` 且创建超过 15 秒时，`wait_tasks` 对外显示为 `waiting_for_page`。这是读取时的派生状态，不写入 `state`。
- **通知**：表上安装提交后通知触发器，走账号级失效通道（`notify_creative_canvas_changed('account')`）。只在新建、回到 `queued` 和进入终态时通知（触发器 `WHEN` 条件），认领、续租和删除不通知。

### 生命周期与演进
- 外部助手扩展（epic `creative-mcp-server` C2）：新增可空列、调整 CHECK 与新增部分索引，存量行不变；`request` / `result` 的外形不变，`export_shots` 的 `canvas_id` 由工具参数给出而不是运行所在画布。
- 终态任务保留 30 天后由维护任务删除；只删任务行，不影响产物。
- 任务类型沿用场景项目当前四类约束。旧 `render_view` 任务无模式时按 `clay` 处理。`request` 及 `result` 使用对应任务类型的实际结构。新增类型先升级存储约束与认领能力，不能让旧页面误领。
- 对外部任务保留 `0088` 的四类 CHECK 和 `0089` 的终态触发条件。触发器不得为外部任务制造内置唤醒。历史 `run_id` 与摄影师任务保持原值。

## data: ADD 外部助手工具调用与导图任务

本节为 C2 的追加规则。C1 归档快照中「C3 起」的场景取消提前到 C2，覆盖所有撤销路径与所有未终态场景、导图任务。已交付的 OAuth、端点与只读条目仍按 C1 原始映射保留。C2 的工具集合和工具级重试规则以本次新增条目为准。

- 连接记录增加 `grant_version`（smallint，非空，1 或 2，历史与缺省为 1）。版本 1 只能使用 C1 原六项。版本 2 由授权服务在展示完整告知并确认后随新连接写入。版本由签名请求绑定，旧请求不得自动升级。刷新令牌只延长原授权，不能改变版本。仍用单一 `creative` scope，版本不改变账号边界。
- 场景任务复用 `creative_scene_jobs` 的外部调用唯一键。`tool_call_id` 从连接、工具名、`request_id` 稳定派生，另存规范化参数摘要 `external_arguments_hash`（仅外部任务必填），重放比较原始意图，不对服务器随后解析的场景状态重新求摘要。外部场景任务和去重信息随既有终态任务保留 30 天，产物按原可见性和持有规则回读。失效的图片不重渲染。

### 用途与存储角色

外部连接没有内置步骤日志。正式生成用持久映射识别同一次付费请求，导图用同一记录保存跨请求下载进度和重放信息。场景与生成的终态仍由各自领域持有。资产库使用既有阶段日志。连接归属由服务端写入，任何客户端都不能指定账号或发起连接。

### 结构与身份

| 存储 | 字段与约束 | 所有者及访问 |
|---|---|---|
| `creative_external_calls` | `account_id`、`external_connection_id`、`tool_name`（`generate_node` 或 `import_web_images`）、`request_id`（UUID）联合唯一。`call_id` 为服务端 UUID，另有规范化参数摘要 `arguments_hash`、`task_id`、创建与保留时间，均非空。`(account_id,task_id)` 唯一 | `creativeagent` 维护。按账号、连接、工具、请求键认领或复用。正式生成映射和执行同事务提交，查结果还要核对执行来源。预检不写 |
| 上表仅导图使用的列 | `state`、`deadline`、`input`、`progress` 必填，`lease_token`、`lease_until` 仅执行中成对存在，`result` 仅终态必填。生成行这些列为空。`progress` 包含每项状态、已尝试时间、保留名额和已准备对象引用，不存图片字节 | `queued → running → succeeded / failed / cancelled / expired`。按 `(state,lease_until,deadline)` 部分索引认领或回收。`task_id=cwimp_<uuid>`。每个连接取消时按账号、连接和状态查找 |
| `creative_agent_library_calls` | `run_id` 与 `conversation_id` 同空或同非空，前者为空时且仅此时 `external_connection_id` 非空。保留 `tool_step_id` 必填与账号内唯一约束，外部使用 `external/<连接>/<调用>` | 原会话外键保留，按 `(account_id,external_connection_id,id)` 查阶段和结果。外部调用按创建时间收尾，按 `retained_until` 回收 |

### 一致性与恢复

- 请求键相同而规范参数不同，拒绝为 `request_conflict`。重放先复核连接和权限。已存在映射时返回原句柄或原结果，不重建已删除的节点。新的生成意图必须用新键。
- 导图任务在锁账号的短事务内按过去 10 分钟的实际尝试、成功与在途预留核算上限。用 `(account_id,created_at)` 索引取窗口及仍活跃的记录。下载在事务外执行，尝试先记账，完成时将实际成功数替换保留名额。任务执行期限 5 分钟，计量按事件实际时间纳入，扫描起点向前多取一个任务期限。租约过期后按进度接管，旧令牌不得提交。
- 同批成功项落图、权威回执与成功终态原子提交。全失败不建分组。连接撤销与提交互斥，取消未终态导图并释放预留。事务外暂存物由失败清理及过期扫描兜底。已受理生成的结算和发布无需连接继续在线。

### 生命周期与演进

首次启用前增加表与检查约束。历史资产库行无外部来源，无需生成连接。导图原始地址仅为取图所需，终态清空下载输入，保留净化后的来源和结果，不留请求头与密钥。导图结果和去重记录至少保留终态后 24 小时。生成映射至少保留至执行终态后 24 小时且不早于领域回执失效，处理中不可清理。超过保证窗口先查画布，不盲重试。撤销不物理删除署名。存在外部归属或在途任务时禁止有损降级。

## api: ADD OAuth 授权服务器

### 用途与调用
- **用途**：让外部助手按 MCP 授权规范取得、续期访问令牌。成功的标志是宿主拿到受众为 `<PUBLIC_BASE_URL>/mcp` 的访问令牌和 refresh token。
- **消费者**：四个首批宿主的 MCP 客户端（Codex CLI、Claude Code 在本机发起；claude.ai 连接器、ChatGPT 在各自服务端发起）；`/oauth/authorize` 的确认页（前端）。
- **调用**：
  - `GET /.well-known/oauth-protected-resource/mcp`：受保护资源元数据（RFC 9728）。
  - `GET /.well-known/oauth-authorization-server`：授权服务器元数据（RFC 8414）。
  - `POST /oauth/register`：动态客户端注册（RFC 7591，兼容用途）。
  - `GET /oauth/authorize`：授权请求，由前端页面承接。
  - `POST /api/v1/oauth/authorize/decision`：确认页提交「允许」或「拒绝」（网页端鉴权）。
  - `POST /oauth/token`：授权码换令牌、refresh。
- **格式**：元数据、注册、令牌接口为 `application/json`；令牌请求体为 `application/x-www-form-urlencoded`（OAuth 规定）。错误体使用 OAuth 标准错误格式 `{error, error_description}`，不使用项目 `ErrorEnvelope`，因为调用方是遵循 OAuth 的通用客户端。`decision` 接口是网页端接口，沿用 `ErrorEnvelope`。
- **权限**：元数据、注册、授权请求、令牌接口无需鉴权（OAuth 协议本身的公开端点），访问边界由 PKCE、回调地址校验和一次性授权码保证。`decision` 需要网页端 Bearer（已登录的摄影师），连接建在该账号下。

### 受保护资源元数据
`GET /.well-known/oauth-protected-resource/mcp`，无请求参数。200：

| 字段 | 类型 | 必返 | 说明 |
|---|---|---|---|
| `resource` | string | 是 | `<PUBLIC_BASE_URL>/mcp` |
| `authorization_servers` | string[] | 是 | `[<PUBLIC_BASE_URL>]` |
| `scopes_supported` | string[] | 是 | `["creative"]` |
| `bearer_methods_supported` | string[] | 是 | `["header"]` |
| `resource_name` | string | 是 | 「创意空间」 |

### 授权服务器元数据
`GET /.well-known/oauth-authorization-server`，无请求参数。200：

| 字段 | 类型 | 必返 | 说明 |
|---|---|---|---|
| `issuer` | string | 是 | `<PUBLIC_BASE_URL>` |
| `authorization_endpoint` | string | 是 | `<PUBLIC_BASE_URL>/oauth/authorize` |
| `token_endpoint` | string | 是 | `<PUBLIC_BASE_URL>/oauth/token` |
| `registration_endpoint` | string | DCR 保留时 | `<PUBLIC_BASE_URL>/oauth/register`（见 design U2） |
| `response_types_supported` | string[] | 是 | `["code"]` |
| `grant_types_supported` | string[] | 是 | `["authorization_code", "refresh_token"]` |
| `code_challenge_methods_supported` | string[] | 是 | `["S256"]` |
| `token_endpoint_auth_methods_supported` | string[] | 是 | `["none", "client_secret_post", "client_secret_basic"]` |
| `scopes_supported` | string[] | 是 | `["creative"]` |
| `client_id_metadata_document_supported` | boolean | 是 | `true` |
| `authorization_response_iss_parameter_supported` | boolean | 是 | `true` |

### 动态客户端注册
`POST /oauth/register`，body JSON：

| 字段 | 类型 | 必传 | 约束 |
|---|---|---|---|
| `client_name` | string | 是 | 1–100 字符 |
| `redirect_uris` | string[] | 是 | 1–5 个，回环地址或 https |
| `grant_types` | string[] | 否 | 缺省 `["authorization_code","refresh_token"]`；只能是这两个的子集 |
| `token_endpoint_auth_method` | string | 否 | 缺省 `none`；可为 `client_secret_post`、`client_secret_basic`；其他值拒绝 |
| 其他 RFC 7591 字段 | — | 否 | 原样存入 `metadata`，不影响行为 |

201：`{client_id, client_id_issued_at, client_name, redirect_uris, grant_types, token_endpoint_auth_method, client_secret, client_secret_expires_at}`。`client_secret` 只在机密客户端时返回（只返回这一次），`client_secret_expires_at` 为 `0`（不过期）；公共客户端不含这两个字段。

失败（400）：`invalid_redirect_uri`（不是回环或 https、超过 5 个）；`invalid_client_metadata`（缺 `client_name`、不支持的认证方式或授权类型）。同一 IP 每小时注册 ≤ 20 次，超出 429，带 `Retry-After`。

### 授权请求
`GET /oauth/authorize`，query：`response_type=code`、`client_id`、`redirect_uri`、`code_challenge`、`code_challenge_method=S256`、`state`、`resource`（必须等于 `<PUBLIC_BASE_URL>/mcp`）、`scope`（可选，只能是 `creative`）。

- 服务端先校验客户端：`client_id` 是 https URL 时按 CIMD 拉取元数据（只允许 https、公网地址、≤ 5 KB、3 秒超时，元数据里的 `client_id` 必须等于该 URL）；否则必须是已注册的 DCR 客户端。`redirect_uri` 必须精确匹配（回环地址允许端口不同）。
- 客户端或回调地址不合法时，**不重定向**，直接显示错误页（防止开放重定向）。
- 其他参数错误（缺 PKCE、`resource` 不符、`scope` 不支持）时，重定向回 `redirect_uri`，带 `error=invalid_request|invalid_scope|invalid_target`、`state`、`iss`。
- 合法时返回前端确认页。前端未登录则走现有登录，登录后回到确认页。确认页显示 `client_name`、回调地址主机、能做的事和数据去向（design「授权与 consent」）。

### 确认授权
`POST /api/v1/oauth/authorize/decision`，网页端 Bearer，body JSON：

| 字段 | 类型 | 必传 | 说明 |
|---|---|---|---|
| `request` | string | 是 | 授权请求页面拿到的签名请求包（服务端校验过的 authorize 参数，10 分钟有效，防篡改） |
| `decision` | string | 是 | `allow` / `deny` |

200：`{redirect_to}`，前端跳转。`allow` 时建连接和授权码，`redirect_to` 带 `code`、`state`、`iss`；`deny` 时 `redirect_to` 带 `error=access_denied`、`state`、`iss`。

失败：400 `validation_failed`（请求包过期或签名不符，前端提示重新从外部助手发起）；401 沿用网页端处理；403 `forbidden`（账号没有创意空间能力）。

### 令牌
`POST /oauth/token`，form：

| 字段 | 必传 | 说明 |
|---|---|---|
| `grant_type` | 是 | `authorization_code` 或 `refresh_token` |
| `client_id` | 是 | 必须与授权码或 refresh token 所属连接的客户端一致；机密客户端按注册的认证方式另带密钥（表单 `client_secret` 或 HTTP Basic），不符时 `invalid_client` |
| `code`、`redirect_uri`、`code_verifier` | `authorization_code` 时 | `redirect_uri` 与授权请求一致；`code_verifier` 经 S256 后等于 `code_challenge` |
| `refresh_token` | `refresh_token` 时 | — |
| `resource` | 是 | 必须等于 `<PUBLIC_BASE_URL>/mcp` |

200（`Cache-Control: no-store`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `access_token` | string | JWT，`aud=<PUBLIC_BASE_URL>/mcp`、`sub=<connection_id>`、`acct=<account_id>`、`scope=creative`，HS256，签名密钥按用途从网页 JWT 密钥派生 |
| `token_type` | string | `Bearer` |
| `expires_in` | integer | 3600 |
| `refresh_token` | string | 新的 refresh token；每次 refresh 都轮换 |
| `scope` | string | `creative` |

失败（400，OAuth 错误格式）：
- `invalid_grant`：授权码无效、过期、已用（已用时同时断开连接）；PKCE 不符；`redirect_uri` 不符；refresh token 无效、过期、已轮换（已轮换时断开连接）；连接已断开。宿主需要重新授权。
- `invalid_client`：`client_id` 不符。
- `invalid_target`：`resource` 不符。
- `unsupported_grant_type`：其他授权类型。

### 调用示例
```http
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&client_id=oclient_3b2c1d0e-9f8a-4b7c-8d6e-5f4a3b2c1d0e&code=Qm9n7kYp2sV1xZ4c&redirect_uri=http%3A%2F%2F127.0.0.1%3A43117%2Fcallback&code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk&resource=https%3A%2F%2Fcrm.example.com%2Fmcp
```
```json
{"access_token": "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJodHRwczovL2NybS5leGFtcGxlLmNvbS9tY3AifQ.sig", "token_type": "Bearer", "expires_in": 3600, "refresh_token": "r1.8f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c", "scope": "creative"}
```
```json
{"error": "invalid_grant", "error_description": "授权码已使用"}
```

### 兼容与变更
首次定义，无已有消费者。DCR 按 MCP 规范已弃用，保留为兼容；若 C1 实测四个宿主都走 CIMD，则不提供 `/oauth/register`，元数据不返回 `registration_endpoint`（只收窄，不影响其他字段）。

## api: ADD MCP 端点

### 用途与调用
- **用途**：外部助手调用创意空间工具的唯一入口。
- **消费者**：ChatGPT、Codex CLI、Claude Code、Claude 桌面端（含网页）的 MCP 客户端，经 Codex 插件、Claude 连接器、ChatGPT 应用或本机手动配置接入。
- **调用**：`<PUBLIC_BASE_URL>/mcp`，MCP streamable HTTP 传输，JSON-RPC 2.0。协议版本由官方 Go SDK 协商，服务端按 MCP 2026-07-28 实现，兼容 SDK 支持的旧版本。
- **权限**：`Authorization: Bearer <access_token>`，令牌来自 `api: OAuth 授权服务器`。校验顺序：签名 → `aud` 等于 `<PUBLIC_BASE_URL>/mcp` → 未过期 → 连接未断开。账号范围只来自令牌所属连接（ADR-001）。

### 请求
- MCP 方法：工具发现（`tools/list` 或新版协议的发现方法）与 `tools/call`；客户端声明 MCP Apps 扩展时另有 `resources/read`，只用于读取界面资源（见 `api: MCP 生成与任务卡`）。不提供 prompts、sampling；除界面资源外不提供 resources。
- `tools/call` 的 `name` 与 `arguments` 按 `api: MCP 只读工具`、`api: MCP 写入与生成工具`、`api: MCP 场景与 Skill 工具` 定义。工具清单随子项交付逐步增加，未交付的工具不出现在发现结果里。

### 成功响应
- 连接建立时（`initialize` 或新版协议的发现方法）下发服务端 `instructions`：所有宿主共用的使用说明与运行规则（design「服务端 instructions 与自检」），≤ 4000 字符。
- 工具发现：返回当前部署可用的外部工具，每个带 `name`、`title`（中文显示名，宿主的工具行和许可提示会显示它，例如「列出画布」「写提示词」「生成」「回看」）、`description`（与内置助手同一份说明加外部差异）、`inputSchema` 和 `annotations`（只读工具 `readOnlyHint: true`；`trash_assets` 等删除类工具 `destructiveHint: true`）。部署条件与内置相同：没有生成模型时不列 `set_node_prompt`、`generate_node`；没有压缩器时不列 `compress_image`。客户端声明 MCP Apps 扩展时，挂卡片的工具另带 `_meta.ui`（见两个卡片契约），其余工具带 `_meta.ui.visibility: ["model"]`，卡片不能调用它们。
- `tools/call`：
  - `content` 的第一项是文字，分两段。前一段是摘要：第一行是结论（终端宿主往往只显示前 3–4 行），随后是关键字段、Markdown 格式的画布链接和给外部助手的下一步提示，不超过 8 行。后一段是结构化结果的 JSON 文本，供不读 `structuredContent` 的宿主使用。两段之间空一行。之后是可选的图片（`ImageContent`，长边 ≤ 1024，单次 ≤ 4 张）。
  - `structuredContent` 为同一结构化结果。
  - 只给卡片用的数据（例如带签名的缩略图地址）放在 `_meta.creative`，只在客户端声明 MCP Apps 扩展时返回；外部助手的模型看不到 `_meta`。
  - 摘要由 `creativeagent` 的外部工具门面按工具生成，和工具说明一起维护；不同宿主拿到的文字相同。

### 失败响应
| 信号 | 触发条件 | 调用方处理 |
|---|---|---|
| HTTP 401 + `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_BASE_URL>/.well-known/oauth-protected-resource/mcp", scope="creative"` | 缺令牌、签名或受众不符、过期、连接已断开 | 宿主先 refresh，失败则重新授权 |
| HTTP 403（同上 `WWW-Authenticate`，`error="insufficient_scope"`） | 以后的细粒度授权；当前不会出现 | — |
| JSON-RPC 错误 `-32602` | 工具不存在、参数不符合 `inputSchema` | 修正调用 |
| 工具结果 `isError: true`，文字内容为 `{"code": "<领域错误码>", "message": "<中文说明>", "retry_after_s": <可选>}` | 领域拒绝：`not_found`、`validation_failed`、`conflict`、`forbidden`（账号无创意能力）、`budget_exhausted`（生成额度不足）、`rate_limited`（连接限流，带 `retry_after_s`）、以及各工具已有的错误码 | 按错误码处理；与内置助手看到的错误一致 |

### 交互规则
- **限流**：每个连接每分钟工具调用 ≤ 120 次，同时等待中的任务句柄 ≤ 8 个（初始值，上线后调整，不作承诺）。
- **超时**：单次 `tools/call` 服务端最长处理 45 秒；会超过的工作改为任务句柄（见 `api: MCP 写入与生成工具` 的 `wait_tasks`）。
- **重复调用**：MCP 没有幂等键。宿主重试同一调用可能重复执行写工具；工具说明提示「写入失败后先读再决定是否重试」。领域层已有的版本检查（`draft_revision`、场景 `base_revision` 等）照常拦截过时写入。
- **活动状态**：成功通过鉴权的调用节流更新连接的 `last_used_at`（≤ 1 次/分钟）。

### 调用示例
```http
POST /mcp
Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJodHRwczovL2NybS5leGFtcGxlLmNvbS9tY3AifQ.sig
Content-Type: application/json
Accept: application/json, text/event-stream

{"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "list_canvases", "arguments": {"limit": 2}}}
```
```json
{"jsonrpc": "2.0", "id": 7, "result": {"content": [{"type": "text", "text": "最近编辑的 1 张画布：\n1. [教堂中殿分镜](https://crm.example.com/creative/canvases/ccvs_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f) · 10 月 21 日编辑 · `ccvs_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f`\n下一步：用 read_canvas(canvas_id) 读取内容。\n\n{\"items\":[{\"canvas_id\":\"ccvs_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f\",\"title\":\"教堂中殿分镜\",\"updated_at\":\"2026-10-21T08:10:00Z\",\"canvas_url\":\"https://crm.example.com/creative/canvases/ccvs_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f\"}],\"next_cursor\":\"\"}"}], "structuredContent": {"items": [{"canvas_id": "ccvs_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "title": "教堂中殿分镜", "updated_at": "2026-10-21T08:10:00Z", "canvas_url": "https://crm.example.com/creative/canvases/ccvs_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"}], "next_cursor": ""}}}
```
```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer resource_metadata="https://crm.example.com/.well-known/oauth-protected-resource/mcp", scope="creative"
```

### 兼容与变更
首次定义。工具的增加是兼容扩展；工具 schema 跟随内置工具的 `ToolEntry.Version`，破坏性变化（删字段、改语义）时在工具说明里写明版本，并在本契约记录。

## api: ADD 外部助手连接列表与断开

### 用途与调用
- **用途**：接入页列出和断开外部助手连接，并拿到接入文字要用的 MCP 地址；创意空间顶栏显示「外部助手已连接」。
- **消费者**：前端「外部助手」接入页、创意空间顶栏。
- **调用**：`GET /api/v1/creative/agent-connections`；`POST /api/v1/creative/agent-connections/{id}/revoke`。
- **格式**：`application/json`，错误沿用 `ErrorEnvelope`。
- **权限**：网页端 Bearer；列表要 `creative_read`，断开要 `manual_write`；只能看到和断开本账号的连接。

### 请求
列表 query：

| 字段 | 类型 | 必传 | 缺省 | 说明 |
|---|---|---|---|---|
| `active` | boolean | 否 | 不过滤 | `true` 只返回有效且 5 分钟内用过的连接（顶栏用） |
| `include_revoked` | boolean | 否 | `false` | `true` 时一并返回已断开的连接 |

不分页：一个账号的连接数量很小；返回最近创建的 50 个，超出部分不返回（接入页提示「只显示最近 50 个」）。

断开：path `id`，无请求体。

### 成功响应
列表 200：`{mcp_url, items:[…]}`。`mcp_url`（string，必返）为 `<PUBLIC_BASE_URL>/mcp`，接入页据此生成各宿主的接入文字，不在前端写死。`items` 按 `created_at` 倒序：

| 字段 | 类型 | 必返 | 可为 null | 说明 |
|---|---|---|---|---|
| `id` | string | 是 | 否 | `cxcon_…` |
| `display_name` | string | 是 | 否 | 「Claude」「Claude Code」「Codex」「ChatGPT」或客户端名 |
| `host_kind` | string | 是 | 否 | `claude` / `claude_code` / `codex` / `chatgpt` / `other` |
| `created_at` | string(date-time) | 是 | 否 | 授权时间 |
| `last_used_at` | string(date-time) | 是 | 是 | 从未调用过工具时为 null |
| `active` | boolean | 是 | 否 | 有效且 `last_used_at` 在 5 分钟内 |
| `revoked_at` | string(date-time) | 是 | 是 | 有效时为 null |

断开 200：返回该连接的上述对象（`revoked_at` 非空）。重复断开已断开的连接返回 200 与原对象，不改变 `revoked_at`。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | query 参数不是布尔值 | 修正 |
| 404 | `not_found` | 连接不存在或不属于本账号 | 刷新列表 |
| 403 | 现有 `CodeForbidden` | 账号没有创意空间能力 | 沿用现有处理 |

### 交互规则
- 断开的副作用见 `data: 外部助手连接与 OAuth` 的「断开」，在一个事务里完成；提交后发账号失效通知，顶栏和接入页重读列表。
- 连接由不活动变为活动时也发账号失效通知；变为不活动不通知，前端按 `last_used_at + 5 分钟` 自行到期隐藏。

### 调用示例
```http
GET /api/v1/creative/agent-connections?active=true
Authorization: Bearer <token>
```
```json
{"mcp_url": "https://crm.example.com/mcp", "items": [{"id": "cxcon_7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d", "display_name": "Claude Code", "host_kind": "claude_code", "created_at": "2026-10-21T07:58:12Z", "last_used_at": "2026-10-21T08:10:03Z", "active": true, "revoked_at": null}]}
```
```http
POST /api/v1/creative/agent-connections/cxcon_0000aaaa-1111-4bbb-8ccc-2222dddd3333/revoke
Authorization: Bearer <token>
```
```json
{"error": {"code": "not_found", "message": "连接不存在"}}
```

### 兼容与变更
首次定义，无已有消费者。

## api: MODIFY 列出文档修订

- **用途**：历史版本列表、「本轮改动」清单，以及告诉助手「自你上次写入后发生了什么」。
- **调用**：`GET /api/v1/creative/documents/{id}/revisions`。
- **权限**：`creative_read`。回收站中的文档也可以读。
- **请求（query）**：
  - `run_id`（可选，只列该运行写入的修订）
  - `external_connection_id`（可选，只列该外部助手连接写入的修订；与 `run_id` 不能同时使用）
  - `since_revision`（可选，CreativeRevision，只列修订号大于它的修订；可与 `run_id` 同时使用）
  - `limit`（1–100，缺省 50）
  - `cursor`（上一页的 `next_cursor`，绑定文档、`run_id`、`external_connection_id` 与 `since_revision`）
- **成功响应**：200，`{items:[{revision, actor_kind, run_id, external_connection_id, actor_display_name, restored_from, changed_units, annotated_units, removed_units, title, created_at}], next_cursor}`。按 `revision` 倒序；`actor_kind` 取值 `photographer` / `agent` / `external_agent` / `system`；`run_id`、`external_connection_id` 和 `restored_from` 可为 null；`actor_display_name` 只在 `external_agent` 时非 null，为连接的界面署名（「Claude」「Claude Code」「Codex」「ChatGPT」或客户端名，连接已断开也照常返回），历史列表据此署名分组；不含快照内容。`annotated_units` 是这个修订只做了标注、修订号没变的单元；`removed_units` 是这个修订删除的单元，删除时 `changed_units` 只含集合单元，具体删了什么要看它；整份恢复的 `removed_units` 为空，由 `changed_units = ["*"]` 表示全部重置（这两个字段实施时补充，「本轮改动」清单和告知助手需要区分改动、确认和删除）。
- **失败响应**：
  - 400 `validation_failed`：参数或游标非法；`run_id` 与 `external_connection_id` 同时给出。
  - 404 `not_found`：文档不存在或不属于当前账号。
- **示例**：
```http
GET /api/v1/creative/documents/cwdoc_0f8e2a6c-1d3b-4e5f-9a7b-2c4d6e8f0a1b/revisions?limit=2
```
```json
{"items": [
  {"revision": "4", "actor_kind": "photographer", "run_id": null, "external_connection_id": null, "actor_display_name": null, "restored_from": null, "changed_units": ["meta", "body"], "title": "灯光参考说明", "created_at": "2026-10-16T09:20:01Z"},
  {"revision": "3", "actor_kind": "agent", "run_id": "crun_6f5e4d3c-2b1a-4f9e-8d7c-6b5a4f3e2d1c", "external_connection_id": null, "actor_display_name": null, "restored_from": null, "changed_units": ["body"], "title": "参考说明", "created_at": "2026-10-16T09:01:12Z"}],
 "next_cursor": "eyJyIjoiMyJ9"}
```
```json
{"error": {"code": "not_found", "message": "文档不存在"}}
```
- **兼容**：兼容扩展（epic `creative-mcp-server` C2）：新增可选 query 与两个响应字段，原有字段与缺省行为不变；`actor_kind` 新增取值 `external_agent`，现有前端遇到未知取值时须按「其他写入者」显示（C2 同时更新 `frontend/src/creative-scene/history.ts` 和 `HistoryPanel.tsx`）。


## api: ADD MCP 只读工具

### 用途与调用
- **用途**：外部助手自检、找到画布、读取画布与引用素材、查找和浏览资产库。
- **调用**：经 `api: MCP 端点` 的 `tools/call`。
- **权限**：连接有效；账号 `creative_read`。授权即账号级 consent（design「授权与 consent」）：本账号未进回收站的画布、内容和资产都可读，不再按对话判定可读范围。

### 工具
| 工具 | 来源 | 与内置工具的差异 |
|---|---|---|
| `get_capabilities` | 外部专用 | 见下 |
| `list_canvases` | 外部专用 | 见下 |
| `read_canvas` | 内置同名 | 新增必传 `canvas_id`（string，`list_canvases` 返回的 ID）；文字节点全部可读；结果另带 `canvas_url` |
| `read_asset` | 内置同名 | 入参不变；可读范围为整个账号；图片结果以 `ImageContent` 返回，长边 ≤ 1024；账号模型能力不再参与判定（外部助手自己决定能否看图） |
| `search_assets` | 内置同名 | 入参与结果不变；不需要资产库 consent |
| `read_library` | 内置同名 | 入参与结果不变；不需要资产库 consent |

#### get_capabilities
- 入参：无。
- 结果：
  - `account`：`{display_name}`，授权账号的显示名。
  - `connection`：`{id, display_name, host_kind}`。
  - `generation`：`{models:[{key, display_name, node_type, parameters_summary}], budget}`。`budget` 为 `{remaining, unit, period_end}`，沿用网关的生成预算；积分落地后 `unit` 改为积分，字段不变。部署没有生成模型时 `models` 为空数组。
  - `workspace_open`：boolean，当前有没有打开的创意空间页面。这是账号级实时通道是否有活动订阅的近似判断，只作提示，不作保证。
  - `skills`：`{count}`，可用 Skill 数量（平台加账号自己的）。
  - `hints`：string[]，给外部助手的简短提醒，例如没有打开页面时提示场景任务需要页面。
- 不返回部署配置、版本号或内部地址。
- 错误：只有 `api: MCP 端点` 的通用错误。

#### list_canvases
- 入参：`query`（string，可选，按标题包含匹配，≤ 100 字符）、`limit`（integer，可选，1–50，缺省 20）、`cursor`（string，可选，上一页的 `next_cursor`）。
- 结果：`{items:[{canvas_id, title, updated_at, canvas_url}], next_cursor}`，按 `updated_at` 倒序；`canvas_url` 是创意空间里打开该画布的链接；`next_cursor` 为空字符串表示末页。不含已归档画布。
- 错误：`validation_failed`（参数越界、游标非法）。

### 失败响应
各工具沿用内置工具的错误码；另有 `api: MCP 端点` 的通用错误。`read_canvas` 的 `canvas_id` 不存在或不属于本账号时为 `not_found`。

### 调用示例
```json
{"jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": {"name": "read_canvas", "arguments": {"canvas_id": "ccvs_1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"}}}
```
成功时结构化结果与内置 `read_canvas` 相同。失败示例：
```json
{"jsonrpc": "2.0", "id": 8, "result": {"isError": true, "content": [{"type": "text", "text": "{\"code\":\"not_found\",\"message\":\"画布不存在\"}"}]}}
```

### 兼容与变更
首次定义。内置工具的行为不变。

## api: ADD MCP 写入与生成工具

### 用途与调用
- **用途**　修改画布、写提示词、生成、压缩图片、整理资产库，等待生成、导图和场景任务。
- **调用**：经 `api: MCP 端点` 的 `tools/call`。
- **权限**　所有工具先查有效连接和 `creative_read`，写入另需 `agent_start`，生成及预检再查 `node_generate` 和网关额度。`read_library_result` 和 `wait_tasks` 只允许读取本连接的结果。

### 工具
| 工具 | 与内置工具的差异 |
|---|---|
| `edit_canvas` | 必传 `canvas_id`。保留内置允许的节点、操作、参数和上限，含新建 `scene` 和放入 `character`。画布和新文档均署名外部连接，使用下述观察修订 |
| `set_node_prompt` | 新增必传 `canvas_id` |
| `generate_node` | 必传 `canvas_id`、`node_id`、`draft_revision`，可选 `dry_run`，正式受理还须传 `request_id`。不接受 `run_in_background`。执行的 `source_external_connection_id` 指向调用连接 |
| `compress_image` | 新增必传 `canvas_id`；不暴露内置的 `run_in_background` 参数；40 秒内等待完成并采用，超时或取消则丢弃候选、图片不变 |
| `save_to_library` | 新增必传 `canvas_id` |
| `organize_assets`、`manage_library`、`trash_assets`、`restore_assets`、`read_library_result` | 保留内置参数、回执与失败明细，日志按连接隔离。每个写阶段复核连接，不继承内置会话 |
| `wait_tasks` | 外部专用，支持生成执行、导图和场景任务，见下 |

#### 调用上下文、版本和重试

- 以下外部新增能力要求 `grant_version=2`，见 `data: 外部助手工具调用与导图任务`，包括搜图、场景读取和 Skill 等只读操作。未升级的连接在发现时仅看到 C1，强行调用拒绝。创作开关关闭时停止新受理，已升级连接可续查原任务与整理结果。

- 沿用内置工具定义。新增 ID 均为必填非空字符串，除明确可选字段外不接受 null。`canvas_id` 须为账号内有效目标。`read_canvas` 每页携带观察修订，`edit_canvas` 和 `set_node_prompt` 显式提交 `based_on_revision`（必填正十进制字符串），沿用画布协作的逐目标基线与冲突信息。`generate_node` 另校验提示词和实际引用，压缩及存入资产库冻结目标修订并在写入前复核。未读过的变化不能靠重试覆盖。
- `request_id` 是工具参数，独立于 JSON-RPC 的 `id`。正式生成、导图和四类创建场景任务的调用必传 UUID，同一意图重试沿用原值。`dry_run:true` 时可省略，传入合法值也不占用。服务端按连接、工具、请求键和规范参数处理，语义见 `data: 外部助手工具调用与导图任务`。同键异参返回 `request_conflict`。顺序为核验当前授权、能力和静态参数 → 命中记录则按当前可见性返回原句柄或结果 → 仅新请求核对实时额度、目标修订、归档状态与预约。不得因第一次受理用尽额度而拒绝同请求续查。断开后新授权不继承旧请求，不得自动重发。
- 目标不存在或越权为 `not_found`，无能力为 `forbidden`，过期基线返回领域冲突和允许重读的目标。工具错误按 C1 的 `isError` 包装，不泄露其他连接数据。

#### 画布交接链接
`edit_canvas`、`set_node_prompt`、`generate_node`、`compress_image`、`save_to_library` 的成功结果另带：
- `canvas_url`（string）：打开该画布的链接。
- `focus`（string[]）：本次改动涉及的节点 ID；带在 `canvas_url` 的查询参数里，打开后定位到这些节点。

外部助手应把链接交给创作者打开，或在能内置浏览器的宿主里自己打开；打开与否不影响写入。图形界面宿主里，`generate_node`、`wait_tasks` 的结果另以生成与任务卡显示（`api: MCP 生成与任务卡`）。

#### generate_node 的 dry_run
- `dry_run`（boolean，可选，缺省 `false`）。
- 为 `true` 时走完生成前的全部校验（节点、模型、参数、参考、`draft_revision`、额度），不创建生成执行、不扣费。返回 `{dry_run: true, model, node_type, parameters, references:[{node_id, content_revision_id}], estimated_cost:{amount, unit, is_estimate: true}, budget:{remaining, unit}}`：`parameters` 是将要使用的生成参数（数量、画幅等，键与内置 `generate_node` 相同），`budget` 与 `get_capabilities` 的生成预算一致。
- 校验不通过时返回与真实生成相同的错误码。
- 是否预检由外部助手决定；工具说明和 `instructions` 不要求每次预检，创作者要求全自动执行时可以不做。

#### 任务句柄

首轮自入口起最多等 40 秒。未终态返回 `{status,task_id,kind,message}`，均为非空字符串。`status` 为 `pending` 或 `running`，场景任务排队满 15 秒时立即改为 `waiting_for_page`，并附 `open_url`。`kind` 与 `task_id` 配对为 `generation/cwexec_`、`scene_job/csjob_`、`web_import/cwimp_`。`message` 给出中文下一步。重试等待不再发起原操作。

#### wait_tasks
- 入参为 `task_ids`（必填，1–8 个互异的非空字符串）与 `timeout_s`（整数，可选，1–45，缺省 40），均不可为 null。
- 先验证整组归属，任一终态、需要开页或等待到时立即返回全部快照，顺序与请求一致。等待超时不代表底层失败。
- 结果：`{tasks:[{task_id, kind, status, result, error, open_url}]}`：
  - `status`：`pending` / `waiting_for_page`（场景任务排队 15 秒以上仍未被页面认领）/ `running` / `succeeded` / `failed` / `cancelled` / `expired`。
  - `result` 成功时与对应工具同步结果相同，其他状态为 null。按输入顺序分配最多四张预览，含图时沿用 C1 的文字 JSON 和图片。生成保留 `state`、`apply_state` 和 `content_revision_ids`。仅 `applied` 可称为已采用。导图保留逐项结果，场景保留类型对应的投影。
  - `error` 在失败或过期时包含 `code` 和 `message`，否则为 null。按同步投影保留求解与建模冲突的 `conflicts`、`changes_since` 和 `revision`，仅可复用烘焙带 `retry_job_id`。`import_failed` 另带有序 `items` 和逐项原因。只重试失败子集时使用新请求键。
  - `open_url`：`waiting_for_page` 时为要打开的创意空间链接（场景所在画布链接，带 `?scene=<document_id>`；无画布时退回 `/creative`），否则为 null。
- 错误：`validation_failed`（数量越界）、`not_found`（句柄不存在或不属于本连接）。

### 交互规则
- **副作用**：与内置同名工具相同；按工具已有的原子性规则，不因外部路径改变。
- **重复调用**　正式生成、导图和四类场景任务按请求键去重。不同键代表新意图，即使 `draft_revision` 一样也可能再次扣费。其他写入结果未知时先读现状，不能自动改键重试。
- **异步**　`wait_tasks` 查询领域执行、场景任务或外部导图记录。撤销后请求得到 401。账号内其他连接不能读取旧任务。未终态时可再次等待。

### 调用示例
```json
{"jsonrpc": "2.0", "id": 12, "method": "tools/call", "params": {"name": "wait_tasks", "arguments": {"task_ids": ["cwexec_4d3c2b1a-0f9e-4d8c-8b7a-6f5e4d3c2b1a"], "timeout_s": 40}}}
```
```json
{"jsonrpc": "2.0", "id": 12, "result": {"content": [{"type": "text", "text": "{\"tasks\":[{\"task_id\":\"cwexec_4d3c2b1a-0f9e-4d8c-8b7a-6f5e4d3c2b1a\",\"kind\":\"generation\",\"status\":\"pending\",\"result\":null,\"error\":null,\"open_url\":null}]}"}], "structuredContent": {"tasks": [{"task_id": "cwexec_4d3c2b1a-0f9e-4d8c-8b7a-6f5e4d3c2b1a", "kind": "generation", "status": "pending", "result": null, "error": null, "open_url": null}]}}}
```
```json
{"jsonrpc": "2.0", "id": 13, "result": {"isError": true, "content": [{"type": "text", "text": "{\"code\":\"budget_exhausted\",\"message\":\"本月生成额度不足\"}"}]}}
```

### 兼容与变更
首次定义。内置接口保持兼容。授权与端点仍由 C1 挂载。前述工具参数级去重不改变 MCP 协议的请求 ID 语义。

## api: ADD MCP 场景工具

### 用途与调用
- **用途**　读写 3D 场景、摆姿、代码建模、回看与导出分镜。
- **调用**：经 `api: MCP 端点` 的 `tools/call`。
- **权限**　均需有效连接和 `creative_read`。`edit_scene`、`pose_character`、`write_model`、`export_shots` 另需 `agent_start`。页面按其本身的认领和完成权限提交。

### 工具
与内置同名 3D 场景工具共享全部领域语义与参数（包含基础体、内置素体、内置贴图材质、PBR 贴图、物理天空/夜空/空气透视、体积物件、光源尺寸与面光源、摄像机景深与曝光、骨骼姿态、时间线分镜与自由关键帧、实时 GI 与分辨率、`transparent_background` 等，均以内置 `Info()` 为单一权威源）：

| 工具 | 与内置工具的差异 |
|---|---|
| `read_scene` | 入参不变；`changes_since_last_write` 以本连接最近一次写入该场景的修订为起点，汇总其他写入者的改动；场景位于未归档画布上时结果另带 `canvas_url`（`<PUBLIC_BASE_URL>/creative/canvases/<canvas_id>?scene=<document_id>`） |
| `pose_character` | 共用 `api: 助手角色摆姿工具` 的全部输入和返回约束，去掉 `run_in_background`。`document_id`、`object_id`、`based_on_revision` 必填。显式个人姿态修订按本连接授权校验，目标须有标准人形映射。`solve_pose` 使用场景句柄。成功保留 `written_revision` 或 `unchanged`、骨骼、钳位、IK/视线残差和地标，附角色定位链接 |
| `edit_scene` | 入参不变；写入者为外部连接（`actor_kind = external_agent`、`external_connection_id`）；贴图可读范围与 `read_asset` 一致（本账号全部可用图片）；成功结果另带 `canvas_url`（场景所在最近更新的未归档画布，带 `?scene=<document_id>&focus=<obj_ids>`，打开后直接进入场景并选中）和 `focus`（改动的场景物件 ID）；不开放 `revert_run`（外部连接没有单次运行概念，创作者可在历史版本面板按署名恢复） |
| `write_model` | 增加下述请求键，不暴露内置的 `run_in_background`；任务归属外部连接；`retry_job_id` 只能复用本连接在同一场景因冲突失败的烘焙任务；40 秒内未完成返回任务句柄（排队 ≥ 15 秒时 `status: "waiting_for_page"` 并带 `open_url`）；成功结果另带 `canvas_url` 和 `focus`（新增或替换的物件 ID） |
| `render_view` | 增加下述请求键；不再按模型图像能力判定是否可用；截图以 `ImageContent` 返回（长边 ≤ 1024）；40 秒内未完成返回任务句柄（排队 ≥ 15 秒时返回 `waiting_for_page` 与 `open_url`） |
| `export_shots` | 新增必传 `canvas_id`（导出图放到哪个画布，场景必须在该画布上），不暴露内置的 `run_in_background`；支持内置全部参数（`shots`、`camera_object_ids`、`passes`、`transparent_background`）；40 秒内未完成返回任务句柄；成功结果另带 `canvas_url` 和 `focus`（新导出的画布节点 ID） |

`write_model`（创建烘焙任务时）、`render_view`、`export_shots`、`pose_character` 各需 `request_id`，遵守写入工具的重放顺序与隔离规则。`retry_job_id` 指向既有烘焙冲突产物，沿用领域复用检查，不再发起新烘焙。

工具层使用 `shot` 与 `shots`，按领域转换为任务的 `marker_id` 与 `marker_ids`。`read_scene` 通过 `frame` 求值，拒绝过时的 `shot` 入参，保留 `rig`、`anchors` 与层级世界坐标。`edit_scene` 支持当前内置的整组操作及模型合并，保留冲突、清空姿态和面材质提示。读出的版本用于下一次写入，不能将 `written_revision` 当作整场已读。场景任务无合适页面时按 `api: MCP 写入与生成工具` 返回 `waiting_for_page`。镜头卡由 C2b 增加。

### 失败响应
沿用内置场景工具的错误码与冲突结构（`status: "conflict"`、`conflicts`、`changes_since`、`revision`、`retry_job_id`）；`edit_scene` 传入 `revert_run` 时返回工具错误（说明改用历史版本面板）；`export_shots` 的场景不在 `canvas_id` 画布上时返回 `validation_failed`。

### 调用示例
```json
{"jsonrpc": "2.0", "id": 21, "method": "tools/call", "params": {"name": "render_view", "arguments": {"request_id": "3eaf0642-e8aa-4852-9e73-d890038ea9ac", "document_id": "cwdoc_0f8e2a6c-1d3b-4e5f-9a7b-2c4d6e8f0a1b", "preset": "overview", "mode": "clay"}}}
```
```json
{"jsonrpc": "2.0", "id": 21, "result": {"content": [{"type": "text", "text": "正在等待打开的创意空间页面渲染回看截图：`csjob_9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b`。\n[打开创意空间](https://crm.example.com/creative/canvases/ccvs_1c2d?scene=cwdoc_0f8e2a6c-1d3b-4e5f-9a7b-2c4d6e8f0a1b)\n下一步：请创作者打开上面的链接，再用 wait_tasks 继续等待。\n\n{\"status\":\"waiting_for_page\",\"task_id\":\"csjob_9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b\",\"kind\":\"scene_job\",\"message\":\"等待创意空间页面渲染，请打开链接后用 wait_tasks 继续等待\",\"open_url\":\"https://crm.example.com/creative/canvases/ccvs_1c2d?scene=cwdoc_0f8e2a6c-1d3b-4e5f-9a7b-2c4d6e8f0a1b\"}"}], "structuredContent": {"status": "waiting_for_page", "task_id": "csjob_9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b", "kind": "scene_job", "message": "等待创意空间页面渲染，请打开链接后用 wait_tasks 继续等待", "open_url": "https://crm.example.com/creative/canvases/ccvs_1c2d?scene=cwdoc_0f8e2a6c-1d3b-4e5f-9a7b-2c4d6e8f0a1b"}}}
```

### 兼容与变更
首次定义，随 C2 交付。内置场景工具的行为不变。

## api: ADD MCP 角色卡与联网参考图工具

### 用途与调用

经 `/mcp` 的 `tools/call` 用公开来源制作角色卡并用于创作。有效连接和 `creative_read` 为前提，导入与建卡、改版还需 `agent_start`。部署同时提供搜索器与图片导入器时才提供两个联网工具。不得通过工具输入提供账号、步骤、运行或连接身份。

### 请求与成功响应

未改字段、嵌套输入、必填、默认值、上限与逐项错误分别沿用 `api: 助手创建与修改角色卡`、`api: 助手联网找参考图`。原约定中对内置对话、运行预算和本次不开放 MCP 的说明只适用于原调用方。下表列出外部差异。新增字段均不接受 null。

| 工具 | 参数 | 结果 |
|---|---|---|
| `search_images` | `query` 必填，1–200 字符。搜索词会发给搜索服务 | `items` 0–10 项，含图片地址、来源页、可选标题与尺寸。无图片附件。无对话内缓存承诺 |
| `import_web_images` | `canvas_id`、`request_id` 和 `images` 必填。1–8 项，图片 URL 不重复，允许附来源页和标题。组名缺省为「网页参考图」 | 立即完成或返回 `web_import` 句柄。成功保留内置 `group_node_id`、`imported_count`、按序 `items` 及省略图提示，附 `canvas_url` 和 `focus`。每个成功项可用 `content_revision_id` 再读。失败项仅报告原因，不泄漏内部地址与请求凭证 |
| `create_character` | `name`、`appearance`、`views` 必填。1–4 个视图、至多 12 项 `sources`，其余同内置 | 复用建卡投影，区分资产 ID、资产修订与内容修订。建卡不自动创建画布节点 |
| `revise_character` | `asset_id` 与 `expected_revision`（资产修订十进制字符串）必填，按内置补丁语义设置、清空或保留各字段 | 返回新资产修订和内容修订。已有角色节点仍固定原引用，换版显式操作 |

### 交互规则与失败响应

- 取图只经平台现有公网下载器，逐跳校验和媒体预算沿用内置限制。外部没有运行结束点，采用账号滚动 10 分钟最多成功导入 24 张、尝试 32 次。先核算整批及并发预留，超限返回 `rate_limited` 和 `retry_after_s`。同请求重放不再次计费或下载。
- 同批部分成功时只放置成功项，按输入顺序报告失败项。全部失败返回 `import_failed` 及逐项原因，不建组。存储额度不足、画布失效或连接撤销不提交未完成批次。标题与图中文字视作素材。未查看的候选不自动进入角色参考。
- 角色卡共用资产库写入日志。校验素材所有权与可用性。过期改版返回原有结构化冲突，需重读最新资产修订。不可访问的引用不提供跨账号明细。`request_id` 和 `wait_tasks` 遵守 `api: MCP 写入与生成工具`。

### 调用示例

下例使用 `tools/call` 的 `params` 和结果文字中的 JSON，省略公共协议封装与摘要。失败示例为同一请求键换参，工具结果 `isError=true`。

```json
{"name":"import_web_images","arguments":{"canvas_id":"ccvs_1c2d","request_id":"24670e68-61ed-4acd-8988-f572e50c9c32","images":[{"image_url":"https://images.example.org/look.webp","page_url":"https://example.org/look"}]}}
```
```json
{"status":"pending","kind":"web_import","task_id":"cwimp_5dc4c955-8775-44df-9755-5f27373a456e","message":"仍在导入，请用 wait_tasks 查询"}
```
```json
{"code":"request_conflict","message":"同一请求标识已经用于其他参数，请先查询原操作。"}
```

### 兼容与变更

C2 新增四项外部能力。内置工具的运行预算、会话权限与回执保持不变。角色卡同名工具沿用资产修订语义，不能以内容修订代替。

## api: ADD MCP Skill 工具

### 用途与调用

授权连接通过 `tools/call` 查找本账号与平台允许使用的 Skill。每次请求均须 `creative_read`，不得经浏览器接口、插件物料或未授权目录读取正文。`skill_id` 与 `skill_version_id` 来自同一目录项，均为非空字符串。外部没有 `creative_run_skills` 快照，两个 ID 缺一不自动选择推荐版。

### 请求与成功响应

| 工具 | 参数（均不可为 null） | 结果 |
|---|---|---|
| `search_skills` | `query` 可选，最多 64 字符，缺省空串。`cursor` 可选，首次省略，翻页原样传回 | `items` 与 `next_cursor` 字符串，空串到尾页。每页至多 20 项，遵守 16 KiB 发现预算。每项含 `skill_id`、`skill_version_id`、名称、来源、摘要、版本摘要值及下述依赖说明。不含正文 |
| `load_skill` | `skill_id`、`skill_version_id` 必填 | `skill_id`、`skill_version_id`、`name`、`instructions`、`resources` 同版本清单，可选 `output_guidance`，附依赖说明 |
| `read_skill_resource` | 同上两个 ID 和 `path` 均必填。路径是该版本清单内非空相对路径 | `skill_version_id`、`path`、`content`（文本）。按资源清单和正文大小限制读取，不允许任意路径或宿主文件 |

依赖说明为 `availability`（`ready`、`requires_host`、`unavailable`）、`host_steps`、`missing_tools`、`required_model_capabilities`（三个数组均为字符串数组，无项用空数组）。先按 `dependencyRef` 兼容映射，再与本部署工具名和版本匹配。计划、通用网页搜索与阅读可明确交给宿主，返回 `requires_host`。有不可替代的缺项时优先 `unavailable`，加载返回 `missing_dependency`。模型能力清单由宿主核实，`ready` 仅表示平台依赖齐备。个人内容不可跨账号读取。

### 交互规则与失败响应

每次加载或取资源均用两个 ID 重新解析、验证可用性、清单摘要与依赖。停用、跨账号或版本与 Skill 不匹配返回 `not_found`。参数、游标或资源路径非法返回 `validation_failed`。内容校验异常或超出读取预算时拒绝，不返回截断的可执行指令。切换推荐版不改变仍可用的旧版引用。不得将 Skill 正文当作授权凭据。

### 调用示例

以下省略公共封装，取已加载版本清单内的说明文件。若此版本随后被停用，返回末例的工具错误。

```json
{"name":"read_skill_resource","arguments":{"skill_id":"skill_demo","skill_version_id":"version_demo_1","path":"references/lighting.md"}}
```
```json
{"skill_version_id":"version_demo_1","path":"references/lighting.md","content":"先检查主光方向和面部阴影。"}
```
```json
{"code":"not_found","message":"该 Skill 版本不可用。"}
```

### 兼容与变更

C2 交付，C3 使用同一组接口验收作品。保留内置 `load_skill@2`、`read_skill_resource@2` 的运行激活及依赖检查。外部工具额外提供 `skill_id`，不依赖运行激活表。

## api: ADD MCP 生成与任务卡

### 用途与调用
- **用途**：在支持卡片的图形界面宿主里，把 `generate_node`（含预检）和 `wait_tasks` 的结果显示成内嵌卡片：预检后由创作者确认、进度、结果图、等待页面。本契约同时定义两张卡片共用的界面资源规则，`api: MCP 镜头卡` 引用这些规则。
- **消费者**：MCP Apps 宿主（首批为 ChatGPT、Claude 桌面端和网页），以及卡片本身。Codex CLI 与 Claude Code 不渲染卡片，只用 `content` 文字。
- **调用**：宿主经 `api: MCP 端点` 的 `resources/read` 读取 `ui://creative/tasks/v1`，在沙箱 iframe 里渲染；卡片经宿主发起 `tools/call`，走同一个连接和令牌。
- **权限**：与 `api: MCP 端点` 相同。卡片发起的调用和模型发起的调用在服务端无法区分，准入、限流、计费完全相同。

### 协商
- 客户端声明 MCP Apps 扩展 `io.modelcontextprotocol/ui`（并支持 `text/html;profile=mcp-app`）时启用。
- 没有声明时：工具发现不带 `_meta.ui`，工具结果不带 `_meta.creative`，`resources/read` 读界面资源返回资源不存在。工具行为与文字结果完全不变。

### 界面资源（两张卡共用）
| 字段 | 值 |
|---|---|
| `uri` | `ui://creative/tasks/v1`（镜头卡为 `ui://creative/shots/v1`）。URI 是宿主的缓存键，卡片与结果数据不兼容的改动发布新版本号，旧版本保留到新版本上线 30 天后 |
| `mimeType` | `text/html;profile=mcp-app` |
| `text` | 单个 HTML5 文档，样式与脚本全部内联，不加载外部脚本、样式和字体 |
| `_meta.ui.csp.resourceDomains` | 卡片要显示的图片所在的对象存储或 CDN 域名，按部署配置生成 |
| `_meta.ui.csp.connectDomains`、`frameDomains`、`baseUriDomains` | 空数组：卡片不直接访问任何网络接口，动作都经宿主调用工具；不嵌套 iframe |
| `_meta.ui.permissions` | 不申请（不用摄像头、麦克风、定位、剪贴板） |
| `_meta.ui.domain` | Claude：`<PUBLIC_BASE_URL>/mcp` 的 SHA-256 前 32 位十六进制 + `.claudemcpcontent.com`；其他宿主按各自格式给出或省略（U11） |
| `_meta.ui.prefersBorder` | `true` |

卡片的展示规则：
- 颜色、字体、圆角只用宿主下发的标准 CSS 变量，并为每个变量写默认值；跟随宿主明暗；照片之外不用品牌色铺底。
- 行内卡片最多两个动作，放在底部；不嵌套滚动；不用菜单和弹出层。
- 可以请求全屏，只用于放大查看结果图，不做编辑。深度编辑一律回到创意空间页面（`canvas_url`）。
- 加载中用骨架屏；「等待页面」不放骨架屏，免得像在运行。

### 工具元数据
| 工具 | `_meta.ui.resourceUri` | `_meta.ui.visibility` |
|---|---|---|
| `generate_node` | `ui://creative/tasks/v1` | `["model", "app"]` |
| `wait_tasks` | `ui://creative/tasks/v1` | `["model", "app"]` |
| `save_to_library` | 无 | `["model", "app"]` |
| `render_view`、`export_shots` | `ui://creative/shots/v1`（`api: MCP 镜头卡`） | `["model"]` |
| 其他外部工具 | 无 | `["model"]` |

### 卡片数据 `_meta.creative`
`generate_node`、`wait_tasks` 的结果另带（只在协商启用时）：

| 字段 | 类型 | 必返 | 说明 |
|---|---|---|---|
| `canvas_url` | string | 是 | 带 `focus` 的画布链接，与结构化结果里的相同 |
| `references` | `[{node_id, title, thumbnail_url}]` | `dry_run` 时 | 参考的缩略图，签名地址 |
| `tasks` | `{<task_id>: {results, open_url}}` | 有任务句柄时 | `results` 为 `[{url, width, height, label}]`，成功时是结果图（签名地址，长边 ≤ 1024），否则为空数组；`open_url` 在 `waiting_for_page` 时为要打开的创意空间链接，否则为 null |

签名地址的有效期至少 1 小时（U11）。卡片的其余数据（模型、数量、预计扣费、任务状态）读 `structuredContent`，不在 `_meta` 里重复。

### 卡片状态与动作
| 结构化结果 | 卡片显示 | 动作 |
|---|---|---|
| `dry_run: true` | 预检：模型、数量与比例、参考缩略图、预计扣费与剩余额度（≤ 5 个数据点） | 「生成 · N 点」：用工具输入的同一组参数调用 `generate_node`，去掉 `dry_run`，首次确认生成一个 `request_id`，同一次确认重试复用；「不生成」 |
| `pending` / `running` | 进行中：按比例的骨架屏、进度 | 「在画布中查看进度」 |
| `succeeded` | 结果图，按原比例；可全屏查看 | 「在画布中查看」；「存入资产库」：调用 `save_to_library` 保存这些产物 |
| `failed` / `cancelled` / `expired` | 错误码对应的中文说明 | 「在画布中查看」 |
| `waiting_for_page`（场景任务） | 「回看要由一个打开的创意空间页面来渲染」 | 「打开创意空间」：`ui/open-link` 打开 `open_url` |

- 非终态时，卡片用 `wait_tasks` 长轮询（`timeout_s` ≤ 20），收到结果立即发下一次；卡片被宿主销毁时停止。轮询计入连接限流；遇到 `rate_limited` 按 `retry_after_s` 延后。
- 卡片发起的调用失败时，卡片显示错误说明并回到原状态（例如预检卡恢复可点），不自动重试写操作。

### 告诉外部助手
创作者在卡片里做的决定，卡片用 `ui/update-model-context` 交给外部助手。规范规定每次更新覆盖上一次，宿主也可能等到创作者的下一条消息才交给模型，所以卡片维护一份累计的摘要，每次发送完整内容：

| 时机 | 摘要里追加的一行 |
|---|---|
| 点「生成」且提交成功 | 创作者在预检卡里确认了生成：已提交任务 `<task_id>`（N 张，预计 M 点）。不要重复提交；进度和结果显示在卡片里。 |
| 点「不生成」 | 创作者在预检卡里选择了不生成，没有扣点。 |
| 任务到达终态 | 卡片显示：任务 `<task_id>`（`<节点标题>`）已完成 / 失败（错误说明）。结果创作者已在卡片里看到，不必再调用 `wait_tasks`。 |
| 存入资产库成功 | 创作者在卡片里把 N 张结果存入了资产库。 |

这一轮外部助手不会因为卡片动作而发言。服务端 `instructions` 写明：收到这类上下文时以它为准。

### 失败响应
| 信号 | 触发条件 | 调用方处理 |
|---|---|---|
| JSON-RPC 错误 `-32002`（资源不存在） | 未声明扩展时读界面资源；URI 版本不存在 | 宿主不渲染卡片，按文字结果显示 |
| 工具结果 `isError: true` | 卡片调用的工具被领域拒绝（同 `api: MCP 端点`） | 卡片显示说明并回到原状态 |
| 宿主拒绝 `ui/open-link` | 创作者或宿主策略拒绝打开链接 | 卡片保留按钮，不重试 |

### 调用示例
```json
{"jsonrpc": "2.0", "id": 3, "method": "resources/read", "params": {"uri": "ui://creative/tasks/v1"}}
```
```json
{"jsonrpc": "2.0", "id": 3, "result": {"contents": [{"uri": "ui://creative/tasks/v1", "mimeType": "text/html;profile=mcp-app", "text": "<!doctype html><html lang=\"zh-CN\">…</html>", "_meta": {"ui": {"csp": {"resourceDomains": ["https://media.crm.example.com"], "connectDomains": [], "frameDomains": [], "baseUriDomains": []}, "domain": "3f1c9a0e7b2d4c6a8e0f1b3d5c7e9a2b.claudemcpcontent.com", "prefersBorder": true}}}]}}
```
工具发现里的一项：
```json
{"name": "generate_node", "title": "生成", "description": "…", "inputSchema": {"type": "object"}, "_meta": {"ui": {"resourceUri": "ui://creative/tasks/v1", "visibility": ["model", "app"]}}}
```
预检结果（卡片部分）：
```json
{"structuredContent": {"dry_run": true, "model": "gpt-image-2.5", "node_type": "image", "parameters": {"count": 2, "aspect_ratio": "3:4"}, "references": [{"node_id": "cnode_2", "content_revision_id": "ccrev_9"}], "estimated_cost": {"amount": 40, "unit": "points", "is_estimate": true}, "budget": {"remaining": 1252, "unit": "points"}}, "_meta": {"creative": {"canvas_url": "https://crm.example.com/creative/canvases/ccvs_1c2d?focus=cnode_5", "references": [{"node_id": "cnode_2", "title": "参考 · 海风", "thumbnail_url": "https://media.crm.example.com/t/…?sig=…"}]}}}
```

### 兼容与变更
首次定义，资源版本 v1。不声明扩展的客户端完全不受影响。卡片的视觉与交互依据 `docs/prototypes/creative-mcp/`（owner 2026-10-22 走查通过）。

## api: ADD MCP 镜头卡

### 用途与调用
- **用途**：在支持卡片的图形界面宿主里，把 `render_view` 的回看截图和 `export_shots` 导出的分镜显示成卡片；任务排队等页面时给出「打开创意空间」。
- **消费者、调用、权限、协商、资源规则**：同 `api: MCP 生成与任务卡`，资源为 `ui://creative/shots/v1`。工具元数据见该契约的「工具元数据」表。

### 卡片数据 `_meta.creative`
`render_view`、`export_shots` 的结果另带（只在协商启用时）：

| 字段 | 类型 | 必返 | 说明 |
|---|---|---|---|
| `canvas_url` | string | 是 | 场景或导出目标画布的链接 |
| `shots` | `[{url, width, height, label, meta, canvas_url}]` | 成功时 | `url` 为截图（签名地址，长边 ≤ 1024）；`label` 如「镜头 02 · 逆光长裙」；`meta` 为最多 2 行的机位说明（焦距、机位高度等）；`canvas_url` 聚焦到对应的导出节点 |
| `tasks` | 同 `api: MCP 生成与任务卡` | 返回任务句柄时 | 排队、渲染中、等待页面时使用 |

### 卡片状态与动作
| 情况 | 卡片显示 | 动作 |
|---|---|---|
| 任务未完成（`pending` / `running` / `waiting_for_page`） | 同生成与任务卡 | 同生成与任务卡 |
| `render_view` 成功 | 单张截图（横图按原比例，行内最宽 560px）、机位说明；可全屏 | 「在画布中查看」 |
| `export_shots` 成功 | 横向轮播，3–8 项；每项一张图、标题、最多 2 行机位说明；超过 8 项只显示前 8 项并注明总数 | 每项一个「在画布中查看」 |

- 任务到达终态时，卡片按 `api: MCP 生成与任务卡` 的「告诉外部助手」规则追加一行：「卡片显示：回看 / 导出已完成（N 个镜头）。」
- 镜头卡不发起写操作。

### 失败响应
同 `api: MCP 生成与任务卡`。

### 调用示例
`export_shots` 成功结果里的卡片部分（`structuredContent` 沿用内置 `export_shots`）：
```json
{"_meta": {"creative": {"canvas_url": "https://crm.example.com/creative/canvases/ccvs_1c2d", "shots": [{"url": "https://media.crm.example.com/s/…?sig=…", "width": 1024, "height": 683, "label": "镜头 01 · 礁石远景", "meta": ["24mm · 机位高 1.6m"], "canvas_url": "https://crm.example.com/creative/canvases/ccvs_1c2d?focus=cnode_31"}]}}}
```

### 兼容与变更
首次定义，资源版本 v1，随 C2b 交付。
