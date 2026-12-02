<!-- 本 Feature 的目标契约，批准前为草稿，不代表项目当前已实现。 -->

## glossary: MODIFY 分镜

- 定义：3D 场景时间线上的一个高层业务书签，仅记录名称、帧号与绑定的摄像机；渲染这个分镜，就是按这一帧求值整个场景，再用这台摄像机出图。分镜与关键帧通道完全正交，增删改分镜不控制、不改写、不删除任何关键帧。
- 不是：关键帧或动画状态容器；不是策划文档里的「镜头」（策划镜头引用分镜，可以引用一个主分镜和几个备选分镜）；也不是摄像机（多个分镜可以绑定同一台摄像机）。
- 边界场景：同一瞬间从两个机位拍，是同一帧上的两个分镜，各自绑定不同摄像机；主体换了动作，是时间线不同帧上的关键帧变化（可在任意需要导出或管理的帧上挂分镜）。创建或改绑分镜时必须绑定场景内有效的摄像机，场景无摄像机时不允许创建分镜。
- 拼写：代码 `marker`，ID 前缀 `smk_`；界面「分镜」；字段 `scene.timeline.markers[]`、`marker_id`。

## glossary: MODIFY 关键帧通道

- 定义：物件或场景的一个可动画属性在各帧上的关键帧序列。属性有通道时，它在每一帧的值由通道求出；没有通道时取基础值，所有帧共用。
- 不是：物件在某一帧的整份快照；不是形态键（形态键是网格的顶点形变，本项目尚未支持）；不归属或绑定于任何分镜。
- 边界场景：主体在第 24 帧往前走了一步，是主体 `transform.position` 通道上第 24 帧的关键帧（无论该帧上是否有分镜，或挂有几个机位分镜）；挪动没有通道的桌子，改的是桌子的基础值，所有帧里的桌子都变。
- 拼写：代码 `channel`、`keyframe`；字段 `objects[].animation.<path>.keys[]`、`scene.animation.<path>.keys[]`；界面「关键帧」。

## architecture: MODIFY 场景模块

### 职责与边界
- 依赖通用文档底座（`creative-document-foundation`）：场景以文档类型端口注册为 `scene` 类型，读取、命令、回收站和历史都走通用入口。
- `backend/internal/creativescene`：
  - 场景快照的 schema 校验、单元版本与命令应用、恢复。
  - 模型提交（消费暂存上传，写 `model` 内容）。
  - 客户端任务生命周期、导出编排。
  - 场景助手工具的领域入口（`read_scene` 按帧读取与返回关键帧；`edit_scene` 纯书签分镜操作与按帧写关键帧）。
  - 场景引用图片的校验与持有登记（修订 v17）：快照里出现的图片修订校验账号、种类和可展示性，登记进引用表；收集入口集中在一个函数里，后续物件类型（`cg-composite` 的人片卡片、原片背景）在这里加入口。
  - 材质资产的存入（修订 v17）：写 `material` 修订、持有关系和资产，复制语义同模型资产。
  - 分镜标记（`timeline` 单元）与关键帧通道（归入各自属性单元）的独立校验和命令应用，二者在数据、并发与命令语义上完全解耦。
  - 按帧求值（`patterns: 关键帧求值`）：无 I/O 的纯函数，供渲染指纹、导出放置和助手读取使用。服务端只算属性值，不做蒙皮、不渲染。
- 不职责：执行几何代码、渲染、画布节点的布局规则（调用画布命令层完成）、读取或处理图片像素（修订 v17）。
- 依赖方向：`creativeagent` → `creativescene` → `creativecontent` / `creativestaging` / `creativecanvas`（命令层）/ 通用文档层 / `platform/store` / `platform/realtime`。`creativescene` 不 import gin（ADR-003），`gin.Context` 不下穿。客户端任务到达终态时，`creativescene` 经自己定义的端口通知 `creativeagent`（进程启动时注册实现），不反向 import。画布读取导出图节点时，`creativecanvas` 经自己定义的端口问 `creativescene` 这张图是否过时（进程启动时注册实现），`creativecanvas` 不 import `creativescene`。
- 前端 `frontend/src/creative-scene/`：
  - 编辑器外壳（R3F）、场景状态（快照 + outbox + 撤销栈）、沙箱宿主、渲染端（客户端任务执行器）、材质库。
  - 页面级图片缓存（按媒体票据读原图、各 GPU 设备共用纹理对象、离屏出图前等图片就绪，修订 v17）。
  - 导出器（支持按分镜批量导出与按指定帧摄像机导出）。
  - 时间线面板与按帧求值的 TS 实现：视口、渲染端和导出都只消费求值后的场景；「已改未记录」等本地草稿只按绝对帧号存在于编辑器，不绑定分镜、不写入快照；分镜行独立承载同帧聚合书签与机位切换，不干涉关键帧。
  - 编辑视图嵌入画布的同一个助手面板。
  - 渲染端不依赖编辑器外壳：画布页在认领到任务时按需加载它，摄影师不打开场景也能让助手搭建；没有任务的画布页不加载 3D 引擎。
- 渲染、烘焙、截图、导出只在浏览器完成；服务端不渲染。服务端经客户端任务派发工作，经暂存上传接收产物。

### 关键数据流
- 手动编辑：编辑器 outbox → `POST /creative/documents/{id}/commands` → 新文档修订 → 账号失效通知 → 其他标签页重读。
- 助手写模型 / 截图 / 导出：工具创建客户端任务 → 运行进入 `waiting_client` 并释放槽位 → 渲染端（场景编辑视图，或按需加载渲染模块的画布页）认领、执行、暂存上传 → 完成任务 → 同事务落结果并让运行继续。
- 导出：
  - 渲染端按分镜（取分镜帧号与绑定摄像机）或按摄像机与指定帧号对快照求值、出图并暂存上传。
  - 摄影师手动导出时调 `POST /creative/documents/{id}/scene-exports`；助手导出（`export_shots`）把图片清单随完成任务提交，在完成事务里放置。
  - 两条路径走同一个放置流程：服务端对该修订按同一帧求值、算渲染指纹，画布命令层建图片节点，写入 `based_on`（含 `marker_id` 与 `frame`）。
  - 读画布时经上述端口，对当前快照按该分镜当前帧或 `based_on.frame` 求值，计算导出图节点的过时状态。

## data: MODIFY 场景时间线

