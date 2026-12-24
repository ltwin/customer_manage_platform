# 数据与存储契约

记录已交付的数据模型、访问语义与演进约定，适用于表、文档集合、分析数据集、搜索索引、向量集合、图及其他存储形态。
Epic 在自己的 contracts.md 定义目标数据契约，子 Change 引用批准版本；独立 Change 自行提 delta，归档后合入本文件。

起草要求（文档责任，不代表 CLI 已校验数据库配置或真实数据）：
- **必填**：业务用途、实际存储形态、逻辑/物理对象标识、主数据或派生数据角色、结构与身份、读写所有权、关键访问模式、约束与一致性、生命周期和演进方式。
- **按场景必填**：选择下方与实际用途匹配的设计项；一个对象可组合多类，产品名不决定唯一分类。未采用的机制说明原因或准确引用公共约定，不为填表新增存储、索引或中间件。
- **可选**：ER 图、文档形状图、属性图、数据流图、容量分析与调优实验；选择能解释模型的表达方式，不能用一张图替代文字语义。已有容量/延迟目标会影响设计时须给出依据，未知值标为待验证。
- 每个可独立交付的对象或紧密关联模型使用稳定的二级标题，内部用三级及更低标题。跨存储对象的名称应能区分，如“订单主记录”“订单搜索投影”，不要都叫“订单表”。
- 可直接引用仓库中的 DDL、JSON Schema、mapping、collection schema、图模型定义等权威文件，写准确路径/符号/版本和语义补充，不维护两份相互漂移的正文。模板不强制 SQL、ER 图、外键、固定字段或固定维度适用于所有存储。
- 不得只写“schema-less”“JSON”“vector”“节点关系”“最终一致”或 TODO；未知项标明问题、影响对象/子项与解决时点，不虚构默认值和产品能力。约束必须区分业务要求、数据库保证和应用/同步程序保证。

<!-- 以下为数据契约骨架；按实际模型填写，删除无关分支，不把模板注释作为已完成设计。
项目正文标题：## <稳定的数据对象或模型名称>
Epic/Change delta 标题：## data: ADD <名称>（修改为 MODIFY，删除为 REMOVE）
MODIFY 给出完整新章节。REMOVE 使用退役说明：原对象、原因、消费者、停写/停读顺序、保留或清理安排、替代/恢复路径；不用重写已删除模型的全部设计。

## <稳定的数据对象或模型名称>

### 用途与存储角色【必填】
- 业务用途与边界：存什么、不存什么，面向哪些读写场景。
- 存储：实际产品/引擎与相关版本或项目选型引用；说明采用哪些模型（可多选）。未定选型显式列为待决。
- 对象标识：库/命名空间、表/集合/索引/图等逻辑及物理名称，或名称生成规则。
- 角色：权威主数据、派生投影、缓存或临时数据；哪个来源决定冲突时的正确值。不能因选用了搜索或向量产品就自动认定它是派生数据。
- 所有权：负责维护的模块/服务，合法写入者与读取者；多个写入者时明确协调与冲突解决。

### 结构与身份【必填，表达方式随模型选择】
先定义业务粒度：一行/文档/事件/向量/节点/关系分别代表什么，身份如何生成、在哪个范围唯一、如何关联来源。
固定字段或属性可用下表；文档/图/向量也可用原生结构定义配合语义说明，不必伪装成 SQL 表。

| 字段/属性/路径 | 类型与表示 | 必须存在 | 缺失/null/默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| <实际名称> | <具体类型或 schema 引用> | <是/条件/否> | <明确区别> | <单位、精度、枚举、范围等> |

嵌套对象和数组定义元素形状或引用准确 schema。动态字段说明允许范围、命名/类型规则与校验责任，不能以“无固定 schema”为由省略结构约定。
区分业务身份、存储主键、分区/路由键、排序键；不要假定名为 primary key 的结构在所有产品中都保证唯一。

### 访问模式与保证【必填】
列出关键写入/更新/删除/查询/聚合/检索/遍历，给代表性输入与预期结果语义；只列实际使用的操作。
说明过滤、排序、关联或遍历边界；按访问模式解释索引/布局选择，选择不建索引也可写理由。
写清业务不变量及其执行者、一致性与写后可见性、失败后的可观察状态；涉及事务、并发或重复处理时写边界和处理规则。
有租户、敏感数据或权限隔离要求时，说明隔离键/过滤位置与访问边界；没有则说明适用范围。

### 按模型补充【只保留适用项】

| 实际模型/用途 | 应说明的设计决定 | 可采用的表达 |
|---|---|---|
| 关系型（如 MySQL） | 列类型/长度/精度、主键、唯一与检查约束、关系基数、删除/更新规则；外键由数据库还是应用保证；索引列顺序与查询依据、事务边界 | 字段表、DDL 或其引用；ER 图按需 |
| 文档（如 MongoDB） | 文档边界、嵌套/数组、嵌入还是引用及理由、动态字段/校验规则、文档增长边界、读写原子范围；索引和分片键按实际部署说明 | 代表性文档 + schema/校验规则；文档关系示意按需 |
| 分析/列式（如 ClickHouse） | 事实粒度、维度/指标含义、事件时间/时区；引擎、排序/主键与分区各自用途；写入批次、重复/迟到/更正数据语义、保留策略；有聚合视图时说明更新和回填 | 列定义/DDL、查询样例、聚合与数据流说明 |
| 搜索（如 Elasticsearch） | 文档 ID/来源、mapping、参与检索字段的分词或精确匹配语义、嵌套对象处理、过滤/排序/聚合字段；写后可见性；采用路由/别名时说明规则，mapping 演进和重建切换 | mapping 引用 + 样例文档/查询；全文字段说明 analyzer 的选择 |
| 向量（如 Milvus） | 对象/片段 ID、原始内容引用、向量来源及模型/算法版本、预处理/切分规则；稠密/稀疏等表示、维度规则（仅适用时固定）、相似度度量、索引选择依据、元数据过滤；更新/删除传播和模型变更后的重算切换 | collection schema、元数据样例、向量形状与检索条件；不用贴整段高维浮点数 |
| 图（如 Neo4j） | 节点标签/类型、关系类型/方向/两端、节点与关系属性、业务身份、基数与去重规则；约束由谁保证；关键遍历的起终点、深度/路径边界、节点删除后的关系处理 | 节点/关系定义表、属性图、代表性遍历；不要求改写成关系表 ER 图 |
| 其他或混合模型 | 用该存储的原生概念补充身份/布局、访问方式、约束、可见性和演进；如键值/宽列/时序需说明键组织、分区或时间窗口等实际决定 | 原生定义和操作样例；按用途组合上列分支，不强行套某一产品 |

这些是设计问题，不是要求产品必须支持的功能。具体能力、约束是否可强制、语法及默认值须按选用版本核实；不支持的保证要说明由谁实现或接受什么限制。

### 跨存储同步与派生数据【存在派生/复制关系时必填】
- 来源及关联：准确引用权威对象/字段、主数据 ID 与派生 ID 的映射；不复制上游完整定义。
- 生成链路：谁通过事件/CDC/任务等方式写入，转换规则及版本，更新与删除如何传播。
- 一致性：允许的延迟或待确认目标，重复/乱序/漏事件/部分失败如何处理，如何发现与修复偏差。
- 重建：来源是否足以重建，重放/回填范围及检查方式，新旧投影切换与失败恢复；不能重建时写保护与恢复安排。
共享链路可写在项目架构/模式或 Epic design 并准确引用；各数据契约只补本对象差异。

### 生命周期与演进【必填】
- 保留、过期、删除或归档规则；不自动删除也须说明，不为所有模型强制增加软删除字段。
- 本次新增/兼容调整/破坏性变更及受影响消费者。首次建模且无存量数据可明确写无需迁移。
- 有存量变更时说明适用的迁移/回填/重建/重嵌入步骤、双版本共存、切换顺序、完整性检查与恢复方式；具体执行脚本由 Change 实现。
- 回滚、前向修复或重建可恢复到什么状态；不可逆操作如实说明，不能用“可回滚”代替数据恢复方案。

### 表达与样例自查【必填】
至少给一个与所选模型一致的有效实例/结构定义引用和一个关键访问样例（含预期语义）。选用的表、图、schema、查询中的名称与类型必须一致。
关系型可用记录与查询，文档用 JSON 与访问路径，分析用事件/指标与聚合，搜索用文档与检索，向量用片段元数据与向量形状/过滤，图用节点关系与遍历。
可以引用可读的已有示例，不要求每类都写一套，不强制执行样例或提供真实生产数据。

-->

## 通用文档

### 用途与存储角色
- **用途**：画布文档的头、修订历史、引用登记和工作会话指针。类型载荷存放在内容修订里（`creative_content_revisions`），不在这些表中。
- **存储**：PostgreSQL。扩展 `creative_documents`，新增 `creative_document_revisions`、`creative_document_content_refs`、`creative_document_conversations`，迁移 `0072_creative_document_foundation`（合入 develop 时与 `0069`–`0071` 的生成路由迁移撞号，改号为 0072）。
- **角色**：
  - 文档行：权威主数据（当前修订、标题、单元修订号、回收站状态）。
  - 修订表：历史的唯一顺序来源。
  - 引用表：GC 持有登记。
  - 会话表：指针，不参与版本。
- **所有权**：只有 `creativedocument` 写入；`creativereference` 只读修订表和引用表来判定持有。

### 结构与身份

`creative_documents`（扩展，原有列不变）：

| 列 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `created_at` / `updated_at` | timestamptz | 是 | `clock_timestamp()`；每次写命令、进出回收站都更新 `updated_at` |
| `trashed_at` | timestamptz | 否 | null 表示不在回收站 |
| `unit_revs` | jsonb | 是 | 对象，键为单元名，值为正整数修订号；必须含 `meta`；键 ≤ 4096；CHECK `jsonb_typeof='object'` |

索引：`(account_id, type_key, updated_at DESC, id DESC)`、`(account_id, updated_at DESC, id DESC)`。

`creative_document_revisions`：

| 列 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `account_id`, `document_id`, `revision` | text, text, bigint > 0 | 是 | 主键 `(account_id, document_id, revision)` |
| `content_revision_id` | text | 是 | 该修订的快照；GC 持有方 |
| `title` | text ≤ 200 | 是 | 该修订时的标题，供整份恢复 |
| `actor_kind` | text | 是 | `photographer` / `agent` / `system`（CHECK） |
| `run_id` | text | 否 | `actor_kind = 'agent'` 时必填（CHECK） |
| `restored_from` | bigint | 否 | 由恢复产生时为来源修订号 |
| `changed_units` | text[] | 是 | 本修订推进了修订号的单元；整份恢复记为 `{'*'}`；新建记为 `{'*'}` |
| `annotated_units` | text[] | 是 | 本修订只做标注、未推进修订号的单元（如确认），缺省 `{}` |
| `removed_units` | text[] | 是 | 本修订删除的单元，缺省 `{}`；整份恢复记为空，由 `changed_units = {'*'}` 表示全部重置（实施审计补充） |
| `unit_revs` | jsonb | 是 | 本修订写入**之后**的完整单元修订号映射（与当时的文档头一致）；供旧版本读取、恢复钩子判断「当时是否已确认」等使用 |
| `created_at` | timestamptz | 是 | — |

索引：`(account_id, document_id, run_id, revision DESC)`；`(account_id, content_revision_id)`（GC 按快照判定持有时用）。

`creative_document_content_refs`：主键 `(account_id, document_id, revision, content_revision_id)`，索引 `(account_id, content_revision_id)`。每个修订登记一次它快照引用的全部内容修订。

`creative_document_conversations`：主键 `(account_id, document_id, canvas_id)`，列 `conversation_id text not null`、`updated_at`。

### 访问模式与保证
- **写命令**：锁文档行 → 版本检查 → 写内容修订、修订行、引用行 → 更新文档头，在一个事务里完成（design「一次命令的处理顺序」）。
- **读当前**：按 ID 读文档行和当前快照。
- **列表**：按 `(updated_at, id)` 倒序加过滤。
- **历史**：按 `revision` 倒序，可按 `run_id` 过滤。
- **保证方**：
  - 由数据库保证：修订号主键唯一、写入者 CHECK、`agent` 必带 `run_id`、`unit_revs` 为对象。
  - 由应用保证：每个修订行的 `unit_revs` 等于该修订提交时文档头的 `unit_revs`。
  - 由应用保证：修订号连续递增、单元修订号规则（D-I2）、回收站只读、文档行和最新修订行一致（D-I1）。

### 生命周期与演进
- **回填**：迁移为每份存量文档补一行修订（`actor_kind='system'`，`changed_units='{*}'`，标题和快照取当前值），并把文档头与这一行的 `unit_revs` 设为 `{"meta": revision}`。`internal.document` 再补 `body`，与 `meta` 相同。
- **彻底删除**：删除会话指针、引用行、修订行和文档行。快照内容修订（`text`、`plan`、`scene` 等非媒体类型）不在现有媒体 GC 的回收范围内（`backend/internal/creativemedia/gc.go` 的 `unheldMediaRevision` 只处理 `image` / `video` / `audio`），首版保留为无入口数据，**不承诺物理回收**。被快照引用的媒体在失去全部持有方后，照常由媒体 GC 回收。
- **回滚**：存在 `system` 以外写入者的修订行，或存在 `trashed_at` 时拒绝回滚，前向修复。
- **GC**：`LiveOwnerCondition` 增加修订表的 `content_revision_id` 和引用表两行，只扩大持有范围。

## 场景文档

### 用途与存储角色
- **用途**：保存 3D 场景的编排，包括对象树、变换、环境、渲染设置和单元版本。不保存几何（几何在模型内容里）、GLB 字节、生成代码和导出图。
- **存储**：PostgreSQL。
  - 通用文档层：`creative_documents` 行，`type_key = 'scene'`。
  - 修订：`creative_document_revisions`。
  - 引用：`creative_document_content_refs`。
  - 每个修订的全文快照：一条 `creative_content_revisions`，内容类型 `scene`。
  - 通用文档的表（文档行、修订、引用、工作会话）由通用文档底座 change 交付，本条目只定义 `scene` 类型的载荷、单元和引用登记。
- **角色**：权威主数据。`creative_documents.content_revision_id` 指向当前快照；修订表是历史的唯一顺序来源。
- **所有权**：只有 `creativescene` 写入，摄影师和助手都经场景命令；画布命令层只在新建 `core.scene` 节点时同事务创建文档。读取方是场景接口、画布节点视图和助手工具。

### 结构与身份
- 文档 ID 形如 `cwdoc_<uuid>`，账号内唯一。对象 ID 形如 `sobj_<21位 nanoid>`，由客户端生成，场景内唯一，删除后不复用。不复用由客户端随机生成来保证；服务端只拒绝与当前快照重复的 ID，不查历史。
- 快照载荷（`creative_content_revisions.payload`，`schema_version = 1`，≤ 512 KiB）：

| 路径 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `scene.environment.sky.kind` | `"procedural"` \| `"hdri"` \| `"color"` | 是 | 新建场景为 `procedural` |
| `scene.environment.sky.sun_elevation_deg` | number −10…90 | `procedural` 时 | 新建为 35；0° 为地平线，90° 为天顶 |
| `scene.environment.sky.sun_azimuth_deg` | number 0…360 | `procedural` 时 | 新建为 135；0° 指向 +Z，90° 指向 +X（与 three.js Sky 示例的 `azimuth` 相同） |
| `scene.environment.sky.turbidity` | number 1…20 | `procedural` 时 | 新建为 3 |
| `scene.environment.sky.hdri` | string，内置 HDRI ID（`^[a-z0-9_]+@[1-9][0-9]*$`） | `hdri` 时 | — |
| `scene.environment.sky.color` | `#rrggbb` | `color` 时 | — |
| `scene.environment.ambient` | `{color:#rrggbb, intensity:0…10}` | 是 | `{#ffffff, 0.4}` |
| `scene.environment.fog` | `{color:#rrggbb, near>0, far>near}`（three.js `Fog`，米）或 null | 是 | null |
| `scene.render.mode` | `"clay"` \| `"lit"` | 是 | `clay`；只影响编辑器默认显示，导出时另行指定 |
| `scene.render.exposure_ev` | number −10…10（曝光补偿，档） | 否 | 0；只作用于 `lit`（编辑器的最终渲染、`lit` 导出、`render_view` 的 `lit`）：渲染时 three.js `toneMappingExposure = 2^exposure_ev`。白模、线稿和材质预览不受影响（修订 v10） |
| `scene.render.engine` | `"workbench"` \| `"realtime_gi"`（渲染器） | 否 | `workbench`；只决定最终渲染怎么出图（编辑器的最终渲染、`lit` 导出、`render_view` 的 `lit`）。`workbench` 是光栅化渲染；`realtime_gi` 在其上加入屏幕空间的间接光、反射与接触阴影，并在满足上限的 WebGPU 设备上用世界空间追踪补上屏幕外的反射和漫反射（`scene-world-space-gi`；兼容模式、设备不支持或场景过大时只做屏幕空间，不改写场景），视口停止操作后收敛，导出和 `render_view` 多帧累积（`scene-webgpu-renderer` design「渲染器与显示模式」）。白模、线稿、线框和材质预览不受影响；正交视图按 `workbench` 显示。只计入 `lit` 的渲染指纹，值为 `workbench` 时不计入；`realtime_gi` 计入时连同世界空间追踪的版本号一起计入（`scene-world-space-gi` S2 起为 1），所以 S2 上线后已有的实时 GI `lit` 导出各显示一次「场景已更新」，`workbench` 的 `lit` 和 `clay`、`line` 不受影响，指纹版本前缀不升级。`path_tracing` 由后续 Epic 加入，现在写入返回 400 |
| `scene.render.resolution` | `"1k"` \| `"2k"` \| `"4k"` \| `"8k"`（输出分辨率） | 否 | `2k`；导出图（`clay`、`line`、`lit`）的长边分别为 1024、2048、4096、8192 px，短边按摄像机的画幅比例。不影响视口、`render_view`（JPEG，长边 1024）和缩略图。不计入渲染指纹 |
| `scene.render.transparent_background` | boolean（透明背景） | 否 | `false`（持久化快照在值为 `false` 时省略该键、仅在 `true` 时写入 `"transparent_background": true`；场景读取接口、修订读取接口与 `read_scene` 始终补齐返回布尔值）；开启后，跟随场景设置的白模（`clay`）和材质光照（`lit`）导出图里相机直接看到天空的像素（天空、纯色背景、太阳圆盘、夜空的月亮与星星和银河）透明（`alpha = 0`），物体照旧由天空、太阳、月光、环境反射和灯光照亮，金属与镜面映出的天空保留；抗锯齿与景深边缘按覆盖率输出半透明，玻璃等透射材质与体积物件保留场景内的物理透射、折射与反射，并对空背景输出单通道 W3C `source-over` 合成用的近似标量透明度；`1k` 至 `8k` 均按选定分辨率编码为无损 `image/png`。编辑器的最终渲染模式在视口背景显示棋盘格，白模、材质预览保持原有中性灰背景，线框不变。线稿（`line`）不受影响，仍是白底 `image/png`；助手回看（`render_view`）和缩略图不受影响。助手 `export_shots` 另可按次显式指定 `transparent_background` 覆盖本设置而不改写快照（见 `data: 场景客户端任务`、`data: 导出图来源`）。计入 `clay` 和 `lit` 的渲染指纹（`line` 不计入），有效值为 `false` 时省略该键，存量导出图不因本次上线变为过时 |
| `scene.objects[]` | 对象数组，≤ 2000 | 是 | 新建为一个内置地面 |
| `objects[].id` | string | 是 | 见身份规则 |
| `objects[].kind` | `"primitive"` \| `"model_instance"` \| `"light"` \| `"camera"` \| `"group"` | 是 | `model_instance` 自 C2 起可写入 |
| `objects[].name` | string ≤ 80 字符 | 是 | 可为空串 |
| `objects[].parent_id` | string 或 null | 是 | null 表示根；可指向同一快照内任意 `kind` 对象（见 `data: 场景任意父子层级与合并模型`）；不能成环 |
| `objects[].order` | integer ≥ 0 | 是 | 同一父对象下的兄弟顺序，兄弟之间不重复 |
| `objects[].transform` | `{position:[3], rotation:[4]（单位四元数 x,y,z,w）, scale:[3]（每项 0.001…1000）}` | 是 | 数值有限；位置每轴 ±100000 m |
| `objects[].visible` / `locked` | boolean | 是 | `true` / `false` |
| `objects[].primitive` | `{builtin:"<name>@<ver>", params:{…}, faces?}` | `kind=primitive` 时 | `builtin` 必须在服务端登记的内置清单里（C1 交付清单）；`params` 外形同模型参数值 |
| `objects[].primitive.faces` | object，结构同 `data: 模型内容` 的 `model.faces` | 否 | 面级材质分配（C5b，修订 v13）。基础体不在物件间共用，分配直接记在物件内容上，改它只涉及 `object:<id>:content`，不产生模型修订。基础体只有一个网格，`meshes[]` 至多一项，`path` 固定为 `[["", 0]]`、`primitive` 为 0；区间 ≤ 256 个。保留还是作废只按 `data: 场景内置基础体` 的 `topology` 声明判断（编辑器与服务端同一规则），改了声明里的参数即清空，见 `api: 提交场景命令`；指纹只用于加载时兜底核对 |
| `objects[].model` | `{content_revision_id}` 或 `{builtin}` | `kind=model_instance` 时 | 二者恰好写一个（scene-pose-system 子项 3）。`content_revision_id` 必须是本账号 `model` 类型、`ready` 且可展示的内容修订；`builtin` 必须是 `data: 内置模型库` 清单里的条目 ID，否则返回 400 `creative_model_unavailable`。内置模型的实例不能做面级材质分配，有效槽位取清单条目的 manifest |
| `objects[].material_slots` | `{<slot_id>:{preset, params, maps?, mapping?, alpha_mode?, alpha_cutoff?}}` | 否 | 贴图与透明方式见下方「材质贴图」（修订 v17）。缺省 `{}`；`preset` 匹配 `^[a-z0-9_]+@[1-9][0-9]*$`；`params` 是平铺对象，≤ 32 键，值为 number/string(≤80)/boolean。键对应物件的有效槽位（修订 v13）：基础体为 `main` 加 `primitive.faces` 分出的槽位，模型实例为模型的有效槽位（`data: 模型内容`）。服务端不按槽位清单校验键（与 C5 相同），不在有效槽位里的键照常保存、渲染时不用 |
| `objects[].light` | 按 `type` 区分，字段与 three.js 灯光类同名同义，见下方「灯光」 | `kind=light` 时 | 只有 `type` 必填，其余缺省取 three.js 默认值，存储时补齐 |
| `objects[].pose` | object，键为骨骼，见下方「姿态」 | 否 | 基础姿态（scene-pose-system 子项 4）：只在 `kind=model_instance` 且模型带骨架时允许。缺省 `{}`，空对象存储时去掉；没写的骨骼保持静止姿势 |
| `objects[].camera` | `{focal_mm:8…800, sensor_mm:[w,h]（各 1…100）, aspect:"<w>:<h>"（各 1…32 的整数）, near>0, far>near（米，同 three.js `PerspectiveCamera`）, label≤40, depth_of_field:bool, f_stop:0.5…64, focus>0（米，同 three.js `PerspectiveCamera.focus`）, focus_object_id:物件 ID 或 ""}` | `kind=camera` 时 | 各字段可省略，缺省 `{35,[36,24],"3:2",0.1,1000,"",false,2.8,10,""}`，存储时补齐；景深四个字段为修订 v8 新增，旧快照在读取时补齐。朝局部 −Z 看（three.js 摄像机约定）；视场角按画面长边对应传感器长边算出：`tan(fov/2) = max(sensor_mm) / (2·focal_mm) / max(画幅宽高比, 1)`，`fov` 为 three.js 的垂直视场角（修订 v8），不写 three.js 的 `fov`。`focus_object_id` 非空时按该物件原点沿视线方向的深度对焦：写入时必须指向修改后场景里的 `primitive`、`model_instance` 或 `group`，且不是摄像机自己；之后目标被删除不算违反契约，按 `focus` 对焦。写空字符串取消对焦物件（按键合并下 `null` 等于没写）。`depth_of_field = true` 时，白模导出按光圈和对焦虚化（design「渲染模式与导出」） |
| 单元（存于底座的 `creative_documents.unit_revs`，不在载荷里） | — | — | 场景的单元为 `environment`、`render`、`objects`，以及每个对象的两个单元：摆放 `object:<id>`（`name`、`transform`、`visible`、`locked`）和内容 `object:<id>:content`（`primitive`、`model`、`material_slots`、`pose`、`light`、`camera`）；`meta` 由底座保留。`parent_id` 和 `order` 由 `objects` 管：它负责对象的存在性、层级和兄弟顺序 |

- **引用表**：`creative_document_content_refs` 记录每个修订引用的所有模型和图片 `content_revision_id`（图片自修订 v17）。内置模型（`model.builtin`）不是账号内容，不进引用表。
- **材质贴图**（修订 v17，C5c1）：槽位值的可选字段，只在 `preset = principled@1` 时允许，写在其他预设上返回 400 并指出字段。修订 v20（C5c2）：内置贴图材质（材质目录里 `kind = textured` 的预设，见 `data: 内置贴图库`）也接受 `mapping`、`alpha_mode`、`alpha_cutoff`，但不接受 `maps`（贴图由目录给出），写了返回 400；`mapping` 省略时存储为 `{kind:"triplanar", size_m:<目录里的真实尺寸>, rotation_deg:0, normal_strength:1}`，`alpha_mode` 省略时补 `opaque`。`params` 的键与范围同 `principled@1`（助手工具层按目录校验，命令接口照旧只校验外形），与目录的贴图相乘，规则同下；没写的参数取目录条目的缺省值。目录里没有的预设 ID 照旧只校验格式，但带了这三个字段时返回 400（无从判断是不是内置贴图材质）。

| 字段 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `maps` | object | 否 | 键为 `base_color`、`normal`、`roughness`、`metalness`、`ao`、`emissive`（scene-pose-system 子项 2），至少一个；未知键返回 400 |
| `maps.<kind>.content_revision_id` | string（`ccrv_…`） | 是 | 本账号 `image` 类型、`ready` 且可展示的内容修订，校验与模型引用相同；否则返回 400 `creative_image_unavailable` |
| `maps.<kind>.channel` | `"r"` \| `"g"` \| `"b"` \| `"a"` | 否 | 只对 `roughness`、`metalness`、`ao` 有效，缺省 `r`，存储时补齐；写在 `base_color`、`normal`、`emissive` 上返回 400。glTF 的打包 ORM 图可以三项都指定同一张图，分别取 `r`、`g`、`b` |
| `mapping` | object | 否 | 只在有 `maps` 时允许；有 `maps` 而没写时存储为 `{kind:"triplanar", size_m:1, rotation_deg:0, normal_strength:1}` |
| `mapping.kind` | `"triplanar"` \| `"uv"` | 否 | 缺省 `triplanar`：按物件空间的米铺开，物件缩放时不拉伸（同 Blender 的 Box 投影）。`uv` 用模型的 `TEXCOORD_0`；模型没有 UV 时按三平面投影显示，编辑器和助手都会被提示。助手按 manifest 的 `uv = false` 判断（修订 v18），旧模型没有这个字段时不提示；基础体都带 UV |
| `mapping.size_m` | number 0.01…100 | 否 | 只在 `triplanar` 时允许，缺省 1：一块贴图的宽度（米），高度按图片宽高比 |
| `mapping.repeat` | `[u, v]`，各 0.01…1000 | 否 | 只在 `uv` 时允许，缺省 `[1, 1]` |
| `mapping.rotation_deg` | number 0…360 | 否 | 缺省 0 |
| `mapping.normal_strength` | number 0…4 | 否 | 缺省 1；没有法线贴图时也允许保存 |
| `alpha_mode` | `"opaque"` \| `"clip"` \| `"blend"` | 否 | 对应 glTF 的 OPAQUE / MASK / BLEND。缺省 `opaque`；有 `maps` 时存储时补齐。不带基础色贴图也允许，此时透明度只来自 `opacity` |
| `alpha_cutoff` | number 0…1 | 否 | 只在 `alpha_mode = clip` 时允许，缺省 0.5，存储时补齐 |

  - 贴图与常数参数相乘，语义同 three.js 和 glTF：基础色 = `color` × 贴图（按 sRGB 读取）；糙度、金属度 = 参数 × 所选通道；AO 只压暗间接光；法线贴图是切线空间，OpenGL 约定（+Y 朝上，同 glTF、Blender），乘 `normal_strength`；自发光 = `emissive` × 贴图（按 sRGB 读取）× `emissive_intensity`，同 glTF 的 `emissiveTexture`，`emissive` 为黑色时贴图不起作用（scene-pose-system 子项 2）。除基础色和自发光外按线性读取。
  - 透明方式：`opaque` 忽略贴图的透明通道，`opacity`、`transmission` 的行为与修订 v17 之前完全相同；`clip` 把 `opacity × 贴图透明通道` 低于 `alpha_cutoff` 的部分挖掉，留下的部分完全不透明，挖掉的部分不投影，屏幕外反射和探针 GI 里同样挖空；`blend` 把贴图透明通道乘到 `opacity` 上，按半透明物件处理（与 `opacity < 1` 相同），即使整张贴图都不透明。
  - 顶点色（scene-pose-system 子项 2）：`principled@1` 的 `params` 加布尔参数 `vertex_color`，缺省 `false`。打开时基础色再乘模型的 `COLOR_0`（按线性读取，同 glTF），与基础色贴图同时生效；带透明通道的 `COLOR_0` 只取 RGB。模型没有 `COLOR_0`、基础体和内置贴图材质上，这个参数不起作用。参数在材质目录里定义，命令接口照旧只校验外形。修订之前，没有分配材质的槽位按 GLB 自带的常数显示时已经带顶点色，这条规则不变。
  - 白模、线稿和线框不看材质（与 Blender 相同），贴图和透明方式都不体现；材质预览、最终渲染、`render_view` 和 `lit` 导出体现。
  - 单个场景最多引用 64 张不同的图片（跨所有槽位去重计数），超出返回 413 `creative_size_limit`。这是初始值，C5c1 实测后调整；scene-pose-system 子项 2 用带贴图的角色加布景实测，验收时决定是否调整。
- **姿态**（scene-pose-system 子项 4）：模型实例的基础姿态，是各骨骼相对静止姿势的变化。有骨骼通道的骨骼按通道求值（`data: 场景时间线`），没有通道的取这里的值，所有分镜共用。

| 键 | 值 | 约束 |
|---|---|---|
| 标准骨骼名（`patterns: 标准人形骨骼` 的骨骼列表） | `{rotation?: [x,y,z,w], position?: [x,y,z]}` | 模型有人形映射（`model.rig.humanoid`，内置素体也有）时才允许；不要求这根骨骼在映射里，缺少的骨骼按 patterns 把旋转传给子骨骼。`rotation` 是标准空间里相对模型静止姿势的变化（patterns 的 p_b，修订 v12），套用时换成 q_b = r_b · p_b；单位四元数即静止姿势。`position` 只允许在 `hips` 上：骨盆相对静止位置的位移，标准空间的米，按模型尺寸，随实例缩放 |
| `node:<节点下标>` | `{rotation: [x,y,z,w]}` | 下标必须是模型骨架摘要（`manifest.skeleton`）里的关节，用于没有人形映射的骨架。旋转乘在节点的静止局部旋转之后：局部旋转 = 静止局部旋转 · rotation |

  - 每项至少一个字段；同一模型实例最多 512 个键（关节上限）。
  - 四元数写入时长度与 1 的差 ≤ 1e-3，存储时归一化、取 w ≥ 0 的一半（q 与 −q 是同一旋转，统一后同一姿态只有一种存法），再保留 6 位小数；骨骼通道的关键帧不统一符号，相邻关键帧靠符号走最短弧；位移每轴 ±100 m，存储时保留 5 位小数。等于静止姿势的项（单位四元数、零位移）存储时去掉。
  - 与模型的兼容：标准骨骼名要求模型有人形映射；`node:` 键在实例换到骨架指纹不同的模型后失效。不兼容的键由换模型的操作按 `drop_incompatible_pose` 去掉，否则返回 400（`api: 场景时间线命令`「交互规则」）。
  - 渲染指纹按求值后的 `pose` 计入（物件整体计入指纹）。求值结果先按上面的存储规则规范化（归一化、取 w ≥ 0、限定小数位、去掉静止项）再计入，所以骨骼通道在某一帧取静止值，与这根骨骼没有姿态，指纹相同（修订 v12）。没有姿态时字段省略，已有场景的指纹不变。
- **灯光**（字段与 three.js 同名同义，渲染时原样赋给对应的灯光类）：

