# Epic 技术方案

## 设计上下文

- **来源与共识**：本方案承接 [proposal.md](proposal.md)、[discovery/brainstorm.md](discovery/brainstorm.md)、前期体检报告 [discovery/research/audit-and-concurrency-diagnosis.md](discovery/research/audit-and-concurrency-diagnosis.md)，以及 2026-12-07/08 对 C1 止血热修（`839cfe86`）与基线 v3 草案的 `codex xhigh` 全仓源码评审修订。
- **对既有现状的准确诊断**：`839cfe86` 止血热修已补上了提示词 600ms 防抖、单连接复用与合并写、临时确认桥及部分非阻塞保存；现存根源成本与结构瓶颈在于：**每次实际自动保存仍在前端构造全画布读集、在后端加载并克隆整张画布做全图校验，且写后依赖临时确认桥 + 全量 `GET /canvases/{id}` 收敛**；同时 2D 前端仍把共享的 IndexedDB `Journal` 兼作 React 状态源、同步逻辑散落在 2500+ 行 `WorkspacePage.tsx` 及多条割裂写入通道中。
- **核心架构判断（对标市面主流画布协作模型）**：
  - 本系统是**强事务 AI 创作画布**（资产引用、内容版本、生成扣费、Agent 工具、ADR-001 单账号隔离），且同仓库的 3D 场景编辑器（`frontend/src/creative-scene/state/sync.ts`）已验证了 `zustand/vanilla` 内存会话引擎（`base + queue + view + conflicts + baselines`、前序 `{after: intentID}` 依赖解析、有界回执原位合入与 `reset_required` 兜底）的工程范式。
  - 因此，本 Epic 基线 v3 采用**「中心化事务定序 + 前端 Local-First 归一化 Store + 统一 Mutation/Rebase Engine + 预写冻结信封 WAL + 服务端背书的有界回执原位合入与每订阅 2-bit 回声感知 SSE」**——不盲目引入全量 P2P CRDT，也不另起易漂移的 `GET /delta` 服务端拼装视图。
- **方案分层**：
  - **已交付（C1 + 止血热修 `839cfe86`）**：SSE 15 秒静默心跳、单窗口防幽灵保存与单飞刷新协调器、临时提示词确认桥与单连接复用。
  - **采用方案（基线 v3 剩余 4 批串行：C2 → C3 → C4 → C5）**：
    - **C2**：2D 后端五域并发、安全旧客户端兼容、单一权威归属（含 `creative_node_executions` 跨重启来源）+ 三路径 `save_prompt`（空引用 O(1) / 非空等价 O(k) 必查授权与存活 / 引用变更全图校验）+ 受 32 KiB 预算约束的有界原位合入回执 + 每订阅 2-bit 掩码回声感知 SSE 与角色资产触发器补齐；
    - **C3**：2D 前端重构为 `CanvasStore`（`zustand/vanilla` 归一化 Store，与 React Flow 活跃手势划清所有权）+ `CanvasSession`（收口图操作、提示词、图片编辑 `/apply`、生成受理与版本操作；`{after: intentID}` 依赖链、非阻塞 `unknown`、等价原位合入与同修订 `full` 新鲜读）+ `CanvasWAL`（全部发出请求发前落盘完整信封、锁内认领式老 `Journal` 迁移、与首页解耦）；
    - **C4**：内外助手逐目标观察基线 `based_on_revision` 礼让与权限一致变更摘要 + 3D 场景 `sync.ts` 目标修订闸门、多次 rebase 与单元归因收口；
    - **C5**：2D 个人撤销独立窗口（先过滤再截断 + 组内逐条归属校验）与助手本轮改动清单（逐域链连续性 + 区间无他方同域写入拦截 + 单调 `prompt_revision` + 直接引用 30 天持有与恢复授权复核）。
  - **待验证假设**：见「未决事项」（迁移编号顺延 `0090_`、并行 `creative-mcp-server` 线双向对齐、老 `Journal` 认领标记协议、运行清单折叠阈值）。

---

## 领域模型与业务规则

### 1. 2D 画布并发域（Concurrency Domains）

在 `creativegraph` 既有四域模型（`existence`、`placement`、`data`、`relations`）基础上，引入独立的 **`meta`** 域，并将提示词草稿纳入单调版本与多草稿变更追踪：

| 并发域 | 覆盖字段 / 状态 | 对应持久化版本 / 护栏 | 典型写操作 | 冲突边界 |
|---|---|---|---|---|
| `existence` | 节点/边/输入/版本存活状态 | `creative_graph_identities.is_live` + `effect_heads["existence"]` | `add_node`、`remove_nodes`、`connect_reference`、`disconnect_reference`、`delete_version` | 仅当操作显式依赖同一对象存在或不存在时互斥；区分同一幂等重放、目标已删与旧引用失效 |
| `placement` | `parent_id`、`x`、`y`、`width`、`height`、`z_order` | `creative_nodes.placement_revision` + `creative_graph_identities.non_auto_fit_placement_revision` + `effect_heads["placement"]` | `move_node`、`move_nodes`、`resize_node`、`group_nodes`、`ungroup_nodes`、`reparent_nodes`、`fitMediaSize` | 同节点几何/父子变更互斥；编解组/重挂保留祖先坐标系校验；**纯位移遇 `placement_revision` 落后时，O(1) 核对 `expected_placement_revision >= non_auto_fit_placement_revision`**（即落后区间内全部为系统纯高度 `auto_fit_size`，自然排除手动仅改高度 `resize`、超长图缩宽、`reparent` 与历史缺口）才保留最新高度合并；`expandGroups` 零位移不再对兄弟施加读集要求 |
| `meta`（新增） | `title`、`intent` | `creative_nodes.meta_revision` + `creative_graph_identities.{meta_revision, meta_updated_canvas_rev}` + `effect_heads["meta"]` | `update_metadata`（省略 `intent` 保留原值，传 `""` 清空，直至 Go 解码三态保持） | 与 `data`（内容/版本）及生成发布完全解耦；生图期间改名不阻断发布，也不触发执行守卫拒收 |
| `data` | `type_key`、`type_version`、`config`、`content_id`、`content_revision_id`、`selected_version_id`、`document_id`、`reference_state` | `creative_nodes.data_revision` + `effect_heads["data"]` | `replace_content`、`clear_content`、`fill_from_*`、`select_version`、`update_character`、`publish`、`image_edit` | 保护真实内容替换与生成结果应用；素材填充顺带命名时同时触及 `meta` 与 `data` 两域 |
| `relations` | 节点直接子成员、出入边、输入槽与版本集合摘要；破坏性子树操作额外保护完整后代闭包 | `effect_heads["relations"]` + 破坏性命令显式成员闭包声明 | `add_node(parent_id)`、`remove_nodes`、`ungroup_nodes`、`duplicate_selection`、`connect_reference`、`disconnect_reference`、`reparent_nodes` | 非破坏性增边/加节点不锁整张画布；**破坏性子树操作在线协议显式携带创作者见过的预期完整后代成员与保护域版本（含三态 `prompt_revision`）**，防止嵌套子组新增节点或待删节点刚被改内容/新建草稿时误删 |
| `prompt` | 节点提示词草稿（`action_key`、`text`、`model_key`、`parameters`）及其 `creative_node_prompt_refs` | `creative_node_prompt_drafts.revision` + `creative_graph_identities.prompt_revision`（跨删建单调递增）+ `creative_changes.before_after.prompt_changes[]` | `save_prompt`、`reuse_version_prompt`、`set_node_prompt` | 独立于节点位置/标题和无关画布结构变化；三路径分流（空引用 O(1) / 非空等价引用 O(k) 必查授权与存活 / 引用变更全图无环校验）；单调 `prompt_revision` 消除草稿删后重建撞 revision 1 的漏洞 |

