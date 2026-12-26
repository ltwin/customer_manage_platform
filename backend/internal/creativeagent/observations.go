package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Only presentation copies may lose a locator or have a tool result redacted.
// The framework can keep the originals in a checkpoint or reuse them next turn.
func copyForPrompt(src []*schema.Message) []*schema.Message {
	out := make([]*schema.Message, len(src))
	for i, m := range src {
		c := *m
		c.Extra = maps.Clone(m.Extra)
		c.ToolCalls = slices.Clone(m.ToolCalls)
		out[i] = &c
	}
	return out
}

type viewRect struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

type viewReceipt struct {
	Ref    string    `json:"ref"`
	State  string    `json:"state"`
	Source string    `json:"source,omitempty"`
	Rect   *viewRect `json:"rect,omitempty"`
	Grid   string    `json:"grid,omitempty"`
	Width  int       `json:"width,omitempty"`
	Height int       `json:"height,omitempty"`
	Reason string    `json:"reason,omitempty"`
	bytes  int64     // recovered from the adjacent gateway descriptor, never from text
}

type receiptGroup struct {
	Views []viewReceipt `json:"views"`
}

// References name positions in this run. Neither a raw revision ID nor the
// content hash alone distinguishes two identical pictures at different places.
func observationKey(prefix string, parts ...any) string {
	b, _ := json.Marshal(parts)
	return prefix + "_" + digestBytes(b)[:24]
}

func newObservation(run string, m *schema.Message, name, args string, ordinal int) viewReceipt {
	key := m.ToolCallID
	if key == "" {
		key = fmt.Sprint("input/", ordinal)
		if k, _ := m.Extra[viewInputKey].(string); k != "" {
			key = k
		}
		if k, _ := m.Extra["creative_supplement"].(string); k != "" {
			key = "supplement/" + k
		}
		if k, _ := m.Extra["creative_history_group"].(string); k != "" {
			key = "history/" + k + "/" + key
		}
	}
	id := messageImageID(m)
	v := viewReceipt{Source: "参考图 " + referenceLabel(id)}
	if label := extensionProofTools[name]; label != "" {
		v.Source = label
	}
	switch name {
	case inspectImageTool, readImageDocTool:
		v.Source, v.Rect = documentViewSource(name, m.Content, args)
	case renderViewTool:
		v.Source = sceneViewSource(args, m.Content)
	case readAssetTool:
		v.Source = "素材 " + referenceLabel(id)
	}
	if r, ok := reviewOf(m); ok {
		v.Source = fmt.Sprintf("批末合成，文档 %s 第%s版 composite", r.Doc, r.Revision)
		v.Rect = &r.Canvas
	}
	v.Ref = observationKey("O", run, key, name, id, v.Source, v.Rect)
	return v
}

func documentViewSource(name, raw, args string) (string, *viewRect) {
	var body struct {
		Trial        string          `json:"trial_id"`
		Backdrop     string          `json:"backdrop"`
		ID           string          `json:"document_id"`
		Revision     string          `json:"rendered_revision"`
		Preview      string          `json:"preview_revision"`
		Behind       bool            `json:"preview_behind"`
		Materials    json.RawMessage `json:"materials"`
		Grid         bool
		Rect, Canvas viewRect
	}
	if json.Unmarshal([]byte(raw), &body) != nil {
		return "图像观察，定位未知", nil
	}
	if len(body.Materials) > 0 {
		return "工程素材预览，非画幅坐标", nil
	}
	target := stringArgument(args, "view")
	if target == "" {
		target = "composite"
	}
	if layer := stringArgument(args, "layer_id"); layer != "" {
		target += " " + layer
	}
	r, rev := body.Rect, body.Revision
	if name == readImageDocTool {
		r, rev = body.Canvas, body.Preview
	}
	label := fmt.Sprintf("文档 %s 第%s版 %s", body.ID, rev, target)
	if body.Trial != "" {
		label = fmt.Sprintf("未采用试画 %s · %s · 底稿%s", body.Trial, body.Backdrop, label)
	}
	if body.Grid {
		label += " 含定位网格"
	}
	if body.Behind {
		return label + " 旧预览，仅供对照", nil
	}
	if rev == "" || body.ID == "" || r.Width <= 0 || r.Height <= 0 || r.X < 0 || r.Y < 0 {
		return label + " 定位未知", nil
	}
	return label, &r
}

