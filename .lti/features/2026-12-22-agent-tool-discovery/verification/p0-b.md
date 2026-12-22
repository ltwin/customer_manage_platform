# P0-B 连续操作与恢复 · 本地验证

工作树为 `codex/agent-tool-discovery`，基线是 P0-A 的 `04687b0f`。对应[验收单 B01–B06](acceptance.md)和[原事故复盘](../discovery/research/visual-continuity.md)。本次使用项目的隔离 PostgreSQL、实际助手执行器、网关、文档命令及页面领取和完成协议。模型回答、浏览器的上传内容和故障由测试控制。不用创作者原片，不接外部模型，不据此判断真实模型是否会自主落笔。

## 复现与复验

| 场景 | 观察依据与本次结果 |
| --- | --- |
| B01 批末核对 | `TestCreativeBatchFinalPreview` 从第 2 版同批画三层，重复提交每个页面回执。改前第 5 版预览就绪也没有发送图片。改后只送一张最终图。只有第 4 版时不把它当作结果，给出“改动已保存，画面待核对”。两组均只新增三次图像动作、一次显式结构读取。自动核对不授予图层写入范围。 |
| B01 主动查看 | `TestCreativeBatchFinalCoverage` 用成对调用与回执核对顺序。终版全幅合成可以替代默认回看，末笔之前的图、局部、蒙版不可以。目录变动、取色、冲突、未决任务不算画面写入。这个测试验证归类，未在同一批实发所有组合。 |
| B02 中断与改主意 | `TestCreativeBatchResumeWriteAndSteer` 在调整层写入后中断。创作者单项撤回第二次调色、手动修改原层名称、插队要求继续辉光。恢复请求只带一次纠正，重读得到作者、撤回事件和第 5 版。用新调用重做调色遭拒，独立的滤色辉光层可创建，最终第 6 版保留原层手修改名。这里只验证操作、归属和图层结构，未测眼部笔触的视觉质量。整轮撤销会封存该轮在该文档的写入，不能用它模拟撤回单项。 |
| B02 事件和插队 | `TestImageEventDelivery`、`TestImageEventGap`、`TestImageLedgerDecision` 和 `TestSteer*` 覆盖事件分页、缺失、决定、执行中和回答中的插队。提示结合已交付事件和真实文档记录，不创造已读凭据。 |
| B03 选区 | 复用 I5 与 D1 的 `TestGetImageSelection*`、`TestMaterialSelectionScopeAndLeases`、`TestImageContextSelectionAndDispatch` 和 `TestImageSelectionCheckpoint`。覆盖原页领取、未携带标记、目录换版、画面已变、被动参考、单次调整后继续全局操作、持续限制、失效与旧协议。`TestCreativeBatchRemovedSelection` 补验移除标记后拿不到轮廓、限改不能落到整图上，独立改名可继续，没有创建页面任务。新提示区分可用的单次参数和持续约束。选区像素与画笔协议另有前端用例。未做本阶段整套浏览器实拍像素复验。 |
| B04 无页面的同步中断 | 改前 `TestCreativeBatchSyncRecovery` 在同步读取回执返回后没有续作记录。改后让执行器在同一位置故障退出，令租约过期，清扫后启动另一个测试进程接管。仅一条工具正文、两次不同的模型请求。没有通过人为触发页面等待来构造检查点。加载方法、同步写入分别由 `TestCreativeBatchSyncSkill` 和 B02 验证，用新执行器接手。 |
| B04 与 B05 恢复边界 | `TestB3*`、`TestCheckpoint*` 和 `TestCreativeBatchResumeLibrary` 分别检查检查点滞后、丢失、执行代次、未确认受理、结果消费和权限变化。中断后关闭账号库，下一步不带账号库结果与专属定义，保留内置检索。再开启后重放原结果不增请求。调换保存的工具顺序则停止。旧版关闭状态的指纹由 `TestCreativeBatchLegacyLibraryCheckpoint` 检查。 |
| B04 已有带图结果 | `TestCreativeBatchPaidVisionReplay` 暴露了文字回放不能覆盖的错误。读取旧请求时实发图片描述仍在，临时的媒体打开函数已消失，网关校验报错。修复后，即使禁用实际媒体读取，仍能按同一请求身份取回已消费的结果，总计两次原始模型请求，重放零请求。只有已核实成功的旧结果能走该路径，重放句柄不可打开，派发入口拒绝对外发送。 |
| B06 空转与纠偏 | `TestCreativeBatchObservationLoop` 以全幅与局部交替，变化全幅缩放与局部参数写法。实际领取页面任务，每次使用新上传标识。改前两组均耗尽预设回看脚本，零绘画。改后响应提示的脚本须先收到两张图才提交一次绘画，写入第 3 版。持续忽略提示的脚本在第 12 次请求前结束，保留工具记录和未完成说明，无等待输入。这里的 12 是测试脚本断言，不是线上回看上限。 |
| B06 对照 | `TestCreativeBatchNewEvidence` 覆盖近似区域、精度、目标、修订、补充和显式比较。只对连续单次图像回看做判断。近似区域仅提示，同版同目标、确实相同的画幅区域、精度和交付组合再次重复，并且此前相符的两次纠偏都由成功模型请求携带，才允许结束本次空转。多调用比较、其他工具、新输入及助手说明新的检查目的会打断匹配。自动暂停保持关闭。 |

