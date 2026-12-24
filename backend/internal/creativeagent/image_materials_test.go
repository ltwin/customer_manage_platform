package creativeagent

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

type materialArgs = map[string]any

func frozenImages(t *testing.T, f *fixture) []creativeimagedoc.MaterialChoice {
	t.Helper()
	imageID := f.mediaRevision(f.alice, "image", "image/png")
	var asset string
	if err := f.db.QueryRow("SELECT id FROM creative_assets WHERE account_id=$1 AND content_revision_id=$2", f.alice.AccountID(), imageID).Scan(&asset); err != nil {
		t.Fatal(err)
	}
	source := &creativeimagedoc.MaterialSource{Kind: "asset_image", AssetID: asset, RevisionID: imageID}
	var items []creativeimagedoc.MaterialChoice
	for j := range 4 {
		items = append(items, creativeimagedoc.MaterialChoice{Kind: "candidate", EntryID: uuid.NewString(), RevisionID: imageID, Source: source, Name: "机械剑", Description: []string{"正面", "侧面", "背面", "剑柄细节"}[j]})
	}
	return items
}

func materialRun(t *testing.T, f *fixture, c Conversation, doc, rev string, choices []creativeimagedoc.MaterialChoice, calls ...llmgateway.ToolCall) (Run, *script) {
	t.Helper()
	s := &script{}
	for _, call := range calls {
		s.turns = append(s.turns, imageTurn(call))
	}
	return materialScript(t, f, c, doc, rev, choices, s), s
}

func materialScript(t *testing.T, f *fixture, c Conversation, doc, rev string, choices []creativeimagedoc.MaterialChoice, s *script) Run {
	t.Helper()
	p := imageHintPayload(c, doc)
	hint := p["image_context"].(map[string]any)
	hint["materials_version"] = 1
	hint["revision"] = strconv.Itoa(imageRevision(t, f, doc))
	if rev != "" {
		hint["materials_revision"] = rev
	}
	if len(choices) > 0 {
		hint["material_selection"] = choices
	}
	hint["selection_bounds"] = creativeimagedoc.Bounds{X: 32, Y: 32, Width: 192, Height: 256}
	hint["selection_snapshot"] = uuid.NewString() + ":" + uuid.NewString()
	f.vendor.script = (*localScript)(s).answer
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, p))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	run = f.resume(run.ID)
	if run.State != RunSucceeded || len(s.seen) != len(s.turns)+1 {
		t.Fatalf("state %s code %s requests %d: %v", run.State, run.ErrorCode, len(s.seen), lastTool(s.request(len(s.seen))))
	}
	return run
}

func materialReadCall(id, doc string, q materialArgs, preview bool) llmgateway.ToolCall {
	return sceneCall(id, readImageDocTool, materialArgs{"document_id": doc, "materials": q, "include_preview": preview})
}
func materialImages(r llmgateway.ProviderRequest) []string {
	var ids []string
	for _, m := range r.Chat.Messages {
		for _, b := range m.Blocks {
			if b.Kind == llmgateway.BlockImageInput {
				ids = append(ids, b.Image.RevisionID)
			}
		}
	}
	return ids
}

func TestMaterialToolHandoff(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, true)
	items := frozenImages(t, f)
	run, s := materialRun(t, f, c, doc, "", items,
		materialReadCall("read", doc, materialArgs{}, false),
		imageCall("add", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true}),
		materialReadCall("find", doc, materialArgs{"query": "剑柄"}, false),
		imageCall("rename", doc, "3", materialArgs{"op": "put_image_material", "entries": []any{materialArgs{"intent": "replace", "entry_id": items[3].EntryID, "name": "战损版"}}}))
	for n := 1; n <= 5; n++ {
		if len(materialImages(s.request(n))) != 0 {
			t.Fatal("metadata sent an image")
		}
	}
	if imageRevision(t, f, doc) != 4 || lastTool(s.request(3))["written_revision"] != "3" || lastTool(s.request(5))["written_revision"] != "4" {
		for n := 2; n <= 5; n++ {
			t.Log(n, lastTool(s.request(n)))
		}
		t.Fatal("failed to manage")
	}
	if f.count("creative_image_jobs", "run_id=$1", run.ID) != 0 || f.count("creative_image_preview_requests", "document_id=$1", doc) != 0 {
		t.Fatal("material operation needed page or preview")
	}
	if _, err := f.db.Exec("DELETE FROM creative_assets WHERE account_id=$1 AND id=$2", f.alice.AccountID(), items[0].Source.AssetID); err != nil {
		t.Fatal(err)
	}
	next := f.conversation(f.alice, f.canvasID)
	_, s = materialRun(t, f, next, doc, "4", nil, materialReadCall("detail", doc, materialArgs{"entry_id": items[3].EntryID}, true))
	got := lastTool(s.request(2))
	if photos := materialImages(s.request(2)); len(photos) != 1 || photos[0] != items[3].RevisionID {
		t.Fatalf("current project reference missing %+v %v", got, photos)
	}
	if got["materials"].(map[string]any)["entries"].([]any)[0].(map[string]any)["description"] != "剑柄细节" {
		t.Fatal(got)
	}
}

