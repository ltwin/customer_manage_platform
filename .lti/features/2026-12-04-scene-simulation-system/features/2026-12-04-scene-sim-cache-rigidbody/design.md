# Change 详细设计：统一模拟缓存底座与刚体核心（S1a）

## 继承的设计

- 继承 Epic `scene-simulation-system` 批准基线 v1（`lti epic bind` 已绑定全部 9 节设计条目与 8 项 S1a 交付契约）。对应 ADR-009 的下列修订待父项确认后复核绑定。
- 本次承担 Epic `roadmap.md` 的 S1a 范围：
  - 共享不变量 **SIM-I1 ～ SIM-I5**、**SIM-I9**（账号隔离与配额）、**SIM-I10**（单帧状态贯穿 `shotSceneKey` / `Fingerprint` / 对焦）、**SIM-I11**（`effectiveRange` 覆盖模拟范围）、**SIM-I12**（`stale` 透明可见）；
  - 交付契约（正文见父 Epic `contracts.md`，本子项不复制）：
    - `glossary: 场景模拟世界`、`glossary: 模拟缓存`、`glossary: 力场`
    - `patterns: 场景多物理模拟与缓存求值`、`architecture: 场景模拟与缓存底座`
    - `data: 场景模拟世界与刚体配置`、`data: 模拟序列缓存`
    - `api: 场景模拟配置与缓存命令`
- 本次跨已有后端领域（`creativedocument`、`creativescene`、`creativemedia`、`creativecontent`、`creativecanvas`）与一个新建纯二进制校验包（`creativesimcache`，仿 `creativeglb`），及前端 `creative-scene` 与 `creative-canvas/editor/media.ts` 复用入口，均严格遵守项目既有单向依赖方向与 ADR-001 / ADR-003 硬规则。

## 领域模型与业务规则

### 1. 后端场景快照增量（`backend/internal/creativescene`）

沿用现有 `Scene` / `Object` 聚合（`creativescene/model.go`），仅增加向后兼容的可选字段；无模拟配置的存量快照持久化 JSON 省略新增字段，解码时按默认规则补全且渲染指纹逐字节不变：

```go
// model.go 增量
const (
    KindForceField = "force_field"

    unitSimulation     = "simulation"
    simCacheUnitPrefix = "simulation_cache:"

    simSolverVersionRigidV1 = "rigid-v1"

    // 256 个刚体与 16 个力场为回归样本，不是数量校验常量。
    // 轨道按当前文档刚体集合、容器范围与合法文件长度校验。
    maxSimCacheDomains    = 32
    maxSimFrameSpan       = 600
    maxSimPackageBytes    = 128 << 20 // 128 MiB (U1 初值，防线预算)
    maxSceneSimCacheBytes = 256 << 20 // 256 MiB (U1 初值，跨多域聚合防线)
)

// Scene 新增字段
Simulation       *Simulation                       `json:"simulation,omitempty"`
SimulationCaches map[string]SimulationCacheBinding `json:"simulation_caches,omitempty"`

// Object 新增字段
Physics    *ObjectPhysics    `json:"physics,omitempty"`     // 仅 primitive / model_instance
ForceField *ForceFieldConfig `json:"force_field,omitempty"` // 仅 kind == "force_field"
```

关键值对象与约束（详细字段表与取值范围对齐父 Epic `data: ADD 场景模拟世界与刚体配置`）：
- **`Simulation`**：`Gravity [3]float64`（默认 `[0, -9.81, 0]`）、`DefaultFrameStart int`（`0`）、`DefaultFrameEnd int`（`120`）、`RigidBody RigidBodyWorld`（`Enabled bool`、`FrameStart int`、`FrameEnd int`、`Substeps int`、`SolverIterations int`、`Seed int`、`GroundCollider bool`、`GroundHeightM float64`）。
- **`SimulationCacheBinding`**（归独立并发单元 `simulation_cache:<domain_key>`）：
  - `BindingGen int`（单调递增 `≥ 1`；清除绑定或整份恢复回早于首次烘焙的修订时，均保留空绑定占位项、递增 `BindingGen` 并将 `CacheRevisionID` / `InputFingerprint` / `BakeGroupID` / `SolverVersion` / `FrameStart` / `FrameEnd` / `BakedAt` / `CompactStats` 置 `nil`、`ByteSize` 置 `0`）；
  - `CacheRevisionID *string`、`InputFingerprint *string`、`BakeGroupID *string`、`SolverVersion *string`、`FrameStart *int`、`FrameEnd *int`、`ByteSize int64`、`BakedAt *string`、`CompactStats *CompactSimStats`（序列化限制 `≤ 512 B`）。
- **`ObjectPhysics`**：`RigidBody *RigidBodyConfig`（为 S5 `Cloth`/`Softbody` 预留同一结构体容器；互斥校验：三者至多存在其一）。
  - S1a 接受并校验 `body_type ∈ {"active","passive","kinematic"}`；`active` 显式传 `collider_shape = "trimesh"` 返回 400 `validation_failed`；`fluid_domain_object_id` 在 S1a 仅接受 `null`（传非空返回 400）。
- **`ForceFieldConfig`**：`Type`（`wind` / `turbulence` / `vortex` / `attract`）、`Strength`（可打关键帧，注册到 `channels.json`）、`Noise`、`TurbulenceScaleM`、`Falloff`、`RadiusM`、`AffectDomains`、`Seed`。`force_field` 不可作为父对象，不可挂 `primitive`/`model`/`material_slots`/`physics`。
- **只读求值状态 `SimFrameState`**（不持久化，仅存在于 `EvaluateAt` / `EvaluateAtWithSim` 返回的瞬时 `Scene` 副本中）：
  ```go
  type SimDomainFrameState struct {
      DomainKey       string  `json:"domain_key"`
      CacheRevisionID *string `json:"cache_revision_id,omitempty"`
      EffectiveFrame  int     `json:"effective_frame"`
      FallbackMode    string  `json:"fallback_mode"` // "cache" | "rest" | "hold_end" | "static_fallback"
  }
  ```
  当场景无任何启用的模拟域（例如无参与刚体物件或 `simulation.rigid_body.enabled == false`）时，`Scene.SimFrameState` 为 `nil`，不进入序列化或 `Fingerprint`，确保存量场景渲染指纹零漂移。
- **读取视图两处同名字段的显式区分**（避免类型混淆或相互覆盖）：
  - 快照内部 `doc.scene.simulation_caches`：`Record<domainKey, SimulationCacheBinding>`（按域键索引当前绑定指针，持久化于快照）；
  - 文档外层 `doc.simulation_caches`（OpenAPI `CreativeSceneDocument.simulation_caches`）：`Record<cacheRevisionID, CreativeSceneSimCacheSummary>`（按内容修订 ID 索引 `SIMC` manifest 摘要，平行于 `doc.models` / `doc.images`，仅由服务端读取视图派生）。

### 2. `SIMC` v1 二进制容器布局（`backend/internal/creativesimcache` 与 `frontend/.../simulation/simc.ts` 共用）

S1a 冻结 48 字节小端固定头与刚体定长轨道（严格对齐父 Epic `data: ADD 模拟序列缓存`）：

| 字节偏移 | 长度 | 类型（LE） | 字段 | 约束 / 说明 |
|---:|---:|---|---|---|
| `0..3` | 4 | `[4]byte` | `magic` | 固定 ASCII `"SIMC"`（`0x53 0x49 0x4D 0x43`） |
| `4..5` | 2 | `uint16` | `version` | 固定 `1` |
| `6..7` | 2 | `uint16` | `flags` | S1a 刚体固定 `0`（预留压缩标志位） |
| `8` | 1 | `uint8` | `domain_kind` | S1a 仅接受 `1`（`rigid_body`） |
| `9` | 1 | `uint8` | `coordinate_space` | `1 = doc_world`（刚体必选），`2 = object_local` |
| `10..11` | 2 | `uint16` | `fps` | `1…120` |
| `12..15` | 4 | `uint32` | `frame_start` | `0…100000` |
| `16..19` | 4 | `uint32` | `frame_count` | `2…601`（满足 `frame_end = frame_start + frame_count - 1 ≤ 100000`） |
| `20..23` | 4 | `uint32` | `track_table_offset` | 固定 `48` |
| `24..27` | 4 | `uint32` | `track_table_length` | `2…262144`（UTF-8 JSON 字节数） |
| `28..31` | 4 | `uint32` | `payload_offset` | `align4(48 + track_table_length)`，补齐字节（0–3B）须为 `0x00` |
| `32..35` | 4 | `uint32` | `frame_stride_bytes` | 刚体必为 `track_count × 28`（非 0 定长轨道） |
| `36..43` | 8 | `[8]byte` | `reserved` | 必须全 `0x00` |
| `44..47` | 4 | `uint32` | `header_crc32` | IEEE CRC32(`bytes[0..44)` 拼接 `track_table` 字节) |

