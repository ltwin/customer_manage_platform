<!-- 本 Feature 的目标契约，批准前为草稿，不代表项目当前已实现。正文以 2026-12-04 的项目契约为底并给出完整替换章节；其他活动 Feature（如 scene-agent-posing）也修订同一章节时，后合回的一方以当时的项目契约为底重写本条。 -->

## api: MODIFY 助手指令中的场景引用

### 用途与调用
- **用途**：摄影师在助手消息里按位置引用 3D 场景，也可以引用场景里的部分物件；同时在 3D 场景编辑视图内发起对话时经 `scene_context` 告知当前正在编辑的场景及提交时刻的视口渲染能力。服务端在创建运行时校验这些引用与渲染能力字段，把场景标题、物件名与服务端映射后的视口渲染环境摘要冻结成消息与运行输入快照，并据此告诉助手每处引用与当前视口环境。
- **消费者**：创意空间助手面板（`AgentPanel`）。外部助手（MCP）不使用。
- **调用**：`POST /api/v1/creative/conversations/{id}/runs`，`Idempotency-Key` 必填（须与 `operation_id` 一致）。请求体是创意写操作的通用信封 `{operation_id, client_created_at, payload}`，`payload` 为 `CreativeAgentRunPayload`。本节说明 `payload.instruction.instruction_segments[]` 中的 `scene_ref` 片段，以及 `scene_context` 的完整结构。
- **权限**：已登录，账号具备创意空间能力；会话属于当前账号；账号当前有效的外发同意必须覆盖 `canvas_metadata`，沿用「建运行与重试的外发准入」。引用的场景必须属于当前账号。

### 请求：`scene_ref` 片段
| 字段 | 类型 | 必传 | 可为 null | 说明 |
|---|---|---|---|---|
| `type` | string | 是 | 否 | 固定为 `"scene_ref"` |
| `document_id` | string | 是 | 否 | 场景文档 ID（`type_key = scene`）。不能为空 |
| `object_ids` | string[] | 否 | 否 | 引用的物件 ID，1…50 个，不能为空串，不能重复。上限按单个片段计算，同一场景的多个片段各自计。省略表示引用整个场景；传 `null` 或空数组算格式错误 |

- `scene_ref` 不能带 `text`、`skill_id`、`skill_version_id`、`content_revision_id`、`command`；其他类型的片段不能带 `document_id`、`object_ids`。显式空值也算传入字段。
- 片段按出现位置组成一条消息。同一个场景可以出现多次，每次是一个独立的引用。一次提交里不同的 `document_id` 最多 5 个。
- 不同提交之间不去重，也不合并。

### 请求：`scene_context`（扩展）
| 字段 | 类型 | 必传 | 可为 null | 说明与约束 |
|---|---|---|---|---|
| `document_id` | string | 是 | 否 | 「正在编辑的场景」文档 ID，不计入 5 个场景的上限 |
| `selected_object_ids` | string[] | 是（deprecated） | 否 | 最多 50 个。新前端固定传 `[]`，选中的物件改由 `scene_ref` 表达；传入非空时服务端按原规则在消息末尾追加 `scene_selection` 块并在运行输入里写明选中了哪些物件 |
| `render_capability` | `CreativeSceneRenderCapability` | 否 | 否 | 新增可选字段：提交时刻当前 3D 编辑器视口的渲染能力快照；省略表示未知/未上报（旧前端兼容）。显式传 `null`、使用大小写变体键或含未知字段返回 `400 validation_failed` |

共享结构 `CreativeSceneRenderCapability`（同时用于 `scene_context.render_capability` 与 `api: 完成场景客户端任务` 的 `render` / `export` 载荷，`additionalProperties: false`，键名精确区分大小写）：

