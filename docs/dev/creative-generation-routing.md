# 媒体生成路由与 RunningHub

## 模型、部署和结果身份

`creativegeneration.ImageRegistrations` 将部署策略合并为唯一逻辑模型，摄影师和 Agent 继续只提交 `model_key`。2026-11-30 起，全部内置图像模型统一以 **RunningHub 为最高优先级**：GPT Image 2.6 Sunburst / Flare 按 **RunningHub 官方稳定渠道 → Krill → AiCodeWith** 路由；GPT Image 2 与 GPT Image 2.5 Sunburst / Flare 按 **RunningHub 官方稳定渠道 → AiCodeWith** 路由（当提交 `gpt-image-2` 透明/不透明背景或 `gpt-image-2` / `2.5` 的 `auto` 比例时，准入自动跳过不支持该参数的 RunningHub 部署并交由 AiCodeWith）；Nano Banana Pro、Nano Banana 2 使用 RunningHub 稳定版；Nano Banana 2.1 使用 owner 指定的 RunningHub 低价渠道版（economy），当前仅此一个部署。

受理时按参数及参考素材筛选部署，冻结候选顺序和能力策略；禁止静默降低分辨率、减少张数或拆分调用。每候选最多2次提交、可恢复失败间隔5秒，最多8个候选，共享原生成期限。凭证、供应商余额及渠道不可用在确认未受理/终止后切换；参数错误、审核拒绝和取消停止。受理未知仍须核实，不因暂停计费而允许重发。

`llm_generation_routes` 保存当前调用及唯一结果调用，`llm_generation_route_calls` 以账号、根请求、序号绑定独立请求。画布始终使用根请求，Gateway内部解析当前调用。`GenerationProgress.Route` 表达路由状态，`Request` 保留真实调用事实。拿到合规的完整或部分结果后，下载、入库、发布失败只重试对应阶段。

## 配置与当前计费范围（2026-10-16）

API 与 creative-worker 使用相同配置，保留已有 `CREATIVE_GENERATION_PROTECTION_KEY`（32字节base64）。凭证只经环境注入。

- `AICODEWITH_API_KEY`：已有供应商，缺少凭证只关闭该供应商。
- `RUNNINGHUB_API_KEY`：RunningHub Enterprise-Shared Key，配置后启用全部 8 个图像模型（GPT Image 2 / 2.5 / 2.6 官方稳定渠道及 Nano Banana Pro / 2 / 2.1）并排在各模型最高优先级；未配齐其余供应商凭证时也可独立启用并保留在途恢复。

RunningHub 不再要求价格配置文件、已确认费率或有效期。平台共享并发/频率门禁已于 2026-10-16 退役（见文末）；账号授权、外发同意、参考图校验、部署启停、次数上限及截止时间继续生效。API 与 Worker 同步部署，凭证调整后重启。

RunningHub 首期不接入供应商计费，不占账号/调用组预算、不写实际成本、不进入账单待核实，不将张数或未知费用伪造为零价。调用身份、供应商任务身份及原始观察/用量证据仍保存。计费后续单独立项。

AiCodeWith、Chat 和摄影师现有计费行为保持原样。混合路由里，旧 AiCodeWith 未知费用继续保留预留，RunningHub 备用调用不会挪用或结清它；AiCodeWith 后续账单仍按冻结价格正常结算。

实现以受信策略的 `billing=disabled` 固定该调用的计费范围，不能由公共请求传入。为复用已有许可/attempt身份，`llm_usage_reservations` 保留 `not_applicable` 身份行，金额预留为0、实际金额为NULL；不创建或修改预算桶，也不产生费用测量/结算回执。该状态明确表示“暂未接入计费”，不表示免费。路由的 `max_cost_micros` 只约束启用计费的调用预留，不能解释为含 RunningHub 的真实总费用上限；所有调用均受最大提交次数约束。

旧调用仍按其冻结策略执行。旧 RunningHub 已有预留不会因升级被清除；不提供用量的旧调用终态后停止费用轮询，继续等待独立账单证据。新 RunningHub 调用终态后直接结束自动调度；只有结果身份矛盾或受理未知才需异常核实，取件定位过期可按需查询原任务。

