# Change 详细设计：`I1 · image-document-shell`

## 继承的设计

本设计承接已激活父 Epic `creative-image-editor`（UID `ecd775a0-4409-41a0-b1ac-5b558a54c3bc`，**批准基线 `design v2`** `0d574208ed66c2173fe9c6ab7437ab99258734f5`，`policy: serial`），前置串行子项 `I0 · image-editor-spike`（UID `5bb555d6-4c99-4557-a813-a4a007660c70`）已闭环合入 `origin/develop`。

- **继承的父 Epic 文档**：`proposal.md`、`roadmap.md`、`design.md`、`contracts.md`（全部 8 项 `I1` 共享契约已通过 `lti epic bind --deliver` 绑定，不在此复制正文）；
- **继承的探索与实测证据**：
  - 冻结视觉原型（主定稿布局 `01`）：`.lti/features/2026-10-22-creative-image-editor/discovery/research/ui-ux-prototype.md` 及 `.stitch/metadata.json`；
  - `I0` 实证报告：`.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/{summary.md,storage-gc.md,webgpu-compositor.md,perf-export.md,ps-baseline.md,shortcuts.md}`；
- **继承的项目既有契约与规范**：
  - 通用文档底座（`architecture: 通用文档底座`、`patterns: 文档类型端口`、`data: 通用文档`、`api: 读取文档 / 提交文档命令 / 列出文档修订 / 读取文档旧修订 / 回收站与彻底删除`）；
  - 画布与实时流（`api: 画布实时失效通知流`、`data: 导出图来源`）；
  - 视觉与门禁规范（仓库根 `DESIGN.md` v6、`.lti/config.yaml` 四项 100% 只读检查、`.golangci-complexity.yml`、`AGENTS.md`）。

`I1` 承接父 Epic `roadmap.md` 的全部 `I1` 交付项；`I2`（选区/蒙版编辑 UI/填充渐变）、`I3`（GPU Compute 画笔/橡皮/吸管/加深减淡）、`I4`（5 种调整图层 UI）与 `I5`（AI Native 助手/沙箱作画/`creative_image_jobs`/`run-changes`）明确留待后续串行子项，但在数据模型、后端校验与前端引擎解耦边界上完全前向兼容。

---

## 领域模型与业务规则

### 1. 聚合与一致性边界

| 聚合 / 边界 | 权威表与身份 | 一致性不变量 | 合法写入者 |
|---|---|---|---|
| **图像文档与每版持有** | `creative_documents` (`type_key='layered_image'`) + `creative_document_revisions` + `creative_image_document_manifests` | 先取账号写屏障 `LockCreativeWrite`，再锁 `creative_documents FOR UPDATE`：单元版本乐观校验 → 校验所有引用 `manifest_root_id` 及分块均 `ready` → 写 `layered_image` 内容修订、修订行与**该修订全部面的每版持有边**（含纯 `rename` 与 `restore`） | `creativeimagedoc`（经 `creativedocument` 命令外壳） |
| **不可变分块与暂存上传** | `creative_image_tiles` (`cimgt_<uuid>`) + `creative_image_tile_uploads` (`cimgtu_<uuid>`) + `creative_blobs` (`ccbl_<uuid>`) | 按 `(account_id, tile_hash, pixel_format, width, height)` 在 `state IN ('verifying','ready')` 范围建立**部分唯一索引**：并发同哈希首传仅允许一个已计费 `creative_blobs` 实体，失败/重复上传即时退还 `reserved_bytes`；进入 `deleting`/`deleted` 后自动让出活跃键，重传同哈希无需删除历史 tombstone | `creativeimagedoc` 分块上传服务；`creativemedia/gc.go` 仅负责过期/未持有回收 |
| **不可变分块清单** | `creative_image_manifests` (`m2_<sha256>`) + `creative_image_manifest_tiles` | `manifest_id = "m2_" + sha256(canonical(tile_edge, pixel_format, bounds, sorted(tx, ty, tile_id)))`；创建后只读不可变；**未挂入存活文档修订的孤儿清单不阻止底层 `creative_blobs` 被 GC 回收** | `creativeimagedoc` 清单构建入口 |
| **单调文档预览指针** | `creative_image_document_previews` (`PK (account_id, document_id)`) | `rendered_revision` 单调不减，不推进 `creative_documents.revision` 与 `unit_revs`，不触发 `creative_documents_notify`；受 `creativereference.LiveOwnerCondition` 保护，`purge` 时 `ON DELETE CASCADE` 释放旧预览图 | `creativeimagedoc` 预览写入接口 |
| **画布导出与来源写回** | `creative_nodes` / `creative_node_versions`（`creativecanvas` 聚合） | 经 `creativecanvas` 独立命令事务落新 `core.image` 节点或向来源节点追加可撤销版本；`based_on` 仅在采用成功时写入，来源过时状态由多类型 `ExportFreshness` 读时计算 | `creativeimagedoc` 编排 → `creativecanvas` 命令层落盘 |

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
- **容量红线（`413 creative_size_limit`）**：单文档图层数 `≤ 512`（确保单元总数 `≤ 4096`；首期基线性能验证至 20 像素层 + 20 蒙版，前端超过 20 层弹出清晰容量提示）、单清单非空瓦片数 `≤ 4096`、单文档当前快照全部引用面非空瓦片槽位合计 `≤ 40960`、序列化快照 `≤ 512 KiB`（实测 8192² 20 层 + 20 蒙版约 `3.6 KiB`）。
- **枚举与树约束**：
  - `kind`：`I1` 接受 `"pixel" | "group"`（`I4` 扩展 `"adjustment"`）；`parent_id` 非 null 时必指向存在的 `"group"` 且树无环；同父兄弟 `order ≥ 0` 严格不重复；
  - `color_tag`：受控 7 档枚举 `"none" | "red" | "orange" | "yellow" | "green" | "blue" | "gray"`（拒绝任意十六进制）；
  - `blend_mode`：27 种 Photoshop 混合模式（`normal`, `dissolve`, `darken`, `multiply`, `color_burn`, `linear_burn`, `darker_color`, `lighten`, `screen`, `color_dodge`, `linear_dodge`, `lighter_color`, `overlay`, `soft_light`, `hard_light`, `vivid_light`, `linear_light`, `pin_light`, `hard_mix`, `difference`, `exclusion`, `subtract`, `divide`, `hue`, `saturation`, `color`, `luminosity`），仅 `kind == "group"` 额外允许 `"pass_through"`；
  - `opacity`, `fill_opacity ∈ [0, 1]`（有限数）；`mask` 字段在 `I1` 后端前向校验（`density ∈ [0, 1]`、`feather ∈ [0, 250]`、`default_fill ∈ {"white","black"}`、可选 `manifest_root_id` 为 `r8` 清单）以支撑 `I1` 必跑的带蒙版 40,960 槽位级 PG17 恢复验证与 `I2` 无迁移衔接；
  - `source_origin`：仅在 `Empty` 创建时写入（从 `core.image` 节点打开时由后端校验节点存在且 `content_revision_id` 匹配后冻结），后续命令不可篡改。

