<!-- 本 Feature 的目标契约，批准前为草稿，不代表项目当前已实现。 -->

## glossary: MODIFY 角色卡

- 定义：一个虚构角色可复用的视觉身份，存在资产库里。由 1–4 张参考图和一段外貌描述组成，可以附上所属 IP、作品和来源备注，生成图片或视频时作为稳定参考。有版本，修改即产生新版本。
- 不是：一张普通图片资产（角色卡引用图片，自己不是图片）；不是策划文档里的「人设」（策划的人设以后引用角色卡）；不是真人（只支持虚构角色）；不是造型（同一角色换装是另一张角色卡）。
- 边界场景：同一角色的常服和战斗服是两张角色卡，用「版本说明」区分（「芙宁娜 · 常服」「芙宁娜 · 泳装」），不是一张卡下的两个造型。
- 拼写：代码 `character`；资产 `kind = "character"`；节点 `core.character`；界面「角色卡」；字段 `views`（界面「参考图」）、`sources`（界面「原始素材」）、`appearance`（界面「外貌描述」）、`ip`（界面「所属 IP」）、`work`（界面「作品」）、`variant`（界面「版本说明」）、`aliases`（界面「别名」）。

## architecture: ADD 视频生成与多供应商路由

### 职责与边界
- 视频生成沿用既有图像生成底座（`llmgateway` 策略引擎 + `llm_generation_routes` 故障切换路由 + `creativegeneration` 共享编排 + `creativemedia` 校验入库 + `creativecanvas` 版本发布），不新增独立任务表、数据库迁移或公开 OpenAPI 破坏性字段。
- `backend/internal/platform/llmgateway`：
  - 统一生成部署策略绑定 `GenerationPolicy`（保留 `ImagePolicy` 兼容别名），支持单一逻辑模型 `minimax-h3` 下三模式互斥（以参数 `generation_mode = "reference" | "frames"` 区分全能参考与首尾帧，全能参考内部再按媒体参考数自动路由文生 vs 多模态）。
  - `RunningHubVideos`（`runninghub-videos-1`）负责 RunningHub 视频标准模型 API 翻译（`minimax/hailuo-h3/text-to-video`、`multimodal-to-video`、`image-to-video`）、不扩长的线协议参考编号对齐与 `/openapi/v2/query` 观察；声明 `ProvidesUsageEvidence() = false`（不接入供应商计费，实际预留语义由冻结策略的 `Billing` 决定）。
  - 参考外发守住可验收不变量：上传前全量核对参考元数据/格式/大小，逐文件流式核对冻结 SHA-256 与字节数后再以精确 `Content-Length` 有界并发（≤3 路）保序上传并及时关闭源流与临时资源，提交前保留 ≥15 秒余量；区分永久本地拒绝（含 `creativemedia/generation_reference.go` 边界翻译的撤权/缺失/大小不符）与瞬时未派发，HTTP 5xx 与矛盾携带 `taskId` 等不确定提交错误一律判 `ErrProtocol` 绝不重试。
  - `GenerationRuntime.advanceGeneration` 对 `submit` 阶段以业务截止时间钳位调用上下文，并为视频提交提供独立的调用时限（3 分钟）与租约（4 分钟），仍严格短于 Worker 步长租约（5 分钟）。
  - `RunningHubResultHosts()` 作为 RunningHub 结果取件精确 HTTPS 主机白名单的单一真源（`RunningHubImageHosts()` 委托复用），与上传回传域名隔离，禁止通配符与重定向。
- `backend/internal/creativegeneration`：
  - 图像与视频共用同一套策略注册、跨候选跨模式参数聚合（含按策略自动推导参数 `Modes`）与路由准备内核；注册期按部署 ID 去重，候选循环外仅读取一次画布草稿、参考与事实；仅在首个通过可用性检查的候选上冻结统一参数，并对后续备选过滤不满足路由一致性与预留上界的候选（不毒化主候选）。
  - `Compose` 以 `mergePoliciesByPriority` 按配置的供应商优先级顺序合并同名逻辑模型候选（接入新视频供应商时须配齐策略、适配器、取件 fetcher、凭证与计费声明）；配齐凭证时始终装配恢复用视频适配器与 fetcher，仅在核验 `creativemedia` 具备 `video/mp4` 校验能力（`ffprobe` 可用）后才向目录暴露视频模型；API（`cmd/server`）与 Worker（`cmd/creative-worker`）共用同一装配入口。
  - `Product.request` 先查幂等回执再按目标节点草稿的 `model_key` 精确 `Ensure` 对应模型部署，避免无关模型登记影响既有生图与幂等重放。
