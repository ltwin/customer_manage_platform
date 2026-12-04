# 创作助手并发死锁（40P01）与写屏障锁序全仓审计报告

审计日期：2026-12-04（修订版：已纳入 `codex gpt-6.2-astra high` 源码级 Review 结论并完成逐条二次核验）。本文面向后续缺陷修复与架构加固开发，所有源码路径均省略仓库根前缀（Go 源码默认位于 `backend/internal/`），并严格区分三类证据：

- **`[实测直接错误]`**：事故终端日志或数据库实测快照直接给出的事实；
- **`[源码已证]`**：仅凭当前代码、SQL 与锁原语即可证明的确定性锁序、竞态或恢复缺陷；
- **`[候选线索]`**：与时间窗及代码机制相容、但因缺少服务端死锁现场信息而无法宣称唯一坐实的伴随现象。

> **基线说明**：主仓 `develop` 当前检出为 `cac24f17`；事故采集自运行中的 worktree `.worktrees/scene-agent-posing-f4ecaf9f`（检出 `b699ef09`，相对主仓额外注册了 `pose_character`、调整了取消后台任务过滤条件并包含迁移 `0088`）。两处的检查点、收尾器、自动唤醒、控制器、媒体 worker 与网关协调源码一致；下文行号除显式标注 worktree 外，均以主仓 `cac24f17` 为准。

---

## 1. 事故结论、证据边界与死锁机制

### 1.1 实测直接错误与前端错误透传链

`[实测直接错误]` 前端出现通用报错 `本次执行未能完成，请重试`，直接对应本机 `creative-worker` 终端告警日志：

```text
2026/12/04 17:21:05 WARN creative agent run did not complete
  run_id=ccrn_63beffa5-7379-4854-82ef-528c863acf2d
  error_code=creative_run_failed
  error="failed to save checkpoint: lock creative write: ERROR: deadlock detected (SQLSTATE 40P01)"
```

`[源码已证]` 错误自检查点写库透传至前端的完整链路如下：

1. `parkOnJob` 提交 `creative_scene_jobs` 与 `creative_agent_tool_tasks` 后返回 `errParked`，工具层产生 `tool.StatefulInterrupt`（`creativeagent/scene_tools.go:622-655`、`creativeagent/runtime.go:445`）。
2. Eino `github.com/cloudwego/eino@v0.9.19/adk/runner.go:330-338` 调用 `runCheckpoint.Set` 失败时，先发出 `Err: "failed to save checkpoint: ..."` 事件，再发出中断事件。
3. `creativeagent/execute.go:1351-1374`（`drainAgent`）保留首个 `event.Err`，覆盖其后的中断信号。
4. `creativeagent/control.go:314-346, 358-361`（`completeAttempt`）在复核当前 `claim_token`、`execution_epoch`、运行状态及网关请求无待核算态等门控条件后，因非 `errRunInterrupted` 跳过 `parkOnClient`，转入 `finishRun`（上述 `WARN` 日志在最终事务提交前输出，`execute.go:1009-1023`；若运行已交付内容，`finishRun` 也可落为 `partial`）。
5. `creativeagent/execute.go:1281-1343`（`failureCode`）将未显式识别的数据库死锁错误归入 `default: return "creative_run_failed"`。
6. `frontend/src/creative-canvas/editor/agentState.ts:508` 未单独映射 `creative_run_failed`，兜底展示 `'本次执行未能完成，请重试'`。

### 1.2 事故时间线与证据边界（区分直接事实与候选线索）

| 观察项 | 时间戳来源与事实内容 | 能证明什么 | 不能证明什么（避免过度归因） |
|---|---|---|---|
| **主事故中断** `[实测直接错误]` | `creative-worker` 本地时钟 `17:21:05` WARN + DB 时钟（快本机约 `283ms`）：`ccrn_63beffa5` 前 37 步与 19 次 `llm_requests` 全成功；`17:21:03.127/03.145` `parkOnJob` 提交 `csjob_07a2186d` / `cctask_c3d5227b`；检查点停留在 `ep=14, rev=5`；`17:21:06.331` 进入 `finishRun` 置 `failed / creative_run_failed` 并取消 `csjob_07a2186d`。 | `runCheckpoint.Set` 确实在 `LockCreativeWrite` 上遇到 `40P01` 且因无重试直接终结运行；离线回放导出快照已排除 Eino `gob` 编码与检查点体积超限。 | 无法单独指出与 `runCheckpoint.Set` 成环的对手事务 PID 与具体行锁。 |
| **Claim 唤醒 `finishToolTask`** `[候选线索]` | `creativescene/jobs.go:476-489` 先取 L1 再更新 job；`0085` 触发器（`L71-90`）更新匹配的 `running` task 后在提交时 `NOTIFY` 唤醒全局扫描监听器（`store/tool_tasks.go:24-26, 66-99`）；`render_view` 已注册进 `toolSources`（`creativeagent/service.go:259`）。 | 浏览器 `Claim` 确实会向 `finishToolTask` 投递可达唤醒信号，而 `finishToolTask` 存在源码已证的 `L3 -> L1` 逆序（见 `F-01`）。 | 监听器会合并信号并叠加周期扫描/重连补扫，单靠时间邻近无法证明本次 `40P01` 的对手就是 `finishToolTask` 及具体锁定的项目。 |
| **并发运行停顿 1.76s** `[候选线索]` | 同账号并发运行 `ccrn_0d78980b` 在 DB 时钟 `17:21:04.144–17:21:05.902` 存在 `1.76s` 间隔。 | 故障时间窗内同账号存在并发活动。 | 业务时间戳不能分解出等待 `LockCreativeWrite` 的时长。 |
| **River `#5029` 同字面报错** `[实测直接错误]` + `[候选线索]` | 处理 `view.jpg`（`ccup_20050b7e`）的 `media.upload_complete` 在尝试 1 记录 `lock creative write: ERROR: deadlock detected (SQLSTATE 40P01)`（`AttemptError.At` 为任务启动时间 `17:21:07.562`）；尝试 2 报 `creative upload execution epoch is stale`。 | 同时间窗内至少有第二笔事务在 `LockCreativeWrite` 包装器上收到 `40P01`，且尝试 1 曾领取租约。 | 相同包装器文案不能识别死锁对手；`ListParts` 失败后的 `s.fail` 与 `CompleteMultipart` 成功后的收尾均经 `withEpoch`（`creativemedia/worker.go:101-108, 179-205`），不能反推分片一定已合并。 |
| **11 月 18 日旧事故与 `deadlocks=79`** `[候选线索]` | `ccrn_2e1f07ef`（`6e51e0eb` 次日）同样在 `parkOnJob` 后 `1.61s` 未更新检查点即落 `creative_run_failed`；`pg_stat_database.deadlocks = 79`。 | 历史存在类似外部表征且库内反复发生死锁。 | 旧事故缺少服务端/worker 报错原文；`79` 为整库累计值，缺 `stats_reset` 与业务归属。 |

### 1.3 事故附件缺失证据登记

