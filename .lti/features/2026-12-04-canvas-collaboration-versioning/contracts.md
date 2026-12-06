<!-- 本文件为 Epic `canvas-collaboration-versioning` 的目标契约增量（共 9 项，分别由 C1–C4 完整交付，无交叉分拆）：
- C1 交付：api: 画布实时失效通知流
- C2 交付：data: 画布并发版本域与变更归属、api: 画布命令细粒度并发与结构化冲突、patterns: 2D 画布对象级并发与人机协同规则
- C3 交付：api: 助手画布基线写入与变更摘要、architecture: 画布人机协同与同步架构
- C4 交付：api: 画布个人撤销边界、api: 读取运行的画布改动、api: 恢复运行的画布改动
-->

## api: ADD 画布实时失效通知流

### 用途与调用
- **用途**：向打开画布页的浏览器推送画布及其关联账号级资源的失效通知，驱动客户端按需重读最新快照；空闲期间严格保持注释心跳静默，消除每 15 秒无变化重拉风暴，同时完整保留既有跨画布场景任务认领、后台工具卡片与文档摘要消费链。
- **消费者**：2D 创作画布页（`WorkspacePage` / `useCanvasSnapshot`）、嵌套 3D 场景编辑视图（`SceneSession` 经 `canvasEvents` 订阅）、场景任务认领器（`launcher.ts`）与助手面板（`AgentPanel.tsx`）。
- **调用**：`GET /api/v1/creative/canvases/{id}/events`，响应媒体类型 `text/event-stream`。
- **权限**：Bearer 鉴权 + `creative_read` 能力；画布属于当前账号。每账号最多维持 5 条并发 SSE 连接，单连接最长存续 5 分钟后由服务端断开并由客户端重连。

### 请求
| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `id` | path | string | 是 | 否 | 缺失报错 | 目标画布 ID（形如 `cwcan_...`） |

无查询参数与请求体；不使用 `Last-Event-ID`（无历史事件回放）。

### 成功响应
HTTP `200 OK`，`Content-Type: text/event-stream`。事件帧类型：
- 注释保活帧：`: heartbeat\n\n`（每 15 秒一次）。
- 失效事件帧：`event: invalidate` + `data: {}`。
- 权限/资源失效终结帧：`event: unavailable` + `data: {}`（发送后关闭连接）。

### 失败响应
建连前错误沿用公共错误信封 `ErrorEnvelope`（`{"error":{"code","message","details?"}}`；`api/openapi.yaml` 以 `200` + `default ErrorEnvelope` 声明，具体状态码映射与 `httpapi/creative_canvas_events.go` 及鉴权中间件完全一致）：

| HTTP 状态码/失败信号 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 401 | `unauthorized` | 未登录或令牌失效 | 重新鉴权/刷新凭据后重连 |
| 403 | `forbidden` | 账号无 `creative_read` 能力 | 停止重连并提示无权限 |
| 404 | `not_found` | 画布不存在或不属于当前账号 | 关闭视图，不重试 |
| 429 | `realtime_stream_limit` | 账号并发实时连接超过上限（5 条） | 退避重试或提示关闭多余标签页 |
| 503 | `creative_dependency_unavailable` | 实时服务未装配或通知通道暂不可用 | 退避重试 |
| SSE 连接直接关闭（EOF） | 无（不发 `unavailable`） | 订阅期间访问令牌过期或失效（`reauth` 失败） | 客户端自动重连，在建连遇到 401 时刷新凭据续期 |
| SSE `unavailable` 事件 | 无（事件名标识） | 订阅期间画布被删或账号丧失 `creative_read` 能力（`Authorize` 返回 `ErrUnavailable`） | 停止自动重连，刷新权限或离开画布 |

### 交互规则
- **建连与重连首帧**：订阅就绪、数据库 `LISTEN` 断线恢复以及 5 分钟单连接重建后，服务端立即发送一条 `event: invalidate`（`data: {}`），客户端据此对齐最新快照。
- **真实唤醒保守推送**：后续仅在真实数据库事务提交触发 `pg_notify` 唤醒时推送 `event: invalidate`；完整保留既有画布级与账号级触发器（涵盖 `creative_documents`、`creative_content_revisions`、`creative_scene_jobs`、`creative_agent_tool_tasks`、`creative_agent_runs` 等），不丢弃跨画布认领或 2D 文档摘要刷新所需的通知。
- **15 秒保活静默规则**：每 15 秒心跳仅执行令牌复核（`reauth` 失败时直接关闭连接以触发客户端重连续期）与资源权限复核（`Authorize` 报 `ErrUnavailable` 时发送 `event: unavailable` 后关闭），通过后输出 `: heartbeat\n\n`，**不再**对无事件日志的 `creativecanvas.EventSource` 调用 `drain()`，空闲画布输出零 `invalidate` 事件。
- **丢通知最大陈旧与补偿**：极罕见的单次 `pg_notify` 丢失由两条低成本机制兜底——单连接最长 5 分钟自动重建时的首帧 `invalidate`，以及前端标签页从隐藏切回可见/网络恢复时主动刷新一次。
- 不适用：分页、幂等键（只读流式接口）。

### 调用示例
```http
GET /api/v1/creative/canvases/cwcan_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/events
Authorization: Bearer <token>
Accept: text/event-stream
```
成功流式输出（首帧同步 → 连续空闲心跳静默 → 真实写事务提交推送）：
```text
event: invalidate
data: {}

: heartbeat

: heartbeat

event: invalidate
data: {}
```
建连失败示例（429）：
```json
{"error": {"code": "realtime_stream_limit", "message": "同时打开的实时连接过多，请关闭其他窗口后重试"}}
```

### 兼容与变更
- **零破坏回归契约**：与既有 `api/openapi.yaml` 关于空闲注释心跳的原始定义完全对齐，不改动现有帧格式，旧版与新版客户端均可无缝消费。

---

## data: ADD 画布并发版本域与变更归属

### 用途与存储角色
- **用途**：为 2D 创作画布提供五域细粒度对象并发控制、执行者与来源解耦的单一权威归属日志（创作者 / 内置助手 / 外部助手 / 系统及其来源运行/连接），以及个人撤销与单轮助手改动聚合/安全恢复所需的权威数据底座。
- **存储**：PostgreSQL，原地扩展既有画布核心表 `creative_nodes`、`creative_graph_identities`、`creative_changes`、`creative_node_prompt_drafts`（迁移编号于 C2 开工时按 `backend/internal/platform/store/migrations/` 当时最新序号顺延分配）。
- **对象标识**：复用既有主表主键与唯一键，全部以 `account_id` 作为隔离前缀；变更记录 ID 前缀沿用既有 `cwch_`。
- **角色**：
  - `creative_nodes` / `creative_node_prompt_drafts`：当前可编辑状态的权威主数据；
  - `creative_graph_identities`：对象生命周期、五域头部与每域最近变更指针的并发索引；
  - `creative_changes`：**唯一的多写入者归属权威源**、个人撤销栈与助手本轮改动清单的唯一顺序事实源（30 天保留期，联动 `creative_change_content_refs` 保护媒体 GC）。不向其他表复制易漂移的作者多副本。
