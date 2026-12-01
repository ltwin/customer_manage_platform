# Design

## 设计上下文与关键决策

需求和验收见 proposal.md。没有单独的 brainstorm。依据：

- 角色卡 Feature `character-cards`（已结案并合入 develop）：资产类型 `character`、`creativelibrary.CreateCharacter` / `SaveCharacterRevision`、生成展开、助手读取与放置。它的非目标把「助手建草稿卡 + 设定图模板」留给本次。
- 项目契约 `architecture: 角色卡`、`data: 角色卡`、`api: 新建角色卡`、`api: 角色卡存新版本`、`api: 助手读取与使用角色卡`、`patterns: 角色卡展开为生成参考`。
- 一致性小样（`.lti/features/2026-11-10-character-cards/discovery/research/pilot/results.md`）：正侧背拼版（S1）均分 7.50，与分开的多张图同在可用区间，小样分不出优劣。本次的设定图模板据此默认生成一张拼版，只占一个参考位。

本次要定的关键方案（含 2026-11-26 Codex 深度源码评审后的架构收口）：

### 草稿直接写入，不做确认后入库；改版旧修订用 30 天 `'undo'` 持有根保活

| 方案 | 结论 | 理由 |
|---|---|---|
| **助手直接写入资产库，对话里给卡片，卡片可撤回** | 采用 | 与 `save_to_library`、`organize_assets`、`trash_assets` 一致：助手已经能直接写资产库，写入经资产库写入日志（`creativeagent/library_journal.go`）保证幂等和可恢复。角色卡本身可逆：新建可进回收站、改版产生新版本、画布节点停在原版本（`data: 角色卡节点`），写错不会悄悄影响已有画布。不需要新的草稿存储 |
| 草稿卡片，摄影师点「存为新角色卡 / 更新原角色卡」才入库 | 不采用 | 要新建草稿状态，草稿还要能在当前会话里拿去生成，等于再做一套半成品角色卡；确认步骤只是把「编辑」提前，拦不住任何风险（[[agent-capability-over-permission]]） |

**改版撤回的旧修订保活（P0-1 收口）**：
- `creativelibrary.SaveCharacterRevision` 把资产行改指新修订后，如果旧修订没有画布节点或消息等其他持有根，公开读取 `GET /creative/content-revisions/{previous}` 会因 `creativecontent.RequireUsable` 检查 `creativereference.LiveOwnerCondition` 而立即返回 404，且随后 GC 会把旧修订标为 `deleted` 并删掉其参考图持有行。
- 仓库已有 `creative_revision_holds(id, account_id, content_revision_id, reason, expires_at)` 表，且已纳入 `creativereference.LiveOwnerCondition`（`projection.go:62`）与 `creativemedia/gc.go`。新增轻量迁移 `0086_creative_character_undo_hold`，把 `reason` CHECK 约束扩展为 `('migration','backup','recovery','undo')`。
- 助手改卡（`PatchCharacterRevision`）实际产生新版本（`!reused`）时，在**改版同一事务内**为被替换的旧修订插入一行 `creative_revision_holds`（确定性 ID `cchd_<uuid5(operationID + previousRevisionID)>`，`reason = 'undo'`，`expires_at = now + 30d`，与画布撤销保留期 `creative_change_content_refs` 的 30 天一致）。网页手动改卡不写 `'undo'` hold，保持既有 GC 行为不变。
- 资产彻底删除（`creativelibrary` 永久删除 / 清理回收站）时，在同一事务内删除该角色内容下所有 `reason = 'undo'` 持有行，避免已删角色卡滞留配额；超过 30 天后持有根自然失效，GC 正常回收旧修订及不再被引用的参考图。

### `revise_character` 采用字段级补丁，锁内基于完整旧载荷合并

| 方案 | 结论 | 理由 |
|---|---|---|
| **字段级补丁 + 服务端锁内合并（`PatchCharacterRevision`）** | 采用 | `read_asset` 按内容修订读取（不返资产 `revision`），且 `fitCharacterFacts` 在超预算时会依次裁剪 `source_urls`、来源图信息和 `attribution`。若要求模型传全量载荷，模型只改外貌就会在 `expected_revision` 正确的情况下静默清空被裁剪的出处和署名。服务端在资产行锁内读完整旧载荷合并显式传入的字段，再复用同一规范化与落库逻辑，从根上杜绝数据丢失，且网页全量接口 `SaveCharacterRevision` 零改动 |
| 保留全量替换 + 新增无裁剪读取入口 | 不采用 | 模型每次改一个字仍需复述整张卡（浪费输出 token、增加幻觉截断风险），且仍需额外处理裁剪拒写分支 |

### 没有图时参考图从哪里来

| 情况 | 来源 | 理由 |
|---|---|---|
| **已有 IP 的角色**（「原神芙宁娜常服」） | 联网搜图，导入画布后挑选 | 生图模型多半不认识这些角色，这正是角色卡存在的原因；官方立绘、设定图在网上很容易找到 |
| **原创角色、只有文字** | 设定图模板按文字生成 | 没有可搜的图；生成的设定图就是这个角色的定义 |
| 搜到的图杂乱（多人、截图、有文字） | 可选：以搜到的图为参考再跑设定图模板，设定图进参考图、原图进原始素材 | 由摄影师或助手按需决定，不是固定步骤 |

导入的图落在当前画布上，成为普通图片节点：摄影师看得到助手用了什么图；之后建卡、生成都沿用现有的图片检查，不为「网页图」开新的内容种类。

### `views` 视角由谁标注

助手标注。建卡工具要求每张参考图带 `view`；工具说明要求：看过这张图才标具体视角，没看过（模型不能看图、未附图）一律标 `other`，并提醒创作者核对。摄影师在卡片上点「编辑」用现有的编辑对话框改，改完是新版本。设定图模板生成的图标 `turnaround`（新增枚举值）。

### 外部助手（MCP）本次不开放

外部助手目前只有只读工具（`api: MCP 只读工具`），正在推进的写入批次 `mcp-write-generate` 已定稿聚焦画布/生成/资产库整理/3D 场景 16 个工具。角色卡建卡与联网找图工具本次只注册给内置助手，外部助手侧后续单独排期评估；本次不修改 `mcp-write-generate` 草稿。

### 网页导入的图按上传默认声明

需区分两套独立机制：已合入的 `egress-consent-account-level`（2026-11-14）收敛的是**账号级外发同意**（首次与助手对话同意数据发往模型服务商），并未改动素材**权利矩阵**（`planningmedia/matrix.go:PurposeAllowed`）。权利矩阵仍只允许 `photographer_owned` 和带生成授权的 `licensed` 做生成参考；因此网页导入沿用上传默认声明（`creativecontent.RightsDeclarationInput.OrDefault`），不加版权闸门（[[no-copyright-gates-in-creation]]），并在 `evidence_summary` 中**优先保留去查询串/片段后的安全来源页**（「网页导入 来源页：`<sanitized_page_url>` 图片：`<sanitized_image_url>`」，无 `page_url` 时仅记安全图片地址，截断到 500 码点）。备注仅作来源记录，不得在后续导出中解释为已核实的版权证明。

### 其他采用的做法

- **选中的图随消息附带（方向 A，与 `agent-scene-mention` 融合）**：`WorkspacePage` 把完整 `selection: string[]` 传给 `AgentPanel`：单选继续走 `agent-scene-mention` 待选 chip，不重复展示；多选 2–8 张 ready 图片（上限随 `catalog.limits.image_preview_count`，默认 8 张）在输入框上方显示「附上选中的 N 张图 ×」，发送前统一冻结一份快照，转为现有 `content_ref` 段，后端 `CreateRun` 无需改动。
- **两个工具而不是一个**：`create_character` 和 `revise_character` 分开，避开画布已有命令 `update_character`。
- **设定图模板是 Skill，不是新工具**：生成设定图复用现有画布与生成工具，放在 Skill 包里改起来不用发版。

