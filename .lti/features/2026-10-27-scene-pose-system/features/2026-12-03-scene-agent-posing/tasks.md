# Implementation Tasks: scene-agent-posing

## 1. 数据库迁移与 OpenAPI 契约同步

- [ ] 1.1 新增 `backend/internal/platform/store/migrations/0088_creative_scene_solve_pose_job.{up,down}.sql`（同步扩展 `creative_scene_jobs.kind` CHECK 追加 `'solve_pose'`、`creative_agent_tool_tasks.tool_key` CHECK 追加 `'pose_character'` 及 `creative_scene_jobs_tool_task` 触发器参数，down 迁移在任一表存在新记录时拒绝回滚）
- [ ] 1.2 新增 `backend/internal/platform/store/creative_scene_solve_pose_migration_test.go`（覆盖两表拒绝回滚与空表回滚），并按既有迁移测试的委托链精准适配回滚序列（共享链头退一次 `0088`、两份独立序列各补一条、并适配 `TestCreativePoseAssetsMigration` 直接 down 拒绝分支）
- [ ] 1.3 更新 `api/openapi.yaml`（`CreativeSceneJobKind`、`CreativeSceneJobCompletePayload.solve_pose`、失败码 `solve_error`、任务卡 `tool_key` 枚举 `pose_character` 及诊断 schema），运行 `make generate` 与 `make generate-check` 验证零漂移

## 2. `read_scene` 骨架与挂点增量暴露

- [ ] 2.1 修改 `backend/internal/creativescene/agent.go`：先对整场按读取帧求值并计算 `sceneWorld(scene.Objects).worldMatrix(id)` 再按 `object_ids` 过滤，为 `ModelView` 新增 `Rig`（`humanoid` 显式输出 `*bool` `has_fingers`、`missing_optional`；`skeleton` 输出 `joint_count`/`skeleton_fingerprint`）与 `Anchors`（`id`、`local_m`、`world_m`）
- [ ] 2.2 补充 `creativescene` 单测覆盖内置素体、无手指导入人形（`has_fingers: false`）、非人形机器人、位于未被 `object_ids` 点名的旋转/平移关键帧父组下的挂点世界坐标、窄预算 `fit()` 裁剪及无骨架/无挂点模型的省略行为

## 3. 后端 `solve_pose` 任务闭环与 `pose_character@1` 前后台工具

- [ ] 3.1 修改 `backend/internal/creativescene/jobs.go`、`jobs_complete.go` 并新增 `jobs_pose.go`：实现 `KindSolvePose`、`legacyDefaultKinds`（省略/空 `kinds` 默认集）、`hostErrorCodes` 追加 `solve_error`、入队校验（目标人形、挂点/物件存在性、`based_on_revision` 检查、冻结 `frozen_scene_revision`/`expected`/`world_deps`、资产封装）以及 `completeSolvePose` 原子落库（校验 `frozen_scene_revision ≤ scene_revision ≤ cur.Revision`、推导允许写骨 `(bone, field)` 白名单、1:1 IK/转头诊断校验、锁内复核 `expected` 与 `world_deps` 漂移返 `WriteConflict`、空补丁直结返回 `unchanged: true`、字段级已有通道拒绝、带 `frame` 复用 `isolateFrameKeys` 锚定 `preserve_frames`、记录 `run_id`）
- [ ] 3.2 补充 `backend/internal/platform/httpapi` 集成测试（`CompleteCreativeSceneJob` 直接委托 `creativescene.Complete`）：覆盖 `claim` 省略/空/旧 `kinds` 能力协商、只读权限拒绝 `complete`、请求白名单外骨骼与缺诊断 HTTP 400、租约失权 409 及端到端落库
- [ ] 3.3 修改 `backend/internal/creativeagent/{tool_registry.go,scene_tools.go,tool_tasks.go,service.go,scene_waiter.go,run_stream.go}` 并新增 `scene_pose_tool.go`：注册 `pose_character@1`（场景写互斥锁、事务内严格个人姿态库权限谓词、`parkOnJob` 幂等复用与 `creative_agent_tool_tasks` 登记、`sceneToolKey`、finisher `toolSources`、`cancelSourceInTx`、`cancelRunSceneJobsInTx` 后台保留、`sceneToolResult` 投影 `status`+数值 `written_revision` 与无烘焙重试冲突），确认 `edit_scene` 底层 `pose` 能力零回归
- [ ] 3.4 补充 `creativescene` 与 `creativeagent` 容器集成测试，重点覆盖首批关键验证：**求解中移动目标剑的父组冲突 vs 改无关灯光成功**、**前台登记唤醒与原运行先结束后的后台求解落库通知**、同账号曾引用后进回收站与缺 `media_metadata` 权限拒绝、字段级已有通道保护、空补丁 `unchanged: true`、帧隔离与 `revert_run` 撤回

