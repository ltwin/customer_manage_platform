# V36 · 同光位试灯

[试灯记录与读数](lighting-study.md)　[摄影师工作室](http://127.0.0.1:8816/v36.html)　[滑动对照](http://127.0.0.1:8816/v36-plates/index.html)　[需求与取舍](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/brainstorm.md#v36--同一盏灯从器材到画面)　[任务和验收记录](../../../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v36-tasks.md)

## 启动

在原型 worktree 根目录执行。复用本机演示用的内置模型目录和配置，端口 8816 / 18816，独立数据库 eurika-shoot-v36-postgres。脚本只启动未运行的服务。与 V35 的项目相互隔离。

```sh
bash docs/prototypes/creative-workspace/v36/start.sh
node frontend/scripts/shoot36-sample.mjs
```

第二条命令输出空画布和试灯链接。复用同名样例，传新名字可以另做一次。启动、创建样例和查看对照无需模型。向真实助手发送消息按项目模型配置计费。

## 试一次

1. 先点开滑动对照。看 03、04 的鼻影和左上背景，再切「投影半影」「镜面高光」。换 07、08 看同一台 NOVA II 1×1 的一档布和配套栅格。分界线支持拖动与方向键。Esc 回到总览。
2. 进入可编辑试灯场景。八镜共享一台摄影机和一盏主灯。单击分镜条切换，双击摄影机监看放大。点击下方「对比」查看两镜。已有手调时默认和本镜保存的画面比，其他情况优先选择相邻上一镜。相同画幅支持「滑动」和键盘左右键，不同画幅保留完整构图并排展示。自由观察视口带操作辅助光，判断亮度和阴影看「实时 GI」监看。灯具外壳、辅助线和灯架不入镜。
3. 在「布光」选择灯具。打开底部「控光附件」，单击试装，按住对比或取消，确认后成为手调。直接拖到 3D 灯具、灯号或顶视图灯号可以换装。底部「灯具」添加整灯，新增时有本镜和全场选项。多个灯号重叠时顶视图将手柄错开，虚线指向真实位置。
4. 面板里选灯头、附件、栅格、柔光布和色片。角度列表按组合过滤。「模拟配光」「厂商 IES」或「导入 IES」可展开曲线、导入和卸下器材。通用模式可用 Shift+A → 摄影灯，或选中普通面光源 → 物件数据 → 装配摄影灯；在「类型」切换回普通面光。普通点光、聚光和平行光保持通用，转换类型会受已有动画通道约束。线框模式提供简化显示。
5. 想改这一镜就点「更新本镜」，需要比较另一种布光就「存为备选」。同一帧的机位共享布光。有多镜时，展开配光可选择全场沿用，确认后只替换装配轨，保留灯位、亮度、颜色和可见性轨。不把试装写进其他镜头。
6. 助手协作可以说「把选中的主灯换成雷达罩，加 25° 蜂巢，降一档，其他灯和机位不要动。看当前镜头的光照图。」助手检查原灯、装配兼容性与未拍手调，按修订写入。Ctrl/⌘ Z 撤销手调，助手修改从对话产物的场景清单撤回。

## 数据和标定

- [Aputure IES](https://help.aputure.com/en/general-help/ies-files) 原始压缩包留在本机。内置数值表来自 STORM 80c 的裸头、标准罩和 F4 两端，以及 NOVA II 1×1 的 5600 K 裸灯板、柔光板和一档/两档柔光箱含栅格变体。每条数据保留正面 16 个 C 平面 × 19 个竖角的光强数值，单位 0.01 cd。NOVA 的近场发光面及器材外观为示意。灯头内部相对基准分别是 80c 裸头和 NOVA 柔光板的轴向强度。
- 支持 4 MB 以内的 LM-63 C 型、TILT=NONE。按灯具局部 −Z 向前，C0 沿 +X，C90 沿 +Y。读 0 至 90° 前半球，支持旋转、四分之一、半空间与全周对称扩展。导入时重采样为 1° × 10° 表，峰值归一化。超窄光束、背向配光和近距离复杂反射罩有局限。源文件不会在拍摄时重新打开。场景保存采样表；助手收到的灯光摘要移除样本和原始文件头。
- 参考面面积乘基准亮度给出换附件前的相对输出。面光积分已经包含投影余弦，角度表在着色前补偿一次。栅格对应实测组合时读取同一份实测表，不重复衰减。通用灯、挡片、布、蜂巢和色片是近似，测光未标定。选灯辅助线为平均半峰角示意，非照度等值线。色片是 RGB 透射，闪光使用静态相对档位，无法由此推断真实闪光能量或闪光同步。
- 交互和离屏共用灯光模型。面积光的方向分布以灯面中心估计，阴影核与高光使用发光面尺寸。雾和追踪使用同一方向表。没有把灯头几何、蜂巢网格作为实际遮光片纳入 GI。实时预览、助手回看和导出采样数不同。

## 更多试拍与回归

从同一个 worktree 执行下列命令，端口与账号沿用上文。第二个例子用仓库内已有的演示三视图和素体，场馆中的人物以白模显示。脚本不启动模型任务。

```sh
DUET=1 node frontend/scripts/shoot36-sample.mjs
EXPO_DEMO=v36 node frontend/scripts/shoot33-sample.mjs 'V36 · 近卫阿米娅 · 展馆三镜'
```

- [附件变化](http://127.0.0.1:8816/v36-plates/index.html?set=modifiers)的前四张用相同的八角箱。可以只看柔光布，也可以只比较 50° 与 30° 栅格。所有画面保持曝光不变。
- [厂商配光](http://127.0.0.1:8816/v36-plates/index.html?set=measured)的前四张使用 STORM 80c，后四张使用 NOVA II。两组头部基准各自独立。不能用屏幕亮度推算两款灯具的功率比。
- [双色轮廓](http://127.0.0.1:8816/v36-plates/index.html?set=duet)的白光主灯位于左前方。第 1、2 张看条形轮廓光加栅格前后，第 3 至 6 张只给右后侧轮廓灯换色片，最后两张将两盏灯的色片互换。
- 分镜条按已保存的镜头取景，静止时复用本镜的监看画面。其他可见缩略图等监看就绪且输入空闲 1.5 秒后逐张补齐。未拍下的改动、单灯预览、试装和试色不会替换原图。大场景需要更久。加载失败时可以点按进入该镜头，以监看为准。

## 重做测量

先启动 V36 并准备本机 Chrome、ImageMagick、cwebp、zip、unzip。以下命令在本机逐组调用 3D 引擎，更新前端图版、实测指标并输出含 62 张原始 PNG 和独立滑动图版的 V36-lighting.zip。请解压整个目录后打开 index.html。图版不会调用助手。人像按 4∶5、85 mm、EV −0.68 导出 64 样本；测试墙、挡板、金属球、薄雾与方向图各用 16 样本。每组检查 GPU 状态、像素与相对变化。输出是渲染器的显示图，非传感器 RAW。

```sh
bash docs/prototypes/creative-workspace/v36/plates.sh var/v36/plates
```

单独核验实测数值表时，在厂商页面下载 STORM 80c 与 NOVA II 1×1 的 IES 压缩包，文件名可按本机实际调整。核对命令容许附加更多包。去掉 CHECK_IES 会重新生成数值表。测试导入时用解压后的单个 .ies 文件。

```sh
CHECK_IES=1 node frontend/scripts/shoot36-ies.mjs /path/to/archives 80c.zip nova.zip
node --experimental-transform-types --test frontend/scripts/shoot36-*.test.mjs
export EXPO_DEMO=v36
for test in identity general rack shots; do
  QA_SHOTS="var/v36/qa/$test" node "frontend/scripts/shoot36-$test.e2e.mjs"
done
node frontend/scripts/shoot36-strip.e2e.mjs "$(node frontend/scripts/shoot36-sample.mjs | tail -1)"
node frontend/scripts/shoot36-duet.e2e.mjs "$(DUET=1 node frontend/scripts/shoot36-sample.mjs | tail -1)"
PLATE=imports SIDE=256 ENGINE=realtime_gi QA_SHOTS=var/v36/qa/dense node frontend/scripts/shoot36-plates.e2e.mjs
node frontend/scripts/shoot35-perf.e2e.mjs
node frontend/scripts/shoot35-light.e2e.mjs
```

最后的试灯分镜条测试预期样例还处于初始状态。已做创意改动时，请给样例生成命令传入新的项目名。场景类测试只归档各自创建的临时项目。真实助手验收需要独立的授权与计费，以上命令均不会触发。
