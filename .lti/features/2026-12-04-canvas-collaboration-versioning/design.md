# Epic 技术方案

## 设计上下文

- **来源与共识**：本方案承接 [proposal.md](proposal.md)、[discovery/brainstorm.md](discovery/brainstorm.md) 及经独立源码复核修订后的全链路体检报告 [discovery/research/audit-and-concurrency-diagnosis.md](discovery/research/audit-and-concurrency-diagnosis.md)。
- **核心思路**：坚持把「编辑者当时看见什么」「事务实际改变什么」「恢复会撤掉谁的哪几笔变化」表达为可执行、可反证的契约。不推翻 2D 创作画布既有的关系型多表存储，而是在 `creativecanvas` 之上原地演进「五域对象并发、单一权威变更日志署名、编辑时基线冻结、单发送槽传递依赖局部暂存、助手基线礼让与统一逆变换运行恢复」，同时收口 3D 场景编辑器 `sync.ts` 的 3 处残留同步缺口。
- **方案分层**：
  - **采用方案（本期 C1–C4）**：覆盖单窗口止血与 SSE 静默心跳（C1）、2D 并发域与单一权威归属底座（C2）、前端基线冻结/传递依赖局部裁决/助手礼让与 3D 收口（C3）、2D 个人撤销独立窗口与助手本轮改动清单（C4）。
  - **待验证假设**：见「未决事项」（迁移编号顺延、大批量运行卡片折叠阈值与定位样式、旧草稿关闭时机、与 `creative-mcp-server` 开放外部写入的先后衔接）。
  - **后续增强（非本期）**：若未来实测出跨画布或 3D 文档频繁编辑引发 2D 画布重拉成为性能瓶颈，再作为独立特性从 SQL 触发器 → hub 可合并作用域集合 → 前端 2D 摘要增量刷新成体系演进；2D 画布全量历史版本时间线预览。

---

## 领域模型与业务规则

### 1. 2D 画布并发域（Concurrency Domains）

在 `creativegraph` 既有四域模型（`existence`、`placement`、`data`、`relations`）基础上，引入独立的 **`meta`** 域，并将提示词草稿纳入统一版本与变更追踪，形成 2D 画布节点与关系对象的清晰并发域边界：

| 并发域 | 覆盖字段 / 状态 | 对应持久化版本 | 典型写操作 | 冲突边界 |
|---|---|---|---|---|
| `existence` | 节点/边/输入/版本存活状态 | `creative_graph_identities.is_live` + `effect_heads["existence"]` | `add_node`、`remove_nodes`、`connect_reference`、`disconnect_reference`、`delete_version` | 仅当操作显式依赖同一对象存在或不存在时互斥；区分同一幂等操作重放、不同操作目标已删、以及旧引用失效 |
| `placement` | `parent_id`、`x`、`y`、`width`、`height`、`z_order` | `creative_nodes.placement_revision` + `effect_heads["placement"]` | `move_node`、`move_nodes`、`resize_node`、`group_nodes`、`ungroup_nodes`、`reparent_nodes`、`fitMediaSize` | 同节点几何/父子变更互斥；编解组/重挂保留祖先坐标系校验；仅当落后区间内全部 `placement` 变更严格仅改 `height` 时，纯位移与 `auto_fit_size` 合并；`expandGroups` 零位移不再对兄弟施加读集要求 |
| `meta`（新增） | `title`、`intent` | `creative_nodes.meta_revision` + `effect_heads["meta"]` | `update_metadata`（省略 `intent` 保留原值，传 `""` 清空） | 与 `data`（内容/版本）及生成发布完全解耦；生图期间改名不阻断发布，也不触发执行守卫拒收 |
| `data` | `type_key`、`type_version`、`config`、`content_id`、`content_revision_id`、`selected_version_id`、`document_id`、`reference_state` | `creative_nodes.data_revision` + `effect_heads["data"]` | `replace_content`、`clear_content`、`fill_from_*`、`select_version`、`update_character`、`publish`、`image_edit` | 保护真实内容替换与生成结果应用；注：素材填充若顺带命名节点会同时触及 `meta` 与 `data` 两域 |
| `relations` | 节点直接子成员、出入边、输入槽与版本集合摘要；破坏性子树操作额外保护完整后代闭包 | `effect_heads["relations"]` + 破坏性命令显式成员闭包声明 | `add_node(parent_id)`、`remove_nodes`、`ungroup_nodes`、`duplicate_selection`、`connect_reference`、`disconnect_reference`、`reparent_nodes` | 非破坏性增边/加节点不锁整张画布；**破坏性子树操作（删除/解组/复制子树）在线协议显式携带创作者见过的预期后代成员与保护域版本**，防止嵌套子组新增节点或待删节点刚被改内容时被误删 |
| `prompt` | 节点提示词草稿（`action_key`、`text`、`model_key`、`parameters`）及其 `creative_node_prompt_refs` | `creative_node_prompt_drafts.revision` + `creative_changes.before_after.prompt_change` | `save_prompt`、`reuse_version_prompt`、`set_node_prompt` | 独立于节点位置/标题和无关画布结构变化；校验自身 `expected_draft_revision`、引用源节点存活性、内容修订可用性与图无环约束 |

### 2. 执行者与来源解耦的身份模型（Unified Actor & Source Identity）

与 `.lti/contracts/glossary.md`（「外部助手」「外部助手连接」）及 `.lti/contracts/data.md`（「通用文档」）对齐，并在 2D 画布上**将「实际执行者」与「来源运行/连接」清晰解耦**，由 `creative_changes` 作为唯一归属权威源：

