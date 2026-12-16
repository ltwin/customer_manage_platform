# Epic: canvas-collaboration-versioning

永久需求文档：本 Epic 的目标、边界和交付计划。整体方案见 [design.md](design.md)，目标契约见 [contracts.md](contracts.md)。项目 `.lti/contracts/` 记录当前已交付事实。

## 目标

彻底重构并治理创意空间画布系统（以 2D 创作画布为核心，并同步收口 3D 场景编辑器残留同步缺口）的状态管理、增量同步、并发控制与人机协同体系，将 2D 画布从「IndexedDB 日志兼渲染源 + 全图写事务 + 写后全量重拉」的旧底座升级为对标市面主流的 **Local-First 中心化增量协作架构**（借鉴同仓 3D `SceneSession` 范式，不盲目引入全量 P2P CRDT），实现：

1. **单窗口零伪冲突、顺滑交互与空闲静默（C1 + `839cfe86` 止血已完成，C2/C3 架构根治）**：在 C1 止血已引入 600ms 防抖、提示词临时确认桥与 IDB 合并落盘的基础上，通过 C2/C3 根除「每次自动保存构造全画布读集、后端加载全图、写后依赖全量 `GET` 收敛」的底座成本：前端以内存归一化 Store 驱动局部渲染，IndexedDB 退回纯恢复 WAL；服务端对常规自包含写入（如引用未变的提示词保存、纯改标题、无派生副作用的顶层位移）返回有界完备回执并由前端原位合入本地 `base`，配合白名单 2-bit 掩码回声感知 SSE 免除多余全图 `GET`；空闲期间 SSE 保持注释心跳静默，同时完整覆盖角色资产、执行态、文档摘要、场景任务与后台工具卡的刷新通知。
2. **2D 画布细粒度并发协作、准确归因与有界快路径（C2）**：去除无关操作互相阻塞的全画布粗粒度 `topology_revision` 强互斥，解耦节点元数据（`meta`）、内容版本（`data`）、提示词（`prompt`）与系统高度自适应冲突域，补齐破坏性子树操作的显式成员与三态草稿保护及严格安全的旧客户端兼容；以 `creative_changes` 为单一权威归属源并在 `creative_node_executions` 持久化来源（确保跨进程重启后后台发布不丢来源），让 409 冲突精准归因；同时落地不扫整图的三路径 `save_prompt`、受 32 KiB 幂等表预算约束的有界回执与显式 `projection_mode`，以及白名单 2-bit 掩码回声感知 SSE（补齐角色资产通知生产端）。
3. **2D 前端 Local-First `CanvasSession` 统一写引擎与局部非阻塞裁决（C3）**：彻底剥离「IndexedDB `Journal` 当 UI 渲染源 + `WorkspacePage` 巨型同步组件 + 多通道割裂写入」的旧实现，重构为 `zustand/vanilla` 内存归一化 Store（细粒度 Selector 局部渲染，与 React Flow 活跃手势划清所有权）+ 统一 `CanvasSession`（收口图操作、提示词、图片编辑 `/apply`、生成受理与版本操作；支持 `{after: intentID}` 本机依赖链与编辑/入队基线冻结；`unknown` 持久化原信封并按传递依赖闭包释放发送槽）+ 纯恢复 `CanvasWAL`（全部发出请求发前落盘完整信封，经锁内认领协议平滑接管老 `Journal` 且与首页 `HomeComposer`/`ProjectsPage` 解耦）；对非语义冲突自动 rebase 自愈，真实语义冲突按传递依赖闭包局部暂存并场景化裁决，无关节点照常保存。
4. **内外助手基线礼让与 3D 场景同步收口（C4）**：内置与外部助手（MCP）画布写工具基于逐目标观察基线 `based_on_revision` 礼让创作者（写 A 返回的新水位不覆盖此前读到但未写的 B）、区分顺序推进与并行同域 CAS、返回经可读性与外发同意过滤的冲突详情与变更摘要；同步收口 3D 场景 `sync.ts` 的目标修订恢复闸门、安全集合多次 rebase 与按冲突单元修订归因。
5. **2D 画布个人撤销分离与助手本轮改动清单（C5）**：将 `Cmd+Z` 严格限定为仅撤销创作者本人改动（独立截取个人历史窗口，不被助手高频写入挤掉），并在助手面板提供与 3D 场景体验齐平的 2D 画布「助手本轮改动清单、节点定位、逐项恢复与一键撤销本轮」闭环（严守逐域链连续性与区间无他方插写保护，并覆盖直接提示词引用的 30 天持有与恢复授权复核）；同步收编替代草稿 `2026-10-16-canvas-undo-own-changes`。

