# I4 实施清单

## 1. 存储与同步

- [x] 1.1 先在 adjustment_test.go 固定五类参数的正反例和旧快照，按已批准契约更新 OpenAPI、两份生成物、adjustment.go 与 model.go。覆盖空值、越界、错误类型、未知版本、重复节点、层类型、尺寸上限和账号隔离。验证旧文档指纹不漂移。集成时核对并行变更所触及的 OpenAPI 节点，先合并源定义，再用 make generate 重建并通过 make generate-check，不整份覆盖其他模块生成结果。
- [x] 1.2 先用 creative_image_docs_test.go 和领域用例覆盖新增、调参、蒙版、非法剪贴、并发裁切、幂等与历史，再实现 ops.go 和 type.go。验证调整属性、局部回包、读依赖不推进、旧能力 426、400 与 409 整批拒绝，含真实 PG17 及预览、导出。
- [x] 1.3 在 creative-image-adjustment.test.ts 固定投影和撤销，接通 api.ts、state/adjustment.ts、apply.ts、layerStack.ts 与 undo.ts。核对完整和增量读取、层级插入、独立副本和蒙版引用。新能力继承原画布与属性预期。覆盖复制源被修改、删除基底导致合法改挂与局部恢复改变基底的反例。
- [x] 1.4 先模拟迟到回执、冲突、丢网和旧草稿，再接入 state/session.ts、pixelDraft.ts 的笔序与恢复。验证蒙版与参数交错、连续手势逐步撤销、同尺寸裁切后重做、调整蒙版冲突另存的画布依赖与隐藏组保全、旧稿 426、新稿防误读、未知回执重试幂等和未完成笔迹保全。

## 2. 从曲线到五种调整

- [x] 2.1 固定 I0 输入及独立标量参考。在 creative-image-adjustment.e2e.mjs 先验证曲线中性、端点、折返和透明边缘，再接 engine/adjustment.ts、compositor.ts 与 composite.wgsl，打通一次调整到预览和无损导出。
- [x] 2.2 补色阶、色相/饱和度、亮度/对比度和色彩平衡。冻结版本 1 的公式、系数、向量与舍入边界。比较默认值、极值、单通道、灰阶、肤色和保持明度。验证多层单次提交不会混用参数。
- [x] 2.3 对比剪贴、穿透组和隔离组、下方笔迹、蒙版羽化及 27 种混合模式。验证同尺度全量与分块合成零差，变更下方调整或蒙版时跨 mip 缓存正确失效，重复导出像素一致。
- [x] 2.4 先用已知分布输入验证直方图，再实现 histogram.wgsl 与异步采样。覆盖透明度、组内输入、剪贴、快速换层、迟到结果和设备丢失，验证本层拖动不重复取样。

## 3. 摄影师操作与验收

- [x] 3.1 在 creative-image.e2e.mjs 先写菜单、建层、选区消耗和撤销检查，再接 ImageEditor、LayerDock、AdjustmentProperties 和 image.css。验证空画布、链顶插入、图标与蒙版切换、剪贴快捷键、锁和原图保护。合并测试覆盖完整链和缺失底图两类，确保调整不会被忽略。
- [x] 3.2 用 CurveEditor 和统一数值控件完成曲线键鼠编辑、色阶五手柄、分色与色调切换、重置和按住对比。检查三档视口、键入、失焦、取消、下拉时各帧尺寸、单次提交和手势间回执。
- [x] 3.3 串行回放双标签、草稿重开、整份恢复、旧客户端、混合历史与导出过时。复测选区、蒙版、填充、移动、画擦百笔和撤销续画。真实 OSS 留待专用环境。
- [x] 3.4 在冻结生产包上比较 I3 基线和 I4 五类调整及叠层，覆盖两份大图、三档预算、冷开、热开、缩放、显存与设备恢复。按 AC-7 提交原始测量和异常样本。
- [x] 3.5 按 I0 整理五组调整与三项哨兵复录。拿到 Photoshop 2026 实际出图后记录环境与误差，缺样张时单列未验证，禁止用内部参考顶替。按 A1–A6 汇总验证、未测环境和已知限制。