- `backend/internal/creativecanvas` 与前端 `frontend/src/creative-canvas/editor`：
  - `core.video` 节点继续复用既有草稿提示词、连线端口（`output` / `reference`）、版本管理、发布规则（`applied` / 固定主版本 / `conflicted` / `discarded` / `expired`）与视频播放器；`creativecanvas` 保持供应商无关，不修改扁平附件提示词契约。
  - `core.character` 节点开放连接到 `core.video` 的 `reference` 端口，沿用 `patterns: 角色卡展开为生成参考` 的统一展开、提示词追加、超限诊断与版本溯源/GC 持有规则。
  - 前端生成面板采用 TapNow 范式：`GenerationParameters` 顶部提供 `generation_mode` 分段 Tab（由目录 `modes` 自动显隐参数，切换保留公共参数），连续 `duration` 以滑块呈现，仅图片 `auto` 比例禁用 `resolution`，视频 `adaptive` 保持 `resolution` 可选；参考区在首尾帧模式下提供首帧/尾帧视觉槽位（传完首帧出可选尾帧），在全能参考模式下提供 `+`/`×` 三选一浮层（从画布添加、从本机上传自动建节点连线、从资产库选择）。
- 不职责：不新增画布 `first_frame` / `last_frame` 连线端口角色；不接入 RunningHub 供应商费用核算；不在服务端为助手 `read_asset` 做视频抽帧；不改变外部 MCP `get_capabilities` 只读投影结构。
- 依赖方向（无循环依赖）：`httpapi` / `creativeagent` → `creativegeneration` → `creativecanvas` / `creativemedia` / `platform/llmgateway`；`creativecanvas` 仍禁止导入 `creativemedia` 或 `llmgateway`；`creativemcp` 经 `creativeagent.ExternalTools` 自动暴露模型摘要，不硬编码模型清单。

### 关键数据流
- 目录发现：前端经 `GET /api/v1/creative/generation/catalog`（按账号能力过滤）、内置助手经 `set_node_prompt`（含完整选项、默认值与模式描述）、外部助手经 `get_capabilities`（部署级模型键、显示名、节点类型与参数键摘要）发现视频模型。
- 受理与路由冻结：提交 `POST /api/v1/creative/canvases/{id}/executions` → `Product.request` 按目标草稿 `model_key` 精确登记部署 → 共享路由准备核读取一次 `creativecanvas.GenerationDraftInTx`（含角色卡展开与提示词编译）、媒体参考与事实 → 按供应商优先级筛选兼容且可用候选，冻结统一参数与有序 `GenerationRouteCandidate` → `AdmitGenerationInTx` 与 `PrepareRouteInTx` 同事务落库并入队。
- 执行、故障切换与入库：`creative-worker` 推进 `AdvanceGeneration` → `RunningHubVideos.Submit` 预检并逐文件流式验真并发上传参考素材、对齐提示词编号后提交对应 H3 端点 → 轮询 `/openapi/v2/query`（明确未受理拒收或已知任务终态可恢复失败由 `llm_generation_routes` 自动重试或切往下一优先级供应商，共享约 25 分钟截止；无 `taskId` 的不确定错误停在待核实不重发）→ `SUCCESS` 后由受控 `GenerationHTTPFetcher(RunningHubResultHosts())` 流式下载并经 `creativemedia.Verifier`（`mimetype` + `ffprobe` 校验标准 MP4、`h264/hevc/av1 + aac/mp3` 及 10 分钟平台上限）入库 → `PublishGenerationExecution` 按发布资格登记节点新版本，符合条件时切换主版本并按视频真实宽高 `fitMediaSize`。

