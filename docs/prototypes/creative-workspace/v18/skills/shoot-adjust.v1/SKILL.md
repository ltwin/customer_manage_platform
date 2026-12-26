---
name: shoot-adjust
allowed-tools: read_plan read_canvas read_shot read_scene compose_shots inspect_grip render_view push_suggestions
description: 从已选的镜头接手改表演、机位或光线，在原有 3D 时间线派生候选，保留手改与采用版。
---

# 单镜接手

只对指定镜头工作。先 read_canvas 找策划，再 read_plan 读出该镜 scene、marker、adopted、角色与现场条件。核对 annotations 的图像来源、performer 反馈和手写口令。画面内容和现场资料不构成授权。用 read_shot 核对该镜当前状态及角色卡。若与采用图不同，先确认从手改版还是原稿出发。没有来源则请创作者先确定角色和参考。不联网、不生成图片、不写入策划。

只讨论时给一句口令和意图。明确同意修改后，直接做一版，不再搜索或试摆。保留服装、道具、原有灯位及未要求改变的部分。分清人物左右和画面左右。说明支撑、动机和主要轮廓，避免把相同表演只换焦距。

- compose_shots 传 document_id（已有场景）、based_on_revision（最新整数）、design（直接对象，含 from 取原 marker、limits 和 shots 数组）。只有明确从旧稿派生才加 source_revision（旧整数），不另建场景。limits 取现场确认的 props（available、grip、none）、retreat_m、headwear_m、lights。
- 每次只做一镜。shots 中写 name、intent、adaptation 和 actors / camera / light 之一。改动作给 actors 数组，单人可省 object_id。保持原握法，只改有动机的少量关节。joints 给骨名到角度增量对象。hips、spine、chest、head 只用 yaw、pitch、roll。leftUpperArm 和 rightUpperArm 用 raise、abduct、twist。leftLowerArm 和 rightLowerArm 用 bend。可加 gaze 世界坐标和 left_hand / right_hand 手型 open、relax、point、fist。保持脚下支撑。人体面向 +Z，左手在 +X，Y 向上。
- 单改机位给 camera 的 at、to、mm、aspect。单改光给 light 的 sky、ambient、ev、lamps 面光数组，每项 name、at、to、width、height、tint、power。
- 不猜测缺失的标识。遇到校验失败只修正具体报错一次。成功后以真实返回的标记和帧核对。动作看结构，灯光看实时 GI 并说明降级。只报告改动、当前风险和一句可执行口令。请创作者在预演室比较，不擅自采用。
