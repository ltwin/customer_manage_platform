---
risk:
  factors:
    - concurrency
    - broad-impact
behavior: changed
reads:
  - creative/canvas
  - creative/scene
  - creative/agent-run
decisionsPending: false
---
# 本次交付

## Why

C1（`canvas-sync-stabilize`）是已批准 Epic `canvas-collaboration-versioning`（基线 v2，`designBinding.version = 2`）的首个 P0 串行子项，承担 **Epic AC-1** 与 **AC-7（C1 范围）** 的完整交付责任，且完整交付目标契约 `api: ADD 画布实时失效通知流`。

本子项不涉及数据库迁移与后端并发协议改造，目标是以最小风险率先合入 `develop` 止血，彻底消除创作者在**单窗口**内高频遭遇的五类伪冲突、自冲突、草稿误删与卡死根因（详细源码证据见父 Epic [audit-and-concurrency-diagnosis.md](../../discovery/research/audit-and-concurrency-diagnosis.md)）：

1. **SSE 15 秒无变化心跳风暴**：`realtime.Stream.Serve()` 在每 15 秒心跳分支对无游标失效流 `creativecanvas.EventSource` 无条件调用 `drain()`，把保活心跳误变成 `event: invalidate`，驱动 2D 画布与订阅方每 15 秒全量重读，显著放大在途刷新与本地草稿竞态。
2. **提示词面板渲染期幽灵自动保存、等待发送槽期间误删新输入及跨画布异步错写**：
   - `NodeGenerationPanel` 在无本地编辑草稿时先用 `cleanMentions` 清理服务端原始文本，再拿清理后文本与 `node.prompt.text` 判脏，导致单纯点选浏览节点即触发 600ms 自动保存与卸载静默写入；输入再撤回基线后残留无差异草稿会误禁「复用参数」并多发空保存；
   - `SaveQueue.enqueue()` 先 `await claim()` 再到 `dispatch()` 才读 `this.value.drafts[draftKey]` 当作 `job.draftValue`，导致保存 A 等待发送槽期间继续输入 B 后，A 的成功回执会把未保存的 AB 整份误删；
   - `WorkspacePage.pickReferences`、`deferredSelection` 与画布上传完成回调缺少发起画布归属与最新视图读取，异步返回时易覆盖新草稿基线或污染切换后的目标画布。
3. **`useCanvasSnapshot` 刷新假等待、水位不闭环与切画布风险**：在途读取、页面隐藏或离线时 `reload()` 立即返回已兑现的 `Promise<void>` 且吞掉异常，写后调用方无法得知权威快照是否已覆盖目标修订号；初始读与后续刷新未纳入同一代次协调，切回前台时也缺少与重连首帧协同的兜底补刷。
4. **单窗口写入投影过宽与双向确认规则缺失**：
   - `outbox.ts` 的 `projected()` 对 `connect_reference`、`replace_content`、带 `asset`/`content`/`content_revision_id` 或新建 `core.scene` 的 `add_node`、分组内 `move/resize`（触发父组扩容与兄弟位移）、有内容媒体 `resize`（后端重算高度）及涉幸存草稿引用的 `remove_nodes` 过度声明已完整投影；且生成面板参考卡在连线回执已到、快照未到时仍会把 `pending:` 临时边 ID 传给 `onDisconnect` 撞 404；
   - `fitEmptyNode` 绕过 `outbox` 直写且被父页的整体禁用锁住第 2/3 次连续点击，宽 300 选 `4:1` 算出高度 75 低于后端 `minNodeHeight = 100` 直接 400；
   - 网页图片编辑器（`imageEditModel.ts` / `imageEdit.ts` / `ImageEditor.tsx` / `CanvasView.tsx`）409 重试读取上次 React render 写入的旧 ref 而非刷新返回的权威快照，且图片采用前后缺少画布级双向收敛门禁。
5. **跨画布阻塞归属不清、`unknown` 态重启不自查及复制标签页锁死**：单通道 `SaveQueue` 存在他画布或工作区级 `rejected`/`unknown` 阻塞任务时，恢复条未标出所属来源、顶部状态未识别 `/executions` 与跨画布阻塞态；页面重启后 `unknown` 画布任务不会自动只读查一次幂等回执（同时必须保护首页 `/projects` 等依赖专属交接的工作区任务不被画布页误吞）；复制浏览器标签页共享 `sessionStorage` 里的 `creative-editor-tab` 导致新标签页在 `navigator.locks` 上无界等待，而粗暴超时分叉又会让带未保存草稿的慢 F5 刷新失去原草稿入口。

