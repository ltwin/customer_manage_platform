<!-- 本文件为 Epic `canvas-collaboration-versioning` 的目标契约增量（共 12 项，严格按批次只发布本批已实际交付验收的事实，无交叉分拆）：
- C1 交付（已交付，C2 原地 MODIFY 升级）：api: 画布实时失效通知流
- C2 交付：data: 画布并发版本域与变更归属、api: 画布命令细粒度并发与结构化冲突、api: MODIFY 画布实时失效通知流、patterns: 2D 画布对象级并发与服务端保护规则
- C3 交付：architecture: 2D 画布客户端会话与恢复
- C4 交付：api: 助手画布基线写入与变更摘要、architecture: 画布人机协同礼让与 3D 同步收口
- C5 交付：api: 画布个人撤销边界、api: 读取运行的画布改动、api: 恢复运行的画布改动、architecture: 2D 画布个人撤销与运行恢复
-->

## api: MODIFY 画布实时失效通知流

> 说明：C1（`canvas-sync-stabilize`）已将「画布实时失效通知流」基线（15 秒注释心跳静默、鉴权/权限校验、`429 realtime_stream_limit` / `503 creative_dependency_unavailable`）交付至 `.lti/contracts/api.md`。本条目由 C2 在其基础上做向后兼容增量修改，新增每订阅 2-bit 掩码作用域与回声感知 `data` 载荷并补齐角色资产通知生产端（同步更新 `api/openapi.yaml` `/events` 200 描述与 `cccv_` 样例）。

### 用途与调用
- **用途**：向打开画布页的浏览器推送画布及其关联账号级资源的失效通知，空闲期间保持注释心跳静默；同时在 `event: invalidate` 帧中携带白名单作用域、画布权威修订号与最近同步命令 `operation_id`，使新版前端 `CanvasSession` 仅在可证明安全时免除多余全图 `GET`，并零遗漏覆盖角色资产、执行态、文档摘要、场景任务与后台工具卡通知。
- **消费者**：2D 创作画布 `CanvasSession`、嵌套 3D 场景 `SceneSession`、场景任务认领器 `launcher.ts`、助手面板 `AgentPanel.tsx` / `AgentCharacterCard.tsx` / `AgentScene.tsx` / `agentActivity.ts`。
- **调用**：`GET /api/v1/creative/canvases/{id}/events`，响应媒体类型 `text/event-stream`。
- **权限**：Bearer 鉴权 + `creative_read` 能力；画布属于当前账号。每账号最多 5 条并发 SSE 连接，单连接最长 5 分钟。

### 请求
| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `id` | path | string | 是 | 否 | 缺失报错 | 目标画布 ID（形如 `cccv_...`） |

无查询参数与请求体；不使用 `Last-Event-ID`（无历史事件回放）。

### 成功响应
HTTP `200 OK`，`Content-Type: text/event-stream`。事件帧类型：
- 注释保活帧：`: heartbeat\n\n`（每 15 秒一次）。
- 权限/资源失效终结帧：`event: unavailable` + `data: {}`（发送后关闭连接）。
- 失效事件帧：`event: invalidate`，其 `data:` 行为结构化 JSON 对象：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `scope` | string 枚举：`canvas` \| `full` | 是 | 否 | `canvas` 仅用于自上次推送以来只收到白名单 8 张纯画布表且带 `canvas_id` 的版本化写入；`full` 用于建连首帧、重连、或混入任意跨资源/执行态/角色资产/文档/任务/授权/项目/账号/旧载荷通知 |
| `canvas_revision` | `CreativeRevision`（十进制字符串） | 是 | 否 | 消费该批次时在同一鉴权读快照中从 `creative_canvases.revision` 读出的当前画布水位 |
| `operation_id` | string | 仅 `scope = "canvas"` 时返回 | 是 | 同一读快照中读出的 `creative_canvases.last_operation_id`；同步命令提交为幂等 UUID，后台执行/发布或历史无记录为 `null` |

### 失败响应
建连前错误沿用公共错误信封 `ErrorEnvelope`（401 `unauthorized`、403 `forbidden`、404 `not_found`、429 `realtime_stream_limit`、503 `creative_dependency_unavailable`）；订阅期访问令牌失效直接关闭连接（EOF）以触发刷新重连；画布被删或失权发送 `event: unavailable` 后关闭。

### 交互规则
- **生产端全量覆盖与白名单作用域**：
  - 仅 8 张纯画布表（`creative_canvases`、`creative_nodes`、`creative_edges`、`creative_node_inputs`、`creative_changes`、`creative_node_prompt_drafts`、`creative_node_prompt_refs`、`creative_node_versions`）且 `target_id IS NOT NULL` 发 `Scope = "canvas"`；
  - 其余全部表（含 `creative_node_executions`、`creative_agent_tool_tasks`、`creative_agent_runs`、`creative_scene_jobs`、`creative_projects`、`creative_documents`、`creative_content_revisions`、`creative_usage_grants`、`creative_content_required_grants`、`external_agent_connections`、`accounts`）与**新增 `creative_assets` 窄条件角色资产触发器**（仅 `kind = 'character'` 且 `deleted_at`/`content_revision_id` 变化）一律发 `Scope = "full"`；后台执行/生成/发布推进画布时显式置 `last_operation_id = NULL`（哪怕 `publish.go` 持有自己的 `command.OperationID`）。
- **每订阅独立 2-bit 状态（`realtimeHub.mu` 内）**：每个订阅实例独有 `pendingScope`（`bit 0 = canvas`、`bit 1 = full`），生产者先在锁内 OR 再非阻塞唤醒，消费者按订阅原子取走本批掩码（空掩码跳过），再在同一 `CheckReadAccess` 事务内读 `(revision, last_operation_id)`。同一画布的多个浏览器订阅互不影响；建连、监听重连及未知/旧载荷一律置 `full`；读库失败关闭流后由重连首帧 `full` 兜底（若同连接重试须先还原已取位并重新唤醒）。
- **同事务双 scope 与数据库水位语义**：PostgreSQL 同事务仅折叠完全相同的 payload，不同 scope 的两条通知会按提交顺序送达，验收要求最终送达 `full`（不假设必并成一帧）；`(canvas_revision, operation_id)` 是读快照时的数据库头水位，不能证明本批全部通知都来自该 `operation_id`。
- **客户端严苛消费纪律**：仅当 `scope == "canvas"` 且 `canvas_revision <= base.revision`（或 `operation_id` 命中在途操作且 `canvas_revision == base.revision + 1` 暂缓待结算）时可跳过本次 `GET`；若 `canvas_revision > base.revision + 1` 必补读；凡 `scope == "full"`、空对象 `{}` 或无法识别载荷，必须广播 `notifyCanvasInvalidate()` 并保证发起一次**开始时间晚于该帧**的新鲜 `GET`（即使 `canvas_revision <= base.revision`）。
- **15 秒保活静默与兜底**：保持 C1 既定规则不变（心跳仅 `recheck` + `: heartbeat\n\n` 不调 `drain()`；5 分钟连接重建与前台切回兜底）。

### 调用示例
```http
GET /api/v1/creative/canvases/cccv_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/events
Authorization: Bearer <token>
Accept: text/event-stream
```
成功流式输出（首帧 `full` → 空闲静默心跳 → 单窗口纯画布写入回声 → 角色资产移入回收站或执行态变更）：
```text
event: invalidate
data: {"scope":"full","canvas_revision":"42"}

: heartbeat

event: invalidate
data: {"scope":"canvas","canvas_revision":"43","operation_id":"3a9d8b7c-1234-4567-89ab-cdef01234567"}

event: invalidate
data: {"scope":"full","canvas_revision":"43"}
```

