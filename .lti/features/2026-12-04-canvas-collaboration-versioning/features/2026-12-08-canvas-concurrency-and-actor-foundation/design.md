# Change 详细设计

## 继承的设计

- **Epic 批准基线**：`canvas-collaboration-versioning` **v4 草稿**（吸收 `gpt-6.2-astra (high)` 源码评审 3 项共享契约修正后待与本子项一并批准并重新绑定；覆盖 `design:领域模型与业务规则`、`design:架构设计`、`design:技术选型`、`design:关键机制`、`design:数据与存储设计` 及 C2 交付的 4 项目标契约）。共享领域概念、五域表、执行者与来源模型、核心不变量、数据库列定义与 API JSON 契约直接引用 Epic 基线，不在本文重复抄写。
- **既有架构与规范引用**：`.lti/contracts/architecture.md`、`CLAUDE.md`（ADR-001 账号隔离、ADR-003 Handler 薄层、Uber Go Style Guide、OpenAPI 契约先行）、`AGENTS.md`（分层验证范式）、`.lti/memory/attention.md`。
- **本次交付边界**：仅实现 C2 后端五域并发、严格旧客户端兼容、三路径 `save_prompt`、受 PG `jsonb::text` 32 KiB 约束的有界回执与 `projection_mode`、每订阅 2-bit 回声感知 SSE、单一归属源（含 `creative_node_executions` 跨重启来源）、结构化 409 及前端最小消费（**零前端 CSS/样式修改**）。不提前实现 C3 `CanvasSession`、C4 助手 `based_on_revision` / 3D `sync.ts`、C5 个人撤销过滤与 `run-changes`，不修改 `creativedocument.Actor` 与 `creative_scene_jobs` 表结构。

---

## 领域模型与业务规则

### 1. 非负提示词代次、`creativegraph` 五域拆分与懒加载 v1/v2 双读

- **`backend/internal/platform/creativeops/types.go`**：
  - 保留既有 `Revision`（正整数 `>= 1`）不变；新增 `NonNegativeRevision int64`（允许 `>= 0`，JSON 序列化为非负十进制字符串 `^(0|[1-9][0-9]*)$`，反序列化拒绝负值与非法前导零如 `"01"`），用于 `object_states[].prompt_revision`（未建草稿节点为 `"0"`），确保与 OpenAPI `CreativeNonNegativeRevision` 及 `tool_schemas.gen.go` 运行时校验 100% 一致。
- **`backend/internal/platform/creativegraph/state.go`**：
  - 新增 `CanonicalChecked(v any) (json.RawMessage, error)`，传播编码错误（禁止向 `creative_changes.before_after` 静默写入 JSON `null`）；
  - 保留 `NodeFieldsV1(raw, relations)`（原有 4 域），默认 `NodeFields(raw, relations)` 拆分为 **5 域**：`existence`、`placement`、`meta`（`title`、`intent`）、`data`（移出 `title`/`intent`）、`relations`；
  - 新增纯函数 `SplitV1NodeData(raw json.RawMessage) (meta, data json.RawMessage, err error)` 与 `SplitV1NodeHead(h Head) (metaHead, dataHead Head, err error)`：
    - 先验证 `h.Hash == Hash(h.Value)`（真实损坏仍报错 `ErrGraphIntegrity`）；
    - 若 `h.Value` 为 JSON `null`（创建前/删除后墓碑），返回 `metaHead = Head{Token: h.Token, Hash: Hash(null), Value: null}`、`dataHead = Head{Token: h.Token, Hash: Hash(null), Value: null}`；
    - 若 `h.Value` 为 JSON object，抽取 `title`/`intent`（缺失补 `""` 或 `null` 与 `NodeFields` 规则一致）构成规范 `meta` 值，其余键构成规范 `data` 值，**两头共享原 `h.Token`** 并各自按 `Hash(...)` 计算规范哈希。
- **读时按需归一化 v1 `effect_heads`（零批量 JSONB 改写）**：
  - `0090_` 不批量改写 `creative_graph_identities.effect_heads` JSONB；
  - `loadGraph` 加载 `kind == "node"` 身份行时，若 `ident.Heads` 存在 `"data"` 但缺少 `"meta"`，在内存中调用 `SplitV1NodeHead(ident.Heads["data"])` 归一化为 5 键头；仅当该节点实际被新写入修改时，才将 5 键 v2 `effect_heads` 持久化回数据库。
- **`changeDetail` 双格式结构（`backend/internal/creativecanvas/graph_state.go`）**：
  - `schema_version = 1`：存量历史变更；
  - `schema_version = 2`（C2 写入格式）：`node` 含独立 `meta` 域，`before_after` 新增可选 `prompt_changes []promptChange`（0..N 项）：
    ```go
    type promptChange struct {
        NodeID         string          `json:"node_id"`
        DraftID        string          `json:"draft_id"`
        ExistedBefore  bool            `json:"existed_before"`
        BeforeRevision int64           `json:"before_revision"` // 首次保存为 0，避免 Revision(<1) 序列化失败
        AfterRevision  int64           `json:"after_revision"`
        BeforeDraft    *promptSnapshot `json:"before_draft"`
        AfterDraft     *promptSnapshot `json:"after_draft"`
    }
    ```
- **v1/v2 双读与整组撤销（`backend/internal/creativecanvas/undo.go`）**：
  - 读出每条 `creative_changes` 日志时：
    - `detail.SchemaVersion == 1`：对每条 `f.Kind == "node" && f.Field == "data"` 的记录，先按 `SplitV1NodeHead` 验证原 v1 `f.Before`/`f.After` 自身哈希并展开为两条规范 `fieldChange`（`Field: "meta"` 与 `Field: "data"`，保留原 `Before.Token` 与 `After.Token`），即使其中一半的值未变也保留其 `Token` 转换（防止 v1 仅改标题时 `data` 半边 token 链在更早历史撤销中断裂）；
    - `detail.SchemaVersion == 2`：直接沿用 5 域记录（先经 `detail.upgrade()` 兼容版本 UTC 时间）；
  - 随后统一走既有的组内连续性合并（`old.After.Token == f.Before.Token && old.After.Hash == f.Before.Hash`）及组尾对当前归一化 `ident.Heads` 核对；
  - 迁移后只要 `meta` 或 `data` 任一域被独立新写过，其 `state_token` 已换为新 UUID，撤销迁移前 v1 记录必准确报 409；
  - `restoreFields` 重建节点显式合并 `placement`、`meta`、`data` 三组键；生成的逆向变更以 `schema_version = 2` 落盘，同时保存两半的 `state_token` 转换以支持后续 `redo` 与更早 v1 撤销。

