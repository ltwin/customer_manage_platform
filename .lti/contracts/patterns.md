# 技术选型与设计模式

本项目"怎么写"的约定:选了什么、拒绝了什么、什么时候不适用。
`lti verify --review` 的代码审查以本文件为判据 —— 写在这里的约定才会被检查。

<!-- 建议的条目骨架(参考用,CLI 不校验格式):

## <选型或模式名>

- 约定:具体怎么做(可判定的规则,不是口号)
- 为什么:选它而不是 X 的理由
- 不适用于:什么情况下应该偏离
- 例子:代码库里的一个既有实现(file:symbol)

-->

## 文档类型端口

- **约定**：
  - 新的文档类型实现 `creativedocument.Type`（`Key`、`ContentKind`、`NodeTypeKey`、`Creatable`、`Empty`、`Units`、`Touched`、`Apply`、`RestoreTouched`、`RestoreUnits`、`View`、`Summary`），按需实现 `RestoreHook`，在类型所在包的 `init()` 中 `Register`，并保证 server 与 creative-worker 两个进程都导入该包（内置的 `internal.document` 在 `creativedocument` 包里注册）。重复的类型 key 或节点类型注册时直接 panic。
  - 类型不得自行写 `creative_documents` 及修订、引用、会话表，所有写入都经命令外壳。
  - `Touched` 不得写库；`Apply` 可以在同一事务里写类型自己的附属数据。
  - 单元的存在性发生变化时（新增、删除，或恢复一个当前不存在的单元），`Touched` / `RestoreTouched` 必须同时返回类型声明的集合单元（如场景的 `objects`、策划的 `shots`）。这样，「不存在 → 新增 → 删除」之后再提交的旧请求也会冲突。
  - `Apply` 新增的引用和 `RestoreUnits` 从旧修订带回的引用，由通用层分别校验（见 `api: 提交文档命令`「引用校验」）。
  - **节点类型映射**：每个文档类型声明且只声明一个画布节点类型（`NodeTypeKey`），两边都唯一，例如 `scene` ↔ `core.scene`、`photo.shoot_plan` ↔ `photo.shoot_plan`、`internal.document` ↔ `internal.document`。画布按注册表查映射，不写死任何类型。
  - **类型内新建内容的持有方交接**：
    - `Apply` / `RestoreUnits` 收到通用层传入的 `Retain` 回调。类型在事务内新建内容时，调用该内容类型规定的写入口，并把这个回调作为 retain 参数：一般内容用 `creativecontent.WriteAndRetain`；`model` 只能用 `creativecontent.WriteModelAndRetain`（场景的 `commit_model`）。
    - 回调会把该内容修订预登记到本次即将产生的修订（N+1）的引用行上，使内容层返回前的持有方检查通过。
    - 通用层在写入前核对：预登记的引用必须全部出现在最终快照的引用里，否则整个事务回滚。
  - **推进版本与只做标注**：`Changes.Changed` 中的单元推进到新修订号；`Changes.Annotated` 中的单元载荷有变化，但单元修订号**不**推进。用于「确认」这类操作：策划的 `confirm_section` 把 `confirmed_rev` 设为当前 `rev`，本身不改 `rev`。两类都写入修订行，供历史显示。
  - **类型专属的回执字段**：
    - `Changes.Response` 是类型要附加到命令回执的字段（键 → JSON），例如场景 `commit_model` 的 `models`。
    - 通用层把它并入 `CommandResult` 顶层；键与通用字段（`revision`、`changed_units`、`annotated_units`、`removed_units`、`reset_required`）冲突时视为实现错误，整个事务回滚。
    - 回执随幂等记录保存，重放时原样返回。
    - 没有附加字段的类型不设置它，回执与以前完全相同。
- **单元命名**：`meta` 保留给标题；其余单元由类型定义，形如 `<kind>` 或 `<kind>:<id>`，≤ 120 字符，`[A-Za-z0-9_:.-]`（场景物件 ID 是含大写的 nanoid，实施时放宽）。
- **为什么**：策划和场景共享修订、并发、恢复、回收站和画布接入的全部机制，避免两套实现分叉。回执字段由类型附加，是因为只有类型知道批内临时名（如 `commit_model` 的 `ref`）对应到哪个新内容，调用方需要据此推进本机状态，而不必为此重读整份快照。
- **不适用于**：不挂在画布节点上的业务对象（例如资产库素材），以及不需要修订历史的配置数据。
- **例子**：`internal.document` 的实现在 `backend/internal/creativedocument/internal_type.go`，单元 `body`，操作 `set_body`，不可新建。场景的回执扩展见 `api: 场景模型命令`「成功响应」。

## 几何模块契约

- **约定**：模型的生成代码是一个不含 `import` / `export` 以外语句的 ES 模块文本，由沙箱以注入依赖的方式执行：

```js
export const params = {
  height: { type: 'number', default: 6, min: 2, max: 20, step: 0.1, unit: 'm', label: '高度' },
  broken: { type: 'boolean', default: false, label: '断裂' },
  style:  { type: 'enum', default: 'gothic', options: ['gothic', 'roman'], label: '样式' },
}
export const mount = 'floor' // 'floor' | 'wall' | 'ceiling' | 'free'
export default function build({ params, THREE, lib, rng }) {
  const group = new THREE.Group()
  // ……用 THREE 与 lib（布尔、挤出、旋转体、阵列等标准库）构建
  return group
}
```

- **参数类型**：`number`（`default`、`min`、`max` 必填，`step`、`unit` 可选）、`integer`、`boolean`、`enum`（`options` 1–32 项）、`color`（`#rrggbb`）。每项可带 `label`，最多 32 项。
- **坐标与单位**：米，Y 轴向上，正面朝 +Z。原点：`floor` 为底面中心，`wall` 为背面底边中心，`ceiling` 为顶面中心，`free` 为几何中心。
- **依赖**：`THREE`、`lib` 和 `rng` 都由宿主注入，模块内不得出现 `import` 语句或动态 `import()`。`lib` 是平台的建模标准库，按版本发布（`lib@1`），模块文本里声明 `export const lib_version = 1`，省略时为 1。`rng` 是带种子的确定性随机数。`Math.random` 在沙箱内被替换为每次编译从固定种子开始的确定性序列（three.js 创建对象时用它生成 UUID，不能禁用）；`Date` 不可用。
- **`lib@1`**（发布后行为不再改变，需要新能力时发布 `lib@2`，沙箱同时内置所有已发布版本）：
  - `lib.material(slot, hint?)`：名为 `slot:<slot>` 的 `MeshStandardMaterial`，`userData.hint = hint`；同一次编译里同名槽返回同一个材质。
  - `lib.subtract(a, b)`、`lib.union(a, b)`、`lib.intersect(a, b)`：两个 `Mesh` 按各自的世界变换做布尔运算（`three-bvh-csg`，保留材质分组），返回位于原点的新 `Mesh`。
  - `lib.extrude(shape, depth, {bevel?})`：`shape` 是 `THREE.Shape` 或二维点数组，返回 `BufferGeometry`。
  - `lib.lathe(points, segments = 32)`：二维轮廓绕 Y 轴旋转，返回 `BufferGeometry`。
  - `lib.array(object, count, step)`：线性阵列，`step` 为 `[x,y,z]`，返回 `Group`。
  - `lib.radial(object, count, radius, axis = 'y')`：环形阵列，返回 `Group`。
- **材质**：只能使用 `MeshStandardMaterial`（或 `lib.material(slot, hint)` 生成的同类材质）的常量参数。材质名 `slot:<id>` 表示可分配材质预设的槽位，`userData.hint` 给语义提示（如 `stone`、`wood`）。不得使用 `ShaderMaterial` / `RawShaderMaterial`，也不得使用任何纹理（外部 URL、数据纹理、视频纹理）。程序化外观由编辑器材质库在渲染时提供。导出的 GLB 必须落在 `data: 模型内容` 的静态 GLB 子集内：没有形变、骨骼、动画、灯光和摄像机。
- **命名约定**（进入 manifest）：对象名 `part:<id>` 表示可寻址部件，用于点选改某个部位；空对象 `anchor:<id>` 表示挂点。
- **几何**：只接受三角网格（GLB 中 primitive 的 `mode` 为 4）；线和点会被拒绝。
- **产物**：沙箱返回 GLB（经 `GLTFExporter` 二进制导出）和规范化的模块信息 `{contract_version, lib_version, mount, params_schema, params}`（`params` 为补齐默认值后实际使用的值）。manifest 不由沙箱提供，由宿主和服务端从 GLB 算出：`{bounds:{min:[x,y,z],max:[x,y,z]}, triangles, slots:[{id,hint}], parts:[id], anchors:[{id,position:[x,y,z]}], uv}`。`uv`（修订 v18）为 true 表示每个三角网格都带 `TEXCOORD_0`，贴图的 `uv` 映射才能整体按模型 UV 显示。GLB 是几何事实源，只有代码、参数或 `lib_version` 变化时才重新编译。
- **上限**：代码 ≤ 64 KiB；编译 ≤ 5 秒；三角形 ≤ 2000000；GLB ≤ 200 MiB（scene-pose-system 修订 v5，与 `data: 模型内容` 的静态子集预算相同，导入的模型共用；贴图不在 GLB 里，不计入）。
- **为什么**：只用 primitive 的 JSON 表达力不够；整个场景是一段代码则无法支持手动编辑、点选修改和撤销。以物件为粒度写代码，既有建模自由度，又让场景编排可编辑。先例见 research §3（Pascal authored objects）。
- **不适用于**：内置基础体是前端打包的可信模块，遵守同一契约，但不经沙箱、不烘焙。外部 GLB 导入（scene-pose-system 子项 2）不经过本契约，只与它共用上面的三角形和 GLB 上限。
- **例子**：C2 交付后补充内置基础体 `box@1` 的实现路径作为参照。

