# 把参考位置变成笔路

先核对当前文档和工具返回的真实观察范围。文档像素从左上往右、往下增加。若裁片覆盖 (x,y,w,h)，片内一点位于宽的 u、高的 v，文档点为 (x+u×w,y+v×h)。去掉显示留白再各自除以实际图宽高。若工具已按 reference_rect 接收归一化坐标，直接给 u、v。不要再加裁片起点或扣一次图层偏移。确认两处远端和一个转折，比盲目加采样点有效。

下面是独立的 paint_image 的 code 值，用画幅像素，示例画布 800 × 600。按当前委托另定位置、方向和颜色。外部另传当前文档、刚读到的修订、seed 和 parameters（无参数时用空数组）。只需要一笔时，可直接调用 edit_image_doc，用 op=brush、id、face、points（含 x、y 的对象数组）、settings 和独立的 dynamics。擦除用 erase，提供实际路径。

自由点列适合局部短勾。全宽和浓淡分别由 pressure_size 和 pressure_opacity 控制。示例让线径变化，保持墨色。

```js
export default () => [{
  op:'stroke', brush:'hard', width_px:6, color:0x312634, opacity:0.95,
  points:[[70,90,0.2],[88,86,0.8],[113,85,1],[142,80,0.6],[164,72,0]],
  dynamics:{pressure_size:true,pressure_opacity:false}
}]
```

同样的点列也能由曲线产生。需要翻面时先画受光面宽度，另取部分弧长贴一段偏离中线的亮边。以下例子需要工具声明支持 path 和色带。

```js
export default ({path}) => {
  const p=path.cubic([[60,90],[198,60],[230,250],[395,145]],40)
  return [
    {op:'stroke',brush:'hard',width_px:38,aspect:0.4,angle_deg:62,follow:true,
     opacity:1,color:0x385163,points:p,
     dynamics:{width:[[0,6],[0.42,38],[0.72,13],[1,0]],
       colors:[[0,0x385163],[0.35,0x87b7bf],[0.67,0x223149],[1,0x688693]]}},
    {op:'stroke',brush:'hard',width_px:1.5,opacity:0.84,color:0xfff2cb,
     points:path.section(p,0.19,0.53,20,-4),dynamics:{start_px:8,end_px:16}}
  ]
}
```

width_px 为长轴全宽，旧 radius 是半径，不在同一条指令混用。直接画擦用 settings.size 全宽、百分数 flow 和 opacity、pressureSize 和 pressureOpacity。程序用 0 到 1 的流量与不透明度，颜色是 24 位整数，蒙版只能灰度。收笔有圆印时看最后一段是否确实收至零宽，有无最小宽度托底或另一笔覆盖。多次重描会改变透明笔迹的覆盖度。

计算柔和光斑时可以把沿两个方向的距离写成 u、v，强度用 Math.exp(-(u*u + v*v))。JavaScript 不接受 -u**2，负平方应写成 -(u**2)。收到 code 行列时先检查同类表达式是否还有多处。

## 连续笔路与局部修整

下列扩展仅在本轮 paint_image 工具明确提供时使用。旧版用显式段数和已有字段。

- 长弧可用 path.cubic([起点,控制点,控制点,终点])，按文档精度自动细分。确实要固定点数才传 n。需要额外偏移时，直接把原数组给 path.at 或 path.section，另存变形后的点。复制、修改原数组后按普通折线处理。连续三次曲线用 path.chain([起点,控1,控2,终点,控3,控4,终点…])。接点前后两个控制柄在一直线上并分居接点两侧会更顺，锐角、折返则有意保留方向差。按弧长取样，offset_px 可以带符号。
- 需要切线或法线时，可直接用 path.at(line,t) 的 tangent 或 normal，包括两端。自算时在首尾用单侧采样，重合时先找邻近的不同点。长度为零时沿用有意义的相邻方向，别把零向量归一化。
- 宽度、浓淡、色标、hardness、aspect 和 angle_deg 都按弧长比例给轨迹，位置严格递增。dynamics.interpolation 选 smooth 可缓和宽度和明暗的突变，默认 linear 适合刻意切面。笔尖贴着走势时用 follow，角度是附加旋转。角度轨迹按实际给出的度数变化，范围 −360 至 360。硬度 0–1，越小越柔。轴比大于 0 至 1。width_px 是直径。
- erase 与 soften 使用精细笔路，去掉 color 和 colors。擦除只影响当前像素层，锁透明时不能擦。柔化额外给 blur_px，1–16 整数文档像素。优先以小半径和低不透明度局部处理。柔化只用落笔前同一面的像素，后续新线依旧清晰。蒙版用灰度笔。直接编辑的百分数和程序笔的 0–1 不要混用。

## 密集绘制与返修

先看回执的 field 和 usage。索引从 0 起，指首次越界，之前的指令也计入总量。路径按文档像素算，300 条平均长 1200 px 的线约走 36 万 px，减少采样点未必缩短路径。各层和蒙版共用额度。页面分批渲染，保留所需细节。

若整批未写入，修好后保留整批内容。确实超限再按独立层或完整笔组拆分，保持种子、随机序列、顺序和遮挡。拆开连续渐变、收锋或同层混合可能改变成图。结果不明先核对现稿，已写入的部分无需重复提交。

遇到 paint_nonfinite 且异常点位于端点时，先检查切线是否由重合点相减得到。可直接用 path.at(line,t).tangent 或单侧差分，沿用原构图。
