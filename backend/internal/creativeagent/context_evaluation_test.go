package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A scripted provider tests the contract at the model boundary, never
// autonomous tool choice or drawing quality. The control changes disclosure
// alone. In particular the old checkpoint path is not a control group.
func TestPressureControlledDrawing(t *testing.T) {
	for i, full := range []bool{true, false, false, true} {
		t.Run(fmt.Sprintf("%d/full=%t", i, full), func(t *testing.T) {
			f, c, doc, _ := setupImageHint(t, true)
			f.service.testFullToolSet = full
			f.service.EnableImagePages()
			f.service.SetImageReader(positionedImages{})
			setPreview := func(revision int) string {
				image := f.mediaRevision(f.alice, "image", "image/png")
				cols := []string{"document_id", "rendered_revision", "preview_content_revision_id"}
				if err := f.alice.Upsert(t.Context(), "creative_image_document_previews", cols, []string{"account_id", "document_id"}, cols[1:], doc, revision, image); err != nil {
					t.Fatal(err)
				}
				return image
			}
			original := setPreview(2)
			var final string
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
				imageTurn(sceneCall("read", readImageDocTool, map[string]any{"document_id": doc, "include_preview": true})),
				func(r llmgateway.ProviderRequest) llmgateway.Result {
					if !slices.Contains(materialImages(r), original) || !strings.Contains(toolResult(r, 0), imageHintLayer) {
						t.Error("missing initial image or layer read")
						return scriptedResult(r)
					}
					return scriptedResult(r, appendCall(doc, "one", 1), appendCall(doc, "two", 2), appendCall(doc, "three", 3))
				},
				func(r llmgateway.ProviderRequest) llmgateway.Result {
					if !slices.Contains(materialImages(r), final) || !strings.Contains(requestText(r), "第5版") {
						t.Error("missing final review")
					}
					return scriptedResult(r)
				},
			}}
			declaredTurns(t, s)
			start := time.Now()
			run := imageRun(t, f, c, doc, s)
			if run.State != RunWaitingClient {
				t.Fatal(run.State, run.ErrorCode)
			}
			var first time.Duration
			for n := 1; n <= 3; n++ {
				if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), n); r.State != taskSucceeded {
					t.Fatal(r.State)
				}
				if n == 1 {
					first = time.Since(start)
				}
			}
			final = setPreview(5)
			done := f.resume(run.ID)
			total := time.Since(start)
			if done.State != RunSucceeded || len(s.seen) != 3 || imageRevision(t, f, doc) != 5 ||
				f.count("creative_image_actions", "run_id=$1", run.ID) != 3 ||
				f.count("creative_agent_steps", "run_id=$1 AND kind='tool' AND state<>'succeeded'", run.ID) != 0 {
				t.Fatal(done.State, done.ErrorCode, len(s.seen))
			}
			if offered(s.seen[0], readSceneTool) != full {
				t.Fatal("wrong disclosure", toolNames(s.seen[0]))
			}
			verifyMeasures(t, f, run, s.seen)
			t.Logf("first_receipt=%v elapsed=%v", first, total)
		})
	}
}

// Check each dispatch, including the post-interrupt frame, against the
// gateway and stored counters. Do not infer actual token usage from bytes.
func verifyMeasures(t *testing.T, f *fixture, run Run, sent []llmgateway.ProviderRequest) {
	t.Helper()
	var m contextMeasure
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		model, err := f.service.models.Model(run.ModelKey)
		if err != nil {
			return err
		}
		m, err = f.service.runMeasureInTx(t.Context(), tx, claim{RunID: run.ID, ConversationID: run.ConversationID, ConsentID: run.EgressConsentID, Model: model})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	rows, err := f.db.Query("SELECT input_text_bytes,input_image_count,context_composition FROM creative_agent_steps WHERE run_id=$1 AND kind='model' ORDER BY ordinal", run.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := rows.Close(); err != nil {
			t.Error(err)
		}
	}()
	i := 0
	for rows.Next() {
		var text, n int
		var raw []byte
		var c contextComposition
		if err := rows.Scan(&text, &n, &raw); err != nil {
			t.Fatal(err)
		}
		if i >= len(sent) || json.Unmarshal(raw, &c) != nil {
			t.Fatal(i)
		}
		r := sent[i]
		requirePaired(t, r.Chat)
		if i == 0 && (m.ToolBytes != c.Bytes[partTools] || m.Fixed != c.Bytes[partSystem]+c.Bytes[partTools]) {
			t.Errorf("first request estimate: fixed=%d tools=%d actual=%v", m.Fixed, m.ToolBytes, c.Bytes)
		}
		hold := int(llmgateway.EstimateInputTokens(r.Chat))
		if text != c.textBytes() || n != len(materialImages(r)) || c.Images != n || text+n*imageHold+routeReserve(r.Chat.ModelKey) != hold || toolDefinitionBytes(r.Chat.Tools) != c.Bytes[partTools] || toolOrderDigest(r.Chat.Tools) != c.ToolOrder {
			t.Errorf("turn %d hold=%d text=%d images=%d composition=%+v", i, hold, text, n, c)
		}
		t.Logf("request=%d tools=%d schema_bytes=%d text_bytes=%d images=%d", i+1, len(r.Chat.Tools), c.Bytes[partTools], text, n)
		i++
	}
	if rows.Err() != nil || i != len(sent) {
		t.Fatal(i, rows.Err())
	}
}

