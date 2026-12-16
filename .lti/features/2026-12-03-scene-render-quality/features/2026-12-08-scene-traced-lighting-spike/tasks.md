# Tasks

## 1. 穿刺脚手架与公用底座

- [x] 1.1 搭建开发服务器专用穿刺入口 `frontend/spike-traced-lighting.html`、公用加载器 `frontend/spike/traced-lighting/main.ts`（场景装配、`TraceBase`、`ProbeVolume`、`?cold=1` 盐隔离、`?reversedZ=1` 开关、WGSL `@binding` 纹理统计与 GPU 计时工具）及 Playwright 串行驱动 `frontend/spike/traced-lighting/measure.mjs`；启动 Vite 并在真机 Metal 上冒烟通过且 `git diff develop -- frontend/src` 为空。

## 2. 组 1：光追阴影接入点、三阶段 16 纹理预算与参考误差（AC-Q3-1）

- [x] 2.1 实现 `frontend/spike/traced-lighting/tracks/shadows.ts` 原型：`builder.context.getShadow` 每灯最终可见性替换、`TraceTables`↔`shadowBudget` 灯光通道映射、`occludedWithin` 原型、片元 vs compute 遮罩对比、1024-sample 无偏阴影参考与第 2 档代理自阴影测试；在真机 Metal 串行跑通满预算三阶段 ≤ 16 纹理压测、64/16 帧误差及代理自阴影对照，产出 `discovery/research/shadows.md` 与关键对照图。

## 3. 组 2：逐像素 Final Gather 与 `render/trace` 接口（AC-Q3-2）

- [x] 3.1 实现 `frontend/spike/traced-lighting/tracks/finalGather.ts` 原型：`gatherOne` 原型接口、片元 vs compute、正交/单变量对照矩阵（`K ∈ {1,2,4}`、原始 vs 代理、全程 vs 限距 1 m / 2 m + Q2 探针、纯 BVH vs Screen-Space + BVH、空间滤波、环境 mip、`ao` 来源）及 `seen`+`composite` 双路供给；以 Q2 16-bounce 固定参考在真机 Metal 串行测齐噪点、区域误差、耗时与 ≤ 16 纹理余量，产出 `discovery/research/final-gather.md` 与对照图。

## 4. 组 3：Reversed-Z 独立兼容性验证（AC-Q3-3）

- [x] 4.1 实现 `frontend/spike/traced-lighting/tracks/reversedZ.ts` 原型：以 `WebGPURenderer({ reversedDepthBuffer: true })` 串行实测工作台（`lit`/`clay`/`wireframe`/`line`/正交）、WebGL2 后端与实时 GI 全链路（含本地硬编码深度点与上游 `DenoiseNode`/`SSSNode` 表现），产出 `discovery/research/reversed-z.md` 并给出明确 Go / Defer 建议。

## 5. 组 4：视口冷/暖零重编译动静切换与运动期采集（AC-Q3-4）

- [x] 5.1 实现 `frontend/spike/traced-lighting/tracks/viewportSwitch.ts` 原型：结合组 1 结论实测预构建双管线/双 Context 切换在 `?cold=1` 冷首次停手与暖再次停手的 `programs` 增量与首帧耗时、原生 DPR 渐进收敛与编辑清零复位，以及运动期半分辨率 Final Gather 的帧时/跳变对照，产出 `discovery/research/viewport-switch.md` 与对照图。

## 6. 组 5：M4 Pro 性能标定、阈值提案、原型归档与 Epic 修订草稿（AC-Q3-5、AC-Q3-6）

- [x] 6.1 运行 `frontend/spike/traced-lighting/tracks/benchmarks.ts` 在 M4 Pro 串行采集全部参考场景与 2000 万面压力场景的冷/暖交互帧时与 2K 导出各段耗时，汇总 Q1/Q2/Q3 数据产出 `discovery/research/thresholds.md` 与 `discovery/research/summary.md`（含 U4–U11 建议、AC-1..AC-8 数值阈值、`engines.ts` 保守 `slack` 建议及 U8 低性能设备后续补测清单）。
- [x] 6.2 将 `frontend/spike-traced-lighting.html` 与 `frontend/spike/traced-lighting/` 整体 `git mv` 进本子项 `discovery/research/prototype/` 并附 `README.md`，验证 `git diff develop -- frontend/src frontend/package.json frontend/package-lock.json backend/` 为空且证据总体积 ≤ 30 MB；起草 Epic 修订稿交 owner 审阅（批准后于主检出执行 `lti epic revise`）。
