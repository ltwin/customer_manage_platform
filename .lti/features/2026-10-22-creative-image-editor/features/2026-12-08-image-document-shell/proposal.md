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

本 Change 是已激活父 Epic `creative-image-editor`（UID `ecd775a0-4409-41a0-b1ac-5b558a54c3bc`，**批准基线 `design v2`** `0d574208ed66c2173fe9c6ab7437ab99258734f5`，`policy: serial`，`state: active`）的 **Stage 2 串行子项（`I1`）**，前置 Stage 1 技术穿刺子项 `I0 · image-editor-spike`（UID `5bb555d6-4c99-4557-a813-a4a007660c70`）已终验结案并合入 `origin/develop`。

按照父 Epic v2 `roadmap.md` 与 `design.md`，`I1` 负责落地整个分层图像编辑器的**最小完整垂直闭环与桌面级非阻塞渲染底座**，把 `I0` 已实测定案的核心架构转为可投入日常后期与后续 `I2`–`I5` 平滑叠加的生产代码：

1. **8K 级持久化与 GC 安全闭环**：落地 A2 专用不可变分块清单表（默认 `512` 边长、直通 `deflate`、账号内去重）与每版持有边，守住 `creativedocument` 的 `512 KiB` 快照与 `4096` 单元上限；先经 PG17 集成回放验证带蒙版 40,960 槽位级恢复与两份共享分块文档逐一 `purge` 单次释放额度，再放行物理对象删除。
2. **桌面级非阻塞原生 WebGPU 合成内核与动态硬件预算**：根治 `I0` 穿刺中同步 `await fetch` / 每帧 `onSubmittedWorkDone` 与写死 `192 MiB` 导致的平移掉帧，以常驻视口合成金字塔 + 粗级 mip 零阻塞首绘 + `belowCache` + 跨 mip 精准失效 + 多 Worker 池（`1–8`）后台贴换 + 三档硬件自适应显存/并发预算及手动性能档位，兑现 60MP/67MP 平移缩放稳态 `≥ 60 FPS (p95 ≤ 16.7 ms)`。
3. **全屏暗房工作台与画布双向闭环**：落地锁定主定稿布局 `01` 的全屏暗房编辑器（与共享 `AgentPanel` 共存、`< 1200px` 保留 `36px` 工具轨、空闲画布零加载光栅引擎）、27 种混合模式与图层树编辑、自由变换与裁切双路径、静默保存/历史/本人撤销/多标签同步，以及 `320 MiB` 作用域大导出、落新节点/连续写回来源节点、`based_on` 过时检测与 `104MP` 超限/编码器 OOM 恢复闭环。

## What Changes

### 交付的父 Epic v2 目标契约（通过 `lti epic bind --deliver` 绑定，正文见父 Epic `contracts.md`，不在此复制）

- `architecture: 图像文档模块`（并随归档将图像编辑器术语合入 `.lti/contracts/glossary.md`）
- `data: 图像文档`
- `data: 像素分块`
- `api: 图像文档命令`
- `api: 上传像素分块`
- `api: 导出图像文档`
- `patterns: 图像编辑器分块着色`
- `data: 导出图来源`（保留既有场景语义不变，落地 `### 图像文档分支`）

### 后端交付（`[track: backend]` · `backend/internal/creativeimagedoc/` 及平台挂载点）

1. **数据库迁移 `0090_creative_image_document.{up,down}.sql`**：
   - 扩展 `creative_contents_kind_check` 增加 `'layered_image'`（`creative_assets_kind_check` 不变，图像文档不入资产库）；
   - 新增 A2 专表：`creative_image_tiles`（含部分唯一索引 `WHERE state IN ('verifying','ready')` 支撑并发同哈希单次入账及删除态后重传）、`creative_image_tile_uploads`（直传暂存与配额预留）、`creative_image_manifests`（内容寻址不可变清单 `m2_<sha256>`）、`creative_image_manifest_tiles`（行优先槽位，允许负坐标）、`creative_image_document_manifests`（每版持有边，外键 `ON DELETE CASCADE` 联结 `creative_document_revisions` 与 `creative_documents`）及 `creative_image_document_previews`（单调修订预览指针，外键 `ON DELETE CASCADE`）。
