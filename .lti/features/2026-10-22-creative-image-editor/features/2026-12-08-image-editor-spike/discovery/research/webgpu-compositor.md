# 分块合成与设备恢复

建议 I1 以原生 WGSL 实现独立的 2D 图像内核。两条路线的代表子集均能运行；原生路线在本原型中用一个参数化管线覆盖 27 种混合与 5 种调整，并且可以独立加载。TSL 的组与剪贴语义也通过同图比较。应保留其回归样本，不能据此断言一条路线在所有设备更快。

| 设备 / 浏览器 | 默认边长 / sampled / storage texture / storage buffer 数 | 申请适配器上限后的边长 / sampled |
|---|---|---|
| Mac16,8 M4 Pro，Chrome 158 Metal | 8192 / 16 / 4 / 8 | 16384 / 48 |
| Chrome 158，Google SwiftShader | 8192 / 16 / 4 / 8 | 8192 / 16 |
| M4 Pro，Safari 27.2 | 见 raw/safari.json 的 bench.defaultLimits | 16384 / 44 |

各端完整 limits、实际后端、单缓冲绑定字节上限见 `raw/chrome-metal.json`、`raw/swiftshader.json` 和 `raw/safari.json`。默认 16 绑定档及上限档分别 requestDevice。Owner 接受本机 Safari 27.2 的实测结果用于任务 2.1；Safari 26.x 未实测。

**绑定与驻留。** 20 个 RGBA8 像素面、20 个 R8 蒙版轮流合成，单 pass 读取下层、上层、蒙版和曲线 LUT，共 4 个采样纹理，写一个 storage 纹理，使用一个 16 B uniform。512² 的 20 层工作集显式纹理 28,311,808 B，读回缓冲 1 MiB。真实 Metal 的 validation scope 为空。不同模式逐层交换输出，底层变更后重算相交上层柔光和曲线；恢复底图后输出哈希恢复。全视口另有 256 的 mip 砖缓存，视口外逐出，20 层显式纹理瞬时高水位 163,840,000 B。浏览器无法直接给出驱动所有资源的精确显存，进程 footprint 另见视口原始数据。

**TSL 对照。** 使用仓库固定 three 0.186.1。Normal、坐标 Dissolve、Soft Light、Hue、Luminosity、Curves LUT、穿透组、隔离组叠加剪贴/羽化蒙版，在同设备、8 位输出、相同源图与混合顺序下比较全部像素；Chrome Metal 的八项最大差均为 0。TSL 的颜色通道条件需显式按分量求值。早期 Safari 对照的柔光曾在 (164,67) 蓝通道出现 6 级误差，拆分通道后重测归零。

Chrome Metal 的柔光同口径四块热驻留工作量为 TSL p95 1.60 ms、WGSL 1.70 ms；对同一实拍砖重放 256 块（8192² 等量读回）的合成加读回约 96.4 / 90.7 ms。这里以相同输入控制编译与传输差异，实际 8K 多层平移与完整照片编码另测。WGSL 单管线改盐冷编译 242.1 ms，同代码热建管线 0.5 ms。TSL 各模式的首次 dispatch 含首次编译，后续 11 次单列。原始未压缩模块大小为 three.webgpu 2,284,850 B、three.core 1,458,113 B、three.tsl 36,854 B，WGSL 核心着色文件 3,678 B；缓存命中和生产切包会改变实际网络开销。

**跨块与全量矩阵。** `seam.wgsl` 以同一 1024² 底图、文档绝对像素中心、相同 mip、15° 旋转、1.37× 缩放及 16 px 羽化运行。每个目的块按逆变换求输入矩形和显式插值邻域，输出裁至 997×1003，覆盖右下非整块。两种块边长 256/512 和整图比较最大差均为 0。32 项 native matrix 保存读回哈希，表明每个内核可执行；五项调整为 clean-room 样例，精确 PS 误差另由参考图标定。

**离屏与恢复。** 导出宽 9504 或 10240 的文档拆成最大宽 4096×64 的纹理，256 字节对齐，最大读回缓冲 1 MiB，同一时刻只转移一条。两种 PNG 压缩档均在解码时逐字节对比输入。设备主动销毁后观察到 destroyed，重新申请适配器、管线与纹理，OPFS 中实际改过的砖在恢复前后哈希相等，重建后的 GPU 输出哈希也相等。

**WebGL2 兜底。** 禁用 WebGPUService 并确认 requestAdapter 不可用后，真实 WebGL2 ANGLE/Metal 着色路径在 60MP/10 层与 67MP/20 层分别完成画面刷新、调整及读回。直通 FBO 上七档 alpha 的隐藏 RGB 全部保留。原生 Chrome 的前台→后台→前台测试中，文档确实变为 hidden，3 秒内 rAF 帧计数维持 2；恢复可见后计数继续，像素差为 0。`raw/hidden-webgl2.json` 保留状态与像素。后台导出不能依赖 rAF。首版建议 WebGL2 支持预览，完整写入待其 27+5 与 PS 偏差另行验证。

**静态守卫。** `frontend/scripts/creative-scene-shading.test.ts` 扫描整个 frontend/src；限制 WebGLRenderer、手写 GLSL、wgslFn/wgslTagFn 等标识，单个场景 trace 模块有局部例外。归档穿刺在研究目录。I1 如批准原生路线，只为 2D 内核增加独立规则和边界，保留场景路径既有约束。