- **`actor_kind`（实际执行者）**：
  - `photographer`：创作者本人经网页端发起的手动操作（含图片编辑、恢复与个人撤销）。
  - `agent`：内置创意助手在运行中执行的同步画布写入（必带 `source_run_id`）。
  - `external_agent`：外部助手经 MCP 执行的同步画布写入（必带 `source_external_connection_id`；展示名按连接批量查询，断开后仍保留历史署名）。
  - `system`：后台异步任务落盘（如生成发布 `generation_publish`、媒体自适应尺寸 `auto_fit_size` 等）。
- **`source_run_id` / `source_external_connection_id`（来源追踪，互斥）**：
  - 当内置助手或外部助手触发后台异步生成/压缩/导入/场景导出时，实际落盘执行者可为 `system`（或沿用 `scene_exports` 既有的显式 Actor），同时**保留该任务对应的 `source_run_id` 或 `source_external_connection_id`**。由此解决「后台发布署名为 `system` 却导致助手本轮改动清单漏掉刚生成的产物、甚至把自身异步采用误判为他方修改」的矛盾。
- **全写入口覆盖**：`batch`、`single_commands`、`prompt`、`versions`、`publish`、`image_edit`、`scene_exports`（保留已有显式 Actor，不降级成系统）、`web_imports`（`PlaceWebImages`）与 `creativeagent` 工具均须显式传入执行者与来源。

### 3. 核心共享不变量（Invariants）

- **I1（零幽灵写入与编辑时基线冻结）**：前端未发生创作者显式编辑意图时（节点浏览、切选、渲染期清理失效 `@` 引用、15 秒 SSE 心跳、组件卸载），严禁自动发起任何写命令；一旦产生编辑或撤销意图，**必须在编辑开始或意图入队时冻结语义目标、期望域版本、删除预期闭包及撤销目标 `change_id`**，SSE 刷新权威快照绝不得改写已入队意图的基线（防止发送前被刷新成他方版本而 200 静默覆盖）。
- **I2（单窗口统一确认规则）**：同一标签页内，只有回执可完整投影的纯操作（位移、改名等）走乐观投影推进本地版本；涉及新版本、新边、内容修订切换或派生布局的写操作（含生成面板与网页图片编辑器）统一经「等权威快照达到回执修订（或回执精确更新）」收敛，消除自身陈旧读集自冲突。
- **I3（局部结构并发与破坏性子树安全）**：沿用既有 `lockProject` → `lockCanvas` 事务锁序与最终图 DFS 无环检查（含边 + 提示词引用）。去除画布级 `topology_revision` 强互斥后，无交集对象/域并发双成功；破坏性子树操作必须校验客户端确认的完整后代闭包与受保护域版本，未传新保护字段的旧客户端请求保留原 `topology_revision` 保守门禁。
- **I4（创作者优先礼让与并行安全）**：内置与外部助手写画布须基于十进制字符串 `based_on_revision` 校验自基线后是否被他方修改；顺序写推进到上一次**回执确认的 `result_revision`**，并行同域写仍受 CAS 保护、不同域放行；异步采用使用受理时冻结的目标基线在事务内复核；幂等重放先于基线检查；冲突回报内容严格复用既有可读性与外发同意权限。
- **I5（单发送槽传递依赖局部隔离）**：前端保留单持久发送槽，当某意图发生真实语义冲突时，将该批次及其**传递依赖闭包**整体暂存进局部冲突组，无依赖的独立意图可越过暂存组继续串行发送；画布保持可编辑，点击覆盖时以当前展示给创作者的服务端版本为期望值。
- **I6（个人撤销独立窗口与运行恢复链连续性）**：`Cmd+Z` / `undo` 仅作用于 `actor_kind = 'photographer'`（后端先过滤再截取个人历史窗口，绝不被助手高频写入挤掉）；2D 助手本轮改动清单的「恢复这一处 / 撤销本轮」与个人撤销共享同一服务端连续性校验（逐条检验 `prev.After == next.Before` 再验当前头），凡在运行中途或运行后被他方插写过的域、或本轮新建后被他方追加了提示词/连线/版本的节点，均自动标记受保护不可恢复；恢复复用既有内容可用性授权校验与单事务 100 对象安全护栏。
- **I7（账号隔离、幂等一致与单一事实源）**：所有新增表列、索引、查询与恢复严格受 `account_id` 约束（ADR-001）；`creative_changes` 为多写入者归属唯一事实源；所有写命令经 `creativeops.Executor` 执行，旧幂等回执原样重放。

---

## 架构设计

既有项目架构见 `.lti/contracts/architecture.md`（通用文档底座、场景模块、外部助手接入、角色卡）。本 Epic 在既有分层之上做以下跨模块增量演进，保持既定依赖方向与 ADR-003（领域包不导入 Gin）：

### 1. 增量模块职责与边界

- **`backend/internal/platform/realtime` + `backend/internal/creativecanvas/events.go`（C1）**：
  - 职责：在 `realtime.Stream.Serve()` 区分「需要心跳补读的有游标事件流」与「无事件日志的失效通知流（`EventSource`）」：对无游标失效流，15 秒心跳仅执行 `recheck` 鉴权复核与写出 `: heartbeat\n\n`，**不再调用 `drain()`**；首次建连、数据库 `LISTEN` 重连、5 分钟生命周期重连以及真实 `pg_notify` 唤醒（完整保留 `creative_scene_jobs`、`creative_agent_tool_tasks`、`creative_documents`、`creative_content_revisions` 等全部现有触发器）继续保守推送 `event: invalidate`。
  - 非职责：不构建画布事件回放日志表；不在 C1 做心跳 SQL 水位轮询或 `scope: "document"` 路由裁剪，零风险保护全部既有消费者。
