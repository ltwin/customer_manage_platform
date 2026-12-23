# P0 · 一笔收锋和同面多笔的详细设计

## 继承的设计

绑定 `creative-brush-dynamics` v1，按[路线](../../roadmap.md#子项)承接 P0。[本次范围](proposal.md)与[验收计划](verification/acceptance.md)只涉及 A01–A07。E5 同期用程序素材做小试。[共享设计](../../design.md)负责输入分工、目标面、历史、版本和取样边界。本次只细化代码路径、结果映射和验证办法。

**选型顺序。** 先用[主线试件](../../discovery/research/brush-baseline.md)固定对照，再选择精细线的覆盖算法。三种输入都应能完成同一笔。再合并同面连续操作和批量调度。先把旧来源、旧检查点和混合版本领取跑通，再发出第一条新版正式任务。

## 领域模型与业务规则

| 生命周期 | 局部值与身份 | 消费者与边界 |
| --- | --- | --- |
| 按下或受理至落笔结束 | 有效笔迹包含当次固定的笔尖、文档坐标、实际通道及顺序，点按单独处理 | 设备适配器处理压力有效性，程序适配器保留显式零。渲染核不判断用户的输入设备。预估点留在预览副本 |
| 一批内 | 每一面从一份原始块开始，保留按原操作次序演算的工作块。分组以已解析层 ID、面和适用范围为依据 | 页面按计划求值，服务端按相同分组数接收候选。块、笔印和预测帧均无独立文档身份 |
| 一次采用 | 保留现有步骤、任务、租约代次、文档操作和输出键 | 原始输入序号定位失败，动作身份定位撤回。结束时释放工作块。没写入不创建空图层或空历史 |
| 保存与重开 | 读取已存像素，允许重画的面按原来源与参数恢复 | 旧来源保持旧解释。手修后按现有 clean 与并发规则保护。试验混色无持久来源 |

## 主流程与模块职责

### 手绘和直接编辑

- `BrushOptions` 保持现有压感开关，在笔尖设置内加「收锋」，一次展开显示起笔、收笔、最小笔径，均用文档像素。默认不强制起收。鼠标也可用。输入范围、预设切换和当前笔的冻结分别处理。保留数位笔轻触、重按直抬、Shift 续线、取消和系统中断原行为。
- `useBrush` 保持真实事件与预测事件分离。`BrushInput` 的设备零压处理只用于实际设备和冻结旧任务。新版 `RunEditContext.stroke` 通过程序采样路径复用几何整理，区分压力缺省、显式零和非法点，不再模拟一次数位笔抬起。时间与平滑使用各自入口已有设置。跨入口对拍先关闭平滑，另外验证开启时相同有效点的结果。
- `strokePlanner` 逐项取出本次设置，保留同批的有效上下文更新。单笔轨迹、临时尾段和试验值不能变成下一笔的默认设置。范围预估要包括实际最大宽度、轨迹内部极值及抗锯齿边缘。整批包围盒只用来挑工作块。最终作用范围依照实际绘制，不可用矩形充当手修证据。

### 程序绘画和重画

`imageToolSchema` 与 `imageOperation` 面向模型，`parsePaint` 固定执行环境与来源，`drawingInput` 选择对应解释器，`compilePainting` 返回校验后的绘制指令。首次绘制和重画都经 `paintRaster`。调用方保留点列和现有多层返回结构。新版本无需模型填写设备能力或切换到另一套专用画发工具。

1. 将新版工具说明、参数适配和旧检查点摘要一起纳入恢复测试。旧注册表的任务即使在新页面执行，仍按原义处理。新程序按受理时公布的环境选版，无须静态分析 JS 推断能力。
2. `validatePaintOutput` 的版本由可信请求指定。Worker、桥和宿主分开检验输入输出。`readPaintReply` 仅在可信宿主做一次定位换算，不能把省略压力拼成无效值。跨面复用数组时不原地改写。
3. 对新精细指令使用冻结的新版笔尖。新版程序中仍可使用旧半径写法。共存时按各指令所属语义解释，预算合计，不允许逐层重置。`renderOutput` 与 `repaintFace` 必须输出相同原始块。手绘不附程序来源。
4. 恢复来源详情先验证能力和实际持有。当前稿、旧修订、复制、蒙版、清理和已手修面分别验证。能够安全保全来源但缺解释器时读已存像素。不能安全写回时沿用升级保护，不将未知来源改成空值。

## 怎样让最后一段准确收锋

**按弧长求值。** 平滑后的真实路径只累计一次距离。按[连续笔触的求值](../../contracts.md#patterns-add-连续笔触的求值)解释宽度、浓淡和起收，先保留浮点精度，最后栅格化。输入段两端都为零也可能在中间有非零轨迹控制点。要把轨迹转折和起收交界纳入分段，再决定该段是否跳过。零宽处不出印，必须推进路径，不能靠强设 1 px 防止死循环。重复点不喷涂，拐角不能因重叠盖印产生额外圆节。

**只保留会改变的尾段。** 程序开始时已有完整长度。实时手绘总长仍在增长，起收长度相互挤占时整条短笔都可能变化。在长度超过两端之和前，按当前真实长度重算短笔。之后保留稳定前段的工作状态和末段所需的真实采样，按帧合并重绘。前段快照需包含同笔累计覆盖与相位，不能只留颜色后再叠一次。预测点、取消、尾段回扫和极长收锋都要纳入 4K 预算。松笔仅以真实点完成一次，手绘的撤销粒度不变。

**上一笔还在读回时继续手绘。** 复用现有 `BrushEditing.predecessors`、`Drawing.initial` 与 `StrokeQueue`。A 松笔后先封存真实采样算出的确定尾段和受影响块，再允许 B 继承。B 可立即开始，同层同面相交块按落笔顺序取最近一笔确定结果，无关块不等 A 上传。预测纹理和未定尾段不能成为 B 的基底。A、B 读回到达顺序不决定发布次序。若 A 丢设备且结果尚不可用，就按已有恢复路径重建相交块后再继续，不能以 A 之前的图像将 B 定稿。

**小试的选择题。** 先对比自适应盖印与变宽线段的像素面积覆盖。用实心硬圆、软圆、细线、急弯、折返、擦除及蒙版判定。若前者达到预定门槛就复用，只有出现明确缺口才引入后者。保留旧版着色路径和旧规则。新算法必须同时校准 `BrushStroke` 的缓冲容量估算、着色器的实际步进和沙箱预算。只改其中一处会出现截断、错误拒绝或错误的成功回执。

## 同批连续画擦的执行计划

以本批先建层，再对新层画、擦、补，最后修改一个已有蒙版为例。下表的序号从零开始。是否可编辑仍由现有预检判定。

| 操作 | 编译后 | 回包核对 |
| --- | --- | --- |
| 0 建层 | 保留原有局部键解析和服务端分配的 ID | 按已有新增层命令核对 |
| 1–3 新层图像面连续画、擦、补 | 三笔在同一工作面顺序求值，保留原始下标 | 只匹配该层一份图像结果 |
| 4 已有蒙版上画一笔 | 目标和面独立检查 | 只匹配一份对应的蒙版结果 |

- `preparePageOps` 先解析局部键、逐项查目标与锁，再将符合条件的相邻画擦归组。仅结果计数合并，原操作及校验不丢失。`set_context`、取色、选区变化、结构操作及非画擦命令不能被跳过或重排。若出现同面写入无法合并的情形，在派发前定位首个不能表示的输入。例如“画 A、取色、再擦 A”不能偷换成先画擦再取色。现有可安全表示的独立组合不受影响。
- 页面 `edit` 按冻结的操作区间推进。先按冻结的执行版本选择笔触求值器，再依据 `stroke_groups` 决定如何收集结果。新版单笔、成组内单笔共用同一套零压和收锋规则。旧任务无分组字段，沿用原执行和匹配规则。组内每笔以上一笔结果为底，按约定舍入后继续。图像按 RGBA、蒙版按灰度分别对拍。工作块不逐笔上传。GPU 预算不足时可分批换出中间状态，仍按同笔相位、累积与原始顺序继续。
- 普通工具选区按实际语义生效。对只读参考不加覆盖，对同一份强制上限只在原始面与本组结果之间应用一次，不能先烘进各笔再乘一次。已有 `paintRaster` 的整组末端处理可作为基准。无效末笔在发布前结束整项，不能遗留首笔创出的层。
- `VerifyPageEdit` 在采用前核验计划与实际差异，`pageEditResult.compile` 沿原操作序号和服务端区间消费结果。缺项、多项、乱序、目标不符或以图像替代蒙版都不能提交。随后仍按文档锁内最新依据检查写入、历史与并发。实际变化为空的整项不生成修订。某组抵消但整批另有变化时，保留其计划槽位的核验，区分已有同色重描证据与真正未触及的区域。

### 工作量与调度

按层、面共享一次请求的总预算。用真实文档距离、沿程最大笔径和抗锯齿邻域核算覆盖。独立计入轨迹控制点、实际展开量、相交工作块与峰值临时内存。先验证数值有效且不会溢出，再申请缓冲。设备档位可以影响一次驻留的块数，不能改变同一执行版本的像素语义。每个相交块按原次序消费笔迹，避免逐笔等待 GPU 读回。全部待提交面先保留在原暂存链路中。手绘到达时在已有调度让出点暂停后续块。

旧版 292 根各 448 px 的样例只超出原笔印上限 36 枚。单纯提高 36 枚仍解决不了动态收细时的细分成本。新版上限依据 E1、E3 同时决定，分别用恰好可接受、越界一项和极小输入高展开量验证。工具说明、两侧校验、执行器和诊断使用同一份已冻结的测试向量。不能把 292 条指令塞进只允许 64 项的直接编辑工具。

## 接口与数据契约

**扩展，全部来自 Epic v1 的交付映射。** 见[执行边界](../../contracts.md#architecture-add-精细笔触的执行边界)、[求值与预算](../../contracts.md#patterns-add-连续笔触的求值)、[工具与领取](../../contracts.md#api-add-精细绘制与任务领取)和[绘画来源](../../contracts.md#data-add-版本化的绘画来源)。子项不另起第二份契约。新增内部计划存在原有任务输入内，冻结定义存在原有绘画来源内。真实存储验证如发现旧约束无法容纳，先记录差异再修订受影响的共享定义。

| 高风险分支 | 具体处理和验证 |
| --- | --- |
| 旧页面先来领取 | `ClaimPage` 与 `ClaimImageJob` 只在可领候选上增加能力检查。保留原页选区、定位、目录读取和账号条件。同文档的后续写入仍核对全部适用前序，包括当前页面无能力执行的任务。`inspect_image` 和 `get_image_selection` 保留只读排序豁免，按原权限及修订读取。其他文档独立任务可领。空队列不自动报升级 |
| 执行时校验失败 | `paintFailure.ts` 与 `page_failure.go` 同步扩展受控原因和字段路径。区分直接编辑 operations 与程序 ops。原输入下标不因归组改变。旧版超限仍解释旧预算，拒绝任意文本和异常堆栈进入助手 |
| 提交前手修或换设备 | 按真实面、有效作用范围和已有单元版本判断，保留可分离改动。同位置冲突保留新稿。失租停止发布，重复完成只认同一代次同一请求，已成功回执丢失查原单 |
| 已提交而回看失败 | 保留真实修订、动作及已完成状态，只补观察。普通回看不重新触发绘画或额外授权 |
| 关联图和共享外蒙版 | 沿用[共享边界](../../design.md#与关联内容和共享蒙版衔接)。D2 未就绪时不创建影子实现。D2 已就绪则核对首笔落点、剪贴和覆盖映射各一次 |

## 挂载点

| 位置 | 动作 | 验证范围 |
| --- | --- | --- |
| `frontend/src/creative-image/ui/BrushOptions.tsx`、`frontend/src/creative-image/ui/useBrush.ts`、`frontend/src/creative-image/state/brush.ts`、`frontend/src/creative-image/state/editContext.ts` | 修改 | 收锋选项、真实输入、声明式采样及冻结 |
| `frontend/src/creative-image/engine/brush.ts`、`frontend/src/creative-image/engine/brushEditing.ts`、`frontend/src/creative-image/engine/shaders/brush.wgsl` | 修改 | 沿程动态、实际覆盖、跨块容量、预测与尾段 |
| `frontend/src/creative-image/host/paint.ts`、`frontend/src/creative-image/host/edit.ts`、`frontend/src/creative-image/host/codePainting.ts`、`frontend/src/creative-image/host/paintRaster.ts` | 修改 | 两条创作入口、区间求值、程序解码和批量工作块 |
| `frontend/src/creative-scene/sandbox/paintProtocol.ts`、`frontend/src/creative-scene/sandbox/paintHost.ts`、`frontend/src/creative-scene/sandbox/paintWorker.ts`、`frontend/src/creative-scene/sandbox/paintBridge.ts`、`frontend/src/creative-scene/sandbox/paintFailure.ts` | 修改 | 新版绘画信封、预算、有限字段和失败回传 |
| `backend/internal/creativeagent/image_tool_schema.go`、`backend/internal/creativeagent/image_edit_schema.go`、`backend/internal/creativeagent/image_document_tools.go`、`backend/internal/creativeagent/checkpoint.go` | 修改 | 工具参数投影、版本选择和旧会话恢复 |
| `backend/internal/creativeimagedoc/page_edit_args.go`、`backend/internal/creativeimagedoc/page_edit.go`、`backend/internal/creativeimagedoc/page_edit_result.go`、`backend/internal/creativeimagedoc/page_edit_verify.go`、`backend/internal/creativeimagedoc/page_failure.go` | 修改 | 逐笔校验、服务端计划、候选匹配及诊断 |
| `backend/internal/creativeimagedoc/page_paint.go`、`backend/internal/creativeimagedoc/paint_source.go`、`backend/internal/creativeimagedoc/page_edit_repaint.go`、`frontend/src/creative-image/api.ts`、`backend/internal/platform/httpapi/creative_documents.go` | 修改 | 来源与重画详情、读取能力 |
| `frontend/src/creative-image/host/pageJobs.ts`、`backend/internal/creativeimagedoc/page_jobs.go`、`backend/internal/creativeimagedoc/page_lease.go`、`backend/internal/platform/store/creative_image_jobs.go` | 修改 | 领取、依赖冻结和实际任务排序 |
| `api/openapi.yaml`、`backend/internal/platform/httpapi/api.gen.go`、`frontend/src/api/schema.d.ts` | 修改并生成 | 两端类型与接口一致 |
| `frontend/scripts/creative-image-brush.test.ts`、`frontend/scripts/creative-image-brush.e2e.mjs`、`frontend/scripts/creative-image-paint-protocol.test.ts` | 扩展 | 设备采样、真实 WebGPU 对拍和协议边界 |
| `backend/internal/creativeimagedoc/page_edit_test.go`、`backend/internal/creativeimagedoc/paint_source_test.go`、`backend/internal/creativeagent/image_tool_schema_test.go`、`backend/internal/creativeagent/image_page_test.go` | 扩展 | 任务、采用、来源、实库及旧检查点 |

## 验证与交付

按[任务](tasks.md)和[取证计划](verification/acceptance.md)推进。旧版来源、旧几何沙箱、普通笔刷、吸管、连续撤销、程序重画与当前 D1 选区作为回归对象。两端类型由同一次生成更新，既有详情路由验证成功响应和拒绝分支。先部署向后兼容的服务、再发客户端、最后启用新版签发。暂停时先停签发并处理在途任务，保留兼容读取和已写历史。

## 待实证的局部决定

- E1、E3 在新版渲染路径定版前比较两种覆盖算法、极短笔、长收锋和高展开工作量，确定容量与设备预算。若需新增独立着色器或调度模块，按实证补挂载点。旧基线不能替代新画质与延迟门槛。
- E2、E4 在启用前核对同色重描、整组抵消、旧来源持有和旧页写回。若现有覆盖记录器无法保留有效范围，再调整其记录路径。不能以扩大权限或删除校验解决。
- E5 在本批取得双色、回扫与低频样片的证据即可。交给 P2-A 确定预设与缓存，本批不提供正式湿混工具。
