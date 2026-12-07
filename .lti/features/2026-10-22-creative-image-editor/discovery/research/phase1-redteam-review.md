# 分层图像编辑器 Phase 1 设计红队评审

审查稿 `45555ea8aa45fa24c32e60eb109d4736ee49331c`，源码与已发布契约基线 `cded25db9d1ddb192b1f2e0162a9c77b045dea53`。下文的六份规划文件均相对 `.lti/features/2026-10-22-creative-image-editor/`，其余路径相对仓库根。

**建议保留 I0–I5 的顺序，在 Gate #1 前修正四处规格冲突。** 8K 密集清单有可重复的超限反例，保留裁外像素、助手仿射变换、沙箱绘画回包各有两条不能同时兑现的规则。I0 可以验证存储和渲染方案，I1 开工前须冻结容量与历史恢复结果。以下是规划仲裁意见。分块大小和 PNG 体积有本地实验数据，设备性能仍待 I0 实测。

## Blocker

### B1 · 8K 全量清单可能在第一笔保存前就超过通用快照上限

`design.md:30,168–172` 把坐标到哈希的映射写进像素及蒙版单元。`roadmap.md:24–36` 要测脏块上传量和 10 层以上文档。一次只上传一个新块，服务端仍须对**完整新快照**做 JSON 编码和长度检查。创建与每次提交共用 524,288 字节门槛，超限返回 HTTP 413 `creative_size_limit`。只改 `maxScenePayload` 不影响这道检查。证据见 `backend/internal/creativedocument/document.go:36,265,308–315`、`backend/internal/creativedocument/command.go:457–461,523–535`、`backend/internal/creativecontent/content.go:50,171–177`、`backend/internal/platform/httpapi/creative_documents.go:229–230`、`.lti/contracts/api.md:168,196`。

下表以稠密的像素或非默认蒙版为一份清单，哈希用 64 个十六进制字符（SHA-256）。字节数只计紧凑清单数组，尚未加图层、参数、代码或文档外壳；这是候选编码的反例。透明块省略和均匀灰块去重不能描述一张满幅照片的容量。

| 像素尺寸 | 分块边长 | 清单份数 | 每份块数 | JSON 字节 | 与上限关系 |
|---|---:|---:|---:|---:|---|
| 9504 × 6336 | 256 | 10 | 950 | 706,221 | 超限 |
| 8192 × 8192 | 256 | 10 | 1,024 | 761,621 | 超限 |
| 8192 × 8192 | 512 | 20 | 256 | 377,641 | 清单本身可放入 |
| 8192 × 8192 | 512 | 40（20 层各带蒙版） | 256 | 755,281 | 超限 |
| 10240 × 10240 | 512 | 20 | 400 | 592,041 | 超限 |

在仓库外亦可用 Python 3 复算。

```python
import hashlib
import json
from math import ceil

for w, h, edge, count in [(9504,6336,256,10), (8192,8192,256,10),
                           (8192,8192,512,20), (8192,8192,512,40),
                           (10240,10240,512,20)]:
    maps = [{f"{x},{y}": hashlib.sha256(f"{i}:{x}:{y}".encode()).hexdigest()
             for y in range(ceil(h/edge)) for x in range(ceil(w/edge))}
            for i in range(count)]
    print(len(json.dumps(maps, separators=(",", ":")).encode()))
```

| I0 备选 | 读写成本 | 实现与适用边界 |
|---|---|---|
| 内联紧凑清单，冻结层数、蒙版数和尺寸组合 | 少一次读；每修订重复序列化和存储全表 | 最简单。须以完整载荷证明承诺的组合都装得下，并覆盖 I5 的代码/参数 |
| 每层或每蒙版持有不可变清单根，文档只存根引用 | 打开多一次解析；未变层跨修订复用 | 优先验证。根、块与历史须一起受持有，见 R1；若单层更新仍重写整张清单，再以实测决定是否分页 |
| 提升共享快照上限 | 整份写、读、历史占用随之增长 | 改动通用 API 的 413 契约，还要分别测 1 MiB 请求上限、旧客户端与其他类型；仅在有实测收益时提案 |

**I0 验收**：同一份密集原片按两种边长测完整载荷、实际命令体、写入修订字节、持有行数及耗时；分别完成新建、单脏块保存、另一标签重开、恢复带蒙版旧版。单元数上限 4096，不能简单把每块升成一个并发单元（`backend/internal/creativedocument/document.go:36–37`）。报告分别给出支持边界和拒绝时机。