### 用途与存储角色
- **用途**：扩展 `data: 场景文档`，独立记录两层正交数据：① 时间线播放参数（`fps`、`range`）与高层业务分镜书签（`markers`）；② 场景级环境/曝光与物件属性的关键帧通道（`scene.animation`、`objects[].animation`）。没有通道的属性所有帧共用基础值。
- **存储**：与场景文档相同，位于快照载荷（`schema_version = 1`）内：`scene.timeline` 在 `timeline` 单元内；`scene.animation` 按路径前缀归入 `environment` 和 `render` 单元；`objects[].animation` 按属性归入物件现有的两个单元（见下「单元」）。不新增表、列或并发单元。
- **角色**：权威主数据。按帧求值的结果是派生量，不落库（`patterns: 关键帧求值`）。
- **所有权**：只有 `creativescene` 经场景命令写入（`api: 场景时间线命令`），写入者是摄影师（编辑器）或助手（`edit_scene`）。读取方是编辑器、渲染端、渲染指纹和助手工具。

### 结构与身份

`scene.timeline`：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `scene.timeline` | object | 否 | 读取没有这个字段的快照时补 `{fps: 24, markers: []}` |
| `timeline.fps` | integer 1…120 | 是 | 24。用于时间线刻度显示与编辑器实时播放帧率换算，不影响静态导出 |
| `timeline.range` | `{start: integer, end: integer}` 或省略 | 否 | 编辑器播放循环起止帧区间；约束 `0 <= start < end <= 100000`。旧快照省略此字段，读取不强制补齐，由编辑器按分镜与关键帧范围推算显示 |
| `timeline.markers[]` | array，≤ 200 | 是 | 按 `frame` 非降序稳定存储（同帧保持写入顺序，服务端写入时用稳定排序） |
| `markers[].id` | string，`smk_<21 位 nanoid>` | 是 | 客户端生成，场景内唯一，删除后不复用（同物件 ID 的规则） |
| `markers[].name` | string ≤ 80 字符 | 是 | 可为空串；界面上为空时显示「分镜 N」（按列表顺序编号） |
| `markers[].frame` | integer 0…100000 | 是 | **允许多个分镜落在同一帧**（例如同一时刻挂载全景与特写两台机位） |
| `markers[].camera_object_id` | string，摄像机物件 ID | 是 | **写入约束**：新增分镜或修改既有分镜的 `camera_object_id` 时，必须非空且指向修改后场景中 `kind = camera` 的物件；场景无摄像机时禁止创建分镜。**事后删机位与历史兼容**：已存在的分镜若绑定的摄像机在后续操作中被删除（或来自历史快照的空串 `""`），保留该分镜记录并在编辑其他分镜时允许其 `camera_object_id` 原样留存不阻塞提交，界面标示为「机位已删，需换绑」（历史空串标示「未绑定摄像机」），在换绑有效摄像机前不能用于导出或按分镜回看 |

`scene.animation` 与 `objects[].animation` 共用通道结构：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `scene.animation` | object，键为场景级通道路径 | 否 | 缺省 `{}`；没有通道时存储时去掉这个字段 |
| `objects[].animation` | object，键为物件级通道路径 | 否 | 缺省 `{}`；没有通道时存储时去掉这个字段 |
| `animation.<path>.keys[]` | array，1…1000 项 | 是 | 帧号严格递增；没有关键帧的通道不存储 |
| `keys[].frame` | integer 0…100000 | 是 | — |
| `keys[].value` | 按路径的类型 | 是 | 约束与对应的基础值字段相同；四元数写入时长度与 1 的差 ≤ 1e-3，存储时归一化；颜色遵循既有 `^#[0-9a-fA-F]{6}$` 正则并原样存储（与基础颜色字段一致，不强制改写大小写） |
| `keys[].interp` | `"constant"` \| `"linear"` \| `"ease_in"` \| `"ease_out"` \| `"ease_in_out"` | 否 | 连续属性（`number`、`vector`、`quaternion`、`color`、`time_hhmm`）缺省 `linear`，离散属性只允许并缺省 `constant`；存储时补齐 |

可动画的路径白名单（唯一真源 `backend/internal/creativescene/channels.json`，经 `make generate` 同步至前端）：

**场景级通道（`scene.animation`）**：

| 路径 | 适用条件 | 值与采样类别 | 所在单元 |
|---|---|---|---|
| `environment.sky.sun_elevation_deg` | `sky.kind` 为 `procedural` 或 `physical` | number −10…90（`number`） | `environment` |
| `environment.sky.sun_azimuth_deg` | `sky.kind` 为 `procedural` 或 `physical` | number 0…360（`number`） | `environment` |
| `environment.sky.local_time` | `sky.kind = physical` | `"HH:MM"` 00:00…23:59（`time_hhmm`） | `environment` |
| `environment.ambient.color` | 全部天空类型（`physical` 下保存但不生效） | `#rrggbb`（`color`） | `environment` |
| `environment.ambient.intensity` | 全部天空类型（`physical` 下保存但不生效） | number 0…10（`number`） | `environment` |
| `environment.fog.color` | `environment.fog != null` | `#rrggbb`（`color`） | `environment` |
| `environment.fog.near` | `environment.fog != null` | number `> 0` 且有限（`number`） | `environment` |
| `environment.fog.far` | `environment.fog != null` | number `> 0` 且有限（`number`；求值若 `far <= near` 钳位 `near + 0.001`） | `environment` |
| `render.exposure_ev` | 全部天空类型（`physical` 下保存但不生效） | number −10…10（`number`） | `render` |
| `render.exposure_ev100` | 全部天空类型（非 `physical` 下保存但不生效） | number −10…20（`number`） | `render` |
| `render.exposure_compensation` | 全部天空类型（非 `physical` 下保存但不生效） | number −5…5（`number`） | `render` |

**物件级通道（`objects[].animation`）**：

