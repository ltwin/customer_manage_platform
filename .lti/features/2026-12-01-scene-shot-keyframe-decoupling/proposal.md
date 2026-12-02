---
risk:
  factors:
    - contract-break
    - concurrency
    - broad-impact
behavior: changed
reads:
  - creative/scene
decisionsPending: false
---

## Why

当前 3D 场景编辑器虽已在底层放开自由关键帧，但编辑路由、分镜操作、导出逻辑与助手工具仍残留第一代静态分镜时代的多重强耦合（0 分镜时自动关键帧失灵、增删挪分镜擅自重置或删除关键帧、分镜帧暗箱补插锚点、无分镜无法导出非 0 帧），令时间线与分镜的业务关系反直觉且相互干扰。本变更将「时间线关键帧（纯动画数据）」与「分镜（绑定摄像机与时刻的高层业务书签）」彻底正交解耦，并支持当前帧建分镜、同帧多分镜、按任意帧导出与助手纯按帧精准改镜。

## What Changes

- **分镜纯化为「时刻 + 摄像机」业务书签，支持同帧多分镜（BREAKING）**：
  - `scene.timeline.markers[]` 取消帧号唯一限制，允许同一帧挂载多个分镜（例如同一动作瞬间的全景与特写双机位）；
  - 写入 `set_timeline` / `add_shot` / `update_shot` 时强制 `camera_object_id` 非空且指向场景内有效摄像机，无摄像机时前端提醒并拒绝创建、后端返回 `400 validation_failed`；事后删除已被绑定的摄像机时保留分镜记录并标记为「机位已删，需换绑」（删机位时给出温和提示，换绑前禁止导出或回看），同时无损兼容读取历史快照中的空机位分镜；
  - 移除 `AnimationPatch.marker_id` 及 `timeline` 只读依赖守卫，分镜列表与关键帧通道读写完全独立。
- **关键帧与本地草稿彻底脱离分镜耦合（BREAKING）**：
  - 解除前端 `routeEdit` 对 `markers.length` 的依赖：0 分镜与多分镜下「自动关键帧」、`I` / `Alt+I`、属性菱形、本地多帧草稿池与 Dope Sheet 行为 100% 一致；
  - 移除前端 `isolateShotKeys` 隐式补锚点、新建分镜重置动画通道、复制分镜拷贝关键帧、删除分镜连带删除关键帧、「分镜联动关键帧」（`linkShotKeys`）、草稿分镜绑定与 `detachedShot` 阻塞态，以及「只在当前分镜显示（`onlyInShot`）」；本地草稿桶仅按绝对帧号管理，任何分镜操作对关键帧零副作用。
- **时间线「当前帧建分镜」与「同帧多分镜」交互重构**：
  - 点击「新建分镜」默认落在**当前播放头所在帧**并自动绑定当前机位/选中摄像机（不再强跳至末镜 +10 帧），场景无摄像机时提示并拒绝；
  - 标尺分镜行单分镜呈紧凑书签（支持水平拖帧挪移，允许并入已有分镜的帧），同帧多分镜自动收束为带数量角标的聚合书签（零重叠），点击原地展开该帧分镜浮层支持切机位、重命名、换绑摄像机、内联改帧号、删除与同帧再建分镜；编辑器维护统一的当前分镜焦点（`activeMarkerID`）同步标尺、工具栏与「输出与导出」页签；播放态「随分镜切相机」遇到同帧多分镜时优先保持当前同帧机位，否则取帧内首个有效机位；
  - 时间线工具栏增设显式「插入关键帧」入口（与快捷键 `I` 共用同一上下文分派，含姿态模式选骨与待存姿态路径），底部折叠态紧凑播放条左右跳转改为「上一/下一关键帧」。
- **导出支持「按分镜批量导出」与「按当前帧 + 摄像机导出」**：
  - `POST /api/v1/creative/documents/{id}/scene-exports` 的 `shots[].camera_object_id` 与助手 `export_shots` 任务新增可选 `frame`（`0…100000`，省略缺省 `0`），画布导出图来源 `based_on` 与过时判断在 `marker_id` 为空时按 `based_on.frame`（历史无该字段节点按 `0`）求值计算 `v1:` 渲染指纹，指纹版本不升级、历史图零误报；
  - 前端导出对话框在无分镜时默认按「当前播放头帧 + 摄像机」导出（不再写死第 0 帧），有分镜时默认按分镜批量导出并支持一键切换至「导出当前帧（选摄像机）」。
