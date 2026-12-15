# L1 HDRI 环境与工业硬表面材质详细设计

## 继承的设计

- **Epic 基线**：`scene-material-lookdev` 批准版本 v1（2026-12-15）。适用条目：
  - 设计各节；
  - `glossary: HDRI 环境贴图`、`data: HDRI 环境配置与内置库`、`data: 工业硬表面内置材质扩展`、`api: 读取内置 HDRI 与环境上传`。这四条由本项完整交付。
- **已在上层定好、本项只引用的内容**：
  - HDRI 字段表、默认值省略规则、四张表的 CHECK 扩展、错误码、上线顺序；
  - 背景直采原图与 IBL 用 PMREM 分离（Epic 技术选型「HDRI 背景与反射分离」）；
  - 60000 线性钳制，色彩解释规则，检查灯光不写场景；
  - EXR 压缩子集与 64 MiB / 8192×4096 上限（Epic U6 初值）。
- **项目约定**：
  - 内置贴图库：`docs/dev/scene-texture-library.md`。内置 HDRI 的目录、导入、HTTP 路由与部署照搬这套模式。
  - 上传流水线：`creativemedia/worker.go`。
  - ADR-001 账号隔离，ADR-003 Handler 薄层。
- **本项承接**：Epic AC-1，样片 01、02、06（不含人片遮挡）。
- **本项不做**：
  - L0a/L0b 的预算实测；
  - `scene-render-quality` 持有的场景文档 `MODIFY` 条目，本项只写 Epic 定义的 `ADD` 增量；
  - `tone_mapping_look`、`local_exposure`。它们属于 `scene-exposure-dynamic-range`，代码里还不存在；HDRI 只需沿用现有 AgX 输出和曝光，不依赖它们。

## 领域模型与业务规则

### HDRI 天空

`Sky`（`backend/internal/creativescene/model.go:Sky`）已有 `HDRI *string`。本项新增 6 个 omitempty 指针字段：`ContentRevisionID`、`RotationDeg`、`Intensity`、`BackgroundVisible`、`BackgroundBlur`、`BackgroundColor`。

**规范化**（`normalizeHDRISky`）在下面三个时机执行，三处都对快照前的值生效：
- 校验通过后；
- 命令应用时；
- 历史恢复时。

规范化规则：

| 字段 | 规范化为 nil 的条件 | 其他规则 |
|---|---|---|
| `rotation_deg` | 值为 `0` 或 `360` | 先对 360 取模 |
| `intensity` | 值为 `1` | |
| `background_visible` | 值为 `true` | |
| `background_blur` | 值为 `0` | |
| `background_color` | 值为 `#1a1a1a` | 先转为小写 |

**不变量**：
1. `hdri` 与 `content_revision_id` 恰好一个非空。
2. 这 6 个字段只在 `kind = "hdri"` 时允许出现。procedural、physical、color 的专属字段也不得混写进来。
3. 范围：旋转 `0…360`，强度 `0…20`，模糊 `0…1`，颜色 `#rrggbb`。
4. 越界返回 400 `validation_failed`，`details.field` 指向具体字段。

**校验分层**：
- `model.go:validateEnvironment` 只做结构校验，格式与 Epic 契约一致，这样 `fingerprint_internal_test.go` 的 `studio@1` 夹具可以继续用。
- 内置 ID 是否存在于 `hdris.json`，由 `set_environment` 命令和助手层检查。
- 账号修订是否可用，在命令事务内检查，条件是：本账号、`kind = 'hdri'`、`ready`、可展示。不满足时返回 400 `creative_hdri_unavailable`。

**引用**：
- 新增 `hdriRefs(env)`，并入 `model.go` 第 551 行的快照引用集合，由既有事务写入 `creative_document_content_refs`。
- 历史恢复复用同一收集路径。恢复到一个引用了已不可用修订的版本时，同样返回 `creative_hdri_unavailable`。

**指纹**：`fingerprint.go` 已对整个 `Environment` 做哈希，字段都是 omitempty 指针。所以规范化之后：
- 默认值不进入哈希，存量场景和锚定测试零漂移；
- 内置 ID 带版本号，账号修订不可变，指纹无需额外纳入文件哈希；
- `lightsDrawn` 在 hdri 下保持现状，即天空不画太阳。

