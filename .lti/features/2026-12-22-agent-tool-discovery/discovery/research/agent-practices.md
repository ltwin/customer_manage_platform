# 创作助手的行业实践核对与下一轮取舍

2026-12-23 · 核对版本为 `codex/agent-tool-discovery` 下的 `681412b1` 和本机 [D03 实测记录](../../verification/disclosure-crossover.md)。本文是调研建议，未变更[已批准的设计](../../design.md)、[工具契约](../../contracts.md)或验收结论。

**保留一个画布助手、可组合的工具和按需加载的 Skill。先修视觉依据在对话中的位置，再测工具披露。** 暂不为每个工具维护一张关联表。创作能力的首要证据是助手能根据只有图片里才有的差异做对不同的操作，并在用户改主意后交付还能继续改的工程。

## 一、哪些有工程先例，哪些需要自己证明

| 决策 | 外部证据及边界 | 对本项目的判断 |
| --- | --- | --- |
| 一个助手跨图像、画布和场景 | [OpenAI 实践指南，第 14–16 页](https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf)建议先充分利用单个助手的工具能力。[Anthropic 多助手复盘](https://www.anthropic.com/research/multi-agent-research-system)讨论了可并行研究和需要共享上下文的任务差异 | 继续统一调度。两个助手同时改一份分层文档会增加状态协调成本。独立审片或并行找参考可以单独测 |
| 工具提供能力，Skill 提供可选方法 | [Agent Skills 规范](https://agentskills.io/specification#progressive-disclosure)将元信息、完整指令、资源分阶段加载。[Anthropic 对工作流和 Agent 的比较](https://www.anthropic.com/research/building-effective-agents)区分预设执行路径和动态选择工具 | 保留[当前方法目录与按需读取](../../../../../backend/internal/creativeagent/skill_runtime.go#L330)。依赖用来准备能力，普通修图允许直接动手。无需为每条创作路线编写强制流程 |
| 常用工具直达，长尾工具可发现 | [OpenAI Tool Search](https://developers.openai.com/api/docs/guides/tools-tool-search)和 [Claude Tool Search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)均支持延迟加载。后者也列出更适合直接给出工具的情况 | 保留全量对照和本地发现。没有通用的最佳工具数量，也没有证据要求所有入口每轮动态重排 |
| 回看与连续修改 | [Photoshop 桌面助手](https://helpx.adobe.com/photoshop/desktop/use-ai-assistant/work-with-ai-assistant.html)支持自然语言编辑、查看结果及追问。[非破坏性编辑](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/create-layer-compositions/non-destructive-editing-techniques.html)支持可修改、隐藏、删除的调整层 | 保留批末回看与主动中途检查。需要可编辑交付时，用户可以接手调层、关效果和改蒙版。公开产品体验不能证明 Adobe 内部使用何种上下文算法 |
| 长任务、暂停和人工介入 | [Anthropic 上下文工程](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)介绍按需取回和压缩。[OpenAI 实践指南，第 31 页](https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf)提出对高风险动作和反复失败保留人工接手机制 | 保留[旧读取折叠及原文取回](../../../../../backend/internal/creativeagent/result_window.go#L190)、已写入回执、停止、纠正和恢复。授权范围内普通回看不重复询问。新增付费、超范围外发或不可逆操作按真实风险处理。不能只因多次看图就判定空转 |

## 二、视觉时序优先，先试已有网关

**公开实现。** [Codex 0.180.0 的 view_image](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/tools/handlers/view_image.rs#L237-L253)把图片内容和原调用 ID 组成一份工具结果。这能证明该处理器如何返回图片，无法证明 Codex 的每种客户端、每次压缩和历史重放都保留所有原图。

**本地差异。** [bindMessages](../../../../../backend/internal/creativeagent/context.go#L711-L741)把部分工具图以及主动点名对照的图片暂存，最后作为用户消息追加。[批末合成图](../../../../../backend/internal/creativeagent/batch.go#L478-L514)则有自己的消息位置。因此在同一个后续请求里，旧图可能排在新图和写操作之后。主动点名的对照可以放在当下，原读取首次返回的图应保留原调用身份。

[D03](../../verification/disclosure-crossover.md)里，四轮误述来自全量一轮和按需三轮。[第 3 次画布建议](../../verification/disclosure-crossover/note-3.jsonl)甚至只有一张原图，写入前已连续附带，节点内已有图像独有的特征。单纯将新旧两图对调不能解释全部案例。请求记录能证明客户端何时发出哪些像素，无法证明中转服务内部如何处理，或模型如何使用这些内容。

| 渠道 | 一手协议 | 主线能力与适配建议 |
| --- | --- | --- |
| OpenAI Responses | [函数结果允许返回图片](https://developers.openai.com/api/docs/guides/function-calling) | [已有图文内容和 call_id 编码](../../../../../backend/internal/platform/llmgateway/provider_responses.go#L245-L258)。优先试当前 Krill 路由，不能从协议名推定转发服务完全兼容 |
| Claude Messages | [工具返回可以有图片，且有消息相邻和排序规则](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) | [已有图文 tool_result 编码](../../../../../backend/internal/platform/llmgateway/provider_anthropic.go#L346-L379)。同一批的工具结果不能被独立图片消息截断 |
| Gemini | [多模态函数返回](https://ai.google.dev/gemini-api/docs/function-calling#multimodal)和 [FunctionResponse 数据结构](https://ai.google.dev/api/caching#FunctionResponse) | [已有 parts 和引用编码](../../../../../backend/internal/platform/llmgateway/provider_gemini.go#L419-L466)，[已有并行返回用例](../../../../../backend/internal/platform/llmgateway/provider_gemini_test.go#L286-L301)。按模型与实际路由验证 |
| Chat Completions 兼容入口 | [OpenAI Chat Completions 工具消息只接受文本内容](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) | [现有通用编码器](../../../../../backend/internal/platform/llmgateway/provider_openai.go#L192-L235)可以组装图片，不能代表上游支持图片工具结果。只支持用户图片时，在完整工具批次后、下一条助手消息前附带，标明来源 |

**建议验证三个约束。**

1. 同步读图在原工具结果内或所在批次后交付。异步完成、后来才补齐、主动取回和新的前后对照，按实际发生位置交付，标回原版本。禁止把迟到的图补进此前实际缺图的请求。重放保留原始顺序。
2. 区分读取事实、请求携图、模型的自述。优先复用已有调用、版号、网格和成功步骤。在普通完成说明里报告修改及尚未核对的部分，不要求模型追述自己的感知过程。用户问操作时间时依据记录回答。
3. 先做容量边界测试。[omitBoundView](../../../../../backend/internal/creativeagent/image_budget.go#L336-L355)对“文字和图”两块消息会替换文字。若直接把原工具正文和图片作为两块放进去，退图时可能连原始回执也被替换。这是拟改法的回归风险，尚未在现有通路证实。保留业务 JSON、工具 ID、写入凭据与独立的图片说明，撤图时只调整图片及状态，补测多图和压缩恢复。

## 三、工具选择与工具排列需要分开

[Codex 的工程复盘](https://openai.com/index/unrolling-the-codex-agent-loop/)提到曾因 MCP 工具枚举顺序变化损失缓存。[OpenAI 缓存指南](https://developers.openai.com/api/docs/guides/prompt-caching)建议稳定工具顺序、定义和历史。[OpenAI 原生工具搜索](https://developers.openai.com/api/docs/guides/tools-tool-search)和 [Claude 的延迟工具引用](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching)都能把发现结果放到会话后续位置。我们的 [search_tools](../../contracts.md)是普通本地工具，后续请求在顶层重新声明工具。仅把新工具放到顶层列表末尾，仍可能改变历史之前的输入。原生方案的缓存收益不能直接套用。

按运行重新统计了 [8 份网络记录](../../verification/disclosure-crossover.md)。每轮只比较 `outbound.tools` 的名称集合和排列，未用字节数推测命中。

| 运行 | 每轮不同的工具集合数 | 每轮不同的排列数 | 观察 |
| --- | ---: | ---: | --- |
| 全量四轮 | 1 | 1 | 请求间顺序固定 |
| 按需提亮两轮 | 1 | 2 | 10 项不变，读写工具交换位置 |
| 按需画布建议两轮 | 2 | 5 | 10 项变成 11 项。共 6 次请求，5 种排列 |

[候选生成](../../../../../backend/internal/creativeagent/tool_selection.go#L101-L126)将近期调用放在入口工具前，[组装阶段](../../../../../backend/internal/creativeagent/waiting.go#L470-L505)还会按容量重选。这能解释排列变动，但不足以归因费用。[按需提亮第 2 轮](../../verification/disclosure-crossover/adjust-2.jsonl)在后 3 步的命中数均为 9,289，期间已有换序。画布建议两次按需多出一次搜索，全量末轮还少了一次写后回读。不能把 3.95 秒的平均差全归给搜索或缓存。

**先对比三种策略，不做通用关联图。**

1. 保留当前能力集合，先把选取优先级和实际发出顺序分开。保留明确点名、Skill 和既有可见性约束。相同集合尽量保持同序，不随每次调用来回交换。
2. 同一稳定顺序下，比较画布读写同屏常驻与仅在成功读画布后展示写入。前者多带约 2,830 字节定义，后者会改变一次集合。用纯图像、只读画布、读后写、跨场景四类任务统计是否划算。展示定义不新增授权，也不要求执行写入。
3. 当具体渠道已证明支持原生延迟加载，再与本地发现对照。在此之前，保留全量和本地发现路径。不要额外增加意图分类模型、按工具对配置的工作流或另一套长期状态。

## 四、如何证明创作能力得到了保护

[Anthropic 的评测指南](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)区分过程记录和最终环境状态。[PSBench 评分说明](https://github.com/zyn1216/PSBench#evaluation)明确列出只看成图的盲区。详见[创作评测附录](creative-evals.md)，含独立论文、适用范围与反例。

- **先确定模型能否看对。** 相同委托下随机交换左右明暗，另用两个仅纹样不同的道具。只变图片位置或工具策略中的一个因素。固定素材、版本、工具结果、视觉精度和用户决定。分开记录首笔落点、视觉事实、最终误差和过程自述。
- **再核对是否能改稿。** 用户手修后要求弱化辉光，撤回暖色，保留眼睛。检查调整能否独立开关、手修是否保留、是否重复写入。开放审美交给创作者盲评。用户明确要直接栅格修改时按该委托验收。
- **最后比较等待和消耗。** 按顺序交叉复测，多次重复，区分首请求缓存、后续缓存和中转耗时。报告未完成样本、额外确认、人工修复和反复回看。单列出现相同输入却调整了工具顺序的请求。相同质量下再比较总耗时和实际账单。
- **本次边界。** 对照公开资料、工作树源码和历史合成试件日志，没有新发模型请求、上传用户作品、修改运行时代码或验证新方案。公开资料不能替我们验证 Krill 的具体中转行为。