- **`backend/internal/platform/creativegraph`（C2）**：
  - 职责：扩展纯函数 `NodeFields` 将 `meta`（`title`、`intent`）从 `data` 剥离，支持 `schema_version = 1`（历史读与保守撤销）与 `schema_version = 2`（新写入）双格式。
  - 非职责：不接触数据库或 HTTP；不构造脆弱的 v1→v2 历史哈希链重写迁移。
- **`backend/internal/creativecanvas`（C2/C3/C4）**：
  - 职责：
    - C2：在 `lockProject` → `lockCanvas` 行锁内执行对象/域 CAS、破坏性子树预期闭包校验、旧客户端安全兼容（保守拓扑门禁 + `meta_revision == data_revision` 改名回落条件）、`update_metadata` 省略 `intent` 保留语义、`expandGroups` 零位移裁剪（并补齐 `publish.go`/`image_edit.go`）、落后区间严格纯高度 `auto_fit_size` 合并、全写入口执行者与来源落盘、结构化 409 构建；
    - C3：提供领域只读能力 `ChangesSinceInTx` 与助手基线校验入口 `CheckBaselineInTx`（对标 `creativescene/agent.go`）；
    - C4：个人撤销历史改为先按 `actor_kind = 'photographer'` 过滤再截取，服务端 `reverse()` 强制拒绝非本人撤销；**复用同一套逐域链连续性校验、图重建、授权复核（`validateContent`）与内容持有逻辑**提供 `ReadRunChangesInTx` 与 `RestoreRunChanges`（经 `creativeops.Executor` 幂等执行，遵守单事务 100 受影响对象护栏）。
  - 依赖方向：`creativecanvas` 仍不导入 `creativescene`、`creativemedia`、`creativeagent`、`platform/oauth` 或 `gin`；外部助手连接展示名通过只读端口（在 `httpapi` 进程启动装配，由 `platform/oauth` 实现）注入。
- **`backend/internal/creativeagent`（C2/C3）**：
  - 职责：内置运行与外部 MCP 共享核心统一向 `creativecanvas` 传入执行者与来源；C3 移除 `canvas_tools.go` 盲目覆盖重试的 `applyOnce`，改为必填十进制字符串 `based_on_revision`（输入兼容数字/字符串，输出统一字符串）、每页 `read_canvas` 带观察修订、回执重放先于基线检查、并在 `changes_since_last_write` 与冲突 `current` 摘要中严格复用 `access.readable` 与外发同意/截断逻辑。
- **`backend/internal/platform/httpapi`（C1/C2/C4）**：
  - 职责：保持薄 Handler（ADR-003），映射结构化 `CreativeCanvasConflictDetails`（批量解析外部助手展示名）、映射 `409 creative_undo_forbidden`（过期继续沿用既有 `409 creative_operation_expired`）、暴露 `GET /api/v1/creative/canvases/{id}/run-changes` 并扩展 `POST /api/v1/creative/canvases/{id}/commands` 的 `restore_run_changes` 分支。
- **`frontend/src/creative-canvas/`（C1/C2/C3/C4）**：
  - C1：`useCanvasSnapshot` 单飞合并刷新（防乱序、防隐藏/离线提前兑现、防切画布晚到污染）、零幽灵保存的提示词草稿生命周期、收紧 `projected()` 边界并将面板与网页图片编辑（`imageEdit.ts`）纳入统一确认规则、跨画布可到达的恢复入口与 `unknown` 态启动查回执、复制标签页 `tabID` 冲突自派生。
  - C2：消费结构化 409 替换失实「其他窗口」文案。
  - C3：在编辑开始/入队时冻结基线与撤销目标；保留单持久发送槽，基于意图真实读写/产出对象集实现传递依赖闭包暂存与独立意图越过发送、分类自动 rebase（上限 3 次）、消除快照刷新防抖饥饿、按冲突场景区分局部裁决浮条与对比抽屉。
  - C4：个人撤销栈固定目标并区分同域冲突跳过与过期提示；助手面板新增 `CanvasRunChanges` 卡片（对齐 `AgentScene.tsx`，按实际已提交效果展示并随变更/后台完成刷新）。
- **`frontend/src/creative-scene/`（C3）**：
  - 职责：修补 `SceneSession`（`sync.ts`）以「已接受权威快照修订 ≥ 回执修订」为恢复发送闸门（安全覆盖在途读、失败重试、404、离线与会话释放）、安全集合冲突 rebase 上限提至 3 次（严守既有删除确认规格）、按冲突单元对应修订解析真实写入者署名。

### 2. 端到端协作数据流

```mermaid
flowchart LR
  P["创作者页面 (2D Canvas / 3D Scene)"] -->|"编辑时冻结基线 + 单发送槽串行提交"| API["httpapi (薄层)"]
  A["内置助手 / 外部 MCP 助手"] -->|"based_on_revision + Actor/Source"| AG["creativeagent"]
  W["后台 Worker (生成/导出/图片编辑/导入)"] -->|"Actor + SourceRun/Conn"| CC["creativecanvas 领域层"]
  API --> CC
  AG --> CC
  CC -->|"lockProject->lockCanvas + 对象/域/闭包 CAS"| PG[("PostgreSQL (creative_changes 单权威源)")]
  PG -->|"真实 pg_notify (保留全量既有触发器)"| RT["realtime SSE (空闲仅注释心跳)"]
  RT -->|"仅建连/重连/真实变更推送 invalidate"| P
  CC -.->|"409 结构化冲突 (对象/域/真实写入者)"| P
  CC -.->|"经外发权限过滤的冲突回报 + 变更摘要"| AG
```

