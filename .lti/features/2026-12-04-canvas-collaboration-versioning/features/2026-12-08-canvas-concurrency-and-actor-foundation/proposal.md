---
risk:
  factors:
    - data-migration
    - concurrency
    - perf-sensitive
    - broad-impact
behavior: changed
reads:
  - creative/canvas
  - creative/documents
  - creative/external-agents
decisionsPending: false
---
# 本次交付

## Why

C2（`canvas-concurrency-and-actor-foundation`）是 Epic `canvas-collaboration-versioning`（基线 v4 草稿，待与本子项一并批准）的第二批串行子项（承接已结案集成的 C1 `canvas-sync-stabilize`），完整承担 **Epic AC-2**、**Epic AC-3**，以及 **Epic AC-8** 中数据迁移、有界回执、三路径提示词、SSE 覆盖矩阵、旧请求/旧回执/v1 历史兼容、账号隔离与 OpenAPI 门禁的交付责任。

C1 与止血热修（`839cfe86`）已解决单窗口幽灵保存与 SSE 空闲心跳风暴，但 2D 画布后端仍存在四大结构瓶颈，必须在 C3 前端 Local-First 重构前落地：
1. **全局拓扑强互斥与冲突域耦合**：任意新增/连线/编解组仍受画布级 `topology_revision` 串行锁死；标题/意图与内容/版本共享 `data_revision`，导致后台生图期间仅改标题触发发布 `conflicted`；破坏性删除/解组缺少预期子树成员与三态草稿保护，且系统高度自适应会误撞纯位移操作。
2. **多写入者归属断链与失实 409 文案**：`creative_changes` 未记录执行者与来源，`creative_node_executions` 未持久化来源运行/连接（进程重启后异步发布丢来源），409 响应缺少结构化对象/域/写入者明细，前端只能统一提示「内容已被其他窗口修改」。
3. **`save_prompt` 全图开销与 32 KiB 幂等回执风险**：每次提示词自动保存均加载并克隆整张画布、执行全图 DFS；同时 `creative_operation_receipts.response` 存在 32 KiB PostgreSQL `jsonb::text` 硬约束，长提示词、100 节点复制或大量 `omitted_reference_ids` 均可能导致合法写入回滚。
4. **SSE 通知缺少回声作用域与角色资产覆盖**：`realtimeHub` 仅传递无负载 `chan struct{}`，客户端无法区分纯画布自包含写与跨资源/执行态变更，且 `creative_assets` 角色卡变更缺少 `full` 通知触发器。

## What Changes

本子项严格聚焦 **2D 后端并发底座、三路径提示词、有界回执、回声感知 SSE、单一归属源与最小 409 文案消费**（不涉及任何前端样式开发，不做 C3 `CanvasSession` 重构、不做 C4 助手 `based_on_revision` / 3D `sync.ts`、不做 C5 个人撤销过滤与本轮改动清单）：

1. **前向 SQL 迁移 `0090_creative_canvas_concurrency_and_actor.{up,down}.sql`（锁定编号 `0090_`）**：
   - 纯增量扩展 `creative_canvases.last_operation_id`、`creative_nodes.meta_revision`、`creative_graph_identities.{meta_revision, prompt_revision, non_auto_fit_placement_revision, meta_updated_canvas_rev, last_change_ids}`、`creative_changes.{actor_kind, source_run_id, source_external_connection_id, change_reason}` 及两张查询索引、`creative_node_prompt_drafts.last_change_id`、`creative_node_executions.{source_run_id, source_external_connection_id}`；
   - 安全回填标量列（`meta_revision`、`prompt_revision`、`non_auto_fit_placement_revision`、存量 `actor_kind = 'photographer'`、`source_run_id`）并修复 `seedCreativeGraphIdentities` 写入新列；**不批量改写未触碰节点的 `effect_heads` JSONB**，由服务端在读时按需对缺 `meta` 键的 v1 头做内存归一化，且 `down` 迁移在已存在 v2 或非 `photographer` 记录时显式拒绝回滚；
   - 更新 `notify_creative_canvas_changed()` 输出白名单 `Scope: 'canvas' | 'full'`，并新增 `creative_assets` 角色资产窄条件 `UPDATE`/`DELETE` `full` 触发器。
