---
risk:
  factors:
    - trust-boundary
    - perf-sensitive
    - broad-impact
behavior: changed
reads:
  - creative/library
  - creative/canvas
  - creative/agent-run
  - creative/external-agents
decisionsPending: false
---

## Why

画布已具备 `core.video` 节点与视频预览/入库底座，但尚未接入任何视频生成模型，摄影师与助手无法直接在画布上生成视频。本次通过已接线的 RunningHub 供应商首次接入 MiniMax H3（文生、多模态参考与首尾帧），沿用与图片模型一致的多供应商优先级配置与故障切换路由架构，并开放角色卡连到视频节点，补齐画布视频创作闭环。

## What Changes

- 在 `llmgateway` 抽象供应商无关的生成策略绑定 `GenerationPolicy`（保留 `ImagePolicy` 兼容别名），新增 RunningHub 视频生成协议适配器（`RunningHubVideos`）与单一逻辑模型 `minimax-h3` 的三模式互斥策略定义（以参数 `generation_mode = "reference" | "frames"` 区分全能参考与首尾帧，默认 `reference`）：复用 `RUNNINGHUB_API_KEY`（Enterprise-Shared Key）、统一结果取件白名单 `RunningHubResultHosts()` 与 `/openapi/v2/query`，支持 `minimax/hailuo-h3/text-to-video`、`minimax/hailuo-h3/multimodal-to-video` 与 `minimax/hailuo-h3/image-to-video` 三个端点；沿用不接入供应商计费模式（`Billing = GenerationBillingDisabled`，`ProvidesUsageEvidence() = false`）；采用全量内存元数据预检 + 逐文件临时落盘流式摘要校验与精确 `Content-Length` 有界并发 multipart 上传（区分永久本地拒绝与瞬时未派发，并在 `creativemedia` 面向网关的参考读取边界将撤权/缺失/大小不符双层翻译为永久拒绝）；在协议翻译层将画布编译出的扁平附件说明对齐为不扩长的 H3 分组数组/首尾帧说明；在 `parseRunningHubSubmitResponse` 严守 5xx 与矛盾响应体判 `ErrProtocol` 防双发；并在 `advanceGeneration` 为视频提交赋予匹配的提交时限/租约且以业务截止钳位 `callCtx`。
- 在 `creativegeneration` 提炼图像与视频共享的策略注册与路由准备内核（不复制镜像编排代码）：
  - 统一 `mergePoliciesByPriority` 按配置的供应商优先级顺序合并同名逻辑模型的候选部署策略（只要配齐 `RUNNINGHUB_API_KEY` 即装配恢复用视频适配器与取件 fetcher，仅在 `Compose` 核验媒体能力包含 `video/mp4` / `ffprobe` 后才向目录暴露视频模型）；
  - 统一跨候选部署与跨模式聚合目录参数，并自动推导各参数适用的 `modes` 子集（同步向 `api/openapi.yaml` `CreativeGenerationParameter` 新增向后兼容的可选字段 `modes`），在 `/api/v1/creative/generation/catalog` 暴露单一 `kind = "video"` 逻辑模型 `minimax-h3`（`generation_mode = "reference"` 默认全能参考：无媒体参考走文生视频、连接图/视频/音频参考走多模态参考生视频；`generation_mode = "frames"` 首尾帧：按既定参考顺序将 1–2 张图映射为首帧/尾帧，`aspect_ratio` 由目录标注 `modes: ["reference"]`）；
  - 统一路由准备流程在候选循环外仅读取一次画布草稿、参考与事实，在注册期按部署 ID 去重，仅在首个通过可用性检查的候选上冻结统一参数，并在追加备选前核对 `PrepareRouteInTx` 全部兼容性与预留上界不变量（防止不兼容备选毒化主候选）；将 `Product.request` 收敛为先查幂等回执再按目标草稿模型精确 `Ensure`；配置独立视频总截止（约 25 分钟），并补齐 `DraftParameters` 模式参数校验、助手视频校验拒绝文案、`creativeops.Public` 透传与结构化角色卡错误格式化。