| 字段 | 类型 | 必传 | 可为 null | 约束与说明 |
|---|---|---|---|---|
| `backend` | `"webgpu"` \| `"compatibility"` | 是 | 否 | 客户端当前渲染后端（WebGPU 正常模式，或 WebGL2 / WebGPU 兼容模式） |
| `max_texture_size` | integer | 否 | 否 | `1…65536`（px），设备最大 2D 纹理边长；省略表示未知；显式 `null` 拒绝 |
| `world_trace` | object | 否 | 否 | 实时 GI 世界空间层状态；工作台、非有效实时 GI 视图或未初始化时可省略；显式 `null` 拒绝 |
| `world_trace.state` | enum | 是（有 `world_trace` 时） | 否 | 取值：`"ready_full"`（屏幕外反射使用原始几何，探针使用代理）、`"ready_proxy"`（屏幕外反射也使用简化几何代理）、`"preparing"`（底座构建或探针预热中；仅 `scene_context` 视口快照允许，任务完成态禁止）、`"off_compatibility"`、`"off_device"`、`"off_disabled"`、`"too_large"`、`"failed"` |
| `world_trace.maps_over` | integer | 否 | 否 | `1…10000`，超出纹理数组层数或显存预算的贴图数量；仅当 `world_trace.state` 为 `"ready_full"` 或 `"ready_proxy"` 时允许传入（离屏渲染遇超限会按既有策略报错，故主要出现在视口诊断中），其他状态传入或显式 `null` 返回 `400 validation_failed` |

- 服务端仅依据白名单枚举与整数生成固定的中文视口环境摘要并冻结进运行输入，不拼接任何客户端自由文本。

### 成功响应
202，响应体与原来相同。消息体中，每个 `scene_ref` 片段在原位置变成一个 `scene_ref` 消息块：

| 字段 | 类型 | 必返 | 可为 null | 说明 |
|---|---|---|---|---|
| `type` | string | 是 | 否 | `"scene_ref"` |
| `scene.document_id` | string | 是 | 否 | 场景文档 ID |
| `scene.title` | string | 是 | 否 | 发送时的场景标题快照，最长 200 字；场景没有标题时为空字符串 |
| `scene.revision` | integer | 否 | 否 | 发送时场景的版本号。`scene_ref` 块必返；旧的 `scene_selection` 块不返 |
| `scene.objects` | array | 是 | 否 | 引用整个场景时为 `[]`；否则按请求顺序列出，0…50 项。`scene_selection` 块仍至少 1 项 |
| `scene.objects[].id` | string | 是 | 否 | 物件 ID |
| `scene.objects[].name` | string | 是 | 否 | 发送时的物件名，没有名称为空字符串；`missing` 为 true 时也为空字符串 |
| `scene.objects[].missing` | boolean | 否 | 否 | 为 true 表示发送时这个物件已经不在场景里；省略即 false |

- 运行的冻结输入里，每个 `scene_ref` 会在原位置写入一行说明，告诉助手引用了哪个场景、哪些物件。已删除的物件只给出物件 ID 和「已不在场景里」，因为服务端只读当前场景，拿不到它的原名。若请求带有 `scene_context.render_capability`，冻结的编辑器上下文附带服务端生成的固定中文视口渲染环境摘要（明确为当前视口状态）。之后重试，使用的是同一份冻结输入。
- 本轮输入预算按补齐后的引用说明计算，包括名称、ID、已删除提示和每条消息的开销。
- 被引用的场景也会加入「自上次写入后的变化」摘要的候选。同一提交里，引用和当前编辑场景的说明及变化摘要以同一版本为准。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `scene_ref` 缺少 `document_id`、`object_ids` 是 `null`/空数组/含空串/重复/超 50 个、带了其他类型片段字段、其他类型片段带了 `document_id`/`object_ids`；或 `scene_context.render_capability` 含未知字段、大小写变体键、非法枚举、越界 `max_texture_size`/`maps_over`、在非 `ready_*` 状态传 `maps_over` 或显式 `null` | 视为客户端缺陷，草稿保留 |
| 413 | `creative_context_limit` | 一次提交中不同的场景超过 5 个；或者补齐标题、物件名和引用说明后，整条消息超过消息长度上限（32 KiB，与现有的消息体上限相同） | 提示「一条消息最多引用 5 个场景」，或提示消息过长 |
| 404 | `not_found` | 场景不存在、属于其他账号、不是场景类型，或已进入回收站 | 提示「引用的场景已不可用，请重新选择」，草稿保留 |
| 403 | `creative_egress_required` | 缺少有效的外发同意，或其范围不含 `canvas_metadata` | 走现有的外发授权流程 |
| 409 | `creative_egress_revoked` | 账号撤回了外发同意 | 重新同意发送前说明 |
| 409 | `idempotency_conflict` | 公共约定：同一 `operation_id` 提交了不同载荷 | — |