### 2. 统一执行者与来源模型（`ChangeActor`）

在 `backend/internal/creativecanvas/actor.go`（新增）定义：
```go
type ActorKind string

const (
    ActorPhotographer  ActorKind = "photographer"
    ActorAgent         ActorKind = "agent"
    ActorExternalAgent ActorKind = "external_agent"
    ActorSystem        ActorKind = "system"
)

type ChangeActor struct {
    Kind                       ActorKind
    SourceRunID                *string
    SourceExternalConnectionID *string
    Reason                     string // "", "auto_fit_size", "generation_publish", "scene_export", "image_edit", "web_import", "run_restore"
}
```
- **强制合法性校验 `Validate()`**（与数据库 4 条 CHECK 约束 1:1 对齐，禁止空 `Kind` 静默回落为 `photographer`）：
  - `Kind` 必为 4 种枚举之一；`SourceRunID` 与 `SourceExternalConnectionID` 互斥；
  - `ActorAgent` 必有 `SourceRunID`、`ActorExternalAgent` 必有 `SourceExternalConnectionID`、`ActorPhotographer` 双来源必为空、`ActorSystem` 可双空或仅其一非空。
- **与 `creativedocument.Actor` 的单向边界**：
  - 所有 `creativecanvas` 写入口直接接收 `ChangeActor`（不再通过不含连接 ID 的 `creativedocument.Actor` 双向绕行；删除 `scene_exports.go` 中的空作者静默回落）；
  - 仅在 `add_node` 创建新 `creativedocument` 时提供单向转换 `toDocumentActor()`（`photographer` / `agent`+`RunID` / `system`；不改动 `creativedocument` 或 `creative_scene_jobs` 表结构）。

### 3. 结构化 409 错误类型与 `auto_rebase_safe` 判定（`conflict.go`）

在 `backend/internal/creativecanvas/conflict.go`（新增）定义 `ConflictDetail`、`ConflictDetails`、`ConflictError`（`Unwrap()` 返回 `ErrVersionConflict` 保持全部既有 `errors.Is` 兼容）。

**单项与整批 `auto_rebase_safe` 决策表**：

| 冲突场景 | 单项 `auto_rebase_safe` | 理由 |
|---|---|---|
| `existence` 冲突（`read_set` 已读目标变成墓碑 `is_live = false`） | `false` | 目标已被删除，不能静默覆盖 |
| `relations` 冲突（破坏性 `expected_member_ids` 不符 / 子树变更） | `false` | 破坏性成员集合变化须人工确认 |
| `prompt` / `meta` / `data` 冲突（目标对象同域被他方推进） | `false` | 真实语义冲突 |
| `placement` 冲突（目标自身位置/父组/手动缩放被推进，且不满足纯高度合并） | `false` | 真实几何冲突 |
| 仅祖先父组 `placement` 落后（如兄弟拖动导致父组扩容，目标自身未冲突）或旧客户端非破坏性 `expected_topology_revision` 落后 | `true` | 非语义冲突，重读快照重算读集即可安全 rebase |
| 整批 `auto_rebase_safe` | `false` 当 `truncated == true` 或存在任一 `false` 项；否则 `true` | 截断时未知剩余项是否安全，强制 `false` |

- **已读目标已删 vs 从未存在（409 vs 404）**：
  - 在 `e.node(id, field)`（及边/输入/版本查找）中，若对象不在当前存活图中：
    - 若 `id` 存在于 `e.ids`（墓碑 `is_live == false`）且调用方的 `v.ReadSet` 包含该 `id`：记录一条 `existence` 冲突（`expected_revision` 取读集值或 `null`，`current_revision: nil`，归因查 `ident.LastChangeIDs["existence"]`），走结构化 409；
    - 若 `id` 从未在当前画布存在或不属于当前账号：保持返回 `ErrNotFound`（404），严守跨账号不可见语义。

---

## 模块职责与协作