以下现场证据在本次只读排查中**缺失**（远端库 `logging_collector = off`，未留存服务端死锁详情），后续线上/测试复现排障时应优先补采：

- 事故数据库的实际 PostgreSQL 版本（仓库集成测试容器锁定 PG 17：`platform/store/storetest/storetest.go:76`，事故库版本待补录）；
- PostgreSQL 服务端 deadlock `DETAIL`（参与双方的后端 PID、具体 lock tag/资源键、等待模式与冲突 SQL）；
- `pg_stat_database.stats_reset` 与时间窗内死锁增量。

### 1.4 为什么「事务首句 `LockCreativeWrite`」也可能收到 `40P01`

`runCheckpoint.Set`（`creativeagent/checkpoint.go:301`）与 `creativemedia/worker.go:workComplete` 均将 `LockCreativeWrite` 作为事务内的首条锁语句，执行时尚未持有其他锁，却都直接收到了 `lock creative write: ERROR: deadlock detected (SQLSTATE 40P01)`。

对照 PostgreSQL 17 上游 `src/backend/storage/lmgr/deadlock.c`（`FindLockCycle` / `TestConfiguration`）：死锁检测器不仅沿已授予锁构建硬边，还会对同一锁等待队列中**排在前面且请求模式冲突的等待者**构建队列软边（wait-queue soft edge）。在特定队列形态与检测时序下：

1. 事务 `T_B` 持有 `LockCreativeWrite`，并等待事务 `T_A` 持有的资源 `R`；
2. 无锁事务 `T_C` 先进入 `LockCreativeWrite` 等待队列，随后持有 `R` 的逆序事务 `T_A` 排在 `T_C` 之后申请 `LockCreativeWrite`（形成软边 `T_A -> T_C`）；
3. 当 `T_C` 率先到达 `deadlock_timeout`（`1s`）触发检测，`FindLockCycle(T_C)` 发现环 `T_C -> T_B -> T_A ->(soft)-> T_C`；`TestConfiguration` 尝试调整队列顺序把 `T_A` 移到 `T_C` 之前，但因为 `T_A <-> T_B` 构成不可解硬环而配置无解，最终 `T_C` 可被直接判为 `40P01` 牺牲者。

> 边界说明：只有当无锁等待者 `T_C` 确实落入可回到自身的环内时才成立；单纯排队等待并不会自动触发 `40P01`。但该机制足以说明：**只要仓库内存在先持业务资源 `R` 再反取 `LockCreativeWrite` 的逆序路径，首句即等写锁的无辜事务就存在被判死锁的真实风险**。

---

## 2. 创作域锁原语与分入口偏序契约

> **架构修正说明**：创作域不存在单一的全局表级全序。网关内部各阶段（首次派发、重新派发、恢复、生成）本就有各自的偏序（见 `docs/product/creative-canvas-system/modules/tool-generation-runtime.md:1080` §24.4），Skill 版本控制锁是**跨账号**的，且同一“领域明细层”内部也存在多条先后边。因此必须按**同步原语作用域**与**具体事务入口的偏序边**来建立契约，而非用粗糙的单一表序号一概而论。

### 2.1 核心同步原语与锁键作用域

| 标识 | 原语 / 表 | 锁键维度与模式 | 关键不变量与边界 |
|---|---|---|---|
| **L0** | `LockCreativeOperation` | `(account_id, operation_id)` 排他 advisory lock | `Executor.Run` 与 `LookupCommandInTx` 最外层（`platform/creativeops/executor.go:37-76, 130`）。 |
| **L1** | `LockCreativeWrite` / `LockCreativeRead` | `'creative-write:' \|\| account_id` 同键排他 / 共享 advisory lock | 裸 `LockCreativeWrite` **只提供账号内互斥，不校验账号 active 或能力**（`store/creative_write_gate.go:9-29`、`creative_foundation.go:40-60, 90-99`）。已沿调用链核对的媒体流路径（`creativemedia/read.go:222-257`）只持 `LockCreativeRead` + 共享内容/blob 锁 + 插 pin，未见同事务共享升排他。 |
| **L2** | `accounts` | `account_id` `FOR SHARE` | `requireCapability` 内置，校验账号有效与能力开通。 |
| **L3** | `creative_projects` | `project_id` `FOR UPDATE`（`LockProjectForWorkInTx`） | 多个 canvas 可映射同一 `project_id`（`creativecanvas/projects.go:481-487`）；画环时按 `project_id` 而非 `canvas_id` 归并。 |
| **L4** | `creative_agent_slots` / `creative_agent_conversations` | 按 `conversation_id` `FOR UPDATE` | 不同会话的 slot 互不冲突；新建运行显式按 `project -> slot -> gateway(group/budget) -> conversation -> consent -> content` 排序（`creativeagent/runs.go:344-373`）。 |
| **L5** | LLM Gateway 账本与请求 | **无单一全序，按阶段分列**（见 2.2） | 含 `llm_call_groups`、`llm_budgets(period,currency)`、部署/供应商门、`llm_requests`、`llm_usage_reservations`、`llm_result_consumers`、`llm_attempts`；跨账号共享资源（部署门/历史供应商门）不受 L1 串行化。 |
| **L6** | `creative_agent_runs` | `run_id` `FOR UPDATE` | 不同 `run_id` 的行锁不直接互等；画环须核对是否为同一 `run_id`。 |
| **L7** | Skill 控制锁 / `creative_egress_consent_states` | Skill：**无 `account_id`** 的 `'creative-skill-version:' \|\| version_id` 排他 advisory lock；Consent：账号级 `FOR SHARE` / `FOR UPDATE` | Skill 锁跨平台发布账号与调用账号共享同一键，多版本须先排序取锁（`store/creative_skill_control.go:37-51`、`creativeagent/skill_runtime.go:508-537`）。 |
| **L8** | 领域明细行 | `creative_canvases`、`creative_documents`、`creative_library_settings`、`creative_scene_jobs`、`creative_uploads`、`creative_media_quotas`、`creative_blobs`、`creative_contents/revisions`、`creative_agent_steps`、`creative_agent_checkpoints`、`creative_agent_tool_tasks` 等 | **不可把 L8 当作无内部顺序的平层**，且 **`creative_agent_tool_tasks` 并非恒在最后**：后台完成先写 task，再补 block、追加消息、更新同组 task（`tool_task_notifications.go:19-29, 44-75`）；`UPDATE ... WHERE id = ANY(...)` 亦不保证按入参顺序加锁（`tool_task_wake.go:152-156`）。 |

### 2.2 主要事务入口偏序基线（按物理事务实测核对）

