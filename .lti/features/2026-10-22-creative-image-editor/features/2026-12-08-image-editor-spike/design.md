# Change 详细设计

## 继承的设计

- **父 Epic 批准基线**：`creative-image-editor` 批准版本 v1（`66a7a9b5ce3109e21dabbb332ce432536460262b`，`state: active`，`policy: serial`）：
  - `proposal.md`：Phase 1（`I0`–`I5`）边界与 `AC-1`–`AC-8`（尤其 `AC-3` 渲染一致性、`AC-4` 中性灰修图、`AC-5` 大导出上限、`AC-7` 8K 性能与稳定性）；
  - `design.md`：「不变量 I1–I8」、「关键机制 §1–§2、§4–§5」、「验证与交付」与「未决事项 `#1`–`#6`、`#8`」（未决事项 `#7` 独立表 `creative_image_jobs` 与 `#9` 工作台布局 `01` 已由 Owner 于 2026-12-08 锁定，本次不再重复讨论）；
  - `roadmap.md`：`I0` 行与「`I0` 穿刺清单（1–6）」；
  - `discovery/research/phase1-redteam-review.md`（`EURI-4` 红队评审）与本子项 `discovery/research/i0-spike-redteam-review.md`（`EURI-6` 异构红队评审，已全量仲裁吸收 `B1`–`B3`、`R1`–`R6`、`N1`–`N2`）。
- **仓库既有代码与契约真值（2026-12-08 `origin/develop` 核实）**：
  - 通用文档快照、单元与命令硬上限：`backend/internal/creativedocument/document.go:36-37,249-265,295-316`（`maxSnapshotBytes = 512 << 10 = 524,288 B`，`maxUnits = 4096`）、`command.go:221-243,457-481,510-535`、`trash.go:71-106`；HTTP 写请求体上限 `backend/internal/platform/httpapi/creative_canvas.go:265`（`1 << 20 = 1 MiB`）与 `.lti/contracts/api.md:168,196`。
  - 共享内容与数据库约束：`backend/internal/creativecontent/content.go:48-54,126-196,259-271,470-526,556-585,625-639`（`maxScenePayload = 512 << 10`、`restrictedKinds`、`RequireUsable("display")` 校验 ready/声明/授权链/活根）；数据库迁移约束 `0081_creative_material_textures.up.sql:9-16`、`0082_creative_character_cards.up.sql:7-9`、`0087_creative_pose_assets.up.sql:1-6`、`0065_asset_digest_lookup.up.sql:2`。
  - 媒体上限、暂存、写屏障锁序与 GC：`backend/internal/creativemedia/config.go:27-46`（`ImageMaxBytes = 50 MiB`、`SceneExportMaxBytes = 320 MiB`、`MaxImageEdge = 20000`、`MaxImagePixels = 10240 * 10240`、`QuotaLimitBytes = 20 GiB`、`PartSize = 8 MiB`、`MaxParts = 100`）、`model.go:32-38`、`service.go:81,136-198,231-265,367-410`、`worker.go:309,407-460,592,626`、`verify.go:38-44,184-221,255-289`、`candidates.go:100-109`、`gc.go:36-45,62-72,196-267,315-354`、`backend/internal/creativestaging/staging.go:33-53`、`backend/internal/creativereference/projection.go:46-64`、`backend/internal/platform/store/creative_access.go:18-32`、`creative_write_gate.go:8-29`。
  - 着色器契约与静态守卫：`.lti/contracts/patterns.md:93-145`（`patterns: 场景着色写法`）与 `frontend/scripts/creative-scene-shading.test.ts:12-24,38-49,77-93`。
  - 前端工具链与依赖：`frontend/package.json`（`three@0.186.1`、`react@19.2.7`、`vite@8.1.1`、`playwright@^1.58.2`、`typescript@~5.9.0`、`oxlint@^1.71.0`）；`frontend/vite.config.ts:49-67`、`frontend/tsconfig.app.json:27`、`frontend/tsconfig.node.json:22`、`frontend/.oxlintrc.json:3-7`、`Makefile:31-35,57-61,119-156`。
- **先例与项目记忆**：
  - 沿用已归档先例 `scene-webgpu-spike`（R0）与 `scene-trace-spike`（S0）的开发服务器穿刺页 + 归档原型范式，并继承 R0 `environment.md` 在同机实测的 Playwright Metal / SwiftShader / Safari 启动参数与已知行为；
  - 遵循 `.lti/memory/lessons/`：`2026-10-21-webgpu-perf-warm-shader-cache`、`2026-10-24-webgpu-16-textures-metal-only`、`2026-10-26-tsl-sample-in-divergent-branch-nan`、`2026-10-26-three-storage-buffer-release`、`2026-10-27-tsl-loop-fn-hoisted-in-branch`、`2026-12-04-three-rttnode-floor-vs-round-fractional-dpr` 与 `2026-10-21-epic-revise-sync-planning-root`。

本次交付为纯技术穿刺（`behavior: none`），不新增或变更生产领域聚合与对外契约。

## 领域模型与业务规则

本次不引入新的生产领域对象，所有验证均围绕父 Epic `design.md` 不变量 `I1`–`I8` 与既有后端/前端硬边界展开：

