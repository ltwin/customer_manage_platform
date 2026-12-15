# 目标契约（scene-material-lookdev）

<!-- 本文件定义 Epic `scene-material-lookdev` 全部 20 项独立增量 `ADD` 目标契约（2026-12-15 架构评审修订稿，proposed 状态，不代表项目当前已实现；标注「L0 后回填」的字段为候选值，L0 结论经 Epic 修订后定稿），严格不覆写 `scene-render-quality`、`creative-mcp-server`、`scene-agent-modeling`、`scene-assembly-and-grouping`、`scene-simulation-system` 等活动 Epic 持有的任何 `MODIFY` 条目；各子项按 `roadmap.md` 经 `lti epic bind --deliver` 逐项完整交付。 -->

## glossary: ADD HDRI 环境贴图

- **定义**：用于 3D 场景全景照明与镜面反射的高动态范围等距圆柱环境图（Equirectangular `.hdr` 或 `.exr`），支持平台内置 CC0 精选目录（`hdris.json`）与账号上传归档的不可变内容修订（`creative_contents.kind = 'hdri'`，同时可作为 `creative_assets.kind = 'hdri'` 在个人资产库复用），驱动 `scene.environment.sky.kind = "hdri"`。
- **不是**：不是普通 8-bit SDR 图片（`image`）；不自动生成平行太阳光；不启用物理天空（`physical`）的 EV100 相机测光体系。
- **边界场景**：
  - 像素亮度在卷积 PMREM 与渲染采样前钳制到 `[0, 60000]` 线性安全范围，防止高动态太阳像素导致 FP16 溢出或 NaN；
  - 开启 `transparent_background = true` 时，空天空背景输出精确 `alpha = 0`，但物体仍完整保留来自该 HDRI 的环境光照与镜面反射。
- **拼写**：天空模式 `"hdri"`，内置清单 ID `^[a-z0-9_]+@[1-9][0-9]*$`（如 `studio_softbox@1`），内容/资产种类 `'hdri'`。

## data: ADD HDRI 环境配置与内置库

### 用途与存储角色
- **用途**：完整启用 `data: 场景文档` 中预留的 `scene.environment.sky.kind = "hdri"`，同时定义平台内置 HDRI 目录、对象存储布局及账号自有 HDRI 内容修订与资产结构。
- **存储**：
  - **场景配置**：位于 PostgreSQL `creative_content_revisions.payload`（`kind = 'scene'`）的 `environment` 单元内，不新建场景主表；
  - **平台内置 HDRI**：清单置于 `backend/internal/creativescene/hdris.json`（Go `embed`，`make generate` 同步前端 `hdris.gen.json`）；原件按内容寻址存放在 `immutablefs.ObjectStore` 独立前缀 `scene-hdris/<sha256>.hdr|exr`（驱动开关同 `scene-textures/`，本地目录 `SCENE_HDRI_LOCAL_ROOT`，缺省为 `AVATAR_LOCAL_ROOT` 同级 `scene-hdris`）；色调映射后的 512×256 WebP 缩略图提交于 `backend/internal/creativescene/builtin_hdri_thumbnails/` 并随代码嵌入与打包；
  - **账号自有 HDRI（PostgreSQL 增量迁移）**：同步扩展四处 CHECK 约束新增 `'hdri'`：① `creative_contents.kind`；② `creative_uploads.declared_kind`；③ `creative_upload_candidates.declared_kind`；④ `creative_assets.kind`（同步扩展 `creativelibrary/list.go` 的 `assetKinds`）。原件（`role = 'original'`）与 worker 生成的 512×256 色调映射 PNG/WebP 预览图（复用既有 `worker.go` 管线的 `role = 'display'`）存入对象存储；`creativecanvas/graph_commands.go` 通用画布放置/填充入口明确拒绝 `kind = 'hdri'`。
- **角色**：场景 `sky` 字段、内置清单及账号 `hdri` 修订均为权威主数据；前端 PMREM 立方体贴图为纯 GPU 运行态派生数据。
- **所有权**：场景 `sky` 由 `creativescene` 经 `set_environment` 写入；账号 `hdri` 修订由 `creative-worker` 校验后经 `WriteMediaAndRetain` 写入，入库由 `creativelibrary` 写入；内置清单随代码发布并由 `creativectl hdris import` 导入对象存储。

### 结构与身份
#### 1. `scene.environment.sky`（当 `kind = "hdri"` 时）
以下字段仅在 `kind = "hdri"` 时允许，与 `procedural` / `physical` / `color` 专属字段互斥（混写返回 400 并指出字段）。`hdri` 与 `content_revision_id` **二选一必填**（同时缺省或同时提供返回 400）。除来源字段外，其余可选字段在取默认值时**持久化快照与 `Fingerprint` 阶段一律清零省略**（参照 `fingerprint.go` 对 `Camera` 的做法），仅在 `view.go` 场景读取响应层补齐默认值，确保最小 `{"kind":"hdri","hdri":"studio@1"}` 既有锚定指纹测试字节级兼容。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 约束与业务含义 |
|---|---|---|---|---|
| `sky.kind` | `"hdri"` | 是 | — | HDRI 环境模式 |
| `sky.hdri` | string（`^[a-z0-9_]+@[1-9][0-9]*$`） | 与 `content_revision_id` 二选一 | 省略 | 平台内置 HDRI 条目 ID：`model.go` 结构层校验版本化 ID 格式，`set_environment` 命令与助手层校验存在于 `hdris.json`（保留 `fingerprint_internal_test.go` 夹具零破坏） |
| `sky.content_revision_id` | string（`ccrv_<uuid>`） | 与 `hdri` 二选一 | 省略 | 本账号 `kind = 'hdri'`、`ready` 且可展示的内容修订 ID，自动登记入 `creative_document_content_refs` |
| `sky.rotation_deg` | number | 否 | `0` | 绕文档空间 Y 轴旋转角度（度），`0…360`（360 规范化为 0），同步作用于背景、`scene.environment` 与 `render/trace` |
| `sky.intensity` | number | 否 | `1` | 环境光照与反射强度倍率，`0…20` |
| `sky.background_visible` | boolean | 否 | `true` | 为 `true` 时背景显示 HDRI 全景；为 `false` 时背景显示 `background_color` 且保留完整 IBL 光照反射 |
| `sky.background_blur` | number | 否 | `0` | 背景模糊度，`0…1`；`0` 时 4K/8K 导出直接采样等距圆柱原图，按同机位原图重投影验证无额外模糊，细节受源图与视场角限制，`> 0` 时按模糊度采样 PMREM 对应 mip 级别 |
| `sky.background_color` | string（`#rrggbb`） | 否 | `"#1a1a1a"` | 当 `background_visible = false` 时显示的纯色背景（透明背景导出开启时仍输出 `alpha = 0`） |

#### 2. 内置 HDRI 目录条目（`hdris.json` 中 `hdris[]` 单项）

| 字段 | 类型与表示 | 必须存在 | 约束 |
|---|---|---|---|
| `id` | string | 是 | `^[a-z0-9_]+@[1-9][0-9]*$`，与内置材质/模型/姿态/贴花共享全局唯一 `builtin_id` 命名空间 |
| `label` | string | 是 | 中文名称，≤ 60 字符 |
| `category` | `"studio"` \| `"indoor"` \| `"outdoor"` \| `"night"` \| `"industrial"` | 是 | 面板与助手检索分组 |
| `file` | `{name, url?, bytes, width, height, format}` | 是 | `name` 为 `<sha256>.hdr` 或 `<sha256>.exr`，`bytes ≤ 67108864`（64 MiB，初值见 `design.md` U6），`width ≤ 8192`、`height ≤ 4096`、`format` 为 `"hdr"` 或 `"exr"` |
| `ev_offset` | number | 是 | 平台预标定亮度偏移（档，`-10…10`），确保 `intensity = 1` 且 `exposure_ev = 0` 时 18% 中灰球曝光自然 |
| `input_space` | string | 是 | 入库时明确源色彩空间，首批支持范围按下文 |
| `tags` | `string[]` | 否 | 检索标签（如 `["softbox","hard-surface","metal"]`），≤ 16 项 |
| `source` | `{site, asset, author, license}` | 是 | `license` 固定 `"CC0"`，仅记录致谢 |

#### 3. 账号 `hdri` 内容修订载荷（`creative_content_revisions.payload`，`kind = 'hdri'`，`schema_version = 1`）

| 路径 | 类型与表示 | 必须存在 | 约束与说明 |
|---|---|---|---|
| `hdri.format` | `"hdr"` \| `"exr"` | 是 | `creative-worker` 从文件头实测判定 |
| `hdri.width` / `hdri.height` | integer | 是 | 原图像素尺寸，`width ≤ 8192`、`height ≤ 4096`，宽高比建议 2:1（允许 `1.5…2.5`，超出拒绝） |
| `hdri.byte_size` | integer | 是 | 原始文件字节数，`≤ 67108864`（64 MiB） |
| `hdri.max_luminance` | number | 是 | 钳制前测得最大有限像素亮度（用于诊断提示） |
| `hdri.clamped` | boolean | 是 | 是否含超过 `60000` 或低于零的有限分量，非有限输入拒绝（渲染前将安全钳制至 `[0, 60000]`） |
| `hdri.input_space` | string | 是 | 解析后的源空间。首批至少支持 `linear_srgb`，额外空间需先定义并验证到工作空间的转换 |
| `hdri.space_source` | `"metadata"` \| `"declared"` \| `"assumed"` | 是 | 依次标明采用文件标记、摄影师指定或无标记时采用默认解释 |
| `hdri.sha256` | string（64位小写hex） | 是 | 完整原件 SHA-256 |

### 访问模式与保证
- **保证方区分**：
  - **数据库保证**：四张表的 `'hdri'` CHECK 约束、`account_id` 隔离、`creative_document_content_refs` 引用原子性及资产行主键唯一；
  - **应用与 worker 保证**：`creativemedia/verify.go` 新增 Radiance RGBE（`#?RADIANCE`/`#?RGBE`）与 OpenEXR（`0x762f3101`）自定义魔数嗅探；`creative-worker` 校验压缩子集（U6 锁定）、尺寸/字节上限、非 NaN/Inf 有限性并生成 512×256 色调映射 `role = 'display'` 预览图；`creativescene` 保证 `hdri` 与 `content_revision_id` 互斥、内置 ID 存在且全局唯一、全量引用收集（含 `type.go` 恢复校验与 `agent.go` 助手可读检查）及 `lit` 渲染指纹省略默认值后完整哈希 `environment.sky`。
- **引用与 GC**：账号 `hdri` 修订登记入 `creative_document_content_refs`；`'hdri'` 加入 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单；内置 HDRI 不进账号表、不计账号配额、不占用单场景 64 张图片配额。
- **阴影与曝光语义**：`sky.kind = "hdri"` 不自动创建平行太阳光（8 张阴影贴图全部留给场景灯光）；曝光沿用 `render.exposure_ev` 与 AgX 色彩管理（`tone_mapping_look` / `local_exposure` 照常生效）。
- **色彩解释**。内置清单必须标注，账号上传允许显式声明。未声明时优先读可识别的文件标记，无标记按 `linear_srgb` 并在预览与助手回执提示。显式与标记冲突时提示并记录显式选择。无法支持的标记或声明明确拒绝并提示转换后上传，禁止静默猜测。保留原件，先把颜色转为线性 sRGB 工作空间，再作有限值检查和安全钳制。背景、PMREM、追踪和缩略图使用同一解释，内置 `ev_offset` 用于标定，`sky.intensity` 只调 IBL。色彩解释随内容修订固定，修改解释创建新修订。预览的显示变换不回写照明数据。
- **检查灯光**。临时模式不写 `environment`、`render` 或相机，不改变指纹。支持退出还原，正式导出只读已保存场景。

### 生命周期与演进
- L1 上线顺序：先执行 SQL 迁移 + 升级 `creative-worker` 与 GC 白名单 + 跑 `creativectl hdris import`，再升级后端 API 与前端；已有 `'hdri'` 行时拒绝回滚迁移，前向修复。
- 样例（内置棚拍 HDRI 场景环境片段）：
```json
{
  "sky": {
    "kind": "hdri",
    "hdri": "studio_softbox_3point@1",
    "rotation_deg": 45,
    "intensity": 1.2,
    "background_visible": false,
    "background_blur": 0,
    "background_color": "#181a1f"
  },
  "ambient": {"color": "#ffffff", "intensity": 0},
  "fog": null
}
```

## data: ADD 工业硬表面内置材质扩展

### 用途与存储角色
- **用途**：扩展 `data: 内置贴图库`（`backend/internal/creativescene/materials.json`）的品类枚举与内置工业硬表面 2K CC0 PBR 材质集合，解决金属、烤漆、塑料、橡胶、碳纤维等硬表面素材极度匮乏问题。
- **存储与所有权**：完全沿用 `data: 内置贴图库` 的 `materials.json`（Go `embed` + `make generate` 同步前端）、`scene-textures/<sha256>.jpg|png` 对象存储前缀、`builtin_thumbnails/` 256×256 WebP 缩略图及 `creativectl textures import/check` 流水线，不新增表、不执行数据库迁移。

### 结构与身份
- **新增品类枚举**（在 `materials.json` 既有 11 类基础上追加 4 类）：
  - `"paint"`（汽车烤漆、工业哑光漆、军用涂层、锤纹漆）
  - `"plastic"`（磨砂工程 ABS、尼龙玻纤、高光外壳塑料）
  - `"rubber"`（防滑硫化橡胶、轮胎纹、密封胶条）
  - `"composite"`（斜纹碳纤维、凯夫拉复合材料）
- **首批工业硬表面扩展目录**：总计新增 **≥ 20 套** `kind = "textured"` CC0 2K 材质（涵盖 `metal` 扩充拉丝铝、拉丝不锈钢、阳极氧化黑/银、喷砂枪铁、铸铁、镀锌钢、防滑花纹钢板、铜/黄铜，以及上述 4 个新品类），全部严格遵守 `data: 内置贴图库` 的字段、SHA-256 校验、缩略图提交与全局唯一 `builtin_id` 约束。
- **可选 `tags` 字段**：`materials.json` 的 `textured` 条目新增可选 `tags: string[]`（≤ 12 项，每项 ≤ 24 字符），用于 `search_assets(source="builtin", kind="material")` 精准匹配中英文工业材质关键词（如 `"hard-surface"`, `"brushed"`, `"anodized"`）。
- **新品基准**。首批先验证拉丝铝、喷漆钢、黑色工程塑料和橡胶四套。沿用 `size_m`、映射旋转、清漆和各向异性参数，提供实际尺度、加工方向与适用映射说明。按样片 01、02 验收后再验总数。

