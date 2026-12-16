# Design

## 设计上下文与关键决策

本次为画布视频节点（`core.video`）首次接入视频生成能力（RunningHub MiniMax H3），同步开放角色卡（`core.character`）连接到视频节点，并确保视频模型与图片模型共用同一套「按配置的供应商优先级进行故障切换」的路由架构。需求与验收见 [proposal.md](proposal.md)，契约增量见 [contracts.md](contracts.md)，行为规格见 [specs.md](specs.md)，既有图像生成路由约定见 [docs/dev/creative-generation-routing.md](../../../docs/dev/creative-generation-routing.md)。

### 已实测锁定的外部协议事实（2026-12-04 两轮真实探测）

在设计定稿前，已使用本机 `.env` 中的 Enterprise-Shared Key 对 `https://www.runninghub.ai` 执行两轮低成本（`768P / 5秒`）真实协议探测，覆盖全部 3 个端点与首尾帧单帧/WebP/>10MB 边界：

| 探测项 | 实测结果（2026-12-04） | 对设计的影响 |
|---|---|---|
| `/openapi/v2/media/upload/binary`（PNG / WebP / MP4 / MP3 / WAV / 11.71MB PNG） | 全部 HTTP 200、`code: 0`，返回 `https://rh-hk-images-switch.xiaoyaoyou.com`（`has_query=false`）；`data.type` 严格按媒体种类返回 `"image"` / `"video"` / `"audio"`；11.71MB 单文件上传耗时 4.65s（~2.5 MB/s） | 上传响应校验 `out.Data.Type == string(ref.Kind)`；上传域名只用于校验上传响应，不加入结果取件白名单；实测上传吞吐支撑将视频提交调用时限提升至 3 分钟 |
| `/openapi/v2/minimax/hailuo-h3/text-to-video`（`768P`, `5s`, `ratio="16:9"`, `aigc_watermark=false`） | 108.86s `SUCCESS`，`outputType="mp4"`，1,491,388 B（下载 1.27s），主机 `rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com`（`has_query=false`），容器 `ftyp=isom`，`h264` 1344×768 24fps + `aac` | 无需修改 `creativemedia.Verifier`（无 QuickTime `ftyp qt  ` 问题，编码全在既有白名单内）；结果 URL 不含短签名，沿用既有 `now + 15m` 保守 TTL 即可 |
| `/openapi/v2/minimax/hailuo-h3/image-to-video`（① 双 512×512 PNG 首尾帧；② 单首帧 546B WebP；③ 单首帧 11.71MB PNG；均无 `ratio`） | ① 102.78s `SUCCESS`（165,455 B，768×768，`isom` `h264/aac`）；② 109.54s `SUCCESS`；③ 127.69s `SUCCESS`；全部返回 `outputType="mp4"`、同 COS 主机（`has_query=false`） | **实证单首帧、WebP 与 >10MB PNG 在首尾帧 URL API 均原生受理**（网页端 10MB 控件标注并非 API 硬上限），`generation_mode=frames` 可统一使用 JPEG/PNG/WebP 与 30MB 上限，无需 WebP 转码 |
| `/openapi/v2/minimax/hailuo-h3/multimodal-to-video`（`ratio="adaptive"` + WebP 图 + 3s MP4 + 3s MP3） | 236.21s `SUCCESS`，`outputType="mp4"`，1,009,968 B（下载 1.65s），同 COS 主机，`ftyp=isom`，`h264` 1344×768 24fps + `aac` | **H3 原生接受 WebP 图、MP4 视频与 MP3 音频**；同时印证 `768P/5s` 多模态已需 ~4 分钟，支撑约 25 分钟总截止（完整 `2K/15s` 容量基线留待专项观察） |

### 关键架构决策与取舍

1. **单一逻辑模型 `minimax-h3` + `generation_mode` 参数与目录 `modes` 元数据（TapNow 范式）**
   - **采用方案**：保留既有画布 `slot="reference", role="reference"` 连线模型不变，仅向 `api/openapi.yaml` `CreativeGenerationParameter` 新增向后兼容可选字段 `modes?: string[]`；目录暴露单一逻辑模型 `minimax-h3`，内部以 `generation_mode = "reference" | "frames"`（默认 `"reference"`）区分全能参考（0 媒体自动文生，≥1 媒体自动多模态）与首尾帧（1–2 张图映射 `firstFrameUrl`/`lastFrameUrl`），策略 `aspect_ratio` 由 `policyParameters` 自动推导标注 `modes: ["reference"]`。
   - **理由**：避免模型选择器按「模型 × 模式」笛卡尔积膨胀，切模式保留清晰度/时长等公共参数且与画布连线心智一致；目录 `modes` 驱动使前端与助手零硬编码适配未来首尾帧仍支持宽高比的视频模型（如 Seedance 2.0）。
2. **在 `creativegeneration` 提炼图像/视频共享编排内核（拒绝镜像复制 `video.go`）**
   - **采用方案**：在 `llmgateway` 将 `ImagePolicy` 泛化为 `GenerationPolicy`（仅保留 `type ImagePolicy = GenerationPolicy` 兼容别名，新视频代码直接使用 `GenerationPolicy`，不增冗余 `VideoPolicy` 别名）；在 `creativegeneration` 提炼共享的 `policyRegistrations`、`policyParameters`（跨候选 × 跨模式聚合）与 `prepareGenerationRoute`（草稿、参考与事实在候选循环外仅读一次，且在首个通过可用性检查的候选上冻结参数并过滤不兼容备选）；`ImageRegistrations` 与 `VideoRegistrations` 仅为薄声明式配置。同时 `Product.request` 按目标节点草稿的 `model_key` 精确 `Ensure` 对应模型部署，避免无关模型登记影响生图或幂等重放。
   - **取舍**：拒绝另写一份镜像 `video.go` 复制 ~200 行路由准备代码（会制造图/视频长期漂移且继承既有循环内 N 次重复读库与提前冻结参数缺陷）；同时也拒绝首期单供应商就绕开 `llm_generation_routes`（复用路由立即获得同候选重试与一致的单次发布语义，后续新增视频供应商只需配齐策略、适配器、fetcher、凭证与计费声明并排入优先级切片）。
3. **全量元数据预检 + 逐文件流式验摘要 + 精确 `Content-Length` 有界并发上传**
   - **采用方案**：抽离 `RunningHub` 包内共享 `doReader(ctx, path, contentType, io.Reader, contentLength)` 传输辅助（避免复用旧 `do([]byte)` 将临时文件重读回内存）；`RunningHubVideos.Submit` 先对全部媒体参考做内存元数据/MIME/字节上限预检，再启动最多 3 路并发 worker 逐文件流式落私有临时文件并同步计算 SHA-256，**先核对字节数与冻结摘要完全匹配**，再以 `io.MultiReader(prefix, tmpFile, suffix)` 携带精确 `Content-Length` 流式上传至 `/openapi/v2/media/upload/binary`，结果按原索引回填；任一失败立即取消兄弟 worker 并等待全部流与临时文件关闭清理。区分永久本地拒绝（返回明确 `GenerationRejected` + `routeStop`，避免误标受理未知或无效重试）与瞬时传输失败（返回 `ErrNotDispatched`）。
   - **取舍**：相比 `io.ReadAll` + `bytes.Buffer` 避免了大视频整块驻留内存；相比「把最坏 465MB 全部 15 个文件先落盘再上传」，逐文件先验真再外发将同时占用的临时盘空间限定在 ≤3 个文件内，同时严格保证被篡改或未授权文件零字节外发且绝不创建上游任务。