以上新操作的校验失败都不会创建运行、不占用槽位、不写入消息。按公共幂等约定，用同一个 `operation_id` 重放时先判重：同载荷返回第一次的回执，异载荷返回 `409 idempotency_conflict`。

### 调用示例
```http
POST /api/v1/creative/conversations/ccnv_1/runs
Content-Type: application/json
Idempotency-Key: 6d2f0b8e-5c3a-4f1e-9b7d-2a1c0e9f8b7a
```
```json
{
  "operation_id": "6d2f0b8e-5c3a-4f1e-9b7d-2a1c0e9f8b7a",
  "client_created_at": "2026-12-04T10:00:00Z",
  "payload": {
    "model_key": "gpt-6.1-sol",
    "instruction": {
      "schema_version": 1,
      "instruction_segments": [
        {"type": "text", "text": "把"},
        {"type": "scene_ref", "document_id": "cwdoc_living", "object_ids": ["sobj_lamp", "sobj_key"]},
        {"type": "text", "text": "改成金属并按 8K 实时 GI 导出"}
      ]
    },
    "scene_context": {
      "document_id": "cwdoc_living",
      "selected_object_ids": [],
      "render_capability": {
        "backend": "compatibility",
        "max_texture_size": 4096,
        "world_trace": {"state": "off_compatibility"}
      }
    }
  }
}
```
消息体中对应的块（摘录，`sobj_key` 在发送前已被删除）：
```json
{"type": "scene_ref", "scene": {"document_id": "cwdoc_living", "title": "客厅", "revision": 12,
  "objects": [{"id": "sobj_lamp", "name": "落地灯"}, {"id": "sobj_key", "name": "", "missing": true}]}}
```
失败示例（非法 `render_capability` 枚举）：
```json
{"error": {"code": "validation_failed", "message": "参数不合法"}}
```

### 兼容与变更
- 场景引用的字段扩展：片段和块的 `type` 枚举支持 `scene_ref`；`CreativeAgentMessageScene` 含可选 `revision` 和 `objects[].missing`，`objects.minItems` 为 0（只有 `scene_ref` 块可能为空）；`scene_context` 新增可选 `render_capability`（`CreativeSceneRenderCapability`）。
- 旧前端：遇到 `scene_ref` 块会按未知块显示成通用引用 chip，不会崩溃；它提交的非空 `selected_object_ids` 或省略 `render_capability` 均照常处理。
- 发布与回滚顺序：后端须先于前端上线（因旧后端启用 `DisallowUnknownFields`）；回滚时前端须先于后端回滚。弃用的 `selected_object_ids` 等旧页面自然淘汰后另开 change 删除。

## api: MODIFY 完成场景客户端任务

### 用途与调用
- **用途**：渲染端提交任务结果（成功或失败）。服务端在同一事务里落结果、改终态并登记助手任务收尾条件。
- **调用**：`POST /api/v1/creative/scene-jobs/{job_id}/complete`，`Idempotency-Key` 必填（须与 `operation_id` 一致），外层为公共约定。
- **权限**：任务属于当前账号，`claim_token` 匹配，且租约未过期。

### 请求
`payload`：

| 字段 | 类型 | 必传 | 可为 null | 说明 |
|---|---|---|---|---|
| `claim_token` | string | 是 | 否 | — |
| `outcome` | `"succeeded"` \| `"failed"` | 是 | 否 | — |
| `error` | `{code, message}` | 失败时 | 否 | `code` 取值：`compile_error`、`compile_timeout`、`limit_exceeded`、`render_error`、`host_error`（宿主侧失败：媒体校验失败、WebGL 上下文丢失、代码加载失败、离屏贴图超限等）；`message` ≤ 4000 字符，会原样交给助手 |
| `bake` | object | `kind=bake_model` 且成功时 | 否 | 同现行契约（`{glb_upload_id, thumbnail_upload_id, manifest, module, faces}`） |
| `render` | object | `kind=render_view` 且成功时 | 否 | `{image_upload_id, scene_revision, render_capability?}`：暂存图片（JPEG，长边 1024），渲染端实际渲染的场景修订（不得大于当前修订），以及可选的 `render_capability`（`CreativeSceneRenderCapability`，见 `api: 助手指令中的场景引用`；已完成任务禁止 `world_trace.state = "preparing"`，显式 `null`、大小写变体键或非法值返回 `400 validation_failed`） |
| `export` | object | `kind=export_shots` 且成功时 | 否 | `{scene_revision, shots, effective_transparent_background?, render_capability?}`：实际渲染修订、图片清单、实际背景模式和可选的 `render_capability`（`CreativeSceneRenderCapability`，同 `render` 禁止 `preparing`；多镜导出汇总实际成功绘制的 `lit + realtime_gi` 目标中最严重的降级档位）。`shots` 的结构与 `api: 导出分镜` 相同，必须正好覆盖任务 `request` 的分镜（`marker_ids`）或摄像机（`camera_object_ids`）及导出方式；按摄像机导出时，每项 `shots[].frame`（省略按 `0`）必须与任务 `request.frame`（省略按 `0`）完全一致，按分镜导出时不得携带 `frame`。服务端在保存点内按 `api: 导出分镜` 的规则放置节点（位置、标题、`based_on`），放到任务 `request` 的画布和场景节点旁，写入者记为助手的 `run_id` |