## 领域模型与业务规则

不新增领域对象。沿用 `data: 角色卡`；本次的规则：

- **R1 助手写的就是正式角色卡**：`create_character` 产生的资产与摄影师手动建的没有区别（同 `kind`、同载荷、同标题规则），资产库里不标「助手建的」。追溯靠资产库写入日志里的运行记录。
- **R2 统一领域写入口**：两个工具分别调用 `creativelibrary.CreateCharacter`、`creativelibrary.PatchCharacterRevision`（与 `SaveCharacterRevision` 共用 `saveCharacterRevisionInTx`）。载荷校验、IP 与作品归一、图片复核、标题生成、搜索投影全部沿用。
- **R3 改版要带版本与读改协议**：`revise_character` 必须带 `expected_revision`（取自 `search_assets` 或同会话先前的建卡/改卡结果），不符返回冲突；回收站中的角色卡拒绝；非角色资产显式映射为「不存在或不是角色卡」。
- **R4 改版是字段级补丁**：`revise_character` 至少提供一个变更字段；未传字段在资产行锁内从数据库完整当前载荷原样继承，显式清空用 `""` / `[]`，清空所属 IP 用 `clear_ip: true`（与 `ip` 互斥，不接受 `ip: null`，保持工具 schema 落在单类型子集内）。
- **R5 视角**：`view` 必填；`turnaround` 表示一张图里有多个视角的设定图，可与其他视角混用，不影响展开顺序。
- **R6 导入的图是普通图片**：`import_web_images` 产生 `kind = image`、`state = ready` 的内容修订，挂在当前画布的新图片节点上；不写 `creative_message_content_refs`，与上传的图同样参与 GC、生成参考检查和读取准入。

工具的结果形状和错误见 `contracts.md`「api: 助手创建与修改角色卡」「api: 助手联网找参考图」。

## 模块职责与协作

| 模块 | 增量职责 | 不职责 |
|---|---|---|
| `creativeagent` | 四个新工具的定义、参数校验、工具说明（面向模型文案统一称「创作者」）；两个角色卡工具接入资产库写入日志（单卡对外投影、类型化拒绝与 `libraryGuard` 同事务复查同意）并屏蔽关闭素材库后的历史结果、调用参数与压缩输入；`import_web_images` 冻结步骤回执优先重放、配额统计、准备/回调落画布编排、`context.go` 多图绑定与 `compactMessages` 适配、dispatch 复查实际绑定修订；扩展 `WebFetcher` 与 `WebImageImporter` 端口、统一部署谓词、`base.md` 与 `instructions_test.go` | 角色卡存储规则（`creativelibrary`）、图片校验与保存（`creativemedia`） |
| `creativelibrary` | 新增 `PatchCharacterRevision`（锁内读完整当前载荷合并补丁，共用 `saveCharacterRevisionInTx`）；改版同事务写 30 天 `'undo'` 持有根并在资产彻底删除时清理；回执携带归一后的 `character` 要点、`previous_content_revision_id` 与 `undo_expires_at` | 助手日志与隐私屏蔽 |
| `creativecontent` | 视角枚举加 `turnaround`（`character.go` 的校验） | — |
| `creativemedia` | 网页图片导入：受限下载器 `WebImageFetcher` + `PrepareWebImage`（复用 `creative_generation_imports` 幂等与 `verify.go` 流式嗅探/像素检查，不要求预知 MIME）+ `CommitWebImageInTx`（接收 `RightsDeclarationInput` 写入默认声明与 `page_url` 优先的安全来源说明） | 决定导入哪张、放在画布哪里 |
| `creativecanvas` | 提供回调式单事务落画布入口 `PlaceWebImages`（**不导入 `creativemedia`**）：先锁项目与画布，在回调内通过 `retainChange` 建立即时根，随后走 `planChanges` / `persistGraph` 原子写入 `core.group`、`core.image`、`manualVersion` 与单条 `creative_changes` | 下载或校验网页图片 |
| `platform/webfetch` | `SearchImages`：Firecrawl `/v2/search` 图片搜索 | 下载图片本身 |
| `cmd/server` & `cmd/creative-worker` | 双进程同步注入 `WebFetcher` 与 `WebImageImporter`，确保 API 目录、Skill 可用性判断与 Worker 工具绑定一致 | — |
| 前端 `editor/` | `AgentCharacterCard`（基于步骤详情 + 当前资产状态的按钮状态机）与 `TurnContext` 回调；多选图片附图与 `agent-scene-mention` 单选融合及提交前快照冻结；提升 Skill 目录加载（按 `builtinSkills` + 精确查询解析固定版本）与图片节点右键冷开面板冻结意图；`WorkspacePage` 接线复用 `CharacterDialog` 既有编辑模式 | — |
| 前端 `assets/` | 视角选项加「设定图」 | — |
| `deploy/creative-skills/character-sheet.v1/`、`character-card.v1/` | 角色设定图与制作角色卡内置 Skill 包，启动时自动同步进平台目录（`docs/dev/creative-skill-import.md`） | — |

主流程：

```
场景 1：选中图片建卡
  画布多选 3 个图片节点 ─▶ 输入框「附上选中的 3 张图 ×」─▶ 冻结提交快照（文字 + 去重 content_ref）
  （单选 1 个图片节点仍沿用 agent-scene-mention 输入框待选 chip）
  助手（能看图）看图 ─▶ create_character{name, appearance, views[...view], sources[]}
    ─▶ 资产库写入日志：1 阶段 library.create_character（guard 同事务复查素材库开关）
    ─▶ creativelibrary.CreateCharacter（复核图片、IP 归一、建内容和资产行、回执带归一摘要）
    ─▶ 单卡对外投影 {asset_id, revision, content_revision_id, title, character}
  前端加载步骤详情并查当前资产状态，渲染 AgentCharacterCard

场景 2：文字建卡（已有 IP）
  search_images{query} ─▶ webfetch.SearchImages ─▶ 候选 [{image_url, page_url, title, width, height}]
  import_web_images{images[≤8]}
    ─▶ 步骤 0：用冻结命令查已提交回执（LookupCommandLocked）→ 命中则直接原样返回
    ─▶ 预检：校验本运行已提交成功张数 ≤ 24 且累计尝试 URL ≤ 32
    ─▶ 阶段 1（无 DB 事务，逐张顺序）：WebImageFetcher 下载 → PrepareWebImage（落盘嗅探、保存为 stored）
    ─▶ 阶段 2（≥1 张成功）：creativecanvas.PlaceWebImages(ctx, scope, frozenCmd, commits, failures)
       ├─ 锁序：operation → run → consent(SHARE) → project → canvas → import/content
       ├─ 逐张调用 commit 回调（creativemedia.CommitWebImageInTx + retainChange 写即时根）
       └─ 走 planChanges + persistGraph 写 core.group / core.image / manualVersion / creative_changes + 权威回执
    ─▶ context.go:bindMessages 识别 import_web_images 附真实预览图，记录实际绑定修订供 dispatch 复查
  助手挑图 ─▶ create_character{…, views, sources, source_urls = 所用项的 page_url}

场景 3：设定图模板
  图片节点右键「生成角色设定图」─▶ 冻结一次性意图（skill_id + skill_version_id + content_revision_id）
    ─▶ 冷开面板等待会话/模型/活动运行就绪后消费一次（不覆写草稿，经现行同意/排队/发送链）
  助手按 Skill：edit_canvas 新建生成节点连参考 → set_node_prompt → generate_node
    ├─ 右键入口：生成完成不自动建卡，回复提议「用它建卡」
    └─ 原创角色文字建卡请求：等 generate_node 达到 apply_state=applied 拿到修订后，继续 create_character
```

