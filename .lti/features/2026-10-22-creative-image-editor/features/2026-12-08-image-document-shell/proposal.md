---
risk:
  factors:
    - data-migration
    - concurrency
    - perf-sensitive
    - broad-impact
behavior: changed
reads:
  - creative/documents
  - creative/canvas
  - creative/scene
decisionsPending: false
---
# 本次交付：8K 分层图像文档底座、非阻塞原生 WGSL 合成核与暗房工作台（I1 `image-document-shell`）

## Why

本 Change 是已激活父 Epic `creative-image-editor`（UID `ecd775a0-4409-41a0-b1ac-5b558a54c3bc`，**批准基线 `design v5`**（增加可逆图层变换），`policy: serial`，`state: active`）的 **Stage 2 串行子项（`I1`）**，前置 Stage 1 技术穿刺子项 `I0 · image-editor-spike`（UID `5bb555d6-4c99-4557-a813-a4a007660c70`）已终验结案并合入 `origin/develop`。

按照父 Epic v5 `roadmap.md` 与 `design.md`，`I1` 负责落地整个分层图像编辑器的**最小完整垂直闭环与桌面级非阻塞渲染底座**，把 `I0` 已实测定案的核心架构转为可投入日常后期与后续 `I2`–`I5` 平滑叠加的生产代码：

1. **8K 级持久化与 GC 安全闭环**：落地 A2 专用不可变分块清单表（默认 `512` 边长并协议支持 `256` 边长、直通 `deflate`、账号内去重）与每版持有边，守住 `creativedocument` 的 `512 KiB` 快照与 `4096` 单元上限；先经 PG17 集成回放验证带蒙版 40,960 槽位级恢复与两份共享分块文档逐一 `purge` 单次释放额度，再放行物理对象删除。
2. **桌面级非阻塞原生 WebGPU 合成内核与动态硬件预算**：根治 `I0` 穿刺中同步 `await fetch` / 每帧 `onSubmittedWorkDone` 与写死 `192 MiB` 导致的平移掉帧，以常驻视口合成金字塔 + 粗级 mip 零阻塞首绘 + `belowCache` + 跨 mip 精准失效 + 多 Worker 池（`1–8`）后台贴换 + 三档硬件自适应显存/并发预算及手动性能档位，兑现 60MP/67MP 平移缩放稳态 `≥ 60 FPS (p95 ≤ 16.7 ms)`。
3. **全屏暗房工作台与画布双向闭环**：落地锁定主定稿布局 `01` 的全屏暗房编辑器（与共享 `AgentPanel` 共存、`< 1200px` 保留 `36px` 工具轨、空闲画布零加载光栅引擎）、27 种混合模式与图层树编辑、自由变换与裁切双路径、静默保存/历史/本人撤销/多标签同步，以及 `320 MiB` 作用域大导出、落新节点/连续写回来源节点、`based_on` 过时检测与 `104MP` 超限/编码器 OOM 恢复闭环。

## What Changes

第 5 批在原有分块协议上增补可选的原图传输。首图本地编辑不等待上传，云端复用同账号可读的冻结修订。仅当服务端切块与浏览器像素完全一致才采用。未命中时自动补传，原有命令、历史和计费单位不变。

第 6 批为缩放与旋转保留可恢复的原始像素。置入、重新变换均可选适应画布与原始大小。增加源图持有和传输开销，验证跨修订、离线草稿和破坏性编辑边界。

### 交付的父 Epic v5 目标契约（通过 `lti epic bind --deliver` 绑定，正文见父 Epic `contracts.md`，不在此复制）

- `architecture: 图像文档模块`
- `data: 图像文档`
- `data: 像素分块`
- `api: 图像文档命令`
- `api: 上传像素分块`
- `api: 导出图像文档`
- `patterns: 图像编辑器分块着色`
- `data: 导出图来源`（保留既有场景语义不变，落地 `### 图像文档分支`）

> 注：以上 8 项共享契约归档时由 `lti close` 自动合入 `.lti/contracts/`；父 Epic `design.md` 中列出的术语（`glossary` 不属于上述 8 项自动合并键）在 Epic 阶段或归档后按单独术语同步流程补入 `.lti/contracts/glossary.md`。

### 后端交付（`[track: backend]` · `backend/internal/creativeimagedoc/` 及平台挂载点）

