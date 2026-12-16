package store_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func rollbackSceneToolTaskTrigger(t *testing.T, url string) {
	t.Helper()
	rollbackImageCollaboration(t, url)
	rollbackCreativeHDRI(t, url)
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-image-document", err)
	}
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-scene-jobs-tool-task-terminal-trigger", err)
	}
}

func (l toolTaskListener) expectNone(t *testing.T, wait time.Duration) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), wait)
	defer cancel()
	note, err := l.conn.WaitForNotification(ctx)
	if err == nil {
		t.Fatalf("unexpected notification on %s: %q", note.Channel, note.Payload)
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("unexpected listener error while expecting silence: %v", err)
	}
}

func listenChannel(t *testing.T, url, channel string) *pgx.Conn {
	t.Helper()
	conn, err := pgx.Connect(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	if _, err := conn.Exec(t.Context(), "LISTEN "+channel); err != nil {
		t.Fatal(err)
	}
	return conn
}

// F-06: 0089 narrows creative_scene_jobs_tool_task to terminal job states only
// (succeeded, failed, cancelled, expired) while preserving 0088's pose_character
// coverage, background non-NULL due timestamps, and clean down rollback.
func TestCreativeSceneToolTaskTerminalTriggerMigration(t *testing.T) {
	url, db := openMaterialTextures(t)
	listener := listenToolTasks(t, url)

	// 1) Foreground task (next_check_at IS NULL): queued -> claimed must NOT mark due or NOTIFY.
	if err := insertSolvePoseJob(db, "41", "render_view"); err != nil {
		t.Fatal(err)
	}
	if err := insertSolvePoseToolTask(db, "41", "render_view", solvePoseJobID("41"), "foreground"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='claimed',claim_token='t1',editor_session_id='tab',lease_until=now()+interval '1 minute' WHERE id=$1`, solvePoseJobID("41")); err != nil {
		t.Fatal(err)
	}
	if solvePoseDueAt(t, db, "41").Valid {
		t.Fatal("queued -> claimed marked foreground task due")
	}
	listener.expectNone(t, 120*time.Millisecond)

	// 2) Background task with existing non-NULL next_check_at: queued -> claimed must preserve it.
	// Also verify claimed -> queued notifies the 0075 editor channel (creative_realtime)
	// while keeping creative_agent_tool_tasks silent and preserving next_check_at.
	editorConn := listenChannel(t, url, "creative_realtime")
	if err := insertSolvePoseJob(db, "42", "bake_model"); err != nil {
		t.Fatal(err)
	}
	if err := insertSolvePoseToolTask(db, "42", "write_model", solvePoseJobID("42"), "background"); err != nil {
		t.Fatal(err)
	}
	// Drain insert notifications on creative_realtime before testing claimed -> queued.
	for {
		drainCtx, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
		_, err := editorConn.WaitForNotification(drainCtx)
		cancel()
		if err != nil {
			break
		}
	}
	existingDue := time.Now().UTC().Add(5 * time.Minute).Truncate(time.Microsecond)
	if _, err := db.Exec(`UPDATE creative_agent_tool_tasks SET next_check_at=$1 WHERE id=$2`, existingDue, solvePoseTaskID("42")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='claimed',claim_token='t2',editor_session_id='tab',lease_until=now()+interval '1 minute' WHERE id=$1`, solvePoseJobID("42")); err != nil {
		t.Fatal(err)
	}
	if got := solvePoseDueAt(t, db, "42"); !got.Valid || !got.Time.UTC().Equal(existingDue) {
		t.Fatalf("background next_check_at changed on claimed: got=%v want=%v", got, existingDue)
	}
	listener.expectNone(t, 120*time.Millisecond)
	if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='queued',claim_token=NULL,editor_session_id=NULL,lease_until=NULL WHERE id=$1`, solvePoseJobID("42")); err != nil {
		t.Fatal(err)
	}
	editorCtx, editorCancel := context.WithTimeout(t.Context(), time.Second)
	note, err := editorConn.WaitForNotification(editorCtx)
	editorCancel()
	if err != nil || note.Channel != "creative_realtime" {
		t.Fatalf("claimed -> queued must still notify creative_realtime (0075): note=%+v err=%v", note, err)
	}
	if got := solvePoseDueAt(t, db, "42"); !got.Valid || !got.Time.UTC().Equal(existingDue) {
		t.Fatalf("background next_check_at changed on requeue: got=%v want=%v", got, existingDue)
	}
	listener.expectNone(t, 120*time.Millisecond)

	// 2b) Detached task (mode='background', next_check_at IS NULL): job reaching terminal
	// state marks it due and notifies creative_agent_tool_tasks.
	if err := insertSolvePoseJob(db, "49", "bake_model"); err != nil {
		t.Fatal(err)
	}
	if err := insertSolvePoseToolTask(db, "49", "write_model", solvePoseJobID("49"), "background"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='succeeded',result='{}' WHERE id=$1`, solvePoseJobID("49")); err != nil {
		t.Fatal(err)
	}
	if !solvePoseDueAt(t, db, "49").Valid {
		t.Fatal("detached background task was not marked due on terminal job")
	}
	listener.expect(t)

	// 3) All four terminal states mark running tasks due and NOTIFY (including pose_character).
	terminals := []struct {
		suffix string
		kind   string
		tool   string
		state  string
	}{
		{"43", "render_view", "render_view", "succeeded"},
		{"44", "bake_model", "write_model", "failed"},
		{"45", "export_shots", "export_shots", "cancelled"},
		{"46", "solve_pose", "pose_character", "expired"},
	}
	for _, tc := range terminals {
		if err := insertSolvePoseJob(db, tc.suffix, tc.kind); err != nil {
			t.Fatal(err)
		}
		if err := insertSolvePoseToolTask(db, tc.suffix, tc.tool, solvePoseJobID(tc.suffix), "foreground"); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`UPDATE creative_scene_jobs SET state=$1,claim_token=NULL,editor_session_id=NULL,lease_until=NULL,result='{}' WHERE id=$2`, tc.state, solvePoseJobID(tc.suffix)); err != nil {
			t.Fatal(err)
		}
		if !solvePoseDueAt(t, db, tc.suffix).Valid {
			t.Fatalf("terminal state %s did not mark %s task due", tc.state, tc.tool)
		}
		listener.expect(t)
	}

	// 4) Already-terminal task: job entering terminal state leaves next_check_at NULL and does not NOTIFY.
	if err := insertSolvePoseJob(db, "47", "render_view"); err != nil {
		t.Fatal(err)
	}
	if err := insertSolvePoseToolTask(db, "47", "render_view", solvePoseJobID("47"), "foreground"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE creative_agent_tool_tasks SET state='succeeded',result='{}',finished_at=now(),next_check_at=NULL WHERE id=$1`, solvePoseTaskID("47")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='succeeded',result='{}' WHERE id=$1`, solvePoseJobID("47")); err != nil {
		t.Fatal(err)
	}
	if solvePoseDueAt(t, db, "47").Valid {
		t.Fatal("already-terminal task was marked due")
	}
	listener.expectNone(t, 120*time.Millisecond)

	// 5) Rolled-back terminal update must NOT emit NOTIFY.
	if err := insertSolvePoseJob(db, "48", "render_view"); err != nil {
		t.Fatal(err)
	}
	if err := insertSolvePoseToolTask(db, "48", "render_view", solvePoseJobID("48"), "foreground"); err != nil {
		t.Fatal(err)
	}
	tx, err := db.BeginTx(t.Context(), &sql.TxOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`UPDATE creative_scene_jobs SET state='succeeded',result='{}' WHERE id=$1`, solvePoseJobID("48")); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if solvePoseDueAt(t, db, "48").Valid {
		t.Fatal("rolled-back transition left task due")
	}
	listener.expectNone(t, 120*time.Millisecond)

	// 6) Clean down rollback restores 0088 behavior, and re-up restores 0089.
	rollbackSceneToolTaskTrigger(t, url)
	if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='claimed',claim_token='t3',editor_session_id='tab',lease_until=now()+interval '1 minute' WHERE id=$1`, solvePoseJobID("48")); err != nil {
		t.Fatal(err)
	}
	if !solvePoseDueAt(t, db, "48").Valid {
		t.Fatal("0089 down migration did not restore 0088 trigger behavior")
	}
	listener.expect(t)
	if err := store.MigrateUp(url); err != nil {
		t.Fatal(err)
	}
}
