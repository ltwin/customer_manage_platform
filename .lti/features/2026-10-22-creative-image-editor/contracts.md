<!-- 已批准的目标契约，不代表项目当前已实现。
2026-12-07 Phase 1 修订说明：
基线 v1 仅包含不依赖 I0 穿刺结论的架构契约 `architecture: ADD 图像文档模块`，与当前所有活跃 Epic 无精确契约冲突，可直接支持 Owner 激活 Epic 启动 I0 穿刺。

后续按阶段经 `lti epic revise` 补齐并批准的目标契约：
1. I0 穿刺完成后、I1 开工前补齐（见 design.md「未决事项」1、2、6、7）：
   - `data: ADD 图像文档`、`data: ADD 像素分块`、`data: MODIFY 导出图来源`（推广 `based_on` 支持 `layered_image`）
   - `api: ADD 图像文档命令`、`api: ADD 上传像素分块`、`api: ADD 导出图像文档`
   - 若 I0 选用独立 WGSL 着色路径，同步新增 2D 光栅着色模式契约并明确与 `patterns: 场景着色写法` 静态检查的隔离边界
2. I2–I4 开工前按需迭代 `data: 图像文档` 与 `api: 图像文档命令`（选区/蒙版/5 种调整图层增量）。
3. I5 开工前补齐并协调：
   - 客户端任务契约（与 `scene-editor-3d`、`creative-mcp-server` 协调推广 `data: 场景客户端任务` 或采用独立 `data: 图像文档客户端任务`）
   - `data: MODIFY 助手耗时工具任务与完成通知`、`api: MODIFY 耗时工具的等待参数与结果`（接入图像助手长耗时工具 `paint_image` / `export_image` 后台化与 `inspect_image` 前台等待）
   - 图像助手工具契约与通用文档 `GET /api/v1/creative/documents/{id}/run-changes` 扩展。
4. Phase 2 能力（画笔包资产、智能选区、生成式填充、文字、图层样式等）契约在对应 Phase 2 子项立项时另行加入。
-->

## architecture: ADD 图像文档模块

### 职责与边界
- **依赖通用文档底座**：图像文档以 `patterns: 文档类型端口`（`backend/internal/creativedocument/registry.go`）注册为 `type_key = "layered_image"`、画布节点类型 `core.layered_image`、内容类型 `layered_image`。服务端主进程（`backend/cmd/server`）与后台 worker（`backend/cmd/creative-worker`）均导入注册该包；读取、命令、修订历史、回收站与彻底删除一律走通用文档入口。
- **内容写入口隔离**：`layered_image` 在 `backend/internal/creativecontent/content.go` 列入 `restrictedKinds`，仅允许通用文档层经 `WriteDocumentAndRetain` 写入，拒绝经资产创建或画布 `replace_content` 直接提交未校验快照。
- **后端 `backend/internal/creativeimagedoc`（新包）**：
  - 图像文档快照的 schema 校验（PSD 对齐图层树、单元边界、27 种混合模式、图层/剪贴蒙版、5 种 Phase 1 调整图层参数）、单元版本与命令应用、整份与按单元恢复。
  - 像素分块清单校验：确认清单引用的每个分块均存在、属于当前账号（ADR-001）、已通过结构校验，且不越出文档尺寸与图层上限。
  - 导出编排：支持落成画布新 `core.image` 节点，或写回来源图片节点作为可撤销新版本；计算合成指纹用于过时判断；处理文档预览图写入（不推进单元修订号）。
  - 图像助手工具的领域入口、`run-changes` 净改动与逐项恢复计算、客户端任务生命周期编排（I5）。
- **后端明确不职责**：
  - 图层合成、画笔/渐变/调整渲染与缩略图绘制（全部在浏览器完成，服务端不渲染）；
  - 执行助手绘画代码（在前端隔离沙箱完成）；
  - 画布节点布局与版本写入规则（统一调用 `creativecanvas` 命令层完成，对齐 `canvas-collaboration-versioning` 的写入者归属与父组扩展规则）；
  - 分块字节的对象存储、配额计费与媒体 GC 回收（归 `creativemedia` 托管，持有关系经 `creativereference` 判定）。
- **依赖方向与防循环约束**：
  - `httpapi` → `creativeagent` / `creativeimagedoc`；`creativeagent` → `creativeimagedoc` → `creativedocument` / `creativecontent` / `creativemedia` / `creativestaging` / `creativecanvas`（命令层）/ `platform/store` / `platform/realtime`。
  - `creativeimagedoc` 严禁 import `gin`，`gin.Context` 不得下穿 service/repository（ADR-003）。
  - 画布读取导出图节点的过时状态时，`creativecanvas` 通过按文档 `type_key` 注册的多类型 `ExportFreshness` 端口（由 `cmd/server` 启动时分别注册 `scene` 与 `layered_image` 实现）询问来源文档，**`creativecanvas` 严禁 import `creativeimagedoc`**。
  - 客户端任务到达终态通知助手运行时，沿用单向回调端口与 `creative_agent_tool_tasks` 终态触发器，不形成 `creativeimagedoc` ↔ `creativeagent` 循环依赖。
  - `creativeimagedoc` 与既有 `creativeimageedit`（单图节点裁切/压缩，服务端 libvips）互不依赖；前端仅在图片节点「图片编辑」菜单下并列挂接入口。