- **所有权**：仅 `backend/internal/creativecanvas` 负责写入；所有画布写入口（`batch`、`single_commands`、`prompt`、`versions`、`publish`、`image_edit`、`scene_exports`、`web_imports`、`creativeagent` 内置及外部 MCP 共享核心）均经 `creativecanvas` 领域入口显式传入执行者与来源；外部助手连接展示名通过只读端口查询 `platform/oauth`，不跨模块直接读授权表。

### 结构与身份

1. **`creative_nodes` 新增列**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `meta_revision` | `BIGINT` | 是 | 默认 `1`；迁移回填等于当前 `data_revision` | 节点元数据域（`title`、`intent`）单调递增修订号，`CHECK (meta_revision > 0)`，与 `data_revision` 解耦 |

2. **`creative_graph_identities` 新增列**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `meta_revision` | `BIGINT` | 是 | 默认 `0`；存活节点迁移回填等于 `creative_nodes.meta_revision`，已删墓碑节点回填等于其 `data_revision` | 供对象身份表快速验证 `meta` 域期望修订，支持软删后保留历史最大修订 |
| `last_change_ids` | `JSONB` | 是 | 默认 `'{}'`；`CHECK (jsonb_typeof(last_change_ids) = 'object')` | 按并发域键（`existence`、`placement`、`meta`、`data`、`relations`）仅存最近一次推进该域的 `creative_changes.id`（`cwch_...`）指针；409 归因时按主键 O(1) 查询 `creative_changes` 取唯一权威归属（记录超期清理时平滑回落为「较早修改」），不复制多副本作者字段 |

3. **`creative_changes` 新增列与索引（单一归属权威源）**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `actor_kind` | `TEXT` | 是 | 默认 `'photographer'`；存量全量回填 `'photographer'` | 实际执行者枚举 `CHECK (actor_kind IN ('photographer','agent','external_agent','system'))` |
| `source_run_id` | `TEXT` | 条件 | 默认 `NULL` | 来源内置助手运行 ID：`actor_kind = 'agent'` 时必非空；`actor_kind = 'system'` 时允许非空（用于把助手触发的后台生成发布/导入关联回该轮运行）；`photographer` / `external_agent` 时必为 `NULL` |
| `source_external_connection_id` | `TEXT` | 条件 | 默认 `NULL` | 来源外部助手连接 ID：`actor_kind = 'external_agent'` 时必非空；`actor_kind = 'system'` 时允许非空（用于把外部助手触发的后台任务关联回该连接）；`photographer` / `agent` 时必为 `NULL`；且与 `source_run_id` 互斥 |
| `change_reason` | `TEXT` | 是 | 默认 `''` | 语义原因标签：常规编辑为 `''`；后台或特定路径取 `'auto_fit_size'`、`'generation_publish'`、`'scene_export'`、`'image_edit'`、`'web_import'`、`'run_restore'` |

- 表级约束：
  - `CHECK (NOT (source_run_id IS NOT NULL AND source_external_connection_id IS NOT NULL))`
  - `CHECK (actor_kind <> 'agent' OR source_run_id IS NOT NULL)`
  - `CHECK (actor_kind <> 'external_agent' OR source_external_connection_id IS NOT NULL)`
  - `CHECK (actor_kind <> 'photographer' OR (source_run_id IS NULL AND source_external_connection_id IS NULL))`
- 新增索引：
  - `creative_changes_source_run_idx ON creative_changes(account_id, canvas_id, source_run_id, result_revision ASC) WHERE source_run_id IS NOT NULL`（支撑 `GET /run-changes` 与 `ChangesSinceInTx`）
  - `creative_changes_actor_idx ON creative_changes(account_id, canvas_id, actor_kind, result_revision DESC)`（支撑个人撤销历史先过滤再截取与非本写入者扫描）
- `before_after` JSONB 结构演进（先双读 `schema_version = 1 & 2`，再切写 `schema_version = 2`）：
  - 节点 `fields` 拆出独立 `field = "meta"`（`title`、`intent`），从 `field = "data"` 移除这两项；切换点前写入的 `schema_version = 1` 变更保持原整域保守撤销，不重写历史哈希链；
  - 提示词保存（`save_prompt` / `reuse_version_prompt` / `set_node_prompt`）与删源节点连带推进的草稿在 `before_after.prompt_change` 中记录 `{node_id, existed_before, before_revision, after_revision, before_draft, after_draft}`（含 `action_key`、`text`、`model_key`、`parameters`、`references`），使 `creative_changes` 覆盖全部画布改动类型。

4. **`creative_node_prompt_drafts` 新增列**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `last_change_id` | `TEXT` | 否 | 默认 `NULL` | 指向最近修改该草稿的 `creative_changes.id`（`cwch_...`），作为指向唯一权威源的轻量指针，不在草稿表冗余作者三列 |

### 访问模式与保证
- **命令写入**：事务内保持既有锁序（先 `lockProject`、再 `SELECT ... FOR UPDATE` 锁定 `creative_canvases`）→ 加载涉及对象的 `creative_graph_identities` 与行数据 → 执行对象/域/子树闭包 CAS 与最终 DFS 无环校验 → 写业务行、更新 `effect_heads` / `last_change_ids`、写 `creative_changes` 与 `creative_change_content_refs` → 推进 `creative_canvases.revision`（结构变化仍推进 `topology_revision` 作兼容计数）。失败则全事务回滚，无部分写入。
- **个人撤销窗口**：按 `creative_changes_actor_idx` **先过滤 `actor_kind = 'photographer' AND reversible AND expires_at > clock_timestamp()` 再 `LIMIT 100`**，防止助手高频写入挤掉个人撤销栈。
- **运行改动聚合**：按 `creative_changes_source_run_idx` 顺序读取单次 `source_run_id` 在目标画布上的全部变更（含同步写与同来源后台发布，最多 500 条），执行逐域链连续性校验并与当前 `effect_heads` / `creative_node_prompt_drafts.revision` 比对。
- **保证方区分**：
  - 数据库保证：`account_id` 作用域唯一键、`meta_revision > 0`、`actor_kind` 与 `source_run_id` / `source_external_connection_id` 合法组合与互斥 CHECK、边唯一与非自环约束；
  - 应用保证：`meta_revision` 单调递增、`last_change_ids` 与 `creative_changes` 同事务一致、v1/v2 双读与切换点前保守撤销、落后区间严格纯高度合并检验。

### 生命周期与演进
- **保留与清理**：沿用 `creative_changes.expires_at` 30 天保留期及 `creative_change_content_refs` 媒体 GC 持有机制；超期变更若仍有摘要行则在清单中标为 `blocked.reason = "expired"`，已被物理清理的历史无法重建则如实返回空/截断提示。
- **迁移与发布顺序**：先部署支持读写 `schema_version = 1` 且可读 `schema_version = 2` 的服务端，执行前向 SQL 迁移回填（`meta_revision`、存活及墓碑 `effect_heads["meta"]` 拆分、`actor_kind = 'photographer'`），确认所有进程就绪后再切换新写入为 `schema_version = 2`。
- **回滚策略**：库内出现 `actor_kind <> 'photographer'` 或 `schema_version = 2` 变更记录后不支持有损降级，统一采用前向修复。

