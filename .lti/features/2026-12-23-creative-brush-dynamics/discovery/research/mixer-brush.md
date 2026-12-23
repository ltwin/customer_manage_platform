# Photoshop 混合器画笔如何把颜色带到下一处

调研于 2026-12-23，面向桌面版 Photoshop 和本项目绘画专项。使用者可以直接查[绘画技法卡](mixer-brush-painting.md)或[高低频修图卡](mixer-brush-retouch.md)。开源对照见 [PhotoCraft 的算法与回归试件](photocraft-mixer.md)。本页区分公开的产品行为、历史技术说明和待验证的设计建议。未在 Photoshop 真机上采样或对比像素。

## 一笔越过红色色带

在白底画一条窄红带，用装了白色的笔横穿红带。若笔尖能拾色，离开红带后仍会向前带出一截红色。继续移动时，余红消耗，笔中尚存的白色又会占主导。把方向反过来，拖痕也换边。这个试验能区分有方向的携色、单纯变淡和边缘模糊。[Adobe 的红白示例和图 2–5](https://patents.google.com/patent/US8462173B2/en)

### 使用者能控制什么

[Adobe 中文帮助](https://helpx.adobe.com/cn/photoshop/using/painting-mixer-brush.html)和[桌面版说明](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/create-fill-with-patterns/paint-with-mixer-brush.html)将笔上颜色分为预先装入的储槽色和沿途不断更新的拾取色。四个控件回答不同问题。

| 选项 | 控制什么 | 保持其他条件相同，观察什么 |
| --- | --- | --- |
| 潮湿 Wet | 笔从接触位置拾起多少画布颜色 | 在允许拾取色参与混合时，增大后通常拖得更远 |
| 载入 Load | 装入储槽的颜料量 | 用有色笔在素底上画长笔，少装时更早耗尽 |
| 混合 Mix | 落下的颜色偏向哪一侧 | 两边都有颜料时，0% 取储槽，100% 取画布拾色。增加它不等于增加拾色量 |
| 流量 Flow | 移动中施色和累积的速度 | 同样走一遍或来回几遍，看颜色建立得多快。参见 [Adobe 对流量的说明](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/brushes-presets/paint-with-brush-or-pencil-tool.html)与[修图师的混合器实操](https://dennisdunbar.substack.com/p/retouching-secrets-of-the-pros-mixer) |

- 在画布上 Alt 单击，Mac 用 Option 单击，可从笔尖范围装色。关闭“只载入纯色”能保留采样区内的颜色差异。用前景色也能装笔。[Adobe 的载色说明](https://helpx.adobe.com/cn/photoshop/using/painting-mixer-brush.html)
- “清理画笔”处理笔上余色，“载入画笔”补充颜料。可手动操作，也可按笔自动处理。对所有图层取样决定拾取当前层还是可见合成。它不改变目标图层。[Adobe 的工具选项](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/create-fill-with-patterns/paint-with-mixer-brush.html)
- 大幅推开已有轮廓时也可考虑独立的[涂抹工具](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/fill-objects-selections-layers/smudge-image-areas.html)，它用强度控制推动效果，可选前景色起笔。[模糊工具](https://helpx.adobe.com/photoshop/desktop/effects-filters/blur-sharpen-filters/blur-specific-areas-with-the-blur-tool.html)用于柔化局部。三者可能产生相似的软边，判断时看是否需要沿途带色、额外供色或单纯降低边缘反差。

## 公开实现能解释到哪一步

[Stephen DiVerdi 在履历中](https://www.stephendiverdi.com/cv.html)列出了负责 Photoshop CS5 混合器画笔与鬃毛笔尖从原型到交付的经历。[Adobe Research 的论文页](https://research.adobe.com/publication/industrial-strength-painting-with-a-virtual-bristle-brush/)与[论文正文第 4.1、4.2 节，图 5、6](https://www.expresii.com/files/theme/IndustrialStrengthp119-diverdi.pdf)解释了笔尖接触形状与颜料双向转移。[Adobe 的双缓冲公开方案](https://patents.google.com/patent/US8462173B2/en)还给出了多个可选模型。以下是对这些历史资料的归纳，不能据此断言当前商业版本沿用某个具体公式、色彩空间、缓存排列或 GPU 实现。

1. **确定接触范围。** 笔尖形状、朝向与接触程度决定这一小步会碰到哪些像素。论文用鬃毛计算接触面。笔尖形状与颜料如何混合是两件可以分开研究的事。
2. **保留两份空间分布。** 装入的颜色可在笔尖不同位置有所不同，拾取部分则记录刚从画面带走的颜色。把笔尖只表示成一个平均颜色，会丢掉并排的冷暖色带。
3. **边移动边交换颜色。** 接触区域更新拾取部分，落色时按混合偏好结合两部分的可用颜料。论文让两份颜料各自消耗，所以带起一点红和带起一大片红能产生不同长度的拖痕。载入和拾取的量会影响后续笔迹。
4. **保留必要的笔内状态。** 后一段的结果取决于前一段在哪里经过。下一笔是否延续余色还取决于清理与再载入。[可调湿度、耗尽与混合的公开示例](https://patents.google.com/patent/US20130120435A1/en)有多种取舍。不能把工具栏百分比直接当作着色器的线性权重。

## 本项目建议与实证顺序

以下为设计建议。产品边界见[提案](../../proposal.md)，复验见[验收方案](../../verification/acceptance.md)。

**先复用已有绘画入口。** [现有笔迹着色](../../../../../frontend/src/creative-image/engine/shaders/brush.wgsl#L172)用固定笔色与积累覆盖量决定落色，[分层绘画](../../../../../frontend/src/creative-image/host/paintRaster.ts#L99)按分块执行各笔。固定前景色和每块各自重新起笔无法表达跨块携色。保留现有输入、曲线、压力、选区、分块与撤回，单独验证有状态的湿笔。让手绘和助手使用相同的行为。

- **最小试验先做两色往返。** 用圆头和扁头分别验证拾色、半途剩色、耗尽、清笔和纯混色。用双色并排装笔试验空间分布。可先用小块二维笔尖数据记录带色量与颜色，普通圆笔继续走原路径。暂不引入整幅流体模拟、画布永久湿度通道、三维鬃毛系统或专用毛发算法。
- **按真实笔序推进。** 让同笔后续位置和下一笔看得到之前落下的颜色。比较不同分块、变速、折返和撤销后的结果。不能让一个笔印在读取尚未完成时读到自身半成品。预测笔迹只供预览，取消不能污染下一笔。验证批量调度、局部临时缓存和设备耗时，避免每枚笔印都把整块读回 CPU。
- **透明边也要试。** 全透明像素没有可拾取的可见颜料，不应把隐藏的黑色带出黑边。半透明彩边用深浅底复验。精确限改仍约束写入，取样遵循所选来源和已有可读范围，二者分别检查。
- **取样和写入分开。** 首先支持当前像素层、可见合成两种来源。低频副本用前者，空白层接画用后者。若常需一边看高频一边只采下方颜色，可再比较“当前及以下”或指定来源层的价值。后两项是候选，不宣称 Photoshop 混合器已有这些选项。
- **取过颜色不会建立长期联动。** 手绘保存结果像素。助手若需要精确调参重画，应核对该次混色所需的基底与起笔条件能否重现。证据不足就保留已画结果，允许另作试画，不换用后来改过的图冒充原来源。普通吸管沿用固定色值。参见[现有作画来源](../../../../contracts/data.md#i5-助手作画来源)。
- **延续绘画沙箱边界。** 程序只表达笔迹、参数及被允许的取样意图。取样与混合由宿主执行，原图、资源位置、凭据和任意读像素能力不交给程序。画笔设置可主动借用，笔尖残色和局部图像不能随设置自动传给另一方。[现有绘画分支](../../../../contracts/patterns.md#绘画分支)

在对照真实 Photoshop 之前，清理与自动补色同时开启时的先后、完全无颜料时的空笔表现、半透明叠色、流量与笔距的耦合均应标为待测。比较时固定笔尖、文档色彩空间、位深、路径与压力，每次仅改一个因素。以创作者能否稳定控制色带、柔边和停笔位置为目标。