1. **数据库迁移 `0090_creative_image_document.{up,down}.sql`**：
   - 扩展 `creative_contents_kind_check` 增加 `'layered_image'`（`creative_assets_kind_check` 不变，图像文档不入资产库）；
   - 新增 A2 专表：`creative_image_tiles`（含部分唯一索引 `WHERE state IN ('verifying','ready')` 支撑并发同哈希单次入账及删除态后重传）、`creative_image_tile_uploads`（含 `execution_epoch`、`staging_version`、`blob_id` 支撑崩溃对账恢复与配额预留）、`creative_image_manifests`（内容寻址不可变清单 `m2_<sha256>`）、`creative_image_manifest_tiles`（行优先槽位，允许负坐标）、`creative_image_document_manifests`（每版持有边，外键 `ON DELETE CASCADE` 联结 `creative_document_revisions`）及 `creative_image_document_previews`（单调修订预览指针，外键 `ON DELETE CASCADE` 联结 `creative_documents`）。
2. **通用底座与共享内容门禁**：
   - `creativecontent` 将 `layered_image` 加入 `restrictedKinds` 并补 `Payload.LayeredImage` 校验分支（仅 `WriteDocumentAndRetain` 可写，≤ 512 KiB）；
   - `creativedocument` 新增文档无关的可选接口 `PersistHook`（与既有 `RestoreHook` 对称），确保所有写入路径（含新建、普通命令、纯 `rename`、仅 `meta` 单元恢复与整份 `restore`）在 `creative_document_revisions` 落库后、提交前同事务建立完整的每版 A2 持有边。
3. **新包 `backend/internal/creativeimagedoc/` 与双进程注册**：
   - 注册文档类型 `type_key = "layered_image"` ↔ 节点 `core.layered_image`，在 `backend/cmd/server` 与 `backend/cmd/creative-worker` 双进程导入；从 `core.image` 创建文档时在修订 1 冻结 `source_origin` 并将 `initial_content_revision_id` 纳入修订 1 的 `Snapshot.Refs` 受 GC 保护，避免首导未完成前原图被回收；
   - 完整实现快照 schema 校验（画布可见矩形受 I8 `≤ 20000` 单边 / `≤ 10240×10240` 像素约束，与图层逻辑像素边界分离；27 种混合模式 + 组 `pass_through`；7 档受控颜色标记；`opacity` / `fill_opacity`；位置/全部锁定；并前向校验 `mask` 面与 `layer:<id>:mask` 单元以支撑带蒙版 40,960 槽位级历史恢复）、命令应用（`add_layers`、`update_layers`、`reparent_layers`、`duplicate_layers`、`remove_layers`、`merge_layers`、`set_layer_pixels`、`set_layer_mask`、`resize_canvas`）、单元裁剪读取、按单元/整份恢复与卡片摘要；
   - 实现 A2 分块批量查缺（最高 256 哈希/批）、锁外 I/O + 代次可恢复的分块作用域直传暂存创建（落入既有 `creative-v2/<account>/staging/` 生命周期前缀，借用 `versionedfs` 单分片签名 URL 兼容 `local` 与 `oss`）、同步完成校验（以服务端 `ListParts` 为准，校验含 24 B `LTI1` 固定头在内的 `≤ 2 MiB` 上限、声明实长、流式限容 `zlib` 解压与 EOF 尾随字节拒绝、直通像素 SHA-256 与透明 RGB 保留；并发同哈希单次计费并退还重复预留；完成后 `DeleteExact` 清理已结算暂存对象）、统一 `lookup`/`create`/`complete`/`manifests`/`commands` 存活判据与临期块续租/原子退活、批量不可变清单构建与读取，以及遵循现行媒体流缓存策略（`Cache-Control: private, max-age=<remaining_ticket_seconds>`，到期 `no-store`）的批量读取票据与不可变二进制流读取（持 `LockCreativeRead` + `creative_blob_read_pins` 读 pin）；
   - 接入 `creativemedia/gc.go`（`blobHolders` 增补 A2 存活边/未过期暂存块/在途上传，同步更新 `creative_image_tiles.state`，回收无持有未入账 `verifying` 块并清扫过期 `created`/`uploading`/`verifying` 分块上传释放预留）与 `creativereference/projection.go`（`LiveOwnerCondition` 增补 `creative_image_document_previews`）。