- **通用文档与写入口硬边界**：`len(json.Marshal(payload)) ≤ 524,288 B`、`len(unitRevs) ≤ 4096`、HTTP 写请求体 `≤ 1,048,576 B`；任何进入 `Snapshot.Refs` 的引用均须满足 `creativecontent.RequireUsable("display")`（ready、声明有效、未撤销授权、活根），历史修订引用的分块在 `Purge` 前绝不可被 GC 误删，在最后持有方释放或暂存过期后必须可回收并恰好释放一次配额。
- **确定性合成与直通像素红线（回应 `EURI-6` R4 / R5）**：
  - 分开度量三层比对口径：① 同一无损编码器连续两次导出解码 RGBA 逐像素 `maxAbsDiff === 0`；② 同一管线/设备/采样参考系下 1:1 合成（整图 vs 分块、视口 vs 导出、`device.lost` 前后）解码 RGBA `maxAbsDiff === 0`；③ 对 Photoshop 2026 参考图采用独立误差阈值（JPEG / 有损 WebP 另记录编码器、质量参数与透明通道处理）。
  - 分块编解码与比对全程使用**直通（straight / unpremultiplied）8 位 sRGB RGBA**，严禁经 Canvas2D 预乘中转，必须以 `alpha ∈ {0, 1, 2, 4, 16, 128, 255}` 彩条验证 RGB 0 bit 失真（含校验无损 WebP 是否丢弃全透明像素 RGB）。

## 模块职责与协作

穿刺实施期分四个隔离工作区，交付前全部收束进本 Change 的 `discovery/research/` 目录：

```mermaid
flowchart LR
  REAL[真实授权原片样本<br/>fixtures/real-photos.json] --> W1[工作组 1：容量/编解码/PG 实证<br/>storage-gc.md]
  GEN[确定性程序生成器<br/>fixtures/generate.mjs] --> W1
  REAL & GEN --> W2[工作组 2：WebGPU 穿刺页<br/>frontend/spike-image.html<br/>frontend/spike/image/]
  REAL & GEN --> W3[工作组 3：8K 交互与导出基准<br/>perf-export.md]
  GEN --> W4[工作组 4：PhotoCraft WASM<br/>仓库外 /tmp 隔离编译<br/>photocraft-wasm.md]
  PS[工作组 5：PS 哨兵套件与比对器<br/>ps-reference-kit/] --> W2
  W2 --> W6[工作组 6：浏览器快捷键实测<br/>shortcuts.md]
  W1 & W2 & W3 & W4 & PS & W6 --> SUM[summary.md + epic-revise-draft/<br/>+ 归档 prototype/ 与重放校验]
```

- **真实照片 + 确定性夹具双轨（`discovery/research/fixtures/`）**：真实授权高分辨率照片用于 8K 真实压缩比、查缺率与导出字节/耗时实测（运行时自本机缓存读取，仓内只提交清单、SHA-256 与必要小裁片）；确定性程序生成器用于 `seam-1k` 接缝真值、低透明校验条、容量压力与合成最坏高熵对照。
- **临时前端穿刺页（`frontend/spike-image.html` + `frontend/spike/image/`）**：通过 URL 参数切换各穿刺用例（`?case=limits|compare|full-matrix|seam|export|brush|device-lost|shortcuts&engine=tsl|wgsl|webgl2&tile=256|512&limits=default|max&cold=1`）；交付前将已跟踪文件 `git mv` 归档至 `discovery/research/prototype/`（或将权威源码保存在 `discovery/research/prototype/`、运行时临时同步到 `frontend/` 测完清除），并附含依赖解析目录、启动入口与退出条件的复现 `README.md`。
- **隔离 Go/PostgreSQL 17 存储验证覆盖层**：仅为工作组 1 胜出首选方案运行一次真实 PostgreSQL 17 集成测试（复用 `storetest.NewURL(t)` 与 `EURI-6` 已验证通过的 6 项基准测试），测完将测试源码与执行日志归档至 `discovery/research/prototype/go-storage-spike/` 并清空 `backend/` 内临时文件。
- **仓库外临时隔离目录（`/tmp/photocraft-wasm-spike/` + 独立 `CARGO_TARGET_DIR`）**：仅用于工作组 4 限时构建薄 `cdylib` 包装的 PhotoCraft 引擎 WASM，严禁触碰主仓任何源码或依赖。
- **父 Epic v2 修订草案目录（`discovery/research/epic-revise-draft/`）**：存放完整可执行修订草案，不改写父 Epic 根目录文件，待 `I0` 终验结案并经 Owner 决策后由 `LTI Architect` 合并应用至最新主干并执行 `lti epic revise`。

## 关键机制

### 1. 真实原片样本集与确定性程序夹具双轨设计（回应 `EURI-6` B2）

为同时满足父 Epic `roadmap.md:27,37` 对「真实密集 8K 原片与真实照片导出」的要求与 `≤ 30 MiB` 仓库体积上限：

1. **真实授权照片样本（`discovery/research/fixtures/real-photos.json`）**：
   - 选用 2–3 张可复取的开源/免版税高分辨率摄影原片（优先 CC0 / Wikimedia / Unsplash 45MP–60MP+ 实拍人像与高细节风景/织物照片；若本机无法拉取原生 60MP+ 原片，则使用可复取的最高分辨率真实相机原片经明确记录的无失真裁切/放大或拼幅规程构造，并注明由 Owner 在 Gate #2 按需替换为自有 60MP 原片）；
   - 清单固化每张样本的来源 URL、许可协议、原始文件 SHA-256、色彩配置文件（ICC）、转 8 位 sRGB 及生成 `8192×8192`（67.11 MP）、`9504×6336`（60.22 MP）、`10240×10240`（104.86 MP）的确定性规则与每档解码 RGBA 像素哈希；
   - 由真实原片派生 10 层 / 20 层 + 有内容蒙版的密集 8K 文档（含 50% 灰柔光层、局部偏移/裁剪副本层、渐变/实拍轮廓蒙版与调整层），作为工作组 1 压缩/查缺与工作组 3 交互/导出基准的权威样本。
