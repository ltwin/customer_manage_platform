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

父 Epic 的 Phase 1 目标是交付「8K 级高分辨率 + 轻量级仿 Photoshop 核心工具 + AI Native 助手接入」，其中工作台默认布局（`01` 主定稿）与 `I5` 独立客户端任务表（`creative_image_jobs`）已由 Owner 于 2026-12-08 锁定（对应 Epic `design.md` 未决事项 `#7` 部分与 `#9`）。在 `I1`（`image-document-shell`）正式动工并落地共享契约前，必须通过有界技术穿刺消除 6 类高切换成本架构不确定性（回答 Epic `design.md` 未决事项 `#1`–`#6`、`#8` 与红队评审 `EURI-4` 的 `B1` / `R1` / `R2` / `R3` / `N1` / `N2`）：

1. **8K 分块存储与 `512 KiB` 快照上限**：密集 8K（10–20 层 + 蒙版）如何不撞破 `creativedocument` 的 `512 KiB` 快照上限与 `4096` 单元上限，以及如何建立「上传暂存 → 命令同事务每版持有 → 回收站/彻底删除 → GC 物理回收与配额释放」无漏洞闭环；
2. **WebGPU 分块 mip 合成与着色路线**：如何在严格控制单着色阶段 sampled texture `≤ 16`、单纹理边长 `≤ 8192` 的前提下完成 8K 合成与分条导出；比较 three.js TSL vs 原生 WebGPU WGSL compute，验证跨块边界像素一致性、底图修改上层失效、WebGL2 兜底可行性与 `device.lost` 恢复；
3. **8K 交互性能与导出体积基准**：确定参考设备上的 8K 交互延迟、内存峰值、图层上限建议与真实照片 `8K` / `10240²` 导出体积，核定 `320 MiB` 大导出上限全链路推广策略；
4. **PhotoCraft 引擎 WASM 限时对照组**：在严格时间盒内检验仅编译引擎 crate（不含 egui）为 WASM 的体积、内存与嵌入边界；
5. **Photoshop 2026 一致性基线方案**：提供确定性输入测试套件、Photoshop 采集规程与不经 Canvas2D 预乘 alpha 的解码 RGBA 像素比对框架，供 Owner 协助产出参考图并校准误差阈值；
6. **桌面浏览器可达替代快捷键**：实测普通标签页下的 Photoshop 常用键位与可达替代方案，明确不以 PWA 安装阻塞 `I1`。

本次交付**不交付 Epic 共享契约**（`delivers: []`），**不改变任何产品行为**（`behavior: none`），**绝不向业务代码、依赖或 OpenAPI 合入任何原型代码**；所有实测数据、研究报告、测试工具、原型源码快照与 Epic v2 修订草案均沉淀在 `I0` 的 `discovery/research/` 目录内，待 `I0` 终验结案并由 Owner 拍板后，经 `lti epic revise` 回填父 Epic `design.md` 与 `contracts.md`，再启动 `I1`。

## What Changes

1. **确定性 8K 基准夹具生成器**（`discovery/research/fixtures/`）：
   - 提供可复现的程序化测试图像生成器（支持 `9504×6336` 60MP、`8192×8192` 67MP、`10240×10240` 104.86MP 及 `1024×1024` 跨块对照基准），涵盖三类真实摄影熵分布（纯净人像、高频细节纹理、胶片颗粒）+ 低透明直通 alpha 测试条（`alpha = 1, 2, 16, 128`）+ 合成高熵压力反例；不向 Git 提交原始 8K 未压缩大图。
2. **工作组 1 · 8K 分块存储、`512 KiB` 防超限与三时点 GC 闭环**（`discovery/research/storage-gc.md`）：
   - 在 `256` / `512` 边长与 10 层 / 20 层含蒙版密集 8K 文档下，实测对比「外置不可变清单根引用（优先，区分复用受控内容修订 A1 vs 专表 A2）」与「内联紧凑清单 + 上限冻结（B）」的完整快照载荷、命令体字节、50 步历史写入量、单元数与 GC 持有行数，并跑通「新建 → 单脏块保存 → 另标签重开与差集同步 → 恢复带蒙版旧版」四步验证；
   - 在真实浏览器 Worker 中对比直通无损 RGBA + deflate/zstd、纯直通无损 PNG 与无损 WebP（严禁经 Canvas2D 预乘 alpha，核验低透明像素 0 bit 精度丢失），评估服务端代理 vs 对象存储直传、批量查缺协议、提交合并窗口、同步/异步校验、OPFS 必要性与 `20 GiB` 配额影响；
   - 输出完整三时点 GC 持有状态机、锁序及 `I1` 必测的 6 类并发竞态集成测试规程。
