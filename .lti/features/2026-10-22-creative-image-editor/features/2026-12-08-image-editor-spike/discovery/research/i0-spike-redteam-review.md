DRAFT_SHA=3e2a043f061aa1d36f502951209a2c1436f65e57

# I0 图像编辑器穿刺规划 · 独立设计评审（第 1 轮）

**建议在 Gate #1 前修订三项验收条件**：固定父 Epic 比对基线，补入真实原片，把清单方案的容量测量与持有、恢复和配额的数据库证据分别列明。现有六个 PostgreSQL 集成测试全部通过，可作为新方案的对照。

审查对象为 `origin/agent/lti-architect/5df9392d4269`，Change UID `5bb555d6-4c99-4557-a813-a4a007660c70`。已执行 `git fetch origin 3e2a043f061aa1d36f502951209a2c1436f65e57`，`git rev-parse FETCH_HEAD` 与首行完全一致。对比基线为 `origin/develop@66a7a9b5ce3109e21dabbb332ce432536460262b`，祖先检查退出 0。下文的 `proposal.md`、`design.md`、`tasks.md`、`meta.json` 指本 Change 同名文件，`Epic/` 指 `.lti/features/2026-10-22-creative-image-editor/`，`LTI/` 指本机 npm 包 `longterm-iteration@0.6.0` 的源码。

## Blocker

### B1 · 任务 5.1 用浮动分支判断父 Epic 是否被越权改写

`design.md:242`、`tasks.md:27` 要求与 `origin/develop` 比较时父 `meta.json` 为空差异。在指定基线上现在就失败：`git diff --exit-code 66a7a9b5ce3109e21dabbb332ce432536460262b 3e2a043f061aa1d36f502951209a2c1436f65e57 -- .lti/features/2026-10-22-creative-image-editor/meta.json` **退出 1**。实际 diff 仅变更 revision 2→3、updatedAt、增加一个无前驱的 child（`Epic/meta.json:80–87`），与 `meta.json:2–10,22–24` 的 UID、v1 绑定和空 delivers 匹配。为让断言通过而撤回登记会导致 `epicChildUnresolved`（`LTI/src/core/epic-design.ts:225–230`）。若 develop 已合入登记，原检查又会随分支前移而改变结果。

**修订**：规划审校保留「v1 基线→草稿」的登记差异。实施验收用冻结的 `APPROVED_PLAN_SHA` 对 `CANDIDATE_SHA` 执行 `git diff --exit-code`，分别检查父目录的五个根文件与 `backend/ frontend/ api/`。候选树再核对 child UID 与 v1 绑定。这样原型可归档，父子关系也能保留。

### B2 · 四种程序生成的熵分布无法交付真实照片的实测值

`Epic/roadmap.md:27,37` 要求真实密集原片和三种尺寸的真实照片导出；`proposal.md:30–31,66,97` 与 `design.md:55–70,159–163` 的全部输入来自渐变、程序纹理、叠加颗粒或随机数。生成器即使完全可复现，也无法从这四组结果得出任一张实际原片的压缩字节、查缺率或导出耗时。以此核定 320 MiB 边界会让 AC-I0-1/3 缺少约定样本。

**修订**：保留生成器做容量、接缝和最坏熵对照；另选可复取的授权照片，记录来源、原文件 SHA-256、色彩配置、裁切或缩放规则、每档尺寸的解码像素哈希。用照片生成密集图层和有内容的蒙版，记录编码器、尺寸、质量、字节和峰值。大图在运行时读取，仓内仅存清单、小裁片与结果，满足 `proposal.md:92` 的 30 MiB 预算。

### B3 · 脚本可比较容量，无法证明推荐清单能提交、恢复并回收