func TestMaterialToolRefusesUnseenAndInvalid(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, false)
	items := frozenImages(t, f)
	wrong := *items[2].Source
	wrong.AssetID = "ccas_" + uuid.NewString()
	items[2].Source = &wrong
	_, s := materialRun(t, f, c, doc, "", items, materialReadCall("read", doc, materialArgs{}, false), imageCall("batch", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true}))
	last := lastTool(s.request(3))
	if last["code"] != "image_material_invalid" || last["details"].(map[string]any)["entry_index"] != float64(2) || imageRevision(t, f, doc) != 2 {
		t.Fatal(last)
	}
}

// The original selection lives on revision four. First add a material on
// revision five. Then the original tab may supply the same mask. Limit one
// adjustment with it, leave the next adjustment free, and never advance
// preview work on a subsequent directory-only rename.
func TestMaterialSelectionScopeAndLeases(t *testing.T) {
	for _, scenario := range []string{"normal", "beforeStage", "beforeAdopt", "pictureChanged", "ordered", "paint"} {
		t.Run(scenario, func(t *testing.T) { materialSelectionScenario(t, scenario) })
	}
}
func materialSelectionScenario(t *testing.T, scenario string) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	x, c := newSyntheticImage(t, t.TempDir())
	f, doc := x.fixture, x.doc
	f.service.EnableImagePages()
	ctx := t.Context()
	tab := uuid.NewString()
	key := tab + ":" + uuid.NewString()
	items := frozenImages(t, f)
	p := imageHintPayload(c, doc)
	hint := p["image_context"].(map[string]any)
	hint["revision"] = "4"
	hint["materials_version"] = 1
	hint["material_selection"] = items
	hint["selection_bounds"] = creativeimagedoc.Bounds{Width: 512, Height: 512}
	hint["selection_snapshot"] = key
	adjustment := func(id, rev string, limited bool) llmgateway.ToolCall {
		layer := materialArgs{"kind": "adjustment", "name": id, "adjustment": materialArgs{"type": "brightness_contrast", "version": 1, "settings": materialArgs{"brightness": 10, "contrast": 0}}}
		arg := materialArgs{"document_id": doc, "based_on_revision": rev, "operations": []any{materialArgs{"op": "add_layers", "layers": []any{layer}}}}
		if limited {
			arg["limit_to_selection"] = true
		}
		return sceneCall(id, editImageDocTool, arg)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(materialReadCall("directory", doc, materialArgs{}, false)),
		imageTurn(imageCall("add", doc, "4", materialArgs{"op": "put_image_material", "use_selected": true})),
		imageTurn(sceneCall("layers", readImageDocTool, materialArgs{"document_id": doc})),
		imageTurn(sceneCall("fetch", getImageSelectionTool, materialArgs{"document_id": doc, "based_on_revision": "5", "layer_id": imageHintLayer, "usage": "reference"})),
		imageTurn(adjustment("local", "5", true)),
		imageTurn(sceneCall("again", readImageDocTool, materialArgs{"document_id": doc})),
		imageTurn(adjustment("global", "6", false)),
		imageTurn(materialReadCall("find", doc, materialArgs{"entry_id": items[0].EntryID}, false)),
		imageTurn(imageCall("rename", doc, "7", materialArgs{"op": "put_image_material", "entries": []any{materialArgs{"intent": "replace", "entry_id": items[0].EntryID, "name": "逆光版"}}})),
	}}
	switch scenario {
	case "ordered":
		s.turns = append(s.turns[:4], imageTurn(imageCall("paintThenLoad", doc, "5", materialArgs{"op": "fill", "id": imageHintLayer, "color": "#ff0000"}, materialArgs{"op": "select", "shape": "shared", "input_id": "$shared"})))
	case "paint":
		s.turns = append(s.turns[:6], imageTurn(sceneCall("light", paintImageTool, materialArgs{"document_id": doc, "based_on_revision": "6", "parameters": []any{}, "seed": 1, "code": "export default ()=>[{op:'fill',color:1,opacity:1}]"})))
	case "beforeStage", "beforeAdopt", "pictureChanged":
		s.turns = append(s.turns[:4], imageTurn(sceneCall("fresh", readImageDocTool, materialArgs{"document_id": doc})), imageTurn(adjustment("local", "6", true)))
	}
	f.vendor.script = (*localScript)(s).answer
	rec, err := f.service.CreateRun(ctx, f.alice, command(t, p))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	run = f.resume(run.ID)
	claim := func(kind, session, render string) *creativeimagedoc.ClaimedPage {
		job, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: session, Kinds: []string{kind}, Render: render, BrushFeatures: []string{"fine-v1", "studio-v1", "contour-v1"}})
		checkLive(t, err)
		return job
	}
	if claim(getImageSelectionTool, tab, "paint-v1") != nil || claim(getImageSelectionTool, uuid.NewString(), "composite-v1") != nil {
		t.Fatal("wrong page claimed snapshot")
	}
	job := claim(getImageSelectionTool, tab, "composite-v1")
	if job == nil || job.Generation != 1 {
		t.Fatalf("selection %s %s %+v %v", run.State, run.ErrorCode, job, lastTool(s.request(len(s.seen))))
	}
	var input struct {
		Source string `json:"selection_revision"`
	}
	checkLive(t, json.Unmarshal(job.Input, &input))
	if input.Source != "4" || job.Revision != 5 {
		t.Fatal("job and selected revision confused", input.Source, job.Revision)
	}
	root := x.root(t, "r8", creativeimagedoc.Bounds{Width: 512, Height: 512}, x.mask)
	rename := func() {
		f.writeScene(creativedocument.Photographer, doc, []string{creativeimagedoc.MaterialUnit}, materialArgs{"op": "put_image_material", "entries": []any{materialArgs{"intent": "replace", "entry_id": items[0].EntryID, "name": "手改了名称"}}})
	}
	if scenario == "beforeStage" {
		rename()
	}
	staged, err := creativeimagedoc.CreateEditInput(ctx, f.alice, command(t, materialArgs{"kind": "selection", "canvas_id": f.canvasID, "document_node_id": x.node, "document_id": doc,
		"revision": "5", "session_id": key, "layer_id": imageHintLayer, "face": "image", "width": 512, "height": 512, "usage": "reference", "upload_id": root}))
	checkLive(t, err)
	var reply struct {
		ID string `json:"input_id"`
	}
	checkLive(t, json.Unmarshal(staged.Outcome.Response, &reply))
	if scenario == "beforeAdopt" {
		rename()
	}
	if scenario == "pictureChanged" {
		changed := append([]byte(nil), x.pixels...)
		changed[20] ^= 255
		x.writePixels(t, changed)
	}
	got, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, pageAnswer(job, tab, `{"input_id":"`+reply.ID+`"}`))
	if scenario == "pictureChanged" {
		if err != nil || got.State != "failed" || imageRevision(t, f, doc) != 6 {
			t.Fatal("adopted stale selection", err, got.State)
		}
		return
	}
	if err != nil || got.State != taskSucceeded {
		t.Fatal(err, got.State, string(got.Result))
	}
	run = f.resume(run.ID)
	if scenario == "ordered" || scenario == "paint" {
		kind := editImageDocTool
		if scenario == "paint" {
			kind = paintImageTool
		}
		next := claim(kind, tab, "composite-v1")
		if next == nil {
			t.Fatal("reference blocked next tool", run.State, lastTool(s.request(len(s.seen))))
		}
		var input struct {
			Active    json.RawMessage `json:"selection"`
			Reference json.RawMessage `json:"reference_selection"`
		}
		checkLive(t, json.Unmarshal(next.Input, &input))
		if len(input.Active) != 0 || (len(input.Reference) > 0) != (scenario == "ordered") {
			t.Fatal("misplaced selection", scenario)
		}
		return
	}
	if scenario != "normal" {
		if run.State != RunSucceeded || imageRevision(t, f, doc) != 7 {
			t.Fatal("directory invalidated selection", run.State, lastTool(s.request(len(s.seen))))
		}
		return
	}
	checkSelectionLayers(t, x, run, s, root)
	if claim("refresh_preview", tab, "paint-v1") != nil {
		t.Fatal("old page claimed preview")
	}
	work := claim("refresh_preview", tab, "composite-v1")
	if work == nil || work.Revision != 7 || work.Generation != 1 {
		t.Fatalf("lost outstanding preview %+v", work)
	}
}

