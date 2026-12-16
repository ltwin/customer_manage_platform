<!-- 已批准的目标契约，不代表项目当前已实现。每个条目由一个子项完整交付（见 roadmap.md「交付契约」列），不覆盖其他活动 Epic 已负责的 MODIFY 条目。
存量真值同步提示：M1 结案时须同步修订 `.lti/contracts/data.md`（`objects[].parent_id` 与体积物件父级限制旧句）和 `.lti/contracts/api.md`（`reparent_objects` 父级限制旧句）；M2 结案时须同步更新 `.lti/contracts/data.md` 中 `creative_content_revision_refs` 角色说明，确保不与本 Epic 新增条目自相矛盾。
公共约定引用：错误封套 `ErrorEnvelope`（api/openapi.yaml components.schemas.ErrorEnvelope）；幂等与回执沿用 creativeops：
写接口必带 `Idempotency-Key` 头（uuid），请求体外层为 `{operation_id, client_created_at, payload}`，operation_id 与头一致；
同一 key 同一请求体回放原回执，同一 key 不同请求体返回 409 `idempotency_conflict`；未知结果用 `GET /api/v1/creative/operations/{operation_id}` 查回执。
修订号类型沿用 `CreativeRevision`（正 BIGINT 的十进制字符串）。所有路径前缀 `/api/v1`，鉴权为现有登录会话 Bearer token，资源一律限定当前账号；
跨账号或不存在统一返回 404 `not_found`。 -->

## glossary: ADD 编组与父子层级

- 定义：3D 场景采用单一无环变换树（Maya / C4D 单树风格）。**父子关联**指任意场景物件（基础体、模型实例、灯光、摄像机、体积、编组）通过 `parent_id` 建立的空间从属关系，父级变换与隐藏状态级联作用于整棵子树；**编组（`group`）**是带统一变换枢轴的轻量容器物件（无子物件时呈现为空物体十字标记），通过 `Ctrl+G` 快捷创建以包裹一组分散零件。
- 不是：不是 Blender 式无 3D 变换的纯逻辑文件夹（Collection）；不是独立于变换树的显示层（Display Layer）；不是只有 `group` 才能作为父节点的受限树。
- 拼写：编组类型 `group`（界面「编组」/无子项时「空物体」）；父级引用 `parent_id`；操作「编组（`Ctrl+G`）」「取消编组（`Ctrl+Alt+G`）」「设置父级（`Ctrl+P`）」「清除父级（`Alt+P`）」。

## data: ADD 场景任意父子层级与合并模型

### 用途与存储角色
- **用途**：在既有 `data: 场景文档` 与 `data: 模型内容` 之上，定义两项兼容扩展：① 场景对象树放开任意对象作为父级，统一级联有效可见性与子树删除语义；② 新增场景内多几何合并产出的静态模型形态 `generator.language = "merged"`。
- **存储**：PostgreSQL，不新增表、不执行数据库迁移，复用 `creative_documents`（`type_key = 'scene'`）与 `creative_contents`（`kind = 'model'`）既有快照与修订存储。
- **角色与所有权**：沿用 `data: 场景文档` 与 `data: 模型内容`，仅由 `creativescene` 写入；渲染指纹与阴影状态由 `creativescene` 按快照实时派生。

### 结构与身份

1. **场景对象层级与有效可见性（扩展 `data: 场景文档`）**

| 路径 / 规则 | 类型与表示 | 必须存在 | 缺省 / 约束 |
|---|---|---|---|
| `objects[].parent_id` | string（`sobj_…`）\| `null` | 是 | `null` 表示根；非空时可指向同一快照中**任意 `kind`**（`primitive`、`model_instance`、`light`、`camera`、`volume`、`group`）的另一对象；严禁成环 |
| 有效可见性 `shown(o)` | 派生布尔值 | — | `o.visible && (o.parent_id == null \|\| shown(parent(o)))`。渲染、视口拾取、框选/全选/反选、表面吸附、自动取景、阴影预算、软阴影判定（`softShadowsIn`）、摆姿/面编辑、离屏导出与渲染指纹统一以此为准；通过摄像机视角观看或导出不受摄像机自身或祖先 `visible` 阻断 |
| 删除传播（`remove_objects`） | 操作语义 | — | 无论被删对象为哪种 `kind`，删除父节点一律连同其全部后代一并删除 |
| 渲染指纹祖先保留 | 派生规则 | — | 当某非几何对象（如 `camera != cameraID`，或非 `lit` 通道下的 `light`/`volume`）是**当前通道保留在 `p.Objects` 中的任一对象**（`cameraID`、全部 `primitive`/`model_instance`/`group`——含景深对焦引用的空组或隐藏物件，以及 `lit` 下的 `light`/`volume`）的祖先时，须保留其 `{id, kind, parent_id, transform, visible}` 参与哈希，剥离其本通道不绘制的内容字段；无此类后代时照旧跳过。参与哈希的**非当前摄像机**对象（`!(kind == "camera" && id == cameraID)`）若自身 `visible == true` 但 `shown(o) == false`，哈希副本写入 `visible = false` |

2. **合并模型形态（扩展 `data: 模型内容`）**

| 路径 | 类型与表示 | 必须存在 | 缺失 / null / 默认行为 | 约束与含义 |
|---|---|---|---|---|
| `model.generator.language` | `"three-module"` \| `"imported"` \| `"merged"` | 是 | 缺失或非枚举报 400 | 新增 `"merged"` 表示场景内由多物件合烘的静态 GLB，仅由 `commit_model` 写入；此时 `generator` 仅含 `language` 与 `mount`，禁止携带 `code`、`code_sha256`、`params_schema`、`params`、`contract_version`、`lib_version` |
| `model.generator.mount` | `"floor"` \| `"wall"` \| `"ceiling"` \| `"free"` | 是 | 缺失或非枚举报 400 | 合并模型默认 `"floor"`，与导入/代码模型一致 |
| `model.merge` | `object` | 否（仅 `language = "merged"` 允许） | 省略时不展示合并来源件数；非 `merged` 携带报 400 | 合并来源展示信息，不构成外键引用，不随原物件删除失效 |
| `model.merge.source_count` | integer `2…2000` | `model.merge` 存在时必填 | 缺失或越界报 400 | 本次合并参与的源几何物件数，仅用于属性栏与助手展示 |

