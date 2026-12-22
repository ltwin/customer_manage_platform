package store

import "context"

// The action and its run, never the caller's input, identify the canvas.
// An in-flight page keeps its original revision, token and deadline.
func (sc TxAccountScope) RequestImagePreview(ctx context.Context, doc string, rev int64, id string) error {
	if sc.AccountID() == "" {
		return ErrEmptyAccountScope
	}
	tag, err := sc.scope.execRunner().Exec(ctx, `
 INSERT INTO creative_image_preview_requests AS q(account_id,document_id,canvas_id,id,target_revision)
 SELECT a.account_id,a.document_id,r.canvas_id,$4,a.revision FROM creative_image_actions a
 JOIN creative_agent_runs r ON (r.account_id,r.id)=(a.account_id,a.run_id)
 WHERE a.account_id=$1 AND a.document_id=$2 AND a.revision=$3 AND a.actor_kind='agent'
 ON CONFLICT(account_id,document_id) DO UPDATE SET target_revision=excluded.target_revision,
 canvas_id=excluded.canvas_id,failures=0,wake_pending=false,retry_at=clock_timestamp()
 WHERE q.target_revision<excluded.target_revision`, sc.AccountID(), doc, rev, id)
	if err == nil && tag.RowsAffected() != 0 {
		return sc.NotifyImageWork(ctx)
	}
	return err
}

func (sc TxAccountScope) ClaimImagePreview(ctx context.Context, canvas, doc, session string, hash []byte, retryRevision int64, composite bool) Row {
	if sc.AccountID() == "" {
		return errRow{err: ErrEmptyAccountScope}
	}
	return sc.scope.execRunner().QueryRow(ctx, `
 WITH candidate AS (
 SELECT q.id FROM creative_image_preview_requests q
 JOIN creative_document_revisions src ON (src.account_id,src.document_id,src.revision)=(q.account_id,q.document_id,q.target_revision)
 JOIN creative_canvases c ON (c.account_id,c.id)=(q.account_id,q.canvas_id)
 JOIN creative_projects p ON (p.account_id,p.id)=(c.account_id,c.project_id)
 WHERE q.account_id=$1 AND ($2::text='' OR q.canvas_id=$2) AND p.archived_at IS NULL
 AND ($7::boolean OR NOT (src.unit_revs ? 'cg:materials'))
 AND (($6::bigint=0 AND q.failures<3 AND q.retry_at<=clock_timestamp())
      OR ($6>0 AND q.failures>=3 AND q.document_id=$3 AND q.target_revision=$6))
 AND (q.lease_until IS NULL OR q.lease_until<=clock_timestamp())
 AND EXISTS (SELECT FROM creative_nodes n WHERE (n.account_id,n.canvas_id,n.document_id)=(q.account_id,q.canvas_id,q.document_id))
 ORDER BY (q.document_id=$3) DESC,q.retry_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED)
 UPDATE creative_image_preview_requests q SET claimed_revision=target_revision,session_id=$4,lease_hash=$5,
 lease_generation=lease_generation+1,lease_until=clock_timestamp()+interval '30 seconds',
 deadline_at=clock_timestamp()+interval '10 minutes',wake_pending=false FROM candidate
 WHERE q.account_id=$1 AND q.id=candidate.id RETURNING q.id,q.canvas_id,q.document_id,q.claimed_revision,q.lease_generation,q.lease_until,q.deadline_at`,
		sc.AccountID(), canvas, doc, session, hash, retryRevision, composite)
}

// One notification per due retry or expired lease. An idle page never polls.
// A capped revision requires a separate targeted claim, even after reconnect.
func (sc TxAccountScope) SweepImagePreviews(ctx context.Context) error {
	if sc.AccountID() == "" {
		return ErrEmptyAccountScope
	}
	if _, err := sc.scope.execRunner().Exec(ctx, `
 DELETE FROM creative_image_preview_receipts WHERE account_id=$1 AND (id,generation) IN (
 SELECT id,generation FROM creative_image_preview_receipts WHERE account_id=$1 AND expires_at<=statement_timestamp()
 ORDER BY expires_at LIMIT 128 FOR UPDATE SKIP LOCKED)`, sc.AccountID()); err != nil {
		return err
	}
	_, err := sc.scope.execRunner().Exec(ctx, `
 WITH due AS (
 SELECT id FROM creative_image_preview_requests WHERE account_id=$1
 AND (lease_until<=statement_timestamp() OR (wake_pending AND retry_at<=statement_timestamp()))
 ORDER BY COALESCE(lease_until,retry_at),id LIMIT 64 FOR UPDATE SKIP LOCKED
 ), released AS (
 UPDATE creative_image_preview_requests q SET wake_pending=false,session_id=NULL,lease_hash=NULL,claimed_revision=NULL,
 lease_until=NULL,deadline_at=NULL FROM due WHERE q.account_id=$1 AND q.id=due.id RETURNING q.canvas_id)
 SELECT pg_notify($2,json_build_object('Kind','canvas','Account',$1::text,'ID','')::text)
 WHERE EXISTS(SELECT FROM released)`, sc.AccountID(), realtimeChannel)
	return err
}
