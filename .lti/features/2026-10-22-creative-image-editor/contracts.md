<!-- I5 扩展图像助手。已交付的共用条目基于当前项目契约增补。 -->

## architecture: MODIFY 图像文档模块

### 职责与边界
- **依赖通用文档底座**：图像文档以 `patterns: 文档类型端口`（`backend/internal/creativedocument/registry.go`）注册为 `type_key = "layered_image"`、画布节点类型 `core.layered_image`、内容类型 `layered_image`。服务端主进程（`backend/cmd/server`）与后台 worker（`backend/cmd/creative-worker`）均导入注册该包；读取、命令、修订历史、回收站与彻底删除一律走通用文档入口。
- **内容写入口隔离**：`layered_image` 在 `backend/internal/creativecontent/content.go` 列入 `restrictedKinds`，仅允许通用文档层经 `WriteDocumentAndRetain` 写入，拒绝经资产创建或画布 `replace_content` 直接提交未校验快照。
- **后端 `backend/internal/creativeimagedoc`（新包）**：
  - 图像文档快照的 schema 校验（PSD 对齐图层树、单元边界、27 种混合模式、图层/剪贴蒙版、18 种 Phase 1 调整图层参数）、单元版本与命令应用、整份与按单元恢复。
  - A2 像素分块清单校验与每版持有管理：确认 A2 专用不可变清单根引用的每个分块均存在、属于当前账号（ADR-001）、已通过结构校验；**显式分离画布可见矩形（受 I8 约束）与图层像素逻辑边界及资源上限（允许关闭「删除裁剪的像素」时保留负偏移与跨裁切边像素，但受每层最大像素包围盒与单文档分块总数上限保护）**。
  - 可选原图解码切块。编辑器负责像素基线，服务端只能发布与之完全一致的独立分块，之后仍由编辑器创建清单并提交文档命令。
  - 导出编排：支持落成画布新 `core.image` 节点，或写回来源图片节点作为可撤销新版本；计算合成指纹用于过时判断；处理文档预览图写入（不推进单元修订号）。
  - 图像助手工具的领域入口、`run-changes` 净改动与逐项恢复计算、独立 `creative_image_jobs` 客户端任务生命周期编排（I5）。
- **后端明确不职责**：
  - 图层合成、画笔/渐变/调整渲染与缩略图绘制（全部在浏览器完成，服务端不渲染）；
  - 执行助手绘画代码（在前端隔离沙箱完成）；
  - 画布节点布局与版本写入规则（统一调用 `creativecanvas` 命令层完成，对齐 `canvas-collaboration-versioning` 的写入者归属与父组扩展规则）；
  - 分块字节的对象存储、配额计费与媒体 GC 回收（归 `creativemedia` 托管，持有关系由 A2 存活边/暂存/读 pin 联合判定）。
- **依赖方向与防循环约束**：
  - `httpapi` → `creativeagent` / `creativeimagedoc`；`creativeagent` → `creativeimagedoc` → `creativedocument` / `creativecontent` / `creativemedia` / `creativestaging` / `creativecanvas`（命令层）/ `platform/store` / `platform/realtime`。
  - `creativeimagedoc` 严禁 import `gin`，`gin.Context` 不得下穿 service/repository（ADR-003）。
  - 画布读取导出图节点的过时状态时，`creativecanvas` 通过按文档 `type_key` 注册的多类型 `ExportFreshness` 端口（由 `cmd/server` 启动时分别注册 `scene` 与 `layered_image` 实现）询问来源文档，**`creativecanvas` 严禁 import `creativeimagedoc`**。
  - 客户端任务到达终态通知助手运行时，沿用单向回调端口与 `creative_agent_tool_tasks` 终态触发器，不形成 `creativeimagedoc` ↔ `creativeagent` 循环依赖。
  - `creativeimagedoc` 与既有 `creativeimageedit`（单图节点裁切/压缩，服务端 libvips）互不依赖；前端仅在图片节点「图片编辑」菜单下并列挂接入口。
- **前端 `frontend/src/creative-image/`（新目录）**：
  - 组成：全屏暗房编辑器外壳（React，锁定主定稿布局 `01`，遵循 `DESIGN.md` v6 `.cc-workspace` token、与 `WorkspacePage.tsx` 共享右侧 `AgentPanel` 三档宽度让位机制，内置本地「性能与显存档位：自动/省内存/高性能」设置）、文档状态层（快照 + outbox + 本人撤销栈 + 同修订引用保稳 + OPFS 脏砖保护）、与 UI 解耦的原生 WebGPU WGSL 光栅引擎（硬件自适应动态显存/Worker 预算器、非阻塞视口合成金字塔与 `belowCache`、跨 mip 精准失效、选区/蒙版/GPU Compute 笔触与加深减淡/18 种调整图层）、1–8 并行 Web Worker 池（无损直通 `deflate` 分块编解码与 8K 分条导出编码）、按需加载渲染端与沙箱绘画宿主（I5）。
  - 光栅引擎不依赖 React 编辑器外壳，界面仅通过命令与只读视图状态驱动引擎，确保画布页无 UI 渲染端可独立复用。
  - 画布页默认不加载光栅引擎；仅在打开全屏图像编辑器或认领到图像客户端任务（I5）时动态加载。
- **确定性合成不变量**：视口显示、画布预览图、助手回看与最终导出走同一条浏览器端原生 WebGPU WGSL Compute 合成管线；非阻塞粗 mip 兜底、合成金字塔、`belowCache` 与动态性能档位仅加速收敛，绝不改变最终合成像素；同一快照与参数下两次导出**解码后的像素逐像素一致**，随机量（如溶解混合模式）按文档像素坐标确定性哈希，不依赖时间或帧号。

### 关键数据流
- **从画布新建或从图片节点打开**：
  1. 画布 `add_node` 在同一事务内创建 `layered_image` 文档（修订 1）与 `core.layered_image` 节点；若从 `core.image` 节点发起，同时记录来源节点与源内容修订。
  2. 编辑器解码原图（方向校正、转 8 位 sRGB），在多 Worker 池内按固定 `512` 网格切块并直通 `deflate` 无损编码、计算内容哈希，上传缺失分块后经 `POST /api/v1/creative/documents/{id}/commands` 建立带 A2 清单根、位置锁定的底层像素图层。
- **像素编辑与多标签同步**：
  1. 工具（自由变换重采样、填充/渐变、GPU Compute 内置画笔/橡皮擦/加深减淡、蒙版涂抹）仅更新脏分块并本地落盘 OPFS，同步触发脏区与受影响上级 mip/上层依赖缓存失效。
  2. 多 Worker 池后台异步无损编码脏分块并计算哈希，先上传服务端缺失的分块，再由 outbox 提交带新 A2 不可变清单根引用的文档命令产生新修订（保证文档快照远低于 `512 KiB` 上限），同事务完成每版 GC 持有交接，全程不阻塞下一笔输入。
  3. 数据库 `creative_documents` 触发器经 `api: 画布实时失效通知流`（空闲心跳静默，空载荷 `invalidate`）唤醒其他标签页；接收端依据本机已知修订，通过分页 `since_revision`、`GET /revisions/{rev}?units=...` 及清单根哈希差集增量收敛（正确处理 `removed`、`annotated`、整份恢复 `*` 与同修订引用保稳）。
- **参数编辑（图层属性、混合模式、锁定、18 种调整图层参数、蒙版参数、图层纯平移）**：outbox 直接提交轻量 JSON 命令，不上传像素分块；GPU 合成器基于 `belowCache` 无阻塞实时刷新视口。
- **预览图**：保存后空闲时渲染缩小图（长边约 2048），附带实际渲染修订/指纹经暂存上传写入文档，不推进单元修订号；服务端拒绝落后修订晚到覆盖，预览写回不循环触发新的预览生成；画布 `core.layered_image` 节点展示该预览图。
- **导出与过时检测**：
  1. 编辑器按最大 `4096×64` 条带通过同一合成管线离线渲染 8K 整图并 256 B 对齐回读，Worker 拼接编码（PNG / 显式铺底 JPEG / 魔数核验 WebP），经全链路推广后的图像大导出暂存通道上传（覆盖 capabilities、创建、worker 校验、带作用域暂存锁与采用，`320 MiB` 上限；超限或编码器 OOM 时销毁临时资源、保留修订与脏块并提供降分辨率/JPEG/WebP 重试）。
  2. 导出接口经 `creativecanvas` 命令层在文档节点旁新建 `core.image` 节点，或基于冻结来源版本向来源 `core.image` 节点追加可撤销新版本（写回成功后更新本页基线以支持连续写回），并写入推广后的 `based_on`（指纹按实际渲染修订计算）。
  3. 读取画布时，`creativecanvas` 经多类型 `ExportFreshness` 端口比对当前文档合成指纹计算 `current` / `stale` / `unavailable`。
- **AI Native 助手协同（I5）**：
  1. 读取与轻量参数编辑（图层属性/结构、蒙版参数、18 种调整图层、图层纯平移）在派发事务内复核 `data: 账号外发同意` 与读取基线，直接走 `creativeimagedoc` 领域入口。
  2. 需要像素合成、重采样或执行绘画代码的操作（`edit_image_doc` 的像素分支、`paint_image`、`transform_image_layer`[缩放/旋转]、`inspect_image`、`export_image`）经独立 `creative_image_jobs` 与 `creative_agent_tool_tasks` 派发至渲染端（与场景共用前端单调度循环按类型动态加载光栅引擎；打开的编辑器优先，否则画布页按需加载）；绘画代码在隔离沙箱经独立 `paint` 协议产出结构化绘制指令，经宿主专用 schema 校验后由画笔引擎渲染并保留代码/参数/`initial_params` 供重画；缩放旋转沿用 I1 原始清单及可逆采样，完成事务校验画布、属性、蒙版依赖与 `layer:<id>:pixels` 单元版本防止覆盖并发手绘笔触。
  3. 终态结果原子回写并驱动前台同事务续跑或后台完成通知；摄影师通过扩展后的 `GET /api/v1/creative/documents/{id}/run-changes` 查看本轮改动清单并执行逐项恢复、同视口「对比改前」或整轮撤回。

## data: MODIFY 图像文档

`layered_image` 为受控内容类型，经通用文档端口写入。8 位 sRGB 快照记录画布尺寸、图层树、各面的 A2 不可变清单根、单位版本与图层像素逻辑包围盒。裁切保留像素时允许负偏移。以图层/蒙版面为最终版本校验单元，含 meta 单元总数至多 4096；序列化快照至多 512 KiB（20 层+20 蒙版实测根载荷约 3.6 KB）。每版独立持有引用，历史恢复读取指定版本的原根，不调用通用内容修订的 display 查询。手绘笔迹保存为像素。I5 的助手生成图层另随绘画源码冻结所用画笔定义副本和版本，大段源码单独存不可变根。

像素层的 `transform_source` 保存不可变 RGBA8 源清单、源边界、横纵缩放和弧度。带 `sampling` 的新修订以源根和参数确定显示像素，图层主根复用源根。采样坐标冻结确认时的源偏移和旋转前的目标左上角，图层偏移及显示包围盒决定在文档中的位置。每版仅持有一次该源清单，显示结果按需渲染。可见层的采样参数计入导出指纹。无 sampling 的历史层继续读取已有的显示清单。访问含新表示的版本需要声明读取能力，旧页面遇到时提示刷新，保留已有草稿。

### I2 图层、蒙版和剪贴

图像模块在通用文档修订的 `layered_image` JSON 里维护以下主数据。依据 `CreativeImageLayer`、`CreativeImageMask` 和 `CreativeImageManifest` 解读。身份沿用账号内的文档、修订与 `lyr_` 图层 ID。层级顺序由 `layers` 持有。无新增表或后台回填。

| 层属性 | 表示与缺省 | 保存及应用规则 |
|---|---|---|
| `locked_transparency`、`locked_pixels` | 可选布尔，各自缺省为 false，不接受 null | 限像素层。前者限制填色改变 alpha，后者禁止写图像面。两者都允许独立编辑蒙版。位置锁及全锁仍有效。 |
| `clipped` | 可选布尔，缺省为 false，不接受 null | 在同一父级按 `order` 从小到大自底向上合成。连续剪贴层共享下方最近的非剪贴兄弟为基底，不跨组、不因隐藏而另寻基底。最底层不可剪贴。 |
| `mask` | 可省略，存在时为对象 | 像素层、组或调整层各至多一个。`enabled` 为布尔，`density` 为 0–1，`feather` 为 0–250 文档像素，`default_fill` 为 `white` 或 `black`。四项必填且非空，创建默认启用、满浓度、零羽化。仅在创建时确定默认色。 |
| `mask.manifest_root_id` | 可省略的非空 A2 根 ID | 只引用当前账号已校验的 `r8` 清单，独立于 `rgba8` 图像。缺根表示全默认色，缺块和边界外采样也取默认色。根的边界按图层局部像素解释，叠加该层偏移得到文档坐标。 |