### 2. 执行者与来源解耦的身份模型（Unified Actor & Source Identity）

与 `.lti/contracts/glossary.md`（「外部助手」「外部助手连接」）及 `.lti/contracts/data.md`（「通用文档」）对齐，由 `creative_changes` 作为唯一归属权威源，并在异步执行表 `creative_node_executions` 持久化来源，确保跨进程重启不丢归属：

- **`actor_kind`（实际执行者）**：
  - `photographer`：创作者本人经网页端发起的手动操作（含图片编辑、恢复与个人撤销）。
  - `agent`：内置创意助手在运行中执行的同步画布写入（必带 `source_run_id`）。
  - `external_agent`：外部助手经 MCP 执行的同步画布写入（必带 `source_external_connection_id`；展示名按连接批量查询，断开后仍保留历史署名）。
  - `system`：后台异步任务落盘（如生成发布 `generation_publish`、媒体自适应尺寸 `auto_fit_size` 等）。
- **`source_run_id` / `source_external_connection_id`（来源追踪，互斥，持久落库）**：
  - 写入 `creative_changes` 与 `creative_node_executions`（受理即落库）：当内置或外部助手触发后台异步生成/压缩/导入/场景导出时，即使中途服务重启，worker 发布时仍从 `creative_node_executions` 取回真实来源写入 `creative_changes`（`scene_exports` 保留既有显式 Actor，不降级成系统）。
- **切换点边界**：迁移前存量 `creative_changes` 统一回填 `actor_kind = 'photographer'`（兼容例外）；切换点后的新写入代码路径强制要求显式传入执行者与合法来源组合，缺作者写入直接失败，不再静默回落为 `photographer`。

### 3. 核心共享不变量（Invariants）

- **I1（三层分离、清晰手势所有权与零阻塞输入）**：前端严格分离 `CanvasStore`（已提交 + 待提交几何/状态，按节点/字段细粒度订阅）、`CanvasSession`（统一调度/确认/依赖链/恢复）与 `CanvasWAL`（纯恢复存储）。React Flow `CanvasView` 独占活跃指针拖拽、缩放预览、选区与测量，手势开始冻结坐标系与基线、结束单次提交；后台落盘与保存永不翻转 `PromptEditor` `contentEditable`。
- **I2（编辑时基线冻结 + `{after: intentID}` 前序依赖链 + 零幽灵写入）**：未发生显式编辑意图时（浏览、切选、渲染期清理失效 `@` 引用、15 秒 SSE 心跳、卸载）绝不发起写命令；产生编辑或撤销意图瞬间冻结目标、期望域版本（连贯续写本机前序操作则记 `{after: intentID}` 并在收到前序回执后解析）、破坏性子树预期闭包与撤销目标 `change_id`，SSE 刷新绝不篡改已入队基线。
- **I3（受 32 KiB 约束的有界回执 + 服务端背书原位合入 + 生产端完备的 2-bit SSE）**：幂等回执必须严守 `creative_operation_receipts.response <= 32 KiB` 数据库硬约束（软预算 24 KiB，绝不把 32,000 字长提示词塞进 90 天回执表）；仅服务端显式背书 `projection_mode == "in_place"` 且 `result_revision == base.revision + 1` 时才原位推进规范化 `base`（确保结果与同水位 `GET` 完全等价），其余一律走单飞权威刷新；SSE 生产端先补齐角色资产触发器与后台清空 `last_operation_id`，每订阅在 `realtimeHub.mu` 内独立维护 2-bit 掩码，客户端仅在 `scope == "canvas"` 且 `canvas_revision <= base.revision`（或在途单步 `base + 1` 暂缓待确认）时免 `GET`，`scope == "full"`（含同修订）必触发晚于该帧的新鲜读并广播 `notifyCanvasInvalidate()`。
- **I4（三路径 `save_prompt`、严格旧客户端兼容与 O(1) 系统高度合并）**：空引用与非空等价引用 `save_prompt` 不扫描整图，但非空等价引用仍按 `k ≤ 50` 必验源节点存活与 `RequireUsable` 授权；旧客户端缺 `meta_revision` 改名仅在 `meta_updated_canvas_rev == 0 && read_set.data_revision == node.data_revision`（即自创建/迁移以来从未发生独立 `meta` 写入，后续内容写绝不重开回落）时放行，彻底消除 `meta == data` 三步反例与 `move_node` 回执泄漏 `data_revision` 反例；破坏性命令同时缺 `expected_member_ids` 与 `expected_topology_revision` 必拒；系统高度自适应合并通过按节点追踪的 `non_auto_fit_placement_revision` O(1) 判定，不扫描 30 天日志。
- **I5（非阻塞 `unknown`、传递依赖局部隔离与全发包预写 WAL）**：全部即将发送的 mutation（含相对位移）在 POST 前先向 `CanvasWAL` 持久化冻结信封（`operation_id`、`client_created_at`、`payload`、依赖闭包）；仅未发包的编辑输入走 trailing 合并；请求超时/503 进入 `unknown` 或 409 命中真实语义冲突时，将该操作及其传递依赖闭包局部暂存并**释放发送槽**，无关节点继续正常保存；`GET /operations/{id}` 单次 404 不视为未提交，保持原信封重查或重发。
- **I6（创作者优先逐目标礼让与并行安全）**：助手改 A 拿到的新全局 `revision` 仅推进 A 已写域的观察基线，不覆盖此前读到但未写的 B；分页 `read_canvas` 每页自带各自观察修订；幂等重放先于基线检查；并行同域写受 CAS 保护；冲突摘要严格复用 `access.readable` 与外发同意权限。
- **I7（个人撤销独立窗口与运行恢复双层连续性保护）**：`Cmd+Z` 个人历史先按 `actor_kind = 'photographer'` 过滤再 `LIMIT 100`，服务端对单条 `change_id` 及 `change_group_id` 组内逐条校验归属；2D 运行改动清单与恢复除检验相邻 `Before/After` 哈希连续外，额外核对 `(first_run_rev, current_rev]` 区间无非本轮同域写入（防「他方改完再撤销」逃逸），结合单调 `prompt_revision`、直接提示词引用 30 天持有与恢复时 `RequireUsable` 授权检查，以及单事务 100 对象护栏。
- **I8（账号隔离、幂等一致、v1/v2 滚动安全与分批诚实契约）**：所有新增表列、索引、查询与恢复严格受 `account_id` 约束（ADR-001）；旧幂等回执原样重放；`schema_version = 1 & 2` 严格按「双读代码先行（含 `graph_model.go` 与 `undo.go`）→ 迁移回填 → 切写 v2」滚动发布；每个子项只向项目 `.lti/contracts/` 合入本批已实现验收的事实。

