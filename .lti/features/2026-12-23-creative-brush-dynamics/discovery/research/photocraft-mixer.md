# PhotoCraft 混合器画笔源码核对

**结论**　[storytold/photocraft 的固定提交](https://github.com/storytold/photocraft/commit/658952fd381dc9e923b1b0ca00804abc768c1c0f)已经包含完整的绘制入口、笔上颜色状态、混色算法、增量预览和回归用例。值得借鉴的是拾取与载入分开、每次落印读到此前结果、按行程消耗和针对实际笔迹的测试。对需要保留并排色带的厚涂，建议另测它的拾色简化会损失多少细节。

调研于 2026-12-23。下文依据该提交 [0.24.6 的工作区声明](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/Cargo.toml#L6-L10)与源码静态核对。我们计算了两组权重，未运行上游程序或测试，没有拿 Photoshop 做逐像素对照。项目[早期 WASM 试验](../../../2026-10-22-creative-image-editor/features/2026-12-08-image-editor-spike/discovery/research/photocraft-wasm.md)用的是另一个提交的 0.24.3，其合并整图和下载数据不代表当前混合器的笔触耗时。

## 从按下到松笔

| 环节 | 在固定提交中核实的行为 | 对本项目的启发 |
| --- | --- | --- |
| 手动装笔 | [画布入口](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/ui-egui/src/canvas/paint_tool.rs#L403-L416)按纯色开关分到单色和区域采样。[选项栏](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/ui-egui/src/panels/options_bar/paint.rs#L210-L236)能显示装载色块 | 让人看清当前笔尖是空的、单色还是多色。沿用现有工具状态，不单建素材管理功能 |
| 多色载入 | [区域取样](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/src/cmd/brush_cmds/mixer_live.rs#L425-L524)用笔尖坐标采 64 × 64 RGBA 色块，另算透明度加权平均色。[落笔映射](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L202-L226)考虑角度、圆度、翻转和投影 | 冷蓝与暖白可在笔尖两侧共存。64 是这一实现的取舍，大笔、细条纹和转向要验证不同分辨率 |
| 运行中拾色 | [拾取与出色](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L318-L425)从笔尖下的像素加权取得一个颜色，透明像素不贡献颜色，随运动把它混入既有拾色。有效湿度为零可跳过拾色 | 空间分布只在预载色块中保存。持续拾色用一个颜色表示，跨过多条细色带有趋同风险，需看图实测 |
| 同笔回扫 | [逐印更新](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/src/cmd/brush_cmds/mixer_live.rs#L88-L143)在湿笔且开启全图层取样时重取当前足迹区域的合成。当前层模式则读正在修改的工作面。每印后按原始底图和选区回写 | 可以拾起上一印刚落下的色。避免逐印整图合成或逐印 CPU 读回，优化后仍要核对顺序和羽化 |
| 耗尽与洗笔 | [耗尽曲线](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L35-L60)按移动距离计算供色，满载时不耗尽。[收笔状态](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L128-L197)区分显式清笔、自动清笔和自动再载入 | 供色长度不宜取决于设备每秒送来多少个指针事件。压感、间距和画幅尺寸变换需另测 |
| 采用 | [预览提交检查](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/src/cmd/brush_cmds/mixer_live.rs#L343-L377)核对文档与装笔状态，再准备提交已显示的结果 | 试画和取消不应偷偷改变下一笔颜色。复用现有版本与撤回机制 |

## 为什么不能原样照搬参数

PhotoCraft 在[模块开头](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L1-L45)明确说明采用自身拟合的行为模型。以下均为 PhotoCraft 的算法，不可标记为 Photoshop 公式。

- **拾色。** 每个接触像素的权重取笔尖覆盖度的六次方，再按像素透明度加权。这样笔尖中心影响更大。首次有效拾色直接取得加权平均。之后向新颜色靠近的份额是 `0.24 × Wet × Mix^1.25 × 加权平均透明度`。这里使用每印生效的 0–1 参数。[参数定义](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L228-L247)与[拾色计算](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L333-L367)
- **混色与落色。** 对两边都有颜料的单色装笔，令 `u = Wet × Mix`，`a` 为当前剩余量。拾取色的相对权重是 `u`，载入色是 `a × (1 − u)³`。颜色归一化后，另按 `a × (1 − u) + u`、流量和笔尖覆盖决定落色强度。空笔、首次拾色和多色载入有分支。[实际分支](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/src/mixer.rs#L372-L418)
- **一个可复算的差异。** 剩余量为 1、已拾到另一种不透明颜色时，Wet 100%、Mix 50% 的载入色只占 20%。Wet 50%、Mix 100% 的载入色仍占 20%。这是单印混合色的比例，不是最终像素的透明度。两组的拾色更新率也不同。按 [Adobe 对 Mix 端点的说明](https://helpx.adobe.com/cn/photoshop/using/painting-mixer-brush.html)，Mix 100% 时使用拾取色。本项目若沿用这一语义，不能让储槽颜色在该端点继续泄入。

## 更值得移植的试验

1. [红绿双色载入](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/src/cmd/brush_cmds/mixer_live_tests.rs#L169-L182)验证载入不改变文档、干笔能留下两色。另加**空笔横跨并排色带后沿色带平行方向拖动**的试件，区分多色装笔与多色拾取。先看单色拾取能否达到目标，必要时再比较笔尖分区拾色。
2. [重叠笔印](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/src/cmd/brush_cmds/mixer_live_tests.rs#L209-L251)验证蒙版、层不透明度、混合模式和新落颜色的反馈。另加高频细纹与可开关的调色层，检查仅取当前层时不受上层影响。
3. [预览与撤回](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/src/cmd/brush_cmds/mixer_live_tests.rs#L75-L167)覆盖空白目标、分段送点、干笔与取消。[旧文档拒收](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/src/cmd/brush_cmds/mixer_live_tests.rs#L252-L276)覆盖过期结果。另测跨块和多次回扫后，残色与预览是否同时恢复。

**取舍建议**　保留现有 WebGPU 分块引擎。先用已获准的程序色带测单色拾取与二维装笔，确认画质和成本后再决定是否升级为多区域拾取。复用测试意图，独立编写本项目实现。上游 [paint](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/paint/Cargo.toml#L1-L6) 与 [engine-paint](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/crates/engine-paint/Cargo.toml#L1-L6) 均继承工作区声明的 [MIT](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/LICENSE-MIT) 或 [Apache-2.0](https://github.com/storytold/photocraft/blob/658952fd381dc9e923b1b0ca00804abc768c1c0f/LICENSE-APACHE)。本次没有复制实现或引入依赖。
