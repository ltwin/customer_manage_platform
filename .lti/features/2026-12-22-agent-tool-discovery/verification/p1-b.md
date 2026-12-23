# P1-B 长任务与上下文计量 · 本机验证

2026-12-22，在 `codex/agent-tool-discovery` 的 P1-A 提交 `3c3a8e5a` 上验证。对应[验收单 D01–D04](acceptance.md)。沿用[观察与取回契约](../contracts.md)，保留原始工具正文、用户决定和观察位置。本轮没有引入新的对话摘要模型、跨运行读取权限、数据库迁移或额外确认。

## D01 · 能继续改稿，也能取回依据

在隔离 PostgreSQL 中，通过真实执行器、回执、检查点、网关与脚本供应商运行。将测试输入上限收紧到 168 KiB。测试为内置资产查找注入约 40 KiB 的结构化只读结果，共 30 份，约 1,200 KiB。原来已有大结果入口会先返回取回编号，因此选择本来完整内联的查找路径施压。未读取个人素材。

| 场景 | 改动前 | 本次验证 |
| --- | --- | --- |
| 同一运行连续查找 | 完整收到 3 份后，第 4 份未送达，报 `creative_context_limit` | `TestPressureLongRun` 完整送达 30 份新结果。第 4 次请求中插入“保留眼部手修，下一步只加辉光”，以后每次都只带一份。按第一份结果的原编号读两页、后期重读首页。先前的分页结果也能缩短。共 34 次脚本请求，30 份原正文都保留 |
| 同一会话 30 次独立运行 | 60 次请求完成，但最后请求只剩 22 条消息，第 12 轮的决定消失 | `TestPressureAcrossRuns` 保留第 1 轮委托和第 12 轮“眼睛不再调色，等我决定下一步”，每次新读取均完整交付。这里关闭自动生成摘要，单独验证历史投影。摘要可用、过大和失效分别由原压缩用例覆盖 |
| 混合读图、查找、恢复 | 旧实验的丢图问题见[复盘](../discovery/research/visual-continuity.md) | `TestPressureObservationAfterRecovery` 先读两次同一画面，按名称发现素材查找，再读 6 份大结果。点名第一张实发网格，在同看回执后中断并重新构造执行器。恢复时同一张图只带一份，原网格与图层锁详情可查，随后一次改名到第 3 版。12 个实际模型输入，2 条已交付图像读取，1 次同看 |

- **当前运行**按原调用和成功模型输入核对正文，再检查工具成功、原步骤和结果仍在保留期。只处理可以取回的旧读取，优先让当前文档的最新详情留在请求里。保留原调用和结果配对，缩短的结果给出来源、步骤、状态及 `item_id`。补读页指回原文与原偏移。工具执行失败、效果未定、写入、方法正文、用户补充均不按普通旧读取处理。
- **图像**保留预览来源、区域、修订、事件、缺页标记与用户决定。`TestPressureMarkerPreservesMeaning` 验证缩短后仍可核对撤回人和原位置。原分页进度使用独立说明，不再提供会被误当成新完整读取的 `next_event`。精确画面从 `recall_views` 另行取回，文字补页不会代替像素或产生写权限。
- **跨次对话**只在历史投影受压时核对早期成对回执。保留调用、历史序号与重读方式。旧运行的 `item_id` 不授予本轮读取权。用 `read_history` 看摘录，需要当前内容时重新读取原来源。超长的历史文字引用退回来源标识，创作者的同组要求仍能保留。
- 仍有模型窗口、网关、消息数和保留期等硬限制。若必要输入本身超限，会建议缩小读取范围、分次提供参考或换更大窗口，保留已完成的编辑。没有自动重发、代画或无限扩窗。

## D02 · 从入口到最终请求