### 兼容与变更
- **100% 向后兼容**：保持事件名 `event: invalidate` 与全部错误码不变；老客户端忽略 `data` 负载照常全量重读，新版客户端对 `{}` 或未知载荷按 `scope = "full"` 保守处理。

---

## data: ADD 画布并发版本域与变更归属

### 用途与存储角色
- **用途**：为 2D 创作画布提供五域细粒度对象并发控制、O(1) 系统高度自适应与旧客户端安全兼容水位、跨删建单调提示词版本、执行者与来源解耦的单一权威归属日志（跨进程重启不丢异步发布来源），以及个人撤销与单轮助手改动聚合/安全恢复所需权威数据底座。
- **存储**：PostgreSQL，原地扩展既有核心表 `creative_canvases`、`creative_nodes`、`creative_graph_identities`、`creative_changes`、`creative_node_prompt_drafts`、`creative_node_executions` 及触发器（迁移编号于 C2 开工时按 `backend/internal/platform/store/migrations/` 最新序号顺延，截至 2026-12-08 最新为 `0089`）。
- **对象标识**：复用既有主表主键与唯一键，全部以 `account_id` 作为隔离前缀；画布 ID 前缀 `cccv_`，变更 ID 前缀 `cwch_`。
- **角色**：
  - `creative_canvases` / `creative_nodes` / `creative_node_prompt_drafts`：当前可编辑状态的权威主数据；
  - `creative_graph_identities`：对象生命周期、五域头部、单调草稿版本、系统高度合并水位、旧客户端安全水位与每域最近变更指针的并发索引；
  - `creative_changes`：**唯一的多写入者归属权威源**、个人撤销栈与助手本轮改动清单的唯一顺序事实源（30 天保留期，联动 `creative_change_content_refs` 保护节点与提示词直接内容引用 GC）；
  - `creative_node_executions`：异步生成任务记录，受理时持久化来源运行/连接，确保进程重启后 `publish.go` 仍能准确署名。
- **所有权**：仅 `backend/internal/creativecanvas` 负责写入；所有画布写入口均须显式传入执行者与来源；外部助手连接展示名通过只读端口查询 `platform/oauth`。

### 结构与身份

1. **`creative_canvases` 新增列**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `last_operation_id` | `TEXT` | 否 | 默认 `NULL` | 最近一次同步写命令（`batch`/`single_commands`/`save_prompt`/`reuse_version_prompt`/`undo`/`redo`/`restore_run_changes`/`image_edit`）的幂等 `operation_id`；后台执行/生成/发布推进修订时显式置 `NULL` |

2. **`creative_nodes` 新增列**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `meta_revision` | `BIGINT` | 是 | 默认 `1`；迁移回填等于当前 `data_revision` | 节点元数据域（`title`、`intent`）单调递增修订号，`CHECK (meta_revision > 0)`，与 `data_revision` 解耦 |

3. **`creative_graph_identities` 新增列**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `meta_revision` | `BIGINT` | 是 | 默认 `0`；存活节点回填等于 `creative_nodes.meta_revision`，墓碑节点回填等于 `data_revision` | 供对象身份表验证 `meta` 域期望修订，软删后保留历史最大修订 |
| `prompt_revision` | `BIGINT` | 是 | 默认 `0`；存在现存草稿的节点回填等于 `creative_node_prompt_drafts.revision`，无草稿回填 `0` | 节点提示词跨创建/更新/C5 删后重建的**单调递增代次**（`CHECK (prompt_revision >= 0)`），既支撑删除时 `prompt_revision: null` 断言无草稿，又消除草稿删后重建撞 revision 1 漏洞 |
| `non_auto_fit_placement_revision` | `BIGINT` | 是 | 默认 `0`；迁移回填等于当前 `placement_revision` | 最近一次非系统纯高度 `auto_fit_size` 造成的 `placement_revision` 水位；纯位移合并仅在 `expected_placement_revision >= non_auto_fit_placement_revision` 时生效（O(1) 判定，自然排除手动仅改高度 `resize`、超长图缩宽、`reparent` 与历史缺口） |
| `meta_updated_canvas_rev` | `BIGINT` | 是 | 默认 `0`（迁移回填 `0`） | 最近一次推进该节点 `meta` 域时的画布 `result_revision`；旧客户端省略 `meta_revision` 改名仅当 `meta_updated_canvas_rev == 0 && read_set.data_revision == node.data_revision` 时放行（后续任何内容写绝不重开回落） |
| `last_change_ids` | `JSONB` | 是 | 默认 `'{}'`；`CHECK (jsonb_typeof(last_change_ids) = 'object')` | 按并发域键（`existence`、`placement`、`meta`、`data`、`relations`）存最近推进该域的 `creative_changes.id` 指针；409 归因按主键 O(1) 查询 `creative_changes`（超期清理时返回 `actor_kind: "unknown"`） |

4. **`creative_changes` 新增列与索引（单一归属权威源）**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `actor_kind` | `TEXT` | 是 | 默认 `'photographer'`；迁移存量回填 `'photographer'`（切换点前历史兼容例外，切换点后新写路径禁止缺省） | 实际执行者枚举 `CHECK (actor_kind IN ('photographer','agent','external_agent','system'))` |
| `source_run_id` | `TEXT` | 条件 | 默认 `NULL` | 来源内置助手运行 ID：`actor_kind = 'agent'` 必非空；`actor_kind = 'system'` 可非空；`photographer`/`external_agent` 必为 `NULL` |
| `source_external_connection_id` | `TEXT` | 条件 | 默认 `NULL` | 来源外部助手连接 ID：`actor_kind = 'external_agent'` 必非空；`actor_kind = 'system'` 可非空；与 `source_run_id` 互斥 |
| `change_reason` | `TEXT` | 是 | 默认 `''` | 语义原因标签：`''` / `'auto_fit_size'` / `'generation_publish'` / `'scene_export'` / `'image_edit'` / `'web_import'` / `'run_restore'` |

- 表级约束：
  - `CHECK (NOT (source_run_id IS NOT NULL AND source_external_connection_id IS NOT NULL))`
  - `CHECK (actor_kind <> 'agent' OR source_run_id IS NOT NULL)`
  - `CHECK (actor_kind <> 'external_agent' OR source_external_connection_id IS NOT NULL)`
  - `CHECK (actor_kind <> 'photographer' OR (source_run_id IS NULL AND source_external_connection_id IS NULL))`
- 新增索引：
  - `creative_changes_source_run_idx ON creative_changes(account_id, canvas_id, source_run_id, result_revision ASC) WHERE source_run_id IS NOT NULL`
  - `creative_changes_actor_idx ON creative_changes(account_id, canvas_id, actor_kind, result_revision DESC)`
- `before_after` JSONB 结构演进（先双读 `schema_version = 1 & 2`，再切写 `schema_version = 2`）：
  - 节点 `fields` 拆出独立 `field = "meta"`（`title`、`intent`），从 `field = "data"` 移除这两项；切换点前 `schema_version = 1` 历史保持原整域保守撤销；
  - 新增 `before_after.prompt_changes` 数组（0..N 项，覆盖单节点提示词保存与删源节点连带推进多个草稿），每项 `{node_id, draft_id, existed_before, before_revision, after_revision, before_draft, after_draft}`；所有出现在 `before_draft`/`after_draft` 中的直接 `content_revision_id` 同步写入 30 天 `creative_change_content_refs`。

5. **`creative_node_prompt_drafts` 新增列**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `last_change_id` | `TEXT` | 否 | 默认 `NULL` | 指向最近修改该草稿的 `creative_changes.id`（`cwch_...`）指针 |

