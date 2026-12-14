# I1 `image-document-shell` 规划预检、冲突雷达与红队仲裁记录

> 核对基线：`origin/develop @ 0d574208ed66c2173fe9c6ab7437ab99258734f5`（2026-12-08，父 Epic `creative-image-editor` v2 权威基线）

## 1. 真实 `lti status --change image-document-shell --json` 冲突雷达结论

经建档绑定父 Epic v2 全部 8 项契约并声明 `design.md` 挂载点后，执行真实 `lti status --change image-document-shell --json` 读取 `data.coordination`：

- **🔴 精确契约 / Living Spec 冲突**：**`0` 项**（`contracts: []`、`specs: []`），不触发 `radar:conflict`。
- **🟡 路径 / 文件级模糊重叠（2 项，仅作实施期合并协调提示）**：
  1. `mcp-write-generate`（隶属 `creative-mcp-server`，`state: draft`）：重叠文件 `frontend/src/creative-canvas/editor/CanvasView.tsx`；无契约/Spec 冲突。
  2. `runninghub-minimax-h3-video`（独立 Change，`state: approved`）：重叠标识/文件 `core.image`、`frontend/src/creative-canvas/editor/CanvasView.tsx`、`frontend/src/creative-canvas/editor/WorkspacePage.tsx`；无契约/Spec 冲突。
- **⚪ 未检视 / 未知范围（`unknown`，如实披露，绝不虚称全工作区无冲突）**：
  - 当前工作区另有 12 个草稿/变更因未声明挂载点或父 Epic 设计变动在 `data.coordination.unknown` 列出（`scene-hdri`、`canvas-undo-own-changes`、`scene-precompile-flaky`、`scene-export-geometry-budget`、`scene-trace-export-repeat`、`scene-trace-ready-stall`、`scene-trace-viewport-memory`、`scene-probe-light-off-settle`、`scene-gi-stalls`、`scene-gi-cold-hook-error`、`creative-document-history-cleanup`、`egress-library-read-asset-withhold`）；
  - 其余未检出至当前工作区的远端/并行工作树处于 `unknown` 状态，须在 Gate #2 集成候选上重新核验 `verificationFresh === true` 与合并门禁。

## 2. 跨 Epic 现状核查（2026-12-08 `origin/develop`）

1. **`canvas-collaboration-versioning` C2 核查**：实查仓库 `.lti/features/2026-12-04-canvas-collaboration-versioning/`，目前仅 C1（`2026-12-05-canvas-sync-stabilize`）已归档合入 `develop`，C2 尚未建档或合入；`creativecanvas` 当前无 `actor_kind`/`source_run_id`/`change_reason`/`meta_revision` 字段。`I1` 写回来源节点直接采用当前 `creativecanvas` 事务签名并在 `planChanges` 前补齐 `editGraph.expandGroups()`，并在未决事项 `#2` 登记若 C2 先于 `I1` 合入则在 `STAGE1_SHA` 与 Gate #2 合并前同步核对签名与迁移号。
2. **`creative-scene-shading.test.ts` AST 守卫核查**：经逐行检查，既有场景守卫未封禁原生 WebGPU `createShaderModule` 或 `.wgsl?raw`，`I1` 无需放松原守卫，而是新增 `frontend/scripts/creative-image-shading.test.ts` 锁定 2D 原生 WGSL 独立路径边界（仅放行只读 `engine/webgl2Preview.ts`）。
3. **工具箱与依赖核查**：`frontend/package.json` 尚未安装 `fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`、`@webgpu/types`，已纳入 `I1` 任务 `6.1` 精确版本锁定、`package-lock.json` 与 `NOTICE` 登记（含包级与 MozJPEG/libwebp codec 许可）。

## 3. 异构设计红队仲裁汇总（EURI-8 · 实审 `DRAFT_SHA=dd825397157ee557b8d990021da096a4d7f59441` · 交付 `8216f6578f99ce6e7db12a77279e782de71051b2`）

评审方：`LTI Researcher & Critic`（异构模型审校），共提出 **6 项 Blocker、12 项 Risk、2 项 Nit**，经逐条对照仓库真实源码核验，**全部 20 项均为真实有效缺陷或精准收敛建议，100% 采纳并已修补入 `proposal.md`、`design.md`、`specs.md`、`tasks.md`**（0 项拒绝，0 项待 Owner 拍板分歧）：