### 成功响应
200：`{job_id, state, result}`，`result` 为按任务类型平铺的结果 JSON（见 `data: 场景客户端任务`）。`state` 为 `succeeded` 或 `failed`，`conflict` / `invalid_result` 分类同现行契约。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 请求外形不对：缺少与 kind 对应的结果字段、错误码非法、`export.shots` 与任务请求的分镜/摄像机、导出方式或按摄像机导出时的 `frame`（含缺省 0）不一致，或 `render_capability` 含未知字段、大小写变体键、非法枚举、越界值、`world_trace.state = "preparing"` 或显式 `null`。任务不变 | 修正 |
| 404 | `not_found` | 任务不存在或不属于当前账号 | 放弃 |
| 409 | `creative_state_conflict` | 任务已不是 `claimed`、令牌不匹配或租约已失效；或前台关联运行复查不通过（运行已结束，任务已取消） | 丢弃产物；任务会被重新认领、已过期或已取消 |
| 409 | `creative_upload_unavailable` | 暂存上传不存在、已过期或已被消费 | 租约仍有效时重新上传，用新的 operation id 重试 |
| 409 | `idempotency_conflict` | 公共约定 | — |

### 调用示例
```http
POST /api/v1/creative/scene-jobs/csjob_1/complete
Content-Type: application/json
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
```
```json
{
  "operation_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "client_created_at": "2026-12-04T10:01:00Z",
  "payload": {
    "claim_token": "tok_abc",
    "outcome": "succeeded",
    "render": {
      "image_upload_id": "ccup_1",
      "scene_revision": "12",
      "render_capability": {
        "backend": "webgpu",
        "max_texture_size": 8192,
        "world_trace": {"state": "ready_proxy"}
      }
    }
  }
}
```
成功响应示例（`result` 平铺对应分支）：
```json
{
  "job_id": "csjob_1",
  "state": "succeeded",
  "result": {
    "image_upload_id": "ccup_1",
    "content_revision_id": "ccrv_1",
    "scene_revision": "12",
    "render_capability": {
      "backend": "webgpu",
      "max_texture_size": 8192,
      "world_trace": {"state": "ready_proxy"}
    }
  }
}
```
失败示例（完成态误传 `preparing`）：
```json
{"error": {"code": "validation_failed", "message": "已完成的渲染任务不能上报 preparing 状态"}}
```

### 交互规则
- **背景模式校验、原子性与幂等**：沿用现行契约。按摄像机导出时的帧号核对与 `render_capability` 严格校验均在消费暂存图、创建节点与更新任务状态前执行，拒绝时任务不变且不消费上传。按公共幂等约定，重复 `operation_id` 先执行幂等回执判重（同载权重放、异载荷 `409`）。

### 兼容与变更
- 按摄像机导出的 `export.shots[].frame` 省略按 `0` 核对，与旧任务无 `frame` 字段保持兼容；若任务指定了非零 `frame` 而回报缺省或帧号不符，或任务未指定 `frame` 而回报非零帧，均返回 `400 validation_failed`。
- `render.render_capability` 与 `export.render_capability` 为向后兼容可选字段：旧渲染端省略时照常完成任务。发布时须后端先于前端上线；回滚时须先回滚前端并待新页面在途任务退出后再回滚后端，防止旧后端 `DisallowUnknownFields` 400 被渲染执行器转为 `failed/host_error`。