4. **独立 `RunningHubVideos` 适配器 + 统一 `RunningHubResultHosts()` + 线协议提示词对齐**
   - **采用方案**：新建 `RunningHubVideos`（`runninghub-videos-1`），与 `RunningHubImages` 共享底层 HTTP/查询/错误码/URL 校验辅助与单一结果域名真源 `RunningHubResultHosts()`（`RunningHubImageHosts()` 委托复用），但保持独立适配器版本、250 MiB 视频限额、`video/mp4` 解析与 `ProvidesUsageEvidence() = false`。在 `RunningHubVideos` 线协议翻译层把画布生成的扁平「对应附件第 N 项」确定性映射为按媒体类型内编号或首尾帧说明。
   - **理由**：隔离新视频逻辑与线上 8 个生图模型的冻结恢复快照；消除两份逐字相同的主机清单漂移；保持 `creativecanvas` 提示词契约供应商无关（不破坏既有画布测试）。
5. **分层阶段时限与业务截止钳位 + `ffprobe` 目录守卫**
   - **采用方案**：视频业务总截止设约 25 分钟；在 `llmgateway/generation_dispatch.go` 为 `GenerationVideo` 的 `submit` 阶段赋予 3 分钟调用时限 / 4 分钟租约（配合 `Compose` 3 分钟视频 HTTP 客户端），并仅对 `submit` 以 `request.deadline` 钳位 `callCtx`（保留 ≥15 秒建单余量；`observe`/`cancel` 不受业务截止钳位以支持对账恢复）；取件入库运行在 `Observe → SUCCESS` 后的独立 `step` 周期，独享 4 分钟 `stepCtx`（租约 5 分钟）。`Compose` 检查 `media.Capabilities().Formats` 含 `"video/mp4"` 后才暴露视频模型，防止缺 `ffprobe` 的环境发起付费生成后必然入库失败。
6. **前端 TapNow 范式参数交互与节点内参考添加/上传**
   - **采用方案**：将前端内部组件与辅助重命名为 `GenerationParameters` / `generationParameterKeys` / `generationSummary`；弹层顶部新增「生成方式」分段 Tab（`全能参考` | `首尾帧`），切 Tab 保留公共参数并由目录 `modes` 自动裁剪专属参数；底栏参数芯片首段显性回显模式；连续 `duration`（5–15s）改为 TapNow 风格滑块；`aspect_ratio` 新增 `adaptive`（「自适应」，不禁用 `resolution`）；`emptyNodeRatio` 按当前模式可见参数解析默认比例/`adaptive`/「随首帧」；`fitEmptyNode` 遵循服务端 `minNodeHeight = 100` 等比兜底；参考区在首尾帧模式下展示首帧/尾帧视觉槽位（传完首帧出可选尾帧，支持拖拽与本机上传自动创建图片节点连线），全能参考模式提供 `+`/`×` 三选一浮层（从画布添加、从本机上传、从资产库选择）。

## 领域模型与业务规则

本次沿用既有生成领域模型（`llmgateway.GenerationRequest`、`CompiledGenerationPolicy`、`PreparedPolicyGeneration`、`GenerationRouteCandidate`、`creativecanvas.NodeExecution`、`creativecanvas.GenerationCharacter`），不新增数据库表或领域聚合，仅补齐以下身份绑定与不变量：

### 核心身份与策略绑定
- **逻辑视频模型**（对外 `model_key`，稳定身份，画布草稿与助手只认逻辑键）：
  - `minimax-h3`（`kind = "video"`，显示名 `MiniMax H3`）：单一模型内置三模式互斥策略（`text_to_video` + `multimodal_to_video` 绑定 `generation_mode = "reference"` 且默认 `"reference"`；`image_to_video` 绑定必填且无默认值的 `generation_mode = "frames"`）。
- **部署与适配器身份**（内部路由与冻结快照身份，不可由客户端传入）：
  - RunningHub 部署：`runninghub-videos-minimax-h3`；适配器版本 `RunningHubVideoAdapterVersion = "runninghub-videos-1"`；策略版本 `RunningHubMiniMaxH3PolicyVersion = "runninghub-videos-2026-12-04"`；计费策略 `Billing = GenerationBillingDisabled`（不占预算桶、不伪造零价，`ProvidesUsageEvidence() = false`）。
- **统一策略绑定结构**（`backend/internal/platform/llmgateway/generation_image_policy.go`）：
  ```go
  // GenerationPolicy 绑定一个逻辑模型在单个供应商部署上的已编译能力、费用规则和 Adapter 版本。
  type GenerationPolicy struct {
      Definition GenerationPolicyDefinition
      Target     GenerationPolicyTarget
      Policy     *CompiledGenerationPolicy
  }
  // ImagePolicy 保留为既有调用方的兼容别名；新代码直接使用 GenerationPolicy。
  type ImagePolicy = GenerationPolicy
  ```

### 业务不变量
1. **跨模态隔离**：`core.video` 节点只能提交 `kind == "video"` 模型，非 `core.video` 节点提交视频模型在目录校验（内置助手 `DraftParameters` / `submitNode`）与事务受理（`creativecanvas.AdmitGenerationInTx` `n.TypeKey != "core."+spec.Kind`）双层拒绝。
2. **模式唯一匹配不变量**：`minimax-h3` 的三个策略模式严格互斥——`text_to_video` 与 `multimodal_to_video` 要求 `generation_mode = "reference"`（默认 `"reference"`）并按媒体参考有无互斥；`image_to_video` 在 `InputSchema` 中要求 `generation_mode` 为必填且枚举 `["frames"]`、无默认值。任意合法输入（含省略 `generation_mode` 的 `{}`）至多且恰好命中 1 个模式，绝不触发 `ErrConflict: ambiguous generation policy mode`。
3. **路由候选输入一致性与不毒化不变量**：仅在首个通过 `CheckDeploymentInTx` 的可用候选上冻结 `frozenParameters`（保证 `selected.Prepared` 与画布 `AdmitGenerationInTx` 复核用的 `spec.ParameterDefaults` 来自同一获胜主候选，不触发 `sameParameters` 假版本冲突）；后续低优先级候选加入 `selected.Route` 前必须逐项校验 `len < 8`、部署不重复、`d.Currency == base.Currency`、`bytes.Equal(baseInput, input)`，不满足者直接跳过，绝不令 `PrepareRouteInTx` 拒掉整条路由。
4. **字节上限采用十进制 MB 守严原则**：RunningHub 声明 `30MB / 50MB / 15MB`（且实测 11.71MB PNG 在首尾帧端点成功），策略与上传器均采用十进制字节上限 `30_000_000`（图）、`50_000_000`（视频）、`15_000_000`（音频），严格小于等于 RunningHub 上限与 `creativemedia.DefaultConfig()`（`50 MiB` / `250 MiB`）。
5. **角色卡展开与诊断不变量**：`core.character` 仅允许连接到 `core.image` 与 `core.video` 的 `reference` 端口（禁止连到 `core.text`、`core.link`、`core.character` 或作为 `data` 输入）。`text_to_video` 在 `InputSchema` 层淘汰媒体不产生 `constraint_failed`，`multimodal_to_video` 与 `image_to_video` 的图片数量上限均使用无前提（`When == nil`）的独立 `lte` 规则，沿用既有 `characterPolicyIssue` 即可精准报告上限与视角图索引，无需易误判的跨规则启发式。
6. **分层时限与单次发布不变量**：视频业务总截止约 25 分钟，全部候选与重试共享该绝对截止；视频 `submit` 单次调用上限 3 分钟（租约 4 分钟）且受业务截止钳位；产物取件与入库在 `Observe → SUCCESS` 后的独立 `step` 中执行（上限 4 分钟、租约 5 分钟）；取件成功并移交后仅发布一次节点版本，是否切换主版本与 `fitMediaSize` 严格遵循既有 `publishExecution` 规则（节点未改动、未固定主版本且未过截止）。