2. **五域并发、`schema_version = 1 & 2` 双读与严格安全旧客户端兼容**：
   - `creativegraph.NodeFields` 拆分独立 `meta` 域（`title`、`intent`），提供 `CanonicalChecked`（杜绝编码失败静默变 JSON `null`）与 v1 头拆分函数；`graph_model.go` 与 `undo.go` 完整支持 `schema_version = 1 & 2` 双读与整组撤销（含半边值未变的 token 链保持及 `restoreFields` 重建 `meta`）；
   - `add_node`（含 `single_commands.go`）/ `connect_reference` 等非破坏性结构命令去除全局 `topology_revision` 强锁，行锁内保留存活、上限、唯一边与最终图 DFS 无环校验；
   - 破坏性/子树命令（`remove_nodes`、`ungroup_nodes`、`duplicate_selection`）统一凭 `e.closure` 校验含嵌套子组的完整 `expected_member_ids` 闭包与受保护域（含被删组 `meta` 及三态 `prompt_revision`），**同时省略 `expected_member_ids` 与 `expected_topology_revision` 时必拒（400）**；旧客户端仅带 `expected_topology_revision` 时保守拦截误删；
   - `update_metadata` Go 编解码对称三态保留省略的 `intent`（显式 `""` 清空），仅校验/推进 `meta_revision` 与 `meta_updated_canvas_rev`；旧客户端省略 `meta_revision` 改名**仅当 `read_set.data_revision == node.data_revision && meta_updated_canvas_rev == 0` 放行**（后续内容写绝不重开回落，彻底堵住 `meta==data` 与 `move_node` 回执两类反例）；
   - 纯位移 `move_node`/`move_nodes` 凭**按节点追踪的** `non_auto_fit_placement_revision` 实现 O(1) 系统纯高度 `auto_fit_size` 合并（手动仅改高度 `resize`、超长图 `Height > 100000` 缩宽、`reparent`、父组派生扩容均推进各自水位并拒绝静默合并）；修复 `expandGroups()` 零位移不加兄弟读集，并在 `publish.go`、`image_edit.go`、`media_ports.go` 补齐 `expandGroups()`。
3. **三路径 `save_prompt`、单版本 `reuse_version_prompt` 与 30 天内容持有**：
   - 路径 1（空→空引用）O(1) 单节点事务；路径 2（按 `(Slot, Ordinal, Role, SourceNodeID, ContentRevisionID)` 规范等价的非空引用，`k ≤ 50`）跳过全图加载/DFS 但必验每个 `source_node_id` 存活/同画布/类型版本/端口/角色兼容与每个 `content_revision_id` 的 `RequireUsable(..., "display")` 授权；路径 3（引用增删改）去全局拓扑强锁走完整图无环校验与 `persistGraph`；
   - `creative_changes.before_after.prompt_changes[]`（0..N 数组，使用非负 `int64` `before_revision` 避免首次保存 `0` 序列化失败）记录单次保存与删源节点连带推进的多草稿变更（释放引用行前读取完整 `before_draft`），并将两侧全部直接 `content_revision_id` 写入 30 天 `creative_change_content_refs`（保留删源节点递增依赖节点 `DataRevision` 的既有不变量）；`reuse_version_prompt` 改为单版本查询并返回 `projection_mode = "snapshot_required"`。
4. **受 32 KiB PG `jsonb::text` 硬上限约束的有界回执与服务端背书 `projection_mode`**：
   - 对最终落库的完整响应按 PG `jsonb::text` 上界（`len(compact) + count(':' | ',')`）执行 24 KiB 软预算裁剪：超限时置 `projection_mode = "snapshot_required"`，依次移除 `change_member`/`references`、截断 `omitted_reference_ids`（以 `omitted_reference_count` 返回准确总数）、必要时清空 `object_results`/`id_mapping`；`save_prompt` 永不回显 32,000 字正文或 8 KiB 参数；
   - 仅 4 类经服务端证明无派生副作用且未超预算的纯操作返回 `projection_mode = "in_place"`（路径 1/2 `save_prompt`、纯 `update_metadata`、纯顶层 `ParentID == nil` 且无 `expandGroups`/高度合并的 `move_node`/`move_nodes`、无内容且无父组扩容的空节点 `resize_node`），且 `change_member.touched_objects` 严格取自真实字段变更；升级前旧幂等回执按库中旧 JSON 形状重放、不补新字段。
