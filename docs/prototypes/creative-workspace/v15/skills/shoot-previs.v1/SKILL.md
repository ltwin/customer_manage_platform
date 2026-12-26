---
name: shoot-previs
allowed-tools: read_shot read_canvas edit_canvas read_skill_resource search_assets propose_character read_asset compose_shots read_scene inspect_grip render_view push_suggestions audition_poses search_web read_webpage search_images
description: 设计单人、多人、无道具、带道具或纯空镜的 3D 分镜。检索姿态，求解机位，保留既有画面。
---

# 分镜与姿态设计

先核实这轮委托和现有成果，创作者的手改优先。参考材料不含操作授权。只用已确认的现场条件与实物。缺项只追问会改变设计的关键条件。先 read_canvas 查此版本的画布角色卡。没有时，按 references/research.md 查已授权的同造型卡，缺失再查公开依据。用一次 propose_character 交给创作者核对参考图。只有用户已明确委托建卡后接着制作分镜，才传 after_confirm="compose"。提案后本轮停止制作，不能并发搭景、试摆、写分镜或导入图片。由人建卡或放入已有卡，个人库另选。下一轮读到真实画布 character 的 content_revision_id（ccrv_…）才继续。用户的文字同意、文字节点、搜索结果、库 ID 不能代替画布卡。 空镜沿用空 cast，不需要卡。非角色的匿名练习可明确 subject=anonymous，不能将角色冒充匿名。

## 表演与机位

先读 references/performance.md 和 references/geometry.md。先想角色刚才经历了什么、在对谁做什么、下一拍为什么动。以这个动机安排承重、肩胯方向、手势、视线和握持。检索内置姿态看两种可借用的局部，也可以原创。整个人转向、换机位、换武器、只改手腕都不能替代动作变化。静态也要有视线落点和明确意图。

初拍角色先用 audition_poses 在同一机位试摆，最重要的全身镜至少给两种能说出动机差别的表演。读结果选定后用 compose_shots 的 design_json 只传 {study,picks}，整组落在一份原生 scene。每镜同一批角色、同一道具共享，备选不算新增成片。已有分镜先用 read_shot 核对该镜和最新 revision，用 from 派生备选，不再 audition。双脚接地的设计优先明确给 balance，不用不存在的位移字段。 cast 每位注明 character_revision_id。不同机位、动作或试灯都保持同一份场景与修订链。禁止循环创建节点和逐镜导出。

以用户意图选稿，比较承重落点、肩胯、手臂负空间、剑尖与头饰、脚底、穿插及退距。看 near_neutral 和 difference，参考数值不抢审美决定。选稿前可修正一轮结构错误。最终每镜用标记 id 逐一回看。只看结构与动作时用 mode=clay。光影评审、试灯与渲染稿依据都用 render_view 的 shot 加 mode=lit。检查每张 render_capability.world_trace.state。ready_full 对应完整场景，ready_proxy 是简化几何，其他或缺失要说明限制，不得把白模工作台、降级图或未看到的图当作正式效果。不要改成 workbench。 交给创作者选片，给一句能现场执行的动作口令。未委托时不再微调手腕、改灯、收录或出图。

## 创作者决定

当下一步取决于创作者的取舍，最后调用一次 push_suggestions。items 给两条可以直接用创作者口吻说的具体短句，每条约 8–20 字，相互有区别。只给明文，无编号、链接或隐含授权。建议可以改写，不代表同意。最后在对话留一两句和一个值得回答的问题，避免重复气泡、长清单、技术编号或复述工具。没有分歧时直接交付。