### 访问模式与保证
- **保证方区分**：全部由应用层目录启动校验与单元测试保证（新增品类白名单、文件存在性、缩略图齐备、跨目录 `builtin_id` 全局唯一、`make generate-check` 零漂移）；无数据库保证变更。
- **兼容性**：已发布的既有 24 套条目 ID、贴图与默认值严格不变；仅追加新条目与新品类，存量场景指纹零漂移。

### 生命周期与演进
- L1 上线前跑 `creativectl textures import` 导入新增工业贴图至对象存储，并提交全部新增 256×256 缩略图；回滚须连同目录一起回滚，前向修复。
- 样例（新增工业烤漆条目）：
```json
{
  "id": "matte_military_paint@1",
  "kind": "textured",
  "label": "军用哑光喷漆",
  "category": "paint",
  "tags": ["hard-surface", "military", "matte", "olive"],
  "size_m": 0.5,
  "maps": {
    "base_color": {"file": "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90.jpg"},
    "normal": {"file": "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1.png"},
    "roughness": {"file": "c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2.jpg", "channel": "g"},
    "metalness": {"file": "c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2.jpg", "channel": "b"},
    "ao": {"file": "c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2.jpg", "channel": "r"}
  },
  "defaults": {"color": "#ffffff", "roughness": 1, "metalness": 1},
  "files": [
    {"name": "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90.jpg", "url": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/...", "bytes": 2418912}
  ],
  "source": {"site": "polyhaven", "asset": "matte_military_paint", "author": "Poly Haven", "license": "CC0"}
}
```

## api: ADD 读取内置 HDRI 与环境上传

### 用途与调用
- **用途**：① 读取平台内置 HDRI 文件原件供渲染端构建背景与 PMREM；② 扩展 `set_environment`、`GET /api/v1/creative/documents/{id}`、媒体上传（`declared_kind = "hdri"`）及内置/个人资产检索（`search_assets` / `read_asset`）完整支持 HDRI。
- **消费者**：场景编辑器环境面板与 `world/hdri.ts`、资产库页面、离屏渲染与导出器、内置及外部 AI 助手。
- **调用与权限**：
  - `GET /api/v1/creative/scene-hdris/{file}`（同时支持 `HEAD`）：Bearer 认证，账号需具备创意空间读取权限（同 `api: 读取内置贴图`）；内置文件非账号私有数据，不走媒体票据；
  - 账号上传 `.hdr` / `.exr`：复用既有 `creative_uploads` 流程，传 `declared_kind = "hdri"` 且**统一使用 `target.kind = "asset"`** 直接归档为不可变 `hdri` 内容修订并入个人资产库（消除悬空未消费的暂存候选分支），随后在场景中通过 `set_environment` 的 `sky.content_revision_id` 引用；严格执行 ADR-001 账号隔离与存储配额；
  - 场景环境配置：复用 `POST /api/v1/creative/documents/{id}/commands` 的 `set_environment` 操作（涉及单元 `environment`）。
  - `declared_kind = "hdri"` 时可附 `input_space`。预览、资产详情与 `read_asset` 返回 `input_space`、`space_source` 及假设/覆盖提示。其余上传种类不接收该字段。

### 请求与成功响应

#### 1. `GET /api/v1/creative/scene-hdris/{file}`
| 字段 | 位置 | 类型 | 必传 | null / 缺省 | 约束 |
|---|---|---|---|---|---|
| `file` | path | string | 是 | 不可为 null | 须匹配 `^[0-9a-f]{64}\.(hdr\|exr)$` 且存在于 `hdris.json` 清单中 |
| `If-None-Match` | header | string | 否 | 省略 | ETag 条件请求 |

- **200 响应头**：`Content-Type` 为 `image/vnd.radiance`（`.hdr`）或 `image/x-exr`（`.exr`），`Content-Length`，`ETag: "<sha256>"`，`Cache-Control: private, max-age=31536000, immutable`，`X-Content-Type-Options: nosniff`。响应体为原始文件字节。
- **304 响应**：命中 `If-None-Match` 无响应体。

#### 2. `GET /api/v1/creative/documents/{id}` 响应增量
在原有场景读取响应上新增必返字典 `hdris`（当前快照 `sky.content_revision_id` 未引用账号 HDRI 时为 `{}`）：

| 字段 | 类型 | 必返 | 可为 null | 说明 |
|---|---|---|---|---|
| `hdris` | `Record<ContentRevisionID, CreativeSceneHDRISummary>` | 是 | 否 | 仅覆盖当前快照引用的账号 HDRI 修订 |
| `hdris.*.usable` | boolean | 是 | 否 | `false` 时以下数值字段为 `null`，视口占位提示、离屏 `lit` 导出失败 |
| `hdris.*.format` | `"hdr"` \| `"exr"` | 是 | 是 | 原始格式 |
| `hdris.*.width` / `height` | integer | 是 | 是 | 像素宽高 |
| `hdris.*.byte_size` | integer | 是 | 是 | 原始字节数 |
| `hdris.*.clamped` | boolean | 是 | 是 | 是否含需钳制的高亮/异常像素 |
| `hdris.*.input_space` / `hdris.*.space_source` | string | 是 | 是 | 同修订解释，素材不可用时均为 null |

- 账号 HDRI 原件像素按修订调既有 `POST /api/v1/creative/media-access-tickets`（`role = "original"`, `purpose = "display"`）获取。
- **助手与资产库扩展**：`search_assets(source="builtin")` 新增 `kind: "hdri"`（省略 `kind` 时与 `material`/`model`/`pose` 合并返回，列出 `builtin_id`、名称、品类、`tags` 与可直接写入 `set_environment` 的 `sky` 片段）；`read_asset(builtin_id=...)` 返回条目元数据与 512×256 色调映射缩略图附件（不附原始 HDR 字节）；个人资产库筛选与 `search_assets(source="account")` 支持 `kind: "hdri"`。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `sky.kind = "hdri"` 同时缺省或同时传 `hdri` 与 `content_revision_id`；角度/强度/模糊越界；混写其他天空模式字段；未知内置 HDRI ID 或声明了不支持的空间 | 按 `details.field` 修正参数 |
| 400 | `creative_hdri_unavailable` | `sky.content_revision_id` 不存在、跨账号、非 `hdri` 种类或不可展示 | 换选可用 HDRI 或重新上传 |
| 404 | `not_found` | `GET /scene-hdris/{file}` 的 `file` 非法或不在清单中；场景文档不存在或跨账号 | 不重试 / 关闭视图 |
| 409 | `creative_document_conflict` | `set_environment` 时 `expected.environment` 版本冲突 | 重读场景后重试 |
| 413 | `creative_size_limit` | 上传 `.hdr`/`.exr` 超 `64 MiB` 或超账号媒体配额 | 压缩尺寸或清理配额 |
| 503 | `creative_hdri_unavailable` | 内置 HDRI 文件在清单内但对象存储缺失或读取失败 | 视口占位提示，离屏导出报错 |

### 交互规则
- `GET /scene-hdris/{file}` 只读幂等（不适用分页、异步与幂等键）；
- `set_environment` 沿用通用文档命令单事务原子性与 `Idempotency-Key` 幂等，每次写入全量收集 `creative_document_content_refs`（纳入 `sky.content_revision_id`）。

### 调用示例
请求（设置账号上传 HDRI 并隐藏背景只保留金属反射）：
```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 11223344-5566-4777-8888-99aabbccddee
Content-Type: application/json
```
```json
{
  "operation_id": "11223344-5566-4777-8888-99aabbccddee",
  "client_created_at": "2026-12-14T10:00:00Z",
  "payload": {
    "expected": {"environment": "4"},
    "operations": [
      {
        "op": "set_environment",
        "environment": {
          "sky": {
            "kind": "hdri",
            "content_revision_id": "ccrv_4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a",
            "rotation_deg": 120,
            "intensity": 1.35,
            "background_visible": false,
            "background_blur": 0,
            "background_color": "#14161a"
          },
          "ambient": {"color": "#ffffff", "intensity": 0},
          "fog": null
        }
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "revision": "12",
  "changed_units": ["environment"],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```
失败响应（400，混写物理天空字段）：
```json
{
  "error": {
    "code": "validation_failed",
    "message": "HDRI 天空模式不允许携带 sun_elevation_deg 字段",
    "details": {"field": "environment.sky.sun_elevation_deg"}
  }
}
```

### 兼容与变更
- 新增路由 `GET /api/v1/creative/scene-hdris/{file}` 与错误码 `creative_hdri_unavailable`；`GET /documents/{id}` 新增必返 `hdris`（空时 `{}`），`set_environment` 解锁 `sky.kind = "hdri"`（同时解除 `creativeagent` 对 `hdri` 的临时拒绝文案）；OpenAPI 更新后运行 `make generate` 同步类型。

---

## glossary: ADD 网格几何烘焙图

- **定义**：针对 3D 场景中某个几何物件（`primitive` 或 `model_instance`）在浏览器端基于 BVH 预计算出的几何特征遮罩集合，包含凸凹曲率（Curvature）、短程微缝隙（Cavity）、中程局部遮蔽（AO）与局部厚度（Thickness）。物件高度由局部位置实时求值。四项烘焙信号以可扩展二进制容器 `MMAP` v1 归档为不可变内容修订（`creative_contents.kind = 'mesh_map'`），驱动材质分层做旧遮罩。
- **不是**：不是对原始 GLB 模型修订的覆写；不是资产库可单独拖拽放置的素材；不是手工绘制的 2D 纹理图。
- **边界场景**：
  - 同一模型修订的多个实例共享同一套烘焙 UV 布局与几何变体；世界伸缩相同且未开启场景接触遮挡（`include_scene_occluders = false`）时，质量满足的各实例还可绑定同一份烘焙结果；
  - 缩放物件的任一祖先会改变世界伸缩，使绑定变为 `stale`；只平移、旋转物件或祖先不会；
  - 更改灯光、相机、环境或材质槽参数绝不导致网格烘焙图失效（`stale`）。
- **拼写**：内容种类 `mesh_map`，容器格式 `MMAP`，绑定并发单元 `mesh_map:<object_id>`，数据态 `valid` / `stale` / `missing`，烘焙 UV 布局键 `uvl1:<sha256>`，世界伸缩 `S`。

## patterns: ADD 网格几何特征烘焙与复用

- **约定**：
  - **纯浏览器端确定性烘焙，服务端零几何计算**：所有 BVH 光线投射、曲率估计、自动烘焙 UV2 展平与 `MMAP` v1 打包均在浏览器端无 UI 依赖模块 `frontend/src/creative-scene/baking/` 执行，使用固定低差异序列（Halton/Sobol）与确定性种子，确保 WebGPU 加速路径与 WebGL2 CPU Worker 回退路径产出语义一致、可复现的遮罩；服务端严禁解码渲染网格或执行烘焙。
  - **烘焙 UV 布局与物件烘焙图分离，物件数据不进共享几何**：`MMAP` v1 永不改写原始 `model` 内容修订，也不修改 `model.faces` 的三角形序号映射。每块子网格通过 `(mesh_path, primitive_index, topology_fingerprint)` 精确匹配加载后的几何体。模型几何按模型键全局共享、追踪 BVH 按几何键复用，因此只有与物件无关的烘焙 UV 布局（键 `uvl1:<sha256>`，由几何身份、各子网格拓扑指纹、UV 来源与展开算法版本决定）可以进入几何：来源依次为现成不重叠 UV0、`TEXCOORD_1`、`xatlas` 生成的保三角形序 UV2；生成时在 **`applyFaces` 核对原始 `topologyOf` 通过之后、`splitBySlot`（`extract`）执行之前**按原始三角形序 `0..T-1` 注入 `uv2`，得到以 `(模型键, uv_layout_key)` 为键、同布局实例共享的几何变体，既不破坏 `topologyOf` 也不破坏面级材质分配。物件烘焙图只作为纹理层，经每物件参数引用。`render/trace/cache.ts` 的 `EXTRA_WORDS` 在 L2 一次规划（同时预留 L5 的 `TEXCOORD_1`），只递增一次 `BUILDER_VERSION`。
  - **单张图打包与追踪零新增绑定**：下述布局为 L0a U2 对拍候选（L0 后回填），独立信号为验收要求。四项几何信号按线性空间 `[0, 1]` 编码为单一 RGBA 语义向量——`R = Curvature`（`0.5` 平面、`>0.5` 凸棱角、`<0.5` 凹折角）、`G = Cavity`（`0` 深缝、`1` 敞开）、`B = AO`（`0` 遮挡、`1` 敞开）、`A = Thickness`（`0` 极薄、`1` 厚实）。v1 只有 `atlas_2d` 载体：光栅侧按分辨率分桶的共享线性 `Texture2DArray`（单个材质变体只绑一个桶，桶进入材质键），追踪端复用既有 `TraceMaps` `orm` 线性数组实现零新增绑定；向 `evalSurface()` 暴露一致的四个独立烘焙输入以及由局部包围盒计算的 `height`（零高取 0.5）。没有可用 UV 布局时任务失败 `uv_layout_unavailable`，不改用顶点载体。
  - **服务端几何权威指纹与独立并发单元**：权威 `bake_input_fingerprint`（`mm1:<64位小写hex SHA-256>`）由服务端在已确认场景修订上计算，纳入几何身份（`model.content_revision_id` / `model.builtin` / `primitive.builtin + params`）、**世界伸缩 `S`**（沿祖先链求得物件世界矩阵的 3×3 线性部分 `M`，极分解 `M = R·S`，`S` 为对称正定矩阵，按固定精度量化后哈希；量化精度 L0 后回填），以及当 `include_scene_occluders = true` 时的自身与静态场景遮挡体世界变换/几何身份（**不哈希** `resolution`/`samples`/`radii_m`/`seed`/`baker_version` 等产物质量元数据；**严格排除** `material_slots`、灯光、相机、环境与 `render` 设置）。量化后的 `S` 随任务冻结下发，浏览器端按它把顶点变到米制空间后烘焙，不自行求解。每个物件的绑定指针存放在独立并发单元 `mesh_map:<object_id>`（附单调递增 `binding_gen`）；`remove_objects` 与 `replace_objects` 同步清除并登记 `removed_units`，历史恢复仅在目标物件仍存在时生效且强制写入 `binding_gen = max(current_gen, restored_gen) + 1` 防代次倒退。
  - **未烘焙与过期行为统一**：当目标物件为 `missing` 或子网格拓扑不符时，着色器按中性常量安全回退（`curvature=0.5, cavity=1.0, ao=1.0, thickness=1.0, height=bbox_norm_y`，其中 `localBBoxMinY/MaxY` 经每物件 Uniform/缓冲传递）并提示未烘焙；当目标物件为 `stale` 但子网格拓扑仍匹配时，视口保留旧烘焙图继续预览并显式提示「几何已变，遮罩过期」，离屏 `render_view` 附带 `mesh_map_warnings`，绝不静默黑屏或产生 NaN。
  - **独显和作用范围**。L2 允许逐项查看四种烘焙信号及高度。短程缝隙仅计算本体，只有中程 AO 可包含静态场景遮挡。几何 AO 供显式取用，不自动与贴图 AO、GI 重复相乘。自动烘焙 UV2 只服务遮罩，不能代替定向拉丝所需的表面映射。
