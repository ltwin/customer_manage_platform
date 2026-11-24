<!-- 本 Epic 全部目标契约均由子项 1（scene-timeline-foundation）完整交付。 -->

## patterns: MODIFY 关键帧求值

- 约定：
  - 场景按帧求值只有一套规则，Go（`backend/internal/creativescene/evaluate.go`）与 TS（`frontend/src/creative-scene/timeline/evaluate.ts`）各实现一份，两端跑同一份测试向量：`backend/internal/creativescene/testdata/keyframe_eval.json`（由 `testdata/keyframe_eval_gen.py` 生成），由 `make generate` 复制到前端 `frontend/src/creative-scene/timeline/keyframe_eval.gen.json`，`make generate-check` 比对漂移。改规则时先改生成脚本与测试向量。
  - 帧号是非负整数。通道的关键帧按帧号严格递增。
  - 帧在第一个关键帧之前时取第一个关键帧的值，在最后一个关键帧之后时取最后一个的值；命中某关键帧帧号时直接取该关键帧的值。
  - 帧落在两个相邻关键帧 `a`（左）与 `b`（右）之间时，按左边关键帧 `a.interp` 计算：
    - 离散属性（`discrete`：布尔、枚举、字符串及 `aspect`、`sensor_mm`、`focus_object_id`）只允许 `constant`，直接取左值。
    - `a.interp == "constant"` 直接取左值。
    - 其余 4 档先计算线性进度 `t = (frame - a.frame) / (b.frame - a.frame)`（`0 < t < 1`），再映射缓动因子 `u`：
      - `linear`：`u = t`
      - `ease_in`：`u = t^3`
      - `ease_out`：`u = 1 - (1 - t)^3`
      - `ease_in_out`：`t < 0.5` 时 `u = 4 * t^3`，否则 `u = 1 - ((-2 * t + 2)^3) / 2`
    - 按通道采样类型用 `u` 计算插值结果：
      - `number` / `vector`：数值和数组逐分量线性插值 `a + (b - a) * u`。
      - `quaternion`：点积为负时先把右值取反（走最短路径），再按 `u` 做球面线性插值并归一化；夹角小于 `1e-6` 弧度时退化为线性插值后归一化。
      - `color`（`#rrggbb`）：解析左右关键帧颜色（大小写不敏感的 6 位十六进制 `#rrggbb`）为 sRGB 三通道整数 `[0, 255]`，每通道按 `clamp(floor(ca + (cb - ca) * u + 0.5), 0, 255)` 四舍五入并格式化为小写 `#rrggbb`；仅在两键之间插值时格式化为小写，命中关键帧、端点外推或 `constant` 保持时原样返回所存字符串（避免破坏既有大写十六进制颜色场景的渲染指纹）。
      - `time_hhmm`（`"HH:MM"`，`00:00`…`23:59`）：换算为当日分钟整数 `m = hour * 60 + minute`（`0…1439`），按 `clamp(floor(ma + (mb - ma) * u + 0.5), 0, 1439)` 四舍五入并格式化回两位 `"HH:MM"`。
  - 求值覆盖两层通道，且不改写输入快照：
    - 场景级通道 `scene.animation`（`environment.*`、`render.*`）写回求值结果的 `scene.environment` / `scene.render`；求值后若 `environment.fog != null` 且 `fog.far <= fog.near`，确定性钳位 `fog.far = fog.near + 0.001`。
    - 物件级通道 `objects[].animation` 写回对应物件的基础字段（骨骼通道写回 `pose` 后按 `data: 场景文档`「姿态」规范化）。
    - 求值后的场景（Go `EvaluateAt` 与 TS `evaluateAt` 两端均如此）去掉 `timeline`、`scene.animation` 和各物件的 `animation`，基础值保留在原快照中但不参与该帧；前端面板从存储快照读取时间线元数据，共用测试向量直接比对完整求值输出并断言三处元数据均已剥离。
  - 求值结果的使用方：渲染、导出、渲染指纹、助手按分镜读取。不要在别处另写插值。
