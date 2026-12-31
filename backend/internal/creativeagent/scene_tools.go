package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The assistant builds and edits 3D scenes with these. Reads and edits run
// here; bakes, screenshots and exports are client jobs a page executes, and
// the call parks until the job's result is written back (see scene_waiter.go).
const (
	readSceneTool     = "read_scene"
	editSceneTool     = "edit_scene"
	poseCharacterTool = "pose_character"
	writeModelTool    = "write_model"
	renderViewTool    = "render_view"
	exportShotsTool   = "export_shots"
)

func sceneWriteTool(name string) bool {
	return name == editSceneTool || name == writeModelTool || name == poseCharacterTool || name == "compose_shots" || name == "set_grip" || name == "adjust_studio"
}

// sceneResources lets reads, bakes and screenshots of one scene run side by
// side, and keeps an edit in the order the model gave it.
func sceneResources(exclusive bool) func(string, map[string][]string, bool) []resource {
	return func(args string, _ map[string][]string, _ bool) []resource {
		doc := stringArgument(args, "document_id")
		if doc == "" {
			return wholeRun()
		}
		return []resource{{"scene:" + doc, exclusive}}
	}
}

type sceneTool struct {
	handler *runtimeHandler
	name    string
}

var _ tool.InvokableTool = (*sceneTool)(nil)

// sceneBackgroundNote goes with run_in_background on scene tools: the page
// renders the job, so it has to stay open (review R8).
const sceneBackgroundNote = "放到后台后仍由创作者的页面渲染，页面关闭时任务会过期。"

const sceneConventions = "单位米，Y 轴向上，正面朝 +Z；旋转是单位四元数 [x,y,z,w]。"

