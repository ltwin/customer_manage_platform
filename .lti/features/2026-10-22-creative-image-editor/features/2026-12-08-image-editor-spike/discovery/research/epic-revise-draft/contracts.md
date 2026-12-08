## architecture: ADD 图像文档模块

### 职责与边界
- **依赖通用文档底座**：图像文档以 `patterns: 文档类型端口`（`backend/internal/creativedocument/registry.go`）注册为 `type_key = "layered_image"`、画布节点类型 `core.layered_image`、内容类型 `layered_image`。服务端主进程（`backend/cmd/server`）与后台 worker（`backend/cmd/creative-worker`）均导入注册该包；读取、命令、修订历史、回收站与彻底删除一律走通用文档入口。
- **内容写入口隔离**：`layered_image` 在 `backend/internal/creativecontent/content.go` 列入 `restrictedKinds`，仅允许通用文档层经 `WriteDocumentAndRetain` 写入，拒绝经资产创建或画布 `replace_content` 直接提交未校验快照。
- **后端 `backend/internal/creativeimagedoc`（新包）**：
  - 图像文档快照的 schema 校验（PSD 对齐图层树、单元边界、27 种混合模式、图层/剪贴蒙版、5 种 Phase 1 调整图层参数）、单元版本与命令应用、整份与按单元恢复。
  - 像素分块清单校验：确认清单（及外置不可变清单根）引用的每个分块均存在、属于当前账号（ADR-001）、已通过结构校验；**显式分离画布可见矩形（受 I8 约束）与图层像素逻辑边界及资源上限（允许关闭「删除裁剪的像素」时保留负偏移与跨裁切边像素，但受每层最大像素包围盒与单文档分块总数上限保护）**。
  - 导出编排：支持落成画布新 `core.image` 节点，或写回来源图片节点作为可撤销新版本；计算合成指纹用于过时判断；处理文档预览图写入（不推进单元修订号）。
  - 图像助手工具的领域入口、`run-changes` 净改动与逐项恢复计算、客户端任务生命周期编排（I5）。
- **后端明确不职责**：
  - 图层合成、画笔/渐变/调整渲染与缩略图绘制（全部在浏览器完成，服务端不渲染）；
  - 执行助手绘画代码（在前端隔离沙箱完成）；
  - 画布节点布局与版本写入规则（统一调用 `creativecanvas` 命令层完成，对齐 `canvas-collaboration-versioning` 的写入者归属与父组扩展规则）；
  - 分块字节的对象存储、配额计费与媒体 GC 回收（归 `creativemedia` 托管，持有关系经 `creativereference` 判定）。
- **依赖方向与防循环约束**：
  - `httpapi` → `creativeagent` / `creativeimagedoc`；`creativeagent` → `creativeimagedoc` → `creativedocument` / `creativecontent` / `creativemedia` / `creativestaging` / `creativecanvas`（命令层）/ `platform/store` / `platform/realtime`。
  - `creativeimagedoc` 严禁 import `gin`，`gin.Context` 不得下穿 service/repository（ADR-003）。
  - 画布读取导出图节点的过时状态时，`creativecanvas` 通过按文档 `type_key` 注册的多类型 `ExportFreshness` 端口（由 `cmd/server` 启动时分别注册 `scene` 与 `layered_image` 实现）询问来源文档，**`creativecanvas` 严禁 import `creativeimagedoc`**。
  - 客户端任务到达终态通知助手运行时，沿用单向回调端口与 `creative_agent_tool_tasks` 终态触发器，不形成 `creativeimagedoc` ↔ `creativeagent` 循环依赖。
  - `creativeimagedoc` 与既有 `creativeimageedit`（单图节点裁切/压缩，服务端 libvips）互不依赖；前端仅在图片节点「图片编辑」菜单下并列挂接入口。
- **前端 `frontend/src/creative-image/`（新目录）**：
  - 组成：全屏暗房编辑器外壳（React，遵循 `DESIGN.md` v6 `.cc-workspace` token 与 `WorkspacePage.tsx` 共享右侧 `AgentPanel` 三档宽度让位机制）、文档状态层（快照 + outbox + 本人撤销栈 + 同修订引用保稳）、与 UI 解耦的光栅引擎（分块内存/缓存、WebGPU 分块 mip 合成器、选区/蒙版/内置画笔/加深减淡/5 种调整图层）、Web Worker（无损分块编解码与导出编码）、按需加载渲染端与沙箱绘画宿主（I5）。
  - 光栅引擎不依赖 React 编辑器外壳，界面仅通过命令与只读视图状态驱动引擎，确保画布页无 UI 渲染端可独立复用。
  - 画布页默认不加载光栅引擎；仅在打开全屏图像编辑器或认领到图像客户端任务（I5）时动态加载。