---

## 架构设计

既有项目架构见 `.lti/contracts/architecture.md`（通用文档底座、场景模块、外部助手接入、角色卡）。本 Epic 严格按批次增量演进，保持既定依赖方向与 ADR-003（领域包不导入 Gin）：

### 1. 模块职责与演进边界

- **`backend/internal/platform/store/realtime_events.go` + `backend/internal/platform/realtime` + `backend/internal/creativecanvas/events.go`（C1 已交付静默心跳；C2 升级每订阅 2-bit 回声感知与补齐触发器）**：
  - 触发器矩阵：保留全部现有触发器，并新增 `creative_assets` 窄条件触发器（仅 `kind = 'character'` 且 `deleted_at`/`content_revision_id` 变化 → `Scope: "full"`）；`notify_creative_canvas_changed()` 仅对 8 张纯画布表且带 `canvas_id` 的版本化写入标 `Scope: "canvas"`，其余全部表（执行表 `creative_node_executions`、后台任务 `creative_agent_tool_tasks`、文档、项目、授权、内容、角色资产、场景任务、外部连接、账号等）与未知/缺省路径一律标 `Scope: "full"`。
  - 每订阅独立状态：`realtimeHub` 在现有 `h.mu` 锁内为**每个订阅实例**维护 `pendingScope uint8`（`bit 0 = canvas`、`bit 1 = full`）与 `wake chan struct{}`（容量 1）。`invalidate()` 在 `h.mu` 内按位 OR 后非阻塞唤醒；消费者按订阅独立 `popScope()` 原子取走本批掩码（空掩码直接跳过），随即执行既有 `CheckReadAccess` 同事务读取 `creative_canvases.(revision, last_operation_id)` 组装 `event: invalidate` JSON 载荷；读取失败流关闭则重连首帧必置 `full`（若在原连接重试则还原已取位并重新唤醒）。两个并发浏览器订阅同一画布互不干扰；`RunEventSource` 有游标流与心跳追赶零改动。
- **`backend/internal/platform/creativegraph`（C2）**：
  - 扩展 `NodeFields` 拆分 `meta`（`title`、`intent`）与 `data`，支持 `schema_version = 1`（历史读与保守整域撤销）与 `schema_version = 2`（五域写入）双格式。
- **`backend/internal/creativecanvas`（C2 / C4 / C5）**：
  - C2：五域并发、破坏性子树预期成员闭包与三态 `prompt_revision` 校验、`meta_updated_canvas_rev == 0` 严格旧客户端回落、按节点追踪的 O(1) `non_auto_fit_placement_revision` 系统高度合并、`update_metadata` Go 三态解码与对称编码保留 `intent`、`expandGroups` 零位移裁剪与 `publish.go`/`image_edit.go`/`media_ports.go` 补齐；三路径 `save_prompt`（空引用 O(1) / 非空等价引用 O(k) 必查授权与存活 / 引用变更全图校验，路径 2 回执与路径 3 持久化均取真实 `ident.D`）；受 32 KiB PG `jsonb::text` 硬上限与 24 KiB 软预算约束的有界回执（含超限 `omitted_reference_count` 与 `snapshot_required` 精简降级）与显式 `projection_mode`；同步命令写 `creative_canvases.last_operation_id`，后台 `publish`/`execution`/`generation`/`checkpoint`/`worker` 显式置 `NULL`；`creative_node_executions` 持久化来源运行/连接；`creative_changes.before_after.prompt_changes[]`（0..N）与直接引用 30 天持有；结构化 409（含 `truncated`、整批 `auto_rebase_safe`、墓碑 `existence` 冲突、超期日志 `actor_kind: "unknown"`）；`reuse_version_prompt` 改为按目标版本单条读取并保持 `snapshot_required`。
  - C4：提供 `ChangesSinceInTx` 与逐目标 `CheckBaselineInTx`。
  - C5：个人历史先按 `actor_kind = 'photographer'` 过滤再 `LIMIT 100`，`reverse()` 对单条与组内逐条校验归属；`ReadRunChangesInTx` 与 `RestoreRunChanges` 复用逐域链连续性校验 + 区间无非本轮同域写入检验 + 单调 `prompt_revision` + 直接提示词引用 `RequireUsable` 复核 + 单事务 100 对象护栏。
  - 依赖方向：`creativecanvas` 仍不导入 `creativescene`、`creativemedia`、`creativeagent`、`platform/oauth` 或 `gin`。
- **`backend/internal/creativeagent`（C2 / C4）**：
  - C2：内置运行与外部 MCP 共享核心统一向 `creativecanvas` 与 `creative_node_executions` 传入显式执行者与来源。
  - C4：移除 `canvas_tools.go` 盲目覆盖重试 `applyOnce`，落地逐目标观察基线 `based_on_revision`（改 A 拿到新 `revision` 仅推进 A 的写域，不覆盖未写 B）、分页每页观察修订、`changes_since_last_write` 与严格复用 `access.readable`/外发同意的冲突摘要（幂等重放先于基线检查）。
- **`backend/internal/platform/httpapi`（C1 / C2 / C5）**：
  - 保持薄 Handler（ADR-003），映射结构化 409、旧回执原样透传、409 `creative_undo_forbidden`，暴露 `GET /canvases/{id}/run-changes` 与 `restore_run_changes` 分支；同步更新 `api/openapi.yaml`（含 `/events` 200 描述与 `cccv_` 样例）。
