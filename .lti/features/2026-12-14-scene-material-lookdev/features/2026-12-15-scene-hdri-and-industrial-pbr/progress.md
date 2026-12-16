# L1 开发与验证记录

2026-12-16，工作树 `.worktrees/l1-hdri-industrial-pbr`，基线 `5f3b046b`。工作树内的开发与本机验收记录。Owner 于 12 月 16 日随后授权收尾并合入 develop。提案、设计及其已批准内容保持原样。

## 已验证

- 2.1 的 8 张 OpenEXR 小样本由 OpenEXR 3.5.2 生成，另有 2 张 RGBE。three 0.186.1 的 FloatType 参照值逐像素一致。解码器按扫描行或 ZIP 行块处理，预览按面积累加。两轮 fuzz 各 60 秒，EXR 1,741,677 次，RGBE 2,658,071 次。另测截断、非法压缩、尺寸、原色、非有限分量、偏移和指定长度之外的解压输出。
- 2.2 上传集成覆盖素材入库、三种输入空间来源、两类票据、跨账号拒绝、助手缩略图、资产检索、回收和拒绝时的配额。0091 迁移升级、回滚与已有 HDRI 时拒绝回滚的用例通过。
- 2.3 与 2.4 使用已确认的 6 张 Poly Haven CC0 全景。核对来源大小和 MD5，写入 SHA-256 内容寻址目录。导入前 `hdris check` 退出 3，导入后 6 个成功、0 个缺失。TestLocalHDRIRoutes 通过认证路由逐个核对原件大小和 SHA-256。各条目的标定后灰球平均亮度为 0.179997 至 0.180003。
- 3.1 对应详细设计未决事项 1。WebGPU 与 WebGL2 均实测三维节点材质的环境旋转和背景旋转有效。给渲染目标生成的 PMREM 采样时，材质与背景的 Y 轴翻转顺序不同。视口采用 Z 向上，分别以 X 轴 −90° 和 +90° 做基变换。锐利背景直采全景，故意模糊时才使用 PMREM。
- 3.2 复用现有 SKY_LAYER 排除和追踪表的 environmentLookup。旋转脚本验证了两种后端的金属反射、清晰及模糊背景，并检查五个角度的追踪变换。真实离屏导出模块用本地原件和模拟 503 运行，空天空 alpha 为 0，资源不可用时拒绝出图。
- 3.3 面板浏览器测试使用模拟 HTTP，覆盖选择、上传、切换、色彩声明及按最亮方向放灯。场景会话测试确认补灯可单步撤销，账号全景保留。8 盏投影灯吃满配额后，新增平行光不开投影。上传和授权的实际服务端逻辑另由 Go 集成测试覆盖。
- 3.4 检查光仅替换视口输入，测试覆盖主动退出、Esc、切换文档和原始场景对象保持不变。隔离数据库中的已登录账号通过三种退出方式的修订号、完整场景和三个指纹检查。实时 GI 多视图数据见下表。
- 4.1 工具测试覆盖内置与账号检索、缩略图授权、选用 HDRI、未知 ID 拒绝与可选 ID 提示。MCP OAuth 测试补齐新目录的顺序和 WebP 读取。
- 5.1 既有 44 条材质表保留锁定，新增 4 类、4 套工业基准及 16 套本地合成材质。后端与前端均按中英文 tags 查找。

## 画质与纹理占用

本机 Chromium，使用实际 Workbench 导出模块。输入为 8192×4096 合成 RGBE 细线图，输出为 PNG。参照使用单独的针孔投影着色器，以 256 行为单位渲染。整张 8K 参照在本机被浏览器自动缩到 8145×4072，故整张参照的初次测量作废。表中给出校验过绘制尺寸的结果。

| 后端 | 输出 | 空天空亮度 SSIM | 空天空纹理峰值 | 8 盏投影点光源与 5 个金属块 |
|---|---|---:|---:|---:|
| WebGPU | 4096×2048 | 0.999876 | 1224 MiB | 1608 MiB |
| WebGPU | 8192×4096 | 0.999878 | 2976 MiB | 3360 MiB |
| WebGL2 | 4096×2048 | 0.999876 | 未采集 | 通过，未采集纹理占用 |

另外使用 8K 合成全景、8 盏投影点光源和 5 块金属，同时保留两个独立的 768×384 实时 GI 离屏视图，再在第三个设备导出。三个视图的世界空间追踪均就绪。多视图常驻测试未测同时交互的帧率。

