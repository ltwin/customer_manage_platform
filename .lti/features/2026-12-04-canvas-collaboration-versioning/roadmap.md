# Roadmap

本 Epic 采用 **serial（串行）** 交付策略，按可验证的业务成果拆分为 4 个递进子项。每个子项完成后都对应一组端到端可观测的交互态/系统态成果，且后续子项依赖前序冻结的数据/API 契约。

## 子项

### C1：`canvas-sync-stabilize` — 单窗口止血与 SSE 心跳静默化

- **可验证成果**：创作者单窗口打开画布浏览节点、等待 15 秒 SSE 心跳、空节点连续切换画幅比例、使用网页图片编辑或保留合法未提交草稿时，不再发生无操作幽灵自动保存、不再因 `reload()` 假等待/乱序响应或绕过投影触发自身 409；空闲画布不再每 15 秒全量重拉，且既有跨画布场景任务认领、后台工具卡片与文档摘要通知完全不受影响；复制浏览器标签页不再在 Web Lock 上无界阻塞。
- **边界**：
  - 做：修复 `NodeGenerationPanel` 渲染期 `cleanMentions` 误判脏状态与卸载静默保存、修复 `pickReferences` 过期闭包、区分陈旧草稿与合法未提交草稿；升级 `useCanvasSnapshot.reload()` 解决在途合并、响应乱序、页面隐藏/离线/失败与切换画布旧请求晚到；收紧 `outbox.ts` 的 `projected()` 真值边界并统一单窗口确认规则（覆盖 `fitEmptyNode`、`select_version`/`delete_version`、`reuse_version_prompt`、网页图片编辑器 `imageEdit.ts`、媒体/角色卡 `add_node(asset)`、`connect_reference`、`replace_content`）；改进 `SaveQueue` 跨画布恢复入口（不隐藏占槽任务）与 `unknown` 态启动自查；修复复制标签页共享 `tabID` 锁竞争；修复 `realtime.go` + `creativecanvas/events.go` 15 秒心跳无条件 `drain()` 推送 `invalidate`，回归 OpenAPI 既有空闲注释心跳语义（标签页切回前台按需补刷）。
  - 不做：数据库表结构迁移、心跳 SQL 水位轮询或 `scope: "document"` 路由过滤、后端 `topology_revision` 并发策略修改、前端基线冻结/自动 rebase/局部冲突队列重构、个人撤销分离。
- **依赖**：无（首个子项，可在 Epic 批准基线 v1 后立即开工并最先合入 `develop` 止血）。
- **消费设计**：`design: 架构设计`、`design: 关键机制`（SSE 空闲心跳静默化与单窗口统一确认规则）。
- **交付契约**：`api: ADD 画布实时失效通知流`。
- **验收责任**：完整承担 Epic **AC-1**，及 **AC-7** 中 C1 涉及的 OpenAPI/门禁部分。

---

### C2：`canvas-concurrency-and-actor-foundation` — 2D 画布细粒度并发底座、结构化冲突与多写入者署名