func (t *sceneTool) Info(context.Context) (*schema.ToolInfo, error) {
	str := func(desc string) *schema.ParameterInfo { return &schema.ParameterInfo{Type: schema.String, Desc: desc} }
	strs := func(desc string) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Array, Desc: desc, ElemInfo: &schema.ParameterInfo{Type: schema.String}}
	}
	numbers := &schema.ParameterInfo{Type: schema.Array, Required: true, ElemInfo: &schema.ParameterInfo{Type: schema.Number}}
	doc := &schema.ParameterInfo{Type: schema.String, Required: true, Desc: "场景文档 ID（场景节点的 document_id 或编辑器上下文给出的）"}
	base := &schema.ParameterInfo{Type: schema.Integer, Desc: "最近一次 read_scene 或冲突结果里的 revision；写入成功返回的 written_revision 不能当基线"}
	switch t.name {
	case readSceneTool:
		return &schema.ToolInfo{
			Name: readSceneTool,
			Desc: "读取场景的标题、环境、渲染设置和物件。" + sceneConventions + "模型实例带 bounds_m、参数及其定义；导入模型 imported 为 true，无代码和参数；合并模型 merged 为 true（可附 source_count），无代码和参数。物件多时返回精简摘要，用 object_ids 查细节。" +
				"写入基线取 revision；changes_since_last_write 列本会话上次写入后别人的改动。" +
				"timeline.shots 列分镜 id/name/frame/机位，timeline.range 为可选播放区间。animated 列有关键帧的属性，animation 返回关键帧数组（超预算按序裁剪并提示）。带 frame 按该帧求值读取（返回 at_frame），省略读基础值。物理天空地点模式带 sun（太阳参考）和 moon（月亮参考）。" +
				"体积物件详情带 volume；材质槽带 maps/mapping/alpha_mode；模型 uv 为 false 时 uv_fallback_slots 列三平面回退槽位；灯光 shadow 为 on/off/over_budget。",
			ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
				"document_id":  doc,
				"frame":        {Type: schema.Integer, Desc: "按该帧求值读取场景（0…100000）；省略则读取基础值"},
				"object_ids":   strs("只读这些物件的完整信息（含关键帧），最多 200 个"),
				"include_code": strs("附 model.content_revision_id 对应的代码，最多 3 个。导入的模型和合并的模型无代码"),
			}),
		}, nil
	case editSceneTool:
		return &schema.ToolInfo{
			Name: editSceneTool,
			Desc: "整批修改按序原子生效，产生一个可撤销的修订。" + sceneConventions +
				"基线后同一内容被他人改过则整批拒绝，返回 status=conflict、改动者、当前状态和新 revision。" +
				"add_objects{objects:[{kind:primitive|light|camera|group|model_instance|volume,name,transform?,parent_id?,id?,order?,visible?,locked?,material_slots?,primitive{builtin,params}|light|camera|volume|model{content_revision_id}|model{builtin}}]}：省略 id 自动分配（见 added_object_ids），默认根级、末尾、visible:true、locked:false、原点单位变换。" +
				"light 字段同 three.js：{type:directional|point|spot|area, color:\"#rrggbb\", intensity:0…1000（area 0…100000）, cast_shadow}；point/spot 含 distance（米，0 不截断）、decay（默认 2）、radius_m（发光球半径，0…10 米，默认 0.1，不随缩放）；spot 另含 angle（弧度，光锥半角，≤π/2，默认 π/3）、penumbra（0…1）；directional 含 angular_diameter_deg（角直径，0…30 度，默认 0.545）；" +
				"area 含 shape:rectangle|ellipse（默认 rectangle）、width、height（0.01…20 米，默认 0.25，随物件的世界缩放变化），沿局部 −Z 单面发光，intensity 为亮度 cd/m²（默认 10000），与点/聚光互换且省略 intensity 时按等效发光强度换算；只有 type 必填，写了不适用字段会拒绝；点/聚光 intensity 单位为坎德拉，平行/聚/面光与摄像机朝局部 −Z。" +
				"camera{focal_mm:8…800, sensor_mm:[宽,高], aspect:\"3:2\", near, far, label, depth_of_field:bool, f_stop:0.5…64, focus, focus_object_id（写 \"\" 取消）, iso:25…102400, shutter_s:1/8000…30, exposure_mode:ambient|manual（ambient 环境测光，不看画面，省略为 ambient）, exposure_compensation:-5…5}，均可省略（默认 35、[36,24]、3:2、0.1、1000、空、false、2.8、10、\"\"、100、1/4000、ambient、0）；视场角按画面长边对应传感器长边；空 group 可作对焦目标或父级。" +
				"体积物件 kind:volume，volume{shape:box|sphere（单位体，大小用 transform.scale）, scatter_color, scatter_density:0…100, anisotropy:-0.95…0.95, absorption_color, absorption_density:0…100, edge_falloff:0…1, cast_shadow}，均可省略（默认 box/#cccccc/0.1/0/#cccccc/0/0.1/false）；每个场景最多 8 个，仅 lit 可见。" +
				"look_at:[x,y,z]（世界坐标，新增须给 position，摄像机/灯光以 −Z、其余以 +Z 对准）、yaw_deg（绕父级 Y 轴绝对度）、transform.rotation 三选一；父级同时移动时分两次提交。" +
				"update_objects{updates:[{object_id, 变更字段}]}：transform 按分量、primitive.params/light、camera、volume 按键合并（light 换 type 去掉不适用字段），material_slots 按槽位合并，写 null 清除；remove_objects{object_ids}（含子物件）；" +
				"reparent_objects{moves:[{object_id,parent_id(任意场景物件 ID 或 null),order?}],create_groups?:[{id,name,parent_id,order?,transform?}],remove_groups?:[分组 ID]}：按新建→改挂→删除执行并保持世界位置，删分组前须移走子物件；每批至多一个 add/remove/reparent_objects/place_assembly。" +
				"place_assembly{assembly_revision_id,name?,parent_id?,order?,transform?,yaw_deg?,look_at?}：解包组合资产为根 group 与子树（返回 root_object_id），不可与 frame 同传。" +
				"set_environment{environment:{sky:{kind:procedural, sun_elevation_deg（0 地平线、90 天顶）, sun_azimuth_deg（0 朝 +Z、90 朝 +X）, turbidity}|{kind:physical, …见下}|{kind:color, color}|{kind:hdri, hdri:内置 builtin_id 或 content_revision_id:账号修订（二选一）, rotation_deg?:0…360, intensity?:0…20, background_visible?:boolean, background_blur?:0…1, background_color?:#rrggbb}, ambient:{color, intensity:0…10}, fog:{color, near, far} 或 null}}（改基础环境三项齐写；环境只作用于 lit）。" +
				"set_render{render:{mode?:clay|lit, exposure_ev?:-10…10（物理天空以外的曝光补偿）, exposure_mode?:ambient|manual（默认环境测光）, exposure_compensation?:-5…5, exposure_ev100?:-10…20, transparent_background?:bool, engine?:workbench|realtime_gi, resolution?:1k|2k|4k|8k}}（按键合并）。" +
				"set_instance_model{object_id, model{content_revision_id}|model{builtin}, material_slots?, scope:this|all_instances, object_ids}。" +
				"物理天空 sky:{kind:physical, sun_mode:location|manual, latitude_deg:-90…90, longitude_deg:-180…180, timezone（IANA 时区名，大小写与时区库一致）, place（≤80 字）, date:\"YYYY-MM-DD\"（必填）, local_time:\"HH:MM\", north_azimuth_deg:0…360（默认 180）, sun_elevation_deg:-10…90, sun_azimuth_deg, altitude_m:0…20000, air_density:0…10, dust_density:0…50, ozone_density:0…10, sun_disc:bool, sun_size_deg:0.1…10, sun_strength:0…10, sun_temperature_k:2000…12000, night:{moon:bool, stars:bool, milky_way:bool, moon_strength:0…10, moon_temperature_k:2000…12000, stars_strength:0…10, stars_temperature_k:2000…12000, night_look:0…1}, aerial_perspective:{enabled:bool, distance_scale:0.1…1000}}：" +
				"地点三项（latitude_deg、longitude_deg、timezone）一起写或都不写，不能带 turbidity、color；夜空只在 sun_mode:location 下画，night_look 照常生效；空气透视天空背景不受影响；物理天空下天空光由大气算出，环境光不生效；地点模式在 read_scene 和 set_environment 返回 sun（太阳参考，含 scene_azimuth_deg 等）和 moon（月亮参考）。" +
				"资产模型按 kind:model 查，写 model{content_revision_id} 并把 materials 原样写进 material_slots，可放多个实例；导入模型 imported 为 true，无代码和参数；合并模型 merged 为 true，无代码和参数。内置素体用 source:builtin 查并写 model{builtin}，省略 material_slots 用自带材质，不能用 write_model 替换。" +
				"渲染：clay 是素模，用固定的工作室光，不受天空、太阳、环境光、雾和灯光物件影响；lit 为最终渲染，用 mode:lit 回看。render.engine 只作用于材质光照（白模与线稿按工作台）：workbench 为默认工作台（最快），realtime_gi 是实时 GI（含世界空间与屏幕空间间接光与反射，多帧累积更慢），path_tracing 还不能选。render.resolution 只决定 export_shots 导出图的长边（1k 1024、2k 2048、4k 4096、8k 8192）；由创作者决定是否调整分辨率。" +
				"material_slots{槽位:{preset,params}}：基础体仅 main，模型槽位见 read_scene；principled@1 支持 maps（base_color/normal/roughness/metalness/ao/emissive（自发光），每项 {content_revision_id}，仅 roughness/metalness/ao 可加 channel?:r|g|b|a 默认 r，单场景最多 64 张图）、mapping（triplanar+size_m:0.01–100 或 uv+repeat:[0.01–1000]；rotation_deg:0–360；normal_strength:0–4）、vertex_color 为 true 乘顶点色、alpha_mode:opaque|clip(alpha_cutoff:0–1)|blend；内置贴图材质按 source:builtin 查、不能写 maps。" +
				"材质（未注范围 0–1，颜色 #rrggbb）：" + creativescene.MaterialCatalog() + "。" +
				"阴影上限 8 张（天空太阳与投影平行光各 4 张，点/聚/面光各 1 张，按物件顺序分配，超限 shadow 为 over_budget，隐藏灯不占额度）。成批的相同小件（栅栏、砖、书本）写成一个代码模型（lib.array/radial），比逐个加基础体流畅得多；重复出现的东西放同一模型的多个实例。" +
				"撤回：{op:\"revert_run\", run_id:\"previous\"|运行 ID, object_ids?} 单独一项、无需基线。" +
				"动画通道：物件支持 transform、visible、pose、camera.{focal_mm,sensor_mm,aspect,depth_of_field,f_stop,focus,focus_object_id,iso,shutter_s,exposure_mode,exposure_compensation}、light.{intensity,color,distance,angle,penumbra}；场景支持 environment.sky.{sun_elevation_deg,sun_azimuth_deg,local_time}、environment.ambient.{color,intensity}、environment.fog.{color,near,far}、render.{exposure_ev,exposure_ev100,exposure_compensation}。" +
				"分镜书签：add_shot{id?,name?,frame,camera_object_id}、update_shot{id,name?,frame?,camera_object_id?}、remove_shot{id} 纯改书签不改关键帧（frame 0…100000，允许同帧）。" +
				"按帧写：顶层传 frame（0…100000）将 update_objects/set_environment/set_render 可动画字段写入该帧，可选 preserve_frames（≤200）自动锚定保护帧；带 frame 禁止全局结构操作、显式 animation 或改不可动画全局字段。省略 frame 可写全局结构/基础值/animation(set/delete/clear)，改已有通道基础值须同项 clear。" +
				"姿态 pose：键为标准人形骨骼名或 node:<下标>，rotation 为相对静止单位四元数 [x,y,z,w]，position 仅用于 hips，null 归静止；清骨骼通道同项写保留 pose；set_instance_model 返回 poses_cleared 时告知创作者。" +
				"基础体（原点在底面中心）：" + creativescene.BuiltinCatalog(),
			ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
				"document_id":       doc,
				"based_on_revision": {Type: schema.Integer, Desc: base.Desc + "；仅单独执行 revert_run 时可省略"},
				"frame":             {Type: schema.Integer, Desc: "目标帧号（0…100000）；传入时把本批可动画字段写入该帧关键帧"},
				"preserve_frames":   {Type: schema.Array, Desc: "仅与 frame 同用：需要保持修改前画面不变的其他帧号列表（最多 200 项）", ElemInfo: &schema.ParameterInfo{Type: schema.Integer}},
				"operations":        {Type: schema.Array, Required: true, Desc: "1 到 50 项；每项按 op 只给对应字段", ElemInfo: sceneEditOperation()},
			}),
		}, nil
	case poseCharacterTool:
		return t.handler.poseCharacterInfo(), nil
	case writeModelTool:
		base.Required = true
		codeDesc := "生成或改写模型代码时必传，与 base_content_revision_id、retry_job_id 互斥"
		for name := range modelSources {
			codeDesc += "。可用内置模块代号 " + name + " 代替源码"
		}
		params := map[string]*schema.ParameterInfo{
			"document_id":       doc,
			"based_on_revision": base,
			"target": {Type: schema.Object, Required: true, Desc: "add 与 replace 二选一", SubParams: map[string]*schema.ParameterInfo{
				"add": {Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
					"name":      str(""),
					"transform": {Type: schema.Object, Required: true, SubParams: map[string]*schema.ParameterInfo{"position": numbers, "rotation": numbers, "scale": numbers}},
					"parent_id": str("场景内任意父物件 ID，可省略"),
				}},
				"replace": {Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
					"object_id": {Type: schema.String, Required: true},
					"scope":     {Type: schema.String, Enum: []string{"this", "all_instances"}},
				}},
			}},
			"code":                     str(codeDesc),
			"base_content_revision_id": str("只改参数时必传：read_scene 的 model.content_revision_id，与 code、retry_job_id 互斥"),
			"params":                   {Type: schema.Object, Desc: "参数取值，省略的用默认值"},
			"name_hint":                str("模型名，如「哥特式石柱」"),
			"retry_job_id":             str("复用烘焙产物时必传：冲突结果给出的任务 ID，只另传 document_id、based_on_revision、target"),
		}
		return &schema.ToolInfo{
			Name: writeModelTool,
			Desc: t.handler.offerBackground("用代码生成模型并放进场景：新增物件，或替换模型实例的模型。代码在创作者的页面编译，调用等到写入后返回尺寸 size_m、三角面、材质槽、部件和挂点；编译失败返回错误和行号，改代码重试。"+
				"代码是只有 export 的 ES 模块：export const params = {h: {type:'number', default:6, min:2, max:20, unit:'m', label:'高度'}}（number|integer|boolean|enum(options)|color，≤32 项）；"+
				"export const mount = 'floor'（floor 原点在底面中心，wall 背面底边中心，ceiling 顶面中心，free 几何中心）；export default function build({params, THREE, lib, rng}) {…; return group}。"+
				sceneConventions+"只能是三角网格；材质只用 lib.material(slot, hint)（hint 如 stone、wood），不用纹理和着色器。lib：subtract/union/intersect(a,b)、extrude(shape,depth,{bevel})、lathe(points,segments)、array(obj,count,[x,y,z])、radial(obj,count,radius,axis)；rng() 是确定性随机数。"+
				"对象名 part:<id> 是部件，空对象 anchor:<id> 是挂点。代码 ≤64 KiB，编译 ≤5 秒，三角面 ≤200 万。"+
				"视口流畅度取决于场景里的物件数和每个模型的材质槽数，与三角面关系不大：同一槽位的零件渲染时会自动合并，不必为了性能减少分段数或零件。"+
				"只改参数时给 base_content_revision_id 代替 code；导入的模型（imported）没有代码，不能作 base_content_revision_id，只能换材质或摆放，整个替换照常可以；合并的模型（merged）没有代码，不能作 base_content_revision_id 或 target.replace，只能换材质、做面分配或重新生成。被多个实例共用的模型：scope=this 只改这一个（分出新模型），all_instances 一起改。"+
				"烘焙期间目标被改过时返回 conflict 和 retry_job_id：单独传它、新基线和 target 即可写入，不重新编译。", params, sceneBackgroundNote),
			ParamsOneOf: schema.NewParamsOneOfByParams(params),
		}, nil
	case exportShotsTool:
		params := map[string]*schema.ParameterInfo{
			"document_id":            doc,
			"shots":                  strs("要导出的分镜 ID，省略时有分镜全导（按帧序）、无分镜导全部摄像机；最多 32 个；失效机位分镜会拒绝"),
			"camera_object_ids":      strs("按摄像机导出（有分镜也可用）：最多 32 台，可配 frame；与 shots 互斥"),
			"frame":                  {Type: schema.Integer, Desc: "按摄像机导出时的帧号（0…100000，缺省 0）；按分镜导出时不可传"},
			"passes":                 {Type: schema.Array, Desc: "导出方式，省略为 clay 和 line；配了材质和灯光时加 lit", ElemInfo: &schema.ParameterInfo{Type: schema.String, Enum: []string{"clay", "line", "lit"}}},
			"transparent_background": {Type: schema.Boolean, Desc: "白模、材质光照去底；省略随场景"},
		}
		return &schema.ToolInfo{
			Name: exportShotsTool,
			Desc: t.handler.offerBackground("把场景的分镜或指定帧摄像机导出成图放上画布（场景节点右侧）：clay（白模：固定的工作室光，不受环境和灯光影响）、line（线稿）和 lit（材质光照）各一列，节点记录来源修订、帧号与 lens。"+
				"材质光照按场景的渲染器，白模和线稿按工作台；长边按 render.resolution（缺省 2k 即 2048）。透明背景的白模、材质光照以及线稿在 1K 至 8K 均为无损 PNG；4K、8K 的不透明白模和材质光照为 JPEG。单张上限 320 MiB；按创作者指定的分辨率导出，失败告知原因。结果返回节点 ID 及可选 render_capability（本次执行端后端、最大纹理与实时 GI 状态），不返回图片；场景须已在当前画布上。", params, sceneBackgroundNote),
			ParamsOneOf: schema.NewParamsOneOfByParams(params),
		}, nil
	default:
		return &schema.ToolInfo{
			Name: renderViewTool,
			Desc: "给场景拍截图回看：默认 mode:clay 素模（固定的工作室光，不受环境和灯光影响）；mode:lit 按最终渲染出图。物理天空下摄像机按自己的曝光，临时视点和预设取景按 render 的曝光设置，判断明暗要按那台摄像机回看；结果的 exposure 说明实际曝光。四选一：shot（分镜）、camera_object_id、viewpoint 或 preset（overview/top/front/side），后三者可带 frame（缺省 0）。" +
				"默认全清晰；depth_of_field:true 仅配已开景深的 shot/camera_object_id。mode:lit 按场景的渲染器（render.engine）画，素模按工作台；长边 1024；实时 GI 多帧累积比工作台慢。结果返回 scene_revision（不可当基线）及可选 render_capability（本次执行端状态）。",
			ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
				"document_id":      doc,
				"shot":             str("分镜 ID"),
				"camera_object_id": str("摄像机物件 ID"),
				"frame":            {Type: schema.Integer, Desc: "camera_object_id、viewpoint、preset 看第几帧，缺省 0；shot 自带帧"},
				"depth_of_field":   {Type: schema.Boolean, Desc: "按这台摄像机的光圈和对焦虚化；只能与 shot 或 camera_object_id 一起用"},
				"viewpoint": {Type: schema.Object, Desc: "临时视点，画幅 4:3", SubParams: map[string]*schema.ParameterInfo{
					"position": numbers, "target": numbers,
					"focal_mm": {Type: schema.Number, Required: true, Desc: "8 到 800"},
				}},
				"preset": {Type: schema.String, Enum: []string{"overview", "top", "front", "side"}},
				"mode":   {Type: schema.String, Enum: []string{"clay", "lit"}, Desc: "渲染方式，省略为 clay"},
			}),
		}, nil
	}
}