### B2 · 关掉「删除裁剪的像素」后，两份规格对同一分块给出相反判定

按 `proposal.md:39`、`design.md:87`，从满幅照片裁小画布并保留裁外像素，重新扩大画布应显回原图。`contracts.md:25` 却要求清单中的分块不越出文档尺寸。若按当前画布范围校验，保存会失败；若丢掉超界块再保存，重开后无法还原。**I1 契约**应分别定义画布可见矩形、图层像素范围及其资源上限。对负偏移、跨裁边分块分别走「保留／删除」两条路径，保存、重开、扩大画布并核对像素。

### B3 · 助手缩放和旋转缺少负责生成新像素的一端

手工自由变换按 `roadmap.md:16` 确认后重采样；像素层持久形态是偏移与清单（`design.md:87`）。I5 却把缩放、旋转列为直接参数命令（`design.md:228`），而服务端不渲染，客户端任务分发表只列作画、回看和导出（`contracts.md:29,60–61`）。关闭编辑器后请求助手旋转照片，直接改偏移不能生成旋转后的分块；若只给助手保存矩阵，又产生与手工变换不同的文档语义。**I1 先定一套语义**。沿用重采样时，I5 由按需渲染端基于读取修订生成脏块，完成事务校验像素单元版本；平移仍可只写偏移。用同一图层手动／助手旋转后对照像素，并让旧任务在摄影师再画一笔后完成，验证其不能覆盖新笔触。

### B4 · 现行沙箱成功回包仅接受 GLB，无法按原契约返回绘制指令

`proposal.md:56,101` 与 `contracts.md:61` 要求绘画回包交给宿主校验。`.lti/contracts/patterns.md:80–89` 规定成功输出为 GLB 和模块信息；`frontend/src/creative-scene/sandbox/protocol.ts:108–116` 会丢弃没有 GLB 的成功消息。即使模型给出正确笔触，原宿主也不能接收；放松所有成功消息的校验则改变既有几何协议。**Gate #1 登记 I5 的具名契约修订**。复用隔离环境，分开几何与绘画两种请求及其成功输出；绘画结果按专用 schema、数量与工作量上限验收，几何结果继续按现行规则处理。协调目标在 `.lti/features/2026-10-15-scene-editor-3d/contracts.md:68`。浏览器覆盖沿用 `.lti/contracts/patterns.md:89` 的 Chromium 门禁和 WebKit 验证。

## Risk

### R1 · 上传、历史持有、彻底删除分属三个时点

`design.md:45,172,251` 定了“每版持有”，尚未选定可供 GC 查询的关系。实际的 `Snapshot.Refs` 只认内容修订 ID；新引用走 `RequireUsable(display)`，写入 `creative_document_content_refs`。`LiveOwnerCondition` 查修订，blob GC 再查内容对象或显式临时持有。裸哈希和新登记表没有天然的保护。证据见 `backend/internal/creativedocument/registry.go:58–62`、`backend/internal/creativedocument/command.go:461–480,533–535`、`backend/internal/creativereference/projection.go:46–64`、`backend/internal/creativemedia/gc.go:62–70,236–251`。

- 上传通过、命令尚未提交时遇 GC，或写新版本只保留当前根，可能出现当前/历史修订指向已回收块。反过来，若把有登记行直接视为永久持有，上传后崩溃、命令 409 或彻底删除均可能留下计费孤块。回收站只设标记，purge 才删历史和引用（`backend/internal/creativedocument/trash.go:71–82,86–105`）。
- I0 画清「暂存期限 → 同事务交接每版持有 → 最后一个持有方释放 → GC 确认删除 → 释放额度」。若清单使用内容修订，复用底座引用；若走专表，明确 blob 存活查询、释放条件和竞态下的锁。测试两份文档共享块、旧版独占块、上传中断、提交与 GC 交错、移入回收站再恢复、两文档依次 purge。最后一次释放前仍能恢复，释放后回收一次。配额预留和释放参见 `backend/internal/creativemedia/service.go:246–263`、`backend/internal/creativemedia/gc.go:265–267`。

### R2 · 大导出上限涵盖特定目标和整条采用路径

