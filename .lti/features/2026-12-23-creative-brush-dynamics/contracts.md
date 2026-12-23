## architecture: ADD 精细笔触的执行边界

沿用「图像文档模块」的依赖方向和通用文档事务。设备事件、助手编辑和隔离程序各自解析输入，共用浏览器上的笔触求值与基础图像处理。手绘工具和助手运行的选层、笔刷、选区、颜色与视口独立。程序只能产生有界绘制指令，不能读图、发网络请求、取凭据、指定资源根或绕过宿主写入。

文档服务决定可读内容、写入计划、历史和最终采用。助手编排只使用实际取得的上下文和已确认回执。题材、笔路、是否分层、遮挡处理和审美判断由创作者与助手决定。仅凭视觉关联不建立文档依赖。手绘或静态加工交付像素。只有满足「版本化的绘画来源」的程序输出才承诺参数重画。

## patterns: ADD 连续笔触的求值

### 几何和覆盖

坐标原点在画幅左上，向右、向下为正。先按声明的画幅或参考矩形换算成浮点文档像素，再进行距离、方向和笔径计算。笔径为全宽。坐标转换只做一次，图层偏移、工作块与显示缩放不能改变弧长。插值和笔印相位沿整条路径连续。连续重复点不加印，零长度路径按点按处理。急弯和折返不允许凭空补出尖刺。

设备抬笔与程序压力分开处理。设备沿用「连续笔触」，程序压力缺省为 1，显式 0 生效。程序显式宽度或浓淡轨迹优先于该通道的压感。其余通道只在启用时乘压力，未开启时取本笔设定值。对直径 D、最小笔径 m 和压力 p，线性压力控宽求 `m + (D − m) × p`。未绑定压力时为 D。显式宽度直接取轨迹值，不被最小笔径反向放大。

可选起收长度 a、b 以弧长计，合计超过全长 L 时同比缩至 L。非零长度路径上，距起点 s 处的包络系数取 1、s/a、(L−s)/b 三者最小值，零分母项忽略。将当处宽度 w 从 `min(m,w)` 按此系数插值至 w。点按跳过包络。显式零宽不转成最小圆印。包络只作用一次，不修改透明度。旧版冻结路径不经过这一规则。

普通笔中流量控制同一笔的积累，不透明度约束该笔贡献。淡出的后半段不能擦除已经画出的前半段。分段、重放和跨块不重置覆盖。有效落笔证据包括实际作用的同色重描，不能仅凭最终颜色差或矩形推断覆盖。预测样本只能进入临时画面。

### 同面多笔和限改

同批连续、同层面、相同生效范围且没有中间读依赖的画擦可编成一个结果项，保存原输入顺序与序号。每个目标面至多一份最终像素命令。改变结构、读取结果、切换范围时保留原有顺序，不可安全表示就整批拒绝并指明拆分点。严格限改按冻结基底与整组结果之间的覆盖上限校验。沿用 I5 预乘色与透明度规则、灰度蒙版、透明锁、裁外保护和零覆盖原字节。相同限改不叠加。参考选区不成为限改。

### 版本与预算

旧几何和 `paint` v1 信封与校验原样保留。新增 `kind="paint", version=2` 信封，沿用原实例、请求、一次性通道、超时、成功或受限错误分支。只在请求与回包同版时接受。Worker、桥、宿主各自核验类型、有效值和可见规模，宿主独立核算实际展开工作量。保持 64 KiB 源码、5 秒隔离执行、1 MiB 指令、4,096 条、65,536 点、8 次填充或渐变、16 层及 16 倍画幅覆盖上限。隔离执行时限不等于整项绘制时限。

旧版 131,072 枚笔印上限不变。新版对连续线按实际展开的线段或笔印、覆盖块和峰值临时内存核算，跨段、跨层共用上限。发布前用 292 根长 448 px、宽 1 px 的细线和最坏输入固定新上限，写入该执行版本的验证器和工具说明。未定上限前仅可做有界试验。超限须报出哪一项和可行拆分位置，不能靠内部拆批绕过或静默减笔。

## api: ADD 精细绘制与任务领取

