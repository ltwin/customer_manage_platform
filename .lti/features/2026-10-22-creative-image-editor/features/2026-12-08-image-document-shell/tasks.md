# Tasks

<!-- 原计划 16 项编号任务，复测追加 8 项见第 10 节。原计划按 mode:relay-fullstack 拆为两轨接力（已全量吸收 EURI-8 异构红队评审 B1–B6、R1–R12、N1–N2）：
- Stage 1（[track: backend]，组 1–5，任务 1.1–5.2，共 9 项）：完成迁移、底座、A2 崩溃可恢复分块/清单/GC、四类暂存形态 × 五个入口作用域隔离与 320 MiB 导出/写回/过时、OpenAPI/make generate 与 PG17 集成回放，推送 STAGE1_SHA；
- Stage 2（[track: frontend]，组 6–9，任务 6.1–9.2，共 7 项）：基于 STAGE1_SHA（含最新 schema.d.ts）完成依赖与 Vite 8 生产包配置、2D 静态守卫、共享暗房控件、原生 WGSL 非阻塞内核与真实池字节动态预算器、OPFS 多标签隔离/整份恢复差集同步/本人撤销、暗房布局 01 工作台与画布集成、真实 Go 生产包 WASM 与双浏览器 60 FPS / 104MP 恢复验收，推送 CANDIDATE_SHA。 -->

## 1. 迁移、底座扩展与内容门禁（`[track: backend]`）

- [x] 1.1 数据库迁移 `0090_creative_image_document` 与回滚链测试：`0090_creative_image_document.{up,down}.sql` 扩展 `creative_contents_kind_check` 加 `'layered_image'` 并建立 A2 6 张表（`creative_image_tiles` 含 `WHERE state IN ('verifying','ready')` 部分唯一索引、`creative_image_tile_uploads` 含 `execution_epoch`/`staging_version`/`blob_id`、`creative_image_manifests`、`creative_image_manifest_tiles`、`creative_image_document_manifests` 外键 `ON DELETE CASCADE` 联结 `creative_document_revisions`、`creative_image_document_previews` 外键 `ON DELETE CASCADE` 联结 `creative_documents`），`down` 迁移带内容、分块与仅存未完成上传的非空拒绝回滚守卫；新增 `creative_image_document_migration_test.go` 并更新 `creative_graph_migration_test.go`、`creative_library_migration_test.go` 及共享 `rollbackSceneToolTaskTrigger`（`creative_scene_tool_task_trigger_migration_test.go` 先退 `0090`）。完成判据：`make check-go PKG="./internal/platform/store/..."` 通过，空库回滚重升与三类非空拒绝回滚全绿。
- [x] 1.2 `creativecontent` 门禁与 `creativedocument.PersistHook`：先写单测确认直接 `Validate`/`WriteAndRetain` 提交 `layered_image` 被拒，且新建、普通命令、纯 `rename`、仅 `meta` 的 `restore_units` 与整份 `restore` 均在 `insertRefs` 后触发 `PersistHook`（含 hook 故意报错断言文档头/修订/引用/回执整事务回滚及同 `operation_id` 幂等重放），再修改 `creativecontent/content.go` 与 `creativedocument/{registry,document,command}.go`。完成判据：`make check-go PKG="./internal/creativecontent/... ./internal/creativedocument/..."` 通过，零破坏既有文档类型测试。

## 2. A2 分块查缺、锁外崩溃可恢复上传、清单与票据读取（`[track: backend]`）

