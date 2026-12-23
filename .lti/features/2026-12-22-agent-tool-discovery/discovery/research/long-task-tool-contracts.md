# 长任务中的工具契约与错误恢复

2026-12-23 · 对照匿名调用记录、当前工作树及 Codex `rust-v0.180.0`。以下是调研建议，尚未做模型对照实验。

**先让助手知道该改哪个参数。** 套索已经成功，下一次擦除仍缺笔迹。查工具时已经知道名称，却同时带了领域。绘画超限后，只看上限清单也无法判断该减少哪项工作量。这几类失败可以分别复现，无须先假定助手忘了前文。

## 套索圈定范围，橡皮还需要笔迹

匿名记录中，助手先后尝试了无路径的 `erase` 和带 `brush` 字段的 `erase`。[工具说明](../../../../../backend/internal/creativeagent/image_document_tools.go#L96)把填充和画笔类并列，写成 `samples?`。[操作对象](../../../../../backend/internal/creativeagent/image_edit_schema.go#L18-L54)汇总各操作的字段，只要求 `op`。[后端校验](../../../../../backend/internal/creativeimagedoc/page_edit_args.go#L38-L115)要求 `erase` 的 `points`、`samples` 恰选一个，笔尖配置放在 `settings`。[前端](../../../../../frontend/src/creative-image/host/paint.ts#L31-L64)分别处理笔迹和选区。缺路径和多传字段都会落到[核对图层、锁和选区的通用提示](../../../../../backend/internal/creativeimagedoc/page_edit.go#L283-L293)。

**建议**　单列橡皮说明，沿用[笔尖尺寸错误的字段回执](../../../../../backend/internal/creativeagent/image_document_tools.go#L241-L244)。在校验阶段已确定未写入时，可提示「第 1 项 erase 缺笔迹。选区只限制范围，请提供 points 或 samples 之一。笔尖参数放在 settings，删除 brush。整批未写入。」按实际违反的规则生成对应句子。若创作者要隐藏整块区域，单独评估选区蒙版路径，避免将套索边界自动当作笔迹。示例应写清[画笔与填充的单位](../../../../../backend/internal/creativeagent/image_edit_schema.go#L86-L90)，半透明橡皮用 `settings.opacity=50`，填充用 `0.5`。

[OpenAI 函数调用指南](https://developers.openai.com/api/docs/guides/function-calling)建议用枚举和对象结构排除非法组合。[严格模式](https://developers.openai.com/api/docs/guides/function-calling#strict-mode)要求对象关闭额外属性、字段全部必填，可选值可用 `null` 表达。本地[解析器拒绝显式 null](../../../../../backend/internal/creativeimagedoc/page_edit_args.go#L60-L68)。直接打开严格模式无法补出分支规则，先用实际解析器验证每个正例和反例。

## 已知工具名时，错误应告诉助手删哪个字段

[本地搜索说明](../../../../../backend/internal/creativeagent/tool_discovery.go#L22-L29)已写明 `names` 单独使用。传入 `names` 加 `domain` 时，[校验与提示](../../../../../backend/internal/creativeagent/tool_discovery.go#L52-L98)只让助手核对 `names`。建议保留两种查法，并针对冲突提示「已知名称只传 names，删除 domain。按用途查找时，改用 query 和可选的 domain。」名称格式错、重复或超长时分别指出原因。

[Codex 的搜索定义](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/tools/handlers/tool_search_spec.rs#L93-L105)要求 `query`，命中后供下一次模型调用使用。[处理器](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/tools/handlers/tool_search.rs#L237-L259)对空查询、零条数分别返回 `RespondToModel`，对不支持的调用载荷返回 `Fatal`。[参数组合冲突的处理](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/tools/handlers/mod.rs#L117-L125)还明确指出可补哪个字段或删哪个字段。本地可借用这种反馈方式，继续支持空参数浏览。

[OpenAI 工具搜索](https://developers.openai.com/api/docs/guides/tools-tool-search)支持混合直接可用与按需加载的函数。[Claude 工具搜索](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)能随命中定义一起展开[符合输入结构的示例](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#providing-tool-use-examples)。可试着只在披露图像编辑工具时带一条橡皮示例，按渠道验证模型实际收到的内容。

## 绘画超限时，该减点数还是缩短笔迹

[绘画定义](../../../../../backend/internal/creativeagent/image_tool_schema.go#L123-L131)已列出资源上限。[失败回执](../../../../../backend/internal/creativeimagedoc/page_failure.go#L20-L42)会说明本次没有写入，但 `paint_limit` 把多种限制合在一起。[笔印估算](../../../../../frontend/src/creative-scene/sandbox/paintProtocol.ts#L167-L189)取决于轨迹长度和半径。举例说，长 1000 像素、半径 10 像素的一笔直线，只有两个端点也会估算出 201 枚笔印。删去共线中间点能省点数，笔印和估算面积不变。[图层和蒙版还共用填充与面积额度](../../../../../frontend/src/creative-scene/sandbox/paintProtocol.ts#L191-L255)。现有回执不足以认定当次触发了哪一项。

[MCP 工具规范](https://modelcontextprotocol.io/specification/2026-07-28/server/tools#error-handling)将参数值校验失败归入可反馈给模型的执行错误，使用 `isError` 标记。[Anthropic 工具工程实践](https://www.anthropic.com/research/writing-tools-for-agents)建议错误附上具体改法。**建议**　在触发检查的位置记录受限项、已计量值、上限和可定位的字段。沿用[固定原因和受限路径](../../../../../backend/internal/creativeimagedoc/page_failure.go#L5-L9)，由服务端生成提示。例如第九次填充触限，指出填充与渐变合计已到 9 次，上限 8 次，包含蒙版。提前停止时仅报告已计量值。

**验证**　分别复现无路径、误传字段、搜索条件冲突，以及点数、笔印、填充、面积各自单独超限。固定工具集合和输入，比较原提示与新提示后下一次相关调用的纠正率、同错重试次数、重复写入和最终像素变化。保留正常调用做对照，检查选区外像素与已有手修。
