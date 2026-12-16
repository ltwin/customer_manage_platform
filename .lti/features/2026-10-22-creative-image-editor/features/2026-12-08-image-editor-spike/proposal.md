---
risk:
  factors: []
behavior: none
reads:
  - creative/documents
  - creative/canvas
  - creative/scene
decisionsPending: false
---
# 本次交付

## Why

本 Change 是已激活父 Epic `creative-image-editor`（UID `ecd775a0-4409-41a0-b1ac-5b558a54c3bc`，批准基线 v1 `66a7a9b5ce3109e21dabbb332ce432536460262b`，`policy: serial`，`state: active`）的首个串行子项（Stage 1 · `I0`）。

父 Epic 的 Phase 1 目标是交付「8K 级高分辨率 + 轻量级仿 Photoshop 核心工具 + AI Native 助手接入」，其中工作台默认布局（`01` 主定稿）与 `I5` 独立客户端任务表（`creative_image_jobs`）已由 Owner 于 2026-12-08 锁定（对应 Epic `design.md` 未决事项 `#7` 部分与 `#9`）。在 `I1`（`image-document-shell`）正式动工并落地共享契约前，必须通过有界技术穿刺消除 6 类高切换成本架构不确定性（回答 Epic `design.md` 未决事项 `#1`–`#6`、`#8` 与两轮红队评审 `EURI-4`、`EURI-6` 的关键风险）：

1. **8K 分块存储、快照 `512 KiB` 上限与三时点 GC 数据库实证**：密集 8K 原片（10–20 层 + 蒙版）如何不撞破 `creativedocument` 的 `512 KiB` 快照上限、`4096` 单元上限与 `1 MiB` HTTP 请求上限（含 8 个 `64 KiB` 代码作画层反例评估），并为首选外置清单方案补足隔离 Go/PostgreSQL 往返证据，打通「上传暂存 → 命令同事务每版持有 → 回收站/彻底删除 → GC 物理回收与单次配额释放」状态机与账号写屏障锁序；
2. **WebGPU 分块 mip 合成与着色路线**：在真实 Metal GPU 上保证单着色阶段 sampled texture `≤ 16`、单纹理边长 `≤ 8192`；通过同口径高信号代表子集对比 three.js TSL vs 原生 WebGPU WGSL compute（避免双路线重复写 27+5 全套公式），再在胜出主候选上跑通全量 27+5 矩阵；在统一采样参考系下验证跨块零误差、上层缓存失效、分条回读导出、WebGL2 兜底与 `device.lost` 恢复；
3. **8K 交互性能与真实照片导出体积基准**：以可复取的授权真实原片 + 确定性程序夹具对照实测参考设备 8K 交互延迟、内存峰值、图层上限建议与 `8K` / `10240²` 导出体积及编码内存峰值，核定 `320 MiB` 大导出上限全链路推广与超限恢复策略；
4. **PhotoCraft 引擎 WASM 限时对照组**：在严格 2h/4h 双检查点时间盒与仓库外独立构建目录内，用最薄 `cdylib` 包装仅编译引擎 crate（不含 egui）为可调用 WASM，测体积、wasm32 4 GiB 内存上限与嵌入边界；
5. **Photoshop 2026 一致性基线方案**：交付确定性输入测试套件、含哨兵校验的 Photoshop 2026 采集规程与严禁经 Canvas2D 的解码 RGBA 逐像素比对器（附负向自测），先完成公式自校，待 Owner 于 Gate #2 回传 PS 参考图后标定最终误差阈值；
6. **桌面浏览器可达替代快捷键**：以一次性标签页物理按键 + 页外记录在 Chrome / Safari 实测普通标签页可达替代快捷键与全屏 `Keyboard Lock`（Edge 标明待测/Chromium 基线推断，不以 PWA 安装阻塞 `I1`）。

本次交付**不交付 Epic 共享契约**（`delivers: []`），**不改变任何产品行为**（`behavior: none`），**绝不向生产业务代码、依赖或 OpenAPI 合入任何原型代码**；所有实测数据、研究报告、测试工具、原型源码快照与父 Epic v2 修订草案均沉淀在 `I0` 的 `discovery/research/` 目录内，待 `I0` 终验结案并经 Owner 逐项拍板后，由 `LTI Architect` 经 `lti epic revise` 回填父 Epic 并启动 `I1`。

