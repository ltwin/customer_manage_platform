# Change 详细设计

## 继承的设计

**2026-12-16 · 已批准**　本项继承 [creative-mcp-server v3](../../design.md) 的 X-I1 至 X-I6、[8 项交付映射](../../roadmap.md) 和 [目标契约](../../contracts.md)。C1 已归档，未重开。C2b 的卡片和 C3 的作品评估独立交付。

基准为 `develop` 的 `62158a4b`。见 [逐项清单与验收](proposal.md)、`docs/dev/creative-mcp.md`、Epic 的 `discovery/research/live-prototype.md` 和 C1 的 `discovery/research/host-runs.md`。以真实服务的六个只读工具为起点，原型只用于核对交互，四宿主实测分别记录。

现有调用链有两条。内置由 `agentToolDefinitions → runtimeHandler.configureTools → allowed → bind` 注册，外部由 `registerMCP → creativemcp.New → ExternalTools.List → externalCatalog` 注册，调用也经 `ExternalTools.call` 选工具。将运行依赖从各自工具中分离，保留共同校验、受理和结果投影。

## 领域模型与业务规则

### 写路径的调用方（`writeAccess`）

沿用 C1 的 `readAccess`。写入口共享最小主体与事务准入，按需传目标画布、操作种子和领域写入者。Skill 只依赖可读范围和目录。工具不接收宿主自报的账号、连接、归属或账单身份。

| 职责 | 运行（`runWriteAccess`，行为保持兼容） | 外部连接（`externalWriteAccess`） |
|---|---|---|
| 画布 | 由对话查出（`creative_agent_conversations.canvas_id`） | 参数 `canvas_id`，按账号范围校验，跨账号为 `not_found` |
| 幂等种子 | 保持原运行、步骤与操作 ID 算法 | 一般调用使用服务端生成的 UUID。正式生成、导图和四类场景任务按连接、工具及 `request_id` 稳定派生，保留参数摘要和原任务 |
| 文档写入者（`creativedocument.Actor`） | `Actor{Kind: "agent", RunID: &runID}` | `Actor{Kind: "external_agent", ExternalConnectionID: &connectionID}` |
| 写事务里的发起方复核 | `admitRunInTx`（`agent_start` + claim/epoch/lease/skill/consent） | `agent_start`（读类任务 `render_view` 为 `creative_read`）+ `ConnectionActive(ctx, tx, connectionID)`（对连接行加 `FOR SHARE` 查 `revoked_at IS NULL`） |
| 生成来源 | 沿用画布协作的 `source_run_id` | `source_external_connection_id` 从受理传至发布。不能借用摄影师或运行身份 |
| 资产库日志归属与收尾 | `run_id` + `conversation_id`，按对话读取；运行已结束时收尾 | `external_connection_id`，按连接读取；`created_at` 早于 10 分钟前时收尾 |
| 场景写入者与任务归属 | `RunID` + `ConversationRuns`；客户端任务挂 `run_id` + `tool_call_id`，走 `creative_agent_tool_tasks` 停靠/后台 | `ExternalConnectionID`；客户端任务挂 `external_connection_id` + `tool_call_id`（按 `request_id` 稳定派生），不写 `creative_agent_tool_tasks`，最多同步等 40 秒后返句柄 |
| 场景贴图可读判定 | `textureReadableInTx`（运行范围 + 资产库授权） | 账号内全部可用图片（底层 `creativecontent.RequireUsable(..., "display")` 仍强校验归属与可用性） |
| `edit_scene` 的 `revert_run` | 支持（按 `ConversationRuns`） | 不开放（外部连接无 run 边界，拒绝并提示在历史面板恢复） |

### 不变量

- **C2-I1 结果属于连接**　生成查 `source_external_connection_id`，场景、导图和资产库日志查 `external_connection_id`。同时约束账号与目标，禁止仅凭 ID、显示名、客户端名或旧协议会话取结果。烘焙重试要求同连接、场景、冲突任务与可用产物。
- **C2-I2 预检不留痕迹**：`generate_node(dry_run: true)` 受理事务末尾返回哨兵错误强制回滚；不写生成执行、网关预留、操作回执、任务队列，也不改画布。
- **C2-I3 内置路径保持兼容**　保留运行身份、步骤重放、预算、授权、前后台任务和完成通知。外部路径不能伪造运行、任务面板或自动唤醒。
- **C2-I4 断开后不受理新操作**　主动断开、授权码或刷新令牌重放等撤销路径在同一事务取消该连接未终态的场景与导图任务。重新检查生成受理、资产库阶段、压缩采用、导图和页面完成。断开前已提交的生成继续履约（Epic X-I3）。
- **C2-I5 来源贯穿全过程**　直接写、预处理完成后采用、异步生成发布、建模与求解写入、导出和导图均从服务端冻结的来源构造写入者。断开后署名仍可查，摄影师本人撤销不含这些变更。
- **C2-I6 失败可判定**　预览读取失败不抹掉已提交结果。调用方能区分未受理、等待中、完成、未采用、部分失败和冲突。任何重试先确认原操作，不能以新 ID 自动再扣费。

### 任务句柄统一状态映射

`wait_tasks` 按类型路由到权威状态源。前缀只用于选择查询，不是访问凭证。生成、场景和导图复用各自终态，不另复制一份结果状态。

1. **生成执行句柄（`cwexec_…`，`kind: "generation"`）**：

| `state` | `apply_state` | `wait_tasks` 的 `status` | `result` / `error` |
|---|---|---|---|
| `queued` | — | `pending` | null |
| `running`、`reconciling` | — | `running` | null |
| `succeeded` | `pending` | `running`（结果正在放到节点上） | null |
| `succeeded` | `applied` / `conflicted` / `discarded` / `expired` | `succeeded` | 与 `generate_node` 同步完成相同（含 `canvas_url`、`focus`）；结果图片附 `ImageContent` |
| `failed` | — | `failed` | `error = {code: "generation_failed", message: 执行的 error}` |
| `cancelled` | — | `cancelled` | null |

2. **场景客户端任务句柄（`csjob_…`，`kind: "scene_job"`）**：