- **为什么**：独立不可变 `MMAP` 与保三角形序对齐保护了现有模型资产复制语义（I7）和面级材质分配；布局与烘焙图分离保住了「一个模型无论用多少次只占一份几何」的现有共享；四合一 RGBA 打包守住 Metal 16 纹理红线；世界伸缩指纹在任意父子层级下仍能识别尺寸变化；权威指纹 + 独立并发单元防止调光调材质误废缓存及并发写冲突。
- **不适用于**：非几何物件（`light`、`camera`、`group`、`volume`、`decal`、`force_field`）与实时逐帧变形网格的动态烘焙（动态变形几何的曲率需随实时法线近似，不走静态 `mesh_map` 归档）。
- **例子**：L2 交付后补充 `backend/internal/creativescene/mesh_map_fingerprint.go`、`frontend/src/creative-scene/baking/bvhBaker.ts` 与 `mmapCodec.ts`。

## architecture: ADD 网格烘焙与材质 LookDev 底座

### 职责与边界
- **浏览器端烘焙与 LookDev 底座（`frontend/src/creative-scene/baking/`、`shadergraph/`、`decals/`，零 `panels/` 依赖）**：
  - `baking/`：封装烘焙 UV 布局的选择与生成、按冻结世界伸缩的 BVH 几何特征烘焙（WebGPU 加速 + CPU Worker 回退）、`MMAP` v1 编解码器、单持久化本地缓存（按账号与 `content_revision_id` 隔离）及遮罩调试预览模式；供交互视口与 `host/executor.ts` 共用；
  - `materials/surface.ts`（L2 建立）：表面闭包 `SurfaceClosure` 与 `evalSurface(ctx)`，是基础 PBR、两档贴花、`layers[]` 与 L5 通道的唯一组合点，光栅与 `render/trace/hit.ts` 共用；
  - `shadergraph/`（L3 交付，与 `scene-procedural-world` 共享的编译核）：维护 TSL 节点函数库、`shader_nodes.json` 节点规格同步副本、`ShaderGraphIR` 内部类型与校验内核、结构拓扑哈希缓存与纯 TSL 编译器；本 Epic 只用它下沉 `layers[]`；
  - `decals/`（L4 交付）：维护 `DecalTable`、按分辨率分桶的贴花 `Texture2DArray` 与经 `evalSurface()` 供光栅和 `render/trace/hit.ts` 共用的分析式投影贴花求值。
- **服务端场景域（`backend/internal/creativescene`）**：
  - 维护权威目录（`hdris.json`、`materials.json`、`smart_materials.json`、`decals.json`）与共享节点表（`shader_nodes.json`）；
  - 负责权威 `bake_input_fingerprint`（含世界伸缩 `S`）与 `uv_layout_key`、`mesh_map:<object_id>` 并发绑定与 `binding_gen` 防迟到校验、`bake_mesh_maps` 客户端任务编排、分层做旧 / 贴花 / L5 通道校验、每次快照编码/恢复全量收集 `creative_document_content_refs`（涵盖 `hdri`、`mesh_map`、分层/贴花/L5 `image`）以及精确作用域的渲染指纹计算。
- **服务端媒体、暂存与回收层（`backend/internal/creativemedia`、`creativestaging`、`creativecontent`、`cmd/creative-worker`）**：
  - 扩展 `'hdri'`（L1）与 `'mesh_map'`（L2）至 `creative_contents`、`creative_uploads`、`creative_upload_candidates` 及 `creativemedia/gc.go` 回收白名单；
  - `creative-worker` 经 `verify.go` 自定义魔数嗅探与静态校验 `.hdr`/`.exr`、`MMAP` v1 边界后调用 `WriteMediaAndRetain` 发布含可信 manifest 的内容修订（`mesh_map` 走 `creative_upload_candidates` + `creativestaging.Lock/Consume` 交接归属，`hdri` 走 `target.kind = "asset"` 直接入库并附 `role = 'display'` 预览图）；`creativemedia/candidates.go` 禁止通用采纳 `'mesh_map'`，`creativecanvas/graph_commands.go` 拒绝 `'hdri'` 与 `'mesh_map'`。
- **依赖方向**：严格维持单向依赖 `httpapi` / `creativemcp` → `creativeagent` → `creativescene` → `creativelibrary` / `creativestaging` / `creativecontent` / `creativemedia` → `platform/store`。

### 关键数据流
1. **烘焙归档链路**：创作者点击「烘焙几何贴图」或助手调 `bake_mesh_maps` → 服务端冻结 `mm1`、世界伸缩 `S`、`binding_gen` 与同模型已在用的 `uv_layout_key` → 浏览器 `baking/` 确定 UV 布局，按 `S` 在米制空间烘焙 4 通道几何特征并封装 `MMAP` v1 → 以 `target.kind = "staged"`、`declared_kind = "mesh_map"` 上传 → `creative-worker` 静态校验写暂存候选 → 提交 `commit_mesh_map` 或任务 `complete` → 服务端在文档锁内 `Lock` 候选并核对实时 `mm1` 指纹与 `binding_gen` → `Consume` 消费候选并写入 `mesh_map:<object_id>` 单元且全量登记 `creative_document_content_refs`。
2. **跨设备冷启动与离屏出图链路**：另一标签页、WebGL2 设备或离屏导出器读取场景 → 从 `mesh_maps` 摘要与本地缓存检查命中 → 未命中时凭媒体票据拉取 `MMAP` v1，UV 布局并入 `(模型键, uv_layout_key)` 几何变体，纹素写入所属分辨率桶的数组层并登记到 `TraceMaps` → 出图前等待 `mesh_map` 就绪确保确定性结果。

### 长期约束
- 场景快照（`≤ 512 KiB`）严禁内联烘焙像素、自动 UV2 或 HDR 字节；
- 物件级烘焙数据不得写入按模型共享的几何或追踪 BVH 缓存，只有与物件无关的烘焙 UV 布局可以进入几何变体；
- 表面属性只经 `evalSurface()` 组合，光栅与 `render/trace/hit.ts` 不各写一份；
- `TraceTables.node` 采用段目录头，各段登记 `(段 ID, 起始 vec4, 行宽, 行数)`，新特性以追加段的方式扩展，不改既有段行宽；段目录由本 Epic 维护，其他 Epic 需要新段时按目录追加；
- 共享纹理数组按分辨率分桶，字节计入 `materials/images.ts` 的图片预算；
- 所有暂存二进制产物均须复用 `creative_upload_candidates` + `creativestaging` 交接与 `creativemedia/gc.go` 回收，严禁造旁路无主存储；
- 全部读写严格遵守 ADR-001 账号隔离与 Metal ≤ 16 纹理红线。

## data: ADD 网格几何烘焙缓存与绑定

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的场景快照结构，承载按物件拆分的网格烘焙绑定表 `scene.mesh_map_caches`；并定义不可变 `mesh_map` 内容修订载荷与 `MMAP` v1 二进制容器布局。
- **存储与迁移**：
  - 场景绑定表存于 PostgreSQL `creative_content_revisions.payload`（`kind = 'scene'`），不新建场景主表；每个物件键对应独立并发单元 **`mesh_map:<object_id>`**；
  - **PostgreSQL 增量迁移（L2）**：同步扩展三处 CHECK 约束新增 `'mesh_map'`：① `creative_contents.kind`；② `creative_uploads.declared_kind`；③ `creative_upload_candidates.declared_kind`；并将 `'mesh_map'` 加入 `creativemedia/gc.go` 的 `unheldMediaRevision` 白名单。
- **角色**：`scene.mesh_map_caches` 绑定关系为权威主数据；`mesh_map` 内容修订为不可变派生归档（渲染与导出路径中的权威只读遮罩源）；浏览器本地持久化缓存为纯可抛弃派生。
- **所有权**：仅 `creativescene` 经 `commit_mesh_map` / `clear_mesh_maps` / `bake_mesh_maps` 完成事务写入 `mesh_map:<object_id>` 单元；`creative-worker` 经 `WriteMediaAndRetain` 写入 `mesh_map` 暂存修订。

### 结构与身份
#### 1. `scene.mesh_map_caches`（按物件 ID 存储，每键归独立单元 `mesh_map:<object_id>`）
- 键须为场景中 `kind = "primitive"` 或 `kind = "model_instance"` 的有效物件 ID（`remove_objects` 与 `replace_objects` 删除/合并源物件时均同步清除对应 `mesh_map:<object_id>` 并列入 `removed_units`）；单场景最多 **128** 条有效绑定，合计绑定 `byte_size ≤ 268435456`（256 MiB，超出返回 413 `creative_size_limit`）；未烘焙场景省略该字段。
- 单条 `MeshMapCacheBinding` 结构：

| 字段 | 类型与表示 | 必须存在 | 缺省 / 约束 |
|---|---|---|---|
| `binding_gen` | integer（`≥ 1`） | 是 | 严格单调递增代次；每次重新绑定、清除或历史恢复（`max(current_gen, restored_gen) + 1`）时递增，防迟到烘焙覆盖 |
| `cache_revision_id` | string（`ccrv_<uuid>`）或 null | 是 | 已归档 `mesh_map` 不可变内容修订 ID；`null` 表示无缓存（`missing`）；非 `null` 时自动纳入 `creative_document_content_refs` |
| `input_fingerprint` | string（`^mm1:[0-9a-f]{64}$`）或 null | 是 | 绑定时的服务端几何权威输入指纹（含世界伸缩 `S`；无缓存时为 `null`） |
| `baker_version` | string 或 null | 是 | 烘焙算法版本元数据（如 `"bvh-baker-v1"`，不进 `mm1`） |
| `carrier` | `"atlas_2d"` \| null | 是 | 实际存储载体；v1 只有 `atlas_2d`，枚举为后续按实例顶点载体预留，无缓存时为 `null` |
| `resolution` | `512` \| `1024` \| `2048` \| null | 是 | 贴图边长，决定光栅侧所属分辨率桶；无缓存时为 `null`（不进 `mm1`） |
| `uv_layout_key` | string（`^uvl1:[0-9a-f]{64}$`）或 null | 是 | 纹素所依据的烘焙 UV 布局，由几何身份、各子网格拓扑指纹、UV 来源与展开算法版本决定；同模型实例通常相同；无缓存时为 `null` |
| `uv_source` | `"uv0"` \| `"texcoord1"` \| `"generated"` \| null | 是 | 布局来源；`generated` 时 UV2 内嵌在本绑定的 `MMAP` 中，其他来源直接读模型自带属性 |
| `samples` | integer（`16…256`）或 null | 是 | 每纹素/顶点 AO 与厚度射线采样数（不进 `mm1`） |
| `radii_m` | `{curvature, cavity, ao}` 或 null | 是 | 各为米制正数，`cavity < ao`。记录实际曲率、短程与中程半径，缺缓存为 null，不进 `mm1` |
| `requested_resolution` | `512` \| `1024` \| `2048` 或 null | 是 | 请求边长，无缓存时为 null。实际结果看 `resolution` |
| `seed` | integer（`0…2147483647`）或 null | 是 | 烘焙确定性随机种子（不进 `mm1`） |
| `include_scene_occluders` | boolean | 是 | 缺省 `false`；是否计入场景周边静态几何接触遮挡（决定 `mm1` 是否纳入世界变换与静态遮挡体） |
| `byte_size` | integer | 是 | `MMAP` 原始字节数（无缓存为 `0`） |
| `baked_at` | string（RFC 3339）或 null | 是 | 归档绑定时间 |

**质量匹配与出图**。几何状态和本次请求分别判定。几何为 `valid` 且归档可用时，再比较烘焙器版本、解析后的 `radii_m`、种子、遮挡范围、采样数与图集边长。算法、半径、种子、遮挡范围须相同，采样数不得低于请求值，实际图集边长不低于请求。实际质量不足时可继续预览旧图，改灯光或相机不触发重算。

- 只在任务有实际请求时计算质量匹配，读取场景不凭空推断新需求。提交失败或取消不改已绑定的产物。当前请求和已归档质量并排可见，助手也收到实际值和不匹配原因。
- `lit` 出图前只检查当前可见且依赖对应遮罩的表面。缺失、过期或拓扑失配须重烘、修复或移除依赖。对未达到所选设置的有效产物，显示实际参数并要求重烘或显式选用实际质量。编辑器选择仅限本次出图，绑定到该修订与物件。`render_view` 允许预览并返回 `mesh_map_warnings`。不影响未使用此能力的旧场景。
- 没有可用烘焙 UV 布局（无现成不重叠 UV0 / `TEXCOORD_1`，且超过 U2 标定的生成面数或内存上限）的物件不产生绑定，任务失败码为 `uv_layout_unavailable`，原有绑定保持不变。无人值守导出遇到依赖烘焙却缺失的物件时，出图前检查明确失败并列出物件和原因，不能沿用编辑器上一次出图的确认。

#### 2. `creative_content_revisions.payload`（`kind = 'mesh_map'`，worker 校验写入，`schema_version = 1`）

| 路径 | 类型与表示 | 必须存在 | 约束与说明 |
|---|---|---|---|
| `mesh_map.format_version` | integer | 是 | 固定 `1`（`MMAP` v1） |
| `mesh_map.carrier` | `"atlas_2d"` | 是 | 与二进制头一致；v1 只接受 `atlas_2d` |
| `mesh_map.channels` | `["curvature","cavity","ao","thickness"]` | 是 | U2 候选四通道顺序（L0 后回填），定稿前禁止发布，旧对照原型不得作为 v1 归档 |
| `mesh_map.resolution` | `512` \| `1024` \| `2048` | 是 | 图集边长 |
| `mesh_map.uv_layout` | `{key, source}` | 是 | `key` 为 `uvl1:<sha256>`；`source` 为 `"uv0"` / `"texcoord1"` / `"generated"`。`generated` 时本包必须内嵌保三角形序 UV2，使每个修订自足、删除任一绑定不影响其他实例；运行时按 `key` 去重，同布局只派生一份几何变体 |
| `mesh_map.mesh_count` | integer（`1…2000`） | 是 | 覆盖子网格/primitive 数量 |
| `mesh_map.byte_size` | integer | 是 | 单包上限初拟 **`64 MiB`**（`67108864` B，L0 U2 最终定档） |
| `mesh_map.sha256` | string（64位小写hex） | 是 | worker 流式计算的完整文件 SHA-256 |