- [x] 2.1 `LTI1` 24 B 固定头跨语言向量、崩溃可恢复上传服务与读票据缓存：先在 `backend/internal/creativeimagedoc/tile_verify_test.go` 与共享固定向量测试中覆盖 LE 编码、CRC-32 覆盖前 20 B、含头 `≤ 2 MiB` 上限、宽高/实长不符、zip 炸弹超 `raw_len`、单流耗尽与 Adler-32 核验、压缩流尾随字节拒绝、SHA-256 错、透明 `alpha=0` 隐藏 RGB 保留；实现 `tile_verify.go` 与 `tiles.go`：`POST /image-tiles/lookup`（256 项，统一存活判据）、`POST /image-tiles/uploads`（短事务预留并写 `created` + 锁外 `InitMultipart`/`AuthorizePart` 落 `creative-v2/<account>/staging/tile-<id>/payload` + 短事务写 `uploading`，失败即 `AbortMultipart` 并退预留；临期仍有效块续租直接返 `ready`，已过有效期未扫块原子退活再重传）、`POST /image-tiles/uploads/complete`（以服务端 `ListParts` 为准，支持 `CompleteMultipart`/`PublishVerified` 后崩溃由 `StatCurrent` 与 `execution_epoch` 恢复、并发同哈希单一计费、终态重放返首次 `tile_id`、结算后锁外 `DeleteExact` 清理 staging）、`POST /image-tiles/read-tickets` + `GET /image-tiles/{tile_id}`（`LockCreativeRead` + `creative_blob_read_pins` 续 pin，`Cache-Control: private, max-age=<remaining_ticket_seconds>`，到期 `no-store` / 拒绝）。完成判据：单测与崩溃/三窗口收敛/票据缓存测试全绿。
- [x] 2.2 A2 不可变分块清单构建与批量读取：实现 `backend/internal/creativeimagedoc/manifests.go`（`POST /image-manifests` 支持整表与 `base_manifest_id` + 增量 `put`/`remove` 补丁，同时支持 `tile_edge` 512 默认与 256 协议校验，在 `LockCreativeWrite` 下按统一存活判据校验并续租全部 `tile_id`、槽位 `≤ 4096`、计算确定性 `m2_<sha256>` 幂等落表；`POST /image-manifests/batch-get` 供跨标签根哈希差集同步）。完成判据：跨账号 404、`deleting`/过期块拒绝、256/512 边缘尺寸校验、同内容幂等同一 `m2_` ID 测试通过。

## 3. 图像文档类型端口、命令、恢复与每版持有（`[track: backend]`）

- [x] 3.1 快照模型、命令应用、恢复与双进程注册：实现 `backend/internal/creativeimagedoc/{model,ops,restore,view,type}.go`（`layered_image` ↔ `core.layered_image`，`Empty` 冻结 `source_origin` 并将 `initial_content_revision_id` 纳入修订 1 `Snapshot.Refs` 防首导前被 GC 回收；分离画布可见矩形 I8 上限与图层逻辑像素边界；校验 27 混合模式 + 组 `pass_through` + 7 档颜色标记 + `opacity`/`fill_opacity` + 位置/全部锁定 + 前向 `mask` 面与 `layer:<id>:mask` 单元；实现 9 项操作 `add_layers`/`update_layers`/`reparent_layers`/`duplicate_layers`/`remove_layers`/`merge_layers`/`set_layer_pixels`/`set_layer_mask`/`resize_canvas`、`RestoreTouched`/`RestoreUnits`、`PersistHook.AfterPersist` 写齐每版持有边、`View` 按单元裁剪、`Summary` 附尺寸/层数/预览指针）；在 `cmd/server/main.go` 与 `cmd/creative-worker/main.go` 导入注册。完成判据：表驱动测试覆盖全部不变量、409 单元冲突、413 40,960 槽位/512 KiB 上限、裁外像素负偏移保留/删除及纯 `rename`/恢复均完整写入持有边。

## 4. GC 闭环、PG17 40,960 槽位回放与 `320 MiB` 导出/写回/过时（`[track: backend]`）

