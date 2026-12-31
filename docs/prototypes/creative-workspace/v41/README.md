# V41 · 双工作区布景

[本机入口](http://127.0.0.1:8821/v41.html) · [设计讨论](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/brainstorm.md#v41-双工作区共用场景操作) · [验收记录](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v41-tasks.md)

## 用展馆里的三镜试拍

打开「V41 · 近卫阿米娅场照 · 三镜持剑练习」，它使用持剑白模和两盏外拍灯。按 Home 观察全场。在视口内操作，输入框和助手保留自己的编辑键。

1. 在人物前方的空地按 Shift+A，搜「方块」，按 Enter 在光标处添加。也可以右键空地选「添加物件」。悬停在「基础几何体」或「摄影灯」上就会展开子菜单。键盘用左右方向键展开、收起，上下方向键选择，Enter 确认。用 G、R、S 调整，输入距离或角度，左键或 Enter 确认，Esc 或右键取消。
2. 按 F2 命名为「台阶」。按 Shift+D、X、1、Enter，在 X 方向复制一米。切换到通用模式，检查选中状态，撤销一次再重做。
3. 在摄影师模式右键主灯，可以试换附件、切换栅格和头部跟踪。右键人物进入摆姿，Esc 返回站位。如果物件相互遮挡，右键选择「选择其他物件」。姿态上下文单独保护，先回站位再删除人物。
4. 要添加备用机位，在 Shift+A 中选「摄像机」，不会改当前分镜绑定。需要新的取景时，在摄影师模式选「分镜 → 从当前视角新建分镜」，或「复制当前分镜」。前者采用观察位置与方向，沿用当前拍摄镜头参数，后者以当前镜头为备选。
5. 用 Shift+A 打开「从资产库添加…」「场地预设…」或「选择材质…」，继续在底部预览和拖放。选择「代码模型…」可直接生成模板模型。选择「导入模型…」会先显示本地模型检查结果，确认后保存到资产库并放入场景。

## 指令速查

| 操作 | 快捷键 |
|---|---|
| 添加 / 复制移动 | Shift+A / Shift+D |
| 移动 / 旋转 / 缩放 | G / R / S |
| 锁轴 / 排除轴 | X、Y、Z / Shift 加对应轴 |
| 隐藏所选 / 隐藏未选 / 全部显示 | H / Shift+H / Alt+H |
| 重命名 / 确认删除 / 直接删除 | F2 / X / Delete |
| 多选 / 取消选择 / 反选 | Shift 单击 / Alt+A / Ctrl+I |
| 编组 / 取消编组 | Ctrl+G / Ctrl+Alt+G |
| 设置父级 / 解除父级 / 选中父级 | Ctrl+P / Alt+P / [ |
| 聚焦所选 / 显示全场 | 小数点 / Home |

macOS 组合键以 ⌘ 代替 Ctrl，Option 代替 Alt，Backspace 对应 Delete。先选子物件，最后选父级。设置骨骼绑定可在「层级与绑定」打开物件关系。

## 编辑范围

- 物件的新增、命名、层级和删除影响整个场景。移动、旋转或缩放后可直接删除。撤销一次恢复物件和它删除前的手调，再撤销一次回退上一笔操作。删除已用作机位的摄像机、带有绑定的骨架前检查提示。当前分镜的摆姿、灯位与构图沿用「更新本镜」和「存为备选」。
- 有多个分镜时可见性默认随当前分镜，可在通用模式时间线切换范围，右键菜单同步显示。仅收起灯架或机身时用「显示器材」。按 H 隐藏光源会影响照明。
- 键盘撤销沿用个人操作历史。助手产物在对话清单单独撤回。独立姿态架和只读对照没有场景写入入口。

## 本地启动

在原工作树根目录执行。使用 macOS、Docker Desktop、本地内置模型与已有开发依赖。独立端口 8821、18821 和 eurika-shoot-v41-postgres，停止服务保留数据。

```sh
base=docs/prototypes/creative-workspace/v41
bash "$base/start.sh"
bash "$base/verify.sh" sample
```

验证按需逐项执行。每项使用单独的输出目录，记录在 var/v41/qa 下。浏览器用例创建临时项目并在正常结束时归档。未调用模型或检索服务。若资源保护器暂停，请等压力稳定再运行单项。switch 使用上一步 sample 输出中的完整试拍网址。

```sh
bash "$base/verify.sh" unit
bash "$base/verify.sh" add context edit remove group
bash "$base/verify.sh" model import library
bash "$base/verify.sh" hover pointer roundtrip
QA_SAMPLE='完整试拍网址' bash "$base/verify.sh" switch
bash "$base/stop.sh"
```
