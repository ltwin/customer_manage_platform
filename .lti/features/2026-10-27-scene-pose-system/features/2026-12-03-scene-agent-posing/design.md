# Change 详细设计：助手语义摆姿态与回看自检（scene-agent-posing）

## 继承的设计

- **Epic 基线**：继承 [scene-pose-system](../../proposal.md) 批准基线 **v16**（`designBinding.version = 16`，`changed = []`），消费 `design:领域模型与业务规则`、`design:架构设计`、`design:技术选型`、`design:关键机制`、`design:接口设计`、`design:数据与存储设计`、`design:验证与交付`、`patterns:标准人形骨骼`、`data:内置模型库`、`data:姿态资产`、`data:内置姿态库`。
- **交付契约**：完整交付 Epic v16 剩余 2 项契约——`patterns: ADD 人形关节语义与手势映射` 与 `api: ADD 助手角色摆姿工具`（不复制到子项 `contracts.md`）。
- **现行基线**：承接已合入的 `scene-shot-keyframe-decoupling`（分镜为纯书签，`read_scene(frame)`、`edit_scene(frame, preserve_frames)`，`isolateFrameKeys` 不触碰 `timeline`）及 `scene-pose-library`（内置 6 组姿态、`poses.json`、`search_assets`/`read_asset` 姿态读取、标准空间 `q_b` 换算与 `leg_length_m` 缩放）。
- **边界**：`edit_scene` 底层 `pose` 能力（含非人形 `node:<index>`）保持 100% 兼容不变；助手只读参考姿态库、不写姿态资产；`pose_character@1` 仅支持标准人形骨骼。

## 领域模型与业务规则

本子项不引入新持久化聚合或新表，全部落位在既有 `creativescene`、`creativeagent`、`httpapi`、前端 `creative-scene` 与 `creative-canvas` 模块内。

### 内部类型与载荷映射

1. **`read_scene` 增量视图（`backend/internal/creativescene/agent.go`）**：
   - `ModelView` 新增两项可选字段（无骨架/无挂点时 JSON 省略）：
     - `Rig *ModelRigView`：`{Kind: "humanoid" | "skeleton", HasFingers?: *bool, MissingOptional?: []string, JointCount?: int, SkeletonFingerprint?: string}`；
       - `humanoid` 时 `HasFingers` 用指针 `*bool` 显式输出 `true` 或 `false`（禁止 `bool,omitempty` 吞掉 `false`），`MissingOptional` 列出缺失的非手指可选骨（躯干/头/肩/脚趾/眼/颌，避免无手指模型吐出 30 个指骨名浪费上下文）；
       - `skeleton`（非人形）时设置 `JointCount` 与 `SkeletonFingerprint`。
     - `Anchors []ModelAnchorView`：`{ID: string, LocalM: [3]float64, WorldM: [3]float64}`，按 `manifest.Anchors` ID 字典序输出，`LocalM`/`WorldM` 保留 4 位小数；在整场按目标读取帧求值后先通过 `sceneWorld(scene.Objects).worldMatrix(id)` 计算，再按 `object_ids` 过滤。
2. **`solve_pose` 客户端任务结构体（`backend/internal/creativescene/jobs_pose.go`）**：
   - `KindSolvePose JobKind = "solve_pose"` 加入 `knownKinds` 与 `executableKinds`；另拆出 `legacyDefaultKinds`（原 3 种）供 `Claim` 在调用方省略或传空 `kinds` 时默认使用，`solve_pose` 必须显式上报。`hostErrorCodes` 追加 `"solve_error"`。
   - `SolvePoseRequest`：承载校验后的工具参数 + `FrozenSceneRevision int64` + `Expected map[string]*creativeops.Revision`（`object:<id>:content`）+ `WorldDeps *SolvePoseWorldDeps`（仅含 `head_look_at`/`ik` 时记录角色与引用目标物件的世界矩阵、目标模型 `content_revision_id` 与挂点 `local_m`）+ `ResolvedAsset *ResolvedPoseAsset`（规范化 `Bones`、`LegLengthM`，64 KiB 上限）。
   - `SolvePoseOutput`（`CompleteInput.SolvePose`）：`{SceneRevision creativeops.Revision, Pose posePatch, Clamped []PoseClampInfo, IKResults []PoseIKResult, HeadLookAtResult *HeadLookAtResult, Landmarks map[string][3]float64}`。
   - `SolvePoseResult`（`JobResult.SolvePose`）：持久化结果 `{WrittenRevision *creativeops.Revision, Unchanged bool, ObjectID string, Frame *int, AppliedBones []string, Clamped []PoseClampInfo, IKResults []PoseIKResult, HeadLookAtResult *HeadLookAtResult, Landmarks map[string][3]float64}`；由 `creativeagent/scene_tools.go:sceneToolResult` 统一投影为带 `status: "succeeded"` 与数值型 `written_revision: int64`（`unchanged: true` 时省略 `written_revision`）的工具层回执。