`layer:<id>` 保存各锁、剪贴及蒙版存在性和参数，`layer:<id>:mask` 仅在有蒙版时存在，保存根引用，均匀蒙版也有该单元。像素单元不变。读取增量时以属性恢复蒙版外形后再合入根，空根回执清除旧根，删除单元清除旧蒙版。服务端按最终树校验引用、归属、类型与资源限制。历史、读保护、回收站和清理沿用「像素分块」。临时选区、蚂蚁线、编辑目标、渐变手柄均不入快照。填色写入目标面，首次实际改变参数化图层的图像像素时用显示栅格替换源参数，保留裁外像素和旧版源根。只改蒙版不改图像源。

合成指纹覆盖可见剪贴关系及有效蒙版的根、默认色、浓度、羽化和空间位置。隐藏基底不能让剪贴层独立显现。锁开关、工具状态、选区和禁用蒙版内部编辑不改变合成指纹。旧层缺省值保持既有编码和指纹，避免全部旧导出被标过时。

### I3 手绘笔迹与内置画笔版本

内置计算笔尖由前端随版本分发。首批为 `round-soft` 与 `round-hard`，各自从正整数版本 1 开始。预设以稳定标识和版本共同标识，显示名与列表顺序不参与识别。影响同一输入像素结果的笔尖、动态默认值或计算规则变更须升版，不能用同名新版解释已冻结的旧定义。按下时固定本笔的预设版本和实际参数。采样笔尖留作后续扩展，未知类型或版本不能静默替换。

手绘只通过已有图像面或蒙版面保存最终分块。预设、轨迹、预测点、压力和工具设置均不进文档修订，不引入表、字段、命令或历史回填。重开、撤销、导出直接读取对应版本的像素，升级预设不改变旧图或导出指纹。I5 的重画协议另行交付。

### I4 调整图层

这是修订中的主数据。沿用 `schema_version: 1`，以读取能力区分新增语义。一个调整层仍是同一棵树上的一个 `CreativeImageLayer`，`kind` 为 `adjustment`，必传且仅此种类允许 `adjustment`。保留有序同级关系及图层通用必填字段。只允许组拥有子层。新层的 `pixel_bounds` 四项为 0，整个生命周期保持为 0。禁止图像根、变换源、透明度锁和像素锁。偏移初始为 0，只定位可选蒙版，沿用裁切时的原点迁移。全锁保护参数和蒙版，位置锁不妨碍调色。允许 27 种图层混合模式，不允许穿透模式。

`adjustment` 是闭合对象，必填 `type`、`version`（整数 1）及 `settings`（下表对应完整对象）。键区分大小写，除明确可选的扩展项外，所有嵌套字段必传，禁止 null、额外字段、未知类型和未知版本。下列数值均为整数，缺省值指编辑器新建和重置时显式写出的值。版本固定参数解释、运算顺序和曲线插值规则，改变已存图像解释须保留旧实现并升级版本和读取能力。

| type | settings 与范围 | 初始值 |
|---|---|---|
| `curves` | `rgb`、`red`、`green`、`blue` 各为 2–16 个 `[输入,输出]`。每项 0–255，输入严格递增，首尾输入分别为 0 与 255。输出允许反向 | 每通道 `[[0,0],[255,255]]` |
| `levels` | 同名四通道，各为 `[输入黑点,伽马百分值,输入白点,输出黑点,输出白点]`。黑白点 0–255，输入黑点小于输入白点。输出可相等或反向。伽马百分值 10–999，100 表示 1.00 | 每通道 `[0,100,255,0,255]` |
| `hue_saturation` | `master`、`reds`、`yellows`、`greens`、`cyans`、`blues`、`magentas` 各为 `[色相角度,饱和度,明度]`，分别为 −180 至 180、−100 至 100、−100 至 100。六个色域固定 | 每组 `[0,0,0]` |
| `brightness_contrast` | `brightness` 为 −150 至 150，`contrast` 为 −50 至 100，采用非旧版算法 | 两项均为 0 |
| `color_balance` | `shadows`、`midtones`、`highlights` 各为 `[青至红,洋红至绿,黄至蓝]`，每项 −100 至 100。另含布尔 `preserve_luminosity` | 每组 `[0,0,0]`，保持明度为 true |

扩展参数沿用版本 1，读取和写入需具备 `adjustments-v2`。具体字段约束见 `api/openapi.yaml` 的 `CreativeImageAdjustment`。颜色值为 24 位 sRGB 整数。

- `brightness_contrast` 可增加 `temperature`、`tint`、`saturation`，各 −100 至 100，缺省为 0。`hue_saturation` 可增加 `colorize` 三元组，色相 0 至 359、饱和度 0 至 100、明度 −100 至 100。省略时保留原分色行为。
- 新增曝光度 `exposure`、颜色与自然饱和度 `vibrance`、清晰度与去雾 `clarity_dehaze`、颗粒 `grain`、黑白 `black_white`、照片滤镜 `photo_filter`、可选颜色 `selective_color`、通道混合器 `channel_mixer`、颜色查找 `color_lookup`、渐变映射 `gradient_map`、反相 `invert`、色调分离 `posterize` 和阈值 `threshold`。
- `clarity_dehaze` 的锐度 `sharpness`、锐化蒙版 `masking` 均可省略，取值 0 至 100，缺省为 0。蒙版仅约束锐化，预览不进文档。通道混合器可选 `gray` 单独保存单色输出，缺省时沿用红色通道。渐变映射含 2 至 16 个位置严格递增的色标，位置 0 至 100，两端外延用最近色。颜色查找只存空表或按红色优先排列的 17³ 个颜色值及强度，不存本机文件路径。

仅使用 `layer:<id>` 保存上述参数。没有 `:pixels` 单元。至多一个 I2 蒙版，根仍只归 `:mask` 单元。新增、删除、复制、改变剪贴或蒙版存在性按 I2 推进集合。普通调整读取本层所在合成上下文的下方结果。剪贴调整读取同级基底及在它与本层之间已合成的剪贴内容，保留基底覆盖度。调整层可以被剪贴，但自身不提供基底，禁止把剪贴链挂在未剪贴的调整层上，不可静默跳过它寻找更低的基底。空背景合法且保持透明。

沿用可见层导出指纹，计入调整类型、版本及完整规范化参数，保留蒙版、层序与剪贴关系。隐藏层或隐藏祖先下的调参不改变指纹。无调整层的旧序列化及指纹保持不变。直方图、曲线查找表、手势预览和缓存均可重建，不进修订、导出指纹或分块持有表。删除及历史回收只涉及已有蒙版引用，无新表、回填或像素复制。

### I5 助手作画来源

像素层及其蒙版分别新增可选 paint_source。各随对应 layer:<id>:pixels 或 layer:<id>:mask 单元，含 source_id、params、clean。source_id 指向同账号唯一的不可变 creative_image_paint_sources 行。params 是当前生效的参数对象，clean 是服务端维护的布尔值，表明仍可按原基底替换生成结果。新建来源、修改参数和对应结果必须同修订写入。重画只换参数和像素，保留最初的来源。手工改像素、改变采样网格或破坏性合并不得继续标记可原地重画。仍有原层时保留来源供另建层，合并生成的普通层不继承来源。移除图层后仅历史版本持有。无来源的历史文档含义不变。

PostgreSQL 主数据按 (account_id,id) 定位，带 document_id、协议版本 1、随机种子 seed、伪随机算法及版本 rng_version、UTF-8 源码与服务端算出的 SHA-256、参数定义、initial_params、冻结画笔定义及版本、画布和首次绘制前的基底位置与可选 RGBA 清单。空白基底不持有像素。原有像素层从该基底合成，不以上次生成结果叠加。参数和画笔按沙箱契约校验。源码不进入 512 KiB 快照、普通图层列表和模型上下文。服务端按账号、文档、修订、层核对持有关系后才允许编辑器读详情。

代码绘画来源按 output_key 和 face（image 或 mask）分别保存。图像面沿用 paint_source，蒙版可携带独立的 paint_source，随蒙版单元写入与恢复。分别冻结该面初始基底（含蒙版默认色）、参数、种子、坐标和真实生效的羽化覆盖。仅在选择限定了可重画产物时，把实际作用范围作为不可编辑的来源依赖转持有，不能从中恢复会话选区或跨运行引用。活动选区和临时输入照常释放。若摄影师不允许保留该依据，采用静态结果并在采用前提示不可调参重画。

每版提交时在同一事务登记 (account_id,document_id,revision,layer_id,face) 唯一的来源持有和基底、覆盖度清单持有，按来源反查建索引。基底计入既有资源上限。复制、撤销和历史恢复沿用不可变根，禁止外部传任意 source_id。清理版本或彻底删除后仅移除对应持有，最后一条持有及在途引用消失才回收来源及其基底，清单按原 GC 规则处理。加载和导出直接使用已保存的像素，禁止自动重跑源码。

### I5 协同记录与临时持有

通用文档修订和不可变清单仍是画面事实。新增 PostgreSQL 记录，均按账号隔离。下列主键、唯一键、引用和查询一律带 account_id。通用单元数和快照上限不变。旧版本无需回填。

| 记录 | 主键与查询 | 权威事实和生命周期 |
|---|---|---|
| creative_image_actions | document_id、revision、ordinal，按 run_id 和原 action_id 索引。action_id 唯一 | 与文档写入同事务追加。记录操作者、会话或运行、步骤、操作 ID、类型、前后版本、目标及操作组、被撤回或重新应用的键、授权与来源。以实际写入确定作者，无法归因的旧版本和整份恢复形成保守边界。随文档历史持有，彻底删除清理 |
| creative_image_collaboration_events | document_id、seq，操作幂等键唯一 | 文档锁内分配递增序号，覆盖编辑、冲突、保留、撤回、重新应用、解决及封闭运行。每次有效决定只发一条事件，引用对应动作和实际修订。仅改变决定不生成空像素修订。历史缺口须返回重新读取标志 |
| creative_image_edit_inputs | id，按 document_id、过期时间索引 | 账号、项目、画布、文档、运行或待发送会话、用途、修订、画幅、目标、清单根或不可变资源引用、到期时间。选择覆盖度按 R8 暂存。仅显式共享，发送后绑定运行，关闭未发送草稿、取消或任务结束后释放，无占用 30 分钟到期。活动任务以租约续持。禁止作为永久选区或跨运行使用 |
| creative_image_resolutions | id，按 document_id、状态、过期时间索引 | 冲突原操作、目标、实际依赖、头版本、候选及差异引用、当前状态、发起者、可选授权的账号/受托运行/范围/策略/截止时间与消费回执。授权限本次且最长 10 分钟，修改范围需重新确认。未决候选持有至解决、放弃或到期，过期需重建，不能删除本地草稿 |

动作包含规范化字段、读依赖（目标、版本、范围及取样来源）、写入范围与历史指针。可选 evidence_id 指向同账号、同文档、同操作、不可变且按历史持有的压缩证据。按面和局部分块存有效写覆盖的位图或游程，整块覆盖用标记，读取范围可保守扩大。覆盖包含实际有作用但颜色没变的像素。只有差异不足以表达意图时才额外保留覆盖。证据不能缩小服务端从真实前后值或操作推得的范围。无可靠细节时保护整块、整面或关联结构，禁止凭最终值无差自动删改。大范围变更用清单差集按需重建，禁止逐像素永久版本表。作画、任务、输入、冲突和本地另存均使用现有清单校验、暂存和读 pin 交接。先释放持有再由原 GC 复核，过期、取消和永久删除均需覆盖。拒绝只凭历史最终值推断「没人写过」。

## data: ADD 像素分块

采用 A2 专表不可变分块清单。以账号、直通像素哈希、像素格式及实际宽高识别分块；RGBA8 或单通道蒙版，边长默认 512，边缘瓦片按实长，采用无损直通 `deflate` 编码（严禁经 Canvas2D 预乘 alpha）。清单为行优先不可变映射并保留逻辑边界。每版的账号/文档/修订/面到清单的边，与文档提交同事务建立。暂存过期前可重试；回收站保留全历史，purge 删除该文档的边。GC 从存活边、暂存与读 pin 复查实际持有，删除对象确认后仅释放一次配额。共享哈希的历史与文档不得重复入账，且严格遵守 ADR-001 账号隔离。

## api: MODIFY 图像文档命令

沿用文档 commands 的幂等操作信封、操作者归属与预期单元版本。提交前校验账号、像素边界、已验证 A2 清单根与图层数，先取账号写屏障再锁文档及候选。单脏块保存提交新清单根。成功时创建修订并交接暂存，409 或限额失败整体回滚，返回可重试的冲突单元或上限；1 MiB 请求限制继续生效。跨标签根据 since_revision、变动面与根哈希差集重读，旧版恢复与正常写入使用同一持有流程。

`add_layers`、`set_layer_pixels` 与像素单元回执支持上述可选源图。源、参数和显示结果属于同一 `layer:<id>:pixels` 单元，提交时校验两份清单。替换像素时省略来源会清除旧关联，撤销和历史恢复切回整组引用。

### I2 编辑图像和蒙版