2. **通用底座与共享内容门禁**：
   - `creativecontent` 将 `layered_image` 加入 `restrictedKinds` 并补 `Payload.LayeredImage` 校验分支（仅 `WriteDocumentAndRetain` 可写，≤ 512 KiB）；
   - `creativedocument` 新增文档无关的可选接口 `PersistHook`（与既有 `RestoreHook` 对称），确保所有写入路径（含纯 `rename`、仅 `meta` 单元恢复与整份 `restore`）在 `creative_document_revisions` 落库后同事务建立完整的每版 A2 持有边。
3. **新包 `backend/internal/creativeimagedoc/` 与双进程注册**：
   - 注册文档类型 `type_key = "layered_image"` ↔ 节点 `core.layered_image`，在 `backend/cmd/server` 与 `backend/cmd/creative-worker` 双进程导入；
   - 完整实现快照 schema 校验（画布可见矩形受 I8 `≤ 20000` 单边 / `≤ 10240×10240` 像素约束，与图层逻辑像素边界分离；27 种混合模式 + 组 `pass_through`；7 档受控颜色标记；`opacity` / `fill_opacity`；位置/全部锁定；并前向校验 `mask` 面与 `layer:<id>:mask` 单元以支撑带蒙版 40,960 槽位级历史恢复）、命令应用（`add_layers`、`update_layers`、`reparent_layers`、`duplicate_layers`、`remove_layers`、`merge_layers`、`set_layer_pixels`、`set_layer_mask`、`resize_canvas`）、单元裁剪读取、按单元/整份恢复与卡片摘要；
   - 实现 A2 分块批量查缺（最高 256 哈希/批）、分块作用域直传暂存创建（借用 `versionedfs` 单分片签名 URL，支持 `local` 与 `oss`）、同步完成校验（24 B 固定头 `LTI1`、声明实长、流式限容 `zlib` 解压、直通像素 SHA-256 与透明 RGB 保留、并发同哈希单次计费并退还重复预留）、批量不可变清单构建与读取，以及批量分块读取票据与不可变二进制流读取（持 `LockCreativeRead` + 120s `creative_blob_read_pins`）；
   - 接入 `creativemedia/gc.go`（`blobHolders` 增补 A2 存活边/未过期暂存块/在途上传，且在标记删除与完成删除时同步更新 `creative_image_tiles.state`）与 `creativereference/projection.go`（`LiveOwnerCondition` 增补 `creative_image_document_previews`）。
4. **320 MiB 作用域大导出推广、单调预览、写回原节点与多类型过时检测**：
   - 在 `creativemedia` 与 `creativestaging` 全链路推广 `ImageExportTarget`（`320 MiB` 上限，独立校验 `320 MiB + 1 B` 触发 `ErrSizeLimit` 并清空暂存预留）与 `ImagePreviewTarget`（`50 MiB` 上限），隔离普通暂存 `Lock` 与 `AdoptCandidate`，保留旧无作用域场景上传仅对场景兼容；在 `GET /creative/media-capabilities` 公开作用域大导出上限；
   - 实现 `POST /api/v1/creative/documents/{id}/image-preview`（单调 `rendered_revision` 防落后覆盖，不推进文档修订号、不循环触发通知）；
   - 实现 `POST /api/v1/creative/documents/{id}/image-exports`：支持落成画布新 `core.image` 节点（含 `based_on` 图像文档分支与 `expandGroups`）及写回来源 `core.image` 节点（基于冻结来源修订与节点数据版本同事务重验，追加可撤销版本、`fitMediaSize`、`expandGroups`、返回新基线支持连续写回，冲突时不消费暂存候选以便改存新节点；同步核实当前 `origin/develop` 上 `canvas-collaboration-versioning` C2 尚未合入，采用当前真实签名并避免隐式依赖未交付列）；
   - 将 `creativecanvas.ExportFreshness` 推广为按 `type_key` 分发的多类型端口（保留 `SetExportFreshness` 兼容层），注册 `creativeimagedoc.Freshness` 计算确定性合成指纹，画布节点视图返回 `based_on_state` 与可选 `based_on_source_type`（`creativecanvas` 严禁 import `creativeimagedoc`）；
   - 更新 `api/openapi.yaml`、运行 `make generate` 提交 Go/TS 生成物，并在 `httpapi` 手写注册全部新路由；严守 `.golangci-complexity.yml` 增量复杂度门禁。

