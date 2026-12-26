# V20 · Cosplay 人体造型与视觉导演

[打开本机演示](http://127.0.0.1:8800/v20.html)　[实施清单与实测记录](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v20-plan.md)　[观察与动作对照](research.html)　[48 个原创动作](proof.jpg)

## 建议先看这三处

1. [打开「踏空引锋」](http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97/rehearse?asset=pose_cosplay_wake%401)，转到侧面看后手和剑柄，试收前肘或改变前膝，再切回机位。可换姿态、复位、收藏或加入画布。也可从[内置姿态](http://127.0.0.1:8800/v20.html#/creative/assets?kind=pose&source=builtin-poses)按「立绘感」「战斗」「腾空」等已有标签挑选。
2. [看近卫阿米娅的真实协作记录](http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97?review=1&conversation=ccco_8ec6f601-19de-4496-a1ce-cca70e478957)。打开「姿态参考」看参考图，打开「同机位试摆对照」看历次试摆。切换现场白模和剪影，填写意见或用「引用此版」带回对话。提交给模型前可以改写。对话保留了失败及恢复过程。
3. 在[选定的一镜](http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97?plan=cwdoc_16ad5fab-68c9-410c-b159-e3e97aa7c1f3&shot=c959f4dd-7ac7-4b91-a02a-34fd36e4a48f)看实时 GI 试灯 C 和现场笔记。回到[项目画布](http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97)进入 3D 场景可看到原镜及三版灯光。另有[两题匿名练习](http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_50811bb6-23fc-460e-bc98-b9d1f9709c9d?review=1&conversation=ccco_e53a5fbb-57cb-4e6e-a5ea-a1c26a3bc4f8)，同一场景暂存于对话中的四版试摆未写入时间线。

链接中的示例属于本机 V20 独立演示库。换机器或新建空库后用首页创建自己的项目。模型生成的内容随委托和模型变化。示例没有在代码里绑定某个角色、动作编号或镜头顺序。页面上的试灯是 3D 预演。

![持剑起势，后期合成腾空的白模试灯 C](amiya-gi.jpg)

## 从零试一遍

新建画布，从「交给助手策划」开始。正式角色策划先确认角色卡，未建卡可选已有卡、导入本地参考或使用模型选项卡。验收时复用了演示库中已有的三视图。下列委托分轮说，前一轮有需要讨论的地方就先停下来调整。

> 近卫阿米娅，默认装，漫展室内柱廊。现场有 1 m 软质直剑、两盏灯和两位助手，退距 4 m，头饰高出头顶 24 cm。只做静态分层，后期合成离地。先核对角色、服装和现场条件，用一张简短草图和我讨论起势，不用生成图。

> 想要剑还在身后，身体已经冲出去的瞬间。看几种持剑、提膝和蓄力的参考，借用发力关系，按角色重摆。固定机位对照两种表演，先给我看白模和剪影，不要落镜。

> 保留腿和剑的方向，胸腔向镜头回拧，让两眼都能被看见。把前手收回来，别像招手。先试摆，我来选。

选好再引用对应版本，明确要求写入。需要改骨骼或机位时可进入原场景，结束后让助手重读手改。

> 沿用刚才这镜和机位，保留原稿，做一版暗调实时 GI。我要能看清眼窝、下颌和持剑手的层次。等我选了再整理进策划。准备清单和口令要按真人静态拍摄写，分开列出需要合成的部分。

只练动作时，从画布打开助手，新对话输入 `/shoot-previs` 选择「分镜与姿态设计」，明确委托匿名成人素体。比如一镜悬浮托光，另一镜回头招手。允许新建一个空 3D 场景，要求暂不写入分镜。不要从正式角色策划流程绕开角色卡确认。

## 运行与复验

在 worktree 根目录运行。沿用 [V9 环境与本地素体准备](../v9/README.md)，需要 macOS、launchctl、Docker、Go、Node 24、桌面 Chrome 和 WebGL2。原生解算与软件联系表使用本地 `var/v9/builtin` 中的两具已转换素体。本机已经准备好。启动器按既有方式读取主检出的环境配置，也可指定环境文件的绝对路径。

```bash
bash docs/prototypes/creative-workspace/v20/start.sh
curl -fsS http://127.0.0.1:18800/healthz
(cd frontend && SHOOT_REQUIRE_MODELS=1 node --experimental-transform-types --test scripts/shoot20.test.mjs)
(cd backend && go test -tags shootdemo ./internal/creativeagent -run '^TestShootDemo(PoseReferences|PreviewBoundToExecution|TrialPixelsBeforeSelection)$')
(cd frontend && node scripts/shoot20.e2e.mjs)
```

带入当前演示库的四个页面可检查实际姿态、策划、试摆、窄屏和跨轮选稿。浏览器脚本拦截模型提交，不执行新的联调。

```bash
(cd frontend && node scripts/shoot20.e2e.mjs 'http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97/rehearse?asset=pose_cosplay_wake%401' 'http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97?plan=cwdoc_16ad5fab-68c9-410c-b159-e3e97aa7c1f3&shot=c959f4dd-7ac7-4b91-a02a-34fd36e4a48f' 'http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_50811bb6-23fc-460e-bc98-b9d1f9709c9d?review=1&conversation=ccco_e53a5fbb-57cb-4e6e-a5ea-a1c26a3bc4f8' 'http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97?review=1&conversation=ccco_8ec6f601-19de-4496-a1ce-cca70e478957')
```

V20 数据库使用 `eurika-shoot-v20-postgres`，服务使用 `local.eurika.v20.api`、`local.eurika.v20.ui`，日志在 `var/v20`。改过后端或 Skill 时，先运行 `launchctl remove local.eurika.v20.api` 再启动。停止服务不需要删除数据库。

## 迭代姿态

[动作源](../../../../frontend/scripts/poses/action.ts)将关节目标、道具、机位和提示分开编写。后续在[制作清单](../../../../frontend/scripts/poses/studies.ts)末尾追加原创动作，沿用已有分类、描述和标签。先验证求解、侧面、握持、剪影，再更新内置目录和缩略图。下例用既有示例检查最先制作的六张，不写账号或资产。

```bash
cd frontend
export SHOOT_PROOF_URL='http://127.0.0.1:8800/v20.html#/creative/canvases/cccv_5874db2f-0d7a-434a-81cb-96023a005a97/rehearse?asset=pose_cosplay_wake%401'
node scripts/poses/proof.mjs 56 61 hero 340
node scripts/poses/proof.mjs 56 61 90 340
node scripts/poses/proof.mjs 56 61 ink 340
```

软件联系表用于动作阅读，只画标准素体、支持的器材和合成辅助线。材质、服装、环境遮挡与光线以现场及原生回看为准。动作审美和实拍可行性还需创作者独立判断。
