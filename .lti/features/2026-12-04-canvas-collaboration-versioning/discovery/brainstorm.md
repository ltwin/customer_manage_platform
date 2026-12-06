# 画布协作、版本控制与冲突治理全面方案 — 探索共识

> 状态：**已收敛（待 Owner 确认转入 Epic 立项）**

## 1. 原始诉求与目标

- **原始诉求**：测试发现单窗口使用画布（甚至未主动改动任何内容）时频繁弹出修改冲突提示并要求放弃改动；对整个画布协作、版本控制与冲突处理体系做全面体检并起草完整优化方案（选项 B）。
- **核心目标**：
  1. **彻底消除伪冲突与单窗口自冲突**：未主动编辑时不产生任何静默写入，单窗口连续操作与面板操作不因自身在途请求或 SSE 心跳刷新撞 409。
  2. **升级 2D 画布并发与归属底座**：消除无关操作互相阻塞的全局粗粒度 `topology_revision` 强互斥，解耦元数据/内容版本/媒体尺寸自适应冲突域，补齐全链路多写入者署名与结构化 409 冲突明细。
  3. **拉齐 2D 画布与 3D 场景的人机协同体验**：实现非语义冲突无感自愈、真实同字段冲突局部非阻塞裁决、画布助手基线礼让创作者、2D 个人 `Cmd+Z` 撤销栈分离、2D 画布「助手本轮改动清单与一键撤销本轮」，并补齐 3D 场景剩余同步缺口。

## 2. 范围与非目标

### 纳入范围
1. **单窗口止血与 SSE 静默化（C1）**：
   - 修复 `NodeGenerationPanel` 渲染期 `cleanMentions` 幽灵自动保存、`pickReferences` 过期闭包、IndexedDB 陈旧草稿错判；
   - 修复 `useCanvasSnapshot.reload()` 在 `fetching === true` 时的假等待竞态；
   - 统一 `NodeGenerationPanel` 写操作（含 `fitEmptyNode`、`select_version`/`delete_version`、`save_prompt`、`reuse_version_prompt`）与 `outbox` 版本投影，补齐 `add_node(asset)` 与 `connect_reference` 乐观投影；
   - 修复 `SaveQueue` 恢复 UI 未按 `canvasID` 隔离、`unknown` 态启动自查收尾、标签页复制 `tabID` 冲突锁死；
   - 修复 SSE 15 秒心跳无条件 `invalidate` 风暴与全账号级无效唤醒。
2. **2D 画布并发控制与写入者归属底座（C2）**：
   - 2D 画布后端以对象/关系级 CAS 与领域不变量校验替代全局 `topology_revision` 强门禁；
   - 拆分「节点元数据（标题/意图）」「内容与版本」「位置与媒体自适应尺寸」冲突域（生图期间改标题不导致发布 `conflicted`，媒体回写自动贴合高度不打断拖拽/编组）；
   - 数据迁移：`creative_changes` 等引入统一写入者署名（`photographer` / `agent`+`run_id` / `external_agent`+`external_connection_id` / `system`），存量记录回填为 `photographer`；
   - 409 `creative_revision_conflict` 返回结构化冲突明细（冲突对象、字段域、预期/当前版本、写入者与展示名），同步更新 `api/openapi.yaml` 及 Go/TS 生成物。
3. **人机协同自愈、局部非阻塞冲突裁决、画布助手礼让与 3D 场景收口（C3）**：
   - 2D 画布前端 `SaveQueue` 升级：非语义冲突自动 rebase 自愈（带重试上限并消除助手高频写入下的防抖饥饿）；
   - 真实同节点同字段冲突实行**局部非阻塞裁决**（仅暂停冲突节点、不清空后续队列、不锁死整张画布），明确提示写入者（内置助手 / 外部助手展示名 / 其他窗口）与节点名，提供「保留我的修改（覆盖）/ 采用助手修改 / 查看对比」；
   - 内置与外部助手画布写工具（`creativeagent/canvas_tools.go`）从盲目 `applyOnce` 重试升级为基线感知冲突回报（不悄悄覆盖创作者最新改动），并向助手反馈「自上次写入后的画布变化摘要」；
   - 补齐 3D 场景 `sync.ts` 残留缺陷（`confirmed()` 抢跑 `pump()`、单次 rebase 上限、冲突文案按写入者署名），严格保留既有删除遇层级变化需确认规格。