### 前端交付（`[track: frontend]` · `frontend/src/creative-image/` 及画布集成）

1. **依赖与 2D 专属静态守卫**：
   - 安装并锁定商用安全依赖 `fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`（更新 NOTICE）及开发类型 `@webgpu/types`；
   - 新增 `frontend/scripts/creative-image-shading.test.ts`（自动纳入 `make test-frontend`）：限定 `createShaderModule` 与 `*.wgsl` 仅存在于 `creative-image/engine/**`，禁止 `creative-image/**` 引入 `three`/`WebGL`，禁止 `engine/**` 与 `workers/**` 引入 `react`、Canvas2D `getContext('2d')` 或 `Date.now()`；原 `frontend/scripts/creative-scene-shading.test.ts` 保持零改动。
2. **无 UI 耦合的原生 WebGPU WGSL Compute 非阻塞 2D 光栅内核与动态性能预算器**：
   - 硬件画像探测（`adapter.limits`、`adapter.info`、`hardwareConcurrency`、可用时 `deviceMemory`）+ 自适应 `requiredLimits` 申请（高配可达 `16384` / `44–48`，同时严格在 `8192` / `≤ 16` / `256 MiB` 默认底线可运行）；
   - 三档动态显存与多 Worker 池预算（`Low: 192 MiB / 1–2 Workers`、`Standard: 256–384 MiB / 2–4 Workers`、`High: 768 MiB–1.5 GiB / 4–8 Workers + 宽预取环`）+ 本地持久化手动性能档位（`自动（推荐）/ 省内存 / 高性能`）+ 连续掉帧 / `device.lost` 自动降档与 OPFS 脏砖无损重建；无 WebGPU 时展示明确环境诊断页（WebGL2 只读预览）；
   - 常驻视口合成金字塔 + 粗级 mip 零阻塞先行渲染（交互帧零 `onSubmittedWorkDone`、零同步 `await fetch`）+ 多 Worker 池后台异步解码贴换高清砖 + `belowCache` + 跨 mip/上层依赖精准失效与 scissor 局部重绘；
   - 27 种 Photoshop 混合模式（含文档绝对像素坐标确定性溶解）+ 穿透/隔离图层组 + `opacity`/`fill_opacity` + 自由变换 GPU 实时预览与跨块零差重采样 + 裁切/画布尺寸（保留/删除裁外像素双路径）+ 最大 `4096×64` 256 B 对齐分条回读导出（PNG 无质量滑块 / JPEG 透明背景显式铺底确认 / WebP 魔数核验与 Safari 落回 PNG 显式提示，含 `104MP` 超 `320 MiB` 与编码器 OOM 完整清理及重试恢复）。
3. **文档状态层、多标签同步与全屏暗房外壳（布局 `01`）**：
   - StrictMode 安全共享会话（`attach`/`detach` 延迟清理）、OPFS 脏砖本地落盘、多 Worker 池后台异步 outbox 提交、本人撤销栈（`Cmd+Z` 仅撤销本人，跳过他方推进单元并明示写入者）、静默心跳 SSE + `since_revision` / `?units=...` / 清单根哈希差集同步与同修订引用保稳、分组历史版本抽屉（只读预览 + 整份恢复）、空闲单调修订预览图上传；
   - 抽取共享暗房控件 `DarkroomSelect` / `SplitHandle`（原路径保留重导出防破坏 `creative-scene`），按锁定主定稿布局 `01` 与 `DESIGN.md` v6 `.cc-workspace` token 构建全屏工作台（零玻璃模糊、零原生 `<select>`），严格遵守三档宽度与 `< 1200px` 保留 `36px` 工具轨互斥收纳协议（稳守 `viewportWidth ≥ 520px`）；左侧工具轨仅呈现 `I1` 真实工具（移动 `V`、自由变换入口、裁切 `C`、抓手 `H`、缩放 `Z`），绝不放 Phase 2 或未实现占位图标；覆盖空白 0 图层引导态、新建图层对话框（7 档颜色标记 + 中性色填充）、置入图片（本机/资产库/画布节点复制语义）、导出弹窗及所有普通标签可点击按钮与初始候选键表；
   - 画布集成：创建菜单新增图像文档、`core.image` 节点「图片编辑」菜单新增「在编辑器中精修」、`core.layered_image` 懒加载入口（空闲画布零加载光栅代码）、画布卡片预览图、`based_on_state` 过时角标与共享 `AgentPanel` 停靠让位。