| 实时 GI 输出 | 导出前存量 | 纹理峰值 | 含视图预热耗时 |
|---|---:|---:|---:|
| 4096×2048 | 2952 MiB | 4208 MiB | 10.648 s |
| 8192×4096 | 2952 MiB | 7280 MiB | 11.163 s |

视口将大于 4096 像素宽的全景缩到 4096 宽，导出仍按原图处理。每个设备保留最近两项缓存，仍在使用的纹理保留到释放。初次挂载时全景加载失败也会释放离屏设备。内存紧张可先建议关闭额外视图。降低正式输出分辨率须由创作者明确选择。

峰值按 WebGPU 纹理的格式、尺寸、采样数、层与 mip 层级估算。CPU 缓冲、其他进程和驱动开销不计入。三组带灯导出均实测角落透明、中心金属像素不透明并有反射。复测命令见 [全景开发指南](../../../../../docs/dev/scene-hdri-library.md)。

## 工业材质与盲评

按确认的 ambientCG 4 个压缩包提取 12 张 2K 贴图，校验归档完整性并导入本地对象存储。铝的直纹粗糙度为本地加工，铝、喷涂钢和塑料的物理尺度为试用值。数据来源和重建命令见 [贴图库开发指南](../../../../../docs/dev/scene-texture-library.md)。

本机 `backend/var/lookdev-review/index.html` 包含 6 张 3840×2160 图。使用倒角面板、灰球和镜面球，含白模、三档柔光、侧逆光和厂房环境。2026-12-16 Owner 明确确认标定板盲评通过，同意按 16 套清单本地加工，未新增下载。前三套基准宽度仍为试用值。实测 L0 器材箱的复拍留待该模型就绪。

5.3 生成 16 组独立 2K 底色、OpenGL 法线与粗糙度，共 48 个 PNG，148,460,331 字节。程序从四包原始粗糙度取微纹理，加工金属表面、锌花、花纹钢板、ABS 压纹、橡胶沟槽、碳纤维斜纹和凯夫拉平纹等。每项标明来源和设计尺度。加上首批共 20 套、60 个文件、198,182,210 字节。烤漆、塑料、橡胶分别 3 套，复合材料 2 套，工业金属 9 套。目录现有 64 条，其中 44 套上架材质、5 套素体专用材质和 15 个参数预设。与 5f3b046b 的原有 44 条逐项比对一致。前后端测试覆盖中英混搜和品类筛选，所有材质球均由编辑器重建或保留原缩略图。总览见本机 `backend/var/lookdev-review/materials.jpg`。

## 交付演练与验收范围

- 在独立 PostgreSQL 17 测试库运行应用迁移、`creative-worker -migrate` 与 `-check`，再启动本地 worker。用本地文件执行 `creativectl hdris import --dir` 导入 6 张全景，check 返回 ready。用 `textures import --dir … --only …` 导入 60 张工业贴图，复跑跳过 60 张，失败 0。逐文件比对 SHA-256、字节数，并核验本机 worktree 对象存储。启动后端与 Vite，Playwright 在真实 API 和 worker 上操作 SceneEditor，再通过登录态读取 60 张工业贴图，摘要和长度全部匹配。
- 临时账号实际登录，创建带两块工业材质、三盏投影灯、摄影机和自定义曝光的场景，切换棚拍和室外全景、隐藏背景。4096×2048 RGBE 主动声明线性 sRGB，4096×2048 ZIP HALF EXR 从 chromaticities 读取。单独使用 HDR 的一轮，检查光退出、Esc 和切换文档均保持修订 6，添加平行光并撤销后修订 8。追加 EXR 的一轮为修订 7 和 9。逐次比对场景内容和 clay、line、lit 指纹，检查光没有产生写入，补灯占用普通投影配额，撤销后恢复原指纹。
- 存量场景通过 TestLegacyExportAfterHDRIUpgrade 覆盖存盘、重新解码、首帧求值和三种导出指纹。对照 5f3b046b 已锁定的值逐字节比较。测试比较的是渲染指纹，未要求升级前后的 PNG 文件编码一致。
- 06 用基础体搭建器材箱测试夹具，四套基准材质经实际导出模块拍摄。对 3840×2160 透明 PNG 分别叠黑、白、灰和 Spruit Sunrise 实拍外景。5,926,225 个空天空像素在全部底图上的差异为零，2,363,470 个实心像素与同机位不透明导出 RGB 平均差为零，4,705 个半透明像素的合成误差最大 0.83 个 8 位色阶。目视未见底色边。图在本机 `backend/var/lookdev-review/06/`。未用 L0 实测模型，无人片或接触阴影。
- 隔离库只准备 L1 新增数据。原来的 84 张贴图、2 个内置素体模型未导入，完整素材库预检不能据此认定就绪。未访问生产存储，未做 OSS 与线上发布。原始压缩包、贴图、全景与样片在被忽略的 `backend/var`，正式环境按开发指南重建导入。

