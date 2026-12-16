# Change 详细设计：`I1 · image-document-shell`

## 继承的设计

本设计承接已激活父 Epic `creative-image-editor`（UID `ecd775a0-4409-41a0-b1ac-5b558a54c3bc`，**批准基线 `design v6`**（可逆变换按参数保存），`policy: serial`），前置串行子项 `I0 · image-editor-spike`（UID `5bb555d6-4c99-4557-a813-a4a007660c70`）已闭环合入 `origin/develop`。

- **继承的父 Epic 文档**：`proposal.md`、`roadmap.md`、`design.md`、`contracts.md`（全部 8 项 `I1` 共享契约已通过 `lti epic bind --deliver` 绑定，不在此复制正文）；
- **继承的探索、原型与红队证据**：
  - 冻结视觉原型（主定稿布局 `01`）：`.lti/features/2026-10-22-creative-image-editor/discovery/research/ui-ux-prototype.md` 及 `.stitch/metadata.json`；
  - `I0` 实证报告：`.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/{summary.md,storage-gc.md,webgpu-compositor.md,perf-export.md,ps-baseline.md,shortcuts.md}`；
  - 本 Change 规划红队评审与冲突预检：`discovery/research/i1-shell-redteam-review.md`、`discovery/brainstorm.md`（已全量采纳 B1–B6、R1–R12 与 N1–N2 修补）；
- **继承的项目既有契约与规范**：
  - 通用文档底座（`architecture: 通用文档底座`、`patterns: 文档类型端口`、`data: 通用文档`、`api: 读取文档 / 提交文档命令 / 列出文档修订 / 读取文档旧修订 / 回收站与彻底删除`）；
  - 画布与实时流（`api: 画布实时失效通知流`、`data: 导出图来源`）；
  - 对象存储约定（`docs/dev/object-storage.md`）、视觉与门禁规范（`DESIGN.md` v6、`.lti/config.yaml`、`.golangci-complexity.yml`、`AGENTS.md`）。

`I1` 承接父 Epic `roadmap.md` 的全部 `I1` 交付项；`I2`（选区/蒙版编辑 UI/填充渐变）、`I3`（GPU Compute 画笔/橡皮/吸管/加深减淡）、`I4`（5 种调整图层 UI）与 `I5`（AI Native 助手/沙箱作画/`creative_image_jobs`/`run-changes`）留待后续串行子项，但在数据模型、后端校验与前端引擎解耦边界上完全前向兼容。

---

## 领域模型与业务规则

### 1. 聚合与一致性边界

| 聚合 / 边界 | 权威表与身份 | 一致性不变量 | 合法写入者 |
|---|---|---|---|
| **图像文档与每版持有** | `creative_documents` (`type_key='layered_image'`) + `creative_document_revisions` + `creative_image_document_manifests` | 先取账号写屏障 `LockCreativeWrite`，再锁 `creative_documents FOR UPDATE`：单元版本乐观校验 → 校验所有引用 `manifest_root_id` 与分块按统一存活判据均 `ready` → 写 `layered_image` 内容修订、修订行与**该修订全部非空面的每版持有边**（经 `PersistHook.AfterPersist` 覆盖新建、普通命令、纯 `rename`、`restore_units` 与整份 `restore`） | `creativeimagedoc`（经 `creativedocument` 命令外壳） |
| **不可变分块与崩溃可恢复上传** | `creative_image_tiles` (`cimgt_<uuid>`) + `creative_image_tile_uploads` (`cimgtu_<uuid>`) + `creative_blobs` (`ccbl_<uuid>`) | 按 `(account_id, tile_hash, pixel_format, width, height)` 在 `state IN ('verifying','ready')` 范围建立**部分唯一索引**：并发同哈希首传仅允许一个已计费 `creative_blobs` 实体，失败/重复上传即时退还 `reserved_bytes`；到期未扫或 GC 标记 `deleting` 时原子退出活跃键，允许同哈希重传；所有远端存储 I/O 在账号写锁外执行并受 `execution_epoch` 保护 | `creativeimagedoc` 分块上传服务；`creativemedia/gc.go` 负责过期对账与未持有回收 |
| **不可变分块清单** | `creative_image_manifests` (`m2_<sha256>`) + `creative_image_manifest_tiles` | `manifest_id = "m2_" + sha256(canonical(tile_edge, pixel_format, bounds, sorted(tx, ty, tile_id)))`；创建后只读不可变；**未挂入存活文档修订的孤儿清单不阻止底层 `creative_blobs` 被 GC 回收** | `creativeimagedoc` 清单构建入口 |
| **单调文档预览指针** | `creative_image_document_previews` (`PK (account_id, document_id)`) | `rendered_revision` 严格递增条件更新，换入可用预览修订与消费暂存候选在同事务完成保持连续持有；不推进 `creative_documents.revision` 与 `unit_revs`，不触发 `creative_documents_notify`；受 `creativereference.LiveOwnerCondition` 保护，`purge` 时 `ON DELETE CASCADE` 释放 | `creativeimagedoc` 预览写入接口 |
| **画布导出与来源写回** | `creative_nodes` / `creative_node_versions`（`creativecanvas` 聚合） | 经 `creativecanvas` 单次图变更事务落新 `core.image` 节点或向来源节点追加可撤销版本（含 `based_on`、`fitMediaSize`、`expandGroups`）；`based_on.content_revision_id` 记录**已采用导出图片修订 ID**，过时状态由多类型 `ExportFreshness` 读时计算 | `creativeimagedoc` 编排 → `creativecanvas` 命令层落盘 |

### 2. 快照结构（`Payload.LayeredImage`，`schema_version = 1`，≤ 512 KiB）

```json
{
  "schema_version": 1,
  "canvas": {
    "width": 8192,
    "height": 5461,
    "ppi": 300,
    "color_space": "srgb8"
  },
  "source_origin": {
    "canvas_id": "cwcnv_...",
    "node_id": "cwnode_...",
    "initial_content_revision_id": "ccrv_..."
  },
  "layers": [
    {
      "id": "lyr_<21-char-base64url>",
      "kind": "pixel",
      "name": "底图",
      "parent_id": null,
      "order": 0,
      "visible": true,
      "color_tag": "none",
      "blend_mode": "normal",
      "opacity": 1,
      "fill_opacity": 1,
      "locked_position": true,
      "locked_all": false,
      "offset_x": 0,
      "offset_y": 0,
      "pixel_bounds": { "x": 0, "y": 0, "width": 8192, "height": 5461 },
      "manifest_root_id": "m2_<64-hex>",
      "mask": {
        "manifest_root_id": "m2_<64-hex>",
        "enabled": true,
        "density": 1,
        "feather": 0,
        "default_fill": "white"
      }
    }
  ]
}
```

**字段与校验不变量（后端强制，违背返回 `400 validation_failed` 或 `413 creative_size_limit`）**：
- **画布可见矩形（I8）**：`width ∈ [1, 20000]`、`height ∈ [1, 20000]`、`width * height <= 10240 * 10240`（`104,857,600`）、`ppi ∈ [1, 2400]`（缺省 `72`）、`color_space === "srgb8"`。
- **图层像素逻辑边界（与画布可见矩形分离）**：`offset_x, offset_y ∈ [-100000, 100000]`（支持关闭「删除裁剪的像素」保留负偏移与跨裁切边像素）；`pixel_bounds.width, height ∈ [0, 20000]` 且 `pixel_bounds.width * pixel_bounds.height <= 10240 * 10240`；`manifest_root_id == null` 时 `pixel_bounds` 必须为空（`width = 0, height = 0`）；非空时 `pixel_bounds` 与清单内 `bounds` 必须一致。
- **容量红线（`413 creative_size_limit`）**：单文档图层数 `≤ 512`（确保单元总数 `≤ 4096`；首期基线性能验证至 20 像素层 + 20 蒙版，前端超过 20 层给出清晰容量诊断）、单清单非空瓦片数 `≤ 4096`、单文档当前快照全部引用面非空瓦片槽位合计 `≤ 40960`、序列化快照 `≤ 512 KiB`（实测 8192² 20 层 + 20 蒙版约 `3.6 KiB`）。
- **枚举与树约束**：
  - `kind`：`I1` 接受 `"pixel" | "group"`（`I4` 扩展 `"adjustment"`）；`parent_id` 非 null 时必指向存在的 `"group"` 且树无环；同父兄弟 `order ≥ 0` 严格不重复；
  - `color_tag`：受控 7 档枚举 `"none" | "red" | "orange" | "yellow" | "green" | "blue" | "gray"`（拒绝任意十六进制）；
  - `blend_mode`：27 种 Photoshop 混合模式（`normal`, `dissolve`, `darken`, `multiply`, `color_burn`, `linear_burn`, `darker_color`, `lighten`, `screen`, `color_dodge`, `linear_dodge`, `lighter_color`, `overlay`, `soft_light`, `hard_light`, `vivid_light`, `linear_light`, `pin_light`, `hard_mix`, `difference`, `exclusion`, `subtract`, `divide`, `hue`, `saturation`, `color`, `luminosity`），仅 `kind == "group"` 额外允许 `"pass_through"`；
  - `opacity`, `fill_opacity ∈ [0, 1]`（有限数）；`mask` 字段在 `I1` 后端前向校验（`density ∈ [0, 1]`、`feather ∈ [0, 250]`、`default_fill ∈ {"white","black"}`、可选 `manifest_root_id` 为 `r8` 清单）以支撑 `I1` 必跑的带蒙版 40,960 槽位级 PG17 恢复验证与 `I2` 无迁移衔接；
  - **`source_origin` 与首导中断保护（采纳 R11）**：仅在 `Empty` 创建时写入（从 `core.image` 节点打开时由后端校验节点存在、为 `core.image` 且当前 `content_revision_id` 匹配后冻结），后续命令不可篡改；**修订 1 将 `source_origin.initial_content_revision_id` 写入 `Snapshot.Refs`（落入 `creative_document_content_refs`）**，确保即使客户端尚未完成首次切块导入前原图片节点被换版或删除，原始 `initial_content_revision_id` 仍受 GC 保护且重开后可按该冻结修订幂等续导（`expected.layers = "1"` 且 `layers.length === 0`）。