### 明确不在 `I1` 范围（严守 Epic v2 分期，避免扩 Scope）

- `I2`：矩形/椭圆/套索选区、蒙版编辑 UI 与剪贴蒙版 UI、透明度/像素锁定 UI、油漆桶与渐变；
- `I3`：GPU Compute 画笔引擎、橡皮擦、吸管、加深/减淡与前/背景色块；
- `I4`：5 种常规调整图层 UI 与属性面板；
- `I5`：AI Native 助手工具、独立 `creative_image_jobs`、沙箱 `paint` 协议、`run-changes` 及空文档「让助手起草底图」入口；
- Phase 2：`.abr`、智能选区、生成式填充、钢笔、文字、高级变形、滤镜/液化、修复、图层样式/混合颜色带、PSD 读写。

## Acceptance Criteria

- **AC-I1-1（画布新建、从图片打开与暗房布局 `01`）**：
  - **WHEN** 摄影师在画布创建菜单新建空白图像文档，**THEN** 同事务生成 `type_key = "layered_image"` 文档（修订 1、0 图层）与 `core.layered_image` 节点；打开进入符合 `DESIGN.md` v6 与锁定布局 `01` 的全屏编辑器（零玻璃模糊、零原生 `<select>`，`1440 / 1280 / 1024px` 下 `viewportWidth ≥ 520px` 且 `< 1200px` 保留 `36px` 工具轨，与共享 `AgentPanel` 互斥收纳正常），顶栏「导出」按钮禁用，视口展示「置入图片 / 新建空白图层」引导；未打开图像文档的画布首屏不下载 `creative-image` 光栅引擎代码。
  - **WHEN** 摄影师从已有 `core.image` 节点的「图片编辑」菜单选「在编辑器中精修」，**THEN** 同事务创建记录来源节点的图像文档并打开编辑器，原图经方向校正、转 8 位 sRGB 后按 `512` 网格直通 `deflate` 切块上传，生成位置锁定的底层像素图层；关闭并重开或另一标签打开，图层树与像素完全一致。
- **AC-I1-2（A2 外置清单、PG17 40,960 槽位恢复与三时点 GC 闭环）**：
  - **WHEN** 在 PostgreSQL 17 集成测试中依次重放 6 类并发与生命周期场景（同哈希并发首传单次入账并释放重复预留、上传暂存 TTL 过期与提交竞争、`409` 冲突回滚保旧持有、20 层 + 20 蒙版共 40,960 槽位带蒙版旧版恢复逐槽一致、文档进出回收站保留配额、两份共享分块文档先后 `purge` 后执行 GC 与删除失败重试），**THEN** 8192² 20 层 + 20 蒙版根快照远低于 `512 KiB` 且单元数 `≤ 4096`；带蒙版旧版恢复后全部 40,960 槽位与源修订零差；第一份文档 `purge` 仅释放其独占块，第二份文档 `purge` 后共享块物理删除且账号配额仅释放一次并归零；`deleting`/`deleted` 状态块再次查缺不被当作 `ready` 返回，重新上传同哈希正常通过且不撞唯一约束。
