## creative/canvas: ADD 2D 画布五域并发、三路径提示词、有界回执与回声感知通知

2D 创作画布后端采用五域细粒度对象并发模型（`existence`、`placement`、`meta`、`data`、`relations`）与单调非负提示词代次（`prompt`），不再以全局 `topology_revision` 阻塞无交集的新增/连线等非破坏性操作。节点标题与意图（`meta`）与内容/版本（`data`）彻底解耦，`update_metadata` 省略 `intent` 时保留原值、显式传空串才清空；旧客户端省略 `meta_revision` 改名仅在 `meta_updated_canvas_rev == 0 && read_set.data_revision == node.data_revision`（自创建/迁移以来从未发生独立 `meta` 写入，后续内容写绝不重开回落）时允许安全回落，杜绝 `meta == data` 与 `move_node` 回执两类静默覆盖反例。纯位移操作通过按节点追踪的 `non_auto_fit_placement_revision` 实现 O(1) 系统纯高度自适应合并，而手动仅改高度缩放、超长图（`Height > 100000`）缩宽、重挂与父组派生扩容均推进各自水位并拒绝静默合并；分组扩容零位移不对兄弟施加读集要求，并在生成发布、图片编辑与媒体绑定后补齐父组包围盒。破坏性子树操作（删除、解组、复制子树）统一校验含嵌套子组的完整后代闭包、受保护域及三态 `prompt_revision`（`null` 明确断言无草稿），同时省略 `expected_member_ids` 与 `expected_topology_revision` 时必拒绝。`save_prompt` 按空引用 O(1)、按 `(Slot, Ordinal, Role, SourceNodeID, ContentRevisionID)` 规范等价的非空引用 O(k≤50) 必验源节点存活/端口/角色与 `RequireUsable` 授权、引用变更全图无环校验三条路径分流，并维护 `prompt_changes[]`（0..N）与两侧全部直接引用的 30 天持有；`reuse_version_prompt` 按单版本读取。全部写回执按 PostgreSQL `jsonb::text` 上界严守 24 KiB 软预算与 32 KiB 数据库硬上限，超预算时自动降级 `projection_mode = "snapshot_required"` 并返回 `omitted_reference_count` 准确总数；仅 4 类服务端证明纯顶层/无派生副作用的纯操作返回 `projection_mode = "in_place"`，升级前旧幂等回执按库中旧 JSON 形状重放、不补新字段。所有写入口以 `creative_changes` 为单一归属权威源并在 `creative_node_executions` 持久化来源运行/连接，409 响应携带结构化对象/域/真实写入者明细（覆盖已读目标遇墓碑 `existence` 冲突、超 50 项显式截断、日志超期诚实标 `"unknown"`），前端替换失实文案并在不安全/截断 409 时停止图片编辑自动重试。画布 SSE 失效流由 `realtimeHub` 为每个订阅独立维护 2-bit 作用域掩码，单事务返回向后兼容的 `{scope, canvas_revision, operation_id?}` 载荷，补齐角色资产窄条件 `full` 触发器并在全部后台写路径清空 `last_operation_id`。

### Scenario: 无交集并发、后台生图期间改名保留意图与按节点 O(1) 系统高度合并边界
- GIVEN 同一 2D 画布上存在节点 A、节点 B（正处于后台生图执行中且已有非空 `intent`）、节点 C（刚经历系统纯高度 `auto_fit_size`）以及节点 D（刚经历手动仅改高度 `resize_node`、超长图 `Height > 100000` 缩宽、`reparent_nodes` 或父组派生扩容）
- WHEN 两个写入者并发在无交集位置执行 `add_node`/`connect_reference`；在节点 B 生图期间提交仅含 `title`（省略 `intent`）的 `update_metadata` 后完成发布；再分别基于旧 `placement_revision` 提交节点 C 与节点 D 的纯位移 `move_node`
- THEN 无交集新增与连线均返回 200 成功；节点 B 改名保留原有 `intent` 且仅推进 `meta_revision`，后台生图发布正常以 `apply_state = "applied"` 落盘并保持父组包围盒一致；节点 C 纯位移凭 `expected_placement_revision >= non_auto_fit_placement_revision` 保留最新高度合并返回 200（`projection_mode = "snapshot_required"`）；节点 D 纯位移因水位已推进被拒绝并返回结构化 409

