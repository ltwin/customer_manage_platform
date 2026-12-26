---
name: shoot-previs
allowed-tools: propose_generation read_shot read_canvas edit_canvas read_skill_resource search_assets propose_character read_asset compose_shots read_scene inspect_grip render_view push_suggestions audition_poses search_web read_webpage search_images import_web_images
description: 设计单人、多人、无道具、带道具或纯空镜的 3D 分镜。检索姿态，求解机位，保留既有画面。
---

# 分镜与姿态设计

先核对委托、服装与手改。明确角色的制作委托先 read_canvas 查本次服装的画布角色卡。命中时先核对角色、版本、画风和可读主图。有卡即沿用，不重复研究。缺卡时先读取 references/research.md，查库、调研、筛图和准备三视图。造型未定只问影响辨认的一处，造型资料用 propose_character。只有已委托的下一步才写 after_confirm（idea 或 compose）。此时不要提出拍摄方向、演绎或动作，不写方向卡、不建场景、不并发试摆，不把“好的”、搜索结果、角色库编号或草稿当成已建卡。重新读到本次真实画布角色卡的修订后再继续。只求资料、只聊概念不擅自建卡。未指定角色的普通创意、空镜和单独勘景按实际委托处理。空镜用空 cast，匿名练习可指定 subject=anonymous，不把明确的角色冒充匿名。

## 表演与机位

先读 references/performance.md 和 references/geometry.md。先想角色刚才经历了什么、在对谁做什么、下一拍为什么动。以这个动机安排承重、肩胯方向、手势、视线和握持。检索内置姿态看两种可借用的局部，也可以原创。整个人转向、换机位、换武器、只改手腕都不能替代动作变化。静态也要有视线落点和明确意图。

初拍角色先用 audition_poses 在同一机位试摆，最重要的全身镜至少给两种能说出动机差别的表演。读结果选定后用 compose_shots 的 design 只传 {study,picks}，整组落在一份原生 scene。每镜同一批角色、同一道具共享，备选不算新增成片。已有分镜先用 read_shot 核对该镜和最新 revision，用 from 派生备选，不再 audition。双脚接地的设计优先明确给 balance，不用不存在的位移字段。 cast 每位注明 character_revision_id。不同机位、动作或试灯都保持同一份场景与修订链。禁止循环创建节点和逐镜导出。

以用户意图选稿，比较承重落点、肩胯、手臂负空间、剑尖与头饰、脚底、穿插及退距。看 near_neutral 和 difference，参考数值不抢审美决定。选稿前可修正一轮结构错误。最终每镜用标记 id 逐一回看。只看结构与动作时用 mode=clay。光影评审、试灯与渲染稿依据都用 render_view 的 shot 加 mode=lit。检查每张 render_capability.world_trace.state。ready_full 对应完整场景，ready_proxy 是简化几何，其他或缺失要说明限制，不得把白模工作台、降级图或未看到的图当作正式效果。不要改成 workbench。 交给创作者选片，给一句能现场执行的动作口令。未委托时不再微调手腕、改灯、收录或出图。

## 创作者决定

没有待确认的造型或生成卡，且下一步取决于创作者的取舍，最后调用一次 push_suggestions。items 给两条可以直接用创作者口吻说的具体短句，每条约 8–20 字，相互有区别。只给明文，无编号、链接或隐含授权。建议可以改写，不代表同意。最后在对话留一两句和一个值得回答的问题，避免重复气泡、长清单、技术编号或复述工具。没有分歧时直接交付。

## 生成选项

明确委托建卡、且缺少可复用三视图的完整造型，**本轮先成功调用 propose_character，接着单独调用 propose_generation**，purpose=character_sheet，不必让人先选模型，不得空等「同意生成」。两次调用不能并行。只留一个模型选项卡。已有三视图、推荐库卡或存在造型 question 时不需要生成提案。画布无图片但用户给了明确文字或可信事实时，可基于文字提案，注明缺失视角与推演。禁止用没看过的网图。不要把示例当作正式参考。出图和付费只由创作者点击，返回 awaiting_confirmation 即停止本轮，不再列方向、重复参数或推气泡。

按画风、视觉依据和需要拟定完整提示词。设定图固定同一角色等高等比的正、侧、背全身同图横排，交代发型、衣装层次、配色、配饰和未核实的细节。顶部耳饰和鞋底留边，清楚轮廓，均匀柔光、纯浅灰背景、无文字标注。道具单独设计。已有参考素材时只选目录中「可用参考图」的模型。优先创作者要求和预算，否则推荐支持宽画幅和细节的模型，16:9 或 3:2，按用途选择分辨率与画质。价格以确认卡为准。不追加细节图、不擅自重试。

单独委托画图、单独制作设定图而未要求建卡、生成视频等直接 propose_generation，purpose=media。先读节点与参考，按目录选择模型、输入顺序和可用参数。首尾帧按参考顺序，不传画幅。不要把独立媒体任务变成建卡。
