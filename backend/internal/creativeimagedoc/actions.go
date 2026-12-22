package creativeimagedoc

import (
	"context"
	"slices"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Keep a compound gesture indivisible until independent inverses can be
// proven. Events without usable operation details form a conservative boundary.
func recordRevisionAction(ctx context.Context, tx store.TxAccountScope, id string, rev int64, cmd *creativedocument.AppliedCommand, after DocumentState) error {
	a := store.ImageAction{DocumentID: id, Revision: rev, ID: "act_" + uuid.NewString(), Kind: "unknown",
		Operations: []string{}, CheckedUnits: []string{"*"}}
	switch {
	case rev == 1:
		a.Kind = "create"
	case cmd != nil && len(cmd.Kinds) > 0:
		if err := populateEditAction(ctx, tx, &a, cmd, after); err != nil {
			return err
		}
	}
	if cmd != nil && cmd.RebaseEventSeq != "" {
		seq, err := tx.ImageEventHead(ctx, id)
		if err != nil {
			return err
		}
		if decimal(seq) != cmd.RebaseEventSeq {
			return ErrResolutionStale
		}
	}
	if err := tx.AppendImageAction(ctx, a); err != nil {
		return err
	}
	// Cover synchronous commands too. A late writer that bypasses the job
	// path still rolls back its entire transaction under the same head lock.
	if cmd == nil || !cmd.Photographer {
		sealed, err := tx.Exists(ctx, "creative_image_actions", `document_id=$2 AND revision=$3 AND actor_kind='agent' AND EXISTS (
    SELECT 1 FROM creative_image_collaboration_events e WHERE e.account_id=$1 AND e.document_id=$2
    AND e.decision_run_id=creative_image_actions.run_id AND e.decision_scope='run' AND e.kind IN ('revert','seal'))`, id, rev)
		if err != nil {
			return err
		}
		if sealed {
			return ErrResolutionStale
		}
		if !materialsOnly(cmd) {
			if err := tx.RequestImagePreview(ctx, id, rev, "cipreview_"+uuid.NewString()); err != nil {
				return err
			}
		}
	}
	if err := guardPersonalHistory(ctx, tx, id, rev, cmd, after); err != nil {
		return err
	}
	return attachWriteEvidence(ctx, tx, id, rev, cmd)
}

func populateEditAction(ctx context.Context, tx store.TxAccountScope, a *store.ImageAction, cmd *creativedocument.AppliedCommand, after DocumentState) error {
	a.Kind = "edit"
	a.OperationID = cmd.OperationID
	a.Operations = cmd.Kinds
	a.CheckedUnits = cmd.CheckedUnits
	before, err := decodeState(cmd.Before)
	if err != nil {
		return err
	}
	reads, _ := ctx.Value(pageReadsKey{}).([]string)
	a.FieldWrites, a.HardReads = actionDependencies(cmd, before, after, reads...)
	if slices.Contains(cmd.Changed, MaterialUnit) {
		if len(cmd.Kinds) != 1 && !slices.Contains(cmd.Kinds, "apply_run_decision") {
			return creativeops.ErrValidation
		}
		if cmd.HistorySourceRevision != 0 && !slices.Equal(cmd.Kinds, []string{"restore_units"}) {
			return ErrResolutionStale
		}

		if err = recordMaterialDelta(ctx, tx, a.DocumentID, a.Revision, before, after, a); err != nil {
			return err
		}
	}
	if len(cmd.Kinds) == 1 {
		switch cmd.Kinds[0] {
		case "rename", "restore", "restore_units":
			a.Kind = cmd.Kinds[0]
		}
	}
	return nil
}