- 为什么：服务端按求值结果算渲染指纹，编辑器按求值结果播放与出图，两边差一点就会误报过时或导出与视口不一致。规则很小，在 Go 与 TS 各实现一份并用共用测试向量锁死，比引入跨端运行时简单可靠；颜色采用 sRGB 逐通道整数四舍五入、时刻采用分钟四舍五入，避免跨平台 `pow` 浮点尾数引发的 1 LSB 指纹漂移。
- 不适用于：手调贝塞尔控制柄和曲线编辑（后续加 `interp = "bezier"` 时扩展本条）；蒙皮后的顶点不由求值器计算，求值器只给出骨骼通道的值。
- 例子：`backend/internal/creativescene/evaluate.go`（`EvaluateAt` / `sampleKeys`）与 `frontend/src/creative-scene/timeline/evaluate.ts`（`evaluateAt` / `sampleKeys`），测试向量在 `backend/internal/creativescene/testdata/keyframe_eval.json`。

## data: MODIFY 场景时间线

### 用途与存储角色
- **用途**：扩展 `data: 场景文档`，记录分镜标记、播放区间、场景级环境/曝光关键帧通道和物件属性关键帧通道。一个场景因此可以既承载多分镜构图切换，也支持任意帧自由插帧与实时动画过渡预览，没有通道的属性所有帧共用基础值。
- **存储**：与场景文档相同，位于快照载荷（`schema_version = 1`）内：`scene.timeline` 在 `timeline` 单元内；`scene.animation` 按路径前缀归入 `environment` 和 `render` 单元；`objects[].animation` 按属性归入物件现有的两个单元（见下「单元」）。不新增表、列或并发单元。
- **角色**：权威主数据。按帧求值的结果是派生量，不落库（`patterns: 关键帧求值`）。
- **所有权**：只有 `creativescene` 经场景命令写入（`api: 场景时间线命令`），写入者是摄影师（编辑器）或助手（`edit_scene`）。读取方是编辑器、渲染端、渲染指纹和助手工具。

### 结构与身份

`scene.timeline`：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `scene.timeline` | object | 否 | 读取没有这个字段的快照时补 `{fps: 24, markers: []}` |
| `timeline.fps` | integer 1…120 | 是 | 24。用于时间线刻度显示与编辑器实时播放帧率换算，不影响静态分镜导出 |
| `timeline.range` | `{start: integer, end: integer}` 或省略 | 否 | 编辑器播放循环起止帧区间；约束 `0 <= start < end <= 100000`。旧快照省略此字段，读取不强制补齐，由编辑器按分镜与关键帧范围推算显示 |
| `timeline.markers[]` | array，≤ 200 | 是 | 按 `frame` 升序存储（服务端写入时排序） |
| `markers[].id` | string，`smk_<21 位 nanoid>` | 是 | 客户端生成，场景内唯一，删除后不复用（同物件 ID 的规则） |
| `markers[].name` | string ≤ 80 字符 | 是 | 可为空串；界面上为空时显示「分镜 N」（按帧序编号） |
| `markers[].frame` | integer 0…100000 | 是 | **场景内不重复** |
| `markers[].camera_object_id` | string，物件 ID 或 `""` | 是 | 写入时非空就必须指向修改后场景里 `kind = camera` 的物件；之后摄像机被删除不算违反契约，这个分镜视为「未绑定摄像机」，不能导出或回看，编辑器和助手工具都会提示 |

`scene.animation` 与 `objects[].animation` 共用通道结构：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `scene.animation` | object，键为场景级通道路径 | 否 | 缺省 `{}`；没有通道时存储时去掉这个字段 |
| `objects[].animation` | object，键为物件级通道路径 | 否 | 缺省 `{}`；没有通道时存储时去掉这个字段 |
| `animation.<path>.keys[]` | array，1…1000 项 | 是 | 帧号严格递增；没有关键帧的通道不存储 |
| `keys[].frame` | integer 0…100000 | 是 | — |
| `keys[].value` | 按路径的类型 | 是 | 约束与对应的基础值字段相同；四元数写入时长度与 1 的差 ≤ 1e-3，存储时归一化；颜色遵循既有 `^#[0-9a-fA-F]{6}$` 正则并原样存储（与基础颜色字段一致，不强制改写大小写，确保分镜隔离锚定历史场景时不改变其他分镜渲染指纹） |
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

