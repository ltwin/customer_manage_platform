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

沿用「精细绘制与任务领取」的身份、范围与事务规则。以下扩展程序绘画、取色、试画和按需分享。沿用图像任务与对话，无新增 HTTP 路由或题材专用工具。除明确允许的取色空点外，拒绝未知字段、null 与非有限数。历史像素无需重算。

### 能力与恢复

正常启动的服务和 worker 为新运行提供一致的工具定义，无需画笔部署开关、环境变量或账号名单。沿用 P0 实际领取规则。「精细绘制与任务领取」中携带 `brush_features` 的新任务指需要相应能力的任务，普通兼容操作不强加新要求。`GET /api/v1/creative/documents/{id}/image-jobs` 沿用文档权限。`ActiveImageJobs.jobs[]` 可含元素唯一的 `brush_features`，尚无 `layer_id` 的新建任务也适用。仅当已知排队任务与本页不兼容时提示，缺省不推断异常，运行或结束后撤下提示，不自动重发。

「连续笔触的求值」的旧预算仍用于原程序。下表只扩展带 `studio-v1` 的程序、同源试画与重画。直接画擦仍按原规则。所有输出层与蒙版合计，不能靠内部拆批绕过。

| 每次调用 | 原程序 | Studio 程序 |
| --- | ---: | ---: |
| 精细路径的总弧长（文档像素） | 262,144 | 1,048,576 |
| 展开的线段与笔印总量 | 131,072 | 524,288，单笔旧式笔印仍至多 131,072 |
| 预计覆盖面积 | 画幅 16 倍 | 画幅 32 倍 |
| 程序输出（UTF-8） | 1 MiB | 4 MiB |

仍限 64 KiB 源码、5 秒隔离执行、16 层、4,096 条指令、65,536 点（含动态节点）、8 次填充或渐变、16,384 次工作块访问、512 MiB 暂存工作预算。按实际行程、相交窗口与峰值驻留核算。柔化包括必要的邻域。分派内部拆分不重复计算原窗口访问。整批包围矩形估计值只安排调度，不再因旧的 2,147,483,648 次估值拒绝。分批仍保留笔序、覆盖、颜色、间距与收锋。全部成功后一次提交、一次撤回，不截断笔迹或降低精度。

- 复用 `brush_features`。支持本节的页面按实际加载的宿主、绘画沙箱和执行器声明 `fine-v1`、`studio-v1`、`contour-v1`。Studio 增加曲线、扁笔、沿程颜色与试画。Contour 另支持自适应曲线、笔尖轨迹、同面擦除和柔化。按完整集合匹配，拒绝未知或重复项。没有新增启用位。旧版精细任务只需原能力。直接编辑只按实际操作、有效设置和试画要求确定能力。仅附带一支笔不自动改变目标、权限或发起任务。
- 新注册表的 `paint_image` 在运行前按顺序冻结上述三项能力。原 Studio 程序仅要求前两项，不能先执行一遍猜需不需要。使用 `paint` v2 信封，P1 的隔离输入另带由宿主复制的 `brush_features`。原 P0 输入不带此扩展，旧环境不注入新函数。重画沿用 `version=3` 来源已存的能力、笔尖、种子和参数。Worker、桥与宿主按发起时的能力集合校验，回包不能自行提升版本。新页面须能按原版解释旧定义，能力缺失时保留像素并指出缺少的能力，不能按最新版本猜画。检查点按原工具注册表恢复。
- 技法资料属于可选上下文。是否加载不改变执行环境、范围、费用授权或工具可用性。不得给 `paint_image`、`edit_image_doc` 增加题材、审美评分、工作流或 Skill 必填参数。局部生成沿用相应工具的独立任务和采用契约。引导图只表达意图，不替代选区、授权或精确蒙版。

### 可选曲线辅助