## 模块职责与协作

### 入口到出口主流程

```mermaid
flowchart LR
    UI["前端画布 / 内置助手 / MCP"] -->|"GET /generation/catalog"| Prod["creativegeneration.Product"]
    UI -->|"POST /canvases/{id}/executions"| Prod
    Prod -->|"按目标 model_key 精确 Ensure"| GW["llmgateway.GenerationRuntime"]
    Prod -->|"prepareGenerationRoute (单次读草稿/参考/事实)"| Draft["creativecanvas.GenerationDraftInTx\n(角色卡展开+提示词编译)"]
    Draft --> MediaRef["creativemedia.GenerationReferencesInTx\n+ GenerationReaderInTx"]
    MediaRef --> Route["首个可用候选冻结参数 + 过滤不兼容备选\n→ AdmitGenerationInTx + PrepareRouteInTx"]
    Route --> Worker["creative-worker\nService.Work → AdvanceGeneration"]
    Worker -->|"Submit (3m/4m 租约, 受截止钳位)"| RH["llmgateway.RunningHubVideos\n预检+逐文件流式验真上传+提示词对齐 → H3"]
    RH -->|"明确拒收 / 已知任务终态可重试"| Failover["llm_generation_routes\n5s退避重试(≤2次/候选) / 切备选"]
    Failover --> Worker
    RH -->|"SUCCESS (mp4 + 统一白名单主机)"| Fetch["creativemedia.PrepareGeneratedMedia\n受控Fetcher + Verifier(ffprobe)"]
    Fetch -->|"CommitGeneratedMediaInTx\n+ PublishGenerationExecution"| Canvas["creativecanvas\n登记版本 + 条件采用与 fitMediaSize + 溯源"]
```

### 模块职责与依赖矩阵

| 模块/层 | 职责与非职责 | 关键接口/符号 | 状态归属 | 依赖方向 | 代码位置 |
|---|---|---|---|---|---|
| 网关策略与视频适配器（外部 I/O + 纯策略引擎） | 编排/编译 `GenerationPolicy`、翻译 RunningHub H3 三端点与线协议参考编号、逐文件流式验摘要并并发上传、查询观察、统一结果白名单校验、提交时限与业务截止钳位；**不负责**画布状态、角色卡语义或自行轮询重试 | `GenerationPolicy`、`RunningHubVideos`、`RunningHubVideoPolicies`、`RunningHubResultHosts`、`ProvidesUsageEvidence`、`generationAction.deadline` | `llm_generation_routes`、`llm_generation_route_calls`、`llm_generation_requests`、`llm_generation_outputs` | `llmgateway` 仅依赖 `platform/store` / `jobs`，不依赖任何 `creative*` 业务包 | `backend/internal/platform/llmgateway/` |
| 生成编排与装配（用例编排） | 按配置优先级合并图/视频供应商策略、校验 `ffprobe` 视频能力门禁、共享注册/参数聚合/路由准备内核、精确目标 `Ensure`、25 分钟截止、助手拒绝与角色卡富文本格式化；**不负责**供应商 HTTP 协议 | `Compose`、`mergePoliciesByPriority`、`policyRegistrations`、`policyParameters`、`prepareGenerationRoute`、`VideoRegistrations`、`AgentRefusal` | `creative_generation_bindings` | `creativegeneration` → `llmgateway`、`creativecanvas`、`creativemedia`、`creativecontent`、`creativelibrary` | `backend/internal/creativegeneration/` |
| 画布图规则（领域规则） | 维护 `core.video` 端口、`core.character → core.video` 连接准入、角色卡展开与统一提示词编译、版本溯源与发布规则；**禁止**导入 `creativemedia` / `llmgateway` | `acceptsCharacterReference`、`GenerationDraftInTx`、`AdmitGenerationInTx`、`PublishGenerationExecution` | `creative_nodes`、`creative_edges`、`creative_node_executions`、`creative_execution_refs` | `creativecanvas` → `creativecontent`、`platform/store`、`creativeops` | `backend/internal/creativecanvas/` |
| 媒体校验与入库（复用，无改动） | 复核生成用途授权与冻结身份、受控主机白名单取件、`mimetype` 嗅探 + `ffprobe` 编解码与 10 分钟上限校验、配额预留与对象入库 | `Capabilities`、`GenerationReferencesInTx`、`GenerationReferenceOpenerFor`、`NewGenerationHTTPFetcher`、`PrepareGeneratedMedia`、`Verifier.Verify` | `creative_blobs`、`creative_generation_imports`、`creative_media_quotas` | `creativemedia` → `creativecontent`、`creativelibrary`、`llmgateway` | `backend/internal/creativemedia/`（仅回归） |
| 助手与外部 MCP（适配层） | `edit_canvas` 工具说明同步视频角色卡规则；`set_node_prompt` 补出 `Model.Description`；外部 `get_capabilities` 自动发现模型与参数键摘要 | `canvasTool.Info` | 无新增状态 | `creativemcp` → `creativeagent` → `creativegeneration`、`creativecanvas` | `backend/internal/creativeagent/canvas_tools.go` |
| 前端画布编辑器（UI 状态） | 放宽角色卡拖连/选参考至 `core.video`；参数组件去 Image 化命名并渲染 `duration` 滑块与 `adaptive`（不禁用 `resolution`）；修正空节点比例解析与 `21:9` 最小高度兜底；首尾帧展示图片槽位与角标 | `acceptsCharacterReference`、`generationParameterKeys`、`optionLabel`、`generationSummary`、`emptyNodeRatio`、`GenerationParameters`、`RatioGlyph`、`fitEmptyNode` | 草稿与本地选区状态 | 消费 OpenAPI `schema.d.ts` 的可选字段 `modes` | `frontend/src/creative-canvas/editor/` |

## 关键机制

### 1. 共享编排内核、多供应商优先级装配与故障切换路由

