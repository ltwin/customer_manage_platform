//go:build shootdemo

package creativeagent

import "github.com/cloudwego/eino/schema"

// Only the intent crosses the model boundary. The JS solver computes the
// pivot, reference transform and channel fences from this document revision.
type studioTrack struct {
	Mode    string    `json:"mode,omitempty"`
	ID      string    `json:"target_id,omitempty"`
	Bone    string    `json:"bone,omitempty"`
	Offset  []float64 `json:"offset_m,omitempty"`
	Anchor  []float64 `json:"anchor,omitempty"`
	Focus   string    `json:"focus_bone,omitempty"`
	FocusID string    `json:"focus_id,omitempty"`
	Weight  *float64  `json:"influence,omitempty"`
}

func trackStudioParams() *schema.ParameterInfo {
	vec := func(desc string) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Number}, Desc: desc}
	}
	return &schema.ParameterInfo{Type: schema.Object, Desc: "持续转动镜头或灯头指向目标，器材位置保持固定。只给需要修改的设置。与一次性 aim/aim_at、搬动器材分开。", SubParams: map[string]*schema.ParameterInfo{
		"mode":       {Type: schema.String, Enum: []string{"upright", "damped", "fixed", "pause", "resume"}, Desc: "保持向上或阻尼，固定当前朝向，暂停或恢复"},
		"target_id":  {Type: schema.String, Desc: "目标物件 ID，默认沿用或使用当前主体"},
		"bone":       {Type: schema.String, Desc: "head、chest、hips、rightShoulder、leftHand 等骨骼，origin 取物件原点"},
		"offset_m":   vec("目标根空间米数 [右,上,前]，保留动作和灯位"),
		"anchor":     vec("相机画内比例 [x,y]，左上角 [0,0]，右下角 [1,1]"),
		"focus_bone": {Type: schema.String, Desc: "独立跟踪对焦，指定部位或 origin，fixed 停在当前距离"},
		"focus_id":   {Type: schema.String, Desc: "独立对焦物件 ID"},
		"influence":  {Type: schema.Number, Desc: "朝向权重 0…1"},
	}}
}
