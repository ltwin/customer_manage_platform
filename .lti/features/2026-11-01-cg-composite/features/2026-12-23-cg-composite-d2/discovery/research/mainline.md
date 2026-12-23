# D2 起点核对及优先实证

2026-12-23，主检出 `develop@b2e4b0fb`，对照原型 `9f262167`。行号按该基线记录。代码走查和既有验证记录只用来选方案，尚无 D2 运行结论。

## 可直接复用与必须补足的地方

| 位置 | 已有能力 | D2 要解决的问题 |
|---|---|---|
| `frontend/src/creative-image/ImageEditor.tsx:2134`、`ui/MaterialDrawer.tsx:77` | 置入可取实际图像，支持落点、变换与取消。D1 的普通拖放生成独立图层 | 只增加明确的关联入口。复用原图和摆位，区分向现有来源提供新版与新建独立层 |
| `backend/internal/creativeimagedoc/model.go:32,103,133`、`api/openapi.yaml:16961,17499` | 可选的原生蒙版使用单个 R8 根或默认填充。延迟采样的变换源是规范图，层边界描述显示结果。公开合成扩展 v1 只含材料目录 | 每层继续保存独立蒙版。来源换版须验证有效窗与采样参数。原生层和目录均不能存第二份当前图 |
| `creativeimagedoc/ops.go:626,759,790,841,867`、`page_reads.go:16`、`creativedocument/command.go:278,308,487` | 类型给出本次检查单元，文档校验预期并调应用，结果另列实际变化。页面编译器已补一部分真实读取。多传的预期键不参加检查 | 换版由领域解析真实读者，普通编辑、页面结果、助手和恢复都要守住内容面。只改外蒙版不应被误判为源重绘。新增单元的首次写需要显式检查 |
| `creativedocument/registry.go:34`、`command.go:373,504`、`creativeimagedoc/type.go:120,238,274` | 整版恢复由载荷枚举所有单元。现有枚举入口没有数据库上下文。局部读按单元投影 | 如果载荷只留关系版本 ID，整版恢复无法仅靠该 ID 列出各实例。优先试验用恢复源修订的单元表并在图像恢复钩子内核对正文。未验证不得上线 |
| `creativecontent/image_payload.go:12,24`、`creativedocument/document.go:35,311`、`creativeimagedoc/materials.go:164,180,196,206` | 只有合法两字段目录头享受单独预算。现行目录保存会重建整个头，目录读取及持有还会比对整份引用集合 | 验证 D1 和 D2 两种写入互保另一根。统一合并和验证来源、素材、关联的实际内容引用。仅添加一个字段会导致容量和引用校验失配 |
| `creativeimagedoc/type.go:147,161` | 每修订为原生图像、变换源、蒙版和画笔登记持有，校验规格与 40,960 个槽上限 | 源版本和各层独立 R8 即使未显示也要保活。同一显示面不可再声明成一份新规范图。容量和回收均须重新测 |
| `creativeimagedoc/page_transform.go:160`、`ops.go:903` | 变换可同时改属性、采样源及蒙版。恢复像素会一并恢复边界、来源和画笔依据 | 15° 采用 V2 后转到 25° 并修边，再撤 V2。直接恢复旧像素单元会带回旧摆位。必须按当前摆位重新组合，检查变换结果里携带的蒙版 |
| `creativeimagedoc/actions.go:16,61`、`personal_history.go:47`、`run_changes.go:324`、`frontend/src/creative-image/state/session.ts:1032,3707` | 文档动作、本人撤销、助手运行撤回和本地待保存笔迹有各自入口 | 首笔的建层和笔迹要有同一撤销语义。选择性撤回仅替换指向指定版的部分，不能诉诸整版回退 |
| `frontend/src/creative-image/engine/renderEdits.ts:26`、`engine/compositor.ts:492`、`state/layerStack.ts:58` | 预览和导出共用原生场景转换与剪贴组排布。当前蒙版投影传的是根和参数 | 蒙版按画幅位置复制，所有消费路径同源。更新资格按显示开关，渲染跳过透明度零的优化不能用来选更新对象 |
| `creativeimagedoc/exports.go:193,211`、`materials.go:275`、`actions.go:50` | `imgv1` 以有效可见原生层和参数计算，剔除名称及锁等。仅改目录时有预览复用特例 | 需识别被读取的隐藏源，也要允许仅登记新版、冻结和同值核对不作废当前图。不能简单忽略所有 `cg:*` |
| `creativescene/exports.go:193`、`evaluate.go:18`、`fingerprint.go:44`、`model.go:419`、`api/openapi.yaml:20393` | 能按指定修订、帧与机位求值，使用 `clay / line / lit` 通道，带镜头与景深字段 | 已有出图可作固定版本。通道枚举和出图指纹无法单独证明分灯依赖、无贡献、精确接影或通道齐备。D2 用明确的受控清单测这些语义 |
| `creativeagent/image_document_tools.go:282`、`tool_discovery.go:141`、`creativeimagedoc/agent_read.go:196`、`page_lease.go:63`、`frontend/src/creative-image/host/pageJobs.ts:45` | 现有画布助手能读取、按需发现工具、共同查看并接续工作。页面认领声明 `paint-v1` 或 `composite-v1` | 同步增量读、任务认领和内部工具。比较用两张实际合成图和对应坐标。不能把“有第 2 版”文本回执当成看过图 |
| `frontend/src/creative-image/ui/LayerDock.tsx:980`、`ImageEditor.tsx:1617,1674`、`host/edit.ts:116` | 已有单击编辑、快捷载入与选区建蒙版，载入按画幅裁取原始灰度 | 复用既有入口。整面转移不能经过裁片选区。拖动应从图层排序中分离 |
| `creativeimagedoc/ops.go:531,687`、`agent_ops_properties.go:36` | 已有蒙版禁止直接更换默认填充，助手普通建蒙版不能传任意根 | 增加按源层和目标读写的受控操作，须验黑白默认互换。禁止客户端用普通写命令冒充转移或先移除再另行写入 |
| `creativeimagedoc/tile_import.go:70`、`manifests.go:200` | 缓存导入有回退路径，创建清单只检验可用分块 | 交叉交换两张同尺寸图的根，核实准确出处 |
| `creativeagent/image_context.go:87`、`observations.go:247`、`image_budget.go:26` | 观察收集按工具判定，文档概览只留最新一份 | 原稿与预演用明确的两次定位观察，分别核对实际发送与恢复 |
| `creativecanvas/scene_exports.go:256`、`creativeimagedoc/exports.go:256`、`page_selection.go:68` | 画布过期查询仅读当前内容快照。原选区取回另核对版本连续性 | 快照可提供实际输入摘要，不查全量关系。I5 不使用交付指纹复活旧范围 |
| `creativeimagedoc/agent_ledger.go:145`、`run_decisions.go:337`、`personal_history.go:47` | 运行决定会核实读取及撤销在途写，本人历史校验作者 | 复用两端入口和逆算，不能把动作 ID 当凭据 |