## What Changes

1. **后端 SSE 失效流静默心跳（`backend/internal/platform/realtime/realtime.go`、`backend/internal/creativecanvas/events.go`）**：
   - 在 `platform/realtime` 增加显式可选接口 `InvalidationSource`（`InvalidationOnly() bool`），由 `creativecanvas.EventSource` 实现；
   - `Stream.Serve()` 在 `<-heartbeat.C` 分支照常执行 `session.recheck(ctx)`（订阅期令牌失效直接关闭连接以触发客户端重连 401 刷新凭据续期；画布删除或账号丧失 `creative_read` 能力返回 `ErrUnavailable` 时发送 `event: unavailable` 后关闭停止重连）并写出 `: heartbeat\n\n`，但对 `InvalidationOnly() == true` 的无游标失效流**不再调用 `session.drain(ctx)`**；
   - 保持有游标事件流（如 `creativeagent.RunEventSource`）心跳补读丢失唤醒的既有行为完全不变；完整保留画布流的首次建连、数据库 `LISTEN` 重连、5 分钟生命周期重连及全部真实 `pg_notify`（含跨画布 `creative_scene_jobs`、`creative_agent_tool_tasks`、`creative_documents`、`creative_content_revisions` 等）推送 `event: invalidate`；
   - 完整交付 Epic 基线 v2 契约 `api: ADD 画布实时失效通知流`（与既有 `api/openapi.yaml` 及 `httpapi/creative_canvas_events.go` 映射严格一致，零破坏）。
2. **前端三事实快照刷新协调器与工作区集中收敛（`frontend/src/creative-canvas/editor/snapshotRefresh.ts`、`useCanvasSnapshot.ts`、`WorkspacePage.tsx`）**：
   - 抽出纯逻辑、可独立单测的快照刷新协调器，仅维护**三个核心事实**：当前代次（绑定账号会话与 `canvasID`，含 A→B→A 切回递增）、已接受权威快照（保留 `newerCanvas` 同修订内容变化接受与完全相同复用引用）、以及待覆盖需求（写后目标 `targetRevision` 与无水位失效 `needsFreshRead`）；
   - 初始加载、手动 `tick`、SSE `invalidate`、`visibilitychange`/`online` 补刷与显式写后刷新全部统一经同一协调器执行（同代次严格单飞），准确读取不同命令的画布水位（批命令与图片采用取顶层 `result_revision`，`save_prompt`/`reuse_version_prompt` 取 `result.change.result_revision`，无回执确认走无水位新读），并统一返回明确终态（`synced` / `stale` / `deferred` / `aborted` / `error`，无无限尾波、无未捕获 rejection）；
   - 把 `visibilitychange`/`online` 补刷与 `watchStream` 重连首帧纳入同一轮补偿避免双 GET（同时兜底 429/503 无首帧），并完整保留 `notifyCanvasInvalidate()` 广播与隐藏页 `keepAlive`，保障场景认领器、场景会话与助手卡片零退化；
   - 由 `WorkspacePage` 集中观察活跃画布的「待吸收回执（未完全投影的已确认意图 + 图片采用待收敛记录）」，主动补读并在权威快照吸收后推进 `pruneOutbox` 与下一轮发送。
3. **提示词零幽灵保存、固定草稿提交副本与源画布归属守卫（`generation.ts`、`NodeGenerationPanel.tsx`、`queue.ts`、`WorkspacePage.tsx`、`uploads.ts`）**：
   - 新增 `evaluatePromptDraft`：无显式 `local` 草稿时展示态 `cleanMentions` 绝不触发 `dirty` / 自动保存 / 卸载冲刷；输入后撤回至规范化基线且版本未漂移时自动清理无差异草稿；完整保留合法未提交草稿与陈旧草稿冲突提示；无草稿但服务端原文含失效 `@` 引用时仅在显式点击「生成」提交清理；
   - 修复 `SaveQueue.enqueue()`：在 `await claim()` 前同步固定提交的 `draftValue` 副本，回执到达（含重启自查 200）时仅删除匹配副本；若草稿在发送期间被继续编辑，保留新内容并推进其 `expected_draft_revision`；
   - 为 `pickReferences`（绑定发起 `(canvasID, targetNodeID)`）、`deferredSelection` 及画布上传完成回调补齐源画布归属守卫，同画布切选节点仍写原目标最新草稿，切到他画布则不污染当前页选中或误丢归属。