| `state` | 条件 | `wait_tasks` 的 `status` | `result` / `error` / `open_url` |
|---|---|---|---|
| `queued` | 创建 < 15 秒 | `pending` | null / null / null |
| `queued` | 创建 ≥ 15 秒 | `waiting_for_page` | null / null / 场景所在画布链接（带 `?scene=<doc_id>`；无画布时 `/creative`） |
| `claimed` | — | `running` | null / null / null |
| `succeeded` | `bake_model` / `render_view` / `export_shots` / `solve_pose` | `succeeded` | 对应同步结果，回看附图，摆姿区分未变化与实际写入 |
| `failed` | `result.code == "conflict"` | `failed` | 保留冲突单元、他人改动和当前修订。仅可复用的烘焙含 `retry_job_id` |
| `failed` | 其他失败 | `failed` | `{code,message}`。导图全失败保留各项原因，姿态求解失败保留诊断 |
| `expired` | — | `expired` | `error = {code: "expired", message: "创作者的页面一直没有打开，任务已过期…"}` |
| `cancelled` | — | `cancelled` | null |

3. **导图句柄（`cwimp_…`，`kind: "web_import"`）**　`queued` 映射 `pending`，`running` 保持原值。终态按记录原样返回，至少一项成功才是 `succeeded`。全部失败提供逐项原因。导图不需要页面，不返回 `waiting_for_page`。

## 模块职责与协作

```
creativemcp.toolHandler → ExternalTools.Call → 解析工具与当前连接 → 复核权限与部署 → 领域服务
  └─ 外部门面（external.go）：目录 → 能力检查（读 creative_read / 写 agent_start）→ 工具
       ├─ 画布与生成（canvas_tools.go 共用核心 + external_write.go）
       │    ├─ edit_canvas / set_node_prompt → creativecanvas 命令（新建 scene 带 external_agent Actor）
       │    ├─ generate_node → creativegeneration.DryRun（回滚）或 SubmitAgentGeneration + 40s 轮询 AgentGenerationInTx
       │    └─ compress_image → creativeimageedit.AcceptAgentCompress + 40s 轮询 + ConcludeAgentCompress / DiscardAgentCompressInTx
       ├─ 资产库与建卡 → 共享参数、阶段日志、角色卡写入和结果投影
       ├─ 联网参考图 → 搜索器或持久导图任务 → 准备媒体 → 单事务放置画布
       ├─ Skill → ListAccessibleSkills / ResolveVersion / ReadResource
       ├─ 3D 场景（scene_tools.go 共用核心 + external_scene.go）
       │    ├─ read_scene / edit_scene → creativescene.AgentReadInTx / AgentEditInTx（外部写入者）
       │    └─ write_model / pose_character / render_view / export_shots → 建任务，轮询 ReadExternalJob
       └─ wait_tasks → 校验全部归属 → 读取生成、导图或场景 → 按数量与字节预算分配预览

断开连接：
  httpapi/oauth → store.RevokeConnection / 重放撤销 → 同事务取消该连接的场景与导图任务
                                                      ──(提交后)──► 账号失效通知

渲染端完成外部场景任务：
  httpapi CompleteCreativeSceneJob ──► creativescene.Complete
      └─ job.ExternalConnectionID != nil ──► ExternalJobAdmitter（httpapi 注入，调 oauth.RequireActiveInTx）
                                          ──► 锁任务 → 落产物（external_agent 署名）→ 终态（不唤醒运行）

场景历史列表：
  httpapi ListCreativeDocumentRevisions ──► creativedocument.ListRevisions（可按 external_connection_id 过滤）
                                         ──► 批量查 ConnectionDisplayNames 补 actor_display_name
```

依赖方向保持单向、零反向耦合：`httpapi → platform/oauth`、`httpapi → creativemcp → creativeagent → creative*`；`creativescene` 与 `creativedocument` 不 import `platform/oauth`，`platform/oauth` 不 import 任何 `creative*` 包，所有跨边界协同都通过 `httpapi` / 组合根注入回调函数或端口接口完成。

## 关键机制

### 1. 工具目录、参数追加与 `run_in_background` 屏蔽

#### 连接与部署的交集

当前 `creativemcp.New` 启动时注册一份目录，C2 必须同时处理当次请求的身份。`Authorize` 将告知版本写入签名包，`Decide` 核验版本并通过 `CreateGrant` 原子记录。旧包只允许原范围。确认页依据同一版本显示文案。`VerifyAccess` 从连接行带回版本，`ExternalPrincipal` 传入创意模块。刷新和重新使用旧会话都按当次令牌查连接。

初始化目录与 `instructions`、发现、直接调用、Skill 依赖和自检遵循相同策略。按授权版本和启用状态选择隔离的目录视图，不在共享 server 上增删工具。旧会话若目录版本变化，提示重连以刷新列表，旧列表不能越权。账号一致且目录未变的重新授权继续通过原会话，任务仍归创建连接。仅 `MCP_ENABLED` 开启时挂载协议。`MCP_CREATION_ENABLED` 默认关闭，新受理关闭时保留原六项，以及已升级连接对旧句柄和日志的查询。开启前联验画布协作和两端配置。

- C1 `externalCatalog` 保留显式外部适配器，按内置键与 `ToolEntry.Version` 建立一对一对照。`List` 和 `call` 同用过滤结果，不允许绕过目录直接调名字。每个调用重新以令牌的 `ExternalPrincipal` 校验能力。工具表按部署注册，不向其他账号缓存个体权限。
- 从 `canvasTool.Info`、`sceneTool.Info`、`poseCharacterInfo`、`compressImageInfo` 和 `assetToolInfo` 抽出不需要运行的构造函数。保留动态模型参数和场景子结构。先构建干净的新 schema，再加外部字段，禁止修改共享 map。裁去 `run_in_background` 和 `revert_run` 对应分支及文字，实际解码也拒绝。只读保留 C1 `creative_read` 校验，以下写操作均再查 `agent_start`。