沿用「图像助手工具」「图像客户端任务」「I5 代码作画兼容与摄影师重画」。内部工具和 HTTP 均使用 JSON。沿用账号、项目、画布、文档、运行、已读详情、图层面、锁、授权及外发核验。以下增量字段禁止 null、未知键和非有限数。无新路由与列表分页。旧会话按原注册表和已签发任务执行。

### 模型输入

| 位置 | 字段 | 类型、缺省与约束 |
| --- | --- | --- |
| 两工具 | `document_id`、`based_on_revision` | 必填字符串，来自本次有效读取。修订为正十进制字符串 |
| `edit_image_doc` | `operations` | 必填 1–64 项。沿用画擦 `op=brush/erase`、已读 `id`、可选 `face` 默认 image。图像笔色 `color` 为 #RRGGBB，省略沿用本运行前景色，擦除不传。精细笔尖可选 `settings.preset`，对象含 id（round-hard 或 round-soft）与整数 version 2。`settings.size` 为 1–5000 整数直径，`opacity` 和 `flow` 仍为 0–100 整数百分比，缺省沿用该工具设置 |
| 画擦操作 | `points` 或 `samples` | 恰一组，1–16384 点。均有有限数 x、y，单位文档像素。后者可含 0–1 压力 pressure 和非递减 time。直线给两个点。不能用 line、选区或单个设置代替路径 |
| `paint_image` | `code`、`seed`、`parameters` | 仍必填，分别为同步 JS 模块、uint32、最多 32 组不重名数值参数。每组沿用 name、min、max、step、value，无参数传空数组。适配器生成内部 `params_schema` 和 `params`。可选 `layer_id` 及定位沿用原约束 |
| 新版程序 `stroke` | `brush`、`width_px`、`opacity`、`color`、`points` | 必填。hard 或 soft，直径 (0,5000]，不透明度 0–1，颜色为 24 位 sRGB 整数，非空点列每点 [x,y] 或 [x,y,pressure]。坐标沿用声明的定位，压力 0–1。可选 `flow` 为 0–1，默认 1。蒙版仅等值灰度。旧 `radius` 表达保留原语义，与 `width_px` 互斥 |
| 画擦操作或新版程序 `stroke` | `dynamics` | 可选对象，字段见下表。新版直接编辑缺省使用该运行笔刷的独立压感开关，程序新表达缺省两开关均关。旧半径表达不接收该对象 |

| `dynamics` 内可选字段 | 语义 |
| --- | --- |
| `pressure_size`、`pressure_opacity` | 仅程序笔触使用，布尔，默认 false。直接编辑沿用 `settings.pressureSize`、`settings.pressureOpacity`，不要求重复填写 |
| `min_width_px`、`start_px`、`end_px` | 数值，默认 0。最小笔径在 0 至设定全宽之间，起收长度非负。只改变几何宽度 |
| `width`、`opacity` | 可独立指定。非空数组，点为 [行程比例,值]，位置 0–1 严格递增，区间线性插值，两端之外保持最近值。宽度值 0–5000 全宽像素，不透明度值 0–1 为沿程覆盖上限且不超过本笔设定上限。轨迹点计入展开预算 |

新版注册表在受理时为新表达选择能力和版本，不要求模型管理设备。直接编辑按结构化操作和运行的笔刷设置决定。程序以本次工具定义公开的绘画环境为准，在执行代码前冻结，不靠查找 JS 字符串推测。恢复检查点使用原来的工具环境。原程序若走旧调用或旧来源始终使用旧解释。新任务可用同一新版环境中的旧半径指令，该指令仍按旧规则绘制。既有工具的参数之外不额外接受模型声明的版本、来源 ID 或根引用。

### 任务、回执及兼容

