# 内置 HDRI 目录与账号全景

## 文件与导入

`backend/internal/creativescene/hdris.json` 记录 6 张 Poly Haven CC0 全景的来源、字节数、SHA-256 文件名、线性输入空间和曝光偏移。首批均为 4096×2048 RGBE。原件保留在对象存储，前端通过 `make generate` 获得清单及 512×256 WebP 缩略图。

在 backend 目录使用与服务端一致的配置执行下列命令。导入只补缺失文件，写入前核对大小和摘要。使用 `hdris import --dir <目录>` 可以完全离线导入，目录中的原件以清单中的哈希文件名保存。

```sh
go build -o ./var/creativectl ./cmd/creativectl
./var/creativectl hdris import
./var/creativectl hdris check
```

`check` 全部就绪返回 0，缺失返回 3，存储错误返回 1。检查输出复用贴图导入结构，缺失项的 material 为全景 ID。服务启动时额外检查并记录缺失。Compose 部署预检要求就绪。

本地驱动的根目录为 `SCENE_HDRI_LOCAL_ROOT`，默认是 `AVATAR_LOCAL_ROOT` 同级的 `scene-hdris`。Compose 挂载 `scene_hdri_data`。本地和 OSS 均使用对象键 `scene-hdris/<sha256>.<hdr|exr>`。目录文件不占账号配额。认证后的创意空间读取权限适用于 GET 和 HEAD，路径为 `/api/v1/creative/scene-hdris/{file}`。

## 新增条目

1. 确认 CC0 来源、文件大小与使用场景。用新的版本化 ID 追加条目，保留已发布 ID 的原件和曝光。写入作者、标签和明确的输入空间。
2. 在 frontend 运行 `node scripts/render-hdri-thumbnails.mjs --files <原件目录或本地存储根目录> --calibrate --only <新ID>`。工具对线性亮度按纬度立体角积分。均匀采样所有法线的 18% 朗伯灰球，其平均出射亮度为入射全景均值的 0.18 倍。标定取全景亮度均值的负二进制对数作为 EV 偏移，再用 AgX 输出缩略图。已标定条目重做缩略图时省略 --calibrate。
3. 执行 `make generate` 和 `make generate-check`。导入后在 backend 运行 `TEST_SCENE_HDRI_ROOT="$PWD/var/scene-hdris" go test ./internal/platform/httpapi -run TestLocalHDRIRoutes -count=1`，用本机全部文件核对认证路由和 SHA-256。

## 上传与渲染

账号上传只允许 asset 目标，原始文件最多 64 MiB、8192×4096，宽高比 1.5 至 2.5。支持 Radiance RGBE 和单部件递增扫描线 EXR，后者各通道须统一为 HALF 或统一为 FLOAT，压缩为 NONE、RLE、ZIPS 或 ZIP。输入空间由声明、文件原色或缺省值决定。线性 sRGB 之外的原色需要先转换。缩略图走 display 票据，渲染用 original。媒体 worker 不修改原件。

视口超过 4096 像素宽时先降采样。清晰背景按原全景方向取样，模糊背景和反射用 PMREM。离屏 lit 导出在编译前等待原分辨率资源，失败时停止出图。透明输出排除天空层并保留照明。

在 frontend 运行以下脚本检查旋转和导出。第二个脚本要求首批文件已导入默认本地目录，模拟 503 用于验证失败路径。

```sh
node scripts/scene-hdri-rotation.e2e.mjs
node scripts/scene-hdri-export.e2e.mjs
```

## 画质与资源复测

在 frontend 中执行 `node scripts/scene-hdri-quality.e2e.mjs 4096` 和 `node scripts/scene-hdri-quality.e2e.mjs 8192`。增加 `--webgl2` 指定对照后端，增加 `--lights` 使用 8 盏投影灯与金属块检查阴影配额下的透明输出。未加灯时使用 8192×4096 的合成 RGBE 细线图，对照独立的针孔投影、双线性采样及 AgX 输出，以 8×8 窗口计算亮度 SSIM。为避免 Chromium 在大画幅下降低默认帧缓冲尺寸，参照图按 256 行分条计算并校验缓冲宽高。

WebGPU 的 textureMiB 根据设备上创建和释放的纹理、格式、采样数、层数与 mip 层级估算，反映测试过程的纹理分配峰值。驱动额外分配、CPU 解码缓冲、浏览器进程以及独立参照渲染器均不在其中。该数字不能用作系统总显存或所有场景的上限。

### 联验场景

- 在 frontend 目录运行 `node scripts/scene-hdri-quality.e2e.mjs 4096 --lights --multi --gi`，再将 4096 替换为 8192。保留两个已完成实时 GI 渲染的 768×384 独立离屏视图，第三个设备执行实时 GI 导出。要求三者的世界空间追踪均可用。视图常驻与高分辨率导出会叠加占用，内存紧张时先关闭额外视图或改用 4K。此测试不代表同时交互的帧率。
- `node scripts/scene-hdri-export.e2e.mjs --composite` 需要本地导入全景和四套基准。用基础体装配器材箱，拍同机位透明与不透明成片，再去掉器材箱，单独拍摄户外实拍全景底图。输出在 `backend/var/lookdev-review/06/`，检查空天空、实心区域与半透明边缘。没有人片与接触阴影。
- `node scripts/scene-hdri-account.e2e.mjs` 只用于隔离环境。先完成应用与任务队列迁移、启动 worker、导入资源、启动后端。API 监听 `127.0.0.1:18091`，PUBLIC_BASE_URL 设为 `http://127.0.0.1:15179`。提供临时账号的 L1_QA_EMAIL、L1_QA_PASSWORD 和该账号两个新建场景文档的 L1_QA_DOCS（逗号分隔）。脚本会写入第一个场景、归档全景、核验工业贴图，结束后由测试环境统一销毁。设置 L1_QA_EXR 可追加 4096×2048、含线性 sRGB 色度标记的 EXR。可选 L1_QA_FP 指向本地只读校验程序，接受文档 ID，读取当前修订并按 clay、line、lit 顺序计算 `creativescene.Fingerprint`，输出修订号和三个指纹，以空格隔开。