### 自由关键帧与分镜标记
- **规则**（取代原不变量 P8）：通道只要有 `1…1000` 个帧号严格递增且值合法的关键帧即合法，**不再强制要求在每个分镜帧上都有直接关键帧**。任意帧均可自由插入、移动、复制、删除关键帧。
- **求值与渲染**：每个分镜标记（`timeline.markers[]`）表示一个命名采样帧与绑定摄像机；渲染、渲染指纹、导出和助手按分镜读取统一调用 `EvaluateAt(scene, marker.frame)`（见 `patterns: 关键帧求值`）。即使通道在某分镜帧上无直接关键帧，其值也由前后关键帧插值或首尾端点钳位确定性得出。
- **协作辅助语义（由客户端/助手层提供，服务端不强拦）**：
  - **「只改当前分镜」隔离保护与并发读依赖**：助手 `edit_scene(shot=S)` 以及编辑器在分镜帧首次为无通道属性打帧（或开启自动关键帧在分镜帧写入）时，在写入目标帧的同时自动比对其他所有已命名分镜的求值结果，凡会被首尾外推或区间插值波及的其他分镜帧自动同批锚定其修改前的求值结果，确保其他分镜画面与渲染指纹 100% 不变；此类分镜隔离写入携带 `animation.marker_id` 并在 `expected` 中附带计算时的 `timeline` 修订号作为**只读依赖**，防止并发挪镜/增删分镜导致关键帧落到过期帧号（见 `api: 场景时间线命令`）；
  - **「自由过渡」编辑**：摄影师在摄影表自由插/删/挪帧、在非分镜帧打帧或助手按自由帧号写过渡动画时，不自动补锚点、不携带 `marker_id`、仅校验被写属性自身单元；若通道在某分镜帧上无直接关键帧，编辑器时间线仅呈现温和的插值点标记，不报错、不阻拦写入；
  - **分镜增删改与联动挪镜**：编辑器与助手在新建/复制/删除分镜或联动挪动分镜（`linkKeys = true` / `update_shot`）时，仅搬移或删除**源分镜帧上已存在的直接关键帧**（搬移到目标帧时若目标帧该通道已有自由关键帧，则由被搬移的分镜关键帧替换）；源分镜帧上没有直接关键帧的纯插值通道**不补造关键帧**，在新帧位置按求值规则自然重新采样（并保留目标帧该通道原有自由关键帧）。非联动挪动分镜（`linkKeys = false`）仅修改 `marker.frame`，不改动任何关键帧。

### 单元
- `timeline` 单元存 `scene.timeline` 的全部内容（含 `fps`、`range`、`markers`）。
- 通道不新增单元，归入对应基础属性所在单元：
  - 场景级 `environment.*` 路径归入 `environment` 单元；
  - 场景级 `render.*` 路径归入 `render` 单元；
  - 物件摆放类路径（`transform.*`、`visible`）归入 `object:<id>`；
  - 物件内容类路径（`camera.*`、`light.*`、`pose.*`）归入 `object:<id>:content`。
- 改通道与改同一属性的基础值在同一单元做并发控制；单元总数（上限 4096）保持不变。

### 客户端任务的分镜字段
`render_view`（`marker_id`、`frame`）与 `export_shots`（`marker_ids`、`nodes[].marker_id`）的字段外形与规则保持不变，求值均走新版 `patterns: 关键帧求值`（包含场景级环境/曝光与灯光通道、5 档插值）。

### 访问模式与保证
- **写**：按 `api: 场景时间线命令` 在文档行锁内校验并应用，与其他场景命令同一事务。由应用保证：
  - 标记 ID 唯一、帧号不重复、摄像机引用合法；`range`（如提供）满足 `0 <= start < end <= 100000`。
  - 通道路径在白名单内，并与 `scene` / 物件 `kind` / 当前 `light.type` / `sky.kind` / `fog` 状态兼容。
  - 关键帧帧号严格递增、插值枚举合法、值域合法。
  - 全场景关键帧总数（`scene.animation` 与 `objects[].animation` 合计）≤ 20000，快照仍 ≤ 512 KiB。
