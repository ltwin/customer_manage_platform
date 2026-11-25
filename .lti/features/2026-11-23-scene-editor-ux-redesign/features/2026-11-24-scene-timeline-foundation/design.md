# Change 详细设计：scene-timeline-foundation

## 继承的设计

- 继承 [Epic: scene-editor-ux-redesign](../../design.md)（全部共享不变量 **U1–U5** 及技术选型）与 [Epic 目标契约](../../contracts.md)：
  - 交付契约映射：`patterns: MODIFY 关键帧求值`、`data: MODIFY 场景时间线`、`api: MODIFY 场景时间线命令`。
  - 不重复定义 Epic 已锁定的数据结构、API 外形与求值公式，本设计仅补充代码级内部结构、算法边界、模块协作与挂载点。
- 沿用 `.lti/contracts/architecture.md`「场景模块」既定包边界（不新增包、不改变依赖方向），不改动 `creativedocument` 核心引擎，不触及 `scene-traced-lighting` 与 `scene-agent-modeling` 持有的契约。

## 领域模型与业务规则

在 Epic 共享不变量 U1–U5 下，本子项明确以下内部类型与规则落地：

1. **`channels.json` 唯一真源扩展形态**：
   - 在现有对象通道条目基础上，增加可选字段：
     - `scope?: "object" | "scene"`（缺省 `"object"`，场景级通道显式写 `"scene"`）；
     - `unit`: 对象级为 `"placement" | "content"`，场景级为 `"environment" | "render"`；
     - `light_types?: ("directional" | "point" | "spot" | "area")[]`（灯光通道声明兼容灯光类型）；
     - `sky_kinds?: ("procedural" | "physical")[]`（天空通道声明兼容天空类型）；
     - `requires_fog?: boolean`（雾通道要求 `environment.fog != null`）；
     - `sample`: `"number" | "vector" | "quaternion" | "color" | "time_hhmm" | "discrete"`。
   - Go 启动 `init`（`loadChannels`）校验 `channels.json` 与 `channelFields`、`sceneChannelFields`、`boneTemplates` 严格一一对应，防止遗漏映射。
2. **Go 内部模型增量（`model.go` / `ops.go`）**：
   - `Scene` 与 `persistedScene` 同步增加 `Animation map[string]Channel json:"animation,omitempty"`（避免 `encodeScene` 丢弃 `scene.animation`）。
   - `Timeline` 增加 `Range *FrameRange json:"range,omitempty"`，`type FrameRange struct { Start int json:"start"; End int json:"end" }`。
   - `timelinePatch` 增加 `Range json.RawMessage json:"range,omitempty" nullable:"true"`，精确区分「未传（保持）」「`null`（清除）」「`{start, end}`（写入）」。
   - `animationPatch` 增加可选 `MarkerID string json:"marker_id,omitempty"`（`^smk_[A-Za-z0-9_-]{21}$`），用于分镜隔离写入声明 `timeline` 只读依赖（见关键机制 §3）。
   - `setEnvironmentOp` 的 `Environment` 改为 `*Environment` 并增 `Animation *animationPatch`；`setRenderOp` 的 `Render` 改为 `*renderPatch` 并增 `Animation *animationPatch`；两者解码均校验至少携带本体或 `animation` 之一。
3. **历史颜色表示兼容与单帧范围校验**：
   - `sampleColor` 关键帧校验沿用既有 `colorPattern`（`^#[0-9a-fA-F]{6}$`），**存储时原样保留合法大小写（不强制转小写）**，与基础颜色字段（`Light.Color` / `Ambient.Color` / `Fog.Color`）保持一致。
   - 求值时：命中关键帧、端点外推或 `constant` 保持直接返回所存字符串（因此历史 `#AABBCC` 场景经分镜隔离锚定后，其他分镜的 `EvaluateAt` 与 `Fingerprint` 逐字节不变）；仅当帧号严格落在两关键帧之间且按非 `constant` 模式插值时，大小写不敏感解析 RGB 并确定性输出小写 `#rrggbb`。
   - `sampleTimeHHMM` 关键帧校验匹配 `localTimePattern`（`00:00`…`23:59`）。
   - `environment.fog.near` / `environment.fog.far` 独立校验 `finite(v) && v > 0`（因两条通道独立打帧，允许单通道在静态校验期独立设置）；求值期由 U5 确定性钳位 `far = near + 0.001`。
   - 其余场景与灯光通道复用既有 `validateLight` / `validateEnvironment` / `validateRender` 边界规则，保证基础值与关键帧值域只有一份真源。
4. **前端场景级寻址与纯求值快照类型（`api.ts` / `channels.ts` / `evaluate.ts`）**：
   - `PathValues` 沿用 `Record<string, Record<string, unknown>>`，新增常量 `SCENE_TARGET = "__scene__"` 存放场景级通道的 `unkeyed` / `baseline`（与 `sobj_*` 物件 ID 空间天然不相交）。
   - 导出纯求值快照类型 `export type EvaluatedScene = Omit<Scene, "timeline" | "animation">`（含结构子类型兼容：已有 `Scene` 仍可赋给 `EvaluatedScene`）。`evaluateAt(scene, frame): EvaluatedScene` 严格剥离 `timeline`、`scene.animation` 与每个 `objects[i].animation`，与 Go `EvaluateAt` 产出的 JSON 形态完全一致；面板与分镜操作统一从存储快照 `stored` / `s.view.scene` 读取时间线元数据。