- **确定性合成不变量**：视口显示、画布预览图、助手回看与最终导出走同一条浏览器端 GPU 合成管线；同一快照与参数下两次导出**解码后的像素逐像素一致**，随机量（如溶解混合模式）按文档像素坐标确定性哈希，不依赖时间或帧号。

### 关键数据流
- **从画布新建或从图片节点打开**：
  1. 画布 `add_node` 在同一事务内创建 `layered_image` 文档（修订 1）与 `core.layered_image` 节点；若从 `core.image` 节点发起，同时记录来源节点与源内容修订。
  2. 编辑器解码原图（方向校正、转 8 位 sRGB），在 Worker 内按固定网格切块并无损编码、计算内容哈希，上传缺失分块后经 `POST /api/v1/creative/documents/{id}/commands` 建立位置锁定的底层像素图层。
- **像素编辑与多标签同步**：
  1. 工具（自由变换重采样、填充/渐变、内置画笔、橡皮擦、加深/减淡、蒙版涂抹）仅更新脏分块。
  2. Worker 无损编码脏分块并计算哈希，先上传服务端缺失的分块，再由 outbox 提交带新分块清单（或新不可变清单根引用，保证文档快照远低于 `creativedocument` 512 KiB 上限）的文档命令产生新修订，同事务完成每版 GC 持有交接。
  3. 数据库 `creative_documents` 触发器经 `api: 画布实时失效通知流`（空闲心跳静默，空载荷 `invalidate`）唤醒其他标签页；接收端依据本机已知修订，通过分页 `since_revision`、`GET /revisions/{rev}?units=...` 及分块根哈希差集增量收敛（正确处理 `removed`、`annotated`、整份恢复 `*` 与同修订引用保稳）。
- **参数编辑（图层属性、混合模式、锁定、5 种调整图层参数、蒙版参数、图层纯平移）**：outbox 直接提交轻量 JSON 命令，不上传像素分块；GPU 合成器实时刷新视口。
- **预览图**：保存后空闲时渲染缩小图（长边约 2048），附带实际渲染修订/指纹经暂存上传写入文档，不推进单元修订号；服务端拒绝落后修订晚到覆盖，预览写回不循环触发新的预览生成；画布 `core.layered_image` 节点展示该预览图。
- **导出与过时检测**：
  1. 编辑器按分块/分条通过同一合成管线离线渲染 8K 整图、Worker 拼接编码（PNG / JPEG / WebP），经全链路推广后的图像大导出暂存通道上传（覆盖创建、worker 校验、暂存锁与采用，`320 MiB` 上限）。
  2. 导出接口经 `creativecanvas` 命令层在文档节点旁新建 `core.image` 节点，或基于冻结来源版本向来源 `core.image` 节点追加可撤销新版本（写回成功后更新本页基线以支持连续写回），并写入推广后的 `based_on`（指纹按实际渲染修订计算）。
  3. 读取画布时，`creativecanvas` 经多类型 `ExportFreshness` 端口比对当前文档合成指纹计算 `current` / `stale` / `unavailable`。
- **AI Native 助手协同（I5）**：
  1. 读取与轻量参数编辑（图层属性/结构、蒙版参数、5 种调整图层、图层纯平移）在派发事务内复核 `data: 账号外发同意` 与读取基线，直接走 `creativeimagedoc` 领域入口。
  2. 需要像素合成、重采样或执行绘画代码的操作（`paint_image`、`transform_image_layer`[缩放/旋转]、`inspect_image`、`export_image`）经独立 `creative_image_jobs` 与 `creative_agent_tool_tasks` 派发至渲染端（与场景共用前端单调度循环按类型动态加载光栅引擎；打开的编辑器优先，否则画布页按需加载）；绘画代码在隔离沙箱经独立 `paint` 协议产出结构化绘制指令，经宿主专用 schema 校验后由画笔引擎渲染并保留代码/参数/`initial_params` 供重画；重采样变换完成事务校验 `layer:<id>:pixels` 单元版本防止覆盖并发手绘笔触。
  3. 终态结果原子回写并驱动前台同事务续跑或后台完成通知；摄影师通过扩展后的 `GET /api/v1/creative/documents/{id}/run-changes` 查看本轮改动清单并执行逐项恢复、同视口「对比改前」或整轮撤回。

## data: ADD 图像文档

`layered_image` 为受控内容类型，经通用文档端口写入。8 位 sRGB 快照记录画布尺寸、图层树、各面的不可变清单根、单位版本与图层像素逻辑包围盒。裁切保留像素时允许负偏移。以图层/蒙版面为冲突单元，含 meta 单元总数至多 4096；序列化快照至多 512 KiB。每版独立持有引用，历史恢复读取指定版本的原根。画笔预设与助手绘画源码的版本随根冻结；I5 的大段源码单独存不可变根。

