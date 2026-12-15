<!-- 当前为 Epic 修订草稿。批准和重新绑定后由 Q6 完整交付以下四项。
前三项按整节替换，实施和结案时复核主线新增内容。API 条目只描述已有接口上的字段扩展。 -->

## architecture: MODIFY 场景模块

### 职责与边界
- 依赖通用文档底座（`creative-document-foundation`）：场景以文档类型端口注册为 `scene` 类型，读取、命令、回收站和历史都走通用入口。
- `backend/internal/creativescene`：
  - 场景快照的 schema 校验、单元版本与命令应用、恢复。
  - 模型提交（消费暂存上传，写 `model` 内容）。
  - 客户端任务生命周期、导出编排。
  - 场景助手工具的领域入口（`read_scene` 按帧读取与返回关键帧；`edit_scene` 纯书签分镜操作与按帧写关键帧）。
  - 场景引用图片的校验与持有登记（修订 v17）：快照里出现的图片修订校验账号、种类和可展示性，登记进引用表；收集入口集中在一个函数里，后续物件类型（`cg-composite` 的人片卡片、原片背景）在这里加入口。
  - 材质资产的存入（修订 v17）：写 `material` 修订、持有关系和资产，复制语义同模型资产。
  - 分镜标记（`timeline` 单元）与关键帧通道（归入各自属性单元）的独立校验和命令应用，二者在数据、并发与命令语义上完全解耦。
  - 按帧求值（`patterns: 关键帧求值`）：无 I/O 的纯函数，供渲染指纹、导出放置和助手读取使用。服务端只算属性值，不做蒙皮、不渲染。
- 不职责：执行几何代码、渲染、画布节点的布局规则（调用画布命令层完成）、读取或处理图片像素（修订 v17）。
- 依赖方向：`creativeagent` → `creativescene` → `creativecontent` / `creativestaging` / `creativecanvas`（命令层）/ 通用文档层 / `platform/store` / `platform/realtime`。`creativescene` 不 import gin（ADR-003），`gin.Context` 不下穿。客户端任务到达终态时，`creativescene` 经自己定义的端口通知 `creativeagent`（进程启动时注册实现），不反向 import。画布读取导出图节点时，`creativecanvas` 经自己定义的端口问 `creativescene` 这张图是否过时（进程启动时注册实现），`creativecanvas` 不 import `creativescene`。
- 前端 `frontend/src/creative-scene/`：
  - 编辑器外壳（R3F）、场景状态（快照 + outbox + 撤销栈）、沙箱宿主、渲染端（客户端任务执行器）、材质库。
  - 页面级图片缓存（按媒体票据读原图、各 GPU 设备共用纹理对象、离屏出图前等图片就绪，修订 v17）。
  - 导出器（支持按分镜批量导出与按指定帧摄像机导出）。
  - 时间线面板与按帧求值的 TS 实现：视口、渲染端和导出都只消费求值后的场景；「已改未记录」等本地草稿只按绝对帧号存在于编辑器，不绑定分镜、不写入快照；分镜行独立承载同帧聚合书签与机位切换，不干涉关键帧。
  - 编辑视图嵌入画布的同一个助手面板。
  - 渲染端不依赖编辑器外壳：画布页在认领到任务时按需加载它，摄影师不打开场景也能让助手搭建；没有任务的画布页不加载 3D 引擎。
- 渲染、烘焙、截图、导出只在浏览器完成；服务端不渲染。服务端经客户端任务派发工作，经暂存上传接收产物。
- 实时 GI 清晰度、探针抗漏光与逐像素追踪层（`scene-render-quality`，取代 `scene-traced-lighting`）：
  - **清晰度与抗锯齿**：实时 GI 视口在运动中通过经本地修复验证的时域超分或分辨率解耦输出设备原生分辨率画面，在 AgX 色调映射后接带除零与覆盖率守卫的温和 RCAS 锐化；导出与 `render_view`（多帧累积路径）绕过 TRAA 递归历史涂抹，由独立相机 Halton 抖动所有者配合多帧等权累积实现真 SSAA，并按实测策略收紧/绕过反射强空间模糊与明确 SSR 多反弹历史。
  - **探针抗薄墙漏光与粗糙反射回退**：世界空间 DDGI 探针保持线性 FP32 历史并在全部图集写入点（含天空尺度重标定与边界）执行统一编码/解码、平方前归一化深度矩与非负方差、拆分几何法线与辐照度查询方向并约束防穿墙重定位；运动视口中高于补追粗糙度阈值的屏幕外反射经材质高光响应接入探针光泽回退替代无遮挡环境贴图。
  - **逐像素追踪层**：光追底座构建时，经 `render/trace` 暴露的最小有限距离可见性与可配置一阶采集接口，从不透明预通道深度与几何法线出发逐像素发光线。**光追阴影**朝 `shadowBudget.ts` 选出的全部投射阴影灯（含 `size = 0` 与有尺寸灯）的物理发光面取点发阴影射线生成每灯标量平均可见性遮罩，光照通道在不透明 GI 材质的每灯最终可见性层读遮罩（不绑阴影贴图、不受旧阴影贴图视锥裁切），半透明与体积沿用阴影贴图；公共阴影贴图路径（`cubePCSS`，工作台与实时 GI 共享）同步具备坡度自适应深度余量。**逐像素 Final Gather** 朝半球发一阶漫反射光线，命中点读加固探针承接二阶及以上反弹，同一份采集结果同时供给镜面可见画面 `seen` 与最终合成，作用于预通道不透明且经 `giSplit` 拆分的像素（排除 blend/transmission）且不重复叠加屏幕 AO。
  - **视口静止精化**。运动时沿用交互路径，稳定且资源就绪后零重编译切换至原生像素比累积。相机、光照或其他场景成像输入变化立即作废历史。收敛或无法精化时完成可用绘制后停绘。
  - **独立后处理**。渲染设置按场景保存辉光开关与数值，视口精化、材质光照导出和助手回看共用规则。后处理只读已确认的 HDR 画面，更新设置不重置光照、探针、景深或样本。离屏按任务独立拍摄。编辑辅助层在成片之后合成，后处理不进入场景照明或反射。
  - **状态归属与隔离降级**：以上缓冲与遮罩均为渲染端 GPU 派生状态，不随场景持久化。文档只记录用户选择的设置。光追底座不可用（兼容模式、设备不支持、场景超容量）时退回屏幕空间；单个新增追踪 pass 编译或运行失败仅关闭该失败 pass 并保留可用探针与反射（导出中途降级须样本清零重出，绝不混帧），均在渲染选项卡说明，不改写场景。

### 关键数据流
- 手动编辑：编辑器 outbox → `POST /creative/documents/{id}/commands` → 新文档修订 → 账号失效通知 → 其他标签页重读。
- 助手写模型 / 截图 / 导出：工具创建客户端任务 → 运行进入 `waiting_client` 并释放槽位 → 渲染端（场景编辑视图，或按需加载渲染模块的画布页）认领、执行、暂存上传 → 完成任务 → 同事务落结果并让运行继续。
- 导出：
  - 渲染端按分镜（取分镜帧号与绑定摄像机）或按摄像机与指定帧号对快照求值、出图并暂存上传。
  - 摄影师手动导出时调 `POST /creative/documents/{id}/scene-exports`；助手导出（`export_shots`）把图片清单随完成任务提交，在完成事务里放置。
  - 两条路径走同一个放置流程：服务端对该修订按同一帧求值、算渲染指纹，画布命令层建图片节点，写入 `based_on`（含 `marker_id` 与 `frame`）。
  - 读画布时经上述端口，对当前快照按该分镜当前帧或 `based_on.frame` 求值，计算导出图节点的过时状态。