4. **320 MiB 作用域大导出推广、单调预览、写回原节点与多类型过时检测**：
   - 在 `creativemedia` 与 `creativestaging` 全链路推广 `ImageExportTarget`（`320 MiB` 上限，冻结 `canvas_id` / `document_id` / `document_node_id` / `rendered_revision` / `output_width` / `output_height` / `expected_mime`，独立校验 `320 MiB + 1 B` 触发 `ErrSizeLimit` 并清空暂存预留）与 `ImagePreviewTarget`（`50 MiB` 上限，冻结 `document_id` / `rendered_revision`）；按 Owner 2026-12-08 方案 A 裁决明确「4 类真实暂存形态 × 5 个消费入口」边界——三键全缺（`{"kind":"staged"}`）作为普通画布上传与旧场景导出共用兼容池（兼容 `.lti/contracts/api.md:1130`，仅 `Lock` 与 `LockSceneExport` 可消费，严禁 `LockImageExport`/`LockImagePreview` 消费），具名 `scene_export` / `image_export` / `image_preview` 三类严格互斥（并收紧 `AdoptCandidate` 与 `Target.validate` 互斥守卫）；在 `GET /creative/media-capabilities` 公开大导出与像素上限；
   - 实现 `POST /api/v1/creative/documents/{id}/image-preview`（单调 `rendered_revision` 严格递增条件替换，同事务完成换入与暂存消费保持连续持有、迟到候选用完即丢，不推进文档修订号、不循环触发预览）；
   - 实现 `POST /api/v1/creative/documents/{id}/image-exports`：冻结输出宽高/格式/质量/铺底色并核验已验证媒体的实际宽高与 MIME；支持落成画布新 `core.image` 节点（含 `based_on` 图像文档分支与 `expandGroups`）及写回来源 `core.image` 节点（锁内比对文档冻结的 `source_origin` 画布/节点、重验来源内容修订与节点数据版本，同一次图变更内写入 `based_on`、可撤销版本、`fitMediaSize` 与 `expandGroups`，返回新基线支持连续写回；冲突时不消费暂存候选以便沿同一 `upload_id` 改存新节点；同步核实当前 `origin/develop` 上 `canvas-collaboration-versioning` C2 尚未合入，沿用现行签名）；
   - 将 `creativecanvas.ExportFreshness` 推广为按 `type_key` 分发的多类型端口（保留 `SetExportFreshness` 兼容层，同步修复 `fillBasedOn` 按来源类型分批分发），注册 `creativeimagedoc.Freshness` 计算确定性合成指纹，画布节点视图在 `based_on` 生效时返回 `based_on_state` 与可选 `based_on_source_type`（内容换出时同时省略，且 `SceneExportOf` 严禁命中 `layered_image`）；
   - 更新 `api/openapi.yaml`（沿用既有 `CreativeUploadTarget` 等命名）、运行 `make generate` 提交 Go/TS 生成物（含 `creative-tool-schema-gen` 更新 `readCanvas` 等只读模型），并在 `httpapi` 手写注册全部新路由；严守 `.golangci-complexity.yml` 增量复杂度门禁。

### 前端交付（`[track: frontend]` · `frontend/src/creative-image/` 及画布集成）

1. **依赖、Vite 8 生产包配置与 2D 专属静态守卫**：
   - 安装并锁定商用安全依赖 `fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`（同步提交 `package-lock.json` 并在 `NOTICE` 记录包级与 MozJPEG/libwebp 编解码器许可）及开发类型 `@webgpu/types`；在 `vite.config.ts` 显式配置 `worker: { format: 'es' }` 与可静态解析 `.wasm` 资产，在 `webui-sync` 后的真实 Go 服务中验证生产包编码与零 SPA fallback 误回 HTML；
   - 新增 `frontend/scripts/creative-image-shading.test.ts`（自动纳入 `make test-frontend`）：限定 `createShaderModule` 与 `*.wgsl` 仅存在于 `creative-image/engine/**`，禁止 `creative-image/**` 引入 `three`/`@react-three/*`，除窄范围只读预览模块 `creative-image/engine/webgl2Preview.ts` 外禁止 `WebGL`，禁止 `engine/**` 与 `workers/**` 引入 `react`、Canvas2D `getContext('2d')` 或 `Date.now()`/`new Date()`；原 `frontend/scripts/creative-scene-shading.test.ts` 保持零改动。