- [x] 4.1 强制 PG17 集成回放先行 + GC 持有谓词接入（严守先回放验证再放行物理删除）：先在 `backend/internal/creativeimagedoc/gc_replay_test.go` 编写基于 `storetest.NewURL(t)` 的 8 组完整 PG17 集成测试（① 并发同哈希单次入账与终态重放；② 批内第 2 项初始化失败、`CompleteMultipart` 后断开、`PublishVerified` 后断开与清理失败重试的远端对象与双余额对账；③ 临期 5 分钟窗、过期未扫窗、GC 已标记三窗口下 `lookup`/`create`/`complete` 统一收敛；④ 暂存 TTL 与提交竞争及 409 回滚保旧持有；⑤ 通过公开写入创建真实密集旧版 `k ≥ 2`，验证 20 层 + 20 蒙版 `512` 边长 `10,240` 槽与 `256` 边长 `40,960` 槽双夹具恢复双向 `EXCEPT ALL` 零差含错根负例；⑥ 进出回收站保配额与两份共享分块文档先后 `purge` 后单次释放归零；⑦ `DeleteCurrent` 失败重试不重复扣配额；⑧ 过期 `created`/`uploading`/`verifying` 分块上传对账清扫归还 `reserved_bytes`），再修改 `creativemedia/gc.go`（`blobHolders` 增补 A2 3 条存活谓词、`markUnheldBlobs` 纳入无持有未入账 `verifying` 块并同步 `creative_image_tiles.state`、`finishBlobDeletion` 同步 `'deleted'`、新增 `expireImageTileUploads`）与 `creativereference/projection.go`（`LiveOwnerCondition` 补 `creative_image_document_previews`）。完成判据：全部 8 组 PG17 回放与 `creativemedia` 既有 GC 测试全绿。
- [x] 4.2 四类暂存形态 × 五个入口作用域隔离、`320 MiB` 推广、单调预览、写回原节点与多类型 `ExportFreshness`：修改 `creativestaging/staging.go`（新增冻结 `rendered_revision`/尺寸/MIME 的 `ImageExportTarget` 与冻结 `rendered_revision` 的 `ImagePreviewTarget`，按 Owner 方案 A 4×5 矩阵收紧 `Lock` 与 `LockSceneExport`——无作用域三键全缺为普通与旧场景共用兼容池且严禁 `LockImageExport`/`LockImagePreview` 消费，具名三类严格互斥）、`creativemedia/{model,service,candidates}.go`（`Target.validate` 三作用域严格互斥、`320 MiB` 图像导出上限与 `50 MiB` 预览上限、`Capabilities` 字段与 `AdoptCandidate` 防护，核验 `worker.go` 与 `probeMaxBytes`）、`creativecanvas/{scene_exports,image_edit,node_view,service}.go`（多类型 `ExportFreshness` 注册表 + `SetExportFreshness` 兼容 + `fillBasedOn` 按来源类型分批分发、`ImageExportBasedOn` 记录已采用图片 `content_revision_id` 与冻结输出参数、`SceneExportOf` 排斥 `layered_image`、`PlaceImageExportInTx`、`WritebackImageExportInTx` 校验 `source_origin` 并在单次图变更内于 `planChanges` 前完成 `based_on`/版本/`fitMediaSize`/`editGraph.expandGroups()`、可选 `based_on_source_type` 换出同省）；实现 `creativeimagedoc/{preview,exports,fingerprint}.go`（单调预览条件 upsert 与消费同事务保连续持有，导出核验已验证媒体真实宽高与 MIME）并在 `cmd/server/main.go` 注册 `layered_image` `Freshness`。完成判据：PG17 测试严格按 `design.md` 4×5 矩阵覆盖四类候选喂入全部 5 个入口（无作用域通用暂存仅 `Lock`/`LockSceneExport` 放行、具名三类严格互斥）、声明 `320 MiB + 1 B` 前拒与已预留后异步失败退预留、两轮乱序导出/预览、单调预览旧删新活、`purge` 释放、落新节点、连续两次写回（含嵌套组与撤销）、来源外部替换冲突保同 `upload_id` 改存新节点、过时态切换与 `creativeagent` `SceneExportOf` 零回归。

## 5. OpenAPI、手写路由注册与 Stage 1 后端总验（`[track: backend]`）