| 位置 | 增量 |
| --- | --- |
| `POST /api/v1/creative/image-jobs/claim` | 新增可选 `brush_features`，非重复的受支持能力名数组。缺省或空数组表示只执行旧任务。基础能力 `fine-v1`。沿用 session_id、kinds、image_render、scope 或 canvas_id、positioning 和原页面选区限制。所有必需能力均匹配才可领取 |
| 成功领取的 `job.input` | 新任务必有 `brush_features`，由服务端按冻结工具、执行语义或来源确定。直接编辑成组时另有 `stroke_groups` 数组，每项必有整数 `first` 与 `last`，为 operations 中有序、不重叠、零基闭区间。未分组时省略。目标与面由原操作确定。旧任务两项均缺省 |
| `POST /api/v1/creative/image-jobs/{id}/complete` | 请求沿用原租约、代次与 result 或 error。成组区间按 first 所在顺序返回一个对应面的最终像素命令，其余命令按原规则匹配。不得自行改变映射。成功仍返回 id、state 和原终态摘要 |
| 写入回执 | 直接编辑与程序写入均返回 document_id、written_revision 字符串、layer_ids 与 action_ids 字符串数组。程序另返回 layer_id。无实际变化时不造修订。错误结果沿用 success=false、code、message，能定位时附 field，按零基路径提示 |

仍为一次步骤一个任务、一次采用一个事务。文档变化按实际单元与保护证据核对。无匹配任务返回 200 `{"job":null}`。只有已知待执行任务且当前页面能力不足时才提示等待兼容页面，不能凭空队列推断故障或自动降格。30 秒租约、10 秒续租与 10 分钟总期限不变。过期代次 409 image_job_lease_lost，丢弃临时结果。未知或越权任务 404 not_found，非法领取字段 400 validation_failed。完成应答丢失只重放同一完成请求。助手参数非法或超限指出位置，冲突按原 resolution_id 处理，未确定是否写入时查原回执。

### 请求和结果示例

下列工具示例的底稿为 512 × 512，图层已读。每组独立，按请求、成功、失败顺序排列。示例采用模型可见的字段，版本选择仅在服务内部完成。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"4","operations":[{"op":"brush","id":"lyr_0123456789ABCDEFGHIJK","color":"#FFFFFF","settings":{"size":40,"opacity":100,"flow":100,"pressureSize":true,"pressureOpacity":false,"preset":{"id":"round-hard","version":2},"hardness":100},"samples":[{"x":32.5,"y":128.5,"pressure":1},{"x":480.5,"y":128.5,"pressure":0}]},{"op":"erase","id":"lyr_0123456789ABCDEFGHIJK","settings":{"size":2},"points":[{"x":100,"y":125},{"x":104,"y":129}]}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"5","layer_ids":["lyr_0123456789ABCDEFGHIJK"],"action_ids":["action_5"]}
```
```json
{"success":false,"code":"creative_tool_input_invalid","field":"operations[1].points","message":"第 2 项缺少路径。请提供 points 或 samples。整批未写入。"}
```

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"4","seed":12,"parameters":[],"code":"export default () => [{op:'stroke',brush:'hard',width_px:40,opacity:1,color:16777215,points:[[32.5,128.5],[480.5,128.5]],dynamics:{width:[[0,40],[1,0]]}}]"}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"5","layer_id":"lyr_0123456789ABCDEFGHIJL","layer_ids":["lyr_0123456789ABCDEFGHIJL"],"action_ids":["action_6"]}
```
```json
{"success":false,"code":"creative_tool_input_invalid","field":"ops[0].dynamics.width","message":"行程位置须在 0 到 1 之间并严格递增。未写入。"}
```

页面领取示例与已有任务 API 使用同一鉴权和错误信封。

```json
{"session_id":"page_a","scope":"account","kinds":["edit_image_doc","paint_image"],"image_render":"composite-v1","positioning":true,"brush_features":["fine-v1"]}
```
```json
{"job":null}
```

```json
{"error":{"code":"validation_failed","message":"brush_features 含不支持的能力。"}}
```

### 重画详情

`GET /api/v1/creative/documents/{id}/paint-source` 沿用原 revision、layer_id、face、image_render、账号权限与持有检查。新增可选查询项 `brush_features`，取逗号分隔的不重复能力名，缺省表示仅兼容旧来源。v1、v2 返回原格式。v3 按 `CreativeImagePaintDetail` 返回，新增项见「版本化的绘画来源」。无权或无对应持有返回 404 not_found，能力不足返回 426 image_reader_upgrade。只读，不改变原作品。以下示例读取单个图像面。