- **合并模型的通用行为**：
  - 静态无代码、无参数、无骨骼（`commit_model` 拒绝带 `skeleton` 的 GLB）；
  - 支持材质槽分配、面级材质分配（`derive_model` 照抄 `generator` 与 `merge`，替换 `faces`）以及经既有 `api: 模型存入资产库` 存为普通 `model` 资产（库副本照抄 `generator` 与 `merge`，追加 `materials` 与 `source_revision_id`）；
  - 助手 `write_model` 以合并模型为基础替换或作为 `base_content_revision_id` 发起烘焙任务时一律拒绝（提示「合并的模型没有代码，只能换材质、做面分配或重新生成」）；`read_scene(include_code)` 不返回代码；`Generator` 序列化与 `ModelFacts` 按 `Static()`（`imported` 或 `merged`）统一省略代码/参数字段，`search_assets` / `read_asset` 对其附 `merged: true`（存在 `merge` 时附 `source_count`）。

### 访问模式与保证
- **校验分工**：
  - 数据库保证：`account_id` 账号隔离、文档修订主键与 `creative_contents.kind` 约束不变。
  - 应用层保证：`validateTree` 保证任意 `parent_id` 存在且整棵对象树无环；`restore_units` 放开任意存活祖先（`added` 与 `kept` 集合不交，保持无环）；前端 `rebaseReparent`/`refitReparent` 补充并发成环校验；`commit_model` 校验 `language = "merged"` 字段互斥与 GLB 静态子集一致。
- **渲染指纹兼容性**：不含非 `group` 父节点且不含「隐藏父节点下藏可见子物件」的存量场景，指纹输出与变更前字节级一致，零误报过时。

### 生命周期与演进
- 无数据库迁移；场景 `schema_version` 仍为 1。
- OpenAPI 更新：保持 `CreativeModelGeneratorInput` 作为代码模型专属输入对象不变；在 `CreativeModelGenerator`、`CreativeModelPayload.generator` 与 `CreativeSceneCommitModel.generator` 的 `oneOf` 新增 `CreativeModelMergedGenerator`（`{language: "merged", mount}`）分支；`CreativeModelPayload`、`CreativeModelPreviewPayload`、`CreativeSceneCommitModel` 与 `CreativeSceneModel` 新增可选 `merge: {source_count}`。前后端同版本上线，已含非 `group` 父级或 `merged` 模型的文档仅适用前向修复。

### 表达与样例自查
合并模型完整形态载荷样例（`creative_content_revisions.payload.model`）：
```json
{
  "format": "glb",
  "generator": {"language": "merged", "mount": "floor"},
  "merge": {"source_count": 4},
  "name_hint": "木质餐椅",
  "manifest": {
    "bounds": {"min": [-0.24, 0, -0.26], "max": [0.24, 0.88, 0.26]},
    "triangles": 1840,
    "slots": [{"id": "wood", "hint": "wood"}, {"id": "cushion", "hint": "fabric"}],
    "parts": [],
    "anchors": [],
    "uv": true
  }
}
```
关键访问语义：场景读取响应与 `GET /creative/assets/{id}` 均原样返回 `generator: {language: "merged", mount}` 与 `merge`；场景内按 `shownIn(objects)` 统一计算有效可见性。

## api: ADD 场景原子替换与合并模型命令

### 用途与调用
- **用途**：在既有 `api: 提交场景命令` 与 `api: 场景模型命令` 端点之上，① 放开 `reparent_objects` / `add_objects` / `restore_units` 及助手工具的任意 `parent_id`；② 放开 `commit_model` 写入 `merged` 静态合并模型；③ 新增 `replace_objects` 原子操作，解决单批内 `objects` 单元只能触达一次的限制，支持场景内多模型原地合并与 `Cmd+Z` 一步对称撤回。
- **消费者**：前端场景编辑器（outbox 与撤销栈）；助手 `edit_scene` / `write_model`（仅消费任意 `parent_id` 放开，`replace_objects` 由编辑器合并与撤销调用，不对助手暴露）。
- **调用**：复用 `POST /api/v1/creative/documents/{id}/commands`，`Idempotency-Key` 必填，外层为公共约定。
- **权限**：场景属于当前账号且不在回收站。

### 请求

1. **既有操作放宽**

| op | 变更规则 | 涉及单元 |
|---|---|---|
| `add_objects` / `reparent_objects` | `objects[].parent_id` 与 `moves[].parent_id` 放开为场景内任意对象 ID（含同批 `create_groups` 或 `add_objects` 新增的对象）或 `null`，无环即可。`create_groups` 与 `remove_groups` 仍限定为 `kind = "group"` | 同 `api: 提交场景命令` |
| `remove_objects` | 任意 `kind` 的父对象被删时均连同其全部后代一并删除 | `objects`，以及每个被删对象（含后代）的 `object:<id>` 与 `object:<id>:content` |
| `restore_units` | 祖先解析放开为最终集合中任意存活对象（去掉 `KindGroup` 限制；因 `added` 与 `kept` 集合不交，无环性质天然成立） | 同 `api: 提交场景命令` |
| `commit_model` | `generator` 新增接受 `{language: "merged", mount}`（此时禁止传 `base_content_id`、禁止传 `code`/`params`/`params_schema`，允许传可选 `merge: {source_count}`，仍拒绝带 `skeleton` 的 GLB） | 无场景单元 |

2. **新增操作：`replace_objects`**

| 字段 | 类型 | 必传 | 缺省 / 约束 |
|---|---|---|---|
| `op` | `"replace_objects"` | 是 | — |
| `add_objects` | `SceneObject[]`（1…2000 项） | 是 | 外形同 `api: 提交场景命令` 与 `api: 场景模型命令` 的 `add_objects`；支持 `model: {ref}` 引用本批前面的 `commit_model` / `derive_model`；`parent_id` 可指向未删除的存量对象或同批新增对象；ID 不能与批前**任意**存量对象（含 `remove_object_ids`）或同批其他新增对象重复 |
| `remove_object_ids` | `string[]`（1…2000 项，无重复） | 是 | 必须均存在于批前快照；**不隐式级联删除未列出的后代**——执行完 `moves` 后若仍有存活对象的 `parent_id` 指向 `remove_object_ids`，整批返回 400 拒绝，防止静默删掉未参与合并的幸存子物件 |
| `moves` | `ReparentMove[]`（0…2000 项） | 否 | 缺省 `[]`；外形同 `reparent_objects.moves`（`{object_id, parent_id, order, transform?}`）；用于将挂在被删对象下的幸存子物件改挂至新增对象或祖先并保持世界位置。`object_id` 须为批前存在且不在 `remove_object_ids` 中的对象，且不能重复出现 |

