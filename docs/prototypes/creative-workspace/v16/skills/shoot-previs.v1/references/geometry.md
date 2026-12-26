# 一份布景，一条时间线

同一地点、同组角色只建一个 scene。先 read_canvas。已有场景 read_scene，用 timeline.shots 的标记 ID。实在没有场景才用一次 edit_canvas 单独建一个 scene。拿到真实文档编号并确认当前版本，再设计和试摆，不能并行。位置避开现有节点。新建文档修订为 1。失败在原文档修正，不另建，不把白模导到画布。只换地点或独立交付才拆景。

## 首次人物镜

先用 audition_poses。输入 document_id（文档 ID）、based_on_revision（最新整数）、design（以下结构化对象，不要转义或序列化成字符串）。向量是 [x,y,z]，米，Y 向上，角度用度。角色面朝 +Z，人物左手在 +X。

- 顶层 place、cast、shots 必填，可加 limits、sky 纯色或 blocks 几何数组。place 取 hall（两列柱 x=±2.65、z=3,-1,-5 等）、glass（后墙 z=-4.5、侧窗 x=-3.3）、booth（通道 x±2.4）、studio_small、studio_medium、studio_large（宽深高 4×4×4、6×5×4、8×6×5 m）、custom 或 empty。blocks 每项给 name、at 底面中心、size 宽高深、yaw 角度。布景已有则用 existing，不再声明 blocks 或 sky。
- cast 每人独立 id、name、model（female / male）和 character_revision_id（来自本画布 character 的 content_revision_id 即 ccrv_…，不是资产、节点或图片号）。明确角色缺卡先停下等人确认。空镜 cast 和 actors 都给 []。
- 实物只在 cast 相应人上给一次 prop:{kind,hand,length_m}。kind 仅限武士刀、大剑、中世纪双手剑、西洋刺剑、直剑、大锤、单手斧、双手斧、长棍、长枪、法杖、双截棍、圆盾、书、折扇、伞、手提包、玩偶、握柄。hand 为 left 或 right。length_m 是总长或改给 size 缩放比例，不要同时给。握区需核实，自建造型用原生建模绑定。
- limits 用 props（空手 none、仅握柄 grip、实物 available）、retreat_m 最大水平退距、headwear_m 头顶以上留量、lights 可用灯数。数字资产不能代替实物。
- shots 每镜给短 name、intent（一句动作动机）、adaptation（借用、舍弃与改变的理由）、actors 数组和 camera。相机给 at、to、mm（8–800）、aspect（3:2、2:3、4:5、3:4、16:9、9:16、1:1），可选 roll。估算长边覆盖为距离 × 36 / mm。留出头饰和武器。
- actors 每人给 id（与 cast 对应）、at（足下站位），可选 yaw、gaze 世界视线点、left_hand 或 right_hand（open、grip、fist、relax、point、pinch）。grip:{hand,two,roll,reverse} 调整握法，two 是布尔值。grip:null 此镜不带道具。角色换位仍沿用 id。
- 可用姿态库 search_assets(source=builtin,kind=pose)，真实 ID 填 pose_id，可镜像 mirror:true。layers 数组混合参考，各项给 pose_id、parts 数组（torso、head、upper、lower、left_arm、right_arm、left_hand、right_hand、legs）、可选 blend（0–1）和 mirror。无合适参考可用 joints 与 ik 原创。
- joints 骨名到角度对象，hips、spine、chest、head 用 yaw、pitch、roll，leftUpperArm / rightUpperArm 和 leftUpperLeg / rightUpperLeg 用 raise、abduct、twist，小臂与小腿用 bend，肩用 shrug、protract。offset 是髋平移。用底姿或来源帧时为增量，从零起为绝对值。只换角度、视线或手指不能代替创作。确要原样静立者给 keep_reason 说明动机。
- 双脚着地时优先按角色动机设计 balance:{left:[x,z],right:[x,z],left_pct:百分数,bend:度数}。左右踝相对人物原点的水平坐标（米，随 yaw 转，左为 +X，前进为 +Z），left_pct 是髋在右脚至左脚间的投影，0 在右脚、100 在左脚，bend 是承重腿期望屈膝角 0–100。配合上身反向扭转、侧倾，手用手臂关节或 IK，脚尖可加 left_foot_yaw / right_foot_yaw。实际屈膝可能因另一腿的伸展极限而更深。用 balance 时不要再给 plant、offset、腿关节或脚 IK。离地、跪姿等用下项。不支持 hips_shift_m 或 stance。不要抄写大量为零的轴。
- support 可填 left、right、both、kneel、free。plant 数组只填要站平的脚 left / right，按设计的水平位置落地。left_knee / right_knee 可给屈膝方向，left_foot_yaw / right_foot_yaw 指定脚朝向。跪姿和离地脚不强行站平。精确 ik 数组给 end（leftHand/rightHand/leftFoot/rightFoot）、at 目标世界坐标和 pole 弯曲方向。
- 主镜增加 alternatives 数组。各项仅填 name、intent、adaptation 和完整 actors，顺序同主方案，沿用主方案机位。设计不同承重、动线与手势，一次试摆整组，最多八镜，每镜最多三项备选，总数不超二十。结果 near_neutral 表示全身轮廓接近自然立姿，hip_left_pct 是髋到双脚连线投影（100 接近左脚，非实际承重），knees 为左右膝屈角，elbow_gap 是肘到躯干轴画面距离占身高百分比，difference 与前一动作比较。读 warnings，核对足底、武器、握持、退距和裁切，按创作者意图选择。
- 选定后一次 compose_shots，同一 document_id 和 based_on_revision，design **只传** study（本轮试摆返回的编号）和 picks（数组，每镜选一个整数，主方案为 1，备选从 2 起）。只要对照时停在试摆，等人选。修订改变先核对人手修改。

