# Change 详细设计

## 继承的设计

- **父 Epic 批准基线**：`creative-image-editor` 批准版本 v1（`66a7a9b5ce3109e21dabbb332ce432536460262b`，`state: active`，`policy: serial`）：
  - `proposal.md`：Phase 1（`I0`–`I5`）边界与 `AC-1`–`AC-8`（尤其 `AC-3` 渲染一致性、`AC-4` 中性灰修图、`AC-5` 大导出上限、`AC-7` 8K 性能与稳定性）；
  - `design.md`：「不变量 I1–I8」、「关键机制 §1–§2、§4–§5」、「验证与交付」与「未决事项 `#1`–`#6`、`#8`」（未决事项 `#7` 独立表 `creative_image_jobs` 与 `#9` 工作台布局 `01` 已由 Owner 于 2026-12-08 锁定，本次不再重复讨论）；
  - `roadmap.md`：`I0` 行与「`I0` 穿刺清单（1–6）」；
  - `discovery/research/phase1-redteam-review.md`（`EURI-4` 红队评审：`B1`、`R1`、`R2`、`R3`、`N1`、`N2`）与 `discovery/research/editor-and-ai-options.md`。
- **仓库既有代码与契约真值（2026-12-08 `origin/develop` 实测核对）**：
  - 通用文档快照与单元硬上限：`backend/internal/creativedocument/document.go:36-37,256,265,308-316`（`maxSnapshotBytes = 512 << 10 = 524,288 B`，`maxUnits = 4096`）、`command.go:457-535`、`trash.go:71-106`；HTTP 写请求体上限 `backend/internal/platform/httpapi/creative_canvas.go:265`（`1 << 20 = 1 MiB`）与 `.lti/contracts/api.md:168,196`。
  - 媒体上限、暂存与 GC：`backend/internal/creativemedia/config.go:27-46`（`ImageMaxBytes = 50 MiB`、`SceneExportMaxBytes = 320 MiB`、`MaxImageEdge = 20000`、`MaxImagePixels = 10240 * 10240`、`QuotaLimitBytes = 20 GiB`、`PartSize = 8 MiB`、`MaxParts = 100`）、`model.go:32-38`、`service.go:136-198,246-265,367-410`、`worker.go:309,592`、`candidates.go:100-106`、`verify.go:38-44,184-221`、`gc.go:36-45,62-72,226-267`、`backend/internal/creativestaging/staging.go:33-53`、`backend/internal/creativereference/projection.go:46-64`、`backend/internal/creativecontent/content.go:50,133-196`。
  - 着色器契约与静态守卫：`.lti/contracts/patterns.md:93-145`（`patterns: 场景着色写法`）与 `frontend/scripts/creative-scene-shading.test.ts:12,21-22,49,85-93`。
  - 项目前端依赖基线：`frontend/package.json`（`three@0.186.1`、`react@19.2.7`、`vite@8.1.1`、`playwright@^1.58.2`、`typescript@~5.9.0`、`oxlint@^1.71.0`）；`frontend/vite.config.ts`（不把非 `index.html` 独立 HTML 打包入 `dist/`）；`frontend/tsconfig.app.json:27`（仅 `include: ["src"]`）。
- **先例与项目记忆**：
  - 穿刺组织模式沿用已归档先例 `scene-webgpu-spike`（R0）与 `scene-trace-spike`（S0）：开发服务器独立穿刺页 + 测量脚本 + 结束前 `git mv` 归档进 `discovery/research/prototype/`；
  - 遵循 `.lti/memory/lessons/2026-10-21-webgpu-perf-warm-shader-cache.md`（冷/热着色器编译分离测法）、`2026-10-24-webgpu-16-textures-metal-only.md`（Metal 16 纹理绑定硬限）、`2026-10-26-tsl-sample-in-divergent-branch-nan.md`、`2026-10-26-three-storage-buffer-release.md`、`2026-10-27-tsl-loop-fn-hoisted-in-branch.md`、`2026-12-04-three-rttnode-floor-vs-round-fractional-dpr.md` 与 `2026-10-21-epic-revise-sync-planning-root.md`；
  - 沿用 R0 `environment.md` 已在同机验证的 Playwright WebGPU 启动参数（Metal：`--use-angle=metal --ignore-gpu-blocklist --enable-gpu`；SwiftShader WebGPU：`--use-angle=swiftshader --enable-unsafe-swiftshader --enable-unsafe-webgpu --use-webgpu-adapter=swiftshader`；Safari：`open -a Safari` + 本地结果回传）及已知限制（Safari `toDataURL` 不支持 WebP 编码）。

本次交付为纯技术穿刺（`behavior: none`），不新增或变更生产领域聚合与对外契约。

## 领域模型与业务规则

本次不引入新的生产领域对象，所有模型验证均围绕父 Epic `design.md` 的不变量 `I1`–`I8` 与既有后端硬边界展开：

