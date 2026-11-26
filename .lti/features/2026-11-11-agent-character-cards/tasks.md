# Tasks

## 1. 外部前提验证与领域基座

- [ ] 1.1 运行一次真实 Firecrawl `/v2/search` 图片搜索实验，确认请求 `sources` 形态（`["images"]` vs `[{"type": "images"}]`）与实际响应字段（`imageUrl`、`url`、`title`、`imageWidth`、`imageHeight`），记录结论供 `webfetch.SearchImages` 使用。
- [ ] 1.2 新增迁移 `0086_creative_character_undo_hold.{up,down}.sql`（扩展 `creative_revision_holds.reason` CHECK 加入 `'undo'`，down 存在 `'undo'` 行时拒绝），同步在 `creativecontent/character.go`、`api/openapi.yaml`、`frontend/src/creative-canvas/assets/character.ts` 增加 `turnaround`（「设定图」）并运行 `make generate` 提交 Go/TS 生成物；迁移 up/down、`creativecontent` 视角单测与 `make generate-check` 全绿。
- [ ] 1.3 在 `creativelibrary/character.go` 与 `assets.go` 实现 `PatchCharacterRevision`（锁内读取完整当前载荷合并显式补丁字段、共用 `saveCharacterRevisionInTx`、`!reused` 时同事务写入 30 天 `'undo'` 持有根、回执附归一 `character` 摘要与 `previous_content_revision_id`/`undo_expires_at`）及彻底删除角色卡资产时清理对应 `'undo'` 持有根；完成**优先实验 1**（无旁路持有旧版立即/GC 后/刷新后撤回、30 天到期与彻底删除后 GC 回收、并发改版 409）集成测试全绿。

## 2. 助手角色卡写工具与素材库隐私边界

- [ ] 2.1 在 `creativeagent`（`character_tools.go`、`library_plan.go`、`library_journal.go`、`library_tools.go`、`asset_tool_info.go`、`tool_registry.go`）接入 `create_character` 与 `revise_character`：保留内部批量/详情日志结构，统一通过 `projectCharacterToolResult` 投影单卡扁平结果，以 `errors.As` 分类并持久化 `CharacterFieldError` / `CharacterImageError` / 非角色资产映射为类型化 `structuredRefusal`，并将 `libraryGuard` 改为 `admitRunConsentInTx` 同事务复查素材库开关；验证直接入库、重放幂等、补丁保留被 `read_asset` 裁剪字段、错误/冲突/回收站/`unknown` 与预检后写前关库拦截测试全绿。
- [ ] 2.2 在 `creativeagent`（`library_tools.go`、`context.go`、`compaction.go`、`execution.go`）实现关闭素材库检索后对 `create_character` / `revise_character` 历史返回值与 `ToolCalls[].Arguments` 在普通历史和压缩输入中的双重屏蔽、回归验证 `retireCompactionsInTx` 使已有含库摘要失效，以及 `carriesLibrary` 发送末端守卫；完成**优先实验 3（角色卡金丝雀文本真实网关请求与压缩输入零泄露、绑定后发前切开关拦截）**测试全绿。

## 3. 联网搜图、受限网页导入与无循环依赖画布落节点