`design.md:80–88,119,205` 和 `tasks.md:6–7` 允许复制规则跑四步，将全部数据库竞态留到 I1，却要据此冻结每版持有和锁序。真实创建会校验引用并计入 meta 单元，持久化用 Go 序列化整个 Payload；新引用、已持有引用、同事务预登记和历史恢复走不同分支（`backend/internal/creativedocument/document.go:249–265,295–316`、`command.go:221–243,457–481,510–535`）。新增引用的 `RequireUsable("display")` 会检查 ready、声明、未撤销授权、必需授权链和活根（`backend/internal/creativecontent/content.go:511–526,556–585,625–639`）。仅在 JS 中登记一个哈希无法触发上述检查。

| 候选 | 一条会改变选型的真实路径 | 冻结前的最小证明 |
|---|---|---|
| A1 内容修订作根 | `maxScenePayload` 只在特定 kind 分支生效。新 kind 会被 Go 的 default 和 DB 的 kind CHECK 拒绝；复用 `image` 又涉及对象和权利语义。修订间引用表两端均指向修订，直接填 blob ID 违反外键，新增 role 也受 CHECK 限制。若新根 kind 未纳入回收集合，purge 后该根仍 ready，其子修订仍有未删除的 holder，空间长期占用。 | 写明新 kind、受控写入口与 `restrictedKinds`、载荷上限、授权来源、同事务 retain 回调、根→修订或根→blob 的实际表和键。GC 先 tombstone 根，解除边，再回收最后一份块。 |
| A2 专表作根 | 专表 ID 放入 `Snapshot.Refs` 后，新引用走内容修订查询而失败；只放 JSON 又不会自动生成历史版持有行。只扩 `blobHolders` 而漏历史边会误删旧版专有块；无条件把清单条目算作持有，最后一次 purge 后又会永远保留。 | 将 (账号、文档、修订)→清单→块具体化，给出账号内唯一键、查重竞态、历史读和 purge 清理。条件查询须能区分暂存、有效历史持有与已孤立清单。 |
| B 内联 | 256 边长下，8192² 每张满幅清单 1,024 块。20 层 + 20 蒙版为 40,960 个位置；按块建单元已超过 4,096，按层建单元则仍需测 JSON 字节，额外嵌入绘画代码还会挤占上限。 | 用同一份 Go Payload 与完整 HTTP 命令信封分别测字节，独立计单元，给出首个拒绝尺寸。保留为低成本对照。 |

表中证据：`backend/internal/creativecontent/content.go:48–54,126–155,169–195,259–271,470–505`，`backend/internal/platform/store/migrations/0087_creative_pose_assets.up.sql:1–6`、`0081_creative_material_textures.up.sql:9–16`、`0082_creative_character_cards.up.sql:7–9`，`backend/internal/creativereference/projection.go:57–62`，`backend/internal/creativemedia/gc.go:62–72,196–217`，`backend/internal/creativedocument/trash.go:71–76,86–105`，`backend/internal/platform/httpapi/creative_canvas.go:265`，`.lti/contracts/{data.md:1041–1058,api.md:196,patterns.md:26–28}`。

**修订**：JS 保留 256/512、各尺寸、50 步历史的容量矩阵。在 I0 仅为首选方案做一条隔离的 Go/PostgreSQL 往返，复用下方既有 fixture，覆盖含蒙版旧版恢复、两个文档共享一块、最后一次 purge 后重复 GC 恰好释放一次；用真实账号屏障编排提交与 GC 的先后顺序。数据库验证可用一次性测试覆盖层与测试库，交付研究证据。若新路径尚需正式迁移方能验证，将其列为有条件可行，I1 对应契约保留待证项。无需为两套存储都开发完整服务。补一个外置根也吃紧的反例：若 8 个作画层各内联 64 KiB 源码，仅源码已占满 524,288 B，JSON 外壳必超限（`design.md:27,82`）。在可承诺的总量、源码外置或明确拒绝三者中选一项。

## Risk

### R1 · 暂存转正的记账时点取决于上传路线