2. **确定性程序夹具生成器（`discovery/research/fixtures/generate.mjs`，固定种子 SplitMix32 按块流式生成）**：
   - `seam-1k`（`1024×1024`）：工作组 2 跨块零误差真值（底图 + 旋转图 + 羽化蒙版 + 曲线/色相调整层）；
   - `alpha-strip`：`alpha ∈ {0, 1, 2, 4, 16, 128, 255}` × 高饱和 RGB 直通检验条；
   - `worst-entropy`：固定种子伪随机 RGBA8（对应红队 `R2` 最坏压缩上界对照）；
   - 双向向上取整分块数精确对照基准：`9504×6336`（`256px` 为 `38×25 = 950` 块，`512px` 为 `19×13 = 247` 块）、`8192×8192`（`256px` 为 `1024` 块，`512px` 为 `256` 块）、`10240×10240`（`256px` 为 `1600` 块，`512px` 为 `400` 块）。

### 2. 工作组 1：8K 分块存储、`512 KiB` 快照上限、双路径记账与 Go/PostgreSQL GC 实证

#### 2.1 分块清单方案矩阵与真实数据库约束核查（回应 `EURI-4` B1 / `EURI-6` B3）

在 `256 × 256` 与 `512 × 512` 边长下，实测对比三套方案（均以真实 Go `json.Marshal` Payload 对照 `524,288 B`、`maxUnits = 4096` 与 `1 MiB` HTTP 命令信封）：

| 方案 | 必须正面回答的真实代码/DB 约束 | I0 测量与验证内容 |
|---|---|---|
| **A1（优先评估）：外置不可变清单根（复用受控 `creative_content_revisions`）** | ① `creative_contents.kind` CHECK（`0087`）与 `creativecontent/content.go:133,149-195` `restrictedKinds`/`validate` 分支；② `RequireUsable("display")` 的声明与授权链（`content.go:511-639`）；③ `creative_content_revision_refs` 两端均指修订 ID 且 `role` 受 CHECK 约束（`0081`/`0082`），不能直填 blob ID；④ 须纳入 `unheldMediaRevision`（`gc.go:62`）让 GC 先 tombstone 根、删边，再回收最后一份分块 | 测 10 层 / 20 层 + 20 蒙版快照字节、单清单最大字节（`10240² @ 256px = 1600` 块 vs `maxScenePayload = 512 KiB`）、50 步历史写入放大与 GC 行数；明确新 kind、受控写入口、授权来源与同事务 retain 回调 |
| **A2（优先评估）：外置不可变清单根（独立 `creative_image_tile_manifests` + `creative_image_tiles` 表）** | ① 专表 ID 不可直接塞入 `Snapshot.Refs`（会走内容修订查询失败）；② 须显式建 `(account_id, document_id, revision) → manifest → tile` 每版持有表（`document.purge` 同事务清理）；③ `blobHolders`（`gc.go:66-70`）须精准区分暂存、有效历史持有与已孤立清单，绝不可无条件把清单条目视为永久持有；④ 账号内唯一键与并发上传查重竞态 | 同口径容量、50 步写入放大（含评估单层改 1 块重写整张清单 vs 分页阈值）与持有行数对比；画清表结构、唯一键、历史读与 purge 清理路径 |
| **B（低成本对照）：内联紧凑清单 + 硬上限冻结** | `8192² @ 256px` 单份 1,024 块，20 层 + 20 蒙版共 40,960 个块位（按块建单元即破 4,096）；按层建单元须以真实 Go Payload 与完整 HTTP 请求体测首个拒绝尺寸 | 作为基线对照，给出精确首个触发 HTTP 413 的「尺寸 × 层数 × 蒙版数」组合边界 |

- **必须附带的外置根吃紧反例（回应 `EURI-6` B3）**：测算若 8 个 `I5` 代码作画层各自内联 `64 KiB` 绘画源码（`8 × 64 KiB = 524,288 B`），仅源码已占满通用文档快照上限、加上文档 JSON 外壳必触发 413。报告必须在「限制单文档内联作画代码总量 / 外置 `paint_source` 代码为不可变根 / 明确 413 拒绝」三者中给出明确推荐，供 `epic-revise-draft` 冻结。

#### 2.2 首选方案的隔离 Go/PostgreSQL 17 往返实证（回应 `EURI-6` B3）

在完成 JS + Go Payload 容量对比并选定首选外置根方案（A1 或 A2）后，**仅为该首选方案**在本机 PostgreSQL 17（`storetest.NewURL(t)`）运行一条隔离的一次性 Go 集成测试覆盖层，对照既有 6 项基线测试（`TestRestoreReferences`、`TestRestoreUnitsUpToCapacity`、`TestTrashAndPurge`、`TestGCSerializesWithANewReference`、`TestGCReleasesAPurgedAssetsSpaceExactlyOnce`、`TestGCDeletionFailureRetainsQuotaUntilConfirmedRetry`）：