## 关键机制

### 1. 角色卡工具接入资产库写入日志、单卡投影与隐私屏蔽

#### 核心签名（`creativelibrary`）

```go
type CharacterPatchInput struct {
	ID               string                             `json:"asset_id"`
	ExpectedRevision creativeops.Revision               `json:"expected_revision"`
	Name             *string                            `json:"name,omitempty"`
	Appearance       *string                            `json:"appearance,omitempty"`
	Views            *[]creativecontent.CharacterView   `json:"views,omitempty"`
	Sources          *[]creativecontent.CharacterSource `json:"sources,omitempty"`
	Aliases          *[]string                          `json:"aliases,omitempty"`
	Variant          *string                            `json:"variant,omitempty"`
	Origin           *string                            `json:"origin,omitempty"`
	ClearIP          bool                               `json:"clear_ip,omitempty"` // 设为 true 显式清空所属 IP，与 IP 互斥
	IP               *creativecontent.CharacterIP       `json:"ip,omitempty"`
	Work             *string                            `json:"work,omitempty"`
	Attribution      *string                            `json:"attribution,omitempty"`
	SourceURLs       *[]string                          `json:"source_urls,omitempty"`
	RetainUndoHold   bool                               `json:"retain_undo_hold,omitempty"`
}

// PatchCharacterRevision 与 SaveCharacterRevision 共用 saveCharacterRevisionInTx：
// 锁库 → 锁资产行 → 检查 kind=character / 非回收站 / expected_revision → 读完整 current.Payload.Character
// → 合并补丁并归一校验 → 相等则 reused=true → 否则写新修订并同事务写入 30 天 'undo' hold。
func PatchCharacterRevision(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error)
```

`CreateCharacter` 与 `PatchCharacterRevision` 的 `creativeops.Outcome` 回执 JSON 在现有 `AssetResult` 基础上附带不可变角色摘要（`character: {name, variant?, ip?, work?, view_count, views: [{content_revision_id, view}]}`），`PatchCharacterRevision` 另附 `previous_content_revision_id` 与（`!reused` 时）`undo_expires_at`（总大小远低于 `creativeops` 64 KiB 回执上限与 `receiptBudget = 64 << 10`）。

#### `library_journal.go` 单卡对外投影与错误保留（P1-1 收口）

- **保留内部结构不变**：`libraryCall` 内部 `Summary` 和 `buildLibraryDetails` 仍保留批量 `items[]` 结构，确保 `read_library_result` 分页详情不被破坏。
- **专用对外转换函数 `projectCharacterToolResult(c libraryCall) (string, error)`**：在**首次执行完成、重放已 `complete` 记录、以及 `settling` 收敛后**三处出口统一调用：
  - 阶段 `applied`：直接从回执 JSON 投影单卡扁平对象 `{asset_id, revision, content_revision_id, title, character[, previous_content_revision_id, undo_expires_at, reused]}`（绝不事后回查资产当前最新值）。
  - 阶段 `failed`：扩展 `libraryFailure` 以 `errors.As` 识别 `creativecontent.CharacterFieldError`（保留 `fields`）和 `creativecontent.CharacterImageError`（它**不包装** `ErrValidation`，必须显式 `errors.As` 分类，否则会落入 `unknown`！保留 `content_revision_ids`），以及 `ErrTrashed`、`ErrVersionConflict`、`ErrNotFound` 和非角色资产错误（显式映射为「不存在或不是角色卡」）；在阶段状态里持久化类型化失败结构（`FailureCode`、`Fields`、`RevisionIDs`、`Message`），统一经 `&structuredRefusal{result: ...}` 作为工具错误返回。
  - 阶段 `unknown`：沿用 `unknownLibraryCall` 返回非卡片摘要；前端仅在步骤 `succeeded` 且详情含有效 `asset_id` + `character` 时画卡片。

#### 关闭素材库检索后的全路径脱敏与事务内 Guard（P0-4 收口）

1. **写入端事务守卫（`library_journal.go:libraryGuard`）**：把 `h.service.admitRunInTx` 改为 `consent, err := h.service.admitRunConsentInTx(ctx, tx, h.held)`，在 `creative_egress_consent_states` 共享锁下复查 `!libraryOpen(consent, true)`（覆盖 `ScopeAccountLibrary` 与 `media_metadata`），封堵 `requireLibrary` 预检之后、写事务提交之前的开关切换窗口。
2. **发送侧历史参数与结果双重屏蔽**：定义 `libraryProtectedTool(name)`（包含 `create_character`、`revise_character` 等携带素材库数据的工具）与 `libraryResultTool` 联动：
   - `context.go:bindMessages`：当 `!libraryOpen(consent, true)` 时，既将对应 `schema.Tool` 消息内容替换为 `libraryWithheld`，也将对应 `schema.Assistant` 消息中 `ToolCalls[].Arguments` 投影为合法占位 JSON `{"withheld":true,"reason":"library_search_closed"}`（保留 `ToolCall.ID`、`Name` 和 call/result 配对，不篡改数据库原文）。
   - `compaction.go:transcriptLine`（L479–481）：当 `!library` 时，对受保护工具调用输出 `\n调用 <name>（[素材库检索已关闭，参数已省略]）`，禁止拼入 `call.Arguments` 前缀。
   - **已生成摘要**：沿用并回归验证 `consents.go:retireCompactionsInTx`（关闭素材库或撤销同意时自动置 `invalidated_at`，已有含库摘要不会被复用）。
   - **发送末端守卫（`execution.go:77`）**：`bindMessages` 若在库开启状态下实际发送了未脱敏的 `create_character` / `revise_character` 调用参数或结果，立即标记 `runtime.setCarriesLibrary()`，让 dispatch 事务末端的 `Admit` 拦截绑定至发送窗口的关闭操作（`ErrLibraryClosed`）。

### 2. 卡片展示与撤回状态机（P0-1 & P1-7 收口）

`ToolRow` 收到的 block 含 `step_id` / `detail_ref`（不含完整工具 JSON）。`AgentCharacterCard` 仅在 `block.state === 'succeeded'` 且从既有步骤详情接口（`run_stream.go:285`，按 stepID 缓存）解析出合法的 `asset_id` + `character`（非 `unknown`）时渲染，展示**当时写入的不可变摘要**；挂载及点击动作前按 `asset_id` 拉取当前资产状态决定按钮可用性：

| 场景 / 当前资产状态 | 卡片展示 | 「编辑」 | 「放到画布」 | 「撤回」 / 「恢复」 |
|---|---|---|---|---|
| 正常（当前资产未删未进回收站） | 不可变卡片摘要 | 可用（拉当前资产开 `CharacterDialog` 编辑模式） | 可用（放**当前最新版本**） | `create`：带卡片 `revision` 调 `/trash`；`revise`（`!reused` 且未过 `undo_expires_at`）：读 `previous_content_revision_id` 后带卡片 `revision` 调存新版本；`reused = true` 隐藏撤回 |
| `create` 撤回返回 409 | 提示「角色卡已被修改，未撤回」+ 打开编辑 | 可用 | 可用 | 停止撤回，不覆盖后续编辑 |
| `revise` 撤回返回 409 | 提示「这张卡之后又改过，打开编辑」 | 可用 | 可用 | 停止撤回，不覆盖后续编辑 |
| `revise` 超过 30 天或读旧版 404 | 提示「撤回已过期，请打开编辑」 | 可用 | 可用 | 禁用「撤回」 |
| 资产在回收站中（含本卡撤回与刷新后） | 标「已撤回 / 在回收站中」 | 禁用 | 禁用 | 显示「恢复」（带回收站观测到的 `revision` 调 `/restore`） |
| 资产 404（已彻底删除） | 标「角色卡已删除」 | 禁用 | 禁用 | 禁用 |
| 归档对话（`taskReadOnly`）或归档画布 | 只读态 | 禁用 | 禁用 | 禁用 |