- **`frontend/src/creative-canvas/state/`（C3 新增）**：
  - 按 `(accountID, canvasID)` 隔离会话注册表（避免 3D 仅按文档 ID 注册的隐患），包含 3 个正交模块：
    1. `store.ts`（`CanvasStore`，`zustand/vanilla`）：按 ID 归一化存储 `base`（`nodesById`/`edgesById`/`inputsById`/`objectStatesById`/`changeMembers` 撤销成员与 live `objectStatesById` 分离）、`queue`、`localDrafts`、`conflicts`、`syncStatus`、`waitForRevision`，快照刷新时逐对象结构共享保留未变节点引用；
    2. `session.ts`（`CanvasSession`，统一 Mutation/Rebase/Sync Engine）：收口 4 类写入口（图命令、提示词、图片编辑 `/apply`、生成受理 `POST /executions`；图片 `render`/轮询/`discard` 与生成后台执行保持独立）；复用 3D `{after: intentID}` + `resolveAfter` 依赖链与 `attach/detach` 延迟释放；严格按服务端 `projection_mode === "in_place"` 且 `r === base.revision + 1` 原位推进 `base`（迟到 `r <= base` 仅结算一次不反向应用）；遵循每帧 SSE 严苛消费规则（同修订 `full` 必发晚于该帧的新鲜读）；`unknown` 持久化原信封并按传递依赖闭包释放发送槽，让无关节点继续保存；真实语义冲突按传递依赖闭包局部暂存、非语义冲突自动 rebase（≤ 3 次）；
    3. `wal.ts`（`CanvasWAL`，纯恢复 IndexedDB 存储）：单持久连接；**全部即将发出的 mutation 发前持久化完整冻结信封**，仅未发包编辑走 trailing 合并；在原 tab 锁内执行认领式迁移接管老 `Journal` 当前画布与跨画布画布级记录（`prompt:`/`node:`/旧 `positions`/`outbox`/`unknown` job），经迁移认领标记与老消费者协同避免双消费，`tabLock` 双库探测并保留 StrictMode 屏障与切账号/切画布隔离；首页 `HomeComposer`/`ProjectsPage` 保留独立 `/projects` 消费者零影响。
- **`frontend/src/creative-canvas/editor/`（C2 / C3 / C5）**：
  - C2：消费结构化 409（含 `truncated` 与 `unknown` 作者）替换失实文案。
  - C3：`WorkspacePage.tsx` 剥离全部同步/定时/队列/补丁桥逻辑，退回纯 UI 装配壳；`CanvasView.tsx` 与 `CanvasStore` 明确划清 React Flow 活跃手势所有权（视图持活跃指针拖拽/缩放预览/选区/测量，手势开始冻结坐标与基线、结束单次提交；拖拽中远端改标题不弹回、远端删/重挂结束或裁决手势）；`NodeGenerationPanel`、`ImageEditor`、`NodeVersionStrip` 改为细粒度 Selector 订阅，`versionsKey` 补齐版本摘要计数防远端删非主版本漏刷；彻底移除止血过渡补丁桥。
  - C5：对接个人撤销固定目标（按键时基于实时 `objectStatesById` 冻结读集）与助手面板 `CanvasRunChanges` 卡片。
- **`frontend/src/creative-scene/`（C4）**：
  - 修补 `SceneSession`（`sync.ts`）目标修订闸门 `waitForRevision`、安全集合冲突 rebase 上限提至 3 次（严守 `remove_objects` 确认规格）、按冲突单元修订解析真实写入者署名。

### 2. 端到端协作与通知覆盖矩阵

```mermaid
flowchart LR
  subgraph UI["2D 画布浏览器 (Local-First)"]
    RF["CanvasView (React Flow 活跃手势/选区)"]
    COMP["NodeGenerationPanel / ImageEditor / Header (细粒度 Selector)"]
    STORE["CanvasStore (zustand/vanilla 归一化 Store · 结构共享)"]
    SESS["CanvasSession (统一 Mutation / {after} 链 / 回声收敛 / 非阻塞 unknown)"]
    WAL["CanvasWAL (全发包前冻结信封 WAL + 未发草稿 trailing 合并)"]
    RF <-->|"已提交/待发几何"| STORE
    COMP <-->|"按节点/字段订阅"| STORE
    RF -->|"手势结束单次提交"| SESS
    COMP -->|"editPrompt / applyImage / requestGeneration / undo"| SESS
    SESS -->|"仅 in_place 且 r==base+1 原位合入 / 其余权威 rebase"| STORE
    SESS -->|"发前写完整信封 / 未发草稿异步合并"| WAL
  end

  subgraph BE["后端事务域 (PostgreSQL 单一真相源)"]
    API["httpapi (薄层)"]
    AG["creativeagent (内置 & MCP 逐目标基线)"]
    CC["creativecanvas (五域 CAS + 三路径 save_prompt + 有界回执)"]
    PG[("PostgreSQL (creative_changes + executions 来源 + 32KiB 幂等表)")]
    RT["realtimeHub (每订阅 h.mu 内独立 2-bit 掩码) + SSE"]
  end

  SESS -->|"冻结基线 POST /commands | /image-edits/apply | /executions"| API
  API --> CC
  AG -->|"逐目标 based_on_revision + Actor/Source"| CC
  CC -->|"lockProject->lockCanvas"| PG
  CC -->|"200 有界回执 (projection_mode: in_place | snapshot_required)"| SESS
  CC -.->|"409 结构化冲突 (含 truncated / unknown 作者)"| SESS
  PG -->|"pg_notify (白名单 canvas | 跨资源/角色资产/执行 full)"| RT
  RT -->|"invalidate {scope, canvas_revision, operation_id?}"| SESS
  SESS -.->|"snapshot_required / 远端跳号 / 任意 full (含同修订) 时单飞拉取"| API
```

**写事务 → 触发器 → Topic/Scope → 消费者覆盖矩阵（C2 验收基线）**：

| 写事务类别 | 触发器来源表 | 产出 Scope & `last_operation_id` | 必须送达的消费者 |
|---|---|---|---|
| 同步画布图命令 / 提示词 / 图片编辑 / 撤销恢复 | 8 张白名单纯画布表（含 `canvas_id`） | `scope: "canvas"`，`last_operation_id = operation_id` | 同画布其他窗口 `CanvasSession`（发包者本人满足条件时免 `GET`）；不误唤醒 3D/助手无关消费者 |
| 生成受理 / 执行态推进 / 后台发布 `publish.go` | `creative_node_executions` + 画布表 | 混入执行表 → `scope: "full"`，且 `last_operation_id = NULL` | 2D `CanvasSession`、助手面板 `AgentPanel`、C5 `CanvasRunChanges` |
| 角色资产移入回收站 / 改版本 | **`creative_assets` 新增窄条件触发器**（仅 `kind='character'` 且 `deleted_at`/`content_revision_id` 变） | 账号级 `scope: "full"` | 2D `CanvasSession`（角色节点 `AssetID`/`LatestRevisionID`）、`AgentCharacterCard` |
| 项目改名/归档（非单改 `edited_at`）、文档变更、内容修订、授权变更 | `creative_projects`、`creative_documents`、`creative_content_revisions`、`creative_usage_grants`、`creative_content_required_grants`、`accounts` | 账号级 `scope: "full"`（即便 `canvas_revision` 不变！） | 2D `CanvasSession`（同修订必须接纳新快照）、`AgentScene`、3D `SceneSession`、`agentActivity` |
| 场景任务入队/终态（含 `0089` → `0085` 间接链）、后台工具卡、外部连接 | `creative_scene_jobs`、`creative_agent_tool_tasks`、`creative_agent_runs`、`external_agent_connections` | `scope: "full"`（含带 `canvas_id` 的任务表） | `launcher`（跨画布认领）、`AgentPanel`、`agentActivity` |
| 建连首帧 / `LISTEN` 断线恢复 / 旧无 `Scope` 载荷 | `realtimeHub` | 强制 `scope: "full"` | 全部订阅者 |

