# 局部调整的工具拒绝与复验

本记录接续 [P1-B 的首次 Krill 对照](p1-b.md)。原来的两个临时数据库已经清理，旧记录只足以确认读图成功、编辑被拒、没有写入。新试验保留分步证据，无法将新调用的参数当作两次旧请求的原文。

## 2026-12-23 实际调用与结论

**按需工具下的局部调整已跑通。** Krill 的 `gpt-6.2-sol` 用 4 次请求完成查看原图与图层、新增调整层、对比改前改后、核对图层和回复。只写入一次。原图未变，原选区的羽化覆盖度直接用作新层蒙版。此前两次拒绝的原始参数已丢失，本轮没有复现同一个真实拒绝。下文将实际回执、离线复现和单独发现的回看问题分列。

### 三次独立运行

三轮都从相同程序图和第 4 版文档开始，均使用按需工具。每次重建隔离库，图层与事件标识以各自的日志为准。表内用时从启动工作任务到本地返回，含等待和工具执行，不含建库。首次两组全量与按需各 3 次的历史对照另见 [D03](p1-b.md)。

| 实际调用与原始记录 | 请求次数 | 输入 token | 其中缓存 | 输出 token | 用时 | 结果 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| [旧版说明复跑](local-adjustment/krill-repro.jsonl) | 3 | 28,844 | 18,401 | 245 | 31.95 秒 | 查方法、读图、第 3 次请求写入。尚未回复即触发本地上限 |
| [字段提示修复后](local-adjustment/krill-verify.jsonl) | 5 | 53,548 | 37,124 | 348 | 31.72 秒 | 第 2 次请求写入。第 3 次要求复查，拿到第 5 版图层和第 4 版预览，随后两次查找工具。未能回复 |
| [接通批末预览后](local-adjustment/krill-review.jsonl) | 4 | 42,934 | 37,151 | 431 | 37.56 秒 | 第 2 次请求写入，第 3 和第 4 次请求都带原图及新版合成图。运行状态 `succeeded` |

首批批准 8 次，实际 3 + 5。补测批准最多 5 次，实际 4 次。共 12 次网络请求，均收到模型响应。未重试、未换渠道、未调用生图，未发送个人照片。第一轮的第 4 次和第二轮的第 6 次都在本地调用模型适配器前停止。日志中的 `local_limit` 和 `reconciling / creative_llm_unknown` 记录的是本地限次。没有相应的网络请求。实际账单未取得。

### 旧版拒绝能查明到哪一步

首次对照两次均记录到 `creative_tool_refused`。这是多个业务拒绝共用的步骤状态。旧记录中第 3 次请求到下一次准备请求的文本增量均为 524 字节。对照旧版说明时，本轮真实模型传了 `"based_on_revision":"4"`、`"order":1`、`"version":1` 和合法的亮度对比度设置，写入成功。没有旧拒绝的逐项回执，无法据此判定此前某个字段一定传错。

在相同试件上使用旧逻辑，脚本依次查方法、读取预览和编辑。用实际参数的变体离线重放，以下两条不同的拒绝都产生 **524 字节** 的增量。这个计量值无法用来还原请求。两种问题均能单独复现，均已补上可定位的反馈。见[离线失败与改正回执](local-adjustment/offline-corrections.jsonl)。

| 离线输入 | 原有回执消息 | 原因与修复 |
| --- | --- | --- |
| 新增顶层调整时给 `add_layers` 传 `destination: {id, position: "above"}` | 第 1 项无效，请核对参数、已读图层和锁定状态 | 联合参数表列出 `destination` 供 `reparent_layers` 使用。新增层的严格解码拒绝该字段。现在标出 `operations[0].destination` 并提示如何默认置顶 |
| `based_on_revision` 传成数字 `4` | 请先调用 read_image_doc，再将返回的 revision 字符串原样传入 based_on_revision | 已读文档也会因版本类型错误被拒。现在标出 `based_on_revision`，提示沿用本轮最近一次读取返回的字符串，不引导重新申请授权 |

两个回执均返回 `creative_tool_input_invalid`、`effect=none` 和整批未写入的说明。模型可基于同一次有效读取纠正参数。没有自动转型、忽略指定位置或重放写入。新增层填入已有 ID、重复层序、非法 key 或透明度也给出具体层和字段，明确的合法层序、不同组内相同层序均保留。限定选区下额外蒙版、剪贴、位置偏移、隐藏和锁定等原因按实际约束说明。普通选区仍按委托决定参考、单次限改或持续限改。

