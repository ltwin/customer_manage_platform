---
risk:
  factors:
    - trust-boundary
    - concurrency
    - broad-impact
behavior: changed
reads:
  - creative/scene
  - creative/library
decisionsPending: false
---
# 本次交付

## Why

M1（`scene-hierarchy-and-merge`）是已批准 Epic `scene-assembly-and-grouping`（待随本批确认升至基线 v2，详见父 Epic 3 处契约精度修补）的首个串行子项，无数据库迁移，先解决两件互相咬合的 3D 场景基础问题，使摄影师在 M1 合入后即可将多零件拼装物原地合烘为单模型并存入资产库：

1. **理顺场景层级与编组语义**：打破当前「只有 `group` 能作为父节点」的人为限制（如杯子不能挂到桌子上），统一级联显隐（修复隐藏组不隐藏子物件与阴影预算口径分裂）与级联锁定语义，补齐大纲任意父级拖拽、视口直接选零件与向上选父级快捷键。
2. **交付场景多模型原地合并（Join）**：在不引入新资产类型和数据库迁移的前提下，提供浏览器端静态几何合烘（`generator.language = "merged"`）与单次触达 `objects` 单元的原子替换命令（`replace_objects`），支持 `Cmd+Z` / `Cmd+Shift+Z` 一步对称撤销重做，合并产物无缝走现有单模型「存入资产库」。

## What Changes

按 Epic `roadmap.md` 与已绑定的交付映射，本子项交付以下内容（共享领域、架构、数据与 API 契约正文见父 Epic `design.md` 与 `contracts.md`，本子项不复制）：

1. **任意父子层级、级联显隐与级联锁定（前后端 + 助手）**：
   - 后端放开 `validateTree`、`reparent_objects`、`add_objects`、`restore_units`、`jobs.go` 及助手 `edit_scene` / `write_model` 的 `parent_id` 限制，允许指向同一快照内任意无环对象；`remove_objects` 对任意父节点统一连删整棵子树。
   - 后端 `Fingerprint(s, cameraID, pass)` 增强：对作为 `p.Objects` 中任一对象祖先的非几何父节点保留结构字段（`{ID, Kind, ParentID, Transform, Visible}`）参与哈希，并对非当前摄像机对象在 `o.Visible && !shownIn(o.ID)` 时写入有效 `Visible = false`（隐藏祖先不阻断通过 `cameraID` 渲染），确保不含非 `group` 父级和异常隐藏组的存量场景指纹字节级不变。
   - 前端将 `shownIn(objects)` 统一为渲染（`SceneObjects` 外层 `<group visible={o.visible}>`）、视口拾取/框选/吸附/自动取景/对焦与姿态拖放拾取/取景包围盒（`Viewport`、`render/pieces.ts`、`input/selection.ts`、`host/framing.ts`、`SceneEditor`）、软阴影判定（`render/engines.ts`）、摆姿/面编辑守卫与大纲继承隐藏态的唯一口径，且 `Shift+H`（隐藏未选）自动保护所选物件的全部祖先不被连带隐藏；同步落地对称的 `lockedIn(objects)` 级联锁定语义（覆盖视口拾取/框选/tweak 拖动/变换/高度输入/面编辑/姿态模式/`Shift+D`/`Shift+H` 与大纲继承锁定态）；大纲放开拖拽放入任意物件，右键「设置父级」放开非 `group` 活动物件，新增 `[` 向上选父级快捷键（`select-parent`），并在 `rebaseReparent`/`refitReparent` 补充并发防环校验。
