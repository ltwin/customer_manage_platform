# Change 详细设计

## 继承的设计

- **父 Epic 基线**：`canvas-collaboration-versioning`（`designBinding.version = 2`，状态 `active`）。
  - 消费设计条目：`design:架构设计`、`design:关键机制`（第 1 节「SSE 静默心跳与单窗口统一确认规则」）。
  - 完整交付契约：`api: ADD 画布实时失效通知流`（由 `lti close` 从批准基线 v2 提取落入 `.lti/contracts/api.md`）。
  - 诊断依据：父 Epic [discovery/research/audit-and-concurrency-diagnosis.md](../../discovery/research/audit-and-concurrency-diagnosis.md) 与 [discovery/brainstorm.md](../../discovery/brainstorm.md)。
- **项目约定**：遵循 `.lti/contracts/architecture.md`（领域包不导入 Gin）、`.lti/contracts/api.md`（`ErrorEnvelope`）、`.lti/contracts/glossary.md`（术语仅用「创作者」「摄影师」「账号」「客户」）、`.lti/memory/lessons/2026-10-17-react-shared-session-strictmode.md`（兼容 React StrictMode 双挂载）及 `.lti/memory/lessons/2026-12-04-scene-session-rebase-heartbeat-identity.md`。
- **本次边界**：仅解决单窗口伪冲突、自冲突、草稿误删、SSE 15 秒心跳风暴、跨画布阻塞归属不清与复制标签页 Web Lock 阻塞；**不改数据库表结构、不改后端 `topology_revision` 并发策略、不引入 C2/C3/C4 范围**。

## 领域模型与业务规则

本子项不新增后端数据库持久化实体，仅收口实时流与前端会话同步的六条核心不变量：

1. **无游标失效流心跳静默与续期语义保全**：`realtime.Source` 实现 `InvalidationSource`（`InvalidationOnly() bool == true`）时，15 秒保活心跳只执行凭据复核（`reauth` 失败直接关闭流以触发客户端 401 续期重连）、资源权限复核（`Authorize` 返回 `ErrUnavailable` 时发送 `event: unavailable` 并关闭停止重连）及写出 `: heartbeat\n\n`，不得调用 `drain()` 把保活定时器误变成 `event: invalidate`。
2. **权威快照协调三事实与唯一终态**：快照协调器只维护三个核心事实——当前代次 `epoch`（`account + canvasID`，含 A→B→A 切回递增）、已接受权威快照 `accepted`、以及当前待覆盖需求（`targetRevision` 与 `needsFreshRead`）。同代次严格单飞，仅当已接受快照满足写后目标水位或覆盖无水位失效到达时点才兑现对应等待者；切换代次、离线、有界补读未达标或错误均落入唯一确定终态，旧代次晚到响应一律静默丢弃。
3. **零显式编辑不脏、提交草稿不可变**：提示词面板仅在存在显式 `local` 草稿时判脏；输入再撤回至规范化基线且版本未漂移时清理无差异草稿。`SaveQueue.enqueue()` 在 `await claim()` 前同步固定提交的 `draftValue` 副本，完成时只删除完全匹配副本；若期间已继续编辑，保留新输入并按回执推进其 `expected_draft_revision`。
4. **乐观投影上下文诚实与工作区统一放行**：`projected(canvas, intent)` 仅对确认无服务端派生副作用的安全快路径返回 `true`；回执 `object_results` 合并绝不覆盖已有版本的 `node_id`；`WorkspacePage` 集中持有画布级「待吸收状态（未吸收的 `!projected` 已确认意图 + 图片采用待收敛记录）」，统一驱动快照补读并控制 `sendNextIntent` 与面板直写放行；参考卡与画布本体共用「非 `pending:` 边 ID 才允许断开」规则。
5. **受控单槽恢复与业务所有权边界**：`SaveQueue.reconcileUnknown(canConsume)` 复用 `busy` 单槽互斥、校验响应归属、基于最新 `this.value` 合并（不丢期间 `stage`），且只自动消费当前上下文拥有消费权的任务（绝不吞掉首页 `/projects` 回执）；404 仅表示当下无可见回执、保留原请求；`409 creative_operation_expired` 走独立过期结束指引。
6. **不丢草稿的标签页锁恢复**：Web Lock 保持唯一写入所有权；同 JS 实例通过成对挂载/清理屏障覆盖 React StrictMode；跨文档短宽限窗仍遇占锁时，仅当 IndexedDB 原键 `account:tab` 无任何未保存数据才静默派生新 `tabID`，确有未保存草稿/队列/job 时向创作者提供非卡死的「继续等待接管原草稿 / 以独立会话打开」选择，绝不让慢 F5 失去原草稿入口。

