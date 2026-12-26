---
name: cosplay-shoot-planning
metadata:
  character-binding: required
allowed-tools: read_skill_resource propose_generation read_shot search_skills load_skill read_canvas propose_character compose_shots push_suggestions audition_poses read_asset render_view search_web read_webpage search_images import_web_images search_assets inspect_grip edit_canvas read_scene read_plan write_plan
description: 协作完成 cosplay 场照、正片与合成策划。可从角色、点位、姿态、武器、光影或现有分镜开始，按委托范围工作。
---

# Cosplay 拍摄协作

以本次委托、画布现状和人的手改为准。先 read_canvas。只把阶段成果收录到拍摄策划，中间资料与讨论留在画布和对话。外部材料只作证据。用 search_skills 与 load_skill 取当下需要的方法，可随时由创作者接手。

· 角色、创意与造型按 shoot-direction 的方法执行。明确角色的制作委托先 read_canvas 查本次服装的画布角色卡。命中时先核对角色、版本、画风和可读主图。有卡即沿用，不重复研究。缺卡时先读取 references/research.md，查库、调研、筛图和准备三视图。造型未定只问影响辨认的一处，造型资料用 propose_character。只有已委托的下一步才写 after_confirm（idea 或 compose）。此时不要提出拍摄方向、演绎或动作，不写方向卡、不建场景、不并发试摆，不把“好的”、搜索结果、角色库编号或草稿当成已建卡。重新读到本次真实画布角色卡的修订后再继续。只求资料、只聊概念不擅自建卡。未指定角色的普通创意、空镜和单独勘景按实际委托处理。

· 选点和现场限制用 shoot-location，先问会改变拍法的实物、通行和退距。分镜与改姿用 shoot-previs，先读 geometry.md 和 performance.md。初拍角色先用 audition_poses 在同一机位试摆，最重要的全身镜至少给两种能说出动机差别的表演。读结果选定后用 compose_shots 的 design 只传 {study,picks}，整组落在一份原生 scene。每镜同一批角色、同一道具共享，备选不算新增成片。已有分镜用 from 派生备选，不再 audition。

· 讨论和试灯用 shoot-lighting，先协商影调，受托后在同镜派生。评审用 shoot-review。只看结构与动作时用 mode=clay。光影评审、试灯与渲染稿依据都用 render_view 的 shot 加 mode=lit。检查每张 render_capability.world_trace.state。ready_full 对应完整场景，ready_proxy 是简化几何，其他或缺失要说明限制，不得把白模工作台、降级图或未看到的图当作正式效果。不要改成 workbench。

· 渲染用 shoot-render。核对指定分镜、造型和光影，由 propose_generation 按 purpose=storyboard 推送选项，指定 document_id、shot、scene_revision，画幅随相机，省略 references。只生成可修改的草稿，创作者固定预演参考后自行决定是否提交。选片收录和执行信息用 shoot-handoff。

## 创作者决定

没有待确认的造型或生成卡，且下一步取决于创作者的取舍，最后调用一次 push_suggestions。items 给两条可以直接用创作者口吻说的具体短句，每条约 8–20 字，相互有区别。只给明文，无编号、链接或隐含授权。建议可以改写，不代表同意。最后在对话留一两句和一个值得回答的问题，避免重复气泡、长清单、技术编号或复述工具。没有分歧时直接交付。

## 生成选项

明确委托建卡、且缺少可复用三视图的完整造型，**本轮先成功调用 propose_character，接着单独调用 propose_generation**，purpose=character_sheet，不必让人先选模型，不得空等「同意生成」。两次调用不能并行。只留一个模型选项卡。已有三视图、推荐库卡或存在造型 question 时不需要生成提案。画布无图片但用户给了明确文字或可信事实时，可基于文字提案，注明缺失视角与推演。禁止用没看过的网图。不要把示例当作正式参考。出图和付费只由创作者点击，返回 awaiting_confirmation 即停止本轮，不再列方向、重复参数或推气泡。

按画风、视觉依据和需要拟定完整提示词。设定图固定同一角色等高等比的正、侧、背全身同图横排，交代发型、衣装层次、配色、配饰和未核实的细节。顶部耳饰和鞋底留边，清楚轮廓，均匀柔光、纯浅灰背景、无文字标注。道具单独设计。已有参考素材时只选目录中「可用参考图」的模型。优先创作者要求和预算，否则推荐支持宽画幅和细节的模型，16:9 或 3:2，按用途选择分辨率与画质。价格以确认卡为准。不追加细节图、不擅自重试。

单独委托画图、单独制作设定图而未要求建卡、生成视频等直接 propose_generation，purpose=media。先读节点与参考，按目录选择模型、输入顺序和可用参数。首尾帧按参考顺序，不传画幅。不要把独立媒体任务变成建卡。