6. **`creative_node_executions` 新增列（保障异步发布跨重启保来源）**：

| 字段/列 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `source_run_id` | `TEXT` | 否 | 默认 `NULL` | 发起该异步执行的内置助手运行 ID（与 `source_external_connection_id` 互斥） |
| `source_external_connection_id` | `TEXT` | 否 | 默认 `NULL` | 发起该异步执行的外部助手连接 ID（与 `source_run_id` 互斥） |

- 表级约束：`CHECK (NOT (source_run_id IS NOT NULL AND source_external_connection_id IS NOT NULL))`

7. **触发器演进**：
   - 更新 `notify_creative_canvas_changed()` 按白名单输出 `'Scope': 'canvas' | 'full'`；
   - 在 `creative_assets` 上新增窄条件触发器（仅 `kind = 'character'` 且 `deleted_at` 或 `content_revision_id` 变化，或删除角色资产时，发账号级 `Scope = 'full'`）。

### 访问模式与保证
- **命令写入**：保持 `lockProject` → `lockCanvas` 锁序；纯文本无引用变化 `save_prompt` 按路径 1/2 跳过全图加载；标准图命令执行对象/域/子树闭包 CAS 与最终 DFS 无环校验；幂等回执受 `creative_operation_receipts.response <= 32768` 字节数据库硬约束保护（应用层 24 KiB 软预算自动降级为 `snapshot_required`）。
- **个人撤销窗口**：按 `creative_changes_actor_idx` 先过滤 `actor_kind = 'photographer' AND reversible AND expires_at > clock_timestamp()` 再 `LIMIT 100`。
- **运行改动聚合**：按 `creative_changes_source_run_idx` 顺序读取 `source_run_id` 变更（上限 500 条），并按 `(account_id, canvas_id, result_revision)` 区间核对无非本轮同域插写。
- **保证方区分**：
  - 数据库保证：`account_id` 隔离、`meta_revision > 0`、`prompt_revision >= 0`、执行者与来源组合/互斥 CHECK、32 KiB 幂等回执字节上限、边唯一与非自环约束；
  - 应用保证：v1/v2 双读与切换点后强制署名、`non_auto_fit_placement_revision` 与水位列同步更新、30 天直接提示词引用持有、有界回执降级与 `projection_mode` 背书。

### 生命周期与演进
- **保留与清理**：沿用 `creative_changes` 30 天与 `creative_operation_receipts` 90 天保留期；历史变更超期清理后 409 归因返回 `actor_kind = "unknown"`，清单标 `blocked.reason = "expired"`。
- **滚动发布顺序**：`0090_` 迁移为纯增量 DDL 与标量列回填，不批量改写存量未触碰节点的 `effect_heads` JSONB；服务端在读时按需对缺少 `meta` 键的 v1 `effect_heads` 做内存归一化（保留原 `state_token`），同时兼容双读 `schema_version = 1 & 2` 历史变更，仅对实际写入对象落盘 v2 五键头与 `schema_version = 2` 日志；出现 v2 或非 `photographer` 记录后 `down` 迁移显式拒绝回滚，采用前向修复。

### 表达与样例自查
```json
{
  "id": "cwch_7d2e4f10-3a5b-4c6d-8e9f-1a2b3c4d5e6f",
  "canvas_id": "cccv_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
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
    ],
    "prompt_changes": []
  }
}
```

---

## api: ADD 画布命令细粒度并发与结构化冲突

### 用途与调用
- **用途**：定义 2D 画布读写接口在五域细粒度并发、严格安全旧客户端兼容、三路径 `save_prompt`、受 32 KiB 预算约束的有界原位合入回执与结构化 409 冲突详情后的请求/响应契约。
- **消费者**：2D 画布前端（C2 消费 409 明细；C3 `CanvasSession` 消费 `projection_mode` 与有界回执）。
- **调用**：
  - 快照读取：`GET /api/v1/creative/canvases/{id}`
  - 命令提交：`POST /api/v1/creative/canvases/{id}/commands`（Header 必传 `Idempotency-Key` UUID）
- **权限**：`GET` 需 `creative_read`，`POST` 需 `manual_write`；画布属于当前账号且项目未归档。

### 请求
在既有 `CommandCreativeCanvasRequest` 与各 `CreativeCanvasCommandPayload` 基础上作如下兼容与安全强化：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `payload.expected_topology_revision`（`add_node`、`batch`、`save_prompt`、`reuse_version_prompt`） | body | `CreativeRevision` | 条件（旧客户端破坏性命令缺 `expected_member_ids` 时必传） | 否 | 非破坏性命令或已带 `expected_member_ids` 时可省略；**破坏性命令同时缺少 `expected_member_ids` 与本字段时必拒绝** | 兼容保留字段：旧客户端破坏性命令继续校验拓扑且须满足子树元数据/草稿新鲜度，不放行静默误删 |
| `payload.read_set[].meta_revision` | body | `CreativeRevision` | 否（新客户端 `update_metadata` 与破坏性删除必传） | 否 | 省略时对 `update_metadata` **仅当 `read_set.data_revision == node.data_revision && meta_updated_canvas_rev == 0` 才允许安全回落**（自创建/迁移以来未发生独立 `meta` 写入，后续内容写绝不重开回落），否则报 409 | 节点期望的元数据域修订号（`kind = "node"` 有效） |
| `payload.read_set[].prompt_revision` | body | `CreativeRevision` | 否（新客户端删除节点时必传） | **是（三态语义）** | **省略**=旧客户端未声明；**`null`**=明确断言该节点当前无提示词草稿；**`"N"`**=明确断言该节点单调提示词修订为 `"N"` | 防止删除刚被他方首次创建无引用草稿或刚修改提示词的节点 |
| `payload.actions[].expected_member_ids`（`remove_nodes`、`ungroup_nodes`、`duplicate_selection`） | body | string[] | 条件（新客户端必传；与 `expected_topology_revision` 不得同时缺失） | 否 | 省略且提供了 `expected_topology_revision` 时走旧客户端保守保护 | 创作者确认操作时看见的完整预期受影响后代节点 ID 集合（含所有嵌套子组后代），服务端行锁内校验与实际闭包完全一致 |
| `payload.actions[].intent`（`update_metadata`） | body | string | 否 | 否 | **省略时保留节点原有 `intent`，显式传 `""` 才清空**（三态语义保持至 Go 解码层） | 修复省略即清空漂移 |

### 成功响应
1. **`GET /api/v1/creative/canvases/{id}`（200 OK）新增字段**：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `nodes[].meta_revision` | `CreativeRevision` | 是 | 否 | 节点当前元数据域修订号 |
| `object_states[].meta_revision` | `CreativeRevision` | `kind = "node"` 时返回 | 否 | 节点身份表元数据域修订号 |
| `object_states[].prompt_revision` | `CreativeNonNegativeRevision`（非负十进制字符串 `^(0\|[1-9][0-9]*)$`） | `kind = "node"` 时返回 | 否 | 节点跨删建单调提示词代次（无草稿且未建过时为 `"0"`） |
| `changes[].actor_kind` | string：`photographer` \| `agent` \| `external_agent` \| `system` | 是 | 否 | 该变更的实际执行者 |
| `changes[].source_run_id` | string | 是 | 是 | 来源内置助手运行 ID |
| `changes[].source_external_connection_id` | string | 是 | 是 | 来源外部助手连接 ID |
| `changes[].actor_display_name` | string | 存在外部连接归属时必返 | 否 | 外部助手宿主展示名（断开后保留） |