1. 新建密集带蒙版文档 → 单脏块更新产生修订 2 → 恢复带蒙版旧修订 1，校验 `maxSnapshotBytes`、`maxUnits`、`RequireUsable`（或专表校验）与分块完整可读；
2. 两份文档共享同一内容哈希分块 → 移入回收站再恢复（`trash`/`untrash`）→ 先 `purge` 文档 A（验证共享块存活、文档 B 可读，旧版独占块可回收）→ 再 `purge` 文档 B 并重复运行 GC（验证共享块物理删除且 `stored_bytes` 恰好释放一次，对象删除失败重试不提前扣减）；
3. 在真实账号写屏障（`creative_access.go` / `creative_write_gate.go`）下交错执行文档提交与 GC `markUnheldBlobs`，验证零死锁、零误回收。

> 若所选方案的最终落盘依赖尚未合入的正式迁移脚本（如新 CHECK 或新表），则用一次性测试覆盖层在测试库内加载临时 DDL 跑通并如实标明「**有条件可行**（须在 `I1` 正式迁移中补齐并通过同一集成测试套件）」；交付前将测试源码与 `go test -v` 日志归档至 `discovery/research/prototype/go-storage-spike/`，并确保 `backend/` 恢复零改动。

#### 2.3 Worker 无损编解码、双上传路线记账与写屏障锁序（回应 `EURI-4` R1 / `EURI-6` R1）

- **Worker 无损编解码实测（Chrome + Safari，真实照片瓦片 + `alpha-strip`）**：对比「原始直通 RGBA + `CompressionStream('deflate')` / `fflate` / `zstd`」、「纯直通无损 PNG」与「无损 WebP」，每次实测记录真实输出 MIME 与文件头魔数，**硬断言 `alpha ∈ {0, 1, 2, 4, 16, 128, 255}` 往返 `maxAbsDiff === 0`**（特别核查无损 WebP 是否破坏 `alpha=0` 的 RGB 通道）。
- **双上传路线账目与去重对比（严防二次扣费与 MIME 误拒）**：
  - **路径 1（复用既有 `creativemedia` 上传会话）**：预留发生在 `CreateUpload`（`service.go:257-263`），首次入账 `stored_bytes` 发生在 `worker.go:407-460` 发布原件时，staged candidate 即为持有者（`projection.go:59-62`）；**文档命令提交绝不可再扣一次 `stored_bytes`**！同时如实评估 `verify.go:38-44,184-213` 拒绝 `raw+deflate/zstd` MIME 的限制，以及哈希索引不自动提供并发去重的竞态（`0065_asset_digest_lookup.up.sql:2`）。
  - **路径 2（专用分块批量上传 / 对象存储直传登记表）**：单列预留时点、首次转正记账事务、同哈希并发双传去重键（唯一约束 + 幂等合并）、409/上传中断 TTL 到期归属、删除失败重试不提前释放配额、以及暂存 TTL / 未记账 `20m` 宽限（`gcUnbookedGrace`） / 已记账 `24h` 宽限（`gcBookedGrace`）的三段独立计时。
- **严格锁序规范（防与 GC 互等死锁）**：所有涉及分块/文档/GC 的新写者必须遵守既有锁序——**先取账号写屏障（`creative_write_gate`）→ 再锁文档头 / 候选行 / 内容与声明→修订行 / 按稳定 ID 排序的多块 blob 行 → 最后更新 `creative_media_quotas`**，严禁先锁 blob 行再等写屏障！
- 同步评估批量查缺协议、连续笔触提交合并窗口、同步防压缩炸弹校验 vs 异步校验，以及 Chrome/Safari 下 OPFS（`createSyncAccessHandle`）的实测读写开销与必要性。

### 3. 工作组 2：WebGPU 分块 mip 合成、≤16 绑定、TSL vs WGSL 与同参考系跨块一致性（回应 `EURI-4` R3 / `EURI-6` R3 / R4）

#### 3.1 设备 `limits`、视口裁剪与 ≤16 采样纹理硬边界

- 在 M4 Pro（Chrome Metal + Safari 26.x）及 SwiftShader 上实测记录默认档（`requiredLimits: {}`）与适配器上限档的完整 `device.limits`（明确分列 `maxTextureDimension2D`、`maxSampledTexturesPerShaderStage`、`maxStorageTexturesPerShaderStage`、`maxStorageBufferBindingSize`、`maxBufferSize`、`maxTextureArrayLayers`），并注明每次运行的真实后端（WebGPU Metal / WebGPU SwiftShader / WebGL2）。
- 视口裁剪 + 固定边长（`256`/`512`）分块 mip 驻留池，确保任何文档尺寸（含 `9504×6336` 与 `10240×10240`）全程零 `> 8192` 单纹理申请。
- **≤16 采样纹理硬门槛**：父 Epic 硬上限为每着色阶段 sampled texture `≤ 16`（本穿刺按每 pass `≤ 8` 为内部安全余量目标），通过逐层/分批乒乓合成复用固定池化纹理，在真实 Metal GPU 上实测 20 层像素 + 20 蒙版（40 张输入），记录每 pass 绑定布局、零 WebGPU validation error 与峰值显存。

#### 3.2 着色写法对比：核心子集双路线同口径实测 + 主候选全量矩阵（回应 `EURI-6` R3）

为避免在穿刺期把 27 种混合模式 + 5 种调整图层完整写两遍造成低价值重复施工：