## 客户端代码沙箱

- **约定**：任何来自模型或助手的代码，只能在满足以下条件的环境中执行：
  1. 独立的 `<iframe sandbox="allow-scripts">`（不含 `allow-same-origin`，因此是 opaque origin），内容是平台自带的沙箱页面 `/scene-sandbox/sandbox.html`（具体文件路径；该前缀下找不到的文件返回 404，不回退到应用首页）。页面由 HTTP 头下发 CSP，模板只有一份（`frontend/public/scene-sandbox/csp.txt`）：
     `default-src 'none'; script-src <站点源>/scene-sandbox/ blob:; worker-src blob:; connect-src 'none'; img-src blob: data:; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <站点源>`。
     `script-src` 和 `frame-ancestors` 必须写明确的站点源，不能用 `'self'`：WebKit 在 opaque origin 里不把 `'self'` 匹配到站点源（穿刺实测）。限定到沙箱路径，避免代码对其他路径发起带 cookie 的脚本请求。
  2. 实际编译在沙箱页面内部的 **classic** Worker 中进行，Worker 从页面内嵌的源码经 Blob URL 创建（Chromium 拒绝 opaque origin 里从 Blob 创建 module Worker）。**每次编译新建一个 Worker**，结束即销毁，避免上一次的代码改写 three.js 或 `lib` 影响下一次。
  3. 宿主通过 `postMessage` 传入代码、参数和 `lib_version`，几何调用只接收 GLB 的 ArrayBuffer、规范化的模块信息和错误信息。只接受来自该 iframe 的消息；传出的消息有固定结构，宿主逐字段校验，超长或结构不符一律丢弃。模块信息按不可信 JSON 校验（与服务端同一套参数定义规则）；代码哈希由宿主对自己发出的代码计算，不取沙箱的值。
  4. 宿主为每次编译设硬超时（5 秒）；超时后移除 iframe 并重建。沙箱不持有凭证，不能访问 cookie、站点存储、父页面 DOM 和网络，也不能导航顶层页面。
  5. **沙箱回传的内容不可信**：几何调用的宿主先按 `data: 模型内容` 的静态 GLB 子集做与服务端相同的预检，并按同一算法从顶点数据重新计算 manifest、检查上限；预检不通过按编译失败处理。预检通过后才交给 `GLTFLoader`，并用 `LoadingManager.setURLModifier` 拒绝 `blob:`、`data:` 以外的地址，否则 GLB 里的 `uri` 会让可信页面带着 cookie 发请求。服务端另以 worker 从 GLB 算出的 manifest 为准。
- **为什么**：助手会读网页，网页内容可能把恶意代码注入生成代码。代码在摄影师浏览器里执行，和摄影师的登录会话同处一个浏览器，所以必须隔离。
- **验收**：C2 交付安全样例集（尝试 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、动态 `import`、`importScripts`、`document.cookie`、`localStorage`、`indexedDB`、`parent.document`、`top.location`、`eval`、死循环、内存耗尽、超大输出、GLB 内含外链 URI），全部被阻断或在时限内终止，外部地址收不到请求。样例集在 Chromium 上纳入 `make check-frontend`；WebKit 用环境变量手动运行，结果记入 verification。穿刺记录见子项 C2 的 `discovery/research/sandbox-spike.md`。
- **不适用于**：前端自带的可信代码（内置基础体、材质库）。
- **备选**：将来某个目标浏览器的样例无法全部通过时，改用 QuickJS-wasm 执行，契约其余部分不变。

### 绘画分支

可信宿主在发起时固定协议、实例、请求 ID 和一次性响应通道，同时校验来源与版本。既有无 kind 的几何 v1 消息仅走旧几何调用，沿用全部 GLB 限制。paint v1 只接受对应请求的绘制指令或受限错误，拒绝几何、未知字段、重放、跨实例及混合回包。沿用上面的隔离、CSP、5 秒超时和销毁策略。只向绘画 Worker 传代码、数值参数、画幅、冻结的内置笔尖定义和确定性随机种子，不传原图、资源地址、外部库、登录态或凭据。

代码为最多 64 KiB UTF-8 的 JS 模块，默认导出同步函数 ({width,height,params,random}) => ops。参数名为 1–32 位 ASCII 标识符，禁止原型相关键。params_schema 为最多 32 项的对象，每项含有限数 min、max、step，min ≤ max 且 step > 0。params 完整同键，值在范围内且符合步进。random() 以冻结的 seed 初始化，rng_version=1 采用 Mulberry32，每次重画从首项开始。只允许通过该接口获取随机数。绘画环境不提供真实时间和其他随机源。旧版本解释器不可用时保留已保存图像并禁用重画。画笔只接受平台版本化软圆和硬圆。每条指令必含 op、opacity（0–1）。坐标采用画布像素，均在画幅内。颜色是 24 位 sRGB 整数。

| op | 其他必填字段 |
|---|---|
| stroke | brush 为 soft 或 hard，radius 为 0.5–2500 px（对应手动画笔、橡皮擦、加深和减淡的 1–5000 px 直径），color，points 为非空 [x,y,pressure] 数组，压力 0–1 |
| fill | color，覆盖画布 |
| linear / radial | from、to 为不同的 [x,y]，colors 为两个颜色，径向以两点距离作半径 |

限制编码后 1 MiB、4096 条、共 65536 点、最多 8 次整幅填色或渐变。可信桥在转发前限制字节和数量，宿主独立重验并按画笔插值估算盖章数及覆盖面积，上限 131072 次及 16 倍画幅。非有限值在序列化前拒绝，数组、对象、字段和长度逐项检查。超过任一预算、无实际输出或执行失败均不得采用部分结果。绘画安全集覆盖越界、超量、串包及上述全部隔离样例。

### 分层代码绘画

原 ops 数组仍表示单面绘画。另一种互斥返回为 {"layers":[{"key":"glow","name":"逆光","blend":"screen","opacity":0.65,"ops":[{"op":"fill","color":16777215,"opacity":1}],"mask":{"default":255,"ops":[]}}]}。layers 为 1–16 个新层，自下而上，key 为唯一局部标识，name 按图层命名规则，blend 取已有 27 种模式，opacity 为 0–1。mask 可省略，default 为 0 或 255，蒙版 ops 只允许灰度值。宿主将图层创建、混合、蒙版、笔触和渐变等代码接口编译为这些数据。各层共享总预算。服务端按步骤及 key 分配 ID，整组原子采用。每层来源记录局部键和原始图层集合，重画只取相同键的指定面，保留后续属性和其他层。同一绘画产物以生成步骤和 output_group_id 关联。人工绘制、擦除、替换或删除蒙版使该面不再 clean，作用在图像面时同理。手动调整图层属性不会被重画重置。整组重画须携带原组身份、所有局部键、面及其预期版本，缺层、改了面或定位不符则禁止直接替换整组。可明确只重画未改的面，或在原组旁新建整组。原组的手绘和混合属性保留，不能部分覆盖。禁止代码直接访问已有层、授权、外部资源或任意命令。