### 3. 单元划分（`creativedocument.Type.Units`）

| 单元名 | 归属字段 | 冲突隔离意义 |
|---|---|---|
| `meta` | 文档标题（底座保留） | 重命名不与像素/图层属性冲突 |
| `canvas` | `canvas.{width,height,ppi,color_space}` | 画布尺寸与裁切独立并发 |
| `layers` | 集合单元：图层存在性、`parent_id`、`order` | 新增/删除/重排/分组按集合单元串行保护 |
| `layer:<id>` | 图层属性（`name`、`visible`、`color_tag`、`blend_mode`、`opacity`、`fill_opacity`、`locked_*`、`offset_x`、`offset_y`、蒙版元数据） | 移动偏移与混合模式改动轻量提交，不与像素面互撞 |
| `layer:<id>:pixels` | `pixel_bounds` + `manifest_root_id`（仅 `kind="pixel"`） | 像素编辑/自由变换/破坏性裁切单独锁定，撤销仅切换不可变根 |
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
  在 `document.go:create` 与 `command.go:persist` 完成 `insertRevision` 与 `insertRefs` 后调用。原因：纯 `rename` 或仅含 `meta` 的 `restore_units` 不会触发 `Type.Apply`/`RestoreUnits`，而 `Apply`/`RestoreUnits`/`AfterRestore` 执行时尚未插入新 `creative_document_revisions` 行。引入 `PersistHook` 后，**每个修订（含 `rename` 与整份 `restore`）**均在 `creative_document_revisions` 落库后写入完整 `creative_image_document_manifests` 持有边，既满足外键引用完整性，也为未来按修订历史清理留足正确性保证。
- **双进程注册**：`backend/cmd/server/main.go` 与 `backend/cmd/creative-worker/main.go` 均导入 `creativeimagedoc`；`cmd/server/main.go` 启动时同时调用 `creativecanvas.RegisterExportFreshness("scene", creativescene.Freshness{})` 与 `creativecanvas.RegisterExportFreshness("layered_image", creativeimagedoc.Freshness{})`（保留 `SetExportFreshness` 作为 `"scene"` 兼容包装，零破坏既有测试）。
- **Go 增量复杂度纪律**：严格拆分校验、锁内事务、对象读写与 HTTP 编排为小函数，每函数严守 `.golangci-complexity.yml`（`funlen ≤ 100 行 / ≤ 60 语句`、`gocognit ≤ 30`、`nestif < 6`），不留无解释 `nolint`。

### 2. 前端分层与解耦边界（`frontend/src/creative-image/`）

- **`engine/`（纯 TypeScript + 原生 WGSL，严禁 import `react` / `three` / `Canvas2D` / `Date.now`）**：
  - `profile.ts`：硬件画像探测、自适应 `requiredLimits` 申请与三档动态显存/Worker 池预算器（+ 本地手动档位 `auto | low | high` 与连续掉帧/`device.lost` 自动安全降档）；
  - `device.ts`：WebGPU 设备生命周期、`device.lost` 检测与重建回调、无 WebGPU 诊断能力检测 + 轻量只读 WebGL2 预览适配；
  - `shaders/*.wgsl`：原生 WGSL Compute 着色器（27 种混合模式 + `pass_through`/隔离组合成、跨块零差仿射重采样、降采样 mip 生成、全屏视口呈现）；
  - `compositor.ts`：视口合成金字塔、`belowCache`、跨 mip 与上层非线性依赖脏区精准失效、scissor 局部重绘、非阻塞 rAF 调度器（**交互帧严禁 `onSubmittedWorkDone` 与同步 `await fetch`**）；
  - `export.ts`：最大 `4096×64` 条带 256 B 对齐离屏回读流水线（单 `≤ 1 MiB` 读回缓冲在途）与故障即时资源销毁。
- **`workers/`（1–8 并行 ES Module Web Worker 池，严禁 `Canvas2D`）**：
  - `pool.ts`：按性能档位动态扩缩 `1–8` 个 Worker，支持优先级队列（视口可见高清砖 > 预取环 > 后台脏砖编码保存）；
  - `tileWorker.ts`：`LTI1` 24 B 固定头封装/解析、RFC 1950 `zlib`（`fflate` / 原生流）无损直通编解码、原始直通像素 SHA-256 计算、OPFS `SyncAccessHandle` 脏砖持久化读写；
  - `exportWorker.ts`：流式接收条带回读，编码 PNG（流式 `fflate`）、JPEG（`@jsquash/jpeg` + 强制显式铺底合成）、WebP（`@jsquash/webp` + 魔数/MIME 强核验），异常/OOM 时由宿主 `worker.terminate()` 立即回收内存。
- **`state/`**：
  - `session.ts`：StrictMode 安全共享会话（`attach`/`detach` 延迟清理）、OPFS 脏砖登记与重启恢复、多标签静默心跳 SSE + `since_revision` / `?units=...` / 清单根哈希差集同步（同修订同值引用保稳）、单在途命令 outbox（`Idempotency-Key` + `{after}` 链接 + 409 参数重放 / 像素另存「未合并的改动」）、本人撤销栈（`Cmd+Z`/`Cmd+Shift+Z` 仅撤销本人，像素撤销直接切回旧不可变清单根零重传）、分组历史预览与整份恢复、空闲单调修订预览上传；
  - `keymap.ts`：统一键位表（唯一真值源，驱动菜单/提示/快捷键分发），所有浏览器保留键提供可点击 UI 入口与 `I0` 初始候选替代键（`Shift+T` / `Shift+W` / `Shift+N` / `Alt+点击新建`）。
- **`ui/`（锁定主定稿布局 `01`，遵循 `DESIGN.md` v6）**：
  - `layout.ts`：复用/对齐 `creative-scene/layout.ts` 三档桌面协议与 `MIN_VIEWPORT_WIDTH = 520px`，显式声明 `< 1200px` 保留 `36px` 左侧工具轨（与 3D `TPANEL_WIDTH.narrow = 0` 差异）并将右侧属性图层坞与 `AgentPanel` 设为互斥自动收纳；
  - `ImageEditor.tsx`（`React.lazy` 入口）：40px 顶栏（含性能档位设置、历史抽屉开关、0 图层禁用的 `--primary` 导出按钮）、36px 动态工具选项栏、左侧紧凑工具轨（仅含 `I1` 真实工具：移动 `V`、自由变换、裁切 `C`、抓手 `H`、缩放 `Z`）、中央 8K 视口（含空文档引导、骨架态、WebGPU 诊断页与 `device.lost` 恢复横幅）、右侧属性与图层坞（共享 `DarkroomSelect` / `SplitHandle`）、新建图层弹窗（7 档颜色标记 + 动态中性色填充）、置入图片弹窗（本机/资产库/画布节点）、历史抽屉与导出弹窗。