**读取层**：
- `view.go:completedScene` 增加 hdri 分支，为省略的字段补默认值。
- `referencedView` 并行读出 `hdris` 摘要。快照没有引用账号 HDRI 时为 `{}`。

### 账号 HDRI 内容修订

- 修订载荷为 `payload.hdri`，字段按 Epic 契约，`schema_version = 1`。
- 对象：
  - 原件：`role = 'original'`；
  - 预览：`role = 'display'`，512×256 PNG。
- **色彩解释**在 worker 定稿，写入修订后不可改；要换解释必须重新上传。v1 只支持 `linear_srgb`，按下面的顺序决定：
  1. 摄影师声明的 `input_space`。只接受 `linear_srgb`，与文件标记冲突时记录声明并提示。
  2. 文件标记：
     - EXR 的 `chromaticities` 与 Rec.709/sRGB 原色一致（每个坐标容差 0.001），视为 `metadata`；
     - Radiance 的 `PRIMARIES=` 同理；
     - 原色不一致时拒绝，提示转换后重新上传；
     - Radiance 的 `FORMAT=32-bit_rle_xyze` 也拒绝。
  3. 无标记时按 `assumed` 处理，取 `linear_srgb`。

### 内置 HDRI 目录

- `hdris.json` 是权威主数据。结构为 `{hdris[], categories[]}`，条目字段按 Epic 契约。
- `builtin_id` 与 materials、models、poses 共用全局唯一校验（`builtins.go`）。
- 文件存放在对象存储前缀 `scene-hdris/<sha256>.hdr|exr`。
- 缩略图提交在 `builtin_hdri_thumbnails/<id 中 @ 换成 _>.webp`，512×256。
- 内置 HDRI 不进账号表、不计配额、不计入单场景 64 张图片上限。

### 工业硬表面材质

- 只追加数据：
  - `materials.json` 的 `categories` 追加 `paint`、`plastic`、`rubber`、`composite`；
  - `materialSpec` 增加可选 `Tags []string`，不超过 12 项，每项不超过 24 字符。
- 品类校验本来就是数据驱动（`builtin_textures.go:completeTextured`），所以不需要改代码分支。
- 既有 44 个条目的 ID、贴图与默认值不变，`materials_internal_test.go:TestMaterialCatalog` 锁定这一点。
- 每套新材质写 `size_m` 和映射旋转默认值，并在 `label` 或 `tags` 里注明加工方向。拉丝方向沿贴图 U 方向。

## 模块职责与协作

**后端**

| 模块 | 本次职责 | 不做 |
|---|---|---|
| `creativescene` | 天空校验、规范化、引用、读取补齐，内置 HDRI 目录与对象存储，`set_environment` 可用性检查，助手视图 | 不解码 HDR 像素 |
| `creativemedia` + `creativemedia/hdr`（新包） | 魔数嗅探、头部预检、纯 Go 解码、有限值检查与统计、色彩解释、色调映射预览 | 不做 PMREM，不改像素后存储；原件原样保存 |
| `creativelibrary` | `assetKinds` 加 `hdri`，按资产筛选 | |
| `creativecanvas` | 通用放置和填充入口拒绝 `hdri` | |
| `creativeagent` | 解除 hdri 拒绝；`search_assets`、`read_asset` 支持 hdri；工具说明更新 | |
| `httpapi` | `GET`/`HEAD /creative/scene-hdris/:file`；读取响应带 `hdris` | 不承载领域逻辑 |
| `cmd/creativectl` | `hdris import|check` | |

**前端**