- [x] 5.1 OpenAPI 扩展、代码生成与手写 `httpapi` 路由：更新 `api/openapi.yaml` 新增全部 9 个分块/清单/预览/导出端点及 schema（扩展 `CreativeDocument`、`CreativeActionAddNode.type_key`、`CreativeUploadTarget`、`CreativeMediaCapabilities`、`CreativeCanvasNode`），运行 `make generate` 提交 `api.gen.go`、`tool_schemas.gen.go`（核对 `readCanvas` 等只读模型 diff）与 `frontend/src/api/schema.d.ts`；在 `httpapi/{creative_documents,creative_image_docs,router}.go` 显式手写注册全部路由与错误码映射，并编写 HTTP 契约测试（断言真实业务成功、服务层错误文案及分块 `Cache-Control` 票据边界，避免落入 `NoRoute` 404）。完成判据：`make generate-check` 通过且全部新端点 HTTP 测试全绿。
- [x] 5.2 Stage 1 后端双进程构建、复杂度与全包门禁收口（推送 `STAGE1_SHA`）：先复核当前 `origin/develop` 最新迁移号及 `canvas-collaboration-versioning` C2 现状，再执行 `cd backend && go build ./cmd/server ./cmd/creative-worker`、`make generate-check` 及 `make check-go`（或带引号多包 `make check-go PKG="./internal/creativeimagedoc/... ./internal/creativedocument/... ./internal/creativecontent/... ./internal/creativemedia/... ./internal/creativestaging/... ./internal/creativereference/... ./internal/creativecanvas/... ./internal/creativeagent/... ./internal/platform/store/... ./internal/platform/httpapi/..."`，含 `lint-go-complexity` 0 issues）。完成判据：全部后端单测、PG17 集成测试、双进程构建、`generate-check` 与复杂度门禁全绿且工作树干净，提交并推送 `STAGE1_SHA` 交棒 `[track: frontend]`。

## 6. 前端依赖、Vite 8 生产包配置、2D 静态守卫与共享暗房控件（`[track: frontend]`）

- [x] 6.1 依赖锁定、Vite 8 Worker/WASM 配置、NOTICE 与独立 2D 静态守卫：安装并锁定 `fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`、`@webgpu/types`（同步提交 `frontend/package-lock.json`），更新 `NOTICE`（含包级及 MozJPEG/libwebp codec 许可）、`frontend/tsconfig.app.json`（保留 `erasableSyntaxOnly` / `verbatimModuleSyntax` 并分离 Worker 与 DOM 类型）与 `frontend/vite.config.ts`（显式配置 `worker: { format: 'es' }` 与可静态解析 `.wasm` 资产，保障 `webui-sync` + `go:embed`）；新增 `frontend/scripts/creative-image-shading.test.ts`（AST 校验静态/动态导入与标识：`createShaderModule`/`*.wgsl` 仅在 `creative-image/engine/**`，禁 `creative-image/**` 引入 `three`/`@react-three/*`，除窄范围 `creative-image/engine/webgl2Preview.ts` 外禁 WebGL，禁 `engine/**` 与 `workers/**` 引入 `react`/Canvas2D/`Date.now()`/`new Date()`），保持 `frontend/scripts/creative-scene-shading.test.ts` 零修改。完成判据：Node `v24.12.0` 下 `make test-frontend` 与 `cd frontend && npm run lint && npx tsc -b` 全绿（含守卫负向自测）。
- [x] 6.2 无损抽离共享暗房控件 `DarkroomSelect` / `SplitHandle`：迁移至 `frontend/src/creative-canvas/components/{DarkroomSelect,SplitHandle}.{tsx,css}`，在 portal 弹层直接挂共享样式类并保持单一 `openCount`，原 `frontend/src/creative-scene/components/` 保留薄重导出与 `DarkroomSelect.css` 兼容入口。完成判据：`make test-frontend`（含 `creative-scene-workspace-shell.test.ts`）零回归且验证新面板 portal 样式与快捷键暂停/恢复。

## 7. 原生 WebGPU WGSL 非阻塞 2D 内核、真实池字节预算器与多 Worker 池（`[track: frontend]`）