### 长期约束
- 无论当前接入 1 家还是多家视频供应商，视频模型生成一律走 `llm_generation_routes` 冻结路由，保持同候选可恢复重试、多供应商按优先级故障切换与单次发布的语义不变。
- 参考字节在外发前必须逐文件完成冻结 SHA-256 与字节数核对；被篡改或未授权文件绝不外发，严禁把签名 URL、提示词或凭证写入日志。

## patterns: MODIFY 角色卡展开为生成参考

- **约定**：角色卡在生成参考里**先展开、再做任何检查**。`creativecanvas` 提供一个带事务的展开步骤，接在 `orderedGenerationRefs`（纯图计算）之后，被三处共用：路由预检读草稿（`GenerationDraftInTx`，由 `creativegeneration` 的共享路由准备调用）、锁内受理（`generation.go` 中逐项核对参考的那段）、提示词编译（`CompileGenerationPromptInTx`）。三处拿到的有序参考和编译后的提示词完全相同，锁内受理照常逐项比对。规则：
  1. 参考来源的内容修订是 `kind = character` 时，在排序中的位置不变，替换成它的 `views`，按 `views` 的顺序依次排列，每张的 `role` 取原连线的 `role`。读集仍记原来的角色卡节点。
  2. 展开后的图片按现有规则编号 `[图1]`、`[图2]`…，并在「参考编号说明」中为角色卡展开出的每张图片附带角色名、中文视角标签（`front` 正面、`three_quarter` 四分之三侧、`side` 侧面、`back` 背面、`face` 脸部特写、`full_body` 全身、`detail` 细节、`turnaround` 设定图（多视角同框）、`other` 参考图）以及可选 `note`：
     - 无 `note`：`[图N] 对应附件第 N 项（角色「<name>」· <视角>）`
     - 有 `note`：`[图N] 对应附件第 N 项（角色「<name>」· <视角>：<note>）`
     - 非角色卡参考项格式保持不变（`[图N] 对应附件第 N 项`、`[视频N] 对应附件第 M 项`、`[音频N] 对应附件第 K 项`）。若具体视频供应商协议将附件拆为分组数组或首尾帧字段，由对应适配器在线协议层完成编号说明翻译，不破坏画布统一提示词契约。
  3. 提示词中的 `@[角色卡节点 ID]` 编译成 `「<name>」（[图a]–[图b]）`，只有一张图时为 `「<name>」（[图a]）`。
  4. 只要参考里有角色卡，提示词末尾就追加下面这段（提示词里没有 `@` 时也追加），每个角色卡一行，按首次出现的顺序，并按 `ip` / `work` / `variant` 的非空项补充角色身份元信息（三者均为空时省略分号后片段；**`aliases` 绝不写入媒体生成提示词**，防止组织代号或外号被生成模型按字面含义误画或误生成）：
     ```
     角色设定：
     - 「<name>」（[图a]–[图b]；IP：<ip.name> / 作品：<work> / 版本：<variant>）：<appearance>
     ```
  5. 参考张数、单张大小、提示词长度仍由实际路由的策略判断（预检时）。展开后超限时拒绝，不丢图、不截断；策略中图片数量上限规则保持独立的无前提（`When == nil`）`lte` 上限规则，使诊断精确报告当前模型的图片张数上限、展开总数和每张角色卡贡献的张数。
  6. 展开出的每张图片照常经生成参考检查；某张不可用或超限时拒绝，错误详情指出是哪张角色卡的哪张图。
  7. **持有与溯源**：执行的输入关系（`creative_execution_refs`，`direction = input`）按发送顺序写展开后的参考（role 取连线的 role），另外每个角色卡版本写一行 `role = character`。`role = character` 的行不发给模型，派发前的参考复核和衍生权利计算跳过它（展开出的图片已经逐张在列）；发布结果时和其他输入关系一起复制到结果版本的输入关系（`creative_node_version_input_refs`）。这样执行期间由执行记录持有、之后由结果版本持有，GC 不会回收被结果引用的角色卡版本。现有「输入最多 50 项」的上限只算发给模型的参考，`role = character` 的行另计，最多 8 行。
  8. 溯源快照加 `characters: [{node_id, content_id, content_revision_id, name, images: [a, b]}]`，用于界面显示「用了哪张角色卡的哪个版本、对应第几张到第几张图」；持有靠第 7 条的关系行，不靠快照。
