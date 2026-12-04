package store_test

import (
	"database/sql"
	"fmt"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func rollbackSceneSolvePose(t *testing.T, url string) {
	t.Helper()
	rollbackSceneToolTaskTrigger(t, url)
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-scene-solve-pose-job", err)
	}
}

func TestCreativeSceneSolvePoseMigration(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackSceneSolvePose(t, url)

	if err := insertSolvePoseJob(db, "01", "solve_pose"); err == nil || !strings.Contains(err.Error(), "creative_scene_jobs_kind_check") {
		t.Fatalf("creative_scene_jobs accepted solve_pose before 0088: %v", err)
	}
	if err := insertSolvePoseToolTask(db, "01", "pose_character", "csjob_00000000-0000-4000-8000-000000000001", "foreground"); err == nil || !strings.Contains(err.Error(), "creative_agent_tool_tasks_tool_key_check") {
		t.Fatalf("creative_agent_tool_tasks accepted pose_character before 0088: %v", err)
	}

	if err := store.MigrateUp(url); err != nil {
		t.Fatal(err)
	}

	// 0088 allows solve_pose jobs, foreground & background pose_character tasks,
	// and wires creative_scene_jobs_tool_task to mark pose_character tasks due.
	if err := insertSolvePoseJob(db, "11", "solve_pose"); err != nil {
		t.Fatal("0088 rejected solve_pose job", err)
	}
	if err := insertSolvePoseToolTask(db, "11", "pose_character", solvePoseJobID("11"), "background"); err != nil {
		t.Fatal("0088 rejected background pose_character task", err)
	}
	if err := insertSolvePoseToolTask(db, "12", "pose_character", solvePoseJobID("12"), "foreground"); err != nil {
		t.Fatal("0088 rejected foreground pose_character task", err)
	}
	if solvePoseDueAt(t, db, "11").Valid {
		t.Fatal("pose_character task due before scene job state change")
	}
	listener := listenToolTasks(t, url)
	if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='succeeded',claim_token=NULL,editor_session_id=NULL,lease_until=NULL,result='{}' WHERE id=$1`, solvePoseJobID("11")); err != nil {
		t.Fatal(err)
	}
	if !solvePoseDueAt(t, db, "11").Valid {
		t.Fatal("pose_character task not marked due by creative_scene_jobs_tool_task trigger")
	}
	listener.expect(t)

	for _, heldTable := range []string{"creative_scene_jobs", "creative_agent_tool_tasks"} {
		t.Run(heldTable, func(t *testing.T) {
			url, db := openMaterialTextures(t)

			// Seed pre-0088 rows in both tables to verify they survive rollback.
			if err := insertSolvePoseJob(db, "21", "bake_model"); err != nil {
				t.Fatal(err)
			}
			if err := insertSolvePoseToolTask(db, "21", "write_model", solvePoseJobID("21"), "foreground"); err != nil {
				t.Fatal(err)
			}

			// Insert only the new row in heldTable so each table independently blocks down.
			if heldTable == "creative_scene_jobs" {
				if err := insertSolvePoseJob(db, "22", "solve_pose"); err != nil {
					t.Fatal("0088 rejected solve_pose", err)
				}
			} else {
				if err := insertSolvePoseToolTask(db, "22", "pose_character", solvePoseJobID("22"), "background"); err != nil {
					t.Fatal("0088 rejected pose_character", err)
				}
			}

			// Roll back 0089 first so MigrateDownOneForTest exercises 0088's lossy-rollback guard.
			rollbackSceneToolTaskTrigger(t, url)
			if err := store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "solve_pose jobs or pose_character tool tasks exist") {
				t.Fatalf("lossy rollback accepted: %v", err)
			}

			var count int
			if heldTable == "creative_scene_jobs" {
				if err := db.QueryRow("SELECT count(*) FROM creative_scene_jobs WHERE kind='solve_pose'").Scan(&count); err != nil || count != 1 {
					t.Fatalf("failed rollback changed solve_pose job data: %d, %v", count, err)
				}
			} else {
				if err := db.QueryRow("SELECT count(*) FROM creative_agent_tool_tasks WHERE tool_key='pose_character'").Scan(&count); err != nil || count != 1 {
					t.Fatalf("failed rollback changed pose_character task data: %d, %v", count, err)
				}
			}

			// Reset dirty version after atomic rollback failure, clear new row, and retry clean down.
			if _, err := db.Exec("UPDATE schema_migrations SET version=88,dirty=false"); err != nil {
				t.Fatal(err)
			}
			if heldTable == "creative_scene_jobs" {
				if _, err := db.Exec("DELETE FROM creative_scene_jobs WHERE kind='solve_pose'"); err != nil {
					t.Fatal(err)
				}
			} else {
				if _, err := db.Exec("DELETE FROM creative_agent_tool_tasks WHERE tool_key='pose_character'"); err != nil {
					t.Fatal(err)
				}
			}

			if err := store.MigrateDownOneForTest(url); err != nil {
				t.Fatal("rollback creative-scene-solve-pose-job", err)
			}

			if err := db.QueryRow("SELECT count(*) FROM creative_scene_jobs WHERE kind='bake_model'").Scan(&count); err != nil || count != 1 {
				t.Fatalf("creative_scene_jobs lost existing rows after rollback: %d, %v", count, err)
			}
			if err := db.QueryRow("SELECT count(*) FROM creative_agent_tool_tasks WHERE tool_key='write_model'").Scan(&count); err != nil || count != 1 {
				t.Fatalf("creative_agent_tool_tasks lost existing rows after rollback: %d, %v", count, err)
			}

			for i, kind := range []string{"bake_model", "render_view", "export_shots"} {
				if err := insertSolvePoseJob(db, fmt.Sprintf("3%d", i), kind); err != nil {
					t.Fatalf("creative_scene_jobs rejected %s after rollback: %v", kind, err)
				}
			}
			for i, toolKey := range []string{"generate_node", "compress_image", "write_model", "render_view", "export_shots"} {
				if err := insertSolvePoseToolTask(db, fmt.Sprintf("4%d", i), toolKey, solvePoseJobID(fmt.Sprintf("4%d", i)), "foreground"); err != nil {
					t.Fatalf("creative_agent_tool_tasks rejected %s after rollback: %v", toolKey, err)
				}
			}

			if err := insertSolvePoseJob(db, "51", "solve_pose"); err == nil || !strings.Contains(err.Error(), "creative_scene_jobs_kind_check") {
				t.Fatalf("creative_scene_jobs still allows solve_pose after rollback: %v", err)
			}
			if err := insertSolvePoseToolTask(db, "51", "pose_character", solvePoseJobID("51"), "foreground"); err == nil || !strings.Contains(err.Error(), "creative_agent_tool_tasks_tool_key_check") {
				t.Fatalf("creative_agent_tool_tasks still allows pose_character after rollback: %v", err)
			}

			var trigDef string
			if err := db.QueryRow(`SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname='creative_scene_jobs_tool_task' AND NOT tgisinternal`).Scan(&trigDef); err != nil {
				t.Fatal(err)
			}
			if strings.Contains(trigDef, "pose_character") {
				t.Fatalf("trigger still includes pose_character after rollback: %s", trigDef)
			}
			if _, err := db.Exec(`UPDATE creative_scene_jobs SET state='claimed',claim_token='tok',editor_session_id='tab',lease_until=now()+interval '1 minute' WHERE id=$1`, solvePoseJobID("21")); err != nil {
				t.Fatal(err)
			}
			if !solvePoseDueAt(t, db, "21").Valid {
				t.Fatal("restored trigger did not mark write_model task due after rollback")
			}
		})
	}
}

func solvePoseJobID(suffix string) string {
	return "csjob_00000000-0000-4000-8000-0000000000" + suffix
}

func solvePoseTaskID(suffix string) string {
	return "cctask_00000000-0000-4000-8000-0000000000" + suffix
}

func insertSolvePoseJob(db *sql.DB, suffix, kind string) error {
	_, err := db.Exec(`INSERT INTO creative_scene_jobs(id,account_id,document_id,kind,request,deadline)
VALUES($1,'acct','cwdoc_x',$2,'{}',now()+interval '30 minutes')`, solvePoseJobID(suffix), kind)
	return err
}

func insertSolvePoseToolTask(db *sql.DB, suffix, toolKey, sourceID, mode string) error {
	_, err := db.Exec(`INSERT INTO creative_agent_tool_tasks(id,account_id,conversation_id,canvas_id,source_run_id,tool_step_id,tool_key,source_id,mode,model_key)
VALUES($1,'acct','ccco_x','canvas','ccrn_x',$2,$3,$4,$5,'model')`, solvePoseTaskID(suffix), "ccst_sp_"+suffix, toolKey, sourceID, mode)
	return err
}

func solvePoseDueAt(t *testing.T, db *sql.DB, suffix string) sql.NullTime {
	t.Helper()
	var due sql.NullTime
	if err := db.QueryRow(`SELECT next_check_at FROM creative_agent_tool_tasks WHERE id=$1`, solvePoseTaskID(suffix)).Scan(&due); err != nil {
		t.Fatal(err)
	}
	return due
}