## patterns: MODIFY 场景着色写法

- **线性累积与独立后处理**。最终质量的光照图在景深和等权采样之后发布经校验的只读 HDR 纹理。后处理入口只绑定这份纹理，不能沿节点依赖重入场景绘制。原图代次和效果版本独立校验，只有最新结果可展示。后处理只回收自有目标、材质与占位纹理。
- **标准辉光**。用尚未应用的曝光倍数换算高亮，按取景区域提取、多级模糊，恢复尺度后只回加 RGB，保留 alpha，再做夜景外观、AgX 和输出转换。关闭、强度零、透明背景、交互与非目标通道均跳过提取、模糊及回加。辉光不能修改探针、反射、测光和与效果无关的样本。材质、追踪、全屏各阶段分别满足 16 张纹理限制。

- **约定**：
  - 适用范围：`frontend/src/creative-scene/`，以及所有渲染场景或模型的前端代码（模型缩略图、资产 3D 预览）。
  - 渲染器只从渲染器创建入口获得（`WebGPURenderer`，WebGPU 不可用时自动改用它的 WebGL2 后端），其他代码不直接创建渲染器。
  - 着色只用 TSL（`three/tsl`）：材质用节点材质（`*NodeMaterial`），或由渲染器自动映射的内置材质；后处理用 `RenderPipeline` 和节点。不使用 `ShaderMaterial`、`RawShaderMaterial`、`onBeforeCompile`，也不写 GLSL / WGSL 源码字符串（包括 `glslFn`、`wgslFn`、`wgslTagFn`）。例外只有以下几处（`scene-world-space-gi`）：
    - npm 依赖 `three-mesh-bvh/webgpu` 的 BVH 遍历是 WGSL（owner 2026-10-23）；
    - `render/trace/` 里一个调用它求交的包装模块：在 three r186 上，库的求交不能从 TSL 直接调用，包装模块只构造参数、声明局部结果、按值返回，不写任何着色逻辑（修订 v3）。上游提供可从 TSL 调用的版本后删除。
  - 程序化材质预设是 TSL `Fn`：输入只有对象空间位置（米）、对象空间法线、参数 uniform、像素尺度和宽度函数，输出 `{albedo, roughness, metalness, height, emission}`；不读取渲染器状态、屏幕坐标、帧序号或时间。函数体里不直接调用屏幕导数（`fwidth`、`dFdx`、`dFdy`）：抗锯齿需要的宽度经输入的宽度函数取得，光栅路径传 `fwidth`（生成的着色与改动前相同，已发布预设的外观不变），光线命中点（屏幕外，没有屏幕导数）传由光线锥合成光线微分、再取有限差分得到的宽度，像素尺度同样按光线锥估计（`scene-world-space-gi`）。材质函数的输入在 TSL 的 `Switch` 之前存成变量（见下文「分叉之前先存成变量」）。凹凸由 `height` 在预设函数之外求得；程序化预设的凹凸在命中点不做，材质贴图的法线在命中点照做（`scene-editor-3d` 修订 v17，见下一条）。
  - 已发布的预设外观不变，改外观发布新版本（沿用材质目录的规则）。
  - 材质贴图（`scene-editor-3d` 修订 v17，C5c1）：
    - 映射（三平面投影、UV）、法线解码与混合、透明裁切只写一份（`materials/maps.ts`），光栅和光线命中点各自传入采样方式：光栅用隐式导数，命中点一律 `.grad()`，梯度来自光线锥微分。
    - 三平面投影的三个轴无条件采样，再按权重混合，不按权重分叉（见下文「分叉里不放隐式导数的采样」）。
    - UV 模式按变换后的贴图坐标（旋转、`repeat` 之后）求切线框架：光栅用屏幕导数，命中点用三角形三个顶点。不用 three 的 `normalMap` 和几何体的 `tangent` 属性，因为它们只认原始 `uv()`，贴图旋转后凹凸方向会错。
    - 纹理绑定预算（每个着色阶段 16 张，WebGPU 默认值，three 为每张纹理另配一个 sampler）：每套材质最多 3 个贴图绑定（基础色、法线、ORM 打包），普通表面的阴影贴图最多 8 张（过渡做法，最终方案另立 change）。同一个 `Texture` 对象只占一个绑定，所有占位图共用同一个对象。材质阶段、追踪阶段与全屏合成/后处理阶段（按视口含贴图材质、clip、体积、Bloom 与辅助对象的最重路径计）各自严守每阶段 $\le 16$ 张纹理上限；不透明 GI 材质走光追阴影遮罩时仅绑定遮罩纹理、不得同时绑定阴影贴图，全屏合成超限时拆分为独立 RTT pass，均在本机 Metal GPU 分别验证。
  - 按像素分叉的控制流里，不放依赖隐式导数的纹理采样。
    - **范围**：
      - 分叉指条件随像素变化的 `If`、`Loop` 里的提前退出，以及条件不是常量的 `select`：three 把这种 `select` 编成 if/else；
      - 依赖隐式导数的采样，指 `texture()` 不带 `.level()` 或 `.grad()` 的采样，以及深度比较采样。
    - **原因**：
      - WGSL 规定这类采样只在一致的控制流里有定义，而 three 生成 WGSL 时关掉了 `derivative_uniformity` 诊断，所以编译不报错；
      - 没进分支的相邻像素，坐标为零或未定义，导数随之为 NaN；
      - 结果是整块纯白或纯黑。
    - **写法**：在分叉之外无条件采样，再用算术（`mix`、`step`）选择；或者显式指定 LOD。
    - **验证**：这类错误 SwiftShader 不复现，要在本机 GPU 上验证。

    出处：`scene-world-space-gi` 修订 v5；来源是 2026-10-26 体积雾的纯白（`f3c4807f`）。
  - 分叉之前先存成变量：按像素分叉的控制流里共用的表达式，在分叉之前存成变量（`.toVar()`）。
    - **范围**：
      - 分叉与上一条相同：`Switch`、条件随像素变化的 `If`、`Loop` 里的提前退出，以及条件不是常量的 `select`；
      - 共用指几个分支（包括循环展开出的几份分支）用到同一个节点，也包括作为参数传进函数的表达式，例如 `dir.negate()`。
    - **原因**：
      - TSL 在第一次构建某个表达式的分支里把它存成变量，只在那个分支里赋值；
      - 其他分支读到的是没赋过值的变量，编译不报错；
      - 结果是数值错了，而不是整块纯白或纯黑，所以更难发现。
    - **写法**：在函数入口或分叉之前存成变量，函数收到的参数也一样。
    - **验证**：写不成静态检查。调整分叉的结构（例如调换分支顺序、加提前退出）时，在同一个着色器里算出新旧两种写法，逐像素对照。

    出处：`scene-world-space-gi` 修订 v6。来源是 S2 任务 7.0：探针逐级回退只调换了累加顺序，`thin-wall@level2` 就从 +13% 变成 +34%。原因是传进来的视线方向只在第一级的分支里赋了值。
  - 需要随帧变化的量（TRAA/TAAU 抖动、时域噪声、逐像素追踪采样序列）只取渲染器创建入口提供的帧序号（及像素坐标）；不读墙钟时间，也不依赖渲染器自己的 rAF 计数。每张导出图从帧序号 0 开始；跨帧累积的状态（探针、反射历史、累积缓冲）在这时一并清空。导出与静止精化的多帧累积路径（`accumulate: true`）绕过 TRAA 的递归历史混合，由唯一相机抖动所有者按独立于预热/稳定帧的有效样本序号施加并成对恢复 Halton 偏移（同步向 `velocity` 提供未抖动投影），配合可重置的等权平均累积，确保真 SSAA 覆盖与结果确定（`scene-render-quality`）。
  - 预计算表（LUT，例如物理大气的透射率、多次散射、天空视图和空气透视）用全屏片元 pass 写入 `RenderTarget`，3D 表写入 `RenderTarget3D` 的各层或拼成 2D 图集；不用 compute 写存储纹理。理由是 WebGL2 后端的 compute 由 transform feedback 模拟，只能写存储缓冲。
  - 默认两个后端都支持。只支持 WebGPU 的功能须经所属 Epic 修订确认，并按统一规则降级和认领（`scene-world-environment` design「只支持 WebGPU 的统一规则」）。已确认只支持 WebGPU 的：实时 GI 的世界空间追踪层（`scene-world-space-gi`）及其之上的逐像素追踪层（`scene-render-quality`，降级与认领方式沿用「能力与容量」）。
  - 光追（实时 GI 的世界空间追踪层、逐像素追踪层，以及将来的路径追踪）：场景的 BVH、材质表、求交、最小有限距离可见性与命中点/一阶采集着色只经光追底座（`render/trace/`）获得，每个渲染设备一份、跨导出图复用。命中点着色使用与光栅相同的材质参数和预设函数、灯光 uniform（含预曝光）和场景环境贴图，阴影朝灯光发阴影光线（屏幕外的命中点不在视锥拟合的阴影贴图覆盖范围内）；命中点的光照模型是与光栅等价的另一份实现（three 的光照模型只在材质构建时运行），由同一表面的光栅对照测试把关。只支持 WebGPU 的光追可以用 compute 写存储缓冲和存储纹理（上一条对 LUT 的限制只针对两个后端都要运行的预计算表）。DDGI 探针保持线性 FP32 历史并在全部图集写入点（常规更新、天空尺度重标定与边界拷贝）执行统一编码/解码协议，深度矩按级最大距离在平方前归一化存储并以非负方差判定 Chebyshev 可见性，几何法线与辐照度查询方向分开传递（`scene-render-quality`，具体编码参数按批准设计实测定档）。为它重新标定的常数（SSGI 增益、环境光填充、收敛帧数、时限）只在对应层构建时生效，其余情况保持原值。为性能做的几何简化只用在画面上看不出差别的地方：漫反射探针的光线追误差受控的代理（按 ε 简化，由画质对照把关），锐利反射和将来的路径追踪追原始几何，逐像素追踪按批准设计与实测结果选档；规模超出设备容量时逐档降级并明确提示，不悄悄降低画质（`scene-world-space-gi` design I8）。导出和 `render_view` 等光追底座就绪后才开始计帧，结果不随构建快慢变化。
  - 深度语义约定（`scene-render-quality`）：所有读取深度判断背景/前景、比较遮挡或重建世界坐标的自定义与 fork 着色节点一律区分原始设备深度、近远比较深度与 view-Z 三种用途，并经统一深度辅助函数处理，不得硬编码 `depth < 1.0` 或正向深度方向，确保双后端及（若启用）反向深度行为一致。
  - 物理天空下光照按物理单位（亮度 cd/m²，平行光照度 lux，点光和聚光 cd），光源强度在送进 GPU 前乘以曝光系数（预曝光）；天空 LUT、空气透视和环境贴图等环境派生数据按「环境相对单位」存储（乘以只取决于环境的 s_env），每个观看者再乘以相对系数；天空、灯光和材质写入 HDR 缓冲前钳到 60 000。这样 RGBA16F 缓冲在正午不溢出，夜里也不下溢（`scene-world-environment` design「物理单位与曝光」）。着色代码里不写绝对亮度的常数；绝对量只出现在 `world/exposure` 和 `world/atmosphere` 的 CPU 端。
  - 环境类效果（天空、太阳光、天空光照、空气透视、体积，以及将来的云和地表效果）取同一份天体方向、大气 LUT 和曝光，不各自近似。天体位置只由文档字段算出，不读当前时间。
  - 第三方 3D 组件（drei 等）只用不含自定义着色器的。引入新组件前先确认它能在 `WebGPURenderer` 下运行，再加入静态检查的白名单。
  - three 锁定精确版本；升级时重跑迁移等价对照（`scene-webgpu-renderer` AC-1 的参考场景集）。`three-mesh-bvh` 和 `meshoptimizer`（直接依赖）同样锁定精确版本；升级时重跑 `scene-world-space-gi` 与 `scene-render-quality` 的参考场景对照，并核对 `three-mesh-bvh/webgpu` 的不稳定接口（包括项目用到的非公开扩展点）。
  - fork 进项目的 three 节点和着色代码（正交 GTAO、天空、SSGI、SSR，以及 `scene-render-quality` 起本地扩展或修复的 AA/TAAU 与 RCAS 封装）在文件头注明上游版本和改动的行；升级 three 时逐个与上游比对。`three-mesh-bvh` 的增量打包用子类扩展，不 fork（修订 v3），依赖的非公开接口在文件头列出。
  - three r186 在 compute 阶段的限制（`TextureNode.grad()`、PMREM 的环境旋转）由 `render/trace/` 里一个限定范围的补丁模块处理：只改 compute 阶段原本会报错的分支，光栅着色器不受影响；文件头注明上游版本、改动的方法和对应的上游 issue，升级 three 时先检查能否删除（`scene-world-space-gi` 修订 v3）。按论文或外部示例自写的着色代码（Hillaire 物理大气、DDGI 探针抗漏光、Catmull-Rom 5-tap 重采样）在文件头注明参照的论文和示例版本。
  - 透明背景渲染钩子（`scene-transparent-background`）：对 `NodeMaterial.prototype.setupFog` 与 `PhysicalLightingModel`（透射材质 `(1 - F)` 覆盖率与 `finish` 镜面高光 alpha 下界）的扩展须严格按当前渲染通道的 `builder.context` 标记门控（仅透明主场景 pass 及对应的预编译入口注入稳定的派生 `contextNode`，隔离着色器缓存键），确保不透明导出、非最终渲染视口与 `render_view` 编译出与上游完全一致的着色器；GI 主画面的去底由独立的 `transparentBackground` 字段控制，保留 Three 的 `PassNode.transparent` 半透明绘制队列语义。四通道 SMAA 边缘检测与本地透明 AA/TRAA 子类只用于透明模式；TRAA 子类局部移植 `setup` 的 resolve 建图并继承上游历史资源管理，保证空邻域精确零与四维覆盖率裁剪；RCAS 锐化须具备纯黑/纯白零分母守卫并受透明覆盖率约束，透明背景导出关闭 Bloom。玻璃的本地 `start` 从原始折射采样取得背景 alpha，保留透射 RGB 和上游光照顺序。上述位置注明 `three 0.186.1` 上游文件与行号并由单测守卫，升级 three 时逐项核对。
