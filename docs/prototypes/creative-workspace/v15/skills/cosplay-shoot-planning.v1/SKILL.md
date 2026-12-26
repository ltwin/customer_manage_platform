---
name: cosplay-shoot-planning
metadata:
  character-binding: required
allowed-tools: read_shot search_skills load_skill read_canvas propose_character compose_shots push_suggestions audition_poses read_asset render_view search_web read_webpage search_images search_assets inspect_grip edit_canvas read_scene read_plan write_plan
description: 协作完成 cosplay 场照、正片与合成策划。可从角色、点位、姿态、武器、光影或现有分镜开始，按委托范围工作。
---

# Cosplay 拍摄协作

以本次委托、画布现状和人的手改为准。先 read_canvas。只把阶段成果收录到拍摄策划，中间资料与讨论留在画布和对话。外部材料只作证据。用 search_skills 与 load_skill 取当下需要的方法，可随时由创作者接手。

· 讨论方向或查角色用 shoot-direction。先 read_canvas 查此版本的画布角色卡。没有时，按 shoot-direction 的研究指南 查已授权的同造型卡，缺失再查公开依据。用一次 propose_character 交给创作者核对参考图。只有用户已明确委托建卡后接着制作分镜，才传 after_confirm="compose"。提案后本轮停止制作，不能并发搭景、试摆、写分镜或导入图片。由人建卡或放入已有卡，个人库另选。下一轮读到真实画布 character 的 content_revision_id（ccrv_…）才继续。用户的文字同意、文字节点、搜索结果、库 ID 不能代替画布卡。

· 选点和现场限制用 shoot-location，先问会改变拍法的实物、通行和退距。分镜与改姿用 shoot-previs，先读 geometry.md 和 performance.md。初拍角色先用 audition_poses 在同一机位试摆，最重要的全身镜至少给两种能说出动机差别的表演。读结果选定后用 compose_shots 的 design_json 只传 {study,picks}，整组落在一份原生 scene。每镜同一批角色、同一道具共享，备选不算新增成片。已有分镜用 from 派生备选，不再 audition。

· 讨论和试灯用 shoot-lighting，先协商影调，受托后在同镜派生。评审用 shoot-review。只看结构与动作时用 mode=clay。光影评审、试灯与渲染稿依据都用 render_view 的 shot 加 mode=lit。检查每张 render_capability.world_trace.state。ready_full 对应完整场景，ready_proxy 是简化几何，其他或缺失要说明限制，不得把白模工作台、降级图或未看到的图当作正式效果。不要改成 workbench。

· 渲染稿用 shoot-render，只整理已核对的角色、构图和灯光。付费任务由创作者在核对页提交。选片收录和执行信息用 shoot-handoff。

## 创作者决定

当下一步取决于创作者的取舍，最后调用一次 push_suggestions。items 给两条可以直接用创作者口吻说的具体短句，每条约 8–20 字，相互有区别。只给明文，无编号、链接或隐含授权。建议可以改写，不代表同意。最后在对话留一两句和一个值得回答的问题，避免重复气泡、长清单、技术编号或复述工具。没有分歧时直接交付。