`paint_image` 无必填曲线参数。同步程序可从原入参按需解构 `path`，也可只用 `params`、`random` 与自己的点列。下表仅扩展隔离环境内的纯数值函数。每个控制点为当前定位空间的有限二元点，`line` 为非空有序点列，显式 n 必须为正整数。返回的点列能直接交给 `stroke.points`，颜色、笔压和宽度仍由笔触表达。

| 调用 | 结果与约束 |
| --- | --- |
| `path.cubic([p0,p1,p2,p3], n?)` | 指定 n 时按三次贝塞尔参数等分，含首尾共 n+1 点。仅 Contour 允许省略，按两个内控制点到有限弦段的距离不超过 0.18 文档像素自适应细分。这是中心线条件 |
| `path.chain([p0,p1,p2,p3,…])` | 仅 Contour。每接一段续三个点，共用端点。允许保留锐角 |
| `path.at(line, t)` | 按折线累计弧长比例 t 取样。返回 `{point,tangent,normal}`。点沿用输入空间，两个单位方向在文档坐标系中求得，法向取 [−ty,tx] |
| `path.section(line, a, b, n, offset_px)` | 在原线弧长比例 a 到 b 间等距取 n 段，含两端。沿原线各点法向偏移有符号的文档像素，末参可省略，默认 0。0 ≤ a ≤ b ≤ 1。局部不同偏移可用 `at` 自行组合 |

画幅坐标向右、向下为正。t 在 [0,1]。归一化时先按冻结的 `reference_rect` 两轴比例求文档距离与方向，偏移后逆映回原输入空间。最终指令由宿主沿既有路径定位一次。不得按缩略图大小算笔径、重复应用图层偏移或静默夹紧越界输出。送入 `stroke` 的坐标仍须合法。

Contour 的原始曲线点列在 `at` 和 `section` 中按文档弧长插值导数求方向。复制或修改后的数组按普通点列求值。相邻重复位置不增加行程，折线顶点用进出单位方向的归一化和，完全折返取出向，首尾取可用方向。全程退化时取原点位、切向 [1,0]。退化或零长截段为一个点，按点按规则求值。截出的独立笔从自身起点计行程，需延续原色带时程序按原区间重新取值。块内拆分仍共享整笔行程。

n 和点列长度在分配前检查，单次返回不超过 65,536 点。最终指令、动态节点和实际展开量沿用整次预算，不把中间点再计作已提交指令。沿用隔离时限、确定性 `random()` 和原随机算法。偏移变化可由程序取少量随机值插值，辅助函数自身不消耗随机序列。输入非法时只回受控原因和可核实的操作路径，不透传代码、异常栈或虚构下标。双边界、分叉和前后交换由普通点列、局部笔触或已有蒙版实现，不新增持久曲线、逐笔 ID 或跨层约束。

### 形状与沿程色彩

| 位置 | 字段与语义 |
| --- | --- |
| 精细 `stroke` 顶层，直接画擦的 `settings` 及借笔设置 | 可选 `aspect` 为短轴与长轴比 (0,1]，圆笔默认 1。`angle_deg` 为有限数，长轴从画幅向右方向顺时针转动的角度，默认 0。`follow` 为布尔，默认 false，为真时在行进切向上加该角度。直接编辑省略项先沿用当前有效设置。旧 `radius` 表达不接受这些字段 |
| 精细程序 `stroke.dynamics.colors` | 可选非空 [行程比例,24 位 sRGB 整数] 数组。位置 0–1 严格递增，区间默认按通道线性插值并四舍五入，区间外保持端值。基础 `color` 仍必填，轨迹优先，省略轨迹用基础色。蒙版基础色和每个节点都须为等通道灰度。节点计入总点数 |

宽度和收锋按长轴全宽（文档像素）计算，短轴按比例缩放。朝向按同一有效路径取切向，零长度点按只用设定角度。相邻长轴按椭圆的 180° 等价方向连续过渡，圆笔不因转角改变覆盖。颜色按中心线行程求值，不依赖段号、块号、笔速或点序密度。宽度、浓淡与颜色轨迹相互独立。交叠处遵守原笔序与覆盖，不能把一笔拆成多次叠色来近似。扁笔预检按长轴覆盖保守包围，最终差异依据实际像素。

