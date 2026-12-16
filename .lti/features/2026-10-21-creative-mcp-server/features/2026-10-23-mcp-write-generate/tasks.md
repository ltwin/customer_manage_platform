# Tasks

按 [C2 详细设计](design.md) 与 [Epic v3 交付映射](../../roadmap.md) 实施。每项先写失败用例，再实现并跑受影响测试。每组可独立验证，共 17 项。目录、授权和任务查询共用一套开放条件，按 C2 一次交付。1、2 组和不写画布的场景、资产库工作可以先做。3.1 的联验通过前，禁止开放依赖画布写入的工具，含后台发布、压缩采用、导图和导出。

## 1. 工具覆盖与授权

- [ ] 1.1 在 `creativeagent` 对照 `tool_registry.go`、`external.go` 与六份内置 manifest，完成外部 Skill 依赖判定。逐项校验 33 个内置工具的归类、版本、效果、影响上限及 C1 六项，新增或遗漏能报出工具名。按实际可用版本验证完整配置下五份就绪、一份需宿主，缺失优先、旧引用和错误版本有反例。保持现有对外目录不变。（AC-C2-10、AC-C2-15）
- [ ] 1.2 在 `platform/config`、`oauth`、`store`、`httpapi` 与 server 接入授权版本和默认关闭的创作开关。核对最新迁移号，成对迁移并保护有损回滚。`consentRequest`、`AgentConsentPage`、`AgentsPage` 依据签名请求说明开放范围、传输、个人 Skill 和扣费。真实授权、篡改、旧包、刷新、重授权与关闭总开关测试证明旧连接不会自动升级。（AC-C2-9、AC-C2-10）
- [ ] 1.3 将当前连接、部署和开关共同用于 `ExternalTools`、`creativemcp/handler.go`、自检和指令。加入 `read_access.go` 与写事务的能力复核。用 SDK 交替访问新旧会话，验证发现与直接调用一致、目录不串账号，版本改变提示重连。禁用新增受理时只为升级连接保留旧任务和日志查询。每接一个工具同步补 schema、标注、调用拒绝测试。（AC-C2-9、AC-C2-10）

## 2. Skill 与可恢复的调用

- [ ] 2.1 在 `external_skills.go` 复用 `skill_runtime.go` 和 `catalog.go`，接入查找、加载、读资源。通过真实目录验证 20 项和 16 KiB 分页无跳项、双 ID 固定版本、缺工具、停用、越权、越界、超限及内容摘要异常。无目录隐藏三项，正文不进插件、日志或运行表。（AC-C2-15）
- [ ] 2.2 迁移外部调用和导图记录，接入 `external_tasks.go` 与 `creativemcp/ratelimit.go`。容器验证同键并发、异参拒绝、保留期与回滚。用可控时钟和三类状态源验证 `wait_tasks` 先验整组归属、顺序、1–8 项、首轮 40 秒、续等 45 秒、排队 15 秒开页提示、预览预算及取消释放。实际状态源随 3.3、4.2、5.2 接入。（AC-C2-4、AC-C2-9）

## 3. 画布、生成与压缩

- [ ] 3.1 在集成基线逐项核验画布协作 C2 来源与重启、C4 逐目标冲突、C5 本人撤销。复用协作列与命令，在 `external_read.go`、`canvas_tools.go` 和 `external_write.go` 接入读修订、编辑与提示词。真实双连接验证改 A 无权覆盖旧 B、回执优先、首版场景署名、重读恢复和 Cmd+Z 隔离，浏览器核对实时变化。（AC-C2-1、AC-C2-8）
- [ ] 3.2 在 `creativegeneration/agent.go`、`product.go` 抽出共用事务准入并接通预检。用假供应商和容器核对角色引用、模型参数、报价和余额。过期草稿与越权同真实受理，预检后执行、预留、回执、队列和画布均无变化。（AC-C2-3）
- [ ] 3.3 接通 `generate_node`、`creativecanvas/generation.go`、`execution.go` 和等待查询。最后一笔额度下模拟丢包、并发、重启、断开与发布冲突，验证先查重再验可变条件、仅扣一次、来源不丢，按采用状态回复。图片最多四张且长边 ≤1024，非图片保留引用与链接。（AC-C2-2、AC-C2-4、AC-C2-9）
- [ ] 3.4 通过 `image_tools.go` 和 `creativeimageedit/agent.go` 完成压缩受理、原子采用与丢弃。假编码器和容器验证大小收益、目标变化、超时、断开、退出及回收，不误写节点，不改变内置后台通知。（AC-C2-6）

