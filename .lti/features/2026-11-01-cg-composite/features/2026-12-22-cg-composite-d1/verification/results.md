# D1 首轮实现复验记录

2026-12-22，Codex 在 `.worktrees/cg-composite-m0-0-batch1` 做本机技术复验。基线 `bcc3591e`，cg-composite v1。对应[复验单](../../../verification/m0-0-d1.md)、[接入说明](integration.md)和[可观察行为](../specs.md)。开发开关默认关闭。创作者签收、共享接口合入和上线放行另行决定。

环境为 macOS 27.2.1 arm64、Go 1.25.5、Node 24.12.0、Python 3.14.2、Docker Desktop、PostgreSQL 17、Chrome WebGPU 和 Metal。使用自制图、两张已保存且校验摘要的历史回图。未使用个人照片，未发起云端模型或付费调用。

## 实际走过的工程

1. 用 `paint-v1` 在真实画布的分层图像节点中保存展台原片、道具甲乙、共享 R8 和独立手修层。第 3 版共四层，乙隐藏。服务使用隔离库、真实媒体队列、本地对象目录和 HTTP 路由。浏览器替换入口外壳与登录凭据。
2. 画布和库共选四项，两个位置指向同图。浏览不写。丢弃首笔成功回执，点“核对上次保存”，请求体、操作键和响应相同。一次撤销清空，重做恢复四项。改文字、看图、放大、移除和撤销后，以新浏览器上下文重开。这六次目录操作前后，画面取块票据请求都累计一批。
3. 仅取卡中细节图，另换成手修版。库卡换序后看新版，再发布下一版。先前选中的版本失效，采用时返回 404，原值保留。重查后主动采用，再撤回到手修。第二个 404 是故意让另一批的第三项过期，过滤后仍标明原位置，修正后四项一次入库。
4. 添加两张历史回图，第 16 版共七项。与第 3 版相比，画幅、全部原生层、蒙版根和原生单元修订逐项相同。只发布过一次第 3 版预览。再用画笔补画并第二次冷开，第 17 版有新笔迹，素材仍是第 16 版，重开前后图像状态相同。
5. 助手由本地脚本提供确定性工具选择，实际走注册、运行、读取、步骤交付、命令、回执与 PostgreSQL。另用真实助手输入框配合可控 HTTP 核对可移除标记和排队恢复。未评测付费模型自主识别、选工具或审美质量。

## 可见图片直接置入与引用复验

2026-12-22 增补。图像修订、资产、画布、媒体票据及图层写入使用本机 HTTP 和隔离 PostgreSQL。助手使用真实编辑器输入框和本地提供的模型目录、会话响应，禁止提交真实模型运行。对照样片与空稿分开跑。

| 操作 | 已验证结果 |
|---|---|
| 还没收录就从资产库拖图 | 四层旧稿按缩放后的鼠标落点显示变换框，中心与目标在两个 CSS 像素以内。画布图片点置入、单个设定视角拖放后按 Esc 取消均不写入。旧稿仍为第 3 版，工程目录仍为空 |
| 正式置入与重开 | 在第 17 版用未收录的“金属光泽”形成独立的 192 × 192 像素层。第 19 版又居中放入“剑柄 · 战损版”。原层和目录逐项不变。第 20、21 版分别撤销、重做，冷开后比对相同。空稿分支从原图确定 192 × 192 画幅和首层 |
| 多个入口 | 工程行拖放、原图弹窗拖放、从置入对话框拖放和点击、拖到图层面板均可操作。松到无效位置恢复原图弹窗。图层面板落点居中。真实原图和缩略图来自本机样图 |
| 引用图片 | 资产库、工程、设定视图、画布图片都能放进助手草稿。工作区侧边资产库的图片也实拖验证。保留原文字，1024 像素宽度下可由按钮切到助手。两处名称不同的同一张图能各自显示和移除。未收录、未置入、未发送 |
| 发送前后 | `creative-image-composer.e2e.mjs` 以可控 HTTP 验证拖到顶栏唤起助手、单项移除和文字撤销、无视觉能力拦截、拒绝恢复以及 I5 像素选区标记。`creative-agent.test.ts` 核对同一修订两处命名、发送顺序和恢复，真实指令中没有本机键。服务端消息历史沿用既有显示规则 |

截图在本机 `var/m00/d1/` 的 `07-drag-targets.png`、`07-asset-drop.png`、`08-placed-layer.png`、`10-material-workflow.png`、`11-narrow-assistant.png` 和 `12-library-assistant.png`。上述操作仅验证同页拖放。没有验证跨标签拖图、触摸拖放、其他浏览器或模型识图效果。

## 立项验收项

