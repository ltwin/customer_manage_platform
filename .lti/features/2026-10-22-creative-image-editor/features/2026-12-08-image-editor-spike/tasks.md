# Tasks

## 1. 基准夹具、分块存储与三时点 GC 闭环（工作组 1）

- [ ] 1.1 确定性 8K 基准夹具生成器：在 `discovery/research/fixtures/` 实现按块流式生成的确定性像素与测试图生成器（覆盖 `seam-1k` `1024×1024`、`portrait-60mp` `9504×6336`、`square-8k` `8192×8192`、`max-10k` `10240×10240`，包含纯净人像/高细节纹理/胶片颗粒三类真实摄影熵分布、合成高熵反例及 `alpha ∈ {0,1,2,4,16,128,255}` 低透明直通 alpha 测试条）并附自校验测试。完成判据：同种子连续运行两次产出逐字节相同，生成 60MP/67MP 分块不爆内存且提交进仓库仅含轻脚本与校验清单。
- [ ] 1.2 8K 分块容量与 `512 KiB` 快照上限实测（响应 B1）：编写并运行对照验证脚本（严格对齐 `creativedocument/document.go:36-37` `524,288 B` 快照上限 / `4096` 单元上限与 `httpapi/creative_canvas.go:265` `1 MiB` 请求体上限），在 `256` / `512` 边长与 10 层 / 20 层+20 蒙版密集 8K 文档下对比外置不可变清单根引用（A1 复用内容修订 vs A2 独立清单表，含单层改块重写放大评估）与内联紧凑清单+上限冻结（B），并跑通「新建 → 单脏块保存 → 另标签重开与 `since_revision`/`units` 差集同步 → 恢复带蒙版旧版」四步链路。完成判据：`discovery/research/storage-gc.md` 记录完整对比表、JSON 原始证据与推荐方案边界，推荐方案四步全通且远低于三项硬上限。
- [ ] 1.3 Worker 无损直通编解码、上传协议、OPFS 与三时点 GC 闭环（响应 R1）：在 Chrome 与 Safari 真实 Web Worker 中实测原始直通 RGBA + deflate/zstd、纯直通无损 PNG 与无损 WebP 的耗时、压缩比与内存峰值（对低透明测试条硬断言 `maxAbsDiff === 0`，严禁经 Canvas2D）；对比服务端代理批量上传 vs 对象存储预签名直传、批量查缺协议、提交合并窗口、校验同步/异步、OPFS 实测必要性与 `20 GiB` 配额计费；绘制「暂存 TTL → 命令同事务每版持有 → 回收站保留 → purge 释放 → GC 回收与配额释放」状态机、锁序及 `I1` 6 类竞态集成测试规程。完成判据：上述实测数据、状态机与测试规程完整写入 `discovery/research/storage-gc.md`。

## 2. WebGPU 分块 mip 合成、≤16 绑定与着色路线对比（工作组 2）

- [ ] 2.1 穿刺页骨架、设备 Limits 探测与分块 mip / ≤16 绑定验证（响应 R3）：建立开发服务器专用穿刺页 `frontend/spike-image.html` 与 `frontend/spike/image/`（`vite build` 产物不含该页），在参考设备 M4 Pro Metal（默认 `requiredLimits: {}` 与适配器上限两档）、SwiftShader 及 Safari 实测记录完整 `limits`；实现视口裁剪 + 分块 mip 驻留 + 分批乒乓合成，在真实 Metal GPU 上验证 20 层像素 + 20 蒙版每着色阶段 sampled texture 严格 `≤ 16`、零黑屏与峰值显存。完成判据：`discovery/research/webgpu-compositor.md` 记录设备 limits 表、每 pass 绑定数与 Metal 实测截图/JSON，`vite build` 产物不含穿刺页。
- [ ] 2.2 TSL vs 原生 WGSL Compute 对比、上层缓存失效与跨块零误差验证（响应 R3）：分别以 three.js TSL（r186.1）与原生 WebGPU WGSL Compute 实现 27 种混合模式（含坐标确定性溶解、非可分离 HSL）、穿透/正常组、剪贴/图层蒙版及 5 种 Phase 1 调整图层，按 lesson `webgpu-perf-warm-shader-cache` 分开测冷/热着色器编译耗时、8K 视口与导出耗时、按需加载包体积及对 `frontend/scripts/creative-scene-shading.test.ts` AST 守卫的划界影响；验证底图改动触发上方非线性调整与混合层失效重算；以 `seam-1k` 单 pass 整图为真值验证跨块旋转插值、羽化蒙版与非线性调整边界像素 `maxAbsDiff === 0`。完成判据：两条路线同口径对比数据、AST 守卫边界方案、缓存失效与跨块 `maxAbsDiff === 0` 证据全部写入 `discovery/research/webgpu-compositor.md` 并给出明确推荐。
- [ ] 2.3 分条/分块回读导出、WebGL2 兜底评估与 `device.lost` 恢复（响应 R3）：验证 `9504×6336` 与 `10240×10240` 分条/分块离线回读导出（全程零 `> 8192` 纹理申请、零 `> 256 MiB` 单读回缓冲、正确处理 256 字节行对齐与直通 alpha，两次导出解码像素 `maxAbsDiff === 0`）；实测评估 WebGL2 兜底在 8K 10 层合成与后台读回上的可行性；模拟编辑中 `device.destroy()` 触发 `device.lost`，验证 CPU/OPFS 未提交脏分块保留与管线重建后输出 `maxAbsDiff === 0`。完成判据：分条导出、WebGL2 结论与 `device.lost` 恢复证据补入 `discovery/research/webgpu-compositor.md`。