## 模块职责与协作

### 1. 后端实时通知层

- **`backend/internal/platform/realtime/realtime.go`**：新增可选能力接口 `InvalidationSource`；在 `Stream.Serve()` 的 `<-heartbeat.C` 分支按该接口决定是否调用 `session.drain(ctx)`。不改动 `Source` 主接口签名、`recheck()`（保留 `reauth` 失败直接 EOF 关闭与 `ErrUnavailable` 发 `unavailable` 的区分）及 `RunEventSource` 心跳补读逻辑。
- **`backend/internal/creativecanvas/events.go`**：为 `EventSource` 实现 `InvalidationOnly() bool { return true }`，附编译期接口断言 `var _ realtime.InvalidationSource = EventSource{}`。不改动 `CheckReadAccess`、`Authorize`、`Cursor`、`ReadAfter` 与任何数据库触发器。

### 2. 前端快照协调器与提示词草稿层

- **`frontend/src/creative-canvas/editor/snapshotRefresh.ts`（新增纯逻辑模块）**：封装三事实权威快照协调器 `createCanvasRefresher`（代次 `epoch`、已接受快照 `accepted`、待覆盖需求 `targetRevision` / `needsFreshRead`），提供唯一确定终态与有界补读；无 React/DOM 全局依赖，可由 `node:test` 全路径确定性验证。
- **`frontend/src/creative-canvas/editor/useCanvasSnapshot.ts`**：装配 `createCanvasRefresher`，将初始加载、手动 `tick`、SSE `invalidate`、`visibilitychange`/`online` 补刷与对外 `refreshCanvas(options?)` 全部统一经同一协调器收口；保留 `notifyCanvasInvalidate()` 广播与隐藏页 `keepAlive`。
- **`frontend/src/creative-canvas/editor/generation.ts` + `NodeGenerationPanel.tsx`**：
  - 新增纯函数 `evaluatePromptDraft(node, local, allowed)` 收口展示文本、冲突、脏态与无差异草稿清理条件；
  - 面板 `persistPrompt` 在调用 `queue.enqueue` 时同步传入固定草稿副本，并在显式生成中直接复用协调器返回的权威快照（消除 `act()` 重复 GET）；
  - `fitEmptyNode` 复用 `outbox.nodeSizeLimits` 钳位合法预览高度（`>= 100`），通过 `onResizeNode` 走 `WorkspacePage.stage` 合并连续点击；
  - 参考卡断开复用「仅非 `pending:` 服务端边 ID 可断开」规则；面板禁用拆分为「基础禁用（只读/阻塞/离线/存在未吸收非布局意图或待收敛图片采用）」与「自身纯布局意图待发期间允许继续切换画幅与参数」。

### 3. 前端队列、投影、图片编辑双向门禁与会话锁恢复层

- **`frontend/src/creative-canvas/editor/outbox.ts`**：将 `projected(canvas, intent)` 改为上下文感知保守白名单；`projectCanvas` 处理回执 `object_results` 时保留旧 `object_states` 已有 `node_id`，不伪造也不覆盖版本归属。
- **`frontend/src/creative-canvas/editor/queue.ts`**：
  - `enqueue(path, payload, draftKey?, handoff?, draftValue?)` 在 `await claim()` 前同步固定 `draftValue`；`complete()` 仅删除匹配副本，若 `save_prompt` 回执到达时对应草稿已被继续编辑且基线一致，保留新草稿并推进其 `expected_draft_revision`；
  - 新增受控只读自查 `reconcileUnknown(canConsume)`（复用 `busy` 单槽互斥、复核队列未关与 `operation` 未变、基于最新 `this.value` 合并、区分 `200`/`404`/`409 creative_operation_expired`）。