## 验证范围

- `make generate-check`、`make check-ops` 通过。前端 TypeScript 构建检查通过，oxlint 返回 0 并报告警告。场景、资产、上传等相关前端测试 974 项通过。
- 定向 `make check-go` 的构建、lint、复杂度及其他所选包通过，HTTP 包最初因旧的 MCP 目录断言失败。更新目录断言、补上 HDRI 的缩略图处理后，单独重跑整个 HTTP 包通过。后续对变化的目录与上传路径再次做定向验证。
- 面板回归覆盖已选修订不在资产首屏时从文档摘要展示输入空间，以及不可用时提示并禁用补灯。导出复测覆盖场景初始加载和切换时的 503、隐藏背景后纯色不随旋转而变、强度调低、透明与模糊组合。扩库后 `make generate-check` 和 `make check-ops` 再次通过，包含 64 个生产预检用例与 148 个运维契约用例。
- 扩库后重跑 creativescene 与 creativectl，构建、lint、复杂度、完整包测试通过。creativeagent 与 httpapi 针对内置资产、HDRI 和 MCP OAuth 的测试通过。
- 6.1 在主检出 `develop` 的 `1ed172ed` 上先后试合入 `99fb46d0` 和 `ed2cc87e`。第一次 `make check-merge` 通过。第二次全量 Go 与前端均已通过，在 test-ops 的 TestAuthLegacyCutoverHarness 启动 PostgreSQL 期间 Docker 查询映射端口超时。保持同一合并树，单独串行重跑该用例三次（-count=1 -parallel=1），第一、三轮通过，第二轮在 reaper 端口 8080 发布时超时。失败均在测试断言前且位置变化。随后在同一代码上再次完整运行 `make check-merge` 通过。以 `ed2cc87e` 为交付代码，包括生成物、全仓构建与 lint、前端 1,800 项、Go 包、64 项生产预检和 148 项运维契约。另在该合并结果串行运行 `scene-hdri-panel.e2e.mjs`、`scene-hdri-export.e2e.mjs` 及 `scene-hdri-quality.e2e.mjs 4096 --lights` 的 Metal 和 WebGL2 两条路径。合并提交前比较所有非 .lti 文件，必须与该次通过门禁的内容相同。

## 逐项验收

| 提案顺序 | 本机证据 |
|---|---|
| 1 | 标定板 01/02 由 Owner 盲评通过。四种样件与三档光照见 progress.md 工业材质与盲评。L0a 的程序件联验只补几何与换光参照。 |
| 2 | TestAccountHDRISky、TestHDRIUpload、TestAssistantHDRI，scene-hdri-rotation、panel、account、export E2E。新增撤销可用性后卸载、恢复时重新取票。素材的 input_space 与 space_source 从修订读取。 |
| 3 | scene-hdri-quality.e2e.mjs 的 8K 细线输入、独立重投影和实际绘制尺寸。4K/8K SSIM 0.999876 / 0.999878，高于 0.98。 |
| 4 | scene-hdri-export.e2e.mjs --composite 用四种底色复核 06。空天空不变，实心平均差 0，边缘最大 0.83 级。 |
| 5 | scene-hdri-quality.e2e.mjs 4096 --lights，WebGPU 和 WebGL2 对照。8 张阴影全部用于人工光，透明天空和金属反射通过。不含既有 17 槽透射组合。 |
| 6 | scene-hdri-account.e2e.mjs 登录态退出、Esc、切换文档，比较场景修订与三个指纹。 |
| 7 | scene-hdri-account.e2e.mjs 放灯和撤销，creative-scene-hdri.test.ts 满配额分支。撤销后恢复出图指纹。 |
| 8 | TestHDRIUploadRefusal、TestReject、TestRejectMixedEXRChannels、TestUnavailableHDRIsAreRefused、TestAgentAccountHDRIScope，含跨账号、撤权、混合精度与配额。 |
| 9 | TestLegacyExportAfterHDRIUpgrade、TestHDRISkyDefaultsKeepAnchoredFingerprints、TestHDRIBackgroundColorCase。未启用新能力保持原三种指纹。 |
| 10 | TestAssistantHDRI、TestAgentHDRISelection、TestAgentAccountHDRIScope、TestIndustrialTags、creative-assets-builtin.test.ts，覆盖内置、账号读取边界和中英混搜。 |
| 11 | 四套通过后扩至 20 套，按 Owner 授权再补两套。旧 44 条逐项相同，22 套工业材质 66 张贴图按 SHA-256 与长度核验。生成物校验通过。 |