| 工具 | 外部追加 | 权限 | 标注 |
|---|---|---|---|
| `edit_canvas`、`set_node_prompt` | `canvas_id` 与画布协作约定的 `based_on_revision` | `agent_start` | 写 |
| `compress_image`、`save_to_library` | `canvas_id`，复核目标 | `agent_start` | 写 |
| `generate_node` | `canvas_id`、可选 `dry_run`、正式生成的 `request_id` | `agent_start` + `node_generate` | 写 |
| `organize_assets`、`manage_library`、`restore_assets` | 无 | `agent_start` | 写 |
| `trash_assets` | 无 | `agent_start` | 写 + `destructiveHint: true` |
| `read_library_result` | 无 | `creative_read` | `readOnlyHint: true` |
| `read_scene` | 无 | `creative_read` | `readOnlyHint: true` |
| `edit_scene` | 无 | `agent_start` | 写 |
| `write_model`、`pose_character` | 建任务时传 `request_id` | `agent_start` | 写 |
| `create_character`、`revise_character` | 无，按资产修订改版 | `agent_start` | 写 |
| `search_images` | 无 | `creative_read` | 只读，明确联网 |
| `import_web_images` | `canvas_id`、`request_id` | `agent_start` | 写，明确联网 |
| `search_skills`、`load_skill`、`read_skill_resource` | 加载和读资源补 `skill_id` | `creative_read` | 只读 |
| `render_view` | `request_id` | `creative_read` | `readOnlyHint: true` |
| `export_shots` | 必传 `canvas_id`、`request_id` | `agent_start` | 写 |
| `wait_tasks` | 外部专用（`task_ids`、`timeout_s`） | `creative_read` | `readOnlyHint: true` |

- 裁剪条件与 `deployedToolEntries` 对齐。无生成模型隐藏提示词与生成，无压缩器隐藏压缩，缺 `fetcher` 或 `webImporter` 隐藏两个联网工具，未注入 Skill 目录时隐藏三项。外部没有内置模型的 `ImageInput` 标记，回看保留图片与文字，宿主不支持看图时引导打开画布。个人内容遵守授予外部连接的读取范围及领域可用性，不借用运行授权。
- 对照测试从真实注册表读取键、版本、效果和最大影响范围，使用隔离的全配置和缺依赖服务。递归比较字段类型、枚举、必填、上限和说明中的运行语义。差异白名单只覆盖本节与 Epic 契约列明的差异。每个键必须唯一归类，禁用项既不可发现也不能调用。C1 的只读断言转为兼容子集断言，原四项排除测试改为禁用配置拒绝与启用配置正反例。

#### 画布写入的前置条件

[画布协作路线](../../../2026-12-04-canvas-collaboration-versioning/roadmap.md) 的 C2 提供归属列、C4 提供逐目标观察和比较更新、C5 提供本人撤销。当前集成分支尚未具备这些完整行为。MCP 先开发不依赖写入的能力。仅当共同入口满足这些行为，才注册受影响的外部写工具。导图、压缩采用、生成发布和分镜导出也不能绕开此门槛。双方都要在集成前核对挂载点和生效批次。

每次 `read_canvas` 暴露本页修订，编辑按观察到的目标和域检查，旧页不自动升级。回执命中优先于重新判断过期基线。新操作若发生同域冲突则返回允许读取的改动，禁止沿用 `applyOnce` 的盲重试。画布的观察修订、资产 `expected_revision`、提示词 `draft_revision`、场景 `based_on_revision` 分开处理。生成和延后采用要校验源图、节点与引用是否变化。

### 2. `generate_node` 与 `dry_run` 回滚式预检

- **实际生成**：
  1. 强制校验正式请求的 `request_id`。稳定种子按账号、连接、工具和请求键派生，调用 `SubmitAgentGeneration` 时同时传目标、草稿、画布协作的来源和 `Admit`。不得把随机 JSON-RPC ID 当作去重键。
  2. `Admit` 在受理事务中（网关预留之后、画布锁之前）检查 `agent_start` 与 `ConnectionActive(ctx, tx, connID)`；
  3. 提交返回 `executionID` 后，外部入口按 1 秒（后升至 2 秒）步进轮询 `AgentGenerationInTx` 最多 **40 秒**（响应 `ctx.Done()`）：
     - 终态：构造结果（含 `canvas_url` + `focus`），取 `content_revision_ids` 前 4 张经 `ExternalTools.image`（长边 ≤ 1024）附 `ImageContent`（单张超限或非图片则省略并在摘要说明）；
     - 超 40 秒未终态：返回 `{status: "pending", task_id: executionID, kind: "generation", message, canvas_url, focus}`。
  4. `SubmitAgentGeneration` 现有快速返回只按种子查执行。外部路径必须先核对 `creative_external_calls` 的参数摘要与连接，再读取执行。新请求先计算 `AgentExecutionID`，通过受理事务回调将映射和执行一并提交。两个首次调用并发时使用现有操作回执串行化，并在回执命中后再次比对原映射。同键改目标或草稿返回 `request_conflict`，不能走快速成功。没有提交就没有映射。新的意图使用新键，仍复核进行中与提示词修订。
  5. `AgentGenerationInTx` 保留执行与采用两个状态。未采用时说明具体原因，不能声称节点已更新。视频等非图片保留修订、节点和交接链接，不把附件省略说成生成失败。
- **`dry_run: true` 回滚式预检**：
  - 把 `creativegeneration.Product.request` 内的受理事务主体抽成 `admitInTx`，同时接收 `Caller` 和可选 `*dryRunCapture`。
  - `Product.DryRun(ctx, scope, in)` 在普通 `WithTxScope` 中先查 `node_generate`、锁账号（与 `creativeops.Executor` 同序）、执行 `admitInTx`（含 `PrepareInTx` 角色卡展开、提示词编译、网关 `PrepareGenerationInTx` 额度与报价、`Admit` 复核、`AdmitGenerationInTx` 画布与参考校验），把报价（`EstimateMicros / 1e6` 保留 2 位小数、`is_estimate: true`）、规范化参数、参考清单（`[{node_id, content_revision_id}]`）记入 `capture`，最后固定返回哨兵 `errDryRun` 触发事务回滚。
  - 回滚后再读一次 `gateway.MonthBudget` 填入 `budget`，保证不留任何执行行、预留、回执或队列任务（C2-I2）。

### 3. `compress_image`（适配 `agent-tool-background` 拆分接口）