- 开放角色卡（`core.character`）连接到视频节点（`core.video`）作为生成参考：同步放宽前后端连接校验，使角色卡在视频生成预检、受理、提示词编译与结果发布时沿用既有的参考图展开、外貌描述追加（不含 `aliases`）、超限诊断与版本溯源/GC 持有规则。
- 采用 TapNow 范式重构前端生成参数面板与节点参考交互：
  - 将面板参数组件与辅助去「Image」化命名（`GenerationParameters` / `generationParameterKeys` / `generationSummary`），弹层顶部新增「生成方式」分段 Tab（`全能参考` | `首尾帧`），切换模式保留清晰度/时长等公共参数并由目录 `modes` 元数据自动裁剪模式专属参数（零前端硬编码）；底栏参数芯片首段显性回显当前模式（如 `全能参考 · 16:9 · 2K · 5秒`、`首尾帧 · 2K · 5秒`）；连续整数 `duration`（5–15 秒）以滑块呈现；`adaptive`（「自适应」）保持 `resolution`（`768P`/`2K`）可选；修正窄空节点选 `21:9` 触发最小高度越界与空节点比例显示（默认 `16:9` / `自适应` / `随首帧`）。
  - 节点参考区支持直接添加与上传：首尾帧模式下展示 `首帧` 槽位上传按钮（添加/上传后自动出现可选 `尾帧` 槽位，支持本机上传自动创建图片节点并连线到视频节点、直接拖拽图片到槽位、从画布添加与从资产库单帧选择）；全能参考与通用模式下展示 `+`/`×` 三选一浮层菜单（`从画布添加`、`从本机上传`、`从资产库选择`），本机上传中的节点即时在参考区展示本地预览缩略图；同步内置助手 `set_node_prompt` 模型描述/模式限定输出与 `edit_canvas` 角色卡说明。
- 新增 `RUNNINGHUB_VIDEO_LIVE=1` 门控的可重复低成本协议抽验测试（`768P/5s`，复用生产 `GenerationHTTPFetcher`），并同步更新 `docs/dev/creative-generation-routing.md` 记录实测协议基线与路由运维约定。

## 范围与非目标

- **本次范围**：单一 `minimax-h3` 视频模型（`generation_mode = reference` 文生/多模态参考 + `generation_mode = frames` 首尾帧）、`CreativeGenerationParameter.modes` 向后兼容可选字段、与图片模型同构的多供应商优先级合并与 `llm_generation_routes` 故障切换路由、角色卡连到 `core.video`、TapNow 范式前端参数弹层（模式 Tab + 时长滑块）与节点参考槽位/`+` 三选一菜单（含本机上传自动建节点连线）、内置助手工具说明同步、RunningHub 视频协议实测与文档记录。
- **非目标**（留待后续独立 change）：为画布连线/输入新增 `first_frame` / `last_frame` 独立端口角色；接入 MiniMax H3 `regeneration-*`（768P→2K 再生成）与 `context-ir-*` 提示词增强端点；接入 RunningHub 供应商真实费用核算；为助手 `read_asset` 增加视频抽帧看画面能力；修改外部 MCP `get_capabilities` 只读投影结构或开放外部写生成工具；接入除 RunningHub 之外的其他真实视频供应商。

## Acceptance Criteria