### 表达与样例自查
一条由内置助手执行 `update_metadata` 写入的 `creative_changes` 记录摘要样例：
```json
{
  "id": "cwch_7d2e4f10-3a5b-4c6d-8e9f-1a2b3c4d5e6f",
  "canvas_id": "cwcan_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  "result_revision": 42,
  "actor_kind": "agent",
  "source_run_id": "crun_8c7b6a59-1111-4222-8333-444455556666",
  "source_external_connection_id": null,
  "change_reason": "",
  "before_after": {
    "schema_version": 2,
    "fields": [
      {
        "id": "cwnode_11111111-2222-4333-8444-555555555555",
        "kind": "node",
        "field": "meta",
        "before": {"token": "tok_old", "hash": "h1", "value": {"title": "草图 1", "intent": ""}},
        "after": {"token": "tok_new", "hash": "h2", "value": {"title": "主视觉定稿", "intent": "海报封面"}}
      }
    ]
  }
}
```

---

## api: ADD 画布命令细粒度并发与结构化冲突

### 用途与调用
- **用途**：定义 2D 画布读写接口在细粒度对象并发域升级后的请求校验规则、破坏性子树显式成员保护、`update_metadata` 省略字段语义、快照/回执新增字段，以及 409 `creative_revision_conflict` 的结构化冲突详情格式。
- **消费者**：2D 画布前端编辑器（`WorkspacePage`、`SaveQueue`、`outbox`）。
- **调用**：
  - 快照读取：`GET /api/v1/creative/canvases/{id}`
  - 命令提交：`POST /api/v1/creative/canvases/{id}/commands`（Header 必传 `Idempotency-Key` UUID）
- **权限**：`GET` 需 `creative_read`，`POST` 需 `manual_write`；画布属于当前账号且项目未归档。

### 请求
在既有 `CommandCreativeCanvasRequest` 封套与各 `CreativeCanvasCommandPayload` 基础上作如下兼容调整：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `payload.expected_topology_revision`（适用于 `add_node`（含单命令入口）、`batch`、`save_prompt`、`reuse_version_prompt`） | body | `CreativeRevision` | 否 | 否 | 新客户端可省略 | 兼容保留字段：对非破坏性操作或已携带 `expected_member_ids` 的新客户端不再以此粗锁拒绝；**对未携带 `expected_member_ids` 且传了本字段的旧客户端破坏性/子树命令，保留原保守拓扑校验** |
| `payload.read_set[].meta_revision` | body | `CreativeRevision` | 否（新客户端 `update_metadata` 及破坏性删除必传） | 否 | 省略时对 `update_metadata` 仅当 `read_set.data_revision == node.data_revision && node.meta_revision == node.data_revision` 才允许兼容回落，否则报 409 | 节点期望的元数据域修订号（`kind = "node"` 有效） |
| `payload.read_set[].prompt_revision` | body | `CreativeRevision` | 否（新客户端删除含提示词节点时必传） | 否 | 省略时不校验提示词草稿修订 | 节点关联提示词草稿的期望修订号（`kind = "node"` 有效），防止删除刚被改过提示词的节点 |
| `payload.actions[].expected_member_ids`（适用于 `remove_nodes`、`ungroup_nodes`、`duplicate_selection`） | body | string[] | 否（新客户端含分组/子树操作必传） | 否 | 省略时回落到旧客户端 `expected_topology_revision` 保守保护 | 创作者确认操作时看见的完整预期受影响后代节点 ID 集合（含所有嵌套子组后代），服务端行锁内校验当前实际后代集合与之完全一致 |
| `payload.actions[].intent`（适用于 `update_metadata`） | body | string | 否 | 否 | **省略时保留节点原有 `intent`，显式传 `""` 才清空** | 修复原后端省略即清空与前端投影不一致的漂移问题 |

其余既有命令字段（`actions[]`、`read_set[].placement_revision`、`read_set[].data_revision`、`read_set[].revision`、`expected_draft_revision` 等）语义保持，校验按 `patterns: 2D 画布对象级并发与人机协同规则` 执行。

### 成功响应
1. **`GET /api/v1/creative/canvases/{id}`（200 OK）新增字段**：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `nodes[].meta_revision` | `CreativeRevision` | 是 | 否 | 节点当前元数据域修订号 |
| `object_states[].meta_revision` | `CreativeRevision` | `kind = "node"` 时返回 | 否 | 节点在身份表中的元数据域修订号 |
| `changes[].actor_kind` | string 枚举：`photographer` \| `agent` \| `external_agent` \| `system` | 是 | 否 | 该变更记录的实际执行者 |
| `changes[].source_run_id` | string | 是 | 是 | 来源内置助手运行 ID（同步 `agent` 写或助手触发的 `system` 后台落盘），其余为 `null` |
| `changes[].source_external_connection_id` | string | 是 | 是 | 来源外部助手连接 ID，其余为 `null` |
| `changes[].actor_display_name` | string | 否（存在外部连接归属时必返） | 否 | 外部助手宿主展示名（如 `"Claude Code"`），连接断开后仍保留 |

2. **`POST /api/v1/creative/canvases/{id}/commands`（200 OK）新增回执字段**：
   - `object_results[].meta_revision`（`CreativeRevision`，`kind = "node"` 时返回）
   - `CreativeNodeCommandResult.meta_revision`（`CreativeRevision`，节点单命令回执补充）

### 失败响应
409 `creative_revision_conflict` 的 `error.details` 扩展为 `CreativeCanvasConflictDetails`（加入 `ErrorDetails` `oneOf` 列表）：

| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 409 | `creative_revision_conflict` | 目标对象的存在性、并发域修订号（`placement` / `meta` / `data` / `prompt` / `relations`）或破坏性子树预期成员闭包与当前状态不符，且不符合服务端严格纯高度合并条件 | 解析 `details.conflicts`：若全部 `auto_rebase_safe = true` 可自动重读快照并 rebase 重试；否则按场景转入局部非阻塞裁决 |
| 400 | `validation_failed` | 参数非法、父子成环、重复边、边/提示词共同成环等 | 修正载荷，不可原样重试 |
| 404 | `not_found` | 画布不存在、不属于当前账号，或目标对象已不存在 | 退出画布或按目标已删流程处理 |
| 409 | `idempotency_conflict` | 同一 `Idempotency-Key` 载荷不一致 | 公共约定 |
| 422 | `creative_size_limit` | 单批动作超 100 或牵动受影响对象超 100 | 缩小操作范围 |
| 503 | `creative_commit_unknown` | 事务提交结果未知 | 保留原操作与 `Idempotency-Key` 重查 |

`CreativeCanvasConflictDetails` 结构：