### Scenario: 破坏性子树完整闭包保护、三态草稿断言、双重缺参必拒与两类旧客户端改名拦截
- GIVEN 分组 G 内含嵌套子组 H 与待删节点 N（`G → H → N`），另有节点 M 经历「改内容 → 改标题」或「他方改名(10) → 他方改内容(11) → 旧客户端仅 `move_node` 拿到新 `data_revision`（无 `GET`）」
- WHEN 另一方在 H 内新增节点、修改待删节点或组 G 标题、或为 N 首次创建无引用提示词草稿后，创作者提交携带旧 `expected_member_ids` 或 `prompt_revision: null` 的 `remove_nodes`/`ungroup_nodes`；另提交同时省略 `expected_member_ids` 与 `expected_topology_revision` 的破坏性命令；以及旧客户端仅携带最新 `data_revision`（省略 `meta_revision`）提交对 M 的 `update_metadata`
- THEN 删除与解组均凭完整后代闭包与受保护域拦截并返回结构化 409（无并发时嵌套解组成功）；双重缺参破坏性命令返回 400 `validation_failed`；对 M 的两类旧客户端改名反例均因 `meta_updated_canvas_rev != 0` 返回 409 而非 200 静默覆盖

### Scenario: 三路径提示词保存、首次代次 0 序列化、PG 32 KiB 有界回执与旧回执重放
- GIVEN 500 节点画布中节点 P 存在未建草稿态、空引用草稿与非空引用草稿，画布还存在 402 节点/800 外部入边的复制场景，且库中保留升级前旧格式幂等回执
- WHEN 分别读取未建草稿快照、提交首次保存、空引用保存、规范等价非空引用保存（正常与内容撤权后）、引用变更保存、32,000 汉字 + 8 KiB 参数 + 50 引用保存、402 节点/800 外部入边与 100 节点 `duplicate_selection`，以及旧幂等键重放
- THEN 未建草稿节点快照返回 `object_states[].prompt_revision: "0"` 且首次保存日志完整非 `null`；路径 1/2 不加载整图且不执行全图 DFS，路径 2 内容撤权必返 403；路径 3 走全图无环校验并返回 `projection_mode = "snapshot_required"`；全部大回执严格满足 PG `octet_length(response::text) <= 32768` 零回滚，超预算时准确返回 `omitted_reference_count`；仅 4 类纯顶层/无派生副作用操作返回 `projection_mode = "in_place"`；旧幂等回执按库中旧 JSON 形状重放、不补新字段

### Scenario: 单一归属源、跨重启异步发布来源、墓碑 409、结构化冲突与每订阅 2-bit SSE
- GIVEN 两个并发浏览器客户端订阅同一画布 SSE，且内置助手发起了一次后台生图任务并在发布前模拟服务端重启
- WHEN 先后验证建连首帧握手、纯画布同步写、角色资产移入回收站/删除、后台生图重启后发布与 `checkpoint`/后台上传绑定、已读节点被删后再提交移动（对照从未存在 ID），以及超 50 项冲突截断与超期日志冲突
- THEN 两个订阅者首帧均为 `full` 且后续 2-bit 掩码独立互不偷清 `full`；纯画布写推送 `{"scope":"canvas","canvas_revision":"...","operation_id":"..."}`，角色资产变更与全部后台写（清空 `last_operation_id`）最终推送 `{"scope":"full","canvas_revision":"..."}`，空闲心跳保持静默不消费掩码；跨重启发布保留真实 `source_run_id`；已读节点遇墓碑返回 409 `existence`（从未存在 ID 仍返 404）；409 响应携带 `CreativeCanvasConflictDetails`（超 50 项 `truncated = true` 且 `auto_rebase_safe = false`，超期日志诚实返回 `actor_kind = "unknown"`），前端按结构化冲突提示真实来源并在不安全/截断 409 时停止图片编辑自动重试
