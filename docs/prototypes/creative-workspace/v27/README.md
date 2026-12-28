# V27 · 从小红书参考到逐镜提案

[空白入口](http://127.0.0.1:8807/v27.html)　·　[本机已有角色卡，重新体验](http://127.0.0.1:8807/v27.html#/creative/canvases/cccv_cf5b58b4-d86e-49a1-8da2-c36acf17ccee?review=1)　·　[回看本机真实三镜](http://127.0.0.1:8807/v27.html#/creative/canvases/cccv_91c887d0-0995-401a-a4ff-c4a100a3b85a?review=1&conversation=ccco_ed3b820e-5d9e-49d8-96fe-2b8339a5a14d)

项目链接对应这台机器的隔离演示库。在已有角色卡的项目点「近卫阿米娅 · 漫展场照」，核对输入框中的公开检索意愿、实际道具和现场条件后发送。逐镜选择制作方式，焦距和构图按需填，点「开始规划」。提案阶段不触发生图。对话与外部检索会使用所配置的服务。

## 看图、追溯和调整

- 展开「小红书调研」，按搜索词查看候选数、实际可见数和推荐数。预览中原图编号与该组检索相同，缺图不会让后续编号前移。点击「小红书 · 原帖」查看作者页面。外站有自己的登录和展示条件。
- 在调研组中点击图片。「查看清晰图」按需通过服务端重新读取。点击「用这张讨论」会把检索编号和原图号填入输入框。可以补一句「把第二镜改为这一张的持剑姿态，其他镜头和布光不变」。确认后自行发送。
- 若要单独保留，选择同一用途的图片再点「加入画布」。原图过大、来源失效或没有写入权限时可能无法导入。预览和导入分开执行，未授权的参考不会自动变成资产或生成输入。
- 展开某镜「看图借鉴」，查看本镜动作、构图与光影依据，点缩略图可放大。第一镜动作与构图可来自同张图，第二镜的两个 #14 则来自不同的搜索组。
- 临时预览最长 8 小时，最多保留最近 24 张联系表。重启不会自动补查。原始签名地址与供应商续页令牌只在后端临时保存，过期需要重新检索。脱敏的[提案记录](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v27-evidence.json)不依赖缓存。

## 运行

工作树根目录，使用本机 Docker、Go、Node、Chrome、launchctl 和主检出的 .env。小红书读取 SOCIAL_DATAX_API_KEY。缺少该配置时不注册 search_social，网页检索独立读取原有配置。各版本在不同的本机端口、数据库和媒体目录中运行，V27 使用 8807、18807、eurika_v27 和 var/v27。

```sh
bash docs/prototypes/creative-workspace/v27/start.sh
cd frontend
node scripts/shoot27-sample.mjs
```

示例脚本只在同名项目不存在时新建，并放入已有演示三视图卡。它不发送 Agent 消息。更新后端、配置或 Skill 后，在确认 V27 没有执行中任务时移除本机任务 `launchctl remove local.eurika.v27.api`，从工作树根目录重跑启动脚本。

## 定向回归

```sh
(cd backend && go test -tags shootdemo -p 1 -run 'Test(ShootDemoSocial|SocialPerShot|ShootDemoResearch|ShootDemoShotEvidence|Search|ImageIdentities|InvalidRequest)' ./internal/creativeagent ./internal/platform/socialsearch)
(cd frontend && node --test scripts/shoot27.test.mjs)
(cd frontend && node scripts/shoot27.e2e.mjs 'http://127.0.0.1:8807/v27.html#/creative/canvases/cccv_91c887d0-0995-401a-a4ff-c4a100a3b85a?review=1&conversation=ccco_ed3b820e-5d9e-49d8-96fe-2b8339a5a14d')
```

浏览器回放使用本机已验收对话与临时图，只读 3 镜、9 处依据、两组检索，图像过期后需要换带相同编号的测试记录。普通演示服务没有验收专用的费用上限。具体情况见[施工清单与验收](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v27-tasks.md)。