- **AI 助手场景工具重构为「查分镜坐标 + 纯按帧写关键帧」（BREAKING）**：
  - `read_scene` 将 `shot` 参数替换为纯时间线 `frame` 参数（支持读取任意帧求值结果），`timeline.shots` 持续列出各分镜 `{id, name, frame, camera_object_id, camera_name}` 供助手定位分镜坐标，并在读物件详情与场景顶层动画时返回实际关键帧列表（帧号、值、插值）让助手看清时间线现状；
  - `edit_scene` 移除 `shot`、`only_in_shot`、`add_shot.copy_from`；`add_shot` / `update_shot` / `remove_shot` 纯化为仅修改分镜书签（`add_shot` 强制有效 `camera_object_id` 与显式 `frame`）；新增纯时间线参数 `frame`（可选整数）与 `preserve_frames`（可选整数帧号数组），传 `frame` 时将本批 `update_objects`（继续原生支持 `camera`/`pose`/`look_at`/`yaw_deg`/`light`）、`set_environment`、`set_render` 的可动画字段写入该帧关键帧，并由服务端按修改前求值结果锚定 `preserve_frames` 指定帧（完全不读 `timeline.markers`）；
  - `render_view`（支持 `camera_object_id + frame` 或便捷 `shot`）与 `export_shots`（支持 `camera_object_ids + frame` 或便捷 `shots`）作为只读消费层同时支持按帧与按分镜；同步更新工具说明与助手基础指令。
- **契约、OpenAPI 与 Living Spec 同步更新**：
  - 更新项目共享契约（`glossary`、`data`、`api`、`architecture`）、Living Spec（`creative/scene`）与 `api/openapi.yaml`，并经 `make generate` 同步 Go/TS 生成物。

## Acceptance Criteria

- **AC-1（0 分镜与多分镜关键帧行为完全一致）**：
  - WHEN 场景中不存在任何分镜，摄影师开启「自动关键帧」、将播放头移至第 15 帧并移动物件（或调整灯光/环境属性），随后关闭「自动关键帧」在第 30 帧修改已有通道属性、按 `Space` 播放再切回第 30 帧点击「记录本帧」
  - THEN 第 15 帧自动创建该属性通道并写入第 15 帧关键帧（不再退化为修改全局基础值）；关闭自动关键帧后的第 30 帧本地草稿在播放后无损还原且点击「记录本帧」立即持久化，整体行为与存在分镜时完全一致。
- **AC-2（分镜增删挪对关键帧与草稿零副作用）**：
  - GIVEN 物件位置在第 0 帧与第 30 帧有线性插值关键帧，灯光强度在第 10 帧有关键帧，第 10 帧挂有分镜 A 且存在第 10 帧的未记录草稿
  - WHEN 摄影师（或助手 `add_shot` / `update_shot` / `remove_shot`）在第 15 帧新建分镜 B、将分镜 A 拖至第 20 帧、再删除分镜 A，随后停在分镜 B（第 15 帧）移动物件并按 `I`
  - THEN 建、挪、删分镜均不新增、重置、搬移或删除任何 `animation` 通道与关键帧；在分镜 B 按 `I` 仅写入第 15 帧关键帧，不在其他分镜帧隐式补插锚点；删除第 10 帧分镜后，第 10 帧未记录草稿不受阻断且仍可直接点击「记录本帧」落盘。
- **AC-3（无摄像机拒绝建分镜与事后删机位保护）**：
  - WHEN 场景内不存在摄像机，摄影师点击「新建分镜」，或客户端/助手提交空 `camera_object_id` 或指向非摄像机/不存在物件的分镜写入
  - THEN 前端弹出明确提示并拒绝创建（不发出保存命令），后端返回 `400 validation_failed` 且不产生新修订；
  - AND WHEN 已绑定摄像机的分镜在后续编辑中其摄像机被删除，THEN 编辑器提示受影响分镜数量，保留该分镜记录并标记为「机位已删，需换绑」，且历史含空机位分镜的旧快照可正常读取，但在换绑有效摄像机前禁止按该分镜导出或回看。