#### 3. `MMAP` v1 二进制容器（小端字节序；字节偏移、头长度与压缩方式 L0 U2 后回填）
- 必备语义（契约保证，worker 据此校验）：Magic `"MMAP"`、`version = 1`、载体（v1 仅 `atlas_2d`）、图集边长、UV 布局键与是否内嵌 UV2、网格索引表、载荷段、覆盖头与网格表的校验和、保留位置零；
- 网格索引表（UTF-8 JSON，上限 L0 后回填）：`meshes: [{path, primitive, topology, triangle_count, uv2_offset?, uv2_vertex_count?}]`；
- 载荷段：单一无损压缩/原始线性 RGBA 打包图（通道布局 L0 后回填）+ 可选内嵌的保三角形序 UV2 与顶点索引重映射表。
- 字段的具体字节位置、对齐与压缩算法在 L0a 结论回填前不得用于发布产物；L2 详细设计据回填结果写出完整字节布局与 worker 边界检查清单。

### 访问模式与保证
- **保证方区分**：数据库保证三张媒体表 `'mesh_map'` CHECK、内容不可变、候选锁互斥、独立单元并发检查及 `creative_document_content_refs` 原子写入；`creative-worker`（含 `verify.go` `"MMAP"` 魔数嗅探）保证 `MMAP` v1 边界、CRC32 与流式 `sha256`；`creativescene` 保证单场景绑定总数与字节上限、含世界伸缩的权威 `mm1` 指纹、布局键核对、`remove_objects`/`replace_objects` 联动清理、历史恢复单调 `binding_gen` 及 `type.go` 修订恢复核验。
- **渲染指纹联动**：仅当 `scene.mesh_map_caches` 中存在非空 `cache_revision_id`、对应物件在 `PassLit` 有效可见（`shown(o) == true`），且该物件至少一个启用的材质层实际读取烘焙通道时，才将 `{object_id, cache_revision_id}` 计入 `PassLit` 渲染指纹（口径与出图前检查一致，只为查看而烘焙不会让已有导出过时）；`clay` 与 `line` 永不计入；无烘焙绑定的存量场景指纹零变化。

### 生命周期与演进
- L2 上线顺序：先跑 SQL 迁移并升级 `creative-worker` 与 GC 白名单，再升级后端 API 与前端；前向修复。
- 样例（场景内单物件网格烘焙绑定）：
```json
{
  "mesh_map_caches": {
    "sobj_M3cH9xQ2pL7vK1rN8wT4b": {
      "binding_gen": 1,
      "cache_revision_id": "ccrv_9f8e7d6c-5b4a-4321-89ab-cdef01234567",
      "input_fingerprint": "mm1:7a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9",
      "baker_version": "bvh-baker-v1",
      "carrier": "atlas_2d",
      "resolution": 1024,
      "uv_layout_key": "uvl1:3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b",
      "uv_source": "generated",
      "requested_resolution": 1024,
      "samples": 64,
      "radii_m": {"curvature": 0.003, "cavity": 0.005, "ao": 0.08},
      "seed": 1,
      "include_scene_occluders": false,
      "byte_size": 3145728,
      "baked_at": "2026-12-14T11:30:00Z"
    }
  }
}
```

## data: ADD 网格烘焙客户端任务

### 用途与存储角色
- **用途**：扩展 `data: 场景客户端任务`（`creative_scene_jobs`）与内置助手耗时工具任务表（`creative_agent_tool_tasks`），新增 `bake_mesh_maps`，使内置助手（以及 已接入对应写入、认领与等待能力的外部 MCP 助手）能够一键触发浏览器端网格几何烘焙并读回紧凑诊断摘要。
- **存储与迁移（L2）**：PostgreSQL，复用现行表，不新建任务表；增量迁移同步更新三处约束/触发器：
  1. 扩展 `creative_scene_jobs.kind` CHECK 约束新增 `'bake_mesh_maps'`；
  2. 扩展 `creative_agent_tool_tasks.tool_key` CHECK 约束新增 `'bake_mesh_maps'`；
  3. **基于迁移 `0089_creative_scene_jobs_tool_task_terminal_trigger.up.sql` 重建触发器 `creative_scene_jobs_tool_task`**，在保留 `AND NEW.state IN ('succeeded', 'failed', 'cancelled', 'expired')` 终态门控的前提下将 `'bake_mesh_maps'` 加入参数列表，确保后台任务终态准时唤醒收尾。
- **角色与所有权**：沿用 `data: 场景客户端任务`（30 秒服务端租约、前端 10 秒续租、30 分钟截止、`FOR UPDATE SKIP LOCKED` 认领与最多 3 次超时重试）；WebGPU 与 WebGL2 渲染端均可认领（WebGL2 自动走确定性 CPU Worker 烘焙）。

### 结构与身份
#### 1. `request`（`kind = "bake_mesh_maps"` 写入 `creative_scene_jobs.request`）

| 字段 | 类型与表示 | 必须存在 | 缺省 / 约束 |
|---|---|---|---|
| `scene_revision` | integer | 是 | 派发任务时的场景修订号 |
| `object_ids` | `string[]` | 是 | 非空去重数组，1…16 个场景内 `primitive` 或 `model_instance` 物件 ID |
| `resolution` | `512` \| `1024` \| `2048` | 否 | 缺省 `1024` |
| `samples` | integer | 否 | 缺省 `64`，范围 `16…256` |
| `radii_m` | `{curvature, cavity, ao}` | 否 | 米制半径。各值须有限且大于零，`cavity < ao`。默认值和上限按 L0a U2 标定（L0 后回填），服务端派发前补齐，以下数值仅示例 |
| `seed` | integer | 否 | 缺省 `1`，范围 `0…2147483647` |
| `include_scene_occluders` | boolean | 否 | 缺省 `false` |
| `force` | boolean | 否 | 缺省 `false`；`false` 时仅几何有效且满足本次质量的物件跳过重算 |
| `targets` | `Array<{object_id, expected_input_fingerprint, expected_binding_gen, world_stretch, uv_layout_key}>` | 是 | 建任务时服务端按本次 `include_scene_occluders` 计算冻结的几何指纹与绑定代次。`world_stretch` 为量化后的世界伸缩 `S`（行主序 9 个数，对称），浏览器端按它烘焙；`uv_layout_key` 为场景中同模型已在用的布局键，没有时为 `null`，由浏览器端按来源规则确定 |
| `baker_version` | string | 是 | 服务端固定本次算法版本，客户端不支持时不得认领 |

#### 2. `result`（终态写入 `creative_scene_jobs.result`，总序列化严守 `≤ 32 KiB`，远低于 `creativeops` 64 KiB 封套上限）
- **成功**：`{scene_revision, items: [{object_id, status: "baked"|"skipped_valid", cache_revision_id, baker_version, carrier, resolution, uv_layout_key, uv_source, samples, radii_m, seed, include_scene_occluders, quality_match, byte_size, elapsed_ms, warnings: string[]}]}`；
- `quality_match` 为布尔值，由服务端按冻结请求和实际产物判定。状态为 `skipped_valid` 时 `quality_match` 必须为真，跳过项返回原绑定的实际值，不用请求值冒充结果。
- **失败**：沿用现行 `JobFailure` 结构 `{code, message}`（不额外引入未定义顶层字段），其中在 `jobs_complete.go` 的 `hostErrorCodes` 白名单新增 `"bake_budget_exceeded"` 与 `"uv_layout_unavailable"`（`message` 列出无法确定 UV 布局的物件，调用方去掉这些物件后可重新派发），并新增服务端持久化失败码 `"bake_input_changed"`（任务完成时发现输入指纹或 `binding_gen` 已变，服务端持久化 `failed(bake_input_changed)` 且不消费暂存上传、不误触 409 丢租重试）。v1 以整任务失败表达，不引入逐项失败状态。

### 访问模式与保证
- **保证方区分**：数据库保证三处 CHECK/触发器与行锁认领互斥；`creativescene` 保证单任务物件数上限、回执大小 `≤ 32 KiB`、完成事务内单次原子消费全部上传候选并更新对应 `mesh_map:<object_id>` 单元与 `creative_document_content_refs`。

### 生命周期与演进
- 沿用 30 天终态任务清理策略（仅删任务行，不影响已绑定归档修订）；L2 先迁移与升级 worker/后端，再升级前端认领列表加入 `"bake_mesh_maps"`。
- 样例（`request`）：
```json
{
  "scene_revision": 24,
  "object_ids": ["sobj_M3cH9xQ2pL7vK1rN8wT4b"],
  "resolution": 1024,
  "baker_version": "bvh-baker-v1",
  "samples": 64,
  "radii_m": {"curvature": 0.003, "cavity": 0.005, "ao": 0.08},
  "include_scene_occluders": false,
  "force": false,
  "targets": [
    {
      "object_id": "sobj_M3cH9xQ2pL7vK1rN8wT4b",
      "expected_input_fingerprint": "mm1:7a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9",
      "expected_binding_gen": 0,
      "world_stretch": [1.5, 0, 0, 0, 1.5, 0, 0, 0, 1.5],
      "uv_layout_key": null
    }
  ]
}
```

## api: ADD 网格烘焙提交与任务接口

### 用途与调用
- **用途**：① 扩展 `POST /api/v1/creative/documents/{id}/commands` 新增 `commit_mesh_map` 与 `clear_mesh_maps` 操作供编辑器手工烘焙与清理；② 扩展 `GET /api/v1/creative/documents/{id}` 返回只读 `mesh_map_status` 与 `mesh_maps` manifest 摘要；③ 扩展 `POST /api/v1/creative/scene-jobs/{job_id}/complete` 接收 `bake_mesh_maps` 任务结果，并向内置/外部助手开放 `bake_mesh_maps` 工具。
- **消费者**：3D 场景编辑器烘焙面板与 `host/executor.ts`、内置助手及具备相应任务能力的外部 MCP 助手。
- **调用与权限**：严格沿用 `api: 读取场景`、`api: 提交文档命令`、`api: 完成场景客户端任务` 的路径、Bearer 鉴权、ADR-001 账号隔离、`Idempotency-Key` 幂等与 `CreativeRevision` 十进制字符串规范。

### 请求与成功响应

#### 1. 场景文档命令扩展（位于 `payload.operations[]`）
1. **`commit_mesh_map` 操作**（涉及并发单元：`mesh_map:<object_id>`）：

| 字段 | 类型 | 必传 | null / 缺省 | 约束与说明 |
|---|---|---|---|---|
| `op` | `"commit_mesh_map"` | 是 | 不可为 null | 操作名 |
| `object_id` | string（`sobj_…`） | 是 | 不可为 null | 目标 `primitive` 或 `model_instance` 物件 ID |
| `upload_id` | string（`ccup_…`） | 是 | 不可为 null | `creative-worker` 校验置 `ready` 的 `declared_kind = "mesh_map"` 暂存上传 ID |
| `expected_input_fingerprint` | string（`^mm1:[0-9a-f]{64}$`） | 是 | 不可为 null | 烘焙起始时取得的几何权威指纹（与本次 `include_scene_occluders` 对应）；服务端实时重算核对，不等返回 409 `creative_state_conflict` |
| `expected_binding_gen` | integer（`≥ 0`） | 是 | 不可为 null | 烘焙起始时的 `binding_gen`（首次绑定传 `0`）；核对一致后递增写回 |
| `baker_version` | string | 是 | 不可为 null | 烘焙算法版本，≤ 40 字符 |
| `samples` | integer | 是 | 不可为 null | `16…256` |
| `radii_m` | object | 是 | 不可为 null | 三个已解析的米制半径，同烘焙任务 |
| `requested_resolution` | `512` \| `1024` \| `2048` | 是 | 不可为 null | 请求边长。实际载体、边长与 UV 布局从 worker 核验的 `MMAP` manifest 取权威值；服务端按 manifest 中的几何身份、拓扑、UV 来源与算法版本重算 `uv_layout_key` 核对 |
| `seed` | integer | 是 | 不可为 null | `0…2147483647` |
| `include_scene_occluders` | boolean | 是 | 不可为 null | 是否含场景接触遮挡 |

2. **`clear_mesh_maps` 操作**（涉及并发单元：每个目标物件的 `mesh_map:<object_id>`）：

| 字段 | 类型 | 必传 | null / 缺省 | 约束与说明 |
|---|---|---|---|---|
| `op` | `"clear_mesh_maps"` | 是 | 不可为 null | 操作名 |
| `object_ids` | `string[]` | 是 | 不可为 null | 非空去重数组（1…128 项），或 `["*"]` 清除全部已有绑定；清除时保留并递增 `binding_gen`，将 `cache_revision_id` 置 `null` |

3. **`remove_objects`、`replace_objects` 与历史恢复联动**：
   - `remove_objects` 与 `replace_objects`（模型合并）在删除源物件时，同步清除对应 `scene.mesh_map_caches[oldID]` 并将其 `mesh_map:<oldID>` 列入响应的 `removed_units`；
   - `restore_units` 与整档恢复仅对恢复后快照中仍存在的几何物件恢复 `mesh_map:<id>`，校验所引 `mesh_map` 修订可用性，并强制写入 `binding_gen = max(current_gen, restored_gen) + 1` 确保代次严格单调不倒退。

#### 2. `GET /api/v1/creative/documents/{id}` 响应扩展
| 字段 | 类型 | 必返 | 可为 null | 说明 |
|---|---|---|---|---|
| `scene.mesh_map_caches` | `Record<ObjectID, MeshMapCacheBinding>` | 有绑定时展开（省略视为 `{}`） | 否 | 各物件烘焙绑定 |
| `mesh_map_status` | `Record<ObjectID, {state: "valid"\|"stale"\|"missing", binding_gen: integer, current_geometry_fingerprint: string, current_occluder_fingerprint: string, current_world_stretch: number[9], model_uv_layout_key: string\|null, cached_input_fingerprint: string\|null, cache_revision_id: string\|null}>` | 是（无相关物件时 `{}`） | 否 | 服务端实时计算的各几何物件烘焙数据态、不含/含遮挡双口径实时指纹、量化后的世界伸缩 `S` 与场景中同模型已在用的布局键（编辑器手动烘焙据此开工，即便 `missing` 也可直接发起首次烘焙） |
| `mesh_maps` | `Record<ContentRevisionID, {usable: boolean, carrier: string\|null, resolution: integer\|null, uv_layout: {key, source}\|null, byte_size: integer\|null, sha256: string\|null}>` | 是（无绑定时 `{}`） | 否 | 当前快照绑定的 `mesh_map` manifest 摘要，前端据此请求媒体票据拉取，并按 `uv_layout.key` 去重几何变体 |