- **`frontend/src/creative-canvas/editor/imageEditModel.ts` + `imageEdit.ts` + `ImageEditor.tsx` + `CanvasView.tsx`**：
  - `EditRequest` 增加 `refresh?: () => Promise<Canvas | null>`：409 重试直接从刷新返回的权威快照查目标节点（确认存在且 `content_revision_id === req.sourceRevisionID`），读其最新 `data_revision` 重建请求（`unknown` 态依然原样重放最后发出的 `sent`）；
  - `useImageCrop` 与 `CompressPanel` 采用发出前通知工作区检查/等待同画布未吸收编辑，采用完成后（含 `confirming` 确认已采用）调用工作区登记的 `onImageEditApplied(canvasID, result?)`，由工作区持有待收敛态并负责后续刷新与放行（关面板不丢失）。
- **`frontend/src/creative-canvas/editor/saveStatus.ts` + `WorkspacePage.tsx` + `uploads.ts`**：
  - `saveStatus.ts` 新增 `jobCanvasID(job)` 解析 `/canvases/{id}/(commands|executions)`，将本画布 `/executions` 纳入 `canvasJob`，并在跨画布/工作区存在已阻塞任务（`!busy`）时显式反馈阻塞状态（保持既有单测对别处 `pending` 与库请求 `busy` 不污染当前页的要求）；
  - `WorkspacePage.tsx` 集中维护画布级待吸收状态并驱动补读与 `sendNextIntent`、接入画布作用域 `reconcileUnknown()`、在恢复横幅标明阻塞来源（原画布或首页/项目工作区）并提供一键跳转与分态动作（`unknown` 查回执/过期清理 vs `rejected` 关闭保留草稿），同时为 `pickReferences`、`deferredSelection` 与 `uploads` 完成回调绑定发起画布归属；
- **`frontend/src/creative-canvas/editor/tabLock.ts`（新增纯逻辑模块）+ `useJournal.ts`**：封装同 JS 实例成对挂载/清理屏障、旧页卸载摘除 `BroadcastChannel` 应答、短宽限窗协商与 IndexedDB 原键是否有未保存数据的只读判定，实现「空草稿复制页静默分叉秒开 + 含未保存草稿显式选择不丢入口」。

## 关键机制

### 1. SSE 失效流心跳分流与失权/续期边界

```text
[Stream.Serve select]
  ├─ <-st.wake (首次建连 / LISTEN 重连 / 真实 pg_notify)
  │    └─ session.drain(ctx) → 推送 event: invalidate (或 RunEventSource 日志事件)
  └─ <-heartbeat.C (每 15s)
       ├─ session.recheck(ctx)
       │    ├─ reauth() != nil        → 直接关闭连接（EOF），客户端重连并经 401 刷新令牌续期
       │    └─ Authorize ErrUnavailable → 写出 event: unavailable + data: {} 后关闭，客户端停止重连
       ├─ session.write(": heartbeat\n\n")
       └─ if !(source implements InvalidationSource && source.InvalidationOnly()):
            session.drain(ctx)        // 仅保留给有游标事件流兜底丢失唤醒
```

- **客户端配合**：`watchStream.ts` 的 60 秒 watchdog 对 `: heartbeat\n\n` 注释字节流照常重置计时且不派发业务事件；`useCanvasSnapshot.ts` 在 `visibilitychange` 回到可见或 `online` 时与 `watchStream` 重连首帧统一接入协调器（正在重连并很快送达首帧时合并为一次读取；连接 429/503 无首帧时仍按需补刷），同时完整保留 `notifyCanvasInvalidate()` 广播与隐藏页 `keepAlive`，不破坏 `launcher.ts`（场景任务认领）、`SceneSession` 与 `AgentPanel` 消费链。

### 2. 三事实权威快照协调器（`createCanvasRefresher`）

只维护三个核心状态，同一代次严格单飞（最多 1 条在途 GET）：
1. **`epoch`**：每次切换账号会话、切换 `canvasID`（含 A→B→A 切回）或重置即递增，旧代次所有等待者立即以 `{ status: 'aborted' }` 结束、旧退避定时器全部取消、晚到响应静默丢弃。
2. **`accepted`**：当前代次已接受的权威快照（沿用 `newerCanvas` 规则：修订更高或同修订但内容变化时接受，内容完全一致时复用原对象引用）。
3. **待覆盖需求（`pendingDemand`）**：
   - 写后等待者集合 `waiters`：每条携带 `{ minRevision: bigint | null, requestedAt: number, resolve }`；
   - `needsFreshRead: boolean`：收到无水位 SSE 失效或无回执确认（如图片 `confirming` 无 `ApplyResult`）时置位，要求至少完成一次**开始于该事件之后**的新读取。