- **执行顺序与安全校验（原子事务内）**：① `add_objects` 复用既有 `add_objects` 的完整字段补全、材质槽/贴图鉴权（`opImageUses`，含 64 图上限）、已有模型排序加锁校验（`verifyExisting`）、姿态与焦点校验并解析 `{ref}` → ② 执行 `moves`（可挂到本批新增对象）→ ③ 删除 `remove_object_ids` 并验证无存活对象指向已删对象、整棵树无环且兄弟 `order` 唯一、总数 ≤ 2000、模型修订 ≤ 300。`replace_objects` 列入 `opsNotForTheAssistant`，助手不可调用。
- **涉及单元**：`objects`（仅一次）；每个 `remove_object_ids` 的 `object:<id>` 与 `object:<id>:content`；每个 `moves` 带 `transform` 项的 `object:<id>`；每个 `add_objects` 的两个单元以 N+1 出现在 `changed_units` 中。`expected` 须覆盖 `objects` 及全部被删/被改挂对象的对应单元。

### 成功响应
200（同 `api: 场景模型命令`，含 `revision`、`changed_units`、`annotated_units`、`removed_units`、`reset_required` 及可选 `models`）。

### 失败响应
在 `api: 提交场景命令` 与 `api: 场景模型命令` 既有错误之上，新增以下触发条件：

| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `replace_objects` 的 `add_objects` / `remove_object_ids` 为空或超限；`remove_object_ids` 含不存在或重复 ID；执行 `moves` 后仍有存活子物件的 `parent_id` 指向被删对象；`moves` 含被删对象或重复对象；新对象与存活对象 ID 冲突或成环；`commit_model` 为 `merged` 时传了 `base_content_id` 或代码字段，或 `merge.source_count` 越界；`expected` 缺少涉及单元 | 修正请求，不可原样重试 |
| 409 | `creative_document_conflict` | `objects` 或任一被删/被改挂对象的单元 `rev` 与 `expected` 不符 | 重读快照，冲突提示后由用户确认重做 |
| 409 | `creative_upload_unavailable` | 同批 `commit_model` 的 GLB 或缩略图暂存上传不可用 | 重新烘焙/上传后重试 |
| 413 | `creative_size_limit` | 替换后快照 > 512 KiB、对象 > 2000 或去重图片 > 64 | 缩小合并规模 |

### 交互规则
- **原子性与幂等**：单批内 `commit_model(merged)` 与 `replace_objects` 同事务提交、全成全败，沿用 `creativeops` 幂等回执。
- **单次触达 `objects`**：同一批中 `replace_objects` 不能与 `add_objects`、`remove_objects` 或 `reparent_objects` 共存（避免重复触达 `objects`）。
- **对称撤销与重做**：合并批确认后，撤销栈记录对称的 `replace_objects` 作为 `undo`（移除新合并对象、将 `moves` 改挂回原父级与原局部变换、以原对象 ID 加回被合并对象），并提取去掉 `commit_model`、已把 `{ref}` 解析为真实 `content_revision_id` 的单条 `replace_objects` 作为 `redo`（重做无需重新上传暂存文件）；撤销/重做遇到 `objects` 并发修订前移时经 `rebaseReplace` 校核存在性与顺序，不满足则跳过并提示。
- 不适用：分页、异步。

### 调用示例

正向合并（将桌面基础体与椅腿代码模型原地合成为 1 个 `merged` 模型，同时把挂在桌面下的台灯灯光重挂到合并后的模型下）：
```json
{
  "operation_id": "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
  "client_created_at": "2026-12-09T12:00:00Z",
  "payload": {
    "expected": {
      "objects": "10",
      "object:sobj_PartA0000000000000001": "8",
      "object:sobj_PartA0000000000000001:content": "8",
      "object:sobj_PartB0000000000000002": "9",
      "object:sobj_PartB0000000000000002:content": "9",
      "object:sobj_LampLight000000000003": "10"
    },
    "operations": [
      {
        "op": "commit_model",
        "ref": "merged_desk",
        "glb_upload_id": "ccup_1111",
        "thumbnail_upload_id": "ccup_2222",
        "name_hint": "书桌",
        "generator": {"language": "merged", "mount": "floor"},
        "merge": {"source_count": 2},
        "manifest": {
          "bounds": {"min": [-0.6, 0, -0.35], "max": [0.6, 0.75, 0.35]},
          "triangles": 420,
          "slots": [{"id": "oak", "hint": "wood"}, {"id": "steel", "hint": "metal"}],
          "parts": [],
          "anchors": [],
          "uv": true
        }
      },
      {
        "op": "replace_objects",
        "add_objects": [{
          "id": "sobj_MergedDesk00000000004",
          "kind": "model_instance",
          "name": "书桌",
          "parent_id": null,
          "order": 1,
          "transform": {"position": [1.2, 0, -0.8], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
          "visible": true,
          "locked": false,
          "model": {"ref": "merged_desk"},
          "material_slots": {"oak": {"preset": "wood_oak@1", "params": {}}}
        }],
        "moves": [{
          "object_id": "sobj_LampLight000000000003",
          "parent_id": "sobj_MergedDesk00000000004",
          "order": 0,
          "transform": {"position": [0.4, 1.1, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]}
        }],
        "remove_object_ids": ["sobj_PartA0000000000000001", "sobj_PartB0000000000000002"]
      }
    ]
  }
}
```
200 成功响应：
```json
{
  "revision": "11",
  "changed_units": [
    "objects",
    "object:sobj_MergedDesk00000000004",
    "object:sobj_MergedDesk00000000004:content",
    "object:sobj_LampLight000000000003"
  ],
  "annotated_units": [],
  "removed_units": [
    "object:sobj_PartA0000000000000001",
    "object:sobj_PartA0000000000000001:content",
    "object:sobj_PartB0000000000000002",
    "object:sobj_PartB0000000000000002:content"
  ],
  "reset_required": false,
  "models": {"merged_desk": {"content_id": "ccnt_m1", "content_revision_id": "ccrv_m1"}}
}
```
400 失败响应（存在未通过 `moves` 改挂的幸存子物件）：
```json
{
  "error": {
    "code": "validation_failed",
    "message": "物件 sobj_LampLight000000000003 的父物件 sobj_PartA0000000000000001 将被移除，须在 moves 中改挂",
    "details": {"field": "operations[1].remove_object_ids"}
  }
}
```

