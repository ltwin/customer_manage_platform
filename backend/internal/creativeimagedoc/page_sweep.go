package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Called by the shared finisher or a cancellation after taking the run lock.
// Lease renewal never touches the task. A stale wake simply re-arms it.
func SweepPageInTx(ctx context.Context, tx store.TxAccountScope, id string, stop bool) (PageReceipt, time.Time, error) {
	var j pageJob
	err := j.read(tx.QueryRowForUpdate(ctx, imageJobs, pageColumns, "id=$2", id))
	if errors.Is(err, creativedocument.ErrNotFound) {
		return PageReceipt{ID: id, State: "cancelled", Result: json.RawMessage(`{"state":"cancelled","message":"图像任务已移除"}`)}, time.Time{}, nil
	}
	if err != nil || j.State != "running" && j.State != "queued" {
		return j.PageReceipt, time.Time{}, err
	}
	var deadline time.Time
	var lease *time.Time
	if err = tx.QueryRow(ctx, imageJobs, "deadline_at,lease_until", "id=$2", id).Scan(&deadline, &lease); err != nil {
		return PageReceipt{}, time.Time{}, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return PageReceipt{}, time.Time{}, err
	}
	active, err := j.active(ctx, tx)
	if err != nil {
		return PageReceipt{}, time.Time{}, err
	}
	if stop || !active || !now.Before(deadline) {
		state := "cancelled"
		msg := "图像操作已取消或授权已失效"
		if !now.Before(deadline) {
			state = "expired"
			msg = "图像处理未能及时完成，请在电脑端打开创意空间后重试"
			if j.Decision != "" {
				msg = "未能确认原页面的手修已同步，试画未采用。请重开当前文档，核对本机草稿后再选择。"
			}
			if j.Kind == selectionTool {
				msg = "原页面未响应，请在框选后重新发送。不能用外接矩形代替精确选区"
			}
		}
		data, err := json.Marshal(map[string]string{"state": state, "message": msg})
		if err != nil {
			return PageReceipt{}, time.Time{}, err
		}
		r, err := j.finish(ctx, tx, state, data, nil, PageLease{})
		return r, time.Time{}, err
	}
	if lease == nil {
		return PageReceipt{}, deadline, nil
	}
	if now.Before(*lease) {
		return PageReceipt{}, *lease, nil
	}
	_, err = tx.Update(ctx, imageJobs, "state='queued',session_id=NULL,lease_hash=NULL,lease_until=NULL,updated_at=clock_timestamp()", "id=$2", id)
	if err != nil {
		return PageReceipt{}, time.Time{}, err
	}
	return PageReceipt{}, deadline, tx.NotifyImageWork(ctx)
}

func (j *pageJob) active(ctx context.Context, tx store.TxAccountScope) (bool, error) {
	return tx.Exists(ctx, "creative_documents", `id=$2 AND trashed_at IS NULL
 AND EXISTS(SELECT 1 FROM creative_nodes n WHERE n.account_id=$1 AND n.canvas_id=$3 AND n.id=$4 AND n.document_id=$2)
 AND ($5 IN ('inspect_image','get_image_selection') OR EXISTS(SELECT 1 FROM creative_image_run_steps s
 WHERE s.account_id=$1 AND s.document_id=$2 AND s.run_id=$6 AND s.step_id=$7 AND s.state='pending'))
 AND ($8='' OR EXISTS(SELECT 1 FROM creative_image_edit_plans a WHERE a.account_id=$1 AND a.id=$8
 AND a.revision=creative_documents.revision AND a.state IN ('open','delegated') AND a.expires_at>clock_timestamp()
 AND NOT EXISTS(SELECT 1 FROM creative_image_collaboration_events e WHERE e.account_id=$1 AND e.document_id=$2 AND e.seq>a.event_seq)))`,
		j.DocumentID, j.CanvasID, j.NodeID, j.Kind, j.RunID, j.StepID, j.ApprovalID)
}

func CancelPagesInTx(ctx context.Context, tx store.TxAccountScope, run string) error {
	if _, err := tx.Delete(ctx, trialTable, trialRun, run); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, imageJobs, "id", `run_id=$2 AND state IN ('queued','running') AND EXISTS(
 SELECT 1 FROM creative_agent_tool_tasks t WHERE t.account_id=$1 AND t.source_run_id=$2 AND t.source_id=creative_image_jobs.id AND t.mode='foreground')`, run)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if _, _, err := SweepPageInTx(ctx, tx, id, true); err != nil {
			return err
		}
	}
	return nil
}