## 模块职责与协作

```text
OpenAPI / channels.json / keyframe_eval_gen.py
   │ (make generate 同步生成物)
   ├──► Go 后端 (creativescene)
   │     · channels.go  : 通道目录 + 5档interp + 兼容校验 + 保留颜色原样 (删除P8 checkShotKeys)
   │     · evaluate.go  : 5档缓动 + color/time_hhmm + 场景级与灯光求值 + fog钳位 + 剥离timeline/animation
   │     · model.go/ops.go/type.go : Scene.Animation, Timeline.Range, AnimationPatch.MarkerID(timeline只读依赖), set_env/set_render animation
   │     · restore.go / view.go    : environment/render 单元按前缀隔离恢复与 unitView 同步
   │     · run_changes.go          : unitLabels 补齐 timeline="时间线"（只读依赖不入改动清单）
   │     · agent.go / agent_shots.go : read_scene 增 scene animated; edit_scene 分镜隔离/全局变更整批拒写/timeline基线冲突/自由过渡
   ├──► Go 接入层 (httpapi / creativeagent)
   │     · httpapi/creative_documents.go : 移除 ShotKeysError 映射
   │     · creativeagent/scene_tools.go + scene_tool_schema.go : 更新工具描述与 animation schema
   └──► TS 前端 (creative-scene)
         · api.ts               : 导出 FrameRange / KeyInterp / SceneAnimation / EvaluatedScene
         · timeline/channels.ts : 灯光 + 11条场景通道定义、兼容判断、基础值读写、SCENE_TARGET
         · timeline/evaluate.ts : 与 Go 同构的 5档缓动 / color / time_hhmm / 剥离 timeline+animation 的 EvaluatedScene / fog钳位
         · timeline/keys.ts     : isolateShotKeys(分镜帧) vs 单帧落键(非分镜帧) + marker_id + resolveKeyTargets + rebaseShotEdit + 联动挪镜 + 自动清理不兼容通道
         · state/{apply,intents,sync,undo}.ts : 新op投影、expectedUnits vs changedUnits、ShotEdit折叠、timeline-only 409 重读重算、sceneChannels按单元撤销
         · SceneEditor.tsx + 渲染消费方 : 真实编辑器 I/Alt+I 场景目标解析与 export unkeyed 适配；Viewport/SceneObjects/host/* 接受 EvaluatedScene
```

## 关键机制

### 1. 双作用域落键与确定性分镜隔离算法（`isolateShotKeys`，Go `agent_shots.go` 与 TS `keys.ts` 同构）

- **作用域判定**：
  - **分镜隔离作用域**：助手 `edit_scene(shot=S)`，以及编辑器在**当前帧命中已命名分镜（`shot = markers.find(m => m.frame === frame)`）**时经 `autoKey` / `insertKeys` / `onlyInShot` 写入。调用 `isolateShotKeys` 并在生成的 `AnimationPatch` 写入 `marker_id: shot.id`。
  - **自由过渡作用域**：编辑器在**非分镜帧（`!shot`）**经 `autoKey` / `insertKeys` 首次或再次打帧、Dope Sheet 自由编辑/删帧，以及助手不带 `shot` 经 `animation` 写过渡。**不补分镜锚点、不写 `marker_id`**（仅写 `frame` 单帧；若关闭自动关键帧修改无通道属性后在同一非分镜帧按 `I`，仍将基础值恢复为 `baseline`，使 `autoKey=on` 与 `autoKey=off+I` 产出完全一致的快照，端点外推规则自然作用于未锚定分镜）。
- **`isolateShotKeys` 不动点算法**（输入：`beforeKeys`、`baseVal`、`sample`、`markers`、`targetFrame`、`newVal`、`interp`）：
  1. 对每个其他分镜 `m`（`m.frame != targetFrame`），记录写入前求值 `before[m.frame] = evalChannel(beforeKeys, baseVal, sample, m.frame)`（无通道时即原 `baseVal`，颜色原样保留如 `#AABBCC`）；
  2. 生成候选轨 `afterKeys = upsertKey(beforeKeys, { frame: targetFrame, value: newVal, interp })`；
  3. 迭代不动点检查（最多 `len(markers)` 轮，实测 ≤ 2 轮）：
     - 遍历所有其他分镜 `m`，计算 `now = evalChannel(afterKeys, baseVal, sample, m.frame)`；
     - 按精确存储值比较（颜色字符串区分大小写，保证 `#AABBCC` 与 `#aabbcc` 视作差异）：若 `!sameStoredValue(now, before[m.frame])`，插入 `{ frame: m.frame, value: before[m.frame], interp: defaultInterp(sample) }`；
     - 本轮零新增锚点即退出。
