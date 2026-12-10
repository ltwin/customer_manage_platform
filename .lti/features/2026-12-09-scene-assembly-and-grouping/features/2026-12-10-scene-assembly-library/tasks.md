# Tasks

## 1. 数据库迁移与 OpenAPI 契约

- [ ] 1.1 新增数据库迁移 `backend/internal/platform/store/migrations/0090_creative_assembly_assets.{up,down}.sql`（`creative_contents_kind_check`、`creative_assets_kind_check` 追加 `'assembly'`，`creative_content_revision_refs_role_check` 追加 `'assembly_model'`，`down` 含 `ACCESS EXCLUSIVE` 锁与存量拒绝守卫）；更新 `creative_scene_tool_task_trigger_migration_test.go` 回滚锚点与全部 11 处显式回滚标签清单；新增 `creative_assembly_assets_migration_test.go` 并验证 `make check-go PKG=./internal/platform/store/...` 通过
- [ ] 1.2 更新 `api/openapi.yaml`：新增 `POST /api/v1/creative/assets/from-scene-assembly`、`CreativeAssetFromSceneAssemblyPayload`/`Request`、`CreativeAssemblyCamera`（`focus_local_id`）、严格互斥 `oneOf`（`additionalProperties: false`）的 `CreativeAssemblyPayload`（必填 `objects`）与 `CreativeAssemblyPreviewPayload`（必填统计字段且禁 `objects`）、`CreativeAssemblyBrief`，并在 `CreativeLibraryAsset`（含 `assembly` 与可选 `assembly_models` 引用 `CreativeSceneModel`）、`CreativeContentRevision`（含 `kind` 枚举）、`CreativeAssetFacets.kinds`、`GET /creative/assets` 的 `kind` 枚举追加 `assembly`；运行 `make generate` 提交 Go/TS 生成物并确认 `make generate-check` 与前端 `tsc` 通过

## 2. 后端基座：受限内容、多引用 GC、资产库与画布隔离

- [ ] 2.1 扩展 `backend/internal/creativecontent`：新增 `assembly.go`（`AssemblyKind`、512 KiB 上限、`WriteAssemblyAndRetain` 复用 256×256 PNG 校验、`HoldAssemblyRefs`、`AssemblyFactsOf`/`AssemblyBriefOf` 同时兼容完整态与预览态）与 `model_summary.go`（无代码 `ModelSummary` 与 `ReadModelSummaries`）；更新 `content.go`（`Payload.Assembly`、`hasObjects`、`restrictedKinds`、`validate` 互斥及 `Preview` 剥离 `objects` 并置 `Truncated=true`）并补齐单测
- [ ] 2.2 扩展 `backend/internal/creativemedia` 与 `backend/internal/creativescene/ops_model.go`：`creativemedia/gc.go` 将 `'assembly'` 加入 `unheldMediaRevision` 且 `deleteUnheldRevisions` 删除 `holder_revision_id=$2` 全部引用行，`agent.go` 的 `AgentImage` 新增 `AssemblyKind` 分支；`creativescene/ops_model.go` 落地统一两阶段锁序（`verifyExisting` 先按 `content_id` 升序批量 `FOR UPDATE` 锁 `creative_contents` 再按 `revision_id` 升序 `RequireUsable`）与 `writeModel` 持锁判扩展版 `isLibraryOwned`（捕获 `store.ErrNoRows` 转 400 不退化 500）；补齐 3 轮墓碑 GC 集成测试与持锁并发分叉/无死锁测试
- [ ] 2.3 扩展 `backend/internal/creativelibrary` 与 `backend/internal/creativecanvas`：`creativelibrary` 将 `AssemblyKind` 加入 `assetKinds`、新增按持有方出发的 `FindAssemblyAssetsInTx(contentHash)`、`list.go:projectAssets` 在 `Preview` 之前计算 `a.Assembly`、`discovery.go` 直接输出 `a.Assembly` 且抑制缩略图宽高泄露、`service.go:GetAsset` 仅在单详情填充 `AssemblyModels`（列表保持为 `nil` 且载荷已裁剪）；`creativecanvas` 在 `graph_commands.go`（`kindMismatch`、`setInputs`）与 `prompt.go`（`savePromptInTx`）全部拒绝 `AssemblyKind`；补齐单测与集成测试

## 3. 后端用例：组合存入与 AI 助手全链路