| `type` | three.js | 字段与缺省 |
|---|---|---|
| `directional` | `DirectionalLight` | `color`（#rrggbb，#ffffff）、`intensity`（0…1000，1）、`cast_shadow`（false） |
| `point` | `PointLight` | 以上三项，加 `distance`（米，≥ 0，0 表示不截断，缺省 0）、`decay`（0…10，2） |
| `spot` | `SpotLight` | `point` 的全部字段，加 `angle`（弧度，光锥中心到边缘的半角，0 < angle ≤ π/2，缺省 π/3）、`penumbra`（0…1，0） |

  - 写了该类型没有的字段返回 400 并指出字段（例如点光写了 `angle`）。
  - `intensity` 的含义同 three.js 默认的物理光照：点光和聚光为坎德拉（cd），平行光为 three.js 的强度值。
  - 方向：平行光和聚光沿物件局部 −Z 照射，与 three.js 摄像机、Blender 灯光一致。three.js 的 `target` 不进格式，渲染时由旋转算出；平行光的位置只影响阴影范围。
- **命名原则**（修订 v7）：助手要写的字段与 three.js 同名同义；three.js 没有对应字段的，保留带单位的名字（`sun_elevation_deg`、`focal_mm`、`sensor_mm`）。不接受别名，写错名字返回 400 并指出字段。变换的 `rotation` 保持四元数：three.js 里它对应 `quaternion`（three.js 的 `rotation` 是欧拉角），但两者长度不同，写错会被拒绝而不会悄悄出错，C3 试用中助手也全部写对。

### 访问模式与保证
- **读当前**：按文档 ID 读文档行和当前快照；同时批量读引用的模型修订摘要（manifest、生成参数、名称提示，不含代码和地址）和图片修订摘要（宽高、MIME、是否可用，修订 v17）。图片像素由编辑器按修订另取媒体读取票据（`role = original`），不经场景接口。GLB 和缩略图由编辑器按模型修订另取媒体读取票据（C2 修改）。内置模型不在模型修订摘要里：编辑器用随代码发布的清单副本，GLB 经 `api: 读取内置模型文件` 读取（scene-pose-system 子项 3）。
- **写**：在文档行锁内（`SELECT … FOR UPDATE`）检查单元版本 → 应用 → 校验全部不变量 → 写新快照、修订行（`actor_kind`、`run_id`、`changed_units`、`restored_from`）和引用行 → 更新文档行的 `revision` 和 `content_revision_id`。整个过程在一个事务里，失败则不产生任何修订。
- **不变量的保证方**：
  - 由应用保证：对象 ID 唯一、父子无环、`order` 不重复、引用的模型和图片可用（内置模型按清单判断）、单元版本单调。图片的可用性只在它第一次出现在场景里时检查，已被当前修订引用的图片批量复核，与模型相同（修订 v17）。
  - 由数据库保证：修订号主键唯一、`account_id` 限定、内容类型 CHECK。
- **历史**：按 `revision DESC` 分页列出修订；`changed_units` 直接读，不比对快照。

### 生命周期与演进
- 进回收站与彻底删除沿用通用文档层。彻底删除时删除修订行和引用行，之后模型修订和图片修订失去持有方，可被 GC 回收。
- 内容类型 CHECK 加 `scene`。回滚时如已有 `scene` 内容则拒绝，前向修复。
- 快照 `schema_version` 升级时，读取端兼容旧版本，写入只写新版本；不做批量回填。
- 例外：修订 v7 的改名（雾和摄像机的 `near_m`/`far_m` → `near`/`far`，灯光 `range_m` → `distance`、`angle_deg` → `angle` 并补 `decay`）发生在上线之前，生产库没有场景数据。由一次迁移改写已有的场景快照，`schema_version` 仍为 1，不保留旧字段的读取兼容。旧的 `angle_deg` 没有定义是整锥角还是半角，也从未渲染过，迁移按整锥角换算（`angle = angle_deg / 2`，换成弧度）；2026-10-18 开发库里没有灯光物件。
- 修订 v8（C4 起草时）：摄像机视场角改为画面长边对应传感器长边（原为固定按 `sensor_mm[1]` 算垂直视场角，竖幅画面比同焦距的全画幅相机窄约 1.5 倍）。只改渲染端的换算，字段外形和存储不变，不迁移；默认传感器下 3:2 横幅的画面不变，助手已建的非 3:2 摄像机和 `render_view` 临时视点的取景随之改变。
- 修订 v8（C4 起草时）：摄像机新增 `depth_of_field`、`f_stop`、`focus`、`focus_object_id`。不迁移：读取时补齐默认值（服务端解码时补齐，读取场景的响应里也带齐），之后的写入按完整字段存储。「空物体」是没有子物件的 `group`，不新增 `kind`。
- 修订 v10（C5 起草时）：`render` 新增 `exposure_ev`。灯光按 three.js 的物理单位（坎德拉），室外有太阳和只有几盏灯的室内亮度差几个数量级，固定曝光无法同时照顾两者，所以由场景自己定曝光，与摄影里按场景定曝光一致；用「档」而不是倍数，与相机的曝光补偿、Blender 色彩管理的曝光相同。不迁移：读取时补 0，读取场景的响应里也带齐。
- 修订 v13（C5b 起草时）：基础体的 `primitive` 新增可选的 `faces`。不迁移：没有这个字段就是没有面分配。回滚到不认识它的后端会读取失败，只做前向修复。
- 修订 v17（C5c1 起草时）：材质槽新增可选的 `maps`、`mapping`、`alpha_mode`、`alpha_cutoff`，引用表开始登记图片。不迁移：没有这些字段就是没有贴图、`opaque`，渲染与之前相同。改了 `maps` 的槽位会进入渲染指纹（指纹已整体计入 `material_slots`），已有的 `lit` 导出图照常提示过时；没改的场景指纹不变。回滚到不认识这些字段的后端会读取失败，只做前向修复。
- 修订 v20（C5c2 起草时）：`kind = textured` 的预设可以带 `mapping`、`alpha_mode`、`alpha_cutoff`。只放宽校验，不迁移；旧编辑器不认识这些预设，按未知预设显示中性灰，所以前后端同一版本上线。内置贴图不进引用表，也不计入单场景 64 张图片的上限。
- `scene-webgpu-renderer` R2：`render` 新增 `engine` 和 `resolution`。两者是场景的渲染设置而不是本机偏好，这样编辑器、`render_view` 和导出看到同样的画面，摄影师、其他标签页和助手也一致。不迁移：读取时补 `workbench`、`2k`，读取场景的响应里也带齐。回滚到不认识这两个字段的后端会读取失败，只做前向修复。
- scene-pose-system 子项 2（外部 GLB 导入）：`maps` 加 `emissive`，`principled@1` 加参数 `vertex_color`。不迁移：没有这两项就是没有自发光贴图、不乘顶点色，渲染与之前相同；自发光贴图的图片进引用表、计入 64 张上限，与其他贴图相同。旧编辑器不认识 `emissive` 键会读取失败，前后端同一版本上线，回滚只做前向修复。OpenAPI 的 `CreativeSceneTextureMaps` 加可选的 `emissive`。
- scene-pose-system 子项 3（蒙皮人形角色）：`objects[].model` 可以写 `{builtin}`（`data: 内置模型库`），与 `content_revision_id` 二选一。不迁移：已有物件都是 `content_revision_id`。渲染指纹按 `builtin` 的条目 ID 计入模型身份（条目发布后不变，与内容修订 ID 同样稳定），没有内置模型的场景指纹不变。OpenAPI 的场景模型引用改为二选一的两种结构。旧编辑器和旧后端都不认识 `builtin`，前后端同一版本上线，回滚只做前向修复。
- `scene-transparent-background`：`render` 新增 `transparent_background`（缺省 `false`），经 `set_render` 按键合并读写（非布尔值或 `null` 返回 400 `validation_failed`）。不迁移：存储层（`encodeScene`）在值为 `false` 时省略该键、仅在值为 `true` 时写入 `"transparent_background": true`，而内存模型与全部读取出口（读取场景、读取历史修订、`read_scene`、冲突报告）始终返回完整布尔值；OpenAPI 的 `CreativeSceneRender` 增加必返的 `transparent_background`，`CreativeSceneRenderPatch` 增加可选的 `transparent_background`。未开启透明背景的新建或编辑场景（以及开启后又关回的最新修订）在库内不含该键，回滚到旧后端完全可读；已写入 `transparent_background: true` 的历史修订仍可能用于历史读取或恢复，关闭开关只影响新写入的修订。前后端与 worker 同版本上线，含 `true` 的修订适用既定的前向修复策略。
- scene-pose-system 子项 4（姿态模式）：模型实例新增 `pose`，内容单元随之包含它。不迁移：没有这个字段就是静止姿势，画面与渲染指纹都不变。旧编辑器不认识 `pose`，会按静止姿势显示，前后端同一版本上线，回滚只做前向修复。

## 场景内置基础体

### 用途与存储角色
- **用途**：服务端校验 `objects[].primitive` 的依据，也是前端几何生成和参数面板的参数来源。
- **存储**：代码仓库中的一份 JSON，`backend/internal/creativescene/builtins.json`，经 Go `embed` 读入。不进数据库。
- **派生**：`make generate` 原样复制到 `frontend/src/creative-scene/builtins.gen.json`，`make generate-check` 比对漂移。前端不得手写另一份。

### 结构与身份
- 每项的身份是 `<name>@<version>`。版本一经发布，参数和几何语义就不再改变；需要改动时发布新版本（如 `box@2`），旧版本继续可读、可渲染。
- 每项字段：`builtin`、`label`、`mount`（`floor` / `wall` / `ceiling` / `free`）、`params`。`params` 的格式同 `patterns: 几何模块契约` 的参数定义：`number` 必带 `default`、`min`、`max`，可带 `step`、`unit`；`integer` 同 `number`；还有 `boolean`、`enum`、`color`；每项可带 `label`。
- `topology`（修订 v13，C5b）：会改变网格结构（三角形的数量或顺序）的参数。写法为参数名列表，数值参数可写成 `{"param": "<name>", "zero_split": true}`，表示只有在 0 与非 0 之间切换才改变结构。它是基础体面分配保留与否的唯一依据：编辑器和服务端都只按它判断（`api: 提交场景命令`），不各自比指纹。声明可以保守（列出的参数改了未必真改变结构），不能遗漏：前端测试对每个基础体，在列表以外的每个参数的最小值、默认值、最大值及若干随机值上，断言拓扑指纹（`data: 模型内容`）不变。
- 首批清单（单位为米，Y 轴向上，正面朝 +Z）：

| builtin | mount | 参数（默认值，范围） | `topology`（修订 v13） |
|---|---|---|---|
| `ground@1` | floor | `size`（40，1…1000） | — |
| `box@1` | floor | `width`、`height`、`depth`（各 1，0.01…1000） | — |
| `cylinder@1` | floor | `radius_top`（0.5，0…500）、`radius_bottom`（0.5，0.001…500）、`height`（1，0.01…1000）、`radial_segments`（integer 32，3…128） | `radial_segments`；`radius_top` 在 0 与非 0 之间切换（为 0 时没有顶盖） |
| `sphere@1` | floor | `radius`（0.5，0.01…500）、`segments`（integer 32，8…128） | `segments` |
| `plane@1` | wall | `width`、`height`（各 2，0.01…1000） | — |
| `stairs@1` | floor | `width`（1.2，0.1…100）、`step_count`（integer 8，1…100）、`step_height`（0.18，0.01…2）、`step_depth`（0.28，0.01…5） | `step_count` |
| `arch@1` | floor | `width`（2，0.2…100）、`height`（3，0.2…100）、`depth`（0.5，0.05…20）、`opening_width`（1.2，0.1…100）、`opening_height`（2.2，0.1…100） | `width`、`height`、`opening_width`、`opening_height`（轮廓的三角剖分随这些尺寸变化；`depth` 只是挤出长度，不影响） |

### 访问模式与保证
- **服务端校验**：`builtin` 必须在清单中；`params` 的键必须属于该项，类型和单项范围必须符合；缺省的键在写入时补成默认值，所以快照里的参数总是完整的。跨参数约束（如门洞开口不超过外框）不由服务端校验，由几何代码收缩处理。
- **前端**：每个清单项都有一个几何函数。前端测试断言清单与几何函数一一对应。

### 生命周期与演进
- 新增基础体或新版本只改这份 JSON 和前端几何代码，不需要迁移。
- 删除或修改已发布版本属于破坏性变更，不允许。
- 修订 v13：每项新增 `topology`。只改 JSON 与前端测试，不需要迁移；新增基础体或新版本时必须同时声明。

## 模型内容

### 用途与存储角色
- **用途**：可复用的几何物件，由场景实例和资产库资产共同引用。
- **存储**：
  - `creative_contents.kind = 'model'`。
  - 每个版本一条 `creative_content_revisions`（`schema_version = 1`）。
  - GLB 存为 blob，经 `creative_content_objects` 以 `role='original'` 绑定；缩略图 PNG 以 `role='thumbnail'` 绑定。
  - 上传走 `creative_uploads`，`declared_kind` 加 `model`，校验格式加 `model/gltf-binary`（`.glb`），上限 200 MiB（修订 v5），只允许暂存目标。
  - **两种形态**：
    - 暂存形态：worker 校验 GLB 通过后写入，载荷只有 `{format, manifest}`，manifest 由服务端从 GLB 算出；由暂存候选持有，只供 `commit_model` 消费，不能被场景引用，也不能被采用到资产或画布节点。候选被消费后（`adopted_target_kind = 'document'`）失去持有方，按 GC 回收。
    - 完整形态：`commit_model` 写入，载荷为下表结构；GLB 与缩略图对象复用暂存修订的 blob，不复制字节。`derive_model`（修订 v13）也写完整形态：载荷来自来源修订，只换 `faces`，GLB 与缩略图复用来源修订的 blob。导入接口（`api: 导入模型到资产库`，scene-pose-system 子项 2）也写完整形态：`generator` 为导入形式，另带 `import` 和 `materials`，见下方「导入的模型」；GLB 复用暂存修订的 blob。
  - **写入口**：`model` 不能经通用写入口（`creativecontent.Validate` / `WriteAndRetain`）写入，资产、画布 `replace_content`、生成输出都写不进来。暂存形态只由 `WriteMediaAndRetain`（worker）写，完整形态只由 `WriteModelAndRetain`（`commit_model`、`derive_model`、导入接口）写。
- **角色**：权威主数据，内容修订不可变。
- **所有权**：由 `creativescene` 的 `commit_model` 写入（消费暂存上传）；导入的模型由 `creativescene` 的导入接口写入，只属于资产库（`data: 模型资产`）；`creativelibrary` 存入资产库时只引用同一修订，不复制字节（复制语义由「不可变 + 编辑时分叉」实现，见 I4、I7）。

### 结构与身份

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `model.format` | `"glb"` | 是 | — |
| `model.generator.language` | `"three-module"` \| `"imported"` | 是 | `imported` 表示外部导入的 GLB（scene-pose-system 子项 2），只由导入接口写入；此时 `generator` 只有 `language` 和 `mount`，下面标「`three-module` 时」的字段都没有 |
| `model.generator.contract_version` | integer | `three-module` 时 | 当前为 1 |
| `model.generator.lib_version` | integer | `three-module` 时 | 当前为 1 |
| `model.generator.code` | string | `three-module` 时 | ≤ 64 KiB，UTF-8 |
| `model.generator.code_sha256` | `sha256-<64 hex>` | `three-module` 时 | 服务端重算并核对 |
| `model.generator.params_schema` | object | `three-module` 时 | 按几何模块契约的参数定义 |
| `model.generator.params` | object | `three-module` 时 | 每个键都在 schema 中，值在范围内 |
| `model.generator.mount` | `floor`/`wall`/`ceiling`/`free` | 是 | 导入的模型由导入时选择，缺省 `floor` |
| `model.manifest` | 见几何模块契约「产物」 | 是 | `triangles` ≤ 2000000（修订 v5）；`slots` ≤ 32；`parts` ≤ 200 |
| `model.name_hint` | string ≤ 80 | 否 | 助手或摄影师起的名字 |
| `model.faces` | object | 否 | 面级材质分配（C5b，修订 v13），见下方「面级材质分配」；缺省表示没有 |
| `model.import` | object | `imported` 时 | 导入来源与授权说明，见下方「导入的模型」 |
| `model.rig` | object | 否 | 骨骼的映射与约束（scene-pose-system 子项 3），见下方「骨架与人形映射」；只在 manifest 有 `skeleton` 时允许，`three-module` 没有 |

**面级材质分配**（修订 v13，owner 2026-10-28）：

- **含义**：把模型的一部分三角形分到别的槽位。与 Blender 相同，「一个面属于哪个槽位」是网格数据，记在模型修订上；「槽位用什么材质」仍记在实例的 `material_slots`。GLB 不改写：渲染端加载 GLB 后按这份分配把三角形拆到对应槽位，所有带材质的渲染入口（编辑器的材质预览与最终渲染、`render_view` 的 `lit`、`lit` 导出、资产库的材质缩略图与查看浮窗）经同一套套用逻辑。白模、线稿和线框不区分槽位，不受影响；模型修订自己的白模缩略图因此可以复用。
- **结构**：

```json
{"meshes": [{"path": [["part:capital", 0], ["", 2]], "primitive": 0, "topology": "t1-9f86d081884c7d65",
             "assign": {"brick": [[0, 12], [40, 44]], "stone": [[12, 16]]}}],
 "hints": {"brick": "brick"}}
```

| 路径 | 类型 | 约束 |
|---|---|---|
| `meshes[].path` | `[[name, n], …]`，1–64 段 | 网格身份：从场景根节点到网格所在节点的路径。每段为节点名（GLB JSON 原文，可以为空串，≤ 64 字符）和它在同级节点里同名者中的序号（从 0 开始，按 `children` / `scene.nodes` 的顺序）。只与树结构和名字有关，树的其他地方增删节点不影响它。同一 `path` + `primitive` 只出现一次 |
| `meshes[].primitive` | integer 0…255 | 节点所引用网格里的 primitive 下标 |
| `meshes[].topology` | string，`^t1-[0-9a-f]{16}$` | 写入时这个网格的拓扑指纹，见下 |
| `meshes[].assign` | `{<slot_id>: [[start, end], …]}`，至少一项 | 三角形区间，左闭右开，按这个 primitive 自己的三角形顺序；每个槽位的区间升序，同一网格内所有区间互不重叠；`end > start`。没被分配的三角形留在 GLB 原来的槽位。`slot_id` 规则同 GLB 材质名 `slot:<id>`（`^[A-Za-z0-9_-]{1,64}$`），可以是 GLB 已有的槽位 |
| `hints` | `{<slot_id>: string ≤ 40}` | 可选；面分配新建的槽位的语义提示，作用同材质的 `extras.hint` |

- **拓扑指纹 `t1`**：描述三角形怎样连接，不含坐标，所以只改尺寸的重新生成通常保持不变。先得到每个三角形角点的「连接编号」：有索引的网格直接用索引；没有索引的网格按位置焊接，坐标完全相等（float32 逐位相等）的顶点取同一编号，编号按首次出现的顺序分配。再对 `[顶点数, 三角形数, 连接编号序列]`（uint32 小端）算 SHA-256，取前 16 位十六进制。在变换烘进几何、镜像翻转三角形之前计算。连接方式变化、一块连通网格里的三角形重排会改变指纹；坐标变化不会。互不相连的几块交换顺序时指纹可能不变：相同的部件对调后索引相同，没有索引时分开的三角形对调后编号相同（修订 v14），重新生成时按下表处理。
- **有效槽位**：manifest 的 `slots` 加上 `faces` 里出现的槽位，后者的提示取 `hints`，没有则为空；合计 ≤ 32 个。场景物件的 `material_slots`、资产库的 `materials`、编辑器材质面板和助手看到的槽位都按有效槽位。某个槽位的三角形被全部分走后，它仍是有效槽位。
- **上限**：区间合计 ≤ 8192，`meshes` ≤ 2000，`faces` 序列化后 ≤ 128 KiB。超出时拒绝，提示在模型代码里用 `lib.material` 划分槽位。
- **校验分工**：服务端只校验外形和上限，不读 GLB。路径是否存在、区间是否落在网格内、指纹是否相符，由渲染端在加载时核对：不符的网格不套用分配，按 GLB 原来的槽位显示，编辑器在这个物件上提示。分配只影响本账号这个模型的外观，不涉及安全。
- **重新生成时**（改参数、改代码、助手 `write_model`）：执行烘焙的渲染端按新 GLB 逐项判断，结果随 `commit_model` 的 `faces` 写入（owner 2026-10-28：按网格保留，不按位置迁移）：

  | 新 GLB 里的情况 | 结果 |
  |---|---|
  | 没有这个 `path` + `primitive`，或指纹不同 | 作废 |
  | 存在且指纹相同，同级没有同名、同 primitive 下标、同指纹的网格 | 保留 |
  | 存在且指纹相同，但同级有同名、同指纹的网格（例如阵列出来的一排未命名柱子），代码与 `lib_version` 未变、只改了参数 | 保留：代码相同时生成顺序只由参数决定，参数改变节点顺序的写法罕见，owner 2026-10-28 接受这一残余风险 |
  | 同上，但代码或 `lib_version` 变了 | 作废，提示「代码改动后无法确认对应关系」：交换两个相同网格的创建顺序这类改动无法从 GLB 里分辨 |
  | 存在且指纹相同，但网格按位置焊接（坐标完全相等）后分成互不相连的几块，代码或 `lib_version` 变了 | 作废，同上提示：几块相同的部件对调后指纹不变，分配会落到另一块上（修订 v14）。只改了参数时保留，残余风险同上 |
  | 按上面各行保留的分配，加上新 GLB 自己的槽位，有效槽位会超过 32 个 | 按条目顺序累计，使合计超过 32 的那条作废（修订 v14）；否则 `commit_model` 会因有效槽位超限被拒 |

  带过来的 `hints` 只保留仍被用到的槽位（修订 v14）。残余风险：一块连通网格里，局部结构相同的两段顶点和索引整段对调，指纹不变，仍认不出（owner 2026-10-29 接受）。

  作废的部分在编辑器里提示；助手从 `write_model` 的工具结果得知（工具层比较新旧修订的分配）。系统说明提示助手：要让面分配跨代码修改保留，给相关物件起 `part:<id>` 这类唯一的名字。
- **写入口**：`commit_model` 的 `faces`（重新生成时带过来），`derive_model`（只改分配，复用 GLB），见 `api: 场景模型命令`。库副本照抄来源修订的 `faces`（`data: 模型资产`）。

**导入的模型**（scene-pose-system 子项 2，owner 2026-11-09）：

- **含义**：账号从外部导入的静态 GLB。浏览器把原文件换算成静态子集（拆出图片、材质换成槽位、解压几何），只有换算后的 GLB 进存储；原文件不保存。几何没有代码和参数，改不了形状，可以换材质、做面级材质分配。
- **结构**：`generator = {language: "imported", mount}`；`import` 如下；`materials` 是导入时由 glTF 材质换算出的分配，结构同 `data: 模型资产` 的库副本；没有 `source_revision_id`。

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `model.import.file_name` | string 1–255 | 是 | 原文件名（含扩展名），按 Unicode 码点计，不含路径 |
| `model.import.attribution` | string ≤ 2000 | 否 | 来源与授权说明，摄影师填写；导入时用 glTF 的 `asset.copyright` 预填。缺省表示没有填写 |
| `model.import.source_url` | string ≤ 2048 | 否 | 素材的来源页面，只允许 `http`、`https` |

- 导入时间取内容修订的 `created_at`，不另存。服务端不核实授权说明的真假，只保存和显示；授权由摄影师在上传时声明，与其他上传相同。
- **带骨骼的模型暂不支持面级材质分配**（Epic 修订 v7，子项 3）：现有的面分配按静态网格拆分与拾取，不保留蒙皮。`derive_model` 的来源 manifest 有 `skeleton` 时拒绝；编辑器对带骨骼的模型不提供面分配。以后支持时另行设计面身份与蒙皮属性的保留。
- **场景里派生**：导入的模型放进场景后做面级材质分配时，`derive_model` 照常从它派生出场景自己的修订：载荷照抄 `generator`、`import`、`manifest`、`name_hint`、`rig`（scene-pose-system 子项 3），换 `faces`，不带 `materials`。派生出的修订仍是 `imported`。`commit_model` 的 `generator` 只接受 `three-module`，写不出导入的模型；它的 GLB 也不能带骨架（manifest 有 `skeleton` 时拒绝，代码模型不带骨骼）。
- **读取方**：
  - 编辑器：属性栏不显示参数和代码，显示「导入的模型」、原文件名、来源与授权说明；不能改参数、不能改代码。
  - 助手：`write_model` 以导入的模型为基础时拒绝，提示「导入的模型没有代码，只能换材质或摆放」；以它为基础的烘焙任务同样拒绝。`read_scene` 的 `include_code` 对它不返回代码。
  - 场景读取照常不带代码；导入的模型本来就没有。

**骨架与人形映射**（scene-pose-system 子项 3）：

- **含义**：带蒙皮的模型（导入的角色、内置素体）在 manifest 里有一份服务端从 GLB 算出的骨架摘要，在 `model.rig` 里有浏览器识别、服务端校验的标准人形映射和节点约束。姿态、换算与求值顺序见 `patterns: 标准人形骨骼`。
- **骨架摘要 `manifest.skeleton`**（GLB 有 `skins` 时必有，否则没有）：

| 路径 | 类型 | 约束 |
|---|---|---|
| `skeleton.joints[]` | 数组，1–512 | 所有 skin 的关节的并集，按节点下标升序 |
| `joints[].node` | integer | 关节的节点下标 |
| `joints[].parent` | integer \| null | 沿节点树向上最近的、也是关节的祖先的节点下标；没有时为 null |
| `joints[].name` | string ≤ 64 | 节点名，取 GLB JSON 原文，可以为空串；只作显示 |
| `skeleton.fingerprint` | `s1-<16 hex>` | 只看结构：对 `[关节数, (node, parent 或 0xFFFFFFFF) …]`（uint32 小端，按 `joints` 顺序）算 SHA-256，取前 16 位十六进制。名称、静止姿势不计入 |

- **`model.rig`**：

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `rig.humanoid` | `{<标准骨骼名>: <节点下标>}` | 否 | 标准人形映射；缺省表示非人形骨架。键是 `patterns: 标准人形骨骼` 的骨骼名，必需骨骼齐全；值是 `skeleton.joints` 里的节点，互不重复；满足层级嵌入 |
| `rig.constraints[]` | 数组，≤ 256 | 否 | 节点约束，语义同 VRMC_node_constraint 1.0 |
| `constraints[].node` | integer | 是 | 被约束的节点，必须是关节，同一节点至多一条 |
| `constraints[].kind` | `"roll"` \| `"aim"` \| `"rotation"` | 是 | — |
| `constraints[].source` | integer | 是 | 源节点下标，必须是 `skeleton.joints` 里的关节，≠ `node`。源不是关节的 VRM 约束由浏览器在导入时去掉并提示（Epic 修订 v7） |
| `constraints[].weight` | number 0…1 | 是 | — |
| `constraints[].roll_axis` | `"X"` \| `"Y"` \| `"Z"` | `roll` 时 | — |
| `constraints[].aim_axis` | `"PositiveX"` \| `"NegativeX"` \| `"PositiveY"` \| `"NegativeY"` \| `"PositiveZ"` \| `"NegativeZ"` | `aim` 时 | — |

  约束的依赖无环（Epic 修订 v7）。约束 A 依赖约束 B 的条件按 A 的种类区分，「祖先」都沿 `skeleton` 的 `parent` 链判断（被约束的节点和源都是关节，所以关节祖先链足以判断）：
  - `roll`、`rotation`：只读源的局部旋转，B 的 `node` 等于 A 的 `source` 时依赖。
  - `aim`：读源的世界位置和被约束节点父级的世界变换，B 的 `node` 是 A 的 `source` 或它的祖先，或者是 A 的 `node` 的严格祖先时依赖。
  依赖图必须无环，求值按依赖的拓扑顺序（`patterns: 标准人形骨骼`「求值顺序」）。

- **校验分工**：服务端校验 `rig` 的外形和上表约束（含层级嵌入，Go 实现与前端共用测试向量），不读 GLB 以外的东西；姿态求值不在服务端。
- **写入口**：导入接口（`api: 导入模型到资产库` 的 `rig`）、`derive_model`（照抄来源修订）、库副本（照抄）。内置模型的 `rig` 在清单里（`data: 内置模型库`）。改映射不另设接口：重新导入。

### 访问模式与保证
- **接受的 GLB 子集**（worker 的 verify 阶段用 Go 实现，编辑器宿主用同一算法预检；不执行代码，文件里的任何声明都不直接采信；不在子集内的一律拒绝）：
  - 容器：magic 为 `glTF`，version 为 2，总长度与实际一致；JSON 块加至多一个 BIN 块，4 字节对齐。
  - 缓冲：至多一个 `buffer`，没有 `uri`。
  - 场景树：恰好一个 `scene`；节点下标全部有效，每个节点至多一个父节点，无环；变换只用 TRS 或 `matrix` 之一，数值有限。
  - 网格：primitive 的 `mode` 为 4；属性只允许 `POSITION`（`FLOAT VEC3`，必有）、`NORMAL`、`TANGENT`、`TEXCOORD_0/1`、`COLOR_0`，以及蒙皮子集的 `JOINTS_0`、`WEIGHTS_0`；不允许 `targets`、`JOINTS_1` 及以后、`WEIGHTS_1` 及以后。
  - 访问器：不用 `sparse`；按组件对齐；`byteStride` ≥ 元素大小；全部数据落在 `bufferView` 和 BIN 内；索引值小于顶点数；索引数或非索引顶点数是 3 的倍数。
  - **蒙皮子集**（scene-pose-system 子项 3）：
    - `skins` ≤ 32。每个 skin 的 `joints` 有 1–256 个互不重复、在场景树里的节点；所有 skin 的关节合计 ≤ 512。`inverseBindMatrices` 必有，`FLOAT MAT4`，个数等于关节数，数值有限；`skeleton` 可省，有则须是有效节点下标。
    - 带 `skin` 的节点必须有 `mesh`；这个网格的每个 primitive 都有 `JOINTS_0`（`UNSIGNED_BYTE` 或 `UNSIGNED_SHORT`，`VEC4`，值小于该 skin 的关节数）和 `WEIGHTS_0`（`FLOAT VEC4`，各分量在 [0, 1]，每个顶点四个分量之和在 1 ± 1e-3 内）。不带 `skin` 的节点引用的网格不能有这两个属性；同一个网格不能同时被带 `skin` 和不带 `skin` 的节点引用。
    - 多于 4 个影响、整数权重或权重和不为 1 的原文件，由浏览器在导入时换算（保留最大的 4 个并归一化），不进存储。
  - 不允许 `images`、`textures`、`samplers`、`animations`、`cameras`；`extensionsRequired` 为空，`extensionsUsed` 只允许 `KHR_materials_emissive_strength`。
  - 预算：节点 ≤ 10000，遍历到的 primitive 实例 ≤ 10000，三角形 ≤ 2000000，字节 ≤ 200 MiB（修订 v5）；读取的 POSITION 顶点总数（每个访问器计一次）≤ BIN 块字节数 / 12。访问器可以指向同一段数据，少了这一项，各项计数都在预算内的文件也能让校验读上数十亿个顶点；访问器互不重叠的文件不会超出。
  - 不合规时上传以 `failed` 结束，失败码沿用现有的 `media_unsupported`。
- **manifest 的算法**：三角形数按场景树遍历累加；每个 primitive 的局部范围**从 POSITION 实际数值算出**，并与访问器声明的 `min` / `max` 逐分量核对（必须存在且相等，否则拒绝）；包围盒取局部范围的 8 个角点经节点世界矩阵变换后合并（与 three.js `Box3.setFromObject` 非精确模式一致）；世界矩阵、包围盒与挂点坐标必须是有限值，各节点数值有限但相乘溢出时拒绝；槽位取材质名 `slot:<id>` 与 `extras.hint`，部件取节点名 `part:<id>`，挂点取节点名 `anchor:<id>` 及其世界坐标，名称取 JSON 原文；槽位 ≤ 32、部件 ≤ 200、挂点 ≤ 200；`uv` 为遍历到的每个 primitive 都有 `TEXCOORD_0` 时取 true，否则 false（修订 v18）。
  - 蒙皮网格（scene-pose-system 子项 3）：按 glTF 的规定，带 `skin` 的节点自身的变换不计入。包围盒改为按静止姿势做 CPU 蒙皮：每个顶点 v' = Σ wᵢ · (关节ᵢ 的世界矩阵 · 逆绑定矩阵ᵢ) · v，取所有 v' 的范围；三角形数照常累加。GLB 有 `skins` 时算出 `skeleton`（见「骨架与人形映射」）。