3. **工作组 2 · WebGPU 分块 mip 合成、≤16 绑定、TSL vs WGSL 与跨块一致性**（`discovery/research/webgpu-compositor.md`）：
   - 在仅开发服务器可访问的临时穿刺页（`frontend/spike-image.html` + `frontend/spike/image/`，交付前整体移入 `discovery/research/prototype/`）中实测参考设备 Metal（默认 limits 与适配器上限两档）、SwiftShader 及 Safari 实际 `limits`；
   - 验证视口裁剪 + 分块 mip 驻留 + 分批乒乓合成，在真实 Metal GPU 上保证 20 层 + 20 蒙版时单着色阶段 sampled texture 严格 `≤ 16`；
   - 对比 three.js TSL（r186.1）与原生 WebGPU WGSL Compute 实现 27 种混合模式（含坐标确定性溶解、非可分离 HSL）、穿透/正常组、剪贴/图层蒙版与 5 种调整图层，分开记录冷/热着色器编译耗时、帧时间、包体积及对 `frontend/scripts/creative-scene-shading.test.ts` AST 守卫的边界影响；
   - 验证底图变更触发上方非线性调整与混合层的缓存失效重算，以 `1024×1024` 整图单 pass 为真值验证跨块旋转插值、羽化蒙版与非线性调整边界像素零误差（`maxAbsDiff === 0`）；
   - 验证 `9504×6336` 与 `10240×10240` 分条/分块回读导出（单纹理 `≤ 8192`、单缓冲 `≤ 256 MiB`、处理 256 字节行对齐与直通 alpha）、评估 WebGL2 兜底可行性，并验证编辑中 `device.lost` 保留脏分块恢复。
4. **工作组 3 · 8K 交互性能基线与真实照片导出体积基准**（`discovery/research/perf-export.md`）：
   - 在参考设备上实测 60MP（`9504×6336`，10+ 层）与 67MP（`8192×8192`，10–20 层）的冷热打开、平移缩放、柔/硬圆画笔（32/128/512px）涂抹延迟、调整层滑块拖动帧率、单笔增量保存与内存/显存峰值，提出 `AC-7` 性能目标与单文档图层数上限建议；
   - 实测三类真实照片熵分布 + 合成高熵反例在 `8192²` / `9504×6336` / `10240²` 下 PNG / JPEG / WebP（含 Chrome 与 Safari 编码能力差异）的字节体积与耗时，核定 `I1` `320 MiB` 大导出上限全链路推广清单与超限报错恢复口径。
5. **工作组 4 · 限时对照组：PhotoCraft 引擎 WASM**（`discovery/research/photocraft-wasm.md`）：
   - 在严格时间盒（2–4 小时）及仓库外独立临时目录内锁定 `storytold/photocraft` 上游 SHA，仅编译引擎 crate 为 `wasm32-unknown-unknown`（不含 egui），在同 8K 基准下测包体积、wasm32 4 GiB 内存空间压力、合成与画笔核心指标及嵌入边界；触及编译/架构硬阻塞时按止损口径如实记录可复现日志与结论，不演变为第二套编辑器。
6. **工作组 5 · Photoshop 2026 一致性基线输入套件与解码像素比对框架**（`discovery/research/ps-baseline.md` 与 `discovery/research/ps-reference-kit/`）：
   - 交付确定性 8 位 sRGB 输入图生成器、27 种混合模式 + 5 种调整图层 + 加深/减淡（阴影/中间调/高光 × 保护色调）参数矩阵、Photoshop 2026 `.jsx` 自动化脚本与人工采集核对清单；
   - 交付严禁经 Canvas2D 的解码直通 RGBA 像素逐像素比对脚本 `diff-rgba.mjs`，先基于 W3C / clean-room float64 真值完成自校与两次导出确定性验证（`maxAbsDiff === 0`），并提出待 Owner Gate #2 用 PS 参考图校准的误差阈值方案。