| 字段路径 | 类型/格式 | 必返 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `canvas_revision` | `CreativeRevision` | 是 | 否 | 发生冲突时画布的最新修订号 |
| `conflicts` | array（1–50 项） | 是 | 否 | 逐项冲突明细 |
| `conflicts[].object_kind` | string：`node` \| `edge` \| `input` \| `version` \| `prompt` | 是 | 否 | 冲突对象类别 |
| `conflicts[].object_id` | string | 是 | 否 | 冲突对象 ID（`prompt` 冲突时为所属节点 ID） |
| `conflicts[].object_title` | string | 是 | 否 | 节点当前标题（已删除取删除前标题或空串），供前端直出提示 |
| `conflicts[].domain` | string：`existence` \| `placement` \| `meta` \| `data` \| `relations` \| `prompt` | 是 | 否 | 发生冲突的并发域 |
| `conflicts[].expected_revision` | `CreativeRevision` | 是 | 是 | 请求方期望的版本（存在性/成员闭包校验或期望不存在时为 `null`） |
| `conflicts[].current_revision` | `CreativeRevision` | 是 | 是 | 服务端当前版本（对象已不存在时为 `null`） |
| `conflicts[].actor_kind` | string：`photographer` \| `agent` \| `external_agent` \| `system` | 是 | 否 | 最近推进该域的执行者类型（日志已超期清理时回落为 `"photographer"` 且 `change_reason = "unknown_expired"`，前端显示「较早更新」） |
| `conflicts[].source_run_id` | string | 是 | 是 | 来源内置助手运行 ID（无则为 `null`） |
| `conflicts[].source_external_connection_id` | string | 是 | 是 | 来源外部助手连接 ID（无则为 `null`） |
| `conflicts[].actor_display_name` | string | 否（存在外部连接归属时必返） | 否 | 外部助手宿主展示名 |
| `conflicts[].change_reason` | string | 是 | 否 | 最近写入原因（如 `""`、`"auto_fit_size"`、`"generation_publish"`、`"unknown_expired"`） |
| `conflicts[].auto_rebase_safe` | boolean | 是 | 否 | 是否属于前端可安全重读并自动 rebase 的非语义冲突 |

### 交互规则
- **原子与幂等**：整批命令全成功或全回滚；同 `Idempotency-Key` 优先原样重放原回执。
- **区间严格的纯高度无损合并**：当 `move_node` / `move_nodes` 仅改变位移且 `placement_revision` 落后时，服务端核对从期望版本到当前版本的**整个落后区间**内该节点在 `creative_changes` 中的全部 `placement` 变更——仅当每一笔变更均严格仅改变了 `height`（`parent_id`、`x`、`y`、`width`、`z_order` 全部未变，自动排除极长图 `height > 100000` 触发等比缩宽及中间 `resize`/`reparent`）时，行锁内保留最新 `height` 应用新位置并返回 200；否则返回 409。
- **文案诚实性**：`actor_kind = "photographer"` 单独不能证明来自其他浏览器窗口，服务端错误 `message` 与前端展示表述为「「<标题>」刚被更新」而非硬编码「其他窗口」。
- **不适用**：分页、限流变更（沿用既有单批最多 100 动作 / 牵动最多 100 对象上限）。

### 调用示例
请求（仅修改节点标题，省略 `intent` 保留原值，携带 `meta_revision`）：
```http
POST /api/v1/creative/canvases/cwcan_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/commands
Authorization: Bearer <token>
Idempotency-Key: 3a9d8b7c-1234-4567-89ab-cdef01234567
Content-Type: application/json
```
```json
{
  "operation_id": "3a9d8b7c-1234-4567-89ab-cdef01234567",
  "client_created_at": "2026-12-05T00:15:00Z",
  "payload": {
    "type": "batch",
    "read_set": [
      {
        "kind": "node",
        "id": "cwnode_11111111-2222-4333-8444-555555555555",
        "meta_revision": "3"
      }
    ],
    "actions": [
      {
        "type": "update_metadata",
        "node_id": "cwnode_11111111-2222-4333-8444-555555555555",
        "title": "封面主图"
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "change_id": "cwch_9b8a7c6d-1111-4222-8333-444455556666",
  "result_revision": "43",
  "before_topology_revision": "12",
  "result_topology_revision": "12",
  "object_results": [
    {
      "kind": "node",
      "id": "cwnode_11111111-2222-4333-8444-555555555555",
      "is_live": true,
      "placement_revision": "5",
      "meta_revision": "4",
      "data_revision": "6"
    }
  ],
  "created_ids": [],
  "removed_ids": [],
  "id_mapping": {},
  "omitted_reference_ids": []
}
```
失败响应（409 — 助手刚改过同一节点标题）：
```json
{
  "error": {
    "code": "creative_revision_conflict",
    "message": "助手刚修改了「主视觉定稿」",
    "details": {
      "canvas_revision": "43",
      "conflicts": [
        {
          "object_kind": "node",
          "object_id": "cwnode_11111111-2222-4333-8444-555555555555",
          "object_title": "主视觉定稿",
          "domain": "meta",
          "expected_revision": "3",
          "current_revision": "4",
          "actor_kind": "agent",
          "source_run_id": "crun_8c7b6a59-1111-4222-8333-444455556666",
          "source_external_connection_id": null,
          "change_reason": "",
          "auto_rebase_safe": false
        }
      ]
    }
  }
}
```

### 兼容与变更
- **安全兼容扩展**：新客户端采用细粒度 `read_set` 与 `expected_member_ids`；旧客户端破坏性命令保留 `expected_topology_revision` 保守门禁，旧客户端 `update_metadata` 仅在 `meta_revision == data_revision` 时安全回落防静默丢改名；同步更新 `api/openapi.yaml` 并提交 Go/TS 生成物。

---

## patterns: ADD 2D 画布对象级并发与人机协同规则

- **约定**：
  1. **对象/域 CAS 与破坏性子树显式闭包保护**：2D 画布不得因画布级 `topology_revision` 拒绝目标无交集的新增/连线/修改操作；结构安全由 `lockProject` → `lockCanvas` 锁序、对象/域 CAS、编解组/重挂祖先坐标系校验、最终图 DFS 无环检查（含边与提示词输入引用），以及破坏性子树操作（`remove_nodes`/`ungroup_nodes`/`duplicate_selection`）校验客户端确认的完整预期后代闭包与受保护域版本共同保证。
  2. **五域分离、`intent` 省略保留与兼容安全**：节点字段划分为 `existence`、`placement`、`meta`（`title`、`intent`）、`data`、`relations`，提示词走 `prompt` 域。仅改标题不得推进 `data_revision` 或阻断生成发布，且省略 `intent` 保留原值；旧客户端缺少新保护字段时不削弱原有安全门禁。
  3. **派生布局不扩散冲突且区间合并严格受限**：`expandGroups` 在 `minX == 0 && minY == 0` 时不得给未移动兄弟加 `placement` 读集要求，`publish` 与 `image_edit` 在 `fitMediaSize` 后必须补齐 `expandGroups`；纯位移自动合并仅在落后区间内全部 `placement` 变更严格仅改 `height` 时生效。
  4. **编辑时基线冻结、统一确认规则与零幽灵写入**：前端在编辑开始或意图入队时冻结语义目标、期望域版本与撤销目标，SSE 刷新绝不改写已入队基线；仅回执完整的纯操作走乐观投影，派生布局/新版本/新边/图片编辑统一等待权威快照达到回执修订；渲染期清理展示绝不判脏或自动保存。
  5. **单一权威归属源与助手礼让**：`creative_changes` 为唯一写入者归属权威源，解耦实际执行者 `actor_kind` 与来源 `source_run_id` / `source_external_connection_id`；助手不得盲目重试覆盖，须基于读取基线礼让创作者并复用既有可读性与外发同意权限。
- **为什么**：把「编辑者当时看见什么」「事务实际改变什么」「恢复会撤掉谁的哪几笔变化」锚定在明确不变量上，才能同时消除单窗口自冲突、杜绝静默覆盖并守住数据安全红线。
- **不适用于**：挂在画布节点背后的独立文档内部编辑（如 3D 场景、策划文档），它们继续遵循 `patterns: 文档类型端口` 与 `creativedocument` 的单元模型。
- **例子**：`backend/internal/creativecanvas/graph_commands.go`、`backend/internal/platform/creativegraph/state.go`、`frontend/src/creative-canvas/editor/queue.ts`。

