# 分层绘画长任务复盘与 Codex 实现核对

2026-12-23 · `codex/agent-tool-discovery` 工作树，基于 `9dc3eb72` 与本地 P1-C。本文是调研建议，供修订[设计](../../design.md)和[技术契约](../../contracts.md)时决策。产品代码、已批准规格和验收结论保持原状。

**建议继续统一助手、工具和按需 Skill。需要调整的核心是每次请求怎样延续上一次创作。** 普通步骤尽量只追加新事实。需要收缩时，先保证已有操作有据可查，在明确的边界开始一段更短的上下文。对于创作者，它仍是一次连续的委托。

[Codex 的 Skill 文档](https://learn.chatgpt.com/docs/build-skills)说明了先列目录、选用后再读正文的方式。[Anthropic 的架构建议](https://www.anthropic.com/research/building-effective-agents)支持从能完成任务的简单方案开始。对于同一张作品中连续改动的头发、蒙版和手修层，我建议保持一个主要执行者。画什么、怎么画、是否重看、是否改用蒙版交给创作者和助手。平台核实目标、版本、真实结果、允许发送的内容和可恢复性。没有证据需要引入多个助手、额外意图分类模型或固定的绘画流程。

## 1. 这次在哪一步失去了创作能力

只读核对开发服务所用数据库中同一份 3840 × 2160 分层文档的一次失败运行。模型请求快照指向 Krill 的 `gpt-6.3-astra`，55 次成功模型调用各有一次尝试，55 次工具执行中 9 次失败。耗时约 31 分半，共 10 次图像修订写入，最后写至第 11 版。此处是操作回执，未评定画面质量。前期 [D03 对照](../../verification/disclosure-crossover.md)和 [P1-C 实验](../../verification/p1-c.md)用另一模型和短任务证明了可行性，不能覆盖这次失败。

| 步骤 | 服务商输入 token | 本地保守估算值 | 其中推理字段字节 | 提供给模型的工具数 |
| --- | ---: | ---: | ---: | ---: |
| 91 | 65,663 | 446,215 | 252,259 | 15 |
| 103 | 48,916 | 499,898 | 356,743 | 15 |
| 105 | 47,606 | 507,085 | 372,441 | 9 |
| 107 | 43,693 | 506,877 | 390,675 | 8 |
| 109 | 37,640 | 509,657 | 407,161 | 5 |

**可复算的部分。** [配置输入窗口](../../../../../backend/internal/platform/llmgateway/catalog_default.go#L8-L20)为 128,000 token。[本地上限](../../../../../backend/internal/creativeagent/context_window.go#L50-L66)为 min(1,048,576，128,000 × 4) = 512,000。第 109 步记账文本 497,369 字节，含 407,161 字节的封装推理字段。[保守预估](../../../../../backend/internal/platform/llmgateway/eino_model.go#L329-L365)另加渠道 4,096 和两张图各 4,096，合计 509,657，仅余 2,343。该步返回的新增推理字段已有 16,678 字节。第 110 步 `recall_views` 成功登记，此后没有第 111 步模型请求。全程输入峰值 67,278 token。本轮没有语义压缩记录。

**判断边界。** [容量检查](../../../../../backend/internal/creativeagent/image_budget.go#L289-L346)会先尝试回收旧结果与附图，仍超量时返回 `ErrLimit`。[多种限制共用同一错误码](../../../../../backend/internal/creativeagent/execute.go#L1378-L1436)。最符合证据的是本地组装超限。没有第 111 步的最终请求、精确超额或唯一失败分支记录，不能把上一步的余量当成下次实发大小。也没有证据显示本次因真实账户额度不足、模型窗口耗尽或服务商拒收而停下。

第 105 步已不再列出 `paint_image`，107 步不再列出 `edit_image_doc`，109 步只显示搜索工具、搜索与加载方法、读取结果和回看。第 108 步组合搜索报错进一步阻碍恢复。[执行绑定和披露是分离的](../../../../../backend/internal/creativeagent/tool_selection.go#L158-L221)，[已知名称仍可执行的契约](../../contracts.md#L99-L104)仍在。**能确认的是模型看不到定义，不能由此断言执行权限被撤销，或断言它必然陷入循环。**

### 重新比对相邻请求

逐一对比 `creative_agent_steps` 内的 55 份成功模型输入。对每对相邻请求，比较 `Tools`，在先前 `Messages` 长度内按位置比对 JSON，再对同一位置、同一 `ToolCallID` 的回执细分首块正文和图片描述。后一个请求的消息数量都不少于前一个。范围为本地送出前的记录，不含供应商还原后的输入。仅保留汇总，不在仓库记录作品、用户文字、请求标识或推理内容。

| 在 54 次相邻切换中 | 次数 | 解释 |
| --- | ---: | --- |
| 工具定义列表有变化 | 10 | 同一顺序规则仍可能得到不同的工具集合 |
| 旧消息部分至少一处变化 | 37 | 含应用动态生成的附图提示，不能解读成 37 次修改用户原话 |
| 同位置的旧工具结果变化 | 15 | 与工具列表变化有重叠，二者并集 23 次 |
| 同一旧工具结果里移除附图 | 11 | 其中首次发生在第 39 步。图片可能另有位置，旧位置已变 |
| 旧工具首块正文变化 | 6 | 其中 4 次出现新缩短标记，共 18 条，发生于 99、101、103、107 步 |
| 原有未附图提示所在位置发生改变 | 35 | 该提示在[请求组装时另行生成](../../../../../backend/internal/creativeagent/observations.go#L310-L345)，与其他行重叠 |

4 次回看中有 2 次请求的首个引用在上个输入里已标记为附带，包括第 110 步。[回看工具](../../../../../backend/internal/creativeagent/observations.go#L432-L469)成功只表示下一步申请同看。重复核对可以合理，尤其是改稿和比较细节。不能由此判定助手忘记画面，更不能按次数拦截。

这些差异证明本地会改写已送内容。它们**不等同于**服务商检测出的前缀不一致次数。第 107、109 步缓存输入均为零，缓存状态也不能证明推理是否可用。当前 [Responses 结果类型](../../../../../backend/internal/platform/llmgateway/provider_responses.go#L117-L130)未接收 `input_transformations`，缺少直接证据。

## 2. Codex 里值得借鉴的设计

以下源码固定到 [Codex rust-v0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0)，并对照调研时主分支的[用量计算](https://github.com/openai/codex/blob/main/codex-rs/core/src/context_manager/history.rs)和[循环](https://github.com/openai/codex/blob/main/codex-rs/core/src/session/turn.rs)。公开版本、桌面产品、OpenAI 直连协议和本项目中转渠道各自有边界。

| 问题 | 可以核实的先例 | 对本项目的取舍 |
| --- | --- | --- |
| 当前已经用了多少 | [历史计量](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/context_manager/history.rs#L1358-L1417)以最近一次服务端 total_tokens 为基准，补入还未计量的增量。按上次报告是否已含推理，对较早推理做差异处理。[单测](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/context_manager/history_tests.rs#L1206-L1232)区分已含、未含和旧记录。[估算器](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/context_manager/history.rs#L1535-L1578)分别处理封装推理和图片 | 借鉴计量边界和分项估算。不同渠道要单独校准。不要把密文全算作正文，也不要把推理一律记零。不要照搬估算常数 |
| 何时压缩 | [窗口状态](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/context_window.rs#L87-L121)区分完整窗口和压缩触发范围。[执行循环](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/turn.rs#L814-L925)在仍需跟进时可以在同一轮内压缩再继续 | 在下一次请求前预估新增量，含待返回工具结果和必需图片。留出整理请求本身所需的余量。正常短任务不额外调用模型 |
| 如何续接 | [能力分支](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/turn.rs#L1884-L1969)包含远端 V2、无此能力时的本地编排，以及受开关控制的其他模式。[本地路径](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/compact.rs#L305-L427)也可发模型请求，[替换后重新计量](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/compact.rs#L477-L495) | 原生压缩须按实际部署验证。自建摘要同样可能计费。保留一次明确交接及重新计量，暂缓[推测性的后台压缩](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/async_compaction.rs#L42-L84) |
| 上下文变化如何影响推理 | [OpenAI 官方说明](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged)和[部署检查](https://developers.openai.com/api/docs/guides/deployment-checklist)说明，改写旧工具输出或更换旧图可能导致后续推理项被移除。[推理指南](https://developers.openai.com/api/docs/guides/reasoning#reasoning-item-removal-across-requests)列出原因 | 历史可取回只解决资料留存。稳定的请求顺序关系到本轮能否沿用先前推理。普通续接尽量只追加，必要的授权撤回和删除始终优先 |
| 图与工具结果怎样对应 | [view_image](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/tools/handlers/view_image.rs#L248-L274)用原调用关联图片，[历史规范化](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/context_manager/history.rs#L1419-L1424)维护调用与结果的对应。[压缩测试](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/compact_remote_v2.rs#L1566-L1618)也覆盖图片超过保留预算的行为 | 保留 P1-C 的调用归属与迟到画面顺序。跨窗口精确比较另行核验像素、版本和网格。不能假定压缩项可以替代原图 |
| 如何按需提供工具 | [Codex 检索](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/tools/handlers/tool_search.rs#L362-L399)返回可加载的工具定义。[Codex 也记录工具集合变化](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/turn.rs#L3244-L3251)。[Responses 工具搜索](https://developers.openai.com/api/docs/guides/tools-tool-search)支持在末尾加入所需工具并保留加载历史 | 保留手边的常用能力。长尾按需加入，已用工具尽量在当前窗口内延续。没有证据支持跨所有任务永久固定一张工具表 |
| 如何看待不同厂商的裁剪建议 | [Anthropic 的上下文工程经验](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)建议压缩时优先保留关键内容，旧工具细节可以清理。[OpenAI 的前缀约束](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged)明确指出修改位置的影响 | 统一保留目标，具体实现遵循当前协议。首发控制粒度、换窗口时整理，避免每轮原地重写历史 |

### 本地还有三处容易忽略的差异

1. **工具顺序稳定只解决了一部分。** [本地优先级](../../../../../backend/internal/creativeagent/tool_selection.go#L36-L132)随最近动作和搜索变化，[预算不足](../../../../../backend/internal/creativeagent/tool_selection.go#L256-L299)时保留控制工具。[运行中整理](../../../../../backend/internal/creativeagent/waiting.go#L478-L529)还会折叠旧读取。建议保留本地检索与作用域检查，对支持的 Responses 部署测试 `tool_search_output` 或 `additional_tools`。普通函数调用渠道先测稳定的常用集合加已发现工具，允许必要的集合变化并单独记录。已加载不等于仍有权执行。
2. **重放保真度还须独立检查。** [网关解析](../../../../../backend/internal/platform/llmgateway/provider_responses.go#L349-L383)把推理、正文、工具分组，[重新组装](../../../../../backend/internal/platform/llmgateway/provider_responses.go#L217-L260)按类输出。[运行时](../../../../../backend/internal/creativeagent/runtime.go#L293-L305)使用内部步骤 ID 配对调用。内部去重标识应保留。对渠道回放另测原始调用 ID、顺序、多个交错输出、图片引用和内容。此处是风险点，尚无证据认定内部 ID 一定导致服务商丢弃推理。恢复时仍检查部署与权限，不跨组织搬运封装记录。
3. **费用保护也会影响可用性。** [首笔预留](../../../../../backend/internal/creativeagent/runs.go#L718-L745)、[后续预留](../../../../../backend/internal/platform/llmgateway/stages.go#L179-L197)、[派发复核](../../../../../backend/internal/platform/llmgateway/dispatch.go#L161-L169)与[助手预检](../../../../../backend/internal/creativeagent/execute.go#L819-L825)有关联。只放松助手检查会把拒绝推到网关。保留原有费用保护直到新计量可证明安全。若费用或传输预检更早触顶，也应提前尝试合规整理或可恢复停止，并显示真实原因。

## 3. 对上一轮 P1-D 建议逐项修订

**例子。** 助手在第 90 步刚圈出一缕头发，第 92 步想处理它。应当能立即查明它选了什么、目标图层是否已有蒙版、接下来可以怎样处理。创作者中途说“保留这一缕，只改另一边”时，新决定立即生效。摘要不能推断创作意图，旧任务也不会自动多擦一次。

| 上一轮建议 | 调研后的建议 | 首项验证 |
| --- | --- | --- |
| 分开容量和费用 | 保留。分别计算模型输入与输出余量、实际编码传输体积、费用上界。临界点先识别哪一项受限。保留请求条数、单次工具输出和检查点各自的硬约束 | 同一份 55 轮长度分布，单独增加密文封装、图片、工具或费用，确认只触发对应保护 |
| 运行中自动压缩 | 保留，先解决普通续接会改旧历史的问题。使用当前请求的有效统计边界，不把同一笔输出、缓存输入或推理重复计数。失去可比基准、切换部署、缺用量或刚换窗口时重新估算 | 服务商含推理、未含、未知三种情况，加入缺用量、切换模型和并行调用 |
| 保留创作能力 | 提升为先决条件。可发现、实际提供定义、当前能执行分开记录。在移除刚使用的读写工具或显式同看画面之前先判断是否换窗口。不要求所有工具永久常驻 | 在第 105–110 步附近验证仍能落笔、改蒙版、读取结果和对照原图 |
| 压缩后恢复 | 保留，限定在已知写入结果的安全边界。先查清未决调用，保全同一批调用与结果的对应。复用原有步骤与检查点，不重做已付费请求。一次整理没有腾出足够空间时停止同状态循环，提供可继续的交接 | 压缩期间用户插话、撤回、手修、工具结果迟到、进程中断，逐一验证不重复写入 |
| 容量与权限报错 | 保留。明确是哪项限制、已完成到哪一版、系统能否接着做。只有真实缺授权才补问。已有作用域内正常回看不新增授权 | 限制分别触发，区分服务商拒收、本地大包、工具输出、费用及用户撤权 |
| 分离画笔和选区操作 | 修订。`erase` 必须给笔迹。隐藏选区内容优先使用已有蒙版能力，已有蒙版时保留原遮罩。明确要求清除像素且现有路径不够时再补专门动作。取消选择已有 `select(shape=none)`，不建议用含义冲突的 `clear_selection`。无选区时不得意外扩大到整层 | 套索后擦一笔、套索后隐藏、取消选择、已有蒙版和空选区按不同目标验收 |
| 统一透明度 | 修订。[字段说明](../../../../../backend/internal/creativeagent/image_edit_schema.go#L86-L90)已有画笔整数 0–100、填充 0–1 的约定。先消除[总体说明](../../../../../backend/internal/creativeagent/image_document_tools.go#L95-L96)的歧义，保留旧单位。禁止把合法的 1 静默改成 100 | 对比 1%、50%、100% 橡皮和半透明填充的实际像素 |
| 放宽兼容参数 | 仅接受含义唯一的组合。`names` 加 `domain` 是只读查询，可测试按名称精确找并校验领域。若保持现契约就明确提示删哪个字段。写入不猜路径、目标、坐标和选区。`op` 漏填时指向该项 | 精确检索、相符与冲突领域、错误 ID 类型、漏填 op、误传 brush，区分错误原因和可修复动作 |
| 区分选区 | 保留。区分创作者随消息附带的快照、助手本轮套索和图层蒙版。沿用[现有 I5 语义](../../../../../backend/internal/creativeagent/image_context.go#L53-L59)，有选区不代表持续限改。工具回执应说明选区来源、是否为空及怎样继续 | 创作者只作参考、明确限改和助手自建套索三种情形，分别验证圈内外编辑 |
| 字段级反馈 | 与上下文修复并列优先。见[工具调研附录](long-task-tool-contracts.md)。区分未执行、整批未写入、部分成功与结果待核实。给出实际受限项、路径、可用范围、改法。避免笼统建议重新读图或申请权限 | 复现全部九次失败的类型。两次 `paint_limit` 只能复现候选限制，原始回执未指明哪项先触发 |

### 最小落地顺序

**第一步，验证普通续接。** 保留既有回执和授权边界，按相邻请求记录首个差异的位置、类别与原因、模型实测用量、预估偏差、工具集合和视图是否送达。只记诊断计数与引用，供应商返回 `input_transformations` 时按原因统计，未提供时标为未知。用程序生成的样本复现本次长度和失败分布。同步修复字段提示，先阻断无效重试。

**第二步，稳定当前窗口。** 工具首发前进行分页和有目的的缩略，保留可用的原文或原图取回路径以及明确请求的精度。已经发出的工具正文、附图和说明尽量保持原位。位置、版本变化以新增结果说明。避免每步把相同的历史省略清单重建到末尾。不能借此把所有历史图片永久累加到每个请求，达到传输上限前先做窗口交接。P1-C 的批末回看和中途主动查看继续保留。

**第三步，建立同一运行内的交接。** 在工具结果已确认、下一次生成尚未派发时整理。沿用现有模型步骤、图层版本和有效引用。保留原委托及最新修正、已完成及未决操作、待办、可执行工具和必要视觉资料。恢复后复核文档版本与关键画面，用户撤销或最新手修优先。直接复用可编辑文档作为事实来源。

- [OpenAI 官方压缩](https://developers.openai.com/api/docs/guides/compaction)提供自动和独立调用两种方式。独立调用返回的是下一窗口的完整输入，按返回顺序使用。自动压缩要保留相应的压缩项和必要的配置更新。中转必须先验证能接收、返回、持久化和恢复这些类型。当前适配器仅解析推理、消息和函数调用，不能只打开一个请求参数。
- 不支持原生压缩时，先使用已有事实与可恢复引用。需要模型摘要时按已有费用边界处理。自建交接明确开始新窗口，不要把新摘要塞到旧推理前再假设旧推理仍可沿用。上下文变化涉及撤权时优先移除失效内容，必要时重新建立窗口。
- 当必要画面不可同发，说明哪张缺失，保留仍可执行的部分。不要自动替换参考、购买新服务、让用户重传手边已有的素材或盲目重试不明结果。

**第四步，做创作对照。** 先用匿名长度分布和合成素材测 55 轮轨迹及更长边界，并强制至少发生一次窗口交接。再对同一渠道、模型、推理力度和任务做单因素对照。全量与按需各留基线，区别工具定义缺失、上下文整理与具体参数错误。单独验证首次交片、人工接手、二次改稿，按 [Agent 评测建议](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)检查真实环境结果。

- 必须能完成分层绘画、复核画面、保留指定手修，支持中途变更意图。对比图只改变像素线索，提示中不透露正确方位。检查最终图层、蒙版、选区边界、像素及重复写入。开放审美由创作者盲评。
- 同时记录同类错误在下一次调用中的纠正率、目标未变化时的重复读取、每轮模型与本地等待、缓存、实发图片、压缩次数和额外费用。55 或 100 步用于压力测试，正常创作不强制步数，也不按回看次数判失败。
- 目前只做源码、官方资料与既有记录核对。没有上线、重放模型请求、上传作品或新付费调用。Krill 的原生压缩、工具追加、移除诊断及真实长任务质量均待验证。