### 3. 单元划分（`creativedocument.Type.Units`）

| 单元名 | 归属字段 | 冲突隔离意义 |
|---|---|---|
| `meta` | 文档标题（底座保留） | 重命名不与像素/图层属性冲突 |
| `canvas` | `canvas.{width,height,ppi,color_space}` | 画布尺寸与裁切独立并发 |
| `layers` | 集合单元：图层存在性、`parent_id`、`order` | 新增/删除/重排/分组按集合单元串行保护 |
| `layer:<id>` | 图层属性（`name`、`visible`、`color_tag`、`blend_mode`、`opacity`、`fill_opacity`、`locked_*`、`offset_x`、`offset_y`、蒙版元数据） | 移动偏移与混合模式改动轻量提交，不与像素面互撞 |
| `layer:<id>:pixels` | `pixel_bounds` + `manifest_root_id` + 可选 `transform_source`（仅 `kind="pixel"`） | 像素编辑/自由变换/破坏性裁切单独锁定，撤销恢复不可变根和采样参数。新变换通过 transform_source.sampling 保存采样网格，普通保存复用原图，精确合成按输出区域读取 |
| `layer:<id>:mask` | `mask.manifest_root_id`（仅 `mask != nil`） | 蒙版像素面独立于图层像素面，支持 40,960 槽位级并发与恢复 |

---

## 模块职责与协作

### 1. 后端分层与依赖方向

```text
httpapi (creative_documents.go / creative_image_docs.go / creative_media.go)
   ├──▶ creativeimagedoc (新包，严禁 import gin)
   │       ├──▶ creativedocument (注册 Type + PersistHook + RestoreHook)
   │       ├──▶ creativecontent  (restrictedKinds: layered_image)
   │       ├──▶ creativemedia    (adapter/quota/verifier/read-pin 协作；共享 versionedfs)
   │       ├──▶ creativestaging  (ImageExportTarget / ImagePreviewTarget)
   │       ├──▶ creativecanvas   (PlaceImageExportInTx / WritebackImageExportInTx / Freshness 注册)
   │       └──▶ platform/store, platform/creativeops, platform/versionedfs
   └──▶ creativecanvas (按 type_key 注册 ExportFreshness 端口，严禁 import creativeimagedoc)
```

- **`backend/internal/creativedocument` 最小增强**：在 `registry.go` 新增与 `RestoreHook` 对称的可选接口：
  ```go
  type PersistHook interface {
      AfterPersist(ctx context.Context, tx store.TxAccountScope, documentID string, revision int64, snapshot Snapshot) error
  }
  ```
  在 `document.go:create`（L283 `insertRefs` 之后）与 `command.go:persist`（L535 `insertRefs` 之后、事务提交之前）调用。覆盖全部 5 条修订落库路径（新建、普通命令、纯 `rename`、仅 `meta` 的 `restore_units`、整份 `restore`），写入最终快照全部非空面的 `creative_image_document_manifests` 持有边；若 `AfterPersist` 返回错误，整笔事务（文档头、修订行、引用行、持有边与幂等回执）原子回滚；同 `operation_id` 重放直接走 `creativeops/executor.go:48–57` 返回既有回执。
- **双进程注册**：`backend/cmd/server/main.go` 与 `backend/cmd/creative-worker/main.go` 均导入 `creativeimagedoc`；`cmd/server/main.go` 启动时同时注册 `creativecanvas.RegisterExportFreshness("scene", creativescene.Freshness{})` 与 `creativecanvas.RegisterExportFreshness("layered_image", creativeimagedoc.Freshness{})`（保留 `SetExportFreshness` 作为 `"scene"` 兼容包装）。
- **Go 增量复杂度纪律**：严格拆分校验、锁内短事务、锁外存储 I/O 与 HTTP 编排为小函数，每函数严守 `.golangci-complexity.yml`（`funlen ≤ 100 行 / ≤ 60 语句`、`gocognit ≤ 30`、`nestif < 6`），不留无解释 `nolint`。

### 2. 前端分层与解耦边界（`frontend/src/creative-image/`）

- **`engine/`（纯 TypeScript + 原生 WGSL，严禁 import `react` / `three` / `Canvas2D` / `Date.now` / `new Date()`）**：
  - `profile.ts`：硬件画像探测、自适应 `requiredLimits` 申请（`I1` 保持已验证 4 采样纹理 Compute 管线，不强造 44/48 纹理特化路径）与三档动态显存/Worker 池预算器（按池内实际纹理 + mip + `belowCache` + 隔离组临时纹理 + 在途缓冲**总字节数**硬限分配；本地手动档位 `auto | low | high` 与连续掉帧/`device.lost` 自动安全降档）；
  - `device.ts`：WebGPU 设备生命周期、`deviceEpoch` 递增防旧代次回包污染、`device.lost` 自动降档与重建回调、无 WebGPU 环境检测；
  - `webgl2Preview.ts`：**唯一获独立 2D 静态守卫放行的只读 WebGL2 预览模块**，仅在浏览器无 WebGPU 时承担只读画布预览；其余 `creative-image/**` 一律禁止 WebGL；
  - `shaders/*.wgsl`：原生 WGSL Compute 着色器（27 种混合模式 + `pass_through`/隔离组合成、跨块零差仿射重采样、降采样 mip 生成、全屏视口呈现）；
  - `compositor.ts`：视口合成金字塔、`belowCache`、跨 mip 与旧新矩形并集/上层非线性依赖脏区精准失效、scissor 局部重绘、非阻塞 rAF 调度器（**交互帧严禁 `onSubmittedWorkDone` 与同步 `await fetch`**）；
  - `export.ts`：最大 `4096×64` 条带 256 B 对齐离屏回读流水线（单条 ACK 背压、单 `≤ 1 MiB` 读回缓冲在途）与故障即时资源销毁。
- **`workers/`（1–8 并行 ES Module Web Worker 池，严禁 `Canvas2D` / `react` / 墙钟）**：
  - `pool.ts`：按性能档位动态扩缩 `1–8` 个 Worker，优先级队列（视口可见高清砖 > 预取环 > 后台脏砖编码保存），携带 `deviceEpoch` 与 `revisionEpoch` 丢弃过期任务；
  - `tileWorker.ts`：`LTI1` 24 B 固定头封装/解析、RFC 1950 `zlib`（`fflate`）无损直通编解码、原始直通像素 SHA-256 计算、按 `(account_id, document_id, tab_session_id, operation_id, tile_key)` 隔离且短开短关 `SyncAccessHandle` 的 OPFS 脏砖持久化与按账号隔离的本地干净砖热缓存；
  - `exportWorker.ts`：单条 ACK 背压接收横向合并后的整行条带，编码 PNG（流式 `fflate` 并在压缩回调增量累加字节超 `320 MiB` 立即早停）、JPEG（`@jsquash/jpeg` + 强制显式铺底合成 + 成本预估）、WebP（`@jsquash/webp` 含非 SIMD 回退 + 魔数/MIME/扩展名强核验），异常/OOM 时由宿主 `worker.terminate()` 立即回收内存。
- **`state/`**：
  - `session.ts`：StrictMode 安全共享会话（`attach`/`detach` 延迟清理，待在途 OPFS 落盘与命令回执全部完结后才释放）；多标签静默心跳 SSE + 分页 `since_revision` 升序差集同步（正确处理 `"*"` / `reset_required` / `removed_units` / `≤ 200` 单元分批与同修订引用保稳）；单在途命令 outbox（`Idempotency-Key` + `{after}` 链接 + 409 参数重放 / 像素另存「未合并的改动」）；本人撤销栈（基于本会话确认修订集合 `own: Set<number>` 与单元期望修订，跳过任何外部含另一标签推进的单元）；分组历史预览与整份恢复；空闲单调修订预览上传（以回执刷新画布卡片摘要）；
  - `keymap.ts`：统一键位表（唯一真值源），所有浏览器保留键提供可点击 UI 入口与 `I0` 初始候选替代键（`Shift+T` / `Shift+W` / `Shift+N` / `Alt+点击新建`）。
