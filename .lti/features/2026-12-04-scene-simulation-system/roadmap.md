# Roadmap

## 子项

串行推进（`policy: serial`）：前一项结案并合回 `develop` 后，下一项才进入实施；后续子项可在前项实施期间提前准备提案与详细设计。

**排序原则**：
- **先立最小可验证骨架再接复杂互动与 AI（S1a → S1b）**：把原 S1 拆为两小步——S1a 先用最轻量的刚体定长轨道贯通「模拟配置、力场、Rapier3D WASM、现行 `creativestaging` 暂存归档与 GC、服务端权威指纹与独立缓存单元、跨设备冷启动随机读帧、同机位多帧导出与 `based_on` 过时联动」；S1b 再叠加运动学推板、误差约简式刚体转关键帧、能力过滤的 `bake_simulation` 客户端任务与内置助手闭环（外部 MCP 验收挂接在 `creative-mcp-server` C2 就绪之后）。
- **再落地已设计成熟的 VFX 粒子系统与粒子资产库（S2–S3）**：S2 内部分「薄片先验（前景 Bokeh + 透明背景 + DOF 无双重虚化）→ 实体模型实例后验」两检查点；S3 以「隐藏发射面、运动蒙皮角色按帧 CPU 蒙皮求值、单层薄伞双面 CCD 碰撞、粒子资产删场景不误删 + 删资产可 GC」收口。
- **在 S5/S6 编码与冻结连续介质载荷前完成有界穿刺（S4）**：通过 4 个最具判别力的端到端实验（含整次烘焙、GPU→CPU 回读、打包上传、峰值内存、冷首帧与随机拖帧）验证并标定 S5/S6 硬件准入（含 10 个 storage buffers/stage 与内核编译 dispatch 验证）、柔体/薄片归档载荷、液体同源网格与烟雾非均匀自阴影近似。计时只供估算，准入按必要功能与正确性试跑。各阶段验证参考规模以上样例，记录物理目标、缓存尺寸、峰值及窄批次误差。
- **最后分两步交付连续介质物理（S5 布料/柔体 → S6 流体/烟雾与联合耦合）**：S5 先交付矩形布料+钉点+刚体单向碰撞，再交付柔体与导入薄片，均须通过「关闭求解器仅凭归档回放」验收；S6 分「液体与盛水容器 → 烟雾与体积光自阴影 → 双向联合烘焙与 AI 编排」三段验收。