| 编号 | 技术结论 | 依据与缺口 |
|---|---|---|
| AC-3bf4cee661b8 | 部分满足 | `applyMaterials`、`holdDirectory`、`restoreMaterials`、`ImageSession.syncFromServerInternal` 已跑通旧稿、回执、并发、持有、恢复与容量。多版本租约的完整交错矩阵和设备性能尚未覆盖 |
| AC-5b7176f3629c | 部分满足 | `MaterialDrawer`、`ReadForAgentInTx`、`agentMaterialEdit`、`RunChanges` 已核对双入口、查新、批量写与交错撤回。同一构造工程已通过两类写入者连续交接，实拍工程的艺术家走查尚未进行 |
| AC-e6c8f816b09b | 满足 D1 所列范围 | `useImageComposer`、`prepareSelection`、`AgentEditInTx`、`pictureRevision`。同时选四项、单次限定调整及随后全图调整。圈外取色、保护背景和生成采用的完整像素对照按 I5/D3 分工另验 |

## 32 项复验结果

表内测试名省略 `Test` 前缀。部分表示列出的路径已验，还有反例或环境没有覆盖。多项独立证据不等于已在同一会话执行所有组合。

| 项 | 结论 | 复验内容与剩余边界 |
|---|---|---|
| 01 | 部分 | `MaterialRoundTrip` 和带图浏览器。老稿无默认目录，开关不迁移。原件与副本分离在首批重放另验 |
| 02 | 通过 | `MaterialRollbackAndConcurrentCreate`、`MaterialRoundTrip`、`MaterialValidationAndEmptyDirectory`。两次首写一成一冲突。同参重放、异参冲突，校验首次基线 |
| 03 | 部分 | 首次撤销保留空单元，整版恢复后无目录。旧键返回原回执，迟到新键冲突在 `*`。两段独立测，未以完整跨页时序合跑 |
| 04 | 部分 | `creative-image-session.test.ts` 检查首读、空增量、缺失回退、画面缓存和完整重置。`creative-image-adjustment.test.ts` 验草稿降级拒绝和原键重试。未组合所有长离线队列 |
| 05 | 部分 | `ImageMaterialsHTTP` 返回 426。旧页可读老版本，关新写后仍可改标题、重开和恢复。混用多代服务二进制未验 |
| 06 | 部分 | `MaterialSelectionScopeAndLeases` 覆盖原页、任务修订和预览两队列。旧页错页未消费首个代次。后台导出、换头、续租、迟到提交尚未全部合测 |
| 07 | 部分 | `MaterialScale`、`MaterialDirectoryHeader` 和 HTTP 验证四个 8K 边界、目录数量和字节上限。1 MiB 总请求沿用原限制，未穷举转义排列 |
| 08 | 部分 | 每档 100 次像素写与 100 次本人撤销。已测持有、时延、读回。缺 SQL 总数、独立锁等待和浏览器峰值 |
| 09 | 部分 | `MaterialBatchFailureAtomic`、`MaterialToolHandoff` 和浏览器。四图一步，同图保位置，原第三项可改选。未串联移除再放回画布节点 |
| 10 | 部分 | `MaterialCardVersionAndAccounts` 和浏览器覆盖同名视图、考据图、换序、两份工程及卡版本。还需助手与手工对同卡逐视角比对 |
| 11 | 核心通过 | `MaterialPersonalUndo`、`MaterialRunReversal`、`MaterialDerivativeAndSourceChange`。同项改后改回仍拒绝剥离。无关第五项和新画面保留 |
| 12 | 核心通过 | `MaterialOwnershipAndPurge`、`MaterialScale`。缺登记阻断回收，最后一个文档清除后释放。每版重复 ID 去重 |
| 13 | 通过 | `MaterialCommitAndGarbageCollection` 观察实库锁等待，去掉来源后已留用图片存活，已回收图不能再加。目录、引用、版本持有、A2、动作和回执注错均整笔回滚。浏览器验证丢回执 |
| 14 | 部分 | `MaterialCardVersionAndAccounts`、`ImageMaterialTwoLocalStores`。跨账号、伪造视图、非图片和撤展示均拒绝。生成用途只做既有媒体包回归 |
| 15 | 本机通过 | `ImageMaterialTwoLocalStores` 断开原位置，同键异图、低清图和错尺寸拒绝，精确版本可取回，撤展示权后保留占位。两处本机存储，不含跨设备同步 |
| 16 | 部分 | `MaterialSampledMaskGuard` 读取旧 R8 再改蒙版，锁内拒绝。未读蒙版的独立换像素保留新蒙版。删除重建和同值保护仍需联合复验 |
| 17 | 部分 | 两张历史回图按固定版本入工程。离线重放 15 帧零差异，手修 759 像素。D1 浏览器另验原生层与蒙版根。完整色彩矩阵和生成候选生命周期另验 |
| 18 | 核心通过 | `creative-image-materials.e2e.mjs` 在旧稿上跨来源多选、失效改选、改文字、移除、真实画笔、直接置入及冷开。其他键盘布局与触控设备待走查 |
| 19 | 部分 | `MaterialToolHandoff`、`MaterialToolAdoptReadCandidate`、`MaterialReadDoesNotGrantNativeEdit`。检索、预览、收录、改名、清说明、查来源、主动替换、移除均核对真实步骤回执。撤回单独经运行决定实测 |
| 20 | 核心通过 | `MaterialCrossWriterHandoff` 在同一实库图像文档执行手工留四项、助手查细节并再收四项、手工另加一项和补画像素。撤回只去助手四项，重做恢复且重复回执不加版。改其中一项后整批受保护。另用浏览器验证手工入口。实拍素材走查待做 |
| 21 | 核心通过 | `MaterialCardVersionAndAccounts` 和浏览器。两个工程不互换版本，卡换序要选具体图。V2 在提交前失效则不自动改用 V3 |
| 22 | 部分 | 开关前后读写及恢复经实库验证，未做部署级服务端与媒体进程分批重启 |
| 23 | 部分 | `creative-image-composer.e2e.mjs`、真实编辑器与 `MaterialToolHandoff`。勾选顺序和附件去重分开，单独移除标记不会清另一项。直接拖入图片走独立正文引用。未同时压测全部重排动作与换页 |
| 24 | 部分 | 库条目消失后，关库的新会话仍能取回工程图片。禁止旧读取跨会话。展示撤权与历史压缩分别验证，未覆盖每种压缩时序 |
| 25 | 部分 | `MaterialRunReversal` 在失效后撤回、重做和回放决定。`MaterialMixedRunDecision` 验证同轮既改目录又改图层属性，整轮撤回保留两类动作明细。恢复条目不恢复图片权限，未走完所有受托代办组合 |
| 26 | 核心通过 | `MaterialDerivativeAndSourceChange` 和浏览器。保留基准，查新只读，换无关图清衍生关系，撤回还原，实际查看和放大 |
| 27 | 部分 | 面板缩略图、助手按指定项取图、无视觉时只给结构均已验。模型辨别两把剑的视觉质量未测 |
| 28 | D1 通过 | `MaterialSelectionScopeAndLeases`、`GetImageSelection`、`ImageSelectionCheckpoint` 及输入框测试。目录变后按原页取快照，单次调整用 R8，下一全图调整不继承，旧持续限制沿用。其余像素效果见 I5/D3 |
| 29 | 核心通过 | 浏览器取块和预览计数、`MaterialA2RollbackAndFingerprint`、`MaterialSelectionScopeAndLeases`。画面待办仍在第 7 版，目录第 8 版未覆盖待办。未逐帧监测 GPU |
| 30 | 通过 | `MaterialRoundTrip`、`MaterialValidationAndEmptyDirectory`、`MaterialToolAdoptReadCandidate`。省略保留，空串清描述，null 拒绝。改名不依赖仍有来源 |
| 31 | 通过 | `MaterialProjectionBudget` 用 4 KiB 投影到最后一项，阻断跨版续读。`MaterialLargeSelectionAndBoundedRead` 通过真实工具一次留用 256 个同图位置，回执为一个动作并能查指定末项 |
| 32 | 通过 | 两个入口均定位零基 2。过滤后第三项仍可操作。`ImageMaterialsHTTP` 对 257 项和 768 KiB 超限返回 413 及实际限制，不捏造出错图片 |

