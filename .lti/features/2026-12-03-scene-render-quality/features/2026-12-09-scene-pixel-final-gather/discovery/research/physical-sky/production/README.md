# Q5 分支验收记录

2026-12-14 · Apple M4 Pro · Chromium 145.0.7632.6 · Metal WebGPU

## 审阅范围与结论

Samson 接受四组原图和已展示的重绘，确认镜面组采用旧重绘的限制，不追加付费调用。保留实时预览近缝保护。仅在 Q5 工作树验收，合回 develop 时仍需主检出合并门禁和集成记录。Q6 暂停。

下表将工程观察与 owner 判断分开。原图及差分来自默认配置，无额外启用参数。[复拍记录](q5-pairs.json)与[逐组审阅记录](owner-review.json)保留机位、采样、区域、输入输出摘要和版本。复拍记录中的 pending-owner 是采集时初始状态，由独立审阅记录给出后续结论。四组当前原图均与评审包 Q5-1b3d3039bfbd 的对应成片逐字节一致。

| 场景 | 工程观察及依据 | 原图意见 | 重绘意见 |
|---|---|---|---|
| [薄墙 Q4](../../exports/thin-wall-q4.png) · [Q5](thin-wall-q5.png) | [顶缝](thin-wall-top.png)与[竖缝](thin-wall-seam.png)亮边减弱，[墙脚](thin-wall-foot.png)变暗。平墙仍有细颗粒，重绘窗框厚度有变化。 | 可接受 | 可接受 |
| [接地 Q4](../../exports/grounded-objects-q4.png) · [Q5](grounded-objects-q5.png) | [桌下](grounded-objects-under_table.png)、[球底](grounded-objects-sphere_contact.png)接触阴影更集中。重绘色温及地板反射有差别。 | 可接受 | 可接受 |
| [渗色 Q4](../../exports/color-bleed-detail-q4.png) · [Q5](color-bleed-detail-q5.png) | [棋盘](color-bleed-detail-checkerboard_edges.png)高频锐度 38.85 → 38.89，红墙旁地面偏差 −1.80%。重绘的反弹色与金属光泽有变化。 | 可接受 | 可接受 |
| [镜面 Q4](../../exports/mirror-board-q4.png) · [Q5](mirror-board-q5.png) | [镜内](mirror-board-mirror.png)与[镜边](mirror-board-mirror_edges.png)位置一致。旧 Q5 重绘的镜中色块与远景稍虚。 | 可接受 | 接受已展示旧样及版本局限 |

20 张局部图依次展示 Q4、Q5、绝对 RGB 差乘 4。差分无明暗符号，需结合原图判断。[重绘清单](../reproducibility/redraw-manifest.json)对应 8 张标准图的 GPT Image 2.5 Sunburst 同条件单次重绘，2K、3∶2、medium、opaque，未锁定种子。[输入核对](../near-surfaces/pair-hashes.json)显示 7 张一致。镜面 Q5 球下方地面 783 / 2,795,520 像素有差异，最大单通道差 5 级，未进入四个指定测区。当前镜面图没有精确匹配的重绘，按本次 owner 明示意见接受旧样。不能推断重绘稳定改善。未提交私有教室图或外部服务返回的重绘二进制文件。

## 规格与设计核对

