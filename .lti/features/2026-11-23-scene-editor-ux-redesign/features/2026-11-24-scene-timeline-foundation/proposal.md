---
risk:
  factors: [concurrency, broad-impact]
behavior: changed
reads: [creative/scene]
decisionsPending: false
---
# 子项 1：时间线与关键帧底座升级（scene-timeline-foundation）

## Why

承接已激活的 [Epic: scene-editor-ux-redesign](../../proposal.md) 目标 2 及 [交付路线](../../roadmap.md#子项) 子项 1。现有时间线底座存在四处底层限制，阻塞后续新工作区外壳、Dope Sheet 摄影表、实时播放与 AI 精准布光协作：

1. 服务端 P8 强校验（`checkShotKeys` / `ShotKeysError`）禁止在任意帧自由增删关键帧，无法承载现代自由关键帧工作流；
2. 仅支持 `linear` / `constant` 两档插值，且通道白名单缺少灯光物件与场景级世界环境/曝光属性，无法实现「只把镜头 2 做成暖色逆光」或黄昏太阳/曝光平滑过渡；
3. `timeline` 缺少播放区间 `range`，`set_environment` / `set_render` 不能同批携带 `animation` patch（无法满足同单元原子并发与类型切换清理）；
4. `run_changes.go` 的 `unitLabels` 遗漏 `timeline` 单元名，且解除 P8 后助手与编辑器必须建立严格的「只改当前分镜（分镜隔离不变量 + `timeline` 只读依赖防并发写错帧 + 助手拒写全片全局字段）」与「自由过渡」双作用域，防止改一镜波及全片或并发写到过期帧号。

本子项率先交付全部时间线数据、求值、命令、助手工具与前端状态底座，为子项 2（新外壳与属性重组）、子项 3（Dope Sheet 与实时播放）和子项 4（三模式与 AI 协作闭环）提供唯一权威契约。

## What Changes

- **交付 Epic 目标契约（通过 `lti epic bind --deliver` 绑定，不复制正文）**：
  - `patterns: MODIFY 关键帧求值`
  - `data: MODIFY 场景时间线`
  - `api: MODIFY 场景时间线命令`
- **解除服务端 P8 并落地双作用域隔离与 `timeline` 只读并发守卫**：
  - 服务端移除 `checkShotKeys`、`ShotKeysError`、`ShotKeyGap` 与 OpenAPI `CreativeShotKeysDetails`，通道拥有 `1…1000` 个严格递增且值合法的关键帧即合法；
  - **「只改当前分镜」作用域**：助手 `edit_scene(shot=S)` 与前端命中分镜帧的隔离打帧（`autoKey` / `insertKeys` / `onlyInShot`）统一采用确定性**分镜隔离算法（`isolateShotKeys`）**，并在 `AnimationPatch` 携带 `marker_id`、在 `expected` 附带 `timeline` 只读依赖版本——服务端在文档行锁内校验 `timeline` 未过期且分镜仍存在（不推进 `unit_revs.timeline`，也不将 `timeline` 写入 `changed_units` / `RunChanges`）；前端遇仅 `timeline` 409 冲突时自动重读最新快照按分镜新位置重算（分镜已被删时交冲突提示）；
  - **助手 `edit_scene(shot=S)` 严格防全局泄漏**：比较实际变更——整块输入里原样回传的不可动画全局字段（如未变的 `light.cast_shadow`、`sky.kind`、`render.engine`）忽略，凡真正改变全局字段或带 `shot` 提交全局操作（`remove_objects`/`reparent_objects`/`set_instance_model`/`derive_model` 或未带 `only_in_shot: true` 的 `add_objects`）一律整批拒绝并指明字段和全局修改入口；
  - **「自由过渡」作用域与联动挪镜规则**：非分镜帧首次打帧与不带 `shot` 的直接 `animation` patch 不补分镜锚点、不带 `marker_id`、仅校验被写属性自身单元；联动挪动分镜（`moveShot` / `update_shot`）仅搬移源分镜帧已有直接关键帧（覆盖目标帧该通道原有自由键），纯插值通道不补键而在新位置重新采样（保留目标帧自由键）。
- **5 档三次缓动插值、历史颜色兼容与 Go/TS 完整求值快照一致**：
  - 扩展 `interp` 至 `constant`、`linear`、`ease_in`、`ease_out`、`ease_in_out`；
  - 新增 `color` 与 `time_hhmm` 采样类型：颜色关键帧遵循既有 `^#[0-9a-fA-F]{6}$` 原样存储（与基础颜色字段一致，避免隔离锚定改写历史 `#AABBCC` 场景的渲染指纹），命中/端点/constant 原样返回，两键之间插值大小写不敏感解析后确定性输出小写 `#rrggbb`；
  - Go `EvaluateAt` 与 TS `evaluateAt`（返回 `EvaluatedScene`）两端一致剥离 `timeline`、`scene.animation` 与 `objects[].animation`，前端面板改由存储快照读取时间线；扩充 `testdata/keyframe_eval_gen.py` → `keyframe_eval.json`（同步至前端 `keyframe_eval.gen.json`），跨端直接比对完整求值快照输出。
- **灯光 5 通道 + 场景级环境/曝光 11 通道 + `timeline.range` + 真实编辑器场景级 `I`/`Alt+I` 入口**：
  - 唯一真源 `channels.json`（同步至 `channels.gen.json`）新增 5 条灯光通道（`light.*`，归属 `object:<id>:content`）与 11 条场景级通道（`environment.*` 8 条归属 `environment`、`render.*` 3 条归属 `render`）；
  - 场景快照新增可选 `scene.animation` 与 `timeline.range`（`0 <= start < end <= 100000`）；`set_timeline` 支持 `range`（写 `null` 清除）；`set_environment` 与 `set_render` 支持可选 `animation` patch 且先本体后动画原子执行；
  - `restore_units`、`unitView` 与前端 `UndoStack` 对 `environment` / `render` 单元的场景级通道按单元严格隔离；修正 `run_changes.go` `unitLabels` 补齐 `unitTimeline: "时间线"`；
  - 前端 `timeline/{channels,evaluate,keys}.ts`、`state/{apply,intents,sync,undo}.ts` 与 `SceneEditor.tsx` 承接灯光/场景通道、真实编辑器空选区/场景页签按 `I` 与 `Alt+I` 入口、切换灯光/天空类型或关雾时自动清理不兼容通道、以及 `timeline` 只读依赖并发重算。
- **明确不在本子项范围内**：
  - 不改旧版工作区外壳布局、属性栏 7 页签重组、Dope Sheet 新 UI、实时播放时钟与状态栏多帧草稿 UI（分别由子项 2、3、4 交付）；保持旧版编辑器 100% 正常编译与运行，不移除既有可用功能。

## Acceptance Criteria

- **AC-1（自由关键帧、非分镜帧打帧与联动挪镜）**：WHEN 客户端在含多个分镜（0f / 10f / 20f）的场景中仅给单帧写入关键帧、在分镜帧上删除关键帧（含 `Alt+I`）或在两分镜之间的非分镜帧（如第 5 帧）首次为无通道属性打帧 THEN 服务端返回 200 成功持久化而非 400 `details.missing`，且 OpenAPI / `httpapi` 不再包含 `CreativeShotKeysDetails` / `ShotKeysError`；非分镜帧首次打帧**仅生成第 5 帧一个关键帧**，第 0/10 帧按端点规则均求得新值；联动挪动分镜仅搬移源帧已有直接关键帧（覆盖目标帧该通道原有自由键），源帧无直接键的纯插值通道不补键而在新帧重新采样（保留目标帧自由键）；非法通道/帧号/超 1000 或 20000 键仍按契约返回 400 / 413。
- **AC-2（分镜隔离「只改镜头 2」、助手全局拒写、历史大写颜色与编辑器 `I` 入口）**：
  1. WHEN 场景含 3 个已命名分镜（0f / 30f / 60f），聚光灯光锥角无通道同为 `42°`（或已有其他帧自由关键帧）且灯光含合法历史大写颜色 `#AABBCC` THEN 助手 `edit_scene(shot=shot2)` 与前端自动打帧开/关 + `I` 修改第 2 镜后，三镜光锥角严格为 **`42° / 60° / 42°`**，第 1/3 镜保留 `#AABBCC` 原样且 `EvaluateAt` 快照与 `Fingerprint` 逐字节不变；
  2. WHEN 助手 `edit_scene(shot=shot2)` 在同一次修改中既调第 2 镜灯强又改动全局字段（如 `light.cast_shadow: false`、`sky.kind` 切换或 `render.engine` 切换）THEN 整批被 400 拒绝并指出字段与全局修改入口，场景修订号、灯强与阴影均保持原值；若仅原样回传未改动的全局字段则忽略并正常写入分镜关键帧；
  3. WHEN 摄影师在真实编辑器入口下处于空选区、停在「环境」属性页签并关闭自动关键帧，调整太阳高度后按 `I`，随后切镜并模拟刷新（重读并求值）THEN 场景级 `environment.sky.sun_elevation_deg` 通道写入成功且仅修改当前分镜，其余分镜保持原太阳高度。
- **AC-3（5 档插值、跨端完整求值快照一致与零漂移）**：WHEN Go `EvaluateAt` 与 TS `evaluateAt` 执行新版共用测试向量 `keyframe_eval.json`（涵盖 5 档缓动、`color` 含 `#AABBCC` 命中保留与插值小写输出、`time_hhmm`、场景级 `environment.*`/`render.*`、`fog.far <= fog.near` 钳位 `near + 0.001` 与 `light.*`）THEN 双端逐项通过（数值容差 `1e-9`，`color`/`time_hhmm` 精确相等），且完整求值输出均明确剥离 `timeline`、`scene.animation` 与全部 `objects[].animation`，输入快照不被改写，`make generate-check` 零漂移。
- **AC-4（类型/天空/雾兼容校验与同批原子清理）**：WHEN 为不兼容灯光类型（如点光写 `light.angle`）、越界值（如聚光 `light.intensity = 1480 > 1000`）、不兼容天空类型或无雾场景写入通道，或在切换 `light.type`/`sky.kind`/关雾时未同批 `animation.clear` 旧通道 THEN 服务端返回 400 并指出路径；AND WHEN 在同一条 `update_objects` / `set_environment` 带 `animation.clear` 切换类型或关雾（含前端 `routeEdit` 自动附带清理）THEN 单次修订原子成功。
- **AC-5（`timeline` 只读依赖双标签页并发、播放区间、按单元隔离恢复与时间线单元名）**：
  1. WHEN 标签页 A 在修订 5 为第 30 帧的分镜 2 准备无通道灯强隔离写入（携带 `marker_id` 与 `expected.timeline = "5"`），标签页 B 先将分镜 2 移到第 40 帧（仅推进 `timeline` 到修订 6）THEN A 的旧请求在提交事务内因 `timeline` 只读依赖返回 409 `conflicts:[{unit:"timeline"}]`，不会把关键帧写到过期第 30 帧；A 自动重读修订 6 并按分镜 2 新位置（第 40 帧）重算后写入成功，且回执 `changed_units` 与 `RunChanges` **不包含 `timeline`**，`unit_revs.timeline` 仍为 `"6"`；若 B 删除了分镜 2 则 A 进入冲突提示而非落盘错帧；自由帧写入不带 `marker_id`，不受 `timeline` 变更阻塞；
  2. WHEN 提交 `set_timeline` 设置或 `null` 清除 `range`（非法 `start >= end` 返回 400），且分别修改 `environment.*` 与 `render.*` 通道后仅对 `environment` 执行 `restore_units` 及前端 `UndoStack` 撤销 THEN 仅 `environment` 及其 `environment.*` 通道回退，`render` 及其 `render.*` 通道不受影响；
  3. WHEN 助手修改分镜后查询 `RunChanges` THEN `timeline` 单元条目返回中文名「时间线」。
- **AC-6（助手自由过渡与存量兼容）**：WHEN 助手不带 `shot` 通过 `update_objects`/`set_environment`/`set_render` 的 `animation`（`set` 含 5 档 `interp`、`delete`、`clear`）写入自由帧过渡动画 THEN 写入成功并正确求值；AND WHEN 解码不含 `scene.animation`、`timeline.range`、仅含 `linear`/`constant` 或含大写 `#AABBCC` 颜色的存量旧快照 THEN 读取、求值与既有渲染指纹 100% 不变。

## Impact

- **后端**：`backend/internal/creativescene/`、`backend/internal/creativeagent/`、`backend/internal/platform/httpapi/`、`backend/internal/shootplanning/httpcontract/`（仅生成物同步）
- **OpenAPI 与代码生成**：`api/openapi.yaml` 及 `make generate` 产出的 Go/TS/JSON 生成物
- **前端**：`frontend/src/creative-scene/{api.ts,SceneEditor.tsx,Viewport.tsx,modelEdits.ts,timeline/*,state/*,objects/SceneObjects.tsx,host/*,render/engines.ts}` 及对应前端时间线单元测试与 e2e 桩
- **共享契约**：完整交付父 Epic 绑定的 `patterns: 关键帧求值`、`data: 场景时间线`、`api: 场景时间线命令`（随 Epic v2 修订一并固化 `marker_id` 只读依赖、历史颜色保留与联动挪镜规则）；不修改 `architecture: 场景模块` 与 `api: 助手场景工具的输入与写入结果`
- **Living Spec**：更新 `.lti/specs/creative/scene/spec.md` 中 `分镜与关键帧` 与 `助手按分镜搭镜头`

## Risk Notes

- **并发与读依赖隔离（`concurrency`）**：`scene.animation` 复用既有 `environment`/`render` 单元；分镜隔离写入的 `animation.marker_id` 借 `sceneType.Touched` 注入 `timeline` 只读校验而不将其写入 `Changes.Changed`/`Annotated`/`Removed`。前端 `intents.ts` 必须严格拆分「用于 `expected` 的依赖单元」与「会推进修订号的 `changedUnits`」，防止连续本地分镜编辑把 `expected.timeline` 误挂到 `{after: 上一条只读依赖 intent}` 上导致假冲突；`sync.ts` 仅对单次 `timeline`-only 409 做自动重读重算（沿用 `this.rebased` 最多自动重试一次，防止死循环）。
- **历史颜色与指纹兼容（`broad-impact`）**：历史快照允许 `#AABBCC` 大写十六进制；关键帧存储必须与基础颜色字段一致保留原样，仅在两键之间插值时格式化为小写 `#rrggbb`，防止 AC-2 与 AC-6 相互冲突。
- **跨端 `EvaluatedScene` 类型收敛**：TS `evaluateAt` 剥离 `timeline` 后返回 `EvaluatedScene = Omit<Scene, 'timeline' | 'animation'>`；因 TS 结构子类型中 `Scene` 天然可赋给 `EvaluatedScene`，渲染侧消费方（`Viewport` / `SceneObjects` / `host/*` / `modelEdits` / `render/engines`）只需放宽参数类型为 `EvaluatedScene` 即可零破坏通过严格编译。