默认上限确为 50 MiB、320 MiB、20 GiB、单边 20000、总像素 10240²（`backend/internal/creativemedia/config.go:27–42`）。大额度只对带场景导出目标的图片生效；创建时校验画布上确有场景节点，worker 复读目标决定验证上限，普通候选采用还会拒绝场景专用目标。只推广暂存锁，会出现图像文档在创建时被拒或大图在验证时退回 50 MiB。证据见 `api/openapi.yaml:18309`、`backend/internal/creativemedia/model.go:32–38`、`service.go:136–140,169–173,185–189`（同目录）、`worker.go:309,592`（同目录）、`candidates.go:100–106`（同目录）、`backend/internal/creativecanvas/scene_exports.go:113–124,139–151`、`backend/internal/creativestaging/staging.go:39–53`。两处真实上传调用在 `frontend/src/creative-scene/SceneEditor.tsx:2168` 和 `frontend/src/creative-scene/host/pageExecutor.ts:31`。

用 Python 3 按行生成随机 RGBA8、PNG 过滤器 0、一个 IDAT、zlib level 1，计算编码字节数；同一条件下 8192² 为 **268,525,326 B**，10240² 为 **419,568,228 B**，后者超过 **335,544,320 B**。这是受控高熵反例，真实照片、JPEG/WebP、编码时间和峰值内存仍须由 I0 实测。

```python
import random
import zlib

for w in (8192, 10240):
    rng, codec = random.Random(42), zlib.compressobj(1)
    size = sum(len(codec.compress(b"\x00" + rng.randbytes(4*w))) for _ in range(w))
    print(w, size + len(codec.flush()) + 57)  # 签名、IHDR、单个 IDAT 框架、IEND
```

**I1 验收**沿「创建 → 校验 → 暂存 → 新节点／写回」验 50 MiB 两侧、320 MiB 两侧和配额不足。显式区分普通上传、旧场景和新图像导出作用域；保留旧场景无作用域上传的兼容行为。尺寸有效但编码超限时按 AC-5 明确失败、回收预留（`proposal.md:124`）。

### R3 · 分块解决了边长，不能自动解决绑定预算和跨块正确性