- **读**：读取场景时随快照原样返回；服务端解码时补齐 `timeline` 缺省值与各通道关键帧缺省 `interp`。
- **求值**：按 `patterns: 关键帧求值`。渲染指纹、导出放置和助手读取在服务端求值；编辑器和渲染端在浏览器里求值。
- **删除**：删除物件时，它的通道随物件一起删除；被删的摄像机仍可能被分镜引用。
- **恢复**：`restore` 和 `restore_units` 按单元恢复：`timeline` 单元恢复分镜标记与播放区间；`environment` 单元恢复环境及 `scene.animation` 中的 `environment.*` 通道；`render` 单元恢复渲染设置及 `scene.animation` 中的 `render.*` 通道；物件单元恢复时，该单元对应的通道一起恢复。

### 生命周期与演进
- 不迁移：无 `scene.animation`、`timeline.range`、仅含 `linear`/`constant` 的存量快照直接可读，求值结果、画面与渲染指纹完全不变。
- 前后端同一版本上线：旧后端不认识 `scene.animation`、`timeline.range`、新增 `light.*` 路径和 `ease_*` 插值，写入后的修订仅做前向修复（与既有策略一致）。
- 后续：
  - `interp = "bezier"` 及曲线控制柄（Graph Editor 时扩展）；
  - 材质参数动画通道；
  - 密集动画拆出快照存储。

## api: MODIFY 场景时间线命令

### 用途与调用
- **用途**：编辑分镜标记、播放区间、场景级关键帧通道、物件关键帧通道和角色基础姿态。
- **消费者**：前端场景编辑器（outbox）；助手工具 `edit_scene` 经同一领域命令，不经 HTTP。
- **调用**：与 `api: 提交场景命令` 同一端点和外层（`POST /api/v1/creative/documents/{id}/commands`，`Idempotency-Key` 必填，`application/json`）。外壳规则不变：整批原子、按单元乐观并发、每个单元在一批里最多出现一次。
- **权限**：场景属于当前账号，且不在回收站（同 `api: 提交场景命令`）。

### 请求

`operations[]` 中与时间线和动画相关的操作与字段扩展：

| op | 字段 | 规则 | 涉及单元 |
|---|---|---|---|
| `set_timeline` | `timeline`：按键合并，至少写一项：`fps`（integer 1…120）、`markers`（整体替换分镜列表，服务端按 `frame` 升序存储）、`range`（`{start, end}` 或 `null` 清除播放区间） | 一批内 `set_timeline` 最多一个 | `timeline` |
| `set_environment` | `environment`（可选，整体替换环境，同 `api: 提交场景命令`）；`animation`（可选，`AnimationPatch`，仅允许 `environment.*` 路径）；二者至少写一项 | 同时携带时先应用 `environment` 再应用 `animation`，可在切换 `sky.kind` 或关雾时同批 `clear` 不兼容通道，或在清通道时同批回写基础值 | `environment` |
| `set_render` | `render`（可选，按键合并渲染设置，同 `api: 提交场景命令`）；`animation`（可选，`AnimationPatch`，仅允许 `render.*` 路径）；二者至少写一项 | 同时携带时先应用 `render` 再应用 `animation`，可在清通道时同批回写基础值 | `render` |
| `add_objects` | `objects[].animation`（完整通道对象）；`objects[].pose`（完整基础姿态） | 外形与校验见 `data: 场景时间线` 与 `data: 场景文档`；用于复制带动画或姿态的物件、撤销删除 | 同 `add_objects` |
| `update_objects` | `updates[].animation`（`AnimationPatch`）；`updates[].pose`（按骨骼合并：`{<骨骼>: {rotation?, position?} \| null}`） | `AnimationPatch` 见下；同一项可同时改基础值（含切换 `light.type` 并 `clear` 旧灯光通道） | 摆放类路径涉及 `object:<id>`；`camera.*`、`light.*`、`pose.*` 涉及 `object:<id>:content`；与同一项基础值改动合并计算 |

`AnimationPatch` 嵌套结构（用于 `update_objects`、`set_environment`、`set_render`）：