## 容量和代价

`TestMaterialScale` 的四个 8192 × 8192 结构样本，留图前后越界结果一致。满铺 512 边长在 80 层通过、81 层拒绝，256 边长在 20 层通过、21 层拒绝，均为 40,960 槽。稀疏样本 512 层通过、513 层拒绝。中文长名样本原生 523,496 字节，456 层通过、457 层拒绝。目录引用另计 87 字节。验证了新增素材后换像素面和整份恢复。此处没有渲染 8K 成片。

以下为同一台机器同一轮实库样本。每组使用 200 汉字同名，独立 ID，交替替换两个 256 × 256 像素根共 100 次，再按真实来源动作倒序撤销 100 次。计时含事务，不含输入到 GPU 显示或整图上传。读回列包含工具中的完整与局部校验，空目录对照只需全读。最后一列是收录后、全部写入后以及全部撤销后三个时点的累计图片引用行数。

| 项数 / 不同图片 | 整批新增 ms | 写入 p50 / p95 ms | 撤销 p50 / p95 ms | 读回 ms | 引用行 |
|---|---:|---:|---:|---:|---:|
| 0 / 0 | 无 | 8.55 / 8.95 | 17.30 / 19.37 | 3.50 | 0 |
| 1 / 1 | 16.32 | 9.34 / 9.89 | 17.95 / 19.58 | 7.99 | 1 → 101 → 201 |
| 16 / 1 | 19.91 | 9.37 / 10.15 | 17.76 / 20.47 | 8.60 | 1 → 101 → 201 |
| 16 / 16 | 112.77 | 9.51 / 10.21 | 18.55 / 20.44 | 9.19 | 16 → 1,616 → 3,216 |
| 64 / 1 | 34.02 | 9.61 / 13.71 | 18.64 / 20.50 | 16.38 | 1 → 101 → 201 |
| 64 / 64 | 424.40 | 10.15 / 10.91 | 19.40 / 21.49 | 12.29 | 64 → 6,464 → 12,864 |
| 256 / 1 | 84.89 | 9.98 / 10.58 | 19.01 / 21.16 | 29.99 | 1 → 101 → 201 |
| 256 / 256 | 1,732.78 | 11.58 / 12.51 | 21.03 / 23.45 | 28.15 | 256 → 25,856 → 51,456 |

