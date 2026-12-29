package creativeagent

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The gateway caps a single dispatch. This limit never applies to the registry,
// the executable bindings, the compatibility digest or Skill validation.
const maxPromptTools = 64

type toolFocus struct {
	brushDocument                   string // Only the originating editor, never a reference or a requested ID.
	image, scene, materials, studio bool
	methods                         map[string][]string
}

type toolPriorities struct {
	exact, found, required, recent, retained []string
	active                                   bool
	canvasRead                               bool
}

func (p *toolPriorities) addMethod(refs []string) {
	p.active = true
	for _, ref := range refs {
		name, _, _ := strings.Cut(dependencyRef(ref), "@")
		p.required = append(p.required, name)
	}
}

// A paired successful search earns priority on the next request. Older
// discoveries stay at the end of the queue, subject to current availability.
// Order comes from calls, not from parallel completions or the database clock.
func (h *runtimeHandler) toolPriorities(messages []*schema.Message) toolPriorities {
	var p toolPriorities
	if h.held.Skill != nil {
		p.addMethod(h.held.Skill.Manifest.Dependencies())
	}
	p.active = p.active || len(h.focus.methods) > 0
	results := map[string]string{}
	rounds := 0
	for i := len(messages) - 1; i >= 0; i-- {
		m := messages[i]
		if group, _ := m.Extra["creative_history_group"].(string); group != "" {
			continue
		}
		if m.Role == schema.Tool {
			results[m.ToolCallID] = m.Content
			continue
		}
		if m.Role != schema.Assistant {
			continue
		}
		for _, c := range m.ToolCalls {
			name := c.Function.Name
			p.fromCall(name, c.Function.Arguments, results[c.ID], rounds, h.focus.methods)
		}
		rounds++
	}
	return p
}

func (p *toolPriorities) fromCall(name, args, replyText string, rounds int, methods map[string][]string) {
	switch name {
	case searchToolsTool:
		var page toolPage
		if json.Unmarshal([]byte(replyText), &page) != nil {
			return
		}
		q, err := parseToolQuery(args)
		if err != nil {
			return
		}
		for _, item := range page.Matches {
			switch {
			case rounds > 0:
				p.retained = append(p.retained, item.Name)
			case len(q.Names) > 0:
				p.exact = append(p.exact, item.Name)
			default:
				p.found = append(p.found, item.Name)
			}
		}
	case loadSkillTool:
		var reply struct {
			Version string `json:"skill_version_id"`
		}
		if json.Unmarshal([]byte(replyText), &reply) == nil && reply.Version != "" {
			if deps, ok := methods[reply.Version]; ok {
				p.addMethod(deps)
			}
		}
	default:
		if name == readCanvasTool && stringArgument(replyText, "canvas_id") != "" {
			p.canvasRead = true
		}
		if rounds < 2 {
			p.recent = append(p.recent, name)
		} else if replyText != "" {
			p.retained = append(p.retained, name)
		}
	}
}

var (
	entryControls = []string{searchToolsTool, searchSkillsTool, loadSkillTool, readResultTool, recallViewsTool}
	imageActions  = []string{readImageDocTool, inspectImageTool, editImageDocTool, paintImageTool, getImageSelectionTool, transformImageTool, exportImageTool}
	// Projection order must not depend on the entry editor or recent calls.
	wirePrefix = slices.Concat(entryControls, imageActions, []string{readCanvasTool, readAssetTool, updatePlanTool, editCanvasTool, searchAssetsTool, conversationAssetsTool, setNodePromptTool, generateNodeTool, compressImageTool, saveLibraryTool, searchWebTool, readWebpageTool, searchImagesTool, importWebImagesTool})
)

func (h *runtimeHandler) candidates(p toolPriorities) []string {
	names := slices.Clone(entryControls)
	if p.active {
		names = append(names, readSkillTool)
	}
	names = append(names, p.exact...)
	names = append(names, p.recent...)
	if h.focus.image {
		names = append(names, imageActions...)
	}
	if h.focus.scene {
		names = append(names, readSceneTool, renderViewTool, editSceneTool, poseCharacterTool, writeModelTool, exportShotsTool)
		if h.focus.studio {
			names = append(names, "inspect_studio", "adjust_studio", "inspect_grip", "set_grip")
		}
	}
	names = append(names, readCanvasTool)
	if !h.focus.image && !h.focus.scene {
		names = append(names, editCanvasTool)
	}
	names = append(names, p.found...)
	names = append(names, p.required...)
	if slices.Contains(p.required, readSceneTool) || slices.Contains(p.recent, readSceneTool) || slices.Contains(p.recent, editSceneTool) {
		names = append(names, renderViewTool)
	}
	names = append(names, readAssetTool, updatePlanTool)
	if !h.focus.image {
		names = append(names, searchAssetsTool, conversationAssetsTool)
	}
	if !h.focus.image && !h.focus.scene {
		names = append(names, setNodePromptTool, generateNodeTool, compressImageTool, saveLibraryTool, searchWebTool, readWebpageTool, searchImagesTool, importWebImagesTool)
	}
	return append(names, p.retained...)
}