- **不变量校验目标**：
  - `I1`（只引用不可变像素）与 `creativedocument` 硬边界：`len(json.Marshal(payload)) ≤ 524,288 B`、`len(unitRevs) ≤ 4096`、HTTP 命令请求体 `≤ 1,048,576 B`；历史修订引用的分块与清单根在 `Purge` 前绝不可被 GC 误删，在最后持有方 `Purge` 或上传中断 TTL 到期后必须可被 GC 回收并恰好释放一次配额。
  - `I3`（显示即导出 / 确定性合成）：同一快照与参数下，视口分块合成与离线分条导出、以及连续两次导出，**解码后的直通 8 位 RGBA 像素必须逐像素完全一致（`maxAbsDiff === 0`）**；溶解混合模式按文档整数像素坐标 `(x, y)` 确定性哈希，不读时间或帧号。
  - 像素保真红线：分块编解码与像素比对全程使用**直通（straight / unpremultiplied）8 位 sRGB RGBA**，**严禁经 Canvas2D `putImageData`/`getImageData` 或预乘路径中转**（验证 `alpha = 1, 2, 16, 128` 往返 RGB 0 bit 失真）。

## 模块职责与协作

穿刺实施期分四个隔离工作区，交付前全部收束进本 Change 的 `discovery/research/` 目录：

```mermaid
flowchart LR
  GEN[确定性 8K 夹具生成器<br/>fixtures/] --> W1[工作组 1：容量/编码/GC 验证<br/>storage-gc.md]
  GEN --> W2[工作组 2：WebGPU 穿刺页<br/>frontend/spike-image.html<br/>frontend/spike/image/]
  GEN --> W3[工作组 3：8K 交互与导出基准<br/>perf-export.md]
  GEN --> W4[工作组 4：PhotoCraft WASM<br/>仓库外 /tmp 隔离编译<br/>photocraft-wasm.md]
  PS[工作组 5：PS 输入套件与比对器<br/>ps-reference-kit/] --> W2
  W2 --> W6[工作组 6：浏览器快捷键探针<br/>shortcuts.md]
  W1 & W2 & W3 & W4 & PS & W6 --> SUM[summary.md + epic-revise-draft/<br/>+ git mv 原型入 prototype/]
```

- **确定性夹具与脚本（Node / Browser 共用纯 ESM）**：产出可复现的 8K 像素瓦片与校验套件，避免将数百 MB 原始图片提交进 Git。
- **临时前端穿刺页（`frontend/spike-image.html` + `frontend/spike/image/`）**：通过 URL 查询参数（如 `?case=limits|composite|seam|export|brush|device-lost|shortcuts&engine=tsl|wgsl|webgl2&tile=256|512&limits=default|max&cold=1`）切换各穿刺场景；Playwright 测量脚本位于 `frontend/spike/image/measure/`，输出结构化 JSON 与必要对比裁片至 `discovery/research/`；任务 `5.1` 结束时整体 `git mv` 至 `discovery/research/prototype/`。
- **仓库外临时隔离目录（`/tmp/photocraft-wasm-spike/`）**：仅用于工作组 4 限时编译 PhotoCraft 引擎 crate，严禁修改本仓 `frontend/package.json` 或新增 Cargo 工程文件。
- **父 Epic v2 修订草案隔离目录（`discovery/research/epic-revise-draft/`）**：存放可直接应用于父 Epic 的修订全文与新增目标契约草案；`I0` 实施分支**绝不直接改写** `.lti/features/2026-10-22-creative-image-editor/{design.md,contracts.md,proposal.md,roadmap.md,meta.json}`，避免破坏 `I0` 自身的 `designBinding.version === 1` 与 `lti verify` / `lti close` 校验。

## 关键机制

### 1. 确定性 8K 基准文档与真实照片熵分布生成器

为回应红队 `B1` 与 `R2`（透明块与均匀灰无法代表真实照片，纯随机噪声又过于极端），`discovery/research/fixtures/generate.mjs` 提供固定种子（PRNG 如 SplitMix32 / Mulberry32）的确定性图像与分块生成器，按需在内存中按块流式生成像素（避免一次性分配 >2 GiB 爆内存）：

| 基准档位 | 尺寸 | 像素数 | 层数与蒙版配置 | 主要服务 |
|---|---|---|---|---|
| `seam-1k` | `1024 × 1024` | 1.05 MP | 4 层（底图 + 旋转图 + 羽化蒙版 + 曲线/色相调整层） | 工作组 2 跨块边界零误差对照 |
| `portrait-60mp` | `9504 × 6336` | 60.22 MP | 10 层 / 20 层（含 50% 灰柔光层、非默认蒙版与 5 类调整层） | 工作组 1、2、3 8K 核心人像基准（宽 `> 8192`） |
| `square-8k` | `8192 × 8192` | 67.11 MP | 10 层 / 20 层 + 20 蒙版（40 份满幅清单） | 工作组 1、2、3、4 8K 1:1 密集压力基准 |
| `max-10k` | `10240 × 10240` | 104.86 MP | 10 层 / 20 层（平台 `MaxImagePixels` 上限） | 工作组 1 快照边界、工作组 2 分条导出、工作组 3 `320 MiB` 导出边界 |