- [ ] 3.1 扩展 `platform/webfetch/client.go` 的 `SearchImages` 与 `creativeagent/webpage_tool.go` 的 `WebFetcher` 接口，新增 `creativemedia/web_image_fetch.go`（仅 http/https 与 80/443 端口、禁代理与用户信息、每跳 `Control` + `Unmap()` 公网单播校验、≤3 跳、剥离 Cookie/Referer/Authorization、`Accept-Encoding: identity`、15s/20 MiB 上限）与 `creativemedia/web_image_import.go` / `generation_import.go`（落盘按字节嗅探 `PrepareWebImage`、带默认权利声明和 `page_url` 优先安全 `evidence_summary` 的 `CommitWebImageInTx`）；验证 `webfetch` 录制单测与 `creativemedia` 全套 SSRF/嗅探/像素/跨账号单测全绿。
- [ ] 3.2 在 `creativecanvas/web_imports.go` 实现无循环依赖的回调式 `PlaceWebImages`（锁序操作 → 运行/同意 → 项目 → 画布 → 导入/内容，回调内 `retainChange` 写即时根，随后走 `planChanges` / `persistGraph` / `manualVersion` / `creative_changes`）；在 `creativeagent`（`web_image_tools.go`、`service.go`、`tool_registry.go`）实现 `search_images` / `import_web_images` 的冻结步骤回执优先重放、累计成功张数(≤24)/尝试 URL(≤32) 配额、取消/存储配额不足/陈旧 epoch 处理；完成**优先实验 2（部分成功故障窗口重放与撤销→GC→重做）**与**优先实验 4（跨账号隔离与取消/换 epoch）**集成测试全绿。
- [ ] 3.3 在 `creativeagent`（`runtime.go`、`context.go`、`execute.go`、`execution.go`、`instructions/base.md`、`instructions_test.go`）实现 `import_web_images` 豁免 8 KiB 分页、`imageMessageOrder` / `bindWebImportImages` 多图绑定与 `images_omitted` 重写、`runtime.boundRevisions()` 交由 `admitDispatchConsentInTx` 复查、`compactMessages` 多图估算，并在 `cmd/server/main.go` 与 `cmd/creative-worker/main.go` 同步注入 `WebImageImporter`；完成**优先实验 3（导图长 URL/预算/重复修订/`model_no_image_input` 与 `image_preview_not_authorized` 双省略原因）**、与 `agent-run-context-limit-dead-end` 共享压缩回归用例、双进程配置矩阵、启用条件工具的指令守卫与 `external.go` 外部 MCP 负面断言测试全绿。

## 4. 前端角色卡卡片与画布多选附图

- [ ] 4.1 新增 `frontend/src/creative-canvas/editor/AgentCharacterCard.tsx` 并接入 `AgentBlocks.tsx`、`agentRuns.ts`（`TurnContext`）、`WorkspacePage.tsx`（复用 `CharacterDialog` 既有编辑模式）：仅在步骤 `succeeded` 且解析为合法卡片结果（非 `unknown`）时渲染不可变摘要，按当前资产状态控制按钮矩阵（「放到画布」放当前最新版、新建撤回带卡片 `revision` 409 保护、改版撤回 30 天过期/409、回收站/恢复/已删除/只读态）；通过前端单测验证全部状态转换。
- [ ] 4.2 在 `WorkspacePage.tsx` 与 `AgentPanel.tsx` 传入完整 `selection`，实现多选 2–8 张 ready 图片（含混选 1 张 ready、全重复、超限提示、换修订/换会话重置）与 `agent-scene-mention` 单选待选 chip 共存，并在能力检查、首次 `EgressNotice` 和 `AgentQueue` 入队前统一冻结单份提交快照；通过前端单测验证去重、冻结快照与非视觉模型行为。

## 5. 设定图模板 Skill、右键入口与验收

- [ ] 5.1 新增 `deploy/creative-skills/character-sheet.v1/{manifest.json,SKILL.md}`（v2 manifest 与右键只生成 / 原创无图建卡等 `applied` 双完成路径），在 `WorkspacePage.tsx`、`AgentPanel.tsx`、`CanvasView.tsx` 提升 Skill 目录加载（按 `builtinSkills` + 分页精确查 `character-sheet`）并实现图片节点右键「生成角色设定图」冷开面板一次性冻结意图发送（不覆写草稿）；通过 `TestSyncPlatform`、前端单测与**优先实验 5（冷开面板/草稿保留/首次同意弹窗/改选图片/排队与刷新恢复/等待补充/归档/非视觉模型）**浏览器验证。
- [ ] 5.2 完成真实 Firecrawl 搜图与真实模型设定图试跑（截图交 owner 确认），按 proposal 三个主场景跑定向端到端与影响面检查，为 `/lti-verify` 准备完整验证证据。
