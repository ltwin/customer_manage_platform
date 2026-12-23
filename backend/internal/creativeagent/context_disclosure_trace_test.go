package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// Synthetic trial only. Persist calls at provider return AND at the step
// journal. JSONB normalizes argument order. The provider string is verbatim.
// Never collect the request envelope, credentials, image bytes, or reasoning.
type disclosureTrace struct {
	started      time.Time
	firstFull    *bool
	originalSent bool
	file         *os.File
	t            *testing.T
}

func openDisclosureTrace(t *testing.T, dir string) *disclosureTrace {
	t.Helper()
	f, err := os.CreateTemp(dir, "adjustment-*.jsonl")
	checkLive(t, err)
	t.Cleanup(func() { checkLive(t, f.Close()) })
	t.Log("tool trace", f.Name())
	return &disclosureTrace{file: f, t: t}
}
func (d *disclosureTrace) record(event any) {
	d.t.Helper()
	if err := json.NewEncoder(d.file).Encode(event); err != nil {
		d.t.Errorf("save trial evidence: %v", err)
	}
}
func (d *disclosureTrace) response(n int, r llmgateway.ProviderRequest, result llmgateway.Result, elapsed time.Duration) {
	ms := elapsed.Milliseconds()
	d.record(map[string]any{"event": "response", "elapsed_ms": ms, "schema_bytes": toolDefinitionBytes(r.Chat.Tools), "request": n, "model": r.Chat.ModelKey, "images": len(materialImages(r)), "image_ids": materialImages(r), "usage": result.Usage, "answer": result.Text})
	for _, call := range result.ToolCalls {
		d.record(map[string]any{"event": "model_call", "request": n, "call_id": call.ID, "tool": call.Name, "raw_arguments": string(call.Arguments)})
	}
}

// Collect even if a later model answer recovers, fails or reaches the cap.
func (d *disclosureTrace) journal(x *syntheticImage, run string) {
	t := d.t
	rows, err := x.db.Query(`SELECT s.ordinal,s.tool_key,s.state,s.tool_call_index,s.input->'Arguments',
 coalesce(s.error_code,''),coalesce(s.output->>'result',''),p.ordinal,
 coalesce(r.event_seq::text,''),coalesce(r.next_event::text,''),coalesce(delivery.state,'')
 FROM creative_agent_steps s
 LEFT JOIN creative_agent_steps p ON p.account_id=s.account_id AND p.id=s.parent_model_step_id
 LEFT JOIN creative_image_agent_reads r ON r.account_id=s.account_id AND r.run_id=s.run_id AND r.step_id=s.id
 LEFT JOIN creative_agent_steps delivery ON delivery.account_id=s.account_id AND delivery.id=r.delivered_by
 WHERE s.account_id=$1 AND s.run_id=$2 AND s.kind='tool' ORDER BY s.ordinal`, x.alice.AccountID(), run)
	checkLive(t, err)
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var ordinal, index, parent int
		var name, state, code, reply, seq, next, delivered string
		var args json.RawMessage
		checkLive(t, rows.Scan(&ordinal, &name, &state, &index, &args, &code, &reply, &parent, &seq, &next, &delivered))
		step := map[string]any{"event": "tool_step", "ordinal": ordinal, "parent": parent, "index": index, "tool": name, "arguments": args, "state": state, "error_code": code}
		if json.Valid([]byte(reply)) {
			step["reply"] = json.RawMessage(reply)
		} else {
			step["reply"] = reply
		}
		if seq != "" {
			step["event_seq"] = seq
			step["next_event"] = next
			step["delivered_by_state"] = delivered
		}
		d.record(step)
		if name == editImageDocTool || state == "failed" {
			t.Logf("%s arguments=%s result=%s", name, args, reply)
		}
	}
	checkLive(t, rows.Err())
}

func (d *disclosureTrace) outcome(x *syntheticImage, run Run, before, after []img.Layer) bool {
	t := d.t
	original := len(before) == 1 && len(after) > 0 && reflect.DeepEqual(before[0], after[0])
	var root string
	checkLive(t, x.db.QueryRow("SELECT manifest_id FROM creative_image_edit_inputs WHERE account_id=$1 AND run_id=$2", x.alice.AccountID(), run.ID).Scan(&root))
	var layer img.Layer
	if len(after) == 2 {
		layer = after[1]
	}
	var a struct {
		Type     string
		Settings struct{ Brightness int }
	}
	if layer.Adjustment != nil {
		b, err := json.Marshal(layer.Adjustment)
		checkLive(t, err)
		checkLive(t, json.Unmarshal(b, &a))
	}
	mask := layer.Mask
	same := mask != nil && root != "" && mask.Root == root && mask.Enabled && mask.Density == 1 && mask.Feather == 0 && mask.Default == "black"
	applied := len(after) == 2 && layer.Kind == "adjustment" && layer.Visible && layer.Opacity > 0 && layer.Parent == nil && layer.Order > after[0].Order && a.Type == "brightness_contrast" && a.Settings.Brightness > 0
	rev := imageRevision(t, x.fixture, x.doc)
	result := map[string]any{"event": "outcome", "state": run.State, "error_code": run.ErrorCode, "revision": rev, "layers": len(after), "same_original": original, "same_selection": same, "visible_top_brightness": applied, "adjustment": layer.Adjustment}
	d.record(result)
	if applied && same && original {
		// Give the real editor compositor the immutable test pixels and stored
		// document layers. Keep the tiles separate from the shareable trace.
		checkLive(t, d.saveTiles(x, after))
	}
	t.Logf("revision=%d layers=%d original_preserved=%t selection_preserved=%t positive_brightness=%t", rev, len(after), original, same, applied)
	return rev == 5 && original && same && applied && run.State == RunSucceeded
}