- [ ] 3.1 实现 `backend/internal/creativescene/assembly_library.go`（`SaveAssemblyToLibrary`：库根→只读场景→先检 `expected_units["objects"]` 409→`topmost`/`subtree` 1..500→全单元核对→两阶段锁序校验非内置模型≤300/内置清单→先裁剪三类物件有效 `material_slots` 再提取/两阶段加锁校验贴图≤64→默认原点取拆壳前 `topmost` 均值、单选 `group` 五条件拆壳含无相机对焦该组检查、全部最终顶层统一无剪切/正行列式/位置与尺度界分解、清理外部 `focus_object_id`、去 `animation`、规范化 DFS/量化/`content_hash`→`FindAssemblyAssetsInTx`+`firstUsableAssembly` 查重或消费 256×256 PNG 新建）并接入 `backend/internal/platform/httpapi/{creative_media.go,creative_documents.go}`（`ErrModelUnavailable` 走 `abortFieldError` 输出 `details.content_revision_id`）；补齐 `assembly_library_test.go`（含并发 409、拆壳/保壳与非根祖先缩放、查重跳过不可用副本、跨账号隔离与 200+ 物件入库/解包性能实测）
- [ ] 3.2 实现 `backend/internal/creativescene/agent_assembly.go` 并在 `agent.go` 接入 `EditInput.ReadableAssembly`（写事务内调 `RequireUsable` 校验与鉴权）、`opsOnTheObjectList`、`expandPlaceAssembly`（位于 `fillBuiltinMaterials`/`resolveSlots` 之后、`prepareAgentObjects`/`resolveLookAt` 之前，返回 `placedRootID` 仅在 `place_assembly` 写 `EditResult.RootObjectID`，统一截断 `AddedObjectIDs` 与 `AddedObjectsOmitted`）；更新 `backend/internal/creativeagent`（`asset_tool_info.go`、`context.go` 含 `withoutThumbnail` L215 与 `fitAssemblyFacts`、`external_read.go`、`scene_tools.go`、`scene_tool_schema.go` 顶层追加 `place_assembly`/`assembly_revision_id`/`parent_id`/`order`/`transform`/`yaw_deg`/`look_at`）；补齐内置与外部 MCP 集成测试并确认 `instructions_test.go`（35,940 字节预算与禁用「摄影师」）与 `compaction_regression_test.go` 全绿

## 4. 前端：组合纯模块、收藏入库、资产库与懒加载 3D 预览

- [ ] 4.1 新建零 `three` 依赖的 `frontend/src/creative-scene/assembly/plan.ts`（子树收集与前置校验、有/无几何默认原点 `[cx, minY, cz]` / `[cx, 0, cz]` 与文档空间包围盒、解包 ID 与 `focus_local_id` 重映射）与共享 layer-0 `assembly/render.ts` 及 `library/thumbnail.ts:renderAssemblyThumbnail`；扩展零 `three` 依赖的 `saveModel.ts`（`whenAssemblyShown` 多单元冲突等待）、`SaveModelDialog.tsx`（泛化 `Target`、传递完整 `conflicts` 列表、补齐 413 与按 `noun` 报错文案）、`WorkspacePage.tsx` 与 `SceneEditor.tsx`/`Properties.tsx`（菜单/右键/属性栏「存为组合资产…」入口、多单元 409 刷新与复用提示）
- [ ] 4.2 接入资产库全站「组合」分类、画布全点拦截与懒加载 3D 预览：新建零 `three` 依赖的 `viewer/assemblyInfo.ts` 与懒加载组件 `creative-scene/preview/AssemblyPreview.tsx`（独立挂载期非逐出 `ModelCache` + 不可用模型占位与白模/材质切换）；扩展 `preview/stageView.ts:useSlotImages` 支持多物件 `Materials[]` 数组防同名槽位覆盖；更新 `query.ts`、`libraryState.ts`、`LibraryTiles.tsx`、`MediaView.tsx`、`workspace.css`、`AssetBrowser.tsx`、`AssetInspector.tsx`、`AssetInfoPanel.tsx`、`AssetViewer.tsx`（保留详情 `assembly_models` 防列表 `override` 覆写）、`MediaViewer.tsx`（`ViewerItem` 传 `assembly_models` 与详情就绪守卫）、`ReferencePreview.tsx`；在 `assetPlacement.ts`、`placement.ts`、`WorkspacePage.tsx`、`LibraryDrawer.tsx`、`BatchBar.tsx`、`assetMenu.tsx`、`useOrganization.tsx` 完成「组合资产只能放进 3D 场景」拦截与隐藏下载

## 5. 前端：场景底部「组合」面板、拖放吸附与单测

- [ ] 5.1 扩展 `panels/AssetPanel.tsx` 新增「组合」页签（仅个人资产库，同步放行 `'assembly'` 的 `canPlace` 与批量排布放入，展示物件数/组成/尺寸与放入按钮）、`Viewport.tsx` 判别联合 `libraryDrag`（组合 `BoundsBox` 虚影与 `placement/snap.ts` 表面吸附）与 `SceneEditor.tsx`（拉取 `GET /creative/assets/{id}`、校验 `assembly_models` 可用性、`modelCache.remember` 与单条 `add_objects` 解包、选中根 `group` 与一步 `Cmd+Z` 撤回）
- [ ] 5.2 新增 `frontend/scripts/creative-scene-assembly.test.ts`（覆盖子树收集、非几何原点、解包 ID/`focus_local_id` 重映射、不可用模型拦放、`assemblyInfo`），更新 `creative-asset-pose.test.ts`（静态 AST 无 `three` 守卫扩至 `SaveModelDialog.tsx` 与 `assemblyInfo.ts`）、`creative-model-asset.test.ts` 与 `creative-assets.test.ts`

## 6. 验证与收口

- [ ] 6.1 串行跑通全部受影响后端全包检查（`store`、`creativecontent`、`creativemedia`、`creativelibrary`、`creativecanvas`、`creativescene`、`creativeagent`、`httpapi`）、`make generate-check` 与 `make check-frontend`
- [ ] 6.2 补齐并运行 Playwright 浏览器端 E2E 回归（`creative-assets.e2e.mjs` 覆盖列表载荷无 `objects`/首屏零 `three`/懒加载 3D 预览/不可用占位/画布拦截；`creative-scene.e2e.mjs` 覆盖收藏组合/查重复用/拖放吸附解包/一步 `Cmd+Z` 撤回/改参数 I7 分叉），整理验收证据准备验收