func (t *sceneTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	h := t.handler
	step := toolStepFrom(ctx)
	if step == "" {
		return "", ErrRunState
	}
	var out any
	var err error
	switch t.name {
	case readSceneTool:
		out, err = h.readScene(ctx, raw)
	case editSceneTool:
		out, err = h.editScene(ctx, step, raw)
	case poseCharacterTool:
		out, err = h.poseCharacter(ctx, step, raw)
	case writeModelTool:
		out, err = h.writeModel(ctx, step, raw)
	case exportShotsTool:
		out, err = h.exportShots(ctx, step, raw)
	default:
		out, err = h.renderView(ctx, step, raw)
	}
	if err != nil {
		if errors.Is(err, creativescene.ErrUnreadable) {
			// The stored scene is at fault, not the call: its detail goes to the log.
			h.service.logger.ErrorContext(ctx, "creative scene unreadable",
				slog.String("run_id", h.held.RunID), slog.String("step_id", step), slog.String("tool", t.name), slog.String("error", err.Error()))
		}
		return "", sceneRefusal(err)
	}
	result, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	// A conflict is an answer with structure, but the call did not do what it
	// was asked: the step fails with the conflict as its result.
	var status struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(result, &status) == nil && status.Status == "conflict" {
		return "", &structuredRefusal{result: string(result)}
	}
	return string(result), nil
}