| 路径 | 物件与适用条件 | 值与采样类别 | 所在单元 |
|---|---|---|---|
| `transform.position` | 全部 | `[x, y, z]`，同 `transform.position`（`vector`） | `object:<id>` |
| `transform.rotation` | 全部 | `[x, y, z, w]` 单位四元数（`quaternion`） | `object:<id>` |
| `transform.scale` | 全部 | `[x, y, z]`，同 `transform.scale`（`vector`） | `object:<id>` |
| `visible` | 全部 | boolean（`discrete`） | `object:<id>` |
| `camera.focal_mm`、`camera.f_stop`、`camera.focus` | `camera` | 同 `objects[].camera`（`number`） | `object:<id>:content` |
| `camera.exposure_compensation`、`camera.iso`、`camera.shutter_s` | `camera` | 同 `data: 摄像机曝光`（`number`） | `object:<id>:content` |
| `camera.sensor_mm`、`camera.aspect`、`camera.depth_of_field`、`camera.focus_object_id`、`camera.exposure_mode` | `camera` | 同上（`discrete`） | `object:<id>:content` |
| `light.intensity` | `light`（全部灯光类型） | number `0…1000`；`light.type = area` 时 `0…100000`（`number`） | `object:<id>:content` |
| `light.color` | `light`（全部灯光类型） | `#rrggbb`（`color`） | `object:<id>:content` |
| `light.distance` | `light`，`type` 为 `point` 或 `spot` | number `≥ 0` 且有限（`number`） | `object:<id>:content` |
| `light.angle` | `light`，`type = spot` | number `0 < angle ≤ π/2`（`number`） | `object:<id>:content` |
| `light.penumbra` | `light`，`type = spot` | number `0…1`（`number`） | `object:<id>:content` |
| `pose.<标准骨骼名>.rotation` | `model_instance`，模型有人形映射 | `[x, y, z, w]` 单位四元数，同 `objects[].pose`（`quaternion`） | `object:<id>:content` |
| `pose.hips.position` | 同上 | `[x, y, z]` 米，同 `objects[].pose` 的 `hips.position`（`vector`） | `object:<id>:content` |
| `pose.node:<节点下标>.rotation` | `model_instance`，模型带骨架 | 单位四元数，同 `objects[].pose`（`quaternion`） | `object:<id>:content` |

- 路径不在白名单里、与 `scene` / 物件 `kind` 不符、与当前 `light.type` / `sky.kind` / `fog` 不兼容，或关键帧值越界，返回 400 并指出路径。
- 切换 `light.type`、`sky.kind` 或关闭雾（`fog = null`）时，快照不得保留新状态下不兼容的通道；调用方须在同一次 `update_objects` / `set_environment` 操作里经 `animation.clear` 清除不兼容通道，否则返回 400。
- `camera.focus_object_id` 的关键帧值按基础值规则校验：写入时非空须指向修改后场景里的 `primitive`、`model_instance` 或 `group`，且不是摄像机自己。
- `near`、`far`、`label`、物件的名称/锁定/父级/顺序/模型/材质槽、以及未列入上表的场景设置不能打关键帧。
- **骨骼通道**：基础值、校验、小数位（四元数保留 6 位且保留符号供最短弧 slerp、位移保留 5 位）与 `set_instance_model` 的 `drop_incompatible_pose` 规则不变。

### 分镜与关键帧彻底正交规则
- **数据正交**：通道只要有 `1…1000` 个帧号严格递增且值合法的关键帧即合法，完全不依赖是否存在分镜；分镜标记只定义「命名采样帧 + 绑定摄像机」，不拥有任何关键帧。
- **求值与渲染**：按分镜渲染/导出或按指定帧摄像机渲染/导出，统一调用 `EvaluateAt(scene, frame)`（见 `patterns: 关键帧求值`）。
- **操作零副作用**：
  - 编辑器与助手的新建、重命名、换绑机位、挪帧、删除分镜操作**仅修改 `scene.timeline.markers`**，绝不新增、重置、搬移或删除任何 `scene.animation` / `objects[].animation` 关键帧；
  - 编辑器在任意帧（无论该帧是否有分镜、无论场景是否有分镜）执行「自动关键帧」、`I` / `Alt+I`、属性菱形切键、摄影表编辑与多帧草稿记录，行为 100% 一致：仅写入目标帧关键帧，不在其他分镜帧隐式补插锚点；本地未记录草稿仅按绝对帧号归档，不受分镜增删挪影响；
  - 命令层移除 `AnimationPatch.marker_id` 与 `timeline` 只读依赖，并发改分镜与并发改关键帧彼此独立、互不冲突。

### 单元
- `timeline` 单元存 `scene.timeline` 的全部内容（含 `fps`、`range`、`markers`）。
- 通道不新增单元，归入对应基础属性所在单元：
  - 场景级 `environment.*` 路径归入 `environment` 单元；
  - 场景级 `render.*` 路径归入 `render` 单元；
  - 物件摆放类路径（`transform.*`、`visible`）归入 `object:<id>`；
  - 物件内容类路径（`camera.*`、`light.*`、`pose.*`）归入 `object:<id>:content`。
- 改通道与改同一属性的基础值在同一单元做并发控制；单元总数（上限 4096）保持不变。

### 客户端任务的分镜与帧字段
- `render_view` 支持 `(camera_object_id, frame)` 或便捷 `marker_id`（取该分镜当前帧与绑定摄像机）；
- `export_shots` 支持 `marker_ids`（按分镜导出）或 `camera_object_ids` + 可选 `frame`（按指定帧摄像机导出，省略缺省 `0`），求值均走 `patterns: 关键帧求值`。

### 访问模式与保证
- **写**：按 `api: 场景时间线命令` 在文档行锁内校验并应用，与其他场景命令同一事务。由应用保证：
  - 标记 ID 唯一、帧号合法（允许同帧多标记）、按 `frame` 非降序稳定存储、新增与改绑标记的 `camera_object_id` 非空且指向有效摄像机；`range`（如提供）满足 `0 <= start < end <= 100000`。
  - 通道路径在白名单内，并与 `scene` / 物件 `kind` / 当前 `light.type` / `sky.kind` / `fog` 状态兼容。
  - 关键帧帧号严格递增、插值枚举合法、值域合法。
  - 全场景关键帧总数（`scene.animation` 与 `objects[].animation` 合计）≤ 20000，快照仍 ≤ 512 KiB。
- **读**：读取场景时随快照原样返回；服务端解码时补齐 `timeline` 缺省值与各通道关键帧缺省 `interp`；允许读取历史含空 `camera_object_id` 或已删机位的分镜。
- **求值**：按 `patterns: 关键帧求值`。渲染指纹、导出放置和助手读取在服务端求值；编辑器和渲染端在浏览器里求值。
- **删除**：删除物件时，它的通道随物件一起删除；被删的摄像机仍可能被既有分镜引用（界面标示「机位已删，需换绑」）。
- **恢复**：`restore` 和 `restore_units` 按单元恢复：`timeline` 单元恢复分镜标记与播放区间；`environment` 单元恢复环境及 `scene.animation` 中的 `environment.*` 通道；`render` 单元恢复渲染设置及 `scene.animation` 中的 `render.*` 通道；物件单元恢复时，该单元对应的通道一起恢复。