| 模块 | 本次职责 | 不做 |
|---|---|---|
| `frontend/src/creative-scene/world/hdri.ts`（新） | 取文件、解码、钳制、降采样，产出原图纹理与 PMREM；求最亮方向；按来源键缓存 | 不依赖 `panels/` |
| `render/sky.ts`、`objects/Lighting.tsx`、`render/sceneRenderer.ts` | hdri 分支：背景直采或 PMREM 模糊、旋转、强度、透明背景 | |
| `render/trace/*` | 追踪层环境采样使用同一张 PMREM，旋转、强度一致 | 不新增绑定 |
| `host/render.ts` | 离屏导出先等 HDRI 就绪；不可用时报错 | |
| `panels/EnvironmentPanel.tsx` + 新增 `panels/HdriFields.tsx` | 选择、参数、输入空间提示、「放置平行光」 | |
| 检查灯光（`state/inspectLighting.ts`，新） | 只存在视图里的覆盖层 | 不写文档 |
| 资产库 | `hdri` 筛选、上传接受 `.hdr`/`.exr`、缩略图 | |

**主流程**（上传 → 使用）：
1. 前端 `POST uploads`，带 `declared_kind = "hdri"`、`target.kind = "asset"`、`input_space?`。
2. 客户端直传对象存储。
3. worker 执行 `Verify` → `verifyHDRI`，再 `publish`，生成 `hdri` 修订与 display 对象。
4. `bindOrCandidate` → `creativelibrary.CreateFromRevisionInTx` 入资产库。
5. 前端 `set_environment` 写入 `sky.content_revision_id`。
6. 服务端在命令事务里依次做结构校验、可用性检查、规范化、引用收集、写快照。
7. 视口读取 `hdris` 摘要，用媒体票据取原件，交给 `world/hdri.ts`，渲染背景和 IBL。

## 关键机制

### 1. 不可信 HDR/EXR 解码（`creativemedia/hdr`）

为什么自己实现，不引第三方库：
- Go 生态没有维护良好、零 CGO 的 EXR 库；
- 只需支持扫描线、单部件、4 种压缩，代码量可控，也便于对每一步设上限。

**通用前置**：
1. 原件不超过 64 MiB。上传创建时按 `declared_kind` 限额，超出返回 413 `creative_size_limit`。
2. 读头部，判断魔数：`#?RADIANCE`/`#?RGBE` 或 `76 2f 31 01`。
3. 按头部声明核对尺寸：宽不超过 8192，高不超过 4096，宽高比在 1.5 到 2.5 之间。不满足则在解压任何数据之前拒绝。

**Radiance**：
- 只接受 `FORMAT=32-bit_rle_rgbe`，坐标行只接受 `-Y h +X w`。
- 逐行解码新式 RLE，兼容旧式未压缩行。行长与游程越界即拒绝。

**EXR**：
- 拒绝以下情况：tiled、deep、multipart 标志位；`compression` 不在 NONE、RLE、ZIPS、ZIP 之内；通道不含 R、G、B；通道类型不是 HALF 或 FLOAT。
- 校验行偏移表：单调递增，且落在文件内。
- 每块的期望解压长度 = 行数 × 宽 × Σ通道字节，由头部算出。zlib 读取用 `io.LimitReader(期望长度+1)`，长度不符即拒绝。这一步防解压炸弹。
- 解压后依次做 predictor 逆变换和字节交错还原。

**输出**：`Image{W, H, Pix []float32 (RGB)}`。

**统计**：
- 任一分量为 NaN 或 Inf，拒绝；
- 有分量小于 0 或大于 60000，标记 `clamped = true`；
- `max_luminance` 用 Rec.709 系数，取钳制前的最大有限值。

**内存上限**：最大 8192×4096×3×4 B ≈ 403 MB。为了避免 worker 并发时内存叠加，解码过程边解边降采样：
- 先为预览累加 512×256 的盒滤波，再在需要时丢弃原行；
- 统计也逐行完成，不持有整幅 float 图。
- 常驻内存约为一行加 512×256 累加器。

**预览**：
1. 以对数平均亮度定曝光：`key = 0.18 / exp(mean(log(ε+L)))`。
2. 钳制到 60000。
3. 色调映射用 ACES-fitted 近似，再做 sRGB OETF。
4. 编码 512×256 PNG。

这是诊断缩略图，不要求与视口 AgX 完全一致。

**测试**：
- 用小样本覆盖每种压缩与通道组合，与 three `EXRLoader`/`HDRLoader` 解出的参照值逐像素比对，容差为 1 个半精度 ulp。
- `FuzzDecodeEXR`、`FuzzDecodeRGBE` 覆盖畸形头部与截断数据。