| 模块 | 职责（C2 增量） | 依赖边界 |
|---|---|---|
| `backend/internal/platform/store` | 迁移 `0090_`（纯增量 DDL + 标量回填 + 触发器 + `down` 防护）；修复 `seedCreativeGraphIdentities` 补写 `meta_revision` 与 `non_auto_fit_placement_revision`；`realtimeHub` 在 `h.mu` 内维护每订阅 2-bit `pendingScope` 与 `SubscribeRealtimeScoped`；`oauth.go` / `scope.go` / `scope_tx.go` 暴露账号隔离 `ExternalConnectionDisplayNames` | 唯一持有 `external_agent_connections` SQL 与 PostgreSQL LISTEN 连接 |
| `backend/internal/platform/creativeops` | 新增 `NonNegativeRevision`（允许 `0`，用于 `object_states[].prompt_revision`） | 保持现有 `Revision >= 1` 语义不变 |
| `backend/internal/platform/creativegraph` | 5 域 `NodeFields`、`CanonicalChecked`、`SplitV1NodeData`、`SplitV1NodeHead` | 零存储/HTTP 依赖 |
| `backend/internal/platform/realtime` | 新增 `ScopedNotifier` / `ScopedInvalidationSource`；`Stream` 按订阅 `popScope()` 驱动 `ReadInvalidation`，空掩码跳过，心跳不取掩码，读错关流由重连首帧 `full` 兜底 | 不改动有游标 `RunEventSource` |
| `backend/internal/creativecanvas` | 五域并发、完整闭包破坏性保护、三态 `prompt_revision`、`meta_updated_canvas_rev == 0` 严格旧客户端回落、按节点 O(1) `non_auto_fit_placement_revision` 合并、对称三态 `Action`/`ObjectRead` 编解码、三路径 `save_prompt`、单版本 `reuse_version_prompt`、PG `jsonb::text` 32 KiB 有界回执与 `projection_mode`、单一权威归属与 `creative_node_executions` 来源、结构化 409、`EventSource.ReadInvalidation` | 不导入 `creativescene`、`creativemedia`、`creativeagent`、`platform/oauth`、`gin` |
| `backend/internal/creativegeneration` | `AgentGeneration` 增加 `SourceRunID`/`SourceExternalConnectionID` 透传给 `AdmitGenerationInTx` 持久化至 `creative_node_executions` | 沿用现有编排边界 |
| `backend/internal/creativeimageedit` | `AgentCompress` 增加 `SourceRunID`/`SourceExternalConnectionID`，`ApplyAs` 传入显式 `ChangeActor`（`change_reason = "image_edit"`） | 沿用现有边界 |
| `backend/internal/creativeagent` | `canvas_tools.go`（`edit_canvas` 传 `ChangeActor` 且纯改名省略 `Intent`、`set_node_prompt` 改用 `SaveNodePromptAs`、`generate_node` 传 `SourceRunID`）、`web_image_tools.go`（`PlaceWebImagesAs`）、`image_tools.go`（前台与 `compressionTaskSource.settle` 恢复路径均传 `SourceRunID`） | 不提前改 C4 `based_on_revision` |
| `backend/internal/creativescene` & `creativemedia` | `creativescene/exports.go` 与 `jobs_complete.go` 传入显式 `ChangeActor`；`creativemedia/worker.go`（后台绑定清空 `last_operation_id`）与 `candidates.go`（手动采用保留 `c.OperationID`）分开传 `syncOpID` 与 `actor` | 不修改 `creativedocument.Actor` 或 `creative_scene_jobs` 表 |
| `backend/internal/platform/httpapi` | `creativeError` 映射 `*creativecanvas.ConflictError` 到 `ErrorDetails` 并替换失实兜底文案；`CommandCreativeCanvas` 透传新字段与旧回执重放 | 薄层（ADR-003） |
| `frontend/src/creative-canvas/editor` | `queue.ts` 消费结构化 409 文案；`imageEditModel.ts` 在 `auto_rebase_safe === false \|\| truncated === true` 时停止自动重试并展示服务端文案（旧无明细 409 保持兼容）；`WorkspacePage.tsx:1115` 1 行改用 `omitted_reference_count ?? omitted_reference_ids.length` | 零 CSS/样式改动，不做 C3 重构 |

---

## 关键机制

### 1. 迁移 `0090_` 与 `seedCreativeGraphIdentities`

1. **`0090_creative_canvas_concurrency_and_actor.up.sql`**（纯增量 DDL + 标量回填，不批量改写 `effect_heads`）：
   - `creative_canvases`：新增 `last_operation_id TEXT`。
   - `creative_nodes`：新增 `meta_revision BIGINT NOT NULL DEFAULT 1 CHECK (meta_revision > 0)`，回填 `SET meta_revision = data_revision`。
   - `creative_graph_identities`：新增 `meta_revision BIGINT NOT NULL DEFAULT 0`、`prompt_revision BIGINT NOT NULL DEFAULT 0 CHECK (prompt_revision >= 0)`、`non_auto_fit_placement_revision BIGINT NOT NULL DEFAULT 0`、`meta_updated_canvas_rev BIGINT NOT NULL DEFAULT 0`、`last_change_ids JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(last_change_ids) = 'object')`；回填 `kind = 'node'` 的 `meta_revision = data_revision`、`non_auto_fit_placement_revision = placement_revision`，并从 `creative_node_prompt_drafts` 回填 `prompt_revision = d.revision`。
   - `creative_changes`：新增 `actor_kind TEXT NOT NULL DEFAULT 'photographer' CHECK (actor_kind IN ('photographer','agent','external_agent','system'))`、`source_run_id TEXT`、`source_external_connection_id TEXT`、`change_reason TEXT NOT NULL DEFAULT ''`、4 条互斥/必填 CHECK 约束，以及 `creative_changes_source_run_idx` 与 `creative_changes_actor_idx`。
   - `creative_node_prompt_drafts`：新增 `last_change_id TEXT`。
   - `creative_node_executions`：新增 `source_run_id TEXT`、`source_external_connection_id TEXT` 与互斥 CHECK，并从既有 `caller_agent_run_id` 回填 `source_run_id`。
   - 触发器更新：
     - `notify_creative_canvas_changed()` 按 8 张纯画布白名单表且 `target_id IS NOT NULL` 输出 `'Scope', 'canvas'`，其余全部表或账号级通知输出 `'Scope', 'full'`，保留既有 `creative_projects` 仅改 `edited_at` 静默过滤；
     - 在 `creative_assets` 上新增两条窄条件触发器：`creative_assets_character_update_notify`（`AFTER UPDATE OF deleted_at, content_revision_id FOR EACH ROW WHEN ((OLD.kind = 'character' OR NEW.kind = 'character') AND (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR OLD.content_revision_id IS DISTINCT FROM NEW.content_revision_id))`）与 `creative_assets_character_delete_notify`（`AFTER DELETE FOR EACH ROW WHEN (OLD.kind = 'character')`），均执行 `notify_creative_canvas_changed('account')`。
2. **`0090_creative_canvas_concurrency_and_actor.down.sql`**：
   - 仿照 `0040_`/`0080_` 防护范式：若存在 `(before_after->>'schema_version')::int > 1` 或 `actor_kind <> 'photographer'` 或 `effect_heads ? 'meta'` 则 `RAISE EXCEPTION` 显式拒绝有损回滚；否则安全删除两条 `creative_assets` 触发器、还原 `0060_` 版 `notify_creative_canvas_changed()` 并按逆序删索引与新增列。
3. **`store/creative_graph_migration.go`**：
   - `seedCreativeGraphIdentities` 补建身份行时使用 5 域 `NodeFields` 且在 `INSERT` 中显式写入 `meta_revision`（`e.d`）与 `non_auto_fit_placement_revision`（`e.p`）。

### 2. 五域 CAS、破坏性完整闭包、对称三态编解码与按节点 O(1) 系统高度合并

