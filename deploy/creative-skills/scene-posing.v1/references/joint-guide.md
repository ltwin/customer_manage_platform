# 人形关节语义、手势与 IK 极向量速查

标准空间为右手坐标系：**`+Y` 向上、角色面朝 `+Z`、角色左手边为 `+X`**。T 姿势下左臂沿 `+X`、右臂沿 `-X`、手背朝 `+Y`、双腿沿 `-Y`。

除 `leftEye` / `rightEye` 的 `yaw` 采用共同视向外，所有左右肢体同名参数均按人体解剖直觉自动镜像——左右传相同正值即得到精确左右对称动作。未传入的轴默认为 `0°`（上臂 `set` 模式默认自然垂臂 `0°`），超出活动范围（ROM）时自动钳位并在 `clamped` 回报。

## 一、25 根非手指核心骨骼速查表

### 1. 躯干与头面（9 根）

| 骨骼名 | 语义字段（度） | 正方向含义（+ / −） | 活动范围（ROM） |
|---|---|---|---|
| `hips` | `pitch`, `yaw`, `roll` | 前倾(+)后仰(−) / 左转(+)右转(−) / 右倾(+)左倾(−) | `pitch [-45, 90]`, `yaw [-180, 180]`, `roll [-45, 45]` |
| `spine` | `pitch`, `yaw`, `roll` | 前弯腰(+)后伸(−) / 左扭腰(+)右扭(−) / 右侧屈(+)左侧屈(−) | `pitch [-30, 60]`, `yaw [-45, 45]`, `roll [-30, 30]` |
| `chest` | `pitch`, `yaw`, `roll` | 胸椎前倾(+)后仰(−) / 左转(+)右转(−) / 右倾(+)左倾(−) | `pitch [-25, 45]`, `yaw [-40, 40]`, `roll [-25, 25]` |
| `upperChest` | `pitch`, `yaw`, `roll` | 上胸前倾(+)后仰(−) / 左转(+)右转(−) / 右倾(+)左倾(−) | `pitch [-20, 35]`, `yaw [-30, 30]`, `roll [-20, 20]` |
| `neck` | `pitch`, `yaw`, `roll` | 低头(+)抬头(−) / 左转(+)右转(−) / 右歪(+)左歪(−) | `pitch [-35, 40]`, `yaw [-45, 45]`, `roll [-30, 30]` |
| `head` | `pitch`, `yaw`, `roll` | 低头(+)抬头(−) / 左转(+)右转(−) / 右歪(+)左歪(−) | `pitch [-40, 45]`, `yaw [-55, 55]`, `roll [-35, 35]` |
| `leftEye` / `rightEye` | `pitch`, `yaw` | 下看(+)上看(−) / **共同向角色左侧看(+)右侧看(−)**（镜像例外） | `pitch [-25, 25]`, `yaw [-35, 35]` |
| `jaw` | `open` | 张嘴（向下打开，仅非负） | `open [0, 35]` |

> **双眼镜像例外**：`leftEye` 与 `rightEye` 的 `yaw` 故意不反号。两眼同传 `yaw: +20` 表示同时向角色左侧看，`yaw: -20` 表示同时向角色右侧看，方便协调眼神。

### 2. 双臂（8 根）

| 骨骼名 | 语义字段（度） | 正方向含义（+ / −） | 活动范围（ROM） |
|---|---|---|---|
| `leftShoulder` / `rightShoulder` | `shrug`, `protract` | 耸肩(+)沉肩(−) / 含胸前收(+)扩胸后展(−) | `shrug [-15, 30]`, `protract [-20, 25]` |
| `leftUpperArm` / `rightUpperArm` | `raise`, `abduct`, `twist` | **自然垂臂 0° 基准**：前抬(+)后伸(−) / 向外侧抬(+)跨胸内收(−) / 外旋(+)内旋(−) | `raise [-50, 170]`, `abduct [-35, 170]`, `twist [-85, 95]` |
| `leftLowerArm` / `rightLowerArm` | `bend`, `twist` | 屈肘(+)（0° 伸直，禁反折） / 前臂旋前(+)旋后(−) | `bend [0, 145]`, `twist [-85, 85]` |
| `leftHand` / `rightHand` | `flex`, `deviate`, `roll` | 掌屈(+)背伸(−) / 尺偏(+)桡偏(−) / 手腕微滚转（防捏起硬限制） | `flex [-70, 75]`, `deviate [-20, 35]`, `roll [-20, 20]` |