**水位来源映射表**（避免混用草稿修订与画布修订）：

| 写入路径 | 权威画布水位字段 | 备注 |
|---|---|---|
| `POST /canvases/{id}/commands`（图命令 / 版本操作 / 撤销） | `result.result_revision` | 同事务推进 `canvas.revision` |
| `POST /canvases/{id}/nodes/{nid}/prompt`（`save_prompt`）与 `reuse_version_prompt` | `result.change.result_revision` | 顶层 `draft_revision` 属于草稿，不可与 `canvas.revision` 比较 |
| 网页图片编辑 `apply`（返回 `ApplyResult`） | `result.result_revision` | 候选 `result_revision_id` 是内容 ID，不可作为画布水位 |
| 图片编辑 `confirming` 命中 `applied`（无 `ApplyResult`） / SSE `invalidate` | `minRevision = null` + `needsFreshRead = true` | 要求一次启动于确认/失效之后的权威读 |

**唯一终态裁决表**：

| 场景 | 行为与返回终态 |
|---|---|
| 调用 `refresh({ mode: 'explicit', minRevision })` 时同代次 `accepted.revision >= minRevision` | 立即返回 `{ status: 'synced', canvas: accepted }`，零多余 GET |
| 在途请求返回且同代次 `accepted.revision >= waiter.minRevision` | 立即以 `{ status: 'synced', canvas: accepted }` 兑现该等待者（无需硬等额外尾波）；若还存在 `needsFreshRead` 且该读开始于失效之前，仅额外启动一轮新读满足无水位等待者 |
| 新读返回后仍 `accepted.revision < waiter.minRevision` | 同代次内执行有界短退避补读（最多 2 次，如 150ms / 350ms）；仍未达标返回 `{ status: 'stale', canvas: accepted }`，严禁无限循环 |
| 页面隐藏且 `mode === 'background'`，或当前离线（任意模式） | 记 `deferredOnResume = true`，返回 `{ status: 'deferred', reason: 'hidden' | 'offline' }`，恢复可见/在线后由协调器统一补偿 |
| 切画布 / 切账号 / 卸载导致代次变更 | 立即返回 `{ status: 'aborted' }`，静默丢弃在途晚到响应 |
| 网络或服务端错误 | 更新 `syncError`；`background` 跳过 401/403/404 安排指数退避；所有调用均以 `{ status: 'error', error }` 正常返回（杜绝未捕获 rejection），显式调用方检查 `status` 呈现可重试提示 |

### 3. 提示词零幽灵保存、固定草稿提交副本与源画布归属

```ts
// generation.ts: evaluatePromptDraft(node, local, allowed)
// 1. savedClean = cleanMentions(node.prompt?.text ?? '', allowed)
// 2. if (!local):
//      return { dirty: false, conflict: false, equivalentToSaved: false,
//               needsCleanupOnGenerate: savedClean !== (node.prompt?.text ?? ''),
//               displayText: savedClean }
// 3. conflict = local.expected_draft_revision !== (node.prompt?.draft_revision ?? null)
// 4. localClean = cleanMentions(local.text, allowed)
// 5. same = !conflict && !isPromptDraftDirty(
//      { prompt: node.prompt ? { ...node.prompt, text: savedClean } : null },
//      { ...local, text: localClean },
//    )
// 6. return { dirty: !conflict && !same, conflict, equivalentToSaved: same,
//             needsCleanupOnGenerate: false, displayText: localClean }
```

- **撤回至基线清理**：创作者在面板输入后又撤回至规范化基线（`equivalentToSaved === true` 且 `!conflict`），在同步比对当前草稿仍等于该份无差异副本时清理 `local` 键，防止「复用参数」误禁和点击「生成」发送无变化保存；而 `conflict === true` 的陈旧草稿绝不自动清理或静默发送。
- **保存 A 绝不误删随后输入的 AB**：
  - `persistPrompt(snapshot)` 在调用 `queue.enqueue(path, payload, draftKey, undefined, snapshot)` 时同步固定本次提交的 `draftValue = structuredClone(snapshot)`（`enqueue` 对未显式传入 `draftValue` 但传了 `draftKey` 的其他调用方也在 `await claim()` 前立即捕获快照）；
  - `SaveQueue.complete(job, result, handoff)` 仅在 `drafts[job.draftKey]` 与 `job.draftValue` 深度相等时删除该草稿；若不相等且本次为 `save_prompt` 回执（结果含新 `draft_revision`）且当前草稿的 `expected_draft_revision` 仍等于原提交草稿的 `expected_draft_revision`，则**保留最新草稿内容并同步把 `expected_draft_revision` 推进到回执的 `draft_revision`**。重启自查 200 同样走此逻辑，无需依赖已卸载的 `persistPrompt` 回调。