## What Changes

1. **真实授权原片样本清单 + 确定性程序夹具生成器**（`discovery/research/fixtures/`）：
   - **真实原片样本**（回应 `EURI-6` B2）：选取可复取的开源/免版税高分辨率真实照片（如 CC0 / Unsplash / Wikimedia CC0 45MP–60MP+ 原片，或 Owner 指定原片），在 `fixtures/real-photos.json` 中固化来源、许可、原文件 SHA-256、色彩配置、确定性裁切/缩放规则及各目标档位（`8192×8192`、`9504×6336`、`10240×10240`）解码像素哈希；大原片仅在运行时从本机缓存读取，仓内只存清单、小裁片与实测数据；
   - **确定性程序生成器**（`fixtures/generate.mjs`）：用于 `seam-1k`（`1024×1024`）跨块真值、容量压力矩阵、`alpha ∈ {0,1,2,4,16,128,255}` 低透明直通测试条及合成最坏高熵对照，不向 Git 提交原始 8K 未压缩大图。
2. **工作组 1 · 8K 分块存储、`512 KiB` 防超限、无损编解码与 Go/PostgreSQL GC 实证**（`discovery/research/storage-gc.md`）：
   - **容量与上限矩阵（回应 `EURI-4` B1 / `EURI-6` B3）**：基于真实密集原片（10 层与 20 层 + 20 蒙版）在 `256` / `512` 边长下对比「外置不可变清单根引用（A1 复用受控内容修订 vs A2 独立清单表）」与「内联紧凑清单（B，以 Go Payload + HTTP 命令信封实测首个拒绝尺寸）」，记录完整快照字节（对比 `524,288 B`）、命令体字节（对比 `1 MiB`）、单元数（对比 `4096`）、50 步历史写入放大与 GC 持有行数；额外测算 8 个 `64 KiB` 代码作画层内联源码超限反例并给出治理方案；
   - **首选方案隔离 Go/PostgreSQL 往返实证（回应 `EURI-6` B3 / R1）**：仅为胜出首选方案（A1 或 A2）运行一条隔离的一次性 Go + PostgreSQL 17 集成测试覆盖层（复用既有 `storetest.NewURL(t)` 及 6 项基准测试，交付前归档测试源码至 `discovery/research/prototype/go-storage-spike/` 并清空 `backend/` 临时改动），实证带蒙版旧版恢复、两文档共享分块、在真实账号写屏障（`creative_write_gate`）下提交与 GC 交错、以及两次顺序 `purge` 后重复 GC 恰好释放一次配额（若涉及新生产迁移则标为有条件可行并将待证项写入 `epic-revise-draft/contracts.md`）；
   - **Worker 无损编解码、双路径记账与锁序（回应 `EURI-4` R1 / `EURI-6` R1）**：在 Chrome 与 Safari Web Worker 实测直通 RGBA + deflate/zstd、纯直通 PNG 与无损 WebP（校验真实输出 MIME/文件头及 `alpha = 0,1,2,16,128` 0 bit 失真，严禁经 Canvas2D）；按「复用 `creativemedia` 路径」与「专用分块上传/登记路径」分别列清预留/首次记账/并发同哈希去重/409/TTL/宽限（20m/24h）/删除重试与账号写屏障锁序，评估上传途径、查缺协议、提交合并窗口与 OPFS 必要性。