// sceneRefusal words what the model can act on; a parked call passes through.
func sceneRefusal(err error) error {
	var parked errParked
	var public creativeops.Public
	switch {
	case errors.As(err, &parked):
		return err
	case errors.Is(err, creativescene.ErrUnreadable):
		// Before any explanation it carries: rewriting the call cannot help.
		return refuseTool("这个场景存着的数据当前服务读不出来（多半是更新版本的服务写入了它不认识的内容），不是这次调用写错了。" +
			"不要改写参数重试，也不要换别的场景工具绕开；告诉创作者这个场景暂时无法读写、原因已记录，稍后再试")
	case errors.Is(err, creativedocument.ErrTrashed):
		return refuseTool("场景在回收站里，恢复后才能读写")
	case errors.Is(err, creativedocument.ErrNotFound):
		return refuseTool("场景或物件不存在，或不属于这个账号；请核对 document_id")
	case errors.Is(err, creativeops.ErrValidation) && !errors.As(err, &public) && !errors.Is(err, errToolArguments):
		// asRefusal would word it as a generation request's references.
		return refuseTool("场景操作的字段或取值不符合工具说明，请对照说明重写这次调用")
	}
	return asRefusal(err)
}

// sceneConsentInTx is the scene's share of the run's consent: scenes are
// canvas metadata, read and sent only when the canvas may leave the account.
func sceneConsentInTx(ctx context.Context, tx store.TxAccountScope, consentID string) error {
	consent, err := effectiveConsentInTx(ctx, tx, consentID)
	if err != nil {
		return err
	}
	if !consentHas(consent, "canvas_metadata") {
		return ErrEgressRequired
	}
	return nil
}