| 事务入口（源码） | 实际取锁顺序（模式 / 键 / 首次或重入） | 到达分支条件 |
|---|---|---|
| `creativeagent/runs.go:324-390` (`CreateRun`) | `L0(EX, op)` → `L1(EX, acct)` → `L2(SH)` → `L3(EX, proj)` → `slot(EX, conv)` → `L5: group(EX)→budget(EX)` → `conv(EX, conv)` → `consent(SH)` → `content(EX/Usable)` | `Executor.Run` 统一获取 L0→L1→L2 |
| `creativeagent/checkpoint.go:299-365` (`runCheckpoint.Set`) | `L1(EX, acct)` → `L2(SH)` → `run(EX, run)` → `skill_ver(EX, ver, 排序)` → `consent(SH)` → `checkpoint` / `content_refs` | 每次挂起或收尾落检查点 |
| `creativeagent/control.go:38-55` (`lockControlledRun`) | `slot(EX, conv)` → `L5: group(EX)→budget(EX)→request(EX)`（按动作）→ `run(EX, run)`；`sweepRun` 在 `waiting_client` 先取 `L3(EX, proj)`（`control.go:412-419`） | **不持 L1**；`closeRunInTx` 更新 `run` 后再更新 pending `consumer`（`execute.go:1145-1160`） |
| `llmgateway/dispatch.go:245-305` (首次 Chat 派发) | `session.admit(tx)`: `L1(EX)` → `L2(SH)` → `run(EX)` → `skill_ver(EX)` → `consent(SH)` → `content`；随后网关：`request(EX)` → `reservation(EX)` → `attempt(INS)`（**无月桶锁**） | `coordinate.go:305-345`；与无 L1 的控制器在同 `run` 上交叉（`F-04`） |
| `llmgateway/dispatch.go:324-345` + `admission.go:441-462` (重新派发) | `session.admit(tx)`（同上）→ 网关：`group(EX)` → `budget(EX, period, currency)` → `request(EX)` → `reservation(EX)` → `attempt(INS)` | 仅重试派发路径涉及 `group/budget` |
| `llmgateway/service.go:548-586` (`ConsumeInTx`) | `request(EX)` → `consumer(EX)` → 回调（`planInTx` / `consumeCompactionInTx`）→ **`L1(EX)`** | 仅 `consumer.state='pending'` 进入回调（`F-03`） |
| `llmgateway/recovery.go:79-105` (网关恢复) | `request(EX)` → `attempt(EX/UPD)` → `reservation(EX/UPD)` | 纯网关恢复，不持 L1 |
| `llmgateway/generation_dispatch.go:213-249` (生成派发) | 按 §24.4：`Prelock(L1)` → 供应商/部署门 → `group/budget` → `route/task/output` | §24.4 已将 L1 置顶 |
| `creativescene/jobs.go:476-489` (`Claim`) | `L1(EX, acct)` → `L2(SH)` → `scene_job(EX, job)` →（触发器标 `tool_tasks`） | `RequireCreativeCapability("creative_read")` |
| `creativeagent/tool_task_finisher.go:204-248` (`finishToolTask`) | 无锁读 `canvas_id` → **`L3(EX, proj)`** →（前台且运行中）`admitRun` → **`L1(EX, acct)`** → `run(EX)` → `task(EX)` / `step(EX)` | **逆序 `L3 -> L1`（`F-01`）**；后台走 `lockToolTaskRunInTx` 不进 `admitRun` |
| `creativeagent/tool_task_wake.go:190-215, 354-411` (`wakeToolTask`) | **`L3(EX, proj)`** → **`slot(EX, conv)`** →（前序 `skip` 写 `tool_tasks`）→ savepoint 内 `openWakeRunInTx` → **`L1(EX, acct)`** | **逆序 `L3/L4 -> L1`（`F-02`）**；savepoint 不释放外层锁 |
| `creativeagent/title.go:123-134` (`abandonTitleInTx`) | **`L5: budget(EX) → request(EX)`**（`ReleaseUnusedGroupInTx`）→ **`group(EX)`**（`LockCallerGroupInTx`） | **逆序 `budget -> group`（`F-11`）** |

---

## 3. 全仓审计缺陷清单（15 项）

### 定级准则

本报告按三项硬标准划分优先级：**① 是否对应已观测故障或源码已证的闭环死锁；② 是否会导致已付费/已写入结果丢失或不可逆错误终态；③ 失败后能否自动恢复。** 单凭“未取 L1”或“未写重试循环”**不**定为 P0。

- **P0（7 项）**：`F-01`、`F-02`、`F-03`、`F-04`、`F-05`、`F-11`、`F-12`
- **P1（5 项）**：`F-06`、`F-07`、`F-08`、`F-13`、`F-14`
- **P2（3 项）**：`F-09`、`F-10`、`F-15`

---

### P0 缺陷（已证死锁环、致命中断、错误终态或结果丢失风险）

#### F-01 `[源码已证]`：`finishToolTask` 存在 `L3 creative_projects -> L1 LockCreativeWrite` 硬死锁环
- **位置**：`creativeagent/tool_task_finisher.go:204-248, 296-317, 327-332`、`creativeagent/scene_waiter.go:109-129`、`creativeagent/runs.go:351`（引入自提交 `6e51e0eb`）。
- **锁环成立条件**：`finishToolTask` 无锁读 `canvas_id` 后于第 213 行锁项目（`L3`），前台、已注册、仍运行的分支于第 234 行调用 `admitRun`，后者调用 `RequireCreativeCapability` 取 `L1`。反方向上，`CreateRun`（经 `Executor.Run` 持 `L1` 后在第 351 行锁项目）、`ArchiveProject` 等持 `L1 -> L3`。**同账号、同 `project_id`** 即构成确定性两方硬环（后台分支走 `lockToolTaskRunInTx`，不经过该前台能力检查）。
- **修复方案与边界**：
  1. 在无锁读取定位 `canvas_id` 成功之后、首次 `lockTaskProject` 之前获取**裸 `tx.LockCreativeWrite(ctx)`**。
  2. **禁止**将前置锁替换为 `RequireCreativeCapability(ctx, "creative_read")`——否则会改变账号停用或失去运行资格时仍允许结算既有任务的语义。
  3. 保留获取项目锁后对 `mode`、`state`、项目归档与 `detach` 的复读；事务外执行的 `Abort`、压缩 `Conclude` 与递归收尾不纳入该写屏障。

#### F-02 `[源码已证]`：`wakeToolTask` 存在 `L3 creative_projects -> L4 slot -> L1 LockCreativeWrite` 硬死锁环
- **位置**：`creativeagent/tool_task_wake.go:190-215, 267-309, 354-355, 397-411`。
- **锁环成立条件**：`wakeToolTask` 先锁项目（`L3`）与会话 slot（`L4`），前面分支的 `skip` 还可能已更新部分 `creative_agent_tool_tasks` 行；当选出合格通知并进入 `openWakeRunInTx` 时，在 savepoint 内调用 `RequireCreativeCapability` 申请 `L1`。PostgreSQL savepoint **不会释放**进入前已持有的 `L3`、`L4` 与行锁，与 `CreateRun` / `ArchiveProject`（`L1 -> L3 -> L4`）在**同账号、同项目**上构成硬环。
- **修复方案与边界**：
  1. 在首次 `due` 预查命中之后、首次 `lockTaskProject` 之前获取**裸 `tx.LockCreativeWrite(ctx)`**。
  2. **不要**把能力检查一并提到事务入口——否则原本应在确定性拒绝后写入 `skipUnavailable` 的通知会反复报错。
  3. 保留锁后 `due` 复核、会话忙时延期与 `skip` 语义。