沿用「提交文档命令」的 `POST /api/v1/creative/documents/{id}/commands`、账号范围、`manual_write`、幂等键、修订号字符串、成功回执和错误信封。无新端点。下表是 `payload.operations[]` 的增量。`id` 均指已有图层，除明确允许删除外不接受 null。未出现的补丁字段保持原值，拒绝未知字段。

| 操作 | 请求与约束 | 预期单元与结果 |
|---|---|---|
| `add_layers`、`update_layers` | `layers[]` 中可带「图像文档」的三项布尔值。新层可带完整蒙版。已有层可带非空 `mask_properties` 补丁，限已有蒙版的 `enabled`、`density`、`feather`，不得夹带根或默认色 | 添加检查集合。补丁检查并推进该层属性。新增剪贴层，以及改变剪贴标记或顺序时，检查并推进 `layers`，避免其他标签沿旧关系剪错基底。 |
| `add_layers`、`duplicate_layers`、`remove_layers` | 可附 `placements[]`，用一次命令调整存续成员的位置。添加或复制先调整再插入，移除先删除再调整。每项只允许 `id`、`parent_id`、`order`，三者必传。根级显式用 `parent_id: null`，其余指向组。顺序为非负整数，允许 0，拒绝 null。与 `reparent_layers.layers[]` 的定位要求一致。复制目标的定位字段相同，另须提供 `source_id`。 | 原有预期单元不变，集合 `layers` 只推进一次。拒绝重复、已删除、全锁或位置锁定的移动目标。以完成操作后的整棵树检查父级、循环、同级顺序和剪贴基底，失败不写入部分修订。撤销恢复存续成员的父级与顺序。 |
| `set_layer_mask` | 必传 `id`、`mask`。完整对象创建或整体替换，显式 null 移除。I2 编辑器只在创建、移除、恢复完整蒙版时使用 | 检查该层属性及已有蒙版面。存在性变化时一并检查并推进集合 `layers`，属性、蒙版单元按实际变化新增、修改或移除。 |
| `set_mask_pixels` | 必传 `id`、`manifest_root_id`。仅限已有蒙版。非空字符串写入 `r8` 根，空串清回默认色，不能替换属性 | 检查蒙版面和定位依赖，仅推进蒙版面。 |
| `set_layer_pixels` | I2 填充、油漆桶或渐变沿用 `id`、`pixel_bounds` 和 `manifest_root_id`，不传 `transform_source` | 检查图像面和定位依赖，仅推进图像面。编辑器在透明锁时保留每一像素的 alpha。服务端按锁、操作和根类型校验，不执行像素渲染或逐点比对。 |

位置补丁与新增、删除或复制属于同一历史步骤。无补丁时沿用原有命令。先升级服务端再发布发送补丁的编辑器，旧服务端拒绝未知字段时客户端保留操作供恢复，不能去掉补丁后单独重试成员变更。

I2 由画布定位产生的像素写入及从选区建蒙版，以 `canvas`、对应 `layer:<id>` 的版本为定位依赖。声明 `masks-v1` 或更高能力的两种写面和创建蒙版请求都附带这些预期，服务端显式纳入 `Touched`。按批前快照分别收集读依赖和实际写入。两者的并集每个键只交给通用层一次。依赖与同批写入重合时只按一次写入检查，纯读取不推进修订号，重复实际写同一单元仍拒绝。整批校验，不允许利用组合命令绕过锁或制造无基底剪贴层。全锁下须先解锁，像素锁拒绝换图像面。删除、重排、合并或局部恢复会形成非法树时整批拒绝，编辑器提前提示先解除相关剪贴。参数调整不重传像素。两种面各自沿用查缺、暂存、创建清单、交接与超时回收。

按单元恢复沿用「提交文档命令」。若新旧蒙版存在性或默认色不同，必须在同一 `restore_units` 中指明图层属性与蒙版面并检查两者的预期版本，缺失单元预期为 null。存在性变化还须检查并推进 `layers`。仅恢复同默认色的参数可保留当前根。局部恢复不能绕过锁，恢复剪贴关系也要检查并推进 `layers`。整份恢复仍按文档修订号校验。

### 兼容与失败

读取文档、读取旧版与单元、提交命令、预览和导出沿用可选查询参数 `image_render`。`masks-v1` 包含 `affine-v1`。无声明的页面仍受旧采样能力检查。涉及蒙版、新锁或剪贴的修订至少要求 `masks-v1`，包含命令当前版本、恢复或写入结果及实际渲染版本。能力不足返回 426 `image_reader_upgrade`，保留草稿并提示刷新。旧版无新增语义的文档仍可按原能力访问。先升级服务端，撤回新客户端时保留兼容读取和写入保护。新数据存在后不可回退到会丢弃未知字段的服务端。

缺项、无目标、非法参数、锁冲突或非法层级返回 400 `validation_failed`。账号隔离、根校验和大小限制沿用图像文档与分块原规则。已通过结构校验的版本冲突返回 409 `creative_document_conflict`。失败均不产生部分修订。重试同一操作复用幂等键。

### 调用示例

在已有蒙版上调低浓度，保持原根。

```http
POST /api/v1/creative/documents/cwdoc_0f8e2a6c-1d3b-4e5f-9a7b-2c4d6e8f0a1b/commands?image_render=masks-v1
Authorization: Bearer <token>
Idempotency-Key: 4027c0d2-ac70-4825-8bea-328c73907b35
Content-Type: application/json

{"operation_id":"4027c0d2-ac70-4825-8bea-328c73907b35","client_created_at":"2026-12-14T09:00:00Z","payload":{"expected":{"layer:lyr_0123456789ABCDEFGHIJK":"8"},"operations":[{"op":"update_layers","layers":[{"id":"lyr_0123456789ABCDEFGHIJK","mask_properties":{"density":0.65}}]}]}}
```

成功返回 200。

```json
{"revision":"9","changed_units":["layer:lyr_0123456789ABCDEFGHIJK"],"annotated_units":[],"removed_units":[],"reset_required":false}
```

若另一标签已将属性推进到修订 10，首次提交上述请求返回 409。

```json
{"error":{"code":"creative_document_conflict","message":"文档已被修改","details":{"conflicts":[{"unit":"layer:lyr_0123456789ABCDEFGHIJK","expected_rev":"8","current_rev":"10"}]}}}
```

### I4 调整层读写

沿用上文的文档命令入口、身份校验、权限、操作信封、账号隔离和幂等键。新增 `image_render=adjustments-v1`，继承 `masks-v1` 的全部读取与写面依赖。`image_render=adjustments-v2` 继承 v1，13 种扩展调整以及携带扩展参数的原有类型要求 v2。原有五种的基础对象仍允许 v1。按「图像文档」的调整参数表和扩展约束严格校验每层及其最终关系。旧页面仍能读写原先支持的文档。即使调整层隐藏，读取含它的当前修订、历史或局部单元，或以它为命令当前版本、恢复来源、操作结果、预览和导出的实际渲染版本，均要求新能力。能力不足按原规则返回 426 `image_reader_upgrade`，刷新前保留草稿。旧命令不得靠删层绕过检查。

| 操作 | 请求 | 校验和结果 |
|---|---|---|
| `add_layers` | `layers[]` 中传完整调整层，含 `adjustment`，可一并传 `mask`。新 ID 遵守既有规则 | 检查批前 `layers` 及实际受影响的已有单元。新增带蒙版的调整层还检查批前 `canvas` 以防裁切后错位。新增属性及可选蒙版单元，集合只推进一次。无选区时白色蒙版无需上传。非均匀蒙版沿用 A2 校验和持有 |
| `update_layers` | `layers[]` 中按 `id` 传完整 `adjustment` 替换，类型和版本不变。省略保持原值，显式 null 非法 | 仅改参数时预期与写入均为该层属性。允许同一补丁修改普通属性，切换剪贴仍依赖集合。不同蒙版根的独立笔迹可以并存。没有蒙版时不能写其根 |
| 复制、排序、删除、恢复 | 复用已有命令和 `restore_units`、`restore` | 复制分配新 ID 并独立保留设置。复制调整层时检查批前集合、源属性和已有的源蒙版面，有蒙版时也检查画布。纯读不推进版本。禁止同批修改该源再复制。仅恢复属性时保留当前蒙版根，存在性和默认色遵守 I2 配对。禁止用属性恢复跨层种类或调整类型。结构修改逐步校验完整剪贴链 |

新增调整时的依赖同样约束重做、恢复本地草稿及冲突副本。对保留且仍被剪贴的调整层，删除、移动、重排、插入、修改剪贴关系与局部恢复须比较操作前后的基底 ID。基底不同即拒绝，要求先显式释放相关剪贴，不能因新基底合法就自动转移。整份恢复按所选修订的完整树校验。

不新增参数端点。调整层不接受图像面写入。非调整层携带调整对象、类型或版本不符、形状不完整、数值越界、违反锁或剪贴关系均返回 400 `validation_failed`，批次零写入。版本冲突沿用 409，不能自动覆盖。参数写入不创建像素清单。先部署能理解并保护此表示的服务端，再启用新编辑器。已有新文档后回滚保留读取保护，不能回退到会吞掉调整对象的实现。

仅修改已有亮度与对比度层的完整请求如下。

```http
POST /api/v1/creative/documents/cwdoc_0f8e2a6c-1d3b-4e5f-9a7b-2c4d6e8f0a1b/commands?image_render=adjustments-v1
Authorization: Bearer <token>
Idempotency-Key: f7c36fc0-2dd9-4ea0-b1d7-8a1c416c4571
Content-Type: application/json

{"operation_id":"f7c36fc0-2dd9-4ea0-b1d7-8a1c416c4571","client_created_at":"2026-12-16T02:45:00Z","payload":{"expected":{"layer:lyr_0123456789ABCDEFGHIJK":"8"},"operations":[{"op":"update_layers","layers":[{"id":"lyr_0123456789ABCDEFGHIJK","adjustment":{"type":"brightness_contrast","version":1,"settings":{"brightness":12,"contrast":21}}}]}]}}
```

成功返回 200。

```json
{"revision":"9","changed_units":["layer:lyr_0123456789ABCDEFGHIJK"],"annotated_units":[],"removed_units":[],"reset_required":false}
```

若提交时该层属性已推进到修订 10，则返回 409。

```json
{"error":{"code":"creative_document_conflict","message":"文档已被修改","details":{"conflicts":[{"unit":"layer:lyr_0123456789ABCDEFGHIJK","expected_rev":"8","current_rev":"10"}]}}}
```

### I5 写入证据

新页面在操作信封的图像专属操作内可附 evidence_id。它来自下文 image-inputs 的 evidence 用途，服务端将压缩覆盖、读依赖和原版本与真实写入核对。普通文档命令的 expected 保持原样。无像素差但存在明确人工覆盖时，POST /api/v1/creative/documents/{id}/image-protections，沿用 manual_write、操作信封和原操作的幂等身份。payload 如 {"revision":"9","layer_id":"lyr_0123456789ABCDEFGHIJK","face":"image","evidence_id":"input_cover"}。四项必填，face 为 image 或 mask。账号、文档、版本和目标核对通过后，锁内只追加保护事件，返回 200 {"seq":"23","revision":"9"}，无空修订。过期或重叠返回 409 image_resolution_stale，需重读或恢复。保护与图像写入互斥结算，重复请求只给原回执。

### I5 代码作画兼容与摄影师重画

image_render=paint-v1 继承 adjustments-v2。含来源的当前、历史、局部读取和写入、恢复、预览、导出均检查能力，旧页面返回 426 image_reader_upgrade 并保留草稿。不含来源时照旧。旧命令不能注入来源。普通像素命令由服务端同步维护 clean。改变画布规格、基底定位或手绘后，原地重画须拒绝，面板提供另建层并保留原层。

- GET /api/v1/creative/documents/{id}/paint-source?revision=8&layer_id=lyr_0123456789ABCDEFGHIJK&image_render=paint-v1。三个查询项必填，可选 face 默认 image，mask 读取蒙版来源。修订号为正十进制字符串。沿用文档读取和展示权限，返回 200，字段如 {"face":"image","output_key":"default","code":"export default () => [{op:'fill',color:16777215,opacity:1}]","seed":42,"rng_version":1,"canvas":{"width":800,"height":600},"base":{"x":0,"y":0},"params_schema":{},"params":{},"initial_params":{},"brushes":[],"version":1,"clean":true}，源码只读。canvas 为初始画幅，base.x、base.y 为原始图层偏移（整数像素），非空基底另含 manifest_root_id、pixel_bounds，按本版持有和既有分块票据读取。蒙版基底声明 default，若有范围限制另返 coverage_root_id 与原始坐标。仅可信渲染端持有该引用，绘画 Worker 只得到初始画幅等非像素输入。无权读取或持有不匹配返回 404 not_found。
- 摄影师调参由本地同一隔离宿主执行，候选按普通图像上传流程提交。沿用 commands 写入信封、manual_write 和 expected 校验。新增操作示例 {"op":"repaint_layer","id":"lyr_0123456789ABCDEFGHIJK","params":{"gain":0.4},"manifest_root_id":"image_manifest_example","pixel_bounds":{"x":0,"y":0,"width":512,"height":512}}。必填字段如例，根和边界沿用 set_layer_pixels。可选 face 默认 image，mask 分支改用 R8 候选、原默认色和蒙版依赖。按来源键与面只替换指定输出。图像与蒙版或多层联合重画时每个 repaint_layer 附相同 output_group_id 与各自 output_key，按一次批命令共同校验并提交，禁止部分重画或覆盖后来手绘。可另传 new_layer_id 创建独立像素层，按同级剪贴链顶插入，检查 layers。参数必须完整匹配原定义。恢复初值以 initial_params 重画。校验原层、画布、图像面和锁，目标不适配拒绝整批。成功回执与 set_layer_pixels 一致，409 冲突须重读。已标脏的来源只能另建层，画布尺寸变化时保留原坐标并按新画布裁边。参数错误按既有文档命令返回 400。