---

## 技术选型

| 选型点 | 采用方案 | 备选方案及放弃理由 | 适用边界与约束 |
|---|---|---|---|
| 2D 前端状态与同步范式 | **Local-First `CanvasStore`（`zustand/vanilla`）+ `CanvasSession` + `CanvasWAL`，复刻 3D 经验证的三项模式（`{after}` 依赖链、`base`/投影分离、`attach/detach` 延迟释放）并补齐 2D 特有能力** | A. 继续在 `Journal` + `WorkspacePage` 叠补丁；B. 引入 Yjs/Automerge P2P CRDT（与强事务计费/版本/资产引用冲突） | 零新增第三方依赖（`zustand` 已存在）；按 `(accountID, canvasID)` 隔离会话；首页 `HomeComposer`/`ProjectsPage` 保持独立 |
| 写后视图收敛与幂等回执边界 | **服务端背书的有界回执（`projection_mode: "in_place" \| "snapshot_required"`，软预算 ≤ 24 KiB，严守 DB 32 KiB 上限）+ 每订阅 2-bit 回声感知 SSE；其余走权威 `GET` + Store 结构共享** | A. 回执无条件附完整 32,000 字 `prompt`（直接触发 32 KiB CHECK 回滚）；B. 另建 `GET /delta` 复制 `fillNodeViews` 8 表拼装；C. 客户端猜 `object_results` 数量（move 含未变目标且无法证明派生字段） | 逐类经「应用回执后规范化 `base` == 同水位 `GET`」自动化测试证明后才开放 `in_place`；旧回执原样重放安全回落 `snapshot_required` |
| `save_prompt` 性能优化 | **三路径分流：空引用 O(1)、非空等价引用 O(k≤50) 跳过全图加载/DFS 但必验授权与存活、引用变更走标准全图无环校验** | A. 维持每存必 `loadGraph`+`cloneGraph`+全图 DFS；B. 非空等价引用跳过授权校验（会导致已撤权内容保存通过） | 与画布节点总数完全解耦；明确记录跳过无关对象完整性审计的行为边界 |
| 系统高度自适应合并 | **`creative_graph_identities.non_auto_fit_placement_revision` O(1) 比对** | 每次拖动扫描 30 天 `creative_changes` JSON 猜测来源（慢、遇 30 天清理有缺口、且分不清手动仅改高度 `resize` 与 `auto_fit_size`） | 仅系统纯高度 `auto_fit_size` 不推进该水位；手动 `resize`/`reparent`/缩宽均推进，历史缺口一律保守报 409 |
| 旧客户端改名兼容 | **`creative_graph_identities.meta_updated_canvas_rev == 0` 严格单向关闭回落**（自创建/迁移以来从未发生独立 `meta` 写入且 `data_revision` 匹配才允许省略 `meta_revision`） | A. `meta_revision == data_revision` 启发式（三步反例）；B. `meta_updated_canvas_rev <= data_updated_canvas_rev`（旧 `outbox` 从 `move_node` 回执拿到新 `data_revision` 却未读新标题时仍会静默覆盖） | 零额外扫描、减少冗余列，后续内容写永不重开回落，数学证明零静默覆盖反例 |
| SSE 作用域掩码 | **在现有 `realtimeHub.mu` 内维护每订阅 `pendingScope uint8`**（不叠加独立原子状态机） | 全局/topic 级共享掩码（同画布双浏览器会互相偷清 `full`） | 并发事件单调 OR 升格为 `full`，老客户端忽略 `data` 100% 兼容 |

---

## 关键机制

### 1. SSE 静默心跳与止血基线（C1 + `839cfe86` 已交付）

- `realtime.Stream.Serve()` 对 `InvalidationSource` 在 15 秒心跳仅执行 `recheck` 与 `: heartbeat\n\n`，跳过 `drain()`；真实 `pg_notify` 与建连/重连照常推送。

### 2. 2D 后端五域并发、三路径提示词、有界回执与每订阅 2-bit SSE（C2）

1. **五域并发、破坏性子树与严格旧客户端兼容**：
   - 新增类（`add_node`/`connect_reference`）去全局 `topology_revision` 强锁，行锁内校验存活、上限、唯一边与最终图 DFS 无环（含边 + 提示词引用）；
   - 破坏性/子树类（`remove_nodes`/`ungroup_nodes`/`duplicate_selection`）：服务端计算完整受影响后代闭包与受保护域，要求新客户端在协议中携带 `expected_member_ids` 及待删节点 `meta`/`data`/三态 `prompt_revision`（`null` 断言无草稿，`"N"` 断言单调草稿版本）；**同时省略 `expected_member_ids` 与 `expected_topology_revision` 时必拒绝**；仅带 `expected_topology_revision` 的旧客户端删除请求若无法证明待删子树内节点元数据或草稿新鲜（如存在独立改名或草稿变更）亦返回可解释 409；
   - `update_metadata`：Go 编解码严格对称区分省略 `intent`（保留原值）与显式 `""`（清空）；仅校验/推进 `meta_revision` 并记录 `meta_updated_canvas_rev = result_revision`；旧客户端省略 `meta_revision` 仅在 `read_set.data_revision == node.data_revision && meta_updated_canvas_rev == 0` 时放行（后续内容写绝不重开回落）；
   - 纯位移合并：仅当 `expected_placement_revision >= non_auto_fit_placement_revision`（且节点仍存在、同父组）时，保留最新 `height` 应用新位置；修复 `expandGroups()` 零位移不加兄弟读集并在 `publish.go`/`image_edit.go` 补齐 `expandGroups()`；
   - `creative_changes` 写入 `actor_kind`、互斥来源与 `prompt_changes[]`（0..N），`creative_node_executions` 受理即持久来源运行/连接，结构化 409 支持 `truncated`、整批 `auto_rebase_safe` 与日志超期 `actor_kind: "unknown"`。
