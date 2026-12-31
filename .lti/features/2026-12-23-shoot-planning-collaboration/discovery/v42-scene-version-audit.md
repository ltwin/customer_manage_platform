# V42 架构检查 · 一个场景文档下的多条编辑历史

2026-12-31 · [创作约定](brainstorm.md#v42-场景分支与摄影分镜) · [实施与验收](v42-tasks.md) · 基线 `codex/shoot-planning-v7@c7e2baaa`

**结论**　保留现有主世界的读写协议。先在同一文档下让两条有独立历史的分支读写同一个物件，通过交错撤销、资源存活和旧客户端隔离测试，再接分镜条。直接给时间线标记加一个历史版本号只能解决回读，无法安全地继续编辑。

**最先验证的三件事**　同一物件在两镜的编辑能否各自撤销，原拍资源在主世界删除后能否继续读取，后台任务晚到时会不会写进摄影师刚切入的另一镜。任意一项失败都不能开放分支写入。

本次沿保存、读取、撤销、恢复、素材保留、助手作业和成果回看核对源码与迁移定义。主检出的图索引生成于 2026-12-30T10:31:58Z，状态为 stale，覆盖检查报告 `.worktrees` 被排除。图用于定位，下面的行号和行为均按本工作树复核。V41 操作记录来自[前次验收](v41-tasks.md)。本轮做了源码核对和文内算例，未做数据库迁移、运行时并发或渲染验收。以下表名和字段分为现状与建议，不能直接当成已上线接口。

## 1. 现有版本究竟保存了什么

| 对象 | 本次核对到的行为 | 对分镜的含义 |
|---|---|---|
| 文档头 | [0040](../../../../backend/internal/platform/store/migrations/0040_creative_canvas_commands.up.sql#L85) 的 `creative_documents` 每个文档一个当前修订和内容 ID。[0072](../../../../backend/internal/platform/store/migrations/0072_creative_document_foundation.up.sql#L11) 以账号、文档、修订号唯一标识历史行，另存单元版本、操作者、run、恢复来源和关联引用。 | 一个文档只有一个可推进的头。`restored_from` 只解释恢复动作，不能用作每次写入的父版本。 |
| 场景内容 | [encodeScene](../../../../backend/internal/creativescene/model.go#L560) 写环境、渲染、完整时间线、动画和物件，提取模型、图片、HDRI 的修订引用。[WriteDocumentAndRetain](../../../../backend/internal/creativecontent/content.go#L243) 调用 [write](../../../../backend/internal/creativecontent/content.go#L306) 写新内容修订。 | 已有按版本读取的完整场景。分支创建可复用不可变内容 ID，后续编辑仍写完整场景 JSON。当前没有按对象增量写入的成本保证。 |
| 内容修订 | [0038](../../../../backend/internal/platform/store/migrations/0038_creative_text_canvas.up.sql#L29) 的 `creative_content_revisions.id` 定位具体内容。`sequence` 属于对应 content。场景文档的 `revision` 属于文档历史。 | 不能用内容序号代替场景版本号。同一个内容可服务多个起点，各自的操作者、时间和来源不同。 |
| 单元版本 | [sceneType.Units](../../../../backend/internal/creativescene/type.go#L66) 定义环境、渲染、物件集合、时间线、各物件位置与内容单元。文档另有 meta。[checkExpected](../../../../backend/internal/creativedocument/command.go#L278) 按实际触及单元检查并发。 | 同一个物件 ID 在两镜中是正常情况。冲突判断必须先选定分支，再比较单元版本。保留同一分支中无关操作并发的能力。 |
| 历史记录 | [ReadRevision](../../../../backend/internal/creativedocument/history.go#L140) 支持完整和指定单元视图。[loadInSnapshot](../../../../backend/internal/creativedocument/document.go#L175) 读取旧内容和引用，历史值放在 `Current.Revision / Content / UnitRevs`，嵌入的 `Current.Document` 仍来自头。 | 可用于预览。把历史 Current 直接交给旧写入流程，会让版本检查和写入目标指向错误的头。 |
| 画布与会话 | [attachDocument](../../../../backend/internal/creativecanvas/graph_commands.go#L564) 将节点关联到文档。[文档对话](../../../../backend/internal/creativedocument/conversation.go#L33) 按文档与画布定位。[CreateCopyInTx](../../../../backend/internal/creativedocument/document.go#L245) 会生成另一个文档 ID。 | 保留文档、节点、对话入口。每拍一镜都调用 CreateCopyInTx 会增加另一份文档的列表、回收站和权限管理负担。 |

### 一次人工保存

1. [commandScene](../../../../frontend/src/creative-scene/api.ts#L55) 发送操作 ID、创建时间与批次。[CommandAs](../../../../backend/internal/creativedocument/command.go#L122) 使用 [creativeops.Executor](../../../../backend/internal/platform/creativeops/executor.go#L28)，在账号事务中锁操作、查幂等回执、校验能力后执行。当前回执保留期见 [retention](../../../../backend/internal/platform/creativeops/executor.go#L15)，它不决定历史版本保留期。
2. [commandInTx](../../../../backend/internal/creativedocument/command.go#L190) 锁文档头、拒绝回收站写入，读当前内容，分配 `head.Revision + 1`。[planBatch](../../../../backend/internal/creativedocument/command.go#L308) 用类型接口确定触及单元，再执行 [sceneType.Apply](../../../../backend/internal/creativescene/type.go#L107) 的场景、层级、骨骼、跟踪和素材检查。新增分支不能绕过这些校验。
3. [persist](../../../../backend/internal/creativedocument/command.go#L504) 校验引用和大小，更新单元版本，登记内容、历史与引用，执行持久化钩子，最后推进 `creative_documents`。现有[上限](../../../../backend/internal/creativedocument/document.go#L36)含 512 KiB 快照检查及 4096 单元。把 N 个完整分镜塞进场景 JSON 会反复放大每次写入，挤占原场景容量。
4. [planRestore](../../../../backend/internal/creativedocument/command.go#L373) 严格检查当前修订并追加一次整份恢复，重置所有单元。[planRestoreUnits](../../../../backend/internal/creativedocument/command.go#L398) 按单元取回旧值，[restoreUnits](../../../../backend/internal/creativescene/restore.go#L101) 也会处理动画通道。两者都会推进被编辑的头。**点开分镜必须是只读定位，禁止借恢复命令切镜。**

## 2. 最容易串镜的路径

下表中的风险指直接给 V41 增加分支时会发生的失配。V41 尚无多分支运行时。

| 优先级与路径 | 现状证据 | 需要改变的行为 |
|---|---|---|
| P0 · 保存与恢复 | [锁与读](../../../../backend/internal/creativedocument/document.go#L109)、[批次提交](../../../../backend/internal/creativedocument/command.go#L241)、[事务内助手入口](../../../../backend/internal/creativedocument/intx.go#L16) 默认使用文档头。 | 读、写、恢复、重试、幂等摘要都绑定目标。旧接口只认主世界，错误或失效的分支必须拒绝，不能回落到主世界。 |
| P0 · 人工撤销 | [sync.ts](../../../../frontend/src/creative-scene/state/sync.ts#L499) 依据版本连续性决定原地套用回执或重读。[UndoStack](../../../../frontend/src/creative-scene/state/undo.ts#L365) 存 `r - 1` 作前态，[submit](../../../../frontend/src/creative-scene/state/undo.ts#L460) 据此恢复单元。 | 用服务端确认的本分支前态。历史、延迟撤销、待发队列、冲突和重做均按分支隔离。 |
| P0 · 助手撤回 | [RunRevisions / History](../../../../backend/internal/creativedocument/intx.go#L122) 按文档和 run 读行。[runChangesFor](../../../../backend/internal/creativescene/run_changes.go#L105)、[分组](../../../../backend/internal/creativescene/run_changes.go#L257)和[层级回放](../../../../backend/internal/creativescene/run_changes.go#L354) 都使用相邻修订。[agentRevertInTx](../../../../backend/internal/creativescene/agent.go#L1490) 查当前头及上轮写入。 | 限定 run 和目标分支，同一运行触及多镜时按镜列出。保留后来人工写入、整份恢复、层级冲突保护。助手撤回不能进入 Ctrl/Cmd+Z。 |
| P0 · 资源寿命 | [write 最后校验](../../../../backend/internal/creativecontent/content.go#L439)要求同步建立有效持有关系。[LiveOwnerCondition](../../../../backend/internal/creativereference/projection.go#L46) 包含文档头、历史、关联引用和内容间引用。[媒体回收](../../../../backend/internal/creativemedia/gc.go#L62)按持有关系判断，删除前[加锁复查](../../../../backend/internal/creativemedia/gc.go#L192)。 | 若新增表不登记为持有方，新内容可能当场触发 `ErrMissingRoot`，模型等也可能在最后一个旧持有方消失后被回收。必须先接持有和清理，再开放写入。 |
| P0 · 前端会话 | [openScene](../../../../frontend/src/creative-scene/session.ts#L31)、[sessionFor](../../../../frontend/src/creative-scene/state/sync.ts#L1015) 以 documentID 复用会话，视图卸载后队列仍可能运行。[viewKey](../../../../frontend/src/creative-scene/viewState.ts#L53) 用账号和文档，[SceneEditor](../../../../frontend/src/creative-scene/SceneEditor.tsx#L368) 依文档建工作帧、选择、历史。 | 会话键加账号登录代次、文档与分支。旧响应只能更新发起方，预览、焦点、骨骼、选择、机位、助手上下文随分支切换。切工具布局不换会话。 |
| P0 · 异步任务 | [请求生成](../../../../backend/internal/creativescene/jobs.go#L971)、[领取](../../../../backend/internal/platform/store/creative_scene_jobs.go#L84)、[页面执行](../../../../frontend/src/creative-scene/host/pageExecutor.ts#L35)、[取景](../../../../frontend/src/creative-scene/host/render.ts#L110)、[烘焙回写](../../../../backend/internal/creativescene/jobs_complete.go#L333) 依赖文档 ID 与当前读。[姿态求解](../../../../backend/internal/creativescene/jobs_pose.go#L888) 已冻结修订并[检查依赖漂移](../../../../backend/internal/creativescene/jobs_pose.go#L1888)。 | 领取只说明谁执行，任务创建时即冻结目标和输入。渲染严格读固定版本，写入任务复核该分支依赖。保留令牌、租约、工具调用去重及求解冲突逻辑。 |
| P1 · 导出与来源 | [前端整组导出](../../../../frontend/src/creative-scene/host/exportShots.ts#L166)、[后端放置](../../../../backend/internal/creativescene/exports.go#L193) 按一份 scene_revision 处理多镜。[based_on](../../../../backend/internal/creativecanvas/scene_exports.go#L50) 存文档、版本、标记、机位、帧与指纹。[新鲜度检查](../../../../backend/internal/creativescene/fingerprint.go#L279) 按文档和帧复用求值。 | 同帧、同机位、同修订数字也可能属于不同镜。新增逐镜来源清单和对应缓存键，保留整批原子放置。主世界修改不能令无关分镜的导出误报过期。 |
| P1 · 助手与 Skill | [输入快照](../../../../backend/internal/creativeagent/inputs.go#L688) 按文档聚合，[摄影上下文](../../../../frontend/src/shootphoto/useStudioFocus.ts#L55) 传 marker、帧和机位。[compose_shots](../../../../backend/internal/creativeagent/series_demo.go#L199)、[调灯](../../../../backend/internal/creativeagent/photography_demo.go#L195)及[常规编辑](../../../../backend/internal/creativescene/agent.go#L1289)分别取当前头。 | 对话记录可以共享，任务目标必须冻结。既要改正式工具，也要排查 demo 专用工具、直接事务调用和恢复运行。缺少分支支持的写工具在分镜内明确不可用。 |
| P1 · 策划与收藏 | [策划来源](../../../../frontend/src/shootplan/sources.ts#L7) 已区分最新与采用版本，[历史读取](../../../../frontend/src/shootdemo/data.ts#L104) 仍经 marker 求值。[选片台](../../../../frontend/src/shootdirector/data.ts#L57) 以文档和 marker 组键，[生成前核对](../../../../frontend/src/shootdirector/data.ts#L230) 取文档最新版本。[收藏](../../../../frontend/src/shootpose/Save.tsx#L47) 和[姿态架转入](../../../../frontend/src/shootphoto/Transfer.tsx#L148)也依赖 marker。 | 保留实时引用与固定采用的区别。采用、收藏、预演图与生成必须指向分镜的确切版本。姿态架可以送入指定工作对象或另拍一镜。不能默认把所有镜的完整内容并行载入。 |

### 可复核的反例

在一张全局递增表中插入主世界 R3 至 R6。01 从 R3 拍下，02 从 R6 拍下。假设 01 改灯得到全局 R7。此时直接沿用 `r - 1`，撤销将读 R6，拿到主世界的 80，而 01 的真实前态是 50。同样的错误会影响助手判断“其他人是否又改过”。

下列纯 JavaScript 算例已执行，输出 `80 50 [80,50,80]`。数组依次为主世界、01 和 02 的灯光值。它只验证版本寻址的反例，不调用仓库的撤销栈。正式撤销仍应追加新版本，不倒退已发出的修订号。

```js
const rows = [
  { n: 3, branch: 'main', lamp: 50 },
  { n: 4, branch: 'main', lamp: 60 },
  { n: 5, branch: 'main', lamp: 70 },
  { n: 6, branch: 'main', lamp: 80 },
  { n: 7, branch: '01', lamp: 90, source: 3 }
]
const edit = rows.at(-1)
const linear = rows.find(v => v.n === edit.n - 1)
const parent = rows.find(v => v.n === edit.source)
if (linear.lamp !== 80 || parent.lamp !== 50) throw Error('样例损坏')
const heads = new Map([['main', rows[3]], ['01', edit], ['02', rows[3]]])
heads.set('01', parent)
const levels = [...heads.values()].map(v => v.lamp)
if (String(levels) !== '80,50,80') throw Error('撤销误伤其他分支')
console.log(linear.lamp, parent.lamp, levels)
```

第二个反例是两个分支都在第 24 帧、同一相机 ID、局部修订号 2。只在 02 删除台阶。若按 `document_id + frame` 复用求值，01 和 02 会错误共享一份物件集合。重复比较导出状态时还要交换输入顺序，确保结果与哪个分支先加载无关。

### 现有分镜路径应保留和退出的部分

- [时间线契约](../../../../api/openapi.yaml#L19160) 与 [Marker](../../../../backend/internal/creativescene/model.go#L76) 已允许同帧多标记，按帧稳定排序，绑定机位，并携带角色来源和备选关系。限制来自它们共享同一份场景和时间轴。保留动画书签和旧接口。新摄影条按自己的顺序展示，场景内容中禁止递归嵌套新分镜目录。
- [编辑范围](../../../../frontend/src/creative-scene/SceneEditor.tsx#L790)、[操作分派](../../../../frontend/src/creative-scene/timeline/keys.ts#L398)、[边界补键](../../../../frontend/src/creative-scene/timeline/scopedKeys.ts#L10)、[跨模式继续手调](../../../../frontend/src/creative-scene/SceneEditor.tsx#L1226) 共同决定是否产生分镜草稿或保护键。新分支不根据镜数或上一次界面选范围。只要未显式编辑动画，普通物件变换就落在当前分支的基础值。已有动画遵守其通道和自动打帧规则。
- [摄影提交](../../../../frontend/src/shootphoto/Photography.tsx#L657) 经 [workingFrame](../../../../frontend/src/creative-scene/state/workingFrame.ts#L89) 暂存差异，[update](../../../../frontend/src/shootphoto/update.ts#L49) 按切点补键，[capture](../../../../frontend/src/shootphoto/scene.ts#L406) 以末帧加 fps 布置新机位，[writeTakes](../../../../frontend/src/shootstudio/tracks.mjs#L52) 写原生通道。V42 拍摄改为固定来源，退出这条拍摄写键路径。保留取景、临时试用、约束求解和明确的动画编辑。不得把求解后的位置、旋转或手部偏移再次烘回源值。
- [现有分镜更新](../../../../frontend/src/shootphoto/update.ts#L50) 对同帧多标记、连续插值有保护。[新建器材](../../../../frontend/src/shootphoto/audition.ts#L109) 有基于时间线显隐的单镜灯光。旧工程仍需按原规则回读，不能通过删保护键、改插值或合并相机来迁移。
- **已有动画的例外。** [求值器](../../../../frontend/src/creative-scene/timeline/evaluate.ts#L30) 会沿用首尾关键帧。只写基础值可能对当前画面无效。无通道的确认编辑直接保存。已有动画的属性沿用自动打帧设置，关闭时保留未记录提示和明确的记录入口，切镜或拍摄时先解决未记录值。这个例外依据已有通道判断，和物件类型、镜数无关。

## 3. 架构选择与首期边界

**建议先以场景专用的分支表验证模型，主世界沿用原文档头。** 这一节记录施工前的判断，实际代码与验证状态见第 4 节。

| 路径 | 优点 | 代价与决定 |
|---|---|---|
| 每镜复制一个内部文档 | 可直接沿用单头历史 | 画布引用、列表、对话、垃圾箱、任务授权都要认识隐藏文档，产生第二套文档生命周期。排除。 |
| 给所有文档历史表加分支维度 | 写入和持有可以共用原表 | 必须同时改主键、历史查询、原生 SQL、图像文档等其他类型。漏掉一个条件就可能串读。首期不扩大此影响面。 |
| 主世界保留旧表，摄影分支独立存头、日志、引用和目录 | 旧 API 只见主世界，可逐步接入一条分支，能按镜回滚入口 | 多一组持有与清理路径。把历史读写抽成窄接口，复用同一个校验和命令规划器。以并发、删除和同一命令回放对照约束两条存储路径。推荐。 |

### 版本与身份

以下名称用于说明字段语义。每张业务表以 `account_id` 限定，账号从服务端上下文取得。所有外部路径先验证账号、文档为 scene、可读写状态、分支归属与来源权限。跨账号或跨文档的 ID 不产生可见性。

| 建议记录 | 最小字段与不变量 |
|---|---|
| 编辑目标 | `document_id + branch_id`。`main` 显式表示主世界。用 `revision` 指定该分支内的确切状态。未带分支的历史请求只按原协议读主世界。新请求缺失或解析失败直接拒绝。 |
| 分支头 | 分支 ID、来源三元组、当前局部修订、单元版本、归档状态、写入代次。主世界适配旧头。分支 ID 永不复用。归档再恢复也递增代次，拒绝删除前发出的迟到写入。 |
| 分支历史与资源引用 | 每支从 1 开始，仅在本支递增，唯一键为账号、文档、分支、局部修订。记录内容修订 ID、前态、恢复来源、操作者、run、单元变化与校验数据。每版持有场景内容和间接资源。来源跨支只用于追溯，普通撤销不越过第 1 版。 |
| 摄影分镜与目录 | 稳定 shot ID 关联一个分支，另存名称、排序、备选关系、原拍引用、旧来源映射。取景机和采样帧属于可回读的版本信息，随版本冻结。改名、排序使用独立的目录版本做并发检查，不消耗场景修订。移除机位时保留缺失提示，不切到另一台机位。 |
| 原拍与成果 | 原拍固定起点，当前画面跟随该镜已确认的头。生成、采用、缩略图和导出记录精确来源、机位、帧、用途、画幅和渲染目标，保留真实图像引用。来源记录本身不授予素材读取权。 |

前文 R3/R6/R7 是全局事件顺序的示意。具体实现可以用 `main@3 → 01@1 → 01@2` 和 `main@6 → 02@1`。创建 01 时复用来源内容与资源版本，重建本支初始单元版本为 1，禁止沿用主世界的 3。后续写 01@2 的回执携带前态 01@1。明确操作“从 01@1 恢复”追加 01@3，并指明前态 01@2、恢复来源 01@1。这三种关系不能共用一个字段。

### 事务和故障出口

1. **确认编辑。** 手势预览只在内存中，确认后通过同一命令通道自动保存。未结束的模态动作、未决定的资产预览、通用时间线未记录值不得静默丢失或被拍进去。快门等待已确认的队列落盘。异常时保留当前编辑与重试入口，清楚显示未保存，不能把上一版当成功。
2. **拍摄或复制。** 客户端一次固定来源三元组、取景机、采样帧和幂等操作 ID。事务内依序校验文档生命周期、来源与目录，建立分支 1、单元基线、资源持有、分镜目录和原拍引用，原子返回。首次以当前现场拍摄时来源过期返回冲突，明确复制历史版时允许直接引用已核准版本。重试同请求返回相同结果，同 ID 换源或换目标拒绝。摄影师按监视器取景。通用模式按指定机位、当前取景机、选中的相机取景，否则仅在明确从当前视角拍摄时把自由视角固化成新分支相机。见[双模式入口](brainstorm.md#通用模式中的拍摄与回看)。
3. **分支写入。** 先用与整份清理互斥的文档生命周期锁，再锁目标分支。多目标操作按稳定 ID 顺序锁定。服从既有资产库和内容锁序，第一阶段先验证，再决定是否需要细化锁。复用 `Touched / Apply / RestoreUnits / AfterRestore / View`。基于分支头的单元版本校验，目标内相同字段冲突，不同分支互不触发冲突。普通写入不要求所有请求都通过整份修订比对。更新头、引用和回执一起提交。首期只跨分支读，不做分布式合并。
4. **切换与回放。** 只交换目标会话，按目标恢复选择与视角。切换过程中保留上一画面直到新目标可用，禁止对旧画面执行新目标的命令。请求序号、任务 ID、版本与目标均匹配才展示。旧队列按原目标走完，错误可定位回原镜。只保留一个活动视口和有界缓存，后台只留必要队列与缩略图。沿用 [ADR-009](../../../../.codestable/requirements/adrs/009-scene-quality-and-device-capacity.md) 的质量与调度约束。
5. **归档与还原。** 删除分镜先归档，旧版、来源、已采用与任务引用继续有效。整份文档入回收站时所有分支停止编辑。还原主世界历史不改分镜目录。正式清理复用 [PurgeHook](../../../../backend/internal/creativedocument/trash.go#L88)，先处理在途任务和保留策略，再同步清理分支根。独立保存的成片或收藏拥有自己的持有方，来源可标记已移除。永久清理后不得通过历史地址找回原文档。首期不做分支历史自动截断。

### 最容易漏掉的实施细节

- [场景引用](../../../../backend/internal/creativescene/model.go#L578)持有个人模型、图片与 HDRI，内置模型按标识解析。须验证内置模型、材质、姿态骨架和灯具配置的版本可复现性，删除或撤权时显式报缺失。角色卡 cast_refs 只保留来源。不能承诺未来所有引擎与不同设备的重渲染逐像素相同，承诺的是同一创作状态和可回看的原始图像。
- [整份清理](../../../../backend/internal/creativedocument/trash.go#L95)会移除历史与引用入口。[媒体 GC](../../../../backend/internal/creativemedia/gc.go#L62) 的未持有媒体类别没有 scene。删除引用并不等于旧场景 JSON 已释放。独立统计场景内容增长、资源持有数、缩略图体积与可回收量，不在此迭代中悄悄改全局 GC。
- [账号级通知](../../../../backend/internal/platform/store/migrations/0042_creative_canvas_events.up.sql#L35)覆盖文档和内容变化，单纯新增目录或移动分支头未必写这两张表。需有目录及分支失效通知。跨标签页刷新目录不能清空本地待写队列或切换当前分支。
- [标记型的全组设计工具](../../../../backend/internal/creativeagent/series_demo.go#L56)有来源修订与写入基线两种含义。新增目标、来源和输出归属均从实际授权的运行上下文解析，不能由自由文本或事后活动标签决定。启用前逐个检查读、改灯、握持、试摆、生成、外部工具和重试路径。
- [旧版本查询缺失](../../../../backend/internal/creativedocument/command.go#L469)必须明确报告。旧 marker 只能从确实保存的修订建立起点。迁移不得根据帧号“推测原拍”，也不能用既有导出图冒充可编辑 3D 数据。

## 4. V42 的实现选择与验证入口

这部分区分写进代码的约束和运行结果。实际验收以[施工日志](v42-tasks.md#施工日志)为准。

| 层次 | 实施选择 | 对应的失败场景 |
|---|---|---|
| 文档与目录 | [0109](../../../../backend/internal/platform/store/migrations/0109_scene_shots.up.sql)在原文档增加目录版本。每个独立分镜的 ID 同时标识编辑分支，分镜头包含当前取景和标题。旧工程不产生空分支。 | 对同一帧拍两次，两个 ID 不同。排序和改名只动目录。 |
| 来源与取景 | [建立起点](../../../../backend/internal/creativedocument/scene_shots.go)保留来源分支、精确版本、可选的旧标记。直接拍摄复用不可变内容。临时机位和姿态架调整经过原生校验，只在新镜产生新内容。第 1 版永远指代原拍。 | 当前现场被其他人改过，拍摄请求拒绝。明确复制历史版仍可读取该版本。两个时间标记同机位同帧，转换时按标记身份拿角色信息。 |
| 修改与恢复 | [分镜历史](../../../../backend/internal/creativedocument/shot_history.go)和主世界使用同一套场景操作与冲突校验。先锁父文档生命周期再锁目标头，复用账号写入保护。分支历史、引用、头和回执在同一事务提交。所有人工写入记录本支前态。 | 归档后再恢复，旧请求的代次已过期。还原原拍只在当前镜追加一版，不追溯写回其出处。 |
| 保留与清理 | 每个历史版本保留场景内容与引用的模型、纹理、HDRI。目录不重复保留模型二进制。预览是受限尺寸的 JPEG，存于对应分镜版本，读取时复核原始资源的展示权。 | 归档保留所有历史。整份文档清理才移除分镜历史及持有关系。独立资产继续按自己的持有关系管理。 |
| 会话和视口 | [切换控制](../../../../frontend/src/creative-scene/shots/useAlbum.ts)将登录代次、文档 ID、分镜 ID 和代次组合在本地。对外仍发送真实文档 ID。个人历史、自由观察、当前操作物件和手部单独记忆。离开的现场不保留渲染器。 | 迟到的读取不能抢走现在的编辑对象。再进入时已移除、上锁或隐藏的人物不会自动恢复成摆姿目标。 |
| 助手和产物 | [运行输入](../../../../backend/internal/creativeagent/inputs.go)核对来源，运行与客户端作业分别持久化目标。渲染还固定内容版本。撤回入口按 run 和分支分开。整组输出先固定每镜版本，逐镜渲染，通过所有核验后整组放入画布。 | 同一个人物、摄像机和修订编号在多镜重复也不能串用。只读开关拒绝新写入及新派单，跳过待领取分镜作业，已领取的迟到结果不再发布。 |

### 为什么只用三张新表

当前一个摄影分镜恰好拥有一条持续编辑的历史。用分镜 ID 直接定位该头、局部修订和引用，可以在普通命令、归档恢复和回读中核对同一身份。另建通用分支树、分镜到分支映射和原拍复制表会增加写入点，现阶段没有一镜切换多条活跃历史的需求。旧标记与连续动画原样保留，分镜处于主世界之外。历史增长、磁盘实占与资源释放必须单独量测。

### 边界

- 预览在可见时按确切修订生成。尚无缓存的旧图由保存过的现场重新取景。精确版本和机位可复现，跨设备像素或着色器结果仍可能有差异。
- 归档后可以按固定版本回读。恢复编辑会换代次，已发出的请求不能自动获得新的写入资格。
- 数据库回退先启用应用只读开关。待领取的分镜任务仍遵守原来的到期规则，主世界队列继续可用。已存在分镜的库不能直接降到不识别这些持有关系的清理程序。