| # | 子项 ID（暂定） | 优先级 | 本批成立的场景 | 消除的关键不确定性 | 依赖 | 交付契约 |
|---|---|---|---|---|---|---|
| S1a | `scene-sim-cache-rigidbody` | **P0** | **统一模拟缓存底座 + 刚体核心闭环**：<br>1. `scene.simulation` 全局配置、力场 `force_field`、刚体组件 `physics.rigid_body`（Active / Passive / Kinematic 静态配置与预设）及 Rapier3D WASM 求解（选定精确确定性构建变体，先验证 20 刚体落位堆叠与空心容器被动碰撞）；<br>2. 复用现有 `creative_uploads` + worker 静态检验 + `creative_upload_candidates` / `creativestaging` 交接归档不可变 `simulation_cache` 修订（S1a 仅冻结 `SIMC` 公共头与刚体定长轨道），按修订全量收集 `creative_document_content_refs` 并接入 `creativemedia/gc.go` 白名单；<br>3. 服务端权威物理输入指纹（含祖先分组变换与边界键，排除纯外观字段）、单域并发单元 `simulation_cache:<domain_key>` 与预期绑定代次防迟到覆盖、浏览器单持久化本地缓存 + Range 按帧读；<br>4. 时间线默认区间纳入模拟范围、单帧模拟状态贯通 `shotSceneKey` 与服务端渲染指纹及动态对焦事实，验收「纯模拟、同机位两分镜、移动书签、对焦下落物体、清空本地缓存跨设备回放、连续重烘→清绑定→历史恢复→彻底删场 GC」（AC-1、AC-2 前半）。 | `creativestaging` 归档与 GC 全链路一致性；Rapier3D WASM 确定性构建选型与跨架构重算误差 vs 归档回放一致性；同机位多帧导出 `shotSceneKey` 与渲染指纹无漏报；旋转/非均匀缩放父组与世界/局部坐标换基正确性（design U1、U2）。 | 无 | `glossary: ADD 场景模拟世界`<br>`glossary: ADD 模拟缓存`<br>`glossary: ADD 力场`<br>`patterns: ADD 场景多物理模拟与缓存求值`<br>`architecture: ADD 场景模拟与缓存底座`<br>`data: ADD 场景模拟世界与刚体配置`<br>`data: ADD 模拟序列缓存`<br>`api: ADD 场景模拟配置与缓存命令` |
| S1b | `scene-sim-agent-bake` | **P0** | **运动学推撞 + 刚体转关键帧 + AI `bake_simulation` 闭环**：<br>1. Kinematic 刚体随关键帧运动推动 Active 刚体堆；<br>2. 误差约简式「烘焙为普通关键帧」（保留碰撞转折与首末帧、换算相对父组局部变换、超 20,000 键或 512 KiB 快照上限原子拒绝且不解除原刚体驱动）；<br>3. 新增 `bake_simulation` 客户端任务（能力过滤 `SKIP LOCKED` 认领、沿用 10 秒续租、进度回报、输入变化落持久化 `failed(sim_input_changed)`）、更新 `creative_agent_tool_tasks` CHECK 与场景任务收尾触发器、紧凑物理诊断摘要（总回执 ≤ 32 KiB 含推荐帧与推荐模式）；<br>4. 打通内置助手 `edit_scene → bake_simulation → render_view` 完整闭环，验收「清除后迟到完成、两标签页并发重烘、摄影师与助手交错撤销」；外部 MCP 工具共用领域实现，其双助手端到端验收在 `creative-mcp-server` C2 合入后放行（AC-2 后半、AC-6）。 | `bake_simulation` 认领能力过滤与无合格设备诊断体验；输入变化持久化失败 vs 丢租 409 区分；紧凑摘要在 64 KiB 回执限制下的信息充分度；误差约简关键帧视觉保真度（design U10）。 | S1a（外部 MCP 验收另前置依赖 `creative-mcp-server` C2） | `data: ADD 模拟烘焙客户端任务`<br>`api: ADD 模拟烘焙任务与转关键帧接口` |
| S2 | `scene-particles-core` | **P0** | **通用 VFX 粒子核心 + 8 大预设 + 实体/自定义 3D 模型实例**：<br>1. 独立 `kind = "particles"` 物件与 8 大内置预设（分两检查点：先薄片雨雪/灰尘/火花/光斑，再实体玻璃碎片/花瓣/羽叶与自定义多材质槽模型实例）；<br>2. 明确移动发射源在 `freeze` / 预热 / `time_scale` 下的采样时刻语义，接入 S1a 统一缓存（物理指纹排除粒子纯外观字段）、场景力场与刚体单向碰撞；<br>3. 薄片前景解析式散景 Bokeh 与透明背景预乘覆盖率（与全屏 DOF 对比确认无双重虚化、遮挡物边缘无穿帮）（AC-3 前半、AC-6）。 | 10k、20k 薄片 / 2k 实体及更大规模的缓存体积与解码峰值内存；前景 Bokeh 与 `render/dof.ts` 及透明背景叠加观感（design U3）。 | S1b | `glossary: ADD 粒子发射器`<br>`patterns: ADD 场景粒子确定性模拟`<br>`data: ADD 粒子物件`<br>`data: ADD 内置粒子预设目录`<br>`data: ADD 粒子实体模型实例`<br>`api: ADD 场景粒子命令与读写` |
| S3 | `scene-particles-surface-assets` | **P1** | **粒子按帧蒙皮表面发射 + 双面网格 CCD 碰撞 + 粒子资产库**：<br>1. 复用 `rig/skin.ts` 纯函数对关键帧动画中的蒙皮角色按子步显式 CPU 蒙皮求值（不依赖播放期冻结的 `userData.posed`），验收「隐藏发射面、运动角色剑身火花、单层薄伞双面三角形 CCD 挡雨」；<br>2. 新增 `particle` 内容与个人资产库（保持 `creativescene → creativelibrary` 单向依赖；`creative_content_revision_refs.role` 在现行基础上追加为 `IN ('texture','character','model')` 不破坏角色卡；剥离局部软引用、查重复用、删来源场景仍可加载且删资产后可 GC 回收）（AC-3 后半、AC-6）。 | 运动蒙皮角色逐帧求值与薄伞高速雨滴 CCD 性能；粒子资产缩略图标准预览盒取景辨识度（design U4）。 | S2 | `data: ADD 粒子表面发射与网格碰撞`<br>`architecture: ADD 粒子资产与表面耦合`<br>`data: ADD 粒子资产`<br>`api: ADD 粒子存入资产库` |
| S4 | `scene-sim-xpbd-spike` | **P1** | **WebGPU XPBD 连续介质与渲染融合有界穿刺（原型留在 `discovery/`，不合入产品代码）**：<br>以 4 个高判别力端到端实验（记录整次烘焙、GPU→CPU 回读、打包上传、峰值内存、冷首帧与随机拖帧）锁定 S5/S6 方案：<br>1. **Rapier 浮体 × 液体双向交换**：偏心浮体上浮与转动、同步步进成本与联同失效机制；<br>2. **蒙皮角色动作驱动薄布**：CPU 蒙皮碰撞网格/骨骼代理防穿透与薄壳处理；<br>3. **柔体扭转后清空本地缓存仅凭归档重建**：定案柔体与任意薄片的 `SIMC` 载荷（渲染顶点位移 vs 控制点+四元数）；<br>4. **同一水/烟帧在 WebGPU 与 WebGL2 冷启动导出**：验证液体同源等值面网格质量与耗时（并决定是否需要额外 `SurfaceField` 预览）、烟雾接入 `render/volumes/` 后的非均匀密度自阴影近似与 Metal ≤ 16 纹理绑定数，以及 WebGPU 10 storage buffers/stage + 256/1024 workgroup 实际编译运行准入门槛。 | `design.md` 未决事项 U5–U9；所有可能推翻缓存格式或渲染边界的硬件与算法假设在 S5 编码前彻底消除。 | S3 | 无（实测结论写入 `discovery/research/`，经 Epic 修订回填 S5/S6 数值阈值、载荷编码与渲染方案） |
| S5 | `scene-sim-cloth-softbody` | **P1** | **WebGPU XPBD 公共求解核 + 布料与柔体模拟**：<br>1. 补齐 `render/gpu.ts` 设备能力申请（workgroup、10 storage buffers/stage 与代表性内核编译试跑探测）与 WebGPU XPBD 公共核（`ParticleSystem`、`HashGrid`、`Accumulator`、`SimLoop`、Worker BVH-SDF + 薄壳碰撞代理）；<br>2. 分两段交付：先矩形布料基础体、可重复钉点与刚体单向碰撞，再交付柔体与导入薄片网格；<br>3. 同一目标帧验证 `lit`（含不透明 Realtime GI）、阴影、`clay`、`line` 几何重合；关闭求解器仅凭归档在 WebGPU 与 WebGL2 冷启动回放与导出通过方算完成（AC-1、AC-4、AC-6）。 | 复杂布料防自穿透与 `render/trace/` 切帧 BVH refit 开销；柔体/薄片跨设备归档重建精度。 | S4 | `patterns: ADD WebGPU连续介质求解与缓存回放`<br>`data: ADD 布料与柔体模拟配置`<br>`architecture: ADD 连续介质布料与柔体子系统` |
| S6 | `scene-sim-fluid-smoke` | **P1** | **流体（液体 + 动态烟雾）与双向联合耦合**：<br>分三次验收：<br>1. **液体与盛水容器**：`fluid_domain` / `fluid_source`、PBF + 黏度 + 表面张力、同源等值面网格在 WebGPU 与 WebGL2 冷启动导出及 `clay`/`line` 一致（若 S4 证实必要则叠加视口实时预览）；<br>2. **动态烟雾与体积光**：稀疏 3D 密度场接入本地 `render/volumes/`（沿用单批基线并验证跨批贡献）+ 非均匀密度沿光自阴影近似；<br>3. **双向联合烘焙与 AI 编排**：显式开启 `two_way` 耦合时，液体 × 浮体刚体 × 承水布料共享物理时钟与联合烘焙身份，验收「改水密度 + 移杯子 → 关联轨道共同失效、无关域保持有效、助手解释重算范围并按 `lit` 回看同一帧」（AC-1、AC-5、AC-6）。 | 双向耦合同步精度与烘焙耗时；烟雾非均匀自阴影视觉与纹理预算；AI 多域联合编排准确度。 | S5 | `data: ADD 流体与动态烟雾模拟配置`<br>`architecture: ADD 流体与动态烟雾子系统` |

