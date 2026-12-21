//go:build cgprototype

package creativeagent

import (
	"context"
	_ "embed"
	"encoding/json"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
)

// This build has no production document IDs. Keep the actual conversation,
// plan, Skill and journal tools; bind document operations to the owning editor.
//
//go:embed instructions/cg-editor.md
var assistantInstruction string

type editorTool struct {
	h    *runtimeHandler
	info *schema.ToolInfo
}

func (t editorTool) Info(context.Context) (*schema.ToolInfo, error) { return t.info, nil }
func (t editorTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	host, ok := t.h.service.editor.(*editorHost)
	if !ok || !json.Valid([]byte(raw)) {
		return "", refuseTool("当前工程不可用")
	}
	batch, _ := t.h.current.get()
	return host.invoke(ctx, t.h.scope.AccountID(), t.h.held.RunID, toolStepFrom(ctx), batch, t.info.Name, json.RawMessage(raw))
}

type fields = map[string]*schema.ParameterInfo

func agentToolDefinitions() []agentToolDefinition {
	var defs []agentToolDefinition
	for _, d := range canvasToolDefinitions() {
		switch d.entry.Key {
		case loadSkillTool, readSkillTool, searchSkillsTool, readResultTool, readHistoryTool, updatePlanTool:
			defs = append(defs, d)
		}
	}
	str := func(desc string, choices ...string) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.String, Desc: desc, Enum: choices}
	}
	num := func(desc string) *schema.ParameterInfo { return &schema.ParameterInfo{Type: schema.Number, Desc: desc} }
	flag := func(desc string) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Boolean, Desc: desc}
	}
	list := func(item *schema.ParameterInfo) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Array, ElemInfo: item}
	}
	obj := func(props fields) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Object, SubParams: props}
	}
	coords := func() *schema.ParameterInfo { return list(num("相对坐标 0 到 1")) }
	id := func() *schema.ParameterInfo { return str("read_workspace 返回的当前对象编号") }
	add := func(key, title, desc, effect string, params fields, required ...string) {
		defs = append(defs, editorDefinition(key, title, desc, effect, params, required...))
	}

	add("read_workspace", "读取当前作品", "读取当前编辑器、图层、选区、参考、主体、场景物件、灯光、机位及候选状态。只返回结构数据与观察记录。", "read_only", fields{"observation": str("可选，记录刚才最后一张预览的简短观察，最多 300 字。不要猜测未看到的内容。")})
	defs = append(defs, editorDefinition("view_artwork", "回看画面", "按需查看当前工程的预览。", "read_only", previewFields(previewSources)))
	add("ask_artist", "询问创作者", "给出可跳过的选择，等待答复。用于有明显差异的方案、缺少素材或耗时的增强步骤，不代替素材外发和计费确认。", "read_only", fields{
		"question": str("问一件事，说明取舍"), "options": list(str("简短选项")),
	}, "question", "options")
	add("switch_view", "切换编辑器", "只切换视图，保留 2D 原稿，不更新图层或生成。首次打开 3D 后读取真实场景。", "write", fields{"view": str("目标", "2d", "3d")}, "view")
	add("select_region", "设置图像选区", "在 2D 设置可编辑范围。rectangle/ellipse 给出左上右下，polygon 至少三点，point 点选主体，operation=add 加选。protect 把当前选区加入保护蒙版并选中其余画面，仅传 shape 和 version。clear 只清选区。坐标按画幅归一。", "write", fields{
		"shape":  str("选择方式", "rectangle", "ellipse", "polygon", "point", "portrait", "protect", "clear"),
		"points": list(coords()), "operation": str("与已有选区的关系", "replace", "add", "subtract"),
	}, "shape")
	add("place_image", "置入图层", "2D 从本机素材新建可编辑图层。原图透明度及变换来源保留。", "write", fields{
		"reference": id(), "name": str("图层名"), "fit": str("尺寸适配，默认原尺寸", "native", "contain", "cover"), "center": coords(),
	}, "reference")
	add("set_layer_link", "设置图层联动", "在 2D 对 sceneLinks 的指定图层设置动态关联或冻结。仅在创作者明确要求时改变联动方式，保持已有像素。", "write", fields{
		"target": id(), "mode": str("联动方式", "live", "frozen"),
	}, "target", "mode")
	add("prepare_layer", "准备图层", "在 2D 对 renderPass 用 paint 或 clip 新建普通或剪贴绘画层，copy 复制并栅格化。仅明确要求时 rasterize 原地转独立像素并断开关联。对 canReissue 的像素层用 reissue 从当前场景另存新渲染，不会覆盖原层。", "write", fields{
		"target": id(), "action": str("图层操作", "paint", "clip", "copy", "rasterize", "reissue"), "hide_original": flag("仅 reissue 可用，默认保留原图层显示状态"),
	}, "target", "action")
	add("edit_layer", "调整图层", "在 2D 修改一个未锁定图层。选中、改名、开关显示或调整不透明度，可撤销。", "write", fields{
		"target": id(), "name": str("图层名"), "visible": flag("显示"), "opacity": num("不透明度 0 到 1"), "select": flag("选中该层"),
	}, "target")
	add("bind_reference", "关联设定图", "将已导入的参考图关联给一个物件或 2D 自由创作。不会上传图片。", "write", fields{
		"reference": id(), "target": str("物件编号或 free"), "remove": flag("仅取消此关联"),
		"view":   str("该图相对这个物件的视角", "主视图", "侧面", "背面", "三视图", "细节", "风格"),
		"intent": str("设定图用途", "提取道具主体", "按实拍质感重绘", "仅借几何轮廓", "材质对齐画布"),
	}, "target", "reference")
	add("make_candidate", "制作图像候选", "在 2D 制作一个候选。local 仅调光。nb3 在 maskRequired 时必须有有效蒙版，默认优先局部裁片附全图参考。展示实际发送内容和费用，等创作者确认才生成。不会直接采用。", "generate", fields{
		"engine": str("引擎", "local", "nb3"), "prompt": str("画面修改要求"), "area": str("场照始终用 selection，全幅改背景先保护主体。空白创作可用 full", "selection", "full"), "crop": flag("默认省略，沿用工作台设置。仅允许发送局部时传 true 排除全图。false 指定全幅底图，仍按蒙版写入"), "target": str("free 或已绑定的物件，默认当前目标"),
	}, "engine", "prompt", "area")
	add("review_candidate", "处理候选", "按 candidate.actions 操作。apply 采用当前候选，discard 放弃。原稿已改时先预览，经明确同意用 insert 独立置入，不替换旧层。", "write", fields{
		"target": id(), "action": str("处理方式", "apply", "insert", "discard"),
	}, "target", "action")
	add("export_artwork", "导出成片", "经创作者确认后在本机下载当前 2D 画面 PNG，保持原尺寸。", "write", fields{})
	add("match_camera", "调整摄影机", "3D 机位匹配。可用本机估计起步，或仅指定几项。roll 顺时针荷兰角，pitch 正值仰拍。遵守已锁定项。", "write", fields{
		"estimate": flag("本机估计"), "roll": num("度"), "pitch": num("度"), "yaw": num("度"), "focal": num("焦距 mm"), "altitude": num("相机高度 m"), "anchor": coords(),
	})
	add("add_element", "提取图像元素", "3D 从原片、选区、图层或参考提取独立主体。原片用 point 归一坐标点选、portrait 提取人像，或用当前 selection。layer 与 reference 指定 target，默认沿用透明通道，需要从同一素材提取多个主体时可分别传相对该图的 point。relight 仅补光保留已有投影，block 只遮挡，free 独立摆放，参考仅限 free。", "write", fields{
		"source": str("来源", "point", "portrait", "selection", "layer", "reference"), "target": id(), "point": coords(), "placement": str("用途", "free", "relight", "block"),
	}, "source", "placement")
	add("extract_subjects", "批量提取主体", "在一份素材上按名称和独立蒙版创建一组实例。坐标相对原图左上角，0 到 1。每个主体只给 point 供本机分割，或给 polygon 多边形。添加前在本机展示每个裁片供确认。同一个体可包含多个部件，按创作需要拆分。", "write", fields{
		"source": str("原片或素材类型", "plate", "layer", "reference"), "target": str("layer 和 reference 需要来源编号，plate 不传"),
		"placement":  str("独立摆放，原位补光，或只遮挡。参考图只能 free", "free", "relight", "block"),
		"subjects":   list(obj(fields{"name": str("主体名称"), "point": coords(), "polygon": list(coords())})),
		"frontFirst": flag("仅明确前后关系时按前到后排序并分配重叠像素。不会改空间深度。"),
	}, "source", "placement", "subjects")
	add("add_geometry", "搭建几何与布景", "添加普通几何、接影面、指定主体的手工投影代理，或一次建立影棚。单件可选位置和尺寸。", "write", fields{
		"kind":  str("物件类型", "ground", "wall", "pillar", "box", "stairs", "sphere", "cylinder", "studio"),
		"owner": str("关联主体，限几何投影代理"), "name": str("名称"), "position": list(num("局部坐标，米")), "size": list(num("宽、高、深，米")), "visible": flag("入镜"),
	}, "kind")
	add("edit_object", "调整场景物件", "修改 3D 物件。position 是局部位置，rotation 为 XYZ 角度，scale 为三轴倍率。visible 只管入镜，另有投影、接影、遮挡。", "write", fields{
		"target": id(), "name": str("名称"), "select": flag("选中"), "position": list(num("米")), "rotation": list(num("角度")), "scale": list(num("缩放")),
		"visible": flag("入镜"), "cast": flag("投影"), "receive": flag("接影"), "block": flag("遮挡"), "enabled": flag("整体启用"), "ground_point": coords(),
		"height": num("图像元素的实物高度，米。保持落点，单独设置"), "camera_depth": num("图像元素距机位的纵深，米。保持投影位置与画幅，单独设置"),
	}, "target")
	add("set_render_engine", "切换渲染器", "按创作者要求在 3D 中设置合成预览与输出引擎，保留 2D 图层。实时 GI 支持 indirect 间接光和 reflection 反射验图，需要更长渲染时间。", "write", fields{"engine": str("渲染引擎", "workbench", "realtime_gi")}, "engine")
	add("edit_light", "场景布光", "用 target 调整场景灯具或用 kind 新增一盏灯。角度定义按场景属性面板，方向光 90 度为侧光。", "write", fields{
		"target": id(), "kind": str("新增灯类型", "directional", "point", "spot", "area"), "intensity": num("非负亮度"), "color": str("十六进制 #rrggbb"),
		"azimuth": num("方位，度"), "elevation": num("仰角，度"), "cast": flag("产生阴影"), "position": list(num("位置，米")),
	})
	subject := func(key, title, desc string, params fields, required ...string) {
		params["subject"] = id()
		add(key, title, desc, "write", params, append(required, "subject")...)
	}
	subject("fit_volume", "拟合投影体积", "按蒙版生成封闭网格，保留投影总开关。可选局部调节点，xy 从裁片左上归一。", fields{
		"depth": num("厚度/裁片短边 0.02 到 2"), "shift": num("前后偏移 -1 到 1"), "roundness": num("圆润 0 到 1"),
		"pins": list(obj(fields{"x": num("横坐标"), "y": num("纵坐标"), "radius": num("作用半径 0.02 到 1"), "depth": num("倍率 0.05 到 3"), "shift": num("朝镜头为正 -1 到 1")})),
	})
	subject("set_shadow", "切换主体投影", "off 仅关外投影。其他方式会开启外投影。仅开关模型用 adjust_proxy 的 active。", fields{"mode": str("投影方式", "off", "card", "volume", "linked", "mesh")}, "mode")
	subject("set_proxy_view", "从参考准备建模视图", "把现有本机参考放入主体的一个视图槽。three 按正面、左侧、背面等分横排图。只改草稿，不外发。", fields{
		"view": str("方向，swap 与上次补图前的整套视图交换", "front", "left", "back", "right", "three", "swap"), "reference": str("除 swap 外必填参考图编号"),
	}, "view")
	subject("generate_proxy", "准备几何代理", "每次仅执行一个获确认的计费操作。views 用 Tripo 补图，nb3 用 NB3 补图，single 仅用原片裁片，multi 用视图槽中正面及至少另一张图生成模型。不能自动采用。", fields{
		"step": str("本次用途", "views", "nb3", "single", "multi"), "faces": num("三角面上限，快速 100000、精细 350000（默认），1000000 或 2000000 额外启用付费 Ultra 几何增强，须明确说明并确认"), "notes": str("仅 nb3，600 字内的具体遮挡补全和结构要求。不能改变布局。"), "guides": flag("仅 nb3，额外发送本主体视图槽中全部设定图供补图参考，默认关闭"),
	}, "step")
	subject("resume_proxy", "继续查询代理任务", "只对 paused 任务恢复查询，不重提生成。", fields{})
	subject("apply_proxy", "采用几何代理", "采用已有的待审核模型，先确认。保留投影开关。", fields{"append": flag("作为额外部件叠加，默认停用旧版并保留")})
	subject("add_proxy_part", "叠加基本体代理", "本机创建当前主体的几何部件并启用，保留原有部件，不生成。调整时按回执的部件号传给 adjust_proxy。", fields{"kind": str("形状", "box", "sphere", "cylinder", "cone")}, "kind")
	subject("repair_proxy", "修正几何部件", "仅明确要求时，按裁片归一坐标穿透选中部件的前后面，局部隐藏或拆成新部件。未自动封口，确认后生效。restore 只恢复该部件的隐藏面。", fields{"part": num("从 1 开始"), "action": str("处理方式", "trim", "split", "restore"), "points": list(coords()), "radius": num("裁片宽度比例 0.001 到 0.5")}, "part", "action")
	subject("adjust_proxy", "调整几何代理", "调整已绑定的 GLB。active 启停整个模型，enabled 仅控制指定部件。不会修改灯光、投影总开关或触发生成。用户要求校正内部结构时，先查看 proxy_features，单独传 part 和 landmarks，每对 [模型x,模型y,照片x,照片y]，两图分别以左上角为原点，0 到 1，最多 32 对，确认后采用。", fields{
		"active": flag("整个模型是否参与合成。停用恢复此前形体，保留模型、部件组合和参数"),
		"part":   num("部件序号从 1 开始"), "partCast": flag("此部件提供外投影"), "partShade": flag("此部件提供受光结构"), "partBlock": flag("此部件提供本体遮光和机位深度"), "enabled": flag("叠加这个部件"), "realign": flag("重置此部件并重新匹配当前机位及轮廓"),
		"x": num("水平偏移相对裁片宽度，-1 到 1"), "y": num("向下偏移相对高度，-1 到 1"), "z": num("朝镜头偏移相对短边，-1.5 到 1.5"),
		"scale": num("整体倍率 0.02 到 2.5"), "width": num("宽度倍率 0.05 到 2.5"), "height": num("高度倍率 0.05 到 2.5"), "depth": num("厚度倍率 0.01 到 3"),
		"yaw": num("左右转动角度"), "pitch": num("俯仰角度"), "roll": num("画面角度"),
		"landmarks": list(list(num("模型与照片对应坐标"))), "reach": num("特征点影响半径，按裁片长边 0.02 至 1，默认 0.18"),
		"pin":   list(num("局部控制点 [x,y,dx,dy,dz,radius]。相对当前主体裁片左上角，xy 和平移按宽高，深度按短边，增量 -1 到 1，半径按长边 0.02 到 1")),
		"fixed": flag("固定点不位移且阻止周边变形，配合 pin 使用"), "pinIndex": num("改动现有控制点，从 1 开始，省略则新增"), "removePin": num("移除指定控制点，从 1 开始"),
		"fusion": str("表面策略，自适应、贴图、模型结构、手动、纯网格", "auto", "photo", "model", "manual", "mesh"),
		"detail": num("局部细节强度 0 到 2"), "detailScale": num("分离尺度 0.25 到 4"), "spatial": flag("使用模型受光位置，与深度遮挡独立"),
		"meshDepth": flag("用模型深度判断前后关系"), "grounded": flag("将底部前缘对到主体支撑面，悬空物件关闭"), "normals": num("模型大结构影响，0 到 1。auto 中用作上限，manual 中用作固定结构比例"), "occlusion": num("自身遮光 0 到 1"),
		"fringe": num("原片补边投影 0 到 1"), "transmission": num("半透明边缘透光 0 到 1"),
	})
	subject("paint_proxy_mask", "手绘受光范围", "仅对同时有几何代理与贴图的主体。沿用裁片左上归一坐标。photo 优先用贴图并屏蔽局部模型受光位置和自身遮光，model 偏向模型结构，reset 擦除，clear 清空。保留外投影与机位遮挡。不可改画已保护区域。", fields{
		"action": str("处理方式", "photo", "model", "reset", "clear"), "points": list(coords()), "radius": num("裁片宽度比例 0.001 到 0.5"), "softness": num("柔边 0 到 1"), "opacity": num("强度 0.01 到 1"),
	}, "action")
	subject("set_normals", "设置受光法线", "切换法线来源，map 需要已有法线图。停用贴图可切回 normalFallback 或 flat，保留贴图与各来源的结构设置。", fields{
		"source": str("法线来源", "flat", "silhouette", "map"), "relief": num("起伏强度 0 到 3"), "flipX": flag("翻转左右"), "flipY": flag("翻转上下"), "occlusion": num("拟合体积自身遮光 0 到 1，0 关闭"),
	}, "source")
	subject("set_light", "关联主体和灯", "设置指定物件和单灯或灯组之间的受光、投影和贡献。subject 可为图像元素或 3D 几何体，light 接受灯或灯组编号。", fields{"light": id(), "lit": flag("受光"), "cast": flag("投影"), "weight": num("补光倍率 0 到 4")}, "light")
	add("edit_light_group", "编辑灯组", "按灯的编号编组。互斥归属，已有灯具保持原位。create 提供 name 和 lights，assign 提供 target 和 lights，remove 提供 lights，update 提供 target 及 name 或 gain，dissolve 只解散组。", "write", fields{
		"action": str("操作", "create", "assign", "remove", "update", "dissolve"), "target": id(), "lights": list(id()), "name": str("灯组名称"), "gain": num("整组强度倍率 0 到 4"),
	}, "action")
	add("inspect_lighting", "预览单灯或灯组", "在当前机位临时独看指定灯或灯组。省略 target 恢复全部。isolated 为真时只看图像补光层。不改变正式回传。", "write", fields{"target": id(), "isolated": flag("仅看补光")})
	subject("paint_light_mask", "局部补光保护", "在主体裁片的局部坐标绘制保护笔迹或擦回。指定 light 只处理单灯，省略影响全部补光。clear 清空所选范围。", fields{
		"light": id(), "action": str("操作", "protect", "restore", "clear"), "points": list(coords()), "radius": num("按主体裁片宽度取半径 0.001 到 0.5"), "softness": num("柔边 0 到 1，默认 0.6"), "opacity": num("笔迹强度 0.01 到 1"),
	}, "action")
	subject("set_receiver", "设置接影范围", "按接影物件决定主体是否投影到它上面。", fields{"receiver": id(), "cast": flag("允许投影")}, "receiver", "cast")
	subject("set_gain", "调整补光", "控制主体总补光强弱。", fields{"gain": num("补光倍率 0 到 4")}, "gain")
	subject("prepare_nb3_normal", "准备云端法线", "仅应明确要求准备。采用前先看结果，本次发送内容和计费另行确认。", fields{})
	subject("apply_normal", "采用主体法线", "采用当前主体等待审核的法线候选。", fields{})
	add("send_structure", "回传物件结构", "回到 2D，按机位回传白模、深度和物件设定。省略 target 包含所有入镜物件。仅回传参考，不生成。", "write", fields{
		"target": id(), "strict": flag("严格结构"), "lighting": flag("用场景灯和投影引导生成，按当前引擎额外渲染光影参考"),
		"keep_selection": flag("默认保留已有 2D 选区。无选区时用投影轮廓。明确同意改用轮廓时才传 false"),
	})
	add("render_layers", "回传合成图层", "在 3D 按要求用 linked 更新已有可见关联层，默认跳过隐藏与冻结。保留 2D 参数和显示状态。只检查时用 view_artwork 的 update。首次或明确要求重新分层时用 all、shadows 或 lights。", "write", fields{
		"passes": str("回传内容", "all", "shadows", "lights", "linked"), "split": str("分层方式", "combined", "light", "object", "group"),
		"include_hidden": flag("仅 linked，创作者明确要求连隐藏层一起更新时传 true。仍跳过冻结。不与 target 同用"),
		"target":         str("仅 linked，明确要求只更新一次的 sceneLinks.layer 编号，可为隐藏或冻结层。保持其显示与冻结状态"),
		"channel":        str("可选，passes=lights 时仅更新此灯或组编号的补光，需指定对应的 light 或 group 拆分"), "subject": str("可选，在 channel 内限定单个主体编号"),
	}, "passes")
	return defs
}

func editorDefinition(key, title, desc, effect string, params fields, required ...string) agentToolDefinition {
	if effect != "read_only" {
		params["version"] = &schema.ParameterInfo{Type: schema.String, Desc: "最近一次 read_workspace 或上个工具回执的 version。画面改变时需重新读取。"}
		required = append(required, "version")
	}
	for _, k := range required {
		params[k].Required = true
	}
	impact := 1
	if effect == "read_only" {
		impact = 0
	}
	return agentToolDefinition{
		entry:     ToolEntry{Key: key, DisplayName: title, EffectClass: effect, Version: 1, MaxImpact: impact},
		resources: func(string, map[string][]string, bool) []resource { return wholeRun() },
		bind: func(h *runtimeHandler) tool.InvokableTool {
			return editorTool{h: h, info: &schema.ToolInfo{Name: key, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(params)}}
		},
	}
}