func rawTopFields(raw string) map[string]json.RawMessage {
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &fields) != nil {
		return nil
	}
	return fields
}

func isRawNull(fields map[string]json.RawMessage, key string) bool {
	v, ok := fields[key]
	return ok && strings.TrimSpace(string(v)) == "null"
}

// Optional loopback hosts provide a rig runtime during startup.
var resolveAgentBindings creativescene.FrameResolver

func (h *runtimeHandler) readScene(ctx context.Context, raw string) (any, error) {
	if fields := rawTopFields(raw); fields != nil {
		if _, hasShot := fields["shot"]; hasShot {
			return nil, refuseTool("read_scene 的 shot 参数已移除：请先从 timeline.shots 读取分镜的 frame，再传 frame 参数读取该帧")
		}
		if isRawNull(fields, "frame") {
			return nil, refuseTool("frame 不能为 null；读取基础值请省略 frame")
		}
	}
	var args struct {
		DocumentID  string   `json:"document_id"`
		Frame       *int     `json:"frame"`
		ObjectIDs   []string `json:"object_ids"`
		IncludeCode []string `json:"include_code"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return nil, err
	}
	var out creativescene.SceneRead
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := sceneConsentInTx(ctx, tx, h.held.ConsentID); err != nil {
			return err
		}
		runs, err := conversationRunsInTx(ctx, tx, h.held.ConversationID)
		if err != nil {
			return err
		}
		out, err = creativescene.AgentReadInTx(ctx, tx, creativescene.ReadInput{ResolveBindings: resolveAgentBindings, DocumentID: args.DocumentID, Frame: args.Frame, ObjectIDs: args.ObjectIDs,
			IncludeCode: args.IncludeCode, ConversationRuns: runs, MaxBytes: h.service.limits.ToolResultBytes - 1024})
		return err
	})
	return out, err
}

func (h *runtimeHandler) sceneOperation(ctx context.Context, step string) string {
	origin := h.held.RunID + "/" + step
	target, scoped := creativedocument.SceneShotTarget(ctx)
	if scoped {
		origin += "/" + target.Key()
	}
	return toolOperation(origin)
}

// sceneWrite runs one scene write under an operation derived from the call,
// fenced by the run's admission: a call recovered after its write committed
// finds the receipt and returns what it answered then.
func (h *runtimeHandler) sceneWrite(ctx context.Context, key, step, raw string, apply func(context.Context, store.TxAccountScope) (any, error)) (any, error) {
	operation := h.sceneOperation(ctx, step)
	executor := creativeops.Executor{}
	if receipt, err := executor.Lookup(ctx, h.scope, operation); err == nil {
		return json.RawMessage(receipt.Outcome.Response), nil
	} else if !errors.Is(err, creativeops.ErrNotFound) {
		return nil, err
	}
	receipt, err := executor.Run(ctx, h.scope, creativeops.Operation{Key: key, Capability: "agent_start",
		Validate: func(json.RawMessage) error { return nil },
		Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
			if err := sceneConsentInTx(ctx, tx, h.held.ConsentID); err != nil {
				return creativeops.Outcome{}, err
			}
			out, err := apply(ctx, tx)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			response, err := json.Marshal(out)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			return creativeops.Outcome{HTTPStatus: 200, Response: response, ResultKind: "scene_tool"}, nil
		}},
		creativeops.Command{OperationID: operation, CreatedAt: time.Now().UTC(), Payload: json.RawMessage(raw),
			Guard: func(ctx context.Context, tx store.TxAccountScope, _ string, _ creativeops.Command) error {
				return h.service.admitRunInTx(ctx, tx, h.held)
			}})
	if err != nil {
		return nil, err
	}
	return json.RawMessage(receipt.Outcome.Response), nil
}

// revisionArg is a revision the model passes back: an integer, or the
// decimal string other results print.
type revisionArg int64

func (r *revisionArg) UnmarshalJSON(raw []byte) error {
	var n json.Number
	if err := json.Unmarshal(raw, &n); err != nil {
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return err
		}
		n = json.Number(s)
	}
	v, err := n.Int64()
	*r = revisionArg(v)
	return err
}

func (h *runtimeHandler) editScene(ctx context.Context, step, raw string) (any, error) {
	// Replay an already-committed receipt BEFORE strict argument checks so
	// recovery of pre-upgrade steps never fails on newly tightened schemas.
	operation := h.sceneOperation(ctx, step)
	if receipt, err := (creativeops.Executor{}).Lookup(ctx, h.scope, operation); err == nil {
		return json.RawMessage(receipt.Outcome.Response), nil
	} else if !errors.Is(err, creativeops.ErrNotFound) {
		return nil, err
	}
	if fields := rawTopFields(raw); fields != nil {
		if _, hasShot := fields["shot"]; hasShot {
			return nil, refuseTool("edit_scene 的 shot 参数已移除：请先用 read_scene 从 timeline.shots 查出分镜的 frame，再传 frame 与可选 preserve_frames 写入关键帧")
		}
		if isRawNull(fields, "frame") {
			return nil, refuseTool("frame 不能为 null；全局修改请省略 frame")
		}
		if isRawNull(fields, "preserve_frames") {
			return nil, refuseTool("preserve_frames 不能为 null；无需保护其他帧时请省略")
		}
	}
	var args struct {
		DocumentID     string            `json:"document_id"`
		BasedOn        revisionArg       `json:"based_on_revision"`
		Frame          *int              `json:"frame"`
		PreserveFrames []*int            `json:"preserve_frames"`
		Operations     []json.RawMessage `json:"operations"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return nil, err
	}
	var preserveFrames []int
	if args.PreserveFrames != nil {
		preserveFrames = make([]int, len(args.PreserveFrames))
		for i, pf := range args.PreserveFrames {
			if pf == nil {
				return nil, refuseTool("preserve_frames 不能包含 null")
			}
			preserveFrames[i] = *pf
		}
	}
	if len(args.Operations) == 0 || len(args.Operations) > 50 {
		return nil, refuseTool("operations 需要 1 到 50 项")
	}
	return h.sceneWrite(ctx, "agent.edit_scene", step, raw, func(ctx context.Context, tx store.TxAccountScope) (any, error) {
		runs, err := conversationRunsInTx(ctx, tx, h.held.ConversationID)
		if err != nil {
			return nil, err
		}
		return creativescene.AgentEditInTx(ctx, tx, creativescene.EditInput{DocumentID: args.DocumentID, RunID: h.held.RunID,
			Frame: args.Frame, PreserveFrames: preserveFrames,
			BasedOn: int64(args.BasedOn), Operations: args.Operations, ConversationRuns: runs,
			ReadableHDRI: func(ctx context.Context, tx store.TxAccountScope, id string) (bool, error) {
				scope, err := readScopeInTx(ctx, tx)
				if err != nil {
					return false, err
				}
				return readableInTx(ctx, tx, h.held.RunID, scope, id)
			},
			// A texture is one the run may read, or one a readable material/assembly holds.
			ReadableImage: func(ctx context.Context, tx store.TxAccountScope, id string) (bool, error) {
				scope, err := readScopeInTx(ctx, tx)
				if err != nil {
					return false, err
				}
				return textureReadableInTx(ctx, tx, h.held.RunID, scope, id)
			},
			ReadableAssembly: func(ctx context.Context, tx store.TxAccountScope, id string) (creativescene.AssemblyRead, error) {
				scope, err := readScopeInTx(ctx, tx)
				if err != nil {
					return creativescene.AssemblyRead{}, err
				}
				if !consentHas(scope, "media_metadata") {
					return creativescene.AssemblyRead{}, ErrEgressRequired
				}
				readable, err := readableInTx(ctx, tx, h.held.RunID, scope, id)
				if err != nil {
					return creativescene.AssemblyRead{}, err
				}
				if !readable {
					return creativescene.AssemblyRead{}, errReadRefused
				}
				rev, err := creativecontent.RequireUsableShared(ctx, tx, id, "display")
				if err != nil {
					return creativescene.AssemblyRead{}, translateContent(err)
				}
				if rev.Kind != creativecontent.AssemblyKind || len(rev.Payload.Assembly) == 0 {
					return creativescene.AssemblyRead{}, refuseTool("指定的修订不是组合资产")
				}
				title := "组合"
				var got string
				err = tx.QueryRow(ctx, "creative_assets", "title", "content_revision_id=$2 AND deleted_at IS NULL", id).Scan(&got)
				if err == nil && strings.TrimSpace(got) != "" {
					title = got
				} else if err != nil && !errors.Is(err, store.ErrNoRows) {
					return creativescene.AssemblyRead{}, err
				}
				return creativescene.AssemblyRead{Payload: rev.Payload.Assembly, Title: title}, nil
			}})
	})
}

