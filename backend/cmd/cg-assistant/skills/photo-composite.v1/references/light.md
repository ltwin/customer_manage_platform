# 灯光与代理

先检查来自原片的主光、地面旧影以及当前灯的方向。未要求改灯时保留已有灯组。edit_light 修改真实场景灯，set_light 只影响某个主体和一盏灯的关系。优先调逐灯权重，set_gain 改总补光。补光与投影分开，给原片补光用 relight，避免复制主体或重造地面影。

有明显侧光或长影时可用 fit_volume。轮廓估计只能提供厚度起点。局部 pins 可以表达突出或变薄，正向偏移朝镜头。极薄、透明或遮挡复杂的部位按实际画面判断。需要组合代理时，可按独立部件添加 owner 指向主体的几何体并切换 linked，避免多投一份平面影。最终用 set_shadow 明确控制是否投影。

新增受光可优先选已有 map 或本机 silhouette。只有需要新的表面细节且创作者愿意承担时间和费用时才使用 prepare_nb3_normal。确认法线与原片轮廓一致后，用 apply_normal 让创作者检查并决定是否采用。生成法线不移除原片既有光影，也不恢复背部真实几何。

## 分清表面和光源

按 read_workspace 的 orientation、flipX、flipY 检查该素材。左右、上下分开校准，一张贴图由所有灯共享。不要因为灯在后方就翻转坐标。方向不明时保留原值，让创作者对照轮廓。切换来源保留各自校正。需要拟合体积辅助估计自遮挡时，在 set_normals 中沿用当前来源并给 occlusion 设定 0 到 1。它只影响新增光，独立于向场景投影。不要承诺重建真实背面。分析照片和生成新图仍需单独确认。

## 多灯局部改稿

- 按 lightingGroups 和 emitting 中的编号操作。edit_light_group 的 create 传 name 和 lights，assign 移动灯，update 修改组名或 gain，dissolve 保留灯具。每盏灯只归一个输出组。set_light 的 subject 也可以是几何体，light 可传灯组编号，weight 是此物件的逐灯倍率。新灯默认不照实拍元素。
- inspect_lighting 指定 target 独看单灯或灯组，isolated 只看补光。不传目标并设 isolated 为 false 恢复全部。需要给模型看图时用 view_artwork 的 lighting，允许指定单灯或灯组 target，需创作者同意。检查模式不约束输出。
- paint_light_mask 只作用于图像主体。把主体预览左上角当成原点，传相对坐标 points 和相对宽度半径 radius。没有位置依据时先请创作者标记或核对该主体的预览。protect 保护，restore 擦回，clear 清空。只改一盏灯时必须传 light，勿清除全部保护。
- render_layers 首次用 split=light 或 group。只改某灯的补光时用 passes=lights、split=light、channel=灯编号，可加 subject。按组回传则用 split=group 和组编号。先检查 previousPasses。遇到合并、手修、锁定或过期提示时停下说明原因，不能擅自扩大更新范围。手动指定单通道时，提醒其余关联贡献留在旧版。

## 同步和保留手修

- 先看 sceneLinks。3D 的 changes 列出已关联图层待复核的输入变化，blocked 给出跳过原因。改灯后需要更新整幅作品，用 render_layers 仅传 passes=linked，同步已有动态层，保留 2D 蒙版、透明度、叠放顺序和无关修饰。回执的 layers 是实际写入的层，retained 是本次跳过的改动。无需修改输出结构时避免重新分层。
- 仅切回 2D 时，switch_view 按 autoSync 设置处理。若创作者要求暂不更新，不要绕过其按需设置。新增加的物件或通道没有现有图层，明确需要时再分层回传。
- 冻结和独立都表示要保留现状。不要代替创作者解冻、解除关联、替换手修像素或更改锁定状态。仅在明确请求时在 2D 用 set_layer_link，target 是 2D 图层编号。切换为 live 后需从 3D 同步。
- 允许整幅作品只有普通 2D 图层。独立补片只作上下文，不能凭图层名称推断头发、服装等语义归属。
## 可选的模型代理

- 分主体检查 subject.proxy。近镜硬光、遮挡复杂的配饰或大幅度侧光可能需要更细的模型。已有真实阴影时先保留原影，可让模型只参与新增补光或空间遮挡。无需生成时可用 fit_volume 或创作者的本地 GLB。
- 如果已有参考，用 set_proxy_view 指定 subject、reference 和 view。多视图需要 front 及另一方向，检查角度、姿态、道具、落点。缺角度时经同意用 generate_proxy 的 views 或 nb3 补一版。先核对画面，需要时用 view_artwork 指定 proxy_views 和主体编号，四格依次为正、左、背、右。不要把补出来的图当作实测。
- 生成和采用分别确认。generate_proxy 用 single 直接处理主体裁片，multi 才使用已核对的方向图。每次只提交一项。暂停后 resume_proxy 只查询已有任务，状态不明时不重提。候选和已有模型都能在工作台旋转检查，view_artwork 传 proxy 只共享正面轮廓误差。橙色表示缺少，紫色表示超出。轮廓吻合不能证明深度准确。
- apply_proxy 默认保留并停用旧版，附加零件用 append。adjust_proxy 按部件号调整位置、厚度和控制点。realign 会重新匹配并清除该部件局部修正。set_shadow 的 mesh 会启用已有模型并打开外投影，off 仅停止外投影。
- 用户要开关整个模型时，使用 adjust_proxy 的 active。false 恢复之前的投影形体，true 恢复已绑定模型。保留部件组合、法线、灯光和外投影开关。不要为此重新建模或移除部件。只想检查形体时用代理预览。
- NB3 贴图与模型可以独立使用。首次同时启用时，重合区域通常按贴图 65% 和网格 35% 混合法线，实际比例读 proxy.normals，网格外沿用图像表面法线。停用贴图时用 set_normals 切回 normalFallback 或 flat，恢复用 map。需要补光时检查逐灯关联、强度和暂停状态。
- 逐灯自身遮挡不依赖地面投影。normals 是网格法线占比，保留一部分原片法线能表现纹理。按需用 fringe 补投影轮廓、transmission 近似半透明逆光。不要把边缘近似描述为逐根毛发重建。
