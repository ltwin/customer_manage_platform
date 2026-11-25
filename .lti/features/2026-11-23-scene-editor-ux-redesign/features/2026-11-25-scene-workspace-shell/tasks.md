# Tasks

## 1. 响应式布局求解器、状态扩展与暗房基础原语

- [x] 1.1 新增 `frontend/src/creative-scene/layout.ts`（实现三档响应式、最后打开优先让位与关闭/拉宽自动恢复的纯函数求解器 `resolveWorkspaceLayout`，明确保底 `1440px` 默认工作区 `≥ 688px` 且 `1440 / 1280 / 1200 / 1024` 全组合 `≥ 520px` 且请求打开面板可见，以及 `localStorage['creative-scene-layout:v1']` 尺寸读写与钳位），并更新 `frontend/src/creative-scene/state/sceneStore.ts`、`viewState.ts` 与 `timeline/keys.ts`（扩展 7 页签 `PropertiesTab`、`BottomTab`、`bottomOpen`、`tabAfterSelection`、对象页签可用性判定、统一 `keyTabScope`[`output -> 'none'`]/`resolveKeyTargets`/`resolveDeleteKeyTargets`、新增基于存储快照推导大纲标记的 `objectKeyStatusAt`、旧 `SavedView` 向后兼容迁移）。完成判据：`creative-scene-interaction.test.ts` 与 `creative-scene-timeline*.test.ts` 全绿，新增 `creative-scene-workspace-shell.test.ts` 布局求解器、统一打/删帧解析与大纲关键帧状态用例全绿。
- [x] 1.2 新增暗房基础原语：`frontend/src/creative-scene/components/{DarkroomSelect.tsx,KeyDiamond.tsx,AccordionSection.tsx,SplitHandle.tsx,OverflowMenu.tsx,dragImage.ts}`，并在 `frontend/src/creative-scene/panels/Properties.tsx` 中升级 `NumberField` 支持水平拖拽微调（`ScrubNumber`：**手势期间仅本地预览绝不调用 `onCommit`、松手仅提交 1 次以严格保证单步撤销、`Esc`/右键/`pointercancel` 取消恢复起点提交 0 次**，按 `Shift` 0.1× 精细拖动、移除原生 spin-button，并 100% 保留键盘键入 300ms 防抖 / `dirty` 校验 / 卸载冲刷 / `Esc` 复原）。完成判据：`DarkroomSelect` 支持 Portal 挂入 `.cc-workspace`、`z-index: 110`、可选搜索、捕获阶段外部关闭、展开期完整接管键盘事件（含 `hasOpenDarkroomSelect()` 防线，拦截 `Delete`/`G`/`R`/`S`/`⌘Z` 且关闭后恢复编辑器快捷键），`tsc --noEmit` 无错误。

## 2. 7 页签竖排属性栏重构与零原生 `<select>` 替换

