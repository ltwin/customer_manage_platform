---
risk:
  factors:
    - data-migration
    - concurrency
    - broad-impact
    - perf-sensitive
behavior: changed
reads:
  - creative/scene
  - creative/documents
decisionsPending: false
---
# 本次交付：统一模拟缓存底座与刚体核心（Epic `scene-simulation-system` 子项 S1a）

## Why

- 承接 Epic `scene-simulation-system` 批准基线 v1（`roadmap.md` S1a）。本批先用体积最轻、WebGPU 与 WebGL2 双端一致的**刚体定长轨道**打通整套 Blender 式多帧序列缓存底座、服务端权威物理输入指纹、现行 `creativestaging` 归档与 GC 闭环，以及单帧求值状态到时间线播放、批量导出、渲染指纹与动态对焦的全链路贯通。
- 单独交付即具备完整创作价值：摄影师可以在 3D 场景中为道具配置刚体与力场，一键模拟 20 个道具自然重力落位与稳定堆叠，在时间线上拖动/空格连续播放，任意调整灯光/相机/材质不触发重烘，并准确导出同机位不同模拟帧的高清分镜。
- 为后续子项消除全部基础架构风险：验证 `SIMC` v1 归档与 `creativestaging`（`retain` → `Consume`）/GC 一致性、锁定 Rapier3D 确定性构建选型与空心容器被动碰撞边界、解决旋转/非均匀缩放父组精确线性分解与同机位多帧导出/助手路径复挂载陷阱，使 S1b（AI `bake_simulation` 与转关键帧）及 S2–S6（粒子、布料、柔体、流体）可直接复用本底座。

## What Changes

- **场景模拟世界、力场与刚体配置（`creativescene` + `creativedocument` + OpenAPI）**：
  - 场景快照扩展 `scene.simulation`（并发单元 `simulation`）、按域拆分的 `scene.simulation_caches`（每域独立并发单元 `simulation_cache:<domain_key>`，附单调递增 `binding_gen`）、叶子物件 `kind = "force_field"`（`wind` / `turbulence` / `vortex` / `attract`）及基础体/模型实例的 `physics.rigid_body`（`active` / `passive`；`kinematic` 配置项可校验保存，动态推撞求解在 S1b 启用）。
  - 新增平台权威物理预设目录 `backend/internal/creativescene/simulation_presets.json`（含 `rigid_wood@1`、`rigid_glass@1`、`rigid_metal@1`、`rigid_rubber@1`、`rigid_ceramic@1`、`rigid_cardboard@1`），纳入 `make generate` 同步前端与 `make generate-check` 零漂移守卫；`channels.json` 新增 `force_field.strength` 关键帧通道并更新 `channels.go` 加载守卫与指针深拷贝。
  - 新增场景命令 `set_simulation`（含 `clear_cache_domains`）与 `commit_simulation_cache`，扩展 `add_objects` / `update_objects`、`restore_units`、整份 `AfterRestore`（传入当前快照以维持 `binding_gen` 单调递增）及 `CreativeSceneDocument` / `CreativeDocumentCommandResult` 派生只读字段。
- **`SIMC` v1 二进制验证、暂存归档与 GC 回收（迁移 `0088` + `creativesimcache` + `creativemedia` + `creativecontent` + `creativecanvas`）**：
  - 数据库增量迁移 `0088_creative_simulation_cache` 基于 `0087` 内容种类完整集合与 `0074` 上传/候选约束新增 `'simulation_cache'`。
  - 新增 `backend/internal/creativesimcache` 静态解析器，校验 48B 固定头（魔数 `"SIMC"`、版本号、标志、坐标空间、帧率/帧区间、CRC32）、升序轨道表 JSON（产出 `track_set_sha256`）、64 位精确载荷长度与全量有限浮点/单位四元数范数。
  - `creativemedia/verify.go` 显式嗅探 `"SIMC"` 魔数映射为 `application/vnd.cmp.simcache+binary` 并接入私有 `format()`（不进公开 `Formats()`）；`service.go` 仅允许 `target.kind = "staged"` 上传；`candidates.go` 禁止通用采纳；`creativecanvas` 节点直接内容参考与提示词参考统一改为正向白名单拦截 `simulation_cache`；`worker.go` 复用 `WriteMediaAndRetain` 生成暂存修订与候选行；`gc.go` 将 `'simulation_cache'` 加入 `unheldMediaRevision` 白名单。
  - `creativescene` 在 `commit_simulation_cache` 中完成全部校验（含 `track_set_sha256` 与 `solver_version`）后，**先调用 `env.retain(rev)` 再调用 `creativestaging.Consume`** 移交持有者，并在每次 `encodeScene` 与双路径恢复时全量收集 `simCacheRefs` 写入 `creative_document_content_refs`。