- **异步回调绑定源画布**：`pickReferences` 捕获发起时的 `(originCanvasID, targetNodeID)`，`stage.done` 后先校验 `latestCanvasIDRef.current === originCanvasID` 再用 `latestViewRef` 读取最新 `targetNodeID` 与当前草稿（同画布切选他节点仍正确写入原目标）；`deferredSelection` 携带 `canvasID` 校验，切画布自动丢弃；`uploads.ts` 的 `UploadItem` 携带 `canvasID`，切画布后不往目标画布误填也不因找不到节点静默破坏源画布状态。

### 4. 上下文感知 `projected()`、工作区集中收敛、画幅与图片双向门禁

- **`outbox.ts:projected(canvas, intent)` 收紧规则**：
  - 仅在 `intent.kind === 'actions'` 且每个 `action` 均满足下列安全条件时返回 `true`：
    - `add_node`：无 `asset`、无 `content`、无 `content_revision_id`，且 `type_key !== 'core.scene'`；
    - `move_node`：目标节点在 `canvas` 中存在且 `!node.parent_id`（顶层节点，不会触发父组扩容与兄弟位移补偿）；
    - `resize_node`：目标节点存在、`!node.parent_id`，且不是已有内容的 `core.image`/`core.video`（不会触发后端按原图重算高度）；
    - `update_metadata`、`disconnect_reference`；
    - `remove_nodes`：待删节点闭包不被画布上任何幸存节点的 `prompt` 引用（避免后端推进幸存草稿修订）；
  - 其余全部返回 `false`（含 `connect_reference`、`replace_content`、带内容/版本/场景的 `add_node`、分组内布局、有内容媒体缩放、连带草稿删除，以及既有 `duplicate_selection`、`group_nodes`、`ungroup_nodes`、`reparent_nodes`、`select_version`、`delete_version`、`undo`/`redo`）。
- **`projectCanvas` `object_states` 版本归属保全**：遍历 `receipt.object_results` 更新 `states` 时，若已有同 `id` 项则沿用其 `node_id` 仅刷新 `is_live` 与 `revision`，绝不把无 `node_id` 的回执项整项覆写冲掉已有归属；新增存活版本归属由权威快照补齐。
- **工作区集中持有待吸收状态**：
  - 活跃画布在 `WorkspacePage` 集中计算两类未吸收状态：
    1. `unabsorbedOutboxRev`：`outbox` 中属于当前 `canvasID`、已 `confirmed` 且 `!projected`、且 `receipt.result_revision > canvas.revision` 的最高修订号；
    2. `pendingImageApply`：当前画布在途或已采用待快照收敛的图片编辑记录（`{ canvasID, inFlight, minRevision?: string, settledAfter?: number }`），生命周期归属 `WorkspacePage` 而非面板组件（关闭面板不丢失）。
  - 存在任一未吸收状态时：`WorkspacePage` 主动调用 `refreshCanvas({ mode: 'explicit', minRevision })` 驱动收敛，收敛前暂停 `sendNextIntent` 与面板直写（但本机新的可缓存动作仍照常进入 `outbox` 不丢操作）；刷新失败或切换画布时结束阻塞等待并保留「已采用，视图待同步」可重试提示。
- **临时边与连续切画幅**：
  - 生成面板参考卡仅在 `r.edgeID && !r.edgeID.startsWith('pending:')` 时展示/允许断开，与 `CanvasView.tsx` 保持一致；
  - `NodeGenerationPanel` 禁用拆分为：只读/阻塞/离线/存在未吸收非布局意图或待收敛图片采用时禁用全部；仅存在本画布待发纯布局意图（`move_node`/`resize_node`）时保持画幅与参数控件可点，经 `onResizeNode -> stage` 进入 `coalesce` 合并，同时 `fitEmptyNode` 复用 `outbox.nodeSizeLimits` 将空节点预览高度钳位至 `>= 100`（如 `300×75` 钳位为合法高度 `>= 100`，模型参数仍保存 `'4:1'`），生成/版本切换/删除/复用等按钮仍等待权威收敛。