2. **`POST /api/v1/creative/canvases/{id}/commands`（200 OK）有界回执扩展（严守 32 KiB 数据库 `jsonb::text` 硬约束）**：
   - **三种消费形态**：① 小型自包含回执（`projection_mode: "in_place"`，按 PG `jsonb::text` 上界 ≤ 24 KiB，客户端可原位推进 `base`）；② 需权威刷新回执（`projection_mode: "snapshot_required"`，超 24 KiB 软预算或含派生/结构/逆操作副作用；超预算时依次省略 `change_member`/`references`、截断 `omitted_reference_ids` 并以 `omitted_reference_count` 保留准确总数、必要时清空 `object_results`/`id_mapping` 以严守 32 KiB 硬上限）；③ 升级前旧幂等回执重放（按库中旧 JSON 形状重放、不补新字段，客户端结算原操作并按 `snapshot_required` 补读）。
   - **`CreativeChangeResult`（`batch` / `undo` / `redo` / `save_prompt.change`）补充**：
     - `operation_id`（string，新回执必返，旧重放可缺失）：提交的幂等操作 ID；
     - `projection_mode`（string：`in_place` \| `snapshot_required`，新回执必返，旧重放可缺失）：仅服务端背书无派生副作用且未超预算的 4 类纯操作返回 `in_place`；
     - `object_results[].meta_revision`（`CreativeRevision`，`kind = "node"` 时返回）；
     - `omitted_reference_count`（integer，可选，当 `omitted_reference_ids` 因预算截断时必返准确总数；未截断时可省略或等于 `omitted_reference_ids.length`，前端按 `omitted_reference_count ?? omitted_reference_ids.length` 展示遗漏条数）；
     - `change_member`（object，可选，仅 `projection_mode == "in_place"` 且可逆时返回：`{id, result_revision, inverse_of, change_group_id, actor_kind, touched_objects: [{kind, id}]}`，其中 `touched_objects` 仅取自真实变更字段不含未动目标，不含大体积 `read_set`，由前端撤销时结合实时 `objectStatesById` 动态冻结）。
   - **`CreativeNodeCommandResult`（单节点命令）补充**：`operation_id`、`projection_mode`（默认 `snapshot_required`）、`meta_revision`。
   - **`CreativePromptResult`（`save_prompt` / `reuse_version_prompt`）补充（绝不回显 32,000 字 `text` 或 8 KiB `parameters`）**：
     - `operation_id`（string，新回执必返，旧重放可缺失）；
     - `projection_mode`（string：`in_place` \| `snapshot_required`，新回执必返；引用未变且未超预算的 `save_prompt` 为 `in_place`，引用变更、`reuse_version_prompt` 或超预算为 `snapshot_required`）；
     - `references`（`CreativeNodeInput[]`，仅 `projection_mode == "in_place"` 时返回经持久化确认的引用 ID 与真实数据库 `ident.D` 修订号；超预算时省略并置 `snapshot_required`）。

### 失败响应
409 `creative_revision_conflict` 的 `error.details` 扩展为 `CreativeCanvasConflictDetails`（加入 `ErrorDetails` `oneOf`）：

| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 409 | `creative_revision_conflict` | 目标对象存在性、并发域修订、三态草稿断言、破坏性预期闭包不符，或旧客户端不满足安全回落条件 | 仅当 `details.truncated == false && details.auto_rebase_safe == true` 时可自动重读快照并分配新 `operation_id` rebase 重试（≤ 3 次）；否则转入局部非阻塞裁决 |
| 400 | `validation_failed` | 参数非法、破坏性命令同时省略 `expected_member_ids` 与 `expected_topology_revision`、成环等 | 修正载荷，不可原样重试 |
| 403 | `creative_usage_denied` | 提示词引用（含非空等价引用快路径）或内容修订授权已撤销不可展示 | 提示素材授权已失效 |
| 404 | `not_found` | 画布或目标对象不存在 | 按目标已删流程处理 |
| 409 | `idempotency_conflict` | 同一 `Idempotency-Key` 载荷不一致 | 公共约定 |
| 422 | `creative_size_limit` | 单批动作超 100 或牵动受影响对象超 100 | 缩小操作范围 |
| 503 | `creative_commit_unknown` | 事务提交结果未知 | 保留原冻结信封（同 key + 同时间戳 + 同载荷）重查/重发 |

`CreativeCanvasConflictDetails` 结构：

| 字段路径 | 类型/格式 | 必返 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `canvas_revision` | `CreativeRevision` | 是 | 否 | 冲突时画布最新修订号 |
| `truncated` | boolean | 是 | 否 | 当总冲突项超过 50 截断时为 `true`（为 `true` 时整批 `auto_rebase_safe` 必为 `false`） |
| `auto_rebase_safe` | boolean | 是 | 否 | 服务端对**整批**冲突的综合可安全自动 rebase 结论（避免截断误判） |
| `conflicts` | array（1–50 项） | 是 | 否 | 逐项冲突明细 |
| `conflicts[].object_kind` | string：`node` \| `edge` \| `input` \| `version` \| `prompt` | 是 | 否 | 冲突对象类别 |
| `conflicts[].object_id` | string | 是 | 否 | 冲突对象 ID（`prompt` 冲突为所属节点 ID） |
| `conflicts[].object_title` | string | 是 | 否 | 节点当前标题（已删取删前标题或空串） |
| `conflicts[].domain` | string：`existence` \| `placement` \| `meta` \| `data` \| `relations` \| `prompt` | 是 | 否 | 发生冲突的并发域 |
| `conflicts[].expected_revision` | `CreativeRevision` | 是 | 是 | 请求方期望的版本（`null` 表示断言不存在或成员闭包校验） |
| `conflicts[].current_revision` | `CreativeRevision` | 是 | 是 | 服务端当前版本（对象/草稿不存在时为 `null`） |
| `conflicts[].actor_kind` | string：`photographer` \| `agent` \| `external_agent` \| `system` \| `unknown` | 是 | 否 | 最近推进该域的执行者；30 天日志已清理时诚实返回 **`"unknown"`**（不伪装为 `"photographer"`） |
| `conflicts[].source_run_id` | string | 是 | 是 | 来源内置助手运行 ID |
| `conflicts[].source_external_connection_id` | string | 是 | 是 | 来源外部助手连接 ID |
| `conflicts[].actor_display_name` | string | 存在外部连接归属时必返 | 否 | 外部助手宿主展示名 |
| `conflicts[].change_reason` | string | 是 | 否 | 最近写入原因（日志超期时为 `"unknown_expired"`） |
| `conflicts[].auto_rebase_safe` | boolean | 是 | 否 | 单项是否可安全自动 rebase |

### 交互规则
- **原子、幂等与预算**：整批命令全成功或全回滚；同 `Idempotency-Key` 优先原样重放原回执（含旧格式 JSON）。新回执序列化字节超 24 KiB 时自动降级为精简 `snapshot_required` 载荷，绝不触碰 32 KiB 数据库 CHECK 上限。
- **三路径 `save_prompt`**：① 空引用→空引用走 O(1) 单节点事务；② 非空等价引用（`k ≤ 50`）跳过全图加载/DFS，但必验源节点存活/端口/角色兼容与 `RequireUsable` 当前授权，并保留原引用 ID 与持久化修订号；③ 引用有变走完整图无环校验。三种路径均维护草稿 CAS、`prompt_changes[]`、30 天直接引用持有与项目 `edited_at`。
- **O(1) 系统高度自适应合并**：纯位移 `move_node`/`move_nodes` 遇 `placement_revision` 落后时，校验 `expected_placement_revision >= non_auto_fit_placement_revision` 且同父组，成立即保留最新高度应用新位移返回 200（`projection_mode = "snapshot_required"`），否则 409。
- **文案诚实性**：`actor_kind = "photographer"` 表述为「「<标题>」刚被更新」，`actor_kind = "unknown"` 表述为「「<标题>」已有较早更新」，绝不硬编码「其他窗口」。

