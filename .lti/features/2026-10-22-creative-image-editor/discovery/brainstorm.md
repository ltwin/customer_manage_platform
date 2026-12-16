# 创意空间图像编辑器探索共识与冲突预检（2026-12-07 Phase 1 修订）

## 目标与 2026-12-07 战略收束

原 2026-10-22 探索目标为一次性交付 14 个子项的全功能类 Photoshop 编辑器（含人像精修与 CG 合成全部工具）。**2026-12-07 Owner 拍板采用方案 A（瘦身修订现有 `creative-image-editor` Epic，分 Phase 1 / Phase 2 推进）**：

- **保留架构前向兼容**：仍在 `creative-image-editor`（UID `ecd775a0-4409-41a0-b1ac-5b558a54c3bc`，`policy: serial`）上修订，保持与通用文档底座（`layered_image` ↔ `core.layered_image`）及 PSD 图层模型对齐，不推翻重来。
- **保留 8K 级高分辨率底座**：保留 `I0` 有界技术穿刺、按内容哈希寻址的不可变像素分块存储，以及 WebGPU 分块 mip 合成管线。
- **Phase 1（MVP，`I0`–`I5` 共 6 项）聚焦核心闭环**：
  1. 分层图像文档、全屏暗房编辑器、像素图层/组、不透明度与填充不透明度、27 种混合模式、显示/隐藏/排序/复制/合并、四种锁定、带「填充中性色」的新建图层对话框、图层蒙版 + 剪贴蒙版、保存/历史/多标签同步/本人撤销栈、导出回画布或写回原节点（含过时提示）；
  2. 简单选区（矩形、椭圆、自由套索 + 运算与羽化）；
  3. 5 种常规调整图层（曲线、色阶、色相/饱和度、亮度/对比度、色彩平衡，带蒙版与剪贴、GPU 实时预览）；
  4. 轻量级仿 PS 核心工具（移动、自由变换缩放/旋转、裁切与画布尺寸、抓手/缩放、内置柔/硬圆画笔引擎+压感+平滑、橡皮擦、吸管、油漆桶与线性/径向渐变、加深/减淡工具构成中性灰修图闭环）；
  5. **AI Native 首版完整接入**：读取图层结构与预览图、参数化编辑、沙箱代码作画（输出结构化绘制指令并支持调参数重画）、客户端任务与画布页按需渲染端、对接后台耗时工具通知与账号外发同意、协同改动清单与按 `run_id` 撤回。
- **明确下移至 Phase 2 / 后续**：`.abr` 导入与画笔包资产库、魔棒/快速选择/多边形套索/快速蒙版、钢笔路径、文字图层与中文字体库、斜切/透视/扭曲/网格/ARAP 操控变形、高斯模糊/高反差保留/USM/液化滤镜、污点修复/修复画笔/仿制图章、AI 智能选区、生成式填充、图层样式与混合颜色带、色调分离/可选颜色、PSD 读写。

## 已定取舍（含 2026-10-22 基线与 2026-12-07 新决策）