`design.md:98–116` 将 `stored_bytes` 入账画在文档提交。既有路径在创建上传时预留，worker 发布原件及派生图时已结算，待采用的 staged candidate 也是持有者（`backend/internal/creativemedia/service.go:231,257–263`、`worker.go:407–439,460,626`、`backend/internal/creativereference/projection.go:59–62`）。若复用此路径又在命令提交时加账，单块被扣两遍；哈希索引本身也不保证上传并发去重（`backend/internal/platform/store/migrations/0065_asset_digest_lookup.up.sql:2`）。raw+deflate/zstd 走现有媒体入口会在 MIME 白名单或内容探测失败（`service.go:157–160`、`verify.go:38–44,184–213`）。

**修订**：按复用媒体/专用分块两条路径列一笔账：谁预留、在哪次事务首次记账、409/TTL 后归谁、物理删除何时释放。以同哈希两次同时上传、对象删除失败后重试，核对 reserved/stored 及对象数。GC 标记先取账号写屏障，再锁 blob 并重查；删除确认时先屏障、再 blob、再更新 quota（`backend/internal/platform/store/creative_access.go:18–32`、`creative_write_gate.go:8–29`、`backend/internal/creativemedia/gc.go:226–251,315–354`）。新增写者若先锁 blob 再等屏障，可能与先拿屏障再等 blob 的 GC 互等。相同账号写者遵守屏障时已串行；文档头、候选、内容/声明→修订、多块按稳定 ID 的次序要在所选路径逐项列出。暂存 TTL、未记账 20 分钟宽限和已记账 24 小时宽限分别计时（`config.go:34–39`、`gc.go:36–42`）。

### R2 · 四项检查全绿仍可能漏掉归档原型，生成检查还会回写工作树

`.lti/config.yaml:15–23` 的 backend-check 运行 build、lint 和复杂度检查。frontend-check 从 frontend 目录执行无路径参数的 oxlint，原型在位时其中的 JS/TS 受 lint 扫描；两个 tsc 项目仅包含 src 和 vite.config.ts。前端测试只发现 `scripts/*.test.ts`、`scripts/*.test.mjs`。场景守卫遍历整个 src 的 ts/tsx/js，匹配指定标识符、导入与字符串特征；原型临时目录和归档目录均在扫描范围外。Vite 配置没有第二个生产 HTML 入口（`frontend/package.json:8–10`、`frontend/.oxlintrc.json:3–7`、`frontend/tsconfig.app.json:27`、`frontend/tsconfig.node.json:22`、`Makefile:31–35,57–61`、`frontend/scripts/creative-scene-shading.test.ts:12–24,38–49,77–92`、`frontend/vite.config.ts:49–67`）。

`generate-check` 保存原件后执行 `make generate` 再 cmp；generate 会重写跟踪文件并重建缩略图目录。生成物一致时 Git 内容可保持干净，发生漂移时会留下改写。LTI 比较命令前后摘要，发生变化就不给该次 run 记录 codeDigest（`Makefile:119–132,135–156`、`LTI/src/core/checks.ts:22–42`）。在实施候选的干净检出中归档后跑四项，比较前后 Git 状态；出现漂移保留失败输出，查明基线原因。另对候选树运行归档 README 的重放命令，断言产物和样本哈希。不要用这些机械检查替代 WebGPU 或照片验收。

实测用 0.6.0 的 `parseMountpoints(design)`、`diffMountpoints(planned, [])` 得到 planned=3、unplanned=0、untouched=3。这是模拟最终业务差异为空的输入。代码快照过滤 `.lti/`，差异按净路径计算，未触达项列入清单；研究子树也未列入默认 artifact 哈希（`LTI/src/core/git.ts:86`、`core/verify.ts:164–174,208–218`、`core/change/mountpoints.ts:73–84`、`core/verification-snapshot.ts:55–71`）。以候选 Git SHA 和 `git ls-tree -r` 钉住原型、结果及修订草案。若临时源码未跟踪，直接 `git mv` 会失败；可在最终研究目录保存源文件，临时复制到 frontend 运行，或先纳入索引再移动。README 应给出还原后可运行的入口、依赖解析目录和退出条件（`design.md:47,212,229–231`）。