func checkSelectionLayers(t *testing.T, x *syntheticImage, run Run, s *script, root string) {
	ctx := t.Context()
	f, doc := x.fixture, x.doc
	if run.State != RunSucceeded || imageRevision(t, f, doc) != 8 {
		for j := 2; j <= len(s.seen); j++ {
			t.Log(j, lastTool(s.request(j)))
		}
		t.Fatal(run.State, run.ErrorCode, imageRevision(t, f, doc))
	}
	raw, err := creativedocument.Read(creativeimagedoc.WithReader(ctx, "composite-v1"), f.alice, doc)
	checkLive(t, err)
	var out struct {
		Image struct{ Layers []creativeimagedoc.Layer }
	}
	checkLive(t, json.Unmarshal(raw, &out))
	if len(out.Image.Layers) != 3 {
		t.Fatal("missing layers")
	}
	for _, l := range out.Image.Layers {
		if l.Name == "local" && (l.Mask == nil || l.Mask.Root != root) || l.Name == "global" && l.Mask != nil {
			t.Fatal("selection leaked between edits", l.Name)
		}
	}
}

func TestMaterialReadDoesNotGrantNativeEdit(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, false)
	choices := frozenImages(t, f)
	_, s := materialRun(t, f, c, doc, "", choices,
		materialReadCall("preview", doc, materialArgs{"selection_index": 1}, true),
		imageCall("edit", doc, "2", materialArgs{"op": "rename", "title": "不能写"}),
		imageCall("add", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true}),
		materialReadCall("one", doc, materialArgs{"entry_id": choices[0].EntryID}, true),
		imageCall("wrong", doc, "3", materialArgs{"op": "remove_image_material", "entry_id": choices[1].EntryID}),
		materialReadCall("check", doc, materialArgs{"entry_id": choices[0].EntryID, "check_source": true}, true),
		imageCall("remove", doc, "3", materialArgs{"op": "remove_image_material", "entry_id": choices[0].EntryID}))
	if lastTool(s.request(2))["materials"].(map[string]any)["status"] != "unavailable" ||
		lastTool(s.request(3))["success"] != false || lastTool(s.request(4))["written_revision"] != "3" ||
		lastTool(s.request(6))["success"] != false || lastTool(s.request(8))["written_revision"] != "4" ||
		lastTool(s.request(7))["materials"].(map[string]any)["status"] != "unavailable" ||
		len(materialImages(s.request(8))) != 0 || imageRevision(t, f, doc) != 4 {
		for j := 2; j <= 8; j++ {
			t.Log(j, lastTool(s.request(j)))
		}
		t.Fatal("material lookup changed unrelated data or exceeded consent")
	}
}