### 3. 选中的图随消息附带与冻结提交快照（P1-8 收口）

与 `agent-scene-mention` 单选「待选引用」融合为统一规则（方向 A，后端 `CreateRun` 不改）：

```
WorkspacePage 把完整 selection: string[] 传给 AgentPanel（3D 场景最大化编辑时仍为空）
  1. selection.length === 1 → 继续走现有 agent-scene-mention 输入框内「待选引用」chip，不显示上方附图栏
  2. selection.length > 1 → 提取选中节点中 content.kind = image、ready、ccrv_ 修订（去重，含混选后仅剩 1 张 ready 图的情形）
       0 张 → 不显示
       1–cap 张（cap = catalog.limits.image_preview_count，默认 8）
         ├─ 与正文已 @ / 上传图片按 content_revision_id 合并去重：
         │    ├─ 全部已在正文引用 → 提示「选中的图已在消息中引用」或隐藏，不重复计数
         │    ├─ 未超 image_preview_count 且总引用未超 attachments → 上方栏「附上选中的 N 张图 ×」+ 缩略图
         │    └─ 合并后超限 → 提示超过本轮图片/引用上限，不自动附带
       > cap 张 → 显示「选中了 N 张图，超过 {cap} 张不随消息附带」，不附带
```

- **单份冻结提交快照**：在点击发送、能力检查（`unsupportedImage`）、弹出首次 `EgressNotice` 或入队 `AgentQueue` **之前**，统一把正文、已转正的 `@` 引用、上传附件与多选附图（按 `content_revision_id` 去重）合并冻结为同一份提交快照（同步生成 `segments`、`draft.materials`、`hasImage`）。同意弹窗取消时恢复原草稿；弹窗期间或排队期间切换画布选区不影响已冻结快照；刷新恢复队列保留原图片。
- **关闭（`×`）重置条件**：按选区签名（排序后的 `nodeID:contentRevisionID` 列表）追踪；选区增删、同节点重新生成换了修订、切换会话、新建对话、发送完成后自动重置；归档态、等待补充（`waiting`）和斜杠命令不附。
- **非视觉模型**：附带图片 `content_ref` 时触发前端 `unsupportedImage`（后端 `CreateRun` 仍以 `ErrModelCapability` 守底）。点 `×` 不附图片时，因 `read_canvas` 不含浏览器选区标记，纯文字盲建卡要求创作者在文字里明确指明目标节点（如节点标题或 ID），有歧义时助手先询问再建卡，没看过的图标 `other`。

### 4. 网页图片导入：无循环依赖、回执优先重放与单事务画布历史（P0-2 / P0-3 / P1-2 / P1-3 / P1-4 / P1-5 / P1-6 收口）

#### 消除 Go 循环依赖的实际签名

`creativemedia` 生产代码已导入 `creativecanvas`（`worker.go:452`），因此 `creativecanvas` **绝不导入 `creativemedia`**。由 `creativeagent`（经 `WebImageImporter` 端口）持有不透明 prepared 对象，并把仅依赖 `store.TxAccountScope` 与 `creativecontent.Revision` 的提交回调传入 `creativecanvas.PlaceWebImages`：

```go
// backend/internal/creativecanvas/web_imports.go
type WebImageCommitFunc func(ctx context.Context, tx store.TxAccountScope, retain func(creativecontent.Revision) error) (creativecontent.Revision, error)

type FrozenWebImageSpec struct {
	Index    int    `json:"index"`
	ImageURL string `json:"image_url"`          // 原始规范化请求 URL，参与冻结命令哈希
	PageURL  string `json:"page_url,omitempty"` // 原始可选来源页
	Title    string `json:"title,omitempty"`
	NodeID   string `json:"node_id"`            // 按 (run_id, step_id, index) 确定性派生的 cwnode_
}

// PlaceWebImagesCommandPayload 仅包含从已持久化步骤冻结的不可变输入，
// 绝不包含阶段 1 的易变下载成功/失败结果，从而保证故障重放时 requestHash 100% 一致。
type PlaceWebImagesCommandPayload struct {
	CanvasID    string               `json:"canvas_id"`
	GroupNodeID string               `json:"group_node_id"`
	GroupTitle  string               `json:"group_title"`
	StepID      string               `json:"step_id"`
	Items       []FrozenWebImageSpec `json:"items"`
}

// PlaceWebImagesRunOutcome 是阶段 1 的内存结果，不参与 command.Payload 哈希；
// 若已提交过回执，Executor 在进入 Apply 前即原样返回首次权威回执。
type PlaceWebImagesRunOutcome struct {
	Commits  map[int]WebImageCommitFunc // key = Index，阶段 1 成功项
	Failures map[int]string             // key = Index，阶段 1 失败 reason
}

func PlaceWebImages(ctx context.Context, scope store.AccountScope, command creativeops.Command, outcome PlaceWebImagesRunOutcome) (creativeops.Receipt, error)
```

#### 单事务落画布与显式锁序

`PlaceWebImages` 在 `creativeops.Executor.Run` 的单一事务内严格按以下锁顺序执行（借鉴 `creativegeneration/service.go:402`）：

1. **操作锁**：`tx.LockCreativeOperation(ctx, command.OperationID)`（若已存在回执且哈希一致，立即返回首次权威结果，跳过后续全部步骤）。
2. **运行与同意锁（`command.Guard`）**：调用 `admitRunConsentInTx` 锁 `creative_agent_runs`（`FOR UPDATE`）和 `creative_egress_consent_states`（`FOR SHARE`），核验 `state == running`、`execution_epoch`、未取消、租约与 deadline，持锁至提交（杜绝旧 worker 接管后落节点）。
3. **项目与画布锁**：`lockCanvas(ctx, tx, canvasID, true)` 依次锁 `creative_projects`（`FOR UPDATE`，检未归档）和 `creative_canvases`（`FOR UPDATE`）。
4. **读图与构建 `after`**：`loadGraph(ctx, tx, c.ID)` 取 `before, ids`；分配 `changeID := newChangeID()`；在 `after := cloneGraph(before)` 上先建 `core.group`（`GroupNodeID`、`GroupTitle`）。
5. **逐张提交与即时根**：按 `Index` 顺序对 `outcome.Commits[i]` 调用 `commit(ctx, tx, func(r creativecontent.Revision) error { return retainChange(ctx, tx, changeID, r.ID) })`：
   - 回调内（`creativemedia.CommitWebImageInTx`）锁 `creative_generation_imports` 行（复核 `account_id`、准备 `epoch`、`state`），再调 `creativecontent.WriteMediaAndRetain`（锁内容/blob，执行 `retain` 写入 `creative_change_content_refs`，立即满足 `requireRoot` 校验；**禁止**在 `retain` 内反向取画布或库锁）。
   - 在 `after` 上创建 `core.image` 节点（`NodeID`、`ParentID: &GroupNodeID`、`ContentID`、`ContentRevisionID`、`Title`、按 `fitMediaSize` 排成一行），并调用 `manualVersion(ctx, tx, &after, &n, r, "web_import")` 登记普通节点版本。