4. **2D 画布个人撤销栈分离与助手本轮改动清单（C4，收编替代 `canvas-undo-own-changes`）**：
   - 2D 画布 `Cmd+Z` 与服务端撤销接口按写入者隔离，仅撤销创作者本人改动；遇到后续被助手/外部助手改过的同节点同字段跳过并提示，服务端拒绝跨写入者撤销（返回 409）；
   - 新增 2D 画布「助手本轮改动清单」只读接口与「恢复这一处 / 撤销本轮」恢复能力（带后续改动冲突保护）；
   - 助手面板接入 2D 画布本轮改动清单卡片（复用/对齐 `AgentScene.tsx` 中 `SceneRunChanges` 形态，支持定位节点、逐项恢复与一键撤销本轮）。

### 明确非目标
- 不将 2D 画布迁移进 `creativedocument` 的 512 KiB 全量 JSON 快照表（在现有关系型 `creativecanvas` 上原地演进）；
- 不做跨账号多人实时协同（如多人光标/CRDT），严格维持单账号隔离边界（ADR-001）；
- 不改变 3D 场景既有的「删除遇层级变化需确认」规格与渲染指纹定义；
- 不涉及生图扣费/额度的逆向退款（撤销本轮仅回退画布图状态与节点选择/删除，不回滚已发生的外部生成计费）。

## 3. 成功标准

1. **零伪冲突与零单窗口自冲突**：单窗口浏览、点选/切走节点、停留等待 15 秒 SSE 心跳、空节点连续切换画幅比例、快速连续编辑并等待后台生图完成，均不出现误弹冲突提示，且空闲画布不再每 15 秒全量重拉。
2. **并行无感协作**：内置/外部助手在画布一侧批量新增/修改节点与提示词的同时，创作者在画布另一侧移动、改名、新建、编辑其他节点，双方操作均自动成功且无阻断弹窗；生图等待期间修改节点标题不影响生成结果正常应用。
3. **礼让与精准裁决**：助手写入基于读到的基线，若创作者先改了同一节点同一字段，优先拒绝助手并反馈创作者改动摘要；若助手先落盘导致创作者本机未提交改动撞同节点同字段，画布仅暂停冲突节点、其余操作照常保存，界面清晰标明写入者与节点名并支持「保留我的修改 / 采用助手修改 / 对比」。
4. **撤销归属清晰与本轮可回退**：创作者按 `Cmd+Z` 只撤销本人改动，不误删助手新建或修改的内容；助手每轮改过画布后，助手面板展示本轮画布改动清单，支持点击定位、逐项恢复与一键撤销本轮，且对后续已被创作者再改动的条目自动保护不覆盖。
5. **3D 场景缺口收口**：3D 场景不再因版本跳跃抢跑 `pump()` 或高频助手写入超过 1 次 rebase 产生伪冲突，冲突文案准确区分写入者。

## 4. 已定取舍与理由（Owner 拍板，2026-12-04）

| 议题 | Owner 决定 | 理由与影响 |
|---|---|---|
| 交付组织与旧草案 `canvas-undo-own-changes` 衔接 | **立项为 1 个 Epic，分批串行交付，并收编替代旧草稿 `canvas-undo-own-changes`** | 避免双轨改动同一批画布核心文件与契约分裂；同时让 C1（无 DB 迁移）能第一时间独立合并止血，C2 冻结共享并发与归属契约后支撑 C3/C4 |
| 2D 画布「助手本轮改动清单」UI 范围 | **本期一并交付 2D 画布「助手本轮改动清单与一键撤销本轮」接口及助手面板卡片** | 直接与 3D 场景协同体验拉齐，使个人撤销与助手回退闭环完整；因范围扩大，Epic 拆为 **4 个串行 Change**（将个人撤销与清单卡片独立为 C4）以保持单批可评审、可验收 |
| 同节点同字段真语义冲突处置 | **局部非阻塞冲突裁决（对齐 3D 场景 `ConflictPrompt`）** | 既消除锁死整张画布与清空后续队列的糟糕体验，又避免自动覆盖静默丢失助手刚生成的长提示词或文本内容 |