- **轨道表 JSON**（`[48 .. 48 + track_table_length)`）：
  `{"tracks":[{"object_id":"sobj_…","shape_fingerprint":"…"}]}`；`tracks` 非空，长度与头部记录和经过校验的轨道表一致、`object_id` 唯一且合法且要求按 `object_id` 升序排列。
- **刚体载荷与精确全量校验**（`[payload_offset .. payload_offset + frame_count × frame_stride_bytes)`）：
  - 用无溢出 64 位整数计算精确期望文件长度 `uint64(payload_offset) + uint64(frame_count) × uint64(frame_stride_bytes)`，必须与实际文件大小严格相等且 `≤ 128 MiB`（S1a 压力样例 `601 × 256 × 28 = 4,308,608` B，该例加轨道表 `< 4.6 MiB`）；
  - 第 `k` 帧第 `i` 个轨道位于 `payload_offset + k × frame_stride_bytes + i × 28`，依次为小端 `float32[3]`（文档世界位置 `px, py, pz`）+ `float32[4]`（单位四元数 `qx, qy, qz, qw`）；
  - `creativesimcache.Verify` 对全部帧、全部轨道做流式全量检查：7 个 `float32` 均须为有限数（拒绝 `NaN`/`Inf`），且四元数范数须满足 `|sqrt(qx²+qy²+qz²+qw²) - 1| ≤ 1e-2`（显式拒绝全零四元数与严重退化四元数）；整包完整性由既有 `stageBody` 流式 SHA-256 保障。
- **内容修订载荷（`creativecontent.Payload.SimulationCache`）**：`creative-worker` 静态校验通过后写入 `{"sim_cache": {...}}`，除 Epic 契约字段外同步记录由 worker 从已校验轨道表算出的可信 **`track_set_sha256`**（对升序 `object_id` 列表做 SHA-256 hex），供 `commit_simulation_cache` 核验轨道集合与当前场景一致，杜绝跨场景错包绑定。`sha256` 为 `stageBody` 64 位小写 hex（去掉 `sha256-` 前缀），同时保留 `creative_blobs.sha256` 既有格式。

### 3. 前端编辑器本地瞬态状态（不写入场景快照）

在 `frontend/src/creative-scene/state/sceneStore.ts`（与 `simulation/manager.ts` 桥接）维护不进快照的瞬态状态：
- **本地域脏标（派生而非单布尔清除）**：由 `SyncController` 的未确认队列（含物理相关操作且尚未确认的 intent）与编辑器当前本地预览草稿（`preview` 涉及刚体/力场/其祖先分组变换）联合**实时派生** `simLocalDirty: ReadonlySet<string>`；绝不由前一笔回执一刀切清掉后一笔仍在途的修改。
- `simRun: Record<string, { phase: 'loading' | 'simulating' | 'packing' | 'uploading' | 'committing'; currentFrame: number; totalFrames: number; abort: AbortController }>`：与缓存数据有效性（`valid` / `stale` / `missing`）正交；取消或失败不影响已绑定旧缓存继续播放。
- `simPreviewFramePoses: { guard: { sessionEpoch: number; revision: string; cacheRevisionID: string; frame: number }; poses: ReadonlyMap<string, RigidBodyWorldPose> } | null`：当前时间线帧解码出的刚体文档世界位姿（含固定剩余线性矩阵 `L0`）；任何异步解码或 Range 拉取回调在写入状态前必须核对 `(sessionEpoch, currentRevision, currentCacheRevisionID, currentFrame)`，防止快速拖帧或清绑定后迟到结果闪回上屏。

## 模块职责与协作

### 后端职责划分

| 包 | 职责（S1a 增量） | 明确不负责 |
|---|---|---|
| `backend/internal/creativesimcache`（新建） | 纯 Go 静态解析并全量校验 `SIMC` v1 头、CRC32、升序轨道表 JSON、精确 64 位长度边界、有限浮点与单位四元数范数，产出 `Manifest`（含 `TrackSetSHA256`） | 不做网络、存储或数据库 I/O；不运行物理引擎 |
| `backend/internal/creativecontent` | 新增 `SimulationCacheKind = "simulation_cache"`、扩展 `Payload.SimulationCache`、`hasObjects`、`mediaPublishable`、`restrictedKinds`、`validate` | 不解析 `SIMC` 二进制 |
| `backend/internal/creativemedia` | `verify.go` 在 `detectStoredMime` 识别 `"SIMC"` 魔数映射 `application/vnd.cmp.simcache+binary`、将 `simulationCacheFormats()` 接入私有 `format()`（不进公开 `Formats()`）、`MaxBytes("simulation_cache")`、`Verify()` 在 AV 探测前分流调用 `creativesimcache.Verify`；`service.go` 仅允许 `target.kind = "staged"`；`candidates.go` 禁止 `AdoptCandidate`；`worker.go` 写入 `Payload.SimulationCache` 走既有 `WriteMediaAndRetain` + `creative_upload_candidates`；`gc.go` 将 `'simulation_cache'` 加入 `unheldMediaRevision` | 不理解场景指纹或 `binding_gen`；不暴露到通用文件选择器 |
| `backend/internal/creativecanvas` | `graph_commands.go`（节点直接内容参考）与 `prompt.go`（提示词参考）改用共用**正向参考种类白名单**（`image`/`video`/`audio`/`text`/`character`），彻底拦截 `simulation_cache` 被画布参考误持有导致删场后 GC 失效；`scene_exports.go` / `node_snapshot.go` 为 `ExportFreshness.Check` 透传 `(ctx, tx)` 以解析刚体自定义模型的原始 GLB `blob_id` | 不改变 `IsMediaKind` 既有语义；不解析场景快照 |
| `backend/internal/creativedocument` | `registry.go` 与 `command.go` 将 `RestoreHook.AfterRestore` 扩展传入当前修订 `cur Current`，使整份恢复能够对新旧域键取并集并单调推进 `binding_gen` | 不理解场景模拟域语义 |
| `backend/internal/creativescene` | 权威预设目录 `simulation_presets.json`；`set_simulation`（含 `clear_cache_domains`）与 `commit_simulation_cache`（先校验 → `env.retain(rev)` → `creativestaging.Consume`）；`sim_fingerprint.go` 权威物理指纹（含完整求解器读字段表 + 批量解析自定义模型 GLB `blob_id`）；`channels.go` 扩展 `forceField` 通道守卫与指针深拷贝；`view.go` / `restore.go` / `type.go` 完整覆盖 `physics`/`force_field`/`simulation`/`simulation_caches` 与整份/局部恢复单调代次；`EvaluateAtWithSim` 产出 `SimFrameState` 接入 `Fingerprint` 与 `Freshness.Check`；`exports.go` / `lens.go` 校验并采用 `effective_focus_m` | 不执行物理计算；不直接读写对象存储 |

### 前端职责划分