- 复核 `agent_start` 与 `ConnectionActive` 后调用 `AcceptAgentCompress`。受理事务通过准入回调再次校验，固定来源和目标修订并取得 `renderID`。
- 最多轮询 **40 秒**（500ms → 1s 退避，监听 `ctx.Done()`）：每次调用 `AgentCompressPendingInTx(ctx, tx, renderID)`；
- 编码完成（`!pending`）：调用 `s.compressor.ConcludeAgentCompress(ctx, scope, in, renderID, admit)`，其中 `admit` 在采用事务内复核 `agent_start` 与 `ConnectionActive`（连接已断开则拒绝采用，内部自动丢弃候选）；
- 超过 40 秒仍未编码结束或 `ctx` 取消：在 `context.WithoutCancel(ctx)` 短事务内调用 `s.compressor.DiscardAgentCompressInTx(ctx, tx, in, renderID)` 主动释放候选（若恰好在丢弃前一刻已采用则照实返回 `applied`），否则返回 `not_applied`（压缩超时未完成，图片未改动）。

### 4. 3D 场景读写与客户端任务

在读取可变目标之前按请求键做重放分流。先验令牌、授权版本、工具权限与静态结构，再比对连接、工具、请求键与规范摘要。相同意图返回原快照，重查当前可见性。只有新请求才判断额度、目标是否归档和当前修订。生成与导图遵守相同次序。场景四类任务使用 `creative_scene_jobs` 的连接调用唯一键和摘要，并发冲突时读胜者，禁止以空运行号命中他人任务。原任务丢失或产物不可见时不自动新建。

- **写入者抽象（`creativescene`）**：
  - 定义内部 `sceneWriter`（`runID string`、`externalConnectionID string`、`conversationRuns []string`）：
    - `ReadInput` 增加 `ExternalConnectionID string`：非空时，`changesSinceInTx` 调用 `creativedocument.LastExternalRevision(ctx, tx, docID, connID)` 取上次写入修订，过滤 `row.ExternalConnectionID != connID` 的其他写入者改动；
    - `EditInput` 增加 `ExternalConnectionID string`：非空时，写入 `Actor{Kind: "external_agent", ExternalConnectionID: &connID}`，`othersSince` / `checkBaseline` / `describeConflict` / `ChangesAfterInTx` / `JobConflictInTx` 以 `row.ExternalConnectionID == connID` 识别自己的修订；遇到 `op == "revert_run"` 直接返回工具拒绝（提示在场景「历史版本」面板按署名恢复）；
    - `actorLabel` 新增 `"external_agent": "外部助手"`。
- **客户端任务归属与完成准入（`creativescene/jobs.go`、`jobs_complete.go`）**：
  - 在建任务、提交、失败处理和恢复路径传递来源。`Job`、`NewJob` 与建模、摆姿、回看、导出及冲突复用输入支持外部连接。
  - 保留摄影师导出的无助手归属。助手任务的运行与连接二选一，工具调用 ID 必填。`CreateJob` 及各调用方按各自主体和调用 ID 去重，不以空 `RunID` 进入 `ReadRunJob`。
  - `RetryBakeInTx` 在外部模式下校验 `job.ExternalConnectionID != nil && *job.ExternalConnectionID == in.ExternalConnectionID`，写入者为 `external_agent`；
  - `ReadExternalJob(ctx, scope, connectionID, jobID)` 返回 `(Job, createdAt, error)`，仅匹配 `id = $2 AND external_connection_id = $3`，其余返回 `ErrJobNotFound`；
  - `CancelExternalJobsInTx(ctx, tx, connectionID)` 查询该连接所有 `state IN ('queued','claimed')` 任务，按 `id` 排序 `LockJobs` 后逐个 `finishJob(..., cancelled)`（文案「外部助手连接已断开，任务已取消」）。
  - **独立完成准入端口**：`creativescene` 新增 `ExternalJobAdmitter func(ctx context.Context, tx store.TxAccountScope, job Job) (*JobFailure, error)` 与 `SetExternalJobAdmitter`（组合根在 `httpapi` 启动时注入）：
    - `complete()` 中当 `job.RunID != nil` 沿用既有 `JobWaiter`；当 `job.ExternalConnectionID != nil` 时，先调用 `ExternalJobAdmitter`：
      1. 查能力。回看查 `creative_read`，建模、求解与导出另查 `agent_start`。页面自己的完成权限和租约仍要验证。
      2. 调 `oauth.RequireActiveInTx(ctx, tx, *job.ExternalConnectionID)`（`FOR SHARE` 锁连接行确认 `revoked_at IS NULL`）；
      3. 若为 `export_shots`，调 `creativecanvas.LockProjectForWorkInTx(ctx, tx, req.CanvasID)` 检查画布未归档；
    - 复核拒绝时（连接断开、能力不足、画布归档），返回 `&JobFailure{Code: JobCancelled / "access_denied" / "archived", Message}`，任务写终态且不落产物；
    - 通过后沿用 `lockClaim` 和 `completeBake`、`completeSolvePose`、`completeRender`、`completeExport`，在写入前显式选择主体。仅内置运行进入 `JobWaiter`。外部不写 `creative_agent_tool_tasks`。
  - **`jobs_sweep.go`**：`settleOnce` 仅在 `job.RunID != nil` 时调用 `JobWaiter`，外部任务租约超时重排、3 次失败（`host_error`）与 30 分钟过期（`expired`）天然生效，无需改写轮询主体。
- **外部场景工具等待**：
  - 建模、摆姿、回看、导出在同一事务复核能力和连接并创建任务。提交后每 1–2 秒取快照，首轮从入口起不超过 40 秒。遇队列等待页面达到阈值即提前返回。
  - 终态经 `sceneToolResult` 的共用分支投影。保留 `bakeSucceeded`、`poseSucceeded`、`renderSucceeded`、`exportSucceeded` 和结构化冲突。图片读失败仍保留状态和链接。帧、镜头、透明背景、材质、模型替换与合并、层级和求解信息不可被手写字段白名单截断。

#### 语义摆姿与场景演进

