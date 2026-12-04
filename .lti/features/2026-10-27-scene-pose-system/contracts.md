<!-- 本 Epic 的目标契约 delta。已批准不代表已实现；项目 .lti/contracts/ 记录已交付事实。
子项 1（scene-timeline-shots）交付「data: MODIFY 导出图来源」「architecture: MODIFY 场景模块」及之前的条目；子项 2（scene-glb-import）交付「patterns: MODIFY 几何模块契约」「data: MODIFY 模型资产」，以及「data: MODIFY 场景文档」「data: MODIFY 模型内容」「api: 导入模型到资产库」当时的版本。
修订 v6：子项 3（scene-skinned-humanoid）在现行契约上再改「data: MODIFY 场景文档」「data: MODIFY 模型内容」「api: MODIFY 导入模型到资产库」（正文为改后的完整章节），并交付「data: MODIFY 内置贴图库」及之后的全部条目。
修订 v9：子项 4（scene-pose-mode）在现行契约上再改「data: MODIFY 场景时间线」「api: MODIFY 场景时间线命令」「data: MODIFY 场景文档」（正文为改后的完整章节，原为子项 1、3 交付的版本），并交付「glossary: ADD 姿态」。修订 v10（子项 4 批准时）：`data: 场景文档`「姿态」的四元数存储时取 w ≥ 0，骨骼通道的关键帧不取。修订 v11（子项 4 实施中）：底座规定一个单元在一批里只能出现一次，换模型与清除姿态写不进同一批的两个操作，改为 `set_instance_model` 的显式开关 `drop_incompatible_pose`（`api: 场景模型命令` 随子项 4 再修改，正文为改后的完整章节）。修订 v12（子项 4 方案评审）：场景里存的标准骨骼旋转改为相对模型自身静止姿势的变化 p_b，经静止姿势的标准空间旋转 r_b 换成 q_b = r_b · p_b；求值后的姿态按存储规则规范化后再计入指纹。`patterns: 标准人形骨骼` 随子项 4 修改（正文以子项 3 交付的版本为底）。修订 v13（子项 4 收尾对齐）：同步 `scene-transparent-background` 已合入 `data: 场景文档` 的 `scene.render.transparent_background` 定义与演进说明，避免子项 4 结案时覆盖现行契约。修订 v14（子项 5 起草前，经方案评审修正）：新增 `data: ADD 姿态资产`、`data: ADD 内置姿态库`、`api: ADD 姿态存入资产库`、`api: ADD 姿态存新版本`，并在现行契约上再改 `data: MODIFY 内置贴图库`（开放 `source: builtin` 的 `kind: "pose"` 与合并顺序）与 `patterns: MODIFY 标准人形骨骼`（模型根空间静止腿长、跨体型骨盆位移缩放与姿态库混合换算规则）；子项 6 的条目在起草前由 Epic 修订补全。 -->

## glossary: ADD 分镜

- 定义：3D 场景时间线上的一个标记，记着帧号和绑定的摄像机；渲染这个分镜，就是按这一帧求值整个场景，再用这台摄像机出图。
- 不是：策划文档里的「镜头」（策划镜头引用分镜，可以引用一个主分镜和几个备选分镜）；也不是摄像机（多个分镜可以绑定同一台摄像机）。
- 边界场景：同一瞬间从两个机位拍，是相邻两帧上的两个分镜，绑定不同的摄像机；主体换了动作，是另一帧上的分镜。一个场景里的帧号不重复。
- 拼写：代码 `marker`，ID 前缀 `smk_`；界面「分镜」；字段 `scene.timeline.markers[]`、`marker_id`。

## glossary: ADD 关键帧通道

- 定义：物件的一个可动画属性在各帧上的关键帧序列。属性有通道时，它在每一帧的值由通道求出；没有通道时取基础值，所有帧共用。
- 不是：物件在某一帧的整份快照；不是形态键（形态键是网格的顶点形变，本项目尚未支持）。
- 边界场景：主体在分镜 2 往前走了一步，是主体 `transform.position` 通道上第 2 帧的关键帧；挪动没有通道的桌子，改的是桌子的基础值，所有分镜里的桌子都变。
- 拼写：代码 `channel`、`keyframe`；字段 `objects[].animation.<path>.keys[]`；界面「关键帧」。

## patterns: ADD 关键帧求值

- 约定：
  - 场景按帧求值只有一套规则，Go（`backend/internal/creativescene` 的求值器）与 TS（`frontend/src/creative-scene` 的求值器）各实现一份，两端跑同一份测试向量：`backend/internal/creativescene/testdata/keyframe_eval.json`，由 `make generate` 复制到前端，`make generate-check` 比对漂移。改规则时先改测试向量。
  - 帧号是非负整数。通道的关键帧按帧号严格递增。
  - 帧在第一个关键帧之前时取第一个关键帧的值，在最后一个关键帧之后时取最后一个的值。
  - 帧落在两个关键帧之间时，按左边关键帧的 `interp` 计算：
    - `constant` 取左值。
    - `linear`：数值和数组逐分量线性插值，t = (帧 − 左帧) / (右帧 − 左帧)；四元数在点积为负时先把右值取反（走最短路径），再做球面线性插值，结果归一化。两个四元数夹角小于 1e-6 弧度时退化为线性插值后归一化。
  - 离散属性（布尔、枚举、字符串和 `aspect`、`sensor_mm`、`focus_object_id`）只允许 `constant`。
  - 求值不改写快照：有通道的属性以求值结果为准，基础值保留但不参与这一帧。
  - 求值结果的使用方：渲染、导出、渲染指纹、助手读取。不要在别处另写插值。
- 为什么：服务端按求值结果算渲染指纹，编辑器按求值结果出图，两边差一点就会误报过时或导出与视口不一致。规则很小，与 manifest 算法一样在两端各实现一份，比在服务端引入 JS 运行时简单。
- 不适用于：贝塞尔插值和曲线编辑（后续加 `interp = "bezier"` 时扩展本条）；蒙皮后的顶点不由求值器计算，求值器只给出骨骼通道的值。
- 例子：子项 1 交付后补充求值器所在的文件和符号。

## data: MODIFY 场景时间线

### 用途与存储角色
- **用途**：扩展 `data: 场景文档`，记录分镜标记和物件属性的关键帧通道。一个场景因此可以有多个分镜，每个分镜的物件位置、可见性、摄像机参数和角色姿态可以不同，没有通道的属性所有分镜共用。
- **存储**：与场景文档相同，位于快照载荷（`schema_version = 1`）内：`scene.timeline` 在新单元 `timeline` 内；`objects[].animation` 按属性归入物件现有的两个单元（见下「单元」）。不新增表或列。
- **角色**：权威主数据。按帧求值的结果是派生量，不落库（`patterns: 关键帧求值`）。
- **所有权**：只有 `creativescene` 经场景命令写入（`api: ADD 场景时间线命令`），写入者是摄影师（编辑器）或助手（`edit_scene`）。读取方是编辑器、渲染端、渲染指纹和助手工具。

### 结构与身份

`scene.timeline`：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `scene.timeline` | object | 否 | 读取没有这个字段的快照时补 `{fps: 24, markers: []}` |
| `timeline.fps` | integer 1…120 | 是 | 24。本 Epic 只用于时间线面板的刻度显示，不影响静态分镜的渲染；以后的动画播放按它换算时间 |
| `timeline.markers[]` | array，≤ 200 | 是 | 按 `frame` 升序存储（服务端写入时排序） |
| `markers[].id` | string，`smk_<21 位 nanoid>` | 是 | 客户端生成，场景内唯一，删除后不复用（同物件 ID 的规则） |
| `markers[].name` | string ≤ 80 字符 | 是 | 可为空串；界面上为空时显示「分镜 N」（按帧序编号） |
| `markers[].frame` | integer 0…100000 | 是 | **场景内不重复** |
| `markers[].camera_object_id` | string，物件 ID 或 `""` | 是 | 写入时非空就必须指向修改后场景里 `kind = camera` 的物件；之后摄像机被删除不算违反契约，这个分镜视为「未绑定摄像机」，不能导出或回看，编辑器和助手工具都会提示 |

`objects[].animation`：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `objects[].animation` | object，键为通道路径 | 否 | 缺省 `{}`；没有通道时存储时去掉这个字段 |
| `animation.<path>.keys[]` | array，1…1000 项 | 是 | 帧号严格递增；没有关键帧的通道不存储 |
| `keys[].frame` | integer 0…100000 | 是 | — |
| `keys[].value` | 按路径的类型 | 是 | 约束与对应的基础值字段相同；四元数写入时长度与 1 的差 ≤ 1e-3，存储时归一化 |
| `keys[].interp` | `"linear"` \| `"constant"` | 否 | 连续属性缺省 `linear`，离散属性只允许并缺省 `constant`；存储时补齐 |

可动画的路径（白名单；以后的灯光和环境属性经 Epic 修订加入）：

| 路径 | 物件 | 值 | 类别 | 所在单元 |
|---|---|---|---|---|
| `transform.position` | 全部 | `[x, y, z]`，同 `transform.position` | 连续 | `object:<id>` |
| `transform.rotation` | 全部 | `[x, y, z, w]` 单位四元数 | 连续（球面插值） | `object:<id>` |
| `transform.scale` | 全部 | `[x, y, z]`，同 `transform.scale` | 连续 | `object:<id>` |
| `visible` | 全部 | boolean | 离散 | `object:<id>` |
| `camera.focal_mm` | `camera` | 同 `objects[].camera` | 连续 | `object:<id>:content` |
| `camera.f_stop`、`camera.focus` | `camera` | 同上 | 连续 | `object:<id>:content` |
| `camera.exposure_compensation`、`camera.iso`、`camera.shutter_s` | `camera` | 同 `data: 摄像机曝光` | 连续 | `object:<id>:content` |
| `camera.sensor_mm`、`camera.aspect`、`camera.depth_of_field`、`camera.focus_object_id`、`camera.exposure_mode` | `camera` | 同上 | 离散 | `object:<id>:content` |
| `pose.<标准骨骼名>.rotation` | `model_instance`，模型有人形映射 | `[x, y, z, w]` 单位四元数，同 `objects[].pose`（scene-pose-system 子项 4） | 连续（球面插值） | `object:<id>:content` |
| `pose.hips.position` | 同上 | `[x, y, z]` 米，同 `objects[].pose` 的 `hips.position` | 连续 | `object:<id>:content` |
| `pose.node:<节点下标>.rotation` | `model_instance`，模型带骨架 | 单位四元数，同 `objects[].pose` | 连续（球面插值） | `object:<id>:content` |

- 路径不在白名单里，或者与物件的 `kind` 不符（例如方块写 `camera.focal_mm`），返回 400 并指出路径。
- `camera.focus_object_id` 的关键帧值按基础值的规则校验：写入时非空就必须指向修改后场景里的 `primitive`、`model_instance` 或 `group`，且不是摄像机自己。
- `near`、`far`、`label` 和物件的名称、锁定、父级、顺序、模型、材质槽都不能打关键帧（Epic design 不变量 P4）。
- **骨骼通道**（scene-pose-system 子项 4）：
  - 基础值是 `objects[].pose` 里这根骨骼的同名字段（`data: 场景文档`「姿态」）；没有这一项时为单位四元数或零位移，也就是静止姿势。
  - 路径里的骨骼按 `objects[].pose` 的键规则校验：标准骨骼名要求模型有人形映射（不要求这根骨骼在映射里），`node:<下标>` 要求下标是模型骨架摘要里的关节，`position` 只在 `hips` 上。
  - 关键帧的值按 `objects[].pose` 的规则存储：四元数归一化后保留 6 位小数，位移保留 5 位小数；四元数不统一 w 的符号（修订 v10）。
  - 实例换模型后，通道与 `objects[].pose` 一样要和新模型兼容；不兼容的由换模型的操作按调用方的要求去掉（`drop_incompatible_pose`，`api: 场景时间线命令`「交互规则」）。

### 分镜帧必有关键帧
- **规则**（Epic design 不变量 P8）：一个属性只要有通道，它在每个分镜的帧上都必须有关键帧。分镜的画面因此只由关键帧决定，不受外推和插值影响；分镜之外的帧可以另有关键帧。
- **检查时机**：服务端在每批命令应用后检查，不满足时整批拒绝（400）。检查范围如下：
  - 本批写到的通道（`add_objects` 带的 `animation`，`update_objects` 的 `animation`）。
  - 本批改了 `timeline.markers` 时，检查全部通道。
  - `restore` 和 `restore_units` 不检查：恢复部分单元后可能出现缺口。
- **缺口的处理**：求值仍按 `patterns: 关键帧求值` 进行，结果有定义。读取方要提示缺口：编辑器在时间线上标出缺口，助手的 `read_scene` 在结果里列出「通道 × 分镜」的缺口。之后对这条通道或分镜列表的写入，要连同补齐缺口一起提交。
- **由调用方在同一批里写全的操作**（Epic design「编辑语义」S1–S6），服务端不隐式补帧：
  - 首次创建通道（在任意一帧）：其他每个分镜的帧写修改前的值，基础值保持修改前的值。
  - 新建分镜：每条通道在新帧写基础值。复制分镜：每条通道在新帧写被复制分镜的求值结果。
  - 改分镜帧号：每条通道的关键帧随分镜挪到新帧。
  - 删除分镜：删掉每条通道在这一帧的关键帧。
  - 添加只属于当前分镜的物件：基础值 `visible = false`，`visible` 通道在当前分镜为 `true`，其他分镜为 `false`。

### 单元
- 新增单元 `timeline`，存 `scene.timeline` 的全部内容。
- 通道不新增单元，归入它的属性原来所在的单元：
  - 摆放类路径（`transform.*`、`visible`）在 `object:<id>`。
  - 摄像机路径在 `object:<id>:content`。
  - 改通道与改同一属性的基础值按同一单元做并发控制。
  - 这样每个物件仍然只占两个单元，单元总数（上限 4096）只多一个 `timeline`。

### 客户端任务的分镜字段
`data: 场景客户端任务` 的现有请求外形不变，增加以下可选字段。本节定义它们，那一节的修改由 `creative-mcp-server` 的子项负责，两边不互相改写正文：

- `render_view`：
  - 新增第四种选择方式 `{marker_id}`：按这个分镜的帧求值，用它绑定的摄像机渲染，画幅取这台摄像机在这一帧的 `aspect`。
  - 分镜不存在或未绑定摄像机时，工具直接返回错误、不建任务。
  - `depth_of_field = true` 可以与 `marker_id` 一起用，条件是这台摄像机在这一帧求值后 `depth_of_field` 为 `true`。
  - 其他三种方式（`camera_object_id`、`viewpoint`、`preset`）增加可选的 `frame`（integer 0…100000，缺省 0），按这一帧求值。
- `export_shots`：
  - 新增 `marker_ids`（数组，不重复，与 `camera_object_ids` 二选一）。
  - 工具没指定时：场景有分镜就取全部分镜（按帧序），没有分镜就照旧取全部摄像机。
  - 有分镜未绑定摄像机时，工具直接返回错误、不建任务，并列出这些分镜。
  - 结果的 `nodes[]` 增加 `marker_id`（按摄像机导出时为 null）。

### 访问模式与保证
- **写**：按 `api: ADD 场景时间线命令` 的规则在文档行锁内校验并应用，与其他场景命令同一事务。由应用保证：
  - 标记 ID 唯一、帧号不重复、摄像机引用合法。
  - 通道路径在白名单内并与 `kind` 相符。
  - 关键帧帧号严格递增，值合法。
  - 分镜帧必有关键帧（检查范围见上）。
  - 全场景关键帧总数 ≤ 20000（初始值，子项 1 实测后调整），快照仍 ≤ 512 KiB。骨骼通道不另设上限：三个人形角色、十五个分镜、每根标准骨骼都打关键帧时约 2500 个关键帧、140 KB（scene-pose-system 子项 4 验收时实测）。
- **读**：读取场景时随快照原样返回；服务端解码时补齐 `timeline` 的缺省值和 `interp`。
- **求值**：按 `patterns: 关键帧求值`。渲染指纹、导出放置和助手读取在服务端求值；编辑器和渲染端在浏览器里求值。
- **删除**：删除物件时，它的通道随物件一起删除；被删的摄像机仍可能被分镜引用（见上）。
- **恢复**：`restore` 和 `restore_units` 按单元恢复：`timeline` 单元恢复分镜标记；物件单元恢复时，这个单元里的通道一起恢复。

### 生命周期与演进
- 不迁移：没有 `timeline` 和 `animation` 就是没有分镜、没有通道，求值结果就是现在的快照，画面和渲染指纹都不变。
- 前后端同一版本上线：旧编辑器不认识这两个字段，`update_objects` 整体替换不会丢失它们（字段不在旧编辑器写的键里），但旧编辑器会按基础值显示有通道的物件，与新编辑器不一致。回滚到不认识它们的后端会读取失败，只做前向修复（同修订 v17）。
- scene-pose-system 子项 4：白名单加入骨骼通道 `pose.*`。不迁移：已有场景没有骨骼通道。旧编辑器不认识这些路径，按基础值显示姿态，前后端同一版本上线，回滚只做前向修复。
- 后续：
  - `interp = "bezier"`（动画播放和曲线编辑时加）。
  - 灯光、天空、雾的通道。
  - 密集动画拆出快照存储。

## api: MODIFY 场景时间线命令

### 用途与调用
- **用途**：编辑分镜标记、物件的关键帧通道和角色的基础姿态。
- **消费者**：前端场景编辑器（outbox）；助手工具 `edit_scene` 经同一领域命令，不经 HTTP。
- **调用**：与 `api: 提交场景命令` 同一端点和外层（`POST /api/v1/creative/documents/{id}/commands`，`Idempotency-Key` 必填）。本条目新增一个操作 `set_timeline`，并给 `add_objects`、`update_objects` 增加 `animation` 字段和 `pose` 字段（scene-pose-system 子项 4）。外壳规则不变：整批原子、按单元乐观并发、每个单元在一批里最多出现一次。
- **权限**：同 `api: 提交场景命令`。

### 请求

新增操作：

| op | 字段 | 涉及单元 |
|---|---|---|
| `set_timeline` | `timeline`：按键合并。`fps` 可省略；`markers` 可省略，写了就整体替换整个分镜列表（元素外形见 `data: ADD 场景时间线`） | `timeline` |

现有操作的新字段：

| op | 新字段 | 规则 | 涉及单元 |
|---|---|---|---|
| `add_objects` | `objects[].animation` | 完整的通道对象，外形与校验见数据契约。用于复制带动画的物件、撤销删除 | 同 `add_objects` |
| `update_objects` | `updates[].animation` | `{clear?: [path], delete?: [{path, frame}], set?: [{path, frame, value, interp?}]}`，至少一项。按 `clear` → `delete` → `set` 的顺序应用：`clear` 删掉整条通道；`delete` 删掉这一帧的关键帧，帧上没有关键帧时忽略；`set` 按帧覆盖或插入。通道删空后不再存储。同一项里可以同时改基础值，例如删掉最后一个关键帧时，把基础值写成删除时这一帧的求值结果 | 每条路径按数据契约的「所在单元」：摆放类路径涉及 `object:<id>`，摄像机路径和骨骼路径涉及 `object:<id>:content`；与同一项里的基础值改动合并计算 |
| `add_objects` | `objects[].pose` | 完整的基础姿态，外形与校验见 `data: 场景文档`「姿态」。用于复制摆好姿势的角色、撤销删除 | 同 `add_objects` |
| `update_objects` | `updates[].pose` | 按骨骼合并：`{<骨骼>: {rotation?, position?} \| null}`，至少一个键。写到的骨骼按字段合并；`null` 让这根骨骼回到静止姿势（去掉这一项）；没写的骨骼不变。姿态模式的「清除旋转」「清除位移」就是写单位四元数、零位移或 `null` | `object:<id>:content` |

- 首次创建通道、新建分镜、复制分镜、改分镜帧号、删除分镜、添加只属于当前分镜的物件，都由编辑器和助手的工具层在同一批里写全（`data: ADD 场景时间线`「分镜帧必有关键帧」），例如 `set_timeline` 加上 `update_objects` 的 `animation`。服务端不隐式补帧，只检查结果。
- 一批里 `set_timeline` 最多一个（`timeline` 单元只能出现一次）。
- 姿态的基础值与骨骼通道走同一套编辑语义：骨骼没有通道时改 `pose`，所有分镜都变；有通道时在分镜帧上写 `animation`（Epic design「编辑语义」）。

### 成功响应
与 `api: 提交场景命令` 相同：回执 `revision`、`changed_units`、`annotated_units`、`removed_units`、`reset_required`。不增加字段。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 有通道的属性在某个分镜帧上缺少关键帧（`details.missing` 列出 `[{object_id, path, marker_id, frame}]`，最多 50 项）；标记 ID 重复或格式不对、帧号重复或越界、`camera_object_id` 不指向摄像机；通道路径不在白名单或与物件 `kind` 不符；关键帧帧号不递增、值越界、四元数长度偏差过大、离散属性写了 `linear`；`focus_object_id` 的关键帧值不可对焦；`expected` 缺少新字段涉及的单元。姿态（子项 4）：`pose` 或骨骼通道写在不带骨架的物件上、标准骨骼名不在列表里或模型没有人形映射、`node:` 下标不是关节、`position` 写在 `hips` 以外、一项一个字段都没有；本批之后有模型实例的姿态或骨骼通道与它的模型不兼容，通常是 `set_instance_model` 换了模型而没有带 `drop_incompatible_pose`（`details.incompatible` 列出 `[{object_id, key}]`，`key` 是 `pose` 的键或骨骼通道的路径，最多 50 项）。`details.field` 指出字段路径，例如 `operations[0].updates[2].animation.set[1].value` | 修正，不可原样重试 |
| 404 | `not_found` | 同 `api: 提交场景命令` | 同左 |
| 409 | `creative_document_conflict` | 任一单元的 `rev` 与 `expected` 不符，`details.conflicts` 同现有规则 | 重读后重新应用 |
| 409 | `creative_state_conflict` | 场景在回收站 | 先恢复场景 |
| 413 | `creative_size_limit` | 分镜超过 200 个、单个通道超过 1000 个关键帧、全场景关键帧超过 20000 个，或应用后快照 > 512 KiB；`details.limit` 给出触发的上限 | 减少分镜或关键帧 |

### 交互规则
- **原子性、幂等、并发**：同 `api: 提交场景命令`。
- **姿态与模型的兼容**（子项 4）：每批应用后，每个模型实例的 `pose` 和骨骼通道都要与它当时的模型兼容：
  - 标准骨骼名的键和路径要求模型有人形映射。
  - `node:<下标>` 要求下标是关节；本批用 `set_instance_model` 换了模型、而新旧骨架指纹不同时，这些键和路径不再有效。
  - 不兼容的不会被悄悄去掉：调用方换模型时在 `set_instance_model` 上带 `drop_incompatible_pose: true`，由这个操作去掉新模型接不住的键和通道，响应的 `poses_cleared` 列出去掉了什么（`api: 场景模型命令`，修订 v11）。不带这个开关就返回 400。编辑器和助手的工具层换模型时都带上它，并按 `poses_cleared` 提示摄影师哪些姿态被去掉。
  - 修订 v11 之前这里要求调用方在同一批里另写 `update_objects` 清除，但换模型和清除都写同一个内容单元，底座不允许一个单元在一批里出现两次，所以改为换模型操作自带的开关。
  - 内置男、女素体之间互换时都有人形映射，姿态和骨骼通道原样保留。
- 不适用：分页、异步、限流（沿用全局请求体上限）。

### 调用示例

场景已有分镜「回头」（第 0 帧）。新建分镜「拔剑」（第 10 帧），并在这一镜把主体往前挪：主体的位置原来没有通道，所以按首次创建通道的规则，第 0 帧写修改前的位置（即基础值 `[0, 0, -1.2]`），第 10 帧写新位置：

```json
{"operation_id": "9b1c2d3e-4f50-4a61-8b72-c3d4e5f60718", "client_created_at": "2026-11-10T09:00:00Z",
 "payload": {
   "expected": {"timeline": "3", "object:sobj_Body7xQ2mN9pL4tR6vW8yZ": "5"},
   "operations": [
     {"op": "set_timeline", "timeline": {"markers": [
       {"id": "smk_A1b2C3d4E5f6G7h8I9j0K", "name": "回头", "frame": 0, "camera_object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ"},
       {"id": "smk_L1m2N3o4P5q6R7s8T9u0V", "name": "拔剑", "frame": 10, "camera_object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ"}]}},
     {"op": "update_objects", "updates": [
       {"object_id": "sobj_Body7xQ2mN9pL4tR6vW8yZ",
        "animation": {"set": [{"path": "transform.position", "frame": 0, "value": [0, 0, -1.2]},
                              {"path": "transform.position", "frame": 10, "value": [0.4, 0, -1.2]}]}}]}]}}
```

```json
{"revision": "42", "changed_units": ["timeline", "object:sobj_Body7xQ2mN9pL4tR6vW8yZ"], "annotated_units": [], "removed_units": [], "reset_required": false}
```

```json
{"error": {"code": "validation_failed", "message": "transform.position 在分镜「回头」（第 0 帧）上缺少关键帧",
  "details": {"missing": [{"object_id": "sobj_Body7xQ2mN9pL4tR6vW8yZ", "path": "transform.position", "marker_id": "smk_A1b2C3d4E5f6G7h8I9j0K", "frame": 0}]}}}
```

姿态示例（子项 4）：场景有分镜「回头」（第 0 帧）和「拔剑」（第 10 帧），女素体的左上臂还没有通道。在「拔剑」里用姿态模式把它抬起并打关键帧：按首次创建通道的规则，第 0 帧写修改前的值（基础姿态里没有这根骨骼，即单位四元数），第 10 帧写新值；同一项里把手肘的基础姿态清回静止：

```json
{"operation_id": "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f70819", "client_created_at": "2026-11-13T09:00:00Z",
 "payload": {
   "expected": {"object:sobj_Body7xQ2mN9pL4tR6vW8yZ:content": "7"},
   "operations": [
     {"op": "update_objects", "updates": [
       {"object_id": "sobj_Body7xQ2mN9pL4tR6vW8yZ",
        "pose": {"leftLowerArm": null},
        "animation": {"set": [{"path": "pose.leftUpperArm.rotation", "frame": 0, "value": [0, 0, 0, 1]},
                              {"path": "pose.leftUpperArm.rotation", "frame": 10, "value": [0, 0, 0.5, 0.866025]}]}}]}]}}
```

同一写法用在没有人形映射的机器人模型上：

```json
{"error": {"code": "validation_failed", "message": "物件「机器人」的模型没有人形映射，不能写标准骨骼的姿态",
  "details": {"field": "operations[0].updates[0].pose.leftUpperArm", "incompatible": [{"object_id": "sobj_Robot2xQ9mN4pL7tR1vW3", "key": "leftUpperArm"}]}}}
```

### 兼容与变更
- 只增加操作和可选字段，旧客户端不会发送它们。
- `update_objects` 的 `animation` 是增量写法，不整体替换。旧编辑器改基础值时不会碰到已有的通道。
- 回滚到不认识这些操作的后端会返回 400，前端同一版本上线。
- 子项 4：`pose` 字段和骨骼路径只是追加。`update_objects` 的 `pose` 按骨骼合并，旧编辑器不写它，也不会碰到已有的姿态。前后端同一版本上线。

## api: MODIFY 导出分镜

### 用途与调用
- **用途**：把渲染端出的导出图落成画布图片节点，并记录 `based_on`。
- **消费者**：前端编辑视图（摄影师点导出）。助手导出不调用本接口，图片清单随 `api: 完成场景客户端任务` 提交，放置规则与本接口相同。
- **调用**：`POST /api/v1/creative/documents/{id}/scene-exports`，`Idempotency-Key` 必填，外层为公共约定。
- **权限**：场景和目标画布都属于当前账号，画布未归档，且场景节点在该画布上、指向这个场景。

### 请求
`payload`：

| 字段 | 类型 | 必传 | 说明 |
|---|---|---|---|
| `canvas_id` | string | 是 | 场景节点所在画布 |
| `scene_node_id` | string | 是 | 场景节点；新节点放在它的右侧，与它同一父级 |
| `scene_revision` | CreativeRevision | 是 | 出图时的场景修订；必须等于或早于当前修订，并且仍存在 |
| `shots` | array，1–32 | 是 | 每个分镜（或每台摄像机）一项；节点按这个顺序逐行排列 |
| `shots[].marker_id` | string | 与 `camera_object_id` 二选一 | 在 `scene_revision` 的 `timeline.markers` 里存在，且绑定的摄像机在该修订里存在、`kind=camera`。分镜不重复。渲染端按这个分镜的帧求值、用它的摄像机出图 |
| `shots[].camera_object_id` | string | 与 `marker_id` 二选一 | 在 `scene_revision` 里存在且 `kind=camera`；按第 0 帧求值。摄像机不重复。只用于没有分镜的场景和旧客户端 |
| `shots[].images` | array，1–3 | 是 | `{pass:"clay"\|"line"\|"lit", upload_id}`，同一镜头内 `pass` 不重复；暂存图片就绪、未消费、类型为图片。全部镜头合计 ≤ 48 张 |

一次请求里的 `shots` 只能全部用 `marker_id`，或全部用 `camera_object_id`。