| 模块 | 职责（S1a 增量） | 明确不负责 |
|---|---|---|
| `frontend/src/creative-scene/simulation/`（新建，零 `panels/` 依赖） | `simc.ts`（`SIMC` v1 编解码）；`cacheStore.ts`（账号+会话隔离的 Memory 帧窗 + 单持久化 IndexedDB + 凭 `mediaTicket(id,'original','display')` 的 `≤4 MiB` 整包 GET / `>4 MiB` 单段 Range 拉取 + `206`/`Content-Range` 校验）；`linearDecomp.ts`（初态世界矩阵 $M_0 = T(t_0) R_0 L_0$ 极分解，保持零剪切误差）；`collider.ts`（7 种基础体精确几何与质心对齐、`plane@1` 竖直墙面、`cylinder@1` 上下双半径锥台退化、消费 `modelCache` 已烘入节点变换的 `stillMeshes`/起始姿态几何并合并重基索引）；`forceFields.ts`（4 类力场确定性外力与超阈值唤醒休眠体）；`rigidWorld.ts`（懒加载 `@dimforge/rapier3d-deterministic-compat@0.21.0`、按 `object.ID` 升序建体/施力/写轨、诊断统计）；`presets.ts`（读 `simulation_presets.gen.json`）；`manager.ts`（基于**同一已确认修订**的烘焙编排、上传、取消与帧预取） | 不依赖编辑器 React 面板；不操作场景 outbox 撤销栈 |
| `frontend/src/creative-scene/state/` | `apply.ts`（`contentKeys` 补齐 `physics`/`force_field`，支持 `simulation`/`simulation_caches` 乐观应用）；`intents.ts`（`simulation` 与 `simulation_cache:<domain_key>` 单元映射，首次新建正确传 `expected[unit]: null`）；`sync.ts`（合并回执 `simulation_status`、缓存在途/变更后自动 `read()`、按未确认 intent+draft 派生 `simLocalDirty`、分流 `creative_state_conflict(sim_cache)` 与 `simulation_cache:*` 的 `creative_document_conflict` 绝不误触发 `blockForTrash()`、防多标签页旧 revision 倒灌）；`undo.ts`（对缓存绑定/清除的撤销与重做统一走 `restore_units`，绝不重放已消费的 `upload_id`）；`sceneStore.ts`（正交 `simRun` 与带守卫的 `simPreviewFramePoses`） | 不在前端手写第二套 SHA-256 物理指纹 |
| `frontend/src/creative-scene/timeline/` | `channels.ts` 注册 `force_field.strength`；`evaluate.ts` 扩展 `evaluateAt(scene, frame, simStatus?)` 同修订计算 `simulation_frame_state`；`dopeSheet.ts` 缺省区间合入启用刚体域 `frame_end`（保持显式 `timeline.range` 优先）；`TimelinePanel.tsx` 渲染模拟缓存条（不截获现有关键帧拖拽与确认手势，直接复用 `SceneEditor` 既有 RAF 播放循环与 Space 快捷键） | 不自建第二套播放循环；不直接调 Rapier |
| `frontend/src/creative-scene/objects/` & `host/` | `SceneObjects.tsx` 与 `ShotScene.tsx` 消费 `simulatedPoses` 以精确 4×4 矩阵 $M_f = T(p_f) R(q_f) L_0$ 顶层渲染模拟中刚体并画 `ForceFieldGizmo`（仅 `ASIDE_LAYER`）；`Viewport.tsx` 在刚体处于缓存驱动期锁定其 Gizmo/模态 `G/R/S` 拖拽（防把世界坐标误写进父组局部字段）；`framing.ts` 同步采用 $M_f$；`exportShots.ts` 与 `render.ts` 重排为「固定文档修订 → 预取目标帧位姿 → 再算 `cameraFraming` 与首次 `openShooter`/后续 `setScene` → 回传 `effectiveFocusM`」，并在共同入口执行回退授权检查（覆盖手动导出、助手 `export_shots` 与 `render_view`） | 不在渲染阶段隐式触发物理烘焙；不引入不存在的刚体子物件/负缩放/祖先显隐继承分支 |
| `frontend/src/creative-scene/panels/` | `SimulationPanel.tsx`、`Properties.tsx`（含缓存驱动期变换栏锁与一键跳回初态提示，同步覆盖 `NPanel.tsx` 复用入口）、`Outliner.tsx`、`ExportDialog.tsx`、`SceneEditor.tsx` 串联 | — |

### 端到端主流程

```mermaid
sequenceDiagram
  participant UI as 编辑器 (SceneEditor / Timeline)
  participant Sync as SyncController (base 确认修订)
  participant Sim as simulation/manager + rigidWorld
  participant Cache as cacheStore (IDB + Range)
  participant Media as creativemedia + worker
  participant Scene as creativescene (Document Lock)

  UI->>Sync: set_simulation / update_objects(physics.rigid_body)
  Sync->>Scene: POST /commands (expected 含新建 unit: null)
  Scene-->>Sync: revision + simulation_status (current_input_fingerprint, binding_gen)
  UI->>Sim: 点击「模拟并缓存」(锁定同一已确认 revision + fp + gen + 几何)
  Sim->>Sim: 动态 import Rapier3D deterministic WASM + 按 ID 升序步进 [frame_start..frame_end]
  Sim->>Sim: 打包 SIMC v1 (48B 头 + 升序轨道表 + 28B×N×F) + compact_stats
  Sim->>Media: uploadGenerated(kind="simulation_cache", target="staged")
  Media->>Media: worker 嗅探 "SIMC" → creativesimcache.Verify(全量浮点/四元数/track_set_sha256) → WriteMediaAndRetain + candidate
  Media-->>Sim: upload state=ready
  Sim->>Sync: 入队 commit_simulation_cache(upload_id, expected_fp, expected_gen)
  Sync->>Scene: POST /commands (expected["simulation_cache:rigid_body"] = curUnitRev | null)
  Scene->>Scene: Lock candidate → 核对 manifest/track_set/fp/gen/容量 → env.retain(rev) → Consume → 写绑定 + encodeScene refs
  Scene-->>Sync: revision + simulation_status(valid) → Sync 触发 read() 同步权威绑定与 manifest
  Sim->>Cache: 写入本机 IndexedDB (accountID:cacheRevisionID) 供回放
```

## 关键机制

### 1. 服务端权威物理输入指纹与「求解器实际读取字段」对照表（`backend/internal/creativescene/sim_fingerprint.go`）

`sim_fingerprint.go` 与 `rigidWorld.ts` 严格按同一张**求解器实际读取字段表**驱动，且所有参与物件、力场与轨道在两处均按 **`object.ID` 升序** 遍历（确保快照 `order` 改变绝不影响求解结果与指纹）：

| 维度 | 纳入指纹的规范化字段 | 求解器对应消费 |
|---|---|---|
| 域与求解器全局 | `version: "sim1"`、`domain_key: "rigid_body"`、`solver_version: "rigid-v1"`、`fps`（`scene.Timeline.FPS`）、`gravity`、`rigid_body.{frame_start, frame_end, substeps, solver_iterations, seed, ground_collider, ground_height_m}` | 世界重力、子步 `dt = 1/(fps*substeps)`、迭代次数、PRNG 种子、内置地面盒 |
| 参与刚体（按 `object.ID` 升序） | 满足 `o.Physics != nil && o.Physics.RigidBody != nil` 的物件：先用 `frame_start` 处的求值 `visible` 判定参与资格（**规则统一：`visible == false` 的刚体不参与求解也不出轨；所有刚体均记录其 `frame_start` 处 `visible` 以确保显隐切换必然触发 `stale`**）。参与刚体纳入：`id`、`parent_id`、`kind`、`frame_start` 求值 `transform.{position, rotation, scale}`；**预设展开后的全部有效物理值**（`body_type`、`mass_kg`、`density_kg_m3`、`friction`、`restitution`、`linear_damping`、`angular_damping`、`initial_linear_velocity`、`initial_angular_velocity`、`collider_shape`、`collider_margin_m`、`start_asleep`、`can_sleep`、`collision_group`、`collision_mask`）；若为蒙皮模型则纳入 `frame_start` 求值后的完整 `pose`（按骨骼键排序） | 创建 Rapier RigidBody + Collider（仅 `active` 进 `SIMC` 轨道表，`passive`/`kinematic` 作碰撞体；起始位姿与碰撞几何均取自 `frame_start` 确认态） |
| 几何身份 | `primitive`：`{builtin, params}`；`model_instance`：内置模型用 `"builtin:" + builtin`，自定义模型通过 `ResolveModelGeomIdentities(ctx, tx, ...)` 批量解析 `creative_content_objects(role='original')` 的可信 **`blob_id`**（纯内存测试 `tx == nil` 时回退 `content_revision_id`）。由此 `derive_model` 仅修改面级材质分配、复用同一 GLB blob 时，指纹保持不变、刚体缓存维持 `valid`！ | `primitiveGeometry` / `modelCache`（已烘入节点矩阵的模型空间顶点） |
| 有效力场（按 `object.ID` 升序） | `kind == "force_field"` 且 `affect_domains` 含 `"rigid_body"`：纳入 `id`、`parent_id`、`transform`、`visible`、`ForceFieldConfig` 全部字段（`type`、`strength`、`noise`、`turbulence_scale_m`、`falloff`、`radius_m`、`affect_domains`、`seed`）以及 `[frame_start, frame_end]` 边界切片关键帧（`transform.{position, rotation, scale}`、`visible`、`force_field.strength`） | 子步内仅对当前帧 `visible == true` 的力场采样世界位姿与 `strength` 施加外力 |
| 祖先分组闭合（按 `object.ID` 升序去重） | 沿参与刚体与有效力场的 `parent_id` 上溯全部祖先 `group`（防环截断）：对刚体祖先纳入 `frame_start` 处求值世界/局部变换；对力场祖先纳入 `id`、`parent_id`、`transform` 及 `[frame_start, frame_end]` 边界切片 `transform.*` 关键帧 | `worldOf(evalScene)` 计算刚体初态世界矩阵 $M_0$ 与力场每帧世界位姿 |
| 严格排除（纯外观免疫） | `name`、`locked`、`order`、`material_slots`、`faces`、模型面级派生修订号（复用同一 GLB `blob_id`）、`environment`、`render`、所有 `camera`/`light`/`volume` 及未参与物理且非祖先的普通物件 | 不进入物理世界 |