- **提交时**：manifest 必须与暂存形态中服务端从 GLB 算出的一致，不一致则拒绝。比对规则：`slots`、`parts`、`anchors` 先按 `id` 排序；`id`、`hint`、`triangles`、`uv` 精确相等（暂存形态在修订 v18 之前算出、没有 `uv` 时不比对 `uv`）；`bounds` 与挂点坐标容差 1e-4 m。名称取 GLB JSON 原文（three.js 加载后会删掉节点名里的 `:`）。写入完整形态时使用服务端的值。
  - `skeleton`（scene-pose-system 子项 3）：`joints` 逐项精确相等，`fingerprint` 相等；一方有、一方没有即不一致。
- **读取**：GLB 和缩略图走现有媒体读取票据（`IssueTicket` / `Open`），角色分别为 `original` 和 `thumbnail`（票据角色加 `thumbnail`）。

### 生命周期与演进
- 持有方：场景修订引用表、资产、画布节点（后续若有）。三者均登记进 `creativereference.LiveOwnerCondition` 和守卫测试。没有持有方的修订按媒体 GC 规则回收。媒体 GC 的类型范围（`creativemedia/gc.go` 的 `unheldMediaRevision`）目前只含 image / video / audio，C2 必须把 `model` 加进去并登记守卫测试；上线时先升级 creative-worker，再开放模型写入。
- scene-pose-system 子项 2（外部 GLB 导入，owner 2026-11-09）：`generator.language` 加 `imported`，`generator` 的代码与参数字段改为只在 `three-module` 时必有，新增 `model.import`。不迁移：已有修订都是 `three-module`。GLB 静态子集不变，导入时由浏览器换算进子集。修订 v5 把静态子集的预算放宽到三角形 2000000、GLB 200 MiB，所有模型共用：不迁移，已有修订都在旧预算内；OpenAPI 里 manifest 的 `triangles`、面级材质分配区间端点的最大值改为 2000000，上传 `kind: model` 的说明改为 200 MiB；回滚到旧后端时，超过旧预算的模型上传会校验失败，已写入的修订照常读取。OpenAPI 的 `CreativeModelGenerator` 改为按 `language` 区分的两种结构（`three-module` 原结构；`imported` 只有 `language`、`mount`），`CreativeModelPayload` 与 `CreativeModelPreviewPayload` 加可选的 `import`；`commit_model` 用的 `CreativeModelGeneratorInput` 不变。旧编辑器读到没有代码的 `generator` 会出错，前后端同一版本上线，回滚只做前向修复。
- scene-pose-system 子项 3（蒙皮人形角色）：GLB 子集加蒙皮子集，manifest 加 `skeleton`，模型加 `rig`；`commit_model` 拒绝带骨架的 GLB。不迁移：已有修订都没有 `skins`。worker 先升级（认识蒙皮子集），再开放带骨骼的导入。OpenAPI 的 manifest 加可选的 `skeleton`，`CreativeModelPayload` 与 `CreativeModelPreviewPayload` 加可选的 `rig`。旧编辑器读到带骨架的模型会按静态网格加载（three 照样画蒙皮，只是不认识 `rig`），前后端同一版本上线，回滚只做前向修复。
- 修订 v13（C5b）：新增可选的 `model.faces`，新增写入口 `derive_model`。不迁移，没有这个字段就是没有面分配。OpenAPI 的 `CreativeModelPayload` 与 `CreativeModelPreviewPayload` 加可选的 `faces`。回滚只做前向修复。
- 修订 v14（C5b 验收）：「重新生成时」补两种作废情况和 `hints` 的保留规则，改正 `t1` 关于重排的说明。只改渲染端的带入规则，数据外形不变，不迁移。
- 修订 v18（C5c1）：manifest 加 `uv`。不回填：之前写入的模型修订没有这个字段，读取方按「不知道」处理（编辑器按加载出的几何体判断，助手不提示），重新生成或派生自新修订后带上；`derive_model` 和库副本沿用来源修订的 manifest。OpenAPI 的 manifest 加可选的 `uv`。回滚只做前向修复。

## 场景客户端任务

### 用途与存储角色
- **用途**：服务端派给创意空间页面（渲染端）执行的工作（烘焙模型、回看截图、导出），以及它的认领、租约、结果和来源助手运行。
- **存储**：表 `creative_scene_jobs`（PostgreSQL，本次不新增表或列，不迁移存量数据）。
- **角色**：权威主数据（任务状态）。产物本身在暂存上传或内容里，不在本表。
- **所有权**：`creativescene` 创建、过期、取消；渲染端经认领、续租、完成接口推进；`creativeagent` 经 `creativescene` 的终态端口读取任务结果，并前台在终态时继续运行，后台按「助手耗时工具任务与完成通知」发布结果。

### 结构与身份

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `id` | text | 是 | `csjob_<uuid>`，主键 |
| `account_id` | text | 是 | 账号隔离 |
| `document_id` | text | 是 | 目标场景 |
| `kind` | text | 是 | `bake_model` / `render_view` / `export_shots`（CHECK） |
| `request` | jsonb | 是 | 按 kind 定义，见下 |
| `state` | text | 是 | `queued`/`claimed`/`succeeded`/`failed`/`expired`/`cancelled`（CHECK） |
| `attempt` | integer | 是 | 从 0 开始，每次租约过期回到 queued 时加 1；达到 3 时不再回队，直接转 `failed`（`host_error`） |
| `claim_token` | text | 认领时 | 随机令牌，过期或终态时清空 |
| `editor_session_id` | text | 认领时 | 认领者标签页 |
| `lease_until` | timestamptz | 认领时 | 租约到期时间 |
| `deadline` | timestamptz | 是 | 创建时间 + 30 分钟 |
| `run_id` / `tool_call_id` | text | 助手创建时 | 关联运行与工具调用；摄影师发起的导出为 null |
| `result` | jsonb | 终态时 | 见下 |
| `created_at` / `updated_at` | timestamptz | 是 | — |

`request`：
- `bake_model`：`{code, params, lib_version, name_hint, target, expected}`。
  - `target` 为 `{op:"add", object:{…}}`（新物件的名称、变换、父级等，字段同 `add_objects` 的条目，不含 `model`），或 `{op:"replace", object_id, scope:"this"|"all_instances", object_ids}`；`all_instances` 时 `object_ids` 是建任务时共用同一模型修订的全部实例，此后不再展开。
  - `expected`：建任务时冻结的替换目标内容单元版本（`{"object:<id>:content": rev}`）；`add` 为空对象，完成时按当时的 `objects` 版本写入。
- `render_view`：四选一（`marker_id`、`camera_object_id`、`viewpoint`、`preset`），加上 `frame`（可选整数 `0…100000`，默认 `0`；与 `marker_id` 互斥时以分镜帧为准）与 `mode`（`clay` 或 `lit`，缺省 `clay`）：
  - `{marker_id}`：按分镜当前帧与绑定摄像机渲染；
  - `{camera_object_id, frame?}`：按场景里的摄像机在 `frame` 帧渲染，画幅取摄像机的比例；
  - `{viewpoint:{position, target, focal_mm}, frame?}`：临时视点，4:3；
  - `{preset:"overview"|"top"|"front"|"side", frame?}`：按全部可见物件的包围盒自动取景，4:3（总览为斜上方 3/4 视角）。
  - `depth_of_field`（可选，默认 `false`）：`true` 时按这台摄像机的光圈和对焦渲染虚化，画面与白模导出同一套渲染（含 AO），长边仍为 1024。只能与 `camera_object_id` 或 `marker_id` 一起用，并且建任务时这台摄像机在目标帧求值后的 `depth_of_field` 必须为 `true`，否则工具直接返回错误、不建任务；渲染时按当时快照里的光圈和对焦，不再检查开关。缺省时全清晰。
- `export_shots`：`{marker_ids?, camera_object_ids?, frame?, passes, canvas_id, scene_node_id, transparent_background?}`。
  - `marker_ids` 与 `camera_object_ids` 二选一：传 `marker_ids` 时按各分镜帧号与绑定机位导出（不可带 `frame`）；传 `camera_object_ids` 时按 `frame`（可选整数 `0…100000`，省略缺省 `0`）求值导出（即使场景存在分镜亦可按摄像机 + 帧号导出）；两者皆省略时，场景有分镜则导出全部分镜，无分镜则导出全部摄像机（第 `frame` 帧）。`passes`：`clay` / `line` / `lit` 的子集，不重复。图片总数 ≤ 48（`api: 导出分镜` 的上限）。
  - `canvas_id`、`scene_node_id`：运行所在画布，以及该画布上这个场景的节点（有多个时取最早创建的）；建任务时确定，场景不在该画布上时不建任务。
  - `transparent_background`（可选布尔值）：助手调用 `export_shots` 显式指定本次导出的 `clay`、`lit` 是否使用透明背景（`line` 恒为白底），直接覆盖执行时场景快照的 `render.transparent_background` 而不改写场景文档，也不受其他标签页切换场景开关的影响；省略时渲染端按执行时刻场景快照的 `render.transparent_background` 出图。服务端在完成事务里以实际渲染修订和任务覆盖值核对渲染端回报的 `effective_transparent_background`。校验通过后，显式覆盖值原样写入导出节点的 `based_on.transparent_background`（见 `api: 完成场景客户端任务`、`data: 导出图来源`）。
  - 渲染端出图上传后，把图片清单随完成任务提交（`api: 完成场景客户端任务` 的 `export`），节点在完成事务里创建。任务没有成功，画布上就没有节点；同一任务最多一组节点。

`result`：
- 成功：`bake_model` 为 `{content_id, content_revision_id, object_ids, revision}`；`render_view` 为 `{image_upload_id, content_revision_id, scene_revision, render_capability?}`（暂存截图、实际渲染场景修订及可选的本次执行端渲染能力 `CreativeSceneRenderCapability`）；`export_shots` 为 `{change_id, scene_revision, nodes:[{marker_id, camera_object_id, pass, node_id, content_revision_id, lens}], render_capability?}`（`lens` 见 `data: 导出图来源`，修订 v9；`render_capability` 为可选的本次导出执行端渲染能力）。
- 失败：`{code, message}`。`code` 取完成接口的错误码，或服务端写入的 `conflict`（场景单元冲突）、`invalid_result`（结果不合规，例如 manifest 与 GLB 不符、物件超出上限、父级不存在；导出无法放置，例如画布已归档、场景节点已不在画布）、`host_error`（第 3 次租约过期或离屏贴图超限等宿主错误）、`expired`、`cancelled`。`conflict` 时另带 `conflicts`（单元、预期与当前版本、改动者）和 `bake`（`{glb_upload_id, thumbnail_upload_id, module, manifest}`），助手重试时复用这份烘焙产物，不重新编译。

索引：`(account_id, state, created_at)`，用于账号级认领；`(account_id, document_id, state, created_at)`，用于按场景认领；`(state, deadline)`，用于过期扫描；`(run_id)`，用于取消运行时找到它的任务。

### 访问模式与保证
- **认领**：取最早的 `queued` 任务（指定场景时只在该场景内），用 `FOR UPDATE SKIP LOCKED` 改为 `claimed`，写入令牌、会话和租约。由数据库行锁保证同一任务只被一个会话认领（I5）。没有任务时只走索引、不加锁，渲染端在每次失效通知时都会调用。
- **租约回收**：worker 周期扫描（复用 creative-worker 的维护循环），把 `claimed` 且租约已过期的任务改回 `queued`，`attempt` 加 1，清空令牌；`attempt` 达到 3 时改为 `failed`（`host_error`）。把超过 `deadline` 的非终态任务改为 `expired`。终态进入关联任务收尾，前台继续运行，后台生成完成通知。
- **完成**：前台按既有能力、运行期限、Skill 与外发同意复查，验证令牌和租约，落产物并写终态；运行侧在同一事务里写耗时工具任务终态并续跑，不经收尾器。前台复查不通过时按原规则结束运行并取消任务。后台按受理时的账号、对话、目标和任务自身期限复查，仍检查创意能力、租约、令牌和领域写入条件，来源运行作为溯源；写回场景不是外发，不复核外发同意。后台准入拒绝时记录可解释的任务终态。后台任务的终态由源表触发器标记收尾，收尾器经 `ResultOf` 读取持久化结果并写完成通知。无耗时工具任务关联的存量场景任务沿用原终态端口。`render_capability` 在完成校验阶段强制白名单、范围与完成态不含 `preparing`，拒绝时不消费上传、不改任务状态。
- **取消**：运行停止或终止时，同事务把属于前台的非终态场景任务改为 `cancelled` 并清空令牌。后台场景任务由对应后台句柄控制取消，和渲染端完成争同一源任务锁。
- **通知**：表上安装提交后通知触发器，走账号级失效通道（`notify_creative_canvas_changed('account')`）。只在新建、回到 `queued` 和进入终态时通知（触发器 `WHEN` 条件），认领、续租和删除不通知。

### 生命周期与演进
- 终态任务保留 30 天后由维护任务删除；只删任务行，不影响产物。
- 新增 `kind` 时扩展 CHECK，并在 `request` 定义新外形；渲染端只认领自己能执行的 kind（认领请求的 `kinds`）。`export_shots` 的 `request` 新增可选 `frame`（缺省 `0`），旧任务无该字段时照常按第 0 帧导出。
- `result.render_capability` 为向后兼容可选字段：旧记录无该字段时反序列化为 `nil`，无需迁移或回填；旧版本后端读取含该字段的已落库 `result` 时 `json.Unmarshal` 自动忽略未知字段（但前端上报仍须遵循先后端后前端发布、先前端后后端回滚的顺序）。

## 导出图来源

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

## 模型资产

- **用途**：资产库可以存放 `model` 资产：一份模型（几何、代码、参数，或导入的几何）加它的材质分配，相当于 Blender 的物件资产。位置、旋转、缩放是场景物件的变换，不随资产保存（修订 v12，owner 2026-10-20）。
- **存储**：
  - `creative_assets.kind` 的 CHECK 加 `model`。资产库现有能力（分组、标签、评分、回收站、筛选）对 `model` 一视同仁；按画面的筛选（主色、画幅）只作用于图片，模型自然不命中。
  - **库副本**（修订 v12）：存入时新建一个模型内容，写一个完整形态的修订，资产引用它。它是场景里那个模型修订的复制品：
    - 载荷：`format`、`generator`（含代码）、`manifest`、`faces`（修订 v13）、`name_hint`、`rig`（有骨骼时，scene-pose-system 子项 3）与来源修订相同，另加两个字段：

      | 路径 | 类型 | 必须 | 约束 |
      |---|---|---|---|
      | `model.materials` | object | 库副本必有 | 槽位到材质的分配，结构同场景对象的 `material_slots`（`{<slot_id>: {preset, params, maps?, mapping?, alpha_mode?, alpha_cutoff?}}`，贴图字段自修订 v17），只保留有效槽位（manifest 的槽位加面级分配的槽位，修订 v13），可以是空对象 |
      | `model.source_revision_id` | string | 库副本必有 | 复制自哪个模型修订。来源本身是库副本时取它的 `source_revision_id`，所以总指向场景里烘焙出的修订 |

      场景命令写出的修订没有这两个字段；有 `source_revision_id` 就是库副本。
    - 对象：`original` 复用来源修订的 GLB blob，不复制字节；`thumbnail` 是存入时上传的 PNG，按所配材质和面级分配渲染（未分配的槽位按 C5 的规则取提示或默认材质）。
    - 写入口：只由「模型存入资产库」写入；`commit_model` 的操作结构里没有这两个字段，场景命令写不出库副本。约束由应用保证。
    - 修订 v12 之前直接引用场景修订的模型资产只存在于开发环境，照常可读，视为没有材质分配，不迁移。
  - **导入的模型**（scene-pose-system 子项 2）：导入接口新建一个模型内容，写一个完整形态的修订（`data: 模型内容`「导入的模型」），资产引用它。
    - 载荷带 `materials`（导入时由 glTF 材质换算，规则在 Epic `scene-pose-system` 的设计「导入的材质换算」），不带 `source_revision_id`。
    - 对象：`original` 复用暂存上传的 GLB blob；`thumbnail` 是导入时上传的 PNG，按 `materials` 渲染。
    - 写入口：只由导入接口写入，场景命令写不出。约束由应用保证。
- **查重**（修订 v12，替代 v11 的按模型修订查重）：按「来源修订 + 材质分配」。来源修订相同、材质分配完全相同（JSON 相等）且不在回收站的模型资产已存在时复用，只追加归类；材质不同就是另一份资产。不按 GLB 的 sha256 合并：GLB 相同而代码或参数不同的两个修订是两份资产，各自保留自己的代码。导入不查重：每次导入新建一份资产，同一文件导入两次就是两份（scene-pose-system 子项 2）。
- **持有**：资产是库副本修订的 GC 持有方，经现有的 `creativereference.LiveOwnerCondition`（按 `content_revision_id` 与 `kind` 匹配）。与来源修订共用的 GLB、存入时上传的缩略图随之保留；不新增引用列。
  - 库副本 `model.materials` 里引用的图片（修订 v17）：写库副本修订的同一事务里，每张图片写一行 `creative_content_revision_refs`（`holder_revision_id` = 库副本修订，`role = texture`），结构与 GC 规则见 `data: 材质资产`。存入时这些图片按场景的图片规则复核（本账号、`image`、可展示），不可用时存入失败，返回 400 `creative_image_unavailable`。
  - 导入的模型（scene-pose-system 子项 2）：`materials` 里的图片同样在写修订的事务里写 `creative_content_revision_refs`（`role = texture`）。这些图片是导入时拆出、以暂存上传上来的账号图片，导入成功时消费这些暂存上传；它们不单独作为图片资产出现在资产库里。
  - 场景命令写出的模型修订不带 `materials`，所以不写持有关系；场景里的贴图由场景修订的引用表持有。
- **库副本只属于资产库**（修订 v12）：载荷带 `materials` 的模型内容（库副本和导入的模型，后者自 scene-pose-system 子项 2）都只属于资产库。`commit_model` 或 `derive_model` 的 `base_content_id` 指向这样的内容时，服务端新建内容，不在库副本上追加修订，响应的 `models` 照常返回新内容的 ID。这样放进场景后的修改，不论来自编辑器还是助手、页面是否刷新过，总是分叉出场景自己的模型，库副本只有存入时的那一个修订。这条补充 `api: 场景模型命令` 的分叉规则（I4），由本条交付。
- **读取**（修订 v11）：
  - 资产列表、资产读取返回的模型内容去掉 `generator.code`，与场景读取一致；需要代码时按内容修订读取（`GET /creative/content-revisions/{id}`）。`materials`、`source_revision_id` 照常返回（修订 v12）。
  - 助手（修订 v11）：
    - `search_assets` 对模型项附模型要点 `model`：名称、尺寸 `size_m`（米）、`mount`、面数、材质槽（有效槽位，修订 v13）、参数名和材质分配 `materials`（修订 v12）。导入的模型没有参数名，另附 `imported: true`（scene-pose-system 子项 2）。带骨骼的模型另附 `rigged: true`，有标准人形映射时再附 `humanoid: true`（scene-pose-system 子项 3）。不附缩略图的宽高，因为 256 × 256 不是模型尺寸。
    - `materials` 里的贴图只给图片的 `content_revision_id`、宽高和名称，不附像素（修订 v17）；助手经这个库副本可以把这些图片写进场景槽位，规则见 `data: 材质资产`「助手可读」。
    - `read_asset` 读模型时返回完整模型信息：在要点之外加部件、挂点、参数定义和当前值；导入的模型没有参数，改为附 `import`（原文件名、来源与授权说明、来源页面）。字段名与 `write_model` 回报的一致，不含代码。超出单次工具结果上限时依次省略部件与挂点、参数定义，`omitted` 列出省略项（修订 v12）。
    - 缩略图作为图片附件交给模型，需要模型能看图且摄影师允许图片预览。条件不满足，或之后因图片上限省略、读不到时，只保留模型信息，在 `thumbnail_omitted` 里说明原因，不报错。
    - 模型信息按 `media_metadata` 外发，与资产库元数据相同。
  - 卡片用 `thumbnail` 角色的 PNG，查看浮窗按 `original` 角色读 GLB，都走现有媒体读取票据；查看浮窗的「材质」模式按 `materials` 着色（修订 v12）。
- **放置**：模型资产只能放进场景（`add_objects` 的 `model.content_revision_id`），不能放到画布：没有 `core.model` 节点类型，画布的放入、填充和参考选择都不接受它。放入时实例的 `material_slots` 写资产的 `materials`：编辑器自动写，助手按 `edit_scene` 的说明写。之后在场景里换材质只改实例（修订 v12）。
- **OpenAPI**（修订 v12）：`CreativeModelPayload` 与只用于响应的 `CreativeModelPreviewPayload` 的 `model` 加可选的 `materials`、`source_revision_id`；scene-pose-system 子项 2 再加可选的 `import`。`CreativeModelPayload` 也被请求体引用，但模型不能经通用写入口写入，放宽不产生新的写法。
- **内置模型的实例不能存入资产库**（scene-pose-system 子项 3）：它没有模型修订可复制，编辑器不提供「存入资产库」，助手的存入工具返回错误，提示内置模型本来就能直接放入（`data: 内置模型库`）。
- **生命周期**：回滚时如已有 `model` 资产则拒绝，前向修复。资产库不记录资产被哪个场景使用过（I7）。

## 物理天空

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的 `scene.environment.sky`，新增天空模式 `physical`。太阳由地点和时间推算或手动指定，天空和光照由物理大气算出，场景按物理单位渲染。
- **存储**：与场景文档相同，位于快照载荷（`schema_version = 1`）的 `environment` 单元内。不新增表、列或单元。
- **角色**：权威主数据。天体方向、大气 LUT 和曝光都是渲染端的派生量，不落库。
- **所有权**：
  - 只由 `creativescene` 经 `set_environment` 写入（环境选项卡、助手 `edit_scene`）。
  - 读取方：渲染端、环境选项卡、助手 `read_scene`、渲染指纹。

### 结构与身份
`sky.kind = "physical"` 时的字段如下。除 `kind` 和 `date` 外都可省略，存储时补齐缺省值。读取场景的响应里总是带齐。

| 路径 | 类型 / 约束 | 缺省 | 说明 |
|---|---|---|---|
| `sky.kind` | 新增取值 `"physical"`（与 `procedural`、`hdri`、`color` 并列） | — | 新建场景仍为 `procedural` |
| `sky.sun_mode` | `"location"` \| `"manual"` | `location` | 选择太阳由地点和时间推算，还是用下面的手动角度。两套字段都保存 |
| `sky.latitude_deg` | number −90…90（北纬为正） | 31.2304 | 与 `longitude_deg`、`timezone` 要么都写，要么都省略；都省略时为上海。只写一部分返回 400 |
| `sky.longitude_deg` | number −180…180（东经为正） | 121.4737 | 同上 |
| `sky.timezone` | IANA 时区名，区分大小写：服务端 `time.LoadLocation` 能加载，写法与时区数据里的名字完全一致（`asia/shanghai` 拒绝），且不是 `Local` 或空串（`LoadLocation("")` 会返回 UTC） | `Asia/Shanghai` | 同上；`local_time` 是这个时区的当地时间，夏令时由时区库处理 |
| `sky.place` | string ≤ 80 | `""` | 地点的显示名（例如「成都」），只用于界面和助手阅读，不参与计算 |
| `sky.date` | `"YYYY-MM-DD"`，1900-01-01…2100-12-31，必须是存在的日期 | 无，**必填** | 当地日期。`set_environment` 整体替换，缺省值会在每次省略时重置日期，所以不设缺省；编辑器切到物理天空时写入本机的当天 |
| `sky.local_time` | `"HH:MM"`，00:00…23:59 | `"12:00"` | 当地时刻，精确到分钟 |
| `sky.north_azimuth_deg` | number 0…360 | 180 | 正北在文档坐标中的方位，约定同 `sun_azimuth_deg`（0° 指向 +Z，90° 指向 +X）；180° 即正北指向 −Z（视图空间 +Y，同 Blender 的 +Y 为北） |
| `sky.sun_elevation_deg` | number −10…90 | 35 | `sun_mode = manual` 时的太阳高度，含义同程序化天空 |
| `sky.sun_azimuth_deg` | number 0…360 | 135 | `sun_mode = manual` 时的太阳方位，含义同程序化天空 |
| `sky.altitude_m` | number 0…20000 | 0 | 场景 Y = 0 处的海拔（米） |
| `sky.air_density` | number 0…10 | 1 | 空气（瑞利散射）密度倍率，同 Blender Nishita 天空的 Air |
| `sky.dust_density` | number 0…50 | 1 | 尘埃与气溶胶（米氏散射）密度倍率，同 Blender 的 Dust；基准与 Blender 同量级。上限比 Blender 的 10 大，是为了做出浓雾霾和沙尘（修订 v2） |
| `sky.ozone_density` | number 0…10 | 1 | 臭氧吸收倍率，同 Blender 的 Ozone |
| `sky.sun_disc` | boolean | true | 是否画太阳盘；不影响太阳光 |
| `sky.sun_size_deg` | number 0.1…10 | 0.545 | 太阳盘的视直径（度） |
| `sky.sun_strength` | number 0…10 | 1 | 太阳的亮度倍率：太阳光、太阳盘和它照亮的天空一起乘（修订 v2） |
| `sky.sun_temperature_k` | number 2000…12000 | 6500 | 太阳的色温（开尔文），按黑体颜色相对 6500 K 换算；6500 为中性，调低更暖、调高更冷；同样作用于太阳光和天空（修订 v2） |

- `physical` 时不得出现 `turbidity`、`color`、`hdri`，写了返回 400 并指出字段，与「天空只带自己类型的字段」一致。
- 反过来，`procedural`、`hdri`、`color` 时不得出现上表中物理天空独有的字段（除 `kind`、`sun_elevation_deg`、`sun_azimuth_deg` 以外的各行），写了同样返回 400 并指出字段。否则这些字段会进入 `lit` 指纹，已有导出误报过时。
- `sky.night`、`sky.aerial_perspective` 由 `data: 夜空`、`data: 空气透视` 定义，交付之前写入返回 400。
- `sky.clouds` 和 `environment.weather` 保留给远期的云层和天气，现在写入返回 400。
- 预设（晴朗、雾霾、高原、沙尘等）不是字段：选预设等于写入一组 `altitude_m`、`air_density`、`dust_density`、`ozone_density`。各预设的取值由 W2 定，列在助手工具说明和编辑器里。预设不改太阳的亮度和色温。

**物理天空下其他字段的解释**（只改解释，不改存储）：

| 字段 | 物理天空下 | 其他天空模式下 |
|---|---|---|
| 平行光 `intensity` | 照度（lux） | 不变（three.js 的强度值，按 `litLook` 标定） |
| 点光、聚光 `intensity` | 坎德拉（cd） | 坎德拉（cd） |
| `environment.ambient` | 不生效（字段保留） | 不变 |
| `environment.fog` | 雾色视为介质的反照率，亮度随太阳直射与天空漫射的水平照度变化 | 不变 |
| 材质的自发光（`emissive` × `emissive_intensity`，模型的 `KHR_materials_emissive_strength`） | 亮度（cd/m²），乘以预曝光（修订 v2） | 不变 |
| `render.exposure_ev` | 不生效（字段保留） | 场景曝光补偿，`toneMappingExposure = 2^exposure_ev` |
| `render.exposure_ev100`、摄像机曝光字段 | 生效（`data: 摄像机曝光`） | 保存但不生效 |

切换天空模式时不改写任何曝光字段。

已知限制：灯光的 `intensity` 上限仍是 1000（`data: 场景文档`「灯光」）。物理天空下按 lux 解释时，场景里的平行光最多约为正午阳光的 1%，只能用来补光，不能当第二个太阳。需要放宽时另行修订灯光的取值范围。

### 访问模式与保证
- **写**：`set_environment` 整体替换 `environment`。服务端在同一事务里校验上表的约束（沿用场景文档的写入流程），补齐缺省值后存储。
- **读**：随场景快照一起读。
- **保证方**：取值范围、日期有效、三项地点字段成组、时区名可加载，都由应用（`creativescene`）保证。数据库不感知这些字段。
- **渲染指纹**：`lit` 计入整个 `sky`。天空是 `physical` 时，`lit` 不计入 `render.exposure_ev`，因为它在物理天空下不生效。`clay`、`line` 不计入 `environment`（`scene-world-environment` design「渲染指纹」）。

### 生命周期与演进
- 新增取值，不迁移：已有快照不含 `physical`，读取不受影响。
- 回滚到不认识 `physical` 的后端时，这些场景会读取失败，只做前向修复（沿用 R2 的做法）。
- 示例（`set_environment` 的 `environment`）：

```json
{"sky": {"kind": "physical", "sun_mode": "location",
         "latitude_deg": 30.5728, "longitude_deg": 104.0668, "timezone": "Asia/Shanghai", "place": "成都",
         "date": "2026-10-01", "local_time": "17:40", "north_azimuth_deg": 180,
         "altitude_m": 500, "air_density": 1, "dust_density": 3, "ozone_density": 1},
 "ambient": {"color": "#ffffff", "intensity": 0.4},
 "fog": null}
```

存储后，`sun_elevation_deg`、`sun_azimuth_deg`、`sun_disc`、`sun_size_deg`、`sun_strength`、`sun_temperature_k` 都按缺省补齐。

## 摄像机曝光

### 用途与存储角色
- **用途**：
  - 扩展 `data: 场景文档` 的 `objects[].camera`：曝光模式（环境测光或手动）、环境测光的补偿、手动曝光的 ISO 和快门（光圈沿用现有的 `f_stop`）。
  - 扩展 `scene.render`：默认摄像机（视口自由视角、`render_view` 的临时视点）的曝光模式、补偿，以及手动时的默认曝光值。
  - 曝光只在物理天空下生效。W2 交付手动曝光；修订 v5（owner 2026-10-23）加入环境测光，新建摄像机和默认摄像机缺省环境测光。
- **存储**：与场景文档相同。摄像机的字段位于摄像机对象的内容单元 `object:<id>:content` 内，默认摄像机的字段位于 `render` 单元内。
- **角色**：权威主数据。实际的 EV100、环境测光的测光值和预曝光系数是渲染端的派生量，不落库。
- **所有权**：
  - 摄像机的字段由 `creativescene` 经 `add_objects`、`update_objects` 写入（摄像机属性、助手）。
  - 默认摄像机的字段经 `set_render` 写入（渲染选项卡、助手）。
  - 读取方：渲染端、渲染指纹。

### 结构与身份
新增的摄像机字段与现有摄像机字段平级，`update_objects` 里按键合并；`render` 的新字段在 `set_render` 里按键合并。各字段都可省略，存储时补齐缺省值。

| 路径 | 类型 / 约束 | 缺省 | 说明 |
|---|---|---|---|
| `camera.exposure_mode` | `ambient` \| `manual` | 写入时 `ambient`；读取没有这个字段的已存储摄像机时 `manual` | 曝光模式（修订 v5） |
| `camera.exposure_compensation` | number −5…5（档） | 0 | 环境测光的补偿，正值变亮；手动时保存但不生效（修订 v5） |
| `camera.iso` | number 25…102400 | 100 | 感光度，只在手动时生效 |
| `camera.shutter_s` | number 0.000125…30（秒，即 1/8000 s…30 s） | 0.00025（1/4000 s） | 快门，只在手动时生效 |
| `render.exposure_mode` | `ambient` \| `manual` | `ambient` | 默认摄像机的曝光模式（修订 v5） |
| `render.exposure_compensation` | number −5…5（档） | 0 | 默认摄像机环境测光的补偿（修订 v5） |
| `render.exposure_ev100` | number −10…20 | 15 | 默认摄像机手动时的曝光值（EV100）。15 约为晴天正午 |

- 手动：摄像机的 EV100 = log₂(`f_stop`² / `shutter_s`) − log₂(`iso` / 100)。用现有的 `f_stop`，与 `depth_of_field` 是否打开无关。缺省值（ISO 100、1/4000 s、f/2.8）约为 EV100 15。默认摄像机的 EV100 = `render.exposure_ev100`。
- 环境测光：EV100 = EV_m + max(D(EV_m), L) − 补偿。EV_m 是场景原点水平照度的入射式测光值，D 是夜间压暗，L 是低太阳压暗（Epic design「物理单位与曝光」，修订 v6），都由渲染端从场景算出，不落库。`f_stop` 只决定景深。
- 编辑器在物理天空下添加摄像机时，沿用默认摄像机的曝光设置，新摄像机的画面与视口一样亮：
  - 默认摄像机为环境测光时，写 `exposure_mode: ambient` 和同样的补偿；
  - 默认摄像机为手动时，写 `exposure_mode: manual`，按 `render.exposure_ev100` 换算：先按 ISO 100 取最接近的 1/3 档快门，快门越界时取边界快门，再调 `iso`。缺省光圈 f/2.8 下可达 EV100 约 −11.9…17.9，超出时新摄像机偏暗（已知局限）。