3. **工作组 2 · WebGPU 分块 mip 合成、≤16 绑定、TSL vs WGSL 代表子集对照与同参考系跨块一致性**（`discovery/research/webgpu-compositor.md`）：
   - 在开发服务器临时穿刺入口（`frontend/spike-image.html` + `frontend/spike/image/`，交付前整体归档入 `discovery/research/prototype/`）实测参考设备 M4 Pro Metal（默认 `requiredLimits: {}` 与适配器上限两档）、SwiftShader 及 Safari 26.x 真实 `limits`（含 sampled / storage texture / storage buffer 独立限额）；在真实 Metal GPU 上验证 20 层 + 20 蒙版分批乒乓合成每着色阶段 sampled texture 严格 `≤ 16`（内部目标 `≤ 8`）、零校验错误与显存峰值；
   - **代表子集双路线对比 + 主候选全量矩阵（回应 `EURI-6` R3）**：在 three.js TSL（`three@0.186.1`）与原生 WebGPU WGSL Compute 两条路线用同一输入/格式/pass 划分对测高信号核心子集（正常、柔光、非可分离色相/明度、坐标哈希溶解、曲线 256×1 LUT、穿透/隔离组、剪贴与羽化蒙版及底图变更上层失效），分开记录冷/热着色器编译耗时、8K 视口帧时间 p95、导出耗时、按需加载包体积、误差与 `frontend/scripts/creative-scene-shading.test.ts` AST 守卫边界；胜出主候选跑通完整 27 种混合模式 + 5 种调整图层矩阵（仅在发现后端特有偏差时扩大对照）；
   - **统一采样参考系跨块一致性（回应 `EURI-6` R4）**：在同设备、同 shader、同 pass 顺序、同 mip、同像素格式及统一文档整数像素中心下，以 `seam-1k` 整图对比 `256` / `512` 分块（覆盖旋转 15°、缩放 1.37×、羽化 16 px、块角与非整块边缘），要求全图与接缝带 `maxAbsDiff === 0`（失败保存首个差异坐标、RGBA 与误差图）；
   - 验证 `9504×6336` 与 `10240×10240` 分条/分块回读导出（单纹理 `≤ 8192`、单缓冲 `≤ 256 MiB`、256 字节行对齐、直通 alpha，两次无损导出解码像素 `maxAbsDiff === 0`）、验证真实 WebGL2 退回路径的 8K 兜底可行性，并验证编辑中 `device.lost` 保留脏分块后恢复输出 `maxAbsDiff === 0`。
4. **工作组 3 · 8K 交互延迟与真实照片导出体积 / 内存峰值基准**（`discovery/research/perf-export.md`）：
   - 在参考设备（Chrome Metal + Safari 复核）使用真实原片构成的 60MP（`9504×6336`，10+ 层）与 67MP（`8192×8192`，10–20 层）实测冷热打开、平移缩放、柔/硬圆画笔（32/128/512px）输入到画面呈现延迟（区分 GPU 提交与帧呈现）、调整层滑块拖动帧率、单笔保存（分开报告本地编码哈希与含模拟/实测上传提交 p95）与进程内存增量/显存峰值，提出 `AC-7` 数值目标与图层上限建议；
   - **真实照片 + 最坏高熵导出体积与 `104.86 MP` 编码峰值（回应 `EURI-6` B2 / R5）**：在 `8192²` / `9504×6336` / `10240²` 实测真实照片与最坏熵的 PNG / JPEG / WebP 实际字节（按浏览器版本、真实输出 MIME/魔数、编码器与 `alpha=0` 保留校验记录），按「回读 → Worker 队列/转移 → 编码 → 输出 → 验证解码」分段计时并记录在途条数、进程内存峰值与失败后释放；并执行 1 次真实后端 `creativemedia` 校验轮次覆盖 `50 MiB`、`320 MiB`、`320 MiB + 1 B` 清理重试与 `10240²` 整图解码派生图，核定 `I1` 全链路（含 `capabilities`、作用域、候选采用与旧客户端兼容）推广清单。
5. **工作组 4 · 限时对照组：PhotoCraft 引擎 WASM**（`discovery/research/photocraft-wasm.md`）：
   - 在仓库外独立 `/tmp/photocraft-wasm-spike/` 及独立 `CARGO_TARGET_DIR` 执行，锁定上游 `storytold/photocraft` SHA（参考 `47907b0986c3e9bd42342bee476d73658bae2ec9` 或最新验证提交），以最薄 `cdylib` 包装仅编译引擎 crate（严禁拿含 egui 的 `apps/photocraft-web` 充当引擎样本）；设 **2 小时检查点**（JS 能否调用一次合成/画笔）与 **4 小时硬止损**（编译、绑定与测量总计），到点必交付可复现结论（SHA、依赖树、命令、raw/gzip 体积与 8K 指标，或首个硬阻塞日志与耗时），零污染主仓。