- **图片编辑 409 重试读取权威返回快照**：
  - `imageEditModel.ts` 在 409 重试分支直接 `const fresh = await req.refresh?.()`，从 `fresh` 定位 `req.nodeID`，校验节点仍存活且 `content_revision_id === req.sourceRevisionID` 后，直接取 `freshNode.data_revision` 重建 body 重发（不再读 React render ref）；`unknown` 态进入 `confirming` 时仍原样重放最后发出的 `sent`；采用发起前检查并等待同画布未吸收编辑收敛。

### 5. 受控 `reconcileUnknown()`、跨画布恢复与不丢草稿的标签页锁协商

1. **受控只读自查（`SaveQueue.reconcileUnknown(canConsume)`）**：
   - 仅当 `!this.closed && !this.busy && this.value.job?.state === 'unknown'` 且 `canConsume(this.value.job) === true` 时才占用 `this.busy = true` 发起只读 `transport.lookup(op)`；
   - `WorkspacePage` 仅对 `jobCanvasID(job) !== null` 的画布任务允许自动消费；首页 `/projects` 等需要专属 `handoff`（`rememberProject`）的工作区任务返回 `false`，原样保留并在恢复条清晰标示来源与前往首页/项目页入口；
   - 响应返回后严格复核 `!this.closed && this.value.job?.operation === op`：
     - `200` → 走 `complete(job, result)`（基于最新 `this.value` 保留期间新 `stage` 意图，同时推进关联提示词草稿 `expected_draft_revision`），并仅在 `jobCanvasID(job) === activeCanvasID` 时触发当前画布刷新；
     - `404` → 仅表示查询当下无可见回执，原封保留 `job`（原 `operation_id`/`path`/`body` 不动）交由人工恢复确认；
     - `409 creative_operation_expired` → 标记该任务为过期不可续查（`rejected` + 明确过期提示文案），允许创作者关闭清理并保留草稿重做；
     - 其余网络/5xx 错误 → 保留 `job` 原样不动，最后统一复位 `this.busy = false` 并 `this.release()`。
2. **跨画布阻塞可见性与分态恢复动作**：
   - `jobCanvasID(job)` 匹配 `/^\/canvases\/([^/]+)\/(commands|executions)$/`；
   - `saveStatus` 将本画布 `/executions` 纳入 `canvasJob`；当全局存在非忙阻塞任务（`job && !busy && (job.state === 'rejected' || job.state === 'unknown')`）且来自其他画布或工作区时，如实返回阻塞态（不虚假显示「保存中」），同时完整保留既有 `creative-save-status.test.ts` 对「他画布 pending 意图不污染当前页」与「资产库 `busy: true` 请求不显示画布保存中」的断言；
   - `WorkspacePage` 恢复横幅明确标出阻塞归属（当前画布 / 另一张画布 / 项目工作区），跨画布提供「前往原画布」链接、`/projects` 提供前往工作区入口；操作按状态分流：`unknown` 提供「查询并恢复原请求」（成功后仅刷新所属画布，若为他画布不误刷当前画布），`rejected`（含已过期）提供「查看原因并关闭（保留本地草稿）」。
3. **不丢草稿的标签页 Web Lock 协商（`tabLock.ts` + `useJournal.ts`）**：
   - 保持 `navigator.locks` 为唯一写入所有权（缺少 Web Locks 时沿用既有明确降级提示）；
   - **同 JS 实例 StrictMode 屏障**：模块级 `localReleasing: Map<string, Promise<void>>` 成对跟踪从 `close()` 到实际锁请求 Promise 彻底结束的全过程，严格模式双挂载顺序等待原实例释放锁后无缝复用同一 `tabID`；
   - **跨文档卸载摘除应答**：持有锁的页面在 `pagehide` 与 `beforeunload` 时立即摘除 `BroadcastChannel` 的 `pong` 应答器并停止响应，避免 F5 卸载瞬间误回 `pong`；
   - **短宽限窗 + IndexedDB 原键未保存数据判定**：若 `ifAvailable: true` 未拿到锁，在有界宽限窗（默认 600ms，支持无 `BroadcastChannel` 退化为纯轮询）内探测；宽限窗满仍占锁（或收到活跃他页 `pong`）时，先只读检查 IndexedDB 原键 `account:tab` 是否存在未保存数据（`job` / 非空 `outbox` / 非空 `drafts`）：
     - **原键无未保存数据**（覆盖绝大多数复制标签页）→ 静默派生新 `tab = uuid()` 写入当前页 `sessionStorage`、获取新锁并秒开；
     - **原键确有未保存数据**（防慢 F5 静默丢失草稿入口）→ 不自动改写 `sessionStorage`，向创作者呈现非卡死选择面板：「原标签页或刷新中的旧页存在未保存改动」——提供「继续等待接管原草稿（持续等待锁释放，一旦释放自动进入）」与「以独立新标签页打开（派生新 `tab`，原草稿完好保留在原会话不覆盖）」。