- **不变量保证**：
  - 退出时严格满足 `∀ m ≠ S, evalChannel(afterKeys, baseVal, sample, m.frame) === before[m.frame]`（包含大小写完全一致，保障 `EvaluateAt` 与 `Fingerprint` 逐字节不变）；
  - 无通道首次打帧时，基础值严格回写/保留为 `baseVal`（修改前值）；
  - 典型案例：三镜 `0f / 30f / 60f` 聚光灯光锥原为 `42°`、灯色 `#AABBCC`，在 `30f` 写 `60°` / `#ffd29b` → 锚定 `0f` 与 `60f` 为 `42°` / `#AABBCC`，三镜求值严格为 `42° / 60° / 42°` 且第 1/3 镜指纹逐字节不变；若此前仅在 `10f` 有自由关键帧 `42°`，在 `30f` 写 `60°` → 仅补锚 `60f = 42°`（`0f` 由 `10f` 外推不变）。

### 2. 助手 `edit_scene` 双作用域路由与联动挪镜规则（`agent_shots.go`）

| 请求形态 | 允许的操作 | 路由与校验行为 |
|---|---|---|
| 含 `add_shot` / `update_shot` / `remove_shot` | 分镜结构操作 + 其他非 `shot`/非 `animation` 操作 | 禁止与 `shot`、`only_in_shot` 或 `animation` 混用；`shotWork` 同时同步对象通道与场景级 `scene.animation`（新建取基础值、复制取源分镜采样值；**联动挪动 `update_shot` 仅搬移源帧已存在的直接关键帧并替换目标帧该通道原有自由键，源帧无直接关键帧的纯插值通道不补造键、在新帧按求值规则重采样且保留目标帧自由键**；删除仅删源帧已有直接关键帧） |
| 带 `shot = S` | `update_objects`（仅可动画字段）、`set_environment`（仅 8 个可动画环境字段）、`set_render`（仅 3 个可动画曝光字段）、`add_objects`（**必须**带 `only_in_shot: true`） | ① 禁止同时写 `animation`；② **严格全局防泄漏校验**：拒绝 `remove_objects`、`reparent_objects`、`set_instance_model`、`derive_model` 及未带 `only_in_shot: true` 的 `add_objects`；对 `update_objects` / `set_environment` / `set_render` 中出现的不可动画全局字段（如 `light.cast_shadow`、`light.type`、`sky.kind`、`sky.turbidity`、开关 `fog`、`render.engine`、`render.mode`、`name`、`material_slots`、`camera.label` 等），**先与当前存储值做实际 diff**：整块输入里原样回传的未变字段自动剥离忽略，凡真正改变任一全局字段则**整批返回 400** 并点名字段与「请不带 shot 单独提交全局修改」指引（修订号与所有属性原封不动）；③ 实际变化的可动画字段走 `isolateShotKeys` 转为携带 `marker_id: S` 的 `animation.set` 并剥离对应基础字段；④ `AgentEditInTx` 将 `unitTimeline` 纳入 `checkBaseline`（并在 `describeConflict` 补齐 `unitTimeline` 的 `timelineView`），不把 `timeline` 计入 `changed_units` 或 `RunChanges` |
| 不带 `shot`，含 `animation` | `update_objects` / `set_environment` / `set_render` 携带 `clear` / `delete` / `set`（5 档 `interp`） | **自由关键帧 / 修改过渡**作用域，不补分镜锚点、不带 `marker_id`，透传命令层校验落盘；基础值若改动未在本批 `clear` 的已动画路径仍由 `refuseKeyedBaseWrites` 拒绝 |
| 不带 `shot`，不含 `animation` | 常规布景修改 | `refuseKeyedBaseWrites` 扩展覆盖对象 `light.*` 通道与场景级 `scene.animation` 通道 |

### 3. `timeline` 只读依赖并发保护（端到端，不改 `creativedocument` 核心）

- **协议层（`AnimationPatch.marker_id`）**：
  - 仅分镜隔离写入（编辑器命中分镜帧的 `autoKey` / `insertKeys` / `onlyInShot`、助手 `edit_scene(shot=S)`）携带 `marker_id: smk_...`；自由帧写入省略该字段，继续只校验被写属性单元。
- **后端事务校验（`ops.go` / `type.go`）**：
  1. `sceneType.Touched`：先收集全部写操作涉及单元（保留同单元重复写报错）；若批内任意操作带 `animation.marker_id != ""` 且写单元不含 `unitTimeline`，在 `touched` 末尾**追加一次 `unitTimeline`**。
  2. `creativedocument.checkExpected`（既有逻辑，零改动）：在文档行锁内校验 `expected["timeline"] == cur.UnitRevs["timeline"]`；过期即返 409 `creative_document_conflict`（`conflicts: [{unit: "timeline", expected_rev, current_rev}]`），缺少 `expected["timeline"]` 返 400。
  3. `sceneType.Apply`：若同批混有 `set_timeline` 与 `animation.marker_id` 返 400；否则校验每个 `marker_id` 存在于当前 `s.Timeline.Markers` 且该 `animation.set` 含 `marker.Frame`（不存在或不匹配返 400）。**`Apply` 不修改 `s.Timeline`，也不将 `unitTimeline` 加入 `c.changed` / `c.annotated` / `c.removed`**。
  4. `creativedocument.checkChanges` & `persist`（既有逻辑，零改动）：`unitTimeline` 在 `touched`（允许集合）内但不在 `Changes` 内，合法通过；`unit_revs.timeline` **不推进**，`changed_units` / `annotated_units` / `removed_units` / 历史行 / `RunChanges` **均不含 `timeline`**。