### 2. 上传接入（`creativemedia`）

- `verify.go:detectStoredMime`：在 `mimetype.Detect` 之前先做自定义魔数判断，返回 `image/vnd.radiance` 或 `image/x-exr`。
- 新增 `hdriFormats` 表，`Verify` 按 `declared_kind = "hdri"` 分派到 `verifyHDRI`。
- `service.go` 创建上传时：
  - `hdri` 只允许 `target.kind = "asset"`；
  - 前端按扩展名提交 MIME，`.hdr` 对应 `image/vnd.radiance`，`.exr` 对应 `image/x-exr`；
  - `input_space` 只在 `hdri` 时接受，其他种类带它返回 400。
- `Verified` 增加 `HDRI *HDRIFacts`。`worker.go:publish` 把它写入修订载荷，display rendition 的 recipe 为 `hdri-display-v1`。
- `creative_uploads` 新增可空列 `declared_input_space`，CHECK 为 `IN ('linear_srgb')`，承接声明直到 worker 处理。这是内部存储细节，不进入共享契约。
- 迁移 `0091_creative_hdri.up.sql`：
  - 四处 kind CHECK 加 `'hdri'`；
  - 新增 `declared_input_space` 列。
- 对应 down 迁移：存在 `hdri` 行时 `RAISE EXCEPTION`，只能前向修复。
- `gc.go:unheldMediaRevision` 白名单加 `'hdri'`。
- `creativecanvas/graph_commands.go` 第 833 行的拒绝列表加 `hdri`。

### 3. 前端加载与渲染（`world/hdri.ts`）

**流程**：

```
key = builtin:<id> | rev:<ccrv>
load(key, purpose: 'viewport' | 'export'):
  url  = builtin → /api/v1/creative/scene-hdris/<file>
         rev     → 媒体票据(role=original, purpose=display)
  data = format==='exr' ? EXRLoader : HDRLoader   (HalfFloatType)
  clampHalf(data): NaN→0，<0→0，>60000→60000（直接改半精度位）
  if purpose==='viewport' && w>4096: CPU 盒滤波降到 4096×2048
  equirect = DataTexture(EquirectangularReflectionMapping, LinearSRGB)
  pmrem    = PMREMGenerator.fromEquirectangular(equirect)
  brightest = 在 256×128 降采样上取最大亮度方向（世界坐标，未含旋转）
缓存：LRU 2 份；场景切换与卸载时 dispose
```

**渲染规则**：
- **IBL**：
  - `scene.environment = pmrem`；
  - `scene.environmentIntensity = intensity × 2^ev_offset`，账号修订的 `ev_offset` 取 0；
  - `scene.environmentRotation.y = rad(rotation_deg)`。
- **背景**：
  - `background_visible = false`：显示纯色背景。
  - `blur = 0`：天空层上的球面网格直采 `equirect`，同样施加旋转。
  - `blur > 0`：`scene.background = pmrem`，`backgroundBlurriness = blur`，`backgroundRotation` 同步。
- **透明背景**：沿用 `sceneRenderer.ts` 中排除天空层的既有逻辑，IBL 不受影响。
- **追踪层**：`render/trace/tables.ts`、`checks.ts` 读取同一张 PMREM 及旋转、强度。若追踪路径不支持旋转，就在其环境采样方向上乘旋转矩阵（见未决事项 1）。
- **失败**：
  - 视口：中性暗灰占位，状态栏提示。
  - 离屏导出：`host/render.ts` 在不可用时直接报错，不出图。
- **导出**：4K/8K 导出以 `purpose='export'` 加载原分辨率，背景直采原图。

### 4. 检查灯光（`state/inspectLighting.ts`）

- **状态**：`off | on{preset, rotation}`，只存在编辑器视图里，不进命令队列、不进 undo 栈。
- **生效**：开启时视口用覆盖层替换以下几项：
  - 环境：内置 `studio_softbox` HDRI；
  - 场景灯：全部隐藏；
  - 曝光：0 EV；
  - 后处理：辉光、局部曝光、景深关闭。
  
  覆盖层只影响交互视口的渲染输入。