---

## 关键机制

### 1. A2 像素分块二进制格式（`LTI1`）、上传查缺与并发单次入账

**24 字节小端固定头 `LTI1`**（前后端字节级一致，杜绝魔数漂移与 zip 炸弹）：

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
| `16..19` | 4 B | `uint32 LE` | 压缩负载长度 `compressed_len === total_len - 24`（`≤ 2,097,128 B`） |
| `20..23` | 4 B | `uint32 LE` | 字节 `[0..19]` 的 IEEE CRC-32 |
| `24..` | `compressed_len` | `zlib` | 原始直通（非预乘 alpha）像素行优先字节流 |

**查缺、并行直传与并发去重时序**：
1. **批量查缺**（`POST /api/v1/creative/image-tiles/lookup`，每批 `1..256` 项，携带 `document_id`）：在只读事务中按 `(account_id, tile_hash, pixel_format, width, height)` 查 `creative_image_tiles` 与 `creative_blobs`——仅当 `tile.state='ready' AND blob.state='ready'` 且（被存活文档持有 OR `staged_expires_at > clock_timestamp() + interval '5 minutes'`）返回 `"ready"` + `tile_id`；若存在活跃未过期上传返回 `"verifying"`；`deleting`/`deleted` 或已过期返回 `"missing"`。
2. **创建直传会话**（`POST /api/v1/creative/image-tiles/uploads`，`Idempotency-Key` 必填，每批 `1..64` 项）：锁序 `LockCreativeWrite` → 验证 `document_id` 存在且不在回收站 → 复查是否已 `ready`/`verifying`（已 `ready` 直接返回 `tile_id` 且 0 预留）→ `creative_media_quotas FOR UPDATE` 预留本批缺失块 `declared_size` 合计 → 对每个缺失块生成 `staging_key = creative-v2/<account>/tile-staging/<upload_id>` 并经 `versionedfs.InitMultipart` + `AuthorizePart(part=1, 10m)` 签发直传 `PUT` URL（兼容 `local` 与 `oss`）→ 插入 `creative_image_tile_uploads`（`state='uploading'`, `expires_at = now + 24h`）。
3. **客户端多 Worker 池并行直传**：`1–8` 个 Worker 并发 `PUT` 至签名 URL 收集 `etag`。
4. **批量完成与同步防炸弹校验**（`POST /api/v1/creative/image-tiles/uploads/complete`，`Idempotency-Key` 必填，每批 `1..64` 项）：
   - **事务外 I/O**：逐项 `versionedfs.ListParts`（断言恰 1 分片且实长 `== declared_size ≤ 2 MiB`）→ `CompleteMultipart` → `OpenVersion` 流式解析 24 B `LTI1` 头 → `io.LimitReader(zr, raw_len+1)` 有界解压并验证 Adler-32、精确长度与直通像素 SHA-256（原样保留 `alpha=0` 隐藏 RGB）→ 分配 `blob_id = ccbl_<uuid>` 先短事务插入 `creative_blobs (state='verifying')` 再事务外 `PublishVerified` 落最终对象（记 `object_version`）；任一校验失败立即 `DeleteCurrent` 清理暂存、短事务释放 `reserved_bytes` 并标 `failed`。
   - **短事务结算与并发同哈希单一计费**：锁序 `LockCreativeWrite` → 按 `id` 排序锁 `creative_image_tile_uploads FOR UPDATE` → `creative_media_quotas FOR UPDATE`：
     - 查活跃部分唯一索引 `(account_id, tile_hash, pixel_format, width, height) WHERE state IN ('verifying','ready')`：
       - **无获胜者**：插入 `creative_image_tiles (state='ready', blob_id, staged_expires_at = now + 24h)`，更新 `creative_blobs (state='ready', quota_booked_at = now)`，结算配额（`reserved_bytes -= upload.reserved_bytes`，`stored_bytes += actual_size`），标上传 `completed`；
       - **并发竞争已有获胜者**：释放本上传 `reserved_bytes`（不加 `stored_bytes`），标冗余 `creative_blobs` 为 `deleting`（`quota_booked_at IS NULL`，20 分钟宽限由 GC 物理删除），标上传 `completed` 并指向获胜者 `tile_id`！
5. **批量只读票据与不可变读取**：`POST /api/v1/creative/image-tiles/read-tickets`（`1..256` `tile_id`）返回 10 分钟 HMAC 签名 URL `/api/v1/creative/image-tiles/{tile_id}?ticket=...`；`GET /api/v1/creative/image-tiles/{tile_id}` 取 `RequireCreativeMediaRead`（`LockCreativeRead` 共享锁）+ `creative_blobs FOR SHARE (state='ready')` + 插入 120s `creative_blob_read_pins` 后按精确 `object_version` 流式返回，附 `Cache-Control: private, max-age=31536000, immutable`。

### 2. A2 清单构建、每版持有与三时点 GC 状态机

- **清单构建**（`POST /api/v1/creative/image-manifests`）：支持整表（`tiles: [{tx, ty, tile_id}]`）或增量补丁（`base_manifest_id` + `put` + `remove`）。锁内核验 `base_manifest_id` 与所有 `tile_id` 属本账号且 `state='ready'`、格式与 `tile_edge` 统一、边缘瓦片尺寸符合逻辑边界、总槽位 `≤ 4096`，规范排序后计算 `m2_<sha256>`，幂等 `INSERT ... ON CONFLICT DO NOTHING` 写入 `creative_image_manifests` 与 `creative_image_manifest_tiles`。
- **文档提交与恢复持有**：
  - `Apply` / `RestoreUnits` 在文档行锁内核验新快照全部引用 `manifest_root_id` 存在且其下每个 `tile_id` 处于 `state='ready'`（防止暂存块竞态进入 `deleting`），校验总槽位 `≤ 40960`；
  - `PersistHook.AfterPersist` 在 `creative_document_revisions` 落库后同事务将新修订全部非空面 `(account_id, document_id, revision, face, manifest_id)` 写入 `creative_image_document_manifests`（覆盖 `Apply`、`rename`、`restore_units` 与整份 `restore`）。