- **可验证成果**：2D 画布上无交集节点/连线的并发结构编辑不再互相报 409；生成等待期间仅改节点标题（保留原有 `intent`）不再导致生成结果被判 `conflicted`；破坏性删除/解组对嵌套子组与被保护域变更可靠拦截；严格仅改高度的媒体自适应不再撞纯位移操作，而 `resize`/`reparent` 或超长图缩宽不被错误合并；所有画布写入均以 `creative_changes` 为单一权威源记录执行者与来源运行/连接，409 冲突响应携带精确对象、冲突域与真实写入者，前端停止误报「内容已被其他窗口修改」。
- **边界**：
  - 做：数据库迁移（`creative_nodes.meta_revision`、`creative_graph_identities.meta_revision` 与轻量域级 `last_change_ids`、`creative_changes` 的 `actor_kind`/`source_run_id`/`source_external_connection_id`/`change_reason` 与 `prompt_change` 快照、`creative_node_prompt_drafts.last_change_id` 及存量回填）；`creativegraph.NodeFields` 五域拆分与「先双读 `schema_version = 1 & 2`、再切写 v2」兼容（切换点前 v1 历史保持原整域保守撤销）；去除新版细粒度请求的全局 `topology_revision` 强互斥（旧客户端未带新保护字段时保留保守门禁，同步放宽 `single_commands.go` `AddNode`），补齐破坏性子树命令（`remove_nodes`/`ungroup_nodes`/`duplicate_selection`）的预期成员与保护域校验、保留编解组/重挂祖先坐标系与最终 DFS 无环校验；修正 `update_metadata` 省略 `intent` 保留原值及旧客户端改名安全回落（仅 `meta_revision == data_revision` 时允许）；修复 `expandGroups()` 零位移误加兄弟读集并在 `publish.go` / `image_edit.go` 补齐 `expandGroups()`；实现区间严格的纯高度 `auto_fit_size` 位移无冲突合并；全链路写入口（含 `scene_exports`、`web_imports`）传入显式执行者与来源；构建结构化 `CreativeCanvasConflictDetails` 409 载荷并在快照 `changes` 透出署名；更新 `api/openapi.yaml` 并提交 Go/TS 生成物；前端消费结构化 409 替换失实文案。
  - 不做：前端编辑/入队时基线冻结、自动 rebase 与非阻塞局部冲突队列重构（C3）；助手工具基线参数改造（C3）；个人撤销独立窗口/拦截与本轮改动清单接口/UI（C4）。
- **依赖**：依赖 C1 结案并合入 `develop`。
- **消费设计**：`design: 领域模型与业务规则`、`design: 架构设计`、`design: 技术选型`、`design: 关键机制`、`design: 数据与存储设计`。
- **交付契约**：
  - `data: ADD 画布并发版本域与变更归属`
  - `api: ADD 画布命令细粒度并发与结构化冲突`
  - `patterns: ADD 2D 画布对象级并发与人机协同规则`
- **验收责任**：完整承担 Epic **AC-2**、**AC-3**，以及 **AC-7** 中数据迁移、旧请求/v1 历史兼容、账号隔离与 OpenAPI 生成门禁。

---

### C3：`canvas-collab-rebase-and-scene-sync` — 基线冻结、局部传递隔离、助手礼让与 3D 场景收口

- **可验证成果**：创作者与助手在同一 2D 画布高频并行工作时，前端在编辑/入队时冻结基线（杜绝发送前被 SSE 刷新覆盖导致的静默 200 覆写），对非语义冲突自动 rebase 自愈，不因助手高频写入出现防抖饥饿；仅在真实语义冲突时，单发送槽队列将受冲突批次及其传递依赖闭包局部暂存并弹出场景化裁决（覆盖基于展示版本、目标已删提供保留草稿），无关独立意图照常落盘；内置与外部助手改画布基于 `based_on_revision`（十进制字符串）校验并礼让创作者，顺序写推进到回执修订、并行同域写仍受 CAS 保护，且冲突内容遵守既有可读性与外发同意权限；3D 场景同步队列以「已接受快照修订 ≥ 回执修订」控制恢复发送、放宽安全集合 rebase 上限并按冲突单元修订归因。
- **边界**：
  - 做：2D 前端在编辑开始/入队时冻结语义目标、期望域版本、删除闭包与撤销目标 `change_id`；保留单持久发送槽，为每个原子意图维护真实读写/产出对象集并实现传递依赖闭包暂存与独立意图越过发送、分类自愈 rebase（上限 3 次）、取消快照刷新重置防抖、落地按冲突场景区分的局部非阻塞裁决 UI；升级 `backend/internal/creativeagent/canvas_tools.go`（及外部助手共用核心）引入 `based_on_revision` 基线冲突检查、每页 `read_canvas` 修订、`changes_since_last_write` 与权限一致的冲突摘要（回执重放先于基线检查）；修复 3D 场景 `sync.ts` 恢复发送闸门、安全集合冲突多次 rebase（保留删除遇层级变化需确认规格）与按冲突单元修订解析写入者署名。
  - 不做：2D 画布个人撤销栈隔离与助手本轮改动清单接口/卡片（C4）。