- **还原**：退出、Esc 取消、切换文档、卸载编辑器，都会清空覆盖层。
- **导出**：`host/render.ts` 只读已保存的场景，不读覆盖层。
- **测试**：用渲染指纹和修订号断言不变。

### 5. 按最亮方向放置平行光

1. 取 `world/hdri.ts` 的 `brightest` 方向，乘以当前旋转。
2. 生成一条 `add_objects` 普通平行光，位置为目标点沿该方向 10 m。
3. 强度按最亮区域平均亮度乘 `intensity` 换算，上限为现有平行光强度上限。
4. 投影开启，占常规阴影配额。若配额已满，仍然添加，但不开投影，并提示原因。
5. 这一步走普通命令，可撤销，助手不新增专门工具。

### 6. 内置 HDRI 目录与服务（照搬贴图库）

- `builtin_hdris.go`：
  - `//go:embed hdris.json builtin_hdri_thumbnails`；
  - `loadHDRIs`：`DisallowUnknownFields`，缩略图缺失或多余时 panic；
  - `ComposeBuiltinHDRIs`、`Open`、`Missing`、`Import`；
  - 助手视图 `BuiltinHDRIs(q)`、`BuiltinHDRIByID`；
  - 单文件上限 64 MiB。
- `httpapi/creative_scene_hdris.go`：照搬 `creative_scene_textures.go`。
  - 正则 `^[0-9a-f]{64}\.(hdr|exr)$`；
  - 正确的 `Content-Type`；
  - 304、404；
  - 对象存储缺文件时返回 503 `creative_hdri_unavailable`。
- 部署与 CLI：
  - `creativectl hdris import|check`；
  - 配置项 `SCENE_HDRI_LOCAL_ROOT`；
  - compose 卷 `scene_hdri_data`、Dockerfile 建目录；
  - 生产预检 `check_scene_hdris`；
  - 服务启动后台检查。
- 缩略图由 `frontend/scripts/render-hdri-thumbnails.mjs`（Playwright + three AgX）生成，用法同贴图缩略图脚本。
- `make generate` 把 `hdris.json` 复制为 `hdris.gen.json`，缩略图复制到 `creative-canvas/assets/builtin/hdri/`。`generate-check` 同步。

## 局部设计与偏差

| 决定 | 依据 | 取舍 |
|---|---|---|
| HDR/EXR 用自实现最小解码器，放在新包 `creativemedia/hdr` | Epic U6 要求零 CGO；可逐步设上限 | 自维护约 600 行，用参照比对和 fuzz 兜底 |
| worker 解码时流式降采样，不持有整幅 float 图 | 8K EXR 整幅约 403 MB，并发会放大 | 预览只是诊断缩略图，精度足够 |
| 视口最多 4096×2048，导出加载原图 | 8K 半精度 RGBA 显存约 256 MB，视口不需要 | 交互视口背景在 8K 屏上略软；导出不受影响 |
| v1 只支持 `linear_srgb` | Epic 规定额外空间需先定义并验证 | ACES 等素材需要摄影师先转换；后续增强 |
| 检查灯光只有一个预设 | AC-1 只要求可恢复的标准检查光 | 多预设属后续增强 |
| U4 不调整 64 张上限 | 内置 HDRI 和内置材质都不计入；账号 HDRI 不是图片引用 | L4/L5 前按 L0a 字节预算复核 |
| 首批内置 HDRI 6–8 张 | 五类各至少 1 张，棚拍 2–3 张 | 后续可只追加清单 |
| 账号 HDRI 的 `ev_offset` 取 0 | 账号素材未经平台标定 | 摄影师用 `intensity` 调 |

## 接口与数据契约

- **契约状态**：扩展，向后兼容。内容全部由已绑定的 Epic 四条契约定义，本项通过 `--deliver` 交付，`contracts.md` 不复制正文。
- **OpenAPI 变更**（`api/openapi.yaml`）：
  - `CreativeSceneSky` 加 6 个字段；
  - 新增 `CreativeSceneHDRISummary` 和读取响应的 `hdris`；
  - 新增 `/creative/scene-hdris/{file}`，以及 `CreativeSceneHDRIDetails`；
  - 枚举加 `hdri`：`CreativeUpload.kind`、候选 kind、`CreativeContentRevision.kind`、`CreativeLibraryAsset.kind`、`CreativeAssetFacets.kinds`、`listCreativeAssets.kind`；
  - 上传请求加 `input_space`；
  - 新增错误码 `creative_hdri_unavailable`。
  
  改完执行 `make generate` 并提交 Go、TS 生成物。