1. 依据发送时冻结的图像、场景引用和编辑上下文，以及工程素材版本、当前模型、同意范围和 Skill 选择工具。摘要成功或回退后重新按冻结入口预算。当前方法正文单列，工具定义单列。估计时还不知道引用展开后的实际大小，以真正绑定后的请求为准。
2. 网关预留按模型和附件计算，模型输入窗口单独按文本比率及图片估值计算。两种限制分别检查，不把预留量当作实际消耗。图片标签、批末未核对说明、重复回看纠偏和工具提示均进入最终请求计量。若新增说明挤占空间，先尝试取回式缩短已送达的旧结果，再为放不下的观察标明原因。未删掉来源或静默改用另一幅图。
3. `verifyMeasures` 逐步比对网关所见、数据库中每步的文本字节、工具定义字节及顺序、实际图片数。核对图像入口首步的固定部分与预估相符。沿用方法切换和 96 KiB 受压摆姿用例。`TestPressureSharedImageCharge` 对同图异位按精确容量、少 1 字节、恢复容量三次绑定，检查先附一张、明确让位、再附一张。
4. 首次组合回归发现保护最近一轮时连该轮 270,000 字节的文字引用也强行保留，导致后续小请求仍失败。已分开处理历史引用和本次输入。`TestAnExpandedReferenceIsMeasuredAgainstTheInputCeiling` 验证 256 KiB 上限下原大请求零外发，随后的小请求正常送达。

## D03 · 同任务交叉对照

`TestPressureControlledDrawing` 只在测试服务上切换工具展示。四次分别建立独立文档、会话与测试账号，保留相同模型能力、提示、观察、可执行注册表和步骤。每次都先看底图与目标图层，再同批提交三次绘制，最后核对第 5 版。缺少声明、底图、图层或终版画面时测试失败。

| 顺序 | 每次工具数 | 每次定义字节 | 三次请求累计文本字节，含工具 | 首次绘制回执 | 全程 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 全量 1 | 26 | 80,922 | 291,935 | 477 ms | 897 ms |
| 按需 1 | 15 | 34,578 | 152,903 | 442 ms | 851 ms |
| 按需 2 | 15 | 34,578 | 152,903 | 516 ms | 932 ms |
| 全量 2 | 26 | 80,922 | 291,935 | 471 ms | 899 ms |

每组均为 3 次脚本请求，附图数量依次为 0、1、2。文档由第 2 版到第 5 版，共 3 次生效写入，0 次工具错误、重复主动回看、额外确认、取消和未动笔。脚本没有追加修复步骤。每次新建运行，首步和同一运行后续两步分开计量。页面绘制用受控清单回执，未模拟真实模型缓存命中。表中记录的是一次定向复跑的本机时间，不推断真实节时比例、费用、首笔准确性、漏画或手修率。

另以仓库的 512 × 512 程序绘制图，在关闭实调的条件下运行 `TestLiveImageCollaboration` 的 A8、A11 和 `TestSyntheticImagePage`。验证局部调整层复用选区、撤销后局部合并保住手修，以及本机 Chrome 沙箱完成双层绘画并续作。该浏览器用例与上表独立。没有用脚本填写真实模型的自主选择和美术质量结论。

### 2026-12-22 Krill 首次实际对照未通过

2026-12-22 单独获准的调用已用完。只向 Krill 的 `gpt-6.2-sol` 发送程序绘制的 512 × 512 测试图、合成的测试文档上下文和工具说明。任务是先查看图层与预览，在已签发限定选区的背景上方新增一个可编辑的亮度对比度调整层，保留羽化及原图。两组均无图像生成、外部检索、真实账号库或个人素材。这里采用已有的服务端选区试件，没有加载页面端像素工具，所以实际工具定义大小与上面的绘画试件不同。

| 顺序 | 网络请求 | 第 1 / 2 / 3 次输入 token | 累计输入 | 其中缓存 | 累计输出 | 到本地停止 | 结果 |
| --- | ---: | --- | ---: | ---: | ---: | ---: | --- |
| 全量 | 3 | 19,182 / 19,266 / 20,432 | 58,880 | 38,442 | 220 | 15.11 秒 | 未写入 |
| 按需 | 3 | 9,158 / 9,242 / 10,422 | 28,822 | 18,394 | 224 | 11.74 秒 | 未写入 |