## api: ADD 上传像素分块

批量查缺从 256 个哈希一批起步，按认证账号返回可用、需补传或仍在验证状态。服务端分配作用域和有效期，客户端多 Worker 池可并行直传暂存。验证固定头、声明实长、解码后像素哈希、透明 RGB、边长、单块上限；压缩流逐步解到固定容量。并发同哈希只允许一个已计费实体，失败或重复会话释放其预留；过期或已进入删除态必须重新取得可用块。普通图片 MIME 上传入口继续使用现有白名单。

### 可选原图导入

查缺响应可附带 `source_formats`（可解码的 MIME 数组，省略表示不支持）。`POST /api/v1/creative/documents/{id}/image-import?pixel_digest={sha256}` 使用既有认证及 media_write 权限，要求同账号可用图像文档。请求体为 application/octet-stream 原始压缩图片，最大 50 MiB。也可附加 `revision_id` 指定同账号可展示原始图像修订，此时请求体必须为空，按授权和读 pin 读取固定版本。禁止传入 URL 或对象键。

必传摘要为小写 SHA-256，输入为 UTF-8 的 `宽x高\n`，再按行优先依次追加每个非全透明 512 格的 `tx,ty:RGBA8小写SHA256\n`。包含边缘实长及透明像素隐藏 RGB。服务端从实际解码结果计算，验证通过前不写入。返回 200 `{"status":"ready"}` 后客户端再按哈希查缺，缺失部分才走原协议。200 `{"status":"fallback"}` 表示格式、资源或像素不匹配，继续本地分块上传。旧部署不发起该请求。非法参数、无权、文档不存在、过大、配额与存储异常沿用现有错误信封。只缓存独立分块，账号内内容寻址幂等，没有新的文档命令或原图持有。失败与取消释放未结算预留，进程中断由已有上传过期清扫收敛。

## api: ADD 导出图像文档

冻结渲染修订、文档 ID、来源节点预期版本、来源当前内容及导出参数，按条合成并读回。普通图片 50 MiB；带已校验图像文档作用域的导出允许至 320 MiB（335,544,320 B）。客户端据已编码字节判断，后端独立校验 320 MiB + 1 B 触发 `ErrSizeLimit` 并清理失败预留。超限或整图编码器内存不足时销毁临时 Worker、纹理与暂存并保留当前修订与脏分块，可重试降低尺寸、显式铺底 JPEG 或受支持 WebP。JPEG 的透明背景须显式确认铺底颜色；编码器返回的 MIME 和魔数必须匹配（请求 WebP 若实际落回 PNG 须告知实际格式）。采用只接受同账号、同文档/画布/节点、未过期候选。写回前同事务重验来源与版本，冲突可保留候选改落新节点。成功写回刷新本页基线，支持连续二次写回。旧场景无作用域上传仅对场景兼容。

## patterns: MODIFY 图像编辑器分块着色

2D 光栅内核采用原生 WebGPU WGSL Compute，按清单加载可见 mip 与相邻采样区，使用文档绝对像素中心计算变换、羽化、溶解与调整。像素与蒙版按批乒乓合成，在默认基线下每个 shader stage 采样纹理数不超过 16、纹理边长不超过 8192、单缓冲不超过 256 MiB；适配器支持更高能力时可按 `requiredLimits` 自适应申请（如 16384 边长 / 44–48 采样纹理）以降低合批与分条开销，同时保持默认基线完全可运行。

视口交互严禁每帧 `onSubmittedWorkDone` 同步等待与同步 `await fetch` 阻塞换砖：平移与缩放以常驻视口合成金字塔和粗级 mip 零阻塞先行渲染，高清砖由多 Worker 池后台异步解码贴换；单层编辑使用下方静态层缓存（`belowCache`），缓存键覆盖底层图像修订、上方组和剪贴依赖，下层脏区按相同降采样与滤波邻域规则向上游相交 mip 与混合/调整效果精准失效。`I3` 画笔、橡皮擦与加深/减淡须由 GPU Compute 笔触盖章执行，禁止主线程 JS 逐像素涂抹循环。

引擎启动时探测 `adapter.limits`、`adapter.info`、`navigator.hardwareConcurrency`（及可用时的 `deviceMemory`）自动映射三档显存与 Worker 池预算（`Low: 192 MiB / 1–2 Workers`、`Standard: 256–384 MiB / 2–4 Workers`、`High: 768 MiB–1.5 GiB / 4–8 Workers` + 宽预取环），并允许用户通过本地设置手动切换「自动 / 省内存 / 高性能」档位；连续掉帧或发生 `device.lost` 时自动安全降档，保留内存/OPFS 脏块并从清单根重建 GPU 资源。

导出读回按最大 4096×64 条带、行对齐 256 B 执行，严禁申请整图宽 GPU 纹理。原生 WGSL 只允许出现在新的 `frontend/src/creative-image/` 2D 图像内核挂载点，`I1` 增加该路径专属静态检查，现有 `frontend/scripts/creative-scene-shading.test.ts` 场景守卫与例外均继续适用。

### 连续笔触

高频实际采样按顺序送入 GPU，按文档像素距离插值、盖章。帧边界、分块边界和缩放级别不得重置间距或重复施加不透明度。预测样本只用于临时显示，下一批真实点到达时替换，永不写入像素、撤销、草稿或导出。笔迹覆盖限制在对应图像面或蒙版面、画布和选区内。合成结果及其缓存不能写回原始图层。

连续笔触可立即读取前一笔的本地结果。各笔按抬笔顺序形成可单独撤销的历史步骤，后台编码、上传和网络回执均不阻塞输入。临时纹理、异步读回和待提交结果计入预算。取消时丢弃当前临时笔迹，保留已完成各笔。设备恢复与并发冲突分别遵守图像文档的草稿和版本规则。

## data: MODIFY 导出图来源

- **用途**：记录画布图片节点由哪个场景、哪个修订、哪个分镜（或哪台摄像机与帧号）、哪种导出方式生成，用于提示过时。
- **存储**：`creative_nodes.config` 内的 `based_on` 对象，只对导出产生的 `core.image` 节点写入：`{scene_document_id, scene_revision: CreativeRevision, marker_id, frame, camera_object_id, pass:"clay"|"line"|"lit", content_revision_id, fingerprint, lens, transparent_background?}`。
  - `marker_id`、`frame`：按分镜导出时为分镜 ID 和导出时它的帧号；按摄像机导出时 `marker_id` 为 null（JSON 省略）、`frame` 为导出时求值的帧号（第 0 帧时 JSON 省略）。旧节点没有这两个字段，按 null 和 0 读取。
  - `camera_object_id` 是渲染所用的摄像机（按分镜导出时取导出时分镜绑定的摄像机）。
  - `content_revision_id` 是导出时放进节点的那份图片内容修订。
  - `fingerprint` 是 `scene_revision` 的快照按 `frame` 求值后，对这台摄像机、这种导出方式的渲染指纹（带版本前缀，如 `v1:`），客户端只当不透明字符串。
  - `transparent_background`（`scene-transparent-background`，可选布尔值）：仅当助手 `export_shots` 显式传入 `transparent_background` 参数时写入（`true` 或 `false`），记录这张图按哪一种透明背景覆盖设置导出；摄影师手动导出和未传该参数的 `export_shots` 省略该键，表示跟随场景的 `render.transparent_background`。
- **镜头快照 `lens`**（修订 v9）：导出时这台摄像机在这一帧求值后的镜头，`{focal_mm, depth_of_field, f_stop, focus_m, focus_object_name}`。`focus_m` 是实际对焦距离（米）：有对焦物件时按物件原点沿视线的深度算出，否则为 `focus`，并夹在 `near`、`far` 之间；`focus_object_name` 是对焦物件的名称，按距离对焦或对焦物件已删除时为空字符串。景深关闭时也照样记录。`lens` 只说明这张图是怎么拍的，不参与过时判断（指纹已计入这些参数）；没有 `lens` 的节点按未知处理。
- **角色**：派生信息，只用于提示，不参与权限和内容。
- **写入**：只由导出的放置流程经画布命令层写入，入口是「导出分镜」接口和 `export_shots` 的完成事务；画布命令的 `add_node` 不接受 `config`，客户端无法写入。写入后不再修改：节点当前内容不是 `content_revision_id`（换了图、切了版本）时，来源信息不生效，所以改图的操作不需要逐一清除它。复制节点时随 `config` 一起复制，内容相同，判断照样成立。
- **读取**：画布节点快照新增可选只读字段 `based_on_state`，只出现在 `based_on` 生效的节点上（不生效时不返回）：
  - `unavailable`：来源场景不存在、在回收站或快照不可展示，不显示过时；
  - `current`：场景之后没有与这张图相关的修改；
  - `stale`：有，前端显示「场景已更新」。
- **助手读取**（修订 v9）：`read_canvas` 返回的节点里，`based_on` 生效的导出图带 `export_source: {scene_document_id, scene_revision, marker_id, frame, camera_object_id, pass, lens, state}`，`state` 即 `based_on_state`。画布的 HTTP 节点快照不变，仍只返回 `based_on_state`。
- **过时判断**：读取时计算，不落库。对场景当前快照按同样的方式求值、算同一种导出方式的渲染指纹，与 `fingerprint` 比较，不同即 `stale`：
  - 按分镜导出的节点（`marker_id != ""`）：在当前快照里按 `marker_id` 找到分镜，按它**当前的**帧号求值，用它**当前绑定的**摄像机算指纹。分镜已删除、未绑定摄像机或摄像机已删除，都算 `stale`。
    - 分镜挪到别的帧，若求值结果相同则不算过时，若新帧画面变化则算 `stale`。
    - **分镜换绑另一台摄像机算 `stale`**，即使两台摄像机的参数和位置完全相同：指纹计入摄像机 ID，这一点与本条修改之前相同，旧图的指纹因此不变。
  - 按摄像机导出的节点（`marker_id == ""`，含旧节点）：按 `based_on.frame`（旧节点缺省为 `0`）求值，用 `camera_object_id` 算指纹；这台摄像机已不在当前快照里算 `stale`。只修改其他帧关键帧不影响 `based_on.frame` 处画面时不算过时。
  - 指纹只计入求值结果，不计入 `timeline` 和通道本身。所以只改其他帧关键帧或增删无关分镜，这一张不会过时；没有通道和分镜的场景，指纹与本条修改之前完全相同，**指纹版本 `v1:` 不升级**。
  - 指纹计入哪些内容见 `scene-editor-3d` design「渲染模式与导出」，按导出方式区分。改动后又改回原样不算过时。指纹版本与当前不同时算 `stale`，不读旧快照重算（修订 v9，读画布不增加查询；指纹版本只在渲染规则变化时升级，届时旧图本来就该重新导出）。
  - 透明背景（`scene-transparent-background`）：`clay` 和 `lit` 的渲染指纹计入有效透明背景布尔值，`line` 不计入（线稿恒为白底）。落位指纹以 `scene_revision` 对应的实际渲染快照计算，过时检查以画布读取时的当前快照计算。节点 `based_on.transparent_background` 存在（助手按次显式指定导出）时，两次计算均用该布尔值替代各自快照的场景开关，因此单独切换场景开关不影响过时状态。几何、摄像机、材质、灯光等相关改动仍照常触发 `stale`，包括渲染完成后、落位前发生的改动。覆盖值省略时按各自快照的场景开关计算，其他渲染输入相同的情况下，切换开关使 `clay`、`lit` 变为 `stale`、切回恢复 `current`。有效值为 `false` 时从指纹输入里省略该键，指纹版本前缀 `v1:` 与上线前导出的图哈希保持不变。

### 图像文档分支

服务端创建图像导出时增加显式来源类型 `layered_image`、图像文档 ID、渲染修订、内容修订、导出参数与带版本的合成指纹。仅在目标节点当前内容仍为该导出内容时返回状态。同账号文档和来源可读时由图像模块比较指纹，回收站或不可展示时返回 `unavailable`。组、蒙版、可见像素或调整参数变化需进入指纹。依赖指纹相同的恢复操作仍为 `current`。旧场景布局缺少来源类型时按场景语义读取。画布通过按文档类型注册的 `ExportFreshness` 端口获取结果。


## patterns: MODIFY 客户端代码沙箱