## 官方协议核对（2026-10-15）

- [GPT Image 2](https://www.runninghub.ai/runninghub-api-doc-en/api-448969336)：`rhart-image-g-2-official/text-to-image` / `image-to-image`。
- [Nano Banana Pro](https://www.runninghub.ai/runninghub-api-doc-en/api-448184497)：`rhart-image-n-pro-official/text-to-image` / `edit`。
- [Nano Banana 2](https://www.runninghub.ai/runninghub-api-doc-en/api-448184501)：`rhart-image-n-g31-flash-official/text-to-image` / `image-to-image`。
- [Nano Banana 2.1 文生图](https://www.runninghub.ai/zh-cn/call-api/api-detail/2134100800000100001) / [图生图](https://www.runninghub.ai/zh-cn/call-api/api-detail/2134100800000100002)：`rhart-image-n-nb21/text-to-image` / `image-to-image`。2026-10-16 从官方 SKU detail 的 `rhEndpoint` 和 `inputConfigJson` 核对；这是低价渠道版，不能标注成官方稳定版。
- 上述路径均以 `/openapi/v2/` 开头，使用Bearer鉴权。查询为 [POST /openapi/v2/query](https://www.runninghub.ai/runninghub-api-doc-en/api-425767807)。
- [新上传接口](https://www.runninghub.ai/runninghub-api-doc-en/api-425761098)为 `/openapi/v2/media/upload/binary`，multipart字段为 `file`，读取 `data.download_url`。2026-10-16 真实上传验证成功为 HTTP 200、JSON `code: 0`、`data.type: image`，成功码必须显式存在；香港区上传返回 `rh-hk-images-switch.xiaoyaoyou.com`，该精确域名仅加入上传返回地址校验，不凭上传证据扩展结果取件白名单。[旧工作流上传接口](https://www.runninghub.ai/runninghub-api-doc-en/api-425761099)返回内部路径，禁止拼接成公网URL。
- 文档中的GPT/Pro参考图上限10、Nano 2上限14；本产品保持最多9张。策略 `runninghub-capabilities-2` 对全部4个模型统一接受 JPEG/PNG/WebP 参考图：参考字节先与冻结摘要匹配，`gpt-image-2` 原样上传 `reference.webp`；Nano Banana Pro / 2 / 2.1（RunningHub 文档只声明 JPG/PNG）在校验冻结 WebP 摘要后、调用 `/openapi/v2/media/upload/binary` 前透明转码为无损 PNG（保留透明通道；若无损 PNG 超过 10MiB 则铺白底回退为 JPEG，仍超出模型上传上限时按未派发能力错误拒绝）。25MiB是本地保守上限，不宣称供应商硬上限已实测。
- Nano Banana 2.1 独立注册为 `nano-banana-2.1`；14种比例、1K/2K/4K，产品默认2K。参考图受理 JPEG/PNG/WebP、每张10MiB（WebP 校验冻结摘要后透明转码为 PNG/JPEG，上传阶段同样执行 10MiB 上限），供应商最多14张，画布保持9张；非受支持格式或超限直接拒绝，不静默降质或删图。SKU宣传三档思考但输入配置未定义字段，因此不发送思考参数，也不接受GPT的quality。输出继续沿用现有受控取件域名，封面域名不作为生成结果域名的证据。
- 首期单张输出，拒绝透明背景、显式不支持的参数和批量出图。清晰度在产品内用 `1K/2K/4K`，发送时映射为小写。Nano不注册GPT的quality参数。
- 结果取件按 `RunningHubResultHosts()` 精确匹配 HTTPS 主机，禁止通配符或重定向。2026-12-16 实测 H3 多模态任务的 MP4 也会返回 `rh-hk-images.xiaoyaoyou.com`，该主机仅用于结果取件，`rh-hk-images-switch.xiaoyaoyou.com` 仅用于上传回执。15 分钟是本地重新查询地址的刷新窗口，不代表供应商保证的有效期。
- 上游返回 `SUCCESS` 且结果地址被策略拒绝时，按已受理任务失败记录 `result_location_blocked`，保留任务身份，停止轮询，不重提或切换供应商。worker 日志中的 `result_origin` 仅含协议与主机。刷新地址或下载阶段遇到同类拒绝也直接收尾，未取得作品的节点显示 `generation_result_blocked`。网络故障仍按原策略重试。
- [错误码参考](https://www.runninghub.ai/runninghub-api-doc-en/doc-8287467)。未知提交响应不能因HTTP 5xx或错误文字而推断未受理。标准模型取消/按客户端ID找回能力未确认，Adapter不声明支持。

## 恢复、迁移和验证

先运行0069、0070迁移，再同步部署 API 与 Worker。0070 只扩展未计费调用状态，不改写任何旧账目。回滚前停止新准入，保留兼容 Worker 处理在途任务；0070 down 遇到未计费调用拒绝降级，0069 down 遇到路由记录拒绝删除。旧任务不回填路由。

账号隔离、部署门锁、调用组锁、路由行锁与单次提交许可继续生效。派发前部署检查统一在领取路径内复核；仅续期不改变修订号，真正策略/启停变更仍使冻结候选失效。标准HTTP Transport在取得可用连接前的DNS、拨号、TLS失败可证明未派发；连接后写入/响应失败仍属受理未知。参考图上传后不足15秒提交时间则不创建生成任务。

只读关系扫描见 [creative-generation-route-audit.sql](creative-generation-route-audit.sql)。相同成功结果刷新临时地址时不增加作品版本，不重复发布。

本地协议测试与真实供应商验收分开记录。测试使用本地TLS服务及 `storetest.NewURL(t)`，覆盖密钥独立启用、能力约束、计费关闭的完成/失败/取消/拒绝/未知、重试上限、混合路由保留旧预留、迟到账单、恢复及一次发布。全量后端门禁使用 `make check-go`。

真实供应商仍需验证四个模型的文生图/参考图、凭证类型、输出域名和格式、限流响应（`415/421/1003/1011`，现按未受理处理）是否实际建任务。未知错误码保持保守分类。当前未执行真实供应商调用，不将模拟测试表述为生产验收；价格核实不再是本阶段的启用前置条件。

## 本轮验证记录（2026-10-16）

- 密钥独立启用、三个模型协议、画布备用出图/恢复、未计费调用全生命周期、混合路由保留旧预留及迟到账单回归通过。
- 独立审查发现两个通用调用组入口未兼容无预算桶状态，已修复；撤去修复的 overlay 回归明确失败，修复后完整 Gateway 门禁通过（构建、lint、全包测试，130.970s）。第二轮独立审查无未解决的 blocking / important。
- 全量 `make check-go` 的构建、lint 及所有其他包通过，唯一失败为 `reminder/digest` 的 Docker 容器启动端口检查超时，未进入业务断言；该包随后独立三轮通过（45.134s / 19.451s / 16.975s）。不将原全量命令记为通过。
- 未计费生命周期、重复Worker、取消、路由与旧账单终态的 `go test -race` 通过（215.352s）；该轮在调用组入口补丁前完成，调用组补丁由上述完整 Gateway 门禁覆盖。
- `git diff --check` 通过；无前端或公开 OpenAPI 契约变化，未执行真实供应商调用，未创建 Git 提交。

## Nano Banana 2.1 增量验证（2026-10-16）

- 先增加文生图/参考图端点用例，确认旧实现因缺少 `nano-banana-2.1` 失败；注册并映射新端点后，RunningHub 定向协议测试通过。
- 覆盖2.1参数映射、参考图地址、10MiB边界、9张上限、格式与未知参数拒绝、未计费策略、API Key独立装配及模型目录去重。
- `make check-go` 全部通过（构建、lint、全包测试），`git diff --check` 通过。无需新增迁移或公开契约变更；未执行真实供应商出图，未创建 Git 提交。

## 2026-10-16：退役平台供应商配额

Chat 与 Generation 不再设置或检查平台共享并发数、每分钟请求数。账号级并发和频率限制留待后续项目；现有账号/调用组预算、授权、单任务租约、幂等和最大提交次数保持原语义。供应商实际返回的限流仍按适配器失败语义处理，不能由本地放开额度消除。

平台名额原本也替所有账号共用的供应商密钥挡住了账号级并发上限（RunningHub 共享并发为1），账号级限制替代不了这一层。为免并发出图被记成受理未知，RunningHub 提交时没有任务ID且错误码为 `415/421/1003/1011`（实例占满、共享并发、频率、繁忙；[错误码参考](https://www.runninghub.ai/runninghub-api-doc-en/doc-8287467) 要求客户端排队重试）时记为明确未受理 `rate_limited`：释放预留，未走路由的调用在 1 分钟后重试一次（供应商建议 30–120 秒），仍被拒则失败、可由摄影师重试。已受理的 `813/804` 不在此列。并发出图超过供应商上限时不再排队，排队要等账号级限制。AiCodeWith 生图的 429 没有文档证明未受理，仍按受理未知处理。

新 attempt/task 的 `limit_key` 为空，不创建、锁定或递增 `platform_llm_limits`。0071 迁移允许 attempt 的空键；旧在途任务仍按原键幂等释放历史名额。旧表暂留用于兼容清理，已移除 Acquire 能力。API/Worker 一起升级；先迁移再启服务。回退不收紧空键约束，以免破坏新格式记录；旧 Worker 只适合处理它原先拥有的旧格式任务。

RunningHub 结果域名增加精确的 `rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com`（真实 `/openapi/v2/query` 成功任务核实）。适配器和受控取件使用同一列表，不放开 COS 通配符；上传专用域名不因此成为结果域名。

## 生成失败排查（2026-10-16）

节点上只显示收敛后的原因码（`generation_failed` 等），供应商与平台侧细节一律不展示给创作者，只写入日志。排查时先在日志里按 ID 往下追：

1. **`creative generation node failed`**（画布侧，节点收为失败时）：`execution_id`（即 `cwexec_*`）、`request_id`（路由根请求）、`current_request_id`（最后一次尝试）、`request_state`、`failure_class`、`reason`。拿 `current_request_id` 进入下一步。
2. **`generation provider outcome`**（网关侧，每次供应商调用的非成功结论：rejected / failed / unknown）：`request_id`、`attempt_id`、`deployment_id`、`action`、`error_code`、`elapsed_ms`，以及：
   - `provider`：HTTP 状态与供应商原始错误码（如 `http_status=200 provider_error=1007`），用于对照供应商文档；
   - `cause`：仅 `error_code=not_dispatched` 时出现，说明提交前具体哪一步失败。例如 `reference 1 (ccrv_…) read: open: revision or generation grant: …`、`reference 0 (ccrv_…, image/png, 9584430 bytes) upload after 10.2s: runninghub upload: … timeout connected=true`、`runninghub upload answer code=…`、`runninghub credential unavailable`。
3. **`generation provider call failed`**：调用本身出错、结果未知（受理与否无法证明）时记录 `error`，其中只有传输分类（`timeout` / `connection_reset` / `eof` / `dns` / `tls` 等），不含地址。
4. **`creative generation step failed`** / **`creative generation parked`**：画布推进本身出错（网关、取件、交接），以及连续 5 次出错或租约到期后被收为通用失败。

日志约定：不写提示词、取件地址的路径与查询（只保留 scheme 和主机）、凭证；供应商给出的错误码经 `providerToken` 收敛为短标记。适配器的 `GenerationEvent.Diagnostic` 只进日志，不参与证据摘要，也不入库。

没有日志时，库里只能看到粗粒度分类：`creative_node_executions.error`（节点原因码）→ `llm_generation_requests.admission_control->>'consumer_key'` 等于 `cwexec_*` 的请求 → `llm_requests.failure_class`（如 `not_dispatched`）。证据表 `llm_generation_observations.evidence_cipher` 是加密的，而且不含上面的诊断细节。

## Krill GPT Image 2.6（2026-11-09）

- 复用 `KRILL_AI_API_KEY`，新增 `krill-images-gpt-image-2.6-sunburst`、`krill-images-gpt-image-2.6-flare` 两个部署。同模型默认顺序为 **Krill → AiCodeWith**（2026-11-10 调整）；缺少某家凭证只禁用那一家，逻辑模型不重复。API 与 creative-worker 一起重启后生效；GPT Image 2 和其他模型的路由不变。
- 按 owner 确认，本次只接生成与容灾，Krill 使用 `billing=disabled`，不占平台成本预算、不伪造按张费用；供应商仍会真实扣款。其[模型广场](https://www.krill-code.com/app/pricing)为 2.6 展示 token 价格，不能复制 AiCodeWith 的按张结算规则。
- [官方教程](https://www.krill-code.com/app/tutorial?channel=%E7%BB%98%E5%9B%BE&client=api-code)：`POST /v1/images/generations`（JSON），参考图走 `POST /v1/images/edits`（multipart `image[]`），均带 `async=true`、`n=1`；`GET /v1/images/{id}` 查询 `pending/completed/failed`。参考图上传前复核冻结的字节数和摘要；文字参考沿用提示词，不上传成图片。
- 两家的产品参数继续使用比例、1K/2K/4K、五档 quality、背景、单张输出，但线路映射不同。Krill 实测拒绝 `size=1:1`，只接受 `auto` 或 `WIDTHxHEIGHT`；适配器按其创作面板规则映射像素尺寸，限制在 655360–8294400 像素并对齐 16。Chrome 核对：16:9 的 1K/2K/4K 分别为 1088×608 / 2048×1152 / 3840×2160；方形 4K 为 2880×2880。`auto` 不发送 resolution。输出固定 PNG，沿用每张 25MiB、最多 9 张参考图的产品限制。
- **规划复杂度核验边界**：Krill 创作面板对 2.6 显示低／中／高三档，但教程没有给出 API 字段。真实请求中 `reasoning_effort=invalid-probe` 仍成功出图，说明“请求被接受”不足以证明该字段生效；本次不发送它，也不对产品承诺规划档位可控。AiCodeWith 当前适配器没有该参数，尚不能由此断言供应商 API 不支持。确认准确 API 契约后再扩展，显式指定该能力时应筛掉不支持的部署，不能静默丢弃。
- 完成状态必须匹配任务 ID、模型、固定 content 路径和有效期限。`GET /v1/images/{id}/content` 使用 API Bearer 密钥；实测返回 302 到 `e7ccb6761104cf83c278ad6f60ce6b17.r2.cloudflarestorage.com/krill/relay-image-inputs/…`。只允许这个精确 HTTPS 域名和路径前缀，第二跳不带 API 密钥、不继续跟随重定向；签名 URL 和密钥不进入日志。
- 未确认取消、按客户端 ID 找回能力，不声明支持。429、5xx、响应丢失保持受理未知，不因为本地未记账就重发；已知任务仍按现有轮询和总截止推进。

验证入口：普通门禁不发真实请求；协议测试覆盖字段、参考摘要、任务身份、未知状态和取件鉴权边界，产品集成测试覆盖 AiCodeWith 拒绝后切到 Krill 并只发布一次。显式设置 `KRILL_AI_IMAGE_LIVE=1` 与 `KRILL_AI_API_KEY` 后，可运行 `go test ./internal/platform/llmgateway -run '^TestLiveKrillImages$' -timeout 35m -count=1 -v`，会真实消费两次生图额度，分别验证 Sunburst 文生图和 Flare 参考图编辑及 PNG 下载。

本次真实闭环通过：Sunburst 文生图 17.67 秒、Flare 参考图编辑 19.41 秒，均得到 1024×1024 PNG 并通过受控下载；总测试 37.08 秒。仅验证 low / 1K 档位，不代表所有画质和尺寸组合均已逐一实测。

## 2026-11-10：等待期限与 2.6 首选线路

新受理的生图任务总截止从 10 分钟延长至 **15 分钟**，画布与网关冻结同一截止；单次 HTTP 调用的 2 分钟限制保持原值。GPT Image 2.6 Sunburst / Flare 首选 Krill，AiCodeWith 备用；其他模型及目录排列不变。仅对新任务生效，既有冻结路由、截止和已关闭任务不回写。

触发依据：AiCodeWith 的 Sunburst 4K/max/16:9 请求在 23:58:30 到达本地截止，23:58:55 才观察到 completed；生成中的调用没有明确失败，不提前另发一单。延长截止与调整优先级不改变这一防重复提交规则。

本次额外使用 `KRILL_AI_IMAGE_LIVE_PARAMETERS='{"aspect_ratio":"16:9","resolution":"4K","quality":"max"}'` 定向运行 Sunburst 真实用例，76.10 秒成功返回并下载 3840×2160 PNG（2,736,144 字节）。构建、lint、生成服务包通过；网关包首轮遇到测试数据库连接拒绝，单独重跑全包通过（44.206 秒），不将首轮整体命令记为通过。

## 2026-11-30：RunningHub 接入 GPT Image 2.5 / 2.6 官方渠道并提升为全图像模型最高优先级

- **官方稳定渠道（不走低价渠道）**：RunningHub 同时提供低价渠道版与官方稳定版（`official-token`），低价渠道不校验也不支持多档 `quality` 与背景模式。本次接入严格使用官方稳定端点：
  - `gpt-image-2.6-sunburst`：`rhart-image-g-2.6-official-token/sunburst/text-to-image` / `edit`
  - `gpt-image-2.6-flare`：`rhart-image-g-2.6-official-token/flare/text-to-image` / `edit`
  - `gpt-image-2.5-sunburst`：`rhart-image-g-2.5-official-token/sunburst/text-to-image` / `edit`
  - `gpt-image-2.5-flare`：`rhart-image-g-2.5-official-token/flare/text-to-image` / `edit`
- **参数与尺寸映射**：
  - 2.6 官方接口接受 `size`（`auto` 或 `WIDTHxHEIGHT`，16 的倍数、单边不超过 3840、总像素 655360–8294400、宽高比 1:3–3:1）、`quality`（`low/medium/high/xhigh/max` 五档）、`background`（`auto/opaque/transparent`）与 `outputFormat=png`，不发送 `aspectRatio`/`resolution`；与 Krill 共用 `gptImagePixelSize`（同步补齐单边 ≤ 3840 约束，4K 下 `1:3`/`3:1` 为 `1280x3840`/`3840x1280`、`21:9` 为 `3840x1632`、`16:9` 仍为 `3840x2160`、`1:1` 仍为 `2880x2880`）。
  - 2.5 官方接口发送 `aspectRatio`（15 种明确比例）、小写 `resolution`（`1k/2k/4k`）、`quality`（`low/medium/high`）、`background`（`auto/opaque/transparent`）与 `outputFormat=png`；`auto` 比例继续在准入阶段自动交由 AiCodeWith 承接。
  - 既有 4 个 RunningHub 部署采用 `runninghub-capabilities-2` 版本（支持 Nano 系列 WebP 参考图上传前透明转码）；新增 2.5/2.6 策略版本为 `runninghub-capabilities-2026-11-30`，继续 `billing=disabled`。
- **全图像模型最高优先级与表单聚合**：
  - `creativegeneration.Compose` 按固定目录顺序输出全部逻辑模型，同一模型内统一按 **RunningHub → Krill → AiCodeWith** 冻结候选顺序。
  - `imagePolicyParameters` 聚合同一逻辑模型下全部已启用候选部署的合法选项（保留首候选默认值与规范顺序），避免 RunningHub 排首位后遮蔽 `gpt-image-2` 透明/不透明背景及 `gpt-image-2` / `2.5` 的 `auto` 比例（这些请求在 `prepareImageRoute` 自动路由到兼容的 AiCodeWith 候选）。
- **验证记录（2026-11-30）**：
  - 离线：`go build ./...` 与 `golangci-lint`（`llmgateway` + `creativegeneration`）0 issues；`creativegeneration` 全包通过（29.41s，含 8 种凭证组合、参数聚合与 `RunningHub → Krill` 容灾 / `gpt-image-2` 透明背景自动跳过 RunningHub 集成测试）；`llmgateway` 全包单独运行通过（44.25s；首轮并发跑双包时本地 Postgres 测试容器在第 121 个测试库连接重置，未记为通过）。
  - 真实供应商验收：`RUNNINGHUB_IMAGE_LIVE=1 RUNNINGHUB_IMAGE_LIVE_INCLUDE_25=1 go test -v ./internal/platform/llmgateway -run '^TestLiveRunningHubGPTImage26$' -timeout 15m -count=1` 全部 4 项一次通过（总耗时 165.35s，`1:1 / 1K / low / background=transparent`）：
    - `gpt-image-2.6-sunburst` 文生图：54.31s，1024×1024 PNG（482,238 字节）
    - `gpt-image-2.6-flare` 参考图编辑（经 `/openapi/v2/media/upload/binary` 上传）：64.17s，1024×1024 PNG（1,024,082 字节）
    - `gpt-image-2.5-sunburst` 文生图：21.76s，1024×1024 PNG（832,910 字节）
    - `gpt-image-2.5-flare` 参考图编辑：25.11s，1024×1024 PNG（1,073,998 字节）
    - 4 项结果域名均为 `rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com`，命中既有 `RunningHubImageHosts()` 白名单并完成 PNG 解码。 API 与 `creative-worker` 同步重启后生效。

## 2026-12-04：首次接入视频生成（RunningHub MiniMax H3）与共享多供应商路由

- **单一逻辑模型、参数模式元数据与共享路由内核**：
  - `llmgateway` 泛化 `GenerationPolicy`（保留 `ImagePolicy` 兼容别名），`creativegeneration` 提炼图像与视频共享的 `policy_route.go`（`policyRegistrations` / `policyParameters` / `prepareGenerationRoute`）：单次读取画布草稿、参考与事实，注册期按 `(ModelKey, DeploymentID)` 去重，仅在首个通过 `CheckDeploymentInTx` 的可用候选上冻结参数，并过滤不满足 `PrepareRouteInTx` 一致性不变量（超过 8 候选、重复部署、异币种、预留上界缺失/溢出、序列化 `Input` 不一致）的次候选，防止不兼容备选毒化主候选。
  - `policyParameters` 跨候选与跨模式自动推导各参数的 `Modes`（仅在部分 `generation_mode` 下生效时返回，映射到 OpenAPI `CreativeGenerationParameter.modes` 可选字段），避免前端或助手硬编码不同视频模型的首尾帧参数差异。
  - `Product.request` 收敛为先查幂等回执（命中直接返回，免触发 `Ensure`），未命中再只读查询目标草稿 `model_key` 并仅 `Ensure` 对应模型部署，避免无关模型阻塞既有生图或幂等重放。
  - `Compose` 泛化 `mergePoliciesByPriority`：只要配齐 `RUNNINGHUB_API_KEY` 即始终装配恢复用 `RunningHubVideos` 与 `cfg.Fetchers`，仅在 `creativemedia.Service.Capabilities().Formats` 包含 `video/mp4`（`ffprobe` 可用）时才向目录暴露视频模型（策略版本 `runninghub-videos-2026-12-04`，适配器 `runninghub-videos-1`，`billing=disabled`、`ProvidesUsageEvidence() = false`）：
    - `minimax-h3`（**MiniMax H3**）：单一逻辑模型内置 3 个严格互斥模式，由参数 `generation_mode`（默认 `reference`）区分：
      - `generation_mode = "reference"`（**全能参考**，默认）：未连媒体参考走 `POST /openapi/v2/minimax/hailuo-h3/text-to-video`（6 种固定比例、`768P`/`2K`、`5`–`15` 秒）；连上图片（≤9 张，JPEG/PNG/WebP，单张 ≤30,000,000 B）、视频（≤3 段，MP4，单段 ≤50,000,000 B）或音频（≤3 段，MP3/WAV，单段 ≤15,000,000 B）参考走 `POST /openapi/v2/minimax/hailuo-h3/multimodal-to-video`（另支持 `ratio="adaptive"`）。
      - `generation_mode = "frames"`（**首尾帧**）：`POST /openapi/v2/minimax/hailuo-h3/image-to-video`，按画布既定参考顺序取第 1 张图映射 `firstFrameUrl`、存在第 2 张时映射 `lastFrameUrl`（1–2 张 JPEG/PNG/WebP ≤30,000,000 B，不暴露也不发送 `ratio`，`aspect_ratio` 由目录标注 `modes: ["reference"]`）。
  - 后续接入第二家视频供应商需配齐策略、适配器、按部署注册的取件 fetcher、凭证回调与（若计费）报价规则并排入 `mergePoliciesByPriority` 优先级切片；单供应商首期已强制走 `llm_generation_routes`。
- **分层时限、截止钳位与流式验真并发上传**：
  - 视频总截止设为 **25 分钟**；`llmgateway` 为视频 `submit` 阶段配置独立调用时限 **3 分钟**（配 `Compose` 3 分钟视频 HTTP 客户端）与租约 **4 分钟**（严格短于 Worker 的 5 分钟步长租约）；`advanceGeneration` 仅对 `submit` 阶段按 `request.deadline` 相对剩余时长钳位 `callCtx`，`observe`/`cancel` 不钳位以保留事后对账恢复能力。
  - `RunningHubVideos.Submit` 先对全部参考做全量内存元数据/格式/十进制 MB 上限预检，再以 ≤3 路有界并发逐文件流式落私有临时文件并同步核对冻结 SHA-256 与字节数，验真通过后经共享 `doReader` 以精确 `Content-Length` 流式上传至 `/openapi/v2/media/upload/binary`（校验 `code == 0`、`data.type == string(ref.Kind)` 与上传域名白名单）；任一失败取消兄弟任务并等待全部源流与临时文件关闭清理。永久本地拒绝（格式/大小/摘要篡改）返回明确 `GenerationRejected`（`routeStop`），瞬时传输/读取失败或上传后余量不足 15 秒返回 `ErrNotDispatched`（`routeRetry`/切备选）。无 `taskId` 提交响应沿用既有安全边界：仅明确未受理拒收（含限流 `415/421/1003/1011`）走切换/重试，无 ID 的 `1005/1010/1012`、`1006/1504`、5xx 或未知错误一律保留 `submission_outcome_unknown` 不重发。
  - 在 `RunningHubVideos` 线协议层将画布自动生成的扁平「参考编号说明」确定性改写为按媒体类型内编号或首帧/尾帧说明，不破坏 `creativecanvas` 供应商无关契约。
  - `RunningHubResultHosts()` 统一作为 RunningHub 图像与视频结果取件主机白名单的单一真源（`RunningHubImageHosts()` 委托复用），输出固定 `mp4`、上限 `250 MiB`（`SizeIsLimit: true`），沿用既有 `creativemedia.Verifier`（`mimetype` + `ffprobe` 校验标准 `isom` MP4、`h264/hevc/av1 + aac/mp3` 与 10 分钟平台上限）。
- **两轮真实协议探测基线（2026-12-04，`768P / 5秒`）**：
  - `/openapi/v2/media/upload/binary` 对 PNG / WebP / MP4 / MP3 / WAV 与 11.71 MB PNG 均返回 HTTP 200、`code: 0`、`https://rh-hk-images-switch.xiaoyaoyou.com`（`has_query=false`）且 `data.type` 精确匹配 `image`/`video`/`audio`；11.71 MB 上传耗时 4.65s（~2.5 MB/s）。
  - `text-to-video`（108.86s，1.49 MB，1344×768）、`image-to-video` 双帧 PNG（102.78s，165 KB，768×768）、单首帧 WebP（109.54s）、单首帧 11.71 MB PNG（127.69s）与 `multimodal-to-video`（`ratio="adaptive"` + WebP 图 + MP4 + MP3，236.21s，1.01 MB，1344×768）全部一次 `SUCCESS`，产物均为标准 `ftyp=isom` MP4（`h264` 24fps + `aac`）、同 COS 主机 `rh-hk-images-1252422369.cos.ap-hongkong.myqcloud.com`（`has_query=false`）。
- **验证入口与回滚注意**：
  - 低成本真机协议抽验：`RUNNINGHUB_VIDEO_LIVE=1 go test -v ./internal/platform/llmgateway -run '^TestLiveRunningHubVideos$' -timeout 30m -count=1`（覆盖三端点 + 单首帧 WebP + `creativemedia.Verifier`，仅验证 `768P/5s` 协议互通，不替代 `2K/15s` 容量压测）。
  - 发布需 API 与 `creative-worker` 同步重启（无 DB 迁移、无 OpenAPI 破坏）。若仅需下线视频模型，从 `Compose` 目录注册中移除视频模型时须保留在途部署的凭证、适配器注册与 `cfg.Fetchers[deploymentID]`，待在途任务入库收尾后再清理。
