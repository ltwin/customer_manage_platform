package creativeimagedoc

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
)

// Hash each effective change to a stable target independently. The raw call
// still covers generated layers and code for which no stable target exists.
// A retry cannot evade a rejected change by splitting a batch or appending
// unrelated fields. Compare postconditions, not JSON patch spellings.
func (p *agentCompiler) fieldEffects(title string, layers []Layer) []string {
	var effects []string
	if p.rename != nil {
		var op struct{ Title string }
		if json.Unmarshal(p.rename, &op) == nil && strings.TrimSpace(op.Title) != title {
			effects = append(effects, digest("meta", "title", strings.TrimSpace(op.Title)))
		}
	}
	for _, next := range layers {
		prev, ok := p.original[next.ID]
		if !ok || reflect.DeepEqual(prev, next) {
			continue
		}
		before, after := intentFields(prev), intentFields(next)
		for _, field := range differingFields(before, after) {
			value, present := after[field]
			effects = append(effects, digest(next.ID, field, present, value))
		}
	}
	slices.Sort(effects)
	return effects
}

func intentFields(l Layer) fieldSet {
	values := attributeValues(l)
	values["position"] = digest(l.X, l.Y)
	values["clipped"] = scalar(l.Clipped)
	values["lock"] = scalar(l.Locked)
	values["lock.position"] = scalar(l.PositionLocked)
	values["lock.transparency"] = scalar(l.TransparencyLocked)
	values["lock.pixels"] = scalar(l.PixelsLocked)
	if l.Mask != nil {
		values["mask.default"] = l.Mask.Default
		values["mask.enabled"] = scalar(l.Mask.Enabled)
		values["mask.density"] = scalar(l.Mask.Density)
		values["mask.feather"] = scalar(l.Mask.Feather)
	}
	return values
}

// Selection input IDs and read revisions are ephemeral. The frozen coverage,
// target and face identify the granted region across runs.
func intentRange(selection *AgentSelection) string {
	if selection == nil || selection.Usage != "limited" {
		return ""
	}
	return digest(selection.LayerID, selection.Face, selection.ManifestID)
}