- [x] 2.1 新增 `frontend/src/creative-scene/panels/OutputPanel.tsx` 并升级 `RenderPanel.tsx`、`ExportDialog.tsx`、`EnvironmentPanel.tsx` 与 `PhysicalSkyFields.tsx`：拆分「渲染设置」与「输出与导出」两页签（`OutputPanel` 与 `ExportDialog` 共用 `exportableTargetIDs`/`intersectExportSelection` 可导出分镜口径：未绑定摄像机的分镜禁勾但保留换绑入口、删摄像机后有效镜数即时收敛且 0 有效目标禁用导出、通过 `ExportDialog` 可选 `initialSelectedIDs` 取交集预选直达三阶段导出）；渲染器/天空类型/时区（可搜索）/大气预设换用 `DarkroomSelect`；全部 3 条 `render.*` 与 8 条 `environment.*` 可动画字段接入 `KeyDiamond` 与右键菜单；完整保留 GeoNames 城市搜索与天文/月相历法。完成判据：上述文件原生 `<select>` 为 0，编译通过。
- [x] 2.2 重构对象类 4 个页签（`Properties.tsx`、`LightFields.tsx`、`VolumeFields.tsx`、`ModelParams.tsx`、`PosePanel.tsx`、`MaterialSlots.tsx`、`TextureFields.tsx`）并同步替换 `import/ImportModelDialog.tsx`、`import/RigMapping.tsx` 与 `timeline/TimelinePanel.tsx` 中的原生 `<select>`：将「物件属性」「物件数据」「骨骼姿态」「材质面板」清晰分离；为 `transform.*`/`visible`/`camera.*`/`light.*`/`pose.*` 接入 `KeyDiamond`；`MaterialSlots` 以 7 个 `AccordionSection` 承载全部 21 项 Principled BSDF 参数（含非默认修改琥珀指示点）与 6 通道 PBR 贴图/三源 `ImagePicker`，完整保留多选同槽位批量改、复制/粘贴、转为原理化、存为资产、面编辑指定/失效提示、8 阴影上限警告、面光源等效 `cd`、体积对数密度、代码模型分叉与内置素体互换/替换模型入口。完成判据：`rg -n "<select" frontend/src/creative-scene/` 返回 **0 命中**，且 21 项 Principled BSDF 参数分组校验单测全绿。

## 3. 全幅工作区外壳、画布助手保活桥接、大纲搜索与底部宽幅工作区

- [x] 3.1 改造画布宿主最小桥接（`frontend/src/creative-canvas/editor/{AgentPanel.tsx,WorkspacePage.tsx,CanvasView.tsx,agent.css}`）：为 `AgentPanel` 增加向后兼容的可选受控 `open`/`onOpenChange`、**`parked`（临时让位仅 `hidden` 视觉隐藏并移交焦点，保持 `AgentConversation` 挂载不丢正文/分批场景引用/会话）**与运行态同步；`WorkspacePage` 管理 `agentOpen` 与 `agentParked` 并透传给 `SceneEditor`（含 `hostHolding`）；`CanvasView` 的 `coveredInsets` 忽略 `agent.hidden`；在 `.cc-workspace:has(.cc-scene-editor)` 作用域内使 `.cc-agent-panel` 齐边停靠右缘（`392/368/360px`）、隐藏冗余悬浮入口并确保 `[hidden]` 生效，绝不影响普通画布态关闭卸载语义与既有非受控测试。完成判据：`agent-scene-mention` 与 `creative-agent` 链路零破坏，`tsc --noEmit` 通过。
- [x] 3.2 重构 `frontend/src/creative-scene/SceneEditor.tsx`、`Viewport.tsx`、`Outliner.tsx`、`AssetPanel.tsx`、`StatusBar.tsx`、`MenuBar.tsx`、`Toolbar.tsx`、`CodePanel.tsx`、`HistoryPanel.tsx`、新增 `PoseShelfSlot.tsx` 并全面升级 `frontend/src/creative-scene/scene.css`：
  - 分离 `40px` 应用顶栏（含个人 `UndoStack` 撤销/重做、`hostHolding` 驻留态、面板开关与 `✦ 助手`）与 `36px` 视口 Header（含模式 `DarkroomSelect`、场景菜单、相机视图、叠加层、4 档显示模式与中窄屏 `OverflowMenu`）；
  - 装配可调宽/折叠左侧栏（大纲实时搜索保祖先路径 + 双击就地重命名 + 行右键菜单 + 从存储/历史预览快照派生的直接关键帧/插值标记 + 水平分割线 + `36px` 竖排 7 图标属性栏）；
  - 装配可调高/折叠底部工作区（`时间线` | 宽幅 `资产浏览器`[保持挂载不丢筛选/选区，搜索框显式处理 `Shift+F1` 往返切回时间线并恢复焦点，`onDragStart` 全部注入 1×1 透明图 `setDragImage` 消除卡片遮挡] | `姿态架`[`PoseShelfSlot`]），并将 `Viewport.tsx` 活跃拖放 `<GhostModel>` 与常驻 `showOverlays` 解耦；
  - 装配互斥内部临时抽屉（`CodePanel` 支持临时隐藏保代码草稿 / `HistoryPanel`）并接入 `resolveWorkspaceLayout`（`lastOpened` 优先、窄屏/中宽不足时 `parked` 让位并在关闭/拉宽后恢复）；
  - 升级 `StatusBar` 右侧为可点击三档导航切换器（与 `视图 > 导航设备` 同步并动态切换空闲手势提示），全界面统一创意空间 v6 暗房视觉（零毛玻璃模糊）；统一 `I`/`Alt+I`/滑条快捷键作用域（`output` 零写入/删除、姿态模式骨骼优先）、`hasOpenDarkroomSelect()` 键盘防线与场景级通道右键 key 菜单。
  完成判据：`cd frontend && npm run lint && npm run build` 0 错误通过。

