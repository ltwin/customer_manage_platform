# Tasks

## 1. 外部前提验证与领域基座

- [x] 1.1 运行一次真实 Firecrawl `/v2/search` 图片搜索实验，确认请求 `sources` 形态（`["images"]` vs `[{"type": "images"}]`）与实际响应字段（`imageUrl`、`url`、`title`、`imageWidth`、`imageHeight`），记录结论供 `webfetch.SearchImages` 使用。
- [x] 1.2 新增迁移 `0086_creative_character_undo_hold.{up,down}.sql`（扩展 `creative_revision_holds.reason` CHECK 加入 `'undo'`，down 存在 `'undo'` 行时拒绝），同步在 `creativecontent/character.go`、`api/openapi.yaml`、`frontend/src/creative-canvas/assets/character.ts` 增加 `turnaround`（「设定图」）并运行 `make generate` 提交 Go/TS 生成物；迁移 up/down、`creativecontent` 视角单测与 `make generate-check` 全绿。
- [x] 1.3 在 `creativelibrary/character.go` 与 `assets.go` 实现 `PatchCharacterRevision`（锁内读取完整当前载荷合并显式补丁字段、共用 `saveCharacterRevisionInTx`、`!reused` 时同事务写入 30 天 `'undo'` 持有根、回执附归一 `character` 摘要与 `previous_content_revision_id`/`undo_expires_at`）及彻底删除角色卡资产时清理对应 `'undo'` 持有根；完成**优先实验 1**（无旁路持有旧版立即/GC 后/刷新后撤回、30 天到期与彻底删除后 GC 回收、并发改版 409）集成测试全绿。

## 2. 助手角色卡写工具与素材库隐私边界

- [x] 2.1 在 `creativeagent`（`character_tools.go`、`library_plan.go`、`library_journal.go`、`library_tools.go`、`asset_tool_info.go`、`tool_registry.go`）接入 `create_character` 与 `revise_character`：保留内部批量/详情日志结构，统一通过 `projectCharacterToolResult` 投影单卡扁平结果，以 `errors.As` 分类并持久化 `CharacterFieldError` / `CharacterImageError` / 非角色资产映射为类型化 `structuredRefusal`，并将 `libraryGuard` 改为 `admitRunConsentInTx` 同事务复查素材库开关；验证直接入库、重放幂等、补丁保留被 `read_asset` 裁剪字段、错误/冲突/回收站/`unknown` 与预检后写前关库拦截测试全绿。
- [x] 2.2 在 `creativeagent`（`library_tools.go`、`context.go`、`compaction.go`、`execution.go`）实现关闭素材库检索后对 `create_character` / `revise_character` 历史返回值与 `ToolCalls[].Arguments` 在普通历史和压缩输入中的双重屏蔽、回归验证 `retireCompactionsInTx` 使已有含库摘要失效，以及 `carriesLibrary` 发送末端守卫；完成**优先实验 3（角色卡金丝雀文本真实网关请求与压缩输入零泄露、绑定后发前切开关拦截）**测试全绿。

## 3. 联网搜图、受限网页导入与无循环依赖画布落节点

- [x] 3.1 扩展 `platform/webfetch/client.go` 的 `SearchImages` 与 `creativeagent/webpage_tool.go` 的 `WebFetcher` 接口，新增 `creativemedia/web_image_fetch.go`（仅 http/https 与 80/443 端口、禁代理与用户信息、每跳 `Control` + `Unmap()` 公网单播校验、≤3 跳、剥离 Cookie/Referer/Authorization、`Accept-Encoding: identity`、15s/20 MiB 上限）与 `creativemedia/web_image_import.go` / `generation_import.go`（落盘按字节嗅探 `PrepareWebImage`、带默认权利声明和 `page_url` 优先安全 `evidence_summary` 的 `CommitWebImageInTx`）；验证 `webfetch` 录制单测与 `creativemedia` 全套 SSRF/嗅探/像素/跨账号单测全绿。
- [x] 3.2 在 `creativecanvas/web_imports.go` 实现无循环依赖的回调式 `PlaceWebImages`（锁序操作 → 运行/同意 → 项目 → 画布 → 导入/内容，回调内 `retainChange` 写即时根，随后走 `planChanges` / `persistGraph` / `manualVersion` / `creative_changes`）；在 `creativeagent`（`web_image_tools.go`、`service.go`、`tool_registry.go`）实现 `search_images` / `import_web_images` 的冻结步骤回执优先重放、累计成功张数(≤24)/尝试 URL(≤32) 配额、取消/存储配额不足/陈旧 epoch 处理；完成**优先实验 2（部分成功故障窗口重放与撤销→GC→重做）**与**优先实验 4（跨账号隔离与取消/换 epoch）**集成测试全绿。
- [x] 3.3 在 `creativeagent`（`runtime.go`、`context.go`、`execute.go`、`execution.go`、`instructions/base.md`、`instructions_test.go`）实现 `import_web_images` 豁免 8 KiB 分页、`imageMessageOrder` / `bindWebImportImages` 多图绑定与 `images_omitted` 重写、`runtime.boundRevisions()` 交由 `admitDispatchConsentInTx` 复查、`compactMessages` 多图估算，并在 `cmd/server/main.go` 与 `cmd/creative-worker/main.go` 同步注入 `WebImageImporter`；完成**优先实验 3（导图长 URL/预算/重复修订/`model_no_image_input` 与 `image_preview_not_authorized` 双省略原因）**、与 `agent-run-context-limit-dead-end` 共享压缩回归用例、双进程配置矩阵、启用条件工具的指令守卫与 `external.go` 外部 MCP 负面断言测试全绿。