- **项目文档**：
  - 新增 `docs/dev/scene-hdri-library.md`；
  - 更新 `docs/dev/scene-texture-library.md` 的品类表；
  - CLAUDE.md 文档索引加一行。

## 挂载点

| 位置 | 动作 | 说明 |
|---|---|---|
| `backend/internal/creativescene/model.go:Sky` | 修改 | 加 6 个字段 |
| `backend/internal/creativescene/model.go:validateEnvironment` | 修改 | hdri 二选一、范围、互斥 |
| `backend/internal/creativescene/model.go` 第 551 行引用集合 | 修改 | 并入 `hdriRefs` |
| `backend/internal/creativescene/sky.go` | 修改 | `normalizeHDRISky`、`hdriRefs`、默认值常量 |
| `backend/internal/creativescene/ops.go` 的 `set_environment` | 修改 | 内置存在性检查、账号修订可用性、规范化 |
| `backend/internal/creativescene/restore.go:restoreUnits` | 修改 | 恢复 environment 时检查 HDRI 可用性 |
| `backend/internal/creativescene/view.go:completedScene`、`view.go:referencedView` | 修改 | 补默认值；`hdris` 摘要 |
| `backend/internal/creativescene/hdris.go`（新） | 新增 | `readHDRIs`、`ErrHDRIUnavailable` |
| `backend/internal/creativescene/builtin_hdris.go`、`hdris.json`、`builtin_hdri_thumbnails/`（新） | 新增 | 内置目录与对象存储 |
| `backend/internal/creativescene/builtins.go` | 修改 | 全局唯一 ID 纳入 HDRI |
| `backend/internal/creativescene/materials.go:materialSpec`、`materials.json`、`builtin_textures.go:BuiltinMaterials` | 修改 | `tags` 字段、新品类与条目、按 tags 检索 |
| `backend/internal/creativescene/agent.go` 第 1220 行 | 修改 | 删除 hdri 拒绝，改为存在性检查 |
| `backend/internal/creativeagent/scene_tools.go`、`library_tools.go:builtinSearch`、`builtin_assets.go:readBuiltinAsset`、`asset_tool_info.go` | 修改 | 支持 hdri |
| `backend/internal/creativemedia/hdr/`（新） | 新增 | `rgbe.go`、`exr.go`、`stats.go`、`preview.go` 及测试 |
| `backend/internal/creativemedia/verify.go`、`service.go`、`worker.go`、`gc.go` | 修改 | 嗅探、分派、限额、`input_space`、载荷、白名单 |
| `backend/internal/creativelibrary/list.go:assetKinds` | 修改 | 加 `hdri` |
| `backend/internal/creativecanvas/graph_commands.go` 第 833 行 | 修改 | 拒绝 `hdri` |
| `backend/internal/platform/store/migrations/0091_creative_hdri.{up,down}.sql` | 新增 | CHECK 与列 |
| `backend/internal/platform/httpapi/creative_scene_hdris.go`（新）、`router.go`、`auth.go`、`creative_canvas.go` | 新增/修改 | 路由与接线 |
| `backend/internal/platform/config/config.go`、`backend/cmd/server/main.go` | 修改 | `SCENE_HDRI_LOCAL_ROOT`、启动检查 |
| `backend/cmd/creativectl/main.go`、`hdris.go`（新） | 新增/修改 | `hdris import|check` |
| `api/openapi.yaml`、`Makefile` 的 `generate`/`generate-check` | 修改 | 见接口一节 |
| `docker-compose.yml`、`Dockerfile`、`scripts/production-preflight.sh` | 修改 | 卷、目录、预检 |
| `frontend/src/creative-scene/world/hdri.ts`（新） | 新增 | 加载、钳制、PMREM、最亮方向 |
| `frontend/src/creative-scene/render/sky.ts:skyEnvironment`、`objects/Lighting.tsx:LitLighting` | 修改 | hdri 分支 |
| `frontend/src/creative-scene/render/sceneRenderer.ts`、`render/trace/tables.ts`、`render/trace/checks.ts` | 修改 | 背景球、旋转与强度一致 |
| `frontend/src/creative-scene/host/render.ts` | 修改 | 导出前等待加载，失败报错 |
| `frontend/src/creative-scene/editing.ts:withSkyKind` | 修改 | 支持 hdri |
| `frontend/src/creative-scene/panels/EnvironmentPanel.tsx`、`panels/HdriFields.tsx`（新） | 修改/新增 | 选择、参数、提示、放置平行光 |
| `frontend/src/creative-scene/state/inspectLighting.ts`（新）、`Viewport.tsx` | 新增/修改 | 检查灯光覆盖层 |
| `frontend/src/creative-canvas/assets/builtin.ts` 及资产库筛选与上传入口 | 修改 | `hdri` 种类与接受扩展名 |
| `frontend/scripts/render-hdri-thumbnails.mjs`（新）、`frontend/scripts/creative-assets-builtin.test.ts` | 新增/修改 | 缩略图；品类清单 |