## data: ADD 像素分块

首选 A2。以账号、直通像素哈希、像素格式及实际宽高识别分块；RGBA8 或单通道蒙版，边长默认 512，边缘瓦片按实长。清单为行优先不可变映射并保留逻辑边界。每版的账号/文档/修订/面到清单的边，与文档提交同事务建立。暂存过期前可重试；回收站保留全历史，purge 删除该文档的边。GC 从存活边、暂存与读 pin 复查实际持有，删除对象确认后释放一次配额。共享哈希的历史与文档不得重复入账。

## api: ADD 图像文档命令

沿用文档 commands 的幂等操作信封、操作者归属与预期单元版本。提交前校验账号、像素边界、已验证清单根与图层数，先取账号写屏障再锁文档及候选。单脏块保存提交新清单根。成功时创建修订并交接暂存，409 或限额失败整体回滚，返回可重试的冲突单元或上限；1 MiB 请求限制继续生效。跨标签根据 since_revision、变动面与根哈希差集重读，旧版恢复与正常写入使用同一持有流程。

## api: ADD 上传像素分块

批量查缺从 256 个哈希一批起步，按认证账号返回可用、需补传或仍在验证状态。服务端分配作用域和有效期，客户端可并行直传暂存。验证固定头、声明实长、解码后像素哈希、透明 RGB、边长、单块上限；压缩流逐步解到固定容量。并发同哈希只允许一个已计费实体，失败或重复会话释放其预留；过期或已进入删除态必须重新取得可用块。普通图片 MIME 上传入口继续使用现有白名单。

## api: ADD 导出图像文档

冻结渲染修订、文档 ID、来源节点预期版本、来源当前内容及导出参数，按条合成并读回。普通图片 50 MiB；带已校验图像文档作用域的导出允许至 320 MiB。客户端据已编码字节判断，后端独立校验 320 MiB + 1 B 并清理失败预留。可重试 JPEG/WebP 或降低尺寸。JPEG 的透明背景须显式确认铺底颜色；编码器返回的 MIME 和魔数必须匹配。采用只接受同账号、同文档/画布/节点、未过期候选。写回前同事务重验来源与版本，冲突可保留候选改落新节点。成功写回刷新本页基线，支持连续二次写回。旧场景无作用域上传仅对场景兼容。

## patterns: ADD 图像编辑器分块着色

2D 光栅内核按清单加载可见 mip 与相邻采样区，使用文档绝对像素中心计算变换、羽化、溶解与调整。像素与蒙版按批乒乓合成，每个 shader stage 采样纹理数不超过 16。缓存键包括底层图像修订、上方组和剪贴依赖；下层脏区向上游相交效果传播。读回按块/条、行对齐 256 B，默认纹理边长≤8192，单缓冲≤256 MiB。发生 device.lost 时保留 CPU/OPFS 脏块，从根重建。WGSL 只允许在新的 2D 图像内核挂载点，I1 增加该路径专属静态检查，现有场景守卫与例外均继续适用。

## data: MODIFY 导出图来源

- **用途**：记录画布图片节点由哪个场景、哪个修订、哪个分镜（或哪台摄像机与帧号）、哪种导出方式生成，用于提示过时。
- **存储**：`creative_nodes.config` 内的 `based_on` 对象，只对导出产生的 `core.image` 节点写入：`{scene_document_id, scene_revision: CreativeRevision, marker_id, frame, camera_object_id, pass:"clay"|"line"|"lit", content_revision_id, fingerprint, lens, transparent_background?}`。
  - `marker_id`、`frame`：按分镜导出时为分镜 ID 和导出时它的帧号；按摄像机导出时 `marker_id` 为 null（JSON 省略）、`frame` 为导出时求值的帧号（第 0 帧时 JSON 省略）。旧节点没有这两个字段，按 null 和 0 读取。
  - `camera_object_id` 是渲染所用的摄像机（按分镜导出时取导出时分镜绑定的摄像机）。
  - `content_revision_id` 是导出时放进节点的那份图片内容修订。
  - `fingerprint` 是 `scene_revision` 的快照按 `frame` 求值后，对这台摄像机、这种导出方式的渲染指纹（带版本前缀，如 `v1:`），客户端只当不透明字符串。
  - `transparent_background`（`scene-transparent-background`，可选布尔值）：仅当助手 `export_shots` 显式传入 `transparent_background` 参数时写入（`true` 或 `false`），记录这张图按哪一种透明背景覆盖设置导出；摄影师手动导出和未传该参数的 `export_shots` 省略该键，表示跟随场景的 `render.transparent_background`。
