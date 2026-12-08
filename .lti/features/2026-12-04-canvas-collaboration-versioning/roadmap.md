# Roadmap

本 Epic 采用 **serial（串行）** 交付策略，按可验证的业务成果拆分为 5 个递进子项（**C1 已结案集成**，剩余 **C2 → C3 → C4 → C5**）。每个子项完成后都对应一组端到端可观测的成果，且**严格只向项目 `.lti/contracts/` 合入本批已实现并验收的契约事实**，不提前发布未实现承诺。

## 子项

### C1：`canvas-sync-stabilize` — 单窗口止血与 SSE 心跳静默化（已结案集成）

- **当前状态**：已于 2026-12-07 结案、合入 `develop`（`ba8b8ec5`）并完成 LTI 集成（`c635a7af`）；随后针对实测暴露的提示词打字回退、假红框与 IDB 阻塞完成了止血热修（`839cfe86`，3 套真 Chromium 浏览器 E2E 全绿）。历史记录保持不变。
- **已交付契约**：`api: ADD 画布实时失效通知流`（C2 将在此基础上做 `MODIFY` 增量演进）。
- **验收责任**：Epic **AC-1**（已完成）。

---

### C2：`canvas-concurrency-and-actor-foundation` — 2D 后端五域并发、三路径提示词、有界回执、回声感知 SSE 与单一归属底座

- **可验证成果**：
  1. 无交集节点/连线并发双成功；后台生图期间仅改标题（保留 `intent`）不阻断发布；破坏性删除/解组凭预期子树成员、保护域与三态 `prompt_revision`（含 `null` 断言无草稿）拦截误删，双重缺参必拒；基于画布水位彻底堵住旧客户端 `meta==data` 静默改名漏洞；基于 `non_auto_fit_placement_revision` 实现 O(1) 系统高度自适应合并（拒绝手动仅改高度 `resize`、超长图缩宽与 `reparent`）；
  2. 所有写入口以 `creative_changes` 为单一权威归属源，并在 `creative_node_executions` 持久化来源运行/连接（跨进程重启不丢异步发布归属）；409 携带精确冲突明细（含 `truncated`、整批 `auto_rebase_safe`、日志超期 `actor_kind: "unknown"`）；
  3. **主流增量同步后端就绪**：`save_prompt` 按空引用 O(1) / 非空等价引用 O(k≤50) 必验授权与存活 / 引用变更全图校验三路径分流（历史支持 `prompt_changes[]` 0..N 与直接引用 30 天持有）；所有写命令返回严守 32 KiB DB 硬上限的有界回执与显式 `projection_mode: "in_place" | "snapshot_required"`（旧回执原样重放兼容）；补齐角色资产 `creative_assets` 窄条件 `full` 触发器与后台写清空 `last_operation_id`，以每订阅 `realtimeHub.mu` 内独立 2-bit 掩码输出向后兼容的 `{scope, canvas_revision, operation_id?}` SSE 载荷。
- **边界**：
  - 做：前向 SQL 迁移（锁定 `0090_`，覆盖 `creative_canvases.last_operation_id`、`creative_nodes.meta_revision`、`creative_graph_identities.{meta_revision, prompt_revision, non_auto_fit_placement_revision, meta_updated_canvas_rev, last_change_ids}`、`creative_changes` 归属列与 `prompt_changes[]`、`creative_node_prompt_drafts.last_change_id`、`creative_node_executions.{source_run_id, source_external_connection_id}`、角色资产及白名单触发器）；`creativegraph.NodeFields` 五域拆分与 `schema_version = 1 & 2` 双读（含 `graph_model.go`/`undo.go` 与读时按需归一化 v1 `effect_heads`）；三路径 `save_prompt`、`reuse_version_prompt` 单版本读取；受 32 KiB PG `jsonb::text` 硬上限约束的有界回执（含 `omitted_reference_count` 与 `snapshot_required` 降级）与 `projection_mode`；每订阅 2-bit `realtimeHub` 与 `EventSource.ReadInvalidation`；全写入口传入显式执行者与来源（`scene_exports` 保留显式 Actor）；结构化 409 与前端失实文案替换；更新 `api/openapi.yaml`（含 `/events` 200 描述与 `cccv_` 样例）并提交 Go/TS 生成物。
  - 不做：2D 前端 `CanvasSession` 架构重构与局部非阻塞裁决队列（C3）；助手工具 `based_on_revision` 改造与 3D `sync.ts` 收口（C4）；个人撤销独立窗口与本轮改动清单（C5）。
- **依赖**：依赖 C1 结案并合入 `develop`（已满足）。
- **消费设计**：`design: 领域模型与业务规则`、`design: 架构设计`、`design: 技术选型`、`design: 关键机制`、`design: 数据与存储设计`。
- **交付契约（严格仅含 C2 已实现后端事实）**：
  - `data: ADD 画布并发版本域与变更归属`
  - `api: ADD 画布命令细粒度并发与结构化冲突`
  - `api: MODIFY 画布实时失效通知流`
  - `patterns: ADD 2D 画布对象级并发与服务端保护规则`