### 验收责任

- 每个子项完成时按各自 `proposal.md` 执行定向单测、集成测试与真实浏览器场景验证（遵守 `AGENTS.md` 分层门禁与 `.lti/memory/attention.md` 串行约束），由 owner 明确接受后结案。
- 以下主观物理自然度与视觉画质项**必须由 owner 实机操作或并排看图把关**，自动化测试通过不等于验收通过：
  - **S1a / S1b**：多刚体堆叠落位自然度、时间线缓存条与失效提示直觉、同机位多帧导出与动态对焦一致性、AI 调 `bake_simulation` 自主摆出自然散落构图的效果；
  - **S2 / S3**：雨丝快门感、前景雪花/灰尘 Bokeh 与全屏 DOF 对比（无双重虚化）、透明背景火花无黑边、玻璃碎片折射切面、运动角色剑身火花贴合度、薄伞挡雨边界与粒子资产缩略图辨识度；
  - **S5**：桌布/窗帘垂坠褶皱与风吹质感、柔体扭转回弹、关闭求解器冷启动回放以及 `lit`/`clay`/`line` 几何重合度；
  - **S6**：倾倒水花/蜂蜜拉丝形态、液体等值面网格透射与阴影观感、动态烟雾非均匀自阴影体积光感、以及双向耦合与 AI 复合搭景端到端走查。