---

## 技术选型

| 选型点 | 采用方案 | 备选方案及放弃理由 | 适用边界与约束 |
|---|---|---|---|
| 2D 画布存储与并发升级路径 | **在既有 `creativecanvas` 关系表 + `creativegraph` 头部模型上原地演进**（拆分 `meta` 域、对象/子树闭包 CAS、单权威归属日志） | 整体迁入 `creativedocument` 的 512 KiB 全量 JSON 快照表：不适配大图/多版本/执行/GC 持有根且迁移风险极高 | 适用于 2D 画布关系型图结构；3D 场景与文档节点继续沿用 `creativedocument` |
| SSE 15 秒心跳风暴治理 | **`realtime` 对无游标失效流仅在心跳执行 `recheck` + `: heartbeat\n\n`（不调 `drain()`），保留首次建连/LISTEN 重连/5 分钟重连/真实 `pg_notify` + 切回前台补刷** | A. 心跳加多表 SQL 水位指纹 + `scope: "document"` 过滤：既有 `chan struct{}` hub 不传 ID，`max(doc_revision)` 会碰撞，跳过 2D 刷新会破坏文档摘要/导出新鲜度/场景任务跨画布认领/后台工具卡片；B. 新建画布事件日志表：写放大且维护重 | 极罕见丢 `pg_notify` 的最大陈旧窗口受 5 分钟连接重建与前台切换刷新兜底，零回归风险 |
| 写入者归属与热路径查询 | **以 `creative_changes` 为唯一归属权威源**（`actor_kind` 与 `source_run_id` / `source_external_connection_id` 解耦）；`creative_graph_identities` / `creative_node_prompt_drafts` 仅按需存轻量 `last_change_id` 指针 | 在 `identities` 加 `last_actors` JSONB + `prompt_drafts` 加三列冗余作者副本：多份副本极易漂移，且仅靠最后写入者无法证明多版本区间内全是 `auto_fit_size` | 409 归因按 `last_change_id` 主键 O(1) 查日志；日志 30 天过期清理后平滑回落为「较早修改」 |
| v1 → v2 历史兼容策略 | **先部署双读服务端、再切写 `schema_version = 2`；切换点前 v1 历史保持原整域保守撤销** | 为存量 v1 变更日志和墓碑编写链式哈希重算拆分算法：实现复杂且易破坏 `head.Hash` 连续性校验，30 天历史自然过期后即不再需要 | 零历史数据损坏风险；新写入的 5 域细粒度记录立享解耦撤销 |
| 前端 2D 队列与局部冲突模型 | **保留单持久发送槽串行队列 + 编辑/入队时基线冻结 + 传递依赖闭包「可发送谓词」+ 收紧 `projected()` 边界** | A. 多并发分片发送队列：引入并发发包、跨分片锁序、共享临时 ID 泥潭；B. 把 `outbox` 写成第二套完整前端图执行器：高维护成本且仍覆盖不了服务端派生布局 | 兼顾局部非阻塞（冲突组暂存、独立意图越过发送）与低实现复杂度 |
| 个人撤销与 2D 运行恢复引擎 | **共用服务端逐域链连续性校验、逆变换、图不变量校验、授权检查（`validateContent`）与 100 对象事务护栏** | 各自维护独立恢复逻辑，或用首末状态直接折叠替代逐域链校验：首末折叠会静默抹掉运行中途的创作者插写，双套逻辑易在授权与图约束上漂移 | 对耦合层级/边或超限大批量恢复明确标示依赖或超限原因，诚实可靠 |

---

## 关键机制

### 1. SSE 静默心跳与单窗口统一确认规则（C1）

1. **SSE 静默心跳**：
   - 在 `backend/internal/platform/realtime/realtime.go` 中区分有游标事件流（需要心跳兜底补读）与无游标失效流（`creativecanvas.EventSource`）：无游标流在 `<-heartbeat.C` 分支仅执行 `session.recheck(ctx)` 与写入 `: heartbeat\n\n`，**不调用 `session.drain(ctx)`**。
   - 首次订阅就绪、数据库 `LISTEN` 重连、5 分钟生命周期重连以及真实 `pg_notify`（含跨画布 `creative_scene_jobs`、后台 `creative_agent_tool_tasks`、`creative_documents`、`creative_content_revisions` 等）照常推送 `event: invalidate`（`data: {}`）。
   - 前端标签页从隐藏切回可见（`visibilitychange`）或网络重连时触发一次按需刷新，为极罕见的丢失 `pg_notify` 提供低延迟兜底。
2. **`useCanvasSnapshot.reload()` 单飞合并与乱序/切换防护**：
   - 维护递增请求序号与当前目标 `canvasID`：并发调用 `reload()` 时不再立即返回已兑现 Promise，而是复用在途 Promise 并在必要时排队补拉一次；页面隐藏或离线时明确返回未刷新状态（不假装已同步），读取失败按调用语义传播或记录错误；晚到的旧请求或切画布前的旧响应直接丢弃，绝不覆写新快照。
