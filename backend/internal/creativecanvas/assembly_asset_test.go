package creativecanvas_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestAssemblyAssetIsRefusedOnTheCanvas(t *testing.T) {
	db, scope, _ := setup(t)
	ctx := t.Context()
	if _, err := db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at)
VALUES('canvas-asm-png',$1,'local','canvas-asm-png','v1','sha256-'||repeat('7',64),100,'image/png',256,256,'ready',clock_timestamp())`, scope.AccountID()); err != nil {
		t.Fatal(err)
	}
	var saved creativelibrary.AssetResult
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
			return err
		}
		if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
			return err
		}
		payload := json.RawMessage(`{"mount":"floor","bounds":{"min":[-0.5,0,-0.5],"max":[0.5,1,0.5]},"content_hash":"sha256-` + strings.Repeat("a", 64) + `","objects":[{"local_id":"o_0","parent_local_id":null,"kind":"light","name":"灯","order":0,"transform":{"position":[0,1,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"light":{"type":"point","color":"#ffffff","intensity":10}}]}`)
		draft := creativecontent.Draft{Kind: creativecontent.AssemblyKind, Payload: creativecontent.Payload{Assembly: payload}}
		_, err := creativecontent.WriteAssemblyAndRetain(ctx, tx, draft, []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: "canvas-asm-png"}}, func(r creativecontent.Revision) error {
			var err error
			saved, err = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "布光组合"})
			return err
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}

	p := project(t, scope)
	empty := "cwnode_" + uuid.NewString()
	graph(t, scope, p.CanvasID, creativecanvas.Action{Type: "add_node", NodeID: empty, TypeKey: "core.image"})
	before, err := creativecanvas.GetCanvas(ctx, scope, p.CanvasID)
	if err != nil {
		t.Fatal(err)
	}
	ref := creativelibrary.AssetReference{ID: saved.ID, Revision: saved.Revision, ContentRevisionID: saved.ContentRevisionID}
	for _, action := range []creativecanvas.Action{
		{Type: "add_node", NodeID: "cwnode_" + uuid.NewString(), TypeKey: "core.image", Asset: &ref},
		{Type: "fill_from_asset", NodeID: empty, Asset: &ref},
		{Type: "set_node_inputs", NodeID: empty, Inputs: []creativecanvas.InputSource{{Slot: "reference", Role: "reference", Ordinal: 0, ContentRevisionID: &saved.ContentRevisionID}}},
	} {
		input := creativecanvas.BatchInput{CanvasID: p.CanvasID, ExpectedTopologyRevision: before.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(before), Actions: []creativecanvas.Action{action}}
		_, err := creativecanvas.ApplyCommands(ctx, scope, command(t, input))
		if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(err.Error(), "组合资产只能放进 3D 场景") {
			t.Fatalf("%s: %v", action.Type, err)
		}
	}
	_, err = creativecanvas.SaveNodePrompt(ctx, scope, command(t, creativecanvas.SavePromptInput{
		CanvasID: p.CanvasID, NodeID: empty, ActionKey: "internal.image-generate",
		ExpectedTopologyRevision: before.TopologyRevision, ReadSet: creativecanvas.ReadSetFor(before),
		Parameters: json.RawMessage(`{}`),
		References: []creativecanvas.InputSource{{Slot: "reference", Role: "reference", Ordinal: 0, ContentRevisionID: &saved.ContentRevisionID}},
	}))
	if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(err.Error(), "组合资产只能放进 3D 场景") {
		t.Fatalf("SavePrompt with assembly reference: %v", err)
	}
	after, err := creativecanvas.GetCanvas(ctx, scope, p.CanvasID)
	if err != nil || after.TopologyRevision != before.TopologyRevision || len(after.Nodes) != 1 || after.Nodes[0].ContentRevisionID != nil || len(after.Inputs) != 0 {
		t.Fatalf("rejected commands changed the canvas: %+v, %v", after, err)
	}
}