### 成功响应
200：`{change_id, scene_revision, nodes:[{marker_id, camera_object_id, pass, node_id, content_revision_id, lens}]}`。
- `marker_id` 在按摄像机导出时为 null；`camera_object_id` 总是返回，是渲染所用的摄像机。
- 节点经画布命令层在一次修改里创建，可以在画布上一次撤销。`lens` 与节点 `based_on.lens` 相同，按这个分镜那一帧求值后的摄像机计算。
- 位置：从场景节点右侧 80 起，每个镜头一行、每种方式一列（按 `clay`、`line`、`lit` 的顺序），节点宽 300、高按这一帧摄像机的画幅；整块与同一父级下的已有节点相交时，下移到相交节点下方。
- 标题：按分镜导出时，分镜名非空就用分镜名，否则用「分镜 N」（N 是它在帧序里的序号）；按摄像机导出时，摄像机 `label` 非空就用它，否则用物件名。后面接「 · clay」「 · 线稿」或「 · 材质光照」。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 外形非法；`pass` 重复；分镜或摄像机重复；同一请求混用 `marker_id` 和 `camera_object_id`；分镜不存在于该修订、未绑定摄像机或绑定的摄像机不存在；摄像机不存在于该修订；`scene_revision` 晚于当前修订或不存在 | 修正 |
| 404 | `not_found` | 场景、画布或场景节点不存在，不属于当前账号，或场景节点不指向这个场景 | 停止 |
| 409 | `archived_read_only` | 画布已归档（沿用画布现有错误码） | 恢复画布后重新导出 |
| 409 | `creative_state_conflict` | 场景在回收站 | 丢弃暂存图片 |
| 409 | `creative_upload_unavailable` | 暂存图片不存在、未就绪、已过期、已被消费或不是图片 | 重新上传后用新的 operation id 重试 |
| 413 | `creative_size_limit` | 图片合计超过 48 张，或画布节点数超过上限 | 分次导出 |

### 交互规则
- **原子性**：全部节点一起创建或都不创建。
- **幂等**：沿用公共约定。网络中断、超时或 5xx 时，用同一 operation id 和 `client_created_at` 重试，得到同一组节点；只有服务端明确拒绝（4xx）时才丢弃暂存图片。
- **过时**：后续场景修改不影响已创建的节点；过时提示由节点视图计算（`data: 导出图来源`）。

### 调用示例
```json
{"operation_id": "4d5e6f70-8192-4a3b-9c4d-5e6f708192a3", "client_created_at": "2026-11-10T14:00:00Z",
 "payload": {"canvas_id": "ccv_12ab", "scene_node_id": "cnode_34cd", "scene_revision": "42",
   "shots": [{"marker_id": "smk_L1m2N3o4P5q6R7s8T9u0V",
              "images": [{"pass": "clay", "upload_id": "cupl_dd44"}, {"pass": "line", "upload_id": "cupl_ee55"}]}]}}
```
```json
{"change_id": "cchg_56ef", "scene_revision": "42", "nodes": [
  {"marker_id": "smk_L1m2N3o4P5q6R7s8T9u0V", "camera_object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ", "pass": "clay", "node_id": "cnode_78a1", "content_revision_id": "ccrev_a1b2",
   "lens": {"focal_mm": 50, "depth_of_field": false, "f_stop": 2.8, "focus_m": 10, "focus_object_name": ""}},
  {"marker_id": "smk_L1m2N3o4P5q6R7s8T9u0V", "camera_object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ", "pass": "line", "node_id": "cnode_78a2", "content_revision_id": "ccrev_a1b3",
   "lens": {"focal_mm": 50, "depth_of_field": false, "f_stop": 2.8, "focus_m": 10, "focus_object_name": ""}}]}
```
```json
{"error": {"code": "validation_failed", "message": "分镜 smk_L1m2N3o4P5q6R7s8T9u0V 在修订 42 中未绑定摄像机"}}
```

### 兼容与变更
首次定义。图片节点 `config` 新增 `based_on`，节点快照新增可选的 `based_on_state`，都属于兼容扩展；旧读取端忽略这些字段。修订 v8（C4 起草时）：错误码对齐画布与暂存的现有实现（归档为 `archived_read_only`，暂存不可用为 `creative_upload_unavailable`）；合计 48 张上限（画布一次修改最多牵动 100 个对象，每张图占节点和版本两个）；响应增加 `scene_revision`；只服务手动导出，去掉 `job_id`，助手导出改随完成任务提交；`based_on` 增加 `content_revision_id` 和 `fingerprint`；写明位置、标题和重试规则。修订 v9（C4 验收中）：`based_on` 和响应的节点增加镜头快照 `lens`，兼容扩展。

`scene-pose-system` 子项 1：`shots[]` 增加 `marker_id`，与 `camera_object_id` 二选一；响应节点增加 `marker_id`。旧客户端只发 `camera_object_id`，行为不变（没有通道的场景按第 0 帧求值就是现在的快照）。前端同一版本上线。

## data: MODIFY 导出图来源

- **用途**：记录画布图片节点由哪个场景、哪个修订、哪个分镜（或哪台摄像机）、哪种导出方式生成，用于提示过时。
- **存储**：`creative_nodes.config` 内的 `based_on` 对象，只对导出产生的 `core.image` 节点写入：`{scene_document_id, scene_revision: CreativeRevision, marker_id, frame, camera_object_id, pass:"clay"|"line"|"lit", content_revision_id, fingerprint, lens}`。
  - `marker_id`、`frame`（`scene-pose-system` 子项 1）：按分镜导出时为分镜 ID 和导出时它的帧号；按摄像机导出时 `marker_id` 为 null、`frame` 为 0。旧节点没有这两个字段，按 null 和 0 读取。
  - `camera_object_id` 是渲染所用的摄像机（按分镜导出时取导出时分镜绑定的摄像机）。
  - `content_revision_id` 是导出时放进节点的那份图片内容修订。
  - `fingerprint` 是 `scene_revision` 的快照按 `frame` 求值后，对这台摄像机、这种导出方式的渲染指纹（带版本前缀，如 `v1:`），客户端只当不透明字符串。
- **镜头快照 `lens`**（修订 v9）：导出时这台摄像机在这一帧求值后的镜头，`{focal_mm, depth_of_field, f_stop, focus_m, focus_object_name}`。`focus_m` 是实际对焦距离（米）：有对焦物件时按物件原点沿视线的深度算出，否则为 `focus`，并夹在 `near`、`far` 之间；`focus_object_name` 是对焦物件的名称，按距离对焦或对焦物件已删除时为空字符串。景深关闭时也照样记录。`lens` 只说明这张图是怎么拍的，不参与过时判断（指纹已计入这些参数）；没有 `lens` 的节点按未知处理。
- **角色**：派生信息，只用于提示，不参与权限和内容。
- **写入**：只由导出的放置流程经画布命令层写入，入口是「导出分镜」接口和 `export_shots` 的完成事务；画布命令的 `add_node` 不接受 `config`，客户端无法写入。写入后不再修改：节点当前内容不是 `content_revision_id`（换了图、切了版本）时，来源信息不生效，所以改图的操作不需要逐一清除它。复制节点时随 `config` 一起复制，内容相同，判断照样成立。
- **读取**：画布节点快照新增可选只读字段 `based_on_state`，只出现在 `based_on` 生效的节点上（不生效时不返回）：
  - `unavailable`：来源场景不存在、在回收站或快照不可展示，不显示过时；
  - `current`：场景之后没有与这张图相关的修改；
  - `stale`：有，前端显示「场景已更新」。
- **助手读取**（修订 v9）：`read_canvas` 返回的节点里，`based_on` 生效的导出图带 `export_source: {scene_document_id, scene_revision, marker_id, frame, camera_object_id, pass, lens, state}`，`state` 即 `based_on_state`。画布的 HTTP 节点快照不变，仍只返回 `based_on_state`。
- **过时判断**：读取时计算，不落库。对场景当前快照按同样的方式求值、算同一种导出方式的渲染指纹，与 `fingerprint` 比较，不同即 `stale`：
  - 按分镜导出的节点：在当前快照里按 `marker_id` 找到分镜，按它**当前的**帧号求值，用它**当前绑定的**摄像机算指纹。分镜已删除、未绑定摄像机或摄像机已删除，都算 `stale`。
    - 分镜挪到别的帧（关键帧随它一起挪），求值结果相同时不算过时。
    - **分镜换绑另一台摄像机算 `stale`**，即使两台摄像机的参数和位置完全相同：指纹计入摄像机 ID，这一点与本条修改之前相同，旧图的指纹因此不变。
  - 按摄像机导出的节点（含旧节点）：按第 0 帧求值，用 `camera_object_id` 算指纹；这台摄像机已不在当前快照里算 `stale`。
  - 指纹只计入求值结果，不计入 `timeline` 和通道本身。所以只改别的分镜的关键帧，这一张不会过时；没有通道和分镜的场景，指纹与本条修改之前完全相同，**指纹版本不升级**。
  - 指纹计入哪些内容见 `scene-editor-3d` design「渲染模式与导出」，按导出方式区分。改动后又改回原样不算过时。指纹版本与当前不同时算 `stale`，不读旧快照重算（修订 v9，读画布不增加查询；指纹版本只在渲染规则变化时升级，届时旧图本来就该重新导出）。

## patterns: MODIFY 几何模块契约

- **约定**：模型的生成代码是一个不含 `import` / `export` 以外语句的 ES 模块文本，由沙箱以注入依赖的方式执行：

```js
export const params = {
  height: { type: 'number', default: 6, min: 2, max: 20, step: 0.1, unit: 'm', label: '高度' },
  broken: { type: 'boolean', default: false, label: '断裂' },
  style:  { type: 'enum', default: 'gothic', options: ['gothic', 'roman'], label: '样式' },
}
export const mount = 'floor' // 'floor' | 'wall' | 'ceiling' | 'free'
export default function build({ params, THREE, lib, rng }) {
  const group = new THREE.Group()
  // ……用 THREE 与 lib（布尔、挤出、旋转体、阵列等标准库）构建
  return group
}
```

- **参数类型**：`number`（`default`、`min`、`max` 必填，`step`、`unit` 可选）、`integer`、`boolean`、`enum`（`options` 1–32 项）、`color`（`#rrggbb`）。每项可带 `label`，最多 32 项。
- **坐标与单位**：米，Y 轴向上，正面朝 +Z。原点：`floor` 为底面中心，`wall` 为背面底边中心，`ceiling` 为顶面中心，`free` 为几何中心。
- **依赖**：`THREE`、`lib` 和 `rng` 都由宿主注入，模块内不得出现 `import` 语句或动态 `import()`。`lib` 是平台的建模标准库，按版本发布（`lib@1`），模块文本里声明 `export const lib_version = 1`，省略时为 1。`rng` 是带种子的确定性随机数。`Math.random` 在沙箱内被替换为每次编译从固定种子开始的确定性序列（three.js 创建对象时用它生成 UUID，不能禁用）；`Date` 不可用。
- **`lib@1`**（发布后行为不再改变，需要新能力时发布 `lib@2`，沙箱同时内置所有已发布版本）：
  - `lib.material(slot, hint?)`：名为 `slot:<slot>` 的 `MeshStandardMaterial`，`userData.hint = hint`；同一次编译里同名槽返回同一个材质。
  - `lib.subtract(a, b)`、`lib.union(a, b)`、`lib.intersect(a, b)`：两个 `Mesh` 按各自的世界变换做布尔运算（`three-bvh-csg`，保留材质分组），返回位于原点的新 `Mesh`。
  - `lib.extrude(shape, depth, {bevel?})`：`shape` 是 `THREE.Shape` 或二维点数组，返回 `BufferGeometry`。
  - `lib.lathe(points, segments = 32)`：二维轮廓绕 Y 轴旋转，返回 `BufferGeometry`。
  - `lib.array(object, count, step)`：线性阵列，`step` 为 `[x,y,z]`，返回 `Group`。
  - `lib.radial(object, count, radius, axis = 'y')`：环形阵列，返回 `Group`。
- **材质**：只能使用 `MeshStandardMaterial`（或 `lib.material(slot, hint)` 生成的同类材质）的常量参数。材质名 `slot:<id>` 表示可分配材质预设的槽位，`userData.hint` 给语义提示（如 `stone`、`wood`）。不得使用 `ShaderMaterial` / `RawShaderMaterial`，也不得使用任何纹理（外部 URL、数据纹理、视频纹理）。程序化外观由编辑器材质库在渲染时提供。导出的 GLB 必须落在 `data: 模型内容` 的静态 GLB 子集内：没有形变、骨骼、动画、灯光和摄像机。
- **命名约定**（进入 manifest）：对象名 `part:<id>` 表示可寻址部件，用于点选改某个部位；空对象 `anchor:<id>` 表示挂点。
- **几何**：只接受三角网格（GLB 中 primitive 的 `mode` 为 4）；线和点会被拒绝。
- **产物**：沙箱返回 GLB（经 `GLTFExporter` 二进制导出）和规范化的模块信息 `{contract_version, lib_version, mount, params_schema, params}`（`params` 为补齐默认值后实际使用的值）。manifest 不由沙箱提供，由宿主和服务端从 GLB 算出：`{bounds:{min:[x,y,z],max:[x,y,z]}, triangles, slots:[{id,hint}], parts:[id], anchors:[{id,position:[x,y,z]}], uv}`。`uv`（修订 v18）为 true 表示每个三角网格都带 `TEXCOORD_0`，贴图的 `uv` 映射才能整体按模型 UV 显示。GLB 是几何事实源，只有代码、参数或 `lib_version` 变化时才重新编译。
- **上限**：代码 ≤ 64 KiB；编译 ≤ 5 秒；三角形 ≤ 2000000；GLB ≤ 200 MiB（scene-pose-system 修订 v5，与 `data: 模型内容` 的静态子集预算相同，导入的模型共用；贴图不在 GLB 里，不计入）。
- **为什么**：只用 primitive 的 JSON 表达力不够；整个场景是一段代码则无法支持手动编辑、点选修改和撤销。以物件为粒度写代码，既有建模自由度，又让场景编排可编辑。先例见 research §3（Pascal authored objects）。
- **不适用于**：内置基础体是前端打包的可信模块，遵守同一契约，但不经沙箱、不烘焙。外部 GLB 导入（scene-pose-system 子项 2）不经过本契约，只与它共用上面的三角形和 GLB 上限。
- **例子**：C2 交付后补充内置基础体 `box@1` 的实现路径作为参照。

## architecture: MODIFY 场景模块

### 职责与边界
- 依赖通用文档底座（`creative-document-foundation`）：场景以文档类型端口注册为 `scene` 类型，读取、命令、回收站和历史都走通用入口。
- `backend/internal/creativescene`：
  - 场景快照的 schema 校验、单元版本与命令应用、恢复。
  - 模型提交（消费暂存上传，写 `model` 内容）。
  - 客户端任务生命周期、导出编排。
  - 场景助手工具的领域入口。
  - 场景引用图片的校验与持有登记（修订 v17）：快照里出现的图片修订校验账号、种类和可展示性，登记进引用表；收集入口集中在一个函数里，后续物件类型（`cg-composite` 的人片卡片、原片背景）在这里加入口。
  - 材质资产的存入（修订 v17）：写 `material` 修订、持有关系和资产，复制语义同模型资产。
  - 分镜标记与关键帧通道的校验和命令应用（`scene-pose-system` 子项 1）。
  - 按帧求值（`patterns: 关键帧求值`）：无 I/O 的纯函数，供渲染指纹、导出放置和助手读取使用。服务端只算属性值，不做蒙皮、不渲染。
- 不职责：执行几何代码、渲染、画布节点的布局规则（调用画布命令层完成）、读取或处理图片像素（修订 v17）。
- 依赖方向：`creativeagent` → `creativescene` → `creativecontent` / `creativestaging` / `creativecanvas`（命令层）/ 通用文档层 / `platform/store` / `platform/realtime`。`creativescene` 不 import gin（ADR-003），`gin.Context` 不下穿。客户端任务到达终态时，`creativescene` 经自己定义的端口通知 `creativeagent`（进程启动时注册实现），不反向 import。画布读取导出图节点时，`creativecanvas` 经自己定义的端口问 `creativescene` 这张图是否过时（进程启动时注册实现），`creativecanvas` 不 import `creativescene`。
- 前端 `frontend/src/creative-scene/`：
  - 编辑器外壳（R3F）、场景状态（快照 + outbox + 撤销栈）、沙箱宿主、渲染端（客户端任务执行器）、材质库。
  - 页面级图片缓存（按媒体票据读原图、各 GPU 设备共用纹理对象、离屏出图前等图片就绪，修订 v17）。
  - 导出器。
  - 时间线面板与按帧求值的 TS 实现（`scene-pose-system` 子项 1）：视口、渲染端和导出都只消费求值后的场景；「已改未记录」等关键帧编辑状态只存在于编辑器，不写入快照。
  - 编辑视图嵌入画布的同一个助手面板。
  - 渲染端不依赖编辑器外壳：画布页在认领到任务时按需加载它，摄影师不打开场景也能让助手搭建；没有任务的画布页不加载 3D 引擎。
- 渲染、烘焙、截图、导出只在浏览器完成；服务端不渲染。服务端经客户端任务派发工作，经暂存上传接收产物。

### 关键数据流
- 手动编辑：编辑器 outbox → `POST /creative/documents/{id}/commands` → 新文档修订 → 账号失效通知 → 其他标签页重读。
- 助手写模型 / 截图 / 导出：工具创建客户端任务 → 运行进入 `waiting_client` 并释放槽位 → 渲染端（场景编辑视图，或按需加载渲染模块的画布页）认领、执行、暂存上传 → 完成任务 → 同事务落结果并让运行继续。
- 导出：
  - 渲染端按分镜（或摄像机）对快照求值、出图并暂存上传。
  - 摄影师手动导出时调 `POST /creative/documents/{id}/scene-exports`；助手导出（`export_shots`）把图片清单随完成任务提交，在完成事务里放置。
  - 两条路径走同一个放置流程：服务端对该修订按同一帧求值、算渲染指纹，画布命令层建图片节点，写入 `based_on`。
  - 读画布时经上述端口，对当前快照按同一分镜求值，计算导出图节点的过时状态。

## data: MODIFY 场景文档

### 用途与存储角色
- **用途**：保存 3D 场景的编排，包括对象树、变换、环境、渲染设置和单元版本。不保存几何（几何在模型内容里）、GLB 字节、生成代码和导出图。
- **存储**：PostgreSQL。
  - 通用文档层：`creative_documents` 行，`type_key = 'scene'`。
  - 修订：`creative_document_revisions`。
  - 引用：`creative_document_content_refs`。
  - 每个修订的全文快照：一条 `creative_content_revisions`，内容类型 `scene`。
  - 通用文档的表（文档行、修订、引用、工作会话）由通用文档底座 change 交付，本条目只定义 `scene` 类型的载荷、单元和引用登记。
- **角色**：权威主数据。`creative_documents.content_revision_id` 指向当前快照；修订表是历史的唯一顺序来源。
- **所有权**：只有 `creativescene` 写入，摄影师和助手都经场景命令；画布命令层只在新建 `core.scene` 节点时同事务创建文档。读取方是场景接口、画布节点视图和助手工具。

### 结构与身份
- 文档 ID 形如 `cwdoc_<uuid>`，账号内唯一。对象 ID 形如 `sobj_<21位 nanoid>`，由客户端生成，场景内唯一，删除后不复用。不复用由客户端随机生成来保证；服务端只拒绝与当前快照重复的 ID，不查历史。
- 快照载荷（`creative_content_revisions.payload`，`schema_version = 1`，≤ 512 KiB）：

| 路径 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `scene.environment.sky.kind` | `"procedural"` \| `"hdri"` \| `"color"` | 是 | 新建场景为 `procedural` |
| `scene.environment.sky.sun_elevation_deg` | number −10…90 | `procedural` 时 | 新建为 35；0° 为地平线，90° 为天顶 |
| `scene.environment.sky.sun_azimuth_deg` | number 0…360 | `procedural` 时 | 新建为 135；0° 指向 +Z，90° 指向 +X（与 three.js Sky 示例的 `azimuth` 相同） |
| `scene.environment.sky.turbidity` | number 1…20 | `procedural` 时 | 新建为 3 |
| `scene.environment.sky.hdri` | string，内置 HDRI ID（`^[a-z0-9_]+@[1-9][0-9]*$`） | `hdri` 时 | — |
| `scene.environment.sky.color` | `#rrggbb` | `color` 时 | — |
| `scene.environment.ambient` | `{color:#rrggbb, intensity:0…10}` | 是 | `{#ffffff, 0.4}` |
| `scene.environment.fog` | `{color:#rrggbb, near>0, far>near}`（three.js `Fog`，米）或 null | 是 | null |
| `scene.render.mode` | `"clay"` \| `"lit"` | 是 | `clay`；只影响编辑器默认显示，导出时另行指定 |
| `scene.render.exposure_ev` | number −10…10（曝光补偿，档） | 否 | 0；只作用于 `lit`（编辑器的最终渲染、`lit` 导出、`render_view` 的 `lit`）：渲染时 three.js `toneMappingExposure = 2^exposure_ev`。白模、线稿和材质预览不受影响（修订 v10） |
| `scene.render.engine` | `"workbench"` \| `"realtime_gi"`（渲染器） | 否 | `workbench`；只决定最终渲染怎么出图（编辑器的最终渲染、`lit` 导出、`render_view` 的 `lit`）。`workbench` 是光栅化渲染；`realtime_gi` 在其上加入屏幕空间的间接光、反射与接触阴影，并在满足上限的 WebGPU 设备上用世界空间追踪补上屏幕外的反射和漫反射（`scene-world-space-gi`；兼容模式、设备不支持或场景过大时只做屏幕空间，不改写场景），视口停止操作后收敛，导出和 `render_view` 多帧累积（`scene-webgpu-renderer` design「渲染器与显示模式」）。白模、线稿、线框和材质预览不受影响；正交视图按 `workbench` 显示。只计入 `lit` 的渲染指纹，值为 `workbench` 时不计入；`realtime_gi` 计入时连同世界空间追踪的版本号一起计入（`scene-world-space-gi` S2 起为 1），所以 S2 上线后已有的实时 GI `lit` 导出各显示一次「场景已更新」，`workbench` 的 `lit` 和 `clay`、`line` 不受影响，指纹版本前缀不升级。`path_tracing` 由后续 Epic 加入，现在写入返回 400 |
| `scene.render.resolution` | `"1k"` \| `"2k"` \| `"4k"` \| `"8k"`（输出分辨率） | 否 | `2k`；导出图（`clay`、`line`、`lit`）的长边分别为 1024、2048、4096、8192 px，短边按摄像机的画幅比例。不影响视口、`render_view`（JPEG，长边 1024）和缩略图。不计入渲染指纹 |
| `scene.render.transparent_background` | boolean（透明背景） | 否 | `false`（持久化快照在值为 `false` 时省略该键、仅在 `true` 时写入 `"transparent_background": true`；场景读取接口、修订读取接口与 `read_scene` 始终补齐返回布尔值）；开启后，跟随场景设置的白模（`clay`）和材质光照（`lit`）导出图里相机直接看到天空的像素（天空、纯色背景、太阳圆盘、夜空的月亮与星星和银河）透明（`alpha = 0`），物体照旧由天空、太阳、月光、环境反射和灯光照亮，金属与镜面映出的天空保留；抗锯齿与景深边缘按覆盖率输出半透明，玻璃等透射材质与体积物件保留场景内的物理透射、折射与反射，并对空背景输出单通道 W3C `source-over` 合成用的近似标量透明度；`1k` 至 `8k` 均按选定分辨率编码为无损 `image/png`。编辑器的最终渲染模式在视口背景显示棋盘格，白模、材质预览保持原有中性灰背景，线框不变。线稿（`line`）不受影响，仍是白底 `image/png`；助手回看（`render_view`）和缩略图不受影响。助手 `export_shots` 另可按次显式指定 `transparent_background` 覆盖本设置而不改写快照（见 `data: 场景客户端任务`、`data: 导出图来源`）。计入 `clay` 和 `lit` 的渲染指纹（`line` 不计入），有效值为 `false` 时省略该键，存量导出图不因本次上线变为过时 |
| `scene.objects[]` | 对象数组，≤ 2000 | 是 | 新建为一个内置地面 |
| `objects[].id` | string | 是 | 见身份规则 |
| `objects[].kind` | `"primitive"` \| `"model_instance"` \| `"light"` \| `"camera"` \| `"group"` | 是 | `model_instance` 自 C2 起可写入 |
| `objects[].name` | string ≤ 80 字符 | 是 | 可为空串 |
| `objects[].parent_id` | string 或 null | 是 | null 表示根；父对象必须是 `group`；不能成环 |
| `objects[].order` | integer ≥ 0 | 是 | 同一父对象下的兄弟顺序，兄弟之间不重复 |
| `objects[].transform` | `{position:[3], rotation:[4]（单位四元数 x,y,z,w）, scale:[3]（每项 0.001…1000）}` | 是 | 数值有限；位置每轴 ±100000 m |
| `objects[].visible` / `locked` | boolean | 是 | `true` / `false` |
| `objects[].primitive` | `{builtin:"<name>@<ver>", params:{…}, faces?}` | `kind=primitive` 时 | `builtin` 必须在服务端登记的内置清单里（C1 交付清单）；`params` 外形同模型参数值 |
| `objects[].primitive.faces` | object，结构同 `data: 模型内容` 的 `model.faces` | 否 | 面级材质分配（C5b，修订 v13）。基础体不在物件间共用，分配直接记在物件内容上，改它只涉及 `object:<id>:content`，不产生模型修订。基础体只有一个网格，`meshes[]` 至多一项，`path` 固定为 `[["", 0]]`、`primitive` 为 0；区间 ≤ 256 个。保留还是作废只按 `data: 场景内置基础体` 的 `topology` 声明判断（编辑器与服务端同一规则），改了声明里的参数即清空，见 `api: 提交场景命令`；指纹只用于加载时兜底核对 |
| `objects[].model` | `{content_revision_id}` 或 `{builtin}` | `kind=model_instance` 时 | 二者恰好写一个（scene-pose-system 子项 3）。`content_revision_id` 必须是本账号 `model` 类型、`ready` 且可展示的内容修订；`builtin` 必须是 `data: 内置模型库` 清单里的条目 ID，否则返回 400 `creative_model_unavailable`。内置模型的实例不能做面级材质分配，有效槽位取清单条目的 manifest |
| `objects[].material_slots` | `{<slot_id>:{preset, params, maps?, mapping?, alpha_mode?, alpha_cutoff?}}` | 否 | 贴图与透明方式见下方「材质贴图」（修订 v17）。缺省 `{}`；`preset` 匹配 `^[a-z0-9_]+@[1-9][0-9]*$`；`params` 是平铺对象，≤ 32 键，值为 number/string(≤80)/boolean。键对应物件的有效槽位（修订 v13）：基础体为 `main` 加 `primitive.faces` 分出的槽位，模型实例为模型的有效槽位（`data: 模型内容`）。服务端不按槽位清单校验键（与 C5 相同），不在有效槽位里的键照常保存、渲染时不用 |
| `objects[].light` | 按 `type` 区分，字段与 three.js 灯光类同名同义，见下方「灯光」 | `kind=light` 时 | 只有 `type` 必填，其余缺省取 three.js 默认值，存储时补齐 |
| `objects[].pose` | object，键为骨骼，见下方「姿态」 | 否 | 基础姿态（scene-pose-system 子项 4）：只在 `kind=model_instance` 且模型带骨架时允许。缺省 `{}`，空对象存储时去掉；没写的骨骼保持静止姿势 |
| `objects[].camera` | `{focal_mm:8…800, sensor_mm:[w,h]（各 1…100）, aspect:"<w>:<h>"（各 1…32 的整数）, near>0, far>near（米，同 three.js `PerspectiveCamera`）, label≤40, depth_of_field:bool, f_stop:0.5…64, focus>0（米，同 three.js `PerspectiveCamera.focus`）, focus_object_id:物件 ID 或 ""}` | `kind=camera` 时 | 各字段可省略，缺省 `{35,[36,24],"3:2",0.1,1000,"",false,2.8,10,""}`，存储时补齐；景深四个字段为修订 v8 新增，旧快照在读取时补齐。朝局部 −Z 看（three.js 摄像机约定）；视场角按画面长边对应传感器长边算出：`tan(fov/2) = max(sensor_mm) / (2·focal_mm) / max(画幅宽高比, 1)`，`fov` 为 three.js 的垂直视场角（修订 v8），不写 three.js 的 `fov`。`focus_object_id` 非空时按该物件原点沿视线方向的深度对焦：写入时必须指向修改后场景里的 `primitive`、`model_instance` 或 `group`，且不是摄像机自己；之后目标被删除不算违反契约，按 `focus` 对焦。写空字符串取消对焦物件（按键合并下 `null` 等于没写）。`depth_of_field = true` 时，白模导出按光圈和对焦虚化（design「渲染模式与导出」） |
| 单元（存于底座的 `creative_documents.unit_revs`，不在载荷里） | — | — | 场景的单元为 `environment`、`render`、`objects`，以及每个对象的两个单元：摆放 `object:<id>`（`name`、`transform`、`visible`、`locked`）和内容 `object:<id>:content`（`primitive`、`model`、`material_slots`、`pose`、`light`、`camera`）；`meta` 由底座保留。`parent_id` 和 `order` 由 `objects` 管：它负责对象的存在性、层级和兄弟顺序 |

- **引用表**：`creative_document_content_refs` 记录每个修订引用的所有模型和图片 `content_revision_id`（图片自修订 v17）。内置模型（`model.builtin`）不是账号内容，不进引用表。
- **材质贴图**（修订 v17，C5c1）：槽位值的可选字段，只在 `preset = principled@1` 时允许，写在其他预设上返回 400 并指出字段。修订 v20（C5c2）：内置贴图材质（材质目录里 `kind = textured` 的预设，见 `data: 内置贴图库`）也接受 `mapping`、`alpha_mode`、`alpha_cutoff`，但不接受 `maps`（贴图由目录给出），写了返回 400；`mapping` 省略时存储为 `{kind:"triplanar", size_m:<目录里的真实尺寸>, rotation_deg:0, normal_strength:1}`，`alpha_mode` 省略时补 `opaque`。`params` 的键与范围同 `principled@1`（助手工具层按目录校验，命令接口照旧只校验外形），与目录的贴图相乘，规则同下；没写的参数取目录条目的缺省值。目录里没有的预设 ID 照旧只校验格式，但带了这三个字段时返回 400（无从判断是不是内置贴图材质）。