- **服务端权威物理输入指纹与单帧求值贯通**：
  - 新增 `sim_fingerprint.go`，按完整「求解器实际读取字段表」基于确认快照计算 `sim1:<sha256>`（含预设展开后的刚体物理参数、初始姿态、有效力场与边界关键帧、祖先分组链，并对自定义模型解析原始 GLB `blob_id` 使 `derive_model` 改面材质保持 `valid`；严格排除灯光、相机、材质槽、名称、锁定与顺序等纯外观字段）。
  - `EvaluateAtWithSim` 在剥离时间线前于原始修订上判定域有效性、夹紧 `effective_frame` 并产出只读 `simulation_frame_state`；无模拟存量场景省略该字段，确保渲染指纹逐字节零变化；`ExportFreshness.Check` 透传 `(ctx, tx)` 同步支持自定义模型几何身份解析。
  - `simulation_frame_state` 贯通前端 `shotSceneKey` 与服务端 `Fingerprint`；`effectiveRange(scene)` 缺省分支纳入启用模拟域 `frame_end`；共享 `ExportShot` 新增可选 `effective_focus_m` 记录动态模拟对焦距离。
- **浏览器端 Rapier3D 确定性求解、本地缓存与编辑器界面**：
  - 锁定并按需懒加载 `@dimforge/rapier3d-deterministic-compat@0.21.0`（单次 `init()`，仅当执行烘焙时加载），在文档空间（Y-up、米制）按 `object.ID` 升序执行确定性步进、力场施加（超阈值唤醒休眠刚体）、精确初态右极分解 $M_0 = T(t_0) R_0 L_0$、7 种基础体精确几何（含竖直 `plane@1` 与双半径 `cylinder@1`）+ `modelCache` 已烘入节点变换的模型空间碰撞体构建。
  - 实现 `SIMC` v1 编解码器、账号+会话隔离的内存帧窗 + 单持久化 IndexedDB 缓存 + 凭三参 `mediaTicket(id,'original','display')` 的 `≤4 MiB` 整包 GET / `>4 MiB` 单段 HTTP `Range` 按帧拉取。
  - `SceneObjects.tsx`、`ShotScene.tsx` 与 `host/framing.ts` 消费精确矩阵 $M_f = T(p_f) R(q_f) L_0$ 杜绝非均匀缩放父组剪切畸变；缓存驱动期在 `Viewport.tsx` 与 `Properties.tsx`/`NPanel.tsx` 锁定直接变换编辑，防止把世界位姿误写回父组局部字段；力场辅助图标仅绘制于 `ASIDE_LAYER`。
  - 重排 `host/exportShots.ts` 与 `host/render.ts` 执行序（先预取目标帧位姿再算 `cameraFraming` 与首次 `openShooter`/后续 `setScene`），并在共同入口覆盖手动导出与助手 `export_shots` 的回退校验。
  - 复用 `SceneEditor.tsx` 既有 RAF 播放循环与 Space 快捷键，补充模拟世界设置、刚体属性与预设、力场属性、时间线模拟缓存条与导出重烘引导/静态回退开关。
- **交付的 Epic 目标契约（通过 `lti epic bind --deliver` 映射，正文见父 Epic `contracts.md`）**：
  - `glossary: 场景模拟世界`、`glossary: 模拟缓存`、`glossary: 力场`
  - `patterns: 场景多物理模拟与缓存求值`、`architecture: 场景模拟与缓存底座`
  - `data: 场景模拟世界与刚体配置`、`data: 模拟序列缓存`
  - `api: 场景模拟配置与缓存命令`
- **明确不在 S1a（留给后续子项）**：
  - 运动学（Kinematic）刚体随关键帧推动动态刚体、误差约简式「烘焙为关键帧」、`bake_simulation` 客户端任务与内置/外部 AI 助手工具闭环（S1b）；
  - 通用 VFX 粒子与粒子资产库（S2–S3）；
  - WebGPU XPBD 穿刺、布料、柔体、流体、动态烟雾与双向联合烘焙组（S4–S6）。