## 局部设计与偏差

- **采用方案**：
  1. `realtime` 层采用可选接口 `InvalidationSource`，不改主接口签名且保留现有 `reauth` 失败关闭续期机制；
  2. 快照协调器采用「代次 + 已接受快照 + 待覆盖需求」三事实模型，去掉冗余双序列号与双状态层，直接覆盖初始读/tick/SSE/显式刷新并供生成面板复用权威快照；
  3. 工作区集中持有画布级「待吸收状态（`!projected` 已确认意图 + 图片采用）」，由一处统一控制补读与放行，替代分散在多面板内的脆弱 `await` 链；
  4. `tabLock.ts` 结合 IndexedDB 原键未保存数据检测，实现复制标签页零卡锁与慢 F5 零孤儿草稿的双赢。
- **与父 Epic 偏差**：无偏差（已同步修订父 Epic 基线 v2 契约对齐实码续期语义）。

## 接口与数据契约

- **契约状态**：**不变（回归与固化既有契约）**。
- **交付映射**：完整交付父 Epic 基线 v2 目标契约 `api: ADD 画布实时失效通知流`（与既有 `api/openapi.yaml` 及 `httpapi/creative_canvas_events.go`、`realtime.go` 行为完全一致，零破坏）。
- **数据库**：零迁移、零表结构改动。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/platform/realtime/realtime.go` | 修改 | 新增 `InvalidationSource` 接口；`Stream.Serve` 心跳分支跳过无游标失效流的 `drain()`，保留 `recheck` 令牌续期关闭与失权 `unavailable` 语义 |
| `backend/internal/platform/realtime/realtime_test.go` | 修改 | 补充无游标失效流空闲心跳 0 `invalidate`、真实唤醒送达、令牌过期 EOF 关闭、资源失权 `unavailable` 单测，保持 `TestHeartbeatCoversALostWakeup` 绿灯 |
| `backend/internal/creativecanvas/events.go` | 修改 | `EventSource` 实现 `InvalidationOnly() bool { return true }` |
| `backend/internal/creativecanvas/events_test.go` | 新增 | 验证 `EventSource` 配合 `realtime.Server` 的首帧 `invalidate`、空闲心跳静默、真实唤醒与失权行为 |
| `frontend/src/creative-canvas/editor/snapshotRefresh.ts` | 新增 | 纯逻辑三事实权威快照协调器（代次、已接受快照、待覆盖需求与唯一终态） |
| `frontend/src/creative-canvas/editor/useCanvasSnapshot.ts` | 修改 | 接入 `createCanvasRefresher`、统一初始/手动/SSE/前台恢复刷新与切画布防护，保留 `notifyCanvasInvalidate` 广播与 `keepAlive` |
| `frontend/src/creative-canvas/editor/generation.ts` | 修改 | 新增 `evaluatePromptDraft` 纯函数，杜绝无编辑伪脏态并识别撤回至基线的无差异草稿 |
| `frontend/src/creative-canvas/editor/NodeGenerationPanel.tsx` | 修改 | 接入 `evaluatePromptDraft`、固定草稿副本提交、参考卡非 `pending:` 门禁、纯布局待发不锁画幅、`fitEmptyNode` 合法高度钳位走 `onResizeNode`、复用权威快照 |
| `frontend/src/creative-canvas/editor/outbox.ts` | 修改 | 改为上下文感知 `projected(canvas, intent)`；`projectCanvas` 回执保留旧 `object_states` 已有 `node_id` |
| `frontend/src/creative-canvas/editor/queue.ts` | 修改 | `enqueue` 在 `claim()` 前固定 `draftValue` 并在 `complete` 推进新草稿 `expected_draft_revision`；新增受控单槽只读自查 `reconcileUnknown(canConsume)` |
| `frontend/src/creative-canvas/editor/imageEditModel.ts` | 修改 | 409 重试直接消费 `req.refresh()` 返回权威快照取新 `data_revision` 并校验源图未变（`unknown` 态原样重放 `sent`） |
| `frontend/src/creative-canvas/editor/imageEdit.ts` | 修改 | `useEditRun` / `useImageCrop` 支持采用前等待与采用后工作区登记回调 |
| `frontend/src/creative-canvas/editor/ImageEditor.tsx` | 修改 | `CompressPanel` 透传工作区双向门禁与 `refresh` |
| `frontend/src/creative-canvas/editor/CanvasView.tsx` | 修改 | 透传工作区图片编辑双向收敛回调与权威 `refresh` |
| `frontend/src/creative-canvas/editor/saveStatus.ts` | 修改 | 新增 `jobCanvasID`，补齐本画布 `/executions` 与跨画布/工作区阻塞状态显示 |
| `frontend/src/creative-canvas/editor/uploads.ts` | 修改 | 为画布暂存上传项补充源 `canvasID` 归属字段 |
| `frontend/src/creative-canvas/editor/tabLock.ts` | 新增 | 纯逻辑 Web Lock 协商、StrictMode 成对释放屏障、卸载摘除应答与原键未保存数据检测 |
| `frontend/src/creative-canvas/editor/useJournal.ts` | 修改 | 接入 `tabLock.ts`，支持空草稿复制页自动派生与含草稿冲突显式选择恢复 |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx` | 修改 | 集中持有画布待吸收状态与双向门禁、接入画布范围 `reconcileUnknown`、跨画布/工作区分态恢复横幅与跳转、补齐 `pickReferences`/`deferredSelection`/上传源画布归属 |
| `frontend/scripts/creative-canvas-sync-stabilize.test.ts` | 新增 | 贯穿测试：保存 A 期间输入 AB 三时序、受控 `reconcileUnknown`（含 `/projects` 不误吞、并发 `stage`、404/过期）、三事实刷新终态与代次切换、上下文 `projected` 与 `node_id` 保全、临时边门禁、`fitEmptyNode` 合法高度与连切画幅、`tabLock`（StrictMode、空草稿复制页、含草稿慢刷新） |
| `frontend/scripts/creative-save-status.test.ts` | 修改 | 补充跨画布阻塞与 `/executions` 路径单测（保持既有不污染断言绿灯） |
| `frontend/scripts/creative-image-edit.test.ts` | 修改 | 补充注入 409 后消费权威刷新快照带新 `data_revision` 重发、`unknown` 态原样重放及关面板收敛验证 |