- 缺省值只用于没写曝光字段的写入，例如助手不带曝光地添加摄像机：环境测光，补偿 0。
- 天空不是 `physical` 时，这些字段保存但不生效；切换天空模式时不改写它们。

### 访问模式与保证
- **写**：按现有摄像机字段和渲染字段的规则校验和合并。取值范围由应用保证。`update_objects` 的按键合并在补齐后的旧值上进行：只改 ISO 的旧摄像机仍是手动。
- **读**：旧快照里的摄像机和 `render` 可能缺这些字段，服务端解码时补齐，读取场景的响应里也带齐（与修订 v8 的景深字段、修订 v10 的 `exposure_ev` 相同）：
  - 摄像机缺 `exposure_mode` 时补 `manual`：W2 时期的摄像机都按手动曝光拍，画面和导出不变；
  - `render` 缺 `exposure_mode` 时补 `ambient`：默认摄像机不进导出，没有导出因此过时；
  - 摄像机或 `render` 的 `exposure_mode` 为 `auto`（修订 v5 的取值）时读作 `ambient`（修订 v6 改名）；写入只接受 `ambient`、`manual`；
  - 其余字段补缺省值。
- **渲染指纹**：
  - 摄像机的曝光字段只在 `lit` 且天空为 `physical` 时计入：
    - 手动：计入 `iso`、`shutter_s`；即使景深关闭也计入 `f_stop`，因为光圈决定亮度。不计入 `exposure_mode`（`manual`）和 `exposure_compensation`，所以 W2 时期的摄像机补齐为手动后，哈希输入不变。
    - 环境测光：计入 `exposure_mode`、`exposure_compensation`；不计入 `iso`、`shutter_s`；`f_stop` 按景深的现有规则。
  - `clay`、`line`，以及非物理天空的 `lit`，都清除摄像机的曝光字段；
  - 任何导出方式都不计入 `render` 的曝光字段（`exposure_mode`、`exposure_compensation`、`exposure_ev100`）：导出总是通过场景摄像机。
  - 环境测光的测光值随环境变化，环境已经计入指纹，不另计。
  - 因此改一台摄像机的曝光，只让这台摄像机在物理天空下的 `lit` 导出过时；改默认摄像机的曝光不让任何导出过时。
- 不进导出图来源的 `lens` 快照（`data: 导出图来源` 不变）。

### 生命周期与演进
- 不迁移，读取时补齐（规则见上）。
- 回滚到不认识这些字段的后端时，带这些字段的快照会读取失败，只做前向修复。
- 修订 v5 取代 W2 时「将来加自动曝光时缺省为手动」的约定：新写入的摄像机缺省环境测光；已存储的摄像机读作手动，已有导出不变；默认摄像机缺省环境测光，视口的画面会变，但不影响导出。

## 外部助手连接与 OAuth

### 用途与存储角色
- **用途**：外部助手的授权与身份：连接、OAuth 客户端、授权码、refresh token。
- **存储**：PostgreSQL，新表 `external_agent_connections`、`oauth_clients`、`oauth_authorization_codes`、`oauth_refresh_tokens`。
- **角色**：连接是权威主数据；客户端、授权码、refresh token 是授权服务器内部数据。
- **所有权**：只有 `platform/oauth` 读写。业务模块只拿到连接 ID 和展示名（经助手主体传入），不读这些表。

### 结构与身份

`external_agent_connections`：

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `id` | text | 是 | `cxcon_<uuid>`，主键 |
| `account_id` | text | 是 | 账号隔离；外键到账号 |
| `client_id` | text | 是 | OAuth 客户端标识：CIMD 时是元数据 URL，DCR 时是 `oclient_<uuid>` |
| `client_name` | text ≤ 100 | 是 | 授权时客户端声明的名称，原样保存，用于确认页和审计 |
| `host_kind` | text | 是 | `claude`（claude.ai 连接器，含共用它的 Claude Code）/ `claude_code`（本机添加的 Claude Code）/ `codex` / `chatgpt` / `other`（CHECK）；授权时按客户端元数据（客户端名、回调地址主机、CIMD 地址）识别，识别规则在 C1 实测后固定 |
| `display_name` | text ≤ 100 | 是 | 界面署名：「Claude」「Claude Code」「Codex」「ChatGPT」，`other` 取 `client_name` |
| `scopes` | text[] | 是 | 当前只有 `{creative}` |
| `created_at` | timestamptz | 是 | 授权时间 |
| `last_used_at` | timestamptz | 否 | 最近一次工具调用；每分钟最多更新一次 |
| `revoked_at` | timestamptz | 否 | null 表示有效 |
| `revoked_reason` | text | 否 | `user`（摄影师在接入页断开）/ `refresh_replay`（检测到已轮换的 refresh token 被重放）/ `account_disabled`（CHECK）；`revoked_at` 非空时必填 |

索引：`(account_id, revoked_at, last_used_at DESC)`。

`oauth_clients`：

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `client_id` | text | 是 | 主键 |
| `registration` | text | 是 | `cimd` / `dcr`（CHECK） |
| `client_name` | text ≤ 100 | 是 | — |
| `redirect_uris` | text[] | 是 | 1–5 个；每个都是回环地址（`http://127.0.0.1:*`、`http://localhost:*`，命令行宿主）或 https（网页端宿主的服务端回调，例如 claude.ai、ChatGPT） |
| `token_endpoint_auth_method` | text | 是 | `none`（公共客户端）/ `client_secret_post` / `client_secret_basic`（机密客户端，网页端宿主）（CHECK）；CIMD 客户端只能是 `none` |
| `client_secret_hash` | text | 机密客户端时 | 注册时签发的密钥的 SHA-256；明文只在注册响应里返回一次 |
| `metadata` | jsonb | 是 | 注册时或 CIMD 拉取到的原始元数据（≤ 5 KB） |
| `fetched_at` | timestamptz | CIMD 时 | 上次拉取时间；超过缓存期（≤ 24 小时）再用时重新拉取 |
| `created_at` | timestamptz | 是 | — |

客户端不属于任何账号：同一个客户端（例如 claude.ai 的连接器）可被多个账号授权。DCR 客户端 90 天没有被任何连接使用时由维护任务删除。

`oauth_authorization_codes`：主键 `code_hash`（SHA-256），列 `client_id`、`account_id`、`connection_id`、`redirect_uri`、`code_challenge`（S256）、`resource`、`expires_at`（签发后 60 秒）、`used_at`。只能用一次；第二次使用时断开对应连接。过期一天后删除。

`oauth_refresh_tokens`：主键 `token_hash`（SHA-256），列 `connection_id`、`account_id`、`state`（`current` / `rotated` / `revoked`，CHECK）、`created_at`、`last_used_at`、`absolute_expires_at`（连接内第一张 refresh token 签发后 90 天）。每个连接同时最多一行 `current`（部分唯一索引）。空闲超过 30 天视为失效。

### 访问模式与保证
- **授权确认**：同一事务建连接、写授权码。同一账号对同一 `client_id` 再次授权时新建一个连接，不复用旧连接（旧连接保持原状，摄影师可以在接入页断开）。
- **换令牌**：锁授权码行 → 校验未用、未过期、`redirect_uri`、PKCE、`resource` → 标记已用 → 写第一张 refresh token。
- **refresh**：锁 refresh 行 → `current` 则改为 `rotated` 并写新的 `current`；`rotated` 则断开连接（`refresh_replay`）、把该连接所有行改为 `revoked`。
- **每次 MCP 请求**：按 `id` 读连接，`revoked_at` 为 null 才放行。
- **断开**：同一事务写 `revoked_at`、作废 refresh 链，并通过 `creativescene` 的端口取消该连接非终态的场景客户端任务（C3 起）；提交后发账号失效通知。
- **保证方**：
  - 由数据库保证：主键唯一、CHECK、每连接一行 `current`。
  - 由应用保证：授权码一次性、PKCE 与 `resource` 校验、断开的级联。

### 生命周期与演进
- 连接永不物理删除。业务表用它的 ID 做署名，已断开的连接仍是署名来源。
- 账号停用时，维护任务断开它的全部连接（`account_disabled`）。
- 以后做细粒度授权时扩展 `scopes`，存量连接保持 `{creative}`。

## 夜空

### 用途与存储角色
- **用途**：扩展物理天空，控制月亮、星星和银河的绘制。
- **存储**：`scene.environment.sky.night`，位于 `environment` 单元内。
- **角色**：权威主数据。月亮的位置和月相、星星的位置都是渲染端由地点和时间算出的派生量。
- **所有权**：同 `data: 物理天空`。

### 结构与身份

| 路径 | 类型 | 缺省 | 说明 |
|---|---|---|---|
| `sky.night` | object | 下列缺省 | 只在 `sky.kind = physical` 时允许，可省略 |
| `sky.night.moon` | boolean | true | 月亮（月盘、月光） |
| `sky.night.stars` | boolean | true | 星表中的亮星 |
| `sky.night.milky_way` | boolean | true | 银河（渲染端程序化生成） |
| `sky.night.moon_strength` | number | 1 | 月亮的亮度倍率，0…10：月盘、月光和月光照亮的天空一起变化 |
| `sky.night.moon_temperature_k` | number | 6500 | 月亮的色温，2000…12000 K；6500 为物理计算的颜色，越低越暖 |
| `sky.night.stars_strength` | number | 1 | 星空的亮度倍率，0…10：星星、银河和夜天光一起变化 |
| `sky.night.stars_temperature_k` | number | 6500 | 星空的色温，2000…12000 K，含义同上 |
| `sky.night.night_look` | number | 1 | 夜色强度，0…1：入夜后画面偏蓝、降饱和的程度；0 为纯物理颜色（修订 v5） |

- 夜空只在 `sun_mode = location` 时绘制；手动模式下字段保存但不生效。`night_look` 例外：夜色只取决于场景照度，两种太阳模式下都生效（Epic design「夜空」）。
- 亮度倍率和色温与太阳的 `sun_strength`、`sun_temperature_k` 同义（owner 2026-10-22，修订 v4）。
- `stars` 同时控制星星和夜天光（无月晴夜天空本身的微光）。
- 天亮后夜空的亮度自然被天空盖过，不需要另外设开关。
- 其他天空模式下写 `night` 返回 400。

### 访问模式与保证
- **写**：随 `set_environment` 一起写，读取时补齐缺省值。
- **渲染指纹**：随 `sky` 计入 `lit`，不计入 `clay`、`line`。
- **助手的月亮参考**（修订 v4）：物理天空的地点模式下，`read_scene` 和写入了环境的 `edit_scene` 结果里在 `sun` 旁边带 `moon`：当前月亮的视高度和方位（含场景坐标的方位）、月相名称与照亮比例、当天的月出月落、前后最近的满月和新月日期（当地日期）。服务端计算，不存储，不进指纹；`night.moon` 关闭时照样给出（它描述的是天上，不是画面）。

### 生命周期与演进
- 不迁移。W2 交付之后、W3 交付之前存储的物理天空没有 `night`，读取时补齐为缺省值（开关全部 `true`，倍率 1，色温 6500，夜色 1）；只写了部分字段的 `night` 同样逐项补齐。W3 上线后，这些场景的 `lit` 导出各提示一次「场景已更新」（指纹按补齐后的快照计算），与 `data: 空气透视` 相同。
- 回滚同 `data: 物理天空`。

## 空气透视

### 用途与存储角色
- **用途**：扩展物理天空，控制空气透视：远处景物按大气的散射和透射变蓝变淡。
- **存储**：`scene.environment.sky.aerial_perspective`，位于 `environment` 单元内。
- **角色**：权威主数据。空气透视的体积是渲染端的派生量。
- **所有权**：同 `data: 物理天空`。

### 结构与身份

| 路径 | 类型 / 约束 | 缺省 | 说明 |
|---|---|---|---|
| `sky.aerial_perspective` | object | 下列缺省 | 只在 `sky.kind = physical` 时允许，可省略 |
| `sky.aerial_perspective.enabled` | boolean | true | 开关 |
| `sky.aerial_perspective.distance_scale` | number 0.1…1000 | 1 | 计算空气透视时，摄像机到表面的距离乘以这个倍率；调大后小尺度的场景也能看出效果。天空背景不受影响 |

- 与全局雾、体积物件叠加，不互相替代（`scene-world-environment` design「合成顺序」）。
- 其他天空模式下写这个字段返回 400。

### 访问模式与保证
- **写**：随 `set_environment` 一起写，读取时补齐缺省值。
- **渲染指纹**：随 `sky` 计入 `lit`，不计入 `clay`、`line`。

### 生命周期与演进
- 不迁移。W4 交付之前存储的物理天空没有这个字段，读取时补齐为缺省值（开启，倍率 1）。W4 上线后，这些场景出现空气透视；渲染指纹按补齐后的快照计算，因此它们的 `lit` 导出各提示一次「场景已更新」。这是预期行为：画面确实变了。
- 回滚同 `data: 物理天空`。

## 体积物件

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的对象类型，新增 `kind = "volume"`：立方体或球体范围内的均匀介质，有散射和吸收，受太阳、聚光和点光照亮，形成光束和阴影。参照 Blender 中赋予了 Volume Scatter 和 Volume Absorption 的物体。
- **存储**：与场景文档相同，位于快照载荷的 `objects[]` 内。摆放字段在 `object:<id>`，内容字段 `volume` 在 `object:<id>:content`。
- **角色**：权威主数据。
- **所有权**：
  - 由 `creativescene` 经 `add_objects`、`update_objects`、`remove_objects`、`reparent_objects` 写入（添加菜单、属性栏、物件列表、助手）。
  - 读取方：渲染端、物件列表、助手、渲染指纹。

### 结构与身份
ID、`name`、`parent_id`、`order`、`transform`、`visible`、`locked` 与其他对象相同；遵循任意无环父子层级规则（见 `data: 场景任意父子层级与合并模型`）。

| 路径 | 类型 / 约束 | 缺省 | 说明 |
|---|---|---|---|
| `objects[].kind` | 新增取值 `"volume"` | — | — |
| `objects[].volume` | object | 下列缺省 | `kind = volume` 时必须有（字段可省略，存储时补齐）；其他类型不得出现 |
| `volume.shape` | `"box"` \| `"sphere"` | `box` | 单位体：边长 1 m 的立方体，或直径 1 m 的球；中心在物件原点，大小和形状由 `transform.scale` 决定 |
| `volume.scatter_color` | `#rrggbb` | `#cccccc` | 散射颜色 |
| `volume.scatter_density` | number 0…100（每米） | 0.1 | 散射密度。散射系数 σs = `scatter_density` × `scatter_color`（线性值），同 Blender 的 Volume Scatter |
| `volume.anisotropy` | number −0.95…0.95 | 0 | Henyey–Greenstein 相函数的 g；正值为前向散射，逆光时光束更亮。同 Blender |
| `volume.absorption_color` | `#rrggbb` | `#cccccc` | 吸收颜色，即透过介质后保留的颜色 |
| `volume.absorption_density` | number 0…100（每米） | 0 | 吸收密度。吸收系数 σa = `absorption_density` × (1 − `absorption_color`)（线性值），同 Blender 的 Volume Absorption |
| `volume.edge_falloff` | number 0…1 | 0.1 | 从边界向内、密度从 0 升到满值所占的比例；0 为硬边 |
| `volume.cast_shadow` | boolean | false | 在表面上投影：太阳、聚光、点光照到被它遮住的表面时，按穿过它的透射率（含吸收颜色）变暗。只在灯本身 `cast_shadow` 为 true、表面接收阴影时生效。关闭时只影响视线（散射与透射）。与灯光的 `cast_shadow` 同名同义（three.js `castShadow`）（修订 v8） |

- 体积物件不得带 `material_slots`、`primitive`、`model`、`light`、`camera`，写了返回 400。
- 每个场景最多 8 个体积物件，超出返回 413（W5 穿刺确认，`scene-world-environment` 修订 v8）。
- 体积物件计入现有的 2000 个对象上限。

### 访问模式与保证
- **写**：沿用对象的写入流程。`update_objects` 里的 `volume` 按键合并（`api: 提交场景命令`）。上限、取值范围和类型匹配由应用保证。
- **绘制**：
  - 只在最终渲染、`lit` 导出和 `render_view` 的 `lit` 里绘制。
  - 在白模、线框和材质预览的视口里只显示范围线框，和灯光、摄像机等辅助对象一样不参与着色。白模导出、线稿导出和 `render_view` 的 `clay` 不画辅助对象，所以完全看不到体积物件。
  - 所有天空模式下都可用。在物理天空下，按物理单位受光。
  - 受太阳、月光、平行光、聚光、点光和天空光照照亮；WebGPU 和 WebGL2 两个后端都绘制（W5 穿刺，修订 v8）。灯多时按对体积的贡献取前几盏照亮体积，其余只照亮表面（修订 v9）。
- **渲染指纹**：`lit` 计入体积物件，`clay`、`line` 清除。

### 生命周期与演进
- 新增对象类型，不迁移。
- 回滚到不认识 `volume` 的后端时，含体积物件的场景会读取失败，只做前向修复。
- 示例（`add_objects` 的一项）：

```json
{"id": "sobj_V1o2l3u4m5e6F7o8g9x0q", "kind": "volume", "name": "窗前的雾", "parent_id": null, "order": 4,
 "transform": {"position": [0, 1.5, -2], "rotation": [0, 0, 0, 1], "scale": [4, 3, 3]},
 "visible": true, "locked": false,
 "volume": {"shape": "box", "scatter_color": "#e8e4dc", "scatter_density": 0.3, "anisotropy": 0.6,
            "absorption_color": "#cccccc", "absorption_density": 0, "edge_falloff": 0.2, "cast_shadow": false}}
```

## 光源尺寸

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的 `objects[].light`，照 Blender 的光源模型给点光、聚光和平行光加上尺寸：
  - 点光和聚光是有半径的球；
  - 平行光是有角径的圆盘。
  尺寸决定阴影半影的宽度和高光的大小，不改变光源强度。
- **存储**：与场景文档相同。字段位于灯光对象的内容单元 `object:<id>:content` 内。
- **角色**：权威主数据。半影、代表点和滤波半径都是渲染端的派生量，不落库。
- **所有权**：
  - 由 `creativescene` 经 `add_objects`、`update_objects` 写入，写入方是灯光属性面板和助手；
  - 读取方是渲染端和渲染指纹。

### 结构与身份
新字段与现有灯光字段平级，`update_objects` 里按键合并，可省略，存储时补齐缺省值。

| 路径 | 适用 `type` | 类型 / 约束 | 缺省 | 说明 |
|---|---|---|---|---|
| `light.radius_m` | `point`、`spot` | number 0…10（米） | 0.1 | 发光球的半径，即 Blender Point / Spot 的 Radius。0 表示理想点光源，阴影是硬的，与加入本字段前一致 |
| `light.angular_diameter_deg` | `directional` | number 0…30（度） | 0.545 | 光源的角直径，即 Blender Sun 的 Angle。缺省值与 `sky.sun_size_deg` 的缺省值相同。0 表示理想平行光 |

- 写了该类型没有的字段返回 400 并指出字段，与现有规则相同。
- **强度与衰减**：
  - `intensity` 的含义不变，点光和聚光仍为发光强度（cd）。
  - 距离衰减把有效距离 `max(d, radius_m)` 代入现有公式，`decay` 和 0.01 的钳位照旧，`distance` 截断仍按真实距离 d。
  - 缺省 `decay = 2`、`distance = 0` 时，法线朝光源、球面完全在受光面地平线以上的照度为 `intensity / max(d², radius_m², 0.01)`。在光源以外按平方反比衰减，进入光源以内照度不再增大；`radius_m = 0` 时与现状相同。
  - `decay ≠ 2` 或 `distance > 0` 照样代入，但不是物理上精确的解。
- **缩放**：点光和聚光的半径不受物件缩放影响，与 Blender 一致：Blender 的点光和聚光不随物件缩放改变发光半径，只在光源面板里调半径和光锥角（owner 2026-10-27 核对，design U8）。
- **聚光**：`penumbra` 只管光锥边缘，不控制阴影软硬，与 Blender 的 Blend 一样。
- **换类型**：保留新类型也有的字段，去掉其余，缺少的补缺省值。强度的换算见 `data: 面光源`「换类型」；点光、聚光和平行光之间的强度数值原样保留。
- **天空的太阳和月亮**：它们不是灯光对象，没有这两个字段，渲染端这样取角径：
  - 物理天空的太阳取 `sky.sun_size_deg`，与画出的太阳盘一致；
  - 月亮取 0.52°；
  - 程序化天空的太阳取 0.545°。

### 访问模式与保证
- **写**：按现有灯光字段的规则校验和合并，取值范围由应用保证，非有限值返回 400。
- **读**：旧快照里的灯光没有这两个字段，服务端解码时补缺省值，读取场景的响应里也带齐。这与修订 v8 的景深字段、`data: 摄像机曝光` 的做法相同。
- **渲染指纹**：
  - 两个新字段随灯光对象计入 `lit` 指纹，改尺寸会让 `lit` 导出过时。
  - 光源模型版本号：`lit` 的场景里有灯光对象，或天空为 `procedural` 或 `physical`（太阳会投影）时，`lit` 指纹计入版本号。本条交付时为 `lights-v2`。所以这些场景已有的 `lit` 导出各提示一次「场景已更新」；HDRI 或纯色天空、又没有灯光对象的场景不提示。
  - 版本号是服务端指纹的常量，反映的是渲染端的灯光语义。之后哪个改动改变了已有文档的灯光画面，就由它在同一次提交里加一。
  - `clay` 和 `line` 不读取灯光，不计入。
- 不进导出图来源的快照，`data: 导出图来源` 不变。

### 生命周期与演进
- 不迁移，读取时补齐。补齐后已有场景的灯会带上缺省尺寸，阴影变软；需要硬阴影的，把尺寸写成 0。
- 回滚到不认识这两个字段的后端时，读取失败，只做前向修复，同 `render.engine` 的先例。
- 上限是暂定值，S0 后可能经 Epic 修订调整。放宽属于兼容扩展；收紧时，已存的超限值在读取时按新上限截断。
- 强度改用 Blender 的 W 不在本条范围内。

### 表达与样例自查
```json
{"op": "add_objects", "objects": [
  {"id": "sobj_V1StGXR8_Z5jdHi6B-myT", "kind": "light", "name": "主灯", "parent_id": null, "order": 3,
   "transform": {"position": [-2, 3, 1], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]}, "visible": true, "locked": false,
   "light": {"type": "spot", "intensity": 400, "cast_shadow": true, "radius_m": 0.25}}]}
```
存储后为 `{"type":"spot","color":"#ffffff","intensity":400,"cast_shadow":true,"distance":0,"decay":2,"angle":1.0471975511965976,"penumbra":0,"radius_m":0.25}`。

```json
{"op": "update_objects", "updates": [{"object_id": "sobj_V1StGXR8_Z5jdHi6B-myT", "light": {"type": "directional"}}]}
```
存储后为 `{"type":"directional","color":"#ffffff","intensity":400,"cast_shadow":true,"angular_diameter_deg":0.545}`。同一次如果写了 `"radius_m": 0.3`，返回 400，`field` 指向 `light.radius_m`。

## 面光源

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的 `objects[].light`，新增 `type = area`：矩形或椭圆的单面面光源，对应 Blender 的 Area 灯和 three.js 的 `RectAreaLight`，用来做柔光箱、灯板和窗户这类大面积光源。
- **存储**：与场景文档相同，仍是 `kind = light` 的对象，字段位于 `object:<id>:content` 内，不新增对象种类。
- **角色**：权威主数据。LTC 系数、阴影贴图和半影都是渲染端的派生量。
- **所有权**：
  - 由 `creativescene` 经 `add_objects`、`update_objects` 写入，写入方是新建灯光菜单、属性面板和助手；
  - 读取方是渲染端和渲染指纹。

### 结构与身份

| 字段 | 类型 / 约束 | 缺省 | 说明 |
|---|---|---|---|
| `type` | `"area"` | — | 必填 |
| `color` | `#rrggbb` | `#ffffff` | 同其他灯光 |
| `intensity` | number 0…100000（cd/m²） | 10000 | 发光面的亮度，同 three.js `RectAreaLight.intensity`。缺省值约为常见 LED 灯板的亮度量级，0.25 m 方形时法线方向约 625 cd。three.js 的缺省值是 1，在缺省尺寸下只有 0.0625 cd，看不见，所以这里不用它 |
| `cast_shadow` | boolean | false | 同其他灯光 |
| `shape` | `"rectangle"` \| `"ellipse"` | `"rectangle"` | Blender 的 Square 和 Disk 分别是宽高相等的矩形和椭圆 |
| `width` | number 0.01…20（米） | 0.25 | 沿物件局部 X 轴的尺寸，同 three.js `RectAreaLight.width`；椭圆时为 X 向直径 |
| `height` | number 0.01…20（米） | 0.25 | 沿物件局部 Y 轴的尺寸，同 three.js `RectAreaLight.height` |

- **方向**：沿物件局部 −Z 单面发光，背面不发光，与聚光、平行光和 Blender 的 Area 灯一致。
- **缩放**：发光面随物件的世界缩放变化，包括父级物件的缩放，与网格物体和 Blender 一致：实际宽为 `width` 乘以物件在世界空间里局部 X 轴的缩放倍数，实际高为 `height` 乘以局部 Y 轴的倍数，Z 方向的缩放不起作用。物件没有父级、或父级不缩放时，就是 `width × |scale.x|`、`height × |scale.y|`。
- **等效发光强度**：法线方向上的等效发光强度 = `intensity` × 实际发光面积。矩形的面积是实际宽 × 实际高，椭圆是 π/4 × 实际宽 × 实际高。父级非均匀缩放加上子级旋转时，发光面是平行四边形（椭圆是它的内切椭圆），面积按两条实际半轴向量叉积的长度算。
- **没有的字段**：面光源没有 `distance`、`decay`、`angle`、`penumbra`、`radius_m` 和 `angular_diameter_deg`，写了返回 400 并指出字段。衰减由面积分自然得到，距离远大于尺寸时按平方反比下降。
- **换类型**（`update_objects` 里 `light.type` 改变时，由服务端在合并时完成）：
  - 保留新旧类型都有的字段（`color`、`intensity`、`cast_shadow`），去掉其余字段，缺少的补缺省值。
  - 本次写入**没有**显式写 `intensity` 时，按等效发光强度换算，再截断到目标类型的范围：
    - 点光或聚光 → 面光源：`intensity = min(原强度 / 新面积, 100000)`。新面积用本次写入或补齐后的 `width`、`height`、`shape` 和物件更新后的世界缩放计算；
    - 面光源 → 点光或聚光：`intensity = min(原亮度 × 原面积, 1000)`。原面积用原来的宽高、形状和物件更新前的世界缩放计算，同一次更新里同时改了缩放也是如此；
    - 与平行光之间：数值原样保留，截断到目标范围。
  - 本次写入显式写了 `intensity` 时，以写入的值为准，照常校验范围。
  - 编辑器切换类型时，显式写入换算后的值，结果与服务端相同。
- **体积**：体积物件的 `cast_shadow` 对面光源同样生效。在体积散射里，面光源按中心处朝 −Z 的单面余弦光近似，距离衰减钳在 `max(d², 面积/π)`。

### 访问模式与保证
- **写**：按现有灯光字段的规则校验和合并，取值范围和换类型时的换算由应用保证。
- **读**：不涉及存量，旧快照里没有面光源。
- **渲染指纹**：面光源随灯光对象计入 `lit` 指纹，物件缩放本来就在指纹里；`clay` 和 `line` 不计入。本条只新增类型，不改变已有文档的画面，不加光源模型版本号。
- **API**：`api: 提交场景命令` 的外形不变。OpenAPI 的 `CreativeSceneLight`、`CreativeSceneLightPatch` 的 `type` 枚举加 `area`，并加入上面的字段。

### 生命周期与演进
- 新增类型，不迁移。
- 回滚到不认识 `area` 的后端或前端时，含面光源的快照会读取失败，只做前向修复。
- 已知限制：点光和聚光的强度上限 1000 cd，而面光源 20 × 20 m 时等效可达 4×10⁷ cd，两者不对称。属性面板显示等效 cd 后，这个落差会很明显，留待以后修订灯光取值范围时一并处理。
- 以后再加的字段，例如 `spread` 和光源贴图，属于兼容扩展。

### 表达与样例自查
```json
{"op": "add_objects", "objects": [
  {"id": "sobj_2xHkQ9pL7mNcR4tYwB8sE", "kind": "light", "name": "柔光箱", "parent_id": null, "order": 4,
   "transform": {"position": [1.5, 1.8, 2], "rotation": [0, 0.3826834, 0, 0.9238795], "scale": [1, 1, 1]}, "visible": true, "locked": false,
   "light": {"type": "area", "intensity": 8000, "cast_shadow": true, "shape": "ellipse", "width": 0.9, "height": 0.9}}]}
```
存储后为 `{"type":"area","color":"#ffffff","intensity":8000,"cast_shadow":true,"shape":"ellipse","width":0.9,"height":0.9}`。法线方向的等效发光强度 ≈ 8000 × π/4 × 0.9 × 0.9 ≈ 5089 cd。

```json
{"op": "update_objects", "updates": [{"object_id": "sobj_2xHkQ9pL7mNcR4tYwB8sE", "light": {"type": "point"}}]}
```
存储后为 `{"type":"point","color":"#ffffff","intensity":1000,"cast_shadow":true,"distance":0,"decay":2,"radius_m":0.1}`：5089 cd 截断到上限 1000。

`{"type": "area", "decay": 2}` 返回 400，`field` 指向 `light.decay`。

## 材质资产

### 用途与存储角色
- **用途**（修订 v17，C5c1）：资产库可以存放 `material` 资产，即一个材质槽的完整分配（预设、参数、贴图、映射、透明方式），相当于 Blender 的材质资产。可以用到任意物件的任意槽位。
- **存储**：PostgreSQL。
  - `creative_contents.kind` 和 `creative_assets.kind` 的 CHECK 都加 `material`。资产库现有的分组、标签、评分、回收站和筛选对它一视同仁；按画面的筛选（主色、画幅）只作用于图片，材质自然不命中。
  - 每份材质资产引用一个只属于资产库的 `material` 内容修订（I7）：存入时新建内容、写一个修订，之后不再追加修订。
  - 新表 `creative_content_revision_refs`：记录「内容修订持有内容修订」，供材质资产和模型库副本持有其中的贴图。
- **角色**：材质修订是权威主数据，资产行是它在资产库里的入口。持有关系表是从修订载荷派生的索引，与修订同一事务写入，之后不改；它不是事实源，载荷才是。
- **所有权**：只有「材质存入资产库」写材质修订和持有关系；模型库副本的持有关系由「模型存入资产库」写入。场景、画布和通用内容写入口都写不出 `material` 修订。

### 结构与身份
- 内容修订 ID 沿用 `ccrv_…`，内容 ID 沿用 `ccnt_…`，资产 ID 沿用 `ccas_…`。
- 载荷（`creative_content_revisions.payload`，`schema_version = 1`）：

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `material.slot` | object | 是 | 结构同场景对象 `material_slots` 的一个值：`{preset, params, maps?, mapping?, alpha_mode?, alpha_cutoff?}`，校验与补齐规则见 `data: 场景文档`「材质贴图」 |
| `material.source` | `{document_id, object_id, slot_id, revision}` | 是 | 来源说明，只供展示，不构成引用；来源场景被删除后照常保留 |

- 对象：`thumbnail` 角色，256 × 256 的材质球 PNG，必须有。由编辑器渲染，与模型缩略图同一套暂存上传。
- **持有关系表** `creative_content_revision_refs`：

| 列 | 类型 | 约束 |
|---|---|---|
| `account_id` | 账号 ID | 非空；查询由 repository 基座限定（I8） |
| `holder_revision_id` | `ccrv_…` | 非空；持有方修订（材质修订或模型库副本修订），外键到 `creative_content_revisions`，持有方被物理删除时级联删除 |
| `content_revision_id` | `ccrv_…` | 非空；被持有的修订（目前只有图片），外键到 `creative_content_revisions` |
| `role` | text | 非空；CHECK 为 `texture` |

  - 主键 `(account_id, holder_revision_id, content_revision_id)`；索引 `(account_id, content_revision_id)` 供 GC 和可读性判断反查。
  - 同一张图片在一个槽位里用作多种贴图时只写一行。

