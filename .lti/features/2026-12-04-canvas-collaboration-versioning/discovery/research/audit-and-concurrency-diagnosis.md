# 画布协作、版本控制与冲突链路现状体检报告

- **调研日期**：2026-12-04（2026-12-05 经独立源码复核修订）
- **调研范围**：2D 创作画布（`frontend/src/creative-canvas/`、`backend/internal/creativecanvas/`）、3D 场景编辑器（`frontend/src/creative-scene/`、`backend/internal/creativescene/`、`backend/internal/creativedocument/`）、内置与外部助手写入入口（`backend/internal/creativeagent/`、`backend/internal/creativemcp/`）、实时推送链路（`backend/internal/platform/realtime/`、PostgreSQL `pg_notify` 触发器）。
- **证据来源**：当前 `develop` 分支源码静态核查、`.lti/contracts/*`、`.lti/specs/*`、`.lti/memory/lessons/*` 及关联草稿特性。
- **适用条件与局限**：结论基于静态代码追踪与契约核对，尚未在浏览器中录屏复现每条竞态时序；实际触发频次与网络往返时长、SSE 心跳落点及助手写入速率有关。

---

## 一、单窗口“未主动操作”或正常操作也会弹出冲突的直接缺陷

### 1. [P0] `NodeGenerationPanel` 幽灵自动保存与陈旧草稿回放
- **事实依据**：
  - `frontend/src/creative-canvas/editor/NodeGenerationPanel.tsx:120-134` 在渲染阶段对 `rawPrompt.text` 执行 `cleanMentions(rawPrompt.text, allowed)`，剥离已断线或已删除上游节点的 `@[node_id]`；但服务端删除节点/断线时不会同步改写 `creative_node_prompt_drafts.text`。
  - 当本地从未编辑过该节点（`local === undefined`）时，`isPromptDraftDirty(node, prompt)`（`frontend/src/creative-canvas/editor/generation.ts:48-68`）仍因清理后的 `prompt.text !== saved.text` 判定为脏。
  - 停留 600ms（`NodeGenerationPanel.tsx:395-406`）或切走节点/点击空白卸载面板（`NodeGenerationPanel.tsx:408-413`）会静默触发 `triggerAutoSave()` 发送 `save_prompt`。
  - 本机 IndexedDB 按标签页持久化 `queue.value.drafts`（`frontend/src/creative-canvas/editor/useJournal.ts:21-33`）；派生节点自动预填（`frontend/src/creative-canvas/editor/WorkspacePage.tsx:1244-1262`）和无本地草稿时回落到闭包过期 `view/target` 的 `pickReferences`（`WorkspacePage.tsx:1102-1131`）会留存旧 `expected_draft_revision` 草稿。一旦助手改过提示词或清理过参考（`backend/internal/creativecanvas/graph_state.go:463-467` 递增 `draft_revision`），本地期望版本已落后时 `conflict` 会先在前端触发本地冲突提示，或者在自动保存发往服务端后返回 409。