---

## api: ADD 助手画布基线写入与变更摘要

### 用途与调用
- **用途**：使内置助手与外部助手（MCP）在读写 2D 画布时具备基线感知与创作者礼让能力：读取画布时获知本页观察修订与「自上次写入后他人对画布做了什么」，写入画布时基于读到的版本校验冲突，绝不盲目覆盖创作者已落盘修改。
- **消费者**：内置创意助手运行（`creativeagent` 工具调用）、外部助手连接（经 `creativemcp` 调用同一工具核心；注：外部画布写工具须在 C2 归属列落地后开放）。
- **调用**：领域工具 `read_canvas`（内置由对话定位画布并接受 `offset`/`limit`，外部另带 `canvas_id`）、`edit_canvas`、`set_node_prompt`（经 `creativeagent` 统一工具层调用）。
- **权限**：沿用内置运行准入（`agent_start` + 外发同意）与外部助手 OAuth Bearer 鉴权及账号隔离边界；所有返回文本摘要均复用 `access.readable` 与外发同意/截断逻辑。

### 请求
1. `read_canvas`：保持既有分页与定位参数（内置 `offset`/`limit`；外部 `canvas_id`/`offset`/`limit`）。
2. `edit_canvas` 与 `set_node_prompt` 新增参数：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `based_on_revision` | tool argument | `CreativeRevision` 十进制数字字符串（入参宽容接受数字字符串或正整数，与 `scene_tools.go` 一致） | 是 | 否 | 缺失返回工具参数拒绝，提示先调用 `read_canvas` | 助手本次编辑所依据的画布修订号，须满足 `1 <= based_on_revision <= current_revision` |

### 成功响应
1. **`read_canvas` 响应增量**：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `revision` | `CreativeRevision`（十进制字符串） | 是 | 否 | 本页读取到的画布当前修订号（分页读取时每页带各自观察修订），供模型作为后续写工具的 `based_on_revision` |
| `changes_since_last_write` | object | 仅当本对话运行集合（内置助手）或本外部连接（外部助手）曾写过该画布、且之后有其他写入者改动过画布时返回 | 是 | 结构：`{canvas_id, since_revision: CreativeRevision, revision: CreativeRevision, lines: string[], more?: integer}`，按可读中文行汇总谁增删改了哪些节点与提示词（最多 30 行，文本预览遵守外发同意权限） |

2. **`edit_canvas` / `set_node_prompt` 写入成功或冲突回报**：
   - 成功时返回 `status: "succeeded"` 与既有回执字段及最新十进制字符串 `revision`（模型下一次顺序调用应将该 `revision` 作为新的 `based_on_revision`）；
   - 命中基线冲突时返回工具级结构化冲突结果（不写入画布，不作为系统崩溃错误）：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `status` | string | 是 | 否 | 固定为 `"conflict"` |
| `message` | string | 是 | 否 | 面向模型的明确说明：目标节点已被其他方或并行操作修改，本次未覆盖，请结合最新状态决定是否以新 `revision` 重试 |
| `revision` | `CreativeRevision`（十进制字符串） | 是 | 否 | 画布当前最新修订号（新基线） |
| `conflicts` | array（1–30 项） | 是 | 否 | 每项：`{node_id, node_title, domain, changed_by, current}`，其中 `changed_by` 为 `"photographer"` / `"agent"` / `"external_agent"` / `"system"`，`current` 为经 `access.readable` 与外发同意/截断过滤后的当前状态摘要（已删为 `null`，无文本外发权时隐去正文） |
| `changes_since` | object | 是 | 否 | 自 `based_on_revision` 至最新 `revision` 期间的变更摘要（同 `changes_since_last_write` 结构，修订号均为十进制字符串） |

### 失败响应
| 失败信号 | 业务错误码/提示类型 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 工具拒绝（`refuseTool`） | 参数校验错误 | 缺少 `based_on_revision` 或越界（`< 1` 或 `> current_revision`） | 模型先调 `read_canvas` 取最新修订号后再写 |
| 工具拒绝（`refuseTool`） | 跨度过大 | `based_on_revision` 之后累计变更超过 2000 条 | 模型重新调 `read_canvas` 读取最新全量状态 |
| `not_found` | `not_found` | 画布或节点不存在、不属于当前账号或无 `canvas_metadata` 外发同意 | 核对 ID，停止重试 |

### 交互规则
- **幂等重放优先**：若同一工具调用/操作键已成功提交过，直接重放原回执，先于一切新基线检查。
- **顺序写推进、并行写受保护**：顺序调用每次使用上次**回执返回的 `revision`** 作为新 `based_on_revision`，天然不自撞；**不再**因 `source_run_id` 或长期 `source_external_connection_id` 相同而无条件跳过 CAS——若同一运行或同一外部连接基于同一旧基线并行发起两条修改同一 `(object_id, domain)` 的绝对写入，后到者必被拦并返回最新 `revision`，防止自我覆盖；无交集对象或不同域并行写照常放行。
- **异步采用基线**：助手发起的后台生成/压缩/导出任务在受理时冻结目标节点基线并在采用事务内复核，落盘时保留 `source_run_id` / `source_external_connection_id`。
- **彻底取消盲目覆盖重试**：移除 `canvas_tools.go` 中重读快照重建绝对意图并覆盖的 `applyOnce` 逻辑。

### 调用示例
助手基于修订 `"42"` 尝试改写节点提示词，而创作者刚在修订 `"43"` 改过同一提示词：
```json
{
  "node_id": "cwnode_11111111-2222-4333-8444-555555555555",
  "based_on_revision": "42",
  "text": "赛博朋克雨夜逆光人像"
}
```
返回结构化冲突（礼让创作者，不覆盖，修订号统一十进制字符串）：
```json
{
  "status": "conflict",
  "message": "节点「主视觉定稿」的提示词在你读取之后已被摄影师修改，本次写入未生效。请阅读当前内容后再决定如何调整，并用新的 revision 重试。",
  "revision": "43",
  "conflicts": [
    {
      "node_id": "cwnode_11111111-2222-4333-8444-555555555555",
      "node_title": "主视觉定稿",
      "domain": "prompt",
      "changed_by": "photographer",
      "current": {
        "draft_revision": "7",
        "text": "暖调黄昏逆光人像，保留胶片颗粒",
        "model_key": "flux-pro"
      }
    }
  ],
  "changes_since": {
    "canvas_id": "cwcan_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    "since_revision": "42",
    "revision": "43",
    "lines": [
      "摄影师修改了节点「主视觉定稿」的提示词"
    ]
  }
}
```

### 兼容与变更
- **工具契约对齐**：修订号响应统一使用十进制字符串以对齐全仓 `CreativeRevision` 契约；与 `creative-mcp-server` 约定先落 C2 归属列再开放外部 2D 画布写工具，避免无署名历史写入被误回填为摄影师。

---

## architecture: ADD 画布人机协同与同步架构

