# I1 `image-document-shell` 规划预检与冲突雷达记录

> 核对基线：`origin/develop @ 0d574208ed66c2173fe9c6ab7437ab99258734f5`（2026-12-08，父 Epic `creative-image-editor` v2 权威基线）

## 1. 真实 `lti status --change image-document-shell --json` 冲突雷达结论

经建档绑定父 Epic v2 全部 8 项契约并声明 `design.md` 挂载点后，执行真实 `lti status --change image-document-shell --json` 读取 `data.coordination`：

- **🔴 精确契约 / Living Spec 冲突**：**`0` 项**（`contracts: []`、`specs: []`），不触发 `radar:conflict`。
- **🟡 路径 / 文件级模糊重叠（2 项，仅作实施期合并协调提示）**：
  1. `mcp-write-generate`（隶属 `creative-mcp-server`，`state: draft`）：重叠文件 `frontend/src/creative-canvas/editor/CanvasView.tsx`；无契约/Spec 冲突。
  2. `runninghub-minimax-h3-video`（独立 Change，`state: approved`）：重叠标识/文件 `core.image`、`frontend/src/creative-canvas/editor/CanvasView.tsx`、`frontend/src/creative-canvas/editor/WorkspacePage.tsx`；无契约/Spec 冲突。
- **⚪ 未检视 / 未知范围（`unknown`，如实披露，绝不虚称全工作区无冲突）**：
  - 当前工作区另有 12 个草稿/变更因未声明挂载点或父 Epic 设计变动在 `data.coordination.unknown` 列出（`scene-hdri`、`canvas-undo-own-changes`、`scene-precompile-flaky`、`scene-export-geometry-budget`、`scene-trace-export-repeat`、`scene-trace-ready-stall`、`scene-trace-viewport-memory`、`scene-probe-light-off-settle`、`scene-gi-stalls`、`scene-gi-cold-hook-error`、`creative-document-history-cleanup`、`egress-library-read-asset-withhold`）；
  - 其余未检出至当前工作区的远端/并行工作树处于 `unknown` 状态，须在 Gate #2 集成候选上重新核验 `verificationFresh === true` 与合并门禁。

## 2. 跨 Epic 现状核查（2026-12-08 `origin/develop`）

1. **`canvas-collaboration-versioning` C2 核查**：实查仓库 `.lti/features/2026-12-04-canvas-collaboration-versioning/`，目前仅 C1（`2026-12-05-canvas-sync-stabilize`）已归档合入 `develop`，C2 尚未建档或合入；`creativecanvas` 当前无 `actor_kind`/`source_run_id`/`change_reason`/`meta_revision` 字段。`I1` 写回来源节点直接采用当前 `creativecanvas` 事务签名并显式调用 `expandGroups()`，同时在未决事项 `#2` 登记若 C2 先于 `I1` 合入则同步适配署名参数。
2. **`creative-scene-shading.test.ts` AST 守卫核查**：经逐行检查，既有场景守卫未封禁原生 WebGPU `createShaderModule` 或 `.wgsl?raw`，`I1` 无需放松原守卫，而是新增 `frontend/scripts/creative-image-shading.test.ts` 锁定 2D 原生 WGSL 独立路径边界。
3. **工具箱与依赖核查**：`frontend/package.json` 尚未安装 `fflate`、`@jsquash/jpeg`、`@jsquash/webp`、`@webgpu/types`，已纳入 `I1` 任务 `6.1` 精确版本锁定与 `NOTICE` 登记。