| 字段 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `maps` | object | 否 | 键为 `base_color`、`normal`、`roughness`、`metalness`、`ao`、`emissive`（scene-pose-system 子项 2），至少一个；未知键返回 400 |
| `maps.<kind>.content_revision_id` | string（`ccrv_…`） | 是 | 本账号 `image` 类型、`ready` 且可展示的内容修订，校验与模型引用相同；否则返回 400 `creative_image_unavailable` |
| `maps.<kind>.channel` | `"r"` \| `"g"` \| `"b"` \| `"a"` | 否 | 只对 `roughness`、`metalness`、`ao` 有效，缺省 `r`，存储时补齐；写在 `base_color`、`normal`、`emissive` 上返回 400。glTF 的打包 ORM 图可以三项都指定同一张图，分别取 `r`、`g`、`b` |
| `mapping` | object | 否 | 只在有 `maps` 时允许；有 `maps` 而没写时存储为 `{kind:"triplanar", size_m:1, rotation_deg:0, normal_strength:1}` |
| `mapping.kind` | `"triplanar"` \| `"uv"` | 否 | 缺省 `triplanar`：按物件空间的米铺开，物件缩放时不拉伸（同 Blender 的 Box 投影）。`uv` 用模型的 `TEXCOORD_0`；模型没有 UV 时按三平面投影显示，编辑器和助手都会被提示。助手按 manifest 的 `uv = false` 判断（修订 v18），旧模型没有这个字段时不提示；基础体都带 UV |
| `mapping.size_m` | number 0.01…100 | 否 | 只在 `triplanar` 时允许，缺省 1：一块贴图的宽度（米），高度按图片宽高比 |
| `mapping.repeat` | `[u, v]`，各 0.01…1000 | 否 | 只在 `uv` 时允许，缺省 `[1, 1]` |
| `mapping.rotation_deg` | number 0…360 | 否 | 缺省 0 |
| `mapping.normal_strength` | number 0…4 | 否 | 缺省 1；没有法线贴图时也允许保存 |
| `alpha_mode` | `"opaque"` \| `"clip"` \| `"blend"` | 否 | 对应 glTF 的 OPAQUE / MASK / BLEND。缺省 `opaque`；有 `maps` 时存储时补齐。不带基础色贴图也允许，此时透明度只来自 `opacity` |
| `alpha_cutoff` | number 0…1 | 否 | 只在 `alpha_mode = clip` 时允许，缺省 0.5，存储时补齐 |

  - 贴图与常数参数相乘，语义同 three.js 和 glTF：基础色 = `color` × 贴图（按 sRGB 读取）；糙度、金属度 = 参数 × 所选通道；AO 只压暗间接光；法线贴图是切线空间，OpenGL 约定（+Y 朝上，同 glTF、Blender），乘 `normal_strength`；自发光 = `emissive` × 贴图（按 sRGB 读取）× `emissive_intensity`，同 glTF 的 `emissiveTexture`，`emissive` 为黑色时贴图不起作用（scene-pose-system 子项 2）。除基础色和自发光外按线性读取。
  - 透明方式：`opaque` 忽略贴图的透明通道，`opacity`、`transmission` 的行为与修订 v17 之前完全相同；`clip` 把 `opacity × 贴图透明通道` 低于 `alpha_cutoff` 的部分挖掉，留下的部分完全不透明，挖掉的部分不投影，屏幕外反射和探针 GI 里同样挖空；`blend` 把贴图透明通道乘到 `opacity` 上，按半透明物件处理（与 `opacity < 1` 相同），即使整张贴图都不透明。
  - 顶点色（scene-pose-system 子项 2）：`principled@1` 的 `params` 加布尔参数 `vertex_color`，缺省 `false`。打开时基础色再乘模型的 `COLOR_0`（按线性读取，同 glTF），与基础色贴图同时生效；带透明通道的 `COLOR_0` 只取 RGB。模型没有 `COLOR_0`、基础体和内置贴图材质上，这个参数不起作用。参数在材质目录里定义，命令接口照旧只校验外形。修订之前，没有分配材质的槽位按 GLB 自带的常数显示时已经带顶点色，这条规则不变。
  - 白模、线稿和线框不看材质（与 Blender 相同），贴图和透明方式都不体现；材质预览、最终渲染、`render_view` 和 `lit` 导出体现。
  - 单个场景最多引用 64 张不同的图片（跨所有槽位去重计数），超出返回 413 `creative_size_limit`。这是初始值，C5c1 实测后调整；scene-pose-system 子项 2 用带贴图的角色加布景实测，验收时决定是否调整。
- **姿态**（scene-pose-system 子项 4）：模型实例的基础姿态，是各骨骼相对静止姿势的变化。有骨骼通道的骨骼按通道求值（`data: 场景时间线`），没有通道的取这里的值，所有分镜共用。

| 键 | 值 | 约束 |
|---|---|---|
| 标准骨骼名（`patterns: 标准人形骨骼` 的骨骼列表） | `{rotation?: [x,y,z,w], position?: [x,y,z]}` | 模型有人形映射（`model.rig.humanoid`，内置素体也有）时才允许；不要求这根骨骼在映射里，缺少的骨骼按 patterns 把旋转传给子骨骼。`rotation` 是标准空间里相对模型静止姿势的变化（patterns 的 p_b，修订 v12），套用时换成 q_b = r_b · p_b；单位四元数即静止姿势。`position` 只允许在 `hips` 上：骨盆相对静止位置的位移，标准空间的米，按模型尺寸，随实例缩放 |
| `node:<节点下标>` | `{rotation: [x,y,z,w]}` | 下标必须是模型骨架摘要（`manifest.skeleton`）里的关节，用于没有人形映射的骨架。旋转乘在节点的静止局部旋转之后：局部旋转 = 静止局部旋转 · rotation |

  - 每项至少一个字段；同一模型实例最多 512 个键（关节上限）。
  - 四元数写入时长度与 1 的差 ≤ 1e-3，存储时归一化、取 w ≥ 0 的一半（q 与 −q 是同一旋转，统一后同一姿态只有一种存法），再保留 6 位小数；骨骼通道的关键帧不统一符号，相邻关键帧靠符号走最短弧；位移每轴 ±100 m，存储时保留 5 位小数。等于静止姿势的项（单位四元数、零位移）存储时去掉。
  - 与模型的兼容：标准骨骼名要求模型有人形映射；`node:` 键在实例换到骨架指纹不同的模型后失效。不兼容的键由换模型的操作按 `drop_incompatible_pose` 去掉，否则返回 400（`api: 场景时间线命令`「交互规则」）。
  - 渲染指纹按求值后的 `pose` 计入（物件整体计入指纹）。求值结果先按上面的存储规则规范化（归一化、取 w ≥ 0、限定小数位、去掉静止项）再计入，所以骨骼通道在某一帧取静止值，与这根骨骼没有姿态，指纹相同（修订 v12）。没有姿态时字段省略，已有场景的指纹不变。
- **灯光**（字段与 three.js 同名同义，渲染时原样赋给对应的灯光类）：

| `type` | three.js | 字段与缺省 |
|---|---|---|
| `directional` | `DirectionalLight` | `color`（#rrggbb，#ffffff）、`intensity`（0…1000，1）、`cast_shadow`（false） |
| `point` | `PointLight` | 以上三项，加 `distance`（米，≥ 0，0 表示不截断，缺省 0）、`decay`（0…10，2） |
| `spot` | `SpotLight` | `point` 的全部字段，加 `angle`（弧度，光锥中心到边缘的半角，0 < angle ≤ π/2，缺省 π/3）、`penumbra`（0…1，0） |

  - 写了该类型没有的字段返回 400 并指出字段（例如点光写了 `angle`）。
  - `intensity` 的含义同 three.js 默认的物理光照：点光和聚光为坎德拉（cd），平行光为 three.js 的强度值。
  - 方向：平行光和聚光沿物件局部 −Z 照射，与 three.js 摄像机、Blender 灯光一致。three.js 的 `target` 不进格式，渲染时由旋转算出；平行光的位置只影响阴影范围。
- **命名原则**（修订 v7）：助手要写的字段与 three.js 同名同义；three.js 没有对应字段的，保留带单位的名字（`sun_elevation_deg`、`focal_mm`、`sensor_mm`）。不接受别名，写错名字返回 400 并指出字段。变换的 `rotation` 保持四元数：three.js 里它对应 `quaternion`（three.js 的 `rotation` 是欧拉角），但两者长度不同，写错会被拒绝而不会悄悄出错，C3 试用中助手也全部写对。

### 访问模式与保证
- **读当前**：按文档 ID 读文档行和当前快照；同时批量读引用的模型修订摘要（manifest、生成参数、名称提示，不含代码和地址）和图片修订摘要（宽高、MIME、是否可用，修订 v17）。图片像素由编辑器按修订另取媒体读取票据（`role = original`），不经场景接口。GLB 和缩略图由编辑器按模型修订另取媒体读取票据（C2 修改）。内置模型不在模型修订摘要里：编辑器用随代码发布的清单副本，GLB 经 `api: 读取内置模型文件` 读取（scene-pose-system 子项 3）。
- **写**：在文档行锁内（`SELECT … FOR UPDATE`）检查单元版本 → 应用 → 校验全部不变量 → 写新快照、修订行（`actor_kind`、`run_id`、`changed_units`、`restored_from`）和引用行 → 更新文档行的 `revision` 和 `content_revision_id`。整个过程在一个事务里，失败则不产生任何修订。
- **不变量的保证方**：
  - 由应用保证：对象 ID 唯一、父子无环、`order` 不重复、引用的模型和图片可用（内置模型按清单判断）、单元版本单调。图片的可用性只在它第一次出现在场景里时检查，已被当前修订引用的图片批量复核，与模型相同（修订 v17）。
  - 由数据库保证：修订号主键唯一、`account_id` 限定、内容类型 CHECK。
- **历史**：按 `revision DESC` 分页列出修订；`changed_units` 直接读，不比对快照。

### 生命周期与演进
- 进回收站与彻底删除沿用通用文档层。彻底删除时删除修订行和引用行，之后模型修订和图片修订失去持有方，可被 GC 回收。
- 内容类型 CHECK 加 `scene`。回滚时如已有 `scene` 内容则拒绝，前向修复。
- 快照 `schema_version` 升级时，读取端兼容旧版本，写入只写新版本；不做批量回填。
- 例外：修订 v7 的改名（雾和摄像机的 `near_m`/`far_m` → `near`/`far`，灯光 `range_m` → `distance`、`angle_deg` → `angle` 并补 `decay`）发生在上线之前，生产库没有场景数据。由一次迁移改写已有的场景快照，`schema_version` 仍为 1，不保留旧字段的读取兼容。旧的 `angle_deg` 没有定义是整锥角还是半角，也从未渲染过，迁移按整锥角换算（`angle = angle_deg / 2`，换成弧度）；2026-10-18 开发库里没有灯光物件。
- 修订 v8（C4 起草时）：摄像机视场角改为画面长边对应传感器长边（原为固定按 `sensor_mm[1]` 算垂直视场角，竖幅画面比同焦距的全画幅相机窄约 1.5 倍）。只改渲染端的换算，字段外形和存储不变，不迁移；默认传感器下 3:2 横幅的画面不变，助手已建的非 3:2 摄像机和 `render_view` 临时视点的取景随之改变。
- 修订 v8（C4 起草时）：摄像机新增 `depth_of_field`、`f_stop`、`focus`、`focus_object_id`。不迁移：读取时补齐默认值（服务端解码时补齐，读取场景的响应里也带齐），之后的写入按完整字段存储。「空物体」是没有子物件的 `group`，不新增 `kind`。
- 修订 v10（C5 起草时）：`render` 新增 `exposure_ev`。灯光按 three.js 的物理单位（坎德拉），室外有太阳和只有几盏灯的室内亮度差几个数量级，固定曝光无法同时照顾两者，所以由场景自己定曝光，与摄影里按场景定曝光一致；用「档」而不是倍数，与相机的曝光补偿、Blender 色彩管理的曝光相同。不迁移：读取时补 0，读取场景的响应里也带齐。
- 修订 v13（C5b 起草时）：基础体的 `primitive` 新增可选的 `faces`。不迁移：没有这个字段就是没有面分配。回滚到不认识它的后端会读取失败，只做前向修复。
- 修订 v17（C5c1 起草时）：材质槽新增可选的 `maps`、`mapping`、`alpha_mode`、`alpha_cutoff`，引用表开始登记图片。不迁移：没有这些字段就是没有贴图、`opaque`，渲染与之前相同。改了 `maps` 的槽位会进入渲染指纹（指纹已整体计入 `material_slots`），已有的 `lit` 导出图照常提示过时；没改的场景指纹不变。回滚到不认识这些字段的后端会读取失败，只做前向修复。
- 修订 v20（C5c2 起草时）：`kind = textured` 的预设可以带 `mapping`、`alpha_mode`、`alpha_cutoff`。只放宽校验，不迁移；旧编辑器不认识这些预设，按未知预设显示中性灰，所以前后端同一版本上线。内置贴图不进引用表，也不计入单场景 64 张图片的上限。
- `scene-webgpu-renderer` R2：`render` 新增 `engine` 和 `resolution`。两者是场景的渲染设置而不是本机偏好，这样编辑器、`render_view` 和导出看到同样的画面，摄影师、其他标签页和助手也一致。不迁移：读取时补 `workbench`、`2k`，读取场景的响应里也带齐。回滚到不认识这两个字段的后端会读取失败，只做前向修复。
- scene-pose-system 子项 2（外部 GLB 导入）：`maps` 加 `emissive`，`principled@1` 加参数 `vertex_color`。不迁移：没有这两项就是没有自发光贴图、不乘顶点色，渲染与之前相同；自发光贴图的图片进引用表、计入 64 张上限，与其他贴图相同。旧编辑器不认识 `emissive` 键会读取失败，前后端同一版本上线，回滚只做前向修复。OpenAPI 的 `CreativeSceneTextureMaps` 加可选的 `emissive`。
- scene-pose-system 子项 3（蒙皮人形角色）：`objects[].model` 可以写 `{builtin}`（`data: 内置模型库`），与 `content_revision_id` 二选一。不迁移：已有物件都是 `content_revision_id`。渲染指纹按 `builtin` 的条目 ID 计入模型身份（条目发布后不变，与内容修订 ID 同样稳定），没有内置模型的场景指纹不变。OpenAPI 的场景模型引用改为二选一的两种结构。旧编辑器和旧后端都不认识 `builtin`，前后端同一版本上线，回滚只做前向修复。
- `scene-transparent-background`：`render` 新增 `transparent_background`（缺省 `false`），经 `set_render` 按键合并读写（非布尔值或 `null` 返回 400 `validation_failed`）。不迁移：存储层（`encodeScene`）在值为 `false` 时省略该键、仅在值为 `true` 时写入 `"transparent_background": true`，而内存模型与全部读取出口（读取场景、读取历史修订、`read_scene`、冲突报告）始终返回完整布尔值；OpenAPI 的 `CreativeSceneRender` 增加必返的 `transparent_background`，`CreativeSceneRenderPatch` 增加可选的 `transparent_background`。未开启透明背景的新建或编辑场景（以及开启后又关回的最新修订）在库内不含该键，回滚到旧后端完全可读；已写入 `transparent_background: true` 的历史修订仍可能用于历史读取或恢复，关闭开关只影响新写入的修订。前后端与 worker 同版本上线，含 `true` 的修订适用既定的前向修复策略。
- scene-pose-system 子项 4（姿态模式）：模型实例新增 `pose`，内容单元随之包含它。不迁移：没有这个字段就是静止姿势，画面与渲染指纹都不变。旧编辑器不认识 `pose`，会按静止姿势显示，前后端同一版本上线，回滚只做前向修复。

## data: MODIFY 模型内容

### 用途与存储角色
- **用途**：可复用的几何物件，由场景实例和资产库资产共同引用。
- **存储**：
  - `creative_contents.kind = 'model'`。
  - 每个版本一条 `creative_content_revisions`（`schema_version = 1`）。
  - GLB 存为 blob，经 `creative_content_objects` 以 `role='original'` 绑定；缩略图 PNG 以 `role='thumbnail'` 绑定。
  - 上传走 `creative_uploads`，`declared_kind` 加 `model`，校验格式加 `model/gltf-binary`（`.glb`），上限 200 MiB（修订 v5），只允许暂存目标。
  - **两种形态**：
    - 暂存形态：worker 校验 GLB 通过后写入，载荷只有 `{format, manifest}`，manifest 由服务端从 GLB 算出；由暂存候选持有，只供 `commit_model` 消费，不能被场景引用，也不能被采用到资产或画布节点。候选被消费后（`adopted_target_kind = 'document'`）失去持有方，按 GC 回收。
    - 完整形态：`commit_model` 写入，载荷为下表结构；GLB 与缩略图对象复用暂存修订的 blob，不复制字节。`derive_model`（修订 v13）也写完整形态：载荷来自来源修订，只换 `faces`，GLB 与缩略图复用来源修订的 blob。导入接口（`api: 导入模型到资产库`，scene-pose-system 子项 2）也写完整形态：`generator` 为导入形式，另带 `import` 和 `materials`，见下方「导入的模型」；GLB 复用暂存修订的 blob。
  - **写入口**：`model` 不能经通用写入口（`creativecontent.Validate` / `WriteAndRetain`）写入，资产、画布 `replace_content`、生成输出都写不进来。暂存形态只由 `WriteMediaAndRetain`（worker）写，完整形态只由 `WriteModelAndRetain`（`commit_model`、`derive_model`、导入接口）写。
- **角色**：权威主数据，内容修订不可变。
- **所有权**：由 `creativescene` 的 `commit_model` 写入（消费暂存上传）；导入的模型由 `creativescene` 的导入接口写入，只属于资产库（`data: 模型资产`）；`creativelibrary` 存入资产库时只引用同一修订，不复制字节（复制语义由「不可变 + 编辑时分叉」实现，见 I4、I7）。

### 结构与身份

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `model.format` | `"glb"` | 是 | — |
| `model.generator.language` | `"three-module"` \| `"imported"` | 是 | `imported` 表示外部导入的 GLB（scene-pose-system 子项 2），只由导入接口写入；此时 `generator` 只有 `language` 和 `mount`，下面标「`three-module` 时」的字段都没有 |
| `model.generator.contract_version` | integer | `three-module` 时 | 当前为 1 |
| `model.generator.lib_version` | integer | `three-module` 时 | 当前为 1 |
| `model.generator.code` | string | `three-module` 时 | ≤ 64 KiB，UTF-8 |
| `model.generator.code_sha256` | `sha256-<64 hex>` | `three-module` 时 | 服务端重算并核对 |
| `model.generator.params_schema` | object | `three-module` 时 | 按几何模块契约的参数定义 |
| `model.generator.params` | object | `three-module` 时 | 每个键都在 schema 中，值在范围内 |
| `model.generator.mount` | `floor`/`wall`/`ceiling`/`free` | 是 | 导入的模型由导入时选择，缺省 `floor` |
| `model.manifest` | 见几何模块契约「产物」 | 是 | `triangles` ≤ 2000000（修订 v5）；`slots` ≤ 32；`parts` ≤ 200 |
| `model.name_hint` | string ≤ 80 | 否 | 助手或摄影师起的名字 |
| `model.faces` | object | 否 | 面级材质分配（C5b，修订 v13），见下方「面级材质分配」；缺省表示没有 |
| `model.import` | object | `imported` 时 | 导入来源与授权说明，见下方「导入的模型」 |
| `model.rig` | object | 否 | 骨骼的映射与约束（scene-pose-system 子项 3），见下方「骨架与人形映射」；只在 manifest 有 `skeleton` 时允许，`three-module` 没有 |

**面级材质分配**（修订 v13，owner 2026-10-28）：

- **含义**：把模型的一部分三角形分到别的槽位。与 Blender 相同，「一个面属于哪个槽位」是网格数据，记在模型修订上；「槽位用什么材质」仍记在实例的 `material_slots`。GLB 不改写：渲染端加载 GLB 后按这份分配把三角形拆到对应槽位，所有带材质的渲染入口（编辑器的材质预览与最终渲染、`render_view` 的 `lit`、`lit` 导出、资产库的材质缩略图与查看浮窗）经同一套套用逻辑。白模、线稿和线框不区分槽位，不受影响；模型修订自己的白模缩略图因此可以复用。
- **结构**：

```json
{"meshes": [{"path": [["part:capital", 0], ["", 2]], "primitive": 0, "topology": "t1-9f86d081884c7d65",
             "assign": {"brick": [[0, 12], [40, 44]], "stone": [[12, 16]]}}],
 "hints": {"brick": "brick"}}
```

| 路径 | 类型 | 约束 |
|---|---|---|
| `meshes[].path` | `[[name, n], …]`，1–64 段 | 网格身份：从场景根节点到网格所在节点的路径。每段为节点名（GLB JSON 原文，可以为空串，≤ 64 字符）和它在同级节点里同名者中的序号（从 0 开始，按 `children` / `scene.nodes` 的顺序）。只与树结构和名字有关，树的其他地方增删节点不影响它。同一 `path` + `primitive` 只出现一次 |
| `meshes[].primitive` | integer 0…255 | 节点所引用网格里的 primitive 下标 |
| `meshes[].topology` | string，`^t1-[0-9a-f]{16}$` | 写入时这个网格的拓扑指纹，见下 |
| `meshes[].assign` | `{<slot_id>: [[start, end], …]}`，至少一项 | 三角形区间，左闭右开，按这个 primitive 自己的三角形顺序；每个槽位的区间升序，同一网格内所有区间互不重叠；`end > start`。没被分配的三角形留在 GLB 原来的槽位。`slot_id` 规则同 GLB 材质名 `slot:<id>`（`^[A-Za-z0-9_-]{1,64}$`），可以是 GLB 已有的槽位 |
| `hints` | `{<slot_id>: string ≤ 40}` | 可选；面分配新建的槽位的语义提示，作用同材质的 `extras.hint` |

- **拓扑指纹 `t1`**：描述三角形怎样连接，不含坐标，所以只改尺寸的重新生成通常保持不变。先得到每个三角形角点的「连接编号」：有索引的网格直接用索引；没有索引的网格按位置焊接，坐标完全相等（float32 逐位相等）的顶点取同一编号，编号按首次出现的顺序分配。再对 `[顶点数, 三角形数, 连接编号序列]`（uint32 小端）算 SHA-256，取前 16 位十六进制。在变换烘进几何、镜像翻转三角形之前计算。连接方式变化、一块连通网格里的三角形重排会改变指纹；坐标变化不会。互不相连的几块交换顺序时指纹可能不变：相同的部件对调后索引相同，没有索引时分开的三角形对调后编号相同（修订 v14），重新生成时按下表处理。
- **有效槽位**：manifest 的 `slots` 加上 `faces` 里出现的槽位，后者的提示取 `hints`，没有则为空；合计 ≤ 32 个。场景物件的 `material_slots`、资产库的 `materials`、编辑器材质面板和助手看到的槽位都按有效槽位。某个槽位的三角形被全部分走后，它仍是有效槽位。
- **上限**：区间合计 ≤ 8192，`meshes` ≤ 2000，`faces` 序列化后 ≤ 128 KiB。超出时拒绝，提示在模型代码里用 `lib.material` 划分槽位。
- **校验分工**：服务端只校验外形和上限，不读 GLB。路径是否存在、区间是否落在网格内、指纹是否相符，由渲染端在加载时核对：不符的网格不套用分配，按 GLB 原来的槽位显示，编辑器在这个物件上提示。分配只影响本账号这个模型的外观，不涉及安全。
- **重新生成时**（改参数、改代码、助手 `write_model`）：执行烘焙的渲染端按新 GLB 逐项判断，结果随 `commit_model` 的 `faces` 写入（owner 2026-10-28：按网格保留，不按位置迁移）：

  | 新 GLB 里的情况 | 结果 |
  |---|---|
  | 没有这个 `path` + `primitive`，或指纹不同 | 作废 |
  | 存在且指纹相同，同级没有同名、同 primitive 下标、同指纹的网格 | 保留 |
  | 存在且指纹相同，但同级有同名、同指纹的网格（例如阵列出来的一排未命名柱子），代码与 `lib_version` 未变、只改了参数 | 保留：代码相同时生成顺序只由参数决定，参数改变节点顺序的写法罕见，owner 2026-10-28 接受这一残余风险 |
  | 同上，但代码或 `lib_version` 变了 | 作废，提示「代码改动后无法确认对应关系」：交换两个相同网格的创建顺序这类改动无法从 GLB 里分辨 |
  | 存在且指纹相同，但网格按位置焊接（坐标完全相等）后分成互不相连的几块，代码或 `lib_version` 变了 | 作废，同上提示：几块相同的部件对调后指纹不变，分配会落到另一块上（修订 v14）。只改了参数时保留，残余风险同上 |
  | 按上面各行保留的分配，加上新 GLB 自己的槽位，有效槽位会超过 32 个 | 按条目顺序累计，使合计超过 32 的那条作废（修订 v14）；否则 `commit_model` 会因有效槽位超限被拒 |

  带过来的 `hints` 只保留仍被用到的槽位（修订 v14）。残余风险：一块连通网格里，局部结构相同的两段顶点和索引整段对调，指纹不变，仍认不出（owner 2026-10-29 接受）。

  作废的部分在编辑器里提示；助手从 `write_model` 的工具结果得知（工具层比较新旧修订的分配）。系统说明提示助手：要让面分配跨代码修改保留，给相关物件起 `part:<id>` 这类唯一的名字。
- **写入口**：`commit_model` 的 `faces`（重新生成时带过来），`derive_model`（只改分配，复用 GLB），见 `api: 场景模型命令`。库副本照抄来源修订的 `faces`（`data: 模型资产`）。

**导入的模型**（scene-pose-system 子项 2，owner 2026-11-09）：

- **含义**：账号从外部导入的静态 GLB。浏览器把原文件换算成静态子集（拆出图片、材质换成槽位、解压几何），只有换算后的 GLB 进存储；原文件不保存。几何没有代码和参数，改不了形状，可以换材质、做面级材质分配。
- **结构**：`generator = {language: "imported", mount}`；`import` 如下；`materials` 是导入时由 glTF 材质换算出的分配，结构同 `data: 模型资产` 的库副本；没有 `source_revision_id`。

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `model.import.file_name` | string 1–255 | 是 | 原文件名（含扩展名），按 Unicode 码点计，不含路径 |
| `model.import.attribution` | string ≤ 2000 | 否 | 来源与授权说明，摄影师填写；导入时用 glTF 的 `asset.copyright` 预填。缺省表示没有填写 |
| `model.import.source_url` | string ≤ 2048 | 否 | 素材的来源页面，只允许 `http`、`https` |

- 导入时间取内容修订的 `created_at`，不另存。服务端不核实授权说明的真假，只保存和显示；授权由摄影师在上传时声明，与其他上传相同。
- **带骨骼的模型暂不支持面级材质分配**（Epic 修订 v7，子项 3）：现有的面分配按静态网格拆分与拾取，不保留蒙皮。`derive_model` 的来源 manifest 有 `skeleton` 时拒绝；编辑器对带骨骼的模型不提供面分配。以后支持时另行设计面身份与蒙皮属性的保留。
- **场景里派生**：导入的模型放进场景后做面级材质分配时，`derive_model` 照常从它派生出场景自己的修订：载荷照抄 `generator`、`import`、`manifest`、`name_hint`、`rig`（scene-pose-system 子项 3），换 `faces`，不带 `materials`。派生出的修订仍是 `imported`。`commit_model` 的 `generator` 只接受 `three-module`，写不出导入的模型；它的 GLB 也不能带骨架（manifest 有 `skeleton` 时拒绝，代码模型不带骨骼）。
- **读取方**：
  - 编辑器：属性栏不显示参数和代码，显示「导入的模型」、原文件名、来源与授权说明；不能改参数、不能改代码。
  - 助手：`write_model` 以导入的模型为基础时拒绝，提示「导入的模型没有代码，只能换材质或摆放」；以它为基础的烘焙任务同样拒绝。`read_scene` 的 `include_code` 对它不返回代码。
  - 场景读取照常不带代码；导入的模型本来就没有。

**骨架与人形映射**（scene-pose-system 子项 3）：

- **含义**：带蒙皮的模型（导入的角色、内置素体）在 manifest 里有一份服务端从 GLB 算出的骨架摘要，在 `model.rig` 里有浏览器识别、服务端校验的标准人形映射和节点约束。姿态、换算与求值顺序见 `patterns: 标准人形骨骼`。
- **骨架摘要 `manifest.skeleton`**（GLB 有 `skins` 时必有，否则没有）：

| 路径 | 类型 | 约束 |
|---|---|---|
| `skeleton.joints[]` | 数组，1–512 | 所有 skin 的关节的并集，按节点下标升序 |
| `joints[].node` | integer | 关节的节点下标 |
| `joints[].parent` | integer \| null | 沿节点树向上最近的、也是关节的祖先的节点下标；没有时为 null |
| `joints[].name` | string ≤ 64 | 节点名，取 GLB JSON 原文，可以为空串；只作显示 |
| `skeleton.fingerprint` | `s1-<16 hex>` | 只看结构：对 `[关节数, (node, parent 或 0xFFFFFFFF) …]`（uint32 小端，按 `joints` 顺序）算 SHA-256，取前 16 位十六进制。名称、静止姿势不计入 |