2. **无 UI 耦合的原生 WebGPU WGSL Compute 非阻塞 2D 光栅内核与动态性能预算器**：
   - 硬件画像探测（`adapter.limits`、`adapter.info`、`hardwareConcurrency`、可用时 `deviceMemory`）+ 自适应 `requiredLimits` 申请（高配可达 `16384` / `44–48`，`I1` 维持已验证的 4 采样纹理 Compute 管线并在 `8192` / `≤ 16` / `256 MiB` 默认底线可运行，不强造额外 44/48 纹理特化着色器）；
   - 三档动态显存与多 Worker 池预算（按纹理/mip/`belowCache`/隔离组临时纹理/在途缓冲**实际池字节总额**硬限：`Low: 192 MiB / 1–2 Workers`、`Standard: 256–384 MiB / 2–4 Workers`、`High: 768 MiB–1.5 GiB / 4–8 Workers + 宽预取环`）+ 本地持久化手动性能档位（`自动（推荐）/ 省内存 / 高性能`）+ 连续掉帧 / `device.lost` 自动降档与 OPFS 脏砖无损重建（按 `deviceEpoch` 丢弃旧代次回包）；无 WebGPU 时展示明确环境诊断页（由 `webgl2Preview.ts` 提供只读预览）；
   - 冷开首帧优先呈现已存预览图（标明粗图，不计为高清收敛）并并发流式建金字塔；常驻视口合成金字塔 + 粗级 mip 零阻塞先行渲染（交互帧零 `onSubmittedWorkDone`、零同步 `await fetch`）+ 多 Worker 池后台异步解码贴换高清砖 + `belowCache` + 跨 mip/旧新矩形并集与上层依赖精准失效及 scissor 局部重绘；
   - 27 种 Photoshop 混合模式（含文档绝对像素坐标确定性溶解）+ 穿透/隔离图层组 + `opacity`/`fill_opacity` + 自由变换 GPU 实时预览与跨块零差重采样 + 裁切/画布尺寸（保留/删除裁外像素双路径）+ 最大 `4096×64` 256 B 对齐分条回读导出（单条 ACK 背压、横向子条按行合并、PNG 增量字节早停、JPEG 透明背景显式铺底确认、WebP 魔数与 MIME/扩展名强核验，区分并完整验证 Worker 异常/OOM 与页面重启两类 `104MP` 超限恢复路径）。
3. **文档状态层、多标签同步与全屏暗房外壳（布局 `01`）**：
   - StrictMode 安全共享会话（`attach`/`detach` 延迟清理，待在途 OPFS 落盘与命令回执完成后才销毁）；OPFS 脏砖按 `(account_id, document_id, tab_session_id, operation_id, tile_key)` 隔离且短开短关 `SyncAccessHandle` 防双标签锁冲突，同时在按账号隔离的本地缓存保留分块加速热重开（登出/切账号清空）；多 Worker 池后台异步 outbox 提交、本人撤销栈（按本会话确认修订号与单元期望修订判定，跳过他方含另一标签推进的单元并明示写入者）、静默心跳 SSE + 分页 `since_revision` 升序差集同步（正确处理整份恢复 `"*"` / `reset_required` 全量重读、`removed_units` 清理与 `≤ 200` 单元分批拉取、同修订引用保稳）、分组历史版本抽屉（只读预览 + 整份恢复）、空闲单调修订预览图上传（用回执刷新当前画布卡片摘要）；
   - 无损抽取共享暗房控件 `DarkroomSelect` / `SplitHandle`（保留原路径重导出与测试拦截 CSS URL，在 portal 菜单挂共享样式类防后代选择器失效），按锁定主定稿布局 `01` 与 `DESIGN.md` v6 `.cc-workspace` token 构建全屏工作台（零玻璃模糊、零原生 `<select>`），严格遵守三档宽度与 `< 1200px` 保留 `36px` 工具轨互斥收纳协议（稳守 `viewportWidth ≥ 520px`）；左侧工具轨仅呈现 `I1` 真实工具（移动 `V`、自由变换入口、裁切 `C`、抓手 `H`、缩放 `Z`），绝不放 Phase 2 或未实现占位图标；覆盖空白 0 图层引导态、新建图层对话框（7 档颜色标记 + 中性色填充）、置入图片（本机/资产库/画布节点复制语义）、导出弹窗及所有普通标签可点击按钮与初始候选键表；
   - 画布集成：创建菜单新增图像文档、`core.image` 节点「图片编辑」菜单新增「在编辑器中精修」、`core.layered_image` 懒加载入口（空闲画布零加载引擎/Worker/WASM 网络请求）、画布卡片预览图、`based_on_state` + `based_on_source_type` 差异过时角标与共享 `AgentPanel` 停靠让位。

### 明确不在 `I1` 范围（严守 Epic v2 分期，避免扩 Scope）