- **为什么**：`WebGPURenderer` 只接受节点材质。只有一份着色源码，WebGPU 和 WebGL2 两个后端以及将来的 compute 路径追踪器才能共用同一份定义，不会出现两套实现的外观漂移；预设写成不依赖渲染器的纯函数，才能在 compute 着色器里复用。
- **不适用于**：不做 3D 渲染的 2D canvas（例如画布页的生成遮罩用 2D context）；沙箱里的几何代码只生成几何、不渲染。
- **检查**：`make check-frontend` 中的静态检查（`scene-webgpu-renderer` R1 交付）：`frontend/src` 里出现 `WebGLRenderer`、`WebGLRenderTarget`、`ShaderMaterial`、`RawShaderMaterial`、`onBeforeCompile`、`ShaderLib`、`ShaderChunk`、GLSL 模板字符串、`three/examples/jsm/postprocessing/*`、`three/addons/objects/Sky.js`、非 WebGPU 版的 `lines/*`，或白名单以外的 drei 组件时失败。`frontend/src/creative-scene/world/` 和 `render/` 里出现 `Date.now()` 或无参的 `new Date()` 时也失败（`scene-world-environment` W2 交付；节流用的 `performance.now()` 不影响画面，不在此列）。`frontend/src` 里出现 `wgslFn` 或 `wgslTagFn` 时同样失败，`render/trace/` 的包装模块除外（`scene-world-space-gi` S1 交付）。「分叉里不放隐式导数的采样」「分叉之前先存成变量」和「16 纹理绑定上限」写不成静态检查，由在本机 GPU 上运行的定向 e2e 把关。
- **例子**：
  - `frontend/src/creative-scene/materials/patterns.ts` 的预设函数；
  - `frontend/src/creative-scene/materials/maps.ts` 的贴图映射，光栅与 `render/trace/hit.ts` 共用（C5c1 交付后）；
  - `render/` 下的渲染器创建入口（R1 改写后）；
  - `render/trace/` 的光追底座（`scene-world-space-gi` S1 交付后）与 `render/traced/` 的逐像素追踪层（`scene-render-quality` Q4–Q5 交付后）；
  - 分叉里的采样：`render/volumes/lights.ts` 的点光阴影查找，每步无条件采样，再乘以范围掩码；`render/probes/lookup.ts` 的探针采样，显式指定 LOD（S2 交付后）；
  - 分叉之前先存成变量：`render/probes/lookup.ts` 的 `probeIrradiance` 在入口把位置、法线和视线方向存成变量（S2 交付后）。