## 实施边界

- 复用编辑器的预览队列。已有终版预览可直接携带，正在刷新时本批共用约 1.2 秒等待，事务外等待。未就绪、模型不支持或容量不足均保留原写入，按需要补观察。附带图片仍要核实实际文档、写入步骤、当前修订和媒体可读性，不能用预览代替结构详情。
- 同步批次在最后一个工具回执事务中保存有序对话和配对回执。使用既有检查点表、版本字段和执行代次，格式为 `creative-batch-json/1`。等待页面仍由框架保存原中断。兼容指纹与账号库开关分离，旧格式另行比对。实发工具顺序摘要与纠偏摘要只占运行步骤统计中的固定空间。重放的旧结果不允许重新调度外发。没有新增 HTTP 路由、数据表、永久图片或授权卡。
- 额外涉及前端错误映射 `agentState.ts` 和现有测试 `creative-agent.test.ts`。只改面板输入框会让错误摘要仍提示“请重试”，因此在共享映射里提供准确说明和回归。未扩展公开工具。
- 后续在 P1-A 用真正的工具发现重跑同步恢复。P1-B 再检查长历史、不同容量、持续比对及停顿条件。需另验真实模型、原片、慢设备与进程硬退出的不同时间点。未启用自动暂停，也未把当前服务切到工作树版本。

## 复跑

- 在工作树运行 `make check-go PKG=./internal/creativeagent GOTEST_P=3`。单独复查新增用例可在 backend 下运行 `go test ./internal/creativeagent -run '^TestCreativeBatch' -count=1`。
- 在 frontend 下运行 `node --test --experimental-transform-types scripts/creative-agent.test.ts scripts/creative-agent-blocks.test.ts scripts/creative-image-selection.test.ts scripts/creative-image-paint-protocol.test.ts`。本次 57 项通过。应用 TypeScript 检查和变更文件的 oxlint 通过。
- 在隔离的本机 Vite 页面中用 Chrome 加载工作树的 `RunTurn` 和 `useAgentRuns`，分别注入重复回看、结果待核对、恢复记录缺失三份模拟运行快照。三种说明均可见，未提示盲目重试。这是组件检查，没有连接创作者的运行或重载现有服务。

## 检查结论

工作树在 2026-12-22 完成两次包级回归。首次用时 310.860 秒。此后增加已消费带图结果重放和移除选区标记的测试，先复现并修正重放句柄问题，再完整执行一次，最终用时 325.763 秒。两次后端构建通过，静态检查和增量复杂度检查均为 0 个问题。一次较早的定向测试在 PostgreSQL 容器启动阶段超时，未进入用例，原筛选重跑后通过。LTI 校验通过，P0-A、P0-B 合计 8 项本地实施已登记。以上时间仅是包级测试耗时。
