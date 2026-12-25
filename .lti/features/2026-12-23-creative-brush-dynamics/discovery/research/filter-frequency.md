# 首批滤镜和高低频分离的依据

2026-12-25 · 主线 `develop@75d4e717` · [P2-A 需求](../../features/2026-12-25-brush-mixer/proposal.md) · [分频设计](../../features/2026-12-25-brush-mixer/design.md#滤镜与分频的实现) · [验收](../../features/2026-12-25-brush-mixer/verification/acceptance.md#c07-图像运算与分频)

**结论。** 应支持只用高斯模糊、手工分频及一步分频三种方式。首选用原生像素层和已有线性光模式保留一张可编辑高频。数值上可以做到未修时无差异，代价是低频与独立高斯有不超过 1 级的差异。是否满足修图手感仍须看真实画面。本次仅核对公开行为与本项目代码，做了单通道数值试验。没有运行 Photoshop 实机、GPU 分频、交片或长期性能测试。

## Photoshop 的可观察行为

| 参考 | 在本产品中怎样采用 |
| --- | --- |
| [Adobe 滤镜操作](https://helpx.adobe.com/photoshop/desktop/effects-filters/get-started-with-filters/apply-filters.html)、[滤镜分类](https://helpx.adobe.com/photoshop/desktop/effects-filters/blur-sharpen-filters/filter-effects-reference.html) | 从滤镜菜单选分类和具体操作。在当前面或选区预览、调整并确认。首批用高斯和高反差保留验证不同用途，不需要每个滤镜新开工作台 |
| [Adobe 模糊滤镜说明](https://helpx.adobe.com/photoshop/desktop/effects-filters/blur-sharpen-filters/overview-of-adding-blur-to-images.html)、[选区边界说明](https://helpx.adobe.com/my_ms/photoshop/using/filter-effects-reference.html) | 模糊读取邻域。选区边缘可能混入旁边的颜色。将限制写入与限制读取分开。半径、核支撑和边界处理需实测，不能据名称推断数值完全一致 |
| [应用图像](https://helpx.adobe.com/photoshop/desktop/adjust-color/hdr-and-channel-manipulation/blend-channels-using-calculations.html)、[加减与缩放补偿](https://helpx.adobe.com/in_hi/photoshop/using/channel-calculations.html) | 当前只做同文档 RGB 加减，先运算后除以缩放值再加补偿。保留后续通道扩展空间，不把完整通道编辑提前纳入 |
| [Adobe 分频示范](https://www.adobe.com/products/photoshop/frequency-separation) | 低频使用高斯，8 位示范将工作副本减去低频，缩放 2、补偿 128，再用线性光。独立的「高低频分离」是本项目快捷命令。高反差保留是另一种边缘处理，不保证可逆 |
| [Adobe 智能滤镜](https://helpx.adobe.com/photoshop/desktop/effects-filters/smart-filters/apply-and-manage-smart-filters.html) | 区分直接应用与可回改滤镜。当前以原生像素和历史交付。智能对象、堆栈重排和重新打开已应用的参数在对应底座具备后另议 |

沿用[分频修图技法卡](mixer-brush-retouch.md)的判断方法。选半径以希望留在高频的细节为准。先看低频是否还残留不想揉进颜色的纹理，再看高频里是否带进大块明暗。具体值取决于照片和处理对象。只想柔化蒙版或局部画面时可直接用滤镜。已有皮肤、衣料或商品样片的操作建议不成为工具调用前置步骤。

## 单张高频的可行性

[混合模式表及 CPU 求值](../../../../../frontend/src/creative-image/engine/blendModes.ts#L204)与 [WGSL 的线性光分支](../../../../../frontend/src/creative-image/engine/shaders/composite.wgsl#L144)在源和底色皆不透明、填充与不透明度均为 100% 时，可按 8 位通道写为 `clamp(L + 2H − 255)`。因此底色 100 叠加 128 得到 101。这个观察只针对当前项目，不是在推断 PS 内部实现。旧工程不应因加入新功能改变已有线性光结果。

令 O 为原值，G 为独立高斯最终取整值，二者各取 0 到 255 的所有整数。用当前 `blendRgbCpu` 和 `blendModeCode` 在内存中分别按线性光、线性减淡与减去计算，按层落到 8 位，共 65,536 对。以下是计数，不是实际照片中的概率。

| 编码 | 重组与 O 不同的对数 | 取舍 |
| --- | ---: | --- |
| 低频固定 G，单张高频取最接近的整数 `round((O−G+255)/2)`，正中向上 | 32,640 | 最大偏差 1 级。单张高频只有 256 个值，固定低频时只能跨两级改变一个通道 |
| 单张高频与低频联合取整 | 0 | 高频仍可编辑，低频与 G 相同 32,768 对，低 1 级 16,511 对，高 1 级 16,257 对 |
| 低频固定 G，亮差 `max(O−G,0)` 线性减淡，再减去暗差 `max(G−O,0)` | 0 | 低频准确。每通道至多一项非零。两张纹理层使仿制、修复与局部替换更麻烦，作为对照，不自动改成交付形式 |

**联合取整的复核方法。** 先算 `t=(O−G+255)/2`。分别取向下和向上两个相邻整数作为 H，再反推 `L=O+255−2H`。排除 L 不在 0 至 255 的组合，取 H 更接近 128 的有效项。用实际混合函数重新合成，不靠中间浮点等式作结论。平坦值 O=G=100 时得到 L=99、H=128。全黑 O=G=0 时得到 L=1、H=127。原值均能还原，单独看低频有代价。

**为什么还得实测。** 固定 G=128，令 O 从 125 逐级升到 131，候选 L 依次为 128、127、128、127、128、129、128。轻微明暗交替可能残留在低频，重组精确不能证明适合揉色。应在暗部渐变、细密织物、肤色和高对比边缘验证揉低频、擦高频、再次调色及保存重开。若出现可辨的噪点、灰带或色偏，不能靠把两层合回去掩盖。保留样片，复核量化选择或单张更高精度方案。确需变更交付形态时再评审。

[当前程序柔化](../../../../../frontend/src/creative-image/host/paintSoften.ts)按滑动窗口盒式平均，已有行为保持。先对单独高斯建立全幅高精度参考，再验证两遍分块方式及大半径优化。比较 100% 原尺寸、缩放视图与无损导出时，要分别核对分量和实际合成。不同 mip 先量化再混合可能引入额外偏差，不能把 CPU 单像素试验当作全过程通过。