> **上臂自然垂臂 0° 与 `abduct = 90°` 奇异位形**：
> - `set` 模式下 `{raise: 0, abduct: 0, twist: 0}` 对应双臂沿 `-Y` 自然下垂、掌心贴向大腿内侧、拇指朝 `+Z`；`{raise: 0, abduct: 90, twist: 0}` 精确还原 T 姿势。
> - 当 `abduct = 90°`（侧平举）时处于万向节奇异位形，此时改动 `raise` 会绕水平臂长轴滚转而不会把肘往前摆。若要手臂水平前伸，直接写 `{raise: 90, abduct: 0}`，或在当前姿态上用 `joint_mode: "add"` 增量叠加。
> - **手腕防捏起**：翻转掌心朝向由前臂 `LowerArm.twist`（`[-85°, 85°]`）承担，`Hand.roll` 硬限制在 `[-20°, 20°]`。

### 3. 双腿（8 根）

| 骨骼名 | 语义字段（度） | 正方向含义（+ / −） | 活动范围（ROM） |
|---|---|---|---|
| `leftUpperLeg` / `rightUpperLeg` | `raise`, `abduct`, `twist` | 前抬腿(+)后伸(−) / 外展(+)内收(−) / 外旋(+)内旋(−) | `raise [-35, 125]`, `abduct [-30, 75]`, `twist [-45, 55]` |
| `leftLowerLeg` / `rightLowerLeg` | `bend` | 屈膝(+)（0° 伸直，禁反折） | `bend [0, 145]` |
| `leftFoot` / `rightFoot` | `pitch`, `yaw`, `roll` | 踮脚(+)勾脚(−) / 脚尖外展(+)内扣(−) / 脚踝外翻(+)内翻(−)（足底朝身体外侧为正） | `pitch [-35, 55]`, `yaw [-25, 35]`, `roll [-25, 25]` |
| `leftToes` / `rightToes` | `pitch` | 脚趾下压(+)上翘(−) | `pitch [-45, 35]` |

### 4. `joint_mode: "add"` 增量模式要点

- 某根骨骼传入的语义轴全为 `0` 时，精确保留阶段 1 底姿不动（不强行反解欧拉角、不丢弃姿态库中的复合轴分量）。
- 上臂增量自动在自然垂臂参考系下共轭叠加：例如在自然垂臂底姿上 `add {raise: 30}` 会让肘部顺着 `+Z` 向前抬起 `30°`。

### 5. 常用动作参考组合

- **自然站立微放松**：`leftUpperArm/rightUpperArm: {raise: 4, abduct: 8}`、`leftLowerArm/rightLowerArm: {bend: 12}`、`hips: {yaw: -5}`、`chest: {yaw: 6}`。
- **侧身回眸**：`base_pose: {mode: "asset", builtin_id: "look_back@1", blend: 0.85, reset_unlisted: true}`，再配 `head_look_at` 指向主机位。
- **自然迈步**：前腿 `UpperLeg: {raise: 26}`, `LowerLeg: {bend: 15}`, `Foot: {pitch: -8}`；后腿 `UpperLeg: {raise: -18}`, `LowerLeg: {bend: 28}`, `Foot: {pitch: 20}`；对侧手臂自然前后摆。

## 二、高层手指手势（6 种预设 + 逐指覆盖）

`left_hand_pose` / `right_hand_pose` 结构：