3. **关键不变量**：
   - **I-1 服务端零骨架几何**：Go 端绝不解析 GLB 静止变换、不算 `r_b`、不算 IK；服务端负责入参/权限/存在性校验、并发与世界空间依赖基线冻结、姿态资产解析下发、推导允许写入的 `(bone, field)` 白名单以及回传载荷与通道兼容校验。
   - **I-2 渲染端回报不可信**：`completeSolvePose` 必须校验 `req.FrozenSceneRevision <= int64(out.SceneRevision) <= cur.Revision`、`out.Pose` 仅含请求白名单内的 `(bone, field)`（禁止 `node:<index>` 与请求外合法骨骼）、数值有限且四元数单位长度、`Clamped` ≤ 64 项、`IKResults` 与请求 `ik` 集合 `end` 1:1 匹配（有限非负 `residual_m` 且 `reached == (residual_m <= 0.01)`）、请求带 `head_look_at` 时 `HeadLookAtResult` 必存在且角度有限、`Landmarks` 键在白名单 `{hips, head, leftHand, rightHand, leftFoot, rightFoot}` 内且数值有限。任一结构不合法直接返回 HTTP 400 `validation_failed`，任务维持 `claimed`。
   - **I-3 零暂存上传**：`solve_pose` 不产生任何图片/GLB 暂存文件，完成与失败均不涉及媒体上传或 GC 释放。
   - **I-4 字段级通道保护、空补丁与双层并发防护**：省略 `frame` 时按**字段级**（`pose.<bone>.rotation` 与 `pose.hips.position` 分开）校验是否已有通道，避免改 `hips.rotation` 被无关 `hips.position` 通道误拒或 `hips: null` 误清位移；空补丁直接成功终结任务不调 `checkPosePatch`、不推进场景修订；建任务与完成锁内两段复核 `object:<id>:content` 与 `world_deps`（漂移返 `status="conflict"` 且不带烘焙 `retry_job_id`）。

## 模块职责与协作

| 层 / 模块 | 新增职责 | 不做 |
|---|---|---|
| `backend/internal/creativescene` | `agent.go` 补充 `ModelView.Rig`（显式 `has_fingers`）与 `Anchors`（先整场算 `sceneWorld` 再过滤）；`jobs.go` / `jobs_pose.go` / `jobs_complete.go` 负责 `solve_pose` 能力协商（`legacyDefaultKinds`）、`solve_error` 白名单、入队校验、冻结 `expected`/`world_deps`、写骨白名单与完成事务原子落库（含空补丁直结与字段级通道保护） | 不做 GLB 静止姿态/IK 几何计算；不改写 `edit_scene` 底层 `pose` 语义 |
| `backend/internal/creativeagent` | `tool_registry.go` / `scene_tools.go` / `scene_pose_tool.go` / `tool_tasks.go` / `service.go` / `scene_waiter.go` / `run_stream.go` 注册并执行 `pose_character@1`（事务内严格资产库权限谓词、`parkOnJob` 幂等复用、前后台 `creative_agent_tool_tasks` 登记/finisher/取消/运行结束保留、`sceneToolResult` 数值 `written_revision` 与无烘焙重试冲突投影）；`instructions/base.md` 补 2–3 句选素体/问性别/查库/回看强约束 | 不在 `base.md` 堆砌长篇关节速查表；不向模型可见区输出「摄影师」或「用户」 |
| `backend/internal/platform/httpapi` | 仅同步 OpenAPI 生成物 `api.gen.go` 与补充集成测试（`creative_scene_jobs.go:CompleteCreativeSceneJob` 直接委托 `creativescene.Complete` 与 `CompleteInput.validate`，无需在 handler 另建 DTO） | 不新增独立 HTTP 端点（复用 `/creative/scene-jobs/{claim,complete}`） |
| `backend/internal/platform/store` | 迁移 `0088_creative_scene_solve_pose_job` 同步扩展 `creative_scene_jobs.kind` CHECK、`creative_agent_tool_tasks.tool_key` CHECK 与 `creative_scene_jobs_tool_task` 触发器参数 | 不建新表 |
| `deploy/creative-skills/scene-posing.v1` | 内置专项摆姿技能包（工作流、25 骨自然垂臂 0° 速查、6 种手势模板、`Hand` IK 腕点偏移提示与多角度自检清单） | 不绕过业务工具权限 |
| `frontend/src/creative-scene/pose` | `semantic.ts` 纯函数实现 `patterns: 人形关节语义与手势映射`（含固定测试向量 `semanticVectors.json`）；`ik.ts` 为 `solveTwoBone` 新增可选 `poleDir` 显式目标平面而不破坏交互路径；`solvePose.ts` 基于 `posableOf` + `rig/pose.ts:pose()` 执行四阶段纯 CPU 求解并产出字段级 `p_b` | 不依赖 WebGPU/WebGL 渲染管线；不修改编辑器交互态 |
| `frontend/src/creative-scene/host` | `jobs.ts` / `launcher.ts` / `executor.ts` / `pageExecutor.ts` 显式上报 `solve_pose`（独立于 GPU 探测与 device-lost 门禁，无 GPU 页面仍可认领纯 CPU 任务）并调度 `solvePose` 执行与回报 | 不跳过租约续租与失权中止 |
| `frontend/src/creative-canvas/editor` | `agentScene.ts` 识别 `pose_character` 为场景写工具，同时兼容前台结果与后台终态 `task.result` 提取 `written_revision` / `object_id` / `frame` / `applied_bones` 证据用于 L1 跳帧选骨与「恢复这一处／撤销本轮」 | 不新增独立对话卡片类型；不污染编辑器个人 `Cmd/Ctrl+Z` 撤销栈 |

