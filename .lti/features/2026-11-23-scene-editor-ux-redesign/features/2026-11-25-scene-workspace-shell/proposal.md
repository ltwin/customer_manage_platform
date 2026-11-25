---
risk:
  factors: [broad-impact]
behavior: changed
reads: [creative/scene]
decisionsPending: false
---
# 子项 2：AI-Native × Blender 工作区外壳与属性重组（scene-workspace-shell）

## Why

承接已激活并进入串行实施的 [Epic: scene-editor-ux-redesign](../../proposal.md)（批准基线 v2，[路线图](../../roadmap.md#子项) 子项 2）。子项 1（`scene-timeline-foundation`）已结案并合入 `develop`，交付了自由关键帧、5 档缓动、灯光 5 通道与场景级环境/曝光 11 通道的底层底座；但现有 3D 编辑器界面仍停留在早期单侧栏原型形态，存在五类体验与架构痛点：

1. **空间布局割裂且浪费构图视野**：编辑器作为 `.cc-maximized-document` 保留了 `64px` 顶/左侧留白（与画布工具条无用重叠），且旧 `scene.css` 为 `.cc-agent-panel` 预留 `404px` 与实际 `408px` 存在 `4px` 错位重叠；在 `1280px`/`1200px`/`1024px` 桌面展开右侧 AI 助手时，3D 视口被严重挤压；
2. **顶栏与视口职责糅杂、属性平铺难找**：应用文档级操作（撤销、历史、截图、导出）与 3D 视口级操作（菜单、模式、显示模式、叠加层）挤在同一顶栏；属性栏仅分「渲染 / 环境 / 物件」三栏，把输出分辨率、相机/灯光/体积/模型参数、骨骼姿态与 21 参数 Principled BSDF + 6 通道 PBR 贴图全部堆在长列表里；
3. **资产浏览器挤在窄侧栏且拖影遮挡视口**：资产面板挤在 `280px` 左栏上半区无法横向浏览，且 `onDragStart` 未抑制浏览器整卡缩略图拖影，拖入视口时遮挡 `<GhostModel>` 3D 虚影与落点；
4. **控件风格割裂**：全模块残留 23 处系统原生 `<select>` 与旧灰边框样式，未与创意空间 v6 暗房语言统一；子项 1 新交付的灯光与场景级环境/曝光动画通道尚缺字段内联打帧菱形入口；
5. **重构零退化防线必须固化**：重构坚持「优化继承而非推翻重写」，必须完整保留 [旧版交互保留清单](../../discovery/legacy-interactions.md) 分配给子项 2 的全部高价值交互（`01–04`、`06`、`08–14`、`16–19`、`21–29`），并为子项 3（Dope Sheet 摄影表）、子项 4（三模式与 AI 协作闭环）及 `scene-pose-system` 子项 5（`scene-pose-library` 姿态架）提供稳定的外壳底座。

## What Changes

- **无共享契约与后端接口改动**（`epic bind --deliver ""`），纯前端工作区外壳重构 + 更新 `.lti/specs/creative/scene/spec.md` 四处 Living Spec 章节：
  1. **全幅 AI-Native × Blender 工作区外壳与画布 `.cc-agent-panel` 无缝共生**：
     - `.cc-scene-editor` 在 `.cc-workspace` 内铺满全视口（`inset: 0; z-index: 32`），消除 `64px` 冗余边距；在 `WorkspacePage.tsx` 与 `AgentPanel.tsx` 增加向后兼容的受控开关与「临时让位驻留（`hidden`）」桥接——将**临时让出宽度**与**会话挂载生命周期**分离，窄屏或抽屉让位隐藏助手时仅视觉隐藏 `<aside>`、保持 `AgentConversation` 挂载，未发送正文、分批场景引用、待选引用与当前会话完整保留，同时保留普通画布态关闭卸载行为与 `CanvasView` 隐藏面板判断；
     - **应用顶栏（`40px`）与 3D 视口 Header（`36px`）彻底分离**：顶栏仅承载返回画布、场景标题、保存状态胶囊、工作区面板折叠开关、**保留 `UndoStack` 作者归属的个人撤销/重做（`⌘Z`/`⇧⌘Z`）**、历史、视口截图、导出分镜主按钮、快捷键速查与 `✦ 助手`；视口 Header 贴合视口顶部承载模式切换、场景菜单（`添加`/`选择`/`物件`/`视图`）、相机视图开关、叠加层开关与 4 档显示模式分段按钮（中窄屏自动收纳次要项防溢出）；
     - **`CodePanel` 与 `HistoryPanel` 互斥临时抽屉共存**：位于视口与右侧画布 `.cc-agent-panel` 之间，开其一自动关另一，并纳入统一布局求解器按「最后打开优先、关闭/拉宽自动恢复」协同让位。
  2. **纯函数三档响应式布局求解器（`1440 / 1200–1439 / <1200`，硬保证视口 `≥ 520px`）**：
     - **默认工作区组合（无临时抽屉）**：`≥ 1440px` 为 T-Panel `40px` + 可调宽左侧栏（默认 `312px`，拖拽 `260–440px`）+ 助手 `392px`，3D 视口 **`696px`（`≥ 688px`）**；`1200–1439px`（含 `1200px` 与 `1280×800`）展开助手（`368px`）时左栏收紧 `256px`、T-Panel `36px`，视口 **`540px` / `620px`**；`< 1200px`（含 `1024×768`）自动收起 T-Panel 并实行左侧主控栏与右侧画布助手互斥让位（不卸载助手会话），视口 **`664px` / `744px`**；
     - **任意临时抽屉组合（含 `CodePanel` `360px` / `HistoryPanel` `280px`）**：按「最后打开的面板必须可见、其余竞争面板临时让位、关闭临时面板或拉宽窗口后自动恢复」规则求解，确保四档宽度下 3D 视口始终 **`≥ 520px`**（如 `1440px` 助手 + `CodePanel` 让位左栏后 `648px`，`1200px`/`1024px` 同开助手与 `CodePanel` 时按最后打开优先临时隐藏另一侧并在关闭后恢复）。
  3. **可调尺寸左侧大纲 + Blender 式 `36px` 竖排图标 7 页签属性栏**：
     - **大纲（上半区，可拖拽调整上下比例）**：新增实时名称搜索筛选（保留祖先分组路径，清空搜索保持原选区）与快捷 `+` 添加入口；完整保留多选、显隐、锁定、三区拖放改父级与 `warnKeyedReparent` 提醒、双击就地重命名与 `F2` 重命名、行右键菜单、编组拆组、基于存储快照（含历史预览快照）推导的当前帧直接关键帧/插值状态标记，以及「助手正在修改」琥珀色徽标；
     - **7 页签竖排图标属性栏（下半区）**：拆分为 `渲染设置` / `输出与导出` / `世界环境` / `物件属性` / `物件数据` / `骨骼姿态` / `材质面板` 七大独立页签，按 [Epic 设计 §7](../../design.md) 100% 承接旧版全部专业能力，**零字段删减**：
       - `渲染设置`：Blender 风格自定义渲染器下拉（`工作台` / `实时 GI` / 禁用 `路径追踪 · 规划中`）+ 动态引擎与实时 GI 世界空间追踪/预热说明 + 曝光（非物理 EV / 物理天空测光与手动 EV100 + 摄影 EV 参考）+ 渲染后端；
       - `输出与导出`：1K/2K/4K/8K 分辨率（含 8K GI 警告）、透明背景开关（含视口棋盘格说明）、与 `ExportDialog` 共用「可导出目标（已绑定有效摄像机的分镜）」口径的单/多镜勾选与行内换绑相机（未绑定行禁勾但保留换绑入口、0 有效目标禁用导出）、直达三阶段 `ExportDialog`（按最新有效集合取交集预选）；
       - `世界环境`：完整承接 `EnvironmentPanel` + `PhysicalSkyFields`（GeoNames 城市搜索、`地点和时间`↔`手动角度`、日出/黄金/蓝调/月相历法与上下满月/新月快捷跳转、大气预设、空气透视对数倍率、夜空、环境光、雾）；
       - `物件属性`：名称、位置/旋转/缩放 XYZ、显示/锁定、父级信息；
       - `物件数据`（随活动物件 `kind` 换图标与内容）：摄像机光学/对焦/拾取/清晰范围/物理曝光、灯光类型/面光源等效 `cd`/软阴影/8 阴影上限警告、体积对数密度、基础体参数、代码模型 `ModelParams` 与「应用到全部」/「编辑代码」、内置素体 `BuiltinModelInfo` 与一键互换、导入模型 `ImportedModelInfo`、带骨骼「替换模型…」与「存入资产库…」；
       - `骨骼姿态`：承接既有 `PosePanel`（骨骼列表、欧拉角/骨盆位移、关键帧态与右键菜单、一键进出姿态模式入口；升级可编辑欧拉角输入由子项 4 承接）；
       - `材质面板`：独立槽位管理（多选同槽位批量编辑、槽位拖放材质、跨场景复制/粘贴、`材质资产…`/`存为材质资产…`、面编辑指定/选回/新槽位/共用实例询问/失效提示、内置照片贴图材质、程序化预设与「转为原理化」）+ **Blender 4.x 折叠分组承载全部 21 项 Principled BSDF 参数**（带非默认修改琥珀指示点）+ 折叠分组承载 6 通道 PBR 贴图与三源 `ImagePicker`（资产库/当前画布/现场上传）。
     - **全通道内联关键帧菱形（`KeyDiamond`）与统一打帧/删帧作用域**：为全部对象级（变换/可见/相机/灯光/骨骼）与场景级（世界环境 8 通道 / 渲染曝光 3 通道）可动画字段补齐 `14×14` 菱形按钮（左键插/删当前帧关键帧、右键打开含插帧/删当前帧/清动画的菜单）；统一 `I`、`Alt+I` 与滑条快捷键作用域解析——「输出与导出」页明确为**无打帧目标**（不误改或误删不可见的曝光通道），四个对象页签统一作用于选中物件，且**保留姿态模式下选中骨骼的最高优先级**。
  4. **统一创意空间 v6 暗房基础控件与全模块零原生 `<select>`**：
     - 在 `frontend/src/creative-scene/components/` 抽象 `DarkroomSelect`（Portal 挂入 `.cc-workspace`、`z-index: 110`、键盘导航、超 15 项可选搜索、捕获阶段外部关闭；**展开期间接管完整键盘事件处理权**，阻止 `Delete`/`G`/`R`/`S`/`⌘Z` 等按键触发编辑器动作，关闭后恢复编辑器快捷键）、升级 `NumberField` 支持水平拖拽微调（`ScrubNumber`，**手势期间仅本地预览不提交、松手提交 1 次以严格保证单步撤销、`Esc`/右键/`pointercancel` 取消恢复起点不发送命令**，并 100% 保留键盘键入 300ms 防抖、仅改过提交、卸载冲刷未提交值与 `Esc` 复原）、`KeyDiamond`、`AccordionSection`、`SplitHandle` 与 `OverflowMenu`；
     - 替换 `frontend/src/creative-scene/` 下全部 **23 处原生 `<select>`**（含 `ImportModelDialog` 与 `RigMapping`），视觉全面对齐创意空间 v6 tokens（`--bg #0b0b0c` / `--s1` / `--s2` / `--s3` / `--line` / `--primary` / `--run`，零毛玻璃模糊）。
  5. **底部可调高/折叠工作区（时间线挂点 + 宽幅资产浏览器 + 姿态架预留槽位）与状态栏三档导航切换器**：
     - 底部工作区（默认高 `248px`，拖拽 `150–440px`，可折叠为 `36px` 顶条）承接三大页签：`时间线`（挂载暗房视觉升级后的现有 `TimelinePanel`，为子项 3 摄影表留好容器）、`资产浏览器`（由窄侧栏迁至宽幅底部，首次打开后保持挂载不丢筛选/滚动/选区，`Shift+F1` 与 `添加 > 从资产库添加…` 自动切至该页签并聚焦搜索，且搜索框内直接响应 `Shift+F1` 切回时间线并恢复编辑器焦点）、`姿态架`（`PoseShelfSlot` 预留槽位，明确为 `scene-pose-library` 固化「拖拽到具体物件校验骨骼兼容性 + 带搜索的目标物件选框」显性套用契约）；
     - **零遮挡 3D 虚影拖拽**：在 `AssetPanel` 全部 3 处 `onDragStart`（我的模型/内置素体/我的与内置材质）注入 1×1 透明图 `setDragImage` 屏蔽卡片拖影，并将 `Viewport` 中本次拖放的临时 `<GhostModel>` 虚影与常驻构图叠加层（`showOverlays`）解耦，即使关闭叠加层也能清晰看见 3D 落点预览；
     - **状态栏可点击导航设备切换器**：右侧 `导航：触控板/鼠标（自动）▾` 升级为可点击按钮菜单（与 `视图 > 导航设备` 双向同步并持久化），空闲快捷键提示随当前生效设备动态切为触控板或鼠标手势文案。
- **明确不在本子项范围内**：
  - 不做 Dope Sheet 通道树/关键帧菱形框选拖动/`T` 切 5 档缓动、`Space` 24fps 实时播放与多帧草稿池 `stashedUnkeyed`（归子项 3）；
  - 不做 T-Panel 三模式工具集动态切换、浮层 N-Panel（本子项 `N` 键维持切换左侧栏）、可编辑骨骼欧拉角数值面板、`ShortcutSheet` 姿态模式补齐与画布 `SceneRunChanges` 分级定位/改前对比（归子项 4）；
  - 不做姿态库存储与跨角色套用（归 `scene-pose-system` 子项 5）。

## Acceptance Criteria

- **AC-1（全幅工作区外壳、7 页签竖排属性零糅杂、统一打帧作用域与零原生 `<select>`）**：WHEN 摄影师打开任意 3D 场景进入编辑器 THEN 应用顶栏（`40px`）与 3D 视口 Header（`36px`）职责分离、界面采用画布 v6 暗房中性层级（零毛玻璃模糊）；左侧可拖拽调宽/折叠停靠栏包含带搜索的大纲（正确区分同一物件在直接关键帧、中间插值帧与历史预览快照下的关键帧标记）与 `36px` 竖排图标 7 页签属性栏（`渲染设置`/`输出与导出`/`世界环境`/`物件属性`/`物件数据`/`骨骼姿态`/`材质面板`），其中 `输出与导出` 与 `ExportDialog` 共用已绑定摄像机的可导出分镜口径（含勾选后摄像机被删的实时收敛）并支持单/多镜预选打开三阶段导出弹窗，`材质面板` 以 Blender 4.x 折叠分组承载全部 21 项 Principled BSDF 参数（含非默认修改指示点）与 6 通道 PBR 贴图；静态源码检查与浏览器 DOM 核验 `frontend/src/creative-scene/` 下原生 `<select>` 数量为 **0**；选中物件打开非搜索 `DarkroomSelect` 后按 `Delete`、`G`、`⌘Z` 均不修改场景，关闭后编辑器快捷键恢复；全部对象级与场景级可动画字段均带 `KeyDiamond`（左键插/删当前帧、右键菜单），统一 `I`/`Alt+I`/滑条作用域在「世界环境」「渲染设置」空选区正常打/删对应场景通道、在「输出与导出」页不写入也不删除任何通道、在 4 个对象页签正确作用于选中物件且保留姿态模式选中骨骼优先级。
- **AC-2（三档桌面响应式、最后打开优先与窄屏助手草稿零丢失，硬保证视口 `≥ 520px`）**：WHEN 在真实浏览器中依次以 `1440×900`、`1280×800`、`1200×800`、`1024×768` 展开右侧画布 `.cc-agent-panel` 或编辑器内部互斥临时抽屉（`CodePanel` / `HistoryPanel`）THEN ① `.cc-scene-editor` 与 `.cc-agent-panel` 齐边紧贴零重叠，可通过顶栏 `✦ 助手` 开关并同步显示运行态；② `CodePanel` 与 `HistoryPanel` 互斥打开、不被 `.cc-agent-panel` 遮挡，空间不足时按「最后打开优先」确保请求打开的面板可见并临时让位竞争栏，关闭临时面板或拉宽窗口后自动恢复；③ **默认工作区组合（无临时抽屉）在 `1440px` 下 3D 视口 `≥ 688px`（实测 `696px`），四档宽度下全部面板与抽屉组合 3D 视口均严格 `≥ 520px`**，顶栏与视口 Header 无横向溢出；④ 在 `1024×768` 窄屏下与右侧助手完成两次往返（先选第一组物件写半段指令 → 打开大纲选第二组物件使助手临时让位 → 切回助手补完发送），实际发出的正文文字、两组物件 ID 及其出现顺序 100% 完整无丢失。
- **AC-3（底部宽幅工作区、`Shift+F1` 往返、关叠加层仍可见的零遮挡 3D 虚影拖放与姿态架预留）**：WHEN 摄影师操作底部可拖拽调高/折叠工作区切换 `时间线` / `资产浏览器` / `姿态架`（或按 `Shift+F1` / `添加 > 从资产库添加…`）THEN ① 连按两次 `Shift+F1`（无需额外点击视口）首次展开并聚焦搜索框、第二次立即切回 `时间线` 并恢复编辑器焦点，再次切回 `资产浏览器` 保留原搜索词、分组/标签筛选、滚动位置与多选状态；② 从资产浏览器拖拽模型/内置素体进入 3D 视口时 `setDragImage` 隐藏默认卡片拖影，无论常驻叠加层（`showOverlays`）开启或关闭，光标下均清晰显示 3D `<GhostModel>` 四向吸附预览且松手落点与预览一致；拖拽材质到 3D 物件表面与独立材质面板槽位均准确套用；③ `姿态架` 页签呈现清晰预留界面与 `PoseShelfSlot` 挂载接口（明确采用显性目标指定范式，不静默套用）。
- **AC-4（状态栏可点击导航切换、`NumberField` 单步撤销慢拖与防丢值/焦点回流）**：WHEN 摄影师点击状态栏右侧 `导航：… ▾` 切换 `自动`/`鼠标`/`触控板` THEN 与 `视图 > 导航设备` 实时同步、持久化到 `localStorage` 且空闲提示随之切换；AND WHEN 在属性栏 `NumberField` 上执行慢速水平拖拽（跨越多步长、历时超过发送防抖窗口）并松手，或拖动中按 `Esc`/右键取消，或在键入数字未满 300ms 立即切换选中物件，或在 `DarkroomSelect`/弹窗操作关闭后按快捷键 `G`/`R`/`S`/`⌘Z` THEN 慢拖过程仅本地预览、松手提交 1 次，单次 `⌘Z` 精确回到按下前起点；取消拖拽发送 0 条命令并恢复起点；键盘未满 300ms 切选因卸载冲刷完整保存；关闭下拉/弹窗后快捷键立即生效不丢失焦点。
- **AC-5（旧版交互零退化基线、受影响 E2E 回归适配与 4 条优先走查）**：WHEN 对照 [旧版交互保留清单](../../discovery/legacy-interactions.md) 子项 2 承接范围（项 `01–04`、`06`、`08–14`、`16–19`、`21–29`）执行前端单测套件、受 `<select>`/7 页签改造影响的 `creative-scene.e2e.mjs` 既有浏览器回归（渲染器切换/8K 提示/撤销、分镜换绑摄像机、灯光/物理天空/曝光、材质/贴图预设，保留全部原业务断言）与 4 条走查场景（场景 1 分批选区交助手、场景 2 前半运行中描边/占位与个人撤销归属、场景 3 前半历史/截图/三阶段导出、场景 4 代码模型/GLB 导入映射/素体切换与换模型/双向资产与画布选图/物理天空天文历法与阴影上限）THEN 全部既有高价值交互 100% 零退化，重开场景从 `viewState.ts` 恢复视角/选区/面板态且恢复出的旧选区不误生成助手待选引用。

## Impact

- **前端 3D 编辑器（核心）**：
  - 新增暗房原语与布局模块：`frontend/src/creative-scene/layout.ts`、`frontend/src/creative-scene/components/{DarkroomSelect.tsx,KeyDiamond.tsx,AccordionSection.tsx,SplitHandle.tsx,OverflowMenu.tsx,dragImage.ts}`、`frontend/src/creative-scene/panels/{OutputPanel.tsx,PoseShelfSlot.tsx}`
  - 改造外壳、视口与状态：`frontend/src/creative-scene/{SceneEditor.tsx,Viewport.tsx,scene.css,viewState.ts,state/sceneStore.ts}`、`frontend/src/creative-scene/timeline/{keys.ts,TimelinePanel.tsx}`
  - 改造面板与导入控件：`frontend/src/creative-scene/panels/{Outliner.tsx,Properties.tsx,RenderPanel.tsx,EnvironmentPanel.tsx,PhysicalSkyFields.tsx,LightFields.tsx,VolumeFields.tsx,MaterialSlots.tsx,TextureFields.tsx,ModelParams.tsx,AssetPanel.tsx,StatusBar.tsx,MenuBar.tsx,Toolbar.tsx,CodePanel.tsx,HistoryPanel.tsx,ExportDialog.tsx,ContextMenu.tsx}`、`frontend/src/creative-scene/pose/PosePanel.tsx`、`frontend/src/creative-scene/import/{ImportModelDialog.tsx,RigMapping.tsx}`
- **前端画布宿主（最小桥接）**：
  - `frontend/src/creative-canvas/editor/{WorkspacePage.tsx,AgentPanel.tsx,CanvasView.tsx,agent.css}`（受控开关与 `hidden` 临时让位驻留、齐边停靠样式、运行态与页面执行态透传、`coveredInsets` 忽略隐藏助手；不破坏画布原有行为与 `AgentPanel` 非受控关闭卸载语义）
- **后端 / OpenAPI / 共享契约**：零改动。
- **Living Spec**：更新 `.lti/specs/creative/scene/spec.md` 的 `新建并打开 3D 场景`、`渲染器与输出分辨率`、`从资产库放入模型`、`按槽位分配材质`。
- **测试与 E2E 回归适配**：扩充 `frontend/scripts/creative-scene-interaction.test.ts`、新增 `frontend/scripts/creative-scene-workspace-shell.test.ts`（覆盖布局求解器两套宽度与让位恢复、统一 7 页签插/删帧解析、大纲关键帧状态推导、共享可导出分镜口径、21 参数 BSDF 分组全覆盖、`viewState` 兼容迁移、源码零 `<select>` 守卫），并同步适配 `frontend/scripts/creative-scene.e2e.mjs` 中受 7 页签与 `DarkroomSelect` 影响的既有浏览器场景及 `agent-scene-mention.e2e.mjs` 回归验证。

## Risk Notes

- **广影响壳层重构回归风险（`broad-impact`）**：同时调整 `SceneEditor.tsx` 布局树、23 处 `<select>` 与 7 页签属性路由，容易在不知不觉中丢掉旧面板细节（如物理天空月相快捷按钮、8 阴影上限提示、面编辑共用实例询问、三源 `ImagePicker`）或破坏快捷键焦点链与助手选区引用链。缓解措施：① 以 [旧版交互保留清单](../../discovery/legacy-interactions.md) 逐项建核对清单，所有既有面板组件保持就地演进而非重写逻辑；② `DarkroomSelect` 门户挂在 `.cc-workspace` 内保证 v6 token 继承且 `z-index: 110` 覆盖弹窗，事件严格阻断不泄漏给 `SceneEditor.onKeyDown`；③ 实施后在真实浏览器以 `1440 / 1280 / 1200 / 1024` 实测 `getBoundingClientRect()` 视口宽度、`document.querySelectorAll('.cc-scene-editor select').length === 0` 及 4 条迁移走查场景。
- **既有画布样式与测试兼容性**：`.cc-agent-panel` 的齐边停靠样式必须限定在 `.cc-workspace:has(.cc-scene-editor)` 作用域内，绝不影响画布普通态（未打开 3D 编辑器时）的悬浮圆角卡片定位；`AgentPanel` 的 `open`/`onOpenChange` 均为可选 props，确保 `agent-scene-mention.e2e.mjs` 等独立挂载测试零破坏。
- **7 个竖排图标的首用可发现性（继承 Epic 未决事项）**：子项 2 实施阶段为每个竖排图标配备明确中文 `title` + `aria-label`、当前页签正文顶部大标题与语义色高亮，待子项 2 `verify` 时由 Owner 在浏览器按首用任务实测辨识度并按需微调图标或悬停提示。