- **`model.rig`**：

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `rig.humanoid` | `{<标准骨骼名>: <节点下标>}` | 否 | 标准人形映射；缺省表示非人形骨架。键是 `patterns: 标准人形骨骼` 的骨骼名，必需骨骼齐全；值是 `skeleton.joints` 里的节点，互不重复；满足层级嵌入 |
| `rig.constraints[]` | 数组，≤ 256 | 否 | 节点约束，语义同 VRMC_node_constraint 1.0 |
| `constraints[].node` | integer | 是 | 被约束的节点，必须是关节，同一节点至多一条 |
| `constraints[].kind` | `"roll"` \| `"aim"` \| `"rotation"` | 是 | — |
| `constraints[].source` | integer | 是 | 源节点下标，必须是 `skeleton.joints` 里的关节，≠ `node`。源不是关节的 VRM 约束由浏览器在导入时去掉并提示（Epic 修订 v7） |
| `constraints[].weight` | number 0…1 | 是 | — |
| `constraints[].roll_axis` | `"X"` \| `"Y"` \| `"Z"` | `roll` 时 | — |
| `constraints[].aim_axis` | `"PositiveX"` \| `"NegativeX"` \| `"PositiveY"` \| `"NegativeY"` \| `"PositiveZ"` \| `"NegativeZ"` | `aim` 时 | — |

  约束的依赖无环（Epic 修订 v7）。约束 A 依赖约束 B 的条件按 A 的种类区分，「祖先」都沿 `skeleton` 的 `parent` 链判断（被约束的节点和源都是关节，所以关节祖先链足以判断）：
  - `roll`、`rotation`：只读源的局部旋转，B 的 `node` 等于 A 的 `source` 时依赖。
  - `aim`：读源的世界位置和被约束节点父级的世界变换，B 的 `node` 是 A 的 `source` 或它的祖先，或者是 A 的 `node` 的严格祖先时依赖。
  依赖图必须无环，求值按依赖的拓扑顺序（`patterns: 标准人形骨骼`「求值顺序」）。

- **校验分工**：服务端校验 `rig` 的外形和上表约束（含层级嵌入，Go 实现与前端共用测试向量），不读 GLB 以外的东西；姿态求值不在服务端。
- **写入口**：导入接口（`api: 导入模型到资产库` 的 `rig`）、`derive_model`（照抄来源修订）、库副本（照抄）。内置模型的 `rig` 在清单里（`data: 内置模型库`）。改映射不另设接口：重新导入。

### 访问模式与保证
- **接受的 GLB 子集**（worker 的 verify 阶段用 Go 实现，编辑器宿主用同一算法预检；不执行代码，文件里的任何声明都不直接采信；不在子集内的一律拒绝）：
  - 容器：magic 为 `glTF`，version 为 2，总长度与实际一致；JSON 块加至多一个 BIN 块，4 字节对齐。
  - 缓冲：至多一个 `buffer`，没有 `uri`。
  - 场景树：恰好一个 `scene`；节点下标全部有效，每个节点至多一个父节点，无环；变换只用 TRS 或 `matrix` 之一，数值有限。
  - 网格：primitive 的 `mode` 为 4；属性只允许 `POSITION`（`FLOAT VEC3`，必有）、`NORMAL`、`TANGENT`、`TEXCOORD_0/1`、`COLOR_0`，以及蒙皮子集的 `JOINTS_0`、`WEIGHTS_0`；不允许 `targets`、`JOINTS_1` 及以后、`WEIGHTS_1` 及以后。
  - 访问器：不用 `sparse`；按组件对齐；`byteStride` ≥ 元素大小；全部数据落在 `bufferView` 和 BIN 内；索引值小于顶点数；索引数或非索引顶点数是 3 的倍数。
  - **蒙皮子集**（scene-pose-system 子项 3）：
    - `skins` ≤ 32。每个 skin 的 `joints` 有 1–256 个互不重复、在场景树里的节点；所有 skin 的关节合计 ≤ 512。`inverseBindMatrices` 必有，`FLOAT MAT4`，个数等于关节数，数值有限；`skeleton` 可省，有则须是有效节点下标。
    - 带 `skin` 的节点必须有 `mesh`；这个网格的每个 primitive 都有 `JOINTS_0`（`UNSIGNED_BYTE` 或 `UNSIGNED_SHORT`，`VEC4`，值小于该 skin 的关节数）和 `WEIGHTS_0`（`FLOAT VEC4`，各分量在 [0, 1]，每个顶点四个分量之和在 1 ± 1e-3 内）。不带 `skin` 的节点引用的网格不能有这两个属性；同一个网格不能同时被带 `skin` 和不带 `skin` 的节点引用。
    - 多于 4 个影响、整数权重或权重和不为 1 的原文件，由浏览器在导入时换算（保留最大的 4 个并归一化），不进存储。
  - 不允许 `images`、`textures`、`samplers`、`animations`、`cameras`；`extensionsRequired` 为空，`extensionsUsed` 只允许 `KHR_materials_emissive_strength`。
  - 预算：节点 ≤ 10000，遍历到的 primitive 实例 ≤ 10000，三角形 ≤ 2000000，字节 ≤ 200 MiB（修订 v5）；读取的 POSITION 顶点总数（每个访问器计一次）≤ BIN 块字节数 / 12。访问器可以指向同一段数据，少了这一项，各项计数都在预算内的文件也能让校验读上数十亿个顶点；访问器互不重叠的文件不会超出。
  - 不合规时上传以 `failed` 结束，失败码沿用现有的 `media_unsupported`。
- **manifest 的算法**：三角形数按场景树遍历累加；每个 primitive 的局部范围**从 POSITION 实际数值算出**，并与访问器声明的 `min` / `max` 逐分量核对（必须存在且相等，否则拒绝）；包围盒取局部范围的 8 个角点经节点世界矩阵变换后合并（与 three.js `Box3.setFromObject` 非精确模式一致）；世界矩阵、包围盒与挂点坐标必须是有限值，各节点数值有限但相乘溢出时拒绝；槽位取材质名 `slot:<id>` 与 `extras.hint`，部件取节点名 `part:<id>`，挂点取节点名 `anchor:<id>` 及其世界坐标，名称取 JSON 原文；槽位 ≤ 32、部件 ≤ 200、挂点 ≤ 200；`uv` 为遍历到的每个 primitive 都有 `TEXCOORD_0` 时取 true，否则 false（修订 v18）。
  - 蒙皮网格（scene-pose-system 子项 3）：按 glTF 的规定，带 `skin` 的节点自身的变换不计入。包围盒改为按静止姿势做 CPU 蒙皮：每个顶点 v' = Σ wᵢ · (关节ᵢ 的世界矩阵 · 逆绑定矩阵ᵢ) · v，取所有 v' 的范围；三角形数照常累加。GLB 有 `skins` 时算出 `skeleton`（见「骨架与人形映射」）。
- **提交时**：manifest 必须与暂存形态中服务端从 GLB 算出的一致，不一致则拒绝。比对规则：`slots`、`parts`、`anchors` 先按 `id` 排序；`id`、`hint`、`triangles`、`uv` 精确相等（暂存形态在修订 v18 之前算出、没有 `uv` 时不比对 `uv`）；`bounds` 与挂点坐标容差 1e-4 m。名称取 GLB JSON 原文（three.js 加载后会删掉节点名里的 `:`）。写入完整形态时使用服务端的值。
  - `skeleton`（scene-pose-system 子项 3）：`joints` 逐项精确相等，`fingerprint` 相等；一方有、一方没有即不一致。
- **读取**：GLB 和缩略图走现有媒体读取票据（`IssueTicket` / `Open`），角色分别为 `original` 和 `thumbnail`（票据角色加 `thumbnail`）。

### 生命周期与演进
- 持有方：场景修订引用表、资产、画布节点（后续若有）。三者均登记进 `creativereference.LiveOwnerCondition` 和守卫测试。没有持有方的修订按媒体 GC 规则回收。媒体 GC 的类型范围（`creativemedia/gc.go` 的 `unheldMediaRevision`）目前只含 image / video / audio，C2 必须把 `model` 加进去并登记守卫测试；上线时先升级 creative-worker，再开放模型写入。
- scene-pose-system 子项 2（外部 GLB 导入，owner 2026-11-09）：`generator.language` 加 `imported`，`generator` 的代码与参数字段改为只在 `three-module` 时必有，新增 `model.import`。不迁移：已有修订都是 `three-module`。GLB 静态子集不变，导入时由浏览器换算进子集。修订 v5 把静态子集的预算放宽到三角形 2000000、GLB 200 MiB，所有模型共用：不迁移，已有修订都在旧预算内；OpenAPI 里 manifest 的 `triangles`、面级材质分配区间端点的最大值改为 2000000，上传 `kind: model` 的说明改为 200 MiB；回滚到旧后端时，超过旧预算的模型上传会校验失败，已写入的修订照常读取。OpenAPI 的 `CreativeModelGenerator` 改为按 `language` 区分的两种结构（`three-module` 原结构；`imported` 只有 `language`、`mount`），`CreativeModelPayload` 与 `CreativeModelPreviewPayload` 加可选的 `import`；`commit_model` 用的 `CreativeModelGeneratorInput` 不变。旧编辑器读到没有代码的 `generator` 会出错，前后端同一版本上线，回滚只做前向修复。
- scene-pose-system 子项 3（蒙皮人形角色）：GLB 子集加蒙皮子集，manifest 加 `skeleton`，模型加 `rig`；`commit_model` 拒绝带骨架的 GLB。不迁移：已有修订都没有 `skins`。worker 先升级（认识蒙皮子集），再开放带骨骼的导入。OpenAPI 的 manifest 加可选的 `skeleton`，`CreativeModelPayload` 与 `CreativeModelPreviewPayload` 加可选的 `rig`。旧编辑器读到带骨架的模型会按静态网格加载（three 照样画蒙皮，只是不认识 `rig`），前后端同一版本上线，回滚只做前向修复。
- 修订 v13（C5b）：新增可选的 `model.faces`，新增写入口 `derive_model`。不迁移，没有这个字段就是没有面分配。OpenAPI 的 `CreativeModelPayload` 与 `CreativeModelPreviewPayload` 加可选的 `faces`。回滚只做前向修复。
- 修订 v14（C5b 验收）：「重新生成时」补两种作废情况和 `hints` 的保留规则，改正 `t1` 关于重排的说明。只改渲染端的带入规则，数据外形不变，不迁移。
- 修订 v18（C5c1）：manifest 加 `uv`。不回填：之前写入的模型修订没有这个字段，读取方按「不知道」处理（编辑器按加载出的几何体判断，助手不提示），重新生成或派生自新修订后带上；`derive_model` 和库副本沿用来源修订的 manifest。OpenAPI 的 manifest 加可选的 `uv`。回滚只做前向修复。

## data: MODIFY 模型资产

- **用途**：资产库可以存放 `model` 资产：一份模型（几何、代码、参数，或导入的几何）加它的材质分配，相当于 Blender 的物件资产。位置、旋转、缩放是场景物件的变换，不随资产保存（修订 v12，owner 2026-10-20）。
- **存储**：
  - `creative_assets.kind` 的 CHECK 加 `model`。资产库现有能力（分组、标签、评分、回收站、筛选）对 `model` 一视同仁；按画面的筛选（主色、画幅）只作用于图片，模型自然不命中。
  - **库副本**（修订 v12）：存入时新建一个模型内容，写一个完整形态的修订，资产引用它。它是场景里那个模型修订的复制品：
    - 载荷：`format`、`generator`（含代码）、`manifest`、`faces`（修订 v13）、`name_hint`、`rig`（有骨骼时，scene-pose-system 子项 3）与来源修订相同，另加两个字段：

      | 路径 | 类型 | 必须 | 约束 |
      |---|---|---|---|
      | `model.materials` | object | 库副本必有 | 槽位到材质的分配，结构同场景对象的 `material_slots`（`{<slot_id>: {preset, params, maps?, mapping?, alpha_mode?, alpha_cutoff?}}`，贴图字段自修订 v17），只保留有效槽位（manifest 的槽位加面级分配的槽位，修订 v13），可以是空对象 |
      | `model.source_revision_id` | string | 库副本必有 | 复制自哪个模型修订。来源本身是库副本时取它的 `source_revision_id`，所以总指向场景里烘焙出的修订 |

      场景命令写出的修订没有这两个字段；有 `source_revision_id` 就是库副本。
    - 对象：`original` 复用来源修订的 GLB blob，不复制字节；`thumbnail` 是存入时上传的 PNG，按所配材质和面级分配渲染（未分配的槽位按 C5 的规则取提示或默认材质）。
    - 写入口：只由「模型存入资产库」写入；`commit_model` 的操作结构里没有这两个字段，场景命令写不出库副本。约束由应用保证。
    - 修订 v12 之前直接引用场景修订的模型资产只存在于开发环境，照常可读，视为没有材质分配，不迁移。
  - **导入的模型**（scene-pose-system 子项 2）：导入接口新建一个模型内容，写一个完整形态的修订（`data: 模型内容`「导入的模型」），资产引用它。
    - 载荷带 `materials`（导入时由 glTF 材质换算，规则在 Epic `scene-pose-system` 的设计「导入的材质换算」），不带 `source_revision_id`。
    - 对象：`original` 复用暂存上传的 GLB blob；`thumbnail` 是导入时上传的 PNG，按 `materials` 渲染。
    - 写入口：只由导入接口写入，场景命令写不出。约束由应用保证。
- **查重**（修订 v12，替代 v11 的按模型修订查重）：按「来源修订 + 材质分配」。来源修订相同、材质分配完全相同（JSON 相等）且不在回收站的模型资产已存在时复用，只追加归类；材质不同就是另一份资产。不按 GLB 的 sha256 合并：GLB 相同而代码或参数不同的两个修订是两份资产，各自保留自己的代码。导入不查重：每次导入新建一份资产，同一文件导入两次就是两份（scene-pose-system 子项 2）。
- **持有**：资产是库副本修订的 GC 持有方，经现有的 `creativereference.LiveOwnerCondition`（按 `content_revision_id` 与 `kind` 匹配）。与来源修订共用的 GLB、存入时上传的缩略图随之保留；不新增引用列。
  - 库副本 `model.materials` 里引用的图片（修订 v17）：写库副本修订的同一事务里，每张图片写一行 `creative_content_revision_refs`（`holder_revision_id` = 库副本修订，`role = texture`），结构与 GC 规则见 `data: 材质资产`。存入时这些图片按场景的图片规则复核（本账号、`image`、可展示），不可用时存入失败，返回 400 `creative_image_unavailable`。
  - 导入的模型（scene-pose-system 子项 2）：`materials` 里的图片同样在写修订的事务里写 `creative_content_revision_refs`（`role = texture`）。这些图片是导入时拆出、以暂存上传上来的账号图片，导入成功时消费这些暂存上传；它们不单独作为图片资产出现在资产库里。
  - 场景命令写出的模型修订不带 `materials`，所以不写持有关系；场景里的贴图由场景修订的引用表持有。
- **库副本只属于资产库**（修订 v12）：载荷带 `materials` 的模型内容（库副本和导入的模型，后者自 scene-pose-system 子项 2）都只属于资产库。`commit_model` 或 `derive_model` 的 `base_content_id` 指向这样的内容时，服务端新建内容，不在库副本上追加修订，响应的 `models` 照常返回新内容的 ID。这样放进场景后的修改，不论来自编辑器还是助手、页面是否刷新过，总是分叉出场景自己的模型，库副本只有存入时的那一个修订。这条补充 `api: 场景模型命令` 的分叉规则（I4），由本条交付。
- **读取**（修订 v11）：
  - 资产列表、资产读取返回的模型内容去掉 `generator.code`，与场景读取一致；需要代码时按内容修订读取（`GET /creative/content-revisions/{id}`）。`materials`、`source_revision_id` 照常返回（修订 v12）。
  - 助手（修订 v11）：
    - `search_assets` 对模型项附模型要点 `model`：名称、尺寸 `size_m`（米）、`mount`、面数、材质槽（有效槽位，修订 v13）、参数名和材质分配 `materials`（修订 v12）。导入的模型没有参数名，另附 `imported: true`（scene-pose-system 子项 2）。带骨骼的模型另附 `rigged: true`，有标准人形映射时再附 `humanoid: true`（scene-pose-system 子项 3）。不附缩略图的宽高，因为 256 × 256 不是模型尺寸。
    - `materials` 里的贴图只给图片的 `content_revision_id`、宽高和名称，不附像素（修订 v17）；助手经这个库副本可以把这些图片写进场景槽位，规则见 `data: 材质资产`「助手可读」。
    - `read_asset` 读模型时返回完整模型信息：在要点之外加部件、挂点、参数定义和当前值；导入的模型没有参数，改为附 `import`（原文件名、来源与授权说明、来源页面）。字段名与 `write_model` 回报的一致，不含代码。超出单次工具结果上限时依次省略部件与挂点、参数定义，`omitted` 列出省略项（修订 v12）。
    - 缩略图作为图片附件交给模型，需要模型能看图且摄影师允许图片预览。条件不满足，或之后因图片上限省略、读不到时，只保留模型信息，在 `thumbnail_omitted` 里说明原因，不报错。
    - 模型信息按 `media_metadata` 外发，与资产库元数据相同。
  - 卡片用 `thumbnail` 角色的 PNG，查看浮窗按 `original` 角色读 GLB，都走现有媒体读取票据；查看浮窗的「材质」模式按 `materials` 着色（修订 v12）。
- **放置**：模型资产只能放进场景（`add_objects` 的 `model.content_revision_id`），不能放到画布：没有 `core.model` 节点类型，画布的放入、填充和参考选择都不接受它。放入时实例的 `material_slots` 写资产的 `materials`：编辑器自动写，助手按 `edit_scene` 的说明写。之后在场景里换材质只改实例（修订 v12）。
- **OpenAPI**（修订 v12）：`CreativeModelPayload` 与只用于响应的 `CreativeModelPreviewPayload` 的 `model` 加可选的 `materials`、`source_revision_id`；scene-pose-system 子项 2 再加可选的 `import`。`CreativeModelPayload` 也被请求体引用，但模型不能经通用写入口写入，放宽不产生新的写法。
- **内置模型的实例不能存入资产库**（scene-pose-system 子项 3）：它没有模型修订可复制，编辑器不提供「存入资产库」，助手的存入工具返回错误，提示内置模型本来就能直接放入（`data: 内置模型库`）。
- **生命周期**：回滚时如已有 `model` 资产则拒绝，前向修复。资产库不记录资产被哪个场景使用过（I7）。

## api: MODIFY 导入模型到资产库

### 用途与调用
- **用途**：把摄影师导入的外部 GLB（静态，或带骨骼的角色，后者自 scene-pose-system 子项 3 起）存进资产库，成为一份 `model` 资产（`data: 模型内容`「导入的模型」、`data: 模型资产`）。成功即资产已建好，可以从资产库放进场景。
- **消费者**：资产库页面、资产库抽屉和编辑器资产面板的「导入模型」，以及编辑器「添加 > 导入模型…」（导入后再按 `api: 模型存入资产库`「兼容与变更」里的放入方式放进场景）。助手不能导入。
- **调用**：`POST /api/v1/creative/assets/from-glb`，`Idempotency-Key` 必填，外层为公共约定（`{operation_id, client_created_at, payload}`，`Idempotency-Key` 等于 `operation_id`），JSON。成功响应复用 `CreativeAssetCreateResult`（`api/openapi.yaml`）。
- **权限**：登录账号，有创意空间写入权限（同 `/creative/assets/from-scene-model`）；所有上传必须属于当前账号。
- **前置步骤（不属于本接口）**：浏览器先在本地解析原文件并换算（规则见 Epic 设计「导入的材质换算」），再经 `POST /creative/uploads` 以暂存目标上传：换算后的 GLB（声明类型 `model`）、拆出的每张图片（声明类型 `image`，PNG、JPEG 或 WebP）、缩略图（`image`，PNG）。等每个上传都 `ready` 后调用本接口。GLB 不合静态子集与蒙皮子集（`data: 模型内容`）时，上传在 worker 校验阶段以 `media_unsupported` 失败，不会走到本接口。带骨骼时浏览器还要识别标准人形映射（VRM 扩展、命名表或手动指定，`patterns: 标准人形骨骼`），并读出 VRM 的节点约束。

### 请求
`payload`：

| 字段路径 | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `glb_upload_id` | body | string | 是 | 否 | 缺失报错 | 换算后 GLB 的暂存上传：声明类型 `model`、`ready`、未过期未消费。服务端用暂存修订里自己算出的 manifest，不接受客户端的 |
| `thumbnail_upload_id` | body | string | 是 | 否 | 缺失报错 | 缩略图的暂存上传：声明类型 `image` 的 PNG，256 × 256，按 `materials` 渲染，取景与烘焙缩略图相同 |
| `texture_upload_ids` | body | string[] | 是 | 否 | 缺失报错 | 拆出的图片的暂存上传，可以为空数组，0–64 项，不重复。每一项的内容修订都必须出现在 `materials` 里，否则 400；导入成功时全部消费 |
| `mount` | body | `floor` \| `wall` \| `ceiling` \| `free` | 否 | 否 | `floor` | 写入 `generator.mount`，决定从资产库放入场景时怎么贴附表面 |
| `import.file_name` | body | string 1–255 | 是 | 否 | 缺失报错 | 原文件名，见 `data: 模型内容`「导入的模型」 |
| `import.attribution` | body | string ≤ 2000 | 否 | 否 | 不保存 | 来源与授权说明；空字符串等同不传 |
| `import.source_url` | body | string ≤ 2048 | 否 | 否 | 不保存 | `http` 或 `https` 的 URL；其他协议 400 |
| `materials` | body | `{<slot_id>: CreativeSceneMaterialSlot}` | 是 | 否 | 缺失报错 | 可以是空对象。键必须是 GLB 的槽位（manifest 的 `slots`），否则 400；值的规则同场景对象的 `material_slots`（`data: 场景文档`「材质贴图」），按场景命令同一套校验。贴图引用的 `content_revision_id` 可以是 `texture_upload_ids` 的修订，也可以是本账号已有的可用图片 |
| `rig` | body | object | 否 | 否 | 不保存 | 结构同 `data: 模型内容` 的 `model.rig`（scene-pose-system 子项 3）。只在 GLB 带骨架时允许，否则 400；带骨架而不传时按非人形骨架保存。`rig.humanoid` 与 `rig.constraints` 各自可省 |
| `target` | body | `CreativeUploadAssetTarget` | 是 | 否 | 缺失报错 | 沿用现有结构：`title` 必填（1–200），`description`（≤ 1000 码点）、`group_ids`、`tag_ids`、`new_tags`、`is_favorite` 可选。`title` 的前 80 个码点同时写入 `model.name_hint` |

### 成功响应
- 201：新建了模型内容和资产。导入不查重（`data: 模型资产`），`reused` 总是 `false`。

| 字段路径 | 类型/格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `asset_id` | string | 必返 | 否 | 新资产 |
| `revision` | string | 必返 | 否 | 资产修订，新建为 `"1"` |
| `content_revision_id` | string | 必返 | 否 | 导入的模型修订；放进场景时写进 `add_objects` 的 `model.content_revision_id` |
| `library_revision` | string | 必返 | 否 | 资产库修订 |
| `tag_mapping` | object | 必返 | 否 | `new_tags` 到新标签 ID，同 `/creative/assets/from-scene-model` |
| `reused` | boolean | 必返 | 否 | 总是 `false` |
| `title` / `description` | string | 必返 | 否 | 本次写入的值 |

随幂等回执重放：同一 `operation_id` 重复调用返回同一结果，不再新建资产，也不再消费上传。

### 失败响应
错误体为公共约定的 `{error: {code, message, details?}}`。

| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | `mount`、`import` 字段不合法；`rig` 不合 `data: 模型内容`「骨架与人形映射」（缺必需骨骼、下标不是关节、重复映射、层级嵌入不成立、约束成环等，`details` 指出字段路径和原因），或 GLB 没有骨架却传了 `rig`；`materials` 的键不是 GLB 的槽位，或值不合 `material_slots` 规则（`details` 指出字段路径）；`texture_upload_ids` 有重复，或某项的修订没被 `materials` 用到；缩略图不是 PNG | 修正后重试 |
| 400 | `creative_image_unavailable` | `materials` 引用的图片不属于本账号、不是 `image`、不可展示或已删除（同场景命令） | 重新上传图片后重试 |
| 404 | `not_found` | `target` 引用的分组或标签不存在（同 `/creative/assets/from-scene-model`） | 重读资产库 |
| 409 | `creative_upload_unavailable` | GLB、缩略图或某张图片的上传不存在、属于其他账号、声明类型不对、已过期、已消费或尚未就绪；`details.upload_id` 指出哪一个 | 重新上传后重试 |
| 413 | `creative_size_limit` | `materials` 引用的不同图片超过 64 张（单个场景的上限，超过就放不进任何场景） | 在导入前减少贴图，或合并贴图 |
| 409 | `idempotency_conflict` 等 | 公共约定 | — |

### 交互规则
- **写操作**：一个事务里写模型内容修订（GLB 与缩略图对象复用暂存 blob，不复制字节）、图片持有关系（`creative_content_revision_refs`，`role = texture`）和资产，再消费 GLB、缩略图和全部图片的暂存上传。任一步失败整体回滚，上传保持未消费，可以修正后重试；放弃导入时由浏览器丢弃这些上传，否则按暂存规则 7 天后过期回收。
- **幂等**：`Idempotency-Key` 作用域与有效期同公共约定；相同 key、不同请求体返回 `idempotency_conflict`。
- **配额**：上传按现有上传规则计入账号配额；本接口不另设限流。

### 调用示例
请求：

```http
POST /api/v1/creative/assets/from-glb
Idempotency-Key: 0b3c5d7e-1f2a-4b6c-8d9e-0a1b2c3d4e5f
Content-Type: application/json
```

```json
{"operation_id": "0b3c5d7e-1f2a-4b6c-8d9e-0a1b2c3d4e5f", "client_created_at": "2026-11-12T08:30:00Z",
 "payload": {"glb_upload_id": "cupl_7a01", "thumbnail_upload_id": "cupl_7a02", "texture_upload_ids": ["cupl_7a03", "cupl_7a04"],
             "mount": "floor",
             "import": {"file_name": "dragon_sword.glb", "attribution": "Dragon Sword by Example Artist, CC BY 4.0", "source_url": "https://example.com/models/dragon-sword"},
             "materials": {"blade": {"preset": "principled@1", "params": {"color": "#ffffff", "metalness": 1, "roughness": 1, "emissive": "#ffffff", "emissive_intensity": 2},
                                     "maps": {"base_color": {"content_revision_id": "ccrv_tex_base"},
                                              "roughness": {"content_revision_id": "ccrv_tex_orm", "channel": "g"},
                                              "metalness": {"content_revision_id": "ccrv_tex_orm", "channel": "b"},
                                              "emissive": {"content_revision_id": "ccrv_tex_base"}},
                                     "mapping": {"kind": "uv", "repeat": [1, 1], "rotation_deg": 0, "normal_strength": 1},
                                     "alpha_mode": "opaque"}},
             "target": {"title": "龙纹剑", "description": "cos 道具参考", "group_ids": ["cgrp_31aa"]}}}
```

其中 `ccrv_tex_base`、`ccrv_tex_orm` 分别是 `cupl_7a03`、`cupl_7a04` 就绪后的内容修订。

201：

```json
{"asset_id": "cast_c41d", "revision": "1", "content_revision_id": "ccrv_m8f2", "library_revision": "318", "tag_mapping": {}, "reused": false, "title": "龙纹剑", "description": "cos 道具参考"}
```

带骨骼的 VRM 角色（scene-pose-system 子项 3），`payload` 里与上例不同的字段：

```json
{"import": {"file_name": "cos_girl.glb", "attribution": "VRoid Hub, 允许再分发与修改"},
 "rig": {"humanoid": {"hips": 3, "spine": 4, "chest": 5, "upperChest": 6, "neck": 7, "head": 8,
                      "leftUpperArm": 12, "leftLowerArm": 13, "leftHand": 14, "rightUpperArm": 40, "rightLowerArm": 41, "rightHand": 42,
                      "leftUpperLeg": 68, "leftLowerLeg": 69, "leftFoot": 70, "rightUpperLeg": 73, "rightLowerLeg": 74, "rightFoot": 75},
         "constraints": [{"node": 15, "kind": "rotation", "source": 14, "weight": 0.5}]}}
```

400（左脚挂在 IK 控制骨下，层级嵌入不成立）：

```json
{"error": {"code": "validation_failed", "message": "人形骨骼映射不成立", "details": {"field": "rig.humanoid.leftFoot", "reason": "nearest mapped ancestor is hips, not leftLowerLeg"}}}
```

409（第二张图片的上传已过期）：

```json
{"error": {"code": "creative_upload_unavailable", "message": "上传不可用，请重新上传", "details": {"upload_id": "cupl_7a04"}}}
```

### 兼容与变更
scene-pose-system 子项 3：请求加可选的 `rig`，GLB 可以带蒙皮子集。只增不改，已有调用不受影响；OpenAPI 的 `CreativeAssetFromGLBPayload` 加 `rig`，运行 `make generate`。

子项 2 首次定义时，无已有消费者。新增 OpenAPI 路径与请求体 `CreativeAssetFromGLBPayload`；响应复用 `CreativeAssetCreateResult`。导入的模型的读取形态见 `data: 模型内容` 的修订说明（`CreativeModelGenerator` 按 `language` 区分，是对响应消费者的破坏性变更，前后端同一版本上线）。
## data: MODIFY 内置贴图库