3. **提示词面板零幽灵保存与单窗口统一确认规则**：
   - `cleanMentions` 仅作用于展示或显式编辑后的提交前归一化，**绝不把服务端原始草稿经清理后的差异判为 `dirty`**；合法的在途输入与页面重开后的真实未提交草稿完整保留；修复 `pickReferences` 过期闭包。
   - 收紧 `outbox.ts` 的 `projected()` 真值边界：仅纯位移、纯改名等回执完整的操作走乐观投影；凡产生新版本、新边、内容修订切换或派生布局的操作（媒体/角色卡 `add_node(asset)`、`connect_reference`、`replace_content`、`fitEmptyNode`、`select_version`/`delete_version`、`reuse_version_prompt`、以及网页图片编辑器 `imageEdit.ts` 的采用路径）统一按「等权威快照达到回执修订」或精确回执推进收敛，彻底消除单窗口自身陈旧读集引发的 400/404/409。
   - `SaveQueue` 恢复横幅明确标示阻塞任务所属画布（跨画布遗留阻塞任务提供一键跳转/处理的恢复入口，绝不隐藏占槽导致当前画布静默停发）；重启时对 `unknown` 任务保留原操作与载荷查询幂等回执收尾；复制标签页通过运行期通道检测 `sessionStorage` 共享 `tabID` 冲突并自动派生新 `tabID`，消除 `navigator.locks` 无界等待。

### 2. 2D 画布细粒度并发、破坏性子树保护与兼容策略（C2）

按命令类别定义统一校验与并发规则（具体 20 余种动作的逐项表驱动映射与集成夹具于 C2 详细设计中落盘）：

| 命令类别 | 并发校验规则（C2 新版客户端） | 并发结果与安全边界 |
|---|---|---|
| **新增类**（`add_node`、`connect_reference`） | 不校验全局 `topology_revision`；校验对象 ID 未占用、目标父分组/两端节点存活、画布上限、唯一边与最终图 DFS 无环（含边 + 提示词引用） | 画布无交集新增并发全成功；双连线合起来成环必在行锁内被 DFS 拒绝 |
| **破坏性 / 子树类**（`remove_nodes`、`ungroup_nodes`、`duplicate_selection`） | 客户端在线协议显式携带确认时的**预期子树后代成员集合与受保护域版本**（含所有嵌套子组后代、关联边/输入/版本及待删节点 `meta`/`data`/`prompt` 期望修订）；行锁内比对当前实际闭包与预期闭包完全一致 | 画布他处新增不阻断；**若他方刚向分组 G 或其嵌套子组 H 新增子节点，或刚修改待删节点的标题/正文/提示词，必被拒绝返回结构化 409**；编解组/重挂保留祖先坐标系校验 |
| **元数据类**（`update_metadata`） | 仅校验并推进 **`meta_revision`**；`intent` 改为可选三态（省略保留原值，显式传 `""` 清空） | 生图/改内容期间改标题完全无冲突；不再误清空已有 `intent` |
| **纯位移与媒体尺寸自适应**（`move_node` / `move_nodes` vs `fitMediaSize`） | 区分绝对 `move_node` 与增量 `move_nodes`；若 `placement_revision` 落后，扫描落后区间内该节点在 `creative_changes` 的全部 `placement` 变更——**仅当区间内每一笔均严格仅改变 `height`（`parent_id`/`x`/`y`/`width`/`z_order` 全未变，自动排除超长图缩宽及中间 `resize`/`reparent`）**，行锁内保留最新 `height` 应用新位移 | 正常生图/图片编辑高度自适应绝不撞拖拽；发生过缩宽、手动调尺寸或换父组必报 409 不误落点。同时修复 `expandGroups()` 零位移不加兄弟 `e.need`，并在 `publish.go` / `image_edit.go` 补齐 `expandGroups()` |
| **内容与版本类**（`replace_content`、`select_version`、`delete_version`、`publish`、`image_edit`） | 校验 `data_revision` 及版本归属、当前选中不可删、跟随最新约束；填充素材顺带命名时同步校验/推进 `meta` 与 `data` | 保护真实内容替换与版本一致性；不受无关改标题或他处结构操作影响 |
| **提示词类**（`save_prompt`、`reuse_version_prompt`、`set_node_prompt`） | 校验 `expected_draft_revision`、目标节点与引用源节点存活、内容修订可用性与图无环；取消参考变更对全局 `topology_revision` 的依赖 | 画布他处增删节点不再打断提示词保存；删源节点仍推进受影响草稿修订并阻止陈旧自动重创引用 |

**旧客户端与 v1 历史兼容规则**：
- **破坏性旧请求保守保护**：若旧客户端提交破坏性/子树命令未携带新的预期子树闭包声明、但携带 `expected_topology_revision`，服务端保留原 `expected_topology_revision` 保守校验，不无条件剥夺旧客户端唯一的安全闸门；`single_commands.go` `AddNode` 同步放宽 `expected_topology_revision` 可选。
- **改名旧请求防静默丢失**：若旧客户端提交 `update_metadata` 省略 `meta_revision` 仅带 `data_revision`，仅当 `read_set.data_revision == node.data_revision && node.meta_revision == node.data_revision`（即该节点尚未发生独立改名）才允许回落放行，否则返回 409 提示刷新升级，杜绝两个旧客户端并发改名静默丢改名。
- **双读切写与 v1 历史**：服务端先部署可读 `schema_version = 1 & 2` 的代码再切换新写入为 v2；迁移时为存活节点和墓碑节点初始化 `meta_revision` 与 `effect_heads["meta"]`；切换点之前的 `schema_version = 1` 历史记录继续沿用原整域保守撤销规则，不重写存量变更日志哈希链。

### 3. 编辑时基线冻结与单发送槽传递依赖隔离（C3）