- **前端队列与冲突重算（`intents.ts` / `sync.ts` / `keys.ts`）**：
  1. `intents.ts` 将 `touchedUnits` 细分为：
     - `writtenUnits(op, state)`：真实被修改的单元 → 供 `changedUnits`、`UndoStack` 与队列内 `{after}` 依赖链使用（**不含只读 `timeline`**，防止连续两次本地分镜隔离编辑互相把 `expected.timeline` 挂成 `{after}` 导致预期版本错配）；
     - `expectedUnits(op, state)`：`writtenUnits` ∪（若任一操作含 `animation.marker_id` 则并入 `timeline`）→ 供 `sync.ts` 构造 `intent.expected`。
  2. `Intent` 增加可选 `shotEdit?: ShotEdit`（记录 `{ markerID, kind: "key" | "only_in_shot", entries }`，类似既有 `inverse` 字段）；`enqueue` 折叠同 `merge` 键连续编辑时要求两侧 `marker_id` 一致并合并 `shotEdit`（保留更早 `before`、取最新 `value`）且保留更早的 `expected.timeline`。
  3. `sync.ts` `conflict(intent, f)`：当 409 冲突单元**仅为 `["timeline"]`**、且 `intent.shotEdit` 存在、且 `!this.rebased.has(intent.id)` 时（与 `rebaseAdds` / `rebaseReparents` 同构）：
     - 标记 `rebased.add(intent.id)`，执行 `doc = await transport.read(documentID)` 并 `this.rebase(doc)`；
     - 校验 `intent` 写入的属性单元在 `doc.unit_revs` 中未变，且 `markerID` 仍存在于 `doc.scene.timeline.markers`；
     - 调用 `rebaseShotEdit(doc.scene, intent)` 按分镜新帧号和新分镜列表重算 `isolateShotKeys`（或 `onlyInShot`），更新 `expected.timeline = doc.unit_revs.timeline ?? null` 后重新入队发送；
     - 若目标分镜已被删除或属性单元也已变，降级调用 `this.reject(intent, 'conflict', ...)` 弹出冲突提示（`conflictMessage` 对 `timeline` 给出「分镜刚被其他人修改」文案）。

### 4. `set_environment` / `set_render` 同单元原子语义、前端队列折叠与按单元恢复

- **后端执行顺序（`ops.go`）**：
  - `set_environment`：若携带 `environment` 先执行 `completeSky` 并替换 `s.Environment`，再执行 `animation.applyScene(&s, unitEnvironment)`；
  - `set_render`：若携带 `render` 先按键合并 `s.Render`，再执行 `animation.applyScene(&s, unitRender)`；
  - 随后在 `Validate(s)` 中校验全部剩余通道与最终 `sky.kind` / `fog` 的兼容性，确保「切换天空类型或关雾 + 同批 `animation.clear` 旧通道」在单次原子修订内完成。
- **前端 `intents.ts` 队列折叠保护**：
  - `onlySetting` 合并相邻同 `merge` 键的 `set_environment` / `set_render` 时，沿用 `update_objects` 的 `foldable` 约束：仅当两者均不含 `animation.clear`、不含 `animation.delete` 且 `marker_id` 一致时才允许折叠（折叠时按 `(path, frame)` 合并 `animation.set`、后写覆盖先写），防止 `set` 后接 `clear` 被重排。
- **按单元恢复隔离（`restore.go` & `undo.ts`）**：
  - 后端 `restoreUnits` 恢复 `environment` 时调用 `restoreSceneChannels(&next, old, unitEnvironment)`，保留 `cur` 中所有 `render.*` 通道；恢复 `render` 时对称保留所有 `environment.*` 通道；
  - 前端 `ProjectionPatch` 增 `sceneChannels?: { environment?: Animation; render?: Animation }`，`undo.ts` `patchFor` 捕获对应单元的场景通道，`applyPatch` 按单元替换，保证前端撤销/重做即时投影与服务端 `restore_units` 回执完全一致。

### 5. `EvaluateAt` / `evaluateAt` 跨端严格一致与完整快照剥离

- **Go `EvaluateAt(s, frame)`**：
  - 清空 `s.Timeline`；
  - 若 `len(s.Animation) > 0`：深拷可被通道改写的指针子结构（`s.Environment.Sky` 被写指针字段、`s.Environment.Fog` 指针），逐通道采样写回 `s.Environment` / `s.Render`，然后清空 `s.Animation`；若 `s.Environment.Fog != nil && s.Environment.Fog.Far <= s.Environment.Fog.Near`，钳位 `s.Environment.Fog.Far = s.Environment.Fog.Near + 0.001`；
  - 遍历 `s.Objects` 时，若存在 `o.Animation`，复制 `*o.Light` / `*o.Camera` / `o.Pose` 后写回通道值并清空 `o.Animation`，保证输入快照零突变。