6. **工作组 5 · Photoshop 2026 一致性基线套件与解码 RGBA 比对框架**（`discovery/research/ps-baseline.md` 与 `discovery/research/ps-reference-kit/`）：
   - 交付确定性 8 位 sRGB 输入图生成器与 SHA-256 清单、覆盖 27 混合模式 + 5 调整图层 + 加深/减淡（阴影/中间调/高光 × 保护色调）的完整参数矩阵 `cases.json`；
   - **哨兵优先 + 规避 UXP/JSX 混用（回应 `EURI-6` R6）**：提供 3 项高风险哨兵用例（Curves、Color Balance、Dodge/Burn）供 Owner 先在目标 PS 2026 验证 ICC、8 位、合成设置、笔刷路径与文件哈希后再批跑，复杂步骤支持目标版本录制 Action 或人工参数表兜底（严禁把 UXP `Copy As JavaScript` 代码塞入 `.jsx`）；
   - 交付严禁经 Canvas2D 的解码直通 RGBA 比对器 `diff-rgba.mjs`（附故意改 1 像素 1 通道的负向自测），先完成 W3C / clean-room float64 公式自校（明确标注哪些仅完成公式自校、待 Gate #2 Owner 回传 PS 参考图校准）与两次无损导出零差校验。
7. **工作组 6 · 桌面浏览器可达替代快捷键实测**（`discovery/research/shortcuts.md`）：
   - **一次性标签页物理按键 + 页外记录（回应 `EURI-6` R6）**：在 Chrome 与 Safari 普通标签页及全屏模式下实测全部 Phase 1 Photoshop 常用键位、保留键（含关闭/新建标签）、替代键与 `Alt` 点击按钮是否真正执行及 `Keyboard Lock` 结果，Edge 明确标注「待测 / Chromium 基线推断」（如父卡要求三端真机则注明由有 Edge 端补测），不以 PWA 安装阻塞 `I1`。
8. **总览结论、原型归档与 Epic v2 修订草案**（`discovery/research/summary.md`、`discovery/research/prototype/`、`discovery/research/epic-revise-draft/`）：
   - 汇总 6 组结论（含任何被证伪假设的实测反例及对 `I1` 影响）与未决事项 `#1`–`#6`、`#8` 的推荐方案、代价与 Owner 待拍板项；
   - 备齐父 Epic v2 修订草案于 `discovery/research/epic-revise-draft/`（保留既有 `architecture: ADD 图像文档模块`，补齐 `I1` 所需的 6+ 份契约并复核 `.lti/contracts/data.md:509` 现状），**绝不在 `I0` 实施分支直接改写父 Epic 根目录 5 份文件**；
   - 归档原型代码入 `discovery/research/prototype/`（附含依赖解析目录、入口与退出条件的复现 `README.md`），校验 `README` 重放与候选 `git ls-tree -r` 清单，确保相对冻结 `APPROVED_PLAN_SHA` 对 `backend/`、`frontend/`、`api/` 及父 Epic 根目录 5 文件零差异。

> **明确非目标**：Phase 2 的大半径高斯模糊、液化位移场、混合颜色带、SAM 2.1 / SlimSAM 浏览器分割 ONNX、`.abr` 解析与 PSD 读写均不在 `I0` 阻塞范围；`I0` 不向生产业务代码、依赖或数据库迁移合入任何实现。

## Acceptance Criteria