### 兼容与变更
在现有场景命令端点上做兼容扩展：旧客户端不会发出 `replace_objects` 或 `language = "merged"`；助手工具 `edit_scene` 与 `write_model` 的 `parent_id` 校验同步放开为任意场景对象 ID。OpenAPI 同步更新并运行 `make generate`。

## glossary: ADD 组合资产

- 定义：资产库中的一种 3D 场景复合资产（`kind = "assembly"`），保存由多个场景物件（可混含基础体、代码/导入模型实例、内置素体、编组、灯光、体积与摄像机）构成的归一化子树快照与一张缩略图。放入新场景时**自动解包**为一个根 `group` 与完整子物件树，各零件保持独立可编辑，与原场景和资产库互不影响（I7 复制语义）。
- 不是：不是合烘后的单份静态 GLB 模型资产（`model`）；不是在场景里保持外链实时同步更新的黑盒 Prefab 实例；不是可放入 2D 画布的节点资产。
- 拼写：代码与数据库 `assembly`；资产 `kind = "assembly"`；界面「组合」；入库动作「存为组合资产…」；助手放置操作 `place_assembly`。

## architecture: ADD 组合资产与多引用持有

### 职责与边界
- 组合资产沿用模型资产、材质资产、姿态资产的「资产行 + 受限内容修订 + 缩略图对象绑定」模式，不引入新聚合或新表，依赖方向保持单向无环：`httpapi` / `creativeagent` → `creativescene` / `creativelibrary` → `creativecontent` → `platform/store`；`creativelibrary` 与 `creativecanvas` **禁止**导入 `creativescene`。
- `backend/internal/creativecontent`：拥有 `AssemblyKind = "assembly"` 受限内容种类、`WriteAssemblyAndRetain`、`HoldAssemblyRefs`（写 `creative_content_revision_refs` 的 `assembly_model` 与 `texture` 两类引用）、`Preview` 列表裁剪（去掉 `assembly.objects` 防止列表响应膨胀）、`AssemblyFactsOf`（摘要解码，供 `creativelibrary` 与 `creativeagent` 共享）与无代码模型摘要批量读取辅助函数。
- `backend/internal/creativescene`：拥有 `SaveAssemblyToLibrary`（先校验 `expected_units["objects"]` 防 409 误报 400，再展开子树、归一化、校验模型与贴图、按 `content_hash` 查重落库）、`writeModel` 持 `creative_contents` 行锁后判定扩展版 `isLibraryOwned`（含 `assembly_model` 且 `h.state <> 'deleted'`）消除 TOCTOU 竞态、以及为内置助手 `edit_scene` 提供 `place_assembly` 服务端展开（经 `EditInput.ReadableAssembly` 回调鉴权）。
- `backend/internal/creativelibrary`：`assetKinds` 加 `assembly`；提供 `FindAssemblyAssetsInTx(contentHash)` 配合 `firstUsable` 查重、`discovery.go` 组合摘要输出；**仅**在单资产详情接口 `GET /creative/assets/{id}` 经 `creativecontent` 补齐无代码的 `assembly_models` 摘要映射（单项撤销权时标 `usable: false`，列表不返回）。
- `backend/internal/creativemedia`：`unheldMediaRevision` 加 `'assembly'`；`gc.go` 墓碑化修订时删除该 `holder_revision_id` 的全部角色引用行（不仅限 `character`）；`AgentImage` 增加 `assembly` 分支读取 `thumbnail`。
- `backend/internal/creativecanvas`：`kindMismatch` 明确拒绝 `assembly` 落 2D 画布。
- `backend/internal/creativeagent`：内置助手支持 `search_assets`、`read_asset`（含 `withoutThumbnail` 降级）与 `edit_scene(place_assembly)`；外部 MCP 同步支持已开放的只读 `search_assets` / `read_asset`（`external_read.go`），外部写入随活动 Epic `creative-mcp-server` C2 接入 `edit_scene` 后自动继承。
- 前端 `frontend/src/creative-scene/` 与 `frontend/src/creative-canvas/`：组合入库弹窗复用 `SaveModelDialog`；场景底部 `AssetPanel` 与资产库页新增「组合」分类；查看浮窗通过 `lazy()` 按需加载 `creative-scene/preview/AssemblyPreview.tsx`，严守画布与资产库首屏不加载 three.js 的打包边界。

### 关键数据流
- **存为组合资产**：编辑器冻结选区/子树与 `expected_units` → 离屏渲染 256×256 PNG 并暂存上传 → `POST /creative/assets/from-scene-assembly` → 事务内校验场景单元版本、模型与贴图可用性、按 `content_hash` 查重 → 写 `assembly` 修订、`creative_content_revision_refs(assembly_model + texture)` 与 `creative_assets` 行 → 消费缩略图上传。
- **前端放入场景**：点选/拖入「组合」卡片 → 读取 `assembly` 载荷与 `assembly_models` 摘要 → 视口按包围盒虚影吸附表面 → 客户端分配全新 `sobj_…` 并重映射内部 `parent_id`/`focus_object_id` → 提交单条 `add_objects`（根 `group` + 子树）→ `Cmd+Z` 一步撤回。
- **助手放入场景**：`search_assets(kind="assembly")` → `read_asset`（拿清单与缩略图）→ `edit_scene(place_assembly)` → 服务端单次鉴权组合资产并展开为 `add_objects` 写入场景。

### 长期约束
- 组合资产载荷仅含场景物件编排与本账号不可变模型/图片修订 ID 或全局内置 ID（不含跨账号外键、不含 `generator.code`），不记录被哪些场景使用过（I7）。
- `creative_content_revision_refs` 的一跳持有同时驱动 GC（`LiveOwnerCondition`）与助手对组合内贴图/模型的权限放行，禁止放宽为通过组合间接裸读原图像素。

## data: ADD 组合资产

