package creativecontent_test

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func sampleAssemblyJSON() json.RawMessage {
	return json.RawMessage(`{
		"mount": "floor",
		"bounds": {"min": [-0.5, 0, -0.5], "max": [0.5, 1.6, 0.5]},
		"content_hash": "sha256-1111111111111111111111111111111111111111111111111111111111111111",
		"objects": [
			{
				"local_id": "o_0",
				"parent_local_id": null,
				"kind": "model_instance",
				"name": "落地灯架",
				"order": 0,
				"transform": {"position": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
				"visible": true,
				"locked": false,
				"model": {"content_revision_id": "ccrv_model1"},
				"material_slots": {"brass": {"preset": "principled@1", "params": {}, "maps": {"base_color": {"content_revision_id": "ccrv_tex1"}}}}
			},
			{
				"local_id": "o_1",
				"parent_local_id": "o_0",
				"kind": "light",
				"name": "暖光灯泡",
				"order": 0,
				"transform": {"position": [0, 1.5, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
				"visible": true,
				"locked": false,
				"light": {"type": "point", "color": "#ffd8a8", "intensity": 45}
			},
			{
				"local_id": "o_2",
				"parent_local_id": null,
				"kind": "camera",
				"name": "主镜",
				"order": 1,
				"transform": {"position": [0, 1.2, 3], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1]},
				"visible": true,
				"locked": false,
				"camera": {"focal_mm": 50, "focus_local_id": "o_0"}
			}
		],
		"source": {"document_id": "cwdoc_src", "revision": "12", "root_count": 2}
	}`)
}

func assemblyDraft() creativecontent.Draft {
	return creativecontent.Draft{
		Kind:    creativecontent.AssemblyKind,
		Payload: creativecontent.Payload{Assembly: sampleAssemblyJSON()},
	}
}

func TestAssemblyGenericWritersRejectRestrictedPayload(t *testing.T) {
	ctx := t.Context()
	var tx store.TxAccountScope
	retain := func(creativecontent.Revision) error {
		t.Fatal("invalid write reached retain")
		return nil
	}
	objects := []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: "blob"}}
	asm := assemblyDraft()
	text := textDraft("正文")
	text.Payload.Assembly = asm.Payload.Assembly
	image := creativecontent.Draft{Kind: "image", Payload: creativecontent.Payload{Assembly: asm.Payload.Assembly}}
	scene := creativecontent.Draft{Kind: "scene", Payload: creativecontent.Payload{Scene: json.RawMessage(`{}`), Assembly: asm.Payload.Assembly}}
	mixed := assemblyDraft()
	mixed.Payload.Body = text.Payload.Body
	oversize := creativecontent.Draft{
		Kind:    creativecontent.AssemblyKind,
		Payload: creativecontent.Payload{Assembly: json.RawMessage(`{"x":"` + strings.Repeat("a", creativecontent.MaxAssemblyPayloadBytes) + `"}`)},
	}

	for _, tc := range []struct {
		name string
		call func() error
	}{
		{"public validation assembly", func() error { return creativecontent.Validate(asm) }},
		{"public validation text with assembly", func() error { return creativecontent.Validate(text) }},
		{"generic write assembly", func() error {
			_, err := creativecontent.WriteAndRetain(ctx, tx, asm, "existing", nil, retain)
			return err
		}},
		{"media write assembly", func() error {
			_, err := creativecontent.WriteMediaAndRetain(ctx, tx, asm, objects, retain)
			return err
		}},
		{"document write assembly", func() error {
			_, err := creativecontent.WriteDocumentAndRetain(ctx, tx, asm, retain)
			return err
		}},
		{"document write scene with assembly", func() error {
			_, err := creativecontent.WriteDocumentAndRetain(ctx, tx, scene, retain)
			return err
		}},
		{"assembly write with text", func() error {
			_, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, mixed, objects, retain)
			return err
		}},
		{"assembly write wrong kind", func() error {
			_, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, image, objects, retain)
			return err
		}},
		{"assembly write oversize", func() error {
			_, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, oversize, objects, retain)
			return err
		}},
		{"assembly write without thumbnail", func() error {
			_, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, asm, nil, retain)
			return err
		}},
		{"assembly write wrong role", func() error {
			_, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, asm, []creativecontent.ObjectBinding{{Role: "original", BlobID: "blob"}}, retain)
			return err
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.call(); !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("want validation failure, got %v", err)
			}
		})
	}
}

func TestAssemblyPreviewBriefFactsAndRefs(t *testing.T) {
	rev := creativecontent.Revision{
		ID:      "ccrv_asm",
		Kind:    creativecontent.AssemblyKind,
		Payload: creativecontent.Payload{Assembly: sampleAssemblyJSON()},
	}
	briefFull, ok := creativecontent.AssemblyBriefOf(rev.Payload)
	if !ok {
		t.Fatal("AssemblyBriefOf(full) returned false")
	}
	if briefFull.ObjectCount != 3 || briefFull.ModelCount != 1 || !briefFull.HasLights || !briefFull.HasCameras || briefFull.HasVolumes {
		t.Fatalf("unexpected full brief: %+v", briefFull)
	}
	if briefFull.SizeM != [3]float64{1, 1.6, 1} {
		t.Fatalf("unexpected size_m: %+v", briefFull.SizeM)
	}

	preview := creativecontent.Preview(rev)
	if !preview.Truncated {
		t.Fatal("Preview(assembly) must mark Truncated=true")
	}
	if strings.Contains(string(preview.Payload.Assembly), `"objects"`) {
		t.Fatalf("Preview(assembly) leaked objects: %s", preview.Payload.Assembly)
	}
	briefPreview, ok := creativecontent.AssemblyBriefOf(preview.Payload)
	if !ok || briefPreview.ObjectCount != 3 || briefPreview.ModelCount != 1 || !briefPreview.HasLights || !briefPreview.HasCameras {
		t.Fatalf("AssemblyBriefOf(preview) mismatch: ok=%v %+v", ok, briefPreview)
	}

	facts, ok := creativecontent.AssemblyFactsOf(rev.Payload)
	if !ok || len(facts.Objects) != 3 || facts.Objects[0].ModelRevisionID != "ccrv_model1" || facts.Objects[1].LightType != "point" {
		t.Fatalf("AssemblyFactsOf mismatch: ok=%v %+v", ok, facts)
	}
	if got := creativecontent.AssemblyModelRevisionIDs(rev.Payload); !slices.Equal(got, []string{"ccrv_model1"}) {
		t.Fatalf("AssemblyModelRevisionIDs = %v", got)
	}
	if got := creativecontent.AssemblyTextureRevisionIDs(rev.Payload); !slices.Equal(got, []string{"ccrv_tex1"}) {
		t.Fatalf("AssemblyTextureRevisionIDs = %v", got)
	}
}