## 关键机制

### 1. `read_scene` 骨架摘要与挂点世界坐标计算
- 在 `AgentReadInTx`（`backend/internal/creativescene/agent.go`）先对**整场**按目标帧（省略 `frame` 按基础值）求值，调用已有 `sceneWorld(scene.Objects).worldMatrix(id)` 计算世界矩阵，再按 `object_ids` 过滤输出（确保未被 `object_ids` 点名的父组平移/旋转/缩放关键帧完整计入）。
- 对 `KindModelInstance`：
  - 内置模型取 `builtinModels.byID[o.Model.Builtin]` 的 `Manifest` 与 `Rig`；账号模型取 `models[o.Model.ContentRevisionID].payload` 的 `Manifest` 与 `Rig`。
  - 若 `Manifest.Skeleton != nil`：构造 `ModelRigView`（有 `Rig != nil && len(Rig.Humanoid) > 0` 则 `Kind = "humanoid"`，`HasFingers` 以 `*bool` 显式输出 `true`/`false`，`MissingOptional` 仅列缺失的非指可选骨；否则 `Kind = "skeleton"`，填 `JointCount` 与 `SkeletonFingerprint`）。
  - 若 `len(Manifest.Anchors) > 0`：遍历 `Manifest.Anchors`（模型空间固定位置，`id` 已去 `anchor:` 前缀），计算 `world_m = W · [local.x, local.y, local.z, 1]^T`（保留 4 位小数）输出 `ModelAnchorView[]`。
- 预算裁剪：完全沿用现有 `SceneRead.fit()` 预算与省略规则（窄预算下即便指定 `object_ids` 也可能省略超出预算的对象），不作过强保证。

### 2. `pose_character@1` 入队校验、事务内资产鉴权与并发控制
1. **严格参数预检**：拒绝未知字段、显式 `null`（`frame` / `preserve_frames` / 数组元素 `null`）、空操作（`base_pose` 非 `reset`/`asset` 且无 `joints`/`hips_position`/`*_hand_pose`/`head_look_at`/`ik`）、未知骨骼名（须在 25 根非指核心骨内）或未知轴名、非法手势预设、重复 IK `end`、非法 `pole_hint`。
2. **异步幂等复用**：沿用 `parkOnJob` 在同一事务内按 `(run_id, tool_call_id)` 复用已创建的 `creative_scene_jobs` 行，并同事务登记 `creative_agent_tool_tasks`（`tool_key = "pose_character"`）；已终结任务直接走 `ResultOf` + `sceneToolResult` 投影返回，无需单独依赖 `executor.Lookup(toolOperation(...))`。
3. **场景事务预检、世界依赖冻结与严格资产鉴权**：
   - 验证 `admitRunInTx`、`canvas_metadata` 外发同意与场景存在且未进回收站；
   - 验证 `object_id` 为场景内存在且 `rig.humanoid` 非空的 `model_instance`，验证 `head_look_at.object_id`（禁止等于目标角色 `object_id`）与每项 `ik[].object_id` 存在且（带 `anchor` 时）目标模型 `manifest.anchors` 含该 ID；
   - **并发基线与世界空间依赖检查**：
     - 对 `object:<id>:content` 调 `checkBaseline` 核对 `based_on_revision` 之后无他人改动；
     - 若请求含 `head_look_at` 或 `ik`：在 `based_on_revision` 对应快照与当前快照的目标帧分别求值，通过 `sceneWorld` 计算角色与各引用目标物件的世界矩阵（以及目标模型 `content_revision_id` / 挂点 `local_m`）；若期间他人改动导致任一依赖矩阵（容差 `1e-5`）或挂点发生变化，同样返回结构化 `WriteConflict`（`status: "conflict"`）不建任务；无变化则将当前目标帧的世界矩阵与挂点装入 `SolvePoseRequest.WorldDeps`，同时记录 `FrozenSceneRevision = cur.Revision`；
   - 若 `base_pose.mode == "asset"`：
     - `builtin_id`：查 `BuiltinPoseByID`（免资产库授权，未知 ID 报错并列可用内置姿态 ID）；
     - `content_revision_id`：在入队事务内直接按本账号校验——① 存在归属本账号且**未进回收站（未删除）**的 `pose` 资产、且所求修订归属该资产；② `libraryAllowed(ctx, true)` 通过（具备个人资产库访问范围及本轮 `media_metadata` 同意，不依赖可放行历史消息引用或回收站修订的 `readable(..., true)`）；③ 内容可用且 `rig_kind == "humanoid"`；
     - 校验通过后按已有 64 KiB 姿态上限将规范化 `{Bones, LegLengthM}` 装入 `SolvePoseRequest.ResolvedAsset`。
   - 冻结 `unit_revs["object:<id>:content"]` 写入 `SolvePoseRequest.Expected`，同事务入队 `creative_scene_jobs`（`kind = "solve_pose"`）与 `creative_agent_tool_tasks`（`tool_key = "pose_character"`），支持前台阻塞等待与 `run_in_background` 后台通知（并同步接入 `Service.toolSources` finisher、`cancelSourceInTx` 与 `cancelRunSceneJobsInTx` 保留白名单）。

