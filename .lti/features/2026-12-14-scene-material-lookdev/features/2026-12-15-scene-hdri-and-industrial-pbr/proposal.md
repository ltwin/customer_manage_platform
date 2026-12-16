---
risk:
  factors: [trust-boundary, data-migration, perf-sensitive, broad-impact]
behavior: changed
reads: [creative/scene, creative/library, creative/documents, creative/agent-run]
decisionsPending: false
---
# L1 HDRI 环境与工业硬表面 PBR 材质库

## Why

摄影师给道具做 LookDev 的第一步，是在可信的光里看清新品材料：拉丝铝、喷漆钢、黑色工程塑料和橡胶在不做旧时就要分得出来，换光后底色不变。现在场景只有物理天空、程序天空和纯色背景，没有棚拍柔光那种大面积高动态反射；内置材质也只有 24 套，金属以外的硬表面几乎没有。

本项是 `scene-material-lookdev` 批准基线 v1 的 L1，承接 Epic AC-1，以及器材箱样片 01（白模与新品）、02（换光）和 06（透明叠底，不含人片遮挡）。它吸收了已放弃的 `scene-hdri` 草稿，对应版本规划 `scene-cinematic-cg` 里程碑 `m1-lookdev-and-modeling` 中 CG-03 的「新品控光与辨材」。L1 与 L0a/L0b 并行，不依赖它们。

## What Changes

1. **HDRI 天空**。`sky.kind = "hdri"` 正式可用，来源二选一：内置 `hdris.json` 条目，或本账号上传归档的 `hdri` 内容修订。支持旋转、强度、背景显隐、背景模糊和纯色背景。可选参数取默认值时，持久化和指纹都省略，存量场景与锚定测试零漂移。背景在模糊为零时直采等距圆柱原图，IBL 用钳制到 60000 的 PMREM。天空不占 8 张人工灯阴影配额；透明背景导出时空天空 `alpha = 0`，反射保留。
2. **内置 HDRI 库**。首批 6–8 张精选 CC0 全景，覆盖棚拍、室内、室外、夜景、工业五类，按中灰球预标定 `ev_offset`。配套 `creativectl hdris import/check`、`GET /api/v1/creative/scene-hdris/{file}` 和 512×256 色调映射缩略图。
3. **账号上传 HDRI**。`.hdr`、`.exr` 走既有 `creative_uploads`，`declared_kind = "hdri"`、`target.kind = "asset"`，直接归档为个人资产。worker 做魔数嗅探、头部尺寸预检、纯 Go 解码、有限值检查、色彩解释和预览生成；EXR 只收无压缩、RLE、ZIPS、ZIP。四张表的 `kind` CHECK 扩展 `'hdri'`，GC 和引用收集同步覆盖。
4. **环境面板与检查灯光**。环境面板新增 HDRI 选择、参数和输入空间提示。新增「按 HDRI 最亮方向放置平行光」辅助操作，生成的是普通平行光。临时检查灯光只存在视图里，退出、取消或切换文档时恢复，不写场景、不改指纹。
5. **工业硬表面材质**。`materials.json` 增加 `paint`、`plastic`、`rubber`、`composite` 四个品类和可选 `tags`。先交付拉丝铝、喷漆钢、黑色工程塑料、橡胶四套新品基准，按样片 01、02 验收通过后扩到合计不少于 20 套。
6. **助手与资产库**。`search_assets`、`read_asset` 支持 `kind: "hdri"` 并返回可直接写入的 `sky` 片段；内置材质检索按 `tags` 匹配。`set_environment` 解除对 `hdri` 的临时拒绝。

本项通过 `lti epic bind --deliver` 完整交付 `glossary: HDRI 环境贴图`、`data: HDRI 环境配置与内置库`、`data: 工业硬表面内置材质扩展` 和 `api: 读取内置 HDRI 与环境上传`。单场景 64 张图片上限和导入上限（U4）本项不调整：内置 HDRI 与内置材质都不计入该配额，等 L0a 拿到字节预算后在 L4/L5 前复核。

## Acceptance Criteria