- **AC-I1-3（图层树、27 种混合模式、中性色图层、置入、变换与裁切双路径）**：
  - **WHEN** 摄影师在编辑器中新建透明/中性色图层（如柔光 + 勾选「填充中性色」生成 50% 灰且画面视觉不变、同账号内单份分块去重）、创建穿透/隔离图层组、调整 27 种混合模式 / `opacity` / `fill_opacity` / 7 档颜色标记 / 位置与全部锁定、置入图片（本机/资产库/画布节点，删除原资产不影响文档）、执行移动/复制/合并、自由变换（缩放/旋转 GPU 实时预览 + 确认后跨块重采样零接缝误差 `maxAbsDiff === 0`），**THEN** 所有操作经同一原生 WebGPU WGSL Compute 管线渲染且普通标签均具可点击入口与初始候选键表。
  - **WHEN** 摄影师执行裁切或改画布尺寸并关闭「删除裁剪的像素」（产生负偏移与跨裁切边像素），保存、关闭重开后再扩大画布，**THEN** 裁外像素完整显回；开启「删除裁剪的像素」并保存重开后裁外像素持久化清除；画布可见矩形严格受 I8 约束而图层逻辑边界受独立上限保护。
- **AC-I1-4（静默保存、OPFS 脏砖、本人撤销、历史版本与多标签同步）**：
  - **WHEN** 摄影师编辑图层属性与像素后在两标签页同时观察，**THEN** 改动静默保存（像素脏块先落 OPFS 再由多 Worker 池后台异步上传提交，不阻塞主线程交互），另一标签页经静默心跳 SSE + `since_revision` / `?units=...` / 清单根哈希差集增量同步，空闲心跳期间不产生多余重拉或对象引用漂移导致的重绘；属性并发 409 支持重用新版本重放，像素并发冲突以服务端为准并将本地未提交改动另存为独立新图层「未合并的改动」。
  - **WHEN** 摄影师按 `Cmd+Z` 撤销或打开历史版本列表，**THEN** 撤销仅撤销本人操作（已被他方推进的单元自动跳过并明示写入者，像素撤销零重新上传直接切回旧不可变清单根）；历史列表按写入者与时间窗分组、支持只读预览与整份恢复为新版本。
- **AC-I1-5（预览图、`320 MiB` 作用域导出、连续写回、`based_on` 过时与 `104MP` 超限/OOM 恢复）**：
  - **WHEN** 摄影师导出为画布新图片节点，**THEN** 按最大 `4096×64` 条带 256 B 对齐回读并经 Worker 编码（PNG 无质量滑块；JPEG 透明背景须显式确认铺底色；WebP 支持 `1–100%` 质量并校验魔数，Safari 若回落 PNG 明确告知实际格式），同一快照与参数的两次无损导出解码 RGBA 逐像素 `maxAbsDiff === 0`；画布在文档节点旁落成带 `based_on`（`source_type = "layered_image"`）的新 `core.image` 节点；文档修改后节点显示过时提示，改回同指纹恢复最新态，进回收站或 `purge` 显示不可用。
  - **WHEN** 从图片节点打开的文档选择「写回来源图片节点」并连续写回两次，**THEN** 每次均同事务校验冻结来源修订与节点版本，向原节点追加可撤销新版本并自动扩展父组，写回成功刷新本页基线支持连续写回；若非图片节点打开或原节点已删则选项置灰明示原因；若期间原节点被外部改动或忙碌，拒绝覆盖并保留暂存候选允许改存新节点。
  - **WHEN** 验证 `320 MiB` 导出边界及 `104MP` 异常路径，**THEN** 带图像文档作用域的导出在 `320 MiB` 通过、`320 MiB + 1 B` 由后端独立返回 `ErrSizeLimit` 并清空暂存预留（普通无作用域单图保持 `50 MiB`）；`104MP` 高熵 PNG 超 `320 MiB` 与整图编码器内存不足两条用例均立即销毁临时 Worker/纹理/暂存、保留当前修订与脏块并提供降分辨率 / 显式铺底 JPEG / 受支持 WebP 重试入口，绝不静默缩图或降质；空闲预览图上传拒绝落后 `rendered_revision` 覆盖且不推进文档修订号。
