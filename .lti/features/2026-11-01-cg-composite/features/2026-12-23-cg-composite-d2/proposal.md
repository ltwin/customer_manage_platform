---
risk:
  factors: [trust-boundary, data-migration, concurrency, perf-sensitive, broad-impact]
behavior: changed
reads: [creative/image, creative/documents, creative/agent-run, creative/canvas, creative/library, creative/scene]
decisionsPending: false
---
# M0-0 D2 · 关联换版、独立蒙版与可逆改稿

## Why

在同一张场照中，两把剑可以来自同一个渲染版本，挡住剑柄的手指却各不相同。创作者需要复用画好的遮挡、单独修边，随后只给其中一把换光，保留其余手修。关掉浏览器重新打开，仍能核实来源、比较不同版本、撤回这次更新。

继承 [方案 D](../../design.md) 和 [D1 工程素材](../2026-12-22-cg-composite-d1/verification/results.md)。本次按[已确认的产品取舍](discovery/brainstorm.md)提出对父级 v1 的范围修订，D2 不再交付实时共享蒙版。

## What Changes

- 在原生图像文档的开发开关内，以自己的透明图片或已有场景出图建立来源，登记、预演、点名或分组采用具体版本，人工与内置助手可以接力。普通拖放独立，无须先入工程目录。
- 在普通图像和关联层上支持转移、复制、复制给多层。复用选区与蒙版互转、组蒙版和剪贴。外蒙版各自持有，后续编辑互不传播。沿用原生的一个外蒙版面，不新增共享源、分支或依赖追踪。
- 普通画笔在关联图像上自动建层并接住第一笔。剪贴、复制栅格化、原地断链、保留旧版及明确混版均可选。原稿与拟用版能共同查看，撤回换版保留后续可分离摆位、蒙版和手修。
- 受控通道验证同版、无贡献、漏回、配准和交付依据。D3 负责局部生成范围与采用，D4 负责任务。M0-A 接本镜真实调灯与分层重渲。M0-B 包 1 按 A23 验证专业多分支蒙版。无生成、积分、通用图编辑器或强制工作流前置。

## Acceptance Criteria

- WHEN 自有图片作为独立图层或手动版本进入工程，THEN 明确的关联才可换版，可先看完整成片或直接采用，范围、显隐与冻结如实保留。见 [01–06](verification/acceptance.md)。
- WHEN 在不同位置的图层之间拖动或批量复制蒙版，或直接在关联图像上画画，THEN 操作目标清楚，源与目标按意图一起提交，复制后修边独立，首笔与初建空层一次撤销，旧稿和剪贴关系保留。见 [07–12、27–29](verification/acceptance.md)。
- WHEN 预演后改稿、换版中断、错帧、漏回或只撤一次采用，THEN 未选对象不动，独立组合可继续，明确混版有据可查，按原作者与原动作恢复。见 [13–18、30](verification/acceptance.md)。
- WHEN 清缓存后重开并换人接手，THEN 验证引用、素材、两张真实观察、I5 选区、事件、颜色、定位和交付依据。见 [19–26、31–32](verification/acceptance.md)。

## Impact

[详细设计](design.md)列出主线挂载点。[父级目标契约](../../contracts.md#data-add-合成实例与版本采用)和[接口推演](../../discovery/research/m0-0-d2-contracts.md)覆盖文档、图像、画布助手、页面任务与存储。原型只提供交互经验，D1 旧稿证明不等于 D2 验收通过。

## Risk Notes

按父级批准基线 v2 交付。重点核查来源像素错配、蒙版转移失败丢源、交错撤回、跨页重放、外置数据与旧读端、可同时交付的真实观察。本次启动不代表签收或授权外发。