- **B1–B6（6/6 采纳）**：① B1 收紧 `LockSceneExport` 将旧无作用域定义为 `scene_export`/`image_export`/`image_preview` 三键全缺并加 `Target.validate` 互斥及五类候选交叉测试；② B2 分块上传改「锁外 I/O + `execution_epoch` + `staging/` 前缀 + `StatCurrent` 崩溃恢复 + `DeleteExact` 结算后清理 + GC 回收无持有未入账 `verifying` 块与 `created`/`uploading`/`verifying` 上传」；③ B3 统一 `lookup`/`create`/`complete`/`manifests`/`commands` 存活判据（账号锁内对临期合法块续租、对过期未扫块原子退活）；④ B4 分块 `GET` `Cache-Control` 截顶至剩余票据秒数（到期 `no-store`），跨会话热重开由按账号隔离的本地 OPFS 干净砖缓存承载；⑤ B5 跨标签同步按分页 `since_revision` 升序折叠，遇 `"*"`/`reset_required`/`> 200` 单元走全量重读，普通增量清理 `removed_units` 并按 `≤ 200` 分批读单元；⑥ B6 修正多包 `make check-go PKG="..."` 引号语法并补双进程构建与 `generate-check`。
- **R1–R12（12/12 采纳）**：服务端以 `ListParts` 为准不依赖响应 `ETag`、补齐跨语言 `LTI1` 向量与尾随字节拒绝（R1）；明确 `512`（10,240 槽）与 `256`（40,960 槽）双夹具及真实修订 `k ≥ 2` 恢复回放（R2）；单调预览严格递增条件 upsert 与消费同事务保持连续持有及卡片摘要刷新（R3）；写回锁内核验 `source_origin`、首回/连续/重开可信基线、去掉 `ImageExportTarget` 可选 `SourceNodeID` 保同 `upload_id` 改存新节点，同变更内于 `planChanges` 前执行 `expandGroups`（R4）；`fillBasedOn` 按来源类型分批分发、`content_revision_id` 取已采用图片、换出同省两只读字段（R5）；冷开预览首帧、代次/旧新并集失效与实际池总字节硬限（R6）；单条 ACK 背压、PNG 增量早停、冻结 `output_width`/`output_height` 与 Worker 抛错/整页重启双恢复（R7）；OPFS 按 `(account_id, document_id, tab_session_id, operation_id)` 隔离防双标签锁冲突、StrictMode 延迟等待 flush、本人撤销按本会话确认修订集合判定（R8）；Vite 8 `worker: { format: 'es' }` + `webui-sync` 生产 Go 服务 WASM 实测与 codec 许可入 `NOTICE`（R9）；共享 `DarkroomSelect` portal 样式类与原 CSS URL 保留、2D 静态守卫单列 `engine/webgl2Preview.ts` 只读入口（R10）；修订 1 `Snapshot.Refs` 持有 `initial_content_revision_id` 支撑首导中断续传（R11）；上传作用域与采用端严格绑定 `rendered_revision`/尺寸/MIME 杜绝乱序误标（R12）。
- **N1–N2（2/2 采纳）**：修正 `creative-tool-schema-gen` 影响范围（`readCanvas` 等只读模型）、沿用 `CreativeUploadTarget` 原名、厘清 `glossary` 不由 8 项 `--deliver` 自动合并（N1）；锁定 4 采样纹理 Compute 管线与 `I1` 真实工具轨边界，不扩过度设计（N2）。

## Owner 裁决与后续优化备忘（2026-12-08 · EURI-7 方案 A）

- **背景**：Stage 1 后端 Builder 在 PG17 验证 `creativestaging` 过滤谓词时发现，现行 `.lti/contracts/api.md:1130` 要求兼容旧页面通用暂存项落位分镜，且 `WorkspacePage.tsx:1374` 普通画布上传发送完全相同的 `{"kind":"staged"}`（三键全缺），库内无字段可区分二者，导致原 `specs.md`「五类候选一律拒绝交叉消费」与 `design.md:221` 兼容谓词自相矛盾。
- **Owner 裁决（tao li，2026-12-08）**：**采用方案 A**，将暂存隔离明确收束为「4 类真实数据库形态 × 5 个消费入口」精确矩阵（无作用域通用暂存为普通画布上传与旧场景导出共用兼容池，严禁 `LockImageExport`/`LockImagePreview` 消费；具名 `scene_export`/`image_export`/`image_preview` 三类严格互斥）。
- **后续优化债务登记**：Owner 明确指示**记一笔、后续择机优化**——待合适窗口为普通画布上传新增显式持久化用途标记，并规划历史无标记旧场景兼容路径的下线方案，使普通上传与旧场景彻底解耦（已同步记入 `design.md` 未决事项 `#3`，不阻塞 `I1`–`I5`）。

## 2026-12-10 导入体验复测