### 3. 前端四阶段纯 CPU 骨架求解（`pose/semantic.ts` + `pose/ik.ts` + `pose/solvePose.ts`）
`solvePose` 在工作区页面宿主中运行（无需打开 3D 编辑器、不依赖 WebGL/WebGPU 渲染管线，不受 GPU probe / device-lost 阻挡），加载目标帧场景快照与目标角色静止模板（通过 `models/cache.ts` 获取 `SkeletonTemplate`，道具挂点直接读快照 `manifest.anchors` 无需加载道具 GLB）：

1. **构建隔离骨架并复用视口求值**：调用 `rig/pose.ts:posableOf(template, rig, skeleton)` 创建与视口/预览完全隔离的 `Posable` 实例（带完整 `rest`、`prepared`、VRM `constraints`）；若 `prepared == null` 返回失败码 `solve_error`。按目标帧求值场景并算出角色世界矩阵 `M_char` 及目标物件世界矩阵。提取角色当前帧 `poseFromScene` 得到初始 `nodes`、`workQ`（初始化为完整 `prepared.restQ` 拷贝，绝不用空 map 代表 A-pose 静止！）与 `workHips`（初始位移）。每阶段更新骨骼后统一调用 **`rig/pose.ts:pose(posable, {bones: workQ, hips: workHips, nodes})`**，确保节点复位、`node:*`、`retarget.apply`、`offsetHips` 与 VRM 约束顺序与视口 100% 一致。
2. **阶段 1 — 底姿（`q` 空间）**：
   - `mode = "reset"`：标记所有当前非静止标准骨的旋转字段及非零 `hips.position` 归位，将 `workQ` 置回完整 `prepared.restQ`、`workHips = [0, 0, 0]`；
   - `mode = "asset"`：先按 `mirror` 映射资产骨骼名，再按 `parts` 对**镜像后的目标骨名**筛选（`hips.position` 归属 `torso`/`lower`/`all`）；若 `reset_unlisted = true`，先将非命中集中的当前非静止骨旋转（及未命中的 `hips.position`）复位回 `restQ` / `[0, 0, 0]`；当 `blend > 0` 时复用 `pose/library.ts` 的最短弧球面混合（含 `leg_length_m` 缩放骨盆位移）写入 `workQ` / `workHips`；当 `blend = 0` 时不修改命中资产骨骼（与 `library.ts` 一致）。
3. **阶段 2 — 语义关节角与高层手指手势**：
   - 遍历 `joints`：对每根骨骼调用 `semantic.ts:applySemanticBone(bone, workQ[bone], angles, joint_mode)`：
     - `set`：按 `patterns: 人形关节语义与手势映射` 25 根核心骨表计算 `q_b`（上臂含基准 `B = R_z(-s·90°)`，足外翻 `R_z(s·roll)`，双眼同向 `yaw`），超 ROM 钳位并追加 `clamped[]`；
     - `add`：零增量直接原样返回 `workQ[bone]`（不拆解不破坏库底姿如 `hand_on_hip@1`）；非零增量先对输入轴按 ROM 限幅记入 `clamped[]`，上臂按共轭公式 **`normalize(workQ[bone] · B⁻¹ · Δ · B)`** 叠加，其余骨按 `normalize(workQ[bone] · q_delta)` 叠加，并对单轴铰链骨复核不反折；
   - `hips_position`：`set` 直接赋值，`add` 在 `workHips` 上累加，钳位在 `±100 m`，仅标记 `hips.position` 字段触及（不误触 `hips.rotation`）；
   - `left_hand_pose` / `right_hand_pose`：由 `semantic.ts:handPoseToQ(side, spec)` 按 `fist_right@1` 校准的确定性单侧参数表展开写入 `workQ`（省略 `preset` 时仅覆盖 `fingers` 显式列出的指头，未列手指保持阶段 1 底姿不动；忽略未映射末端指骨）。
4. **阶段 3 — 头部朝向 `head_look_at`**：
   - 调用 `pose(posable, ...)` 更新阶段 2 完整 FK 世界矩阵；取颈/头父链（优先最近映射的 `upperChest` → `chest` → `spine` → `hips`）的世界变换，把 `T_world - headWorld` 转换到颈与头归零旋转时的头部标准系：
     - 距离 `< 1e-4 m`：不改动颈/头，记 `reached: false, yaw_error_deg: 0, pitch_error_deg: 0, clamped: false`；
     - 正后方（`z < 0, |x| < 1e-6`）按 `+180°` 确定打破平局，正上下（`hypot(x, z) < 1e-6`）令 `yaw = 0`；
     - 按 `neck 35%` / `head 65%`（缺 `neck` 时 `head 100%`；`neck` 触限余量顺延给 `head`）在 ROM 内**覆盖**写入 `workQ.neck` / `workQ.head`；
     - 再次调用 `pose(posable, ...)`，以实际 FK 头部世界前向重测残余 `yaw_error_deg` / `pitch_error_deg` 与 `clamped`。