1. **阶段 A（TSL vs 原生 WGSL Compute 同口径高信号对照）**：在 `three@0.186.1` `WebGPURenderer` + TSL 与原生 WebGPU API + WGSL Compute 两条路线上，使用**完全相同的输入、像素格式与 pass 划分**实现代表性高风险核心子集：
   - 混合模式：Normal、Soft Light（可分离非线性）、Hue / Luminosity（非可分离 HSL）、Dissolve（文档坐标确定性哈希）；
   - 结构与蒙版：穿透组（`pass_through`）与隔离组（`normal`）、剪贴蒙版、羽化图层蒙版（含浓度）；
   - 调整与失效：Curves（256×1 LUT）与底图变更触发上方调整/混合层缓存失效重算。
   - 同口径采集：冷编译（按 lesson `webgpu-perf-warm-shader-cache` 注入随机常量去缓存）与热编译耗时、8K 视口帧时间 p95、8K 分条导出耗时、按需加载增量包体积（对 `I5` 画布渲染端尤为关键）、误差以及 `frontend/scripts/creative-scene-shading.test.ts:47-69` AST 守卫影响。
2. **阶段 B（胜出主候选全量验证）**：基于阶段 A 选出明确推荐路线后，在**主候选路线**上以表驱动方式跑通全部 **27 种混合模式 + 5 种调整图层** 验证矩阵（仅当发现后端特有数值或编译偏差时才在另一路线补测对应单项）；报告如实注明阶段 A 子集范围与阶段 B 主候选全量范围，绝不将子集误报为双路线全量通过。
3. **AST 守卫边界方案**：明确 `creative-scene-shading.test.ts` 当前仅扫描 `frontend/src/` 且无法验证原生 WGSL 字符串本身合规；若推荐原生 WGSL，则提出在 `I1` 经 Epic v2 修订保留既有 `patterns: 场景着色写法` 不变，新增独立 `2D 光栅着色约定` 并为 `creative-image/` 增设独立静态守卫（防 WebGL/GLSL 误用与无墙钟确定性检查）。

#### 3.3 同采样参考系跨块零误差、分条导出、WebGL2 退回与 `device.lost`（回应 `EURI-6` R4）

- **统一采样参考系跨块验证（`seam-1k` `1024×1024`）**：
  - 先保证整图参考与分块路径运行在**同一设备、同一 shader、同一 pass 顺序、同一 mip 级别、同一像素格式**，所有坐标统一按文档整数像素坐标 `(docX + 0.5, docY + 0.5)` 计算，显式规定边界延拓、插值核、halo 宽度（覆盖双线性/双三次邻域与 16 px 羽化半径）与唯一 8 位量化点；
  - 覆盖旋转 15°、缩放 1.37×、羽化 16 px 蒙版、四块交汇块角与非整块边缘，验证全图与接缝 8 px 带内 `maxAbsDiff === 0`；若硬件纹理过滤或 WGSL 浮点融合引发末位差异，以 `textureLoad` + 显式权重定位根因，并在任何不匹配时落盘首个差异文档坐标 `(docX, docY)`、双方 RGBA 与差异热力图。
- **分条/分块回读导出（`9504×6336` 与 `10240×10240`）**：按定高条带或分块离线渲染回读（单纹理 `≤ 8192`、单回读缓冲 `≤ 256 MiB`、显式去除 256 字节 `bytesPerRow` 补齐、保持直通 alpha），验证同一无损编码器连续两次导出解码 RGBA `maxAbsDiff === 0`。
- **真实 WebGL2 退回评估**：在禁用 WebGPU 仅启用 WebGL2 条件下确认页面实际运行 WebGL2 后端（记录 `renderer` 信息），实测 8K 10 层分块合成帧率、显存、直通 alpha 读回与隐藏标签页行为，给出「是否允许强制 WebGPU + 环境诊断页」的清晰选项交 Owner 拍板（答未决 `#3`）。
- **`device.lost` 恢复**：编辑产生未提交脏分块后主动触发 `device.destroy()`，验证 CPU/OPFS 脏分块保留、重建设备与管线后合成结果与丢失前 `maxAbsDiff === 0`。

### 4. 工作组 3：8K 交互延迟、真实照片导出体积与 `104.86 MP` 编码峰值基准（回应 `EURI-6` B2 / R5）

- **交互性能基准**（Mac16,8 M4 Pro，Chrome Metal 为主 + Safari 复核，输入为真实原片构成的 60MP `9504×6336` 10+ 层与 67MP `8192×8192` 10–20 层）：
  - 冷/热打开首帧就绪耗时；
  - 平移与连续缩放（25% ↔ 200%）视口帧时间（avg / p95 / max）；
  - 柔边圆与硬边圆画笔（32 / 128 / 512 px 半径，高速连续笔触）**输入事件到画面实际呈现延迟**（`rAF`/呈现帧口径，严禁仅以 GPU 指令提交耗时冒充）；
  - 曲线与色相/饱和度调整层滑块连续拖动帧率（avg / p95）；
  - 单笔增量保存：**分开记录**「本地脏块编码+SHA-256」与「含上传+模拟/实测服务端确认 p95」；
  - 内存监测：同时报告进程内存增量（macOS `footprint`）与显式追踪的 JS/Worker/GPU 分配量（明确注明浏览器无法精确暴露时的口径边界）。
