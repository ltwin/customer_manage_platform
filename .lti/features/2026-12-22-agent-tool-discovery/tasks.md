# 内置助手连续创作与工具按需发现

各项以[验收单](verification/acceptance.md)的用例先建立回归，再验证实现。按组推进，记录实测与未覆盖项。原图像助手实验仅作反例。涉及付费的实测另行确认。

## 1. P0-A 视觉上下文完整性与精准定位

- [x] 1.1 在 observations.go 与 visual_continuity_test.go 验证原步骤与实发网格可恢复。覆盖两种尺寸、同像素异位、伪造说明、旧步骤缺信息，明确定位范围（A02）。
- [x] 1.2 在 context.go、waiting.go、image_budget.go、image_position.go 实现请求副本与按实际容量配图。回放概览和局部，核对模型输入尺寸、位置、场景取景与降级、容量说明及实际落点（A02、A04、A05）。
- [x] 1.3 在 tool_registry.go、runtime.go 与 observations.go 接入仅内置可用的 recall_views，验证同看换组、单图限制、按原网格恢复与未知引用拒绝（A01）。
- [x] 1.4 在 execute.go、image_delivery.go、image_context.go 验证请求、派发复核与已读凭据隔离。以真实存储和本地模型边界复核首次详情、缺页、取消、失败和整组视觉回归（A01–A05）。

本组[本机技术验证记录](verification/p0-a.md)列明已通过的用例与待复验项。勾选表示完成本地实施和对应检查，真实模型与创作体验另验。

## 2. P0-B 连续操作与恢复

- [x] 2.1 在 batch.go、runtime.go 和观察组装中区分写入与核对，验证多层批末只核对最终画面、主动检查和失败只补观察（B01）。
- [x] 2.2 在 steer.go、waiting.go 与 image_context.go 验证撤销、手修、插队与 I5 三种选区用途。保留最新决定，缺证据只影响依赖操作（B02、B03）。
- [x] 2.3 先验证纯同步工具中断，再在 checkpoint.go、execution.go、execute.go、control.go 分离原步骤、稳定兼容性与派发许可，验证不重复执行、未知结果与撤权（B04、B05）。
- [x] 2.4 在 instructions/base.md、运行控制与 AgentPanel.tsx 加入可操作的纠偏及未完成说明。复验原空转轨迹和有效反复观察，自动暂停保持关闭（B06）。

本组[本机技术验证记录](verification/p0-b.md)区分隔离库、跨进程接管、脚本模型与真实创作。勾选表示本地实现及对应检查完成，未开启自动暂停。

## 3. P1-A 平台工具发现与 Skill 协作

- [x] 3.1 在 tool_discovery_test.go 先验证注册容量及内外目录隔离。在 tool_registry.go、catalog.go、tool_discovery.go 接入 search_tools，验证中文检索、版本、分页、编码上限与目录末项（C02、C05）。
- [x] 3.2 在 tool_selection.go、waiting.go、skill_runtime.go 与基础说明中按当前入口、发现结果和实际方法提供完整定义。验证常用直达与跨域调用，核对手选和途中加载的真实 Skill 资源（C01–C03）。
- [x] 3.3 在 execution.go、runtime.go、batch.go 验证隐藏能力、单项纠错和原子性。复验百项注册、并行搜索、外部契约与发现后的中断重放（C04、C05、B04）。

本组[本机技术验证记录](verification/p1-a.md)列出内置方法、工具发现、单项纠错、容量和接管证据。勾选表示本地实现与对应技术检查完成。真实模型的自主选择与成片质量另验。

## 4. P1-B 上下文与性能优化

- [x] 4.1 在 compaction.go、context.go 验证单次长运行和跨次对话，按已交付配对收缩，保留最新决定、待办、原文与观察取回路径（D01）。
- [x] 4.2 在 context_window.go 与请求组装各处统一实际计量，逐项压低容量并恢复，核对预算与请求一致（D02）。
- [x] 4.3 在隔离环境复验前序质量、全量与渐进披露对照和暂停边界。分别记录交付、质量、返工、时间与消耗。未满足安全恢复和零误拦条件时保持自动暂停关闭（D03、D04）。

本组[本机技术验证记录](verification/p1-b.md)列出两组 30 次大读取、按原网格恢复、逐步计量、交叉对照和隔离等待演练。勾选表示本地实施和对应技术用例完成。Krill 首次对照的两组均读到图片，编辑遭拒。后续[按需工具局部调整复验](verification/local-adjustment.md)已完成实际读图、一次写入、合成回看与回复。原拒绝的具体字段不能追溯。[全量与按需的真实模型交叉对照](verification/disclosure-crossover.md)已完成。两项任务共八轮均交付，跨画布按需多一次检索，四轮误述了原图送达时序。实际摄影作品与长时改稿仍待复验。自动暂停仍关闭。