- **约定**：任何来自模型或助手的代码，只能在满足以下条件的环境中执行：
  1. 独立的 `<iframe sandbox="allow-scripts">`（不含 `allow-same-origin`，因此是 opaque origin），内容是平台自带的沙箱页面 `/scene-sandbox/sandbox.html`（具体文件路径；该前缀下找不到的文件返回 404，不回退到应用首页）。页面由 HTTP 头下发 CSP，模板只有一份（`frontend/public/scene-sandbox/csp.txt`）：
     `default-src 'none'; script-src <站点源>/scene-sandbox/ blob:; worker-src blob:; connect-src 'none'; img-src blob: data:; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <站点源>`。
     `script-src` 和 `frame-ancestors` 必须写明确的站点源，不能用 `'self'`：WebKit 在 opaque origin 里不把 `'self'` 匹配到站点源（穿刺实测）。限定到沙箱路径，避免代码对其他路径发起带 cookie 的脚本请求。
  2. 实际编译在沙箱页面内部的 **classic** Worker 中进行，Worker 从页面内嵌的源码经 Blob URL 创建（Chromium 拒绝 opaque origin 里从 Blob 创建 module Worker）。**每次编译新建一个 Worker**，结束即销毁，避免上一次的代码改写 three.js 或 `lib` 影响下一次。
  3. 宿主通过 `postMessage` 传入代码、参数和 `lib_version`，几何调用只接收 GLB 的 ArrayBuffer、规范化的模块信息和错误信息。只接受来自该 iframe 的消息；传出的消息有固定结构，宿主逐字段校验，超长或结构不符一律丢弃。模块信息按不可信 JSON 校验（与服务端同一套参数定义规则）；代码哈希由宿主对自己发出的代码计算，不取沙箱的值。
  4. 宿主为每次编译设硬超时（5 秒）；超时后移除 iframe 并重建。沙箱不持有凭证，不能访问 cookie、站点存储、父页面 DOM 和网络，也不能导航顶层页面。
  5. **沙箱回传的内容不可信**：几何调用的宿主先按 `data: 模型内容` 的静态 GLB 子集做与服务端相同的预检，并按同一算法从顶点数据重新计算 manifest、检查上限；预检不通过按编译失败处理。预检通过后才交给 `GLTFLoader`，并用 `LoadingManager.setURLModifier` 拒绝 `blob:`、`data:` 以外的地址，否则 GLB 里的 `uri` 会让可信页面带着 cookie 发请求。服务端另以 worker 从 GLB 算出的 manifest 为准。
- **为什么**：助手会读网页，网页内容可能把恶意代码注入生成代码。代码在摄影师浏览器里执行，和摄影师的登录会话同处一个浏览器，所以必须隔离。
- **验收**：C2 交付安全样例集（尝试 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、动态 `import`、`importScripts`、`document.cookie`、`localStorage`、`indexedDB`、`parent.document`、`top.location`、`eval`、死循环、内存耗尽、超大输出、GLB 内含外链 URI），全部被阻断或在时限内终止，外部地址收不到请求。样例集在 Chromium 上纳入 `make check-frontend`；WebKit 用环境变量手动运行，结果记入 verification。穿刺记录见子项 C2 的 `discovery/research/sandbox-spike.md`。
- **不适用于**：前端自带的可信代码（内置基础体、材质库）。
- **备选**：将来某个目标浏览器的样例无法全部通过时，改用 QuickJS-wasm 执行，契约其余部分不变。

### 绘画分支

可信宿主在发起时固定协议、实例、请求 ID 和一次性响应通道，同时校验来源与版本。既有无 kind 的几何 v1 消息仅走旧几何调用，沿用全部 GLB 限制。paint v1 只接受对应请求的绘制指令或受限错误，拒绝几何、未知字段、重放、跨实例及混合回包。沿用上面的隔离、CSP、5 秒超时和销毁策略。只向绘画 Worker 传代码、数值参数、画幅、冻结的内置笔尖定义和确定性随机种子，不传原图、资源地址、外部库、登录态或凭据。

代码为最多 64 KiB UTF-8 的 JS 模块，默认导出同步函数 ({width,height,params,random}) => ops。参数名为 1–32 位 ASCII 标识符，禁止原型相关键。params_schema 为最多 32 项的对象，每项含有限数 min、max、step，min ≤ max 且 step > 0。params 完整同键，值在范围内且符合步进。random() 以冻结的 seed 初始化，rng_version=1 采用 Mulberry32，每次重画从首项开始。只允许通过该接口获取随机数。绘画环境不提供真实时间和其他随机源。旧版本解释器不可用时保留已保存图像并禁用重画。画笔只接受平台版本化软圆和硬圆。每条指令必含 op、opacity（0–1）。坐标采用画布像素，均在画幅内。颜色是 24 位 sRGB 整数。

| op | 其他必填字段 |
|---|---|
| stroke | brush 为 soft 或 hard，radius 为 0.5–2500 px（对应手动画笔、橡皮擦、加深和减淡的 1–5000 px 直径），color，points 为非空 [x,y,pressure] 数组，压力 0–1 |
| fill | color，覆盖画布 |
| linear / radial | from、to 为不同的 [x,y]，colors 为两个颜色，径向以两点距离作半径 |

限制编码后 1 MiB、4096 条、共 65536 点、最多 8 次整幅填色或渐变。可信桥在转发前限制字节和数量，宿主独立重验并按画笔插值估算盖章数及覆盖面积，上限 131072 次及 16 倍画幅。非有限值在序列化前拒绝，数组、对象、字段和长度逐项检查。超过任一预算、无实际输出或执行失败均不得采用部分结果。绘画安全集覆盖越界、超量、串包及上述全部隔离样例。

### 分层代码绘画

原 ops 数组仍表示单面绘画。另一种互斥返回为 {"layers":[{"key":"glow","name":"逆光","blend":"screen","opacity":0.65,"ops":[{"op":"fill","color":16777215,"opacity":1}],"mask":{"default":255,"ops":[]}}]}。layers 为 1–16 个新层，自下而上，key 为唯一局部标识，name 按图层命名规则，blend 取已有 27 种模式，opacity 为 0–1。mask 可省略，default 为 0 或 255，蒙版 ops 只允许灰度值。宿主将图层创建、混合、蒙版、笔触和渐变等代码接口编译为这些数据。各层共享总预算。服务端按步骤及 key 分配 ID，整组原子采用。每层来源记录局部键和原始图层集合，重画只取相同键的指定面，保留后续属性和其他层。同一绘画产物以生成步骤和 output_group_id 关联。人工绘制、擦除、替换或删除蒙版使该面不再 clean，作用在图像面时同理。手动调整图层属性不会被重画重置。整组重画须携带原组身份、所有局部键、面及其预期版本，缺层、改了面或定位不符则禁止直接替换整组。可明确只重画未改的面，或在原组旁新建整组。原组的手绘和混合属性保留，不能部分覆盖。禁止代码直接访问已有层、授权、外部资源或任意命令。

## data: MODIFY 助手耗时工具任务与完成通知

### 用途与存储

PostgreSQL `creative_agent_tool_tasks` 由 `creativeagent` 维护。每行代表一个已受理的耗时工具步骤，作为前后台归属、取消协调、结果发布和通知送达的权威记录。执行、费用、产物和采用事实分别由源领域持有。工具卡片和对话列表均是投影。

### 字段与约束

| 字段 | 类型 | 必须 | 语义 |
|---|---|---|---|
| `id` | text | 是 | `cctask_<uuid>`，主键，由步骤身份稳定派生 |
| `account_id` | text | 是 | 账号作用域，所有访问通过 AccountScope |
| `conversation_id`、`canvas_id` | text | 是 | 从来源运行解析并校验，受理后固定 |
| `source_run_id`、`tool_step_id` | text | 是 | 来源运行和工具步骤，同账号归属由受理事务检查。唯一键 `(account_id, tool_step_id)` |
| `tool_key` | text | 是 | `generate_node`、`compress_image`、`write_model`、`render_view`、`export_shots`、`pose_character`、`edit_image_doc`、`paint_image`、`transform_image_layer`、`inspect_image`、`export_image` |
| `source_id` | text | 是 | 前两种分别关联 `creative_node_executions.id` 和 `creative_image_edit_renders.id`，场景工具关联 `creative_scene_jobs.id`，图像渲染分支关联 `creative_image_jobs.id`。对 `(account_id,tool_key,source_id)` 唯一 |
| `mode` | text | 是 | `foreground` 或 `background`，应用只允许前者单向转换 |
| `state` | text | 是 | `running`、`succeeded`、`failed`、`cancelled`、`expired`，应用只允许从运行态进入终态 |
| `revision` | bigint | 是 | 从 1 开始，卡片可见事实变化时递增，以十进制字符串返回 |
| `result` | jsonb | 终态必有 | 原工具的终态对象，类型见「耗时工具的等待参数与结果」。前后台复用结果构建器 |
| `finished_at` | timestamptz | 终态必有 | 任务结果确定的服务端时间，用于计算同配置组的唤醒时间 |
| `model_key`、`skill_version_id` | text | 模型必有 | 来源运行选定的模型和主 Skill 版本，无 Skill 为 null。记录选择以支持来源日志过期后的唤醒准入 |
| `notification_state` | text | 是 | `none`、`pending`、`delivered`、`suppressed`。前台和未完成任务为 `none`，后台终态改为 `pending` 或 `suppressed` |
| `notification_message_id` | text | 有通知必有 | 对话系统消息，账号内唯一，来源步骤与 role 唯一约束作为第二道去重 |
| `delivery_model_step_id` | text | 已送达必有 | 首次派发携带该通知的模型步骤，与 dispatch intent 同事务提交。连同 `notification_state` 是唯一的送达依据 |
| `wake_after` | timestamptz | 可空 | 同配置组的唤醒时间：`min(组内最后一条 finished_at + 2 秒, 第一条 finished_at + 10 秒)`，组内每多一条通知重算。null 表示由当前运行或摄影师后续输入送达，或无需再唤醒 |
| `wake_skip_reason` | text | 可空 | 不自动开轮的原因：`source_stopped`、`source_failed`、`chain_limit`、`egress`、`credits`、`unavailable`。有值时 `wake_after` 为 null，通知只随摄影师下次输入送达 |
| `wake_run_id` | text | 可空 | 已尝试自动运行的身份，同新运行的预算、槽和入队提交 |
| `next_check_at`、`stop_requested_at` | timestamptz | 可空 | 待收尾或待撤回工作时间，null 表示无需处理。撤回意图用于停止后补扫 |
| `created_at`、`updated_at` | timestamptz | 是 | 服务端时间，跟踪提交和修复 |

数据库 CHECK 约束工具、模式、状态、正数版本、终态结果完整性和通知组合。应用确保关联实体同账号且属于同一来源，源键不可更换，禁止逆转终态及前后台模式。消息通过 `creative_message_content_refs` 持有可用结果修订。运行模型步骤另增可空的 `background_notification_ids` JSON 数组，保存按实际装配顺序提交的任务句柄，只作重放用的冻结输入，不作送达依据。`creative_agent_runs` 增加可空 `trigger_kind`，自动运行为 `background_tool`，省略表示既有入口。终局模型步骤另存可空的 `background_notification_through_ordinal` bigint，标记本轮续跑能够领取到的对话序号上界。已派发请求保存实际送出引用，重放使用冻结的步骤输入和引用，沿用原步骤保留期。

### 访问与生命周期

- 索引：worker 跨账号扫描走全局部分索引 `(next_check_at, id) WHERE next_check_at IS NOT NULL` 和 `(wake_after, id) WHERE wake_after IS NOT NULL`，按批 `FOR UPDATE SKIP LOCKED`，每项按行上的 `account_id` 建 AccountScope 处理。对话待送达项走 `(account_id, conversation_id, finished_at, id) WHERE notification_state = 'pending'`。打开历史卡片用来源步骤唯一键读任务。
- 源状态触发器：`creative_node_executions`（`state`、`apply_state`）、`creative_image_edit_renders`（`state`）、`creative_scene_jobs` 和 `creative_image_jobs`（`state`）上的 `AFTER UPDATE` 触发器，值变化时把对应运行中任务的 `next_check_at` 置为 `now()`，命中行时 `pg_notify('creative_agent_tool_tasks', '')`。触发器不读写运行、会话和消息，不抛异常；没有任务行时什么都不做。creative-worker 用专用 LISTEN 连接接收，另每 5 秒兜底扫描。
- `source_failed` 包含以 `failed` 结束的来源运行，以及带错误码的 `partial`。自动运行取得项目锁和会话槽锁后复查待送达通知，再决定开轮和预留积分。
- 模式、工具步骤结论、卡片投影和必要的运行续跑原子提交。终态通知和系统消息原子提交。只有完成时的后台任务可以进入通知待送达。前台场景及图像任务在完成事务里由运行侧同时写任务终态并续跑，不经收尾器。
- 任务在创建源任务时登记。既有前台场景任务由无对应关联的旧路径继续处理。升级前已启动的生成、压缩运行走旧检查点兼容路径。
- 对话存在期间保留系统消息、终态卡片的最小投影及待送达任务。关闭或删除对话后抑制尚未写出的通知，任务源按照自身期限结束。对话永久删除时按账号和对话清理完成消息的引用及终态关联，仍在执行的任务留下结算和执行所需字段，终态后由维护扫描清除。运行、源记录或执行事件到期不会删除仍由对话持有的终态卡片与消息。
- 迁移增加表、索引、源状态触发器和可空字段，无存量回填。回滚先撤回后台入口和自动唤醒，让兼容 worker 完成任务与停止清理。已有任务及通知随数据保留，反向迁移在有这些记录时拒绝破坏性删除，保留 schema 并前向修复。
- 访问例：同账号两次收到一个执行的终态信号，收尾第一次提交 `succeeded + pending + notification_message_id`，第二次读取既有结果。若运行在 dispatch intent 前被停止，新的人工运行仍按对话查到 `pending`。