- **真实照片 + 最坏高熵导出与 `104.86 MP`（400 MiB RGBA）编码内存峰值**：
  - 在 `8192²`、`9504×6336`、`10240²` 上对真实原片样本与最坏高熵反例实测 PNG（fast vs balanced）、JPEG（85/92/95/100）、WebP（无损与有损 85/92/95）；
  - **浏览器真实输出核验**：记录浏览器版本、实际返回 MIME 与文件魔数（防 Safari 请求 WebP 静默回落 PNG 被误计为 WebP）、实际编码器、质量参数与 `alpha=0,1,2,16,128` 透明保真；
  - **分段计时与峰值追踪**：对 `10240²`（单帧 400 MiB RGBA）按「GPU 回读 → Worker 队列/Transferable 零拷贝 vs 拷贝 → 流式/整图编码 → 输出缓冲 → 验证解码」分段计时，记录同时在途条数、进程内存峰值及失败/中止后的内存释放；
  - **真实后端 `creativemedia` 校验轮次**：以真实照片与最坏熵样本在本地 Go 测试环境中走完 `creativemedia.Verifier.Verify` 及上限判定，验证 `50 MiB` 普通图、`320 MiB` 导出上限、`320 MiB + 1 B` 超限清理与切换重试、`10240²` 整图解码与派生展示图内存/耗时；并在 `epic-revise-draft` 列出 `I1` 全链路改动清单（`config.go:29-42`、`model.go:32-38`、`service.go:81,136-198`、`worker.go:309,592`、`verify.go:255-289`、`candidates.go:100-109`、`creativestaging/staging.go:39-53`，含 `capabilities`、目标作用域、候选采用与旧无作用域场景客户端兼容）。

### 5. 工作组 4：PhotoCraft 引擎 WASM 限时对照组（回应 `EURI-6` N1）

- **隔离与双检查点硬止损**：
  - 目录隔离：全程在 `/tmp/photocraft-wasm-spike/` 与独立 `CARGO_TARGET_DIR=/tmp/photocraft-wasm-spike/target` 构建，**严禁**修改主仓文件或提交任何 `.wasm` / `Cargo.toml`；
  - 锁定精确上游 `storytold/photocraft` SHA（参考 `47907b0986c3e9bd42342bee476d73658bae2ec9` 或最新验证提交），审阅 `crates/engine/Cargo.toml`；**严禁将含 `egui` 的 `apps/photocraft-web` 充当引擎对照组**；
  - 用最薄 `cdylib` 包装暴露最小 JS 可调用合成/画笔入口（避免仅编通不可调用的 `rlib`）：
    - **2 小时检查点**：判定能否编出可从 JS 调用单次合成/画笔样例的 `.wasm`；
    - **4 小时总硬止损**：覆盖编译、绑定、包体积与 8K 实测总耗时，到点立即收敛交付（无论是否编通/跑完 8K，均交付精确 SHA、依赖树、命令、raw/gzip 体积与数据，或首个硬阻塞日志与耗时，外加 wasm32 4 GiB 线性内存上限与文档模型解耦评估）。

### 6. 工作组 5：Photoshop 2026 一致性基线套件与解码 RGBA 比对框架（回应 `EURI-6` R6）

- **目录 `discovery/research/ps-reference-kit/`**：
  1. `generate-inputs.mjs` + `inputs.sha256.json`：确定性生成 8 位 sRGB（标准 sRGB IEC61966-2.1）标定输入图（灰阶、原色/间色、50% 灰 `#808080`、直通 alpha 渐变、模拟肤色暗/中/高光条）；
  2. `cases.json`：完整覆盖 27 种混合模式（`100%` / `50%`，含穿透/正常组）、5 种常规调整图层（Curves、Levels、Hue/Saturation、Brightness/Contrast、Color Balance 含保持明度）与加深/减淡（阴影/中间调/高光 × 曝光 15%/50% × 保护色调开/关）；
  3. **哨兵先行 + 规避 UXP/JSX 混用的采集套件**：
     - `sentinel-cases.json`：精选 3 项高风险哨兵（Curves 曲线、Color Balance 保持明度、Dodge/Burn 保护色调）供 Owner 在目标 PS 2026 先出样张并核对效果、ICC、8 位/通道、默认 sRGB 合成设置（关闭用灰度系数混合）、笔刷路径与文件哈希，确认无静默失参后再批跑；
     - `capture-ps2026.jsx`（严格纯 ExtendScript，**严禁混入面向 UXP 的 Adobe Copy As JavaScript / `batchPlay` 代码**）+ `ps-capture-guide.md`（对复杂 Action Manager 项同时提供「在目标 PS 2026 录制 Action」或「按参数表手工操作」兜底规程）；
  4. `diff-rgba.mjs`：纯 Node/zlib 解码直通 8 位 RGBA PNG（严禁经 Canvas2D），计算四通道 `MAE`、`RMSE`、`MaxAbsDiff`、`> 1/255` / `> 2/255` / `> 4/255` 像素占比与差异热力图；**内置负向自测**（刻意改动 1 个像素的 1 个通道，硬断言工具准确报出 `(x, y)` 坐标与精确差值幅度）。
- **两段标定口径**：`I0` 内先以 W3C Compositing Level 1（仅其涵盖模式）与 PhotoCraft（Apache-2.0）clean-room float64 公式完成自校，报告明确区分「W3C 标准公式自校」与「PS/clean-room 公式自校（待 Owner Gate #2 PS 2026 参考图校准）」，并提出分级误差阈值草案；Gate #2 Owner 回传 PS 2026 参考图与版本号后直接运行 `diff-rgba.mjs` 落定最终阈值。

### 7. 工作组 6：桌面浏览器可达替代快捷键实测（回应 `EURI-6` R6）