## data: MODIFY 场景文档

### 用途与存储角色
- **用途**：保存 3D 场景的编排，包括对象树、变换、环境、渲染设置和单元版本。不保存几何（几何在模型内容里）、GLB 字节、生成代码和导出图。
- **存储**：PostgreSQL。
  - 通用文档层：`creative_documents` 行，`type_key = 'scene'`。
  - 修订：`creative_document_revisions`。
  - 引用：`creative_document_content_refs`。
  - 每个修订的全文快照：一条 `creative_content_revisions`，内容类型 `scene`。
  - 通用文档的表（文档行、修订、引用、工作会话）由通用文档底座 change 交付，本条目只定义 `scene` 类型的载荷、单元和引用登记。
- **角色**：权威主数据。`creative_documents.content_revision_id` 指向当前快照；修订表是历史的唯一顺序来源。
- **所有权**：只有 `creativescene` 写入，摄影师和助手都经场景命令；画布命令层只在新建 `core.scene` 节点时同事务创建文档。读取方是场景接口、画布节点视图和助手工具。

### 结构与身份
- 文档 ID 形如 `cwdoc_<uuid>`，账号内唯一。对象 ID 形如 `sobj_<21位 nanoid>`，由客户端生成，场景内唯一，删除后不复用。不复用由客户端随机生成来保证；服务端只拒绝与当前快照重复的 ID，不查历史。
- 快照载荷（`creative_content_revisions.payload`，`schema_version = 1`，≤ 512 KiB）：