- **AC-I1-6（拆分版 `AC-7` 桌面级非阻塞性能、动态硬件分级、手动档位与设备恢复）**：
  - **WHEN** 在参考设备（`Mac16,8 M4 Pro / 24 GiB`，Chrome Metal + Safari）运行 `I0` 冻结的 `60MP / 10 层` 与 `67MP / 20 层` 真实原片夹具（25%–200% 平移缩放），**THEN** 交互渲染路径零 `onSubmittedWorkDone` 停顿与零同步 `await fetch` 换砖，以常驻视口合成金字塔 + 粗级 mip 零阻塞首绘，稳态交互帧率 **`≥ 60 FPS`（`p95 ≤ 16.7 ms`）**，冷首次可见 **`≤ 1 s`**，热重开 **`≤ 50 ms`**；多 Worker 池后台高清贴换（本机/热缓存）收敛 **`p95 ≤ 150 ms`**；底层改动触发 `belowCache` 与跨 mip 精准失效（与全量参照 `maxAbsDiff === 0`）。
  - **WHEN** 在编辑器设置切换「性能与显存档位（自动 / 省内存 / 高性能）」、在默认 `8192 / ≤ 16` 与高配 `requiredLimits` 下运行、或模拟 `device.lost` 与无 WebGPU 环境，**THEN** 三档预算（`Low 192 MiB / 1–2 Workers`、`Standard 256–384 MiB / 2–4 Workers`、`High 768 MiB–1.5 GiB / 4–8 Workers`）按预期生效并持久化至本机（不写文档快照）；`device.lost` 自动安全降档并展示顶部恢复横幅、从清单根 + OPFS 脏块重建后像素 `maxAbsDiff === 0`；无 WebGPU 展示明确环境诊断页（WebGL2 只读预览）。
- **AC-I1-7（门禁、复杂性与静态守卫全绿）**：
  - **WHEN** 在干净工作树运行 `.lti/config.yaml` 四项只读检查（`backend-check` 含 `lint-go-complexity`、`frontend-check`、`frontend-test` 含新增 `creative-image-shading.test.ts`、`generate-check`）及后端受影响包与 PG17 集成测试，**THEN** 全部通过且无新增前端 lint 告警、无违背 `.golangci-complexity.yml` 复杂度阈值、`creative-scene-shading.test.ts` 原规则零修改。

## Impact

- **后端代码与迁移**：
  - 新建包：`backend/internal/creativeimagedoc/`（文档类型端口、A2 分块/清单/持有、同步防炸弹校验、导出与合成指纹、`Freshness`、单调预览及 PG17 集成测试）；
  - 修改既有包：`backend/internal/creativecontent/`（`restrictedKinds` + `Payload.LayeredImage`）、`backend/internal/creativedocument/`（可选 `PersistHook`）、`backend/internal/creativemedia/`（`320 MiB` 作用域上限、`Capabilities`、GC `blobHolders` 与 `creative_image_tiles` 状态同步）、`backend/internal/creativestaging/`（`ImageExportTarget`、`ImagePreviewTarget` 与隔离守卫）、`backend/internal/creativereference/`（`LiveOwnerCondition` 补预览表）、`backend/internal/creativecanvas/`（多类型 `ExportFreshness` 端口、`ImageExportBasedOn`、写回来源节点事务与 `expandGroups`）、`backend/internal/platform/httpapi/`（手写路由与错误映射）、`backend/cmd/server/main.go`、`backend/cmd/creative-worker/main.go`；
  - 数据库迁移与测试：`backend/internal/platform/store/migrations/0090_creative_image_document.{up,down}.sql` 及迁移测试回滚链更新。
- **契约与生成物**：
  - `api/openapi.yaml` 及 `make generate` 生成物（`backend/internal/platform/httpapi/api.gen.go`、`backend/internal/creativecanvas/tool_schemas.gen.go`、`frontend/src/api/schema.d.ts`）；
  - 交付父 Epic v2 全部 8 项共享契约（归档时由 `lti close` 自动合入 `.lti/contracts/`）并同步 `.lti/contracts/glossary.md`；
  - 新增 Living Spec 能力 `creative/image`。