| 范围 | 实现、检查和结论 |
|---|---|
| AC-Q5-1 | 通过。traced/sampling、FinalGatherNode、FinalGatherFilterNode、trace/hit 和 realtimeGI 逐帧产生引导滤波后的间接漫反射，镜内可见画面与最终合成共用。有效表面每帧一条采集射线。engines 的预算与冻结策略、采样槽位、法线和深度边界由 final-gather、trace、gi、builds 与 traced-shadows 单测覆盖。 |
| AC-Q5-2 | 通过。[Q5 绘制记录](q5-order-budget.json)中三轮共 432 个事件，采集 11 张纹理和 6 个存储缓冲，滤波 3 张纹理，片段阶段最多 16 张。旧试验的 Q4 顺序检查仍加载采集模块，本次[显式关闭两路采集并恢复旧探针更新](q4-order-budget.json)，在各灯数下断言 Q5 模块为零。[资源检查](q5-lifetime.json)与[管线复用](q5-cache.json)单列。 |
| AC-Q5-3 | 通过。[九场景复测](q5-quality.json)对照同射线、曝光和抖动下两种滤波顺序，保留 16/64 帧、16 跳固定参考和关闭采集负控。接地全图误差 7.50%，四区最大 3.59%。渗色 7.34%，康奈尔盒 8.00%，逆光最大局部偏差 3.59%，镜面板镜内 +0.19%。[几何边界](../near-surfaces/hits-q5-hits.json)、[近缝](q5-gap.json)、[强法线、镜面六个离散机位和环境切换](../near-surfaces/surfaces-q5-surfaces.json)通过。环境在渲染器边界注入，未覆盖外部 HDRI 文件导入。离散机位不证明连续运动全程无闪烁。 |
| AC-Q5-4 | 通过。[兼容与隔离](q5-compat.json)覆盖隐藏页重复出图、透明黑白底、兼容模式、采集与滤波各自失败、阴影组合与共享资源故障。带数字后缀的管线报错统一归类，损坏的共享缓冲仍优先处理。仅统计成功的材质光照图，批次内共享故障提示优先。[历史 1 级偏差](../reproducibility/README.md)保留，[后续五轮成片](../near-surfaces/stages-result.json)一致，中间缓冲仍有微差。 |
| AC-Q5-5 | 分支范围通过，计时与重绘见上下两节。make check-frontend 构建通过，1,656 项测试无失败，静态检查保留 26 条已有警告。合回前在主检出执行 make check-merge。未在本分支执行合并操作或把合并门禁记作已通过。 |
| AC-Q5-6 | 通过。仅物理天空采用受保护的探针估计，普通光照保留原路径。M1 暗室 16/64 帧峰值 0.063883 / 0.016834，低于 Q2 的 0.223996，64 帧均值 0.000175。带窗墙对 2,048 路径参考误差 6.31%，原 256 路径参考 11.12% 并列报告，四区最大 6.83%。M2 顶缝和墙脚相对邻墙分别 −1.49、−12.16 级，M3 竖缝 46 段中最大差 −0.75 级，Q4 为 +0.43。仅比较各自正差，另有逐组目视。 |

## 性能与局限

- [两轮基准及原始数据](../near-surfaces/README.md)记录 12 对导出完全一致。2K 64 帧最慢 9.725 秒，1K 16 帧最慢 1.350 秒。2,000 实例、20,115,680 面场景两轮 Q5 出图分别 25.337、25.083 秒，相对 Q4 多 30.8% 和 29.0%。绘制循环均摊每帧 375.2、371.7 ms，Q4 为 285.3、286.6 ms，差额包含管线变化。追踪准备 10.762、10.253 秒，含准备首图 38.493、37.655 秒。35 秒限制应用于出图阶段。保留[先前超时](../reproducibility/stress1.json)。
- [视口复验](../viewport-gap/README.md)的标准尺寸暖 p50 为 16.7、16.7、8.4 ms。扩展尺寸按各场景限值另验。教室全景移动 p50 增加 1.75 ms，近景减少 0.10 ms。视口只检查屏内可见缝隙，无法保证所有机位无漏光，既有长帧仍在。留出走廊顶缝 +9.33%，接近 10% 上限，全图误差 14.39% 单列。
- 复现沿用[实机命令](../verification.md#复现)。正式复测使用独立启动的 Vite 或已移除注入的 5174，省略 SCENE_E2E_Q5_PROBES。九场景还需在 SCENE_E2E_Q5_SCENES 中包含 heldout-corridor 与 physical-noon。历史对照可显式设 baseline。热更新后的 5174 首次运行 Q4 顺序检查时取不到离屏资源统计，独立冷启 5187 后分别运行 Q4 和 Q5 均通过。未将取不到统计的一轮当作有效数据。

## 影响范围、契约与集成

- 从 frontend/src 搜索 new SceneRenderer、openShooter、probeLightFragment、tracedShadowContext 与 tracedFallbackNotice 的调用。Viewport → SceneRenderer 使用视口轻量保护。SceneEditor 手动导出、host/pageExecutor 的 renderShots、host/render 的回看通过 openShooter 进入离屏路径，只有就绪的实时 GI 材质光照图启用逐像素采集。直接与间接光、玻璃、兼容模式和独立故障回退分别由画质、顺序与兼容套件覆盖。编辑器提示只影响本地导出状态。
- 以分支实施基点 0257f9d5 对比本次源文件，排除原规划基点至 rebase 带入的其他功能。额外文件 giSplit.ts 和 creative-scene-traced-shadows.test.ts 对每光源可见性位做解码并验证在体积透射之前执行。creative-scene-gather-metrics.mjs 统一生产夹具、哈希、读数与失败门槛，供单测和实机套件复用。设计计划的文件均已覆盖。
- 继承画质 Epic 第 4 版。无 API、数据格式、后端、迁移或持久化变更，Living Spec 在 creative/scene 追加一条要求和七个场景。共享契约和指纹仍按 Epic 归属处理。没有启动 Q6，也不代表 CG-01 或所属版本通过验收。