### 1. 模型目录、装配边界与多供应商优先级故障切换
- WHEN 服务端与 Worker 同时配置有效 `RUNNINGHUB_API_KEY`、`CREATIVE_GENERATION_PROTECTION_KEY` 且运行环境具备 `video/mp4` 校验能力（`ffprobe` 可用），具备 `node_generate` 与 `generation_apply` 能力的账号请求 `GET /api/v1/creative/generation/catalog` THEN 返回 200，模型列表包含单一 `kind = "video"` 模型 `key = "minimax-h3"`，其 `parameters` 包含 `generation_mode`（`reference` / `frames`，默认 `reference`）、`aspect_ratio`（含 `adaptive` 及 6 种固定比例，默认 `16:9`，且自动标注 `modes: ["reference"]`）、`resolution`（`768P` / `2K`，默认 `2K`）与 `duration`（`5`–`15`，默认 `5`）。
- WHEN 未配置 `RUNNINGHUB_API_KEY` 或运行环境缺少 `ffprobe` 视频校验能力 THEN 目录不返回 `minimax-h3`，已有图像模型与画布基础功能不受影响；且当仅缺少 `ffprobe` 但仍保留 `RUNNINGHUB_API_KEY` 时，已在途视频任务的适配器与取件器保持装配以支持恢复查询。
- WHEN 账号尝试在非 `core.video` 节点（如 `core.image` 或 `core.text`）使用 `minimax-h3` 发起生成（经 HTTP 或内置助手工具）THEN 请求在准入前被明确拒绝，不创建执行记录也不触发供应商提交。
- WHEN 同一视频逻辑模型按供应商优先级配置多个候选部署（集成测试注入主/备两个视频供应商）且主候选在准入前被禁用、能力不兼容，或运行时发生明确未受理拒收（`credential_refused`、`insufficient_balance`、`deployment_unavailable`）或已知任务终态可重试失败（耗尽每候选最多 2 次提交，含首次）THEN 路由按配置优先级自动跳过、重试或切换至备用候选完成生成并只向画布发布一次版本；备选若存在额外默认参数、币种冲突、重复部署或无法预留上界等不满足路由一致性的情形，跳过该备选而不影响主候选提交；单供应商（首期 RunningHub）仍写入 `llm_generation_routes` 并共享约 25 分钟总截止。

### 2. 全能参考模式：文生视频与多模态参考生视频（`minimax-h3`，`generation_mode = "reference"` 或缺省）
- WHEN 摄影师在未固定主版本的空 `core.video` 节点选择 `minimax-h3`（默认全能参考模式）、未连接媒体参考（仅有提示词或文本参考）并提交生成（选择有效 `aspect_ratio`、`resolution`、`duration`），且生成期间节点未被改动、发布时仍在 25 分钟截止内 THEN 任务提交到 `minimax/hailuo-h3/text-to-video`（`aspect_ratio` 映射为上游 `ratio`，`aigc_watermark` 为 `false`，请求体不含 `generation_mode`），完成后下载并经 `creativemedia.Verifier`（格式、编解码与平台 10 分钟上限）校验标准 MP4 入库为节点新版本，节点自动采用并按视频真实宽高调整卡片比例，画布可悬停播放、全屏预览与下载；若生成期间节点已被改动、固定主版本或越过截止，则按既有发布规则分别收为 `conflicted`、仅登记不切换或 `expired`。
- WHEN 摄影师在 `core.video` 节点选择 `minimax-h3`（全能参考模式）并连接媒体参考（最多 9 张图 JPEG/PNG/WebP ≤30MB、最多 3 段 MP4 视频 ≤50MB、最多 3 段 MP3/WAV 音频 ≤15MB，可混文本参考或句内 `@` 引用）后提交生成 THEN 任务提交到 `minimax/hailuo-h3/multimodal-to-video`（允许 `aspect_ratio = "adaptive"` 且同时携带 `resolution` 与 `duration`），经元数据预检与逐文件流式摘要复核后按序上传，协议层将提示词中自动生成的扁平附件序号说明以不扩长措辞翻译为按媒体类型内编号，生成完成后 MP4 正确入库并按发布规则处理。
- WHEN 全能参考模式下无任何媒体参考却提交 `aspect_ratio = "adaptive"`，或连接超过 9 张参考图 / 超过 3 段参考视频 / 超过 3 段参考音频 / 超出单文件字节上限 / 非允许格式，或编译后提示词为空 / 超过 16,000 码点 / 参数超出枚举范围 THEN 预检阶段拒绝提交，不派发供应商请求、不创建空白版本。