### 职责与边界
- **2D 创作画布协同闭环**（`creativecanvas` + `creativegraph` + `creativeagent` + `realtime` + `frontend/src/creative-canvas`）：
  - 后端以 `lockProject` → `lockCanvas` 串行化同画布事务，以对象五域（`existence`/`placement`/`meta`/`data`/`relations`）加 `prompt` 域及破坏性子树显式成员闭包作为细粒度乐观并发单元，并以 `creative_changes` 为唯一归属权威源记录实际执行者（`actor_kind`）与来源（`source_run_id` / `source_external_connection_id`）。
  - 实时通道对无游标失效流在 15 秒心跳仅做权限复核与注释保活、仅在建连/重连与真实 `pg_notify` 推送 `invalidate`，既消除空闲重拉风暴又零破坏保留跨画布场景任务、后台工具卡片与 2D 文档摘要消费链。
  - 前端采用「单飞防乱序刷新 + 收紧投影边界的统一确认规则 + 编辑/入队时基线冻结 + 单发送槽传递依赖闭包暂存」模型：非语义冲突在重试上限内自动 rebase；真实语义冲突仅暂存受影响批次及其传递依赖闭包并按场景裁决，独立意图越过继续发送，画布持续可编辑。
  - 内置与外部助手画布写工具共享基于十进制字符串 `based_on_revision` 的冲突礼让与经外发权限过滤的变更摘要能力，区分顺序推进与并行 CAS。
  - 个人撤销与助手本轮运行恢复共享同一套服务端逐域链连续性校验、逆变换、授权复核（`validateContent`）与单事务 100 对象安全护栏。
- **3D 场景同步协同对齐**（`frontend/src/creative-scene/state/sync.ts`、`panels/ConflictPrompt.tsx`）：
  - 与 2D 画布共享同一人机协同原则：以「已接受权威快照修订 ≥ 回执修订」控制版本跳跃后的恢复发送，支持安全集合冲突多次自动 rebase（严格保留删除遇层级变化需创作者确认规格），并按冲突单元对应修订解析真实写入者署名。
- **依赖约束**：`creativecanvas` 不导入 `creativescene`、`creativemedia`、`creativeagent`、`platform/oauth` 或 `gin`；外部连接展示名由 `httpapi` 通过只读函数端口注入。

---

## api: ADD 画布个人撤销边界

### 用途与调用
- **用途**：保证 2D 画布的 `undo` / `redo` 命令严格仅撤销或重做创作者本人的历史改动，防止旧客户端或误操作撤回内置助手、外部助手或系统写入，并确保个人撤销窗口不被助手高频写入挤掉。
- **消费者**：2D 画布前端撤销/重做快捷键（`Cmd+Z` / `Cmd+Shift+Z`）与顶栏撤销按钮。
- **调用**：`POST /api/v1/creative/canvases/{id}/commands`（`payload.type = "undo" | "redo"`，Header 必传 `Idempotency-Key` UUID）。
- **权限**：`manual_write`；画布属于当前账号且未归档。

### 请求
沿用既有 `CreativeUndoPayload`（前端在按键入队时即固定 `change_id` / `change_group_id` 与对应 `read_set`，不在发送时重选，单次按键最多执行一个清晰标识的动作）：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `payload.type` | body | string：`undo` \| `redo` | 是 | 否 | 无 | 撤销或重做 |
| `payload.change_id` | body | string | 与 `change_group_id` 二选一 | 否 | — | 要撤销/重做的单条变更 ID（`cwch_...`） |
| `payload.change_group_id` | body | string | 与 `change_id` 二选一（`redo` 禁止使用） | 否 | — | 要整体撤销的变更组 ID |
| `payload.read_set` | body | `CreativeGraphRead[]` | 是 | 否 | 无 | 入队时冻结的受影响对象读集 |

### 成功响应
HTTP `200 OK`，响应结构完全沿用既有 `CreativeChangeResult`（`change_id`、`result_revision`、`object_results` 等），产生的新逆向变更记为 `actor_kind = "photographer"`。

### 失败响应
| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 409 | `creative_undo_forbidden` | 目标 `change_id`（或 `change_group_id` 内任一条记录）的 `actor_kind != "photographer"`（属于内置助手、外部助手或系统） | 不可重试；从本地个人撤销栈移除并按真实来源提示（内置助手引导至本轮改动清单；外部助手仅提示来自外部助手 `<宿主名>`，不误导向内置清单） |
| 409 | `creative_revision_conflict` | 目标变更之后的同一对象同域头部已被其他写入者推进，附带 `CreativeCanvasConflictDetails` 标明真实写入者 | 仅当确认是同域历史头被修改时跳过该步并按真实写入者轻提示，不覆盖对方改动；若仅是本地读集版本过期则自动同步 |
| 409 | `creative_operation_expired` | 变更记录已超过 30 天保留期（沿用既有 `creativeops.ErrExpired` 映射） | 明确提示该历史步骤已过期，不与他方修改混淆 |
| 403 | `creative_usage_denied` | 恢复的旧内容修订授权已被撤销不可展示（沿用既有 `validateContent` 校验） | 提示原素材已不可用，无法撤销 |
| 404 | `not_found` | 画布或目标变更不存在、不可逆或不属于当前账号 | 停止重试 |

### 交互规则
- **独立个人历史窗口**：快照查询 `creative_changes` 时先按 `actor_kind = 'photographer'` 过滤再截取最近 100 条可逆记录，保证助手高频写入绝不会挤掉本人可撤销历史；同账号其他标签页的手动操作同属 `photographer`。
- **存量兼容与提示词边界**：切换点前历史统一回填为 `photographer`（界面不宣称识别出迁移前的真实历史作者）；提示词保存保持 `reversible = false` 不混入画布 `Cmd+Z` 栈。
- 不适用：分页（单步撤销命令）。

### 调用示例
客户端尝试撤销一条由内置助手写入的 `change_id`：
```json
{
  "operation_id": "6f5e4d3c-2b1a-4f9e-8d7c-6b5a4f3e2d1c",
  "client_created_at": "2026-12-05T00:20:00Z",
  "payload": {
    "type": "undo",
    "change_id": "cwch_7d2e4f10-3a5b-4c6d-8e9f-1a2b3c4d5e6f",
    "read_set": []
  }
}
```
失败响应（409）：
```json
{
  "error": {
    "code": "creative_undo_forbidden",
    "message": "只能撤销你自己的画布操作；助手的改动请在助手面板的本轮改动清单中回退"
  }
}
```

### 兼容与变更
- **行为收紧（已由 Owner 批准）**：沿用既有撤销路由、载荷与 `creative_operation_expired` 错误码，新增 `creative_undo_forbidden` 与结构化冲突详情；新版前端按独立个人窗口过滤并入队固定目标，正常操作不会触发跨作者拒绝。

---

## api: ADD 读取运行的画布改动

### 用途与调用
- **用途**：查询某次内置助手运行对指定 2D 画布造成的全部已提交净改动条目（涵盖同步工具写与该运行触发的后台发布/导入，以及运行失败前已提交的写入），经服务端逐域链连续性校验计算当前是否可安全恢复、耦合依赖与受影响对象规模，驱动助手面板「本轮画布改动清单」卡片渲染。
- **消费者**：助手面板 `CanvasRunChanges` 组件。
- **调用**：`GET /api/v1/creative/canvases/{id}/run-changes?run_id=<run_id>`，响应 `application/json`。
- **权限**：`creative_read`；画布与 `run_id` 均属于当前账号。

