# 一个布景，一份时间线

同场地整组只用一个 scene。先核对已有画布与分镜。若没有可用布景，用 edit_canvas 新建 **一个** scene 节点，放在现有内容下方。一次 compose_shots 原子写入整组。不要循环建场景、逐镜导出、复制布景或额外创建白模图片节点。失败时修正输入，在同一个文档重试。只有换景或明确要求独立交付才拆。若遇到已有内容无法复用，先说清冲突。

## 首次制作

compose_shots 输入 document_id（场景文档 ID）、based_on_revision（最新修订整数，新空场景为 1）、design_json（下述 JSON 的序列化字符串）。先自行编排动作，不能照抄一套固定数据。

- 顶层必填 place、cast 数组、shots 数组，可加 limits、sky 和 blocks。距离用米，角度用度，Y 向上。素体面朝 +Z，人物左手在 +X。不要用人体骨骼编号代替角色 ID。
- place 取 hall（两列柱 x=±2.65、z=3,-1,-5 等）、glass（后墙 z=-4.5、侧窗 x=-3.3）、booth（通道 x±2.4）、studio_small、studio_medium、studio_large（宽深高分别 4×4×4、6×5×4、8×6×5 m）、custom 或 empty。blocks 是自建几何数组，每个给 name、at 底面中心、size 宽高深、yaw 角度。未知尺寸标注假设。
- cast 每位给独立 id（如 a、b）、name、model（female / male）。携带实物才给一次 prop:{kind,hand,size}。kind 必须是武士刀、大剑、中世纪双手剑、西洋刺剑、直剑、大锤、单手斧、双手斧、长棍、长枪、法杖、双截棍、圆盾、书、折扇、伞、手提包、玩偶、握柄之一。hand 取 left 或 right。size 是统一缩放比例。知道实物总长时，优先用 length_m（米）代替 size，不能一起给。实物握区仍须核实。自建造型用原生建模并绑定。不要为了换握法换剑或换尺寸。空镜 cast 和 actors 均为 []。
- limits 按已知条件传 props（空手 none、仅握柄 grip、携带完整实物 available）、retreat_m（水平最大退距，米）、headwear_m（头饰高出头顶的米数）、lights（可用灯数）。完整数字道具不等于实际带到场地。
- shots 每项给 name（短镜名，不加镜号与参数）、intent（一句动作动机）、adaptation（借用、舍弃和改变了什么，有何理由）、actors 数组、camera。对同一组交代镜头区别，不要重复搭景。
- actors 每人给 id（与 cast 匹配）、at（足下站位）、可选 yaw、gaze（世界视线点）、left_hand 或 right_hand（open、grip、fist、relax、point、pinch）。grip:{hand,two,roll,reverse} 只改握法，two 是布尔值。grip:null 时此镜不出现道具。人数可随镜头变化，角色换位也保持 id。
- 底姿可选 pose_id（检索 source=builtin、kind=pose 得到真实 ID），可镜像 mirror:true。可加 layers 数组混合参考，各项给 pose_id、parts 数组（torso、head、upper、lower、left_arm、right_arm、left_hand、right_hand、legs）、可选 blend（0–1）和 mirror。没有合适的参考可直接用 joints 与 ik 自创。
- 实际改编传 joints 骨名到角度对象，如 hips、spine、chest、head 用 yaw、pitch、roll，leftUpperArm / rightUpperArm 和 leftUpperLeg / rightUpperLeg 用 raise、abduct、twist，小臂与小腿用 bend，肩用 shrug、protract。offset 是髋平移。用底姿或来源帧时为增量，从零开始为绝对值。只给 pose_id 和 gaze 不是角色表演。若明确要求原样保留或确实正合适，给该演员 keep_reason 说明理由，不做机械扰动。
- 支撑可以提供 support（left、right、both、kneel、free）。plant 数组仅填要站平的脚 left / right，按当前设计的水平位置落脚。可选 left_knee / right_knee 屈膝方向向量及 left_foot_yaw / right_foot_yaw。跪姿、离地脚勿强制站平。精确 ik 数组给 end（leftHand/rightHand/leftFoot/rightFoot）、at（关节目标世界坐标）、pole（弯曲方向）。不要硬拉到不可达位置。
- camera 给 at、to（目标点）、mm（8–800）、aspect（3:2、2:3、4:5、3:4、16:9、9:16、1:1），可选 roll。照顾真实服装、头饰和剑尖留白。估算长边可见范围是拍摄距离 × 36 / mm。

## 先搭景，后拍摄

- 只有明确要搭景看空间时才创建场景。勘景用 layout_only:true、place、cast:[]、shots:[{name,actors:[],camera}]。不加人物和灯。返回的 scout_camera 可用 render_view 的 camera_object_id 查看。勘景机位不会占用成片镜号。若要交付一张真正的空景素材，正常拍空镜，不加 layout_only。
- 场景已有静态布景而无人物时，沿用同一 document_id 和最新 revision，用 place=existing、cast 和正常人物 shots。不要传 blocks、sky 或重新盖一套场地。原有墙柱、手动修改和观察机位都会保留。已有空镜要保留时，另给 from 和 append:true。已有灯时先沿用，单独试灯。
- 已有人物或动态布景时先读现状，用下方标记方式沿用角色，或在原场景局部编辑。遇到不能安全复用的结构先说明原因。

## 修改与试拍

先读 timeline.shots 确认原镜标记 ID。沿用同一文档，based_on_revision 仍是最新版本。明确指定旧图时另传 source_revision（旧版整数）。design_json 顶层改为 {from:原镜标记 ID,limits,shots:[...]}。不传 place、cast。每项给 name，并且只给下列一项。默认都是原镜备选。仅明确追加独立叙事镜头时在顶层写 append:true。

- camera 改构图。沿用同一姿态帧，生成独立摄像机。不给 actors 或 light。
- actors 只给变动的人，用场景中实际的 object_id。单人可省略 ID。沿用原姿叠加 joints / gaze / ik / offset 或改用 pose_id。补充 intent 与 adaptation。原来的道具会跟随。不能换装备，新握点另在备选帧用 set_grip、inspect_grip。
- light 试灯。同一来源可给两个不同方案，分别写 shots 的两项。每项 light:{sky,ambient,ev,lamps}，sky 纯色 #RRGGBB，ambient 0–10，ev -10 到 10，lamps 是面光数组，各给 name、at、to、width、height、tint（#RRGGBB）、power（cd/m²）及可选 roll。power × 宽 × 高 × 2^ev ÷ 距离² 超过 35 时容易过亮，按实际画面与题材再调。预演强度不能换算实拍闪灯档位。

## 回看

返回 shots[].marker 含 id、frame、camera_object_id。逐镜核对 warnings、screen_percent（画面左上角为 0,0）、支撑、握点、limits。screen_percent 是完整场景求值后相机所见，包含相机横滚、实际感光面和骨骼带动的道具。crown 是头顶估计，headwear 是启用头饰留量时的外沿，prop_high / prop_low 是道具两端。超出 0 到 100 表示裁切，特写可有意保留。study 是握持前对底姿的变化，结合实物接触和真实画面再判断。角色手指、遮挡和质感不能只读数字。模型具备读图能力时，对每一镜用 render_view 的 shot 传标记 ID，mode 为 clay 或 lit，必要时补侧视。明确指定的退距和实物须遵守。回看完成后把确切的裁切与待核点交代清楚，不连续试错或反复生成。画面由对话自动汇总。未看到图时明确说只做结构检查。原生编辑请保留其他帧，先核对读取版本，谨慎处理同帧多机位共享的动作。
