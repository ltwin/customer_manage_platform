package store

import "context"

// Lock only one job, never its joined run or permission rows. Final adoption
// takes the project and run locks before returning to this row.
func (sc TxAccountScope) ClaimImageJob(ctx context.Context, canvas, doc string, kinds []string, session, editor string, hash []byte, positioning, composite bool, brushFeatures []string) Row {
	if sc.AccountID() == "" {
		return errRow{err: ErrEmptyAccountScope}
	}
	return sc.scope.execRunner().QueryRow(ctx, `
 WITH candidate AS (
 SELECT j.id FROM creative_image_jobs j
 JOIN creative_document_revisions src ON (src.account_id,src.document_id,src.revision)=(j.account_id,j.document_id,j.revision)
 JOIN creative_agent_steps step ON (step.account_id,step.run_id,step.id)=(j.account_id,j.run_id,j.tool_step_id)
 JOIN creative_agent_runs r ON (r.account_id,r.id,r.canvas_id)=(j.account_id,j.run_id,j.canvas_id)
 JOIN creative_projects p ON (p.account_id,p.id)=(j.account_id,j.project_id)
 JOIN creative_documents d ON (d.account_id,d.id)=(j.account_id,j.document_id)
 JOIN creative_nodes n ON (n.account_id,n.canvas_id,n.id,n.document_id)=(j.account_id,j.canvas_id,j.node_id,j.document_id)
 JOIN creative_agent_tool_tasks t ON (t.account_id,t.tool_step_id,t.source_id)=(j.account_id,j.tool_step_id,j.id)
 LEFT JOIN creative_image_edit_plans a ON (a.account_id,a.step_id)=(j.account_id,j.tool_step_id)
 WHERE j.account_id=$1 AND ($2::text='' OR j.canvas_id=$2) AND j.kind=ANY($4::text[])
 -- The editor's draft identity survives reload. Page leases and local
 -- selection snapshots remain scoped to the ephemeral page. A ready
 -- probe already taken by a tab may be waiting on a real unsaved pen.
 AND (NOT (j.expected ? 'trial_gate') OR (NOT (j.input ? 'trial_editor') AND j.expected->>'trial_gate'=$5)
   OR ($10::text<>'' AND j.document_id=$3 AND (
      j.expected->>'trial_gate'='tab:'||$10 OR
      (j.input ? 'trial_editor' AND j.lease_generation=0 AND j.created_at<=clock_timestamp()-interval '3 seconds'))))
 AND (j.kind<>'get_image_selection'  OR split_part(j.input->>'selection_snapshot',':',1)=$5)
 AND (j.kind<>'inspect_image' OR j.input->>'view' IS DISTINCT FROM 'selection' OR 'get_image_selection'=ANY($4::text[]))
 AND ($8::boolean OR (NOT (j.input ? 'reference_selection') AND NOT (src.unit_revs ? 'cg:materials') AND (j.kind IN ('inspect_image','get_image_selection','export_image') OR NOT (d.unit_revs ? 'cg:materials'))))
 AND ($7::boolean OR NOT (j.expected @> '{"RequiresPositioning":true}'::jsonb))
 -- Filter only claim candidates. The ordering barrier below must still see
 -- predecessors the requesting page cannot execute.
 AND COALESCE(j.expected->'brush_features','[]'::jsonb) <@ to_jsonb(COALESCE($9::text[],ARRAY[]::text[]))
 AND (j.expected->'brush_features') IS NOT DISTINCT FROM (j.input->'brush_features')
 AND (j.state='queued' OR (j.state='running' AND j.lease_until<=clock_timestamp()))
 AND j.deadline_at>clock_timestamp() AND p.archived_at IS NULL AND d.trashed_at IS NULL
 AND t.state='running' AND t.source_run_id=j.run_id AND t.tool_key=j.kind AND t.canvas_id=j.canvas_id
 AND ((t.mode='foreground' AND r.cancel_requested_at IS NULL
       AND r.state IN ('running','waiting_client','queued') AND r.deadline_at>clock_timestamp())
   OR (t.mode='background' AND j.kind IN ('paint_image','transform_image_layer','export_image')))
 AND (COALESCE(j.expected->>'ApprovalID','')='' OR
  (a.id=j.expected->>'ApprovalID' AND a.state='delegated' AND a.expires_at>clock_timestamp() AND a.revision=d.revision))
 AND (j.kind IN ('inspect_image','get_image_selection')
  OR (j.kind='edit_image_doc' AND j.expected @> '{"samples_only":true}'::jsonb)
  OR (EXISTS(SELECT 1 FROM creative_image_run_steps s
  WHERE (s.account_id,s.document_id,s.run_id,s.step_id)=(j.account_id,j.document_id,j.run_id,j.tool_step_id) AND s.state='pending')
 -- SKIP LOCKED alone lets a second tab skip a claimed predecessor.
 -- Check the whole document queue, regardless of the requested kinds.
 AND NOT EXISTS (
   SELECT 1 FROM creative_image_jobs older
   JOIN creative_agent_steps prior ON (prior.account_id,prior.run_id,prior.id)=(older.account_id,older.run_id,older.tool_step_id)
   JOIN creative_image_run_steps rights ON (rights.account_id,rights.document_id,rights.run_id,rights.step_id)=
     (older.account_id,older.document_id,older.run_id,older.tool_step_id)
   WHERE older.account_id=$1 AND older.document_id=j.document_id AND rights.state='pending'
   AND older.state IN ('queued','running') AND older.deadline_at>clock_timestamp()
   AND (older.created_at,older.run_id,prior.ordinal,older.id)<(j.created_at,j.run_id,step.ordinal,j.id))))
 ORDER BY (j.document_id=$3) DESC,j.created_at,j.run_id,step.ordinal,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED)
 UPDATE creative_image_jobs j SET
 expected=CASE WHEN j.expected @> '{"trial":true}' AND j.document_id=$3 AND $2='' THEN
   jsonb_set(j.expected,'{trial_editor}',to_jsonb(CASE WHEN $10::text='' THEN $5::text ELSE 'tab:'||$10 END))
   ELSE j.expected - 'trial_editor' END,
 state='running',session_id=$5,lease_hash=$6,lease_generation=lease_generation+1,
 lease_until=LEAST(deadline_at,clock_timestamp()+interval '30 seconds'),updated_at=clock_timestamp()
 FROM candidate c WHERE j.account_id=$1 AND j.id=c.id
 RETURNING j.id,j.canvas_id,j.document_id,j.kind,j.revision,j.input,j.lease_generation,j.lease_until,j.deadline_at,
   CASE WHEN j.kind='paint_image' OR (j.kind='edit_image_doc' AND j.input ? 'repaint') THEN j.tool_step_id ELSE '' END`, sc.AccountID(), canvas, doc, kinds, session, hash, positioning, composite, brushFeatures, editor)
}

// Like a queued scene job, wake every canvas host for this account. No
// document identity, job inputs or credentials are put in the notification.
func (sc TxAccountScope) NotifyImageWork(ctx context.Context) error {
	if sc.AccountID() == "" {
		return ErrEmptyAccountScope
	}
	_, err := sc.scope.execRunner().Exec(ctx, `SELECT pg_notify($2,json_build_object('Kind','canvas','Account',$1::text,'ID','')::text)`, sc.AccountID(), realtimeChannel)
	return err
}