### 生命周期与演进
- 不迁移：既有快照（含空 `camera_object_id` 分镜、无 `scene.animation`、无 `timeline.range`）全部直接可读，求值结果、画面与渲染指纹不变。
- 前后端同一版本上线：旧客户端若发送已移除的 `animation.marker_id` 或以空 `camera_object_id` 新建分镜将收到 400 拒绝，仅做前向修复。
- 后续：
  - `interp = "bezier"` 及曲线控制柄（Graph Editor 时扩展）；
  - 材质参数动画通道；
  - 密集动画拆出快照存储。

## data: MODIFY 导出图来源

- **用途**：记录画布图片节点由哪个场景、哪个修订、哪个分镜（或哪台摄像机与帧号）、哪种导出方式生成，用于提示过时。
- **存储**：`creative_nodes.config` 内的 `based_on` 对象，只对导出产生的 `core.image` 节点写入：`{scene_document_id, scene_revision: CreativeRevision, marker_id, frame, camera_object_id, pass:"clay"|"line"|"lit", content_revision_id, fingerprint, lens, transparent_background?}`。
  - `marker_id`、`frame`：按分镜导出时为分镜 ID 和导出时它的帧号；按摄像机导出时 `marker_id` 为 null（JSON 省略）、`frame` 为导出时求值的帧号（第 0 帧时 JSON 省略）。旧节点没有这两个字段，按 null 和 0 读取。
  - `camera_object_id` 是渲染所用的摄像机（按分镜导出时取导出时分镜绑定的摄像机）。
  - `content_revision_id` 是导出时放进节点的那份图片内容修订。
  - `fingerprint` 是 `scene_revision` 的快照按 `frame` 求值后，对这台摄像机、这种导出方式的渲染指纹（带版本前缀，如 `v1:`），客户端只当不透明字符串。
  - `transparent_background`（`scene-transparent-background`，可选布尔值）：仅当助手 `export_shots` 显式传入 `transparent_background` 参数时写入（`true` 或 `false`），记录这张图按哪一种透明背景覆盖设置导出；摄影师手动导出和未传该参数的 `export_shots` 省略该键，表示跟随场景的 `render.transparent_background`。
- **镜头快照 `lens`**（修订 v9）：导出时这台摄像机在这一帧求值后的镜头，`{focal_mm, depth_of_field, f_stop, focus_m, focus_object_name}`。`focus_m` 是实际对焦距离（米）：有对焦物件时按物件原点沿视线的深度算出，否则为 `focus`，并夹在 `near`、`far` 之间；`focus_object_name` 是对焦物件的名称，按距离对焦或对焦物件已删除时为空字符串。景深关闭时也照样记录。`lens` 只说明这张图是怎么拍的，不参与过时判断（指纹已计入这些参数）；没有 `lens` 的节点按未知处理。
- **角色**：派生信息，只用于提示，不参与权限和内容。
- **写入**：只由导出的放置流程经画布命令层写入，入口是「导出分镜」接口和 `export_shots` 的完成事务；画布命令的 `add_node` 不接受 `config`，客户端无法写入。写入后不再修改：节点当前内容不是 `content_revision_id`（换了图、切了版本）时，来源信息不生效，所以改图的操作不需要逐一清除它。复制节点时随 `config` 一起复制，内容相同，判断照样成立。
- **读取**：画布节点快照新增可选只读字段 `based_on_state`，只出现在 `based_on` 生效的节点上（不生效时不返回）：
  - `unavailable`：来源场景不存在、在回收站或快照不可展示，不显示过时；
  - `current`：场景之后没有与这张图相关的修改；
  - `stale`：有，前端显示「场景已更新」。
- **助手读取**（修订 v9）：`read_canvas` 返回的节点里，`based_on` 生效的导出图带 `export_source: {scene_document_id, scene_revision, marker_id, frame, camera_object_id, pass, lens, state}`，`state` 即 `based_on_state`。画布的 HTTP 节点快照不变，仍只返回 `based_on_state`。
- **过时判断**：读取时计算，不落库。对场景当前快照按同样的方式求值、算同一种导出方式的渲染指纹，与 `fingerprint` 比较，不同即 `stale`：
  - 按分镜导出的节点（`marker_id != ""`）：在当前快照里按 `marker_id` 找到分镜，按它**当前的**帧号求值，用它**当前绑定的**摄像机算指纹。分镜已删除、未绑定摄像机或摄像机已删除，都算 `stale`。
    - 分镜挪到别的帧，若求值结果相同则不算过时，若新帧画面变化则算 `stale`。
    - **分镜换绑另一台摄像机算 `stale`**，即使两台摄像机的参数和位置完全相同：指纹计入摄像机 ID，这一点与本条修改之前相同，旧图的指纹因此不变。
  - 按摄像机导出的节点（`marker_id == ""`，含旧节点）：按 `based_on.frame`（旧节点缺省为 `0`）求值，用 `camera_object_id` 算指纹；这台摄像机已不在当前快照里算 `stale`。只修改其他帧关键帧不影响 `based_on.frame` 处画面时不算过时。
  - 指纹只计入求值结果，不计入 `timeline` 和通道本身。所以只改其他帧关键帧或增删无关分镜，这一张不会过时；没有通道和分镜的场景，指纹与本条修改之前完全相同，**指纹版本 `v1:` 不升级**。
  - 指纹计入哪些内容见 `scene-editor-3d` design「渲染模式与导出」，按导出方式区分。改动后又改回原样不算过时。指纹版本与当前不同时算 `stale`，不读旧快照重算（修订 v9，读画布不增加查询；指纹版本只在渲染规则变化时升级，届时旧图本来就该重新导出）。
  - 透明背景（`scene-transparent-background`）：`clay` 和 `lit` 的渲染指纹计入有效透明背景布尔值，`line` 不计入（线稿恒为白底）。落位指纹以 `scene_revision` 对应的实际渲染快照计算，过时检查以画布读取时的当前快照计算。节点 `based_on.transparent_background` 存在（助手按次显式指定导出）时，两次计算均用该布尔值替代各自快照的场景开关，因此单独切换场景开关不影响过时状态。几何、摄像机、材质、灯光等相关改动仍照常触发 `stale`，包括渲染完成后、落位前发生的改动。覆盖值省略时按各自快照的场景开关计算，其他渲染输入相同的情况下，切换开关使 `clay`、`lit` 变为 `stale`、切回恢复 `current`。有效值为 `false` 时从指纹输入里省略该键，指纹版本前缀 `v1:` 与上线前导出的图哈希保持不变。

## data: MODIFY 场景客户端任务

