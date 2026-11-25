# Tasks: 子项 3 · 摄影表（Dope Sheet）与零丢稿实时播放（scene-dope-sheet-playback）

## 1. 状态底座、带归属锚点的多帧草稿池、精确路径写入与快捷键优先级

- [ ] 1.1 扩展 `frontend/src/creative-scene/state/sceneStore.ts` 与 `viewState.ts`：新增播放态（`playing`、`loop`、`followShotCamera`、`linkShotKeys`）、`dopeMode`（`summary`/`dopesheet`，兼容持久化）、`mutedChannels` 与带分镜归属锚点的多帧草稿池（`DraftBucket` 含 `markerID`/`detachedShot`/`reviewItems`、`activeDraftMeta`、`stashedDrafts`）；实现 `navigateFrame`、`startPlaybackState`、`stopPlaybackState`、`collectPendingDrafts`、`discardDrafts`、`restoreDraftEntries` 与统一对账纯函数 `reconcileDrafts(prevScene, nextScene, state)`（覆盖分镜挪移同步跟随、分镜删除标待确认、本地与远端灯光换型自动换算/跨物理量纲标待确认、全桶 `pruneEdits` 与远端 `forgetUnits`）；`contextOf` 纳入 `sheet`/`confirmClose` 防止弹窗内误触发播放。
- [ ] 1.2 扩展 `frontend/src/creative-scene/timeline/keys.ts` 与 `frontend/src/creative-scene/input/keymap.ts`：`keys.ts` 新增按对象精确路径映射写入的 `insertKeyTargets`（或 `pathsByID` 选项），保证导出与「记录全部」严格只写确认清单中的 `(id, path)`、绝不混入同对象无关 `baseline` 且仅消费已写入路径；`keymap.ts` 新增 `toggle-playback`（`Space`，仅 `['idle', 'faceedit', 'pose']`，严格低于 `modal` 确认优先级，且放行普通操作按钮的原生 `Space` 激活）、`prev-frame`/`next-frame`；更新 `escapeTarget` 纳入 `playing` 停播；清理 `delete-keyframe` 残留旧 P8 文案并补充摄影表/时间线手势说明供 `ShortcutSheet` 渲染。

## 2. 摄影表（Dope Sheet）纯逻辑引擎与非追帧播放时钟

- [ ] 2.1 新增 `frontend/src/creative-scene/timeline/dopeSheet.ts`：实现通道树构建与筛选（`buildDopeTree`，含场景级环境/曝光与物件/骨骼子组、`selectedOnly`、中文/路径搜索）、静音预览求值包装（`evaluatePreviewAt`，不改写 `evaluateAt` 纯契约）、共享帧域常量 `MAX_TIMELINE_FRAME = 100000` 与 `effectiveRange` 钳位推导、自适应标尺刻度与指针锚定缩放计算（`adaptiveTicks` / `zoomAroundFrame`）、框选命中测试、关键帧批量命令生成（`moveKeys` 含全体防挤压钳位与链式相邻位移、`duplicatePreview` 碰撞覆写检测与 `duplicateKeys`、`deleteSelectedKeys`、`setKeyInterp` 含离散属性跳过保护，全部遵守每批每单元一次与自由过渡作用域）、以及非追帧播放时钟与分镜切相机决策函数（`stepPlaybackClock` / `advancePlaybackFrame` / `playbackCameraAt`）。

## 3. 摄影表 UI、传输栏响应式收纳与触控板手势

- [ ] 3.1 重构 `frontend/src/creative-scene/timeline/TimelinePanel.tsx` 与 `frontend/src/creative-scene/scene.css`：实现 `34px` 传输控制条（核心区永不溢出、播放按钮标记 `data-playback-toggle` 单独防 `Space` 双触发、次要控件在中窄屏自动收拢进 `OverflowMenu`、`自动关键帧` 保持暗房样式化 checkbox、`Start`/`End` 共用 `[0, 100000]` 帧域并持久化至 `timeline.range`）、可折叠 `228px` 通道树（静音眼/清通道/与右侧轨道纵向同步滚动）、自适应标尺与独立 `26px` 分镜标记行（点击跳镜、拖动受 `linkShotKeys` 控制、右键暗房上下文菜单与内联重命名绝不用 `window.prompt`）、以及关键帧菱形轨道区（5 档插值字形、阶跃虚线/连续实线连接条、温和虚线分镜插值提示点、单击/Shift/框选/拖动/`G`/`Shift+D` 含碰撞覆写警示环预览/`X`/`Delete`/`T`、触控板双指滚动与双指捏合/Safari `gesturechange` 锚点缩放不穿透 3D 视口）。
- [ ] 3.2 落地焦点作用域隔离与唯一 `Esc` 退栈顺序：Dope Sheet 容器获焦（且焦点不在输入框或普通操作按钮上）时截获 `G`/`Shift+D`/`X`/`Delete`/`T`/`A`/`Alt+A`/`←`/`→`/`Esc`（及拖动中 `Space`/`Enter`）仅操作关键帧绝不误改 3D 物件；`Esc` 严格按「取消关键帧拖动/关菜单 → 若播放则停播并保留关键帧选区 → 非播放态清关键帧选区 → 全局退栈」执行；`⌘Z`/`⇧⌘Z`/`I`/`Alt+I` 正常冒泡；普通操作按钮（如 `Tab` 聚焦「新建分镜」）保留原生 `Space` 激活。

