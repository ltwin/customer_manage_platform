package creativeagent

import "github.com/cloudwego/eino/schema"

// These identify frozen model-facing schemas, not rendering capabilities.
// All three compile and render exactly the same contour programs.
type contourSchema uint8

const (
	contourCurrent contourSchema = iota
	contourScheduled
	contourOriginal
)

// The example is also executed in the real worker by scene-sandbox.test.mjs.
const programExample = `export default ({width,height})=>[{op:'stroke',brush:'hard',width_px:2,color:0x5290dc,opacity:1,points:[[0,0],[width,height]]}]`

const programGuide = `同步 JS 模块，最多 64 KiB。像素坐标示例
` + programExample + `
可解构 width,height,params,random,path，定位时还有 anchors,referenceRect。可自写函数、循环和数学算法。用 random()，无网络、导入、时间、底图像素或 Canvas。
返回非空 ops 数组，或 {layers:[{key,name,ops}]}。key 是唯一 ASCII 标识符，最多 32 字符。层可带 opacity（默认 1）、blend（默认 normal，可用 screen、linear_dodge、multiply、soft_light 等）、mask:{default:255,ops}（默认值只能填 0 或 255，蒙版颜色为等通道灰度）。
每项必填 op 字符串和 opacity 0–1。颜色为 24 位 RGB 整数。
• fill 给 color。linear / radial 给不同的 from,to 点和 colors:[色1,色2]。
• stroke 必填 brush ('hard' 或 'soft')、width_px 全宽 (0,5000]、color、points（至少一个 [x,y] 或 [x,y,pressure]，压力 0–1 默认 1）。可选 flow、hardness 0–1，aspect (0,1]，顺时针 angle_deg，follow 布尔。旧 radius 半径 0.5–2500 仅配带压力点列，不混用全宽、形状、流量或动态。
• erase、soften 同全宽笔触，去掉 color 和 colors。仅作用于当前像素面，soften 另给 blur_px 整数 1–16。
• dynamics 可含 pressure_size、pressure_opacity（分别控制粗细与浓淡，布尔默认关），min_width_px（不超全宽）、start_px、end_px（非负，默认 0）。width、opacity、colors、hardness、aspect、angle_deg 轨迹用 [[弧长比例,值],…]，比例在 0–1 严格递增。宽度 0–5000，浓淡不超本笔，角度 ±360。轨迹优先于相应压力，colors 覆盖基础色但仍须填 color。interpolation 为 'linear' 或 'smooth'。
path.cubic([起点,控1,控2,终点],n) 可省 n 自动细分。path.chain([起点,控1,控2,终点,...每段再3点])。path.at(line,t) 返回 {point,tangent,normal}。path.section(line,a,b,n,offset_px=0) 等弧长取段并沿法向偏移。方向是文档单位向量，比例 0–1，a≤b，n 为 1–65535 整数。坐标须有限，重合点避免除零。
全批共用 16 层、4096 项、65536 点含轨迹、8 次填充或渐变、精细路径 1048576 px、524288 段或笔印（旧单笔 131072）、32 倍画幅覆盖、16384 工作块、512 MiB 工作内存、4 MiB 输出、5 秒脚本。密集渲染自动分批。错误按 field 与 usage 修正，数组从 0 起，代码行列从 1 起。整批未写入时保留全部笔组。`

func (t *imageDocumentTool) programInfo(p imageFields) *schema.ToolInfo {
	p["code"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: programGuide}
	p["parameters"] = imagePaintParameters(true)
	p["parameters"].Required = true
	p["seed"] = &schema.ParameterInfo{Type: schema.Integer, Required: true, Desc: "固定随机种子，整数 0 到 4294967295"}
	p["layer_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "省略则新建。指定已读、未变换、未锁定的像素层时只返回单面 ops 数组"}
	p["trial"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "默认直接画。true 仅试画，返回本轮 trial_id，不改原稿，不能与 run_in_background=true 同用"}
	paintPositionFields(p)
	p["anchors"].Desc = "最多 32 个唯一标识符命名的点，单位同 coordinate_space。跨层可用 anchors[name].x 和 .y"
	p["coordinate_space"].Desc = "默认 pixel，左上原点，向右向下，点在画幅内。normalized 的点与渐变端点用参考区域内 0–1 比例。画幅宽高、笔径和长度仍为文档像素"
	desc := t.h.offerBackground("用 JS 在图像文档绘画。parameters 按名称映射到 params。", p)
	return &schema.ToolInfo{Name: paintImageTool, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(p)}
}