### 访问模式与保证
- **写**：「材质存入资产库」在一个事务里：校验槽位里的每张图片（本账号、`image`、`ready`、可展示）→ 写材质内容和修订 → 写持有关系行 → 建资产。任一步失败则全部不生效。
- **查重**：`material.slot` 完全相同（JSON 规范化后相等）且不在回收站的材质资产已存在时复用，只追加归类，与模型资产相同。`source` 不参与比较。命中多个时按修订 ID 取第一个仍可展示的；命中的都已不可展示（权利撤销、内容已删）时新建一个，不报错（修订 v19）。
- **GC**：
  - `creativereference.LiveOwnerCondition` 增加一条：存在持有关系行，且持有方修订的 `state` 不是 `deleted`。守卫测试 `projection_roles_test.go` 登记新列。
  - 不递归：持有方修订本身由谁持有，交给它自己的判定。材质资产被彻底删除后，材质修订没有持有方，按现有规则回收（`material` 加入可回收种类），持有关系行随之删除；下一轮 GC 再回收不再被任何人持有的图片。
- **助手可读**：
  - 只有「给槽位配贴图」用单独的判断（`textureReadableInTx`，只在 `edit_scene` 校验贴图时调用）：图片本身按现有的可读判断（`readableRevisionInTx`）可读；否则图片没有被撤销授权，且存在某个持有它的修订（`role = texture`）按现有判断可读。只查一层，所有持有方一条查询判断。撤销仍然优先：图片本身或持有方被撤销，都不可读。
  - 现有的可读判断不变：`read_asset`、画布放置、会话引用不经持有方放宽。这一条只放宽「经可读的材质资产或模型库副本使用其中的贴图」，不放宽单独读取像素（修订 v19：v17 写成在 `readableRevisionInTx` 里加分支，会让 `read_asset` 经持有方读到原图，code review 2026-11-04 发现）。
  - `search_assets kind:material` 对材质项附要点：标题、预设、贴图种类与图片 ID、映射方式、透明方式。`read_asset` 读材质时返回完整的 `slot`，缩略图作为图片附件（条件同模型资产）；贴图只给图片 ID 和宽高，不附原图像素。
- **不变量的保证方**：载荷外形、图片可用性、持有关系与载荷一致，由应用保证；账号范围、主键唯一、种类 CHECK、`role` CHECK 由数据库保证。

### 放置与使用
- 材质资产只能用到场景物件的槽位上，不能放到画布：没有 `core.material` 节点类型，画布的放入、填充和参考选择都不接受它。
- 用到槽位不新增接口：编辑器或助手把 `material.slot` 原样写进 `update_objects` 的 `material_slots`。之后与资产没有关联，修改槽位不影响资产（I7）。图片校验按场景规则进行；经材质资产可读的图片对助手同样可写。

### 生命周期与演进
- 迁移（接在当前最新迁移之后）：两处 kind CHECK 加 `material`，新建 `creative_content_revision_refs`。回滚时如已有 `material` 内容、资产或持有关系行则拒绝，前向修复。
- 资产库不记录材质被哪个场景用过（I7）。
- 以后加入的「内容引用内容」（例如合成卡片引用的人片）复用这张表，`role` 按需扩展 CHECK。

## 内置贴图库

### 用途与存储角色
- **用途**（修订 v20，C5c2）：平台内置的一批 CC0 PBR 贴图，作为材质目录里的内置贴图材质（`kind = textured`），编辑器和助手都能直接选用，不依赖账号里的图片。
- **存储**：
  - **清单**：材质目录 `backend/internal/creativescene/materials.json`，前端经 `make generate` 复制一份，随代码发布。
  - **文件**：现有对象存储的独立前缀 `scene-textures/`，经 `immutablefs.ObjectStore` 写入和读取，与 `avatars/`、`planning/` 同一个驱动开关（`AVATAR_STORAGE_DRIVER`）。本地驱动的根目录是 `SCENE_TEXTURE_LOCAL_ROOT`，缺省为 `AVATAR_LOCAL_ROOT` 的同级目录 `scene-textures`；OSS 驱动用同一个 bucket。
  - **缩略图**：编辑器离线渲染的 256 × 256 材质球 WebP，文件名为条目 ID（`@` 换成 `_`），提交在 `backend/internal/creativescene/builtin_thumbnails/`，后端嵌入二进制供助手读取，`make generate` 复制到前端打包；不进对象存储。每个条目必须有缩略图，目录加载时校验。
- **角色**：清单是权威主数据；对象存储里的文件按清单导入，可以随时从来源站重建。没有数据库表：内置贴图不属于任何账号，ADR-001 的账号隔离不适用。读取接口要求登录（见 `api: 读取内置贴图`）。

### 结构与身份
- 目录条目（`materials[]` 的一项，`kind = textured`）：

| 字段 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `id` | string | 是 | `^[a-z0-9_]+@[1-9][0-9]*$`，与其他预设同一命名空间；发布后条目的贴图和缺省值都不变，改外观发布新版本 |
| `kind` | `"textured"` | 是 | — |
| `label` | string | 是 | 界面名称，中文 |
| `category` | string | 是 | `wood`、`stone`、`brick`、`concrete`、`metal`、`fabric`、`ground`、`tiles`、`roofing`、`leather`、`character` 之一，选材面板据此分组。`character` 是内置模型自带的贴图（scene-pose-system 子项 3） |
| `listed` | boolean | 否 | 缺省 `true`。`false` 时不出现在选材面板、资产库的内置来源和 `search_assets` 里，仍是合法预设，场景照常引用；内置模型的贴图材质用它（`data: 内置模型库` 的 `materials`）。`read_asset` 的 `builtin_id` 仍可读取 |
| `size_m` | number 0.01…100 | 是 | 一块贴图对应的真实宽度（米），取自来源站的标注；`mapping` 省略时的三平面尺寸 |
| `maps` | object | 是 | 键和 `channel` 的语义同 `data: 场景文档`「材质贴图」，引用字段改为 `file`，取值为 `files` 里的文件名；至少有 `base_color` |
| `defaults` | object | 否 | 覆盖 `principled@1` 参数的缺省值，键必须是它的参数；常用 `{color:"#ffffff", roughness:1, metalness:1}`，让贴图原样生效 |
| `files` | `[{name, url?, bytes}]` | 是 | `name` 为 `<sha256>.jpg` 或 `<sha256>.png`（小写十六进制，内容的 sha256；`.png` 自 scene-pose-system 子项 3，用于法线和带透明的贴图）；`url` 是来源站的下载地址，只供导入命令使用，来源站没有直链时省略；`bytes` 是文件大小，单个 ≤ 32 MiB |
| `source` | `{site, asset, author, license}` | 是 | `site` 为 `polyhaven`、`ambientcg` 或 `quaternius`，`license` 固定为 `CC0`；只作记录和致谢，不参与渲染 |

- 对象键：`scene-textures/<sha256>.jpg` 或 `.png`。内容寻址：同一份文件被多个条目引用时只存一份；文件名就是校验依据。
- 示例：

```json
{"id": "wood_floor@1", "kind": "textured", "label": "木地板", "category": "wood", "size_m": 1.7,
 "maps": {"base_color": {"file": "3f2a…c1.jpg"}, "normal": {"file": "9b07…4e.jpg"},
          "roughness": {"file": "51d8…a0.jpg", "channel": "g"}, "metalness": {"file": "51d8…a0.jpg", "channel": "b"},
          "ao": {"file": "51d8…a0.jpg", "channel": "r"}},
 "defaults": {"color": "#ffffff", "roughness": 1, "metalness": 1},
 "files": [{"name": "3f2a…c1.jpg", "url": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/wood_floor/wood_floor_diff_2k.jpg", "bytes": 3981230}, …],
 "source": {"site": "polyhaven", "asset": "wood_floor", "author": "…", "license": "CC0"}}
```

### 访问模式与保证
- **导入**：`creativectl textures import` 逐个检查清单里的文件，对象已存在就跳过；不存在时从 `url` 下载，核对大小和 sha256，一致才写入（`PutImmutable`），不一致则这个文件失败、不写入，其余照常。没有 `url` 的文件从 `--dir <目录>` 里按文件名读取（scene-pose-system 子项 3，素体贴图由转换脚本生成），没给目录或目录里没有时这个文件失败。可以重复执行，结果相同；输出一行 JSON（导入、跳过、失败的文件数和失败原因），有失败时退出码非零。`creativectl textures check` 只检查不下载，供生产预检使用。
- **读取**：经 `api: 读取内置贴图`，只读清单里列出的文件。
- **启动检查**：服务启动后在后台按清单检查一遍对象是否存在，缺失时记错误日志（列出缺失的条目），不阻止启动。
- **不变量的保证方**：文件内容与文件名一致，由导入命令校验 sha256 保证；条目外形、`maps` 引用的文件都在 `files` 里、`defaults` 的键和范围，由目录加载时校验（同现有 `loadMaterials`，不合法时启动失败）和单元测试保证。
- **展现**（修订 v20）：资产库页面、场景编辑器的资产面板和材质槽的「从资产库选」在材质下提供「内置」来源，与「我的」切换浏览，不混排。内置项来自前端的目录副本，前端按名称、品类本地过滤，不分页；不能评分、打标签、分组、收藏、进回收站，没有资产 ID、修订和入库时间。用到槽位时写 `{preset: "<id>", params: {}}`，与选程序化预设相同。`listed = false` 的条目不展示（scene-pose-system 子项 3）。
- **助手**（修订 v20，scene-pose-system 子项 3 / 子项 5 扩展）：
  - `search_assets` 增加可选参数 `source`：`account`（缺省，现有行为不变）或 `builtin`。`builtin` 只查平台内置目录，按 `query` 匹配名称、品类、标签和来源资产名，可用 `kind: "material"`（不含 `listed = false` 的条目）、`kind: "model"`（`data: 内置模型库`，scene-pose-system 子项 3）与 `kind: "pose"`（`data: 内置姿态库`，scene-pose-system 子项 5），省略 `kind` 时依次合并材质、模型、姿态三类结果，其他种类返回空；忽略分组、标签、评分、画面和排序条件，按目录顺序一次返回全部匹配项，`has_more = false`。三类目录的 `builtin_id` 跨目录全局唯一（启动与单测强制检查）。材质项给 `builtin_id`（条目 ID）、名称、品类、真实尺寸 `size_m` 和可直接写进 `material_slots` 的 `slot`（`{preset}`），不给资产 ID 和修订；模型与姿态项格式见各自数据契约。
  - `read_asset` 增加可选参数 `builtin_id`，与现有的内容修订 ID 二选一：按全局唯一 `builtin_id` 分派到内置贴图材质、内置模型或内置姿态，返回对应要点/完整载荷，缩略图作为图片附件（站内助手遵守 `imageCapable` 与 `image_preview` 外发条件；外部助手遵循 OAuth 连接与外发约定）；不给贴图/模型原文件。
  - 内置来源不是账号数据，不检查账号资产库检索授权（consent），也不计入资产库的读取记录。未知的 `builtin_id` 返回工具错误并列出可用 ID。
  - 外部助手的同名工具（`api: MCP 只读工具`，由活动 Epic `creative-mcp-server` 负责）按「与内置同名」随之获得这两个可选参数，入参只增不改。
- **与账号内容无关**：不进 `creative_document_content_refs`、`creative_content_revision_refs`，不登记 GC 持有方，不受媒体 GC 管理，不计账号配额；读取场景的 `images` 不列它们，单场景 64 张图片的上限也不计入。

### 生命周期与演进
- 新增条目：在目录里追加，上线前跑一次导入。改外观（换图、改缺省值或尺寸）发布新版本，旧版本保留，已有场景不变。
- 新增条目同时要提交它的缩略图（离线脚本生成）。
- 不删除已发布的条目。来源站撤下文件不影响已导入的对象；重建环境时下载失败的条目按「没导入」处理，日志可查。
- 对象存储里不再被任何条目引用的文件不自动清理，数量很少，需要时手工删除。
- 回滚：旧后端不认识 `textured`，目录加载会失败；回滚须连同目录一起回滚，已写进场景的内置贴图材质在旧编辑器里显示为中性灰。只做前向修复。
- scene-pose-system 子项 3：条目加 `listed`，品类加 `character`，文件可以是 `.png`，`url` 可省，来源站加 `quaternius`，导入命令加 `--dir`。只放宽，不迁移；旧后端不认识新品类和 `.png`，目录加载会失败，回滚须连同目录一起回滚，只做前向修复。
- scene-pose-system 子项 5（修订 v14）：`search_assets(source="builtin")` 扩展 `kind: "pose"`（省略 `kind` 时合并材质、模型、姿态）及 `read_asset(builtin_id)` 支持内置姿态，并要求三类目录 `builtin_id` 全局唯一。只增不改，无迁移。

## 场景时间线

### 用途与存储角色
- **用途**：扩展 `data: 场景文档`，独立记录两层正交数据：① 时间线播放参数（`fps`、`range`）与高层业务分镜书签（`markers`）；② 场景级环境/曝光与物件属性的关键帧通道（`scene.animation`、`objects[].animation`）。没有通道的属性所有帧共用基础值。
- **存储**：与场景文档相同，位于快照载荷（`schema_version = 1`）内：`scene.timeline` 在 `timeline` 单元内；`scene.animation` 按路径前缀归入 `environment` 和 `render` 单元；`objects[].animation` 按属性归入物件现有的两个单元（见下「单元」）。不新增表、列或并发单元。
- **角色**：权威主数据。按帧求值的结果是派生量，不落库（`patterns: 关键帧求值`）。
- **所有权**：只有 `creativescene` 经场景命令写入（`api: 场景时间线命令`），写入者是摄影师（编辑器）或助手（`edit_scene`）。读取方是编辑器、渲染端、渲染指纹和助手工具。

### 结构与身份

`scene.timeline`：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `scene.timeline` | object | 否 | 读取没有这个字段的快照时补 `{fps: 24, markers: []}` |
| `timeline.fps` | integer 1…120 | 是 | 24。用于时间线刻度显示与编辑器实时播放帧率换算，不影响静态导出 |
| `timeline.range` | `{start: integer, end: integer}` 或省略 | 否 | 编辑器播放循环起止帧区间；约束 `0 <= start < end <= 100000`。旧快照省略此字段，读取不强制补齐，由编辑器按分镜与关键帧范围推算显示 |
| `timeline.markers[]` | array，≤ 200 | 是 | 按 `frame` 非降序稳定存储（同帧保持写入顺序，服务端写入时用稳定排序） |
| `markers[].id` | string，`smk_<21 位 nanoid>` | 是 | 客户端生成，场景内唯一，删除后不复用（同物件 ID 的规则） |
| `markers[].name` | string ≤ 80 字符 | 是 | 可为空串；界面上为空时显示「分镜 N」（按列表顺序编号） |
| `markers[].frame` | integer 0…100000 | 是 | **允许多个分镜落在同一帧**（例如同一时刻挂载全景与特写两台机位） |
| `markers[].camera_object_id` | string，摄像机物件 ID | 是 | **写入约束**：新增分镜或修改既有分镜的 `camera_object_id` 时，必须非空且指向修改后场景中 `kind = camera` 的物件；场景无摄像机时禁止创建分镜。**事后删机位与历史兼容**：已存在的分镜若绑定的摄像机在后续操作中被删除（或来自历史快照的空串 `""`），保留该分镜记录并在编辑其他分镜时允许其 `camera_object_id` 原样留存不阻塞提交，界面标示为「机位已删，需换绑」（历史空串标示「未绑定摄像机」），在换绑有效摄像机前不能用于导出或按分镜回看 |

`scene.animation` 与 `objects[].animation` 共用通道结构：

| 路径 | 类型 / 约束 | 必须 | 缺省 / 说明 |
|---|---|---|---|
| `scene.animation` | object，键为场景级通道路径 | 否 | 缺省 `{}`；没有通道时存储时去掉这个字段 |
| `objects[].animation` | object，键为物件级通道路径 | 否 | 缺省 `{}`；没有通道时存储时去掉这个字段 |
| `animation.<path>.keys[]` | array，1…1000 项 | 是 | 帧号严格递增；没有关键帧的通道不存储 |
| `keys[].frame` | integer 0…100000 | 是 | — |
| `keys[].value` | 按路径的类型 | 是 | 约束与对应的基础值字段相同；四元数写入时长度与 1 的差 ≤ 1e-3，存储时归一化；颜色遵循既有 `^#[0-9a-fA-F]{6}$` 正则并原样存储（与基础颜色字段一致，不强制改写大小写） |
| `keys[].interp` | `"constant"` \| `"linear"` \| `"ease_in"` \| `"ease_out"` \| `"ease_in_out"` | 否 | 连续属性（`number`、`vector`、`quaternion`、`color`、`time_hhmm`）缺省 `linear`，离散属性只允许并缺省 `constant`；存储时补齐 |

可动画的路径白名单（唯一真源 `backend/internal/creativescene/channels.json`，经 `make generate` 同步至前端）：

**场景级通道（`scene.animation`）**：

| 路径 | 适用条件 | 值与采样类别 | 所在单元 |
|---|---|---|---|
| `environment.sky.sun_elevation_deg` | `sky.kind` 为 `procedural` 或 `physical` | number −10…90（`number`） | `environment` |
| `environment.sky.sun_azimuth_deg` | `sky.kind` 为 `procedural` 或 `physical` | number 0…360（`number`） | `environment` |
| `environment.sky.local_time` | `sky.kind = physical` | `"HH:MM"` 00:00…23:59（`time_hhmm`） | `environment` |
| `environment.ambient.color` | 全部天空类型（`physical` 下保存但不生效） | `#rrggbb`（`color`） | `environment` |
| `environment.ambient.intensity` | 全部天空类型（`physical` 下保存但不生效） | number 0…10（`number`） | `environment` |
| `environment.fog.color` | `environment.fog != null` | `#rrggbb`（`color`） | `environment` |
| `environment.fog.near` | `environment.fog != null` | number `> 0` 且有限（`number`） | `environment` |
| `environment.fog.far` | `environment.fog != null` | number `> 0` 且有限（`number`；求值若 `far <= near` 钳位 `near + 0.001`） | `environment` |
| `render.exposure_ev` | 全部天空类型（`physical` 下保存但不生效） | number −10…10（`number`） | `render` |
| `render.exposure_ev100` | 全部天空类型（非 `physical` 下保存但不生效） | number −10…20（`number`） | `render` |
| `render.exposure_compensation` | 全部天空类型（非 `physical` 下保存但不生效） | number −5…5（`number`） | `render` |

**物件级通道（`objects[].animation`）**：

| 路径 | 物件与适用条件 | 值与采样类别 | 所在单元 |
|---|---|---|---|
| `transform.position` | 全部 | `[x, y, z]`，同 `transform.position`（`vector`） | `object:<id>` |
| `transform.rotation` | 全部 | `[x, y, z, w]` 单位四元数（`quaternion`） | `object:<id>` |
| `transform.scale` | 全部 | `[x, y, z]`，同 `transform.scale`（`vector`） | `object:<id>` |
| `visible` | 全部 | boolean（`discrete`） | `object:<id>` |
| `camera.focal_mm`、`camera.f_stop`、`camera.focus` | `camera` | 同 `objects[].camera`（`number`） | `object:<id>:content` |
| `camera.exposure_compensation`、`camera.iso`、`camera.shutter_s` | `camera` | 同 `data: 摄像机曝光`（`number`） | `object:<id>:content` |
| `camera.sensor_mm`、`camera.aspect`、`camera.depth_of_field`、`camera.focus_object_id`、`camera.exposure_mode` | `camera` | 同上（`discrete`） | `object:<id>:content` |
| `light.intensity` | `light`（全部灯光类型） | number `0…1000`；`light.type = area` 时 `0…100000`（`number`） | `object:<id>:content` |
| `light.color` | `light`（全部灯光类型） | `#rrggbb`（`color`） | `object:<id>:content` |
| `light.distance` | `light`，`type` 为 `point` 或 `spot` | number `≥ 0` 且有限（`number`） | `object:<id>:content` |
| `light.angle` | `light`，`type = spot` | number `0 < angle ≤ π/2`（`number`） | `object:<id>:content` |
| `light.penumbra` | `light`，`type = spot` | number `0…1`（`number`） | `object:<id>:content` |
| `pose.<标准骨骼名>.rotation` | `model_instance`，模型有人形映射 | `[x, y, z, w]` 单位四元数，同 `objects[].pose`（`quaternion`） | `object:<id>:content` |
| `pose.hips.position` | 同上 | `[x, y, z]` 米，同 `objects[].pose` 的 `hips.position`（`vector`） | `object:<id>:content` |
| `pose.node:<节点下标>.rotation` | `model_instance`，模型带骨架 | 单位四元数，同 `objects[].pose`（`quaternion`） | `object:<id>:content` |

- 路径不在白名单里、与 `scene` / 物件 `kind` 不符、与当前 `light.type` / `sky.kind` / `fog` 不兼容，或关键帧值越界，返回 400 并指出路径。
- 切换 `light.type`、`sky.kind` 或关闭雾（`fog = null`）时，快照不得保留新状态下不兼容的通道；调用方须在同一次 `update_objects` / `set_environment` 操作里经 `animation.clear` 清除不兼容通道，否则返回 400。
- `camera.focus_object_id` 的关键帧值按基础值规则校验：写入时非空须指向修改后场景里的 `primitive`、`model_instance` 或 `group`，且不是摄像机自己。
- `near`、`far`、`label`、物件的名称/锁定/父级/顺序/模型/材质槽、以及未列入上表的场景设置不能打关键帧。
- **骨骼通道**：基础值、校验、小数位（四元数保留 6 位且保留符号供最短弧 slerp、位移保留 5 位）与 `set_instance_model` 的 `drop_incompatible_pose` 规则不变。

### 分镜与关键帧彻底正交规则
- **数据正交**：通道只要有 `1…1000` 个帧号严格递增且值合法的关键帧即合法，完全不依赖是否存在分镜；分镜标记只定义「命名采样帧 + 绑定摄像机」，不拥有任何关键帧。
- **求值与渲染**：按分镜渲染/导出或按指定帧摄像机渲染/导出，统一调用 `EvaluateAt(scene, frame)`（见 `patterns: 关键帧求值`）。
- **操作零副作用**：
  - 编辑器与助手的新建、重命名、换绑机位、挪帧、删除分镜操作**仅修改 `scene.timeline.markers`**，绝不新增、重置、搬移或删除任何 `scene.animation` / `objects[].animation` 关键帧；
  - 编辑器在任意帧（无论该帧是否有分镜、无论场景是否有分镜）执行「自动关键帧」、`I` / `Alt+I`、属性菱形切键、摄影表编辑与多帧草稿记录，行为 100% 一致：仅写入目标帧关键帧，不在其他分镜帧隐式补插锚点；本地未记录草稿仅按绝对帧号归档，不受分镜增删挪影响；
  - 命令层移除 `AnimationPatch.marker_id` 与 `timeline` 只读依赖，并发改分镜与并发改关键帧彼此独立、互不冲突。

### 单元
- `timeline` 单元存 `scene.timeline` 的全部内容（含 `fps`、`range`、`markers`）。
- 通道不新增单元，归入对应基础属性所在单元：
  - 场景级 `environment.*` 路径归入 `environment` 单元；
  - 场景级 `render.*` 路径归入 `render` 单元；
  - 物件摆放类路径（`transform.*`、`visible`）归入 `object:<id>`；
  - 物件内容类路径（`camera.*`、`light.*`、`pose.*`）归入 `object:<id>:content`。
- 改通道与改同一属性的基础值在同一单元做并发控制；单元总数（上限 4096）保持不变。

### 客户端任务的分镜与帧字段
- `render_view` 支持 `(camera_object_id, frame)` 或便捷 `marker_id`（取该分镜当前帧与绑定摄像机）；
- `export_shots` 支持 `marker_ids`（按分镜导出）或 `camera_object_ids` + 可选 `frame`（按指定帧摄像机导出，省略缺省 `0`），求值均走 `patterns: 关键帧求值`。

### 访问模式与保证
- **写**：按 `api: 场景时间线命令` 在文档行锁内校验并应用，与其他场景命令同一事务。由应用保证：
  - 标记 ID 唯一、帧号合法（允许同帧多标记）、按 `frame` 非降序稳定存储、新增与改绑标记的 `camera_object_id` 非空且指向有效摄像机；`range`（如提供）满足 `0 <= start < end <= 100000`。
  - 通道路径在白名单内，并与 `scene` / 物件 `kind` / 当前 `light.type` / `sky.kind` / `fog` 状态兼容。
  - 关键帧帧号严格递增、插值枚举合法、值域合法。
  - 全场景关键帧总数（`scene.animation` 与 `objects[].animation` 合计）≤ 20000，快照仍 ≤ 512 KiB。
- **读**：读取场景时随快照原样返回；服务端解码时补齐 `timeline` 缺省值与各通道关键帧缺省 `interp`；允许读取历史含空 `camera_object_id` 或已删机位的分镜。
- **求值**：按 `patterns: 关键帧求值`。渲染指纹、导出放置和助手读取在服务端求值；编辑器和渲染端在浏览器里求值。
- **删除**：删除物件时，它的通道随物件一起删除；被删的摄像机仍可能被既有分镜引用（界面标示「机位已删，需换绑」）。
- **恢复**：`restore` 和 `restore_units` 按单元恢复：`timeline` 单元恢复分镜标记与播放区间；`environment` 单元恢复环境及 `scene.animation` 中的 `environment.*` 通道；`render` 单元恢复渲染设置及 `scene.animation` 中的 `render.*` 通道；物件单元恢复时，该单元对应的通道一起恢复。

### 生命周期与演进
- 不迁移：既有快照（含空 `camera_object_id` 分镜、无 `scene.animation`、无 `timeline.range`）全部直接可读，求值结果、画面与渲染指纹不变。
- 前后端同一版本上线：旧客户端若发送已移除的 `animation.marker_id` 或以空 `camera_object_id` 新建分镜将收到 400 拒绝，仅做前向修复。
- 后续：
  - `interp = "bezier"` 及曲线控制柄（Graph Editor 时扩展）；
  - 材质参数动画通道；
  - 密集动画拆出快照存储。

## 角色卡

### 用途与存储角色
- **用途**：资产库里的角色卡及其版本历史。存角色名、外貌描述、参考图、原始素材、身份字段和来源备注；不存造型层级、3D 模型、使用记录（资产库不记录被哪个画布用过，沿用资产库现有约定）。
- **存储**：PostgreSQL，关系型 + 修订载荷 jsonb。历史基线（迁移 `0082_creative_character_cards`）已建 `character` kind 与 `role = character` 约束；本次新增轻量迁移 `0086_creative_character_undo_hold`：
  - `creative_revision_holds.reason` CHECK 约束增加 `'undo'`，用于在助手改版时为被替换的旧修订保存 30 天有效期的账号内持有根。
- **角色**：内容修订载荷是权威主数据；资产行是它在资产库的入口，`content_revision_id` 指向当前版本；持有关系行和搜索索引是从载荷派生的，与修订同一事务写入。
- **所有权**：只有 `creativelibrary.CreateCharacter`、`creativelibrary.SaveCharacterRevision`、`creativelibrary.PatchCharacterRevision`（与 `SaveCharacterRevision` 共用同一事务写路径）经 `creativecontent.WriteCharacterAndRetain` 写角色卡内容和资产。调用方是网页接口 `api: 新建角色卡`、`api: 角色卡存新版本`，以及内置助手的 `create_character`、`revise_character`（`api: 助手创建与修改角色卡`，经资产库写入日志）。两类调用方写出的角色卡没有区别。场景命令、画布命令、通用内容写入口、按修订存入资产库的入口都写不出 `character`。

### 结构与身份
- 内容 `ccnt_…`、修订 `ccrv_…`、资产 `ccas_…`，沿用现有前缀。一份角色卡 = 一个内容 + 一个资产行；版本 = 该内容的修订，按 `sequence` 递增。
- 修订载荷（`creative_content_revisions.payload`，`schema_version = 1`）：

| 路径 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `character.name` | string | 是 | 1–60 个 Unicode 码点，去掉首尾空白后非空。用于提示词和资产标题 |
| `character.appearance` | string | 是 | 1–2000 码点。稳定的外貌特征，生成时附在提示词后 |
| `character.views` | array | 是 | 1–4 项，有顺序，第一项是封面。元素见下表；同一图片修订不能出现两次 |
| `character.sources` | array | 是 | 0–12 项，元素 `{content_revision_id}`；可以为空数组。不交给生图模型 |
| `character.aliases` | string[] | 否 | ≤ 10 项，每项 1–60 码点，规范化后互不相同，也不等于 `name`。只用于搜索和助手识别，不进提示词。缺省等同空数组 |
| `character.variant` | string | 否 | 版本说明，1–40 码点，例如「常服」「第三灵基」。缺省表示没有 |
| `character.origin` | string | 否 | `original`（原创）或 `derivative`（作品衍生），只用于展示和以后的市场分类，不影响任何校验。没有真人选项。缺省表示未说明 |
| `character.ip` | object | 否 | 所属 IP，原创和衍生都可以填（原创时是自己的系列名）。结构见下表 |
| `character.work` | string | 否 | 作品，1–100 码点。有 `ip` 时才允许；IP 和作品相同时不填。写入时按「作品归一」处理 |
| `character.attribution` | string | 否 | ≤ 2000 码点，来源备注（出处、画师、授权说明等），服务端只保存和显示。缺省表示没有填写 |
| `character.source_urls` | string[] | 否 | ≤ 10 项，每项 ≤ 2048，只允许 `http`、`https`，作用同来源备注。缺省等同空数组 |

`character.views[]` 元素：

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `content_revision_id` | string `ccrv_…` | 是 | 本账号、`kind = image`、`state = ready`，并且能用作生成参考的图片修订：建卡时用生成受理同一个检查（`creativecontent.RequireGenerationReferenceRow`），保证「建卡成功、生成时才发现这张图不能用」不会发生。创意空间上传的图默认就满足，摄影师看不到任何额外步骤 |
| `view` | string | 是 | `front` 正面、`three_quarter` 四分之三侧、`side` 侧面、`back` 背面、`face` 脸部特写、`full_body` 全身、`detail` 细节、`turnaround` 设定图（同一张图里有多个视角，例如正侧背同框）、`other` 其他。视角只用于展示和助手理解，不影响生成时的展开顺序 |
| `note` | string | 否 | ≤ 200 码点，例如「左手的手环」 |

`character.ip`：

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `name` | string | 是 | 1–60 码点。总是存名字本身，导出后不依赖任何目录也能看懂 |
| `key` | string | 否 | 内置角色 IP 目录的稳定标识（`data: 内置角色 IP 目录`）。有 `key` 时 `name` 是目录里该 IP 的显示名 |

**IP 归一**（建卡、存新版本时由服务端执行，结果写进载荷）：
1. 请求带 `key`：`key` 必须在目录里，服务端把 `name` 改写为目录显示名。
2. 请求不带 `key`：`name` 规范化后（NFKC、转小写、去首尾空白、连续空白合一）与目录某个 IP 的显示名或别名相同，就补上 `key` 并改写 `name`；同时命中多个 IP 时不补，按自建处理。
3. 都不命中：按自建 IP 保存，`name` 原样（只去首尾空白）。
4. **作品归一**：有 `ip.key`、`work` 规范化后与该 IP 在目录里某部作品的名称或别名相同时，改写为目录里的作品名（「FGO」→「Fate/Grand Order」）；否则原样保存（只去首尾空白）。联想由 `api: 查找角色 IP` 提供。

**可导出不变量**：IP 目录 `key` 是随代码发布、全局稳定的目录标识，载荷内不包含跨账号目录外键；本账号图片修订 ID 在未来跨账号复制/导出时随图片一并重映射。

- 对象：角色卡修订自己没有 `creative_content_objects`。封面、缩略图都取 `views[0]` 那张图片的对象，经现有媒体读取票据读取。
- 持有关系：写修订的同一事务里，`views` 和 `sources` 中每张不同的图片各写一行 `creative_content_revision_refs`（`holder_revision_id` = 角色卡修订，`role = character`）。同一张图同时在 `views` 和 `sources` 里只写一行。
- 改版撤回持有根：助手通过 `PatchCharacterRevision` 实际产生新版本（`!reused`）时，在同一事务内为被替换的旧修订写入一行 `creative_revision_holds`（`id` 由操作 ID 与旧修订 ID 确定性派生，`reason = 'undo'`，`expires_at = now + 30d`）。`creative_revision_holds` 已纳入 `creativereference.LiveOwnerCondition`；到期后自动失效，资产彻底删除（`DeleteAsset` / 回收站清理）时在同一事务内删除该角色内容下所有 `reason = 'undo'` 持有行。
- 资产行：`kind = character`，`title` 由当前版本生成（建卡和存新版本时同步）：有 `variant` 时为 `<name> · <variant>`，否则为 `<name>`。标题保持简短，**不靠标题区分同名角色**：资产列表、选参考的候选、助手的候选都另外显示 IP、作品和版本说明（见下方「列表与筛选」的 `character` 要点）。`description`、收藏、评分、分组、标签照常。`source_url` 不使用（来源页面在载荷的 `source_urls` 里），保持 null。