- 在穿刺页提供 `?case=shortcuts` 探针，**并采用「一次性标签页 + 真实物理按键 + 页外记录表」方式**解决 `Cmd/Ctrl+W`、`Cmd/Ctrl+N`、`Cmd/Ctrl+Shift+N`、`Cmd/Ctrl+T` 等保留键在触发页内回调前先关闭/切走标签导致空日志无法分辨的问题。
- 逐项分列记录：目标 PS 2026 键位、是否触发系统/浏览器保留动作、页面是否收到 `keydown` 且 `preventDefault()` 生效、推荐普通标签页替代键或按钮（如 `Alt` 点击新建图层按钮）是否真正执行、全屏下 `navigator.keyboard?.lock` 实际返回结果。
- 实测矩阵：本机 **Chrome** 与 **Safari** 逐项真机实测；**Microsoft Edge** 因本机未安装，如实标为「待测 / Chromium 基线推断」（注明若父卡需三端真机覆盖，由有 Edge 端补测该列），同时明确普通标签页替代入口足以验证 `I1` 可达性，不以 PWA 安装阻塞 `I1`。

### 8. 判定标准、原型归档重放与 Epic v2 修订交接（回应 `EURI-6` B1 / R2）

- **任务完结 vs 技术可行性分离**：`I0` 是有界穿刺，任何工作组的任务完结标准均为「产出可复现的实测通过证据 **或** 可重放的证伪反例及对 `I1` 的明确影响」，技术结论仍按「可行 / 有条件可行 / 不可行（或维持自研 / 建议重议）」客观落盘，绝不为勾选任务而粉饰结论。
- **原型归档与重放校验**：
  - 实施期临时文件需先跟踪后再 `git mv` 移入 `discovery/research/prototype/`（或直接维护源码在 `discovery/research/prototype/`、运行时临时复制至 `frontend/` 并在测完删除），确保 `git mv` 零失败且最终 `frontend/` 无残留；
  - `discovery/research/prototype/README.md` 必须写明还原位置、依赖解析目录（如 `frontend/node_modules`）、启动入口 URL/命令与成功退出条件；
  - 在 `CANDIDATE_SHA` 交付前，对归档 `README.md` 执行一次真实重放校验（确认可还原跑通核心样本且关键哈希匹配），并输出 `git ls-tree -r` 与核心产物 SHA-256 清单存入 `summary.md`（弥补 `.lti/config.yaml` 四项检查与 LTI `codeDigest` 不覆盖 `discovery/research/` 的盲区）。
- **冻结基线零污染检查**：
  - 严禁与浮动的 `origin/develop` 比对父 Epic `meta.json`；实施收尾一律以 Gate #1 冻结的 **`APPROVED_PLAN_SHA`** 对 **`CANDIDATE_SHA`** 断言：
    1. `git diff --exit-code <APPROVED_PLAN_SHA> <CANDIDATE_SHA> -- backend/ frontend/ api/` 退出 0；
    2. `git diff --exit-code <APPROVED_PLAN_SHA> <CANDIDATE_SHA> -- .lti/features/2026-10-22-creative-image-editor/{proposal,design,roadmap,contracts}.md .lti/features/2026-10-22-creative-image-editor/meta.json` 退出 0；
    3. 核对候选树中父 `meta.json` 保留 `image-editor-spike`（`5bb555d6-4c99-4557-a813-a4a007660c70`）子项登记，且本子项 `meta.json` 保持 `designBinding.version === 1`。
  - 归档后在干净工作树中运行 `.lti/config.yaml` 全部四项只读检查，并核对 `make generate-check` 运行前后 `git status --short` 均保持完全干净（若出现基线漂移保留失败日志排查，绝不带脏工作树提交）。
- **Epic v2 修订草案与交接规程**：
  - `discovery/research/epic-revise-draft/` 备齐就绪草案（保留既有 `architecture: ADD 图像文档模块`，补齐 `I1` 所需的 6+ 份目标契约并核对 `.lti/contracts/data.md:509` 现状，仅在阈值或路线变化时同步起草 `proposal.md` / `roadmap.md` 增量）；
  - `I0` 在 v1 基线上完成 Gate #2 终验与集成合入 `develop` 后，待 Owner 对 `summary.md` 拍板（并回传 PS 2026 参考图完成阈值校准），由 `LTI Architect` 将定案增量合并应用至最新 `develop` 的父 Epic 根文件（绝不盲目整文件覆盖并行改动），按授权执行 `lti epic revise creative-image-editor --by samson --reason "<reason>" --json`，同步提交根稿与更新后的父 `meta.json` 至远端主干（遵守 lesson `epic-revise-sync-planning-root`），再建档并绑定 `I1`（`epic bind --uses/--deliver` 与 `epic depend --on image-editor-spike`）。

## 局部设计与偏差

1. **Epic v2 修订草案放进 `discovery/research/epic-revise-draft/` 而非直接修改父 Epic 根文件**：保证 `I0` 在 Multica `github_repo` 模式下满足 `designBinding.version === 1` 与 Builder 权限边界，同时提供可直接合并的完整修订内容。
2. **双路线对比聚焦高信号核心子集 + 主候选跑全量矩阵**：回应 `EURI-6` R3，避免在穿刺期将 27+5 全套公式在 TSL 与 WGSL 重复实现两遍，把工程预算集中在真正影响架构选型的绑定、编译、内存、包体积与跨块边界问题上。
3. **首选存储方案补一条隔离 Go/PostgreSQL 17 集成往返**：回应 `EURI-6` B3，既避免同时为 A1/A2 两套建完整生产服务，又补齐纯 JS 脚本无法证明的真实 PostgreSQL CHECK/外键/写屏障/GC 实证。
4. **真实原片样本与确定性生成器双轨**：回应 `EURI-6` B2，真实授权照片支撑真实压缩率与导出体积，程序生成器支撑零误差接缝真值、低透明直通检验与最坏熵对照，同时严守 `≤ 30 MiB` 仓库体积上限。