### 调用示例
请求（仅修改节点标题，省略 `intent` 保留原值，携带 `meta_revision`）：
```http
POST /api/v1/creative/canvases/cccv_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/commands
Authorization: Bearer <token>
Idempotency-Key: 3a9d8b7c-1234-4567-89ab-cdef01234567
Content-Type: application/json
```
```json
{
  "operation_id": "3a9d8b7c-1234-4567-89ab-cdef01234567",
  "client_created_at": "2026-12-08T07:15:00Z",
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
成功响应（200，有界自包含 `in_place` 回执）：
```json
{
  "operation_id": "3a9d8b7c-1234-4567-89ab-cdef01234567",
  "projection_mode": "in_place",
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
  "change_member": {
    "id": "cwch_9b8a7c6d-1111-4222-8333-444455556666",
    "result_revision": "43",
    "inverse_of": null,
    "change_group_id": null,
    "actor_kind": "photographer",
    "touched_objects": [
      {"kind": "node", "id": "cwnode_11111111-2222-4333-8444-555555555555"}
    ]
  },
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
      "truncated": false,
      "auto_rebase_safe": false,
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
- **安全兼容扩展**：新客户端携带 `meta_revision`、三态 `prompt_revision` 与 `expected_member_ids`；旧客户端改名仅在 `meta_updated_canvas_rev == 0 && read_set.data_revision == node.data_revision` 时回落，双重缺参破坏性命令必拒；升级前旧幂等回执按库中旧 JSON 形状重放不补新字段；同步更新 `api/openapi.yaml` 并提交 Go/TS 生成物。

---

## patterns: ADD 2D 画布对象级并发与服务端保护规则

> 交付批次：C2（严格仅记录 C2 已验收落地的服务端规则）。

- **约定**：
  1. **对象五域 CAS 与破坏性子树/三态草稿保护**：2D 画布不得因全局 `topology_revision` 拒绝无交集非破坏性操作；结构安全由 `lockProject` → `lockCanvas` 锁序、对象五域 CAS、编解组/重挂祖先坐标系校验、最终图 DFS 无环检查（含边与提示词引用），以及破坏性子树命令校验预期完整后代闭包与受保护域（含三态 `prompt_revision` 与单调 `creative_graph_identities.prompt_revision`）共同保证；双重缺参破坏性命令必拒；旧客户端省略 `meta_revision` 改名仅当 `meta_updated_canvas_rev == 0 && read_set.data_revision == node.data_revision` 允许回落（后续内容写绝不重开回落）。
  2. **三路径 `save_prompt` 必保当前授权**：空引用→空引用走 O(1)，非空等价引用走 O(k≤50) 跳过全图加载/DFS 但必验源节点存活与 `RequireUsable` 当前授权，引用变化走全图无环校验；三条路径均维护 `prompt_changes[]`（0..N）、直接引用 30 天持有与项目 `edited_at`。
  3. **O(1) 系统高度合并与派生布局不扩散**：系统纯高度 `auto_fit_size` 不推进 `non_auto_fit_placement_revision`，其余一切非纯高度或手动几何变更均推进；纯位移仅凭 `expected_placement_revision >= non_auto_fit_placement_revision` 合并；`expandGroups` 零位移不加兄弟读集，`publish`/`image_edit` 在 `fitMediaSize` 后补齐 `expandGroups`。
  4. **32 KiB 有界回执与服务端背书 `projection_mode`**：所有写回执受 24 KiB 软预算约束（严守 `creative_operation_receipts.response <= 32768` 硬上限），绝不回显 32,000 字正文；仅服务端证明无派生副作用的 4 类纯操作返回 `projection_mode = "in_place"`，其余一律 `"snapshot_required"`；旧幂等回执原样重放。
  5. **单一权威归属源、跨重启执行来源与白名单 2-bit SSE**：`creative_changes` 为唯一归属权威源，`creative_node_executions` 持久化来源确保后台发布跨重启不丢归属（日志超期 409 诚实标 `"unknown"`）；白名单触发器 + 角色资产窄条件 `full` 触发器 + 后台写清空 `last_operation_id` + `realtimeHub.mu` 内每订阅独立 2-bit 掩码共同保证零遗漏通知。
- **为什么**：把「编辑者看见什么」「服务端事务实际改变什么」「32 KiB 幂等约束」「通知生产端完备性」锚定在可验证不变量上，为上层前端 `CanvasSession`、助手礼让与运行恢复提供可证明可靠的底座。
- **不适用于**：画布节点背后的独立文档内部编辑（沿用 `patterns: 文档类型端口` 与 `creativedocument`）。
- **例子**：`backend/internal/creativecanvas/{graph_commands.go,prompt.go,graph_state.go,events.go}`、`backend/internal/platform/creativegraph/state.go`、`backend/internal/platform/store/realtime_events.go`。

---

## architecture: ADD 2D 画布客户端会话与恢复

> 交付批次：C3（严格仅记录 C3 已验收落地的 2D 前端客户端同步与恢复架构）。

### 职责与边界
- **独立会话层 `frontend/src/creative-canvas/state/`（按 `(accountID, canvasID)` 隔离）**：
  - `CanvasStore`（`zustand/vanilla`）：唯一内存渲染源，按 ID 归一化持有 `base`（`nodesById`/`edgesById`/`inputsById`/`objectStatesById`/`changeMembers` 撤销成员与实时版本分离）、`queue`、`localDrafts`、`conflicts`、`syncStatus`、`waitForRevision`，快照刷新时逐对象结构共享保留未变节点引用；UI 组件按节点/字段细粒度 Selector 订阅。
  - `CanvasSession`：生命周期独立于面板卸载（`attach`/`detach` 延迟释放），统一收口图命令（含版本切换/删除）、提示词保存、图片编辑 `/image-edits/apply`（`render`/轮询/`discard` 保持独立）与生成受理 `POST /executions`（202 即释放提交槽）；编辑/入队冻结基线并采用 `{after: intentID}` 解析本机前序依赖；仅在服务端背书 `projection_mode == "in_place"` 且 `r == base.revision + 1` 时原位推进 `base`（并经与同水位 `GET` 等价测试验证），迟到回执不反写；`unknown` 与真实语义冲突按传递依赖闭包局部暂存并**释放发送槽**，无关节点继续正常保存；非 `truncated` 且整批 `auto_rebase_safe == true` 时自动 rebase（≤ 3 次，重算基线分配新 `operation_id`）。
  - `CanvasWAL`：单连接 IndexedDB 纯恢复存储，**全部即将发出的 mutation 发前持久化完整冻结信封**（同 key/时间戳/载荷用于重查与重发），仅尚未发包的编辑草稿走 trailing 合并；经原 tab 锁内认领协议平滑接管老 `Journal` 当前画布及跨画布画布级记录，与首页 `HomeComposer`/`ProjectsPage` 的 `/projects` 消费者彻底解耦；`tabLock` 双库探测并保留 StrictMode 屏障与切账号/切画布隔离；离线冷启动仅恢复草稿/WAL，不提供无网完整画布浏览。
- **UI 消费与手势边界 `frontend/src/creative-canvas/editor/`**：
  - `WorkspacePage.tsx` 退回纯 UI 装配壳；`CanvasView.tsx`（React Flow）独占活跃指针拖拽、缩放预览、选区与测量，手势开始冻结坐标与基线、结束单次提交；拖拽中远端改标题不弹回，远端删除/重挂显式结束或裁决手势；`NodeGenerationPanel` `versionsKey` 含版本摘要计数防远端删非主版本失灵。
- **SSE 消费边界**：`scope == "canvas"` 仅在 `canvas_revision <= base.revision`（或在途单步 `base + 1` 暂缓待确认）时免 `GET`；凡 `scope == "full"`、空载荷或未知载荷，必广播 `notifyCanvasInvalidate()` 并发起晚于该帧的新鲜 `GET`（含同修订场景）。

---

## api: ADD 助手画布基线写入与变更摘要

> 交付批次：C4。

### 用途与调用
- **用途**：使内置助手与外部助手（MCP）在读写 2D 画布时具备逐目标基线感知与创作者礼让能力：读取画布时获知本页观察修订与「自上次写入后他人对画布做了什么」，写入画布时基于读到的目标基线校验冲突，绝不盲目覆盖创作者已落盘修改。
- **消费者**：内置创意助手运行（`creativeagent` 工具调用）、外部助手连接（经 `creativemcp` 调用同一工具核心；具体开放顺序按路线 U1 双向对齐执行）。
- **调用**：领域工具 `read_canvas`（内置由对话定位画布并接受 `offset`/`limit`，外部另带 `canvas_id`）、`edit_canvas`、`set_node_prompt`（经 `creativeagent` 统一工具层调用）。
- **权限**：沿用内置运行准入（`agent_start` + 外发同意）与外部助手 OAuth Bearer 鉴权及账号隔离边界；所有返回文本摘要均复用 `access.readable` 与外发同意/截断逻辑。

### 请求
1. `read_canvas`：保持既有分页与定位参数（内置 `offset`/`limit`；外部 `canvas_id`/`offset`/`limit`）。
2. `edit_canvas` 与 `set_node_prompt` 新增参数：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `based_on_revision` | tool argument | `CreativeRevision` 十进制数字字符串（入参宽容接受数字字符串或正整数，与 `scene_tools.go` 一致） | 是 | 否 | 缺失返回工具参数拒绝，提示先调用 `read_canvas` | 助手读取本次**目标对象**时观察到的画布修订号，须满足 `1 <= based_on_revision <= current_revision` |

### 成功响应
1. **`read_canvas` 响应增量**：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `revision` | `CreativeRevision`（十进制字符串） | 是 | 否 | 本页读取到的画布观察修订号（分页读取时各页独立，后页不得覆盖前页对象基线） |
| `changes_since_last_write` | object | 仅当本对话运行集合（内置助手）或本外部连接（外部助手）曾写过该画布、且之后有其他写入者改动过画布时返回 | 是 | 结构：`{canvas_id, since_revision: CreativeRevision, revision: CreativeRevision, lines: string[], more?: integer}`，按可读中文行汇总谁增删改了哪些节点与提示词（最多 30 行，文本预览遵守外发同意权限） |

2. **`edit_canvas` / `set_node_prompt` 写入成功或冲突回报**：
   - 成功时返回 `status: "succeeded"` 与真实回执提交修订 `revision`（十进制字符串，不以额外 GET 顶替回执修订）；**该 `revision` 仅推进本次已确认写过的对象/域基线，不得拿它去盲写此前在其他旧水位读到的未修改对象**；
   - 命中基线冲突时返回工具级结构化冲突结果（不写入画布）：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `status` | string | 是 | 否 | 固定为 `"conflict"` |
| `message` | string | 是 | 否 | 面向模型的明确说明：目标节点已被其他方或并行操作修改，本次未覆盖，请结合最新状态决定是否重试（无外发权内容不以新水位视作已读） |
| `revision` | `CreativeRevision`（十进制字符串） | 是 | 否 | 画布当前最新修订号 |
| `conflicts` | array（1–30 项） | 是 | 否 | 每项：`{node_id, node_title, domain, changed_by, current}`，`changed_by` 为 `"photographer"` / `"agent"` / `"external_agent"` / `"system"` / `"unknown"`，`current` 经 `access.readable` 与外发同意/截断过滤（已删为 `null`，无文本外发权隐去正文） |
| `changes_since` | object | 是 | 否 | 自 `based_on_revision` 至最新 `revision` 期间的变更摘要 |

### 失败响应
| 失败信号 | 业务错误码/提示类型 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 工具拒绝（`refuseTool`） | 参数校验错误 | 缺少 `based_on_revision` 或越界（`< 1` 或 `> current_revision`） | 模型先调 `read_canvas` 取目标观察修订后再写 |
| 工具拒绝（`refuseTool`） | 跨度过大 | `based_on_revision` 之后累计变更超过 2000 条 | 模型重新调 `read_canvas` 读取最新状态 |
| `not_found` | `not_found` | 画布或节点不存在、不属于当前账号或无 `canvas_metadata` 外发同意 | 核对 ID，停止重试 |

### 交互规则
- **幂等重放优先**：同一操作键已成功提交过则直接重放原回执，先于一切新基线检查。
- **逐目标观察基线（严防改 A 盲写 B）**：`CheckBaselineInTx` 仅检查 `based_on_revision` 之后与本次目标 `(object_id, domain)` 相交的变更。因此在修订 40 读取 A 与 B、创作者在 41 改 B、助手改 A 成功拿到 42 后：继续改 A 可用 `"42"`，而改 B 须沿用观察 B 时的 `"40"`（或重读 B）——若传入 `"40"`，服务端必精准拦下 41 对 B 的修改且不因 42 对 A 的修改误报自撞。
- **顺序推进与并行 CAS**：同一运行或外部连接基于同一旧基线并行发起两条修改同一 `(object_id, domain)` 的绝对写入，后到者必被拦并返回冲突；无交集对象或不同域并行写照常放行；彻底移除 `canvas_tools.go` 盲覆盖重试 `applyOnce`。
- **权限边界**：`400`/`409` 返回的新 `revision` 不自动证明模型已看到受外发权限遮蔽的文本内容。

### 调用示例
助手基于目标观察修订 `"40"` 改写节点 B 提示词，而创作者刚在修订 `"41"` 改过同一提示词：
```json
{
  "node_id": "cwnode_11111111-2222-4333-8444-555555555555",
  "based_on_revision": "40",
  "text": "赛博朋克雨夜逆光人像"
}
```
返回结构化冲突（礼让创作者，不覆盖）：
```json
{
  "status": "conflict",
  "message": "节点「主视觉定稿」的提示词在你读取之后已被摄影师修改，本次写入未生效。请阅读当前内容后再决定如何调整，并用新的 revision 重试。",
  "revision": "42",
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
    "canvas_id": "cccv_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    "since_revision": "40",
    "revision": "42",
    "lines": [
      "摄影师修改了节点「主视觉定稿」的提示词"
    ]
  }
}
```

### 兼容与变更
- **工具契约对齐**：修订号响应统一使用十进制字符串；外部写工具生效批次与 `creative-mcp-server` 双向对齐。

---

## architecture: ADD 画布人机协同礼让与 3D 同步收口

> 交付批次：C4（严格仅记录 C4 已验收落地的助手礼让与 3D 同步收口架构）。

### 职责与边界
- **内外助手 2D 画布礼让闭环（`creativeagent` + `creativecanvas`）**：内置与外部助手通过统一工具入口消费 `creativecanvas.ChangesSinceInTx` 与逐目标 `CheckBaselineInTx`，移除 `applyOnce` 盲覆盖重试；外部显示名与可读内容过滤沿既有门面注入，保持 `creativeagent` 不依赖 `platform/oauth` 与 `gin` 的依赖边界。
- **3D 场景同步缺口收口（`frontend/src/creative-scene/state/sync.ts`、`panels/ConflictPrompt.tsx`）**：引入 `waitForRevision: bigint | null` 恢复发送闸门（修订跳跃时等待 `rebase()` 接受 `doc.revision >= waitForRevision` 方可继续 `pump()`，正确清理读错/404/离线/释放）；安全集合冲突 rebase 上限提至 3 次（严守既有 `remove_objects` 遇层级变化需创作者确认规格）；按冲突单元对应修订解析真实写入者署名。

---

## api: ADD 画布个人撤销边界

> 交付批次：C5。

### 用途与调用
- **用途**：保证 2D 画布的 `undo` / `redo` 命令严格仅撤销或重做创作者本人的历史改动，防止旧客户端或误操作撤回内置助手、外部助手或系统写入，并确保个人撤销窗口不被助手高频写入挤掉。
- **消费者**：2D 画布前端撤销/重做快捷键（`Cmd+Z` / `Cmd+Shift+Z`）与顶栏撤销按钮。
- **调用**：`POST /api/v1/creative/canvases/{id}/commands`（`payload.type = "undo" | "redo"`，Header 必传 `Idempotency-Key` UUID）。
- **权限**：`manual_write`；画布属于当前账号且未归档。

### 请求
沿用既有 `CreativeUndoPayload`（前端在按键入队时固定 `change_id` / `change_group_id` 并基于实时对象版本冻结 `read_set`）：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `payload.type` | body | string：`undo` \| `redo` | 是 | 否 | 无 | 撤销或重做 |
| `payload.change_id` | body | string | 与 `change_group_id` 二选一 | 否 | — | 要撤销/重做的单条变更 ID（`cwch_...`） |
| `payload.change_group_id` | body | string | 与 `change_id` 二选一（`redo` 禁止使用） | 否 | — | 要整体撤销的变更组 ID（服务端逐条校验组内全部条目归属） |
| `payload.read_set` | body | `CreativeGraphRead[]` | 是 | 否 | 无 | 入队时冻结的受影响对象读集 |

### 成功响应
HTTP `200 OK`，返回 `CreativeChangeResult`（`projection_mode = "snapshot_required"`），产生的新逆向变更记为 `actor_kind = "photographer"`。

### 失败响应
| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 409 | `creative_undo_forbidden` | 目标 `change_id`（或 `change_group_id` 组内任一条记录）的 `actor_kind != "photographer"` | 不可重试；从本地个人撤销栈移除并按真实来源提示（外部助手不误导向内置清单） |
| 409 | `creative_revision_conflict` | 目标变更之后的同一对象同域头部已被他方推进，附 `CreativeCanvasConflictDetails` | 跳过该步并按真实写入者轻提示，不覆盖对方改动 |
| 409 | `creative_operation_expired` | 变更记录超过 30 天保留期 | 明确提示历史步骤已过期 |
| 403 | `creative_usage_denied` | 恢复的旧内容修订授权已撤销不可展示 | 提示原素材已不可用 |
| 404 | `not_found` | 画布或目标变更不存在、不可逆或不属于当前账号 | 停止重试 |

### 交互规则
- **独立个人历史窗口**：快照查询 `creative_changes` 时先按 `actor_kind = 'photographer'` 过滤再截取最近 100 条可逆记录，保证助手高频写入绝不挤掉本人撤销栈。
- **切换点边界与旧客户端保护**：切换点前历史统一回填为 `photographer`（兼容例外）；切换点后新写入缺作者直接失败；服务端对旧客户端直接指定非本人 `change_id` 或混有非本人条目的 `change_group_id` 同样强制返回 `409 creative_undo_forbidden`。提示词保存保持 `reversible = false`。

### 调用示例
```json
{
  "operation_id": "6f5e4d3c-2b1a-4f9e-8d7c-6b5a4f3e2d1c",
  "client_created_at": "2026-12-08T07:20:00Z",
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
- 沿用既有路由、载荷与 `creative_operation_expired`，新增 `creative_undo_forbidden` 与结构化冲突详情。

---

## api: ADD 读取运行的画布改动

> 交付批次：C5。

### 用途与调用
- **用途**：查询某次内置助手运行对指定 2D 画布造成的全部已提交净改动条目（含同步写与跨重启保留来源的后台发布），经服务端双层连续性校验（逐域哈希链 + 区间无非本轮同域插写）计算可恢复性与受影响对象规模，驱动助手面板「本轮画布改动清单」卡片。
- **消费者**：助手面板 `CanvasRunChanges` 组件。
- **调用**：`GET /api/v1/creative/canvases/{id}/run-changes?run_id=<run_id>`，响应 `application/json`。
- **权限**：`creative_read`；画布与 `run_id` 均属于当前账号。

### 请求
| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `id` | path | string | 是 | 否 | 缺失报错 | 画布 ID（形如 `cccv_...`） |
| `run_id` | query | string | 是 | 否 | 缺失返回 400 | 内置助手运行 ID（`crun_...`） |

### 成功响应
HTTP `200 OK`：

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `run_id` | string | 是 | 否 | 查询的助手运行 ID |
| `canvas_id` | string | 是 | 否 | 目标画布 ID |
| `canvas_revision` | `CreativeRevision` | 是 | 否 | 读取清单时的画布当前修订号 |
| `change_ids` | string[] | 是 | 否 | 该运行（`source_run_id = run_id`）写出的变更 ID 列表（升序） |
| `entries` | array | 是 | 否 | 净改动条目列表（本轮新建且本轮删空且无残留依赖自动折叠） |
| `entries[].entry_id` | string | 是 | 否 | 条目稳定键（`node:<node_id>` 或 `edge:<edge_id>`） |
| `entries[].target_kind` | string：`node` \| `edge` | 是 | 否 | 条目对象类型 |
| `entries[].target_id` | string | 是 | 否 | 节点 ID 或连线 ID |
| `entries[].title` | string | 是 | 否 | 节点标题（已删取运行前原名；连线取 `"源 → 目标"`） |
| `entries[].parent_title` | string | 处于或原处于分组时返回 | 否 | 父分组标题预览 |
| `entries[].node_type_key` | string | `target_kind = "node"` 时返回 | 否 | 节点类型 |
| `entries[].change` | string：`added` \| `removed` \| `modified` | 是 | 否 | 相对本轮运行前的净变化 |
| `entries[].domains` | string[] | 是 | 否 | 涉及并发域列表 |
| `entries[].scope_summary` | string | 是 | 否 | 面向创作者的可读恢复范围说明 |
| `entries[].affected_objects` | integer | 是 | 否 | 恢复该条目预计牵动的对象数 |
| `entries[].coupled_entry_ids` | string[] | 是 | 否 | 须一并恢复的强耦合条目列表 |
| `entries[].restorable` | boolean | 是 | 否 | 是否通过双层连续性、新建依赖与全量内容授权校验（含直接提示词内容引用） |
| `entries[].expected_token` | string | `restorable = true` 时必返 | 是 | 当前校验指纹；不可恢复为 `null` |
| `entries[].blocked` | object | `restorable = false` 时必返 | 是 | `{reason, actor_kind?, actor_display_name?, revision?}`；`reason` 枚举：`changed_by_others`、`has_dependent_edits`、`execution_active`、`content_unavailable`、`expired`、`already_restored` |
| `restorable_count` | integer | 是 | 否 | 当前可恢复条目数 |
| `total_restorable_affected_objects` | integer | 是 | 否 | 一键恢复全部可恢复条目预计牵动对象总数 |
| `batch_restore_limit_exceeded` | boolean | 是 | 否 | `total_restorable_affected_objects > 100` 时为 `true` |

### 失败响应
| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | 缺少 `run_id` | 修正参数 |
| 422 | `creative_size_limit` | 该运行在目标画布写出的变更超 500 条 | 提示手动调整 |
| 404 | `not_found` | 画布或运行不存在，或任一资源不属于当前账号 | 隐藏清单卡片 |

### 交互规则
- **双层连续性保护**：逐条验 `prev.After == next.Before` 与 `last.After == currentHead`，且验证 `(first_run_rev, current_rev]` 区间内无任何非本轮写入触及同一 `(对象, 域)`（拦截「他方修改后再撤销回原哈希」逃逸）。
- **纯只读**：前端在 `CanvasSession` `base.revision` 推进或后台任务完成时节流刷新。

### 调用示例
```http
GET /api/v1/creative/canvases/cccv_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/run-changes?run_id=crun_8c7b6a59-1111-4222-8333-444455556666
Authorization: Bearer <token>
```
```json
{
  "run_id": "crun_8c7b6a59-1111-4222-8333-444455556666",
  "canvas_id": "cccv_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  "canvas_revision": "45",
  "change_ids": ["cwch_7d2e4f10-3a5b-4c6d-8e9f-1a2b3c4d5e6f"],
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
    }
  ],
  "restorable_count": 1,
  "total_restorable_affected_objects": 1,
  "batch_restore_limit_exceeded": false
}
```

### 兼容与变更
- 首次定义，同步注册到 `api/openapi.yaml` 并生成 Go/TS 类型。

---

## api: ADD 恢复运行的画布改动

> 交付批次：C5。

### 用途与调用
- **用途**：与个人撤销共用同一双层连续性校验与逆变换引擎，将指定条目或全部可恢复条目原子恢复至该轮运行前状态，严防抹掉他方修改。
- **消费者**：助手面板 `CanvasRunChanges` 组件。
- **调用**：`POST /api/v1/creative/canvases/{id}/commands`（`payload.type = "restore_run_changes"`，Header 必传 `Idempotency-Key` UUID）。
- **权限**：`manual_write`；画布与 `run_id` 均属于当前账号且项目未归档。

### 请求
| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `payload.type` | body | string | 是 | 否 | 无 | 固定 `"restore_run_changes"` |
| `payload.run_id` | body | string | 是 | 否 | 无 | 要回退的内置助手运行 ID |
| `payload.entries` | body | array（1–100 项） | 是 | 否 | 无 | 要恢复条目集合（强耦合项须一并传入；受 100 对象护栏约束） |
| `payload.entries[].entry_id` | body | string | 是 | 否 | 无 | `entry_id`（不得重复） |
| `payload.entries[].expected_token` | body | string | 是 | 否 | 无 | 行锁内二次核对指纹 |

### 成功响应
HTTP `200 OK`，返回 `CreativeRestoreRunChangesResult`（`projection_mode = "snapshot_required"`）：

| 字段路径 | 类型/格式 | 必返 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `operation_id` | string | 是 | 否 | 幂等操作 ID |
| `projection_mode` | string | 是 | 否 | 固定 `"snapshot_required"` |
| `change_id` | string | 是 | 否 | 新变更 ID（`actor_kind = "photographer"`、`change_reason = "run_restore"`） |
| `result_revision` | `CreativeRevision` | 是 | 否 | 恢复后画布修订号 |
| `restored_entry_ids` | string[] | 是 | 否 | 实际已恢复条目列表 |
| `object_results` | `CreativeGraphObjectResult[]` | 是 | 否 | 受影响对象最新状态（含 `meta_revision`） |
| `created_ids` | string[] | 是 | 否 | 重新恢复的对象 ID |
| `removed_ids` | string[] | 是 | 否 | 移除的对象 ID |

### 失败响应
| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | 参数非法、缺耦合项或违反图约束 | 刷新清单后重试 |
| 403 | `creative_usage_denied` | 恢复节点内容或恢复草稿直接引用被 `RequireUsable` 拒绝（已撤权） | 刷新清单，仅恢复其余项 |
| 404 | `not_found` | 画布或运行不存在 | 停止重试 |
| 409 | `creative_revision_conflict` | `expected_token` 失效、双层连续性被破坏、新增依赖或进入 `execution_active`；返回 `CreativeCanvasConflictDetails` | 刷新清单后仅对剩余可恢复项重试 |
| 409 | `creative_operation_expired` | 超出 30 天保留期 | 提示记录已过期 |
| 409 | `idempotency_conflict` | 公共约定 | — |
| 422 | `creative_size_limit` | 牵动对象超单事务 100 上限 | 引导逐项或分批恢复 |

### 交互规则
- **全有或全无原子事务**：单 `lockProject` → `lockCanvas` 事务内复核双层连续性、图不变量及全量内容授权（覆盖 `g.Nodes` 与恢复草稿的直接 `content_revision_id`）。
- **提示词与单调代次**：首次创建草稿的逆操作删除草稿行与引用行，并递增 `creative_graph_identities.prompt_revision`（防止后续新建草稿撞旧 revision 1）；修改草稿恢复写回运行前状态并单调递增 `draft_revision` 与 `prompt_revision`；连带多草稿一并检验连续性。
- **内容版本、文档与非计费语义**：保留已落盘产物、不退回已扣生图/压缩额度；文档节点撤销仅移除画布挂载；幂等经 `creativeops.Executor` 重放原回执。

### 调用示例
```http
POST /api/v1/creative/canvases/cccv_4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/commands
Authorization: Bearer <token>
Idempotency-Key: 11223344-5566-4777-8888-9999aaaabbbb
Content-Type: application/json
```
```json
{
  "operation_id": "11223344-5566-4777-8888-9999aaaabbbb",
  "client_created_at": "2026-12-08T07:25:00Z",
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
```json
{
  "operation_id": "11223344-5566-4777-8888-9999aaaabbbb",
  "projection_mode": "snapshot_required",
  "change_id": "cwch_aaaa1111-2222-4333-8444-555566667777",
  "result_revision": "46",
  "restored_entry_ids": ["node:cwnode_11111111-2222-4333-8444-555555555555"],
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

### 兼容与变更
- 首次定义，扩展 `POST /commands` `oneOf` 载荷与回执；同步更新 `api/openapi.yaml` 并提交 Go/TS 生成物。

---

## architecture: ADD 2D 画布个人撤销与运行恢复

> 交付批次：C5（严格仅记录 C5 已验收落地的个人撤销与运行改动清单架构）。

### 职责与边界
- **个人撤销隔离（`creativecanvas/undo.go`、`graph_model.go` + `CanvasSession`）**：快照查询先按 `actor_kind = 'photographer'` 过滤再截取 100 条可逆历史；服务端 `reverse()` 校验单条与 `change_group_id` 组内全部记录归属，拦截旧客户端跨作者撤销；切换点后缺作者写入失败；前端 `CanvasSession` 固定撤销目标并按实时 `objectStatesById` 动态冻结读集。
- **统一双层连续性运行恢复（`creativecanvas` + `AgentPanel` `CanvasRunChanges`）**：个人撤销与 `run-changes` / `restore_run_changes` 共用服务端逆变换、双层连续性检验（逐域哈希链 + 区间无非本轮同域插写）、单调 `prompt_revision` 防删后重建碰撞、全量 `RequireUsable` 授权检查（含直接提示词内容引用）与单事务 100 对象安全护栏；前端 `CanvasRunChanges` 卡片对齐 `AgentScene.tsx`，订阅 `CanvasSession` 修订号与后台任务完成事件刷新。