## api: MODIFY 助手场景工具的输入与写入结果

### `read_scene@1`（BREAKING）

| 字段 | 类型 / 必传 | 说明与约束 |
|---|---|---|
| `document_id` | string，必传 | 场景文档 ID |
| `frame` | integer `0…100000`，可选 | 替换已移除的 `shot` 参数（显式 `null` 返回拒绝）；指定后按该帧求值返回场景环境、曝光与物件状态（响应附 `at_frame`），省略时返回基础值 |
| `object_ids` | string[]，可选（≤ 200） | 只读这些物件的完整详情 |
| `include_code` | string[]，可选（≤ 3） | 附对应模型修订的代码 |

- 返回 `timeline.shots[]`（每项含 `id`、`name`、`frame`、`camera_object_id`、`camera_name`）与可选 `timeline.range`，作为助手定位分镜坐标的索引。
- 顶层 `animation` 返回场景级关键帧通道（有通道时返回）；物件详情（未退为 `brief` 且未被字节预算裁去时）返回 `animated` 通道路径列表及 `animation` 实际关键帧数据；对 `kind = "volume"` 的物件，实际返回的非 `brief` 物件详情（基础读取、按 `object_ids` 读取与带 `frame` 求值读取）返回完整 `volume` 参数（`shape`、`scatter_color`、`scatter_density`、`anisotropy`、`absorption_color`、`absorption_density`、`edge_falloff`、`cast_shadow`），`brief` 模式与非体积物件不含 `volume`。当结果超过工具返回字节预算时，优先保留目标帧求值结果与 `animated` 路径清单，按序裁剪 `code` → `objects[].animation` → 顶层 `animation` → 物件细节 → 尾部物件，并附明确截断说明（建议通过 `object_ids` 缩小范围，若单物件或顶层关键帧仍超预算则改用 `read_scene(frame=...)` 按需读目标帧求值）。传入已移除的 `shot` 参数或显式 `"frame": null` 返回 `creative_tool_refused`。

### `edit_scene@1`（BREAKING）

已获场景权限的调用者通过既有的场景文档 ID 和读取基线提交原子批次。普通写入需要 `based_on_revision`。单独撤回按现有撤回规则执行。已提交的同一步骤恢复时先按既有操作回执重放，不因升级后新参数校验把历史已成功步骤错判失败。工具说明仅保留硬参数契约、枚举、取值范围、互斥/缺省规则与内置目录（不嵌入内置 `load_skill` 引导，保持外部 MCP 复用洁净），场景级选型决策与经验数值指南由内置基础 3D Skill（`scene-fundamentals`）按需提供。

| 字段 | 可省略与含义 |
|---|---|
| `frame` | 可选整数 `0…100000`（替换已移除的 `shot`；显式 `null` 返回拒绝，不回落为全局写入）。传入时将本批 `update_objects`（原生支持 `transform`、`look_at`、`yaw_deg`、`visible`、`camera`、`light`、`pose`）、`set_environment`、`set_render` 中的可动画字段写入该帧关键帧；禁止同批执行全局结构操作（`add_objects`、`remove_objects`、`reparent_objects`、`set_instance_model`、`derive_model`、`add_shot`、`update_shot`、`remove_shot`、`revert_run`）或改动不可动画全局字段（如 `light.cast_shadow`、`sky.kind`、`render.engine`），也禁止与显式 `animation` 混用 |
| `preserve_frames` | 可选整数数组（≤ 200 项，每项 `0…100000`，显式 `null` 返回拒绝），仅允许与 `frame` 同时传入。在写入目标 `frame` 的同时，服务端按修改前对每个保护帧的求值结果自动锚定会被外推或插值波及的其他帧，确保这些其他帧的画面不变（同帧多分镜共享该帧人物与环境，仅各自绑定的不同摄像机属性独立）；**服务端不读取 `timeline.markers`，不产生 `timeline` 单元依赖或变更** |
| `add_shot` | `{id?, name?, frame, camera_object_id}`：纯分镜书签新增，`frame`（`0…100000`）与有效 `camera_object_id` 必填（允许同帧多个分镜）；移除 `copy_from`，绝不修改任何关键帧 |
| `update_shot` | `{id, name?, frame?, camera_object_id?}`：纯分镜书签修改，改绑 `camera_object_id` 须指向有效摄像机，改帧绝不搬移或修改任何关键帧 |
| `remove_shot` | `{id}`：纯分镜书签删除，绝不删除任何关键帧 |
| `add_objects.objects[].id` | 省略则服务端生成合法物件 ID；移除 `only_in_shot` |
| `parent_id`、`visible`、`locked`、`order` | 新增时分别默认根级、可见、未锁定和在同级末尾追加 |
| `transform` | 新增时缺省为原点、单位旋转、单位缩放，更新时只应用传入的分量。新物件使用 `look_at` 时须提供 `position` |
| `look_at`、`yaw_deg`、`transform.rotation` | 三者至多给一个。目标点是世界坐标，水平旋转是局部 Y 轴的角度 |
| `added_object_ids` / `added_shots` | 分别按输入顺序返回本次新增的物件 ID 与分镜 ID |