- **AC-I0-1（8K 分块容量、`512 KiB` 防超限与 Go/PostgreSQL GC 闭环）**：**WHEN** `discovery/research/storage-gc.md` 完成交付，**THEN** 文档包含基于真实密集原片（10 层与 20 层 + 20 蒙版）在 `256` / `512` 边长下 A1/A2 外置不可变清单根与 B 内联清单（含 Go Payload + HTTP 信封与 8 × 64 KiB 代码作画层反例）的实测容量矩阵，证明首选方案满足快照 `≤ 512 KiB`、命令体 `≤ 1 MiB`、单元 `≤ 4096`；包含首选方案在隔离 Go/PostgreSQL 17 环境下的往返实证（带蒙版旧版恢复、两文档共享块、真实账号写屏障下提交与 GC 交错、顺序 `purge` 后恰好释放一次配额，或对须待正式迁移项标明有条件可行与 `I1` 待证项）；包含 Chrome/Safari Worker 直通无损编解码实测（`alpha ∈ {0,1,2,16,128}` 0 bit 失真、严禁 Canvas2D）、复用媒体 vs 专用分块双路径记账与写屏障锁序、上传/查缺/OPFS/配额结论及 `I1` 6 类竞态测试规程。
- **AC-I0-2（WebGPU 分块 mip 合成、≤16 绑定、TSL vs WGSL 与同参考系跨块一致性）**：**WHEN** `discovery/research/webgpu-compositor.md` 完成交付，**THEN** 文档记录 M4 Pro Metal（默认与适配器上限两档）、SwiftShader 与 Safari 真实 `limits`（分列 sampled / storage texture / storage buffer）及显存峰值；在真实 Metal GPU 上证明 20 层 + 20 蒙版分批乒乓合成每着色阶段 sampled texture 严格 `≤ 16`；以同口径高信号核心子集完成 three.js TSL vs 原生 WGSL Compute 对比（冷/热编译、8K 视口 p95、导出耗时、包体积、AST 守卫边界与明确推荐，不将子集误报为双路线全量）并在胜出主候选跑通 27 混合模式 + 5 调整图层全量矩阵；在统一采样参考系与整数像素中心下证明 `seam-1k` 跨块旋转/缩放/羽化蒙版/上层失效 `maxAbsDiff === 0`（或保存完整反例证据与对 `I1` 影响）；证明 `9504×6336` / `10240×10240` 分条回读单纹理 `≤ 8192`、两次无损导出解码像素 `maxAbsDiff === 0`，并给出真实 WebGL2 退回评估与 `device.lost` 恢复实证。
- **AC-I0-3（8K 交互基准、真实照片导出体积、104MP 编码峰值与 `320 MiB` 策略）**：**WHEN** `discovery/research/perf-export.md` 与 `discovery/research/fixtures/real-photos.json` 完成交付，**THEN** 文档记录授权真实照片样本来源/SHA-256/色彩配置/解码哈希，给出 60MP/67MP（10+ 层）打开、平移缩放、柔/硬圆画笔输入到画面呈现延迟、调整层拖动帧率、单笔保存（区分本地与上传确认 p95）与进程内存/显存峰值及 `AC-7` 数值目标与图层上限建议；给出真实照片与最坏高熵在 `8192²`/`9504×6336`/`10240²` 下 PNG / JPEG / WebP 的真实输出 MIME/魔数、分段计时、在途条数、进程内存峰值与失败后释放实测，并完成 1 次真实后端 `creativemedia` 校验轮次（覆盖 `50 MiB`、`320 MiB`、`320 MiB + 1 B` 清理重试与 `10240²` 解码派生），明确 `I1` 全链路推广清单。
- **AC-I0-4（PhotoCraft 引擎 WASM 限时对照与止损边界）**：**WHEN** `discovery/research/photocraft-wasm.md` 完成交付，**THEN** 文档记录精确上游 commit SHA、依赖树、仓库外独立构建目录命令与 2h/4h 检查点耗时，通过最薄 `cdylib` 包装仅测引擎 crate（严禁以含 egui 的 web 应用充当样本）；到点交付 raw/gzip 体积与同 8K 基准数据或首个硬阻塞日志及明确选型建议，且主仓无任何 Rust/WASM 残留。
- **AC-I0-5（Photoshop 一致性输入套件、哨兵采集规程与解码 RGBA 比对框架）**：**WHEN** `discovery/research/ps-baseline.md` 与 `discovery/research/ps-reference-kit/` 完成交付，**THEN** 目录包含确定性 8 位 sRGB 输入图生成器与 SHA-256 清单、覆盖 27 混合模式 + 5 调整图层 + 加深/减淡（阴影/中间调/高光 × 保护色调）的参数矩阵、含 3 项哨兵先行核对且无 UXP/JSX 混用的 PS 2026 采集规程与兜底方案，以及严禁经 Canvas2D 的解码直通 RGBA 比对器 `diff-rgba.mjs`（通过 1 通道 1 像素负向自测）；已完成公式自校（如实标注待 Gate #2 Owner PS 参考图校准项）并提出分级误差阈值草案。
- **AC-I0-6（桌面浏览器可达替代快捷键实测）**：**WHEN** `discovery/research/shortcuts.md` 完成交付，**THEN** 文档以一次性标签页物理按键 + 页外记录报告本机 Chrome 与 Safari 普通标签页及全屏 `Keyboard Lock` 对 Phase 1 全部 Photoshop 常用键位、浏览器保留键（含关闭/新建标签）与替代键/按钮的实际执行结果，明确标注 Edge 为待测/Chromium 基线推断，产出可直接供 `I1` 落地的快捷键与可达替代对照表（不以 PWA 安装阻塞 `I1`）。
- **AC-I0-7（相对冻结批准基线零生产代码污染、归档重放与只读门禁全绿）**：**WHEN** `I0` 交付 `CANDIDATE_SHA` 进入审查与终验，**THEN** `git diff --exit-code <APPROVED_PLAN_SHA> <CANDIDATE_SHA> -- backend/ frontend/ api/` 退出 0（空差异），原型源码已完整归档至 `discovery/research/prototype/` 且按归档 `README.md` 重放校验通过，记录候选 `git ls-tree -r` 与关键哈希，提交新增总体积 `≤ 30 MiB`，且归档后在干净检出中 `.lti/config.yaml` 四项只读检查（`backend-check`、`frontend-check`、`frontend-test`、`generate-check`）全部通过且执行前后 `git status --short` 保持干净。
- **AC-I0-8（总览结论、父 Epic 根文件零越权修改与 Epic v2 修订草案就绪）**：**WHEN** `I0` 交付 `CANDIDATE_SHA`，**THEN** `discovery/research/summary.md` 逐项回答父 Epic `design.md` 未决事项 `#1`–`#6`、`#8`（含任何证伪结论对 `I1` 的影响及 Owner 拍板选项/代价）；`discovery/research/epic-revise-draft/` 含完整可执行父 Epic v2 修订草案（保留既有 `architecture: ADD 图像文档模块` 并复核 `.lti/contracts/data.md:509` 现状）；`git diff --exit-code <APPROVED_PLAN_SHA> <CANDIDATE_SHA> -- .lti/features/2026-10-22-creative-image-editor/{proposal,design,roadmap,contracts}.md .lti/features/2026-10-22-creative-image-editor/meta.json` 退出 0，且候选树中父 `meta.json` 保留本子项 UID 登记与 `designBinding.version === 1`。