2. **三路径 `save_prompt` 与 30 天内容持有**：
   - **路径 1（空→空，含首次建空草稿）**：O(1) 校验项目可写、目标节点存活/类型版本/`prompt_mode` 与草稿 CAS（核对 `expected_draft_revision` 与单调 `prompt_revision`），更新草稿表与身份表 `prompt_revision`，写 `creative_changes`（`reversible=false`、`prompt_changes`）并调用 `advanceCanvas`（推进 `revision`、`last_operation_id`、`updated_at` 与项目 `edited_at`）；
   - **路径 2（非空且规范化后与现存引用等价，`k ≤ 50`）**：跳过整图加载/克隆/全图 DFS/`planChanges`，按实际引用数校验每个 `source_node_id` 存活/同画布/端口/角色兼容，并对每个 `content_revision_id` 执行 `RequireUsable(..., "display")` 与种类/角色校验，复用既有引用行 ID 与真实持久化修订号，完成草稿/日志/画布推进；
   - **路径 3（引用有任意增删改）**：走完整图加载、源校验、边+提示词联合 DFS 无环校验与 `persistGraph`（去全局 `topology_revision` 强锁），引用回执从真实持久化行读取最终 `ident.D` 修订号；
   - 所有含直接 `content_revision_id` 的 `before_draft`/`after_draft` 同事务写入 30 天 `creative_change_content_refs` 持有根。
   - `reuse_version_prompt` 按目标版本单条读取复用查询，完成后返回 `projection_mode = "snapshot_required"`。
3. **有界回执与每订阅 2-bit 回声感知 SSE**：
   - 对最终落库完整响应按 PG `jsonb::text` 上界执行 24 KiB 软预算自检（严守 DB 32 KiB 硬上限）：超预算自动置 `projection_mode = "snapshot_required"` 并依次移除 `change_member`/`references`、截断 `omitted_reference_ids`（并写入准确总数 `omitted_reference_count`）、必要时清空 `object_results`/`id_mapping`；`save_prompt` 绝不回显 32,000 字正文。
   - 仅以下 4 类经服务端证明无派生副作用且未超预算的命令可返回 `projection_mode = "in_place"`：① 路径 1/2 的 `save_prompt`；② 纯 `update_metadata`；③ 未触发 `expandGroups` 改动他节点且未发生高度合并的纯顶层 `move_node`/`move_nodes`；④ 无内容、无分组副作用的空节点 `resize_node`。其余一律 `"snapshot_required"`。
   - `realtimeHub` 在 `h.mu` 内按订阅维护 `pendingScope`；`EventSource.ReadAfter` 复用 `CheckReadAccess` 读 `(revision, last_operation_id)` 发 `{"scope":"canvas"|"full","canvas_revision","operation_id?"}`；`publish.go`/`execution.go`/`generation.go` 置 `last_operation_id = NULL`；补齐 `creative_assets` 角色资产窄条件 `full` 触发器。

### 3. 2D 前端 Local-First `CanvasSession`、统一调度与 `CanvasWAL`（C3）

```mermaid
stateDiagram-v2
  [*] --> FrozenPending: "图操作/提示词/图片apply/生成受理/撤销 入队冻结基线或 {after: intentID}"
  FrozenPending --> PersistingWAL: "单发送槽空闲 且 无未决传递依赖 (全部发出请求发前落完整信封)"
  PersistingWAL --> Sending: "WAL 持久化完成"
  Sending --> InPlaceCommitted: "200 且 projection_mode=in_place 且 r==base+1 (推进规范化 base, 0 GET)"
  Sending --> SyncRequired: "200 但 snapshot_required 或 r>base+1 (设 waitForRevision 单飞刷新)"
  Sending --> LateSettled: "200 但 r<=base (只结算不反向应用)"
  Sending --> UnknownParked: "网络超时 / 503 commit_unknown (保留原信封及依赖闭包并释放发送槽)"
  Sending --> Classifying: "409 CreativeCanvasConflictDetails"

  Classifying --> AutoRebase: "非 truncated 且整批 auto_rebase_safe=true 且重试 <= 3"
  AutoRebase --> FrozenPending: "拉取最新权威快照重算基线(分配新 operation_id)重入队"
  AutoRebase --> ParkedGroup: "超重试上限或目标已删"

  Classifying --> ParkedGroup: "真实语义冲突 (按传递依赖闭包整组暂存并释放发送槽; 无关节点继续发送)"
  ParkedGroup --> FrozenPending: "创作者确认覆盖 (基于当前展示服务端版本重冻结)"
  ParkedGroup --> Discarded: "创作者采纳对方修改或保留本地草稿放弃"

  InPlaceCommitted --> [*]
  SyncRequired --> [*]
  LateSettled --> [*]
  Discarded --> [*]
```

- **归一化 `CanvasStore` 与 React Flow 手势边界**：
  - `base` 按 `nodesById`/`edgesById`/`inputsById`/`objectStatesById`/`changeMembers` 归一化；撤销成员与实时版本分离，按 `Cmd+Z` 时动态解析并冻结最新读集，按服务端同规则维护 100 条窗口与墓碑；
  - `CanvasView`（React Flow）持有活跃指针拖拽（`dragging`/`dragBases`）、resize 预览、选区与测量，手势开始冻结坐标与基线、结束单次提交；拖拽期间远端改标题绝不让节点弹回，远端删除或重挂则显式结束或转入裁决；普通打字不重建所有 FlowNode，未变节点严格复用引用。
- **统一调度与非阻塞 `unknown`**：
  - 4 类提交入口统一经 `CanvasSession`：图操作（含 `select_version`/`delete_version`）、提示词保存、图片编辑 `/image-edits/apply`（`render`/轮询/`discard` 独立在槽外）、生成受理 `POST /executions`（依赖目标草稿与来源读集，202 即释放槽位）；
  - 复用 3D `{after: intentID}` + `resolveAfter` 解析本机连续编辑前序版本与临时 ID；
  - 慢 HTTP 在单飞期短暂排队，超时或 503 转 `unknown` 后连同传递依赖闭包暂存并**立即释放发送槽**，无关独立节点 C 照常编辑保存；因 `GET /operations/{id}` 是无锁 `Lookup`，单次 404 不视为未提交，坚持用完全相同的 `operation_id`、`client_created_at` 与 `payload` 重查或重发。
- **严格回声 SSE 消费与 `waitForRevision` 闸门**：
  - `scope === "canvas"`：仅在 `canvas_revision <= base.revision`（且无未满足 `waitForRevision`）时跳过 GET；若 `inFlight.operationID === opID && canvas_revision === base.revision + 1` 则暂缓 GET 直至该 HTTP/幂等结算并完成投影，否则补刷；若 `canvas_revision > base.revision + 1`（例如远端 42 + 本机 43 读到 `(43, 本机ID)`）必立即拉权威快照；
  - `scope === "full"`（或 `{}` / 未知载荷）：无条件广播 `notifyCanvasInvalidate()` 并要求发起一次**开始时间晚于该 `full` 帧到达**的新鲜 `GET`（即使 `canvas_revision <= base.revision`），已在途的旧 `GET` 不消耗本次需求。