#### 3. `POST /api/v1/creative/scene-jobs/{job_id}/complete` 扩展（`kind = "bake_mesh_maps"`）
严格沿用现行 `CompleteInput` 结构 `{claim_token, outcome: "succeeded" | "failed", error?, ...}`，新增可选字段 `mesh_map_bake`（`outcome = "succeeded"` 时必填）：
`{items: [{object_id, status: "baked"|"skipped_valid", upload_id?, expected_input_fingerprint, expected_binding_gen, baker_version, samples, radii_m, seed, include_scene_occluders, elapsed_ms, warnings?: string[]}]}`（实际 `carrier`、`resolution` 与 `uv_layout` 由服务端从 worker 核验后的暂存 `MMAP` manifest 读取并写入绑定；冻结了 `uv_layout_key` 的目标，manifest 的布局键必须与之相同）。
- 当 `outcome = "succeeded"` 且全部项的指纹、代次和冻结请求一致，`skipped_valid` 仍满足匹配条件，`baked` 项的暂存候选就绪时，服务端在单事务内原子 `Consume` 新烘焙的候选、仅写入相应 `mesh_map:<object_id>` 与全量 `creative_document_content_refs`，返回 200 并写任务 `succeeded`；
- 当任一项指纹或 `binding_gen` 已漂移时，服务端返回 **200** 并在事务内将任务持久化为 `failed`（`error: {code: "bake_input_changed", message: "..."}`），**不消费任何暂存上传、不覆盖已有绑定**。
- 跳过项不传 `upload_id`，不改变绑定或代次。全部跳过时只记任务结果，不产生场景修订。伪报命中或参数与冻结请求不一致时整批拒绝。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | 目标物件非 `primitive`/`model_instance`；伪报质量命中、参数不符或越界；`MMAP` manifest 的载体非 `atlas_2d`、布局键与几何不符或与冻结的布局键不同；`generated` 来源未内嵌 UV2 | 按 `details.field` 修正 |
| 404 | `not_found` | 场景文档、任务或目标物件不存在或跨账号 | 重读场景 |
| 409 | `creative_document_conflict` | `payload.expected` 中 `mesh_map:<object_id>` 修订号冲突 | 重读后按需重试 |
| 409 | `creative_state_conflict` | `commit_mesh_map` 时 `expected_input_fingerprint` 或 `expected_binding_gen` 与当前不符 | 丢弃旧包并按最新场景重烘 |
| 409 | `creative_upload_unavailable` | `upload_id` 暂存候选不存在、跨账号、种类非 `mesh_map`、未就绪、已过期或已消费 | 重新上传 `MMAP` 并用新幂等键重试 |
| 413 | `creative_size_limit` | 有效烘焙绑定超 128 个、单包超 `64 MiB`、单场景有效烘焙合计超 `256 MiB` 或超账号配额 | 清理无用烘焙绑定或旧场景 |

### 交互规则
- `commit_mesh_map` 仅触碰 `mesh_map:<object_id>` 并发单元，与相机、灯光、材质、模拟缓存及其他物件编辑零冲突；整批命令单事务原子生效并遵守 `Idempotency-Key` 幂等重放；不适用分页。

### 调用示例
请求（编辑器提交单个硬表面模型烘焙结果）：
```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 22334455-6677-4888-9999-aabbccddeeff
Content-Type: application/json
```
```json
{
  "operation_id": "22334455-6677-4888-9999-aabbccddeeff",
  "client_created_at": "2026-12-14T11:31:00Z",
  "payload": {
    "expected": {"mesh_map:sobj_M3cH9xQ2pL7vK1rN8wT4b": null},
    "operations": [
      {
        "op": "commit_mesh_map",
        "object_id": "sobj_M3cH9xQ2pL7vK1rN8wT4b",
        "upload_id": "ccup_778899aa-bbcc-4dde-8eff-001122334455",
        "expected_input_fingerprint": "mm1:7a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9",
        "expected_binding_gen": 0,
        "baker_version": "bvh-baker-v1",
        "requested_resolution": 1024,
        "samples": 64,
        "radii_m": {"curvature": 0.003, "cavity": 0.005, "ao": 0.08},
        "seed": 1,
        "include_scene_occluders": false
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "revision": "25",
  "changed_units": ["mesh_map:sobj_M3cH9xQ2pL7vK1rN8wT4b"],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```
失败响应（409，烘焙期间模型被替换导致指纹变化）：
```json
{
  "error": {
    "code": "creative_state_conflict",
    "message": "几何或烘焙配置已变化，请基于最新模型重新烘焙几何贴图",
    "details": {
      "object_id": "sobj_M3cH9xQ2pL7vK1rN8wT4b",
      "expected_binding_gen": 0,
      "current_binding_gen": 1
    }
  }
}
```

### 兼容与变更
- 向后兼容增量扩展；OpenAPI 更新后执行 `make generate` 同步类型。

---

## glossary: ADD 分层做旧材质栈

- **定义**：面向硬表面 LookDev 的非破坏性材质分层做旧栈（`material_slots.<slot>.layers[]`），在基础 PBR 之上叠加几何驱动的边缘磨损、缝隙积垢、顶面落灰、底面泥溅、糙度破面与清漆覆盖，存入个人 `material` 资产库后成为跨模型自适应的「智能材质」。分层栈由与 `scene-procedural-world` 共享的着色器编译核下沉为固定拓扑参数化函数。
- **不是**：不是任意 JavaScript/GLSL/WGSL 字符串脚本；不是自由着色器节点图（`ShaderGraphIR` 在本 Epic 只是编译中间表示，不写入材质槽，持久化 schema 由程序化世界晋升时定稿）；不是可视化节点连线画布 UI；不是绑定死单个模型 ID 的静态烤死贴图。
- **边界场景**：
  - 拖动做旧强度、颜色、噪声尺度等滑块只更新 GPU Uniform 与光追 Storage Buffer，不触发着色器重编译；
  - 将智能材质应用到尚未烘焙 `mesh_map` 的物件时，预览中的几何通道按中性常量安全回退（`curvature=0.5, cavity=1.0, ao=1.0, thickness=1.0, height=bbox_norm_y`）并提示一键烘焙。
- **拼写**：槽位扩展字段 `layers`，智能材质内置目录 `smart_materials.json`，共享编译核 `shadergraph/`。

## patterns: ADD 共享着色器编译核与分层着色

- **约定**：
  - **共享编译核（`frontend/src/creative-scene/shadergraph/` + `backend/internal/creativescene/shadergraph.go`）**：
    - `scene-material-lookdev` 与 `scene-procedural-world` 共用同一份 TSL 节点函数库、权威节点注册表（`shader_nodes.json` 经 `make generate` 同步，涵盖共享 `mapping` 等算子与 `world_sky` 域 `light_path`）、`ShaderGraphIR` 内部类型、Kahn 拓扑无环校验与强类型端口检查（Go + TS 共享测试向量），不另造第二套；
    - 本 Epic 只用编译核把 `layers[]` 下沉为固定拓扑函数，不开放外部写入自由图；`ShaderGraphIR` 的持久化 schema 与对外校验由程序化世界晋升时以 `world_sky` 域定稿并启用；
    - 编译产出的全部 TSL 节点严格遵守 `patterns: 场景着色写法`：全部 `.toVar()` 包裹在 `Fn(() => { ... })()` 内，禁止读取墙钟时间，禁止屏幕导数耦合（抗锯齿宽度由调用方注入 `widthFn`），使用 `tex.size()` 一律先强转 `ivec2(tex.size()).toConst()` 兼容 WebGL2，禁止在按像素分叉控制流内做隐式导数纹理采样。
  - **拓扑缓存与每物件间接参数分离（零交互重编译且不按物件克隆材质）**：
    - 面板化 `layers[]`（最多 6 层）由固定拓扑参数化 TSL 函数执行，全部层参数存入 Uniform 与 `TraceTables.node` 的层参数段（0 新增 StorageBuffer）；每物件差异量（`meshMapLayerIndex`、`localBBoxMinY/MaxY`）走每物件 Uniform/缓冲（WebGL2 为 Uniform 或 `DataTexture`）与所属分辨率桶的线性 `Texture2DArray` 传递，不写入 `instances.ts` 的 `keyOf`；分辨率桶进入材质键，只在烘焙分辨率变化时重编。
  - **光栅与 `render/trace/hit.ts` 同源求值（追踪零新增绑定）**：
    - `layers[]` 只经 `evalSurface()` 组合，光栅与 `hit.ts` 调用同一份纯 TSL 分层做旧函数；追踪侧按 L0b（U5）实测结论可降低噪波倍频，降精度规则与一致性容差写入 L3 设计，遮罩语义与通道写法不变。
  - **Metal 16 纹理与 8 存储缓冲守卫**：
    - 内置程序化 Grunge / 噪波 / Voronoi 零纹理绑定；单槽位全部 `layers[]` 合计至多引用 **1 张**可选自定义灰度破面图，光栅侧与 L2 `mesh_map` 合并入同一分辨率桶的线性 `Texture2DArray`，追踪端复用既有 `TraceMaps` `orm` 线性数组实现零新增绑定。
- **为什么**：避免两个 Epic 维护两套平行节点编译器与着色器变体爆炸；只持久化追踪端能按同一语义求值的 `layers[]`，保证反射/GI 与主视图观感一致；滑块交互不重编译。
- **不适用于**：需要任意循环迭代光线步进（Raymarching）或读写屏幕缓冲的后处理效果。
- **例子**：L3 交付后补充 `frontend/src/creative-scene/shadergraph/compile.ts`、`materials/weathering.ts`、`materials/surface.ts` 与 `backend/internal/creativescene/shadergraph.go`。

## data: ADD 材质分层做旧栈

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 中 `objects[].material_slots.<slot_id>`（以及 `data: 材质资产` 的 `material.slot`）的结构，新增非破坏性分层做旧栈 `layers`；同时定义内置智能做旧配方目录 `smart_materials.json` 与共享编译核使用的节点规格表 `shader_nodes.json`（代码生成物，不出现在快照中）。
- **存储与所有权**：
  - `layers` 随场景快照存于 PostgreSQL `creative_content_revisions.payload`（`object:<id>:content` 并发单元），存为材质资产时随 `material.slot` 存于 `material` 内容修订，不新增数据库表；
  - `shader_nodes.json` 与 `smart_materials.json` 由 `backend/internal/creativescene` 静态维护（Go `embed`），经 `make generate` 同步前端并由 `make generate-check` 守卫零漂移。
- **角色**：槽位 `layers` 为权威主数据；`smart_materials.json` 为平台静态权威目录；`shader_nodes.json` 为共享编译核的静态规格。

### 结构与身份
#### 1. `objects[].material_slots.<slot_id>` 扩展字段
仅允许在 `preset = "principled@1"` 或 `kind = "textured"` 内置贴图材质上携带 `layers`（写在其他 `pattern` 预设上返回 400）；省略或空时持久化快照不写该键，保持与存量槽位逐字节一致。本 Epic 不定义材质槽上的 `graph` 字段，携带 `graph` 键返回 400 `validation_failed`，为日后引入保留该名称。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 约束 |
|---|---|---|---|
| `slot.layers` | `MaterialLayer[]` | 否 | 省略表示无分层；非空时 `1…6` 层，按数组下标自底向上混合；整槽位所有层中至多引用 **1 张**自定义灰度遮罩图 `content_revision_id` |
| `layers[].id` | string | 是 | `^[a-z0-9_-]{1,32}$`，同槽位唯一 |
| `layers[].type` | `"edge_wear"` \| `"cavity_dirt"` \| `"top_dust"` \| `"bottom_grime"` \| `"roughness_breakup"` \| `"coat_override"` \| `"custom"` | 是 | 语义层类型（决定默认几何信号与混合策略） |
| `layers[].enabled` | boolean | 否 | 缺省 `true` |
| `layers[].opacity` | number | 否 | 缺省 `1`，范围 `0…1` |
| `layers[].mask` | `LayerMaskSpec` | 是 | 见下表 |
| `layers[].override` | `LayerChannelOverride` | 是 | 见下表，至少启用一个通道 |

**`LayerMaskSpec` 结构**：
| 字段 | 类型 | 必须 | 缺省 / 约束 |
|---|---|---|---|
| `source` | `"curvature_convex"` \| `"curvature_concave"` \| `"cavity"` \| `"ao"` \| `"thickness"` \| `"top_facing"` \| `"bottom_height"` \| `"uniform"` | 是 | 驱动遮罩的几何或朝向信号（不绑定特定 `mesh_map` ID） |
| `level_min` / `level_max` | number | 否 | 缺省 `0.2` / `0.8`，范围 `0…1` 且 `level_min < level_max` |
| `contrast` | number | 否 | 缺省 `1`，范围 `0.1…8` |
| `invert` | boolean | 否 | 缺省 `false` |
| `noise_kind` | `"none"` \| `"fbm"` \| `"voronoi"` \| `"grunge_scratches"` \| `"grunge_streaks"` \| `"image"` | 否 | 缺省 `"fbm"` |
| `noise_scale` | number | 否 | 缺省 `4`，范围 `0.05…200`（米倒数） |
| `noise_strength` | number | 否 | 缺省 `0.5`，范围 `0…1` |
| `noise_seed` | integer | 否 | 缺省 `1`，范围 `0…2147483647` |
| `noise_image_revision_id` | string（`ccrv_…`）或 null | `noise_kind = "image"` 时必填 | 本账号 `image`、`ready` 且可展示修订；非 `"image"` 时须省略或 `null` |
| `regions` | `LocalRegion[]` | 否 | 缺省空，按数组顺序在生成遮罩后处理。每层上限由 U7 实测回填 |
| `rest_up` | `[x,y,z]` | 条件 | `top_facing` 的场景实例须记录生成时的物件局部上方向，非零、有限且归一化。其他来源省略 |
| `shelter` | number | 否 | 仅 `top_facing` 可用，`0…1`，默认 0。用自身短程敞开度衰减积尘，0 时不依赖烘焙 |

**局部修正与附着**。`LocalRegion` 包含槽内本层唯一的 `id`（同层 ID 格式）、`mode`（`add` 增强或 `exclude` 排除）、`center`（物件局部三维坐标）、`rotation`（单位四元数）、`size`（三个正的局部边长）、`feather`（0…1，默认 0，单位为各半边长的比例）和 `strength`（0…1，默认 1）。沿用场景变换的米制与数值边界。盒子随物件变换，按未扰动的表面位置计算。