- **AC-4（当前帧建分镜与同帧多分镜交互闭环）**：
  - GIVEN 场景有「全景机位」与「特写机位」2 台摄像机，播放头位于第 24 帧
  - WHEN 摄影师在第 24 帧先后创建绑定全景机位的「全景」分镜与绑定特写机位的「特写」分镜（或将另一帧单书签拖至第 24 帧并入），随后点击聚合书签切机位、重命名/换绑/内联改帧号/删除其中一条，并开启「随分镜切相机」播放经过第 24 帧
  - THEN 服务端持久化同帧两个分镜而不报帧号重复错误；标尺第 24 帧收束为单枚带数量角标的聚合书签且无文字遮挡，点击原地展开浮层可逐条切换机位与编辑且与工具栏/输出页共享唯一当前分镜选中态；播放经过第 24 帧时优先保持当前正在查看的同帧机位，否则切至帧内首个有效机位。
- **AC-5（按分镜导出、按当前帧摄像机导出与过时追踪）**：
  - GIVEN 物件在第 0 帧与第 25 帧均有独立位置关键帧且位置不同，播放头停在第 25 帧
  - WHEN 场景无分镜时摄影师直接打开导出，或在有分镜的场景中于导出弹窗切至「导出当前帧（选摄像机）」导出第 25 帧（以及助手调用 `export_shots` 传 `camera_object_ids` 与 `frame: 25`）
  - THEN 导出图按第 25 帧求值渲染并落位画布，节点 `based_on.frame = 25`、`marker_id = null`；之后仅改第 0 帧关键帧不触发该图过时，改第 25 帧画面立即显示「场景已更新」；历史无 `frame` 字段的旧摄像机导出图仍按第 0 帧算 `v1:` 指纹，过时状态零变化；机位已删分镜禁用勾选并标示需换绑（不妨碍导出其他有效分镜或切至当前帧导出有效摄像机），超 48 张图或全无可导出项时阻止导出并说明原因。
- **AC-6（AI 助手读分镜坐标与纯按帧精准改镜）**：
  - GIVEN 场景存在分镜 1（`frame: 10`，绑定 `cam_A`）与分镜 2（`frame: 30`，绑定 `cam_A`），人物与 `cam_A` 尚无动画通道
  - WHEN 助手调 `read_scene`（含按 `frame` 读帧及按 `object_ids` 读物件关键帧），随后调 `edit_scene(frame=10, preserve_frames=[30], operations=[update_objects(cam_A focal_mm=50, 人物奔跑 pose)])` 并调 `render_view(camera_object_id=cam_A, frame=10)`
  - THEN `cam_A` 焦距与人物骨骼在第 10 帧写入新关键帧、在第 30 帧自动锚定修改前原值，分镜 2 求值结果与渲染指纹逐字节不变，改动清单不包含 `timeline`（且前端助手面板可凭 `frame=10` 精确跳帧选骨定位）；若同帧挂有双机位分镜（如第 24 帧全景 `cam_A` 与特写 `cam_B`），`preserve_frames` 保护其他帧，同帧两镜各自机位参数独立而共享该帧人物与环境（当创作者明确要求只改其一且不影响同帧另一镜的共享属性时，助手先说明共享关系并询问同改或先将其中一镜挪帧）；
  - AND WHEN 助手传入已移除参数（`shot` / `only_in_shot` / `copy_from`）、显式传入 `"frame": null` / `"preserve_frames": null`、带 `frame` 提交全局结构操作或不可动画全局字段变更（如 `remove_objects` / 修改 `light.cast_shadow`）、或 `preserve_frames` 含非法帧号，THEN 整批返回 `creative_tool_refused` / 参数错误且场景不变；不传 `frame` 直接写已有通道属性的基础值且未同批 `clear` 时，仍报错提示改用 `frame` / `animation` 或先清除通道。
- **AC-7（命令校验、并发解耦与生成物一致性）**：
  - WHEN 客户端向 `POST /api/v1/creative/documents/{id}/commands` 提交已移除的 `animation.marker_id`
  - THEN 服务端返回 `400 validation_failed` 拒绝；跨标签页同时修改分镜列表（`timeline` 单元）与写入任意帧关键帧（物件/环境/渲染单元）互不冲突；`make generate-check` 零漂移，受影响前后端单测、集成测试与时间线浏览器 E2E 全部通过。