### 用途与存储角色
- **用途**：服务端派给创意空间页面（渲染端）执行的工作（烘焙模型、回看截图、导出），以及它的认领、租约、结果和来源助手运行。
- **存储**：新表 `creative_scene_jobs`（PostgreSQL）。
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
- 成功：`bake_model` 为 `{content_id, content_revision_id, object_ids, revision}`；`render_view` 为 `{image_upload_id, content_revision_id, scene_revision}`（暂存截图及其实际渲染的场景修订）；`export_shots` 与 `api: 导出分镜` 的成功响应相同：`{change_id, scene_revision, nodes:[{marker_id, camera_object_id, pass, node_id, content_revision_id, lens}]}`（`lens` 见 `data: 导出图来源`，修订 v9）。
- 失败：`{code, message}`。`code` 取完成接口的错误码，或服务端写入的 `conflict`（场景单元冲突）、`invalid_result`（结果不合规，例如 manifest 与 GLB 不符、物件超出上限、父级不存在；导出无法放置，例如画布已归档、场景节点已不在画布）、`host_error`（第 3 次租约过期）、`expired`、`cancelled`。`conflict` 时另带 `conflicts`（单元、预期与当前版本、改动者）和 `bake`（`{glb_upload_id, thumbnail_upload_id, module, manifest}`），助手重试时复用这份烘焙产物，不重新编译。

索引：`(account_id, state, created_at)`，用于账号级认领；`(account_id, document_id, state, created_at)`，用于按场景认领；`(state, deadline)`，用于过期扫描；`(run_id)`，用于取消运行时找到它的任务。

### 访问模式与保证
- **认领**：取最早的 `queued` 任务（指定场景时只在该场景内），用 `FOR UPDATE SKIP LOCKED` 改为 `claimed`，写入令牌、会话和租约。由数据库行锁保证同一任务只被一个会话认领（I5）。没有任务时只走索引、不加锁，渲染端在每次失效通知时都会调用。
- **租约回收**：worker 周期扫描（复用 creative-worker 的维护循环），把 `claimed` 且租约已过期的任务改回 `queued`，`attempt` 加 1，清空令牌；`attempt` 达到 3 时改为 `failed`（`host_error`）。把超过 `deadline` 的非终态任务改为 `expired`。终态进入关联任务收尾，前台继续运行，后台生成完成通知。
- **完成**：前台按既有能力、运行期限、Skill 与外发同意复查，验证令牌和租约，落产物并写终态；运行侧在同一事务里写耗时工具任务终态并续跑，不经收尾器。前台复查不通过时按原规则结束运行并取消任务。后台按受理时的账号、对话、目标和任务自身期限复查，仍检查创意能力、租约、令牌和领域写入条件，来源运行作为溯源；写回场景不是外发，不复核外发同意。后台准入拒绝时记录可解释的任务终态。后台任务的终态由源表触发器标记收尾，收尾器写完成通知。无耗时工具任务关联的存量场景任务沿用原终态端口。
- **取消**：运行停止或终止时，同事务把属于前台的非终态场景任务改为 `cancelled` 并清空令牌。后台场景任务由对应后台句柄控制取消，和渲染端完成争同一源任务锁。
- **通知**：表上安装提交后通知触发器，走账号级失效通道（`notify_creative_canvas_changed('account')`）。只在新建、回到 `queued` 和进入终态时通知（触发器 `WHEN` 条件），认领、续租和删除不通知。

### 生命周期与演进
- 终态任务保留 30 天后由维护任务删除；只删任务行，不影响产物。
- 新增 `kind` 时扩展 CHECK，并在 `request` 定义新外形；渲染端只认领自己能执行的 kind（认领请求的 `kinds`）。`export_shots` 的 `request` 新增可选 `frame`（缺省 `0`），旧任务无该字段时照常按第 0 帧导出。

## api: MODIFY 场景时间线命令

### 用途与调用
- **用途**：编辑分镜书签、播放区间、场景级关键帧通道、物件关键帧通道和角色基础姿态。
- **消费者**：前端场景编辑器（outbox）；助手工具 `edit_scene` 经同一领域命令，不经 HTTP。
- **调用**：与 `api: 提交场景命令` 同一端点和外层（`POST /api/v1/creative/documents/{id}/commands`，`Idempotency-Key` 必填，`application/json`）。外壳规则不变：整批原子、按单元乐观并发、每个单元在一批里最多出现一次。
- **权限**：场景属于当前账号，且不在回收站（同 `api: 提交场景命令`）。

### 请求

`operations[]` 中与时间线和动画相关的操作与字段扩展：

| op | 字段 | 规则 | 涉及单元 |
|---|---|---|---|
| `set_timeline` | `timeline`：按键合并，至少写一项：`fps`（integer 1…120）、`markers`（整体替换分镜列表，服务端按 `frame` 非降序稳定存储，允许同帧多个分镜）、`range`（`{start, end}` 或 `null` 清除播放区间） | 一批内 `set_timeline` 最多一个；整批全部操作应用后校验：新增或改绑 `camera_object_id` 的分镜必须指向修改后场景中存在的 `kind = camera` 物件（非空）；既有分镜若 `camera_object_id` 未变且原本为空串或指向已删机位则允许留存 | `timeline` |
| `set_environment` | `environment`（可选，整体替换环境，同 `api: 提交场景命令`）；`animation`（可选，`AnimationPatch`，仅允许 `environment.*` 路径）；二者至少写一项 | 同时携带时先应用 `environment` 再应用 `animation`，可在切换 `sky.kind` 或关雾时同批 `clear` 不兼容通道，或在清通道时同批回写基础值 | `environment` |
| `set_render` | `render`（可选，按键合并渲染设置，同 `api: 提交场景命令`）；`animation`（可选，`AnimationPatch`，仅允许 `render.*` 路径）；二者至少写一项 | 同时携带时先应用 `render` 再应用 `animation`，可在清通道时同批回写基础值 | `render` |
| `add_objects` | `objects[].animation`（完整通道对象）；`objects[].pose`（完整基础姿态） | 外形与校验见 `data: 场景时间线` 与 `data: 场景文档`；用于复制带动画或姿态的物件、撤销删除 | 同 `add_objects` |
| `update_objects` | `updates[].animation`（`AnimationPatch`）；`updates[].pose`（按骨骼合并：`{<骨骼>: {rotation?, position?} \| null}`） | `AnimationPatch` 见下；同一项可同时改基础值（含切换 `light.type` 并 `clear` 旧灯光通道） | 摆放类路径涉及 `object:<id>`；`camera.*`、`light.*`、`pose.*` 涉及 `object:<id>:content`；与同一项基础值改动合并计算 |

`AnimationPatch` 嵌套结构（用于 `update_objects`、`set_environment`、`set_render`）：

