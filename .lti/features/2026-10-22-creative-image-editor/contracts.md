<!-- I4 在 I3 图像文档和 I2 文档命令基础上增加调整层。
2026-12-08 Epic v2 修订说明：
基于 `I0`（image-editor-spike）实测结论与 Owner 桌面级性能升级拍板，补齐 `I1` 开工所需的全部 8 项契约：
- `architecture: ADD 图像文档模块`（同步 A2 外置清单、原生 WGSL 非阻塞内核、三档动态硬件显存/Worker 池预算器、手动性能档位与独立 `creative_image_jobs`）
- `data: ADD 图像文档`、`data: ADD 像素分块`、`data: MODIFY 导出图来源`（保留既有场景语义不变，追加 `### 图像文档分支`）
- `api: ADD 图像文档命令`、`api: ADD 上传像素分块`、`api: ADD 导出图像文档`
- `patterns: ADD 图像编辑器分块着色`（原生 WGSL 2D 内核、非阻塞合成金字塔 + belowCache + 跨 mip 失效、动态硬件预算与手动性能档位、GPU Compute 笔触盖章及 2D 独立静态守卫）

后续子项开工前仍按阶段经 `lti epic revise` 迭代：
- I5：具名补齐 `patterns: MODIFY 客户端代码沙箱`（独立 `paint` 协议）、`data: ADD 图像文档客户端任务`（独立 `creative_image_jobs`）、`data: MODIFY 助手耗时工具任务与完成通知`、`api: MODIFY 耗时工具的等待参数与结果`、图像助手工具契约与通用文档 `run-changes` 扩展。
-->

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
  1. 读取与轻量参数编辑（图层属性/结构、蒙版参数、5 种调整图层、图层纯平移）在派发事务内复核 `data: 账号外发同意` 与读取基线，直接走 `creativeimagedoc` 领域入口。
  2. 需要像素合成、重采样或执行绘画代码的操作（`paint_image`、`transform_image_layer`[缩放/旋转]、`inspect_image`、`export_image`）经独立 `creative_image_jobs` 与 `creative_agent_tool_tasks` 派发至渲染端（与场景共用前端单调度循环按类型动态加载光栅引擎；打开的编辑器优先，否则画布页按需加载）；绘画代码在隔离沙箱经独立 `paint` 协议产出结构化绘制指令，经宿主专用 schema 校验后由画笔引擎渲染并保留代码/参数/`initial_params` 供重画；重采样变换完成事务校验 `layer:<id>:pixels` 单元版本防止覆盖并发手绘笔触。
  3. 终态结果原子回写并驱动前台同事务续跑或后台完成通知；摄影师通过扩展后的 `GET /api/v1/creative/documents/{id}/run-changes` 查看本轮改动清单并执行逐项恢复、同视口「对比改前」或整轮撤回。

## data: MODIFY 图像文档

`layered_image` 为受控内容类型，经通用文档端口写入。8 位 sRGB 快照记录画布尺寸、图层树、各面的 A2 不可变清单根、单位版本与图层像素逻辑包围盒。裁切保留像素时允许负偏移。以图层/蒙版面为冲突单元，含 meta 单元总数至多 4096；序列化快照至多 512 KiB（20 层+20 蒙版实测根载荷约 3.6 KB）。每版独立持有引用，历史恢复读取指定版本的原根，不调用通用内容修订的 display 查询。手绘笔迹保存为像素。I5 的助手生成图层另随绘画源码冻结所用画笔定义副本和版本，大段源码单独存不可变根。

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