1. 先按几何输入、色阶、反相和破面噪声得到 `m∈[0,1]`。`cavity` 与 `ao` 取各自未遮蔽率，积垢可反相。`top_facing` 用未扰动局部法线与 `rest_up` 点积的正部，乘 `mix(1, cavity, shelter)`。参考方向由放置时的世界上方向经物件线性变换的逆矩阵转入局部后归一化。只有重新生成才刷新，开盖与播放不自动重算。
2. 把表面点变换到盒内，计算各轴绝对坐标与半边长比值的最大值 `d`。`d >= 1` 取 0，内部无羽化取 1，否则取 `1 - smoothstep(1 - feather, 1, d)`。乘 `strength` 得 `w`。增强用 `mix(m, 1, w)`，排除用 `m × (1 - w)`。最后乘该层不透明度及各通道权重。关层跳过全部修正。
3. 允许独显任一烘焙信号、最终层遮罩、底色、法线、糙度、金属度和 AO，提供修改前后对照。调试视图仅用于检查，撤销和重做走同一物件内容单元。启用的定位参数参与 `lit` 指纹及追踪表更新，`clay`、`line` 和未使用新字段的旧指纹不变。

**`LayerChannelOverride` 结构**（存在对应通道键即启用该通道覆写，省略对应键即透传底层表面值；整层至少提供一个通道键）：
- `albedo?`：`{color: "#rrggbb", blend: "mix"|"multiply"|"overlay"|"add", weight: 0…1}`
- `roughness?`：`{value: 0…1, mode: "replace"|"add"|"multiply", weight: 0…1}`
- `metalness?`：`{value: 0…1, weight: 0…1}`
- `normal?`：`{bump_strength: -2…2, weight: 0…1}`（由遮罩与噪波梯度合成微凹凸法线，零额外纹理绑定）
- `ao?`：`{darken: 0…1, weight: 0…1}`
- `emissive?`：`{color: "#rrggbb", intensity: 0…100, weight: 0…1}`
- `clearcoat?`：`{value: 0…1, roughness: 0…1, weight: 0…1}`

#### 2. `ShaderGraphIR` 不在本条目内

`ShaderGraphIR` 在本 Epic 只是共享编译核的内部表示，不写入场景快照或材质资产，因此不在此定义持久化结构；其起点见 `design.md`「关键机制 3」。持久化 schema 由 `scene-procedural-world` 晋升时以 `world_sky` 域在其自己的契约中定稿。

### 访问模式与保证
- **保证方区分**：应用层（`creativescene`）保证 `layers` 数量/范围、局部盒与方向参数、以及图片引用可用性；数据库保证 `account_id` 隔离、`object:<id>:content` 并发修订检查、`creative_document_content_refs` 与 `creative_content_revision_refs(role='texture')` 事务原子性。
- **材质与模型资产库双路径引用收集**：「材质存入资产库（`POST /api/v1/creative/assets/from-scene-material`）」与「模型存入资产库（`POST /api/v1/creative/assets/from-scene-model` + `creativecontent.TextureImageIDs`）」均保存 `layers` 生成规则并将其中全部 `noise_image_revision_id` 写入 `creative_content_revision_refs(role='texture')`；`creativescene/agent.go` 的 `readableImages` 与 `textureReadableInTx` 同步覆盖这些图片修订；通用材质去掉 `regions` 和 `rest_up` 后按规范化 `material.slot` 查重，应用到目标时重新取放置方向。保存成品模型和组合时保留两者，转移到不同局部坐标系须同步换算。
- **智能做旧内置配方目录（`smart_materials.json`）**：首批内置 **≥ 12 套**开箱即用智能做旧材质配方（战损军绿漆、旧化机械铁、风化建筑石、油污铸铁、磨边阳极氧化铝、脱漆警示黄铁、焦灼高温排气金属、氧化铜绿、磨旧塑料外壳、泥溅工程装甲、划痕汽车烤漆、旧化工业混凝土等），通过 `search_assets(source="builtin", kind="material")` 检索并可直接一键写入 `material_slots`。

### 生命周期与演进
- 无数据库迁移；存量槽位不含 `layers` 时零指纹变化；前后端同版本上线，前向修复。
- 样例（槽位上的 2 层硬表面做旧栈：棱角掉漆露钢 + 缝隙生锈积垢）：
```json
{
  "preset": "matte_military_paint@1",
  "params": {"color": "#4f5d48", "roughness": 0.65, "metalness": 0.05},
  "layers": [
    {
      "id": "edge_steel",
      "type": "edge_wear",
      "enabled": true,
      "opacity": 0.9,
      "mask": {
        "source": "curvature_convex",
        "level_min": 0.56,
        "level_max": 0.78,
        "contrast": 2.4,
        "invert": false,
        "noise_kind": "grunge_scratches",
        "noise_scale": 12,
        "noise_strength": 0.65,
        "noise_seed": 7,
        "regions": [
          {"id": "right_rim", "mode": "exclude", "center": [0.16, 0.12, 0.1], "rotation": [0, 0, 0, 1], "size": [0.009, 0.03, 0.02], "feather": 0.3, "strength": 0.45}
        ]
      },
      "override": {
        "albedo": {"color": "#b4bcc4", "blend": "mix", "weight": 1},
        "metalness": {"value": 0.92, "weight": 1},
        "roughness": {"value": 0.28, "mode": "replace", "weight": 1},
        "clearcoat": {"value": 0, "roughness": 0.28, "weight": 1}
      }
    },
    {
      "id": "crevice_rust",
      "type": "cavity_dirt",
      "enabled": true,
      "opacity": 0.75,
      "mask": {
        "source": "cavity",
        "level_min": 0.08,
        "level_max": 0.45,
        "contrast": 1.8,
        "invert": true,
        "noise_kind": "fbm",
        "noise_scale": 8,
        "noise_strength": 0.5,
        "noise_seed": 19
      },
      "override": {
        "albedo": {"color": "#4a2716", "blend": "multiply", "weight": 0.85},
        "roughness": {"value": 0.88, "mode": "replace", "weight": 1},
        "metalness": {"value": 0, "weight": 1},
        "clearcoat": {"value": 0, "roughness": 0.88, "weight": 1},
        "ao": {"darken": 0.4, "weight": 0.8}
      }
    }
  ]
}
```

## api: ADD 分层做旧材质命令与资产兼容

### 用途与调用
- **用途**：扩展 `POST /api/v1/creative/documents/{id}/commands`（`update_objects` 的 `material_slots`）、`POST /api/v1/creative/assets/from-scene-material` 及助手 `edit_scene` / `read_scene` / `search_assets`，支持写入与复用分层做旧材质栈。本条目不开放自由着色器图写入。
- **消费者**：3D 场景编辑器材质图层面板、资产库与内置/外部 AI 助手。
- **调用与权限**：沿用 `api: 提交场景命令` 与 `api: 材质存入资产库` 的路径、Bearer 鉴权、ADR-001 账号隔离与 `Idempotency-Key` 幂等规范。

### 请求与成功响应
- **`update_objects` 增量**：`updates[].material_slots.<slot_id>` 在原有 `{preset, params, maps?, mapping?, alpha_mode?, alpha_cutoff?}` 基础上接受可选 `layers`（`MaterialLayer[]`）；涉及并发单元仍为 `object:<id>:content`；
- `read_scene` 和 `edit_scene` 同步读取及写入层内 `regions`、`rest_up` 和 `shelter`。助手按层与局部盒 ID 定位后，保留其他层和同槽已有修正，提交与编辑器相同的完整槽位和并发版本。
- **`GET /api/v1/creative/documents/{id}` 增量**：`images` 字典自动覆盖所有 `layers[].mask.noise_image_revision_id` 引用的账号图片摘要；`read_scene` 同步返回槽位 `layers`（省略默认空字段）并提示该物件是否存在未烘焙/过期的 `mesh_map`；
- **`POST /api/v1/creative/assets/from-scene-material` 增量**：无新增请求字段，按通用配方规则剥离实例定位后持久化 `layers` 并收集内部图片至 `creative_content_revision_refs(role='texture')`；`search_assets(source="builtin", kind="material")` 同步包含 `smart_materials.json` 中的智能做旧配方（附 `smart: true` 与可直接写入的 `slot` 对象）。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `layers` 超 6 层、层或盒 ID 重复、无效盒参数、缺少必需方向、未启用任何 `override` 通道、在非 `principled@1`/`textured` 预设上写分层、槽位携带 `graph` 键 | 按 `details.field` 与错误原因修正层配置 |
| 400 | `creative_image_unavailable` | `noise_image_revision_id` 不存在、跨账号、非 `image` 或不可展示 | 换选可用图片 |
| 409 | `creative_document_conflict` | `object:<id>:content` 并发冲突 | 重读后重试 |
| 413 | `creative_size_limit` | 场景图片引用超上限或序列化快照超 `512 KiB` | 精简贴图、层数或局部盒 |

### 交互规则
- 沿用通用文档命令单事务原子性、`Idempotency-Key` 幂等与每次写入全量收集 `creative_document_content_refs`；不适用分页与异步。

### 调用示例
请求（助手或编辑器给硬表面机甲槽位写入分层做旧栈）：
```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 33445566-7788-4999-aaaa-bbccddeeff00
Content-Type: application/json
```
```json
{
  "operation_id": "33445566-7788-4999-aaaa-bbccddeeff00",
  "client_created_at": "2026-12-14T12:10:00Z",
  "payload": {
    "expected": {"object:sobj_M3cH9xQ2pL7vK1rN8wT4b:content": "5"},
    "operations": [
      {
        "op": "update_objects",
        "updates": [
          {
            "object_id": "sobj_M3cH9xQ2pL7vK1rN8wT4b",
            "material_slots": {
              "armor": {
                "preset": "matte_military_paint@1",
                "params": {"color": "#4f5d48", "roughness": 0.65, "metalness": 0.05},
                "layers": [
                  {
                    "id": "edge_steel",
                    "type": "edge_wear",
                    "enabled": true,
                    "opacity": 0.9,
                    "mask": {
                      "source": "curvature_convex",
                      "level_min": 0.56,
                      "level_max": 0.78,
                      "contrast": 2.4,
                      "invert": false,
                      "noise_kind": "grunge_scratches",
                      "noise_scale": 12,
                      "noise_strength": 0.65,
                      "noise_seed": 7
                    },
                    "override": {
                      "albedo": {"color": "#b4bcc4", "blend": "mix", "weight": 1},
                      "metalness": {"value": 0.92, "weight": 1},
                      "roughness": {"value": 0.28, "mode": "replace", "weight": 1}
                    }
                  }
                ]
              }
            }
          }
        ]
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "revision": "26",
  "changed_units": ["object:sobj_M3cH9xQ2pL7vK1rN8wT4b:content"],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```
失败响应（400，同一层内局部盒 ID 重复）：
```json
{
  "error": {
    "code": "validation_failed",
    "message": "同一层内的局部修正 ID 不能重复",
    "details": {"field": "updates[0].material_slots.armor.layers[0].mask.regions[1].id", "duplicate_id": "right_rim"}
  }
}
```

### 兼容与变更
- 严格向后兼容扩展；OpenAPI 更新 `CreativeSceneMaterialSlot` 后执行 `make generate` 同步类型。

---

## glossary: ADD 表面投影贴花

- **定义**：3D 场景树中 `kind = "decal"` 的表面投影物件（ID `sobj_…`），以局部包围盒 `[-0.5, 0.5]^3` 沿局部 `-Z` 向目标几何表面投影，按分通道独立开关与权重混合 BaseColor、Normal、Roughness、Metalness 与 Emissive（如纯法线铆钉/面板缝、纯糙度油渍/指纹、或带透明通道的警示标识与战损彩贴），消除薄片网格 Z-fighting 与透明边界瑕疵。
- **不是**：不是实体几何体（不进 `clay` / `line` / 物理碰撞）；不改写被投影物件的原始网格或 UV。
- **边界场景**：
  - 遵循 `data: 场景任意父子层级与合并模型` 的 `shown(o)` 级联显隐与子树删除语义，可直接将 `parent_id` 设为目标 `primitive` / `model_instance` 实现随动；
  - 贴花投影框辅助线仅绘制在 `ASIDE_LAYER`，绝不进入 `render_view` 与导出图。
- **拼写**：物件类型 `decal`，内置贴花目录 `decals.json`，对象存储前缀 `scene-decals/`。

## patterns: ADD 表面投影贴花渲染与追踪一致

- **约定**：
  - **分阶段世界空间正交基底求值（L0b U3 确认定案）**：顺序为基础 PBR → `before_weathering` → 分层做旧栈（`layers[]`）输出 → `after_weathering` → 光照，全部在 `evalSurface()` 内按此顺序组合。分层栈只改写其层实际启用的通道，未写通道透传。投影角度以未扰动几何法线为准；因贴花 `scale` 通常非均匀，贴花外法线与切线基底统一经逆转置矩阵在**世界空间**正交化构建，法线贴花在世界空间执行 Reoriented Normal Mapping（RNM）叠加（光栅路径随后转换回 Three.js 视图空间供 `material.normalNode` 使用，`hit.ts` 直接保持世界空间），糙度/金属度/底色贴花按独立通道权重混合而不误覆未开启的底层做旧通道；
  - **显式解析梯度与锐边钳制（严防 WGSL 分叉 NaN 与折角糊边）**：贴花循环内严禁调用隐式导数 `texture()`；光栅路径从 `dFdx(worldPos)` / `dFdy(worldPos)` 经 `decal.invWorldMatrix` 投影并做最大梯度幅度钳制后传给 `.grad(dUdx, dUdy)`，光追 `render/trace/hit.ts` 由光线锥微分传入 `(dUdx, dUdy)`，循环外 `.toVar()` 全部共用输入；L0b 实测验证 Three r186 WebGL2 对 `DataArrayTexture.grad()` 的 GLSL ES 3.00 兼容；
  - **追踪零新增绑定与确定性排序**：光栅端使用每物件 `decalSlice` 间接索引与共享 `Texture2DArray`（保持材质实例共享不克隆；WebGL2 用 `RGBA32F` DataTexture + `DataArrayTexture`）；追踪端复用既有 `TraceMaps` 3 张数组（贴花层做边界 clamp/padding 防 `RepeatWrapping` 渗色）与合并入单块 `TraceTables.node` 的贴花元数据段，严守 `SSRTraceNode.SSR` 16/16 纹理与 `probe_rays` 7/8 存储缓冲红线；两阶段合计受同一贴花上限约束，每阶段内按 `(sort_order ASC, object_id ASC)` 确定性叠加；
  - **严格渲染模式与透明背景隔离**：仅在 `lit`、材质预览与 `render_view(lit)` 生效；`clay`、`line` 与线框完全忽略贴花；开启 `transparent_background = true` 时空背景像素绝不被贴花着色，保持精确 `alpha = 0`；
  - **软引用韧性**：`target_object_ids` 仅在写入新 ID 时校验属于当前场景；后续删除目标物件不阻断删除，贴花渲染端平滑跳过缺失 ID。