- **关键帧边界切片规则**：对力场及其祖先分组的动画通道，截取 `[frame_start, frame_end]` 内的全部关键帧 + 左侧最近 1 键（若存在 `frame < frame_start`）+ 右侧最近 1 键（若存在 `frame > frame_end`）；对刚体自身及其祖先仅需取 `frame_start` 求值态（因为 S1a 刚体仅在 `frame_start` 采样初态位姿与姿态；S1b 启用 `kinematic` 推撞时再将 `kinematic` 通道纳入 `[frame_start, frame_end]` 切片）。
- **产轨对象集合定义（与 `track_set_sha256` 对齐）**：S1a 刚体缓存轨道表精确包含「在 `frame_start` 处 `visible == true` 且 `body_type == "active"` 的全部刚体物件 ID（升序）」（若无此类 `active` 刚体则拒绝烘焙与提交）。`creativesimcache.Verify` 在校验轨道表后算出 `track_set_sha256`，`commit_simulation_cache` 严格比对之，彻底杜绝将同账号另一场景的合法 `SIMC` 错绑为 `valid`。

### 2. 暂存归档（先 `retain` 再 `Consume`）、并发协议与双恢复入口

- **`creativemedia` 接线与画布参考正向白名单**：
  - `creativemedia/verify.go`：
    1. `detectStoredMime(path)` 在调用 `mimetype.Detect` 前识别魔数 `"SIMC"` → 返回 `"application/vnd.cmp.simcache+binary"`；
    2. 新增 `simulationCacheFormats()` 接入私有 `v.format(mime)`（`append(append(v.Formats(), modelFormats()...), simulationCacheFormats()...)`），**绝不加入公开 `Formats()`**；
    3. `MaxBytes("simulation_cache") = maxSimPackageBytes`（`128 MiB`）；
    4. `Verify()` 在图像/模型分支之后、**AV 探测分支之前**处理 `f2.Kind == "simulation_cache"`，调用 `creativesimcache.Verify(path, maxSimPackageBytes)` 填充 `result.SimCache`。
  - `creativemedia/service.go` 拒绝 `declared_kind == "simulation_cache"` 且 `target.kind != "staged"`；`candidates.go` 拒绝 `AdoptCandidate`；`worker.go` 将 `verified.SimCache` 写入 `draft.Payload.SimulationCache` 走既有 `bindOrCandidate` → `WriteMediaAndRetain` + `creative_upload_candidates`；`gc.go` 将 `'simulation_cache'` 加入 `unheldMediaRevision` 白名单。
  - `creativecanvas/graph_commands.go:833` 与 `creativecanvas/prompt.go:165`：抽取共用正向校验函数 `isReferenceableContentKind(kind string) bool`（仅允许 `image`、`video`、`audio`、`text`、`character`），彻底堵住 `simulation_cache`（以及未来新种类）被画布节点或提示词参考直接挂载而永久阻止 GC 的漏洞，同时保持 `IsMediaKind` 既有语义不变。
- **`commit_simulation_cache` 事务顺序（修复首次绑定 `ErrMissingRoot` 缺陷）**：
  1. `touched()` 返回 `[]string{simCacheUnit(op.DomainKey)}`（动态单元名 `simulation_cache:rigid_body` 符合 `creativedocument` 既有正则，首次新建时调用方在 `expected` 中显式传 `"simulation_cache:rigid_body": null`；已有存量场景首次编辑 `simulation` 同理按实际 `unit_revs` 传 `null`）；
  2. `apply()` 校验 `op.DomainKey == "rigid_body"`、刚体域已启用且存在至少 1 个 `frame_start` 可见的 `active` 刚体、且 `op.SolverVersion == simSolverVersionRigidV1`；
  3. 计算当前权威 `currentFP`（含批量解析的自定义模型 `blob_id`）、期望升序产轨集合 `expectedTrackSetSHA256` 与当前 `currentGen := s.SimulationCaches[op.DomainKey].BindingGen`（无条目则为 `0`）；
  4. 若 `op.ExpectedInputFingerprint != currentFP || op.ExpectedBindingGen != currentGen`，返回 `*SimCacheConflictError`（映射 HTTP 409 `creative_state_conflict` + 类型化 `CreativeSimCacheConflictDetails{domain_key, expected_binding_gen, current_binding_gen, fingerprint_mismatch}`），**不消费上传候选**；
  5. 调用 `staged, err := creativestaging.Lock(ctx, tx, op.UploadID)`（失败映射 409 `creative_upload_unavailable`），校验 `staged.Kind == creativecontent.SimulationCacheKind`；
  6. 在候选仍为活持有者时，读取 `rev, err := creativecontent.RequireUsable(ctx, tx, staged.ContentRevisionID, "display")`，核对 `rev.Payload.SimulationCache` 的 `domain_kind == "rigid_body"`、`fps == s.Timeline.FPS`、`frame_start == rb.FrameStart`、`frame_end == rb.FrameEnd`、`track_set_sha256 == expectedTrackSetSHA256`（任一不符返 400 `validation_failed`）；
  7. 校验替换该域后当前场景所有有效绑定的总 `byte_size ≤ 256 MiB`（超限返 413 `creative_size_limit`）与 `compact_stats` 序列化字节 `≤ 512 B`；
  8. **关键顺序**：先调用 **`env.retain(rev)`** 在 `creative_document_content_refs` 预登记 `(document_id, next, rev.ID)` 并记入 `pre[rev.ID]`，**再调用 `creativestaging.Consume(ctx, tx, staged, env.document, env.revision)`**；这样即使候选是该修订的唯一持有者，`persist()` 也会因 `pre[rev.ID] == true` 跳过 `RequireUsable` 复查、核对 `rev.ID` 存在于最终快照 `Refs` 并避免重复插入，整笔事务原子成功（后续任一步骤报错仍完整回滚）；
  9. 写入 `s.SimulationCaches[op.DomainKey]`（`BindingGen: currentGen + 1`，`CacheRevisionID: &staged.ContentRevisionID`，`ByteSize: manifest.ByteSize`，...）；
  10. `encodeScene(s)` 汇总 `slices.Concat(modelRefs(s.Objects), imageRefs(s.Objects), simCacheRefs(s.SimulationCaches))` 写入 `Snapshot.Refs`；
  11. `changes.Response["simulation_status"]` 返回本修订确认后的各域状态（同时在 `api/openapi.yaml` 的 `CreativeDocumentCommandResult` 中显式声明可选 `simulation_status` 字段）。
- **迟到提交双路径冲突协议（前端 `sync.ts` 绝不误触发回收站阻塞）**：
  - 路径 A（另一端清绑定/重烘先推进了 `unit_rev`）：`creativedocument.checkExpected` 先于 `Apply` 返回 409 `creative_document_conflict`（冲突单元为 `simulation_cache:*`）；
  - 路径 B（`unit_rev` 未变但物理输入漂移或代次不符）：`Apply` 返回 409 `creative_state_conflict` + `CreativeSimCacheConflictDetails`（含 `domain_key`）；
  - `frontend/src/creative-scene/state/sync.ts` 必须同时识别路径 A（`creative_document_conflict` 仅涉及 `simulation_cache:*`）与路径 B（`creative_state_conflict` 且带 `details.domain_key`）：**仅拒绝该笔 `commit_simulation_cache`（及其直接依赖），绝不调用 `blockForTrash()`，不阻塞同队列中无关的相机/灯光修改，并触发 `this.read()` 拉取最新绑定与状态**；真正的回收站错误（无 `domain_key` 的 `creative_state_conflict`）仍走 `blockForTrash()`。
- **局部恢复（`RestoreUnits`）与整份恢复（`AfterRestore`）双入口单调代次闭合**：
  - 扩展 `creativedocument.RestoreHook` 为 `AfterRestore(ctx, tx, cur, old, restored, revision)`（仓库中仅 `creativescene/type.go` 实现，加两处测试桩同步签名）；
  - **整份恢复（`AfterRestore`）**：解码 `cur` 与 `old` 快照，对 `cur.SimulationCaches` 与 `old.SimulationCaches` 的域键取**并集**：
    - `old` 中存在的域：恢复其历史绑定（若 `CacheRevisionID != nil` 校验 `creativecontent.RequireUsable(ctx, tx, *id, "display")`），并将 `BindingGen` 置为 `max(curGen, oldGen) + 1`；
    - 仅 `cur` 中存在、`old` 中尚未建过的域（例如恢复到首次烘焙之前）：在恢复快照中保留空绑定占位项 `{BindingGen: curGen + 1, CacheRevisionID: nil, ByteSize: 0}`（零新增内容引用，满足 `persist()` 的 `restoredRefs` 守卫，同时 `t.Units()` 保留该单元并使其 `unit_rev = next`），彻底堵死恢复到烘焙前修订后 `gen` 归零被旧包覆盖的漏洞；
  - **局部单元恢复（`RestoreUnits`）**：对目标 `simulation_cache:<domain_key>` 单元执行相同的并集与 `max(curGen, oldGen) + 1` 规则，且前端 `undo.ts` 对缓存提交/清除的撤销与重做均走 `restore_units`，绝不重放已消费的一次性 `upload_id`；回执后 `sync.ts` 触发 `this.read()` 同步权威绑定、manifest 与 `unit_revs`（多标签页乱序读取时若回包 `revision < currentBase.revision` 则丢弃）。