- **`ui/`（锁定主定稿布局 `01`，遵循 `DESIGN.md` v6）**：
  - `layout.ts`：对齐 `creative-scene/layout.ts` 三档桌面协议与 `MIN_VIEWPORT_WIDTH = 520px`，显式定制 `< 1200px` 保留 `36px` 左侧工具轨并将右侧属性图层坞（`280px`）与 `AgentPanel`（`360px`）设为互斥自动收纳（`1024px` 净宽 `628px ≥ 520px`）；
  - `ImageEditor.tsx`（`React.lazy` 入口）：40px 顶栏、36px 动态工具选项栏、左侧紧凑工具轨（仅含 `I1` 真实工具：移动 `V`、自由变换、裁切 `C`、抓手 `H`、缩放 `Z`）、中央 8K 视口（含空文档引导、骨架态、WebGPU 诊断页与 `device.lost` 恢复横幅）、右侧属性与图层坞（共享 `DarkroomSelect` / `SplitHandle`）、新建图层弹窗（7 档颜色标记 + 动态中性色填充）、置入图片弹窗、历史抽屉与导出弹窗。

---

## 关键机制

### 1. A2 像素分块二进制格式（`LTI1`）、锁外崩溃可恢复上传与统一存活判据（采纳 B2、B3、B4、R1）

**24 字节小端固定头 `LTI1`**（前后端跨语言测试向量逐字节锁定）：

| 偏移 | 长度 | 类型 | 约束与语义 |
|---|---:|---|---|
| `0..3` | 4 B | ASCII | 固定魔数 `"LTI1"`（`4C 54 49 31`） |
| `4` | 1 B | `uint8` | 协议版本，必为 `1` |
| `5` | 1 B | `uint8` | 像素格式：`1 = rgba8`（4 B/px），`2 = r8`（1 B/px） |
| `6` | 1 B | `uint8` | 压缩编码：`1 = zlib_deflate`（RFC 1950） |
| `7` | 1 B | `uint8` | 保留位，必为 `0` |
| `8..9` | 2 B | `uint16 LE` | 实际宽度 `width ∈ [1, 512]`，须等于声明值 |
| `10..11` | 2 B | `uint16 LE` | 实际高度 `height ∈ [1, 512]`，须等于声明值 |
| `12..15` | 4 B | `uint32 LE` | 解压后原始字节数 `raw_len === width * height * channels`（最大 `1,048,576 B`） |
| `16..19` | 4 B | `uint32 LE` | 压缩负载长度 `compressed_len === total_len - 24`；**含 24 B 头总长 `≤ 2,097,152 B`（`2 MiB`）**，故 `compressed_len ≤ 2,097,128 B` |
| `20..23` | 4 B | `uint32 LE` | 字节 `[0..19]` 的 IEEE CRC-32 |
| `24..` | `compressed_len` | `zlib` | 原始直通（非预乘 alpha）像素行优先字节流 |

> **流式防炸弹验证补充（采纳 R1）**：读取 24 B 头校验 CRC-32 与范围后，从 `versionedfs` 读入精确 `compressed_len` 字节（多 1 B 尾随即拒），经 `zlib.NewReader` 配合 `io.LimitReader(zr, int64(raw_len)+1)` 解出恰好 `raw_len` 字节，再继续读至 `io.EOF` 验证单流耗尽与 Adler-32 校验和并单独拒绝任何压缩流尾随垃圾字节；最后计算原始直通像素 SHA-256（保留 `alpha == 0` 隐藏 RGB）。本地分片入站受既有 `PartSize = 8 MiB` 上限控制，服务端完成校验严格按 `declared_size ≤ 2 MiB` 执行。

**统一分块存活判据与临期块收敛（采纳 B3）**：
- 一个 `creative_image_tiles` 行处于 **可提交存活态** 当且仅当：`tile.state = 'ready' AND blob.state = 'ready'` 且（被任意 `creative_image_document_manifests` 持有 **OR** `tile.staged_expires_at > clock_timestamp()`）。
- **只读查缺**（`POST /api/v1/creative/image-tiles/lookup`，`1..256` 项，携带 `document_id`）：若存在被历史持有 OR `staged_expires_at > clock_timestamp() + interval '5 minutes'` 的 `ready` 块返回 `"ready"` + `tile_id`；若存在未过期 `created`/`uploading`/`verifying` 上传返回 `"verifying"`；其余（临期 `≤ 5 min` 未持有、过期未扫、`deleting`/`deleted`）统一返回 `"missing"`。
- **创建/清单/提交统一收敛（`LockCreativeWrite` 写锁内）**：
  - 若活跃唯一索引命中的 `ready` 块**仍可存活**（被历史持有或 `staged_expires_at > now()`）：若未持有且剩余租期 `< 1h`，**同事务续足 `staged_expires_at = GREATEST(staged_expires_at, clock_timestamp() + interval '24 hours')`** 后直接返回 `"ready"` + `tile_id`（0 预留，免重传）；
  - 若活跃唯一索引命中的 `ready` 块**已过有效期且无任何历史持有边**（GC 尚未运行）：**同事务原子退活**（置 `tile.state = 'deleting'`，并将无其他持有的对应 `creative_blobs` 置 `state = 'deleting'`、`delete_after = now + 24h`），立即可为本次同哈希创建新上传，彻底消除 5 分钟窗与未扫过期窗的矛盾！

**锁外 I/O + 代次可恢复上传与结算时序（采纳 B2、R1）**：
1. **创建上传会话**（`POST /api/v1/creative/image-tiles/uploads`，`Idempotency-Key` 必填，`1..64` 项）：
   - **短事务 1（`LockCreativeWrite`，零外部 I/O）**：校验 `document_id` 存在且未进回收站 → 按上述统一判据处理每项（命中存活则续租返 `ready`，命中过期未扫则原子退活）→ 锁 `creative_media_quotas FOR UPDATE` 预留缺失项 `declared_size` 合计 → 插入 `creative_image_tile_uploads`（`state='created'`, `execution_epoch=1`, `staging_key = creative-v2/<account>/staging/tile-<upload_id>/payload`, `expires_at = now + 24h`）并提交；
   - **锁外 I/O**：逐项调 `versionedfs.InitMultipart(staging_key, "application/octet-stream")` + `AuthorizePart(staging_key, multipart_id, 1, now+10m)`；
   - **短事务 2（`LockCreativeWrite` + `execution_epoch` 校验）**：写入 `multipart_id` 并将 `state` 置 `'uploading'`；若批内某项 `InitMultipart` 失败或行状态已变，立即对本批已成功初始化但未登记的远端会话执行 `AbortMultipart`，对未落盘行释放其 `reserved_bytes` 并标记 `'failed'`，剩余已创建但因进程崩溃未初始化的 `'created'` 行由 GC 到期统一退还预留！
2. **客户端多 Worker 池并行直传**：按服务端返回的 `url` / `headers` 并发 `PUT`（**不依赖响应体或 `ETag` 头**，兼容 `local` 与 `oss`）。
3. **批量完成与崩溃可恢复结算**（`POST /api/v1/creative/image-tiles/uploads/complete`，`Idempotency-Key` 必填，`1..64` 项，`{upload_ids: [...]}`，服务端以 `ListParts` 为准）：
   - **短事务 A（`LockCreativeWrite`）**：按 `id` 升序锁上传行；若已 `'completed'` 直接重放首次结算的 `tile_id`；若为 `'uploading'` 或需重试的 `'verifying'`，递增 `execution_epoch`、若尚无 `blob_id` 则预分配 `ccbl_<uuid>` 并插入 `creative_blobs (state='verifying')`、记录 `state='verifying'` 与新 `execution_epoch` 后提交；
   - **锁外 I/O（支持任意点崩溃重试）**：
     - 若 `staging_version` 为空：先 `ListParts`（校验恰 1 分片且 `size == declared_size ≤ 2 MiB`）→ `CompleteMultipart` 得 `staging_version`；若因前次 `CompleteMultipart` 后崩溃导致会话已消失，则用 `StatCurrent(staging_key)` 恢复已定稿 `staging_version`（参照 `creativemedia/worker.go:213–245`）并短事务按 `execution_epoch` 持久化 `staging_version`；
     - `OpenVersion(staging_key, staging_version)` 流式跑 `LTI1` 防炸弹校验；
     - 若目标 `blob_id` 尚无 `object_version`，调 `PublishVerified` 落最终对象（重入前可 `StatCurrent` 对账防重复写）并短事务按 `execution_epoch` 记录 `creative_blobs.object_version`；
     - 若校验失败：锁外 `DeleteExact(staging_key, staging_version)`，短事务按 `execution_epoch` 标上传 `'failed'`、标未入账 `creative_blobs` 为 `'deleting'`（20m 宽限）并退还 `reserved_bytes`。
   - **短事务 B（`LockCreativeWrite` + `execution_epoch` 校验）**：锁上传行 → 锁 `creative_media_quotas FOR UPDATE` → 复查活跃部分唯一索引（含上述过期退活逻辑）：
     - **获胜者**：插入 `creative_image_tiles (state='ready', blob_id, staged_expires_at = now + 24h)`，更新 `creative_blobs (state='ready', quota_booked_at = now)`，结算配额（`reserved_bytes -= upload.reserved_bytes`, `stored_bytes += actual_size`），标上传 `'completed'` 并记录 `tile_id`；
     - **并发重复落败者**：释放本上传 `reserved_bytes`（不增加 `stored_bytes`），标本上传预分配的未入账 `creative_blobs` 为 `'deleting'`（20m 宽限），标上传 `'completed'` 并指向获胜者 `tile_id`（后续重放始终返回该 `tile_id`）。
   - **结算后清理（锁外）**：对已定稿的 `staging_version` 执行 `DeleteExact(staging_key, staging_version)`（对象存储 `staging/` 桶生命周期作为最终兜底，详见 `docs/dev/object-storage.md:25,80`）。