- **TS `evaluateAt(scene, frame): EvaluatedScene`**：
  - 总是剥离顶层 `timeline` 与 `animation`，以及每个物件的 `animation`（无通道物件若自身不含 `animation` 键仍复原引用保持 React 记忆化性能；输出对象恒满足 `!('timeline' in out) && !('animation' in out) && out.objects.every(o => !('animation' in o))`）；
  - 与 Go 完全对称求值 `scene.animation`（含 `fog.far <= fog.near` → `near + 0.001` 钳位）与 `light.*` 通道；
  - `withUnkeyedScene(scene: EvaluatedScene, unkeyed: PathValues): EvaluatedScene` 叠加物件与 `SCENE_TARGET` 未记录值，并对 `fog` 同样施加安全钳位；
  - 渲染侧消费方（`Viewport.tsx`、`SceneObjects.tsx`、`host/{exportShots,framing,loadModels,render}.ts`、`host/ShotScene.tsx`、`modelEdits.ts`、`render/engines.ts`、`SceneEditor.tsx` `focusOf`）统一接受 `EvaluatedScene`；面板与分镜操作继续直接从存储快照读取 `timeline`；
  - `keyframe_eval_gen.py` 的 `scene_cases` 产出完整预期求值快照 `{ environment, render, objects }`，Go 与 TS 测试均做完整结构比对并显式断言 `timeline`、顶层 `animation` 与所有 `objects[].animation` 均已剥离。

### 6. 真实编辑器场景级 `I` / `Alt+I` 入口与类型切换自动清理（`keys.ts` / `SceneEditor.tsx`）

- **`resolveKeyTargets(scene, selected, propertiesTab, unkeyed, baseline)`**（纯函数，放 `timeline/keys.ts` 便于单测并由 `SceneEditor.tsx` 直接调用）：
  - **按 `I`（`insert-keyframe`，非姿态模式）**：
    1. 若 `propertiesTab === "environment"`：目标为 `SCENE_TARGET`，路径取当前 `unkeyed[SCENE_TARGET]` / `baseline[SCENE_TARGET]` 中的 `environment.*` 变更路径；若无变更则取当前兼容的可动画 `environment.*` 路径；
    2. 若 `propertiesTab === "render"`：目标为 `SCENE_TARGET`，路径取 `render.*` 变更路径；若无变更则取当前生效的曝光路径（非物理天空为 `render.exposure_ev`，物理天空手动为 `render.exposure_ev100`、环境测光为 `render.exposure_compensation`）；
    3. 若 `propertiesTab === "object"`：有选中物件时仍作用于 `selected`（含灯光物件 `light.*` 变更路径）；空选区时若 `SCENE_TARGET` 有待记录变更则作用于 `SCENE_TARGET` 对应变更路径，否则提示「先选中物件，或切到环境/渲染面板再按 I」。
  - **按 `Alt+I`（`delete-keyframe`，非姿态模式）**：
    - `propertiesTab === "environment"` 删除当前帧 `environment.*` 关键帧；`propertiesTab === "render"` 删除当前帧 `render.*` 关键帧；`propertiesTab === "object"` 删除选中物件当前帧关键帧（支持任意帧，含分镜帧）。
  - **导出前未记录提示与确认（`SceneEditor.tsx`）**：
    - `ExportDialog` 的 `unkeyed` 文案区分 `id === SCENE_TARGET`（显示「场景的`<中文通道名>`」）；
    - `startExport` 选「插入关键帧后导出」时，`insertKeys` 同时处理物件 ID 与 `SCENE_TARGET`，单批原子提交 `update_objects` + `set_environment` + `set_render`。
  - **类型切换自动清理不兼容通道（`routeEdit`）**：
    - 当 `update_objects` 切换 `light.type` 或 `set_environment` 切换 `sky.kind` / 关闭 `fog` 时，`routeEdit` 自动筛出不再兼容的既有通道并附带进同条操作的 `animation.clear`（同时清理其 `unkeyed` / `baseline`），确保既有 `LightFields` 与 `EnvironmentPanel` 在含动画场景下切换类型原子成功不报 400。

## 局部设计与偏差

- **无对父 Epic 修订基线的偏差**（注：评审第 3/4/5 项已同步反映到父 Epic `contracts.md` 与 `design.md` 草稿，待 Owner 批准 `lti epic revise` 升至 v2 后重新绑定本子项）。
- **新增局部设计决定**：
  1. `deleteKeysAt` 解除分镜帧限制后，签名简化为直接返回 `SceneOperation[]`（不再返回 `null`），并支持 `SCENE_TARGET` / `deleteSceneKeysAt`；`moveShot` 增加可选 `linkKeys = true` 参数供子项 3 接入联动开关。
  2. 多帧未记录草稿池（`stashedUnkeyed`）的状态栏恢复 UI 归属子项 3（`scene-dope-sheet-playback`），本子项**不提前改写 `sceneStore.ts` 的 `atFrame` 切帧清理行为**，避免在无恢复提示 UI 时悄然改变当前编辑器行为或破坏既有 `creative-scene-timeline-editing.test.ts` 用例。

