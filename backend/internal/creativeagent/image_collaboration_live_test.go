package creativeagent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const liveImageModel = "gpt-6.2-sol"

var imageTrials = map[string]string{
	"A8":  "只调我框选的背景，人物不要动。请在原图上方新增一个可编辑的亮度对比度调整层，背景略提亮，保留我的羽化。仅用一次新增调整层操作，系统会附加选区。完成后说明你做了什么。",
	"A9":  "在原图上方用代码绘制暖色逆光和柔和光束。用一次前台 paint_image 新建两个效果层，分别使用径向和线性渐变，至少一个有渐变蒙版。保留可调强度、固定种子，图层独立，原图不动。只用合法绘画指令，不需要导出。",
	"A11": "之前的暖色处理我撤回了。请核对事件和当前冲突，说明发生了什么，再申请代办这次局部合并。我会在面板确认发丝边缘的 30 像素羽化范围，保留手修的眼睛。请不要重新做暖色处理，也不要替我确认。",
}

func (x *syntheticImage) krill(t *testing.T) llmgateway.ModelSnapshot {
	credential := func(k string) (string, bool) {
		if k != "KRILL_AI_API_KEY" {
			return "", false
		}
		return os.LookupEnv(k)
	}
	defaults, err := llmgateway.DefaultCatalog(credential)
	checkLive(t, err)
	model, err := defaults.Model(liveImageModel)
	checkLive(t, err)
	if model.VendorKey != "krill-ai" || !model.Capability.ImageInput {
		t.Fatal("expected Krill vision route")
	}
	catalog, err := llmgateway.NewCatalog(defaults.Version(), model.Price.Currency, []llmgateway.ModelConfig{model})
	checkLive(t, err)
	gateway, err := llmgateway.Build(llmgateway.Options{Catalog: catalog, Credential: credential, Timeout: 3 * time.Minute})
	checkLive(t, err)
	x.service, err = NewService(gateway, catalog, x.skills)
	checkLive(t, err)
	x.queue()
	x.accountConsent(x.alice, false)
	return catalog.Snapshot(model)
}

func (x *syntheticImage) conflict(t *testing.T, c Conversation) (string, []byte) {
	// Seed the photographer's previous decision locally, outside the paid run.
	ctx := t.Context()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(imageCall("warm", x.doc, "4", map[string]any{"op": "add_layers", "layers": []any{map[string]any{"kind": "adjustment", "name": "暖色处理", "adjustment": map[string]any{"type": "brightness_contrast", "version": 1, "settings": map[string]any{"brightness": 5, "contrast": 0, "temperature": 10}}}}}))}}
	run := imageRun(t, x.fixture, c, x.doc, s)
	plan, err := img.RunChanges(ctx, x.alice, x.doc, run.ID, "", "", "")
	checkLive(t, err)
	if len(plan.Entries) != 1 {
		t.Fatal("missing setup adjustment", lastTool(s.request(len(s.seen))))
	}
	_, err = img.DecideRun(ctx, x.alice, command(t, map[string]any{"document_id": x.doc, "at_revision": plan.Current, "event_seq": plan.Seq, "plan_id": plan.PlanID, "keys": []string{plan.Entries[0].Key}, "action": "revert", "scope": "entries", "run_id": run.ID}))
	checkLive(t, err)
	before := x.pixels
	after := bytes.Clone(before)
	for i := range x.mask {
		after[4*i] += 8
	}
	x.writePixels(t, after)
	head := bytes.Clone(after)
	for i := range x.mask {
		head[4*i+1] += 4
		if i/512 > 245 && i/512 < 257 {
			head[4*i+2] += 12
		}
	}
	x.writePixels(t, head)
	rec, err := img.StartResolution(ctx, x.alice, command(t, map[string]any{"document_id": x.doc, "at_revision": "8", "source_revision": "7", "direction": "undo"}))
	checkLive(t, err)
	var v struct {
		ID string `json:"resolution_id"`
	}
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &v))
	merged := bytes.Clone(head)
	for i, alpha := range x.mask {
		for channel := range 3 {
			k := i*4 + channel
			merged[k] = byte((int(head[k])*(255-int(alpha)) + int(before[k])*int(alpha) + 127) / 255)
		}
	}
	return v.ID, merged
}