### 3. 精确初始线性分解（$M_0 = T(t_0) R_0 L_0$）、碰撞几何与编辑期保护

- **消除非均匀缩放父组剪切畸变（`simulation/linearDecomp.ts`）**：
  - 在确认修订的 `frame_start` 处，对每个参与刚体计算完整文档世界矩阵 $M_0 = \text{worldOf}(\text{evalScene}_0)(o.\text{id})$（场景缩放按 `model.go:972` 恒 `≥ 0.001`，无场景负缩放；刚体限于 `primitive`/`model_instance`，按 `model.go:1495` 无子物件）。
  - 提取平移 $t_0$ 与上左 $3 \times 3$ 线性矩阵 $A_0$，对 $A_0$ 做**右极分解** $A_0 = R_0 \cdot L_0$（$R_0 \in SO(3)$ 为纯正交旋转矩阵，迭代极分解/SVD 保证 $\det(R_0)=+1$；$L_0 = R_0^T A_0$ 为固定对称正定 $3 \times 3$ 剩余线性变换，完整保留缩放与剪切！）：
    - 当父链无剪切（如标准均匀/轴对齐缩放）时，$R_0$ 等于世界旋转矩阵，$L_0 = \text{diag}(s_x, s_y, s_z)$；
    - 当父组非均匀缩放 `[2, 1, 1]` 且子物件绕 Z 旋 45° 时，$R_0 \cdot L_0$ 逐元素还原 $A_0$，最大矩阵误差 `< 1e-6`（彻底消除 `TRS` 分解的 `0.435` 剪切误差）。
  - Rapier 刚体初态位姿为 $(t_0, \text{quat}(R_0))$，并在第 $f$ 帧输出文档世界刚体位姿 $(p_f, q_f)$ 存入 `SIMC` v1（容器格式零膨胀）；
  - 渲染与取景在第 $f$ 帧用同一确认修订 `frame_start` 算出的 $L_0$ 重建精确文档世界矩阵：
    $$M_f = T(p_f) \cdot R(q_f) \cdot L_0$$
    在 `SceneObjects.tsx`（及 `ShotScene.tsx`）中对受模拟驱动的刚体禁用该物件在原父组下的绘制，于场景根级 `docToView` 下挂载独立 `<group>`，外层施加刚性位姿 $(p_f, q_f)$、内层将几何矩阵直接置为 `L_0`（`matrixAutoUpdate = false`），`host/framing.ts` 的 `viewMatrix` 使用完全相同的 $M_f$ 计算 `cameraFraming`、`focusDistance` 与 `sceneBounds`。冷启动时只需确认快照 `frame_start` 与 `SIMC` 位姿即可精确重建 $M_f$。
- **精确碰撞体映射（`simulation/collider.ts`，完全对齐 `builtins/geometry.ts` 与 `models/cache.ts`）**：
  - 先检查 $L_0$ 是否轴对齐正交（非对角元绝对值均 `< 1e-5`）以决定是否走解析碰撞体；**只要 $L_0$ 含剪切（非对角元非零）**，即跳过解析碰撞体，将本地几何顶点经 $L_0$ 变换后按 `active → convexHull` / `passive → trimesh` 构建，保证碰撞几何与显示几何 100% 一致。
  - 正交时的 7 种内置基础体映射（严格对照 `frontend/src/creative-scene/builtins/geometry.ts`）：
    - `ground@1`（水平 XZ 平面 `size × size`，位于 `y=0`）→ 薄 `cuboid(size*sx/2, 0.02, size*sz/2)`，局部中心偏移 `[0, -0.02, 0]`（顶面精确贴齐 `y=0`）；
    - `plane@1`（**竖直 XY 墙面** `width × height`，底边在 `y=0`，中心在 `y = height/2`）→ 竖直薄 `cuboid(width*sx/2, height*sy/2, 0.02)`，局部中心偏移 `[0, height*sy/2, 0]`（**严禁做成水平地面**）；
    - `box@1`（底面在 `y=0`，中心在 `y = height/2`）→ `cuboid(width*sx/2, height*sy/2, depth*sz/2)`，偏移 `[0, height*sy/2, 0]`；
    - `sphere@1`（球底在 `y=0`，中心在 `y = radius`）→ 均匀缩放时 `ball(radius*s)` 偏移 `[0, radius*s, 0]`，非均匀缩放时经 $L_0$ 变换顶点走 `convexHull`/`trimesh`；
    - `cylinder@1`（底面在 `y=0`，含 `radius_top` 与 `radius_bottom`，`radius_top` 可为 `0` 成锥体）→ 仅当 `|radius_top - radius_bottom| < 1e-5 && |sx - sz| < 1e-5` 时走 `cylinder(height*sy/2, radius_bottom*sx)` 偏移 `[0, height*sy/2, 0]`；锥体/圆台或非均匀缩放时经 $L_0$ 变换顶点走 `convexHull`/`trimesh`；
    - `stairs@1` / `arch@1` → 经 $L_0$ 变换本地 `primitiveGeometry` 顶点，按 `active → convexHull` / `passive → trimesh` 构建。
  - `model_instance`（直接消费 `modelCache` 模型空间几何）：
    - `models/cache.ts` 的 `partsOf` 与 `skeletonOf` **已经将 GLB 各节点 `matrixWorld` 烘入顶点并修正了负行列式镜像绕序**，`collider.ts` 严禁重复乘节点矩阵；
    - 非蒙皮模型取 `parts.meshes`，蒙皮模型若 `frame_start` 有姿态则通过既有 `rig/skin.ts` 按该帧姿态采样静态几何，否则取 `stillMeshes(parts)`（合并 `parts.meshes` 与 `parts.skeleton.still`）；
    - 合并多 part 时正确处理有索引/无索引混合几何、重基三角形索引，统一乘一次 $L_0$ 后构建 `convexHull`（`active`）或 `trimesh`（`passive`，保留空心杯/碗凹腔不封口）。
- **缓存驱动期锁定直接变换编辑（修复 `Viewport.tsx` 写坏局部坐标漏洞）**：
  - 当物件处于缓存位姿驱动态（`simulatedPoses.has(o.id)`）时，视口选中高亮按 ID 正常展示，但**禁止**对该物件执行 `TransformControls` Gizmo 拖拽、模态 `G/R/S` 变换及 `Properties`/`NPanel` 变换数值改写，并在提示条/属性栏提供一键「跳回起始帧编辑初态」（或清除缓存）入口。回到起始帧前/静止态后，物件回归原父组子树，所有编辑与既有逻辑完全一致。
- **依赖验证、子步推进与休眠唤醒（`rigidWorld.ts` & `forceFields.ts`）**：
  - `frontend/package.json` 引入 `@dimforge/rapier3d-deterministic-compat@0.21.0`（与 `@types/three` 传递依赖的旧版 `rapier3d-compat@0.12.0` 包名独立无冲突）；通过动态 `import()` 懒加载并保证全局仅 `await RAPIER.init()` 一次；作为 S1a 首个实现任务在仓库原生 Node 测试（`make test-frontend`）与 Vite 生产构建双路径实测验证，并验证纯回放场景不加载求解器 chunk。
  - 子步推进按 **`object.ID` 升序**建刚体、遍历力场与写入轨道；对范围内当前帧 `visible == true` 的力场计算合力，**当合力幅值 `> 1e-4` 时以 `wakeUp = true` 施加于刚体（保证先静置休眠、后打风力关键帧时能被正确推醒）**，无外力时不惊扰休眠体。

### 4. 本地缓存、单段 HTTP `Range` 与防并发乱序（`simulation/cacheStore.ts`）

- **账号与会话隔离**：统一通过既有 `currentAccount()`（`creative-canvas/editor/api.ts:21`）与 `getAuthSnapshot().sessionEpoch` 构造缓存键：
  - 内存帧窗：`Map<string, CachedPack>`，主键 `${sessionEpoch}:${accountID}:${cacheRevisionID}`（初始软预算 `32 MiB`，切换账号或会话纪元时自动失效/清空）；
  - 单持久化 IndexedDB（`cmp_sim_cache_v1`）：对象存储 `packs`，主键 `${accountID}:${cacheRevisionID}`（初始软预算 `512 MiB`，按写入/淘汰时间维护，**冷读单帧不每次回写 IDB `lastAccessAt`**）；打开、写入或配额报错时均静默回退至内存 + Range，不阻断播放与导出。
- **读取分流与协议核验**：
  - 票据调用严格使用三参签名 `mediaTicket(cacheRevisionID, 'original', 'display')`；
  - `byte_size ≤ 4 MiB`：单次 `GET`（核验 HTTP `200` 与精确长度）校验头 CRC32 后入库；
  - `byte_size > 4 MiB`（及显式 `> 4 MiB` 验收包）：先 `Range: bytes=0-65535` 读头+轨道表，再按 `max(frame_stride_bytes, 256 KiB)` 单段 `Range: bytes=start-end` 按需拉帧，严格校验 HTTP `206`、`Content-Range` 与返回字节数（复用 `httpapi/creative_media.go` 既有单段 Range 与 `206/416` 响应，不新增下载端点）。