每种高分辨率基准提供 4 种像素熵剖面：
1. **纯净棚拍人像分布**：平滑渐变肤色/背景 + 局部锐利五官/发丝高频带（低–中熵）；
2. **高细节自然/织物纹理分布**：多尺度程序化 fBm + 锐利边缘 + 细密纹样（中–高熵）；
3. **胶片颗粒人像分布**：剖面 1 叠加真实感高斯/胶片微颗粒（高熵，模拟高 ISO 原片）；
4. **合成高熵反例**：固定种子伪随机 RGBA8（呼应红队 `R2`，标定最坏压缩上界）。

另附 1 组低透明直通 alpha 测试条（`alpha ∈ {0, 1, 2, 4, 16, 128, 255}` × 高饱和 RGB），用于工作组 1 无损编解码与工作组 5 像素比对器的 0 bit 失真校验。

### 2. 工作组 1：8K 分块存储、`512 KiB` 快照防超限、无损编解码与三时点 GC 闭环

#### 2.1 分块清单存储方案对照（响应 B1）

在 `256 × 256` 与 `512 × 512` 两种分块边长下，实测对比三套方案（所有方案均遵守 `creativedocument/document.go:36-37` 的 `maxSnapshotBytes = 524,288 B`、`maxUnits = 4096` 与 `httpapi/creative_canvas.go:265` 的 `1 MiB` 请求体上限）：

| 方案 | 文档快照内每层像素/蒙版载荷 | 核心验证重点 |
|---|---|---|
| **A1（优先评估）：外置不可变清单根（复用 `creative_content_revisions`）** | 仅存轻量 `manifest_revision_id` + 包围盒 + 块数 + 根哈希（每层约 ~180 B） | 复用底座 `Snapshot.Refs` → `creative_document_content_refs` 持有清单修订；再经 `creative_content_revision_refs` 或专表衔接分块 blob；核查 `creative_content_revisions` 单清单载荷是否受 `maxScenePayload = 512 KiB` 约束及 `10240² @ 256px`（1600 块 ≈ 115 KiB）是否有余量 |
| **A2（优先评估）：外置不可变清单根（独立 `creative_image_tile_manifests` + `creative_image_tiles` 表）** | 仅存轻量 `manifest_hash` / `manifest_id` + 包围盒 + 块数（每层约 ~160 B） | 单表直接按 `(account_id, manifest_hash)` 去重；必须显式设计每版文档持有映射表（随 `document.purge` 清理）并扩展 `creativemedia/gc.go` 的 `blobHolders`；对比单层改 1 块重写整张清单 vs 分块页（Chunked/HAMT）的 50 步历史写入放大 |
| **B（对照组）：内联紧凑清单 + 硬上限冻结** | 直接将 `x,y -> sha256`（或紧凑 base64url / 短索引表）写入快照 JSON | 精确测出在覆盖 `I5` 沙箱 `paint_source`（每作画层最高 `64 KiB` 代码 + 参数）与文档外壳后，严格不撞 `524,288 B` 所能承诺的最大「尺寸 × 层数 × 蒙版数」组合边界及拒绝时机 |

**四步全链路校验脚本**（以与 `creativedocument` 真实约束 1:1 等价的校验逻辑执行并输出 JSON 证据）：
1. **新建**：写入 10 层与 20 层 + 20 蒙版 8K 密集文档，记录完整快照字节、命令体字节、单元总数、GC 持有行数与耗时；
2. **单脏块保存**：仅修改单层 1 个分块，记录增量命令体字节、新快照字节、新写入存储字节、未变层复用率与耗时；
3. **另标签重开与增量同步**：模拟全量 `Read` + 收到空载荷 `invalidate` 后经 `since_revision` 与 `units` 差集解析变更清单根哈希的往返字节与耗时；
4. **恢复带蒙版旧版**：回滚至较早含蒙版修订，核验快照载荷、引用重挂、单元数与恢复后分块完整性。

#### 2.2 无损分块 Worker 编解码、上传协议与 OPFS 评估

- **编解码矩阵（在真实 Chrome 与 Safari 的 Web Worker 内实测）**：
  1. 原始直通 RGBA8 + 原生 `CompressionStream('deflate')` / `DecompressionStream('deflate')`；
  2. 原始直通 RGBA8 + 纯 JS/WASM `fflate`（zlib/deflate）或 `zstd`（如评估引入须说明包体积与许可）；
  3. 纯 JS 直通 RGBA8 无损 PNG（不经 Canvas2D）；
  4. 无损 WebP（显式记录 Safari 不支持原生编码的兼容性边界）。
- **必测指标**：`256²` 与 `512²` 单块及 60MP/67MP 整层（256–950 块）Worker 编解码耗时（中位数/p95）、压缩比（3 类真实照片分布 + 50% 灰单块去重）、Worker 内存峰值，以及**低透明像素测试条往返 `maxAbsDiff === 0` 硬断言**。
- **上传与暂存策略分析**：
  - 对比「服务端代理批量上传（多 tile 打包或 HTTP/2 并发）」与「对象存储预签名直传（复用 `creativemedia` `versionedfs.PartAuthorization` 模式）」在 60MP 首次上传（~256–950 块）与单笔增量（1–9 块）下的往返次数、延迟、服务端内存压力与阿里云 OSS 签名开销；
  - 定义批量缺失分块查询接口形态（如按内容哈希批次查询，50% 中性灰柔光层仅 1 个唯一哈希）与连续笔触提交合并窗口建议（如 300–800 ms 或抬笔即合并）；
  - 实测 Chrome 与 Safari 下 OPFS（`navigator.storage.getDirectory()` + Worker `createSyncAccessHandle`）写入/读取 50 个脏块的耗时，评估「仅内存脏块 + 后台异步上传」vs「OPFS 未提交副本抗刷新/`device.lost` 崩溃」的收益与复杂度；
  - 明确分块结构校验（同步校验头部/尺寸/解压长度防压缩炸弹 vs 异步校验）与账号 `20 GiB` 配额计费口径（按实际压缩字节入 `stored_bytes` 并去重计费）。