- **为什么**：摄影师和助手只需要连一个节点即可同时用于图片与视频生成；展开集中在一处，预检、受理、编译不会各算一套。拒绝而不截断，是因为悄悄少几张参考图会让角色一致性下降，又看不出原因；每张展开图标明中文视角与 `note`、角色设定行附带 `ip`/`work`/`variant` 而排除 `aliases`，可同时提升多图/多模态生成模型的视角理解与避免代号字面污染。
- **例子**：图片或视频生成节点连了角色卡「芙宁娜」（`ip: 原神`、`variant: 常服`，2 张参考图：`turnaround`、`face` 带 `note: 异色瞳特写`）和一张图片「场景参考」，提示词「@[n_char] 站在 @[n_bg] 的台阶上」→ 发送的图片依次为芙宁娜的 2 张和场景参考，编译为「「芙宁娜」（[图1]–[图2]）站在 [图3] 的台阶上\n\n参考编号说明：[图1] 对应附件第 1 项（角色「芙宁娜」· 设定图（多视角同框））；[图2] 对应附件第 2 项（角色「芙宁娜」· 脸部特写：异色瞳特写）；[图3] 对应附件第 3 项\n\n角色设定：\n- 「芙宁娜」（[图1]–[图2]；IP：原神 / 版本：常服）：白发及肩……」。执行输入关系 4 行：3 张图片加 1 行 `role = character`。

## data: MODIFY 角色卡节点

### 用途与存储角色
- **用途**：画布上的角色卡。作为图片或视频生成节点的参考，生成时展开（`patterns: 角色卡展开为生成参考`）。
- **存储**：不新开表。仍是 `creative_nodes` 里的一行，节点类型 `core.character`，`content_id` / `content_revision_id` 指向角色卡的内容修订；每次「更新到新版本」和其它媒体节点一样记一条 `creative_node_versions`。
- **读模型**：画布读接口返回节点时，对 `core.character` 附上 `character` 字段（`openapi.yaml` `CreativeNodeCharacterSummary`）：

| 字段 | 类型 | 出现条件 | 说明 |
|---|---|---|---|
| `character.name` | string | 总是 | 节点版本的角色名 |
| `character.cover_revision_id` | string | 总是 | `views[0]` 的图片修订，用来显示封面 |
| `character.view_count` | integer | 总是 | 参考图张数，用于提示「将展开为 N 张参考图」 |
| `character.asset_id` | string | 有对应资产时 | 同一 `content_id`、不在回收站的角色卡资产 |
| `character.latest_revision_id` | string | 资产的当前版本与节点不同时 | 有新版本 |

### 访问模式与保证
- **建节点**：
  - 从资产库放入、拖入、「选参考」：`add_node` 带角色卡资产，内容为资产的当前版本。「选参考」时照常连到目标图片或视频生成节点的 `reference` 端口。前端乐观投影（`outbox.ts`）与服务端保持同一 `prompt_mode = "unavailable"` 与 `maximize` 能力，拖入瞬间不弹出生成提示词面板。
  - 助手：`edit_canvas` 的 `add_node` 接受角色卡资产（`api: 助手读取与使用角色卡`）。
  - 画布的「放入」「填充」不接受角色卡（填充是替换媒体内容，不适用）。
- **连线**：只能作为参考连到图片或视频生成节点（`core.image`、`core.video`，`target_port = reference`）。连到非生成节点（如 `core.text`、`core.link`、`core.character`）或作为 `data` 输入时，画布命令以现有的连线校验错误拒绝。
- **更新到新版本**：动作 `update_character` 把节点内容换成 `latest_revision_id`，产生节点版本，可撤销；与当前相同时不产生版本。
- **新版本提示**：读画布时按节点内容所属的 `content_id` 查资产，规则见上表；查询按画布里的角色卡节点批量进行，不逐个查。