## api: MODIFY 耗时工具的等待参数与结果

### 用途与输入

`generate_node`、`compress_image`、`write_model`、`export_shots`、`pose_character` 及图像的 `paint_image`、`transform_image_layer`、`export_image` 支持可选 `run_in_background`，布尔类型且不可为 null，省略等同于 `false`。`render_view`、`inspect_image` 和 `edit_image_doc` 不支持后台：截图是给助手当场看的，它的前台等待同样停靠、释放会话槽位。其余字段沿用各工具既有定义。未声明该字段的工具（含 `render_view`）携带该字段返回现有工具参数错误，源业务操作未提交。

| 工具 | 已受理任务 | 前台结果的内容 |
|---|---|---|
| `generate_node` | 画布生成执行 | `AgentGenerationResult`，含节点、执行、生成状态、采用状态、错误和已登记作品修订 |
| `compress_image` | 图片压缩候选与固定源修订 | `AgentCompressResult`，含候选、真实大小与尺寸、质量、结果状态及已采用版本 |
| `write_model` | 场景烘焙 | `sceneToolResult` 的烘焙分支，成功含对象和内容修订，失败含原因或冲突 |
| `render_view`（仅前台） | 场景截图 | `sceneToolResult` 的截图分支，成功含截图修订、所见场景修订和尺寸等事实 |
| `export_shots` | 场景导出 | `sceneToolResult` 的导出分支，成功含创建节点和所见场景修订 |
| `pose_character` | 场景摆姿 | 同「助手角色摆姿工具」的结果 |
| `edit_image_doc`（需要页面时仅前台）、`paint_image`、`transform_image_layer`、`export_image`、`inspect_image`（仅前台） | 图像客户端任务 | 见「图像助手工具」的分支结果 |

- 前台在任务和采用有结论后返回。同步参数拒绝及无需启动任务的直接结果走既有工具结果。后台受理后立即返回 `{"task_handle":"cctask_5d6e7f80-1a2b-4c3d-8e4f-5a6b7c8d9e0f","state":"running"}`。原工具调用已转后台时，用相同结构返回并附 `"detached":true`。
- 工具重放沿用同一受理身份。前台等待及后台通知使用同一领域结果。取消时前后台都报 `state: "cancelled"`。**语义变化**：生成被取消时前台原来报 `failed`，本次改为 `cancelled`；消费者只有助手模型和本仓库前端卡片，同版本上线。生成 `succeeded` 不等于采用成功，只有 `apply_state:"applied"` 表明画布采用了结果。
- 可用示例：`generate_node({"node_id":"ccnd_example","draft_revision":4,"run_in_background":true})`。错误示例：`search_web({"query":"镜头","run_in_background":true})` 返回工具参数错误。

## api: MODIFY 转后台与取消后台任务

### 用途与调用

| 方法与路径 | operationId | 用途 |
|---|---|---|
| POST `/api/v1/creative/agent-tool-tasks/{handle}/detach` | `detachCreativeAgentToolTask` | 摄影师让助手结束对这项工具的前台等待 |
| POST `/api/v1/creative/agent-tool-tasks/{handle}/cancel` | `cancelCreativeAgentToolTask` | 摄影师取消一项已在后台运行的任务 |

消费者为创意空间助手面板。登录账号、任务、来源运行及目标关系必须匹配。转后台需要 `agent_start` 和来源运行仍可前台等待。取消需要相应的任务控制与领域权限，经句柄定位真实源任务后执行；取消生成的规则见「后台任务取消画布生成」。

### 请求

| 字段 | 位置 | 类型 | 必传 / 可空 | 约束 |
|---|---|---|---|---|
| `handle` | path | string | 是 / 否 | `cctask_<uuid>` |
| `Idempotency-Key` | header | uuid | 是 / 否 | 与 `operation_id` 一致 |
| `operation_id` | body | uuid | 是 / 否 | 重试保留原值 |
| `client_created_at` | body | RFC 3339 datetime | 是 / 否 | 创意操作既有时间窗口 |
| `payload` | body | 空对象 | 是 / 否 | 拒绝额外字段 |

### 成功响应

200 返回 `CreativeAgentToolTask`，同一结构用于原工具块的可选 `task` 字段。

| 字段 | 类型 | 必返 / 可空 | 含义 |
|---|---|---|---|
| `handle` | string | 是 / 否 | 任务句柄 |
| `mode` | enum | 是 / 否 | `foreground`、`background` |
| `state` | enum | 是 / 否 | `running`、`succeeded`、`failed`、`cancelled`、`expired` |
| `revision` | CreativeRevision | 是 / 否 | 任务版本，合并时按版本排序 |
| `result` | JSON object | 终态必返 / 否 | 与 tool_key 匹配的终态工具结果，执行中省略 |
| `finished_at` | RFC 3339 datetime | 终态必返 / 否 | 服务端确定结果时间 |
| `tool_key` | enum | 是 / 否 | 沿用「助手耗时工具任务与完成通知」的全部工具键。`render_view`、`inspect_image` 和 `edit_image_doc` 仅前台，禁止转后台 |
| `run_id` | string | 是 / 否 | 来源运行 |
| `tool_step_id` | string | 是 / 否 | 对应原工具卡片 |

转后台发现源已完成时返回 `foreground` 和终态，助手得到真实结果。重复转后台保持已有结果。取消操作以领域终态为准，成功取消返回 `cancelled`，已结束的任务返回既有终态。已送往供应商的费用按原规则结算。成功回执由 creativeops 原样重放。更新过的状态由快照取得。

### 错误与示例

| HTTP | 错误码 | 触发与处理 |
|---|---|---|
| 400 | `validation_failed` | 键、句柄或信封不合法。修正请求 |
| 401 / 403 | 认证或创意权限错误 | 会话失效或账号能力不足，重新登录或恢复权限 |
| 404 | `not_found` | 句柄缺失或属于其他账号，放弃本次操作 |
| 409 | `creative_run_state_conflict` | 来源运行已停止且任务仍为前台、工具禁止转后台，或取消对象尚未转后台。重读卡片 |
| 409 | `idempotency_conflict` / `creative_operation_expired` | 键用于另一请求或回执超期，按创意操作公共约定处理 |
| 5xx | 通用服务错误 | 重读卡片或以同一信封重放 |

请求示例：

```http
POST /api/v1/creative/agent-tool-tasks/cctask_5d6e7f80-1a2b-4c3d-8e4f-5a6b7c8d9e0f/detach
Idempotency-Key: 4c6f28c0-9122-4e84-a1e8-aa1e40a7b211
Content-Type: application/json

{"operation_id":"4c6f28c0-9122-4e84-a1e8-aa1e40a7b211","client_created_at":"2026-11-13T10:05:12Z","payload":{}}
```

转后台成功与另一账号请求失败的响应示例：

```json
{"handle":"cctask_5d6e7f80-1a2b-4c3d-8e4f-5a6b7c8d9e0f","mode":"background","state":"running","revision":"2","tool_key":"generate_node","run_id":"ccrn_8b54a8c0-f1a2-4b84-90e8-144b1f6c2425","tool_step_id":"ccst_9b54a8c0-f1a2-4b84-90e8-144b1f6c2425"}
```

```json
{"error":{"code":"not_found","message":"任务不存在"}}
```

新增入口沿用 creativeops 写入和回执约定。并发以项目、账号范围、来源和任务事实决定，无分页。版本协商沿用现有客户端和服务端发布顺序。

## api: MODIFY 读取运行的场景改动

### 用途与调用
- **用途**：列出某次助手运行对一个场景改了哪些物件和设置，并给出每一处恢复到运行之前所需的 `restore_units`；已被别人改过的标为不可恢复。「恢复这一处」「撤销本轮」和助手撤回自己的改动共用这一份计算。
- **消费者**：助手面板的本轮改动清单；`edit_scene` 的撤回操作在领域层调用同一函数，不经 HTTP。
- **调用**：`GET /api/v1/creative/documents/{id}/run-changes?run_id=<run_id>`，只读。
- **权限**：场景和运行都属于当前账号。图像文档按下方独立分支处理。

### 请求
| 字段 | 位置 | 类型 | 必传 | 说明 |
|---|---|---|---|---|
| `id` | path | string | 是 | 场景 ID |
| `run_id` | query | string | 是 | 助手运行 ID |

### 成功响应
200：

| 字段 | 类型 | 可为 null | 说明 |
|---|---|---|---|
| `run_id`、`document_id` | string | 否 | — |
| `revisions` | string[] | 否 | 这次运行写出的修订号，升序；为空表示没有改过这个场景 |
| `entries` | array | 否 | 每个改动过的物件一条，`environment` / `render` / `meta` 各一条；运行只调整过层级或顺序时（只动了 `objects` 单元）另有一条 `{kind:"unit", unit:"objects"}` |
| `entries[].target` | `{kind:"object", object_id}` \| `{kind:"unit", unit}` | 否 | — |
| `entries[].name` | string | 否 | 当前名称；已删除的取运行之前的名称 |
| `entries[].change` | `"added"` \| `"removed"` \| `"modified"` | 否 | 相对运行之前 |
| `entries[].restore` | `{from_revision, units, expected}` | 是 | 恢复这一处的命令内容（`restore_units` 的参数加上预期版本）；不可恢复时为 null |
| `entries[].blocked` | `{reason, revision, actor_kind}` | 是 | 不可恢复的原因：`changed_by_others`（运行之后别人改过这一处）、`restored_whole`（之后整份恢复过）或 `hierarchy_not_restorable`（运行调整过层级或顺序；按单元恢复不改层级，只能在历史版本列表整份恢复。修订 v10 起助手可以编组和改挂：某条修订改了物件的父级或顺序时，这些物件的条目同样以此原因阻止恢复，否则只恢复局部变换、不恢复父级，物件会跳位；判断按该修订前后快照里的 `parent_id`、`order`，不按单元） |
| `undo_all` | array | 否 | 撤销本轮的命令内容，通常 1 批；只包含可恢复的条目；全部不可恢复时为空数组 |

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 缺少 `run_id`；运行写出的修订超过 500 个；运行第一次写入之后的修订（含别人的）超过 5000 个 | 改用历史版本列表 |
| 404 | `not_found` | 文档或运行不存在、不属于当前账号，或文档不是场景 | 停止 |

### 交互规则
- 某一处的旧值取它在本次运行第一次被写之前那一版。一批 `restore_units` 只能有一个来源修订，这些来源修订之间若没有别人改过，就合成一批；否则按来源修订分批。
- 同一物件的摆放和内容两个单元若来自不同的来源修订，且两者之间有别人改过，这一条不拆成两批，整条标为 `changed_by_others`（`blocked.revision` 为那次修改），留给历史版本列表。
- 返回的 `expected` 是读取时的当前版本；提交后若有人刚好又改了，照常冲突。
- 只读，没有副作用。

### 调用示例
```json
{"run_id": "crun_8c7b6a59", "document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10", "revisions": ["7", "8", "9"],
 "entries": [
   {"target": {"kind": "object", "object_id": "sobj_Z1x2C3v4B5n6M7a8S9d0f"}, "name": "左侧柱 1", "change": "added",
    "restore": {"from_revision": "6", "units": ["object:sobj_Z1x2C3v4B5n6M7a8S9d0f", "object:sobj_Z1x2C3v4B5n6M7a8S9d0f:content"],
                "expected": {"object:sobj_Z1x2C3v4B5n6M7a8S9d0f": "7", "object:sobj_Z1x2C3v4B5n6M7a8S9d0f:content": "9", "objects": "7"}},
    "blocked": null},
   {"target": {"kind": "object", "object_id": "sobj_3kTMd9Qp2xLw7nB0cR5yZ"}, "name": "主机位", "change": "modified",
    "restore": null, "blocked": {"reason": "changed_by_others", "revision": "10", "actor_kind": "photographer"}}],
 "undo_all": [{"from_revision": "6", "units": ["object:sobj_Z1x2C3v4B5n6M7a8S9d0f", "object:sobj_Z1x2C3v4B5n6M7a8S9d0f:content"],
               "expected": {"object:sobj_Z1x2C3v4B5n6M7a8S9d0f": "7", "object:sobj_Z1x2C3v4B5n6M7a8S9d0f:content": "9", "objects": "7"}}]}
```