- [x] 7.1 硬件画像探测、真实池字节三档预算器、只读 WebGL2 预览与 `1–8` 并行 Worker 池：实现 `frontend/src/creative-image/engine/{profile,device,webgl2Preview}.ts`（读取 `adapter.limits`/`adapter.info`/`hardwareConcurrency`/`deviceMemory`，按需申请高 `requiredLimits` 并保底 `8192 / ≤ 16 / 256 MiB`，以实际纹理+mip+`belowCache`+隔离组+缓冲总字节硬控三档 `Low 192 MiB / Standard 256–384 MiB / High 768 MiB–1.5 GiB`、本地手动档位 `auto|low|high`、`deviceEpoch` 递增与连续掉帧/`device.lost` 自动安全降档及 `webgl2Preview.ts` 只读兜底）及 `workers/{pool,tileWorker,exportWorker}.ts`（`LTI1` 24 B 头跨语言向量编解码、直通 `deflate`、SHA-256、按 `(account_id, document_id, tab_session_id, operation_id, tile_key)` 隔离且短开短关 `SyncAccessHandle` 的 OPFS 脏砖 + 按账号隔离的干净砖本地热缓存、单条 ACK 背压 PNG 早停/显式铺底 JPEG/魔数+MIME+扩展名核验 WebP 编码含非 SIMD 回退与异常终止回收）；编写 `frontend/scripts/creative-image-engine.test.ts` 覆盖三档字节硬控、降档/代次丢弃、跨语言 `LTI1` 向量与异常样本。完成判据：单测与静态守卫全绿。
- [x] 7.2 原生 WGSL 27 混合模式合成器、非阻塞视口金字塔、`belowCache`、跨 mip 失效与分条导出：实现 `engine/shaders/*.wgsl`、`engine/compositor.ts`（沿用 4 采样纹理 Compute 管线；冷开预览首帧 + 常驻视口合成金字塔 + 粗级 mip 零阻塞首绘；交互帧零 `onSubmittedWorkDone` 与零同步 `await fetch`；多 Worker 按距中心优先异步贴换并按 `(deviceEpoch, revisionEpoch, manifestRootID)` 丢弃旧回包；`belowCache`；移动/隐藏/修改按旧新矩形并集与滤波邻域跨 mip 精准失效 + scissor 重绘；穿透/隔离组；文档绝对像素中心确定性溶解哈希；自由变换 GPU 实时预览与跨 `512` 块零差重采样）与 `engine/export.ts`（最大 `4096×64` 条带 256 B 对齐读回、单条 ACK 背压横向合并、冻结输出尺寸/格式/铺底/质量、超 `320 MiB` 早停与编码器 OOM 销毁回收）。完成判据：单测与真实 GPU 验证跨块变换及跨 mip 失效均达 `maxAbsDiff === 0`。

## 8. 文档状态层、OPFS 多标签隔离、本人撤销与整份恢复同步（`[track: frontend]`）

- [x] 8.1 会话同步、outbox、本人撤销、历史与空闲单调预览：实现 `frontend/src/creative-image/api.ts` 与 `state/{session,apply,undo,history,keymap}.ts`（StrictMode 延迟清理等待在途 OPFS flush 与命令回执；从 `source_origin` 建档后的幂等首导与中断续导；按 `(account_id, document_id, tab_session_id, operation_id)` 隔离 OPFS 脏砖且仅 ACK 清理本操作；单在途 outbox 含参数 409 重放与像素 409 另存「未合并的改动」；基于本会话确认修订集合 `own` 与单元期望修订的本人撤销且像素撤销切旧根零重传；静默心跳 SSE + 分页 `since_revision` 升序收敛，遇到 `"*"`/`reset_required`/`> 200` 单元走单次全量快照，普通增量处理 `removed_units` 并按 `≤ 200` 分批拉单元与根哈希差集读清单，空闲心跳零引用漂移；分组历史预览与整份恢复；冻结 `rendered_revision` 的空闲单调预览上传并用回执刷新卡片；统一键位表与可达替代快捷键）；编写 `frontend/scripts/creative-image-session.test.ts` 覆盖全恢复 `"*"`、批量增删、双标签 OPFS 隔离、StrictMode、`device.lost` 保存中恢复与空心跳保稳。完成判据：`make test-frontend` 全绿。