5. **每订阅 2-bit 掩码回声感知 SSE 与全写入口统一署名**：
   - `store/realtime_events.go` 在 `realtimeHub.mu` 内按每订阅维护 2-bit `pendingScope`（`canvas` / `full`），握手仅消费 `wake` 保留首帧 `full`；`realtime.Stream` 与 `creativecanvas.EventSource` 在单读事务内返回 `{scope, canvas_revision, operation_id?}` 并保留 `lostAccess`；同步写更新 `creative_canvases.last_operation_id`，后台执行/生成/发布/checkpoint/后台上传自动绑定显式置 `NULL`；
   - 所有画布写入口统一接收显式 `ChangeActor`（不经无连接 ID 的 `creativedocument.Actor` 绕行、删除空作者静默回落），`creative_node_executions` 受理即持久化来源并在发布时读取（跨重启不丢来源）；
   - 409 `creative_revision_conflict` 返回结构化 `CreativeCanvasConflictDetails`（覆盖已读目标遇墓碑的 `existence` 冲突、`truncated`、整批 `auto_rebase_safe`、超期日志诚实标 `actor_kind: "unknown"`、`store` 账号隔离解析 `actor_display_name`），`GET /canvases/{id}` 补齐 `meta_revision` 与非负 `CreativeNonNegativeRevision` 类型的 `prompt_revision`；更新 `api/openapi.yaml` 并提交全部生成物；前端最小更新 `queue.ts`、`imageEditModel.ts`（不安全 409 停止自动重试）与 `WorkspacePage.tsx`（1 行读取 `omitted_reference_count ?? omitted_reference_ids.length`，零样式改动）。

> **契约交付映射**：`delivers: ["data:画布并发版本域与变更归属", "api:画布命令细粒度并发与结构化冲突", "api:画布实时失效通知流", "patterns:2D 画布对象级并发与服务端保护规则"]`（由 `lti close` 从批准后的 Epic 基线 v4 提取并合入 `.lti/contracts/`，严格只含 C2 已实现验收事实）。

## Acceptance Criteria