## 实施记录

- 2026-12-16 从主检出规划提交 `62158a4b` 实施，继承 Epic v10。交付图像文档与图像文档命令两节修订。
- 挂载点补充 `backend/internal/creativedocument/command.go`。单独恢复元数据不会进入图像类型的恢复回调。通用恢复入口加载旧修订后复用可选的 CheckReader，保证旧能力也不能引用含调整层的来源。无该检查的类型保留原流程。
- 首轮实际生产包回放在 1024 档发现属性操作栏横溢 10 px。修正后 1024、1280、1440 三档回放通过。选区创建曲线蒙版，撤销与重做，节点增删微调、剪贴和五类参数操作均达到预期修订号，调参没有新像素上传。
- 挂载点补充 `frontend/src/creative-image/ui/ValueControl.tsx`。色阶灰点输入后待滑块移动再按 Enter，旧逻辑将输入与回填的预览值比较，可能漏掉提交。改用聚焦时的原始值。键盘调节滑杆也需要在改变前捕获基线。
- 挂载点补充 `frontend/src/creative-image/ui/BrushOptions.tsx`。参数目标没有像素，既有当前编辑面读取返回空。吸管的取样来源菜单现在解释并禁用该项，保留用户切换到全部图层及单独取蒙版的选择。
- 受影响的 Go 三包在本地 PostgreSQL 17 与隔离存储执行。图像文档与通用文档通过。HTTP 首次按字符串断言复用回执，数据库 JSON 格式含空格，改为解码后验证。HTTP 整包复跑通过。真实 PNG 暂存、预览、导出、旧页面 426、首次写入及幂等重试、历史来源、属性与蒙版交错、400/409、账号隔离均已覆盖。生成物一致性和构建通过。无数据库迁移。
- 两个标签页使用生产代码与隔离的模拟 HTTP 和 SSE。原测试服务仅发送心跳，现补充画布失效通知和属性单元读取。第 19 版亮度 25 在第二标签打开后调到 31，原标签收到通知并读回第 20 版。参数更新未提交图像分块。草稿恢复、复制和重做基线、旧请求、隐藏隔离副本与写盘失败另有会话测试。
- 直方图的背景采样以 1024 为长边上限。大图分区取样，标签为采样直方图。首轮 60MP 低档全幅降采样需 22.9 秒，且可能与空闲预览争用。改用分区采样，并在用户开始调节时取消空闲预览，手势结束后再由原防抖路径重启。缩小时只缓存实际渲染范围。
- 生产包 Chrome 复测 I4_EMPTY、I4_ADJUSTMENTS。空文档直接建层、组内创建、锁定、参数目标禁止绘制、剪贴基底保护、三档视口与通道菜单帧间尺寸、色阶灰点预览后按 Enter、色相失焦提交、亮度 Esc 取消、拖标签、按住对比、重置与跨标签同步通过。输入灰点 1.30 后等滑块移动再按 Enter，服务端收到 130。
- 内部标量与 Chrome WebGPU 用同一 I0 向量，单色表最终按 8 位量化。亮度为 `x^(2^(-brightness/75))`，再以 0.5 为中心两侧对称应用对比度幂 `2^(contrast / (contrast < 0 ? 50 : 100))`。色彩平衡权重按 HSL 明度线性插值，色轴增量除以 200，保持明度使用已有合成器亮度与裁剪。版本 1 的参数、计算顺序与边界由 engine/adjustment.ts、composite.wgsl、creative-image-adjustment.e2e.mjs 的独立参考与端点用例固定。
- Photoshop 标定准备。I0 工具重新生成 base.png、source.png，SHA-256 均与 inputs.sha256.json 一致。设置 `I4_OUTPUT` 运行 `node scripts/creative-image-adjustment.e2e.mjs` 可生成 256×128 五组内部输出，分别用两次分条读回比较像素，结果一致。以下为内部输出 PNG 的 SHA-256。