### 生命周期与演进
- 删除节点即解除持有。角色卡资产进回收站或彻底删除，不影响节点已持有的版本，节点照常可以查看快照和生成，只是不再有 `asset_id` 和新版本提示。
- 新节点类型，没有存量，不需要回填。

## api: ADD 画布视频生成模型目录与提交

### 用途与调用
- **用途**：向画布前端、内置创作助手及外部助手（MCP `get_capabilities`）暴露可用视频生成模型，并通过既有画布执行接口对 `core.video` 节点发起异步视频生成（支持按供应商优先级冻结候选路由与故障切换）。
- **消费者**：画布编辑器生成面板（`frontend/src/creative-canvas/editor/NodeGenerationPanel.tsx`）、内置创作助手（`set_node_prompt` / `generate_node`）、外部助手只读能力自检（`get_capabilities`，返回部署级模型键、显示名、节点类型与参数键摘要）。
- **调用**：复用既有 HTTP 端点与 OpenAPI schema（`api/openapi.yaml` 中 `CreativeGenerationCatalog`、`RequestCreativeNodeExecution`、`GetCreativeNodeExecution`），不新增或变更路径：
  - `GET /api/v1/creative/generation/catalog`（operationId: `getCreativeGenerationCatalog`）
  - `POST /api/v1/creative/canvases/{id}/executions`（operationId: `requestCreativeNodeExecution`）
  - `GET /api/v1/creative/canvases/{id}/executions/{execution_id}`（operationId: `getCreativeNodeExecution`）
- **格式**：`application/json`，请求与响应信封遵循 `api/openapi.yaml`；仅在 `CreativeGenerationParameter` 新增向后兼容可选字段 `modes?: string[]`（缺省表示该参数对所有 `generation_mode` 通用）。
- **权限**：登录账号会话；查询目录需账号具备 `node_generate` 与 `generation_apply` 能力（缺任一能力时返回空 `models: []` 与 `disabled_reason: "账号当前不可用"`）；提交执行校验 `node_generate`、画布账号归属（ADR-001）与画布非归档状态，参考素材逐项复核账号归属、就绪状态与生成用途授权；查询执行仅校验 `creative_read` 与账号归属，允许读取已归档画布的历史执行记录。

### 请求
- `GET /api/v1/creative/generation/catalog`：无请求参数。
- `POST /api/v1/creative/canvases/{id}/executions`：沿用既有 `CreativeRequestExecutionRequest`（`Idempotency-Key`、`operation_id`、`client_created_at`、`payload`）；目标节点类型必须为 `core.video`，其已保存草稿的 `model_key` 与 `parameters` 须符合下表约束：

| 字段路径（节点草稿内） | 位置 | 类型/格式 | 必传 | 可为 null | 缺省行为 | 约束与业务含义 |
|---|---|---|---|---|---|---|
| `model_key` | 草稿 | string enum | 是 | 否 | 缺失拒绝 | 本次新增单一视频模型 `minimax-h3` |
| `parameters.generation_mode` | 草稿 | string enum | 否 | 否 | 缺省 `"reference"` | 取 `"reference"`（全能参考：文生/多模态）或 `"frames"`（首尾帧图生视频） |
| `parameters.aspect_ratio` | 草稿 | string enum | 否 | 否 | `reference` 模式缺省 `"16:9"`；`frames` 模式禁止传入 | 仅 `generation_mode = "reference"` 生效（目录返回 `modes: ["reference"]`）：文生取 `21:9` / `16:9` / `4:3` / `1:1` / `3:4` / `9:16`，多模态参考额外允许 `adaptive`（无媒体参考传 `adaptive` 拒绝） |
| `parameters.resolution` | 草稿 | string enum | 否 | 否 | 缺省 `"2K"` | 取 `768P` / `2K` |
| `parameters.duration` | 草稿 | string enum | 否 | 否 | 缺省 `"5"` | 取 `"5"`…`"15"`（单位：秒，字符串枚举） |
| `references`（节点入边与草稿参考，含角色卡展开结果） | 画布图 | array | 视模式 | 否 | 空数组表示无参考 | 顺序为草稿参考 → 节点输入 → 入边（同组按 `slot`/`ordinal`/`ID`，角色卡原地按 `views` 展开，`@` 不重排；角色卡 ≤8 张，展开后总输入 ≤50 项）。`generation_mode = "reference"`：无媒体参考走文生；有媒体参考走多模态（最多 9 图 JPEG/PNG/WebP ≤30MB、3 视频 MP4 ≤50MB、3 音频 MP3/WAV ≤15MB，可混文本参考）；`generation_mode = "frames"`：仅允许 1–2 张图（JPEG/PNG/WebP ≤30MB，可含文本参考），第 1 张为首帧、第 2 张为尾帧 |

