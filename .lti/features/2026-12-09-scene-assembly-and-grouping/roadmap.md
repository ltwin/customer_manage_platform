# Roadmap

## 子项

本 Epic 采用串行推进（`policy: serial`），按可验证的用户成果拆分为 **2 个子项**。批 1 无需数据库迁移，先把场景树层级语义理顺并交付多模型原地合并（交付后摄影师即可把拼装模型合烘为单个模型存入资产库）；批 2 在稳定层级基座之上引入数据库迁移，完整交付组合资产（`assembly`）的收藏、多引用 GC、预览、解包放置与 AI 助手闭环。

| # | 子项 ID | 本批成立的场景 | 消除的关键不确定性 | 依赖 | 交付契约（对应 `contracts.md`） |
|---|---|---|---|---|---|
| M1 | `scene-hierarchy-and-merge` | ① 摄影师与助手可把任意场景物件设为另一物件的子级（如杯子挂桌子、道具挂相机），隐藏父节点统一级联隐藏整棵子树，删除父节点连删子树，视口单击直接选具体零件并支持向上选父级；② 摄影师在场景内选中多个基础体/非蒙皮模型（或几何编组）原地一键合并成单个静态 `model_instance`，保留各材质槽，支持 `Cmd+Z` 一步撤回（幸存子物件不丢失），合并后直接走现有入口存入资产库 | ① 放开非 `group` 父节点与级联隐藏后，既有导出图渲染指纹是否零误报、非几何父节点变更是否准确标过时；② 浏览器端 `GLTFExporter` 合并多基础体/模型（含三平面/UV/面分配）的槽位消歧、法线/变换烘培与 `commit_model` + `replace_objects` 原子撤回闭环是否稳定 | 无（Epic 激活后即可启动） | `glossary: ADD 编组与父子层级`、`data: ADD 场景任意父子层级与合并模型`、`api: ADD 场景原子替换与合并模型命令` |
| M2 | `scene-assembly-library` | 摄影师在场景中选中编组或多选物件（可混含几何、编组、内置素体、灯光、体积、摄像机）存为独立「组合（`assembly`）」资产；在资产库和场景底部「组合」页签浏览缩略图与 3D 预览；点击或拖入新场景按包围盒底面吸附并自动解包为根 `group` + 完整子树且可独立修改（满足 I7）；来源场景彻底删除并经多轮 GC 后组合资产及内部模型/贴图仍完好；内置助手可通过 `search_assets` / `read_asset` / `edit_scene(place_assembly)` 发现、读取并一键放置组合资产，外部 MCP 同步支持只读 `search_assets` / `read_asset` | ① `creative_content_revision_refs` 同时持有 `assembly_model` 与 `texture` 时的墓碑引用清理、最多 3 轮 GC 回收，以及持锁 `isLibraryOwned` 并发分叉隔离；② 组合资产列表裁剪（不膨胀载荷）与查看浮窗懒加载 3D 预览边界（不把 three.js 拉进画布/资产库主包）；③ 内置助手 `place_assembly` 服务端展开的权限回调、管线顺序与单场景物件/模型/贴图上限兜底 | M1 已结案并合回 `develop` | `glossary: ADD 组合资产`、`architecture: ADD 组合资产与多引用持有`、`data: ADD 组合资产`、`api: ADD 组合存入资产库`、`api: ADD 助手组合资产读取与放置` |

### 验收责任与契约同步清单

- **M1 验收**：覆盖 AC-1、AC-2、AC-3、AC-4；由子项局部验证（Go 单元测试/集成测试、渲染指纹兼容回归测试、前端合并纯函数与撤销重做/冲突 rebase 单测、mock e2e）及 Owner 验收后合回 `develop`。**M1 结案合入项目真值时，同步修订 `.lti/contracts/data.md`（`objects[].parent_id` 与体积物件父级限制旧句）与 `.lti/contracts/api.md`（`reparent_objects` 父级限制旧句），避免与新增 `ADD` 契约自相矛盾。**
- **M2 验收**：覆盖 AC-5、AC-6、AC-7、AC-8；包含数据库迁移升级/回滚测试、持锁 `isLibraryOwned` 并发测试、GC 守卫与 3 轮回收集成测试、OpenAPI 漂移检查（`make generate-check`）、资产库与场景 e2e（含列表载荷不带 `objects` 与 three.js 懒加载断言）、内置助手 `search_assets`/`read_asset`/`place_assembly` 与外部 MCP 只读集成及上下文预算回归测试，经 Owner 验收后合回 `develop`。**M2 结案合入项目真值时，同步检查并更新 `.lti/contracts/data.md` 中 `creative_content_revision_refs` 角色列举说明。**
- **Epic 整体验收**：M1 与 M2 均结案并集成到主干后，按 `proposal.md` 的 AC-1…AC-8 核对组合效果，并在 `lti epic verify` 后由 Owner 执行最终接受（`lti epic accept`）。

### 远期（不在本 Epic）

- 保持外链热更新的组合实例（Linked Prefab / Collection Instance 覆盖）。
- 独立于变换树的无变换显示层 / Collection 管理系统。
- 基于 CSG 布尔运算的拓扑融合成体工具。
