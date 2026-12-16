# Tasks

## 1. 网关策略、时限钳位与 RunningHub 视频适配器（llmgateway）

- [x] 1.1 泛化生成策略并补齐视频提交时限与业务截止钳位（`backend/internal/platform/llmgateway/generation_image_policy.go`、`generation_runtime.go`、`generation_dispatch.go`）：提炼 `GenerationPolicy`（保留 `ImagePolicy` 兼容别名）与共享输入 Schema 辅助；新增 `videoSubmitCallLifetime = 3m`、`videoSubmitLease = 4m`；`generationAction` 携带 `deadline`，`beginGeneration` 为视频提交使用 4m 租约，`advanceGeneration` 仅对 `submit` 以业务截止钳位 `callCtx`；既有 `llmgateway` 路由/派发单测全部通过。
- [x] 1.2 抽离 RunningHub 共享传输与单一结果白名单并定义 MiniMax H3 双模型策略（`backend/internal/platform/llmgateway/generation_runninghub.go`、`generation_runninghub_video_policy.go`、`generation_billing.go`）：在 `generation_runninghub.go` 抽离共享 `doReader`（`io.Reader + contentLength`）、查询/错误/URL 校验辅助与单一真源 `RunningHubResultHosts()`（`RunningHubImageHosts()` 委托复用）；实现 `RunningHubVideoModels()`、`RunningHubVideoPolicies()`（`minimax-h3` 双模式互斥；`minimax-h3-frames` 拆分 `reference_image_min >= 1` 与 `When: nil` `reference_count <= 2` 且禁止 `aspect_ratio`）；为 `*RunningHubVideos` 声明 `ProvidesUsageEvidence() = false`。
- [x] 1.3 实现 RunningHubVideos 适配器、全量离线协议测试与低成本真机抽验（`backend/internal/platform/llmgateway/generation_runninghub_video.go`、`generation_runninghub_video_test.go`、`runninghub_video_live_test.go`）：实现全量元数据预检、≤3 路并发逐文件流式落盘验 SHA-256 与精确 `Content-Length` 上传（保证流与临时文件释放、坏文件零字节外发）、永久本地拒绝（`routeStop`）vs 瞬时未派发（`ErrNotDispatched`）vs 无 `taskId` 不确定错误（`ErrProtocol`）精确分类、15 秒提交余量守卫、线协议提示词附件编号对齐、三端点载荷翻译与 MP4 解析；离线 TLS 单测覆盖策略互斥、截止钳位、错误归类、摘要篡改零外发与联合提示词/请求体断言；新增 `RUNNINGHUB_VIDEO_LIVE=1` 门控低成本协议抽验测试；`make check-go PKG=./internal/platform/llmgateway/...` 绿灯。

## 2. 生成共享编排内核、多供应商优先级装配与助手拒绝（creativegeneration）

- [x] 2.1 提炼图像与视频共享策略注册与路由准备内核（`backend/internal/creativegeneration/policy_route.go`、`aicodewith.go`）：抽离 `policyRegistrations`、`policyParameters`（跨候选 × 跨模式聚合）与 `prepareGenerationRoute`（候选循环外单次读草稿/参考/事实；仅首个通过 `CheckDeploymentInTx` 的可用候选冻结 `frozenParameters`；备选核对 `len < 8`、部署去重、同币种与 `bytes.Equal(baseInput, candInput)` 不符跳过不毒化主候选）；`ImageRegistrations` 改调共享内核，清理重复路由代码，既有生图路由测试全部通过。
- [x] 2.2 接入视频模型注册、精确目标 Ensure、ffprobe 能力门禁与助手拒绝格式化（`backend/internal/creativegeneration/video.go`、`product.go`、`compose.go`、`agent.go`）：新增 `video.go`（`videoDeadline = 25m`、`VideoParameters()`、`VideoRegistrations`）；`Product.request` 按目标草稿 `model_key` 只读查询并仅 `Ensure` 对应模型；`Compose` 泛化 `mergePoliciesByPriority`、校验 `media.Capabilities()` 含 `video/mp4` 后以 3 分钟 HTTP 客户端与 `RunningHubResultHosts()` 装配视频模型；`AgentRefusal` 优先富文本格式化 `*creativecanvas.CharacterGenerationError`，`submitNode` 为视频模型普通校验错误返回专属文案且兼容既有裸 `ErrValidation` 语义。
- [x] 2.3 补齐装配与视频多供应商优先级故障切换集成测试（`backend/internal/creativegeneration/compose_test.go`、`video_test.go`）：更新 `compose_test.go` 凭证组合与缺失 `video/mp4` 能力断言；新增 `video_test.go` 覆盖视频注册、跨候选/多模式参数聚合、精确 `Ensure`、文生/多模态/首尾帧路由、主/备双视频供应商优先级故障切换（首候选禁用默认一致、不兼容备选跳过、每候选最多 2 次提交、单次发布）与角色卡展开诊断；`make check-go PKG=./internal/creativegeneration/...` 绿灯。