极限组只有一个目录正文，100 笔后引用行 `pg_column_size` 合计 3,361,277 字节，未计索引、WAL 或其他历史行。保留既有逐版持有为唯一回收依据。批量留用与历史成本需要在典型素材量和慢设备上再测，当前数据不设上线阈值。

## 迁移、调用范围与技术核对

- `0104` 保持 I5 选区认领和终态事件。`0105` 只增加目录版本、逐版持有、查询索引和助手素材读取证据。`TestMaterialDirectoryRollback` 实测空库降级再升级，存在空历史目录时拒绝降级。已有素材或读取凭据时只关写，保留兼容读端并向前修复。不要在已有数据的库上试运行回滚。
- 账户创作写锁在文档头和内容核对之前。`materialCommand.update` 保留原选择位置并按图片 ID 顺序检查，`checkMaterialOrigin` 核实持有、账号、媒体类型、卡版和视图。`guardMaterialUndo`、`reverseMaterialAction` 比较原动作两端和中间证据。两类回收和写入的竞态实验采用隔离库。并发、原子回滚和撤回五项连续六轮共 30 项次通过。
- `PrepareAgentContextInTx` 只绑定发送对象，`materialContext` 核实当前画布和原文档。`materialAccessInTx` 需要同一运行中先前已成功交付的读取，`priorImageRead` 排除素材投影。`admitImageDispatchInTx`、`imagePreviewReadableInTx` 重查文档、外发条件和当前条目。未收录的库候选不能借勾选绕过库检索范围。显式委托的保存动作无需把图片发给模型。
- `CheckCreativeTextReferences` 在既有回收屏障内检查目录版本、修订和实际内容持有。缺失历史登记时停止回收。恢复可保留失效 ID，但媒体读取仍单独判断当前展示用途。没有新的公共素材服务、生成器或收费入口。
- `lti verify` 检查到计划外文件 `backend/internal/shootplanning/httpcontract/api.gen.go`。该生成包共用 OpenAPI 的 `ErrorDetails`，因新增单项错误序号而更新类型和转换方法。没有修改拍摄规划业务逻辑。其余挂载点均有实现。未修改设计绑定、技术选型或创作流程。
- 行为规格有两条新增和一条修改。修改条目以主检出 I5 的“与助手共用编辑工具”全文为基准，保留其他图像操作场景。开关、界面、类型与工具的对应关系见[交接表](integration.md)。全局契约的共同章节和 I5 在合入前仍需串行核对，不将实施分支目标直接写成已交付能力。

主检出图索引为 `2026-12-22T01:51:00Z`，未包含工作树新增代码。核对 `search_graph` 的同名符号、`trace_path` 入向一跳及 `check_index_coverage` 后，以工作树文件、实际注册和回归复核新增路径、动态分派与遗漏。下表按路径列受影响的调用方，不把索引没有返回的边视作不存在。

| 入口 | 直接调用或转接 | 验证 |
|---|---|---|
| `CommandInTx`、`imageType.Touched/View/AfterPersist` | 文档命令、图像助手 `agentBatch.commit`、运行逆操作、旧版读取、手工保存。其他类型不产生目录 | 文档、图像、HTTP 和画布包，真实写入和故障注入 |
| `AgentSelectionInTx`、`ReadForAgentInTx`、`AgentEditInTx` | `pageJob.readSelection`、`runtimeHandler.readImageDocument/editImageDocument`、等待任务的 `finish` | 助手测试和 I5 原页租约 |
| `RecordAgentReadInTx`、`schemaForCheckpoint` | `publishResultInTx`、`imageDocumentTool.Info` | 真实工具步骤、跨运行拒绝和旧检查点 |
| `ClaimImageJob`、`ClaimImagePreview` | `ClaimPage` 内两套 SQL 认领 | `MaterialSelectionScopeAndLeases`，旧页和错误会话均未占用首代 |
| `CheckCreativeTextReferences` | `scanGarbage`、`resetStaleImports`、`deleteUnheldRevisions`、`markUnheldBlobs`、`deleteDueBlobs` | 媒体、存储、缺持有、双位置与并发回收 |
| `imageCommandReader`、`applyUnitViewPatch`、`useImageComposer` | `commandImageDocument`、`prepareLocal`、`pump`、草稿恢复、`syncFromServerInternal`、`ImageEditor` 和 `AgentPanel` | 前端全量、真实编辑器、助手输入框 |
| `startImageDrag`、`imageDropTarget` | 素材列表、详情、大图、置入对话框、工作区资产库 → `ImageEditor`、`LayerDock`、`AgentPanel` | 同页短期拖放、实际落点、取消、窄屏和草稿引用 |
| `placeImage`、`placementTransform` | 置入按钮与拖放 → 既有原图读取、变换、`placementOps` 和本人历史 | 空稿首层、旧稿独立顶层、撤销重做与冷开 |
| `agentReferences`、`freezeComposerSubmission` | 提示词编辑器、本机草稿恢复、排队和消息序列化 | 同图异名、命名引用的移除与文字撤销、模型能力和拒绝恢复 |