### 5. 单帧求值、离屏导出重排与动态对焦（修复首图静态焦点与助手旁路）

- **前后端同构 `EvaluateAt` 与 `SimFrameState`**：
  - Go `EvaluateAtWithSim(s Scene, frame int, modelGeom map[string]string) Scene` 在原始修订（剥离 `Timeline`/`Animation` 之前）判定域有效性与 `effective_frame`（`EvaluateAt(s, frame)` 委托 `EvaluateAtWithSim(s, frame, nil)` 保持存量单测零破坏），同时在 `checkObjectKey` 与 `evaluate.go` 拷贝对象时**深拷贝 `*ForceFieldConfig`** 防止采样污染原场景；
  - TS `evaluateAt(scene, frame, simStatus?)` 显式接收**同修订**的派生 `simulation_status` 计算一致的 `simulation_frame_state`。
- **渲染指纹（存量零漂移 + 模拟准确过时）**：
  - `fingerprint.go` 在所有 pass 提前跳过 `kind == "force_field"`，清空对象副本的 `Physics`，仅当 `s.SimFrameState` 非空时写入 `fingerprintScene.SimulationState`；`Freshness.Check(ctx, tx, sources, current)` 仅对含刚体自定义模型的场景批量解析原始 GLB `blob_id`（存量无模拟场景零额外查询、JSON 逐字节不变）。
- **离屏导出与助手 `render_view` 执行序重排（`host/exportShots.ts` & `host/render.ts`）**：
  1. 固定所读 `doc`（锁定 `revision`、`simulation_status`、`simulation_caches`）；
  2. **共享入口回退校验**：手动导出（经 `ExportDialog`）与助手 `export_shots` 共同经过 `renderShots` 入口——若存在启用域为 `stale`/`missing` 且未获创作者对本次静态目标的授权或未显式传入 `allowStaticSimFallback: true`，立即返回明确阻断提示（助手 `render_view` 按父契约只可返回带告警的诊断，不能报告模拟已通过）；
  3. 对全部目标帧先完成 `evaluateAt(doc.scene, frame, doc.simulation_status)` 与**唯一 `(cache_revision_id, effective_frame)` 集合的异步位姿预取**（基于该固定修订的 `frame_start` 构建 $L_0$ + `cacheStore.loadFrame`）；
  4. 在全部位姿就绪之后，再对每个目标调用 `cameraFraming(scene, cameraID, longSide, simulatedPoses)` 产出准确焦点，并将 `targets[0]` 的 `simulatedPoses` 直接传给首次 `deps.open(doc0, look, poses0)`，后续换 key 时传给 `shooter.setScene(scene, poses)`，彻底解决「首张图跳 `setScene` 且提前算 `framing`」导致的静态焦点与静态画面漏洞；
  5. `host/render.ts`（`renderView`）采用完全一致的「先读 doc → 预取目标帧 `simulatedPoses` → `framingFor(..., simulatedPoses)` → `openShooter(..., simulatedPoses)`」顺序；
  6. `ShotImage.effectiveFocusM` 写入共享 `ExportShot.effective_focus_m`（手动导出 `creativescene.Export` 与助手任务完成 `creativescene.Complete` 自动共用同一结构体与 schema，无需 `httpapi` 额外字段搬运）；后端 `exports.go` 在**被导出的目标历史修订及该帧**上复核 `focus_object_id` 确由有效刚体轨道驱动（`fallback_mode ∈ {"cache", "hold_end"}`）后，应用既有 `lens.go` 边界 clamp 与舍入规则覆写 `lens.FocusM`（非法非有限或非正值返 400）。
- **时间线播放复用**：直接复用 `SceneEditor.tsx:384` 既有 RAF 播放循环与 `Space` 快捷键，仅在 `timeline/dopeSheet.ts` 的 `effectiveRange(scene)` 缺省分支合入启用刚体域 `frame_end`（保持显式 `timeline.range` 最高优先级），缓存条交互绝不截获关键帧选择/拖拽手势。

## 局部设计与偏差

| 项目 | 决定与依据 | 备选与取舍 |
|---|---|---|
| 初始线性分解 $M_0 = T(t_0) R_0 L_0$ | 用右极分解保留固定剩余线性矩阵 $L_0$，同时驱动碰撞几何与渲染矩阵 $M_f = T(p_f) R(q_f) L_0$ | 替代简单 `TRS` 分解（实测父缩放 `[2,1,1]` + 子旋 45° 产生 `0.435` 矩阵误差），且 `SIMC` 容器格式零新增字段 |
| `derive_model` 几何身份解析 | 服务端物理指纹对自定义模型取 `creative_content_objects(role='original')` 的 `blob_id`，为 `ExportFreshness.Check` 透传 `(ctx, tx)` | 避免改面级材质误报物理缓存 `stale`，也避免向 `Object.Model` 快照 JSON 塞入冗余字段破坏存量快照 |
| 迟到提交双路径冲突处理 | 保留通用 `expected` 单元版本检查（`creative_document_conflict`）+ 域内 `SimCacheConflictError`（`creative_state_conflict` 带 `CreativeSimCacheConflictDetails`），前端 `sync.ts` 精确分流 | 严守父 Epic 契约与 `creativedocument` 既有机理，同时避免误触发 `blockForTrash()` 阻塞相机/灯光编辑 |
| 单持久化本地缓存与 Range 验证 | 保留单个 IndexedDB 存储 + 内存帧窗 + `≤4 MiB` GET / `>4 MiB` 单段 Range；不每帧回写 IDB `lastAccessAt`；用显式 `>4 MiB` 构造包测试 Range | S1a 满规格刚体包 `< 4.6 MiB`，避免过早做精细 LRU 调优，同时确保 Range 路径真被实测覆盖 |
| 导出端点路径与共享 `ExportShot` | `effective_focus_m` 扩展在共享 `ExportShot`（服务于 `POST /api/v1/creative/documents/{id}/scene-exports` 与任务完成接口） | 对齐仓库真实路径与 `jobs_complete.go` 复用链路，零破坏兼容 |
| `kinematic` 配置项在 S1a 的语义 | Schema 与校验层完整接纳 `body_type = "kinematic"`，S1a 求解器按静止碰撞体对待，S1b 补全随关键帧推撞 | 避免 S1b 再改枚举契约，同时保持 S1a 聚焦 |

## 接口与数据契约