| 路径 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `scene.environment.sky.kind` | `"procedural"` \| `"hdri"` \| `"color"` | 是 | 新建场景为 `procedural` |
| `scene.environment.sky.sun_elevation_deg` | number −10…90 | `procedural` 时 | 新建为 35；0° 为地平线，90° 为天顶 |
| `scene.environment.sky.sun_azimuth_deg` | number 0…360 | `procedural` 时 | 新建为 135；0° 指向 +Z，90° 指向 +X（与 three.js Sky 示例的 `azimuth` 相同） |
| `scene.environment.sky.turbidity` | number 1…20 | `procedural` 时 | 新建为 3 |
| `scene.environment.sky.hdri` | string，内置 HDRI ID（`^[a-z0-9_]+@[1-9][0-9]*$`） | `hdri` 时 | — |
| `scene.environment.sky.color` | `#rrggbb` | `color` 时 | — |
| `scene.environment.ambient` | `{color:#rrggbb, intensity:0…10}` | 是 | `{#ffffff, 0.4}` |
| `scene.environment.fog` | `{color:#rrggbb, near>0, far>near}`（three.js `Fog`，米）或 null | 是 | null |
| `scene.render.mode` | `"clay"` \| `"lit"` | 是 | `clay`；只影响编辑器默认显示，导出时另行指定 |
| `scene.render.exposure_ev` | number −10…10（曝光补偿，档） | 否 | 0；只作用于 `lit`（编辑器的最终渲染、`lit` 导出、`render_view` 的 `lit`）：渲染时 three.js `toneMappingExposure = 2^exposure_ev`。白模、线稿和材质预览不受影响（修订 v10） |
| `scene.render.engine` | `"workbench"` \| `"realtime_gi"`（渲染器） | 否 | `workbench`；只决定最终渲染怎么出图（编辑器的最终渲染、`lit` 导出、`render_view` 的 `lit`）。`workbench` 是光栅化渲染；`realtime_gi` 在其上加入屏幕空间的间接光、反射与接触阴影，并在满足上限的 WebGPU 设备上叠加世界空间追踪层（`scene-world-space-gi`）与逐像素追踪层（`scene-render-quality`：出图与静止视口逐像素光追软阴影和一阶漫反射 Final Gather，配合抗漏光探针承接多次反弹与清晰度超分/真 SSAA 累积；兼容模式、设备不支持、单 pass 失败或场景过大时按质量层降级，不改写场景），视口停止操作后自动精化收敛，导出和 `render_view` 多帧累积（`scene-webgpu-renderer` design「渲染器与显示模式」）。白模、线稿、线框和材质预览不受影响；正交视图按 `workbench` 显示。只计入 `lit` 的渲染指纹，值为 `workbench` 时不计入；`realtime_gi` 计入时连同世界空间追踪的版本号一起计入（`scene-world-space-gi` S2 为 1，`scene-render-quality` Q6 全部导出画质改动落地时升至 2），上线后已有实时 GI `lit` 导出状态变为 `stale`、重导后恢复 `current`，`workbench` 的 `lit` 和 `clay`、`line` 不受影响，指纹版本前缀不升级。`path_tracing` 由后续 Epic 加入，现在写入返回 400 |
| `scene.render.bloom_enabled` | boolean | 否 | `false`。只控制辉光，不更改下列三个值 |
| `scene.render.bloom_strength` | number 0…1 | 否 | `0.1`。线性回加强度，0 时保留开关但无辉光 |
| `scene.render.bloom_threshold` | number 1…16 | 否 | `2`。曝光后的线性亮度下限，以 1 为参考白，使用平滑过渡 |
| `scene.render.bloom_radius` | number 0…1 | 否 | `0.35`。归一化扩散控制，0 为最窄，1 为最宽，按有效取景尺寸标定 |
| `scene.render.resolution` | `"1k"` \| `"2k"` \| `"4k"` \| `"8k"`（输出分辨率） | 否 | `2k`；导出图（`clay`、`line`、`lit`）的长边分别为 1024、2048、4096、8192 px，短边按摄像机的画幅比例。不影响视口、`render_view`（JPEG，长边 1024）和缩略图。不计入渲染指纹 |
| `scene.render.transparent_background` | boolean（透明背景） | 否 | `false`（持久化快照在值为 `false` 时省略该键、仅在 `true` 时写入 `"transparent_background": true`；场景读取接口、修订读取接口与 `read_scene` 始终补齐返回布尔值）；开启后，跟随场景设置的白模（`clay`）和材质光照（`lit`）导出图里相机直接看到天空的像素（天空、纯色背景、太阳圆盘、夜空的月亮与星星和银河）透明（`alpha = 0`），物体照旧由天空、太阳、月光、环境反射和灯光照亮，金属与镜面映出的天空保留；抗锯齿与景深边缘按覆盖率输出半透明，玻璃等透射材质与体积物件保留场景内的物理透射、折射与反射，并对空背景输出单通道 W3C `source-over` 合成用的近似标量透明度；`1k` 至 `8k` 均按选定分辨率编码为无损 `image/png`。编辑器的最终渲染模式在视口背景显示棋盘格，白模、材质预览保持原有中性灰背景，线框不变。线稿（`line`）不受影响，仍是白底 `image/png`；助手回看（`render_view`）和缩略图不受影响。助手 `export_shots` 另可按次显式指定 `transparent_background` 覆盖本设置而不改写快照（见 `data: 场景客户端任务`、`data: 导出图来源`）。计入 `clay` 和 `lit` 的渲染指纹（`line` 不计入），有效值为 `false` 时省略该键，存量导出图不因本次上线变为过时 |
| `scene.objects[]` | 对象数组，≤ 2000 | 是 | 新建为一个内置地面 |
| `objects[].id` | string | 是 | 见身份规则 |
| `objects[].kind` | `"primitive"` \| `"model_instance"` \| `"light"` \| `"camera"` \| `"group"` | 是 | `model_instance` 自 C2 起可写入 |
| `objects[].name` | string ≤ 80 字符 | 是 | 可为空串 |
| `objects[].parent_id` | string 或 null | 是 | null 表示根；可指向同一快照内任意 `kind` 对象（见 `data: 场景任意父子层级与合并模型`）；不能成环 |
| `objects[].order` | integer ≥ 0 | 是 | 同一父对象下的兄弟顺序，兄弟之间不重复 |
| `objects[].transform` | `{position:[3], rotation:[4]（单位四元数 x,y,z,w）, scale:[3]（每项 0.001…1000）}` | 是 | 数值有限；位置每轴 ±100000 m |
| `objects[].visible` / `locked` | boolean | 是 | `true` / `false` |
| `objects[].primitive` | `{builtin:"<name>@<ver>", params:{…}, faces?}` | `kind=primitive` 时 | `builtin` 必须在服务端登记的内置清单里（C1 交付清单）；`params` 外形同模型参数值 |
| `objects[].primitive.faces` | object，结构同 `data: 模型内容` 的 `model.faces` | 否 | 面级材质分配（C5b，修订 v13）。基础体不在物件间共用，分配直接记在物件内容上，改它只涉及 `object:<id>:content`，不产生模型修订。基础体只有一个网格，`meshes[]` 至多一项，`path` 固定为 `[["", 0]]`、`primitive` 为 0；区间 ≤ 256 个。保留还是作废只按 `data: 场景内置基础体` 的 `topology` 声明判断（编辑器与服务端同一规则），改了声明里的参数即清空，见 `api: 提交场景命令`；指纹只用于加载时兜底核对 |
| `objects[].model` | `{content_revision_id}` 或 `{builtin}` | `kind=model_instance` 时 | 二者恰好写一个（scene-pose-system 子项 3）。`content_revision_id` 必须是本账号 `model` 类型、`ready` 且可展示的内容修订；`builtin` 必须是 `data: 内置模型库` 清单里的条目 ID，否则返回 400 `creative_model_unavailable`。内置模型的实例不能做面级材质分配，有效槽位取清单条目的 manifest |
| `objects[].material_slots` | `{<slot_id>:{preset, params, maps?, mapping?, alpha_mode?, alpha_cutoff?}}` | 否 | 贴图与透明方式见下方「材质贴图」（修订 v17）。缺省 `{}`；`preset` 匹配 `^[a-z0-9_]+@[1-9][0-9]*$`；`params` 是平铺对象，≤ 32 键，值为 number/string(≤80)/boolean。键对应物件的有效槽位（修订 v13）：基础体为 `main` 加 `primitive.faces` 分出的槽位，模型实例为模型的有效槽位（`data: 模型内容`）。服务端不按槽位清单校验键（与 C5 相同），不在有效槽位里的键照常保存、渲染时不用 |
| `objects[].light` | 按 `type` 区分，字段与 three.js 灯光类同名同义，见下方「灯光」 | `kind=light` 时 | 只有 `type` 必填，其余缺省取 three.js 默认值，存储时补齐 |
| `objects[].pose` | object，键为骨骼，见下方「姿态」 | 否 | 基础姿态（scene-pose-system 子项 4）：只在 `kind=model_instance` 且模型带骨架时允许。缺省 `{}`，空对象存储时去掉；没写的骨骼保持静止姿势 |
| `objects[].camera` | `{focal_mm:8…800, sensor_mm:[w,h]（各 1…100）, aspect:"<w>:<h>"（各 1…32 的整数）, near>0, far>near（米，同 three.js `PerspectiveCamera`）, label≤40, depth_of_field:bool, f_stop:0.5…64, focus>0（米，同 three.js `PerspectiveCamera.focus`）, focus_object_id:物件 ID 或 ""}` | `kind=camera` 时 | 各字段可省略，缺省 `{35,[36,24],"3:2",0.1,1000,"",false,2.8,10,""}`，存储时补齐；景深四个字段为修订 v8 新增，旧快照在读取时补齐。朝局部 −Z 看（three.js 摄像机约定）；视场角按画面长边对应传感器长边算出：`tan(fov/2) = max(sensor_mm) / (2·focal_mm) / max(画幅宽高比, 1)`，`fov` 为 three.js 的垂直视场角（修订 v8），不写 three.js 的 `fov`。`focus_object_id` 非空时按该物件原点沿视线方向的深度对焦：写入时必须指向修改后场景里的 `primitive`、`model_instance` 或 `group`，且不是摄像机自己；之后目标被删除不算违反契约，按 `focus` 对焦。写空字符串取消对焦物件（按键合并下 `null` 等于没写）。`depth_of_field = true` 时，白模导出按光圈和对焦虚化（design「渲染模式与导出」） |
| 单元（存于底座的 `creative_documents.unit_revs`，不在载荷里） | — | — | 场景的单元为 `environment`、`render`、`objects`，以及每个对象的两个单元：摆放 `object:<id>`（`name`、`transform`、`visible`、`locked`）和内容 `object:<id>:content`（`primitive`、`model`、`material_slots`、`pose`、`light`、`camera`）；`meta` 由底座保留。`parent_id` 和 `order` 由 `objects` 管：它负责对象的存在性、层级和兄弟顺序 |