## 复跑方法

从本工作树根目录执行，按段串行。测试数据库是 `storetest` 的临时库。测试镜像和前端依赖需已安装。图像目录不需要模型密钥。

```sh
make generate-check
make test-frontend
(cd frontend && node_modules/.bin/tsc -b --pretty false && npm run lint)
(cd backend && go build ./... && golangci-lint run ./...)
make lint-go-complexity PKG=./...

(cd backend && go test -p=1 -parallel=2 -count=1 ./internal/platform/store ./internal/creativemedia ./internal/creativelibrary ./internal/creativecanvas)
(cd backend && go test -p=1 -parallel=2 -count=1 ./internal/creativecontent ./internal/creativedocument ./internal/creativeimagedoc ./internal/creativeagent ./internal/platform/httpapi ./internal/shootplanning/httpcontract)
(cd backend && go test -p=1 -parallel=1 -count=6 -run '^TestMaterial(CommitAndGarbageCollection|RollbackAndConcurrentCreate|A2RollbackAndFingerprint|PersonalUndo|RunReversal)$' ./internal/creativeimagedoc)
(cd backend && D1_IMAGE_STRESS=1 go test -p=1 -parallel=1 -count=1 -run '^TestMaterial(Scale|Sampled|Projection)' -v ./internal/creativeimagedoc)
(cd frontend && node --experimental-transform-types scripts/creative-image-composer.e2e.mjs)
(cd backend && D1_IMAGE_BROWSER=1 go test -p=1 -parallel=1 -count=1 -run '^TestImageMaterialsHTTP$' -v ./internal/platform/httpapi)
```

最后一个命令默认用空稿和自制道具。要加入展台、共享蒙版、真实手修工具、媒体队列和两张固定回图，先按[首批离线复验](../../../discovery/research/m0-0-batch1/README.md)用 `--originals var/m00/p1` 重放。本机结果目录是 `var/m00/replay-bvk8gww5`，复跑时使用当次生成的目录。没有这两张原图时运行空稿分支即可，不能记为固定回图通过。

```sh
sample="$PWD/var/m00/replay-bvk8gww5"
shots="$PWD/var/m00/d1"
(cd backend && D1_SAMPLE="$sample" D1_SCREENSHOTS="$shots" D1_IMAGE_BROWSER=1 go test -p=1 -parallel=1 -count=1 -run '^TestImageMaterialsHTTP$' -v ./internal/platform/httpapi)
```

本机日志和截图只保留在忽略目录 `var/m00/d1`，不依赖远程测试账号。本轮先跑了 90 个相关单测，随后 `lti verify cg-composite-d1 --run` 的四项检查均通过，其中前端 1,906 项全部通过，无跳过，类型检查通过。已有的 lint 警告仍在。Go 构建、静态分析、复杂度与生成物一致性通过。存储、媒体、资产库、画布、内容、文档、图像、助手和 HTTP 包均有实测。拍摄规划生成包只编译，无独立测试。首批重放的 15 帧 RGBA 差异均为零，预制回图手修结果与单次蒙版计算相同。以上不含合并、发布、实际计费或人工艺术验收。

## 双路实施复审的修复复验