### 访问模式与保证
- **建卡**：一个事务内校验载荷 → 复核每张图片 → 写内容和第 1 个修订 → 写持有关系 → 建资产行、归类、搜索索引 → `library_revision` +1。任一步失败全部不生效。不查重：内容相同的两次建卡是两张角色卡（同导入模型）。
- **存新版本 / 补丁改版**：锁库 → 锁资产行 → 检查 `kind = character`、回收站和 `expected_revision` →（补丁路径：读取完整当前载荷并合并显式传入的字段，再归一与校验）→ 新载荷与当前版本规范化后 JSON 相等则返回 `reused = true` 不写 → 否则在同一内容上追加修订、写持有关系 → 资产行改指、`title` 同步、`revision` +1 →（补丁路径：同事务写旧修订 30 天 `'undo'` 持有根）→ 搜索索引、`library_revision` +1。
- **列表与筛选**：资产列表的 `kind` 过滤加 `character`；按画面的筛选（主色、画幅）只作用于图片，角色卡不命中。角色卡另有两个过滤：
  - `character_ip`：参数先按「IP 归一」解析。解析成内置 `key` K 时，命中「投影的 key 等于 K」**或**「投影里规范化后的 IP 名等于 K 的显示名或任一别名」——后一条让目录后来收录的自建 IP 不用重建投影也能筛到旧卡。解析不到目录时，按规范化后的 IP 名相等匹配。
  - `character_work`：参数规范化后，如果给了 `character_ip` 且解析到内置 IP，再按该 IP 的作品别名解析成作品名；没给 `character_ip` 时，在全部内置 IP 的作品名和别名里找，唯一命中就解析，命中多部作品时返回 400 `validation_failed`，`details.candidates` 列出候选 `{ip, work}`。最后与投影里规范化后的作品名比较，同样兼容目录收录前写入的旧值。
  - 匹配用的值从当前版本载荷派生，存进资产的搜索投影（`creative_asset_search`，与资产 `revision` 同步更新），不扫载荷。
  - 资产列表与资产读取的每个角色卡项附只读要点 `character: {name, aliases?, variant?, ip?, work?, view_count}`（OpenAPI `CreativeCharacterBrief`），界面用它在标题下面显示「IP · 作品 · 版本说明」，列表/搜索摘要亦可借可选 `aliases` 识别别名与代号。
- **搜索**：资产搜索索引收录 `name`、`aliases`、`variant`、`ip.name`（内置 IP 再加目录别名）、`work`（内置作品再加作品别名）、`appearance`。
- **读取**：资产读取返回当前版本的完整载荷；旧版本按内容修订读取（`GET /creative/content-revisions/{id}`），受 `RequireUsable` 与 `LiveOwnerCondition` 约束。资产库首版不提供版本历史界面。
- **GC**：
  - 资产行是当前版本的持有方（`LiveOwnerCondition` 已有的资产条件，含回收站中的资产）；`creative_revision_holds` 的未过期 `'undo'` 行为改版前的旧版本提供 30 天持有方。
  - 持有关系行在持有方修订 `state` 不是 `deleted` 时持有图片（`data: 材质资产` 已加的条件，不递归）。
  - `character` 加入可回收的内容种类。旧版本没有任何持有方（资产已改指、`'undo'` 持有已到期或已随资产彻底删除清理、没有节点或记录引用）时回收，持有关系行级联删除，下一轮再回收不再被持有的图片。
  - 守卫测试 `projection_roles_test.go` 登记 `role = character`。
- **保证方**：
  - 数据库：账号范围、主键唯一、两处 kind CHECK、`role` CHECK、`creative_revision_holds.reason` CHECK、持有关系外键。
  - 应用：载荷形状、图片可用性、持有关系与载荷一致、IP 与作品归一、资产 `title` 与当前版本一致、搜索投影与当前版本一致、一份角色卡内容只有一个资产行。
- **隔离**：所有读写经 repository 基座限定 `account_id`（ADR-001）。图片复核要求本账号，所以载荷里不会出现其他账号的图片。
- **助手读取**：见 `api: 助手读取与使用角色卡`。

### 生命周期与演进
- 回收站、彻底删除沿用资产库：进回收站只标资产行；彻底删除删资产行、归类以及该角色内容对应的 `creative_revision_holds(reason='undo')`，内容留给 GC。画布节点持有的版本不受影响。
- 历史基线迁移（`0082_creative_character_cards`，已合入）建立了两处 kind CHECK、`role` CHECK 和 `creative_asset_search` 的 IP/作品列与索引。本次增量迁移为 `0086_creative_character_undo_hold`（扩展 `creative_revision_holds.reason` CHECK 加入 `'undo'`；回滚时如存在 `reason = 'undo'` 行则拒绝，前向修复）。
- 视角 `turnaround` 是兼容扩展（`schema_version` 不变）：旧数据不受影响；回退时应优先保留解码读兼容（不能靠仅将当前卡追加为 `other` 来改写仍被画布节点持有的历史版本）。
- 演进：载荷靠 `schema_version` 演进。以后的导入可以加 `imported_from` 之类字段，3D 表示可以加模型引用，都在对应立项时定义。
- OpenAPI（本次增量）：`CreativeCharacterView.view` 枚举加 `turnaround`，`CreativeCharacterBrief` 增加可选 `aliases`（最多 10 项字符串数组），运行 `make generate` 提交 Go/TS 生成物（其余 `CreativeCharacterPayload`、`character` kind 枚举已在 `character-cards` 合入基线）。

### 表达与样例
```json
{
  "character": {
    "name": "芙宁娜",
    "appearance": "白发及肩，发尾挑染浅蓝；异色瞳，左蓝右浅蓝；深蓝礼帽带白色羽饰；蓝白燕尾短外套，白色短裤，黑白条纹长袜。",
    "views": [
      {"content_revision_id": "ccrv_0f3a1c52-7d0e-4c8b-9a41-2e6f5b7c8d90", "view": "front"},
      {"content_revision_id": "ccrv_6b2e9d14-3a7f-4e15-8c02-91d4a6b3f7e8", "view": "side"},
      {"content_revision_id": "ccrv_c4d81a7e-52b9-4f60-a3e7-0b9f2d6c1e54", "view": "face", "note": "眼睛颜色以这张为准"}
    ],
    "sources": [{"content_revision_id": "ccrv_9a7e3b21-0c4d-4f8e-b615-7d2c9e0a3f46"}],
    "aliases": ["芙卡洛斯", "Furina", "水神"],
    "variant": "常服",
    "origin": "derivative",
    "ip": {"name": "原神", "key": "genshin-impact"},
    "attribution": "参考官方立绘",
    "source_urls": ["https://example.com/furina"]
  }
}
```

同 IP 多作品的例子（只列身份字段）：`{"name": "阿尔托莉雅·潘德拉贡", "aliases": ["Saber", "阿尔托莉雅"], "variant": "第三灵基", "origin": "derivative", "ip": {"name": "Fate", "key": "fate"}, "work": "Fate/Grand Order"}`。

访问样例：列出原神的角色卡，按最近更新排序：`GET /api/v1/creative/assets?kind=character&character_ip=genshin-impact`，返回的每一项 `kind = character`、`title = 芙宁娜 · 常服`，封面取第一张参考图。用名字 `character_ip=Genshin` 查询结果相同（命中目录别名）。

## 内置角色 IP 目录

### 用途与存储角色
- **用途**：常见 IP 的标准名称、别名和作品列表，让建卡时「选」而不是「填」，并把「原神 / Genshin / Genshin Impact」归到同一个 IP。不含角色、图片或任何官方素材。
- **存储**：随后端代码发布的静态数据文件，编译时嵌入（`embed`），不进数据库。文件为 `backend/internal/creativelibrary/character_ips.json`。
- **角色**：内置 IP 身份（`key`）的权威来源。角色卡载荷里的 `ip.name` 是写入时的快照，之后目录改名不回写角色卡。
- **所有权**：开发者维护，经代码评审合入；账号不能修改。

### 结构与身份

| 路径 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `ips[].key` | string | 是 | `[a-z0-9-]`，1–60，全目录唯一；**一经发布不改、不复用** |
| `ips[].name` | string | 是 | 显示名（中文优先），1–60 码点 |
| `ips[].aliases` | string[] | 否 | 英文名、简称、旧译名；规范化后在全目录（含所有 `name`）唯一，否则构建期测试失败 |
| `ips[].works` | array | 否 | 旗下作品，只有一个 IP 对应多部作品时才填（如 Fate）；用于作品联想和作品归一 |
| `ips[].works[].name` | string | 是 | 作品名，1–100 码点，同一 IP 下规范化后唯一 |
| `ips[].works[].aliases` | string[] | 否 | 简称、英文名（如「FGO」「Fate/GO」）；同一 IP 下与所有作品名、别名规范化后唯一。不同 IP 之间允许重复，重复时由 `character_work` 的歧义规则处理 |

首批 50–100 个，覆盖常见二游和动漫 IP；名单在实施时整理，owner 过目后合入。

### 访问模式与保证
- 进程启动时载入内存；IP 归一和 `api: 查找角色 IP` 只读内存。
- 构建期测试保证：`key` 格式与唯一、IP 名称和别名规范化后无冲突、同一 IP 下作品名称和别名无冲突、与上一次发布相比没有删除或改名的 `key`（删除改为标记 `retired: true`，不再出现在联想里，但已有 `key` 仍能解析）。

### 生命周期与演进
- 随版本发布增补。退役的 IP 保留条目；已写进角色卡的 `key` 永远可解析。
- 目录改显示名时，已有角色卡的 `ip.name` 不变，按 `key` 过滤和联想不受影响；查看浮窗显示载荷里的名字。
- 目录新收录一个账号早已在用的自建 IP 名（或新增别名）时，旧卡的载荷和投影不改写：过滤按「列表与筛选」的名字兼容规则仍能命中；旧卡下次存新版本时自然归一到 `key`。
- 以后做市场按 IP 浏览，以 `key` 对齐不同账号的角色卡；自建 IP 没有 `key`，只按名字。

## 角色卡节点

### 用途与存储角色
- **用途**：画布上的角色卡。作为图片或视频生成节点的参考，生成时展开（`patterns: 角色卡展开为生成参考`）。
- **存储**：不新开表。仍是 `creative_nodes` 里的一行，节点类型 `core.character`，`content_id` / `content_revision_id` 指向角色卡的内容修订；每次「更新到新版本」和其它媒体节点一样记一条 `creative_node_versions`。
- **读模型**：画布读接口返回节点时，对 `core.character` 附上 `character` 字段（`openapi.yaml` `CreativeNodeCharacterSummary`）：

| 字段 | 类型 | 出现条件 | 说明 |
|---|---|---|---|
| `character.name` | string | 总是 | 节点版本的角色名 |
| `character.cover_revision_id` | string | 总是 | `views[0]` 的图片修订，用来显示封面 |
| `character.view_count` | integer | 总是 | 参考图张数，用于提示「将展开为 N 张参考图」 |
| `character.asset_id` | string | 有对应资产时 | 同一 `content_id`、不在回收站的角色卡资产 |
| `character.latest_revision_id` | string | 资产的当前版本与节点不同时 | 有新版本 |

### 访问模式与保证
- **建节点**：
  - 从资产库放入、拖入、「选参考」：`add_node` 带角色卡资产，内容为资产的当前版本。「选参考」时照常连到目标图片或视频生成节点的 `reference` 端口。前端乐观投影（`outbox.ts`）与服务端保持同一 `prompt_mode = "unavailable"` 与 `maximize` 能力，拖入瞬间不弹出生成提示词面板。
  - 助手：`edit_canvas` 的 `add_node` 接受角色卡资产（`api: 助手读取与使用角色卡`）。
  - 画布的「放入」「填充」不接受角色卡（填充是替换媒体内容，不适用）。
- **连线**：只能作为参考连到图片或视频生成节点（`core.image`、`core.video`，`target_port = reference`）。连到非生成节点（如 `core.text`、`core.link`、`core.character`）或作为 `data` 输入时，画布命令以现有的连线校验错误拒绝。
- **更新到新版本**：动作 `update_character` 把节点内容换成 `latest_revision_id`，产生节点版本，可撤销；与当前相同时不产生版本。
- **新版本提示**：读画布时按节点内容所属的 `content_id` 查资产，规则见上表；查询按画布里的角色卡节点批量进行，不逐个查。

### 生命周期与演进
- 删除节点即解除持有。角色卡资产进回收站或彻底删除，不影响节点已持有的版本，节点照常可以查看快照和生成，只是不再有 `asset_id` 和新版本提示。
- 新节点类型，没有存量，不需要回填。

## 运行中附带内容的外发授权

- 权威定义在 `docs/product/creative-canvas-system/data-model.md`「外发同意的资源边界」，本次整段改写为账号级规则。
- 外发需要同时满足两点：
  - 账号有有效的外发同意（见「账号外发同意」）。
  - 内容在本运行的读取范围内：当前画布节点持有的内容；本对话中、序号在触发消息之前或属于本运行的完整消息所引用的内容；**本对话中后台任务完成通知（`role=system` 且关联后台任务）所引用的内容**；同意允许检索素材库时，未进回收站的资产的当前修订。
- 各内容仍逐项校验：属于本账号且当前可用（`RequireUsable(display)`，含用途权利）；数据类别在同意范围内；图片要求运行模型能看图；派发前照常复核同意和可用性。
- 摄影师新建消息、插队、补充时附带或 @ 引用的内容，都写在本运行的消息上，所以由上面第二条分支覆盖，不需要清单。
- 完成通知单列一条分支，是因为运行中途送达的通知序号在触发消息之后，自动运行的触发消息本身也不满足「序号在之前」；通知不属于某次运行，按对话读取。
- 删除的规则：
  - `selected_revisions` 清单（`creative_egress_consent_contents`）不再参与判断；
  - 「被本对话已撤回的授权列过的修订一律拒绝」这条规则不再存在。
- 不变：工具返回的素材、助手检索得到的内容，仍按读取范围和逐项校验处理。
- 素材库关闭后，本运行和本对话历史里素材库工具（`search_assets` 查账号素材库、`read_library`、`read_library_result`、整理/管理/回收站/恢复、`save_to_library`）返回的内容不再随之后的请求发出，换成一句占位说明；`read_history` 和压缩摘要的转录同样处理。请求组装时素材库还开着、派发事务提交前关了的，这次派发被拒绝，运行以 `creative_egress_library_closed` 结束（门禁上按缺少同意处理，只是结束原因单列，前端提示「素材库检索已关闭」而不是「发送前说明有更新」）。`read_asset` 读到的素材库内容属于本运行自己的会话引用，按「已有会话引用仍按原许可读取」继续可读，不在占位范围内。
- 修订（agent-tool-background）：读取范围增加完成通知分支。

## 内置模型库

### 用途与存储角色
- **用途**（scene-pose-system 子项 3）：平台内置的模型，目前是两个素体（一男一女的人形角色）。所有账号都能放进场景，不能修改；以后的内置配件（发型等）也进这里。
- **存储**：
  - **清单**：`backend/internal/creativescene/models.json`，经 Go `embed` 读入；`make generate` 原样复制到 `frontend/src/creative-scene/builtinModels.gen.json`，`make generate-check` 比对漂移，前端不得手写另一份。
  - **文件**：GLB 放在现有对象存储的独立前缀 `scene-models/`，驱动、bucket 和本地根目录的规则与 `scene-textures/` 相同（本地驱动的根目录是 `SCENE_MODEL_LOCAL_ROOT`，缺省为 `AVATAR_LOCAL_ROOT` 的同级目录 `scene-models`）。
  - **贴图**：不在本条目里。素体的贴图是材质目录里不上架（`listed: false`）的内置贴图材质（`data: 内置贴图库`），条目的 `materials` 引用它们。
  - **缩略图**：编辑器离线渲染的 256 × 256 WebP，提交在 `backend/internal/creativescene/builtin_thumbnails/models/<id 中 @ 换成 _>.webp`，后端嵌入供助手读取，`make generate` 复制到前端打包。每个条目必须有缩略图。
- **角色**：清单是权威主数据；对象存储里的文件按清单导入。没有数据库表：内置模型不属于任何账号，ADR-001 的账号隔离不适用。读取接口要求登录（`api: 读取内置模型文件`）。

### 结构与身份
- 条目（`models[]` 的一项）：

| 字段 | 类型 | 必须 | 约束 |
|---|---|---|---|
| `id` | string | 是 | `^[a-z0-9_]+@[1-9][0-9]*$`，内置模型自己的命名空间；发布后条目的文件、manifest、`rig`、`materials` 都不变，改动发布新版本 |
| `label` | string | 是 | 界面名称，中文，如「女素体」 |
| `category` | `"humanoid"` | 是 | 目前只有人形角色 |
| `mount` | `floor`/`wall`/`ceiling`/`free` | 是 | 同 `model.generator.mount` |
| `glb` | `{name, bytes}` | 是 | `name` 为 `<sha256>.glb`（小写十六进制，内容的 sha256）；`bytes` 为文件大小。GLB 在 `data: 模型内容` 的静态子集 + 蒙皮子集内 |
| `manifest` | object | 是 | 结构与算法同 `data: 模型内容` 的 manifest（含 `skeleton`），由导入命令从 GLB 算出后写进清单 |
| `rig` | object | 否 | 结构与校验同 `model.rig`；人形素体必有 `humanoid` |
| `materials` | `{<slot_id>: 槽位值}` | 是 | 放进场景时写进实例 `material_slots` 的值，结构同 `data: 场景文档` 的槽位值；键必须是 manifest 的槽位，`preset` 必须在材质目录里 |
| `source` | `{site, asset, author, license, url}` | 是 | 素体为 `{"quaternius", "Universal Base Characters", "Quaternius", "CC0", "https://quaternius.com/packs/universalbasecharacters.html"}`；只作记录和致谢 |

- 对象键：`scene-models/<sha256>.glb`，内容寻址。
- 示例：

```json
{"id": "body_female@1", "label": "女素体", "category": "humanoid", "mount": "floor",
 "glb": {"name": "7c41…e2.glb", "bytes": 1041208},
 "manifest": {"bounds": {"min": [-0.86, 0, -0.14], "max": [0.86, 1.68, 0.12]}, "triangles": 15060,
              "slots": [{"id": "body"}, {"id": "eyes"}, {"id": "brows"}], "parts": [], "anchors": [], "uv": true,
              "skeleton": {"joints": [{"node": 4, "parent": null, "name": "root"}, {"node": 5, "parent": 4, "name": "pelvis"}, …],
                           "fingerprint": "s1-2b9e…"}},
 "rig": {"humanoid": {"hips": 5, "spine": 6, "chest": 7, "upperChest": 8, …, "leftLittleDistal": 33}},
 "materials": {"body": {"preset": "ubc_female_body@1", "params": {}, "mapping": {"kind": "uv"}},
               "eyes": {"preset": "ubc_eyes@1", "params": {}, "mapping": {"kind": "uv"}},
               "brows": {"preset": "ubc_brows_female@1", "params": {}, "mapping": {"kind": "uv"}, "alpha_mode": "clip"}},
 "source": {"site": "quaternius", "asset": "Universal Base Characters", "author": "Quaternius", "license": "CC0",
            "url": "https://quaternius.com/packs/universalbasecharacters.html"}}
```

### 访问模式与保证
- **生成与导入**：
  - GLB 由仓库里的转换脚本从来源包生成，走与「导入模型」相同的换算（拆出贴图、材质换成槽位）。来源站没有直链，来源包需要手工下载。
  - `creativectl models import --dir <目录>` 逐个处理清单里的 GLB：对象已存在就跳过；否则从目录读 `<sha256>.glb`，核对大小和 sha256，用 worker 的 GLB 校验（静态子集 + 蒙皮子集）检查，重算 manifest，与清单比对（规则同 `commit_model` 的 manifest 比对），全部一致才写入（`PutImmutable`）。
  - 可以重复执行；输出一行 JSON（导入、跳过、失败数和原因），有失败时退出码非零。
  - `creativectl models check` 只检查对象是否存在，供生产预检。
- **目录加载**（服务启动时，不合法则启动失败；同时有单元测试）：
  - 条目外形正确。
  - `materials` 的键是 manifest 的槽位，预设都在材质目录里。
  - `rig` 按 `patterns: 标准人形骨骼` 校验，下标都在 `manifest.skeleton` 里。
  - 每个条目都有缩略图。
- **启动检查**：服务启动后在后台检查对象是否存在，缺失时记错误日志，不阻止启动。
- **放置**：场景物件写 `model: {builtin: "<id>"}`（`data: 场景文档`）。编辑器放入时把条目的 `materials` 写进实例的 `material_slots`；助手经 `edit_scene` 放入时，工具层在助手没写 `material_slots` 时补上。之后换材质只改实例。
- **展现**（修订 v8）：
  - 资产库页面和场景编辑器的资产面板在模型下提供「内置」来源，与「我的」切换浏览，不混排，做法同 `data: 内置贴图库` 的「展现」：来自前端的清单副本，按名称、品类本地过滤，不分页。资产库的查看浮窗显示 3D 预览、来源与授权；场景资产面板里拖入或双击放置。
  - 场景编辑器的「添加」菜单另有「素体」，作为快捷入口。
  - 内置模型不能评分、打标签、分组、收藏、进回收站，没有资产 ID 和修订。
  - 属性栏显示「素体」、来源与授权；不能改参数、代码，不能做面级材质分配。
- **助手**：
  - `search_assets` 的 `source: builtin` 接受 `kind: "model"`，按 `query` 匹配名称、品类和标签（如「女」「男」「人形」「素体」）。每项给 `builtin_id`、名称、品类、`mount`、包围盒尺寸和 `humanoid: true`。
  - `read_asset` 的 `builtin_id` 接受内置模型：返回要点、槽位、`materials` 和缩略图（图片附件）。
  - 不检查资产库授权（consent），不计入读取记录；未知的 `builtin_id` 返回工具错误并列出可用 ID。
  - 外部助手的同名工具按「与内置同名」随之获得。
- **与账号内容无关**：不进 `creative_document_content_refs`、`creative_content_revision_refs`，不登记 GC 持有方，不受媒体 GC 管理，不计账号配额。

### 生命周期与演进
- 新增条目：在清单里追加，同时提交缩略图，上线前跑一次导入。改动发布新版本，旧版本保留，已有场景不变。不删除已发布的条目。
- 对象存储里不再被任何条目引用的文件不自动清理。
- 首次定义（scene-pose-system 子项 3），无迁移。回滚：旧后端不认识 `model.builtin`，读取放了素体的场景会失败，只做前向修复，前后端同一版本上线。

## 账号外发同意

### 用途与存储角色

- 用途：服务端判断一个账号当前能否外发，以及能否检索素材库；保留每次同意、修改和撤回的证据。
- 存储：PostgreSQL。沿用 `creative_egress_consents`，用 `conversation_id IS NULL` 的行表示账号级同意；新增 `creative_egress_consent_states`，每个账号一行。
- 角色：权威主数据。所有权：`creativeagent`。
- 外部可见形式是派生读模型：`GET /creative/egress-consent` 的 `CreativeEgressConsentState`。

### 结构与身份

`creative_egress_consent_states`：

| 列 | 类型 | 必须 | 约束与含义 |
|---|---|---|---|
| `account_id` | text | 是 | 主键 |
| `current_consent_id` | text | 否 | 当前同意的 `creative_egress_consents.id`；为 null 表示没有同意 |
| `last_revoked_at` | timestamptz | 否 | 最近一次撤回的时间，用来区分「已撤回」和「从未同意」 |
| `revision` | bigint | 是 | 从 1 开始，每次同意变化或撤回加 1 |
| `created_at`、`updated_at` | timestamptz | 是 | 服务端时间 |

`creative_egress_consents` 中的账号级行：

| 列 | 账号级取值 |
|---|---|
| `id` | `ccec_<uuid>` |
| `conversation_id` | null |
| `vendor_key` / `purpose` | `platform` / `creative_assistance`，与现有约定相同 |
| `scope` | `{"mode": "account_library" \| "selected_revisions", "data_classes": ["text","image_preview","media_metadata","canvas_metadata"]}`。`account_library` 表示允许检索素材库；`selected_revisions` 不带清单，表示不允许 |
| `policy_version` | 同意时的说明版本，本次为 `egress-2026-11-1` |
| `superseded_at` | **新增列**，可空。因修改素材库选择而不再是当前同意的时间 |
| `revoked_at` | 撤回时间 |

约束：

- 部分唯一索引 `(account_id) WHERE conversation_id IS NULL AND superseded_at IS NULL AND revoked_at IS NULL`，保证每个账号至多一条未盖章的账号级行。
- 账号级行没有 `creative_egress_consent_contents` 子行。

### 访问模式与保证

- **门禁**：先 `FOR SHARE` 锁住状态行，再按 ID 读当前同意行（不加锁），然后核对版本。锁的位置在「会话 / 运行之后、内容之前」，沿用原同意锁的位置。多个对话的派发可以同时持有共享锁。
- **同意与撤回**：状态行 `FOR UPDATE`。同意时插入新行，旧行盖章 `superseded_at`，`current_consent_id` 指向新行；撤回时当前行盖章 `revoked_at`，`current_consent_id` 置 null。两者都在一个事务里提交。撤回还会在同一事务里，把本账号所有未失效的 `creative_agent_compactions` 标记为 `consent_revoked`。
- **数据库保证**：主键、部分唯一索引、CHECK 约束（沿用现有 `scope` 约束）。**应用保证**：`current_consent_id` 指向的是同账号、账号级、未盖章的行；内容相同的同意不新增行。
- 运行的 `egress_consent_id` 保存准入时的当前同意 ID，作为证据，之后只读取它的 `policy_version`。
- 访问示例：账号同意（行 A，开启素材库）→ 关闭素材库（行 B；A 盖章 superseded）→ 撤回（B 盖章 revoked，current=null，last_revoked_at 有值）。之后门禁返回 `creative_egress_revoked`。

### 生命周期与演进

- 同意行和状态行随账号保留，不清理。
- 会话级的旧行（`conversation_id` 不为 null）和 `creative_egress_consent_contents` 改为只读历史，不再写入，也不参与门禁和读取；它们的清理沿用会话删除时的既有规则。
- 迁移只增加表、列和索引，不回填。所有账号上线后都处于「没有同意」状态。反向迁移在已有账号级行时拒绝破坏性删除。
- 说明版本升级只改服务端常量，不改数据；旧版本的同意自然失效。

## 画布对象的创建时间

- 用途：记录画布对象（节点、连线、输入、版本）第一次出现的时间，使节点被删除后再经撤销恢复时能还原创建时间。本次只有节点使用它。
- 存储：`creative_graph_identities` 新增列 `created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()`。身份行在对象删除后保留（`is_live = false`），所以它比 `creative_nodes` 行活得久，是对象创建时间的权威来源。
- 派生：`creative_nodes.created_at`（已存在列）改为由应用保证与身份行一致：节点行插入时一律写入身份行的 `created_at`：首次创建时同一次变更新建的对象共用一次 `clock_timestamp()`，节点行与身份行取同一值；撤销恢复时沿用身份行原值。读接口取 `creative_nodes.created_at`。
- 迁移：`0084_creative_graph_identity_created_at`。加列（默认值 `clock_timestamp()` 是易变函数，加列时整表重写一次，同 0060、0072 的做法）后回填：`UPDATE creative_graph_identities i SET created_at = n.created_at FROM creative_nodes n WHERE n.account_id = i.account_id AND n.id = i.id`。从 0040 之前直接升级的库，节点在迁移结束后才由 `seedCreativeGraphIdentities` 补建身份行，补建时写入节点行的 `created_at`。已删除节点的身份行没有可回填的来源，保留迁移时刻；它们若在迁移后被撤销恢复，会排到最前（一次性、仅限上线前已删除且仍在撤销窗口内的节点）。`down` 删除该列。
- 一致性：业务不变量「恢复的节点保持原创建时间」由 `persistObject` 保证；数据库只保证非空与默认值。

## 助手耗时工具任务与完成通知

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

## 姿态资产

### 用途与存储角色
- **业务用途与边界**（scene-pose-system 子项 5，修订 v14）：资产库可以存放 `pose` 资产，即一组骨骼的姿态快照（标准人形骨骼的 `q_b` 旋转与可选骨盆位移，或非人形骨架的节点旋转）及一张白模缩略图，供摄影师在 3D 场景的「姿态架」跨角色、跨场景套用与按比例混合，也供助手检索与参考。姿态资产不存网格、材质或场景灯光，套用到场景后与资产本身解耦（改场景姿态不影响资产，改资产不影响已套用的场景）。
- **存储**：PostgreSQL，沿用创意空间内容与资产表（不新建表）：
  - 迁移 `0086_creative_pose_assets`：`creative_contents.kind` 与 `creative_assets.kind` 的 CHECK 均追加 `'pose'`。
  - 资产库现有的分组、标签、评分、收藏、重命名/改描述、搜索、回收站与彻底删除对 `pose` 一视同仁；按画面筛选（主色、画幅）和角色卡筛选（`character_ip`、`character_work`）不命中姿态资产。
  - 姿态内容属于受限内容类型（`creativecontent.restrictedKinds["pose"] = true`），通用内容写入与资产创建入口一律拒绝；仅允许经 `api: 姿态存入资产库` 和 `api: 姿态存新版本` 通过专用写入口 `creativecontent.WritePoseAndRetain` 写入。
  - 支持多版本演进（同 `data: 角色卡`）：首次存入创建 `creative_contents`（`kind = 'pose'`，`sequence = 1`）与资产行；后续在场景中「用当前姿态替换 / 加入选中骨骼 / 移除选中骨骼 / 重新生成缩略图」时在同一 `content_id` 上追加新修订（`sequence + 1`），资产行改指新修订并递增 `revision`。
- **对象标识**：内容 `ccnt_…`、内容修订 `ccrv_…`、资产 `ccas_…`；缩略图对象存于 `creative_content_objects`（`role = 'thumbnail'`，256 × 256 PNG，引用已校验的 `creative_blobs`）。
- **角色与所有权**：`creative_content_revisions.payload.pose` 是权威主数据，`creative_assets` 是资产库入口，`creative_asset_search` 是派生的全文检索投影（同事务更新）。写入所有权归 `creativescene` / `creativelibrary` 姿态资产命令；读取方为资产库列表/详情、场景编辑器姿态架、资产查看浮窗、内置与外部助手只读工具。

### 结构与身份
- 载荷位于 `creative_content_revisions.payload.pose`（`schema_version = 1`），整份 `payload.pose` 序列化后不超过 64 KiB：

| 路径 | 类型与表示 | 必须存在 | 缺失 / null / 默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `pose.rig_kind` | `"humanoid"` \| `"skeleton"` | 是 | 缺失或非枚举报 400 | 骨架种类：`humanoid` 为标准人形骨骼（跨人形角色复用）；`skeleton` 为非人形骨架（仅同指纹骨架复用） |
| `pose.bones` | `object`（键 → `BonePose`） | 是 | 缺失或空对象报 400 | 收录的骨骼集合，1…512 项。**与场景 `objects[].pose` 不同，姿态资产保留单位四元数 `[0,0,0,1]` 与零位移 `[0,0,0]`**，以显式标明「哪些骨骼属于此姿态（含归位到 T 姿势/原位）」，未出现的键在套用时保持目标角色原状 |
| `pose.bones.<key>.rotation` | `number[4]` 单位四元数 `[x, y, z, w]` | 条件（`skeleton` 必填；`humanoid` 至少与 `position` 二选一） | 省略时不改该骨旋转；不得为 null | 长度与 1 的差 ≤ 1e-3，写入时归一化并取 `w ≥ 0`（`w = 0` 取首个非零分量为正）保留 6 位小数。`humanoid` 键须为 55 根标准人形骨骼名且存标准空间相对 T 姿势旋转 **q_b**；`skeleton` 键须为 `node:<非负无前导零整数>`（0…999999）且存相对节点静止局部旋转 |
| `pose.bones.hips.position` | `number[3]` `[x, y, z]`（米） | 否（仅 `rig_kind = "humanoid"` 且键为 `hips` 允许） | 省略时不改骨盆位移；非 `hips` 或 `skeleton` 传入报 400 | 标准空间骨盆位移，每轴有限且在 ±100 m 以内，写入时保留 5 位小数；`[0,0,0]` 原样保留 |
| `pose.leg_length_m` | `number`（米） | 否（仅 `rig_kind = "humanoid"` 允许） | 省略时跨角色套用骨盆位移缩放因子取 1；`skeleton` 传入报 400 | 来源角色的静止腿长（见 `patterns: 标准人形骨骼`），范围 `0.05…5.0`，写入时保留 5 位小数 |
| `pose.skeleton_fingerprint` | `string` | 条件（`rig_kind = "skeleton"` 必传；`humanoid` 禁止） | 违反条件报 400 | 非人形骨架的结构指纹，匹配 `^s1-[0-9a-f]{16}$`（与 `data: 模型内容` 的 `manifest.skeleton.fingerprint` 一致，SHA-256 前 16 位十六进制）；仅允许套用到同指纹角色 |
| `pose.source` | `object` | 否 | 省略时不展示来源信息 | 展示用来源说明，不构成引用、不阻挡来源场景/模型删除，且**不参与修订判等**：`{document_id?, object_id?, revision?, frame?, model_revision_id?, builtin_model_id?, model_name?}`；字符串字段长度受限（ID ≤ 80 字节、`model_name` ≤ 120 码点、`frame` 0…100000） |

