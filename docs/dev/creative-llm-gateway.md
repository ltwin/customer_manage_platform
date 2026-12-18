# 统一 LLM Gateway 开发说明（FND-06）

> 2026-10-16 更新：平台供应商并发和频率限制已移除，账号级限制以后实现。下文涉及共享名额的原设计仅适用于历史在途记录清理；新派发不申请平台名额，Redispatch 从分组和预算锁开始。现有计费与预算不变。兼容迁移与部署顺序见 [生成路由接入](creative-generation-routing.md#2026-10-16退役平台供应商配额)。
实现 Epic `creative-workspace-system` 的 FND-06 / 切片 GH-01 与 GH-04 的 Gateway 部分。契约权威源是
[modules/gateway.md](../product/creative-canvas-system/modules/gateway.md)、
[gateway-harness-data.md](../product/creative-canvas-system/modules/gateway-harness-data.md)
与 [eino-adoption.md](../product/creative-canvas-system/eino-adoption.md)；本文只写实现事实与运维接口。

## 边界

- 归属 `backend/internal/platform/llmgateway`，**只从服务端使用**：本项不新增任何 HTTP 路由，客户端可见入口属 GH-02/FND-07。
- Gateway 不 import `creativecanvas` / `creativecontent` / `creativemedia`；`caller_service + caller_group_id` 只是受信调用方的追踪与额度分组，不是要求 JOIN run 表的外键。
- 业务包拿不到供应商 client、endpoint 或密钥；凭证只在派发瞬间由 `CredentialEnv` 命名的环境变量读出，不入库、不入日志、不进 request/result/model/price 快照（有定向测试断言）。
- 平台级 `platform_llm_limits` 无 `account_id`，按 `securitybudget` 先例落在 `store`，经 `txcap.LLMLimitView` 密封能力在同一物理事务内使用；它不参与任何账号范围业务查询。

## 端口

`Call` 是业务侧唯一该用的入口；其余各行是它内部按序使用的机制，直接用它们只在需要非常规控制流时（例如运维核实、到期清扫）才有必要。

| 端口 | 作用 |
|---|---|
| **`Call(ctx, CallSession, CallInput)`** | **协调入口**：预留 → 准备 → 派发 → 执行 → 补偿 → 消费一次走完；同 `BindingKey` 可反复调用 |
| `Models()` | 版本化模型目录；未配置凭证的部署**保持可见但禁用并带原因**，不静默消失 |
| `ReserveInTx` / `RearmInTx` | 保守上界预留；同 caller operation 回放不重复占额；未受理后按固定原上界重建 hold 并递增 generation |
| `PrepareInTx` / `BeginDispatchInTx` / `Execute` | 固定请求身份与 model/price 快照；一次性派发许可；事务外网络 I/O；结果完整校验后才持久 |
| `RedispatchInTx` | 重新准入 + 派发意图**同一事务**；同一请求的已证实未受理重试走它，不要自己拼 `RearmInTx` + `BeginDispatchInTx` |
| `ConsumeInTx` / `AbandonConsumerInTx` | 把完整结果交给调用方自己的持久化，并在同一事务里落「已消费」 |
| `RecordMeasurementInTx` / `GetUsage` | 只追加证据 + 唯一当前位置 + 差额结算 + 结算回执 |

## 关键实现事实

- **步骤身份由调用方持久化，operation id 由它派生**：`CallInput.BindingKey` 是调用方自己对「这一步」的稳定命名（run+step 号、命令 id 等，必须来自它已落库的东西，不能是进程内生成的值）。网关用固定命名空间 `7353fc6d-…` 对 `caller_service + binding_key + 用途` 做 UUIDv5，派生出预留与请求两个 operation id 以及 consumer key。**不另建绑定表**：`llm_usage_reservations` / `llm_requests` 上已有的 `(caller_service, caller_operation_id)` 唯一索引就是这份绑定，再加一张表只会出现第二个自称权威的来源。因此同一步骤恢复时会回放到同一预留、同一请求、同一保留声明，读到已有结果而不是再付一次钱。**该命名空间常量永久固定**，改它等于让所有已存绑定失效。
- **结果消费与业务落库同事务**：`CallInput.Consume(tx, result)` 跑在 `ConsumeInTx` 标记「已消费」的**同一个事务**里。Agent 步骤、工具调用记录与这个标记同生共死：调用方写失败则整体回滚、结果仍待消费（可原样重试），标记成功则业务行一定在。放在两个事务里会出现「结果已消费、步骤却没落库」——那条结果此后谁也拿不到。
- **预留与准备必须同事务**：`Call` 的 `admit` 把 `ReserveInTx` + `PrepareInTx` 放在一个事务。拆开会**永久毒化该 `BindingKey`**：预留只能在 `unclaimed` 时被认领一次，Prepare 失败后留下的预留没有任何请求会来认领；而「补偿释放」更糟——`released` 同样不是 `unclaimed`，下一次同 key 的 `Call` 会回放到它并永远报 `reservation already claimed`，全仓没有任何路径把它写回 `unclaimed`。同事务则等于「这次准备从未发生」，调用方改掉被拒的内容后同一步骤照常能跑。这条之所以有实际触发面，是因为 Prepare 校验了 Reserve 不校验的东西：模型能力（`CheckCapability`）、请求期限、以及 hold 是否仍覆盖请求。
- **重新准入与派发意图必须同事务**：重试走 `RedispatchInTx`（先取平台限流行 → `RearmInTx` → `BeginDispatchInTx`，全在一个事务里）。拆成两个事务是**契约违规且会卡死步骤**：中间进程退出或派发被限流，会留下「预留已重新占住、请求却还标着待重新准入」的组合，此后每次 `Call` 都在 `RearmInTx` 上撞 `reservation is not released for retry`，额度一直占到过期。同事务则整体回滚，步骤保持原样可恢复。
- **补偿是白名单：只结束证明不可能再派发的身份**。`compensate` 显式只对 `ErrDeadline` / `ErrAttemptsUsed` / `ErrCancelled` 取消请求（连同保留声明，请求持有预留，不绕过它单独还 hold）；**其余一律不动**，包括无法识别的错误和连请求都没读出来的失败。默认取消是错的——期限内还能恢复的步骤会被就地作废。明确落在「不补偿」一侧的三类：
  - `ErrRateLimited`：共享并发名额，自己会清。
  - `ErrBudget`：别人此刻正占着的上限，或一笔低于 hold 的结算就会腾出来的月桶。Harness 把它呈现为账号可处理的状态，网关无权替它宣判步骤已死。
  - `ErrState`：这一回合不归本次调用——别的 worker 正在派发，或它已终态。
  另外 `endUndispatched` 只在本事务**确实把请求取消掉**时才放弃保留声明：否则一个已付费、尚未消费的结果会被标成 `abandoned` 而永远取不回来。准备阶段不需要补偿——`admit` 同事务，失败即整体回滚。底层单请求模式在网关**证明未受理**后可重试一次，`maxAttempts` 封顶。生产 `Call` 使用下述独立计量的对话容灾链，每次额外尝试创建自己的请求和预留，不改写上一笔未知费用。
- **未结束传输的尝试不重复派发（底层单请求模式）**：请求处于 `dispatching` / `streaming` / `unknown` 时，同 `BindingKey` 再次 `Call` 直接返回 `ErrUnknown` 要求核实，不会「发一次看看到底受理没有」——那正是一次性许可要防的重复计费。`CallOutcome.RequestID` 在 `Call` 返回错误时**也会填**（`Dispatched` 同理），否则调用方无法说出要核实的是哪个请求。**已知缺口见下方「验证缺口」第 4 条：卡在 `dispatching` 的请求目前没有核实入口。**
- **请求身份**：`(account_id, caller_service, caller_operation_id)` 唯一；`request_hash` 覆盖精确消息、工具 schema、model/price 快照、输出上限与媒体内容摘要，不含 epoch、临时 URL 与 trace。价格版本变化会产生新 hash，但**不会改写已有请求**。
- **派发许可**：`llm_attempts.permit_digest` 全账号唯一，且 `permit_claimed_at` 只能由一次 `Execute` 置位；旧进程迟到或 worker 接管都领不到第二个许可。`Execute` 还会用 `request_hash` 核对调用方传入的载荷，不一致直接拒发。
- **按冻结的部署发送**：`Execute` 在发送前用 `sameDeployment` 核对当前目录条目仍是准备时冻结的那个部署（catalog 版本、deployment key、provider、请求 model id、接受别名、价格版本与币种），不一致直接 `ErrConflict` **拒发**；线上请求体里的 model id 取自冻结快照而非当前配置。否则「改一次目录」就会把已按旧模型定价、定 hold 的请求发到另一个收费模型上——等结果回来再判协议错误，钱已经花了。
- **收尾不跟随调用方取消**：网络调用用调用方 ctx，但 `finishSuccess` / `finishFailure` 的持久化跑在 `context.WithoutCancel` + 30s 超时的独立 ctx 上。调用方中途放弃时，本次尝试证明了什么仍要落库、已结束的传输仍要归还共享并发名额；共用 ctx 会把 attempt 永远留在 `dispatching` 并漏掉平台名额。
- **证据分类**：`unaccepted`（零费用、可重新准入）只来自**该部署在目录里显式声明**的「处理前拒绝」状态码（`unaccepted_statuses`，DeepSeek 据官方错误表列 429——依据是厂商文档，不是实测到的 429），或受信运维的 `VerifyUnacceptedInTx` 核实。未声明的状态码一律不享受该待遇：400/401/402/422 是 `rejected`，5xx、超时、**任何传输层失败**、流中断都是 `unknown`（保留 hold 与费用疑问）——Go 的传输错误不能证明「一个字节都没发出去」，所以网关不从它推断未受理。协议越界（模型路由变化、重复 tool_call_id、结束前断流）单列 `protocol`。**重发一次可能已计费的调用是本网关最贵的错误，所以默认永远是 unknown。**
- **证据优先级**：`evidence_rank`（供应商账单 10 > 核实未受理 8 > 本地按用量推算 5 > 运维口述 3）在推进当前位置前生效。低等级证据、`Supersedes` 指向的不是当前证据、或**同级之间没有可判定先后**时，**不动账本**，只把该证据挂 `pending` 等人工裁决，并计入 `GetUsage.OpenEvidence`。同级要放行只有两条路：`Supersedes` 明确指向当前已入账证据，或供应商自己的 `ProviderRev` 是**可比较的递增整数**（其它形式一律判为不可判定——到达时间不是事实先后，`received_at` 不参与判断）。
- **币种一律挂起不折算**：证据币种与该请求预留的币种不一致时，措施同上（留史 + `pending`），不会开出该币种的位置、不会进月桶，也不参与 hold 重算。网关内不做任何汇率换算。
- **锁序**：统一为 平台限流记录 → 分组准入行 → 预算桶 → request → reservation → attempt → position。`RearmInTx` 按 `gateway.md` 原话先锁分组/原预算桶再锁 request；`RedispatchInTx` 把它和 `BeginDispatchInTx` 合成一个事务，因此**先**取平台限流行再进 `RearmInTx`（否则会变成 L2→L4→L1 的逆序）；释放 hold（取消、拒绝后释放、未认领预留释放）都先锁月桶再锁预留；`finishSuccess` / `finishFailure` 在动 request 前先用 `LimitView.Lock` 取平台限流行（它们随后要释放并发许可），因此派发事务与收尾事务不会以相反顺序拿这两行；`VerifyUnacceptedInTx` / `CancelInTx` 不触碰该行，从月桶开始即可。预留的 period/currency、分组身份、原上界与请求的 model_key 都不可变，先无锁有界预读、锁后重新校验（`RearmInTx` 会核对上界/月份未变），FND-07 的 Harness 按同一顺序实现即不构成 ABBA。
- **月桶只由预留创建**：结算路径只锁桶不建桶，缺桶按 `ErrConflict` 报错而不是补一个空桶（补桶会把该月上限钉成 policy 默认值，掩盖账本缺行）。已知边界：桶的 `limit_micros` 在当月第一次准入时写定，中途调整账号上限要到下个月生效。
- **hold 重算按 attempt 计**：判断「哪些分量仍未决」只看**当前 attempt** 的位置，前一次尝试的零费用拒绝证据不会释放本次尝试的 hold。已入账总额 `actual_micros` 仍跨 attempt 汇总。
- **预留必须覆盖请求**：`PrepareInTx` 用与预留同一套配方重算上界（含**工具 schema** 字节），超出 `initial_reserved_micros` 直接 `ErrBudget`——请求变大只能走新准入。
- **计价**：三个不重叠分量 `input_cached` / `input_uncached` / `output`，`input_uncached = prompt_tokens − cached`，reasoning 已含在 output 不重复计。费率按**派发时刻**所在时段取，预留按 peak/off-peak 的较大者取保守上界。金额为整数 micros，`CostMicros` 用 `big.Int` 有理数向上取整。**token 与费用两个预算各自结算**：token 总量只需要输入/输出两个总数，缓存明细缺失或不自洽只让费用留疑问、不拖住 token 额度。
- **余额与超支**：`spent + reserved <= limit` 只约束**新准入**；实际超支全额入账并从此拒绝新准入，不把 spent 截断到 limit。
- **unknown 出口**：DeepSeek 无请求状态查询与取消 API（目录记 `query=none` / `cancel=none`），unknown 可由受信运维入口 `VerifyUnacceptedInTx(requestID, evidenceSource)` 带来源核实后清除（记零费用）；派发满 23 分钟（传输上限 15 分钟 + 8 分钟等待窗口）仍无结论的 Chat attempt 由巡检 `SettleUnverifiable` 按估算结清：输入按预留时的输入上界（1 字节 1 token、未命中缓存的上界单价）、输出记 0，证据为 `operator_attested`、键后缀 `:unverified_estimate`，请求置 `failed`，hold 全部释放（owner 2026-10-14）。估算不是「算零」；供应商账单、用量推导或核实未受理的证据等级更高，之后到达会替换估算。

## Eino 模型出口

`Service.NewEinoModel(ModelSession)` 返回实现 `model.ToolCallingChatModel` 的适配器：`Generate` / `Stream` 都只是把一次 `Call` 包成框架形状，`WithTools` 返回隔离配置而非改共享实例。框架重试、failover 与 Skill 模型覆盖不开放——真实重试只由 Gateway 协调层控制（对话容灾链或底层 `RedispatchInTx`），补偿规则与上面一致。

`ModelSession` = `CallSession` + 三项框架侧配置：

- `TurnKey(ctx, chat) (string, error)`：**必填，无默认值**。框架调用 `Generate` 时没有任何「恢复」概念，持久步骤身份只能从这里进来；给一个进程内默认值等于让每次恢复都重新付费，所以宁可构造时报错。
- `Consume`：直接透传给 `CallInput.Consume`。要记录 step 的运行必须设置它，没有自己业务行的辅助调用（如摘要）可以留空。
- `Stream`：`Generate` 的默认取值；`Stream()` 恒为真。

两处刻意的转换行为：

- Eino 的 `ParamsOneOf` 无法表达 `additionalProperties`，适配投影会为每个 object 节点补 `additionalProperties:false`（收紧，不是丢弃调用方意图）；其余不在受测子集内的关键字仍被拒绝。
- 框架 state 携带的多模态分片一律拒绝（`ErrCapability`）：媒体必须由调用方的 ContextBuilder 以已授权、已 pin 的句柄传入。
- `finish_reason` 为 `length` / `error` 时**不把工具调用交还框架**（`FinishReason` 仍如实返回），避免 ReAct 循环拿被截断的参数去跑真实业务工具。

## 部署配置

| 环境变量 | 作用 |
|---|---|
| `DEEPSEEK_API_KEY` | DeepSeek 凭证；**只经环境变量注入**，不入库不入 git |
| `AICODEWITH_API_KEY` | AiCodeWith 中转凭证（GPT-6、Claude 5.5 与 Gemini 4 系列）；同上 |
| `KRILL_AI_API_KEY` | Krill AI Openai 官渠凭证；配置后 GPT-6 对话优先走 Krill |
| `FOUR_ROUTER_API_KEY` | 4Router 中转凭证；配置后 Claude 5.5 对话优先走 4Router |
| `CREATIVE_LLM_CATALOG` | 可选，覆盖内置目录的 JSON 文件路径 |
| `CREATIVE_LLM_MONTHLY_LIMIT_MICROS` | 每账号月度费用上限（micros，默认 20_000_000 = 20 USD） |
| `CREATIVE_LLM_MONTHLY_TOKEN_LIMIT` | 每账号月度 token 上限（默认 5_000_000） |

### 模型与部署

目录分两层（设计：`.codestable/features/2026-10-09-model-routing/model-routing-design.md`）：

- **模型**（`Model`）是摄影师选择的对象：`model_key`、显示名、声明的能力、按优先级排列的部署列表。目录 API 只暴露这一层，不出现供应商。
- **部署**（`Deployment`）是某家服务商对这个模型的一次具体接入：协议、`vendor_key`、地址、凭证变量、`request_model_id`（各家叫法不同就写在这里，如 `gpt-6-astra-0907`）、`accepted_model_ids`、价格、限流。一个部署只属于一个模型。
- 加载时校验：模型声明的每项能力，它列出的每个部署都必须支持（上下文与最大输出不得小于声明值），否则拒绝加载——路由到任何一个部署都不会超出请求被准入的能力。请求按模型声明的能力检查，不按部署实际更强的能力。
- **路由**（`Catalog.route`）：按优先级取第一个已启用的部署；没配凭证的部署被禁用并带原因。所有部署都不可用时模型显示为不可用，原因取优先级最高的那个部署。管理后台将来在这一处接入数据库里的顺序与开关。
- 请求在 `PrepareInTx` 时冻结路由选中的部署（`model_snapshot.deployment_key`）；派发、重新准入与执行都按冻结的部署取配置（`Catalog.Deployment`），优先级之后怎么变都不会把已准备的调用挪走；冻结的部署从目录里删掉时以 `ErrConflict` 拒绝，不发送。
- 网关启动时要求**每个已启用的部署**都有适配器和凭证，而不只是当前排第一的那个。
- 2026-10-10 起，生产对话 `Call` 按下述策略重试和切换；每个实际请求保留自己的部署/价格快照。Owner 明确要求暂不做熔断，每轮重新从最高优先级开始。

`CREATIVE_LLM_CATALOG` 文件格式与内置目录同构：

```jsonc
{
  "version": "…", "currency": "USD",
  "models": [{"model_key": "gpt-6-astra", "display_name": "GPT-6 Astra", "capability": {…},
              "deployments": ["aicodewith/api/gpt-6-astra"]}],
  "deployments": [{"deployment_key": "aicodewith/api/gpt-6-astra", "vendor_key": "aicodewith",
                   "provider": "openai_responses", "credential_env": "AICODEWITH_API_KEY", "enabled": true, …}]
}
```

文件里 `enabled: true` 的部署若凭证变量未设置，加载时同样被禁用并写明原因。2026-10-09 之前的扁平格式（`models` 直接是部署条目）已作废。

### 内置目录

内置目录 `DefaultCatalog` 版本 `deepseek-aicodewith-krill-claude-4router-gemini-2026-12-16-v2`（共 9 个在架模型；`deepseek-flash` 非思考模式、`deepseek-v4-pro`、`gpt-6-sol`、`gpt-6-astra` 已于 2026-12-01 下架），GPT-6 系列优先使用 Krill，备用供应商为 AiCodeWith。Claude 模型依次尝试 4Router、AiCodeWith 部署，Gemini 4 首批接入 AiCodeWith 单部署，DeepSeek 保持单部署。DeepSeek 价格来源见
<https://api-docs.deepseek.com/quick_start/pricing>（2026-09-11 读取）：

| model_key | 显示名 | 供应商模型 | 思考模式 | tool_choice | 图片输入 |
|---|---|---|---|---|---|
| `deepseek-flash-thinking` | DeepSeek Flash | `deepseek-flash` | enabled | ✗（派发前拒绝） | ✓ |

flash 的图片输入 2026-10-09 按实测开启：64–400 px 约 184 个输入 token，1600 px 起封顶约 994（3000 px 相同），在 `EstimateInputTokens` 每图 4096 的上界之内；证据见 `TestLiveDeepSeekFlashSeesAnImage`。

GPT-6 系列原有 AiCodeWith 部署经 AiCodeWith 中转（`vendor_key=aicodewith`，`https://api.aicodewith.ai/v1`），走 **Responses 协议**（`openai_responses` 适配器）而不是 chat completions：OpenAI 文档写明 chat completions 不把推理带回后续轮次，多步工具调用会降质。请求固定 `store:false` + `include:["reasoning.encrypted_content"]` + `reasoning.context:"all_turns"`，加密推理条目随助手消息存入 `reasoning` 列、下一轮原样交回。推理只回给**产生它的同一部署、同一模型**：加密内容绑定上游组织，同一个模型换到另一家服务商会被 400 拒绝，而 400 不允许切换；换了部署就丢弃推理，只损失这一轮的连续性与缓存。DeepSeek 的明文推理与 GPT 的加密条目互不串用，DeepSeek 思考部署收到 GPT 轮次时 `reasoning_content` 置空。

| model_key | 推理强度 | 输入 / 缓存 / 输出（USD 每百万） | 上下文 / 最大输出 |
|---|---|---|---|
| `gpt-6.3-astra` | medium | 20 / 0.8 / 60（保守上界） | 1M / 128K |
| `gpt-6.2-sol` | medium | 5 / 0.2 / 15（保守上界） | 1M / 128K |
| `gpt-6.2-astra` | medium | 20 / 0.8 / 60（保守上界） | 1M / 128K |
| `gpt-6.1-sol` | medium | 2 / 0.1 / 10 | 1M / 128K |

**中转注入的系统提示**（2026-10-09 实测）：请求不带 `instructions` 时，AiCodeWith 会塞入约 2.2 万字符、约 4300 token 的 Codex 编程助手提示词，模型会自称 Codex，每次调用也多出这部分输入。所以适配器把**开头的纯文字系统消息合并进顶层 `instructions`**（对话中途的系统消息仍留在 `input` 原位）；带上自己的指令后，一句话提问的输入从约 4300 token 降到约 120。中转仍会在指令末尾追加一段 `<gateway_time_context>`，时区写的是 `America/Los_Angeles`，并声明它优先于其他来源的当前时间——北京上午时它给出的「今天」是前一天，涉及日期的提示词要注意这一点。

此前对 GPT-6 系列的实测中，回包的模型名与请求 ID 完全一致；400 px 图片约 200 个输入 token 且描述正确；加密推理连续三轮跨轮交回都被接受；medium 强度下一轮 3–8 秒，远低于传输上限；medium 下简单步骤经常不产生推理（推理 token 为 0），这是模型自己的选择。真实接口测试为保证产生推理，工具循环用 high 强度。

GPT-6.3 Astra 的平台价格依据 [OpenAI Standard 长上下文价格](https://developers.openai.com/api/docs/models/gpt-6.3-astra)，与 Krill 部署使用相同的计费上界。AiCodeWith 按「官方价 × 渠道折扣」扣费（订阅渠道约 1 折），便宜渠道被风控时自动切到更贵的渠道，所以目录按官方价记账，作为始终成立的上界；账面费用会高于中转实扣。中转未公开任何「处理前拒绝」的状态码，`UnacceptedStatuses` 为空。

### Claude 5.5 系列（AiCodeWith，2026-10-16）

`claude-opus-5-5`（Claude Opus 5.5）与 `claude-sonnet-5-5`（Claude Sonnet 5.5）经 AiCodeWith 中转，走 **Anthropic Messages 协议**（`anthropic_messages` 适配器），Base URL 是根地址 `https://api.aicodewith.ai`（**不带** `/v1`，适配器自己拼 `/v1/messages`），复用 `AICODEWITH_API_KEY`，与 GPT-6 共用 `aicodewith/api` 限流键（同一个中转账号）。

| model_key | 推理强度 | 输入（含缓存写入）/ 缓存读取 / 输出（USD 每百万） | 上下文 / 最大输出 | tool_choice / temperature / json_object |
|---|---|---|---|---|
| `claude-opus-5-5` | medium | 5 / 0.2 / 20 | 1M / 128K | ✗ / ✗ / ✗ |
| `claude-sonnet-5-5` | medium | 2.5 / 0.2 / 10 | 1M / 128K | ✗ / ✗ / ✗ |

- **思考不可关闭**：两个模型都只接受自适应思考（`thinking: {type: "adaptive"}`），`disabled` 与 `budget_tokens` 都是 400；强度只能用 `output_config.effort` 控制，部署固定为 medium（Opus 5.5 的 API 默认也是 medium，Sonnet 5.5 默认 high）。
- **强制工具调用不可用**：`tool_choice` 的 `any`/`tool` 被中转直接 400（2026-10-16 实测），目录关闭 `ToolChoice`，由 `CheckCapability` 派发前拒绝。官方 API 在这两个模型上拒绝 `temperature`（中转实测会忽略），Messages 协议没有 `json_object` 模式，二者同样关闭。
- **thinking 回传**：响应里的 thinking 块带签名（默认 `display: omitted`，文本为空），适配器把整轮 content 数组原样封存进 `reasoning` 列（`format: anthropic_messages`，记录部署与模型）。只在**当前工具循环**内交回——即最后一条创作者消息之后的助手轮次，且部署、模型一致、正文与工具调用 ID 未变时才原样回放；更早轮次与对不上的轮次按正文和工具调用重建、不带 thinking。原因：thinking 块只在它之前的全部内容逐字节不变时有效，而历史在两次运行之间会被裁剪和压缩；循环内历史只增不改。按同一规则丢弃早轮 thinking，回放块产生时看到的前缀也一致。工具参数按模型原文回放，不经解码重编码，避免键序变化改动 prompt。DeepSeek 思考部署与 Responses 适配器都不会读取这种封存记录。
- **提示缓存**：每个请求带顶层 `cache_control: {type: "ephemeral"}`（自动缓存到最后一个可缓存块）。实测同一约 6900 token 前缀第二次调用读到 6936 token 缓存。缓存写入按 1.25× 输入价计费，而合同只有「缓存读取 / 未命中输入」两个分量，所以写入并入未命中输入、目录的未命中单价直接取 5 分钟缓存写入价（与 Krill 节同一做法）：不会少计，普通输入多记 25%，仍是上界。
- **中转渠道**：AiCodeWith 按「价格优先、自动兜底」在渠道间切换，渠道开关在控制台按账号设置，请求侧不能指定。开着特价渠道时实测落到转换渠道：注入一段 Kiro 身份提示（我们的 system 提示写明身份时仍以我们为准）、thinking 明文返回、usage 只有 `input_tokens_details.cached_tokens`、伪造签名也被接受；owner 2026-10-16 关闭特价渠道后返回官方形状（`msg_011C…`、`cache_read/creation_input_tokens`、`output_tokens_details.thinking_tokens`）。适配器两种 usage 形状都读；转换渠道的 `cached_tokens` 按「不含在 input_tokens 内」累加，最坏只会多计。
- **流式 usage**：`message_start` 带缓存计数、`message_delta` 只带 input/output，适配器逐字段合并后再换算，不会丢掉开头的缓存读取。
- 价格为 Anthropic 官方价（AiCodeWith 模型页标注同一官方价，渠道折扣 1.9–6.5 折）。中转未公开「处理前拒绝」状态码，`UnacceptedStatuses` 为空。每次尝试按上界预留：Opus 约 256K×5 + 128K×20 ≈ 3.84 USD，Sonnet 约 1.92 USD。
- 尚未处理：Opus/Sonnet 5.5 把工具调用之间较长的说明放进 thinking 块（omitted 下为空），长工具循环里正文提示会变少；如需展示进度，可用 `display: "updates"`（beta `thinking-display-updates-2026-08-18`），但与「推理不展示给任何人」的合同约定冲突，需另行决策。拒答（`stop_reason: refusal`）映射为 `refused`，未接服务端 fallback。

### 4Router 接入（2026-10-16）

AiCodeWith 的 Claude 渠道对智能体任务太慢（owner 2026-10-16），新增 4Router 作为 Claude 5.5 的首选部署，AiCodeWith 退为兜底。依据 [手动配置](https://docs.4router.net/guides/manual-config/) 与 [模型分组](https://docs.4router.net/guides/model-groups/)：

- `vendor_key=fourrouter`（厂商标识须以字母开头），部署键为 `4router/api/<model_key>`，Base URL 为根地址 `https://4router.net`，同样由适配器拼 `/v1/messages`；`x-api-key` 鉴权（无效令牌返回 401 `4router_error`），凭证环境变量 `FOUR_ROUTER_API_KEY`。
- 接入 `claude-opus-5-5` 与 `claude-sonnet-5-5`，同名发送；推理强度、能力开关、提示缓存与 thinking 回传规则都与 AiCodeWith 部署相同。thinking 封存记录带部署键，跨部署切换时按正文重建、不交回对方的签名。
- 两个密钥都配置时，新请求优先 4Router；超时、429、5xx 先在 4Router 上按对话容灾策略重试，401/402/403 直接切到 AiCodeWith。已冻结的 AiCodeWith 请求仍使用原部署。外发同意从 `egress-2026-10-1` 起按「平台签约的模型供应商」整体授权，换供应商不需要重新同意。
- 4Router 的 key 绑定控制台里的分组，能访问哪些模型、倍率多少都看分组；文档只列出可接第三方软件的分组（`ClaudeApi`、`ClaudeApiV`、`OfficialClaude`、`cheapClaude`、`ClaudeExtern`），`ClaudeMax`、`ccMax-sale`、`AppClaude` 不允许第三方接入。价格按 Anthropic 官方价做保守上界（与 AiCodeWith 同一套，缓存写入并入未命中输入），版本 `4router-<model>-upper-bound-2026-10-16`。
- 文档的分组表只写到 `claude-opus-5` / `claude-sonnet-5`，但我们的 key 在 `/v1/models` 里能看到 `claude-opus-5-5` 与 `claude-sonnet-5-5`。
- 2026-10-16 实测（`TestLiveClaude*` 的 `FOUR_ROUTER_API_KEY` 子测试全部通过）：回包全是官方形状（`msg_011C…`、`cache_read/creation_input_tokens`、`output_tokens_details.thinking_tokens`、流里有 `ping`、thinking 文本省略但带签名），没有身份注入；带签名 thinking 在工具循环内交回被接受；强制 `tool_choice` 与 `temperature` 和官方一样返回 400；自动提示缓存第二次读回。同一套验收 4Router 65 秒、AiCodeWith 136 秒，其中工具循环 47 秒对 106 秒；TLS 建连 0.1 秒，吐字 80–99 token/s。
- 4Router 的 thinking 是真正的 adaptive：步骤简单、或 system 提示要求「回答尽量简短」时，Sonnet 完全不思考；AiCodeWith 的渠道每次都思考。所以同一步换路由后思考量可能不同，真实接口工具循环测试为此改用较难的乘法、并去掉「简短」提示。

### Krill AI 接入（2026-10-10）

依据登录后的 [Openai 官渠教程](https://www.krill-code.com/app/tutorial?channel=Openai+%E5%AE%98%E6%B8%A0&client=api-code)、同页 OpenCode 配置和[模型广场](https://www.krill-code.com/app/pricing)：

- `vendor_key=krill-ai`，部署键为 `krill-ai/codex/<model_key>`，API Base URL 为 `https://api.kbsfdxc.net/backend-api/codex`；使用 Bearer 鉴权，凭证环境变量为 `KRILL_AI_API_KEY`。
- 接入 `gpt-6.3-astra`、`gpt-6.2-sol`、`gpt-6.2-astra`、`gpt-6.1-sol` 模型，同名发送；复用 Responses 适配器，POST `/backend-api/codex/responses`，medium 推理、`store:false`、加密推理回传。`reasoning_context` 是部署可选扩展，Krill 留空不发送，AiCodeWith 继续设置 `all_turns`。
- 模型广场给出 1.05M 上下文、128K 输出，目录沿用保守的 1M/128K；教程 OpenCode 示例统一写 272K，不用该客户端示例覆盖模型广场的能力表。
- 包括 `gpt-6.3-astra` 在内的 GPT-6 模型优先使用 Krill。仅配置 `AICODEWITH_API_KEY` 时直接使用 AiCodeWith。两个密钥都缺失时，模型仍列出并标为不可用。已冻结的 AiCodeWith 请求仍使用原部署。超时、429、5xx 按下述对话容灾策略重试和切换，每次单独记账。历史文本与工具结果保留，其他部署的加密推理不发给 Krill。
- Krill 模型不设置平台共享并发/频率门禁；查询、取消能力暂不声明。

平台采用**保守上界**记账，金额可能高于 Krill 钱包实扣。登录价格表显示 Standard 渠道倍率 0.15，且钱包有单独的充值换算；平台不把折扣或钱包单位直接当 USD 结算。按未打折价格、>272K 长上下文档以及非缓存输入包含 30 分钟缓存写入（1.25×）的上界记账；`gpt-6.3-astra` 和 `gpt-6.2-astra` 的平台输入窗口收紧至 `128K`（其余内置模型为 `256K`），保证在无分词器前提下同时覆盖 >272K 与缓存写入，且首轮预留（\$17.92）仍落在默认 20 USD 月度额度内（AiCodeWith 的 GPT-6.2 和 GPT-6.3 兜底部署采用相同的 >272K + 30 分钟缓存写入上界：`gpt-6.2-sol` 5 / 0.2 / 15，两款 Astra 均为 20 / 0.8 / 60）：

| model_key | 输入 / 缓存读取 / 输出（平台 USD 每百万 token） |
|---|---|
| `gpt-6.3-astra` | 20 / 0.8 / 60（[OpenAI Standard 长上下文价格](https://developers.openai.com/api/docs/models/gpt-6.3-astra)，含 30 分钟缓存写入） |
| `gpt-6.2-sol` | 5 / 0.4 / 15 |
| `gpt-6.2-astra` | 20 / 0.8 / 60 |
| `gpt-6.1-sol` | 5 / 0.4 / 15 |

缓存写入包含于未命中输入，按较高输入单价保守计入，不重复相加。未启用 Fast / Ultrafast。若要精确映射钱包账单，应另行扩展阶梯价格、缓存写入分量与币种换算。

在 API 与 creative-worker 的环境中配置密钥并重启两者即可启用；若设置了 `CREATIVE_LLM_CATALOG`，该文件会完全覆盖内置目录，需要同步增加 Krill 部署。不同线路可在自定义目录调整 `base_url`，不要把密钥写进目录文件。

本次模拟协议测试覆盖路由优先级、缺失凭证、旧部署可恢复、路径与鉴权、JSON/SSE、工具调用、usage 和跨供应商历史隔离；真实供应商验收已于 2026-10-10 16:02（Asia/Shanghai）通过：

```bash
# 从项目工作区根目录运行；会调用真实供应商，测试账号预算上限 1 USD。
set -a && . ./.env && set +a
cd backend
KRILL_AI_LIVE=1 go test ./internal/platform/llmgateway/ -run '^TestLiveKrillModelsAndToolHistory$' -count=1 -v
# 如只验收 GPT-6.3 Astra，将上面的 -run 参数改为 '^TestLiveKrillModelsAndToolHistory$/^(tool-vision-)?gpt-6[.]3-astra$'
```

实测 `TestLiveKrillModelsAndToolHistory` 全部通过：共 5 次请求，三个模型的非流式回答均返回匹配的模型 ID 和输入/输出用量；GPT-6.1 Sol 完成图片识别、流式工具调用及工具结果回传后的回答。主体耗时 85.83 秒，其中三个单轮回答分别为 56.49 / 11.87 / 5.46 秒。测试账号预算上限 1 USD，不代表实际消费 1 USD；未核对供应商钱包扣款。该用例允许模型不产生加密推理，因此不单独证明每轮均有非空加密推理回传。

2026-12-16 分别验收 Krill 和 AiCodeWith 的 `gpt-6.3-astra`（默认 `medium`）。两条线路均同名返回，流式工具调用后都正确识别了测试图左右颜色和工具返回的 3 个节点。两次首轮工具调用均未返回加密推理，未验证非空推理回放。

| 供应商 | 单轮文本输入 / 输出 token | 工具结果回传后输入 / 输出 token |
|---|---|---|
| Krill | 3,493 / 49 | 3,850 / 28 |
| AiCodeWith | 35 / 39 | 314 / 28 |

同一短文本请求在 Krill 上报的输入量明显更高，原因未确认。`EstimateInputTokens` 按模型每轮额外预留 4,096 token，两条线路均采用这个预留值，结算仍按实际用量。单独复验 AiCodeWith 可在已配置 `AICODEWITH_API_KEY` 的 backend 目录运行 `go test ./internal/platform/llmgateway/ -run '^TestLiveAICodeWithModelsAnswer$/^(tool-vision-)?gpt-6[.]3-astra$' -count=1 -v`，会产生费用。

2026-11-27 接入 `gpt-6.2-sol`、`gpt-6.2-astra` 实测通过：
- AiCodeWith：`TestLiveAICodeWithModelsAnswer`（`gpt-6.2-sol` 3.76s / in 35 out 33、`gpt-6.2-astra` 3.61s / in 35 out 39，同名返回且无注入提示词）、`TestLiveAICodeWithReasoningToolLoop`（`gpt-6.2-sol` 连续 3 轮加密推理跨轮交回与流式工具调用，16.06s）、`TestLiveAICodeWithSeesAnImage`（400 px 图片 in 243 token，2.12s）。
- Krill AI：`TestLiveKrillModelsAndToolHistory`（5 个 GPT-6 模型单轮回答 + `gpt-6.2-sol` / `gpt-6.2-astra` 各自的识图与流式工具循环全部通过，总耗时 37.71s）。

### 思考强度枚举（2026-11-27 实测交集）

摄影师可在发起运行时选择 `reasoning_effort`（缺省时使用模型的 `default_reasoning_effort`）；目录加载时强制要求同一模型的全部部署都覆盖该模型声明的 `capability.reasoning_efforts`，避免容灾切换命中 400：

| model_key | 支持的 `reasoning_efforts` | 默认值 | 实测依据 |
|---|---|---|---|
| `deepseek-flash-thinking`（显示名 DeepSeek Flash） | `low`, `high`, `max` | `high` | DeepSeek 原生思考强度，2026-11-27 实测均 200 且返回 `reasoning_content` |
| `gpt-6.3-astra` | `low`, `medium`, `high`, `xhigh`, `max` | `medium` | [OpenAI 模型说明](https://developers.openai.com/api/docs/models/gpt-6.3-astra)，Krill 和 AiCodeWith 实测 `medium` |
| `gpt-6.2-sol` / `gpt-6.2-astra` / `gpt-6.1-sol` | `low`, `medium`, `high`, `xhigh`, `max` | `medium` | Krill 与 AiCodeWith 均接受这 5 档，`none`/`minimal`/`ultra` 均 400 |
| `claude-opus-5-5` / `claude-sonnet-5-5` | `low`, `medium`, `high`, `xhigh`, `max` | `medium` | Anthropic 官方 `output_config.effort` 与 AiCodeWith 实测均 200 |
| `gemini-4-hydrogen` / `gemini-4-neon` | `low`, `medium`, `high`, `xhigh` | `medium` | Google 官方 Gemini 4 `thinkingLevel` 枚举与 AiCodeWith `/gemini_cli` 实测均 200 |

### Gemini 4 系列（Google Gemini 协议 / AiCodeWith，2026-12-01）

`gemini-4-hydrogen`（Gemini 4 Hydrogen）与 `gemini-4-neon`（Gemini 4 Neon）走原生 **Google Gemini 协议**（`google_gemini` 适配器，[provider_gemini.go](../../backend/internal/platform/llmgateway/provider_gemini.go)），首批接入供应商为 AiCodeWith（`vendor_key=aicodewith`，复用 `AICODEWITH_API_KEY`）。依据 [AiCodeWith Gemini 文档](https://docs.aicodewith.ai/zh/docs/developer-gemini)：

- Base URL 为 `https://api.aicodewith.ai/gemini_cli`（**不带** `/v1`），适配器按 `POST {BaseURL}/v1beta/models/{model}:generateContent`（非流式）与 `:streamGenerateContent?alt=sse`（流式）派发，携带 `Authorization: Bearer <key>`。
- 系统消息经顶层 `systemInstruction` 发送；工具声明通过 `tools[].functionDeclarations[].parametersJsonSchema` 原样传递 JSON Schema（支持 `additionalProperties: false`），`tool_choice` 映射为 `toolConfig.functionCallingConfig.mode`（`AUTO`/`ANY`/`NONE`）。
- 思考强度通过 `generationConfig.thinkingConfig.thinkingLevel` 传递大写枚举（`LOW`/`MEDIUM`/`HIGH`/`XHIGH`）；目录默认 `medium`（与 GPT-6 / Claude 5.5 保持一致），加载期校验 `google_gemini` 部署只能声明 Gemini 协议支持的档位。
- **`thoughtSignature` 封存与回放**：响应中携带 `thought: true` 或 `thoughtSignature` 的模型轮次会被重组并封存进 `reasoning` 列（`format: google_gemini`，记录 `deployment`、`model` 与清洗后的非空 `parts`——流式末尾空文本上的签名会并入前一个正文 part，避免回放时触发 Gemini `required oneof field 'data' must have one initialized field` 400；非流式保留服务端原始 part 边界）。仅在同一部署、模型别名合法且正文与工具调用（按顺序、名称、规范化参数匹配，兼容运行期改写工具调用 ID 与持久化首尾空白裁剪）未改动时原样回放，并把改写后的业务 ID 映射回上游原始 `functionCall.id` 配对 `functionResponse`；跨部署、换模型或跨协议（DeepSeek / OpenAI / Anthropic）自动剥离不外泄。并行工具结果合并为单个 `user` content，携带图片的工具结果经 `functionResponse.parts[].inlineData` 与 `$ref` 传递。
- **Usage 计量**：Gemini `promptTokenCount` 已包含 `cachedContentTokenCount`；Proto3 JSON 省略值为 0 的整数字段，因此在 `promptTokenCount` 存在且 `cachedContentTokenCount` 缺省时按 0 缓存结算。`candidatesTokenCount` **不含** `thoughtsTokenCount`，适配器汇总两者计入 `OutputTokens`（与 Google 官方计费口径及本网关“推理含于输出”契约一致）。`finishReason=STOP` 且含 `functionCall` 时映射为 `tool_calls`。
- **中转渠道特性（2026-12-01 实测）**：
  - `gemini-4-hydrogen` 在 AiCodeWith 经济档渠道下可能返回 `modelVersion: "gemini-4-hydrogen-sonar"`，已纳入 `accepted_model_ids`。
  - Google 官方文档声明 Gemini 3.6+ 静默忽略 `temperature`，目录保持 `Temperature: false`。
  - 实测在 AiCodeWith `/gemini_cli` 上携带 `generationConfig.responseMimeType: "application/json"` 会导致 `gemini-4-neon`（流式与非流式均复现）反复挂起超时，且在 `gemini-4-hydrogen` 部分渠道与工具组合时被忽略；适配器保留 `responseMimeType` 编码供后续直连部署使用，AiCodeWith 内置部署将 `JSONObject` 设为 `false` 在派发前拦截。
  - AiCodeWith 经济档渠道会附加约 1.3–1.6 万 token 的 CLI 系统前缀（重复调用自动命中约 9,700–10,700 缓存 token），`systemInstruction` 仍决定助手身份。
- **价格（保守上界，USD 每百万 token）**：`gemini-4-hydrogen` 1.50 / 0.075 / 7.50（Google 官方 Standard 与 AiCodeWith `/api/v1/channels/pricing` 一致）；`gemini-4-neon` 3.00 / 0.30 / 15.00（输入输出与双方一致，缓存读取取 AiCodeWith 报价 \$0.30 作为高于官方 \$0.15 的保守上界）；隐式缓存无写入费。上下文上限 `1,048,576`、同步最大输出 `65,536`、平台窗口 `256,000`。
- **2026-12-01 真实接口验收**（`GEMINI_LIVE=1 go test -v ./internal/platform/llmgateway -run '^TestLiveGemini' -timeout 10m -count=1`，总耗时 92.68s，全部通过）：
  - `TestLiveGeminiModelsAnswer`：`gemini-4-hydrogen`（流式 + 非流式，8.43s）与 `gemini-4-neon`（流式 + 非流式，13.67s）均正常响应、命中身份指令且返回完整 usage。
  - `TestLiveGeminiToolVisionAndThoughtSignature`：`gemini-4-hydrogen`（7.37s，封存 1,348 字节）与 `gemini-4-neon`（12.41s，封存 1,616 字节）均完成流式工具调用、`thoughtSignature` 跨轮回放与 `functionResponse.parts` 识图验证。
  - `TestLiveGeminiReasoningEfforts`：`gemini-4-hydrogen`（15.31s）与 `gemini-4-neon`（31.09s）四档思考强度 `low` / `medium` / `high` / `xhigh` 全部通过。

Krill 对话测试覆盖四个模型的文本回答，以及 GPT-6.2、GPT-6.3 的识图与流式工具回合；仅有密钥不会触发，必须显式设置 `KRILL_AI_LIVE=1`。AiCodeWith 的真实测试固定选用其自身部署，不因 Krill 优先级而误测另一家。

2026-10-16 起平台供应商并发与频率门禁退役。旧目录的 `limit_key` / `concurrency` / `rate_limit_per_minute` 仅兼容读取，不再参与校验或派发。内置目录不再声明这些字段；账号级限制以后单独实现。

**Anthropic 部署的缓存写入计价**：`provider_anthropic.go` 的 usage 映射没有独立的 cache-write 分量，缓存写入计入未命中输入。任何 `anthropic_messages` 部署（包括 `CREATIVE_LLM_CATALOG` 自定义目录）的 `input_uncached` 必须取该模型的缓存写入价（5 分钟缓存为 1.25× 输入），否则每次写入都会少计。要精确计价需另补第四个不重叠分量。

思考模式是**固定的部署参数**而非调用方参数：2026-09-11 实测确认，思考模式下带 `tool_choice` 会被供应商以 400 `Thinking mode does not support this tool_choice` 拒绝，因此该能力在目录里关掉、由 `CheckCapability` 在派发前拒绝，不浪费一次尝试去换这个结论。同时思考模式会把输出预算大量用在 reasoning 上，小 `max_tokens` 会直接 `finish_reason=length` 且正文为空。

## 对话重试与供应商容灾（2026-10-10 owner 决策）

本节取代此前“不确定结果不重试”的生产对话策略；生图任务不受本次调整影响。

- 每轮模型调用从目录优先级最高的已启用部署开始，没有熔断或跨轮降级记忆。仅切换同一模型的部署。GPT-6 系列均可从 Krill 切到 AiCodeWith。
- 每家首次调用失败后，最多再重试 5 次，即每家最多 6 次；距离上次传输结束至少 5 秒后再派发，切换下一家也沿用该间隔。
- HTTP 429、500/502/503/504、网络错误、本地传输超时、断流和上游响应失败可重试。401/402/403 直接跳到下一家。413 等请求内容错误停止派发。每次派发重新执行授权、运行资格和额度检查。取消和截止时间会中断等待及后续派发。
- HTTP 522、524 记为 `proxy_timeout`，按持久化状态码跳过当前部署的剩余尝试，沿用 5 秒间隔，下一家只接续当前模型步骤。已完成的工具结果随上下文传递，工具不重新执行。每次调用独立计费，超时尝试仍保留待核实的预留。此过程不向用户显示状态码、供应商或切换信息。
- 所有供应商尝试耗尽后返回 `ErrProvidersExhausted`，Agent 结束本轮并释放运行槽，显示“这次没能完成回复，请稍后再试。”费用结算可继续为 unknown，不因此展示无限核实进度。
- 耗尽有两种可区分的原因，错误同时包裹 `ErrProvidersExhausted` 与具体原因：后续尝试因月度额度放不下新预留而无法准入（包裹 `ErrBudget`，先尝试下一家，仍不行即结束，Agent 显示 `creative_llm_budget_exceeded`）；模型的所有部署都已禁用或从目录撤下、一次也没准入（包裹 `ErrUnavailable`，Agent 显示 `creative_model_unavailable`）。已撤下或禁用的部署在准入前跳过，不会让进行中的路线在重放时永久冲突。
- **额度算术（默认配置下的已知限制）** 每次尝试独立预留，结果未知的预留在核实前不释放。以 GPT-6.2 和 GPT-6.3 Astra 为例，首轮按 128K 输入窗口的 4 倍和 128K 输出上限预留 17.92 USD。如果首次请求结果未知，在默认 20 USD 月度额度内，余额不足以再次按相同上限预留。实际重试次数受剩余额度和本次请求预留金额限制。
- `Build` 启用 `Config.ChatRetry`，低层 `New`/阶段端口仍可使用原有单请求协议。`llm_chat_routes` 冻结本轮部署顺序并指向最终成功请求；后续尝试采用由首请求和序号派生的稳定绑定。一次完整结果最多消费一次；已结束的对话调用重放不会重新购买尝试。
- 每次网络尝试独立准入、冻结部署/价格、预留和记账。未知结果的请求在已确认本地传输结束后标为响应失败，原 attempt 的 unknown 和预算预留继续保留；`VerifyUnacceptedInTx` 接受这类“failed 但仍有 unknown attempt”的请求，核实后只释放预留，不会把它恢复成可派发。Agent 的运行结算按整个调用组汇总，重试后成功的运行会因被取代的 unknown 尝试显示待核实，直到核实或派发满 23 分钟后按估算结清。重试可能重复产生上游费用，这是 owner 授权的新可用性策略；不会伪造“未受理”来释放旧预留。计费核实与清理仍由独立整改 issue 跟踪。
- 仅有明确的本地传输结束记录才进入额外尝试。进程中断、正在派发的并发调用、无结束证据的历史 unknown 请求保持原有核实路径，不因升级自动重发。
- 流式重试会清除失败尝试的正文预览；只有完整验证并落库的工具调用才交给 Agent 执行。跨部署时仍不传递另一家产生的加密推理。
- 新增迁移 `0058_chat_failover`，以及请求的 `failure_http_status` 字段，用于保留具体 HTTP 错误码；没有 HTTP 应答的失败（超时、断连）记为 NULL。部署时先启动 API 完成迁移，再启动 creative-worker。

## 验证

```bash
make check-go PKG=./internal/platform/llmgateway/...
```

真实供应商验收默认跳过，需要显式注入凭证才会花钱：

```bash
set -a && . ./.env && set +a && cd backend && go test ./internal/platform/llmgateway/ -run TestLiveDeepSeek -count=1 -v
set -a && . ./.env && set +a && cd backend && go test ./internal/platform/llmgateway/ -run TestLiveAICodeWith -count=1 -v
set -a && . ./.env && set +a && cd backend && go test ./internal/platform/llmgateway/ -run TestLiveClaude -count=1 -v
set -a && . ./.env && set +a && cd backend && GEMINI_LIVE=1 go test ./internal/platform/llmgateway/ -run '^TestLiveGemini' -timeout 10m -count=1 -v
```

AiCodeWith 的 GPT 对话测试为每个独立测试账号设置 1 USD 月度上限。测试覆盖四个 GPT 模型的单轮回答和输入量检查、GPT-6.3 Astra 的识图与流式工具调用、GPT-6.2 Sol 的三轮加密推理回传和识图。`TestLiveClaude*` 对每个配置了凭证的 Claude 供应商（4Router、AiCodeWith，各自单独成目录）分别覆盖两个 Claude 模型各答一次（断言自称以我们的 system 提示为准）、带签名 thinking 跨轮交回的流式工具循环（每模型两轮）、提示缓存读回、看图；2026-10-16 两家各自全部通过（4Router 约 65 秒，AiCodeWith 约 136 秒）。中转的 Cloudflare 会以 403「error code: 1010」拦截 Python urllib 默认 UA，手工探测时需要带 `User-Agent`；Go 客户端不受影响。

真实调用测试自带 0.05 USD 的月度上限，三个用例覆盖非流式、流式重组与真实工具调用；它不进入默认 `make check-go` 的必跑路径。默认 `-run` 全跑时是 60 个非 live 用例通过 + 3 个 live 用例按凭证缺失 skip。

尚无覆盖、明确留给后续的验证缺口：

- `applyCostPosition` / `applyTokenPosition` 的 `affected == 0` 并发分叉分支（READ COMMITTED + `FOR UPDATE` 下后到者会重读到新 revision 并成功推进，该分支当前不可达，留作防御）。
- **FND-10 的预留到期清扫必须走 `ReleaseReservationInTx` / `CancelInTx`**，或完整复刻「锁预留行 → 读当时 hold → 按该值扣月桶 → 归零」。若改成从 `llm_reservation_expiry` 索引扫出行、在另一事务里直接减 `reserved_micros`，本模块任何守卫都拦不住额度被还两次——保护来自同事务内的 `FOR UPDATE` 重读，不是 UPDATE 上的 revision 条件。
- **`dispatching` 没有核实出口（上线前必须补，已在 owner 排期清单「完善异常恢复」内）**：`BeginDispatchInTx` 提交后、`Execute` 的 `claimPermit` 之前进程退出（部署、OOM），或 `Execute` 成功但 `finishSuccess` 第一个事务没在 30s `finishTimeout` 内跑完（钱已花、结果已拿到却没落库），请求会永久停在 `dispatching`。此后每次 `Call` 都返回 `ErrUnknown` 要求核实，但 `VerifyUnacceptedInTx` 第一句就是 `state != StateUnknown → ErrState`——**核实入口不收 `dispatching`**，仓库里也没有任何 `dispatching → unknown` 的迁移。同一缺口还漏并发名额：`platform_llm_limits.active_count` 是纯计数器，没有租约或回收，每次这样崩溃都永久漏掉一个名额，而该行按 `limit_key` **跨账号共享**（内置目录三个部署共用 `deepseek/api`），漏够 `Concurrency` 次之后所有账号的派发都会 `ErrRateLimited` 且不自愈。补的时候两件事要一起做：给 `dispatching` 一个带证据的核实/降级入口，以及 `active_count` 的回收（按 attempt 的 `permit_claimed_at` / `permit_released_at` 与 `dispatched_at` 判定陈旧）。
- 吞吐观察（不影响正确性）：`finishSuccess` / `finishFailure` 会把 `platform_llm_limits` 那一行持有到事务提交，而该行按 `limit_key` 跨账号共享（内置目录三个部署共用 `deepseek/api`），`finishFailure` 持锁期间还要写 3 条零费用证据与相应位置/预算。事务内无网络 I/O，语句都很短；若将来并发上去，可把 `releasePermit` 拆成紧随其后的独立短事务（收尾事务就不必取该行），或把 `finishFailure` 的核算移入第二个事务（`finishSuccess` 已是这个形状）。观测看「限流等待」与「收尾时延」两个维度。


## 孤立派发恢复（2026-09-13）

`creative-worker` 启动立即运行恢复巡检，此后每 15 秒扫描一页账号（每页 100 个、每账号最多 100 个 attempt，单轮 10 秒超时）。账号采用 keyset 游标，包含非 active 账号，错误会记录并在后续轮次重试。恢复不依赖模型目录或供应商凭证。

每次派发从已持久的 `dispatched_at` 起最多允许 15 分钟本地传输（`transportLifetime`），且不超过请求 deadline；HTTP client 的默认总超时与它相同，配置只能进一步缩短。过期许可不能被领取。派发满 16 分钟后，巡检按平台限流→预算→请求→attempt 的锁序，将未收尾的 dispatching/streaming 转为 unknown，并以 `permit_released_at IS NULL` 幂等归还名额。额度 hold 不释放，也不生成零费用证据。`transport_finished_at` 不伪填为观测时间，恢复只记录自己的状态与名额回收时间。

完整结果的首个落库事务失败后，同样通过此路径解除阻塞；进程仍持有的迟到完整结果允许归并到同一 unknown attempt，已被核实或重试替换的旧 attempt 不得覆写当前请求。核实未受理仍必须走受信 `VerifyUnacceptedInTx`，扫到过期不等于供应商未收费。

供应商适配器必须遵守传入 context 的硬截止时间。首次部署此修复须停止旧版执行器后再启动新版，旧代码没有这个传输上限，不能与回收器并行运行。没有新增数据库迁移，仍要求已有 0043；恢复依赖运行中的 `creative-worker`。持久化彻底失败且供应商无查询能力时，丢失的回答无法凭空重建；10 分钟内保留 unknown 等待迟到结果或核实，之后由同一巡检按输入上界估算结清（见上方「unknown 出口」），不再永久占用 hold。

**2026-10-16 传输上限 2 分钟 → 15 分钟**：上限管的是单次模型调用，不是整轮。thinking 模型在难步骤上会先想很久才出第一个可见字节，HTTP client 的总超时又覆盖整个流式响应体，所以流还在正常进行也会被掐断。当晚 Claude 智能体调用有 26 次正好在 120 秒处超时，每次都原样重发，最多连续 6 次（约 12 分钟）。同一份请求有一次在 112.7 秒跑完，输出 4733 token，其中可见内容只有约 500 字节，其余是隐藏的 thinking。用工具参数写长文档的时间更长（中转实测 45–75 token/s）。代价是孤立名额要等 16 分钟才回收，unknown 估算结清的时间点也随之从派发后 10 分钟推到 23 分钟。按本节开头的要求，部署时仍须先停旧执行器：旧回收器按 3 分钟判定孤立，会误收新执行器还在进行的调用。同日智能体单次运行上限从 30 分钟放宽到 6 小时（`RunDurationSeconds`，`limits_version` 升到 `creative-agent-10`），运行费用由预算约束；崩溃恢复看租约，不看这个期限。
