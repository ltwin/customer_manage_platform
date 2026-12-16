package creativeimagedoc

import (
	"context"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Keep a compound gesture indivisible until independent inverses can be
// proven. Events without usable operation details form a conservative boundary.
func recordRevisionAction(ctx context.Context, tx store.TxAccountScope, id string, rev int64, cmd *creativedocument.AppliedCommand) error {
	a := store.ImageAction{DocumentID: id, Revision: rev, ID: "act_" + uuid.NewString(), Kind: "unknown",
		Operations: []string{}, CheckedUnits: []string{"*"}}
	switch {
	case rev == 1:
		a.Kind = "create"
	case cmd != nil && len(cmd.Kinds) > 0:
		a.Kind = "edit"
		a.OperationID = cmd.OperationID
		a.Operations = cmd.Kinds
		a.CheckedUnits = cmd.CheckedUnits
		if len(cmd.Kinds) == 1 {
			switch cmd.Kinds[0] {
			case "rename", "restore", "restore_units":
				a.Kind = cmd.Kinds[0]
			}
		}
	}
	return tx.AppendImageAction(ctx, a)
}