### 请求
| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `id` | path | string | 是 | 否 | 缺失报错 | 画布 ID |
| `run_id` | query | string | 是 | 否 | 缺失返回 400 | 内置助手运行 ID（`crun_...`） |

无请求体。

### 成功响应
HTTP `200 OK`：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `run_id` | string | 是 | 否 | 查询的助手运行 ID |
| `canvas_id` | string | 是 | 否 | 目标画布 ID |
| `canvas_revision` | `CreativeRevision` | 是 | 否 | 读取清单时的画布当前修订号 |
| `change_ids` | string[] | 是 | 否 | 该运行（`source_run_id = run_id`）写出的变更 ID 列表（`cwch_...`，按 `result_revision` 升序）；未改过该画布或已全被清理时为空数组 |
| `entries` | array | 是 | 否 | 净改动条目列表（仅当本轮新建且本轮删除且依赖闭包净空时自动折叠不列出） |
| `entries[].entry_id` | string | 是 | 否 | 条目稳定键（节点条目为 `node:<node_id>`；独立连线条目为 `edge:<edge_id>`），供 `restore_run_changes` 引用 |
| `entries[].target_kind` | string：`node` \| `edge` | 是 | 否 | 条目对象类型 |
| `entries[].target_id` | string | 是 | 否 | 节点 ID 或连线 ID |
| `entries[].title` | string | 是 | 否 | 节点当前标题（已删节点取运行前原名；连线取 `"源节点 → 目标节点"` 摘要） |
| `entries[].parent_title` | string | 否（节点处于分组或被删前处于分组时返回） | 否 | 所在或原所在父分组标题，供已删节点展示上下文预览 |
| `entries[].node_type_key` | string | `target_kind = "node"` 时返回 | 否 | 节点类型（如 `core.text`、`core.image`、`core.scene`） |
| `entries[].change` | string：`added` \| `removed` \| `modified` | 是 | 否 | 相对本轮运行前的净变化类型 |
| `entries[].domains` | string[] | 是 | 否 | 涉及的并发域列表（`existence`/`placement`/`meta`/`data`/`relations`/`prompt`） |
| `entries[].scope_summary` | string | 是 | 否 | 面向创作者的可读恢复范围说明（如「移除本轮新增图片节点」「恢复标题与提示词至本轮前」「切回本轮前选中版本，保留已生成产物且不退回额度」） |
| `entries[].affected_objects` | integer | 是 | 否 | 恢复该条目预计牵动的图对象数量（含关联版本、输入、连线），用于校验单事务 100 对象上限 |
| `entries[].coupled_entry_ids` | string[] | 是 | 否 | 与本条目存在层级/端点强耦合、必须一并恢复的关联 `entry_id` 列表（无耦合时为空数组） |
| `entries[].restorable` | boolean | 是 | 否 | 当前是否可安全恢复（已通过逐域链连续性、新建依赖与内容授权校验） |
| `entries[].expected_token` | string | `restorable = true` 时必返 | 是 | 服务端计算的当前校验指纹，提交恢复时原样回传用于并发保护；不可恢复时为 `null` |
| `entries[].blocked` | object | `restorable = false` 时必返，可恢复时为 `null` | 是 | 不可恢复原因：`{reason, actor_kind?, actor_display_name?, revision?}`；`reason` 枚举：`changed_by_others`（运行中途或运行后被他方插写，破坏逐域链连续性）、`has_dependent_edits`（本轮新建节点已被他方添加提示词/连线/版本/子成员）、`execution_active`（节点当前有运行中的生成任务）、`content_unavailable`（恢复所需旧媒体内容已撤权不可展示）、`expired`（超出 30 天保留期）、`already_restored`（已恢复至运行前状态） |
| `restorable_count` | integer | 是 | 否 | 当前可恢复的条目数（为 0 时前端禁用一键恢复；部分可恢复时按钮文案标明「恢复可恢复的 N 项，保留 M 项」） |
| `total_restorable_affected_objects` | integer | 是 | 否 | 一次性恢复全部可恢复条目预计牵动的受影响对象总数 |
| `batch_restore_limit_exceeded` | boolean | 是 | 否 | 当 `total_restorable_affected_objects > 100` 时为 `true`，提示创作者无法单批一键全部恢复，引导逐项或分批恢复 |

### 失败响应
| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | 缺少 `run_id` | 修正参数 |
| 422 | `creative_size_limit` | 该运行在目标画布写出的变更记录超过 500 条 | 提示改动过多请在画布手动调整 |
| 404 | `not_found` | 画布或运行不存在，或任一资源不属于当前账号 | 隐藏清单卡片 |

### 交互规则
- **逐域链连续性保护**：服务端对每个 `(对象, 域)` 依次验证本轮内 `prev.After == next.Before` 再验证 `last.After == currentHead`，杜绝首末折叠静默抹掉运行中途的创作者修改。
- **纯只读与实时刷新**：可安全重复调用；前端在画布 `canvas_revision` 推进或该运行触发的后台任务完成时按需节流刷新。
- **不适用**：分页（受 500 条变更上限约束，整页返回）。

### 调用示例
```http
GET /api/v1/creative/canvases/cwcan_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/run-changes?run_id=crun_8c7b6a59-1111-4222-8333-444455556666
Authorization: Bearer <token>
```
成功响应（200）：
```json
{
  "run_id": "crun_8c7b6a59-1111-4222-8333-444455556666",
  "canvas_id": "cwcan_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  "canvas_revision": "45",
  "change_ids": [
    "cwch_7d2e4f10-3a5b-4c6d-8e9f-1a2b3c4d5e6f",
    "cwch_8e3f5a21-4b6c-4d7e-9f0a-2b3c4d5e6f70"
  ],
  "entries": [
    {
      "entry_id": "node:cwnode_11111111-2222-4333-8444-555555555555",
      "target_kind": "node",
      "target_id": "cwnode_11111111-2222-4333-8444-555555555555",
      "title": "主视觉定稿",
      "node_type_key": "core.image",
      "change": "modified",
      "domains": ["meta", "prompt"],
      "scope_summary": "恢复节点标题与提示词至本轮前状态",
      "affected_objects": 1,
      "coupled_entry_ids": [],
      "restorable": true,
      "expected_token": "rchk_a1b2c3d4e5f6",
      "blocked": null
    },
    {
      "entry_id": "node:cwnode_22222222-3333-4444-8555-666666666666",
      "target_kind": "node",
      "target_id": "cwnode_22222222-3333-4444-8555-666666666666",
      "title": "灯光参考",
      "node_type_key": "core.text",
      "change": "modified",
      "domains": ["placement"],
      "scope_summary": "恢复节点位置至本轮前状态",
      "affected_objects": 1,
      "coupled_entry_ids": [],
      "restorable": false,
      "expected_token": null,
      "blocked": {
        "reason": "changed_by_others",
        "actor_kind": "photographer",
        "revision": "45"
      }
    }
  ],
  "restorable_count": 1,
  "total_restorable_affected_objects": 1,
  "batch_restore_limit_exceeded": false
}
```
失败响应（404）：
```json
{"error": {"code": "not_found", "message": "画布或运行不存在"}}
```

### 兼容与变更
- 首次定义，无已有消费者迁移；同步注册到 `api/openapi.yaml` 并生成 Go/TS 类型。

---

## api: ADD 恢复运行的画布改动

