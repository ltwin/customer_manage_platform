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
func (input pageEditInput) reads() ([]string, error) {
	// sample returns a colour to the caller. It never feeds another operation.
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
		}
	}
	return slices.Sorted(maps.Keys(sources)), nil
}
