# V21 · 视觉调研与分镜导演

[打开 V21](http://127.0.0.1:8801/v21.html)　[施工与验收](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v21-plan.md)　[六题基准](benchmark.md)

## 角色设定与拍摄参考

新建项目后，可以对「Cosplay 拍摄协作」说“我想拍近卫阿米娅默认精二的漫展场照，先准备角色卡和三视图”。有可复用的卡先核对。需要从公开资料建卡时，助手先挑出同版设定参考，主图单张复核，原图带出处放入画布。模型卡的「三视图输入」列出实际绑定的图片与用途。可直接继续，或通过「调整选图」在造型候选中改选。「定位原图」回到画布，添加按钮也可换用本地素材。只讨论资料时先展示推荐，不自动写画布。

动作、分镜构图、光影和场地各自推荐。相同图片可以因不同原因出现在多组。选图窗口默认勾选助手推荐，点击图片放大，点「取消选中」或「选中这张」调整。「加入画布」只保留所选原图，动作图不会自动连到三视图草稿。外部来源可能混入其他角色，提交前请看一眼实际输入。

早期零参考模型卡的生成按钮会暂停。点「让助手补选参考」让助手重新核对同对话已有候选，准备一份有图的新草稿。也可以直接给原稿添加画布参考。不会自动发消息或提交生成。

## 先体验这几处

- [原始调研与试摆对话](http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_f86214dc-7b86-4dc0-91db-df15fcbdf3a6?review=1&conversation=ccco_67997504-3e96-4d23-9889-45cd5e270f9d)。往上找到「视觉参考」，看两批来源及局部，选中原图后可加入画布。同组最多选四张。「同机位试摆对照」里点上方参考缩略图，把它钉在白模或剪影旁边。展开动作细节可看具体借鉴关系。输入意见再点「带到对话」只会填入草稿，发送前可修改。
- [近卫阿米娅的项目画布](http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_f86214dc-7b86-4dc0-91db-df15fcbdf3a6)。有演示角色卡、选入的一张外部参考、一份可编辑 3D 场景和[拍摄策划](http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_f86214dc-7b86-4dc0-91db-df15fcbdf3a6?plan=cwdoc_94f7903f-bd69-4d0c-9757-6b5a07faa641)。[采用镜头](http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_f86214dc-7b86-4dc0-91db-df15fcbdf3a6?plan=cwdoc_94f7903f-bd69-4d0c-9757-6b5a07faa641&shot=58f15585-6659-4bf4-bfba-6741da1f9d00)使用第二版实时 GI 试灯。打开 3D 场景，在时间轴右键分镜可收藏。试验库已收藏「锋起之前 · 提膝留剑」，可在[分镜预演](http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_f86214dc-7b86-4dc0-91db-df15fcbdf3a6/rehearse)的「分镜收藏」里只借姿态或机位。
- [五种情绪的匿名练习](http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_86dd4a26-f638-4c55-89ff-378b7ea66e38?review=1&conversation=ccco_5c747f12-6f60-41f2-9396-dab1b5904131)。在试摆对照顶部切换五镜。条件是每种只给一次尝试，保留失败例，未写入时间线。试着先看下图再猜角色意图。

![匿名委托的五张白模试摆](five.png)

<details><summary>查看委托与读图偏差</summary>

依次为战损守护、甜美藏礼物、活泼回身招手、忧郁欲言又止、静态英雄迎风。第一镜支撑压低后几乎看不出守护对象，第三镜正面站姿和举手未交代回头的过程，第五镜的空手也缺少可读的动作动机。这些是待讨论的初稿。

</details>

## 从零开始

新建画布，打开创作助手。可以使用「交给助手策划」进入正式角色流程，也可以输入 `/visual-research` 先做专项调研。已有清晰参考就先放在画布上，明确是否允许联网。新项目不会自动带入演示卡或试摆。

> 近卫阿米娅，默认装，漫展室内柱廊。希望拍她身体已经向前、剑还落在身后的一瞬。我有一米软直剑，头饰高出 24 cm，退距 4 m，两灯两位助手。现场只做静态分层。请先核对已有造型，再找动作和摄影参考，实际看图后给我两条值得借的关系。先不导入。

> 借刚才背剑的手臂走向，腿改单提膝。请用同一个场地、一个机位试摆两版，一版合成离地，一版压低重心。先看白模和剪影，再让我选。

需要让 Agent 继续做可编辑场景时可用 `/shoot-previs`。引用选定候选后核对草稿，让 Agent 回看写入稿。再讨论布光，选择 `/shoot-lighting` 和 `/shoot-handoff` 整理。工具不要求每次都走完整流程。外部图片仅作为视觉观察资料，标注来源不等于取得使用授权。

## 这次的实际结果

![提膝留剑与低重心对照](amiya.png)

A 为提膝离地，B 为低重心。B 的前脚轮廓被下边缘裁掉。模型的动作说明写了「左手折肘收回胸前」，A 实际仍偏外。口令和画面发生冲突时以真实预演为准。可在原镜派生备选继续改。

![第二版实时 GI](lighting.jpg)

两版试灯均完成原生实时 GI 回看。这张是最终采用的通用白模预演，不包含角色服装、头饰和 AI 成片。外部原图未随代码分发。临时联系表只在本机保存，最多 24 张，8 小时后过期。打开历史对话不自动重新访问原站。可以点「重新查看原图」再次获取，原站内容可能变化。已选入画布的图按普通素材保留。对照条读取本会话已加载的最近 16 条预览与选图记录和画布最近列出的 10 个图片节点。

## 本机启动与复验

沿用 [V20 环境](../v20/README.md)，需要 Docker、Node 24、Go、macOS launchctl、Chrome 和本地 `var/v9/builtin` 素体。新机器需先按 [V9 说明](../v9/README.md)准备模型。演示库、历史对话和已导入素材只在当前本机。搜索使用项目配置的 Firecrawl，未配置时仍可使用本地素材与内置姿态。主动发起真实模型或搜索会产生对应费用。

```bash
bash docs/prototypes/creative-workspace/v21/start.sh
curl -fsS http://127.0.0.1:18801/healthz
(cd frontend && SHOOT_REQUIRE_MODELS=1 node --experimental-transform-types --test scripts/shoot21.test.mjs)
(cd backend && go test -tags shootdemo -run '^TestShootDemoResearch' ./internal/creativeagent)
```

带上本机演示项目链接做浏览器回放。脚本不提交模型请求、导入或访问外站。

```bash
(cd frontend && node scripts/shoot21.e2e.mjs 'http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_f86214dc-7b86-4dc0-91db-df15fcbdf3a6?review=1&conversation=ccco_67997504-3e96-4d23-9889-45cd5e270f9d' 'http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_f86214dc-7b86-4dc0-91db-df15fcbdf3a6?plan=cwdoc_94f7903f-bd69-4d0c-9757-6b5a07faa641&shot=58f15585-6659-4bf4-bfba-6741da1f9d00' 'http://127.0.0.1:8801/v21.html#/creative/canvases/cccv_86dd4a26-f638-4c55-89ff-378b7ea66e38?review=1&conversation=ccco_5c747f12-6f60-41f2-9396-dab1b5904131')
```

API 任务 `local.eurika.v21.api`、前端任务 `local.eurika.v21.ui`，日志在 `var/v21`。修改后端或 Skill 后先 `launchctl remove local.eurika.v21.api` 再启动即可。V21 使用独立容器 `eurika-shoot-v21-postgres`，无需删除旧版数据。