5. **阶段 4 — 四肢两段式 IK（`ik[]`）**：
   - 调用 `pose(posable, ...)` 更新阶段 3 完整 FK 世界矩阵；
   - 逐项处理 `ik`（`leftHand`/`rightHand`/`leftFoot`/`rightFoot`）：解析目标世界坐标 `T_world`（含可选 `offset_m`）并变换到角色根空间 `T_root = M_char⁻¹ · T_world`；
   - 构造两段式 `TwoBone`：起始平面法线 `c.normal` 来自当前阶段肢体（若肢体伸直，回退方向按角色标准系肘 `−Z` / 膝 `+Z` 经 `prepared.facing` 转至根空间）；若传入 `pole_hint`，将枚举或世界向量换算至根空间 `poleDir`，传给 `pose/ik.ts:solveTwoBone(limb, T_root, poleDir)`——在 `dir` 垂面投影得 `side = acrossOf(poleDir, dir)`、目标平面 `normal = side × dir`（使 `dir × normal = side` 落在 `poleDir` 同侧），保留 `c.normal` 供 `frameTurn` 使用；
   - 按 `ik.ts:ikValues` 同构路径，先以求解根空间转量左乘上/下段原根空间旋转，再经 `rig/poseEdit.ts:storedRotations` 依父子顺序反解回存储旋转 `p_b` 并同步更新 `workQ`（避免重复乘 `r_b⁻¹`），确保不反折；
   - 最终再调用一次 `pose(posable, ...)` 更新完整世界矩阵，量测每条 IK 的实际腕/踝末端世界坐标与 `residual_m`（`reached = residual_m <= 0.01`）以及 6 处 `landmarks`。
6. **产出字段级最小 `p_b` 补丁**：
   - 仅对最终结果与阶段 0 起态存在实际差值的 `(bone, field)` 生成字段级 `pose` 补丁（保留 6 位小数、规范化 `w ≥ 0`）：
     - 非 `hips` 骨骼回到静止输出 `null`（或单位四元数）；
     - `hips` 仅当 `rotation` 与 `position` **同时**归回静止时输出 `hips: null`，否则分别精确输出 `{rotation: [0,0,0,1]}` 或 `{position: [0,0,0]}`，绝不误清另一字段；
   - 若没有任何实质变化（如 `blend = 0` 且 `reset_unlisted = false`，或目标值与当前帧一致），产出空对象 `pose: {}` 提交 `complete`。

### 4. `completeSolvePose` 事务落库、空补丁与前后台撤回集成
- 位于 `backend/internal/creativescene/jobs_complete.go` 与 `jobs_pose.go`（`httpapi/creative_scene_jobs.go` 直接委托 `creativescene.Complete`，无需新增 handler DTO）：
  1. 解析 `SolvePoseRequest`，在 `CompleteInput.validate` 及完成入口严格校验：
     - `req.FrozenSceneRevision <= int64(out.SceneRevision) <= cur.Revision`；
     - 服务端根据 `req` 推导允许修改的 `(bone, field)` 白名单（仅按入参规则映射，零几何计算：`base_pose.mode == "reset"` 放开全部标准骨旋转与 `hips.position`；`asset` 放开 `resolved_asset` 命中 `parts` 集合，若 `reset_unlisted` 则放开未命中集合；`joints` 放开对应骨旋转；`hips_position` 放开 `hips.position`；`*_hand_pose` 放开对应侧点名/全指骨；`head_look_at` 放开 `{neck, head}` 旋转；`ik` 放开对应上下肢两骨旋转），拒绝白名单外任何骨骼或字段；
     - 校验 `ik_results` 与 `req.IK` 的 `end` 一一对应、`residual_m` 有限非负且 `reached == (residual_m <= 0.01)`；若 `req.HeadLookAt != nil` 则 `head_look_at_result` 必存在且误差有限；
     - 上述任一结构不合法直接返回 HTTP 400 `validation_failed`，任务保持 `claimed` 不变；
  2. 在数据库场景锁与保存点内：
     - 复核 `req.Expected["object:"+req.ObjectID+":content"]` 与当前 `cur.UnitRevs` 一致；若含 `req.WorldDeps`，按当前快照在目标帧求值并复算角色与目标世界矩阵（容差 `1e-5`）及目标模型修订/挂点局部位置；任一漂移则回滚保存点，调用 `describeConflict` 生成结构化冲突（不含 `write_model` 的 `retry_job_id`），任务转 `failed(code = "conflict")`；
     - 若 `len(out.Pose) == 0`（无实质变化）：不调用 `checkPosePatch`、不推进场景修订，直接成功终结任务并记 `SolvePoseResult{Unchanged: true, ObjectID: req.ObjectID, Frame: req.Frame, AppliedBones: []string{}, ...}`；
     - 若 `req.Frame == nil`：按 `out.Pose` 实际触及的**字段级路径**（`pose.<bone>.rotation` 与 `pose.hips.position` 分开）检查是否已有关键帧通道；任一命中则回滚保存点并记任务 `failed(code = "invalid_result", message = "骨骼字段 ... 已有关键帧通道，请传 frame 参数或先用 edit_scene 清除对应通道")`；
     - 否则组装单条字段级 `update_objects`（`req.Frame == nil` 写基础 `posePatch`，`req.Frame != nil` 复用 `agent_shots.go` 的 `isolateFrameKeys` 与 `poseChannels` 写入 `req.Frame` 并锚定 `req.PreserveFrames`，零 `timeline` 变更），经标准场景提交管线（`checkPoses`、单位上限、写入者 `Actor{Kind: "agent", RunID: job.RunID}`）原子落库。