- **WHEN** 在同一白模上依次换拉丝铝、喷漆钢、黑色工程塑料和橡胶，固定机位，分别在棚拍柔光、侧逆硬光和目标灯光下扫光，**THEN** 不加做旧也能辨材；平面反射平顺，倒角亮带连续，拉丝方向跟着零件；换光不改底色。
- **WHEN** 内置 HDRI 和上传 HDRI 各走一轮，**THEN** 面板和助手回执能看到输入空间以及它来自文件标记、摄影师声明还是默认假设；旋转、强度、背景显隐、模糊和纯色背景在视口、`lit` 导出和受支持的反射路径中一致。
- **WHEN** 背景模糊为零，导出 4K 和 8K，**THEN** 背景相对同机位原图重投影没有额外降质。
- **WHEN** 开启透明背景导出，叠到黑、白、灰底和一张实拍外景上，**THEN** 空天空 `alpha = 0`，物体反射保留，不露黑边、亮边或底色。
- **WHEN** 场景使用 HDRI 并布置 8 盏投影灯，**THEN** 8 张阴影配额全部归灯光，天空不占配额。
- **WHEN** 进入检查灯光，然后退出、取消或切换文档，**THEN** 镜头的环境、灯光、曝光和后处理全部还原，场景修订和渲染指纹不变。
- **WHEN** 点击「按 HDRI 最亮方向放置平行光」，**THEN** 生成一盏普通平行光，占常规阴影配额，可撤销。
- **WHEN** 上传非 HDR/EXR、PIZ/DWAA 压缩的 EXR、超 64 MiB 或超 8192×4096 的文件、含 NaN/Inf 的文件，或宽高比超出 1.5–2.5，**THEN** 明确拒绝并提示原因；跨账号引用 `content_revision_id` 返回 `creative_hdri_unavailable`。
- **WHEN** 存量场景（不含 HDRI、不用新材质）升级后重新打开并导出，**THEN** `lit`、`clay`、`line` 渲染指纹逐字节一致，`{"kind":"hdri","hdri":"studio@1"}` 锚定测试不变。
- **WHEN** 助手调用 `search_assets(source="builtin", kind="hdri")` 并把返回的 `sky` 片段写入 `set_environment`，**THEN** 场景成功切换到该 HDRI；材质按中英文 `tags` 能检出新增工业材质。
- **WHEN** 四套新品基准通过样片 01、02 的 Owner 实机盲评，**THEN** 再扩到合计不少于 20 套，`make generate-check` 零漂移，既有 24 套条目 ID、贴图和默认值不变。

## Impact

- 后端：`backend/internal/creativescene`（天空模型、指纹、读取层、`hdris.json`、`materials.json`、`set_environment`、助手工具）、`creativemedia`（魔数嗅探、GC 白名单）、`cmd/creative-worker`（HDR/EXR 解码与预览）、`creativelibrary`（`assetKinds`）、`creativecanvas`（拒绝通用入口采纳 `hdri`）、`cmd/creativectl`、迁移、OpenAPI 与生成物。
- 前端：`frontend/src/creative-scene/world/hdri.ts`、天空与渲染管线、环境面板、检查灯光、资产库筛选、材质目录生成物。
- 契约：交付上述四条 Epic 契约，不改 `scene-render-quality` 持有的 `MODIFY` 条目。
- 运维：上线顺序为迁移、worker 与 GC、`creativectl hdris import` 和 `creativectl textures import`，最后后端 API 与前端；已有 `'hdri'` 行时迁移只能前向修复。

## Risk Notes

- **不可信上传解码**：HDR/EXR 由纯 Go 自实现最小解码器处理，解压前按头部声明核对尺寸和字节上限，防解压炸弹；用模糊测试覆盖畸形头部和截断数据。
- **CC0 素材下载**：内置 HDRI 和工业贴图要从 Poly Haven 等 CC0 站点取原件。实施到该任务时先列出文件名、来源和大小，经 Owner 确认后再下载。
- **Metal 16 纹理**：HDRI 只增加环境贴图和背景贴图，追踪层沿用既有环境采样，不新增绑定；每次合入在本机 Metal 真机补跑满载场景。
- **指纹零漂移**：默认值省略规则和锚定测试先写，再改编码。