| 字段 | 类型 | 必传 | 说明与约束 |
|---|---|---|---|
| `clear` | `string[]` | 否 | 删除整条通道；路径须在对应范围白名单内 |
| `delete` | `Array<{path: string, frame: int}>` | 否 | 删除该帧的关键帧，帧上无关键帧时忽略 |
| `set` | `Array<{path: string, frame: int, value: any, interp?: string}>` | 否 | 按帧插入或覆盖；同一路径同一帧在一项内只能写一次；`interp` 为 `constant` \| `linear` \| `ease_in` \| `ease_out` \| `ease_in_out`（省略按属性连续性补 `linear` 或 `constant`） |

- `AnimationPatch` 至少包含 `clear`、`delete`、`set` 之一，严格按 `clear → delete → set` 顺序应用；通道删空后自动从快照移除。
- **已移除 `marker_id`（BREAKING）**：关键帧命令不再接受 `marker_id`，不产生对 `timeline` 单元的只读依赖，可与 `set_timeline` 同批或跨标签页并发提交。

### 成功响应
200（同一 `Idempotency-Key` 相同请求回放原回执），外形与 `api: 提交场景命令` 完全相同：`revision`、`changed_units`、`annotated_units`、`removed_units`、`reset_required`（均必返，无新增字段）。

### 失败响应

| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `set_timeline` 缺少所有字段或 `range` 不满足 `0 <= start < end <= 100000`；标记 ID 重复或格式不对、帧号越界；新增或改绑分镜的 `camera_object_id` 为空、不存在或不是摄像机；`set_environment`/`set_render` 缺少 `environment`/`render` 与 `animation` 或 `animation` 写了非本单元前缀路径；`animation` 包含已移除的 `marker_id` 等未知字段；通道路径不在白名单、与物件 `kind`/`light.type`/`sky.kind`/`fog` 不兼容（含切换灯光/天空类型或关雾后未在同批 `clear` 旧通道）；关键帧帧号不递增、越界、值越界、四元数长度偏差超 `1e-3`、离散属性写了非 `constant` 插值或写了未知 `interp`；`focus_object_id` 关键帧不可对焦；`expected` 缺少涉及单元；姿态不兼容（`details.incompatible` 同既有规则）。`details.field` 指出字段路径 | 修正后重新提交，不可原样重试 |
| 404 | `not_found` | 场景不存在或不属于当前账号 | 关闭编辑视图 |
| 409 | `creative_document_conflict` | 任一涉及单元的 `rev` 与 `expected` 不符，`details.conflicts` 同现有规则 | 重读最新修订后重新应用或交冲突界面处理 |
| 409 | `creative_state_conflict` | 场景在回收站 | 先恢复场景 |
| 409 | `idempotency_conflict` | 同一 `Idempotency-Key` 用于不同请求体 | 核对原回执或更换幂等键 |
| 413 | `creative_size_limit` | 分镜 > 200、单通道关键帧 > 1000、全场景关键帧（含 `scene.animation`）> 20000，或应用后快照 > 512 KiB；`details.limit` 给出触发的上限 | 减少分镜或关键帧 |

### 交互规则
- **原子性、幂等、并发**：同 `api: 提交场景命令`；整批全成或全败；分镜（`timeline`）与关键帧（对象/环境/渲染单元）并发互不阻塞。
- **姿态与模型的兼容**：同既有规则（`set_instance_model` 带 `drop_incompatible_pose: true` 清理不兼容姿态与骨骼通道并在 `poses_cleared` 返回）。
- **不适用**：分页、异步任务、独立限流（沿用全局请求体上限）。

### 调用示例

示例 1（同帧双机位分镜 + 自由关键帧单批提交）：在第 24 帧创建全景与特写两个分镜，同时在第 0 帧与第 24 帧为轮廓灯强度写入 `ease_in_out` 关键帧：

```json
{
  "operation_id": "2c8e1f4a-9b3d-4e70-a112-6f9c8d0e1a23",
  "client_created_at": "2026-12-01T10:00:00Z",
  "payload": {
    "expected": {
      "timeline": "3",
      "object:sobj_Light7xQ2mN9pL4tR6vW8y:content": "4"
    },
    "operations": [
      {
        "op": "set_timeline",
        "timeline": {
          "markers": [
            { "id": "smk_Wide11111111111111111", "name": "全景", "frame": 24, "camera_object_id": "sobj_CamWide1111111111111" },
            { "id": "smk_Close2222222222222222", "name": "特写", "frame": 24, "camera_object_id": "sobj_CamClose222222222222" }
          ]
        }
      },
      {
        "op": "update_objects",
        "updates": [
          {
            "object_id": "sobj_Light7xQ2mN9pL4tR6vW8y",
            "animation": {
              "set": [
                { "path": "light.intensity", "frame": 0, "value": 80, "interp": "ease_in_out" },
                { "path": "light.intensity", "frame": 24, "value": 240, "interp": "linear" }
              ]
            }
          }
        ]
      }
    ]
  }
}
```

成功响应（200）：

```json
{
  "revision": "43",
  "changed_units": [
    "object:sobj_Light7xQ2mN9pL4tR6vW8y:content",
    "timeline"
  ],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```

示例 2（失败 400 — 新建分镜未绑定摄像机）：

```json
{
  "error": {
    "code": "validation_failed",
    "message": "分镜 smk_Wide11111111111111111 必须绑定有效的摄像机",
    "details": {
      "field": "operations[0].timeline.markers[0].camera_object_id"
    }
  }
}
```

### 兼容与变更
- **破坏性变更（BREAKING）**：
  - 移除 `CreativeSceneAnimationPatch.marker_id`（客户端若继续提交将触发未知字段 400）；
  - 新建分镜或修改分镜 `camera_object_id` 时拒绝空串（须绑定有效摄像机）。