### 轮廓笔与已有像素

以下只适用于 `contour-v1` 的精细全宽指令。原 `radius` 语义不变。新建层缺省 `blend=normal`、`opacity=1`，显式非法值仍拒绝。

- 顶层可给 `hardness`（0–1）。`dynamics.hardness`、`aspect`、`angle_deg` 各为可选非空的 [行程比例, 值] 数组。比例在 0–1 严格递增，值分别为 0–1、(0,1]、−360 至 360 度。轨迹优先于常数。转向另叠加走势。`dynamics.interpolation` 默认为 `linear`，`smooth` 采用单调三次插值。色标在实际接触位置按整笔行程查值，不增加几何转折或改变透明度。
- `op=erase` 和 `op=soften` 均要求 `brush,width_px,opacity,points`，允许流量与动态，不传颜色或色标。擦除只用于像素面，锁透明时整组拒绝，蒙版改用灰度笔。柔化另需整数 `blur_px` 1–16，按前序同面预乘颜色及邻域计算，不读取其他层或改变后画的线。动态形状与柔化不授予程序读像素的能力。
- 锁透明时着色与柔化保留原 Alpha。新来源 `base.preserve_alpha` 缺省 false，重画按原约束。先画后锁、来源无法保证透明度时不允许原地重画。配对生成图层与蒙版遇到同一限改时只羽化一次，零覆盖恢复原字节。透明度始终为零时保留隐藏 RGB。已保存成图不受执行器修正影响，显式重跑早期 Contour 来源时，修正过的轮廓或交叠可能与历史像素不同。