1. **路线承继与分期瘦身（2026-12-07 Owner 拍板方案 A）**：14 项收束为 Phase 1 的 6 项串行交付（`I0`–`I5`），优先验证 8K 性能 + 轻量级核心修图 + AI Native 助手闭环；重型模块下移 Phase 2，数据模型保持与 PSD 对齐的前向兼容。
2. **8K 高分辨率架构不降格（2026-12-07 Owner 拍板）**：坚持分块存储 + WebGPU mip 合成，继续以 `I0` 穿刺消除 8K 性能与存储不确定性。
3. **产物形态（2026-10-22）**：画布分层图像文档节点 + 全屏编辑器 + 导出为新图片节点或写回来源图片节点（记录 `based_on` 过时提示）。
4. **8 位 sRGB + PSD 读写放后续（2026-10-22）**：图层模型按 PSD 概念和取值对齐（含 `fill_opacity` 等字段），避免未来加 PSD 时大改数据模型。
5. **技术选型（2026-10-22）**：自研外壳 + 自研分块 WebGPU 合成核心 + 构件库；不嵌入 Photopea（闭源）、photobaer（AGPL）、PhotoCraft egui 界面；`I0` 实测 PhotoCraft 引擎编译 WASM 作为对照组。
6. **AI Native 首版完整接入（2026-10-22 & 2026-12-07）**：助手同时具备读取、参数化编辑与沙箱代码作画（输出结构化绘制指令而非像素，支持调参数重画），并在 I5 完整对齐平台最新耗时工具后台化与账号级外发同意契约。
7. **中性灰修图闭环留在 Phase 1（2026-10-22 & 2026-12-07）**：新建中性色图层对话框（`I1`）+ 加深/减淡工具（`I3`）组成轻量精修核心闭环。
8. **浏览器保留键位策略（2026-10-22）**：按 Photoshop 2026 定义默认键位，可截获环境（PWA / 全屏 Keyboard Lock）直通原键位，普通标签页提供 PS 原生替代操作及加 Alt 替代键位，由 `I0` 跨浏览器实测定案。

## 事实依据（2026-12-07 `origin/develop` 实测核对）

1. **媒体与大导出上限已大幅升级**（`backend/internal/creativemedia/config.go:27-46`、`service.go:185-198`）：
   - `ImageMaxBytes = 50 << 20`（**50 MiB**，较 2026-10-22 的 25 MB 翻倍）；
   - `SceneExportMaxBytes = 320 << 20`（**320 MiB**，通过 `creativestaging.SceneExportTarget` 为大导出图像放宽体积上限）；
   - `MaxImageEdge = 20000`（原 12000），`MaxImagePixels = 10240 * 10240`（约 **104.86 MP**，原 67MP），`QuotaLimitBytes = 20 GiB`。
   - 结论：8K 级文档与大体积 PNG 导出已具备底层上限支撑，无需推翻媒体层，仅需在 `I1` 推广大导出暂存目标并由 `I0` 实测验证体积。
2. **通用文档底座与安全写入口已成熟**（`backend/internal/creativedocument/registry.go`、`backend/internal/creativecontent/content.go:133`）：
   - `creativedocument.Register` 注册文档类型端口，要求 `cmd/server` 与 `cmd/creative-worker` 同时导入；
   - `creativecontent.restrictedKinds` 保护文档专用内容类型，仅允许经 `WriteDocumentAndRetain` 写入（教训 `2026-10-17-shared-content-kind-write-entries`）。
3. **导出过时端口与图片写回已有可复用模板**（`backend/internal/creativecanvas/scene_exports.go:257-320`、`image_edit.go:62-106`）：
   - 当前 `ExportFreshness` 为 `scene` 单例，`I1` 需推广为按 `type_key` 分发的多类型注册表；
   - `image_edit.go` 提供了在画布行锁内向 `core.image` 节点追加可撤销 `edit` 版本并做 `fitMediaSize` 的事务范式。
4. **画布实时失效流已实现空闲心跳静默**（`backend/internal/creativecanvas/events.go:36`、`api: 画布实时失效通知流`）：
   - `canvas-collaboration-versioning` C1 已合入 `develop`，15 秒心跳仅输出 `: heartbeat`；
   - 教训 `2026-12-04-scene-session-rebase-heartbeat-identity` 要求前端收到无变化 `invalidate` 重读时保持对象引用稳定，避免触发 GPU 缓存清空。
5. **助手长耗时工具后台化与账号级外发同意已交付**（迁移 `0083`、`0085`、`0089`）：
   - `creative_agent_tool_tasks` 统一承载前台停靠、后台运行（`run_in_background`）、卡片转后台/取消与完成通知自动唤醒；`0089` 明确了源任务表仅在终态触发 `mark_creative_agent_tool_task`；
   - `creative_egress_consent_states` 实现账号级外发同意，运行准入不再接受旧会话级 `egress_consent_id`。
