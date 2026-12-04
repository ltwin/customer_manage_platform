## creative/scene: ADD 助手摆姿态

助手可以为 3D 场景中的标准人形角色（平台内置男、女素体与已映射标准人形骨骼的导入角色）摆出精准、自然的姿态，并按帧写入时间线后通过 `render_view` 回看自检；原有通过 `edit_scene` 直接读写或清除底层姿态（含非人形骨架 `node:<下标>`）的能力保持完整兼容。

- **选素体与缺性别先问**：需要放入人形主体且创作者未指定导入模型时，助手按角色描述选用内置素体（`body_female@1` 或 `body_male@1`）；无法判断角色性别时，先在对话里向创作者提问确认，不擅自猜测放置。
- **优先参考姿态库**：摆姿态前按需查询内置与个人姿态库（`search_assets` / `read_asset`），在已有姿态基础上做混合、局部部位筛选、镜像或微调，而不是从零手算四元数；助手只读取与参考姿态库，不直接创建或修改账号姿态资产。
- **高层语义摆姿工具（`pose_character@1`）**：通过页面侧轻量纯 CPU 客户端任务（`solve_pose`，独立于页面 GPU 探测与 device-lost 门禁）复用渲染端真实的骨架求值、换算与两段式解析 IK，按四阶段确定性流水线求解并写回场景：
  1. **底姿**：保持当前姿态（`keep`）、归回静止（`reset`），或套用已鉴权的内置/个人人形姿态资产（`asset`，支持 `blend` 比例混合、`mirror` 镜像、按镜像后目标骨过滤的 `parts` 部位筛选、`reset_unlisted` 与跨体型 `leg_length_m` 骨盆位移缩放）；
  2. **关节语义角度与高层手指手势**：25 根非手指核心骨骼采用解剖学语义角度（上臂侧抬以自然垂臂为 0° 基准，支持 `set` 覆盖与共轭 `add` 增量且零增量恒等保留底姿；除双眼共同视向外左右自动精确镜像），30 根手指骨支持 `relax`/`open`/`fist`/`grip`/`point`/`pinch` 确定性手势预设与逐指覆盖；超出解剖学活动范围时自动钳位（含前臂旋前/旋后分担与手腕滚转 `±20°` 防捏起上限）并回报 `clamped` 明细；
  3. **头部朝向（`head_look_at`）**：在阶段 2 完整 FK 后的颈父链参考系下对准世界点、摄像机、目标物件或物件挂点，覆盖分配至 `neck`（35%，触限顺延）与 `head`（65%）并受颈头活动范围约束；
  4. **四肢 IK（`ik`）**：让左/右腕或左/右踝对准世界坐标、目标物件或 `anchor:<id>` 挂点（支持 `offset_m` 偏移到握点及显式 `pole_hint` 指定肘/膝所落半空间），返回每条 IK 的 `reached`、`residual_m` 与实际落点世界坐标，以及角色关键部位世界坐标 `landmarks` 供下一步构图与自检。
- **帧隔离、并发保护与撤回**：支持 `frame` 与 `preserve_frames`（不触碰 `timeline` 单元），沿用 `based_on_revision` 并发基线保护（求解期间若创作者改动了该角色内容单元，或世界空间请求中角色/目标物件及其父组发生位移与挂点变更，均报告 `status: "conflict"` 绝不覆盖；无关物件改动放行），省略 `frame` 时按字段级保护已有 `pose.*` 关键帧通道，求解无实质变化时返回 `unchanged: true` 不推进修订；落库记为本次助手运行，支持前台等待与后台完成通知，并支持画布助手改动清单的 L1 跳帧选骨定位、「恢复这一处／撤销本轮」与 `revert_run` 撤回（不污染创作者编辑器个人 `Cmd/Ctrl+Z` 撤销栈）。
- **内置专项指导**：详细关节语义速查、手势模板、IK 极向量与多角度自检清单作为内置 Skill（`scene-posing`）按需加载，不增加无关对话的常驻上下文负担。

### Scenario: 按描述选素体、参考姿态库并用 IK 扶剑后回看自检
- GIVEN 场景里有地面、带 `anchor:grip` 挂点的长剑模型与一台主摄像机
- WHEN 创作者请助手搭建「女性角色回头看镜头，右手扶剑」的分镜
- THEN 助手选用内置女素体 `body_female@1` 放入场景，通过 `read_scene` 拿到角色 `model.rig` 与长剑 `model.anchors` 的世界坐标，先查姿态库参考内置「回眸看镜头」姿态，再调用 `pose_character` 组合底姿、手臂微调、右手 `grip` 手势、头部 `head_look_at` 主摄像机与右手 IK 对准长剑 `anchor:grip`，随后用 `render_view` 回看确认构图与贴合度

### Scenario: 判断不出角色性别时先在对话里询问创作者
- GIVEN 场景为空，创作者要求「在窗边放一个站着看远方的人」但未说明性别或指定模型
- WHEN 助手处理该请求
- THEN 助手先在对话里询问创作者希望使用男素体还是女素体（或已有导入角色），得到确认后再放置与摆姿，不擅自默认放置