// Optional model sources registered at startup by isolated demos. A normal
// deployment accepts only the original module text / content revision inputs.
var modelSources map[string]string

type writeModelArgs struct {
	DocumentID string      `json:"document_id"`
	BasedOn    revisionArg `json:"based_on_revision"`
	Target     struct {
		Add     *creativescene.AddTarget     `json:"add"`
		Replace *creativescene.ReplaceTarget `json:"replace"`
	} `json:"target"`
	Code                  string         `json:"code"`
	BaseContentRevisionID string         `json:"base_content_revision_id"`
	Params                map[string]any `json:"params"`
	NameHint              string         `json:"name_hint"`
	RetryJobID            string         `json:"retry_job_id"`
}

func (h *runtimeHandler) writeModel(ctx context.Context, step, raw string) (any, error) {
	var args writeModelArgs
	raw, background, err := h.backgroundArgument(ctx, raw)
	if err != nil {
		return nil, err
	}
	if err := strictArguments(raw, &args); err != nil {
		return nil, err
	}
	if args.BasedOn == 0 {
		return nil, refuseTool("缺少有效的 based_on_revision：先用 read_scene 读取这个场景，再传回它的 revision")
	}
	if source, ok := modelSources[args.Code]; ok {
		args.Code = source
	}
	if args.RetryJobID != "" {
		if args.Code != "" || args.BaseContentRevisionID != "" || args.Params != nil {
			return nil, refuseTool("retry_job_id 不能和 code、params、base_content_revision_id 一起使用：重试沿用那次烘焙的产物")
		}
		return h.sceneWrite(ctx, "agent.retry_bake", step, raw, func(ctx context.Context, tx store.TxAccountScope) (any, error) {
			runs, err := conversationRunsInTx(ctx, tx, h.held.ConversationID)
			if err != nil {
				return nil, err
			}
			bake, conflict, err := creativescene.RetryBakeInTx(ctx, tx, creativescene.RetryInput{DocumentID: args.DocumentID, RunID: h.held.RunID,
				ConversationRuns: runs, RetryJobID: args.RetryJobID, BasedOn: int64(args.BasedOn), Add: args.Target.Add, Replace: args.Target.Replace})
			if err != nil || conflict != nil {
				return conflict, err
			}
			return bakeSucceeded(ctx, tx, args.DocumentID, *bake)
		})
	}
	return h.parkOnJob(ctx, func(ctx context.Context, tx store.TxAccountScope) (creativescene.Job, any, error) {
		job, conflict, err := creativescene.CreateBakeJobInTx(ctx, tx, creativescene.BakeInput{DocumentID: args.DocumentID, RunID: h.held.RunID, ToolCallID: step,
			BasedOn: int64(args.BasedOn), Add: args.Target.Add, Replace: args.Target.Replace, Params: args.Params, Code: args.Code,
			BaseContentRevisionID: args.BaseContentRevisionID, NameHint: args.NameHint})
		if conflict != nil {
			return job, conflict, err
		}
		return job, nil, err
	}, raw, background)
}