- **AC-C2-1（五域并发、解耦改名与按节点 O(1) 系统高度自适应合并）**：**WHEN** 同一画布并发提交无交集 `add_node`（含单命令与 batch）/`connect_reference`；在后台生图期间对目标节点仅改标题（省略 `intent` 保留原值，或显式 `""` 清空，含 Go 编解码往返）；并在系统纯高度 `auto_fit_size` 后提交纯位移，同时对照测试手动仅改高度 `resize_node`、超长图（`Height > 100000`）触发缩宽、`reparent_nodes`、父组派生扩容以及分组内无位移兄弟节点，**THEN** 无交集操作全部成功；生图期间改名保留 `intent` 且不阻断发布（`apply_state = "applied"`）；纯位移仅对直接执行纯高度 `fitMediaSize` 的节点凭 `expected_placement_revision >= non_auto_fit_placement_revision` 保留最新高度合并返回 200（`projection_mode = "snapshot_required"`），而手动仅改高度 `resize`、超长图缩宽、`reparent` 与父组派生扩容均推进各自水位并拒绝合并返回 409；`expandGroups` 零位移不对兄弟加读集，且 `publish`/`image_edit`/`BindNodeRevisionInTx` 在 `fitMediaSize` 后父组包围盒一致。
- **AC-C2-2（破坏性子树完整闭包保护、三态草稿断言与严格旧客户端兼容）**：**WHEN** 创作者删除或解组含嵌套子组 H 的分组 G（`G → H → N`）而另一方刚在 H 内新增节点、修改待删节点（或待删组 G）标题/正文、或首次创建无引用提示词草稿；提交双重缺参（同时缺 `expected_member_ids` 与 `expected_topology_revision`）破坏性命令；以及分别按「`meta=1,data=1` → 改内容变 `meta=1,data=2` → 另一方改标题变 `meta=2,data=2` → 旧客户端仅传 `expected_data=2` 改名」和「他方改名(10) → 他方改内容(11) → 旧客户端仅凭 `move_node` 回执拿到 `data_revision`（期间无 `GET`）再改名」两类反例提交，**THEN** 删除与解组均按完整后代闭包、受保护域与三态 `prompt_revision`（含 `null` 断言无草稿与单调 `creative_graph_identities.prompt_revision`）拦截误删返回结构化 409（无并发时嵌套解组正常成功）；双重缺参破坏性命令必返 400 `validation_failed`；两类旧客户端改名反例因 `meta_updated_canvas_rev != 0` 必返 409 而非 200 静默覆盖。
- **AC-C2-3（三路径 `save_prompt`、单版本复用与 30 天内容持有）**：**WHEN** 在 50 节点与 500 节点画布分别执行首次空草稿保存（`before_revision = 0`）、空引用保存、非空等价引用保存（含仅交换 JSON 数组顺序命中路径 2、交换 ordinal 命中路径 3、源节点被删或直接 `content_revision_id` 被撤权）、引用变更保存（含跨节点连线+提示词成环校验）、删源节点连带更新多个含额外直接引用的草稿，以及 `reuse_version_prompt`，**THEN** 首次保存数据库日志完整非 `null` 且 HTTP 快照返回 `object_states[].prompt_revision: "0"`（未建草稿节点）通过 schema 校验；路径 1/2 跳过全图加载与全图 DFS（扫描行数与锁持有与画布总节点数无关），路径 1 返回 `references: []`、路径 2 返回真实持久化 `references` 且必拦截已撤权内容（403）或失效源节点；路径 3 执行全图无环校验并返回 `projection_mode = "snapshot_required"`（DB 与 `GET` 中引用修订等于持久化 `ident.D`）；`creative_changes.before_after.prompt_changes[]` 准确记录 0..N 项草稿变化（连带删源节点不丢 `before_draft` 且保留依赖节点 `DataRevision` 递增不变量）并向 `creative_change_content_refs` 写入两侧全部直接内容引用的 30 天持有根；`reuse_version_prompt` 仅查单条目标版本并返回 `projection_mode = "snapshot_required"`。
- **AC-C2-4（32 KiB PG `jsonb::text` 有界回执、服务端背书 `projection_mode` 与旧回执重放）**：**WHEN** 提交 32,000 个多字节汉字长提示词 + 8 KiB 参数 + 50 引用保存、100 节点 `duplicate_selection`、402 节点/800 外部入边 `duplicate_selection`、4 类白名单纯操作（对照验证组内子节点位移、含未动目标的移动批 `change_member.touched_objects`、引起父组扩容的空节点缩放），以及升级前已落库的旧格式幂等回执重放，**THEN** 全部合法提交经真实 PostgreSQL `octet_length(response::text) <= 32768` 硬约束零回滚，超预算时准确返回 `projection_mode = "snapshot_required"` 与 `omitted_reference_count`；仅 4 类纯顶层/无派生副作用操作返回 `projection_mode = "in_place"`（`change_member.touched_objects` 不含未动目标）；旧幂等回执按库中旧 JSON 形状重放、不补新字段。
- **AC-C2-5（单一权威归属、跨重启执行来源、墓碑 `existence` 冲突与结构化 409）**：**WHEN** 分别由网页创作者、内置助手（`edit_canvas`/`set_node_prompt`/`import_web_images`/`compress_image` 含恢复路径/`generate_node`）、外部助手（含 `PlaceSceneExportsInTx`/`AdmitGenerationInTx` 与断开连接后的历史展示名）及后台异步发布（模拟进程重启后重新读取 `creative_node_executions`）写入画布并触发冲突，覆盖已读节点被删墓碑（409 `existence`）vs 从未存在 ID（404）、超 50 项冲突截断与 30 天日志超期清理，**THEN** `creative_changes` 与快照 `changes[]` 准确记录 `actor_kind`、互斥来源与 `actor_display_name`；后台异步发布跨重启仍保留真实来源运行/连接；409 `CreativeCanvasConflictDetails` 准确返回 `canvas_revision`、`truncated`、整批 `auto_rebase_safe` 与逐项冲突明细；日志超期诚实返回 `actor_kind = "unknown"`、`change_reason = "unknown_expired"`；前端消费结构化 409 替换失实文案，且 `imageEditModel` 在不安全/截断 409 时立即停止自动重试（零样式改动）。
- **AC-C2-6（每订阅 2-bit 回声感知 SSE 与全覆盖触发器矩阵）**：**WHEN** 两个并发订阅者监听同一画布，分别验证建连首帧握手、纯画布同步写、后台生成/发布/`checkpoint`/后台上传自动绑定（清空 `last_operation_id`）、手动采用候选（保留 `operation_id`）、角色资产移入回收站或更新版本或删除（`creative_assets` 窄条件触发器）、同事务混入画布表与执行/文档/任务表、监听断线重连、删画布/失权 `unavailable` 及老格式无 `Scope` 载荷，**THEN** 两个订阅者的首帧均为 `full` 且后续 2-bit 掩码完全独立互不偷清 `full`；纯画布写输出 `{"scope":"canvas","canvas_revision":"...","operation_id":"..."}`；角色资产变更/后台写/跨资源表/建连/重连均最终送达 `{"scope":"full","canvas_revision":"..."}` 且不含 `operation_id`；老客户端忽略 `data` 负载 100% 兼容，空闲 15 秒心跳保持注释静默且不消费掩码。
- **AC-C2-7（迁移回填、v1/v2 双读与组撤销、账号隔离与契约门禁）**：**WHEN** 在含存量节点/墓碑/v1 变更日志（含整组多步、仅改标题半边值未变、已撤销再 `redo`、迁移后改 `meta` 再撤 v1）/草稿/未 seed 节点的数据库上运行迁移 `0090_` 的 `up`（及可逆校验与有 v2 数据时的 `down` 拒绝），验证跨账号隔离，并运行 `make generate-check`、受影响 Go 包测试/lint/复杂度门禁及前端受影响测试/lint/构建，**THEN** 迁移与 `seedCreativeGraphIdentities` 数据完全一致，未触碰行不发生批量 JSONB 改写；v1/v2 双读与整组撤销全部正确；跨账号无法越权读取外部连接展示名或冲突详情；领域包不导入 Gin；`api/openapi.yaml`、`api.gen.go`、`tool_schemas.gen.go`、`schema.d.ts` 零漂移，全部门禁通过。