4. **读取票据与缓存策略（采纳 B4）**：
   - `POST /api/v1/creative/image-tiles/read-tickets`（`1..256` 项）签发 10 分钟 HMAC 票据 URL `/api/v1/creative/image-tiles/{tile_id}?ticket=...`；
   - `GET /api/v1/creative/image-tiles/{tile_id}` 严格沿用 `creativemedia/read.go:170–185,220–257`：`LockCreativeRead` 共享锁 + `creative_blobs FOR SHARE (state='ready')` + `creative_image_tiles (state='ready')` + 插入 120s `creative_blob_read_pins`（长读按 `read.go:294–301` 续 pin），响应头 **`Cache-Control: private, max-age=<remaining_ticket_seconds>`**（绝不超过票据剩余秒数；到期或不可缓存返回 `no-store`）；浏览器端跨会话热重开（`≤ 50 ms`）由按 `(account_id, tile_id)` 隔离的本地 OPFS 干净砖缓存承载（登出或切换账号即清理）。

### 2. A2 清单、每版持有与三时点 GC 状态机（采纳 B2、R2）

- **清单构建**（`POST /api/v1/creative/image-manifests`）：支持整表与增量补丁（`base_manifest_id` + `put` + `remove`），协议同时支持默认 `tile_edge = 512` 与 `256`（均受 `CHECK (tile_edge IN (256, 512))` 保护）。在 `LockCreativeWrite` 下校验每个 `tile_id` 按统一存活判据可用并顺延临期暂存租期，规范排序后计算 `m2_<sha256>` 幂等写入。
- **文档提交与恢复持有**：`PersistHook.AfterPersist` 在 `creative_document_revisions` 落库后、提交前将新修订最终快照的全部非空面写入 `creative_image_document_manifests`。`Purge` 按 `creativedocument/trash.go:89–105` 先删 `creative_document_revisions` 再删 `creative_documents`，两条 `ON DELETE CASCADE` 外键分别级联清除所有每版持有边与预览指针。
- **锁序（严格固定防死锁）**：
  `LockCreativeWrite` → `creative_documents FOR UPDATE`（或画布锁）→ `creative_image_tile_uploads` / `creative_upload_candidates` → `creative_image_manifests` / `creative_image_tiles` → 按 `id` 升序的 `creative_blobs` → `creative_media_quotas`。**锁内严禁任何外部存储 I/O**。
- **GC 扩展（`creativemedia/gc.go` + `creativereference/projection.go`）**：
  - `blobHolders` 增补 3 条 `EXISTS`：① `creative_image_document_manifests → creative_image_manifest_tiles → creative_image_tiles`；② 未过期 `ready` 分块 `creative_image_tiles (state='ready' AND staged_expires_at > clock_timestamp())`；③ 未终结分块上传 `creative_image_tile_uploads (state IN ('created','uploading','verifying'))`；既有第 4 条 `creative_blob_read_pins` 自动生效；
  - `markUnheldBlobs` 除既有 `state='ready'` 外，**同步纳入无持有的未入账 `state='verifying'` 块**（超过 20m 宽限），并在标记 `creative_blobs.state='deleting'` 的同一事务内同步置 `creative_image_tiles.state='deleting'`；
  - `finishBlobDeletion` 在 `DeleteCurrent` 物理删除成功后按 `quota_booked_at IS NOT NULL AND quota_released_at IS NULL` 仅释放一次 `stored_bytes` 并同步置 `creative_image_tiles.state='deleted'`；
  - 新增 `expireImageTileUploads` 清扫过期 `'created'` / `'uploading'` / `'verifying'` 分块上传：对 `'verifying'` 先对账（存在 `staging_version` 调 `DeleteExact`，仅存 `multipart_id` 调 `AbortMultipart`，若关联 `creative_blobs` 未入账则标 `'deleting'`），随后在 `LockCreativeWrite` 下标 `'expired'` 并释放 `reserved_bytes`；
  - `creativereference/projection.go` 的 `LiveOwnerCondition` 增补 `creative_image_document_previews`。

### 3. `320 MiB` 作用域隔离、单调预览、写回原节点与多类型过时检测（采纳 B1、R3、R4、R5、R12）

- **四类暂存形态 × 五个消费入口作用域隔离与渲染输入一一绑定（采纳 B1、R12 及 Owner 2026-12-08 方案 A 裁决）**：
  - `creativestaging` 新增：
    - `ImageExportTarget{CanvasID, DocumentID, DocumentNodeID, RenderedRevision, OutputWidth, OutputHeight, ExpectedMime}`（**不含可选 `SourceNodeID`**，确保写回冲突后同一 `upload_id` 可无缝改存新节点！同时严格绑定 `rendered_revision`、`output_width`、`output_height`、`expected_mime`，杜绝晚到旧 Worker 上传冒充新版或错格式导出！）；
    - `ImagePreviewTarget{DocumentID, RenderedRevision}`（严格绑定预览渲染修订号，杜绝旧像素挂高修订号！）；
  - `creativemedia/model.go` 的 `Target` 与 `service.go` 的 `Target.validate()` / `validateCreate()` 强制 `SceneExport`、`ImageExport`、`ImagePreview` **三者严格互斥**（拒绝混合、显式 JSON `null`、`target.kind != "staged"` 或 `kind != "image"`）；
  - **严格遵循 `.lti/contracts/api.md:1130` 与 Owner 方案 A 裁决（「4 类真实数据库形态 × 5 个消费入口」精确矩阵）**：
    - 数据库中普通画布上传与旧页面场景导出发送完全相同的 `{"kind":"staged"}`（`scene_export` / `image_export` / `image_preview` 三键全缺），合并为**「1. 无作用域通用暂存」**共用兼容池（后续单独优化，见文末未决事项 `#3`）；具名三类严格互斥：

    | 暂存候选形态（`reason='staged'`） | 大小上限 | `Lock`（普通暂存） | `LockSceneExport`（场景导出） | `LockImageExport`（图像导出） | `LockImagePreview`（图像预览） | `AdoptCandidate` |
    |---|---|---|---|---|---|---|
    | **1. 无作用域通用暂存** `{"kind":"staged"}`（三键全缺，普通与旧场景共用兼容池） | `50 MiB` | ✅ 允许 | ✅ 允许（兼容 `.lti/contracts/api.md:1130`） | ❌ 拒绝（保 `pending`） | ❌ 拒绝（保 `pending`） | 维持既有规则（`nil`/`staged` 拒） |
    | **2. 具名场景导出** `scene_export` 非空 | `320 MiB` | ❌ 拒绝（保 `pending`） | ✅ 仅全字段匹配允许 | ❌ 拒绝（保 `pending`） | ❌ 拒绝（保 `pending`） | ❌ 一律拒绝 |
    | **3. 具名图像导出** `image_export` 非空 | `320 MiB` | ❌ 拒绝（保 `pending`） | ❌ 拒绝（保 `pending`） | ✅ 仅全字段匹配允许 | ❌ 拒绝（保 `pending`） | ❌ 一律拒绝 |
    | **4. 具名图像预览** `image_preview` 非空 | `50 MiB` | ❌ 拒绝（保 `pending`） | ❌ 拒绝（保 `pending`） | ❌ 拒绝（保 `pending`） | ✅ 仅全字段匹配允许 | ❌ 一律拒绝 |

    - `creativestaging.Lock`：要求三键全为 `NULL`；
    - `creativestaging.LockSceneExport`：要求匹配 `scene_export` **OR** 三键全为 `NULL`（彻底封堵旧场景锁误吞图像导出/预览候选！）；
    - `creativestaging.LockImageExport`：严格全字段匹配 `image_export`；
    - `creativestaging.LockImagePreview`：严格全字段匹配 `image_preview`；
    - `creativemedia/candidates.go:AdoptCandidate`：拒绝非空 `SceneExport` / `ImageExport` / `ImagePreview`；
  - `uploadMaxBytes` 在 `kind == "image" && (target.SceneExport != nil || target.ImageExport != nil)` 返回 `320 MiB`（`335,544,320 B`），`ImagePreview` 与普通图片维持 `50 MiB`；`probeMaxBytes` 取二者最大值（仍为 `320 MiB`）；`worker.go:302–318,585–592` 复用 `uploadMaxBytes`；声明超限在预留前同步返回 `413 creative_size_limit`，实际字节超限在异步 worker 标失败并退还已预留配额；`GET /creative/media-capabilities` 公开 `image_export_max_bytes`、`max_image_edge`、`max_image_pixels`。