不传 `frame` 时可直接写全局结构、基础值（对已有通道的属性须同项 `animation.clear`，否则报错提示改用 `frame` / `animation` 或先清除通道）或经 `animation` 写任意多帧曲线。传入已移除的 `shot` / `only_in_shot` / `copy_from`、显式 `null`、缺失或互斥参数返回 `creative_tool_refused`，整批回滚。修订冲突和回执重放沿用既有语义；冲突响应 `conflicts[].current` 复用 `ObjectView`，对 `kind = "volume"` 物件同步返回完整 `volume`。

### `write_model@1`

目标保持 `add` 或 `replace` 二选一。新任务给非空 `code` 或可复用的 `base_content_revision_id`。冲突重试给 `retry_job_id`，与前两种来源及 `params` 互斥。参数错误在入队前返回具体提示。

### `render_view@1`

入参沿用 `data: 场景客户端任务` 的 `render_view` 请求结构。成功结果除既有 `image_revision_id`、`content_revision_id`、`scene_revision`、`width`、`height`、`exposure?` 外，当渲染端在完成回执中上报了渲染能力时，经前台等待与后台收尾器统一透传可选 `render_capability`（`CreativeSceneRenderCapability`）。

### `export_shots@1`

除既有的 `document_id`、`shots`（`marker_ids`）、`camera_object_ids`、`passes`、`transparent_background` 外，支持可选整数参数 `frame`（`0…100000`，默认 `0`，显式 `null` 返回拒绝）：
- `frame` 仅用于按摄像机导出（传 `camera_object_ids`，或场景无分镜且同时省略 `shots` 与 `camera_object_ids` 时）；凡解析后为按分镜导出（显式传 `shots`，或场景已有分镜且同时省略 `shots` 与 `camera_object_ids`）时携带 `frame`（含 `0`）均返回 `creative_tool_refused`。
- `transparent_background` 语义不变：显式传入 `true` / `false` 时覆盖本次 `clay`/`lit` 导出背景模式并写入 `based_on.transparent_background`；省略时跟随导出时刻的场景开关。
- 成功结果除既有 `status`、`scene_revision`、`change_id`、`nodes` 外，当渲染端在完成回执中上报了渲染能力时，经前台等待与后台收尾器统一透传可选 `render_capability`（`CreativeSceneRenderCapability`）。

## data: MODIFY 场景客户端任务

### 用途与存储角色
- **用途**：服务端派给创意空间页面（渲染端）执行的工作（烘焙模型、回看截图、导出），以及它的认领、租约、结果和来源助手运行。
- **存储**：表 `creative_scene_jobs`（PostgreSQL，本次不新增表或列，不迁移存量数据）。
- **角色**：权威主数据（任务状态）。产物本身在暂存上传或内容里，不在本表。
- **所有权**：`creativescene` 创建、过期、取消；渲染端经认领、续租、完成接口推进；`creativeagent` 经 `creativescene` 的终态端口读取任务结果，并前台在终态时继续运行，后台按「助手耗时工具任务与完成通知」发布结果。

