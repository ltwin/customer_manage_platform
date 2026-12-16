package store

import "context"

// ImageAction describes one atomic group of commands. The revision row, not
// the caller, determines the actor, run, changed units and restore source.
type ImageAction struct {
	DocumentID   string
	Revision     int64
	ID           string
	OperationID  string
	Kind         string
	Operations   []string
	CheckedUnits []string
}

// AppendImageAction runs under the document head lock (or in the transaction
// creating that head). The event sequence belongs to the document, not to a
// run or revision. Read the last key using the primary index under this lock.
func (sc TxAccountScope) AppendImageAction(ctx context.Context, action ImageAction) error {
	if sc.AccountID() == "" {
		return ErrEmptyAccountScope
	}
	const appendSQL = `
 WITH recorded AS (
   INSERT INTO creative_image_actions
    (account_id,document_id,revision,ordinal,action_id,before_revision,operation_id,
     actor_kind,run_id,kind,operations,checked_units,changed_units,annotated_units,removed_units,restored_from)
   SELECT account_id,document_id,revision,0,$4,revision-1,NULLIF($5::text,''),
          actor_kind,run_id,$6,$7::text[],$8::text[],changed_units,annotated_units,removed_units,restored_from
   FROM creative_document_revisions
   WHERE account_id=$1 AND document_id=$2 AND revision=$3
   RETURNING account_id,document_id,revision,kind,action_id,operation_id
 )
 INSERT INTO creative_image_collaboration_events
  (account_id,document_id,seq,revision,kind,action_id,operation_id)
 SELECT account_id,document_id,COALESCE((
    SELECT seq FROM creative_image_collaboration_events
    WHERE account_id=$1 AND document_id=$2 ORDER BY seq DESC LIMIT 1
 ),0)+1,revision,kind,action_id,operation_id FROM recorded`
	result, err := sc.scope.execRunner().Exec(ctx, appendSQL, sc.AccountID(), action.DocumentID, action.Revision,
		action.ID, action.OperationID, action.Kind, action.Operations, action.CheckedUnits)
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return ErrNoRows
	}
	return nil
}