#### 2.3 三时点 GC 持有闭环与锁序设计（响应 R1）

在 `storage-gc.md` 中绘制完整状态机并明确每条转移的事务边界与表锁顺序（严守项目既定锁序，防止与 `creativemedia/gc.go` 死锁）：

```text
[1. 分块上传暂存（带 staging TTL，预留配额）]
   ├── 上传中断 / 命令 409 未提交 / TTL 到期 ──> 暂存过期 ──> GC 标记 deleting（宽限期）──> 物理删除并释放配额
   └── [2. 文档命令提交（单事务：校验分块归属当前账号且已过结构校验 → 写入新修订与该版持有行 → 转正入 stored_bytes）]
         ├── 文档继续编辑产生后续修订 ──> 旧修订仍保留各自持有行（历史可读可恢复）
         ├── 文档移入回收站（trash）──> 仅置 trashed_at，所有历史持有行完整保留（untrash 可完全恢复）
         └── [3. 彻底删除（purge）] ──> 同事务删除文档、全部修订及全部持有行
               ├── 仍有其他文档/修订共享同一内容哈希分块 ──> 仍存活（不可回收）
               └── 已无任何持有方 ──> GC 锁 blob 行重查 unheldBlob ──> 标 deleting（booked grace）──> 事务外删对象 ──> 事务内置 deleted 并恰好释放一次配额
```

并给出 `I1` 必实现的 6 项容器集成测试规程：① 两文档共享相同哈希分块；② 仅旧修订独占的分块；③ 上传中断孤块 TTL 清理；④ 文档提交与 GC `markUnheldBlobs` 并发交错；⑤ 移入回收站再恢复；⑥ 两共享文档依次 `purge`（首次后存活可恢复，二次后恰好回收并释放一次配额）。

### 3. 工作组 2：WebGPU 分块 mip 合成、≤16 绑定、TSL vs WGSL 与跨块一致性（响应 R3）

#### 3.1 设备 `limits`、视口裁剪与分块 mip 驻留

- 在参考设备 M4 Pro（Chrome Metal + Safari）及 SwiftShader 上记录完整适配器与设备 `limits`（区分 `requiredLimits: {}` 默认档与适配器上限档）：`maxTextureDimension2D`、`maxSampledTexturesPerShaderStage`、`maxStorageTexturesPerShaderStage`、`maxTextureArrayLayers`、`maxBufferSize`、`maxStorageBufferBindingSize`。
- 设计固定边长（`256` / `512`）分块 LRU 显存池 + 多级 mip（L0 `1:1`、L1 `1/2`、L2 `1/4`、L3 `1/8` 等），仅将当前视口可见分块与对应缩放 mip 上传显存，任何文档尺寸（含 `9504×6336` 与 `10240×10240`）均**绝不申请边长 `> 8192` 的单张 GPU 纹理**。
- **≤16 纹理绑定硬守卫**：合成器采用「逐层或每批固定 `K` 层乒乓（ping-pong）累加」策略，池化复用 `2` 张（或穿透/隔离组栈深 `≤ 4` 张）临时分块渲染目标/存储纹理；**每着色阶段绑定数硬封顶 ≤ 8（远低于 16 上限）**，在真实 Metal GPU 上用 20 层像素 + 20 蒙版（共 40 张输入图）实测零黑屏、零校验错误，并记录实际峰值显存（macOS `footprint` + 显式分配统计）。

#### 3.2 着色写法实测对比：three.js TSL vs 原生 WebGPU WGSL Compute

在同一 8K 分块基准上构建两条最小可测管线并公平对比：

| 对比维度 | 路线 T：three.js `WebGPURenderer` + TSL（`three@0.186.1`） | 路线 W：原生 WebGPU API + WGSL Compute（零 three 依赖） |
|---|---|---|
| 功能覆盖 | 27 种混合模式 + 穿透/正常组 + 剪贴/图层蒙版 + 5 种调整图层（Curves 256×1 LUT / Levels / HSL / Brightness-Contrast / Color Balance） | 同等完整覆盖 |
| 关键指标 | 冷编译 / 热编译耗时（按 lesson `webgpu-perf-warm-shader-cache` 加随机常量去缓存）、8K 视口帧时间、8K 分条导出耗时、显存峰值、`I5` 画布按需加载增量包体积 | 同口径实测对比 |
| 工程与坑点 | 核查 TSL 在 27 分支 `Switch`/`.toVar()`、存储缓冲释放（lesson `three-storage-buffer-release`）、`renderOutput` 预乘 alpha 行为与 `RenderTarget` 分数 DPR 下的稳定性 | 核查 WGSL `texture_2d_array` / `storageTexture` / 显式直通 alpha 精度控制、管线构建代码量与 Safari 26.x 兼容性 |
| 静态守卫边界 | 天然复用 `patterns: 场景着色写法` 与 `creative-scene-shading.test.ts`（但不享受零 three 轻量包） | 需在 `I1` 前经 Epic v2 修订明确 `creative-image/` 独立的 2D 光栅 WGSL 契约，并将 `frontend/scripts/creative-scene-shading.test.ts:12` 的 `creative-scene` 规则与 `creative-image` 清晰划界（同时为 `creative-image` 增设防 GLSL/WebGL 误用与无墙钟确定性守卫） |