**程序示例。** 在画幅像素空间用弧线的一段画出转向的织物亮边。受理时沿用原有 `parameters` 适配和结果格式。失败例为同一返回指令把第二个色标位置改为 0，与首项重复。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"4","seed":12,"parameters":[],"code":"export default ({path}) => { const p=path.cubic([[32,80],[95,20],[145,180],[220,80]],32); return [{op:'stroke',brush:'hard',width_px:18,aspect:0.3,angle_deg:35,follow:true,color:4080769,opacity:1,points:path.section(p,0.12,0.88,24,3),dynamics:{colors:[[0,4080769],[0.45,15595519],[1,4080769]],end_px:18}}] }"}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"5","layer_id":"lyr_0123456789ABCDEFGHIJL","layer_ids":["lyr_0123456789ABCDEFGHIJL"],"action_ids":["action_6"]}
```
```json
{"success":false,"code":"creative_tool_input_invalid","field":"ops[0].dynamics.colors","message":"色标位置须严格递增。整批未写入。"}
```

### 笔刷交接

- `CreativeAgentRunPayload.image_context.brush_hint` 可省略，省略不借用。对象含必填 `tool`（brush 或 erase）和 `settings`（该工具已解析的笔尖 ID、正整数版本、大小、硬度、间距、流量、不透明度、平滑和压感，单位同直接编辑，可含上述形状参数）。可选 `dynamics` 只传直接编辑能复用的动态，`color` 仅在明确借色时传固定值 #RRGGBB。不接受像素、余色、路径、授权或资源地址。与 `resolution_id` 互斥。发送时固定，恢复不重采当前选笔。只在本次工作使用。
- 反向使用图像领域的只读工具 `share_brush@1`。在带 `image_context` 的会话按需发现。由首批输入确定原编辑文档，不让模型指定其他文档。不读图、不画图、不创建图像任务、文档命令或预设，不要求先画一笔。普通绘制、试画、重画不收集用笔列表。
- 只收 `brushes` 数组，一次 1–8 支，数量只约束本次分享。每项必填 `name`（去首尾空白后 1–48 字，拒绝控制字符）和 `settings.size`（整数全宽 1–5,000 px）。`tool` 默认 brush，也可为 erase。默认硬圆 v2，显式柔圆未给硬度时为 0。硬度、流量、不透明度默认 100，间距 25，平滑 0，压感两路与随笔转向默认关闭。间距 1–100，其他百分数 0–100，均为整数。形状与收锋需 v2。只传手绘能调整的 `dynamics.min_width_px`（0 到全宽）、`start_px` 和 `end_px`（各 0–10,000 px）。橡皮不能带色。以程序或像素效果配近似笔时标 `approximate:true`。拒绝轨迹、色标及多余字段。
- 全部通过后，同一成功步骤发布 `CreativeAgentToolPayload`，含 `tool_key=share_brush`、`document_id`、按序的 `shared_brushes`。每项含 name、服务端补全的 `brush:CreativeBrushHint` 和可选布尔值 approximate。失败不发卡，恢复只显示原结果。创作者在原文档主动取用才切笔，默认保留前景色。可另存为当前账号、当前浏览器的本机预设。预览、保存、删除都不改图。旧版 `ImageJobComplete.brush_hints` 与 `brush_partial` 仅兼容完成和幂等重试，不再由新页采集、存为建议或自动生成预设。旧运行不强加新工具。

同一轮中可以只分享一支笔。合法请求与模型回执如下。将全宽改为 0 时返回字段错误。

```json
{"brushes":[{"name":"收锋线","settings":{"size":3,"pressureSize":true},"dynamics":{"end_px":18}}]}
```
```json
{"success":true,"shared":1}
```
```json
{"success":false,"code":"creative_tool_input_invalid","field":"brushes[0].settings.size"}
```

### 取色、进度与失败

- `edit_image_doc` 的 `sample` 按操作顺序读取。服务端冻结 `input.sample_count`（有取色时为 1–64）和纯取色时的 `samples_only:true`。只读按已读图层和冻结修订校验，不申请写入、不更新选区、上下文或历史。取到的固定色不引入刷新关系。混合批次保留实际读写顺序与手修保护。
- 末点有色时回传 `sample`（#RRGGBB）。多点另给等长 `sample_colors`，按取色次序保留重复。纯取色的空点占 null，单点为空也回数组，并附 `sample_note`。末点为空省略 sample。混合批次遇空点报 `paint_sample_empty` 和 `operations[i]`，整批不提交。新页接旧单只给旧字段，旧页只给多点末值时注明缺失，不补猜。校验计数、格式和末值，拒绝不一致的数组。
- 成功领取程序绘画或参数重画时，`job.tool_step_id` 可关联同浏览器、同账号和同一步骤的进度。代次过期丢弃。准备、绘制和上传不表示采用。前台停止本轮，后台按任务取消。进度和停止通知不授予租约，最终以服务端回执为准。无法使用本机通道时仍可看原任务状态。完成情况不明时只查原单或重放相同完成请求。
- `ImageJobComplete.error` 可带 `usage:{used,limit}` 两个正安全整数。服务端校验代码、字段及计数，真实超限时补算 `over` 和 `unit`。用户与模型可见同一原因和修正建议，不透传异常、程序或堆栈。指令和点从零编号，语法错误 `code:行:列` 从 1 开始。非有限坐标报 `paint_nonfinite`，有限越界报 `paint_coordinates`。旧 `paint_work` 仍可解释，不据旧记录扩大或收紧预算。

### 试画和采用

| 位置 | 字段与结果 |
| --- | --- |
| `edit_image_doc` 或 `paint_image` 请求 | 可选布尔 `trial`，默认 false，true 仅对绘制类操作生效。每次成功试画返回非空 `trial_id`、`document_id` 和字符串 `base_revision`，无 written_revision。一次试画是一份可整体采用的结果，多个独立变体各取一份 |
| `inspect_image` 请求 | 可选 `trial_id`，带上时回看该候选叠到原基底的合成。可选 `backdrop` 为 composite、light 或 dark，缺省 composite，后两项用于在独立检查底查看候选。仅与试画及 view=composite 合用。保留既有区域和实发尺寸。响应另含相同 trial_id、backdrop，rendered_revision 表示候选基底。不能将候选图片标为当前已保存的作品 |
| `edit_image_doc.operations` | 单项 `op=apply_trial` 或 `discard_trial`，仅含 op 与非空 trial_id。采用返回普通写入回执。放弃返回 trial_id 和 `discarded=true`，不改文档。手工试笔由本人直接采用或放弃，不要求经过助手 |

试画不与 `run_in_background=true` 合用。试画回执可列出 `target_layer_ids`。领取时编辑器可附本机草稿会话 `editor_session_id`，与页面租约及选区的 `session_id` 分开。已绑定的决定另做 `trial_ready` 就绪检查，复核已同步的手修。原草稿会话优先 3 秒，只有尚未领取、能取得原本机锁且确认无待同步草稿时才允许接手。独立就绪检查最长 45 秒，失败保留当前稿，另需授权时沿用原确认时限。未绑定时仍执行服务端复核。不能推断其他设备的离线草稿。

试画复用任务、暂存和读持有。标识绑定账号、文档、发起运行、原任务与基底，不能用来跨文档读取。仅在相应权限和原暂存有效期内可取用，活动任务沿用续持。放弃、运行结束或过期释放。等待用户挑选时按现有等待机制保持运行与持有，不为试画另设永久库。采用时核对当前有效读取、实际依赖单元、范围、锁、目标、来源和当前采用状态，同一事务消费一次。无关单元变化沿用已有并发规则，不按整份文档版本一律拒绝。采用复用看过的候选，不再执行绘画程序或生成请求。过期或依赖变化时返回不可采用原因，保留现稿，不能静默重绘。结果不明先查原决定。正式采用前不能进入历史、导出、正式预览或已完成修改清单。

试画请求、试画回执、采用请求和过期错误示例如下。采用成功沿用普通写入回执。同一操作丢失回执时查原决定，不能新建候选再画一次。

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

## api: ADD 图像滤镜与高低频分离

适用图像编辑器和内置助手。模型仍调用 `edit_image_doc` 和 `inspect_image`。沿用「图像助手工具」「精细绘制与任务领取」「程序笔触与试画交接」的有效读取、定位、范围、文档锁、试画期限、一次采用、错误与撤回。复用图像客户端任务、像素根及原生图层组，不新建 HTTP 路由、任务类型、付费服务或列表分页。普通手绘和旧程序不增加必填项。

### 输入和目标

`document_id` 和 `based_on_revision` 为必填字符串，取本次有效读取。下列操作放在 `operations`。所有数值有限，拒绝未知键、null 和冲突的参数组合。半径 `radius_px` 是原画幅像素，正数，首版目标为 0.1–250 px，步长 0.1 px，两端均可取。以十进制十分之一为单位验值，避免误拒 6.5 等合法值。越界指出字段，不替调用者截断。此为本项目范围，实测大半径后冻结。

| 操作 | 字段及约束 | 结果 |
| --- | --- | --- |
| `op=filter` | 必填已读的目标层 `id`、`filter`（`gaussian_blur` 或 `high_pass`）、`radius_px`。可选 `face` 为 `image`（默认）或 `mask`。只接受可写像素或已有可写独立蒙版 | 原位处理指定面。普通图像不带入图层样式、显示蒙版或上方调色。蒙版按原始单通道处理，不烘入浓度和羽化。只应用本次有效选区和锁 |
| `op=apply_image` | 必填目标 `id`、同文档源 `source_id`、`calculation`（`add` 或 `subtract`）。可选 `scale` 为 1–2 的数值，默认 1，`offset` 为 −255 至 255 整数，默认 0 | 目标和源都取已读的像素层图像面，按文档位置对齐。减法为目标减源。允许同一层，读写用不同缓冲。源不被顺带改写。只改非透明目标的 RGB |
| `op=stamp` | 必填 `scope`，仅 `visible` 或 `selected`。`visible` 不带 `ids`，取画幅内完整可见合成。`selected` 必填 `ids`，为 1 至当前文档层数范围内不重复的已读图层 ID 数组，按原树顺序求值。不得传输出 ID、根、删除列表、像素面或选区裁片 | 只增加一个原生像素层。全部可见取根级最上方，所选放到最近公共父级内最高所选分支之上，不能拆开剪贴链。可读锁定层能作来源，写入位置须允许新增。原有成员、蒙版、关联和显隐不变 |
| `op=frequency_separate` | `source` 可选 `layer`（默认）或 `visible`。前者必填已读源层 `id`，后者禁止携带 `id`，需要可读完整可见合成。必填 `radius_px`。可选布尔 `add_retouch` 默认 true | 一次创建新组及预定成员，原件和原有开关不变。完整输入分频，首版支持能在原位置等价接替的不透明普通层，或明确选择的不透明可见合成。无法等价接替时告知原因，不能换成其他输入。不能把局部限改冒充为整稿授权。已有限定写入时不越权建组，可直接在现有允许面做局部操作 |
| `trial` | 沿用请求顶层可选布尔，默认 false。与后台执行互斥 | 试画只返回 `trial_id`、`document_id`、`base_revision` 等原有字段。未采用前不分配可供其他编辑使用的正式结果，不发已写回执 |

普通滤镜与应用图像可沿用同一次编辑中已有的选区上下文，并按顺序作用于不同目标面。若后项读取前项结果，必须读取本批已完成的临时面。一个目标面重复写入沿用现有非笔触操作的组批边界，不能伪装成连续画擦。盖印与分频分别单项提交。盖印不复用 `merge` 的移除语义或确认。图层选择不等于像素选区。整幅结构写入遇到明确的局部限改就停止，不擅自清除限制。操作列表的项数、文档容量、覆盖和锁仍按已有约束。

### 回看、采用和版本

`inspect_image` 可选 `separation_view`，只与本次分频 `trial_id`、`view=composite` 及缺省或 `composite` 检查底同用。可选值 `original`、`low`、`high`、`recombined`，分别看冻结输入、低频工作面、高频编码和隔离组重组。省略时看候选放入原稿的完整合成。沿用普通局部坐标、缩放、实发图片及授权，显式查看分量须同时有该分量的读取和外发资格。响应回显相同 `separation_view`，缺省不返。不能显示分量时不得退为一张看似没变的合成图。

正式采用沿用 `written_revision`、`layer_ids` 和 `action_ids`。盖印成功时 `layer_ids` 仅含一个实际新增的像素层 ID，不把源层列成已修改。沿用 `trial` 和普通候选回看，可按需先试，不要求额外确认。无有效可见内容时返回 `changed=false` 及原因，不留空层或试画。只有一个可见像素层或新图与原合成看似相同时也可盖印。缺失、未获准或无效来源必须明确拒绝，不降为可见全图、不静默少盖。新操作及其候选沿用本节 `filter-v1` 的能力匹配。

分频额外返回 `separation` 对象，仅含 `group_id`、`low_id`、`high_id` 及实际创建时的 `retouch_id`，均为真实非空图层标识。`high_id` 指向可编辑的高频像素层。回执中的角色供本次交接，重命名与移动不产生长期关系。后续写入仍需满足既有最新读取条件。滤镜或应用图像无差异返回 `changed=false` 及原因，未创建操作、历史或候选。分频完成即有结构变化，即使重组没有色差也要交付完整图层。

沿用图像任务现有 `brush_features` 集合承载页面执行能力。新增独立 `filter-v1`，只要求实际执行或查看新语义的任务。使用 P1 试画时同时保留其必需集合，不能在试画、回看、就绪或恢复时丢弃过滤条件。能力不属于程序解释器或绘画来源，不能由模型设置。不新增环境开关。`ImageBrushFeature`、编辑操作、候选视图、任务输入和回执的受影响类型按 OpenAPI 及工具声明各自生成或适配。旧页仍可显示最终普通图层。旧任务保持原语义。

### 例子

下列为独立请求。首例在已读面使用高斯，随后给出成功与非法半径的响应。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"8","operations":[{"op":"filter","filter":"gaussian_blur","id":"lyr_0123456789ABCDEFGHIJK","radius_px":6.5}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"9","layer_ids":["lyr_0123456789ABCDEFGHIJK"],"action_ids":["action_9"]}
```
```json
{"success":false,"code":"creative_tool_input_invalid","field":"operations[0].radius_px","message":"半径应为 0.1 至 250 原图像素，步长 0.1。未写入。"}
```