- **单调预览并发安全与卡片刷新（采纳 R3、R12）**：
  - `POST /api/v1/creative/documents/{id}/image-preview`（`Idempotency-Key` 必填）：在 `LockCreativeWrite` + `creative_documents FOR UPDATE` 下校验 `rendered_revision ∈ [1, head.Revision]`、锁定 `LockImagePreview(document_id, rendered_revision)` 并验证媒体存在可用；
  - 若库内 `existing.rendered_revision >= rendered_revision`：原子消费/丢弃该落后或重复候选（由 GC 回收）并返回 `200 {applied: false, current_rendered_revision}`；
  - 若 `rendered_revision > existing.rendered_revision`（或尚无记录）：**同事务**执行 `INSERT ... ON CONFLICT (account_id, document_id) DO UPDATE ... WHERE excluded.rendered_revision > creative_image_document_previews.rendered_revision` 换入 `preview_content_revision_id` 并调用 `creativestaging.Consume`（保证新预览修订自始至终连续处于 `LiveOwnerCondition` 持有下，旧预览自然失持由 GC 回收！）；
  - 本页使用完成回执立即更新当前画布节点卡片预览，跨页卡片仅在画布快照刷新时读取 `Summary()` 最新 `preview_content_revision_id`（绝不写入 `creative_documents` 触发文档通知循环）。
- **导出落新节点、连续写回与多类型 `ExportFreshness`（采纳 R4、R5、R12）**：
  - `POST /api/v1/creative/documents/{id}/image-exports` 冻结 `canvas_id`、`document_node_id`、`document_revision`、`upload_id`、`mode: "new_node" | "writeback_source"`、`output_width`、`output_height`、`format: "png" | "jpeg" | "webp"`、`quality?`、`matte_color?`、`title?`，及写回时的 `source_node_id`、`expected_source_content_revision_id`、`expected_data_revision`；
  - 锁内核验 `LockImageExport` 匹配 `(canvas_id, document_id, document_node_id, document_revision, output_width, output_height, expected_mime)`，**并读取已验证媒体修订的实际 `(width, height, mime)` 断言严格一致**；按 `document_revision` 读取文档快照（拒 0 图层）并计算确定性合成指纹 `imgv1:<sha256>`（含画布尺寸、可见图层树/混合模式/不透明度/偏移/清单根、及 `output_width`/`output_height`/`matte_color`）；构造 `ImageExportBasedOn{source_type: "layered_image", document_id, document_revision, content_revision_id: <已采用导出图片修订 ID>, export_params: {output_width, output_height, format, quality?, matte_color?}, fingerprint}`；
  - **`mode == "writeback_source"`（采纳 R4）**：
    1. 锁内严格核对 `(canvas_id, source_node_id)` 与文档冻结的 `source_origin.{canvas_id, node_id}` 一致（不一致直接拒）；
    2. 复用 `PrepareImageEditInTx` 校验来源节点仍是 `core.image`、`content_revision_id == expected_source_content_revision_id`、无 `ActiveExecutionID`、`data_revision == expected_data_revision`——**任一失败即返回 `409` 且不消费暂存候选**，前端保留同一 `upload_id` 引导改存新节点；
    3. 校验通过后锁定并消费 `LockImageExport`，在 `WritebackImageExportInTx` 的**同一次图变更**内（`planChanges` 之前）完成：写 `based_on` 进 `node.Config`、创建可撤销 `NodeVersion`（`makeVersion`）、更新选中版本、`fitMediaSize` 与调用 `editGraph.expandGroups()`（`creativecanvas/graph_commands.go:1212`），最后 `planChanges` + `persistGraph`，返回 `{change_id, node_id, version_id, content_revision_id, node_data_revision}` 刷新本页连续写回基线；
    4. **重开页面可信基线判定**：前端重开已有文档时，检查画布上 `source_origin.node_id` 的当前 `content_revision_id` 与 `based_on`——仅当其等于 `source_origin.initial_content_revision_id` **OR** 其当前 `based_on` 属于本文档导出（`based_on_source_type == "layered_image"` 且关联本文档）时初始化为可信写回基线；若已被外部替换则禁用写回并提示「来源图片节点已被外部替换，请导出为新节点」；
  - **多类型 `ExportFreshness` 与 `fillBasedOn`（采纳 R5）**：
    - `creativecanvas` 维护 `exportFreshnessByType map[string]ExportFreshness`（`RegisterExportFreshness(typeKey, f)` + 兼容旧 `SetExportFreshness(f)` 路由至 `"scene"`）；
    - `exportSource(n Node)` 解析 `node.Config.based_on`：仅当 `n.ContentRevisionID != nil && based_on.ContentRevisionID == *n.ContentRevisionID` 时生效（否则省略 `based_on_state` 与 `based_on_source_type`）；`source_type == "" || source_type == "scene"` 归 `"scene"`，`source_type == "layered_image"` 归 `"layered_image"`；`SceneExportOf` 严格排斥 `source_type == "layered_image"` 防止污染 `creativeagent/context.go:722`；
    - **`fillBasedOn` 按 `s.SourceType` 分批**：核对 `d.Exists && !d.Trashed && d.Usable && d.TypeKey == s.SourceType`（未知或类型不符判 `unavailable`），按类型分别调用对应 `ExportFreshness.Check` 填回 `Node.BasedOnState` 与 `Node.BasedOnSourceType`（`creativecanvas/service.go:85,123` & `node_view.go:98`）。

### 4. 非阻塞原生 WGSL 合成、动态 GPU 池预算、多标签同步与 `104MP` 恢复（采纳 B5、R6、R7、R8、R9、R10）

- **冷开首帧、非阻塞调度与失效防竞态（采纳 R6）**：
  - **冷开 `≤ 1 s` 首绘**：文档有 `preview_content_revision_id` 时，立即拉取该预览图作为非阻塞粗级底图先行绘制（界面标注粗图预览态，**不计入高清收敛耗时**），并行在 `1–8` Worker 池按距视口中心距离拉取当前修订可见砖并构建合成金字塔；无预览图时直接优先拉取可见砖绘制，交互帧严禁 `onSubmittedWorkDone` 与同步 `await fetch`；
  - **代次与旧新并集失效**：每个缓存键与 Worker 回包绑定 `(deviceEpoch, revisionEpoch, layerID, manifestRootID, mip, depsHash)`，晚到旧代次回包直接丢弃；图层移动、隐藏、重排或像素改动时计算 **旧矩形 ∪ 新矩形**（并外扩滤波邻域），精准失效对应各级 mip、视口合成金字塔与 `belowCache` 并仅 scissor 重绘受影响区域；
  - **GPU 池真实字节预算**：以池内实际分配的纹理、mip、`belowCache`、隔离组临时纹理与在途读回缓冲总字节为硬上限（`Low: 192 MiB / 1–2 Workers`、`Standard: 256–384 MiB / 2–4 Workers`、`High: 768 MiB–1.5 GiB / 4–8 Workers`，手动 `High` 同样受池字节硬上限约束，绝不申请整图 `16384²` 单纹理）；`device.lost` 触发 `deviceEpoch++`、自动降一档、重新申请 `adapter`/`device` 并从清单根 + OPFS 脏砖重建。
- **跨标签增量同步完整协议（采纳 B5）**：
  - 订阅画布既有 `onCanvasInvalidate`，节流后以本机 `local_rev` 为起点分页调用 `GET /documents/{id}/revisions?since_revision=<local_rev>` 直至末页，冻结本次目标最高修订 `target_rev` 并将全部增量修订按 `revision` **升序**折叠：
    1. 若增量为空（空闲心跳）：保持 Zustand `base` 对象引用不变，跳过 `setState` 与 GPU 重绘；
    2. 若任意修订含 `changed_units` 包含 `"*"` 或 `reset_required === true`，或去重待读单元总数 `> 200`：发一次 `GET /documents/{id}` 拉完整快照（并丢弃修订号落后于当前基线的晚到响应）；
    3. 否则：先应用净 `removed_units` 清理被删图层与 GPU 缓存，再将净 `changed_units ∪ annotated_units` 按 **每批 `≤ 200` 单元** 调用 `GET /revisions/{target_rev}?units=...`，随后仅对新出现的 `manifest_root_id` 调用 `POST /image-manifests/batch-get` 拉取瓦片映射。