## 4. 前端角色卡卡片与画布多选附图

- [x] 4.1 新增 `frontend/src/creative-canvas/editor/AgentCharacterCard.tsx` 并接入 `AgentBlocks.tsx`、`agentRuns.ts`（`TurnContext`）、`WorkspacePage.tsx`（复用 `CharacterDialog` 既有编辑模式）：仅在步骤 `succeeded` 且解析为合法卡片结果（非 `unknown`）时渲染不可变摘要，按当前资产状态控制按钮矩阵（「放到画布」放当前最新版、新建撤回带卡片 `revision` 409 保护、改版撤回 30 天过期/409、回收站/恢复/已删除/只读态）；通过前端单测验证全部状态转换。
- [x] 4.2 在 `WorkspacePage.tsx` 与 `AgentPanel.tsx` 传入完整 `selection`，实现多选 2–8 张 ready 图片（含混选 1 张 ready、全重复、超限提示、换修订/换会话重置）与 `agent-scene-mention` 单选待选 chip 共存，并在能力检查、首次 `EgressNotice` 和 `AgentQueue` 入队前统一冻结单份提交快照；通过前端单测验证去重、冻结快照与非视觉模型行为。

## 5. 设定图模板 Skill、右键入口与验收

- [x] 5.1 新增 `deploy/creative-skills/character-sheet.v1/{manifest.json,SKILL.md}`（v2 manifest 与右键只生成 / 原创无图建卡等 `applied` 双完成路径），在 `WorkspacePage.tsx`、`AgentPanel.tsx`、`CanvasView.tsx` 提升 Skill 目录加载（按 `builtinSkills` + 分页精确查 `character-sheet`）并实现图片节点右键「生成角色设定图」冷开面板一次性冻结意图发送（不覆写草稿）；通过 `TestSyncPlatform`、前端单测与**优先实验 5（冷开面板/草稿保留/首次同意弹窗/改选图片/排队与刷新恢复/等待补充/归档/非视觉模型）**浏览器验证。
- [x] 5.2 完成真实 Firecrawl 搜图与真实模型设定图试跑（截图交 owner 确认），按 proposal 三个主场景跑定向端到端与影响面检查，为 `/lti-verify` 准备完整验证证据。

## 验证证据

- **外部前提与真实模型试跑（1.1 / 5.2）**：
  - Firecrawl `/v2/search` 实测（查询 `"原神 芙宁娜 立绘"`，`sources: ["images"]`）：1.31s 返回 10 条结果，确认返回字段 `imageUrl` / `url` / `title` / `imageWidth` / `imageHeight`，无 `Referer` 直接抓取 3/4 命中可用。
  - RunningHub `nano-banana-2` 设定图实测：基于 Firecrawl 检索的芙宁娜参考图生成 `2752×1536` 正侧背三视图（耗时 42.9s，纯浅灰底、无文字标注、正侧背服装与面部一致），证据截图：`/Users/samson/.gemini/antigravity/brain/1956a1b2-aeab-46a9-b5ec-7d2087eff1a4/trial-character-sheet.png`。
- **后端串行集成测试与静态门禁（`-p=1 -count=1`，真实 Postgres 容器）**：
  - `internal/platform/store`（0086 up/down 迁移及 `'undo'` 拒绝）、`internal/creativecontent`（4.996s）、`internal/creativelibrary`（12.528s + `textindex` 0.372s，含优先实验 1 与 `CharacterBrief.aliases`）、`internal/creativemedia`（29.612s，含 SSRF/字节嗅探/像素/跨账号隔离）、`internal/creativecanvas`（21.625s，含无循环依赖回调式落节点、优先实验 2、角色卡视角/`ip`/`work`/`variant` 提示词编译及 `aliases` 零泄露）、`internal/platform/httpapi`（36.034s，含 `CreativeCharacterBrief.aliases`）、`internal/creativeskill`（10.864s，含 `character-sheet.v1` 与 `character-card.v1` 代号/别名规则同步）、`internal/creativeagent`（214.548s 全包通过 + 3.730s 角色与指令复验，覆盖优先实验 2/3/4、P0-1/P0-2/P0-3 隐私竞态与脱敏、P1-3 双 worker 交错接管、`compaction_regression_test.go` 及外部 MCP 负面断言）、`cmd/server`（1.176s）、`cmd/creative-worker`（0.552s）、`internal/platform/webfetch`（0.557s）。
  - `go build ./...` 通过，`golangci-lint`（全部受影响包含 `httpapi`）`0 issues`，`make generate-check` 零漂移，`backend/internal/creativeagent/external.go` 零改动。