- **`CanvasWAL` 预写与锁内认领迁移**：
  - 所有即将发出的 mutation 均在 POST 前写入冻结信封；仅尚未发包的编辑草稿走 trailing 合并；
  - 从老 `Journal` 迁移在原 tab 锁内执行：先写入新 `CanvasWAL`（覆盖 `prompt:`、`node:`、旧 `positions`、待发/已确认 `outbox`、画布级跨画布 `unknown` job），再写下旧消费者共同认可的认领标记完成交接，严防双消费；首页 `/projects` 保留原消费者；`tabLock` 探测双库，保留 StrictMode 屏障、切账号/切画布隔离与卸载/隐藏刷盘；明确冷启动离线仅恢复草稿/WAL，不提供离线完整画布浏览。
  - `versionsKey` 补充节点 `versions?.count` / `main_ordinal`，确保远端删非主版本能及时刷新已打开的 `/versions` 列表，同时纯文本保存保持零次 `/versions` 误拉。

### 4. 内外助手逐目标基线礼让与 3D `sync.ts` 收口（C4）

- **逐目标观察基线（修复全局水位盲写漏洞）**：
  - 助手在修订 40 读了 A、B，创作者在 41 改 B，助手改 A 成功返回 42——该回执 `revision: "42"` **仅推进 A 已写域的观察基线**，后续修改未写过的 B 必须仍携带读取 B 时观察到的基线 `"40"`（或重新 `read_canvas`），由服务端 `CheckBaselineInTx` 仅检查 B 目标域在 `(40, current]` 的变化，既不因自己改 A 自撞，也绝不放行被创作者在 41 改过的 B；
  - 分页 `read_canvas` 每页自带本页观察 `revision`，不得用后页修订覆盖前页对象基线；`400`/`409` 返回的新水位不代表模型已读过受外发权限保护的正文；幂等重放先于基线检查；并行同域写受 CAS 保护。
- **3D 场景 `sync.ts` 收口**：维护 `waitForRevision: bigint | null` 闸门（修订跳跃时阻塞 `pump()` 直至 `rebase()` 接受 `doc.revision >= waitForRevision`，异常/404/离线/释放正确清理）；安全集合冲突 `rebased` 升级为 `rebaseCounts` 上限 3 次（严守 `remove_objects` 确认规格）；`ConflictPrompt` 按冲突单元对应修订解析真实写入者署名。

### 5. 个人撤销独立窗口与双层连续性运行恢复（C5）

- **个人撤销**：快照历史先按 `actor_kind = 'photographer'` 过滤再 `LIMIT 100`；服务端 `reverse()` 对单条 `change_id` 及 `change_group_id` 组内**逐条**校验 `actor_kind == 'photographer'`（否则 `409 creative_undo_forbidden`，过期 `409 creative_operation_expired`）；滚动切换点后缺作者写入直接失败；前端按固定目标执行并基于实时对象版本冻结读集。
- **运行改动清单与安全恢复**：
  - 按 `source_run_id = run_id` 采集同步写与跨重启保留来源的后台发布（上限 500 条）；
  - **双层连续性校验**：逐条验 `prev.After == next.Before` 与 `last.After == currentHead`，**并且**核对 `(first_run_rev, current_rev]` 区间内不存在任何非本轮写入者触及同一 `(对象, 域)`（彻底拦截「他方修改后再撤销回原哈希」逃逸）；
  - 提示词恢复依托单调 `creative_graph_identities.prompt_revision` 消除删后重建撞 revision 1 的风险，同事务校验连带多草稿连续性；恢复前对 `g.Nodes` **以及**被恢复草稿中的直接 `content_revision_id` 全部复核 `RequireUsable`（撤权标 `content_unavailable`）；沿用单事务 100 对象护栏。

---

## 接口设计

全部接口与事件契约集中定义于 [contracts.md](contracts.md)，严格按批次仅落入本批已实现事实（修订号全仓统一十进制字符串 `CreativeRevision`，画布 ID 样例统一 `cccv_`，变更 ID 前缀统一 `cwch_`）：

- **C1（已交付）**：`api: ADD 画布实时失效通知流`
- **C2**：`data: ADD 画布并发版本域与变更归属`、`api: ADD 画布命令细粒度并发与结构化冲突`、`api: MODIFY 画布实时失效通知流`、`patterns: ADD 2D 画布对象级并发与服务端保护规则`
- **C3**：`architecture: ADD 2D 画布客户端会话与恢复`
- **C4**：`api: ADD 助手画布基线写入与变更摘要`、`architecture: ADD 画布人机协同礼让与 3D 同步收口`
- **C5**：`api: ADD 画布个人撤销边界`、`api: ADD 读取运行的画布改动`、`api: ADD 恢复运行的画布改动`、`architecture: ADD 2D 画布个人撤销与运行恢复`

**兼容与滚动切换顺序**：
1. 先部署同时可读 `schema_version = 1 & 2`（含 `graph_model.go` 与 `undo.go` 双读解码）的兼容版本；
2. 执行前向 SQL 迁移回填（`meta_revision`、存活及墓碑 `effect_heads["meta"]`、`prompt_revision`、`non_auto_fit_placement_revision`、水位列、存量 `actor_kind = 'photographer'`、`creative_node_executions` 来源列、角色资产及白名单触发器）；
3. 确认全部实例就绪后切写 `schema_version = 2` 并开启新写入口强制署名校验；
4. 旧幂等回执原样重放、老 SSE 客户端忽略 `data` 负载、旧客户端破坏性与改名请求受严格安全回落保护。

---

## 数据与存储设计

完整数据模型定义于 [contracts.md](contracts.md) 的 `data: ADD 画布并发版本域与变更归属`（C2 完整交付）。核心新增列与索引：

- **迁移编号**：按 C2 开工时 `develop` 上 `backend/internal/platform/store/migrations/` 最新编号顺延（截至 2026-12-08 最新为 `0089`，预计从 `0090_` 起）。
- **核心表扩展**：
  - `creative_canvases`：`last_operation_id TEXT NULL`（同步命令写入，后台执行/发布显式置 `NULL`）；
  - `creative_nodes`：`meta_revision BIGINT NOT NULL DEFAULT 1 CHECK (meta_revision > 0)`（存量回填等于 `data_revision`）；
  - `creative_graph_identities`：`meta_revision BIGINT NOT NULL DEFAULT 0`、`prompt_revision BIGINT NOT NULL DEFAULT 0`（跨删建单调递增，对外用非负十进制字符串 `CreativeNonNegativeRevision`）、`non_auto_fit_placement_revision BIGINT NOT NULL DEFAULT 0`（按节点 O(1) 系统高度合并水位）、`meta_updated_canvas_rev BIGINT NOT NULL DEFAULT 0`（非 0 即永久关闭该节点旧客户端无 `meta_revision` 改名回落）、`last_change_ids JSONB NOT NULL DEFAULT '{}'`；迁移不批量改写存量 `effect_heads` JSONB，由服务端在读时按需对缺 `meta` 键的 v1 头做内存归一化，仅对实际写入对象落盘 v2 五键头；
  - `creative_changes`：`actor_kind`、`source_run_id`、`source_external_connection_id`（互斥）、`change_reason`、两张查询索引，以及 `before_after.prompt_changes[]`（0..N 数组）；
  - `creative_node_prompt_drafts`：`last_change_id TEXT NULL`；
  - `creative_node_executions`：`source_run_id TEXT NULL`、`source_external_connection_id TEXT NULL`（互斥 CHECK，确保后台发布跨进程重启不丢来源）；
  - 触发器：更新 `notify_creative_canvas_changed()` 白名单作用域 + 新增 `creative_assets` 角色资产窄条件 `full` 触发器。