- **OPFS 多标签隔离与本人撤销（采纳 R8）**：
  - OPFS 脏砖路径按 `creative-image/<account_id>/<document_id>/<tab_session_id>/<operation_id>/<tile_key>` 分目录存储，Worker 内每次读写即开即关 `createSyncAccessHandle()`（杜绝双标签同文件独占锁冲突）；仅在对应 `operation_id` 的命令回执确认后删除该 `operation_id` 目录；StrictMode `detach()` 延迟清理时等待所有在途 OPFS flush 与未决命令回执完成；
  - 本人撤销严格按**本标签会话已确认修订集合 `own: Set<number>`** 与单元期望修订判定（同账号另一标签页的提交不在 `own` 内，按外部写入者跳过并提示，绝不误覆盖）。
- **`104MP` 条带背压导出与两类恢复（采纳 R7、R9）**：
  - GPU 离屏按最大 `4096×64` 子条带读回、剔除 256 B 行填充后按整行顺序合并，每次仅转移 1 条并等待 `exportWorker` 返回 `{ stored: true }` ACK 背压；
  - PNG 经 `fflate` 流式 `Zlib` 在块输出回调中实时累加字节，**超过 `335,544,320 B` 立即中止并抛超限错**；JPEG / WebP 启动前预估整图 RGBA + 编码缓冲成本，JPEG 若输出含透明像素必须先在弹窗显式确认铺底色再混合编码，WebP 核验输出真实魔数（`RIFF....WEBP`）、MIME 与扩展名一致；
  - **两类故障恢复**：① 编码超 `320 MiB` 或 Worker 抛错 / 无响应：立即 `exportWorker.terminate()`、销毁离屏 GPU 纹理与取消暂存上传（释放预留配额），保留当前修订与 OPFS 脏砖，展示 `--danger` 内联卡提供「降低输出分辨率（写入新 `output_width`/`output_height`）」「显式铺底 JPEG」「WebP」重试；② 导出期整页崩溃重启：重启后由 OPFS 脏砖恢复未提交编辑，服务端未完成暂存上传由 GC 到期自动退还配额；
  - **Vite 8 生产包与许可（采纳 R9）**：`frontend/vite.config.ts` 显式配置 `worker: { format: 'es' }`，Worker 与 `.wasm` 资产使用静态可解析 `new URL(..., import.meta.url)`，`make webui-sync` 打包进 Go `go:embed` 后实测真实服务下 JPEG/WebP（含非 SIMD 回退）编解码与冷画布 0 请求。

---

## 局部设计与偏差

第 5 批使用本地像素摘要预查，命中的冷块不再从 OPFS 读取。原尺寸未旋转的置入可以附加本机压缩源或冻结修订提示，草稿仅依赖 RGBA8。后端在请求中异步于编辑操作执行，解码、暂存与并发受限。JPEG 通过 libjpeg-turbo 的 djpeg 子进程按条读取，避免 Go JPEG 色度采样差异。保留客户端通路处理不一致的 EXIF、ICC 或透明语义。服务端先验全图，再按内容发布，锁外写入、锁内结算。失败和取消退预留，崩溃由既有 GC 清扫。没有后台作业表、持久化原件或文档格式迁移。

1. **`creativedocument.PersistHook` 轻量端口扩展**：确保新建、普通命令、纯 `rename`、仅 `meta` 单元恢复与整份 `restore` 均在 `creative_document_revisions` 落库后写入完整每版持有边；既有文档类型零改动。
2. **与 `canvas-collaboration-versioning` C2 的当前对齐**：实查 `origin/develop @ 0d574208` 确认 C2 尚未合入，`I1` 写回基于现行 `creativecanvas` 并在 `planChanges` 前补齐 `expandGroups`；`STAGE1_SHA` 与 Gate #2 前复核迁移号与签名。
3. **左侧工具轨边界与 4 采样纹理基线（采纳 N2）**：`I1` 左侧工具轨仅呈现已实装 5 项入口（移动 `V`、自由变换、裁切 `C`、抓手 `H`、缩放 `Z`）；合成器沿用 4 采样纹理 Compute 管线并按需申请高 `requiredLimits`，不为 `I1` 额外编写 44/48 纹理特化路径。
4. **共享暗房控件无损抽离（采纳 R10）**：`DarkroomSelect` / `SplitHandle` 迁至 `frontend/src/creative-canvas/components/`，在 `creative-scene/components/` 保留薄重导出与原 `DarkroomSelect.css` URL 兼容（保住 `creative-scene-workspace-shell.test.ts:28`），在 portal 弹层直接挂共享样式类确保暗房新面板样式一致。
5. **`based_on_source_type` 只读辅助字段**：在 `CreativeCanvasNode`（`creativecanvas/service.go:85,123`、`node_view.go:98`）新增可选只读字段 `based_on_source_type`（`"scene" | "layered_image"`），内容换出时与 `based_on_state` 一同省略，完全向后兼容。

---

## 接口与数据契约

- **契约状态**：扩展交付父 Epic v5 全部 8 项已批准契约（无破坏性变更），归档时合入 `.lti/contracts/`：`architecture: 图像文档模块`、`data: 图像文档`、`data: 像素分块`、`api: 图像文档命令`、`api: 上传像素分块`、`api: 导出图像文档`、`patterns: 图像编辑器分块着色`、`data: 导出图来源`。
- **OpenAPI 新增端点清单**（`api/openapi.yaml`，tag `creative-foundation`，`make generate` 更新 `api.gen.go` / `tool_schemas.gen.go` / `schema.d.ts`，`httpapi` 手写注册）：
  - `POST /creative/image-tiles/lookup`
  - `POST /creative/documents/{id}/image-import`（可选，依赖查缺能力声明，继承 v3 上传像素分块契约）
  - `POST /creative/image-tiles/uploads`（`Idempotency-Key`）
  - `POST /creative/image-tiles/uploads/complete`（`Idempotency-Key`）
  - `POST /creative/image-tiles/read-tickets`
  - `GET /creative/image-tiles/{tile_id}`（ticket 鉴权，挂 `registerCreativeMediaBytes` 路由组）
  - `POST /creative/image-manifests`
  - `POST /creative/image-manifests/batch-get`
  - `POST /creative/documents/{id}/image-preview`（`Idempotency-Key`）
  - `POST /creative/documents/{id}/image-exports`（`Idempotency-Key`）
  - 扩展既有 schema：`CreativeDocument` `oneOf`（加 `layered_image`）、`CreativeActionAddNode.type_key`（加 `core.layered_image`）、`CreativeUploadTarget`（`api/openapi.yaml:18300` 加互斥的 `image_export` / `image_preview`）、`CreativeMediaCapabilities`（加 `image_export_max_bytes` / `max_image_edge` / `max_image_pixels`）、`CreativeCanvasNode`（加可选 `based_on_source_type`）。