- **为什么**：在 Forward+ 管线下既规避 D-Buffer 突破 Metal 16 纹理红线，又原生支持纯法线/纯糙度叠加在指定阶段的表面上，同时让 `render/trace/hit.ts` 反射与 GI 自动看见贴花。
- **不适用于**：需要真实突出物体轮廓剪影的宏观凸起结构（应建模或留待 Wave 2 微置换）。
- **例子**：L4 交付后补充 `frontend/src/creative-scene/decals/eval.ts`、`decalArrays.ts` 与 `render/trace/decals.ts`。

## data: ADD 表面投影贴花物件与内置贴花库

### 用途与存储角色
- **用途**：扩展 `data: 场景文档` 的 `objects[]` 新增 `kind = "decal"` 投影贴花物件；同时定义平台内置工业贴花目录 `decals.json` 与对象存储前缀 `scene-decals/`。
- **存储与所有权**：
  - 贴花物件存于场景快照 `scene.objects[]`（摆放属性归 `object:<id>`，贴花内容归 `object:<id>:content`，存在性与层级归 `objects`），不新增数据库表；
  - 内置贴花清单位于 `backend/internal/creativescene/decals.json`（Go `embed`，`make generate` 同步前端 `decals.gen.json`），文件存 `immutablefs.ObjectStore` 前缀 `scene-decals/<sha256>.png|jpg`（本地根目录 `SCENE_DECAL_LOCAL_ROOT`，缺省为 `AVATAR_LOCAL_ROOT` 同级 `scene-decals`），256×256 预览缩略图提交于 `backend/internal/creativescene/builtin_decal_thumbnails/`，经 `creativectl decals import/check` 幂等导入。
- **角色**：场景贴花物件与内置目录均为权威主数据；GPU `DecalTable` 与共享 `Texture2DArray` 为渲染端纯派生状态。

### 结构与身份
#### 1. `objects[]` 当 `kind = "decal"` 时
- 物件 ID `sobj_<21位 nanoid>`；支持挂接为任意无环物件的子级（沿用 `data: 场景任意父子层级与合并模型`；**蒙皮角色边界**：挂接在带骨架的 `model_instance` 下时仅随根变换随动，不随单根骨骼蒙皮变形）；不得携带 `primitive`、`model`、`material_slots`、`pose`、`light`、`camera`、`volume`、`physics`、`force_field`；单场景最多 **128 个**贴花物件（超出返回 413 `creative_size_limit`）；单物件两阶段合计有效叠加贴花上限初拟 **16 个**（L0 U3 最终定档）。
- `transform` 决定投影盒世界位姿与尺寸（`scale = [宽m, 高m, 投影深m]`，局部 `-Z` 为投射方向，局部 `+Z` 朝外法线）。

| 路径 | 类型与表示 | 必须存在 | 缺省 / 补齐值 | 约束与业务含义 |
|---|---|---|---|---|
| `decal.source` | `{builtin: string}` \| `{maps: DecalMaps}` | 是 | — | 二者恰好写一个：`builtin` 须匹配 `^[a-z0-9_]+@[1-9][0-9]*$` 且在 `decals.json` 中；`maps` 允许直接引用本账号 `image` 内容修订（画布生图/资产库图片，须至少提供 1 个通道图） |
| `decal.source.maps` | `{base_color?, normal?, roughness?, metalness?, emissive?}` | 自定义时 | — | 每个通道结构同 `data: 场景文档` 材质贴图（`{content_revision_id, channel?}`，`channel` 仅允许用于 `roughness`/`metalness`）；所有图片修订自动校验并登记入 `creative_document_content_refs` |
| `decal.phase` | `"before_weathering"` \| `"after_weathering"` | 否 | `after_weathering` | 出厂喷号用前档，后贴检修签用后档，`sort_order` 不跨档 |
| `decal.coverage` | `{map, channel}` 或 `{content_revision_id, channel}` | 否 | 由来源解析 | 指定现有图的一个通道或一张独立遮罩图的通道。`map` 必须是来源实际具备的贴图键，`channel` 为 `r/g/b/a`，两种来源互斥 |
| `decal.opacity` | number | 否 | `1` | 总不透明度，`0…1` |
| `decal.tint` | string（`#rrggbb`） | 否 | `"#ffffff"` | 与 `base_color` 贴图相乘的染色 |
| `decal.channels` | `{base_color: 0…1, normal: 0…1, roughness: 0…1, metalness: 0…1, emissive: 0…1}` | 否 | 按来源默认补齐（自定义时有图通道为 `1`、无图通道为 `0`） | 分通道独立混合权重（`0` 即关闭该通道，完全透传底层材质） |
| `decal.normal_strength` | number | 否 | `1` | 法线贴花凹凸强度，`0…4` |
| `decal.emissive_intensity` | number | 否 | `0` | 自发光强度，`0…100` |
| `decal.roughness_value` | number | 否 | `0.5` | 当 `channels.roughness > 0` 且无独立粗糙度贴图时使用的目标糙度，`0…1` |
| `decal.metalness_value` | number | 否 | `0` | 当 `channels.metalness > 0` 且无独立金属度贴图时使用的目标金属度，`0…1` |
| `decal.angle_fade_deg` | number | 否 | `75` | 表面法线与贴花 `+Z` 夹角淡出阈值（度），`10…90`，超过即平滑衰减至 0 防侧面拉丝 |
| `decal.depth_fade` | number | 否 | `0.2` | 投影盒沿 Z 前后边缘淡出比例，`0…0.5` |
| `decal.sort_order` | integer | 否 | `0` | 同阶段内重叠贴花绘制顺序，`-1000…1000`（升序叠放，同值按 `object.id` 字典序） |
| `decal.target_mode` | `"parent"` \| `"selected"` \| `"all"` | 否 | 有几何父级时 `"parent"`，否则 `"all"` | 作用目标过滤模式：`"parent"` 仅投射到直接父级（或父级子树几何），`"selected"` 仅投射到 `target_object_ids`，`"all"` 投射到所有与投影盒相交的几何体 |
| `decal.target_object_ids` | `string[]` | `target_mode = "selected"` 时非空 | `[]` | 最多 32 个目标物件 ID（软引用，删目标不报错） |
| `decal.target_slots` | `string[]` | 否 | `[]` | 空数组表示不限槽位；非空时（≤ 16 项）仅作用于指定槽位 ID |

**覆盖率**。显式 `coverage` 优先，其次是内置清单的覆盖约定，再取底色图 alpha。无底色或底色无 alpha 时缺省为 1（全投影框），编辑器和助手提示全框覆盖。非矩形且无底色的贴花须显式提供轮廓。取原始线性数据通道，不对遮罩做颜色变换。缺图、通道不存在或来源歧义时拒绝。打包时把解析值送入颜色数组 alpha，无底色时填白色 RGB，不启用底色混合。若有显式遮罩，不再乘第二次底色 alpha。法线或糙度贴花的覆盖区外所有表面通道透传。独立遮罩图片与其他贴图同样鉴权、计配额、收集引用并参与 `lit` 指纹。

**组合存放与重放（L4 与 CG-06 协作）**。下列增量随 L4 在组合库届时的基线上对接，保持已批准组合契约的现行归属。

1. 组合对象允许 `kind = "decal"` 和 `decal` 载荷。保留局部盒、积尘方向、阶段、遮罩、相对变换及叠放次序。保存时把 `selected` 目标写成 `target_local_ids`，放置后映射为本副本的新 ID。父级模式重映射父级。含组合外目标、失效目标或 `all` 模式时，先提示收窄为组合内明确目标或取消保存，不静默扩大投射范围。同一阶段和 `sort_order` 下有多张贴花时，按原 ID 升序给组合内贴花记录从 0 开始的 `tie_rank`，参与查重。放置时把该组预分配的新 ID 按字典序排列，按 `tie_rank` 依次分配，再统一重映射目标与父子关系。场景仍按原有排序规则求值。
2. 按 `local_id` 另存可复用的自身烘焙绑定，校验 `mesh_map:<object_id>` 并发版本。保留模型、贴图、遮罩和 `mesh_map` 修订引用，纳入组合查重、配额、访问复核与 GC。仅记录语义配置和修订指针，勿复制源场景代次或任务状态。含场景遮挡的绑定仅保存重烘设置，不沿用旧场景接触关系。
3. 放置时核对模型、拓扑、有效尺度与质量，为新物件建立独立绑定。不可复用或含场景遮挡的项在新场景重新烘焙，完成前按 `missing` 提示。以相同阶段和排序值的两张重叠彩贴验叠放顺序。重放两份，验证编辑、重烘和删除其中一份均不影响另一份。

#### 2. 内置工业贴花目录条目（`decals.json`）
字段结构同 `data: 内置贴图库`（含 `id` 全局唯一 `builtin_id`、`label`、`category` ∈ `warning` / `numbering` / `fasteners` / `panel_details` / `damage` / `grime` / `emblem`、`tags`、`default_size_m: [w, h, d]`、`default_channels`、可选 `coverage`（仅清单内贴图键与通道）、`maps`、`files: [{name, url?, bytes}]`、`source: {site, asset, author, license: "CC0"}`），首批内置 **≥ 24 套**工业硬表面贴花（警示线、危险标识、编号数字、六角螺栓/沉头铆钉纯法线、散热百叶法线、焊道法线、弹孔战损、刮痕与油渍糙度贴花）。

### 访问模式与保证
- **保证方区分**：数据库保证 `account_id` 隔离、`object:<id>` / `object:<id>:content` 并发修订与 `creative_document_content_refs` 原子写入；应用层保证 `decal` 数量上限、字段范围、图片可用性（同步扩展 `agent.go` `readableImages`）、内置 `builtin_id` 全局唯一及渲染指纹精确作用域。
- **渲染指纹规则**：`PassLit` 完整计入可见 `decal` 物件（遵循 `shown(o)`）；`PassClay` 与 `PassLine` 默认剔除 `decal`（若 `decal` 作为保留几何物件的祖先则按 `data: 场景任意父子层级与合并模型` 走 `keepAncestor` 规则保留位姿与可见性）；无贴花的存量场景指纹零变化。

### 生命周期与演进
- 无数据库迁移；L4 上线前执行 `creativectl decals import` 导入对象存储并提交缩略图；前向修复。
- 样例（挂接在机甲胸甲下随动的法线与粗糙度混合铆钉排贴花）：
```json
{
  "id": "sobj_D3cA1_rivetRow0000001",
  "kind": "decal",
  "name": "胸甲铆钉排",
  "parent_id": "sobj_M3cH9xQ2pL7vK1rN8wT4b",
  "order": 0,
  "transform": {"position": [0, 0.42, 0.28], "rotation": [0, 0, 0, 1], "scale": [0.32, 0.06, 0.04]},
  "visible": true,
  "locked": false,
  "decal": {
    "source": {"builtin": "rivet_row_hex@1"},
    "phase": "before_weathering",
    "opacity": 1,
    "tint": "#ffffff",
    "channels": {"base_color": 0, "normal": 1, "roughness": 0.4, "metalness": 0, "emissive": 0},
    "normal_strength": 1.4,
    "emissive_intensity": 0,
    "roughness_value": 0.35,
    "metalness_value": 0,
    "angle_fade_deg": 70,
    "depth_fade": 0.2,
    "sort_order": 10,
    "target_mode": "parent",
    "target_object_ids": [],
    "target_slots": ["armor"]
  }
}
```

以下 `decal` 示例使用粗糙度图的 alpha 裁出油印轮廓，只改变粗糙度。
```json
{
  "source": {"maps": {"roughness": {"content_revision_id": "ccrv_9f8e7d6c-5b4a-4321-89ab-cdef01234560", "channel": "r"}}},
  "phase": "after_weathering",
  "coverage": {"map": "roughness", "channel": "a"},
  "channels": {"base_color": 0, "normal": 0, "roughness": 1, "metalness": 0, "emissive": 0}
}
```

## api: ADD 贴花命令与内置贴花读取

### 用途与调用
- **用途**：① 新增 `GET /api/v1/creative/scene-decals/{file}`（支持 `HEAD`）供渲染端读取内置贴花图片；② 扩展 `add_objects` / `update_objects` / `GET /documents/{id}` 与助手 `edit_scene` / `search_assets` / `read_asset` 支持 `kind = "decal"` 物件与内置工业贴花检索。
- **消费者**：3D 场景编辑器贴花工具、属性面板、`decals/` 渲染层、离屏导出器与内置/外部 AI 助手。
- **调用与权限**：
  - `GET /api/v1/creative/scene-decals/{file}`：Bearer 认证 + 创意空间读取权限（同 `api: 读取内置贴图`）；
  - 贴花增删改与父子改挂：复用 `POST /api/v1/creative/documents/{id}/commands` 的 `add_objects`、`update_objects`、`remove_objects`、`reparent_objects`（涉及单元 `objects`、`object:<id>`、`object:<id>:content`）。

### 请求与成功响应
1. **`GET /api/v1/creative/scene-decals/{file}`**：
   - 路径参数 `file` 必传，匹配 `^[0-9a-f]{64}\.(png|jpg)$` 且存在于 `decals.json`；支持 `If-None-Match`；
   - 200 返回原图字节及 `Content-Type`（`image/png` 或 `image/jpeg`）、`ETag: "<sha256>"`、`Cache-Control: private, max-age=31536000, immutable`、`X-Content-Type-Options: nosniff`；304 无响应体。
2. **场景命令与读取增量**：
   - `add_objects` 接受 `kind = "decal"`（`decal` 字段必填，缺省项按数据契约补齐）；`update_objects` 支持 `decal` 按键合并（其中 `source`、`coverage` 与 `channels` 出现时按对应子结构校验替换）；
   - `GET /api/v1/creative/documents/{id}` 的 `images` 字典自动覆盖所有自定义 `decal.source.maps.*` 及 `decal.coverage.content_revision_id` 引用的账号图片摘要；
   - `search_assets(source="builtin")` 扩展 `kind: "decal"`（省略 `kind` 时与 `material`/`model`/`pose`/`hdri` 合并返回，列出 `builtin_id`、名称、品类、`default_size_m`、`default_channels`）；`read_asset(builtin_id=...)` 返回贴花详情与 256×256 预览缩略图；
   - 助手 `edit_scene` 同步支持 `add_objects` / `update_objects` 写入贴花及其 `decal.phase`、`decal.coverage`，并利用现有 `look_at` / 法线对齐方式精准摆位贴合表面。
   - 组合存入与放置接口按本节对应的数据契约补充局部 ID 映射、烘焙单元预期版本和重烘清单。引用失效或越权按既有不可用错误拒绝，目标越出组合提示调整，映射失败不得部分放置。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `decal.source` 同时写或同时省 `builtin` 与 `maps`；未知内置贴花 ID；自定义 `maps` 为空；阶段无效、覆盖来源歧义或通道缺失、权重/角度/深度/排序越界；`target_mode = "selected"` 但 `target_object_ids` 为空；`decal` 物件混带非贴花载荷 | 按 `details.field` 修正 |