[实拍大图基线、首图定尺寸、拖放与分批改造清单](import-improvements.md)

## 2026-12-10 · P1 导入后立即编辑与后台保存（首版范围已确认）

目标是让摄影师在导入第一张图后继续构图。沿用首图定画幅、后续置入先自由变换、确认前不上传的决定。以 `52dfafca` 为基线，建议在 I1 下分三个可独立验证的步骤推进，保持现有服务端协议。首版范围按下方补充决定执行。

### 改造前的现状和约束（52dfafca）

- 在 `frontend/src/creative-image/ImageEditor.tsx:330–367,773,1506–1558`，临时预览、忙碌状态和来源导入都锁住交互。取得远程清单后才调用 `commitOps`。当前分批版样图 227 ms 已可见、5.71 s 才保存。两者之间尚无可选中的本地图层。测量条件见[导入复测](import-improvements.md)。
- `state/session.ts:790–805,1053–1199,1413–1428` 按服务端基线和排队命令生成当前视图，命令串行发送，回执后登记本人撤销，队列非空时拒绝撤销。只解除界面锁会让后续编辑引用尚未存在的远程图层。
- `state/session.ts:397–471,920–948` 的恢复需要完整分块，重建的是已有图层的 `set_layer_pixels`。导入需要恢复 `add_layers` 和可能的 `resize_canvas`。`workers/tileWorker.ts:6` 还允许内存后备，必须区分真正落盘与仅在内存中。
- `state/importTiles.ts:17–91` 的回读、查重和上传相互等待。让编辑不受网速影响时，本地预览和交互所需的像素必须能独立于网络取得。保留上传侧两批上限和查重后再压缩。

### 建议分三步推进

1. **可恢复的导入草稿**。以账号、文档、标签会话和操作 ID 隔离。实际像素写入浏览器私有存储（OPFS），记录稳定图层 ID、首图画幅、基础单元版本、操作顺序和已确认进度。冻结来源继续按原始内容修订读取。先写内容，再提交完整标记。写入失败或只能使用内存时明确提示，保留离开保护。刷新恢复本会话，重开需识别已退出的会话，禁止接管仍活跃的标签或跨账号读取。最后一个依赖操作确认或用户明确放弃后清理对应草稿。
2. **立即编辑与顺序同步**。首图解码可预览时直接成为本地图层。已有文档在确认自由变换时建立本地图层，取消时没有上传和历史。完整分辨率的本地分块参与合成，使用真实图层顺序和透明度。后台上传复用第二批逻辑。当前视图按已确认文档、待确认命令、本地未发送操作顺序生成，每条操作只出现一次。临时资源标识只在本地使用。取得清单后，首图画幅和新增层仍为一条文档命令。依赖命令等待前序回执，依据自己的前序修订衔接，不覆盖他人改动。提交后用稳定图层 ID 接替临时资源，保留选中、视口和未确认编辑。
3. **撤销、冲突和退出**。首版同时支持移动、改名、显隐、不透明度、继续置入、现有像素工具和逐步撤销。撤销未发送的置入时取消任务、丢弃过期回调。已发出且结果不明时先用冻结的命令 ID、时间和请求体核对结果，必要时按本人撤销规则补偿。回执只确认对应操作，不能覆盖更晚的移动或让已撤销图层重新出现。冲突时保留本地副本并提示，不能自动改变他人已设置的画幅。导出、历史恢复和来源写回必须明确版本，在能生成一致快照前禁止用旧修订冒充当前画面。返回画布时由会话持有任务，关闭浏览器后只保证已落盘草稿可供重开续传，不承诺关页后网络仍在运行。

### 体验与验收建议

- 顶栏分别表达正在写入本机、已存本机并同步中、同步失败可重试和已保存。只有最新操作已经收到服务端确认才显示已保存。新的本地修改尚未落盘时，不沿用上一版的本地安全提示。
- 以同一张 45.9 MP 大图测试，建议目标是首图从拖入到能移动、后续图片从确认到能移动均不超过 1 秒。人为暂停上传 30 秒，验证可移动、显隐、继续置入和撤销；上传完成后画面与图层顺序不变，重开结果一致。另测断网刷新、磁盘不足、跨标签修改、切账号、回执丢失和迟到回执。
- 2026-12-10，用户确认第一版即支持上传期间的全部 I1 像素编辑。连续置入、旋转重采样、裁切、合并和中性色填充同批交付。执行依赖本地像素就绪，无需等待网络。为保证跨重采样和合并的精确恢复，第一版草稿保存实际像素和命令，不依赖原文件重解码。代价是更多本地磁盘占用。导出写回和历史恢复需已确认的文档修订。