- `I2`：矩形/椭圆/套索选区、蒙版编辑 UI 与剪贴蒙版 UI、透明度/像素锁定 UI、油漆桶与渐变；
- `I3`：GPU Compute 画笔引擎、橡皮擦、吸管、加深/减淡与前/背景色块；
- `I4`：5 种常规调整图层 UI 与属性面板；
- `I5`：AI Native 助手工具、独立 `creative_image_jobs`、沙箱 `paint` 协议、`run-changes` 及空文档「让助手起草底图」入口；
- Phase 2：`.abr`、智能选区、生成式填充、钢笔、文字、高级变形、滤镜/液化、修复、图层样式/混合颜色带、PSD 读写。

## Acceptance Criteria

- **AC-I1-1（画布新建、从图片打开、中断续导与暗房布局 `01`）**：
  - **WHEN** 摄影师在画布创建菜单新建空白图像文档，**THEN** 同事务生成 `type_key = "layered_image"` 文档（修订 1、0 图层）与 `core.layered_image` 节点；冷导航空闲画布零请求 `creative-image` 引擎、Worker 或 WASM 资产；打开进入符合 `DESIGN.md` v6 与锁定布局 `01` 的全屏编辑器（零玻璃模糊、零原生 `<select>`，`1440 / 1280 / 1024px` 下 `viewportWidth ≥ 520px` 且 `< 1200px` 保留 `36px` 工具轨，与共享 `AgentPanel` 互斥收纳正常，画布快捷键被完整隔离），顶栏「导出」按钮禁用，视口展示「置入图片 / 新建空白图层」引导。
  - **WHEN** 摄影师从已有 `core.image` 节点的「图片编辑」菜单选「在编辑器中精修」，**THEN** 同事务创建在修订 1 冻结 `source_origin` 并由 `creative_document_content_refs` 持有 `initial_content_revision_id` 的图像文档；客户端经方向校正与转 8 位 sRGB 后以 `512` 网格直通 `deflate` 切块幂等提交底图（位置锁定）；若首导中断后重开（即使原节点已换版）可按冻结修订续导或重试，保存后重开与另标签打开完全一致。
- **AC-I1-2（A2 外置清单、崩溃/临期收敛、PG17 40,960 槽位恢复与三时点 GC 闭环）**：
  - **WHEN** 在 PostgreSQL 17 集成测试中重放全套并发、崩溃与生命周期场景（同哈希并发首传单次入账释放重复预留、批内第 2 项初始化失败/`CompleteMultipart` 后崩溃/`PublishVerified` 后崩溃/清理失败重试的远端对象与 `reserved_bytes`/`stored_bytes` 双余额对账、临期 5 分钟窗/过期未扫/GC 已标记三窗口下 `lookup`/`create`/`complete` 统一收敛、暂存 TTL 与提交竞争、`409` 回滚保旧持有、以公开写入建立真实密集修订 `k ≥ 2` 的 20 层 + 20 蒙版默认 `512` 边长 `10,240` 槽与 `256` 边长 `40,960` 槽双夹具恢复双向 `EXCEPT ALL` 零差含错根负例、进出回收站保配额与两份共享分块文档先后 `purge` 单次释放归零、删除失败重试、`created`/`uploading`/`verifying` 过期上传清扫及跨语言 `LTI1` 向量与尾随字节拒绝），**THEN** 8192² 20 层 + 20 蒙版根快照远低于 `512 KiB` 且单元数 `≤ 4096`；全部恢复与 GC 断言通过；`GET /image-tiles/{tile_id}` 遵守剩余票据时长 `Cache-Control: private, max-age=<remaining>` 且到期返回 `no-store` / 拒绝。
- **AC-I1-3（图层树、27 种混合模式、中性色图层、置入、变换与裁切双路径）**：
  - **WHEN** 摄影师在编辑器中新建透明/中性色图层（如柔光 + 勾选「填充中性色」生成 50% 灰且画面视觉不变、同账号内单份分块去重）、创建穿透/隔离图层组、调整 27 种混合模式 / `opacity` / `fill_opacity` / 7 档颜色标记 / 位置与全部锁定、置入图片（本机/资产库/画布节点，删除原资产不影响文档）、执行移动/复制/合并、自由变换（缩放/旋转 GPU 实时预览 + 确认后跨块重采样零接缝误差 `maxAbsDiff === 0`），**THEN** 所有操作经同一原生 WebGPU WGSL Compute 管线渲染且普通标签均具可点击入口与初始候选键表。
  - **WHEN** 摄影师执行裁切或改画布尺寸并关闭「删除裁剪的像素」（产生负偏移与跨裁切边像素），保存、关闭重开后再扩大画布，**THEN** 裁外像素完整显回；开启「删除裁剪的像素」并保存重开后裁外像素持久化清除；画布可见矩形严格受 I8 约束而图层逻辑边界受独立上限保护。