```http
GET /api/v1/creative/documents/cwdoc_00000000-0000-4000-8000-000000000001/paint-source?revision=5&layer_id=lyr_0123456789ABCDEFGHIJL&face=image&image_render=composite-v1&brush_features=fine-v1
```
```json
{"version":3,"brush_features":["fine-v1"],"rng_version":1,"code":"export default () => [{op:'stroke',brush:'hard',width_px:40,opacity:1,color:16777215,points:[[32.5,128.5],[480.5,128.5]],dynamics:{width:[[0,40],[1,0]]}}]","seed":12,"params_schema":{},"params":{},"initial_params":{},"brushes":[{"id":"hard","version":2,"hardness":100,"spacing":25},{"id":"soft","version":2,"hardness":0,"spacing":25}],"canvas":{"width":512,"height":512,"ppi":300,"color_space":"srgb8"},"base":{"x":0,"y":0},"clean":true,"face":"image","output_group_id":"group_6","output_key":"default","outputs":[{"key":"default","layer_id":"lyr_0123456789ABCDEFGHIJL","mask":false}]}
```
```json
{"error":{"code":"image_reader_upgrade","message":"当前页面不支持该笔尖版本，已保留成图。"}}
```

## data: ADD 版本化的绘画来源

复用「I5 助手作画来源」「图像文档客户端任务」与「I5 协同记录与临时持有」。文档修订及像素清单是已交付画面的主数据。`paint_source` 仍只有来源 ID、参数和 clean 状态。渲染队列、预览和送达摘要不替代主数据。

| 存储与读取 | 新格式和约束 |
| --- | --- |
| 既有来源定义及 `CreativeImagePaintDetail` | `version=3`。沿用代码、初始与当前参数、输出键、面、基底、覆盖和种子，`layout` 可选，缺省画幅像素。`rng_version=1` 沿用原随机序列。`brushes` 仍逐项含 id、version、hardness、spacing，精细圆笔以 hard 或 soft 的第 2 版冻结。新增必填 `brush_features` 表示该程序需要的非空执行能力集合。服务端决定，不从模型或页面回包反推 |
| 任务的 input 与 expected | 按账号、文档、运行、工具步骤锁定版本、计划和实际读写依据。服务端写入任务时校验，领取时与页面能力逐一比较，采用前复核。临时输入与候选沿用任务持有和清理规则 |

身份、历史、清理和恢复均沿用原表主键、唯一约束和事务。应用层检查版本、执行能力、输出组和面。按账号和指定修订取来源，按原始基底重画，不能在上次成图上重复叠色。组缺面、变换、手修或条件不全时按既有规则拒绝原地覆盖。手修只更新对应面的 clean 状态，不改共享定义。已有来源和历史无回填，不自动重算。保留对旧解释器与旧检查点的适配。不能安全保全来源的旧端继续受升级保护。

## api: ADD 程序笔触与试画交接

沿用「精细绘制与任务领取」的身份、权限、格式、版本、预算、错误与并发条件。页面声明 `studio-v1` 和 `fine-v1` 后可处理本节新增行为。沿用既有工具和助手发送入口，不增加列表、分页或独立 HTTP 路由。

### 借用与程序笔触

- 发送消息时 `CreativeAgentRunPayload.image_context` 可附可移除的 `brush_hint`，省略不借用。对象必含 `tool`（brush 或 erase）与 `settings`（按对应工具已解析的笔尖 ID、正整数版本、大小、硬度、间距、流量、不透明度、平滑与压感设置，单位同直接编辑）。可含 `dynamics` 及 `color`（#RRGGBB，明确带色才提供）。不接受像素、余色、路径、授权或资源地址。与 resolution_id 互斥。发送时固定，恢复不重采当前选笔。只在本次工作使用，读取和写入条件照常。
- 反向取用时，经宿主核实的来源详情或本次回执的本地展示可附 `brush_hints`，为可明确恢复的设置数组，单项同上。缺失表示没有可还原声明。按实际可用项显示，未还原的程序逻辑、笔路和额外资源不冒充完整笔刷。
- 新绘画环境向同步模块提供可选的曲线采样、弧长、切向与法向偏移、颜色插值和固定种子变化。模块仍可输出自算点列。辅助函数只返回有限的值和点列，不访问图像。重复点取最近有效切线，完全退化时保留点按，避免除零。按实际展开量计入原有全局预算。
- 新 `stroke` 可选 `aspect`（短长轴之比，0 至 1，排除 0，默认 1）、`angle_deg`（顺时针角度，默认 0）、`follow`（是否随切线转向，默认 false）。`dynamics.colors` 可选，按行程给出 [位置,24 位 sRGB 整数] 数组，位置同宽度，按通道线性插值再取整，覆盖基础色。蒙版遵守灰度约束。对应手工扁笔设置和直接编辑接受相同形状参数。借用时只传可表达的设置。程序提供的任意文字、轨迹或采样内容不能作为笔刷提示传递。