表中 Go 包短路径相对于 `backend/internal/`。前端同一行缩写相对于 `frontend/src/creative-image/`。

## 从原型保留什么

- 原型 `frontend/src/cg-composite-demo/composition/linkedLayers.ts:42,66` 和 `layerNodes.ts:95,154` 演示过隐藏原因、冻结、剪贴基底特例和替换变换源。沿用这些交互，正式身份与版本由图像领域返回。旧页面刷新后必须脱离演示注册表。
- `composition/refresh.ts` 在按键取不到输出时合成透明图并标记 vacant。缺图会与确实无贡献混淆。应先检查预期清单，再依据生产者明确给出的结论决定是否清除旧贡献。
- `README.md` 的“在渲染结果上继续修图”要求试落一笔、选目标后重新画。D2 已决定保留第一笔。原型“多灯合成与二次改稿”的全画面对比可复用，预演的画面不能漏掉已有调色、剪贴层和补画。
- `camera/match.ts:27–57` 有滚转、主点与地面投影。取其样例思路，独立标注用于验收，不能把同一套正逆变换当成真值。

## 证据边界

- [首批旧稿重放](../../../../verification/m0-0-batch1.md)只证明受控动作与像素恢复。[D1 近容量实测](../../../2026-12-22-cg-composite-d1/verification/results.md#容量和代价)中长名快照达 523,496 字节，上限余量只有 792 字节。256 张独立图片在 100 次写入和 100 次撤销后共 51,456 条持有。先测额外负担，再决定是否拆分关联存储。
- 图索引 `ud1dfda6fef989cdcg2` 覆盖检查后，对动态分派、未解析调用和 `api.ts:273,309` 直接复核源码。原型工作树在索引外，按工作树直接核对。此处不主张已穷尽所有写入口。
- [专业笔触设计](../../../../../2026-12-23-creative-brush-dynamics/design.md#与关联内容和共享蒙版衔接)已批准，实际交接依合入状态。复用首笔与目标面约定。其“修共享外蒙版”条目在 D2 无对应目标，随 M0-B 包 1 再核对。