- **AC-I1-4（静默保存、多标签 OPFS 隔离、本人撤销、历史版本与整份恢复跨标签同步）**：
  - **WHEN** 摄影师在两个标签页打开同一文档并分别执行属性编辑、同格像素编辑、超 200 单元批量变更、整份恢复（`changed_units = ["*"]`）与静默空闲心跳，**THEN** OPFS 脏砖按 `(account_id, document_id, tab_session_id, operation_id)` 隔离零覆盖零句柄锁冲突；另一标签页通过分页 `since_revision` 升序收敛，遇到 `"*"` / `reset_required` / `> 200` 单元走单次全量重读，普通增量正确处理 `removed_units` 并按 `≤ 200` 单元分批拉取，空闲心跳零引用漂移零 GPU 重绘；属性并发 409 可重放，像素并发 409 以服务端为准并将本地改动另存为新图层「未合并的改动」；StrictMode 双挂载与保存中 `detach` 不丢未完成提交。
  - **WHEN** 摄影师按 `Cmd+Z` 撤销或打开历史版本列表，**THEN** 撤销按本会话已确认修订号与单元期望修订仅撤销本人操作（被他方或另一标签推进的单元自动跳过并明示写入者，像素撤销零重传直接切旧清单根）；历史列表按写入者与时间窗分组、支持只读预览与整份恢复。
- **AC-I1-5（单调预览、`320 MiB` 四类暂存形态 × 五个入口作用域隔离、连续写回、`based_on` 过时与 `104MP` 恢复）**：
  - **WHEN** 在 PG17 中验证 4 类真实暂存形态（① 无作用域通用暂存 `{"kind":"staged"}`、② 具名 `scene_export`、③ 具名 `image_export`、④ 具名 `image_preview`）分别喂给 5 个消费入口（`Lock` / `LockSceneExport` / `LockImageExport` / `LockImagePreview` / `AdoptCandidate`），以及 `50 MiB` / `320 MiB` / `320 MiB + 1 B`（含声明前拒与已预留后失败归零）与两轮乱序完成导出/预览，**THEN** 严格符合 `design.md` 4×5 矩阵：无作用域通用暂存仅允许 `Lock` 与 `LockSceneExport`（兼容 `.lti/contracts/api.md:1130`）且严禁 `LockImageExport`/`LockImagePreview` 消费（`AdoptCandidate` 维持既有规则）；具名 `scene_export`、`image_export`、`image_preview` 三类严格互斥，任何跨类或参数不匹配消费均被拒绝且原候选保持 `pending`；单调预览严格递增替换且新预览存活、旧预览与 `purge` 后均被 GC 回收；迟到旧导出无法以新修订号标为 `current`。
  - **WHEN** 摄影师导出为画布新节点或连续两次写回来源图片节点，**THEN** 按最大 `4096×64` 条带单条 ACK 背压回读并经生产包 Worker 编码（在 `webui-sync` 后真实 Go 服务验证 PNG 无质量滑块 / JPEG 透明显式铺底 / WebP 魔数+MIME+扩展名核验含非 SIMD 回退），同一快照与参数两次无损导出解码 RGBA 逐像素 `maxAbsDiff === 0`；冻结输出宽高/参数写入 `based_on`（`content_revision_id` 取已采用图片）并按来源类型经多类型 `ExportFreshness` 切换 `current`/`stale`/`unavailable`（换出节点内容同时省略两只读字段且 `SceneExportOf` 不误判）；连续写回校验 `source_origin`、同变更完成 `based_on`/版本/`fitMediaSize`/`expandGroups`、刷新基线；来源被外部修改时拒绝覆盖并保留同 `upload_id` 候选支持改存新节点；非图片节点打开或来源节点被删/外部替换时写回置灰明示原因。
  - **WHEN** 验证 `104MP` 高熵 PNG 超 `320 MiB`（增量字节早停）、整图编码器内存不足 Worker 抛错，以及导出中页面重启两类恢复场景，**THEN** 前者立即销毁临时 Worker/纹理/暂存、释放预留并保留当前修订与 OPFS 脏砖，提供降低输出分辨率 / 显式铺底 JPEG / 受支持 WebP 重试，绝不静默缩图降质；后者由 OPFS 恢复未提交脏砖并由服务端 GC 到期回收预留。