#### 3.3 下层缓存失效、跨块边界零误差与分条回读导出

- **下层缓存与上层失效验证**：构造「底层照片 + 活动编辑像素层 + 上方曲线/色相调整层 + 上方正片叠底/柔光层」栈；编辑活动层单块后，校验下方缓存命中跳过重算，且上方所有相交块的非线性调整与依赖下方像素的混合层均被强制失效并重算，与全栈从底重算结果逐像素对比 `maxAbsDiff === 0`。
- **跨块边界像素一致性验证**：以 `seam-1k`（`1024×1024`）单 pass 整图渲染为参考真值，对比 `256` 与 `512` 两种分块网格合成结果，覆盖三类高危跨块场景：① 像素图层旋转 15° / 缩放 1.37×（双线性/双三次跨块邻域 halo 采样）；② 羽化半径 16 px 的图层蒙版跨块边界；③ 剪贴至旋转图层的非可分离混合模式 + 曲线调整层。**通过判据：全图及接缝 8 px 带内 `maxAbsDiff === 0`**。
- **分条/分块回读导出（突破 8192 边长与 256 MiB 缓冲上限）**：对 `9504×6336` 与 `10240×10240` 按分块或定高水平条带（如每条宽 ≤ 4096 或整块 512×512）离线渲染、经 `copyTextureToBuffer` + `mapAsync` 回读（显式处理 WebGPU 256 字节 `bytesPerRow` 对齐与直通 alpha），在 Worker 中流式拼接编码。校验：① 全程零 `> 8192` 纹理申请、零 `> 256 MiB` 单缓冲申请；② 连续两次导出解码后 RGBA 像素 `maxAbsDiff === 0`。
- **WebGPU 强制性 vs WebGL2 兜底评估**：在禁用 WebGPU 仅保留 WebGL2（`--use-angle=swiftshader` 或原生 Metal WebGL2）条件下实测 8K 10 层分块合成帧率、显存、直通 alpha 读回与隐藏标签页行为（结合 R0 `environment.md` 中 WebGL2 后台读回卡住先例），给出明确「是否允许强制 WebGPU + 明确环境诊断页」的决策依据交 Owner 拍板（回答未决 `#3`）。
- **`device.lost` 恢复验证**：在编辑产生若干未提交脏分块后主动触发 `device.destroy()` 模拟设备丢失，验证 CPU / OPFS 脏分块完好保留、重新请求 adapter/device 并重建管线与常驻分块后，视口与导出结果与未丢失前逐像素一致（`maxAbsDiff === 0`）。

### 4. 工作组 3：8K 端到端交互延迟与真实照片导出体积基准（响应 R2）

- **交互性能基准**（Mac16,8 M4 Pro，Chrome Metal 为主 + Safari 复核关键项）：
  - 在 `portrait-60mp`（`9504×6336`，10 层含蒙版与调整层）与 `square-8k`（`8192×8192`，10 层与 20 层）上实测并输出 JSON + 表格：
    1. 冷/热打开首帧就绪耗时（ms）；
    2. 平移与连续缩放（25% ↔ 200%）视口帧时间（avg / p95 / max ms）；
    3. 内置柔边圆与硬边圆画笔（半径 32 px / 128 px / 512 px，高速笔触模拟）单笔点到呈现延迟（avg / p95 ms）与脏块数；
    4. 曲线与色相/饱和度调整层滑块连续拖动 60 帧的帧率与帧时间（avg / p95 ms）；
    5. 单笔结束后增量保存总耗时（脏块编码 + SHA-256 + 本地模拟提交）；
    6. 峰值 JS Heap、Worker 内存与 GPU 进程 `footprint`。
  - 据实测提出 `AC-7` 的具体数值门槛与 Phase 1 单文档图层数上限建议。
- **真实照片导出体积与 `320 MiB` 策略**：
  - 对 4 种像素熵剖面 × 3 种尺寸（`8192×8192`、`9504×6336`、`10240×10240`）实测：
    - PNG（Worker 纯直通编码，对比 fast level 1–3 与 balanced level 6 的体积与耗时）；
    - JPEG（质量 85 / 92 / 95 / 100）；
    - WebP（无损与有损 85 / 92 / 95，明确实测 Chrome vs Safari 编码支持情况，确认 Safari 若缺乏原生 WebP 编码时是否需轻量 Worker 编码器或降级说明）。
  - 核对 `backend/internal/creativemedia/{config,model,service,worker,candidates}.go` 与 `creativestaging/staging.go` 的 `320 MiB` 大导出全链路改动点，核定高熵 `10240²` PNG 超 `320 MiB` 时的明确失败、预留配额回收、推荐切换 WebP/JPEG 重试及对 `20 GiB` 配额消耗的说明。