func TestMaterialToolAdoptReadCandidate(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, false)
	f.accountConsent(f.alice, true)
	current := frozenImages(t, f)[0]
	other := frozenImages(t, f)[0]
	var readID string
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(materialReadCall("init", doc, materialArgs{}, false)),
		imageTurn(imageCall("first", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true})),
		imageTurn(materialReadCall("current", doc, materialArgs{"entry_id": current.EntryID, "check_source": true}, false)),
		imageTurn(materialReadCall("other", doc, materialArgs{"asset_id": other.Source.AssetID}, true)),
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			readID, _ = lastTool(r)["read_id"].(string)
			return scriptedResult(r, imageCall("replace", doc, "3", materialArgs{"op": "put_image_material", "entries": []any{materialArgs{
				"intent": "replace", "entry_id": current.EntryID, "candidate_read_id": readID,
			}}}))
		},
		imageTurn(materialReadCall("show", doc, materialArgs{"entry_id": current.EntryID}, true)),
		imageTurn(imageCall("clear", doc, "4", materialArgs{"op": "put_image_material", "entries": []any{materialArgs{
			"intent": "replace", "entry_id": current.EntryID, "description": "",
		}}})),
		imageTurn(materialReadCall("check", doc, materialArgs{"entry_id": current.EntryID}, true)),
	}}
	materialScript(t, f, c, doc, "", []creativeimagedoc.MaterialChoice{current}, s)
	if imageRevision(t, f, doc) != 5 || readID == "" || len(materialImages(s.request(9))) != 0 {
		for j := 2; j <= 9; j++ {
			t.Log(j, lastTool(s.request(j)))
		}
		t.Fatal("failed to adopt candidate")
	}
	if lastTool(s.request(4))["materials"].(map[string]any)["status"] != "current" {
		t.Fatal("source lookup failed")
	}
	raw, _ := json.Marshal(lastTool(s.request(5)))
	if !payloadContainsLibrary(readImageDocTool, "", string(raw)) {
		t.Fatal("lost library origin on projection")
	}
	for _, n := range []int{7, 9} {
		got := lastTool(s.request(n))["materials"].(map[string]any)["entries"].([]any)[0].(map[string]any)
		if got["content_revision_id"] != other.RevisionID || got["name"] != current.Name ||
			n == 7 && got["description"] != current.Description || n == 9 && got["description"] != nil {
			t.Fatal("unexpected replacement", got)
		}
	}
	_, next := materialRun(t, f, f.conversation(f.alice, f.canvasID), doc, "5", nil,
		materialReadCall("init", doc, materialArgs{"entry_id": current.EntryID}, false),
		imageCall("old", doc, "5", materialArgs{"op": "put_image_material", "entries": []any{materialArgs{
			"intent": "add", "candidate_read_id": readID,
		}}}))
	if imageRevision(t, f, doc) != 5 || lastTool(next.request(3))["success"] != false {
		t.Fatal("reused read from a different run")
	}
}