## 场景着色写法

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
    - 纹理绑定预算（每个着色阶段 16 张，WebGPU 默认值，three 为每张纹理另配一个 sampler）：每套材质最多 3 个贴图绑定（基础色、法线、ORM 打包），普通表面的阴影贴图最多 8 张（过渡做法，最终方案另立 change）。同一个 `Texture` 对象只占一个绑定，所有占位图共用同一个对象。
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
  - 需要随帧变化的量（TRAA 抖动、时域噪声）只取渲染器创建入口提供的帧序号；不读墙钟时间，也不依赖渲染器自己的 rAF 计数。每张导出图从帧序号 0 开始；跨帧累积的状态（实时 GI 世界空间追踪层的探针和反射历史）在这时一并清空。
  - 预计算表（LUT，例如物理大气的透射率、多次散射、天空视图和空气透视）用全屏片元 pass 写入 `RenderTarget`，3D 表写入 `RenderTarget3D` 的各层或拼成 2D 图集；不用 compute 写存储纹理。理由是 WebGL2 后端的 compute 由 transform feedback 模拟，只能写存储缓冲。
  - 默认两个后端都支持。只支持 WebGPU 的功能须经所属 Epic 修订确认，并按统一规则降级和认领（`scene-world-environment` design「只支持 WebGPU 的统一规则」）。已确认只支持 WebGPU 的：实时 GI 的世界空间追踪层（`scene-world-space-gi`，降级与认领方式见该 Epic design「能力与容量」）。
  - 光追（实时 GI 的世界空间追踪层，以及将来的路径追踪）：场景的 BVH、材质表、求交和命中点着色只经光追底座（`render/trace/`）获得，每个渲染设备一份、跨导出图复用。命中点着色使用与光栅相同的材质参数和预设函数、灯光 uniform（含预曝光）和场景环境贴图，阴影朝灯光发阴影光线（屏幕外的命中点不在视锥拟合的阴影贴图覆盖范围内）；命中点的光照模型是与光栅等价的另一份实现（three 的光照模型只在材质构建时运行），由同一表面的光栅对照测试把关。只支持 WebGPU 的光追可以用 compute 写存储缓冲和存储纹理（上一条对 LUT 的限制只针对两个后端都要运行的预计算表）。为它重新标定的常数（SSGI 增益、环境光填充、收敛帧数、时限）只在这一层构建时生效，其余情况保持原值。为性能做的几何简化只用在画面上看不出差别的地方：漫反射探针的光线追误差受控的代理（按 ε 简化，由画质对照把关），锐利反射和将来的路径追踪追原始几何；规模超出设备容量时逐档降级并明确提示，不悄悄降低画质（`scene-world-space-gi` design I8）。导出和 `render_view` 等光追底座就绪后才开始计帧，结果不随构建快慢变化。
  - 物理天空下光照按物理单位（亮度 cd/m²，平行光照度 lux，点光和聚光 cd），光源强度在送进 GPU 前乘以曝光系数（预曝光）；天空 LUT、空气透视和环境贴图等环境派生数据按「环境相对单位」存储（乘以只取决于环境的 s_env），每个观看者再乘以相对系数；天空、灯光和材质写入 HDR 缓冲前钳到 60 000。这样 RGBA16F 缓冲在正午不溢出，夜里也不下溢（`scene-world-environment` design「物理单位与曝光」）。着色代码里不写绝对亮度的常数；绝对量只出现在 `world/exposure` 和 `world/atmosphere` 的 CPU 端。
  - 环境类效果（天空、太阳光、天空光照、空气透视、体积，以及将来的云和地表效果）取同一份天体方向、大气 LUT 和曝光，不各自近似。天体位置只由文档字段算出，不读当前时间。
  - 第三方 3D 组件（drei 等）只用不含自定义着色器的。引入新组件前先确认它能在 `WebGPURenderer` 下运行，再加入静态检查的白名单。
  - three 锁定精确版本；升级时重跑迁移等价对照（`scene-webgpu-renderer` AC-1 的参考场景集）。`three-mesh-bvh` 和 `meshoptimizer`（直接依赖）同样锁定精确版本；升级时重跑 `scene-world-space-gi` 的参考场景对照，并核对 `three-mesh-bvh/webgpu` 的不稳定接口（包括项目用到的非公开扩展点）。
  - fork 进项目的 three 节点和着色代码（正交 GTAO、天空、SSGI，以及 `scene-world-space-gi` 起的 SSR）在文件头注明上游版本和改动的行；升级 three 时逐个与上游比对。`three-mesh-bvh` 的增量打包用子类扩展，不 fork（修订 v3），依赖的非公开接口在文件头列出。
  - three r186 在 compute 阶段的限制（`TextureNode.grad()`、PMREM 的环境旋转）由 `render/trace/` 里一个限定范围的补丁模块处理：只改 compute 阶段原本会报错的分支，光栅着色器不受影响；文件头注明上游版本、改动的方法和对应的上游 issue，升级 three 时先检查能否删除（`scene-world-space-gi` 修订 v3）。按论文或外部示例自写的着色代码（Hillaire 物理大气）在文件头注明参照的论文和示例版本。
  - 透明背景渲染钩子（`scene-transparent-background`）：对 `NodeMaterial.prototype.setupFog` 与 `PhysicalLightingModel`（透射材质 `(1 - F)` 覆盖率与 `finish` 镜面高光 alpha 下界）的扩展须严格按当前渲染通道的 `builder.context` 标记门控（仅透明主场景 pass 及对应的预编译入口注入稳定的派生 `contextNode`，隔离着色器缓存键），确保不透明导出、非最终渲染视口与 `render_view` 编译出与上游完全一致的着色器；GI 主画面的去底由独立的 `transparentBackground` 字段控制，保留 Three 的 `PassNode.transparent` 半透明绘制队列语义。四通道 SMAA 边缘检测与本地 TRAA 子类只用于透明模式。TRAA 子类局部移植 `setup` 的 resolve 建图并继承上游历史资源管理。玻璃的本地 `start` 从原始折射采样取得背景 alpha，保留透射 RGB 和上游光照顺序。上述位置注明 `three 0.186.1` 上游文件与行号并由单测守卫，升级 three 时逐项核对。
- **为什么**：`WebGPURenderer` 只接受节点材质。只有一份着色源码，WebGPU 和 WebGL2 两个后端以及将来的 compute 路径追踪器才能共用同一份定义，不会出现两套实现的外观漂移；预设写成不依赖渲染器的纯函数，才能在 compute 着色器里复用。
- **不适用于**：不做 3D 渲染的 2D canvas（例如画布页的生成遮罩用 2D context）；沙箱里的几何代码只生成几何、不渲染。
- **检查**：`make check-frontend` 中的静态检查（`scene-webgpu-renderer` R1 交付）：`frontend/src` 里出现 `WebGLRenderer`、`WebGLRenderTarget`、`ShaderMaterial`、`RawShaderMaterial`、`onBeforeCompile`、`ShaderLib`、`ShaderChunk`、GLSL 模板字符串、`three/examples/jsm/postprocessing/*`、`three/addons/objects/Sky.js`、非 WebGPU 版的 `lines/*`，或白名单以外的 drei 组件时失败。`frontend/src/creative-scene/world/` 和 `render/` 里出现 `Date.now()` 或无参的 `new Date()` 时也失败（`scene-world-environment` W2 交付；节流用的 `performance.now()` 不影响画面，不在此列）。`frontend/src` 里出现 `wgslFn` 或 `wgslTagFn` 时同样失败，`render/trace/` 的包装模块除外（`scene-world-space-gi` S1 交付）。「分叉里不放隐式导数的采样」和「分叉之前先存成变量」写不成静态检查，由在本机 GPU 上运行的定向 e2e 把关。
- **例子**：
  - `frontend/src/creative-scene/materials/patterns.ts` 的预设函数；
  - `frontend/src/creative-scene/materials/maps.ts` 的贴图映射，光栅与 `render/trace/hit.ts` 共用（C5c1 交付后）；
  - `render/` 下的渲染器创建入口（R1 改写后）；
  - `render/trace/` 的光追底座（`scene-world-space-gi` S1 交付后）；
  - 分叉里的采样：`render/volumes/lights.ts` 的点光阴影查找，每步无条件采样，再乘以范围掩码；`render/probes/lookup.ts` 的探针采样，显式指定 LOD（S2 交付后）。
  - 分叉之前先存成变量：`render/probes/lookup.ts` 的 `probeIrradiance` 在入口把位置、法线和视线方向存成变量（S2 交付后）。

## 场景渲染批次

- **约定**：
  - **身份**：场景图里每个物件都有一个以物件 ID 命名的 group，它是身份、变换、可见性和拾取的唯一来源。渲染端为了少画几次而做的合并、共享和实例化，统称「渲染批次」，都是派生状态：可以随时重建，不写进场景文档、GLB 或 manifest，也不进渲染指纹。
  - **画质优先**（owner 2026-10-24）：批次层和阴影缓存不得改变画面，包括透明排序、幽灵模型、选中描边和线框边线。允许近似的优化（视口 LOD、阴影隔帧更新）要由 owner 看图确认肉眼看不出，而且出图（导出、`render_view`）不用。
  - **合并只在加载后做**：模型的网格片（`partsOf` 产出的 `ModelMeshPart`，即 GLB 里的每个 mesh，不是命名部件 `part:<id>`）在 `models/cache.ts` 的 `partsOf` 里合并：
    - 分组键是「槽位、hint、材质常量全部字段、顶点属性签名（名称、`itemSize`、`normalized`、数组类型）、是否有索引」；
    - 用 `mergeGeometries(geoms, false)`，不生成 group；
    - 组按场景树遍历中首次出现的顺序排列，组内按遍历顺序拼接，只有一个成员的组沿用原几何；
    - 合并时记录每个网格片的索引区间（非索引几何记顶点区间）和它自己的包围球、包围盒，用 three 的 `computeBoundingSphere` / `computeBoundingBox` 在原网格片上算。

    消费方看到的仍是 `{geometry, slot, hint, constants}`，网格片范围经 `piecesOf(geometry)` 只读获取。
  - **需要等价的地方按网格片画**：槽位解析出的材质半透明或透射时，以及幽灵模型，按网格片绘制「范围视图」几何：与合并几何共用 attribute 和 index，只设 `drawRange` 和该网格片的 `boundingSphere`。选中描边的外壳、线框边线也按网格片分别生成再拼接，不跨网格片计算。
  - **按包围体工作的地方逐个网格片读**：原来逐 mesh 读几何包围盒的模块（太阳级联拟合、视口取景）改为逐网格片读，点选先按网格片的包围体剔除。新增这类模块时同样处理，否则合并会悄悄改变阴影或取景。
  - **模型代码不负责合并**：沙箱的 `lib` 不提供合并，Skill 和工具说明也不要求作者合并。部件（`part:`）和挂点（`anchor:`）在 GLB 里保持原样。
  - **按 draw 数衡量性能**：视口开销以「每帧 draw 数」为主要指标，由 `SceneRenderer` 每帧记录（draw 数、三角面、`render()` 的 CPU 毫秒）。新增渲染 pass 或阴影类型时，在设计里写明它让每个物件每帧多画几次。