### 2. [P0] 单窗口“自冲突”：面板与图片编辑器绕过 `outbox` + `reload()` 假等待竞态
- **事实依据**：
  - `NodeGenerationPanel.tsx` 的 5 类写入直接调用 `queue.enqueue()` 绕过 `outbox`：`save_prompt`（L311）、`generate`（L504，含独立 GET 校验）、`versionAction`（L527，有 `act()` 收尾刷新）、`fitEmptyNode`（L633）、`reuse_version_prompt`（L982）。由于 `job.intent` 为空，`queue.complete()`（`frontend/src/creative-canvas/editor/queue.ts:541-603`）不会将回执中的新版本号写入 `projectCanvas` 投影。
  - 网页图片编辑器采用入口 [imageEdit.ts](file:///Users/samson/workspace/my_project/customer_manage_platform/frontend/src/creative-canvas/editor/imageEdit.ts#L68-L75) 也直接经 HTTP `send` 调用服务端创建版本、切主版本并改写布局，完全绕过 `SaveQueue`/`outbox`。
  - `fitEmptyNode`（`NodeGenerationPanel.tsx:614-639`，画幅切换触发于 L856-865）提交 `resize_node` 推进服务端 `placement_revision` 后**既无回执投影也未调用 `refresh()`**，只要在 SSE 补齐快照前发生下一次切画幅或拖动节点就会自撞 409。
  - `useCanvasSnapshot.ts:57-89` 的 `reload()` 在读取中（`fetching === true`，常由 15 秒 SSE 心跳触发）、页面隐藏或离线时都会直接 `return` 提前兑现 Promise，读取失败也被内部捕获；并且存在并发读返回顺序颠倒与切换画布后旧请求晚到风险。导致 `persistPrompt` 中 `await latestRefresh.current()`（`NodeGenerationPanel.tsx:341`）在快照仍是旧版时继续执行，引发草稿版本错位或自冲突。

### 3. [P0] 后台生成发布 / 图片编辑 / 改标题隐式耦合冲突域 + `update_metadata` 省略字段漂移
- **事实依据**：
  - `backend/internal/creativecanvas/publish.go:180`、`graph_commands.go:669,717`、`image_edit.go:98` 调用 `fitMediaSize` 自动调整节点高度（超长图 `height > 100000` 时还会等比缩小宽度，见 `media_ports.go:158-161`），推进 `placement_revision`；若节点位于分组内，`expandGroups()`（`graph_commands.go:1212-1266`）在仅向右/下扩张（`minX == 0 && minY == 0`）时仍对组内全部未移动兄弟调用 `e.need(id, "placement")`（虽因 `planChanges` 无字段差异不会推进兄弟修订，却会使携带陈旧兄弟读集的请求误报冲突）；同时 `publish.go:180-187` 与 `image_edit.go:98-100` 调完 `fitMediaSize` 后未调 `expandGroups()`，导致组内媒体变高后父组包围盒不同步。
  - `update_metadata`（仅改标题或意图）与内容/版本共用 `data_revision`，导致在生成进行中修改节点标题时，不仅可能使 `publish.go:172` 将生成结果标记为 `apply_state = 'conflicted'`，更早也可能在生成执行守卫被拒（`generation.go:211`）。
  - **字段语义漂移**：前端 `outbox.ts:461-469` 在 `update_metadata` 省略 `intent` 时保留旧值，但后端 `graph_commands.go:344-352` 直接把解码后的字符串（省略即空串）写入 `n.Intent`，导致仅改标题时服务端静默清空已有 `intent`、刷新前后展示不一致。

### 4. [P1] `outbox` 乐观投影不完整 + 发送时才生成读集的静默覆盖风险
- **事实依据**：
  - `frontend/src/creative-canvas/editor/outbox.ts:631-646` 的 `projected()` 对 `add_node`（当带媒体或角色卡 `asset` 时服务端会创建 `cwver_` 手工版本；文本资产不创建）、`connect_reference`（服务端生成真实 `cwedge_` 边）以及 `replace_content`（未同步新 `content_revision_id`）返回 `true`，导致 `sendNextIntent` 不等待权威快照。
  - `outbox.ts:608-613` 跳过新建的存活版本对象状态，L587-598 未用回执真实 `cwedge_` ID 替换本地 `pending:...` 边；紧随其后的删除或复制命令携带缺失读集（可报 400）或伪造边 ID（可报 404）。
  - **读集与撤销目标冻结过晚**：`queue.ts:271-290` 的 `sendNextIntent` 在**实际发送时刻**而非**编辑开始/入队时刻**才根据当时最新快照重算 `read_set`、删除闭包与撤销目标 `changeID`。若在 250ms 防抖窗口内 SSE 送达了助手对同一节点的修改，前端会带着助手的新版本号提交旧编辑并返回 200，静默覆盖助手改动。

### 5. [P1] `SaveQueue` 恢复状态跨画布污染与标签页复制锁死
- **事实依据**：
  - `WorkspacePage.tsx:530, 1379-1381, 1630-1662` 的 `needsRecovery` 未按当前 `canvasID` 区分任务归属（且单发送槽同时承载资产库等非画布命令，若仅隐藏另一画布的恢复 UI 会留下占槽任务导致当前画布永久无法发送）；页面重载后对 `state === 'unknown'` 任务缺少自动查回执收尾。
  - 浏览器「复制标签页」会复制 `sessionStorage['creative-editor-tab']`（`useJournal.ts:21-33`），导致两个标签页共享同一 `tabID` 并在长持有 `navigator.locks` 上无界等待（直至原标签页关闭释放）。

---

## 二、协作与版本控制架构的 5 大系统性病灶

### 1. [P0] 2D 画布全图粗粒度 `topology_revision` + 人机不对称冲突策略
- **事实依据**：
  - `creative_canvases.topology_revision`（`0038_creative_text_canvas.up.sql:68`）以单画布标量锁死全部结构性命令（`add_node`、`remove_nodes`、`connect_reference`、`disconnect_reference`、`group_nodes`、`ungroup_nodes`、`reparent_nodes`、`duplicate_selection` 及涉及参考变更的 `save_prompt`，见 `graph_commands.go:99-112`、`graph_state.go:313,555-571`、`prompt.go:195-198`；注：`scene_exports.go:131,177` 在持锁后读当前拓扑，不构成客户端陈旧拓扑冲突）。创作者与助手在画布两端互不相关的结构改动必然互斥。
  - **策略严重不对称**：内置助手 `backend/internal/creativeagent/canvas_tools.go:38,252-287` 的 `applyOnce` 首次尝试就会重读最新快照重建绝对意图，失败后还重试 3 次盲目覆盖（无基线检查）；前端 `WorkspacePage.tsx:536-540` 每次快照刷新重置 250ms 防抖（助手连续写入时前端饥饿），且 `queue.ts:471-520` 为零自动重试、零 rebase。

### 2. [P0] 2D 画布核爆级冲突处理：一处 409 清空后续队列并阻断整张画布
- **事实依据**：
  - `queue.ts:499-540`（`dropFrom`）一旦收到明确拒绝且带 `intent` 的 409，会连带丢弃被拒意图以及其后该画布的全部排队意图，将 `job.state = 'rejected'` 持久化到 IndexedDB 并锁死该画布交互；无 `intent` 的被拒 job 同样占住唯一发送槽并在 `WorkspacePage.tsx:530` 阻断后续所有发送，仅给出「放弃被拒绝的请求 / 关闭被拒绝的请求，保留草稿」选项。

### 3. [P1] SSE 15 秒无变化心跳风暴放大竞态窗口
- **事实依据**：
  - `backend/internal/platform/realtime/realtime.go:216-223` 每 15 秒心跳调用 `recheck` 后又无条件调用 `session.drain(ctx)`；`backend/internal/creativecanvas/events.go:42-47` 没有事件日志游标，每次被调用都无条件推送 `invalidate`，直接违背 `api/openapi.yaml:499` 关于空闲注释心跳的约定。空闲画布每 15 秒全量重拉 `GET /canvases/:id` 并级联唤醒 3D 场景与助手面板，显著拉宽 `reload()` 竞态窗口（`.lti/memory/lessons/2026-12-04-scene-session-rebase-heartbeat-identity.md` 已记录其对 3D 场景的副作用）。
  - **重要消费者约束（不可误伤）**：`backend/internal/platform/store/realtime_events.go:142-158` 的 hub 用容量 1 的 `chan struct{}` 折叠通知；`0042_creative_canvas_events.up.sql:35`、`0075_creative_scene_jobs.up.sql:37-45` 与 `0085_creative_agent_tool_tasks.up.sql:92-102` 刻意通过画布 SSE 通道向账号内页面广播文档变化、跨画布场景任务认领与后台工具卡片更新，且 2D 快照本身渲染文档摘要、场景导出新鲜度与角色卡状态。因此治理心跳风暴应从 `realtime.go` 消除空闲心跳 `drain()` 入手，而不能在 C1 中草率按 `document_id` 丢弃通知或跳过 2D 刷新。

### 4. [P1] 2D 画布与 3D 场景两代架构断层 + 3D 场景残留 3 处同步缺口
- **事实依据**：
  - 3D 场景基于 `creativedocument`（`.lti/contracts/data.md`「通用文档」「场景文档」），已具备按单元乐观并发（`unit_revs`）、`actor_kind`/`run_id` 署名、结构化 `ConflictError`、助手 `checkBaseline` 礼让创作者、前端局部非阻塞 `ConflictPrompt` 与个人撤销栈。
  - 3D 场景现存缺口（`frontend/src/creative-scene/state/sync.ts`）：
    1. `confirmed()`（L510-517）在发现版本跳跃 `r > base + 1` 时异步发起 `this.read()`，但 L517 立即调用 `this.pump()` 抢跑发送下一条意图；同时 `read()`（L407-428）在途读取时会直接设置 `readAgain` 并立即返回，且 `rebase()` 内部会直接调 `pump()`，因此需要以「已接受的权威快照修订 `>=` 回执修订」作为明确闸门；
    2. `rebased.has(intent.id)` 仅允许单次 rebase，在助手高频连续写入期间第 2 次集合冲突仍会弹窗打断；
    3. `conflictMessage`（L652）文案写死为「刚被其他人修改」，未按冲突单元对应修订的真实写入者区分内置助手 / 外部助手 / 其他更新（注：L389-405 的 500ms 是带拖拽保护的读取节流，属有意设计；同修订同内容已保留 `base.scene` 引用）；
    4. *规格边界*：`.lti/specs/creative/scene/spec.md:112-115` 明确约定「删除物件遇到 `objects` 层级变化时不自动重发删除，须由创作者确认」，须完整保留。

### 5. [P1] 冲突归因文案失实、缺少写入者署名与混合撤销栈
- **事实依据**：
  - `backend/internal/platform/httpapi/creative_canvas.go:91-92` 将一切 `ErrVersionConflict` 硬编码为「内容已被其他窗口修改，本机这次修改未保存」。
  - `creative_changes` 表（`0040_creative_canvas_commands.up.sql:30-35`）缺少写入者署名；`graph_model.go:205` 按全画布时间倒序截取最近 100 条可逆记录，混合了创作者、内置助手、外部助手、后台发布、图片编辑、场景导出（已有显式 Actor）与联网落图（`web_imports.go:274`）。注：`undo.go:81,113,127` 本身已逐 `(对象, 字段)` 校验头部与链连续性，并不阻断无关字段撤销，真正缺失的是**写入者归属过滤、个人历史独立截取、提示词记录以及助手运行恢复闭环**。
  - 既有草稿 `.lti/features/2026-10-16-canvas-undo-own-changes/proposal.md`（`state: draft`、`decisionsPending: true`）与本次治理直接重叠；`.lti/features/2026-10-21-creative-mcp-server/features/2026-10-23-mcp-write-generate/proposal.md`（`state: draft`）约定画布写入署名落地时一并覆盖外部助手连接（`external_agent` + `external_connection_id`）。

---

## 三、关键架构约束与演进边界（已核实）

1. **2D 画布原地演进关系模型**：`creativedocument` 以单文档 ≤ 512 KiB 全量 JSON 快照建模；2D 画布包含关系型节点/边/多版本/执行任务/提示词草稿及跨表 GC 引用根，应在现有 `creativecanvas` 关系模型上**原地升级并发与归属模型**，不迁入快照表。
2. **单一事实源与统一身份**：写入者区分「实际执行者 `actor_kind`」（`photographer` / `agent` / `external_agent` / `system`）与「来源运行/连接」（`source_run_id` / `source_external_connection_id`），以 `creative_changes` 为唯一归属权威源，避免在多张表复制易漂移的作者副本。
3. **契约先行与术语红线**：接口改动须先更新 `api/openapi.yaml` 并经 `make generate` 同步 Go/TS 生成物；修订号全仓统一采用十进制字符串（`CreativeRevision`）；产品文案与规格严禁使用禁用词「用户」，统一使用「账号 / 创作者 / 摄影师」。