## Impact

- **代码**：
  - 后端：`backend/internal/creativescene/`（`channels.go`、`ops.go`、`type.go`、`agent.go`、`agent_shots.go`、`exports.go`、`fingerprint.go`、`jobs.go`、`jobs_complete.go` 及测试）、`backend/internal/creativecanvas/scene_exports.go`、`backend/internal/creativeagent/`（`scene_tool_schema.go`、`scene_tools.go`、`instructions/base.md` 及测试）、`backend/internal/platform/httpapi/`（生成物与测试）、`backend/internal/shootplanning/httpcontract/`（仅生成物同步）
  - 契约与代码生成：`api/openapi.yaml` 及 `make generate` 产出的 Go/TS 生成物
  - 前端：`frontend/src/creative-scene/`（`timeline/{keys.ts,dopeSheet.ts,TimelinePanel.tsx}`、`state/{sceneStore.ts,intents.ts,sync.ts,undo.ts,apply.ts}`、`pose/{shelfGesture.ts,PosePanel.tsx}`、`panels/{ExportDialog.tsx,OutputPanel.tsx,StatusBar.tsx,Properties.tsx}`、`host/{exportShots.ts,executor.ts}`、`input/keymap.ts`、`SceneEditor.tsx`、`scene.css`）、`frontend/src/creative-canvas/editor/agentScene.ts` 及前端单测与 E2E
- **契约**：
  - 共享契约：`glossary: 分镜`、`glossary: 关键帧通道`、`data: 场景时间线`、`data: 导出图来源`、`data: 场景客户端任务`、`api: 场景时间线命令`、`api: 导出分镜`、`api: 完成场景客户端任务`、`api: 助手场景工具的输入与写入结果`、`architecture: 场景模块`
  - Living Spec：`.lti/specs/creative/scene/spec.md`（`分镜与关键帧`、`导出分镜到画布`、`导出图提示场景已更新`、`助手按分镜搭镜头`、`助手提交局部场景修改`、`姿态模式`、`姿态架与姿态库`）
- **外部**：
  - 外部 MCP（`backend/internal/creativeagent/external.go`）目前仅暴露画布与资产只读工具，不暴露 `read_scene` / `edit_scene`，不受影响；
  - 存量场景快照（可能含空 `camera_object_id` 分镜）与存量画布导出图节点（无 `based_on.frame`）须保持 100% 读取与指纹兼容。

## Risk Notes

- **`contract-break`**：移除命令载荷中的 `AnimationPatch.marker_id`、`edit_scene` 的 `shot` / `only_in_shot` / `add_shot.copy_from`、`read_scene` 的 `shot` 参数，并将分镜写入时的 `camera_object_id` 收紧为必填有效摄像机；需前后端同版本上线，且解码层与过时判断层严格保留对历史快照空机位分镜及无 `frame` 导出图的向后兼容（不涉及数据库表迁移，指纹版本保持 `v1:`）。
- **`concurrency`**：移除 `animation.marker_id` 与 `timeline` 只读依赖后，须同步清理后端 `sceneType.Touched` 中的分镜只读校验分支以及前端 `intents.ts` / `sync.ts` 中 `timeline`-only 409 自动重算和 `sceneStore.ts` 的 `reconcileDrafts` 分镜锚定逻辑，防止残留分支引发假冲突或空引用。
- **`broad-impact`**：改动横跨 `creativescene`、`creativecanvas`、`creativeagent`、`httpapi` 与前端 3D 场景编辑器/画布助手定位多处核心模块；`scene-pose-library` 现已并入 `develop`，实施须保留 `frontend/src/creative-scene/timeline/keys.ts` 的 `poseBaseWithoutChannel` 与 `state/undo.ts` 的 `coupledID` 混合通道耦合一步撤销机制，同时移除 `pose/shelfGesture.ts`、`pose/PosePanel.tsx` 与 `SceneEditor.tsx` 中的 `shotID` 依赖，并完整重跑受影响回归测试。