| 字段 | 类型 | 必传 | 说明与约束 |
|---|---|---|---|
| `marker_id` | `string`（`smk_<21 位 nanoid>`） | 否 | **分镜隔离写入只读依赖守卫**：仅「只改当前分镜」作用域写入（编辑器分镜帧隔离打帧、`onlyInShot`、助手 `edit_scene(shot=S)`）携带，自由帧写入省略。存在时：① `expected` 必须额外携带计算时的 `timeline` 单元修订号，服务端在文档行锁内校验其未过期，过期返回 409 `creative_document_conflict`（`conflicts` 含 `unit: "timeline"`），调用方重读最新快照按分镜新位置重算后重试；② 该分镜必须存在于当前 `scene.timeline.markers` 且 `set` 至少包含该分镜当前帧号，且同批不得与 `set_timeline` 混用；③ **`timeline` 仅为只读依赖：提交成功后不推进 `unit_revs.timeline`，也不将 `timeline` 写入 `changed_units`、`annotated_units`、`removed_units` 或 `RunChanges`** |
| `clear` | `string[]` | 否 | 删除整条通道；路径须在对应范围白名单内 |
| `delete` | `Array<{path: string, frame: int}>` | 否 | 删除该帧的关键帧，帧上无关键帧时忽略 |
| `set` | `Array<{path: string, frame: int, value: any, interp?: string}>` | 否 | 按帧插入或覆盖；同一路径同一帧在一项内只能写一次；`interp` 为 `constant` \| `linear` \| `ease_in` \| `ease_out` \| `ease_in_out`（省略按属性连续性补 `linear` 或 `constant`） |

- `AnimationPatch` 至少包含 `clear`、`delete`、`set` 之一，严格按 `clear → delete → set` 顺序应用；通道删空后自动从快照移除。
- **不再要求在分镜帧补齐关键帧**：调用方可在任意帧自由增删改关键帧，不再因分镜帧无直接关键帧被服务端拒绝。

### 成功响应
200（同一 `Idempotency-Key` 相同请求回放原回执），外形与 `api: 提交场景命令` 完全相同：`revision`、`changed_units`、`annotated_units`、`removed_units`、`reset_required`（均必返，无新增字段）。

### 失败响应

| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `set_timeline` 缺少所有字段或 `range` 不满足 `0 <= start < end <= 100000`；标记 ID 重复或格式不对、帧号重复或越界、`camera_object_id` 不指向摄像机；`set_environment`/`set_render` 缺少 `environment`/`render` 与 `animation` 或 `animation` 写了非本单元前缀路径；`animation.marker_id` 格式不对、对应分镜不存在、`set` 不含该分镜帧、与 `set_timeline` 混用或 `expected` 缺少 `timeline`；通道路径不在白名单、与物件 `kind`/`light.type`/`sky.kind`/`fog` 不兼容（含切换灯光/天空类型或关雾后未在同批 `clear` 旧通道）；关键帧帧号不递增、越界、值越界、四元数长度偏差超 `1e-3`、离散属性写了非 `constant` 插值或写了未知 `interp`；`focus_object_id` 关键帧不可对焦；`expected` 缺少涉及单元；姿态不兼容（`details.incompatible` 同既有规则）。`details.field` 指出字段路径（例如 `operations[0].animation.set[0].value`）。**原 P8 缺帧拒绝（`details.missing`）已移除** | 修正后重新提交，不可原样重试 |
| 404 | `not_found` | 场景不存在或不属于当前账号 | 关闭编辑视图 |
| 409 | `creative_document_conflict` | 任一涉及单元（含 `animation.marker_id` 声明的只读依赖 `timeline`）的 `rev` 与 `expected` 不符，`details.conflicts` 同现有规则 | 重读最新修订后按新状态重算（如仅 `timeline` 冲突且目标分镜仍在则自动按新帧号重算隔离关键帧）或交冲突界面处理 |
| 409 | `creative_state_conflict` | 场景在回收站 | 先恢复场景 |
| 409 | `idempotency_conflict` | 同一 `Idempotency-Key` 用于不同请求体 | 核对原回执或更换幂等键 |
| 413 | `creative_size_limit` | 分镜 > 200、单通道关键帧 > 1000、全场景关键帧（含 `scene.animation`）> 20000，或应用后快照 > 512 KiB；`details.limit` 给出触发的上限 | 减少分镜或关键帧 |