## 范围与非目标

- **范围**：
  - 2D 创作画布前端同步底座全面重构（新增 `frontend/src/creative-canvas/state/` 承载 `CanvasStore` / `CanvasSession` / `CanvasWAL` / 统一 Mutation 与 Rebase 引擎；瘦身 `WorkspacePage.tsx`、`NodeGenerationPanel.tsx`、`CanvasView.tsx`、`ImageEditor.tsx` 等 UI 消费层；局部冲突裁决 UI 与个人撤销栈）；
  - 2D 创作画布后端并发域模型、命令校验、破坏性子树成员与三态草稿保护、结构操作局部 CAS、三路径 `save_prompt`、受 32 KiB 预算约束的有界原位合入回执、数据库迁移与多写入者署名（含 `creative_node_executions` 来源列）、`update_metadata` 省略字段语义修正、结构化 409 冲突明细、个人撤销边界、运行改动清单读取与恢复（`backend/internal/creativecanvas/`、`backend/internal/platform/creativegraph/`、`backend/internal/platform/httpapi/`、`api/openapi.yaml`）；
  - 实时推送心跳静默化（C1 已交付）与每订阅独立 2-bit 掩码回声感知失效载荷及角色资产通知补齐（C2：`backend/internal/platform/store/realtime_events.go`、`backend/internal/platform/realtime/`、`backend/internal/creativecanvas/events.go`、触发器迁移）；
  - 内置与外部助手画布写工具逐目标基线保护、变更摘要与权限一致的冲突回报（`backend/internal/creativeagent/`）；
  - 助手面板 2D 画布「本轮改动清单 / 逐项恢复 / 一键撤销本轮」卡片（`frontend/src/creative-canvas/editor/`）；
  - 3D 场景编辑器前端同步残留缺陷收口（`frontend/src/creative-scene/state/sync.ts`、`panels/ConflictPrompt.tsx`）。
- **非目标**：
  - 不将 2D 画布迁入 `creativedocument` 的 512 KiB 全量 JSON 快照表，坚持在现有关系型多表模型上原地演进；
  - 不引入去中心化 P2P CRDT（如 Yjs/Automerge）或跨账号多人实时光标协作，严格保持中心化 PostgreSQL 事务域（计费/版本/资产引用/Agent 工具）与 ADR-001 单账号隔离边界；
  - 不新增独立的 `GET /canvases/{id}/delta` 服务端增量视图拼装端点（常规自包含单窗口写由「服务端背书的有界回执原位合入 + 回声感知 SSE」免除多余全图 `GET`，复杂派生写与远端协作者变更继续复用权威快照 + 前端归一化 Store 结构共享局部更新）；
  - 不承诺无网冷启动可浏览完整离线画布（`CanvasWAL` 仅负责未保存草稿与在途/未知操作信封恢复）；
  - 不改造首页 `HomeComposer` 与 `ProjectsPage` 的项目级队列/草稿语义（仅将其与 2D 画布同步引擎彻底解耦并共享锁内迁移认领协议）；
  - 不修改 3D 场景既有的「删除遇层级变化需创作者确认」规格（`.lti/specs/creative/scene/spec.md`）与渲染指纹规则；
  - 不支持回滚已产生的外部生图/压缩计费或额度（本轮撤销仅恢复画布图状态、节点选择与新增/删除，不逆转已扣额度）；
  - 不新增 2D 画布全量历史版本时间线面板；不放开底层单次变更最多牵动 100 个受影响对象的事务护栏。