- **镜头快照 `lens`**（修订 v9）：导出时这台摄像机在这一帧求值后的镜头，`{focal_mm, depth_of_field, f_stop, focus_m, focus_object_name}`。`focus_m` 是实际对焦距离（米）：有对焦物件时按物件原点沿视线的深度算出，否则为 `focus`，并夹在 `near`、`far` 之间；`focus_object_name` 是对焦物件的名称，按距离对焦或对焦物件已删除时为空字符串。景深关闭时也照样记录。`lens` 只说明这张图是怎么拍的，不参与过时判断（指纹已计入这些参数）；没有 `lens` 的节点按未知处理。
- **角色**：派生信息，只用于提示，不参与权限和内容。
- **写入**：只由导出的放置流程经画布命令层写入，入口是「导出分镜」接口和 `export_shots` 的完成事务；画布命令的 `add_node` 不接受 `config`，客户端无法写入。写入后不再修改：节点当前内容不是 `content_revision_id`（换了图、切了版本）时，来源信息不生效，所以改图的操作不需要逐一清除它。复制节点时随 `config` 一起复制，内容相同，判断照样成立。
- **读取**：画布节点快照新增可选只读字段 `based_on_state`，只出现在 `based_on` 生效的节点上（不生效时不返回）：
  - `unavailable`：来源场景不存在、在回收站或快照不可展示，不显示过时；
  - `current`：场景之后没有与这张图相关的修改；
  - `stale`：有，前端显示「场景已更新」。
- **助手读取**（修订 v9）：`read_canvas` 返回的节点里，`based_on` 生效的导出图带 `export_source: {scene_document_id, scene_revision, marker_id, frame, camera_object_id, pass, lens, state}`，`state` 即 `based_on_state`。画布的 HTTP 节点快照不变，仍只返回 `based_on_state`。
- **过时判断**：读取时计算，不落库。对场景当前快照按同样的方式求值、算同一种导出方式的渲染指纹，与 `fingerprint` 比较，不同即 `stale`：
  - 按分镜导出的节点（`marker_id != ""`）：在当前快照里按 `marker_id` 找到分镜，按它**当前的**帧号求值，用它**当前绑定的**摄像机算指纹。分镜已删除、未绑定摄像机或摄像机已删除，都算 `stale`。
    - 分镜挪到别的帧，若求值结果相同则不算过时，若新帧画面变化则算 `stale`。
    - **分镜换绑另一台摄像机算 `stale`**，即使两台摄像机的参数和位置完全相同：指纹计入摄像机 ID，这一点与本条修改之前相同，旧图的指纹因此不变。
  - 按摄像机导出的节点（`marker_id == ""`，含旧节点）：按 `based_on.frame`（旧节点缺省为 `0`）求值，用 `camera_object_id` 算指纹；这台摄像机已不在当前快照里算 `stale`。只修改其他帧关键帧不影响 `based_on.frame` 处画面时不算过时。
  - 指纹只计入求值结果，不计入 `timeline` 和通道本身。所以只改其他帧关键帧或增删无关分镜，这一张不会过时；没有通道和分镜的场景，指纹与本条修改之前完全相同，**指纹版本 `v1:` 不升级**。
  - 指纹计入哪些内容见 `scene-editor-3d` design「渲染模式与导出」，按导出方式区分。改动后又改回原样不算过时。指纹版本与当前不同时算 `stale`，不读旧快照重算（修订 v9，读画布不增加查询；指纹版本只在渲染规则变化时升级，届时旧图本来就该重新导出）。
  - 透明背景（`scene-transparent-background`）：`clay` 和 `lit` 的渲染指纹计入有效透明背景布尔值，`line` 不计入（线稿恒为白底）。落位指纹以 `scene_revision` 对应的实际渲染快照计算，过时检查以画布读取时的当前快照计算。节点 `based_on.transparent_background` 存在（助手按次显式指定导出）时，两次计算均用该布尔值替代各自快照的场景开关，因此单独切换场景开关不影响过时状态。几何、摄像机、材质、灯光等相关改动仍照常触发 `stale`，包括渲染完成后、落位前发生的改动。覆盖值省略时按各自快照的场景开关计算，其他渲染输入相同的情况下，切换开关使 `clay`、`lit` 变为 `stale`、切回恢复 `current`。有效值为 `false` 时从指纹输入里省略该键，指纹版本前缀 `v1:` 与上线前导出的图哈希保持不变。

### 图像文档分支

服务端创建图像导出时增加显式来源类型 layered_image、图像文档 ID、渲染修订、内容修订、导出参数与带版本的合成指纹。仅在目标节点当前内容仍为该导出内容时返回状态。同账号文档和来源可读时由图像模块比较指纹，回收站或不可展示时返回 unavailable。组、蒙版、可见像素或调整参数变化需进入指纹。依赖指纹相同的恢复操作仍为 current。旧场景布局缺少来源类型时按场景语义读取。画布通过按文档类型注册的 ExportFreshness 端口获取结果。