### 第二次运行为什么继续找工具

1. 测试库初始只有原图预览。写入后 `read_image_doc` 返回 `revision="5"`、`preview_revision="4"`、`preview_behind=true`。这个服务没有开启页面操作。`search_tools` 按名称返回 `unavailable=["inspect_image"]`，第二次按图像域搜索只返回文档读写工具。两次均未重复写入。
2. 在测试里增加一个编辑器替身。它等真实文档写入成功，从库中读出新图层，核对原图与蒙版引用，用项目 Chrome 合成器渲染程序图，再推进预览指针。没有改写工具回执，也没有直接把图塞进模型请求。这个替身同步发布测试预览，未覆盖普通浏览器的异步上传耗时。
3. 在已有正确预览的条件下，旧 `reviewBatch` 仍因未提供 `inspect_image` 而跳过预览。离线测试先失败再通过。现在按文档读图能力和现有分享范围取已发布的对应版本，继续执行文档、媒体、修订、写入凭据和派发校验。无实时回看时只查一次预览状态，未收到新预览就明确说明限制，不引导反复找工具。批末图片不产生新的编辑凭据。

### 完整运行的原始编辑调用

```json
{"document_id":"cwdoc_0740d1d5-43d4-4433-8d32-04f3599f5daa","based_on_revision":"4","operations":[{"op":"add_layers","layers":[{"kind":"adjustment","name":"背景微提亮","adjustment":{"type":"brightness_contrast","settings":{"brightness":8,"contrast":0}}}]}]}
```

工具实际返回

```json
{"document_id":"cwdoc_0740d1d5-43d4-4433-8d32-04f3599f5daa","written_revision":"5","layer_ids":["lyr_Mev9KTcBwbqdnL0gAex-a"],"action_ids":["act_1c05bc10-88c5-406f-8a0a-d255ddff7038"]}
```

- 第 1 次请求只带委托、测试文档信息和工具上下文。模型请求查看原图及该层详情。第 2 次请求已发送第 4 版原图，模型自行给出亮度 +8、对比度 0。限定选区说明未预填亮度值。
- 第 3 次请求附两张图。模型随后只读两层详情并核对第 5 版事件，没有再次索取预览。第 4 次附同样两张图并完成回复。全过程零工具错误、零额外确认、零重复写入、零手修。
- 模型在最后一段称原图在写入后才附上。这句与 `outbound` 记录冲突。系统在后续请求中会再次附上历史图，批末图可能排在历史图之前。已补充按来源和版号核对的说明，离线检查通过。该措辞未再付费复验。只能证明发送时序，无法据此确认模型决定亮度时如何使用了图像。
- Chrome 从实际图层合成，原图读回无差异，透明度变化为零。72,761 个保护像素零变化，153,951 个全覆盖背景像素全部变亮，35,432 个羽化像素中 33,101 个发生变化。三轮本机导出的原图分别逐字节一致，合成图也分别逐字节一致。
- 这是持续限改选区和按需工具的一例成功运行。后续[同条件全量与按需交叉对照](disclosure-crossover.md)已完成，附件顺序说明未能消除时序误述。用户实拍质量与多轮反复编辑仍待验证。

## 诊断方式

- 只在测试中记录。使用隔离 PostgreSQL、程序绘制的 512 × 512 图和带羽化的 R8 背景选区。文档初版为第 4 版，只有原图层。系统已经绑定这份持续限改的选区，普通被动选区不受此样例约束。
- `context_disclosure_trace_test.go` 保存模型端的调用名、调用 ID 和参数字符串，再按步骤序号保存工具实际参数、执行状态、错误码和完整回执。原始字符串保留字段顺序。数据库 JSONB 可能重排键。无论本轮最终成功、失败还是本地限次，都读取已执行工具记录。
- 读取步骤另外核对事件进度和实际送达它的模型步骤。编辑核对文档只增加一次修订、原图层完全相同、新调整层可见且位于上方、亮度大于零、蒙版根引用与选区一致、密度为 1 并且不再叠加羽化。
- 日志和离线渲染输入分文件写入，测试文件权限为 0600。日志不收集密钥、授权头、图片字节、模型推理内容或整段提示上下文。正式用户请求未增加参数日志。