- **引用表**：`creative_document_content_refs` 记录每个修订引用的所有模型和图片 `content_revision_id`（图片自修订 v17）。内置模型（`model.builtin`）不是账号内容，不进引用表。
- **材质贴图**（修订 v17，C5c1）：槽位值的可选字段，只在 `preset = principled@1` 时允许，写在其他预设上返回 400 并指出字段。修订 v20（C5c2）：内置贴图材质（材质目录里 `kind = textured` 的预设，见 `data: 内置贴图库`）也接受 `mapping`、`alpha_mode`、`alpha_cutoff`，但不接受 `maps`（贴图由目录给出），写了返回 400；`mapping` 省略时存储为 `{kind:"triplanar", size_m:<目录里的真实尺寸>, rotation_deg:0, normal_strength:1}`，`alpha_mode` 省略时补 `opaque`。`params` 的键与范围同 `principled@1`（助手工具层按目录校验，命令接口照旧只校验外形），与目录的贴图相乘，规则同下；没写的参数取目录条目的缺省值。目录里没有的预设 ID 照旧只校验格式，但带了这三个字段时返回 400（无从判断是不是内置贴图材质）。

| 字段 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `maps` | object | 否 | 键为 `base_color`、`normal`、`roughness`、`metalness`、`ao`、`emissive`（scene-pose-system 子项 2），至少一个；未知键返回 400 |
| `maps.<kind>.content_revision_id` | string（`ccrv_…`） | 是 | 本账号 `image` 类型、`ready` 且可展示的内容修订，校验与模型引用相同；否则返回 400 `creative_image_unavailable` |
| `maps.<kind>.channel` | `"r"` \| `"g"` \| `"b"` \| `"a"` | 否 | 只对 `roughness`、`metalness`、`ao` 有效，缺省 `r`，存储时补齐；写在 `base_color`、`normal`、`emissive` 上返回 400。glTF 的打包 ORM 图可以三项都指定同一张图，分别取 `r`、`g`、`b` |
| `mapping` | object | 否 | 只在有 `maps` 时允许；有 `maps` 而没写时存储为 `{kind:"triplanar", size_m:1, rotation_deg:0, normal_strength:1}` |
| `mapping.kind` | `"triplanar"` \| `"uv"` | 否 | 缺省 `triplanar`：按物件空间的米铺开，物件缩放时不拉伸（同 Blender 的 Box 投影）。`uv` 用模型的 `TEXCOORD_0`；模型没有 UV 时按三平面投影显示，编辑器和助手都会被提示。助手按 manifest 的 `uv = false` 判断（修订 v18），旧模型没有这个字段时不提示；基础体都带 UV |
| `mapping.size_m` | number 0.01…100 | 否 | 只在 `triplanar` 时允许，缺省 1：一块贴图的宽度（米），高度按图片宽高比 |
| `mapping.repeat` | `[u, v]`，各 0.01…1000 | 否 | 只在 `uv` 时允许，缺省 `[1, 1]` |
| `mapping.rotation_deg` | number 0…360 | 否 | 缺省 0 |
| `mapping.normal_strength` | number 0…4 | 否 | 缺省 1；没有法线贴图时也允许保存 |
| `alpha_mode` | `"opaque"` \| `"clip"` \| `"blend"` | 否 | 对应 glTF 的 OPAQUE / MASK / BLEND。缺省 `opaque`；有 `maps` 时存储时补齐。不带基础色贴图也允许，此时透明度只来自 `opacity` |
| `alpha_cutoff` | number 0…1 | 否 | 只在 `alpha_mode = clip` 时允许，缺省 0.5，存储时补齐 |

  - 贴图与常数参数相乘，语义同 three.js 和 glTF：基础色 = `color` × 贴图（按 sRGB 读取）；糙度、金属度 = 参数 × 所选通道；AO 只压暗间接光；法线贴图是切线空间，OpenGL 约定（+Y 朝上，同 glTF、Blender），乘 `normal_strength`；自发光 = `emissive` × 贴图（按 sRGB 读取）× `emissive_intensity`，同 glTF 的 `emissiveTexture`，`emissive` 为黑色时贴图不起作用（scene-pose-system 子项 2）。除基础色和自发光外按线性读取。
  - 透明方式：`opaque` 忽略贴图的透明通道，`opacity`、`transmission` 的行为与修订 v17 之前完全相同；`clip` 把 `opacity × 贴图透明通道` 低于 `alpha_cutoff` 的部分挖掉，留下的部分完全不透明，挖掉的部分不投影，屏幕外反射和探针 GI 里同样挖空；`blend` 把贴图透明通道乘到 `opacity` 上，按半透明物件处理（与 `opacity < 1` 相同），即使整张贴图都不透明。
  - 顶点色（scene-pose-system 子项 2）：`principled@1` 的 `params` 加布尔参数 `vertex_color`，缺省 `false`。打开时基础色再乘模型的 `COLOR_0`（按线性读取，同 glTF），与基础色贴图同时生效；带透明通道的 `COLOR_0` 只取 RGB。模型没有 `COLOR_0`、基础体和内置贴图材质上，这个参数不起作用。参数在材质目录里定义，命令接口照旧只校验外形。修订之前，没有分配材质的槽位按 GLB 自带的常数显示时已经带顶点色，这条规则不变。
  - 白模、线稿和线框不看材质（与 Blender 相同），贴图和透明方式都不体现；材质预览、最终渲染、`render_view` 和 `lit` 导出体现。
  - 单个场景最多引用 64 张不同的图片（跨所有槽位去重计数），超出返回 413 `creative_size_limit`。这是初始值，C5c1 实测后调整；scene-pose-system 子项 2 用带贴图的角色加布景实测，验收时决定是否调整。
- **姿态**（scene-pose-system 子项 4）：模型实例的基础姿态，是各骨骼相对静止姿势的变化。有骨骼通道的骨骼按通道求值（`data: 场景时间线`），没有通道的取这里的值，所有分镜共用。

| 键 | 值 | 约束 |
|---|---|---|
| 标准骨骼名（`patterns: 标准人形骨骼` 的骨骼列表） | `{rotation?: [x,y,z,w], position?: [x,y,z]}` | 模型有人形映射（`model.rig.humanoid`，内置素体也有）时才允许；不要求这根骨骼在映射里，缺少的骨骼按 patterns 把旋转传给子骨骼。`rotation` 是标准空间里相对模型静止姿势的变化（patterns 的 p_b，修订 v12），套用时换成 q_b = r_b · p_b；单位四元数即静止姿势。`position` 只允许在 `hips` 上：骨盆相对静止位置的位移，标准空间的米，按模型尺寸，随实例缩放 |
| `node:<节点下标>` | `{rotation: [x,y,z,w]}` | 下标必须是模型骨架摘要（`manifest.skeleton`）里的关节，用于没有人形映射的骨架。旋转乘在节点的静止局部旋转之后：局部旋转 = 静止局部旋转 · rotation |

  - 每项至少一个字段；同一模型实例最多 512 个键（关节上限）。
  - 四元数写入时长度与 1 的差 ≤ 1e-3，存储时归一化、取 w ≥ 0 的一半（q 与 −q 是同一旋转，统一后同一姿态只有一种存法），再保留 6 位小数；骨骼通道的关键帧不统一符号，相邻关键帧靠符号走最短弧；位移每轴 ±100 m，存储时保留 5 位小数。等于静止姿势的项（单位四元数、零位移）存储时去掉。
  - 与模型的兼容：标准骨骼名要求模型有人形映射；`node:` 键在实例换到骨架指纹不同的模型后失效。不兼容的键由换模型的操作按 `drop_incompatible_pose` 去掉，否则返回 400（`api: 场景时间线命令`「交互规则」）。
  - 渲染指纹按求值后的 `pose` 计入（物件整体计入指纹）。求值结果先按上面的存储规则规范化（归一化、取 w ≥ 0、限定小数位、去掉静止项）再计入，所以骨骼通道在某一帧取静止值，与这根骨骼没有姿态，指纹相同（修订 v12）。没有姿态时字段省略，已有场景的指纹不变。