```mermaid
stateDiagram-v2
  [*] --> FrozenQueued: "编辑开始/入队即冻结目标、期望域版本与撤销changeID"
  FrozenQueued --> Sending: "单发送槽空闲 且 无未决传递依赖冲突"
  Sending --> Committed: "200 回执 (解析后继本机依赖版本/ID)"
  Sending --> Classifying: "409 结构化冲突"

  Classifying --> AutoRebase: "非语义冲突 (如读集滞后但无同域语义交叠)"
  AutoRebase --> Sending: "重读最新快照重算基线 (重试 <= 3)"
  AutoRebase --> ParkedGroup: "超重试上限或目标已删"

  Classifying --> ParkedGroup: "真实语义冲突 (连同传递依赖闭包整体暂存; 独立意图越过继续发送)"
  ParkedGroup --> Sending: "创作者确认覆盖 (以当前展示的服务端版本为期望值)"
  ParkedGroup --> Discarded: "创作者采纳对方修改或保留草稿放弃提交"

  Committed --> [*]
  Discarded --> [*]
```

- **基线在编辑/入队时冻结（杜绝静默 200 覆写）**：`CanvasView` / `WorkspacePage` 在开始拖动、修改属性、删除子树或按 `Cmd+Z` 入队时即锁定当前看见的语义目标、相关域版本、预期后代闭包或撤销目标 `change_id`；若引用了本机尚未确认的前序意图（如新建节点的临时 ID），记录前序 `intent_id` 并在收到自己回执后解析。SSE 到达更新权威快照时**绝不改写已入队意图的基线**。
- **传递依赖闭包 + 单持久发送槽**：每个原子意图记录自身真实读/写/产出的对象集（含临时 ID、父链、引用两端与恢复组），绝不使用全图 `graphReadSet` 做依赖判定。某批次冲突时计算与其相交的**传递依赖闭包**整体暂存进局部冲突组，其余独立意图在单发送槽上直接越过暂存组继续发送；同时取消「收到快照刷新就重置发送防抖计时器」的逻辑，消除防抖饥饿。
- **场景化冲突裁决交互**：根据冲突域与当前态精准提供操作——同字段改写提供「保留我的修改（基于当前展示版本覆盖）/ 采用对方修改 / 查看对比」；删除撞修改提供「仍然删除 / 放弃删除」；目标已被删提供「保留本地草稿/复制内容 / 放弃」，绝不强行展示「覆盖已删节点」。点击覆盖后若期间服务端再次变化，重新展示最新差异而非盲覆盖。

### 4. 助手画布基线礼让、顺序/并行语义与权限一致（C3）

```mermaid
sequenceDiagram
  participant AG as "内置/外部助手"
  participant SV as "creativecanvas 领域层"
  participant PG as "创作者浏览器"

  AG->>SV: "read_canvas(offset, limit)"
  SV-->>AG: "page + revision='42' + changes_since_last_write"
  PG->>SV: "修改节点 A 文本 ('42' -> '43', actor=photographer)"
  AG->>SV: "edit_canvas(based_on_revision='42', 改节点 A 文本)"
  SV->>SV: "幂等重放优先 -> CheckBaselineInTx(扫描 '42'..'43')"
  SV-->>AG: "status=conflict (未写入! 经外发权限过滤的节点 A current + changed_by + revision='43')"
  Note over AG: "模型读取创作者最新改动后调整方案，以 based_on_revision='43' 重试"
```

- **顺序写 vs 并行写 vs 异步采用**：
  - 每次 `edit_canvas` / `set_node_prompt` 成功后返回最新十进制字符串 `revision`，模型顺序调用下一步时传入该回执 `revision` 作为新的 `based_on_revision`，天然无自撞；
  - 绝不因为 `source_run_id` 或长期 `source_external_connection_id` 相同就无条件跳过 CAS——**同一运行或同一外部连接基于同一旧基线并发发出两条同域绝对写入时，后到者必因基线变化被拦截，防止自我互相覆盖**；不同对象/不同域并发放行；
  - 后台异步生成采用沿用受理时冻结的目标基线并在采用事务内复核（结合 `source_run_id` 准确归属到发起运行）。
- **权限与分页一致**：分页 `read_canvas` 每页自带该次读取的 `revision`；冲突响应中的 `current` 文本摘要与 `changes_since` 严格复用 `creativeagent/context.go` 既有的 `access.readable`、外发同意与截断逻辑，绝不绕过同意策略泄露不可外发文本。

### 5. 个人撤销独立窗口与统一逆变换运行恢复（C4）

1. **个人撤销（`Cmd+Z` / `undo` / `redo`）**：
   - 快照构建（`graph_model.go`）先按 `actor_kind = 'photographer'` 过滤再 `LIMIT 100` 截取个人可逆历史，杜绝助手高频写入把本人历史挤出窗口。
   - 前端按键入队即固定 `change_id` / `change_group_id`（单次按键最多执行一个清晰标识的动作）；服务端 `reverse()` 校验目标变更必须为 `actor_kind = 'photographer'`，否则返回 `409 creative_undo_forbidden`。
   - 区分同域头被他方推进（`409 creative_revision_conflict` → 跳过该步并按真实写入者提示，对外部助手不误导向内置助手本轮清单）与记录过期（沿用既有 `409 creative_operation_expired` → 明确提示过期）；切换点前统一回填的存量记录不宣称识别出真实历史作者。
   - 提示词保存（`save_prompt` / `reuse_version_prompt` / `set_node_prompt`）继续保持 `reversible = false` 不混入画布 `Cmd+Z` 栈，统一由草稿表单与本轮改动清单承载。