4. **收紧 `projected()`、临时边门禁、连续切画幅与图片编辑双向收敛（`outbox.ts`、`NodeGenerationPanel.tsx`、`imageEditModel.ts`、`imageEdit.ts`、`ImageEditor.tsx`、`CanvasView.tsx`、`WorkspacePage.tsx`）**：
   - 按画布上下文收紧 `projected(canvas, intent)`：仅放行确认无服务端派生副作用的安全快路径（顶层无父组非内容媒体布局、无资产/无 `content_revision_id`/非 `core.scene` 纯空建点、简单改名/断线/无连带草稿删除），其余等待权威快照收敛；`projectCanvas` 合并回执 `object_results` 时保留旧 `object_states` 已有 `node_id`，不伪造也不覆盖版本归属；
   - 生成面板参考卡与画布本体共用「仅非 `pending:` 的服务端边 ID 允许断开」门禁；面板直写禁用门禁覆盖「已确认但 `!projected` 尚未被权威快照吸收」的窗口；
   - 当本画布 `outbox` 仅含待发纯布局意图时，保持生成面板画幅比例与参数控件可连续点选，经 `onResizeNode -> WorkspacePage.stage` 进入 `coalesce` 合并；`fitEmptyNode` 复用 `outbox.nodeSizeLimits` 钳位合法空节点预览高度（`>= 100`），模型参数保留原始比例（如 `4:1`）；依赖权威状态的生成与版本写操作继续受控等待收敛；
   - 网页图片编辑器 409 重试直接消费 `req.refresh()` 返回的权威快照并校验节点仍在、源图未变后取最新 `data_revision` 重发（`unknown` 态仍原样重放最后发出的 `sent`）；工作区集中持有画布级图片采用待收敛态（关面板不丢），采用前等待在途画布编辑，采用未收敛前暂停 `sendNextIntent`（本机新编辑继续记入 `outbox` 不丢操作）。
5. **跨画布可到达恢复、`unknown` 受控只读自查与不丢草稿的标签页锁恢复（`queue.ts`、`saveStatus.ts`、`WorkspacePage.tsx`、`useJournal.ts`、`tabLock.ts`）**：
   - `SaveQueue.reconcileUnknown(canConsume)` 复用 `busy` 单槽互斥、仅针对调用方拥有消费权的任务执行只读 `lookup(job.operation)`（画布页仅自动收尾 `jobCanvasID(job) !== null` 的画布任务；`/projects` 等需要首页 `rememberProject` 交接的工作区任务绝不误吞），返回后复核队列未关且 `operation` 未变再基于最新 `this.value` 合并；准确处理 `200`（收尾 + 推进草稿基线 + 仅刷所属画布）、`404`（原封保留等待人工确认）、`409 creative_operation_expired`（明确过期提示与清理入口）；
   - 升级 `saveStatus.ts` 与 `WorkspacePage.tsx` 恢复横幅：修正本画布 `/executions` 识别，对跨画布/工作区已阻塞任务（`!busy`）显式标注来源并提供一键前往原画布或所属页入口，保留既有单测对「别处 pending 与库请求 busy 不污染当前页」的约束，清晰区分 `unknown`（「查询并恢复原请求」/ 过期清理）与 `rejected`（「查看原因并关闭保留草稿」）；
   - 升级 `useJournal.ts` 与新增 `tabLock.ts`：Web Lock 继续作为唯一写入所有权；同 JS 实例通过成对挂载/清理屏障覆盖 React StrictMode 双挂载；跨文档旧页卸载时（`pagehide`/`beforeunload`）摘除 `BroadcastChannel` 应答；新页在短宽限窗仍遇占锁时先只读检查 IndexedDB 原键 `account:tab`——**无未保存数据时直接静默派生新 `tabID` 秒开，确有未保存草稿/队列/job 时提供非卡死选择（「继续等待接管原草稿 / 以独立会话打开并保留原草稿恢复入口」）**，兼顾复制标签页不卡锁与慢 F5 绝不丢草稿。