7. **工作组 6 · 桌面浏览器可达替代快捷键实测**（`discovery/research/shortcuts.md`）：
   - 在 Chrome 与 Safari 普通标签页及全屏模式下逐项实测 Phase 1 全部 Photoshop 2026 常用键位、`Alt` 点击替代入口及 `Keyboard Lock` 现状（明确注明 Edge 未安装于本机参考环境并给 Chromium 基线对照，明确不以 PWA 安装阻塞 `I1`），沉淀可直接用于 `I1` 的快捷键与替代组合对照表。
8. **总览结论、原型归档与 Epic v2 修订草案**（`discovery/research/summary.md`、`discovery/research/prototype/`、`discovery/research/epic-revise-draft/`）：
   - 汇总 6 组结论与未决事项 `#1`–`#6`、`#8` 的推荐方案、备选代价与 Owner 待拍板清单；
   - 备齐可直接应用的父 Epic v2 修订草案（含 `I1` 开工前需补齐的 `data: ADD 图像文档`、`data: ADD 像素分块`、`data: MODIFY 导出图来源`、`api: ADD 图像文档命令`、`api: ADD 上传像素分块`、`api: ADD 导出图像文档` 及按需 2D 着色契约草案），**严禁在 `I0` 分支内直接改写父 Epic 根目录文件**（防止 `I0` 自身 `designBinding` 失效）；
   - 将临时穿刺页与源码整体 `git mv` 移入 `discovery/research/prototype/` 并附复现说明，确保最终交付提交对 `backend/`、`frontend/`、`api/` 零改动。

> **明确非目标**：Phase 2 的大半径高斯模糊、液化位移场、混合颜色带、SAM 2.1 / SlimSAM 浏览器分割 ONNX、`.abr` 解析与 PSD 读写均不在 `I0` 阻塞范围；`I0` 不向业务代码、依赖或数据库迁移写入任何生产实现。

## Acceptance Criteria

- **AC-I0-1（8K 分块容量、`512 KiB` 防超限与三时点 GC 闭环）**：
  - **WHEN** `discovery/research/storage-gc.md` 完成交付，**THEN** 文档包含真实密集 8K（`9504×6336`、`8192×8192`、`10240×10240`，10 层与 20 层含蒙版）在 `256` / `512` 边长下「外置不可变清单根引用（A1 / A2）」与「内联紧凑清单（B）」的完整载荷、命令体、50 步历史写入、单元数及 GC 持有行数实测对比，证明推荐方案走通「新建 → 单脏块保存 → 另标签重开与差集同步 → 恢复带蒙版旧版」且严格满足快照 `≤ 512 KiB`、命令体 `≤ 1 MiB`、单元 `≤ 4096`；包含 Worker 直通无损编解码实测（`alpha = 1, 2, 16, 128` 零精度丢失、严禁 Canvas2D）、上传/查缺/OPFS/配额结论，以及完整三时点 GC 持有状态机、锁序与 `I1` 6 类竞态测试规程。
- **AC-I0-2（WebGPU 分块 mip 合成、≤16 绑定、TSL vs WGSL 与跨块一致性）**：
  - **WHEN** `discovery/research/webgpu-compositor.md` 完成交付，**THEN** 文档记录参考设备 M4 Pro Metal（默认与适配器上限两档）、SwiftShader 与 Safari 的真实 `limits` 与显存峰值；在真实 Metal GPU 上证明 20 层 + 20 蒙版分批乒乓合成每着色阶段 sampled texture 严格 `≤ 16`；给出 TSL vs 原生 WGSL Compute 在 27 种混合模式 + 5 种调整图层上的冷/热编译耗时、8K 性能、包体积与 `frontend/scripts/creative-scene-shading.test.ts` AST 守卫对比及明确推荐；证明底图变更触发上方非线性调整/混合层失效重算，且 `1024×1024` 跨块旋转插值、羽化蒙版与非线性调整相对单 pass 整图参考 `maxAbsDiff === 0`；证明 `9504×6336` / `10240×10240` 分条/分块回读导出单纹理 `≤ 8192`、两次导出解码像素 `maxAbsDiff === 0`，并给出 WebGL2 兜底评估与 `device.lost` 保留脏分块恢复实测。
