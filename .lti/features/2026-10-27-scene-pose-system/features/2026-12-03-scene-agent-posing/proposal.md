---
risk:
  factors: [trust-boundary, data-migration, concurrency, broad-impact]
behavior: changed
reads: [creative/scene, creative/agent-run, creative/library]
decisionsPending: false
---
# 子项 6：助手语义摆姿态与回看自检（scene-agent-posing）

## Why

承接 Epic [scene-pose-system](../../proposal.md) 批准基线 **v16**（[路线图](../../roadmap.md#子项) 最后一项子项 6，目标验收 **A7**），并基于已合入的 `scene-shot-keyframe-decoupling` 分镜与关键帧解耦基线推进。前 5 项子项已交付时间线、GLB 导入、内置男女素体、蒙皮渲染、姿态模式与姿态库，但助手目前摆姿态仍存在四处断层：

1. **裸写四元数与 A/T 姿势失真**：现有 `edit_scene` 的 `pose` 字段要求助手直接计算标准空间四元数 `p_b`（相对模型静止姿势）。LLM 手算四元数极易出错；且姿态库存储的是相对 T 姿势的 `q_b`，若直接套入 A 姿势导入角色（如 VRM / Mixamo），手臂会出现 30°–45° 的严重歪斜。
2. **无法在姿态库基础上二次创作与接触点对齐**：助手虽能经 `search_assets` / `read_asset` 查阅内置与个人姿态，却缺乏按比例混合、局部部位筛选、镜像、高层手指手势、头部 `look_at` 与四肢 IK（手扶剑柄、脚踩地面）的求解链路。
3. **缺少场景骨架与挂点上下文**：`read_scene` 的 `objects[].model` 尚未暴露模型骨架摘要 `rig`（是否标准人形、有无手指、缺失可选骨）与挂点 `anchors`（含世界坐标），助手无法可靠识别可摆姿角色或定位道具挂点。
4. **缺少面向 3D 摆姿的工作流指导**：尚未将「按描述选内置素体、性别不明直接对话问创作者、优先查姿态库参考、用 `render_view` 多角度回看自检」与关节语义速查沉淀为按需加载的内置 Skill 与精简基础规则。

本子项在不改变、不削弱 `edit_scene` 底层 `pose` 能力的前提下，交付独立高层工具 `pose_character@1`、前端轻量客户端任务 `solve_pose`、`read_scene` 骨架/挂点增量与内置 `scene-posing` Skill，打通整个 `scene-pose-system` Epic 的最后一环。

## What Changes

- **交付 Epic v16 的 2 项契约**（已通过 `epic bind --deliver` 绑定，不复制到子项 `contracts.md`）：
  - `patterns: ADD 人形关节语义与手势映射`
  - `api: ADD 助手角色摆姿工具`
- **数据库与 OpenAPI**：
  - 新增迁移 `0088_creative_scene_solve_pose_job.{up,down}.sql`：同步扩展 `creative_scene_jobs.kind` CHECK（追加 `'solve_pose'`）、`creative_agent_tool_tasks.tool_key` CHECK（追加 `'pose_character'`）以及 `creative_scene_jobs_tool_task` 触发器参数列表（追加 `'pose_character'`）；down 迁移若任一表已存在对应新记录则拒绝回滚（前向修复）；按既有迁移测试的委托链结构适配回滚测试（共享链头退一次 `0088`、两份独立序列各补一条、并适配 `TestCreativePoseAssetsMigration` 直接 down 拒绝分支）；
  - `api/openapi.yaml` 扩展 `CreativeSceneJobKind`（追加 `solve_pose`）、`CreativeSceneJobCompletePayload.solve_pose`、任务错误码 `solve_error`、工具任务卡 `tool_key` 枚举（追加 `pose_character`）及对应诊断结构，同步运行 `make generate` 且保证 `make generate-check` 零漂移。
- **后端（`creativescene`、`creativeagent`、`httpapi`）**：
  - **`read_scene` 增量暴露**（`creativescene/agent.go`）：在整场按当前读取帧求值并算出 `sceneWorld(scene.Objects).worldMatrix(id)` 后再按 `object_ids` 过滤，对带骨架模型返回 `model.rig`（`kind`、显式 `has_fingers`（含 `false`）、`missing_optional`、`joint_count`、`skeleton_fingerprint`），对带挂点模型返回 `model.anchors`（`id`、`local_m` 与 `world_m`），遵循既有 `fit()` 预算策略；
  - **`solve_pose` 客户端任务闭环**（`creativescene/jobs.go`、`jobs_pose.go`、`jobs_complete.go`）：
    - 入队前校验目标物件为标准人形 `model_instance`、参数外形严格合法（拒绝未知骨骼/轴、非法枚举、显式 `null` 与无改动空调用）；引用账号姿态资产时在入队事务内直接按本账号校验「资产未进回收站、修订归属该姿态资产、`libraryAllowed(ctx, true)`（含 `media_metadata`）、内容可用且 `rig_kind=humanoid`」（内置 `builtin_id` 免资产库授权），封装规范化 `bones` 与 `leg_length_m`（沿用 64 KiB 上限）装入任务载荷；
    - 建任务时校验 `based_on_revision` 并发基线并冻结 `frozen_scene_revision`、`expected`（`object:<id>:content`）以及（含 `head_look_at`/`ik` 时）目标帧角色与引用目标物件的世界矩阵/挂点 `world_deps`；`claim` 省略或空 `kinds` 保持旧三种默认集，`solve_pose` 须显式上报；`hostErrorCodes` 补齐 `solve_error`；
    - 完成事务（`httpapi/creative_scene_jobs.go` 直接委托 `creativescene.Complete` 与 `CompleteInput.validate`）复核准入/租约/`frozen_scene_revision ≤ out.SceneRevision ≤ cur.Revision`、允许写骨 `(bone, field)` 白名单、IK/转头诊断完整性，并在场景锁内复核 `object:<id>:content` 与 `world_deps` 未漂移（漂移转 `failed(code="conflict")` 绝不覆盖，无关物件修改放行）；求解产出空补丁时直接成功终结任务且不推新场景修订（`unchanged: true, applied_bones: []`）；有变化时以字段级补丁检查已有通道（省略 `frame` 遇已有通道拒绝）并复用 `isolateFrameKeys(frame, preserve_frames)` 原子落库并写 `run_id`；
  - **高层工具 `pose_character@1` 注册与前后台任务链路**（`creativeagent/tool_registry.go`、`scene_tools.go`、`scene_pose_tool.go`、`tool_tasks.go`、`service.go`、`scene_waiter.go`、`run_stream.go`）：接入场景写工具互斥资源锁、`sceneWriteTool`、`parkOnJob` 按 `(run_id, tool_call_id)` 幂等复用、`sceneToolKey`、finisher 来源映射、`cancelSourceInTx`、`cancelRunSceneJobsInTx` 后台保留白名单、`ResultOf` + `sceneToolResult` 统一投影（输出 `status: "succeeded"` 与数值型 `written_revision`，冲突不带烘焙 `retry_job_id`）及 `revert_run` 撤回；`edit_scene` 底层 `pose` 能力完全不变；
  - **基础指令与内置 Skill**：`backend/internal/creativeagent/instructions/base.md` 补齐 2–3 句强约束（选内置男/女素体、性别不明直接对话问创作者、先查姿态库参考再调姿、改完调用 `render_view` 回看自检）；新增内置技能包 `deploy/creative-skills/scene-posing.v1/`（`manifest.json` + `SKILL.md` + 关节/手势/腕点偏移/自检参考）并纳入 `TestBuiltInSkillPackagesOnlyNameRegisteredTools` 与双词禁用守卫校验。
- **前端（`creative-scene` 与 `creative-canvas`）**：
  - **人形关节语义、手势与四阶段求解器**（`frontend/src/creative-scene/pose/{semantic.ts,semanticVectors.json,ik.ts,solvePose.ts}`）：按 `patterns: 人形关节语义与手势映射` 实现 25 根核心骨解剖语义角（手臂自然垂臂 0° 基准、`add` 共轭公式 `q_base · B⁻¹ · Δ · B` 与零增量恒等保留底姿、除双眼共同视向外左右精确镜像、足外翻 `R_z(s·roll)`、ROM 硬钳位与手腕 `±20°` 防捏起保护）、经 `fist_right@1` 校准的 6 种单侧手势确定性数值表与逐指覆盖；使用 `posableOf` + `rig/pose.ts:pose()` 共用视口求值顺序（含 `offsetHips` 与 VRM 约束、完整 `restQ` 保护 A-pose）完成四阶段纯 CPU 求解（含颈父链基准 `head_look_at` 与 `solveTwoBone` 可选 `poleDir` 显式目标平面 `normal = side × dir`、标准方向直肢回退及 `storedRotations` 反解），产出字段级 `p_b` 与诊断/`landmarks`；配固定 JSON 测试向量锁死全部数学不变量；
  - **客户端任务执行器与纯 CPU 能力独立性**（`frontend/src/creative-scene/host/{jobs.ts,launcher.ts,executor.ts,pageExecutor.ts}`）：`pageJobKinds` 追加 `'solve_pose'`，`launcher.ts` 按 GPU 探测与 device-lost 状态动态构造认领列表使纯 CPU `solve_pose` 在无 GPU 或设备丢失页面仍可认领执行；
  - **画布助手改动面板联动**（`frontend/src/creative-canvas/editor/agentScene.ts`）：`sceneWriteTools` 与 `collectEvidence` 同时兼容 `pose_character` 的前台结果与后台终态 `task.result`，按终态 `written_revision`、`args.frame` 与 `applied_bones` 支持改动清单跳帧选骨定位及「恢复这一处／撤销本轮」。

不做（明确边界）：
- 不修改或破坏 `edit_scene` 现有底层 `pose` 与非人形 `node:<index>` 写入能力；
- 助手不直接创建或修改账号姿态资产（姿态存库仍由创作者在姿态架操作）；
- `pose_character@1` 不支持非人形骨架（`rig_kind = "skeleton"`）；
- 不依赖尚未落地的 CG-27 助手选项卡（性别不明直接在对话中询问创作者）；
- 不做全身多段脊柱 IK、自动碰撞/穿模物理求解或从照片估计姿态。

## Acceptance Criteria

- **AC-1 `read_scene` 骨架与挂点上下文暴露**：
  - WHEN 场景包含内置素体、无手指导入人形角色、非人形机器人及带 `anchor:grip` 的代码模型（且位于未被 `object_ids` 点名的带平移/旋转关键帧父组下），助手调用 `read_scene`（含省略 `frame`、指定 `frame`、`object_ids` 过滤与窄字节预算），THEN 带骨架模型返回准确的 `model.rig`（`humanoid` 时显式输出 `has_fingers: true/false`），无骨架模型省略 `rig`；带挂点模型返回 `model.anchors` 且 `world_m` 完整计入隐藏父组在该帧的层级世界变换，窄预算遵循既有 `fit()` 裁剪而不出错。
- **AC-2 语义角度、垂臂 0° 与 `add` 共轭叠加、左右镜像对称、确定性手势与 ROM 防捏起保护**：
  - WHEN 运行固定 JSON 测试向量（前端单测）验证 25 根核心骨语义角、上臂垂臂 0° 基准（`raise=0, abduct=90, twist=0` 恒等于 `I`；`abduct=0` 精确垂臂）、**垂臂加前抬（`add {raise: 30}` 左右各一侧肘方向准确朝前下而非绕轴滚转）**、**`hand_on_hip@1` 加零增量精确原样保留**、足外翻 `R_z(s·roll)`、双眼共同视向镜像例外、除双眼外左右精确镜像（`(x, y, z, w) ↔ (x, −y, −z, w)` 误差 `< 1e-6`）、6 种确定性手势（`fist` 校对 `fist_right@1`、`pinch` 检验拇食指尖距离、无 `preset` 仅改点名手指）及超界输入（屈肘 `-30°`、屈膝 `-20°`、手腕滚转 `120°`），THEN 全部方向与数值断言精确命中，超界值自动钳位（手腕 `roll` 硬限 `±20°`）并产出对应 `clamped[]` 明细。
- **AC-3 `pose_character@1` 全四阶段流水线、显式 `pole_hint` 半空间与 A/T 姿势跨角色精准求解**：
  - WHEN 分别对内置女素体（T 姿势）与 A 姿势导入人形角色调用 `pose_character`，组合「套用内置 `look_back@1`（`blend=0.85`、`reset_unlisted=true`）+ 带 `hips.position` 蹲姿与左臂语义角微调 + `right_hand_pose: {preset: "grip"}` + `head_look_at`（覆盖已有转头、倾斜躯干、无颈与正后方 4 类边界）+ 右手 IK 对准剑物件 `anchor:grip`（带 `offset_m` 与显式 `pole_hint: "back"` / `"up"`）」，THEN 四阶段复用 `rig/pose.ts:pose()` 求值且不丢 `offsetHips`/VRM 约束与 A-pose `restQ`，**显式断言肘/膝中点落在 `pole_hint` 所指正确半空间**（而非对侧），A 姿势角色四肢方向与女素体一致，`ik_results` 报告 `reached: true`（`residual_m ≤ 0.01`），且返回完整 `landmarks`、数值型 `written_revision` 与 `applied_bones`；求解无变化时（如 `blend=0` 且 `reset_unlisted=false`）直接成功返回 `unchanged: true, applied_bones: []` 且不推新修订。
- **AC-4 姿态库局部部位筛选、镜像、字段级骨盆与事务内严格权限隔离**：
  - WHEN `base_pose.mode = "asset"` 分别引用内置姿态（`builtin_id`）与账号个人姿态（`content_revision_id`，配合 `parts: ["right_hand"]`、`mirror: true`、`blend: 0.6`），THEN `parts` 按镜像后目标骨过滤、骨盆单清旋转不误清 `hips.position`；内置姿态免账号资产库授权即可套用；账号姿态在入队事务内严格校验归属与读权限——**同账号曾引用但已进回收站的姿态、有 `canvas_metadata` 但缺 `media_metadata`、跨账号或非人形姿态一律 `creative_tool_refused` 且不入队任务**。
- **AC-5 时间线帧隔离、世界空间并发冲突、后台完成撤回与底层能力兼容**：
  - WHEN 助手调用 `pose_character(frame=24, preserve_frames=[0])` 修改第 24 帧姿态（分别覆盖前台运行以及**另一标签完成且原运行已结束的后台模式**），THEN 第 24 帧写入新姿态且第 0 帧求值与渲染指纹逐字节不变，运行改动清单不含 `timeline` 单元，画布助手面板均能凭终态 `written_revision`/`frame`/`applied_bones` 精准 L1 跳帧选骨定位，并支持「恢复这一处／撤销本轮」与 `edit_scene({op: "revert_run"})` 完整回退（不污染个人 `Cmd/Ctrl+Z` 撤销栈）；
  - WHEN 省略 `frame` 调用 `pose_character` 但要改写的骨骼字段已有 `pose.*` 关键帧通道（精确到字段级，如已有 `hips.position` 通道但只改 `hips.rotation` 互不误拒），THEN 拒绝写入并提示指定 `frame` 或先清除通道；
  - WHEN `based_on_revision` 之后或 `solve_pose` 页面求解期间，创作者修改角色内容单元、**或移动 IK 目标剑物件的父组**，THEN 服务端绝不覆盖，返回 `status: "conflict"`（无烘焙 `retry_job_id`）及最新 `revision`；而求解期间仅修改一盏无关灯光时正常提交成功；
  - WHEN 既有测试与场景通过 `edit_scene` 直接写/清人形与非人形 `node:<index>` 姿态，THEN 行为 100% 保持不变。
- **AC-6 客户端任务能力协商、纯 CPU 独立性、完成白名单校验与迁移升降级**：
  - WHEN 旧宿主 `claim` 省略 `kinds`、传空数组或未上报 `"solve_pose"`，THEN 不会认领 `solve_pose` 任务；当工作区页面未打开 3D 编辑器、模型冷加载或 WebGPU 探测失败/device-lost 时，仍可正常认领并纯 CPU 执行 `solve_pose`；当模拟回报请求白名单外骨骼、缺失必需 `ik_results`/`head_look_at_result`、旧 `scene_revision < frozen_scene_revision`（均返 HTTP 400 且任务维持 claimed）、只读权限拒绝、租约过期重试 3 次转 `host_error` 或无页面超时转 `expired` 时，THEN 状态流转、错误码与 `(run_id, tool_call_id)` 幂等重放全部符合契约；
  - WHEN 运行数据库迁移测试（`0088` 升降级及既有 `0084`–`0087` 链式回滚测试），THEN 空表可干净回滚，任一表存在 `solve_pose` / `pose_character` 新记录时 down 迁移拒绝回滚。
- **AC-7 选素体、缺性别先问、内置 `scene-posing` Skill 与真实模型质量验收（Epic A7）**：
  - WHEN 同步内置技能目录并运行 `TestBuiltInSkillPackagesOnlyNameRegisteredTools`、启用 `pose_character` 完整工具 schema 后的 `compaction_regression_test` 与定向双词检查，THEN `deploy/creative-skills/scene-posing.v1/` 合法注册可用、所有新增模型可见文本（`base.md`、`scene-posing.v1/`、`scene_pose_tool.go`）`0` 处「摄影师」且 `0` 处「用户」；
  - WHEN 在真实模型上实跑至少两组对照样例（每例至少两次，含「女性角色回头看镜头，右手扶剑」以及「未指明性别的人物搭分镜」），THEN 明确性别时助手选对应内置素体、先查姿态库参考并调用 `pose_character` + `render_view` 回看自检；判断不出性别时先在对话中询问创作者确认而不擅自落位。**最终摆姿质量由 Owner 逐例审片确认**。

## Impact

- **数据库与迁移测试**：
  - 新增 `backend/internal/platform/store/migrations/0088_creative_scene_solve_pose_job.{up,down}.sql`；
  - 新增 `backend/internal/platform/store/creative_scene_solve_pose_migration_test.go`，同步适配既有 `0084`–`0087` 迁移链测试 helper。
- **OpenAPI 与生成物**：
  - `api/openapi.yaml`、`backend/internal/platform/httpapi/api.gen.go`、`frontend/src/api/schema.d.ts`。
- **后端**：
  - `backend/internal/creativescene/`（`agent.go`、`jobs.go`、`jobs_pose.go`、`jobs_complete.go` 及单测/集成测试）；
  - `backend/internal/platform/httpapi/`（仅重新生成 `api.gen.go` 与补充集成测试；`creative_scene_jobs.go` 直接委托 `creativescene.Complete`）；
  - `backend/internal/creativeagent/`（`tool_registry.go`、`scene_tools.go`、`scene_pose_tool.go`、`tool_tasks.go`、`service.go`、`scene_waiter.go`、`run_stream.go`、`instructions/base.md` 及测试）；
  - `deploy/creative-skills/scene-posing.v1/`（`manifest.json`、`SKILL.md`、`references/joint-guide.md`）。
- **前端**：
  - `frontend/src/creative-scene/pose/`（`semantic.ts`、`semanticVectors.json`、`ik.ts`、`solvePose.ts`）；
  - `frontend/src/creative-scene/host/`（`jobs.ts`、`launcher.ts`、`executor.ts`、`pageExecutor.ts`）；
  - `frontend/src/creative-canvas/editor/agentScene.ts`；
  - `frontend/scripts/creative-scene-agent-posing.test.ts`、`frontend/scripts/creative-scene-agent-posing.e2e.mjs`。
- **契约与 Living Spec**：
  - 交付 Epic v16 2 项契约：`patterns: 人形关节语义与手势映射`、`api: 助手角色摆姿工具`；
  - 更新 `.lti/specs/creative/scene/spec.md`（`ADD 助手摆姿态`、`MODIFY 助手按分镜搭镜头`）。

## Risk Notes

- **`trust-boundary`（跨账号/已删除姿态资产隔离与客户端回报越权写骨）**：`readAccess.readable(..., true)` 不能单独排除已进回收站或无 `media_metadata` 的姿态，渲染端回传的 `solve_pose.pose` 与诊断亦属于不可信输入。缓解：入队事务内直接按本账号校验资产未删除、修订归属、`libraryAllowed(ctx, true)` 与 `rig_kind=humanoid` 并仅封装 64 KiB 内的规范化 `bones`/`leg_length_m`；`complete` 事务内按请求推导允许写入的 `(bone, field)` 白名单、`frozen_scene_revision ≤ scene_revision ≤ cur.Revision`、`checkPosePatch`/`checkPoses` 及 1:1 诊断完整性校验后再落库。
- **`data-migration`（双表 CHECK/触发器扩增与既有迁移回滚委托链）**：`0088` 需同时扩展 `creative_scene_jobs.kind`、`creative_agent_tool_tasks.tool_key` 及触发器 `creative_scene_jobs_tool_task`；仓库既有 6 处迁移测试中 3 个 helper 逐级委托。缓解：`0088` 统一处理两表约束与触发器（down 守住两类新记录），按委托链结构在链头退一次 `0088`、两份独立序列各加一项，并处理 `TestCreativePoseAssetsMigration` 直接 down 的拒绝分支。
- **`concurrency`（求解窗口内的姿态竞态、世界空间依赖漂移与通道覆盖）**：等待页面求解期间创作者可能改角色姿态、插关键帧通道、或移动 IK 目标的父组。缓解：建任务时校验 `based_on_revision` 并冻结 `frozen_scene_revision`、`object:<id>:content` 与 `world_deps`（角色与目标世界矩阵/挂点）；`complete` 在场景锁内二次复核全部冻结项（漂移返 `status="conflict"` 绝不覆盖，无关灯光修改放行），并在省略 `frame` 时按字段级复核已有 `pose.*` 通道。
- **`broad-impact`（真实模型摆姿观感与上下文预算）**：语义角/手势定义若与 LLM 空间直觉偏差，或 `base.md` 与工具 schema 过度膨胀，会同时影响摆姿效果与 `compaction_regression_test` 预算。缓解：采用自然垂臂 0° 基准、共轭 `add` 增量与 `fist_right@1` 校准手势，详尽手册沉入按需加载的 `scene-posing` Skill，启用完整新工具 schema 实跑 `compaction_regression_test`，并在验收阶段跑真实模型多例实测由 Owner 拍板。