## 4. `SceneEditor` 播放编排、逐帧草稿事务、状态栏胶囊与零残影渲染播放态协同

- [ ] 4.1 更新 `frontend/src/creative-scene/SceneEditor.tsx` 与 `panels/StatusBar.tsx`：接入非追帧 `stepPlaybackClock` rAF 播放循环（含 `visibilitychange` 切回重置与编辑/模态变换/导出/历史预览自动停播）、在 `s.view` 替换入口执行 `reconcileDrafts(prevScene, nextScene, ui)` 对账、编辑静音通道自动取消静音、实现带逐帧 `intentID` 成败追踪与失败回滚（同时监听 `confirmed`/`rejected` 与 `conflicts` 连带 `blocked`）的 `commitDraftFrames` 事务对接状态栏胶囊与 `ExportDialog`（共用精确 `(frame, id, path)` 清单，支持 `detachedShot` / 跨量纲换灯型 `needsReview` 阻断确认）、折叠底部工作区时的 `34–36px` 紧凑播放条及唯一 `Esc` 退栈。
- [ ] 4.2 落地 `realtime_gi` 零镜面残影与多蒙皮角色播放态轻量管线（按 §3.1 实测基准方案）：更新 `Viewport.tsx`（`LookView` 播放期间抑收敛并透传 `playing`、停播立即重置收敛、隐藏 `<Gizmo>`）、`render/realtimeGI.ts`（暴露现有 `reflect.rMax` 均匀量句柄 `retraceMax`，零改动 `SSRTraceNode.js` fork）、`render/sceneRenderer.ts`（`Frame.playing` 为真时跳过 `trace().sync()` 与 `probes.step()`/`growing.step()` 并将 `retraceMax.value` 置 `0` 回落纯屏幕空间 SSR，停播首帧恢复）、`objects/SceneObjects.tsx` 与 `objects/SkinnedModel.tsx`（交互播放态 GPU 骨架直驱，跳过 `posedGeometries` 缓存分配、`setGeometries` 与静态轮廓，线框低预算复用实时边线，停播瞬间按最终停帧重建 1 次 `posedGeometries`）。

## 5. 自动化测试、既有回归适配与真实 Chromium 验收

- [ ] 5.1 新增纯逻辑单测 `frontend/scripts/creative-scene-dope-sheet-playback.test.ts`，覆盖多帧草稿池双帧双属性独立暂存/还原、同物件 `unkeyed+baseline` 精确路径写入不篡改 `baseline`、逐帧事务首帧成功/次帧失败回滚、远端挪镜双时序一致与删镜 `detachedShot` 标注、远端灯光换型自动换算与跨量纲 `needsReview` 拦截、通道树筛选与静音预览、框选/链式挪帧/`Shift+D` 碰撞预览与覆写/删帧/5 档插值离散保护、`100000f` 边界区间推导、模拟长卡顿（2000ms）与后台恢复非追帧时钟、分镜切相机、锚点缩放、`modal Space`/普通按钮原生 `Space` 与唯一 `Esc` 退栈；同步更新 `frontend/scripts/creative-scene-workspace-shell.test.ts` 中 `frameNavigation` 断言。
- [ ] 5.2 新增仓库内可独立复跑的真实 Chromium E2E `frontend/scripts/creative-scene-dope-sheet-playback.e2e.mjs`（覆盖 AC-1 至 AC-4 全量场景：摄影表编排与 `Shift+D` 覆写预览/撤销、焦点隔离、`Start`/`End` 持久化、双帧双属性播放零丢稿、同物件 `unkeyed+baseline` 导出不改缩放基础值、首帧成功次帧 413 失败中止回滚与修正重试、双标签页挪镜/换灯型回帧记录、Metal WebGPU `realtime_gi` 1/3/5 角色多蒙皮播放实测与镜面零旧 BVH 残影像素验证及停帧收敛拾取、`modal Space` / `Tab` 聚焦按钮按 `Space` / 选键播放中 `Esc` 停播保选区、触控板滚动/捏合缩放不穿透视口、四档桌面宽度传输栏零溢出与紧凑折叠条）；同步更新 `frontend/scripts/creative-scene.e2e.mjs` 的 `timeline AC-7` 与 `pose-shots` 旧「切镜即丢草稿」断言。
- [ ] 5.3 执行全量静态检查与串行验证：`rg` 确认 0 原生 `<select>` / 0 `backdrop-filter` / 0「用户」，`npm run lint`、`npm run build`、全量前端单测 `make test-frontend`，以及真实 Chromium 串行跑通 `creative-scene-dope-sheet-playback.e2e.mjs`、`creative-scene-workspace-shell.e2e.mjs` 与 `creative-scene.e2e.mjs` 全部 9 组 `timeline AC-*` + `pose-shots` + `pose-audit-fixes`。