---

## 验证与交付

1. **分批验证矩阵（以可测预算替代口号，以真实反例作为门禁）**：
   - **C1（已交付 + `839cfe86`）**：已完成前后端单测与 3 套 Chromium 浏览器 E2E 全绿。
   - **C2**：容器集成测试（复用 `storetest.NewURL(t)`）覆盖：
     - **有界回执**：32,000 个多字节汉字 + 8 KiB 参数 + 50 引用保存、100 对象批次保存、402 节点/800 外部入边 `duplicate_selection`（验证 `omitted_reference_count` 与 PG `octet_length(response::text) <= 32768` 不回滚）、旧回执按库中旧 JSON 形状重放不补新字段；
     - **三路径 `save_prompt`**：50 vs 500 节点画布下对比空引用与非空等价引用的 SQL 扫描行数与锁持有时间（与节点总数无关），验证非空等价引用在内容撤权/源节点失效时必被拒绝，验证多草稿 `prompt_changes[]` 与 30 天内容持有；
     - **并发与兼容反例**：`meta=1,data=1 → data=2 → meta=2,data=2` 与「他方改名(10)→改内容(11)→旧窗口仅 `move_node` 拿到 `data_revision` 无 GET→改名」两类旧客户端反例必 409；破坏性命令双重缺参必拒；删除遇首次无引用草稿创建必凭 `prompt_revision: null` 拦截；`non_auto_fit_placement_revision` 放行系统纯高度自适应但拒绝手动仅改高度 `resize` / 超长图缩宽 / `reparent` / 父组派生扩容；409 `truncated`、墓碑 `existence` 冲突与日志超期 `unknown` 作者；`creative_node_executions` 跨重启保来源；v1/v2 双读与组撤销；
     - **SSE 通知矩阵**：双订阅并发、两实例、同事务双 scope 最终送达 `full`、角色资产移入回收站送达 `full`、后台执行/发布清空 `last_operation_id`、监听重连与旧载荷兼容；`make generate-check` 零漂移。
   - **C3**：纯 TS 单测 + **强制真 Chromium 浏览器 E2E**：
     - 逐类验证「应用 `in_place` 回执后的规范化 `base` == 同水位 `GET`」（覆盖撤销读集动态解析、100 条边界、版本归属、派生布局、连带草稿与迟到回执）；
     - 调度验证：生成受理、图片 `render` vs `/apply`、连续输入 `{after: intentID}` 链、B 陷入 `unknown` 或局部冲突时独立节点 C 照常保存、`full` 抢跑与同修订 `full` 新鲜读；
     - WAL 与交互验证：全部发出请求发前落冻结信封、锁内认领老 `Journal`（含 `positions`/跨画布 `unknown`）、首页 `/projects` 零回归、双标签页双库探测与 StrictMode、IME 组合、拖拽中远端改标题与删节点、手势结束单次提交；
     - 可测性能预算（50 节点画布实测）：初始加载后无并发 `full` 的 `in_place` 常规写 **0 次多余 `GET /canvases/{id}`**、**0 次多余 `/versions`**、**0 次 `contentEditable` 翻转**、**未变节点卡片 0 次额外 React commit**、采集主线程单键 P50/P95 延迟。
   - **C4**：后端 `creativeagent` 集成测试覆盖「改 A 到 42 不放行旧观测 40 写 B」、分页观察基线、并行同域 CAS、幂等优先与无内容外发权过滤；3D `sync.ts` 单测覆盖 `waitForRevision` 闸门、安全集合多次 rebase 与冲突单元署名。
   - **C5**：后端集成测试覆盖个人撤销先过滤再截断、组内逐条归属拒绝、`run-changes` 拦截「他方修改再撤销回原哈希」、删后重建单调 `prompt_revision` 防碰撞、直接提示词引用恢复撤权拒收（`content_unavailable`）、100 对象护栏与跨账号 404 隔离；前端单测与真浏览器走查覆盖 `Cmd+Z` 与助手面板 `CanvasRunChanges` 卡片。
2. **本机验证纪律**：遵循 `.lti/memory/attention.md` 与 `AGENTS.md`，日常按影响面跑定向包与真浏览器场景，合回 `develop` 在主检出执行 `make check-merge`。

---

## 未决事项

| 问题 / 假设 | 影响的架构或子项 | 解决方式 | 最晚解决时点 |
|---|---|---|---|
| **U1（含并行线双向纠偏）**：迁移编号顺延（当前最新 `0089`，预计 `0090_`），且并行线 `2026-10-21-creative-mcp-server` 子项 `2026-10-23-mcp-write-generate/design.md` 目前仍写「内置生成记 `photographer`、画布命令暂不署名」 | C2（迁移与执行表来源）与 C4（外部工具接入） | C2 开工前确定精确迁移号，并与 `creative-mcp-server` 双向更新路线约定：**须在归属可贯穿受理、重启与发布后再开放 2D 外部写，并明确外部工具基线保护生效批次** | C2 `lti new` 设计评审前 |
| **U2**：C3 `CanvasWAL` 锁内认领老 `Journal` 的标记字段与旧消费者协同细节 | C3（`CanvasWAL`） | C3 设计阶段给出双库认领状态机与双库 `tabLock` 探测单测 | C3 `design.md` 批准前 |
| **U3**：2D 画布单轮助手改动清单在极端批量操作时的卡片折叠阈值、分批引导文案与定位高亮样式 | C5（前端 `CanvasRunChanges` 卡片） | 在 C5 子项设计阶段结合既有 `AgentScene.tsx` 样式细化确认 | C5 `design.md` 批准前 |
| **U4**：旧草稿 `2026-10-16-canvas-undo-own-changes` 的正式结案/作废操作时机 | Epic 治理与 C5 | 由 Owner 确认即刻作废旧草稿，或待 C5 交付结案时统一标记替代 | C5 开工前 / 结案时 |