## 9. 暗房工作台（布局 `01`）、画布集成与生产包 / 真实 GPU 总验收（`[track: frontend]`）

- [x] 9.1 全屏暗房工作台（锁定布局 `01`）与画布集成：实现 `frontend/src/creative-image/{ImageEditor.tsx,image.css}` 及 `ui/`（40px 顶栏含性能档位设置/历史抽屉/0 图层禁用 `--primary` 导出按钮、36px 动态工具选项栏、左侧工具轨仅含 `I1` 真实工具且 `< 1200px` 保留 `36px` 与右侧坞/`AgentPanel` 互斥收纳稳守 `viewportWidth ≥ 520px`、右侧属性与图层坞含 27 模式 `DarkroomSelect` / `opacity` & `fill_opacity` / 7 档颜色标记 / 位置与全部锁定 / 新建图层含中性色对话框 / 置入图片本机·资产库·画布复制语义 / 移动·自由变换·裁切双路径交互、空文档引导态、骨架态、WebGPU 诊断页与 `device.lost` 恢复横幅、导出弹窗含 PNG/显式铺底 JPEG/魔数核验 WebP/可信基线写回态与降分辨率·JPEG·WebP `104MP` 恢复操作）；接入 `WorkspacePage.tsx`（`React.lazy`、`editingImage` 快捷键隔离、`AgentPanel` 停靠让位）、`CanvasView.tsx`（创建菜单、「在编辑器中精修」入口、卡片预览图、`based_on_state` + `based_on_source_type` 差异文案）、`outbox.ts`、`KindIcon.tsx`、`NodeOutline.tsx`、`outline.ts`、`nodeKind.ts`。完成判据：`make test-frontend`（含 1440/1280/1024 布局、拖手、快捷键隔离单测）全绿。
- [x] 9.2 生产包 WASM 实测、真实 GPU 性能（拆分版 `AC-7`）、`104MP` 恢复、视觉计算值与全仓只读门禁总验（推送 `CANDIDATE_SHA`）：编写并运行 `frontend/scripts/creative-image.e2e.mjs`（Node `v24.12.0`，在 `make webui-sync` 后的真实 Go 服务二进制上分别记录 Chrome Metal 与真实 Safari 独立版本）：① 冷导航画布记录网络请求确认 0 字节引擎/Worker/WASM 加载，打开编辑器实测生产包 Worker 的 JPEG 与 WebP（含非 SIMD 回退）真实编解码；② `I0` 冻结 `60MP / 10 层` 与 `67MP / 20 层` 夹具下分别记录预览首帧、冷开 `≤ 1 s`、热重开 `≤ 50 ms`、25%–200% 平移缩放稳态 `≥ 60 FPS (p95 ≤ 16.7 ms)`、多 Worker 后台高清收敛 `p95 ≤ 150 ms`；③ 验证三档真实池字节预算与手动切换、`device.lost` 自动降档与 OPFS 脏砖重建零差、无 WebGPU 诊断页 + `webgl2Preview.ts`、跨块变换与旧新并集跨 mip 失效零差；④ 验证两次无损导出解码 RGBA 零差、JPEG 显式铺底、WebP 魔数/MIME/扩展名核验、**`104MP` 高熵 PNG 早停 + 整图编码器 Worker 抛错恢复 + 导出期页面重启恢复**；⑤ `getComputedStyle` 校验 v6 token、零 `backdrop-filter`、零原生 `<select>` 与 `1440/1280/1024px` 净宽 `≥ 520px`；⑥ 在干净工作树跑绿 `.lti/config.yaml` 全部四项只读检查（`backend-check`、`frontend-check`、`frontend-test`、`generate-check`）且零新增 lint 告警。完成判据：全部实测数据与浏览器版本记录完整、四项只读门禁全绿、工作树干净，推送 `CANDIDATE_SHA` 交付 `4. 审查`。

## 10. 2026-12-10 导入体验复测改造