### 兼容与变更
首次定义（修订 v6）。修订 v7 补记 C3 实现时确定的第三种不可恢复原因、5000 条历史上限和多来源规则，与已交付的实现一致，接口外形不变。修订 v10（C5）：助手可以编组和改挂，`hierarchy_not_restorable` 扩展到改了父级或顺序的物件条目，接口外形不变。

### 图像文档分支

保持路由、参数和场景响应。核对账号、运行、项目、画布和文档关系，按真实 type_key 分发。图像分支增加 type_key=layered_image、current_revision、可空 before_revision（首个写入前一版）及 truncated。无写入时 revisions 为空数组、undo_all 和 before_revision 为 null。entries 可含在途及纯决定。另返 event_seq、plan_id 与 pending_count。target 为 {kind:"layer",layer_id} 或 {kind:"unit",unit:"layers"|"canvas"|"meta"}。层级依赖合并显示，图像面、蒙版面及属性按真实写入单元计算。每项增加唯一字符串 key。blocked 沿用上表，图像分支的 restore 与 undo_all 为 {keys,at_revision,expected} 或无安全方案时为 null。keys 是组成该恢复操作的条目键数组，at_revision 是清单对应的当前修订字符串，expected 是各依赖单元的预期版本。来源版本按单元由服务端重算。原接口无类型字段仍按场景解码。

POST /api/v1/creative/documents/{id}/image-run-decisions 沿用 manual_write、creativeops 幂等信封。payload 例 {"action":"revert","scope":"entries","run_id":"ccrn_example","keys":["act_9_1_opacity"],"plan_id":"plan_9","at_revision":"9","event_seq":"23"}。字段均必填。action 为 revert、reapply 或 keep。scope=entries 须指定已读取的唯一非空键集合。scope=run 撤回要求完整清单，允许仅有在途任务时 keys=[]。不含冲突的批量子集必须明示范围，不能冒充整轮成功。存在冲突时先解决或选择明确子集，可单独用 action=seal、scope=run、keys=[] 阻止在途采用而不撤已写入内容。服务端按账号、文档、运行、修订、事件序号和计划验证，不接受客户端任意指定来源。助手调用同一内部用例，不能通过普通图像操作伪造决定。

锁定文档，复核计划，先封闭对应写入权。若需变更图像，以服务端计算的 expected 经 CommandInTx 组合多来源为一个新修订，任何失败整体回滚。纯保留、封闭和无画面变化的决定只写事件和回执，不能调用会生成修订的命令。200 例 {"state":"sealed","revision":"9","event_seq":"24","pending_count":0}。若完成在先，原计划过期，409 image_resolution_stale 并重读，不谎报已撤回。失效、整份恢复或拓扑无法拆分标明原因。超过 5000 条历史标 truncated，禁止不完整反向操作，仍可封闭在途任务。画布上已导出的节点不随图像撤回删除。

图像条目的 key 由服务端稳定标识原始动作组与独立影响范围，不以图层 ID 单独去重。可选 status 为 applied（省略时的默认值）、kept、conflict、reverted、reapplied 或 pending。可附 action_ids、原因、受影响区域和关联决定的 seq。被撤回的条目保留，不能仅因净差为空而丢失。重新应用与保留均走决定入口。默认只展示当前可安全操作的键及其影响，明确列出不包含的条目，拒绝静默部分成功。整轮撤回使用 scope=run，要求完整计划并在同一事务封闭这次运行针对该文档的后续写入，撤销未采用任务的采用权。部分撤回仅封闭依赖所选目标的旧步骤。锁内校验后才可落版，未写已取消也记录决定。

GET /api/v1/creative/documents/cwdoc_example/run-changes?run_id=ccrn_example → 200

~~~json
{"type_key":"layered_image","run_id":"ccrn_example","document_id":"cwdoc_example","revisions":["9"],"before_revision":"8","current_revision":"9","event_seq":"23","plan_id":"plan_9","pending_count":0,"truncated":false,"entries":[{"key":"act_9_1_opacity","target":{"kind":"layer","layer_id":"lyr_0123456789ABCDEFGHIJK"},"name":"背景","change":"modified","restore":{"keys":["act_9_1_opacity"],"at_revision":"9","expected":{"layer:lyr_0123456789ABCDEFGHIJK":"9"}},"blocked":null}],"undo_all":{"keys":["act_9_1_opacity"],"at_revision":"9","expected":{"layer:lyr_0123456789ABCDEFGHIJK":"9"}}}
~~~

无权或对象不匹配按既有 404 not_found，缺参数 400 validation_failed。写时目标发生变化按文档 409 冲突返回，重读清单后再选择。

## data: ADD 图像文档客户端任务

PostgreSQL creative_image_jobs 是 creativeimagedoc 持有的浏览器执行任务。一个助手工具步骤最多创建一个任务，权威前后台归属在 creative_agent_tool_tasks。表内不放原图、访问凭据或大段源码。所有跨表访问均带 account_id。

| 列 | 类型和约束 | 语义 |
|---|---|---|
| account_id、id | text，联合唯一，id 为 cijob_ 加 UUID | 账号和任务身份 |
| project_id、canvas_id、document_id、run_id、tool_step_id | text 必填，账号内步骤唯一 | 从可信运行及画布解析，受理后不换目标 |
| kind、state | text CHECK | 五个渲染工具名之一。queued → running → succeeded / failed / cancelled / expired，未认领也可取消或过期 |
| revision、expected、input | 正 bigint、jsonb 对象、jsonb 对象，均必填 | 输入修订、读写依赖表、规范化参数及来源引用。服务端冻结目标层、新层 ID、导出落点及预期版本 |
| lease_generation、session_id、lease_hash、lease_until | 非负 bigint 初值 0，其余 text、bytea、timestamptz 仅 running 必有 | 认领原子递增代次，随机令牌仅返回持有者，数据库只存摘要 |
| created_at、updated_at、deadline_at | timestamptz 必填 | 数据库时钟，排队或执行合计最多 10 分钟，续租不越界 |
| finished_at、result、completion_hash | 前两项终态必有，时间、jsonb 对象，末项 bytea 仅接受完成回包时有 | 稳定结果或错误。摘要绑定最终代次、会话、令牌及规范化回包，供应答丢失后精确重试 |

- 受理事务按账号、步骤先查重，参数不符拒绝。同事务创建工具任务及来源、冻结修订持有并发画布失效通知。按 (account_id,canvas_id,state,created_at,id) 领最早可执行项，行锁跳过已锁记录。租期 30 秒，每 10 秒续租。worker 以到期时间及 ID 分批扫描非终态部分索引，再按账号锁行复查。失租且有剩余时间则清空租约重新排队并通知，否则结算 expired。取消和完成只能从未终态推进一次，过期租约即便尚未清扫也拒绝。
- 例如 A 领第 1 代后失联，B 领第 2 代完成。A 的回包返回冲突，B 的相同重试读回原结果。只有采用成功才有文档或画布副作用。前台由运行端口同事务收尾，后台终态触发器只唤醒已有收尾器。终态后按工具保留期保存最小回执，释放在途持有，清理未采用候选。回收站阻止采用，彻底删除先取消在途任务并移除文档引用。无旧数据回填。限制工具键的 CHECK 增量扩展，保留全部已有工具与场景触发器。存在任务、来源或新工具记录时拒绝破坏性降级。

### 关窗后刷新预览

助手每次产生图像文档新修订时，在同一事务向 creative_image_preview_requests 写入或合并最新目标。主键 (account_id,document_id)，另存账号内唯一请求 id、canvas_id、目标修订、可空的已认领修订、session_id、lease_hash、lease_until 和 lease_generation、下次可重试时间与失败次数。目标修订只增不减，不改动占用中的认领修订。候选按实际渲染版本交接，已确认预览修订达到目标才删除请求。退避后可重领，租约到期按图像任务处理。文档回收时撤销，彻底删除时级联清除。属于可从文档和预览差异重建的派生工作，不写工具步骤、运行、文档历史或后台通知。

渲染端共用同一页面循环，在前台任务间隙认领 refresh_preview，当前文档已有正常预览覆盖时直接清除。失效通知只负责唤醒，空闲页面不下载引擎。完成时按预览规则单调写入，同一版本不重复发起刷新。画布节点凭现有预览版本落后于文档修订显示「预览更新中」，新预览就绪后去掉。持续失败保留旧图并提供重试。

## api: ADD 图像助手工具

内置工具 v1，由 creativeagent 在已授权运行中调用。CreativeAgentRunPayload 新增可选 image_context，例如 {"document_id":"cwdoc_example","revision":"8","layer_ids":[],"target":"image"}。四项必填，依次为当前文档、已确认修订、不同的所选层 ID 数组、image 或 mask。mask 须唯一选中带蒙版的层。与 scene_context 互斥。不传仍兼容画布入口。服务器验证当前画布文档节点与选层关系。仅冻结提示，写入依据必须来自实际读取。空白起草仍经正常发送与同意流程。

所有调用必传非空 document_id，除 read_image_doc 外必传 based_on_revision（最近一次有效读取的正十进制修订字符串）。不接受未知字段和 null，已有操作明确允许的 null 除外。账号、作者、运行、步骤由服务端注入，要求匹配项目、画布及可读文档，写入另验运行权限、项目可写及锁。助手只使用当前作用域可见资源。每次模型派发均按「账号外发同意」锁序复核当前同意、数据类别、可读范围、展示权和视觉能力，含压缩、重试、回看和通知。拒绝时不得发送受限上下文。无视觉能力只投影结构，禁用回看。永不下发像素根地址、凭据或隐含授权。

| 工具 | 其余输入 | 成功输出 |
|---|---|---|
| read_image_doc | 可选 include_preview 布尔默认 false，layer_ids 非空唯一数组限定参数详情 | document_id、revision、canvas、layers（树关系、属性、蒙版和调整参数）、changes_since_last_write。可用时附 preview_revision、preview_content_revision_id 和是否落后。未写过返回空变化数组。长参数按层取详情，LUT 只投影规格和摘要 |
| edit_image_doc | 必传 operations，1–64 项，支持下方完整操作目录。单项 revert_run、reapply_run、resolve_conflict 不得混批 | 持久操作返回 written_revision、layer_ids、action_ids。临时操作返回 context_id 和选择摘要或采样值，不改文档版本。冲突返回原因和 resolution_id |
| paint_image | 必传 code、params_schema、params、seed（无符号 32 位整数），见绘画分支。可选 layer_id，省略则新建。指定层须为无变换、非锁定的普通像素层 | written_revision、layer_id，分层时另含 layer_ids。画笔定义由平台解析冻结 |
| transform_image_layer | 必传 layer_id，scale_x、scale_y 为正有限倍数默认 1，rotation_deg 顺时针度数默认 0。以当前层中心为默认轴，可传画布像素偏移 dx、dy 和 pivot（[x,y]，换算成同一采样网格上的平移），按手工规则联动蒙版。拒绝空变换及超限 | written_revision、layer_id |
| inspect_image | 可选 view 取 composite（默认）、layer、mask，后两者必传已读 layer_id。可选区域 rect（x、y、width、height 为整数，画幅内正尺寸，默认全图），可选正数 zoom 默认 1，输出等比限制长边 2048 | rendered_revision、rect、width、height、content_revision_id，仅供获准回看 |
| export_image | 必传 mode（new_node、writeback_source）及 format，编码、透明铺底与来源预期遵循「导出图像文档」，写回须有明确目标 | rendered_revision、node_id、content_revision_id、actual_format 和适用的 matte_color |

### 回看定位与跨层参考

读取结构提供图层在画幅上的存储边界 canvas_bounds。向模型交付回看或概览时，按实际发送的图片尺寸标注范围与版本，压缩前的渲染尺寸仅描述渲染。inspect_image 可请求 grid 百分比刻度和 measure 原分辨率测量。仅对回看副本叠加刻度，按区域内非零透明度或蒙版值报告紧边界和加权质心。可传 align_to 画幅像素点计算建议位移，不自动修改。选择摘要可附覆盖度质心。微调仍需重读、核权和现有编辑命令。

paint_image 允许 coordinate_space 为 normalized，点和渐变端点按参考区域 0 到 1 换算，半径始终用像素。默认 pixel 维持画幅坐标。reference_rect 为画幅内的像素矩形，默认全图。anchors 提供不重名的参考点，所有输出层共用。新绘画来源冻结定位信息，后续可用 reuse_layout_from 引用已读且未失效的同文档绘画层。已变换、已移动或人工修改的来源不能静默复用。定位信息不授予写权限，不得扩大选区范围。

### 破坏性操作和成片交付

删除裁外像素、删除或合并原层、应用或删除已有蒙版、固定变换、整份恢复及写回来源需要授权。默认保留原层与裁外内容。助手面板在计划中列出具体目标和副作用，摄影师按该计划授权，提交时复核版本、范围和锁。复用下文 decisions 的 delegate 和 revoke 及单次消费约束，strategy=apply_destructive，计划给出受影响的完整目标集合和参数摘要，服务端按同账号、运行、步骤及计划核验。未确认只返回待审计划，不得由模型自报同意或将 destructive 标志设为 false 绕过。已有明确授权不重复打断。