### 3. 首尾帧模式图生视频（`minimax-h3`，`generation_mode = "frames"`）
- WHEN 摄影师在 `core.video` 节点选择 `minimax-h3` 并切换至 `generation_mode = "frames"`，按参考顺序（草稿参考 → 节点输入 → 入边，同组按 slot/ordinal/ID，角色卡原地按 `views` 展开，`@` 不重排）连接 1 张或 2 张合法参考图（JPEG/PNG/WebP，≤30MB，可含文本参考）提交生成 THEN 任务提交到 `minimax/hailuo-h3/image-to-video`（第 1 张映射 `firstFrameUrl`，存在第 2 张时映射 `lastFrameUrl`，不发送 `ratio` 与 `generation_mode`，提示词自动编号说明对齐为首帧/尾帧），生成完成后 MP4 校验入库并按发布规则处理。
- WHEN `generation_mode = "frames"` 时未连接图片、连接超过 2 张图片、连接了视频/音频等非图片媒体参考、或传入了 `aspect_ratio` 等不适用参数 THEN 预检阶段（及助手 `DraftParameters`）拒绝提交，不触发外部调用。

### 4. 角色卡连到视频节点
- WHEN 摄影师或内置助手将画布上的角色卡节点（`core.character`）连接到 `core.video` 节点的 `reference` 端口（或从资产库抽屉为视频节点选角色卡作参考），并选择 `minimax-h3` 生成 THEN 连线与保存成功，生成时角色卡按既有规则展开为全部视角参考图并在提示词后追加角色设定（不含 `aliases`），发布后的视频版本溯源记录所用角色卡版本，且删除角色卡节点和资产并运行 GC 后该版本溯源仍可读。
- WHEN 连接到 `core.video` 节点的角色卡展开后导致图片总数超出当前模式上限（全能参考为 9 张，首尾帧为 2 张）或某张视角图不可用/超限 THEN 预检阶段拒绝提交且不产生供应商派发，HTTP 返回 422 `creative_generation_parameters`（附结构化详情），内置助手收到包含上限、总数及各角色卡贡献张数或具体坏图序号的拒绝说明（超过 8 张角色卡时保留准确公开文案）。
- WHEN 将角色卡节点连接到非生成节点（如 `core.text`、`core.link`）或作为 `data` 输入 THEN 连线与输入保存仍被拒绝。

### 5. 前端 TapNow 参数与参考交互及助手工具
- WHEN 摄影师在画布选中空 `core.video` 节点并打开下方生成面板选择 `MiniMax H3` THEN 模型选择器仅呈现单一 `MiniMax H3`；底栏参数芯片首段显性显示当前模式（如 `全能参考 · 16:9 · 2K · 5秒`、`全能参考 · 自适应 · 2K · 5秒`、`首尾帧 · 2K · 5秒`）；参数弹层顶部提供「生成方式」分段 Tab（`全能参考` / `首尾帧`），切换模式保留清晰度与时长并由目录 `modes` 自动显隐比例区；连续时长以滑块呈现；空节点比例标签同步展示 `16:9` / `自适应` / `随首帧`，宽 160 选 `21:9` 不越过最小高度 100；全能参考模式提供 `+` 三选一菜单（从画布添加、从本机上传自动建节点连线、从资产库选择）；首尾帧模式展示 `首帧` 槽位按钮（添加首帧后自动展示可选 `尾帧` 槽位，支持本机上传/拖拽建图节点连线、画布选图与资产库单帧选择）。
- WHEN 外部助手调用 `get_capabilities` THEN 可发现 `minimax-h3`（键名、显示名、节点类型与参数键摘要）；WHEN 内置助手查看 `set_node_prompt` / `edit_canvas` 工具说明并对 `core.video` 节点调用 `set_node_prompt` 与 `generate_node` THEN 可见 `minimax-h3` 的完整选项、默认值、模式限定说明与描述，正确提交生成并在参数、参考或角色卡不合规时收到准确的拒绝说明。