### 试画和采用

| 位置 | 字段与结果 |
| --- | --- |
| `edit_image_doc` 或 `paint_image` 请求 | 可选布尔 `trial`，默认 false，true 仅对绘制类操作生效。每次成功试画返回非空 `trial_id`、`document_id` 和字符串 `base_revision`，无 written_revision。一次试画是一份可整体采用的结果，多个独立变体各取一份 |
| `inspect_image` 请求 | 可选 `trial_id`，带上时回看该候选叠到原基底的合成。可选 `backdrop` 为 composite、light 或 dark，缺省 composite，后两项用于在独立检查底查看候选。仅与试画及 view=composite 合用。保留既有区域和实发尺寸。响应另含相同 trial_id、backdrop，rendered_revision 表示候选基底。不能将候选图片标为当前已保存的作品 |
| `edit_image_doc.operations` | 单项 `op=apply_trial` 或 `discard_trial`，仅含 op 与非空 trial_id。采用返回普通写入回执。放弃返回 trial_id 和 `discarded=true`，不改文档。手工试笔由本人直接采用或放弃，不要求经过助手 |

试画复用任务、暂存和读持有。标识绑定账号、文档、发起运行、原任务与基底，不能用来跨文档读取。仅在相应权限和原暂存有效期内可取用，活动任务沿用续持。放弃、结束或过期释放。采用时复核限制、依赖、锁、目标、来源和当前采用状态，同一事务消费一次。过期或依赖变化时返回不可采用原因，保留现稿，不能静默重绘。结果不明先查原决定。正式采用前不能进入历史、导出、正式预览或已完成修改清单。

