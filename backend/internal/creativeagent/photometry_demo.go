//go:build shootdemo

package creativeagent

import (
	"slices"

	"github.com/cloudwego/eino/schema"
)

func (a studioEdit) photographic() bool {
	return a.FlashThirds != nil || a.MatchExposure || a.FStop != nil || a.ISO != nil || a.Shutter != nil ||
		a.RoomISO != nil || a.RoomTime != nil || a.RoomFStop != nil || a.MeterAt != nil || a.MeterTarget != "" || a.MeterToward != "" ||
		slices.Contains([]string{"ad200", "ad400pro"}, a.Head) || slices.Contains([]string{"octa60", "deep120", "h200"}, a.Modifier)
}

func studioMeterParams(p map[string]*schema.ParameterInfo, write bool) string {
	p["meter_target"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"head", "chest", "knees", "background"}, Desc: "测光点，默认面部。background 在身后 1.5 m"}
	p["meter_at"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Number}, Desc: "自选测光点的世界坐标 [x,y,z] 米，替代 meter_target"}
	p["meter_toward"] = &schema.ParameterInfo{Type: schema.String, Desc: "平面表朝向灯的 ID，默认朝向镜头；测轮廓光可指定"}
	if !write {
		return " 同时返回本镜整组入射测光 meter、可达的原灯档位、来源与限制。"
	}
	p["head"].Enum = append(p["head"].Enum, "ad200", "ad400pro")
	p["head"].Desc = "仅明确换灯头或新建时给。ad200 与 ad400pro 为神牛手动闪灯"
	p["modifier"].Enum = append(p["modifier"].Enum, "octa60", "deep120", "h200")
	p["modifier"].Desc = "octa 90cm，octa60 60cm，deep120 深抛，dish 雷达罩，reflector 标准罩，h200 仅 AD200 直管"
	p["flash_thirds"] = &schema.ParameterInfo{Type: schema.Integer, Desc: "神牛相对全光的 1/3 档数。0 全光，-12 是 1/16，-15 是 1/32。AD200 最低 -21，AD400Pro -24。与 power、change_ev、match_exposure 互斥"}
	p["match_exposure"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "按测光点自动反推这一盏神牛灯的功率以匹配当前机身光圈。只调此灯，默认面部朝相机"}
	p["power"].Desc = "常亮灯强度。神牛仅可用 0 关灯或 flash_thirds 指定档位开灯"
	for k, desc := range map[string]string{
		"f_stop":            "仅调相机，光圈，启用摄影曝光",
		"iso":               "仅调相机，ISO",
		"shutter_s":         "仅调相机，秒。单闪建议不快于 0.005",
		"ambient_iso":       "现场关闪测光 ISO。三个 ambient 字段要同时给，独立调环境，不能与器材写入混用",
		"ambient_f_stop":    "现场关闪测光光圈",
		"ambient_shutter_s": "现场关闪测光快门秒数",
	} {
		p[k] = &schema.ParameterInfo{Type: schema.Number, Desc: desc}
	}
	return " 神牛手动闪灯优先 match_exposure 或 flash_thirds。写入后读回测光。"
}