6. **图差分与持久化**：调用 `e.expandGroups()`、`validateGraph(after)`、`planChanges(before, after, ids)` 与 `persistGraph(...)`，统一写入 `creative_nodes`、`creative_node_versions`、`creative_graph_identities`、`creative_changes`、`creative_change_content_refs`（30 天撤销根），并推进 `creative_canvases.revision`、`topology_revision` 与 `creative_projects.edited_at`。
7. **权威回执**：回执 JSON 记录 `imported_count`、`group_node_id`、`change_id` 及与请求一一对应的全部 `items[]`（含脱敏 `image_url`、安全 `page_url`、`status`、`reason`/`node_id`/`content_revision_id`/`width`/`height`）。撤销 → GC → 重做依靠 `creative_changes` 与 `creative_change_content_refs` 恢复同一图片修订。

#### 冻结回执优先重放与配额核算（P0-3 & P1-4 收口）

```
import_web_images 执行链：
  1. 整批参数校验（1–8 项、无重复 URL、字段长度上限）
  2. 从持久化步骤（creative_agent_steps）读出 step.created_at，构造冻结的 frozenCmd
     （operation_id = uuid5(run_id, step_id, "canvas.place_web_images")，CreatedAt = step.created_at，Payload = PlaceWebImagesCommandPayload）
  3. 先查回执：(creativeops.Executor{}).LookupCommandLocked(ctx, scope, "canvas.place_web_images", frozenCmd)
     ├─ 命中 → 直接返回首次权威回执 JSON（即使节点已被撤销或删除；不下载、不重扣配额）
     └─ ErrNotFound → 继续
  4. 配额核对（查询本 run ordinal < current_ordinal 的较早 import_web_images 步骤，不用 priorCalls 的步骤计数）：
     ├─ 已提交成功导入总张数 + len(images) > 24 → 拒绝
     └─ 较早步骤尝试 URL 总数 + len(images) > 32 → 拒绝（约束全失败尝试的下载成本）
  5. 阶段 1（无 DB 事务，逐张顺序）：
     ├─ 每张开始前检查 ctx 取消与剩余运行预算（留出 ≥30s 给提交与回答），单张超时 = min(15s, 剩余预算)
     ├─ 区分错误：
     │    ├─ ctx.Canceled / 失租 / 账号存储配额不足（creativemedia.ErrQuota）/ 本地对象存储故障 → 立即中止调用并尽力释放未提交的 stored 准备项
     │    └─ 远端下载/策略/图片校验失败 → 记入 failures[i]，继续下一张
     └─ 成功项通过 creativemedia.PrepareWebImage（identity = run_id/step_id/index，复用 verify.go limit+1 落盘、字节嗅探 JPEG/PNG/WebP、解码前像素检查）进入 stored
  6. 阶段 2：
     ├─ 0 张成功 → 不建画布节点，返回带 items[] 的 structuredRefusal
     └─ ≥1 张成功 → 调用 creativecanvas.PlaceWebImages(ctx, scope, frozenCmd, outcome)
        （若并发恢复期间另一 worker 已提交，Executor.Run 以完全一致的 requestHash 命中首次回执，不报 ErrConflict；未采用的残留 stored 由 abort 释放或 48h gcStaleImport 回收）
```

#### SSRF 下载策略与来源脱敏（P1-5 & P1-6 收口）

- **`WebImageFetcher` 强边界**：仅允许 `http` / `https` 与端口 `80` / `443`；拒绝带 `u.User != nil` 的 URL（`unsupported_url`）；`Proxy: nil` 禁用环境代理；自定义 `DialContext` 的 `Control` 在每次建连（含重定向每跳）对 `ip.Unmap()` 后的真实目标 IP 校验为公网全局单播地址（拒绝回环、RFC1918/ULA 私网、链路本地、CGNAT `100.64.0.0/10`、多播、未指定、广播与保留段）；`CheckRedirect` 限 ≤ 3 跳，每跳复查目标 URL 协议/端口/用户信息并剥离 `Referer` / `Cookie` / `Authorization`，无 CookieJar；限定响应头大小，发送 `Accept-Encoding: identity` 并拒绝非预期压缩编码；Body 经 `io.LimitReader(body, 20MiB+1)` 交给 `creativemedia/verify.go` 流式落盘嗅探与解码前像素上限检查。
- **来源脱敏与 `evidence_summary`**：`sanitizeWebURL` 剥离查询串和片段。持久化 `evidence_summary` 优先放 `page_url`（「网页导入 来源页：`<sanitized_page_url>` 图片：`<sanitized_image_url>`」，无 `page_url` 时仅记安全图片地址，截断 ≤ 500 码点）；工具结果中每项 `image_url` 与成功项 `page_url` 均采用脱敏 URL，避免签名下载凭据进入模型历史。
- **本机 Fake-IP TUN 开发选项（默认关闭）**：`CREATIVE_WEB_IMAGE_ALLOW_FAKE_IP` 默认为 `false`，仅当 `PUBLIC_BASE_URL` 主机为回环地址（`localhost` / `127.0.0.1` / `::1`）时允许设为 `true`（非本机地址启动直接拒绝）。开启后仅对**非 IP 域名 DNS 解析**落入 `198.18.0.0/15`（本机 Fake-IP TUN 代理段）的拨号目标放行；字面 IP URL（如 `http://198.18.8.26/...`）、重定向至字面 IP、`localhost` 及所有其他私网/回环/链路本地/保留段仍一律返回 `refused_address`；出站请求统一携带应用 `User-Agent`（`EurikaCreativeStudio/1.0 (WebImageImporter)`）。

#### 多图绑定、分页豁免、dispatch 复查与压缩协同（P1-2 & P1-3 收口）

- **避免 8 KiB 分页破坏多图绑定**：在 `runtime.go:503` 将 `import_web_images` 豁免于 `inlineResultBytes`（8 KiB）分页指针替换（受 `ToolResultBytes` 上限约束，且返回 URL 已去查询串），保证 `context.go` 始终能解析其有序成功 `items[]`。
- **`context.go` 多图绑定与预览尺寸**：
  - 扩展 `imageMessageOrder`（`context.go:1034`）识别 `import_web_images` 工具消息；
  - 新增 `bindWebImportImages`：按 `status == "imported"` 顺序调用既有 `creativemedia.AgentImage`（沿用现行 `read_asset` 预览尺寸策略：字节未超单图上限发原 display，超限按 2048 → 1536 → 1024 降采样 JPEG），与当前显式引用、角色卡和历史图片共用 `seen`、`ImagePreviewCount`、`ImagePreviewBytes`、`ImagePreviewTotalBytes`；
  - 每次发送重新核验可读性、同意（`image_preview`）与模型能力（`ImageInput`），按本轮实际绑定结果重写 `images_omitted`（不再要求 `fields["character"] != nil`），已在别处附上的重复修订在 caption 中标明共享、不计入 `images_omitted`。
- **dispatch 最终准入而不滥用 `creative_message_content_refs`**：`import_web_images` 不把候选图片写入 `creative_message_content_refs`（避免删除画布节点后消息长期锁死 8 张候选图无法 GC）。改为由 `bindMessages` 记录本轮**实际绑定外发的修订集合**（`runtime.boundRevisions()`），在 `execution.go:71` 的 `admitDispatchConsentInTx` 中一并复查 `readableInTx` 与 `RequireUsable`。若之后画布节点被删，下一轮 `bindMessages` 判定 `unreadableImage` 后仅将该项写入 `images_omitted`，不令整轮运行失败。
- **`compactMessages` 与并行特性协同**：扩展 `compactMessages`（`context.go:866`）识别多图工具消息的图像预算与移除（避免把 `import_web_images` 历史 JSON 截成不可解析前缀），并与已获批的 `agent-run-context-limit-dead-end` 共享「小窗口 + 导图 + 已有图片 + 历史截短」回归用例。

