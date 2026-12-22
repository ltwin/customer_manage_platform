---
risk:
  factors: [trust-boundary, data-migration, concurrency, perf-sensitive, broad-impact]
behavior: changed
reads: [creative/image, creative/documents, creative/agent-run, creative/canvas, creative/library]
decisionsPending: false
---
# D1 旧稿与工程素材

## Why

按 cg-composite v1 及 [D1 的三项决定](../../discovery/research/m0-0-d1.md)，摄影师在已有手修的场照上留下多张设定图，换个会话后能取回正确版本。承接 cosplay-pipeline 的 CP-42 前置验证。

## What Changes

执行 [D1 实施顺序和双路评审处理表](../../discovery/research/m0-0-d1.md)。在原图像文档内交付独立目录、一次收录与撤回、开发开关内的真实面板和画布助手工具，衔接 I5 发送时的选区快照。普通选区是上下文，按委托逐操作决定用途。D2–D4、完整参考托盘、生成与模型实调另验。

## Acceptance Criteria

- WHEN 在旧工程加入四张图后改画面并重开，THEN 仅推进目录、保留已有容量和独立笔迹，能按原版本读取。见 [01–17](../../verification/m0-0-d1.md)。
- WHEN 使用面板和助手交叉编辑、查新、恢复或遭遇同项争用，THEN 按实际动作成批撤回或完整保留现场。见 [18–27](../../verification/m0-0-d1.md)。
- WHEN 发送时既有选区又勾选了多张素材，THEN 独立处理操作对象和选区，不强制限改，不放宽旧任务。文字改动不使预览失效。见 [28–32](../../verification/m0-0-d1.md)。

## Impact

通用文档、图像编辑器、内容与媒体保留、画布助手、页面任务和 OpenAPI。以父级两项交付映射和 [I5 交接](../../discovery/research/m0-0-d1.md#需要共同评审的接口) 为准。

## Risk Notes

重点核验修订持有、旧端停写、受限图片、交错历史、工具读取范围和边界稿的容量。先用自制样本在隔离库验证。保留原件和开发开关，付费调用另行征得许可。
