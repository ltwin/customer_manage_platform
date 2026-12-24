package creativeagent

import (
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

// The gateway closes every object and does not accept oneOf. Publish the
// union of allowed fields; each operation's decoder checks the exact subset.
func (p imageFields) add(kind schema.DataType, keys string) {
	for _, k := range strings.Fields(keys) {
		p[k] = &schema.ParameterInfo{Type: kind}
	}
}

func imageOperation() *schema.ParameterInfo {
	op := imageChoices("rename update_layers add_layers translate duplicate_layers reparent_layers group ungroup remove_layers mask resize_canvas select set_context sample fill bucket gradient invert brush erase burn dodge load_mask apply_mask copy_selection merge crop place transform repaint revert_run reapply_run resolve_conflict")
	point := func() *schema.ParameterInfo {
		return imageObject(imageFields{"x": {Type: schema.Number}, "y": {Type: schema.Number}}, "x", "y")
	}
	sample := point()
	sample.SubParams["pressure"] = &schema.ParameterInfo{Type: schema.Number, Desc: "0 到 1"}
	sample.SubParams["time"] = &schema.ParameterInfo{Type: schema.Number, Desc: "按时间递增"}
	p := imageFields{
		"op":          op,
		"layers":      imageList(imageLayerSchema()),
		"ids":         imageList(&schema.ParameterInfo{Type: schema.String}),
		"face":        imageChoices("image mask"),
		"destination": imageObject(imageFields{"id": {Type: schema.String}, "position": imageChoices("above below inside")}, "id", "position"),
		"mask":        imageMaskSchema(),
		"canvas":      imageObject(imageFields{"width": {Type: schema.Integer}, "height": {Type: schema.Integer}, "ppi": {Type: schema.Integer}, "color_space": imageChoices("srgb8")}, "width", "height", "ppi", "color_space"),
		"shape":       imageChoices("rect ellipse lasso all none invert undo redo shared"),
		"rect":        imageRectSchema(false), "points": imageList(point()), "samples": imageList(sample),
		"line":     imageObject(imageFields{"start": point(), "end": point()}, "start", "end"),
		"seed":     point(),
		"size":     {Type: schema.Integer, Desc: "采样边长 1、3、5、11、31、51 或 101"},
		"viewport": imageObject(imageFields{"panX": {Type: schema.Number}, "panY": {Type: schema.Number}, "zoom": {Type: schema.Number}}, "panX", "panY", "zoom"),
		"brush":    imageSettings(true), "settings": imageSettings(false),
		"mode":       imageChoices("replace add subtract intersect single group copy"),
		"parameters": imagePaintParameters(false),
		"keys":       imageList(&schema.ParameterInfo{Type: schema.String}),
		"scope":      imageChoices("entries run"), "strategy": imageChoices("apply_proposal"),
		"pivot": imageList(&schema.ParameterInfo{Type: schema.Number}),
	}
	p.add(schema.String, "id key title name input_id tool foreground background color content_revision_id run_id plan_id read_token resolution_id")
	p.add(schema.Integer, "shift_x shift_y")
	p.add(schema.Number, "dx dy rotation_deg scale_x scale_y x y opacity feather")
	p.add(schema.Boolean, "from_selection invert discard_pixels")
	p["dx"].Desc = "translate 必填整数 dx 和 dy"
	p["parameters"].Desc = "repaint 提供所有原参数名和新值，按已读 params_schema 校验"
	return imageObject(p, "op")
}

func imageMaskSchema() *schema.ParameterInfo {
	return imageObject(imageFields{"enabled": {Type: schema.Boolean}, "density": {Type: schema.Number}, "feather": {Type: schema.Number}, "default_fill": imageChoices("white black")}, "enabled", "density", "feather", "default_fill")
}

func imageLayerSchema() *schema.ParameterInfo {
	settings := imageFields{}
	settings.add(schema.Integer, "brightness contrast temperature saturation tint clarity dehaze sharpness masking vibrance exposure offset gamma level levels amount size roughness")
	for _, k := range strings.Fields("master reds yellows greens cyans blues magentas colorize shadows midtones highlights") {
		settings[k] = imageList(&schema.ParameterInfo{Type: schema.Integer})
	}
	settings.add(schema.Boolean, "preserve_luminosity")
	adjustment := imageObject(imageFields{
		"type":          imageChoices("brightness_contrast curves levels hue_saturation color_balance invert posterize threshold exposure vibrance clarity_dehaze grain black_white photo_filter channel_mixer selective_color gradient_map color_lookup"),
		"version":       {Type: schema.Integer, Desc: "固定 1"},
		"settings":      imageObject(settings),
		"settings_json": {Type: schema.String, Desc: "曲线、色阶等复杂设置用完整 settings 对象的 JSON 字符串，与 settings 二选一"},
	}, "type", "version")
	p := imageFields{
		"kind":       imageChoices("pixel group adjustment"),
		"adjustment": adjustment, "mask": imageMaskSchema(),
		"mask_properties": imageObject(imageFields{"enabled": {Type: schema.Boolean}, "density": {Type: schema.Number}, "feather": {Type: schema.Number}}),
		"color_tag":       imageChoices("none red orange yellow green blue gray"),
	}
	p.add(schema.String, "id name key parent_id blend_mode")
	p.add(schema.Integer, "offset_x offset_y order")
	p.add(schema.Boolean, "visible clipped locked_all locked_position locked_pixels locked_transparency fill_neutral")
	p.add(schema.Number, "opacity fill_opacity")
	return imageObject(p)
}

func imageSettings(brushOnly bool) *schema.ParameterInfo {
	p := imageFields{"range": imageChoices("highlights midtones shadows"),
		"preset":  imageObject(imageFields{"id": imageChoices("round-soft round-hard"), "version": {Type: schema.Integer}}, "id", "version"),
		"opacity": {Type: schema.Number, Desc: "画笔类整数 0 到 100，填充类 0 到 1"}}
	p.add(schema.Integer, "size spacing hardness flow exposure smoothing")
	p.add(schema.Boolean, "pressureSize pressureOpacity protectTones")
	if !brushOnly {
		p.add(schema.Boolean, "reverse dither contiguous")
		p.add(schema.String, "foreground background")
		p.add(schema.Integer, "tolerance")
		p["kind"] = imageChoices("linear radial")
		p["colors"] = imageList(imageObject(imageFields{"at": {Type: schema.Number}, "color": {Type: schema.String}}, "at", "color"))
		p["alphas"] = imageList(imageObject(imageFields{"at": {Type: schema.Number}, "opacity": {Type: schema.Number}}, "at", "opacity"))
	}
	return imageObject(p)
}

// Services without browser rendering can only accept document operations.
// Do not advertise pixel tools or spend their schema budget on those runs.
func structureOnlySchema(p imageFields) string {
	fields := p["operations"].ElemInfo.SubParams
	for key := range fields {
		switch key {
		case "op", "id", "ids", "layers", "key", "title", "name", "dx", "dy", "destination", "mask", "canvas", "shift_x", "shift_y", "run_id", "plan_id", "scope", "keys", "read_token", "resolution_id", "strategy":
		default:
			delete(fields, key)
		}
	}
	fields["op"].Enum = strings.Fields("rename update_layers add_layers translate duplicate_layers reparent_layers group ungroup remove_layers mask resize_canvas revert_run reapply_run resolve_conflict")
	delete(fields["layers"].ElemInfo.SubParams, "fill_neutral")
	return "按顺序原子执行 1 到 64 项，仅操作已读图层。add_layers 给 kind、name，update_layers 给 id 和变更属性。仅在创作者明确要求后单独申请撤回、重做或合并，等候确认。"
}

// Keep the previous closed schema intact for already parked runs. Channel
// names shared by matrices and curves cannot have two JSON types here.
func describeAdjustmentPatch(a *schema.ParameterInfo) {
	fields := a.SubParams
	fields["type"].Required = false
	fields["version"].Required = false
	fields["version"].Desc = "默认且仅支持 1"
	a.Desc = "add_layers 必填 type，未指定项按默认值新建。update_layers 沿用原类型，仅改指定字段，数组整组替换。例：只降黄色饱和度用 hue_saturation 的 settings={\"yellows\":[0,-22,0]}。数值均为整数，color 和 RGB 整数为 0..16777215。\n" + creativeimagedoc.AgentAdjustmentHelp()
	fields["settings_json"].Desc = "曲线 curves、渐变映射 stops、黑白布尔 tint 用 JSON 对象字符串，仅填所改字段，与 settings 二选一"
	settings := imageFields(fields["settings"].SubParams)
	settings.add(schema.Boolean, "monochrome absolute reverse dither")
	settings.add(schema.Integer, "color density strength")
	for _, k := range strings.Fields("whites neutrals blacks rgb red green blue gray weights cube") {
		settings[k] = imageList(&schema.ParameterInfo{Type: schema.Integer})
	}
	settings["tint"].Desc = "色调整数。black_white 的布尔 tint 改用 settings_json"
	settings["rgb"].Desc = "色阶数组。曲线各通道的二维数组改用 settings_json"
}

func describeFineOperation(fields imageFields, original bool) {
	track := func(value string) *schema.ParameterInfo {
		list := imageList(imageList(&schema.ParameterInfo{Type: schema.Number}))
		list.Desc = "非空 [行程比例,值] 数组，比例 0 到 1 严格递增。" + value
		return list
	}
	fields["dynamics"] = imageObject(imageFields{
		"start_px":     {Type: schema.Number, Desc: "起笔长度，非负像素，默认 0"},
		"end_px":       {Type: schema.Number, Desc: "收笔长度，非负像素，默认 0"},
		"min_width_px": {Type: schema.Number, Desc: "最小笔径，0 至本笔直径，默认 0"},
		"width":        track("全宽 0 到 5000 像素，覆盖该通道压感"),
		"opacity":      track("不透明度 0 到 1，不得超过本笔上限，覆盖该通道压感"),
	})
	fields["dynamics"].Desc = "仅 brush 或 erase，本笔有效。压感开关用 settings.pressureSize 和 settings.pressureOpacity"
	for _, k := range []string{"brush", "settings"} {
		params := fields[k].SubParams
		params["preset"].SubParams["version"].Desc = "可省略 preset。brush、erase 和 eraser 用整数 2，dodge、burn 用整数 1"
		if original {
			params["preset"].SubParams["version"].Desc = "精细圆笔填整数 2"
		}
		params["flow"].Desc = "画笔流量，整数百分比 0 到 100"
	}
	fields["points"].Desc = "画擦必选 points 或 samples 之一，1 至 16384 点，直线给两点"
	sample := fields["samples"].ElemInfo.SubParams
	sample["pressure"].Desc = "0 到 1，省略为 1，显式 0 生效"
	sample["time"].Desc = "时间非递减"
}

// Shape is persistent in the run. Along-stroke colour belongs only to
// the program instruction, never to the tool's current brush.
func describeStudioBrush(name string, p imageFields, prior bool) {
	if name == editImageDocTool || name == paintImageTool {
		p["trial"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "默认直接画。仅需试画时传 true，不修改原稿，返回 trial_id 供查看或选择。编辑试画仅含画擦及必要的新层、上下文。"}
	}
	if name == inspectImageTool {
		p["trial_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "查看本轮尚未采用的试画，view=composite。基于试画当时的底稿，不代表当前稿。"}
		p["backdrop"] = imageChoices("composite light dark")
		p["backdrop"].Desc = "仅试画可选。默认 composite 原位合成，light 或 dark 单看输出。"
		if !prior {
			p["backdrop"].Desc += "调整层蒙版需用 composite 查看。"
		}
	}
	switch name {
	case editImageDocTool:
		fields := p["operations"].ElemInfo.SubParams
		fields["op"].Enum = append(fields["op"].Enum, "apply_trial", "discard_trial")
		fields["trial_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "单独提交一项 apply_trial 或 discard_trial，仅含 op 和 trial_id。整组采用或放弃，不重画。"}
		for _, key := range []string{"settings", "brush"} {
			args := fields[key].SubParams
			args["aspect"] = &schema.ParameterInfo{Type: schema.Number, Desc: "仅画笔或橡皮。短轴与长轴的比值，大于 0 且不超过 1，1 为圆笔"}
			args["angle_deg"] = &schema.ParameterInfo{Type: schema.Number, Desc: "长轴从向右方向顺时针旋转的角度，默认 0"}
			args["follow"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "随笔路转向并叠加设定角，默认关"}
		}
	case paintImageTool:
		if !prior {
			p["trial"].Desc += "试画只在当前运行内有效，不能与 run_in_background=true 同用。"
		}
		p["code"].Desc += " 可解构 path。path.cubic([p0,p1,p2,p3],n) 取三次曲线，path.at(line,t) 返回 {point,tangent,normal}，path.section(line,a,b,n,offset_px=0) 按文档弧长等距取段并沿法向偏移。控制点和点列用当前空间的 [x,y]，方向是文档单位向量，比例 0–1，a≤b，n 为 1–65535 的整数。可直接给点。精细 stroke 另可用 aspect（短长轴比，大于 0 且不超过 1）、angle_deg（顺时针角度）、follow（随笔转向，布尔）和 dynamics.colors（非空 [行程比例,24 位 RGB 整数] 数组，比例 0–1 严格递增，覆盖基础色但仍必填 color，蒙版仅灰度）。"
	}
}

func describePaintCapacity(code *schema.ParameterInfo, scheduled bool) {
	code.Desc = strings.NewReplacer(
		"合计 131072、精细路径总长 262144 px", "合计最多 524288（单笔旧笔印最多 131072）、精细路径总长最多 1048576 px",
		"16 倍画幅面积、1 MiB", "最多 32 倍画幅面积、4 MiB",
	).Replace(code.Desc)
	if scheduled {
		code.Desc += " 所有层与蒙版累计。密集笔迹由页面自动分批渲染，整批一次写入，无需为预计计算量删减细节。超限看 usage，按完整笔组重排，保留原随机序列和顺序。所有坐标须有限，端点可用 path.at(line,t).tangent，重合点避免除零。失败整批未写入，按 field 修正后提交完整结果。"
		return
	}
	code.Desc += " 所有层与蒙版累计。超过 262144 px、131072 段或笔印、16 倍面积后还要检查预计计算量。超限看 usage（首次越界的用量、上限、超出量和单位）。失败时整批未写入，按完整笔组重新安排，避免丢掉前面的笔触或删减细节。"
}

func describeContourBrush(code *schema.ParameterInfo) {
	code.Desc += " 新层省略 blend 和 opacity 时分别默认 normal 和 1。每条笔触仍须给 opacity。曲线可省略 n 自动按文档精度细分。多段用 path.chain([起点,控制1,控制2,终点,...每段再3点])，接头可留角。沿同一曲线取样或取段保留连续法线。精细笔可选 hardness 0–1，dynamics 可含 interpolation:'smooth'（平滑宽度、浓淡和色彩，默认 linear）、hardness、aspect、angle_deg 轨迹，格式同 width，角度轨迹为 -360 至 360 度。局部擦除 op:'erase'、柔化 op:'soften' 沿用精细 stroke 字段，省略 color 和 colors，柔化额外必填 blur_px（1–16 整数），仅处理当前像素面先前的内容。蒙版直接画灰度。需要自然过渡时可软硬交替和局部擦改，不必逐片描边。"
}