## 接口约定

本 Epic 的目标契约全部定义于 [contracts.md](contracts.md)，严格遵循「每批只向项目 `.lti/contracts/` 发布本批已实际交付验收的事实，不提前写入后续批次未实现能力」原则，由 5 个串行子项按交付批次落盘：

- **C1（已交付）**：`api: ADD 画布实时失效通知流`
- **C2（后端并发、三路径提示词、有界回执与回声感知 SSE）**：`data: ADD 画布并发版本域与变更归属`、`api: ADD 画布命令细粒度并发与结构化冲突`、`api: MODIFY 画布实时失效通知流`、`patterns: ADD 2D 画布对象级并发与服务端保护规则`
- **C3（2D 前端 Local-First 会话与恢复）**：`architecture: ADD 2D 画布客户端会话与恢复`
- **C4（助手礼让与 3D 同步收口）**：`api: ADD 助手画布基线写入与变更摘要`、`architecture: ADD 画布人机协同礼让与 3D 同步收口`
- **C5（2D 个人撤销与本轮改动清单）**：`api: ADD 画布个人撤销边界`、`api: ADD 读取运行的画布改动`、`api: ADD 恢复运行的画布改动`、`architecture: ADD 2D 画布个人撤销与运行恢复`

既有引用契约（本 Epic 不覆盖其正文）：`.lti/contracts/data.md`「通用文档」「场景文档」、`.lti/contracts/api.md`「读取运行的场景改动」「提交文档命令」、`.lti/contracts/glossary.md`「外部助手」「外部助手连接」、`.lti/specs/creative/scene/spec.md`。

## 验收标准