已复制原图的工作层减去低频层，缩放 2、补偿 128，用于手工搭建的对照。成功时只返回目标层。无效来源不借用可见合成。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"8","operations":[{"op":"apply_image","id":"lyr_0123456789ABCDEFGHIJL","source_id":"lyr_0123456789ABCDEFGHIJM","calculation":"subtract","scale":2,"offset":128}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"9","layer_ids":["lyr_0123456789ABCDEFGHIJL"],"action_ids":["action_9"]}
```
```json
{"success":false,"code":"creative_tool_refused","field":"operations[0].source_id","message":"源图层当前不可用，请重新读取所需图层。目标未改动。"}
```

盖印可见与所选的两个独立请求。成功示例只包含新增层。所选缺少必要剪贴基底时可修正选层重试，不能退成合并。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"8","operations":[{"op":"stamp","scope":"visible"}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"8","operations":[{"op":"stamp","scope":"selected","ids":["lyr_0123456789ABCDEFGHIJK","lyr_0123456789ABCDEFGHIJL"]}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"9","layer_ids":["lyr_0123456789ABCDEFGHIJM"],"action_ids":["action_9"]}
```
```json
{"success":false,"code":"creative_tool_refused","field":"operations[0].ids","message":"所选剪贴层缺少原基底，请一并选择基底或明确使用盖印可见图层。未写入。"}
```