## 空镜或勘景

直接 compose_shots 同上结构，空 cast。只有单独勘景才加 layout_only:true，给一个空镜，用返回的 scout_camera 作 render_view 的 camera_object_id，不占镜数。后续正式拍摄复用该布景 place=existing。已有动态场景先核对已有分镜，不能安全复用就指出冲突。

## 改动作、机位与灯

已有分镜直接 compose_shots，沿用当前修订。只有明确指定旧图才加 source_revision 旧整数。design 顶层换成 {from:原镜标记 ID,limits,shots:[...]}，不传 place 或 cast。卡片换版先问，仅明确沿用旧卡才传 use_previous_cards:true。shots 各给 name 和下列一项，默认同镜备选，明确追加独立叙事镜才在顶层加 append:true。

- camera 改构图，同帧独立机位。不给 actors 或 light。
- actors 只给变动的人，使用实际 object_id，单人可省。原姿叠加 joints、gaze、ik、offset 或改 pose_id。另写 intent 与 adaptation。原道具会跟随，换握点另在备选帧 set_grip、inspect_grip，不能换装备。
- light 试灯。两案一次给 shots 两项，保持机位与表演。light:{sky,ambient,ev,lamps}，sky 纯色 #RRGGBB，ambient 0–10，ev -10 至 10，lamps 面光数组各给 name、at、to、width、height、tint（#RRGGBB）、power（cd/m²）及可选 roll。power × 宽 × 高 × 2^ev ÷ 距离² 超过 35 容易过亮。不能直接换算闪灯功率。

## 回看

核对 shots[].marker 的 id、frame、camera_object_id，超过长度时用 read_scene 读标记而非反复取全部骨架。screen_percent 左上角 0,0，crown 头顶，headwear 头饰，prop_high 与 prop_low 是道具端点。超出 0–100 表示出画。特写可以有意裁切。逐镜 render_view 传 shot 标记 ID，纯结构 mode=clay，试灯 mode=lit 并核对 render_capability.world_trace。没看到图就注明。不要反复微调，不动其他帧。