> **契约交付映射**：`delivers: ["api:画布实时失效通知流"]`（由 `lti close` 从 Epic 基线 v2 提取并合入 `.lti/contracts/api.md`；不改数据库表结构，不改 `topology_revision` 后端并发策略，不引入 C2/C3/C4 范围）。

## Acceptance Criteria

- **AC-C1-1（SSE 空闲静默与真实通知零回归）**：**WHEN** 客户端订阅 `GET /api/v1/creative/canvases/{id}/events` 并在无写入条件下停留超过 3 个心跳周期，随后分别触发真实画布/关联资源写入、访问令牌过期（`reauth` 失败）、画布被删或失权（`Authorize` 返回 `ErrUnavailable`），以及另有客户端订阅有游标助手运行流并模拟一次丢失唤醒，**THEN** 画布流首帧送出 1 条 `invalidate` 后连续 3 个心跳周期仅输出 `: heartbeat\n\n` 且发送 0 条 `invalidate`；真实 `pg_notify` 立即送出 `invalidate`（不丢跨画布场景认领与助手卡片广播）；令牌过期直接关闭连接由客户端重连触发 401 续期；资源/权限失效发送 `event: unavailable` 后关闭停止重连；有游标助手运行流仍在心跳期补读丢失唤醒后的事件。
- **AC-C1-2（零幽灵保存、固定草稿副本与跨画布归属隔离）**：**WHEN** 单窗口点选含失效 `@` 引用的旧提示词节点浏览并离开；在节点 B 输入再撤回回基线、在等待 `claim()` 期间由 A 继续输入 AB、发送后继续输入、以及回执丢失重开自查 200；在节点 C 保留过期 `expected_draft_revision` 的陈旧草稿；在节点 D 执行 `pickReferences` 后同画布切选他节点或切换至画布 B（并覆盖 `deferredSelection` 与暂存上传完成切画布），**THEN** 浏览离开未编辑节点触发 0 次 `save_prompt`；撤回至基线清理无差异草稿不误禁「复用参数」；保存 A 三种时序下均完整保留 AB 并正确推进其保存基线；陈旧草稿展示冲突提示不丢失；异步回调按发起画布与原目标安全回写，切换画布后不污染目标页选中或草稿。
- **AC-C1-3（权威快照协调器唯一终态、代次隔离与前台协同）**：**WHEN** 同一画布并发发起初始读/SSE/显式写后 `refresh({ minRevision })`（分别覆盖批命令顶层 `result_revision`、`save_prompt`/`reuse_version_prompt` 的 `change.result_revision`、无水位 SSE 失效、同代次在途已达标、有界补读仍未达标、离线/隐藏、请求失败、以及切画布 A→B→A 导致旧代次/初始读晚到），并在隐藏切回可见或断网恢复时配合 `watchStream` 重连，**THEN** 每个等待者均进入唯一确定终态（`synced` / `stale` / `deferred` / `aborted` / `error`），旧代次晚到响应一律静默丢弃不污染视图，前台恢复与重连首帧协同不产生无意义双 GET，且 `notifyCanvasInvalidate()` 广播与隐藏页 `keepAlive` 保持完整。
- **AC-C1-4（收紧投影、临时边保护、连续切画幅与图片编辑双向收敛）**：**WHEN** 无外部写者的单窗口依次对空图片节点连续真实点击 3 次画幅比例（含 `4:1` 极宽比例及第一笔已发出时后两次合成下一笔）、执行 `connect_reference` 后在快照未到前查看参考卡、执行带 `content_revision_id`/新建 `core.scene`/分组内布局/有内容媒体缩放/连带草稿删除等操作、以及完成图片裁切或压缩采用（覆盖正常采用、主动注入 1 次 409 重试、关闭面板后收敛与 `confirming` 无回执确认）后立即拖动/重命名节点，**THEN** 连续 3 次画幅点击全部可点且按合并发送、`4:1` 不发非法高度 400；参考卡不向服务端发送 `pending:` 边 ID；涉及派生状态的操作等待权威快照收敛且不覆盖已有版本 `node_id`；注入 409 重试时第二次请求携带权威快照最新 `data_revision`（`unknown` 态保持原 `sent` body）；无外部写者全过程单窗口 0 次自身 400/404/409。
- **AC-C1-5（受控 `unknown` 自查、跨画布恢复语义与不丢草稿标签页恢复）**：**WHEN** 持久化日志分别存在本画布/他画布/首页 `/projects` 的 `unknown` 或 `rejected` 阻塞任务并经历重启自查（覆盖 200、404、`409 creative_operation_expired`、查询期间并发 `stage`）与切至画布 B 查看；以及在复制浏览器标签页（空草稿与有未保存草稿两种情形）、模拟慢 F5 刷新与 React StrictMode 同页双挂载下打开画布，**THEN** `reconcileUnknown` 绝不与在途 `flush` 争槽且绝不吞掉首页 `/projects` 回执，200 正确收尾并仅刷新所属画布，404 保留原请求等待人工恢复，过期给出明确清理提示；画布 B 清晰展示阻塞来源、提供前往原画布/所属页入口并区分 `unknown` 与 `rejected` 动作；空草稿复制标签页自动派生新 `tabID` 秒开，含未保存草稿时保留原草稿入口供等待或独立打开，StrictMode 双挂载仍复用原 `tabID` 不孤立本机草稿。
- **AC-C1-6（门禁与无回归）**：**WHEN** 运行受影响的后端包测试（`realtime`、`creativecanvas`、`creativeagent`）、前端全部单测（含既有 54+ 用例与新增 C1 专项场景测试）、前端 lint/build 及 `make generate-check`，**THEN** 全部测试与门禁一次通过，OpenAPI 生成物零漂移。