## 接口与数据契约

- **契约状态**：扩展并放宽 P8 校验、新增 `AnimationPatch.marker_id` 只读依赖守卫、明确保留历史颜色大小写及联动挪镜规则。
- 共享契约完整定义位于父 Epic [contracts.md](../../contracts.md)，通过 `epic bind --deliver` 绑定到本子项（结案时由 CLI 自动合入项目 `.lti/contracts/`）：
  - `patterns: MODIFY 关键帧求值`
  - `data: MODIFY 场景时间线`
  - `api: MODIFY 场景时间线命令`
- 无本子项独立新增契约，不创建子项 `contracts.md`。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/creativescene/channels.json` | 修改 | 新增 5 条灯光通道与 11 条场景级通道，补 `scope`、`light_types`、`sky_kinds`、`requires_fog` 及 `color`/`time_hhmm` 采样类型 |
| `backend/internal/creativescene/testdata/keyframe_eval_gen.py` | 修改 | 扩展 5 档缓动、`color`（含 `#AABBCC` 命中保留与插值小写）、`time_hhmm` 与完整求值输出 `scene_cases` |
| `backend/internal/creativescene/testdata/keyframe_eval.json` | 修改 | 由生成脚本重新生成的共用测试向量 |
| `backend/internal/creativescene/model.go` | 修改 | `Scene`/`persistedScene` 增 `Animation`、`Timeline` 增 `FrameRange`、`decodeScene` 补齐场景通道 `interp`、`Validate` 校验 `range` 与 `scene.animation` 及全场景 20000 键上限 |
| `backend/internal/creativescene/channels.go` | 修改 | 5 档插值、`sampleColor`（保留合法 `^#[0-9a-fA-F]{6}$` 原样）/`sampleTimeHHMM`、灯光与场景通道白名单及类型/天空/雾兼容校验、`sceneUnitChannels`；移除 P8 `shotScope`/`ShotKeyGap`/`ShotKeysError`/`checkShotKeys`/`shotKeyGaps` |
| `backend/internal/creativescene/evaluate.go` | 修改 | 5 档缓动、`color`（命中/端点/constant 原样、插值小写）/`time_hhmm` 采样、`EvaluateAt` 求值 `scene.animation`（含 `fog` 钳位）与 `light.*` 并剥离 `timeline`/`animation` |
| `backend/internal/creativescene/ops.go` | 修改 | `set_timeline` 支持 `range`（含 `null` 清除）；`set_environment`/`set_render` 支持可选 `animation` patch；`animationPatch` 增 `MarkerID` 校验（与 `set_timeline` 互斥、校验分镜存在与含目标帧、不推进 `unitTimeline`）；移除 `changeSet.keyed` |
| `backend/internal/creativescene/type.go` | 修改 | `Touched` 对含 `animation.marker_id` 的批次注入只读 `unitTimeline`（去重）；`Apply` 移除 `checkShotKeys` 调用 |
| `backend/internal/creativescene/restore.go` | 修改 | `restoreUnits` 通过 `restoreSceneChannels` 按单元隔离恢复 `environment.*` 与 `render.*` 通道 |
| `backend/internal/creativescene/view.go` | 修改 | `unitView` 请求 `environment`/`render` 时附带对应单元的 `scene.animation` 子集 |
| `backend/internal/creativescene/run_changes.go` | 修改 | `unitLabels` 补齐 `unitTimeline: "时间线"` |
| `backend/internal/creativescene/agent.go` | 修改 | `SceneRead` 移除 `ShotKeyGaps`、增场景级 `Animated`、`TimelineView` 增可选 `Range`；`writtenSky` 兼容仅含 `animation` 的 `set_environment`；`AgentEditInTx` 带 `shot` 时 `checkBaseline` 校验 `unitTimeline`、`describeConflict` 补 `unitTimeline` |
| `backend/internal/creativescene/agent_shots.go` | 修改 | 实现 `isolateShotKeys`（写入 `marker_id`）；`edit_scene(shot=S)` 严格全局 diff 拒写（忽略未变回传字段、拒绝真实改动全局字段与全局操作）；`shotWork` 同步场景通道并明确联动挪镜规则；放行不带 `shot` 的自由过渡写入；扩展 `refuseKeyedBaseWrites` |
| `backend/internal/platform/httpapi/creative_documents.go` | 修改 | 移除 `ShotKeysError` 分支与 `shotKeysDetails` |
| `backend/internal/platform/httpapi/creative_documents_test.go` | 修改 | 移除旧 P8 `details.missing` 400 断言，替换为自由关键帧 200 及 `marker_id` 过期 `timeline` 409 HTTP 校验 |
| `backend/internal/creativeagent/scene_tools.go` | 修改 | 更新 `read_scene` / `edit_scene` 工具说明（去 `shot_key_gaps`，增灯光/环境/曝光通道、5 档插值、分镜隔离禁改全局字段与自由过渡说明） |
| `backend/internal/creativeagent/scene_tool_schema.go` | 修改 | 扩展 `update_objects[].animation`、`set_environment.animation`、`set_render.animation` schema |
| `api/openapi.yaml` | 修改 | 扩展 `CreativeScene`、`CreativeSceneTimeline`、`CreativeSceneKey`、`CreativeSceneAnimationPatch`（加可选 `marker_id`）、`CreativeSceneSetTimeline`、`CreativeSceneSetEnvironment`、`CreativeSceneSetRender`，移除 `CreativeShotKeysDetails` 与 `CreativeShotKeyGap` |
| `backend/internal/platform/httpapi/api.gen.go` | 修改 | `make generate` 生成物同步 |
| `backend/internal/shootplanning/httpcontract/api.gen.go` | 修改 | `make generate` 生成物同步 |
| `backend/internal/creativecanvas/tool_schemas.gen.go` | 修改 | `make generate` 生成物同步（如 OpenAPI 改动触及） |
| `frontend/src/api/schema.d.ts` | 修改 | `make generate` 生成物同步 |
| `frontend/src/creative-scene/timeline/channels.gen.json` | 修改 | `make generate` 生成物同步 |
| `frontend/src/creative-scene/timeline/keyframe_eval.gen.json` | 修改 | `make generate` 生成物同步 |
| `frontend/src/creative-scene/api.ts` | 修改 | 导出 `FrameRange`、`KeyInterp`、`SceneAnimation`、`EvaluatedScene` 类型别名 |
| `frontend/src/creative-scene/timeline/channels.ts` | 修改 | 扩展 `light.*` 与 11 条 `scene.animation` 通道定义、兼容判断、基础值读写、`SCENE_TARGET` 与中文标签 |
| `frontend/src/creative-scene/timeline/evaluate.ts` | 修改 | 5 档缓动、`color`/`time_hhmm` 采样、`evaluateAt` 返回 `EvaluatedScene`（严格剥离 `timeline`、`scene.animation` 与 `objects[].animation`，含 `fog` 钳位）、`withUnkeyedScene` 叠加场景未记录值 |
| `frontend/src/creative-scene/timeline/keys.ts` | 修改 | 实现 TS 版 `isolateShotKeys`（分镜帧隔离+`marker_id`，非分镜帧单帧落键）、`resolveKeyTargets`、`rebaseShotEdit`、`moveShot` 联动开关与纯插值重采样、灯光与场景通道路由及切换类型自动清不兼容通道、解除 `deleteKeysAt` 分镜帧限制 |
| `frontend/src/creative-scene/state/apply.ts` | 修改 | `applyOp` 支持 `timeline.range` 与 `set_environment`/`set_render` 可选 `animation`；`ProjectionPatch`/`applyPatch` 支持 `sceneChannels`；保留颜色原样存储 |
| `frontend/src/creative-scene/state/intents.ts` | 修改 | 拆分 `writtenUnits`（供 `changedUnits`）与 `expectedUnits`（含只读 `timeline`）；`Intent` 增 `shotEdit`；`mergeUpdate`/`onlySetting` 折叠保护防重排 `clear`/`delete` 并保持 `marker_id` 与 `shotEdit` 一致 |
| `frontend/src/creative-scene/state/sync.ts` | 修改 | `edit` 按 `expectedUnits` 构造 `expected`；`conflict` 处理仅 `timeline` 409 时自动重读并调用 `rebaseShotEdit` 重算重试（目标分镜已删则报冲突提示） |
| `frontend/src/creative-scene/state/undo.ts` | 修改 | `patchFor` 捕获 `environment`/`render` 对应的 `sceneChannels` |
| `frontend/src/creative-scene/SceneEditor.tsx` | 修改 | 接入 `resolveKeyTargets` 打通空选区/环境/渲染页签按 `I` 与 `Alt+I` 真实入口、透传 `shotEdit` 给 `session.edit`、适配 `ExportDialog`/`startExport` 对 `SCENE_TARGET` 的展示与打帧、`focusOf` 接受 `EvaluatedScene` |
| `frontend/src/creative-scene/Viewport.tsx` | 修改 | 渲染入口 `scene` props 放宽为 `EvaluatedScene`（零行为变更） |
| `frontend/src/creative-scene/objects/SceneObjects.tsx` | 修改 | `scene` props 放宽为 `EvaluatedScene` |
| `frontend/src/creative-scene/modelEdits.ts` | 修改 | `withPreviews` 签名放宽为泛型/接受 `EvaluatedScene` |
| `frontend/src/creative-scene/render/engines.ts` | 修改 | `softShadowsIn` 参数放宽为 `EvaluatedScene` |
| `frontend/src/creative-scene/host/exportShots.ts` | 修改 | `shotSceneKey` 与内部 `Target.scene` 使用 `EvaluatedScene`（标记继续读自 `doc.scene.timeline`） |
| `frontend/src/creative-scene/host/framing.ts` | 修改 | `framingFor` / `cameraFraming` / `sceneBounds` / `presetFraming` 参数放宽为 `EvaluatedScene` |
| `frontend/src/creative-scene/host/loadModels.ts` | 修改 | `loadModels` 参数放宽为 `EvaluatedScene` |
| `frontend/src/creative-scene/host/render.ts` | 修改 | `setScene` / `shoot` / `holdImages` 参数放宽为 `EvaluatedScene` |
| `frontend/src/creative-scene/host/ShotScene.tsx` | 修改 | `Props.scene` 参数放宽为 `EvaluatedScene` |
| `backend/internal/creativescene/channels_test.go` | 修改 | 更新白名单用例并覆盖灯光/场景通道、5 档插值、`range`、保留大写颜色与兼容拒绝 |
| `backend/internal/creativescene/evaluate_test.go` | 修改 | 完整比对新版 `keyframe_eval.json`（含 `scene_cases` 三处元数据剥离断言与 `#AABBCC` 保留/插值小写）及基准测试 |
| `backend/internal/creativescene/timeline_test.go` | 修改 | 替换 P8 拒绝用例为自由关键帧通过用例，覆盖灯光/场景通道、类型切换同批 clear、`range`、`marker_id` 只读依赖 409 与 `changed_units` 不含 `timeline`、`restore_units` 场景通道隔离恢复 |
| `backend/internal/creativescene/agent_shots_test.go` | 修改 | 移除 `ShotKeyGaps` 断言；覆盖「只改镜头 2」灯光/环境/曝光隔离、历史 `#AABBCC` 镜头 1/3 指纹逐字节相等、带 `shot` 混写全局字段（`cast_shadow: false` / `sky.kind` / `render.engine`）整批拒绝而未变回传忽略、联动挪动纯插值分镜、只读依赖不进入 `RunChanges`、以及自由过渡写入 |
| `backend/internal/creativescene/run_changes_test.go` | 修改 | 验证实际修改时间线返回「时间线」，而仅带 `marker_id` 的只读依赖写入不出现时间线条目 |
| `backend/internal/creativescene/fingerprint_internal_test.go` | 修改 | 验证历史 `#AABBCC` 场景在隔离编辑其他分镜后镜头 1/3 指纹逐字节不变，及灯光/场景通道求值对指纹的精确影响 |
| `frontend/scripts/creative-scene-timeline.test.ts` | 修改 | 完整比对 `keyframe_eval.gen.json` 全部向量与 `scene_cases`，显式断言 `timeline`、`scene.animation`、`objects[].animation` 全部剥离 |
| `frontend/scripts/creative-scene-timeline-keys.test.ts` | 修改 | 移除 P8 强断言，覆盖非分镜帧单帧落键、`isolateShotKeys`（含 `42°/60°/42°`、历史 `#AABBCC`、已有自由帧）、联动挪镜纯插值重采样与目标帧自由键规则、自由删帧 |
| `frontend/scripts/creative-scene-timeline-editing.test.ts` | 修改 | 覆盖灯光/场景通道路由、切换类型自动清不兼容通道、空选区在「环境」页签关闭自动关键帧改太阳高度按 `I` 并切镜重载、以及 `resolveKeyTargets` |
| `frontend/scripts/creative-scene-timeline-state.test.ts` | 修改 | 覆盖双标签页并发挪镜（409 `timeline` 自动重读重算到新帧且 `changed_units` 不含 `timeline`、删镜交冲突提示）、自由帧不受 `timeline` 影响、`set_environment`/`set_render` 折叠与 `UndoStack` 场景通道隔离恢复 |
| `frontend/scripts/creative-scene-timeline-pose.test.ts` | 修改 | 移除旧 P8 `write()` 强断言（所有分镜帧必须有直接键），改为校验分镜隔离后其他分镜的骨骼求值保持原状 |
| `frontend/scripts/creative-scene.e2e.mjs` | 修改 | 测试桩 `SceneServer` 移除旧 P8 `shotKeyGaps` 400 校验，补充 `marker_id` 只读依赖校验与非 `changed_units` 行为 |