func (d *disclosureTrace) saveTiles(x *syntheticImage, layers []img.Layer) error {
	fixture, err := json.Marshal(map[string]any{"layers": layers, "rgba": x.pixels, "mask": x.mask})
	if err != nil {
		return err
	}
	return os.WriteFile(strings.TrimSuffix(d.file.Name(), ".jsonl")+".tiles.json", fixture, 0600)
}

func exerciseAdjustmentCorrection(t *testing.T, edits func(string) (llmgateway.ToolCall, llmgateway.ToolCall)) (*disclosureTrace, map[string]any) {
	t.Helper()
	x, c := newSyntheticImage(t, t.TempDir())
	dir := os.Getenv("P1B_DISCLOSURE_OUT")
	if dir == "" {
		dir = t.TempDir()
	}
	d := openDisclosureTrace(t, dir)
	before := trialLayers(t, x)
	input := imageHintPayload(c, x.doc)
	hint := input["image_context"].(map[string]any)
	hint["revision"] = "4"
	hint["selection_input_id"] = x.region(t, "background", "4")
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc, "layer_ids": []string{imageHintLayer}})
	bad, corrected := edits(x.doc)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(bad), imageTurn(corrected)}}
	x.vendor.script = func(ctx context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		answer, err := s.answer(ctx, r, n)
		d.response(n, r, answer, 0)
		return answer, err
	}
	rec, err := x.service.CreateRun(t.Context(), x.alice, command(t, input))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	done := x.resume(run.ID)
	d.journal(x, run.ID)
	if !d.outcome(x, done, before, trialLayers(t, x)) {
		t.Fatal("correction not applied")
	}
	if len(s.seen) != 4 || lastTool(s.request(4))["written_revision"] != "5" {
		t.Fatal("expected a single correction after one read")
	}
	return d, lastTool(s.request(3))
}

// A tool refusal followed by a successful correction must leave both receipts
// on disk, including the precise tool field, the failed value and read proof.
func TestLocalAdjustmentTrace(t *testing.T) {
	d, _ := exerciseAdjustmentCorrection(t, func(doc string) (llmgateway.ToolCall, llmgateway.ToolCall) {
		adjust := func(n int) llmgateway.ToolCall {
			return imageCall(fmt.Sprint(n), doc, "4", map[string]any{"op": "add_layers", "layers": []any{map[string]any{"kind": "adjustment", "name": "提亮", "adjustment": map[string]any{"type": "brightness_contrast", "settings": map[string]any{"brightness": n}}}}})
		}
		return adjust(151), adjust(8)
	})
	raw, err := os.ReadFile(d.file.Name())
	checkLive(t, err)
	for _, want := range []string{`"brightness":151`, `"invalid_adjustment"`, `"operations[0].layers[0].adjustment.settings.brightness"`, `"delivered_by_state":"succeeded"`, `"written_revision":"5"`, `"same_selection":true`} {
		if !bytes.Contains(raw, []byte(want)) {
			t.Errorf("missing %s", want)
		}
	}
	if bytes.Count(raw, []byte(`"event":"tool_step"`)) != 3 || bytes.Count(raw, []byte(`"raw_arguments"`)) != 3 {
		t.Fatal("missing tool calls")
	}
}

// Both mistakes can yield the same measured context growth. Check the actual
// tool reply and the write, never infer the cause from a token or byte count.
func TestLocalAdjustmentCorrection(t *testing.T) {
	for _, tc := range []struct{ field, add, rev, hint string }{
		{"operations[0].destination", `"destination":{"id":"` + imageHintLayer + `","position":"above"},`, `"4"`, "省略"},
		{"based_on_revision", "", `4`, "字符串"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			_, bad := exerciseAdjustmentCorrection(t, func(doc string) (llmgateway.ToolCall, llmgateway.ToolCall) {
				edit := func(key, add, rev string) llmgateway.ToolCall {
					return call(key, 0, editImageDocTool, `{"document_id":"`+doc+`","based_on_revision":`+rev+`,"operations":[{"op":"add_layers",`+add+`"layers":[{"kind":"adjustment","name":"背景微提亮","adjustment":{"type":"brightness_contrast","settings":{"brightness":8,"contrast":0}}}]}]}`)
				}
				return edit("bad", tc.add, tc.rev), edit("corrected", "", `"4"`)
			})
			if bad["code"] != "creative_tool_input_invalid" || bad["field"] != tc.field || bad["effect"] != "none" || !strings.Contains(fmt.Sprint(bad["message"]), tc.hint) {
				t.Errorf("missing targeted feedback %v", bad)
			}
		})
	}
}

func (d *disclosureTrace) handoffStats(x *syntheticImage, run string) {
	rows, err := x.db.Query("SELECT ordinal,context_composition->'continuity' FROM creative_agent_steps WHERE account_id=$1 AND run_id=$2 AND kind='model' ORDER BY ordinal", x.alice.AccountID(), run)
	checkLive(d.t, err)
	defer func() { _ = rows.Close() }()
	count := 0
	for rows.Next() {
		var ordinal int
		var raw []byte
		checkLive(d.t, rows.Scan(&ordinal, &raw))
		var stats windowStats
		checkLive(d.t, json.Unmarshal(raw, &stats))
		d.record(map[string]any{"event": "continuity", "ordinal": ordinal, "stats": stats})
		if stats.Transition == "trial" {
			count++
		}
	}
	checkLive(d.t, rows.Err())
	if count != 1 {
		d.t.Errorf("expected one forced handoff, got %d", count)
	}
}