- **放宽约束**：允许多个分镜共用同一帧号（移除同帧重复 400 校验）。
- 同步更新 `api/openapi.yaml` 并经 `make generate` 更新 Go/TS 生成物；前后端同一版本上线。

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
| `effective_transparent_background` | boolean | 条件必传 | 渲染端实际给白模、材质光照使用的背景模式。含任一该导出方式且 `scene_revision` 对应的场景开关为 `true` 时必传。仅线稿的有效值为 `false` |
| `shots` | array，1–32 | 是 | 每个分镜（或每台摄像机）一项；节点按这个顺序逐行排列 |
| `shots[].marker_id` | string | 与 `camera_object_id` 二选一 | 在 `scene_revision` 的 `timeline.markers` 里存在，且绑定的摄像机在该修订里存在、`kind=camera`。分镜不重复。不可与 `frame` 同传；渲染端按这个分镜的帧求值、用它的摄像机出图 |
| `shots[].camera_object_id` | string | 与 `marker_id` 二选一 | 在 `scene_revision` 里存在且 `kind=camera`；摄像机不重复。无论场景是否有分镜均可用于按摄像机 + 指定帧导出 |
| `shots[].frame` | integer `0…100000` | 否 | 仅与 `camera_object_id` 同用（与 `marker_id` 同传返回 400）；指定渲染与落位求值的帧号，省略缺省为 `0`（向后兼容旧客户端） |
| `shots[].images` | array，1–3 | 是 | `{pass:"clay"\|"line"\|"lit", upload_id}`，同一镜头内 `pass` 不重复；暂存图片就绪、未消费、类型为图片。全部镜头合计 ≤ 48 张 |

一次请求里的 `shots` 只能全部用 `marker_id`，或全部用 `camera_object_id`。

- 手动导出与助手任务均通过 `POST /api/v1/creative/uploads` 建立图片暂存会话。`target` 含 `kind: "staged"` 及 `scene_export: {canvas_id, scene_node_id}`。建会话时校验当前账号可写画布及其场景节点，文件仍走分片上传、媒体校验和账号存储额度。建会话与媒体校验均以单张 320 MiB 限制原图。
- 绑定场景的图片暂存项仅可由该场景的手动导出或助手任务消费。旧页面的通用暂存项仍可用原有分镜落位流程消费。普通上传的默认单张上限为 25 MiB。

### 成功响应
200：`{change_id, scene_revision, nodes:[{marker_id, camera_object_id, pass, node_id, content_revision_id, lens}]}`。
- `marker_id` 在按摄像机导出时为 null；`camera_object_id` 总是返回，是渲染所用的摄像机。
- 节点经画布命令层在一次修改里创建，可以在画布上一次撤销。`lens` 与节点 `based_on.lens` 相同，按本次求值帧的摄像机计算；`based_on.frame` 记录实际求值帧号（按摄像机且为 0 帧时可省略，读取按 0 处理）。
- 位置：从场景节点右侧 80 起，每个镜头一行、每种方式一列（按 `clay`、`line`、`lit` 的顺序），节点宽 300、高按这一帧摄像机的画幅；整块与同一父级下的已有节点相交时，下移到相交节点下方。
- 标题：按分镜导出时，分镜名非空就用分镜名，否则用「分镜 N」（N 是它在列表里的序号）；按摄像机导出时，摄像机 `label` 非空就用它，否则用物件名（非 0 帧时附「 · 第 N 帧」）。后面接「 · clay」「 · 线稿」或「 · 材质光照」。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 外形非法；`pass` 重复；分镜或摄像机重复；同一请求混用 `marker_id` 和 `camera_object_id`；`marker_id` 与 `frame` 同传；`frame` 超出 `0…100000`；分镜不存在于该修订、未绑定摄像机或绑定的摄像机不存在；摄像机不存在于该修订；`scene_revision` 晚于当前修订或不存在 | 修正 |
| 404 | `not_found` | 场景、画布或场景节点不存在，不属于当前账号，或场景节点不指向这个场景 | 停止 |
| 409 | `archived_read_only` | 画布已归档（沿用画布现有错误码） | 恢复画布后重新导出 |
| 409 | `creative_state_conflict` | 场景在回收站 | 丢弃暂存图片 |
| 409 | `creative_upload_unavailable` | 暂存图片不存在、未就绪、已过期、已被消费、不是图片或绑定到另一个场景 | 重新上传后用新的 operation id 重试 |
| 413 | `creative_size_limit` | 图片合计超过 48 张，或画布节点数超过上限 | 分次导出 |

### 交互规则
- **背景模式校验**（`scene-transparent-background`）：按请求中实际渲染的 `scene_revision` 确定期望值。回报字段存在时必须与期望一致，显式 `null` 属于外形错误。应传而缺少或报告不符时返回 `400 validation_failed`，提示「导出背景设置不一致，请刷新页面后重新导出」。在消费暂存图和写入节点前校验，拒绝时整批无节点，客户端按现有规则丢弃暂存图。
- **原子性**：全部节点一起创建或都不创建。
- **幂等**：沿用公共约定。网络中断、超时或 5xx 时，用同一 operation id 和 `client_created_at` 重试，得到同一组节点；只有服务端明确拒绝（4xx）时才丢弃暂存图片。
- **过时**：后续场景修改不影响已创建的节点；过时提示由节点视图计算（`data: 导出图来源`）。

### 调用示例
```json
{"operation_id": "4d5e6f70-8192-4a3b-9c4d-5e6f708192a3", "client_created_at": "2026-12-01T14:00:00Z",
 "payload": {"canvas_id": "ccv_12ab", "scene_node_id": "cnode_34cd", "scene_revision": "42",
   "shots": [{"camera_object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ", "frame": 25,
              "images": [{"pass": "clay", "upload_id": "cupl_dd44"}, {"pass": "line", "upload_id": "cupl_ee55"}]}]}}
```
```json
{"change_id": "cchg_56ef", "scene_revision": "42", "nodes": [
  {"marker_id": null, "camera_object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ", "pass": "clay", "node_id": "cnode_78a1", "content_revision_id": "ccrev_a1b2",
   "lens": {"focal_mm": 50, "depth_of_field": false, "f_stop": 2.8, "focus_m": 10, "focus_object_name": ""}},
  {"marker_id": null, "camera_object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ", "pass": "line", "node_id": "cnode_78a2", "content_revision_id": "ccrev_a1b3",
   "lens": {"focal_mm": 50, "depth_of_field": false, "f_stop": 2.8, "focus_m": 10, "focus_object_name": ""}}]}
```
```json
{"error": {"code": "validation_failed", "message": "分镜 smk_L1m2N3o4P5q6R7s8T9u0V 绑定的摄像机在修订 42 中已删除"}}
```

### 兼容与变更
- `shots[]` 新增可选字段 `frame`（仅配合 `camera_object_id` 使用，省略缺省 `0`），属于向后兼容扩展；旧客户端不传 `frame` 时行为完全不变。

## api: MODIFY 完成场景客户端任务

### 用途与调用
- **用途**：渲染端提交任务结果（成功或失败）。服务端在同一事务里落结果、改终态并登记助手任务收尾条件。
- **调用**：`POST /api/v1/creative/scene-jobs/{job_id}/complete`，`Idempotency-Key` 必填，外层为公共约定。
- **权限**：任务属于当前账号，`claim_token` 匹配，且租约未过期。