- **共享注册与路由准备（`creativegeneration/policy_route.go` + `aicodewith.go` + `video.go`）**：
  - 将原 `aicodewith.go` 中通用的分组登记、参数聚合、路由准备抽离为 `policyRegistrations(svc, spec, policies)`、`policyParameters(base, candidates)` 与 `prepareGenerationRoute(ctx, tx, in, spec, policies)`，图像与视频仅声明各自的 `policySpec`（`kind`、`mode`、`labels`、`descriptions`、`baseParameters`、`deadline`、`deploymentValidity`）。
  - `policyParameters(base, candidates)` 统一遍历**每个候选部署的全部 `p.Definition.Modes`**，合并合法选项并按 `base` 规范顺序排列（视频参数顺序：`resolution` → `duration` → `aspect_ratio`，其中 `aspect_ratio` 规范顺序为 `adaptive`, `16:9`, `9:16`, `4:3`, `3:4`, `1:1`, `21:9`），默认值取首个含该键的模式（`minimax-h3` 首模式 `text_to_video` 默认 `16:9 / 2K / 5`）。
  - `prepareGenerationRoute` 执行流程：
    1. **在候选循环外只读一次** `creativecanvas.GenerationDraftInTx(ctx, tx, in)`、`s.media.GenerationReferencesInTx(ctx, tx, sources)` 与 `gw.ReadGenerationFacts(ctx, baseReq, s.media.GenerationReaderInTx(tx))`，核对 `draft.ModelKey == spec.modelKey`。
    2. 按配置优先级遍历 `policies`：
       - 对每个候选构造 `req`（已冻结 `frozenParameters` 时使用之，否则使用 `draft.Parameters`；视频 `Mode: ""` 由 `CompiledGenerationPolicy.Prepare` 自动唯一匹配模式，图像沿用 `spec.mode`），调用 `p.Policy.Prepare(req, facts)`。
       - `GenerationDeny`：先跑 `characterPolicyIssue(draft.Characters, refs, result.Issues)`，若命中则记录最大 `Limit` 的 `*CharacterGenerationError` 后 `continue`；否则 `continue`。非 `Allow`（如 `NeedsFacts`）返回 `gw.ErrUnavailable`。
       - 若本候选通过 `Prepare`：先取 `rev := DeploymentRevisionInTx`，调用 `CheckDeploymentInTx(ctx, tx, p.Definition, rev)`；若 `ErrUnavailable`/`ErrConflict`，置 `compatible = true` 并 `continue`（**此时绝不冻结 `frozenParameters`**！）。
       - 当 `len(selected.Route) == 0`（首个真正可用候选）：冻结 `baseDef = p.Definition`、`baseInput = json.Marshal(snap.Request.Input)`、`frozenParameters = snap.Request.Input.Parameters`，记录 `selected`（含 `Deadline = now + spec.deadline`）与 `revision`，并将首候选追加进 `selected.Route`。
       - 当 `len(selected.Route) > 0`（后续备用候选）：校验 `len(selected.Route) < 8`、部署 ID 未重复、`p.Definition.Currency == baseDef.Currency`、`bytes.Equal(baseInput, candInput)`，任一不符即 `continue` 跳过，避免 `PrepareRouteInTx` 拒绝整条路由；全部通过则追加进 `selected.Route`。
    3. 循环结束若 `len(selected.Route) == 0`：`compatible == true` 返回 `gw.ErrUnavailable`；存在 `characterLimit` 返回之；否则返回 `creativeops.ErrValidation`。
- **精确部署登记与 `ffprobe` 能力门禁（`product.go`、`compose.go`）**：
  - `Product.request` 在进入 `Executor.Run` 之前先解码 `RequestExecutionInput` 并只读查询 `(canvas_id, node_id, revision)` 对应的 `model_key`；命中则仅调用 `p.registrations[key].Ensure(ctx, scope)`，未命中（含幂等重放或草稿已过期）则跳过 `Ensure` 直接交给 `Executor.Run` 处理，避免无关视频部署影响既有生图与幂等重放。
  - `Compose` 定义 `canonicalVideoModels = []string{"minimax-h3"}`，将 `mergeImagePoliciesByPriority` 泛化为 `mergePoliciesByPriority(canonical []string, suppliers ...[]gw.GenerationPolicy)`；有凭证时装配在途任务恢复适配器与取件器，目录和新提交另受 MP4 校验能力约束。使用 `gw.NewHTTPClient(videoHTTPTimeout)`（3 分钟）和 `creativemedia.NewGenerationHTTPFetcher(gw.RunningHubResultHosts())`。
  - 后续接入第二家视频供应商需配齐：策略（`[]gw.GenerationPolicy`）、适配器（`DeploymentID/AdapterVersion`）、按部署注册的取件 fetcher、凭证可用性回调及（若计费）可冻结报价规则，然后按优先级排入 `mergePoliciesByPriority`。
- **精确失败归类与故障切换决策（与 `generation_runninghub.go` / `generation_route.go` 严格对齐）**：
  每候选**最多 2 次提交（含首次）**，失败退避 5 秒，最多 8 候选，共享同一绝对业务截止：

| 场景与失败分类（`failure_class`） | 触发来源（含 RunningHub 错误码） | 路由决策 | 副作用与结果 |
|---|---|---|---|
| **明确未受理拒收**（无 `taskId`）：`credential_refused`、`insufficient_balance`、`deployment_unavailable` | HTTP 401/403/402，RunningHub `412/802/811/1002/1014`、`416/812`，或部署停用 | `routeFailover` | 5 秒后立即切换至下一优先级候选；无备用则终止路由 |
| **明确未受理拒收**（无 `taskId`）：`rate_limited`；或 **发单前瞬时未派发** `not_dispatched` | RunningHub 无 ID 的 `415/421/1003/1011`；上传阶段瞬时网络/对象读错或 `<15s` 余量不足 | `routeRetry` | 5 秒后同候选重试至第 2 次提交（含首次）；仍失败则切备选 |
| **发单前永久本地拒绝**（无 `taskId`）：`invalid_parameter` / `generation_failed` | 上传前格式/大小超限、冻结摘要/字节不符、参考撤权 | `routeStop` | 立即结束路由、释放预留，不重试不切换，绝不误标受理未知 |
| **明确未受理拒收**（无 `taskId`）：`invalid_parameter`、`content_rejected` | RunningHub 无 ID 的 `301/433/803/809/1007-1009/1101`、`1501/1505` | `routeStop` | 立即结束路由，不重试不切换 |
| **无 `taskId` 的不确定提交错误**（受理未知） | 无 ID 的 `1005/1010/1012`、`1006/1504`、HTTP 5xx、建连后传输错误、响应不可解码或未知错误码 | 返回 `ErrProtocol`/error → `submission_outcome_unknown` | 进入待核实，**绝不重试也不切换**，防止重复付费 |
| **已知 `taskId` 查询返回 `FAILED`**（有终态证据） | `Observe` 读到 `FAILED`：`server_error` (`1005/1010/1012`) / `execution_timeout` (`1006/1504`) 走 `routeRetry`；`credential_refused`/`insufficient_balance` 走 `routeFailover`；其余 `routeStop` | 按终态错误码决策 | 已知任务明确失败后才安全重试/切换 |
| **已知 `taskId` 查询暂时失败** | `/openapi/v2/query` 瞬时超时/5xx | 退避重查（上限 `1m`） | 不受盲失败次数限制，持续观察直到终态或截止 |