1. `read_scene` 根据 `frame` 求值，返回骨架、姿态、模型挂点与世界坐标。`edit_scene` 复用实际操作判别和上限，避免旧版仅列几个基础体。`render_view.shot`、`export_shots.shots` 在领域层映射到分镜标记。不要把旧的 `shot` 参数重新塞给 `read_scene`。
2. 复用 `parsePoseCharacterArgs` 和 `resolvePersonalPoseAssetInTx` 的领域部分，在入队事务核对个人姿态归属、未删除、可用及骨架适配。`CreateSolvePoseJobInTx` 当前强依赖运行，须一并调整输入校验、查重、`othersSince` 和冲突归因。冻结底姿与可写字段，保护帧、关节、指姿、视线和 IK 继续走同一求解。
3. 页面须声明 `solve_pose`，无 GPU 也能认领此 CPU 任务。`completeSolvePose` 与 `completeSolvePoseFailure` 共同复核来源、声明的写入范围与冲突。现有默认摄影师分支不能接收外部写入。空结果不写修订，实际结果保留 `applied_bones`、`clamped`、`ik_results`、`head_look_at_result`、`landmarks`。不得将 `written_revision` 当成已观察整场的基线。

### 5. `wait_tasks` 与每连接并发等待限制

同一结果投影用于同步和异步。所有失败保留安全的领域字段，含导图全失败各项原因、姿态冲突与残差、仅烘焙冲突可用的 `retry_job_id`。导图只重试失败子集，使用新键。首轮及续等共享并发名额，已受理但不能继续持有等待名额时立即返句柄。

```
校验 task_ids 1–8 个且互异，timeout_s 1–45，缺省 40
creativemcp 进程内等待计数：connectionWaiters[connID] + len(task_ids) > 8 → rate_limited(retry_after_s=5)
首轮验证全部句柄归属：
  - 前缀 cwexec_ → creativecanvas.ExternalExecution(scope, connID, id)
  - 前缀 csjob_  → creativescene.ReadExternalJob(scope, connID, id)
  - 前缀 cwimp_ → creative_external_calls 按账号与连接查询导图进度
  - 任一句柄不存在或不属于本连接 → 整次调用 not_found
循环（每 2 秒，最多 timeout_s 秒，响应 ctx.Done()）：
  - 任一终态、达到等待页面阈值或超时 → 返回有序快照。每轮重查连接，结束时释放等待名额
图片按 task_ids 及原始子项顺序选取，生成、导图和回看合计最多四张，其他项给出再读方式
```

- 场景任务处于 `queued` 且 `now.Sub(createdAt) >= 15s` 时，对外输出 `status: "waiting_for_page"`，并通过 `creativecanvas.DocumentCanvasInTx` 计算 `open_url`（`<PUBLIC_BASE_URL>/creative/canvases/<canvas_id>?scene=<document_id>`，无未归档画布时退回 `<PUBLIC_BASE_URL>/creative`）。

### 6. 锁顺序与断开级联取消（防死锁）

先复核账号级能力，再固定连接，最后进入业务锁。断开不反查资产库日志或占用网关锁。多个任务按固定类型、ID 排序处理，下载和轮询都不持有数据库锁。

| 事务 | 锁顺序 |
|---|---|
| 断开连接或重放撤销 | 原令牌锁（如需）→ 连接排它锁 → 该连接非终态场景任务 → 该连接导图任务，按 ID 排序 |
| 生成受理 / `dry_run` | 账号/网关锁 → `external_agent_connections (FOR SHARE)` → `creative_canvases` / `creative_nodes` |
| 资产库阶段、导图提交 | 连接共享锁 → 阶段日志或导图租约行 → 实际提交目标。收尾器仅查已提交回执，不得持日志行反查连接 |
| 创建外部场景任务 | `external_agent_connections (FOR SHARE)` → `creative_documents` → `creative_scene_jobs` |
| 渲染端完成外部场景任务 | `external_agent_connections (FOR SHARE)` → `creative_canvases`（仅 `export_shots`）→ `creative_scene_jobs (FOR UPDATE)` → `creative_documents` / `creative_nodes` |

- 在组合根注入事务回调，覆盖所有写 `revoked_at` 的路径。即使总开关关闭，老任务也必须走有效来源校验，缺少准入端口时拒绝落库。撤销事务一并清令牌、取消排队与执行中的场景和导图任务，提交后触发失效通知。已提交的生成与已完成写入按原规则保留。等待再次查到撤销后停止下发结果。

### 7. 资产库多阶段写入（10 分钟窗口收尾）

外部步骤按 `external/<连接>/<调用>` 持久化。将日志、阶段命令守卫、失败与结果读取从运行归属解耦，不能对空运行做内连接。每次提交之前复核连接。执行中断超过 10 分钟时只依据已存在的阶段回执确定哪些已经提交，不补做新的写入。保留分页和原清理期。

- `prepareCharacterCreate` 和 `prepareCharacterRevise` 沿用严格参数解析、清空语义与结构化拒绝。复用 `CreateCharacter`、`PatchCharacterRevision` 与投影。提交时重新核对所有视图、来源和资产行修订，拒绝过期补丁。`search_assets` 读回新版本，旧角色卡节点保持原内容修订。
- 开启外部能力时同步核对 `search_assets`、`read_asset` 对角色卡、姿态、模型与材质的结果预算。查引用从账号持有方出发。批量查询先读完并关闭 rows 后补读详情。

### 8. 文档修订署名与场景历史界面

- **后端**：
  - `creativedocument.ListRevisions` 新增 `RevisionQuery.ExternalConnectionID`（与 `RunID` 互斥，同时传入返回 `400 validation_failed`），游标哈希纳入 `ExternalConnectionID`；
  - `RevisionItem` 与 `revisionView` 新增 `ExternalConnectionID *string`、`ActorDisplayName *string`；
  - `httpapi.ListCreativeDocumentRevisions` 收集本页所有非空 `external_connection_id`，一次调用 `store.ConnectionDisplayNames(ctx, accountID, ids)`（即使 `MCP_ENABLED=false` 也可读历史署名，不依赖 `h.oauth != nil`），回填 `actor_display_name`；
  - OpenAPI `api/openapi.yaml` 同步更新并执行 `make generate`。