- **AC-I1-6（拆分版 `AC-7` 桌面级非阻塞性能、动态硬件分级、手动档位与设备恢复）**：
  - **WHEN** 在参考设备（`Mac16,8 M4 Pro / 24 GiB`，记录 Chrome Metal 与真实 Safari 独立版本）运行 `I0` 冻结的 `60MP / 10 层` 与 `67MP / 20 层` 真实原片夹具（25%–200% 平移缩放），**THEN** 交互渲染路径零 `onSubmittedWorkDone` 停顿与零同步 `await fetch` 换砖，以预览首帧/常驻视口合成金字塔 + 粗级 mip 零阻塞首绘，稳态交互帧率 **`≥ 60 FPS`（`p95 ≤ 16.7 ms`）**，冷首次可见 **`≤ 1 s`**，热重开 **`≤ 50 ms`**；多 Worker 池后台高清贴换（本机/热缓存）收敛 **`p95 ≤ 150 ms`**；底层移动/隐藏/修改触发旧新矩形并集与跨 mip 精准失效（与全量参照 `maxAbsDiff === 0`）。
  - **WHEN** 在编辑器设置切换「性能与显存档位（自动 / 省内存 / 高性能）」、在默认 `8192 / ≤ 16` 与高配 `requiredLimits` 下运行、或模拟 `device.lost` 与无 WebGPU 环境，**THEN** 三档预算按实际 GPU 池总字节（`192 MiB` / `256–384 MiB` / `768 MiB–1.5 GiB`）生效并持久化至本机；`device.lost` 自动安全降档、丢弃旧 `deviceEpoch` 回包、展示顶部恢复横幅、从清单根 + OPFS 脏砖重建后像素 `maxAbsDiff === 0`；无 WebGPU 展示明确环境诊断页（由 `webgl2Preview.ts` 提供只读预览）。
- **AC-I1-7（门禁、复杂性与静态守卫全绿）**：
  - **WHEN** 在干净工作树运行 `.lti/config.yaml` 四项只读检查（`backend-check` 含 `lint-go-complexity`、`frontend-check`、`frontend-test` 含新增 `creative-image-shading.test.ts`、`generate-check`）以及后端 `make check-go` / `cmd/server` 与 `cmd/creative-worker` 构建与 PG17 集成测试，**THEN** 全部通过且无新增前端 lint 告警、无违背 `.golangci-complexity.yml` 复杂度阈值、`creative-scene-shading.test.ts` 原规则零修改。

## Impact

- **后端代码与迁移**：
  - 新建包：`backend/internal/creativeimagedoc/`（文档类型端口、A2 分块/清单/持有、同步防炸弹校验与崩溃恢复、导出与合成指纹、`Freshness`、单调预览及 PG17 集成测试）；
  - 修改既有包：`backend/internal/creativecontent/`（`restrictedKinds` + `Payload.LayeredImage`）、`backend/internal/creativedocument/`（可选 `PersistHook`）、`backend/internal/creativemedia/`（`320 MiB` 作用域上限、`Capabilities`、目标互斥、GC `blobHolders` + `verifying` 块与过期分块上传清扫 + `creative_image_tiles` 状态同步）、`backend/internal/creativestaging/`（`ImageExportTarget`、`ImagePreviewTarget`、收紧 `Lock` 与 `LockSceneExport` 隔离）、`backend/internal/creativereference/`（`LiveOwnerCondition` 补预览表）、`backend/internal/creativecanvas/`（多类型 `ExportFreshness` 端口与 `fillBasedOn` 分发、`ImageExportBasedOn`、写回来源节点事务与 `expandGroups`、`Node.BasedOnSourceType`）、`backend/internal/platform/httpapi/`（手写路由与错误映射）、`backend/cmd/server/main.go`、`backend/cmd/creative-worker/main.go`；
  - 数据库迁移与测试：`backend/internal/platform/store/migrations/0090_creative_image_document.{up,down}.sql` 及回滚链测试更新。
- **契约与生成物**：
  - `api/openapi.yaml` 及 `make generate` 生成物（`backend/internal/platform/httpapi/api.gen.go`、`backend/internal/creativecanvas/tool_schemas.gen.go`、`frontend/src/api/schema.d.ts`）；
  - 交付父 Epic v5 全部 8 项共享契约（归档时由 `lti close` 自动合入 `.lti/contracts/`）；
  - 新增 Living Spec 能力 `creative/image`。