## Acceptance Criteria

刚体求解、力场与碰撞：

- **AC-1 20 刚体堆叠、空心容器被动碰撞与力场唤醒**：
  - **WHEN** 在锁定桌面（`passive`）上方放置 20 个不同形状与尺寸的 `active` 刚体（基础体 + 导入道具 GLB，含竖直 `plane@1` 墙面与圆台/圆锥 `cylinder@1`），设置 `0…120` 帧并执行「模拟并缓存」，**THEN** 20 个道具受重力下落、碰撞弹跳并自然稳定堆叠，接触面与显示几何一致，无穿模塌陷或异常炸飞；同输入重复计算确定性一致。
  - **WHEN** 将导入的空心杯 GLB 设为 `passive` + `trimesh`（或 `"auto"`），在其上方落入多个 `active` 小球，**THEN** 小球落入杯内并受杯壁阻挡停留，不会被凸包封住杯口；若对 `active` 刚体显式指定 `trimesh`，服务端返回 400 `validation_failed`。
  - **WHEN** 刚体先静置落稳进入休眠，随后关键帧拉高 `wind` 力场 `force_field.strength`，**THEN** 风力能够唤醒并推动刚体；4 类力场辅助线仅见于视口 `ASIDE_LAYER`，不进入白模、线稿、材质光照导出图与阴影。

缓存归档、失效判定与 GC 全链路：

- **AC-2 服务端权威指纹与纯外观免疫**：
  - **WHEN** 刚体缓存为 `valid` 后，分别只修改刚体质量、移动其祖先 `group`、调整初始骨骼姿态或修改重力/力场参数，**THEN** 前端未提交编辑期即时由在途意图/草稿派生本地未确认标记，提交后服务端返回 `cache_state = "stale"`，时间线缓存条告警提示重烘。
  - **WHEN** 刚体缓存为 `valid` 后，仅修改灯光、天空/环境、相机、渲染设置、物件名称/锁定/顺序、材质槽参数，或对自定义模型执行仅改面级材质分配的 `derive_model`，**THEN** `sim_input_fingerprint` 保持不变，缓存维持 `valid`。
- **AC-3 首次绑定、连续重烘、整份/局部恢复与彻底删场 GC**：
  - **WHEN** 仅存在单一 `staged` 候选且无其他引用时首次提交 `commit_simulation_cache`，**THEN** 同事务 `retain` → `Consume` 原子成功绑定（若后续校验失败整笔回滚不丢失候选）。
  - **WHEN** 对同一场景依次执行「烘焙 v1 → 修改重力重烘 v2 → `clear_cache_domains` 清空绑定 → 恢复到 v1 对应历史修订」，**THEN** v1 的 `cache_revision_id` 仍可读且自动匹配指纹恢复 `valid`，无需重算；撤销/重做通过 `restore_units` 完成，不重放一次性 `upload_id`。
  - **WHEN** 随后将该场景移入回收站并彻底删除，按真实 GC 生命周期运行回收（第一轮标记无引用 blob，满 24 小时宽限到期后第二轮删除 blob），**THEN** v1 与 v2 的 `simulation_cache` 修订与对象存储 blob 被自动回收并扣减账号用量；未消费过期暂存候选同样被回收。

并发隔离与防迟到覆盖：

- **AC-4 独立缓存单元、双路径 409 冲突分流与整份恢复防倒灌**：
  - **WHEN** 摄影师在烘焙上传刚体缓存期间同时修改相机与灯光，**THEN** `commit_simulation_cache` 仅触碰 `simulation_cache:rigid_body` 单元，与相机/灯光修改零冲突且双双成功。
  - **WHEN** 烘焙过程中另一端执行 `clear_cache_domains`（先推进 `unit_rev` 触发 409 `creative_document_conflict`）、或修改物理参数（触发 409 `creative_state_conflict` + 域明细）、或将整份文档恢复到首次烘焙之前（保留空绑定并推进 `binding_gen`），**THEN** 迟到的 `commit_simulation_cache` 均被拒绝且绝不覆盖当前绑定；前端 `sync.ts` 仅拒绝该笔烘焙提交并刷新最新绑定，**绝不误触发回收站阻塞**，同队列的相机/灯光修改照常保存。