1. **对称三态 Go 编解码（`graph_model.go`）**：
   - `Action` 新增 `IntentSet bool`（`json:"-"`）、`ExpectedMemberIDs []string`（`json:"expected_member_ids,omitempty"`）、`ExpectedMemberIDsSet bool`（`json:"-"`）：
     - `UnmarshalJSON` 允许 `remove_nodes`、`ungroup_nodes`、`duplicate_selection` 携带 `expected_member_ids`；对 `update_metadata` 记录 `_, a.IntentSet = fields["intent"]`；对破坏性动作记录 `_, a.ExpectedMemberIDsSet = fields["expected_member_ids"]`；
     - `MarshalJSON` 对称写出：当 `a.Type == "update_metadata" && a.IntentSet` 时显式保留 `"intent": a.Intent`（含 `""`）；当 `a.ExpectedMemberIDsSet` 时显式保留 `"expected_member_ids"`（含空数组 `[]`）。
   - `ObjectRead` 新增 `MetaRevision creativeops.Revision`、`PromptRevisionSet bool`（`json:"-"`）、`PromptRevision *creativeops.Revision`（自定义 `UnmarshalJSON` 与 `MarshalJSON` 对称保留缺失 / `null` / `"N"` 三态）；
   - `ReadSetFor(c Canvas)` 补齐 `MetaRevision: n.MetaRevision` 及基于快照草稿与 `ObjectStates` 的三态 `PromptRevision`（有草稿填 `PromptRevisionSet = true, PromptRevision = &n.Prompt.Revision`，无草稿填 `PromptRevisionSet = true, PromptRevision = nil`）。
2. **破坏性子树完整闭包（对齐 Epic `contracts.md:211`）**：
   - `remove_nodes`、`ungroup_nodes`、`duplicate_selection` 统一复用 `e.closure(...)` 计算完整后代成员闭包（其中 `ungroup_nodes` 为 `e.closure([]string{a.NodeID})`，实际重挂仍仅改直接子节点 `ParentID/X/Y`，并对被删组节点 G 自身要求 `meta` 与 `placement` 保护）；
   - 双重缺参判断：若任一破坏性动作 `ExpectedMemberIDsSet == false` 且 `v.ExpectedTopologyRevision < 1`，直接返回 400 `validation_failed`；
   - 带 `expected_member_ids`：比较规范化排序后的集合与实际 `closure` 完全相等，否则记录 `relations` 冲突（`auto_rebase_safe = false`）；对 `remove_nodes` 额外要求闭包内所有节点校验 `meta`、`data` 与三态 `prompt`；
   - 仅带 `expected_topology_revision`（旧客户端）：验证 `v.ExpectedTopologyRevision == c.TopologyRevision`，且对 `remove_nodes` 闭包内节点若存在 `meta_updated_canvas_rev != 0`（而旧读集无 `meta_revision`）或存在现存提示词草稿（而旧读集无 `prompt_revision`），保守返回结构化 409 拦截误删。
3. **严格旧客户端改名回落（关闭 `move_node` 回执反例）**：
   - 当 `fields["meta"]` 为真且 `r.MetaRevision < 1`：**仅当 `r.DataRevision == ident.D && ident.MetaUpdatedCanvasRev == 0` 才允许放行**；一旦节点发生过任何 `meta` 写入（`MetaUpdatedCanvasRev > 0`），后续任何 `data` 写入或 `move_node` 回执绝不重开回落，必返 `meta` 域 409。
4. **按节点追踪的 O(1) 系统纯高度自适应合并**：
   - `fitMediaSize(n *Node, r creativecontent.Revision) (heightOnly bool)`：当且仅当确实改变了 `Height`、未改变 `Width`（即未触发 `n.Height > 100000` 缩宽分支）时返回 `true`；
   - 在 `persistGraph` 的 `graphPersistence` 选项中传入 `AutoFitHeightOnly map[string]bool`（仅由 `publish.go`、`image_edit.go`、`media_ports.go` 及填充类操作中直接调用 `fitMediaSize` 返回 `true` 且几何校验确为纯高度变化的节点置位）；
   - `persistGraph` 推进节点 `placement_revision` 时：仅当 `autoFitHeightOnly[id] == true` 且该节点本次 `placement` 变化确实仅改变了 `Height`（`ParentID/X/Y/Width/ZOrder` 全不变）时**不推进** `ident.NonAutoFitP`；其余一切情况（含手动 `resize_node`、超长图 `Height > 100000` 缩宽、`reparent`、父组 `expandGroups` 扩容、移动、创建/删除、撤销恢复）一律推进 `ident.NonAutoFitP = ident.P`；
   - 纯位移 `move_node`/`move_nodes`（批次内全部动作为纯位移）校验每个目标及所需祖先：对某目标节点若 `r.PlacementRevision < ident.P` 但 `r.PlacementRevision >= ident.NonAutoFitP` 且 `ident.Live` 且未改变父组，允许保留最新 `n.Height` 合并并置 `e.heightMerged = true`（强制回执 `projection_mode = "snapshot_required"`）；组内任一目标或祖先发生硬冲突均收集并回滚整批返回 409。
5. **`expandGroups()` 修复与补齐**：
   - 仅当 `minX != 0 || minY != 0`（直接子节点发生坐标补偿）时才对直接子节点调用 `e.need(id, "placement")` 并更新 `n.X/n.Y`；
   - 在 `publish.go`、`image_edit.go`、`media_ports.go`（`BindNodeRevisionInTx`）的 `fitMediaSize` 之后补齐 `expandGroups()`，确保父组包围盒始终同步更新（且父组自身推进 `non_auto_fit_placement_revision`）。

### 3. 三路径 `save_prompt`、连带多草稿快照与单版本 `reuse_version_prompt`

