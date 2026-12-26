# V15 · 和创作助手一起拍一组漫展场照

[从空画布开始](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_1f041ea8-012a-46a2-8a46-440e98a2db6a)　·　[近卫阿米娅操作指南](amiya.md)　·　[验证记录](verification.md)　·　[讨论与取舍](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/brainstorm.md)

在欢迎页选 **试拍近卫阿米娅**。核对今天带了什么道具、能退多远、允许用几盏灯。选「先聊创意」只谈方向，选「委托设计分镜」可以把建卡后的试摆一起交给助手。两者都先把委托带到输入框，改好再发。

这个项目用一张画布组织创意卡、角色参考、3D 场景和讨论，一份拍摄策划只收录准备拍的镜头与现场信息。示例预填的是拍摄条件。创意、动作、机位、灯光不随场地预设加载。

## 打开这次实录

这些链接指向这台电脑的 V15 演示库。浏览已有结果、比较动作、切换光影都无需再次调用模型。首次打开需等待本机取景。

| 想看什么 | 可以试一下 |
|---|---|
| [角色卡和研究](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_200d8b17-fa98-432a-a217-ef5d77f2937f?review=study&turn=ccrn_ef5ec5ed-d269-453e-b623-9250aa4b7a72&conversation=ccco_75c50eb2-431a-4b93-9489-a878db0cb8a4) | 查看「仅在画布」的近卫形态卡。点「编辑画布卡」可查看造型图与分组。关闭后在对话里展开「资料与出处」。 |
| [助手最初的三镜](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_200d8b17-fa98-432a-a217-ef5d77f2937f?review=1&turn=ccrn_5dce9d89-38e6-40d9-9f03-b64afdc6129a&conversation=ccco_75c50eb2-431a-4b93-9489-a878db0cb8a4) | 看 35 mm 全身、50 mm 中景和 65 mm 近景。关闭大图，在对话里点「同机位试摆对照」回看助手试过的候选。 |
| [第一镜改前和改后](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_200d8b17-fa98-432a-a217-ef5d77f2937f?compare=cwdoc_4b84d9be-771a-467d-b7c3-32f091ea2c5f/smk_-aUQMmWlllznYQFTMd_sd) | A 为助手写入的主镜，B 为摄影师介入后的同机位备选。换一版比较，或从任意一边进入选片台。 |
| [助手的两版试灯](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_200d8b17-fa98-432a-a217-ef5d77f2937f?review=1&turn=ccrn_a4a4d155-2527-4c3c-beec-bb692a95729c&conversation=ccco_154c3409-4334-4f0f-b0e1-af2897da5bf3) | 比较柱廊、脸、手和剑。暗版的肩臂更容易从背景分开，亮版头部偏白。选择只改变当前讨论的对象。 |
| [三镜策划](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_200d8b17-fa98-432a-a217-ef5d77f2937f?plan=cwdoc_7c03ccd0-f4bf-4b15-9eee-a5be7b585fd1) | 点一镜查看动作口令、构图、用光和已采用的场景修订。切到「概要与准备」可以继续委托助手补齐空白。 |
| [现场单](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_200d8b17-fa98-432a-a217-ef5d77f2937f?field=cwdoc_7c03ccd0-f4bf-4b15-9eee-a5be7b585fd1) | 看当日顺序和现场口令。现场状态会保存，体验时可先只读。 |
| [打开原画布](http://127.0.0.1:8795/v15.html#/creative/canvases/cccv_200d8b17-fa98-432a-a217-ef5d77f2937f) | 双击 3D 节点。一个场景中有三镜和六个备选。可在时间轴继续手调，也可从右键菜单收藏分镜。 |

![同一机位，左为助手首稿，右为摄影师保留原稿后调整的版本](gesture.jpg)

**这一镜是怎么改的**　助手写了“把重量交给前脚”，画面里的两膝仍接近伸直。保留镜头和握剑手，重新安排两脚的落点，把髋送向右脚，转胸，腾出右手去拦住同伴。先看缩略图能否读出动作，再看肩胯夹角、屈膝与髋位偏移。数值可以提示动作差异，是否合适由拍摄者决定。

![同一姿势、机位和一盏灯，助手设计的暗调和亮调两版](lighting.jpg)

**实录分工**　真实 DeepSeek Flash 查资料、写了两个创意方向、提议建卡、试摆、写三镜并做了两版灯光。测试中我扮演摄影师，选方向、核对并建立角色卡，手动补了一版首镜动作，试曝光后把选定用光延伸到另两镜，收录并整理了现场信息。期间有中断和续做，助手没有独立完成全部工作。角色图是本地绘制的服装示意。场景使用通用素体与道具，示例仅做到实时 GI 白模及策划，没有生成付费效果图。

## 本机运行

在原 worktree 根目录运行以下命令。需要 macOS、Docker、Go、Node 24、Chrome 和本机内置模型包 `var/v9/builtin`。

```bash
bash docs/prototypes/creative-workspace/v15/start.sh
```

[打开 V15](http://127.0.0.1:8795/v15.html)。已有画布时，从底栏「V15 · 项目」新建空白画布。新库不会自动写入本次实录。刷新浏览器会恢复项目，关闭对话不影响已经写进画布的成果。

- 页面端口 8795，API 端口 18795，数据库容器 `eurika-shoot-v15-postgres`。媒体和日志在 `var/v15`，不合并 V14 或日常项目。脚本复用健康服务。更新后台或目录内 Skill 时应先等在途任务结束，再重启专用 API。
- 启动脚本默认读取主检出的本机配置。模型选择器保留 DeepSeek Flash 与 GPT-6.3 Astra。V15 的 Astra 对话按项目目录优先使用 Krill AI，AiCodeWith 为备用。缺少 Krill 凭证时仍可通过 AiCodeWith 使用 Astra。图像任务保留原有 AiCodeWith 配置。对话、检索和图片任务可能产生独立费用。联调时使用的临时额度没有写进日常演示配置。
- [验证脚本](verify.mjs)使用临时数据库和独立的 18815 端口，屏蔽对话与生图执行。验收指令和分阶段记录见[验证记录](verification.md)。