func sceneViewSource(args, raw string) string {
	var a, b map[string]json.RawMessage
	_ = json.Unmarshal([]byte(args), &a)
	_ = json.Unmarshal([]byte(raw), &b)
	facts := func(in map[string]json.RawMessage, keys ...string) string {
		var out []string
		for _, k := range keys {
			if val := in[k]; len(val) > 0 {
				out = append(out, k+"="+string(val))
			}
		}
		return strings.Join(out, " ")
	}
	if a != nil {
		if a["mode"] == nil {
			a["mode"] = json.RawMessage(`"clay"`)
		}
		if a["frame"] == nil && a["shot"] == nil {
			a["frame"] = json.RawMessage("0")
		}
		if a["depth_of_field"] == nil {
			a["depth_of_field"] = json.RawMessage("false")
		}
	}
	return "场景取景 " + facts(a, "document_id", "shot", "camera_object_id", "viewpoint", "preset", "frame", "mode", "depth_of_field") +
		"。实际 " + facts(b, "scene_revision", "exposure", "render_capability") + "。未记录项未知，仅供对照"
}

func (v viewReceipt) gridID(img *llmgateway.ImageInput) string {
	return observationKey("V", v.Ref, v.Rect, v.Width, v.Height, img.RevisionID, img.Digest, img.MIME, img.ByteSize)
}

func (v viewReceipt) attached(img *llmgateway.ImageInput) viewReceipt {
	v.State = "attached"
	v.Width, v.Height = img.PixelWidth, img.PixelHeight
	v.Grid = v.gridID(img)
	return v
}

func (v viewReceipt) missing(reason string) viewReceipt {
	v.State, v.Reason = "omitted", reason
	if reason != "capacity" && reason != "superseded" {
		v.State, v.Source, v.Rect = "unavailable", "", nil
	}
	return v
}

func receiptBlock(views []viewReceipt) llmgateway.Block {
	b, _ := json.Marshal(receiptGroup{views})
	return llmgateway.Block{Kind: llmgateway.BlockText, Text: string(b)}
}

// A free-form user string, a tool body or a legacy size label is never a
// delivery receipt. The binder alone can pair a JSON block with an image.
func recordedView(messages []llmgateway.Message, ref string) (viewReceipt, bool) {
	for _, m := range messages {
		if m.Role != llmgateway.RoleUser && (m.Role != llmgateway.RoleTool || m.ToolCallID == "") {
			continue
		}
		for i, b := range m.Blocks {
			if m.Role == llmgateway.RoleTool && (i == 0 || i+1 >= len(m.Blocks) || m.Blocks[i+1].Image == nil) {
				continue
			}
			if b.Kind != llmgateway.BlockText || !strings.HasPrefix(b.Text, `{"views":[`) || !strings.Contains(b.Text, ref) {
				continue
			}
			var group receiptGroup
			if json.Unmarshal([]byte(b.Text), &group) != nil {
				continue
			}
			if v, ok := group.find(ref, m.Blocks, i); ok {
				return v, true
			}
		}
	}
	return viewReceipt{}, false
}

func (g receiptGroup) find(ref string, blocks []llmgateway.Block, index int) (viewReceipt, bool) {
	for _, v := range g.Views {
		if v.Ref != ref && v.Grid != ref {
			continue
		}
		if v.State != "attached" {
			if v.Ref == ref && strings.HasPrefix(ref, "O_") && index == 1 && blocks[0].Text == omissionLabel && len(blocks) == 2 {
				return v, true
			}
			continue
		}
		if index+1 >= len(blocks) || v.Width <= 0 || v.Height <= 0 {
			continue
		}
		img := blocks[index+1]
		if img.Kind != llmgateway.BlockImageInput || img.Image == nil || v.gridID(img.Image) != v.Grid {
			continue
		}
		v.bytes = img.Image.ByteSize
		return v, true
	}
	return viewReceipt{}, false
}

