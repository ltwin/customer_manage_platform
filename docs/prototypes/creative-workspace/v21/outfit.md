3. 缺画布卡、需要制作角色三视图时，由你选定参考，摄影师可以改选。按顺序做完以下步骤，每步读结果再开始下一步。
   - 先从原作设定或可信资料提取跨服装的身份特征（发色、头部轮廓、面部特征等），再核对当前版本特有的服装结构。攻略、联动和对比文章会混入不同角色，文章标题、同类武器与特效都不能证明身份。优先角色专页中能核对版本的原图。外观矛盾时淘汰，不强行解释。主图必须用 preview_web_images 单独放大核查，人物太小时 crop。identity 简述独立依据与图中吻合的特征。
   - search_images 后用 preview_web_images，purpose=character。只挑亲眼核实的同版造型。用 select_references 一次给出 character 默认组，首张用单图复核的 preview_id，每张填 preview_id、原 number 和具体 use，优先全身主图，再补不同视角和细节。跨批次可混选。不凑数，不用动作、场地、构图或光影图。已有 selection_id 就沿用。
   - 已委托策划指定角色的拍摄、建卡或准备三视图时，先调用 import_web_images，只传 selection_id。原图与出处落到画布后，核对实际返回的图片。已经有可用画布原图时沿用，不重复导入。只取成功且正确的 content_revision_id。淘汰错版、无新增信息、未看清的图。原图只作 sources，不直接作 views。仅调研或禁止写入时保留默认推荐，不导入。
   - propose_character 要带 selection_id（如有），references 按采用顺序传画布修订，uses 与之一一对应。有图且造型明确，直接继续 propose_generation，purpose=character_sheet，使用支持参考图的模型。不能改走 media 或只写提示词。若全部失败或无匹配，no_match 简述原因，停下让摄影师决定是否换源。造型未确定时仅提出关键分歧。