```text
Curves ce108ae3c385664da70ee10e2459e14997c00b742dbb4881840b33fdb1901c1f
Levels 9e4c7deb39d11aecbb9e973699759f909263af30051ef657409c28302390bacf
BrightnessContrast 6efa8702e0c47b9a4b13b1f6ff65a07af8d832da500568804ce489fec35af369
ColorBalance bcb4f6d9aea5452595655a4c9c4cdd4b170a64ccbf0f53e2abfe2b1e215a6b36
HueSaturation 965647937f6d0ae0cf24b63440720242bcf509ee7ae2fa9a95c07bc2b988f5cd
```

### 验收核对

- **A1 满足**。ImageEditor.createAdjustment、LayerDock、AdjustmentMenu 经空文档、组、带选区和锁定的生产包回放，链顶插入、缺少完整链禁止合并和非法改挂由 creative-image-adjustment.test.ts、TestAdjustmentMergeScope 等复核。
- **A2 满足**。AdjustmentProperties、CurveEditor、LevelsEditor 与 ValueControl 逐手势确认，浏览器和会话分别覆盖键鼠、预览时取消、延迟回执与多步撤销。控件切换没有改变属性区尺寸。
- **A3 满足**。ImageCompositor.compositeNodeList 与 composite.wgsl 共享下方合成结果。WebGPU 样例覆盖 27 种模式、穿透与隔离组、剪贴、羽化、跨分块笔迹和不同缩放。调整图标使用专用图标，原命中路径只取像素层，蒙版仍沿用 I2、I3。
- **A4 满足已验证场景**。runOps、checkReader、applyUnitViewPatch、ImageSession 和 pixelDraftStore 由 PG17 路由、会话故障注入与双标签浏览器回放覆盖。旧客户端能力不足返回 426。旧草稿保留 1–6 兼容，含调整的草稿为 v7。参数更新不改像素，按原单元做幂等和冲突处理，复制源及画布为只读依赖。
- **A5 部分满足**。内部全分辨率、256/512 分块、重复读回、导出指纹、重建与取色已测。五组 Photoshop 2026 外部输出与 Curves、ColorBalance、Dodge-Midtones-50-1 三项独立重复采集未提供。取得样张后按 I0 的 ps-capture-guide.md 先核对两轮哨兵，再计算原始像素误差，超差保留差异图并回归。
- **影响面**。调用图及源码核对 Touched 和 Apply 经 runOps，整份与局部历史恢复经 loadRestoreSource。原有会话 install、recomputeProjected、回执与冲突分支均走 applyImageOps。视口、取色、预览和导出共用合成器。I1_IMPORT_ONLY 下分别回放 I1_COMPACT_MOVES、I2_SELECTION 配合 I2_MASK 与 I2_SHORTCUTS 或 I2_FILL、I3_BRUSH 配合 I3_INTERLEAVE=undo 和 I3_CONTINUITY=hundred、values，均通过。100 笔保存无额外瓦片读取，连续移动、双撤销及重开恢复到 X=104。真实 OSS 待独立环境。
- **契约**。图像文档和图像文档命令均为 MODIFY，原段落保留，三条新增行为均有场景。只新增读取能力、层类型、参数和已有操作的约束。先部署兼容服务端，再启用新页面。出现调整数据后，回滚时仍须保留新能力保护。
- 挂载点补充 `frontend/src/creative-image/session.ts`。浏览器传输层独立传递旧队列冻结的读取能力，不把该选择写入公开命令信封。
- 只读审查追加用例。底片偏移 10 像素、亮度 110、溶解 50% 时，合并前后截图不一致。改为保留原文档坐标并沿原点分条读取。I4_MERGE=1 复跑比对同一 160×160 区域的截图摘要，合并前后相同。

### A6 大图测量