### 结构与身份

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `id` | text | 是 | `csjob_<uuid>`，主键 |
| `account_id` | text | 是 | 账号隔离 |
| `document_id` | text | 是 | 目标场景 |
| `kind` | text | 是 | `bake_model` / `render_view` / `export_shots`（CHECK） |
| `request` | jsonb | 是 | 按 kind 定义，见下 |
| `state` | text | 是 | `queued`/`claimed`/`succeeded`/`failed`/`expired`/`cancelled`（CHECK） |
| `attempt` | integer | 是 | 从 0 开始，每次租约过期回到 queued 时加 1；达到 3 时不再回队，直接转 `failed`（`host_error`） |
| `claim_token` | text | 认领时 | 随机令牌，过期或终态时清空 |
| `editor_session_id` | text | 认领时 | 认领者标签页 |
| `lease_until` | timestamptz | 认领时 | 租约到期时间 |
| `deadline` | timestamptz | 是 | 创建时间 + 30 分钟 |
| `run_id` / `tool_call_id` | text | 助手创建时 | 关联运行与工具调用；摄影师发起的导出为 null |
| `result` | jsonb | 终态时 | 见下 |
| `created_at` / `updated_at` | timestamptz | 是 | — |

`request`：
- `bake_model`：`{code, params, lib_version, name_hint, target, expected}`。
  - `target` 为 `{op:"add", object:{…}}`（新物件的名称、变换、父级等，字段同 `add_objects` 的条目，不含 `model`），或 `{op:"replace", object_id, scope:"this"|"all_instances", object_ids}`；`all_instances` 时 `object_ids` 是建任务时共用同一模型修订的全部实例，此后不再展开。
  - `expected`：建任务时冻结的替换目标内容单元版本（`{"object:<id>:content": rev}`）；`add` 为空对象，完成时按当时的 `objects` 版本写入。
- `render_view`：四选一（`marker_id`、`camera_object_id`、`viewpoint`、`preset`），加上 `frame`（可选整数 `0…100000`，默认 `0`；与 `marker_id` 互斥时以分镜帧为准）与 `mode`（`clay` 或 `lit`，缺省 `clay`）：
  - `{marker_id}`：按分镜当前帧与绑定摄像机渲染；
  - `{camera_object_id, frame?}`：按场景里的摄像机在 `frame` 帧渲染，画幅取摄像机的比例；
  - `{viewpoint:{position, target, focal_mm}, frame?}`：临时视点，4:3；
  - `{preset:"overview"|"top"|"front"|"side", frame?}`：按全部可见物件的包围盒自动取景，4:3（总览为斜上方 3/4 视角）。
  - `depth_of_field`（可选，默认 `false`）：`true` 时按这台摄像机的光圈和对焦渲染虚化，画面与白模导出同一套渲染（含 AO），长边仍为 1024。只能与 `camera_object_id` 或 `marker_id` 一起用，并且建任务时这台摄像机在目标帧求值后的 `depth_of_field` 必须为 `true`，否则工具直接返回错误、不建任务；渲染时按当时快照里的光圈和对焦，不再检查开关。缺省时全清晰。
- `export_shots`：`{marker_ids?, camera_object_ids?, frame?, passes, canvas_id, scene_node_id, transparent_background?}`。
  - `marker_ids` 与 `camera_object_ids` 二选一：传 `marker_ids` 时按各分镜帧号与绑定机位导出（不可带 `frame`）；传 `camera_object_ids` 时按 `frame`（可选整数 `0…100000`，省略缺省 `0`）求值导出（即使场景存在分镜亦可按摄像机 + 帧号导出）；两者皆省略时，场景有分镜则导出全部分镜，无分镜则导出全部摄像机（第 `frame` 帧）。`passes`：`clay` / `line` / `lit` 的子集，不重复。图片总数 ≤ 48（`api: 导出分镜` 的上限）。
  - `canvas_id`、`scene_node_id`：运行所在画布，以及该画布上这个场景的节点（有多个时取最早创建的）；建任务时确定，场景不在该画布上时不建任务。
  - `transparent_background`（可选布尔值）：助手调用 `export_shots` 显式指定本次导出的 `clay`、`lit` 是否使用透明背景（`line` 恒为白底），直接覆盖执行时场景快照的 `render.transparent_background` 而不改写场景文档，也不受其他标签页切换场景开关的影响；省略时渲染端按执行时刻场景快照的 `render.transparent_background` 出图。服务端在完成事务里以实际渲染修订和任务覆盖值核对渲染端回报的 `effective_transparent_background`。校验通过后，显式覆盖值原样写入导出节点的 `based_on.transparent_background`（见 `api: 完成场景客户端任务`、`data: 导出图来源`）。
  - 渲染端出图上传后，把图片清单随完成任务提交（`api: 完成场景客户端任务` 的 `export`），节点在完成事务里创建。任务没有成功，画布上就没有节点；同一任务最多一组节点。