### 2. 分层时限、业务截止钳位与 MiniMax H3 策略规则

- **阶段时限与业务截止钳位（`llmgateway/generation_runtime.go`、`generation_dispatch.go`）**：
  - 新增 `videoSubmitCallLifetime = 3 * time.Minute`、`videoSubmitLease = 4 * time.Minute`（图像与观察/取消维持 `generationCallLifetime = 2m`、`generationLease = 3m`）。
  - `generationAction` 携带 `deadline time.Time`（取自 `request.deadline`）。`beginGeneration` 对 `GenerationVideo` 使用 `videoSubmitLease`；`advanceGeneration` 仅对 `action.kind == "submit"` 计算 `callDeadline = min(now + callLifetime, action.deadline)`（若已无剩余时间则直接收为 `not_dispatched` 避免越界发单）；`observe`/`cancel` 不受 `request.deadline` 钳位以保证事后对账恢复。
- **MiniMax H3 策略定义（`llmgateway/generation_runninghub_video_policy.go`）**：
  编译单一逻辑模型 `minimax-h3` 的三模式互斥策略（`Billing: GenerationBillingDisabled`，编译后提示词 `1..16000` 码点，输出约束 `Kind: GenerationVideo, MinOutputs: 1, MaxOutputs: 1, MIMEs: ["video/mp4"], MaxBytes: 250 << 20`）：

| 逻辑模型 / 模式 | `InputSchema` 约束 | 规则集（`Rules`） | 上游端点与载荷映射 |
|---|---|---|---|
| `minimax-h3` / `text_to_video` | `parameters`: `generation_mode` ∈ `{"reference"}`（默认 `"reference"`）、`aspect_ratio` ∈ `{21:9,16:9,4:3,1:1,3:4,9:16}`（**不含 `adaptive`**）、`resolution` ∈ `{768P,2K}`、`duration` ∈ `{"5".."15"}`；`references[].kind` ∈ `{"text"}` | 无额外参考规则（任意媒体参考在 `InputSchema` 淘汰，不产生 `constraint_failed`） | `POST /openapi/v2/minimax/hailuo-h3/text-to-video`：`prompt`, `resolution`, `duration`, `ratio` ← `aspect_ratio`, `aigc_watermark: false`（不发 `generation_mode`） |
| `minimax-h3` / `multimodal_to_video` | `parameters`: `generation_mode` ∈ `{"reference"}`（默认 `"reference"`）、`aspect_ratio` ∈ `{adaptive,21:9,16:9,4:3,1:1,3:4,9:16}`、`resolution` ∈ `{768P,2K}`、`duration` ∈ `{"5".."15"}`（默认 `reference / 16:9 / 2K / 5`）；`references[].kind` ∈ `{"image","video","audio","text"}` | `has_media_reference`: `any(image_count ≥ 1, video_count ≥ 1, audio_count ≥ 1)`；`reference_count`（无 `When`）：`image` count ≤ 9；`image` mime ∈ `{jpeg,png,webp}` & bytes ≤ `30_000_000`；`video` count ≤ 3, mime ∈ `{video/mp4}`, bytes ≤ `50_000_000`；`audio` count ≤ 3, mime ∈ `{audio/mpeg,audio/wav}`, bytes ≤ `15_000_000` | `POST /openapi/v2/minimax/hailuo-h3/multimodal-to-video`：`prompt`（不扩长线协议编号对齐）, `resolution`, `duration`, `ratio` ← `aspect_ratio`, `aigc_watermark: false`, 非空时附 `imageUrls` / `videoUrls` / `audioUrls` |
| `minimax-h3` / `image_to_video` | `parameters`: `required: ["generation_mode"]`，`generation_mode` ∈ `{"frames"}`（无默认值）、`resolution` ∈ `{768P,2K}`、`duration` ∈ `{"5".."15"}`（`additionalProperties: false`，**禁止 `aspect_ratio`**）；`references[].kind` ∈ `{"image","text"}` | **`reference_image_min`** (`count >= 1`) 与 **`reference_count`**（无 `When`，`count <= 2`）拆为两条独立规则，使既有 `characterPolicyIssue` 直接解析单元素上限 `Expected=[2]`；`image`: mime ∈ `{jpeg,png,webp}`, bytes ≤ `30_000_000` | `POST /openapi/v2/minimax/hailuo-h3/image-to-video`：`prompt`（不扩长首尾帧对齐）, `resolution`, `duration`, `firstFrameUrl` ← 第 1 张图，存在第 2 张时附 `lastFrameUrl`, `aigc_watermark: false`（不发 `ratio` 与 `generation_mode`） |

### 3. 逐文件流式验真并发上传与线协议提示词对齐

`RunningHubVideos.Submit` 的参考外发与请求构造流程：

```text
1. 全量内存预检：遍历 req.Input.References，过滤 GenerationText 收集媒体参考 mediaRefs（记录原始全局 1-based ordinal 与类型内 1-based 序号）：
   - 校验 ref.MIME 与单类十进制字节上限（图 30MB / 视频 50MB / 音频 15MB）；
   - 任一不符直接返回 GenerationEvent{State: GenerationRejected, ErrorCode: "invalid_parameter"}（routeStop，零外发）。
2. 有界并发（≤3 worker，errgroup.WithContext），结果写入 uploaded[len(mediaRefs)] 保持原序：
   a. OpenGenerationReference(subCtx, ref) 获取受保护只读流，立即 defer rc.Close()。
   b. 创建私有临时文件 os.CreateTemp("", "runninghub-video-ref-*")（defer Close & Remove），
      流式拷贝并同步计算 SHA-256（io.LimitReader(rc, ref.ByteSize+1)）。
   c. 核对 written == ref.ByteSize 且 hex(sha256) == ref.Digest；任一不符标为永久本地冲突错误（零字节外发该文件）。
   d. tmp.Seek(0, io.SeekStart)；构造 multipart 头尾 prefix / suffix，计算精确 Content-Length，
      通过共享 doReader 流式 POST /openapi/v2/media/upload/binary（禁止重定向）。
   e. 校验上传响应：HTTP 200、code == 0、data.type == string(ref.Kind)、data.download_url 命中
      uploadHosts = append(RunningHubResultHosts(), "rh-hk-images-switch.xiaoyaoyou.com")；失败日志仅记 locationOrigin。
3. g.Wait() 确保取消并回收全部兄弟 worker 的源流与临时文件后分类返回：
   - 永久本地失败（格式/大小/摘要冲突/撤权）→ 返回 GenerationRejected（invalid_parameter / generation_failed → routeStop）；
   - 瞬时读取/上传失败 → 返回 ErrNotDispatched（routeRetry / failover）。
4. 全部上传完成后复查 ctx.Deadline()（已受业务截止钳位）：剩余 < 15s → 返回 ErrNotDispatched。
5. 线协议提示词对齐：若 req.Input.Prompt 含 "\n\n参考编号说明："，按 mediaRefs 的 (kind, perKindIdx, globalOrdinal) 确定性改写该说明段：
   - multimodal_to_video："[图k] 对应附件第 N 项" → "[图k] 对应参考图第 k 张"（视频/音频同理）；
   - image_to_video："[图1] 对应附件第 N 项" → "[图1] 对应首帧图"，"[图2] 对应附件第 N 项" → "[图2] 对应尾帧图"。
6. POST 对应 H3 端点；严格按第 1 节失败表区分明确拒收、受理未知（ErrProtocol）与成功受理。
```

