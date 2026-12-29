package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type pngTestImageReader struct{ raw []byte }

func (r pngTestImageReader) AgentImage(_ context.Context, _ store.AccountScope, id string, _ int64) (*llmgateway.ImageInput, error) {
	return &llmgateway.ImageInput{
		RevisionID: id,
		Digest:     "sha256-" + strings.Repeat("a", 64),
		MIME:       "image/png",
		ByteSize:   int64(len(r.raw)),
		Open:       func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(r.raw)), nil },
	}, nil
}

func (f *fixture) assemblyAsset(scope store.AccountScope, title string, objectCount int) (assetID, revID, texRevID string) {
	f.t.Helper()
	ctx := f.t.Context()
	thumbBlob := "ccbl_" + uuid.NewString()
	texBlob := "ccbl_" + uuid.NewString()
	if _, err := f.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at) VALUES
 ($1,$3,'local','blobs/'||$1,'v1','sha256-'||repeat('a',64),100,'image/png',256,256,'ready',clock_timestamp()),
 ($2,$3,'local','blobs/'||$2,'v1','sha256-'||repeat('b',64),120,'image/png',512,512,'ready',clock_timestamp())`,
		thumbBlob, texBlob, scope.AccountID()); err != nil {
		f.t.Fatal(err)
	}
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
			return err
		}
		var texAssetID string
		texRev, err := creativecontent.WriteMediaAndRetain(ctx, tx, creativecontent.Draft{Kind: "image"},
			[]creativecontent.ObjectBinding{{Role: "original", BlobID: texBlob}},
			func(r creativecontent.Revision) error {
				res, err := creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "内部贴图"})
				texAssetID = res.ID
				return err
			})
		if err != nil {
			return err
		}
		texRevID = texRev.ID

		objs := make([]map[string]any, 0, objectCount)
		objs = append(objs, map[string]any{
			"local_id": "o_0", "parent_local_id": nil, "kind": "primitive", "name": "带图方块", "order": 0,
			"transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
			"visible":   true, "locked": false,
			"primitive": map[string]any{"builtin": "box@1"},
			"material_slots": map[string]any{
				"main": map[string]any{
					"preset": "principled@1", "params": map[string]any{},
					"maps": map[string]any{"base_color": map[string]any{"content_revision_id": texRevID}},
				},
			},
		})
		for i := 1; i < objectCount; i++ {
			objs = append(objs, map[string]any{
				"local_id": fmt.Sprintf("o_%d", i), "parent_local_id": nil, "kind": "light", "name": fmt.Sprintf("灯具部件_%03d", i), "order": i,
				"transform": map[string]any{"position": []float64{float64(i) * 0.1, 1.5, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
				"visible":   true, "locked": false,
				"light": map[string]any{"type": "point", "color": "#ffd8a8", "intensity": 20},
			})
		}
		rawPayload, err := json.Marshal(map[string]any{
			"mount":        "floor",
			"bounds":       map[string]any{"min": [3]float64{-0.5, 0, -0.5}, "max": [3]float64{0.5, 1.6, 0.5}},
			"content_hash": "sha256-" + strings.Repeat("c", 64),
			"objects":      objs,
		})
		if err != nil {
			return err
		}
		_, err = creativecontent.WriteAssemblyAndRetain(ctx, tx, creativecontent.Draft{
			Kind: creativecontent.AssemblyKind, Payload: creativecontent.Payload{Assembly: rawPayload},
		}, []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: thumbBlob}}, func(r creativecontent.Revision) error {
			if err := creativecontent.HoldAssemblyRefs(ctx, tx, r.ID, nil, []string{texRevID}); err != nil {
				return err
			}
			res, err := creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: title, Description: "组合描述"})
			assetID, revID = res.ID, r.ID
			return err
		})
		if err != nil {
			return err
		}
		// Remove the texture's own asset row so ONLY the assembly holds texRevID!
		_, err = tx.Delete(ctx, "creative_assets", "id=$2", texAssetID)
		return err
	}); err != nil {
		f.t.Fatal(err)
	}
	return assetID, revID, texRevID
}

func TestAssemblyToolsThumbnaillessAndBudgetTrim(t *testing.T) {
	search := assetToolInfo(searchAssetsTool)
	js, err := search.ToJSONSchema()
	if err != nil {
		t.Fatal(err)
	}
	kind, err := json.Marshal(js.Properties.Value("kind"))
	if err != nil || !strings.Contains(string(kind), `"assembly"`) || !strings.Contains(search.Desc, "kind:assembly") {
		t.Fatalf("search_assets missing assembly: %s %v", kind, err)
	}
	editInfo, err := (&sceneTool{name: editSceneTool}).Info(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	editJS, err := editInfo.ToJSONSchema()
	if err != nil {
		t.Fatal(err)
	}
	rawEdit, _ := json.Marshal(editJS)
	for _, wantKey := range []string{`"place_assembly"`, `"assembly_revision_id"`, `"parent_id"`, `"transform"`, `"yaw_deg"`, `"look_at"`} {
		if !strings.Contains(string(rawEdit), wantKey) {
			t.Fatalf("sceneEditOperation missing %s: %s", wantKey, rawEdit)
		}
	}

	// withoutThumbnail keeps assembly body and sets thumbnail_omitted.
	facts, ok := creativecontent.AssemblyFactsOf(creativecontent.Payload{
		Assembly: json.RawMessage(`{"mount":"floor","bounds":{"min":[0,0,0],"max":[1,1,1]},"content_hash":"sha256-` + strings.Repeat("d", 64) + `","objects":[{"local_id":"o_0","parent_local_id":null,"kind":"light","name":"主灯","order":0,"transform":{"position":[0,1,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"light":{"type":"point"}}]}`),
	})
	if !ok {
		t.Fatal("AssemblyFactsOf failed")
	}
	msg, err := referenceMessage("ccrv_asm", reference{assembly: &facts, image: "ccrv_asm"})
	if err != nil {
		t.Fatal(err)
	}
	omitImage(msg)
	if messageImageID(msg) != "" || !strings.Contains(msg.Content, `"assembly":`) || !strings.Contains(msg.Content, `"thumbnail_omitted":"context_limit"`) {
		t.Fatalf("assembly reference after omitImage: %s", msg.Content)
	}

	// fitAssemblyFacts trims trailing objects and sets omitted when exceeding limit.
	many := facts
	for i := 1; i < 60; i++ {
		many.Objects = append(many.Objects, creativecontent.AssemblyObjectFact{LocalID: fmt.Sprintf("o_%d", i), Kind: "light", Name: fmt.Sprintf("组件_%03d", i)})
	}
	many.ObjectCount = len(many.Objects)
	res := map[string]any{"reference": "<<<ccrv_asm>>>", "content_revision_id": "ccrv_asm"}
	if err := fitAssemblyFacts(res, many, 1200); err != nil {
		t.Fatal(err)
	}
	trimmed := res["assembly"].(creativecontent.AssemblyFacts)
	if trimmed.Omitted <= 0 || len(trimmed.Objects)+trimmed.Omitted != 60 {
		t.Fatalf("fitAssemblyFacts did not trim cleanly: len=%d omitted=%d", len(trimmed.Objects), trimmed.Omitted)
	}
}

func TestAssemblyBuiltinAndExternalMCPFlow(t *testing.T) {
	f := setup(t)
	useModel(t, f, func(m *llmgateway.ModelConfig) { m.Capability.ImageInput = true })
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	f.service.SetImageReader(pngTestImageReader{raw: pngBuf.Bytes()})
	f.queue()
	ctx := t.Context()
	_, asmRev, texRev := f.assemblyAsset(f.alice, "复古落地灯", 3)
	_, bobAsmRev, _ := f.assemblyAsset(f.bob, "他人组合", 2)

	// 1) External MCP read-only search_assets & read_asset (with thumbnail, no external write tool).
	ext := f.external(true)
	found, err := ext.Call(ctx, f.principal("alice"), searchAssetsTool, json.RawMessage(`{"kind":"assembly","limit":10}`))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(found.Structured), asmRev) || strings.Contains(string(found.Structured), `"width"`) || strings.Contains(string(found.Structured), bobAsmRev) {
		t.Fatalf("external search_assets(assembly): %s", found.Structured)
	}
	readOut, err := ext.Call(ctx, f.principal("alice"), readAssetTool, json.RawMessage(fmt.Sprintf(`{"content_revision_id":%q,"offset":0,"limit":4096}`, asmRev)))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(readOut.Summary, "组合资产") || !strings.Contains(string(readOut.Structured), `"assembly"`) || len(readOut.Images) != 1 {
		t.Fatalf("external read_asset(assembly): summary=%q images=%d body=%s", readOut.Summary, len(readOut.Images), readOut.Structured)
	}
	// Cross-account read refused.
	if _, err := ext.Call(ctx, f.principal("alice"), readAssetTool, json.RawMessage(fmt.Sprintf(`{"content_revision_id":%q,"offset":0,"limit":4096}`, bobAsmRev))); err == nil {
		t.Fatal("cross-account external read_asset succeeded")
	}

	// 2) Built-in assistant full scripted run: search_assets -> read_asset (with thumbnail) ->
	// direct read_asset on un-asseted texture refused -> edit_scene(place_assembly) succeeds
	// (unlocking texture via textureReadableInTx) -> cross-account place_assembly refused.
	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, true)
	doc := f.sceneDocument()

	var placedResult, crossResult, texRefusal map[string]any
	var sawThumb bool
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("t1", searchAssetsTool, map[string]any{"kind": "assembly", "limit": 10}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("t2", readAssetTool, map[string]any{"content_revision_id": asmRev, "offset": 0, "limit": 4096}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			sawThumb, _ = hasImage(r)
			return scriptedResult(r, sceneCall("t3", readAssetTool, map[string]any{"content_revision_id": texRev, "offset": 0, "limit": 4096}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			texRefusal = lastTool(r)
			return scriptedResult(r, sceneCall("t4", editSceneTool, map[string]any{
				"document_id": doc, "based_on_revision": 1,
				"operations": []any{map[string]any{
					"op": "place_assembly", "assembly_revision_id": asmRev,
					"transform": map[string]any{"position": []float64{1, 0, 2}}, "yaw_deg": 45,
				}},
			}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			placedResult = lastTool(r)
			return scriptedResult(r, sceneCall("t5", editSceneTool, map[string]any{
				"document_id": doc, "based_on_revision": 2,
				"operations": []any{map[string]any{"op": "place_assembly", "assembly_revision_id": bobAsmRev}},
			}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			crossResult = lastTool(r)
			return scriptedResult(r)
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "把复古落地灯放到场景里"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run state = %s (%s)", got.State, got.ErrorCode)
	}
	if !sawThumb {
		t.Fatal("built-in read_asset(assembly) did not attach thumbnail image")
	}
	if texRefusal == nil || texRefusal["success"] != false {
		t.Fatalf("built-in read_asset leaked raw texture pixels via assembly holder: %+v", texRefusal)
	}
	if placedResult == nil || placedResult["root_object_id"] == nil || placedResult["written_revision"] != float64(2) {
		t.Fatalf("built-in edit_scene(place_assembly) unexpected result: %+v", placedResult)
	}
	if crossResult == nil || crossResult["success"] != false {
		t.Fatalf("cross-account place_assembly should have been refused: %+v", crossResult)
	}
}