- **为什么**：three r186 的 `WebGPURenderer` 每次 draw 约 3 µs CPU，帧时随 draw 数线性增长，与显卡无关。代码模型的 part 原样成为 draw，是视口卡顿的根因（`scene-performance` 的 `drawcall-diagnosis.md`）。合并放在渲染端，任何来源的模型都能受益（助手、创作者改的代码、资产库、以后的外部导入），GLB 也保留了部件结构。
- **不适用于**：
  - 辅助显示（灯光图标、摄像机视锥、网格、gizmo）：它们不在 0 号图层的主体里，数量少，不参与批次；
  - 占位块（模型加载中或不可用时画的包围盒）：它不是模型几何。
- **例子**：`frontend/src/creative-scene/models/cache.ts` 的 `partsOf`（P1 交付后）。

## 关键帧求值

- 约定：
  - 场景按帧求值只有一套规则，Go（`backend/internal/creativescene/evaluate.go`）与 TS（`frontend/src/creative-scene/timeline/evaluate.ts`）各实现一份，两端跑同一份测试向量：`backend/internal/creativescene/testdata/keyframe_eval.json`（由 `testdata/keyframe_eval_gen.py` 生成），由 `make generate` 复制到前端 `frontend/src/creative-scene/timeline/keyframe_eval.gen.json`，`make generate-check` 比对漂移。改规则时先改生成脚本与测试向量。
  - 帧号是非负整数。通道的关键帧按帧号严格递增。
  - 帧在第一个关键帧之前时取第一个关键帧的值，在最后一个关键帧之后时取最后一个的值；命中某关键帧帧号时直接取该关键帧的值。
  - 帧落在两个相邻关键帧 `a`（左）与 `b`（右）之间时，按左边关键帧 `a.interp` 计算：
    - 离散属性（`discrete`：布尔、枚举、字符串及 `aspect`、`sensor_mm`、`focus_object_id`）只允许 `constant`，直接取左值。
    - `a.interp == "constant"` 直接取左值。
    - 其余 4 档先计算线性进度 `t = (frame - a.frame) / (b.frame - a.frame)`（`0 < t < 1`），再映射缓动因子 `u`：
      - `linear`：`u = t`
      - `ease_in`：`u = t^3`
      - `ease_out`：`u = 1 - (1 - t)^3`
      - `ease_in_out`：`t < 0.5` 时 `u = 4 * t^3`，否则 `u = 1 - ((-2 * t + 2)^3) / 2`
    - 按通道采样类型用 `u` 计算插值结果：
      - `number` / `vector`：数值和数组逐分量线性插值 `a + (b - a) * u`。
      - `quaternion`：点积为负时先把右值取反（走最短路径），再按 `u` 做球面线性插值并归一化；夹角小于 `1e-6` 弧度时退化为线性插值后归一化。
      - `color`（`#rrggbb`）：解析左右关键帧颜色（大小写不敏感的 6 位十六进制 `#rrggbb`）为 sRGB 三通道整数 `[0, 255]`，每通道按 `clamp(floor(ca + (cb - ca) * u + 0.5), 0, 255)` 四舍五入并格式化为小写 `#rrggbb`；仅在两键之间插值时格式化为小写，命中关键帧、端点外推或 `constant` 保持时原样返回所存字符串（避免破坏既有大写十六进制颜色场景的渲染指纹）。
      - `time_hhmm`（`"HH:MM"`，`00:00`…`23:59`）：换算为当日分钟整数 `m = hour * 60 + minute`（`0…1439`），按 `clamp(floor(ma + (mb - ma) * u + 0.5), 0, 1439)` 四舍五入并格式化回两位 `"HH:MM"`。
  - 求值覆盖两层通道，且不改写输入快照：
    - 场景级通道 `scene.animation`（`environment.*`、`render.*`）写回求值结果的 `scene.environment` / `scene.render`；求值后若 `environment.fog != null` 且 `fog.far <= fog.near`，确定性钳位 `fog.far = fog.near + 0.001`。
    - 物件级通道 `objects[].animation` 写回对应物件的基础字段（骨骼通道写回 `pose` 后按 `data: 场景文档`「姿态」规范化）。
    - 求值后的场景（Go `EvaluateAt` 与 TS `evaluateAt` 两端均如此）去掉 `timeline`、`scene.animation` 和各物件的 `animation`，基础值保留在原快照中但不参与该帧；前端面板从存储快照读取时间线元数据，共用测试向量直接比对完整求值输出并断言三处元数据均已剥离。
  - 求值结果的使用方：渲染、导出、渲染指纹、助手按分镜读取。不要在别处另写插值。
- 为什么：服务端按求值结果算渲染指纹，编辑器按求值结果播放与出图，两边差一点就会误报过时或导出与视口不一致。规则很小，在 Go 与 TS 各实现一份并用共用测试向量锁死，比引入跨端运行时简单可靠；颜色采用 sRGB 逐通道整数四舍五入、时刻采用分钟四舍五入，避免跨平台 `pow` 浮点尾数引发的 1 LSB 指纹漂移。
- 不适用于：手调贝塞尔控制柄和曲线编辑（后续加 `interp = "bezier"` 时扩展本条）；蒙皮后的顶点不由求值器计算，求值器只给出骨骼通道的值。
- 例子：`backend/internal/creativescene/evaluate.go`（`EvaluateAt` / `sampleKeys`）与 `frontend/src/creative-scene/timeline/evaluate.ts`（`evaluateAt` / `sampleKeys`），测试向量在 `backend/internal/creativescene/testdata/keyframe_eval.json`。

## 角色卡展开为生成参考

- **约定**：角色卡在生成参考里**先展开、再做任何检查**。`creativecanvas` 提供一个带事务的展开步骤，接在 `orderedGenerationRefs`（纯图计算）之后，被三处共用：路由预检读草稿（`GenerationDraftInTx`，由 `creativegeneration` 的共享路由准备调用）、锁内受理（`generation.go` 中逐项核对参考的那段）、提示词编译（`CompileGenerationPromptInTx`）。三处拿到的有序参考和编译后的提示词完全相同，锁内受理照常逐项比对。规则：
  1. 参考来源的内容修订是 `kind = character` 时，在排序中的位置不变，替换成它的 `views`，按 `views` 的顺序依次排列，每张的 `role` 取原连线的 `role`。读集仍记原来的角色卡节点。
  2. 展开后的图片按现有规则编号 `[图1]`、`[图2]`…，并在「参考编号说明」中为角色卡展开出的每张图片附带角色名、中文视角标签（`front` 正面、`three_quarter` 四分之三侧、`side` 侧面、`back` 背面、`face` 脸部特写、`full_body` 全身、`detail` 细节、`turnaround` 设定图（多视角同框）、`other` 参考图）以及可选 `note`：
     - 无 `note`：`[图N] 对应附件第 N 项（角色「<name>」· <视角>）`
     - 有 `note`：`[图N] 对应附件第 N 项（角色「<name>」· <视角>：<note>）`
     - 非角色卡参考项格式保持不变（`[图N] 对应附件第 N 项`、`[视频N] 对应附件第 M 项`、`[音频N] 对应附件第 K 项`）。若具体视频供应商协议将附件拆为分组数组或首尾帧字段，由对应适配器在线协议层完成编号说明翻译，不破坏画布统一提示词契约。
  3. 提示词中的 `@[角色卡节点 ID]` 编译成 `「<name>」（[图a]–[图b]）`，只有一张图时为 `「<name>」（[图a]）`。
  4. 只要参考里有角色卡，提示词末尾就追加下面这段（提示词里没有 `@` 时也追加），每个角色卡一行，按首次出现的顺序，并按 `ip` / `work` / `variant` 的非空项补充角色身份元信息（三者均为空时省略分号后片段；**`aliases` 绝不写入媒体生成提示词**，防止组织代号或外号被生成模型按字面含义误画或误生成）：
     ```
     角色设定：
     - 「<name>」（[图a]–[图b]；IP：<ip.name> / 作品：<work> / 版本：<variant>）：<appearance>
     ```
  5. 参考张数、单张大小、提示词长度仍由实际路由的策略判断（预检时）。展开后超限时拒绝，不丢图、不截断；策略中图片数量上限规则保持独立的无前提（`When == nil`）`lte` 上限规则，使诊断精确报告当前模型的图片张数上限、展开总数和每张角色卡贡献的张数。
  6. 展开出的每张图片照常经生成参考检查；某张不可用或超限时拒绝，错误详情指出是哪张角色卡的哪张图。
  7. **持有与溯源**：执行的输入关系（`creative_execution_refs`，`direction = input`）按发送顺序写展开后的参考（role 取连线的 role），另外每个角色卡版本写一行 `role = character`。`role = character` 的行不发给模型，派发前的参考复核和衍生权利计算跳过它（展开出的图片已经逐张在列）；发布结果时和其他输入关系一起复制到结果版本的输入关系（`creative_node_version_input_refs`）。这样执行期间由执行记录持有、之后由结果版本持有，GC 不会回收被结果引用的角色卡版本。现有「输入最多 50 项」的上限只算发给模型的参考，`role = character` 的行另计，最多 8 行。
  8. 溯源快照加 `characters: [{node_id, content_id, content_revision_id, name, images: [a, b]}]`，用于界面显示「用了哪张角色卡的哪个版本、对应第几张到第几张图」；持有靠第 7 条的关系行，不靠快照。