### 5. 工作组 4：PhotoCraft 引擎 WASM 限时对照组（响应 N1）

- **严格止损与隔离规则**：
  - 时间盒：**严格上限 2–4 小时**；
  - 目录隔离：全程在仓库外 `/tmp/photocraft-wasm-spike/` 克隆与编译，**严禁**向本仓提交 `Cargo.toml`、`.wasm` 二进制或修改 `frontend/package.json`。
- **执行步骤**：
  1. 锁定 `storytold/photocraft` 具体 commit SHA / tag 与许可证（Apache-2.0 / MIT），清点其 workspace crates，识别不依赖 `egui` 的核心渲染/画笔 crate；
  2. 若本机尚缺 `wasm32-unknown-unknown` 目标，按需执行 `rustup target add wasm32-unknown-unknown` 尝试最小编译；
  3. **若在时间盒内编译出可用 `.wasm`**：测量 raw / gzipped 体积、初始化耗时、在 `square-8k`（10 层）下测试 **wasm32 4 GiB 线性内存上限**压力、合成与画笔核心耗时，并评估将其挂接到我方外置分块清单/单元版本文档模型的接口耦合成本；
  4. **若触及硬阻塞**（如上游 crate 强耦合原生文件系统/多线程/egui 或超 2–4h 无法编通独立引擎接口）：立即止损，完整记录上游 SHA、失败命令、编译器报错摘要与架构解耦代价，写入 `discovery/research/photocraft-wasm.md`；
  5. 仅当 PhotoCraft WASM 在 8K 性能与体积上**显著优于自研 WebGPU 核心**且无需强绑定其内部文档/历史模型时，才在 `summary.md` 提请 Owner 重议选型。

### 6. 工作组 5：Photoshop 2026 一致性输入套件与解码 RGBA 比对框架（响应 N2）

由于参考机未安装 Adobe Photoshop 2026，且父 Epic `roadmap.md:50-51` 明确「Photoshop 参考图集提供」属于 Owner 质量验收协作项，`I0` 交付**即插即用的确定性输入套件、自动化采集脚本与像素比对工具**，在 Gate #2 前完成自校并在 Owner 回传参考图后一键标定最终误差阈值：

- **目录 `discovery/research/ps-reference-kit/`**：
  1. `generate-inputs.mjs`：确定性生成 8 位 sRGB（嵌入 sRGB IEC61966-2.1 ICC profile 或标准无偏差 sRGB）输入测试图（如 `512×512` 标定卡：多通道灰阶、高饱和原色/间色、中性 50% 灰 `#808080`、直通 alpha 渐变、模拟肤色暗部/中间调/高光渐变条）并输出 `inputs.sha256.json`；
  2. `cases.json`：精确参数向量矩阵，完整覆盖：
     - **27 种混合模式**（`opacity = 100%` 与 `50%`，含 `pass_through` vs `normal` 图层组对照）；
     - **5 种常规调整图层**：Curves（RGB S 曲线 + 单通道 R/G/B 控制点）、Levels（输入黑/灰/白 + 输出色阶）、Hue/Saturation（全图与红色范围，着色开/关）、Brightness/Contrast（现代模式与旧版核查）、Color Balance（阴影/中间调/高光 × 保持明度开/关）；
     - **加深 / 减淡**：阴影 / 中间调 / 高光 × 曝光 15% / 50% × 保护色调开/关（覆盖 50% 灰层与肤色渐变条）。
  3. `capture-ps2026.jsx` + `ps-capture-guide.md`：Photoshop 2026 ExtendScript 自动化出图脚本与人工逐项核对清单（硬性锁定 8 位/通道 sRGB IEC61966-2.1、关闭「用灰度系数混合 RGB 颜色」默认 sRGB 合成、关闭非预期抖动、导出直通 PNG）。
  4. `diff-rgba.mjs`：基于纯 Node/zlib 解码 PNG（**严禁经 Canvas2D 预乘 alpha**），逐像素计算 R/G/B/A 四通道的 `MAE`、`RMSE`、`MaxAbsDiff`、`> 1/255` 像素占比、`> 2/255` 占比、`> 4/255` 占比，并可输出放大差异热力图。
- **I0 内自校与阈值草案**：
  - 在 `I0` 内先用 `diff-rgba.mjs` 将工作组 2 的 GPU 着色器输出与 CPU float64 W3C Compositing / PhotoCraft（Apache-2.0）clean-room 公式真值逐项比对（要求可分离模式 `maxAbsDiff ≤ 1/255`、两次 GPU 导出 `maxAbsDiff === 0`）；
  - 据此在 `discovery/research/ps-baseline.md` 提出分级 PS 误差阈值草案（例如可分离混合模式 ≤ `1/255`、非可分离 HSL/明度与曲线样条/保护色调加深减淡 ≤ `2–4/255`，并区分整图平均差与极值占比），待 Owner 于 Gate #2 回传 PS 2026 参考图后直接运行 `diff-rgba.mjs` 落定最终数值。