#### F-03 `[源码已证]`：`llmgateway.ConsumeInTx` 持 `L5` 后由回调反取 `L1`
- **位置**：`platform/llmgateway/service.go:548-586`、`platform/llmgateway/coordinate.go:252-267, 316-338, 419-430`、`platform/llmgateway/chat_retry.go:127, 147`、`platform/llmgateway/stages.go:90-102`、`creativeagent/runtime.go:289-300`、`creativeagent/execution.go:137-166`、`creativeagent/compaction.go:829-838`。
- **锁环成立条件**：`ConsumeInTx` 先锁已成功的 `llm_requests` 与 `llm_result_consumers`（`L5`），仅在 `consumer.state='pending'` 分支调用 `save`；主运行的 `planInTx` 与压缩的 `consumeCompactionInTx` 在回调内申请 `L1`。反方向，持 `L1` 的控制/清理路径锁定该组已绑定的同一 `request`（`caller_group.go:55-71`）。**命中同一 `request_id`** 即构成闭环（已消费重放跳过回调；重复 `claimRun` 见非 `queued` 提前返回，均不计入碰撞方）。
- **修复方案与边界**：
  1. 参照生成链路 §24.4，在 `deliver` 建立的**同一物理事务内、`ConsumeInTx` 之前**提供调用方注入的 `Prelock`（网关层不感知创作账号锁，由主运行与压缩绑定各自传入裸 `LockCreativeWrite`）。
  2. **禁止**直接复用完整的 `Admit` 作为预锁——`Admit` 还会标记输入与通知已交付，且消费端对同意撤销具有「保留已付费计费结果、禁止发布内容」的专属语义。
  3. 明确区分 `Service.admit`（预留/准备事务）与派发事务内的 `session.admit(tx)`；路由重放也汇入 `deliver`；`ConsumeCallInTx` 接受外部已开启的事务，须在文档与签名注释中单独声明“调用方须先持外层屏障”的前置条件。

#### F-04 `[源码已证]`：LLM 派发事务与无 L1 运行控制器在同 `run_id` 上存在双边交叉
- **位置**：`platform/llmgateway/dispatch.go:245-281, 324-349, 384-409`、`platform/llmgateway/coordinate.go:305-345`、`creativeagent/control.go:38-55, 310-320, 373, 412-419, 450-457`、`creativeagent/execute.go:133, 685-710, 1145-1160`、`platform/llmgateway/caller_group.go:115-117`。
- **已证双边逆序（修正原报告错误）**：
  1. **同 `run_id` 双向边**：派发事务（`beginDispatch` / `redispatch`）先执行 `session.admit(tx)` 持 `L1 -> run(EX)`，随后才在网关锁 `request(EX)`（重新派发另锁 `group -> budget -> request`；**首次派发不锁月桶**）；无 L1 的运行控制器（如并发取消/状态迁移命中同 `run`）经 `lockControlledRun` 先锁 `L5`（`group/budget/request`）再锁同一 `run(EX)`。
  2. **`closeRunInTx` 与消费方反向边**：`execute.go:1145-1160` 在更新 `creative_agent_runs` **之后**调用 `AbandonCallerGroupResultsInTx` 更新 pending `llm_result_consumers`，与消费方先锁 `consumer` 再进 `run` 的顺序相反。
  - **撤回的无效推导**：原报告“跨运行 A 持 R1 等月桶、B 持月桶锁 R2”**不构成闭环**（R2 未被 A 持有，缺少回到 A 的边）；且 `completeAttempt` 通常在执行退出后调用、`sweepRun` 有候选状态过滤，画环必须满足同有效 `run`/可达并发条件。
- **修复方案**：
  - **短期验证与止血**：先在真实 PG 并发测试中验证同 `run` 的双向边；对确实独立开事务的控制入口按需先取裸 `L1` 作为同账号临时串行措施（清楚其不覆盖纯网关维护与跨账号资源），并调整 `closeRunInTx` 与消费方的相对顺序。
  - **长期方案**：由网关按首次派发、重新派发各自的资源集合先完成必要预锁，在同一事务内复核 `run`、`epoch`、同意与期限，再提交 `permit`；不得把最终许可校验移出事务，也不得将持锁延续到供应商网络调用；重构须保留 `sweepRun` 对预读状态改变的“下一轮再取项目锁”保护（`control.go:450-457`）。

#### F-05 `[实测直接错误]` + `[源码已证]`：提交结果分类缺失、闭包状态污染与关键写库无重试
- **前置基础设施门槛（实施任何重试前必须先修）**：
  1. **拆分 `ErrCommitOutcomeUnknown` 与服务器明确拒绝**：`platform/store/scope_tx.go:167-169` 把所有 `tx.Commit` 错误统一包装为 `fmt.Errorf("commit scoped tx: %w: %w", ErrCommitOutcomeUnknown, err)`，而 `store.IsSerializationFailure`（`scope.go:586-589`）只检查底层 `PgError.Code`，导致一个 `Commit` 错可同时命中两者（现有 `finishRun` `execute.go:1067-1073` 也未先排除 `ErrCommitOutcomeUnknown`）。**必须先在 `store` 层区分「服务器明确返回回滚/拒绝提交」与「提交确认丢失（网络中断）」**；任何重试循环都须优先判 `ErrCommitOutcomeUnknown` 并走回执/业务查证，绝不盲目重放。
  2. **严禁对通用事务回调或 `Executor.Run` 套透明重试**（已证反例）：
     - `creativeagent/execute.go:821-888`（`prepareModelStep`）：`stepID` 在闭包外捕获、第 866 行先赋新 ID 再插行，若事务回滚后重放闭包，第 847 行会把不存在的 `stepID` 误当已持久化步骤；且第 824 行把前驱步骤查询的任何数据库错误直接替换为 `errCheckpointJournal`，吞掉了原始 `SQLSTATE`。须先修错误传播、将每次尝试状态局部化，再评估局部重试。
     - `creativeagent/checkpoint.go:220-226, 279-280`（`Get`）：在事务内直接改写 `registryDigest` 与 `legacyToolSchemas`。
     - `platform/creativeops/executor.go:48-88`：`Validate`、`Guard`、`Apply` 均可捕获并改写进程内存状态，数据库回滚不会撤销 Go 内存变更；只对已证明纯数据库可重放的入口开放有界重试原语。

- **各关键路径精确重试与恢复矩阵（撤回原报告“全仓零重试”断言）**：