### 交互规则
- **原子性、幂等、并发**：同 `api: 提交场景命令`；整批全成或全败。
- **姿态与模型的兼容**：同既有规则（`set_instance_model` 带 `drop_incompatible_pose: true` 清理不兼容姿态与骨骼通道并在 `poses_cleared` 返回）。
- **与助手 `read_scene` / `edit_scene` 的协同**：`read_scene` 移除 `shot_key_gaps`；`edit_scene` 支持在分镜或指定帧写入灯光与场景级环境/曝光通道及 5 档 `interp`。
- **不适用**：分页、异步任务、独立限流（沿用全局请求体上限）。

### 调用示例

示例 1（自由关键帧 + 场景级环境/曝光 + 灯光 5 档缓动 + 播放区间，单批原子提交）：给分镜外的第 15 帧与第 60 帧为轮廓灯强度、太阳高度和曝光打 `ease_in_out` 关键帧，并设置播放区间 `0…80`：

```json
{
  "operation_id": "2c8e1f4a-9b3d-4e70-a112-6f9c8d0e1a23",
  "client_created_at": "2026-11-24T09:00:00Z",
  "payload": {
    "expected": {
      "timeline": "3",
      "environment": "5",
      "render": "2",
      "object:sobj_Light7xQ2mN9pL4tR6vW8y:content": "4"
    },
    "operations": [
      {
        "op": "set_timeline",
        "timeline": { "range": { "start": 0, "end": 80 } }
      },
      {
        "op": "set_environment",
        "animation": {
          "set": [
            { "path": "environment.sky.sun_elevation_deg", "frame": 0, "value": 32, "interp": "ease_in_out" },
            { "path": "environment.sky.sun_elevation_deg", "frame": 60, "value": 4, "interp": "linear" }
          ]
        }
      },
      {
        "op": "set_render",
        "animation": {
          "set": [
            { "path": "render.exposure_ev", "frame": 0, "value": 0, "interp": "ease_in_out" },
            { "path": "render.exposure_ev", "frame": 60, "value": 1.8, "interp": "linear" }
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
                { "path": "light.intensity", "frame": 15, "value": 180, "interp": "ease_in_out" },
                { "path": "light.color", "frame": 15, "value": "#ffd29b", "interp": "ease_out" }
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
    "environment",
    "object:sobj_Light7xQ2mN9pL4tR6vW8y:content",
    "render",
    "timeline"
  ],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```

示例 2（失败 400 — 聚光切换为点光时未同批清除 `light.angle` 通道）：

```json
{
  "error": {
    "code": "validation_failed",
    "message": "物件 sobj_Light7xQ2mN9pL4tR6vW8y：点光（point）不支持通道 light.angle，请在同一次更新的 animation.clear 中清除",
    "details": {
      "field": "operations[0].updates[0].light.type"
    }
  }
}
```

示例 3（失败 409 — 场景环境单元已被助手修改）：

```json
{
  "error": {
    "code": "creative_document_conflict",
    "message": "文档已被修改",
    "details": {
      "conflicts": [
        { "unit": "environment", "expected_rev": "5", "current_rev": "6" }
      ]
    }
  }
}
```

### 兼容与变更
- `set_environment`、`set_render`、`set_timeline` 与 `update_objects` 的扩展均向后兼容既有请求体；旧客户端发送的请求仍完全合法。
- 移除服务端 P8（`details.missing`）校验属于放宽校验约束，对既有客户端与存量场景无破坏。
- OpenAPI 更新 `CreativeScene`（加可选 `animation`）、`CreativeSceneTimeline`（加可选 `range`）、`CreativeSceneKey.interp`（扩展至 5 档枚举）、`CreativeSceneAnimationPatch`（加可选 `marker_id` 只读依赖守卫）、`CreativeSceneSetEnvironment` / `CreativeSceneSetRender`（均允许可选 `animation` 且本体可选，由 `minProperties` 保证至少写一项）及 `CreativeSceneSetTimeline`（加可选 `range`），并移除未再使用的 `CreativeShotKeysDetails` / `CreativeShotKeyGap`，经 `make generate` 同步生成物；前后端同一版本上线。