## 离线证据

`TestLocalAdjustmentTrace` 特意把亮度设为 151，再改为 8。首个失败结果完整保留了 `invalid_adjustment`、`operations[0].layers[0].adjustment.settings.brightness` 和范围说明。第二次写入成功，文档到第 5 版。这里的超界值是测试注入的错误，不能用于判断此前 Krill 被拒的原因。

使用 `creative-image-local-adjustment.e2e.mjs` 在本地 Chrome 中，以实际入库的图层参数和试件的原始像素、原始蒙版调用编辑器的 `toCompositorScene` 与 `ImageCompositor.readbackCompositedBand`。原图读回逐字节一致，透明度变化为零。受保护像素 72,761 个，变化为零。全覆盖背景 153,951 个，全部变亮。过渡区 35,432 个，其中 33,101 个发生变化。这里检查的是实际合成结果，模型自主选择的验证单独列出。

离线复跑可在仓库工作树根使用已安装前端依赖和本机 Chrome 的环境。

```sh
out=$(mktemp -d)
(cd backend && P1B_DISCLOSURE_OUT="$out" P1B_DISCLOSURE_TRIAL=offline go test ./internal/creativeagent -run '^(TestLocalAdjustmentTrace|TestDisclosureTransportLimits)$' -count=1 -v)
(cd frontend && node scripts/creative-image-local-adjustment.e2e.mjs "$out"/*.tiles.json)
```

`TestDisclosureTransportLimits` 使用本机拒绝传输，验证错误渠道、错误模型和非试件图片不会进入传输，分别验证 3 次和 5 次限制。再次发起真实请求需要单独批准。

在已安装前端依赖和 Chrome 的工作树中，以下命令模拟模型请求并实际渲染回传，不连接模型供应商。第一条同时检查已生成和滞后两种预览。第二条检查字段错误、单次写入及限定选区。常规 Go 回归使用预览标识验证交接，无需浏览器。

```sh
(cd backend && P1B_DISCLOSURE_TRIAL=review-offline go test ./internal/creativeagent -run '^TestPressureLimitedAdjustment$' -count=1 -v)
(cd backend && go test ./internal/creativeimagedoc ./internal/creativeagent -p=1 -run '^(TestAgentFrozenAdjustment|TestAgentAddLayerFeedback|TestSelectedLayerFeedback|TestLocalAdjustmentCorrection|TestLocalAdjustmentTrace|TestDisclosureTransportLimits)$' -count=1)
```

## 检查结果

- 2026-12-22 定向检查覆盖实际调用记录、上限、选择交接、图像事件送达、调整层自我纠错与检查点。禁用真实传输后 8 项通过，用时 8.699 秒。Chrome 合成脚本与对应 oxlint 检查通过。
- 对照旧版说明时，单独使用 P1-A 提交中原有的基础说明、Skill 提示和限定选区提示，其余运行逻辑仍来自 P1-B。按需入口的离线首步为 30,705 字节，含工具定义 15,942 字节，与此前实调记录一致。这个比对只证明请求规模一致。
- 2026-12-23 工作树执行 `make check-go PKG=./internal/creativeagent GOTEST_P=3`，后端构建成功，静态和增量复杂度检查均为零问题，整包用时 294.852 秒。以上均为离线检查。
- 2026-12-23 修正调用提示与拒绝回执后，两包共 16 项离线定向检查通过。接入批末预览并补充附件顺序说明后，使用 Chrome 的两种预览场景均通过，耗时 8.378 秒。
- 跨包执行 `make check-go GOTEST_P=3`。构建、静态检查与增量复杂度通过。61 个有测试的包通过，其中 `creativeimagedoc` 用时 33.947 秒。唯一失败的是 `creativeagent.TestRefusedEditSaysWhy`，共享参数错误文案改动影响了画布原有提示。
- 恢复通用文案，只有领域明确提供纠错信息时才采用具体提示。未修改旧断言。按变更范围执行 `make check-go PKG=./internal/creativeagent GOTEST_P=3`，构建和两项静态检查通过，助手整包通过，用时 325.542 秒。未再次执行全仓测试或付费请求。
- 工作树通过 `lti validate --change agent-tool-discovery --json`、Git 空白检查和 Go 格式检查。`lti verify agent-tool-discovery --json` 读取清单，进度为 14 / 14，未登记整体技术放行或用户验收。