func TestMaterialLargeSelectionAndBoundedRead(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, false)
	choice := frozenImages(t, f)[0]
	choices := make([]creativeimagedoc.MaterialChoice, creativeimagedoc.MaxMaterials)
	for i := range choices {
		choices[i] = choice
		choices[i].EntryID = uuid.NewString()
		choices[i].Name = strings.Repeat("剑", 200)
	}
	target := choices[len(choices)-1].EntryID
	run, s := materialRun(t, f, c, doc, "", choices,
		materialReadCall("start", doc, materialArgs{}, false),
		imageCall("store", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true}),
		materialReadCall("search", doc, materialArgs{"query": "剑"}, false),
		materialReadCall("item", doc, materialArgs{"entry_id": target}, false))
	receipt := lastTool(s.request(3))
	if receipt["entry_count"] != float64(len(choices)) || receipt["written_revision"] != "3" || len(receipt["action_ids"].([]any)) != 1 {
		t.Fatal("incomplete bulk receipt", receipt)
	}
	page := lastTool(s.request(4))["materials"].(map[string]any)
	if page["total"] != float64(len(choices)) || page["has_more"] != true || page["next_cursor"] == nil || len(page["entries"].([]any)) > 48 {
		t.Fatal("missing bounded continuation")
	}
	detail := lastTool(s.request(5))["materials"].(map[string]any)["entries"].([]any)[0].(map[string]any)
	if detail["entry_id"] != target || detail["name"] != choices[0].Name || len(materialImages(s.request(5))) != 0 ||
		f.count("creative_image_actions", "run_id=$1", run.ID) != 1 || imageRevision(t, f, doc) != 3 {
		t.Fatal("missing last entry or split transaction")
	}
}

// Use the same document for both writers. Retain actual applied pixels and
// entry ids, rather than inferring a successful handoff from the tool text.
func TestMaterialCrossWriterHandoff(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	x, c := newSyntheticImage(t, t.TempDir())
	f, doc := x.fixture, x.doc
	ctx := creativeimagedoc.WithReader(t.Context(), "composite-v1")
	keep := func(base string, choices []creativeimagedoc.MaterialChoice) {
		entries := []materialArgs{}
		for _, v := range choices {
			entries = append(entries, materialArgs{"intent": "add", "entry_id": v.EntryID, "name": v.Name, "description": v.Description,
				"content_revision_id": v.RevisionID, "source": v.Source})
		}
		op := materialArgs{"op": "put_image_material", "entries": entries}
		if base != "" {
			op["base_document_revision"] = base
		}
		f.writeScene(creativedocument.Photographer, doc, []string{creativeimagedoc.MaterialUnit}, op)
	}
	initial, requested, extra := frozenImages(t, f), frozenImages(t, f), frozenImages(t, f)[:1]
	keep("4", initial)
	run, s := materialRun(t, f, c, doc, "5", requested,
		materialReadCall("lookup", doc, materialArgs{"query": "剑柄细节"}, false),
		imageCall("retain", doc, "5", materialArgs{"op": "put_image_material", "use_selected": true}))
	got := lastTool(s.request(2))["materials"].(map[string]any)
	if got["total"] != float64(1) || got["entries"].([]any)[0].(map[string]any)["entry_id"] != initial[3].EntryID ||
		lastTool(s.request(3))["written_revision"] != "6" {
		t.Fatal("failed to pick up the manual batch")
	}
	keep("", extra)
	changed := append([]byte(nil), x.pixels...)
	changed[32] ^= 255
	x.writePixels(t, changed)
	read := func() (string, creativeimagedoc.Materials) {
		t.Helper()
		raw, err := creativedocument.Read(ctx, f.alice, doc)
		checkLive(t, err)
		var view struct {
			Image struct {
				Layers      []creativeimagedoc.Layer
				Composition struct{ Materials creativeimagedoc.Materials }
			}
		}
		checkLive(t, json.Unmarshal(raw, &view))
		return view.Image.Layers[0].Root, view.Image.Composition.Materials
	}
	before, start := read()
	if len(start) != 9 || before == "" {
		t.Fatal("invalid handoff")
	}
	for _, action := range []string{"revert", "reapply"} {
		plan, err := creativeimagedoc.RunChanges(ctx, f.alice, doc, run.ID, "", "", "")
		checkLive(t, err)
		if len(plan.Entries) != 1 || plan.Entries[0].Blocked != nil {
			t.Fatal(plan.Entries)
		}
		request := command(t, materialArgs{"document_id": doc, "run_id": run.ID, "action": action, "scope": "entries",
			"at_revision": plan.Current, "event_seq": plan.Seq, "plan_id": plan.PlanID, "keys": []string{plan.Entries[0].Key}})
		for range 2 {
			_, err = creativeimagedoc.DecideRun(ctx, f.alice, request)
			checkLive(t, err)
		}
		root, items := read()
		if root != before || items[extra[0].EntryID].RevisionID != extra[0].RevisionID {
			t.Fatal("lost manual changes")
		}
		for _, v := range initial {
			if items[v.EntryID].RevisionID != v.RevisionID {
				t.Fatal("lost prior batch")
			}
		}
		for _, v := range requested {
			_, ok := items[v.EntryID]
			if ok != (action == "reapply") {
				t.Fatal("partial batch", action)
			}
		}
	}
	if imageRevision(t, f, doc) != 10 {
		t.Fatal("decision replay changed revision")
	}
	f.writeScene(creativedocument.Photographer, doc, []string{creativeimagedoc.MaterialUnit},
		materialArgs{"op": "put_image_material", "entries": []any{materialArgs{"intent": "replace", "entry_id": requested[2].EntryID, "name": "手修"}}})
	plan, err := creativeimagedoc.RunChanges(ctx, f.alice, doc, run.ID, "", "", "")
	checkLive(t, err)
	root, items := read()
	if len(plan.Entries) != 1 || plan.Entries[0].Blocked == nil || plan.UndoAll != nil || len(items) != 9 || root != before {
		t.Fatal("manual change must protect the entire batch", plan.Entries)
	}
}

