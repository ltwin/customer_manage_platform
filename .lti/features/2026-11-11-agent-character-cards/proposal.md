---
risk:
  factors: [trust-boundary, broad-impact, data-migration]
behavior: changed
reads: [creative/library, creative/agent-run, creative/external-agents]
decisionsPending: false
---
# 助手创建角色卡

## Why

角色卡（`character-cards`）已经能手动建卡、用卡生成、让助手读取和放置，但建卡仍要摄影师自己找图、标视角、写外貌描述；摄影师说「帮我建一张芙宁娜的角色卡」时，助手做不了。本次让助手能从画布上的图或一句文字描述建卡、改卡，并补上「角色设定图」模板，把参考图规范成一张正侧背同框的设定图。

## What Changes

- 新增助手工具 `create_character`（新建角色卡）和 `revise_character`（给已有角色卡存新版本）。助手**直接写入资产库**，走角色卡领域入口，不加确认步骤、不新增草稿存储；`revise_character` 采用**字段级补丁语义**（只提交要改的字段，服务端在资产行锁内基于完整当前载荷合并后再校验落库），杜绝因 `read_asset` 预算裁剪导致静默清空出处、署名或原始素材。
- 改版撤回的旧修订保活：为 `creative_revision_holds.reason` 增加 `'undo'` 取值（轻量迁移 `0086`），`revise_character` 在改版同一事务内为被替换的旧修订写入 30 天有效期的撤回持有根（资产彻底删除时立即清理），确保即使旧版未放画布、无消息引用也能在有效期内可靠撤回。
- 对话里的角色卡卡片：两个工具的成功结果显示为一张卡片（封面、名字、IP · 作品 · 版本说明、参考图与视角），带「编辑」「放到画布」「撤回」。「编辑」复用现有 `CharacterDialog` 编辑模式；「放到画布」放置角色卡**当前最新版本**；撤回新建 = 按卡片记录的资产 `revision` 移入回收站（已被后续修改时返回 409 保护后续编辑）；撤回改版 = 在 30 天持有有效期内把上一版本内容存为新版本。
- 画布上选中的图片节点随消息附给助手：单选时沿用现行输入框「待选引用」机制（`agent-scene-mention`）；多选 2–8 张已就绪图片（上限随 `ImagePreviewCount`，与正文已 `@` / 上传图片合并去重计数）时在输入框上方显示「附上选中的 N 张图 ×」，发送前统一冻结快照，转为现有的内容引用（`content_ref`）。
- 联网找参考图：新增 `search_images`（按关键词搜网页图片，只返回链接和尺寸）和 `import_web_images`（服务端在画布事务外受限下载并准备，再于单次画布事务内提交并落成当前画布的分组与图片节点，按现行 `read_asset` 预览策略附给助手看）。两者均只在部署配置了 `FIRECRAWL_API_KEY` 且注入网页图片导入服务时注册。
- 内置 Skill「角色设定图」（`character-sheet`）与「制作角色卡」（`character-card`）：「角色设定图」在角色身份或版本未明确时先确认身份并按需联网查证背面/全身细节与补齐参考（创作者已给全信息或明确要求直接按图画时跳过），再在画布上生成正面、侧面、背面同框的设定图；画布图片节点的右键菜单加「生成角色设定图」，打开助手并以冻结意图经现行发送链发出带该图引用的消息；没有图的原创角色，助手在明确建卡请求下按文字描述用同一模板生成并在生成应用后继续建卡。「制作角色卡」规范化查库防重、身份确认、按需调研补图、固定视觉结构外貌撰写与直接落库流程。
- 角色卡参考图的视角加一项 `turnaround`（界面「设定图」），表示多视角同框的一张图。
- 外部助手（MCP）本次不开放这四个新工具，后续单独排期评估；外部助手的只读工具不变。

## Acceptance Criteria

从画布上的图建卡：

- WHEN 摄影师在画布上选中同一角色的 3 张图片节点，对助手说「帮我创建角色卡」
  THEN 输入框上方显示「附上选中的 3 张图」；助手直接建卡，中间不出现确认步骤；资产库出现一张新角色卡，3 张图都在参考图或原始素材里，每张参考图带视角，外貌描述非空；对话里出现角色卡卡片，带「编辑」「放到画布」「撤回」。
- WHEN 摄影师选中了图片节点，但在发送前去掉了「附上选中的 N 张图」
  THEN 这条消息不带这些图的引用。
- WHEN 摄影师在画布上选中了超过当前图片预览上限（`ImagePreviewCount`，默认 8 张）的图片节点
  THEN 输入框上方提示超出上限、不自动附带，不静默截断。
