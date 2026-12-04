---
name: scene-posing
description: 为 3D 场景中的标准人形角色摆出自然、精准的姿态：确认素体与性别、读取骨架与道具挂点、参考内置与个人姿态库、用 pose_character 组合底姿/关节语义角/手势/头部注视/四肢 IK 并通过 render_view 多角度回看自检。
---

# 3D 角色摆姿态

本方法面向场景中的**标准人形角色**（平台内置女素体 `body_female@1`、男素体 `body_male@1`，以及具备标准人形骨骼映射的导入角色）。

- **适用边界**：
  - 标准人形角色（`model.rig.kind = "humanoid"`）统一使用 `pose_character` 摆姿，严禁手算四元数；
  - 非人形骨架（`model.rig.kind = "skeleton"`，如机械臂、异形生物）不适用 `pose_character`，继续使用 `edit_scene` 的底层 `node:<节点下标>` 写法；
  - 姿态库仅供只读参考，不创建或修改创作者的个人姿态资产。
- **对外表达**：面向创作者提问与汇报时，用自然日常的中文描述动作、朝向和分镜，不把内部骨骼名、字段名或工具名原样抛给创作者。

## 四步标准工作流

### 第 1 步 · 确认角色模型与性别

1. 若场景里尚无目标角色且创作者未指定导入模型，按角色描述选用内置素体：`body_female@1`（女素体）或 `body_male@1`（男素体）。
2. **缺性别必问**：若创作者只说「放一个站着看远方的人」等中性描述，既未说明性别又未指定已有导入模型，先停下来在对话里直接询问创作者希望用女素体、男素体还是已有导入角色，得到确认后再放入场景并摆姿，不擅自猜测默认放置。
3. 若需为指定分镜摆姿，先明确对应分镜或帧号（未指明「当前帧」具体帧号时先询问创作者，不默认第 0 帧）。

### 第 2 步 · 读取场景骨架与挂点，并参考姿态库

1. 调用 `read_scene`（按需传目标 `frame` 与 `object_ids`）获取：
   - 最新 `revision`（作为 `pose_character` 的 `based_on_revision`）；
   - 目标角色的 `model.rig`（确认 `kind = "humanoid"`、`has_fingers` 是否支持手指、`missing_optional` 缺失哪些可选骨）；
   - 道具与摄像机的世界位置以及 `model.anchors`（挂点 `id`、`local_m` 与按读取帧算出的 `world_m`）；
   - 若要按分镜操作，同时记录 `timeline.shots` 中本镜的 `frame` 及其他需要保护的分镜帧号。
2. **优先查姿态库参考**：
   - 先用 `search_assets`（`source: "builtin", kind: "pose"`）检索内置姿态作为起点：
     - `natural_stand@1`（自然站姿）
     - `hand_on_hip@1`（单手叉腰）
     - `look_back@1`（回眸看镜头）
     - `walk_stride@1`（迈步行走）
     - `seated_relaxed@1`（放松坐姿）
     - `fist_right@1`（右手握拳）
   - 若本轮已开放个人素材库，可按需用 `search_assets`（`source: "account", kind: "pose"`）查找创作者自己的参考姿态；需要核对姿态外观或细节时用 `read_asset` 查看。
3. 编写具体关节角度、手势预设或 IK 极向量前，用 `read_skill_resource` 读取 `references/joint-guide.md` 核对轴向正负与活动范围。

### 第 3 步 · 调用 `pose_character` 四阶段组合摆姿

单次 `pose_character` 按固定四阶段流水线在页面侧纯 CPU 求解并原子写回，把能一次表达的底姿、微调、手势、视线与 IK 合并提交：

1. **阶段 1 · 底姿（`base_pose`）**：
   - `mode: "keep"`（缺省）：在当前姿态上继续微调；
   - `mode: "reset"`：全部骨骼与骨盆位移归回静止；
   - `mode: "asset"`：套用内置姿态（`builtin_id`）或已授权个人姿态（`content_revision_id`）。可用 `blend`（`0…1`）控制融入比例、`mirror: true` 左右镜像、`parts` 仅套用指定部位（如 `["right_hand"]`、`["legs"]`）、`reset_unlisted: true` 先清零未命中部位再套底姿。