## Impact

- **最终落盘目录（仅本 Change 目录内）**：
  - `.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/`：6 组穿刺研究报告（`storage-gc.md`、`webgpu-compositor.md`、`perf-export.md`、`photocraft-wasm.md`、`ps-baseline.md`、`shortcuts.md`）、总览 `summary.md`、真实照片清单与确定性生成器 `fixtures/`、Photoshop 参考输入套件与比对器 `ps-reference-kit/`、归档原型快照 `prototype/`（含前端穿刺页、Go 隔离验证覆盖层源码与可复现 `README.md`）及父 Epic v2 修订草案 `epic-revise-draft/`。
- **实施期临时目录（交付前必须归档并从代码目录清除，相对 `APPROVED_PLAN_SHA` 零残留）**：
  - `frontend/spike-image.html`、`frontend/spike/image/`：仅在开发服务器运行原型与 Playwright 测量时临时存在，任务 `5.1` 纳入索引后整体 `git mv`（或从 `prototype/` 拷贝运行后清理）确保最终树中不存在；
  - 首选存储方案一次性 Go/PostgreSQL 测试覆盖层：运行并采集真实 PostgreSQL 17 输出后归档至 `discovery/research/prototype/go-storage-spike/` 并从 `backend/` 清除；
  - PhotoCraft WASM 对照编译全程在系统临时目录 `/tmp/photocraft-wasm-spike/` 与独立 `CARGO_TARGET_DIR` 进行，不触碰本仓任何文件。
