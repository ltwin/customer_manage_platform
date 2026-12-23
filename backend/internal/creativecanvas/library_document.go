package creativecanvas

import (
	"context"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type libraryDocument interface {
	RetainAsset(context.Context, store.TxAccountScope, creativedocument.Current, string) error
	FromLibrary(context.Context, store.TxAccountScope, creativelibrary.AssetReference, creativedocument.Actor) (creativedocument.Document, error)
}

func saveLibraryDocument(ctx context.Context, tx store.TxAccountScope, n Node, v SaveNodeInput) (creativeops.Outcome, error) {
	t, _ := documentType(n.TypeKey)
	copier, ok := t.(libraryDocument)
	if !ok || v.ExpectedDocumentRevision < 1 {
		return creativeops.Outcome{}, creativeops.ErrValidation
	}
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, *n.DocumentID, t.Key())
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if cur.Document.TrashedAt != nil || int64(v.ExpectedDocumentRevision) != cur.Revision {
		return creativeops.Outcome{}, ErrVersionConflict
	}
	result, err := creativelibrary.SaveRevisionInTx(ctx, tx, cur.Content, v.Target)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	status := 200
	if !result.Reused {
		status = 201
		if err = copier.RetainAsset(ctx, tx, cur, result.ID); err != nil {
			return creativeops.Outcome{}, err
		}
	}
	return outcome(status, "asset", result.ID, result.Revision, result)
}