2. **统一服务端逆变换与 2D 运行改动清单（`run-changes` & `restore_run_changes`）**：
   - **归属采集**：按 `source_run_id = run_id` 顺序读取目标画布上该运行触发的全部变更（含同步工具写 `actor_kind = 'agent'` 与该轮触发的后台发布/导入 `actor_kind = 'system'`，上限 500 条）；运行中途失败前已提交的写入与运行结束后后台任务完成的落盘均按实际已提交效果呈现与刷新。
   - **逐域链连续性保护（严防首末折叠抹掉中途修改）**：复用 `undo.go` 的链连续性规则，对每个 `(对象, 域)` 逐条校验 `prev.After == next.Before` 并最终校验 `last.After == currentHead`。若运行中途插入了创作者或其他运行的修改，即便运行末态恰好等于当前头，也直接判为 `blocked`（`reason: "changed_by_others"`），绝不覆盖中途改动。
   - **新建/删除/耦合依赖保护**：
     - 本轮新建节点仅在当前无他方新增的提示词、入/出边、子成员或版本时才允许删除恢复；新建后又被本轮自己删除且依赖闭包净空时自动折叠不列出。
     - 若两条目共享父组或边依赖（如恢复被删边需先恢复其端点或父组），服务端在 `GET /run-changes` 返回 `coupled_entry_ids`（或要求整组一并恢复）并在提交时整组校验无环、重复边、输入槽与父组存在性；保留文档节点自身生命周期，撤销文档节点仅移除画布挂载。
   - **提示词与内容版本恢复规则**：
     - 提示词变更依赖 `creative_changes.before_after.prompt_change`：首次创建草稿的逆操作为删除草稿行及关联 `creative_node_prompt_refs` 并同事务更新图头；修改恢复则写回运行前草稿并**单调递增 `draft_revision`**（绝不复用旧号）；若删源节点曾连带推进其他节点草稿，则一并校验连带草稿连续性。
     - 内容版本区分「已登记版本 / 切为主版本 / 固定主版本未动 / 发布冲突但产物已保存」：恢复将主版本切回运行前状态（含恢复为空）并同步恢复 `content_revision_id`、固定/跟随配置与尺寸（保留已落盘产物、不退扣减额度）。
     - **授权与 100 对象事务护栏**：复用既有 `undo.go` 的 `validateContent` 授权校验——若被恢复媒体内容已被撤权不可展示，按既有授权边界拒绝恢复并标为 `blocked.reason = "content_unavailable"`（不越权绕过撤权）；保留底层单事务最多牵动 100 个受影响对象的护栏，`GET /run-changes` 透出每条影响对象估计数及整轮一键恢复是否超限（`batch_restore_limit_exceeded`），超限时引导创作者逐项或分批恢复。
   - **卡片体验**：存活节点点击定位高亮；已删节点不可定位，条目直接展示原名、父组与恢复说明；部分条目受保护时顶部操作明确显示「恢复可恢复的 N 项（保留 M 项）」。

### 6. 3D 场景 `sync.ts` 同步缺口收口（C3）

- **以目标修订闸门替代单纯 `await read()`**：鉴于 `sync.ts` 中 `read()` 在途读取时仅置 `readAgain` 即返回、且 `rebase()` 内部会直接调用 `pump()`，改为维护 `waitForRevision: bigint | null`：收到版本跳跃 `r > base + 1` 时设为 `r` 并阻止 `pump()` 发出下一条，直到 `rebase()` 接受的权威快照满足 `doc.revision >= waitForRevision` 才清零放行；同时对读取失败重试、404、离线与会话释放做好状态清理，避免永久停发。
- **放宽安全集合冲突 rebase 上限**：将 `rebased: Set<string>` 改为 `rebaseCounts: Map<string, number>`（上限 3 次），保留新增/重挂安全重算、完整分镜列表拒绝与同值引用保稳，**严格遵守 `.lti/specs/creative/scene/spec.md` 中 `remove_objects` 遇层级变化须创作者确认的既有规格**。
- **按冲突单元修订解析署名**：解析 `creative_document_conflict` 冲突单元各自对应修订的写入者，而非文档最后一次修改者，在 `ConflictPrompt` 中清晰展示真实来源。

---

## 接口设计

全部接口与事件契约集中定义于 [contracts.md](contracts.md)，由 4 个子项分别完整交付，遵循 `api/openapi.yaml` 契约先行与 `make generate` 同步规则（修订号全仓统一十进制字符串 `CreativeRevision`，变更 ID 前缀统一 `cwch_`）：

- **C1**：`api: ADD 画布实时失效通知流`（对齐实码 `429 realtime_stream_limit`、`503 creative_dependency_unavailable` 与空闲注释心跳语义）
- **C2**：`api: ADD 画布命令细粒度并发与结构化冲突`（兼容放宽 `expected_topology_revision`、新增 `meta_revision`、破坏性子树预期成员保护、`update_metadata` 省略 `intent` 语义、409 `CreativeCanvasConflictDetails`、快照 `changes[]` 写入者）
- **C3**：`api: ADD 助手画布基线写入与变更摘要`（十进制字符串 `based_on_revision`、`read_canvas` 每页修订、`changes_since_last_write` 与经外发权限过滤的结构化 `conflict`）
- **C4**：`api: ADD 画布个人撤销边界`、`api: ADD 读取运行的画布改动`、`api: ADD 恢复运行的画布改动`

**兼容安排**：
- 旧版客户端提交破坏性命令未带新子树保护字段但带 `expected_topology_revision` 时，服务端保留保守拓扑门禁；旧版提交 `update_metadata` 省略 `meta_revision` 仅在 `meta_revision == data_revision` 时安全回落；
- 幂等重放先于一切新基线/并发校验，原样返回首次提交存储的回执。

---

## 数据与存储设计

完整数据模型与演进约定定义于 [contracts.md](contracts.md) 的 `data: ADD 画布并发版本域与变更归属`（C2 完整交付）。核心要点：

