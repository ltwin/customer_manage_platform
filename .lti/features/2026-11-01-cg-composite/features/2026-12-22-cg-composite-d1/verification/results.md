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