- **灯光**（字段与 three.js 同名同义，渲染时原样赋给对应的灯光类）：

| `type` | three.js | 字段与缺省 |
|---|---|---|
| `directional` | `DirectionalLight` | `color`（#rrggbb，#ffffff）、`intensity`（0…1000，1）、`cast_shadow`（false） |
| `point` | `PointLight` | 以上三项，加 `distance`（米，≥ 0，0 表示不截断，缺省 0）、`decay`（0…10，2） |
| `spot` | `SpotLight` | `point` 的全部字段，加 `angle`（弧度，光锥中心到边缘的半角，0 < angle ≤ π/2，缺省 π/3）、`penumbra`（0…1，0） |

  - 写了该类型没有的字段返回 400 并指出字段（例如点光写了 `angle`）。
  - `intensity` 的含义同 three.js 默认的物理光照：点光和聚光为坎德拉（cd），平行光为 three.js 的强度值。
  - 方向：平行光和聚光沿物件局部 −Z 照射，与 three.js 摄像机、Blender 灯光一致。three.js 的 `target` 不进格式，渲染时由旋转算出；平行光的位置只影响阴影范围。
- **命名原则**（修订 v7）：助手要写的字段与 three.js 同名同义；three.js 没有对应字段的，保留带单位的名字（`sun_elevation_deg`、`focal_mm`、`sensor_mm`）。不接受别名，写错名字返回 400 并指出字段。变换的 `rotation` 保持四元数：three.js 里它对应 `quaternion`（three.js 的 `rotation` 是欧拉角），但两者长度不同，写错会被拒绝而不会悄悄出错，C3 试用中助手也全部写对。

### 访问模式与保证

**场景后处理**。四项辉光设置属于现有 `render` 单元，所有镜头共享。表中「否」指快照可缺省。新建和旧快照读出相同默认值，API 投影见 `api: 场景辉光读写`。读取不产生修订，编辑时逐键校验、合并。持久化逐键省略等于默认的值，保留显式零、关闭时的非默认数值。不得用数值零代替字段缺失。历史恢复、撤销和重做按同一规则，不保存本地试调、GPU 数据或临时降级。

**输出指纹**。先按摄像机和帧求值，再用本次显式透明覆盖或场景背景。仅当 `pass=lit`、`engine=realtime_gi`、实际背景不透明、开关开启且强度大于零时，指纹包含 `bloom` 对象，固定顺序写入 `strength`、`threshold`、`radius` 三个补齐后的值。对象存在即表示开启，数值零规范成正零。其余情况整个对象省略。放置及 `Freshness.Check` 读回均按相同规则，无本次设置变化的其他通道指纹不变。开关关闭后改参数可产生修订，但不会因参数使对应无辉光图过时。

- **读当前**：按文档 ID 读文档行和当前快照；同时批量读引用的模型修订摘要（manifest、生成参数、名称提示，不含代码和地址）和图片修订摘要（宽高、MIME、是否可用，修订 v17）。图片像素由编辑器按修订另取媒体读取票据（`role = original`），不经场景接口。GLB 和缩略图由编辑器按模型修订另取媒体读取票据（C2 修改）。内置模型不在模型修订摘要里：编辑器用随代码发布的清单副本，GLB 经 `api: 读取内置模型文件` 读取（scene-pose-system 子项 3）。
- **写**：在文档行锁内（`SELECT … FOR UPDATE`）检查单元版本 → 应用 → 校验全部不变量 → 写新快照、修订行（`actor_kind`、`run_id`、`changed_units`、`restored_from`）和引用行 → 更新文档行的 `revision` 和 `content_revision_id`。整个过程在一个事务里，失败则不产生任何修订。
- **不变量的保证方**：
  - 由应用保证：对象 ID 唯一、父子无环、`order` 不重复、引用的模型和图片可用（内置模型按清单判断）、单元版本单调。图片的可用性只在它第一次出现在场景里时检查，已被当前修订引用的图片批量复核，与模型相同（修订 v17）。
  - 由数据库保证：修订号主键唯一、`account_id` 限定、内容类型 CHECK。
- **历史**：按 `revision DESC` 分页列出修订；`changed_units` 直接读，不比对快照。

### 生命周期与演进
- 进回收站与彻底删除沿用通用文档层。彻底删除时删除修订行和引用行，之后模型修订和图片修订失去持有方，可被 GC 回收。
- 内容类型 CHECK 加 `scene`。回滚时如已有 `scene` 内容则拒绝，前向修复。
- 快照 `schema_version` 升级时，读取端兼容旧版本，写入只写新版本；不做批量回填。
- 例外：修订 v7 的改名（雾和摄像机的 `near_m`/`far_m` → `near`/`far`，灯光 `range_m` → `distance`、`angle_deg` → `angle` 并补 `decay`）发生在上线之前，生产库没有场景数据。由一次迁移改写已有的场景快照，`schema_version` 仍为 1，不保留旧字段的读取兼容。旧的 `angle_deg` 没有定义是整锥角还是半角，也从未渲染过，迁移按整锥角换算（`angle = angle_deg / 2`，换成弧度）；2026-10-18 开发库里没有灯光物件。
- 修订 v8（C4 起草时）：摄像机视场角改为画面长边对应传感器长边（原为固定按 `sensor_mm[1]` 算垂直视场角，竖幅画面比同焦距的全画幅相机窄约 1.5 倍）。只改渲染端的换算，字段外形和存储不变，不迁移；默认传感器下 3:2 横幅的画面不变，助手已建的非 3:2 摄像机和 `render_view` 临时视点的取景随之改变。
- 修订 v8（C4 起草时）：摄像机新增 `depth_of_field`、`f_stop`、`focus`、`focus_object_id`。不迁移：读取时补齐默认值（服务端解码时补齐，读取场景的响应里也带齐），之后的写入按完整字段存储。「空物体」是没有子物件的 `group`，不新增 `kind`。
- 修订 v10（C5 起草时）：`render` 新增 `exposure_ev`。灯光按 three.js 的物理单位（坎德拉），室外有太阳和只有几盏灯的室内亮度差几个数量级，固定曝光无法同时照顾两者，所以由场景自己定曝光，与摄影里按场景定曝光一致；用「档」而不是倍数，与相机的曝光补偿、Blender 色彩管理的曝光相同。不迁移：读取时补 0，读取场景的响应里也带齐。
- 修订 v13（C5b 起草时）：基础体的 `primitive` 新增可选的 `faces`。不迁移：没有这个字段就是没有面分配。回滚到不认识它的后端会读取失败，只做前向修复。
- 修订 v17（C5c1 起草时）：材质槽新增可选的 `maps`、`mapping`、`alpha_mode`、`alpha_cutoff`，引用表开始登记图片。不迁移：没有这些字段就是没有贴图、`opaque`，渲染与之前相同。改了 `maps` 的槽位会进入渲染指纹（指纹已整体计入 `material_slots`），已有的 `lit` 导出图照常提示过时；没改的场景指纹不变。回滚到不认识这些字段的后端会读取失败，只做前向修复。
- 修订 v20（C5c2 起草时）：`kind = textured` 的预设可以带 `mapping`、`alpha_mode`、`alpha_cutoff`。只放宽校验，不迁移；旧编辑器不认识这些预设，按未知预设显示中性灰，所以前后端同一版本上线。内置贴图不进引用表，也不计入单场景 64 张图片的上限。
- `scene-webgpu-renderer` R2：`render` 新增 `engine` 和 `resolution`。两者是场景的渲染设置而不是本机偏好，这样编辑器、`render_view` 和导出看到同样的画面，摄影师、其他标签页和助手也一致。不迁移：读取时补 `workbench`、`2k`，读取场景的响应里也带齐。回滚到不认识这两个字段的后端会读取失败，只做前向修复。
- scene-pose-system 子项 2（外部 GLB 导入）：`maps` 加 `emissive`，`principled@1` 加参数 `vertex_color`。不迁移：没有这两项就是没有自发光贴图、不乘顶点色，渲染与之前相同；自发光贴图的图片进引用表、计入 64 张上限，与其他贴图相同。旧编辑器不认识 `emissive` 键会读取失败，前后端同一版本上线，回滚只做前向修复。OpenAPI 的 `CreativeSceneTextureMaps` 加可选的 `emissive`。
- scene-pose-system 子项 3（蒙皮人形角色）：`objects[].model` 可以写 `{builtin}`（`data: 内置模型库`），与 `content_revision_id` 二选一。不迁移：已有物件都是 `content_revision_id`。渲染指纹按 `builtin` 的条目 ID 计入模型身份（条目发布后不变，与内容修订 ID 同样稳定），没有内置模型的场景指纹不变。OpenAPI 的场景模型引用改为二选一的两种结构。旧编辑器和旧后端都不认识 `builtin`，前后端同一版本上线，回滚只做前向修复。
- `scene-transparent-background`：`render` 新增 `transparent_background`（缺省 `false`），经 `set_render` 按键合并读写（非布尔值或 `null` 返回 400 `validation_failed`）。不迁移：存储层（`encodeScene`）在值为 `false` 时省略该键、仅在值为 `true` 时写入 `"transparent_background": true`，而内存模型与全部读取出口（读取场景、读取历史修订、`read_scene`、冲突报告）始终返回完整布尔值；OpenAPI 的 `CreativeSceneRender` 增加必返的 `transparent_background`，`CreativeSceneRenderPatch` 增加可选的 `transparent_background`。未开启透明背景的新建或编辑场景（以及开启后又关回的最新修订）在库内不含该键，回滚到旧后端完全可读；已写入 `transparent_background: true` 的历史修订仍可能用于历史读取或恢复，关闭开关只影响新写入的修订。前后端与 worker 同版本上线，含 `true` 的修订适用既定的前向修复策略。
- scene-pose-system 子项 4（姿态模式）：模型实例新增 `pose`，内容单元随之包含它。不迁移：没有这个字段就是静止姿势，画面与渲染指纹都不变。旧编辑器不认识 `pose`，会按静止姿势显示，前后端同一版本上线，回滚只做前向修复。
- `scene-render-quality` Q6 在所有出图变化完成后，将实时 GI `lit` 的 `world_trace` 从 1 升至 2 一次，含透明图。旧实时 GI `lit` 变为 `stale`，重导后恢复 `current`。工作台 `lit`、`clay`、`line` 及 Q1 的 `lights-v3` 规则保持不变。之后辉光设置按有效指纹判定。旧快照无需回填，沿用场景内容修订。已持久化非默认值的当前或历史修订不能交给拒绝未知键的旧服务读取，前后端和 worker 协同发布，发生问题保留兼容读写并前向修复，禁止删键回滚。