两组首请求缓存均为零。两组各 3 次请求均由服务商成功返回。模型依次选择 `search_skills`、`read_image_doc` 和 `edit_image_doc`。第 3 个请求已带一张测试图，图像工具在执行编辑时返回 `creative_tool_refused`。两次均未生成调整层，原图层数据未改变。零次成功落笔，零次人工确认，无重复回看，无成功作品可比较返工率。不能由用量或耗时推出同质量下更优。

每组尝试继续处理拒绝时，独立的 HTTP 计数器在本机挡住第 4 次请求。网关将这次本地拦截记作传输未知并进入核对状态，实际没有第 4 次网络外发。两组共 6 次，关闭渠道重试、跳转和替代供应商。上述时长包括本地拦截，不含建库。实际账单金额未取得。

**诊断限制**。首次实调只记录了工具名、状态、一级错误码和计量，临时库退出后没有保留被拒的参数和细分原因。这一轮无法判定是哪项参数或业务校验触发拒绝。两条路径均已送达预览，均未达到长任务压缩阈值。没有证据将失败归因于删图、权限、供应商超时或工具按需展示。本次原始结果无法补录。后续诊断改用独立的合成样例记录，见[局部调整排查](local-adjustment.md)。

**实调后的改动**。基础说明与方法目录曾同时引导“直接使用工具”和“目录没有时先查方法”。已将常规工具直达和按需寻找方法写清。仅在已经签发持续限改且目标是图像面时，提供目标层、修订读取和顶层调整层的参数说明。平台仍自动复用原蒙版，未扩大任何写权限。普通选区标记、被动参考与单次局部调整不继承这个限制。

`TestPressureLimitedAdjustment` 用相同的程序图和限定选区，分别走直接读图及先查方法再读图，用已交付的修订与测试参数提交。两条路径均完成，核对原始图层完全相同、调整层蒙版与原选区清单相同。这是已知有效参数下的本地验证，不能还原首次实调的未知错误。原失败数据保留。

### 2026-12-23 按需工具的局部调整复验通过

[分步记录](local-adjustment.md)保存旧版说明复跑、字段提示修正和批末预览接通三轮的原始调用与回执，共 3 + 5 + 4 次真实请求。历史拒绝没有在真实调用中复现。两种不同输入在离线环境能产生相同的历史文本增量，已为两者分别增加可纠正的字段提示。另确认批末预览与实时检查错误耦合，修正后无需开启局部检查工具即可读取允许查看的对应版本。

最终一次从第 4 版原图新增一个可编辑调整层，亮度 +8、对比度 0，复用原选区蒙版并保留羽化。服务商收到原图和 Chrome 生成的第 5 版合成图。模型核对层结构并回复，未重复写入。保护区零差异。回复中关于原图首次送达时间的一句描述有误，已补充附件顺序说明并离线验证。此例没有配套的同条件全量工具交叉复测，不能据此评定成本优劣。

### 2026-12-23 同条件真实模型交叉对照

[分轮记录、图像和原始工具回执](disclosure-crossover.md)覆盖两组各四轮，Krill 共 37 次请求。两种策略都保住原图并完成一次局部调整，四份合成 PNG 逐字节相同。写修图建议时，按需两轮都自主发现了画布编辑工具，平均比全量晚约 2.16 秒写入，完成晚约 3.95 秒。未缓存输入也更多。全量一轮、按需三轮误述了原图首次送达时间。交付结果和过程说明分开验收，未据此放行所有创作场景。

## D04 · 自动暂停保持关闭

