//go:build shootdemo

package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func proofFile(version, account, canvas, output string) string {
	key := func(s string) string { return hex.EncodeToString([]byte(s)) }
	return filepath.Join("var", version, "proofs", key(account), key(canvas), key(output)+".json")
}

func (p renderProof) ready(draft *creativecanvas.NodePrompt) bool {
	if draft == nil || p.Aspect == "" || p.Lighting == nil || p.Lighting.Backend != creativescene.RenderBackendWebGPU || p.Lighting.WorldTrace == nil {
		return false
	}
	state := p.Lighting.WorldTrace.State
	if state != creativescene.WorldTraceReadyFull && state != creativescene.WorldTraceReadyProxy {
		return false
	}
	var params struct {
		Aspect string `json:"aspect_ratio"`
	}
	return json.Unmarshal(draft.Parameters, &params) == nil && params.Aspect == p.Aspect
}

func (p renderProof) targets(raw json.RawMessage) bool {
	var config struct {
		Shot *creativecanvas.ShotTarget `json:"shoot_frame"`
	}
	if json.Unmarshal(raw, &config) != nil {
		return false
	}
	shot := config.Shot
	if shot == nil {
		return true
	}
	return p.Scene == shot.Document && p.Marker == shot.Marker && p.Revision == shot.Revision
}

// A handwritten draft acquires its binding with the receipt. An agent
// draft already has a shot target, so a missing receipt cannot fall through
// to an unreferenced text-to-image job, even from the native node editor.
func checkStudioRender(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput, version string) error {
	var config json.RawMessage
	if err := tx.QueryRow(ctx, "creative_nodes", "config", "canvas_id=$2 AND id=$3", in.CanvasID, in.NodeID).Scan(&config); err != nil {
		return err
	}
	if version == "v22" || version == "v23" || version == "v24" || version == "v25" || version == "v26" || version == "v27" || version == "v28" || version == "v29" || version == "v30" || usesIntent(version) {
		var cfg struct {
			Sheet bool `json:"shoot_sheet"`
		}
		if json.Unmarshal(config, &cfg) == nil && cfg.Sheet {
			p, err := creativecanvas.StudioRenderDraftInTx(ctx, tx, in.CanvasID, in.NodeID)
			if err != nil {
				return err
			}
			if p == nil || len(p.References) == 0 || !creativeagent.ValidOutfitPrompt(p.Text) {
				return creativeops.Explain(creativecanvas.ErrVersionConflict, "请核对三视图的画风与参考原图，消除提示词中的冲突")
			}
		}
	}
	var p renderProof
	b, err := os.ReadFile(proofFile(version, tx.AccountID(), in.CanvasID, in.NodeID))
	if errors.Is(err, os.ErrNotExist) && p.targets(config) {
		return nil
	}
	invalid := creativeops.Explain(creativecanvas.ErrVersionConflict, "分镜、试灯或造型发生变化，请从选片台重新固定预演图")
	if err != nil || json.Unmarshal(b, &p) != nil || !p.targets(config) {
		return invalid
	}
	draft, err := creativecanvas.StudioRenderDraftInTx(ctx, tx, in.CanvasID, in.NodeID)
	if err != nil || !p.ready(draft) || !p.matches(creativecanvas.Node{ID: in.NodeID, TypeKey: "core.image", Prompt: draft}) {
		return invalid
	}
	exists, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND document_id=$3 AND type_key='core.scene'", in.CanvasID, p.Scene)
	if err != nil || !exists {
		return invalid
	}
	doc, err := creativedocument.ReadCurrentInTx(ctx, tx, p.Scene, "scene")
	if err != nil || doc.Document.TrashedAt != nil || p.Revision != strconv.FormatInt(doc.Revision, 10) {
		return invalid
	}
	var body creativescene.Scene
	if json.Unmarshal(doc.Content.Payload.Scene, &body) != nil || body.Timeline == nil {
		return invalid
	}
	camera := ""
	for _, m := range body.Timeline.Markers {
		if m.ID == p.Marker {
			camera = m.CameraObjectID
			break
		}
	}
	ok := false
	for _, o := range body.Objects {
		if o.ID == camera && o.Camera != nil && o.Camera.Aspect != nil && *o.Camera.Aspect == p.Aspect {
			ok = true
			break
		}
	}
	if !ok {
		return invalid
	}
	if pin := p.Wardrobe; pin != nil {
		match := "canvas_id=$2 AND id=$3 AND type_key='core.character' AND content_revision_id=$4"
		if pin.Previous {
			match = "canvas_id=$2 AND id=$3 AND type_key='core.character' AND EXISTS (SELECT 1 FROM creative_node_versions WHERE account_id=$1 AND canvas_id=$2 AND node_id=$3 AND content_revision_id=$4 AND deleted_at IS NULL)"
		}
		current, e := tx.Exists(ctx, "creative_nodes", match, in.CanvasID, pin.Node, pin.Character)
		if e != nil || !current {
			return invalid
		}
	} else if p.Reference != "" {
		found, e := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND content_revision_id=$3 AND type_key='core.image'", in.CanvasID, p.Reference)
		if e != nil || !found {
			return invalid
		}
	}
	return nil
}

// The draft alone cannot identify an applied picture. A version switch
// after the job must not relabel a different picture as this take.
func (p renderProof) currentOutput(ctx context.Context, scope store.AccountScope, canvas string, n creativecanvas.Node) bool {
	if n.Status.GenerationState != "succeeded" {
		return true
	}
	if n.ContentRevisionID == nil || n.LatestExecutionID == nil {
		return false
	}
	ok := false
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var e error
		ok, e = creativecanvas.CurrentGeneratedImage(ctx, tx, canvas, creativecanvas.GeneratedImage{Output: n.ID, Execution: *n.LatestExecutionID, Picture: *n.ContentRevisionID})
		if e != nil || !ok {
			return e
		}
		var raw json.RawMessage
		if e = tx.QueryRow(ctx, "creative_node_executions", "prompt_snapshot", "canvas_id=$2 AND id=$3 AND node_id=$4", canvas, *n.LatestExecutionID, n.ID).Scan(&raw); e != nil {
			return e
		}
		var snapshot creativecanvas.NodePrompt
		if e = json.Unmarshal(raw, &snapshot); e != nil {
			return e
		}
		n.Prompt = &snapshot
		ok = p.matches(n) && p.ready(&snapshot)
		return nil
	})
	return err == nil && ok
}