- **验收责任**：完整承担 Epic **AC-2**、**AC-3**，以及 **AC-8** 中数据迁移、有界回执、三路径提示词、SSE 覆盖矩阵、旧请求/旧回执/v1 历史兼容、账号隔离与 OpenAPI 门禁。

---

### C3：`canvas-local-first-store-and-mutation-engine` — 2D 前端 Local-First `CanvasSession`、统一写通道与局部非阻塞裁决

- **可验证成果**：
  1. 彻底替换 2D 画布旧的「`Journal` 当渲染源 + `WorkspacePage` 巨型同步壳 + 多通道割裂」底座，落地按 `(accountID, canvasID)` 隔离的 **`CanvasStore`（`zustand/vanilla` 归一化 Store）+ `CanvasSession`（统一 Mutation/Rebase/Sync Engine）+ `CanvasWAL`（全发包预写冻结信封恢复存储）**，并划清与 React Flow 活跃手势的所有权；
  2. 逐类验证「应用 `in_place` 回执后规范化 `base` == 同水位 `GET`」；真实 Chromium 浏览器在 50 节点画布实测初始加载后、无并发 `full` 的常规自包含写 **0 次多余 `GET /canvases/{id}`**、**0 次多余 `/versions`**、**0 次 `contentEditable` 翻转**、**未变节点 0 次额外 React commit**、IME/拖拽中远端变更/手势单次提交稳定可靠，首页 `HomeComposer`/`ProjectsPage` 零回归；
  3. 统一收口图操作、提示词、图片编辑 `/apply`（`render`/轮询/`discard` 独立）与生成受理 `POST /executions`；编辑/入队冻结基线并复用 `{after: intentID}` 依赖链；`unknown` 持久化冻结信封并按传递依赖闭包释放发送槽；非语义冲突（且未 `truncated`）自动 rebase（≤ 3 次），真实语义冲突局部暂存传递依赖闭包并场景化裁决，独立节点 C 照常编辑保存。
- **边界**：
  - 做：新建 `frontend/src/creative-canvas/state/`（`store.ts`、`session.ts`、`mutations.ts`、`rebase.ts`、`wal.ts`、`selectors.ts`）；分离撤销历史成员与实时 `objectStatesById`；实现服务端背书 `in_place` 原位合入、`waitForRevision` 闸门、迟到回执不反写、严苛 SSE 回声与同修订 `full` 新鲜读规则；实现全部发出请求发前落盘完整冻结信封、锁内认领式老 `Journal` 迁移（覆盖 `prompt:`/`node:`/旧 `positions`/`outbox`/画布级 `unknown`）及双库 `tabLock` 探测；瘦身 `WorkspacePage.tsx`，切换 `CanvasView`/`NodeGenerationPanel`/`ImageEditor`/`NodeVersionStrip` 为细粒度 Selector（含 `versionsKey` 版本计数修复），移除止血期过渡补丁桥；落地场景化局部裁决 UI；补全单测与真实 Chromium 浏览器全场景性能/并发 E2E。
  - 不做：后端助手工具 `based_on_revision` 改造与 3D `sync.ts` 收口（C4）；2D 个人撤销后端过滤与助手本轮改动清单（C5）；无网冷启动离线完整画布浏览。
- **依赖**：依赖 C2 交付的五域并发、结构化 409、有界原位合入回执与每订阅 2-bit 回声感知 SSE。
- **消费设计**：`design: 架构设计`、`design: 技术选型`、`design: 关键机制`（2D 前端 Local-First `CanvasSession`、手势边界、原位合入、非阻塞 `unknown` 与 `CanvasWAL`）。
- **交付契约（严格仅含 C3 已实现客户端事实）**：
  - `architecture: ADD 2D 画布客户端会话与恢复`
- **验收责任**：完整承担 Epic **AC-4**，及 **AC-8** 中 2D 前端可测预算与真浏览器交互验收。

---

### C4：`canvas-agent-yield-and-scene-sync` — 内外助手逐目标基线礼让与 3D 场景同步收口

- **可验证成果**：内置与外部助手（MCP）读写 2D 画布具备逐目标观察基线感知与创作者礼让能力——读取画布获得本页观察修订与「自上次写入后他人改了什么」，改 A 返回的新 `revision` 只推进 A 已写域而不放行旧观测盲写被创作者改过的 B，并行同域写受 CAS 保护，冲突响应严守可读性与外发同意权限；3D 场景 `sync.ts` 以 `waitForRevision` 控制恢复发送、支持安全集合冲突多次 rebase（严守 `remove_objects` 确认规格）并按冲突单元对应修订解析真实写入者署名。
- **边界**：
  - 做：在 `creativecanvas` 提供 `ChangesSinceInTx` 与逐目标 `CheckBaselineInTx`；升级 `backend/internal/creativeagent/canvas_tools.go`（及外部助手共用核心）移除 `applyOnce` 盲覆盖重试，引入必填十进制字符串 `based_on_revision`、每页 `read_canvas` 修订、`changes_since_last_write` 与权限一致的冲突摘要（回执重放先于基线检查）；修补 `frontend/src/creative-scene/state/sync.ts` 恢复发送闸门 `waitForRevision`、安全集合冲突 rebase 上限提至 3 次与 `ConflictPrompt.tsx` 按冲突单元修订解析署名。
  - 不做：2D 个人撤销独立窗口与助手本轮改动清单（C5）。