### 5. 图片搜索与双进程统一接线（P1-10 收口）

- **`WebFetcher` 接口扩展**：在 `backend/internal/creativeagent/webpage_tool.go:43` 的 `WebFetcher` 接口新增 `SearchImages(ctx context.Context, query string, wait time.Duration) ([]webfetch.ImageSearchResult, error)`，并同步更新所有测试替身。
- **`webfetch.Client.SearchImages(query, wait)`**：POST `/v2/search`，`limit: 10`，解析 `imageUrl`、`url`、`title`、`imageWidth`、`imageHeight`（请求 `sources` 格式与实际响应字段在实施第 1 步通过一次真实调用确认）。同一次运行重复同一搜索词复用 `priorCalls` 与资源键 `"images:" + searchKey(query)`。
- **双进程统一部署谓词**：`search_images` 与 `import_web_images` 在 `tool_registry.go` 均以 `s.fetcher != nil && s.webImporter != nil` 作为 `deployed` 条件；`cmd/server/main.go` 与 `cmd/creative-worker/main.go` 同步注入 `WebImageImporter`，用同一配置矩阵测试验证双进程工具目录、Skill 可运行性与 Worker 绑定一致。
- **指令守卫增强**：更新 `instructions_test.go:15`，除空 `Service` 外，再以注入 `WebFetcher` + `WebImageImporter` 的服务实例运行 `TestBaseInstructionCoversRegisteredToolsAndPrecedesSkill`，确保 4 个新工具全部真实纳入 `base.md` 覆盖校验；外部目录回归测试使用负面断言（4 个工具不在 `ExternalTools.List` 且直接 `Call` 返回 `not_found`），不硬编码外部工具总数，兼容 `mcp-write-generate`。

### 6. 角色卡与设定图内置 Skill 及右键菜单（P1-9 收口）

`base.md` 优先引导助手在制作/完善角色卡时用 `load_skill` 加载 `character-card`，在生成三视图设定图时加载 `character-sheet`。两个内置 Skill 包随启动自动同步进平台目录：

1. **设定图 Skill `deploy/creative-skills/character-sheet.v1/`**：
   - `manifest.json`（`manifest_schema_version: 2`，`display_name: "角色设定图"`）：`required_tools` 保持仅 5 个核心工具（`read_canvas@1`、`read_asset@1`、`edit_canvas@1`、`set_node_prompt@1`、`generate_node@1`）；`required_model_capabilities` = `tool_calling`。不依赖联网工具与 `create_character`，未配置 Firecrawl 或关闭素材库检索时仍可展示 Skill 与右键菜单。
   - `SKILL.md` 采用四步工作流（含停顿与分流表）：① 读取输入并核对角色基本身份（姓名、IP/作品或 OC、造型版本未明确时必停并附初步识别猜测一次性确认，半身/单视角同步确认缺失部位补全方式；已给全信息或明确要求直接按图画时跳过）→ ② 按需角色调研与参考补齐（已有 IP 且有联网工具时用 `search_web`/`read_webpage` 核实背面/下半身/鞋靴/配饰并按需 `search_images`/`import_web_images` 补 1–3 张官方参考；OC 不联网，缺关键外貌先问）→ ③ 汇总设定要点、新建节点连参考、写清正侧背全身细节提示词调用 `generate_node` 并自检一致性 → ④ 严格区分两条完成路径：
     - **路径 A（右键「生成角色设定图」或单独要设定图）**：**不自动建卡**，汇报结果与已核实细节/缺口，在回复里提议「用它建卡」（设定图作 `views[0]` 视角 `turnaround`、原图入 `sources`）。
     - **路径 B（原创角色无图且创作者明确要求建卡）**：**必须等待 `generate_node` 达到 `apply_state = applied` 且产出真实 `content_revision_id` 后**（绝不在 `pending` 态调 `create_character`）再继续建卡（视角 `turnaround`）。

2. **制作角色卡 Skill `deploy/creative-skills/character-card.v1/`**：
   - `manifest.json`（`manifest_schema_version: 2`，`display_name: "制作角色卡"`）：`required_tools` 仅声明核心 5 个工具（`create_character@1`、`revise_character@1`、`search_assets@2`、`read_canvas@1`、`read_asset@1`），将联网与画布编辑/生成工具留作 `SKILL.md` 内按需可选，保证未配置 Firecrawl 的部署也能从画布图建卡；`required_model_capabilities` = `tool_calling`。
   - `SKILL.md` 采用三阶段工作流：① 读取输入、先调 `search_assets` 查库防重（重名先问改原卡还是建新卡）并一次性确认基本身份（已给全信息或明确直接建卡时不机械追问）→ ② 已有 IP 按需联网核实译名/别名/外貌并评估参考图完备度（已有清晰图直接标视角、未看图一律标 `other`；已有 IP 缺图且有联网工具时搜图导入挑 1–4 张入 `views`、来源页入 `source_urls` 且保留未用图在画布；OC 或杂乱参考提议按 `character-sheet` 生成设定图，生成前须确认授权且等 `apply_state = applied`）→ ③ 按五段固定顺序（发型与发色 → 面部与瞳色 → 上下装与层叠结构 → 鞋袜 → 标志性配饰与主配色）写稳定视觉 `appearance` 并直接调用 `create_character` 或补丁式 `revise_character`（清空 IP 用 `clear_ip: true`）落库，汇报要点并提示卡片「编辑」「放到画布」「撤回」。

右键菜单与冷开面板发送：
- 将 Skill 目录加载提升到 `WorkspacePage`：用现有 `builtinSkills()`（`agentContext.ts:47`：`origin === 'platform' && available === true`）查找 `slug === 'character-sheet'`；若首页返回 `next_cursor` 且未命中，则按 `query=character-sheet` 精确查一次 `ListSkills`，拿到固定的 `skill_id` 与 `skill_version_id`。未命中、不可用或画布已归档时不显示右键菜单项。
- 点击「生成角色设定图」在 `WorkspacePage` 写入一次性冻结意图 `{id, canvasID, skillID, skillVersionID, contentRevisionID, text: '生成角色设定图'}` 并打开受控 `AgentPanel`：
  - 冷开面板等模型、当前会话和活动运行加载完成后**只消费一次**该意图；
  - 独立于输入框已有未发送草稿（不覆写草稿，取消首次 `EgressNotice` 时原草稿完好）；
  - 归档对话自动切到新建对话；运行中整条按冻结快照入 `AgentQueue`（入队后不受画布选区变化影响）；等待补充态（`waiting`）不覆写补充框并提示先处理当前等待；非视觉模型保留 `unsupportedImage` 提示与切换模型入口。

## 接口与数据契约

- 契约状态：扩展（含 1 项轻量迁移 `0086`）。
- 契约引用与变更（全部在本 Feature `contracts.md`）：
  - `api: ADD 助手创建与修改角色卡`：`create_character`、`revise_character`（补丁语义、30 天 `undo_expires_at`、结果与参数双重屏蔽、卡片状态机）。
  - `api: ADD 助手联网找参考图`：`search_images`、`import_web_images`（回执优先重放、去查询串 `page_url`、真实预览尺寸策略、SSRF 硬边界）。
  - `data: MODIFY 角色卡`：`views[].view` 加 `turnaround`；补充 `PatchCharacterRevision` 与 `0086` `'undo'` 持有根；OpenAPI `CreativeCharacterView.view` 同步加值并 `make generate`。
  - `architecture: MODIFY 角色卡`：写明无循环依赖的跨包边界与素材库关闭后的全路径屏蔽。
  - `glossary: ADD 角色设定图`。
  - 消息格式不变：多选附图只是前端多发几段已有的 `content_ref`。
