# Tasks

## 1. 后端 SSE 失效流静默心跳

- [ ] 1.1 在 `backend/internal/platform/realtime/realtime.go` 新增可选接口 `InvalidationSource` 并在 `Stream.Serve` 的 `<-heartbeat.C` 分支对 `InvalidationOnly() == true` 跳过 `session.drain(ctx)`（保留 `recheck` 的令牌过期 EOF 关闭与 `ErrUnavailable` 发送 `unavailable` 逻辑），在 `backend/internal/creativecanvas/events.go` 为 `EventSource` 实现该接口并附编译期断言；完成判据：包内编译通过且不影响有游标 `RunEventSource`
- [ ] 1.2 在 `backend/internal/platform/realtime/realtime_test.go` 与新增 `backend/internal/creativecanvas/events_test.go` 补充无游标失效流首帧 `invalidate`、连续 3+ 次空闲心跳 0 `invalidate`、真实 `pg_notify` 唤醒立即推送、令牌过期 EOF 关闭、资源失权发送 `unavailable` 单测；完成判据：`make check-go PKG=./internal/platform/realtime/...`、`./internal/creativecanvas/...`、`./internal/creativeagent/...` 全绿（含 `TestHeartbeatCoversALostWakeup`）

## 2. 前端三事实快照协调器与会话状态内核

- [ ] 2.1 新增纯逻辑 `frontend/src/creative-canvas/editor/snapshotRefresh.ts`（维护代次 `epoch`、已接受快照 `accepted`、待覆盖需求 `targetRevision`/`needsFreshRead` 与 `synced`/`stale`/`deferred`/`aborted`/`error` 唯一终态），并改造 `useCanvasSnapshot.ts` 将初始加载、手动 `tick`、SSE `invalidate`、`visibilitychange`/`online` 协同补刷与显式 `refreshCanvas` 统一接入同一协调器；完成判据：保留 `notifyCanvasInvalidate` 广播与隐藏页 `keepAlive`，同代次单飞且切画布 A→B→A 零旧响应污染
- [ ] 2.2 改造 `frontend/src/creative-canvas/editor/outbox.ts`（改为上下文感知 `projected(canvas, intent)` 保守白名单；`projectCanvas` 合并回执 `object_results` 时保留旧 `object_states` 已有 `node_id`）与 `queue.ts`（`enqueue` 在 `await claim()` 前固定 `draftValue` 副本，`complete` 仅删匹配副本并在 `save_prompt` 回执到达时推进新草稿 `expected_draft_revision`；新增单槽互斥只读自查 `reconcileUnknown(canConsume)`，严格处理 200/404/`409 creative_operation_expired` 且基于最新 `this.value` 合并）；完成判据：既有队列单测全绿，支持保存 A 期间输入 AB 保留新草稿且不误吞无消费权任务
- [ ] 2.3 改造 `frontend/src/creative-canvas/editor/generation.ts`（新增 `evaluatePromptDraft` 纯函数区分无编辑、无差异可清理草稿、合法脏草稿与陈旧冲突草稿）、`saveStatus.ts`（新增 `jobCanvasID`、补齐本画布 `/executions` 与跨画布/工作区阻塞状态显示）、`uploads.ts`（为暂存上传项补充源 `canvasID`）；完成判据：无新增类型错误，保持既有 `creative-save-status.test.ts` 对他画布 `pending` 与资产库 `busy` 不污染断言成立
- [ ] 2.4 新增纯逻辑 `frontend/src/creative-canvas/editor/tabLock.ts` 并改造 `useJournal.ts`：实现同 JS 实例成对挂载/清理屏障（兼容 React StrictMode）、旧页 `pagehide`/`beforeunload` 摘除 `BroadcastChannel` 应答、短宽限窗协商与 IndexedDB 原键 `account:tab` 未保存数据只读检查；完成判据：空草稿复制标签页自动派生新 `tabID` 秒开，含未保存草稿时返回非卡死冲突态保留原草稿恢复入口