2. **静态合并模型形态与原子替换命令（OpenAPI + 后端 + 助手读取）**：
   - OpenAPI 保持 `CreativeModelGeneratorInput`（代码模型专属输入对象）不变，在 `CreativeModelGenerator`、`CreativeModelPayload.generator` 与 `CreativeSceneCommitModel.generator` 的 `oneOf` 新增 `CreativeModelMergedGenerator`（`language: "merged"`），新增可选 `CreativeModelMerge`（`{source_count}`）以及 `CreativeSceneReplaceObjects` 接入 `CreativeSceneOperation`；运行 `make generate` 提交 `backend/internal/platform/httpapi/api.gen.go` 与 `frontend/src/api/schema.d.ts`。
   - 后端 `creativescene` 新增 `Generator.Merged()` / `Static()` 统一替换 `.Imported()` 硬编码分支；`commitModelOp` 在 `decodeOp` 阶段按 `language` 严格分派解码（`merged` 仅允许 `{"language","mount"}` 两键、禁止 `base_content_id` 与代码字段、拒绝带 `skeleton` GLB、校验 `merge.source_count ∈ [2, 2000]`）；`models.go:modelView`/`modelViews()`、`deriveModelOp` 与 `SaveModelToLibrary` 均透传/保留 `generator` 与 `merge`；助手 `write_model` 在 `base_content_revision_id` 与 `target.replace`（`jobs.go:replaceTarget`）两处均拒绝合并模型，`read_scene` 与 `creativecontent.ModelFactsOf`/`Brief()` 初始化空参数 map 并输出 `merged: true` 及可选 `source_count`。
   - 后端新增原子命令 `replace_objects`（`{add_objects, remove_object_ids, moves?}`，`moves` 允许 0 项）：单批仅触达 `objects` 一次，强制 `add_objects`、`remove_object_ids`、`moves` 两两不相交且新 ID 不与批前任意存量对象冲突（防 `ErrTypeContract`），在 `decodeOp` 复用 `add_objects` 完整校验与 `writeSlots` 贴图补全，不隐式级联删除未列出的后代，完整接入 `opImageUses`、`verifyExisting`、`checkFocusTargets`、`pose.go:conflictField` 与 `opsNotForTheAssistant`。
3. **场景多模型原地合并与对称撤销重做（前端）**：
   - 新增前端 `merge/` 纯模块：选区展开（选中 `group` 递归展开、选中非 `group` 仅含自身）、前置拦截（< 2 件几何、骨骼蒙皮/内置素体、灯光/相机/体积、隐藏/锁定对象、源物件或幸存子物件带关键帧动画、幸存子物件重挂正交无剪切与缩放越界校验）、`session.baseline` 冻结异步防覆盖与失败暂存清理、相对变换与负行列式 `flipWinding` 烘焙、顶点属性解归一化（防归一化 `COLOR_0` 过曝）、基础体与模型面分配 `origin`/`manifestHints` 继承、有/无显式材质分档判等合并与 ≤ 64 字符防撞消歧、仅非空字符串写入 `material.userData.hint`（防 `inspect` 拒 `null`）、默认包围盒底面中心原点（可选沿用活动物件原点）、`GLTFExporter` + `sandbox/inspect` 全预算预检与 256×256 材质缩略图渲染。
   - 新增 `⌘J` / `Ctrl+J` 快捷键与物件右键「合并模型…」入口及轻量合并弹框；在 `state/apply.ts`、`intents.ts`（含 `mapModelIDs` 映射 `intent.inverse`）、`sync.ts`（含仅 `objects` 409 自动 `rebaseReplace` 与非 `objects` 冲突/回收站 `reapply` 转 `invalid` 不静默丢弃）、`undo.ts` 完整接入一步对称 `Cmd+Z` / `Cmd+Shift+Z`；在 `models/generator.ts`、`SceneEditor.tsx`、`Properties.tsx`、`saveModel.ts` 与 `creative-canvas/viewer/modelInfo.ts`（驱动 `AssetInfoPanel` / `AssetInspector`）补齐合并模型来源展示与无代码守卫。

> **契约交付映射**：`delivers: ["glossary:编组与父子层级", "data:场景任意父子层级与合并模型", "api:场景原子替换与合并模型命令"]`。结案合入项目真值时，同步修订 `.lti/contracts/data.md`（`objects[].parent_id` 与体积物件父级限制旧句）和 `.lti/contracts/api.md`（`reparent_objects` 父级限制旧句）。

## Acceptance Criteria

对应 Epic `proposal.md` 的 AC-1、AC-2、AC-3、AC-4：

