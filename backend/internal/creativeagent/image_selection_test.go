package creativeagent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestGetImageSelection(t *testing.T) {
	ctx := t.Context()
	x, c := newSyntheticImage(t, t.TempDir())
	f, doc, node := x.fixture, x.doc, x.node
	f.service.EnableImagePages()
	session := uuid.NewString()
	key := session + ":" + uuid.NewString()
	payload := imageHintPayload(c, doc)
	hint := payload["image_context"].(map[string]any)
	hint["revision"] = "4"
	hint["layer_ids"] = []string{}
	hint["selection_bounds"] = creativeimagedoc.Bounds{Width: 512, Height: 512}
	hint["selection_snapshot"] = key
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	fetch := sceneCall("fetch", getImageSelectionTool, map[string]any{"document_id": doc, "based_on_revision": "4", "layer_id": imageHintLayer, "usage": "limited"})
	inspect := sceneCall("look", inspectImageTool, map[string]any{"document_id": doc, "based_on_revision": "4", "view": "selection", "rect": hint["selection_bounds"]})
	op := map[string]any{"op": "add_layers", "layers": []any{map[string]any{"kind": "adjustment", "name": "提亮", "adjustment": map[string]any{"type": "brightness_contrast", "version": 1, "settings": map[string]any{"brightness": 10, "contrast": 0}}}}}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(fetch), imageTurn(inspect), imageTurn(imageCall("local", doc, "4", op))}}
	f.vendor.script = (*localScript)(s).answer
	rec, err := f.service.CreateRun(ctx, f.alice, command(t, payload))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	run = f.resume(run.ID)
	prompt := requestText(s.request(1))
	if strings.Contains(prompt, "共享选区默认限定生效范围") || !strings.Contains(prompt, "仅供定位") {
		t.Fatal("selection hint must not imply a default editing restriction")
	}
	claim := func(tab string) *creativeimagedoc.ClaimedPage {
		p, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: tab, Kinds: []string{getImageSelectionTool, inspectImageTool}, Render: "paint-v1"})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	if claim(uuid.NewString()) != nil {
		t.Fatal("other tab claimed local snapshot")
	}
	job := claim(session)
	if job == nil || job.Kind != getImageSelectionTool || !strings.Contains(string(job.Input), key) {
		t.Fatalf("fetch %s %s %+v %v", run.State, run.ErrorCode, job, lastTool(s.request(len(s.seen))))
	}
	if f.count("creative_image_edit_inputs", "document_id=$1", doc) != 0 {
		t.Fatal("premature upload")
	}
	staged := x.region(t, key, "4")
	var root string
	checkLive(t, f.db.QueryRow("SELECT manifest_id FROM creative_image_edit_inputs WHERE account_id=$1 AND id=$2", f.alice.AccountID(), staged).Scan(&root))
	answer := pageAnswer(job, session, `{"input_id":"`+staged+`"}`)
	for range 2 {
		r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, answer)
		if err != nil || r.State != taskSucceeded || strings.Contains(string(r.Result), staged) || strings.Contains(string(r.Result), root) {
			t.Fatal(err, r.State, string(r.Result))
		}
	}
	if imageRevision(t, f, doc) != 4 {
		t.Fatal("fetch changed image")
	}
	run = f.resume(run.ID)
	job = claim(session)
	if job == nil || job.Kind != inspectImageTool || !strings.Contains(string(job.Input), root) {
		t.Fatalf("inspect %s %s %+v %v", run.State, run.ErrorCode, job, lastTool(s.request(len(s.seen))))
	}
	image, upload := stagePageMedia(t, f, doc, node, job, 512, 512, "image/png")
	r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, pageAnswer(job, session, `{"upload_id":"`+upload+`"}`))
	if err != nil || r.State != taskSucceeded {
		t.Fatal(err, r.State, string(r.Result))
	}
	run = f.resume(run.ID)
	if run.State != RunSucceeded || imageRevision(t, f, doc) != 5 {
		t.Fatal(run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
	}
	x.verifyTrial(t, "A8", run.ID)
	seen := false
	for _, msg := range s.request(4).Chat.Messages {
		for _, b := range msg.Blocks {
			if b.Kind == llmgateway.BlockImageInput && b.Image.RevisionID == image {
				seen = true
			}
		}
	}
	for i := 1; i <= len(s.seen); i++ {
		raw, err := json.Marshal(s.request(i).Chat.Messages)
		if err != nil || strings.Contains(string(raw), key) || strings.Contains(string(raw), staged) || strings.Contains(string(raw), root) {
			t.Fatal("private selection identifier in model request", i, err)
		}
	}
	if !seen {
		t.Fatal("missing overlay")
	}
}

func TestGetImageSelectionRequiresSnapshot(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	fetch := sceneCall("fetch", getImageSelectionTool, map[string]any{"document_id": doc, "based_on_revision": "2", "layer_id": imageHintLayer})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(fetch)}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || f.count("creative_image_jobs", "run_id=$1", run.ID) != 0 || len(s.seen) != 3 {
		t.Fatal("unexpected job for missing snapshot", run.State, run.ErrorCode)
	}
	if lastTool(s.request(3))["success"] != false {
		t.Fatal(lastTool(s.request(3)))
	}
}

func TestImageSelectionCheckpoint(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: model}, preSelectionSchemas: true}
	old, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.preSelectionSchemas = false
	cp, err := newRunCheckpoint(h)
	if err != nil || cp.registryDigest == old || !h.allowed(getImageSelectionTool) {
		t.Fatal("missing selection tool", err)
	}
	if err = cp.matchOlderRegistry(old); err != nil || h.allowed(getImageSelectionTool) || h.preResetSchemas {
		t.Fatal("unexpected selection tool in existing run", err)
	}
}