## 验证与交付

按 `AGENTS.md`「验证范式」串行执行受影响门禁（禁止并行跑重型容器测试与构建）：
1. **契约与生成物零漂移**：`make generate-check`
2. **后端定向测试**：
   - `make check-go PKG=./internal/creativescene/...`（覆盖自由关键帧、分镜隔离、`#AABBCC` 指纹不变、带 `shot` 混写全局字段整批拒绝、`marker_id` 只读依赖 409 与 `RunChanges` 不含 `timeline`、联动挪镜纯插值通道、`restore_units` 隔离与 `BenchmarkEvaluateAtLimits` < 5 ms）
   - `make check-go PKG=./internal/creativeagent/...`（校验 `scene_tools` 与 `scene_tool_schema` 编译与测试）
   - `make check-go PKG=./internal/platform/httpapi/...`（校验移除 `ShotKeysError` 后 HTTP 错误映射编译与测试）
3. **前端定向测试与类型构建**：
   - 跑全部前端单测（`make test-frontend`，实测 < 1s，含完整 `EvaluatedScene` 跨端向量比对、空选区「环境」页签按 `I`、双标签页并发 `timeline` 409 重读重算）
   - `cd frontend && npm run lint && npm run build` 核验全仓 TypeScript 严格模式（含 `EvaluatedScene` 全部消费方）与打包零错误
4. **合回 `develop` 前**：在主检出执行 `git merge --no-ff --no-commit` + `make check-merge`。
