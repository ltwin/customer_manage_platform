# 第一批验证复跑

对应[报告和限制](../../../verification/m0-0-batch1.md)。固定主线 `c13859b0`。脚本只在测试时挂载独立 Go 测试包，使用临时 PostgreSQL、短期本地对象库和 Chromium，未修改产品服务。不要在此目录放真实素材、模型凭据或带签名的取件地址。

## 在工作树根目录运行

需要项目对应 Go、Docker、Node、Python 3（NumPy、Pillow）和 Chromium。浏览器使用本工作树或主检出中与锁文件版本一致的前端依赖。实测 Go 1.25.5、Node 24.12.0、Python 3.14.2、macOS 27.2.1 / arm64。系统已安装测试镜像与依赖时无需下载。处理 8K 的是容量试验，图像对拍为 1024 × 1024。

```sh
p=.lti/features/2026-11-01-cg-composite/discovery/research/m0-0-batch1
python3 "$p/replay.py"
```

默认重建构造样例，在不同进程演练旧稿、复制、显隐、手修、按目标换源、局部撤回、错误输入、整版恢复和容量边界。用主线 Worker、WebGPU、PNG 导出复核 11 帧。每次在 `var/m00/replay-*` 新建独立结果目录。测试退出后临时库和对象目录由测试设施释放，保留去掉访问凭据的图层、清单、回读瓦片和画面，不能当作可登录的正式工程。

```sh
# 同机复验已取回的两张模型原图，额外覆盖四帧。无需模型账号。
python3 "$p/replay.py" --originals var/m00/p1

# 只重新核对已经导出的原始一轮 15 帧，无需启动容器或浏览器。
python3 "$p/replay.py" --verify var/m00
```

`--originals` 只读取 `a-original.png`、`b-original.png`。先校验本批固定输入和原始输出的 SHA-256，再对照 [P1 预设判据](p1-plan.md)、[请求摘要](p1-requests.json)和[差分数据](p1-metrics.json)。没有原始文件时只跑默认命令。复验脚本没有生图、上传到模型或按需补图的功能。不得把 11 帧复验记作渠道实调。已授权两次用量已用完。

## 本机记录

- `var/m00/review.html` 是可独立打开的 8 组对照，嵌入构造图、模型原图或对应导出。差分组为分通道绝对差放大 12 倍。画面比较以原始像素校验为准。
- `var/m00/replay-96w4ff2v/` 是[归档数值](native-results.json)对应的 15 帧复验。`native.log` 记录阶段、冷读、容量和进程，`native/` 按阶段保留快照和瓦片，`webgpu/` 是逐帧导出，`verified.json` 是独立校验结果。`var/m00/replay-lcn4fbhh/` 是无模型输出的 11 帧对照。绝对耗时与内存按运行分开记录，不要求不同运行一致。
- `var/m00/private/` 仅供本机复核原始提交和查询回执，包含临时地址，禁止提交或公开分享。`var/m00/` 由 Git 忽略，换机时仅需两张无凭据的原始 PNG 即可跑完整离线对照。
- `plate.go` 生成同源底图、灯位通道、手修和蒙版。`backendprobe/` 通过 `go test -overlay` 创建独立测试包，按主线 `storetest.Main` 运行，读回阶段无构造输入路径。`export.mjs` 按帧新开浏览器上下文，拦截请求并仅回放本地清单所需的瓦片。`measure/main.go` 与 `replay.py` 分别核对模型原图、二值回贴、改稿五档和浏览器逐帧 RGBA。

## 复验异常记录

首次定向运行在 PostgreSQL 已就绪后因 Docker 未发布端口而超时，未进入断言。相同六个用例单包串行的第 2、3 次均通过，包含 `TestDenseRestoreAndSharedPurge`、`TestLayerOperationsAndRetainedCrop`、`TestSelectionRestoreMaskMembership`、`TestTransformSourceIsPartOfPixelUnit`、`TestTileLeaseLookupAndReadPin`、`TestAdjustmentSnapshotLimit`。保留 `var/m00/native-regression{,2,3}.log`。另一次追加检查时 Docker Desktop 日志记录磁盘写满，停止了未进入用例的进程。恢复 Docker 后完整重跑并复验。环境中断没有产生额外生图任务，不计为通过。