### 4. 统一取件白名单与 `creativemedia` 校验入库

- `RunningHubResultHosts()` 统一维护 4 个精确 HTTPS 主机（`RunningHubImageHosts()` 直接委托复用）：
  - `rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com`（2026-12-04 两轮实测全部 5 次成功样本）
  - `rh-images-1252422369.cos.ap-beijing.myqcloud.com`、`rh-images-switch-1252422369.cos.ap-guangzhou.myqcloud.com`、`rh-images.xiaoyaoyou.com`
- `RunningHubVideos.event` 仅在 `status == "SUCCESS"`、`len(results) == 1`、`strings.ToLower(outputType) == "mp4"` 且 `runningHubURL(url, RunningHubResultHosts())` 时返回 `GenerationCompleted`，附 `GeneratedMedia{MIME: "video/mp4", ByteSize: 250 << 20, SizeIsLimit: true, FetchURL: out.URL, ExpiresAt: now + 15m}` 与 `RefreshableMedia: true`。
- 入库沿用既有 `creativemedia.Service.PrepareGeneratedMedia`（4 分钟超时，校验 `video/mp4`、`h264/hevc/av1 + aac/mp3` 与 10 分钟平台上限；注：不核对供应商请求秒数精确值或外部输出摘要）与 `creativecanvas.PublishGenerationExecution`（按节点是否改动、主版本是否固定与截止时间决定采用与 `fitMediaSize`）。

### 5. 角色卡连到 `core.video` 与助手工具适配

- 后端 `creativecanvas/character_node.go:acceptsCharacterReference` 与前端 `frontend/src/creative-canvas/editor/assetPlacement.ts:acceptsCharacterReference` 同步放行 `core.image || core.video`。
- `creativeagent/canvas_tools.go`：`edit_canvas` 工具说明同步为「将它连到图片或视频生成节点」；`set_node_prompt` 在每个模型条目中附出 `m.Description`，使内置助手直接了解 `minimax-h3` 多模态条件与 `generation_mode=frames` 首尾帧顺序。
- `creativegeneration/agent.go`：
  - `AgentRefusal` 最优先检查 `*creativecanvas.CharacterGenerationError` 并格式化为清晰 `*Refusal`（超限时列出上限、总数及各角色卡名与贡献张数；坏图时列出角色卡名与具体第 N 张参考图）。
  - `submitNode` 拦截视频模型（`m.Kind == "video"`）的普通 `ErrValidation`（非 `CharacterGenerationError`/非 `*Refusal`），按 `m.Key` 返回准确的视频拒绝文案（同时保留裸 `AgentRefusal(creativeops.ErrValidation)` 既有语义以兼容现有单测）。

### 6. 前端参数面板重构与空节点画幅兜底

- **命名去「Image」化与控件扩展**：
  - `frontend/src/creative-canvas/editor/generation.ts`：重命名 `generationParameterKeys = ['generation_mode', 'aspect_ratio', 'quality', 'resolution', 'duration', 'background', 'count']` 与 `generationSummary`；`optionLabels.aspect_ratio` 补充 `adaptive: '自适应'`；`optionLabel` 对 `duration` 返回 `` `${value}秒` ``；`generationSummary` 在 `resolution` 后拼接 `duration`，仅 `ratio === 'auto'` 时省略 `resolution`（`adaptive` 保留 `resolution`）。新增纯函数 `emptyNodeRatio(node, draft, catalog)` 统一计算空节点比例显示值（无 `aspect_ratio` 字段的模型返回 `'first_frame'`，其余优先草稿显式值 → 目录默认值 → `''`）。
  - `frontend/src/creative-canvas/editor/GenerationParameters.tsx`（由 `ImageParameters.tsx` 重命名）与 `generation.css`：`RatioGlyph` 对 `auto` 与 `adaptive` 渲染虚线方框图标；`autoRatio` 保持 `=== 'auto'`（选 `adaptive` 不禁用 `resolution`）；连续时长使用 `.cc-range-input` 滑块。
- **空节点尺寸与参考角标修复**：
  - `NodeGenerationPanel.tsx`：`fitEmptyNode` 通过 `emptyNodePreviewSize` 和画布 outbox 调整尺寸，空视频节点等比缩放并兜底 `minNodeHeight = 100`（若按当前宽度算出的高度 `< 100`，则以高度 `100` 反算宽度并钳位在 `[160, 1200]`），消除宽 160 选 `21:9` 触发服务端 400 的问题；选中 `generation_mode=frames` 时在参考槽位上展示「首帧」/「尾帧」角标（按既有 `promptReferences` 顺序，不做拖拽重排）。
  - `WorkspacePage.tsx` 与 `CanvasView.tsx`：`draftRatios` 调用 `emptyNodeRatio` 为空媒体节点提供精确显示值（本地草稿覆盖旧服务端值不闪跳）；`emptyRatio` 增加 `adaptive → '自适应'`、`first_frame → '随首帧'`。

## 接口与数据契约