- **M1-AC1（任意父子、编组与级联显隐/锁定）**：**WHEN** 摄影师或助手把基础体/模型/灯光/体积/摄像机通过 `Ctrl+P`、大纲拖拽或 `edit_scene` 挂到任意非 `group` 物件下（如杯子挂桌子、道具挂相机），**THEN** 父级变换带动子树联动，成环挂接被拒绝；隐藏父节点时整棵子树同步从视口渲染、拾取、框选、吸附、自动取景、姿态拖放拾取、阴影预算、软阴影判定、摆姿/面编辑与导出中隐藏（通过该摄像机视角观看/导出不受阻断，按 `Shift+H` 不误隐所选物件的祖先）；锁定父节点时整棵子树在视口不可拾取、不可变换/拖动/面编辑/姿态模式/复制，大纲呈现继承锁定态；删除任意父节点时连同整棵子树一并删除；视口单击直接选中零件，按 `[` 向上选中父级（允许选中隐藏/锁定父级以便恢复）。
- **M1-AC2（渲染指纹零误报与非几何父节点准确失效）**：**WHEN** 存量场景不含非 `group` 父节点且不含「隐藏父节点下藏可见子物件」（含摄像机自身位于隐藏组下场景），**THEN** `Fingerprint` 输出与改造前字节级一致，不触发误报过时；**WHEN** 道具或被景深对焦引用的空组挂在非当前摄像机或灯光下并移动/隐藏该父节点，**THEN** `clay` / `line` / `lit` 导出图指纹均发生变化并准确标记过时。
- **M1-AC3（多模型原地合并、单模型入库与对称撤回重做）**：**WHEN** 摄影师选中 ≥ 2 个可合并几何物件（或只含 ≥ 2 个可合并几何体的编组）执行「合并模型」（默认底面中心或可选活动物件原点），**THEN** 原物件经单批 `commit_model(merged)` + `replace_objects` 原地替换为 1 个静态 `model_instance`（单修订），保留各材质槽与面级分配外观，刷新场景后属性栏仍标注「合并的模型（N 件）」，可继续换材质、做面级分配并经现有「存入资产库」入库（查看浮窗与资产检查器同步显示来源件数），且未参与合并的幸存子物件（如挂在被合并模型上的灯光）保持世界位置重挂到合并模型下；**WHEN** 紧接着按 `Cmd+Z` 再按 `Cmd+Shift+Z`，**THEN** 一步无损还原为合并前全部分散物件与层级，重做一步恢复合并结果且无需重新烘焙上传。
- **M1-AC4（合并前置拦截、异步并发冻结与安全边界）**：**WHEN** 选区含 < 2 件几何、骨骼蒙皮角色/内置素体、灯光/相机/体积、隐藏/锁定物件、源物件或幸存子物件含关键帧动画，或幸存子物件重挂会触发剪切/缩放越界，**THEN** 烘焙前直接阻止并提示具体物件与原因；**WHEN** 烘焙/上传异步窗口内另一端修改了任一源物件或幸存子物件，**THEN** `session.baseline` 冻结的版本触发服务端 409，编辑器提示「参与合并的物件刚被修改，请重新合并」并清理暂存上传与本地占位符，绝不静默覆盖或盲目重放过期 GLB；**WHEN** `replace_objects` 遗漏幸存子物件 `moves`、复用已有对象 ID、携带跨账号贴图/模型、或由助手 `edit_scene` 调用，**THEN** 服务端一律拒绝。

## Impact

- **后端**：`backend/internal/creativescene/`、`backend/internal/creativecontent/`、`backend/internal/creativeagent/`、`api/openapi.yaml`、`backend/internal/platform/httpapi/api.gen.go`。
- **前端**：`frontend/src/api/schema.d.ts`、`frontend/src/creative-scene/`（含新建 `merge/` 纯模块）、`frontend/src/creative-canvas/viewer/modelInfo.ts`。
- **契约与规格**：交付 Epic 3 条 `ADD` 契约（含随批确认的 3 处精度修补），更新 `.lti/specs/creative/scene/spec.md`（`MODIFY 手动编组`、`ADD 合并多模型为单个模型`），结案时同步修订 `.lti/contracts/data.md` 与 `api.md` 中的旧父级限制句。
- **无影响**：不新增/修改数据库表与迁移；不修改 `creative-worker`、2D 画布节点或 `creativelibrary` 资产种类（`assembly` 留给 M2）。

## Risk Notes

- **渲染指纹回归风险**：非几何父节点保留逻辑若误把无后代相机/灯光编入哈希，或覆写当前 `cameraID` 的 `Visible`，会导致存量场景误报「场景已更新」。通过「仅保留 `p.Objects` 对象的祖先结构字段 + 排除当前 `cameraID` 可见性覆写」及存量快照字节级单测兜底。
- **异步烘焙并发与状态机一致性**：通过烘焙前 `session.baseline` 冻结 + 失败/中止清理暂存与 placeholder + `mapModelIDs` 覆盖 `intent.inverse` + `sync.ts:conflict`/`reapply` 拦截非 `objects` 冲突杜绝静默覆盖、占位符泄漏与静默丢弃。
- **待 Owner 随本批一并确认的决定**：① 父 Epic 的 3 处契约精度修补升至基线 v2（OpenAPI `CreativeModelGeneratorInput` 保持纯对象不变、`replace_objects` 禁复用批前任意存量 ID、`Fingerprint` 排除 `cameraID`）；② `locked` 与 `visible` 对称级联规则（含 `Shift+D` 遇锁拦截、大纲层级组织不拦截的边界）；③ `[`（选中父级）与 `⌘J`/`Ctrl+J`（合并模型 + 轻量原点弹框）交互。