## 接口与数据契约

**不变**。本 Change 不交付、修改或新增任何 `.lti/contracts/` 或 `api/openapi.yaml` 契约；待 `I1` 开工前经 `lti epic revise` 统一批准的契约正文以草案形式交付于 `discovery/research/epic-revise-draft/contracts.md`。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/` | 新增 | 6 组研究报告、总览报告、真实原片清单与确定性 8K 生成器、Photoshop 哨兵套件与比对器、归档原型快照与复现说明及父 Epic v2 修订草案（新增总体积 ≤ 30 MiB） |
| `frontend/spike-image.html` | 临时新增 | 仅实施期开发服务器使用的穿刺页入口，不入产品构建，任务 5.1 归档至本子项研究原型目录并从前端目录移除 |
| `frontend/spike/image/` | 临时新增 | 仅实施期使用的穿刺原型与 Playwright 测量脚本，任务 5.1 归档至本子项研究原型目录并从前端目录移除 |

> 注：经实测 `lti v0.6.0` 的 `diffMountpoints` 在最终归档后（代码目录净差异为空）会将上述 3 项记为 `planned=3, unplanned=0, untouched=3`（合法无冲突）；归档内容的完整性由 `CANDIDATE_SHA`、`git ls-tree -r` 与原型 `README` 重放校验共同保证。

## 验证与交付

- **AC-I0-1**：运行容量矩阵（含 8 × 64 KiB 作画代码反例与 Go Payload + HTTP 信封校验）、首选方案隔离 Go/PostgreSQL 17 往返集成测试（对照 6 项既有基线测试）及 Chrome/Safari Worker 无损直通编解码实测，核对 `storage-gc.md` 包含双路径记账表、写屏障锁序、三时点 GC 状态机与 `I1` 6 类竞态测试规程。
- **AC-I0-2**：在参考设备 M4 Pro Metal（默认与适配器上限两档）、SwiftShader、真实 WebGL2 退回路径与 Safari 运行 `webgpu-compositor` 测量脚本，核对 `limits`、≤16 采样纹理、TSL vs WGSL 核心子集同口径对比、主候选全量 27+5 矩阵、同参考系跨块 `maxAbsDiff === 0`（或完整反例）、`9504`/`10240` 分条导出与 `device.lost` 恢复证据齐全。
- **AC-I0-3**：核对 `fixtures/real-photos.json` 真实原片来源/SHA-256/解码哈希，运行 60MP/67MP 交互测量（含画笔呈现延迟与本地/上传分离保存耗时）及真实照片 + 最坏高熵 `8192²`/`9504×6336`/`10240²` 导出分段计时与内存峰值测试，并跑通 1 次真实后端 `creativemedia` 校验轮次（`50 MiB` / `320 MiB` / `320 MiB + 1 B` / `10240²`）。
- **AC-I0-4**：核对 `photocraft-wasm.md` 记录精确上游 SHA、依赖树、仓库外薄 `cdylib` 命令与 2h/4h 检查点日志，且主仓零 Rust/WASM 残留。
- **AC-I0-5**：独立运行 `ps-reference-kit/generate-inputs.mjs` 与 `diff-rgba.mjs`（含 1 像素 1 通道负向自测），核对哨兵用例、无 UXP 混用的 PS 2026 采集规程/兜底指南及明确标明公式自校边界的 `ps-baseline.md`。
- **AC-I0-6**：核对 `shortcuts.md` 记录 Chrome/Safari 一次性标签页物理按键与页外日志结果、全屏 `Keyboard Lock` 探测、Edge「待测/Chromium 基线推断」标注及 `I1` 可达替代快捷键表。
- **AC-I0-7**：对 `CANDIDATE_SHA` 执行 `git diff --exit-code <APPROVED_PLAN_SHA> <CANDIDATE_SHA> -- backend/ frontend/ api/` 断言退出 0；执行归档 `prototype/README.md` 重放校验并记录 `git ls-tree -r`；核对新增总体积 `≤ 30 MiB`；在干净检出中跑绿 `.lti/config.yaml` 全部四项只读检查且确认运行前后 `git status --short` 均为空。
- **AC-I0-8**：执行 `git diff --exit-code <APPROVED_PLAN_SHA> <CANDIDATE_SHA> -- .lti/features/2026-10-22-creative-image-editor/{proposal,design,roadmap,contracts}.md .lti/features/2026-10-22-creative-image-editor/meta.json` 断言退出 0；核对候选树保留父子登记与 `designBinding.version === 1`；核对 `summary.md` 与 `epic-revise-draft/` 完整就绪。

## 未决事项

无阻塞 `I0` 开工的未决项（参考设备沿用 Owner 已确认的 Mac16,8 Apple M4 Pro；工作台默认布局 `01` 与 `I5` 独立表 `creative_image_jobs` 已由 Owner 于 2026-12-08 锁定）。`I0` 产出的架构选型选项与 Photoshop 2026 哨兵/参考图采集将于 `I0` Gate #2 终验阶段呈交 Owner 拍板。