- 对象绑定：`creative_content_objects` 必有且仅有 1 行 `role = 'thumbnail'`（256 × 256 PNG 缩略图，服务端按 `creative_blobs` 已验证的 `mime = 'image/png'` 与 `width = 256, height = 256` 强制校验；存新版本未传新缩略图时复用当前版本的 `blob_id`）。不写 `creative_content_revision_refs`（姿态不持有外部图片修订）。

### 访问模式与保证
- **写与更新**：
  - 外层走公共 `creativeops.Executor`（账号写屏障、权限检查与幂等回执优先重放）；领域内事务锁序：
    - 新建（`api: 姿态存入资产库`）：库根 → 暂存缩略图 → 写内容、修订与缩略图对象绑定 → 建资产与归类 → 更新检索索引 → 消费暂存上传；单事务原子完成。新建不做内容查重（`reused = false`），允许摄影师先建两份相似姿态再分别迭代。
    - 更新（`api: 姿态存新版本`）：库根 → 锁资产行核对 `expected_revision` →（如有新缩略图）锁暂存上传 → 锁内容行追加修订 → 改指资产行并重算索引 → 消费暂存上传。当规范化后的核心字段（`rig_kind`、`skeleton_fingerprint`、`leg_length_m`、`bones`，**不含 `source`**）与当前版本相等且未传 `thumbnail_upload_id` 时，不写新版本，返回 `reused = true`；传入 `thumbnail_upload_id` 时即使姿态内容未变也写入新版本以支持重新生成缩略图。
- **读与筛选**：沿用 `GET /api/v1/creative/assets?kind=pose`（带 `include_facets=true` 返回 `facets.kinds.pose`）、`GET /api/v1/creative/assets/{id}`、`GET /api/v1/creative/content-revisions/{id}` 与 `POST /api/v1/creative/media-access-tickets`（`role = "thumbnail"`、`purpose = "display"`）。个人库检索沿用 `creative_asset_search` 既有字段（标题、描述、标签；不含 `pose.source.model_name` 或内部骨骼键名）；元数据修改（`POST /creative/assets/{id}/metadata`）允许改 `title`、`description`、`is_favorite`。
- **GC**：`creativemedia` 可回收种类清单 `unheldMediaRevision` 加入 `'pose'`，`creativecontent.hasObjects`（读取加载 blob）加入 `kind == "pose"`，且严格与 `WriteMediaAndRetain` 允许发布的媒体类型解耦（通用媒体发布入口拒绝 `pose`）。修订回收以 `creativereference.LiveOwnerCondition` 判定（资产改指后，仅当旧姿态修订无其他存活持有者如消息/读 pin 时才被标为 `deleted`）；被新修订复用的 `thumbnail` blob 只要仍被任何存活修订引用即不被回收；资产彻底删除且全部持有者消失后，已计额度的缩略图 blob 按 `creativemedia` 既定规则先置 `deleting` 并经历 24 小时宽限期（`gcBookedGrace`），宽限到期后由后续 GC 物理删除并释放额度。
- **画布隔离**：姿态资产不能放到 2D 画布（无 `core.pose` 节点类型；前端画布抽屉、批量「放入项目…」与后端 `creativecanvas` 画布命令 `kindMismatch` 均拒绝并提示「姿态只能用到 3D 场景里的带骨骼角色上」）。
- **助手可读**：
  - `search_assets(kind="pose")` 返回 `pose` 摘要：`{rig_kind, bone_count, has_hips_position, has_fingers, skeleton_fingerprint?, bones_preview}`（最多列前 12 根代表骨骼名，避免占满上下文预算）。
  - `read_asset(content_revision_id)` 返回完整 `pose` 载荷与 PNG 缩略图附件（`creativemedia.AgentImage` 增加 `pose` 分支读 `thumbnail`）：站内助手校验 `media_metadata`、模型 `imageCapable` 与 `image_preview` 外发同意（`withoutThumbnail` 在发送前失权时保留姿态正文仅省图）；外部 MCP 助手遵循 OAuth 连接鉴权与账号隔离（`externalReadAccess` 始终附图）。
- **隔离与不变量保证**：账号隔离（ADR-001）与 `kind` CHECK 由数据库及 repository 基座强制；四元数单位长度、规范化符号、键与 `rig_kind` 一致性、`skeleton_fingerprint` 条件约束、专用写入隔离和 256 × 256 PNG 缩略图校验由应用层强制。

### 生命周期与演进
- 迁移 `0086_creative_pose_assets.{up,down}.sql`：在 0082 的类型清单之上放宽 `creative_contents_kind_check`（保留 `scene`）与 `creative_assets_kind_check` 追加 `'pose'`；down 迁移若任一表内已有 `kind = 'pose'` 记录则拒绝回滚（前向修复），空表回滚保留 `material` 与 `character`。
- 首次定义，无存量数据迁移；前后端同一版本上线。

### 表达与样例自查
人形姿态载荷样例：
```json
{
  "pose": {
    "rig_kind": "humanoid",
    "leg_length_m": 0.89241,
    "bones": {
      "hips": {"rotation": [0, 0.087156, 0, 0.996195], "position": [0, -0.02, 0]},
      "spine": {"rotation": [0.034899, 0, 0, 0.999391]},
      "leftUpperArm": {"rotation": [0, 0, -0.573576, 0.819152]},
      "leftLowerArm": {"rotation": [0, 0.34202, 0, 0.939693]}
    },
    "source": {"document_id": "cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10", "object_id": "sobj_V1StGXR8_Z5jdHi6B-myT", "frame": 12, "builtin_model_id": "body_female@1", "model_name": "女素体"}
  }
}
```
非人形姿态载荷样例：
```json
{
  "pose": {
    "rig_kind": "skeleton",
    "skeleton_fingerprint": "s1-4f3c2b1a09876543",
    "bones": {
      "node:3": {"rotation": [0, 0, 0.382683, 0.92388]},
      "node:4": {"rotation": [0, 0, 0, 1]}
    },
    "source": {"model_name": "RobotExpressive"}
  }
}
```
关键访问语义：`GET /api/v1/creative/assets?kind=pose&group_id=<gid>&q=回眸&include_facets=true` 返回当前账号未进回收站的匹配姿态资产及 `facets.kinds.pose`；`POST /api/v1/creative/media-access-tickets`（`role: "thumbnail", purpose: "display"`）签发缩略图短期访问票据；`POST /api/v1/creative/assets/{id}/pose-revisions` 携带 `expected_revision` 原子追加新修订并刷新索引。

## 内置姿态库

### 用途与存储角色
- **业务用途与边界**（scene-pose-system 子项 5，修订 v14）：平台内置的标准人形姿态目录，所有账号只读可用，用于开箱即用的基础动作套用与跨角色换算验证，也作为助手摆姿态（子项 6）的免授权内置参考。owner 后续可随时在姿态模式中制作并追加/发版新条目。
- **存储**（不建数据库表、不进对象存储、无单独下载接口）：
  - **清单**：`backend/internal/creativescene/poses.json`，经 Go `//go:embed poses.json` 嵌入服务端二进制；`make generate` 原样复制到 `frontend/src/creative-scene/builtinPoses.gen.json`，`make generate-check` 比对零漂移，前端不得手写副本。单条姿态 JSON 仅约 1–3 KiB，随清单发布无对象存储同步依赖与 503 风险。
  - **缩略图**：离线白模渲染的 256 × 256 WebP，提交在 `backend/internal/creativescene/builtin_thumbnails/poses/<id 中 @ 换成 _>.webp`，后端嵌入二进制供助手 `read_asset(builtin_id)` 读取，`make generate` 随内置缩略图目录一并复制到 `frontend/src/creative-canvas/assets/builtin/poses/` 打包。
- **角色与所有权**：`poses.json` 是权威主数据，随代码库版本发布；不属于任何账号，ADR-001 账号隔离不适用，仅受登录态与创意空间读权限约束。

### 结构与身份
清单顶层为 `{"categories": [{id, label}], "poses": [...]}`。单条 `poses[]` 结构：

| 字段 | 类型与表示 | 必须存在 | 缺失 / null / 默认行为 | 业务含义与约束 |
|---|---|---|---|---|
| `id` | `string` | 是 | 缺失报错 | `^[a-z0-9_]+@[1-9][0-9]*$`，内置姿态独立命名空间（不与内置材质/内置模型重名）；已发布条目内容不变，改动发新版本 |
| `label` | `string` | 是 | 缺失报错 | 中文界面名称（1…80 码点），如「自然站姿」「回眸」 |
| `category` | `"stand"` \| `"sit"` \| `"action"` \| `"hand"` \| `"portrait"` | 是 | 缺失或不在清单 `categories` 报错 | 品类 ID，用于姿态架与资产库「内置」分组筛选 |
| `tags` | `string[]` | 否 | 缺省 `[]` | 搜索关键词（中文/英文，≤ 16 项，每项 ≤ 32 码点） |
| `rig_kind` | `"humanoid"` | 是 | 非 `"humanoid"` 报错 | 内置姿态只收录标准人形姿态，确保全平台所有人形角色通用 |
| `leg_length_m` | `number` | 否 | 缺省无缩放（1.0） | 基准腿长（米，`0.05…5.0`，默认对应内置素体），供 `hips.position` 跨体型缩放 |
| `bones` | `object` | 是 | 空对象报错 | 与 `data: 姿态资产` 的 `humanoid` `bones` 完全同构并复用同一校验规则（标准骨骼名、单位四元数 `q_b`、可选 `hips.position`、保留单位值） |
| `source` | `{author, license, note?}` | 是 | 缺失报错 | 制作者与许可记录（如 `{"author": "Platform", "license": "CC0"}`），仅作展示与致谢 |

### 访问模式与保证
- **启动校验（`mustLoadBuiltinPoses`）**：服务启动与单元测试时严格校验清单（允许 `poses` 为空数组，非空时每条均须通过）：`id` 唯一、品类合法、`bones` 经统一姿态校验通过、缩略图与条目一一对应（不得缺图，也不得有多余孤立缩略图）。不合法时启动即 panic。
- **展现**：
  - 资产库页面 `kind = pose` 与场景编辑器底部「姿态架」提供「我的 / 内置」来源切换，互不混排（与 `data: 内置模型库`、`data: 内置贴图库` 一致）。
  - 「内置」项直接读前端 `builtinPoses.gen.json` 副本，本地按名称、品类、标签即时过滤，不分页；只读，不能评分、打标签、分组、收藏、替换更新或进回收站。
- **助手**：
  - `search_assets(source="builtin", kind="pose")`（以及省略 `kind` 时紧随材质与模型之后）按 `query` 匹配 `label`、`category`、品类中文名与 `tags`，一次返回全部匹配项（`has_more = false`），每项含 `builtin_id`、`kind: "pose"`、`label`、`category`、`tags`、`bone_count`、`has_hips_position`、`has_fingers`。
  - `read_asset(builtin_id)` 支持内置姿态 ID，返回完整姿态条目与 WebP 缩略图附件（前缀 `builtin-pose:`，不进媒体库也不计入资产库读取记录）；无需资产库授权（consent）。外部 MCP 同名只读工具随之支持。
- **与账号内容无关**：不进数据库表、不进引用表、不进 GC、不计账号配额。

### 生命周期与演进
- 新增条目：在姿态模式摆好动作并导出 JSON 追加至 `poses.json`，运行离线白模缩略图脚本 `frontend/scripts/render-pose-thumbnails.mjs` 生成对应 `.webp`，跑单测与 `make generate` 一并提交。
- 不修改或删除已发布条目 ID；调整动作发布 `@2` 新版本。
- 首次定义，无迁移；旧后端不认识 `poses.json` 不影响旧数据读取。

### 表达与样例自查
```json
{
  "id": "natural_stand@1",
  "label": "自然站姿",
  "category": "stand",
  "tags": ["站姿", "基础", "全身"],
  "rig_kind": "humanoid",
  "leg_length_m": 0.89241,
  "bones": {
    "leftUpperArm": {"rotation": [0, 0, -0.642788, 0.766044]},
    "rightUpperArm": {"rotation": [0, 0, 0.642788, 0.766044]}
  },
  "source": {"author": "Platform", "license": "CC0", "note": "基于内置女素体基准制作"}
}
```

## 场景任意父子层级与合并模型

### 用途与存储角色
- **用途**：在既有 `data: 场景文档` 与 `data: 模型内容` 之上，定义两项兼容扩展：① 场景对象树放开任意对象作为父级，统一级联有效可见性与子树删除语义；② 新增场景内多几何合并产出的静态模型形态 `generator.language = "merged"`。
- **存储**：PostgreSQL，不新增表、不执行数据库迁移，复用 `creative_documents`（`type_key = 'scene'`）与 `creative_contents`（`kind = 'model'`）既有快照与修订存储。
- **角色与所有权**：沿用 `data: 场景文档` 与 `data: 模型内容`，仅由 `creativescene` 写入；渲染指纹与阴影状态由 `creativescene` 按快照实时派生。

### 结构与身份

1. **场景对象层级与有效可见性（扩展 `data: 场景文档`）**

| 路径 / 规则 | 类型与表示 | 必须存在 | 缺省 / 约束 |
|---|---|---|---|
| `objects[].parent_id` | string（`sobj_…`）\| `null` | 是 | `null` 表示根；非空时可指向同一快照中**任意 `kind`**（`primitive`、`model_instance`、`light`、`camera`、`volume`、`group`）的另一对象；严禁成环 |
| 有效可见性 `shown(o)` | 派生布尔值 | — | `o.visible && (o.parent_id == null \|\| shown(parent(o)))`。渲染、视口拾取、框选/全选/反选、表面吸附、自动取景、阴影预算、软阴影判定（`softShadowsIn`）、摆姿/面编辑、离屏导出与渲染指纹统一以此为准；通过摄像机视角观看或导出不受摄像机自身或祖先 `visible` 阻断 |
| 删除传播（`remove_objects`） | 操作语义 | — | 无论被删对象为哪种 `kind`，删除父节点一律连同其全部后代一并删除 |
| 渲染指纹祖先保留 | 派生规则 | — | 当某非几何对象（如 `camera != cameraID`，或非 `lit` 通道下的 `light`/`volume`）是**当前通道保留在 `p.Objects` 中的任一对象**（`cameraID`、全部 `primitive`/`model_instance`/`group`——含景深对焦引用的空组或隐藏物件，以及 `lit` 下的 `light`/`volume`）的祖先时，须保留其 `{id, kind, parent_id, transform, visible}` 参与哈希，剥离其本通道不绘制的内容字段；无此类后代时照旧跳过。参与哈希的**非当前摄像机**对象（`!(kind == "camera" && id == cameraID)`）若自身 `visible == true` 但 `shown(o) == false`，哈希副本写入 `visible = false` |

2. **合并模型形态（扩展 `data: 模型内容`）**

| 路径 | 类型与表示 | 必须存在 | 缺失 / null / 默认行为 | 约束与含义 |
|---|---|---|---|---|
| `model.generator.language` | `"three-module"` \| `"imported"` \| `"merged"` | 是 | 缺失或非枚举报 400 | 新增 `"merged"` 表示场景内由多物件合烘的静态 GLB，仅由 `commit_model` 写入；此时 `generator` 仅含 `language` 与 `mount`，禁止携带 `code`、`code_sha256`、`params_schema`、`params`、`contract_version`、`lib_version` |
| `model.generator.mount` | `"floor"` \| `"wall"` \| `"ceiling"` \| `"free"` | 是 | 缺失或非枚举报 400 | 合并模型默认 `"floor"`，与导入/代码模型一致 |
| `model.merge` | `object` | 否（仅 `language = "merged"` 允许） | 省略时不展示合并来源件数；非 `merged` 携带报 400 | 合并来源展示信息，不构成外键引用，不随原物件删除失效 |
| `model.merge.source_count` | integer `2…2000` | `model.merge` 存在时必填 | 缺失或越界报 400 | 本次合并参与的源几何物件数，仅用于属性栏与助手展示 |

- **合并模型的通用行为**：
  - 静态无代码、无参数、无骨骼（`commit_model` 拒绝带 `skeleton` 的 GLB）；
  - 支持材质槽分配、面级材质分配（`derive_model` 照抄 `generator` 与 `merge`，替换 `faces`）以及经既有 `api: 模型存入资产库` 存为普通 `model` 资产（库副本照抄 `generator` 与 `merge`，追加 `materials` 与 `source_revision_id`）；
  - 助手 `write_model` 以合并模型为基础替换或作为 `base_content_revision_id` 发起烘焙任务时一律拒绝（提示「合并的模型没有代码，只能换材质、做面分配或重新生成」）；`read_scene(include_code)` 不返回代码；`Generator` 序列化与 `ModelFacts` 按 `Static()`（`imported` 或 `merged`）统一省略代码/参数字段，`search_assets` / `read_asset` 对其附 `merged: true`（存在 `merge` 时附 `source_count`）。

### 访问模式与保证
- **校验分工**：
  - 数据库保证：`account_id` 账号隔离、文档修订主键与 `creative_contents.kind` 约束不变。
  - 应用层保证：`validateTree` 保证任意 `parent_id` 存在且整棵对象树无环；`restore_units` 放开任意存活祖先（`added` 与 `kept` 集合不交，保持无环）；前端 `rebaseReparent`/`refitReparent` 补充并发成环校验；`commit_model` 校验 `language = "merged"` 字段互斥与 GLB 静态子集一致。
- **渲染指纹兼容性**：不含非 `group` 父节点且不含「隐藏父节点下藏可见子物件」的存量场景，指纹输出与变更前字节级一致，零误报过时。

### 生命周期与演进
- 无数据库迁移；场景 `schema_version` 仍为 1。
- OpenAPI 更新：保持 `CreativeModelGeneratorInput` 作为代码模型专属输入对象不变；在 `CreativeModelGenerator`、`CreativeModelPayload.generator` 与 `CreativeSceneCommitModel.generator` 的 `oneOf` 新增 `CreativeModelMergedGenerator`（`{language: "merged", mount}`）分支；`CreativeModelPayload`、`CreativeModelPreviewPayload`、`CreativeSceneCommitModel` 与 `CreativeSceneModel` 新增可选 `merge: {source_count}`。前后端同版本上线，已含非 `group` 父级或 `merged` 模型的文档仅适用前向修复。

### 表达与样例自查
合并模型完整形态载荷样例（`creative_content_revisions.payload.model`）：
```json
{
  "format": "glb",
  "generator": {"language": "merged", "mount": "floor"},
  "merge": {"source_count": 4},
  "name_hint": "木质餐椅",
  "manifest": {
    "bounds": {"min": [-0.24, 0, -0.26], "max": [0.24, 0.88, 0.26]},
    "triangles": 1840,
    "slots": [{"id": "wood", "hint": "wood"}, {"id": "cushion", "hint": "fabric"}],
    "parts": [],
    "anchors": [],
    "uv": true
  }
}
```
关键访问语义：场景读取响应与 `GET /creative/assets/{id}` 均原样返回 `generator: {language: "merged", mount}` 与 `merge`；场景内按 `shownIn(objects)` 统一计算有效可见性。

## 图像文档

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

## 像素分块

采用 A2 专表不可变分块清单。以账号、直通像素哈希、像素格式及实际宽高识别分块；RGBA8 或单通道蒙版，边长默认 512，边缘瓦片按实长，采用无损直通 `deflate` 编码（严禁经 Canvas2D 预乘 alpha）。清单为行优先不可变映射并保留逻辑边界。每版的账号/文档/修订/面到清单的边，与文档提交同事务建立。暂存过期前可重试；回收站保留全历史，purge 删除该文档的边。GC 从存活边、暂存与读 pin 复查实际持有，删除对象确认后仅释放一次配额。共享哈希的历史与文档不得重复入账，且严格遵守 ADR-001 账号隔离。

## HDRI 环境配置与内置库

### 用途与存储角色
- **用途**：完整启用 `data: 场景文档` 中预留的 `scene.environment.sky.kind = "hdri"`，同时定义平台内置 HDRI 目录、对象存储布局及账号自有 HDRI 内容修订与资产结构。
- **存储**：
  - **场景配置**：位于 PostgreSQL `creative_content_revisions.payload`（`kind = 'scene'`）的 `environment` 单元内，不新建场景主表；
  - **平台内置 HDRI**：清单置于 `backend/internal/creativescene/hdris.json`（Go `embed`，`make generate` 同步前端 `hdris.gen.json`）；原件按内容寻址存放在 `immutablefs.ObjectStore` 独立前缀 `scene-hdris/<sha256>.hdr|exr`（驱动开关同 `scene-textures/`，本地目录 `SCENE_HDRI_LOCAL_ROOT`，缺省为 `AVATAR_LOCAL_ROOT` 同级 `scene-hdris`）；色调映射后的 512×256 WebP 缩略图提交于 `backend/internal/creativescene/builtin_hdri_thumbnails/` 并随代码嵌入与打包；
  - **账号自有 HDRI（PostgreSQL 增量迁移）**：同步扩展四处 CHECK 约束新增 `'hdri'`：① `creative_contents.kind`；② `creative_uploads.declared_kind`；③ `creative_upload_candidates.declared_kind`；④ `creative_assets.kind`（同步扩展 `creativelibrary/list.go` 的 `assetKinds`）。原件（`role = 'original'`）与 worker 生成的 512×256 色调映射 PNG/WebP 预览图（复用既有 `worker.go` 管线的 `role = 'display'`）存入对象存储；`creativecanvas/graph_commands.go` 通用画布放置/填充入口明确拒绝 `kind = 'hdri'`。
- **角色**：场景 `sky` 字段、内置清单及账号 `hdri` 修订均为权威主数据；前端 PMREM 立方体贴图为纯 GPU 运行态派生数据。
- **所有权**：场景 `sky` 由 `creativescene` 经 `set_environment` 写入；账号 `hdri` 修订由 `creative-worker` 校验后经 `WriteMediaAndRetain` 写入，入库由 `creativelibrary` 写入；内置清单随代码发布并由 `creativectl hdris import` 导入对象存储。

### 结构与身份
#### 1. `scene.environment.sky`（当 `kind = "hdri"` 时）
以下字段仅在 `kind = "hdri"` 时允许，与 `procedural` / `physical` / `color` 专属字段互斥（混写返回 400 并指出字段）。`hdri` 与 `content_revision_id` **二选一必填**（同时缺省或同时提供返回 400）。除来源字段外，其余可选字段在取默认值时**持久化快照与 `Fingerprint` 阶段一律清零省略**（参照 `fingerprint.go` 对 `Camera` 的做法），仅在 `view.go` 场景读取响应层补齐默认值，确保最小 `{"kind":"hdri","hdri":"studio@1"}` 既有锚定指纹测试字节级兼容。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 约束与业务含义 |
|---|---|---|---|---|
| `sky.kind` | `"hdri"` | 是 | — | HDRI 环境模式 |
| `sky.hdri` | string（`^[a-z0-9_]+@[1-9][0-9]*$`） | 与 `content_revision_id` 二选一 | 省略 | 平台内置 HDRI 条目 ID：`model.go` 结构层校验版本化 ID 格式，`set_environment` 命令与助手层校验存在于 `hdris.json`（保留 `fingerprint_internal_test.go` 夹具零破坏） |
| `sky.content_revision_id` | string（`ccrv_<uuid>`） | 与 `hdri` 二选一 | 省略 | 本账号 `kind = 'hdri'`、`ready` 且可展示的内容修订 ID，自动登记入 `creative_document_content_refs` |
| `sky.rotation_deg` | number | 否 | `0` | 绕文档空间 Y 轴旋转角度（度），`0…360`（360 规范化为 0），同步作用于背景、`scene.environment` 与 `render/trace` |
| `sky.intensity` | number | 否 | `1` | 环境光照与反射强度倍率，`0…20` |
| `sky.background_visible` | boolean | 否 | `true` | 为 `true` 时背景显示 HDRI 全景；为 `false` 时背景显示 `background_color` 且保留完整 IBL 光照反射 |
| `sky.background_blur` | number | 否 | `0` | 背景模糊度，`0…1`；`0` 时 4K/8K 导出直接采样等距圆柱原图，按同机位原图重投影验证无额外模糊，细节受源图与视场角限制，`> 0` 时按模糊度采样 PMREM 对应 mip 级别 |
| `sky.background_color` | string（`#rrggbb`） | 否 | `"#1a1a1a"` | 当 `background_visible = false` 时显示的纯色背景（透明背景导出开启时仍输出 `alpha = 0`） |

#### 2. 内置 HDRI 目录条目（`hdris.json` 中 `hdris[]` 单项）

| 字段 | 类型与表示 | 必须存在 | 约束 |
|---|---|---|---|
| `id` | string | 是 | `^[a-z0-9_]+@[1-9][0-9]*$`，与内置材质/模型/姿态/贴花共享全局唯一 `builtin_id` 命名空间 |
| `label` | string | 是 | 中文名称，≤ 60 字符 |
| `category` | `"studio"` \| `"indoor"` \| `"outdoor"` \| `"night"` \| `"industrial"` | 是 | 面板与助手检索分组 |
| `file` | `{name, url?, bytes, width, height, format}` | 是 | `name` 为 `<sha256>.hdr` 或 `<sha256>.exr`，`bytes ≤ 67108864`（64 MiB，初值见 `design.md` U6），`width ≤ 8192`、`height ≤ 4096`、`format` 为 `"hdr"` 或 `"exr"` |
| `ev_offset` | number | 是 | 平台预标定亮度偏移（档，`-10…10`），确保 `intensity = 1` 且 `exposure_ev = 0` 时 18% 中灰球曝光自然 |
| `input_space` | string | 是 | 入库时明确源色彩空间，首批支持范围按下文 |
| `tags` | `string[]` | 否 | 检索标签（如 `["softbox","hard-surface","metal"]`），≤ 16 项 |
| `source` | `{site, asset, author, license}` | 是 | `license` 固定 `"CC0"`，仅记录致谢 |

#### 3. 账号 `hdri` 内容修订载荷（`creative_content_revisions.payload`，`kind = 'hdri'`，`schema_version = 1`）

| 路径 | 类型与表示 | 必须存在 | 约束与说明 |
|---|---|---|---|
| `hdri.format` | `"hdr"` \| `"exr"` | 是 | `creative-worker` 从文件头实测判定 |
| `hdri.width` / `hdri.height` | integer | 是 | 原图像素尺寸，`width ≤ 8192`、`height ≤ 4096`，宽高比建议 2:1（允许 `1.5…2.5`，超出拒绝） |
| `hdri.byte_size` | integer | 是 | 原始文件字节数，`≤ 67108864`（64 MiB） |
| `hdri.max_luminance` | number | 是 | 钳制前测得最大有限像素亮度（用于诊断提示） |
| `hdri.clamped` | boolean | 是 | 是否含超过 `60000` 或低于零的有限分量，非有限输入拒绝（渲染前将安全钳制至 `[0, 60000]`） |
| `hdri.input_space` | string | 是 | 解析后的源空间。首批至少支持 `linear_srgb`，额外空间需先定义并验证到工作空间的转换 |
| `hdri.space_source` | `"metadata"` \| `"declared"` \| `"assumed"` | 是 | 依次标明采用文件标记、摄影师指定或无标记时采用默认解释 |
| `hdri.sha256` | string（64位小写hex） | 是 | 完整原件 SHA-256 |

### 访问模式与保证
- **保证方区分**：
  - **数据库保证**：四张表的 `'hdri'` CHECK 约束、`account_id` 隔离、`creative_document_content_refs` 引用原子性及资产行主键唯一；
  - **应用与 worker 保证**：`creativemedia/verify.go` 新增 Radiance RGBE（`#?RADIANCE`/`#?RGBE`）与 OpenEXR（`0x762f3101`）自定义魔数嗅探；`creative-worker` 校验压缩子集（U6 锁定）、尺寸/字节上限、非 NaN/Inf 有限性并生成 512×256 色调映射 `role = 'display'` 预览图；`creativescene` 保证 `hdri` 与 `content_revision_id` 互斥、内置 ID 存在且全局唯一、全量引用收集（含 `type.go` 恢复校验与 `agent.go` 助手可读检查）及 `lit` 渲染指纹省略默认值后完整哈希 `environment.sky`。
- **引用与 GC**：账号 `hdri` 修订登记入 `creative_document_content_refs`；`'hdri'` 加入 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单；内置 HDRI 不进账号表、不计账号配额、不占用单场景 64 张图片配额。
- **阴影与曝光语义**：`sky.kind = "hdri"` 不自动创建平行太阳光（8 张阴影贴图全部留给场景灯光）；曝光沿用 `render.exposure_ev` 与 AgX 色彩管理（`tone_mapping_look` / `local_exposure` 照常生效）。
- **色彩解释**。内置清单必须标注，账号上传允许显式声明。未声明时优先读可识别的文件标记，无标记按 `linear_srgb` 并在预览与助手回执提示。显式与标记冲突时提示并记录显式选择。无法支持的标记或声明明确拒绝并提示转换后上传，禁止静默猜测。保留原件，先把颜色转为线性 sRGB 工作空间，再作有限值检查和安全钳制。背景、PMREM、追踪和缩略图使用同一解释，内置 `ev_offset` 用于标定，`sky.intensity` 只调 IBL。色彩解释随内容修订固定，修改解释创建新修订。预览的显示变换不回写照明数据。
- **检查灯光**。临时模式不写 `environment`、`render` 或相机，不改变指纹。支持退出还原，正式导出只读已保存场景。

### 生命周期与演进
- L1 上线顺序：先执行 SQL 迁移 + 升级 `creative-worker` 与 GC 白名单 + 跑 `creativectl hdris import`，再升级后端 API 与前端；已有 `'hdri'` 行时拒绝回滚迁移，前向修复。
- 样例（内置棚拍 HDRI 场景环境片段）：
```json
{
  "sky": {
    "kind": "hdri",
    "hdri": "studio_softbox_3point@1",
    "rotation_deg": 45,
    "intensity": 1.2,
    "background_visible": false,
    "background_blur": 0,
    "background_color": "#181a1f"
  },
  "ambient": {"color": "#ffffff", "intensity": 0},
  "fog": null
}
```

## 工业硬表面内置材质扩展

### 用途与存储角色
- **用途**：扩展 `data: 内置贴图库`（`backend/internal/creativescene/materials.json`）的品类枚举与内置工业硬表面 2K CC0 PBR 材质集合，解决金属、烤漆、塑料、橡胶、碳纤维等硬表面素材极度匮乏问题。
- **存储与所有权**：完全沿用 `data: 内置贴图库` 的 `materials.json`（Go `embed` + `make generate` 同步前端）、`scene-textures/<sha256>.jpg|png` 对象存储前缀、`builtin_thumbnails/` 256×256 WebP 缩略图及 `creativectl textures import/check` 流水线，不新增表、不执行数据库迁移。

### 结构与身份
- **新增品类枚举**（在 `materials.json` 既有 11 类基础上追加 4 类）：
  - `"paint"`（汽车烤漆、工业哑光漆、军用涂层、锤纹漆）
  - `"plastic"`（磨砂工程 ABS、尼龙玻纤、高光外壳塑料）
  - `"rubber"`（防滑硫化橡胶、轮胎纹、密封胶条）
  - `"composite"`（斜纹碳纤维、凯夫拉复合材料）