func (h *runtimeHandler) capabilityHint() string {
	vision := "当前模型仅能核对文字和参数，不能声称看过图片。"
	if h.held.Model.Capability.ImageInput {
		vision = "模型支持看图，以实际附图为准。"
		if !h.previewEnabled {
			vision += "本轮未开放图片预览。"
		}
	}
	scope := "素材检索限内置资源，search_assets 指定 source=builtin。"
	if h.isLibraryEnabled() {
		scope = "素材检索可选账号库和内置资源。"
	}
	if h.allowed(shareBrushTool) {
		scope += "创作者想接笔时，可查找分享手绘笔刷的工具。"
	}
	return vision + scope
}

// Prioritize the callback for a scoped extension turn before fitting the budget.
// Only the existing authorized bindings in available can be offered.
var extensionTurnTools func([]*schema.Message) []string

// A presentation can yield to the creator. An explicit empty tool set
// limits only its acknowledgement, never subsequent input or a failed tool.
var extensionTextOnly func([]*schema.Message) bool

// An extension may stop offering a redundant read for the current turn.
// This can only narrow the projection of already authorized tools.
var extensionOmitRecall func(*runtimeHandler, []*schema.Message) bool

// Rebuild from executable bindings every turn. A previous request's ToolInfos
// is only its wire projection, never the list of what the agent may call.
func (h *runtimeHandler) chooseTools(ctx context.Context, messages []*schema.Message, budget int) ([]*schema.ToolInfo, []llmgateway.ToolDefinition, string, error) {
	if extensionTextOnly != nil && extensionTextOnly(messages) {
		return []*schema.ToolInfo{}, nil, "", nil
	}
	if !h.held.Model.Capability.ToolCalling {
		return nil, nil, "", nil
	}
	available := map[string]agentToolDefinition{}
	var full []string
	for _, d := range h.service.toolDefinitions() {
		if d.supported(h) && (!d.library || h.isLibraryEnabled()) {
			available[d.entry.Key] = d
			full = append(full, d.entry.Key)
		}
	}
	if extensionOmitRecall != nil && extensionOmitRecall(h, messages) && !h.preDiscovery && !h.service.testFullToolSet {
		delete(available, recallViewsTool)
	}
	p := h.toolPriorities(messages)
	order := h.candidates(p)
	if extensionTurnTools != nil {
		order = append(extensionTurnTools(messages), order...)
	}
	// Successful canvas reads often lead to an edit. Offer the definition
	// at the lowest priority, never as a new grant or a required action.
	extraCanvas := (h.service.testCanvasAlways || p.canvasRead) && !slices.Contains(order, editCanvasTool) && !h.service.testFullToolSet && !h.preDiscovery
	if extraCanvas {
		order = append(order, editCanvasTool)
	}
	if h.service.testFullToolSet {
		order = full
	}
	hint := h.capabilityHint()
	if h.preDiscovery {
		order = full
		hint = ""
	}
	var infos []*schema.ToolInfo
	for _, name := range order {
		d, ok := available[name]
		if !ok {
			continue
		}
		delete(available, name)
		info, err := d.bind(h).Info(ctx)
		if err != nil {
			return nil, nil, "", err
		}
		infos = append(infos, info)
	}
	defs, err := llmgateway.EinoToolDefinitions(infos)
	if err != nil {
		return nil, nil, "", err
	}
	if h.preDiscovery {
		return infos, defs, hint, nil
	}
	if extraCanvas && len(defs) > 0 && defs[len(defs)-1].Name == editCanvasTool {
		text, images := h.draftSize(messages, false)
		if text+hintBytes(hint)+toolDefinitionBytes(defs) > h.textRoom(images) {
			infos, defs = infos[:len(infos)-1], defs[:len(defs)-1]
		}
	}
	infos, defs, hint, err = fitToolSet(infos, defs, p, budget, hint)
	if err == nil && !h.service.testFullToolSet {
		stableDefinitions(infos, defs, wirePrefix)
	}
	return infos, defs, hint, err
}