本节按[连续操作复验](../../../verification/m0-0-d1.md#实施复审的连续操作复验)重新检查 `7017e724` 后的工作树。原 01–32 记录保留初次测试范围，遇到相同交错操作以本节结果为准。测试使用隔离 PostgreSQL，助手执行受控工具序列。浏览器覆盖真实编辑器和队列，消息端点使用本地模拟响应。

| 项目 | 如何复验 | 判据和覆盖范围 |
|---|---|---|
| R01 | `TestMaterialRetirePreview` | 原资产删除后，助手仍能看已留用图。替换或移除后写入 v4，下一步不发失去依据的旧图，运行成功 |
| R02 | `TestMaterialSelectionScopeAndLeases/ordered`、`TestReferenceActivationAndReset`、输入框浏览器脚本 | 全图填充在显式载入之前。参考根与初始活动范围分开，检查实际任务载入和撤销。持续限改走旧复验 |
| R03 | `creative-image-composer.e2e.mjs` | 排队消息保留原先移除标记的取舍。模拟 422 后恢复再发，核对实际请求没有选区和素材字段 |
| R04 | `creative-image-session.test.ts` 的两项回执测试 | 真实会话与内存传输模拟 v3 已保存但断网，或网络尚未返回时移动，v4 移动仍在栈顶。已撤销的移动可重做。另验素材撤销、重做的迟到回执。实库浏览器仍按原键核对 |
| R05 | 输入框浏览器脚本 | 模拟先写入两张中的第一张，按钮和下一条消息均只保留第二张 |
| R06 | `TestMaterialDifferentSelectionAfterRevert` | 撤回甲后不同来源的乙可一次写入。甲仅改候选 ID 或名称两侧留白 仍不可重放 |
| R07 | `TestMaterialSampledStroke`、`TestLegacyColourIndependentUndo`、`TestIndependentStrokeBetweenWritesInSameRun` | [固定色值复验](#固定色值复验)取代本项原判据。两次助手改色间的独立手修不会随整批撤回，也不阻断整批撤回。真正重叠的写入照常保护 |
| R08 | `TestMaterialRenameAfterBrush`、选区测试的 `beforeStage`、`beforeAdopt`、`pictureChanged` 和输入框浏览器脚本 | 仅目录变版时原页轮廓可用，真正换像素时拒绝。已有目录在手工画笔落下后仍可改名 |
| R09 | 选区测试的 `paint`、`TestMaterialCheckpointCompatibility`、`TestImageSelectionCheckpoint` | 调整后独立绘画任务可领取且无无关蒙版。新旧工具摘要可辨识。未评估模型自主选择工具的质量 |
| R10 | `TestMaterialPlaceFromDetail` | 列表摘要不足以置入。读详情和图层后实际认领任务，提交受控像素面并验证图层写入。移除所读条目时同版的其他项不代替它。独立浏览器验证手工置入的原图读取和变换 |
| R11 | `TestMaterialCardOnlyDerivative` | 删除独立图片资产后，裸 ID 被拒，真实卡视图可采用，原来源和衍生基准保留 |
| R12 | `creative-image-materials.e2e.mjs` | 1024 × 840 编辑描述，引用后返回仍显示原输入和保存按钮，文档未改 |
| R13 | 同上 | 真实双图并看，验证 100% 的实际显示宽度乘设备像素比等于各自原图宽度。另用浏览器内 8192 × 4608 的合成矢量样本确认 100% 可滚动及适应窗口切换，只验布局，未渲染 8K 工程 |
| R14 | 两个浏览器脚本 | 置入窗口与工程抽屉均可访问第二页，真实卡视角可置入并取消。没有创建额外条目 |

### 影响范围和结论

- 旧稿与留用的核心用例满足。文档命令和 `materialCommand.update` 共用实际来源校验，`agentMaterialEdit` 从本轮已交付的读取核对目录。旧稿的容量、持有及跨设备边界仍见原 01–17。
- 手工和助手交接的复审用例满足。`MaterialDrawer` 和 `PlaceImageDialog` 共用 `useMaterialCandidates`。`AgentPanel` 恢复原消息取舍，`OwnUndoStack` 在原位置结算迟到回执。`agentBatch.commit` 按解析后的输入和动作核对撤回记录，`runPlan.checkDependencies` 保留实际画面保护。
- I5 交接的 D1 子集满足。`prepareSelection`、`CreateEditInput`、`pageJob.adopt` 按可证实的画面版本处理，`preparePageOps` 和页面执行器区分被动参考与已激活选区。正式合入需在 I5 定稿后重核。D3 的整套像素范围验证仍另验。
- 技术契约和行为规格已补充，复用现有数据表、命令、检查点和预览权限。没有新增迁移或公共任务路由。图索引只含主检出，沿用上文的调用方复核并直接检查工作树新增实现。既有生成包的计划外路径及理由不变。
- 全部结论仅适用于本轮复审反例。没有用付费模型、创作者私人照片、真实慢设备或多版本后端混跑来验证。延迟与峰值未重新测量，不作为性能签收。未代替人工创作验收、I5 合入或发布放行。

### 本轮复跑命令

在工作树根目录执行。完整 Go 检查在前，独立复核发现的问题修正后再跑相关包用例、构建、静态分析、类型和生成物一致性。图像编辑器浏览器两条分支继续沿用上面的命令，带图时使用离线样本目录。脚本中的拒绝、冲突、丢回执均为预期输入。

```sh
make check-go GOTEST_P=2
(cd backend && go test -p=1 -parallel=2 -count=1 -run '^(TestMaterial|TestGetImageSelection|TestSampledStroke|TestReferenceActivationAndReset|TestImageSelectionCheckpoint|TestResolution)' ./internal/creativeimagedoc ./internal/creativeagent)
(cd frontend && node --experimental-transform-types --test --test-name-pattern='素材|助手等待' scripts/creative-image-session.test.ts)
(cd frontend && node --experimental-transform-types scripts/creative-image-composer.e2e.mjs)
lti verify cg-composite-d1 --run --json
```

本轮本地检查记录中，全仓 Go 检查覆盖 62 个有测试的包。独立只读复核后，当时补了同轮两次写入之间的取色保护、名称首尾空白和请求尚未返回时的历史定位。取色部分已由下节取代。定向实库测试、空稿与手修旧稿的浏览器复跑均通过。输入框脚本还通过真实页面执行器读取 R8 并撤销显式载入。前端 1,908 项测试全部通过，类型检查和生成物一致性通过。第一次综合复核报告了 Go 接收器形式混用，已将选择历史辅助逻辑改成普通函数，相关静态检查及测试通过。最新综合检查的退出码与代码摘要由 LTI 记录。

## 固定色值复验

2026-12-22，在 `43292d45` 基础上复验。对应 [R07](../../../verification/m0-0-d1.md#取色与独立手修) 与 [I5 接入契约](integration.md#固定色值与旧笔迹)。只使用程序样本和隔离环境。

| 实测 | 观察到的结果 |
|---|---|
| Chrome 生产包，`I3_CONTINUITY=eyedropper`、`I3_SELECT=1` | 在两块交界做 101 × 101 平均取色、按住拖动、取消、延迟 GPU 回读和 Alt 临时取色。选区外对照像素不变，取到的 `#39766d` 与底片原始字节逐通道相差不超过 1。新层画两处后，从黑色拖到透明处松开保留白色，X 与 D 工作正常，文档仍是第 6 版 |
| `creative-image-parity.e2e.mjs`、图像笔迹、草稿、画笔和会话测试 | Chrome WebGPU 和 OPFS 中，蒙版吸管只返回白色，取色不增加待保存项。取色和手选同色的蒙版擦除均保留有效覆盖，日志无取色版本。124 项定向测试通过，含不同颜色合并保存与逐笔撤回、旧草稿有无输入凭据两条恢复路径 |
| `creative-image-composer.e2e.mjs` | 真实页面执行器与 Worker 从原图和灰度蒙版分别读出 `#5a5a5a` 和 `#ffffff`，两次写入列表均为空。被动参考未成为工具选区。显式载入、撤销、队列恢复与目录更新继续通过 |
| `TestLegacyColourIndependentUndo`、`TestImageSelectionInputHTTP` | PostgreSQL 中模拟旧记录已带取色版，旧暂存重试命中同一输入。助手改甲后落笔乙，撤回、重做甲，逐次比对两层不可变像素根。通过 HTTP 发送旧参数仍可绑定笔迹，新记录保留真实读取版本，旧列为空 |
| `TestPageEditFixedColourContext`、`TestPageEditCompositeSampleReads`、`TestPageEditReadsSurviveCompilation` | 像素层、组、调整层、蒙版和合成取色不扩大同批独立写入的检查。只选中甲作为工具上下文也不扩大乙的写入条件。未读图层仍拒绝。取色同时载入蒙版再填充，立即执行与回放均保留实际蒙版读取 |
| `TestIndependentStrokeBetweenWritesInSameRun`、`TestMaterialSampledStroke`、`TestResolutionWindow` | 独立手修不拦成组撤回，素材目录与笔迹可以分别修改。真实的跨层输入、同面保护、祖先变化、整版恢复和历史断档仍拦截 |

**复验边界。** 生产包由本机隔离预览服务提供，浏览器脚本用受控 HTTP 和真实分块像素。旧脚本仍断言空稿无助手入口、缺少笔迹暂存路由，已按 I5 补齐并检查请求不含取色来源。旧草稿恢复使用内存夹具，旧数据库行由测试写入。仅保留兼容入口和原有空列，不做表迁移。旧助手操作混合保存且无法分辨用途的读取集合没有批量改写。原 I5 详细设计和任务日志为结项快照，合入采用本次交接说明。

**相邻能力排查。** 工程素材换版与已置入像素分开。复用同一媒体不改变取色结果。连通填充、用于生成选区的蒙版与自由变换保留所需输入。图层复制和选区拷贝仍有 I5 的读取与结构恢复检查，移动后另画轮廓光仍会要求核对位置。它们涉及实际内容或层级变化。本轮没有据此取消整类保护，也没有为推断视觉关系加新机制。

**后端复跑。** `make check-go GOTEST_P=3` 的构建、静态检查、复杂度检查通过，61 个测试包通过。唯一失败的 `creativelibrary` 在运行用例前等待 PostgreSQL 容器端口时收到 Docker 超时。随后单包 `go test ./internal/creativelibrary/ -count=1` 连续三次通过。工具选层收敛后，`make check-go GOTEST_P=1 PKG="./internal/creativeimagedoc ./internal/creativelibrary"` 和助手的图像任务、蒙版回放、选区及目录定向测试通过。全仓命令首轮失败记录保留，不作整轮重跑通过的结论。

**复跑入口。** 工作树内 `make generate` 后运行 `lti verify cg-composite-d1 --run --json`。前端目录运行 `npm run build` 和 `node scripts/creative-image-parity.e2e.mjs`，助手脚本用上节的命令。把 `CREATIVE_EDITOR_URL` 指到本机隔离的生产包预览服务，设置 `I1_IMPORT_ONLY=1 I3_BRUSH=1`，分别加上 `I3_CONTINUITY=eyedropper` 和 `I3_SELECT=1` 运行 `node --experimental-transform-types scripts/creative-image.e2e.mjs`。本轮 1,908 项前端测试、类型检查、生产构建、后端构建与静态分析、生成物核验通过。前端保留存量 lint 和包体警告。自动化复验不代替创作者签收。

**范围核对。** 在图像编辑器和合成产品都需要解释同一行为，因此在挂载点之外同步了 ADR-011（平台职责）、VFX `decisions.md`（产品决策）和 `vision-and-architecture.md`（DAG 边界）。原有拍摄规划生成文件仍按上文的共享协议生成，本次未再改变。主检出 I5 联调清单的 50 个文件与接入时摘要一致。本轮没有改动主检出或已批准的父级契约。

## 2026-12-22 · D1 交付复核

本次按负责人确认的范围验收旧稿、工程素材、手工与助手交接、I5 选区。代码基线 `6e8fc01a`。交付保留开发开关。三项验收结论以本节为准，前面的逐场景记录保留测试条件和未覆盖组合。M0-0 整体和上线仍须另验。

| 验收项 | 交付结论与依据 |
| --- | --- |
| AC-3bf4cee661b8 · 旧稿 | 核心满足。文档命令和目录持有见 01–17。实库旧稿重开、批量收录、历史恢复与独立笔迹见 `TestImageMaterialsHTTP`、`TestMaterialRoundTrip`、`TestMaterialPersonalUndo`。另开压力开关复跑四组 8K 容量边界和 0–256 项写入、撤回。 |
| AC-5b7176f3629c · 交叉编辑 | 核心满足。面板、工具和运行补偿见 18–27、R01–R14。`TestMaterialCrossWriterHandoff`、`TestMaterialDerivativeAndSourceChange`、`TestMaterialRunReversal` 核对真实交接、查新、主动采用及冲突时整批保留。 |
| AC-e6c8f816b09b · 选区 | D1 范围满足。见 28–32。`TestGetImageSelection` 检查实际模型请求，曾因旧指令默认限改而失败，纠正指令后通过。`TestMaterialSelectionScopeAndLeases` 核验同版取回、目录前进、画面变化、限定与独立绘画。旧任务的持续限制照旧。 |

**技术检查。** 14 项任务完成，设计挂载点均有改动。额外路径为平台职责 ADR-011、套件两份产品文档及共享错误字段生成的拍摄规划契约，理由见前文。沿用父级两项交付契约与三项图像行为增量。迁移与回滚、权限边界、并发与持有、调用方、容量数据见上文同名用例和[接入说明](integration.md)。`0104` 复用选区队列，`0105` 增加目录和持有，已有数据时关新写并保留兼容读取。

**实验边界。** 后续图像助手实验保留在独立工作树，不随此次交付合入。全图与局部回看空转仍未解决。工具发现与视觉上下文专项须按 `agent-tool-discovery` 的连续性用例另验，不能用本次脚本选工具的结果代替真实模型效果。

**补验安排。** CG 合成负责人在 M0-0 放行前按 01–32 未覆盖项补齐实拍创作、设备性能与峰值、多页离线交错及多版本混跑。图像编辑器与合成共同复核旧页、租约、后台任务和升级回退。模型自主选图和实际创作质量另验，付费前另行确认。失败项继续保留开发开关，阻塞相应放行，重现并修复后再验。

**本轮复跑。** `lti verify cg-composite-d1 --run` 的构建、静态检查、前端 1,908 项用例及生成物一致性四项通过。四个相关 Go 包定向执行 37 项，默认跳过的 `TestMaterialScale` 另以 `D1_IMAGE_STRESS=1` 通过。修正选区提示后复跑助手相关 18 项。隔离 PostgreSQL、Chrome 和历史测试样本复跑带图版 `TestImageMaterialsHTTP` 与 `creative-image-composer.e2e.mjs` 通过，含置入、重开、原图像素、正文引用与队列恢复。未调用付费模型。运行中服务仍使用实验工作树，不能据其行为判断交付版本。