`design.md:179–186`、`roadmap.md:29–36` 已列设备丢失与缓存加速。WebGPU 常规默认单纹理二维边长为 8192、单着色阶段 sampled texture 上限为 16；实际以请求到的 device limits 为准。若在一个 pass 为十个图层各绑定一张像素和一张蒙版纹理，20 个槽已超过 16。若在导出末端再申请等于整图宽度的 GPU 纹理，9504 宽的合法照片仍会失败。RGBA8 的 8192² 单平面已有 256 MiB；十个全驻留平面就是 2.5 GiB，尚未计 mip、源/目标缓存或 Worker 编码。以上是容量计算。[W3C WebGPU 设备限制](https://www.w3.org/TR/webgpu/#limits)；仓库约定见 `.lti/contracts/patterns.md:103–108`。

**I0 验收**记录参考设备、后端、实际 limits、每 pass 绑定及峰值驻留；比较分批合成／复用临时纹理。在跨块旋转插值、羽化蒙版和上方非线性调整层下，用整幅小尺寸参考验证边界像素，再以 9504 宽实测视口、预览、分条回读导出和设备丢失后的未保存笔触。上层调整依赖下方像素（`design.md:89,184`），底图变更时重算相交范围内的依赖，不能直接复用旧的上层合成颜色。着色规范范围见 `.lti/contracts/patterns.md:93–100`；实际 AST 检查扫描全 src，只给特定文件的 `wgslFn` 放行（`frontend/scripts/creative-scene-shading.test.ts:12,21–22,49,77–81`）。I0 比较两条路线，选用后约定 2D 范围。

### R4 · 长时导出期间，来源节点、来源版本和文档都可能推进

`design.md:218–222` 以来源节点存在作为写回选项条件。真实采用先锁画布和节点，还要匹配来源内容、无在途执行及预期数据版本；随后追加 edit 版本并执行 `fitMediaSize`，当前方法未调用 `expandGroups` 或接收 actor 参数（`backend/internal/creativecanvas/image_edit.go:38–73,79–105`；分组扩展入口见 `graph_commands.go:113,1212`，同目录）。若打开时是 A，另一标签选了 B，再把旧渲染当作基于 B 写回，会覆盖摄影师选择；若始终只用初次打开的 A，第一次成功写回后第二次写回自己就会冲突。

**I1 验收**冻结每次导出的渲染修订、目标选中内容及预期版本；采用时重验，成功后更新本页基线。让来源被替换、忙碌、删除及连续两次写回分别走一遍；陈旧结果可明确另存新节点。来源指纹须取实际渲染修订；旧场景的 `v1:`、切版本失效及助手投影仍有调用方（`.lti/contracts/data.md:512–525,533`、`backend/internal/creativecanvas/scene_exports.go:274–293,304–316`、`backend/internal/creativeagent/context.go:722`）。父组扩展与可信作者署名以画布 C2 的实际合入接口为准（`.lti/features/2026-12-04-canvas-collaboration-versioning/roadmap.md:20–26`）。

### R5 · 独立图像任务表仍需贯通认领、完成、取消与通知

`design.md:232–239,279` 推荐独立表。当前场景队列在入队时通知画布，页面只有一个认领循环，动态加载期间续租；`0089` 的触发器挂在**源场景表**，只把匹配工具置为待收尾。前台完成还在同事务续跑，后台才走通知。若仅新增表和一个终态触发器，空闲页面可能一直收不到新任务，工具登记会被现有 CHECK 拒绝，或源任务结束但运行仍停靠。证据见 `backend/internal/platform/store/migrations/0075_creative_scene_jobs.up.sql:29–45`、`0088_creative_scene_solve_pose_job.up.sql:5–7`、`0089_creative_scene_jobs_tool_task_terminal_trigger.up.sql:1–8`、`0085_creative_agent_tool_tasks.up.sql:67–80`（后三处同目录），`frontend/src/creative-scene/host/launcher.ts:11–19,131–145,174–205`、`backend/internal/creativeagent/service.go:261`、`backend/internal/creativescene/jobs_complete.go:230–250,271–282`、`.lti/contracts/data.md:1613–1617`。

| I5 方案 | 收益与代价 | 成立条件 |
|---|---|---|
| 独立 `creative_image_jobs` | 图像状态和结果独立演进；需接入入队失效、claim/lease、过期扫描、工具源适配与双模式收尾 | 推荐先按此设计；共用页面调度和工具任务协议，按类型加载执行器，避免再起一个竞争同一工作的循环 |
| 推广场景表 | 可复用租约与部分扫描；现有 kind CHECK、场景结果解码、场景 HTTP 客户端及 MCP 共享语义均需兼容 | 仅在双方维护者同意并证明旧任务、旧客户端、停靠运行可跨版本完成时采用；无需以统一表作 I1 前置 |

I5 的最小贯通样例为：同工具步骤重放只建一单；标签 A 失租后 B 完成，A 的迟到完成不能重复写图；显式取消与完成只结算一次；前台 `inspect_image` 拒绝后台参数，前台释放槽位，作画/导出可转后台并最多通知一次（`.lti/contracts/api.md:2630–2641,2648–2663`）。账号外发的检查点要落到实际派发事务，复核当前同意、可展示权、可读范围和视觉能力；后台本地写回另验账号能力与项目可写，通知自动开轮再过同意与积分门禁（`.lti/contracts/data.md:1430–1439,1555–1561`、`backend/internal/creativeagent/consents.go:175–181`、`scene_waiter.go:79–102`、`tool_task_wake.go:330–338`，后二者同目录）。验证生成预览后、外发前撤回同意，结果不出站。若读的是素材库来源，再区分关闭素材库与撤回全部同意。

### R6 · 静默心跳不会携带增量，过期预览也不能覆盖新预览

`contracts.md:52–54`、`proposal.md:112` 约定按变化单元同步。画布事件仅有空载荷 invalidate，重连也会发首帧；当前通用 GET 调用 `View(..., nil)` 读取整份视图。若假设事件含单元名，则重连漏变更，或在其他画布任务唤醒时反复整图重建。证据见 `backend/internal/creativecanvas/events.go:23–36,48–52`、`backend/internal/creativedocument/document.go:385–408`、`.lti/contracts/api.md:3615–3631`。保留现有 SSE。用已知修订、分页的 `since_revision`、指定修订的 `units` 读取及根哈希差集恢复；处理 removed、annotated、整份恢复 `*` 与无变化引用保稳（同文件 `api.md:364–367,389–397`）。让两个标签断联后重连，含一次删除及一次恢复，验证收敛。异步预览另带其实际渲染修订/指纹：N+1 已发布后 N 晚到应被丢弃；预览写回不应再次触发相同内容的预览生产（`design.md:191,214`）。

## Nit

**N1 · 缩小 I0 的键位与容器选型工作。** `roadmap.md:44–45,51–54` 和 `design.md:208–210,280` 把普通标签、全屏和 PWA 的全矩阵挂到 I1 开工之前。已有 Alt 点击等可见入口；若普通桌面可完成操作，PWA 安装决策不改变 8K 写入或合成。建议先确认支持浏览器的可达替代入口；只有确需截获保留键才安排 PWA 专项。PhotoCraft 对照已在 `proposal.md:151` 明确选定，可限时测引擎嵌入和关键性能，避免演变成第二套编辑器。

**N2 · 按像素验收，避免把编码器字节差异变成发布门槛。** `proposal.md:116` 和 `contracts.md:43` 要求同参数逐像素一致，而 `design.md:261` 增写了整个文件 SHA-256。PNG 改 IDAT 切分即可保留相同像素、改变文件字节。建议以参考栅格及解码像素作合成基准，JPEG/WebP 另记质量、编码参数与比较口径；仅在固定编码器的专门回归用例中比文件哈希。

## 跨 Epic 与纵向交付复核

- **当前可见的 v1 精确键只有一个。** 在冻结稿的 `.lti` 文件副本上调用本机 LTI 0.6.0 的 `parseContractDelta` 得到 `architecture#图像文档模块`。基线工作树执行 `lti status --json` 成功。对 Epic 元数据直接运行 `projectConflicts(resolveProject(), meta)` 返回 `scope=current-workspace, conflicts=[]`，同时返回 `own targets incomplete: change "creative-image-editor" not found` 和 `no declared mountpoints`。工具没有完整解析 Epic，空数组不能单独作为准入证据。人工按「契约文件 + 章节」复核已交付契约及可见其他活动条目，未见其他同名 v1 键；语义冲突 B2/B4 仍成立。未合入分支与其他工作区未知。证据见本稿 `contracts.md:1–18`、`meta.json:8–15`、`discovery/brainstorm.md:54–73`。
- **后续同名章节有遗漏。** 场景 Epic 已列 `data#导出图来源`、`patterns#客户端代码沙箱`、`api#读取运行的场景改动` 及 `data#场景客户端任务`（`.lti/features/2026-10-15-scene-editor-3d/contracts.md:68,370,428,1156`）。I1/I5 修订时按章节同步维护方与新旧读写样例。MCP 也声明任务章节（`.lti/features/2026-10-21-creative-mcp-server/contracts.md:172`）；场景质量声明着色写法（`.lti/features/2026-12-03-scene-render-quality/contracts.md:52`）。已有同名已交付章节可正常扩展，未来修订若并行改同章再协调归属。
- **区分共享调用路径和精确章节。** 画布协同的归属、恢复与分组改动应在 I1 前对接（`.lti/features/2026-12-04-canvas-collaboration-versioning/contracts.md:77,457,520`）。已批准的 RunningHub 视频项声明角色卡、供应商路由和视频生成，未命中本稿 v1 键（`.lti/features/2026-12-04-runninghub-minimax-h3-video/meta.json:7`、同目录 `contracts.md:3,10,40,61,89`）。CG 合成虽已将 PSD、智能选区移出本期，其 K2/K3 仍碰到导出来源、客户端任务与 GC；把「零重叠」缩为「v1 无同名契约」（`.lti/features/2026-11-01-cg-composite/roadmap.md:17–19`）。
- **I1–I4 的工具依赖顺序可保留。** I1 的中性灰图层、位置/全部锁定、整层变换可独立验收；I2 再开放剪贴、蒙版、透明度/像素锁定；I3 首次验完整灰层加深减淡；I4 才验带剪贴/蒙版的五类调整（`roadmap.md:16–20`、`proposal.md:35–58`）。I1 可冻结像素单元与历史恢复接口，后续逐批扩展。I5 直接消费 I3/I4；按钮、菜单与快捷键按所在批次启用。全屏入口还须处理画布快捷键与助手上下文，当前两处均判 `editingScene` 或 `core.scene`（`frontend/src/creative-canvas/editor/WorkspacePage.tsx:260,1870–1873,2145–2150`）。三档面板预算和 520px 最小视口有现成算法（`frontend/src/creative-scene/layout.ts:5,65–95`）。
- **已核实的装配边界。** 内容通用写入口受 `restrictedKinds` 保护，新增类型还须声明与读写其 payload；文档注册表同时索引类型和节点，两个进程各需导入（`backend/internal/creativecontent/content.go:133–145,217–225`、`backend/internal/creativedocument/registry.go:105–117`、`backend/cmd/server/main.go:28,329–330`、`backend/cmd/creative-worker/main.go:23,100,161`）。HTTP 的 `run-changes` 注册在文档路由，处理器直连场景；图像分支需保留既有场景响应，不能只改 OpenAPI 或助手路由（`backend/internal/platform/httpapi/creative_documents.go:29–35`、`creative_scene_jobs.go:82–94` 和 `creative_agent.go:14`，同目录）。完整规格与产品改动由后续子项承接。