- **前端代码与测试**：
  - 新建目录：`frontend/src/creative-image/`（`engine/`、`workers/`、`state/`、`ui/`、`api.ts`、`ImageEditor.tsx`）；
  - 抽取共享暗房控件：`frontend/src/creative-canvas/components/{DarkroomSelect,SplitHandle}.*`（保留 `creative-scene/components/` 兼容重导出）；
  - 画布集成：`WorkspacePage.tsx`、`CanvasView.tsx`、`outbox.ts`、`KindIcon.tsx`、`NodeOutline.tsx`、`outline.ts`、`nodeKind.ts`、`workspace.css`；
  - 新增静态守卫与单测：`frontend/scripts/creative-image-shading.test.ts` 及 `creative-image*.test.ts`；
  - 依赖更新：`frontend/package.json`（`fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`、`@webgpu/types`）、`frontend/tsconfig.app.json`、`frontend/vite.config.ts`、`NOTICE`。

## Risk Notes

1. **数据迁移与回滚链**：迁移 `0090` 接在 `0089_creative_scene_jobs_tool_task_terminal_trigger` 之后；一旦库内存在 `layered_image` 内容或分块数据，`down` 迁移拒绝破坏性回滚并要求前向修复。需同步更新 `creative_graph_migration_test.go`、`creative_library_migration_test.go` 与 `creative_scene_tool_task_trigger_migration_test.go` 中的最新迁移标签/回滚链。
2. **并发与 GC 正确性风险**：分块去重、暂存 TTL、文档提交、`purge` 与 GC 存在多路并发交错；必须严格遵循统一锁序（`LockCreativeWrite` → 文档头 / 画布 → 上传或暂存候选 → 清单与分块 → 按 ID 排序的 `creative_blobs` → `creative_media_quotas`），并在 `creative_image_tiles` 使用部分唯一索引 `WHERE state IN ('verifying','ready')` 防止删除态块阻断同哈希重传。所有网络上传、压缩解码与对象物理删除均在短事务外执行；须先跑绿 PG17 集成回放再放行物理删除。
3. **跨 Epic 演进对齐（`canvas-collaboration-versioning` C2 现状）**：经开场核查当前 `origin/develop @ 0d574208`，活跃 Epic `canvas-collaboration-versioning` 仅完成 C1（`canvas-sync-stabilize`），**C2 尚未建档或合入**，`creativecanvas` 目前没有 `actor_kind`/`source_run_id`/`change_reason`/`meta_revision` 列。`I1` 写回来源节点将直接复用现行 `creativecanvas` 事务机制并主动补齐 `expandGroups()`，同时将写回与多类型 `ExportFreshness` 隔离在清晰入口，避免后续 C2 合入时产生大面积冲突；若 C2 在 `I1` 实施期间抢先合入 `develop`，接力阶段须同步适配其新签名。
4. **`edit_canvas` 工具 schema 指纹变化**：向 `api/openapi.yaml` 的 `CreativeActionAddNode.type_key` 枚举加入 `core.layered_image` 会经 `make generate` 更新 `backend/internal/creativecanvas/tool_schemas.gen.go`；部署时沿用 `docs/dev/agent-skills-tools.md` 既有排空升级规程（与 C1 `scene-document-shell` 相同）。
5. **WebGPU 跨浏览器与 Vite 8 WASM 打包**：`@jsquash/jpeg` 与 `@jsquash/webp` 的 WASM 二进制需在 Vite 8 ES Module Web Worker 构建与 `webui-sync`（`go:embed`）下正确寻址；前端需遵守 `tsconfig.app.json` 的 `erasableSyntaxOnly: true` 与 `verbatimModuleSyntax: true`，且在 Chrome Metal 与 Safari 下均完成非阻塞 60 FPS、`device.lost` 与 WebP 魔数回落验证。
6. **两轨接力边界（`mode:relay-fullstack`）**：本卡为重型全栈任务，任务拆分为 `[track: backend]`（组 1–5，输出 `STAGE1_SHA` 含全部 Go 实现、PG17 集成测试与 `make generate` 产物 `frontend/src/api/schema.d.ts`）与 `[track: frontend]`（组 6–9，基于 `STAGE1_SHA` 完成引擎、工作台、静态守卫与端到端/性能验收，输出 `CANDIDATE_SHA`），确保接力面由 OpenAPI 生成物硬锁定、零口头约定漂移。
