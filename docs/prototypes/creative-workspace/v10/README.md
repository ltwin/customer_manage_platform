# V10 · 单张封面共创

[打开本机工作台](http://127.0.0.1:8790/v10.html)　·　[讨论与迭代目标](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/brainstorm.md)　·　[封面摄影指导 Skill](skills/cover-direction.v1/SKILL.md)

## 模型与计费

「创作助手」输入框下方的模型菜单提供 DeepSeek Flash 和 GPT-6.3 Astra（`gpt-6.3-astra`）。新对话默认使用 DeepSeek Flash，可随时切换模型和思考强度。选择 Astra 时通过本机配置的 AICodeWith 调用。两种模型都能用「封面摄影指导」Skill。切换对话模型不会改变最终渲染使用的 GPT Image 2。

V10 本机演示不设额外的月度费用或 token 配额。启动时把单账号演示库的当月限额更新为账本可表示的最大值，已有用量、预留和历史记录保持原样。联调时的 0.50 美元和 500 万 token 上限已移除。真实调用仍按供应商计费，模型上下文、供应商余额和限流仍然生效。生图仍须确认后提交。V8、V9 和正式服务的配置独立。更新后刷新已打开的演示页即可。

## 两种体验方式

**回看实录**　在本次演示库的「V10 · 项目」选择「近卫阿米娅 · 共创实录」。实录已由人一侧按创意、构图、试灯和成果分行整理，定位菜单可跳到对应的内容。打开「渲染记录」比较结构、光影和实际回图。点「拍摄策划」切换采用图、白模和光影，查看动作口令和现场条件。「选片台」保留多版构图和试灯，可放大、查看场景参数、进入独立 3D 场景或提出修改。在原对话可查看工具记录。实录与普通项目一样能被编辑，换一套新库不会生成这批内容。

**从空画布开始**　打开「近卫阿米娅 · 封面创作」，或用「V10 · 项目」新建。初始画面为委托简图。默认文案只提供角色、目标和资源，能改。点击委托会带入可编辑的消息和「封面摄影指导」Skill。检查后再发送，首次对话会提示外发。中途可以不用下方按钮，直接与助手继续讨论。

1. 点「和助手讨论」。选择一张创意卡，在画布双击可以改稿。也可要求把两张卡的动作、色彩或动机重新组合。
2. 在「创意与场地」选中一张卡，点位可留给助手。点击「委托设计三版」并按需改写消息。有兴趣可比较两次不同委托的 direct_frame 调用参数。场地只提供几何。V10 没有注册 V9 的 stage_expo，没有动作、镜位、武器尺寸或灯光组合可供套用。
3. 在「选片台」选中构图，写意见后交给助手改，或直接进 3D 调动作与镜头。选好可点「讨论光影」，交流后再「做两版试灯」。切到「试灯」比较同机位的光影，觉得哪处过亮、没神或割裂可以告诉助手再试一版。
4. 在选定的分镜点「AI 渲染 → 委托写渲染稿」，让助手在画布写图生图提示词。回来后挑选同名稿，必要时直接改。可另外选一张已在画布上的造型参考。点「固定画面并核对」时，本机保存采用修订的白模与灯光图、画布图片和渲染草稿。此时仍未提交生图。可从文字卡更新提示词，或返回改画面另建任务。
5. 「渲染记录」展示实际发送的图与文字。确认付费只提交一张。返回后可点成图放大、委托助手带三图审片、委托整理或用「采纳并打开策划」。收录时已有相同分镜且已锁定同一来源修订、尚未收图，就只补采用图。保护、已有采用图、修订不同或多条匹配均不会覆盖。纯手动收录只保留画面、来源和基本参数，现场执行文字可进一步委托。
6. 「拍摄策划」以一镜为主，创意草稿、试灯和其他机位留在外部画布。点「编辑分镜」核对或更改执行内容。可以在现场单按实际条件记录进度。

## 创作和验证边界

- [解算工具](../../../../frontend/scripts/direct-frame.mjs)读取实际本地人体骨架，使用场景引擎的关节、逆运动学与镜头投影。肩胯、视线、掌心目标、肘向、双脚、剑轴与尺寸、机位和用光来自 Agent。参数格式与误差解读见[几何指南](skills/cover-direction.v1/references/geometry.md)，用光判断见[布光资料](skills/cover-direction.v1/references/lighting.md)。单次静态求解，主手按指节估算握点，副手按间距迭代。误差小仍须看手型、腕角、穿模和重心。手改后不会持续跟随剑柄。工具当前面向单人持剑，复杂模型可以另走原生工具。
- 派生试灯从选定修订读取静态场景并写到独立空场景，换场地、动画、嵌套灯光或相机需回原生编辑器处理。面光的模拟亮度不能直接给现场闪光灯设档。数值自检不能代替目检。实际联调由人一侧根据画面反馈，真实 Agent 按 Skill 改稿。本次没有给 Agent 发送返回成片再审片。
- 结果来自项目的 GPT Image 2 图生图。两张输入分别约束结构和光影，实际效果仍有偏差。没有强制锁像素、深度、法线或角色一致性。造型与器材须核实。成图按画布内容修订引用，原镜头按拍摄策划锁定修订。渲染页的关联会在浏览器保存，换浏览器后从画布草稿的冻结图片和唯一同名分镜恢复，重命名、同名或删除来源时需手动复核。
- 测试中，助手提出两个动机，接受反馈后制作三种独立姿态和机位。人一侧选择斜剑并指出遮挡，助手重新设计双手版、讨论用光、完成两版试灯。地面重复曾让派生失败，助手改用场景工具完成。修复后第三版成功直接派生，过曝得到修正。再次核实服装、器材、握法和现场限制后，助手更新渲染稿与策划。由人一侧确认提交和采纳，原镜头数量保持为一。新委托会有不同结果。
- 本机演示账号对所有使用本机地址的人共享。只放适合演示的素材。启动器使用 DeepSeek 对话、AICodeWith 对话与生图，以及原有资产配置。使用[当前模型说明中的本地参考图](https://docs.aicodewith.ai/zh/docs/models/gpt-image-2)传输方式，单图限 10 MB，支持 JPEG、PNG、WebP。只在演示启动时启用，先验证参考图的授权、长度和摘要。助手不能直接提交付费生图，渲染由人核对并点击提交，服务端仍执行既有网关校验与结算。1K 单张项目估算 0.04 美元，供应商账单可能不同。生成回图有排队和入库时间，任务在途请不要重复提交。

## 在原 worktree 运行

使用 macOS、Docker、Node 24、Go、本地配置和支持 WebGL2 的浏览器。需要 [V9 已准备的本地人体目录](../v9/README.md)，两具素体、贴图和目录放在 var/v9/builtin，V10 只读复用源文件，演示文件、项目与数据库独立。已有环境运行下列命令。

```sh
docs/prototypes/creative-workspace/v10/start.sh
curl -fsS http://127.0.0.1:18790/healthz
```

服务名为 local.eurika.v10.api 和 local.eurika.v10.ui，PostgreSQL 容器 eurika-shoot-v10-postgres，日志与媒体在 var/v10。更新 Go 或 Skill 包时先确认没有运行中的任务，再停止该演示 API 并重跑脚本。新库用空项目体验，启动器不会发起模型请求。

```sh
launchctl remove local.eurika.v10.api
sleep 1
docs/prototypes/creative-workspace/v10/start.sh
```

## 不触发模型调用的验证

```sh
make generate-check
make check-go PKG=./internal/platform/llmgateway/... GOTEST_P=3
(cd backend && go test -p 2 -tags shootdemo ./internal/creativeagent ./cmd/shootdemo ./internal/platform/llmgateway -run '^(TestShootDemo|TestAICodeWithImage|TestModelVisibleTextNamesNoProfession)')
(cd frontend && node --test scripts/direct-frame.test.mjs)
(cd frontend && node_modules/.bin/tsc -p tsconfig.app.json)
(cd frontend && node_modules/.bin/oxlint src/shootdirector scripts/direct-frame*.mjs scripts/shootdirector.e2e.mjs)
```

已有完成项目时从 frontend 运行 `node scripts/shootdirector.e2e.mjs <画布ID>`。该用例要求真实回图、已收录的单镜和至少两版试灯，拦截新的对话与生图请求。