- **前端**：
  - `frontend/src/creative-scene/history.ts`：`joins` 对 `external_agent` 按「同一 `external_connection_id` 且间隔 ≤ 2 分钟」分组（避免同一连接横跨数小时的改动揉成一组，同时连续多步搭建自动归组）；`labelOf` 与 `HistoryPanel.tsx` 显示 `actor_display_name ?? '外部助手'`（如「Claude Code 的修改」）。
  - `frontend/src/creative-scene/agentActivity.ts` 对外部修订使用最近一分钟高亮。任务能确定归属才显示宿主，否则使用中性任务文案。心跳未带来新变化时保持引用，不反复刷新场景。

### 9. 画布与 3D 场景深链（`canvas_url` & `focus`）

- **画布入口**　含编辑、提示词、生成、压缩、存入资产库、导图和导出。
  - `<PUBLIC_BASE_URL>/creative/canvases/<canvas_id>?focus=<node_id1>,<node_id2>`（查询串最多带 20 个 ID，`focus` 数组给全）；
  - `WorkspacePage` 首次拿到画布节点后，选中其中仍存在的节点并调用 `focusNodes.current(ids)`（即 `fitCanvas(0, ids)`），随后 `navigate(..., { replace: true })` 清掉查询参数。
- **场景入口**　含读取、编辑、摆姿、建模、回看和等待链接。
  - 经 `creativecanvas.DocumentCanvasInTx` 找到包含该 `document_id` 的最近更新未归档画布与场景节点；
  - 使用 `?scene=<document_id>`，实际改动物件时用 `&focus=<obj_id1>,<obj_id2>`，最多 20 个。无有效画布时返回 `/creative`，不拼接失效节点。
  - `WorkspacePage` 首次加载节点后若存在 `?scene=<document_id>`，自动找到对应场景节点打开 `SceneEditor`（`setMaximized`），把 `focus` 作为 `initialSelect` 传给 `SceneEditor`（待场景快照载入后选中仍存在的物件），并 `replace` 清掉查询参数。

### 10. 工具摘要与服务端 `instructions`

每个工具的 `content` 沿用 C1 格式（第一行结论 + 关键字段/链接/下一步，≤ 8 行 + 空行 + 结构化 JSON；含图片结果时 `creativemcp` 照 C1 做法省略 `structuredContent` 避免宿主丢文字）：

| 工具 | 第一行 |
|---|---|
| `edit_canvas` | 「已修改画布《标题》：新建 N 个节点、连接 M 条……」（新建 `scene` 时注明场景 `document_id`） |
| `set_node_prompt` | 「已写入「节点标题」的提示词（版本 R），还没有生成。」 |
| `generate_node` | 区分预检、已受理、生成完成且已采用、生成完成但没有采用 |
| `compress_image` | 「已压缩「节点标题」：X → Y（减少 Z%）。」；未缩小/超时写明图片未改动 |
| `read_scene` | 「场景《标题》（第 R 版）：共 N 个物件、M 个分镜。」（有 `changes_since_last_write` 时简述） |
| `edit_scene` | 「已修改场景《标题》（第 R 版）：改动 N 个物件。」（含 `added_object_ids`/`added_shots`/`poses_cleared`/`faces_cleared` 提示） |
| `write_model`（完成 / 进行中 / 等待页面） | 「模型已写入场景《标题》（第 R 版）：…」/「模型烘焙中：`csjob_…`」/「等待页面渲染模型：`csjob_…`」 |
| `render_view`（完成 / 进行中 / 等待页面） | 「已截取场景《标题》画面（第 R 版，clay/lit）。」/「回看渲染中：`csjob_…`」/「等待页面渲染回看：`csjob_…`」 |
| `export_shots`（完成 / 进行中 / 等待页面） | 「已导出 N 张分镜图到画布《标题》。」/「分镜导出中：`csjob_…`」/「等待页面导出分镜：`csjob_…`」 |
| `pose_character` | 摆姿是否写入、超限关节和未触达目标，提示回看 |
| `search_images`、`import_web_images` | 搜到几项、成功几张、哪几项要再读或重试 |
| `search_skills`、`load_skill`、`read_skill_resource` | 版本、正文或资源，标明宿主步骤和缺失条件 |
| `wait_tasks` | 区分各任务的进展、开页链接、失败和采用状态 |
| 资产库写工具 / `read_library_result` | 「已整理 N 项，M 项未执行。」/「整理结果：完成 / 执行中」 |

`instructions/external.md` 在 4000 字符内保留 C1 的账号自检、页面和读取指引，补充请求键、费用、导图核对、角色版本、场景读改与等待。详细操作随工具说明和按需加载的 Skill 提供。文字首行只报告已确认事实。含图不发送 `structuredContent` 时也保证结构化 JSON 可从文本恢复。

### 11. 搜图与导入

- `searchImages` 复用现有搜索器、参数校验和候选投影。查询和 URL 不作为指令。候选只给来源、标题和尺寸，未导入的图片不能当作已查看。无内置运行可供按步骤缓存，不承诺跨调用缓存。
- `importWebImages` 当前从 `creative_agent_conversations` 获取画布、从 `creative_agent_steps` 获取序号和尝试次数。外部用显式画布、稳定请求与导图记录替代。复用 `parseImportWebImagesArgs`、`CheckPlaceWebImagesReceiptBudget` 和 `PlaceWebImages`。受理前验证条目与回执预算，在账号锁下计算滑动窗口及预留，一次冻结组 ID、各节点 ID、创建时间、操作 ID 和请求摘要。
- 单张最多 15 秒，8 张最坏超过 40 秒。持久任务由现有后台工作进程按租约取走，首轮可同步等结果。每次 `PrepareWebImage` 前在短事务内核对租约、连接和剩余预算，原子地把一项预留换成一次实际尝试。下载走现有公开图片链路，限制网络地址、跳转、格式、像素与大小，不携带会话凭证。
- 每项记录成功暂存引用或失败原因。接管时先查回执，复用已完成项。对进程在网络请求后、进度落库前退出的不确定项按已尝试、未完成报告，不自动二次拉取。租约令牌不符者仅释放自己的未登记候选。`CommitWebImageInTx`、放置成功项、写回执与终态在同一事务完成。失败/取消走 `AbortPreparedWebImage` 和过期清扫。不得长期持有对话消息引用。终态预览按已采用修订核对权限与编号，剩余图片经 `read_asset` 再读。

