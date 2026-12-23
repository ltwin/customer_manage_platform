# 高低频修图时，混合器画笔该往哪里推

适用于已完成频率分离的素材。混合器负责在选定来源上拾色与落色，分离及重组由图层工作流完成。未分频时也可直接做普通混色，见[绘画技法卡](mixer-brush-painting.md)。助手按实际可用工具选择做法，无需自动创建分频组。

**先隐藏高频看一眼。** 如果颊部的斑驳、衣褶的一亮一暗仍在，而毛孔或织纹已淡去，可以在低频上局部混色。若瑕疵随高频一起消失，检查高频上的细节，用仿制图章或修复画笔局部处理。分频尺度随照片和目标纹理而变，动笔前开关整个分频组，画面应与原图看起来一致。[Dunbar 的分层与检查方法](https://dennisdunbar.substack.com/p/retouching-secrets-of-the-pros-frequency) · [Barykina 的人像示例](https://rangefinderonline.com/news-features/tips-techniques/the-beauty-behind-natural-retouching/)

## 让笔尖只拾取低频

Photoshop 的混合器画笔沿途持续拾取颜色。关闭「对所有图层取样」时只读当前层，打开后所有可见层都参与取样。「清理画笔」移除笔上余色，也可以设为每笔结束后自动清理。[Adobe 桌面版说明](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/create-fill-with-patterns/paint-with-mixer-brush.html) · [中文选项名](https://helpx.adobe.com/cn/photoshop/using/painting-mixer-brush.html)

- **在低频副本上画。** [Dennis Dunbar](https://dennisdunbar.substack.com/p/retouching-secrets-of-the-pros-mixer) 选中带像素的低频副本，关闭全图层取样，清笔并开启每笔清理。这样可以开着高频看合成效果。只想混合现有颜色时，建议同时关掉自动载入。
- **在空白层上画。** [Daryna Barykina](https://rangefinderonline.com/news-features/tips-techniques/the-beauty-behind-natural-retouching/) 在空白层上开启全图层取样，她常用潮湿、载入、混合各 50%，按效果调流量。根据 Adobe 的取样范围，建议把空白层放在高低频之间，落笔时只显示低频和这张工作层。否则可能把纹理画回低频，或让[上方的曲线效果重复叠加](https://dennisdunbar.substack.com/p/retouching-secrets-of-the-pros-mixer)。抬笔后再恢复显示检查。

## 同一支笔，换个对象怎么走

以下数值来自 [Dunbar 的两张实拍案例](https://dennisdunbar.substack.com/p/retouching-secrets-of-the-pros-mixer)，只供试笔。

| 局部问题 | 讲师的用笔 | 建议停笔的位置 |
| --- | --- | --- |
| 一小片肤色不匀 | 潮湿与流量各约 20%，笔尖略大于这片斑驳，局部画小圈，余下明暗用加深减淡微调 | 色块边缘不再抢眼，颧骨亮面和面颊转暗的位置仍在 |
| 亮面紧身裤的碎褶 | 腿部形体较简单，他用更长的笔触揉开碎褶的亮暗，潮湿与流量各约 40% | 小折痕减弱，整条腿的受光方向、布料光泽和织纹还看得出 |

## 看见这些迹象就收笔

- **颜色被拖过唇线、衣缝或反光边。** 建议撤回，缩小笔尖，在边界同侧短推，换面先抬笔。拖痕仍长就降低「潮湿」，同一处几笔就糊则降低流量。[Adobe 对潮湿的说明](https://helpx.adobe.com/cn/photoshop/using/painting-mixer-brush.html) · [Dunbar 对流量的说明](https://dennisdunbar.substack.com/p/retouching-secrets-of-the-pros-mixer)
- **近看有纹理，缩小却显得扁平。** 建议开关工作层，看看脸部转折或产品反光带是否被抹平。若有，从原低频层复制对应区域恢复。[Kyle Brown 的低频副本修复法](https://proedu.com/blogs/news/learn-advanced-frequency-separation-photoshop-tutorial) · [商品材质与反光示例](https://www.gdefoto.com/en/articles/frequency-separation-product-retouching/)
- **隐藏高频后，笔迹里还有细纹。** 建议对照未改的低频。只有新笔迹带纹理，就撤回并检查[取样范围](https://helpx.adobe.com/cn/photoshop/using/painting-mixer-brush.html)。若原低频也有相同细纹，先检查[分频尺度](https://dennisdunbar.substack.com/p/retouching-secrets-of-the-pros-frequency)。