- **依赖**：技术上主要依赖 C2 冻结的单一权威归属与五域并发底座，串行排在 C3 之后保持规划分支平滑演进。
- **消费设计**：`design: 架构设计`、`design: 关键机制`（逐目标助手基线礼让、3D 同步缺口收口）。
- **交付契约（严格仅含 C4 已实现事实）**：
  - `api: ADD 助手画布基线写入与变更摘要`
  - `architecture: ADD 画布人机协同礼让与 3D 同步收口`
- **验收责任**：完整承担 Epic **AC-5**，及 **AC-8** 中内外助手工具 schema、外发权限边界与 3D 同步回归门禁。

---

### C5：`canvas-personal-undo-and-run-changes` — 2D 画布个人撤销栈分离与助手本轮改动清单

- **可验证成果**：创作者在 2D 画布按 `Cmd+Z` 严格只撤销本人操作（个人历史先按 `photographer` 过滤再截断 100 条；固定目标并基于最新对象版本冻结读集；服务端对单条与 `change_group_id` 组内逐条校验归属，拒绝旧客户端跨人撤销）；助手每轮改过 2D 画布后（含跨重启落盘的后台生成），助手面板呈现「本轮画布改动清单」卡片，存活节点定位高亮、已删节点展示原名/父组预览，逐项「恢复这一处」与顶部「恢复可恢复的 N 项（保留 M 项）」受双层连续性保护（哈希链 + 区间无非本轮同域写入，拦住「他方修改再撤销」逃逸），支持单调 `prompt_revision` 防删后重建碰撞、直接提示词引用恢复授权复核与单事务 100 对象护栏。交付后正式替代旧草稿 `2026-10-16-canvas-undo-own-changes`。
- **边界**：
  - 做：2D 画布快照个人历史查询改为先按 `actor_kind = 'photographer'` 过滤再 `LIMIT 100`；服务端撤销/重做逐条校验归属（含 `change_group_id`，拒绝非 `photographer` 返回 409 `creative_undo_forbidden`，过期 `409 creative_operation_expired`）；明确切换点后缺作者写入失败；在 C3 `CanvasSession` 个人撤销栈对接固定目标、同域冲突跳过与过期提示；复用服务端双层连续性与逆变换引擎实现 `GET /api/v1/creative/canvases/{id}/run-changes` 与 `POST /commands` 的 `restore_run_changes`（补齐直接提示词引用 `RequireUsable` 校验与 100 对象护栏）；前端助手面板新增 2D `CanvasRunChanges` 卡片（对齐 `AgentScene.tsx`）；同步关闭/归档替代旧草稿 `canvas-undo-own-changes`。
  - 不做：2D 画布通用历史时间线；放开底层 100 受影响对象单事务上限。
- **依赖**：依赖 C2 的单权威归属、`creative_node_executions` 来源列、单调 `prompt_revision` 与 `prompt_changes[]`，C3 的 `CanvasSession` 个人撤销目标固定，以及 C4 的助手协同收口。
- **消费设计**：`design: 领域模型与业务规则`、`design: 关键机制`（个人撤销隔离与双层连续性运行恢复）。
- **交付契约（严格仅含 C5 已实现事实）**：
  - `api: ADD 画布个人撤销边界`
  - `api: ADD 读取运行的画布改动`
  - `api: ADD 恢复运行的画布改动`
  - `architecture: ADD 2D 画布个人撤销与运行恢复`
- **验收责任**：完整承担 Epic **AC-6**、**AC-7**，及 **AC-8** 全部最终收口。

---

## 旧草稿与并行线衔接安排

- **旧草稿 `2026-10-16-canvas-undo-own-changes`**（`draft`、`decisionsPending: true`）：核心需求已被本 Epic 的 C2（归属迁移）与 C5（个人撤销独立窗口/隔离与助手本轮改动清单）完整吸收；由 Owner 确认即刻作废或待 C5 结案时统一标记替代。
- **并行线 `2026-10-21-creative-mcp-server`（C2 `2026-10-23-mcp-write-generate`）— 须双向纠偏（未决事项 U1）**：当前实际 MCP 外部工具目录确为只读，但 MCP 子项 `design.md` 仍写着「内置生成记 `photographer`、画布命令暂不署名」，尚未与本 Epic 同步。两条线须在开放外部 2D 画布写工具前完成双向路线对齐：**① 本 Epic C2 落地 `creative_changes` 与 `creative_node_executions` 归属列，使归属可贯穿受理、进程重启与后台发布；② 确认上述归属贯穿生效后再开放外部 2D 画布写入，并在两边文档明确外部工具逐目标基线保护的生效批次**（`scene_exports` 已有显式 Actor，保持不变）。
