package creativeimagedoc

import (
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestPersonalHistoryEvidence(t *testing.T) {
	const pixels = "layer:A:pixels"
	check := func(want bool, proofs int, middle ...store.ImageEventRow) {
		t.Helper()
		events := []store.ImageEventRow{{ID: "A", Kind: "edit", Seq: 1, Revision: 2, Changed: []string{pixels}, HardReads: []string{"canvas"}}}
		for _, e := range append(middle, store.ImageEventRow{ID: "inverse", Kind: "edit", Changed: []string{pixels}}) {
			e.Seq = int64(len(events) + 1)
			e.Revision = events[len(events)-1].Revision
			if e.ID != "" {
				e.Revision++
			}
			events = append(events, e)
		}
		restore := map[string]bool{}
		got, err := historyEvidence(events, restore)
		if want && len(middle) > 1 && !restore[pixels] {
			t.Fatal("batch relink without a unit check")
		}
		if want && (err != nil || len(got) != proofs) || !want && !errors.Is(err, ErrResolutionStale) {
			t.Fatalf("%+v => %v %v", events, got, err)
		}
	}
	stamp := store.ImageEventRow{Kind: "protection", Layer: "A", Face: "image"}
	b := store.ImageEventRow{ID: "B", Kind: "edit", Actor: "photographer", Changed: []string{pixels}}
	inverse := store.ImageEventRow{ID: "inverseB", Kind: "edit", Actor: "photographer", Changed: []string{pixels}, Targets: []string{"B"}}
	check(true, 0, b, inverse)
	check(true, 1, stamp, b, inverse)
	check(false, 0, b, inverse, store.ImageEventRow{ID: "redoB", Kind: "edit", Actor: "photographer", Changed: []string{pixels}, Targets: []string{"inverseB"}})
	check(false, 0, b)
	check(false, 0, store.ImageEventRow{ID: "read", Kind: "edit", HardReads: []string{pixels}})
	check(false, 0, store.ImageEventRow{ID: "crop", Kind: "edit", Changed: []string{"canvas"}})
	check(false, 0, store.ImageEventRow{Kind: "protection", Layer: "B", Face: "mask", Sampled: true})
	check(true, 0, store.ImageEventRow{Kind: "protection", Layer: "A", Face: "mask"})
	check(true, 0, store.ImageEventRow{Kind: "protection", Layer: "B", Face: "image"})
}