### 用途与存储角色
- **用途**：资产库存放由多个场景物件组成的 `assembly` 资产（可含基础体、模型实例、内置素体、编组、灯光、体积、摄像机），供跨场景按整体解包复用，并支持资产库预览与 AI 助手检索放置。
- **存储**：PostgreSQL，复用现有内容、资产与引用表（不新建表）：
  - 迁移（接最新迁移号，如 `0090_creative_assembly_assets.{up,down}.sql`）：`creative_contents_kind_check` 与 `creative_assets_kind_check` 追加 `'assembly'`；`creative_content_revision_refs_role_check` 追加 `'assembly_model'`（与既有 `'texture'`、`'character'` 并列）。
  - 受限内容类型：`creativecontent.restrictedKinds["assembly"] = true`，通用内容写入与画布替换一律拒绝；仅由 `api: 组合存入资产库` 经 `WriteAssemblyAndRetain` 写入，不可变单修订，存入后不追加新修订。
  - 缩略图对象：`creative_content_objects` 必有且仅有 1 行 `role = 'thumbnail'`（256 × 256 PNG）。
  - 多引用持有：`creative_content_revision_refs` 与修订同事务写入，记录组合修订持有的全部去重 `model` 修订（`role = 'assembly_model'`）和全部去重贴图 `image` 修订（`role = 'texture'`）。
- **角色与所有权**：`creative_content_revisions.payload.assembly` 为权威主数据，`creative_assets` 为资产库入口，`creative_content_revision_refs` 与 `creative_asset_search` 为同事务派生索引。仅由 `creativescene.SaveAssemblyToLibrary` 写入；读取方为资产库列表/详情、场景资产面板、查看浮窗、内置与外部助手。

### 结构与身份
- 内容 ID `ccnt_…`、修订 ID `ccrv_…`、资产 ID `ccas_…`。
- 载荷位于 `creative_content_revisions.payload.assembly`（`schema_version = 1`，序列化后 ≤ 512 KiB）：

| 路径 | 类型与表示 | 必须存在 | 缺失 / null / 默认行为 | 约束与含义 |
|---|---|---|---|---|
| `assembly.mount` | `"floor"` \| `"wall"` \| `"ceiling"` \| `"free"` | 是 | 缺省 `"floor"` | 整体放进场景时的默认吸附方式 |
| `assembly.bounds` | `{min: [x,y,z], max: [x,y,z]}`（米） | 是 | 缺失或非有限/倒置报 400 | 组合在自身归一化局部空间（Y 向上，原点 `[0,0,0]`）的整体包围盒，供拖放包围盒虚影、吸附偏移与助手 `size_m` 使用；无几何体的纯灯光/相机组合可为最小退化包围盒（`min ≤ max`） |
| `assembly.objects[]` | `AssemblyObject[]`，1…500 项 | 是 | 为空或超 500 报 400 / 413 | 归一化后的物件子树数组（按层级与兄弟 `order` 规范排序）；**不含场景级 `animation` 通道** |
| `objects[].local_id` | string（`^[a-z0-9_]{1,32}$`，如 `o_0`） | 是 | 不可为空或重复 | 组合内部稳定临时 ID（仅在组合内用于表达 `parent_local_id` 与内部 `camera.focus_object_id`，放入场景时全部重映射为新 `sobj_…`） |
| `objects[].parent_local_id` | string \| `null` | 是 | `null` 表示组合顶层（解包时挂在自动生成的根 `group` 下） | 非空时必须指向本组合内存在的其他项且无环（支持任意 `kind` 作父级）。**单选 `group` 条件拆壳**：当原选区仅为 1 个 `group` 时，仅当它**有 ≥ 1 子项、`visible = true`、`locked = false`，且其直接子项按 `inverse(Translation(origin)) × world` 可无剪切分解为合法 TRS（`scale ∈ [0.001, 1000]`）**时才拆掉该外层 `group`，让其子项成为 `parent_local_id = null` 的顶层；否则保留该 `group` 为唯一顶层项（仅做平移归一化），避免空组归零、非均匀缩放剪切畸变或隐藏组子项意外现身 |
| `objects[].kind` | `"primitive"` \| `"model_instance"` \| `"light"` \| `"camera"` \| `"group"` \| `"volume"` | 是 | 非枚举报 400 | 与 `data: 场景文档` 相同 |
| `objects[].name` / `order` / `transform` / `visible` / `locked` | 同 `data: 场景文档` | 是 | 顶层 `transform` 已按存入 `origin` 归一化（`inverse(Translation(origin)) × world`），子项保持原相对局部变换 | 兄弟 `order` 规范化为 `0, 1, 2, …`；数值量化（`position`/`scale` 保留 5 位小数并消 `-0`，`rotation` 归一且 `w ≥ 0` 保留 6 位小数） |
| `objects[].primitive` / `model` / `material_slots` / `pose` / `light` / `camera` / `volume` | 同 `data: 场景文档`（各按 `kind` 携带） | 按 `kind` | `camera.focus_object_id` 若指向组合内物件则存为 `focus_local_id`（解包时重映射），指向组合外物件则清空为 `""` | `model.content_revision_id` 须为本账号完整可展示 `model` 修订（去重总数 ≤ 300，对齐 `maxSceneModels`）；`model.builtin` 校验内置目录且不写引用表；`model_instance` 的 `material_slots` 只留有效槽位；`pose` 保留当前静态姿态 |
| `assembly.content_hash` | string（`^sha256-[0-9a-f]{64}$`） | 是 | 服务端计算写入，不接受客户端伪造 | 对规范化后的 `{mount, bounds, objects}`（不含 `source`）算 SHA-256：**规范化规则**——先按确定性 DFS 序（按层、兄弟 `order`、原对象 `id` 升序）依次分配 `o_0, o_1, …`，`bounds`/`position`/`scale` 量化至 `1e-5` 且 `-0 → 0`，`rotation` 归一化取 `w ≥ 0`（`w = 0` 取首个非零分量为正）量化至 `1e-6`，再按固定键序 JSON 序列化哈希 |
| `assembly.source` | `{document_id, revision, root_count}` | 否 | 仅展示，不参与查重，不构成外键引用 | 来源场景记录；来源场景删除后保留 |