- WHEN 选中的图里有一张未就绪（例如还没处理完）或不能用作生成参考
  THEN 未就绪的图既不能进参考图也不能进原始素材；已就绪可展示但不满足生成参考条件的图可放进原始素材、不进参考图，助手在回复里说明；已知回滚的业务拒绝不留下角色卡、内容或修订。
- WHEN 助手当前用的模型不能看图
  THEN 消息若附带图片 `content_ref`，遵循现行规则提示切换视觉模型或移除图片引用（建运行被拒）；若不附图片预览、摄影师在文字里明确指定画布上的目标图片节点（经 `read_canvas` 唯一可定位，有歧义时先询问），助手照常建卡，没看过的图视角标为「其他」，外貌描述只用摄影师给出的文字，并在回复里提醒在卡上核对视角和外貌描述。
- WHEN 同一次建卡调用因重试被执行两次
  THEN 资产库里只有一张角色卡，两次返回同一个资产。

撤回、改版与隐私边界：

- WHEN 摄影师点新建角色卡卡片上的「撤回」
  THEN 若资产仍停在卡片记录的 `revision`，角色卡移入回收站、卡片显示「已撤回」并提供「恢复」，画布上已放置的该角色卡节点照常可用；若之后摄影师已在资产库编辑或整理过该卡（`revision` 已推进），撤回返回冲突提示、不移入回收站并保留后续修改。
- WHEN 摄影师说「芙宁娜那张卡的外貌描述补上帽子的颜色」，且该卡带有长 `source_urls` 和 `attribution`（即使被 `read_asset` 预算裁剪省略）
  THEN 助手以补丁方式只提交外貌变更；新版本逐字保留原 `source_urls`、`sources` 和 `attribution`；画布上已有的该角色卡节点仍是原版本并提示有新版本。
- WHEN 助手改版了一张未放画布、也无任何消息引用的角色卡
  THEN 改版后立即点「撤回」、运行一轮 GC 后点「撤回」、刷新页面后点「撤回」均能读到上一版本并存为又一个新版本（30 天有效期内）；30 天到期后或资产彻底删除后，旧修订由 GC 正常回收，卡片提示不可撤回。
- WHEN 摄影师在资产库里刚保存过这张卡，助手随后基于旧 `expected_revision` 改版
  THEN 助手的调用以版本冲突失败，不覆盖摄影师的修改；助手重新查找/读取后再改。
- WHEN 助手要改的角色卡在回收站里
  THEN 调用失败，助手告诉摄影师需要先恢复。
- WHEN 账号在「外发说明」关闭「允许助手检索我的素材库」
  THEN `create_character` / `revise_character` 不再向模型暴露；后续请求和上下文压缩均屏蔽历史轮次中这两个工具的**返回值与调用参数**（且已有的含库数据压缩摘要失效），不在任何出站请求中泄露历史卡片内容；若在工具预检后、落库前关闭开关，写入事务守卫同样拒绝。

从文字建卡：

- WHEN 资产库里没有芙宁娜的图，摄影师说「帮我建原神芙宁娜常服的角色卡」，部署配置了联网搜索
  THEN 助手搜图并把候选图以单次画布事务导入当前画布的一个分组节点（单步可撤销，撤销 → GC → 重做可恢复同一图片修订），从中挑出参考图建卡；角色卡的 IP 归到内置「原神」、版本说明为「常服」，来源页面（`source_urls`）带上所用图片所在的网页；没用上的候选图留在画布上。
- WHEN `import_web_images` 给出的地址指向内网或本机（含 IPv4/IPv6/IPv4-mapped IPv6/重定向跳入私网）、使用非 80/443 端口、返回的不是图片、或超过大小/像素上限
  THEN 这一张不导入并在结果里说明原因，其余照常导入；部分成功后若 worker 在发布工具结果前中断，重放同一步骤返回首次权威结果，不多建分组/节点、不重复扣运行导入配额。
- WHEN 摄影师描述一个原创角色（「银发、左眼戴单片镜的蒸汽朋克少女」），没有任何图并明确要求建卡
  THEN 助手用「角色设定图」模板在画布上生成一张设定图，待生成结果应用并产出可用图片修订后再用它建卡，这张参考图的视角是「设定图」；生成按正常规则扣额度。
- WHEN 部署没有配置联网搜索（或未注入网页图片导入服务）
  THEN 助手的工具里没有 `search_images` 和 `import_web_images`；摄影师只用文字要求建已有 IP 的角色卡时，助手请摄影师给图，或说明可以用设定图模板按文字生成，界面不出现配置类错误。

角色设定图：