`result`：
- 成功：`bake_model` 为 `{content_id, content_revision_id, object_ids, revision}`；`render_view` 为 `{image_upload_id, content_revision_id, scene_revision, render_capability?}`（暂存截图、实际渲染场景修订及可选的本次执行端渲染能力 `CreativeSceneRenderCapability`）；`export_shots` 为 `{change_id, scene_revision, nodes:[{marker_id, camera_object_id, pass, node_id, content_revision_id, lens}], render_capability?}`（`lens` 见 `data: 导出图来源`，修订 v9；`render_capability` 为可选的本次导出执行端渲染能力）。
- 失败：`{code, message}`。`code` 取完成接口的错误码，或服务端写入的 `conflict`（场景单元冲突）、`invalid_result`（结果不合规，例如 manifest 与 GLB 不符、物件超出上限、父级不存在；导出无法放置，例如画布已归档、场景节点已不在画布）、`host_error`（第 3 次租约过期或离屏贴图超限等宿主错误）、`expired`、`cancelled`。`conflict` 时另带 `conflicts`（单元、预期与当前版本、改动者）和 `bake`（`{glb_upload_id, thumbnail_upload_id, module, manifest}`），助手重试时复用这份烘焙产物，不重新编译。

索引：`(account_id, state, created_at)`，用于账号级认领；`(account_id, document_id, state, created_at)`，用于按场景认领；`(state, deadline)`，用于过期扫描；`(run_id)`，用于取消运行时找到它的任务。

### 访问模式与保证
- **认领**：取最早的 `queued` 任务（指定场景时只在该场景内），用 `FOR UPDATE SKIP LOCKED` 改为 `claimed`，写入令牌、会话和租约。由数据库行锁保证同一任务只被一个会话认领（I5）。没有任务时只走索引、不加锁，渲染端在每次失效通知时都会调用。
- **租约回收**：worker 周期扫描（复用 creative-worker 的维护循环），把 `claimed` 且租约已过期的任务改回 `queued`，`attempt` 加 1，清空令牌；`attempt` 达到 3 时改为 `failed`（`host_error`）。把超过 `deadline` 的非终态任务改为 `expired`。终态进入关联任务收尾，前台继续运行，后台生成完成通知。
- **完成**：前台按既有能力、运行期限、Skill 与外发同意复查，验证令牌和租约，落产物并写终态；运行侧在同一事务里写耗时工具任务终态并续跑，不经收尾器。前台复查不通过时按原规则结束运行并取消任务。后台按受理时的账号、对话、目标和任务自身期限复查，仍检查创意能力、租约、令牌和领域写入条件，来源运行作为溯源；写回场景不是外发，不复核外发同意。后台准入拒绝时记录可解释的任务终态。后台任务的终态由源表触发器标记收尾，收尾器经 `ResultOf` 读取持久化结果并写完成通知。无耗时工具任务关联的存量场景任务沿用原终态端口。`render_capability` 在完成校验阶段强制白名单、范围与完成态不含 `preparing`，拒绝时不消费上传、不改任务状态。
- **取消**：运行停止或终止时，同事务把属于前台的非终态场景任务改为 `cancelled` 并清空令牌。后台场景任务由对应后台句柄控制取消，和渲染端完成争同一源任务锁。
- **通知**：表上安装提交后通知触发器，走账号级失效通道（`notify_creative_canvas_changed('account')`）。只在新建、回到 `queued` 和进入终态时通知（触发器 `WHEN` 条件），认领、续租和删除不通知。

### 生命周期与演进
- 终态任务保留 30 天后由维护任务删除；只删任务行，不影响产物。
- 新增 `kind` 时扩展 CHECK，并在 `request` 定义新外形；渲染端只认领自己能执行的 kind（认领请求的 `kinds`）。`export_shots` 的 `request` 新增可选 `frame`（缺省 `0`），旧任务无该字段时照常按第 0 帧导出。
- `result.render_capability` 为向后兼容可选字段：旧记录无该字段时反序列化为 `nil`，无需迁移或回填；旧版本后端读取含该字段的已落库 `result` 时 `json.Unmarshal` 自动忽略未知字段（但前端上报仍须遵循先后端后前端发布、先前端后后端回滚的顺序）。