## 验证与交付

1. **后端定向测试**（日常开发串行执行受影响包）：
   - `make check-go PKG=./internal/platform/realtime/...`
   - `make check-go PKG=./internal/creativecanvas/...`
   - `make check-go PKG=./internal/creativeagent/...`（回归有游标运行流心跳补读不退化）
2. **前端全量单测与构建**：
   - `make test-frontend`（自动发现全部 `frontend/scripts/*.test.ts`，验证既有 312+ 用例与 C1 新增场景用例全绿）
   - `cd frontend && npm run lint && npm run build`
3. **契约零漂移**：
   - `make generate-check`
4. **真浏览器端到端走查（对应 AC-C1-1 ~ AC-C1-5）**：
   - 核实单窗口画布空闲 45 秒 SSE 仅注释心跳且 0 次多余 GET、真实跨画布任务认领与助手卡片正常更新；
   - 点选含失效 `@` 引用的旧节点并切换离开 0 次 `save_prompt`；
   - 真实按钮连续 3 次点击切换空节点画幅（含 `4:1`）0 次 400/409；
   - 网页图片编辑采用后立即拖动/重命名 0 次自身 409；
   - 操作中切换画布不污染目标画布；
   - 带持久未保存草稿的慢刷新与复制标签页两次、StrictMode 对照验证（原草稿不丢、复制页不卡死）。
5. **合并门禁**：
   - 按 `AGENTS.md` 在主检出执行 `git merge --no-ff --no-commit` 后跑 `make check-merge` 验收通过再提交。