### 访问模式与保证
- **写与锁序**：由 `SaveAssemblyToLibrary` 在单事务内按「库根 → 场景只读快照 → 先校 `expected_units["objects"]` → 展开子树并校各对象单元 → 按 ID 升序校验模型修订（≤300，内置走目录）与贴图（≤64）→ 归一化与查重 → 锁暂存缩略图（256×256 PNG）→ 写内容/持有关系/资产 → 消费上传」执行。
- **查重**：`FindAssemblyAssetsInTx(content_hash)` 查找本账号不在回收站的同哈希 `assembly` 资产，经 `firstUsable` 逐项复核组合修订及其持有的模型与贴图均仍可展示（跳过已撤权不可用副本，同 `SaveMaterialToLibrary`）；命中时复用（`reused = true`，只追加分组和标签，不消费缩略图上传）。
- **列表与详情读分离**：`creativecontent.Preview` 对 `kind = 'assembly'` 裁剪 `payload.assembly.objects`（只保留轻量要点：`mount`、`bounds`、物件数、类型计数等），防止列表接口载荷膨胀；单资产详情 `GET /creative/assets/{id}` 返回完整 `payload.assembly` 及配套的无代码 `assembly_models`（单项撤销权时标 `usable: false`，不整接口报错）。
- **墓碑 GC 与持锁 I7 分叉**：
  - `creativereference.LiveOwnerCondition` 已覆盖 `creative_content_revision_refs` 全角色（带 `h.state <> 'deleted'`），`creativemedia` `unheldMediaRevision` 加入 `'assembly'`；因媒体 GC 对修订执行逻辑墓碑（`SET state='deleted'`，不触发外键级联），`creativemedia/gc.go` 在墓碑化修订时同步删除 `holder_revision_id = $2` 的**全部**引用行（不限 `role = 'character'`）。组合彻底删除后最多经 3 轮 GC 完成全链路回收（`asmRev` → 内部 `modelRev` 与直接贴图 → 若内部模型为库副本/导入模型，再回收其下级贴图）。
  - `creativescene/ops_model.go:writeModel` 在 `base != ""` 时**先对 `creative_contents(id = base)` 加 `FOR UPDATE` 行锁**，持锁后再执行 `isLibraryOwned(contentID)`（检查 `payload->'model' ? 'materials'` **OR** 存在 `role = 'assembly_model'` 且持有方 `state <> 'deleted'` 的引用行），命中则清空 `base` 新建内容分叉，彻底消除 TOCTOU 竞态（I4 / I7）。
- **画布隔离**：组合资产不能放进 2D 画布（无 `core.assembly` 节点），画布放入/填充/选参考全部拒绝。
- **助手可读**：
  - `search_assets(kind="assembly")` 附要点 `assembly: {object_count, kind_counts, size_m, mount, model_count, has_lights, has_cameras, has_volumes}`，不输出缩略图宽高。
  - `read_asset` 返回完整概要（含顶层与子项的名称/类型/局部位置/模型要点/灯光类型等清单，不含 `generator.code`，超工具结果上限时裁剪尾部细节并列 `omitted`）及 256×256 PNG 缩略图附件（遵循 `media_metadata` 与 `image_preview` 外发同意，省略时标 `thumbnail_omitted`）。
  - 助手在 `edit_scene` 中不得借 `assembly_model` 绕过权限单独 `read_asset` 内部未入库的模型代码；贴图沿用 `textureReadableInTx`（`role = 'texture'`）既有规则；放置组合走 `place_assembly` 服务端单次鉴权展开。

### 生命周期与演进
- 迁移 `0090_creative_assembly_assets.{up,down}.sql`（实际编号以实施时最新迁移顺序为准）：`up` 放宽三处 CHECK 约束；`down` 若任一表存在 `kind = 'assembly'` 或 `role = 'assembly_model'` 记录则 `RAISE EXCEPTION` 拒绝回滚，空数据时恢复至前序约束。
- 先升级 `creative-worker` 并执行迁移，再同版本发布后端与前端。

### 表达与样例自查
组合资产载荷样例（`creative_content_revisions.payload.assembly`）：
```json
{
  "mount": "floor",
  "bounds": {"min": [-0.35, 0, -0.35], "max": [0.35, 1.65, 0.35]},
  "content_hash": "sha256-3a7f2b91c4d8e0f123456789abcdef0123456789abcdef0123456789abcdef01",
  "objects": [
    {
      "local_id": "o_0",
      "parent_local_id": null,
      "kind": "model_instance",
      "name": "落地灯架",
      "order": 0,
      "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
      "visible": true,
      "locked": false,
      "model": {"content_revision_id": "ccrv_lamp_stand"},
      "material_slots": {"brass": {"preset": "principled@1", "params": {"color": "#c9a24b", "metalness": 0.9, "roughness": 0.25}}}
    },
    {
      "local_id": "o_1",
      "parent_local_id": "o_0",
      "kind": "light",
      "name": "暖光灯泡",
      "order": 0,
      "transform": {"position": [0, 1.48, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
      "visible": true,
      "locked": false,
      "light": {"type": "point", "color": "#ffd8a8", "intensity": 45, "cast_shadow": true, "distance": 8, "decay": 2}
    }
  ],
  "source": {"document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10", "revision": "18", "root_count": 1}
}
```
关键访问语义：`GET /api/v1/creative/assets?kind=assembly&include_facets=true` 返回组合列表及 `facets.kinds.assembly`；`GET /api/v1/creative/assets/{id}` 同步返回 `assembly_models`（各内部引用模型的无代码摘要映射，供查看浮窗 3D 预览与立即放置）。

## api: ADD 组合存入资产库

### 用途与调用
- **用途**：把 3D 场景中的编组或多选物件子树规范化为一份不可变组合资产存入个人资产库（复制语义，见 I7 与 `data: 组合资产`）。
- **消费者**：场景编辑器对象菜单 / 属性栏「存为组合资产…」（复用 `SaveModelDialog`）；后续助手整理工具。
- **调用**：`POST /api/v1/creative/assets/from-scene-assembly`，`Idempotency-Key` 必填，外层为公共约定。
- **权限**：场景属于当前账号，账号有创意空间写入权限（同 `/creative/assets/from-scene-model`）。
- **只读场景**：不改场景、不锁场景行、不产生场景修订。

### 请求
`payload`：