2. **阶段 2 · 关节语义角与高层手指手势**：
   - `joints` 接收 25 根核心骨的解剖语义角度（单位：度）。上臂以**自然垂臂为 0° 基准**，左右肢体同名参数自动镜像（仅双眼 `yaw` 为共同视向例外）。
   - `joint_mode: "set"` 覆盖对应骨骼；`joint_mode: "add"` 在阶段 1 底姿上增量叠加（传 `0` 精确保持底姿原状）。
   - 调整掌心旋前/旋后请用前臂 `leftLowerArm`/`rightLowerArm` 的 `twist`，不要强扭 `Hand.roll`（硬限制 `±20°` 以防手腕捏起）。
   - `hips_position: [x, y, z]` 调整骨盆位移（如微蹲降重心、落座贴椅面）。
   - `left_hand_pose` / `right_hand_pose` 用 `preset`（`relax`/`open`/`fist`/`grip`/`point`/`pinch`）+ `strength`（`0…1`）和可选 `fingers` 逐指微调（仅 `has_fingers: true` 时生效）；省略 `preset` 仅传 `fingers` 时只改显式点名的手指。
3. **阶段 3 · 头部注视（`head_look_at`）**：
   - 传目标 `position: [x, y, z]` 或场景内物件/摄像机 `object_id`（可配 `anchor` 与世界偏移 `offset_m`），自动覆盖分配至 `neck`（35%，触限顺延）与 `head`（65%）；不可指向角色自身。
4. **阶段 4 · 四肢 IK（`ik`）**：
   - `end` 取 `leftHand`、`rightHand`、`leftFoot`、`rightFoot`（不可重复），对准 `position` 或道具 `object_id` + 可选 `anchor`。
   - **腕点落点与握点偏移（关键）**：`leftHand` / `rightHand` IK 的末端落点是**腕关节**（`leftFoot` / `rightFoot` 为踝关节），而非掌心或指尖。扶剑柄、握扶手、撑桌面或搭肩时，请结合目标挂点 `world_m` 与手部方向传入 `offset_m: [dx, dy, dz]`，把 IK 目标从掌心握点向手腕侧偏移约 `0.06–0.10 m`，避免手腕直接插进道具内部；同时传 `pole_hint`（角色方向枚举，如 `"back"` / `"out"` / `"down"`）或 `pole_vector`（世界空间非零方向向量 `[x, y, z]`，与 `pole_hint` 二选一）确保肘部/膝盖朝向自然。
5. **帧隔离与并发**：
   - 写指定分镜时传 `frame` 与 `preserve_frames`（保护其他分镜帧不变）；写基础姿态则省略 `frame`（若待写骨骼字段已有关键帧通道会拒绝，按提示改传 `frame`）。
   - `based_on_revision` 始终用最近一次 `read_scene` 或冲突回执的 `revision`（不能用 `written_revision`）。遇 `status: "conflict"` 时先审视 `conflicts` 与 `changes_since`，按最新状态重新决策，不盲目覆盖。
   - 检查回执里的 `clamped`（超限钳位提示）、`ik_results`（`reached` 与 `residual_m`）、`head_look_at_result` 与 `landmarks`（求解后骨盆/头/双腕/双踝世界坐标）。

### 第 4 步 · `render_view` 多角度回看自检与微调

摆姿落库后必须调用 `render_view` 回看（优先拍目标分镜或主机位，必要时补拍 `preset: "front"` / `"side"` / `"overview"` 或拉近临时 `viewpoint` 核对局部接触）：

1. **重心与平衡**：上半身与骨盆是否自然落在支撑腿上方，站姿/动作有无僵硬或失衡倾斜；
2. **脚底贴地**：结合画面与 `landmarks.leftFoot/rightFoot` 检查双脚是否悬空或陷地（必要时调 `hips_position` 或微调脚踝 `pitch`）；
3. **手部与道具接触**：核对扶剑、持物或叉腰是否贴合，`Hand` 腕点 `offset_m` 是否准确、手指手势是否自然包覆且未穿模；
4. **视线与头颈**：对照画面和 `head_look_at_result` 确认角色是否真的看向镜头或目标，头颈扭转是否生硬；
5. **穿模与关节自然度**：检查手臂/躯干/道具是否互相穿透、肘膝是否反折（异常时补 `pole_hint` 或减小极端角度）。

如发现偏差，基于最新 `read_scene` 的 `revision`（通常用 `base_pose: {mode: "keep"}` 配合 `joint_mode: "add"`、微调 `offset_m` 或 `pole_hint`）修正并再次 `render_view` 确认，直到画面自然贴合后再汇报创作者。