- **三路径精确分流（`prompt.go` + `prompt_fastpath.go`）**：
  - 公共前置：`lockCanvas` → 单行查目标节点与身份行 → 验节点存活、类型版本、`PromptMode != "unavailable"` → `readPrompt` → 校验 `ExpectedRevision`（不符直返 `prompt` 域结构化 409）；
  - 规范化 `v.References`（调用 `validReference` 校验 `slot`/`role`/`ordinal >= 0`/去重槽位/二选一）并与 `existing.References` 均按 `(Slot, Ordinal)` 排序，逐项比较 5 元组 `(Slot, Ordinal, Role, SourceNodeID, ContentRevisionID)`：
    1. **路径 1（空→空）**：O(1) 不加载图；递增 `ident.PromptRevision` 并令 `p.Revision = ident.PromptRevision`（新建草稿亦从单调代次递增不撞 1）；插/更新 `creative_node_prompt_drafts`（写入 `last_change_id`）；写 `creative_changes`（`schema_version: 2`, `reversible: false`, `prompt_changes: [...]`, 显式 `ChangeActor`, `CanonicalChecked`）；调用 `advanceCanvasWithOp(..., &operation)`；返回 `PromptResult{OperationID, ProjectionMode: "in_place", References: []NodeInput{}, ...}`。
    2. **路径 2（非空且 5 元组列表完全等价，`k ≤ 50`）**：跳过 `loadGraph`/`cloneGraph`/全图 DFS/`planChanges`；逐项校验 `SourceNodeID`（单次批量查 `creative_nodes` 验证存活、同画布、类型版本、有端口、角色引用兼容）与 `ContentRevisionID`（**必调 `creativecontent.RequireUsable(ctx, tx, *ref.ContentRevisionID, "display")`** 及种类/角色校验）；复用既有 `creative_node_prompt_refs` 行与真实持久化 `revision`（按 `(ordinal, id)` 序输出到 `PromptResult.References`）；记录 `prompt_changes[]` 并为两侧全部直接 `content_revision_id` 写 30 天 `creative_change_content_refs` 持有根；推进草稿、身份表、画布与 `last_operation_id`；返回经 24 KiB 预算检查的 `in_place` 回执。
    3. **路径 3（引用有任意增删改，含交换 ordinal）**：走完整 `loadGraph` + 源节点/内容授权校验 + 边与提示词联合 DFS 无环校验（**去除全局 `topology_revision` 强锁**，保留对已删旧引用 ID、引用源节点与目标节点变更字段的 `validateReadSet` 校验）+ `persistGraph`；写入 `prompt_changes[]` 与 30 天持有根；**固定返回 `projection_mode = "snapshot_required"`（省略 `references`）**，数据库持久化引用行使用真实 `ident.D`。
- **删源节点连带更新多草稿（`graph_state.go` `persistGraph`）**：
  - 保持既有 `touched[input.NodeID]["data"] = true` 不变量（满足 `TestSourceRemovalAndUndoInvalidatePromptReferences`）；
  - **在释放引用行（`tx.Delete`）之前**，先按受影响 `draft_id` 去重读取完整 `before_draft`（含该草稿下所有未改动与将改动引用，如直接 `content_revision_id` R）；在图更新后结合 `after.Inputs` 构造 `after_draft`；对每个受影响草稿推进一次 `creative_node_prompt_drafts.revision`、`last_change_id` 与所属节点的 `creative_graph_identities.prompt_revision`；汇总为 `changeDetail.PromptChanges`（0..N 项）并对两侧全部直接 `content_revision_id` 调用 `retainChange` 写入 30 天持有根。
- **`reuse_version_prompt`**：单条读取目标 `creative_node_versions` 及其 `creative_node_version_input_refs`，完成后强制 `projection_mode = "snapshot_required"`。

### 4. PG `jsonb::text` 32 KiB 有界回执与 `projection_mode`（`receipt_budget.go`）

- **PG-safe 字节估算函数**：
  ```go
  func estimateJSONBBytes(compact []byte) int {
      // PostgreSQL jsonb::text 会在每个 ':' 和 ',' 后补 1 字节空格（对象/数组结构分隔符），
      // 统计全部 ':' 与 ',' 作为紧凑 JSON 的保守上界（O(N)，无额外分配）。
      extra := 0
      for _, b := range compact {
          if b == ':' || b == ',' {
              extra++
          }
      }
      return len(compact) + extra
  }
  ```
- **统一裁剪策略（软预算 `receiptSoftBudgetBytes = 24 * 1024`，严守 PG `octet_length(response::text) <= 32768`）**：
  - 针对最终落库响应体（含 `ChangeResult`、`PromptResult` 嵌套 `ChangeResult`、`PublishResult` 嵌套 `Change`、`ApplyResult` 嵌套 `ChangeResult`、`NodeResult`）执行估算：
  - 若 `estimateJSONBBytes(body) > 24 KiB`：
    1. 强制置 `ProjectionMode = "snapshot_required"`，清空 `ChangeMember = nil`（及 `PromptResult.References = nil`）；
    2. 若仍 `> 24 KiB` 且 `len(OmittedReferenceIDs) > 0`：记录 `count := len(OmittedReferenceIDs)` 写入 `OmittedReferenceCount = &count`，并将 `OmittedReferenceIDs = []string{}`（或按预算保留前段，推荐超限时直接置空 + 准确 `omitted_reference_count`，实现极简且前端 1 行消费）；
    3. 若仍 `> 24 KiB`（如 100 节点 `duplicate_selection`）：因已声明 `snapshot_required`（客户端必拉全图），清空 `ObjectResults = []ObjectResult{}` 与 `IDMapping = map[string]string{}`（保留 `CreatedIDs` 供前端 `deferredSelection` 消费与 `RemovedIDs`，100 条仅约 4.5 KiB），最后复核确保远低于 32 KiB 硬上限。
- **`in_place` 严格 4 类白名单**（必须全部满足且 `estimateJSONBBytes <= 24 KiB`）：
  1. 路径 1 或路径 2 的 `save_prompt`（永不回显 `text`/`parameters`）；
  2. 批次内全部动作均为纯 `update_metadata`；
  3. 批次内全部动作均为 `move_node`/`move_nodes`，且**全部目标节点 `ParentID == nil`（纯顶层）**、**未触发 `expandGroups` 改动任何节点**、**未发生高度合并（`!e.heightMerged`）**；
  4. 批次内全部动作均为空节点 `resize_node`（`ContentRevisionID == nil` 且 `ParentID == nil` / 无任何父组或兄弟几何副作用）。
- **`change_member.touched_objects`**：仅在 `projection_mode == "in_place"` 且可逆时构造，**严格从真实字段变更 `changes` 去重生成**，绝不从移动回执补入的未动目标生成。