## 3. 画布角色卡开放至视频节点与助手工具同步（creativecanvas & creativeagent）

- [x] 3.1 开放角色卡连接到视频节点并补齐画布集成测试（`backend/internal/creativecanvas/character_node.go`、`character_integration_test.go`）：`acceptsCharacterReference` 放宽至 `core.image || core.video`；新增集成测试验证 `core.character → core.video` 展开、提示词追加（不含 `aliases`）、版本溯源、删卡 GC 后可读，以及连非生成节点或 `data` 输入仍被拒绝；`make check-go PKG=./internal/creativecanvas/...` 绿灯。
- [x] 3.2 同步内置助手工具描述并验证工具与外部 MCP 回归（`backend/internal/creativeagent/canvas_tools.go`）：更新 `edit_canvas` 描述覆盖视频节点角色卡连接，在 `set_node_prompt` 每个模型条目输出 `m.Description`；`make check-go PKG=./internal/creativeagent/...` 绿灯。

## 4. 前端视频参数面板重构、空节点画幅兜底与单测（frontend）

- [x] 4.1 开放前端角色卡连视频并完成参数逻辑重构与单测覆盖（`frontend/src/creative-canvas/editor/assetPlacement.ts`、`generation.ts`、`frontend/scripts/creative-generation.test.ts`）：`acceptsCharacterReference` 放行 `core.video`；`generation.ts` 重命名为 `generationParameterKeys`（含 `duration`）与 `generationSummary`，支持 `adaptive`（「自适应」，不省略 `resolution`）与 `${value}秒`，新增纯函数 `emptyNodeRatio(node, draft, catalog)`；补充 `creative-generation.test.ts` 覆盖上述逻辑、窄节点 `21:9` 最小高度兜底与 `acceptsCharacterReference('core.video')`。
- [x] 4.2 迁移 GenerationParameters、修复空节点尺寸与首尾帧角标并验证前端门禁（`frontend/src/creative-canvas/editor/GenerationParameters.tsx`、移除 `ImageParameters.tsx`、`NodeGenerationPanel.tsx`、`WorkspacePage.tsx`、`CanvasView.tsx`、`generation.css`）：重命名并扩展参数组件（`RatioGlyph` 适配 `adaptive` 虚线图标、`.cc-duration-grid` 6 列紧凑网格）；`NodeGenerationPanel.tsx` 的 `fitEmptyNode` 增加 `minHeight=100` 等比兜底并在首尾帧模式参考项展示轻量「首帧/尾帧」角标；`WorkspacePage.tsx` 与 `CanvasView.tsx` 接入 `emptyNodeRatio` 并渲染「自适应」/「随首帧」；定向 `node --test`、`npm --prefix frontend run lint` 与 `npm --prefix frontend run build` 全绿。

## 5. 运维文档与端到端实测验收（docs & verification）

- [x] 5.1 更新生成路由运维文档并完成分级验证、浏览器视检与低成本真机协议抽验（`docs/dev/creative-generation-routing.md`）：同步视频生成路由、多供应商优先级故障切换、RunningHub MiniMax H3 两轮实测基线与分层时限运维说明；串行完成受影响 Go 包测试、前端单测/构建、浏览器实测空视频节点面板样式与交互，以及 `RUNNINGHUB_VIDEO_LIVE=1` 低成本协议抽验。

## 6. TapNow 交互范式重构（单一模型 + 参数模式 Tab + 时长滑块 + 节点内参考槽位与上传）

- [x] 6.1 扩展 OpenAPI `CreativeGenerationParameter.modes` 并合并为单一 `minimax-h3` 三模式策略（`api/openapi.yaml`、`api.gen.go`、`schema.d.ts`、`llmgateway`、`creativegeneration`、`creativeagent`）：合并 `minimax-h3` 与 `minimax-h3-frames` 为单一模型（以 `generation_mode = reference | frames` 区分）；`policyParameters` 自动推导参数 `Modes`；更新 `DraftParameters`、`canvas_tools.go` 与全套后端单测/集成测试。
- [x] 6.2 实现 TapNow 前端参数弹层、时长滑块与节点内参考上传/连线交互（`generation.ts`、`GenerationParameters.tsx`、`GenerationReference.tsx`、`LibraryDrawer.tsx`、`NodeGenerationPanel.tsx`、`WorkspacePage.tsx`、`generation.css`、`creative-generation.test.ts`）：参数弹层顶部「生成方式」分段 Tab 与公共参数保留、连续时长滑块、底栏芯片显性回显模式；首尾帧模式视觉槽位（先首帧后尾帧，支持拖拽与本机上传自动建图节点连线、画布选图与资产库单帧选择）；全能参考模式 `+`/`×` 三选一浮层（从画布添加 / 从本机上传 / 从资产库选择）；补齐前端单测与 Chromium 浏览器端到端实测。