func TestAssemblyWriteHoldRefsAndModelSummaries(t *testing.T) {
	db, a, _ := setup(t)
	if _, err := db.Exec(`
INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at) VALUES
 ('asm-thumb','content-a','local','asm-thumb','v1','sha256-'||repeat('1',64),50,'image/png',256,256,'ready',clock_timestamp()),
 ('asm-small','content-a','local','asm-small','v1','sha256-'||repeat('2',64),50,'image/png',128,128,'ready',clock_timestamp()),
 ('asm-glb','content-a','local','asm-glb','v1','sha256-'||repeat('3',64),500,'model/gltf-binary',NULL,NULL,'ready',clock_timestamp()),
 ('asm-tex','content-a','local','asm-tex','v1','sha256-'||repeat('4',64),50,'image/png',512,512,'ready',clock_timestamp())`); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()

	var modelRev, texRev, asmRev creativecontent.Revision
	err := a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		modelPayload := json.RawMessage(`{"format":"glb","name_hint":"桌腿","manifest":{"bounds":{"min":[0,0,0],"max":[1,1,1]},"triangles":12,"slots":[{"id":"oak"}],"parts":[],"anchors":[]},"generator":{"language":"three_js","mount":"floor","code":"secret code","params_schema":{},"params":{}}}`)
		modelRev, err = creativecontent.WriteModelAndRetain(ctx, tx, creativecontent.Draft{
			Kind: "model", Payload: creativecontent.Payload{Model: modelPayload},
		}, "", []creativecontent.ObjectBinding{
			{Role: "original", BlobID: "asm-glb"},
			{Role: "thumbnail", BlobID: "asm-thumb"},
		}, func(r creativecontent.Revision) error { return asset(ctx, tx, r) })
		if err != nil {
			return err
		}
		texRev, err = creativecontent.WriteMediaAndRetain(ctx, tx, creativecontent.Draft{Kind: "image"},
			[]creativecontent.ObjectBinding{{Role: "original", BlobID: "asm-tex"}},
			func(r creativecontent.Revision) error { return asset(ctx, tx, r) })
		if err != nil {
			return err
		}
		// Reject wrong thumbnail dimensions.
		if _, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, assemblyDraft(),
			[]creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: "asm-small"}},
			func(r creativecontent.Revision) error { return asset(ctx, tx, r) }); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("small thumbnail accepted: %v", err)
		}
		asmRev, err = creativecontent.WriteAssemblyAndRetain(ctx, tx, assemblyDraft(),
			[]creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: "asm-thumb"}},
			func(r creativecontent.Revision) error {
				if err := creativecontent.HoldAssemblyRefs(ctx, tx, r.ID, []string{modelRev.ID, modelRev.ID}, []string{texRev.ID, texRev.ID}); err != nil {
					return err
				}
				return asset(ctx, tx, r)
			})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// Verify both assembly_model and texture rows exist in creative_content_revision_refs.
	var modelRefCount, texRefCount int
	if err := db.QueryRow(`SELECT count(*) FROM creative_content_revision_refs WHERE holder_revision_id=$1 AND role='assembly_model'`, asmRev.ID).Scan(&modelRefCount); err != nil || modelRefCount != 1 {
		t.Fatalf("assembly_model ref count = %d, err = %v", modelRefCount, err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM creative_content_revision_refs WHERE holder_revision_id=$1 AND role='texture'`, asmRev.ID).Scan(&texRefCount); err != nil || texRefCount != 1 {
		t.Fatalf("texture ref count = %d, err = %v", texRefCount, err)
	}

	// Verify ReadModelSummaries strips generator.code and returns usable:false for missing revisions.
	err = a.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		summaries, err := creativecontent.ReadModelSummaries(ctx, tx, []string{modelRev.ID, "ccrv_missing"})
		if err != nil {
			return err
		}
		got := summaries[modelRev.ID]
		if !got.Usable || got.ContentID != modelRev.ContentID || got.NameHint == nil || *got.NameHint != "桌腿" {
			t.Fatalf("unexpected model summary: %+v", got)
		}
		if strings.Contains(string(got.Generator), "secret code") || strings.Contains(string(got.Generator), `"code"`) {
			t.Fatalf("ReadModelSummaries leaked generator.code: %s", got.Generator)
		}
		rawMissing, err := json.Marshal(summaries["ccrv_missing"])
		if err != nil {
			return err
		}
		if summaries["ccrv_missing"].Usable || !strings.Contains(string(rawMissing), `"manifest":null`) || !strings.Contains(string(rawMissing), `"generator":null`) {
			t.Fatalf("unexpected missing summary JSON: %s", rawMissing)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