### R3 · 双路线全量实现会把工作量花在相同公式上

`proposal.md:63–64`、`tasks.md:12` 将 27 模式、5 调整、组、剪贴和蒙版各做两遍；`Epic/roadmap.md:30–34` 的决策是着色写法、绑定预算、跨块和失效。两套实现分别调公式之后，输出差异很难归因于引擎。保留完整 27+5 用例和预期值矩阵。两后端先用同一输入、格式和 pass 划分，对测普通/柔光、非可分离色相、坐标溶解、曲线 LUT、隔离/穿透及剪贴蒙版；以同一次底图编辑检查失效。记录冷编译、热帧 p95、导出、包体积和误差。剩余用例走主候选或共享公式的表驱动验证，出现后端特有偏差时才扩大对照。此裁量须同步修订 AC-I0-2；不把子集结果登记为双路线全量通过。`proposal.md:93` 接受核心假设被证伪，`tasks.md:6,12–13` 却要求成功才能勾选。任务完成条件宜写成“得到可重放的通过或反例，并说明对 I1 的影响”，技术可行性继续按原阈值判定。

仓库锁定 `three@0.186.1`（`frontend/package.json:64`、`frontend/package-lock.json:5528–5529`）。`design.md:125–138` 的 8 属于内部目标，父门槛为每阶段 sampled ≤16。WebGPU 对 sampled、storage texture、storage buffer 分别限额；记录两档真实 device.limits、每 pass 绑定布局和 validation error。在 Metal 上按相同分辨率/mip 运行，注明 TSL 实际后端，禁用 WebGPU 的试验须验证实际运行 WebGL2。Safari 26.0 支持 WebGPU，具体小版本和设备实测才能确定可用限制。若胜出的是原生 WGSL，I1 单独声明二维模块规则，并保留现有场景契约；目前的 AST 匹配也无法证明任意原生 WGSL 字符串合规（`.lti/contracts/patterns.md:93–101`、`frontend/scripts/creative-scene-shading.test.ts:47–69`）。[WebGPU 限制表](https://www.w3.org/TR/webgpu/#limits) · [WebKit 发布说明](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/#webgpu)

### R4 · 接缝零误差需要同一采样参考系

`design.md:28–29,142–146` 把整图单 pass 和分块多 pass 比较。相同旋转若分别从整图 UV 与块内 UV 计算，半像素相位、mip 选择、halo、羽化邻域和中间纹理的 sRGB 转换或逐 pass 量化均可改变末位。绝对差 1 既可能是丢邻块，也可能是两条参考路径取整不同。WGSL 允许部分浮点运算重排或融合。[WGSL 浮点规则](https://www.w3.org/TR/WGSL/#reassociation-fusion)

**修订**：先在同设备、同 shader、同 pass 顺序、同 mip、同像素格式下对比整图与分块；文档整数坐标加统一像素中心，显式边界延拓、插值核、halo 和量化点。再跑旋转 15°、1.37×、羽化 16 px、块角及非整块边缘。保留整图和接缝带的 `maxAbsDiff=0`，失败保存首个差异的文档坐标、RGBA 与误差带；如硬件过滤产生差异，用相同整数 texel load/显式权重路径定位。按 `Epic/design.md:47–50,262` 分开记录同编码器连续两次解码零差、同管线 1:1 合成零差、对 PS 的独立容差。缩放视口先对齐 mip 与尺寸；JPEG/有损 WebP 的解码本来就会改变输入像素。

### R5 · 104.86 MP 分条回读仍可能在编码时耗尽内存

单张 10240² RGBA8 是 **400 MiB**；一份整图拼接再复制给 Worker 就是 800 MiB，尚未计编码器工作区、压缩输出、解码复核或 GPU 驻留。`design.md:144,150–164` 的单 GPU 缓冲 ≤256 MiB 与 JS heap 都不能给这条路径定上界。Safari 历史样本仅证实所测版本的 `toDataURL` 无 WebP 编码（R0 的 `2026-10-21-scene-webgpu-spike/discovery/research/environment.md:117`）。请求 WebP 可能回落 PNG；仅记录请求参数会把 PNG 计成 WebP。无损 WebP 默认也可丢掉全透明像素的 RGB。[HTML Canvas 序列化](https://html.spec.whatwg.org/multipage/canvas.html#serialising-bitmaps-to-a-file) · [libwebp 的 exact 选项](https://developers.google.com/speed/webp/docs/cwebp)

**修订**：每个目标浏览器记录版本、实际 MIME/文件签名、编码器、质量/透明处理；先以 α=0/1/2/16/128 彩条确认直通。按回读→Worker 输入/队列→编码→输出→验证解码分别计时，记录同时在途条数、转移/拷贝、进程峰值和失败后释放。没有可靠的精细内存指标时报告进程增量与显式分配量，分别注明。按真实照片与最坏样本跑一个完整上传/校验轮次：普通图片 50 MiB、指定场景导出 320 MiB、最大 10240²；worker 再执行尺寸检查、整图解码与派生图生成。草稿应列入 capabilities、目标范围、候选采用和旧客户端兼容，并分别测试 320 MiB 边界与超 1 B 后的清理重试（`backend/internal/creativemedia/config.go:29–42`、`service.go:81,136–139,172–195`、`worker.go:309,592`、`verify.go:255–289`、`candidates.go:100–109`、`backend/internal/creativestaging/staging.go:39–53`）。单笔保存的本地模拟截止于提交前，另报含上传、服务端确认的 p95；画笔延迟从输入到呈现，不能用提交 GPU 指令的时长代替（`design.md:152–157`）。

### R6 · PS 与快捷键的证据需要目标程序参与

`proposal.md:90` 明示本机缺 PS 2026、Edge。`design.md:183–192` 的 Node 自校无法确认 ExtendScript 对 Curves、Color Balance、保护色调与笔触的实参；错描述符可能出错或产生一张未调整的图。W3C 只规定其列出的混合模式。采集套件保留完整参数矩阵，Owner 先在目标版本出一组曲线、色彩平衡和加深/减淡哨兵图，核对效果、ICC、8 位、合成设置、笔刷路径及文件哈希，然后批跑。复杂步骤可用在目标 PS 录制的 Action 或按参数表手工操作；Adobe 的 Copy As JavaScript 产物面向 UXP，直接放进 JSX 会用错运行时。`diff-rgba.mjs` 另用刻意改动 1 个通道的 PNG 验证能报坐标和幅度。Gate #2 由 Owner 回传参考，记录 PS 版本与阈值决议后冻结；等待期间标明哪些只做了公式自校。[Adobe 描述符与录制](https://developer.adobe.com/photoshop/uxp/ps_reference/media/batchplay/) · [W3C 混合模式](https://www.w3.org/TR/compositing-1/#blending)

`design.md:196–199` 的关标签键可能先关闭探针页，页内空日志无法区分拦截与未操作。用一次性标签页、真实物理按键和页外记录，分列系统动作、keydown、替代键或按钮是否真正执行；全屏另记 lock 请求的结果。Chrome 与 Safari 录实测，Edge 列“待测/Chromium 推断”；父卡若要三端实测，由有 Edge 的端补该列。普通标签页替代入口即可验证 I1 的可达性（`Epic/roadmap.md:42–43`）。

## Nit

### N1 · 给 PhotoCraft 时间盒一个到点就能交付的结果

上游实查 `47907b0986c3e9bd42342bee476d73658bae2ec9`。已有浏览器应用依赖 egui；引擎是独立的 Rust library facade，仅编通该库可能只拿到 rlib，不能据此记录可调用 WASM 的包体积和耗时。建议工作组 4 在仓库外独立临时目录和 target-dir 中构建，2 小时检查是否能从 JS 调用一个合成/画笔样例，4 小时对编译、绑定和测量统一止损。可用最薄 cdylib 包装；只交付 SHA、依赖树、命令、raw/gzip 或首个阻塞和耗时，禁止将整套 web 应用当作引擎样本。这样也覆盖编通但无法在预算内跑完 8K 的分支（`tasks.md:18`、`design.md:168–176`）。[上游引擎清单](https://github.com/storytold/photocraft/blob/47907b0986c3e9bd42342bee476d73658bae2ec9/crates/engine/Cargo.toml#L10-L23) · [上游浏览器应用清单](https://github.com/storytold/photocraft/blob/47907b0986c3e9bd42342bee476d73658bae2ec9/apps/photocraft-web/Cargo.toml#L17-L36)

### N2 · 将八个 AC 各写成一个可映射的条目

`proposal.md:59–76` 的编号和 WHEN/THEN 各占一条 bullet。用本机 0.6.0 的 `parseAcceptanceCriteria` 实读得到 **16** 条；若 Reviewer 只提交 8 项 checks coverage，会得到 `verificationCoverageIncomplete`（`LTI/src/core/change/mountpoints.ts:48–61`、`core/verification-evidence.ts:36–48`）。批准前将编号并入各自 WHEN/THEN，可保持 11 个任务和 8 个验收证据入口。`design.md:97,99` 的块数也应取双向向上取整：8192² @256/512 分别为 1024/256，9504×6336 为 950/247，10240² 为 1600/400。

## 核验与交接

- **LTI 现状**。`lti --version` 输出 `0.6.0`；`lti status --change image-editor-spike --json` 返回 draft、proposal/design/tasks 均 done、0/11、coordination.conflicts=[]，另有 unknown。只读 `lti verify image-editor-spike --json` 返回 `stateInvalid`，要求 in-progress；四项机械检查留给实施候选。五个必审文件均在冻结 diff 中。当前 `proposal.md:4–9` 声明 behavior none，与空 specs delta 相容（`LTI/src/core/specs.ts:88,132–134`）。
- **Epic v2 交接**。`discovery/research/epic-revise-draft/` 可保留，LTI 单独解析 Change 根部契约与绑定（`LTI/src/core/verification-snapshot.ts:55–71`）。I0 在 v1 上完成终验与集成；Owner 决策后，Architect 将已选条款应用到最新父根规划文件，保留既有 architecture 条款，复核 `.lti/contracts/data.md:509` 的 MODIFY 与各 ADD 当前真值，仅在阈值或路线改变时改 proposal/roadmap。按授权执行 `lti epic revise creative-image-editor --by samson --reason <理由> --json`，提交四份根稿实际改动与 CLI 更新的父 meta，确认规划根与远端已含 v2 并交接 SHA，再建/绑定 I1 的 uses、delivers 和串行前驱。直接拷贝旧草案覆盖并行修改，或仅在局部树 revise，都可能使后续批准失败（`design.md:213`、`Epic/contracts.md:7,19`、`LTI/src/core/epic-design.ts:179–196,218–230`、`.lti/memory/lessons/2026-10-21-epic-revise-sync-planning-root.md:8`）。
- **已有后端对照实测**。从 `backend/` 运行下列命令；PostgreSQL 17 容器中六项均 PASS，两个包分别为 4.639 s 和 4.165 s，退出 0。覆盖历史恢复、上限、purge、并发持有和删除失败后仅释放一次配额。A1/A2 尚属草案；本轮没有它们的实测，也没有 8K GPU、编码器或 PS 样本数据。

```sh
go test -count=1 -p=1 ./internal/creativedocument ./internal/creativemedia \
  -run '^(TestRestoreReferences|TestRestoreUnitsUpToCapacity|TestTrashAndPurge|TestGCSerializesWithANewReference|TestGCReleasesAPurgedAssetsSpaceExactlyOnce|TestGCDeletionFailureRetainsQuotaUntilConfirmedRetry)$' -v
```