透明图导出 JPEG 必须明确给定 matte_color 且经摄影师确认。由服务端按实际编码与魔数核验，返回 actual_format 和适用的 matte_color，WebP 回落 PNG 时采用前显示实际格式，禁止以错误扩展名交付。格式或落点发生变化不能沿用旧的写回授权。

### 统一编辑目录和上下文

轻量命令直接进入图像领域。需要页面的 edit_image_doc 作为同名工具任务前台等待，拒绝后台参数和转后台。按读到的目标、会话上下文与能力决定分支。每项必传 op，按所选操作携带目标和参数。值域、坐标、舍入、默认值及非法组合沿用相应的人工编辑操作。写入结果按实际改动生成，禁止模型提交根 ID 或伪造修订。复合批次按顺序在隔离副本求值，引用本批新增层用局部键，最终压成一次合法文档操作，不能表示时预检拒绝并明确拆分点，不得部分提交。

| 操作范围 | 输入与行为 |
|---|---|
| 上下文 | set_context 选层、目标面、工具设置、颜色或视口。select 以 rect、ellipse、lasso 或显式共享的 input_id 建选区，含替换、增、减、交、羽化、反选、全选、取消及会话撤销重做。sample 按坐标、来源及平均范围取色。只改当前运行在该文档的独立状态 |
| 文档与图层 | 读取目录、版本对比，按权限新建或打开、置入获准素材。文档内操作包括 rename、place、crop、resize_canvas、translate、add_layers、update_layers、duplicate_layers、remove_layers、reparent_layers、group、ungroup、merge。包括剪贴、颜色标记、锁定、混合模式、中性色、填充、调整、链与组移动、保留或删除裁外像素、向下/所选/可见合并。新建与整份恢复分别走已有画布和文档专用入口，整份恢复须摄影师明确确认 |
| 图像与蒙版 | mask 支持从选择创建、显示、启用、参数、应用、删除及反相。brush、erase、dodge、burn、fill、bucket、gradient、invert、transform、repaint 结合目标层与面、选区、采样源、笔尖、轨迹及对应工具参数。纯平移不重采样，像素层缩放旋转沿用 transform_image_layer。多选与组移动按手工计划整体提交，不能将共轴变换拆成各层独立绕中心旋转。复用手工支持矩阵，不强行为不支持的目标扩权 |
| 调整与资源 | 18 类调整逐项遵循「图像文档」版本 1 的完整设置，含色温、锐度、锐化蒙版、分通道与可移动色标。LUT 用已授权的 input_id 或合法表，禁止本机路径。已有资产引用先按复制语义校验 |
| 协同 | revert_run / reapply_run 使用同对话 run_id 和已读清单键。resolve_conflict 使用 resolution_id 与选定策略，写操作走下方权限检查。查看历史不改变摄影师视口 |

image_context 可再带显式分享的 selection_input_id。发送前可见的「仅限选区」默认开启。服务端从摄影师的选择生成不可放宽的范围上限，固定账号、文档、画幅、目标、R8 范围和授权批次。只分享形状作参考须摄影师清楚选择。范围继承到重试、运行续接、后台及所有修改入口，签发记录不能由模型重写。取消、反选、改选层或跨工具都不能扩大上限。以最终画布坐标求授权上限和工具覆盖的交集，已加载同一羽化形状时取最小值，不重复乘同一软边。任何零覆盖处保持原始 RGBA。禁止无法证明最终影响范围的组结构和整层属性变更、整份恢复及改变坐标的操作。可使用效果层配受限蒙版，前提是宿主和服务端可验证该层合成范围、不改既有剪贴关系，且无向外扩散的后续效果。否则只提供受限预览或重新请求授权，不提交。运行中的 context_id 绑定文档、运行及递增上下文版本。读、改、回看串行核对期望上下文，接受时冻结快照，重放复用已接受的输入。新运行默认空选择。没有选区和空覆盖度分开，后者不得退化为全选。示例 edit_image_doc({"document_id":"cwdoc_example","based_on_revision":"8","operations":[{"op":"select","shape":"rect","rect":{"x":20,"y":30,"width":80,"height":64},"mode":"replace"}]}) → {"context_id":"ctx_1","selection":{"empty":false,"bounds":{"x":20,"y":30,"width":80,"height":64}}}。

绘画、变换和导出可选 run_in_background，默认 false。所有客户端任务终态含 state。inspect_image 即使传 false 也拒绝该字段。工具卡片、转后台与取消沿用「耗时工具的等待参数与结果」「转后台与取消后台任务」及既有事件。场景行为不变。

示例 read_image_doc({"document_id":"cwdoc_example"}) → {"document_id":"cwdoc_example","revision":"8","canvas":{"width":800,"height":600},"layers":[],"changes_since_last_write":[]}。paint_image({"document_id":"cwdoc_example","based_on_revision":"8","code":"export default () => [{op:'fill',color:16777215,opacity:1}]","params_schema":{},"params":{},"seed":42}) → {"state":"succeeded","written_revision":"9","layer_id":"lyr_0123456789ABCDEFGHIJK"}。同层并发修改返回 {"status":"conflict","units":["layer:lyr_0123456789ABCDEFGHIJK:pixels"],"revision":"10"}。重新读取后才能重新规划。参数拒绝不入队，无权限、外发被撤回分别沿用运行门禁，锁定、失租、超限、编译失败按原因返回可读诊断，不带图片或代码。

### 协同事件与冲突解决

read_image_doc 可带 after_event（非负十进制字符串）。返回 events、next_event、has_more 及 history_gap。按文档 seq 升序每页最多 100 项。服务端依据实际确认的连续读取位置推进游标，客户端跳页、过期响应、工具失败或压缩不代表已读。read_image_doc 可选 changes_run_id 和不透明 cursor，返回与 run-changes 同源的 plan_id、event_seq、current_revision、pending_count、稳定条目键、状态、依赖、阻塞原因、next_cursor 及读取凭据 read_token。例 {"document_id":"cwdoc_example","changes_run_id":"ccrn_example"}。每页最多 100 项，按固定计划分页，同对话范围内按实际交付的键登记读取证据。revert_run 与 reapply_run 必须提交计划、凭据、scope 和 keys，服务端核对已读范围，整轮需完成连续分页。过期时重取。不能用仅有层 ID 的摘要推断第二次调色。包括 actor、kind、revision、可选 run_id、action_ids、target_action_ids、区域和原因。未传游标时从上一次已确认读取处开始。保留 changes_since_last_write 兼容摘要。截断需分页或重新读取，过期游标不可视为没有变化。

以下新增路由位于 /api/v1/creative/documents/{id}，要求同账号同项目的文档权限，写入按已有 creativeops 操作信封和幂等规则。字段非空，未注明可选的字段必填。摄影师决策需要 manual_write，助手通过内部工具适配器调用，不能给自己授权。

- POST /image-inputs 以 kind（selection、evidence、asset 或 lut）、revision 和已验证暂存 upload_id 或受权资产引用换取 input_id 和 expires_at。evidence 需绑定操作 ID 和目标，按「I5 写入证据」移交历史持有。选择还需画幅与 R8 覆盖度，禁止越界和类型替换。无权 404 not_found，过期或版本不符 409。
- GET /image-resolutions/{resolution_id} 返回目标、版本、依赖摘要、原因、允许的策略及按展示权发放的三个版本和冲突掩码的短期读取引用。只展示获准区域，失权不再签发。没有安全候选时只给重新规划或另存的入口。
- POST /image-resolutions/{resolution_id}/decisions。payload 示例 {"action":"delegate","at_revision":"15","run_id":"ccrn_example","region_input_id":"input_eyes_excluded","strategy":"apply_proposal"}。action 为 propose、delegate、revoke、keep_current、apply_proposal、manual 或 save_copy。at_revision 必填。delegate 还要求受托运行、冻结范围和策略。manual 需本地涂抹的候选引用。成功 200 返回 {"resolution_id":"res_example","state":"delegated","at_revision":"15"}，实际写入另给 written_revision 和 action_ids。每个方案另绑定服务端生成的事件高水位、候选摘要、目标定位、范围与策略。采用前在文档锁内检查新增事件及当前依赖，拒绝只靠 at_revision 判断新鲜度。授权仅限该冲突、指定区域与操作，服务端核对候选差异，拒绝出界或更换目标。撤销、超时、权限变化或计划过期即失效。错误 409 image_resolution_stale 时刷新比较，授权不足 403，失败无部分采用。
- 既有图像命令和助手任务冲突或需要预先授权时返回 resolution_id。策略 apply_destructive 的计划由工具预检产生，action=delegate 绑定目标集合，整层操作无需 region_input_id，受限区域模式禁止升级为整层操作。采用候选通过与人工相同的操作校验。无覆盖的建议可先预览。排除区由可信交互从冲突遮罩减去，授权以固定 R8 上限保存。局部解决只允许从已审阅的候选与当前结果之间选择。软边反向操作按有效覆盖在预乘色和 alpha 上插值，蒙版按单通道插值，沿用现有编辑器的量化规则。0 保留原始字节，255 取完整候选，半透区按相同算法核验，防止重复羽化。透明像素保留原始四通道，视觉差异可隐藏完全透明的颜色噪声。模型文字、工具参数或沙箱输出均不能代替摄影师授权。授予前的图像回看仍须通过外发门禁。

## api: ADD 图像客户端任务

登录页面在 /api/v1/creative 下调用。校验账号、项目、画布、文档及执行权限，所有对象拒绝额外字段及 null。操作按会话、代次和任务身份去重，复用平台错误信封。时间为 RFC3339。任务输入与输出引用「图像助手工具」「图像文档客户端任务」，不接受客户端指定作者或目标修订。

| 方法与相对路径 | 必填输入 | 成功 200 |
|---|---|---|
| POST /image-jobs/claim | session_id 非空字符串，kinds 非空渲染工具名数组，image_render 为 paint-v1。仅声明 positioning=true 的页面可以领取需区域坐标、锚点、刻度或测量能力的任务。scope=account 或旧版非空 canvas_id 二选一。前者按登录账号领取，后者只领指定画布。可选 document_id 优先当前文档 | {job:null} 表示无可领项，否则 job 含 id、kind、canvas_id（任务原画布）、document_id、revision、input、generation（正整数）、lease_token、lease_until、deadline_at。input 只含该类执行所需的冻结参数和目标，源码仅给认领者 |
| POST /image-jobs/{id}/lease | session_id、generation、lease_token | lease_until |
| POST /image-jobs/{id}/complete | 同续租，另传唯一分支 result 或 error。edit_image_doc 的 result 为操作序号对应的图像、蒙版或临时上下文候选，按冻结目标与允许的结果类型复核。作画 result 含 manifest_root_id 和 pixel_bounds，多层回包按局部键返回图像与可选蒙版清单，变换含按 I1 计算的 transform_source、pixel_bounds 与联动蒙版候选（需要时），回看及导出含 upload_id。请求开启原分辨率测量的回看另含 measurement，空区域显式标空，否则须给出区域内边界及质心。仅接受有界数值，不得用作写入依据。error 含 code 与最多 2000 字符的 message，绘画可附受限的 field 指令路径。只向助手反馈白名单原因和校验后的路径，不转发页面错误原文 | id、state、终态摘要 result。服务端校验目标、候选、类型、尺寸、资源上限与依赖后才采用 |
| GET /documents/{id}/image-jobs | 文档 ID | jobs 数组，仅未结束任务的 id、run_id、kind、state、revision、可选 layer_id，不含凭据、输入和代码 |

claim 的 kinds 另可带 refresh_preview。它返回同一领取结构，id 使用 cipreview_ 前缀，revision 为认领时冻结的目标版本，input 为空对象。续租和完成沿用相同端点，以预览请求表中的会话、代次和令牌核验，仅接受对应版本的预览 upload_id 或错误。通过校验的响应为 {"id":"cipreview_example","state":"succeeded","result":{"rendered_revision":"9"}}。成功请求用短期操作回执重放。旧租约不能删除较新请求。此分支不进入助手活动层列表。

工作区与 3D 场景共用同账号的串行调度，切换画布时继续执行，原画布、原文档及版本以服务端冻结记录为准。通知只唤醒同账号页面，不广播输入。

例如 POST /image-jobs/claim 发送 {"scope":"account","session_id":"page_a","kinds":["inspect_image"],"image_render":"paint-v1"}，收到 {"job":null}。POST /image-jobs/cijob_example/lease 发送 {"session_id":"page_a","generation":1,"lease_token":"opaque"}，成功返回 {"lease_until":"2026-12-16T12:00:30Z"}。已失租返回 409，错误码 image_job_lease_lost，页面释放资源并放弃候选。未知任务或越权 404 not_found，畸形输入 400 validation_failed。已接受任务的业务冲突写入 failed 结果，包含冲突单元，原请求重试读回相同结果。网络错误只重放同一完成请求。无任务的页面等下一次通知、重新聚焦或重连，不轮询。