- **为什么**：摄影师和助手只需要连一个节点即可同时用于图片与视频生成；展开集中在一处，预检、受理、编译不会各算一套。拒绝而不截断，是因为悄悄少几张参考图会让角色一致性下降，又看不出原因；每张展开图标明中文视角与 `note`、角色设定行附带 `ip`/`work`/`variant` 而排除 `aliases`，可同时提升多图/多模态生成模型的视角理解与避免代号字面污染。
- **例子**：图片或视频生成节点连了角色卡「芙宁娜」（`ip: 原神`、`variant: 常服`，2 张参考图：`turnaround`、`face` 带 `note: 异色瞳特写`）和一张图片「场景参考」，提示词「@[n_char] 站在 @[n_bg] 的台阶上」→ 发送的图片依次为芙宁娜的 2 张和场景参考，编译为「「芙宁娜」（[图1]–[图2]）站在 [图3] 的台阶上\n\n参考编号说明：[图1] 对应附件第 1 项（角色「芙宁娜」· 设定图（多视角同框））；[图2] 对应附件第 2 项（角色「芙宁娜」· 脸部特写：异色瞳特写）；[图3] 对应附件第 3 项\n\n角色设定：\n- 「芙宁娜」（[图1]–[图2]；IP：原神 / 版本：常服）：白发及肩……」。执行输入关系 4 行：3 张图片加 1 行 `role = character`。

## 标准人形骨骼

### 规则

- **骨骼列表与骨骼链**（VRM 1.0 humanoid；括号内为父骨骼）：
  - 躯干与头：`hips`（无）、`spine`（hips）、`chest`（spine）、`upperChest`（chest）、`neck`（upperChest）、`head`（neck）、`leftEye` / `rightEye` / `jaw`（head）。
  - 腿（左右各一组，以 `left` 为例）：`leftUpperLeg`（hips）、`leftLowerLeg`、`leftFoot`、`leftToes`，依次为父子。
  - 臂：`leftShoulder`（upperChest）、`leftUpperArm`、`leftLowerArm`、`leftHand`，依次为父子。
  - 手指：拇指 `leftThumbMetacarpal`、`leftThumbProximal`、`leftThumbDistal`；其余四指（`Index`、`Middle`、`Ring`、`Little`）为 `left<指>Proximal`、`Intermediate`、`Distal`。每根手指的第一节的父骨骼是 `leftHand`，其后依次为父子。
- **必需骨骼**（15 根）：`hips`、`spine`、`head`，以及左右的 `UpperArm`、`LowerArm`、`Hand`、`UpperLeg`、`LowerLeg`、`Foot`。其余为可选。
- **映射**：标准骨骼名 → 节点下标，只能指向骨架摘要里的关节，一个节点至多映射一根标准骨骼。
- **层级嵌入**：对每根映射的标准骨骼 b（`hips` 除外），沿节点树向上找最近的、也被映射了的祖先节点，它映射的标准骨骼必须是 b 在骨骼链上的祖先（不必是直接父骨骼）。必需骨骼违反时整份映射不成立；可选骨骼违反时，浏览器在提交前把它从映射里去掉并提示，服务端收到违反的映射一律拒绝。
- **标准空间**：Y 轴向上，角色面朝 +Z，角色的左手边是 +X，静止姿势为 T 姿势（双臂沿 ±X 平伸，手背朝上，腿沿 −Y）。
- **姿态**：每根标准骨骼一个单位四元数 q_b（标准空间里相对 T 姿势的变化），缺省为单位四元数。沿骨骼链组合：G(hips) = q_hips，G(b) = G(父骨骼) · q_b。角色缺少的骨骼照样参与组合，它的 q 传给子骨骼。q_b 是跨角色通用的写法：镜像、跨角色套用、姿态库都用它。
- **静止姿势的标准空间旋转 r_b**（scene-pose-system 子项 4，修订 v12）：由静止骨架算出。对映射的骨骼，G_rest(b) = F⁻¹ · R(n) · T(n)⁻¹ · F，其中 R(n) 是节点静止时的世界旋转；角色缺少的标准骨骼 G_rest(b) = G_rest(父骨骼)；r_hips = G_rest(hips)，r_b = G_rest(父骨骼)⁻¹ · G_rest(b)。所有骨骼取 q_b = r_b 时，套用结果就是模型的静止姿势。没有被 T 姿势校正的骨骼，r_b 为单位四元数。
- **相对静止姿势的写法**（修订 v12）：场景里的姿态（`data: 场景文档`「姿态」、骨骼通道）每根标准骨骼存 p_b，即相对模型静止姿势的变化，套用时 q_b = r_b · p_b。p_b 为单位四元数就是静止姿势，没写的骨骼也是静止姿势，与 Blender 姿态骨骼的「清除旋转」相同。r_b 因角色而异，所以 p_b 只对这个模型成立：镜像先换成 q_b，镜像后再用目标骨骼的 r 换回；跨角色套用（子项 5）同理经 q_b。
- **朝向**：F 由静止骨架算出：上 = `head`（没有时 `neck`）的世界位置减 `hips`；+X = `leftUpperArm` 减 `rightUpperArm`，去掉沿「上」的分量；前 = +X × 上。F 是把标准轴 (X, Y, Z) 转到 (+X, 上, 前) 的旋转。
- **T 姿势校正**：按骨骼链从上到下，对 `UpperArm`、`LowerArm`、`Hand`、`UpperLeg`、`LowerLeg` 把「本骨骼到下一根骨骼」的世界方向按最短弧转到 F 作用后的标准方向（臂为 ±X，腿为 −Y；`Hand` 的方向取到 `MiddleProximal`，依次退到 `RingProximal`、`IndexProximal`，都没有时不校正）。随后 `Hand` 再绕自身方向转动，使手背法线「(`IndexProximal` − 手) × (`LittleProximal` − 手)」（没有小指用 `RingProximal`；右手取反）在垂直于手方向的平面上的投影，与 F·(0, 1, 0) 的投影同向；缺食指，或小指、无名指都缺时不转。记校正后每根映射骨骼的世界旋转为 T(n)。校正只用于换算，不改模型。
- **套用**：被映射的骨骼 n = map(b)，世界旋转 = F · G(b) · F⁻¹ · T(n)，从上到下依次写入；未映射的节点保持静止时的局部变换。
- **求值顺序**：姿态 → 节点约束（`model.rig.constraints`，按 VRMC_node_constraint 1.0 的 roll / aim / rotation 语义，按 `data: 模型内容`「骨架与人形映射」定义的依赖做拓扑排序：aim 还依赖被约束节点父链上的约束）→ 蒙皮。视口、静态化几何、导出、`render_view` 都相同。
- **镜像**：标准骨骼名的 `left` 与 `right` 互换，q_b 的四元数 (x, y, z, w) 变为 (x, −y, −z, w)。场景里的 p_b 先换成 q_b 再镜像，结果用目标骨骼的 r 换回 p；骨盆位移镜像时取 (−x, y, z)。
- **跨角色姿态换算、骨盆位移缩放与比例混合**（scene-pose-system 子项 5，修订 v14）：
  - **存储**：人形姿态资产（`data: 姿态资产`、`data: 内置姿态库`）每根收录骨骼存标准空间旋转 q_b，且**保留单位四元数 `[0, 0, 0, 1]`** 以明确区分「该骨骼被收录为 T 姿势」与「该姿态资产不涉及此骨骼」。
  - **腿长与骨盆位移缩放**：模型的标准静止腿长 `leg_length_m` 在**静止模型根空间**内计算（T 姿势校正之前或恢复静止之后；计入模型根以下各骨架节点变换，排除场景实例与父组的外部变换，确保场景缩放不重复计入）：令 `up = F·(0, 1, 0)`，要求 `hips`、`leftFoot`、`rightFoot` 均已映射（合法标准人形必备），取 `max(dot(hips − leftFoot, up), dot(hips − rightFoot, up))`；结果 `< 0.05 m` 或 `> 5.0 m` 或缺失任一脚骨时省略（不缩放）。把带 `hips.position` 和 `leg_length_m` 的人形姿态资产套用到目标人形模型时，位移乘以缩放因子 `clamp(target_leg_length_m / source_leg_length_m, 0.2, 5.0)`（任一侧缺腿长时取 `1`），镜像时再取 `(−x, y, z)`，结果钳位在每轴 ±100 m。
  - **套用与混合**：设目标角色当前显示旋转为归一化单位四元数 `q_start = r_target(b) · p_start(b)`，目标旋转为归一化单位四元数 `q_goal`（未镜像取资产 `q_b`，镜像取 `mirror(q_{mirrorBone(b)})`）。按混合比例 `t`：`t = 0` 直接保持原状；否则用副本计算最短弧差值 `delta = normalize(q_start⁻¹ · q_goal)`（取 `delta.w ≥ 0`；恰好 180° 即 `|delta.w| < 1e-7` 时取 `(x, y, z)` 首个非零分量为正以保证轴向确定），角 `< 1e-7 rad` 时 `delta^t = I`，否则沿差值旋转轴缩放角度得 `q_blend = normalize(q_start · delta^t)`（`t ∈ [0, 1]` 等价于最短弧球面线性插值；`t < 0` 或 `t > 1` 支持外推），再换回目标存储值 `p_blend = r_target(b)⁻¹ · q_blend`。骨盆位移按 `lerp(pos_start, pos_goal, t)` 线性混合并钳位在 ±100 m。目标模型未映射但属于标准 55 骨的骨骼，因 `r_target(b) = I` 照常换算并在求值链上向下传递。
