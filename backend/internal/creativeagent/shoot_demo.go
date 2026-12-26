//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const shootKey = "photo.shoot_plan"

// This experiment uses one optimistic body unit. The regular document command
// owns its history, retention, account boundary, revision and SSE invalidation.
type shootDoc struct{ creativedocument.Type }

func (shootDoc) Key() string         { return shootKey }
func (shootDoc) NodeTypeKey() string { return shootKey }
func (shootDoc) Creatable() bool     { return true }

type shootAnnotation struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	ToX    float64 `json:"toX"`
	ToY    float64 `json:"toY"`
	Note   string  `json:"note"`
	Source string  `json:"source"`
}
type shootShot struct {
	Clay string `json:"clay,omitempty"`
	Lit  string `json:"lit,omitempty"`
	// Facts are fixed when the source changes. Human directions stay separate.
	Facts     json.RawMessage `json:"facts,omitempty"`
	Reshoot   string          `json:"reshoot,omitempty"`
	Practical string          `json:"practical,omitempty"`
	Settings  string          `json:"settings,omitempty"`
	Composite string          `json:"composite,omitempty"`

	// V17 计划表字段。旧策划缺省，前端按默认值推导；这里保留以便读写往返。
	Priority    string            `json:"priority,omitempty"`
	Duration    int               `json:"duration,omitempty"`
	Status      string            `json:"status,omitempty"`
	Place       string            `json:"place,omitempty"`
	Outfit      string            `json:"outfit,omitempty"`
	Performer   string            `json:"performer,omitempty"`
	Annotations []shootAnnotation `json:"annotations,omitempty"`

	Still     string `json:"still,omitempty"`
	Guide     string `json:"guide,omitempty"`
	Anchor    string `json:"anchor,omitempty"`
	Reference string `json:"reference,omitempty"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	Method    string `json:"method"`
	Cue       string `json:"cue"`
	Frame     string `json:"framing"`
	Light     string `json:"light"`
	Need      string `json:"need"`
	Time      string `json:"time"`
	Scene     string `json:"scene"`
	Marker    string `json:"marker"`
	Follow    bool   `json:"follow"`
	Adopted   string `json:"adopted"`
	Done      bool   `json:"done"`
	Extra     bool   `json:"extra"`
	Protected bool   `json:"protected"`
}

// References carry only a revision ID or an index into the bundled contact
// sheet. Image bytes stay in the existing library, outside the plan and prompts.
type shootReference struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Note   string `json:"note"`
	Source string `json:"source"`
}
type shootBoard struct {
	Refs     []shootReference `json:"refs"`
	Category string           `json:"category"`
	Location string           `json:"location"`
	Day      string           `json:"day"`
	Start    string           `json:"start"`
	Minutes  string           `json:"minutes"`
	Target   string           `json:"target"`
	Checked  []string         `json:"checked"`
}
type shootOrders struct {
	Story    []string `json:"story,omitempty"`
	Delivery []string `json:"delivery,omitempty"`
	Field    []string `json:"field,omitempty"`
}
type shootPlan struct {
	Board     *shootBoard `json:"board,omitempty"`
	Story     string      `json:"story"`
	Character string      `json:"character"`
	Place     string      `json:"place"`
	Limits    string      `json:"limits"`
	Prep      string      `json:"prep"`
	Shots     []shootShot `json:"shots"`
	Order     []string    `json:"order"`
	// V17 三种独立顺序；order 仍是现场顺序。
	Orders *shootOrders `json:"orders,omitempty"`
}

func (shootDoc) Empty(_ context.Context, _ store.TxAccountScope, _ string, _ json.RawMessage) (creativedocument.Snapshot, error) {
	b, _ := json.Marshal(shootPlan{Shots: []shootShot{}, Order: []string{}})
	text := string(b)
	return creativedocument.Snapshot{Payload: creativecontent.Payload{Body: &text}}, nil
}
func parseShoot(text string) (shootPlan, error) {
	var p shootPlan
	if json.Unmarshal([]byte(text), &p) != nil || p.Shots == nil || p.Order == nil || len(p.Shots) != len(p.Order) {
		return p, creativeops.Explain(creativeops.ErrValidation, "镜头与现场顺序不匹配")
	}
	refs := map[string]bool{}
	if b := p.Board; b != nil {
		if b.Refs == nil || b.Checked == nil {
			return p, creativeops.ErrValidation
		}
		for _, r := range b.Refs {
			if r.ID == "" || refs[r.ID] || r.Source == "" || len(r.Source) > 128 {
				return p, creativeops.Explain(creativeops.ErrValidation, "参考图标识无效或重复")
			}
			refs[r.ID] = true
		}
	}
	ids := map[string]bool{}
	for _, s := range p.Shots {
		if len(s.Settings) > 480 {
			return p, creativeops.Explain(creativeops.ErrValidation, "单镜现场参数过长")
		}
		if len(s.Annotations) > 32 || s.Duration < 0 || s.Duration > 1440 {
			return p, creativeops.Explain(creativeops.ErrValidation, "请检查批注数量或拍摄时长")
		}
		for _, a := range s.Annotations {
			if a.X < 0 || a.X > 1 || a.Y < 0 || a.Y > 1 || a.ToX < 0 || a.ToX > 1 || a.ToY < 0 || a.ToY > 1 || len(a.Note) > 2400 || len(a.Source) > 256 {
				return p, creativeops.Explain(creativeops.ErrValidation, "批注位置或内容无效")
			}
		}
		if s.Reference != "" && !refs[s.Reference] {
			return p, creativeops.Explain(creativeops.ErrValidation, "镜头使用的参考图已移除")
		}
		if s.ID == "" || ids[s.ID] || strings.TrimSpace(s.Name) == "" || ((s.Scene == "") != (s.Marker == "")) {
			return p, creativeops.Explain(creativeops.ErrValidation, "请检查镜头身份、名称和分镜来源")
		}
		if s.Adopted != "" {
			rev, err := strconv.ParseInt(s.Adopted, 10, 64)
			if err != nil || rev < 1 || s.Scene == "" {
				return p, creativeops.ErrValidation
			}
		}
		ids[s.ID] = true
	}
	for _, k := range p.Order {
		if !ids[k] {
			return p, creativeops.ErrValidation
		}
		delete(ids, k)
	}
	return p, nil
}
func (d shootDoc) Apply(ctx context.Context, tx store.TxAccountScope, c creativedocument.Current, a creativedocument.Actor, r creativedocument.Retain, ops []json.RawMessage) (creativedocument.Snapshot, creativedocument.Changes, error) {
	snap, ch, err := d.Type.Apply(ctx, tx, c, a, r, ops)
	if err != nil {
		return snap, ch, err
	}
	p, err := parseShoot(*snap.Payload.Body)
	if err != nil {
		return snap, ch, err
	}
	original, err := parseShoot(*c.Content.Payload.Body)
	if err != nil {
		return snap, ch, err
	}
	snap.Refs = shootPictures(p)
	held := make(map[string]bool, len(c.Refs))
	for _, id := range c.Refs {
		held[id] = true
	}
	for _, id := range snap.Refs {
		if held[id] {
			continue
		}
		image, e := creativecontent.RequireUsable(ctx, tx, id, "display")
		if e != nil {
			return snap, ch, e
		}
		if image.Kind != "image" {
			return snap, ch, creativeops.Explain(creativeops.ErrValidation, "分镜及参考图必须为图片")
		}
	}
	before := map[string]shootShot{}
	for _, s := range original.Shots {
		before[s.ID] = s
	}
	markers := map[[2]string]map[string]bool{}
	// Resolve new bindings inside this account. An unchanged link to a removed
	// scene must not block later edits to the rest of the document.
	for _, s := range p.Shots {
		old := before[s.ID]
		if s.Scene == "" || s.Scene == old.Scene && s.Marker == old.Marker && s.Adopted == old.Adopted {
			continue
		}
		k := [2]string{s.Scene, s.Adopted}
		if markers[k] == nil {
			markers[k], err = reviewedMarkers(ctx, tx, s)
			if err != nil {
				return snap, ch, err
			}
		}
		if !markers[k][s.Marker] {
			return snap, ch, creativeops.Explain(creativeops.ErrValidation, "来源分镜不存在，请重新选取")
		}
	}
	return snap, ch, nil
}

// Only the six bundled contact sheet tiles are local placeholders. Every
// real picture in a saved plan must survive deletion of its canvas node.
func shootPictures(p shootPlan) []string {
	seen := map[string]bool{}
	var refs []string
	add := func(id string) {
		if id != "" && !seen[id] {
			seen[id] = true
			refs = append(refs, id)
		}
	}
	for _, s := range p.Shots {
		add(s.Still)
		add(s.Clay)
		add(s.Lit)
	}
	if p.Board != nil {
		for _, ref := range p.Board.Refs {
			switch ref.Source {
			case "tide:0", "tide:1", "tide:2", "tide:3", "tide:4", "tide:5":
				continue
			}
			add(ref.Source)
		}
	}
	return refs
}

func (d shootDoc) RestoreUnits(ctx context.Context, tx store.TxAccountScope, old, cur creativedocument.Current, retain creativedocument.Retain, units []string) (creativedocument.Snapshot, creativedocument.Changes, error) {
	snap, ch, err := d.Type.RestoreUnits(ctx, tx, old, cur, retain, units)
	if err != nil {
		return snap, ch, err
	}
	// Restore the exact historical holders. A legacy unregistered ID must
	// pass ordinary validation on re-adoption before it can acquire rights.
	snap.Refs = old.Refs
	return snap, ch, nil
}

// A group of photos normally shares one scene revision. Resolve it once.
func reviewedMarkers(ctx context.Context, tx store.TxAccountScope, s shootShot) (map[string]bool, error) {
	var err error
	var src creativedocument.Current
	if s.Adopted == "" {
		src, err = creativedocument.ReadCurrentInTx(ctx, tx, s.Scene, "scene")
	} else {
		rev, _ := strconv.ParseInt(s.Adopted, 10, 64)
		src, err = creativedocument.ReadAtInTx(ctx, tx, s.Scene, "scene", rev)
	}
	if err != nil {
		return nil, err
	}
	var scene struct {
		Timeline struct {
			Markers []struct {
				ID string `json:"id"`
			} `json:"markers"`
		} `json:"timeline"`
	}
	if err = json.Unmarshal(src.Content.Payload.Scene, &scene); err != nil {
		return nil, err
	}

	ids := make(map[string]bool, len(scene.Timeline.Markers))
	for _, m := range scene.Timeline.Markers {
		ids[m.ID] = true
	}
	return ids, nil
}

func (shootDoc) Summary(_ context.Context, _ store.ReadTxAccountScope, c creativedocument.Current) (json.RawMessage, error) {
	p, err := parseShoot(*c.Content.Payload.Body)
	if err != nil {
		return nil, err
	}
	accepted := 0
	for _, s := range p.Shots {
		if s.Adopted != "" || s.Still != "" {
			accepted++
		}
	}
	return json.Marshal(map[string]any{"shots": len(p.Shots), "accepted": accepted})
}
func (shootDoc) View(_ context.Context, _ store.ReadTxAccountScope, c creativedocument.Current, _ []string) (json.RawMessage, error) {
	p, err := parseShoot(*c.Content.Payload.Body)
	if err != nil {
		return nil, err
	}
	return json.Marshal(map[string]any{"plan": p})
}
func init() {
	plain, ok := creativedocument.Lookup(creativedocument.InternalTypeKey)
	if !ok {
		panic("shootdemo requires text documents")
	}
	creativedocument.Register(shootDoc{plain})
	extensionDocumentKeys = map[string]bool{shootKey: true, "core.scene": true}
	for i, name := range []string{"read_plan", "write_plan"} {
		write := i == 1
		entry := ToolEntry{Key: name, Version: 1, DisplayName: "读取拍摄策划", EffectClass: "read_only"}
		if write {
			entry.DisplayName = "修改拍摄策划"
			entry.EffectClass = "write"
			entry.MaxImpact = 1
		}
		extensionTools = append(extensionTools, agentToolDefinition{entry: entry, bind: func(h *runtimeHandler) tool.InvokableTool { return &shootTool{h, write} }, resources: func(string, map[string][]string, bool) []resource { return wholeRun() }})
	}
}

type shootTool struct {
	h     *runtimeHandler
	write bool
}

func (t *shootTool) Info(context.Context) (*schema.ToolInfo, error) {
	fields := map[string]*schema.ParameterInfo{"document_id": {Type: schema.String, Required: true, Desc: "拍摄策划文档 ID，不是场景或节点 ID"}}
	name, desc := "read_plan", "读取当前拍摄策划和写入所需的版本号，含创意板拍摄安排、参考标签和说明、镜头来源分镜、采用版本和保护状态。参考图只给标识和批注，未查看图片不能声称看过。"
	if t.write {
		name, desc = "write_plan", "局部更新创作者的拍摄策划。先 read_plan。一次提交只改显式字段，受保护镜头不可写。修改 3D 必须另用场景工具。"
		fields["based_on_revision"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: "read_plan 返回的 revision"}
		fields["patch_json"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: `JSON 对象字符串。可选字符串 story, character, place, limits, prep；shots 是修改数组，每项用 id 指已有镜头或省略 id 新建，可写字符串 name, cue, light, framing, method, settings（现场摄影参数建议，光圈、快门和 ISO 未测要注明，不能当实测值）, need, practical（实物）, composite（合成目标）, time, scene 和 marker。新建必须有 name。仅新建且受托正式收录时，传字符串 adopted 固定来源场景修订号，必须同时提供 scene, marker。仅此时可附可用已选图片修订 still。scene 与 marker 同时提供。可写 priority（must 必拍、plus 加分、alt 备选，仅按创作者确认）、duration（整数分钟）、place、outfit。field_order 为现场顺序，传已有全部镜头 id 数组，不改变叙事或交付顺序。镜头示例 {"shots":[{"id":"已有ID","cue":"灯提到肩头"}]}。省略项保留。`}
	}
	return &schema.ToolInfo{Name: name, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(fields)}, nil
}
func assignShoot(to *string, val *string) {
	if val != nil {
		*to = *val
	}
}

type shotPatch struct {
	Priority, Place, Outfit                                                                                      *string
	Duration                                                                                                     *int
	ID                                                                                                           string
	Name, Cue, Framing, Light, Method, Need, Time, Scene, Marker, Adopted, Still, Practical, Composite, Settings *string
}

func patchShoot(p *shootPlan, raw string) error {
	var patch struct {
		Story, Character, Place, Limits, Prep *string
		Shots                                 []shotPatch
		FieldOrder                            []string `json:"field_order"`
	}
	if err := strictArguments(raw, &patch); err != nil {
		return err
	}
	assignShoot(&p.Story, patch.Story)
	assignShoot(&p.Character, patch.Character)
	assignShoot(&p.Place, patch.Place)
	assignShoot(&p.Limits, patch.Limits)
	if patch.Prep != nil && *patch.Prep != p.Prep && p.Board != nil {
		keep := []string{}
		for _, val := range p.Board.Checked {
			if strings.Contains(*patch.Prep, val) {
				keep = append(keep, val)
			}
		}
		p.Board.Checked = keep
	}
	assignShoot(&p.Prep, patch.Prep)
	for _, x := range patch.Shots {
		if err := patchShot(p, x); err != nil {
			return err
		}
	}
	if patch.FieldOrder != nil {
		if len(patch.FieldOrder) != len(p.Shots) {
			return refuseTool("现场顺序应包含全部分镜")
		}
		seen := map[string]bool{}
		for _, s := range p.Shots {
			seen[s.ID] = true
		}
		for _, id := range patch.FieldOrder {
			if !seen[id] {
				return refuseTool("现场顺序使用了重复或不存在的镜头")
			}
			delete(seen, id)
		}
		p.Order = patch.FieldOrder
		if p.Orders != nil {
			p.Orders.Field = patch.FieldOrder
		}
	}
	return nil
}
func patchShot(p *shootPlan, x shotPatch) error {
	var s *shootShot
	if x.Still != nil && (x.ID != "" || x.Adopted == nil || *x.Still == "") {
		return refuseTool("只能在新建收录镜头时关联选定的成图修订")
	}
	if x.Adopted != nil && (x.ID != "" || x.Scene == nil || x.Marker == nil || *x.Adopted == "") {
		return refuseTool("仅在新建镜头时可固定指定来源，不能覆盖已有采用稿")
	}
	if x.ID == "" {
		id := uuid.NewString()
		p.Shots = append(p.Shots, shootShot{ID: id, Method: "待定", Follow: true})
		p.Order = append(p.Order, id)
		s = &p.Shots[len(p.Shots)-1]
	} else {
		for i := range p.Shots {
			if p.Shots[i].ID == x.ID {
				s = &p.Shots[i]
				break
			}
		}
	}
	if s == nil || s.Protected {
		return refuseTool("镜头不存在或已被创作者锁定，请重新读取策划")
	}
	assignShoot(&s.Adopted, x.Adopted)
	assignShoot(&s.Still, x.Still)
	assignShoot(&s.Name, x.Name)
	assignShoot(&s.Cue, x.Cue)
	assignShoot(&s.Frame, x.Framing)
	assignShoot(&s.Light, x.Light)
	assignShoot(&s.Method, x.Method)
	assignShoot(&s.Need, x.Need)
	assignShoot(&s.Practical, x.Practical)
	assignShoot(&s.Settings, x.Settings)
	assignShoot(&s.Composite, x.Composite)
	if x.Priority != nil && *x.Priority != "must" && *x.Priority != "plus" && *x.Priority != "alt" {
		return refuseTool("请先确认拍摄优先级")
	}
	assignShoot(&s.Priority, x.Priority)
	assignShoot(&s.Place, x.Place)
	assignShoot(&s.Outfit, x.Outfit)
	if x.Duration != nil {
		if *x.Duration < 1 || *x.Duration > 1440 {
			return refuseTool("时长应为 1 至 1440 分钟")
		}
		s.Duration = *x.Duration
		s.Time = ""
	} else if x.Time != nil && s.Time != *x.Time {
		s.Duration = 0
	}
	assignShoot(&s.Time, x.Time)
	if x.Scene != nil || x.Marker != nil {
		if x.Scene == nil || x.Marker == nil {
			return refuseTool("需要同时提供场景和分镜")
		}
		if x.ID != "" && (s.Adopted != "" || s.Still != "") && (*x.Scene != s.Scene || *x.Marker != s.Marker) {
			return refuseTool("不能替换已采用的来源，备选保留在场景中")
		}
		s.Scene = *x.Scene
		s.Marker = *x.Marker
	}
	return nil
}
func (t *shootTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var args struct {
		ID    string      `json:"document_id"`
		Base  revisionArg `json:"based_on_revision"`
		Patch string      `json:"patch_json"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return "", err
	}
	h := t.h
	run := func(ctx context.Context, tx store.TxAccountScope) (any, error) {
		consent, err := effectiveConsentInTx(ctx, tx, h.held.ConsentID)
		if err != nil {
			return nil, err
		}
		if !consentHas(consent, "text") || !consentHas(consent, "canvas_metadata") {
			return nil, ErrEgressRequired
		}
		c, err := creativedocument.ReadCurrentInTx(ctx, tx, args.ID, shootKey)
		if err != nil {
			return nil, err
		}
		p, err := parseShoot(*c.Content.Payload.Body)
		if err != nil {
			return nil, err
		}
		if !t.write {
			return map[string]any{"revision": fmt.Sprint(c.Revision), "plan": p}, nil
		}
		if int64(args.Base) != c.Revision {
			return nil, refuseTool("策划已更新，重新读后只改委托的部分")
		}
		if err = patchShoot(&p, args.Patch); err != nil {
			return nil, err
		}
		b, err := json.Marshal(p)
		if err != nil {
			return nil, err
		}
		payload, err := json.Marshal(map[string]any{"document_id": args.ID, "expected": map[string]string{"body": fmt.Sprint(c.UnitRevs["body"])}, "operations": []any{map[string]string{"op": "set_body", "text": string(b)}}})
		if err != nil {
			return nil, err
		}
		return creativedocument.CommandInTx(ctx, tx, creativedocument.Actor{Kind: "agent", RunID: &h.held.RunID}, payload)
	}
	var out any
	var err error
	if t.write {
		step := toolStepFrom(ctx)
		if step == "" {
			return "", ErrRunState
		}
		out, err = h.sceneWrite(ctx, "shootdemo.plan", step, raw, run)
	} else {
		err = h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error { var e error; out, e = run(ctx, tx); return e })
	}
	if err != nil {
		return "", sceneRefusal(err)
	}
	encoded, err := json.Marshal(out)
	return string(encoded), err
}