## api: ADD 场景辉光读写

### 用途与权限

沿用 `api: 读取场景`、`api: 提交场景命令` 和 `api: 助手场景工具的输入与写入结果` 的外壳、授权与错误。登录且具备创意空间能力的账号可读取自己的场景，回收站只读。助手沿用已有会话授权与审计。无新路由、任务参数或权限。设置与 `data: 场景文档` 中的四个同名键一一对应。

### 字段与合并

`GET /api/v1/creative/documents/{id}` 沿用读取场景完整响应。`scene.render`、修订、冲突快照及 `read_scene` 里的完整渲染设置均补齐下表。`POST /api/v1/creative/documents/{id}/commands` 与 `edit_scene` 使用 `set_render.render`，仅更新提供的键，不要求携带其他渲染设置。

| 键 | 类型与闭区间 | CreativeSceneRender 读取 | CreativeSceneRenderPatch 写入 |
|---|---|---|---|
| `bloom_enabled` | boolean | 必返，缺省 false | 可选 |
| `bloom_strength` | 有限数 0…1 | 必返，缺省 0.1 | 可选 |
| `bloom_threshold` | 有限数 1…16 | 必返，缺省 2 | 可选 |
| `bloom_radius` | 有限数 0…1 | 必返，缺省 0.35 | 可选 |

- 写入至少一个合法渲染键，省略保留原值，显式 `false` 和合法零值生效。恢复默认同时写三个数值，不修改开关。与旧有只写动画的命令兼容。辉光只支持全局设置，不注册关键帧，带 `frame` 改变辉光值时拒绝整批，原值随同其他可动画字段提交时沿用已有全局字段规则。
- 写入沿用 `render` 单元乐观并发、整批原子和幂等。`expected.render` 必传，`Idempotency-Key` 与 `operation_id` 一致。冲突返回 409 `creative_document_conflict`，按原流程重读解决，不覆盖其他人修改。越权 404，回收站写入 409，其他错误沿用原命令。
- 任一新键为 null、错型、越界或出现未知键时拒绝整批，HTTP 返回 400 `validation_failed`。不得夹取越界值或把 null 当缺省。助手给出可修正的字段提示。只读、未修改值或取消操作不提交。
- `render_view` 的 `lit` 仍取不透明图。`export_shots` 及手动导出使用有效背景，按任务的场景修订拍摄，不能采用本机未提交的预览。无需扩展客户端任务协议。

### 响应与错误处理

读取的四个返回字段见上表。命令成功回执沿用 `api: 提交文档命令`。

| 200 回执字段 | 必返 | 说明 |
|---|---|---|
| `revision` | 是 | 本次提交的文档修订号，字符串 |
| `changed_units` | 是 | 修改的单元列表，本例为 `render` |
| `annotated_units`、`removed_units` | 是 | 标注和移除的单元列表，单独设置辉光时为空 |
| `reset_required` | 是 | 单独设置辉光时为 false |

调用方在 400 时修正字段，404 时退出无权访问的文档，回收站冲突时提示先恢复场景。版本冲突和幂等冲突按既有命令规则处理。

### 提交示例

将现有场景的辉光打开并调整强度，沿用原有阈值和半径。

```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 5329ebcd-94fe-4c11-9095-af57c3cdee56
Content-Type: application/json

{"operation_id":"5329ebcd-94fe-4c11-9095-af57c3cdee56","client_created_at":"2026-12-15T04:00:00Z","payload":{"expected":{"render":"4"},"operations":[{"op":"set_render","render":{"bloom_enabled":true,"bloom_strength":0.15}}]}}
```

成功返回 200，重放同一请求返回原回执。

```json
{"revision":"5","changed_units":["render"],"annotated_units":[],"removed_units":[],"reset_required":false}
```

若请求把 `bloom_strength` 写为 1.2，返回 400，其他字段也不写入。

```json
{"error":{"code":"validation_failed","message":"辉光强度须在 0 到 1 之间","details":{"field":"operations[0].render.bloom_strength"}}}
```

### 兼容与发布

旧请求继续按键合并。OpenAPI 同步读写模型和生成物，助手说明与界面使用同一范围。读旧快照无数据库迁移，历史修订保留非默认键。上线前排空或刷新旧渲染客户端，前后端与 worker 同版本发布。写入新字段后沿用 `data: 场景文档` 的前向修复规则。