---

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `Dockerfile` | 修改 | API 镜像提供可选 JPEG 解码器 |
| `backend/internal/creativeimagedoc/{source_decode,tile_import,tile_import_test,tile_complete}.go` | 增改 | 原图验证、既有配额和单块结算 |
| `backend/internal/creativemedia/read.go` | 修改 | 按同账号冻结修订读取原图 |
| `backend/internal/platform/httpapi/creative_image_import.go` | 新增 | 可选二进制导入入口 |
| `backend/internal/platform/store/migrations/0090_creative_image_document.up.sql` | 新增 | 扩展 `creative_contents_kind_check`；建 A2 6 张表（含 `execution_epoch`/`staging_version`、部分唯一索引与级联外键） |
| `backend/internal/platform/store/migrations/0090_creative_image_document.down.sql` | 新增 | 含内容/分块/未完成上传非空防破坏性回滚守卫、逆序删表与恢复 `0087` 约束 |
| `backend/internal/platform/store/creative_image_document_migration_test.go` | 新增 | 验证 `0090` 升级、约束、非空（含仅存未完成上传）拒绝回滚与空库干净回滚重升 |
| `backend/internal/platform/store/creative_graph_migration_test.go` | 修改 | 更新最新迁移回滚标签列表（前置 `0090`） |
| `backend/internal/platform/store/creative_library_migration_test.go` | 修改 | 更新最新迁移回滚标签列表（前置 `0090`） |
| `backend/internal/platform/store/creative_scene_tool_task_trigger_migration_test.go` | 修改 | 共享 `rollbackSceneToolTaskTrigger` 先回滚 `0090` 再验证 `0089`（供 `0088` 以下链复用） |
| `backend/internal/creativecontent/content.go` | 修改 | `restrictedKinds` 加 `layered_image`；`Payload` 加 `LayeredImage json.RawMessage` 与校验分支 |
| `backend/internal/creativedocument/registry.go` | 修改 | 新增可选接口 `PersistHook` |
| `backend/internal/creativedocument/document.go` | 修改 | `create` 落库 `insertRefs` 后调用 `PersistHook.AfterPersist` |
| `backend/internal/creativedocument/command.go` | 修改 | `persist` 落库 `insertRefs` 后调用 `PersistHook.AfterPersist` |
| `backend/internal/creativeimagedoc/` | 新增 | 完整图像文档包：`type.go`、`model.go`、`ops.go`、`restore.go`、`view.go`、`tiles.go`、`tile_verify.go`、`manifests.go`、`preview.go`、`exports.go`、`fingerprint.go` 及跨语言向量/PG17 集成测试 |
| `backend/internal/creativestaging/staging.go` | 修改 | 新增 `ImageExportTarget`、`ImagePreviewTarget`、`LockImageExport`、`LockImagePreview`；收紧 `Lock` 与 `LockSceneExport`（旧无作用域限定三键全缺） |
| `backend/internal/creativemedia/model.go` | 修改 | `Target` 增加 `ImageExport`/`ImagePreview`；`Capabilities` 增加大导出与像素上限字段 |
| `backend/internal/creativemedia/service.go` | 修改 | `Target.validate` 三作用域互斥、`validateCreate`、`validateTargetInTx`、`uploadMaxBytes`、`Capabilities` 推广 `320 MiB` 图像导出与 `50 MiB` 预览 |
| `backend/internal/creativemedia/candidates.go` | 修改 | `AdoptCandidate` 禁止误采用 `ImageExport` / `ImagePreview` 作用域候选 |
| `backend/internal/creativemedia/gc.go` | 修改 | `blobHolders` 增补 A2 3 条存活谓词；`markUnheldBlobs` 纳入无持有未入账 `verifying` 块并同步 `creative_image_tiles.state`；`finishBlobDeletion` 同步 `'deleted'`；新增 `expireImageTileUploads` 对账清扫 `created`/`uploading`/`verifying` |
| `backend/internal/creativereference/projection.go` | 修改 | `LiveOwnerCondition` 增补 `creative_image_document_previews` |
| `backend/internal/creativecanvas/scene_exports.go` | 修改 | 推广 `ExportFreshness` 按 `type_key` 注册表（保留 `SetExportFreshness` 兼容）并改造 `fillBasedOn` 按来源类型分批分发；新增 `ImageExportBasedOn`、`PlaceImageExportInTx`；`SceneExportOf` 排斥 `layered_image` |
| `backend/internal/creativecanvas/image_edit.go` | 修改 | 新增 `WritebackImageExportInTx`（校验 `source_origin` 归属、复用锁定/版本追加、同变更内写 `based_on` + `fitMediaSize` + `editGraph.expandGroups()`） |
| `backend/internal/creativecanvas/node_view.go` | 修改 | 节点视图补可选 `based_on_source_type` |
| `backend/internal/creativecanvas/service.go` | 修改 | `Node` 结构体补充 `BasedOnSourceType` 透传 |
| `backend/internal/platform/httpapi/creative_documents.go` | 修改 | 手写注册图像文档预览、导出与错误映射 |
| `backend/internal/platform/httpapi/creative_image_docs.go` | 新增 | 手写注册分块查缺/上传/完成/读票据/清单与无鉴权 ticket 二进制读取 |
| `backend/internal/platform/httpapi/router.go` | 修改 | 在 `registerCreativeMediaBytes` 挂载 `GET /creative/image-tiles/:tile_id` |
| `backend/cmd/server/main.go` | 修改 | 导入注册 `creativeimagedoc` 并注册 `layered_image` `ExportFreshness` |
| `backend/cmd/creative-worker/main.go` | 修改 | 导入注册 `creativeimagedoc` 供 GC 与通用文档层识别 |
| `api/openapi.yaml` | 修改 | 新增 9 个端点与 schema，扩展 `CreativeDocument`、`CreativeActionAddNode.type_key`、`CreativeUploadTarget`、`CreativeMediaCapabilities`、`CreativeCanvasNode` |
| `backend/internal/platform/httpapi/api.gen.go` | 生成 | `make generate` 自动更新 |
| `backend/internal/creativecanvas/tool_schemas.gen.go` | 生成 | `make generate` 自动更新（`readCanvas` 等只读模型同步 `based_on_source_type`） |
| `frontend/src/api/schema.d.ts` | 生成 | `make generate` 自动更新 |
| `frontend/package.json` | 修改 | 锁定添加 `fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`、`@webgpu/types` |
| `frontend/package-lock.json` | 修改 | 锁定新增依赖与传递依赖树 |
| `NOTICE` | 修改 | 补录 `fflate`、`@jsquash/jpeg`（含 MozJPEG codec）、`@jsquash/webp`（含 libwebp codec）与 clean-room 算法许可声明 |
| `frontend/tsconfig.app.json` | 修改 | 接入 `@webgpu/types` 与 Worker 类型边界（保持 `erasableSyntaxOnly` / `verbatimModuleSyntax`） |
| `frontend/vite.config.ts` | 修改 | 配置 `worker: { format: 'es' }` 与可静态解析 `.wasm` 资产，保障 `webui-sync` + `go:embed` 生产包可用 |
| `frontend/scripts/creative-image-shading.test.ts` | 新增 | 2D 原生 WGSL 独立 AST 静态守卫（仅允许 `engine/webgl2Preview.ts` 含只读 WebGL2；零修改 `creative-scene-shading.test.ts`） |
| `frontend/src/creative-canvas/components/DarkroomSelect.tsx` | 新增 | 共享暗房下拉控件（portal 菜单直接挂共享样式类，保持单一 `openCount`） |
| `frontend/src/creative-canvas/components/DarkroomSelect.css` | 新增 | 共享暗房下拉样式 |
| `frontend/src/creative-canvas/components/SplitHandle.tsx` | 新增 | 共享暗房分栏拖手控件 |
| `frontend/src/creative-canvas/components/SplitHandle.css` | 新增 | 共享暗房分栏拖手样式 |
| `frontend/src/creative-scene/components/DarkroomSelect.tsx` | 修改 | 薄重导出共享控件 |
| `frontend/src/creative-scene/components/DarkroomSelect.css` | 修改 | 保留原 URL 转发共享样式，确保 `creative-scene-workspace-shell.test.ts:28` 零回归 |
| `frontend/src/creative-scene/components/SplitHandle.tsx` | 修改 | 薄重导出共享控件 |
| `frontend/src/creative-image/` | 新增 | 完整前端模块：`engine/`（含 `webgl2Preview.ts`）、`workers/`、`state/`、`ui/`、`api.ts`、`ImageEditor.tsx`、`image.css` |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx` | 修改 | `core.layered_image` 懒加载、`editingImage` 快捷键隔离、`AgentPanel` 停靠让位、从图片节点创建打开 |
| `frontend/src/creative-canvas/editor/CanvasView.tsx` | 修改 | 创建菜单加图像文档、`core.image`「图片编辑」菜单加「在编辑器中精修」、`core.layered_image` 预览卡片与 `based_on_state`/`based_on_source_type` 差异文案 |
| `frontend/src/creative-canvas/editor/outbox.ts` | 修改 | 注册 `core.layered_image` 默认动作/尺寸与非乐观投影排除 |
| `frontend/src/creative-canvas/editor/KindIcon.tsx` | 修改 | 添加 `core.layered_image` 图标 |
| `frontend/src/creative-canvas/editor/NodeOutline.tsx` | 修改 | 大纲列表识别 `core.layered_image` |
| `frontend/src/creative-canvas/editor/outline.ts` | 修改 | 筛选类型加 `core.layered_image` |
| `frontend/src/creative-canvas/editor/nodeKind.ts` | 修改 | 节点类型中文标签加 `layered_image` |
| `frontend/scripts/creative-image-*.test.ts` | 新增 | 前端引擎/状态机/OPFS/撤销/跨标签恢复/布局/键位/跨语言 `LTI1` 单测（自动入 `make test-frontend`） |
| `frontend/scripts/creative-image.e2e.mjs` | 新增 | Playwright 真实 GPU 与 `webui-sync` 生产 Go 服务 E2E 验收脚本 |

---

## 验证与交付

1. **后端 PG17 集成与并发/崩溃验证（`[track: backend]` 交付 `STAGE1_SHA` 前必绿）**：
   - **先于物理删除放行的强制 PG17 回放**（`storetest.NewURL(t)`，遵守 `store-tx-callback-no-fatal` 与 `pgx-tx-no-query-while-rows-open`）：
     1. 并发同哈希首传仅建 1 个计费 blob，其余退还预留且重放返回同一 `tile_id`；
     2. 崩溃与清理注入：批内第 2 项 `InitMultipart` 失败、`CompleteMultipart` 后断开、`PublishVerified` 后断开、`DeleteExact` 失败重试，逐项断言远端对象、临时 multipart 与 `reserved_bytes`/`stored_bytes` 余额归零；
     3. 临期 5 分钟窗、过期未扫窗、GC 已标记 `deleting` 窗三态下 `lookup`/`create`/`complete` 统一收敛且其他持有文档不受影响；
     4. 暂存 TTL 与提交竞争、`409` 回滚保旧持有、`PersistHook` 故障注入整事务回滚；
     5. 通过公开写入创建真实密集旧版（`k ≥ 2`），验证 **20 层 + 20 蒙版 `tile_edge=512`（10,240 槽）** 与 **`tile_edge=256`（40,960 槽）** 双夹具恢复双向 `EXCEPT ALL` 零差（含错根负例）；
     6. 进出回收站保配额，两份共享分块文档先后 `purge` 后 GC 仅在第二次 `purge` 后物理删除共享块并单次归零配额、`DeleteCurrent` 失败重试不重复扣配额；
     7. 过期 `'created'`/`'uploading'`/`'verifying'` 分块上传对账清扫归还 `reserved_bytes`；
     8. 分块 `GET` 首次命中、到期前 `Cache-Control: private, max-age=<remaining>`、到期后拒绝/`no-store` 及跨账号 404；
   - **四类暂存形态 × 五个消费入口作用域隔离、导出与过时集成测试**：
     - 无作用域通用暂存（三键全缺）、具名 `scene_export`、具名 `image_export`、具名 `image_preview` 四类候选分别喂给全部 5 个消费入口（`Lock` / `LockSceneExport` / `LockImageExport` / `LockImagePreview` / `AdoptCandidate`），严格按上文 4×5 矩阵断言：无作用域通用暂存仅 `Lock` 与 `LockSceneExport` 放行且 `LockImageExport`/`LockImagePreview` 拒收保 `pending`；具名三类仅自身全字段匹配锁放行一次、其余入口一律拒收保 `pending`；
     - `50 MiB`、`320 MiB`、声明 `320 MiB + 1 B` 预留前拒、已预留后 worker 验出 `320 MiB + 1 B` 失败退预留清暂存；
     - 两轮乱序完成的导出与预览验证输入-上传-指纹严格一一对应；单调预览旧版回收/新版存活/`purge` 回收；
     - 落新节点、连续两次写回（含 `source_origin` 核验、嵌套组 `expandGroups`、撤销、来源外部替换冲突保同 `upload_id` 改落新节点）、多类型 `based_on_state`/`based_on_source_type` 切换与 `creativeagent` `SceneExportOf` 零回归；
   - **Stage 1 门禁命令**（严格按 `AGENTS.md` 与 `Makefile` 正确引号语法）：
     - `make generate-check`
     - `cd backend && go build ./cmd/server ./cmd/creative-worker`
     - `make check-go`（或带引号多包 `make check-go PKG="./internal/creativeimagedoc/... ./internal/creativedocument/... ./internal/creativecontent/... ./internal/creativemedia/... ./internal/creativestaging/... ./internal/creativereference/... ./internal/creativecanvas/... ./internal/creativeagent/... ./internal/platform/store/... ./internal/platform/httpapi/..."`，含 `lint-go-complexity` 0 issues）。
2. **前端静态守卫、单测、生产包 WASM 与真实 GPU 性能验收（`[track: frontend]` 交付 `CANDIDATE_SHA` 前必绿）**：
   - 静态守卫与单测：Node `v24.12.0` 下 `make test-frontend`（含 `creative-image-shading.test.ts`、既有 `creative-scene-shading.test.ts` 与 `creative-scene-workspace-shell.test.ts` 零回归，跨语言 `LTI1` 向量、跨标签 `"*"` 整份恢复与 `> 200` 单元分批同步、OPFS 双标签隔离、StrictMode、硬件三档与降档状态机）；
   - **生产包与真实 GPU 浏览器验收**（`Mac16,8 M4 Pro` 分别记录 Chrome Metal 与真实 Safari 独立版本，在 `make webui-sync` 后的 Go 二进制服务上跑 `frontend/scripts/creative-image.e2e.mjs`）：
     - 冷导航画布零加载 `creative-image` 引擎/Worker/WASM 网络请求；打开编辑器验证 JPEG 与 WebP（含非 SIMD 回退）生产包真实编解码；
     - `I0` 冻结 `60MP / 10 层` 与 `67MP / 20 层` 夹具下分别记录预览首绘、冷开 `≤ 1 s`、热重开 `≤ 50 ms`、25%–200% 平移缩放稳态 `≥ 60 FPS (p95 ≤ 16.7 ms)`、多 Worker 后台高清收敛 `p95 ≤ 150 ms`；
     - 跨 `512` 块自由变换与跨 mip 旧新并集失效对比全量参考 `maxAbsDiff === 0`；
     - 三档动态预算（按真实池字节上限）与手动档位切换、`device.lost` 自动降档 + 丢旧代次回包 + OPFS 重建零差、无 WebGPU 诊断页 + `webgl2Preview.ts` 只读预览；
     - 两次无损导出解码 RGBA 零差、JPEG 显式铺底、WebP 魔数/MIME/扩展名核验，以及 **`104MP` 高熵 PNG 超 `320 MiB` 早停 + 整图编码器 Worker 抛错恢复 + 导出中页面重启恢复**；
     - 视觉计算值校验（`getComputedStyle` 核验 v6 token、零 `backdrop-filter`、零原生 `<select>`、`1440 / 1280 / 1024px` 净宽 `≥ 520px` 与 `< 1200px` 保留 `36px` 工具轨、画布快捷键隔离）。
3. **只读全仓门禁**：在干净工作树运行 `.lti/config.yaml` 全部四项只读检查（`backend-check`、`frontend-check`、`frontend-test`、`generate-check`）全部退出 0 且工作树零漂移；合并前主检出跑绿 `make check-merge`。

---

## 未决事项

| # | 问题 / 假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| 1 | Photoshop 2026 27 种混合模式最终逐像素误差容限（父 Epic 未决 `#4` 残余项） | `I1` 混合模式渲染与 PS 2026 参考图集误差判定 | `I1` 先按 `I0` 已归档 W3C / clean-room 公式与 27 模式矩阵自校并保证视口与导出逐像素零差；待 Owner 回传 PS 2026 哨兵出图后锁定精确容限并回归 | `I1` 终验或 `I3` 渲染验收前（不阻塞 `I1` 开工） |
| 2 | 活跃 Epic `canvas-collaboration-versioning` C2 若在 `I1` 实施期间合入 `develop` | 迁移号顺延、`WritebackImageExportInTx` / `PlaceImageExportInTx` 写入者署名参数 | `STAGE1_SHA` 与 Gate #2 合入前复核 `origin/develop` 最新迁移号及 `creativecanvas` 签名，按需顺延或传递署名 | `I1` Gate #2 合并前 |
| 3 | **【后续优化债务 · Owner 2026-12-08 拍板登记】** 普通画布上传与旧页面场景导出在库中共用三键全缺的 `{"kind":"staged"}` 无作用域记录 | 暂存候选的普通上传 vs 旧场景来源可区分度（不削弱具名场景/图像导出/图像预览的严格隔离） | 本次 `I1` 按方案 A 保留 `.lti/contracts/api.md:1130` 向后兼容；后续择机立项为普通画布上传补显式持久化用途标记，并规划历史无标记旧场景兼容路径的下线窗口 | 后续独立优化专项（不阻塞 `I1`–`I5`） |