| 字段 | 类型 | 必传 | 缺省 / 约束 |
|---|---|---|---|
| `document_id` | string | 是 | 场景文档 ID（`cwdoc_…`） |
| `object_ids` | `string[]`（1…500 项，无重复） | 是 | 摄影师选中的顶层对象 ID 集合；服务端自动取 `topmost` 并递归展开全部后代，展开后总物件数须在 `1…500` 内 |
| `expected_units` | `Record<string, CreativeRevision>` | 是 | 乐观并发版本映射，必须包含 `"objects"` 以及每个展开对象的 `object:<id>` 与 `object:<id>:content` 的当前 `rev`，防止存入摄影师没看到的版本 |
| `origin` | `[x, y, z]`（有限数值，每轴 ±100000 m） | 否 | 世界空间参考原点（前端默认传合并几何包围盒底面中心，无几何时传 `[cx, 0, cz]`）；省略时服务端取顶层物件世界位置均值为原点 |
| `mount` | `"floor"` \| `"wall"` \| `"ceiling"` \| `"free"` | 否 | 缺省 `"floor"` |
| `bounds` | `{min: [x,y,z], max: [x,y,z]}`（米，有限且 `min ≤ max`） | 是 | 组合在以 `origin` 为原点的局部空间包围盒 |
| `thumbnail_upload_id` | string | 是 | 声明类型 `image` 的 256 × 256 PNG 暂存上传 ID，由编辑器按当前材质渲染组合视图上传；新建时消费，查重复用时不消费 |
| `target` | `CreativeUploadAssetTarget` | 是 | 同 `/creative/assets/from-scene-model`：`title`（1–200）必填，`description`、`group_ids`、`tag_ids`、`new_tags`、`is_favorite` 可选 |

### 成功响应
复用 `CreativeAssetCreateResult`（`api/openapi.yaml`）：
- `201`：新建组合修订、持有关系与资产，`reused = false`。
- `200`：`content_hash` 相同的存活组合资产已存在，`reused = true`，仅追加 `group_ids` / 标签并返回已有 `title` / `description`。

**配套读取扩展**：**仅**在单资产详情接口 `GET /api/v1/creative/assets/{id}`（`kind = "assembly"`）返回可选字段 `assembly_models: Record<string, CreativeSceneModelSummary>`（不含 `generator.code`，单个模型权利撤销时标 `usable: false` 而不使整接口报错），供资产查看浮窗懒加载 `AssemblyPreview` 与场景编辑器解包放置使用。列表接口 `GET /api/v1/creative/assets` 不返回 `assembly_models`，且经 `Preview` 裁剪 `assembly.objects`。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `object_ids` 为空或格式非法；`expected_units` 缺 `"objects"`，或在 `"objects"` 版本一致前提下仍缺任一展开对象单元；`origin`/`bounds` 非有限或倒置；`mount`/`target` 非法；缩略图非 256×256 PNG | 修正请求 |
| 400 | `creative_model_unavailable` | 子树内某个 `model_instance` 引用的模型修订不存在、不是完整形态或不可展示，或 `builtin` 未知；`details.content_revision_id` 指出问题修订 | 提示先替换不可用模型后再存 |
| 400 | `creative_image_unavailable` | 子树内某个槽位引用的贴图图片不可展示；`details.content_revision_id` 指出图片 | 提示换图后再存 |
| 404 | `not_found` | 场景不存在或不属于当前账号；在 `"objects"` 版本一致前提下 `object_ids` 有对象不在当前快照里；`target` 的分组/标签不存在 | 重读场景或分组后重试 |
| 409 | `creative_document_conflict` | **优先检查** `expected_units["objects"]` 与当前不符（立即返回 409，避免弹窗打开期间子树增删物件被误报 400/404），随后检查全部展开对象的单元版本；`details.conflicts` 列出全部冲突单元 `[{unit, expected_rev, current_rev}]` | 弹窗刷新到最新版由摄影师确认后再存 |
| 409 | `creative_state_conflict` | 场景在回收站 | 先恢复场景 |
| 409 | `creative_upload_unavailable` | 需要新建时，缩略图暂存上传不存在、非本账号、过期、已消费或未就绪 | 重新渲染并上传缩略图后重试 |
| 413 | `creative_size_limit` | 展开后物件数 > 500、去重模型修订 > 300、去重贴图 > 64 或序列化载荷 > 512 KiB | 拆分组合后分别收藏 |
| 409 | `idempotency_conflict` 等 | 公共约定 | — |

### 交互规则
- **原子性**：校验、写组合修订、写 `creative_content_revision_refs`、写资产行与消费上传在同一事务内完成。
- **幂等**：沿用 `creativeops` 公共约定。
- 不适用：分页、异步。

### 调用示例
```http
POST /api/v1/creative/assets/from-scene-assembly
Authorization: Bearer <token>
Idempotency-Key: 9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e
Content-Type: application/json
```
```json
{
  "operation_id": "9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e",
  "client_created_at": "2026-12-09T12:30:00Z",
  "payload": {
    "document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10",
    "object_ids": ["sobj_LampGroup00000000001"],
    "expected_units": {
      "objects": "18",
      "object:sobj_LampGroup00000000001": "18",
      "object:sobj_LampGroup00000000001:content": "18",
      "object:sobj_LampStand00000000002": "15",
      "object:sobj_LampStand00000000002:content": "16",
      "object:sobj_LampLight00000000003": "17",
      "object:sobj_LampLight00000000003:content": "17"
    },
    "origin": [2.0, 0, -1.5],
    "mount": "floor",
    "bounds": {"min": [-0.35, 0, -0.35], "max": [0.35, 1.65, 0.35]},
    "thumbnail_upload_id": "ccup_8899",
    "target": {"title": "复古暖光落地灯套件", "group_ids": ["ccag_prop01"]}
  }
}
```
201 成功响应：
```json
{
  "asset_id": "ccas_asm01",
  "revision": "1",
  "content_revision_id": "ccrv_asm01",
  "library_revision": "302",
  "tag_mapping": {},
  "reused": false,
  "title": "复古暖光落地灯套件",
  "description": ""
}
```
409 冲突响应（弹框打开期间助手改了灯光强度）：
```json
{
  "error": {
    "code": "creative_document_conflict",
    "message": "文档已被修改",
    "details": {
      "conflicts": [{"unit": "object:sobj_LampLight00000000003:content", "expected_rev": "17", "current_rev": "19"}]
    }
  }
}
```

### 兼容与变更
首次定义，纯增量端点。前端从资产库放入场景不新增 HTTP 端点，复用既有 `add_objects` 提交解包后的根 `group` 与子树。资产列表、facet、资产详情的 `kind` 枚举追加 `assembly`，并更新 OpenAPI 与 `make generate` 生成物。

## api: ADD 助手组合资产读取与放置