- **锁序（严禁颠倒防死锁）**：
  `LockCreativeWrite` → `creative_documents FOR UPDATE`（或画布锁）→ `creative_image_tile_uploads` / `creative_upload_candidates` → `creative_image_manifests` / `creative_image_tiles` → 按 `id` 升序的 `creative_blobs` → `creative_media_quotas`。
- **GC 谓词扩展（`creativemedia/gc.go` + `creativereference/projection.go`）**：
  - `blobHolders`（`gc.go:66-70`）增加 3 条 `EXISTS`：
    1. 存活文档修订持有边：`creative_image_document_manifests → creative_image_manifest_tiles → creative_image_tiles (blob_id = creative_blobs.id)`；
    2. 未过期已验证暂存块：`creative_image_tiles (blob_id = creative_blobs.id AND state='ready' AND staged_expires_at > clock_timestamp())`；
    3. 活跃分块上传：`creative_image_tile_uploads (blob_id = creative_blobs.id AND state IN ('uploading','verifying'))`；
  - 既有第 4 条 `creative_blob_read_pins` 自动保护正在下载读取的分块；
  - `markUnheldBlobs` 将待删 blob 关联的 `creative_image_tiles.state` 同步置为 `'deleting'`（立即释放部分唯一索引，客户端查缺不再返回该块，允许同哈希重传）；
  - `finishBlobDeletion` 在 `DeleteCurrent` 物理删除成功后单次释放 `stored_bytes` 并同步置 `creative_image_tiles.state = 'deleted'`；对象删除失败保留计费并按 10 分钟退避重试；
  - GC 周期同时清扫过期 `creative_image_tile_uploads (state='uploading' AND expires_at <= clock_timestamp())`，释放 `reserved_bytes` 并中止远端分片；
  - `creativereference/projection.go` 的 `LiveOwnerCondition` 新增 `creative_image_document_previews` 持有检查，保证预览图不被误删且 `purge` / 替换后自动回收。

### 3. `320 MiB` 作用域大导出推广、单调预览、写回原节点与多类型过时检测

- **作用域推广**：
  - `creativestaging` 新增 `ImageExportTarget{CanvasID, DocumentID, DocumentNodeID, SourceNodeID?}` 与 `ImagePreviewTarget{DocumentID}`；
  - `creativestaging.Lock` 扩展过滤 `target_snapshot->'scene_export' IS NULL AND target_snapshot->'image_export' IS NULL AND target_snapshot->'image_preview' IS NULL`；`creativemedia/candidates.go:AdoptCandidate` 同样拒绝非空 `ImageExport` / `ImagePreview`；保留 `LockSceneExport` 对旧无作用域场景上传的向后兼容，新增严格匹配作用域的 `LockImageExport` 与 `LockImagePreview`；
  - `creativemedia.Target` 增加 `ImageExport` / `ImagePreview` 分支；`validateTargetInTx` 校验 `document_id`（及画布节点归属）属本账号且不在回收站；`uploadMaxBytes` 在 `kind=="image" && (target.SceneExport != nil || target.ImageExport != nil)` 时放行 `320 MiB`（`335,544,320 B`），`ImagePreview` 与普通图片仍限 `50 MiB`；`GET /creative/media-capabilities` 新增 `image_export_max_bytes`（`335544320`）、`max_image_edge`（`20000`）、`max_image_pixels`（`104857600`）；`worker.go` 与 `verify.go` 在 `320 MiB + 1 B` 触发 `ErrSizeLimit` 并彻底清理暂存目录与释放预留配额。
- **单调预览上传**（`POST /api/v1/creative/documents/{id}/image-preview`，`Idempotency-Key` 必填）：
  - 校验 `rendered_revision ∈ [1, head.Revision]` 与 `LockImagePreview`，不推进 `creative_documents.revision`；若库内已有 `existing.rendered_revision > rendered_revision`，消费/丢弃迟到暂存并返回 `200 {applied: false, current_rendered_revision}`，绝不倒退覆盖；否则更新 `creative_image_document_previews` 并消费暂存候选；`Summary()` 返回 `{width, height, layer_count, preview_content_revision_id?, preview_rendered_revision?}` 供画布 `core.layered_image` 卡片渲染缩略图。
- **导出落新节点与连续写回原节点**（`POST /api/v1/creative/documents/{id}/image-exports`，`Idempotency-Key` 必填）：
  - 请求体冻结：`canvas_id`、`document_node_id`、`document_revision`、`upload_id`、`mode: "new_node" | "writeback_source"`、`format: "png" | "jpeg" | "webp"`、`quality?`、`matte_color?`、`title?`，以及 `mode == "writeback_source"` 时的 `source_node_id`、`expected_source_content_revision_id`、`expected_data_revision`；
  - 服务端按 `document_revision` 读取文档快照（拒绝 0 图层空文档），计算确定性合成指纹 `imgv1:<sha256>`（计入画布尺寸、所有可见图层/组顺序、混合模式、不透明度/填充不透明度、偏移、逻辑边界、像素与蒙版清单根及导出 `matte_color` 等影响像素的参数，不计入隐藏图层名称或本地性能档位），构造 `ImageExportBasedOn{source_type: "layered_image", document_id, document_revision, content_revision_id, export_params, fingerprint}`；
  - **`mode == "new_node"`**：在 `creativecanvas.PlaceImageExportInTx` 中锁画布与 `LockImageExport`，复用 `exportOrigin` 避让算法在文档节点旁建 `core.image` 节点（含 `based_on`）并执行 `applyBatchAs`（自带 `expandGroups()`）；
  - **`mode == "writeback_source"`**：在 `creativecanvas.WritebackImageExportInTx` 中**先校验来源节点**（复用 `PrepareImageEditInTx` 锁检查：`source_node_id` 为 `core.image`、当前 `content_revision_id == expected_source_content_revision_id`、无 `ActiveExecutionID`、`data_revision == expected_data_revision`）——**若任一校验失败，直接返回 `409`（`creative_image_edit_source_changed` / `creative_image_edit_node_busy` / `creative_version_conflict`）且不消费暂存候选**，前端据此展示「来源节点已变更，可改存为新图片节点」并复用同一个 `upload_id` 立即改发 `mode: "new_node"`；校验通过后锁定并消费 `LockImageExport`，调用扩展版 `ApplyWritebackInTx`（创建可撤销 `NodeVersion`、写 `based_on` 进 `node.Config`、`fitMediaSize` 并调用 `expandGroups()` 同步扩展父组），返回 `{change_id, node_id, version_id, content_revision_id, node_data_revision}` 供前端刷新本页基线支持连续第二次写回。