## 第 6 批 · 可逆位图变换

- 在 `api/openapi.yaml`、两端生成物与 `backend/internal/creativeimagedoc/{model,ops,type,exports}.go` 落实 v5 可选来源，同账号检查清单与范围，属性恢复保持像素关联。使用现有 A2 持有表。显示根、原始根均纳入校验，失败整修订回滚。
- 编辑器 `frontend/src/creative-image/ImageEditor.tsx`、`engine/compositor.ts`、`engine/geometry.ts`、`engine/shaders/resample.wgsl` 、`ui/LayerDock.tsx` 和 `state/{placement,apply,session,localPixels,undo}.ts` 负责绝对变换、限制采样区域、置入与编辑共用源图、两根草稿解析、撤销及冲突保留。旧像素层以首次变换前的像素为原始大小。原始大小清除旋转并保持中心，适应画布清除旋转后居中且小图不放大。确认前只预览，取消无写入。
- 用 `backend/internal/creativeimagedoc/model_test.go`、`backend/internal/platform/httpapi/creative_image_docs_test.go`、`frontend/scripts/creative-image-placement.test.ts`、`frontend/scripts/creative-image-session.test.ts` 和 `frontend/scripts/creative-image.e2e.mjs` 检查新旧文档、根校验、跨修订恢复、源像素复用、上传中连续编辑与真实浏览器重开。

## 参数化变换与旧修订兼容

新版编辑器在读取文档与修订、提交命令、预览和导出时声明 `image_render=affine-v1`。对含 sampling 的图层，服务端校验原图清单、变换范围和显示尺寸，在事务内只持有一次原图。旧客户端读写这些修订时收到 426。第 6 批的双清单表示继续用于旧修订，已经冻结的旧草稿请求可以原样重试。

视口保留原图和变换参数。导出、预览、裁切和合并沿用同一个精确合成器，按输出区域生成目标分块，使用已有 GPU 显存预算淘汰临时纹理。裁切和合并保存实际像素结果。可见层的采样参数进入导出指纹，恢复相同参数可恢复原指纹。

回归覆盖 `backend/internal/creativeimagedoc/gc_replay_test.go` 中的修订持有、`backend/internal/platform/httpapi/creative_image_docs_test.go` 中的读写兼容，以及 `frontend/scripts/creative-image-draft.test.ts`、`frontend/scripts/creative-image.e2e.mjs` 中的草稿恢复、零结果块上传和 PNG 对照。