- **骨架的几何条件**（Epic 修订 v7）：朝向和 T 姿势校正要用静止骨架的位置，服务端的骨架摘要不含位置，所以由浏览器在导入时判定，不满足时这份人形映射不成立（同必需骨骼违反）。令 s 为 `hips` 到 `head` 的距离：
  - s < 1e-4 m，或「左上臂减右上臂」去掉沿「上」的分量后长度 < 0.05·s：朝向无法确定。
  - 被校正的骨骼到下一根骨骼的距离 < 1e-3·s：方向无法确定。
  - 映射骨骼及其祖先的世界矩阵有非均匀缩放（三个轴的缩放比 > 1.01）时，人形映射照常成立，但导入对话框提示「骨骼带非均匀缩放，摆姿态时可能变形」。
  渲染端加载时重算朝向；仍然退化（只可能来自绕过浏览器检查的客户端）时，按非人形骨架处理并在属性栏提示。

### 理由

参照 VRM 的规范化骨骼：姿态只依赖标准骨骼名，与角色的局部轴、辅助骨、比例、静止姿势和导出朝向都无关。穿刺①（scene-pose-system 子项 3 `discovery/research/2026-11-09-retarget-spike.md`）在这五类差异下比较每根骨骼的完整旋转，与基准相差 0.000°；四个真实角色和两个内置素体的肢体方向误差 0.00°。只校正四肢和手，是因为脊柱、头、肩、脚的静止姿态本来就因角色而异，强行摆正会改变角色的体态。场景里的姿态相对模型静止姿势存储（修订 v12），是因为 T 姿势校正把每个角色的四肢摆到标准方向：如果按 q_b 存，没写的骨骼会跳到校正后的 T 姿势（内置素体差 1–2°，A 姿势角色差几十度），服务端也无从判断哪个值等于静止姿势。姿态资产与内置姿态则按 q_b 存储并保留单位四元数，从而同时满足跨 A/T 姿势精准复用与局部姿态（如纯手势、上半身）只改收录骨骼的要求。

### 适用边界

- 适用：带蒙皮、有标准人形映射的模型（导入的模型和内置模型）。
- 不适用：
  - 非人形骨架，按节点下标寻址，只在同一骨架（相同 `skeleton.fingerprint`）上复用；混合时直接在节点局部相对旋转空间做 `p_start · (p_start⁻¹ · p_goal)^t`，不支持镜像与腿长缩放。
  - 没有节点约束的辅助骨保持静止。这是已知局限：靠扭转骨分担形变的模型和没有扭转骨的模型（含内置素体），手绕前臂大角度转动时手腕会捏起。
  - 体型比例差异造成的肢体接触点偏差（手扶腰、脚踩地）不做自动 IK 校正，由摄影师用姿态模式 IK 微调。
- 实现：TS 一份（求值、换算、镜像、混合、腿长计算、映射识别与嵌入预检）。Go 只实现必需骨骼、层级嵌入与姿态载荷外形校验。两端的校验共用一份 JSON 测试向量。

## 人形关节语义与手势映射

### 规则

本模式建立在 `patterns: 标准人形骨骼` 的标准空间（右手系：`+Y` 向上、角色面朝 `+Z`、角色左手边为 `+X`；T 姿势下左臂沿 `+X`、右臂沿 `−X`、手背朝 `+Y`、双腿沿 `−Y`）之上，规定助手摆姿工具把解剖学语义角度与高层手势确定性映射为标准空间旋转 `q_b` 的公式、0° 基准与生理活动范围（ROM）。令 `s = +1` 表示左侧（`left*`）、`s = −1` 表示右侧（`right*`），`R_a(θ)` 表示右手定则绕标准轴 `a` 旋转 `θ` 度。

- **左右对称与零歧义约定**：所有语义角度均采用人体解剖学的直观正方向；除 `leftEye` / `rightEye` 的 `yaw` 采用共同视向（正值均朝角色左侧看，便于同时注视同一方向，作为显式镜像例外）外，其余左右肢体同名参数均按 `s` 自动注入镜像符号，使同一组参数在左右肢体上精确满足 `patterns: 标准人形骨骼` 的镜像关系 `(x, y, z, w) ↔ (x, −y, −z, w)`。
- **核心骨骼语义轴、组合顺序与生理活动范围（ROM）**：共 **25 根非手指标准骨骼**（躯干/头面 9 根、双臂 8 根、双腿 8 根）。未给出的轴取 `0°`（上臂 `set` 模式取垂臂 0° 基准）；超出 ROM 范围时钳位至边界值并在诊断列表 `clamped[]` 中回报，不直接拒绝整次调用。

