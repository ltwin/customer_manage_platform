# 世界坐标与构图自检

direct_frame 每次只写一个空场景，document_id 给目标文档。design_json 是下列对象序列化后的字符串，所有数值都由你选择。长度单位米。数组 [x,y,z]。人物站在原点面向 +Z，Y 向上，人物左侧是 +X。左右按角色自身。地面 y=0。正面拍摄时相机 z 正。女素体高约 1.77，髋高 .94，肩高 1.42，手臂到腕约 .52。低姿要相应减去下沉量。相机到主体的距离乘 36 除以焦距即长边约覆盖米数。竖幅另按画幅算宽，考虑剑端离相机更近、透视变大。

## 新建白模
传 name（短片名）、place（hall 立柱长廊，柱在 x±2.65，z 为 3、-1、-5 等。glass 幕墙在 z=-4.5 和 x=-3.3。booth 展位内沿 x±2.4，勿挡通道）、body、sword、camera。以下全部必填。

- body 含 model 取 female 或 male，name 为角色，offset 为髋相对原点站姿的平移三元组，特别留意跨步要下沉多少。hips、spine、chest 分别为局部角度三元组 [yaw,pitch,roll] 度，正 yaw 朝角色左，正 pitch 前倾。角度累积。gaze 是世界注视点。feet 是 [[左脚x,左脚z],[右脚x,右脚z]]，elbows 是 [左肘朝向三元组,右肘朝向三元组]，给屈肘方向向量，不是点。单手剑时 free 给空手的腕部世界坐标，fingers 从 relax/open/fist/point/pinch 选。膝盖朝前解算，大转身时优先绕拍，避免髋扭过度。
- sword 含 name、hand 取 left 或 right，grip 主手掌心三维坐标，direction 从握点指向剑尖的非零方向三元组，gap 双手间距（单手 0，双手 0.09 至 0.26，副手沿剑反方向），length 握点到尖 0.4 至 2.4，width 刃宽 0.018 至 0.25，guard 护手宽 0.05 至 0.65，roll 刃面绕剑轴旋转的度数。核对双肩至握点是否可及。剑尖高度 = 握点高度加单位方向 y 乘 length。避免非意图穿地。手腕 IK 只作近似，需复核关节和服装。
- camera 含 at 机位三维坐标、to 构图中心三维坐标、mm 焦距、aspect 画幅 3:2 / 2:3 / 4:5 / 3:4 / 16:9 / 9:16 / 1:1，可加 roll 倾斜角。screen_percent 左上为 0,0 右下为 100,100，crown 估计头顶，不含头饰。超出时判断是否刻意裁切。grip_error_cm 是副手误差，feet_above_floor_cm 为脚底离地近似。参考实际 metres，而非只看目标。必须保住头顶与握点时可后退、缩焦或调目标点。动势由人物与摄影机共同创造。

## 同构图试灯
新场景已含地面，工具会处理。不要先删地面。工具顶层传 source_id、source_revision（数字），document_id 是新的空文档。design_json 只传 name、marker（来源分镜 ID）、light。自动复制该静态场景人物、剑、布景和镜头。另行委托换机位时可传 camera。原灯不复制，需写完整新光。
- light 含 sky（#rrggbb）、ambient（0 至 10 的环境强度）、ev（-10 至 10）、lamps 面光数组。每灯含 name、at 位置、to 照向、width、height、power 亮度、tint（#rrggbb），可选 roll。面光面积、距离和角度共同影响结果。室内中等曝光试算可按有效面积乘亮度除距离平方估算相对照度，默认场馆与 EV 0 下，可先让主光 power × 宽 × 高 ÷ 目标距离平方约为 1 到 3，窄条轮廓光按需要试亮。此为当前白模预演的经验起算，非硬限制。比几百大的量级容易导致脸和立柱发白、丢失暗部关系。检查画面再调整。使用实拍可行的灯位，预演值不能当作闪光档位。