- **前端构建、测试与 Chromium 真实浏览器 E2E**：
  - `npm run lint`（0 errors）、`npm run build` 通过、5 个受影响前端测试套件（`agent-character-cards.test.ts`、`creative-character-views.test.ts`、`agent-context.test.ts`、`creative-agent.test.ts`、`creative-agent-blocks.test.ts`）63/63 全绿（覆盖角色卡状态矩阵、多选附图、双 Skill 契约与资产库角色卡灯箱切图）。
  - 优先实验 5 浏览器 E2E（12/12 PASS：冷开面板、草稿保留、首次外发同意、改选图片、排队与刷新恢复、等待补充、归档、非视觉模型、快捷意图刷新保草稿、目录 500 零重试循环、落画布 409 不误报、损坏回执不发非法 GET），证据截图：`pe5-multiselect-bar.png`、`pe5-nonvision-banner.png`、`pe5-character-card.png`。
  - Proposal 三个主场景浏览器 E2E（3/3 PASS：多选附图直接建卡与编辑/放到画布/撤回、补丁改版与撤回还原、右键「生成角色设定图」不自动建卡及回复「用它建卡」生成 `turnaround` 设定图角色卡）。
  - 资产库角色卡灯箱浏览器 E2E（2/2 PASS：单卡参考图 + 原始素材的 `<`/`>` 按钮、键盘左右键与右侧缩略图直跳，及多资产跨卡衔接），证据截图：`/Users/samson/.gemini/antigravity/brain/1956a1b2-aeab-46a9-b5ec-7d2087eff1a4/viewer-character-gallery.png`。
- **实测打磨与增补验证（2026-11-27 ~ 2026-11-30）**：
  - 本机开发 Fake-IP 开关（`CREATIVE_WEB_IMAGE_ALLOW_FAKE_IP` 默认关 + 非回环 `PUBLIC_BASE_URL` 启动拒检）与清洁 UA：`platform/config`、`creativemedia`、`cmd/server`、`cmd/creative-worker` 全绿。
  - RunningHub Nano Banana Pro / 2 / 2.1 的 WebP 参考图支持（`runninghub-capabilities-2` + 上传前无损 PNG / 超 10 MiB JPEG 透明转码）：`platform/llmgateway`（35.95s）、`creativegeneration`（13.91s）全绿。
  - 画布角色卡节点查看浮窗（`CharacterNodeViewer`、双击/工具条展开/右键/`Space`/`Enter` + `core.character` `maximize` 能力）、拖入角色卡乐观 `prompt_mode = unavailable` 防提示词框闪现、资产库角色卡角标（`TileFace` + `.cl-character-badge`）、画布侧边资产库「视图」下拉升级 `Picker`：`internal/creativecanvas`（21.10s）、`npm run lint`、`npm run build`、前端单测全绿。
  - 4 层网页参考图验真与逐张 `node_id` 交错图文锚定、多视角补搜、头身比锚定、人设图优先最新 `gpt-image` `sunburst`（`quality: "xhigh"` / `resolution: "4K"`）、具名角色主动查卡先问规则：`internal/creativeskill`（14.90s）、`internal/creativeagent` 10 项定向回归含 3 项小窗压缩测试（6.39s）、前端 `agent-character-cards.test.ts`（23/23 PASS）全绿。
- **变基最新 `develop`（`b71f59f2`）后复验（2026-12-01）**：
  - 解决 5 个合并冲突（`compaction.go` 思考强度 + 重绑兼容、`generation_runninghub_policy.go` 既有 4 模型 `runninghub-capabilities-2` WebP 支持与 2.5/2.6 官方渠道并存、`AgentPanel.tsx` / `agentRuns.ts` 思考强度透传、`WorkspacePage.tsx` / `generation.ts` / `outbox.ts` 统一 `supportsPromptPanel` 与组/角色卡 `unavailable`）。
  - 静态与生成门禁：`git diff --check`、`make generate-check`（零漂移）、`go build ./...`、`golangci-lint`（14 个受影响包 0 issues）、`npm run lint`（0 errors）、`npm run build` 全绿。
  - 前端 8 个受影响测试套件 116/116 PASS（0.91s）。
  - 后端串行测试（`-p=1 -count=1`）：`platform/webfetch`（1.06s）、`platform/config`（0.53s）、`cmd/server`（0.70s）、`cmd/creative-worker`（0.55s）、`creativecontent`（5.44s）、`creativeskill`（7.99s）、`creativelibrary` + `textindex`（10.84s + 0.37s）、`creativemedia`（40.51s）、`creativecanvas`（18.79s）、`creativegeneration`（15.97s）、`platform/llmgateway`（44.56s）、`platform/store`（356.48s）、`platform/httpapi`（37.71s）、`creativeagent` 50 项核心定向回归（44.88s，含角色卡写工具、隐私竞态与脱敏、联网搜图与多图绑定、小窗压缩、思考强度变基兼容、指令与外部 MCP 负面断言）全绿。