- 契约状态：**扩展**（公开 HTTP OpenAPI `api/openapi.yaml` 仅向 `CreativeGenerationParameter` 新增向后兼容可选字段 `modes?: string[]`，数据库表结构**不变**；LTI 项目契约按需扩展）。
- 契约引用与变更：正式契约增量定义于本 Feature 的 [contracts.md](contracts.md)，包含：
  - `glossary: MODIFY 角色卡`
  - `architecture: ADD 视频生成与多供应商路由`
  - `patterns: MODIFY 角色卡展开为生成参考`
  - `data: MODIFY 角色卡节点`
  - `api: ADD 画布视频生成模型目录与提交`（已与 `httpapi/creative_canvas.go` 真实错误码、混合计费阶段与查询权限完全对齐）。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/creativecanvas/execution.go` | 修改 | 按版本 ID 核对本次执行的结果是否仍在显示，避免固定主版本时误报切换 |
| `backend/internal/platform/llmgateway/generation_runninghub_test.go` | 修改 | 覆盖图片与视频共用的矛盾受理响应 |
| `frontend/src/creative-canvas/editor/queue.ts` | 修改 | 提供尚未被快照吸收的保存回执，保持空节点比例稳定 |
| `frontend/src/creative-canvas/editor/outbox.ts` | 修改 | 按目标节点已有最大序号追加参考边，避免首尾帧预览颠倒 |
| `frontend/src/creative-canvas/editor/MediaView.tsx` | 修改 | 在引用选择按钮内显示非交互失败占位 |
| `frontend/scripts/creative-canvas-sync-stabilize.test.ts` | 修改 | 回归首尾帧待确认顺序与延迟快照下的比例显示 |
| `api/openapi.yaml` | 修改 | 为 `CreativeGenerationParameter` 新增向后兼容可选属性 `modes?: string[]` |
| `backend/internal/platform/httpapi/api.gen.go` | 修改 | `make generate` 同步生成 `CreativeGenerationParameter.Modes` |
| `frontend/src/api/schema.d.ts` | 修改 | `make generate` 同步生成 `CreativeGenerationParameter.modes` |
| `backend/internal/platform/llmgateway/generation_image_policy.go` | 修改 | 提炼 `GenerationPolicy`（保留 `ImagePolicy` 兼容别名）及共享输入 Schema 构造辅助 |
| `backend/internal/platform/llmgateway/generation_runtime.go` | 修改 | 新增视频提交时限/租约常量（`videoSubmitCallLifetime = 3m`、`videoSubmitLease = 4m`） |
| `backend/internal/platform/llmgateway/generation_dispatch.go` | 修改 | `generationAction` 携带 `deadline`，`beginGeneration` 为视频提交使用 4m 租约，`advanceGeneration` 仅对 `submit` 以业务截止钳位 `callCtx` |
| `backend/internal/platform/llmgateway/generation_runninghub.go` | 修改 | 抽离共享 `doReader`、任务查询、5xx/矛盾响应体优先判 `ErrProtocol`、错误码映射与单一结果白名单 `RunningHubResultHosts()` |
| `backend/internal/platform/llmgateway/generation_runninghub_video.go` | 新增 | 实现 `RunningHubVideos` 适配器、全量预检与 ≤3 路流式验摘要并发上传、锚定后缀且不扩长的提示词对齐、三端点载荷翻译与 MP4 解析 |
| `backend/internal/platform/llmgateway/generation_runninghub_video_policy.go` | 新增 | 实现 `RunningHubVideoModels()`、`RunningHubVideoPolicies()` 与单一 `minimax-h3` 三模式互斥策略（`generation_mode = reference | frames`） |
| `backend/internal/platform/llmgateway/generation_billing.go` | 修改 | 为 `*RunningHubVideos` 声明 `ProvidesUsageEvidence() bool { return false }` |
| `backend/internal/platform/llmgateway/generation_runninghub_video_test.go` | 新增 | 离线 TLS 协议单测：三模式互斥、提交截止钳位、5xx/矛盾 `taskId` 单次提交回归、永久/瞬时错误分类、摘要篡改零外发与流关闭、提示词锚点与边界断言 |
| `backend/internal/platform/llmgateway/runninghub_video_live_test.go` | 新增 | `RUNNINGHUB_VIDEO_LIVE=1` 门控低成本协议抽验测试（`768P/5s`，复用生产 `GenerationHTTPFetcher` + `creativemedia.Verifier`） |
| `backend/internal/creativemedia/generation_reference.go` | 修改 | 在面向网关的参考读取边界将撤权/缺失/大小不符双层包装为 `llmgateway.ErrNotFound`，确保永久不可用立刻 `routeStop` 且保留原错误语义 |
| `backend/internal/creativegeneration/policy_route.go` | 新增 | 提炼图像与视频共享的 `policyRegistrations`（注册期按部署去重）、`policyParameters`（跨候选×跨模式聚合及 `Modes` 自动推导）、`prepareGenerationRoute`（单次读库、首个可用候选冻结参数、预留上界与一致性过滤） |
| `backend/internal/creativegeneration/aicodewith.go` | 修改 | `ImageRegistrations` 改为调用共享 `policyRegistrations` 内核，清理重复路由准备代码 |
| `backend/internal/creativegeneration/video.go` | 新增 | 声明 `videoDeadline`（25m）、`VideoParameters()`（含 `generation_mode`）、单一 `minimax-h3` 标签/描述与薄入口 `VideoRegistrations` |
| `backend/internal/creativegeneration/product.go` | 修改 | `Parameter` 补充 `Modes`；`Product.request` 先查幂等回执再按目标草稿 `model_key` 精确 `Ensure` |
| `backend/internal/creativegeneration/compose.go` | 修改 | 泛化 `mergePoliciesByPriority`；配齐凭证时始终装配恢复用视频适配器与取件器，仅在具备 `video/mp4` 能力时向目录暴露视频模型 |
| `backend/internal/creativegeneration/agent.go` | 修改 | `DraftParameters` 校验 `Parameter.Modes`；`AgentRefusal` 优先格式化 `CharacterGenerationError` 并保留 `creativeops.Public`；`submitNode` 按 `generation_mode` 返回视频拒绝文案 |
| `backend/internal/creativegeneration/compose_test.go` | 修改 | 更新凭证组合、缺失 `video/mp4` 能力与 `minimax-h3` 目录 `Modes` 推导断言 |
| `backend/internal/creativegeneration/image_test.go` | 修改 | 适配包含单一视频模型后的模型总数断言（8 → 9） |
| `backend/internal/creativegeneration/video_test.go` | 新增 | 集成测试：视频注册、参数 `Modes`、精准 `Ensure`/重放免 `Ensure`、无 `ffprobe` 恢复、真实 opener 撤权直停、三模式路由、混合计费/重复部署故障切换与角色卡诊断 |
| `backend/internal/creativecanvas/character_node.go` | 修改 | `acceptsCharacterReference` 放宽至 `core.image` 与 `core.video` |
| `backend/internal/creativecanvas/character_integration_test.go` | 修改 | 补充角色卡连到 `core.video` 展开、溯源、真实删除型 GC 后读回及连非生成节点仍被拒的集成测试 |
| `backend/internal/creativeagent/canvas_tools.go` | 修改 | `edit_canvas` 同步视频角色卡说明；`set_node_prompt` 输出 `Model.Description` 与 `Parameter.Modes` 适用模式说明 |
| `frontend/src/creative-canvas/editor/assetPlacement.ts` | 修改 | `acceptsCharacterReference` 放宽至 `core.image` 与 `core.video` |
| `frontend/src/creative-canvas/editor/generation.ts` | 修改 | 重命名参数辅助，新增 `activeGenerationMode` / `visibleParameters` / `applyGenerationMode` / `consecutiveIntegerOptions` / `framesReferenceAnalysis` / `eligibleCanvasReferenceNodes`，更新 `generationSummary`（首段显性模式）与 `emptyNodeRatio` |
| `frontend/src/creative-canvas/editor/GenerationParameters.tsx` | 新增 | 替代 `ImageParameters.tsx`（原文件移除），新增 TapNow 分段模式 Tab、连续时长滑块与 `modes` 驱动显隐，`RatioGlyph` 适配 `adaptive` 虚线图标 |
| `frontend/src/creative-canvas/editor/ImageParameters.tsx` | 删除 | 已被通用 `GenerationParameters.tsx` 替代 |
| `frontend/src/creative-canvas/editor/GenerationReference.tsx` | 修改 | 支持 `sourceID` 订阅 `useLocalMedia`，本机上传中的参考节点即时显示本地缩略图与状态 |
| `frontend/src/creative-canvas/editor/LibraryDrawer.tsx` | 修改 | `LibraryTask` 的 `pick` 任务支持可选 `mediaKind`、`maxSelect`、`insertMention`、`slotLabel` 以支持首尾帧单图筛选 |
| `frontend/src/creative-canvas/editor/NodeGenerationPanel.tsx` | 修改 | 接入模式 Tab 切换与公共参数保留；首尾帧模式渲染 `首帧`/`尾帧` 视觉槽位（含拖拽与本机上传）；全能参考模式渲染 `+`/`×` 三选一菜单（从画布添加 / 从本机上传 / 从资产库选择） |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx` | 修改 | 抽出左侧避让布局辅助；新增节点内本机上传参考（自动创建媒体节点并连线，保持视频节点选中且支持撤销）；接入 `emptyNodeRatio` 与单帧资产库选择 |
| `frontend/src/creative-canvas/editor/CanvasView.tsx` | 修改 | `emptyRatio` 将 `adaptive` 渲染为「自适应」、`first_frame` 渲染为「随首帧」；补齐 `generationCatalog` Hook 依赖 |
| `frontend/src/creative-canvas/editor/generation.css` | 修改 | 新增 TapNow 分段 Tab、时长滑块、首尾帧视觉槽位卡片及 `+` 三选一浮层菜单样式 |
| `frontend/scripts/creative-generation.test.ts` | 修改 | 覆盖模式切换与 `modes` 裁剪、连续时长滑块判定、摘要、`emptyNodeRatio`、首尾帧参考分析与画布候选环路/模式过滤单测 |
| `docs/dev/creative-generation-routing.md` | 修改 | 同步单一 `minimax-h3` 视频模型、三模式路由、参数 `Modes` 元数据与两轮实测基线运维说明 |