## 5. 硬约束与既定原则

- **账号隔离（ADR-001）与薄 Handler（ADR-003）**：所有表带 `account_id`，领域逻辑不导入 Gin。
- **契约先行**：所有 API 请求/响应与错误细节调整先改 `api/openapi.yaml`，运行 `make generate` 提交 Go/TS 生成物。
- **术语红线**：严禁出现「用户」，统一使用「账号 / 创作者 / 摄影师」与「客户」。
- **外部助手兼容**：写入者身份模型统一支持 `photographer` / `agent`（`run_id`）/ `external_agent`（`external_connection_id`）/ `system`，与 `creative-mcp-server` C2 草案无缝衔接。
- **本机验证与 worktree 规则**：遵循 `.lti/memory/attention.md` 局部串行验证与规格先提交再建 worktree 约束。

## 6. 事实依据

- 全链路源码与契约体检报告：[audit-and-concurrency-diagnosis.md](./research/audit-and-concurrency-diagnosis.md)
- 既有项目契约与规格：`.lti/contracts/data.md`、`.lti/contracts/api.md`、`.lti/contracts/glossary.md`、`.lti/specs/creative/scene/spec.md`
- 既有项目经验：`.lti/memory/lessons/2026-12-04-scene-session-rebase-heartbeat-identity.md`
- 既有助手面板 3D 清单实现参照：`frontend/src/creative-canvas/editor/AgentScene.tsx`、`frontend/src/creative-canvas/editor/agentScene.ts`
- 关联草稿：`.lti/features/2026-10-16-canvas-undo-own-changes/proposal.md`（收编替代目标）、`.lti/features/2026-10-21-creative-mcp-server/features/2026-10-23-mcp-write-generate/proposal.md`（外部助手署名对齐目标）

## 7. 工作假设与待在 Epic 设计阶段细化项

- **工作假设 H1（原地升级）**：2D 画布在现有关系型 `creativecanvas` 包与数据表上原地升级并发模型与写入者署名，不迁入 `creativedocument`。
- **工作假设 H2（清单恢复边界）**：2D 画布「本轮改动清单」的不可恢复判定与 3D 场景一致（后续被创作者或其他运行改过的节点/字段自动标为受保护不可恢复；涉及异步生成/媒体版本时仅回退节点选中态或移除本轮新增节点，不回滚已扣额度），具体边界清单在 Epic `design.md` 与 `contracts.md` 中精确定义并经 Owner 批准。
- **工作假设 H3（旧草案收尾）**：正式立项 Epic 后，按 Owner 确认把原草稿 `.lti/features/2026-10-16-canvas-undo-own-changes/` 标记替代/关闭，避免工具状态里残留平行草稿。

## 8. 路径判定与拆分建议

- **建议路径**：**Epic**（`lti epic new canvas-collaboration-versioning`）
- **预估 Change 数**：**4 个串行 Change**
  - **C1（`canvas-sync-stabilize`）**：单窗口伪冲突/自冲突止血与 SSE 15 秒心跳静默化（纯代码修复，无 DB 迁移，最快合并见效）
  - **C2（`canvas-concurrency-and-actor-foundation`）**：2D 画布细粒度并发域升级、结构化 409 与多写入者归属底座（DB 迁移 + OpenAPI 共享契约冻结）
  - **C3（`canvas-collab-rebase-and-scene-sync`）**：前端无感自动 rebase + 局部非阻塞冲突裁决 UI + 助手画布工具基线礼让/变更摘要 + 3D 场景 `sync.ts` 缺口收口
  - **C4（`canvas-personal-undo-and-run-changes`）**：2D 画布个人 `Cmd+Z` 撤销栈分离 + 助手本轮改动清单接口与助手面板卡片（正式替代 `canvas-undo-own-changes`）
- **理由**：该专项横跨前端 2D/3D、后端画布/助手/实时推送、数据库迁移与 OpenAPI 契约，存在必须在 C2 冻结并供 C3/C4 复用的共享数据结构与错误契约，且 C1 急需独立先合入止血，完全符合分批交付的 Epic 判定标准。