func TestMaterialDifferentSelectionAfterRevert(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, true)
	ctx := creativeimagedoc.WithReader(t.Context(), "composite-v1")
	first, second := frozenImages(t, f), frozenImages(t, f)
	for i := range second {
		second[i].Name = "护甲"
	}

	r, s := materialRun(t, f, c, doc, "", first, materialReadCall("a", doc, materialArgs{}, false), imageCall("b", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true}))
	if lastTool(s.request(3))["written_revision"] != "3" {
		t.Fatal(lastTool(s.request(3)))
	}
	plan, err := creativeimagedoc.RunChanges(ctx, f.alice, doc, r.ID, "", "", "")
	checkLive(t, err)
	_, err = creativeimagedoc.DecideRun(ctx, f.alice, command(t, materialArgs{"document_id": doc, "run_id": r.ID, "action": "revert", "scope": "entries", "at_revision": plan.Current, "event_seq": plan.Seq, "plan_id": plan.PlanID, "keys": []string{plan.Entries[0].Key}}))
	checkLive(t, err)
	next := f.conversation(f.alice, f.canvasID)
	_, s = materialRun(t, f, next, doc, "4", second, materialReadCall("c", doc, materialArgs{}, false), imageCall("d", doc, "4", materialArgs{"op": "put_image_material", "use_selected": true}))
	if lastTool(s.request(3))["written_revision"] != "5" {
		t.Fatal(lastTool(s.request(3)))
	}
	for i := range first {
		first[i].EntryID = uuid.NewString()
	}
	_, s = materialRun(t, f, f.conversation(f.alice, f.canvasID), doc, "5", first, materialReadCall("e", doc, materialArgs{}, false), imageCall("f", doc, "5", materialArgs{"op": "put_image_material", "use_selected": true}))
	if lastTool(s.request(3))["success"] != false || imageRevision(t, f, doc) != 5 {
		t.Fatal("same vetoed inputs must not be reapplied")
	}
	entries := []materialArgs{}
	for n, item := range first {
		entries = append(entries, materialArgs{"selection_index": n + 1, "intent": "add", "name": " " + item.Name + " "})
	}
	_, s = materialRun(t, f, f.conversation(f.alice, f.canvasID), doc, "5", first, materialReadCall("g", doc, materialArgs{}, false), imageCall("h", doc, "5", materialArgs{"op": "put_image_material", "entries": entries}))
	if lastTool(s.request(3))["success"] != false || imageRevision(t, f, doc) != 5 {
		t.Fatal("whitespace changed the vetoed action")
	}
}