### 用途与存储角色
- **用途**（修订 v20，C5c2）：平台内置的一批 CC0 PBR 贴图，作为材质目录里的内置贴图材质（`kind = textured`），编辑器和助手都能直接选用，不依赖账号里的图片。
- **存储**：
  - **清单**：材质目录 `backend/internal/creativescene/materials.json`，前端经 `make generate` 复制一份，随代码发布。
  - **文件**：现有对象存储的独立前缀 `scene-textures/`，经 `immutablefs.ObjectStore` 写入和读取，与 `avatars/`、`planning/` 同一个驱动开关（`AVATAR_STORAGE_DRIVER`）。本地驱动的根目录是 `SCENE_TEXTURE_LOCAL_ROOT`，缺省为 `AVATAR_LOCAL_ROOT` 的同级目录 `scene-textures`；OSS 驱动用同一个 bucket。
  - **缩略图**：编辑器离线渲染的 256 × 256 材质球 WebP，文件名为条目 ID（`@` 换成 `_`），提交在 `backend/internal/creativescene/builtin_thumbnails/`，后端嵌入二进制供助手读取，`make generate` 复制到前端打包；不进对象存储。每个条目必须有缩略图，目录加载时校验。
- **角色**：清单是权威主数据；对象存储里的文件按清单导入，可以随时从来源站重建。没有数据库表：内置贴图不属于任何账号，ADR-001 的账号隔离不适用。读取接口要求登录（见 `api: 读取内置贴图`）。

### 结构与身份
- 目录条目（`materials[]` 的一项，`kind = textured`）：

| 字段 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `id` | string | 是 | `^[a-z0-9_]+@[1-9][0-9]*$`，与其他预设同一命名空间；发布后条目的贴图和缺省值都不变，改外观发布新版本 |
| `kind` | `"textured"` | 是 | — |
| `label` | string | 是 | 界面名称，中文 |
| `category` | string | 是 | `wood`、`stone`、`brick`、`concrete`、`metal`、`fabric`、`ground`、`tiles`、`roofing`、`leather`、`character` 之一，选材面板据此分组。`character` 是内置模型自带的贴图（scene-pose-system 子项 3） |
| `listed` | boolean | 否 | 缺省 `true`。`false` 时不出现在选材面板、资产库的内置来源和 `search_assets` 里，仍是合法预设，场景照常引用；内置模型的贴图材质用它（`data: 内置模型库` 的 `materials`）。`read_asset` 的 `builtin_id` 仍可读取 |
| `size_m` | number 0.01…100 | 是 | 一块贴图对应的真实宽度（米），取自来源站的标注；`mapping` 省略时的三平面尺寸 |
| `maps` | object | 是 | 键和 `channel` 的语义同 `data: 场景文档`「材质贴图」，引用字段改为 `file`，取值为 `files` 里的文件名；至少有 `base_color` |
| `defaults` | object | 否 | 覆盖 `principled@1` 参数的缺省值，键必须是它的参数；常用 `{color:"#ffffff", roughness:1, metalness:1}`，让贴图原样生效 |
| `files` | `[{name, url?, bytes}]` | 是 | `name` 为 `<sha256>.jpg` 或 `<sha256>.png`（小写十六进制，内容的 sha256；`.png` 自 scene-pose-system 子项 3，用于法线和带透明的贴图）；`url` 是来源站的下载地址，只供导入命令使用，来源站没有直链时省略；`bytes` 是文件大小，单个 ≤ 32 MiB |
| `source` | `{site, asset, author, license}` | 是 | `site` 为 `polyhaven`、`ambientcg` 或 `quaternius`，`license` 固定为 `CC0`；只作记录和致谢，不参与渲染 |

- 对象键：`scene-textures/<sha256>.jpg` 或 `.png`。内容寻址：同一份文件被多个条目引用时只存一份；文件名就是校验依据。
- 示例：

```json
{"id": "wood_floor@1", "kind": "textured", "label": "木地板", "category": "wood", "size_m": 1.7,
 "maps": {"base_color": {"file": "3f2a…c1.jpg"}, "normal": {"file": "9b07…4e.jpg"},
          "roughness": {"file": "51d8…a0.jpg", "channel": "g"}, "metalness": {"file": "51d8…a0.jpg", "channel": "b"},
          "ao": {"file": "51d8…a0.jpg", "channel": "r"}},
 "defaults": {"color": "#ffffff", "roughness": 1, "metalness": 1},
 "files": [{"name": "3f2a…c1.jpg", "url": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/wood_floor/wood_floor_diff_2k.jpg", "bytes": 3981230}, …],
 "source": {"site": "polyhaven", "asset": "wood_floor", "author": "…", "license": "CC0"}}
```

### 访问模式与保证
- **导入**：`creativectl textures import` 逐个检查清单里的文件，对象已存在就跳过；不存在时从 `url` 下载，核对大小和 sha256，一致才写入（`PutImmutable`），不一致则这个文件失败、不写入，其余照常。没有 `url` 的文件从 `--dir <目录>` 里按文件名读取（scene-pose-system 子项 3，素体贴图由转换脚本生成），没给目录或目录里没有时这个文件失败。可以重复执行，结果相同；输出一行 JSON（导入、跳过、失败的文件数和失败原因），有失败时退出码非零。`creativectl textures check` 只检查不下载，供生产预检使用。
- **读取**：经 `api: 读取内置贴图`，只读清单里列出的文件。
- **启动检查**：服务启动后在后台按清单检查一遍对象是否存在，缺失时记错误日志（列出缺失的条目），不阻止启动。
- **不变量的保证方**：文件内容与文件名一致，由导入命令校验 sha256 保证；条目外形、`maps` 引用的文件都在 `files` 里、`defaults` 的键和范围，由目录加载时校验（同现有 `loadMaterials`，不合法时启动失败）和单元测试保证。
- **展现**（修订 v20）：资产库页面、场景编辑器的资产面板和材质槽的「从资产库选」在材质下提供「内置」来源，与「我的」切换浏览，不混排。内置项来自前端的目录副本，前端按名称、品类本地过滤，不分页；不能评分、打标签、分组、收藏、进回收站，没有资产 ID、修订和入库时间。用到槽位时写 `{preset: "<id>", params: {}}`，与选程序化预设相同。`listed = false` 的条目不展示（scene-pose-system 子项 3）。
- **助手**（修订 v20，scene-pose-system 子项 3 / 子项 5 扩展）：
  - `search_assets` 增加可选参数 `source`：`account`（缺省，现有行为不变）或 `builtin`。`builtin` 只查平台内置目录，按 `query` 匹配名称、品类、标签和来源资产名，可用 `kind: "material"`（不含 `listed = false` 的条目）、`kind: "model"`（`data: 内置模型库`，scene-pose-system 子项 3）与 `kind: "pose"`（`data: 内置姿态库`，scene-pose-system 子项 5），省略 `kind` 时依次合并材质、模型、姿态三类结果，其他种类返回空；忽略分组、标签、评分、画面和排序条件，按目录顺序一次返回全部匹配项，`has_more = false`。三类目录的 `builtin_id` 跨目录全局唯一（启动与单测强制检查）。材质项给 `builtin_id`（条目 ID）、名称、品类、真实尺寸 `size_m` 和可直接写进 `material_slots` 的 `slot`（`{preset}`），不给资产 ID 和修订；模型与姿态项格式见各自数据契约。
  - `read_asset` 增加可选参数 `builtin_id`，与现有的内容修订 ID 二选一：按全局唯一 `builtin_id` 分派到内置贴图材质、内置模型或内置姿态，返回对应要点/完整载荷，缩略图作为图片附件（站内助手遵守 `imageCapable` 与 `image_preview` 外发条件；外部助手遵循 OAuth 连接与外发约定）；不给贴图/模型原文件。
  - 内置来源不是账号数据，不检查账号资产库检索授权（consent），也不计入资产库的读取记录。未知的 `builtin_id` 返回工具错误并列出可用 ID。
  - 外部助手的同名工具（`api: MCP 只读工具`，由活动 Epic `creative-mcp-server` 负责）按「与内置同名」随之获得这两个可选参数，入参只增不改。
- **与账号内容无关**：不进 `creative_document_content_refs`、`creative_content_revision_refs`，不登记 GC 持有方，不受媒体 GC 管理，不计账号配额；读取场景的 `images` 不列它们，单场景 64 张图片的上限也不计入。

### 生命周期与演进
- 新增条目：在目录里追加，上线前跑一次导入。改外观（换图、改缺省值或尺寸）发布新版本，旧版本保留，已有场景不变。
- 新增条目同时要提交它的缩略图（离线脚本生成）。
- 不删除已发布的条目。来源站撤下文件不影响已导入的对象；重建环境时下载失败的条目按「没导入」处理，日志可查。
- 对象存储里不再被任何条目引用的文件不自动清理，数量很少，需要时手工删除。
- 回滚：旧后端不认识 `textured`，目录加载会失败；回滚须连同目录一起回滚，已写进场景的内置贴图材质在旧编辑器里显示为中性灰。只做前向修复。
- scene-pose-system 子项 3：条目加 `listed`，品类加 `character`，文件可以是 `.png`，`url` 可省，来源站加 `quaternius`，导入命令加 `--dir`。只放宽，不迁移；旧后端不认识新品类和 `.png`，目录加载会失败，回滚须连同目录一起回滚，只做前向修复。
- scene-pose-system 子项 5（修订 v14）：`search_assets(source="builtin")` 扩展 `kind: "pose"`（省略 `kind` 时合并材质、模型、姿态）及 `read_asset(builtin_id)` 支持内置姿态，并要求三类目录 `builtin_id` 全局唯一。只增不改，无迁移。

## api: MODIFY 读取内置贴图

### 用途与调用
- **用途**（修订 v20，C5c2）：编辑器取内置贴图材质的图片字节，供材质构建、世界空间层和离屏出图使用。
- **消费者**：编辑器的图片缓存（`materials/images.ts`），包括为助手执行 `render_view` 和导出的页面。
- **调用**：`GET /api/v1/creative/scene-textures/{file}`，也支持 `HEAD`。`file` 是目录里某个 `textured` 条目 `files[].name` 的值（`<sha256>.jpg` 或 `<sha256>.png`）。
- **权限**：Bearer 认证，账号有创意空间读取权限（同读取场景）。不按账号区分内容；不走媒体票据，因为内置贴图不是账号内容，没有可读性要判断。

### 请求
- 路径参数 `file`：必须匹配 `^[0-9a-f]{64}\.(jpg|png)$`，并且出现在当前目录里（包括 `listed = false` 的条目）。
- 可带 `If-None-Match`；不支持 `Range`。

### 成功响应
- 200：`Content-Type` 按扩展名为 `image/jpeg` 或 `image/png`，`Content-Length`，`ETag: "<sha256>"`，`Cache-Control: private, max-age=31536000, immutable`，`X-Content-Type-Options: nosniff`。正文是文件原样字节。
- 304：`If-None-Match` 与 ETag 相同。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 401 / 403 | 公共约定 | 未登录或没有创意空间读取权限 | 公共约定 |
| 404 | `not_found` | `file` 格式不对，或不在当前目录里 | 不重试 |
| 503 | `creative_texture_unavailable` | 文件在目录里，但对象存储里没有（未导入）或读取失败；服务端记错误日志 | 按「图片加载失败」处理：视口占位并提示，离屏出图失败；下次需要时再试 |

### 交互规则
- 只读，幂等。不适用：分页、异步、幂等键。
- 编辑器按文件名去重：多个条目或多个槽位用到同一个文件时只取一次。

### 调用示例
```http
GET /api/v1/creative/scene-textures/3f2a9c…c1.jpg
Authorization: Bearer <token>
```
200 的响应头：
```http
Content-Type: image/jpeg
Content-Length: 3981230
ETag: "3f2a9c…c1"
Cache-Control: private, max-age=31536000, immutable
X-Content-Type-Options: nosniff
```
503（没有导入）：
```json
{"error": {"code": "creative_texture_unavailable", "message": "内置贴图暂时无法读取", "details": {"file": "3f2a9c…c1.jpg"}}}
```

### 兼容与变更
首次定义，只新增路由和错误码 `creative_texture_unavailable`，OpenAPI 加这一条后运行 `make generate`。

scene-pose-system 子项 3：`file` 放宽到 `.png`，`Content-Type` 随扩展名。只放宽，已有调用不受影响；OpenAPI 的路径参数 pattern 与 200 的媒体类型同步。

## api: MODIFY 场景模型命令

### 用途与调用
- **用途**：把烘焙好的模型提交为 `model` 内容，并在场景中新增实例或替换实例的模型；只改模型的面级材质分配时，不重新烘焙，复用原来的 GLB 出新修订（修订 v13）。
- **消费者**：编辑器代码面板（C2）；客户端任务完成时由服务端内部调用（C3，经领域层）。
- **调用**：同 `api: 提交场景命令` 的端点与外层，增加以下操作：

| op | 字段 | 涉及单元 |
|---|---|---|
| `commit_model` | `ref`（本批内的临时名，`^[a-z0-9_]{1,32}$`）、`glb_upload_id`、`thumbnail_upload_id`（均为就绪且未消费的暂存上传）、`generator`（完整的 `model.generator`，含代码）、`manifest`、`name_hint`、`base_content_id`（可选，有则作为该模型内容的新修订，否则新建模型内容）、`faces`（可选，修订 v13：重新生成时由渲染端带过来的面级材质分配，结构见 `data: 模型内容`） | 无场景单元（不改快照） |
| `derive_model`（修订 v13） | `ref`（同 `commit_model`）、`from_revision_id`（本账号完整形态的 `model` 修订，可以是库副本）、`faces`（新修订的完整分配；`null` 表示清空）、`base_content_id`（可选，规则同 `commit_model`） | 无场景单元（不改快照）。新修订的 `generator`、`manifest`、`name_hint`（导入的模型另有 `import`、`rig`，scene-pose-system 子项 3）取自来源修订，GLB 与缩略图复用来源修订的 blob，不上传、不编译；库副本的 `materials`、`source_revision_id` 不带过来。C8 的参考点也计划经这个操作写入 |
| `add_objects` 放开 `kind=model_instance` | `objects[].model` 写 `{content_revision_id}` 或 `{ref}`（引用本批的 `commit_model`） | `objects` |
| `set_instance_model` | `object_id`、`model`（`{content_revision_id}`、`{ref}` 或 `{builtin}`；`builtin` 为内置模型的条目 ID，scene-pose-system 子项 3，例如把女素体换成男素体）、`material_slots`（可选，Epic 修订 v7：给出时整体替换这些实例的 `material_slots`，与模型引用在同一操作里写入同一个内容单元；不给时保留原值）、`scope`（`"this"` 或 `"all_instances"`，缺省 `"this"`）、`object_ids`（`all_instances` 时必填，含 `object_id`，列出调用方看到的全部共用实例；每个都必须批前引用同一旧修订）、`drop_incompatible_pose`（可选布尔，缺省 `false`，scene-pose-system 子项 4，修订 v11：为 `true` 时，去掉每个目标实例在换模型后不兼容的 `pose` 键和骨骼通道，规则见 `api: 场景时间线命令`「姿态与模型的兼容」） | `object:<id>:content`（只动内容单元，所以摄影师同时移动这个物件不会冲突）；`all_instances` 时为 `object_ids` 中每个对象的内容单元。由调用方列出而不是服务端展开，避免并发新增的共用实例让请求缺少预期单元 |

- **分叉规则（I4）**：
  - `base_content_id` 被其他实例或资产引用时，`commit_model` 仍然在该内容上追加修订。是否让其他实例跟随，由 `set_instance_model` 的 `scope` 决定。
  - 资产持有的旧修订不受影响，因为资产引用的是修订而不是内容的最新版。
  - 编辑器和助手在 `scope = "this"` 且共享时，应传入不带 `base_content_id` 的 `commit_model`，即新建内容（分叉）。
- **持有方交接**：`commit_model` 在场景类型的 `Apply` 中新建模型内容，使用底座传入的 `Retain` 回调预登记引用（底座 `patterns: 文档类型端口`）。
- **校验**：`commit_model` 的 GLB 不能带骨架（暂存形态的 manifest 有 `skeleton` 时拒绝：代码模型不带骨骼，scene-pose-system 子项 3）；`derive_model` 不能以内置模型为来源（它没有内容修订），也不能以带骨架的修订为来源（带骨骼的模型暂不支持面级材质分配，Epic 修订 v7）。暂存上传属于本账号且未消费，GLB 上传的声明类型为 `model`、缩略图为 PNG 图片；manifest 与暂存形态中服务端算出的一致；`code_sha256` 正确；参数符合 schema（缺省的键补默认值）；`commit_model` / `derive_model` 必须出现在引用它的操作之前，两者的 `ref` 在同一批内不重复。消费后两个暂存候选标为已被文档采用。
- **面级材质分配**（修订 v13）：`faces` 按 `data: 模型内容` 校验外形、上限和有效槽位数，不读 GLB。`derive_model` 与 `commit_model` 一样按 I4 分叉：编辑器和助手在共享且 `scope = "this"` 时不传 `base_content_id`。`derive_model` 与 `set_instance_model` 放在同一批，摄影师的一次「指定」只产生一条场景修订，撤销沿用内容单元的规则。
- **成功响应**：在 `api: 提交场景命令` 的响应上增加 `models: {<ref>: {content_id, content_revision_id}}`，经底座的类型专属回执字段返回（`patterns: 文档类型端口`），随幂等回执重放。`drop_incompatible_pose` 去掉了内容时，同样经回执字段返回 `poses_cleared: [{object_id, key}]`（`key` 是 `pose` 的键或骨骼通道的路径，按物件、键排序，不设上限：一个实例最多 512 个键），没去掉任何内容时省略。
- **失败响应**（在基础接口之上增加）：

| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 409 | `creative_upload_unavailable` | 暂存上传不存在、属于其他账号、已过期、已消费或尚未就绪 | 重新上传 |
| 400 | `validation_failed` | `commit_model` 的 GLB 带骨架（scene-pose-system 子项 3）、manifest 与 GLB 不符、哈希不符、参数越界、上传类型不符、`ref` 未定义 / 重复 / 未被本批引用、单批 `commit_model` 与 `derive_model` 合计超过 16 个、`faces` 外形不对或超出上限（修订 v13） | 修正 |
| 400 | `creative_model_unavailable` | `content_revision_id` 或 `derive_model` 的 `from_revision_id`（修订 v13）不存在、不是完整形态的 `model` 或不可展示；`set_instance_model` 的 `builtin` 不在内置模型清单里（scene-pose-system 子项 3） | 重读后重新选择 |

不使用 404 和 `creative_state_conflict`：编辑器把命令返回的 404 当作文档不存在、把 `creative_state_conflict` 当作文档进了回收站。

- **示例**：
```json
{
  "operation_id": "0b7e2c1d-3f4a-4b5c-8d9e-0f1a2b3c4d5e",
  "client_created_at": "2026-10-22T10:00:00Z",
  "payload": {
    "expected": {"objects": "5"},
    "operations": [
      {"op": "commit_model", "ref": "pillar", "glb_upload_id": "cupl_aa11", "thumbnail_upload_id": "cupl_bb22",
       "name_hint": "哥特束柱",
       "generator": {"language": "three-module", "contract_version": 1, "lib_version": 1,
                     "code": "export const params={height:{type:'number',default:6,min:2,max:20}};export const mount='floor';export default function build({params,THREE}){const g=new THREE.Group();g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.4,0.5,params.height,16),new THREE.MeshStandardMaterial({name:'slot:stone'})));return g}",
                     "code_sha256": "sha256-6f1ed002ab5595859014ebf0951522d9f2b8d1c5e8a6a7c3b1d0e9f8a7b6c5d4",
                     "params_schema": {"height": {"type": "number", "default": 6, "min": 2, "max": 20}},
                     "params": {"height": 6}, "mount": "floor"},
       "manifest": {"bounds": {"min": [-0.5, 0, -0.5], "max": [0.5, 6, 0.5]}, "triangles": 64,
                    "slots": [{"id": "stone", "hint": "stone"}], "parts": [], "anchors": []}},
      {"op": "add_objects", "objects": [{
        "id": "sobj_Z1x2C3v4B5n6M7a8S9d0f", "kind": "model_instance", "name": "左侧柱 1", "parent_id": null, "order": 3,
        "transform": {"position": [-3, 0, -2], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
        "visible": true, "locked": false, "model": {"ref": "pillar"}, "material_slots": {}}]}
    ]
  }
}
```
```json
{"revision": "6", "changed_units": ["objects", "object:sobj_Z1x2C3v4B5n6M7a8S9d0f", "object:sobj_Z1x2C3v4B5n6M7a8S9d0f:content"],
 "annotated_units": [], "removed_units": [], "reset_required": false,
 "models": {"pillar": {"content_id": "ccnt_51c0", "content_revision_id": "ccrev_9e2a"}}}
```
- **只改面分配的示例**（修订 v13；摄影师把柱子的一部分面指定到新槽位 `brick`，柱子与其他实例共用模型，所以不传 `base_content_id`，分叉出新内容）：
```json
{
  "operation_id": "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b",
  "client_created_at": "2026-10-28T09:12:00Z",
  "payload": {
    "expected": {"object:sobj_Z1x2C3v4B5n6M7a8S9d0f:content": "6"},
    "operations": [
      {"op": "derive_model", "ref": "pillar_faces", "from_revision_id": "ccrev_9e2a",
       "faces": {"meshes": [{"path": [["part:shaft", 0]], "primitive": 0, "topology": "t1-9f86d081884c7d65", "assign": {"brick": [[0, 32]]}}],
                 "hints": {"brick": "brick"}}},
      {"op": "set_instance_model", "object_id": "sobj_Z1x2C3v4B5n6M7a8S9d0f", "model": {"ref": "pillar_faces"}, "scope": "this"}
    ]
  }
}
```
```json
{"revision": "9", "changed_units": ["object:sobj_Z1x2C3v4B5n6M7a8S9d0f:content"],
 "annotated_units": [], "removed_units": [], "reset_required": false,
 "models": {"pillar_faces": {"content_id": "ccnt_7d31", "content_revision_id": "ccrev_a0c4"}}}
```
- **换模型时的姿态**（scene-pose-system 子项 4，修订 v11）：
  - 男、女素体之间互换时都有人形映射，骨架指纹也相同，什么都不去掉。
  - 换到没有骨架、没有人形映射或骨架不同的模型时，编辑器和助手的工具层带上 `drop_incompatible_pose: true`，按 `poses_cleared` 提示摄影师；撤销按内容单元恢复原模型、原姿态和骨骼通道。
  - 去掉骨骼通道后，其他通道的分镜关键帧规则（P8）不受影响：被去掉的是整条通道。
- **换模型时的材质**（Epic 修订 v7）：编辑器在男、女素体之间互换时，同一个 `set_instance_model` 带上目标素体的 `materials` 作为 `material_slots`，摄影师自定义过的材质一并重置；撤销按内容单元恢复原模型和原材质。助手经 `edit_scene` 换内置模型而没写材质时，工具层同样补上目标的 `materials`。
- **兼容**：在 `api: 提交场景命令` 上做兼容扩展。修订 v13 新增 `derive_model` 和 `commit_model.faces`，旧调用方不受影响。scene-pose-system 子项 3：`set_instance_model` 的 `model` 可以写 `{builtin}`，并可带 `material_slots`；`derive_model` 拒绝带骨架的来源；`commit_model` 拒绝带骨架的 GLB（此前 worker 本来就拒绝带 `skins` 的上传，没有调用方依赖它）；`derive_model` 照抄 `rig`。scene-pose-system 子项 4（修订 v11）：`set_instance_model` 加可选的 `drop_incompatible_pose`，响应加可选的 `poses_cleared`；旧调用方不发这个开关，旧场景没有姿态，行为不变。OpenAPI 同步，运行 `make generate`。

## glossary: ADD 素体

- 定义：平台内置的人形角色模型，目前一男一女，所有账号都能放进场景，不能修改；场景里的实例可以缩放、换材质，以后可以摆姿态。
- 不是：账号资产（不在「我的」资产库里，不能评分、打标签、进回收站）；不是人片（人片是 `cg-composite` 的平面照片物件）。
- 边界场景：摄影师把女素体放进场景后换了皮肤材质，改的是这个实例的 `material_slots`，素体本身不变；其他场景里的女素体不受影响。
- 拼写：代码 `builtin model`，条目 ID `body_female@1`、`body_male@1`；字段 `objects[].model.builtin`；界面「素体」「女素体」「男素体」。

## glossary: ADD 标准人形骨骼

- 定义：平台定义的一组人形骨骼名和骨骼链，参照 VRM 1.0 humanoid，共 55 根（含 30 根手指骨）。人形角色的姿态按标准骨骼存储和换算，任何映射过的人形角色都能套用。
- 不是：某个模型自带的骨架（那是骨架摘要）；不是骨骼的显示名。
- 边界场景：一个 Mixamo 角色的 `mixamorig:LeftArm` 映射到标准骨骼 `leftUpperArm`；一个没有 `upperChest` 的角色仍是人形，它缺的骨骼的旋转传给子骨骼。
- 拼写：代码 `humanoid`、标准骨骼名用 VRM 1.0 的 camelCase（`leftUpperArm`）；字段 `model.rig.humanoid`；界面「人形骨骼」。

## patterns: MODIFY 标准人形骨骼

### 规则

- **骨骼列表与骨骼链**（VRM 1.0 humanoid；括号内为父骨骼）：
  - 躯干与头：`hips`（无）、`spine`（hips）、`chest`（spine）、`upperChest`（chest）、`neck`（upperChest）、`head`（neck）、`leftEye` / `rightEye` / `jaw`（head）。
  - 腿（左右各一组，以 `left` 为例）：`leftUpperLeg`（hips）、`leftLowerLeg`、`leftFoot`、`leftToes`，依次为父子。
  - 臂：`leftShoulder`（upperChest）、`leftUpperArm`、`leftLowerArm`、`leftHand`，依次为父子。
  - 手指：拇指 `leftThumbMetacarpal`、`leftThumbProximal`、`leftThumbDistal`；其余四指（`Index`、`Middle`、`Ring`、`Little`）为 `left<指>Proximal`、`Intermediate`、`Distal`。每根手指的第一节的父骨骼是 `leftHand`，其后依次为父子。
- **必需骨骼**（15 根）：`hips`、`spine`、`head`，以及左右的 `UpperArm`、`LowerArm`、`Hand`、`UpperLeg`、`LowerLeg`、`Foot`。其余为可选。
- **映射**：标准骨骼名 → 节点下标，只能指向骨架摘要里的关节，一个节点至多映射一根标准骨骼。
- **层级嵌入**：对每根映射的标准骨骼 b（`hips` 除外），沿节点树向上找最近的、也被映射了的祖先节点，它映射的标准骨骼必须是 b 在骨骼链上的祖先（不必是直接父骨骼）。必需骨骼违反时整份映射不成立；可选骨骼违反时，浏览器在提交前把它从映射里去掉并提示，服务端收到违反的映射一律拒绝。
- **标准空间**：Y 轴向上，角色面朝 +Z，角色的左手边是 +X，静止姿势为 T 姿势（双臂沿 ±X 平伸，手背朝上，腿沿 −Y）。
- **姿态**：每根标准骨骼一个单位四元数 q_b（标准空间里相对 T 姿势的变化），缺省为单位四元数。沿骨骼链组合：G(hips) = q_hips，G(b) = G(父骨骼) · q_b。角色缺少的骨骼照样参与组合，它的 q 传给子骨骼。q_b 是跨角色通用的写法：镜像、跨角色套用、姿态库都用它。
- **静止姿势的标准空间旋转 r_b**（scene-pose-system 子项 4，修订 v12）：由静止骨架算出。对映射的骨骼，G_rest(b) = F⁻¹ · R(n) · T(n)⁻¹ · F，其中 R(n) 是节点静止时的世界旋转；角色缺少的标准骨骼 G_rest(b) = G_rest(父骨骼)；r_hips = G_rest(hips)，r_b = G_rest(父骨骼)⁻¹ · G_rest(b)。所有骨骼取 q_b = r_b 时，套用结果就是模型的静止姿势。没有被 T 姿势校正的骨骼，r_b 为单位四元数。
- **相对静止姿势的写法**（修订 v12）：场景里的姿态（`data: 场景文档`「姿态」、骨骼通道）每根标准骨骼存 p_b，即相对模型静止姿势的变化，套用时 q_b = r_b · p_b。p_b 为单位四元数就是静止姿势，没写的骨骼也是静止姿势，与 Blender 姿态骨骼的「清除旋转」相同。r_b 因角色而异，所以 p_b 只对这个模型成立：镜像先换成 q_b，镜像后再用目标骨骼的 r 换回；跨角色套用（子项 5）同理经 q_b。
- **朝向**：F 由静止骨架算出：上 = `head`（没有时 `neck`）的世界位置减 `hips`；+X = `leftUpperArm` 减 `rightUpperArm`，去掉沿「上」的分量；前 = +X × 上。F 是把标准轴 (X, Y, Z) 转到 (+X, 上, 前) 的旋转。
- **T 姿势校正**：按骨骼链从上到下，对 `UpperArm`、`LowerArm`、`Hand`、`UpperLeg`、`LowerLeg` 把「本骨骼到下一根骨骼」的世界方向按最短弧转到 F 作用后的标准方向（臂为 ±X，腿为 −Y；`Hand` 的方向取到 `MiddleProximal`，依次退到 `RingProximal`、`IndexProximal`，都没有时不校正）。随后 `Hand` 再绕自身方向转动，使手背法线「(`IndexProximal` − 手) × (`LittleProximal` − 手)」（没有小指用 `RingProximal`；右手取反）在垂直于手方向的平面上的投影，与 F·(0, 1, 0) 的投影同向；缺食指，或小指、无名指都缺时不转。记校正后每根映射骨骼的世界旋转为 T(n)。校正只用于换算，不改模型。
- **套用**：被映射的骨骼 n = map(b)，世界旋转 = F · G(b) · F⁻¹ · T(n)，从上到下依次写入；未映射的节点保持静止时的局部变换。
- **求值顺序**：姿态 → 节点约束（`model.rig.constraints`，按 VRMC_node_constraint 1.0 的 roll / aim / rotation 语义，按 `data: 模型内容`「骨架与人形映射」定义的依赖做拓扑排序：aim 还依赖被约束节点父链上的约束）→ 蒙皮。视口、静态化几何、导出、`render_view` 都相同。
- **镜像**：标准骨骼名的 `left` 与 `right` 互换，q_b 的四元数 (x, y, z, w) 变为 (x, −y, −z, w)。场景里的 p_b 先换成 q_b 再镜像，结果用目标骨骼的 r 换回 p；骨盆位移镜像时取 (−x, y, z)。
- **跨角色姿态换算、骨盆位移缩放与比例混合**（scene-pose-system 子项 5，修订 v14）：
  - **存储**：人形姿态资产（`data: 姿态资产`、`data: 内置姿态库`）每根收录骨骼存标准空间旋转 q_b，且**保留单位四元数 `[0, 0, 0, 1]`** 以明确区分「该骨骼被收录为 T 姿势」与「该姿态资产不涉及此骨骼」。
  - **腿长与骨盆位移缩放**：模型的标准静止腿长 `leg_length_m` 在**静止模型根空间**内计算（T 姿势校正之前或恢复静止之后；计入模型根以下各骨架节点变换，排除场景实例与父组的外部变换，确保场景缩放不重复计入）：令 `up = F·(0, 1, 0)`，要求 `hips`、`leftFoot`、`rightFoot` 均已映射（合法标准人形必备），取 `max(dot(hips − leftFoot, up), dot(hips − rightFoot, up))`；结果 `< 0.05 m` 或 `> 5.0 m` 或缺失任一脚骨时省略（不缩放）。把带 `hips.position` 和 `leg_length_m` 的人形姿态资产套用到目标人形模型时，位移乘以缩放因子 `clamp(target_leg_length_m / source_leg_length_m, 0.2, 5.0)`（任一侧缺腿长时取 `1`），镜像时再取 `(−x, y, z)`，结果钳位在每轴 ±100 m。
  - **套用与混合**：设目标角色当前显示旋转为归一化单位四元数 `q_start = r_target(b) · p_start(b)`，目标旋转为归一化单位四元数 `q_goal`（未镜像取资产 `q_b`，镜像取 `mirror(q_{mirrorBone(b)})`）。按混合比例 `t`：`t = 0` 直接保持原状；否则用副本计算最短弧差值 `delta = normalize(q_start⁻¹ · q_goal)`（取 `delta.w ≥ 0`；恰好 180° 即 `|delta.w| < 1e-7` 时取 `(x, y, z)` 首个非零分量为正以保证轴向确定），角 `< 1e-7 rad` 时 `delta^t = I`，否则沿差值旋转轴缩放角度得 `q_blend = normalize(q_start · delta^t)`（`t ∈ [0, 1]` 等价于最短弧球面线性插值；`t < 0` 或 `t > 1` 支持外推），再换回目标存储值 `p_blend = r_target(b)⁻¹ · q_blend`。骨盆位移按 `lerp(pos_start, pos_goal, t)` 线性混合并钳位在 ±100 m。目标模型未映射但属于标准 55 骨的骨骼，因 `r_target(b) = I` 照常换算并在求值链上向下传递。