- **多类型 `ExportFreshness` 端口**：
  - `creativecanvas` 将单例 `exportFreshness` 推广为 `map[string]ExportFreshness`（`RegisterExportFreshness(typeKey, f)`；保留 `SetExportFreshness(f)` 路由至 `"scene"`）；
  - `exportSource(n Node)` 解析 `node.Config.based_on`：无 `source_type` 或 `source_type == "scene"` 按既有 `SceneExportBasedOn` 读取（`SceneExportOf` 严格排斥 `source_type == "layered_image"`，保证 `creativeagent/context.go:722` 零误判）；`source_type == "layered_image"` 解析为 `ImageExportBasedOn` 并分发至 `"layered_image"` 的 `ExportFreshness`；
  - 画布节点视图保留 `based_on_state` 并新增可选只读字段 `based_on_source_type?: "scene" | "layered_image"`，使画布过时角标能准确展示「文档已更新」与「场景已更新」。

### 4. 非阻塞原生 WGSL 合成内核、动态硬件预算与跨 mip 精准失效

- **管线架构与绑定约束**：
  - 沿用 `I0` 实证零差的单 pass 4 采样纹理（`bottom`, `top`, `mask`, `lut`）+ 1 storage 纹理 + 16 B uniform 乒乓 Compute 架构（`@workgroup_size(8, 8)`），在默认基线（`8192` 边长、`≤ 16` 采样纹理、`256 MiB` 单缓冲）下 100% 可运行；适配器支持更高能力时（如 M4 Pro Chrome `16384 / 48`、Safari `16384 / 44`）通过 `requiredLimits` 自适应申请以放大图集页与合批上限。
  - **27 种混合模式 + 穿透/隔离组**：按 `I0` 实证直通 alpha 合成方程实现（`alpha == 0` 保留隐藏 RGB）；`dissolve` 按文档绝对整数坐标 `(docX, docY, layerSeed)` 做确定性 PCG 哈希，不读帧号或墙钟时间；隔离组（`blend_mode != "pass_through"`）分配池化临时纹理先内部合成再与下层混合，穿透组直接透传底图。
  - **自由变换零接缝重采样**：交互拖动期以 GPU 仿射采样实时预览（不改瓦片清单）；确认时按 `I0` `seam.wgsl` 规则以文档绝对像素中心 `vec2f(dest) + 0.5` 做逆变换，按 4 角逆映射外扩 1–2 px 邻域并截断至源边界，保证跨 `512` 块与整图参照 `maxAbsDiff === 0`。
- **零阻塞 PS 级视口调度**：
  - 交互 rAF 帧**严格零 `await device.queue.onSubmittedWorkDone()`、零同步 `await fetch`**；
  - 维护两级常驻缓存：① **文档粗级 mip 金字塔**（冷开优先拉取或降采样生成，≤ 1 s 首次可见）；② **视口合成金字塔 + 活动层下方静态层缓存 `belowCache`**；
  - 25%–200% 平移/缩放时，当前 rAF 帧立即用已驻留高清合成块或粗级 mip 绘制（稳态 `≥ 60 FPS`，`p95 ≤ 16.7 ms`），同时将视口内缺失高清砖按距视口中心距离排序投递给 `1–8` Worker 池异步拉取 + 解压 + `queue.writeTexture`，就绪后下一帧无缝渐进贴换（本机/热缓存收敛 `p95 ≤ 150 ms`）；
  - **跨 mip 与上层依赖精准失效**：任一图层脏区更新或属性变化时，记录脏矩形并按相同降采样与滤波邻域规则（含相交上层非线性混合/隔离组），仅失效并 scissor 重绘受影响像素的各级 mip、视口合成金字塔与 `belowCache`（与独立全量合成 `maxAbsDiff === 0`）。
- **三档动态硬件预算器与手动性能档位**：

| 档位 | 自动画像触发判据（`adapter.limits` / `adapter.info` / `hardwareConcurrency` / `deviceMemory`） | 显存瓦片与金字塔缓存池 | 并行 Worker 池 | 预取环策略 |
|---|---|---:|---:|---|
| **`High`** | 独显或 Apple Silicon Pro/Max/Ultra，且 `maxTextureDimension2D >= 16384` 且核数 `≥ 10`（可用时 `deviceMemory >= 8`） | `768 MiB – 1.5 GiB`（按设备上限夹逼） | `4–8` | 宽 2 圈视口外预取 + 常用 mip 热驻留 |
| **`Standard`** | 现代核显/中配独显，`maxTextureDimension2D >= 8192` 且核数 `≥ 6` | `256 – 384 MiB` | `2–4` | 标准 1 圈预取 |
| **`Low`** | 低配核显、SwiftShader 软件渲染、低核数，或运行时触发安全降档 | `192 MiB`（`I0` 验证底线） | `1–2` | 最小视口内加载 + 严格默认基线 |

  - 本地偏好键 `creative-image-perf-profile:v1` 存储 `"auto" | "low" | "high"`（对应 UI 文案 **「自动（推荐）/ 省内存 / 高性能」**，不入文档快照）；
  - **运行时自动安全降档与 `device.lost` 恢复**：若连续 30 帧出现非换砖导致掉帧或显存分配失败，自动降一档并提示；捕获 `device.lost` 后立即降档、展示顶部恢复横幅、保留内存与 OPFS 未提交脏砖，点击或自动重建 `GPUDevice` / 管线 / 纹理并从清单根 + OPFS 脏砖精确复原（重建前后输出 `maxAbsDiff === 0`）。

### 5. 多标签同步、OPFS 脏砖、本人撤销与 `104MP` 导出恢复