采用 I3 同机 Chrome WebGPU、本机隔离 HTTP、真实 I0 底片。运行 `I4_BENCH=1 I3_TIER=low I4_PHOTO=60mp` 等六组，档位 low、standard、high 及 60mp、67mp。1024×768 下 60MP 十个像素层、67MP 二十个像素层均含蒙版，再叠五个调整层。色彩平衡 100%、亮度/对比度 50%、色相/饱和度 25%、色阶 100%、曲线 200%。每次真实按下，12 帧预热后逐帧注入 60 次移动。使用 Esc 后核对整幅视口截图摘要。丢设备后的重建均成功，低档不变，标准和高性能各降一级。

首轮修复后的冻结包 `ImageEditor-DAgxrw4_.js`（dist4，Chrome 159.0.8154.59）实测如下。表内时间单位为 ms。GPU 完成列按上述五个工具的次序排列，峰值只统计手势期间的显存池。此包早于审校追加的状态与手势边界修正。

| 档位 | 底片 | 冷开 | 热开 | GPU 完成 P95 | 峰值 MiB |
|---|---|---:|---:|---|---:|
| 省内存 | 60MP | 353.7 | 12.6 | 3.2 / 4.1 / 3.6 / 4.0 / 6.6 | 140.90 |
| 省内存 | 67MP | 361.7 | 15.8 | 3.6 / 3.5 / 3.8 / 4.1 / 5.1 | 192.00 |
| 标准 | 60MP | 370.1 | 12.1 | 3.1 / 5.1 / 5.7 / 5.2 / 4.5 | 140.93 |
| 标准 | 67MP | 366.4 | 16.3 | 3.4 / **26.1** / 5.2 / 5.5 / 4.9 | 265.31 |
| 高性能 | 60MP | 362.7 | 15.5 | 3.5 / 3.6 / 5.4 / 4.4 / 6.3 | 165.41 |
| 高性能 | 67MP | 360.5 | 16.1 | 4.7 / 3.9 / 5.0 / 5.3 / 3.7 | 270.91 |

30 项共 1800 次视口呈现提交。每项下层缓存命中 61 次，零新增应用分块请求、上传和命令，未启动导出或新直方图工作。初次色阶直方图等待 282–1284 ms，曲线 75–79 ms。较早版本全图采样曾需 22.9 秒，调整过程有空闲预览和缩略图任务读取。调整时取消空闲预览并暂停未命中的缩略图读取后，67MP 低档曲线额外读取从 182 降到 0。

**部分满足**。标准档 67MP 原条件再次回放，GPU 完成 P95 依次为 3.8 / 4.8 / 6.0 / 6.4 / 6.9 ms。首次 26.1 ms 超标保留，未归为环境问题。输入到提交 P95 0.8–2.5 ms，呈现提交速率 59.994–60.006 FPS。rAF 间隔 P95 16.7–16.8 ms，10 项 16.8 ms。以上三项均不能直接证明输入至屏幕可见帧延迟。未将所有样本记为严格达标。

既有 I3 组合回放冷开 857.6 / 59.4 ms，67MP 热重开 16 ms，高清恢复 P95 68.1 / 117.4 ms。I4 在高档 1440×900 另加 `I4_HD=1` 用原平移缩放入口复测，冷开 366.2 / 364.9 ms，热开 13.2 / 16.7 ms，分块已在本地时高清恢复 P95 为 50.4 / 84.6 ms，无新增下载。I4 每个样本独立启动，冷开包含首次加载编辑器。加载远端分块的首次等待另记。旧压测计时将自动化往返算入热开，原样本保留，表内使用 I3 页内从双击到首次非空帧的计时。

### 审校后的补测