### 6. 安全、容错与协议抽验
- WHEN 供应商返回非白名单域名的视频取件地址、非 `mp4` 类型、损坏字节流、或超出平台大小/10 分钟上限的文件，或参考素材摘要与冻结值不符、不属于本账号或缺乏生成授权 THEN 上传、取件或校验阶段拒绝外发/入库，被篡改或未授权文件零字节外发、不创建上游任务、不生成损坏版本，且永久本地错误（含真实 opener 撤权与固定大小不符）直接终态拒绝不盲目重试，日志与界面不暴露签名 URL 或凭证；HTTP 5xx 或矛盾携带 `taskId` 的不确定提交错误（如 `503+421`、`402+taskId` 或无 ID 的 `1005`/`1006`）保留受理未知，严格仅提交一次不重发。
- WHEN 运行 `RUNNINGHUB_VIDEO_LIVE=1` 的低成本协议抽验测试（`768P/5s`）THEN 覆盖 `text-to-video`、`image-to-video`（含单首帧 WebP 与双帧）与 `multimodal-to-video` 真实调用，经生产 `GenerationHTTPFetcher` 下载并确认真实产出标准 MP4 通过 `creativemedia.Verifier` 完整校验。

## Impact

- 代码：`api/openapi.yaml`（及 `make generate` 产物 `api.gen.go`、`schema.d.ts`）、`backend/internal/platform/llmgateway`、`backend/internal/creativemedia/generation_reference.go`、`backend/internal/creativegeneration`、`backend/internal/creativecanvas`、`backend/internal/creativeagent`、`frontend/src/creative-canvas/editor`、`docs/dev/creative-generation-routing.md`。
- 契约：公开 HTTP OpenAPI 仅向 `CreativeGenerationParameter` 新增向后兼容可选字段 `modes?: string[]`（数据库 Schema 无变更，`CreativeGenerationModel.kind` 已含 `video`，`llm_generation_routes` 已原生支持视频路由）；LTI 项目契约与规格同步更新 `.lti/specs/creative/canvas/spec.md`、`.lti/specs/creative/library/spec.md` 与 `.lti/contracts/` 中 `glossary.md`、`patterns.md`、`data.md`、`architecture.md`、`api.md`。
- 外部：RunningHub OpenAPI v2（`https://www.runninghub.ai/openapi/v2/minimax/hailuo-h3/*`、`/openapi/v2/media/upload/binary`、`/openapi/v2/query`）、RunningHub COS 结果与上传域名、服务端/Worker 进程依赖的 `ffprobe`。

## Risk Notes

- **`trust-boundary`**：新增 RunningHub 视频外发适配器与音视频参考外发路径，放宽 `core.character → core.video` 的参考连接校验。必须在设计与验收中验证：跨账号/无授权参考拒绝、逐文件流式落盘先验冻结 SHA-256 再外发（被篡改或未授权文件零字节外发且任一失败不建单）、统一结果取件主机白名单与无重定向策略、`ffprobe` 格式与编解码校验、无 `taskId` 不确定错误禁止重发，以及日志不泄漏凭证与签名 URL。
- **`perf-sensitive`**：视频输出单文件上限达 250 MiB，多模态参考最多 9 图（≤30MB）+ 3 视频（≤50MB）+ 3 音频（≤15MB，总计最坏 465MB）。2026-12-04 实测 `768P/5s` 耗时 103s–236s、11.7MB 单文件上传耗时 4.65s。采用约 25 分钟业务总截止、视频提交独立 3 分钟调用时限 / 4 分钟租约（受业务截止钳位并保留 ≥15 秒建单余量）、临时文件流式验真 + 有界 ≤3 路并发精确长度上传，确保单参考不整块进内存且各阶段租约有序嵌套。
- **`broad-impact`**：改动横跨 `llmgateway`、`creativegeneration`、`creativecanvas`、`creativeagent`、`frontend/src/creative-canvas/editor`，并将 `creativegeneration` 的图像与视频路由准备统一收束为共享内核、将 `Product.request` 改为精确按目标模型 `Ensure`，需覆盖既有生图路由、混合供应商切换、角色卡生图、前端生成面板与画布编辑的回归验证。