- **契约状态**：**扩展（向后兼容）**，不破坏既有存量文档、API 与导出指纹。
- 本次完整交付父 Epic 已绑定的 8 项契约（见「继承的设计」），不另建局部 `contracts.md`。
- OpenAPI（`api/openapi.yaml`）增量落在真实既有 schema 上：
  - 新增 `CreativeSceneSimulation`、`CreativeSceneSimulationCacheBinding`、`CreativeSceneSimCacheSummary`、`CreativeSceneSimDomainStatus`、`CreativeSceneObjectPhysics`、`CreativeSceneRigidBody`、`CreativeSceneForceField`、`CreativeSceneSetSimulationOperation`、`CreativeSceneCommitSimulationCacheOperation`、`CreativeSimCacheConflictDetails`；
  - 扩展 `CreativeSceneDocument`（追加 `simulation_status`、`simulation_caches`、`active_simulation_jobs`）、`CreativeDocumentCommandResult`（追加可选 `simulation_status`，满足 `additionalProperties: false`）、`CreativeUploadCreatePayload.kind` 及上传/候选响应枚举（追加 `simulation_cache`）、`CreativeSceneExportShot`（追加可选 `effective_focus_m`）；
  - 变更后执行 `make generate` 同步全部生成物并由 `make generate-check` 守卫。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/platform/store/migrations/0088_creative_simulation_cache.up.sql` | 新增 | 以 0087 内容种类完整集合与 0074 上传/候选约束为基准，新增 `'simulation_cache'`（保留 `character`/`pose`） |
| `backend/internal/platform/store/migrations/0088_creative_simulation_cache.down.sql` | 新增 | 对应回滚迁移（仅在无 `'simulation_cache'` 行时安全） |
| `backend/internal/creativesimcache/simc.go` | 新增 | `SIMC` v1 48B 头、CRC32、升序轨道表、64 位精确长度、全量有限浮点与单位四元数校验器（产出 `TrackSetSHA256`） |
| `backend/internal/creativesimcache/simc_test.go` | 新增 | 正常/边界/畸形（错包、全零四元数、截断末帧、越界偏移）单元测试 |
| `backend/internal/creativecontent/content.go` | 修改 | 新增 `SimulationCacheKind`、`Payload.SimulationCache`，更新 `hasObjects`、`mediaPublishable`、`restrictedKinds`、`validate` |
| `backend/internal/creativemedia/verify.go` | 修改 | `detectStoredMime` 识别 `"SIMC"` 魔数；`simulationCacheFormats()` 接入私有 `format()`（不进公开 `Formats()`）；`MaxBytes("simulation_cache")`；`Verify()` 在 AV 分支前调用 `creativesimcache.Verify` |
| `backend/internal/creativemedia/service.go` | 修改 | `CreateUpload` 限制 `declared_kind == "simulation_cache"` 仅允许 `target.kind == "staged"` |
| `backend/internal/creativemedia/candidates.go` | 修改 | `AdoptCandidate` 明确拒绝 `candidate.Kind == "simulation_cache"` |
| `backend/internal/creativemedia/worker.go` | 修改 | `publish()` 将 `verified.SimCache` 写入 `draft.Payload.SimulationCache` 走既有 `bindOrCandidate` |
| `backend/internal/creativemedia/gc.go` | 修改 | `unheldMediaRevision` 白名单新增 `'simulation_cache'` |
| `backend/internal/creativecanvas/graph_commands.go` | 修改 | 节点直接内容参考改为正向允许列表 `isReferenceableContentKind`（拦截 `simulation_cache`） |
| `backend/internal/creativecanvas/prompt.go` | 修改 | 提示词参考复用 `isReferenceableContentKind`（拦截 `simulation_cache`） |
| `backend/internal/creativecanvas/scene_exports.go` | 修改 | `ExportFreshness.Check` 透传 `(ctx, tx)`（允许 `tx == nil` 供纯单测使用） |
| `backend/internal/creativecanvas/node_snapshot.go` | 修改 | `fillBasedOn` 向 `ExportFreshness.Check` 传入 `(ctx, tx)` |
| `backend/internal/creativedocument/registry.go` | 修改 | `RestoreHook.AfterRestore` 增加 `cur Current` 参数 |
| `backend/internal/creativedocument/command.go` | 修改 | `planRestore` 向 `AfterRestore` 传递 `cur` |
| `backend/internal/platform/httpapi/creative_documents.go` | 修改 | 映射 `*creativescene.SimCacheConflictError` 为 409 `creative_state_conflict` + `CreativeSimCacheConflictDetails` |
| `backend/internal/creativescene/simulation_presets.json` | 新增 | 平台权威刚体物理材质预设目录（6 项 `rigid_*@1`） |
| `backend/internal/creativescene/sim_presets.go` | 新增 | `go:embed simulation_presets.json` 加载、校验与按预设展开 |
| `backend/internal/creativescene/sim_fingerprint.go` | 新增 | 权威物理指纹 `ComputeSimInputFingerprint`（完整求解器读字段表 + 批量解析自定义模型 GLB `blob_id`）、期望产轨摘要 `ExpectedTrackSetSHA256` 与 `ComputeSimulationStatus` |
| `backend/internal/creativescene/ops_simulation.go` | 新增 | `set_simulation`（含 `clear_cache_domains`）、`commit_simulation_cache`（校验 → `env.retain(rev)` → `creativestaging.Consume` → 写入绑定）、`SimCacheConflictError` 与 `readSimulationCaches` |
| `backend/internal/creativescene/model.go` | 修改 | `Scene`/`persistedScene`/`Object` 扩展模拟与力场结构体、`Validate`、`encodeScene` 全量收集 `simCacheRefs`、`decodeScene` 默认补全 |
| `backend/internal/creativescene/type.go` | 修改 | `Units`/`Touched`/`Apply`（回执带 `simulation_status`）/`RestoreUnits`/`AfterRestore`（双恢复入口并集 + 单调 `binding_gen` 推进与引用可用性校验） |
| `backend/internal/creativescene/ops.go` | 修改 | 注册 `set_simulation`/`commit_simulation_cache`；`add_objects`/`update_objects` 支持 `force_field` 与 `physics.rigid_body` |
| `backend/internal/creativescene/channels.json` | 修改 | 新增 `force_field.strength` 关键帧通道 |
| `backend/internal/creativescene/channels.go` | 修改 | `loadChannels` 放行 `force_field` 内容通道守卫；`checkObjectKey` 深拷贝 `*ForceFieldConfig` 并校验 `strength` |
| `backend/internal/creativescene/evaluate.go` | 修改 | `EvaluateAtWithSim` 在剥离时间线前计算 `SimFrameState` 并深拷贝 `*ForceFieldConfig` 求值 `force_field.strength`（`EvaluateAt` 保持兼容） |
| `backend/internal/creativescene/fingerprint.go` | 修改 | 所有 pass 提前跳过 `force_field`、清空对象副本 `Physics`、按需写入 `SimulationState`；`Freshness.Check` 按需批量解析刚体模型 GLB `blob_id` |
| `backend/internal/creativescene/exports.go` | 修改 | `ExportShot` 新增可选 `EffectiveFocusM`，在被导出的历史修订与该帧核验后传入 `lensOf` |
| `backend/internal/creativescene/lens.go` | 修改 | `lensOf` 在焦点物件受有效模拟轨道驱动时应用 clamp/舍入后的 `effective_focus_m` |
| `backend/internal/creativescene/restore.go` | 修改 | `restoreUnits` 补齐 `o.Physics`/`o.ForceField` 复制，并支持 `simulation` 与 `simulation_cache:<domain_key>` 恢复及单调代次递增 |
| `backend/internal/creativescene/view.go` | 修改 | `completedScene` 快路径核对模拟字段完整性；`unitView` 补齐 `physics`/`force_field` 与模拟单元；`view()` 派生 `simulation_status` / `simulation_caches`（按修订 ID） / `active_simulation_jobs` |
| `api/openapi.yaml` | 修改 | 扩展 `CreativeSceneDocument`、`CreativeDocumentCommandResult`、`CreativeUploadCreatePayload.kind`、模拟操作/类型、`CreativeSimCacheConflictDetails` 与 `CreativeSceneExportShot.effective_focus_m` |
| `Makefile` | 修改 | `generate` 与 `generate-check` 同步并校验 `simulation_presets.json` → `frontend/src/creative-scene/simulation_presets.gen.json` |
| `backend/internal/platform/httpapi/api.gen.go` | 生成 | `make generate` 自动生成 |
| `backend/internal/creativecanvas/tool_schemas.gen.go` | 生成 | `make generate` 自动生成 |
| `frontend/src/api/schema.d.ts` | 生成 | `make generate` 自动生成 |
| `frontend/src/creative-scene/timeline/channels.gen.json` | 生成 | `make generate` 自动生成 |
| `frontend/src/creative-scene/simulation_presets.gen.json` | 生成 | `make generate` 自动生成 |
| `frontend/package.json` | 修改 | 新增 `@dimforge/rapier3d-deterministic-compat@0.21.0` |
| `frontend/package-lock.json` | 修改 | 锁定上述依赖 |
| `frontend/src/creative-canvas/editor/media.ts` | 修改 | `Generated` 与下层 `uploadAs` 形参同步扩展 `'simulation_cache'` |
| `frontend/src/creative-scene/api.ts` | 修改 | 导出模拟、力场、刚体、缓存状态/manifest 与操作类型 |
| `frontend/src/creative-scene/simulation/simc.ts` | 新增 | `SIMC` v1 二进制编解码器（升序轨道表 + 校验，与后端逐字节互通） |
| `frontend/src/creative-scene/simulation/cacheStore.ts` | 新增 | 账号+会话纪元隔离内存帧窗 + 单持久化 IndexedDB + 三参 `mediaTicket` + `≤4 MiB` GET / `>4 MiB` 单段 Range（含 `206`/`Content-Range` 校验与回退） |
| `frontend/src/creative-scene/simulation/linearDecomp.ts` | 新增 | 初态世界矩阵 $M_0 = T(t_0) R_0 L_0$ 右极分解与帧矩阵 $M_f = T(p_f) R(q_f) L_0$ 重建 |
| `frontend/src/creative-scene/simulation/collider.ts` | 新增 | 7 种基础体精确几何（含竖直 `plane@1` 与双半径 `cylinder@1`）+ 消费 `modelCache` 已烘入节点矩阵的模型空间顶点（含多 part 索引重基与起始姿态采样） |
| `frontend/src/creative-scene/simulation/forceFields.ts` | 新增 | 4 类力场确定性外力计算与超阈值唤醒休眠刚体 |
| `frontend/src/creative-scene/simulation/rigidWorld.ts` | 新增 | 懒加载 Rapier3D 确定性 WASM（单次 `init()`）、按 `object.ID` 升序步进与 `compact_stats` 统计 |
| `frontend/src/creative-scene/simulation/presets.ts` | 新增 | 读取 `simulation_presets.gen.json` 提供刚体预设目录 |
| `frontend/src/creative-scene/simulation/manager.ts` | 新增 | 基于同一已确认修订的烘焙编排、进度、上传、取消与帧预取 |
| `frontend/src/creative-scene/state/apply.ts` | 修改 | `contentKeys` 补齐 `physics`/`force_field`，支持 `simulation`/`simulation_caches` 乐观应用与默认补齐 |
| `frontend/src/creative-scene/state/intents.ts` | 修改 | `touchedUnits`/`changedUnits` 支持 `simulation` 与 `simulation_cache:<domain_key>`（新建正确传 `expected[unit]: null`） |
| `frontend/src/creative-scene/state/sync.ts` | 修改 | 同步回执 `simulation_status`、缓存变更后 `read()`、联合派生 `simLocalDirty`、分流 `creative_state_conflict(sim_cache)` 与 `simulation_cache:*` 冲突（不误走 `blockForTrash()`）、防多标签页旧 revision 倒灌 |
| `frontend/src/creative-scene/state/undo.ts` | 修改 | 缓存绑定/清除的撤销与重做统一走 `restore_units`，绝不重放已消费 `upload_id` |
| `frontend/src/creative-scene/state/sceneStore.ts` | 修改 | 正交 `simRun`、带 `(sessionEpoch, revision, cacheRevisionID, frame)` 守卫的 `simPreviewFramePoses` |
| `frontend/src/creative-scene/timeline/channels.ts` | 修改 | 同步 `force_field.strength` 通道筛选、读写与标签 |
| `frontend/src/creative-scene/timeline/evaluate.ts` | 修改 | `evaluateAt(scene, frame, simStatus?)` 同修订生成 `simulation_frame_state` |
| `frontend/src/creative-scene/timeline/dopeSheet.ts` | 修改 | 缺省区间合入启用刚体域 `frame_end`（保持显式 `timeline.range` 优先） |
| `frontend/src/creative-scene/timeline/TimelinePanel.tsx` | 修改 | 渲染模拟缓存条（不截获现有关键帧交互手势） |
| `frontend/src/creative-scene/objects/ForceFieldGizmo.tsx` | 新增 | 4 类力场辅助箭头/衰减范围线框（严格绘制在 `ASIDE_LAYER`） |
| `frontend/src/creative-scene/objects/SceneObjects.tsx` | 修改 | 消费 `simulatedPoses` 以精确 $M_f = T(p_f) R(q_f) L_0$ 顶层渲染模拟中刚体与绘制 `ForceFieldGizmo` |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | 刚体处于缓存驱动期时锁定其 Gizmo 与模态 `G/R/S` 变换，防把世界位姿写回父组局部字段 |
| `frontend/src/creative-scene/host/ShotScene.tsx` | 修改 | 透传离屏目标帧 `simulatedPoses` 给 `SceneObjects` |
| `frontend/src/creative-scene/host/framing.ts` | 修改 | `viewMatrix`/`cameraFraming`/`focusDistance`/`sceneBounds` 同步消费 $M_f$ |
| `frontend/src/creative-scene/host/exportShots.ts` | 修改 | 重排为「固定修订 → 共享入口回退检查 → 预取全部目标帧位姿 → 算 `framing` 与首次 `openShooter`/后续 `setScene` → 回传 `effectiveFocusM`」 |
| `frontend/src/creative-scene/host/render.ts` | 修改 | `renderView` 同步预取目标帧 `simulatedPoses` 后再取景与打开 shooter，过期时附带告警 |
| `frontend/src/creative-scene/host/pageExecutor.ts` | 修改 | 助手 `export_shots` 透传回退授权策略并与手动路径共享校验 |
| `frontend/src/creative-scene/panels/SimulationPanel.tsx` | 新增 | 场景模拟世界配置、刚体属性/预设与力场属性面板（Darkroom 样式） |
| `frontend/src/creative-scene/panels/Properties.tsx` | 修改 | 挂载 `SimulationPanel`、`force_field.strength` 关键帧菱形，并在缓存驱动期锁定变换输入框（同步覆盖 `NPanel.tsx` 复用区） |
| `frontend/src/creative-scene/panels/Outliner.tsx` | 修改 | 新增 `force_field` 图标与层级展示 |
| `frontend/src/creative-scene/panels/ExportDialog.tsx` | 修改 | 遇 `stale`/`missing` 默认阻止导出并引导重烘，提供显式静态回退开关 |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 复用既有 RAF 播放循环与 Space 快捷键，串联添加力场、模拟标签、烘焙与当前帧位姿订阅 |
| `frontend/src/creative-scene/scene.css` | 修改 | 时间线模拟缓存条与模拟属性栏 Darkroom 样式 |

## 验证与交付

- **分层门禁（遵循 `AGENTS.md`）**：
  - **后端单测与 PostgreSQL 容器集成测试**：`make check-go PKG=./internal/creativesimcache/...`、`creativecontent`、`creativemedia`、`creativedocument`、`creativecanvas`、`creativescene`、`platform/httpapi`，重点覆盖：
    1. 首次 `commit_simulation_cache`（仅单一 staged 候选无其他引用）单事务 `retain → Consume` 成功提交及后续失败整笔回滚；
    2. 未绑定 → 绑定 → 清空 → **整份恢复到未绑定** → 旧包迟到返回被拒绝，且并行相机编辑照常保存；
    3. 同场景分别只改质量、祖先分组、起始骨骼姿态（触发 `stale`），与只改灯光/材质或 `derive_model` 改面级材质（保持 `valid`）；
    4. 跨场景错包轨道集合、全零四元数、截断末帧、`creativecanvas` 节点/提示词参考挂载 `simulation_cache` 均被拒绝；
    5. 构造数据覆盖 `256 MiB` 单场景绑定上限；GC 按真实生命周期验证（删场清引用 → 第一轮标记未引用 blob → 模拟 24 小时宽限到期后第二轮删除 blob 并扣减账号配额）； 单测另覆盖 257 刚体、17 力场的合法场景与分批完整性，以及超索引或字节边界的非法包。
    6. 三 pass（`clay`/`line`/`lit`）存量无模拟场景黄金渲染指纹逐字节不变，以及 `cache → static_fallback → 新 cache`、区间前初态与区间后保持末帧指纹跳变。
  - **契约零漂移**：`make generate-check`。
  - **前端单测与构建**：`make check-frontend` + `npm run build`（自动入闸 `frontend/scripts/creative-scene-simulation*.test.ts`），重点覆盖：
    1. 首任务实测 `@dimforge/rapier3d-deterministic-compat@0.21.0` 在 Node 测试与 Vite 生产构建双端工作、单次 `init()`、纯回放零加载求解器 chunk、20 刚体堆叠 + 空心杯 `passive(trimesh)` + 确定性重复性；
    2. 极分解 $M_0 = T(t_0) R_0 L_0$ 在父缩放 `[2, 1, 1]` + 子旋 45° 下零剪切误差；`plane@1` 竖直墙面、`cylinder@1` 锥体/圆台、多 part GLB 合并；先静置休眠后风力关键帧唤醒；
    3. 显式构造 `> 4 MiB` `SIMC` 包验证单段 HTTP `Range`、`206`/`Content-Range` 与 IDB 降级回退；
    4. `sync.ts` 对两类 409 冲突的分流（不误走 `blockForTrash()`）、`undo.ts` 走 `restore_units` 不重放 `upload_id`、异步帧守卫防旧帧闪回；
    5. `exportShots` 与 `renderView` 首张即动态对焦、同机位第 20/80 帧切换挂载、以及手动与助手两条导出路径的一致回退拦截。
  - **真实浏览器 E2E 走查（Chromium + WebGL2 兼容回放）**：完整覆盖 AC-1 ～ AC-7，并在批准/验收前重点呈交三份端到端证据：① 同事务首次绑定并整份恢复到烘焙前修订；② 非均匀缩放父组下首帧接触面、旋转帧几何重合与暂停拖拽锁定；③ 同机位第 20/80 帧经手动与助手路径导出得到正确画面与 `based_on.lens.focus_m`。
- **迁移与上线顺序**：
  1. 先执行 `0088_creative_simulation_cache.up.sql` 并升级 `creative-worker`（含 `creativesimcache` 校验与 `gc.go` 白名单）；
  2. 再发布后端 HTTP API 与前端静态构建产物；
  3. 仅在无 `'simulation_cache'` 数据行时可执行 down 回滚，已有数据行后采用前向修复。
- **合回门禁**：合回 `develop` 前在主检出执行 `git merge --no-ff --no-commit` + `make check-merge`。

## 未决事项

- 无阻塞当前 S1a 批准的未决事项（Epic U1 初值沿用批准基线 v1；U2 锁定 `@dimforge/rapier3d-deterministic-compat@0.21.0`，并在 S1a 首个实现任务以 Node 测试 + Vite 生产构建双端实测确认）。