## 4. 素材、角色卡与参考图

- [ ] 4.1 迁移资产库日志的外部归属。在 `library_tools.go`、`library_plan.go`、`library_journal.go` 和 `library_cleanup.go` 接入六项资产库操作。逐阶段中断、撤权后推进 10 分钟，只按回执收尾。验证批量上限、部分成功、分页、连接隔离和内置对话读回。（AC-C2-5、AC-C2-9）
- [ ] 4.2 复用 `web_image_tools.go` 的搜索和取图，在 `external_import.go`、creative-worker 与 `creativecanvas/web_imports.go` 接入异步导图。假下载器配合容器验证 1–8 张逐项报告、10 分钟内 24 成功和 32 尝试、双连接预留、同键重试、租约接管、撤销及清扫。成功项只成一组，全失败无落图，未预览项可读。（AC-C2-4、AC-C2-9、AC-C2-13）
- [ ] 4.3 在 `character_tools.go` 复用创建、改版与结果投影。用导入图片和已有资产验证多视图、来源、补丁、放入画布和生成展开。旧引用保持固定，过期修订、无效素材及跨账号输入不留半成品。（AC-C2-12）

## 5. 场景、页面任务与恢复

- [ ] 5.1 迁移 `creativedocument` 写入者，在 registry、command、intx、document、history 与 `httpapi/creative_documents.go` 接入署名、批量展示名和连接过滤。更新 `api/openapi.yaml` 并 `make generate` 生成 Go/TS。接通 `scene_tools.go`、`external_scene.go` 与 `creativescene/agent.go` 的读改，验证无页面搭景、层级、材质、灯光、时间线、冲突、禁用 `revert_run`、游标隔离及断开后署名。（AC-C2-7、AC-C2-8）
- [ ] 5.2 迁移场景任务并在 `jobs.go`、`jobs_complete.go`、`jobs_pose.go`、`scene_pose_tool.go`、`scene_exports.go` 和组合根接入建模、摆姿、回看与导出。容器和页面验证四类请求去重、同连接烘焙复用、CPU 求解显式认领、旧页面与无 GPU、保护帧、残差、空补丁、回看图片和导出归属。主动断开与令牌重放同事务取消场景及导图，迟到结果不能写入，摄影师与内置任务不受影响。（AC-C2-4、AC-C2-7、AC-C2-9、AC-C2-14）
- [ ] 5.3 在 `WorkspacePage`、`SceneEditor`、`history.ts`、`HistoryPanel`、`agentActivity.ts` 接通深链定位、分组、高亮与恢复。前端测试及浏览器验证失效目标回退、一次性清参、同连接两分钟分组、一分钟高亮、心跳不刷新、预览与恢复，摄影师导出不冒名。（AC-C2-1、AC-C2-8）

## 6. 联验与交付

- [ ] 6.1 完成 `instructions/external.md`、`docs/dev/creative-mcp.md` 与行为规格增量。重核最新注册表、迁移、媒体和部署。`external_test.go`、`instructions_test.go`、`httpapi/mcp_test.go` 比对全配置 30 项与裁剪目录的字段、枚举、限制、拒绝路径、摘要及图片，回归 C1 和内置运行。运行 `make check-go`、`make generate-check` 及受影响前端验证。（AC-C2-10）
- [ ] 6.2 在 `discovery/research/host-runs.md` 分别记录 Codex CLI 和 Claude Code 各两条完整流程的版本、作品、费用和归属，逐条对照内置结果。公网两宿主单列实测状态。（AC-C2-11）