- **多标签同步（防心跳重绘）**：订阅画布既有 `onCanvasInvalidate`（不新开 SSE），节流后分页调用 `GET /documents/{id}/revisions?since_revision=<rev>` 获取增量修订清单，仅通过 `GET /revisions/{rev}?units=<changed_units>` 拉取变动单元，并通过 `POST /image-manifests/batch-get` 按清单根哈希差集仅拉取新增/变更的 `tile_id`；收到空闲心跳或同修订无实质变化时严格复用 Zustand `base` 对象引用，杜绝触发 GPU 缓存重建。
- **OPFS 脏砖保护与异步保存**：任何修改像素的操作（自由变换确认、破坏性裁切、置入图片、中性色填充）先同步更新内存脏块并异步落盘 OPFS（`creative-image/<docId>/dirty/`），再由多 Worker 池在后台完成 `LTI1` 压缩、SHA-256、批量查缺、并行直传、清单构建与单在途 outbox `commands` 提交；仅当文档命令确认提交后清理对应 OPFS 脏砖（若 OPFS 写失败在状态栏明示未落盘状态并保留内存副本与 `beforeunload` 拦截）。
- **像素冲突与本人撤销**：参数单元 409 沿用 `creative-scene` 的冲突分组与「重新应用 / 放弃」；像素单元 409 不做像素合并，以服务端权威版本为准并将本地未提交像素另存为新图层「未合并的改动」；`Cmd+Z` / `Cmd+Shift+Z` 严格仅撤销/重做摄影师本人修订（像素撤销提交 `restore_units` 切回旧不可变 `manifest_root_id`，零重传），若期间被他人推进该单元则跳过并明示写入者。
- **`104MP` 超 `320 MiB` 与整图编码器 OOM 恢复**：
  1. GPU 按最大 `4096×64` 条带 256 B 对齐读回，每次仅 1 条（`≤ 1 MiB`）Transferable 送入独立 `exportWorker`；
  2. PNG 用 `fflate` 流式 `Zlib`；JPEG 检测到输出含 `alpha < 255` 时，在弹窗中**强制显式确认铺底色**（默认白/黑/自定义）后在导出前铺底再送 `@jsquash/jpeg`；WebP 送 `@jsquash/webp` 并逐字节核验 `RIFF....WEBP` 魔数（若回落为 PNG 魔数必须在结果中明确告知实际格式为 PNG）；
  3. 编码后字节超过 `335,544,320 B`（`320 MiB`）、服务端返回 `413 creative_size_limit` 或 Worker 抛出 `RangeError` / `WebAssembly.RuntimeError` / 进程 OOM 中断时：立即 `exportWorker.terminate()`、销毁离屏 GPU 纹理/缓冲、取消未完成暂存上传（释放预留配额），**保持文档当前修订与 OPFS 脏分块零受损**，并在导出弹窗展示 `--danger` 内联恢复卡提供「降低输出分辨率重试」「切换显式铺底 JPEG 重试」「切换 WebP（高质量）重试」，绝不静默缩图或降质。

---

## 局部设计与偏差

1. **`creativedocument.PersistHook` 轻量端口扩展**：为保证纯 `rename`、仅 `meta` 单元恢复及整份 `restore` 同样拥有完整的每版 A2 持有边，且让 `creative_image_document_manifests` 能直接挂外键至 `creative_document_revisions (ON DELETE CASCADE)`，在 `creativedocument/registry.go` 新增零耦合可选接口 `PersistHook`。既有 3 个文档类型无需改动。
2. **与 `canvas-collaboration-versioning` C2 的当前对齐**：实查 `origin/develop @ 0d574208` 确认 C2 尚未建档合入，`creativecanvas` 尚无 `actor_kind`/`source_run_id`/`change_reason`。`I1` 的写回入口基于现行 `creativecanvas` 事务签名并主动补齐 `expandGroups()`，待后续 C2 落地时统一升级署名字段，不虚构未存在列。
3. **左侧工具轨在 `I1` 仅展示已实装工具**：遵循 Epic `design.md`「绝不放未实现禁用占位图标」原则，`I1` 工具轨仅渲染移动 `V`、自由变换入口、裁切 `C`、抓手 `H`、缩放 `Z` 及置入入口；`I2`/`I3` 再按既定 11 槽位顺序渐进注册选区、蒙版、填充渐变、吸管、画笔、橡皮擦与加深减淡。
4. **共享暗房组件无损抽离**：将 `DarkroomSelect` 与 `SplitHandle` 移至 `frontend/src/creative-canvas/components/` 并添加通用 `.cc-darkroom-panel` 作用域样式，在 `frontend/src/creative-scene/components/` 保留薄重导出与 CSS 兼容引用，确保 `creative-scene-workspace-shell.test.ts:28` 与全部既有场景测试零回归。
5. **`based_on_source_type` 只读辅助字段**：为避免画布对图像文档导出图误显示「场景已更新」，在 `CreativeCanvasNode` 保留既有 `based_on_state` 的同时新增可选只读 `based_on_source_type`（`"scene" | "layered_image"`），旧客户端忽略即可，完全向后兼容。

---

## 接口与数据契约

- **契约状态**：扩展交付父 Epic v2 全部 8 项已批准契约（无破坏性变更），均已通过 `lti epic bind --deliver` 绑定，归档时合入项目 `.lti/contracts/` 并同步更新 `.lti/contracts/glossary.md`：
  - `architecture: 图像文档模块`、`data: 图像文档`、`data: 像素分块`、`api: 图像文档命令`、`api: 上传像素分块`、`api: 导出图像文档`、`patterns: 图像编辑器分块着色`、`data: 导出图来源`（保留原场景章节，追加 `### 图像文档分支`）。
- **OpenAPI 新增端点清单**（`api/openapi.yaml`，tag `creative-foundation`，`make generate` 生成 `api.gen.go` / `tool_schemas.gen.go` / `schema.d.ts`，并在 `httpapi` 手写注册）：
  - `POST /creative/image-tiles/lookup`
  - `POST /creative/image-tiles/uploads`（`Idempotency-Key`）
  - `POST /creative/image-tiles/uploads/complete`（`Idempotency-Key`）
  - `POST /creative/image-tiles/read-tickets`
  - `GET /creative/image-tiles/{tile_id}`（ticket 鉴权，挂 `registerCreativeMediaBytes` 路由组）
  - `POST /creative/image-manifests`
  - `POST /creative/image-manifests/batch-get`
  - `POST /creative/documents/{id}/image-preview`（`Idempotency-Key`）
  - `POST /creative/documents/{id}/image-exports`（`Idempotency-Key`）
  - 扩展 `CreativeDocument` `oneOf`（新增 `layered_image` 分支）、`CreativeActionAddNode.type_key`（新增 `core.layered_image`）、`CreativeMediaUploadTarget`（新增 `image_export` / `image_preview`）、`CreativeMediaCapabilities`（新增 `image_export_max_bytes` / `max_image_edge` / `max_image_pixels`）、`CreativeCanvasNode`（新增可选 `based_on_source_type`）。