- 外部助手：`api: MCP 只读工具` 不变，本次不改动 `mcp-write-generate`。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/platform/store/migrations/0086_creative_character_undo_hold.{up,down}.sql` | 新增 | `creative_revision_holds.reason` CHECK 扩展加入 `'undo'`（down 存在 `'undo'` 行时拒绝） |
| `backend/internal/creativecontent/character.go` | 修改 | 视角校验加 `turnaround` |
| `backend/internal/creativecontent/web_url.go` | 新增 | 共享 URL 脱敏与展示字节预算截断（`SanitizeWebURL`、`SanitizeWebDisplayURL`，畸形地址返回 `[invalid_url]`） |
| `backend/internal/creativelibrary/character.go` | 修改 | 新增 `PatchCharacterRevision`（锁内读完整当前载荷合并补丁，共用 `saveCharacterRevisionInTx`）；写入 30 天 `'undo'` 持有根；回执附归一 `character` 摘要、`previous_content_revision_id` 与 `undo_expires_at` |
| `backend/internal/creativelibrary/assets.go` | 修改 | 彻底删除角色卡资产时同事务清理该内容下 `creative_revision_holds(reason='undo')` |
| `backend/internal/creativeagent/character_tools.go` | 新增 | `create_character`、`revise_character` 补丁参数解析、单卡对外投影 `projectCharacterToolResult` 与结构化错误转换 |
| `backend/internal/creativeagent/library_plan.go` | 修改 | 两个工具单阶段计划、`libraryWriteTool` 名单、`libraryFailure` 显式用 `errors.As` 分类 `CharacterFieldError` 与 `CharacterImageError` 及非角色资产映射 |
| `backend/internal/creativeagent/library_journal.go` | 修改 | 命令表加 `library.create_character` / `library.patch_character_revision`；保留内部详情结构并按单卡投影出口返回；持久化类型化失败字段；`libraryGuard` 改用 `admitRunConsentInTx` 同事务复查素材库开关；`receiptBudget = 64 << 10` |
| `backend/internal/creativeagent/library_tools.go` | 修改 | `InvokableRun` 路由；`libraryResultTool` 与 `libraryProtectedTool` 登记两个角色卡工具 |
| `backend/internal/creativeagent/compaction.go` | 修改 | `transcriptLine` 在素材库关闭时屏蔽受保护工具的 `ToolCalls[].Arguments` |
| `backend/internal/creativeagent/asset_tool_info.go` | 修改 | 两个角色卡工具的说明与参数（补丁语义、先查后改、视角标注、统一称「创作者」） |
| `backend/internal/creativeagent/webpage_tool.go` | 修改 | `WebFetcher` 接口新增 `SearchImages` |
| `backend/internal/creativeagent/web_image_tools.go` | 新增 | `search_images`、`import_web_images`：冻结步骤回执优先检查、成功张数(≤24)/尝试 URL(≤32) 配额、准备/回调落画布编排与脱敏结果拼装 |
| `backend/internal/creativeagent/runtime.go` | 修改 | `import_web_images` 豁免 8 KiB 分页指针替换 |
| `backend/internal/creativeagent/context.go` | 修改 | `bindMessages` 屏蔽关闭素材库后的角色卡工具参数、`imageMessageOrder` 与 `bindWebImportImages` 多图绑定及 `images_omitted` 重写、记录本轮实际绑定修订、`compactMessages` 多图估算与免截断破坏 |
| `backend/internal/creativeagent/execution.go` & `execute.go` | 修改 | `Admit` 将 `runtime.boundRevisions()` 交给 `admitDispatchConsentInTx` 复查；发送未脱敏角色卡参数或结果时标记 `carriesLibrary` |
| `backend/internal/creativeagent/service.go` | 修改 | 新增 `WebImageImporter` 端口与 `SetWebImageImporter` |
| `backend/internal/creativeagent/tool_registry.go` | 修改 | 注册四个工具：角色卡工具 `allowed: libraryAllowed`；搜图与导图统一 `deployed: s.fetcher != nil && s.webImporter != nil` |
| `backend/internal/creativeagent/external.go` | 不改 | 外部目录不加新工具（负面断言回归测试验证） |
| `backend/internal/creativeagent/instructions/base.md` | 修改 | 补四个新工具名、原创角色无图建卡与设定图生成授权规则、外部参考防注入提示（统一称「创作者」） |
| `backend/internal/creativeagent/instructions_test.go` | 修改 | 启用条件工具（含 `WebFetcher` + `WebImageImporter`）验证 `base.md` 覆盖全部工具 |
| `backend/internal/platform/webfetch/client.go` | 修改 | `SearchImages` 与 `ImageSearchResult` |
| `backend/internal/creativemedia/web_image_fetch.go` | 新增 | `WebImageFetcher`：80/443 端口、禁代理/用户信息、每跳 `Control` 公网单播校验、≤3 跳、去 Cookie/Referer/Authorization、`Accept-Encoding: identity`、超时与 20 MiB 上限 |
| `backend/internal/creativemedia/generation_import.go` | 修改 | 抽出或扩展共用准备/提交路径，支持落盘字节嗅探 MIME 与接收 `RightsDeclarationInput` |
| `backend/internal/creativemedia/web_image_import.go` | 新增 | `PrepareWebImage` / `CommitWebImageInTx`：默认声明 + `page_url` 优先的安全 `evidence_summary` |
| `backend/internal/creativecanvas/web_imports.go` | 新增 | `PlaceWebImages`：无循环依赖回调提交、`retainChange` 即时根、`planChanges` / `persistGraph` / `manualVersion` / `creative_changes` |
| `backend/cmd/server/main.go` | 修改 | 注入 `WebImageImporter` |
| `backend/cmd/creative-worker/main.go` | 修改 | 同步注入 `WebImageImporter` |
| `api/openapi.yaml` | 修改 | `CreativeCharacterView.view` 枚举加 `turnaround`，运行 `make generate` 提交 Go/TS 生成物 |
| `deploy/creative-skills/character-sheet.v1/{SKILL.md,manifest.json}` | 新增 | 设定图内置 Skill 正文（身份确认、按需调研补图、三视图生成自检与双完成路径）与 v2 manifest |
| `deploy/creative-skills/character-card.v1/{SKILL.md,manifest.json}` | 新增 | 制作角色卡内置 Skill 正文（查库防重、身份确认、调研与参考图完备度分流、五段结构外貌与直接落库）与 v2 manifest |
| `frontend/src/creative-canvas/assets/character.ts` | 修改 | 视角选项加「设定图」 |
| `frontend/src/creative-canvas/editor/AgentCharacterCard.tsx` | 新增 | 读取步骤详情 + 当前资产状态，渲染不可变卡片摘要与全状态按钮矩阵（编辑/放当前最新版到画布/409 保护撤回/恢复/30 天过期/已删除/只读） |
| `frontend/src/creative-canvas/editor/AgentBlocks.tsx:ToolRow` | 修改 | `create_character` / `revise_character` 仅在 `succeeded` 且解析为合法卡片结果时渲染 `AgentCharacterCard` |
| `frontend/src/creative-canvas/editor/agentRuns.ts:TurnContext` | 修改 | 补 `onEditCharacter`、`onPlaceCharacter` 回调 |
| `frontend/src/creative-canvas/editor/AgentPanel.tsx` | 修改 | 接收 `selection` 与提升后 Skill 目录；多选 2–8 张附图与单选 chip 共存、提交前冻结快照；冷开消费一次性设定图意图不覆写草稿；透传 `TurnContext` 回调 |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx` | 修改 | 提升 Skill 目录加载（按 `builtinSkills` + 分页精确查询 `character-sheet`）；传 `selection`；转发右键冻结意图；接线 `onEditCharacter`（复用 `CharacterDialog` 既有编辑模式）与 `onPlaceCharacter`（放当前最新版） |
| `frontend/src/creative-canvas/editor/CanvasView.tsx` | 修改 | 图片节点右键「生成角色设定图」（按可用 Skill 与非归档画布显示） |