6. **视觉与全屏工作台布局规范已沉淀**（`DESIGN.md`、`frontend/src/creative-canvas/editor/workspace.css:252-315`、`frontend/src/creative-scene/layout.ts`、`scene-editor-ux-redesign` 已验收）：
   - 创意空间唯一视觉主题为 v6 近黑中性暗房（`#0b0b0c`、`--primary: #f4f4f5`、`--run: #e2a453`、零玻璃模糊、零原生 `<select>`）；
   - `WorkspacePage.tsx:260,2138-2160` 已实现全屏编辑器与右侧共享 `AgentPanel` 的 `parked` 协作，三档宽度让位与 `MIN_VIEWPORT_WIDTH = 520px` 下限可直接复用。
7. **前端着色器静态检查与后端手写路由约束**（`frontend/scripts/creative-scene-shading.test.ts:21-22,49`、`backend/internal/platform/httpapi/creative_documents.go:17-36`、`creative_agent.go:14`）：
   - `creative-scene-shading.test.ts` 当前在全 `frontend/src/` 禁用 `wgslFn`/`wgslTagFn`（仅豁免 `creative-scene/render/trace/wgsl.ts`），`I0` 选型须正面评估该守卫；
   - `httpapi` 中的文档与助手接口路由均需手写注册（教训 `2026-11-12`），`GET /creative/documents/:id/run-changes` 已挂在通用文档前缀下，当前直连 `GetCreativeSceneRunChanges`，`I5` 需扩展为按文档类型分发。

## 规划期冲突预检报告（2026-12-07，遵循 LTI 冲突分级处置模板 v2.0，经红队 EURI-4 交叉复核）

- **检查范围与局限**：`scope: current-workspace`（基于 `origin/develop @ cded25db` 全量扫描 `.lti/contracts/`、`.lti/specs/`、全部 40 个 `.lti/features/` 活跃/拟议/草稿容器，及 Multica 项目 `eurika主线版本` 当前活跃 Issue）。另据 `EURI-4` 实测：`lti v0.6.0` 原生 `projectConflicts` 对尚未激活的 `proposed` Epic 返回 `own targets incomplete`（工具未解析 Epic 自身未绑定目标），因此已通过 `parseContractDelta` + 全量人工章节核对补齐完整证据链。
- **未检视范围（`unknown`）**：Owner 本机或其他代理尚未推送至 `origin/develop` 的本地工作分支 / worktree 改动，以及本项目外的其他 Multica 工作区规划——**均如实标为 `unknown`，不作「全局无冲突」虚假承诺**。

### 分级命中清单

1. **🔴 精确契约/Spec 冲突（已批准基线，针对本次 v1 激活）：无**
   - 本 Epic 基线 v1 的 `contracts.md` 仅声明 `architecture: ADD 图像文档模块`（精确键 `architecture#图像文档模块`），经自动化解析与全仓人工复核，与 `.lti/contracts/` 已交付章节及所有 `active` / `approved` Epic/Change（含已批准的 `runninghub-minimax-h3-video`）均**无同名章节冲突**；`I0` 为纯 `discovery/` 有界穿刺、不改业务代码，可直接进入 Owner 批准与 `lti epic activate` 流程。