## 验证与交付

### 验收映射与验证方法

| 验收组（proposal） | 验证手段 | 完成判据 |
|---|---|---|
| 1. 目录、装配、精确 `Ensure` 与多供应商优先级故障切换 | `make check-go PKG=./internal/creativegeneration/...`（`compose_test.go`、`video_test.go`） | 有/无 `RUNNINGHUB_API_KEY` 与有无 `video/mp4` 能力目录正确；精确 `Ensure` 不跨模型阻塞；主候选被禁用但默认与备选不同时不报版本冲突；不兼容备选（额外默认/异币种/超 8 候选）跳过不毒化主候选；明确拒收或已知任务耗尽 2 次提交后切换备选且仅发布一次 |
| 2. `minimax-h3` 文生与多模态 | `make check-go PKG=./internal/platform/llmgateway/...` + `creativegeneration/video_test.go` | 文生走 `text-to-video`、`aspect_ratio→ratio`、`aigc_watermark=false`；多模态走 `multimodal-to-video` 且最终 `prompt` 编号说明与 `imageUrls/videoUrls/audioUrls` 一致；无参考选 `adaptive`、超限/非法格式/编译后空提示词预检拒绝 |
| 3. `generation_mode=frames` 首尾帧 | 同上 | 单首帧与双帧按序映射 `firstFrameUrl`/`lastFrameUrl`、不发 `ratio` 且提示词对齐首尾帧；0 图、>2 图、含音视频参考、传 `aspect_ratio` 预检拒绝 |
| 4. 角色卡连到视频节点 | `make check-go PKG=./internal/creativecanvas/...` + `creativegeneration/video_test.go` | `core.character → core.video` 展开、提示词（不含 `aliases`）、溯源与删卡 GC 后可读均通过；超限（9 / 2）与坏图返回 422 结构化详情及助手富文本拒绝；连非生成节点仍被拒 |
| 5. 前端参数面板、空节点几何与助手工具 | `cd frontend && node --test --experimental-transform-types scripts/creative-generation.test.ts scripts/creative-generation-catalog.test.ts` + `npm --prefix frontend run build` + `make check-go PKG=./internal/creativeagent/...` + 浏览器实测空视频节点面板与样式 | `duration` 6 列网格与摘要清晰；`adaptive` 不禁用 `resolution`；空节点默认 `16:9` / 首尾帧「随首帧」 / 宽 160 选 `21:9` 高度 ≥100；外部 `get_capabilities` 与内置 `set_node_prompt`/`generate_node` 均符合各自契约 |
| 6. 安全边界、时限钳位与低成本协议抽验 | `llmgateway` 离线测试 + `RUNNINGHUB_VIDEO_LIVE=1 go test -v ./internal/platform/llmgateway -run '^TestLiveRunningHubVideos$' -timeout 30m -count=1` | 业务截止钳位生效；无 ID 不确定错误停在 `submission_outcome_unknown` 不重试；永久本地错误走 `routeStop` 且坏文件零外发、全部流与临时文件释放；低成本 `768P/5s` 协议抽验覆盖三端点并通过 `creativemedia.Verifier`（注：该抽验验证协议互通，不作为 `2K/15s` 最大容量压测证据） |
| 回归范围（未改但受影响调用方） | `creativegeneration` 全部生图路由测试、`llmgateway` RunningHub 生图与路由测试、`creativemedia` 校验与取件测试、`creativeagent` / `creativemcp` 测试 | 既有 8 个生图模型目录、混合路由、角色卡生图与外部 MCP 自检全部绿灯，无回归 |

### 观测、交付顺序与回滚

- **日志与观测**：完全复用既有结构化日志链（`creative generation node failed` → `generation provider outcome` → `generation provider call failed`），上传/提交诊断仅记录参考下标、修订 ID、格式、字节数、耗时与 `locationOrigin(url)`，严禁输出提示词、签名 URL 参数或 API Key。
- **交付与部署**：无数据库迁移、无 OpenAPI 破坏性改动。后端改动需让 API（`cmd/server`）与 Worker（`cmd/creative-worker`）**同步发布与重启**，确保两端共享同一份 `Compose` 策略、提交时限与取件白名单；前端可同步或随后发布。
- **回滚**：移除 `RUNNINGHUB_API_KEY` 会同时关闭 RunningHub 图/视频模型；若仅需单独下线视频模型，从 `Compose` 目录注册中移除视频模型，同时**保留在途部署的凭证、适配器注册与 `cfg.Fetchers[deploymentID]`** 待在途视频任务收尾入库后再清理，避免正在入库的成功视频因缺失 fetcher 返回 `ErrUnavailable`。

## 未决事项

当前实施所需的全部外部协议事实已于 2026-12-04 两轮真实探测确认，无阻塞实施的未决事项。以下为后续独立迭代议题（不影响本次交付）：

| 议题 | 影响范围 | 解决方式 | 时点 |
|---|---|---|---|
| 接入第二家视频供应商与多候选目录复合修订 | `creativegeneration/compose.go`、`policy_route.go` | 为新供应商补齐策略、适配器、fetcher、凭证与计费声明后排入 `mergePoliciesByPriority`；若次候选改变可见目录参数，同步升级 `configuration_revision` 为多候选复合修订 | 接入第二家视频供应商时 |
| RunningHub 视频真实计费与 `2K/15s` 容量基线观测 | `llmgateway` 计费策略与运维监控 | 待核实 RunningHub 视频账单口径后独立建 change 启用 `Billing`，并结合线上监控校准 25 分钟总截止与 3 分钟提交上限 | 后续独立 change / 上线观测 |