| 路径（源码） | 现状与实际后果 | 正确修复边界 |
|---|---|---|
| `creativeagent/checkpoint.go:299-365` (`runCheckpoint.Set`) **P0** | 无重试；本次事故直接遇 `40P01` 终止整次运行。 | 仅重放纯 DB 写事务（确认回滚的 `40P01`/`40001`），保留 revision CAS、当前 epoch 与每次重新准入；仅在提交确认后更新内存 `revision`。 |
| `creativemedia/worker.go:317-339, 400-418` (`publish`) **P0** | `default` 分支把确认回滚的瞬态 DB 错直接转入 `s.fail(..., "publish_failed")`，将合法上传**永久判死**，写完失败终态甚至返回 `nil`。 | 对确认回滚的瞬态 DB 错，仅重试携带**同一 `operation/blob/version/epoch`** 的数据库发布；遇到 `ErrCommitOutcomeUnknown` 须查回执/对象状态，绝不判 `publish_failed`。 |
| `creativemedia/worker.go:86-108, 146-218, 275-311` (`workInit`/`workComplete`/`workVerify`) **P0/P1** | 三者均存在“外部对象存储已有副作用 -> DB 确认失败”窗口：`CompleteMultipart` 成功后若 `withEpoch` 失败，重走 `ListParts` 可能失败；`workInit` 落 `initializing` 后未记 `multipart_id`，下次 `claim("created","none")` 命不中会空返直至过期清扫；`verify` 在 `promoting` 且租约仍活时因 phase 不匹配直接结束投递，**只有过期后再次进入对应 claim 才会写 `promote_interrupted`**。 | `CompleteMultipart` 后确认失败须核对实际对象版本，不可无条件重走 `ListParts`；`withEpoch` 确认回滚可对纯 DB 写做有界重试；`init`/`promoting` 明确恢复与过期条件，不把条件结果写成必然。 |
| `creativemedia/generation.go:437-530` (媒体探测) | 领取事务即扣 `attempts`；活租约已 `jobs.Defer` 延期。 | 收尾 DB 写若重试不得再次进入领取扣减尝试次数。 |
| `creativegeneration/service.go:255-325` (生成执行) | `stepErr` 在最终事务成功时会记失败次数并**同时清租约**；仅启动事务或最终事务自身失败才可能留租约到过期。 | 区分两类后果，仅对启动/最终纯 DB 事务处理确认回滚重试，不得合并描述。 |
| `creativecanvas/execution.go:383-461` (画布执行) | 活租约已延期，`Step` 有独立期限；失败分支调 `fail`，成功观察写检查点失败直接返回。 | 保持外部 `Step` 不重放，仅审视检查点/结果确认事务的回滚与未知提交恢复。 |
| 已有重试/容错路径（核实保留） | `creativeagent/execute.go:335-354`（续租重试）、`creativeagent/execute.go:1067-1073`（`finishRun` 重试，需补先判 unknown）、`creativeimageedit/agent.go:233-288`（版本冲突重试 + 候选读回，并非遇错必落 `AgentUnconfirmed`）、`creativeagent/runtime.go:649-652`（工具标 `retryable`）。 | 保留既有机制；仅修正 `finishRun` 对 `ErrCommitOutcomeUnknown` 的优先判定。 |

#### F-11 `[新增｜源码已证]`：标题收尾 `abandonTitleInTx` 存在独立 `budget -> group` 死锁逆序
- **位置**：`creativeagent/title.go:99-134`、`platform/llmgateway/admission.go:441-462, 602-620`、`platform/llmgateway/caller_group.go:16-28, 55-70`。
- **问题机制**：`abandonTitleInTx` 先调用 `ReleaseUnusedGroupInTx`（对适用预留按月桶加锁，并可能锁 `llm_requests`），之后才调用 `LockCallerGroupInTx` 锁 `llm_call_groups`。反方向上，同一标题组重新派发按 `group -> 同一月桶 -> request` 加锁。当同一标题组存在相应预留且清理与重新派发重叠时构成独立闭环，**修主 Agent 的 `F-03` 覆盖不到该路径**。此外 `workTitle`（`L110-116`）在释放失败时只打 `Error` 日志并返回 `nil`，导致泄漏静默结束。
- **修复方案**：在 `abandonTitleInTx` 中先稳定锁定 `caller_group` 及其账本（保留标题组不存在时的 `ErrNotFound` 空操作），再依次取消、释放预留与放弃 consumer。

#### F-12 `[新增｜源码已证]`：供应商已成功但网关未持久化结果的恢复窗口
- **位置**：`platform/llmgateway/dispatch.go:384-412, 483-521`、`platform/llmgateway/generation_dispatch.go:54-77, 94-111`。
- **问题机制**：`provider.Invoke` 在事务外返回成功后，`finishSuccess` 拆分了两笔独立事务：第一笔（`L483-509`）持久化已付费结果并释放 permit，第二笔（`L511-519`）按 usage 结算（失败仅记日志返回 `nil`，因结果已可读）。若第一笔持久化事务遇到确认回滚的 `40P01`/`40001`，当前直接向上报错，调用方一旦重放整个 `Execute/Call`，将牵涉许可、账单与已发外部请求的风险——而此时进程手里仍握有同一 permit 与完整结果。
- **修复方案**：对 `finishSuccess` 第一笔（及生成适配器等价的观察持久化事务）在**确认数据库回滚**且上下文仍有效时，仅就地重试结果持久化事务（严格排除 `ErrCommitOutcomeUnknown`），绝不重放外部 `Invoke`；保持第二笔结算事务独立不回滚已付费结果。

---

### P1 缺陷（竞争放大器、竞态正确性、队列空转与租约语义错位）

#### F-06 `[源码已证]`：`creative_scene_jobs_tool_task` 触发器在 `queued -> claimed` 无谓唤醒收尾器
- **位置**：`platform/store/migrations/0085_creative_agent_tool_tasks.up.sql:71-90`、worktree `0088_creative_scene_solve_pose_job.up.sql:9`、`platform/store/migrations/0075_creative_scene_jobs.up.sql:41-45`、`creativeagent/tool_tasks.go:52-64, 243-255, 405`、`creativeagent/scene_tools.go:633-642`、`creativeagent/scene_waiter.go:187-200`、`creativescene/jobs_sweep.go:40-57, 145-182`。
- **定性与作用**：属于**减压优化，不能替代 `F-01`**。浏览器 `Claim` 将 job 由 `queued` 改为 `claimed` 时即触发唤醒，但 `sceneTaskSource.settle` 对非终态只返回已有 deadline，不做有效推进；真正处理失租与超时的是周期 `SweepJobs`。
- **迁移与状态转换核对矩阵（新增新迁移修改触发器，兼容 `0088` `pose_character` 并保留 `0075` 编辑器重排通知）**：

| 场景 / 状态转换 | 预期触发器行为 | 验收与边界要点 |
|---|---|---|
| `queued -> claimed`（前台新 task，`next_check_at IS NULL`） | 不更新 `next_check_at`，不发 `NOTIFY` | `next_check_at` 保持相对原值 `NULL` |
| `queued -> claimed`（后台或已 detach task，原有非空 due） | 不改写原有 `next_check_at`，不发 `NOTIFY` | 原有非空 due 保持不变，不可断言必为 `NULL` |
| `claimed/queued -> succeeded / failed / cancelled / expired`（匹配 `running` task） | 置位 `next_check_at` 并向指定频道发 `NOTIFY` | 覆盖正常完成、取消、超时三类终态 |
| Job 进终态但对应 task 已终态（如前台 `Settle` 同事务已结束 task） | 更新 0 行，不发 `NOTIFY` | 合法无通知场景；测试须允许已终态无通知 |
| Job 先终态后挂起 / 源运行已失效 / 事务回滚 | 回滚不发 `NOTIFY`；先完成后挂起走既有补扫/创建检查 | 需分别覆盖并发回滚与断线补扫，并验证 `up`/`down` 迁移 |