| 400 | `creative_image_unavailable` | 自定义 `decal.source.maps.*` 或独立遮罩引用的图片不存在、跨账号或不可展示 | 换选可用图片 |
| 404 | `not_found` | `GET /scene-decals/{file}` 文件非法或不在清单；场景或目标物件不存在或跨账号 | 不重试 / 重读场景 |
| 409 | `creative_document_conflict` | `objects` / `object:<id>` / `object:<id>:content` 并发冲突 | 重读后重试 |
| 413 | `creative_size_limit` | 单场景贴花超过 128 个或引用图片超上限 | 精简贴花数量 |
| 503 | `creative_decal_unavailable` | 内置贴花文件未导入对象存储或读取失败 | 视口占位提示，离屏导出报错 |

### 交互规则
- `GET /scene-decals/{file}` 只读幂等（不适用分页与幂等键）；场景贴花命令沿用单事务原子性、`Idempotency-Key` 幂等与全量 `creative_document_content_refs` 收集。

### 调用示例
请求（向机甲模型添加编号彩色贴花并挂接为子级）：
```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 44556677-8899-4aaa-bbbb-ccddeeff0011
Content-Type: application/json
```
```json
{
  "operation_id": "44556677-8899-4aaa-bbbb-ccddeeff0011",
  "client_created_at": "2026-12-14T13:00:00Z",
  "payload": {
    "expected": {"objects": "18"},
    "operations": [
      {
        "op": "add_objects",
        "objects": [
          {
            "id": "sobj_D3cA1_unit04badge01",
            "kind": "decal",
            "name": "04号涂装标识",
            "parent_id": "sobj_M3cH9xQ2pL7vK1rN8wT4b",
            "order": 1,
            "transform": {"position": [0.18, 0.65, 0.25], "rotation": [0, 0, 0, 1], "scale": [0.18, 0.12, 0.05]},
            "visible": true,
            "locked": false,
            "decal": {
              "source": {"builtin": "industrial_unit_04@1"},
              "phase": "before_weathering",
              "opacity": 0.92,
              "tint": "#f0c84b",
              "channels": {"base_color": 1, "normal": 0, "roughness": 0.35, "metalness": 0, "emissive": 0},
              "angle_fade_deg": 75,
              "depth_fade": 0.2,
              "sort_order": 20,
              "target_mode": "parent"
            }
          }
        ]
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "revision": "27",
  "changed_units": ["objects", "object:sobj_D3cA1_unit04badge01", "object:sobj_D3cA1_unit04badge01:content"],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```
失败响应（400，自定义贴花空 `maps`）：
```json
{
  "error": {
    "code": "validation_failed",
    "message": "自定义贴花至少须提供一个通道贴图",
    "details": {"field": "objects[0].decal.source.maps"}
  }
}
```

### 兼容与变更
- 新增只读路由 `GET /api/v1/creative/scene-decals/{file}` 与错误码 `creative_decal_unavailable`；`CreativeSceneObject` 新增 `kind = "decal"` 分支；OpenAPI 更新后执行 `make generate` 同步类型。

---

## data: ADD 高阶 PBR 贴图与体积吸收通道

### 用途与存储角色
- **用途**：补齐 `principled@1` 物理材质的剩余高阶 PBR 参数与贴图通道（体积吸收色、清漆/光泽/各向异性/高光/透射/厚度贴图与第二套 UV `TEXCOORD_1`），并解除外部 GLB 导入对上述扩展贴图与 `TEXCOORD_1` 的静默丢弃。
- **存储与所有权**：沿用 `data: 场景文档`（`object:<id>:content`）、`data: 材质资产`（`material.slot`）与 `backend/internal/creativescene/materials.json`（`principled@1` 参数定义），不新增数据库表、不执行数据库迁移。

### 结构与身份
#### 1. `principled@1` 新增标量/颜色参数（`materials.json` 扩展，存量槽位按默认值解码）
| 参数名 | 类型 | 默认值 | 约束与含义 |
|---|---|---|---|
| `attenuation_color` | string（`#rrggbb`） | `"#ffffff"` | 透射介质的体积吸收颜色（对应 Three.js `attenuationColor` / glTF `KHR_materials_volume`），仅在 `transmission > 0` 时显现 |
| `attenuation_distance` | number 或 null | `null`（等价无穷大，无吸收） | 光线在介质中衰减至 `attenuation_color` 的物理距离（米），非 `null` 时范围 `0.001…1000` |

#### 2. `material_slots.<slot_id>.maps` 扩展贴图键与 `uv_channel`
在既有 6 键（`base_color`、`normal`、`roughness`、`metalness`、`ao`、`emissive`）基础上扩展以下可选键（仅 `preset = "principled@1"` 允许）：
- 标量通道键（接受可选 `channel: "r"|"g"|"b"|"a"`，缺省 `"r"`）：`clearcoat`、`clearcoat_roughness`、`sheen_roughness`、`specular_intensity`、`transmission`、`thickness`；
- 颜色/矢量通道键（不接受 `channel`）：`clearcoat_normal`（切线空间 +Y OpenGL 约定）、`sheen_color`（sRGB）、`specular_color`（sRGB）、`anisotropy`（RG 切线方向 + B 强度，同 glTF `KHR_materials_anisotropy`）；
- **第二套 UV（`TEXCOORD_1`）**：每个贴图条目新增可选 `uv_channel: 0 | 1`（缺省 `0`，为 `0` 时持久化省略）；仅在 `mapping.kind = "uv"` 时生效，若模型未携带 `TEXCOORD_1` 则安全回退 `TEXCOORD_0` 并提示。
- **GPU 自动通道打包**：前端在上传/构建材质时将上述标量扩展图按需打包至最多 2 张线性 RGBA GPU 纹理（严守 Metal ≤ 16 纹理绑定红线，不因配置 6 个标量通道就多占 6 个纹理槽）。

### 访问模式与保证
- **保证方区分**：应用层保证参数范围、通道键白名单、扩展图片可用性（同步纳入 `creative_document_content_refs`、`SaveMaterialToLibrary` 与 `SaveModelToLibrary` + `creativecontent.TextureImageIDs` 的 `creative_content_revision_refs(role='texture')`、以及 `agent.go` 的 `readableImages` / `textureReadableInTx`）及外部 GLB 导入转换保留（同步扩展 `import/convert.ts` 对 `uv1` 应用 `KHR_texture_transform`，并结合 U4 评估 `creativescene/import.go` 单次导入图片上限）；数据库保证账号隔离与引用原子性。
- **渲染指纹与导入兼容**：默认值（`attenuation_color = "#ffffff"`、`attenuation_distance = null`、`uv_channel = 0`、无扩展键）持久化省略，存量场景指纹零变化；外部 GLB 导入不再丢弃上述扩展贴图与 `TEXCOORD_1`（已导入的旧模型修订不回填，重新导入生效）。

### 生命周期与演进
- 无数据库迁移；前后端同版本上线，前向修复。
- 样例（带吸收色的厚绿玻璃 + 清漆贴图与第二套 UV）：
```json
{
  "preset": "principled@1",
  "params": {
    "color": "#ffffff",
    "roughness": 0.08,
    "metalness": 0,
    "transmission": 0.95,
    "ior": 1.52,
    "thickness": 0.12,
    "attenuation_color": "#2f7d57",
    "attenuation_distance": 0.18,
    "clearcoat": 1,
    "clearcoat_roughness": 0.15
  },
  "maps": {
    "clearcoat_roughness": {
      "content_revision_id": "ccrv_aa11bb22-cc33-4dd4-8ee5-ff6677889900",
      "channel": "g",
      "uv_channel": 1
    }
  },
  "mapping": {"kind": "uv", "repeat": [1, 1], "rotation_deg": 0, "normal_strength": 1},
  "alpha_mode": "opaque"
}
```

## api: ADD 高阶 PBR 通道命令与关键帧扩展

### 用途与调用
- **用途**：① 扩展 `update_objects`（`material_slots`）与 `POST /api/v1/creative/assets/from-scene-material` 支持 L5 新增参数与扩展贴图通道；② 扩展 `backend/internal/creativescene/channels.json` 与 `update_objects[].animation` 支持核心材质与做旧层参数随时间线打关键帧。
- **消费者**：3D 场景编辑器材质面板、时间线摄影表（Dope Sheet）、外部 GLB 导入器、导出器与内置/外部 AI 助手。
- **调用与权限**：沿用 `api: 提交场景命令` 与 `api: 场景时间线命令` 的路径、Bearer 鉴权、ADR-001 账号隔离与 `Idempotency-Key` 幂等规范。

### 请求与成功响应
1. **`update_objects[].material_slots` 与 `GET /documents/{id}` 增量**：
   - `maps` 接受新增 10 个扩展通道键及可选 `uv_channel: 0 | 1`；`images` 响应字典自动覆盖全部扩展贴图修订摘要。
2. **材质关键帧通道扩展（`channels.json` + `update_objects[].animation`）**：
   - 仅允许作用于 `kind = "primitive"` 或 `kind = "model_instance"` 物件（并发单元为 `object:<id>:content`），首批开放**不翻转不透明↔半透明渲染队列与 BVH 成员**的安全材质通道（刻意排除会触发 `RenderPolicy.seeThrough` 切换抖动的 `material.<slot_id>.opacity`）：
     - `material.<slot_id>.emissive_intensity`（number，`0…100`，`sample: "number"`）
     - `material.<slot_id>.roughness`（number，`0…1`，`sample: "number"`）
     - `material.<slot_id>.color`（`#rrggbb`，`sample: "color"`）
     - `material.<slot_id>.layer.<layer_id>.opacity`（number，`0…1`，`sample: "number"`，控制做旧/潮湿/积灰层随时间渐进显现）
   - **无歧义路径解析与严格校验**：因外部导出 `slot_id` 允许含 `.`（如 `metal.001`），解析器按固定前缀 `material.` 与已知固定终结后缀（`.emissive_intensity` / `.roughness` / `.color` / `.layer.<layer_id>.opacity`，其中 `layer_id` 仅含 `[a-z0-9_-]` 不含 `.`）逆向精确切分，并规定带层动画通道的 `slot_id` 不可包含 `.layer.`；服务端在 `channels.go` 为新增材质通道实施专用数值/色值范围校验（不依赖 `validateSlots`）。
   - **变更兼容与深拷贝语义**：当 `update_objects` 整表替换 `material_slots`、切换不具备对应参数的预设（如切为无 `emissive_intensity` 的 `emissive@1`）或删除某 `layer_id` 时，若该物件仍存在指向已失效槽位/层的材质动画通道，调用方须在同一次更新经 `animation.clear` 显式清理，否则返回 `400 validation_failed`（与现行 `channels.go` 通道失效语义一致）；Go 与 TS 两端 `EvaluateAt(scene, frame)` 写回求值结果前必须**深拷贝** `MaterialSlots` / `Params` / `Layers` 避免污染原始快照，随后自动进入 `PassLit` 渲染指纹与前端离屏归组键（`clay`/`line` 忽略材质通道）。

### 失败响应
| 状态码 | 错误码 | 触发条件 | 调用方处理 |
|---|---|---|---|
| 400 | `validation_failed` | `attenuation_distance ≤ 0` 或越界；对颜色/法线类扩展图传 `channel`；`uv_channel` 非 `0`/`1`；对非几何物件写入 `material.*` 关键帧通道；关键帧数值越界；替换槽位/切预设/删层后遗留不兼容材质通道未通过 `animation.clear` 清理 | 按 `details.field` 修正或附带 `animation.clear` |
| 400 | `creative_image_unavailable` | 扩展贴图引用的图片不存在、跨账号或不可展示 | 换选可用图片 |
| 409 | `creative_document_conflict` | `object:<id>:content` 并发冲突 | 重读后重试 |
| 413 | `creative_size_limit` | 场景关键帧总数超 `20000` 或引用图片超上限 | 精简关键帧或贴图 |

### 交互规则
- 沿用通用文档命令单事务原子性、`Idempotency-Key` 幂等与 `patterns: 关键帧求值`（无关键帧时省略，零旧图指纹漂移）；不适用分页与异步。

### 调用示例
请求（按现行 `animation.set` 的 `keyWrite[]` 数组格式，为磨损层透明度打 0→0.85 渐进旧化关键帧）：
```http
POST /api/v1/creative/documents/cwdoc_7b1d6c1e-2f0a-4c55-9a0e-3c1f5e2a9b10/commands
Authorization: Bearer <token>
Idempotency-Key: 55667788-99aa-4bbb-cccc-ddeeff001122
Content-Type: application/json
```
```json
{
  "operation_id": "55667788-99aa-4bbb-cccc-ddeeff001122",
  "client_created_at": "2026-12-14T14:00:00Z",
  "payload": {
    "expected": {"object:sobj_M3cH9xQ2pL7vK1rN8wT4b:content": "7"},
    "operations": [
      {
        "op": "update_objects",
        "updates": [
          {
            "object_id": "sobj_M3cH9xQ2pL7vK1rN8wT4b",
            "animation": {
              "set": [
                {"path": "material.armor.layer.crevice_rust.opacity", "frame": 0, "value": 0, "interp": "linear"},
                {"path": "material.armor.layer.crevice_rust.opacity", "frame": 60, "value": 0.85, "interp": "ease_in_out"}
              ]
            }
          }
        ]
      }
    ]
  }
}
```
成功响应（200）：
```json
{
  "revision": "28",
  "changed_units": ["object:sobj_M3cH9xQ2pL7vK1rN8wT4b:content"],
  "annotated_units": [],
  "removed_units": [],
  "reset_required": false
}
```
失败响应（400，对法线扩展图误传 `channel`）：
```json
{
  "error": {
    "code": "validation_failed",
    "message": "clearcoat_normal 贴图不支持 channel 字段",
    "details": {"field": "updates[0].material_slots.armor.maps.clearcoat_normal.channel"}
  }
}
```

### 兼容与变更
- 严格向后兼容增量扩展；OpenAPI 更新 `CreativeSceneMaterialSlot` 与 `channels.json` 后执行 `make generate` 同步类型。