## 合入复核

- **变更范围**。基线 `5f3b046b` 到 `ed2cc87e`。运行 `git diff --name-status 5f3b046b ed2cc87e` 查看完整清单。只合并 L1，不包含研究原型、L2 方案和其他专项的未提交文件。主检出与图像编辑器 OpenAPI 的合并冲突限于生成的 Go 文件，从自动合并后的定义重建两端生成物。
- **独立审查与处理**。新引入的账号全景由 `AgentEditInTx → readableImages → requireAgentHDRI` 复核，`scene_tools.go` 直接按本轮 `readableInTx` 检查，未提供授权拒绝新增。已引用全景可调参，场景写入仍查账号与展示权。`read_asset` 返回可写 sky 片段。`SceneEditor → Viewport → Lighting` 收到不可用摘要后卸载旧图与反射，不用缓存跳过再次取票。面板浏览器夹具在同一场景连续撤销和恢复，确认第二次取票。混合 HALF/FLOAT 在浏览器读错颜色，新增测试先复现接受混合通道，改为归档前明确要求统一精度。非默认背景色统一小写。
- **授权与迁移**。`creative_scene_textures.go:GetCreativeSceneHDRI` 复用认证与清单限制。`TestSceneHDRIRead` 与 `TestLocalHDRIRoutes` 核对 HTTP 行为及 6 个本机对象。`verifyHDRI`、`TestHDRIUpload`、`TestHDRIUploadRefusal` 覆盖媒体边界。`TestCreativeHDRIMigration` 验证 0091 升降与新数据阻止回滚。先部署可读取新种类的后端、worker，再开放客户端写入。已有全景记录时不能直接回退到不认识新类型的写端。
- **挂载点偏差**。`builtins.go` 中无须插入目录，独立 `builtin_hdris.go` 持有。`restore.go` 通用恢复逻辑不改，由 `type.go` 的 `RestoreUnits / AfterRestore` 复核。HTTP 复用 `creative_scene_textures.go`，依赖注入和路由在 auth/router/server。`sceneRenderer.ts` 与 `render/trace/{tables,checks}.ts` 沿用天空层和环境矩阵，改动在 `objects/HdriLighting.tsx`、`render/panorama.ts` 和 `host/render.ts`。CLI 用按 ID 导入，脚本负责清单再生、素材处理和浏览器对照。设计中仅列文件名、目录或花括号的项由实际路径和测试覆盖。
- **增量影响面**。可用 `git grep -nE 'BuiltinMaterials[(]|BuiltinHDRIs[(]|AgentEditInTx[(]|verifySceneHDRI[(]|holdPanorama[(]|waitForPanorama[(]' ed2cc87e -- backend frontend` 复核调用。内置目录同时供助手、资产库、缩略图和渲染用。素材信息卡、筛选、上传、预览与 MIME 的调用方联动修改。worker、GC、配额、内容种类、画布拒绝、命令行和所有升级到最新迁移的 store 测试属于同一数据变化。Dockerfile、compose、预检及 fixture 负责部署配置和启动检查。OpenAPI 生成物、两端清单和 WebP 属编译复制物。
- **素材增补**。原先 20 套全部保留。2026-12-16 Owner 同意补齐契约中点名的直纹拉丝不锈钢和黑色阳极氧化铝。复用 Metal050B，在本机生成 6 张 2K PNG，无新增下载。共 22 套 66 张，210,774,980 B。最终目录 66 条，46 套上架展示、5 套素体专用、15 条参数预设。主检出本机对象目录已导入 6 张 HDRI 及 66 张贴图，HDRI 检查就绪，工业贴图重复导入跳过 66，失败 0。首轮真实账号测试覆盖其中 60 张，补充 6 张经原件校验、导入和缩略图渲染验证。
- **边界**。不包含生产环境部署、向外部对象存储上传、历史素材全量就绪承诺或第二台物理设备。L0a 确认现有工作台叠加四图、透射、面光与八阴影时有 17 槽缺件问题，按渲染质量专项 P0 单独处理。L1 不以减少阴影或降质掩盖该问题。
