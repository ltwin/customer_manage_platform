# V26 · 先定每镜制作方式，再选整组参考

在 shoot-planning-v7 工作树根目录运行。需要本机 Docker、Go、Node 与 macOS 的 launchctl。应用沿用主检出的 .env 和 V25 已配置的模型。BeatAPI 使用 BEATAI_API_KEY 和网关已有的 CREATIVE_GENERATION_PROTECTION_KEY。没有 BeatAPI 凭证仍能通过上传图完成选片。

```sh
bash docs/prototypes/creative-workspace/v26/start.sh
```

[本机入口](http://127.0.0.1:8806/v26.html)使用单独的 eurika_v26 数据库，前端端口 8806，后端端口 18806。日志保存在 var/v26。启动脚本保留运行中的服务。后端或 Skill 更新后，在确认没有运行中任务时执行以下命令。

```sh
launchctl remove local.eurika.v26.api
bash docs/prototypes/creative-workspace/v26/start.sh
```

## 本机演示

- [从已有角色卡开始](http://127.0.0.1:8806/v26.html#/creative/canvases/cccv_64e2141a-67ed-4809-9c82-f26c6ad74790?review=1)。点击「近卫阿米娅 · 漫展场照」把示例带入输入框，按实际道具改写后发送。示例有软剑，真实联调的三镜按空手设计。
- [从空画布开始](http://127.0.0.1:8806/v26.html#/creative/canvases/cccv_419e9a36-4e6f-49ff-bfe3-3dca3ec9063a?review=1)。输入主题和张数。缺少造型时可继续调研和建卡。选择「手动规划与选片」可跳过模型。三个镜头也可用已有的十二张演示预览，导入后素材会放到当前画布。
- [对照真实生成的候选图](http://127.0.0.1:8806/v26.html#/creative/canvases/cccv_43597ddb-ac88-4a9d-aff1-b5bcff01c198?review=1&conversation=ccco_a6a926a0-2f27-48f7-b095-0ca404b9cea6&picks=1&compare=1)。点右侧缩略图改一镜，点大图查看单张。完成选片只保存选择，继续收录才会改策划。对照预演会创建或复用同组场景。独立审片将发送当前选择的图片预览，会使用模型额度。
- [打开三镜策划](http://127.0.0.1:8806/v26.html#/creative/canvases/cccv_43597ddb-ac88-4a9d-aff1-b5bcff01c198?plan=cwdoc_ea4a951f-4a08-4d27-8533-78aded6e071b)。点击图片看执行建议。拍摄清单可改现场顺序，不改交付顺序。

在每镜制作方式下点「镜头与构图」可指定全画幅等效焦距（8–800 mm 整数）、长宽比、景别、高中低机位和是否使用荷兰角。对话中未指定的项目由 Agent 规划。「保持水平」明确禁用荷兰角，仍可俯拍和仰拍。手动规划不调用模型，未选画幅时沿用可改的 2:3。修改方向不会自动重置已有的 3D 摄影机。

选择、回放、估价和导出均不提交图片任务。「开始规划」会继续模型对话。模型卡的付费确认只对列出的镜头生效。若出现网络中断，优先查原任务。不要把再次生成当成重新下载。

## 重放验证

在 frontend 目录中运行前端测试。浏览器检查需要本机已有的隔离示例和 Chrome。换库后用对应项目地址替换三个参数。

```sh
node --test scripts/shoot26.test.mjs
node scripts/shoot26.e2e.mjs 'http://127.0.0.1:8806/v26.html#/creative/canvases/cccv_43597ddb-ac88-4a9d-aff1-b5bcff01c198?review=1&conversation=ccco_a6a926a0-2f27-48f7-b095-0ca404b9cea6&picks=1&compare=1' 'http://127.0.0.1:8806/v26.html#/creative/canvases/cccv_43597ddb-ac88-4a9d-aff1-b5bcff01c198?plan=cwdoc_ea4a951f-4a08-4d27-8533-78aded6e071b' 'http://127.0.0.1:8806/v26.html#/creative/canvases/cccv_419e9a36-4e6f-49ff-bfe3-3dca3ec9063a?review=1'
```

完整记录见[施工清单和验收](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v26-tasks.md#产品内验收)。