> 说明：生成的 `apply_state` 与压缩候选采用属于独立状态机，不混入 scene 触发器规则。

#### F-07 `[源码已证]`：`RequireCreativeCapability(ctx, "creative_read")` 导致读路径争抢排他写锁（25 处全量核查矩阵）
- **精确盘点**：全仓非测试 Go 代码中精确 `RequireCreativeCapability(ctx, "creative_read")` 共 **25 处**（`backend/internal/creative*` 23 处 + `platform/creativeops/executor.go` 2 处），其中 **15 处为读入口、10 处为写/领取/同步入口**，**严禁一刀切替换**。

| 分类 | 具体调用点（全部 25 处） | 处理策略与必须保留的不变量 |
|---|---|---|
| **A. 单事务纯展示读（6 处）** | `creativeagent/runs.go:964` (`ReadRun`)；`creativeagent/run_read.go:26` (`ListRuns`)、`58` (`ReadSteps`)；`creativeagent/conversations.go:653` (`ListConversations`)、`713` (`ListMessages`)；`creativeagent/consents.go:152` (`ReadAccountConsent`) | 迁至 `scope.WithReadSnapshot` + `tx.RequireCreativeRead(ctx)`（同一主库短 `REPEATABLE READ, READ ONLY` 快照，效仿 `creativeagent/runs.go:942` `RequireRun`）。前一笔写提交后新建快照仍保 read-your-writes，并发中可读旧快照；授权、对象存在性与分页水位须在**同一快照**内完成。 |
| **B. 授权与查询分离（3 处）** | `creativeagent/catalog.go:99` (`Catalog`)、`129` (`ListSkills`)、`166` (`SkillVersion`) | 当前授权与目录/版本查询分属不同事务，**单换授权闭包无法形成一致快照**；应合并为同一只读快照或明示两段边界，确保账号停用后不泄露配置。 |
| **C. 内部含行锁或特殊语义的读入口（6 处）** | `creativecanvas/events.go:15` (`CheckReadAccess`，内部调 `lockCanvas` 锁项目+画布)；`creativescene/jobs.go:574` (`ListActive`，须校验文档为场景类型)；`creativecanvas/execution.go:284` (`GetNodeExecution`，与 `NodeExecutionInTx` 共用 `readExecution` 的 `FOR UPDATE`)；`creativecontent/content.go:646` (`Read`)；`creativecanvas/document_fixture.go:61` (`ReadDocument`)；`creativemedia/agent.go:44` (`AgentImage`) | 逐一拆分：`CheckReadAccess` 改快照读并保留画布存在、归档可读与 SSE 重鉴权（`realtime/realtime.go:138, 252`）；`ListActive` 保留场景类型校验；`GetNodeExecution` 拆出观察用非锁读法，**保留** `NodeExecutionInTx` 的 `FOR UPDATE`；`creativecontent.Read` 对齐 `ReadInSnapshot` 并保留用途、活引用与 `ErrMissingRoot -> ErrNotFound`；`AgentImage` 仅元数据查询可走快照，**后续真正打开对象仍须重新授权、固定版本并登记 pin**。 |
| **D. 非纯读 / 强同步入口（10 处，禁止改只读快照）** | `creativescene/jobs.go:486` (`Claim`)、`523` (`Lease`)；`creativemedia/generation.go:201` (`ScheduleFactsProbe`)、`411` (`claimFactsProbe`)、`517` (`completeFactsProbe`)、`563` (`retryFactsProbe`)、`598` (`finishFactsProbe`)；`creativemedia/worker.go:485` (`workAbort`)；`platform/creativeops/executor.go:41` (`Executor.Run`)、`165` (`lookupReceiptInTx`) | 全部保留写/同步事务语义；特别注意 `Executor.LookupLocked` 承诺等待在途操作，改为无锁快照会让“未找到回执”过早出现。 |

#### F-08 `[源码已证]`：媒体与生成屏障问题拆分（防死锁 / 防 GC 竞态 / 补行数检查）
原报告把 4 类不同性质的问题混成“L1 绕行”，现按真实成因拆为四项独立结论：

1. **`PrepareWebImage` 回调约定（防潜在逆序）**：`creativemedia/web_image_import.go:22-25, 179-193, 268-284` 两处先调外部回调再取裸 L1（当前运行守卫自身先取 L1，故构成接口层留下的逆序隐患）。可将裸 `LockCreativeWrite` 前移至回调之前，但**必须保留下载前与下载后两次运行、租约与同意复核**。
2. **`OpenEditSource` 过度排他锁（降争用）**：`creativemedia/edit_output.go:23-51` 对只读打开使用排他 `RequireUsable`；可改为共享内容校验（编辑候选本身为修订保留根，真正 `OpenVersion` 在事务外）。若补充 `RequireCreativeMediaRead`，须明确它引入的 active 账号前提——即账号停用后已受理编辑候选的收尾策略。
3. **`referenceOpener.pin` 竞态与签名过期偏差（真实正确性缺陷）**：`creativemedia/generation_reference.go:123-148, 161-189` 普通读 `creative_blobs` 的 `state='ready'` 后插入 `creative_blob_read_pins`，而 GC（`creativemedia/gc.go:236-251`）锁 blob 后检查无 pin 即置 `deleting`——两句交错会给进入删除流程的 blob 登记 pin。此外，`pin` 先用数据库时钟建 10 分钟 pin，随后做对象 `StatVersion`，最后以新的应用时钟签 10 分钟 URL，导致签名有效期晚于 pin 过期。**修复**：复用媒体读的共享屏障（参考 `creativemedia/read.go:240-257`），在同一事务保护生成用途、blob `ready/version` 与插 pin，并以同一绝对到期时间签署 URL。
4. **撤回对单行 CAS 统一补账号级 L1 的建议**：`creativemedia/generation_import.go:110-116, 233-242, 258-265`、`creativemedia/edit_output.go:147-156`、`creativegeneration/service.go:202-245` 均带 `id + epoch + state` 条件或先锁自身行、且不反取 L1；强加账号排他锁会把一个项目的慢事务传导到同账号其他项目。此处真正缺失的是 `generation_import.go:241` 更新 `creative_blobs` 时未检查受影响行数（零行仍返成功）以及对应交错测试。