## Impact

- **后端代码与测试**：
  - `backend/internal/platform/realtime/{realtime.go,realtime_test.go}`
  - `backend/internal/creativecanvas/{events.go,events_test.go(新增或补充)}`
- **前端代码与测试**：
  - `frontend/src/creative-canvas/editor/{snapshotRefresh.ts(新增),useCanvasSnapshot.ts,NodeGenerationPanel.tsx,generation.ts,outbox.ts,queue.ts,saveStatus.ts,imageEdit.ts,imageEditModel.ts,ImageEditor.tsx,CanvasView.tsx,WorkspacePage.tsx,uploads.ts,tabLock.ts(新增),useJournal.ts}`
  - `frontend/scripts/{creative-save-queue.test.ts,creative-save-status.test.ts,creative-generation.test.ts,creative-image-edit.test.ts,creative-canvas-sync-stabilize.test.ts(新增)}`
- **契约与规格**：
  - 交付 Epic 基线 v2 契约 `api: ADD 画布实时失效通知流`（与既有 `api/openapi.yaml` 及实码完全对齐，零破坏）；
  - 新增 `creative/canvas` 规格增量（`specs.md`），不改动 `creative/scene` 或 `creative/agent-run` 既有规格。

## Risk Notes

- **并发风险（`concurrency`）**：
  - 后端修改 `realtime.Stream.Serve()` 心跳分支仅跳过 `InvalidationOnly() == true` 的无游标失效流，严禁影响 `creativeagent.RunEventSource` 心跳补读兜底及既有 `reauth` 失败关闭续期机制。
  - `SaveQueue.reconcileUnknown()` 必须严格受单槽 `busy` 互斥保护、校验响应归属并限定在有消费方的画布任务范围内，严禁吞掉 `HomeComposer` 的 `/projects` 恢复凭据或丢弃查询期间新入队的 `outbox` 意图。
  - 前端 `tabLock.ts` 仅在「原键 `account:tab` 在 IndexedDB 无任何未保存数据」时才自动静默分叉新 `tabID`，若原键含未保存草稿/队列则提供「继续等待原草稿 / 独立新会话打开」显式选项，彻底消除慢 F5 静默孤立草稿的风险，并用真浏览器验收慢刷新、复制两次与 StrictMode。
- **影响面广（`broad-impact`）**：
  - 触及 2D 画布主工作区、生成面板、图片编辑器、上传归属、实时事件流与离线恢复横幅；须保持现有 312+ 前端单测及后端 `realtime` / `creativecanvas` / `creativeagent` 全部绿灯，并在本地浏览器实测三连点切画幅、图片采用后立即拖动、操作中切画布与有持久草稿的慢刷新/复制页对照。
- **未决事项**：无阻塞本子项批准的未决项（父 Epic 契约偏差已于基线 v2 同步修正并完成重新绑定）。