`TestPressurePauseDrill` 只在测试文件中演练等待候选条件。持有真实运行锁，模拟文字可补充、场景引用只能排队、检查点缺失、停止、剩余 10 秒、补充用完、第 12 次插队与执行代次过期。文字补充路径通过已有等待和继续机制，画布读取只有一次。第 12 次纠正走正式的继续处理，下一请求只出现一次。未开放等待的组不会占住等待状态。`TestPressureNoPauseDuringPaint` 另验在途绘画。

演练使用已知可用的同步检查点，测试主动提供“能否用文字补充”的判断。线上无法仅凭重复调用可靠得知此条件，少量正反例也不能证明任意任务零误拦。生产路径仍先纠偏、送达插队或如实交还未完成事项。没有增加自动暂停开关、用户确认卡或新的补充要求。

## 代码范围与复跑

- `result_window.go` 单独承载交付依据和取回定位。`inputs.go` 在舍弃整轮前尝试回收旧读取，`runs.go` 传入发送时的入口。`execute.go` 为历史引用保留定位符。`service.go` 仅增加测试专用全量对照字段。其余组装和计量沿用原有挂载位置。
- `context_pressure_test.go`、`context_evaluation_test.go` 分别验证长任务与受控对照。新增的 `context_disclosure_live_test.go` 仅在明确选择试验模式后调用真实模型，常规测试只执行本地用例。`image_context.go`、`instructions/base.md`、`skill_runtime.go` 补充实际对照暴露的工具指导问题。`compaction_regression_test.go` 的两个普通画布调用显式传空入口。前端只在原有 `agentState.ts` 与 `creative-agent.test.ts` 更新超限说明和回归，无新增界面或接口。
- 工作树根执行 `make check-go PKG=./internal/creativeagent GOTEST_P=3`。在 backend 下用 `go test ./internal/creativeagent -run '^TestPressure' -count=1 -v` 单独复跑本阶段。Chrome 离线复验先构建前端沙箱，再在 backend 执行 `env -u I5_IMAGE_LIVE I5_IMAGE_REHEARSAL=1 go test ./internal/creativeagent -run '^Test(SyntheticImagePage|LiveImageCollaboration)$' -count=1 -v`。
- 前端执行 `node --test --experimental-transform-types scripts/{creative-agent,creative-agent-blocks,agent-context,agent-media,creative-image-selection,creative-image-paint-protocol}.test.ts` 共 72 项通过。改动文件 oxlint、应用 TypeScript 与根目录 `make generate-check` 通过。

## 四阶段技术核对

依据工作树中 `lti verify agent-tool-discovery --json` 的 20 条验收条件。这里的“满足”限于注明的可复现技术行为。对应的创作效果、不同供应商和真实耗时须独立验证。详见 [P0-A](p0-a.md)、[P0-B](p0-b.md) 与 [P1-A](p1-a.md)。