2. **🟠 拟改共享契约交叉提醒（非本 v1 阻塞，将在 `I1` / `I5` 开工前触发精确跨 Epic 协同）**：
   - **`scene-editor-3d`（`active`）— `data#导出图来源`、`patterns#客户端代码沙箱`、`api#读取运行的场景改动`、`data#场景客户端任务`**：
     - `data#导出图来源`（`I1` 扩展）、`patterns#客户端代码沙箱`（`I5` 具名 `MODIFY` 增加独立 `paint` 协议，不改变原几何 GLB 校验）与 `api#读取运行的场景改动`（`I5` 扩展通用 `run-changes` 按 `type_key` 分发）均为已交付章节，`I1`/`I5` 开工前同步维护方并保留场景兼容即可；
     - `data#场景客户端任务` 同时被 **`creative-mcp-server`（`active`）** 声明 `MODIFY`（待 C3 交付）：**Architect 推荐方案为「Isolate（划界并行）」**——`I5` 采用独立表 `creative_image_jobs` + 与场景共用前端单调度循环及 `creative_agent_tool_tasks` 终态触发器，彻底避免与 `creative-mcp-server` C3 争抢所有权。
   - **`scene-editor-3d`（`active`）& `scene-render-quality`（`active`）— `patterns#场景着色写法`**：
     - `frontend/scripts/creative-scene-shading.test.ts` 扫描全 `frontend/src/` 禁用 `wgslFn`/`wgslTagFn`（仅豁免 `creative-scene/render/trace/wgsl.ts`）；`I0` 确定 TSL 或原生 WebGPU `createShaderModule` 后在 `I1` 前显式划界隔离。
   - **`canvas-collaboration-versioning`（`active`，C1 已合入 `develop`，C2–C4 进行中）— `creativecanvas` 写路径与归属列**：
     - C2–C4 正在升级 `creative_changes`（`actor_kind`、`source_run_id`、`change_reason`）及 `image_edit.go` / `scene_exports.go` 后的 `expandGroups`。`I0` 穿刺不受影响；`I1` 开工前须以最新 `develop` 为基线对接新写入者签名与分组扩展（推荐 **Sequence / Isolate**）。
3. **🟡 路径/领域模糊重叠（仅参考提示）**：
   - **`cg-composite`（`proposed`）**：Phase 1 瘦身后智能选区/生成式填充/PSD 已移至 Phase 2，**v1 无同名契约冲突**；但其 K2/K3 后续仍触及导出来源、客户端任务与 GC 路径，届时按串行合入顺序协调，Phase 2 复用其 CG-11 / CG-41 成果。
   - **`creative-document-history-cleanup`（`draft`，暂缓）**：同属 `creativedocument` 历史保留与 GC 领域，Phase 1 不做历史清理，保留后续对齐接口。
   - **`egress-library-read-asset-withhold`（`draft`）**：同属 `creativeagent` 外发同意域，`I5` 复用账号级外发同意派发前复核门禁即可。
   - **`canvas-undo-own-changes`（`draft`）**：已被 `canvas-collaboration-versioning` 收编替代。

## 选型调研结论（承接 `research/editor-and-ai-options.md`）

- 不整体嵌入 Photopea（闭源）、photobaer（AGPL）或 PhotoCraft 界面（alpha + egui + 自带文档模型）。
- 采用「自研 v6 暗房外壳 + 自研 8K 分块 WebGPU 合成核心 + 构件库」，`I0` 同步实测 PhotoCraft 引擎 WASM 作为对照组。
- Phase 1 不引入任何 AI 分割模型或 `.abr` 解析库，零新增重型第三方许可风险；PhotoCraft（Apache-2.0）仅作为 27 混合模式等算法的 clean-room 参考。

## Phase 1 成功标准与拆分总览

- **6 项串行交付**：`I0 image-editor-spike` → `I1 image-document-shell` → `I2 image-selection-masks` → `I3 image-brushes-dodge-burn` → `I4 image-adjustments` → `I5 image-agent-integration`。
- **关键验证**：8K 级（60MP–67MP、10+ 层）流畅编辑与导出、27 混合模式 / 5 调整图层 / 加深减淡与 Photoshop 参考图一致、中性灰修图闭环成立、AI Native 读取/参数化编辑/沙箱代码作画/后台通知与协同撤回完整贯通、Owner 端到端样张验收通过。