```json
{
  "preset": "grip",
  "strength": 0.9,
  "fingers": {
    "index": { "curl": 0.6, "spread": 0.1 }
  }
}
```

- **6 种预设**：
  - `relax`：自然放松微曲（站姿、闲置手首选）；
  - `open`：五指舒张张开（挥手、摊手、推挡）；
  - `fist`：紧握拳（与内置 `fist_right@1` 校准一致）；
  - `grip`：持握圆柱或剑柄（扶剑、持杖、握把首选）；
  - `point`：食指伸直指向，其余四指收拢；
  - `pinch`：拇指与食指指尖捏持小物件，其余三指自然微曲。
- **`strength`**：`0…1`（缺省 `1`），从五指完全伸直线性插值至预设弯曲/张开度。
- **逐指覆盖 `fingers`**（键：`thumb` / `index` / `middle` / `ring` / `little`，每指 `{curl?: 0…1, spread?: -1…1}`）：
  - 与 `preset` 同传时，只覆盖指定指头的对应字段，未写字段沿用预设；
  - **省略 `preset` 仅传 `fingers` 时**，只改显式点名的手指，其余手指严格保持阶段 1 底姿不变（单指仅传 `curl` 或 `spread` 时另一字段按 `0` 处理）。

## 三、`base_pose.parts` 局部部位表（10 项）

套用姿态资产时按**镜像后的目标骨名**过滤：

| 部位名 | 覆盖范围 |
|---|---|
| `all` | 全部 55 根标准人形骨骼与 `hips.position` |
| `torso` | `hips`（含 `hips.position`）、`spine`、`chest`、`upperChest` |
| `head` | `neck`、`head`、`jaw`、`leftEye`、`rightEye` |
| `left_arm` | `leftShoulder`、`leftUpperArm`、`leftLowerArm`、`leftHand`（不含手指） |
| `right_arm` | `rightShoulder`、`rightUpperArm`、`rightLowerArm`、`rightHand`（不含手指） |
| `left_hand` | 左手 15 根手指骨 |
| `right_hand` | 右手 15 根手指骨 |
| `legs` | 双侧 `UpperLeg`、`LowerLeg`、`Foot`、`Toes` |
| `upper` | 全部上半身骨骼旋转（`torso` + `head` + `left_arm` + `right_arm` + `left_hand` + `right_hand`，不含 `hips.position`） |
| `lower` | `hips`（含 `hips.position`）+ `legs` |

## 四、四肢 IK 与 `pole_hint` / `pole_vector` 指南

- **末端落点**：`leftHand` / `rightHand` 驱动上臂 + 前臂，末端为**腕关节**；`leftFoot` / `rightFoot` 驱动大腿 + 小腿，末端为**踝关节**。握持道具挂点时用 `offset_m: [dx, dy, dz]` 把目标从掌心握点向手腕侧偏移约 `0.06–0.10 m`。
- **`pole_hint` 方向枚举**（在角色标准空间解释，决定肘/膝落入哪个半空间，与 `pole_vector` 二选一）：
  - `"back"`：朝角色后方（`-Z`）——扶腰侧剑柄、背手、后拉动作；
  - `"out"`：朝身体外侧（左 `+X` / 右 `-X`）——叉腰、举手、展臂、持盾；
  - `"down"`：朝地面下方（`-Y`）——胸前捧物、提物、自然前伸扶握；
  - `"forward"`：朝角色前方（`+Z`）——屈膝、抬腿、双臂前抱；
  - `"in"`：朝身体中线内侧（左 `-X` / 右 `+X`）——双肘内夹、抱胸；
  - `"up"`：朝头顶上方（`+Y`）——高举过顶或过肩架势。
- **`pole_vector` 世界方向向量**（与 `pole_hint` 二选一）：如需精确朝向世界某方向，可传非零三维数值数组 `pole_vector: [x, y, z]`。省略两者时沿用当前阶段肢体弯折平面；肢体近乎伸直时默认肘朝 `-Z`、膝朝 `+Z`。