| 项 | 实现位置 | 复验与结论 |
| --- | --- | --- |
| A01 | `observations.go` 的 `collectViews`、`recallViews` | 满足。通过 `TestVisualContinuityRecallThroughGateway` 与 `TestVisualContinuityOneSlotRecovery` 检查同看、取回与单图限制 |
| A02 | `observations.go` 的 `recordedView`、`image_position.go` 的 `viewLabel` | 满足。通过 `TestVisualContinuityStoredGrids` 与 `TestPressureObservationAfterRecovery` 核对旧网格。落点与线宽证据见 P0-A |
| A03 | `execute.go` 的 `prepareModelStep`、`image_delivery.go` 的 `bindImageReadsInTx` | 满足。通过 `TestImageEventDelivery` 和 `TestVisualContinuityFirstReadWithoutPixels` 验证完整读取与省图分开处理 |
| A04 | `observations.go` 的 `sceneViewSource` | 部分满足。`TestVisualContinuitySceneSources` 验证身份与降级字段，尚未以真实多机位画面核对切换效果 |
| A05 | `image_budget.go` 的 `prepareViews`、`fitViews` | 部分满足。`TestVisualContinuityUnevenBudget`、`TestPressureSharedImageCharge` 核对精度与容量。真实模型面对缺图的自主决策未验 |
| B01 | `batch.go` 的 `batchReviews`、`checkReviews` | 满足。`TestCreativeBatchFinalPreview` 与 `TestCreativeBatchFinalCoverage` 检查批末版本、失败与主动检查。补测覆盖未提供实时检查时已发布和未发布的预览，见[局部调整](local-adjustment.md) |
| B02 | `waiting.go` 的 `BeforeModelRewriteState` 和 `steer.go` 的 `steeringContext` | 部分满足。`TestCreativeBatchResumeWriteAndSteer` 验证撤回、保留手修改名、独立写入。眼部精细像素实拍待验 |
| B03 | `image_context.go` 的 `admitImageDispatchInTx` 及现有 I5 选区接口 | 满足。`TestCreativeBatchRemovedSelection`、`TestImageSelectionCheckpoint` 和 A8 离线用例核对轮廓、失效和独立操作 |
| B04 | `checkpoint.go` 的 `sealBatch`、`replayRecorded` | 满足。`TestCreativeBatchSyncRecovery`、`TestB3CheckpointRejectsDivergedJournalAndUnknownDispatch` 和断线后的网格取回覆盖原步骤、未知受理和接管 |
| B05 | `execution.go` 的 `admitDispatchInTx`、`context.go` 的 `bindMessages` | 满足。`TestDiscoveryAvailabilityAfterRecovery`、`TestCreativeBatchResumeLibrary` 验证关库、历史回放与恢复后新派发 |
| B06 | `observations.go` 的 `guideInspection`、`control.go` 的 `endRepeatedInspection` | 满足已知轨迹。`TestCreativeBatchObservationLoop`、`TestCreativeBatchNewEvidence` 核对空转和有效对照，未穷举创作意图 |
| C01 | `tool_selection.go` 的 `initialFocus`、`frozenFocus` 和 `chooseTools` | 部分满足。`TestDiscoveryEditorSwitch`、`TestPressureControlledDrawing` 检查首轮和跨域切回。实际多标签发丝精修待验 |
| C02 | `tool_discovery.go` 的 `discoverPage` | 满足。`TestDiscoveryVocabulary`、`TestDiscoveryEditorSwitch` 核对给定中文样例、空结果和下次原生调用 |
| C03 | `skill_runtime.go` 的 `activeMethods`、`tool_selection.go` 的 `toolPriorities` | 部分满足。`TestDiscoveryPoseAndExport` 走实际方法资源和页面回执，手指接触、穿模的美术判断待验 |
| C04 | `runtime.go` 的 `callTool`、`batch.go` 的 `needsToolOutput` | 满足。`TestDiscoveryPairedCorrection`、`TestDiscoveryAtomicCorrection`、`TestDiscoveryDependency` 验证独立回执和原子性。图层定位与修订号的字段反馈见 `TestLocalAdjustmentCorrection`。供应商提前拒绝的调用无法在此层恢复 |
| C05 | `tool_registry.go` 的 `configureTools`、`tool_selection.go` 的 `fitToolSet` | 满足。`TestDiscoveryHundred` 和 `TestDiscoveryBoundedPages` 验证百项、版本及编码上限 |
| D01 | `result_window.go` 的 `foldReads`、`fitPastReads` | 满足。两组 30 次大读取及交叉取回结果见上文 |
| D02 | `context_window.go` 的 `currentMeasureInTx`、`textRoom` 和 `image_budget.go` 的 `fitViews` | 满足本地请求边界。见本阶段逐步计量，供应商真实分词和缓存不在本地估算中 |
| D03 | `tool_selection.go` 的 `chooseTools` 与 `context_evaluation_test.go` | [真实交叉对照已完成](disclosure-crossover.md)。两个短任务交付通过。跨画布增加等待，预览时序误述待修，未验证实拍和长时质量 |
| D04 | `control.go` 的 `completeAttempt`、`context_evaluation_test.go` 的 `trialTextPause` | 满足保持关闭的条件。等待只在隔离测试文件中演练，未批准上线 |