### Scenario: 跨 A 姿势导入角色套用姿态库与语义角度无歪斜
- GIVEN 场景里放有按 A 姿势导入的 VRM 或 Mixamo 标准人形角色
- WHEN 助手调用 `pose_character` 套用内置姿态资产、叠加垂臂 0° 基准的手臂语义角度并设置右手 IK 目标
- THEN 页面端 `solve_pose` 按该角色自身的静止校正 `r_b` 与腿长完成换算与两段式 IK 后写回相对静止旋转 `p_b`，角色肢体方向与内置素体一致，无 30°–45° 偏歪；若传入超生理极限角度（如屈肘 `-30°` 或手腕滚转 `120°`），工具将其钳位到安全范围（手腕滚转 `±20°`）并在 `clamped` 中明确告知

### Scenario: 姿态库局部部位套用、权限隔离与非人形骨架拒绝
- GIVEN 账号资产库有个人人形姿态、另一账号有私有姿态，场景里另有非人形机器人角色
- WHEN 助手对标准人形角色调用 `pose_character` 套用内置手势姿态且 `parts: ["right_hand"]`、`reset_unlisted: false`
- THEN 仅改写右手手指骨骼，躯干与其余四肢保持原状
- WHEN 助手引用同账号已进回收站的姿态、缺 `media_metadata` 权限的个人姿态、跨账号或非人形姿态资产，或对非人形机器人调用 `pose_character`
- THEN 服务端在入队事务内即返回明确拒绝提示，不创建客户端任务，也不修改场景；非人形角色仍可通过 `edit_scene` 的 `node:<下标>` 读写姿态

### Scenario: 按帧摆姿隔离其他分镜、世界空间并发冲突不覆盖且支持前后台撤回
- GIVEN 女素体在第 0 帧与第 24 帧分别对应不同分镜，长剑位于某父组下，创作者打开着工作区页面
- WHEN 助手分别以前台模式与 `run_in_background: true`（原运行结束后另一标签完成求解）调用 `pose_character(frame=24, preserve_frames=[0], ...)`
- THEN 第 24 帧写入新姿态，第 0 帧求值与渲染指纹逐字节不变，画布助手改动清单均能按终态 `written_revision` / `frame` / `applied_bones` 精准跳帧选骨定位，并支持「恢复这一处／撤销本轮」与 `revert_run` 完整回退（不污染个人 `Cmd/Ctrl+Z` 撤销栈）
- WHEN 在 `solve_pose` 求解窗口内创作者修改了该角色的姿态，或移动了 IK 目标长剑所在的父组
- THEN 服务端拒绝覆盖创作者改动，返回 `status: "conflict"` 与当前最新修订；若求解期间创作者仅调整了一盏无关灯光，THEN 摆姿正常提交成功

## creative/scene: MODIFY 助手按分镜搭镜头

助手读写分镜与时间线关键帧同样遵循彻底正交边界：
- **读取（`read_scene`）**：返回 `timeline.shots`（每个分镜的 ID、名称、帧号、绑定摄像机 ID 与名称）作为分镜坐标索引，支持按 `frame` 读取任意帧的求值状态（替代原 `shot` 参数），并在物件详情与顶层场景中返回实际关键帧数据（及 `animated` 通道列表）供助手理解时间线现状；同时对带骨架的模型实例增量返回 `model.rig`（骨架种类、是否带手指、缺失可选骨或骨架指纹），对带挂点的模型实例增量返回 `model.anchors`（每个 `anchor:<id>` 的局部坐标与按当前读取帧算出的世界坐标）。
- **分镜管理（`add_shot` / `update_shot` / `remove_shot`）**：纯书签操作，增删改仅作用于分镜列表、绝不改写或删除任何关键帧；`add_shot` 必须传显式 `frame` 与有效 `camera_object_id`（允许同帧多个分镜）；
- **按帧写关键帧（`edit_scene` 与 `pose_character` 的 `frame` 及可选 `preserve_frames`）**：当创作者要求「修改分镜 1 的焦距与人物奔跑姿态」时，助手先从 `read_scene` 查到分镜 1 的帧号、机位、角色骨架与道具挂点，再以纯时间线参数 `frame` 与可选 `preserve_frames` 提交 `edit_scene`（继续原生支持 `camera`、`pose`、`look_at`、`yaw_deg`、`light`、`set_environment`、`set_render`）或 `pose_character`（针对标准人形角色做姿态库参考、语义关节角、手势与 IK 求解）；需要保持其他帧画面不变时显式传入 `preserve_frames`（由服务端锚定修改前求值结果，完全不读取 `timeline.markers`，也不触及 `timeline` 单元；同帧多个分镜共享该帧的人物与环境，各自独立绑定的摄像机属性互不影响；若创作者明确要求只改同帧其中一镜且不动另一镜的共享属性，助手先说明共享关系并询问同改或先挪帧）；创作者只提「在当前帧建分镜」而未说明帧号时，助手先询问帧号而非默认第 0 帧；带 `frame` 提交全局结构操作或不可动画全局字段变更、或显式传入 `"frame": null` / `"preserve_frames": null` 时整批拒绝并提示原因；不传 `frame` 时照旧改基础布景或经 `animation` 写任意多帧缓动曲线。
- **回看与导出**：`render_view`（支持 `camera_object_id + frame` 或便捷 `shot`）与 `export_shots`（支持 `camera_object_ids + frame` 或便捷 `shots`）作为只读消费层同时支持按帧与按分镜。