- **骨架的几何条件**（Epic 修订 v7）：朝向和 T 姿势校正要用静止骨架的位置，服务端的骨架摘要不含位置，所以由浏览器在导入时判定，不满足时这份人形映射不成立（同必需骨骼违反）。令 s 为 `hips` 到 `head` 的距离：
  - s < 1e-4 m，或「左上臂减右上臂」去掉沿「上」的分量后长度 < 0.05·s：朝向无法确定。
  - 被校正的骨骼到下一根骨骼的距离 < 1e-3·s：方向无法确定。
  - 映射骨骼及其祖先的世界矩阵有非均匀缩放（三个轴的缩放比 > 1.01）时，人形映射照常成立，但导入对话框提示「骨骼带非均匀缩放，摆姿态时可能变形」。
  渲染端加载时重算朝向；仍然退化（只可能来自绕过浏览器检查的客户端）时，按非人形骨架处理并在属性栏提示。

### 理由

参照 VRM 的规范化骨骼：姿态只依赖标准骨骼名，与角色的局部轴、辅助骨、比例、静止姿势和导出朝向都无关。穿刺①（scene-pose-system 子项 3 `discovery/research/2026-11-09-retarget-spike.md`）在这五类差异下比较每根骨骼的完整旋转，与基准相差 0.000°；四个真实角色和两个内置素体的肢体方向误差 0.00°。只校正四肢和手，是因为脊柱、头、肩、脚的静止姿态本来就因角色而异，强行摆正会改变角色的体态。场景里的姿态相对模型静止姿势存储（修订 v12），是因为 T 姿势校正把每个角色的四肢摆到标准方向：如果按 q_b 存，没写的骨骼会跳到校正后的 T 姿势（内置素体差 1–2°，A 姿势角色差几十度），服务端也无从判断哪个值等于静止姿势。姿态资产与内置姿态则按 q_b 存储并保留单位四元数，从而同时满足跨 A/T 姿势精准复用与局部姿态（如纯手势、上半身）只改收录骨骼的要求。

### 适用边界

- 适用：带蒙皮、有标准人形映射的模型（导入的模型和内置模型）。
- 不适用：
  - 非人形骨架，按节点下标寻址，只在同一骨架（相同 `skeleton.fingerprint`）上复用；混合时直接在节点局部相对旋转空间做 `p_start · (p_start⁻¹ · p_goal)^t`，不支持镜像与腿长缩放。
  - 没有节点约束的辅助骨保持静止。这是已知局限：靠扭转骨分担形变的模型和没有扭转骨的模型（含内置素体），手绕前臂大角度转动时手腕会捏起。
  - 体型比例差异造成的肢体接触点偏差（手扶腰、脚踩地）不做自动 IK 校正，由摄影师用姿态模式 IK 微调。
- 实现：TS 一份（求值、换算、镜像、混合、腿长计算、映射识别与嵌入预检）。Go 只实现必需骨骼、层级嵌入与姿态载荷外形校验。两端的校验共用一份 JSON 测试向量。

## data: ADD 内置模型库

### 用途与存储角色
- **用途**（scene-pose-system 子项 3）：平台内置的模型，目前是两个素体（一男一女的人形角色）。所有账号都能放进场景，不能修改；以后的内置配件（发型等）也进这里。
- **存储**：
  - **清单**：`backend/internal/creativescene/models.json`，经 Go `embed` 读入；`make generate` 原样复制到 `frontend/src/creative-scene/builtinModels.gen.json`，`make generate-check` 比对漂移，前端不得手写另一份。
  - **文件**：GLB 放在现有对象存储的独立前缀 `scene-models/`，驱动、bucket 和本地根目录的规则与 `scene-textures/` 相同（本地驱动的根目录是 `SCENE_MODEL_LOCAL_ROOT`，缺省为 `AVATAR_LOCAL_ROOT` 的同级目录 `scene-models`）。
  - **贴图**：不在本条目里。素体的贴图是材质目录里不上架（`listed: false`）的内置贴图材质（`data: 内置贴图库`），条目的 `materials` 引用它们。
  - **缩略图**：编辑器离线渲染的 256 × 256 WebP，提交在 `backend/internal/creativescene/builtin_thumbnails/models/<id 中 @ 换成 _>.webp`，后端嵌入供助手读取，`make generate` 复制到前端打包。每个条目必须有缩略图。
- **角色**：清单是权威主数据；对象存储里的文件按清单导入。没有数据库表：内置模型不属于任何账号，ADR-001 的账号隔离不适用。读取接口要求登录（`api: 读取内置模型文件`）。

### 结构与身份
- 条目（`models[]` 的一项）：

| 字段 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `id` | string | 是 | `^[a-z0-9_]+@[1-9][0-9]*$`，内置模型自己的命名空间；发布后条目的文件、manifest、`rig`、`materials` 都不变，改动发布新版本 |
| `label` | string | 是 | 界面名称，中文，如「女素体」 |
| `category` | `"humanoid"` | 是 | 目前只有人形角色 |
| `mount` | `floor`/`wall`/`ceiling`/`free` | 是 | 同 `model.generator.mount` |
| `glb` | `{name, bytes}` | 是 | `name` 为 `<sha256>.glb`（小写十六进制，内容的 sha256）；`bytes` 为文件大小。GLB 在 `data: 模型内容` 的静态子集 + 蒙皮子集内 |
| `manifest` | object | 是 | 结构与算法同 `data: 模型内容` 的 manifest（含 `skeleton`），由导入命令从 GLB 算出后写进清单 |
| `rig` | object | 否 | 结构与校验同 `model.rig`；人形素体必有 `humanoid` |
| `materials` | `{<slot_id>: 槽位值}` | 是 | 放进场景时写进实例 `material_slots` 的值，结构同 `data: 场景文档` 的槽位值；键必须是 manifest 的槽位，`preset` 必须在材质目录里 |
| `source` | `{site, asset, author, license, url}` | 是 | 素体为 `{"quaternius", "Universal Base Characters", "Quaternius", "CC0", "https://quaternius.com/packs/universalbasecharacters.html"}`；只作记录和致谢 |

- 对象键：`scene-models/<sha256>.glb`，内容寻址。
- 示例：

```json
{"id": "body_female@1", "label": "女素体", "category": "humanoid", "mount": "floor",
 "glb": {"name": "7c41…e2.glb", "bytes": 1041208},
 "manifest": {"bounds": {"min": [-0.86, 0, -0.14], "max": [0.86, 1.68, 0.12]}, "triangles": 15060,
              "slots": [{"id": "body"}, {"id": "eyes"}, {"id": "brows"}], "parts": [], "anchors": [], "uv": true,
              "skeleton": {"joints": [{"node": 4, "parent": null, "name": "root"}, {"node": 5, "parent": 4, "name": "pelvis"}, …],
                           "fingerprint": "s1-2b9e…"}},
 "rig": {"humanoid": {"hips": 5, "spine": 6, "chest": 7, "upperChest": 8, …, "leftLittleDistal": 33}},
 "materials": {"body": {"preset": "ubc_female_body@1", "params": {}, "mapping": {"kind": "uv"}},
               "eyes": {"preset": "ubc_eyes@1", "params": {}, "mapping": {"kind": "uv"}},
               "brows": {"preset": "ubc_brows_female@1", "params": {}, "mapping": {"kind": "uv"}, "alpha_mode": "clip"}},
 "source": {"site": "quaternius", "asset": "Universal Base Characters", "author": "Quaternius", "license": "CC0",
            "url": "https://quaternius.com/packs/universalbasecharacters.html"}}
```

### 访问模式与保证
- **生成与导入**：
  - GLB 由仓库里的转换脚本从来源包生成，走与「导入模型」相同的换算（拆出贴图、材质换成槽位）。来源站没有直链，来源包需要手工下载。
  - `creativectl models import --dir <目录>` 逐个处理清单里的 GLB：对象已存在就跳过；否则从目录读 `<sha256>.glb`，核对大小和 sha256，用 worker 的 GLB 校验（静态子集 + 蒙皮子集）检查，重算 manifest，与清单比对（规则同 `commit_model` 的 manifest 比对），全部一致才写入（`PutImmutable`）。
  - 可以重复执行；输出一行 JSON（导入、跳过、失败数和原因），有失败时退出码非零。
  - `creativectl models check` 只检查对象是否存在，供生产预检。
- **目录加载**（服务启动时，不合法则启动失败；同时有单元测试）：
  - 条目外形正确。
  - `materials` 的键是 manifest 的槽位，预设都在材质目录里。
  - `rig` 按 `patterns: 标准人形骨骼` 校验，下标都在 `manifest.skeleton` 里。
  - 每个条目都有缩略图。
- **启动检查**：服务启动后在后台检查对象是否存在，缺失时记错误日志，不阻止启动。
- **放置**：场景物件写 `model: {builtin: "<id>"}`（`data: 场景文档`）。编辑器放入时把条目的 `materials` 写进实例的 `material_slots`；助手经 `edit_scene` 放入时，工具层在助手没写 `material_slots` 时补上。之后换材质只改实例。
- **展现**（修订 v8）：
  - 资产库页面和场景编辑器的资产面板在模型下提供「内置」来源，与「我的」切换浏览，不混排，做法同 `data: 内置贴图库` 的「展现」：来自前端的清单副本，按名称、品类本地过滤，不分页。资产库的查看浮窗显示 3D 预览、来源与授权；场景资产面板里拖入或双击放置。
  - 场景编辑器的「添加」菜单另有「素体」，作为快捷入口。
  - 内置模型不能评分、打标签、分组、收藏、进回收站，没有资产 ID 和修订。
  - 属性栏显示「素体」、来源与授权；不能改参数、代码，不能做面级材质分配。
- **助手**：
  - `search_assets` 的 `source: builtin` 接受 `kind: "model"`，按 `query` 匹配名称、品类和标签（如「女」「男」「人形」「素体」）。每项给 `builtin_id`、名称、品类、`mount`、包围盒尺寸和 `humanoid: true`。
  - `read_asset` 的 `builtin_id` 接受内置模型：返回要点、槽位、`materials` 和缩略图（图片附件）。
  - 不检查资产库授权（consent），不计入读取记录；未知的 `builtin_id` 返回工具错误并列出可用 ID。
  - 外部助手的同名工具按「与内置同名」随之获得。
- **与账号内容无关**：不进 `creative_document_content_refs`、`creative_content_revision_refs`，不登记 GC 持有方，不受媒体 GC 管理，不计账号配额。

### 生命周期与演进
- 新增条目：在清单里追加，同时提交缩略图，上线前跑一次导入。改动发布新版本，旧版本保留，已有场景不变。不删除已发布的条目。
- 对象存储里不再被任何条目引用的文件不自动清理。
- 首次定义（scene-pose-system 子项 3），无迁移。回滚：旧后端不认识 `model.builtin`，读取放了素体的场景会失败，只做前向修复，前后端同一版本上线。

## api: ADD 读取内置模型文件

### 用途与调用
- **用途**（scene-pose-system 子项 3）：编辑器取内置模型的 GLB，供视口、材质预览、最终渲染、离屏出图和缩略图使用。
- **消费者**：编辑器的模型加载（与按修订读模型 GLB 同一个缓存），包括为助手执行 `render_view` 和导出的页面。
- **调用**：`GET /api/v1/creative/scene-models/{file}`，也支持 `HEAD`。`file` 是 `data: 内置模型库` 里某个条目 `glb.name` 的值。
- **权限**：Bearer 认证，账号有创意空间读取权限（同读取场景）。不按账号区分内容，不走媒体票据。

### 请求
- 路径参数 `file`：必须匹配 `^[0-9a-f]{64}\.glb$`，并且出现在当前清单里。
- 可带 `If-None-Match`；不支持 `Range`。

### 成功响应
- 200：`Content-Type: model/gltf-binary`，`Content-Length`，`ETag: "<sha256>"`，`Cache-Control: private, max-age=31536000, immutable`，`X-Content-Type-Options: nosniff`。正文是文件原样字节。
- 304：`If-None-Match` 与 ETag 相同。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 401 / 403 | 公共约定 | 未登录或没有创意空间读取权限 | 公共约定 |
| 404 | `not_found` | `file` 格式不对，或不在当前清单里 | 不重试 |
| 503 | `creative_model_file_unavailable` | 文件在清单里，但对象存储里没有（未导入）或读取失败；服务端记错误日志 | 按「模型加载失败」处理：视口占位并提示，离屏出图失败；下次需要时再试 |

### 交互规则
- 只读，幂等。不适用：分页、异步、幂等键。

### 调用示例
```http
GET /api/v1/creative/scene-models/7c41…e2.glb
Authorization: Bearer <token>
```
503（没有导入）：
```json
{"error": {"code": "creative_model_file_unavailable", "message": "内置模型暂时无法读取", "details": {"file": "7c41…e2.glb"}}}
```

### 兼容与变更
首次定义，只新增路由和错误码 `creative_model_file_unavailable`，OpenAPI 加这一条后运行 `make generate`。

## glossary: ADD 姿态

- 定义：一个带骨骼的角色各骨骼相对静止姿势的旋转，人形角色另加骨盆位移。场景里，角色的基础姿态记在模型实例上，随分镜变化的部分记在骨骼通道上；以后存进库里就是姿态资产。
- 不是：形态键（网格顶点的形变）；不是角色的静止姿势（静止姿势是模型自带的，姿态是在它之上的变化）；不是物件的位置和朝向（那是 `transform`）。
- 边界场景：在分镜 2 里抬起左臂，是左上臂骨骼通道在这一帧的关键帧；没有分镜时转动头部，改的是基础姿态，所有帧都转；把整个角色挪到桌边，改的是物件的位置，不是姿态。
- 拼写：代码 `pose`；字段 `objects[].pose`、通道路径 `pose.<骨骼>.rotation`、`pose.hips.position`；界面「姿态」「姿态模式」。

## data: ADD 姿态资产

### 用途与存储角色
- **业务用途与边界**（scene-pose-system 子项 5，修订 v14）：资产库可以存放 `pose` 资产，即一组骨骼的姿态快照（标准人形骨骼的 `q_b` 旋转与可选骨盆位移，或非人形骨架的节点旋转）及一张白模缩略图，供摄影师在 3D 场景的「姿态架」跨角色、跨场景套用与按比例混合，也供助手检索与参考。姿态资产不存网格、材质或场景灯光，套用到场景后与资产本身解耦（改场景姿态不影响资产，改资产不影响已套用的场景）。
- **存储**：PostgreSQL，沿用创意空间内容与资产表（不新建表）：
  - 迁移 `0086_creative_pose_assets`：`creative_contents.kind` 与 `creative_assets.kind` 的 CHECK 均追加 `'pose'`。
  - 资产库现有的分组、标签、评分、收藏、重命名/改描述、搜索、回收站与彻底删除对 `pose` 一视同仁；按画面筛选（主色、画幅）和角色卡筛选（`character_ip`、`character_work`）不命中姿态资产。
  - 姿态内容属于受限内容类型（`creativecontent.restrictedKinds["pose"] = true`），通用内容写入与资产创建入口一律拒绝；仅允许经 `api: 姿态存入资产库` 和 `api: 姿态存新版本` 通过专用写入口 `creativecontent.WritePoseAndRetain` 写入。
  - 支持多版本演进（同 `data: 角色卡`）：首次存入创建 `creative_contents`（`kind = 'pose'`，`sequence = 1`）与资产行；后续在场景中「用当前姿态替换 / 加入选中骨骼 / 移除选中骨骼 / 重新生成缩略图」时在同一 `content_id` 上追加新修订（`sequence + 1`），资产行改指新修订并递增 `revision`。
- **对象标识**：内容 `ccnt_…`、内容修订 `ccrv_…`、资产 `ccas_…`；缩略图对象存于 `creative_content_objects`（`role = 'thumbnail'`，256 × 256 PNG，引用已校验的 `creative_blobs`）。
- **角色与所有权**：`creative_content_revisions.payload.pose` 是权威主数据，`creative_assets` 是资产库入口，`creative_asset_search` 是派生的全文检索投影（同事务更新）。写入所有权归 `creativescene` / `creativelibrary` 姿态资产命令；读取方为资产库列表/详情、场景编辑器姿态架、资产查看浮窗、内置与外部助手只读工具。

### 结构与身份
- 载荷位于 `creative_content_revisions.payload.pose`（`schema_version = 1`），整份 `payload.pose` 序列化后不超过 64 KiB：

| 路径 | 类型与表示 | 必须存在 | 缺失 / null / 默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `pose.rig_kind` | `"humanoid"` \| `"skeleton"` | 是 | 缺失或非枚举报 400 | 骨架种类：`humanoid` 为标准人形骨骼（跨人形角色复用）；`skeleton` 为非人形骨架（仅同指纹骨架复用） |
| `pose.bones` | `object`（键 → `BonePose`） | 是 | 缺失或空对象报 400 | 收录的骨骼集合，1…512 项。**与场景 `objects[].pose` 不同，姿态资产保留单位四元数 `[0,0,0,1]` 与零位移 `[0,0,0]`**，以显式标明「哪些骨骼属于此姿态（含归位到 T 姿势/原位）」，未出现的键在套用时保持目标角色原状 |
| `pose.bones.<key>.rotation` | `number[4]` 单位四元数 `[x, y, z, w]` | 条件（`skeleton` 必填；`humanoid` 至少与 `position` 二选一） | 省略时不改该骨旋转；不得为 null | 长度与 1 的差 ≤ 1e-3，写入时归一化并取 `w ≥ 0`（`w = 0` 取首个非零分量为正）保留 6 位小数。`humanoid` 键须为 55 根标准人形骨骼名且存标准空间相对 T 姿势旋转 **q_b**；`skeleton` 键须为 `node:<非负无前导零整数>`（0…999999）且存相对节点静止局部旋转 |
| `pose.bones.hips.position` | `number[3]` `[x, y, z]`（米） | 否（仅 `rig_kind = "humanoid"` 且键为 `hips` 允许） | 省略时不改骨盆位移；非 `hips` 或 `skeleton` 传入报 400 | 标准空间骨盆位移，每轴有限且在 ±100 m 以内，写入时保留 5 位小数；`[0,0,0]` 原样保留 |
| `pose.leg_length_m` | `number`（米） | 否（仅 `rig_kind = "humanoid"` 允许） | 省略时跨角色套用骨盆位移缩放因子取 1；`skeleton` 传入报 400 | 来源角色的静止腿长（见 `patterns: 标准人形骨骼`），范围 `0.05…5.0`，写入时保留 5 位小数 |
| `pose.skeleton_fingerprint` | `string` | 条件（`rig_kind = "skeleton"` 必传；`humanoid` 禁止） | 违反条件报 400 | 非人形骨架的结构指纹，匹配 `^s1-[0-9a-f]{16}$`（与 `data: 模型内容` 的 `manifest.skeleton.fingerprint` 一致，SHA-256 前 16 位十六进制）；仅允许套用到同指纹角色 |
| `pose.source` | `object` | 否 | 省略时不展示来源信息 | 展示用来源说明，不构成引用、不阻挡来源场景/模型删除，且**不参与修订判等**：`{document_id?, object_id?, revision?, frame?, model_revision_id?, builtin_model_id?, model_name?}`；字符串字段长度受限（ID ≤ 80 字节、`model_name` ≤ 120 码点、`frame` 0…100000） |

- 对象绑定：`creative_content_objects` 必有且仅有 1 行 `role = 'thumbnail'`（256 × 256 PNG 缩略图，服务端按 `creative_blobs` 已验证的 `mime = 'image/png'` 与 `width = 256, height = 256` 强制校验；存新版本未传新缩略图时复用当前版本的 `blob_id`）。不写 `creative_content_revision_refs`（姿态不持有外部图片修订）。

### 访问模式与保证
- **写与更新**：
  - 外层走公共 `creativeops.Executor`（账号写屏障、权限检查与幂等回执优先重放）；领域内事务锁序：
    - 新建（`api: 姿态存入资产库`）：库根 → 暂存缩略图 → 写内容、修订与缩略图对象绑定 → 建资产与归类 → 更新检索索引 → 消费暂存上传；单事务原子完成。新建不做内容查重（`reused = false`），允许摄影师先建两份相似姿态再分别迭代。
    - 更新（`api: 姿态存新版本`）：库根 → 锁资产行核对 `expected_revision` →（如有新缩略图）锁暂存上传 → 锁内容行追加修订 → 改指资产行并重算索引 → 消费暂存上传。当规范化后的核心字段（`rig_kind`、`skeleton_fingerprint`、`leg_length_m`、`bones`，**不含 `source`**）与当前版本相等且未传 `thumbnail_upload_id` 时，不写新版本，返回 `reused = true`；传入 `thumbnail_upload_id` 时即使姿态内容未变也写入新版本以支持重新生成缩略图。
- **读与筛选**：沿用 `GET /api/v1/creative/assets?kind=pose`（带 `include_facets=true` 返回 `facets.kinds.pose`）、`GET /api/v1/creative/assets/{id}`、`GET /api/v1/creative/content-revisions/{id}` 与 `POST /api/v1/creative/media-access-tickets`（`role = "thumbnail"`、`purpose = "display"`）。个人库检索沿用 `creative_asset_search` 既有字段（标题、描述、标签；不含 `pose.source.model_name` 或内部骨骼键名）；元数据修改（`POST /creative/assets/{id}/metadata`）允许改 `title`、`description`、`is_favorite`。
- **GC**：`creativemedia` 可回收种类清单 `unheldMediaRevision` 加入 `'pose'`，`creativecontent.hasObjects`（读取加载 blob）加入 `kind == "pose"`，且严格与 `WriteMediaAndRetain` 允许发布的媒体类型解耦（通用媒体发布入口拒绝 `pose`）。修订回收以 `creativereference.LiveOwnerCondition` 判定（资产改指后，仅当旧姿态修订无其他存活持有者如消息/读 pin 时才被标为 `deleted`）；被新修订复用的 `thumbnail` blob 只要仍被任何存活修订引用即不被回收；资产彻底删除且全部持有者消失后，已计额度的缩略图 blob 按 `creativemedia` 既定规则先置 `deleting` 并经历 24 小时宽限期（`gcBookedGrace`），宽限到期后由后续 GC 物理删除并释放额度。
- **画布隔离**：姿态资产不能放到 2D 画布（无 `core.pose` 节点类型；前端画布抽屉、批量「放入项目…」与后端 `creativecanvas` 画布命令 `kindMismatch` 均拒绝并提示「姿态只能用到 3D 场景里的带骨骼角色上」）。
- **助手可读**：
  - `search_assets(kind="pose")` 返回 `pose` 摘要：`{rig_kind, bone_count, has_hips_position, has_fingers, skeleton_fingerprint?, bones_preview}`（最多列前 12 根代表骨骼名，避免占满上下文预算）。
  - `read_asset(content_revision_id)` 返回完整 `pose` 载荷与 PNG 缩略图附件（`creativemedia.AgentImage` 增加 `pose` 分支读 `thumbnail`）：站内助手校验 `media_metadata`、模型 `imageCapable` 与 `image_preview` 外发同意（`withoutThumbnail` 在发送前失权时保留姿态正文仅省图）；外部 MCP 助手遵循 OAuth 连接鉴权与账号隔离（`externalReadAccess` 始终附图）。
- **隔离与不变量保证**：账号隔离（ADR-001）与 `kind` CHECK 由数据库及 repository 基座强制；四元数单位长度、规范化符号、键与 `rig_kind` 一致性、`skeleton_fingerprint` 条件约束、专用写入隔离和 256 × 256 PNG 缩略图校验由应用层强制。

### 生命周期与演进
- 迁移 `0086_creative_pose_assets.{up,down}.sql`：在 0082 的类型清单之上放宽 `creative_contents_kind_check`（保留 `scene`）与 `creative_assets_kind_check` 追加 `'pose'`；down 迁移若任一表内已有 `kind = 'pose'` 记录则拒绝回滚（前向修复），空表回滚保留 `material` 与 `character`。
- 首次定义，无存量数据迁移；前后端同一版本上线。

### 表达与样例自查
人形姿态载荷样例：
```json
{
  "pose": {
    "rig_kind": "humanoid",
    "leg_length_m": 0.89241,
    "bones": {
      "hips": {"rotation": [0, 0.087156, 0, 0.996195], "position": [0, -0.02, 0]},
      "spine": {"rotation": [0.034899, 0, 0, 0.999391]},
      "leftUpperArm": {"rotation": [0, 0, -0.573576, 0.819152]},
      "leftLowerArm": {"rotation": [0, 0.34202, 0, 0.939693]}
    },
    "source": {"document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10", "object_id": "sobj_V1StGXR8_Z5jdHi6B-myT", "frame": 12, "builtin_model_id": "body_female@1", "model_name": "女素体"}
  }
}
```
非人形姿态载荷样例：
```json
{
  "pose": {
    "rig_kind": "skeleton",
    "skeleton_fingerprint": "s1-4f3c2b1a09876543",
    "bones": {
      "node:3": {"rotation": [0, 0, 0.382683, 0.92388]},
      "node:4": {"rotation": [0, 0, 0, 1]}
    },
    "source": {"model_name": "RobotExpressive"}
  }
}
```
关键访问语义：`GET /api/v1/creative/assets?kind=pose&group_id=<gid>&q=回眸&include_facets=true` 返回当前账号未进回收站的匹配姿态资产及 `facets.kinds.pose`；`POST /api/v1/creative/media-access-tickets`（`role: "thumbnail", purpose: "display"`）签发缩略图短期访问票据；`POST /api/v1/creative/assets/{id}/pose-revisions` 携带 `expected_revision` 原子追加新修订并刷新索引。

## data: ADD 内置姿态库

### 用途与存储角色
- **业务用途与边界**（scene-pose-system 子项 5，修订 v14）：平台内置的标准人形姿态目录，所有账号只读可用，用于开箱即用的基础动作套用与跨角色换算验证，也作为助手摆姿态（子项 6）的免授权内置参考。owner 后续可随时在姿态模式中制作并追加/发版新条目。
- **存储**（不建数据库表、不进对象存储、无单独下载接口）：
  - **清单**：`backend/internal/creativescene/poses.json`，经 Go `//go:embed poses.json` 嵌入服务端二进制；`make generate` 原样复制到 `frontend/src/creative-scene/builtinPoses.gen.json`，`make generate-check` 比对零漂移，前端不得手写副本。单条姿态 JSON 仅约 1–3 KiB，随清单发布无对象存储同步依赖与 503 风险。
  - **缩略图**：离线白模渲染的 256 × 256 WebP，提交在 `backend/internal/creativescene/builtin_thumbnails/poses/<id 中 @ 换成 _>.webp`，后端嵌入二进制供助手 `read_asset(builtin_id)` 读取，`make generate` 随内置缩略图目录一并复制到 `frontend/src/creative-canvas/assets/builtin/poses/` 打包。