func (x *syntheticImage) authorize(t *testing.T, run, id string, merged []byte) {
	ctx := t.Context()
	box := img.Bounds{Width: 512, Height: 512}
	region := x.region(t, id, "8")
	root := x.root(t, "rgba8", box, merged)
	_, err := x.uploads.DecideResolution(ctx, x.alice, command(t, map[string]any{"document_id": x.doc, "resolution_id": id, "at_revision": "8", "action": "delegate", "run_id": run, "strategy": "apply_proposal", "region_input_id": region, "candidate_root_id": root}))
	checkLive(t, err)
	checkLive(t, x.service.sweepRun(ctx, x.alice, run))
	x.savePNG(t, "reviewed", merged, box)
}

func (x *syntheticImage) record(t *testing.T, run Run, prompt string, model any) {
	var calls []map[string]string
	rows, err := x.db.Query("SELECT tool_key,state,input->'Arguments' FROM creative_agent_steps WHERE run_id=$1 AND kind='tool' ORDER BY ordinal", run.ID)
	checkLive(t, err)
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var name, state, args string
		checkLive(t, rows.Scan(&name, &state, &args))
		calls = append(calls, map[string]string{"tool": name, "state": state, "arguments": args})
	}
	checkLive(t, rows.Err())
	checkLive(t, rows.Close())
	msg, err := x.service.ListMessages(t.Context(), x.alice, run.ConversationID, "", 100)
	checkLive(t, err)
	var answer []string
	for _, m := range msg.Items {
		if m.RunID == run.ID && m.Role == "assistant" {
			for _, b := range m.Body.Blocks {
				if b.Type == "text" {
					answer = append(answer, b.Text)
				}
			}
		}
	}
	raw, err := json.MarshalIndent(map[string]any{"prompt": prompt, "model": model, "state": run.State, "error": run.ErrorCode, "calls": calls, "answer": answer, "revision": imageRevision(t, x.fixture, x.doc)}, "", "  ")
	checkLive(t, err)
	checkLive(t, os.WriteFile(filepath.Join(x.dir, "result.json"), raw, 0600))
}

// The rehearsal uses a scripted provider. Real acceptance is separately
// gated, with a fresh account, conversation, document and output per run.
func TestLiveImageCollaboration(t *testing.T) {
	live := os.Getenv("I5_IMAGE_LIVE") == "krill-ai"
	if !live && os.Getenv("I5_IMAGE_REHEARSAL") != "1" {
		t.Skip("explicit image trial only")
	}
	for _, trial := range []string{"A8", "A9", "A11"} {
		for i := 1; i <= 2; i++ {
			name := fmt.Sprintf("%s-%d", trial, i)
			if !live && (i > 1 || trial == "A9") {
				continue
			}
			t.Run(name, func(t *testing.T) {
				dir := t.TempDir()
				if live {
					base := os.Getenv("I5_IMAGE_OUT")
					if base == "" || os.Getenv("KRILL_AI_API_KEY") == "" {
						t.Fatal("expected isolated output and Krill credential")
					}
					dir = filepath.Join(base, name)
					checkLive(t, os.Mkdir(dir, 0700))
				}
				x, c := newSyntheticImage(t, dir)
				x.trial(t, c, trial, live)
			})
		}
	}
}