- **AC-I0-3（8K 交互基准、导出体积与 `320 MiB` 策略）**：
  - **WHEN** `discovery/research/perf-export.md` 完成交付，**THEN** 文档给出参考设备上 60MP / 67MP（10+ 层）打开、平移缩放、柔/硬圆画笔延迟、调整层拖动帧率、增量保存与内存/显存峰值的实测数据及 `AC-7` 数值目标与图层上限建议；给出三类真实照片熵分布 + 合成高熵反例在 `8192²` / `9504×6336` / `10240²` 下 PNG / JPEG / WebP（含 Safari 编码约束）实际字节与耗时，明确 `I1` `320 MiB` 全链路推广文件清单与超限恢复口径。
- **AC-I0-4（PhotoCraft 引擎 WASM 限时对照）**：
  - **WHEN** `discovery/research/photocraft-wasm.md` 完成交付，**THEN** 文档记录精确上游 commit SHA、严格时间盒执行记录（仓库外隔离编译，零修改主仓依赖/代码）；若编译成功则给出包体积、wasm32 内存压力、同 8K 基准合成/画笔指标与嵌入边界，若触及硬阻塞则给出可复现错误日志与止损分析，并给出明确的选型维持/重议结论。
- **AC-I0-5（Photoshop 一致性输入套件与解码 RGBA 比对框架）**：
  - **WHEN** `discovery/research/ps-baseline.md` 与 `discovery/research/ps-reference-kit/` 完成交付，**THEN** 目录包含确定性 8 位 sRGB 输入图生成器与 SHA-256 清单、覆盖 27 种混合模式 + 5 种常规调整图层 + 加深/减淡（阴影/中间调/高光 × 保护色调）的 Photoshop 2026 `.jsx` 采集脚本与人工核对规程，以及严禁经 Canvas2D 的解码直通 RGBA 像素比对脚本 `diff-rgba.mjs`；已在 W3C / clean-room float64 真值上完成自校并提出待 Owner Gate #2 校准的像素误差阈值草案。
- **AC-I0-6（桌面浏览器可达替代快捷键实测）**：
  - **WHEN** `discovery/research/shortcuts.md` 完成交付，**THEN** 文档给出本机 Chrome 与 Safari 普通标签页及全屏 `Keyboard Lock` 对 Phase 1 全部 Photoshop 常用键位的逐项实测结果、Edge Chromium 基线对照说明，以及可直接落地 `I1` 的可达替代快捷键与 `Alt` 按钮入口表（不以 PWA 安装阻塞 `I1`）。
- **AC-I0-7（零生产代码污染与只读门禁全绿）**：
  - **WHEN** `I0` 交付 `CANDIDATE_SHA` 进入审查与终验，**THEN** `git diff origin/develop --stat -- backend/ frontend/ api/` 完全为空，所有原型代码已归档至 `discovery/research/prototype/` 并附复现 `README.md`，提交新增体积 `≤ 30 MiB`，且 `.lti/config.yaml` 的四项只读检查（`backend-check`、`frontend-check`、`frontend-test`、`generate-check`）全部通过。
- **AC-I0-8（总览与 Epic v2 修订草案就绪）**：
  - **WHEN** `I0` 交付 `CANDIDATE_SHA`，**THEN** `discovery/research/summary.md` 逐项回答父 Epic `design.md` 未决事项 `#1`–`#6`、`#8` 并清晰列出需 Owner 拍板的选项与代价；`discovery/research/epic-revise-draft/` 包含完整就绪的父 Epic v2 修订草案（含 `I1` 所需的 6+ 份目标契约正文），且父 Epic 根目录文件在 `I0` 分支未被直接修改（保持 `designBinding.version === 1` 完整有效），待 `I0` 终验结案并经 Owner 决策后由 `LTI Architect` 执行 `lti epic revise`。

## Impact

- **最终落盘目录（仅本 Change 目录内）**：
  - `.lti/features/2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/`：6 组穿刺研究报告（`storage-gc.md`、`webgpu-compositor.md`、`perf-export.md`、`photocraft-wasm.md`、`ps-baseline.md`、`shortcuts.md`）、总览 `summary.md`、确定性生成器 `fixtures/`、Photoshop 参考输入套件与比对工具 `ps-reference-kit/`、原型源码快照 `prototype/`（含 `README.md`）与父 Epic v2 修订草案 `epic-revise-draft/`。
- **实施期临时文件（交付前必须移出或清理，不留入最终提交）**：
  - `frontend/spike-image.html`、`frontend/spike/image/`：仅在开发服务器运行原型与 Playwright 测量时临时存在，任务 `5.1` 整体 `git mv` 移入 `discovery/research/prototype/`；
  - PhotoCraft WASM 对照编译全程在系统临时目录（仓库外）进行，不向本仓引入 `Cargo.toml` / `.wasm` / 新 npm 依赖。