### 成功响应
- 内置助手工具 `generate_node` 的 `apply_state = applied` 表示已登记新版本。仅当 `currently_displayed = true` 时，读取结果时选中的主版本才属于本次生成。固定主版本时需说明新版本已保存、当前画面未切换。此字段仅用于内置助手的工具结果。
- `GET /api/v1/creative/generation/catalog`：200，当配置 `RUNNINGHUB_API_KEY`、`CREATIVE_GENERATION_PROTECTION_KEY` 且运行环境具备 `video/mp4` 校验能力（`ffprobe` 可用）时，`models[]` 在既有图像模型之后包含单一 `kind = "video"` 条目：
  - `key = "minimax-h3"`，`label = "MiniMax H3"`，`configuration_revision` 为首候选策略版本号（首期 `"runninghub-videos-2026-12-04"`），`parameters` 含 `generation_mode`（`["reference", "frames"]`，默认 `"reference"`）、`aspect_ratio`（`adaptive` 及 6 种比例，默认 `"16:9"`，`modes: ["reference"]`）、`resolution`（`768P` / `2K`，默认 `"2K"`）与 `duration`（`"5"`–`"15"`，默认 `"5"`）。
  - 未配置 `RUNNINGHUB_API_KEY` 或缺少 `ffprobe` 时不包含该视频模型。
- `POST /api/v1/creative/canvases/{id}/executions`：202，返回 `CreativeNodeExecution`（`state = "queued"`，`apply_state = "pending"`，`deadline` 约为 `created_at + 25m`）。202 仅表示受理与路由候选冻结，不等于视频生成完成或结果已采用。

### 失败响应
错误体沿用公共错误结构 `{"error": {"code", "message", "details?"}}`（`api/openapi.yaml` `ErrorResponse`），映射严格遵循 `httpapi/creative_canvas.go:creativeError` 与 `creativeCharacterError`：

| HTTP 状态码 | 业务错误码 | 触发条件 | 调用方处理/是否可重试 |
|---|---|---|---|
| 400 | `validation_failed` | 编译后提示词为空或超过 16,000 码点、非法参数枚举、`reference` 模式无媒体参考却选 `adaptive`、普通参考超数量/字节/格式上限、`frames` 模式缺图/超 2 图/含音视频参考/传 `aspect_ratio`（`creativeops.ErrValidation`） | 修正提示词、参数或参考后重试；原样重试无意义 |
| 422 | `creative_generation_parameters` | 角色卡展开触发图片超限或某张视角图不可用/超限（`CharacterGenerationError`，附 `CreativeCharacterGenerationDetails` 含 `limit`、`total`、`characters[]` 或 `image_index`、`content_revision_id`）；或网关参数/能力校验错误（`gw.ErrValidation`/`gw.ErrCapability`） | 按详情调整角色卡或参考图后重试 |
| 403 | `creative_usage_denied` | 参考素材缺乏生成用途授权（`creativecontent.ErrUsageDenied`） | 更换已授权参考素材 |
| 404 | `not_found` | 画布、节点或参考内容不存在或不属于当前账号（`creativecanvas.ErrNotFound`/`creativecontent.ErrNotFound`） | 刷新画布或更换有效参考素材 |
| 409 | `creative_generation_conflict` | 目录 `configuration_revision` 过期或网关状态冲突（`gw.ErrConflict`/`gw.ErrState`） | 重新拉取目录后重提交 |
| 409 | `creative_revision_conflict` | 目标节点类型非 `core.video`（跨模态误用）、草稿版本或画布数据版本并发变化、节点已有运行中执行（`creativecanvas.ErrVersionConflict`） | 刷新画布状态后重提交 |
| 422 | `creative_action_unavailable` | 草稿引用的模型已下架或服务端生成未启用（`creativecanvas.ErrActionUnavailable`） | 刷新目录改选可用模型 |
| 422 | `creative_budget_exceeded` | 首次准入命中启用计费主候选的账号/月度额度不足（`gw.ErrBudget`；RunningHub 首期 `billing=disabled` 不在 POST 阶段触发；若 202 受理后 Worker 切换至计费备选才额度不足，则由路由异步终止并收敛节点为失败） | 补充额度或调整参数后重试 |
| 503 | `creative_generation_unavailable` | 全部兼容部署均暂不可用（`gw.ErrUnavailable`） | 稍后重试或检查环境配置 |