- `creativeagent/scene_tools.go:sceneToolResult` 统一投影 `SolvePoseResult` 为含 `status: "succeeded"` 与数值型 `written_revision: int64`（无变化时 `unchanged: true` 省略 `written_revision`）的工具回执；冲突直接走结构化 `WriteConflict`（不生成烘焙 `retry_job_id`）。
- `frontend/src/creative-canvas/editor/agentScene.ts`：`sceneWriteTools` 加入 `'pose_character'`，`collectEvidence` 同步覆盖前台结果与后台终态 `task.result`（与 `write_model` 一致，忽略 `unchanged: true` 无修订回执），按终态 `written_revision`、`args.object_id`、`args.frame` 与 `result.applied_bones` 给出 L1 跳帧选骨定位，支持画布改动清单「恢复这一处／撤销本轮」与 `revert_run`（不污染创作者编辑器个人 `Cmd/Ctrl+Z` 撤销栈）。

### 5. `base.md` 与内置 Skill `scene-posing.v1` 分层
- `backend/internal/creativeagent/instructions/base.md`「搭建场景」段仅追加 2–3 句强约束（约 120 字，启用完整 `pose_character` 工具 schema 后通过 `compaction_regression_test`）：
  - 放人形角色且创作者未指定导入模型时用内置素体（`body_female@1` / `body_male@1`），判断不出性别先直接询问创作者；
  - 摆人形姿态优先用 `load_skill` 加载 `scene-posing`、先查姿态库参考再用 `pose_character`（不手算四元数，非人形骨架仍用 `edit_scene` 的 `node:<下标>`），改完用 `render_view` 回看自检。
- `deploy/creative-skills/scene-posing.v1/`：
  - `manifest.json`（`manifest_schema_version: 2`，`display_name: "3D 角色摆姿态"`，`required_tools`: `read_scene@1`、`pose_character@1`、`render_view@1`、`search_assets@2`、`read_asset@1`，`required_model_capabilities`: `["tool_calling"]`）；
  - `SKILL.md`：四步标准作业流程（确认角色与性别 → 读场景拿 `rig` 与 `anchors` + 查内置/个人姿态库 → `pose_character` 组合底姿/语义角/手势/`head_look_at`/IK，含「`Hand` IK 落点为腕关节、扶剑/握物配合 `offset_m` 偏移到握点」提示 → `render_view` 多角度回看检查重心、贴地、接触点、视线与穿模并微调）；
  - `references/joint-guide.md`：25 根核心骨轴向速查（自然垂臂 0°、侧平举 `abduct=90°` 奇异说明、典型角度样例）、6 种手势预设与 `pole_hint` 选择指南。

## 局部设计与偏差

- **部位过滤表 `parts` 的内置映射**：在 `semantic.ts` 与后端白名单推导中共用固定 10 个部位枚举（`all`、`torso`、`head`、`upper`、`lower`、`left_arm`、`right_arm`、`left_hand`、`right_hand`、`legs`），过滤一律按**镜像后的目标骨名**判定：
  - `torso`：`hips`（含 `hips.position`）、`spine`、`chest`、`upperChest`；
  - `head`：`neck`、`head`、`jaw`、`leftEye`、`rightEye`；
  - `left_arm`：`leftShoulder`、`leftUpperArm`、`leftLowerArm`、`leftHand`（不含手指，便于手臂与手势独立组合）；`right_arm` 同右侧；
  - `left_hand`：左 15 指骨；`right_hand`：右 15 指骨；
  - `legs`：双侧 `UpperLeg`、`LowerLeg`、`Foot`、`Toes`；
  - `upper = torso ∪ head ∪ left_arm ∪ right_arm ∪ left_hand ∪ right_hand`；`lower = hips（含 hips.position）∪ legs`；`all` 覆盖全部 55 根标准骨与 `hips.position`。
- **`read_scene` 不重复反算语义角度**：服务端无 `r_b`，不猜测 `p_b` 的语义角，而是由 `read_scene` 提供 `model.rig` + `model.anchors`（含 `world_m`）+ `pose`/`animated`，由 `pose_character` 执行回执提供精确的 `clamped`、`ik_results` 与 `landmarks`，辅以 `render_view` 视觉确认。
- **不新增 `model.rig` 到 `brief` 模式**：场景超过 300 物件进入 `brief` 模式时沿用原规则仅返回 `id/name/kind/parent/position`；助手按 `object_ids` 拉取详情可拿到 `model.rig` 与 `model.anchors`（受既有 `fit()` 字节预算约束）。