---

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/platform/store/migrations/0090_creative_image_document.up.sql` | 新增 | 扩展 `creative_contents_kind_check`；建 A2 6 张表、部分唯一索引、外键级联与查询索引 |
| `backend/internal/platform/store/migrations/0090_creative_image_document.down.sql` | 新增 | 含非空数据防破坏性回滚守卫、逆序删表与恢复 `0087` 约束 |
| `backend/internal/platform/store/creative_image_document_migration_test.go` | 新增 | 验证 `0090` 升级、约束、非空拒绝回滚与空库干净回滚重升 |
| `backend/internal/platform/store/creative_graph_migration_test.go` | 修改 | 更新最新迁移回滚标签列表（前置 `0090`） |
| `backend/internal/platform/store/creative_library_migration_test.go` | 修改 | 更新最新迁移回滚标签列表（前置 `0090`） |
| `backend/internal/platform/store/creative_scene_tool_task_trigger_migration_test.go` | 修改 | 回滚链头先回滚 `0090` 再验证 `0089` |
| `backend/internal/creativecontent/content.go` | 修改 | `restrictedKinds` 加 `layered_image`；`Payload` 加 `LayeredImage json.RawMessage` 与校验分支 |
| `backend/internal/creativedocument/registry.go` | 修改 | 新增可选接口 `PersistHook` |
| `backend/internal/creativedocument/document.go` | 修改 | `create` 落库后调用 `PersistHook.AfterPersist` |
| `backend/internal/creativedocument/command.go` | 修改 | `persist` 落库后调用 `PersistHook.AfterPersist` |
| `backend/internal/creativeimagedoc/` | 新增 | 完整图像文档包：`type.go`、`model.go`、`ops.go`、`restore.go`、`view.go`、`tiles.go`、`tile_verify.go`、`manifests.go`、`preview.go`、`exports.go`、`fingerprint.go` 及全面单测/PG17 集成测试 |
| `backend/internal/creativestaging/staging.go` | 修改 | 新增 `ImageExportTarget`、`ImagePreviewTarget`、`LockImageExport`、`LockImagePreview`；收紧 `Lock` 过滤条件 |
| `backend/internal/creativemedia/model.go` | 修改 | `Target` 增加 `ImageExport`/`ImagePreview`；`Capabilities` 增加大导出与像素上限字段 |
| `backend/internal/creativemedia/service.go` | 修改 | `validateCreate`、`validateTargetInTx`、`uploadMaxBytes`、`Capabilities` 推广图像导出 `320 MiB` 与预览 `50 MiB` |
| `backend/internal/creativemedia/candidates.go` | 修改 | `AdoptCandidate` 禁止误采用 `ImageExport` / `ImagePreview` 作用域候选 |
| `backend/internal/creativemedia/gc.go` | 修改 | `blobHolders` 增补 A2 持有边/未过期暂存块/在途上传；`markUnheldBlobs`/`finishBlobDeletion` 同步 `creative_image_tiles.state`；清扫过期 `creative_image_tile_uploads` 释放预留 |
| `backend/internal/creativereference/projection.go` | 修改 | `LiveOwnerCondition` 增补 `creative_image_document_previews` |
| `backend/internal/creativecanvas/scene_exports.go` | 修改 | 推广 `ExportFreshness` 为按 `type_key` 注册表（保留 `SetExportFreshness` 兼容）；新增 `ImageExportBasedOn`、`PlaceImageExportInTx`；`SceneExportOf` 排斥 `layered_image` |
| `backend/internal/creativecanvas/image_edit.go` | 修改 | 新增 `WritebackImageExportInTx`（复用锁定与版本追加、写入 `based_on`、`fitMediaSize` 并调用 `expandGroups()`） |
| `backend/internal/creativecanvas/node_view.go` | 修改 | 节点视图补可选 `based_on_source_type` |
| `backend/internal/platform/httpapi/creative_documents.go` | 修改 | 手写注册图像文档预览、导出与错误映射；复用通用文档路由 |
| `backend/internal/platform/httpapi/creative_image_docs.go` | 新增 | 手写注册分块查缺/上传/完成/读票据/清单与无鉴权 ticket 二进制读取（接入 `router.go`） |
| `backend/internal/platform/httpapi/router.go` | 修改 | 在 `registerCreativeMediaBytes` 挂载 `GET /creative/image-tiles/:tile_id` |
| `backend/cmd/server/main.go` | 修改 | 导入注册 `creativeimagedoc` 并注册 `layered_image` `ExportFreshness` |
| `backend/cmd/creative-worker/main.go` | 修改 | 导入注册 `creativeimagedoc` 供 GC 与通用文档层识别 |
| `api/openapi.yaml` | 修改 | 新增分块/清单/预览/导出端点与 schema，扩展 `CreativeDocument` / `add_node` / `Capabilities` / `Target` / `CreativeCanvasNode` |
| `backend/internal/platform/httpapi/api.gen.go` | 生成 | `make generate` 自动更新 |
| `backend/internal/creativecanvas/tool_schemas.gen.go` | 生成 | `make generate` 自动更新 |
| `frontend/src/api/schema.d.ts` | 生成 | `make generate` 自动更新 |
| `frontend/package.json` | 修改 | 锁定添加 `fflate@0.8.4`、`@jsquash/jpeg@1.6.0`、`@jsquash/webp@1.5.0`、`@webgpu/types` |
| `NOTICE` | 修改 | 补录上述新增开源库与 clean-room 算法上游来源及许可 |
| `frontend/tsconfig.app.json` | 修改 | 接入 `@webgpu/types` 与 Worker 类型边界（保持 `erasableSyntaxOnly` / `verbatimModuleSyntax`） |
| `frontend/vite.config.ts` | 修改 | 确保 Vite 8 ES Module Worker 与 `.wasm` 资产在 `vite build` + `webui-sync` 下正确打包 |
| `frontend/scripts/creative-image-shading.test.ts` | 新增 | 2D 原生 WGSL 独立 AST 静态守卫（零修改原 `creative-scene-shading.test.ts`） |
| `frontend/src/creative-canvas/components/DarkroomSelect.tsx` | 新增 | 从 `creative-scene` 抽离的共享暗房下拉控件（原路径留重导出） |
| `frontend/src/creative-canvas/components/SplitHandle.tsx` | 新增 | 从 `creative-scene` 抽离的共享暗房分栏拖手（原路径留重导出） |
| `frontend/src/creative-scene/components/DarkroomSelect.tsx` | 修改 | 改为薄重导出共享控件，保持场景测试与导入零回归 |
| `frontend/src/creative-scene/components/SplitHandle.tsx` | 修改 | 改为薄重导出共享控件 |
| `frontend/src/creative-image/` | 新增 | 完整前端模块：`engine/`、`workers/`、`state/`、`ui/`、`api.ts`、`ImageEditor.tsx`、`image.css` |
| `frontend/src/creative-canvas/editor/WorkspacePage.tsx` | 修改 | `core.layered_image` 懒加载入口、`editingImage` 快捷键隔离、`AgentPanel` 停靠让位、从图片节点创建并打开 |
| `frontend/src/creative-canvas/editor/CanvasView.tsx` | 修改 | 创建菜单加图像文档、`core.image`「图片编辑」菜单加「在编辑器中精修」、`core.layered_image` 预览卡片与 `based_on_state` 差异文案 |
| `frontend/src/creative-canvas/editor/outbox.ts` | 修改 | 注册 `core.layered_image` 默认动作/尺寸与非乐观投影排除 |
| `frontend/src/creative-canvas/editor/KindIcon.tsx` | 修改 | 添加 `core.layered_image` 图标 |
| `frontend/src/creative-canvas/editor/NodeOutline.tsx` | 修改 | 大纲列表识别 `core.layered_image` |
| `frontend/src/creative-canvas/editor/outline.ts` | 修改 | 筛选类型加 `core.layered_image` |
| `frontend/src/creative-canvas/editor/nodeKind.ts` | 修改 | 节点类型中文标签加 `layered_image` |
| `frontend/scripts/creative-image-*.test.ts` | 新增 | 前端状态机/撤销/同步/布局/编码/键位单测（自动入 `make test-frontend`） |
| `frontend/scripts/creative-image.e2e.mjs` | 新增 | Playwright 真实 GPU 浏览器验收脚本（60MP/67MP 60 FPS、`device.lost`、104MP 超限/OOM 恢复、视觉 token 计算值） |

---

## 验证与交付

1. **后端 PG17 集成与并发验证（`[track: backend]` 交付 `STAGE1_SHA` 前必绿）**：
   - **先于物理删除放行的强制 PG17 回放**（使用 `storetest.NewURL(t)`，严守 `store-tx-callback-no-fatal` 与 `pgx-tx-no-query-while-rows-open`）：
     1. 并发同哈希首传（多 goroutine 屏障）仅建 1 个计费 blob，其余释放预留；
     2. 暂存 TTL 过期与提交竞争仅一方获胜；
     3. `409` 冲突回滚保旧持有且暂存未丢；
     4. 20 层 + 20 蒙版共 **40,960 槽位** 带蒙版旧版恢复双向 `EXCEPT ALL` 零差（含错根负例）；
     5. 进出回收站保留配额，两份共享分块文档先后 `purge` 后 GC 仅在第二次 `purge` 后释放共享块且配额恰好归零一次；
     6. `DeleteCurrent` 失败重试不重复扣配额；`deleting`/`deleted` 状态块查缺返回 `missing` 且重传同哈希成功；
     7. 过期未完成分块上传被 GC 清扫并归还 `reserved_bytes`；
   - **导出与过时集成测试**：验证 `50 MiB`、`320 MiB`、`320 MiB + 1 B`（`ErrSizeLimit` + 清理暂存）、普通无作用域上传超 `50 MiB` 被拒、单调预览拒绝落后修订覆盖、落新节点与连续两次写回来源节点（含 `expandGroups`、来源被改冲突保候选改落新节点）、`based_on_state` 在修改/恢复同指纹/回收站/`purge` 下精准切换且不误伤 `creativeagent` 的 `SceneExportOf`；
   - **后端门禁**：`make generate-check` + `make check-go PKG=./internal/creativeimagedoc/... ./internal/creativedocument/... ./internal/creativecontent/... ./internal/creativemedia/... ./internal/creativestaging/... ./internal/creativereference/... ./internal/creativecanvas/... ./internal/platform/store/... ./internal/platform/httpapi/...`（含 `lint-go-complexity` 0 issues）。
2. **前端静态守卫、单测、真实 GPU 性能与视觉验收（`[track: frontend]` 交付 `CANDIDATE_SHA` 前必绿）**：
   - 静态守卫：`frontend/scripts/creative-image-shading.test.ts` 与既有 `creative-scene-shading.test.ts` 同绿，验证 `vite build` 画布入口块 0 字节 `creative-image` 光栅引擎代码；
   - 单测：`make test-frontend` 全绿（含状态机/OPFS/本人撤销/同修订引用保稳/跨 mip 失效逻辑/硬件预算器三档映射/键位表/`LTI1` 头编解码与异常样本）；
   - **真实浏览器与 GPU 验证**（`Mac16,8 M4 Pro` Chrome Metal + Safari，使用 Node `v24.12.0`）：
     - `I0` 冻结 `60MP / 10 层` 与 `67MP / 20 层` 夹具下 25%–200% 平移缩放稳态 `≥ 60 FPS (p95 ≤ 16.7 ms)`、冷首绘 `≤ 1 s`、热重开 `≤ 50 ms`、多 Worker 后台高清收敛 `p95 ≤ 150 ms`；
     - 跨 `512` 块自由变换（旋转/缩放）与跨 mip 底层改动失效对比全量参考 `maxAbsDiff === 0`；
     - `auto / low / high` 三档预算与手动切换、默认 `8192 / ≤ 16` 底线模式、`device.lost` 自动降档与 OPFS 脏砖无损重建、无 WebGPU 诊断页（WebGL2 预览）；
     - 导出两次无损解码 RGBA `maxAbsDiff === 0`、JPEG 透明铺底显式确认、Safari WebP 魔数回落 PNG 显式提示、**`104MP` 高熵 PNG 超 `320 MiB` 与整图编码器 OOM 两条完整恢复用例**；
     - 视觉计算值校验（`getComputedStyle` 核验 `.cc-workspace` v6 token、零 `backdrop-filter`、零原生 `<select>`、`1440 / 1280 / 1024px` 下 `viewportWidth ≥ 520px` 与 `< 1200px` 保留 `36px` 工具轨）并对照冻结主定稿 `01`。
3. **只读全仓门禁**：在干净工作树运行 `.lti/config.yaml` 四项只读检查（`backend-check`、`frontend-check`、`frontend-test`、`generate-check`）全部退出 0，合并前主检出跑绿 `make check-merge`。

---

## 未决事项

| # | 问题 / 假设 | 影响的设计或交付 | 解决方式 | 最晚解决时点 |
|---|---|---|---|---|
| 1 | Photoshop 2026 27 种混合模式最终逐像素误差容限（父 Epic 未决 `#4` 残余项） | `I1` 混合模式渲染与 PS 2026 参考图集误差判定 | `I1` 先按 `I0` 已归档 W3C / clean-room 公式与 27 模式矩阵自校并保证视口与导出逐像素零差；待 Owner 回传 PS 2026 哨兵出图后即刻锁定精确容限并回归 | `I1` 终验或 `I3` 渲染验收前（不阻塞 `I1` 开工） |
| 2 | 活跃 Epic `canvas-collaboration-versioning` C2 若在 `I1` 实施期间合入 `develop` | `WritebackImageExportInTx` 与 `PlaceImageExportInTx` 的 `actor_kind` / `change_reason` 署名参数 | `I1` 后端在提交 `STAGE1_SHA` 与 Gate #2 合入前核对 `origin/develop` 上 `creativecanvas` 最新签名，若 C2 已先合入则同步传递写入者署名 | `I1` Gate #2 合并前 |