func TestMaterialSampledStroke(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	for _, sample := range []bool{true, false} {
		x, c := newSyntheticImage(t, t.TempDir())
		f, doc := x.fixture, x.doc
		ctx := creativeimagedoc.WithReader(t.Context(), "composite-v1")
		items := frozenImages(t, f)
		r, s := materialRun(t, f, c, doc, "", items, materialReadCall("a", doc, materialArgs{}, false), imageCall("b", doc, "4", materialArgs{"op": "put_image_material", "use_selected": true}))
		if lastTool(s.request(3))["written_revision"] != "5" {
			t.Fatal(lastTool(s.request(3)))
		}
		collectAnother := func() {
			extra := frozenImages(t, f)[0]
			f.writeScene(creativedocument.Photographer, doc, []string{creativeimagedoc.MaterialUnit}, materialArgs{"op": "put_image_material", "entries": []any{materialArgs{"intent": "add", "entry_id": extra.EntryID, "name": extra.Name, "content_revision_id": extra.RevisionID, "source": extra.Source}}})
		}
		dest := command(t, materialArgs{})
		arg := materialArgs{"kind": "evidence", "document_id": doc, "revision": "5", "layer_id": imageHintLayer, "face": "image", "target_operation_id": dest.OperationID, "upload_id": "cov_a8100ae6aa1940d0b663bb31cd466142ebbdbd5187131b92d93818987832eb89", "session_id": "testing", "read_revision": "5", "coverage": []byte{255}}
		if sample {
			arg["sample_revision"] = "5"
			// Directory-only events on both sides of evidence staging.
			collectAnother()
		}
		rec, err := creativeimagedoc.CreateEditInput(ctx, f.alice, command(t, arg))
		checkLive(t, err)
		var reply struct {
			ID string `json:"input_id"`
		}
		checkLive(t, json.Unmarshal(rec.Outcome.Response, &reply))
		dst := command(t, materialArgs{"document_id": doc, "revision": "5", "layer_id": imageHintLayer, "face": "image", "evidence_id": reply.ID})
		dst.OperationID = dest.OperationID
		if sample {
			collectAnother()
		}
		_, err = creativeimagedoc.ProtectStroke(ctx, f.alice, dst)
		checkLive(t, err)
		plan, err := creativeimagedoc.RunChanges(ctx, f.alice, doc, r.ID, "", "", "")
		checkLive(t, err)
		if plan.UndoAll == nil || plan.Entries[0].Blocked != nil {
			t.Fatal("sampled colour blocked a directory-only action", sample, plan.Entries)
		}
		_, err = creativeimagedoc.DecideRun(ctx, f.alice, command(t, materialArgs{"document_id": doc, "run_id": r.ID, "action": "revert", "scope": "entries", "at_revision": plan.Current, "event_seq": plan.Seq, "plan_id": plan.PlanID, "keys": []string{plan.Entries[0].Key}}))
		checkLive(t, err)
	}
}
func TestMaterialRenameAfterBrush(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	x, c := newSyntheticImage(t, t.TempDir())
	f, doc := x.fixture, x.doc
	items := frozenImages(t, f)
	write := imageCall("rename", doc, "5", materialArgs{"op": "put_image_material", "entries": []any{materialArgs{"intent": "replace", "entry_id": items[0].EntryID, "name": "战损版"}}})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(materialReadCall("dir", doc, materialArgs{}, false)),
		imageTurn(imageCall("keep", doc, "4", materialArgs{"op": "put_image_material", "use_selected": true})),
		imageTurn(materialReadCall("check", doc, materialArgs{"entry_id": items[0].EntryID}, false)),
		func(pr llmgateway.ProviderRequest) llmgateway.Result {
			changed := append([]byte(nil), x.pixels...)
			changed[32] ^= 255
			x.writePixels(t, changed)
			return imageTurn(write)(pr)
		},
	}}
	materialScript(t, f, c, doc, "", items, s)
	if lastTool(s.request(5))["written_revision"] != "7" {
		t.Fatal(lastTool(s.request(5)))
	}
}

func TestMaterialRetirePreview(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	for _, replace := range []bool{true, false} {
		f, c, doc, _ := setupImageHint(t, true)
		choices := frozenImages(t, f)[:1]
		materialRun(t, f, c, doc, "", choices, materialReadCall("rd", doc, materialArgs{}, false), imageCall("keep", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true}))
		if _, err := f.db.Exec("DELETE FROM creative_assets WHERE account_id=$1 AND id=$2", f.alice.AccountID(), choices[0].Source.AssetID); err != nil {
			t.Fatal(err)
		}
		action := materialArgs{"op": "remove_image_material", "entry_id": choices[0].EntryID}
		if replace {
			action = materialArgs{"op": "put_image_material", "entries": []any{materialArgs{"intent": "replace", "entry_id": choices[0].EntryID, "selection_index": 1}}}
		}
		_, s := materialRun(t, f, f.conversation(f.alice, f.canvasID), doc, "3", frozenImages(t, f)[:1],
			materialReadCall("pre", doc, materialArgs{"entry_id": choices[0].EntryID}, true),
			imageCall("change", doc, "3", action), materialReadCall("post", doc, materialArgs{}, false))
		if len(materialImages(s.request(2))) != 1 || lastTool(s.request(3))["written_revision"] != "4" || len(materialImages(s.request(3))) != 0 || len(materialImages(s.request(4))) != 0 {
			t.Fatal("wrong preview lifetime", replace, lastTool(s.request(3)), materialImages(s.request(4)))
		}
	}
}