### 请求
`payload`：

| 字段 | 类型 | 必传 | 说明 |
|---|---|---|---|
| `claim_token` | string | 是 | — |
| `outcome` | `"succeeded"` \| `"failed"` | 是 | — |
| `error` | `{code, message}` | 失败时 | `code` 取值：`compile_error`、`compile_timeout`、`limit_exceeded`、`render_error`、`host_error`（宿主侧失败：媒体校验失败、WebGL 上下文丢失、代码加载失败等）；`message` ≤ 4000 字符，会原样交给助手 |
| `bake` | object | `kind=bake_model` 且成功时 | 同现行契约（`{glb_upload_id, thumbnail_upload_id, manifest, module, faces}`） |
| `render` | object | `kind=render_view` 且成功时 | `{image_upload_id, scene_revision}`：暂存图片（JPEG，长边 1024），以及渲染端实际渲染的场景修订（不得大于当前修订） |
| `export` | object | `kind=export_shots` 且成功时 | `{scene_revision, shots, effective_transparent_background?}`：实际渲染修订、图片清单和实际背景模式。`shots` 的结构与 `api: 导出分镜` 相同，必须正好覆盖任务 `request` 的分镜（`marker_ids`）或摄像机（`camera_object_ids`）及导出方式；按摄像机导出时，每项 `shots[].frame`（省略按 `0`）必须与任务 `request.frame`（省略按 `0`）完全一致，按分镜导出时不得携带 `frame`。服务端在保存点内按 `api: 导出分镜` 的规则放置节点（位置、标题、`based_on`），放到任务 `request` 的画布和场景节点旁，写入者记为助手的 `run_id` |

### 成功响应
200：`{job_id, state, result}`，`result` 结构见 `data: 场景客户端任务`。`state` 为 `succeeded` 或 `failed`，`conflict` / `invalid_result` 分类同现行契约。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 请求外形不对：缺少与 kind 对应的结果字段、错误码非法、`export.shots` 与任务请求的分镜/摄像机、导出方式或按摄像机导出时的 `frame`（含缺省 0）不一致，或显式 `null` 非法字段。任务不变 | 修正 |
| 404 | `not_found` | 任务不存在或不属于当前账号 | 放弃 |
| 409 | `creative_state_conflict` | 任务已不是 `claimed`、令牌不匹配或租约已失效；或前台关联运行复查不通过（运行已结束，任务已取消） | 丢弃产物；任务会被重新认领、已过期或已取消 |
| 409 | `creative_upload_unavailable` | 暂存上传不存在、已过期或已被消费 | 租约仍有效时重新上传，用新的 operation id 重试 |
| 409 | `idempotency_conflict` | 公共约定 | — |

### 交互规则
- **背景模式校验、原子性与幂等**：沿用现行契约。按摄像机导出时的帧号核对同样在消费暂存图和创建节点前执行，拒绝时任务不变且不消费上传。

### 兼容与变更
- 按摄像机导出的 `export.shots[].frame` 省略按 `0` 核对，与旧任务无 `frame` 字段保持兼容；若任务指定了非零 `frame` 而回报缺省或帧号不符，或任务未指定 `frame` 而回报非零帧，均返回 `400 validation_failed`。

## api: MODIFY 助手场景工具的输入与写入结果

### `read_scene@1`（BREAKING）

| 字段 | 类型 / 必传 | 说明与约束 |
|---|---|---|
| `document_id` | string，必传 | 场景文档 ID |
| `frame` | integer `0…100000`，可选 | 替换已移除的 `shot` 参数（显式 `null` 返回拒绝）；指定后按该帧求值返回场景环境、曝光与物件状态（响应附 `at_frame`），省略时返回基础值 |
| `object_ids` | string[]，可选（≤ 200） | 只读这些物件的完整详情 |
| `include_code` | string[]，可选（≤ 3） | 附对应模型修订的代码 |

- 返回 `timeline.shots[]`（每项含 `id`、`name`、`frame`、`camera_object_id`、`camera_name`）与可选 `timeline.range`，作为助手定位分镜坐标的索引。
- 顶层 `animation` 返回场景级关键帧通道（有通道时返回）；物件详情（未裁剪时）返回 `animated` 通道路径列表及 `animation` 实际关键帧数据。当结果超过工具返回字节预算时，优先保留目标帧求值结果与 `animated` 路径清单，按序裁剪 `code` → `objects[].animation` → 顶层 `animation` → 物件细节 → 尾部物件，并附明确截断说明（建议通过 `object_ids` 缩小范围，若单物件或顶层关键帧仍超预算则改用 `read_scene(frame=...)` 按需读目标帧求值）。传入已移除的 `shot` 参数或显式 `"frame": null` 返回 `creative_tool_refused`。

### `edit_scene@1`（BREAKING）

已获场景权限的调用者通过既有的场景文档 ID 和读取基线提交原子批次。普通写入需要 `based_on_revision`。单独撤回按现有撤回规则执行。已提交的同一步骤恢复时先按既有操作回执重放，不因升级后新参数校验把历史已成功步骤错判失败。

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

不传 `frame` 时可直接写全局结构、基础值（对已有通道的属性须同项 `animation.clear`，否则报错提示改用 `frame` / `animation` 或先清除通道）或经 `animation` 写任意多帧曲线。传入已移除的 `shot` / `only_in_shot` / `copy_from`、显式 `null`、缺失或互斥参数返回 `creative_tool_refused`，整批回滚。修订冲突和回执重放沿用既有语义。

### `write_model@1`

目标保持 `add` 或 `replace` 二选一。新任务给非空 `code` 或可复用的 `base_content_revision_id`。冲突重试给 `retry_job_id`，与前两种来源及 `params` 互斥。参数错误在入队前返回具体提示。

### `export_shots@1`

除既有的 `document_id`、`shots`（`marker_ids`）、`camera_object_ids`、`passes`、`transparent_background` 外，新增可选整数参数 `frame`（`0…100000`，默认 `0`，显式 `null` 返回拒绝）：
- `frame` 仅用于按摄像机导出（传 `camera_object_ids`，或场景无分镜且同时省略 `shots` 与 `camera_object_ids` 时）；凡解析后为按分镜导出（显式传 `shots`，或场景已有分镜且同时省略 `shots` 与 `camera_object_ids`）时携带 `frame`（含 `0`）均返回 `creative_tool_refused`。
- `transparent_background` 语义不变：显式传入 `true` / `false` 时覆盖本次 `clay`/`lit` 导出背景模式并写入 `based_on.transparent_background`；省略时跟随导出时刻的场景开关。