- WHEN 摄影师在一张图片节点上右键选「生成角色设定图」（包括助手面板原本关闭、已有草稿、首次未签外发同意、或当前已有运行中任务）
  THEN 助手面板打开且不覆盖原有未发送草稿，按冻结意图经现行发送链发出（未同意先弹窗、运行中整条排队、归档对话自动新开对话、非视觉模型提示切模型）；若角色身份或造型版本未明确，助手先停下确认身份（附初步识别猜测）并按需联网查证背面/全身细节与补齐参考（已给全信息或明确要求直接按图画时跳过），随后在画布上新建生成节点，以参考图生成一张正面、侧面、背面同框的设定图；生成完成后不自动建卡，助手在回复里提议用它建卡。
- WHEN 摄影师接着说「用它建卡」
  THEN 新角色卡的第一张参考图是这张设定图（视角「设定图」，只占一个参考位），原来那张图在原始素材里。
- WHEN 「角色设定图」Skill 在当前部署不可用（不存在或 `available = false`）或画布已归档
  THEN 图片节点的右键菜单里没有「生成角色设定图」。

外部助手：

- WHEN 外部助手经 MCP 列出工具或直接调用这四个工具名
  THEN 列表里没有 `create_character`、`revise_character`、`search_images`、`import_web_images`，直接调用返回 `not_found`；`search_assets`、`read_asset` 读取角色卡的行为与之前相同。

## 范围与非目标

- 非目标：
  - **确认后才入库的草稿卡**。原角色卡 Feature 的非目标里写的是「草稿卡片，摄影师确认后存为新角色卡 / 更新原角色卡」；本次改为直接写入加卡片撤回，理由见 design「草稿直接写入」。
  - 外部助手（MCP）的建卡与导图，后续单独排期评估（本次不修改 `mcp-write-generate`）。
  - 版权或授权限制：网页导入的图与摄影师上传的图同等对待，来源页面只做备注（[[no-copyright-gates-in-creation]]）。
  - 真人角色（沿用角色卡的范围）。
  - 3D 模型表示、批量建卡、角色卡市场。
  - 画布选中的文字、视频、角色卡节点在多选时随消息附带：多选自动附带只针对图片节点（单选仍沿用 `agent-scene-mention` 的待选引用规则）。

## 决策记录

- 2026-11-25 owner 确认：助手直接写入资产库 + 对话卡片撤回，不做确认后入库的草稿。
- 2026-11-25 owner 确认：没有图时，已有 IP 的角色先联网搜图导入画布，原创角色用设定图模板按文字生成。
- 2026-11-25 owner 确认：`views` 的视角由助手按看到的图标注，没看过图时标「其他」，摄影师在卡上改。
- 2026-11-25 owner 确认：外部助手（MCP）本次不开放这四个新工具，后续单独排期，不改动 `mcp-write-generate`。
- 2026-11-25 owner 确认：网页导入的图沿用上传默认权利声明（`creativecontent.RightsDeclarationInput.OrDefault`，来源网址记入 `evidence_summary`），不加版权闸门；账号级外发同意（`egress-consent-account-level`）管数据外发，与素材权利矩阵相互独立。
- 2026-11-25 owner 确认：画布选中图片附给助手采用方向 A——单选沿用 `agent-scene-mention` 输入框待选 chip，多选 2–8 张 ready 图片（上限随 `ImagePreviewCount`）走「附上选中的 N 张图 ×」并转 `content_ref`；非视觉模型附图片引用沿用现行拒绝规则，纯文字模型可通过 `read_canvas` 拿节点修订 ID 盲建卡。
- 2026-11-26 owner 确认（采纳 Codex 深度评审建议）：
  - 改版撤回的旧修订通过 `creative_revision_holds`（新增 `'undo'` 原因，迁移 `0086`）建立 **30 天** 账号内持有根，并在该角色卡资产彻底删除时立即清理；
  - `revise_character` 改为**字段级补丁语义**（服务端锁内读取完整旧载荷合并后调用同一领域写路径），杜绝 `read_asset` 裁剪导致静默清空字段；
  - `import_web_images` 附图尺寸统一沿用现行 `read_asset` / `creativemedia.AgentImage` 真实预览策略（去掉硬写的 1024 上限）；
  - 历史角色卡卡片点击「放到画布」放置角色卡**当前最新版本**；新建卡片「撤回」携带卡片记录的资产 `revision`，若资产已被后续修改则返回 409 保护后续编辑。

## Impact

- 数据库迁移：
  - `0086_creative_character_undo_hold`：扩展 `creative_revision_holds.reason` CHECK 约束，新增 `'undo'` 取值。