const omissionLabel = "以下观察本次未附图。容量不足可点名取回，不代表需要重新授权。依赖同时对照的修改请等所需图片齐备。"

// Rebuild from the actual sources on each bind. The ADK message slice is
// ordered by dialogue, not by attachment priority.
type promptViews struct {
	prior     map[int]*schema.Message
	byIndex   map[int]viewReceipt
	order     []int
	missing   []viewReceipt
	exact     map[int]viewReceipt
	requested map[int]bool
}

func collectViews(run string, src []*schema.Message, names, args map[string]string, requested []viewReceipt, previous toolImageHistory) *promptViews {
	p := &promptViews{byIndex: map[int]viewReceipt{}, exact: map[int]viewReceipt{}, requested: map[int]bool{}}
	byRef := map[string]int{}
	ordinal := 0
	for i, m := range src {
		name := messageToolName(m, names)
		if messageImageID(m) == "" || (m.Role == schema.Tool && name != readAssetTool && name != renderViewTool && !imageReadResult(name) && extensionProofTools[name] == "") {
			continue
		}
		v := newObservation(run, m, name, args[m.ToolCallID], ordinal)
		if m.Role != schema.Tool {
			ordinal++
		}
		p.byIndex[i] = v
		byRef[v.Ref] = i
	}
	originals := slices.Clone(src)
	retainDocumentPreviews(src, names)
	for _, r := range requested {
		i, ok := byRef[r.Ref]
		if !ok {
			ref := r.Ref
			if r.Grid != "" {
				ref = r.Grid
			}
			p.missing = append(p.missing, viewReceipt{Ref: ref}.missing("expired"))
			continue
		}
		if r.Grid != "" {
			p.exact[i] = r
		}
		if !p.requested[i] {
			p.order = append(p.order, i)
		}
		p.requested[i] = true
		src[i] = originals[i]
	}
	// A deliberate current inspection must be visible even if older uploads
	// already took every slot. Keep historical references behind current work.
	var active, rest []int
	for _, i := range imageMessageOrder(src) {
		if p.requested[i] {
			continue
		}
		m := src[i]
		name := messageToolName(m, names)
		if m.Extra[batchReviewKey] != nil || m.Role == schema.Tool && m.Extra["creative_history_group"] == nil && (name == inspectImageTool || name == renderViewTool || name == readImageDocTool || extensionProofTools[name] != "") {
			active = append(active, i)
		} else {
			rest = append(rest, i)
		}
	}
	p.order = append(p.order, active...)
	p.order = append(p.order, rest...)
	p.carryOverviews(src, originals, previous)
	for i := range src {
		if v, ok := p.byIndex[i]; ok && messageImageID(src[i]) == "" {
			p.missing = append(p.missing, v.missing("superseded"))
		}
	}
	return p
}

// Link all uses of a shared attachment to its actual byte descriptor. Keep
// the delivery information outside the original tool projections.
func (p *promptViews) annotate(src []*schema.Message, messages []llmgateway.Message) []llmgateway.Message {
	uses := map[string][]int{}
	for _, i := range p.order {
		if _, ok := p.byIndex[i]; ok {
			if id := messageImageID(src[i]); id != "" {
				uses[id] = append(uses[id], i)
			}
		}
	}
	for i, m := range messages {
		var out []llmgateway.Block
		for _, b := range m.Blocks {
			if b.Image != nil && b.Image.PixelWidth > 0 && b.Image.PixelHeight > 0 {
				var views []viewReceipt
				for _, idx := range uses[b.Image.RevisionID] {
					v := p.byIndex[idx].attached(b.Image)
					if want := p.exact[idx]; want.Grid != "" && want.Grid != v.Grid {
						continue
					}
					views = append(views, v)
				}
				if len(views) > 0 {
					out = append(out, receiptBlock(views))
				}
			}
			out = append(out, b)
		}
		if len(m.Blocks) != len(out) {
			messages[i].Blocks = out
		}
	}
	if len(p.missing) > 0 {
		messages = append(messages, llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: omissionLabel}, receiptBlock(p.missing)}})
	}
	return messages
}