- [x] 10.1 首张图片确定画幅、桌面拖放、后续图片本地自由变换与原子置入、适应视口及失败重试。
- [x] 10.2 限流并行编码、上传持续补位、服务端批内四路授权与结算、进度反馈和并发回归。
- [x] 10.3 补充真实 HTTP 分块 PUT 的浏览器场景与大图样本复测，记录实测限制。后续批次见[改进清单](discovery/import-improvements.md)。
- [x] 10.4 普通置入及来源底图分批回读，先查重再压缩，限制在途批次与字节，流水处理并保留单次清单提交语义。
- [x] 10.5 补测跨批重复、混合命中、慢块与部分 PUT 失败重试，复测大图并记录性能和边界。

## 11. 上传期间本地编辑

- [x] 11.1 本地像素清单与顺序提交，首图和连续置入、移动、旋转、裁切、合并、填充全流程不等待上传。
- [x] 11.2 本地草稿、撤销重做、重试与恢复，保护修订、账号和跨标签边界。
- [x] 11.3 暂停网络并真实操作像素工具，验证恢复后的画面、文档顺序与重开结果。

## 12. 大图资源与异常退出恢复

- [x] 12.1 不可变像素按内容共享，按档位控制本地缓存，冷块按需回读，已确认和失去引用的数据安全回收。
- [x] 12.2 草稿索引原子替换、旧格式兼容、空间预警与管理，关闭原标签后安全认领、保留或放弃草稿。
- [x] 12.3 验证去重、预算、写入失败、并发认领、重开画面与大图性能。

## 13. 减少原图往返

- [x] 13.1 扩展查缺能力和可选原图入口，服务端逐块校验与有界解码，复用冻结来源、配额和回收逻辑。
- [x] 13.2 编辑器先查缺、原尺寸置入按需传源、重新核验并仅补传缺失块，保持本地编辑及草稿恢复。
- [x] 13.3 验证像素一致性、授权、并发计费、取消与重试，测量大图冷暖导入。

## 14. 可逆位图变换

- [x] 14.1 扩展可选来源契约、账号内双清单持有、像素单元恢复与显示指纹。
- [x] 14.2 置入和变换共用原始像素、适应画布与原始大小，贯通上传、草稿、撤销和破坏性编辑。
- [x] 14.3 验证缩小旋转后重开、复原、历史、上传中编辑及回归。

## 15. 断线与多标签可靠性

- [x] 15.1 断线期间保留可用像素和属性编辑，瞬时故障有界退避，联网续传和确认丢失后的原样重试。
- [x] 15.2 多步版本冲突保留本机结果，用户可将本机图层树另存至云端，保持云端画幅与已有图层。
- [x] 15.3 验证限速、失败、中断、跨标签竞争、草稿恢复与重开，记录环境边界与未验收项。

## 16. 大图交互与显存开销

- [x] 16.1 通过编辑器滚轮和变换控件复测 60MP / 10 层与 67MP / 20 层，记录呈现、重算、帧间隔和资源开销。
- [x] 16.2 减少平移缩放的无效重算和变换预览的临时资源，保留高清收敛与显存硬预算。
- [x] 16.3 同场景复测、核对画面复原及缓存失效，记录性能与范围。
- [x] 16.4 回归发现缩小预览与导出采样步长未传，统一变换和缩放采样参数，验证分条与低显存输出。

## 17. 上传期间合并图层属性与会话撤销

- [x] 17.1 合并未发出的连续图层属性，消除净变化为零的写入，保留像素、结构、锁定与已冻结请求的顺序边界。
- [x] 17.2 会话内按操作逐步撤销、重做，跨会话只恢复待同步结果，不恢复撤销或重做步骤。
- [x] 17.3 验证百次移动、草稿写入、重开、丢回执重试、多端推进与浏览器回归。

## 18. 连续像素编辑的同步与撤销

- [x] 18.1 合并同一图层尚未发送的连续像素替换，只发布最终显示结果及必要来源，保留结构、复合操作、显式前置条件和冻结请求边界。
- [x] 18.2 本机会话逐步撤销重做，已发布结果复用清单，未发布结果成为当前编辑时才同步。草稿不恢复历史，释放无引用的中间像素。
- [x] 18.3 验证实际上传数量、结果一致性、草稿恢复、冲突和丢回执等场景。