- 代码：
  - 后端 `creativecontent`（视角枚举加 `turnaround`）、`creativelibrary`（`PatchCharacterRevision`、同事务写入 30 天 `'undo'` 持有根与彻底删除清理、回执附归一角色摘要与 `previous_content_revision_id`/`undo_expires_at`）、`creativeagent`（四个新工具、资产库写入日志单卡投影与类型化错误透传、关闭素材库后历史结果与调用参数及压缩输入屏蔽、`libraryGuard` 同事务重检同意、导图回执优先重放与配额统计、`context.go` 多图绑定与 `compactMessages` 适配、dispatch 复查实际绑定修订、`WebFetcher` 接口扩展与双进程统一部署谓词、`base.md` 与 `instructions_test.go`）、`creativemedia`（受限网页下载器 `WebImageFetcher`、落盘嗅探 `PrepareWebImage` 与带权利声明的 `CommitWebImageInTx`）、`creativecanvas`（无循环依赖的 `PlaceWebImages` 回调式单事务落画布并走 `planChanges`/`persistGraph`/`creative_changes`）、`platform/webfetch`（`SearchImages`）、`cmd/server` 与 `cmd/creative-worker`（双进程接线）。
  - 前端 `creative-canvas/editor`（`AgentCharacterCard` 基于步骤详情 + 当前资产状态的按钮状态机与 `TurnContext` 回调、多选图片附图与 `agent-scene-mention` 融合及提交前快照冻结、提升 Skill 目录加载与按 `builtinSkills`/精确查询解析 `character-sheet`、图片节点右键冷开面板冻结意图发送）、`creative-canvas/assets`（视角「设定图」；`CharacterDialog` 复用已有 `asset` 编辑模式）。
  - 内置 Skill 包 `deploy/creative-skills/character-sheet.v1/`、`deploy/creative-skills/character-card.v1/`。
- 契约：
  - 助手工具新增四个：`api: 助手创建与修改角色卡`、`api: 助手联网找参考图`。
  - `data: 角色卡` 的视角枚举加 `turnaround`；补充 `PatchCharacterRevision` 与 30 天 `'undo'` 持有根；OpenAPI `CreativeCharacterView.view` 同步加值，运行 `make generate`。
  - `architecture: 角色卡` 写明无循环依赖的跨包边界与素材库关闭后的参数/结果屏蔽。
  - 全部见本 Feature `contracts.md`。
- 外部：
  - Firecrawl 搜索加图片来源（同一个 API key，按次计费）。
  - 服务端直接下载网页图片（新的出站请求）。

## Risk Notes

- **trust-boundary**：
  - `import_web_images` 让服务端按助手给的地址发起请求，是新的 SSRF 面：仅允许 `http`/`https` 及 80/443 端口，禁用代理与 URL 用户信息；每次连接（含重定向每跳，最多 3 跳）在拨号 `Control` 中对 `Unmap` 后的实际 IP 校验为公网单播地址；不带 Cookie/Referer/Authorization，禁用非预期压缩编码，单张 15 秒 / 20 MiB + 像素上限；日志脱敏不记查询串；来源说明与返回项优先保留去查询串后的安全 `page_url`。
  - 提示注入面：搜索标题、网页地址和网页图片内文字均属不可信外部参考数据，不得充当发起生成或资产库写入的授权。
  - 两个角色卡写工具：`create_character` / `revise_character` 经领域入口与资产库写入日志落库，`libraryGuard` 在同一事务内复查有效同意的 `ScopeAccountLibrary` 与 `media_metadata`；关闭「允许助手检索我的素材库」后，历史工具**结果与调用参数**在普通历史和压缩输入中均被屏蔽，已生成摘要同步失效，dispatch 末端守卫拦截绑定至发送窗口的开关切换。
  - 网页图片作为生成参考：沿用上传默认权利声明（`photographer_owned` / `ownership_attested`），来源备注不作为核实后的版权证明，不加版权闸门（owner 2026-11-25 确认）。
- **data-migration**：迁移 `0086` 仅扩展已有表 `creative_revision_holds.reason` 的 CHECK 约束，无存量数据回填；回滚前若存在 `'undo'` 行则拒绝（前向修复）。
- **broad-impact**：「附上选中的 N 张图」改变画布多选图片节点时助手消息的默认内容，会多占上下文和图片配额。界面显示可去掉的一行，发送前冻结快照保证同意弹窗、排队与草稿恢复一致；单选不与 `agent-scene-mention` 重复，多选只附图片节点并受 `ImagePreviewCount` 上限约束。
- **外部成本**：图片搜索按 Firecrawl 次数计费（同运行同词复用）；导入每次运行同时限制累计成功导入 ≤ 24 张、累计尝试拉取 URL ≤ 32 个（排除同一步骤回执重放），防止全失败重复消耗带宽。