### 7. 工作组 6：桌面浏览器可达替代快捷键实测（响应 N1）

- 在穿刺页新增 `?case=shortcuts` 交互探测面板，记录每次按下目标组合键时浏览器是否将 `keydown` 派发至页面、`event.preventDefault()` 是否生效、是否触发浏览器保留动作（新建无痕/新标签/关闭标签等），并探测 `navigator.keyboard?.lock` 在普通标签页与全屏模式下的实际支持与返回。
- 实测环境：本机 **Chrome** 与 **Safari**（普通标签页 + 全屏）；明确注明本机未安装 **Microsoft Edge**，基于 Chromium 引擎同源特性与公开 Edge 保留快捷键清单给出差异核查项，供 Owner 决定是否补做 Windows Edge 抽检。
- 覆盖清单：全部 Phase 1 Photoshop 2026 键位（`Cmd/Ctrl+Shift+N`、`Cmd/Ctrl+T`、`Cmd/Ctrl+W`、`Cmd/Ctrl+N`、`Cmd/Ctrl+J`、`Cmd/Ctrl+D`、`Cmd/Ctrl+Shift+I`、`Cmd/Ctrl+Z/Shift+Z`、`Cmd/Ctrl+0/1/+/-`、`Space+Drag`、`Alt+Click`、`[`/`]`、`{`/`}`、`0-9`、`D`/`X` 及 11 个工具单键）。
- 产出 `discovery/research/shortcuts.md`：给出「PS 2026 默认键位 → 浏览器拦截实测（Chrome / Safari / Edge 基线）→ 推荐普通标签页可达替代组合 → PS 原生指针/菜单入口（如 `Alt` 点击新建图层按钮）」完整对照表，并显式确认 **不以 PWA 安装阻塞 `I1`**。

### 8. 判定标准、原型归档与 Epic v2 修订草案

| 工作组 | 判定结果形态 | 可行标准 | 对应 Epic 未决事项 |
|---|---|---|---|
| 1 存储、快照上限与 GC | 可行 / 有条件可行 / 不可行 | 推荐外置清单根方案在 20 层含蒙版 8K 下快照远小于 `512 KiB`、单元 `≤ 4096`、命令体 `≤ 1 MiB`；Worker 无损直通 alpha 0 bit 失真；三时点 GC 状态机与锁序无死锁/漏释放 | `#1` |
| 2 WebGPU 合成与着色 | 可行 / 有条件可行 / 不可行 | 真实 Metal GPU 下 20 层+蒙版每 pass 采样纹理 `≤ 16`；TSL vs WGSL 有清晰同口径数据与 AST 守卫建议；跨块边界与上层失效 `maxAbsDiff === 0`；`9504` / `10240` 宽分条导出成功；`device.lost` 恢复 `maxAbsDiff === 0` | `#2`、`#3` |
| 3 8K 交互与导出基准 | 可行 / 有条件可行 / 不可行 | 参考设备 60MP/67MP 实测数据完整并给出 `AC-7` 数值目标与图层上限；真实照片 `8K`/`10240²` 导出体积及 `320 MiB` 推广与超限恢复口径完整 | `#4`、`#6` |
| 4 PhotoCraft WASM 对照 | 维持自研 / 建议重议 | 严格 2–4h 时间盒完成仓库外实测或止损归档，有可复现记录与明确选型结论 | `#5` |
| 5 PS 一致性基线方案 | 就绪待 Owner 采集 | 确定性输入套件、`.jsx` + 人工清单与非 Canvas2D 解码比对工具齐全，已完成 float64 自校与确定性校验，提出待校准阈值草案 | `#4`（`AC-3`/`AC-4`） |
| 6 桌面浏览器快捷键 | 就绪 | Chrome + Safari 实测完成（Edge 基线注明），输出 `I1` 可直接落地的可达替代对照表，PWA 不阻塞 `I1` | `#8` |

- **原型移出与零污染收尾**：任务 `5.1` 将 `frontend/spike-image.html` 与 `frontend/spike/image/` 整体 `git mv` 移入 `discovery/research/prototype/` 并附 `README.md`（写明放回 `frontend/` 复现运行的命令）；清除仓库内任何临时校验脚本；确认 `git diff origin/develop --stat -- backend/ frontend/ api/` 为空。
- **Epic v2 修订草案（不破环 `designBinding`）**：在 `discovery/research/epic-revise-draft/` 产出完整可直接替换的 `design.md`、`contracts.md`（补齐 `data: ADD 图像文档`、`data: ADD 像素分块`、`data: MODIFY 导出图来源`、`api: ADD 图像文档命令`、`api: ADD 上传像素分块`、`api: ADD 导出图像文档`，以及若推荐原生 WGSL 时的 2D 光栅着色模式契约）、`proposal.md`（若需补阈值）与 `roadmap.md`。`I0` 终验结案并获 Owner 对 `summary.md` 决策拍板后，由 `LTI Architect` 将定案合回父 Epic 目录并执行 `lti epic revise creative-image-editor --by samson --reason "<reason>" --json`（遵守 lesson `epic-revise-sync-planning-root`），再启动 `I1`。