坐标空间与跨设备冷启动回放：

- **AC-5 剪切父组零畸变、缓存期编辑锁与清空本地缓存冷启动**：
  - **WHEN** 将 `active` 刚体置于非均匀缩放 `[2, 1, 1]` 父 `group` 下并绕 Z 旋转 45° 执行模拟缓存，在首帧与旋转帧检视并暂停尝试拖拽，**THEN** 经极分解重建的 $M_f = T(p_f) R(q_f) L_0$ 使显示网格与碰撞接触面严格重合、无剪切畸变，且缓存驱动期锁定直接拖拽与变换数值编辑（提供一键跳回起始帧编辑初态），杜绝将世界位姿误写回父组局部字段。
  - **WHEN** 清空浏览器 IndexedDB 本地缓存并刷新页面（或在另一标签页 / WebGL2 兼容设备上打开同一场景），并用显式 `> 4 MiB` `SIMC` 包覆盖 Range 分流，**THEN** 不加载/不运行 Rapier3D 求解器即可凭三参 `mediaTicket` 完成整包 GET / 单段 HTTP `Range`（`206`/`Content-Range`）随机读帧与流畅回放导出，画面与烘焙端一致。

时间线、多帧导出、过时判定与动态对焦：

- **AC-6 默认区间、同机位多帧导出与手动/助手全路径动态对焦**：
  - **WHEN** 场景无关键帧、仅启用 `0…120` 帧刚体模拟且未设 `timeline.range`，**THEN** 时间线默认播放区间覆盖到第 120 帧（显式设置 `timeline.range` 时仍优先显式区间），复用既有播放循环空格连续播放全程。
  - **WHEN** 同一台开启景深且 `focus_object_id` 指向下落 `active` 刚体的摄像机，在第 20 帧（含首张目标即动态对焦）与第 80 帧各建一个分镜，经**手动导出**与**助手 `export_shots`** 两条路径批量导出（以及 `render_view(frame)` 单帧查验），**THEN** 位姿先于 `cameraFraming` 与首次 `openShooter` 预取，`shotSceneKey` 准确换挂载，两帧画面不同且各自的景深焦平面与画布记录 `based_on.lens.focus_m` 与对应帧实际落位一致；将第 20 帧分镜书签挪至第 60 帧后，画布对应导出图准确标「场景已更新」。
  - **WHEN** 存在 `stale` 或 `missing` 模拟域时触发手动导出或助手 `export_shots`，**THEN** 共享入口默认阻断并引导重烘，仅在显式授权静态回退时放行；存量无模拟场景三 pass（`clay`/`line`/`lit`）读取、渲染与黄金渲染指纹逐字节零变化。

安全与容量边界：

- **AC-7 隔离、容器全量校验与容量边界**：
  - **WHEN** 跨账号访问/上传/消费 `simulation_cache`，或向通用画布 `fill_from_upload`、画布节点直接参考、提示词参考、资产库 `AdoptCandidate` 提交 `simulation_cache`，**THEN** 一律拒绝。
  - **WHEN** 上传魔数错误、Header CRC32 不符、截断末帧、全零/非法四元数、超 `128 MiB` 的畸形 `SIMC`，或提交轨道集合与当前场景不匹配的跨场景合法 `SIMC`，**THEN** worker 或 `commit_simulation_cache` 明确拒绝且不产生可用绑定；（通过构造测试）当前绑定缓存总字节超 `256 MiB` 时返回 413 `creative_size_limit`，配额不足提示同步说明历史修订持有的旧缓存占用。

**只能由 owner 实机判断**：20 刚体堆叠落位的物理自然度、时间线缓存条与缓存期编辑锁提示的交互直觉、以及动态对焦导出图的景深观感，在验收时实机试用与看图确认。

## Impact