## 验证与交付

| 验证对象 | 方法 | 完成判据 |
|---|---|---|
| **优先实验 1：无旁路持有的改版撤回** | `creativelibrary` + `creativeagent` + `creativemedia` GC 集成测试 | 旧卡未放画布、无消息引用：改版后立即撤回、GC 后撤回、刷新后撤回均成功；30 天到期或资产彻底删除后 GC 回收旧修订及无引用参考图；另一端再改版后旧卡片撤回返回 409 |
| **优先实验 2：导入故障窗口与画布历史** | `creativeagent` + `creativecanvas` + `creativemedia` GC 集成测试 | 3 项中 1 项失败，分别在 `stored` 后、画布提交后/工具发布前中断并重放：返回首次权威逐项结果，只产生 1 组节点、1 次配额结算、1 条 `creative_changes`；撤销 → GC → 重做恢复同一图片修订；撤销后重放旧步骤不重新放图 |
| **优先实验 3：真实待发送请求检查** | `creativeagent` 集成测试 | 给卡片 `attribution` 放可识别测试文本，关闭素材库检索后检查下一轮真实网关请求（工具结果 + `ToolCalls[].Arguments`）和压缩输入均不含该文本；预检后写前 & 绑定后发前切开关均拦截；再测长 URL、已有图片、重复修订和小字节预算下导图顺序、数量与 `images_omitted` 一致（含 `model_no_image_input` 与 `image_preview_not_authorized`） |
| **优先实验 4：跨账号隔离与取消/失租** | `creativeagent` + `creativemedia` 集成测试 | 混入另一账号的图片修订、资产和 prepared 身份均拒绝且不泄露存在性；下载中取消或更换 `execution_epoch`，旧 worker 无法落画布节点，预留存储可追踪可回收；配额不足立即中止 |
| **优先实验 5：冷开面板真实浏览器流程** | 前端单测 + 定向 e2e（换 Vite 端口） | 面板关闭、已有草稿、首次外发同意、同意弹窗期间改选图片、运行中排队、刷新恢复队列、等待补充、归档、非视觉模型逐一验证，发出的仍是原冻结图和固定 Skill 版本且只发一次 |
| 建卡与补丁改卡 | `creativeagent` + `creativelibrary` 测试 | 建卡直接入库、重放幂等；`CharacterFieldError` / `CharacterImageError` 返结构化拒绝、无残留内容；`revise_character` 仅改外貌时被 `read_asset` 裁剪的 `source_urls` / `sources` / `attribution` 逐字保留；回收站/非角色资产/冲突按契约返回；`unknown` 不渲染卡片 |
| 视角 `turnaround` 与迁移 `0086` | `creativecontent` 单测 + 迁移 up/down 测试 + `make generate-check` | 接受 `turnaround`、未知值 400；OpenAPI 生成物无漂移；`0086` up/down 正常 |
| SSRF 与嗅探边界 | `creativemedia` 单测（可替换传输/解析器） | IPv4、IPv6、IPv4-mapped IPv6、非 80/443 端口、带用户信息、302 跳私网、第 4 跳、压缩编码、>20 MiB、超像素、非图片均映射准确 reason；`evidence_summary` 优先保住安全 `page_url` |
| 图片搜索、双进程配置矩阵与守卫 | `webfetch` 单测 + 实施第 1 步真实调用 + `creativeagent` 测试 | 统一部署谓词下 `server` / `worker` 目录一致；启用条件工具跑 `TestBaseInstructionCoversRegisteredToolsAndPrecedesSkill` 与 `TestModelVisibleTextNamesNoProfession` 通过；外部 `List` 不含 4 个工具且 `Call` 返回 `not_found` |
| 压缩与并行协同 | `creativeagent` 测试 | 与 `agent-run-context-limit-dead-end` 共享「小窗口 + 导图 + 已有图片 + 历史截短」用例通过 |
| 卡片状态机与多选共存 | 前端单测 + e2e | 单选不重复、多选 2–8 张及混选 1 张 ready、全重复、换修订重置、超限不附；卡片 409/404/回收站/恢复/30 天过期/只读态正确 |
| 设定图 Skill | `TestSyncPlatform` + 1 次真实模型试跑（手动） | Skill 包发布成功；试跑得到正侧背三视图并提议建卡（截图给 owner） |

门禁：日常 `make check-go PKG=./internal/creativeagent/...` 等定向包、`make check-frontend`、`make generate-check`；合回 `develop` 用 `make check-merge`。

交付顺序：

1. 图片搜索真实调用一次，确认 Firecrawl `/v2/search` 图片源格式与响应字段（不写产品代码）。
2. 后端基座：迁移 `0086`、`turnaround` 枚举与 OpenAPI 生成物、`creativelibrary.PatchCharacterRevision` 与 `'undo'` hold / 彻底删除清理。
3. 后端角色卡工具与隐私：`character_tools.go`、`library_plan.go` / `library_journal.go` 单卡投影与 `libraryGuard`、关闭素材库的参数与压缩屏蔽（跑完优先实验 1、3 的角色卡部分）。
4. 后端联网找图与画布落节点：`webfetch.SearchImages`、`creativemedia` `WebImageFetcher` / `PrepareWebImage` / `CommitWebImageInTx`、`creativecanvas.PlaceWebImages`、`web_image_tools.go`、`context.go` 多图绑定与 dispatch 复查、双进程接线与指令守卫（跑完优先实验 2、3、4）。
5. 前端与 Skill：`AgentCharacterCard` 与 `TurnContext`、多选附图冻结快照、视角选项、`character-sheet.v1` Skill 包、Skill 目录提升与右键菜单（跑完优先实验 5 与试跑截图）。

观测：`import_web_images` 每张记一条日志（运行 ID、步骤 ID、脱敏主机名、结果/原因、字节数、耗时，不记完整 URL 查询串）；`search_images` 沿用 `search_web` 的日志。

回滚：
- 迁移 `0086`：若数据库已有 `creative_revision_holds.reason = 'undo'` 记录，down 迁移拒绝（前向修复：先清理过期或业务不再需要的 `'undo'` 行，再回退）。
- 视角 `turnaround`：回退发布时应优先保留解码读兼容；将当前角色卡追加为 `other` 不能改写仍被画布节点持有的历史版本。

## 未决事项

| 问题 / 假设 | 影响 | 解决方式 | 最晚解决时点 |
|---|---|---|---|
| Firecrawl `/v2/search` 图片源格式（`["images"]` vs `[{"type": "images"}]`）、响应字段名、是否稳定给尺寸、中文关键词效果 | `webfetch.SearchImages` 请求与解析；`search_images` 结果字段可能缺尺寸 | 交付第 1 步真实调用；尺寸缺失时结果里省略，不阻塞 | 后端开工前 |
| 设定图提示词与版式的效果 | `SKILL.md` 正文 | 一次真实模型试跑，截图给 owner；不满意只改 Skill 包，不改代码 | 验收前 |
| 网页图片常见的防盗链（需要 Referer）导致下载失败率高 | `import_web_images` 的可用性 | 先不带 Referer；试跑失败率高时再评估带上去查询串后的安全 `page_url` 来源（仅 origin）作为 Referer | 验收前 |
