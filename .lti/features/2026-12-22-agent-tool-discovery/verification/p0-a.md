# P0-A 本机验证记录

2026-12-22，分支 `codex/agent-tool-discovery`，规格基线 `9dd7f509`。本记录对应工作树中的开发版本。按[验收单](acceptance.md)分开记录已观察到的结果和仍需验证的部分。

## 已复现

- `TestVisualContinuityUnevenBudget` 在改动前交换两幅图片顺序复测。每次都把 5,287,889 字节的局部限制到 4,194,304 字节，即使另一张只有 187,232 字节。只准附一张时，绑定函数还会修改输入中的工具回执。
- 旧助手实验的 35 次回看来自[原运行复盘](../discovery/research/visual-continuity.md)。这次从合入 D1 的主线实现，未引入实验分支按工具名覆盖观察的机制。程序重建的请求验证图片选择，无法据此证明某个模型一定会落笔。

## 本机证据

| 项目 | 方法 | 观察 |
| --- | --- | --- |
| A01 | PostgreSQL、本机助手执行器和脚本化模型，走真实工具调用与请求组装 | `TestVisualContinuityRecallThroughGateway` 先带入 A、B，再读取 C。按已发网格 B 和来源 C 点名，下一次实际附 B、C。随后可取回 A 的原网格。未知引用收到单项拒绝。新入口不出现在 Skill 业务目录。另以单图容量运行 `TestVisualContinuityOneSlotRecovery`，先附点名的第一张，另一张明确标为容量不足 |
| A02 | `TestVisualContinuityStoredGrids`、`TestVisualContinuityTransportAndOldGrid` | 序列化请求后，临时图片句柄上的宽高已经消失，仍可用独立说明和相邻图片描述复核两个网格。同图异位不串用，普通文字、替换后的图片和工具正文不能构成送达凭据 |
| A03 | `TestVisualContinuityPageResume`、`TestImageEventDelivery` | 读取详情后等待页面回传局部，恢复后再读取画布并改图层名。两张容量时概览和局部共存，一张时保留局部。两组改名均从修订 2 到 3，原始详情交付仍有效。`TestVisualContinuityFirstReadWithoutPixels` 在首次附图失败时也能合法改名。已有分页缺口和裁短结果反例继续适用 |
| A04 | `TestVisualContinuitySceneSources` | 以合成的调用参数和结果检查同机位 0、24 帧，素模、光照、景深、第二机位及顶视图。实际曝光和降级信息保留，场景观察没有图像画幅矩形 |
| A05 | `TestVisualContinuityUnevenBudget`、`TestVisualContinuityWindow`、`TestVisualContinuityRepeatedViews` | 两个顺序都保留 5,475,121 字节。在 7,300 的窗口上限下保留高清局部和缺图原因。用相同两个修订交替构造 35 个观察，实发两张并保留各个位置。重建的是观察序列，未模拟模型 35 次独立决策 |

## 兼容性

- `TestVisualContinuityPreViewsCheckpoint` 核对升级前的运行指纹，恢复旧任务不追加新工具。
- 包级回归发现两处旧行为受影响。撤回姿态缩略图许可后，旧的结构化省略原因已经足够，不再生成新的观察提示。跨轮失效的场景截图重新提供“这张图片已无法读取”的文字说明。原有 `TestAssistantReadsAccountPose`、`TestTheAssistantBuildsASceneAndLooksAtIt` 连同新增视觉用例定向复跑，16 项通过。
- 图像读取摘要和派发前的文档核验沿用既有实现。新增的说明仅进入独立模型输入块，未扩大摘要排除字段。未新增数据库表或公开接口。

## 像素复核

本机 Chrome 通过本地 Vite 载入工作树的 `readPaintReply` 与 `BrushEngine`。使用程序构造的归一化单点笔迹，硬边圆，压力 1，半径 5 画幅像素。画幅 5712 × 3808。每次分别在空白图层和蒙版使用相同坐标，读回 64 × 64 像素块，按非零像素边界计算中心和直径。共 14 次，中心均符合预期，直径均为 10 像素，非零像素均为 88 个。

| 实发宽高 | 画幅范围 | 图内点 | 读回中心 |
| --- | --- | --- | --- |
| 1300 × 1300 | 1000,500 起，1300 × 1300 | 325,325 | 1325,825 |
| 650 × 650 | 同上 | 325,325 | 1650,1150 |
| 1300 × 1300 | 同上 | 650,650 | 1650,1150 |
| 650 × 650 | 同上 | 100,225 | 1200,950 |
| 1300 × 1300 | 同上 | 200,450 | 1200,950 |
| 450 × 100 | 1000,500 起，900 × 200 | 90,75 | 1180,650 |
| 320 × 160 | 5072,3488 起，640 × 320 | 312,156 | 5696,3800 |

## 包级检查

工作树执行 `make check-go PKG=./internal/creativeagent GOTEST_P=3`。后端完整编译通过，助手包静态检查和增量复杂度检查均为 0 个问题。修复上面的两个兼容问题后，助手包所有默认启用的测试通过，Go 报告 288.534 秒。未启动外部模型、未上传个人素材、未切换开发服务。

## 复跑入口和边界

- 在工作树的 `backend` 下运行 `go test ./internal/creativeagent -run '^TestVisualContinuity|^TestImage(EventDelivery|Position|Context|Budget|Envelope)' -count=1`。使用项目隔离库，测试模型由脚本提供。测试中的大图尺寸通过受控媒体读取器模拟。
- 在 `frontend` 下运行 `node --test --experimental-transform-types scripts/creative-image-paint-protocol.test.ts`，5 项通过。浏览器像素复核为独立现场检查，不包含在这条命令中。
- 尚未用创作者原片或付费模型测试选点、自主绘制、撤销后续作、循环纠偏或画质。实际多机位渲染与多种外部媒体混用仍需复验。自动暂停未开启。