func (p *promptViews) omit(i int, reason string) {
	if v, ok := p.byIndex[i]; ok {
		if r := p.exact[i]; r.Grid != "" {
			v.Ref = r.Grid
		}
		p.missing = append(p.missing, v.missing(reason))
		delete(p.byIndex, i)
	}
}

const viewInputKey = "creative_view_origin"

const recallViewsTool = "recall_views"

func recallInfo() *schema.ToolInfo {
	return &schema.ToolInfo{Name: recallViewsTool, Desc: "按需将本轮已登记的画面放在下一次请求里共同查看，不重渲染。普通读图会直接附图。refs 取独立 views 说明的 ref（允许适配尺寸）或 grid（原实发尺寸）。requested 仅代表已受理，核对 attached 后再比较。图内像素除以实发宽高得到比例，paint_image 用 normalized 和原 rect 作为 reference_rect，半径仍为画幅像素。引用不能用作写入参数。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"refs": {Type: schema.Array, Required: true, Desc: "1 至 8 个不同的本轮 ref 或 grid，按对照顺序", ElemInfo: &schema.ParameterInfo{Type: schema.String}},
	})}
}

// Successful model steps are the only record of a delivered variant. Read
// just this run's matching requests, newest first. Neither user input nor an
// unconfirmed provider dispatch is an observation index.
func deliveredViews(ctx context.Context, tx store.TxAccountScope, run string, refs []string) ([]viewReceipt, error) {
	if len(refs) == 0 {
		return nil, nil
	}
	matches := make([]viewReceipt, len(refs))
	remaining := len(refs)
	rows, err := tx.QueryPage(ctx, "creative_agent_steps", "input", `run_id=$2 AND kind='model' AND state='succeeded'
  AND EXISTS (SELECT FROM unnest($3::text[]) AS refs(id) WHERE strpos(input::text,refs.id)>0)`, []store.OrderBy{{Column: "ordinal", Desc: true}}, maxRunSteps, 0, run, refs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for remaining > 0 && rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		var input llmgateway.ChatRequest
		if err = json.Unmarshal(raw, &input); err != nil {
			return nil, err
		}
		for i, key := range refs {
			if matches[i].Ref != "" {
				continue
			}
			if v, ok := recordedView(input.Messages, key); ok {
				if key == v.Ref {
					v.Grid = ""
				}
				matches[i] = v
				remaining--
			}
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	for i, key := range refs {
		if matches[i].Ref == "" {
			matches[i] = viewReceipt{Ref: key, State: "unknown"}
		}
	}
	return matches, nil
}

func parseViewRefs(raw string) ([]string, error) {
	var input struct {
		Refs []string `json:"refs"`
	}
	if strictArguments(raw, &input) != nil || len(input.Refs) < 1 || len(input.Refs) > 8 {
		return nil, creativeops.ErrValidation
	}
	seen := map[string]bool{}
	for _, r := range input.Refs {
		if len(r) == 0 || len(r) > 64 || seen[r] || strings.IndexFunc(r, func(c rune) bool { return c < 33 || c > 126 }) >= 0 {
			return nil, creativeops.ErrValidation
		}
		seen[r] = true
	}
	return input.Refs, nil
}

func (h *runtimeHandler) recallViews(ctx context.Context, raw string) (string, error) {
	refs, err := parseViewRefs(raw)
	if err != nil {
		return "", err
	}
	for _, key := range refs {
		if len(key) != 26 || (!strings.HasPrefix(key, "O_") && !strings.HasPrefix(key, "V_")) {
			return "", refuseTool("无法使用该观察引用。请核对本轮可用的来源。")
		}
	}
	err = h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := effectiveConsentInTx(ctx, tx, h.held.ConsentID)
		if err != nil {
			return err
		}
		if !consentHas(consent, "image_preview") {
			return ErrEgressRequired
		}
		vs, err := deliveredViews(ctx, tx, h.held.RunID, refs)
		if err != nil {
			return err
		}
		for _, v := range vs {
			if v.State == "unknown" || v.State == "unavailable" {
				return refuseTool("无法使用该观察引用。请核对本轮可用的来源。")
			}
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return marshalContext(map[string][]string{"requested": refs})
}

// Only the last completed tool batch requests joint viewing. Do not make a
// prior choice sticky, including after steering or checkpoint restoration.
func requestedViews(src []*schema.Message) []string {
	results := map[string]string{}
	for i := len(src) - 1; i >= 0; i-- {
		m := src[i]
		if m.Extra["creative_history_group"] != nil {
			break
		}
		if m.Role == schema.Tool {
			results[m.ToolCallID] = m.Content
		}
		if m.Role != schema.Assistant {
			continue
		}
		var refs []string
		for _, c := range m.ToolCalls {
			if c.Function.Name != recallViewsTool {
				continue
			}
			var response struct {
				Requested []string `json:"requested"`
			}
			if json.Unmarshal([]byte(results[c.ID]), &response) != nil {
				continue
			}
			for _, ref := range response.Requested {
				if !slices.Contains(refs, ref) {
					refs = append(refs, ref)
				}
			}
		}
		return refs
	}
	return nil
}

// Limit this detector to uninterrupted, redundant inspections of one
// document. A change in target, evidence, a new directive, a comparison in
// one answer, or the assistant explaining a new question breaks the chain.
// A similar rectangle is a reason to offer help, never evidence for a stop.
type inspection struct {
	Parent, Source, Ref, Image string
	Rect                       viewRect
	Width, Height              int
}

func inspectionTail(src []*schema.Message, p *promptViews) []inspection {
	var tail []inspection
	for i := len(src) - 1; i > 0 && len(tail) < 6; i -= 2 {
		m, a := src[i], src[i-1]
		if m.Role != schema.Tool || a.Role != schema.Assistant || len(a.ToolCalls) != 1 || a.Content != "" || m.Extra["creative_history_group"] != nil {
			break
		}
		call := a.ToolCalls[0]
		if call.ID != m.ToolCallID || call.Function.Name != inspectImageTool || !strings.HasSuffix(call.ID, "_0") {
			break
		}
		v := p.byIndex[i]
		var raw struct {
			Width, Height int
			Measurement   json.RawMessage
		}
		if v.Rect == nil || json.Unmarshal([]byte(m.Content), &raw) != nil || len(raw.Measurement) > 0 || raw.Width < 1 || raw.Height < 1 {
			break
		}
		if len(tail) > 0 && tail[0].Source != v.Source {
			break
		}
		tail = append(tail, inspection{strings.TrimSuffix(call.ID, "_0"), v.Source, v.Ref, messageImageID(m), *v.Rect, raw.Width, raw.Height})
	}
	return tail
}

func sameInspectionArea(a, b inspection) bool {
	x, y := a.Rect, b.Rect
	// Only very small translations of the same crop get a non-blocking hint.
	return x.Width == y.Width && x.Height == y.Height &&
		max(x.X-y.X, y.X-x.X) <= x.Width/50 && max(x.Y-y.Y, y.Y-x.Y) <= x.Height/50
}

// Compare the actual pair that reached the model, including encoded
// precision. New upload IDs and new call IDs alone do not change the pixels.
func inspectionEvidence(tail []inspection, messages []llmgateway.Message) (string, string) {
	if len(tail) < 4 || !sameInspectionArea(tail[0], tail[2]) || !sameInspectionArea(tail[1], tail[3]) {
		return "", ""
	}
	if tail[0].Rect != tail[2].Rect || tail[1].Rect != tail[3].Rect {
		return "", "相邻取景有重叠。可直接比较已有画面，只有需要新细节时再取景。"
	}
	var facts, labels []string
	for i, v := range tail[:2] {
		prev := tail[i+2]
		if v.Width != prev.Width || v.Height != prev.Height {
			return "", ""
		}
		sent, ok := recordedView(messages, v.Ref)
		if !ok {
			return "", ""
		}
		digest := ""
		for _, m := range messages {
			for _, b := range m.Blocks {
				if b.Image != nil && b.Image.RevisionID == v.Image {
					digest = b.Image.Digest
				}
			}
		}
		if sent.State == "attached" && digest == "" {
			return "", ""
		}
		facts = append(facts, observationKey("e", v.Source, v.Rect, v.Width, v.Height, sent.State, sent.Reason, sent.Width, sent.Height, digest))
		label := v.Ref + " 未附图 " + sent.Reason
		if sent.State == "attached" {
			label = fmt.Sprintf("%s 已附图 %d×%d", v.Ref, sent.Width, sent.Height)
		}
		labels = append(labels, label)
	}
	return observationKey("pair", facts), strings.Join(labels, "，") + "。按 views 中的 rect 和实发网格定位。已齐备时直接完成委托或说明观察结论。缺图可用 recall_views 点名同看，超限时缩小组合或说明缺口。不要用重复渲染替代取回。确需反复对比，请先说明这次要检查的新细节。"
}

func (h *runtimeHandler) guideInspection(ctx context.Context, src []*schema.Message, p *promptViews, messages []llmgateway.Message) ([]llmgateway.Message, string, error) {
	tail := inspectionTail(src, p)
	key, hint := inspectionEvidence(tail, messages)
	if hint == "" {
		return messages, "", nil
	}
	if key != "" && len(tail) >= 6 {
		// Both matching corrections must have gone out on successful requests
		// *before* the calls that ignored them. Never use an in-memory counter.
		n, err := h.scope.Count(ctx, "creative_agent_steps", `run_id=$2 AND kind='model' AND state='succeeded'
   AND id IN ($3,$4) AND context_composition->>'review_cue'=$5`, h.held.RunID, tail[1].Parent, tail[3].Parent, key)
		if err != nil {
			return nil, "", err
		}
		if n == 2 {
			return nil, "", errObservationStalled
		}
		if n == 1 {
			hint += " 仍无法继续时，请直接交代已完成的部分、未完成的目标和需要的具体信息。"
		}
	}
	msg := llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "回看进展。" + hint}}}
	return append(messages, msg), key, nil
}

