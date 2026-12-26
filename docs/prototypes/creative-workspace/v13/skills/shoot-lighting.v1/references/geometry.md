# 在空场景写入摄影师认可的设计

先用 edit_canvas 添加 type_key 对应 scene 的空场景，记录返回的文档 ID。每个候选单独创建。direct_frame 顶层 document_id 是目标文档 ID，design_json 是序列化为字符串的 JSON 对象。场景自带地面，保留。失败时只在同一个空文档修正设计。不要重复建空节点。

## 从零搭建

必填 name（镜头名）、place、actors、camera。坐标 [x,y,z] 单位米，Y 向上，正面相机在 +Z。人的朝向默认 +Z，人物左手在 +X。所有位置、姿态和机位由创作者与本次创意决定。

- place 取 glass（玻璃幕墙，后墙 z=-4.5，左侧窗 x=-3.3）、hall（立柱长廊，柱在 x±2.65，z 为 3、-1、-5 等）、booth（展位通道，内沿 x±2.4）、studio_small、studio_medium、studio_large（宽深高分别为 4×4×4、6×5×4、8×6×5 m，开口朝 +Z）、custom（自定实景）、empty（自由空间）。自建场景可加 blocks 数组，每项 name、at 底面中心、size 宽高深三元组、yaw 角度。未知场地只做假设，不能宣称实测。
- actors 是数组，空镜给 []。每人给 name、model（female 或 male）、at（脚下站位）、可选 yaw（绕 Y 旋转度数）。必须设计动作。可用 search_assets，source=builtin、kind=pose，选择真实的 pose_id，例如名称后缀含 @1。只套动作，绝不附送资产的道具、背景或机位。按需配 mirror 布尔值、gaze 世界注视点、offset 髋部相对平移、left_hand 和 right_hand 手势（relax、open、fist、point、pinch、grip）。
- joints 为骨名到角度对象的映射。使用底姿时为语义增量，无底姿为从零设定。hips、spine、chest、head 用 yaw/pitch/roll，leftUpperArm 或 rightUpperArm 用 raise/abduct/twist，小臂用 bend。ik 数组每项为 end（leftHand/rightHand/leftFoot/rightFoot）、at（目标关节世界坐标）和可选 pole（屈曲方向向量）。脚踝目标单独决定，屈膝时注意髋高。未给底姿的部分会用骨架静止值，避免直臂站桩。
- 明确有实物时给对应人物传 prop 对象。kind 取武士刀、大剑、中世纪双手剑、西洋刺剑、直剑、大锤、单手斧、双手斧、长棍、长枪、法杖、双截棍、圆盾、书、折扇、伞、手提包、玩偶、握柄，hand 为 left 或 right。可加 two 布尔值、size 缩放、roll 旋转度数、reverse 布尔值。空手不传 prop。物件与握持关系都可在原生编辑器里修改。自建外形另用模型或编辑工具后绑定。
- camera 对象必填 at、to（构图目标）、mm（8 到 800）、aspect（3:2、2:3、4:5、3:4、16:9、9:16、1:1），可选 roll 倾斜度数。不同镜改变距离、透视、动作瞬间和留白。长边覆盖约为距离乘 36 再除 mm。相机不是目光目标的默认值。
- 显式给 limits 对象传现场条件。props 可为 none（空手）、grip（只有握柄）、available（有实物）。retreat_m 最大水平退距，lights 实际灯数，无灯架不等于没有手持灯。未知值省略。不确定的装备先确认。禁止把无灯架改为灯架可用。

## 检查结果

读回 warnings、actors、metres 和 screen_percent。左上角 0,0，右下角 100,100，crown 为头顶估算。检查肢端裁切、退距、手与实体的接触和双人遮挡。无上限数据不能声称未超，画面美感需要目检。read_scene 必须传选定帧，binding_evaluation 为 resolved 时已求解，channels_only 或 base_only 时须换支持求解的路径核对。inspect_grip 的单位为毫米。确认位置时区分世界坐标和父级局部坐标。若有错误，告知摄影师并仅在允许范围内修正。

## 派生用光或机位

顶层另传 source_id 和 source_revision 数字，目标仍为新的空文档。design_json 传 name、marker（来源分镜 ID）、light。只要试灯就保留相机，勿重复传场景或人物。需要换角度才传 camera。light 包含 sky（#rrggbb）、ambient（环境强度 0 到 10）、ev（−10 到 10）和 lamps 数组。每盏面光给 name、at、to、width、height、power（0 到 100000）、tint（#rrggbb），可选 roll。原灯会替换，给出完整灯组。面积乘亮度除目标距离平方可作为相对照度起点，EV 0 时先小量试算，核对画面，不能当作实机功率。

### 检查亮度

direct_frame 设置纯色天空，EV 用于预演补偿。面光 power 是预演亮度 cd/m²，和闪光灯 Ws、功率分数无直接对应。不要把模型字段上限当成推荐值。估算每盏在瞄准点的相对量 power × 宽 × 高 ÷ 距离² × 2^ev。小面积柔光离人物约 1.5 m 时，可从约 2–10 的量级试起，结合环境、角度、材质和需要的影调调整。60 cm 方形柔光、EV 0、距离 1.5 m 的例子，power 约 12–63。近场、掠射和多灯都要看实际结果，不强制截断设计。收到高亮预警先排查。

如委托带有选片台亮度读数，来自该版本光影预览的全画面。大面积接近纯白可能是亮背景或反光，不能代替查看脸、手与服饰。高光层次不足先降主光或减曝光，保持其余条件试拍比较。没有看见成像时要明确说明。只为被选中的方案生成新版本，保留旧稿。