## 3. 前端图片编辑双向收敛与视图透传

- [ ] 3.1 改造 `frontend/src/creative-canvas/editor/imageEditModel.ts`：为 `EditRequest` 新增 `refresh?: () => Promise<api.Canvas | null>`，收到 409 时直接从权威刷新快照查找目标节点校验存活且 `content_revision_id === req.sourceRevisionID` 后取新 `data_revision` 重发，`unknown` 态进入 `confirming` 仍原样重放最后发出的 `sent`；完成判据：409 重试不依赖旧 React render ref，既有与新增 `creative-image-edit.test.ts` 用例通过
- [ ] 3.2 改造 `frontend/src/creative-canvas/editor/imageEdit.ts`、`ImageEditor.tsx` 与 `CanvasView.tsx`：为 `useEditRun`/`useImageCrop` 与 `CompressPanel` 补齐采用前等待同画布在途编辑收敛的门禁与采用成功（含 `confirming` 命中 `applied`）后的工作区登记回调，并由 `CanvasView.tsx` 完整透传；完成判据：面板关闭后仍由工作区继续追踪收敛，无类型或 lint 错误

## 4. 前端工作区与生成面板集成接线

- [ ] 4.1 改造 `frontend/src/creative-canvas/editor/NodeGenerationPanel.tsx`：接入 `evaluatePromptDraft`（浏览 0 写入、输入撤回基线自动清理无差异草稿、仅点击生成清理原文失效引用）、提交 `persistPrompt` 时同步固定草稿副本、参考卡沿用非 `pending:` 边 ID 才可断开门禁、仅含待发纯布局意图时保持画幅/参数可连续点击、`fitEmptyNode` 复用 `outbox.nodeSizeLimits` 钳位合法高度（`>= 100`）经 `onResizeNode` 入队、生成流程复用协调器返回的权威快照；完成判据：连续点击 `4:1` 等画幅不触发 400 或面板自锁，参考卡不发 `pending:` 边 ID
- [ ] 4.2 改造 `frontend/src/creative-canvas/editor/WorkspacePage.tsx`：集中维护活跃画布待吸收状态（`!projected` 已确认意图 + 图片采用待收敛记录）以统一驱动补读并控制 `sendNextIntent`/面板直写双向放行；接入画布作用域 `reconcileUnknown`（绝不误吞首页 `/projects` 回执）；升级跨画布/工作区阻塞恢复横幅（标出归属来源、一键前往原画布/所属页、分流 `unknown` 恢复/过期清理与 `rejected` 关闭保留草稿、仅刷新所属画布）及含草稿标签页锁冲突非卡死选择界面；为 `pickReferences`、`deferredSelection` 与暂存上传回调补齐发起 `canvasID` 归属守卫；完成判据：全前端 `npm run lint` 与 `npm run build` 零错误

## 5. 前端全场景测试与端到端门禁验证

- [ ] 5.1 新增 `frontend/scripts/creative-canvas-sync-stabilize.test.ts` 并更新 `creative-save-status.test.ts` 与 `creative-image-edit.test.ts`，覆盖保存 A 期间输入 AB 三时序、受控 `reconcileUnknown`（含 `/projects` 不误吞、并发 `stage`、404/过期）、三事实刷新终态与代次切换、上下文 `projected` 与 `node_id` 保全、临时边门禁、`fitEmptyNode` 合法高度与连续切画幅、图片编辑 409 权威快照重发与关面板收敛、以及 `tabLock`（StrictMode、空草稿复制页、含草稿冲突恢复）；完成判据：`make test-frontend` 全量绿灯
- [ ] 5.2 串行运行受影响全套门禁与真浏览器实测走查（`make check-go` 三个受影响包、`make test-frontend`、`cd frontend && npm run lint && npm run build`、`make generate-check`，对照 AC-C1-1 ~ AC-C1-6 核查挂载点、术语红线与浏览器关键场景）；完成判据：全部自动检查全绿且形成可供 `/lti-verify` 采信的完整验证记录
