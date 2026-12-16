# L1 实施清单

2026-12-16 已完成 1.1 至 5.3，共 14 项。6.1 的本机验收证据见[开发与验证记录](progress.md)。按 Owner 决定保留未提交改动，主检出合并门禁留到合入时运行。

## 1. 服务端接受 HDRI 天空

- [x] 1.1 先在 `fingerprint_internal_test.go`、`model_test.go` 固定存量锚定指纹、`{"kind":"hdri","hdri":"studio@1"}` 夹具和规范化前后指纹相等的用例。然后在 `model.go:Sky` 增加 6 个字段，`validateEnvironment` 实现二选一、范围和互斥校验，`sky.go` 实现 `normalizeHDRISky` 和默认值常量。完成判据：越界与混写返回带 `details.field` 的 400；默认值不进快照，也不进指纹；存量锚定测试不变。
- [x] 1.2 本任务的数据库用例需要 `hdri` 种类，先落 2.2 中的迁移 `0091_creative_hdri`。先写跨账号、非 hdri 种类、未就绪修订和历史恢复的用例。然后在 `hdris.go` 实现 `ErrHDRIUnavailable`、`readHDRIs`，在 `sky.go` 实现 `hdriRefs`，并接入 `model.go` 引用集合、`ops.go` 的 `set_environment`、`restore.go:restoreUnits`、`view.go:completedScene`/`referencedView`。完成判据：引用正确写入 `creative_document_content_refs`；读取响应补齐默认值，并返回 `hdris`（没有账号 HDRI 时为 `{}`）；不可用修订返回 `creative_hdri_unavailable`。

## 2. 账号上传与内置 HDRI 库

- [x] 2.1 在 `creativemedia/hdr` 先放 RGBE 与 EXR 小样本：覆盖 NONE、RLE、ZIPS、ZIP 四种压缩，HALF 和 FLOAT 两种通道类型，以及 three 解出的参照值。再实现 `rgbe.go`、`exr.go`、`stats.go`、`preview.go`，包括头部预检、限长解压、流式统计和 512×256 预览。完成判据：与参照逐像素一致；PIZ、tiled、XYZE、超尺寸、宽高比越界、NaN 全部拒绝；`FuzzDecodeEXR`、`FuzzDecodeRGBE` 各跑 60 s 无崩溃、无超限分配。
- [x] 2.2 新增迁移 `0091_creative_hdri`（down 在已有 `hdri` 行时拒绝）。接通 `verify.go` 嗅探与分派、`service.go` 的限额、目标、MIME 和 `input_space`，`worker.go` 写修订载荷与 display，`gc.go` 白名单，`creativelibrary/list.go:assetKinds`，`graph_commands.go` 拒绝通用入口。同步更新 OpenAPI 并执行 `make generate`。完成判据：上传端到端用例能看到 `metadata`、`declared`、`assumed` 三种色彩解释来源，伪装文件和超限文件被拒绝，GC 能回收无人持有的修订，迁移 up/down 用例通过。
- [x] 2.3 照搬贴图库模式，实现 `builtin_hdris.go`（目录、对象存储、全局唯一 ID）、`httpapi/creative_scene_hdris.go`（GET/HEAD、ETag、304、404、503）、`creativectl hdris import|check`、`SCENE_HDRI_LOCAL_ROOT`、启动检查、compose 卷、Dockerfile、预检脚本、`Makefile` 生成与检查，以及 `docs/dev/scene-hdri-library.md`；`set_environment` 检查内置 ID 是否在 `hdris.json` 中。先用测试夹具目录验证。完成判据：handler 与 CLI 单测通过；`make generate-check` 零漂移；缺文件时 `check` 退出码为 3。
- [x] 2.4 列出首批 6–8 张 CC0 全景的条目、文件名、来源和大小，经 Owner 确认后再下载。用中灰球标定 `ev_offset`，标注 `input_space`。用 `render-hdri-thumbnails.mjs` 生成缩略图，写入 `hdris.json`，本机执行 `creativectl hdris import`。完成判据：清单通过启动校验，五个品类都有条目，本机路由能取到全部文件。