- **AC-1（单窗口零伪冲突、合法草稿保留与空闲静默 — C1 已交付）**：**WHEN** 创作者仅打开单个画布标签页（画布含失效 `@` 引用的旧提示词节点、空媒体节点、正在生成的节点与待编辑图片节点，且另有一节点存在真实输入但未提交的合法草稿），依次点选节点浏览（不输入任何内容）、等待超过 45 秒（3 次以上 SSE 心跳周期）、连续 3 次切换空节点画幅比例、执行图片编辑采用，并在网络乱序、页面切换隐藏/离线恢复或切换画布期间触发快照刷新，**THEN** 空闲期间 SSE 流仅发送注释心跳、不触发画布全量快照重拉，同时真实 `pg_notify`（含跨画布场景任务、后台工具卡片与文档变更）照常送达；切走未编辑节点不发送 `save_prompt`，合法在途草稿与重开后的真实草稿完整保留；整个过程 0 次幽灵写入与 0 次单窗口自冲突；并发读取返回乱序、隐藏/离线/失败、切画布晚到响应均不污染当前画布态；复制浏览器标签页不会在 Web Lock 上无界阻塞。
- **AC-2（无干扰并发、三路径提示词、有界回执与回声感知 SSE — C2）**：**WHEN** 同一画布上创作者与助手并发编辑无交集节点/连线；在后台生成期间仅改标题（保留 `intent`）并拖动节点；在 50/500 节点画布上提交空引用保存、非空等价引用保存（含引用内容在两次保存之间被撤权）、32,000 个多字节汉字长提示词 + 8 KiB 参数 + 50 引用保存、100 对象批命令与旧幂等回执重放；以及并发触发纯画布写、角色资产移入回收站、后台执行/发布、文档摘要、场景任务、后台工具卡与权限变更并存在双订阅/重连，**THEN** 无交集操作双成功，改标题不阻断生成发布，基于 `non_auto_fit_placement_revision` 的纯系统高度自适应不撞纯位移（而手动仅改高度 `resize`、超长图缩宽或 `reparent` 必拒合并）；空引用/非空等价引用 `save_prompt` 不扫描整张画布且非空等价引用仍必拦截已撤权内容或失效源节点；合法长中文提示词与 100 对象批次绝不因 32 KiB 幂等回执上限回滚，超预算或不可完整投影操作显式返回 `projection_mode = "snapshot_required"`，旧回执原样重放；每订阅独立 2-bit 掩码使两个浏览器互不偷清 `full`，角色资产移入回收站/后台执行/文档/任务均送达 `scope = "full"`，老客户端忽略 `data` 兼容无回归。
- **AC-3（破坏性子树与三态草稿保护、旧客户端防静默覆盖与结构化归因 — C2）**：**WHEN** 创作者删除或解组包含嵌套子组 H 的分组 G 而助手刚在 G 或 H 内新增节点、修改待删节点标题/正文或首次创建无引用提示词草稿；或按「`meta=data=1` → 改内容变 `meta=1,data=2` → 另一方改标题变 `meta=2,data=2` → 旧客户端以 `expected_data=2` 改名」及「他方改名(10) → 他方改内容(11) → 旧客户端仅凭 `move_node` 回执拿到 `data_revision`（期间无 `GET`）再改名」两类反例提交；或客户端提交破坏性命令同时省略 `expected_member_ids` 与 `expected_topology_revision`；或 100 对象批发生超过 50 项冲突；或后台异步发布经历进程重启后落盘，**THEN** 服务端基于预期子树成员、保护域版本及三态 `prompt_revision`（含 `null` 断言无草稿与单调 `prompt_revision`）拒绝误删与静默覆盖；两类旧客户端改名反例因 `meta_updated_canvas_rev != 0` 必返回 409 而非 200；双重缺参破坏性命令必被拒绝；超 50 项冲突显式返回 `truncated: true` 且整批 `auto_rebase_safe: false`；30 天日志超期归因显式标为 `actor_kind: "unknown"` 不伪装 `photographer`；异步生成发布跨重启仍从 `creative_node_executions` 保留真实来源运行/连接，不再统一误报「内容已被其他窗口修改」。
- **AC-4（2D 前端 Local-First `CanvasSession`、等价原位合入、非阻塞 `unknown` 与局部裁决 — C3）**：**WHEN** 创作者在真实浏览器中对 50 节点画布执行中英文连打（含 IME 组合输入）、在途删空、切节点续存、指针拖拽/缩放（含拖拽中收到远端改标题与远端删节点）、网页图片编辑（区分 render 与 `/apply`）、发起生成（`POST /executions`）、版本切换/远端删非主版本，以及在节点 B 开始编辑/删除且在发前助手落盘同字段修改或节点 B 陷入 `unknown` 阻塞，同时对独立节点 C 持续编辑并验证双标签页/StrictMode/老 `Journal` 迁移与首页 `/projects`，**THEN** 初始加载后、无并发 `full` 的服务端背书 `in_place` 常规写原位推进规范化 `base`（结果与同水位 `GET` 完全等价）并由回声感知 SSE 跳过多余全图 `GET`，迟到回执不反向覆写，同修订 `full` 必触发晚于该帧的新鲜读；输入与指针手势零回退零卡顿（未变节点卡片零额外 React commit、拖拽结束单次提交、零 `contentEditable` 翻转、零单窗口假红框）；所有发出请求发前落盘冻结信封，锁内认领接管老 `Journal` 且双库探测标签页锁、首页 `/projects` 零回归；节点 B 因基线冻结与 `{after: intentID}` 依赖链准确检出 409 或隔离 `unknown`，仅 B 及其传递依赖闭包暂存，独立节点 C 照常编辑并保存，非语义冲突自动 rebase（≤ 3 次），真实语义冲突按场景提供裁决。
- **AC-5（内外助手逐目标基线礼让与 3D 场景同步收口 — C4）**：**WHEN** 助手在修订 40 读取节点 A 与 B（含分页读取），创作者在 41 修改 B，助手先改 A 成功拿到回执 42 后再尝试修改 B（以及同运行顺序改 A、并行同域改 A、幂等重放与无文本外发权时的冲突）；以及 3D 场景遇到版本跳跃、安全集合连续冲突与多写入者冲突，**THEN** 助手改 A 的 42 回执仅推进 A 已写域的观察基线、不放行基于旧观测修改已被创作者改动过的 B（必返回经 `access.readable`/外发同意过滤的结构化冲突与变更摘要），并行同域写仍受 CAS 保护；3D 场景队列以「已接受快照修订 ≥ 回执修订」为恢复发送闸门、支持安全集合冲突多次 rebase（严守 `remove_objects` 确认规格），并按冲突单元对应修订解析真实写入者署名。
- **AC-6（2D 画布个人撤销隔离 — C5）**：**WHEN** 助手在画布上连续执行超过 100 次操作（含新建节点 A、修改节点 B 标题），此前创作者移动了节点 B 并新建了节点 C，另有一节点 D 在创作者移动后被助手或外部助手再次移动，此时创作者连续按 `Cmd+Z` 或旧客户端直接调用撤销接口指定助手/外部助手的 `change_id` 或包含他方条目的 `change_group_id`，**THEN** 个人撤销历史独立按 `photographer` 先过滤再截取 100 条，不被助手 100+ 次写入挤出窗口；撤销目标在按键入队时固定并基于最新对象版本冻结读集，单次按键只撤一个本人步骤；节点 D 因同域头部被他方推进而被跳过并准确提示来源（外部助手不误导向内置清单），过期明确提示过期；直接撤销非本人 `change_id` 或含非本人条目的 `change_group_id` 被服务端以 409 `creative_undo_forbidden` 拒绝；切换点前存量历史平滑兼容撤销，切换点后缺作者写入失败。
- **AC-7（2D 画布助手本轮改动清单与连续性安全回退 — C5）**：**WHEN** 助手在一轮运行中（含同步工具写与该轮触发、跨进程重启后落盘的后台生成）对 2D 画布新增节点 A、删除节点 E、修改节点 B 的标题与提示词、先改节点 C 后创作者在运行中途修改 C 又撤销回原值（或保留修改）随后助手再改 C、并在运行结束后创作者修改节点 D，以及恢复涉及首次创建草稿删后重建与直接内容引用被撤权，**THEN** 清单准确呈现净改动（本轮新建且本轮删空且无残留依赖自动折叠），存活节点可定位高亮，已删节点 E 展示原名/父组/恢复预览；节点 C（无论中途插写后是否又撤销回原哈希）与节点 D 均因区间内存在非本轮同域写入被自动标为 `blocked`；「恢复这一处」准确恢复 B 的标题与提示词（依赖单调 `prompt_revision` 不与删后重建碰撞），直接内容引用受 30 天持有保护且恢复时复核 `RequireUsable`（已撤权标为 `content_unavailable`）；整批恢复遵守单事务 100 受影响对象护栏，幂等并记为创作者新变更，不退回已扣生图额度。
- **AC-8（契约、跨线兼容、隔离与真浏览器回归门禁 — 全周期）**：**WHEN** 全部子项完成集成并运行契约、兼容、权限、自动化与真实浏览器交互门禁，**THEN** `api/openapi.yaml`、Go/TS 生成物及内外助手工具 schema（修订号统一十进制字符串、错误码与真实实现逐项对齐）零漂移（`make generate-check` 通过）；旧客户端请求兼容、老 SSE 客户端兼容、旧幂等回执原样重放、`schema_version = 1 & 2` 历史双读与滚动切换、跨账号 `run-changes` 404 隔离、无内容外发权时的冲突摘要过滤以及 `creative-mcp-server` 双向对齐的外部署名衔接均验证通过；领域包不导入 Gin，受影响后端、前端与真实浏览器交互 E2E 门禁全部通过。