func TestMaterialPlaceFromDetail(t *testing.T) {
	t.Run("placed", func(t *testing.T) { testMaterialPlacement(t, false) })
	t.Run("retired", func(t *testing.T) { testMaterialPlacement(t, true) })
}

func testMaterialPlacement(t *testing.T, retired bool) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	ctx := creativeimagedoc.WithReader(t.Context(), "composite-v1")
	items := frozenImages(t, f)
	materialRun(t, f, c, doc, "", items, materialReadCall("aa", doc, materialArgs{}, false), imageCall("bb", doc, "2", materialArgs{"op": "put_image_material", "use_selected": true}))
	next := f.conversation(f.alice, f.canvasID)
	place := materialArgs{"op": "place", "content_revision_id": items[0].RevisionID}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(sceneCall("layer", readImageDocTool, materialArgs{"document_id": doc})),
		imageTurn(materialReadCall("sum", doc, materialArgs{}, false)),
		imageTurn(imageCall("unknown", doc, "3", place)),
		imageTurn(materialReadCall("cc", doc, materialArgs{"entry_id": items[0].EntryID}, false)),
		imageTurn(imageCall("dd", doc, "3", place)),
	}}
	f.vendor.script = (*localScript)(s).answer
	p := imageHintPayload(next, doc)
	hint := p["image_context"].(map[string]any)
	hint["materials_version"] = 1
	hint["revision"] = "3"
	hint["materials_revision"] = "3"
	rec, err := f.service.CreateRun(ctx, f.alice, command(t, p))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	run = f.resume(run.ID)
	if run.State != RunWaitingClient || len(s.seen) != 5 || lastTool(s.request(4))["success"] != false {
		t.Fatal(run.State, len(s.seen))
	}
	j, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: "editor", Kinds: []string{editImageDocTool}, Render: "composite-v1"})
	checkLive(t, err)
	if j == nil {
		t.Fatal("missing placement job")
	}
	var in struct {
		Operations []struct {
			Output string `json:"output_id"`
			Entry  string `json:"material_entry"`
		}
	}
	checkLive(t, json.Unmarshal(j.Input, &in))
	if len(in.Operations) != 1 || in.Operations[0].Entry != items[0].EntryID {
		t.Fatal("unbound placement")
	}
	bounds := creativeimagedoc.Bounds{Width: 800, Height: 600}
	root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: bounds})
	checkLive(t, err)
	layer := creativeimagedoc.Layer{ID: in.Operations[0].Output, Kind: "pixel", Name: "置入", Order: 1, Visible: true, Color: "none", Blend: "normal", Fill: 1, Opacity: 1, X: 560, Y: 240, Bounds: bounds, Root: root}
	raw, err := json.Marshal(materialArgs{"operations": []any{materialArgs{"op": "add_layers", "layers": []any{layer}}}})
	checkLive(t, err)
	if retired {
		f.writeScene(creativedocument.Photographer, doc, []string{creativeimagedoc.MaterialUnit}, materialArgs{"op": "remove_image_material", "entry_id": items[0].EntryID})
	}
	result, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, j.ID, pageAnswer(j, "editor", string(raw)))
	if retired {
		if err != nil || result.State != "failed" || imageRevision(t, f, doc) != 4 {
			t.Fatal("adopted a retired image from another same-pixel entry", err, result.State)
		}
		return
	}
	if err != nil || result.State != taskSucceeded || imageRevision(t, f, doc) != 4 {
		t.Fatal(err, result.State, string(result.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatal(got.State, got.ErrorCode)
	}
}

func TestMaterialCheckpointCompatibility(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	checkLive(t, err)
	h := &runtimeHandler{service: f.service, held: claim{Model: model}, materialTools: true, previousMaterialSchema: true}
	old, err := registryDigest(h)
	checkLive(t, err)
	h.previousMaterialSchema = false
	cp, err := newRunCheckpoint(h)
	checkLive(t, err)
	if cp.registryDigest == old {
		t.Fatal("material tool revision did not change")
	}
	if err = cp.matchOlderRegistry(old); err != nil || !h.previousMaterialSchema || h.preSelectionSchemas {
		t.Fatal("lost D1 checkpoint compatibility", err)
	}
}