### 用途与调用
- **用途**：打通内置助手对组合资产（`assembly`）的检索、读取（含缩略图与清单）和一键场景解包放置，以及外部 MCP 助手对组合资产的只读检索与读取。
- **消费者**：站内创意助手运行（`creativeagent`：全部三项）；外部 MCP 连接（`creativemcp`：仅既有的只读 `search_assets` 与 `read_asset`；外部 `edit_scene(place_assembly)` 待并行活动 Epic `creative-mcp-server` C2 接入外部场景写入后自动继承）。
- **调用**：扩展既有工具 `search_assets@2`、`read_asset@1` 与 `edit_scene@1`（不新增顶层工具名）。
- **权限**：受账号隔离、场景写入权限、`media_metadata` / `image_preview` 外发同意与资产库检索开关约束（与 `model` / `material` / `pose` 资产完全一致）；`withoutThumbnail` 在外发失权或图片预算超限时保留组合正文仅标 `thumbnail_omitted`。

### 请求与响应扩展

1. **`search_assets@2`**：`kind` 枚举新增 `"assembly"`（由 `creativelibrary.AssetKinds()` 驱动）。返回项在 `kind = "assembly"` 时不输出缩略图宽高，附加要点：
   - `assembly`: `{object_count, kind_counts, size_m: [w, h, d], mount, model_count, has_lights, has_cameras, has_volumes}`。

2. **`read_asset@1`**：当目标修订为 `assembly` 时，校验 `media_metadata` 后返回（内置与外部 `external_read.go` 同口径）：
   - `{reference, content_revision_id, assembly: {mount, size_m, bounds, object_count, kind_counts, objects: [{local_id, parent_local_id, kind, name, position, model_name?, builtin?, light_type?}], source?}, image_revision_id?, thumbnail_omitted?, omitted?}`；
   - 不返回 `generator.code`；超出单次工具结果预算时裁剪尾部 `objects` 明细并在 `omitted` 中标明；满足模型看图能力与 `image_preview` 同意时附 256×256 PNG 缩略图。

3. **`edit_scene@1` 新增操作 `place_assembly`**（全局结构操作，列入 `opsOnTheObjectList`，**禁止与 `frame` 参数或同批其他 `add_objects`/`remove_objects`/`reparent_objects`/`place_assembly` 混用**）：

| 字段 | 类型 | 必传 | 缺省 / 约束 |
|---|---|---|---|
| `op` | `"place_assembly"` | 是 | — |
| `assembly_revision_id` | string（`ccrv_…`） | 是 | 须为本账号且经 `EditInput.ReadableAssembly` 回调校验可读的 `assembly` 内容修订 |
| `name` | string ≤ 80 字符 | 否 | 解包后根 `group` 的名称；省略时取对应资产标题（或「组合」） |
| `parent_id` | string \| `null` | 否 | 缺省 `null`；可挂到场景内任意存量对象下 |
| `order` | integer ≥ 0 | 否 | 省略时追加至目标父级末尾 |
| `transform` | `{position?, rotation?, scale?}` | 否 | 根 `group` 的局部变换，缺省原点/单位旋转/单位缩放；`yaw_deg` / `look_at` / `transform.rotation` 互斥规则同 `add_objects` |
| `yaw_deg` / `look_at` | 同 `add_objects` | 否 | 选其一，与 `transform.rotation` 互斥 |

- **服务端展开规则与管线顺序**：
  - 经 `EditInput.ReadableAssembly` 单次鉴权 `assembly_revision_id` 后，从不可变 `payload.assembly` 读取全部子物件，复核每个引用的模型修订与贴图修订仍可展示（未撤销权利）；
  - 展开严格插在 `fillBuiltinMaterials` / `resolveSlots` **之后**（保留组合内内置素体的原始材质槽配置），先按目标位置与 `yaw_deg`/`look_at` 算好根 `group` 变换，再分配新 `sobj_…` ID、重映射内部 `parent_local_id` 与 `focus_local_id`，转为单条标准 `add_objects` 进入 `Touched`/`checkBaseline` 与写入流程；
  - 写入结果沿用既有 `EditResult` 外形（`written_revision` 为整数），新增可选字段 `root_object_id` 指向解包根 `group` ID；`added_object_ids` 以根 `group` ID 居首，超出 `maxListedEntries`（200）时截断并附 `added_objects_omitted` 计数（防大组合撑爆上下文）。

### 失败响应
| 错误码 | 触发条件 | 助手处理 |
|---|---|---|
| `creative_tool_refused` | 与 `frame` 同批传入；同批与 `add_objects`/`remove_objects`/`reparent_objects` 或另一条 `place_assembly` 混用（重复触达 `objects`）；参数字段互斥或越界 | 按错误说明修正调用 |
| `creative_asset_unavailable` / `not_found` | `assembly_revision_id` 不存在、非 `assembly`、无权限访问或未开资产库检索同意 | 重新搜索或告知创作者开启资产库权限 |
| `creative_model_unavailable` / `creative_image_unavailable` | 组合内某个模型或贴图权利已被撤销而不可展示 | 告知创作者该组合内含不可用素材 |
| `creative_size_limit` | 解包后场景物件总数 > 2000、去重模型修订 > 300、摄像机 > 32、体积 > 8、去重图片 > 64 或快照 > 512 KiB | 告知创作者先精简场景 |

### 调用示例
```json
{
  "document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10",
  "based_on_revision": 18,
  "operations": [
    {
      "op": "place_assembly",
      "assembly_revision_id": "ccrv_asm01",
      "name": "沙发旁落地灯",
      "transform": {"position": [1.8, 0, -2.2]},
      "yaw_deg": 45
    }
  ]
}
```
成功结果片段（沿用 `EditResult`）：
```json
{
  "written_revision": 19,
  "root_object_id": "sobj_NewRootGrp00000000001",
  "added_object_ids": [
    "sobj_NewRootGrp00000000001",
    "sobj_NewStand000000000002",
    "sobj_NewLight000000000003"
  ]
}
```

### 兼容与变更
新增工具参数与说明会改变 Agent 工具检查点指纹，上线遵循 `docs/dev/agent-skills-tools.md`「排空后升级」策略；历史已提交步骤的回执重放不受影响。外部 MCP 本期同步暴露只读 `search_assets(kind="assembly")` 与 `read_asset(assembly)`，不提前引入外部 `edit_scene`（由并行活动 Epic `creative-mcp-server` C2 负责开放并自动继承 `place_assembly`）。