#### F-13 `[新增｜源码已证]`：自动唤醒扫描器坏任务空转与后续账号饥饿
- **位置**：`creativeagent/tool_task_finisher.go:20-26, 119-148, 167-195`、`creativeagent/tool_task_wake.go:162-181`、`creativeagent/tool_tasks.go:252-255`、`platform/store/tool_tasks.go:24-40`。
- **问题机制**：`FinishDueToolTasks` 失败时会调 `deferToolTask` 推后重试，但 `WakeDueToolTasks` 失败仅收集错误、**不推后 `wake_after`**，却仍返回 `len(refs)`。一旦满一页（50 条）坏任务，外层 `for` 循环（`tool_task_finisher.go:132-142`）会无间歇死循环重扫同一页并饿死后续账号；即便不足一页，已过期的最小 `wake_after` 也会使 `timer.Reset` 落到 `50ms` 紧轮询。另当非终态 scene job 的 `RecheckAt` 已过期而 `SweepJobs` 尚未提交终态时，同样触发空转。
- **修复方案**：为 `wakeToolTask` 失败项设置有界退避，满页续扫条件依据**实际推进数**而非本页扫描数（区分“看过多少”与“推进了多少”）。

#### F-14 `[新增｜源码已证]`：两套租约语义混用、锁前取时偏差与活租约消耗 River 重试配额
- **位置**：`creativemedia/worker.go:98-107, 118-130`、`platform/store/creative_jobs.go:125, 186-191`、`creativegeneration/service.go:235-248, 255-261`、`creativemedia/generation.go:442-446, 503-505`、`creativeagent/execute.go:689-710`。
- **三处关联缺陷**：
  1. **租约语义差异不可混改**：媒体 `withEpoch` 只核对 `epoch/state/phase`（未要求 `now < lease`），生成 `checkEpoch` 同时要求 `now < lease`。给前者盲目加时间校验会误丢尚未被接管的已完成对象；给后者重试沿用旧时间则会放过失效执行者。
  2. **锁前取时偏差**：`admitRunConsentRevisionInTx`（`execute.go:689-710`）先调 `tx.CreativeNow(ctx)`，再 `QueryRowForUpdate` 等待 `creative_agent_runs` 行锁，之后用锁前旧时间校验 `lease_until` / `deadline`；高争用下锁等足够长会使用过时时钟。应在关键行锁取得后再取时。
  3. **上传活租约烧毁队列重试次数**：`creativemedia/worker.go:101-103` 领取时若另一 worker 仍持活租约，直接返回 `ErrEpoch`；River 队列默认最多 5 次尝试，仅 `DeferredError` 会转为 snooze。频繁重投会在租约释放前耗尽尝试次数（对比探测与生成均已使用 `jobs.Defer`）。应区分「领取时暂时忙（snooze）」与「收尾时 epoch 已被替换（拒绝覆盖）」。

---

### P2 缺陷（L1 内部偏序债、观测与事务内日志副作用）

#### F-09 `[源码已证｜修正后保留 3 项]`：受账号级 L1 掩护的内部跨表偏序差异
当前因双方均持同账号 L1 排他锁而不会直接互锁，但若未来缩窄 L1 粒度至项目/会话级，以下 **3 组已证偏序差异**会暴露，须按具体入口分别治理：

1. **生成路径 `Gateway -> project` vs `binding -> project/canvas`**：受理/交接/条件发布遵循 §24.4 的 `Gateway -> project`（`creativegeneration/service.go:118-145, 402-415, 455-466`、`creativecanvas/generation.go:276-281`），而 `Work:266-274` 顺序为 `L1 -> binding -> project/canvas`（无网关行锁），`publishExecution`（`creativecanvas/publish.go:41-54`）的网关预锁为可选回调。
2. **`creative_library_settings <-> creative_projects`**：节点目标媒体发布（`creativemedia/worker.go:321-325, 436-457` -> `creativecanvas/media_ports.go:108-114`）先锁库设置再入项目；图命令（`creativecanvas/graph_commands.go:90, 512, 650` -> `creativelibrary/service.go:349-356`）先锁项目/画布再锁库设置（仅同账号、同库设置行、同项目且节点目标时构成双向边）。
3. **独立导出 `content -> project`**：`creativescene/exports.go:189-206, 318` 经 `loadInTx` 调用 `creativecontent.RequireUsable`（锁内容）后再锁项目；经前台 job 完成时通常已由 `scene_waiter` 先锁项目，后续为重入。

> **已核查撤回的原报告两项**：
> - 原 ④（图片压缩采用）：生产 guard（`creativeagent/image_tools.go:133-164`）首先调用 `lockTaskProject`，`applyInTx` 再锁目标项目属于重入；仅保留“开放自定义 `CompressAdmit` Guard 接口需约定锁序”的设计提示。
> - 原 ⑤（`scene_jobs <-> documents`）：重试烘焙（`creativescene/jobs_complete.go:539-559`）锁的是**旧失败 job**，创建流程（`creativescene/jobs.go:389-415`）先锁文档、无锁查旧 job 命中则返回、否则插入**新 ID**，不存在双方争同一旧 job 的第二条边。

#### F-10 `[源码已证｜修正 GC 与测试现状]`：诊断观测不足与部分清扫循环首错中断
- **观测**：保持现有对外/前端错误码契约不变，优先在服务端结构化日志（`execute.go:1017-1019` 等）补齐内部 `failure_stage`、`sqlstate` 与数据库关联字段，暂不修改 `creative_agent_runs` 主表结构（留待后续查询留存需求定夺）。
- **清扫循环单错隔离（修正清单）**：
  - **确有首错中断**：`creativeagent/control.go:391-395`（`SweepRuns`，原报告漏列）、`creativelibrary/trash_expiry.go:84-103`（`SchedulePage`）、`creativegeneration/recovery.go:23-51`（`SweepDue`）。
  - **无需重复改造**：媒体 GC 的 `CollectGarbage` / `collectAllAccounts`（`creativemedia/gc.go:314-328, 386-409`）**已具备**单账号与单 blob 失败隔离并继续推进游标。
- **既有测试覆盖现状**：仓库**已存在**真实 PG 同步屏障死锁回归（`creativeagent/runs_finish_test.go:59-93`）以及 `40001` 注入、已付费结果恢复与旧 consumer 接管测试（`creativeagent/checkpoint_test.go:151, 245, 488`）；当前缺口是**针对本次具体锁环与恢复窗口的专项用例**，而非从零建设测试基础设施。

#### F-15 `[新增｜源码已证]`：场景任务事务回调内同步输出状态变更日志
- **位置**：`creativescene/jobs.go:324-354, 404-409, 489-496, 681-691`。
- **问题**：在 `CreateJob`、`Claim`、完成等数据库事务回调内同步执行 `logTransition`；事务回滚不会撤销已写日志（导致排障时不可将终端状态日志直接等同于提交时刻），且慢日志 I/O 会直接拉长行锁与 L1 持有时间。
- **修复建议**：记录待输出过渡态，待事务提交成功后再发射日志。

---

## 4. 架构立场与重拆后的三切片开发路线

### 4.1 对账号级 L1 的工程判断与明确否决项

- **保留并约束账号级 L1**：账号级 `LockCreativeWrite` 对撤销、GC、跨表发布、幂等回执与项目归档具有明确的业务同步价值，**不建议在本次止血中贸然拆除**；但它只应覆盖确实需要账号级一致性的边界，不应无限扩张。
- **明确否决以下“重锤补丁”（禁止在实施时引入）**：
  1. **不**给 `generation_import`、`PublishEditBlobs`、`creativegeneration.claim` 等单行 CAS 统一补账号级 L1（会放大同账号跨项目阻塞，掩盖跨账号 Skill 锁与网关月桶的独立锁序）；
  2. **不**给 `creativeops.Executor.Run` 或任意带外部闭包状态的事务回调加透明重试；
  3. **不**给媒体 GC 重复做已有的账号错误隔离；
  4. **不**修改前端通用错误文案或急于扩充运行主表字段（先用服务端结构化日志止血）。