- **迁移编号**：在 C2 实施前按当时 `backend/internal/platform/store/migrations/` 最新编号顺延分配（当前最新为 `0088`，具体编号以 C2 开工时为准，避免与并行分支如 `creative-mcp-server` 撞号）。
- **单一事实源的新增列与回填**：
  - `creative_nodes` 新增 `meta_revision BIGINT NOT NULL DEFAULT 1 CHECK(meta_revision > 0)`，存量回填 `meta_revision = data_revision`；
  - `creative_graph_identities` 新增 `meta_revision BIGINT NOT NULL DEFAULT 0`（存活节点回填等于 `creative_nodes.meta_revision`，已删墓碑节点回填等于 `data_revision`）与 `last_change_ids JSONB NOT NULL DEFAULT '{}'`（仅存各并发域最近推进的 `change_id` 指针，不复制多副本作者信息）；
  - `creative_changes` 新增 `actor_kind`（默认 `'photographer'`）、`source_run_id`、`source_external_connection_id`（与 `source_run_id` 互斥，允许 `system` 后台发布/导入关联来源运行或外部连接）、`change_reason` 及两个查询索引；存量记录全部按 `photographer` 回填；
  - `creative_node_prompt_drafts` 仅新增 `last_change_id TEXT` 指针指向 `creative_changes.id`（不额外冗余三列作者副本），并在 `save_prompt` 写入 `creative_changes.before_after` 时同步记录 `prompt_change` 快照。
- **双读切写与回滚策略**：先部署兼容读写 `schema_version = 1 & 2` 的代码再切写 v2；若库中已产生 `actor_kind <> 'photographer'` 或 `schema_version = 2` 变更记录，不支持破坏性降级迁移，采用前向修复（与 `.lti/contracts/data.md`「通用文档」一致）。

---

## 验证与交付

1. **分批验证矩阵**：
   - **C1**：前端单测覆盖 `NodeGenerationPanel` 无编辑不脏/合法草稿保留、`useCanvasSnapshot` 单飞合并/返回乱序/隐藏离线失败/切画布丢旧响、收紧后的 `projected()` 与 `imageEdit.ts` 同步、跨画布阻塞恢复入口与复制标签页 `tabID` 自派生；后端单测覆盖 `realtime` + `creativecanvas.EventSource` 空闲心跳零 `invalidate` 且真实 `pg_notify`（场景任务/工具卡片/文档）照常送达；浏览器实测验证单窗口空闲 45 秒、切画幅与图片编辑 0 冲突。
   - **C2**：容器集成测试（复用 `storetest.NewURL(t)`）覆盖并发无交集加节点/连线双成功、双连线与提示词共同成环拒绝、同边双删与删后写提示词、嵌套子组破坏性删除/解组保护、编解组/重挂祖先坐标系校验、`select_version`/`delete_version` 边界、`update_metadata` 省略 `intent` 保留与旧客户端改名防丢失、生图期间改标题发布成功、纯高度 `auto_fit_size` 合并与极长图缩宽/`resize`/`reparent` 拒绝合并、`expandGroups` 零位移与发布/图片编辑包围盒、v1/v2 历史双读撤销与迁移回填幂等；`make generate-check` 零漂移。
   - **C3**：前端单测验证编辑/入队时基线冻结（他方先于首次 dispatch 落盘必检出 409、断言终态不被覆盖）、单发送槽传递依赖闭包暂存与独立意图越过发送、分类自动 rebase 与场景化覆盖裁决、3D `sync.ts` 目标修订闸门与多次 rebase；后端 `creativeagent` 测试覆盖顺序写推进回执修订、并行同域写 CAS、分页 `read_canvas`、回执重放优先与无内容外发权时的冲突过滤。
   - **C4**：后端集成测试覆盖个人撤销先过滤再截取（助手 100+ 写入不挤掉本人历史）、固定撤销目标、跨写入者 409 拒绝、`run-changes` 逐域链连续性拦截运行中途插写、新建节点防误删、提示词首次创建/单调递增恢复、内容版本与撤权拒绝（`validateContent`）、100 受影响对象护栏、幂等恢复与跨账号 404 隔离；前端单测与界面走查覆盖个人 `Cmd+Z` 跳过提示与助手面板 2D 改动清单卡片。
2. **可观测性**：对画布 409 冲突按 `{conflict_domain, actor_kind, auto_rebased}` 记录结构化日志，上线后可量化确认伪冲突归零与自愈率。
3. **本机验证纪律**：遵循 `.lti/memory/attention.md`，日常开发仅跑受影响包/测试文件且串行控制容器压力；各子项合回 `develop` 按 `AGENTS.md` 执行 `make check-merge`。

---

## 未决事项

| 问题 / 假设 | 影响的架构或子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|
| **U1**：迁移版本号与并行的 `creative-mcp-server` C2 分支可能存在编号重叠，且外部写入开放须不早于归属列落地 | C2（迁移）与 C3（工具接入） | C2 开工前按当时 `develop` 上最新迁移号顺延确定，并与 `creative-mcp-server` 对齐「先落归属列、再开外部画布写入」的上线顺序 | C2 `lti new` 设计评审前 |
| **U2**：2D 画布单轮助手改动清单在极端批量操作时的卡片折叠阈值、分批引导文案与定位高亮视觉样式 | C4（前端 `CanvasRunChanges` 卡片） | 在 C4 子项设计阶段结合既有 `AgentScene.tsx` 卡片样式与画布视口定位逻辑细化确认 | C4 `design.md` 批准前 |
| **U3**：旧草稿 `2026-10-16-canvas-undo-own-changes` 的正式结案/作废操作时机 | Epic 治理与 C4 | Epic 激活时由 Owner 确认即刻作废旧草稿，或待 C4 交付结案时统一标记替代 | Epic 激活时 / C4 开工前 |