- **零改动保证**：不修改 `backend/`、`frontend/src/`、`frontend/package.json`、`frontend/package-lock.json`、`api/openapi.yaml`、`.lti/contracts/`、`.lti/specs/`，也不在 `I0` 分支内直接改写父 Epic 根目录规划文件。

## Risk Notes

- **参考设备与低端边界**：本机参考设备为 **Mac16,8（Apple M4 Pro，24 GiB 统一内存，Metal 4，3024×1964 Retina）**，与已验收先例 `scene-webgpu-spike`（R0）和 `scene-trace-spike`（S0）一致。为避免高估普通设备能力，工作组 2 必须同时在「WebGPU 默认 limits（不额外申请 `requiredLimits`，`maxTextureDimension2D=8192`、`maxSampledTexturesPerShaderStage=16`、`maxBufferSize=256 MiB`）」和「SwiftShader 适配」下复测；真实低显存 Windows 独显/集显设备不在 `I0` 范围内，须在报告中如实披露适用边界。
- **本机未安装软件边界**：经开场核查，本机已安装 Google Chrome、Safari、`rustc 1.99.1` / `cargo 1.99.1`、`go 1.26.0`、`node 25.9.0` 及 Playwright Chromium 缓存；**未安装 Adobe Photoshop 2026 与 Microsoft Edge**，且 `wasm32-unknown-unknown` / `wasm-bindgen` 尚未预装。因此：① Photoshop 参考图集由 `I0` 交付确定性输入套件 + `.jsx` 采集脚本 + 比对工具，并在 Gate #2 交 Owner 用 Photoshop 出图后立即完成阈值校准；② Edge 快捷键按 Chromium 基线核查并标注差异风险，供 Owner 决定是否补测 Windows Edge；③ PhotoCraft WASM 严格执行 2–4 小时时间盒与仓库外隔离编译，遇上游编译/依赖硬阻塞立即止损记录证据，绝不拖延 `I0` 或污染主仓。
- **着色器缓存与只读门禁纪律**：遵循 `.lti/memory/lessons/2026-10-21-webgpu-perf-warm-shader-cache.md` 分开测量冷/热着色器编译耗时；遵循 `.lti/memory/lessons/2026-10-24-webgpu-16-textures-metal-only.md` 在真实 Metal GPU 上核验 `≤ 16` 采样纹理绑定（绝不以 SwiftShader 绿灯冒充 Metal 通过）；遵循 `.lti/memory/attention.md` 串行运行重型浏览器/编译测量，关注本机内存与 CPU 压力。
- **证据提交体积控制**：严禁将原始 8K 未压缩图片或大型二进制 `.wasm` 提交进 Git；`discovery/research/` 全部新增资产总大小严格控制在 **`≤ 30 MiB`** 内（通过确定性生成器 + 结构化 JSON 数据 + 关键对比裁片 JPEG/PNG 留证）。
- **阻断性结论处置**：若穿刺证实某核心假设不可行（例如 8K 10 层编辑在参考设备显存/延迟不可接受，或 WebGL2 无法兜底而需强依赖 WebGPU），`I0` 如实归档实测证据并在 `summary.md` 呈交 Owner 裁决，绝不在 `I0` 内私自更改 Epic 路线或偷换规格。
- **新增局部决定**：
  1. 沿用 `scene-webgpu-spike`（R0）与 `scene-trace-spike`（S0）先例，穿刺原型仅放开发服务器独立页面 `frontend/spike-image.html` + `frontend/spike/image/`，结束前整体 `git mv` 入 `discovery/research/prototype/`，保持 `backend/`、`frontend/`、`api/` 零改动。
  2. 为防止在 `I0` 分支内改写父 Epic 文件导致 `I0` 自身 `designBinding` 过期或触发越权修改，`I0` 将完整的父 Epic v2 修订内容产出至 `discovery/research/epic-revise-draft/`；待 `I0` 终验结案并经 Owner 逐项拍板后，由 `LTI Architect` 执行正式 `lti epic revise` 并推送 `origin/develop`。
  3. 8K 基准图片与 Photoshop 参考输入套件均采用确定性脚本生成并记录 SHA-256，确保任意开发机可 100% 复现且不膨胀 Git 仓库。