### 4.2 重拆后的三切片开发计划（可独立交付与验收）

| 切片 | 目标与包含项 | 可独立验收的交付条件 |
|---|---|---|
| **Slice 1：消除已证逆序 + 保住检查点 + 最小观测** | ① 同修 `F-01`（`finishToolTask` 前置裸 L1）与 `F-02`（`wakeToolTask` 前置裸 L1）；② 修 `F-03`（`deliver` 同事务 `ConsumeInTx` 前注入外层屏障，声明 `ConsumeCallInTx` 前置条件）；③ 在 `store` 层先拆清 `ErrCommitOutcomeUnknown` 与服务器明确拒绝提交，再为 `runCheckpoint.Set` 加仅重放纯 DB 写的有界重试（并修 `finishRun` 优先排除 unknown、`execute.go:689-710` 锁后取时）；④ 提前落地 `F-10` 最小服务端 `failure_stage/sqlstate` 结构化日志；⑤ 对 `F-04` 先在真实 PG 验明同 `run` 双向环及 `closeRunInTx` 顺序，再决定独立控制入口的临时 L1 范围。 | 并发回归测试分别断言：任务只结算一次、旧 epoch 不可覆盖、新检查点 `revision` 只增一次且内存不漂移、已付费网关结果不重新派发、明确回滚可重试而 `ErrCommitOutcomeUnknown` 绝不盲目重放。 |
| **Slice 2：媒体、标题与账本恢复加固** | ① 修 `F-05` 媒体段：`publish` 确认回滚不落 `publish_failed`、`CompleteMultipart` 后确认失败核对对象版本恢复、`prepareModelStep` 闭包局部化与原始 `SQLSTATE` 保留；② 修 `F-11` 标题 `abandonTitleInTx` `budget -> group` 逆序与静默吞错；③ 修 `F-12` 网关 `finishSuccess` 第一笔结果持久化确认回滚就地重试；④ 修 `F-14` 媒体活租约改 `jobs.Defer`（snooze）；⑤ 修 `F-08`：`PrepareWebImage` 裸 L1 前移、`OpenEditSource` 共享校验（明确停用账号策略）、`referenceOpener.pin` 共享屏障防 GC 竞态与统一到期时间、`generation_import` 补零行检查；⑥ 通用重试原语仅对已证明纯 DB 可重放事务开放。 | 分别覆盖“已知回滚、提交未知、回执已存在、旧持有者迟到（过期未换 epoch vs 已换持有者）”四类场景，断言对象版本、配额、网关账本与最终业务状态完全一致。 |
| **Slice 3：降无效争用与队列空转** | ① 修 `F-06`：新迁移收窄 scene 触发器至终态（兼容 `0088` `pose_character`、保留 `0075` 重排通知）；② 修 `F-13`：`wakeToolTask` 坏任务退避与满页续扫改按推进数；③ 修 `F-07`：按 `F-07` 矩阵逐调用方迁移 A/B/C 类读入口（合并 `Catalog`/`ListSkills`/`SkillVersion` 快照，拆离 `CheckReadAccess`/`GetNodeExecution` 行锁，不动 D 类 10 处）；④ 修 `F-10` 清扫循环（`SweepRuns`/`TrashExpiry`/`SweepDue`）与 `F-15` 场景日志移至提交后；⑤ 观测 L1 等待分布与队列实际推进量后再评估是否缩窄屏障（及是否需要推进 `F-09`）。 | 触发器覆盖前台/后台/detach/取消/超时/先完成后挂起/已终态/回滚全矩阵；读快照验证写后新读、并发旧快照、停用账号拒访、跨账号不可见与 SSE 重鉴权；坏页不空转、不饿死后续账号。 |

---

## 5. 回归验证与门禁设计

遵循 `AGENTS.md`「验证范式」，所有并发锁环与事务恢复必须基于真实 PostgreSQL 容器（`storetest.NewURL(t)`），直接复用仓库既有的同步屏障模式（`creativeagent/runs_finish_test.go:59-93` 的 `pg_advisory_lock` + 触发器屏障，及 `llmgateway/generation_admission_test.go:946` 的等待观测）：

1. **双事务确定性锁序验证（核心业务门禁）**：
   - 验证**相同资源身份、实际等待方向与最终业务状态**，覆盖：`F-01`（`finishToolTask` vs `CreateRun`/`ArchiveProject`，同账号同项目）、`F-02`（`wakeToolTask` vs `CreateRun`）、`F-03`（`ConsumeInTx` vs 持 L1 取消/清理同 `request_id`）、`F-04`（同 `run_id` 派发 vs 控制器、以及 `closeRunInTx` vs 消费方）、`F-11`（标题 `abandonTitleInTx` vs 同组重派）。
   - 三事务软边（`T_B` 持 L1 等 `R` + `T_C` 首句等 L1 + `T_A` 持 `R` 等 L1）可单独作为机制实验，**不**将“某个指定进程必被判为牺牲者”作为硬性业务门禁；隔离测试库的 `pg_stat_database.deadlocks` 增量仅作辅助观测。
2. **回滚与提交未知分类验证**：
   - 通过触发器注入明确回滚的 `40001` 验证重试分支（`runCheckpoint.Set`、`publish`、`finishSuccess` 第一笔、以及 `prepareModelStep` 回滚后不走错分支）——同时牢记注入 `40001` 只证明重试分支工作，不能替代上述真实锁环测试。
   - 单独测试 `ErrCommitOutcomeUnknown`（模拟提交确认丢失）：断言绝不重复执行写回调，而是经回执或状态读回确认。
3. **触发器、队列与只读快照验证**：
   - `F-06` 触发器测试按相对原值与指定通知频道断言（区分前台 `NULL`、后台保留非空 due、已终态无通知、回滚无通知）。
   - `F-07` 只读快照测试**不**以“短时间内返回”替代语义断言，必须断言：已提交写后的新快照可见性、并发写进行中的旧快照一致性、账号停用拒访、跨账号不可见与 SSE 重鉴权。
   - `F-14` 租约测试明确拆分「已过期但尚未换 epoch」与「已换新持有者」两条用例。
4. **分层门禁命令**：
   - Slice 开发期按受影响包运行：`make check-go PKG=./internal/creativeagent/...`、`make check-go PKG=./internal/platform/llmgateway/...`、`make check-go PKG=./internal/creativemedia/...`、`make check-go PKG=./internal/creativescene/...`、`make check-go PKG=./internal/platform/store/...`、`make check-go PKG=./internal/creativecanvas/...`。
   - 跨包签名修改或 Slice 收口：`make check-go`；合回 `develop` 前在主检出执行 `git merge --no-ff --no-commit` + `make check-merge`。
