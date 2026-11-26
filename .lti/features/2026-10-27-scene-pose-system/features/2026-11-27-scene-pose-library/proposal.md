---
risk:
  factors: [trust-boundary, data-migration, broad-impact]
behavior: changed
reads: [creative/scene, creative/library, creative/documents]
decisionsPending: false
---
# 子项 5：姿态资产库与视口姿态架（scene-pose-library）

## Why

承接 Epic [scene-pose-system](../../proposal.md)（待批准修订 **v14**，[路线图](../../roadmap.md#子项) 子项 5，目标验收 **A6**）以及已结案的 `scene-editor-ux-redesign` 底部「姿态架」预留槽位。子项 4（`scene-pose-mode`）与 `scene-editor-ux-redesign` 已打通带骨骼角色的姿态编辑、自由关键帧与多帧草稿池，但摆好的动作目前只能留在当前场景里，无法沉淀为可跨场景、跨角色复用的资产，底部「姿态架」页签也仍是占位状态：

1. **姿态无法沉淀和演进**：缺少 `pose` 内容与资产类型，摄影师不能把摆好的全身或局部动作（如手势、上半身回眸）存进个人资产库，也不能对已有姿态做 Blender 式的替换、增删骨骼或重绘白模缩略图。
2. **缺少跨角色复用与比例混合工作流**：虽然底层已具备 VRM 1.0 标准人形骨骼换算（`q_b = r_b · p_b`），但尚缺面向姿态资产的 `q_b` 存储、按模型根空间静止腿长比例缩放骨盆位移（`leg_length_m`）、按比例实时混合（`Blend`）、原姿态对比（`Tab`）与镜像混合（`Ctrl`/`Alt`）。
3. **缺少平台内置姿态机制**：内置资产目录已覆盖贴图与素体，但尚未收录内置姿态，开箱即用的基础动作与后续子项 6（`scene-agent-posing`）的免授权姿态参考均无落点。
4. **姿态架需要统一两种真实创作场景**：在姿态模式下应提供 Blender 级高效单击套用与拖动混合；在非姿态模式下则必须落实 owner 2026-11-24 明确决定的显性目标规则——拖拽到具体视口/大纲物件并即时校验骨骼兼容性，或弹出带搜索的目标物件选框，绝不静默猜测套给任意带骨骼角色。

## What Changes

- **交付 Epic v14 的 6 项契约**（修订 v14 批准后经 `epic bind --deliver` 绑定）：
  - `data: ADD 姿态资产`、`data: ADD 内置姿态库`、`data: MODIFY 内置贴图库`、`api: ADD 姿态存入资产库`、`api: ADD 姿态存新版本`、`patterns: MODIFY 标准人形骨骼`。
- **后端：姿态资产、内置姿态目录与助手/MCP 只读支持**：
  - 迁移 `0086_creative_pose_assets.{up,down}.sql`：在 0082 类型清单之上扩展 `creative_contents.kind`（保留 `scene`）与 `creative_assets.kind` CHECK 加入 `'pose'`，down 迁移拒绝非空回滚并保留既有 `material`/`character`；同步适配依赖最新版本的 `0085` 迁移回滚测试 helper；
  - `creativecontent`：将 `pose` 设为受限内容类型，将“读取时加载 blob（`hasObjects`）”与“通用媒体发布器允许创建的 kind（`mediaPublishable`）”彻底拆分（杜绝经 `WriteMediaAndRetain` 绕过写入），新增 `WritePoseAndRetain` 专用写入口、绑定经校验的 256 × 256 PNG `thumbnail` 对象，纳入 `creativemedia` GC 与 `AgentImage` 缩略图读取；
  - `creativescene` / `creativelibrary` / `httpapi`：实现 `POST /api/v1/creative/assets/poses`（`201`，显式序列化 `"reused": false`，严格校验规范化 `q_b` / `node:<下标>` / `hips.position` / `leg_length_m` / `skeleton_fingerprint` `^s1-[0-9a-f]{16}$` / 256 × 256 PNG，保留单位四元数标明收录范围）与 `POST /api/v1/creative/assets/{id}/pose-revisions`（`200`，路径 `id` 注入 `asset_id` 纳入幂等请求哈希，乐观并发 `expected_revision` 追加新版本；省略缩略图且核心姿态未变返回 `reused: true`，省略缩略图且姿态变化复用旧 `thumbnail` blob，传入新缩略图即使姿态未变亦写新版本）；统一经 `creativelibrary.CreateFromPoseRevisionInTx` / `UpdatePoseRevisionInTx` 建改资产并收紧通用 `CreateFromRevisionInTx` / `SaveRevisionInTx` 拒绝 `pose`；`creative_assets` 列表/筛选/facets（`include_facets=true`）/元数据编辑/回收站全面支持 `kind = pose`；`creativecanvas/graph_commands.go` 的 `kindMismatch` 增加 `pose` 专用拒绝文案；
  - 内置姿态目录：`backend/internal/creativescene/poses.json`（Go `embed`，`make generate` 同步至 `frontend/src/creative-scene/builtinPoses.gen.json`）+ `builtin_thumbnails/poses/*.webp`（同步至前端并嵌入后端），启动强校验（含 1 对 1 缩略图检查与跨材质/模型/姿态三类目录 `builtin_id` 全局唯一检查），随仓固定交付 6 组标准人形入门姿态（`natural_stand@1`、`hand_on_hip@1`、`look_back@1`、`walk_stride@1`、`seated_relaxed@1`、`fist_right@1`）及 `docs/dev/builtin-poses.md` 与离线 WebP 渲染脚本；
  - 助手与外部 MCP：`search_assets`（`source: account | builtin`，`kind: pose`，省略 `kind` 按材质/模型/姿态合并）返回姿态摘要，`read_asset`（`content_revision_id` 或 `builtin_id`）返回完整姿态载荷与缩略图附件，同步更新 `withoutThumbnail` 保证发送前失去图片授权时仍保留姿态正文。
- **前端：资产库接入、白模缩略图、换算混合与底部「姿态架」双态交互**：
  - **资产库页、查看浮窗与画布隔离**：资产库类型筛选新增「姿态」及「我的 / 内置」切换（个人库按标题、描述、标签检索，品类筛选仅用于内置姿态）；查看浮窗经 `POST /api/v1/creative/media-access-tickets` 显示白模缩略图与骨骼覆盖摘要（不加载 3D 引擎）；画布抽屉与「放入项目…」拒绝姿态并提示「姿态只能用到 3D 场景里的带骨骼角色上」；
  - **存为姿态与多版本维护**：在姿态模式、`PosePanel`、`姿态` 菜单与姿态架工具条提供「存为姿态…」对话框（明确各收录范围的旋转与骨盆位移收录规则；在独立隔离的 `posableOf` 实例上用暗房中性场景背景渲染 256 × 256 白模 PNG，支持透视与正交视口并按参考包围盒统一构图回退防空白；网络未知错误按原 `operation_id` + 原 `client_created_at` + 原 `thumbnail_upload_id` 幂等重放，仅收到 `409 creative_upload_unavailable` 时才重新暂存并换新 `operation_id`）；对「我的」姿态支持「用当前姿态替换」「加入选中骨骼（保留或换算既有 `leg_length_m` 基准）」「移除选中骨骼（禁止清空成 0 骨）」「重新生成缩略图」与「导出为内置姿态 JSON」；
  - **底部「姿态架」双态交互（替换 `PoseShelfSlot.tsx` 占位）**：
    - 统一暗房 Darkroom Pro 风格，支持「我的 / 内置」切换、分组/标签（个人）与品类（内置）筛选、卡片大小切换与随镜像状态动态计算的不兼容灰显提示；
    - **姿态模式（已显式锁定目标角色）**：卡片聚焦时单击/方向键直接套用（有选中骨骼时仅改选中骨骼，否则改姿态收录的全部骨骼）；在卡片上左右拖动进入带唯一会话令牌与冻结上下文的实时混合（`0%..100%` 球面插值，`Tab` 成对拦截消费并实时对比原姿态，`Ctrl`/`Alt` 切换镜像混合，`E` 切换外推 `-200%..200%`，`Esc`/右键/失焦/`pointercancel`/进入预览或播放时干净取消，松手/`Enter` 按所见结果幂等单步提交）；拖动中遵循既有 6 万三角形追踪层 refit/剔除预算，零旧姿态残影；右键/详情条保留「套用到其他角色…」入口；
    - **非姿态模式（物体/面编辑，未锁定目标）**：绝不静默猜测目标角色；拖拽姿态卡（独立于资产 HTML5 drag 与大纲重排）到 3D 视口物件（采用不穿透前景锁定物的最近可见蒙皮射线拾取）或左侧大纲行，悬停时实时显示目标名与兼容性（无骨骼 / 骨骼不适配 / 非人形指纹不符或节点非关节 / 已锁定 / 已隐藏 / 加载中），松手精确套用（按住 `Alt` 镜像）；单击卡片后点「套用姿态…」/「镜像套用…」或双击/右键弹出**带搜索的目标物件选框**；
    - **时间线协同与耦合一步撤销**：保留字段级 `PosePatch` 意图直至时间线路由完成；为同一次姿态套用同时产生本地草稿与服务端基础值修改的混合场景提供**耦合撤销/重做步**（一次 `Cmd/Ctrl+Z` 同步回退两侧、一次 `Cmd+Shift+Z` 同步重做、服务端拒绝时联动回滚本地草稿）；在姿态模式空选区套用后，按 `I` 自动为当前角色本次待存的 `pose.*` 路径打帧（不误写未收录的骨盆位移）。

不做（明确边界）：
- 助手按关节语义与参考姿态库自动摆姿态及回看自检（留给子项 6 `scene-agent-posing`）；
- 表情/修正形态键、自动绑定/权重绘制、从照片估计姿态、全身自动接触点 IK 修正（接触点偏差由摄影师在姿态模式用 IK 微调）。

## Acceptance Criteria

- **AC-1 存入姿态资产、白模缩略图与幂等重试**：
  - WHEN 在女素体上摆好姿态并选中左臂 3 根骨骼点「存为姿态…」，填写名称和分组确认，THEN 经独立骨架实例渲染当前视口（含透视/正交）256 × 256 白模 PNG 缩略图并存入资产库（HTTP `201`，显式 `reused: false`），姿态载荷仅收录这 3 根骨骼的 `q_b` 与 `leg_length_m`（保留单位四元数，非选中或未勾选位移时不误写 `hips.position`）；
  - WHEN 保存局部或全身姿态且角色出框、在相机后方、跨近裁面或占比超出 `[15%, 110%]` 时，THEN 保持当前视口观察方向自动居中构图，产出合法非空 256 × 256 PNG；服务端拒绝尺寸非 256 × 256 或非 PNG 的上传；
  - WHEN 提交后发生断网/超时（服务端已落库但回执丢失），客户端恢复重试时重放原 `operation_id`、`client_created_at` 与 `thumbnail_upload_id`，THEN 即使原上传已被消费仍返回首次 `201` 回执且资产库中最终只有 1 份资产；仅当确收 `409 creative_upload_unavailable` 时才重新渲染上传并更换新 `operation_id`。
- **AC-2 姿态资产多版本更新、并发保护与 GC 生命周期**：
  - WHEN 对「我的」姿态执行「用当前姿态替换」「加入选中骨骼（保留既有 `leg_length_m` 基准并在替换骨盆位移时换算）」「移除选中骨骼（若清空全部骨骼则禁用拒绝）」或「重新生成缩略图」，THEN 经 `POST /api/v1/creative/assets/{id}/pose-revisions` 返回 HTTP `200` 追加新修订并刷新卡片；未改缩略图时复用旧 blob；仅 `source` 不同或姿态核心字段完全一致且未传缩略图返回 `200 reused: true`；传入新缩略图即使姿态未变也写新版本（`reused: false`）；
  - WHEN 另一个标签页已修改该资产（或以同一 `operation_id` 指向另一资产 ID）时提交，THEN 分别返回 `409 creative_revision_conflict`（不覆盖他人修改）与 `409 idempotency_conflict`；
  - WHEN 在容器集成测试中验证完整 GC 链，THEN 资产更新复用缩略图后 GC 回收无其他持有者的旧修订同时保留共享缩略图 blob（旧修订若仍被消息/读 pin 持有则不回收）；彻底删除资产且全部持有者消失后，已计额度的缩略图 blob 标记为 `deleting` 并在宽限期（`gcBookedGrace`）到期后物理删除，已套用过该姿态的场景实例不受影响。
- **AC-3 跨角色标准人形换算与骨盆位移腿长缩放（Epic A6）**：
  - WHEN 把女素体（T 姿势）上带手臂、手指和骨盆下蹲位移的姿态存入库，再套用到男素体及导入的 A 姿势 VRM / Mixamo 角色（含带根旋转/不同朝向/场景实例缩放）上，THEN 换算往返四元数旋转角误差 `2·acos(min(1, |dot(q1, q2)|)) < 1e-3°`、各角色肢体方向一致、未收录骨骼保持原状，且骨盆位移按模型根空间静止腿长比例 `clamp(target_leg_length_m / source_leg_length_m, 0.2, 5.0)` 缩放（排除场景实例缩放的重复影响）。
- **AC-4 姿态模式 Blender 姿态架交互与追踪层边界（Epic A6）**：
  - WHEN 在姿态模式下卡片聚焦并单击或按方向键切换（搜索框/IME/视口内按左右键仍为切帧），THEN 立即套用到当前角色（有选中骨骼时仅改选中骨骼，空选区时改姿态收录的全部骨骼；镜像套用先镜像骨骼名再与选中骨骼求交）；
  - WHEN 在姿态模式下左右拖动姿态卡，THEN 以唯一会话令牌冻结起始上下文并实时按比例混合预览（`t = 0` 零写入，180° 轴向确定）；拖动中按 `Tab`（成对消费不误开轮盘）实时对比原姿态，按住 `Ctrl` 或 `Alt` 切换镜像混合，按 `E` 切换外推，按 `Esc`/右键/失焦/`pointercancel`/切预览或播放时取消并恢复原状（零写入），松手或 `Enter` 按当前所见结果幂等单步提交；
  - WHEN 角色蒙皮三角形分别为 `60,000`（refit 路径）与 `60,001`（剔除路径）在实时 GI 下拖动混合并分别取消/提交，THEN 两种路径在拖动期间均无旧姿态残影，且取消或提交松手后追踪层正确恢复。
- **AC-5 非姿态模式显性目标套用与不穿透兼容性校验**：
  - WHEN 处于物体模式（即使场景里只有一个带骨骼角色），单击姿态卡，THEN 仅选中卡片并展示详情操作条，绝不静默修改任何角色；
  - WHEN 把姿态卡拖到 3D 视口物件或左侧大纲行上，THEN 采用最近可见蒙皮射线命中（前景有锁定物件时绝不穿透到后方未锁定角色）：拖到方块/灯光/相机/已锁定角色/已隐藏大纲行/指纹不符的非人形角色时显示具体不可套用原因且松手零写入；拖到兼容角色时高亮目标，松手精确套用（按住 `Alt` 镜像）并选中该角色（不强切姿态模式）；
  - WHEN 点击「套用姿态…」/「镜像套用…」或双击/右键卡片（含姿态模式下右键「套用到其他角色…」），THEN 弹出带搜索的目标物件选框，列出可套用与不可套用物件及原因，支持搜索、镜像勾选与键盘上下选/回车确认。
- **AC-6 时间线、自由关键帧、耦合一步撤销与空选区 `I`**：
  - 分别验收三条路径（场景有 3 个分镜，在分镜 2 关自动关键帧下套用/混合姿态）：
    1. **纯已有通道骨骼**：整次套用 `0` 服务端写入，写入本地多帧草稿池，切到分镜 1 再切回分镜 2 草稿不丢，一次 `Cmd/Ctrl+Z` 撤销草稿；
    2. **纯无通道骨骼**：单次写入基础姿态并保留首次打帧 `baseline`，一次 `Cmd/Ctrl+Z` 撤销；
    3. **混合已有通道 + 无通道骨骼**：单次 `Cmd/Ctrl+Z` 耦合原子回退本地草稿与服务端基础值两侧，一次 `Cmd+Shift+Z` 同步重做；切帧回访保持草稿与 `baseline`；
  - WHEN 姿态模式下空选区套用后满意并按 `I`，THEN 自动为本次待存的精确 `pose.*` 路径（不含未收录的骨盆位移）打分镜 2 关键帧，分镜 1、3 画面与渲染指纹不变；
  - WHEN 开启自动关键帧在分镜 2 套用姿态，THEN 单步按分镜隔离写入分镜 2，分镜 1、3 画面与渲染指纹不变。
- **AC-7 非人形骨架姿态资产**：
  - WHEN 导入真实非人形 GLB（如 `RobotExpressive`，服务端与浏览器生成 `s1-<16 hex>` 指纹）并将其姿态存入资产库，THEN 载荷记录 `rig_kind = "skeleton"`、`skeleton_fingerprint`（`^s1-[0-9a-f]{16}$`）与 `node:<下标>`；
  - WHEN 分别测试同指纹角色、异指纹角色、人形角色、同指纹但节点不在 `manifest.skeleton.joints` 及拖动中换模型，THEN 仅同指纹且节点为可编辑关节时复用局部旋转数值，其余拒绝并给出明确原因；镜像操作禁用并提示「镜像只支持标准人形姿态」。
- **AC-8 内置姿态库与 6 组固定入门姿态验收**：
  - WHEN 切换姿态架或资产库页（`kind = pose`）到「内置」来源，THEN 列出并实际加载 6 组固定 ID 入门姿态（`natural_stand@1`、`hand_on_hip@1`、`look_back@1`、`walk_stride@1`、`seated_relaxed@1`、`fist_right@1`，各自具备合法品类、可解码 256 × 256 WebP 白模缩略图；`fist_right@1` 仅收录右手手指骨骼），支持按品类与关键词本地筛选、直接套用/混合/镜像，只读不可删改；
  - WHEN 运行 `make generate-check` 与后端启动测试，THEN `poses.json → builtinPoses.gen.json` 与 `builtin_thumbnails/poses/*.webp` 零漂移，跨材质/模型/姿态三类目录 `builtin_id` 全局唯一，畸形条目/缺图/孤立图启动即拒绝；`docs/dev/builtin-poses.md` 与 `render-pose-thumbnails.mjs` 可复现新增与 WebP 渲染流程。
- **AC-9 资产库页、查看浮窗与前后端画布隔离**：
  - WHEN 在资产库页按「姿态」筛选（`include_facets=true`），THEN 仅列出姿态资产并显示「姿态」角标，个人库按标题、描述、标签检索并支持分组、标签、评分、收藏、重命名与回收站；打开查看浮窗经 `/creative/media-access-tickets` 显示缩略图与骨骼覆盖摘要且不加载 3D 引擎模块；
  - WHEN 在画布抽屉查看菜单、拖到画布上、「放入项目…」，或绕过前端菜单直接经画布命令 API 尝试放入姿态资产，THEN 前后端均拒绝并提示「姿态只能用到 3D 场景里的带骨骼角色上」。
- **AC-10 助手与外部 MCP 三路径只读验收**：
  - 分别验证三条授权与读取路径：
    1. **站内账号姿态**：校验 `media_metadata`、返回 `pose` 摘要/完整载荷，按 `imageCapable` 与 `image_preview` 决定是否附 PNG 缩略图，发送前失权时 `withoutThumbnail` 保留可读姿态正文仅省图；
    2. **站内内置姿态**：`source: "builtin"`（`kind: "pose"` 及省略 `kind` 合并三类）与 `read_asset(builtin_id)` 免账号资产库授权且不计读取记录，仍遵守站内 `imageCapable` 与 `image_preview` 附图规则；
    3. **外部 MCP OAuth**：校验 OAuth 连接有效性与账号隔离，返回结构化完整姿态载荷与缩略图附件，并验证大载荷触发工具结果预算时的行为。
- **AC-11 暗房视觉、工程红线与回归适配**：
  - 静态与回归门禁满足：`0` 原生 `<select>`、`0` `backdrop-filter`、`0` `window.prompt/confirm`、`0`「用户」禁用词、`0` 修改 `SSRTraceNode.js`；OpenAPI 生成物与 `make generate-check` 零漂移；同步更新 `creative-scene-workspace-shell.e2e.mjs` 中已被实装取代的旧占位文案断言（保留可编辑与历史预览行为断言），其余姿态/时间线/工作区/资产库单测与 Chromium E2E 零回归。
- **AC-12 Owner 跨体型观感与接触点验收**：
  - 提供女素体 → 男素体与导入角色套用同一全身、手势与下蹲姿态的实拍对照图，最终以 Owner 对指定角色、姿态、手指表现与接触点 IK 修正体验的明确判断结论作为完成依据。

## Impact

- **数据库**：新增迁移 `backend/internal/platform/store/migrations/0086_creative_pose_assets.{up,down}.sql`；同步适配 `backend/internal/platform/store/creative_agent_tool_tasks_migration_test.go` 的版本回滚 helper。
- **OpenAPI 与生成物**：`api/openapi.yaml` 新增 `pose` kind 枚举、`CreativePosePayload` / `CreativePoseBone` / `CreativePoseSource`、`POST /creative/assets/poses`、`POST /creative/assets/{id}/pose-revisions`、`CreativeAssetFacets.kinds.pose`；`Makefile` `generate` / `generate-check` 增加 `poses.json → builtinPoses.gen.json` 复制与独立漂移比对。
- **后端**：
  - `backend/internal/creativecontent/`（`pose.go`、`content.go`、`model_facts.go`）
  - `backend/internal/creativelibrary/`（`pose.go`、`list.go`、`discovery.go`、`service.go`、`assets.go`）
  - `backend/internal/creativemedia/`（`gc.go`、`agent.go`）
  - `backend/internal/creativecanvas/`（`graph_commands.go` `kindMismatch`）
  - `backend/internal/creativescene/`（`pose_asset.go`、`builtin_poses.go`、`poses.json`、`builtin_thumbnails/poses/`）
  - `backend/internal/creativeagent/`（`library_tools.go`、`builtin_assets.go`、`asset_tool_info.go`、`context.go`、`external_read.go`）
  - `backend/internal/platform/httpapi/`（`creative_poses.go`、`creative_media.go` 手写路由注册）
- **前端**：
  - `frontend/src/creative-canvas/`（`assets/{query.ts,builtin.ts,AssetBrowser.tsx,AssetInspector.tsx,assetMenu.tsx,placement.ts,BatchBar.tsx}`、`editor/{assetPlacement.ts,WorkspacePage.tsx}`、`viewer/{AssetInfoPanel.tsx,MediaViewer.tsx}`）
  - `frontend/src/creative-scene/`（`rig/retarget.ts`、`pose/{library.ts,builtin.ts,PosePanel.tsx}`、`library/poseThumbnail.ts`、`panels/{PoseShelfSlot.tsx,PoseTargetPicker.tsx,SavePoseDialog.tsx,Outliner.tsx,MenuBar.tsx}`、`state/`、`Viewport.tsx`、`SceneEditor.tsx`、`scene.css`、`input/keymap.ts`）
  - 脚本与文档：`frontend/scripts/render-pose-thumbnails.mjs`、`frontend/scripts/creative-scene-pose-library.test.ts`、`frontend/scripts/creative-scene-pose-library.e2e.mjs`、`frontend/scripts/creative-scene-workspace-shell.e2e.mjs`（更新占位文案断言）、`docs/dev/builtin-poses.md`。
- **契约与 Living Spec**：
  - 交付 Epic v14 6 项契约：`data: 姿态资产`、`data: 内置姿态库`、`data: 内置贴图库`、`api: 姿态存入资产库`、`api: 姿态存新版本`、`patterns: 标准人形骨骼`；
  - 更新 `.lti/specs/creative/library/spec.md`（`ADD 姿态资产`）与 `.lti/specs/creative/scene/spec.md`（`MODIFY 新建并打开 3D 场景`、`MODIFY 从资产库放入模型`、`ADD 姿态架与姿态库`、`MODIFY 姿态模式`）。

## Risk Notes

- **`trust-boundary`（受限写入入口与三路径外发隔离）**：若把 `pose` 直接塞进 `hasObjects` 而不拆分 `WriteMediaAndRetain` 允许发布的 kind，将打开绕过 `restrictedKinds` 的通用媒体写口（见 `shared-content-kind-write-entries`）；`CreateFromRevisionInTx`/`SaveRevisionInTx` 若不拒绝 `pose` 也会造成通用资产建档旁路；站内助手 `withoutThumbnail` 若不识别 `pose`，发送前失权会丢失姿态正文。缓解：拆分 `hasObjects` 与 `mediaPublishable`，统一 `WritePoseAndRetain` + `CreateFromPoseRevisionInTx`，补齐全部入口拒绝用例与手写路由冒烟测试，并按站内账号/站内内置/外部 MCP 三路径独立验收。
- **`data-migration`（表 CHECK 演进、0085 迁移链测试与共享缩略图宽限期 GC）**：新增 `0086` 会令既有 0085 单步回滚测试从 `0086 → 0085` 而非 `0085 → 0084`；多修订共享缩略图 blob 遵循 `LiveOwnerCondition` 与 24 小时 `gcBookedGrace`。缓解：同步调整 0085 回滚测试 helper，补 0086 完整升降级测试与覆盖持有者/共享 blob/宽限到期清理的容器 GC 集成测试。
- **`broad-impact`（混合通道一步撤销、空选区 `I`、手势会话并发与前景锁定穿透）**：一次套用可能同时修改有通道骨骼（草稿）与无通道骨骼（基础值）；姿态模式空选区套用后需支持按 `I` 记录待存路径；混合拖动期间需防范迟到 `pointerup`/失焦/预览/远端更新竞态；非姿态模式视口拾取若沿用跳过锁定物件的 `objectAt` 会穿透前景锁定物误改后方角色。缓解：引入耦合撤销/重做步、空选区待存姿态路径打帧、带唯一会话令牌的冻结上下文仲裁器与不跳过锁定物件的最近可见射线拾取。