### 用途与调用
- **用途**：与个人撤销共用同一服务端逐域链连续性校验与逆变换引擎，将某次内置助手运行对 2D 画布的指定条目（「恢复这一处」）或全部当前可恢复条目（「恢复可恢复的 N 项」）原子恢复至该轮运行前的状态，同时严格保护运行中途及运行后的他方改动不被覆盖。
- **消费者**：助手面板 `CanvasRunChanges` 组件。
- **调用**：`POST /api/v1/creative/canvases/{id}/commands`（`payload.type = "restore_run_changes"`，Header 必传 `Idempotency-Key` UUID）。
- **权限**：`manual_write`；画布与 `run_id` 均属于当前账号且项目未归档。

### 请求
`CommandCreativeCanvasRequest.payload` 新增 `CreativeRestoreRunChangesPayload` 分支：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `payload.type` | body | string | 是 | 否 | 无 | 固定 `"restore_run_changes"` |
| `payload.run_id` | body | string | 是 | 否 | 无 | 要回退的内置助手运行 ID |
| `payload.entries` | body | array（1–100 项） | 是 | 否 | 无 | 要恢复的条目集合（若条目含 `coupled_entry_ids`，耦合项须在同批内一并传入；总牵动受影响对象数受底层 100 对象护栏约束） |
| `payload.entries[].entry_id` | body | string | 是 | 否 | 无 | 来自 `GET /run-changes` 的 `entry_id`（不得重复） |
| `payload.entries[].expected_token` | body | string | 是 | 否 | 无 | 来自 `GET /run-changes` 的 `expected_token`，在行锁内二次核对确保读后未被并发修改 |

### 成功响应
HTTP `200 OK`，返回 `CreativeRestoreRunChangesResult`（加入 `POST /commands` 响应 `oneOf`）：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `change_id` | string | 是 | 否 | 本次恢复写入的新变更 ID（`cwch_...`，`actor_kind = "photographer"`、`change_reason = "run_restore"`） |
| `result_revision` | `CreativeRevision` | 是 | 否 | 恢复后的画布最新修订号 |
| `restored_entry_ids` | string[] | 是 | 否 | 实际已恢复的 `entry_id` 列表 |
| `object_results` | `CreativeGraphObjectResult[]` | 是 | 否 | 受影响对象的最新状态（含 `meta_revision`） |
| `created_ids` | string[] | 是 | 否 | 因撤销删除而重新恢复的节点/边 ID |
| `removed_ids` | string[] | 是 | 否 | 因撤销新增而移除的节点/边 ID |

### 失败响应
| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | `entries` 为空、重复、缺少必需的 `coupled_entry_ids`、恢复后违反图约束（如父组缺失/成环），或 `entry_id` 不属于该运行 | 刷新清单后按完整耦合集合重试 |
| 403 | `creative_usage_denied` | 恢复内容修订时被 `validateContent` 判定授权已撤销不可展示 | 刷新清单（该条目转为 `content_unavailable`），仅恢复其余项 |
| 404 | `not_found` | 画布或运行不存在，或不属于当前账号 | 停止重试 |
| 409 | `creative_revision_conflict` | 任一请求恢复的条目在读取清单后已被修改（`expected_token` 失效）、破坏连续性、新增依赖编辑或进入 `execution_active`；返回 `CreativeCanvasConflictDetails` 指明冲突对象与写入者 | 刷新 `GET /run-changes` 清单，提示已变更为受保护项，仅对其余可恢复项重试 |
| 409 | `creative_operation_expired` | 目标运行对应变更已超 30 天保留期（沿用既有 `creativeops.ErrExpired` 映射） | 提示记录已过期 |
| 409 | `idempotency_conflict` | 公共约定 | — |
| 422 | `creative_size_limit` | 请求恢复集合牵动的受影响图对象超过单事务 100 上限 | 提示改用逐项或分批恢复 |

### 交互规则
- **全有或全无原子事务与复用逆变换**：同一请求内的所有 `entries` 在单个 `lockProject` → `lockCanvas` 事务内复核连续性、图不变量（无环、重复边、输入槽、父组）与 `validateContent` 授权后应用逆变换；任一条目失效则整批回滚。
- **提示词恢复**：首次创建草稿的逆操作删除草稿行及关联 `creative_node_prompt_refs` 并同事务更新图头；修改草稿恢复写回运行前状态并**单调递增 `draft_revision`**（绝不复用旧号）；若删源节点曾连带推进其他草稿，同事务复核连带草稿连续性。
- **内容版本、文档与非计费语义**：内容版本恢复切回运行前选中版本（含恢复为空）并同步恢复 `content_revision_id`、固定/跟随配置与节点尺寸（保留已落盘产物、不退回已扣生图/压缩额度）；文档节点撤销仅移除画布挂载，保留文档自身生命周期；内容可用性沿用既有 `validateContent` 授权检查，受 30 天 `creative_change_content_refs` 持有保护的未撤权内容可直接恢复。
- **幂等**：沿用 `creativeops.Executor`，同一 `Idempotency-Key` 重放原回执。
- **不适用**：分页、异步任务（单事务同步完成）。

### 调用示例
请求（恢复单个节点条目）：
```http
POST /api/v1/creative/canvases/cwcan_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/commands
Authorization: Bearer <token>
Idempotency-Key: 11223344-5566-4777-8888-9999aaaabbbb
Content-Type: application/json
```
```json
{
  "operation_id": "11223344-5566-4777-8888-9999aaaabbbb",
  "client_created_at": "2026-12-05T00:25:00Z",
  "payload": {
    "type": "restore_run_changes",
    "run_id": "crun_8c7b6a59-1111-4222-8333-444455556666",
    "entries": [
      {
        "entry_id": "node:cwnode_11111111-2222-4333-8444-555555555555",
        "expected_token": "rchk_a1b2c3d4e5f6"
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "change_id": "cwch_aaaa1111-2222-4333-8444-555566667777",
  "result_revision": "46",
  "restored_entry_ids": [
    "node:cwnode_11111111-2222-4333-8444-555555555555"
  ],
  "object_results": [
    {
      "kind": "node",
      "id": "cwnode_11111111-2222-4333-8444-555555555555",
      "is_live": true,
      "placement_revision": "5",
      "meta_revision": "5",
      "data_revision": "6"
    }
  ],
  "created_ids": [],
  "removed_ids": []
}
```
失败响应（409 — 点击前该节点刚被更新）：
```json
{
  "error": {
    "code": "creative_revision_conflict",
    "message": "「主视觉定稿」刚被更新，请刷新清单后重试",
    "details": {
      "canvas_revision": "46",
      "conflicts": [
        {
          "object_kind": "node",
          "object_id": "cwnode_11111111-2222-4333-8444-555555555555",
          "object_title": "主视觉定稿",
          "domain": "meta",
          "expected_revision": "4",
          "current_revision": "5",
          "actor_kind": "photographer",
          "source_run_id": null,
          "source_external_connection_id": null,
          "change_reason": "",
          "auto_rebase_safe": false
        }
      ]
    }
  }
}
```

### 兼容与变更
- 首次定义，扩展既有 `POST /api/v1/creative/canvases/{id}/commands` 的 `oneOf` 载荷与回执类型，不影响任何已有命令消费者；同步更新 `api/openapi.yaml` 并提交 Go/TS 生成物。
