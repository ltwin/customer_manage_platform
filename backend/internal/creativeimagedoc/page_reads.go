package creativeimagedoc

import (
	"encoding/json"
	"maps"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

type pageReadsKey struct{}

// The persisted command only contains render outputs. Derive its sources
// from the server's frozen plan, including selection history replayed by the
// page. Never accept a list of dependencies from the candidate.
func (input pageEditInput) reads(touched []string) ([]string, error) {
	sources := map[string]bool{}
	for _, raw := range slices.Concat(input.History, input.Operations) {
		var op pageOp
		if json.Unmarshal(raw, &op) != nil {
			return nil, creativeops.ErrValidation
		}
		unit := "layer:" + op.ID
		switch op.Op {
		case "load_mask", "apply_mask":
			sources[unit], sources[unit+":mask"] = true, true
		case "copy_selection":
			sources[unit], sources[unit+":pixels"] = true, true
		case "sample":
			if op.ID == "" || (op.Face != "mask" && !slices.Contains(touched, unit+":pixels")) {
				// A composite sample reads all faces and their stacking order.
				return touched, nil
			}
			sources[unit] = true
			if op.Face == "mask" {
				sources[unit+":mask"] = true
			} else {
				sources[unit+":pixels"] = true
			}
		}
	}
	return slices.Sorted(maps.Keys(sources)), nil
}