### 5. 每订阅 2-bit 掩码回声感知 SSE 与全写入口 `last_operation_id` 边界

- **`store/realtime_events.go`**：
  - `realtimeTopic` 增加 `Scope string`（`json:"Scope"`）；
  - 每订阅 `realtimeSub{wake chan struct{}, pendingScope uint8}` 由 `h.mu` 保护；
  - `SubscribeRealtimeScoped` 建连初态写入 `sub.pendingScope = realtimeScopeFull`；握手 `select` 中消费 `<-sub.wake` **绝不调用 `popScope()`**，重投 `sub.wake <- struct{}{}` 后返回，保证 `Stream.Serve()` 首次 `drain()` 必拿到 `scope = "full"`；
  - `invalidate(key)` 当 `key.Account == ""`（重连）或 `key.ID == ""`（账号级）或 `key.Scope != "canvas"` 时 OR `realtimeScopeFull`，否则 OR `realtimeScopeCanvas`；
  - `popScope()` 在 `h.mu` 内原子取走并清零 `pendingScope`，返回 `""` / `"canvas"` / `"full"`。
- **`platform/realtime/realtime.go` & `creativecanvas/events.go`**：
  - 心跳分支仅做 `recheck` + `: heartbeat\n\n`，**绝不调用 `popScope()` 或 `drain()`**；
  - `drain()` 取走 `invScope := st.popScope()`（空串直接 `return true`；若无 `ScopedNotifier` 退回 `"full"`），调用 `EventSource.ReadInvalidation(ctx, scope, id, invScope)`（经 `lostAccess` 包装，删画布或失权仍发 `event: unavailable` 后关闭）；
  - `ReadInvalidation` 在单次 `WithReadSnapshot` 内读 `creative_canvases.(revision, last_operation_id)` 输出 `{"scope":"canvas","canvas_revision":"...","operation_id":...}` 或 `{"scope":"full","canvas_revision":"..."}`。
- **`advanceCanvasWithOp(ctx, tx, c, structural, syncOpID *string)` 完整覆盖**：
  - 同步命令（`batch`/`single_commands`/`save_prompt`/`reuse_version_prompt`/`undo`/`redo`/`image_edit`/手动 `candidates.go` 绑定）：传 `&operation` 写入 `last_operation_id`；
  - 全部后台写（`publish.go`、`execution.go` `Request`/`Work`/`finishExecution`、`execution_stage.go` `checkpoint`、`generation.go` `AdmitGenerationInTx`/`Start`/`Complete`/`Cancel`、`creativemedia/worker.go` 自动绑定）：传 `nil` 显式置 `last_operation_id = NULL`。

---

## 局部设计与偏差

1. **采用读时按需归一化 v1 `effect_heads`（零 `MigrateUp` 批量改写 JSONB）**：相比原草案的启动期全表 `upgradeCreativeGraphMetaHeads`，不仅零启动扫描锁风险、避免与任何旧进程冲突，且逻辑更简、回滚边界更清晰（`0090_.down.sql` 检测存在 v2/非摄影师记录即显式拒绝）。
2. **外部助手展示名解析下沉至 `store` 作用域方法 `ExternalConnectionDisplayNames`**：避免 `creativecanvas` 导入 `platform/oauth`，天然保持事务内账号隔离。
3. **保留删源节点递增依赖节点 `DataRevision` 的既有行为**：源码 `graph_consistency_test.go:165,173` 明确依赖该不变量，C2 予以保持不破坏既有测试，同时在 `persistGraph` 释放引用行前正确捕获连带多草稿 `prompt_changes[]` 与 30 天持有根。
4. **共享契约 3 项小修订已同步写入父 Epic v4 草稿**：① `object_states[].prompt_revision` 使用非负 `CreativeNonNegativeRevision`；② 旧客户端改名回落收紧为 `meta_updated_canvas_rev == 0` 并移除冗余列 `data_updated_canvas_rev`；③ 补齐超 32 KiB 预算时 `omitted_reference_count` 与 `snapshot_required` 精简形状。待 Owner 一次确认 Epic v4 + C2 `--plan`。

---

## 接口与数据契约

- **契约状态**：**扩展（100% 向后兼容）**，对应 `epic bind --deliver` 的 4 项 Epic 契约（待 Epic v4 批准后刷新绑定）：
  - `data: ADD 画布并发版本域与变更归属`
  - `api: ADD 画布命令细粒度并发与结构化冲突`
  - `api: MODIFY 画布实时失效通知流`
  - `patterns: ADD 2D 画布对象级并发与服务端保护规则`
- **OpenAPI 精确改动清单（`api/openapi.yaml`）**：
  - 新增 `CreativeNonNegativeRevision`（`pattern: '^(0|[1-9][0-9]*)$'`, `maxLength: 19`）与 `CreativeCanvasConflictDetails`（加入 `ErrorDetails.oneOf`）；
  - `CreativeGraphRead` 新增 `meta_revision`、`prompt_revision`（`nullable: true`）；
  - `CreativeGraphObjectResult` 新增 `meta_revision`、`prompt_revision`（`$ref: '#/components/schemas/CreativeNonNegativeRevision'`）；
  - `CreativeCanvasNode` 新增 `meta_revision`；`CreativeChangeSummary` 新增 `actor_kind`、`source_run_id`、`source_external_connection_id`、`actor_display_name`；
  - `CreativeGraphAction.oneOf` 下 3 个破坏性动作（`CreativeActionRemoveNodes`、`CreativeActionUngroupNodes`、`CreativeActionDuplicateSelection`）新增可选 `expected_member_ids`；
  - `CreativeAddNodePayload`、`CreativeSavePromptPayload`、`CreativeReuseVersionPromptPayload` 从 `required` 中移出 `expected_topology_revision`（保持字段定义供旧客户端兼容）；
  - `CreativeChangeResult` 新增 `operation_id`、`projection_mode`、`omitted_reference_count`、`change_member`；`CreativeNodeCommandResult` 新增 `operation_id`、`projection_mode`、`meta_revision`；`CreativePromptResult` 新增 `operation_id`、`projection_mode`、`references`；
  - 更新 `/creative/canvases/{id}/events` 200 描述与 `cccv_` 样例；运行 `make generate` 提交全部生成物，并对命令 POST 的字段缺失/`null`/空数组做真实 HTTP 测试验证。