// Only the cached previous overview is eligible. Keeping an earlier view
// must never trigger additional fetches or shrink a current comparison.
func (p *promptViews) carryOverviews(src, originals []*schema.Message, previous toolImageHistory) {
	for i, m := range originals {
		if src[i] == m || p.requested[i] {
			continue
		}
		for key := range previous.near {
			if key.call == m.ToolCallID && key.id == messageImageID(m) {
				if p.prior == nil {
					p.prior = map[int]*schema.Message{}
				}
				p.prior[i] = m
			}
		}
	}
}

func (p *promptViews) reuseOverview(src []*schema.Message, ready map[int]preparedView, cached *llmgateway.ImageInput, l Limits) {
	if cached == nil || len(p.prior) == 0 || len(ready) >= l.ImagePreviewCount {
		return
	}
	// Share one overview allowance. Explicit recall takes the ordinary
	// priority path and is not subject to this opportunistic reuse limit.
	total := cached.ByteSize
	for _, v := range ready {
		if v.image != nil {
			if v.image.RevisionID == cached.RevisionID {
				return
			}
			total += v.image.ByteSize
		}
	}
	if total > min(overviewBytes, l.ImagePreviewTotalBytes) {
		return
	}
	for i := len(src) - 1; i >= 0; i-- {
		m := p.prior[i]
		if m == nil || messageImageID(m) != cached.RevisionID {
			continue
		}
		src[i] = m
		p.order = append(p.order, i)
		ready[i] = preparedView{image: cached}
		ref := p.byIndex[i].Ref
		p.missing = slices.DeleteFunc(p.missing, func(v viewReceipt) bool { return v.Ref == ref && v.Reason == "superseded" })
		return
	}
}