- **前端代码与测试**：
  - 新建目录：`frontend/src/creative-image/`（`engine/` 含独立 `webgl2Preview.ts`、`workers/`、`state/`、`ui/`、`api.ts`、`ImageEditor.tsx`）；
  - 抽取共享暗房控件：`frontend/src/creative-canvas/components/{DarkroomSelect,SplitHandle}.*`（保留 `creative-scene/components/` 重导出与 CSS URL 兼容）；
  - 画布集成：`WorkspacePage.tsx`、`CanvasView.tsx`、`outbox.ts`、`KindIcon.tsx`、`NodeOutline.tsx`、`outline.ts`、`nodeKind.ts`、`workspace.css`；
  - 新增静态守卫、单测与生产包 E2E：`frontend/scripts/creative-image-shading.test.ts`、`creative-image-*.test.ts`、`creative-image.e2e.mjs`；
  - 依赖更新：`frontend/package.json`、`frontend/package-lock.json`（`fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`、`@webgpu/types`）、`frontend/tsconfig.app.json`、`frontend/vite.config.ts`、`NOTICE`。

## Risk Notes

1. **数据迁移与回滚链**：迁移 `0090` 接在 `0089_creative_scene_jobs_tool_task_terminal_trigger` 之后；一旦库内存在 `layered_image` 内容、分块或未完成分块上传，`down` 迁移拒绝破坏性回滚并要求前向修复。需同步更新 `creative_graph_migration_test.go`、`creative_library_migration_test.go` 与 `creative_scene_tool_task_trigger_migration_test.go`（`rollbackSceneToolTaskTrigger` 被 `0088` 以下回滚链复用，须先退 `0090`）。
2. **存储/数据库崩溃边界、并发与 GC 正确性**：严禁在 `LockCreativeWrite` 账号独占锁内等待任何外部存储 I/O；分块上传、完成验证、重复获胜结算与 `staging/` 清理严格遵循「短事务登记代次与预留 → 锁外 I/O → 短事务按代次结算 → 锁外 `DeleteExact` 清理 + GC 对账兜底」；`lookup`/`create`/`complete`/`manifests`/`commands` 共用统一存活与续租/退活判据，防止临期 5 分钟窗矛盾；读端 HTTP 缓存严格不超过票据剩余秒数。
3. **跨 Epic 演进对齐（`canvas-collaboration-versioning` C2 现状）**：经开场核查当前 `origin/develop @ 0d574208`，活跃 Epic `canvas-collaboration-versioning` 仅完成 C1（`canvas-sync-stabilize`），**C2 尚未建档或合入**，`creativecanvas` 当前没有 `actor_kind`/`source_run_id`/`change_reason`/`meta_revision`。`I1` 写回来源节点直接复用现行 `creativecanvas` 事务并在 `planChanges` 前补齐 `expandGroups`；若 C2 在 `I1` 实施期间先合入 `develop`，在 `STAGE1_SHA` 与 Gate #2 合并前同步核对签名与迁移号。
4. **`tool_schemas.gen.go` 与只读模型变更**：向 `CreativeCanvasNode` 添加可选 `based_on_source_type` 与向 `CreativeActionAddNode.type_key` 添加 `core.layered_image` 后，`make generate` 会更新 `api.gen.go`、`schema.d.ts` 与 `creative-tool-schema-gen` 面向只读画布接口（`readCanvas` 等）生成的 `tool_schemas.gen.go`（手写 `edit_canvas` 描述在 `creativeagent/canvas_tools.go:163–166`）；需验证生成 diff 与 `creativeagent` 兼容读取测试。
5. **Vite 8 ES Module Worker + WASM 与 `go:embed` 生产包验证**：`@jsquash/jpeg` 与 `@jsquash/webp` 的 `.wasm` 资产在 Vite 8 默认 `iife` Worker 或相对路径解析失败时可能被 SPA fallback 返回 `200 text/html`，必须配置 `worker.format: 'es'` 并在 `make webui-sync` 后的真实 Go 服务二进制上端到端验证 JPEG 与 WebP（含非 SIMD 回退）编解码。
6. **两轨接力边界（`mode:relay-fullstack`）**：本卡拆分为 `[track: backend]`（组 1–5，共 9 项，输出 `STAGE1_SHA` 含全部 Go 实现、PG17 集成测试与 `make generate` 产物 `frontend/src/api/schema.d.ts`）与 `[track: frontend]`（组 6–9，共 7 项，基于 `STAGE1_SHA` 完成引擎、工作台、静态守卫与真实浏览器/生产包验收，输出 `CANDIDATE_SHA`）。多包 `make check-go` 一律加引号传参（`PKG="..."`）或直接运行跨包 `make check-go`。