- **首批工业硬表面扩展目录**：总计新增 **≥ 20 套** `kind = "textured"` CC0 2K 材质（涵盖 `metal` 扩充拉丝铝、拉丝不锈钢、阳极氧化黑/银、喷砂枪铁、铸铁、镀锌钢、防滑花纹钢板、铜/黄铜，以及上述 4 个新品类），全部严格遵守 `data: 内置贴图库` 的字段、SHA-256 校验、缩略图提交与全局唯一 `builtin_id` 约束。
- **可选 `tags` 字段**：`materials.json` 的 `textured` 条目新增可选 `tags: string[]`（≤ 12 项，每项 ≤ 24 字符），用于 `search_assets(source="builtin", kind="material")` 精准匹配中英文工业材质关键词（如 `"hard-surface"`, `"brushed"`, `"anodized"`）。
- **新品基准**。首批先验证拉丝铝、喷漆钢、黑色工程塑料和橡胶四套。沿用 `size_m`、映射旋转、清漆和各向异性参数，提供实际尺度、加工方向与适用映射说明。按样片 01、02 验收后再验总数。

### 访问模式与保证
- **保证方区分**：全部由应用层目录启动校验与单元测试保证（新增品类白名单、文件存在性、缩略图齐备、跨目录 `builtin_id` 全局唯一、`make generate-check` 零漂移）；无数据库保证变更。
- **兼容性**：已发布的既有 24 套条目 ID、贴图与默认值严格不变；仅追加新条目与新品类，存量场景指纹零漂移。

### 生命周期与演进
- L1 上线前跑 `creativectl textures import` 导入新增工业贴图至对象存储，并提交全部新增 256×256 缩略图；回滚须连同目录一起回滚，前向修复。
- 样例（新增工业烤漆条目）：
```json
{
  "id": "matte_military_paint@1",
  "kind": "textured",
  "label": "军用哑光喷漆",
  "category": "paint",
  "tags": ["hard-surface", "military", "matte", "olive"],
  "size_m": 0.5,
  "maps": {
    "base_color": {"file": "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90.jpg"},
    "normal": {"file": "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1.png"},
    "roughness": {"file": "c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2.jpg", "channel": "g"},
    "metalness": {"file": "c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2.jpg", "channel": "b"},
    "ao": {"file": "c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2.jpg", "channel": "r"}
  },
  "defaults": {"color": "#ffffff", "roughness": 1, "metalness": 1},
  "files": [
    {"name": "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90.jpg", "url": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/...", "bytes": 2418912}
  ],
  "source": {"site": "polyhaven", "asset": "matte_military_paint", "author": "Poly Haven", "license": "CC0"}
}
```

## 图像文档客户端任务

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

## 图像合成扩展与工程素材

### D1 · 所有权、格式与读取

[首批实测](../features/2026-11-01-cg-composite/verification/m0-0-batch1.md)后确认[D1 三项产品决定](../../docs/product/vfx-art-suite/decisions.md#d1-工程素材三项决定)。独立目录与固定版本、整批收录和一次撤销、正式面板及画布助手工具必须同时覆盖。见[实施方案](../features/2026-11-01-cg-composite/discovery/research/m0-0-d1.md#已确认的三项取舍)和[复验单](../features/2026-11-01-cg-composite/verification/m0-0-d1.md)。已交付的目录结构见[迁移 0105](../../backend/internal/platform/store/migrations/0105_creative_image_materials.up.sql)。容量限制和读端兼容见[交接说明](../features/2026-11-01-cg-composite/features/2026-12-22-cg-composite-d1/verification/integration.md#容量与恢复)。另见[十项评审结论与四项收敛](../features/2026-11-01-cg-composite/discovery/research/m0-0-d1.md#双路评审处理表)及[平台职责 ADR-011](../../.codestable/requirements/adrs/011-creative-artist-agent-responsibilities.md)。

由图像文档领域独占写入。一个账号下按文档和修订读取原生状态。沿用 [图像文档](data.md#图像文档) 的画幅、图层、层序、像素和外蒙版。在现有 `CreativeImageState` 增加可选的 `composition`，保留原生 `schema_version=1`，扩展内另有 `version=1`。不兼容的旧写端必须升级，禁止丢弃未知字段。无扩展不写默认值或迁移原图。

| 单元和数据 | 结构、约束与读写 |
|---|---|
| `cg:materials` | 素材目录本身就是集合单元。首版仅一个修订号，值为条目 ID 到条目的映射。未启用扩展的旧图没有此单元。首次收录时建立，之后即使清空也保留，不占用 `layers` 集合，不给每个条目另建单元 |
| 素材条目 | 文档 ID 加条目 UUID 定位一个使用位置。`name`、`description`、`content_revision_id` 表示本工程名称、描述和当前图片修订。可附 `source` 和只读的 `derived_from`。名称与字节相同仍可分别使用，不产生联动 |
| 来源和取用 | 单视图引用实际图片，来自卡片时任务另记卡版本与视图，整卡按既有规则展开。临时项只由任务持有。候选加入目录前先转成可长期读取的图片。物件常用参考由本镜持有独立的版本引用。移除目录项不级联删图，不改常用参考或历史 |
| 资源身份与定位 | 逻辑资源 ID 加不可变版本，内容摘要、类型、尺寸、母版或代理用途随版本固定。云端内容修订、A2 清单、本机受控句柄分型解析。可有多个位置，换源核对摘要、用途和规格。不得把文件路径、临时 URL、本轮别名或代理当母版身份。首期用两个受控位置模拟换机，未承诺桌面同步 |
| 完整与局部读 | 完整视图 `image.composition` 含版本和素材映射 `materials`。局部 `view.image_units["cg:materials"]` 直接返回同一修订的映射。后续单元同理。不能表示的增量触发全读，不靠客户端猜缺项。面板可直接检索本文档映射。助手另按结果预算分段投影，无需独立分页或搜索服务 |

### 读取视图和持久化载荷

| 读法 | 固定该次读取的文档与修订 | 缺省及失败 |
|---|---|---|
| `GET /api/v1/creative/documents/{id}?image_render=composite-v1` | 老图省略 `image.composition`。启用后必含 `version: 1` 和非空值对象 `materials`，键为条目 UUID。`unit_revs["cg:materials"]` 为十进制正整数字符串 | 允许 `{}` 表示空目录。未知版本需升级。目录根丢失、内容不符或与单元表矛盾均为完整性故障，不回空目录覆盖 |
| `GET /api/v1/creative/documents/{id}/revisions/{revision}?image_render=composite-v1` | 读取 `view.image.composition` 和该版 `unit_revs`。增加 `units=cg:materials` 后仅回 `view.image_units` 内对应值，沿用一次至多 200 个单元 | 无目录旧版局部响应省略该键，且该版单元表无此键。请求范围外的键不表示已删。目录首现、消失、`*`、`reset_required` 或合入证据不足时全读 |
| 列表、摘要与助手查找 | 列表不返回目录正文。面板可按可见范围浏览缩略图，助手按委托和已有许可查看必要候选。展示受限时仅见获准的条目说明和占位 | 临时地址、权限状态和屏幕序号不写入目录。不能因可浏览就把候选自动发给模型或选为生成参考 |

同一修订的完整与局部读取中，去掉外层信封后应得到如下同一份 `materials` 值。名称相同不影响定位，映射顺序不代表模型输入顺序。

```json
{
  "7aa75fd7-7a3a-4142-9fe2-2f4aabd5966d": {
    "name": "蛇杖 · 侧视",
    "description": "左手握持，按此图保留铜环数量",
    "content_revision_id": "ccrv_5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
    "source": {
      "kind": "asset_image",
      "asset_id": "ccas_7a8b9c0d-1e2f-4a3b-8c4d-6e7f8091a2b3",
      "source_revision_id": "ccrv_5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d"
    }
  },
  "98e32d33-61aa-4239-b7fc-35d26395be9c": {
    "name": "蛇杖 · 细节",
    "description": "保留剑形纹样",
    "content_revision_id": "ccrv_fb5e2674-df36-4d0c-a4bc-e9085824be47",
    "source": {
      "kind": "asset_image",
      "asset_id": "ccas_7a8b9c0d-1e2f-4a3b-8c4d-6e7f8091a2b4",
      "source_revision_id": "ccrv_fb5e2674-df36-4d0c-a4bc-e9085824be47"
    }
  }
}
```

**目录独立计量。** 保持上述读视图。持久化只需指向本文档内不可变的目录版本，`composition = {version: 1, materials_root_id: …}`。服务端分配有界短 ID。仅画笔或标题变化时沿用原目录 ID，目录正文改变才新建。空目录与无目录不同。客户端不能指定存储根或覆盖整包。是否采用内容寻址由容量与重复写入实测决定，不把摘要算法、具体编码长度或跨版本去重写成接口约束。

| 持久化对象 | 约束与唯一职责 |
|---|---|
| `creative_image_material_sets` | 按 `(account_id, document_id, root_id)` 唯一，保存不可变目录正文、格式和实际字节数。目录不含图片字节。空目录也有有效身份。同内容不推断同一使用位置 |
| `creative_image_document_materials` | 按 `(account_id, document_id, revision)` 唯一。显式键指向同账号文档修订和该文档的目录根，反向索引覆盖账号、文档、根。无目录无行。由文档事务校验对应关系，删除修订时显式释放持有，最后一条持有消失且复核通过才可删根 |
| `creative_document_content_refs` | 每一版的图片持有仍由通用文档登记。目录元数据中的来源卡号不自动持有整卡。图片仍受所有其他持有者和既有保留期保护。只需追溯的来源失效时不改写实际图片版本 |

**容量核算。** 文档和内容层只单列已验证的有界引用实际开销，原生快照和内部载荷各自仍须满足 512 KiB。不能对全体文档统一放宽。核对历史读回、转义、整版恢复和加素材前后同一笔的可保存边界。目录正文独立计量，不占像素槽。用[压力对照](../features/2026-11-01-cg-composite/discovery/research/m0-0-d1.md#容量与历史成本)确定正文条数、描述长度及字节上限。

### 目录的首次写入与恢复

| 操作 | 在文档锁内核对 | 成功后 |
|---|---|---|
| 首次收录 | 类型显式把 `cg:materials` 加入 `Touched`，核对预期不存在和发起时的文档修订。仅随请求多传一项 `expected` 不够 | 目录进入 `changed_units`。无扩展时同建扩展，读取端首次见此单元须重取完整视图以获取格式版本 |
| 目录已有或为空 | 按目录单元修订检查，改条目、删除及撤回只操作目标条目，保留其余条目。有后续同条目争用时先重读 | 删除末项或撤回后没有剩余条目时写成 `{}`，目录修订推进。仅恢复已有目录的整份内容时才用同样含目录的历史单元 |
| 恢复无目录旧版 | 单元恢复不得增删目录本身。跨存在性边界的局部撤回用保留当前其他项的补偿命令，恢复旧条目核实历史引用。完整回退走公共 `restore` 和 `expected_revision` | 完整回退允许重新没有扩展，文档修订继续递增并全读。先前尚未提交的首次写即使再遇“无目录”也因基线变化而冲突。同键已完成操作只回放原回执 |

[公共命令](api.md#提交文档命令)按涉及单元校验，[原生差分](../../backend/internal/creativeimagedoc/ops.go#L654)对新增单元只记变化。首次创建的检查应在类型入口明确完成，不能依赖差分推导。不得借普通新增绕过历史引用与用途校验。

**事务顺序。** 操作回放命中沿用原回执，不再判断当前目录。首次执行锁住文档头，校验当前能力。`Touched` 只声明范围，不能创建目录根。先核对目录预期，再由 `Apply` 校验首次基线和操作语义，避免先返回缺项错误掩盖并发。处理首写时，若目录已存在且请求预期为 null，应先得到目录冲突。若当前仍无目录，但缺少首次基线则拒绝参数。必须避免把一次规划和一次执行算成两次留用。命令无实际变化时沿用原生无变化语义，禁止伪造新的目录版本。

**单步逆操作。** 在现有 `restore_units` 的图像分支增加受限模式，只有 `units = ["cg:materials"]` 且携带可核实的个人 `history_source_revision=s` 时，才按源动作取 `from_revision=s−1` 的条目差量。源动作须为本人可撤销的目录动作。助手撤回由既有运行决策入口确定实际动作，不能伪造摄影师的历史字段。对每个目标核对源动作前后目录和中间动作，按 ID 在当前目录逆转，重做反向指向上次逆操作。源动作是首次创建时用空映射计算差量，结果保留目录。被其他有效动作重写、整版重置、事件不连续或超出现有可核验历史时拒绝自动补偿，即使字节相同。没有条目争用时保留其他条目。依赖检查需区分条目，不能只把整目录标成冲突。

[现有恢复规划](../../backend/internal/creativedocument/command.go#L397)不把个人历史来源传给图像类型，`AfterPersist` 才拿到它就太晚了。建议仅在图像目录补偿路径，将经过验证的动作上下文传给只读规划与恢复执行，继续走原来的历史引用检查。动作记录可复用字段变更明细，把受影响条目 ID 记在 `cg:materials` 下。[本人历史相交检查](../../backend/internal/creativeimagedoc/personal_history.go#L158)与助手恢复规划在两边证据齐全时按条目求交。缺失证据时按整个单元保护。已确认的操作走正常补偿事务，未送达可移出本页队列，已发送未确认先核对原回执。

例如第 3 版无目录，第 4 版甲收 A，第 5 版乙收 B，第 6 版乙画一笔。甲按下撤销时，`history_source_revision="4"`、`from_revision="3"`、`expected["cg:materials"]="5"`。锁内求出源动作只增加了 A，写第 7 版只剩 B，笔迹仍为第 6 版。重做以第 7 版逆操作为源，取第 6 版的 A。若第 5 版改的也是 A，保留现场并显示冲突，不能直接套用第 3 版。

显式 `restore_units` 只有当前与来源均有目录时才能恢复整个目录。图层恢复不触碰目录。历史补偿只带回该动作实际涉及且源修订持有的值。目录写入独立成批，一次收录不能局部撤销后报告整步成功。

### 本人撤销与助手运行撤回

[运行变更清单](api.md#图像文档分支)须补充目录目标 `{kind: "unit", unit: "cg:materials"}`，动作键关联本批全部条目 ID。目录值改变，即使画面像素没变，也要生成文档修订。仅保留、封闭和实际文档状态未改变的决定只记事件和回执。个人历史、`revert_run`、`reapply_run` 和运行记录按钮按同一份原动作证据计算恢复范围，继续分别校验实际操作者和运行身份。

[助手逆操作](../../backend/internal/creativeimagedoc/run_decisions.go#L391)经 `apply_run_decision` 进入普通批次，[公共持久化](../../backend/internal/creativedocument/command.go#L514)只给历史恢复分支提供历史引用校验。D1 在锁内为可信逆操作逐条核对原动作、文档、恢复方向、当时条目内容与对应修订登记。多来源恢复逐项取证，不以任一旧版的整份引用清单放行。证明由服务端生成且仅限本次原动作，不接受客户端提供的豁免。缺少证明或存在未解决的同项改动，整步不写。

例如助手把 V1 换为 V2 后 V1 展示权被撤，撤回可恢复已登记的 V1 条目和来源，只显示受限占位，不返回图片字节、缩略图或票据。重做按同一原则恢复 V2。普通新增或换图仍逐项验证当前可用性，不得用历史证据绕过。

### 保留与清理

- 每个修订的 `Snapshot.Refs` 是原始来源和当前目录实际图片修订的去重并集。无目录操作也得带齐，不能让 `Apply` 或 `RestoreUnits` 重建快照时只剩原始来源。可在目录和来源都未变时复用已核对的当前版集合。换根后按最终状态重新计算，不在原集合上盲删。仅改标题及整版恢复沿用公共分支，并由图像持久化钩子检验一致性。当前和历史修订按既有引用规则保留，恢复只允许带回源修订登记过的内容。授权失效时保留身份、受限显示，生成用途另验。
- 对新增条目、换图、换卡视图，逐项核对同账号、类型为 `image`、可展示及确有可长期取用的来源。即使同一内容已被原片或另一个条目引用也要校验。公共 [persist](../../backend/internal/creativedocument/command.go#L503) 只校验新增引用差集，[存活投影](../../backend/internal/creativereference/projection.go#L46)还包括临时候选。不得把“还没被清理”当作可收录。核对资产、画布图片、已保存的图片历史或已交接的正式持有。只有暂存、预览、导出候选、任务短期持有的版本不能用裸 ID 收录。[暂存锁](../../backend/internal/creativestaging/staging.go)及转正由对应入口办理，D1 从真实画布或库选择已保存图片，测试可以预置内容。授权撤销后原样保留、改文字和移除仍可进行。
- A2 的 RGBA8/R8 根按文档、修订、作用面登记在清单持有关系，校验根、瓦片、格式、边界、可用来源与配额。共享源、任务暂存、候选各有持有依据，不能用内容修订表替代瓦片持有。大轨迹和稠密覆盖只存不可变清单引用。来源说明没有重制承诺时可只留标识。
- 新增目录关系遵循 [ADR-008](../../.codestable/requirements/adrs/008-creative-explicit-key-integrity.md)，不加数据库外键或级联删除。沿用账号作用域和统一锁序，数据库保证主键、唯一性及单行约束。领域事务在同一目标锁内复查账号、文档、修订、用途、摘要和跨表持有。失败回滚，回放不重复释放。只读扫描核对快照、修订持有、目录根与实际图片引用，正常持有缺失先隔离并停止相关清理。来源失联单独报告。旧表既有约束保持原样。
- 遵循[ADR-010](../../.codestable/requirements/adrs/010-creative-asset-version-references.md)。先建立正式持有再释放暂存。历史、在途、发布及交付仍在使用的版本不回收。超过原有保留期且复核无持有者的资源才可回收。

## 内置助手的观察交付与恢复依据

### 所有权和结构

`creativeagent` 使用既有 PostgreSQL 运行、模型步骤、工具结果、图像读取和检查点。主数据仍归各文档和素材领域。观察是有作用域的派生信息，不增加媒体持有、索引服务、永久图像表或跨运行读取权。日志、面板和统计不复制原图、凭证或用户正文。

| 事实 | 记录与约束 |
| --- | --- |
| 原来源 | 账号与运行下已登记的输入批次和位置，或已完成的工具步骤与结果位置。绑定实际版本和用途。引用按位置稳定生成，不能只用工具名、名称或像素摘要 |
| 观察 | 按原调用和真实结果重建。图像包含文档、画面修订、目标面、区域与必要的网格标记。场景包含场景修订、分镜或摄像机及帧、临时视角、请求模式和景深、实际曝光与能力降级。素材保留使用位置和固定修订。缺失字段保持未知 |
| 实发变体 | 在原观察上区分实发宽高、对应画幅区域和实际图片。相同来源、取景和实发表示可复用。改变尺寸产生新网格，旧网格不可被覆盖。像素相同的多个位置允许共享一份图片字节，所有定位说明仍独立 |
| 模型步骤 | 沿用 `creative_agent_steps.input` 已存的有序请求。服务端生成的 `views` 说明作为独立模型输入块，与实际图片按引用配对，沿用「内置助手按原观察取回与共同查看」定义。缺图也留原因。不要从易失的图片句柄或自然语言猜测尺寸，用户提供的文本不作凭据 |
| 业务已读 | 保持 `creative_image_agent_reads` 的原始投影摘要、送达步骤、分页与事件游标。仅最终完整的工具正文与原登记匹配，且对应模型步骤成功后才计为已读。附件说明不参与图层凭据，不能扩大已读范围 |
| 可恢复结果 | 早期工具结果用现有运行内的 `item_id` 找回文字，图片按观察来源另行恢复。两者不互相代替，沿用原有到期、账号隔离、素材用途与撤回条件 |

### 写入、读取和失效

1. 请求组装仅操作副本。按原始输入或工具回执、最终模型步骤及图片块位置复核引用。来源引用由该运行内的原始输入或工具步骤位置确定。网格引用再绑定来源、范围、尺寸和编码摘要。不要将图片摘要单独作为位置身份，也不要仅按文本格式采信说明。缺少原始关联时不能用作可靠定位。一个图片块可关联多份独立位置说明。
2. 新模型步骤仍按运行锁、执行代次与原有事务写入已组装请求、原始调用与结果关系，派发时按最新条件复核。准备、失败、未确认及未送达均不推进观察或图层已读。恢复按账号、运行、模型步骤顺序读取，先收完并关闭行集再查关联事实。仅核实需要取回的观察，禁止按载荷扫描全部账号历史。
3. 保留检查点协议兼容性、原有序请求与实时许可三类独立依据。历史请求以保存的顺序和原回执为准。已支付结果不得因新目录重新请求，未知受理先对账。新派发不能沿用历史授权，无法安全隔离已撤权内容时停止对应派发。
4. 缺页、删除、过期、撤权、原图不可恢复或仅有旧版尺寸文案时不编造网格。可按原权限重新观察时提示重取。旧任务不回填授权或尺寸，按旧契约完成或在切换前排空。新增说明随原模型步骤清理，不在 4 KiB 的 `context_composition` 统计字段里塞入逐张观察信息。
5. 首版不做数据库 DDL。若现有步骤无法可靠恢复真实尺寸、标记与来源配对，暂停相应能力的接入，先修订本节和迁移验证。不能以默认全图或最后一次实发尺寸代替缺失证据。

### P1-C 图文交付与工具排列

- 工具原始文字与图片说明分块保存。同步图片按原调用 ID 归属，支持时使用原生图文回执，兼容时放到同批工具结果之后。批末异步结果、后来补图和主动取回在新的实际交付点标回原来源。不能仅凭历史读取推断已带图，不能把新取回像素倒填成旧交付。
- 容量、撤权、去重时按实际留存块重算状态。工具 JSON、其他说明和调用配对不因退图一起删除。保持既有图层读取摘要和分页校验，不凭图片授予写入。相同集合的请求使用稳定工具顺序，选择优先级与传输顺序分离，已存派发按原顺序核对。没有新增公开 API、表、授权卡或对外 MCP 工具。

### P1-D 请求延续和交接

- `creative_agent_steps.context_composition` 可增加有界的连续性统计。仅包含当前窗口的输入估算、上界预留、图片数量、封装长度、传输估算、相邻输入差异类别与位置、定义变化、首选部署是否匹配及交接原因。实测输入沿用原列。缓存属于输入的子集，推理属于输出时不可再加。未上报为未知。服务商转换只存识别出的计数，不保存原响应扩展。原有载荷无需迁移。
- 可比较的前序只来自同一运行已成功步骤。派发身份、可读性和步骤顺序沿用原检查点及执行代次。渠道内回放限相同部署、模型和匹配的调用，重复 ID 不能串配。新窗口不携带旧推理。定义可发现、实际展示、允许执行三者独立。
- 保留原网关费用与传输限制。预算临界先做一次无模型调用的本地整理，按既有交付证据缩短可恢复读取。保留用户指令、补充、计划、配对与真实写入结果。交接说明只作提示。无安全余量时终止本次派发并区分容量、传输与预留，不能将未决工具当成失败或发起第二笔。
- `edit_image_doc` 操作原子性不变。笔画类需要非空 `points` 或 `samples` 之一，笔尖用 `settings`，透明度为整数百分比，填充为 0–1。参数失败应指明项和字段。选区的存在不替代笔画。助手自建选区和用户随消息附带的快照分别使用。已知工具名独立查询，冲突明确提示删去的条件。工具结果 ID 和媒体版本 ID 不混用。
- 页面绘画失败仅透传服务端允许的原因和有界路径，细分图层、指令、笔印、面积、点数和填充等限制。既有泛化原因仍兼容。没有证据时不推断具体数值。无新增公开工具、授权流程、保留期或计费项。

#### P1-D 跨步骤一致性

| 边界 | 行为与失败处理 |
| --- | --- |
| 计量依据 | 网关只在受信内部结果中提供成功请求的部署键，不把它带进使用量 JSON。步骤记录可选的 `primary_deployment`。仅在有匹配证据、运行和模型配置一致、工具及消息前缀可比时使用前次实测输入与输出。旧记录缺字段、切换部署或撤权导致内容变化时回退完整估算。缺失用量保持未知 |
| JSONB 往返 | 临时比较对工具定义及调用参数按 JSON 值归一。对象键序、等价数值拼写不改变结论，数组顺序、大整数差异仍有效。原请求哈希、步骤绑定与已存工具序校验保持不变 |
| Responses | 交接只清除推理项及其位置。可见交错顺序、校验值与原调用标识继续受部署、模型、可见正文、工具名和参数核对。新格式校验失败只发当前允许的可见内容和内部配对，不能退回旧推理。仅缺少顺序与校验值的旧格式可走原兼容分支 |
| 预算与回执 | 同一预览重复引用不累计图片增量。正文折叠先在副本上试算，放弃该次交接不改变框架原消息或留下交接标记。旧推理字节与仅含顺序的元数据不能用来抵扣实测 token 缺口。实发前复核绑定后的图片、文字、定义、预留、包体和消息数 |
| 检查点 | 已消费结果重放时，按原步骤恢复交接、已缩短的回执及统计。缩短标记只应用于对应工具调用，保留原文定位。不得把旧授权、绑定后的图片或外发说明转成新的框架输入。没有本次交接时不额外插入提示 |
| 工具发现 | 缩短的 `search_tools` 历史回执保留有序的 `matches[].name`，可据定位找回原文。首次结果仍按完整分页协议返回。工具实际展示与执行均以当前资格为准 |
| 绘画 | 失败字段使用零基 `operations[i]` 与固定路径。笔画 `settings.opacity` 的 0.5、越界或 null 均返回百分比纠正提示。合法 1 仍是 1%。不回显未知字段名或其内容，既有填充单位不变 |
| 隔离 | 实验按账号隔离。步骤和回执还需限定运行，浏览器取测试蒙版需同时核对文档。计量未知不填零，不保存密文、图片路径及原文到统计中 |

## 版本化的绘画来源

复用「I5 助手作画来源」「图像文档客户端任务」与「I5 协同记录与临时持有」。文档修订及像素清单是已交付画面的主数据。`paint_source` 仍只有来源 ID、参数和 clean 状态。渲染队列、预览和送达摘要不替代主数据。

| 存储与读取 | 新格式和约束 |
| --- | --- |
| 既有来源定义及 `CreativeImagePaintDetail` | `version=3`。沿用代码、初始与当前参数、输出键、面、基底、覆盖和种子，`layout` 可选，缺省画幅像素。`rng_version=1` 沿用原随机序列。`brushes` 仍逐项含 id、version、hardness、spacing，精细圆笔以 hard 或 soft 的第 2 版冻结。新增必填 `brush_features` 表示该程序需要的非空执行能力集合。服务端决定，不从模型或页面回包反推 |
| 任务的 input 与 expected | 按账号、文档、运行、工具步骤锁定版本、计划和实际读写依据。服务端写入任务时校验，领取时与页面能力逐一比较，采用前复核。临时输入与候选沿用任务持有和清理规则 |

身份、历史、清理和恢复均沿用原表主键、唯一约束和事务。应用层检查版本、执行能力、输出组和面。按账号和指定修订取来源，按原始基底重画，不能在上次成图上重复叠色。组缺面、变换、手修或条件不全时按既有规则拒绝原地覆盖。手修只更新对应面的 clean 状态，不改共享定义。已有来源和历史无回填，不自动重算。保留对旧解释器与旧检查点的适配。不能安全保全来源的旧端继续受升级保护。

## 图像绘画试画暂存

图像文档模块在 PostgreSQL 短期保存已核验、尚未采用的助手绘画结果，供同一运行查看、采用或放弃。继续使用既有图像任务、不可变清单、分块暂存和运行回执。手工试笔只占本地工作面，不进本表。这里没有工程历史、永久笔迹或新任务类型。

### 记录与约束

迁移 `0107_creative_image_paint_trials` 创建 `creative_image_paint_trials`。一份独立候选对应一次成功的绘制任务，组内输出不能拆用。账号从认证作用域取得。以下列均非空，应用层按对应工具的已验证结构编码，未知结构拒绝读取与采用。

| 列 | 类型与约束 | 用途 |
| --- | --- | --- |
| `account_id, id` | text，复合主键。服务端随机生成 `trial_` 加 UUID | 仅定位候选。持有 ID 不代表获准访问 |
| `job_id` | text，账号内唯一，按账号及任务外键到 `creative_image_jobs`，有有效候选时禁止直接删源任务 | 源任务给出画布、节点、文档、基准修订、运行与工具步骤。服务端检查工具是画擦或程序绘画，且确属当前运行和目标 |
| `plan` | jsonb 对象，带内部格式版本 1 | 保留规范输入、目标和依赖单元版本、事件起点、锁和范围依据、所需能力、已解析的定位与来源定义。按已有输入上限和操作数校验。可由原步骤无损恢复的内容只留校验摘要与引用，不能依赖尚未清理的任务 input |
| `result` | jsonb 对象 | 经核验的有序结果、层和面对应、输出键、边界与清单引用。沿用原回包上限。不得放原图、签名地址、临时凭据或任意页面元数据 |
| `expires_at` | timestamptz，按账号、到期时间与 id 建清理索引 | 以数据库时间判定，值不表示租约、选区或授权仍有效 |

本次添加临时表和持有关系，并扩展现有清单持有视图。不改旧任务状态枚举，不回填。试画行存在且未过期只是必要条件。原任务已结束时仍须保留其原始身份、基底修订及可信工具输入，候选有效期内不得提前清掉这些依赖。任一依赖丢失均不可采用。原任务的成功回执只证明试画曾完成。最终决定查发起该决定的工具步骤，正式写入沿用原动作和文档历史。

### 持有关系

| 在用内容 | 如何保留 | 释放边界 |
| --- | --- | --- |
| 原画面和已有程序来源 | 候选至源任务的外键用 RESTRICT。任务已有账号、文档、修订外键。历史清理和工具任务清理须跳过仍被候选引用的源任务及修订。基底通过该修订已有的图层清单、`creative_image_document_paint` 及其基底和覆盖持有读取 | 运行终止或永久删除先释放候选再删任务。不能先裁掉原修订，再由级联删除任务。清理遇到约束跳过在用项，不整批失败 |
| 新输出、蒙版及本次独立覆盖根 | 附属表 `creative_image_paint_trial_manifests` 只保存非空 text 三元组 `(account_id, trial_id, manifest_id)`，联合主键去重。账号内分别外键到候选和清单，前者级联、后者限制删除。按账号和清单建反查索引。在现有 `creative_image_held_manifests` 视图追加这组持有，保留文档、分层素材及集成时已有的其他分支 | 同一候选重复引用只持有一次。不同候选、文档、素材各自持有。失效后删除该候选的边，GC 复查其余边、读持有与暂存。不要把候选伪装成正式文档面 |
| 未采用程序的定义 | 规范参数、笔尖、定位、输出映射和可恢复的程序随计划冻结。原步骤仅在可证明被持有时才作引用。原来源仍由基底保护。新来源到正式采用才按输出面创建 | 不能提前向正式修订添加来源，不能靠稍后重跑程序补输出 |

只有检查有效期、运行身份与权限才能取用候选。持有关系只防回收。视图保留到清理事务物理移除边，不能因时钟越过截止在并发采用中途失去保护。复用既有资源读取及 GC，不增第二套分块保活和逐块续期。

### 交接与释放

1. 在原任务完成事务中按步骤和代次查重。先验证候选每个面、覆盖限制与基底，逐一核实账号内可读清单和有效分块。在释放任务持有前插入一行、完成暂存交接并返回试画回执。任一步失败不留可采用结果。相同完成回包返回原回执，不能在放弃或采用后重建候选。
2. 暂存取数据库当前时间加 30 分钟与有效运行截止的较早者。在同一事务登记前述持有。活跃使用及在原运行明确等候挑选时按有效运行期限续持，先锁行复查未过期。进入等待时一次对齐现有等待截止，若先结束则提前释放。不恢复已过期输入，不靠续持延长授权或另立无限等待。元数据与像素任一不可用则整体失效。
3. 以账号 A 的运行 R 查看文档 D 的候选 T 为例。按 A、T 连接同账号任务，核实 R、D、画布与节点仍匹配，任务成功、运行未结束、原版本可读且 T 有效。回看按原修订组合，不把新稿当底稿。禁止经另一运行、文档、账号或通用导出查 T。原始程序和清单不回给模型。
4. 采用沿用运行及文档加锁顺序，再锁候选，重新核验。事务内先转成正式历史与来源持有，写决定回执并消费该行。回滚保留原状。放弃只消费候选并记该次决定，不产生文档动作。对同一决定先查原回执，并发的新决定至多一个成功。不可将找不到行解释为已成功采用。
5. 放弃、运行终止、撤权或永久删除时禁止取用并释放对应记录。过期即不可用，清理按账号分批兜底。删除候选绝不直接删分块或缩短其他使用者的持有。按既有暂存期及 GC 规则复核，没有存活引用才回收。实际预览使用原观察的展示与持有规则，观察不能复活候选。无可恢复副本时需重新试画，不从近似底稿重建。
6. 降级前排空使用新协议的运行并核对无待选候选。存在活动记录时拒绝破坏性退表。退版先在持有视图中只撤本分支，再移除附属表与候选表。已采用像素按文档和来源版本继续读取，退表不删除既有作品。
