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

width_px 为长轴全宽，旧 radius 是半径，不在同一条指令混用。直接画擦用 settings.size 全宽、百分数 flow 和 opacity、pressureSize 和 pressureOpacity。程序用 0 到 1 的流量与不透明度，颜色是 24 位整数，蒙版只能灰度。收笔有圆印时看最后一段是否确实收至零宽，有无最小宽度托底或另一笔覆盖。宽面先行，细线最后走一次，避免重描把透明细梢画实。