- **数据库迁移**：新增 `backend/internal/platform/store/migrations/0088_creative_simulation_cache.{up,down}.sql`。
- **后端**：
  - 新增 `backend/internal/creativesimcache/`（`SIMC` v1 全量静态校验器与单元测试）。
  - 扩展 `backend/internal/creativecontent/`（`SimulationCacheKind`、`Payload.SimulationCache`、`hasObjects`/`mediaPublishable`/`restrictedKinds`/`validate`）。
  - 扩展 `backend/internal/creativemedia/`（`verify.go`、`service.go`、`candidates.go`、`worker.go`、`gc.go`）。
  - 扩展 `backend/internal/creativecanvas/`（`graph_commands.go` 与 `prompt.go` 正向参考种类白名单；`scene_exports.go` 与 `node_snapshot.go` 为 `ExportFreshness.Check` 透传 `(ctx, tx)`）。
  - 扩展 `backend/internal/creativedocument/`（`registry.go` 与 `command.go` 扩展 `RestoreHook.AfterRestore` 传入 `cur`）。
  - 扩展 `backend/internal/platform/httpapi/creative_documents.go`（映射 `SimCacheConflictError`）。
  - 扩展 `backend/internal/creativescene/`（`simulation_presets.json`、`sim_presets.go`、`sim_fingerprint.go`、`ops_simulation.go`、`model.go`、`type.go`、`ops.go`、`channels.json`、`channels.go`、`evaluate.go`、`fingerprint.go`、`exports.go`、`lens.go`、`restore.go`、`view.go`）。
- **OpenAPI 与生成物**：扩展 `api/openapi.yaml`、`Makefile`，运行 `make generate` 同步 `api.gen.go`、`tool_schemas.gen.go`、`schema.d.ts`、`channels.gen.json` 与 `simulation_presets.gen.json`。
- **前端**：
  - `frontend/package.json` / `package-lock.json` 新增 `@dimforge/rapier3d-deterministic-compat@0.21.0`。
  - `frontend/src/creative-canvas/editor/media.ts` 扩展 `Generated` 与 `uploadAs` 支持 `simulation_cache`。
  - 新增 `frontend/src/creative-scene/simulation/`（`simc.ts`、`cacheStore.ts`、`linearDecomp.ts`、`collider.ts`、`forceFields.ts`、`rigidWorld.ts`、`presets.ts`、`manager.ts`）。
  - 扩展 `frontend/src/creative-scene/` 既有模块：`api.ts`、`state/{sceneStore,sync,apply,intents,undo}.ts`、`timeline/{channels,evaluate,dopeSheet,TimelinePanel}.ts(x)`、`objects/{SceneObjects,ForceFieldGizmo}.tsx`、`Viewport.tsx`、`host/{framing,ShotScene,exportShots,render,pageExecutor}.ts(x)`、`panels/{Properties,ExportDialog,Outliner,SimulationPanel}.tsx`、`SceneEditor.tsx` 与 `scene.css`。
- **Living Specs**：
  - `creative/scene`：新增「场景物理模拟与多帧序列缓存」（不修改其他活动 Epic 可能触及的既有章节）。

## Risk Notes

- **数据迁移（`data-migration`）**：迁移 `0088` 以 0087 内容种类完整集合与 0074 上传/候选约束为基准新增 `'simulation_cache'`；上线顺序须先执行迁移并部署支持 `'simulation_cache'` 的 `creative-worker`（含 `gc.go`），再发布后端 API 与前端；存在新种类数据行后禁止 down 回滚。
- **并发与迟到提交（`concurrency`）**：按域拆分的 `simulation_cache:<domain_key>` 单元叠加单调 `binding_gen`（覆盖整份恢复与局部恢复）及前端双 409 冲突精准分流，确保烘焙不与相机/灯光编辑互踩、不误触发回收站阻塞，且迟到提交绝不覆盖当前或已清空绑定。
- **性能与打包（`perf-sensitive`）**：`@dimforge/rapier3d-deterministic-compat@0.21.0` 须通过动态 `import()` 拆成独立异步 chunk 并于首任务在 Node 测试与 Vite 生产构建双端实测验证，保证无模拟场景与纯回放场景零加载；`SIMC` 解码维护有界内存帧窗、单持久化 IndexedDB 与单段 Range 分流。
- **U1/U2 未决项落定**：U1 沿用批准基线 v1 初值（单包 `128 MiB`、单场景当前绑定 `256 MiB`、单域跨度 `600` 帧），将压力样例与协议防线分开；U2 锁定 `@dimforge/rapier3d-deterministic-compat@0.21.0` 并在 S1a 首任务实测确认；按父 Epic 的 ADR-009 修订稿复核绑定。