- **零改动保证（相对冻结 `APPROVED_PLAN_SHA`）**：不修改 `backend/`、`frontend/`、`api/`、`.lti/contracts/`、`.lti/specs/`，也不在 `I0` 实施分支直接改写父 Epic 根目录 5 份文件（规划期 `lti new --epic` 产生的父 `meta.json` 子项登记已在 Gate #1 随 `APPROVED_PLAN_SHA` 冻结）。

## Risk Notes

- **参考设备与低端边界**：本机参考设备为 **Mac16,8（Apple M4 Pro，24 GiB 统一内存，Metal 4，3024×1964 Retina）**，与已验收先例 `scene-webgpu-spike`（R0）和 `scene-trace-spike`（S0）一致。工作组 2 必须同时在「WebGPU 默认 limits（`requiredLimits: {}`）」与「适配器上限」及「SwiftShader 适配」下复测，并单独测试禁用 WebGPU 时的真实 WebGL2 退回路径；真实低显存 Windows 独显/集显设备不在 `I0` 范围内，须在报告中如实披露边界。
- **本机未安装软件边界**：经开场核查，本机已安装 Google Chrome、Safari、`rustc 1.99.1` / `cargo 1.99.1`、`go 1.26.0`、`node 25.9.0`、Docker/PostgreSQL 17（`EURI-6` 已实测 6 项后端基准集成测试全绿）及 Playwright Chromium 缓存；**未安装 Adobe Photoshop 2026 与 Microsoft Edge**，且 `wasm32-unknown-unknown` / `wasm-bindgen` 尚未预装。因此：① Photoshop 参考图由 `I0` 交付确定性输入套件、哨兵校验规程与非 Canvas2D 比对器，Gate #2 交 Owner 用 PS 2026 出图后立即完成阈值校准；② Edge 快捷键标注为「待测 / Chromium 基线推断」，供 Owner 决定是否由有 Edge 端补测；③ PhotoCraft WASM 严格执行 2h/4h 双检查点止损，绝不拖延 `I0` 或污染主仓。
- **着色器缓存、只读门禁与内存纪律**：遵循 `.lti/memory/lessons/2026-10-21-webgpu-perf-warm-shader-cache.md` 分离冷/热着色器编译耗时；遵循 `.lti/memory/lessons/2026-10-24-webgpu-16-textures-metal-only.md` 在真实 Metal GPU 上核验 `≤ 16` 采样纹理绑定；遵循 `.lti/memory/attention.md` 串行运行重型测试与浏览器测量；`make generate-check` 若遇漂移会回写工作树，必须先查明基线漂移且保证 4 项检查运行前后 `git status --short` 均干净。
- **证据提交体积控制**：严禁将原始 8K 照片、未压缩大图或大型 `.wasm` 二进制提交进 Git；`discovery/research/` 新增总体积严格控制在 **`≤ 30 MiB`** 内（真实原片仅存可复取清单、SHA-256、小裁片与 JSON 实测数据）。
- **证伪容忍与阻断处置**：若穿刺证实某核心假设不可行（例如 8K 10 层编辑超预算、WebGL2 无法兜底、某存储路径在 PG 校验受阻等），`I0` 允许任务以「可重放的证伪反例 + 对 `I1` 的明确影响」完结并归档，交 Owner 在 `summary.md` 拍板，绝不强行凑绿或私自改路线。
- **新增局部决定**：
  1. 沿用 R0/S0 先例，前端穿刺原型仅放开发服务器独立页面并在交付前整体归档入 `discovery/research/prototype/`；为支持真实 Go/PostgreSQL 实证，允许首选存储方案使用一次性隔离测试覆盖层，交付前归档并清除 `backend/` 临时文件，保证相对 `APPROVED_PLAN_SHA` 零生产代码改动。
  2. 父 Epic v2 修订草案隔离交付于 `discovery/research/epic-revise-draft/`，不在 `I0` 分支直接篡改父 Epic 根文件；待 `I0` 终验结案与 Owner 决策后，由 `LTI Architect` 基于最新主干合并应用并执行 `lti epic revise`（遵守 lesson `epic-revise-sync-planning-root`）。
  3. 真实照片与程序夹具双轨并行：真实授权照片用于 8K 压缩/导出/查缺真实指标（运行时读取，仓内留哈希与清单），确定性程序生成器用于跨块零误差真值、低透明直通校验与最坏高熵上界。