func (h *runtimeHandler) renderView(ctx context.Context, step, raw string) (any, error) {
	var args struct {
		DocumentID     string                   `json:"document_id"`
		Shot           string                   `json:"shot"`
		CameraObjectID string                   `json:"camera_object_id"`
		Viewpoint      *creativescene.Viewpoint `json:"viewpoint"`
		Preset         string                   `json:"preset"`
		Frame          int                      `json:"frame"`
		DepthOfField   bool                     `json:"depth_of_field"`
		Mode           string                   `json:"mode"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return nil, err
	}
	return h.parkOnJob(ctx, func(ctx context.Context, tx store.TxAccountScope) (creativescene.Job, any, error) {
		job, err := creativescene.CreateRenderJobInTx(ctx, tx, creativescene.RenderInput{DocumentID: args.DocumentID, RunID: h.held.RunID, ToolCallID: step,
			MarkerID: args.Shot, CameraObjectID: args.CameraObjectID, Viewpoint: args.Viewpoint, Preset: args.Preset, Frame: args.Frame, Mode: args.Mode, DepthOfField: args.DepthOfField})
		return job, nil, err
	}, raw, false)
}

// exportShots places the scene's shot (or camera) images on the run's
// canvas, beside the scene node; the nodes are made when the page completes
// the job.
func (h *runtimeHandler) exportShots(ctx context.Context, step, raw string) (any, error) {
	// Replay an existing job created for this step BEFORE strict argument checks.
	var existing creativescene.Job
	found := false
	if err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		job, err := creativescene.ReadRunJob(ctx, tx, h.held.RunID, step)
		if errors.Is(err, creativedocument.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		existing, found = job, true
		return nil
	}); err != nil {
		return nil, err
	}
	raw, background, err := h.backgroundArgument(ctx, raw)
	if err != nil {
		return nil, err
	}
	if found {
		return h.parkOnJob(ctx, func(context.Context, store.TxAccountScope) (creativescene.Job, any, error) {
			return existing, nil, nil
		}, raw, background)
	}
	var args struct {
		DocumentID            string   `json:"document_id"`
		Shots                 []string `json:"shots"`
		CameraObjectIDs       []string `json:"camera_object_ids"`
		Frame                 *int     `json:"frame"`
		Passes                []string `json:"passes"`
		TransparentBackground *bool    `json:"transparent_background"`
	}
	if fields := rawTopFields(raw); fields != nil {
		for _, key := range []string{"transparent_background", "frame"} {
			if isRawNull(fields, key) {
				return nil, &toolInputError{key}
			}
		}
	}
	if err := strictArguments(raw, &args); err != nil {
		return nil, err
	}
	return h.parkOnJob(ctx, func(ctx context.Context, tx store.TxAccountScope) (creativescene.Job, any, error) {
		var canvasID *string
		if err := tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", h.held.ConversationID).Scan(&canvasID); err != nil {
			return creativescene.Job{}, nil, err
		}
		in := creativescene.ExportJobInput{DocumentID: args.DocumentID, RunID: h.held.RunID, ToolCallID: step, MarkerIDs: args.Shots, CameraObjectIDs: args.CameraObjectIDs, Frame: args.Frame, Passes: args.Passes, TransparentBackground: args.TransparentBackground}
		if canvasID != nil {
			in.CanvasID = *canvasID
		}
		job, err := creativescene.CreateExportJobInTx(ctx, tx, in)
		return job, nil, err
	}, raw, background)
}

// parkOnJob creates the call's client job behind the run's admission and
// parks on it. An answer that needs no job (a conflict) comes back as is. A
// job that already ended (a rerun after its result was written elsewhere)
// answers with its result. In the background the call answers with the
// task's handle instead, whatever the job's state: the finisher reports it.
func (h *runtimeHandler) parkOnJob(ctx context.Context, create func(context.Context, store.TxAccountScope) (creativescene.Job, any, error), args string, background bool) (any, error) {
	var job creativescene.Job
	var answer any
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := h.service.admitRunInTx(ctx, tx, h.held); err != nil {
			return err
		}
		if err := sceneConsentInTx(ctx, tx, h.held.ConsentID); err != nil {
			return err
		}
		var err error
		if job, answer, err = create(ctx, tx); err != nil || answer != nil {
			return err
		}
		if background && job.ToolCallID != nil {
			tool, err := sceneToolKey(job.Kind)
			if err != nil {
				return err
			}
			answer = acceptedInBackground(*job.ToolCallID)
			return h.registerToolTaskInTx(ctx, tx, newToolTask{StepID: *job.ToolCallID, ToolKey: tool, SourceID: job.ID, Mode: modeBackground, Due: true})
		}
		if !creativescene.Terminal(job.State) {
			return h.registerSceneTaskInTx(ctx, tx, job)
		}
		res, err := creativescene.ResultOf(job)
		if err != nil {
			return err
		}
		result, _, err := sceneToolResult(ctx, tx, job, res, args)
		answer = json.RawMessage(result)
		return err
	})
	if err != nil || answer != nil {
		return answer, err
	}
	return nil, errParked{jobID: job.ID}
}

// registerSceneTaskInTx records the task behind a parked call's job, in the
// transaction that created or replayed it. A job's completion finishes the
// task in its own transaction (sceneWaiter.Settle).
func (h *runtimeHandler) registerSceneTaskInTx(ctx context.Context, tx store.TxAccountScope, job creativescene.Job) error {
	if job.ToolCallID == nil {
		return nil
	}
	tool, err := sceneToolKey(job.Kind)
	if err != nil {
		return err
	}
	return h.registerToolTaskInTx(ctx, tx, newToolTask{StepID: *job.ToolCallID, ToolKey: tool, SourceID: job.ID, Mode: modeForeground})
}

// bakeSucceeded is write_model's answer for a written model.
func bakeSucceeded(ctx context.Context, tx store.TxAccountScope, documentID string, bake creativescene.BakeResult) (any, error) {
	model, err := creativescene.BakedModelInTx(ctx, tx, bake.ContentRevisionID)
	if err != nil {
		return nil, err
	}
	faces, err := creativescene.BakeFacesInTx(ctx, tx, documentID, bake)
	if err != nil {
		return nil, err
	}
	return struct {
		Status            string   `json:"status"`
		ContentRevisionID string   `json:"content_revision_id"`
		ObjectIDs         []string `json:"object_ids"`
		WrittenRevision   int64    `json:"written_revision"`
		creativescene.BakedModel
		// Faces says which of the replaced model's face assignment was kept
		// and which dropped; dropped faces show their GLB slot again.
		Faces *creativescene.FacesChange `json:"faces,omitempty"`
	}{"succeeded", bake.ContentRevisionID, bake.ObjectIDs, int64(bake.Revision), model, faces}, nil
}

// renderSucceeded is render_view's answer: the screenshot, bound to the next
// request as an image, the revision it shows and, lit under a physical sky,
// how it was exposed.
func renderSucceeded(ctx context.Context, tx store.TxAccountScope, job creativescene.Job, render creativescene.RenderResult) (any, error) {
	out := map[string]any{"image_revision_id": render.ContentRevisionID, "content_revision_id": render.ContentRevisionID, "scene_revision": int64(render.SceneRevision)}
	exposure, err := creativescene.RenderExposureInTx(ctx, tx, job, render.SceneRevision)
	if err != nil {
		return nil, err
	}
	if exposure != nil {
		out["exposure"] = exposure
	}
	if render.RenderCapability != nil {
		out["render_capability"] = render.RenderCapability
	}
	batch, err := creativecontent.ReadDisplayBatchInTx(ctx, tx, []string{render.ContentRevisionID})
	if err != nil {
		return nil, err
	}
	for _, m := range batch[render.ContentRevisionID].Revision.Media {
		if m.Role == "original" && m.Width != nil && m.Height != nil {
			out["width"], out["height"] = *m.Width, *m.Height
		}
	}
	return out, nil
}

// exportSucceeded is export_shots' answer: where the images went, no images
// (the model looks with render_view).
func exportSucceeded(export creativescene.ExportResult) any {
	type node struct {
		Shot           *string                        `json:"shot,omitempty"`
		CameraObjectID string                         `json:"camera_object_id"`
		Pass           string                         `json:"pass"`
		NodeID         string                         `json:"node_id"`
		Lens           creativecanvas.SceneExportLens `json:"lens"`
	}
	nodes := make([]node, 0, len(export.Nodes))
	for _, n := range export.Nodes {
		nodes = append(nodes, node{n.MarkerID, n.CameraObjectID, n.Pass, n.NodeID, n.Lens})
	}
	out := map[string]any{"status": "succeeded", "scene_revision": int64(export.SceneRevision), "change_id": export.ChangeID, "nodes": nodes}
	if export.RenderCapability != nil {
		out["render_capability"] = export.RenderCapability
	}
	return out
}

// sceneToolResult is what the model reads for a finished job. failed marks a
// call that did not do what was asked. args are the parked call's arguments,
// whose baseline a conflict is worded from.
func sceneToolResult(ctx context.Context, tx store.TxAccountScope, job creativescene.Job, res creativescene.JobResult, args string) (string, bool, error) {
	var out any
	var err error
	failed := false
	switch {
	case res.Bake != nil:
		out, err = bakeSucceeded(ctx, tx, job.DocumentID, *res.Bake)
	case res.Render != nil:
		out, err = renderSucceeded(ctx, tx, job, *res.Render)
	case res.Export != nil:
		out = exportSucceeded(*res.Export)
	case res.SolvePose != nil:
		out = poseSucceeded(*res.SolvePose)
	case res.Failure != nil:
		failed = true
		switch res.Failure.Code {
		case creativescene.JobExpired:
			out = map[string]any{"status": "expired", "message": "创作者的页面一直没有打开，任务已过期。请告诉创作者打开创意空间页面后再继续。"}
		case creativescene.JobCancelled:
			out = map[string]any{"status": "cancelled", "message": res.Failure.Message}
		case "conflict":
			var base struct {
				BasedOn revisionArg `json:"based_on_revision"`
			}
			_ = json.Unmarshal([]byte(args), &base)
			out, err = creativescene.JobConflictInTx(ctx, tx, job, *res.Failure, int64(base.BasedOn))
		default:
			message := res.Failure.Message
			if res.Failure.Code == "host_error" {
				message = strings.TrimSpace(message + " 问题出在页面上，可以稍后重试。")
			}
			out = map[string]any{"status": "failed", "error": map[string]string{"code": res.Failure.Code, "message": message}}
		}
	default:
		return "", false, errors.New("creative agent: empty job result")
	}
	if err != nil {
		return "", false, fmt.Errorf("creative agent: scene job %s result: %w", job.ID, err)
	}
	raw, err := json.Marshal(out)
	return string(raw), failed, err
}