| 骨骼 | 语义字段（单位：度） | 正方向含义 | 标准空间 `q_b` 组合公式 | 生理活动范围（ROM） |
|---|---|---|---|---|
| `hips` | `pitch`, `yaw`, `roll` | 前倾 / 左转 / 右倾 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-45, 90]`, `yaw [-180, 180]`, `roll [-45, 45]` |
| `spine` | `pitch`, `yaw`, `roll` | 前弯腰 / 左扭腰 / 右侧屈 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-30, 60]`, `yaw [-45, 45]`, `roll [-30, 30]` |
| `chest` | `pitch`, `yaw`, `roll` | 胸椎前倾 / 左转 / 右倾 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-25, 45]`, `yaw [-40, 40]`, `roll [-25, 25]` |
| `upperChest` | `pitch`, `yaw`, `roll` | 上胸前倾 / 左转 / 右倾 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-20, 35]`, `yaw [-30, 30]`, `roll [-20, 20]` |
| `neck` | `pitch`, `yaw`, `roll` | 低头 / 左转 / 右歪 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-35, 40]`, `yaw [-45, 45]`, `roll [-30, 30]` |
| `head` | `pitch`, `yaw`, `roll` | 低头 / 左转 / 右歪 | `R_y(yaw) · R_x(pitch) · R_z(roll)` | `pitch [-40, 45]`, `yaw [-55, 55]`, `roll [-35, 35]` |
| `leftEye` / `rightEye` | `pitch`, `yaw` | 下看 / 共同向角色左侧看（镜像例外） | `R_y(yaw) · R_x(pitch)` | `pitch [-25, 25]`, `yaw [-35, 35]` |
| `jaw` | `open` | 张嘴（向下打开） | `R_x(open)` | `open [0, 35]` |
| `leftShoulder` / `rightShoulder` | `shrug`, `protract` | 耸肩(+)沉肩(−) / 含胸前收(+)扩胸后展(−) | `R_y(−s·protract) · R_z(s·shrug)` | `shrug [-15, 30]`, `protract [-20, 25]` |
| `leftUpperArm` / `rightUpperArm` | `raise`, `abduct`, `twist` | **自然垂臂 0° 基准**：前抬(+)后伸(−) / 向外侧抬(+)跨胸内收(−) / 外旋(+)内旋(−) | `R_x(−raise) · R_z(s·abduct) · R_y(s·twist) · R_z(−s·90°)` | `raise [-50, 170]`, `abduct [-35, 170]`, `twist [-85, 95]` |
| `leftLowerArm` / `rightLowerArm` | `bend`, `twist` | 屈肘(+)（0° 伸直，禁反折） / 前臂旋前(+)旋后(−) | `R_y(−s·bend) · R_x(twist)` | `bend [0, 145]`, `twist [-85, 85]` |
| `leftHand` / `rightHand` | `flex`, `deviate`, `roll` | 掌屈(+)背伸(−) / 尺偏(+)桡偏(−) / 手腕微滚转（防捏起保护） | `R_y(s·deviate) · R_z(−s·flex) · R_x(roll)` | `flex [-70, 75]`, `deviate [-20, 35]`, `roll [-20, 20]` |
| `leftUpperLeg` / `rightUpperLeg` | `raise`, `abduct`, `twist` | 前抬腿(+)后伸(−) / 外展(+)内收(−) / 外旋(+)内旋(−) | `R_x(−raise) · R_z(s·abduct) · R_y(s·twist)` | `raise [-35, 125]`, `abduct [-30, 75]`, `twist [-45, 55]` |
| `leftLowerLeg` / `rightLowerLeg` | `bend` | 屈膝(+)（0° 伸直，禁反折） | `R_x(bend)` | `bend [0, 145]` |
| `leftFoot` / `rightFoot` | `pitch`, `yaw`, `roll` | 踮脚(+)勾脚(−) / 脚尖外展(+)内扣(−) / 脚踝外翻(+)内翻(−)（足底朝身体外侧为正） | `R_y(s·yaw) · R_x(pitch) · R_z(s·roll)` | `pitch [-35, 55]`, `yaw [-25, 35]`, `roll [-25, 25]` |
| `leftToes` / `rightToes` | `pitch` | 脚趾下压(+)上翘(−) | `R_x(pitch)` | `pitch [-45, 35]` |

- **自然垂臂 0° 基准校验与奇异位形说明**：令上臂基准偏置 `B = R_z(−s·90°)`。`set` 模式下代入 `raise = 0, abduct = 90, twist = 0` 时 `q_b = [0, 0, 0, 1]`（精确还原 T 姿势）；代入 `raise = 0, abduct = 0, twist = 0` 时双臂沿 `−Y` 垂直自然下垂、掌心贴向大腿内侧、拇指朝 `+Z`。当 `abduct = 90°`（侧平举奇异位形）时，改变 `raise` 会绕水平臂长轴滚转而不改变肘方向；需要水平前摆时应改用 `raise = 90, abduct = 0` 或在当前姿态上用 `add` 叠加。
- **增量模式（`joint_mode = "add"`）**：
  - 零增量（传入轴全为 `0°`）必须**精确恒等返回**阶段 1 的 `q_base`，绝不对任意姿态库底姿做强行欧拉反解与覆写（例如 `hand_on_hip@1` 的右前臂含非语义 Z 轴分量，加零后保持原样）。
  - 输入增量首先按对应骨骼的 ROM 区间限幅并记入 `clamped[]`（不依赖对任意 `q_base` 的有损反解；单轴铰链骨 `LowerArm.bend`、`LowerLeg.bend`、`jaw.open` 在组合后额外核验不反折、不超上限）。
  - 组合公式：非上臂骨骼按 `q_b = normalize(q_base · q_delta)`；**上臂**将增量共轭回垂臂基准系，即令 `B = R_z(−s·90°)`、`Δ = R_x(−raise) · R_z(s·abduct) · R_y(s·twist)`，按 **`q_b = normalize(q_base · B⁻¹ · Δ · B)`** 叠加。该式在垂臂底姿 `q_base = B` 下精确退化为 `Δ · B`（与 `set` 完全一致）、在 T 姿势 `q_base = I` 下 `add {raise: 30}` 正确使手臂向 `+Z` 前摆 30°、在零增量时恒等返回 `q_base`，且左右精确保持 `(x, −y, −z, w)` 镜像同态。
- **手腕防捏起保护**：因无扭转骨模型（含内置素体）手腕绕前臂轴滚转超过 90° 会出现明显捏起（见 `patterns: 标准人形骨骼` 已知局限），手掌朝向的旋前/旋后由前臂 `LowerArm.twist`（`[-85°, 85°]`）承担，`Hand.roll` 硬限制在 `[-20°, 20°]`。
- **高层手指手势映射**（覆盖 30 根标准手指骨，每侧 15 根）：
  - **单侧确定性映射公式**（以左侧 `s = +1` 为基准定义，右侧 `s = −1` 由公式同态自动满足 `(x, −y, −z, w)` 镜像；所有弯曲度 `curl ∈ [0, 1]`、指缝张开 `spread ∈ [-1, 1]`）：
    - **四长指（`index` / `middle` / `ring` / `little`）**：满曲角（`curl = 1.0`，按内置 `fist_right@1` 校准，单位度 `[Proximal, Intermediate, Distal]`）与 `Proximal` 满张角（`spread = +1.0` 时绕标准 `+Y` 轴转角，正 `spread` 令食指向 `+Z`、无名/小指向 `−Z` 扇形张开）：
      - `index`：满曲 `[78, 98, 59]`、张开 `−12° · s · spread`；
      - `middle`：满曲 `[84, 103, 63]`、张开 `0°`；
      - `ring`：满曲 `[88, 104, 65]`、张开 `+8° · s · spread`；
      - `little`：满曲 `[93, 101, 68]`、张开 `+16° · s · spread`；
      - 旋转公式：`Proximal = R_y(s · spread_deg) · R_z(−s · curl_prox_deg)`、`Intermediate = R_z(−s · curl_inter_deg)`、`Distal = R_z(−s · curl_dist_deg)`。
    - **拇指（`thumb`，按内置 `fist_right@1` 三节校准）**：
      - `Metacarpal = R_y(s · clamp(37° · curl − 18° · spread, −25°, 45°)) · R_x(56° · curl)`；
      - `Proximal = R_z(−s · 16° · curl) · R_x(64° · curl)`；
      - `Distal = R_x(56° · curl)`。
  - **6 种预设的单侧 `(curl, spread)` 确定性数值表**（`strength ∈ [0, 1]` 缺省 `1`，将各指 `(curl, spread)` 从 `(0, 0)` 伸直态线性插值至预设值）：
    - `relax`：`thumb (0.20, 0.10)`、`index (0.22, 0.15)`、`middle (0.28, 0.00)`、`ring (0.34, 0.15)`、`little (0.40, 0.20)`；
    - `open`：`thumb (0.00, 0.60)`、`index (0.00, 0.50)`、`middle (0.00, 0.00)`、`ring (0.00, 0.50)`、`little (0.00, 0.50)`；
    - `fist`：`thumb (0.75, 0.00)`、`index (0.95, 0.00)`、`middle (0.95, 0.00)`、`ring (0.95, 0.00)`、`little (0.95, 0.00)`（精确吻合仓库内置 `fist_right@1`）；
    - `grip`：`thumb (0.55, 0.15)`、`index (0.72, 0.05)`、`middle (0.74, 0.00)`、`ring (0.76, 0.05)`、`little (0.78, 0.05)`；
    - `point`：`thumb (0.65, −0.10)`、`index (0.00, 0.00)`、`middle (0.90, 0.00)`、`ring (0.90, 0.00)`、`little (0.90, 0.00)`；
    - `pinch`：`thumb (0.52, −0.15)`、`index (0.58, −0.20)`、`middle (0.25, 0.10)`、`ring (0.30, 0.15)`、`little (0.35, 0.20)`。
  - **逐指覆盖与无预设边界**：同时传 `preset` 与 `fingers` 时，对应手指以 `fingers.<finger>` 的显式 `{curl?, spread?}` 覆盖预设插值结果（未给的字段沿用预设值）；**省略 `preset` 仅传 `fingers` 时，只修改 `fingers` 中显式点名的手指，未点名的其余手指保持阶段 1 底姿不动**（单指仅传 `curl` 或 `spread` 时另一字段取 `0`）。目标模型缺失对应手指骨骼时静默忽略该骨（与 `patterns: 标准人形骨骼` 一致）。
- **头部朝向（`head_look_at`）**：
  - 在阶段 2 完成后的隔离骨架 FK 状态上（经 `rig/pose.ts:pose()` 完整求值），取颈/头父链（优先最近映射的 `upperChest` → `chest` → `spine` → `hips`）的当前世界变换，将目标世界点 `T_world` 与 `head` 世界位置之差转换到**颈与头归零旋转时对应的头部标准空间**，以该参考系 `+Z` 为 `0°` 前向计算目标绝对 `yaw`（`atan2(x, z)`）与 `pitch`（`−atan2(y, hypot(x, z))`），**覆盖**写入 `neck` 与 `head`（不叠加阶段 2 旧转头角）。
  - 分配规则：`neck` 分担 `35%`、`head` 分担 `65%`；若 `neck` 触达 ROM 上限，未吸收余量顺延给 `head` 并在 `head` ROM 上限处钳位；若模型缺 `neck` 则全部分配给 `head`。
  - 退化边界：目标与 `head` 距离 `< 1e-4 m` 时不改动颈/头并报 `yaw_error_deg = 0, pitch_error_deg = 0, clamped = false, reached = false`（或在 `head_look_at_result` 标明未对准）；目标在正后方（`z < 0, |x| < 1e-6`）按 `+180°`（向左转）确定打破平局；目标在正上方或正下方（`hypot(x, z) < 1e-6`）令 `yaw = 0` 仅分配 `pitch`。最终 `yaw_error_deg` / `pitch_error_deg` 必须由写入颈头后再次 FK 求值的实际头部世界前向重测。
- **四肢两段式 IK 与 `pole_hint`**：
  - 复用 `pose/ik.ts:solveTwoBone`（`leftHand`/`rightHand` 驱动 `UpperArm`+`LowerArm`，**末端落点是腕关节**；`leftFoot`/`rightFoot` 驱动 `UpperLeg`+`LowerLeg`，末端落点是踝关节）。扶剑/握物需对准掌心握点时，通过 `offset_m` 叠加腕点到握点偏移。
  - `solveTwoBone` 保留现有交互路径的起始平面传输，新增可选目标弯折方向参数 `poleDir`：
    - 传入 `pole_hint`（方向枚举 `out`/`in`/`back`/`forward`/`up`/`down` 在角色标准空间解释并经 `prepared.facing` 转入根空间，或世界向量 `[x,y,z]` 经角色世界矩阵逆线性部分转入根空间）时，在目标向量 `dir = normalize(T_root − root)` 的垂面内投影得单位侧向 `side = acrossOf(poleDir, dir)`，令目标弯折平面法线 **`normal = side × dir`**（使 `ik.ts` 内的 `dir × normal = side` 精确将肘/膝放在 `poleDir` 所指半空间），同时保持起始骨架的 `c.normal` 供 `frameTurn` 使用；
    - 未传 `pole_hint` 时沿用当前阶段肢体弯折平面；若肢体近乎伸直（`|u × v| < 1e-6`），回退方向取规格约定的角色标准方向（肘朝 `−Z` 后方、膝朝 `+Z` 前方，经 `prepared.facing` 转至根空间），避免不同导入模型的节点局部 X 造成膝盖反折；
  - 求解后按 `ikValues` 路径经 `storedRotations` 依父子顺序反解并核验不反折，再由最终 FK 世界矩阵重测实际落点，报告 `reached`（残差 `≤ 0.01 m`）与 `residual_m`。

### 理由

LLM 直接计算 3D 四元数或猜测局部骨骼轴极易出错（轴序混淆、左右镜像反号、把 T 姿势 0° 当成自然垂臂、30 根手指骨消耗大量上下文且易折反）。以自然垂臂为上臂 0°、左右参数同向自动镜像、高层手势加生理 ROM 钳位，使模型只需用贴近摄影与解剖直觉的角度即可产出自然人体动作，同时规避内置素体无扭转骨导致的手腕捏起缺陷。

### 适用边界

- **适用**：带标准人形映射的模型实例（内置男/女素体、VRM/Mixamo/手动映射的导入人形角色）经 `pose_character@1` 求解姿态。
- **不适用**：非人形骨架（`rig_kind = "skeleton"`）；此类骨架维持 `edit_scene` 底层 `node:<节点下标>` 写法。
- **实现与测试**：语义角/手势到 `q_b` 的纯函数映射与四阶段流水线在前端 TS 单一实现（复用 `rig/retarget.ts` 与 `pose/ik.ts`），配固定 JSON 测试向量验证左右对称、垂臂/T 姿势恒等、ROM 钳位、手腕滚转上限与 6 种手势展开；服务端 Go 仅做入参外形与回传 `posePatch` 合法性校验。

## 图像编辑器分块着色

2D 光栅内核采用原生 WebGPU WGSL Compute，按清单加载可见 mip 与相邻采样区，使用文档绝对像素中心计算变换、羽化、溶解与调整。像素与蒙版按批乒乓合成，在默认基线下每个 shader stage 采样纹理数不超过 16、纹理边长不超过 8192、单缓冲不超过 256 MiB；适配器支持更高能力时可按 `requiredLimits` 自适应申请（如 16384 边长 / 44–48 采样纹理）以降低合批与分条开销，同时保持默认基线完全可运行。

视口交互严禁每帧 `onSubmittedWorkDone` 同步等待与同步 `await fetch` 阻塞换砖：平移与缩放以常驻视口合成金字塔和粗级 mip 零阻塞先行渲染，高清砖由多 Worker 池后台异步解码贴换；单层编辑使用下方静态层缓存（`belowCache`），缓存键覆盖底层图像修订、上方组和剪贴依赖，下层脏区按相同降采样与滤波邻域规则向上游相交 mip 与混合/调整效果精准失效。`I3` 画笔、橡皮擦与加深/减淡须由 GPU Compute 笔触盖章执行，禁止主线程 JS 逐像素涂抹循环。

引擎启动时探测 `adapter.limits`、`adapter.info`、`navigator.hardwareConcurrency`（及可用时的 `deviceMemory`）自动映射三档显存与 Worker 池预算（`Low: 192 MiB / 1–2 Workers`、`Standard: 256–384 MiB / 2–4 Workers`、`High: 768 MiB–1.5 GiB / 4–8 Workers` + 宽预取环），并允许用户通过本地设置手动切换「自动 / 省内存 / 高性能」档位；连续掉帧或发生 `device.lost` 时自动安全降档，保留内存/OPFS 脏块并从清单根重建 GPU 资源。

导出读回按最大 4096×64 条带、行对齐 256 B 执行，严禁申请整图宽 GPU 纹理。原生 WGSL 只允许出现在新的 `frontend/src/creative-image/` 2D 图像内核挂载点，`I1` 增加该路径专属静态检查，现有 `frontend/scripts/creative-scene-shading.test.ts` 场景守卫与例外均继续适用。

### 连续笔触

高频实际采样按顺序送入 GPU，按文档像素距离插值、盖章。帧边界、分块边界和缩放级别不得重置间距或重复施加不透明度。预测样本只用于临时显示，下一批真实点到达时替换，永不写入像素、撤销、草稿或导出。笔迹覆盖限制在对应图像面或蒙版面、画布和选区内。合成结果及其缓存不能写回原始图层。

连续笔触可立即读取前一笔的本地结果。各笔按抬笔顺序形成可单独撤销的历史步骤，后台编码、上传和网络回执均不阻塞输入。临时纹理、异步读回和待提交结果计入预算。取消时丢弃当前临时笔迹，保留已完成各笔。设备恢复与并发冲突分别遵守图像文档的草稿和版本规则。

## 连续笔触的求值

### 几何和覆盖

坐标原点在画幅左上，向右、向下为正。先按声明的画幅或参考矩形换算成浮点文档像素，再进行距离、方向和笔径计算。笔径为全宽。坐标转换只做一次，图层偏移、工作块与显示缩放不能改变弧长。插值和笔印相位沿整条路径连续。连续重复点不加印，零长度路径按点按处理。急弯和折返不允许凭空补出尖刺。

设备抬笔与程序压力分开处理。设备沿用「连续笔触」，程序压力缺省为 1，显式 0 生效。程序显式宽度或浓淡轨迹优先于该通道的压感。其余通道只在启用时乘压力，未开启时取本笔设定值。对直径 D、最小笔径 m 和压力 p，线性压力控宽求 `m + (D − m) × p`。未绑定压力时为 D。显式宽度直接取轨迹值，不被最小笔径反向放大。

可选起收长度 a、b 以弧长计，合计超过全长 L 时同比缩至 L。非零长度路径上，距起点 s 处的包络系数取 1、s/a、(L−s)/b 三者最小值，零分母项忽略。将当处宽度 w 从 `min(m,w)` 按此系数插值至 w。点按跳过包络。显式零宽不转成最小圆印。包络只作用一次，不修改透明度。旧版冻结路径不经过这一规则。

普通笔中流量控制同一笔的积累，不透明度约束该笔贡献。淡出的后半段不能擦除已经画出的前半段。分段、重放和跨块不重置覆盖。有效落笔证据包括实际作用的同色重描，不能仅凭最终颜色差或矩形推断覆盖。预测样本只能进入临时画面。

### 同面多笔和限改

同批连续、同层面、相同生效范围且没有中间读依赖的画擦可编成一个结果项，保存原输入顺序与序号。每个目标面至多一份最终像素命令。改变结构、读取结果、切换范围时保留原有顺序，不可安全表示就整批拒绝并指明拆分点。严格限改按冻结基底与整组结果之间的覆盖上限校验。沿用 I5 预乘色与透明度规则、灰度蒙版、透明锁、裁外保护和零覆盖原字节。相同限改不叠加。参考选区不成为限改。

### 版本与预算

旧几何和 `paint` v1 信封与校验原样保留。新增 `kind="paint", version=2` 信封，沿用原实例、请求、一次性通道、超时、成功或受限错误分支。只在请求与回包同版时接受。Worker、桥、宿主各自核验类型、有效值和可见规模，宿主独立核算实际展开工作量。保持 64 KiB 源码、5 秒隔离执行、1 MiB 指令、4,096 条、65,536 点、8 次填充或渐变、16 层及 16 倍画幅覆盖上限。隔离执行时限不等于整项绘制时限。

旧版 131,072 枚笔印上限不变。新版对连续线按实际展开的线段或笔印、覆盖块和峰值临时内存核算，跨段、跨层共用上限。发布前用 292 根长 448 px、宽 1 px 的细线和最坏输入固定新上限，写入该执行版本的验证器和工具说明。未定上限前仅可做有界试验。超限须报出哪一项和可行拆分位置，不能靠内部拆批绕过或静默减笔。