先试分频，再回看低频局部、采用和读取真实结果。回看沿用「图像助手工具」的实际图片回执并附分量名。若基底失效，则走原有冲突回执。最后一条另示仅限局部修改时申请整组分频的拒绝。

```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"8","trial":true,"operations":[{"op":"frequency_separate","id":"lyr_0123456789ABCDEFGHIJK","radius_px":8}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","base_revision":"8","trial_id":"trial_00000000-0000-4000-8000-000000000012"}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"8","view":"composite","trial_id":"trial_00000000-0000-4000-8000-000000000012","separation_view":"low","rect":{"x":64,"y":64,"width":256,"height":256},"zoom":1}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","rendered_revision":"8","view":"composite","trial_id":"trial_00000000-0000-4000-8000-000000000012","backdrop":"composite","separation_view":"low","coordinate_space":"pixel","rect":{"x":64,"y":64,"width":256,"height":256},"width":256,"height":256,"content_revision_id":"ccrv_00000000-0000-4000-8000-000000000017","image_revision_id":"ccrv_00000000-0000-4000-8000-000000000017"}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","based_on_revision":"8","operations":[{"op":"apply_trial","trial_id":"trial_00000000-0000-4000-8000-000000000012"}]}
```
```json
{"document_id":"cwdoc_00000000-0000-4000-8000-000000000001","written_revision":"9","layer_ids":["lyr_0123456789ABCDEFGHIJL","lyr_0123456789ABCDEFGHIJM","lyr_0123456789ABCDEFGHIJN","lyr_0123456789ABCDEFGHIJO"],"action_ids":["action_9"],"separation":{"group_id":"lyr_0123456789ABCDEFGHIJL","low_id":"lyr_0123456789ABCDEFGHIJM","retouch_id":"lyr_0123456789ABCDEFGHIJN","high_id":"lyr_0123456789ABCDEFGHIJO"}}
```
```json
{"success":false,"code":"creative_tool_refused","message":"本次取样是整层分频，当前只允许修改指定区域。可在已有可写层局部处理。没有新建图层。"}
```