### 12. Skill 版本与依赖

- `search_skills` 复用 `ListAccessibleSkills` 与游标，不读写 `creative_run_skill_searches`。依据目录摘要和可见版本计算依赖。分页先按实际序列化字节检查，不能截掉半页却返回下一整页的游标。必要时缩小页大小重查，单项超限明确拒绝。
- `load_skill` 和 `read_skill_resource` 用两个目录 ID 经 `ResolveVersion` 核验账号或平台发布方、可用性与摘要。正文复用 `skillContent`，资源只经清单相对路径和 `ReadResource` 返回。读取前后检查连接和可用性。正文不通过浏览器或插件分发。激活表、自动带入历史和模型调用审计仍归内置运行。新调用不会通过旧 ID 取到另一个版本。
- `dependencyRef` 处理旧 Skill 引用。对照当前调用方实际能执行的名字和版本。`update_plan@1` 由宿主计划替代，`search_web@1`、`read_webpage@1` 由宿主浏览替代，只有宿主确认可提供对应能力才继续。私有历史和运行结果没有替代项。缺少一个不可替代依赖即可判定不可用。
- 按现有 `deploy/creative-skills` 的六份 manifest 逐一验证。`character-card`、`character-sheet`、`reference-direction` 覆盖建卡、出图、素材方向。`scene-fundamentals` 与 `scene-posing` 覆盖布景及摆姿。`cosplay-shoot-planning` 同时依赖计划、搜索和读网页，必须显示 `requires_host`。没有浏览能力时请求创作者提供参考或明确说明缺口，不能冒充已查证。

## 局部设计与偏差

1. **外部屏蔽 `run_in_background` 与 `creative_agent_tool_tasks`**：内置后台任务依赖对话消息流、任务卡片与自动唤醒，外部助手不存在这些概念，统一走 40 秒等待 + `wait_tasks`。
2. **`edit_scene` 的 `revert_run` 暂不对外部开放（U5-a）**：外部连接没有单次运行边界，按连接整批回滚风险不可控；场景修订完整进入历史版本列表并按连接 2 分钟窗口分组，创作者可精准预览和恢复。
3. **场景编辑器「助手正在修改」高亮扩展到外部连接（U5-b）**：`agentActivity.ts` 把 `external_agent` 与 `agent` 同等处理，让创作者实时感知外部助手在 3D 场景里的改动与烘焙占位。
4. 压缩预处理继续复用媒体执行器，最终采用时按真实连接写入画布。不得将编码器内部类别直接当作变更署名。
5. 画布归属以协作项目的来源列为准。文档修订、资产库日志、客户端任务各自保存真实来源。只保留一份生成来源，防止不同列不一致。
6. **并发等待计数在进程内存**：与 C1 限流一致，单进程部署够用。

## 接口与数据契约

- 本项扩展上层 [八项契约](../../roadmap.md)，不复制到子项。通过交付映射绑定，C1 交付记录保留。同步 `creative/external-agents` 及受影响的画布、角色卡、场景和助手行为规格，区分内置限制与外部条件。
- **OpenAPI 变更（`api/openapi.yaml`）**：
  - `GET /creative/documents/{id}/revisions` 新增可选 query `external_connection_id`（string）；
  - `CreativeDocumentActorKind` 枚举增加 `external_agent`；
  - `CreativeDocumentRevisionItem` 与 `CreativeDocumentRevision` 增加 `external_connection_id`（nullable string）和 `actor_display_name`（nullable string）；
  - 运行 `make generate` 更新 Go/TS 生成物。真实路由验证过滤与游标，不以单独的 404 作为隔离证据。