## 4. 前端语义摆姿映射、四阶段求解器与页面纯 CPU 任务执行器

- [ ] 4.1 新增 `frontend/src/creative-scene/pose/semantic.ts` 与 `semanticVectors.json`：按 `patterns: 人形关节语义与手势映射` 实现 25 根非指核心骨解剖语义角（手臂自然垂臂 0°、共轭 `add` 叠加与零增量恒等、足外翻 `R_z(s·roll)`、双眼共同视向例外、左右精确镜像、ROM 钳位与手腕 `±20°` 防捏起保护）、经 `fist_right@1` 校准的 6 种单侧确定性手势与无预设逐指覆盖，以及按镜像后目标骨过滤的 10 项部位表
- [ ] 4.2 修改 `frontend/src/creative-scene/pose/ik.ts`（`solveTwoBone` 新增可选 `poleDir` 显式目标平面 `normal = side × dir`，保持 `c.normal` 与交互路径不变）并新增 `frontend/src/creative-scene/pose/solvePose.ts`：基于 `posableOf` + `rig/pose.ts:pose()` 实现四阶段纯 CPU 求解（保留 `offsetHips`/VRM 约束与完整 `restQ` 护 A-pose、颈父链基准 `head_look_at` 含四退化边界、标准方向直肢回退与 `storedRotations` 反解、字段级 `hips` 补丁与空补丁输出）
- [ ] 4.3 修改 `frontend/src/creative-scene/host/{jobs.ts,launcher.ts,executor.ts,pageExecutor.ts}`：`pageJobKinds` 追加 `'solve_pose'`，`launcher.ts` 按 GPU 探测与 device-lost 状态独立放行纯 CPU `solve_pose`，装配 `solvePose` 执行与租约/失权中止语义
- [ ] 4.4 修改 `frontend/src/creative-canvas/editor/agentScene.ts`：`sceneWriteTools` 加入 `'pose_character'`，`collectEvidence` 同时兼容前台结果与后台终态 `task.result`（按终态 `written_revision`、`args.frame` 与 `applied_bones` 精准 L1 跳帧选骨定位并跳过 `unchanged: true` 无修订项）

## 5. 基础指令、内置 `scene-posing` Skill 与质量验收

- [ ] 5.1 更新 `backend/internal/creativeagent/instructions/base.md`「搭建场景」段（精简补齐选内置素体、缺性别先对话询问创作者、先查姿态库与 `scene-posing` / `pose_character` + `render_view` 自检强约束），补充覆盖所有新增模型可见文本的「摄影师」+「用户」双词定向测试并用启用 `pose_character` 工具 schema 后的完整请求跑绿 `compaction_regression_test`
- [ ] 5.2 新增内置技能包 `deploy/creative-skills/scene-posing.v1/{manifest.json,SKILL.md,references/joint-guide.md}`（含 25 骨速查、`abduct=90°` 奇异说明、6 种手势模板与 `Hand` IK 腕点 `offset_m` 偏移提示）并通过 `TestBuiltInSkillPackagesOnlyNameRegisteredTools`
- [ ] 5.3 新增前端单测 `frontend/scripts/creative-scene-agent-posing.test.ts`（覆盖首批关键验证：**垂臂加前抬左右各一侧**、`hand_on_hip@1` 加零、`fist_right@1` 校对与 `pinch` 指尖距离、`head_look_at` 四边界、**显式 `pole_hint` 肘/膝半空间侧别断言**、A/T 姿势跨角色四阶段求解、无 GPU 页面 `launcher.ts` 认领 `solve_pose` 及 `agentScene.ts` 前后台终态定位）与浏览器 E2E `frontend/scripts/creative-scene-agent-posing.e2e.mjs`（含未开 3D 编辑器、模型冷加载、真实女素体与导入 A 姿势角色求解并回看验证）
- [ ] 5.4 运行受影响前后端测试、静态检查（`golangci-lint`、`oxlint`、`tsc -b`、`make generate-check`），并实跑 Epic A7 真实模型对照样例（每例至少两次）交付 Owner 审片验收