## 验证与交付

**后端单测**（按包执行 `make check-go PKG=...`）：
- 天空校验与规范化的表驱动测试；
- 存量锚定指纹测试，以及 `studio@1` 夹具；
- 规范化前后指纹相等；
- 引用收集与历史恢复；
- 跨账号、非 hdri 种类、未就绪修订返回 `creative_hdri_unavailable`；
- 解码器的参照比对与 fuzz（每个目标本机跑 60 s）；
- 上传端到端：`declared_kind`、MIME、限额、PIZ 拒绝、NaN 拒绝、宽高比、色彩解释三种来源；
- 迁移 up/down，down 在有 `hdri` 行时拒绝；
- GC 回收无人持有的 `hdri` 修订；
- 内置目录加载与全局唯一；
- `TestMaterialCatalog` 锁定既有条目。

**前端**：
- 单测：`hdri.ts` 的半精度钳制、降采样、最亮方向，以及检查灯光状态机。
- 浏览器 E2E：
  - 内置与上传 HDRI 切换，旋转、强度、背景模糊；
  - 透明导出的 alpha；
  - 8 盏投影灯时阴影配额；
  - 检查灯光后修订号与指纹不变；
  - 放置平行光后撤销。
- 本机 Metal 真机补跑满载场景，WebGL2 对照一组。

**导出质量**：8K 全景、背景模糊为零时，导出 4K 和 8K，与同机位按原图重投影的参照图比较。基线是 SSIM ≥ 0.98；若低于该值，先排查采样与 mip 设置，再交 Owner 看图判定。

**Owner 实机验收**（自动化通过不等于验收通过）：
1. 四套新品基准按样片 01、02 盲评。通过后才扩充到 20 套以上。
2. 样片 06 叠黑、白、灰底和一张外景。

**上线顺序**（Epic 已定）：
1. 迁移 0091；
2. 升级 worker 与 GC；
3. `creativectl hdris import` 与 `creativectl textures import`；
4. 后端；
5. 前端。

**合回门禁**：在主检出 `git merge --no-commit` 后跑 `make check-merge`。

## 未决事项

| 问题 | 影响 | 解决方式 | 最晚时点 |
|---|---|---|---|
| 1. three r186 WebGPU 的 `scene.environmentRotation`、`backgroundRotation` 是否作用于节点材质和 `render/trace` 环境采样 | 机制 3 的旋转实现 | 任务 3.1 先写最小验证；不生效则在环境采样节点上自行乘旋转矩阵 | 任务 3.1 开始时 |
| 2. 首批内置 HDRI 和工业贴图的具体素材（Poly Haven 条目、文件、大小） | 任务 2.4、5.2 的下载 | 列清单交 Owner 确认后再下载 | 任务 2.4 开始前 |
| 3. 8K 背景直采导出的显存峰值，在与 Realtime GI 同开时是否超出本机预算 | 4K/8K 导出验收 | 任务 3.4 实测；超出时导出期间暂停视口渲染，或分块 | 任务 3.4 |