- S6 归档后，按本 Epic `proposal.md` AC-1 至 AC-6 执行整体验收。

## 与其他 Epic 及活动变更的关系

- **`scene-particle-system`（`proposed`，0 个子项）**：本 Epic 完整继承其需求、8 大预设、光学散景与粒子资产设计，并升级至统一时间线缓存与多物理体系。本 Epic 获 owner 接受后，由 owner 依次执行 `supersede scene-particle-system` 与 `activate scene-simulation-system`。
- **`scene-shot-keyframe-decoupling`（`closed`）**：本 Epic 直接建立在其已交付的独立时间线、连续播放、按帧求值与 `based_on.frame` 导出底座之上；S1a 同步将模拟帧区间纳入 `effectiveRange` 默认播放范围。
- **`scene-transparent-background`（`closed`）**：S2 粒子着色与 S6 液体/烟雾渲染严格遵循既有透明背景预乘覆盖率与 `alpha = 0` 空背景契约。
- **`creative-mcp-server`（`active`，C2 `mcp-write-generate` 尚为 `draft`）**：
  - 现行外部 MCP 仅开放 6 个只读工具，缺少外部写入、连接归属、撤权与 `wait_tasks` 等待协议；
  - 因此本 Epic **S1b 先完成内置助手全闭环与共享领域工具**，**外部 MCP 双助手端到端验收明确以 C2 合入为前置条件**，不绕过 C2 伪造外部运行身份；共享 `creative_scene_jobs` 变更按 `develop` 最新基线协调合入。
- **`scene-render-quality`（`active`，Q1 待开工）**：
  - 本 Epic 不覆盖其持有的 `architecture: MODIFY 场景模块`、`patterns: MODIFY 场景着色写法`、`data: MODIFY 场景文档`；
  - 尊重其「透射玻璃与体积走光栅/阴影贴图，不进不透明世界空间 BVH」边界；不透明布料/柔体天然受益于其光追软阴影与 Final Gather，透射液体深度/折射扩展与烟雾纹理槽（Metal ≤ 16）在 S4 穿刺中与该 Epic 明确分工。
- **`scene-agent-modeling`（`active`）与 `scene-pose-system`（`active`，剩 S6）**：
  - 共用 `rig/skin.ts` 蒙皮求值纯函数、模型根空间与场景诊断用语，各自维护自身写入口；不覆盖活动 Epic 的 `MODIFY` 契约。

## 远期演进（不在本 Epic）

- **时间线视频渲染导出（MP4 / WebM 序列帧编码）**：复用本 Epic 交付的多帧模拟缓存，后续单独立项。
- **刚体实时破碎（Voronoi Fracture）、空心动态刚体自动凸分解（VHACD）与多关节机械约束（Hinge / Ball / Motor）**：在 S1 Rapier3D 底座上按需增量扩展。
- **粒子次级子发射器（Sub-emitter）与角色毛发梳理（Hair / Grooming）**：后续独立规划。