// This experiment is compiled only into the isolated tests. A production
// stalled run must still use the existing hand-back path. A real candidate
// would also need evidence that the requested information can be supplied
// here, rather than a scene/Skill reference which can only be queued.
func trialTextPause(t *testing.T, f *fixture, held claim, textSufficient bool) bool {
	t.Helper()
	paused := false
	err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		ctx := t.Context()
		c, err := f.service.lockControlledRun(ctx, tx, held.RunID)
		if err != nil {
			return err
		}
		now, err := tx.CreativeNow(ctx)
		if err != nil {
			return err
		}
		if !textSufficient || c.State != RunRunning || c.token != held.Token || c.epoch != held.Epoch || c.cancelled != nil || c.unsettled() || c.settlement() == "unknown" || c.DeadlineAt.Sub(now) <= time.Minute {
			return nil
		}
		if pending, err := undeliveredInputsIn(ctx, tx, c.ID); err != nil || pending {
			return err
		}
		if full, err := tx.Exists(ctx, "creative_run_inputs", "run_id=$2 AND batch_ordinal>=$3", c.ID, maxSupplements); err != nil || full {
			return err
		}
		if pending, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND state IN ('prepared','unknown')", c.ID); err != nil || pending {
			return err
		}
		ok, err := tx.Exists(ctx, "creative_agent_checkpoints", "run_id=$2 AND execution_epoch=$3 AND serializer_version=$4 AND retained_until>$5", c.ID, c.epoch, batchSerializer, c.DeadlineAt)
		if err != nil || !ok {
			return err
		}
		msg := "已读取画布，未开始改图。请说明需要处理哪个道具，也可以停止。"
		if _, err = writeBlockInTx(ctx, tx, c.ID, "trial-stall", blockChange{Type: BlockNotice, State: "complete", Set: noticePayload{Code: "creative_observation_stalled", Message: msg}}); err != nil {
			return err
		}
		paused = true
		return f.service.waitForInput(ctx, tx, c, "checkpoint_interrupted", now)
	})
	if err != nil {
		t.Fatal(err)
	}
	return paused
}

func TestPressurePauseDrill(t *testing.T) {
	for _, mode := range []string{"text", "scene", "missing", "stopped", "expires", "full", "twelfth", "stale"} {
		t.Run(mode, func(t *testing.T) {
			f := setup(t)
			run, _ := queuedRun(t, f)
			const last = "只动右边道具"
			if mode == "full" || mode == "twelfth" {
				for i := range maxSupplements {
					if mode == "twelfth" && i == maxSupplements-1 {
						break
					}
					steerDuringAnswer(t, f, run.ID, fmt.Sprintf("核对第%d个", i+1))
				}
			}
			f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
				if n == 1 {
					return scriptedResult(r, call("read", 0, readCanvasTool, `{"offset":0,"limit":10}`)), nil
				}
				if occurrences(r.Chat, llmgateway.RoleUser, last) != 1 {
					t.Error("decision lost")
				}
				return scriptedResult(r), nil
			}
			held := cutBatch(t, f, run.ID, readCanvasTool)
			switch mode {
			case "twelfth":
				steerDuringAnswer(t, f, run.ID, last)
			case "stopped":
				if _, err := f.service.CancelRun(t.Context(), f.alice, command(t, map[string]any{"run_id": run.ID})); err != nil {
					t.Fatal(err)
				}
			case "stale":
				held.Epoch--
			case "expires":
				if _, err := f.db.Exec("UPDATE creative_agent_runs SET deadline_at=clock_timestamp()+interval '10 seconds' WHERE id=$1", run.ID); err != nil {
					t.Fatal(err)
				}
			case "missing":
				if _, err := f.db.Exec("DELETE FROM creative_agent_checkpoints WHERE run_id=$1", run.ID); err != nil {
					t.Fatal(err)
				}
			}
			paused := trialTextPause(t, f, held, mode != "scene")
			if paused != (mode == "text") {
				t.Fatal("unexpected waiting state", paused)
			}
			if paused {
				waiting, err := f.service.ReadRun(t.Context(), f.alice, run.ID)
				if err != nil || waiting.State != RunWaitingInput || waiting.WaitingToken == "" {
					t.Fatal(err, waiting.State)
				}
				_, err = f.service.SupplementRun(t.Context(), f.alice, command(t, map[string]any{"run_id": run.ID, "expected_revision": waiting.Revision, "waiting_token": waiting.WaitingToken, "text": last}))
				if err != nil {
					t.Fatal(err)
				}
			} else if mode == "twelfth" {
				if err := f.service.completeAttempt(t.Context(), f.alice, held, turnOutcome{}, errObservationStalled); err != nil {
					t.Fatal(err)
				}
			} else {
				return
			}
			if done := f.resume(run.ID); done.State != RunSucceeded || f.vendor.calls() != 2 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='read_canvas'", run.ID) != 1 {
				t.Fatal(done.State, done.ErrorCode, f.vendor.calls())
			}
		})
	}
}
func TestPressureNoPauseDuringPaint(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(appendCall(doc, "first", 1))}}
	f.vendor.script = s.answer
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, imageHintPayload(c, doc)))
	var run Run
	if err != nil || json.Unmarshal(rec.Outcome.Response, &run) != nil {
		t.Fatal(err)
	}
	held := cutBatch(t, f, run.ID, readImageDocTool)
	if _, err = f.service.executeTurn(t.Context(), f.alice, held); err == nil {
		t.Fatal("expected parked paint")
	}
	if f.count("creative_agent_steps", "run_id=$1 AND state='prepared' AND tool_key='paint_image'", run.ID) != 1 || trialTextPause(t, f, held, true) {
		t.Fatal("waiting for input while paint outstanding")
	}
}