## 3. 8K 交互基准、导出体积与 PhotoCraft 限时对照（工作组 3 & 4）

- [ ] 3.1 8K 交互性能基线与真实照片导出体积基准（响应 R2）：在参考设备 M4 Pro（Chrome Metal + Safari 关键复核）实测 `portrait-60mp`（10+ 层）与 `square-8k`（10–20 层）的冷热打开、平移缩放、柔/硬圆画笔（32/128/512px）涂抹延迟、调整层滑块拖动帧率、单笔增量保存与 JS/Worker/GPU 内存峰值，提出 `AC-7` 目标数值与图层上限建议；实测 4 熵剖面 × `8192²`/`9504×6336`/`10240²` 下 PNG / JPEG / WebP（含 Chrome 与 Safari 编码能力实测）体积与耗时，核对 `creativemedia` / `creativestaging` 全链路 `320 MiB` 推广清单与超限恢复口径。完成判据：`discovery/research/perf-export.md` 与原始 JSON 数据完整落盘，回答未决 `#4` 与 `#6`。
- [ ] 3.2 PhotoCraft 引擎 WASM 限时对照组（响应 N1）：在仓库外 `/tmp/photocraft-wasm-spike/` 按 2–4 小时严格时间盒锁定 `storytold/photocraft` 上游 commit SHA，仅尝试将引擎 crate（不含 egui）编译为 `wasm32-unknown-unknown`；编通则在 `square-8k` 同基准测包体积、wasm32 4 GiB 内存上限压力、合成/画笔核心性能与嵌入边界，触及硬阻塞或超时则按止损口径记录完整可复现命令与日志。完成判据：`discovery/research/photocraft-wasm.md` 落盘精确上游 SHA、实测或止损证据与明确选型建议，且主仓无任何 Rust/WASM 残留。

## 4. Photoshop 一致性套件与桌面浏览器快捷键实测（工作组 5 & 6）

- [ ] 4.1 Photoshop 2026 一致性输入套件、采集规程与解码 RGBA 比对框架：在 `discovery/research/ps-reference-kit/` 交付确定性 8 位 sRGB 输入图生成器（`generate-inputs.mjs` + `inputs.sha256.json`）、覆盖 27 种混合模式 + 5 种常规调整图层 + 加深/减淡（阴影/中间调/高光 × 保护色调）的参数矩阵 `cases.json`、Photoshop 2026 脚本 `capture-ps2026.jsx` 与人工采集核对清单 `ps-capture-guide.md`，以及严禁经 Canvas2D 的解码直通 RGBA 逐像素比对器 `diff-rgba.mjs`；先以 W3C / clean-room float64 真值完成自校并提出待 Owner Gate #2 校准的像素误差阈值草案。完成判据：独立运行 `generate-inputs.mjs` 与 `diff-rgba.mjs` 自校通过（两次导出 `maxAbsDiff === 0`），说明与阈值草案写入 `discovery/research/ps-baseline.md`。
- [ ] 4.2 桌面浏览器可达替代快捷键实测（响应 N1）：在穿刺页新增 `?case=shortcuts` 交互探针，在本机 Chrome 与 Safari 普通标签页及全屏模式下逐项实测 Phase 1 全部 Photoshop 2026 常用键位、`Alt` 点击替代入口与 `navigator.keyboard?.lock` 现状（如实记录 Edge 未安装于本机及 Chromium 基线对照，明确不以 PWA 安装阻塞 `I1`）。完成判据：`discovery/research/shortcuts.md` 产出完整逐键实测表与可直接供 `I1` 落地的可达替代快捷键对照表。

## 5. 汇总结论、原型归档、Epic v2 修订草案与零代码污染核验

- [ ] 5.1 穿刺总览、原型移出归档、Epic v2 修订草案与门禁核验：编写 `discovery/research/summary.md`（逐项回答父 Epic `design.md` 未决事项 `#1`–`#6`、`#8`，列出需 Owner 拍板的选型、代价与推荐）；在 `discovery/research/epic-revise-draft/` 备齐完整就绪的父 Epic v2 修订草案（`design.md`、`contracts.md` 含 `I1` 所需的 6+ 份契约、`proposal.md`、`roadmap.md`，绝不直接改写父 Epic 根目录文件）；将 `frontend/spike-image.html` 与 `frontend/spike/image/` 整体 `git mv` 移入 `discovery/research/prototype/` 并附复现 `README.md`，清除仓库内全部临时文件；核验提交新增体积 `≤ 30 MiB`、`git diff origin/develop --stat -- backend/ frontend/ api/` 为空、`git diff origin/develop -- .lti/features/2026-10-22-creative-image-editor/{proposal,design,roadmap,contracts}.md .lti/features/2026-10-22-creative-image-editor/meta.json` 为空，且 `.lti/config.yaml` 四项只读检查（`backend-check`、`frontend-check`、`frontend-test`、`generate-check`）全部通过。完成判据：全部断言与 4 项只读检查全绿，`tasks.md` 全项核对勾完。