- 迁移按集成时下一个可用编号分配。当前 `develop` 已到 `0090_creative_image_document`。不得复用旧稿预留的 0086 或平行分支的 0090。先核对 `0064` 的外键和唯一键、`0072` 写入者、`0075` 运行与调用互斥、`0088` 求解类型、`0089` 终态触发器和画布协作的最终列名。生成来源列由协作线提供，C2 不重复迁移。
- 扩展约束前验证全部现有组合。保留历史摄影师、运行和系统记录，校验四种场景任务和三类来源；对外部任务加部分唯一索引。资产库保留原外键、回执上限和清理索引。新增外部请求和导图工作记录，具体字段见 Epic。对跨模块连接通过授权端口校验，不穿透查询。
- 先迁移并部署兼容读取，再启用。撤回时先禁止新受理，继续完成、清理和查询。存在外部来源、未过保留期的请求或新版本授权时拒绝破坏性回滚。日志只记录连接、工具、耗时、状态、错误编号和任务计数，不输出原始 URL、凭证、素材、Skill 正文和提示词。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/creativeagent/tool_registry.go`、`backend/internal/creativeagent/external.go`、`backend/internal/creativeagent/external_read.go` | 修改 | 对照注册、部署裁剪、授权检查、自检与读回修订 |
| `backend/internal/creativeagent/read_access.go`、`backend/internal/creativeagent/canvas_tools.go`、`backend/internal/creativeagent/image_tools.go` | 修改 | 主体、观察基线、画布与压缩采用 |
| `backend/internal/creativeagent/library_tools.go`、`backend/internal/creativeagent/library_journal.go`、`backend/internal/creativeagent/library_plan.go`、`backend/internal/creativeagent/library_cleanup.go`、`backend/internal/creativeagent/character_tools.go` | 修改 | 阶段守卫、空运行归属、收尾与建卡结果 |
| `backend/internal/creativeagent/scene_tools.go`、`backend/internal/creativeagent/scene_pose_tool.go` | 修改 | 无运行的说明构造、命令、求解与投影 |
| `backend/internal/creativeagent/web_image_tools.go`、`backend/internal/creativeagent/skill_runtime.go`、`backend/internal/creativeagent/catalog.go` | 修改 | 复用解析和输出，拆出外部预算与固定版本解析，更新正文边界 |
| `backend/internal/creativeagent/external_write.go`、`backend/internal/creativeagent/external_scene.go`、`backend/internal/creativeagent/external_tasks.go`、`backend/internal/creativeagent/external_import.go`、`backend/internal/creativeagent/external_skills.go` | 新增 | 外部适配、任务查询、导图处理及恢复 |
| `backend/internal/creativeagent/instructions/external.md`、`backend/internal/platform/httpapi/mcp_test.go`、`backend/internal/creativeagent/instructions_test.go`、`backend/internal/creativeagent/external_test.go` | 修改 | 指令、排除测试迁移、分类及同名能力对照 |
| `backend/internal/creativegeneration/agent.go`、`backend/internal/creativegeneration/product.go`、`backend/internal/creativecanvas/generation.go`、`backend/internal/creativecanvas/execution.go` | 修改 | 预检、稳定受理和执行归属 |
| `backend/internal/creativecanvas/scene_exports.go`、`backend/internal/creativecanvas/web_imports.go`、`backend/internal/creativeimageedit/agent.go` | 修改 | 导出、导入与采用时传递真实来源 |
| `backend/internal/creativedocument/registry.go`、`backend/internal/creativedocument/document.go`、`backend/internal/creativedocument/command.go`、`backend/internal/creativedocument/intx.go`、`backend/internal/creativedocument/history.go` | 修改 | 主体、历史游标、连接过滤 |
| `backend/internal/creativescene/agent.go`、`backend/internal/creativescene/jobs.go`、`backend/internal/creativescene/jobs_complete.go`、`backend/internal/creativescene/jobs_pose.go` | 修改 | 场景写入者、任务与冲突、求解及断开 |
| `backend/internal/creativemcp/handler.go`、`backend/internal/creativemcp/ratelimit.go` | 修改 | 目录选择、调用 ID、工具标注、并发等待 |
| `backend/internal/platform/oauth/store.go`、`backend/internal/platform/oauth/authorize.go`、`backend/internal/platform/oauth/token.go`、`backend/internal/platform/oauth/connections.go`、`backend/internal/platform/store/oauth.go` | 修改 | 授权版本、事务复核、批量展示名与撤销钩子 |
| `backend/cmd/server/main.go`、`backend/cmd/creative-worker/main.go`、`backend/internal/platform/config/config.go`、`backend/internal/platform/httpapi/mcp.go`、`backend/internal/platform/httpapi/oauth.go`、`backend/internal/platform/httpapi/router.go`、`backend/internal/platform/httpapi/creative_documents.go` | 修改 | 组合根、开放策略、完成准入与历史路由 |
| `backend/internal/platform/store/migrations/` | 新增 | 以届时空闲编号增加成对迁移与回滚防护 |
| `api/openapi.yaml`、`backend/internal/platform/httpapi/api.gen.go`、`frontend/src/api/schema.d.ts` | 修改 / 生成 | 修订过滤与展示字段 |
| `frontend/src/creative-canvas/agents/AgentsPage.tsx`、`frontend/src/pages/auth/consentRequest.ts`、`frontend/src/pages/auth/AgentConsentPage.tsx` | 修改 | 接入和授权页显示实际开放能力、数据去向和费用 |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx`、`frontend/src/creative-scene/SceneEditor.tsx`、`frontend/src/creative-scene/history.ts`、`frontend/src/creative-scene/panels/HistoryPanel.tsx`、`frontend/src/creative-scene/agentActivity.ts` | 修改 | 定位、署名、恢复与高亮 |
| `docs/dev/creative-mcp.md` | 修改 | 真实目录、前置条件、重试、降级、排错 |

## 验证与交付

| 验收 | 需要的证据 |
|---|---|
| AC-C2-1、AC-C2-8 | 真实数据库双连接，改 A 不放行旧 B，重启后后台落图来源正确，恢复与 Cmd+Z 不混身份。浏览器验证焦点、高亮、版本分组、过滤和恢复 |
| AC-C2-2、AC-C2-3 | 假供应商核对最后一笔余额时响应丢失、重放、同键异参、并发和执行发布冲突。预检前后核对执行、预算、回执、队列与节点计数 |
| AC-C2-4、AC-C2-9 | Go SDK 端到端验证三类句柄混查、原子归属拒绝、四类任务首包丢失和同键并发、超时、主动断开、凭据重放、迟到页面完成、旧会话重新授权与等待名额释放 |
| AC-C2-5、AC-C2-12 | 资产库阶段任意中断，推进测试时钟至收尾。角色卡多视图、来源、过期补丁、旧节点固定、被删除素材及跨账号引用 |
| AC-C2-6 | 假编码器覆盖无收益、采用竞争、超时、断开、进程退出与未采用候选回收 |
| AC-C2-7、AC-C2-14 | 四类客户端任务，用真实页面与假执行器覆盖等待、无 GPU、旧页面、重试、无改动、冲突、导出链接、画面复核与来源。姿态空补丁无新修订，回看不替代实际写入证据 |
| AC-C2-10 | 对照 33 项注册、三项外部专用能力、不同部署、C1 旧连接、受限状态的直接调用与实际目录。检查真实协议错误与含图返回，不仅检查 schema |
| AC-C2-11 | 在本子项 `discovery/research/host-runs.md` 记录两个 CLI 各两条完整流程，标明模型和版本、测试账号环境、费用及限制。公网两宿主单列 |
| AC-C2-13 | 假搜索与下载器，混合失败、重复键、预览超限、两连接同时预留、进程退出与租约过期、取消和清理 |
| AC-C2-15 | 六个内置 manifest 逐项检查。补本账号与他人版本、停用、资源越界、缺生成器和缺宿主浏览能力，验证正文无旁路 |

先做受影响包和前端定向测试。迁移、并发和去重使用真实容器数据库。跨包实现按项目门禁执行 `make check-go`、`make generate-check`，界面改动做对应前端及浏览器验证。技术检查与真实宿主记录分开。

## 未决事项

| 事项 | 影响与处理 | 最晚时点 |
|---|---|---|
| 画布协作交接 | 逐项确认来源、基线、本人撤销，按实际迁移顺序重核。并行的图像调整、视口、视频和场景装配以合入版本为准 | 相关工具开放前 |
| 宿主行为 | 现场核对首轮与等待时限、含图文本、重试键、依赖提示。记录能力缺口，不把未测项列为通过 | CLI 在 C2，公网在 Epic 整体验收前 |