## Impact

- **数据库迁移与存储层**：`backend/internal/platform/store/migrations/0090_creative_canvas_concurrency_and_actor.{up,down}.sql`、`backend/internal/platform/store/{realtime_events.go,oauth.go,scope.go,scope_tx.go,creative_graph_migration.go}` 及新增迁移/实时事件容器测试。
- **领域层**：`backend/internal/platform/creativegraph/state.go`、`backend/internal/platform/creativeops/types.go`、`backend/internal/platform/realtime/realtime.go`、`backend/internal/creativecanvas/`、`backend/internal/creativegeneration/`、`backend/internal/creativeimageedit/`、`backend/internal/creativeagent/`、`backend/internal/creativescene/`、`backend/internal/creativemedia/`。
- **HTTP 适配与契约生成物**：`backend/internal/platform/httpapi/{creative_canvas.go,creative_canvas_events.go,api.gen.go}`、`api/openapi.yaml`、`backend/internal/creativecanvas/tool_schemas.gen.go`、`frontend/src/api/schema.d.ts`。
- **前端最小 409 与截断总数消费（零样式改动）**：`frontend/src/creative-canvas/editor/{queue.ts,imageEditModel.ts,WorkspacePage.tsx}` 及对应纯逻辑单测（不改动 CSS/布局/样式）。
- **契约与规格**：通过 `epic bind --deliver` 交付 4 项 Epic 契约，并向 `.lti/specs/creative/canvas/spec.md` 追加 C2 并发与 SSE 场景增量。

## Risk Notes

- **数据迁移与滚动兼容风险（`data-migration`）**：
  - `0090_` 为纯增量 DDL + 标量列回填，不批量改写 `effect_heads` JSONB；服务端在 `loadGraph` 按需将缺少 `"meta"` 键的 v1 头在内存中归一化为五域（保留原 `state_token`），`undo.go` 先验 v1 原头哈希再规范化成 `(meta, data)` 双头走组内连续性合并；`seedCreativeGraphIdentities` 显式写入 `meta_revision` 与 `non_auto_fit_placement_revision`；`down` 脚本在检测到 v2 变更或非 `photographer` 记录时显式拒绝回滚。
- **并发、授权与预算风险（`concurrency` / `perf-sensitive`）**：
  - 去除全局 `topology_revision` 强锁后，必须保证 `lockProject` → `lockCanvas` 锁序、完整后代闭包校验、最终图 DFS 无环检查、非空等价引用 `save_prompt` 的实时 `RequireUsable` 授权检查，以及最终响应按 PG `jsonb::text` 上界严守 32 KiB 数据库硬上限。
- **复杂度与代码规范风险（`broad-impact`）**：
  - 遵循仓库增量复杂度门禁（`funlen 100/60`、`gocognit <= 30`、`nestif < 6`），新逻辑按职责拆分为 `actor.go`、`conflict.go`、`receipt_budget.go`、`prompt_fastpath.go`。
- **U1 并行线衔接说明**：
  - 迁移编号已确定为 `0090_`（紧接 `develop` 最新 `0089`）。
  - 本次已为 `creative_changes` 与 `creative_node_executions` 预置完整 `external_agent` / `source_external_connection_id` 归属列与展示名解析（不改动 `creativedocument.Actor` 或 `creative_scene_jobs`）；并行线 `2026-10-21-creative-mcp-server`（`2026-10-23-mcp-write-generate/design.md`）工作区存在未提交草稿，本子项不越界修改该草稿目录。
