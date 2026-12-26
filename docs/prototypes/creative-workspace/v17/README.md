# V17 · 活计划表、预演室与现场单

[V17 入口](http://127.0.0.1:8797/v17.html)　/　[V16 对照](http://127.0.0.1:8796/v16.html)

V17 是拍摄策划原型的流程与视觉重构版，V16 原样保留作对照。它把原来七个并列界面收敛成一个核心对象（活计划表）和三种模式：

- **策划台**（默认）：计划表 + 摘要条 + 现场条件 + 组照节奏。每镜一行，就地改优先级（必拍/加分/备选）、口令、机位与焦段、用光、预估时长、地点与退距、状态（未拍/已拍/需补拍）和依赖。
- **预演室**：从某一镜进入。结构 / 试灯 / 成图 / 参考之间可切换或滑动对比；「用这张」采用当前机位；「试两个机位」的候选只留在预演室，不进计划表；可跳到 3D 调整。
- **现场单**：一次一镜，大字口令、计时、下一镜提示、灯位俯视图、已拍/补拍、打印/PDF；「给出镜者看」是只读的出镜者视图，可回标「做不到」。

三种顺序（叙事 / 交付 / 现场）各自独立保存；现场顺序支持拖动，并在相邻两镜之间提示换灯、换景、换装。

## 视觉基础

- 编辑与预演：`.sp-workspace`，沿 v6 正式创意工作台的近黑中性（值与 `frontend/src/index.css` 暗色主题、`frontend/src/creative-canvas/editor/workspace.css` 一一对应）。白色只给主操作，琥珀只表示运行中或需要留意。
- 现场单、打印与出镜者视图：`.sp-paper`，沿「暗房」浅色阅读面（暖中性底、白表面、暖黑文字、琥珀只给主操作）。
- 不引入第三种强调色，不再使用 V16 的绿色强调色（`#146657` / `--v8-accent`）。

样式都在 `frontend/src/shootplan/ui/tokens.css`（语义变量）、`ui.css`（组件）与 `plan.css`（布局）里。数据层复用 `frontend/src/shootdemo/` 的 `data.ts`、`usePlan.ts`、`editions.ts`、`board.ts`、`checklist.ts`、`facts.ts`、`Sequence.tsx`、`Elements.tsx`、`LightPlan.tsx`、`ShotModes.tsx` 等。

## 计划字段的兼容

V17 新增的可选字段都在文档 body 的 JSON 里（`priority`、`duration`、`status`、`place`、`outfit`、`performer`，以及 `orders`），不改 OpenAPI：

- 旧策划没有 `priority` 时：已采用或已成图的镜头默认「必拍」，其余默认「加分」。
- 旧策划没有 `status` 时沿用 V16 的 `done` / `extra` 推导；V17 改状态会同步这两个字段，V16 仍能读取。
- `order` 仍是现场顺序（V16 现场单沿用）；`orders.story` / `orders.delivery` 独立保存，`orders.field` 与 `order` 同步。

## 路由

沿用 V16 的 hash 路由，V17 默认落到策划台：

- `#/creative/canvases/:id` — 策划台
- `#/creative/canvases/:id?mode=previs&shot=:shotId` — 预演室
- `#/creative/canvases/:id?mode=field&shot=:shotId` — 现场单
- `#/creative/canvases/:id?mode=field&view=performer` — 出镜者视图
- `#/creative/canvases/:id?order=story|delivery|field` — 策划台顺序
- `#/creative/canvases/:id/canvas` — 自由画布与创作助手（V16 的 Studio，保留「全程委托」入口）
- `#/creative/canvases/:id/rehearse` — 3D 预演

## 本地运行

在此 worktree 根目录执行。沿用项目已有的 macOS、Docker、Go、Node 24、Chrome、本机模型包 `var/v9/builtin` 和主检出的供应商配置。不要把密钥写入演示文档或提交到仓库。

```sh
bash docs/prototypes/creative-workspace/v17/start.sh
```

V17 使用 8797 页面、18797 API、`eurika-shoot-v17-postgres` 和 `var/v17/`。V16 的 8796 保持独立。

## 验证

```sh
cd frontend && node scripts/shoot17.e2e.mjs
node docs/prototypes/creative-workspace/v17/verify.mjs
```

- `frontend/scripts/shoot17.e2e.mjs`：Playwright，覆盖三模式切换、顺序拖动、现场标记已拍/补拍、出镜者视图窄屏、打印样式与视觉断言（无绿色强调色、token 颜色、字体、图片比例）。
- `docs/prototypes/creative-workspace/v17/verify.mjs`：临时数据库/API（18817 端口）走新建画布 → 加参考图 → 起草计划 → 手改 → 现场单 → 打印。