// Selection is priority-ordered for admission only. Reorder the two wire
// projections together, keeping the entry tools first and extensions in
// canonical order. Search receipts retain the caller's requested order.
func stableDefinitions(infos []*schema.ToolInfo, defs []llmgateway.ToolDefinition, base []string) {
	slots := make(map[string]int, len(defs))
	for i, d := range defs {
		slots[d.Name] = i
	}
	ordered := make([]string, 0, len(defs))
	for _, name := range base {
		if _, ok := slots[name]; ok {
			ordered = append(ordered, name)
		}
	}
	n := len(ordered)
	for _, d := range defs {
		if !slices.Contains(base, d.Name) {
			ordered = append(ordered, d.Name)
		}
	}
	slices.Sort(ordered[n:])
	for i, key := range ordered {
		j := slots[key]
		if i == j {
			continue
		}
		slots[defs[i].Name] = j
		infos[i], infos[j] = infos[j], infos[i]
		defs[i], defs[j] = defs[j], defs[i]
	}
}

func discoveryControl(name string) bool {
	switch name {
	case searchToolsTool, readResultTool, loadSkillTool, searchSkillsTool, recallViewsTool, readSkillTool:
		return true
	}
	return false
}

func fitToolSet(infos []*schema.ToolInfo, defs []llmgateway.ToolDefinition, p toolPriorities, budget int, hint string) ([]*schema.ToolInfo, []llmgateway.ToolDefinition, string, error) {
	if len(infos) <= maxPromptTools && toolDefinitionBytes(defs)+len(hint) <= budget {
		return infos, defs, hint, nil
	}
	// Reserve the actual space needed for the omission notice before
	// offering lower-priority tools. This only runs on constrained requests.
	room := budget - len(hint)
	var delayed []string
	var chosen []int
	for i, d := range defs {
		size := toolDefinitionBytes(defs[i : i+1])
		if len(chosen) < maxPromptTools && (size <= room || discoveryControl(d.Name)) {
			chosen = append(chosen, i)
			room -= size
		} else if p.requested(d.Name) {
			delayed = append(delayed, d.Name)
		}
	}
	for len(delayed) > 0 {
		notice := "因本次容量暂未展开 " + strings.Join(delayed, ",") + "。用 search_tools 的 names 缩小范围。"
		if len(notice) <= room {
			hint += notice
			break
		}
		if len(chosen) == 0 || discoveryControl(defs[chosen[len(chosen)-1]].Name) {
			// At this point only the fixed controls remain. Name the omitted
			// group collectively rather than spend the entire budget listing it.
			hint += "容量不足，除已列工具外的匹配项和方法依赖暂未展开。用 search_tools 的 names 缩小范围。"
			break
		}
		i := chosen[len(chosen)-1]
		chosen = chosen[:len(chosen)-1]
		room += toolDefinitionBytes(defs[i : i+1])
		if p.requested(defs[i].Name) {
			delayed = append([]string{defs[i].Name}, delayed...)
		}
	}
	for n, i := range chosen {
		infos[n], defs[n] = infos[i], defs[i]
	}
	return infos[:len(chosen)], defs[:len(chosen)], hint, nil
}
func (p *toolPriorities) requested(name string) bool {
	return slices.Contains(p.exact, name) || slices.Contains(p.found, name) || slices.Contains(p.required, name)
}

func (f *toolFocus) addInput(kind string, version int, document string) {
	switch kind {
	case "scene_ref", "scene_context":
		f.scene = true
	case "image_ref", "image_context":
		f.image = true
		if kind == "image_context" {
			f.brushDocument = document
		}
		f.materials = f.materials || kind == "image_context" && version == 1
	}
}
func initialFocus(blocks []Block, scenes []sceneInput) toolFocus {
	var f toolFocus
	for _, b := range blocks {
		f.addInput(b.Type, 0, "")
	}
	for _, s := range scenes {
		kind, _ := s.Snapshot["kind"].(string)
		version, _ := s.Snapshot["materials_version"].(int)
		doc, _ := s.Snapshot["document_id"].(string)
		if kind == "scene_context" && s.Snapshot["studio"] != nil {
			f.studio = true
		}
		f.addInput(kind, version, doc)
	}
	return f
}
func frozenFocus(ctx context.Context, tx store.TxAccountScope, run string) (toolFocus, error) {
	var f toolFocus
	// Use the frozen submission, never the currently open tab or text in a tool result.
	rows, err := tx.Query(ctx, "creative_run_inputs", "source_revision_snapshot", `run_id=$2 AND batch_ordinal=0 AND source_revision_snapshot->>'kind' IN ('scene_ref','scene_context','image_ref','image_context')`, run)
	if err != nil {
		return f, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return f, err
		}
		var v struct {
			Kind     string         `json:"kind"`
			Studio   *StudioContext `json:"studio"`
			Document string         `json:"document_id"`
			Version  int            `json:"materials_version"`
		}
		if err := json.Unmarshal(raw, &v); err != nil {
			return f, err
		}

		if v.Kind == "scene_context" && v.Studio != nil {
			f.studio = true
		}
		f.addInput(v.Kind, v.Version, v.Document)
	}
	return f, rows.Err()
}

func hintBytes(hint string) int {
	if hint == "" {
		return 0
	}
	return 1 + len(hint)
}