## 交付路线

见 [roadmap.md](roadmap.md)；按可验证成果拆为 5 个串行子项（**C1 已结案** → **C2 → C3 → C4 → C5**），每批独立验收并仅向项目全局契约合入本批已实现事实。

## 决策记录

- **2026-12-04（Owner 拍板）**：立项为 1 个串行 Epic，收编并替代草稿 `2026-10-16-canvas-undo-own-changes`，且让无数据库迁移的单窗口止血与 SSE 静默化（C1）率先独立合并见效。
- **2026-12-04（Owner 拍板）**：本期一并交付 2D 画布「助手本轮改动清单、逐项恢复与一键撤销本轮」接口及助手面板卡片，与 3D 场景 `SceneRunChanges` 体验拉齐。
- **2026-12-04（Owner 拍板）**：同节点同字段真实语义冲突采用局部非阻塞裁决（仅暂存冲突对象及其传递依赖闭包、不锁整张画布、明确署名并按冲突场景提供对应裁决），不采用自动静默覆盖策略。
- **2026-12-04（架构定调）**：2D 画布在现有关系型 `creativecanvas` 多表存储上原地升级并发与归属模型，不迁入 `creativedocument` 的 512 KiB 全量快照表。
- **2026-12-05（基线 v2 修订）**：经独立源码复核，确立 C1 回归空闲静默心跳、C2 以 `creative_changes` 为单一归属权威源并解耦 `actor_kind` 与来源、C3 编辑/入队冻结基线与单发送槽传递依赖隔离、C4 复用服务端逐域链连续性校验与逆变换引擎。
- **2026-12-07 / 2026-12-08（基线 v3 架构重构草案及 `codex xhigh` 评审修订，待 Owner 批准）**：在完成 C1 止血热修（`839cfe86`）后，启动对标主流的 Local-First 中心化增量协作重构（C2 → C3 → C4 → C5），并经 `codex`（`gpt-6.2-astra` / `xhigh`）对照全仓源码评审吸收 3 项 P0、6 项 P1 与多项 P2 修订：① 遵循 `creative_operation_receipts` 32 KiB 数据库硬上限改为**有界回执 + 服务端背书 `projection_mode`**，旧回执原样重放兼容；② 废除 `meta == data` 反例改用画布水位比较，补齐破坏性命令双重缺参必拒、三态 `prompt_revision` 与单调 `creative_graph_identities.prompt_revision`；③ `save_prompt` 明确拆为「空引用 O(1) / 非空等价 O(k) 必查授权与存活 / 引用变更全图校验」三路径，历史支持 `prompt_changes[]`（0..N）与直接引用 30 天持有/恢复授权复核；④ 补齐角色资产 `creative_assets` 窄条件 `full` 触发器、后台写清空 `last_operation_id`、每订阅 `realtimeHub.mu` 内独立 2-bit 状态及客户端严格水位/同修订 `full` 消费规则；⑤ `creative_node_executions` 持久化来源运行/连接防重启丢归属，`creative_graph_identities` 增加 `non_auto_fit_placement_revision` 实现 O(1) 系统高度合并；⑥ `CanvasSession` 显式收口生成受理、图片编辑 `/apply`、复用 3D `{after: intentID}` 依赖链、非阻塞 `unknown` 释放发送槽、全部发出请求发前落 WAL 与锁内认领式迁移，并明确 React Flow 活跃手势所有权；⑦ C4 修正逐目标观察基线（改 A 不覆盖未改 B），C5 补区间无他方同域写入拦截（防修改再撤销逃逸）；⑧ LTI 契约按批次严格只发布本批已实现事实（C2 `MODIFY` 既有 SSE 契约，C3/C4/C5 各自独立增量发布架构契约），并与并行 `creative-mcp-server` 线双向对齐。