## 接口与数据契约

- **契约状态**：扩展（向后兼容，无破坏性变更）。
- **交付映射**：由本子项通过 `lti epic bind --deliver` 完整交付 Epic v16 的 `patterns: ADD 人形关节语义与手势映射` 与 `api: ADD 助手角色摆姿工具`；`edit_scene@1` 与现有场景命令接口保持不变。
- **跨 Epic 串行协调**：`0088_creative_scene_solve_pose_job` 扩展 `creative_scene_jobs.kind` 与 `creative_agent_tool_tasks.tool_key` CHECK、以及 `creativescene/agent.go` 增加 `ModelView.Rig`/`Anchors` 已在 Epic `roadmap.md` 中登记与 `creative-mcp-server`、`scene-agent-modeling` 串行合并。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/platform/store/migrations/0088_creative_scene_solve_pose_job.up.sql` | 新增 | 同步放宽 `creative_scene_jobs.kind` CHECK（`'solve_pose'`）、`creative_agent_tool_tasks.tool_key` CHECK（`'pose_character'`）与 `creative_scene_jobs_tool_task` 触发器参数 |
| `backend/internal/platform/store/migrations/0088_creative_scene_solve_pose_job.down.sql` | 新增 | 任一表存在 `'solve_pose'` / `'pose_character'` 行时拒绝回滚，空表恢复原约束与触发器 |
| `api/openapi.yaml` | 修改 | 扩展 `CreativeSceneJobKind`（`solve_pose`）、`CreativeSceneJobCompletePayload.solve_pose`、错误码 `solve_error`、任务卡 `tool_key`（`pose_character`）与诊断 schema |
| `backend/internal/platform/httpapi/api.gen.go` | 重新生成 | `make generate` 产出（`creative_scene_jobs.go` 直接委托 `creativescene.Complete`，无需另建 DTO） |
| `frontend/src/api/schema.d.ts` | 重新生成 | `make generate` 产出 |
| `backend/internal/creativescene/agent.go` | 修改 | `ModelView` 新增 `Rig`（`*bool` 显式 `has_fingers`）与 `Anchors`（先整场按帧算 `sceneWorld` 再过滤） |
| `backend/internal/creativescene/jobs.go` | 修改 | 新增 `KindSolvePose`、`legacyDefaultKinds`（省略/空 `kinds` 默认集）与 `JobResult.SolvePose` |
| `backend/internal/creativescene/jobs_pose.go` | 新增 | `SolvePoseRequest`/`WorldDeps`/`SolvePoseOutput`/`SolvePoseResult`、入队校验与世界依赖冻结、允许写骨白名单、空补丁直结与 `completeSolvePose` 原子落库 |
| `backend/internal/creativescene/jobs_complete.go` | 修改 | `hostErrorCodes` 追加 `"solve_error"`，`CompleteInput` 追加 `SolvePose`，`CompleteInput.validate` 与 `complete` 分发 `KindSolvePose` |
| `backend/internal/creativeagent/tool_registry.go` | 修改 | 注册 `pose_character@1`（场景写工具互斥资源锁 `sceneResources(true)`） |
| `backend/internal/creativeagent/scene_tools.go` | 修改 | `poseCharacterTool` 常量、`sceneWriteTool` 加入、`sceneTool` 分发、`sceneToolResult` 投影 `SolvePose`（含数值 `written_revision`、`status`、`unchanged` 与无烘焙 `retry_job_id` 冲突） |
| `backend/internal/creativeagent/scene_pose_tool.go` | 新增 | `pose_character@1` 工具 schema、参数预检、事务内严格个人姿态库权限谓词、`parkOnJob` 接入 |
| `backend/internal/creativeagent/tool_tasks.go` | 修改 | `sceneToolKey` 加入 `KindSolvePose -> pose_character`，`cancelSourceInTx` 加入 `poseCharacterTool` |
| `backend/internal/creativeagent/service.go` | 修改 | `NewService` 的 `toolSources` finisher 映射加入 `"pose_character": sceneTaskSource{}` |
| `backend/internal/creativeagent/scene_waiter.go` | 修改 | `cancelRunSceneJobsInTx` SQL 白名单加入 `'pose_character'`（原运行结束时保留后台求解任务） |
| `backend/internal/creativeagent/run_stream.go` | 修改 | 耗时工具块流式列表加入 `poseCharacterTool` |
| `backend/internal/creativeagent/instructions/base.md` | 修改 | 「搭建场景」追加选素体、缺性别先问与 `scene-posing` / `pose_character` 精简约束 |
| `deploy/creative-skills/scene-posing.v1/manifest.json` | 新增 | 内置「3D 角色摆姿态」技能清单 |
| `deploy/creative-skills/scene-posing.v1/SKILL.md` | 新增 | 内置摆姿态标准工作流、腕点偏移提示与自检指引 |
| `deploy/creative-skills/scene-posing.v1/references/joint-guide.md` | 新增 | 25 根核心骨轴向速查（含 `abduct=90°` 说明）、6 种手势预设与 `pole_hint` 指南 |
| `frontend/src/creative-scene/pose/semantic.ts` | 新增 | `patterns: 人形关节语义与手势映射` 纯函数（25 骨语义角、垂臂 0°、共轭 `add`、ROM 钳位、手腕防捏起、6 种确定性手势与 10 项部位表） |
| `frontend/src/creative-scene/pose/semanticVectors.json` | 新增 | 固定数学测试向量（垂臂加前抬、叉腰加零、足外翻、双眼例外、左右镜像、T/垂臂恒等、ROM 钳位、`fist_right@1` 校对） |
| `frontend/src/creative-scene/pose/ik.ts` | 修改 | `solveTwoBone` 新增可选 `poleDir` 目标弯折方向（`normal = side × dir`，保持 `c.normal` 与交互路径完全不变） |
| `frontend/src/creative-scene/pose/solvePose.ts` | 新增 | 四阶段纯 CPU 骨架求解器（复用 `posableOf`、`rig/pose.ts:pose()`、`library.ts`、`ik.ts`、`storedRotations`，输出字段级 `p_b` + 诊断 + `landmarks`） |
| `frontend/src/creative-scene/host/jobs.ts` | 修改 | `pageJobKinds` 追加 `'solve_pose'`，`CompletePayload` 新增 `solve_pose` 字段与 `solve_error` |
| `frontend/src/creative-scene/host/launcher.ts` | 修改 | 按 GPU 探测与 device-lost 状态动态构造认领 `kinds`，确保纯 CPU `solve_pose` 在无 GPU 页面仍可认领 |
| `frontend/src/creative-scene/host/executor.ts` | 修改 | `ExecutorDeps` 新增 `solvePose`，`SceneExecutor.run` 分发 `solve_pose` 并上报完成/失败 |
| `frontend/src/creative-scene/host/pageExecutor.ts` | 修改 | 装配 `solvePose` 执行依赖（读取场景快照与按需加载目标角色模板，无需打开 3D 编辑器或加载道具 GLB） |
| `frontend/src/creative-canvas/editor/agentScene.ts` | 修改 | `sceneWriteTools` 加入 `'pose_character'`，`collectEvidence` 同时兼容前台与后台终态 `task.result` 定位目标角色、帧号与受改骨骼 |

## 验证与交付

- **数据库与迁移测试**：新增 `creative_scene_solve_pose_migration_test.go`（覆盖两表新记录分别拦截 down 回滚与空表回滚）；按既有委托链精准更新回滚测试——在共享链头退一次 `0088`，两份独立序列各加一项，并处理 `TestCreativePoseAssetsMigration` 内直接 down 的拒绝分支；
- **后端单测与容器集成测试**：
  - `creativescene`：`read_scene`（含未点名父组关键帧 `world_m`、`has_fingers: false` 与窄预算 `fit()`）、`solve_pose` 入队/并发冲突（含**求解中移动剑的父组冲突**与**修改无关灯光放行**）/字段级已有通道保护/空补丁 `unchanged: true`/请求白名单外骨骼 HTTP 400/帧隔离 `preserve_frames`/`revert_run`、既有 `edit_scene` 底层 `pose` 回归；
  - `httpapi`：`claim` 能力协商（省略/空 `kinds` 与旧 `kinds` 均不认领 `solve_pose`，只读权限拒绝 `complete`）与 `complete` 端到端 HTTP 测试；
  - `creativeagent`：前台登记并唤醒、**原运行先结束后后台求解写入并通知**、事务内个人姿态严格权限（含「同账号曾引用后进回收站」与「有 `canvas_metadata` 无 `media_metadata`」两例）、`TestBuiltInSkillPackagesOnlyNameRegisteredTools`、启用 `pose_character` 完整工具 schema 的 `compaction_regression_test` 与覆盖所有新增模型可见文本的「摄影师」+「用户」双词定向检查；
- **前端单测与浏览器 E2E**：
  - `frontend/scripts/creative-scene-agent-posing.test.ts`：`semanticVectors.json` 全量断言（含**垂臂加前抬**、左右各一侧、`hand_on_hip@1` 加零、`fist_right@1` 校对与 `pinch` 指尖距离）、`head_look_at` 四边界（已对准/倾斜躯干/无颈/正后方）、**显式 `pole_hint` 肘/膝半空间侧别断言**、A/T 姿势跨角色四阶段求解（含 `offsetHips` 蹲姿）、无 GPU 页面 `launcher.ts` 仅认领 `solve_pose`、以及 `agentScene.ts` 前后台终态证据定位；
  - `frontend/scripts/creative-scene-agent-posing.e2e.mjs`：Chromium 真实页面宿主（含未开 3D 编辑器与冷加载模型）认领 `solve_pose` 任务、在真实女素体与导入 A 姿势角色上求解并回看渲染验证无扭曲/IK 贴合；
- **契约与静态检查**：`make generate-check` 零漂移、`golangci-lint`、`oxlint`、`tsc -b`。
- **Owner 实跑验收（Epic A7）**：使用真实模型跑至少两组对照样例（每例至少两次，含「女性角色回头看镜头，右手扶剑」及「未指明性别的人物搭分镜」），输出回看图与工具轨迹供 Owner 最终判断。