- **角色与所有权**：`poses.json` 是权威主数据，随代码库版本发布；不属于任何账号，ADR-001 账号隔离不适用，仅受登录态与创意空间读权限约束。

### 结构与身份
清单顶层为 `{"categories": [{id, label}], "poses": [...]}`。单条 `poses[]` 结构：

| 字段 | 类型与表示 | 必须存在 | 缺失 / null / 默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `id` | `string` | 是 | 缺失报错 | `^[a-z0-9_]+@[1-9][0-9]*$`，内置姿态独立命名空间（不与内置材质/内置模型重名）；已发布条目内容不变，改动发新版本 |
| `label` | `string` | 是 | 缺失报错 | 中文界面名称（1…80 码点），如「自然站姿」「回眸」 |
| `category` | `"stand"` \| `"sit"` \| `"action"` \| `"hand"` \| `"portrait"` | 是 | 缺失或不在清单 `categories` 报错 | 品类 ID，用于姿态架与资产库「内置」分组筛选 |
| `tags` | `string[]` | 否 | 缺省 `[]` | 搜索关键词（中文/英文，≤ 16 项，每项 ≤ 32 码点） |
| `rig_kind` | `"humanoid"` | 是 | 非 `"humanoid"` 报错 | 内置姿态只收录标准人形姿态，确保全平台所有人形角色通用 |
| `leg_length_m` | `number` | 否 | 缺省无缩放（1.0） | 基准腿长（米，`0.05…5.0`，默认对应内置素体），供 `hips.position` 跨体型缩放 |
| `bones` | `object` | 是 | 空对象报错 | 与 `data: 姿态资产` 的 `humanoid` `bones` 完全同构并复用同一校验规则（标准骨骼名、单位四元数 `q_b`、可选 `hips.position`、保留单位值） |
| `source` | `{author, license, note?}` | 是 | 缺失报错 | 制作者与许可记录（如 `{"author": "Platform", "license": "CC0"}`），仅作展示与致谢 |

### 访问模式与保证
- **启动校验（`mustLoadBuiltinPoses`）**：服务启动与单元测试时严格校验清单（允许 `poses` 为空数组，非空时每条均须通过）：`id` 唯一、品类合法、`bones` 经统一姿态校验通过、缩略图与条目一一对应（不得缺图，也不得有多余孤立缩略图）。不合法时启动即 panic。
- **展现**：
  - 资产库页面 `kind = pose` 与场景编辑器底部「姿态架」提供「我的 / 内置」来源切换，互不混排（与 `data: 内置模型库`、`data: 内置贴图库` 一致）。
  - 「内置」项直接读前端 `builtinPoses.gen.json` 副本，本地按名称、品类、标签即时过滤，不分页；只读，不能评分、打标签、分组、收藏、替换更新或进回收站。
- **助手**：
  - `search_assets(source="builtin", kind="pose")`（以及省略 `kind` 时紧随材质与模型之后）按 `query` 匹配 `label`、`category`、品类中文名与 `tags`，一次返回全部匹配项（`has_more = false`），每项含 `builtin_id`、`kind: "pose"`、`label`、`category`、`tags`、`bone_count`、`has_hips_position`、`has_fingers`。
  - `read_asset(builtin_id)` 支持内置姿态 ID，返回完整姿态条目与 WebP 缩略图附件（前缀 `builtin-pose:`，不进媒体库也不计入资产库读取记录）；无需资产库授权（consent）。外部 MCP 同名只读工具随之支持。
- **与账号内容无关**：不进数据库表、不进引用表、不进 GC、不计账号配额。

### 生命周期与演进
- 新增条目：在姿态模式摆好动作并导出 JSON 追加至 `poses.json`，运行离线白模缩略图脚本 `frontend/scripts/render-pose-thumbnails.mjs` 生成对应 `.webp`，跑单测与 `make generate` 一并提交。
- 不修改或删除已发布条目 ID；调整动作发布 `@2` 新版本。
- 首次定义，无迁移；旧后端不认识 `poses.json` 不影响旧数据读取。

### 表达与样例自查
```json
{
  "id": "natural_stand@1",
  "label": "自然站姿",
  "category": "stand",
  "tags": ["站姿", "基础", "全身"],
  "rig_kind": "humanoid",
  "leg_length_m": 0.89241,
  "bones": {
    "leftUpperArm": {"rotation": [0, 0, -0.642788, 0.766044]},
    "rightUpperArm": {"rotation": [0, 0, 0.642788, 0.766044]}
  },
  "source": {"author": "Platform", "license": "CC0", "note": "基于内置女素体基准制作"}
}
```

## api: ADD 姿态存入资产库

### 用途与调用
- **用途**（scene-pose-system 子项 5，修订 v14）：把摄影师在 3D 场景编辑器中摆好的角色姿态（全部骨骼或选中的局部骨骼）连同白模缩略图存为新的个人姿态资产。
- **消费者**：3D 场景编辑器「存为姿态…」对话框（姿态模式 / 骨骼姿态面板 / 姿态架工具条 / 姿态菜单）。
- **调用**：`POST /api/v1/creative/assets/poses`，`Content-Type: application/json`，`Idempotency-Key` 必填，外层沿用公共约定 `{operation_id, client_created_at, payload}`（`Idempotency-Key == operation_id`）。
- **权限**：网页登录态（Bearer 认证），账号须具备创意空间写入权限（`manual_write`）；仅写入当前账号资产库，缩略图暂存上传须归属当前账号。

### 请求
| 字段路径 | 位置 | 类型 / 格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `Idempotency-Key` | header | uuid | 是 | 否 | 缺失报 400 | 等于 `operation_id` |
| `operation_id` | body | uuid | 是 | 否 | 缺失报 400 | 公共约定 |
| `client_created_at` | body | date-time | 是 | 否 | 缺失报 400 | 公共约定 |
| `payload.pose` | body | `CreativePosePayload` | 是 | 否 | 缺失报 400 | 完整姿态载荷，结构与规范化约束见 `data: 姿态资产`「结构与身份」 |
| `payload.thumbnail_upload_id` | body | string | 是 | 否 | 缺失报 400 | 暂存上传 ID（声明类型 `image`、已就绪、MIME 须为 `image/png` 且已验证像素尺寸为 `256 × 256`），成功后消费 |
| `payload.target` | body | `CreativeUploadAssetTarget` | 是 | 否 | 缺失报 400 | 沿用现有结构：`title` 必填（1…200 码点）、`description`（≤ 1000 码点）、`group_ids`、`tag_ids`、`new_tags`、`is_favorite` 可选 |

### 成功响应
- `201 Created`，响应体复用 `CreativeAssetCreateResult`（服务端响应包装显式序列化 `"reused": false`，不省略）：

| 字段路径 | 类型 / 格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `asset_id` | string | 必返 | 否 | 新建姿态资产 ID `ccas_…` |
| `revision` | `CreativeRevision` | 必返 | 否 | 资产行修订，新建为 `"1"` |
| `content_revision_id` | string | 必返 | 否 | 姿态内容第 1 个版本 `ccrv_…` |
| `library_revision` | `CreativeRevision` | 必返 | 否 | 递增后的资产库修订 |
| `tag_mapping` | object | 必返 | 否 | `new_tags` 客户端键到标签 ID 的映射 |
| `reused` | boolean | 必返 | 否 | 恒为 `false`（姿态新建不合并去重，JSON 中必显式返回） |
| `title` / `description` | string | 必返 | 否 | 资产标题与描述 |
| `tags_created` / `tags_reused` | array | 传入 `new_tags` 时 | 否 | 同现有语义 |

### 失败响应
错误体为公共 `ErrorEnvelope`。

| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理 / 是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | `pose` 字段缺失、空 `bones`、超 512 骨、非单位四元数、非法键、`skeleton` 缺指纹（`^s1-[0-9a-f]{16}$`）或传 `leg_length_m`/`hips.position`、`target` 非法、或缩略图不是 `256 × 256` PNG；`details.field` 指出出错路径 | 修正后重试，不可原样重试 |
| 403 | `forbidden` | 账号无创意空间写入权限 | 不可重试 |
| 404 | `not_found` | `target` 引用的分组或标签不存在或不属于当前账号 | 重读资产库目录后重试 |
| 409 | `creative_upload_unavailable` | `thumbnail_upload_id` 不存在、属他人、未就绪、已过期或已消费 | 重新渲染并暂存上传新缩略图，更换新 `operation_id` 重试 |
| 409 | `idempotency_conflict` | 同一 `operation_id` 用于不同请求载荷或不同 `client_created_at` | 更换新 `operation_id` |

### 交互规则
- **写操作与原子性**：外层走公共 `creativeops.Executor`（回执查询优先于暂存消费与业务校验）；单事务内校验、建姿态内容与第 1 修订、绑定缩略图 blob、建资产行、写分组标签、更新搜索索引并消费暂存上传；任一步失败全部回滚且缩略图不被消费。不锁、不改任何场景文档。
- **幂等**：沿用公共约定。断网、超时或结果未知时，客户端必须重放**原 `operation_id`、原 `client_created_at` 与原 `thumbnail_upload_id`**（即使原上传已在上次提交中被消费，服务端仍先命中回执重放首次 `201`，避免重复建资产）；仅当明确收到 `409 creative_upload_unavailable` 时才重新上传缩略图并换新 `operation_id`。
- **不适用**：分页、并发更新冲突（新建无版本条件）、异步任务。

### 调用示例
```http
POST /api/v1/creative/assets/poses
Authorization: Bearer <token>
Idempotency-Key: 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d
Content-Type: application/json
```
```json
{
  "operation_id": "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  "client_created_at": "2026-11-27T01:00:00Z",
  "payload": {
    "pose": {
      "rig_kind": "humanoid",
      "leg_length_m": 0.89241,
      "bones": {
        "leftUpperArm": {"rotation": [0, 0, -0.573576, 0.819152]},
        "leftLowerArm": {"rotation": [0, 0.34202, 0, 0.939693]}
      },
      "source": {"document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10", "object_id": "sobj_V1StGXR8_Z5jdHi6B-myT", "frame": 0, "builtin_model_id": "body_female@1", "model_name": "女素体"}
    },
    "thumbnail_upload_id": "ccup_6f7a8b9c-0d1e-4f2a-9b3c-5d6e7f8091a2",
    "target": {"title": "左手轻抬", "description": "局部手臂动作", "group_ids": ["ccag_2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f"]}
  }
}
```
201：
```json
{
  "asset_id": "ccas_9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "revision": "1",
  "content_revision_id": "ccrv_4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a",
  "library_revision": "218",
  "tag_mapping": {},
  "reused": false,
  "title": "左手轻抬",
  "description": "局部手臂动作"
}
```
400（`bones` 为空）：
```json
{
  "error": {"code": "validation_failed", "message": "pose.bones 至少包含一根骨骼", "details": {"field": "pose.bones"}}
}
```

### 兼容与变更
首次定义。同步将 `pose` 加入资产相关 OpenAPI 枚举（`CreativeContentRevisionKind`、`CreativeLibraryAssetKind`、`ListCreativeAssetsParamsKind`、`CreativeAssetFacets.kinds`、`CreativeContentPayload.pose`）；旧前端遇未知 kind 按既有兜底处理，前后端同一版本上线。套用姿态不新增接口：编辑器按 `patterns: 标准人形骨骼` 换算后经既有场景命令或本地草稿写入。

## api: ADD 姿态存新版本

### 用途与调用
- **用途**（scene-pose-system 子项 5，修订 v14）：修改已有个人姿态资产的内容或缩略图（对应 Blender 姿态库的「用当前姿态替换」「加入选中骨骼」「移除选中骨骼」「重新生成缩略图」），在同一 `content_id` 上追加新修订并将资产行指向新版本。
- **消费者**：3D 场景编辑器姿态架卡片右键菜单与资产详情操作。
- **调用**：`POST /api/v1/creative/assets/{id}/pose-revisions`，`Content-Type: application/json`，`Idempotency-Key` 必填，外层沿用公共约定 `{operation_id, client_created_at, payload}`。
- **权限**：网页登录态（Bearer 认证），账号须具备创意空间写入权限，且路径中的资产属于当前账号。

### 请求
| 字段路径 | 位置 | 类型 / 格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `id` | path | string | 是 | 否 | — | 姿态资产 ID `ccas_…` |
| `Idempotency-Key` | header | uuid | 是 | 否 | 缺失报 400 | 等于 `operation_id` |
| `operation_id` | body | uuid | 是 | 否 | 缺失报 400 | 公共约定 |
| `client_created_at` | body | date-time | 是 | 否 | 缺失报 400 | 公共约定 |
| `payload.expected_revision` | body | `CreativeRevision` | 是 | 否 | 缺失报 400 | 资产行当前 `revision`，乐观并发校验 |
| `payload.pose` | body | `CreativePosePayload` | 是 | 否 | 缺失报 400 | **完整**新姿态载荷（非补丁）；约束同 `api: 姿态存入资产库` |
| `payload.thumbnail_upload_id` | body | string | 否 | 否 | 省略时复用当前版本的缩略图 blob | 可选的新 `256 × 256` PNG 缩略图暂存上传 ID；提供时校验 PNG 与尺寸、绑定新缩略图并消费上传（即便 `pose` 核心字段相同也写新版本，用于重新生成缩略图） |

### 成功响应
- `200 OK`，响应体复用 `CreativeAssetCreateResult`（JSON 必显式返回 `reused`）：
  - 写入新版本（HTTP `200`）：`reused = false`，`revision` 递增 1，`content_revision_id` 为新修订，`library_revision` 递增 1，`tag_mapping = {}`。
  - 规范化后的 `pose` 核心字段（`rig_kind`、`skeleton_fingerprint`、`leg_length_m`、`bones`，不含 `source`）与当前版本相等且未传 `thumbnail_upload_id`（HTTP `200`）：不写新修订，返回当前 `revision` / `content_revision_id` / `library_revision`，`reused = true`。

### 失败响应
错误体为公共 `ErrorEnvelope`。

| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理 / 是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | 资产不是 `pose` 类型；`pose` 载荷不合法；`thumbnail_upload_id` 不是 `256 × 256` PNG 图片 | 修正后重试 |
| 403 | `forbidden` | 无创意空间写入权限 | 不可重试 |
| 404 | `not_found` | 资产不存在或不属于当前账号 | 重读姿态列表 |
| 409 | `creative_revision_conflict` | `expected_revision` 与资产行当前修订不符 | 重读该姿态资产后确认是否覆盖 |
| 409 | `creative_asset_trashed` | 资产已在回收站 | 先从回收站恢复 |
| 409 | `creative_upload_unavailable` | 传入的 `thumbnail_upload_id` 不可用或已过期 | 重新渲染上传缩略图并更换新 `operation_id` 后重试 |
| 409 | `idempotency_conflict` | 同一 `operation_id` 用于不同路径资产 ID、不同载荷或不同 `client_created_at` | 更换新 `operation_id` |

### 交互规则
- **写操作与原子性**：HTTP 封装把路径 `id` 注入载荷 `asset_id` 纳入 `creativeops.Executor` 请求哈希（防止同一 `operation_id` 跨资产重放）；单事务内锁库根与资产行，校验 `expected_revision`，追加新内容修订，绑定新缩略图或复用旧修订的 `thumbnail` blob，更新资产行 `content_revision_id` / `revision` 与检索索引，并（如提供）消费新缩略图上传。
- **并发与解耦**：以资产行 `revision` 做乐观并发控制（改分组/标签/元数据亦推进 `revision`，防止并发覆盖）；已套用过该姿态的场景实例保持解耦不受影响。
- **幂等**：沿用公共约定，结果未知时重放原封套/原时间/原上传 ID；**不适用**：分页、异步。

### 调用示例
```http
POST /api/v1/creative/assets/ccas_9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d/pose-revisions
Authorization: Bearer <token>
Idempotency-Key: 2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e
Content-Type: application/json
```
```json
{
  "operation_id": "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
  "client_created_at": "2026-11-27T01:15:00Z",
  "payload": {
    "expected_revision": "1",
    "pose": {
      "rig_kind": "humanoid",
      "leg_length_m": 0.89241,
      "bones": {
        "leftUpperArm": {"rotation": [0, 0, -0.573576, 0.819152]},
        "leftLowerArm": {"rotation": [0, 0.34202, 0, 0.939693]},
        "leftHand": {"rotation": [0, 0, 0.173648, 0.984808]}
      }
    }
  }
}
```
200：
```json
{
  "asset_id": "ccas_9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "revision": "2",
  "content_revision_id": "ccrv_7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
  "library_revision": "219",
  "tag_mapping": {},
  "reused": false,
  "title": "左手轻抬",
  "description": "局部手臂动作"
}
```
409（另一个窗口已修改该姿态资产）：
```json
{
  "error": {"code": "creative_revision_conflict", "message": "内容已被其他窗口修改，本机这次修改未保存"}
}
```

### 兼容与变更
首次定义，无已有消费者迁移。

## patterns: ADD 人形关节语义与手势映射

### 规则

本模式建立在 `patterns: 标准人形骨骼` 的标准空间（右手系：`+Y` 向上、角色面朝 `+Z`、角色左手边为 `+X`；T 姿势下左臂沿 `+X`、右臂沿 `−X`、手背朝 `+Y`、双腿沿 `−Y`）之上，规定助手摆姿工具把解剖学语义角度与高层手势确定性映射为标准空间旋转 `q_b` 的公式、0° 基准与生理活动范围（ROM）。令 `s = +1` 表示左侧（`left*`）、`s = −1` 表示右侧（`right*`），`R_a(θ)` 表示右手定则绕标准轴 `a` 旋转 `θ` 度。

- **左右对称与零歧义约定**：所有语义角度均采用人体解剖学的直观正方向；除 `leftEye` / `rightEye` 的 `yaw` 采用共同视向（正值均朝角色左侧看，便于同时注视同一方向，作为显式镜像例外）外，其余左右肢体同名参数均按 `s` 自动注入镜像符号，使同一组参数在左右肢体上精确满足 `patterns: 标准人形骨骼` 的镜像关系 `(x, y, z, w) ↔ (x, −y, −z, w)`。
- **核心骨骼语义轴、组合顺序与生理活动范围（ROM）**：共 **25 根非手指标准骨骼**（躯干/头面 9 根、双臂 8 根、双腿 8 根）。未给出的轴取 `0°`（上臂 `set` 模式取垂臂 0° 基准）；超出 ROM 范围时钳位至边界值并在诊断列表 `clamped[]` 中回报，不直接拒绝整次调用。

| 骨骼 | 语义字段（单位：度） | 正方向含义 | 标准空间 `q_b` 组合公式 | 生理活动范围（ROM） |
|---|---|---|---|---|
| `hips` | `pitch`, `yaw`, `roll` | 前倾 / 左转 / 右倾 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-45, 90]`, `yaw [-180, 180]`, `roll [-45, 45]` |
| `spine` | `pitch`, `yaw`, `roll` | 前弯腰 / 左扭腰 / 右侧屈 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-30, 60]`, `yaw [-45, 45]`, `roll [-30, 30]` |
| `chest` | `pitch`, `yaw`, `roll` | 胸椎前倾 / 左转 / 右倾 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-25, 45]`, `yaw [-40, 40]`, `roll [-25, 25]` |
| `upperChest` | `pitch`, `yaw`, `roll` | 上胸前倾 / 左转 / 右倾 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-20, 35]`, `yaw [-30, 30]`, `roll [-20, 20]` |
| `neck` | `pitch`, `yaw`, `roll` | 低头 / 左转 / 右歪 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-35, 40]`, `yaw [-45, 45]`, `roll [-30, 30]` |
| `head` | `pitch`, `yaw`, `roll` | 低头 / 左转 / 右歪 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-40, 45]`, `yaw [-55, 55]`, `roll [-35, 35]` |
| `leftEye` / `rightEye` | `pitch`, `yaw` | 下看 / 共同向角色左侧看（镜像例外） | `R_y(yaw) · R_x(pitch)` | `pitch [-25, 25]`, `yaw [-35, 35]` |
| `jaw` | `open` | 张嘴（向下打开） | `R_x(open)` | `open [0, 35]` |
| `leftShoulder` / `rightShoulder` | `shrug`, `protract` | 耸肩(+)沉肩(−) / 含胸前收(+)扩胸后展(−) | `R_y(−s·protract) · R_z(s·shrug)` | `shrug [-15, 30]`, `protract [-20, 25]` |
| `leftUpperArm` / `rightUpperArm` | `raise`, `abduct`, `twist` | **自然垂臂 0° 基准**：前抬(+)后伸(−) / 向外侧抬(+)跨胸内收(−) / 外旋(+)内旋(−) | `R_x(−raise) · R_z(s·abduct) · R_y(s·twist) · R_z(−s·90°)` | `raise [-50, 170]`, `abduct [-35, 170]`, `twist [-85, 95]` |
| `leftLowerArm` / `rightLowerArm` | `bend`, `twist` | 屈肘(+)（0° 伸直，禁反折） / 前臂旋前(+)旋后(−) | `R_y(−s·bend) · R_x(twist)` | `bend [0, 145]`, `twist [-85, 85]` |
| `leftHand` / `rightHand` | `flex`, `deviate`, `roll` | 掌屈(+)背伸(−) / 尺偏(+)桡偏(−) / 手腕微滚转（防捏起保护） | `R_y(s·deviate) · R_z(−s·flex) · R_x(roll)` | `flex [-70, 75]`, `deviate [-20, 35]`, `roll [-20, 20]` |
| `leftUpperLeg` / `rightUpperLeg` | `raise`, `abduct`, `twist` | 前抬腿(+)后伸(−) / 外展(+)内收(−) / 外旋(+)内旋(−) | `R_x(−raise) · R_z(s·abduct) · R_y(s·twist)` | `raise [-35, 125]`, `abduct [-30, 75]`, `twist [-45, 55]` |
| `leftLowerLeg` / `rightLowerLeg` | `bend` | 屈膝(+)（0° 伸直，禁反折） | `R_x(bend)` | `bend [0, 145]` |
| `leftFoot` / `rightFoot` | `pitch`, `yaw`, `roll` | 踮脚(+)勾脚(−) / 脚尖外展(+)内扣(−) / 脚踝外翻(+)内翻(−)（足底朝身体外侧为正） | `R_y(s·yaw) · R_x(pitch) · R_z(s·roll)` | `pitch [-35, 55]`, `yaw [-25, 35]`, `roll [-25, 25]` |
| `leftToes` / `rightToes` | `pitch` | 脚趾下压(+)上翘(−) | `R_x(pitch)` | `pitch [-45, 35]` |

- **自然垂臂 0° 基准校验与奇异位形说明**：令上臂基准偏置 `B = R_z(−s·90°)`。`set` 模式下代入 `raise = 0, abduct = 90, twist = 0` 时 `q_b = [0, 0, 0, 1]`（精确还原 T 姿势）；代入 `raise = 0, abduct = 0, twist = 0` 时双臂沿 `−Y` 垂直自然下垂、掌心贴向大腿内侧、拇指朝 `+Z`。当 `abduct = 90°`（侧平举奇异位形）时，改变 `raise` 会绕水平臂长轴滚转而不改变肘方向；需要水平前摆时应改用 `raise = 90, abduct = 0` 或在当前姿态上用 `add` 叠加。
- **增量模式（`joint_mode = "add"`）**：
  - 零增量（传入轴全为 `0°`）必须**精确恒等返回**阶段 1 的 `q_base`，绝不对任意姿态库底姿做强行欧拉反解与覆写（例如 `hand_on_hip@1` 的右前臂含非语义 Z 轴分量，加零后保持原样）。
  - 输入增量首先按对应骨骼的 ROM 区间限幅并记入 `clamped[]`（不依赖对任意 `q_base` 的有损反解；单轴铰链骨 `LowerArm.bend`、`LowerLeg.bend`、`jaw.open` 在组合后额外核验不反折、不超上限）。
  - 组合公式：非上臂骨骼按 `q_b = normalize(q_base · q_delta)`；**上臂**将增量共轭回垂臂基准系，即令 `B = R_z(−s·90°)`、`Δ = R_x(−raise) · R_z(s·abduct) · R_y(s·twist)`，按 **`q_b = normalize(q_base · B⁻¹ · Δ · B)`** 叠加。该式在垂臂底姿 `q_base = B` 下精确退化为 `Δ · B`（与 `set` 完全一致）、在 T 姿势 `q_base = I` 下 `add {raise: 30}` 正确使手臂向 `+Z` 前摆 30°、在零增量时恒等返回 `q_base`，且左右精确保持 `(x, −y, −z, w)` 镜像同态。
- **手腕防捏起保护**：因无扭转骨模型（含内置素体）手腕绕前臂轴滚转超过 90° 会出现明显捏起（见 `patterns: 标准人形骨骼` 已知局限），手掌朝向的旋前/旋后由前臂 `LowerArm.twist`（`[-85°, 85°]`）承担，`Hand.roll` 硬限制在 `[-20°, 20°]`。
- **高层手指手势映射**（覆盖 30 根标准手指骨，每侧 15 根）：
  - **单侧确定性映射公式**（以左侧 `s = +1` 为基准定义，右侧 `s = −1` 由公式同态自动满足 `(x, −y, −z, w)` 镜像；所有弯曲度 `curl ∈ [0, 1]`、指缝张开 `spread ∈ [-1, 1]`）：
    - **四长指（`index` / `middle` / `ring` / `little`）**：满曲角（`curl = 1.0`，按内置 `fist_right@1` 校准，单位度 `[Proximal, Intermediate, Distal]`）与 `Proximal` 满张角（`spread = +1.0` 时绕标准 `+Y` 轴转角，正 `spread` 令食指向 `+Z`、无名/小指向 `−Z` 扇形张开）：
      - `index`：满曲 `[78, 98, 59]`、张开 `−12° · s · spread`；
      - `middle`：满曲 `[84, 103, 63]`、张开 `0°`；
      - `ring`：满曲 `[88, 104, 65]`、张开 `+8° · s · spread`；
      - `little`：满曲 `[93, 101, 68]`、张开 `+16° · s · spread`；
      - 旋转公式：`Proximal = R_y(s · spread_deg) · R_z(−s · curl_prox_deg)`、`Intermediate = R_z(−s · curl_inter_deg)`、`Distal = R_z(−s · curl_dist_deg)`。
    - **拇指（`thumb`，按内置 `fist_right@1` 三节校准）**：
      - `Metacarpal = R_y(s · clamp(37° · curl − 18° · spread, −25°, 45°)) · R_x(56° · curl)`；
      - `Proximal = R_z(−s · 16° · curl) · R_x(64° · curl)`；
      - `Distal = R_x(56° · curl)`。
  - **6 种预设的单侧 `(curl, spread)` 确定性数值表**（`strength ∈ [0, 1]` 缺省 `1`，将各指 `(curl, spread)` 从 `(0, 0)` 伸直态线性插值至预设值）：
    - `relax`：`thumb (0.20, 0.10)`、`index (0.22, 0.15)`、`middle (0.28, 0.00)`、`ring (0.34, 0.15)`、`little (0.40, 0.20)`；
    - `open`：`thumb (0.00, 0.60)`、`index (0.00, 0.50)`、`middle (0.00, 0.00)`、`ring (0.00, 0.50)`、`little (0.00, 0.50)`；
    - `fist`：`thumb (0.75, 0.00)`、`index (0.95, 0.00)`、`middle (0.95, 0.00)`、`ring (0.95, 0.00)`、`little (0.95, 0.00)`（精确吻合仓库内置 `fist_right@1`）；
    - `grip`：`thumb (0.55, 0.15)`、`index (0.72, 0.05)`、`middle (0.74, 0.00)`、`ring (0.76, 0.05)`、`little (0.78, 0.05)`；
    - `point`：`thumb (0.65, −0.10)`、`index (0.00, 0.00)`、`middle (0.90, 0.00)`、`ring (0.90, 0.00)`、`little (0.90, 0.00)`；
    - `pinch`：`thumb (0.52, −0.15)`、`index (0.58, −0.20)`、`middle (0.25, 0.10)`、`ring (0.30, 0.15)`、`little (0.35, 0.20)`。
  - **逐指覆盖与无预设边界**：同时传 `preset` 与 `fingers` 时，对应手指以 `fingers.<finger>` 的显式 `{curl?, spread?}` 覆盖预设插值结果（未给的字段沿用预设值）；**省略 `preset` 仅传 `fingers` 时，只修改 `fingers` 中显式点名的手指，未点名的其余手指保持阶段 1 底姿不动**（单指仅传 `curl` 或 `spread` 时另一字段取 `0`）。目标模型缺失对应手指骨骼时静默忽略该骨（与 `patterns: 标准人形骨骼` 一致）。
- **头部朝向（`head_look_at`）**：
  - 在阶段 2 完成后的隔离骨架 FK 状态上（经 `rig/pose.ts:pose()` 完整求值），取颈/头父链（优先最近映射的 `upperChest` → `chest` → `spine` → `hips`）的当前世界变换，将目标世界点 `T_world` 与 `head` 世界位置之差转换到**颈与头归零旋转时对应的头部标准空间**，以该参考系 `+Z` 为 `0°` 前向计算目标绝对 `yaw`（`atan2(x, z)`）与 `pitch`（`−atan2(y, hypot(x, z))`），**覆盖**写入 `neck` 与 `head`（不叠加阶段 2 旧转头角）。
  - 分配规则：`neck` 分担 `35%`、`head` 分担 `65%`；若 `neck` 触达 ROM 上限，未吸收余量顺延给 `head` 并在 `head` ROM 上限处钳位；若模型缺 `neck` 则全部分配给 `head`。
  - 退化边界：目标与 `head` 距离 `< 1e-4 m` 时不改动颈/头并报 `yaw_error_deg = 0, pitch_error_deg = 0, clamped = false, reached = false`（或在 `head_look_at_result` 标明未对准）；目标在正后方（`z < 0, |x| < 1e-6`）按 `+180°`（向左转）确定打破平局；目标在正上方或正下方（`hypot(x, z) < 1e-6`）令 `yaw = 0` 仅分配 `pitch`。最终 `yaw_error_deg` / `pitch_error_deg` 必须由写入颈头后再次 FK 求值的实际头部世界前向重测。