## 局部设计与偏差

1. **Epic v2 修订草案放进 `discovery/research/epic-revise-draft/` 而非在 `I0` 分支直接修改父 Epic 文件**：区别于本机单分支先例（R0/S0 在 `develop` 工作区直接放未提交修订草稿），Multica `github_repo` 模式下 `I0` 在独立交付分支通过 `CANDIDATE_SHA` 提交并由 `lti verify` / `lti close` 校验 `designBinding`。直接改父 Epic 文件会导致 `I0` 自身 `epicDesignStale` 且越出 Builder 权限边界；放入 `epic-revise-draft/` 既完整交付修订内容，又保持 `I0` 校验 100% 干净。
2. **所有测试夹具与生成器留在 `I0` 的 `discovery/research/`**：不提前写入 `frontend/scripts/fixtures/` 或修改 `frontend/scripts/*.e2e.mjs`（当前尚未建立 `creative-image` 生产编辑器），确保 `git diff origin/develop -- frontend/ backend/ api/` 为空；`I1` 开工后按需将稳定夹具提升为正式测试数据。
3. **Photoshop 参考图采取「确定性套件先交付 + Gate #2 Owner 出图校准」两段协作**：避免因本机无 Photoshop 导致 `I0` 实施卡死，同时通过 `.jsx` 脚本与非 Canvas2D 解码比对工具把 Owner 采集成本降到最低。

## 接口与数据契约

**不变**。本 Change 不交付、修改或新增任何 `.lti/contracts/` 或 `api/openapi.yaml` 契约；待 `I1` 开工前经 `lti epic revise` 统一批准的契约正文以草案形式交付于 `discovery/research/epic-revise-draft/contracts.md`。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/` | 新增 | 6 组研究报告、总览报告、确定性 8K 生成器、Photoshop 参考输入套件与比对工具、原型源码快照及父 Epic v2 修订草案（新增总体积 ≤ 30 MiB） |
| `frontend/spike-image.html` | 临时新增 | 开发服务器专用穿刺页入口，不入产品构建，任务 5.1 整体移入本子项研究原型目录 |
| `frontend/spike/image/` | 临时新增 | 穿刺原型与 Playwright 测量脚本，任务 5.1 整体移入本子项研究原型目录 |

## 验证与交付

- **AC-I0-1**：运行 `storage-gc` 确定性容量、四步全链路校验与 Worker 无损直通编解码脚本，核对 `storage-gc.md` 包含完整实测表格、低透明 0 bit 失真断言、上传/OPFS/配额结论与三时点 GC 状态机及 6 类竞态测试规程。
- **AC-I0-2**：在参考设备 M4 Pro Metal（真实 GPU，非仅 SwiftShader）与 Safari 上运行 `webgpu-compositor` 测量脚本，核对 `≤ 16` 绑定、TSL vs WGSL 冷/热编译与性能表、跨块边界与上层失效 `maxAbsDiff === 0`、`9504`/`10240` 分条导出与 `device.lost` 恢复证据齐全。
- **AC-I0-3**：运行 `perf-export` 测量脚本，核对 60MP/67MP 交互延迟表、内存/`footprint` 峰值与 4 熵剖面 × 3 尺寸导出体积表，核对 `320 MiB` 全链路推广清单与 `backend/internal/creativemedia/` 源码行号一致。
- **AC-I0-4**：核对 `photocraft-wasm.md` 记录了精确上游 SHA、2–4h 时间盒执行/止损日志与选型结论，且主仓无任何 Rust/WASM 残留。
- **AC-I0-5**：在纯净环境执行 `node discovery/research/ps-reference-kit/generate-inputs.mjs` 与 `diff-rgba.mjs` 自校，验证确定性 SHA-256、float64 真值自校通过及 `capture-ps2026.jsx` / `ps-capture-guide.md` 齐全。
- **AC-I0-6**：核对 `shortcuts.md` 包含 Chrome 与 Safari 实测记录、Edge 基线说明与完整 `I1` 替代键位表。
- **AC-I0-7**：执行 `git diff origin/develop --stat -- backend/ frontend/ api/` 断言输出为空；核对 `discovery/research/` 新增总大小 `≤ 30 MiB`；按 `.lti/config.yaml` 跑绿全部 4 项只读检查（`backend-check`、`frontend-check`、`frontend-test`、`generate-check`）。
- **AC-I0-8**：核对 `summary.md` 逐项覆盖 `#1`–`#6`、`#8` 与 Owner 决策选项，`epic-revise-draft/` 含完整可执行修订草案，且 `git diff origin/develop -- .lti/features/2026-10-22-creative-image-editor/{proposal,design,roadmap,contracts}.md .lti/features/2026-10-22-creative-image-editor/meta.json` 为空。

## 未决事项

无阻塞 `I0` 开工的未决项（参考设备沿用 Owner 已确认的本机 Mac16,8 Apple M4 Pro；工作台默认布局 `01` 与 `I5` 独立表 `creative_image_jobs` 已由 Owner 于 2026-12-08 锁定）。`I0` 产出的架构选型选项与 Photoshop 参考图采集将于 `I0` Gate #2 终验阶段呈交 Owner 拍板。