- 独立审校要求修正后再验。已复现并修复跨标签删除调整后，迟到回执使冲突副本缺失蒙版的问题。分别覆盖添加蒙版、蒙版像素、蒙版属性与普通层属性。合并时若另一标签隐藏参与层，服务端可能先报 400，再核对原预期变化，保留本地合并结果并给出冲突选项。
- 选区转蒙版前先检查 512 层上限，投影入队前另校验快照大小。旧稿保留原始读取能力与未知结果信封。基线仍相同时用同一操作 ID、同一正文从 masks-v1 升级到 adjustments-v1。旧像素命令缺少定位预期时保留原稿。
- UI 跨标签追加到第 25 版。远端锁层时保留本地拖动候选，另建调整层可继续使用 46，原层仍为 31。随后输入亮度 52 未离焦直接点对比度滑杆，撤销一次只恢复对比度。两次操作均独立，像素上传增量仍为 0。
- 3.5 勾选表示完成内部对照、样张清单及未验证项登记。A5 外部误差、A6 严格延迟仍部分满足。真实 OSS、原生 Windows 与 Safari 未执行。尚未进行负责人验收、合回或发布。

### Neon XHigh 复核后的修复与回归

- 保存回执跨过其他标签页新增的剪贴调整层时，同时检查远端图层树和本机原树。保留本地分支，只拒绝未发送且失效的在线命令。没有草稿存储时，已成功的请求照常返回。在线请求排在冲突草稿前时，先完成有效请求，再展示草稿恢复。
- 混合队列另存核对独立保存的画布版本和每条命令的原始依赖。旧稿只有后续建层命令记录了版本时也能恢复。缺少版本、版本不一致或坐标已变化时保留本机稿。升级草稿时逐条确定旧冻结请求的读取能力，覆盖 v4、v6 和已经混存的 v7。
- 灰点水平微调跟随手柄方向。拖动期间方向键不额外提交。数值确认与同控件拖动在同一帧内发生时，以刚确认的值为起点。快捷键、图层分界线、菜单和属性按钮共用剪贴拒绝原因，明确提示先释放上方调整图层的剪贴蒙版。
- 新增 6 个会话回归用例。图像编辑器 239 项单测通过。Chrome 生产包双标签回放至第 36 版，调参新增上传 0，验证数值拖回原值及撤销、灰点按键和拖动互斥、Alt 分界线提示。空文档、分组、锁定、偏移溶解合并、WebGPU 内部对照、画笔数值和 I2 图层快捷键回归通过。A5 外部样张和 A6 输入至屏幕可见帧的实测仍待补。

### 2026-12-16 用户实测后修订 · 属性面板与合并

