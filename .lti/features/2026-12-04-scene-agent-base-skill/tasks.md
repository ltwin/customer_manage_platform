# Tasks

## 1. 契约与 OpenAPI 生成物

- [x] 1.1 在 `api/openapi.yaml` 新增共享 `CreativeSceneRenderCapability` schema 并向后兼容扩展 `scene_context.render_capability` 与 `CreativeSceneJobCompletePayload.{render,export}.render_capability`，执行 `make generate` 同步 `backend/internal/platform/httpapi/api.gen.go` 与 `frontend/src/api/schema.d.ts`，`make generate-check` 通过

## 2. 后端 `creativescene`（值对象、体积读回与任务回执）

- [x] 2.1 新增 `backend/internal/creativescene/render_capability.go` 与 `render_capability_test.go`：实现 `RenderCapability`/`WorldTraceState`、`DecodeRenderCapabilityStrict`（精确键名白名单、拒绝大小写变体/未知键/错类型/显式 `null`/越界/非法 `maps_over`/按开关拒绝 `preparing`）与 `EditorSummary()`，单测全绿
- [x] 2.2 修改 `backend/internal/creativescene/agent.go` 与 `agent_tools_test.go`：`ObjectView` 新增 `Volume *Volume` 并由 `objectView()` 填充；覆盖基础/指定 ID/按帧读回、`brief`/小字节预算裁剪、非体积物件及 `edit_scene` 冲突回显 `conflicts[].current` 含 `volume` 测试
- [x] 2.3 修改 `backend/internal/creativescene/{jobs.go,exports.go,jobs_complete.go,jobs_complete_test.go}`：扩展 `RenderResult`/`ExportResult`/`RenderOutput`/`ExportOutput` 的可选 `RenderCapability`，在 `Complete.Validate` 接入父键精确检查与 `DecodeRenderCapabilityStrict(allowPreparing=false)` 并透传持久化；覆盖平铺 JSON、旧前端省略兼容、非法值/大小写变体/`null`/`preparing` 拒绝及幂等（同载权重放/异载荷 409）测试，`make check-go PKG=./internal/creativescene/...` 全绿

## 3. 内置通用基础 3D Skill 与工具说明瘦身

- [x] 3.1 新增 `deploy/creative-skills/scene-fundamentals.v1/` 全部 6 文件（`manifest.json`、含合规 v2 YAML frontmatter 的 `SKILL.md` 及 `references/{render-and-output,environment-and-volumes,lighting-and-exposure,camera-materials-workflow}.md`），并更新 `backend/internal/creativeagent/builtin_skills_test.go` 守卫 v2 解析、无条件工具依赖及全包禁含「摄影师」，`make check-go PKG=./internal/creativeskill/...` 全绿
- [x] 3.2 瘦身并纠偏 `backend/internal/creativeagent/scene_tools.go`（保留硬契约/目录、迁出经验长段、修正世界空间层与 AgX 太阳基准 `3.2`、不嵌入内置 `load_skill` 指引、`renderSucceeded`/`exportSucceeded` 透传 `render_capability`）与 `instructions/base.md`（「搭建场景」加极简触发句）；同步更新 `scene_tools_test.go`（经验断言迁去校验解析后的 `scene-fundamentals.v1` 包）与 `instructions_test.go`（断言常驻字节净减 ≥ 2.5 KB 与过期描述清除）

## 4. 后端 `creativeagent`（双通道接入、3D 编辑器提醒与评测）

- [x] 4.1 修改 `backend/internal/creativeagent/{inputs.go,runs.go}`：`SceneContext` 新增可选 `RenderCapability`，`CreateRun.Validate` 接入父键精确检查与 `DecodeRenderCapabilityStrict(allowPreparing=true)`，`sceneInputsInTx` 冻结服务端固定中文视口摘要与快照
- [x] 4.2 修改 `backend/internal/creativeagent/{compaction.go,execute.go,execution.go,skill_runtime.go}`：`skillIndexEntry` 增可选 `Slug` 并由 `initializeSkills` 写入 `CatalogEntry.Slug`；`carrySkills` 返回已延续 `SkillID` 集合；`assemble()` 返回 `hasSceneContext`；`newRunExecution()` 经 `sceneFundamentalsHint` 按 `origin=platform` + `slug` + `NextCursor` 退路拼装 3D 编辑器轻量提醒
- [x] 4.3 更新 `backend/internal/creativeagent/{scene_context_test.go,scene_export_tools_test.go,skill_evaluation_test.go}`：覆盖 `scene_context.render_capability` 校验与摘要、3D 编辑器提醒全矩阵（含跨版本 v1→v2 延续与账号同名隔离）、纯文本/无素材库可见性、脚本化多 Skill 共存运行、前台等待与后台 `sceneTaskSource.settle()` 双路径 `render_capability` 透传及 `scene-fundamentals` 评测用例，`make check-go PKG=./internal/creativeagent/...` 全绿

## 5. 前端双通道采集上报与定向验证

- [x] 5.1 新增 `frontend/src/creative-scene/render/capability.ts`，修改 `state/sceneStore.ts`、`Viewport.tsx`（`maxTextureSize`、`g.lost` 清空 `backend`/`trace`、`shown()` 纳入 `mapsOver`）、`context.ts`（`renderCapability` 与 `same()` 深比较）、`SceneEditor.tsx`（基于 `shown?.render` 与 `effectiveEngine` 同步）及 `frontend/src/creative-canvas/editor/agentState.ts`（`messageSteps` 附带 `scene_context.render_capability`）
- [x] 5.2 修改 `frontend/src/creative-scene/host/{render.ts,exportShots.ts,executor.ts}`：`Shooter` 暴露实际执行端 `capability(look)`（保留 `mapsOver > 0` 报错），`renderView` 与 `renderShots`（每镜 `shoot` 后/`setScene` 前采集、`confirm()` 后合并）返回 `renderCapability`，`executor.ts` 随完成载荷上报
- [x] 5.3 新增 `frontend/scripts/creative-scene-render-capability.test.ts`（覆盖视口映射、离屏映射、多镜合并、`sceneContext.same` 与 `messageSteps`/`freezeComposerSubmission` 序列化），运行受影响前端单测、前端构建/lint 及 `make generate-check` 全绿
