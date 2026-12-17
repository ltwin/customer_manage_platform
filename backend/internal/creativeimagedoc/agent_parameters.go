package creativeimagedoc

import (
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// The model gateway requires closed object schemas. Convert the bounded list
// to the original named maps only AFTER checking the journal fingerprint.
// Old calls keep their exact representation. Apply the same conversion to
// the veto fingerprint so switching formats cannot bypass a prior decision.
func expandParameters(fields map[string]any, ranges bool) error {
	raw, present := fields["parameters"]
	if !present {
		return nil
	}
	items, ok := raw.([]any)
	_, hasValues := fields["params"]
	_, hasSpec := fields["params_schema"]
	if !ok || len(items) > 32 || hasValues || hasSpec {
		return creativeops.Explain(creativeops.ErrValidation, "parameters 必须是至多 32 项的数组，不可与 params 或 params_schema 混用")
	}
	params, spec := map[string]any{}, map[string]any{}
	for i, item := range items {
		entry, _ := item.(map[string]any)
		name, _ := entry["name"].(string)
		if !paintKey(name) || params[name] != nil || entry["value"] == nil {
			return creativeops.Explain(creativeops.ErrValidation, "parameters 第 %d 项需要唯一合法的 name 和数值 value", i+1)
		}
		params[name] = entry["value"]
		if ranges {
			if len(entry) != 5 || entry["min"] == nil || entry["max"] == nil || entry["step"] == nil {
				return creativeops.Explain(creativeops.ErrValidation, "parameters 第 %d 项需 name、value、min、max、step 五个字段", i+1)
			}
			spec[name] = map[string]any{"min": entry["min"], "max": entry["max"], "step": entry["step"]}
		} else if len(entry) != 2 {
			return creativeops.Explain(creativeops.ErrValidation, "重绘只需 name 和 value，范围沿用原参数定义")
		}
	}
	delete(fields, "parameters")
	fields["params"] = params
	if ranges {
		fields["params_schema"] = spec
	}
	return nil
}

func expandImageFields(kind string, fields map[string]any) error {
	switch kind {
	case "paint_image":
		return expandParameters(fields, true)
	case "edit_image_doc":
		ops, _ := fields["operations"].([]any)
		for i, value := range ops {
			op, _ := value.(map[string]any)
			if op["op"] == "repaint" {
				if err := expandParameters(op, false); err != nil {
					return err
				}
			}
			if _, err := expandAdjustments(op, nil); err != nil {
				return atAgentOperation(i, err)
			}
		}
	}
	return nil
}