### 设计、契约与影响范围

- 规格、设计和契约自批准后未修改。四项 `creative/agent-run` 的 ADD 均可应用。两项内置工具仍不注册为 Skill 业务依赖或外部 MCP 入口。旧回执不因本次缩短而改写。没有公开字段、计费或表结构变更。
- 原计划的 `image_delivery.go` 保持原样，仍对最终正文核对原摘要。缩短后的图层说明不具备新的送达凭据，沿用已有完整交付。旧任务按原检查点兼容性验证。回退时先停止向新策略送入新任务，排空新格式的运行，再换回旧代码。未在不同版本服务间做滚动回退演练。
- 本次计划清单外的输入、服务、结果窗口和测试文件见上文。此前清单外的 `scene_tools.go` 及场景、导出测试修正透明参数报错和场景入口。素材隐私、运行、后台工具测试分别覆盖撤权、配对拒绝和兼容指纹。没有借此新增生成或外发能力。
- 可从工作树执行 `rg -n 'planHistoryInTx|projectHistoryInTx|currentMeasureInTx|runMeasureInTx|chooseTools|bindMessages|prepareModelStep|completeAttempt' backend/internal/creativeagent` 核对调用。从创建、摘要成功或回退，到模型前选择、绑定、网关和接管，分别由历史压力、压缩回归、方法切换、视觉与中断用例覆盖。主工作区图索引不包含独立工作树，调用关系以此工作树源码复核。
- `mcp-write-generate` 也涉及目录、Skill 与注册，`agent-run-context-limit-dead-end` 也涉及压缩和组装。合入时需串行整合并复验，不从当前隔离验证推断合并后结果。

### 局部调整排查新增范围

- 图像文档的 `agent_ops.go`、`agent_ops_properties.go` 和 `agent_adjustment.go` 在原有约束下细分拒绝原因。助手的 `image_document_tools.go` 和 `runtime.go` 沿用既有输入错误契约，只在领域提供明确纠错说明时使用该说明。工具参数表和检查点指纹不变。
- `batch.go` 在已有图片分享范围内按写入版本读取就绪预览。`context_disclosure_trace_test.go`、`context_disclosure_review_test.go` 和 `creative-image-local-adjustment.e2e.mjs` 分别记录隔离样例、发布测试预览和检查 Chrome 实际渲染。没有对真实用户增加请求正文日志。跨包验证见[复验清单](local-adjustment.md)。

### 复验记录

- 两次运行 `make check-go PKG=./internal/creativeagent GOTEST_P=3` 均通过。后端构建成功，静态检查与增量复杂度均为 0 个问题。首次整包用时 299.682 秒。实调后修改说明、补充诊断与选区调整用例，再跑整包用时 324.773 秒。两轮均未启用付费试验。开发过程中出现过的复杂度超限、历史长引用挤占和测试计数问题均已在最终版本复验。
- 在 backend 目录运行 `P1B_DISCLOSURE_TRIAL=offline go test ./internal/creativeagent -run '^(TestPressureObservationAfterRecovery|TestPressurePauseDrill|TestPressureNoPauseDuringPaint|TestDiscoveryParallelOrder|TestPressureLimitedAdjustment|TestDisclosureImageTrial)$' -count=3 -parallel=3 -v`，6 项连续 3 轮通过，用时 26.196 秒。offline 模式用本地拒绝传输检验请求边界，无外发。
- `lti validate`、Git 空白检查和 Go 格式检查通过。`lti verify` 清单显示本地任务 14 / 14、20 条验收条件，四项规格增量可应用。未记录技术放行或代替创作者验收。后续实调见 [D03 交叉对照](disclosure-crossover.md)。未合并、发布或重载服务。
