package store

import "context"

// ImageAction describes one atomic group of commands. The revision row, not
// the caller, determines the actor, run, changed units and restore source.
type ImageAction struct {
	FieldWrites  map[string][]string
	HardReads    []string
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
     actor_kind,run_id,kind,operations,checked_units,changed_units,annotated_units,removed_units,restored_from,field_writes,hard_reads)
   SELECT account_id,document_id,revision,0,$4,revision-1,NULLIF($5::text,''),
          actor_kind,run_id,$6,$7::text[],$8::text[],changed_units,annotated_units,removed_units,restored_from,$9::jsonb,$10::text[]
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
		action.ID, action.OperationID, action.Kind, action.Operations, action.CheckedUnits, action.FieldWrites, action.HardReads)
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return ErrNoRows
	}
	return nil
}

// NotifyImageChange invalidates pages when collaboration state changes
// without a document revision. PostgreSQL publishes only on commit, collapsing
// repeated notifications to the same canvas within this transaction.
func (sc TxAccountScope) NotifyImageChange(ctx context.Context, doc string) error {
	if sc.AccountID() == "" {
		return ErrEmptyAccountScope
	}
	_, err := sc.scope.execRunner().Exec(ctx, `
 SELECT pg_notify($3, json_build_object('Kind','canvas','Account',account_id,'ID',canvas_id)::text)
 FROM (SELECT DISTINCT account_id,canvas_id FROM creative_nodes
       WHERE account_id=$1 AND document_id=$2 AND type_key='core.layered_image') AS targets`,
		sc.AccountID(), doc, realtimeChannel)
	return err
}

// ImageEventHead requires the caller to hold the document head lock when
// using the sequence for admission. A migrated document can have no events.
func (sc TxAccountScope) ImageEventHead(ctx context.Context, doc string) (int64, error) {
	if sc.AccountID() == "" {
		return 0, ErrEmptyAccountScope
	}
	var seq int64
	err := sc.scope.execRunner().QueryRow(ctx, `SELECT COALESCE(MAX(seq),0)
 FROM creative_image_collaboration_events WHERE account_id=$1 AND document_id=$2`, sc.AccountID(), doc).Scan(&seq)
	return seq, err
}

// ImageEventRow joins the two types of evidence to the single document
// timeline. The reader never loads tile payloads or stroke coverage bytes.
type ImageEventRow struct {
	ResolutionID                                   string
	FieldWrites                                    map[string][]string
	HardReads                                      []string
	Seq, Revision                                  int64
	Kind, ID, Actor, Run, DecisionRun, Scope       string
	Checked, Changed, Removed, Targets, Operations []string
	Layer, Face                                    string
	Sampled                                        bool
}

func (sc TxAccountScope) ImageEvents(ctx context.Context, doc string, first int64, limit int) ([]ImageEventRow, error) {
	return sc.scope.imageEvents(ctx, doc, first, limit)
}
func (sc ReadTxAccountScope) ImageEvents(ctx context.Context, doc string, first int64, limit int) ([]ImageEventRow, error) {
	return sc.scope.imageEvents(ctx, doc, first, limit)
}

func (sc AccountScope) imageEvents(ctx context.Context, doc string, first int64, limit int) ([]ImageEventRow, error) {
	return sc.eventRows(ctx, doc, first, limit, "e.revision >= $3 ORDER BY e.seq DESC")
}

// ImageEventsAfter uses the document sequence index, including decisions
// and protection events that did not advance the revision.
func (sc TxAccountScope) ImageEventsAfter(ctx context.Context, doc string, seq int64, limit int) ([]ImageEventRow, error) {
	return sc.scope.eventRows(ctx, doc, seq, limit, "e.seq > $3 ORDER BY e.seq")
}

func (sc TxAccountScope) ImageDecisionsThrough(ctx context.Context, doc string, seq int64, limit int) ([]ImageEventRow, error) {
	return sc.scope.eventRows(ctx, doc, seq, limit, "e.seq <= $3 AND (e.decision_run_id IS NOT NULL OR e.resolution_id IS NOT NULL) ORDER BY e.seq DESC")
}

func (sc AccountScope) eventRows(ctx context.Context, doc string, first int64, limit int, clause string) ([]ImageEventRow, error) {
	if sc.accountID == "" {
		return nil, ErrEmptyAccountScope
	}
	rows, err := sc.execRunner().Query(ctx, `
 SELECT e.seq,e.revision,e.kind,COALESCE(e.action_id,''),COALESCE(a.actor_kind,CASE WHEN e.decision_actor_run_id IS NULL THEN 'photographer' ELSE 'agent' END),
        COALESCE(a.run_id,e.decision_actor_run_id,''),COALESCE(e.decision_run_id,''),COALESCE(e.decision_scope,''),
        a.checked_units,a.changed_units,a.removed_units,e.target_action_ids,a.operations,
        COALESCE(p.layer_id,''),COALESCE(p.face,''),p.sample_revision IS NOT NULL,a.field_writes,a.hard_reads,COALESCE(e.resolution_id,'')
 FROM creative_image_collaboration_events e
 LEFT JOIN creative_image_actions a USING(account_id,document_id,action_id)
 LEFT JOIN creative_image_evidence p ON (e.account_id,e.document_id,e.seq)=(p.account_id,p.document_id,p.event_seq)
 WHERE e.account_id=$1 AND e.document_id=$2 AND `+clause+` LIMIT $4`, sc.accountID, doc, first, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ImageEventRow
	for rows.Next() {
		var r ImageEventRow
		if err := rows.Scan(&r.Seq, &r.Revision, &r.Kind, &r.ID, &r.Actor, &r.Run, &r.DecisionRun, &r.Scope, &r.Checked, &r.Changed, &r.Removed, &r.Targets, &r.Operations, &r.Layer, &r.Face, &r.Sampled, &r.FieldWrites, &r.HardReads, &r.ResolutionID); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