- 属性区固定分栏、内部滚动，分隔线按像素拖动并保存比例。色彩平衡使用青红、洋红绿、黄蓝三条渐变。Chrome 生产包验证 90px 拖动、曲线与蒙版切换、三档宽度和色彩平衡拖动取消。
- 按用户要求对照 [Adobe 调整层合并说明](https://helpx.adobe.com/cn/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/merging-adjustment-or-fill-layers.html) 和 [Adobe 图层管理说明](https://helpx.adobe.com/cn/photoshop/using/layers.html)，取代原设计中调整层合并必须从根级最底层起连续选择的限制。向下合并要求相邻可见且下层为像素。组内和多选只合成参与的图层，底部可见输入为像素，保留未选图层。跨过未选的可见层或只合并部分受调整影响的内容，最终外观可能变化。
- 菜单增加合并可见图层（Ctrl/Command+Shift+E）。隐藏图层不参与渲染和删除。多选含隐藏层也按此原则处理。保留隐藏子层的组及其蒙版，重做要复核组和蒙版的版本。会拆散剪贴链或改变其他剪贴基底时仍提示先处理剪贴关系。前端 state/keymap.ts 及 creative-image-brush.test.ts 增补快捷键分支与平台回归。
- 前端 242 项图像测试、构建、改动文件 lint 和 make check-go PKG=./internal/creativeimagedoc/... 通过。I4_MERGE 在 Chrome 生产包使用模拟文档接口回放到第 26 版。对照合并前后中心 160×160 截图摘要，覆盖偏移溶解、非底部调整、多选含隐藏层、合并可见、撤销、重新打开显示隐藏层和嵌套组。I2_FILL 场景回归通过。证据在 var/qa/i4-review/merge。规则来自官方文档，未操作 Photoshop 客户端。

### 2026-12-16 用户实测后修订 · 图层与蒙版右键菜单

- 底栏保留蒙版、调整图层、组、新建和删除。上移下移沿用拖放和键盘。右键图层、右键蒙版缩略图分别显示对应命令，保留右上角菜单。多选内右键保留原选择，删除时校验锁和剪贴关系。蒙版菜单和编辑蒙版时的垃圾桶仅删除蒙版。
- 新增 ui/LayerMenu.tsx 原生顶层菜单，支持窗口内定位、键盘、失焦收起。state/selection.ts、ui/useSelection.ts 复用选区工作线程和历史，支持蒙版灰度载入及增减交。依照 [Adobe 图层蒙版选区说明](https://helpx.adobe.com/cn/photoshop/using/load-selections-layer-mask-boundaries.html) 支持 Ctrl 或 Command 点击蒙版缩略图与 Shift、Alt 或 Option 组合。应用蒙版仅针对启用蒙版的可写像素层，复用分条合成，合写像素和蒙版，保留图层混合与不透明度。
- 243 项图像编辑器测试、构建、修改文件 lint 通过。Chrome 生产包回放 I4_MENUS 到第 12 版，验证目标切换、删除、撤销、多选、选区、应用后像素缩略图及紧凑布局。I4_EMPTY、I4_ADJUSTMENTS、I4_MERGE、I2_FILL、I2_SHORTCUTS 通过，Windows 采用浏览器平台模拟。临时 Go overlay 以现有服务端命令校验像素更新与蒙版移除、反序撤销和全透明结果。截图、日志及 overlay 测试在 var/qa/i4-review/menus。

### 2026-12-16 用户实测后修订 · 撤销和重做的图层定位

- 复制中间层后撤销原先会跳到顶层。现在按本机历史项记录结构编辑前后的图层、多选和蒙版目标。中途手动切到仍存在的图层时保留手动选择。移除目标且无可恢复选择时，同组优先下邻、上邻，再退到父组附近。图层列表只在选中目标变化或展开到目标时定位，属性和像素刷新不强制滚动。
- 新增 state/layerFocus.ts。定位信息仅保留在当前编辑界面内，不写入文档、出站队列和本机草稿。state/session.ts 在本地投影时标明实际操作的历史项，网络回执不重复触发定位。
- I4_FOCUS 在 Chrome 生产包、模拟文档接口和 18 层文档上复现旧版跳顶。最终回放到第 37 版，验证 Ctrl/Command 撤销与重做、复制、删除、新建、编组、多选、蒙版和主动切换，复制撤销后列表保持在 180px，手动滚至 435px 后撤销与重做可见性修改均保持原位。245 项图像测试、前端构建、改动文件 lint 和 I4_MENUS 通过。另回归 I4_MERGE、I4_ADJUSTMENTS 和 I2_SHORTCUTS。证据在 var/qa/i4-review/layer-focus。

### 2026-12-16 负责人追加 · 扩充调整图层

- 在 507968e3 之后按负责人要求扩充到 18 种。参考 [Adobe 调整图层清单](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/work-with-adjustment-and-fill-layers.html)、[颜色与自然饱和度](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/correct-color-balance-with-color-and-vibrance.html)、[清晰度与去雾](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/adjust-contrast-with-clarity-and-dehaze.html)、[颗粒](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/enhance-texture-with-grain.html)和[可选颜色](https://helpx.adobe.com/photoshop/desktop/adjust-color/selective-color-adjustments/make-selective-color-adjustments.html)。色温、色调、饱和度在亮度/对比度和独立自然饱和度面板均可操作。色相/饱和度新增独立着色参数，关闭可回到之前的全图及分色设置。
- 新增曝光度、颜色与自然饱和度、清晰度/去雾、颗粒、可选颜色、渐变映射、黑白、照片滤镜、通道混合器、颜色查找、反相、阈值、色调分离。ui/ExtendedAdjustments.tsx 复用单次预览和提交机制。渐变映射支持 2 至 16 个色标、预设、反向和仿色。state/colorLookup.ts 在本机解析 2 至 65 阶、至多 16 MB 的三维 .cube 文件，三线性采样为 17³ 个 sRGB8 值后随图层存储。高阶表存在精度损失。
- 保持原图像文档和调整版本。OpenAPI 增补设置，新增 adjustments-v2 渲染能力及 v8 草稿，保留旧五类设置读取和原冻结报文的幂等重试。旧页面遇到扩展设置时返回 426，隐藏层同样检查。颜色运算沿用合成器纹理绑定和蒙版链。按文档坐标生成颗粒与仿色。清晰度/去雾采用局部明度与暗通道近似，叠加采样半径用于视口、笔迹刷新和分条读回。原 5 类及新增效果均未完成外部 Photoshop 样张误差标定，本次没有重跑高分辨率全性能矩阵。
- creative-image-extended.test.ts 及相关图像单测共 249 项通过。前端生产构建、修改文件 oxlint、make generate-check、make check-go PKG=./internal/creativeimagedoc/...、TestImageAdjustmentHTTP 通过。Chrome 模拟文档接口回放 I4_EXTENDED、I4_ADJUSTMENTS、I4_MERGE 通过。WebGPU 实测覆盖通道、渐变、阈值、查找表、透明度和分条一致性。新增画笔跨块局部更新对照在修复前出现差异，修复后与全量重绘一致。日志与截图在 var/qa/i4-review/extended。

### 2026-12-16 · Neon xhigh 扩展调整评审修复

- 修复评审的七组问题。入队前按 24 位查找表条目数估算快照上界，接近 512 KiB 时精确计量。新建、复制与冲突另存均在写入前拦截。旧草稿仅在收到明确的 413 creative_size_limit 后提供撤回超限操作，先写替换草稿，再恢复同步。普通撤回保留历史，涉及已排队的逆操作或撤销重做时重置历史。存在依赖或磁盘失败时保留原稿。
- 取色仅预览，原生 change 确认一次。渐变色标与曲线、色阶共用 ui/useAdjustmentDrag.ts，支持 Esc 和拖动时屏蔽全局快捷键。亮度/对比度的可选项归零时删除该键。通道混合器增加可选 gray 参数保留单色输出，旧单色文档继续读取 red，OpenAPI、Go 与前端生成物同步。
- 合并统一按完整区域外扩采样，支持跨画布条带。清晰度在低分辨率下按原采样位置分配权重。颜色查找表按内容复用纹理，强度通过单独参数传入。WebGPU 棋盘图四倍缩小时平均通道误差 10.13 降到 0.25，画布外合并对照 1932 个差异像素降到 0，五种强度只上传一次纹理。
- 253 项图像单测、oxlint、生产构建、Chrome WebGPU、I4_EXTENDED（52 版，含模拟 413、撤回后继续撤销和保存）、I4_ADJUSTMENTS、I4_MERGE、I4_FOCUS、make generate-check、make check-go PKG=./internal/creativeimagedoc/... 和 TestImageAdjustmentHTTP 通过。复测记录位于 var/qa/i4-review/neon-extended/fixed。本轮未做外部 PS 样张标定、跨系统原生拾色面板手测和全尺寸性能矩阵。

### 2026-12-16 · 调整面板快捷键、渐变色标和清晰度

- 保留超过 20 层的提醒，改成低干扰单行文字。调整面板滑杆和未编辑的数字框允许直接 Ctrl/Command+Z 与加 Shift 重做。拖动中和正在输入的内容仍由控件处理。
- 渐变映射允许首尾色标移动。位置在 0 至 100 范围内严格递增，两端之外沿用最近颜色。同步更新 Go、OpenAPI 和生成物，曲线端点规则保持不变。
- 依据 [Adobe Photoshop](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/adjust-contrast-with-clarity-and-dehaze.html) 和 [Camera Raw](https://helpx.adobe.com/camera-raw/desktop/using/make-color-tonal-adjustments-camera.html) 的公开行为调整清晰度。新增 engine/shaders/clarity.wgsl 计算大范围亮度均值和方差，突出中间调局部反差，抑制细碎噪声。去雾继续沿用原暗通道。保留裁切像素跨条带合并、负坐标、画布取色与笔迹局部重绘已回归。
- 253 项图像测试、生产构建、oxlint、WebGPU、I4_EXTENDED（71 版）、I4_ADJUSTMENTS、I4_MERGE、I4_FOCUS、make generate-check、make check-go PKG=./internal/creativeimagedoc/... 及 TestImageAdjustmentHTTP 通过。山景照片 −80、0、+80 整图与分条对照逐字节一致。证据在 var/qa/i4-review/clarity。未标定与外部 Photoshop 样张的误差，未重跑完整大图性能矩阵。

### 2026-12-16 · 锐度和锐化蒙版

- 按用户补充，在清晰度/去雾下增加锐度和锐化蒙版。两者均为 0 到 100 的可选整数，缺省为 0，归零时移除对应字段。同步更新前后端校验、OpenAPI 与两份生成物。
- 参考 [Photoshop USM](https://helpx.adobe.com/nz/photoshop/desktop/effects-filters/smart-filters/sharpen-images-with-unsharp-mask.html) 与 [Camera Raw 锐化](https://helpx.adobe.com/au/camera-raw/desktop/using/sharpening-noise-reduction-camera-raw.html)。锐度按小半径亮度差增强细节，蒙版按局部反差限制锐化范围。按住 Alt 或 Option 拖动锐化蒙版显示黑白预览，白色参与锐化。预览只进入视口，不写入历史。
- 254 项图像测试、oxlint、生产构建、WebGPU、两轮 I4_EXTENDED（各 77 版，含按键切换、取消和重开）、I4_ADJUSTMENTS、I4_MERGE、make generate-check、make check-go PKG=./internal/creativeimagedoc/... 和 TestImageAdjustmentHTTP 通过。山景六组整图和分条结果一致，详见 var/qa/i4-review/sharpness/report.md。未标定 Adobe 样张误差。

### 2026-12-16 · I4 交付复核

- 负责人要求收尾并合入 develop。按试用期间追加的功能同步 Epic v11 和子项设计，交付图像文档模块、图像文档、图像文档命令及三组行为规格。仅涉及 I4，I5 助手范围不变。保障原五种基础参数对 v1 兼容，新增类型及扩展字段要求 v2。
- A1 至 A4 和 A7 在本机覆盖范围内通过。Neon 两轮审查及修复记录见 var/qa/i4-review。上文各变更记录包含计划外挂载点，新增扩展控件、共用手势、颜色表、清晰度着色器与测试由追加调整范围引入。合入工作树的 develop 规划中 MCP 文档为独立变更，不属 I4 交付。
- 重新使用实现 1b816b61 的 Chrome 生产包，在 60MP、67MP 两张 I0 照片及三档预算上回放原五种调整。共 30 组、1800 帧，59.994 至 60.006 FPS。输入至提交 P95 为 0.7 至 2.0 ms，GPU 完成 P95 为 2.1 至 5.5 ms，帧间隔 P95 为 16.7 至 16.8 ms。拖动窗口合计 9 次分块读取，零命令、零上传。冷开 365.4 至 397.0 ms，热重开 13.5 至 17.9 ms。高清收敛 P95 为 51.0 和 85.5 ms。原始结果见 var/qa/i4-review/close/perf.json。
- A5 外部样张和独立哨兵复录、A6 输入至物理可见帧 P95 仍待补测。帧间隔和 GPU 完成时间不能代替可见帧延迟。未将五种基础调整的大图结果外推到其余调整。负责人同意本子项收尾，以上未测项继续跟进。未接入真实 OSS，原生 Windows 和 Safari 未测。