试画请求、成功回执与过期采用示例分别如下。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"4","trial":true,"operations":[{"op":"brush","id":"lyr_0123456789ABCDEFGHIJK","settings":{"size":6},"dynamics":{"end_px":20},"points":[{"x":12,"y":50},{"x":95,"y":58}]}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","base_revision":"4","trial_id":"trial_silver"}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"4","operations":[{"op":"apply_trial","trial_id":"trial_silver"}]}
```
```json
{"success":false,"code":"creative_tool_refused","message":"试画已过期。当前作品未改动，可在当前底稿上重新试画。"}
```

## api: ADD 混合器与涂抹

手绘和助手共用下述语义。助手由 `edit_image_doc.operations` 发起，任务另需 `mixer-v1`。沿用「精细绘制与任务领取」的同一作用域、1–64 项、预算、路径、原有读写与写入回执，同样支持试画。无独立后台、路由、分页或来源快照。跨层取样仅由受信图像宿主执行，绘画代码不能读取或导出底图。

| 字段 | 类型、必填与缺省 |
| --- | --- |
| `op`、`id`、`face` | op 必填 mixer 或 smudge，id 必填为可写像素层，face 缺省 image，首版只接收 image。不能把只读关联内容、组或调整层当成普通像素层 |
| `points` 或 `samples` | 绘制时恰一组，同直接编辑坐标和压力规则。可带 `settings`、`dynamics` 控制笔尖与路径 |
| `source` | 可选 current、below 或 visible，分别为当前层、当前及以下、所有可见层。省略为 current。不得扩大取样范围 |
| `wet`、`load`、`mix`、`flow` | mixer 必填，0–100 数值百分比，依次为拾取程度、载入量、混合偏好和施色速度。界面由现用预设给出，助手可复用其值。此处 flow 是唯一流量来源，不可再传 settings.flow |
| `charge` | mixer 可选。对象仅选一种来源。`{"color":"#AADDFF"}` 使用纯色，`{"x":48,"y":36,"solid":false}` 从指定 source 装笔，x、y 为画幅内文档像素，solid 为必填布尔，true 只装纯色。省略时同批承接前笔状态，批首次为空笔 |
| `clean_after`、`reload_after` | mixer 可选布尔，默认 false。每笔完成后按选择先清理再重新加载最近明确装入的颜料。没有装笔来源时不自动取其他层。可保留余色 |
| `strength` | smudge 必填 0–100 数值百分比，控制沿路推动已有颜色的强度。不额外加载前景色，不接受 mixer 专有字段 |

助手同批连续使用同一目标与取样条件时，按笔序携色。换文档、换运行、换取样授权或新助手批次不得暗带先前样本。手绘在本工具会话保留余色，清笔和再装笔可分别手动执行。明确装色与沿途拾色均须在可读范围内，写入尊重既有选区、保护和透明锁。来源不可读拒绝整批，不能改用全图。完全透明且无颜料时返回 `changed=false` 和原因，不生成空修订。源层后续变化不重算旧笔迹。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"4","operations":[{"op":"mixer","id":"lyr_0123456789ABCDEFGHIJL","source":"below","settings":{"size":32},"wet":40,"load":0,"mix":100,"flow":20,"clean_after":true,"points":[{"x":100,"y":80},{"x":160,"y":86}]}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"5","layer_ids":["lyr_0123456789ABCDEFGHIJL"],"action_ids":["action_7"]}
```
```json
{"success":false,"code":"creative_tool_refused","message":"当前及以下的取样内容不可用。未改用其他来源，整批未写入。"}
```

## patterns: ADD 沿笔路取样

1. current 读取目标面的工作像素。below 在原树中从目标走到根，逐级排除路径上方的同级内容。visible 取全部可见合成。后两种保持组、剪贴、蒙版、调整及可见性，排除检查底、光标和选区提示。按真实分辨率、真实邻域读取，不能用缩略图或吸管平均值代替完整笔尖。
2. 每印只读前一印已完成的工作状态。整枚笔尖覆盖的块共同参与拾色，后统一落色。笔尖装入的空间色差随方向旋转。空白像素的隐藏 RGB 不参与染色。Wet 为零不新拾色。有有效拾色时 Mix 为 100% 仅使用拾取色，储色有效且 Mix 为 0% 时仅使用储色。两侧均无有效颜料就不施色。Load 控制储槽续航，Flow 控制施色速度。切块、分帧和临时预览不改变结果。
3. 试画和预测使用临时颜料状态。取消恢复原笔状态。实际提交前仅核对本次涉及的像素、位置与参与取样的合成条件。可先保守核对相关画面单元，不把无关目录改名、普通取色或从未参与取样的上层设为依赖。对跨层取样禁止透明底独立追加优化。
4. 确认后只留普通像素、必要历史与实际写入证据，不留可反向读取样本的笔刷快照或可调湿度的来源。底色变化不触发更新提示或自动重画。若在原有程序面上手修，仍按已有规则标记该面已被手修。

## data: ADD 材质笔尖及资源持有

材质笔尖是绘画输入。手绘沿用像素交付，普通重开、撤回和导出不需资源。程序重画需 `texture-v1`，复用「版本化的绘画来源」。由宿主在任务受理时解析经授权的灰度笔尖、纹理和多笔尖定义。每项冻结笔尖标识及正整数版本、纹理相位基准、实际散布参数、随机算法与种子。取样型笔尖还需固定不可变内容修订及解码方式，显示名和临时地址不作身份。

资源随同账号来源持有，按来源反查既有固定内容修订。提交时应用层确认授权、种类、版本和总量，来源与持有同事务写入。底稿复制或历史恢复仍指原版。替换素材不向旧稿传播。派生笔尖缓存可依原定义重建，缓存失效不能删除原始持有。历史及在途引用释放后才可按原规则回收。缺条件时保留成图并停用需要该定义的重画。

不增加全局画笔资产库或逐笔存档。现有内置笔尖和旧稿不回填。需新增的资源持有边及定义尺寸上限在接入前由历史恢复、实际存储和清理试验确定。不能证明可保全的资源不得标为可重画，也不能以默认圆笔代替。
