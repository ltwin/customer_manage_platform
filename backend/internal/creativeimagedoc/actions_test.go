package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestImageActionAttributionAndRollback(t *testing.T) {
	r := setupReplay(t)
	ctx := t.Context()
	doc := r.doc(t)
	const layer = "lyr_0123456789ABCDEFGHIJK"
	const unit = "layer:" + layer
	r.add(t, doc, []Layer{{ID: layer, Kind: "pixel", Name: "底图", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}})
	run := "ccrn_photographer_requested_color"
	actor := creativedocument.Actor{Kind: "agent", RunID: &run}
	change := makeCommand(t, map[string]any{"document_id": doc, "expected": map[string]string{unit: "2", "meta": "1"}, "operations": []any{
		map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": layer, "opacity": 0.6}}},
		map[string]any{"op": "rename", "title": "调色"},
	}})
	for i := 0; i < 2; i++ {
		if _, err := creativedocument.CommandAs(ctx, r.scope, actor, change); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.command(t, doc, map[string]string{unit: "2"}, "", map[string]any{
		"op": "update_layers", "layers": []any{map[string]any{"id": layer, "opacity": 0.7}},
	}); !errors.Is(err, creativedocument.ErrConflict) {
		t.Fatal("expected conflict", err)
	}
	var actualRun, operation, owner, actionID string
	var before, seq int64
	var ops, dependencies, writes []string
	err := r.scope.QueryRow(ctx, "creative_image_actions", "action_id,run_id,operation_id,actor_kind,before_revision,operations,checked_units,changed_units",
		"document_id=$2 AND revision=3", doc).Scan(&actionID, &actualRun, &operation, &owner, &before, &ops, &dependencies, &writes)
	if err != nil {
		t.Fatal(err)
	}
	err = r.scope.QueryRow(ctx, "creative_image_collaboration_events", "seq", "document_id=$2 AND action_id=$3", doc, actionID).Scan(&seq)
	if err != nil {
		t.Fatal(err)
	}
	if actionID == "" || operation != change.OperationID || actualRun != run || owner != "agent" || before != 2 || seq != 3 ||
		!slices.Equal(ops, []string{"update_layers", "rename"}) || !slices.Contains(dependencies, unit) || !slices.Contains(writes, "meta") {
		t.Fatal(actionID, actualRun, operation, owner, before, seq, ops, dependencies, writes)
	}
	if err = r.command(t, doc, nil, "3", map[string]any{"op": "restore", "revision": "2"}); err != nil {
		t.Fatal(err)
	}
	var kind string
	var restored int64
	err = r.scope.QueryRow(ctx, "creative_image_actions", "kind,actor_kind,restored_from", "document_id=$2 AND revision=4", doc).Scan(&kind, &owner, &restored)
	if err != nil || kind != "restore" || owner != "photographer" || restored != 2 {
		t.Fatal(kind, owner, restored, err)
	}
	rollback := errors.New("outer transaction stopped")
	err = r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		payload, _ := json.Marshal(map[string]any{"document_id": doc, "expected": map[string]string{"meta": "4"}, "operations": []any{map[string]any{"op": "rename", "title": "不应保存"}}})
		if _, err := creativedocument.CommandInTx(ctx, tx, actor, payload); err != nil {
			return err
		}
		if ok, err := tx.Exists(ctx, "creative_image_collaboration_events", "document_id=$2 AND seq=5", doc); err != nil || !ok {
			t.Fatal(ok, err)
		}
		return rollback
	})
	if !errors.Is(err, rollback) {
		t.Fatal(err)
	}
	check := func(n int) {
		t.Helper()
		for _, table := range []string{"creative_image_collaboration_events", "creative_image_actions"} {
			var count int
			if err := r.db.QueryRow("SELECT count(*) FROM "+table+" WHERE account_id='tile-a' AND document_id=$1", doc).Scan(&count); err != nil || count != n {
				t.Fatal(table, count, err)
			}
			if found, err := r.other.Exists(ctx, table, "document_id=$2", doc); err != nil || found {
				t.Fatal("foreign action", err)
			}
		}
	}
	check(4)
	if err = r.command(t, doc, map[string]string{"meta": "4"}, "", map[string]any{"op": "rename", "title": "摄影师"}); err != nil {
		t.Fatal(err)
	}
	check(5)
	r.trashAndPurge(t, doc, 0)
	check(0)
}

func TestImageActionEventsFollowDocumentLock(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	const a = "lyr_0123456789ABCDEFGHIJK"
	const b = "lyr_0123456789ABCDEFGHIJL"
	layers := []Layer{{ID: a, Kind: "pixel", Name: "1", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}}
	layers = append(layers, layers[0])
	layers[1].ID = b
	layers[1].Order = 1
	r.add(t, doc, layers)
	ready := make(chan struct{})
	results := make(chan error, 2)
	for _, id := range []string{a, b} {
		cmd := makeCommand(t, map[string]any{"document_id": doc, "expected": map[string]string{"layer:" + id: "2"},
			"operations": []any{map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": id, "name": "new"}}}}})
		go func(c creativeops.Command) {
			<-ready
			_, err := creativedocument.Command(t.Context(), r.scope, c)
			results <- err
		}(cmd)
	}
	close(ready)
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	var count int
	if err := r.db.QueryRow(`SELECT count(*) FROM creative_image_collaboration_events WHERE account_id='tile-a' AND document_id=$1 AND seq=revision`, doc).Scan(&count); err != nil || count != 4 {
		t.Fatal(count, err)
	}
}