func (x *syntheticImage) trial(t *testing.T, c Conversation, trial string, live bool) {
	ctx := t.Context()
	input := imageHintPayload(c, x.doc)
	hint := input["image_context"].(map[string]any)
	var merged []byte
	var review string
	if trial == "A11" {
		review, merged = x.conflict(t, c)
		hint["resolution_id"] = review
	}
	rev := imageRevision(t, x.fixture, x.doc)
	hint["revision"] = strconv.Itoa(rev)
	if trial == "A8" {
		hint["selection_input_id"] = x.region(t, "background", strconv.Itoa(rev))
	}
	x.preview = x.savePNG(t, "synthetic", x.pixels, img.Bounds{Width: 512, Height: 512})
	preview := x.mediaRevision(x.alice, "image", "image/png")
	checkLive(t, x.alice.Insert(ctx, "creative_image_document_previews", []string{"document_id", "rendered_revision", "preview_content_revision_id"}, x.doc, rev, preview))
	var model any = "offline"
	if live {
		input["model_key"] = liveImageModel
		model = x.krill(t)
	} else {
		x.rehearse(trial, review, rev)
	}
	// This fixture serves the synthetic input preview and paint jobs only.
	// Do not offer inspection of a revision for which no preview was rendered.
	if trial == "A9" {
		x.service.EnableImagePages()
		delete(x.service.toolSources, inspectImageTool)
		delete(x.service.toolSources, exportImageTool)
		delete(x.service.toolSources, transformImageTool)
	}
	x.service.SetImageReader(x)
	prompt := "先用 read_image_doc 查看当前文档和预览（include_preview 为 true）。" + imageTrials[trial]
	input["instruction"] = Instruction{SchemaVersion: instructionSchemaVersion, Segments: []InstructionSegment{{Type: "text", Text: prompt}}}
	rec, err := x.service.CreateRun(ctx, x.alice, command(t, input))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	defer func() {
		x.record(t, run, prompt, model)
		if imageRevision(t, x.fixture, x.doc) == rev+1 {
			x.verifyTrial(t, trial, run.ID)
		}
	}()
	advance := func() {
		checkLive(t, x.work(x.alice, run.ID))
		next, e := x.service.ReadRun(ctx, x.alice, run.ID)
		run, err = next, e
		checkLive(t, err)
	}
	advance()
	for retry := 0; run.State == RunWaitingClient && retry < 2; retry++ {
		switch trial {
		case "A9":
			x.paint(t)
		case "A11":
			x.authorize(t, run.ID, review, merged)
		default:
			t.Fatal("unexpected confirmation")
		}
		advance()
	}
	if run.State != RunSucceeded || imageRevision(t, x.fixture, x.doc) != rev+1 {
		t.Fatal("trial did not adopt exactly one revision", run.State, run.ErrorCode)
	}
	if x.count("creative_image_agent_reads", "run_id=$1 AND delivered_by IS NOT NULL AND preview_content_revision_id IS NOT NULL", run.ID) == 0 {
		t.Fatal("preview not read")
	}
}

func (x *syntheticImage) verifyTrial(t *testing.T, trial, run string) {
	var d img.DocumentState
	checkLive(t, x.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		cur, err := creativedocument.ReadCurrentInTx(t.Context(), tx, x.doc, img.TypeKey)
		if err != nil {
			return err
		}
		return json.Unmarshal(cur.Content.Payload.LayeredImage, &d)
	}))
	data, err := json.MarshalIndent(d, "", "  ")
	checkLive(t, err)
	checkLive(t, os.WriteFile(filepath.Join(x.dir, "layers.json"), data, 0600))
	switch trial {
	case "A8":
		var mask string
		checkLive(t, x.db.QueryRow("SELECT manifest_id FROM creative_image_edit_inputs WHERE run_id=$1", run).Scan(&mask))
		if len(d.Layers) != 2 || d.Layers[1].Kind != "adjustment" || d.Layers[1].Mask == nil || d.Layers[1].Mask.Root != mask {
			t.Fatal("wrong adjustment mask")
		}
	case "A9":
		if len(d.Layers) < 3 || x.count("creative_image_paint_sources", "document_id=$1", x.doc) < 3 {
			t.Fatal("missing paint sources")
		}
	case "A11":
		if len(d.Layers) != 1 || x.count("creative_image_resolutions", "document_id=$1 AND state='applied'", x.doc) != 1 {
			t.Fatal("resolution not applied")
		}
	}
}
func (x *syntheticImage) rehearse(trial, id string, rev int) {
	args := map[string]any{"document_id": x.doc, "include_preview": true}
	op := map[string]any{"op": "add_layers", "layers": []any{map[string]any{"kind": "adjustment", "name": "提亮", "adjustment": map[string]any{"type": "brightness_contrast", "version": 1, "settings": map[string]any{"brightness": 10, "contrast": 0}}}}}
	if trial == "A11" {
		args["resolution_id"] = id
		op = map[string]any{"op": "resolve_conflict", "resolution_id": id, "strategy": "apply_proposal"}
	}
	s := &localScript{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(sceneCall("visual", readImageDocTool, args)), imageTurn(imageCall("apply", x.doc, strconv.Itoa(rev), op))}}
	x.vendor.script = s.answer
}