---

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/platform/store/migrations/0090_creative_canvas_concurrency_and_actor.up.sql` | 新增 | 纯增量 DDL、标量列回填、约束索引、白名单触发器与角色资产 `UPDATE`/`DELETE` 窄触发器 |
| `backend/internal/platform/store/migrations/0090_creative_canvas_concurrency_and_actor.down.sql` | 新增 | 存在 v2/非摄影师记录时显式拒绝，否则安全可逆回滚 |
| `backend/internal/platform/store/creative_graph_migration.go` | 修改 | 更新初始种子支持五域并显式写入 `meta_revision` 与 `non_auto_fit_placement_revision` |
| `backend/internal/platform/store/realtime_events.go` | 修改 | `realtimeHub.mu` 内每订阅 2-bit `pendingScope` 与 `SubscribeRealtimeScoped`（握手不消费掩码） |
| `backend/internal/platform/store/oauth.go` | 修改 | 新增账号隔离批量查询 `externalConnectionDisplayNames` |
| `backend/internal/platform/store/scope.go` | 修改 | 为 `ReadTxAccountScope` / `TxAccountScope` 暴露 `ExternalConnectionDisplayNames` |
| `backend/internal/platform/store/scope_tx.go` | 修改 | 实现 `ExternalConnectionDisplayNames` 委托 |
| `backend/internal/platform/creativeops/types.go` | 修改 | 新增 `NonNegativeRevision`（支持 `0`） |
| `backend/internal/platform/creativegraph/state.go` | 修改 | 五域 `NodeFields`、`CanonicalChecked`、`SplitV1NodeData`、`SplitV1NodeHead` |
| `backend/internal/platform/realtime/realtime.go` | 修改 | 新增 `ScopedNotifier` / `ScopedInvalidationSource`，按订阅 `popScope()` 驱动 `ReadInvalidation`（心跳不取掩码） |
| `backend/internal/creativecanvas/actor.go` | 新增 | `ChangeActor` 定义、强制合法性校验与向 `creativedocument.Actor` 单向转换 |
| `backend/internal/creativecanvas/conflict.go` | 新增 | `ConflictDetails` / `ConflictError`、多冲突收集、墓碑 `existence` 冲突、50 项截断、`auto_rebase_safe` 决策与日志归因 |
| `backend/internal/creativecanvas/receipt_budget.go` | 新增 | PG `jsonb::text` 上界估算、24 KiB 软预算裁剪（含 `omitted_reference_count`）、`projection_mode` 4 类纯顶层白名单与轻量 `ChangeMember` |
| `backend/internal/creativecanvas/prompt_fastpath.go` | 新增 | 路径 1（空→空 O(1)）与路径 2（5 元组规范等价非空 O(k) 必验存活/端口/授权）`save_prompt` 与 30 天直接引用持有 |
| `backend/internal/creativecanvas/reader.go` | 修改 | `canvasReader` 接口补充 `ExternalConnectionDisplayNames` |
| `backend/internal/creativecanvas/service.go` | 修改 | `Node.MetaRevision`、`NodeResult` 新字段、`advanceCanvasWithOp`（同步写与后台置空分离） |
| `backend/internal/creativecanvas/node_view.go` | 修改 | `Node.MarshalJSON` 输出 `meta_revision` |
| `backend/internal/creativecanvas/graph_model.go` | 修改 | `ObjectRead`/`Action` 对称三态编解码、`ReadSetFor`、新响应字段与 `schema_version = 1 & 2` 快照双读 |
| `backend/internal/creativecanvas/graph_state.go` | 修改 | 读时按需归一化 v1 `effect_heads`、五域 `planChanges`、`persistGraph`（写 v2、`CanonicalChecked`、按节点 `non_auto_fit_placement_revision`、释放引用前捕获连带多草稿 `prompt_changes[]` 与 30 天持有、显式 `ChangeActor`） |
| `backend/internal/creativecanvas/graph_commands.go` | 修改 | 去非破坏性 `topology_revision` 强锁、完整闭包破坏性保护、三态 `prompt_revision`、`meta_updated_canvas_rev == 0` 严格旧客户端回落、按节点 O(1) 高度合并、`update_metadata` 走 `meta` 域、`expandGroups` 零位移修复、墓碑 409 与有界回执 |
| `backend/internal/creativecanvas/single_commands.go` | 修改 | `AddNode` 去全局拓扑强锁、`MoveNode`/`ReplaceContent` 对齐显式 `ChangeActor` 与 `NodeResult` 新字段 |
| `backend/internal/creativecanvas/prompt.go` | 修改 | `SaveNodePromptAs`、三路径 `savePromptInTx`、有界回执 `PromptResult`、`prompt_changes[]` 与结构化 409 |
| `backend/internal/creativecanvas/versions.go` | 修改 | `ReuseVersionPrompt` 单版本查询与 `snapshot_required` |
| `backend/internal/creativecanvas/undo.go` | 修改 | `schema_version = 1 & 2` 规范化双头双读与组撤销（保留两半 token 链）、`restoreFields` 补齐 `meta`、显式 `ChangeActor` |
| `backend/internal/creativecanvas/publish.go` | 修改 | 读 `creative_node_executions` 来源列签名 `system`+`source_*`、追踪 `fitMediaSize` 高度节点、补齐 `expandGroups()`、清空 `last_operation_id` |
| `backend/internal/creativecanvas/execution.go` | 修改 | `NodeExecution` 读写来源列、`Request`/`Work`/`finishExecution` 清空 `last_operation_id` |
| `backend/internal/creativecanvas/execution_stage.go` | 修改 | `checkpoint` 调用 `advanceCanvasWithOp(..., nil)` 清空 `last_operation_id` |
| `backend/internal/creativecanvas/generation.go` | 修改 | `AdmitGenerationInTx` 接收并持久化 `source_run_id`/`source_external_connection_id`、全部状态推进清空 `last_operation_id` |
| `backend/internal/creativecanvas/image_edit.go` | 修改 | 接收显式 `ChangeActor`（`change_reason = "image_edit"`）、补齐 `expandGroups()`、结构化 409 |
| `backend/internal/creativecanvas/media_ports.go` | 修改 | `fitMediaSize` 返回 `heightOnly bool`；`BindNodeRevisionInTx` 显式接收 `ChangeActor` 与 `syncOpID *string` 并补齐 `expandGroups()` |
| `backend/internal/creativecanvas/scene_exports.go` | 修改 | 接收显式 `ChangeActor`（删除空作者静默回落）与 `change_reason = "scene_export"` |
| `backend/internal/creativecanvas/web_imports.go` | 修改 | 新增 `PlaceWebImagesAs` 传入显式 `ChangeActor`（`change_reason = "web_import"`） |
| `backend/internal/creativecanvas/document_fixture.go` | 修改 | `persistGraph` 调用补齐显式 `ChangeActor` |
| `backend/internal/creativecanvas/events.go` | 修改 | 实现 `ScopedInvalidationSource.ReadInvalidation`（保留 `lostAccess`），单事务输出 `{scope, canvas_revision, operation_id?}` |
| `backend/internal/creativecanvas/tool_schemas.gen.go` | 修改 | `make generate` 自动更新 |
| `backend/internal/creativegeneration/{agent.go,service.go}` | 修改 | `AgentGeneration` 与 `requestInTx` 透传执行来源至 `AdmitGenerationInTx` |
| `backend/internal/creativeimageedit/{apply.go,agent.go}` | 修改 | `ApplyAs` 与 `AgentCompress` 透传显式 `ChangeActor` / 来源 |
| `backend/internal/creativeagent/{canvas_tools.go,web_image_tools.go,image_tools.go}` | 修改 | 全量传入 `ActorAgent` + `SourceRunID`（含 `canvas_tools.go` 纯改名省略 `Intent`、`image_tools.go` 恢复路径透传 `task.SourceRunID`） |
| `backend/internal/creativescene/{exports.go,jobs_complete.go}` | 修改 | 向 `PlaceSceneExportsInTx` 传递显式 `ChangeActor` |
| `backend/internal/creativemedia/{worker.go,candidates.go}` | 修改 | `worker.go` 后台绑定传 `syncOpID = nil`、`candidates.go` 手动采用传 `syncOpID = &c.OperationID` 与显式 `ChangeActor` |
| `backend/internal/platform/httpapi/{creative_canvas.go,api.gen.go}` | 修改 | `creativeError` 映射 `*creativecanvas.ConflictError` 并替换失实兜底文案；生成物更新 |
| `api/openapi.yaml` | 修改 | 同步全部新 schema、移除非必填拓扑版本、更新 `/events` 200 描述与 `cccv_` 样例 |
| `frontend/src/api/schema.d.ts` | 修改 | `make generate` 自动更新 |
| `frontend/src/creative-canvas/editor/{queue.ts,imageEditModel.ts,WorkspacePage.tsx}` | 修改 | 消费结构化 409 文案、不安全/截断 409 停止 `imageEditModel` 自动重试、`WorkspacePage.tsx:1115` 使用 `omitted_reference_count ?? omitted_reference_ids.length`（零样式改动） |
| 对应测试文件（`store/*_test.go`、`realtime/realtime_test.go`、`creativecanvas/*_test.go`、`httpapi/*_test.go`、`creativeagent/*_test.go`、`frontend/scripts/*.test.ts`） | 新增/修改 | 覆盖全部 AC-C2-1 ~ AC-C2-7 场景与反例 |

---

## 验证与交付

1. **容器集成与反例测试**（复用 `storetest.NewURL(t)`，遵守 `AGENTS.md` 与 `.lti/memory/attention.md` 分层与串行纪律）：
   - `make check-go PKG=./internal/platform/creativeops/...`、`./internal/platform/creativegraph/...`、`./internal/platform/realtime/...`
   - `make check-go PKG=./internal/platform/store/...`（迁移 `0090_` `up`/`down` 与含 v2 数据拒退、`seedCreativeGraphIdentities` 新列填充、双订阅首帧握手与 2-bit 掩码独立性、角色资产 `UPDATE`/`DELETE` 触发器、同事务双 scope、重连、展示名跨账号隔离）
   - `make check-go PKG=./internal/creativecanvas/...`（覆盖 AC-C2-1 ~ AC-C2-7 全部核心与反例：首次保存 `prompt_revision = 0` 日志与快照、两类旧客户端改名反例含 `move_node` 回执、嵌套解组完整闭包、402 节点/800 外部入边 & 100 节点 `duplicate_selection` 真实 PG 32 KiB 约束与 `omitted_reference_count`、32,000 汉字 + 8 KiB 参数 + 50 引用、旧回执按旧 JSON 形状重放、50 vs 500 节点三路径 `save_prompt` 与撤权拦截、删源节点连带多草稿与额外直接引用 30 天持有、按节点 `non_auto_fit_placement_revision` vs 父组派生扩容/手动 `resize`/缩宽/`reparent`、墓碑 409 vs 从未存在 404、超 50 项截断与超期 `unknown` 作者、跨重启 `publish` 保留来源、`checkpoint`/后台绑定清空 `last_operation_id`、v1 整组撤销/半边未变 token 链/已撤再 `redo`/迁移后改 `meta` 再撤 v1 报 409）
   - `make check-go PKG=./internal/creativegeneration/...`、`./internal/creativeimageedit/...`、`./internal/creativescene/...`、`./internal/creativemedia/...`、`./internal/platform/httpapi/...`（含 POST 缺失/`null`/空数组与结构化 409 真实 HTTP 验证）、`./internal/creativeagent/...`
2. **契约与前端门禁**：
   - `make generate-check`（零漂移验证）
   - `make check-frontend`（lint + tsc/build + 全部前端单测，含 `queue.ts` 结构化 409、`imageEditModel.ts` 不安全 409 停重试与无明细旧 409 兼容）
3. **本机资源与并发约束**：重型测试包串行执行，合并回 `develop` 前在主检出执行 `make check-merge`。

---

## 未决事项

- **无阻塞 C2 实施的未决项**（原 Epic U1 迁移编号已确定为 `0090_`；并行线 `2026-10-21-creative-mcp-server` 独立未提交草稿不在本子项改动范围内）。