### 交互规则
- **异步生命周期**：受理（202）后由 `creative-worker` 异步推进 `queued` → `running` → `succeeded` / `failed` / `cancelled`，业务总截止约 25 分钟；失败原因收敛为既有公开错误码（`generation_failed`、`generation_content_rejected`、`generation_invalid_input`、`generation_timeout`、`generation_unverified`），不向创作者暴露供应商细节或签名 URL。取消未派发任务会撤回资格且不扣费；已派发或受理未知任务保留恢复/对账语义且结果不再采用。
- **幂等与并发**：沿用 `Idempotency-Key` + `operation_id` + 读集乐观并发校验，同一操作重放返回原执行记录，不重复登记部署、不重复提交上游或建重复版本。
- **故障切换**：受理时按配置优先级冻结全部兼容且可用候选到 `llm_generation_routes`（最多 8 候选、每候选最多 2 次提交含首次、失败退避 5 秒，共享同一绝对业务截止）；拿到合规 MP4 并完成入库后仅发布一次节点版本。
- **不适用**：分页/排序/过滤（目录一次性返回全量 ≤100 模型，按规范顺序排列）。

### 调用示例
`GET /api/v1/creative/generation/catalog` 200（节选视频模型项）：
```json
{
  "models": [
    {
      "configuration_revision": "runninghub-videos-2026-12-04",
      "key": "minimax-h3",
      "label": "MiniMax H3",
      "description": "支持全能参考（无媒体参考走文生视频，连入图/视频/音频走多模态参考）与首尾帧图生视频（generation_mode=frames，按参考顺序取 1–2 张图作首帧/尾帧）",
      "kind": "video",
      "parameters": [
        {"key": "generation_mode", "label": "生成方式", "type": "string", "required": false, "options": ["reference", "frames"], "default": "reference"},
        {"key": "aspect_ratio", "label": "比例", "type": "string", "required": false, "options": ["adaptive", "16:9", "9:16", "4:3", "3:4", "1:1", "21:9"], "default": "16:9", "modes": ["reference"]},
        {"key": "resolution", "label": "清晰度", "type": "string", "required": false, "options": ["768P", "2K"], "default": "2K"},
        {"key": "duration", "label": "时长", "type": "string", "required": false, "options": ["5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"], "default": "5"}
      ]
    }
  ],
  "disabled_reason": ""
}
```

角色卡连到首尾帧视频节点超限（422）：
```json
{
  "error": {
    "code": "creative_generation_parameters",
    "message": "参考图展开后有 3 张，模型最多支持 2 张",
    "details": {
      "limit": 2,
      "total": 3,
      "characters": [
        {"content_revision_id": "ccrv_e7f8a9b0-c1d2-4e3f-8a4b-5c6d7e8f9012", "name": "芙宁娜", "view_count": 3}
      ]
    }
  }
}
```

### 兼容与变更
纯扩展，向后兼容：`api/openapi.yaml` 仅在 `CreativeGenerationParameter` 新增可选属性 `modes?: string[]`（旧图像模型不输出该字段，响应字节不变），旧客户端与既有生图调用不受影响；新增 `generation_mode` / `duration` 参数键与 `aspect_ratio = "adaptive"` 取值已同步适配前端参数面板与内置助手工具描述。