- **四肢两段式 IK 与 `pole_hint`**：
  - 复用 `pose/ik.ts:solveTwoBone`（`leftHand`/`rightHand` 驱动 `UpperArm`+`LowerArm`，**末端落点是腕关节**；`leftFoot`/`rightFoot` 驱动 `UpperLeg`+`LowerLeg`，末端落点是踝关节）。扶剑/握物需对准掌心握点时，通过 `offset_m` 叠加腕点到握点偏移。
  - `solveTwoBone` 保留现有交互路径的起始平面传输，新增可选目标弯折方向参数 `poleDir`：
    - 传入 `pole_hint`（方向枚举 `out`/`in`/`back`/`forward`/`up`/`down` 在角色标准空间解释并经 `prepared.facing` 转入根空间，或世界向量 `[x,y,z]` 经角色世界矩阵逆线性部分转入根空间）时，在目标向量 `dir = normalize(T_root − root)` 的垂面内投影得单位侧向 `side = acrossOf(poleDir, dir)`，令目标弯折平面法线 **`normal = side × dir`**（使 `ik.ts` 内的 `dir × normal = side` 精确将肘/膝放在 `poleDir` 所指半空间），同时保持起始骨架的 `c.normal` 供 `frameTurn` 使用；
    - 未传 `pole_hint` 时沿用当前阶段肢体弯折平面；若肢体近乎伸直（`|u × v| < 1e-6`），回退方向取规格约定的角色标准方向（肘朝 `−Z` 后方、膝朝 `+Z` 前方，经 `prepared.facing` 转至根空间），避免不同导入模型的节点局部 X 造成膝盖反折；
  - 求解后按 `ikValues` 路径经 `storedRotations` 依父子顺序反解并核验不反折，再由最终 FK 世界矩阵重测实际落点，报告 `reached`（残差 `≤ 0.01 m`）与 `residual_m`。

### 理由

LLM 直接计算 3D 四元数或猜测局部骨骼轴极易出错（轴序混淆、左右镜像反号、把 T 姿势 0° 当成自然垂臂、30 根手指骨消耗大量上下文且易折反）。以自然垂臂为上臂 0°、左右参数同向自动镜像、高层手势加生理 ROM 钳位，使模型只需用贴近摄影与解剖直觉的角度即可产出自然人体动作，同时规避内置素体无扭转骨导致的手腕捏起缺陷。

### 适用边界

- **适用**：带标准人形映射的模型实例（内置男/女素体、VRM/Mixamo/手动映射的导入人形角色）经 `pose_character@1` 求解姿态。
- **不适用**：非人形骨架（`rig_kind = "skeleton"`）；此类骨架维持 `edit_scene` 底层 `node:<节点下标>` 写法。
- **实现与测试**：语义角/手势到 `q_b` 的纯函数映射与四阶段流水线在前端 TS 单一实现（复用 `rig/retarget.ts` 与 `pose/ik.ts`），配固定 JSON 测试向量验证左右对称、垂臂/T 姿势恒等、ROM 钳位、手腕滚转上限与 6 种手势展开；服务端 Go 仅做入参外形与回传 `posePatch` 合法性校验。

## api: ADD 助手角色摆姿工具

### 用途与调用
- **用途**（scene-pose-system 子项 6，修订 v15–v16）：为助手提供面向标准人形角色的高层语义摆姿工具 `pose_character@1`（一条流水线完成姿态库套用/混合/镜像、自然垂臂 0° 关节语义角微调、高层手指手势、头部 `look_at` 与四肢 IK 对准物件/挂点，并原子写入目标帧与保护帧），同时在 `read_scene@1` 中增量暴露摆姿必需的骨架摘要 `model.rig` 与物件挂点 `model.anchors`。底层 `edit_scene@1` 的 `pose` 写入与清除能力保持完全不变。
- **消费者**：内置创意助手（`creativeagent`）、执行 `solve_pose` 客户端任务的创意空间页面宿主（`frontend/src/creative-scene/host/`）。
- **调用**：
  - 助手工具：`pose_character@1`（内置工具，与 `edit_scene@1` / `write_model@1` / `render_view@1` / `export_shots@1` 同属场景工具集，支持前台等待与可选 `run_in_background` 后台完成通知）。
  - 客户端任务协议（复用于现有端点，按 `kind = "solve_pose"` 扩展）：
    - 认领：`POST /api/v1/creative/scene-jobs/claim`（`solve_pose` 必须由页面在 `kinds` 中显式上报；省略或传空 `kinds` 时服务端保持旧三种默认集，确保旧页面不误认领；且 `solve_pose` 为纯 CPU 任务，页面 GPU 探测失败或 device-lost 时仍可单独认领）；
    - 完成：`POST /api/v1/creative/scene-jobs/{job_id}/complete`（`Idempotency-Key` 必填，外层沿用公共约定 `{operation_id, client_created_at, payload}`，`payload` 新增条件字段 `solve_pose`）。
  - 场景读取增量：`read_scene@1`（原有调用与入参不变，响应中的 `objects[].model` 增量增加 `rig` 与 `anchors`）。
- **权限**：
  - `pose_character@1` 入队沿用助手写入口权限（`agent_start`）、目标场景属于当前账号（ADR-001）且未进回收站，并满足本轮 `canvas_metadata` 外发同意；引用账号姿态资产 `content_revision_id` 时，服务端必须在入队事务内直接按本账号校验「资产未删除（未进回收站）、所求修订归属该姿态资产、`libraryAllowed(ctx, true)`（含有效库范围与 `media_metadata` 同意）、内容可用且 `rig_kind == "humanoid"`」（不依赖仅查历史消息引用的 `readable(..., true)`）；内置姿态 `builtin_id` 免账号资产库授权（同 `data: 内置姿态库`）。
  - `claim` 沿用 `creative_read`、`complete` 沿用 `manual_write`（含 Bearer 认证、账号隔离、`claim_token` 与租约校验）。

### 请求

#### 1. 助手工具 `pose_character@1` 参数

| 字段路径 | 位置 | 类型 / 格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `document_id` | tool arg | string | 是 | 否 | 缺失拒绝 | 目标场景文档 ID |
| `object_id` | tool arg | string | 是 | 否 | 缺失拒绝 | 目标角色物件 ID；须为场景内存在且具备标准人形映射的 `model_instance` |
| `based_on_revision` | tool arg | integer（或十进制数字串） | 是 | 否 | 缺失拒绝 | 最近一次 `read_scene` 或冲突结果给出的场景修订（`written_revision` 不能当基线） |
| `frame` | tool arg | integer `0…100000` | 否 | 否 | 省略写基础姿态 | 传入时把结果写入该帧骨骼关键帧（同 `edit_scene`）；显式 `null` 拒绝 |
| `preserve_frames` | tool arg | integer[]（≤ 200 项，每项 `0…100000`） | 否 | 否 | 省略不额外锚定 | 仅允许与 `frame` 同传；服务端按修改前求值自动锚定这些帧，不读写 `timeline`；显式 `null` 或含 `null` 元素拒绝 |
| `base_pose` | tool arg | object | 否 | 否 | 默认 `{mode: "keep"}` | 阶段 1 底姿：`{mode: "keep" \| "reset" \| "asset", builtin_id?, content_revision_id?, blend?, mirror?, parts?, reset_unlisted?}` |
| `base_pose.mode` | tool arg | `"keep"` \| `"reset"` \| `"asset"` | 是（传 `base_pose` 时） | 否 | `"keep"` | `keep` 保留当前姿态；`reset` 清回静止；`asset` 套用指定人形姿态资产 |
| `base_pose.builtin_id` / `content_revision_id` | tool arg | string | `mode = "asset"` 时二选一 | 否 | 缺失或同传拒绝 | 引用的内置姿态 ID（如 `look_back@1`）或账号姿态内容修订 ID；非 `asset` 时传则拒绝 |
| `base_pose.blend` | tool arg | number | 否 | 否 | `1.0` | `mode = "asset"` 时有效，范围 `0…1`（含），按 `patterns: 标准人形骨骼` 最短弧球面混合；`blend = 0` 不混合资产骨骼（若 `reset_unlisted = true` 仍复位未命中部位的非静止骨；若 `reset_unlisted = false` 且后续阶段无改动则允许产出空补丁 `unchanged: true`） |
| `base_pose.mirror` | tool arg | boolean | 否 | 否 | `false` | `mode = "asset"` 时有效，`true` 按标准镜像规则左右互换套用 |
| `base_pose.parts` | tool arg | string[] | 否 | 否 | `["all"]` | `mode = "asset"` 时有效，按**镜像后的目标骨名**过滤，枚举子集：`all`、`torso`、`head`、`upper`、`lower`、`left_arm`（含 `leftShoulder`/`leftUpperArm`/`leftLowerArm`/`leftHand`）、`right_arm`（同右侧）、`left_hand`（左 15 指骨）、`right_hand`（右 15 指骨）、`legs`；`hips.position` 归属 `torso` / `lower` / `all` |
| `base_pose.reset_unlisted` | tool arg | boolean | 否 | 否 | `false` | `mode = "asset"` 时有效；`true` 先把当前未命中资产/部位的骨骼归回静止再套资产，`false` 保持未涉及骨骼原状 |
| `joint_mode` | tool arg | `"set"` \| `"add"` | 否 | 否 | `"set"` | 阶段 2 `joints` 的作用方式：`set` 覆盖对应骨骼角度，`add` 在阶段 1 结果上增量叠加 |
| `joints` | tool arg | object（骨骼名 → 角度对象） | 否 | 否 | 不修改关节 | 键为 `patterns: 人形关节语义与手势映射` 定义的 **25 根核心骨骼名**，值为该骨骼对应的语义角度字段（有限数值，单位度）；未知骨骼名或未知轴名拒绝 |
| `hips_position` | tool arg | number[3] `[x, y, z]` | 否 | 否 | 维持阶段 1 结果 | 阶段 2 标准空间骨盆位移（米），每轴有限且在 `±100` 以内；`joint_mode = "add"` 时在阶段 1 位移上累加 |
| `left_hand_pose` / `right_hand_pose` | tool arg | object | 否 | 否 | 不修改该侧手指 | `{preset?: "relax"\|"open"\|"fist"\|"grip"\|"point"\|"pinch", strength?: 0…1（缺省 1）, fingers?: {thumb?, index?, middle?, ring?, little?}}`，每指为 `{curl?: 0…1, spread?: -1…1}`；`preset` 与 `fingers` 至少给一项 |
| `head_look_at` | tool arg | object | 否 | 否 | 不调整头部朝向 | 阶段 3 头部朝向目标：`position`（世界坐标 `[x,y,z]`）与 `object_id`（场景内物件或摄像机 ID，可选配合 `anchor` 挂点名与世界偏移 `offset_m: [x,y,z]`）二选一；不可指向角色自身 |
| `ik` | tool arg | object[]（≤ 4 项，`end` 不可重复） | 否 | 否 | 不做 IK | 阶段 4 四肢末端 IK：`{end: "leftHand"\|"rightHand"\|"leftFoot"\|"rightFoot", position?: [x,y,z], object_id?: string, anchor?: string, offset_m?: [x,y,z], pole_hint?: "out"\|"in"\|"back"\|"forward"\|"up"\|"down" \| [x,y,z]}`；`position` 与 `object_id` 二选一 |
| `run_in_background` | tool arg | boolean | 否 | 否 | `false` | 沿用现有耗时场景工具的后台模式约定 |

- `base_pose`（非纯 `keep`）、`joints`、`hips_position`、`left_hand_pose`、`right_hand_pose`、`head_look_at`、`ik` 至少提供一项实际改动，全为空操作时直接拒绝。

#### 2. 客户端任务 `solve_pose` 的 `request`（由服务端入队写入 `creative_scene_jobs.request`）

- `{object_id, frame?, preserve_frames?, frozen_scene_revision, expected, world_deps?, base_pose, resolved_asset?: {bones, leg_length_m?}, joint_mode, joints?, hips_position?, left_hand_pose?, right_hand_pose?, head_look_at?, ik?}`：
  - `frozen_scene_revision`：建任务时读取的场景修订，用于约束宿主提交的 `scene_revision` 不得早于该冻结基线。
  - `expected`：建任务时冻结的目标角色内容单元版本 `{"object:<object_id>:content": rev}`。
  - `world_deps`：仅当请求含世界空间依赖（`head_look_at` 或 `ik`）时由服务端在目标帧求值并冻结：`{character_world: number[16], targets?: [{object_id, world: number[16], model_content_revision_id?, anchor_id?, anchor_local_m?: number[3]}]}`，供完成事务在场景锁内复核角色/目标/父组是否发生漂移（无关物件修改仍放行）。
  - `resolved_asset`：仅 `base_pose.mode == "asset"` 时由服务端把已鉴权的内置/账号人形姿态资产核心字段（规范化 `bones` 与可选 `leg_length_m`，沿用 64 KiB 姿态载荷上限）直接装入任务载荷，页面端无需另行鉴权读库。

#### 3. 客户端完成提交 `POST /api/v1/creative/scene-jobs/{job_id}/complete` 增量字段

| 字段路径 | 位置 | 类型 / 格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `payload.solve_pose` | body | object | `kind = "solve_pose"` 且 `outcome = "succeeded"` 时必传 | 否 | 缺失报 400 | 渲染端求解结果，结构见下 |
| `payload.solve_pose.scene_revision` | body | `CreativeRevision` | 是 | 否 | — | 渲染端求解所依据的场景修订（须满足 `frozen_scene_revision ≤ scene_revision ≤ cur.Revision`） |
| `payload.solve_pose.pose` | body | object（标准骨骼名 → `BonePose \| null`） | 是 | 否 | — | 相对目标角色静止姿势的**字段级** `p_b` 补丁，须为本次请求允许写入的 `(bone, field)` 白名单子集；对 `hips` 仅旋转与位移同时归回静止时才用 `null`，单清旋转写 `{rotation: [0,0,0,1]}`、单清位移写 `{position: [0,0,0]}`；若本次求解无实际骨骼变化允许提交空对象 `{}` |
| `payload.solve_pose.clamped` | body | object[]（≤ 64 项） | 否 | 否 | `[]` | `[{bone, axis, requested_deg, applied_deg, reason}]`：被 ROM 钳位的明细 |
| `payload.solve_pose.ik_results` | body | object[]（≤ 4 项） | 请求含 `ik` 时必传且 `end` 一一对应 | 否 | `[]` | `[{end, target_world_m: [3], reached_world_m: [3], residual_m: number, reached: boolean}]`；服务端校验 `residual_m` 有限非负且 `reached == (residual_m <= 0.01)` |
| `payload.solve_pose.head_look_at_result` | body | object | 请求含 `head_look_at` 时必传 | 否 | 省略 | `{target_world_m: [3], yaw_error_deg: number, pitch_error_deg: number, clamped: boolean, reached?: boolean}`；角度误差须有限 |
| `payload.solve_pose.landmarks` | body | object | 否 | 否 | 省略 | 求解后目标帧关键部位的世界坐标（米，保留 3 位小数）：`{hips?, head?, leftHand?, rightHand?, leftFoot?, rightFoot?}`，每项 `[x, y, z]` |

### 成功响应

#### 1. `pose_character@1` 工具成功结果（由 `sceneToolResult` 从 `creative_scene_jobs.result` 统一投影）

| 字段路径 | 类型 / 格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `status` | `"succeeded"` | 必返 | 否 | 本次姿态求解已完成（若 `unchanged: true` 则未产生新场景修订） |
| `written_revision` | integer（数值型，非字符串） | 产生写入时必返；`unchanged: true` 时省略 | 否 | 写入后的新场景修订（数值 `int64`，不能作为下一次写入的 `based_on_revision`） |
| `unchanged` | boolean | 仅求解结果无变化（空补丁）时返回 `true` | 否 | 为 `true` 时表示未写新场景修订、无改动清单撤回项 |
| `object_id` | string | 必返 | 否 | 被修改的角色物件 ID |
| `frame` | integer | 请求带 `frame` 时必返 | 否 | 写入关键帧的目标帧号 |
| `applied_bones` | string[] | 必返 | 否 | 本次写入或重置的标准骨骼名列表（按字典序；无变化时为 `[]`） |
| `clamped` | object[] | 有钳位时返回 | 否 | 与 `solve_pose.clamped` 同构，告知助手哪些角度触达了生理上限 |
| `ik_results` | object[] | 请求带 `ik` 时必返 | 否 | 每个四肢 IK 末端是否够到（`reached`）、误差米数（`residual_m`）与实际落点 |
| `head_look_at_result` | object | 请求带 `head_look_at` 时必返 | 否 | 头部注视目标点及残余角度误差 |
| `landmarks` | object | 渲染端提供时返回 | 否 | 求解后关键部位世界坐标（米），便于助手后续摆道具、设相机 `look_at` 或核对脚底贴地 |

#### 2. `read_scene@1` 响应增量字段（位于 `objects[].model`）

| 字段路径 | 类型 / 格式 | 必返或出现条件 | 可为 null | 业务含义与约束 |
|---|---|---|---|---|
| `model.rig` | object | 仅带骨架的模型实例返回 | 否 | `{kind: "humanoid" \| "skeleton", has_fingers?: boolean, missing_optional?: string[], joint_count?: integer, skeleton_fingerprint?: string}`；`humanoid` 时 `has_fingers` 须显式输出（包括 `false`）；无骨架模型省略 |
| `model.anchors` | object[] | 仅 `manifest.anchors` 非空时返回 | 否 | `[{id: string, local_m: [number, number, number], world_m: [number, number, number]}]`；服务端在整场按当前读取帧（省略 `frame` 按基础值）求值后先算 `sceneWorld(scene.Objects).worldMatrix(id)` 再按 `object_ids` 过滤，确保隐藏在 `object_ids` 外的父组变换完整计入；受既有 `fit()` 字节预算约束 |

### 失败响应
- 助手工具拒绝沿用 `creative_tool_refused` 文本或结构化 `WriteConflict`（`status: "conflict"`）；客户端任务完成接口沿用公共 `ErrorEnvelope`。

| 状态码 / 失败信号 | 业务错误码 | 触发条件 | 调用方处理 / 是否可重试 |
|---|---|---|---|
| 工具拒绝 | `creative_tool_refused` | 目标物件不存在或非标准人形模型（如基础体/静态模型/非人形骨架）；参数缺失、显式 `null`、互斥或未知骨骼/轴；引用的姿态资产不存在、已进回收站、缺 `media_metadata`/库读权限或 `rig_kind != "humanoid"`；省略 `frame` 但要写入的骨骼字段已有 `pose.*` 关键帧通道；引用的 `head_look_at` / `ik` 目标物件或挂点不存在 | 修正参数后重调（非人形骨架改用 `edit_scene` 的 `node:<index>`；已有通道则改传 `frame`） |
| 结构化冲突 | `status: "conflict"` | `based_on_revision` 之后或任务执行期间，`object:<id>:content` 被其他写入者修改，或（含 `head_look_at`/`ik` 时）角色/目标物件或其祖先摆放、目标模型挂点发生位移/漂移（附 `conflicts`、`changes_since` 与新 `revision`，不带烘焙用 `retry_job_id`） | 先审视冲突并按新 `revision` 重调 `pose_character`，绝不盲覆盖 |
| 任务失败 | `solve_error` | 页面端无法求解（如模型 GLB 加载失败或骨架几何退化无法构造 `Prepared`）；需加入 `hostErrorCodes` 与 OpenAPI 错误码枚举 | 告知创作者检查模型或改用其他模型 |
| 任务失败 | `invalid_result` / `host_error` / `expired` / `cancelled` | 省略 `frame` 但完成时发现待写字段已被插入关键帧通道（`invalid_result`）、第 3 次租约过期、页面未打开超期或运行取消 | `invalid_result` 改传 `frame` 后重调；`expired` 提醒创作者打开创意空间页面后重试；其余如实汇报 |
| HTTP 400（`complete`） | `validation_failed` | `kind = "solve_pose"` 缺少 `solve_pose` 载荷、`pose` 含请求白名单外的骨骼/字段或非法四元数、`scene_revision` 越界（`< frozen_scene_revision` 或 `> cur.Revision`）、缺失必需的 `ik_results`/`head_look_at_result` 或诊断数值不合法；任务保持 `claimed` 不变 | 修正回报载荷 |
| HTTP 404 / 409（`complete`） | `not_found` / `creative_state_conflict` / `idempotency_conflict` | 沿用 `api: 完成场景客户端任务` 既有触发条件与处理 | 同现行契约 |

### 交互规则
- **写操作与原子性**：单次 `pose_character` 仅写目标角色的内容单元 `object:<id>:content`（不修改 `timeline` 单元、不修改其他物件）；若求解产出空补丁（无实质变化），服务端直接成功终结任务且不推新场景修订；若有变化，服务端在 `complete` 保存点事务内校验请求白名单与 `pose` 兼容性、按字段级 `frame` + `preserve_frames`（`isolateFrameKeys`）或基础姿态一次原子落库，并记录写入者为本次助手 `run_id`，可通过画布助手改动清单「恢复这一处／撤销本轮」或助手 `edit_scene({op: "revert_run"})` 撤回（不污染创作者编辑器的个人 `Cmd/Ctrl+Z` 撤销栈）。
- **并发更新**：建任务前按 `based_on_revision` 校验目标角色内容单元（以及含世界空间 `head_look_at`/`ik` 时角色与引用目标在目标帧的世界矩阵/挂点）无他人改动，并在 `request` 中冻结 `frozen_scene_revision`、`expected` 与 `world_deps`；完成事务在场景锁内复核 `out.SceneRevision >= frozen_scene_revision`、目标内容单元版本与 `world_deps` 未漂移（无关物件修改放行），若漂移则任务转 `failed(code = "conflict")` 且场景不变，助手收到 `status: "conflict"` 与最新 `revision`。
- **异步生命周期与能力协商**：沿用 `data: 场景客户端任务` 租约（30 秒）、重试（最多 3 次）与 30 分钟期限，以及 `creative_agent_tool_tasks` 前台阻塞等待 / `run_in_background` 后台完成通知（含原运行先结束后的后台落库与通知）。页面端须在 `POST /scene-jobs/claim` 的 `kinds` 显式声明 `"solve_pose"`（省略或空列表保持旧三种默认集，旧页面不会认领）；纯 CPU 的 `solve_pose` 不受页面 WebGPU 探测失败或 device-lost 阻挡。
- **幂等**：异步工具层沿用 `parkOnJob` 按 `(run_id, tool_call_id)` 复用已有 `creative_scene_jobs` 记录，终态统一经 `ResultOf` 与 `sceneToolResult` 投影；`complete` 接口按 `Idempotency-Key` 幂等。
- **不适用**：分页（单角色单次摆姿，无列表分页）、资产库写入（助手只读参考姿态库，不创建/更新姿态资产）。

### 调用示例

1. 助手调用 `pose_character@1`（A7 典型场景：第 24 帧基于内置「回眸看镜头」底姿，右手 IK 扶剑柄挂点 `anchor:grip` 并握持，同时保护第 0 帧不变）：
```json
{
  "document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10",
  "object_id": "sobj_femaleHero0000000001",
  "based_on_revision": 14,
  "frame": 24,
  "preserve_frames": [0],
  "base_pose": {
    "mode": "asset",
    "builtin_id": "look_back@1",
    "blend": 0.85,
    "reset_unlisted": true
  },
  "joints": {
    "leftUpperArm": {"raise": 8, "abduct": 14, "twist": 5},
    "leftLowerArm": {"bend": 18}
  },
  "right_hand_pose": {
    "preset": "grip",
    "strength": 0.9
  },
  "head_look_at": {
    "object_id": "sobj_mainCamera0000000001"
  },
  "ik": [
    {
      "end": "rightHand",
      "object_id": "sobj_swordProp00000000001",
      "anchor": "grip",
      "pole_hint": "back"
    }
  ]
}
```

成功返回：
```json
{
  "status": "succeeded",
  "written_revision": 15,
  "object_id": "sobj_femaleHero0000000001",
  "frame": 24,
  "applied_bones": [
    "chest",
    "head",
    "hips",
    "leftLowerArm",
    "leftUpperArm",
    "neck",
    "rightHand",
    "rightIndexDistal",
    "rightIndexIntermediate",
    "rightIndexProximal",
    "rightLowerArm",
    "rightUpperArm",
    "spine"
  ],
  "clamped": [],
  "ik_results": [
    {
      "end": "rightHand",
      "target_world_m": [-0.28, 0.96, 0.14],
      "reached_world_m": [-0.28, 0.96, 0.14],
      "residual_m": 0.002,
      "reached": true
    }
  ],
  "head_look_at_result": {
    "target_world_m": [0.4, 1.55, 2.8],
    "yaw_error_deg": 0.0,
    "pitch_error_deg": 0.0,
    "clamped": false
  },
  "landmarks": {
    "hips": [0.0, 0.92, 0.0],
    "head": [0.01, 1.62, 0.02],
    "leftHand": [0.34, 0.86, 0.08],
    "rightHand": [-0.28, 0.96, 0.14],
    "leftFoot": [0.12, 0.0, 0.04],
    "rightFoot": [-0.14, 0.0, -0.06]
  }
}
```

2. 失败示例（并发冲突：任务执行期间创作者修改了该角色的姿态）：
```json
{
  "status": "conflict",
  "message": "提交修改期间，场景里你要改的内容已被他人更新，本次没有写入。",
  "revision": 16,
  "conflicts": [
    {
      "object_id": "sobj_femaleHero0000000001",
      "name": "女素体",
      "part": "内容",
      "changed_by": "创作者",
      "current": {
        "id": "sobj_femaleHero0000000001",
        "name": "女素体",
        "kind": "model_instance"
      }
    }
  ],
  "changes_since": {
    "document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10",
    "title": "竹林对峙",
    "since_revision": 14,
    "revision": 16,
    "lines": ["创作者修改了「女素体」(sobj_femaleHero0000000001)的内容"]
  }
}
```

3. 渲染端完成 `solve_pose` 客户端任务示例：
```http
POST /api/v1/creative/scene-jobs/csjob_9f8e7d6c-5b4a-4321-89ab-0c1d2e3f4a5b/complete
Authorization: Bearer <token>
Content-Type: application/json
Idempotency-Key: 4d3c2b1a-5e6f-4789-8a9b-0c1d2e3f4a5b
```
```json
{
  "operation_id": "4d3c2b1a-5e6f-4789-8a9b-0c1d2e3f4a5b",
  "client_created_at": "2026-12-03T08:15:00Z",
  "payload": {
    "claim_token": "clm_Q2w3E4r5T6y7U8i9",
    "outcome": "succeeded",
    "solve_pose": {
      "scene_revision": "14",
      "pose": {
        "rightUpperArm": {"rotation": [-0.142108, 0.219834, 0.521041, 0.812403]},
        "rightLowerArm": {"rotation": [0.0, 0.422618, 0.0, 0.906308]}
      },
      "clamped": [],
      "ik_results": [
        {
          "end": "rightHand",
          "target_world_m": [-0.28, 0.96, 0.14],
          "reached_world_m": [-0.28, 0.96, 0.14],
          "residual_m": 0.002,
          "reached": true
        }
      ],
      "landmarks": {
        "hips": [0.0, 0.92, 0.0],
        "head": [0.01, 1.62, 0.02],
        "rightHand": [-0.28, 0.96, 0.14]
      }
    }
  }
}
```

4. `read_scene@1` 增量返回 `model.rig` 与 `model.anchors` 片段：
```json
{
  "objects": [
    {
      "id": "sobj_femaleHero0000000001",
      "name": "女素体",
      "kind": "model_instance",
      "model": {
        "builtin": "body_female@1",
        "usable": true,
        "name_hint": "女素体",
        "rig": {
          "kind": "humanoid",
          "has_fingers": true,
          "missing_optional": ["leftEye", "rightEye", "jaw"]
        }
      }
    },
    {
      "id": "sobj_swordProp00000000001",
      "name": "长剑",
      "kind": "model_instance",
      "model": {
        "content_revision_id": "ccrv_1a2b3c4d-5e6f-4789-8a9b-0c1d2e3f4a5b",
        "usable": true,
        "name_hint": "长剑",
        "anchors": [
          {
            "id": "grip",
            "local_m": [0.0, 0.12, 0.0],
            "world_m": [-0.28, 0.96, 0.14]
          }
        ]
      }
    }
  ]
}
```

### 兼容与变更
- 首次定义 `pose_character@1` 工具与 `solve_pose` 客户端任务类型，属于向后兼容的新增扩展；**不改变或削弱 `edit_scene@1` 的底层 `pose` 能力**。
- `read_scene@1` 的 `model.rig` 与 `model.anchors` 仅在对应模型存在骨架或挂点时附加，不改变现有字段含义与旧调用方行为。
- OpenAPI 同步扩展 `CreativeSceneJobKind`（追加 `solve_pose`）、`CreativeSceneJobCompletePayload.solve_pose`、任务失败码 `solve_error` 与工具任务卡 `tool_key` 枚举（追加 `pose_character`），运行 `make generate` 且保证 `make generate-check` 零漂移。
- 前后端同一版本上线；页面端通过 `claim.kinds` 显式上报 `"solve_pose"`（省略/空列表保留旧三种默认集，旧页面不会认领）。数据库迁移 `0088` 同步放宽 `creative_scene_jobs.kind` CHECK、`creative_agent_tool_tasks.tool_key` CHECK 与 `creative_scene_jobs_tool_task` 触发器参数，存在新记录时拒绝 down 回滚（前向修复）。
