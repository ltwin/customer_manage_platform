# P1-D 连续创作与纠错验证

首轮基于 P1-C 提交 `0c515033`。双路复审及修复基于 P1-D 提交 `1bc9a0cf`，见[九项复验](#九项复验)。见[现场复盘](../discovery/research/long-task-continuity.md)、[工具复盘](../discovery/research/long-task-tool-contracts.md)、[F01–F06 验收单](acceptance.md)。历史故障、隔离测试和模型实测分别记录。历史客户请求仅取长度统计，测试不使用个人作品。

## F01 · 可观测性

同一运行最近一次输入在内存中只保留逐条签名、工具签名及计量依据。持久记录复用模型步骤的 `context_composition.continuity`。与原字段合计仍受 4 KiB 限制。步骤时序和实际输入用已有时间戳与 `input_tokens`。诊断本身不保存请求正文、推理正文、用户标识或图像。

| 字段 | 核对方法 |
| --- | --- |
| `change`、`first`、`definitions_changed` | 对比原请求的先前消息位置，首个变化从 1 开始。工具定义变化单独比较。只追加不推断缓存命中 |
| `estimated_input`、`incremental` | 仅在可比前缀、同模型与推理力度下按上轮实测加新增部分估计。已含输出时不再按新助手消息封装重算。无上报、交接或消息重排时回到完整估算 |
| `primary_deployment` | 记录实际成功部署是否与本运行首选部署一致。证据缺失或配置改变不沿用上轮增量。旧步骤无须补写 |
| `reserve`、`reasoning_bytes` | 保持网关原保守预留，复审后仅计可剥离的推理封装字节。它们不能直接解读为实际输入 token 或账单 |
| `envelope_bytes`、`encoded_bytes` | 本地描述加逐图补齐后的 Base64 长度，后者只在支持的适配器记录实际编码字节 |
| `provider_prefix_mismatches` | 只对可识别的 Responses 转换原因计数，缺失、未知结构不记为零。不能由本地消息差异推断 |
| `cached_tokens`、`output_tokens`、`transition` | 缓存是输入子集。输出单列。交接标注触发原因，`trial` 只用于隔离实验 |

## F02–F03 · 回放与纠错

- 同渠道的 Responses 结果随既有推理封装保存顺序、可见内容校验值及原调用标识。当部署、模型、可见内容与配对可核实时恢复交错顺序。重复标识让位于内部唯一标识。旧数据保留原兼容路径。新返回的多段回复或调用即使没有推理，也单独记下顺序和配对元数据。模型输出中的未知附加字段没有任意转发。旧检查点用原定义校验，派发仍检查实时权限。
- 当前可用的已发现定义排在新需求之后。新画面和明确对照优先，在余量内保留已有工具图。原位附图只凭当次权限和实际可用表示，缺图提示只有在内容、前缀一致时才留原位。撤权、换版、缩放、同图多处引用等仍可能改变请求。
- 画笔错误按零基 `operations[i]` 定位。反馈区分缺笔迹、笔尖放错位置、缺操作名、目标详情未读、原始选区快照、结果定位符和查找条件冲突。画笔参数仍用百分比，填充和代码绘画用比例。不会将套索自动转成破坏性擦除。
- 绘画限额在沙箱首次触限时分类，沿用允许的错误短码和受限字段路径。分别覆盖新层数、指令、点数、笔印、填充与渐变、覆盖面积、输出字节。旧客户端仍可能只报 `paint_limit`。原始两笔错误无法反推出各自触及的维度。

## F04–F05 · 交接边界

模型请求的前置整理发生在工具答复收齐之后。进入新窗口只清理旧推理载荷和有取回凭据的冗余结果，保留可见回复、工具调用、业务回执、委托及插话。只增加一条有界的衔接说明。原文、观察和图层已读由各自既有凭据核实。跨运行历史仍遵守原有整组整理规则。平台没有生成新的模型摘要，费用、传输、消息数和派发检查继续有效。

- `TestContinuityGuards` 检查未完成并行批不交接，原消息不被修改，用户纠正、写入结果保留，预留、消息数、传输和输入窗口反馈分开。
- `TestCreativeBatchResumeWriteAndSteer/window` 在第二次操作前后施加容量压力。写入第 3 版后中断，撤回调色、保留眼部手修并补充要求。接手时核实第 5 版和撤回事件，再新增辉光至第 6 版。原版和交接版均检查写入次数和最终文档。
- 单个必要输入过大、所有内容均不可安全替换或交接后仍达到硬限制时，未发出的步骤不再购买请求。保留已完成工作，用户可另起一轮继续。没有承诺无限窗口、自动找回全部过期内容或无条件从任何未知结果续跑。

## F06 · 长任务对照

首次在已加入诊断、尚无运行内交接的工作树复现。脚本按 128,000 输入窗口组织 55 次工具动作及最后一次回看答复。前 54 次累计生成 407,161 字节的合成推理字段，第 55 次再增 16,678 字节。只近似历史长度，模型、各轮分布、调用动作、素材均不同。复现时按需组发出 46 次、全量组发出 44 次后在本地准备下一步失败，分别报告超出 5,214 和 49 字节。

引入交接后，两组均走真实文档、读取凭据、运行日志和选区蒙版。测试核对每次请求有绘画、编辑、读取及对照定义，配对完整，保留原委托。第 4 版原图不变，只写入一次带指定蒙版的调整层至第 5 版。普通自动测试以替身检查预览交付，显式 `review-offline` 运行用隔离 Chrome 与 WebGPU 核对原片、保护区、透明度、软边及提亮结果。脚本不能衡量模型自主创作或发丝的审美质量。

| 脚本轨迹 | 按需工具 | 全量工具 |
| --- | --- | --- |
| 55 次工具调用 | 56 个模型步骤、1 次交接、成品通过 | 56 个模型步骤、2 次交接、成品通过 |
| 100 次工具调用 | 101 个模型步骤、3 次交接、成品通过 | 101 个模型步骤、4 次交接、成品通过 |

100 次加压在同一轨迹延长读取阶段，用相同的业务断言验证后续写入。上述长度试件包含重复读图及方法检索，最后一次按选区提亮。另用 `TestPressureControlledDrawing` 交叉比较分层绘画与批末回看，用 `TestPressureLongRun` 和 `TestPressureAcrossRuns` 检查各 30 次大结果、补充与原文读取。不同试件的覆盖不能合并宣称真实模型连续画了 100 笔。

### 获准的两轮 Krill 短程对照

2026-12-23，`gpt-6.2-sol`，仅程序生成的 512 × 512 样片、隔离上下文、工具说明及真实 Chrome 合成预览。两轮各限制 5 次模型请求，实际各 4 次。无网络重试、换渠道或生图。授权到此结束。见[脱敏逐步记录](p1-d-trials.json)。

| 组别 | 累计输入 token | 其中缓存 | 输出 token | 实际请求体合计字节 | 整轮耗时 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 全量 | 83,204 | 61,224 | 340 | 431,617 | 35.41 秒 |
| 按需 | 43,069 | 31,119 | 361 | 242,673 | 19.91 秒 |

- 两轮均自主读图、创建一个亮度 +8 对比度 0 的可编辑调整层、重读文档和完成说明。真实请求的图片数依次为 0、1、2、2。原图与调整层合成图跨组分别逐字节相同。两轮使用相同选区，保护区 72,761 点无变化，153,951 点背景全部提亮，35,432 点软边中 33,101 点变化，透明度变化为零。
- 隔离开关在第一批工具结束后触发一次交接，记录 `transition=trial`。八次响应都未观察到 `prefix_mismatch`，也没有可回放的推理载荷。验证了短程交接指引和自主交付，未验证云端真实长推理收缩。渠道标识与交错顺序另由协议试件核对。实调之后修正了概览复用、工具顺序和参数校验、画笔颜色说明和增量预算。后续回归均为本地验证，未再次调用渠道。
- 每组仅一次，全量先跑。首个请求分别约 18.49 和 4.12 秒，不能推导常态加速比例。未用个人照片，未取得最终账单，Astra 长任务、发丝审美、模型多次出错后的自主纠正率及其它渠道待验。

### 兼容性及实现边界

首次整包检查暴露三类问题。旧图像工具说明必须使用对应注册摘要，校验增加了 P1-C 和各历史分支。每轮重取旧概览使 20 次换版触发 132 次读取，改为仅复用上次已交付、当次仍可读的单个缓存概览，且新旧不突破原概览预算。20 次发布恢复为 20 次读取。显式同看保持原优先级。空搜索原用例预期撤去已发现定义，与 F02 相冲突，改为检查新结果确实为空且上一轮定义集合及顺序均不变。

在[设计挂载点](../design.md)之外，图层原生命令校验还涉及 `creativeimagedoc/agent_ops.go`、`agent_ops_stack.go` 和 `page_selection.go`。这是分组、漏填操作名、快照错误最早可知的位置。仅修改错误定位和提示。辅助试件覆盖旧检查点、并行查询、浏览器笔画与填充、前端运行失败提示。手工与助手共用的像素算法未调整。原有两个并行 Change 对工具注册、上下文上限的改动需顺序集成，当前没有合并或发布。

本地复验从工作树根目录按顺序执行，所有命令均使用本地试件。真实渠道测试只能另行授权。

```sh
make check-go PKG=./internal/platform/llmgateway GOTEST_P=3
make check-go PKG=./internal/creativeimagedoc GOTEST_P=3
make check-go PKG=./internal/creativeagent GOTEST_P=3
(cd backend && P1B_DISCLOSURE_TRIAL=review-offline go test -count=1 ./internal/creativeagent -run '^Test(Continuity|CreativeBatchResumeWriteAndSteer|Pressure)' -v)
(cd backend && P1B_DISCLOSURE_TRIAL=review-offline P1D_LONG_TOOLS=100 go test -count=1 ./internal/creativeagent -run '^TestContinuityLongRevision$' -v)
(cd frontend && node --experimental-transform-types --test scripts/creative-agent.test.ts scripts/creative-image-paint-protocol.test.ts)
(cd frontend && node scripts/creative-image-brush.e2e.mjs && node scripts/creative-image-coverage.e2e.mjs)
```

## 全 Change 技术核对

本表的“满足”仅覆盖列出的技术条件。人工创作体验、实拍素材及未测渠道不在脚本结论内。历史证据按阶段保留在 [P0-A](p0-a.md)、[P0-B](p0-b.md)、[P1-A](p1-a.md)、[P1-B](p1-b.md)、[P1-C](p1-c.md)。

| 项目 | 结论 | 实现与复验依据 |
| --- | --- | --- |
| A01 | 满足 | observations.go 的 collectViews 与 deliveredViews，TestVisualContinuityRecallThroughGateway、TestVisualContinuityOneSlotRecovery |
| A02 | 部分满足 | recordedView 与 image_position.go 的 viewLabel，TestVisualContinuityStoredGrids、TestVisualContinuityTransportAndOldGrid 验网格。创作者实图连续落笔待验 |
| A03 | 满足 | image_delivery.go 的 bindImageReadsInTx，TestVisualContinuityFirstReadWithoutPixels、TestImageEventDelivery |
| A04 | 部分满足 | sceneViewSource 和 TestVisualContinuitySceneSources 区分同机位帧与模式，实拍多机位复验待补 |
| A05 | 满足 | prepareViews、fitViews，TestVisualContinuityUnevenBudget、TestVisualContinuityWindow |
| B01 | 满足 | reviewBatch、coversFinal，TestCreativeBatchFinalPreview、TestPressureControlledDrawing |
| B02 | 满足 | waiting.go 接入补充，TestCreativeBatchResumeWriteAndSteer 两种窗口均保留人工改名，拒绝重做已撤销调色 |
| B03 | 满足 | prepareSelection 和选区读写范围，TestGetImageSelection、TestCreativeBatchRemovedSelection |
| B04 | 满足 | checkpoint.go 的 replayRecorded，TestCreativeBatchSyncRecovery、TestCreativeBatchPaidVisionReplay |
| B05 | 满足 | matchOlderRegistry 及派发复核，TestDiscoveryAvailabilityAfterRecovery、TestCreativeBatchResumeLibrary |
| B06 | 满足 | guideInspection，TestCreativeBatchObservationLoop、TestCreativeBatchNewEvidence |
| C01 | 满足 | candidates、chooseTools，TestDiscoveryEditorSwitch、TestDiscoveryParallelOrder |
| C02 | 满足 | discoverPage、toolPriorities，TestDiscoveryVocabulary、TestDiscoverySearchAfterExit |
| C03 | 满足 | skill_runtime.go 的依赖与资源读取，TestDiscoveryPoseAndExport、TestDiscoveryTextScene |
| C04 | 满足 | planBatch、runtime.go 逐项结果，TestDiscoveryPairedCorrection、TestDiscoveryAtomicCorrection |
| C05 | 满足 | fitToolSet 和目录隔离，TestDiscoveryHundred、TestDiscoveryBoundedPages、TestDiscoveryPressureAndOrder |
| D01 | 满足 | foldReads、fitPastReads，TestPressureLongRun、TestPressureAcrossRuns |
| D02 | 满足 | prepareModelStep、checkPromptEnvelope，TestPressureSharedImageCharge、TestPressureObservationAfterRecovery、TestImageTwentyPreviewBindings |
| D03 | 部分满足 | [交叉对照](disclosure-crossover.md)及本次短程实测。没有足够的同模型真实长时创作样本 |
| D04 | 满足 | 保持自动暂停关闭。TestPressurePauseDrill、TestPressureNoPauseDuringPaint |
| E01 | 满足 | visualPlacement.put，TestVisualToolPlacement、TestVisualLateImagesStayAfterEdit、TestResponsesToolImageOrder |
| E02 | 满足 | removeToolImage，TestVisualOmitPreservesBody、TestVisualSetFinalByteBoundary |
| E03 | 满足 | stableDefinitions，TestDisclosureStableOrder、TestDisclosureCanvasOnlyAfterRead。未启用未证实的原生搜索 |
| E04 | 部分满足 | P1-C 四轮识别左右明暗。实拍发丝审美和真实模型接续手修改稿待验 |
| F01 | 满足 | requestWindow.compare、recordMeasureInTx，TestContinuityAccounting、TestResponsesPrefixObservations、逐步记录 |
| F02 | 满足 | responseAliases.restore 和原位附图，TestResponsesInterleavedReplaysWithScopedIDs、TestContinuityOriginalSlot、TestDiscoveryParallelOrder |
| F03 | 满足 | validateStrokeFields、parseToolQuery、renderFailure，TestContinuityEditCorrectionsReachModel、TestAgentStrokeFieldFeedback。浏览器核对 1%、50%、100% 橡皮与 0.5 填充，历史两次超限仅验证候选原因 |
| F04 | 满足 | beginPromptWindow，TestContinuityLongRevision 及逐项限额试件，原始运行最后一步的精确分支仍然未知 |
| F05 | 满足 | closedWindow、prepareModelStep、failureCode，TestContinuityGuards、TestCreativeBatchResumeWriteAndSteer、TestContinuityOldStrokeCheckpoint |
| F06 | 部分满足 | 55 与 100 次脚本、两轮获准短程对照。真实模型长推理、多次纠错、跨设备性能与作品质量未验证 |

### 独立复核发现与处理

1. 新 Responses 回复没有推理项时，仍可能有交错的函数调用和文字。现在同渠道用返回项顺序和原调用 ID 恢复，内部执行身份不变。无推理的单段纯文字不增加记录。
2. PostgreSQL 的 JSONB 会重排字段、补空格和改写数值拼写。回放校验按参数的 JSON 值计算，使用十进制系数和指数保留大整数精度。只用当前核准的参数内容发送，无法承诺重建供应商最初的空白和键序。TestResponsesInterleavedReplaysWithScopedIDs 用有、无推理两组回复，经过实际网关持久化、消费和重新编码。检查交错调用、重复渠道 ID、大整数、科学计数法和输出配对。
3. 仅看上轮输入会漏掉刚返回的大段工具答复。TestContinuityFreshDelta 使用前一轮输入 100,000、输出 1,000、新增约 30,000 的 128,000 窗口。除实发前检查外，交接前同时估计新增文本与图片。复审后进一步收紧了实测抵扣。删除旧推理的本地字节不能证明可见输入减少。用最终仍超限与授权收窄后内容变短两种情形核对实际派发判断。
4. brush 单笔的可选 color 参数与橡皮笔迹分开声明。TestContinuityOldStrokeCheckpoint 核对实际新说明和旧注册表。

### 范围与兼容性复核

- `lti verify` 按整个 Change 的起点比对。早期 `inputs.go`、`runs.go` 负责冻结历史与当前预算，`scene_tools.go` 处理跨域工具，`agent_adjustment.go`、`agent_ops_properties.go` 处理调整层。相关未单列测试覆盖隐私、旧对话压缩、后台与场景导出、性能、图层命令、浏览器合成及协议。P1-D 增加的未单列文件在上文说明，`service.go` 增加仅隔离试验使用的交接开关，`tool_discovery_test.go` 复核空页后既有定义保留，`visual_continuity_test.go` 复核中断时同时收缩。原计划 `image_delivery.go` 保持原状，最终请求中的业务正文仍由原函数验证。
- 无新增 DDL。旧统计可缺省，不回填推理或授权。旧检查点逐版核对注册表和原始请求哈希。回退先停用新运行并排空新格式检查点，旧执行器未经验证不能直接接手新定义。没有在生产数据上做迁移或回滚。
- 每个执行器独立持有最近请求的签名和预览。步骤事务仍锁定运行、验证执行代次及未决任务。派发事务通过 admitDispatchInTx 复核范围和可读性。工具尝试不能通过旧定义、图片缓存或交接提示取得新权限。并发与退出场景见 B04、B05 及 F05。未做跨机房故障注入。
- 调用方复核可在工作树执行下列查询。第一次覆盖助手、网关与页面任务。第二次覆盖 Worker、桥接、宿主和状态展示。代码图索引不覆盖本工作树，实际结论按当前源码和测试复核。

```sh
rg -n 'responsesResult\(|encodeResponsesMessage\(|\.chooseTools\(|\.beginPromptWindow\(|\.fitViews\(|\.matchOlderRegistry\(|\.recordMeasureInTx\(|\.preparePageOps\(|prepareSelection\(|\.parse\(raw\)|renderFailure\(' backend/internal/{creativeagent,creativeimagedoc,platform/llmgateway} --glob '!*_test.go'
rg -n 'validatePaintOutput\(|readPaintReply\(|isPaintDiagnostic\(|runFailure\(' frontend/src/{creative-image,creative-canvas,creative-scene}
```

### 复审前执行结果

- 图像文档整包通过。网关和助手整包复跑通过，助手整包耗时 343.504 秒。最后补上数值拼写与回收不足两处边界后重新构建、检查 lint 和复杂度，网关再次整包通过。助手按连续性、压力、预览和旧检查点范围重跑，69.363 秒通过，包含 100 次工具调用的两组 Chrome 渲染。末次没有再次运行助手全包。
- 前端运行状态及绘画协议共 37 个测试通过。受影响文件 oxlint、TypeScript 构建、Chrome/WebGPU 画笔和覆盖度检查均通过。三个手动复验脚本仅用合成试件，未连接真实用户文档。
- `lti validate` 通过，`lti verify` 已核对 24 项技术任务、30 条验收条件和 6 项适用的场景规格增量。未执行干净工作树的全仓门禁，未记录整项技术放行或创作者签收。未更新已运行的后端进程。

## 九项复验

以下按[补充复验表](acceptance.md#p1-d-双路评审补充复验)编号。修复前后均只使用合成试件。上面的 Krill 记录属于修复前的短程验证，不能用作修复后云端效果的证据。

| 项目 | 回归方法与观察 |
| --- | --- |
| R1 | `TestContinuityHandoffRecovery` 让本地模型替身报告 217,600 / 256,000 输入，引发交接。在第二次检查点落盘时注入 SQL 错误。基线恢复后第三步重新带入旧推理，交接提示消失。修复后第二、三步都保留提示，均无旧推理，共三次替身调用 |
| R2 | `TestResponsesInterleavedReplaysWithScopedIDs` 将带推理和无推理回复都经过 PostgreSQL 持久化与交接，再编码并核对两次交错调用和重复渠道标识。两组均保留可见次序。`TestContinuityFreshDelta` 同时验证不能把删除旧封装当成输入 token 余量 |
| R3 | `TestContinuityRepeatedPreview` 在 128k 窗口中模拟上轮 127,000 输入、100 输出，前后各一张唯一预览。增量估算由 128,733 降到 127,133。另验证可比的实际绑定结果依然超过窗口时禁止派发 |
| R4 | `TestDiscoveryRetentionPressure` 先取得 7,524 字节的检索页，再做空检索，仅压力组发生交接和回执缩短。基线在第四步遗忘 `export_shots`，修复后两组在第二至第四步均保留定义 |
| R5 | `TestContinuityJSONB` 经过真实 JSONB 检查定义、调用参数的对象键序、指数拼写和相邻大整数。`TestContinuityRecoveredUsage` 涵盖输入和输出恢复，以及非首选、不同或未知部署时的退回策略。未连接外部供应商模拟故障转移 |
| R6 | `TestResponsesReasoningReturnsOnlyToItsOwnModel` 分别验证变更参数、变更部署或模型、读取旧格式。校验失配不再携带过时推理，原格式仍能在原部署读取 |
| R7 | `TestContinuityBrushOpacity` 通过真实图像文档工具把错误传到模型边界。错误定位到 `operations[0].settings.opacity`，`effect=none`，原稿仍在第 2 版。`TestAgentStrokeFieldFeedback` 同时覆盖空笔迹、空参数、越界和合法整数百分比 |
| R8 | `TestContinuityDeclinedTrialPreservesRead` 用同一已送达的大回执测试不同的剩余缺口。放弃时全文、推理和交接标记不变。接受时只改副本，原消息保留。`TestContinuityReplayBoundary` 检查重复恢复仍仅保留一个提示与对应的缩短回执 |
| R9 | 复核试验步骤、蒙版、工具记录和网关结果的账号条件。对同一账号继续限定运行或文档。回放顺序采用历史字段名，显式处理编码错误。查询隔离以源码、隔离测试库和离线请求证据核对 |

### 修复后的检查范围

- 先后运行图像文档、模型网关、创作助手的包级 `make check-go`，包含构建、lint、增量复杂度与整包测试。三包通过，测试分别用时 20.899、45.584 和 381.046 秒。新回放试件初次复用了解码切片，上一项的调用标识残留到了文字项。改为每次独立解码，再验证实际发送顺序。助手前缀比较拆出独立函数后通过复杂度检查。
- 助手整包启动后补充的用量恢复、回执重放、试算隔离用例和试验查询账号条件，另由 13 项定向回归核对，通过。该轮包含 `P1B_DISCLOSURE_TRIAL=offline`，只到达本地拦截的请求边界。测试中注入的检查点写入错误是预期故障，第三次请求核对恢复结果。
- 使用 `P1B_DISCLOSURE_TRIAL=review-offline` 复跑两组 `TestContinuityLongRevision`，分别设置 `P1D_LONG_TOOLS=55` 和 `100`。两次都走真实 Chrome/WebGPU 回读。55 次工具调用时按需组交接 1 次，全量组 2 次。100 次时分别为 3 次与 4 次。每组仅从第 4 版写到第 5 版，原层未变，只增加一个带选区蒙版的可编辑调整层。原片读回无差异，保护区和透明度未变，软边及背景有预期变化。
- 同轮覆盖 `TestPressureLimitedAdjustment`、`TestPressureControlledDrawing`、`TestPressureSharedImageCharge`、`TestImageTwentyPreviewBindings` 和 `TestCreativeBatchResumeWriteAndSteer`。这两条长轨迹是合成推理长度、脚本选工具与一次局部调整，分层笔画另测。未新增付费调用。缺少真实模型自主长时创作及创作者对作品的判断。没有据此签署整项放行。