- **前端 `frontend/src/creative-image/`（新目录）**：
  - 组成：全屏暗房编辑器外壳（React，遵循 `DESIGN.md` v6 `.cc-workspace` token 与 `WorkspacePage.tsx` 共享右侧 `AgentPanel` 三档宽度让位机制）、文档状态层（快照 + outbox + 本人撤销栈 + 同修订引用保稳）、与 UI 解耦的光栅引擎（分块内存/缓存、WebGPU 分块 mip 合成器、选区/蒙版/内置画笔/加深减淡/5 种调整图层）、Web Worker（无损分块编解码与导出编码）、按需加载渲染端与沙箱绘画宿主（I5）。
  - 光栅引擎不依赖 React 编辑器外壳，界面仅通过命令与只读视图状态驱动引擎，确保画布页无 UI 渲染端可独立复用。
  - 画布页默认不加载光栅引擎；仅在打开全屏图像编辑器或认领到图像客户端任务（I5）时动态加载。
- **确定性合成不变量**：视口显示、画布预览图、助手回看与最终导出走同一条浏览器端 GPU 合成管线；同一快照与参数下两次导出逐像素一致，随机量（如溶解混合模式）按文档像素坐标确定性哈希，不依赖时间或帧号。

### 关键数据流
- **从画布新建或从图片节点打开**：
  1. 画布 `add_node` 在同一事务内创建 `layered_image` 文档（修订 1）与 `core.layered_image` 节点；若从 `core.image` 节点发起，同时记录来源节点与源内容修订。
  2. 编辑器解码原图（方向校正、转 8 位 sRGB），在 Worker 内按固定网格切块并无损编码、计算内容哈希，上传缺失分块后经 `POST /api/v1/creative/documents/{id}/commands` 建立位置锁定的底层像素图层。
- **像素编辑与多标签同步**：
  1. 工具（自由变换重采样、填充/渐变、内置画笔、橡皮擦、加深/减淡、蒙版涂抹）仅更新脏分块。
  2. Worker 无损编码脏分块并计算哈希，先上传服务端缺失的分块，再由 outbox 提交带新分块清单的文档命令产生新修订。
  3. 数据库 `creative_documents` 触发器经 `api: 画布实时失效通知流`（空闲心跳静默）推送 `invalidate`，其他标签页按变化单元增量重读并按哈希拉取缺失分块；无变更重读保持状态引用稳定。
- **参数编辑（图层属性、混合模式、锁定、5 种调整图层参数、蒙版参数）**：outbox 直接提交轻量 JSON 命令，不上传像素分块；GPU 合成器实时刷新视口。
- **预览图**：保存后空闲时渲染缩小图（长边约 2048），经暂存上传写入文档，不推进单元修订号；画布 `core.layered_image` 节点展示该预览图。
- **导出与过时检测**：
  1. 编辑器按分块通过同一合成管线渲染 8K 整图、编码（PNG / JPEG / WebP），经大导出暂存通道上传（I0 评估复用 `creativemedia` 320 MiB 导出上限机制）。
  2. 导出接口经 `creativecanvas` 命令层在文档节点旁新建 `core.image` 节点，或向来源 `core.image` 节点追加可撤销新版本，并写入推广后的 `based_on`（含文档 ID、修订、导出参数、内容修订与合成指纹）。
  3. 读取画布时，`creativecanvas` 经多类型 `ExportFreshness` 端口比对当前文档合成指纹计算 `current` / `stale` / `unavailable`。
- **AI Native 助手协同（I5）**：
  1. 读取与参数化编辑受 `data: 账号外发同意` 与读取基线保护，直接走 `creativeimagedoc` 领域入口。
  2. 需要像素合成/执行绘画代码的操作（`paint_image`、`inspect_image`、`export_image`）经客户端任务与 `creative_agent_tool_tasks` 派发至渲染端（打开的编辑器优先，否则画布页按需加载光栅引擎）；绘画代码在隔离沙箱内产出结构化绘制指令，经宿主校验后由画笔引擎渲染并保留代码/参数供重画。
  3. 终态结果原子回写并驱动前台续跑或后台完成通知；摄影师通过 `GET /api/v1/creative/documents/{id}/run-changes` 查看本轮改动清单并执行逐项恢复或整轮撤回。