## 3. 视口与导出渲染 HDRI

- [x] 3.1 先写最小用例，验证 three r186 WebGPU 与 WebGL2 下 `environmentRotation`、`backgroundRotation` 对节点材质是否生效，结论记入 design 未决事项 1。然后实现 `world/hdri.ts`（加载、半精度钳制、视口降采样、PMREM、最亮方向、LRU 释放），以及 `render/sky.ts`、`Lighting.tsx` 的 hdri 分支和背景球。完成判据：单测覆盖钳制、降采样和方向；视口能显示内置 HDRI，旋转、强度、背景显隐与模糊都生效；加载失败时显示暗灰占位和提示。
- [x] 3.2 打通 `render/trace/tables.ts`、`checks.ts` 的环境旋转与强度，`sceneRenderer.ts` 透明背景下排除背景球，`host/render.ts` 导出前等待原分辨率加载、不可用时报错。完成判据：E2E 中透明导出空天空 alpha 为 0 且反射保留；8 盏投影灯时阴影配额全归灯光；屏幕外反射与视口的旋转方向一致。
- [x] 3.3 在 `editing.ts:withSkyKind`、`EnvironmentPanel.tsx`、新增的 `HdriFields.tsx` 中接通内置/账号选择、参数、输入空间提示和「按最亮方向放置平行光」。资产库支持 `hdri` 筛选，上传接受 `.hdr`/`.exr`。完成判据：E2E 覆盖上传、选用、调参、放置平行光和撤销；配额已满时平行光不开投影并给出提示。
- [x] 3.4 实现 `state/inspectLighting.ts` 与 `Viewport.tsx` 覆盖层。实测 8K 全景下 4K/8K 导出的显存峰值，与原图重投影比较质量，并在本机 Metal 跑满载场景、WebGL2 跑对照一组。完成判据：退出、取消、切换文档三种方式都能还原，修订号与指纹不变；SSIM 不低于 0.98（或附 Owner 看图结论）；记录显存峰值与处理办法。

## 4. 助手使用 HDRI

- [x] 4.1 先写工具用例：删除 `agent.go` 对 hdri 的拒绝，改为检查内置 ID 是否存在；`builtinSearch` 和 `readBuiltinAsset` 支持 hdri，返回可写入的 `sky` 片段和缩略图；更新 `scene_tools.go`、`asset_tool_info.go` 的说明。完成判据：助手能从检索走到写入，场景切换成功；未知 ID 被拒绝并列出可用 ID；`search_assets(source="account", kind="hdri")` 可用。

## 5. 工业硬表面材质

- [x] 5.1 先在 `materials_internal_test.go` 锁定既有 44 个条目，更新 `creative-assets-builtin.test.ts` 的品类清单。然后让 `materialSpec` 支持可选 `tags`（含上限校验），`materials.json` 追加 4 个品类，`BuiltinMaterials` 按 tags 匹配。完成判据：既有条目不变；关键词 `brushed` 和中文标签都能检出测试条目；`make generate-check` 零漂移。
- [x] 5.2 列出拉丝铝、喷漆钢、黑色工程塑料、橡胶四套 CC0 素材的来源和大小，经 Owner 确认后再下载。写入条目，填写 `size_m`、方向说明与 `tags`，生成缩略图并导入。交 Owner 按样片 01、02 实机盲评。完成判据：Owner 给出通过结论，或者给出需修正项并修正后通过。
- [x] 5.3 盲评通过后，同样先列清单确认，再扩到合计不少于 20 套。覆盖阳极氧化、喷砂枪铁、铸铁、镀锌钢、防滑钢板、铜和黄铜、烤漆、工程塑料、橡胶、碳纤维、凯夫拉。完成判据：目录校验、缩略图齐备、`generate-check` 零漂移；每个新品类至少 2 套。

## 6. 交付验收

- [ ] 6.1 对照 proposal 的验收条目逐项留证据，包括 `specs.md` 中的场景、存量场景三种导出指纹不变、上线顺序演练（迁移 → worker → import → 后端 → 前端）。在主检出 `git merge --no-commit` 后跑 `make check-merge`。未测环境逐项标明。