候选过期、来源变化、目标上锁、输出不全和能力不匹配分别沿用对应错误。指明哪一步未写、何种已有条件不足，不能换来源、挪目标、把试画当正式修改或重发不明结果。重试只查原操作或按原请求幂等完成。

## patterns: ADD 邻域滤镜与分频重组

1. 从原始面或明确选定的合成读取。半径按文档像素，在预览缩放、图层偏移、工作块或导出条带上都只换算一次。同一半径的高斯、分频低通及高反差保留共享同一低通实现。已有程序 `soften` 的旧行为不改。
2. 输入冻结。工作块先扩展滤波所需邻域，水平与垂直两遍或经实证等价路径后只交付中心区。透明边按预乘颜色和 Alpha 卷积。中间量保留足够精度，不能先逐遍量化到 8 位。无隐藏 RGB 污染，透明锁保持原 Alpha 和全透明处原字节。灰度蒙版按标量处理。
3. 取样边界与写入边界分离。选区约束最终写回，不能把选区外一律当黑色，也不能越过实际可读边界。相同限改只在候选与原始像素间插值一次。重复滤镜只复用上一次成功的滤镜和参数，不记旧目标或授权。预览、取消和无变化不更新上次记录。
4. 应用图像按文档位置读取目标 A 与源 B，8 位 sRGB 各通道计算 `(A ± B) / scale + offset`，最后取整限幅。只在重叠区域按源 Alpha 混回，保留目标 Alpha。高反差保留输出以灰为中心的局部反差。分频用未截断差值联合生成可重组的普通低频和高频，不能把已经限幅的滤镜结果当成无损分量。
5. 盖印在原画幅坐标读取确认过的工作面。可见范围只取可见合成，所选范围取所选可见子树的并集，祖先与成员不重复计入，同一蒙版和剪贴覆盖只应用一次。保留透明像素的实际覆盖度，不能铺底。不得截取视口或导出再导入。按新增层校验和提交，不放宽原有合并、删除或素材写入校验。直接以可见合成分频只复用取图，不创建另一张副本。
6. 分频采用新建普通隔离组，不写原件。按冻结输入确定半径、成员和插入位置，服务端核对完整组、图层属性、各面和持有，结果一次可撤销。未修时原尺寸重组与输入每通道相同。缩略和屏幕预览另测。换源、重开和撤销不重算。旧线性光、笔迹来源与手修规则不变。

## data: ADD 材质笔尖及资源持有

材质笔尖是绘画输入。手绘沿用像素交付，普通重开、撤回和导出不需资源。程序重画需 `texture-v1`，复用「版本化的绘画来源」。由宿主在任务受理时解析经授权的灰度笔尖、纹理和多笔尖定义。每项冻结笔尖标识及正整数版本、纹理相位基准、实际散布参数、随机算法与种子。取样型笔尖还需固定不可变内容修订及解码方式，显示名和临时地址不作身份。

资源随同账号来源持有，按来源反查既有固定内容修订。提交时应用层确认授权、种类、版本和总量，来源与持有同事务写入。底稿复制或历史恢复仍指原版。替换素材不向旧稿传播。派生笔尖缓存可依原定义重建，缓存失效不能删除原始持有。历史及在途引用释放后才可按原规则回收。缺条件时保留成图并停用需要该定义的重画。

不增加全局画笔资产库或逐笔存档。现有内置笔尖和旧稿不回填。需新增的资源持有边及定义尺寸上限在接入前由历史恢复、实际存储和清理试验确定。不能证明可保全的资源不得标为可重画，也不能以默认圆笔代替。