- **依赖**：依赖 C2 冻结并交付的多写入者署名、结构化 409 与细粒度并发底座。
- **消费设计**：`design: 架构设计`、`design: 关键机制`（基线冻结与传递依赖隔离状态机、助手基线礼让机制、3D 同步缺口收口）。
- **交付契约**：
  - `api: ADD 助手画布基线写入与变更摘要`
  - `architecture: ADD 画布人机协同与同步架构`
- **验收责任**：完整承担 Epic **AC-4**，及 **AC-7** 中内外助手工具 schema 与外发权限边界验收。

---

### C4：`canvas-personal-undo-and-run-changes` — 2D 画布个人撤销栈分离与助手本轮改动清单

- **可验证成果**：创作者在 2D 画布按 `Cmd+Z` 严格只撤销本人操作（个人历史独立按 `photographer` 截取，不被助手 100+ 次写入挤掉；单次按键目标固定且服务端强制拒绝跨写入者撤销）；助手每轮改过 2D 画布后（含该轮触发的后台生成结果或失败前已提交效果），助手面板呈现「本轮画布改动清单」卡片，存活节点支持定位高亮、已删节点展示原名/父组预览，逐项「恢复这一处」与顶部「恢复可恢复的 N 项（保留 M 项）」均受逐域链连续性保护（绝不抹掉运行中途或运行后创作者修改），并遵守既有内容授权与单事务 100 对象安全护栏。交付后正式替代旧草稿 `2026-10-16-canvas-undo-own-changes`。
- **边界**：
  - 做：2D 画布快照个人历史查询改为先按 `actor_kind = 'photographer'` 过滤再 `LIMIT 100`；服务端撤销/重做校验归属（拒绝非 `photographer` 返回 409 `creative_undo_forbidden`，过期沿用既有 `409 creative_operation_expired`）；前端个人撤销栈固定目标、区分同域冲突跳过与过期提示（对外部助手不误导向内置清单）；复用服务端逐域链连续性与逆变换引擎实现 `GET /api/v1/creative/canvases/{id}/run-changes`（含中途插写拦截、新建节点防误删、提示词与内容版本恢复规则、耦合依赖组、影响对象数与 100 对象超限提示）及 `POST /commands` 的 `restore_run_changes` 幂等命令（沿用 `validateContent` 授权语义）；前端助手面板新增 2D 画布本轮改动清单组件（对齐 `AgentScene.tsx` 范式，随画布变更及后台任务完成刷新）；同步关闭/归档替代旧草稿 `canvas-undo-own-changes`。
  - 不做：2D 画布通用历史时间线；放开底层 100 受影响对象单事务上限。
- **依赖**：依赖 C2 的 `creative_changes` 单权威归属与提示词快照，以及 C3 稳定的基线冻结与人机并发队列。
- **消费设计**：`design: 领域模型与业务规则`、`design: 关键机制`（个人撤销隔离与统一逆变换/运行改动清单保护规则）。
- **交付契约**：
  - `api: ADD 画布个人撤销边界`
  - `api: ADD 读取运行的画布改动`
  - `api: ADD 恢复运行的画布改动`
- **验收责任**：完整承担 Epic **AC-5**、**AC-6**，及 **AC-7** 全部最终收口。

---

## 旧草稿与并行线衔接安排

- **旧草稿 `2026-10-16-canvas-undo-own-changes`**（`draft`、`decisionsPending: true`）：核心需求已被本 Epic 的 C2（归属迁移）与 C4（个人撤销独立窗口/隔离与助手本轮改动清单）完整吸收；在本 Epic 激活为基线 v1 后，由 Owner 确认关闭/作废旧草稿的时机（即刻作废或待 C4 结案标记替代）。
- **并行线 `2026-10-21-creative-mcp-server`（C2 `2026-10-23-mcp-write-generate`）**：当前 MCP 外部门面仅开放 6 个只读工具；本 Epic C2 预置 `external_agent` 与 `source_external_connection_id` 归属列，且两条线约定在开放外部助手 2D 画布写工具前必须先具备归属列，防止无署名外部写入在后续迁移中被误回填为 `photographer`；内外助手工具的 `read_canvas` / `edit_canvas` / `set_node_prompt` 修订号统一采用十进制字符串并共享同一核心校验。