## 4. 自动化回归、受影响既有 E2E 适配、多宽度浏览器实测与旧交互零退化验收

- [x] 4.1 补齐 `frontend/scripts/creative-scene-workspace-shell.test.ts` 与 `creative-scene-interaction.test.ts` 自动化单测（布局求解器 `1440/1280/1200/1024` + 助手 + `CodePanel`/`HistoryPanel` + `lastOpened` 让位恢复与面板可见性断言、统一 7 页签插/删帧与 `output` 零写入 + 姿态模式优先、大纲 `objectKeyStatusAt` 直接关键帧/中间插值帧/历史预览、共享可导出分镜交集与删摄像机收敛、21 项 Principled BSDF 参数分组全覆盖、大纲搜索保祖先路径、旧 `viewState` 升级迁移、以及源码零 `<select>` 自动守卫）；同步升级 `frontend/scripts/creative-scene.e2e.mjs` 中受 7 页签与 `DarkroomSelect` 影响的 25 处 `selectOption`/页签选择器（改用「打开组合框 → 选择选项」，保留全部原有业务断言）。串行运行全量前端单测与 `npm run lint && npm run build`。完成判据：全部单测、lint 与构建一次性绿灯。
- [x] 4.2 在真实浏览器（Chromium）中串行验证既有 E2E 回归与本子项视觉/交互闭环：
  - 定向运行受影响的 `creative-scene.e2e.mjs` 回归（渲染器与输出分辨率/撤销、分镜换绑摄像机、灯光/物理天空/曝光、材质/贴图预设）与 `agent-scene-mention.e2e.mjs`、`creative-agent.e2e.mjs`；
  - 实测 `1440×900`、`1280×800`、`1200×800`、`1024×768` 默认组合（`1440px >= 688px`）与所有抽屉/助手组合（均 `>= 520px` 且最后打开面板可见、关闭自动恢复）、零原生 `<select>`、无横向溢出；
  - 逐项实测 8 个评审重点场景：① `1024px` 窄屏两次往返后校验助手发出正文、两组物件 ID 及顺序；② `NumberField` 慢拖松手单次提交与 1 次 `⌘Z` 精确回起点、`Esc`/右键取消发 0 命令；③ 选中物件打开非搜索 `DarkroomSelect` 按 `Delete`/`G`/`⌘Z` 不改场景，关闭后恢复快捷键；④ `输出与导出` 页按 `I`/`Alt+I` 零通道改动、`世界环境`/`渲染设置`/4 对象页签及姿态模式骨骼优先级正确；⑤ 同一物件在直接关键帧、中间插值帧与历史预览快照下大纲标记正确；⑥ 关叠加层后拖入模型到方块顶面 `<GhostModel>` 可见且落点一致；⑦ 连按两次 `Shift+F1` 无额外点击完成资产栏往返与焦点恢复；⑧ `输出与导出` 勾选分镜后删摄像机即时收敛与单镜直达导出；
  - 走查 [旧版交互保留清单](../../discovery/legacy-interactions.md) 场景 1、2 前半、3 前半、4，准备验收报告交 Owner 实操确认。完成判据：全部浏览器实测指标、E2E 回归与走查证据就绪，无阻断缺陷。