### Scenario: 按自然语言修改指定分镜且不波及其他分镜
- GIVEN 场景有分镜 1（`frame: 10`，绑定 `cam_A`）与分镜 2（`frame: 30`，同样绑定 `cam_A`），人物与 `cam_A` 尚无动画通道
- WHEN 创作者请助手「修改分镜 1，将摄像机改为 50mm，将人物动作改为奔跑姿态」
- THEN 助手先通过 `read_scene` 定位分镜 1 位于第 10 帧、绑定 `cam_A` 并识别人物的 `model.rig`，随后以 `frame=10, preserve_frames=[30]` 写入第 10 帧焦距（`edit_scene`）与人物姿态（`pose_character` 或 `edit_scene`）并在第 30 帧锚定原值；分镜 2 的求值结果与渲染指纹逐字节不变，运行改动清单不包含「时间线」且画布助手面板可凭顶层 `frame=10` 精准跳帧选骨定位；助手按 `render_view(shot=分镜 1 ID)` 或 `(cam_A, frame=10)` 回看确认

### Scenario: 读取场景返回带骨骼模型的 rig 摘要与带挂点模型的世界坐标
- GIVEN 场景里有内置女素体、非人形机器人与放在旋转父组下带 `anchor:grip` 的长剑模型（第 12 帧父组有平移关键帧）
- WHEN 助手调用 `read_scene(frame=12)`
- THEN 女素体的 `model.rig` 返回 `{kind: "humanoid", has_fingers: true, ...}`，机器人返回 `{kind: "skeleton", skeleton_fingerprint: "s1-...", joint_count: ...}`，长剑的 `model.anchors` 返回 `id: "grip"` 的 `local_m` 与按第 12 帧层级矩阵算出的精确 `world_m`

### Scenario: 同帧双机位分镜的独立机位与共享人物语义
- GIVEN 场景第 24 帧同时挂有全景分镜（`cam_wide`）与特写分镜（`cam_close`），第 0 帧挂有开场分镜（`cam_wide`）
- WHEN 助手调用 `edit_scene(frame=24, preserve_frames=[0], operations=[update_objects(cam_wide focal_mm=24, 人物姿态)])`
- THEN `cam_wide` 第 24 帧焦距变为 24mm 且 `cam_close` 焦距不变，人物在第 24 帧进入新姿态并同步体现在全景与特写两个同帧分镜中，第 0 帧开场分镜的机位焦距与人物姿态保持原样

### Scenario: 助手建同帧双机位分镜不改写已有关键帧
- GIVEN 场景含「全景机位」和「特写机位」，且人物在第 0 帧与第 24 帧已有姿态动画关键帧
- WHEN 助手调用 `add_shot` 在第 24 帧分别新建绑定两台摄像机的两个分镜，随后调用 `update_shot` / `remove_shot` 挪动或删除其中一个
- THEN 两个同帧分镜均持久化成功，运行改动清单仅标示「时间线」；整个过程中人物在第 0 帧与第 24 帧的关键帧通道原封不动；若 `add_shot` 省略或传入无效 `camera_object_id` 则报错拒绝

### Scenario: 带 frame 混写全局字段、传 null 或已移除 shot 参数被整批拒绝
- GIVEN 轮廓灯当前强度 520 cd、`cast_shadow: true`
- WHEN 助手调用 `edit_scene(frame=30)` 同时把灯强改为 860 cd 且把 `cast_shadow` 改为 `false`，或显式传入 `"frame": null` / `"preserve_frames": null`，或传入已移除的 `shot` / `only_in_shot` / `copy_from`
- THEN 工具整批返回错误并指明原因，场景修订号、灯强与阴影开关均保持原值不变

### Scenario: 助手按自由帧写入带缓动的过渡动画
- GIVEN 场景含一盏轮廓灯与程序化天空
- WHEN 助手不传 `frame`，经 `set_environment` 与 `update_objects` 的 `animation.set` 在第 0 帧与第 60 帧写入 `ease_in_out` 的太阳高度与灯强过渡关键帧
- THEN 写入成功，调用 `read_scene(frame=30)` 返回按 `ease_in_out` 求出过渡后的太阳高度与灯强

### Scenario: 不传 frame 直接改有关键帧属性的基础值
- GIVEN 人物的位置、轮廓灯强度或曝光已有关键帧通道
- WHEN 助手不传 `frame` 直接修改它们的基础值且未在同批清除该通道
- THEN 工具返回错误，提示使用 `frame` / `animation` 或先清除动画通道；场景不变