## 19. 本地连续撤销与云端防抖自动同步

- [x] 19.1 未发布像素和已确认历史都支持连续撤销、重做和分支编辑，保留单元版本校验、冻结请求与跨标签冲突保护。
- [x] 19.2 在线可合并编辑在最后一次变化后 800 毫秒或首个待同步变化后 10 秒触发，结构操作和离开编辑器及时提交，本地草稿独立落盘。
- [x] 19.3 验证保存状态、请求数量、净零变化、慢网回执、断线恢复与重新打开后的画面。

## 20. 自由变换按需生成完整像素

- [x] 20.1 确认时记录原图、偏移和绝对变换，在视口实时显示结果，支持连续调整与会话撤销。
- [x] 20.2 保存和破坏性像素操作按需生成精确分块。已记录的草稿可在刷新后从本地或已发布的原图继续生成。
- [x] 20.3 对比同图确认延迟、完整像素计算次数、发布分块和导出图像，回归冷缓存、撤销重做和草稿接管。

## 21. 变换参数云端同步

- [x] 21.1 版本持有、兼容读取、写保护和导出过时判断。
- [x] 21.2 自由变换、变换置入、重开及精确合成共用持久化参数。
- [x] 21.3 验证零结果分块上传、跨标签与历史、裁切合并和导出像素。

## 22. 素材库与画布节点渐进式置入

- [x] 22.1 先显示选中修订的低清图，按原图尺寸摆放；原图就绪后保留变换，确认时仅提交完整像素来源。
- [x] 22.2 验证在途取消、重试以及双窗口移入与清空回收站，核对有无其他引用的结果、文档重开和直接导入的导出像素。

## 23. 高分辨率透明 PNG 置入

- [x] 23.1 普通非隔行 RGBA8 PNG 使用受限条带解码，校验透明像素、完整摘要与原图结尾，沿用冻结修订和分块回退。
- [x] 23.2 在原文件和分块共享限速的条件下测量冷置入到保存、上行字节、浏览器与 API 进程 RSS，核对重开导出及摘要不一致时的行为。

## 24. 无损透明 WebP 导入穿刺

- [x] 24.1 使用同源照片与密集透明渐变，对照客户端分块、增量原图解码和 Go 整图解码，记录冷保存时间、实际上行和进程 RSS。
- [x] 24.2 从已保存修订读回全部源分块，对照半透明及隐藏 RGB，验证摘要失败回退，并记录高分辨率原图路径的启用结论。

## 25. 独立图片 Worker 资源验证

- [x] 25.1 在独立容器限制内存和 CPU，复测 45.9MP、60MP 和 10240² 上限无损 WebP 的源像素摘要、并发吞吐与进程峰值。
- [x] 25.2 验证截断、摘要不符、取消、内存不足及新进程重放，记录启用决定。

## 26. 扩展大图 PNG 与浏览器像素预检

- [x] 26.1 支持 RGB、灰度、灰度带 alpha 的非隔行 8 位 PNG，覆盖五种过滤、跨带、透明色键和不支持布局回退。
- [x] 26.2 用限速真实接口核验首次保存、分阶段 CPU 和内存峰值、持久化分块、重开与导出。
- [x] 26.3 实测 Safari 解码差异，按 GPU 设备验证直通像素，失败时跳过原图上行，保留全图校验。

## 27. 工作台交互验收反馈

- [x] 27.1 统一置入与再次变换的控制点、约束键、方向指针和确认取消，验证旋转后的锚点与缩放视图。
- [x] 27.2 重开裁切时展示保留像素，区分比例与尺寸，提供构图参考线、遮罩与精确恢复。用浏览器实际像素验证保留与删除两条路径。
- [x] 27.3 移动工具按可见像素命中并显示选中亮边，验证透明穿透、图层组、锁定、拖动取消与导出隔离。
